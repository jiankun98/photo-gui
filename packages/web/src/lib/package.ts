/**
 * Package loading for the read-only viewer.
 * Uses only `@canvas-gui/core/package/browser`: no Node modules, no network, no execution.
 */

import { unpackPackage } from '@canvas-gui/core/package/browser';
import type { PackageContents } from '@canvas-gui/core/package/browser';
import type { CgErrorShape } from '@canvas-gui/core/schema';

export interface LoadResult {
  ok: boolean;
  fileName: string;
  bytes: number;
  contents?: PackageContents;
  errors: CgErrorShape[];
  warnings: CgErrorShape[];
}

export const PACKAGE_EXTENSION = '.cgpkg';

export function isPackageFileName(name: string): boolean {
  return name.toLowerCase().endsWith(PACKAGE_EXTENSION);
}

function rejectOther(fileName: string): LoadResult {
  return {
    ok: false,
    fileName,
    bytes: 0,
    errors: [
      {
        code: 'VIEWER_UNSUPPORTED_FILE',
        message: `只接受 ${PACKAGE_EXTENSION} 设计文件，收到 "${fileName}"`,
        stage: 'viewer.open',
        path: fileName,
        suggestion: 'HTML、PNG、裸 scene.json 与其他设计格式都不是导入入口'
      }
    ],
    warnings: []
  };
}

/** Read and fully verify a `.cgpkg`. Nothing is executed and nothing is written back. */
export async function loadPackageFile(file: File): Promise<LoadResult> {
  if (!isPackageFileName(file.name)) return rejectOther(file.name);

  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch (error) {
    return {
      ok: false,
      fileName: file.name,
      bytes: 0,
      errors: [
        {
          code: 'VIEWER_FILE_READ_FAILED',
          message: `无法读取文件：${(error as Error).message}`,
          stage: 'viewer.open',
          path: file.name,
          suggestion: '确认文件未被占用或损坏后重试'
        }
      ],
      warnings: []
    };
  }

  const result = unpackPackage(bytes);
  if (!result.ok || !result.data) {
    return { ok: false, fileName: file.name, bytes: bytes.byteLength, errors: result.errors, warnings: result.warnings };
  }

  return {
    ok: true,
    fileName: file.name,
    bytes: bytes.byteLength,
    contents: result.data,
    errors: [],
    warnings: result.warnings
  };
}

/** Package-relative entries of a given kind, sorted. */
export function listEntries(contents: PackageContents, prefix: string): string[] {
  return [...contents.files.keys()].filter((path) => path.startsWith(prefix)).sort();
}

export function readText(contents: PackageContents, path: string): string {
  const data = contents.files.get(path);
  if (!data) return '';
  return new TextDecoder('utf-8').decode(data);
}
