/**
 * Format adapter contracts and capability declarations.
 *
 * Every importer/exporter returns structured diagnostics and an explicit fidelity report.
 * Browser-safe: no Node built-ins.
 */

import type { CgErrorShape, Result } from '@canvas-gui/core/schema';
import type {
  AssetStore,
  UddDegradationRecord,
  UddDocument,
  UddFidelity,
  UddUnsupportedFeature
} from '@canvas-gui/document';

export type Diagnostic = CgErrorShape;
export type Fidelity = UddFidelity;
export type { UddDegradationRecord, UddUnsupportedFeature };

export interface FormatCapability {
  /** Stable format id, e.g. 'psd' | 'sketch' | 'figma'. */
  format: string;
  read: boolean | 'partial';
  write: boolean | 'partial';
  /** Current maximum fidelity claim for the implemented direction. */
  fidelity: Fidelity;
  requiresOfficialClient?: boolean;
  notes: string[];
}

export interface FormatLimits {
  maxArchiveEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
  maxCompressionRatio: number;
  maxImagePixels: number;
}

export const DEFAULT_FORMAT_LIMITS: FormatLimits = {
  maxArchiveEntries: 10_000,
  maxEntryBytes: 256 * 1024 * 1024,
  maxTotalBytes: 512 * 1024 * 1024,
  maxCompressionRatio: 200,
  maxImagePixels: 100_000_000
};

export interface ImportOriginal {
  fileName: string;
  mime: string;
  sha256: string;
  byteLength: number;
  /** Content-addressed key in the returned AssetStore. */
  ref: string;
}

export interface ImportOptions {
  fileName?: string;
  /** Caller-provided store (e.g. IndexedDB in a worker). Defaults to a MemoryAssetStore. */
  store?: AssetStore;
  limits?: Partial<FormatLimits>;
  signal?: AbortSignal;
}

export interface ImportResult {
  document: UddDocument;
  warnings: Diagnostic[];
  unsupported: UddUnsupportedFeature[];
  degraded: UddDegradationRecord[];
  original: ImportOriginal;
  assets: AssetStore;
}

export interface ExportOptions {
  fileName?: string;
  /** Content-addressed store holding image/font binaries referenced by the UDD. */
  assets?: AssetStore;
  /** Page/artboard selection; defaults to the first page and its first frame. */
  pageId?: string;
  frameId?: string;
  /** Optional flattened PNG matching the selected canvas, for formats that store a composite. */
  compositePng?: Uint8Array;
}

export interface ExportResult {
  bytes: Uint8Array;
  fileName: string;
  mime: string;
  warnings: Diagnostic[];
  degraded: UddDegradationRecord[];
  /** True when the exporter returned the original source bytes without rebuilding. */
  preservedOriginal?: boolean;
  /** Set when a rebuilt PSD reused native raw layer records for unchanged layers. */
  nativeDelta?: { preservedLayers: number; rewrittenLayers: number };
  /** Original bit depth and color mode preserved on a rebuilt PSD export. */
  preservedFormat?: { bitsPerChannel: number; colorMode: number };
}

export interface FormatImporter {
  readonly id: string;
  readonly version: string;
  readonly format: string;
  readonly mime: string;
  readonly capability: FormatCapability;
  detect(input: Uint8Array): Promise<boolean>;
  import(input: Uint8Array, options?: ImportOptions): Promise<Result<ImportResult>>;
}

export interface FormatExporter {
  readonly id: string;
  readonly version: string;
  readonly format: string;
  readonly capability: FormatCapability;
  export(document: UddDocument, options?: ExportOptions): Promise<Result<ExportResult>>;
}

export function formatError(
  stage: string,
  code: string,
  message: string,
  extra: Partial<Diagnostic> = {}
): Diagnostic {
  return { code, message, stage, ...extra };
}

export function warn(
  stage: string,
  warnings: Diagnostic[],
  code: string,
  message: string,
  extra: Partial<Diagnostic> = {}
): void {
  warnings.push(formatError(stage, code, message, extra));
}
