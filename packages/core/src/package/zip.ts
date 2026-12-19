/**
 * Deterministic ZIP writing and fail-closed ZIP reading.
 *
 * Reading parses the central directory first so entry count, path safety, declared sizes
 * and compression ratio are checked BEFORE a single byte is decompressed.
 * No Node built-ins are used: this module is shared by the Node and browser entries.
 */

import { unzipSync, zipSync, type Zippable } from 'fflate';
import { cgError } from '../schema/errors.js';
import type { CgErrorShape } from '../schema/errors.js';
import { LIMITS } from '../schema/limits.js';
import { checkRelativePath, hasAllowedExtension, isNodesHtmlPath } from '../schema/paths.js';
import { COMPILED_HTML_PATH } from '../schema/limits.js';

const STAGE = 'package.zip';

/** Fixed DOS timestamp so the same input always produces the same bytes. */
const FIXED_MTIME = new Date(Date.UTC(1980, 0, 1, 0, 0, 0));
const FIXED_LEVEL = 6;

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const MAX_EOCD_SEARCH = 0xffff + 22;

const ALLOWED_METHODS = new Set([0, 8]);
const UNIX_SYMLINK = 0xa000;
const UNIX_TYPE_MASK = 0xf000;
const UNIX_REGULAR = 0x8000;

export interface ZipEntryMeta {
  path: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  /** Unix file type bits from the external attributes, or 0 when unavailable. */
  unixType: number;
  encrypted: boolean;
}

export interface ZipScanResult {
  entries: ZipEntryMeta[];
  errors: CgErrorShape[];
}

function zipError(code: string, message: string, extra: Partial<CgErrorShape> = {}): CgErrorShape {
  return { code, message, stage: STAGE, ...extra };
}

/**
 * Canonical entry order: fixed core files first, then every other path in byte order.
 * The order is part of the format so two exports of the same content are byte-identical.
 */
export function canonicalEntryOrder(paths: string[]): string[] {
  const fixed = ['manifest.json', 'scene.json', 'preview.png', 'checksums.sha256'];
  const rest = paths.filter((path) => !fixed.includes(path)).sort();
  return [...fixed.filter((path) => paths.includes(path)), ...rest];
}

/** Write a deterministic ZIP: fixed order, fixed timestamp, fixed compression level. */
export function writeDeterministicZip(files: Map<string, Uint8Array>): Uint8Array {
  const data: Zippable = {};
  for (const path of canonicalEntryOrder([...files.keys()])) {
    const bytes = files.get(path);
    if (!bytes) continue;
    data[path] = [bytes, { level: FIXED_LEVEL, mtime: FIXED_MTIME }];
  }
  return zipSync(data, { level: FIXED_LEVEL, mtime: FIXED_MTIME });
}

function findEndOfCentralDirectory(view: DataView): number {
  const min = Math.max(0, view.byteLength - MAX_EOCD_SEARCH);
  for (let offset = view.byteLength - 22; offset >= min; offset -= 1) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE) return offset;
  }
  return -1;
}

/** Parse and validate the central directory without decompressing anything. */
export function scanZip(bytes: Uint8Array): ZipScanResult {
  const errors: CgErrorShape[] = [];
  const entries: ZipEntryMeta[] = [];

  if (bytes.byteLength < 22) {
    return { entries, errors: [zipError('PACKAGE_ZIP_INVALID', 'Archive is too small to be a ZIP file')] };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findEndOfCentralDirectory(view);
  if (eocd < 0) {
    return { entries, errors: [zipError('PACKAGE_ZIP_INVALID', 'ZIP end-of-central-directory record not found')] };
  }

  const declaredEntries = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);

  if (declaredEntries === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    return {
      entries,
      errors: [
        zipError('PACKAGE_ZIP64_UNSUPPORTED', 'ZIP64 archives are not supported in phase 1', {
          suggestion: 'Re-export the package with the canvas-gui exporter'
        })
      ]
    };
  }

  if (declaredEntries > LIMITS.maxPackageEntries) {
    return {
      entries,
      errors: [
        zipError('PACKAGE_TOO_MANY_ENTRIES', `Archive declares ${declaredEntries} entries (limit ${LIMITS.maxPackageEntries})`)
      ]
    };
  }

  if (centralOffset + centralSize > bytes.byteLength) {
    return { entries, errors: [zipError('PACKAGE_ZIP_INVALID', 'Central directory is out of bounds')] };
  }

  const decoder = new TextDecoder('utf-8');
  let offset = centralOffset;
  let totalUncompressed = 0;
  const seen = new Set<string>();
  const seenLower = new Map<string, string>();

  for (let index = 0; index < declaredEntries; index += 1) {
    if (offset + 46 > bytes.byteLength || view.getUint32(offset, true) !== CENTRAL_SIGNATURE) {
      errors.push(zipError('PACKAGE_ZIP_INVALID', `Central directory entry ${index} is malformed`));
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
      errors.push(zipError('PACKAGE_ZIP_INVALID', `Central directory entry ${index} name is out of bounds`));
      break;
    }
    const path = decoder.decode(bytes.subarray(nameStart, nameEnd));
    offset = nameEnd + extraLength + commentLength;

    const hostSystem = versionMadeBy >> 8;
    const unixType = hostSystem === 3 ? (externalAttrs >>> 16) & UNIX_TYPE_MASK : 0;

    entries.push({
      path,
      method,
      compressedSize,
      uncompressedSize,
      unixType,
      encrypted: (flags & 0x1) !== 0
    });

    if (path.endsWith('/')) {
      errors.push(zipError('PACKAGE_ENTRY_INVALID', `Directory entry "${path}" is not allowed`, { path }));
      continue;
    }
    const pathCheck = checkRelativePath(path);
    if (!pathCheck.ok) {
      errors.push(zipError('PACKAGE_PATH_UNSAFE', `Entry path "${path}" is unsafe: ${pathCheck.reason}`, { path }));
      continue;
    }
    if (seen.has(path)) {
      errors.push(zipError('PACKAGE_PATH_DUPLICATE', `Duplicate entry path "${path}"`, { path }));
      continue;
    }
    seen.add(path);
    const lower = path.toLowerCase();
    const conflict = seenLower.get(lower);
    if (conflict && conflict !== path) {
      errors.push(
        zipError('PACKAGE_PATH_CASE_CONFLICT', `Entry paths "${conflict}" and "${path}" differ only by case`, { path })
      );
    } else {
      seenLower.set(lower, path);
    }

    if (unixType !== 0 && unixType !== UNIX_REGULAR) {
      errors.push(
        zipError(
          'PACKAGE_ENTRY_NOT_REGULAR_FILE',
          unixType === UNIX_SYMLINK ? `Entry "${path}" is a symbolic link` : `Entry "${path}" is not a regular file`,
          { path, suggestion: 'Packages must contain regular files only' }
        )
      );
    }
    if ((flags & 0x1) !== 0) {
      errors.push(zipError('PACKAGE_ENTRY_ENCRYPTED', `Entry "${path}" is encrypted`, { path }));
    }
    if (!ALLOWED_METHODS.has(method)) {
      errors.push(zipError('PACKAGE_ENTRY_METHOD_UNSUPPORTED', `Entry "${path}" uses compression method ${method}`, { path }));
    }
    if (uncompressedSize === 0xffffffff || compressedSize === 0xffffffff) {
      errors.push(zipError('PACKAGE_ZIP64_UNSUPPORTED', `Entry "${path}" uses ZIP64 sizes`, { path }));
    }
    if (uncompressedSize > LIMITS.maxPackageFileBytes) {
      errors.push(
        zipError(
          'PACKAGE_FILE_TOO_LARGE',
          `Entry "${path}" declares ${uncompressedSize} bytes (limit ${LIMITS.maxPackageFileBytes})`,
          { path }
        )
      );
    }
    if (uncompressedSize > 0 && compressedSize === 0) {
      errors.push(zipError('PACKAGE_COMPRESSION_RATIO_EXCEEDED', `Entry "${path}" has a zero compressed size`, { path }));
    } else if (compressedSize > 0 && uncompressedSize / compressedSize > LIMITS.maxCompressionRatio) {
      errors.push(
        zipError(
          'PACKAGE_COMPRESSION_RATIO_EXCEEDED',
          `Entry "${path}" exceeds the ${LIMITS.maxCompressionRatio}:1 compression ratio`,
          { path, suggestion: 'The archive looks like a ZIP bomb and is rejected without decompression' }
        )
      );
    }

    totalUncompressed += uncompressedSize;
    if (totalUncompressed > LIMITS.maxPackageUncompressedBytes) {
      errors.push(
        zipError(
          'PACKAGE_TOO_LARGE',
          `Archive declares more than ${LIMITS.maxPackageUncompressedBytes} uncompressed bytes`,
          { suggestion: 'The archive is rejected without decompression' }
        )
      );
      break;
    }

    if (!hasAllowedExtension(path) && !isRequiredPackageFile(path)) {
      errors.push(zipError('PACKAGE_EXTENSION_FORBIDDEN', `Entry "${path}" has a forbidden extension`, { path }));
    }
    if (path.toLowerCase().endsWith('.html') && path !== COMPILED_HTML_PATH) {
      errors.push(
        zipError('PACKAGE_HTML_FORBIDDEN', `HTML is only allowed at ${COMPILED_HTML_PATH}`, {
          path,
          suggestion: 'HTML is a compile output; it can never be an input or a node source'
        })
      );
    }
    if (isNodesHtmlPath(path)) {
      errors.push(zipError('PACKAGE_HTML_FORBIDDEN', `HTML sources are not allowed under nodes/`, { path }));
    }
  }

  if (entries.length !== declaredEntries) {
    errors.push(
      zipError('PACKAGE_ZIP_INVALID', `Expected ${declaredEntries} entries but parsed ${entries.length}`)
    );
  }

  return { entries, errors };
}

function isRequiredPackageFile(path: string): boolean {
  return (
    path === 'manifest.json' ||
    path === 'scene.json' ||
    path === 'preview.png' ||
    path === 'checksums.sha256' ||
    path === COMPILED_HTML_PATH ||
    path === 'diagnostics/render-report.json'
  );
}

/**
 * Scan, validate and then extract. Returns `undefined` data when any limit or safety
 * check fails: nothing is decompressed in that case.
 */
export function readZip(bytes: Uint8Array): { files: Map<string, Uint8Array>; errors: CgErrorShape[] } {
  const scan = scanZip(bytes);
  if (scan.errors.length > 0) return { files: new Map(), errors: scan.errors };

  let raw: Record<string, Uint8Array>;
  try {
    raw = unzipSync(bytes);
  } catch (error) {
    return {
      files: new Map(),
      errors: [zipError('PACKAGE_ZIP_INVALID', `Archive cannot be decompressed: ${(error as Error).message}`)]
    };
  }

  const files = new Map<string, Uint8Array>();
  const errors: CgErrorShape[] = [];
  const declared = new Map(scan.entries.map((entry) => [entry.path, entry]));

  for (const [path, data] of Object.entries(raw)) {
    const meta = declared.get(path);
    if (!meta) {
      errors.push(zipError('PACKAGE_ZIP_INVALID', `Entry "${path}" is missing from the central directory`, { path }));
      continue;
    }
    if (data.byteLength !== meta.uncompressedSize) {
      errors.push(
        zipError(
          'PACKAGE_ENTRY_SIZE_MISMATCH',
          `Entry "${path}" decompressed to ${data.byteLength} bytes but declares ${meta.uncompressedSize}`,
          { path }
        )
      );
      continue;
    }
    files.set(path, data);
  }

  for (const path of declared.keys()) {
    if (!files.has(path)) {
      errors.push(zipError('PACKAGE_ZIP_INVALID', `Entry "${path}" could not be extracted`, { path }));
    }
  }

  return { files, errors };
}

export function assertZipWritable(files: Map<string, Uint8Array>): void {
  for (const [path, data] of files) {
    const check = checkRelativePath(path);
    if (!check.ok) {
      throw cgError('PACKAGE_PATH_UNSAFE', STAGE, `Cannot pack "${path}": ${check.reason}`, { path });
    }
    if (data.byteLength > LIMITS.maxPackageFileBytes) {
      throw cgError('PACKAGE_FILE_TOO_LARGE', STAGE, `"${path}" exceeds ${LIMITS.maxPackageFileBytes} bytes`, { path });
    }
  }
  if (files.size > LIMITS.maxPackageEntries) {
    throw cgError('PACKAGE_TOO_MANY_ENTRIES', STAGE, `Package has ${files.size} entries (limit ${LIMITS.maxPackageEntries})`);
  }
}
