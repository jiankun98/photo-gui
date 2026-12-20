/**
 * Browser-safe ZIP helpers for design file containers (Sketch, future exporters).
 * Fail closed: central directory limits, path safety and ZIP-bomb checks run before
 * any decompression; deterministic writing uses fixed timestamps and entry order.
 */

import { unzipSync, zipSync, type Zippable } from 'fflate';
import type { Diagnostic } from './types.js';
import { DEFAULT_FORMAT_LIMITS, type FormatLimits } from './types.js';

const STAGE = 'format.zip';
const FIXED_MTIME = new Date(Date.UTC(1980, 0, 1, 0, 0, 0));
const FIXED_LEVEL: ZipCompressionLevel = 6;
const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const MAX_EOCD_SEARCH = 0xffff + 22;
const ALLOWED_METHODS = new Set([0, 8]);
const UNIX_TYPE_MASK = 0xf000;
const UNIX_SYMLINK = 0xa000;
const UNIX_REGULAR = 0x8000;

export interface FormatZipScanEntry {
  path: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  directory: boolean;
}

export interface FormatZipScanResult {
  entries: FormatZipScanEntry[];
  errors: Diagnostic[];
}

function zipError(code: string, message: string, extra: Partial<Diagnostic> = {}): Diagnostic {
  return { code, message, stage: STAGE, ...extra };
}

function resolveLimits(limits?: Partial<FormatLimits>): FormatLimits {
  return { ...DEFAULT_FORMAT_LIMITS, ...(limits ?? {}) };
}

/** Relative POSIX path, no traversal, no absolute, no backslash. */
export function isSafeArchivePath(path: string): boolean {
  if (typeof path !== 'string' || path.length === 0 || path.length > 512) return false;
  if (path.includes('\\') || path.includes('\0')) return false;
  if (path.startsWith('/') || /^[a-zA-Z]:/.test(path)) return false;
  const segments = path.split('/');
  return !segments.some((segment) => segment === '' || segment === '.' || segment === '..');
}

function findEocd(view: DataView): number {
  const min = Math.max(0, view.byteLength - MAX_EOCD_SEARCH);
  for (let offset = view.byteLength - 22; offset >= min; offset -= 1) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE) return offset;
  }
  return -1;
}

/** Validate the central directory without decompressing any entry. */
export function scanFormatZip(bytes: Uint8Array, limits?: Partial<FormatLimits>): FormatZipScanResult {
  const resolved = resolveLimits(limits);
  const errors: Diagnostic[] = [];
  const entries: FormatZipScanEntry[] = [];
  if (bytes.byteLength < 22) {
    return { entries, errors: [zipError('FORMAT_ZIP_INVALID', 'Archive is too small to be a ZIP file')] };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findEocd(view);
  if (eocd < 0) {
    return { entries, errors: [zipError('FORMAT_ZIP_INVALID', 'ZIP end-of-central-directory record not found')] };
  }
  const declaredEntries = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  if (declaredEntries === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    return {
      entries,
      errors: [zipError('FORMAT_ZIP64_UNSUPPORTED', 'ZIP64 archives are not supported')]
    };
  }
  if (declaredEntries > resolved.maxArchiveEntries) {
    return {
      entries,
      errors: [
        zipError(
          'FORMAT_ZIP_TOO_MANY_ENTRIES',
          `Archive declares ${declaredEntries} entries (limit ${resolved.maxArchiveEntries})`
        )
      ]
    };
  }
  if (centralOffset + centralSize > bytes.byteLength) {
    return { entries, errors: [zipError('FORMAT_ZIP_INVALID', 'Central directory is out of bounds')] };
  }

  const decoder = new TextDecoder('utf-8');
  let offset = centralOffset;
  let totalUncompressed = 0;
  const seen = new Set<string>();
  const seenLower = new Map<string, string>();

  for (let index = 0; index < declaredEntries; index += 1) {
    if (offset + 46 > bytes.byteLength || view.getUint32(offset, true) !== CENTRAL_SIGNATURE) {
      errors.push(zipError('FORMAT_ZIP_INVALID', `Central directory entry ${index} is malformed`));
      break;
    }
    const versionMadeBy = view.getUint16(offset + 4, true);
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const externalAttrs = view.getUint32(offset + 38, true);
    const nameStart = offset + 46;
    const nameEnd = nameStart + nameLength;
    if (nameEnd > bytes.byteLength) {
      errors.push(zipError('FORMAT_ZIP_INVALID', `Central directory entry ${index} name is out of bounds`));
      break;
    }
    const path = decoder.decode(bytes.subarray(nameStart, nameEnd));
    offset = nameEnd + extraLength + commentLength;

    const isDirectory = path.endsWith('/');
    if (isDirectory) {
      if (uncompressedSize !== 0) {
        errors.push(zipError('FORMAT_ZIP_INVALID', `Directory entry "${path}" must be empty`, { path }));
      }
      continue;
    }
    if (!isSafeArchivePath(path)) {
      errors.push(zipError('FORMAT_PATH_UNSAFE', `Archive entry path "${path}" is unsafe`, { path }));
      continue;
    }
    if (seen.has(path)) {
      errors.push(zipError('FORMAT_PATH_DUPLICATE', `Duplicate archive entry "${path}"`, { path }));
      continue;
    }
    seen.add(path);
    const lower = path.toLowerCase();
    const conflict = seenLower.get(lower);
    if (conflict && conflict !== path) {
      errors.push(
        zipError('FORMAT_PATH_CASE_CONFLICT', `Entry paths "${conflict}" and "${path}" differ only by case`, { path })
      );
    } else {
      seenLower.set(lower, path);
    }
    if ((flags & 0x1) !== 0) {
      errors.push(zipError('FORMAT_ZIP_ENCRYPTED', `Entry "${path}" is encrypted`, { path }));
    }
    if (!ALLOWED_METHODS.has(method)) {
      errors.push(
        zipError('FORMAT_ZIP_METHOD_UNSUPPORTED', `Entry "${path}" uses unsupported compression method ${method}`, { path })
      );
    }
    const hostSystem = versionMadeBy >> 8;
    const unixType = hostSystem === 3 ? (externalAttrs >>> 16) & UNIX_TYPE_MASK : 0;
    if (unixType === UNIX_SYMLINK) {
      errors.push(zipError('FORMAT_PATH_UNSAFE', `Entry "${path}" is a symbolic link`, { path }));
    } else if (unixType !== 0 && unixType !== UNIX_REGULAR) {
      errors.push(zipError('FORMAT_PATH_UNSAFE', `Entry "${path}" is not a regular file`, { path }));
    }
    if (uncompressedSize === 0xffffffff || compressedSize === 0xffffffff) {
      errors.push(zipError('FORMAT_ZIP64_UNSUPPORTED', `Entry "${path}" uses ZIP64 sizes`, { path }));
    }
    if (uncompressedSize > resolved.maxEntryBytes) {
      errors.push(
        zipError(
          'FORMAT_ZIP_ENTRY_TOO_LARGE',
          `Entry "${path}" declares ${uncompressedSize} bytes (limit ${resolved.maxEntryBytes})`,
          { path }
        )
      );
    }
    if (uncompressedSize > 0 && compressedSize === 0) {
      errors.push(zipError('FORMAT_ZIP_INVALID', `Entry "${path}" has zero compressed size`, { path }));
    } else if (compressedSize > 0 && uncompressedSize / compressedSize > resolved.maxCompressionRatio) {
      errors.push(
        zipError(
          'FORMAT_ZIP_BOMB_SUSPECTED',
          `Entry "${path}" exceeds compression ratio ${resolved.maxCompressionRatio}:1`,
          { path }
        )
      );
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > resolved.maxTotalBytes) {
      errors.push(
        zipError(
          'FORMAT_ZIP_TOO_LARGE',
          `Archive declares more than ${resolved.maxTotalBytes} uncompressed bytes`
        )
      );
      break;
    }
    entries.push({ path, method, compressedSize, uncompressedSize, directory: false });
  }
  if (!errors.length && entries.length === 0) {
    errors.push(zipError('FORMAT_ZIP_EMPTY', 'Archive contains no file entries'));
  }
  return { entries, errors };
}

/** Validate and extract a ZIP archive; returns empty files when any check fails. */
export function readFormatZip(
  bytes: Uint8Array,
  limits?: Partial<FormatLimits>
): { files: Map<string, Uint8Array>; errors: Diagnostic[] } {
  const scan = scanFormatZip(bytes, limits);
  if (scan.errors.length > 0) return { files: new Map(), errors: scan.errors };
  let raw: Record<string, Uint8Array>;
  try {
    raw = unzipSync(bytes);
  } catch (error) {
    return {
      files: new Map(),
      errors: [zipError('FORMAT_ZIP_INVALID', `Archive cannot be decompressed: ${(error as Error).message}`)]
    };
  }
  const files = new Map<string, Uint8Array>();
  const errors: Diagnostic[] = [];
  const declared = new Map(scan.entries.map((entry) => [entry.path, entry]));
  for (const [path, data] of Object.entries(raw)) {
    const meta = declared.get(path);
    if (!meta) continue;
    if (data.byteLength !== meta.uncompressedSize) {
      errors.push(
        zipError(
          'FORMAT_ZIP_SIZE_MISMATCH',
          `Entry "${path}" decompressed to ${data.byteLength} bytes but declared ${meta.uncompressedSize}`,
          { path }
        )
      );
      continue;
    }
    files.set(path, data);
  }
  for (const path of declared.keys()) {
    if (!files.has(path)) {
      errors.push(zipError('FORMAT_ZIP_INVALID', `Entry "${path}" could not be extracted`, { path }));
    }
  }
  return { files: errors.length > 0 ? new Map() : files, errors };
}

export type ZipCompressionLevel = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

export interface WriteFormatZipOptions {
  /** Preserve insertion order instead of sorting paths; defaults to sorted. */
  preserveOrder?: boolean;
  level?: ZipCompressionLevel;
}

/** Deterministic ZIP writer used by exporters and test fixtures. */
export function writeFormatZip(files: Map<string, Uint8Array>, options: WriteFormatZipOptions = {}): Uint8Array {
  const level = options.level ?? FIXED_LEVEL;
  const paths = [...files.keys()];
  if (!options.preserveOrder) paths.sort();
  const data: Zippable = {};
  for (const path of paths) {
    if (!isSafeArchivePath(path)) throw new Error(`Unsafe zip path "${path}"`);
    const bytes = files.get(path);
    if (!bytes) continue;
    data[path] = [bytes, { level, mtime: FIXED_MTIME }];
  }
  return zipSync(data, { level, mtime: FIXED_MTIME });
}

export function isZipSignature(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}
