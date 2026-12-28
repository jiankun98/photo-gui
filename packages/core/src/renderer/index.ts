/**
 * Isolated Playwright renderer.
 *
 * Guarantees:
 * - a dedicated browser context (no host profile, cookies, storage or extensions);
 * - every request outside the loopback build server is aborted, downloads and dialogs are blocked;
 * - fixed viewport, device scale factor, locale, timezone, color scheme and reduced motion;
 * - waits for `__CG_READY__`; when the page reports errors no screenshot is taken;
 * - captures the whole stage with a fixed clip and validates the PNG before returning it.
 *
 * The renderer never mutates the scene.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import type { CgErrorShape } from '../schema/errors.js';
import { cgError } from '../schema/errors.js';
import { sha256OfBytes } from '../shared/hash.js';
import { readPngSize } from '../shared/png.js';
import { startStaticServer, type StaticServer } from './server.js';

export const RENDERER_VERSION = '0.1.0';

const require = createRequire(import.meta.url);
const { PNG } = require('pngjs') as typeof import('pngjs');

const STAGE = 'render';
const DEFAULT_TIMEOUT_MS = 30_000;

export interface RenderInput {
  /** Directory holding the compiled document and its relative assets. */
  buildDir: string;
  /** Entry document relative to `buildDir`. */
  entry?: string;
  width: number;
  height: number;
  deviceScaleFactor?: number;
  /** Canvas background; `transparent` allows a fully transparent capture. */
  background?: string;
  executablePath?: string;
  /** Require the Chromium process sandbox when rendering package nodes. */
  chromiumSandbox?: boolean;
  timeoutMs?: number;
}

export interface RenderStateEntry {
  id?: string;
  nodeId?: string;
  status?: string;
  [key: string]: unknown;
}

export interface RenderState {
  ready: boolean;
  fonts: RenderStateEntry[];
  images: RenderStateEntry[];
  svgs?: RenderStateEntry[];
  canvases: RenderStateEntry[];
  errors: { nodeId?: string; message: string }[];
  warnings: { nodeId?: string; message: string; details?: Record<string, unknown> }[];
}

export interface RenderReport {
  ok: boolean;
  renderer: { version: string; chromium: string };
  canvas: { width: number; height: number; deviceScaleFactor: number };
  viewport: { width: number; height: number; deviceScaleFactor: number };
  locale: string;
  timezoneId: string;
  timings: Record<string, number>;
  fonts: RenderStateEntry[];
  images: RenderStateEntry[];
  svgs: RenderStateEntry[];
  canvasNodes: RenderStateEntry[];
  blockedRequests: string[];
  consoleMessages: { type: string; text: string }[];
  pageErrors: string[];
  warnings: CgErrorShape[];
  errors: CgErrorShape[];
  output?: { width: number; height: number; bytes: number; sha256: string };
}

export interface RenderResult {
  ok: boolean;
  png?: Uint8Array;
  sha256?: string;
  state?: RenderState;
  report: RenderReport;
  errors: CgErrorShape[];
  warnings: CgErrorShape[];
}

export interface InspectNode {
  id: string;
  type: string;
  name?: string;
  visible: boolean;
  rect: { x: number; y: number; width: number; height: number };
  outsideStage: boolean;
  styles: Record<string, string>;
  text?: { fontAsset: string | null; fontLoaded: boolean; text: string };
  image?: { asset: string | null; complete: boolean; naturalWidth: number; naturalHeight: number };
  canvas?: { width: number; height: number };
}

export interface InspectResult {
  ok: boolean;
  stage: { width: number; height: number } | null;
  nodeCount: number;
  nodes?: InspectNode[];
  state?: RenderState;
  warnings: CgErrorShape[];
  errors: CgErrorShape[];
}

function issue(code: string, message: string, extra: Partial<CgErrorShape> = {}): CgErrorShape {
  return { code, message, stage: STAGE, ...extra };
}

function resolveExecutable(explicit?: string): string | undefined {
  return explicit ?? process.env.CG_CHROMIUM_EXECUTABLE ?? undefined;
}

interface Session {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  server: StaticServer;
  blockedRequests: string[];
  consoleMessages: { type: string; text: string }[];
  pageErrors: string[];
  close(): Promise<void>;
}

async function openSession(input: RenderInput): Promise<Session> {
  const server = await startStaticServer(input.buildDir);
  let browser: Browser | undefined;

  try {
    browser = await chromium.launch({
      headless: true,
      chromiumSandbox: input.chromiumSandbox,
      executablePath: resolveExecutable(input.executablePath),
      args: [
        '--disable-lcd-text',
        '--font-render-hinting=none',
        '--force-color-profile=srgb',
        '--hide-scrollbars',
        '--disable-dev-shm-usage'
      ]
    });

    const context = await browser.newContext({
      viewport: { width: input.width, height: input.height },
      deviceScaleFactor: input.deviceScaleFactor ?? 1,
      locale: 'zh-CN',
      timezoneId: 'UTC',
      colorScheme: 'light',
      reducedMotion: 'reduce',
      acceptDownloads: false,
      ...(input.chromiumSandbox ? { serviceWorkers: 'block' as const } : {}),
      javaScriptEnabled: true,
      permissions: []
    });

    const blockedRequests: string[] = [];
    if (input.chromiumSandbox) {
      await context.routeWebSocket('**', socket => {
        blockedRequests.push(socket.url());
        void socket.close();
      });
    }
    const consoleMessages: { type: string; text: string }[] = [];
    const pageErrors: string[] = [];

    await context.route('**', (route) => {
      const url = route.request().url();
      if (url.startsWith(server.url) || url.startsWith('data:') || url.startsWith('blob:')) {
        void route.continue();
        return;
      }
      blockedRequests.push(url);
      void route.abort();
    });

    const page = await context.newPage();
    page.setDefaultTimeout(input.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    page.on('dialog', (dialog) => void dialog.dismiss());
    page.on('download', (download) => void download.cancel().catch(() => undefined));
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => consoleMessages.push({ type: message.type(), text: message.text() }));

    const launched = browser;
    return {
      browser: launched,
      context,
      page,
      server,
      blockedRequests,
      consoleMessages,
      pageErrors,
      close: async () => {
        await context.close().catch(() => undefined);
        await launched.close().catch(() => undefined);
        await server.close().catch(() => undefined);
      }
    };
  } catch (error) {
    // Never leak the loopback server or a half-created browser: an open handle would
    // keep the caller process alive forever after a failed render.
    await browser?.close().catch(() => undefined);
    await server.close().catch(() => undefined);
    throw error;
  }
}

async function loadAndAwaitReady(session: Session, input: RenderInput): Promise<RenderState> {
  const entry = input.entry ?? 'index.html';
  const url = `${session.server.url}/${entry.replace(/^\/+/, '')}`;
  await session.page.goto(url, { waitUntil: 'load', timeout: input.timeoutMs ?? DEFAULT_TIMEOUT_MS });
  return (await session.page.evaluate(async () => {
    const ready = (window as unknown as { __CG_READY__?: Promise<unknown> }).__CG_READY__;
    if (!ready) throw new Error('compiled document does not expose window.__CG_READY__');
    return (await ready) as never;
  })) as RenderState;
}

function emptyReport(input: RenderInput, chromiumVersion: string): RenderReport {
  return {
    ok: false,
    renderer: { version: RENDERER_VERSION, chromium: chromiumVersion },
    canvas: {
      width: input.width,
      height: input.height,
      deviceScaleFactor: input.deviceScaleFactor ?? 1
    },
    viewport: {
      width: input.width,
      height: input.height,
      deviceScaleFactor: input.deviceScaleFactor ?? 1
    },
    locale: 'zh-CN',
    timezoneId: 'UTC',
    timings: {},
    fonts: [],
    images: [],
    svgs: [],
    canvasNodes: [],
    blockedRequests: [],
    consoleMessages: [],
    pageErrors: [],
    warnings: [],
    errors: []
  };
}

/** Render a compiled build directory to a PNG. Never screenshots a page that reported errors. */
export async function renderBuild(input: RenderInput): Promise<RenderResult> {
  const started = Date.now();
  let session: Session | undefined;
  const errors: CgErrorShape[] = [];
  const warnings: CgErrorShape[] = [];
  let report: RenderReport = emptyReport(input, 'unknown');

  try {
    session = await openSession(input);
    report = emptyReport(input, session.browser.version());

    const loadStarted = Date.now();
    const state = await loadAndAwaitReady(session, input);
    report.timings.load = Date.now() - loadStarted;
    report.fonts = state.fonts ?? [];
    report.images = state.images ?? [];
    report.svgs = state.svgs ?? [];
    report.canvasNodes = state.canvases ?? [];
    report.blockedRequests = [...session.blockedRequests];
    report.consoleMessages = [...session.consoleMessages];
    report.pageErrors = [...session.pageErrors];

    for (const warning of state.warnings ?? []) {
      warnings.push(
        issue('RENDER_PAGE_WARNING', warning.message, {
          nodeId: warning.nodeId,
          details: warning.details
        })
      );
    }

    if ((state.errors ?? []).length > 0) {
      for (const error of state.errors) {
        errors.push(issue('RENDER_PAGE_ERROR', error.message, { nodeId: error.nodeId }));
      }
      report.errors = errors;
      report.warnings = warnings;
      report.timings.total = Date.now() - started;
      return { ok: false, state, report, errors, warnings };
    }

    if (!state.ready) {
      errors.push(
        issue('RENDER_NOT_READY', 'Compiled document never reached the ready state', {
          suggestion: 'Inspect the render report for font, image and canvas failures'
        })
      );
      report.errors = errors;
      report.warnings = warnings;
      return { ok: false, state, report, errors, warnings };
    }

    const shotStarted = Date.now();
    const png = await session.page.screenshot({
      type: 'png',
      clip: { x: 0, y: 0, width: input.width, height: input.height },
      animations: 'disabled',
      caret: 'hide',
      // 只有显式要求透明背景时才保留 alpha；否则 Playwright 会把透明区域填成白色。
      ...(input.background === 'transparent' ? { omitBackground: true } : {})
    });
    report.timings.screenshot = Date.now() - shotStarted;

    const bytes = new Uint8Array(png);
    const size = readPngSize(bytes);
    if (!size) {
      errors.push(issue('RENDER_PNG_INVALID', 'Screenshot is not a decodable PNG'));
    } else {
      if (size.width !== input.width || size.height !== input.height) {
        errors.push(
          issue('RENDER_PNG_SIZE_MISMATCH', `Screenshot is ${size.width}x${size.height}, expected ${input.width}x${input.height}`)
        );
      }
      try {
        const decoded = PNG.sync.read(Buffer.from(bytes));
        if (input.background !== 'transparent' && isFullyTransparent(decoded.data)) {
          errors.push(
            issue('RENDER_PNG_EMPTY', 'Screenshot is fully transparent but the canvas background is not', {
              suggestion: 'Check that the stage is visible and the canvas background is applied'
            })
          );
        }
      } catch (error) {
        errors.push(issue('RENDER_PNG_INVALID', `Screenshot cannot be decoded: ${(error as Error).message}`));
      }
    }

    if (session.blockedRequests.length > 0) {
      warnings.push(
        issue('RENDER_NETWORK_BLOCKED', `${session.blockedRequests.length} request(s) outside the build directory were blocked`, {
          details: { urls: session.blockedRequests.slice(0, 20) }
        })
      );
    }

    const sha256 = sha256OfBytes(bytes);
    report.output = { width: size?.width ?? 0, height: size?.height ?? 0, bytes: bytes.byteLength, sha256 };
    report.timings.total = Date.now() - started;
    report.warnings = warnings;
    report.errors = errors;
    report.ok = errors.length === 0;

    if (errors.length > 0) return { ok: false, state, report, errors, warnings };
    return { ok: true, png: bytes, sha256, state, report, errors, warnings };
  } catch (error) {
    const shape =
      error instanceof Error
        ? issue('RENDER_FAILED', error.message, { details: { name: error.name } })
        : issue('RENDER_FAILED', String(error));
    errors.push(shape);
    report.errors = errors;
    report.warnings = warnings;
    report.timings.total = Date.now() - started;
    return { ok: false, report, errors, warnings };
  } finally {
    await session?.close();
  }
}

function isFullyTransparent(data: Uint8Array | Buffer): boolean {
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 0) return false;
  }
  return true;
}

/** Read the real rendered state of the compiled document without modifying anything. */
export async function inspectBuild(input: RenderInput & { nodeId?: string }): Promise<InspectResult> {
  const warnings: CgErrorShape[] = [];
  const errors: CgErrorShape[] = [];
  let session: Session | undefined;

  try {
    session = await openSession(input);
    const state = await loadAndAwaitReady(session, input);

    for (const error of state.errors ?? []) {
      errors.push(issue('RENDER_PAGE_ERROR', error.message, { nodeId: error.nodeId }));
    }
    for (const warning of state.warnings ?? []) {
      warnings.push(issue('RENDER_PAGE_WARNING', warning.message, { nodeId: warning.nodeId }));
    }

    const inspected = await session.page.evaluate((nodeId: string | undefined) => {
      const host = document.getElementById('cg-host');
      const shadow = host?.shadowRoot;
      if (!shadow) return { stage: null, nodes: [] as unknown[] };
      const stage = shadow.getElementById('cg-stage');
      const stageRect = stage?.getBoundingClientRect();
      const elements = Array.from(shadow.querySelectorAll('[data-cg-id]'));
      const pick = ['display', 'visibility', 'opacity', 'position', 'transform', 'overflow', 'color', 'fontFamily', 'fontSize'];
      const nodes = elements
        .filter((element) => !nodeId || element.getAttribute('data-cg-id') === nodeId)
        .map((element) => {
          const rect = element.getBoundingClientRect();
          const computed = window.getComputedStyle(element);
          const styles: Record<string, string> = {};
          for (const property of pick) styles[property] = computed.getPropertyValue(property.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`));
          const text = element.querySelector('[data-cg-text]');
          const image = element.querySelector('img');
          const canvas = element.querySelector('canvas');
          const fontAsset = text?.getAttribute('data-cg-font-asset') ?? null;
          return {
            id: element.getAttribute('data-cg-id') ?? '',
            type: element.getAttribute('data-cg-type') ?? '',
            name: element.getAttribute('data-cg-name') ?? undefined,
            visible: computed.display !== 'none' && computed.visibility !== 'hidden' && Number(computed.opacity) > 0,
            rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
            outsideStage: stageRect
              ? rect.right <= stageRect.left ||
                rect.bottom <= stageRect.top ||
                rect.left >= stageRect.right ||
                rect.top >= stageRect.bottom
              : false,
            styles,
            ...(text
              ? {
                  text: {
                    fontAsset,
                    fontLoaded: fontAsset ? document.fonts.check(`16px "CG Font ${fontAsset}"`) : false,
                    text: text.textContent ?? ''
                  }
                }
              : {}),
            ...(image
              ? {
                  image: {
                    asset: image.getAttribute('data-cg-asset'),
                    complete: image.complete,
                    naturalWidth: image.naturalWidth,
                    naturalHeight: image.naturalHeight
                  }
                }
              : {}),
            ...(canvas ? { canvas: { width: canvas.width, height: canvas.height } } : {})
          };
        });
      return {
        stage: stageRect ? { width: stageRect.width, height: stageRect.height } : null,
        nodes
      };
    }, input.nodeId);

    const nodes = inspected.nodes as InspectNode[];
    for (const node of nodes) {
      if (node.outsideStage && node.visible) {
        warnings.push(
          issue('RENDER_NODE_OUT_OF_STAGE', `Node "${node.id}" is fully outside the stage`, { nodeId: node.id })
        );
      }
    }

    return {
      ok: errors.length === 0,
      stage: inspected.stage as { width: number; height: number } | null,
      nodeCount: nodes.length,
      ...(input.nodeId || nodes.length <= 50 ? { nodes } : {}),
      state,
      warnings,
      errors
    };
  } catch (error) {
    errors.push(issue('RENDER_INSPECT_FAILED', error instanceof Error ? error.message : String(error)));
    return { ok: false, stage: null, nodeCount: 0, warnings, errors };
  } finally {
    await session?.close();
  }
}

/** Materialize a compiled document plus its relative files into a build directory. */
export async function writeBuild(
  buildDir: string,
  html: string,
  files: Map<string, Uint8Array> = new Map()
): Promise<void> {
  await fs.mkdir(buildDir, { recursive: true });
  await fs.writeFile(path.join(buildDir, 'index.html'), html, 'utf8');
  for (const [relative, data] of files) {
    const target = path.resolve(buildDir, ...relative.split('/'));
    const root = path.resolve(buildDir);
    if (!target.startsWith(root + path.sep)) {
      throw cgError('RENDER_BUILD_PATH_UNSAFE', STAGE, `Build file "${relative}" escapes the build directory`, {
        path: relative
      });
    }
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, data);
  }
}

export { startStaticServer } from './server.js';
export type { StaticServer } from './server.js';
