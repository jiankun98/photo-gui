/**
 * 设计格式 → 编辑器桥接层。
 *
 * 浏览器里把 PSD/PSB、Sketch、Figma bridge JSON 导入为 UDD，投影成 Scene，
 * 再组装成现有编辑器消费的 `PackageContents`。全程纯本地：不执行输入中的任何
 * 脚本/HTML/事件，不上传文件。
 *
 * 与 `.cgpkg` 入口的差别：这里没有包清单与 preview.png，产物是"内存中的包"，
 * 只供当前会话编辑与导出，不写回原文件。
 */

import type { PackageContents } from '@canvas-gui/core/package/browser';
import {
  PACKAGE_FORMAT,
  PACKAGE_VERSION,
  CANVAS_API_VERSION
} from '@canvas-gui/core/package/browser';
import { COMPILER_VERSION } from '@canvas-gui/core/compile';
import { compileScene } from '@canvas-gui/core/compile';
import { sha256OfBytes, type CgErrorShape, type Scene } from '@canvas-gui/core/schema';
import { projectUddToScene, type UddDegradationRecord, type UddDocument, type UddUnsupportedFeature } from '@canvas-gui/document';

export type DesignFormat = 'psd' | 'sketch' | 'figma';

export const DESIGN_EXTENSIONS = ['.psd', '.psb', '.sketch', '.figma.json'] as const;

/** 判定文件是否属于受支持的设计格式；不是则返回 null。 */
export function detectDesignFormat(fileName: string): DesignFormat | null {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.psd') || lower.endsWith('.psb')) return 'psd';
  if (lower.endsWith('.sketch')) return 'sketch';
  if (lower.endsWith('.figma.json')) return 'figma';
  return null;
}

export function isDesignFileName(fileName: string): boolean {
  return detectDesignFormat(fileName) !== null;
}

export interface DesignLoadResult {
  ok: boolean;
  fileName: string;
  bytes: number;
  format?: DesignFormat;
  originalPsd?: File;
  contents?: PackageContents;
  /** 导入阶段的不支持特性（结构化降级，不是静默丢失）。 */
  unsupported?: UddUnsupportedFeature[];
  /** 导入 + 投影阶段的降级记录。 */
  degraded?: UddDegradationRecord[];
  errors: CgErrorShape[];
  warnings: CgErrorShape[];
}

export const WEB_IMPORT_RENDERER_VERSION = 'web-design-import-0.1.0';

function fail(fileName: string, bytes: number, code: string, message: string): DesignLoadResult {
  return {
    ok: false,
    fileName,
    bytes,
    errors: [{ code, message, stage: 'web.design-import', path: fileName }],
    warnings: []
  };
}

function mimeOfPath(path: string): string {
  if (path.endsWith('.png')) return 'image/png';
  if (path.endsWith('.jpg') || path.endsWith('.jpeg')) return 'image/jpeg';
  if (path.endsWith('.svg')) return 'image/svg+xml';
  if (path.endsWith('.ttf')) return 'font/ttf';
  if (path.endsWith('.otf')) return 'font/otf';
  if (path.endsWith('.woff2')) return 'font/woff2';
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

/**
 * 把投影结果组装成编辑器可用的 `PackageContents`。
 *
 * `preview` 与 `renderReport` 在导入路径上没有意义，用 1×1 透明 PNG 与空对象占位：
 * 编辑器读的是 scene/sources/files，导出时才重新渲染。
 */
function toPackageContents(
  scene: Scene,
  sources: Map<string, string>,
  assets: Map<string, Uint8Array>,
  compiledHtml: string,
  fileName: string
): PackageContents {
  const files = new Map<string, Uint8Array>();
  const encoder = new TextEncoder();
  for (const [path, text] of sources) files.set(path, encoder.encode(text));
  for (const [path, bytes] of assets) files.set(path, bytes);

  const checksums = [...files.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([path, bytes]) => `${path}:${sha256OfBytes(bytes)}`)
    .join('\n');

  return {
    manifest: {
      format: PACKAGE_FORMAT,
      packageVersion: PACKAGE_VERSION,
      sceneSchemaVersion: scene.schemaVersion,
      createdAt: new Date(0).toISOString(),
      generator: { name: '@canvas-gui/web design import', version: WEB_IMPORT_RENDERER_VERSION },
      compilerVersion: COMPILER_VERSION,
      rendererVersion: WEB_IMPORT_RENDERER_VERSION,
      canvasApiVersion: CANVAS_API_VERSION,
      entry: { scene: 'scene.json', preview: 'preview.png', compiled: 'compiled/index.html', renderReport: 'render-report.json' },
      canvas: {
        width: scene.canvas.width,
        height: scene.canvas.height,
        deviceScaleFactor: scene.canvas.deviceScaleFactor ?? 1
      },
      capabilities: ['design-import'],
      containsExecutableCode: false,
      checksums
    },
    scene,
    // 1×1 透明 PNG：导入路径不产出预览图，导出时重新渲染。
    preview: new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
      0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
      0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
      0x42, 0x60, 0x82
    ]),
    compiledHtml,
    renderReport: { note: 'design import; preview rendered on demand', source: fileName },
    files,
    warnings: []
  };
}

/** 读入并导入一个设计文件，返回编辑器可直接消费的内容。 */
export async function loadDesignFile(file: File): Promise<DesignLoadResult> {
  const format = detectDesignFormat(file.name);
  if (!format) {
    return fail(file.name, 0, 'WEB_DESIGN_UNSUPPORTED_FILE', `不支持的设计格式："${file.name}"`);
  }

  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch (error) {
    return fail(file.name, 0, 'WEB_DESIGN_FILE_READ_FAILED', `无法读取文件：${(error as Error).message}`);
  }

  const importer = format === 'psd'
    ? (await import('@canvas-gui/formats-psd/importer')).importPsd
    : format === 'sketch'
      ? (await import('@canvas-gui/formats-sketch/importer')).importSketch
      : (await import('@canvas-gui/formats-figma')).importFigma;
  const imported = await importer(bytes, { fileName: file.name });
  if (!imported.ok || !imported.data) {
    return {
      ok: false,
      fileName: file.name,
      bytes: bytes.byteLength,
      format,
      errors: imported.errors,
      warnings: imported.warnings
    };
  }

  const document: UddDocument = imported.data.document;
  // 浏览器没有可靠的字体文件来源：系统字体不可读、仓库也不内置字体。
  // 这里允许回退到 CSS 字体族，否则任何含文字的文件都无法投影。
  const projected = await projectUddToScene(document, {
    assets: imported.data.assets,
    allowSystemFonts: true
  });
  if (!projected.ok || !projected.data) {
    return {
      ok: false,
      fileName: file.name,
      bytes: bytes.byteLength,
      format,
      errors: projected.errors,
      warnings: [...imported.warnings, ...projected.warnings]
    };
  }

  const data = projected.data;
  const compiled = compileScene(
    data.scene,
    {
      getSource: (path) => data.sources.get(path) ?? '',
      getAsset: (path) => {
        const asset = data.assets.get(path);
        return asset ? { mime: mimeOfPath(path), base64: toBase64(asset) } : undefined;
      }
    },
    { assetMode: 'inline', title: file.name }
  );

  return {
    ok: true,
    fileName: file.name,
    bytes: bytes.byteLength,
    format,
    originalPsd: format === 'psd' ? file : undefined,
    contents: toPackageContents(data.scene, data.sources, data.assets, compiled.html, file.name),
    unsupported: imported.data.unsupported,
    degraded: [...imported.data.degraded, ...data.degraded],
    errors: [],
    warnings: [...imported.warnings, ...data.warnings]
  };
}
