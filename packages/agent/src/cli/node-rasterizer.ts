/**
 * Node 端逐节点栅格化器（Chromium）。
 *
 * `.cgpkg` 里的 SVG 节点、Canvas 脚本节点和叠加多层 CSS 渐变的 box 无法结构化
 * 映射到 PSD/Sketch 的原生语义，这里把它们各自渲染成一张 PNG 图层。
 *
 * 做法：为单个节点构造一个只含该节点的临时 Scene（画布尺寸=节点尺寸，节点落在原点），
 * 经 core 编译器 + 无头 Chromium 渲染，背景透明。只用于转换，不参与确定性导出。
 *
 * 底层默认不执行 Canvas 脚本。CLI 从 .cgpkg 转 PSD 时默认启用。
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { compileScene } from '@canvas-gui/core/compile';
import { renderBuild, writeBuild } from '@canvas-gui/core/render';
import { unpackPackage, type PackageContents } from '@canvas-gui/core/package/browser';
import type { Scene, SceneNode } from '@canvas-gui/core/schema';
import type { PackagePreviewRenderer, RasterizeRequest, SceneRasterizer } from '@canvas-gui/formats-convert';

const CHROMIUM_CANDIDATES = [
  process.env.CG_CHROMIUM_EXECUTABLE,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].filter((candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0);

export async function resolveChromium(): Promise<string | undefined> {
  for (const candidate of CHROMIUM_CANDIDATES) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // 继续尝试下一个候选
    }
  }
  return undefined;
}

function mimeOfPath(filePath: string): string {
  if (filePath.endsWith('.png')) return 'image/png';
  if (filePath.endsWith('.jpg') || filePath.endsWith('.jpeg')) return 'image/jpeg';
  if (filePath.endsWith('.ttf')) return 'font/ttf';
  if (filePath.endsWith('.otf')) return 'font/otf';
  if (filePath.endsWith('.woff2')) return 'font/woff2';
  return 'application/octet-stream';
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export interface NodeRasterizerOptions {
  contents: PackageContents;
  executablePath: string;
  /** 是否允许执行 Canvas 节点脚本；默认 false（不执行包内代码）。 */
  executeCanvasScripts?: boolean;
  timeoutMs?: number;
}

/**
 * 构造逐节点栅格化函数。
 *
 * `executeCanvasScripts` 为 false 时，Canvas 节点抛出错误（调用方会记为不支持），
 * 避免在转换不受信任文件时执行其中的代码。
 */
export function createNodeRasterizer(options: NodeRasterizerOptions): SceneRasterizer {
  const { contents, executablePath } = options;
  const executeCanvasScripts = options.executeCanvasScripts ?? false;

  return async (request: RasterizeRequest): Promise<Uint8Array | undefined> => {
    const { node, width, height, padding = 0 } = request;
    if (node.type === 'canvas' && !executeCanvasScripts) {
      throw new Error('Canvas scripts are disabled. For trusted packages, use --rasterize --execute-canvas-scripts');
    }

    // 只含该节点的临时场景：节点落在原点，画布尺寸=节点尺寸。
    const isolated: SceneNode = {
      ...structuredClone(node),
      frame: { x: padding, y: padding, width: width - padding * 2, height: height - padding * 2 },
      opacity: 1, rotation: request.textPreview ? node.rotation : 0, blendMode: 'normal', visible: true
    } as SceneNode;

    const scene: Scene = {
      ...structuredClone(contents.scene),
      canvas: {
        ...contents.scene.canvas,
        width,
        height,
        background: 'transparent'
      },
      root: {
        ...structuredClone(contents.scene.root),
        frame: { x: 0, y: 0, width, height },
        style: {},
        opacity: 1, rotation: 0, blendMode: 'normal', visible: true, clip: null, classes: [],
        children: [isolated]
      }
    };

    const compiled = compileScene(
      scene,
      {
        getSource: (sourcePath) => new TextDecoder('utf-8').decode(contents.files.get(sourcePath) ?? new Uint8Array()),
        getAsset: (assetPath) => {
          const data = contents.files.get(assetPath);
          return data ? { mime: mimeOfPath(assetPath), base64: toBase64(data) } : undefined;
        }
      },
      { assetMode: 'inline', title: `raster:${node.id}` }
    );

    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'cg-node-raster-'));
    try {
      const buildDir = path.join(temp, 'build');
      await writeBuild(buildDir, compiled.html);
      const rendered = await renderBuild({
        buildDir,
        width,
        height,
        background: 'transparent',
        executablePath,
        chromiumSandbox: true,
        ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {})
      });
      if (!rendered.ok || !rendered.png) {
        const details = rendered.errors.map((error) => error.message).join('; ');
        throw new Error(details || 'Chromium did not return a PNG');
      }
      return rendered.png;
    } finally {
      await fs.rm(temp, { recursive: true, force: true });
    }
  };
}

/** Build a Chromium node rasterizer for a `.cgpkg` byte payload (shared by CLI and MCP). */
export async function createCgpkgNodeRasterizer(
  bytes: Uint8Array,
  options?: { executeCanvasScripts?: boolean }
): Promise<
  { ok: true; rasterizer: SceneRasterizer } | { ok: false; error: { code: string; message: string } }
> {
  const executablePath = await resolveChromium();
  if (!executablePath) {
    return { ok: false, error: { code: 'RASTERIZE_NO_CHROMIUM', message: 'Needs a Chromium/Chrome/Edge executable (set CG_CHROMIUM_EXECUTABLE or install Chrome/Edge)' } };
  }
  const unpacked = unpackPackage(bytes);
  if (!unpacked.ok || !unpacked.data) {
    return { ok: false, error: unpacked.errors[0] ?? { code: 'CGPKG_UNPACK_FAILED', message: 'Cannot unpack .cgpkg for rendering' } };
  }
  return {
    ok: true,
    rasterizer: createNodeRasterizer({
      contents: unpacked.data,
      executablePath,
      executeCanvasScripts: options?.executeCanvasScripts ?? false
    })
  };
}

/** Render the complete projected scene for the package preview. */
export function createNodePackagePreviewRenderer(executablePath: string): PackagePreviewRenderer {
  return async (scene, html) => {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'cg-package-preview-'));
    try {
      const buildDir = path.join(temp, 'build');
      await writeBuild(buildDir, html);
      const rendered = await renderBuild({ buildDir, width: scene.canvas.width, height: scene.canvas.height,
        background: scene.canvas.background, executablePath });
      if (!rendered.ok || !rendered.png) {
        throw new Error(rendered.errors.map((error) => error.message).join('; ') || 'Chromium did not return a PNG');
      }
      return { preview: rendered.png, report: rendered.report, rendererVersion: rendered.report.renderer.version,
        chromiumVersion: rendered.report.renderer.chromium };
    } finally {
      await fs.rm(temp, { recursive: true, force: true });
    }
  };
}
