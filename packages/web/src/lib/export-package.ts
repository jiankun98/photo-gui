/**
 * Export an edited package.
 *
 * Edits only touch SVG source text, so the export path is:
 *   1. rewrite `files` with the edited sources;
 *   2. refresh every affected `source.sha256` in the scene;
 *   3. re-compile and re-render the preview in the browser;
 *   4. re-pack deterministically with fresh checksums.
 *
 * The result is a normal `.cgpkg` that passes the same verification as an agent export.
 */

import { packPackage, type PackageContents } from '@canvas-gui/core/package/browser';
import { COMPILER_VERSION } from '@canvas-gui/core/compile';
import { sha256OfText, validateScene, type CgErrorShape, type Scene, type SceneNode } from '@canvas-gui/core/schema';
import { renderSceneToPng } from './render';
import { applyNodePatches } from './node-patch';
import type { EditSession } from './edit-session';

export const WEB_RENDERER_VERSION = 'web-snapdom-0.1.0';

export interface ExportOutcome {
  ok: boolean;
  bytes?: Uint8Array;
  errors: CgErrorShape[];
  warnings: CgErrorShape[];
  /** Canvas nodes left blank because package scripts were not executed. */
  skippedCanvasNodeIds: string[];
}

/** Refresh `source.sha256` for every svg/canvas node and every stylesheet. */
export function refreshSourceHashes(scene: Scene, sources: ReadonlyMap<string, string>): Scene {
  const next = structuredClone(scene) as Scene;

  for (const style of next.styles ?? []) {
    const text = sources.get(style.source.path);
    if (text !== undefined) style.source.sha256 = sha256OfText(text);
  }

  const walk = (node: SceneNode): void => {
    if (node.type === 'svg' || node.type === 'canvas') {
      const text = sources.get(node.source.path);
      if (text !== undefined) node.source.sha256 = sha256OfText(text);
    }
    if (node.type === 'group') node.children.forEach(walk);
  };
  walk(next.root);

  return next;
}

/** Package contents with the session's overrides applied to `files` and `scene`. */
export function applySession(contents: PackageContents, session: EditSession): PackageContents {
  const { sources, nodes } = session.present;
  if (sources.size === 0 && nodes.size === 0) return contents;

  const encoder = new TextEncoder();
  const files = new Map(contents.files);
  const editedSources = new Map<string, string>();
  for (const [path, text] of sources) {
    files.set(path, encoder.encode(text));
    editedSources.set(path, text);
  }

  let scene = refreshSourceHashes(contents.scene, editedSources);
  if (nodes.size > 0) scene = applyNodePatches(scene, nodes);

  return { ...contents, scene, files };
}

/** Every `nodes/**` entry of a package as text, for scene validation. */
export function sourceMapOf(contents: PackageContents): Map<string, string> {
  const decoder = new TextDecoder('utf-8');
  const sources = new Map<string, string>();
  for (const [path, data] of contents.files) {
    if (path.startsWith('nodes/')) sources.set(path, decoder.decode(data));
  }
  return sources;
}

/** Re-render and re-pack. Verification runs before any bytes are produced. */
export async function exportEditedPackage(contents: PackageContents, session: EditSession): Promise<ExportOutcome> {
  const edited = applySession(contents, session);
  const sources = sourceMapOf(edited);

  const validation = validateScene(edited.scene, { sources });
  if (!validation.ok) {
    return { ok: false, errors: validation.errors, warnings: validation.warnings, skippedCanvasNodeIds: [] };
  }

  let rendered;
  try {
    rendered = await renderSceneToPng(edited);
  } catch (error) {
    return {
      ok: false,
      errors: [
        {
          code: 'EDIT_RENDER_FAILED',
          message: `浏览器渲染失败：${(error as Error).message}`,
          stage: 'viewer.export'
        }
      ],
      warnings: validation.warnings,
      skippedCanvasNodeIds: []
    };
  }

  const assets = new Map<string, Uint8Array>();
  for (const [path, data] of edited.files) {
    if (path.startsWith('nodes/')) continue;
    if (path === 'manifest.json' || path === 'scene.json' || path === 'preview.png') continue;
    if (path === 'compiled/index.html' || path === 'diagnostics/render-report.json') continue;
    if (path === 'checksums.sha256') continue;
    assets.set(path, data);
  }

  const renderReport = {
    ok: true,
    renderer: { version: WEB_RENDERER_VERSION, chromium: navigator.userAgent },
    canvas: {
      width: edited.scene.canvas.width,
      height: edited.scene.canvas.height,
      deviceScaleFactor: edited.scene.canvas.deviceScaleFactor ?? 1
    },
    viewport: { width: rendered.width, height: rendered.height, deviceScaleFactor: 1 },
    locale: navigator.language,
    timezoneId: Intl.DateTimeFormat().resolvedOptions().timeZone,
    timings: {},
    fonts: [],
    images: [],
    svgs: [],
    canvasNodes: rendered.skippedCanvasNodeIds.map((id) => ({ id, status: 'skipped' })),
    blockedRequests: [],
    consoleMessages: [],
    pageErrors: [],
    warnings: validation.warnings,
    errors: [],
    output: { width: rendered.width, height: rendered.height, bytes: rendered.png.byteLength }
  };

  try {
    const packed = packPackage({
      scene: edited.scene,
      sources,
      assets,
      preview: rendered.png,
      compiledHtml: rendered.compiledHtml,
      renderReport,
      versions: {
        generator: '0.1.0-web',
        compiler: COMPILER_VERSION,
        renderer: WEB_RENDERER_VERSION
      },
      createdAt: edited.manifest.createdAt
    });
    return {
      ok: true,
      bytes: packed.bytes,
      errors: [],
      warnings: validation.warnings,
      skippedCanvasNodeIds: rendered.skippedCanvasNodeIds
    };
  } catch (error) {
    return {
      ok: false,
      errors: [
        {
          code: 'EDIT_PACK_FAILED',
          message: `打包失败：${(error as Error).message}`,
          stage: 'viewer.export'
        }
      ],
      warnings: validation.warnings,
      skippedCanvasNodeIds: rendered.skippedCanvasNodeIds
    };
  }
}
