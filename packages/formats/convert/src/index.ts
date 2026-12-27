/**
 * Format conversion orchestration: native file -> UDD -> native file.
 * Pure bytes API, browser/Worker-safe; file IO stays in callers such as the CLI.
 */

import { failResult, okResult, type CgErrorShape, type Result } from '@canvas-gui/core/schema';
import { unpackPackage, readPngSize } from '@canvas-gui/core/package/browser';
import { sha256OfBytes } from '@canvas-gui/core/schema';
import { importSceneToUdd } from './scene-to-udd.js';
import type { RasterizeRequest, SceneRasterizer } from './scene-to-udd.js';
import { exportCgpkg, type PackagePreviewRenderer } from './udd-to-cgpkg.js';

export { importSceneToUdd };
export { resolveFontAssetForStyle } from '@canvas-gui/formats-psd';
export type { RasterizeRequest, SceneRasterizer };
export { exportCgpkg };
export type { PackagePreview, PackagePreviewRenderer } from './udd-to-cgpkg.js';
import type {
  UddDegradationRecord,
  UddDocument,
  UddUnsupportedFeature
} from '@canvas-gui/document';
import { MemoryAssetStore, type AssetStore } from '@canvas-gui/document';
import {
  formatError,
  type Diagnostic,
  type ExportOptions,
  type ExportResult,
  type FormatLimits,
  type ImportOptions,
  type ImportOriginal,
  type ImportResult
} from '@canvas-gui/formats-shared';
import {
  detectSketch,
  importSketch,
  sketchExporter
} from '@canvas-gui/formats-sketch';
import {
  detectPsd,
  createTextLayoutCache,
  importPsd,
  psdExporter
} from '@canvas-gui/formats-psd';
import {
  detectFigma,
  importFigma,
  exportFigmaBridge
} from '@canvas-gui/formats-figma';

export const FORMAT_CONVERT_VERSION = '0.1.0';
const STAGE = 'format.convert';

export type DesignFormat = 'psd' | 'sketch' | 'figma' | 'cgpkg';
export const DESIGN_FORMATS: readonly DesignFormat[] = ['psd', 'sketch', 'figma', 'cgpkg'];

export interface ImportDesignOptions extends ImportOptions {
  from?: DesignFormat;
  store?: AssetStore;
  /** `.cgpkg` 导入用：把无法结构化的节点（SVG/Canvas/复杂 CSS）栅格化为 PNG 图层。 */
  rasterize?: SceneRasterizer;
  /** 文字也栅格化：目标格式无法内嵌字体时，保证对方打开即正常显示（代价是文字不可再编辑）。 */
  rasterizeText?: boolean;
  /** Keep rendered previews alongside editable text. */
  textPreviews?: boolean;
  /** Rasterizer used only for editable text preview bitmaps, never for non-text nodes. */
  textPreviewRasterizer?: SceneRasterizer;
}

export interface ImportDesignResult extends ImportResult {
  format: DesignFormat;
}

export interface ExportDesignOptions extends ExportOptions {
  /** Set false to skip automatic PSD point-text composition. */
  generateTextLayout?: boolean;
  /** PSD/PSB only: return unchanged original bytes (default true); false forces a rebuild. */
  preserveOriginal?: boolean;
  /** PSD only: preserve original bit depth and color mode on rebuild (default true). */
  preserveColorMode?: boolean;
  /** PSD only: resolve missing font binaries (e.g. from system fonts) for Txt2 generation. */
  resolveFontBytes?: (query: { family: string; postScriptName?: string; weight?: number }) => Promise<Uint8Array | undefined>;
  /** PSD only: prefer matching external font bytes over embedded document font binaries for Txt2. */
  preferResolvedFontBytes?: boolean;
  /** PSD only: reports each unique font binary used for Txt2 composition. */
  onFontUsed?: (font: { name: string; bytes: Uint8Array; origin: 'document' | 'resolved' }) => void;
  to: DesignFormat;
  renderPreview?: PackagePreviewRenderer;
}

export interface ConvertOptions {
  /** Set false to skip automatic PSD point-text composition. */
  generateTextLayout?: boolean;
  /** PSD/PSB only: return unchanged original bytes (default true); false forces a rebuild. */
  preserveOriginal?: boolean;
  /** PSD only: preserve original bit depth and color mode on rebuild (default true). */
  preserveColorMode?: boolean;
  /** PSD only: resolve missing font binaries (e.g. from system fonts) for Txt2 generation. */
  resolveFontBytes?: (query: { family: string; postScriptName?: string; weight?: number }) => Promise<Uint8Array | undefined>;
  /** PSD only: prefer matching external font bytes over embedded document font binaries for Txt2. */
  preferResolvedFontBytes?: boolean;
  /** PSD only: reports each unique font binary used for Txt2 composition. */
  onFontUsed?: (font: { name: string; bytes: Uint8Array; origin: 'document' | 'resolved' }) => void;
  /** PSD from `.cgpkg`: render bitmap previews for editable text only (requires `textPreviewRasterizer` or `rasterize`). */
  textPreviews?: boolean;
  /** Rasterizer used only for text previews, never for non-text nodes. */
  textPreviewRasterizer?: SceneRasterizer;
  from?: DesignFormat;
  to: DesignFormat;
  fileName?: string;
  outputFileName?: string;
  store?: AssetStore;
  limits?: Partial<FormatLimits>;
  pageId?: string;
  frameId?: string;
  /** `.cgpkg` 导入用栅格化钩子（见 ImportDesignOptions.rasterize）。 */
  rasterize?: SceneRasterizer;
  /** 文字栅格化（见 ImportDesignOptions.rasterizeText）。 */
  rasterizeText?: boolean;
  /** Required when exporting a .cgpkg, including its preview PNG. */
  renderPreview?: PackagePreviewRenderer;
}

export interface ConvertResult {
  bytes: Uint8Array;
  fileName: string;
  mime: string;
  from: DesignFormat;
  to: DesignFormat;
  document: UddDocument;
  /** Asset store holding font/image binaries referenced by `document`. */
  assets: AssetStore;
  original: ImportOriginal;
  warnings: Diagnostic[];
  unsupported: UddUnsupportedFeature[];
  degraded: UddDegradationRecord[];
  /** True when the output bytes are the untouched source file. */
  preservedOriginal?: boolean;
  /** Set when a rebuilt PSD reused native raw layer records for unchanged layers. */
  nativeDelta?: { preservedLayers: number; rewrittenLayers: number };
  /** Original bit depth and color mode preserved on a rebuilt PSD export. */
  preservedFormat?: { bitsPerChannel: number; colorMode: number };
}

function defaultExtension(format: DesignFormat): string {
  if (format === 'psd') return 'psd';
  if (format === 'sketch') return 'sketch';
  if (format === 'cgpkg') return 'cgpkg';
  return 'figma.json';
}

function baseName(fileName: string): string {
  const slash = Math.max(fileName.lastIndexOf('/'), fileName.lastIndexOf('\\'));
  const base = slash >= 0 ? fileName.slice(slash + 1) : fileName;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

/** Detect a supported input format from file bytes (Figma requires bridge JSON, not native .fig). */
export async function detectDesignFormat(bytes: Uint8Array): Promise<DesignFormat | undefined> {
  if (await detectPsd(bytes)) return 'psd';
  if (await detectSketch(bytes)) return 'sketch';
  if (await detectFigma(bytes)) return 'figma';
  if (detectCgpkg(bytes)) return 'cgpkg';
  return undefined;
}

/**
 * `.cgpkg` 是 ZIP 容器，首个条目为 `manifest.json`。
 *
 * 只看文件头里的条目名（不做解压）：包内容是 deflate 压缩的，
 * `canvas-gui` 字样在压缩数据里，文本嗅探会漏判。
 */
function detectCgpkg(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
    return false;
  }
  // 第一个 local file header 的文件名紧跟在 30 字节固定头之后。
  if (bytes.byteLength < 30) return false;
  const nameLength = bytes[26]! | (bytes[27]! << 8);
  if (nameLength === 0 || bytes.byteLength < 30 + nameLength) return false;
  const name = new TextDecoder('utf-8').decode(bytes.subarray(30, 30 + nameLength));
  if (name !== 'manifest.json') return false;
  // Sketch 也是 ZIP，但首条目是 document.json / meta.json，不会命中这里。
  return true;
}

/** Import PSD/PSB or Sketch bytes into a validated UDD document. */
export async function importDesign(
  bytes: Uint8Array,
  options: ImportDesignOptions = {}
): Promise<Result<ImportDesignResult>> {
  const format = options.from ?? (await detectDesignFormat(bytes));
  if (!format) {
    return failResult<ImportDesignResult>([
      formatError(STAGE, 'FORMAT_DETECT_FAILED', 'Input is not a supported PSD/PSB, Sketch or Figma bridge JSON file', {
        suggestion: 'Supported inputs: .psd, .psb, .sketch, .figma.json (native .fig is not supported)'
      })
    ]);
  }
  if (!DESIGN_FORMATS.includes(format)) {
    return failResult<ImportDesignResult>([
      formatError(STAGE, 'FORMAT_UNSUPPORTED', `Unsupported input format "${String(format)}"`)
    ]);
  }
  const store = options.store ?? new MemoryAssetStore();
  const fileName = options.fileName ?? `input.${defaultExtension(format)}`;
  if (format === 'cgpkg') {
    const unpacked = unpackPackage(bytes);
    if (!unpacked.ok || !unpacked.data) {
      return failResult<ImportDesignResult>(unpacked.errors, unpacked.warnings);
    }
    const sceneImported = await importSceneToUdd(unpacked.data, {
      fileName,
      sha256: sha256OfBytes(bytes),
      byteLength: bytes.byteLength,
      store,
      ...(options.rasterize ? { rasterize: options.rasterize } : {}),
      ...(options.rasterizeText ? { rasterizeText: options.rasterizeText } : {}),
      ...(options.textPreviews ? { textPreviews: true } : {}),
      ...(options.textPreviewRasterizer ? { textPreviewRasterizer: options.textPreviewRasterizer } : {})
    });
    if (!sceneImported.ok || !sceneImported.data) {
      return failResult<ImportDesignResult>(sceneImported.errors, sceneImported.warnings);
    }
    const data = sceneImported.data;
    const originalSha = sha256OfBytes(bytes);
    const original = await store.put(bytes, 'application/vnd.canvas-gui.package');
    return okResult<ImportDesignResult>(
      {
        format,
        document: data.document,
        assets: data.assets,
        original: {
          fileName,
          mime: 'application/vnd.canvas-gui.package',
          sha256: originalSha,
          byteLength: bytes.byteLength,
          ref: original.sha256
        },
        unsupported: data.unsupported,
        degraded: data.degraded,
        warnings: data.warnings
      },
      data.warnings
    );
  }
  const imported =
    format === 'psd'
      ? await importPsd(bytes, { ...options, fileName, store })
      : format === 'sketch'
        ? await importSketch(bytes, { ...options, fileName, store })
        : await importFigma(bytes, { ...options, fileName, store });
  if (!imported.ok || !imported.data) {
    return failResult<ImportDesignResult>(imported.errors, imported.warnings);
  }
  return okResult<ImportDesignResult>(
    { ...imported.data, format },
    [...imported.warnings, ...(imported.data.warnings ?? [])]
  );
}

/** Export a UDD document to PSD or Sketch bytes with structured degradation reporting. */
export async function exportDesign(
  document: UddDocument,
  options: ExportDesignOptions
): Promise<Result<ExportResult>> {
  if (!DESIGN_FORMATS.includes(options.to)) {
    return failResult<ExportResult>([
      formatError(STAGE, 'FORMAT_UNSUPPORTED', `Unsupported output format "${String(options.to)}"`, {
        suggestion: 'Supported outputs: psd, sketch, figma (bridge JSON for the bundled plugin)'
      })
    ]);
  }
  const fileName = options.fileName ?? `output.${defaultExtension(options.to)}`;
  if (options.to === 'psd') {
    return psdExporter.export(document, { ...options, fileName });
  }
  if (options.to === 'figma') {
    return exportFigmaBridge(document, { ...options, fileName });
  }
  if (options.to === 'cgpkg') return exportCgpkg(document, { ...options, fileName });
  const psdText = !options.pageId && !options.frameId && document.source.format === 'psd'
    ? await createTextLayoutCache(document, options.assets) : undefined;
  return sketchExporter.export(document, { ...options, fileName, psdText });
}

/** Convert PSD/PSB <-> Sketch (or same-format rebuild) via UDD. */
export async function convertDesign(bytes: Uint8Array, options: ConvertOptions): Promise<Result<ConvertResult>> {
  if (!DESIGN_FORMATS.includes(options.to)) {
    return failResult<ConvertResult>([
      formatError(STAGE, 'FORMAT_UNSUPPORTED', `Unsupported output format "${String(options.to)}"`, {
        suggestion: 'Supported outputs: psd, sketch, figma (bridge JSON for the bundled plugin)'
      })
    ]);
  }
  const from = options.from ?? (await detectDesignFormat(bytes));
  if (!from) {
    return failResult<ConvertResult>([
      formatError(STAGE, 'FORMAT_DETECT_FAILED', 'Input is not a supported PSD/PSB, Sketch or Figma bridge JSON file', {
        suggestion: 'Supported inputs: .psd, .psb, .sketch, .figma.json (native .fig is not supported)'
      })
    ]);
  }
  const inputName = options.fileName ?? `input.${defaultExtension(from)}`;
  const store = options.store ?? new MemoryAssetStore();
  const imported = await importDesign(bytes, {
    from,
    fileName: inputName,
    store,
    ...(options.limits ? { limits: options.limits } : {}),
    ...(options.rasterize ? { rasterize: options.rasterize } : {}),
    ...(options.rasterizeText ? { rasterizeText: options.rasterizeText } : {}),
    ...(options.to === 'psd' && (options.rasterize || options.textPreviews) && !options.rasterizeText ? { textPreviews: true } : {}),
    ...(options.to === 'psd' && options.textPreviewRasterizer ? { textPreviewRasterizer: options.textPreviewRasterizer } : {})
  });
  if (!imported.ok || !imported.data) {
    return failResult<ConvertResult>(imported.errors, imported.warnings);
  }
  const data = imported.data;
  const outputFileName =
    options.outputFileName ?? `${baseName(inputName)}.${defaultExtension(options.to)}`;
  // Preserve the complete package when no format change is requested.
  if (from === 'cgpkg' && options.to === 'cgpkg') {
    return okResult<ConvertResult>({ bytes: bytes.slice(), fileName: outputFileName, mime: data.original.mime,
      from, to: options.to, document: data.document, assets: data.assets, original: data.original,
      warnings: data.warnings, unsupported: [], degraded: [] }, data.warnings);
  }
  // The package preview supplies the PSD composite when all source nodes were converted.
  const compositePng = from === 'cgpkg' && options.to === 'psd' && options.rasterize &&
    data.unsupported.length === 0 && !options.pageId && !options.frameId
    ? unpackPackage(bytes).data?.preview
    : undefined;
  const exported = await exportDesign(data.document, {
    to: options.to,
    fileName: outputFileName,
    assets: data.assets,
    ...(options.to === 'psd' ? { generateTextLayout: options.rasterizeText ? false : options.generateTextLayout } : {}),
    ...(options.to === 'psd' && options.preserveOriginal !== undefined ? { preserveOriginal: options.preserveOriginal } : {}),
    ...(options.to === 'psd' && options.preserveColorMode !== undefined ? { preserveColorMode: options.preserveColorMode } : {}),
    ...(options.to === 'psd' && options.resolveFontBytes ? { resolveFontBytes: options.resolveFontBytes } : {}),
    ...(options.to === 'psd' && options.preferResolvedFontBytes ? { preferResolvedFontBytes: true } : {}),
    ...(options.to === 'psd' && options.onFontUsed ? { onFontUsed: options.onFontUsed } : {}),
    ...(compositePng ? { compositePng } : {}),
    ...(options.renderPreview ? { renderPreview: options.renderPreview } : {}),
    ...(options.pageId ? { pageId: options.pageId } : {}),
    ...(options.frameId ? { frameId: options.frameId } : {})
  });
  if (!exported.ok || !exported.data) {
    return failResult<ConvertResult>(
      exported.errors,
      [...data.warnings, ...exported.warnings].filter(
        (item, index, all) => all.findIndex((other) => JSON.stringify(other) === JSON.stringify(item)) === index
      )
    );
  }
  const output = exported.data;
  const warnings: Diagnostic[] = [];
  const seen = new Set<string>();
  for (const warning of [...imported.warnings, ...data.warnings, ...output.warnings]) {
    const key = `${warning.code}|${warning.stage}|${warning.nodeId ?? ''}|${warning.path ?? ''}|${warning.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    warnings.push(warning);
  }
  const degraded: UddDegradationRecord[] = [];
  const degradedSeen = new Set<string>();
  for (const record of [...data.degraded, ...output.degraded]) {
    const key = `${record.feature}|${record.strategy}|${record.nodeId ?? ''}|${record.path ?? ''}`;
    if (degradedSeen.has(key)) continue;
    degradedSeen.add(key);
    degraded.push(record);
  }
  return okResult<ConvertResult>(
    {
      bytes: output.bytes,
      fileName: output.fileName,
      mime: output.mime,
      from,
      to: options.to,
      document: data.document,
      assets: data.assets,
      original: data.original,
      warnings,
      unsupported: data.unsupported,
      degraded,
      ...(output.preservedOriginal ? { preservedOriginal: true } : {}),
      ...(output.nativeDelta ? { nativeDelta: output.nativeDelta } : {}),
      ...(output.preservedFormat ? { preservedFormat: output.preservedFormat } : {})
    },
    warnings
  );
}

/** Convenience capability report for supported format pairs. */
export function conversionCapabilities(options: { renderPreview?: PackagePreviewRenderer } = {}): Array<{ from: DesignFormat; to: DesignFormat; supported: boolean }> {
  const pairs: Array<{ from: DesignFormat; to: DesignFormat; supported: boolean }> = [];
  for (const from of DESIGN_FORMATS) {
    for (const to of DESIGN_FORMATS) {
      pairs.push({ from, to, supported: to !== 'cgpkg' || from === 'cgpkg' || Boolean(options.renderPreview) });
    }
  }
  return pairs;
}

export type { ExportResult, ImportResult };
