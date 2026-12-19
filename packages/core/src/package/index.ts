/**
 * Node entry for `@canvas-gui/core/package`.
 * Adds filesystem helpers on top of the pure pack/unpack implementation, which is
 * shared verbatim with the browser entry so both verify identically.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { cgError } from '../schema/errors.js';
import type { Result } from '../schema/errors.js';
import { unpackPackage } from './unpack.js';
import { packPackage, type PackResult } from './pack.js';
import type { PackInput, PackageContents } from './types.js';

export * from './types.js';
export * from './checksums.js';
export * from './json.js';
export * from '../shared/png.js';
export * from './zip.js';
export * from './pack.js';
export * from './unpack.js';

const STAGE = 'package.file';

/** Build a `.cgpkg` and write it to disk. */
export async function packPackageToFile(input: PackInput, outputFile: string): Promise<PackResult> {
  const result = packPackage(input);
  await fs.mkdir(path.dirname(outputFile), { recursive: true });
  await fs.writeFile(outputFile, result.bytes);
  return result;
}

/** Read a `.cgpkg` from disk and verify it. */
export async function unpackPackageFile(file: string): Promise<Result<PackageContents>> {
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await fs.readFile(file));
  } catch (error) {
    throw cgError('PACKAGE_FILE_NOT_FOUND', STAGE, `Cannot read package "${file}": ${(error as Error).message}`, {
      path: file
    });
  }
  return unpackPackage(bytes);
}
