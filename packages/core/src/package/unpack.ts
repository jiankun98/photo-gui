/**
 * `.cgpkg` unpacking and verification. Pure: no filesystem access, so the Node and
 * browser entries return identical results for the same archive.
 *
 * Import stops after verification: no package source is ever executed.
 */

import type { CgErrorShape, Result } from '../schema/errors.js';
import { failResult, okResult } from '../schema/errors.js';
import { COMPILED_HTML_PATH, LIMITS, PACKAGE_REQUIRED_FILES } from '../schema/limits.js';
import { checkRelativePath } from '../schema/paths.js';
import { validateManifestShape } from '../schema/scene-schema.js';
import { validateScene } from '../schema/validate.js';
import type { Scene, SceneNode } from '../schema/types.js';
import { sha256OfBytes } from '../shared/hash.js';
import { CHECKSUMS_FILE, parseChecksums } from './checksums.js';
import { readPngSize } from '../shared/png.js';
import { CANVAS_API_VERSION, PACKAGE_FORMAT, PACKAGE_VERSION, type PackageContents, type PackageManifest } from './types.js';
import { readZip } from './zip.js';

const STAGE = 'package.verify';

function issue(code: string, message: string, extra: Partial<CgErrorShape> = {}): CgErrorShape {
  return { code, message, stage: STAGE, ...extra };
}

const SOURCE_KIND_BY_EXTENSION: Record<string, 'css' | 'svg' | 'js'> = {
  '.css': 'css',
  '.svg': 'svg',
  '.js': 'js'
};

function extensionOf(path: string): string {
  const dot = path.lastIndexOf('.');
  return dot < 0 ? '' : path.slice(dot).toLowerCase();
}

/** Verify a package file map that has already been extracted. */
export function verifyPackageFiles(files: Map<string, Uint8Array>): Result<PackageContents> {
  const errors: CgErrorShape[] = [];
  const warnings: CgErrorShape[] = [];

  for (const required of PACKAGE_REQUIRED_FILES) {
    if (!files.has(required)) {
      errors.push(issue('PACKAGE_REQUIRED_FILE_MISSING', `Required file "${required}" is missing`, { path: required }));
    }
  }
  if (errors.length > 0) return failResult<PackageContents>(errors, warnings);

  const decoder = new TextDecoder('utf-8');
  const readText = (path: string): string => decoder.decode(files.get(path)!);

  let manifest: PackageManifest;
  try {
    manifest = JSON.parse(readText('manifest.json')) as PackageManifest;
  } catch (error) {
    return failResult<PackageContents>(
      [issue('PACKAGE_MANIFEST_INVALID', `manifest.json is not valid JSON: ${(error as Error).message}`, { path: 'manifest.json' })],
      warnings
    );
  }

  errors.push(...validateManifestShape(manifest));
  if (errors.length > 0) return failResult<PackageContents>(errors, warnings);

  if (manifest.format !== PACKAGE_FORMAT) {
    errors.push(issue('PACKAGE_FORMAT_INVALID', `format must be "${PACKAGE_FORMAT}"`, { path: 'manifest.json' }));
  }
  if (manifest.packageVersion !== PACKAGE_VERSION) {
    return failResult<PackageContents>(
      [
        issue(
          'PACKAGE_VERSION_UNSUPPORTED',
          `packageVersion ${manifest.packageVersion} is not supported (expected ${PACKAGE_VERSION})`,
          { path: 'manifest.json', suggestion: 'Migrate the package explicitly; unknown major versions are rejected' }
        )
      ],
      warnings
    );
  }
  if (manifest.canvasApiVersion !== CANVAS_API_VERSION) {
    errors.push(
      issue('PACKAGE_CANVAS_API_UNSUPPORTED', `canvasApiVersion ${manifest.canvasApiVersion} is not supported`, {
        path: 'manifest.json'
      })
    );
  }
  const expectedEntry = {
    scene: 'scene.json',
    preview: 'preview.png',
    compiled: COMPILED_HTML_PATH,
    renderReport: 'diagnostics/render-report.json'
  };
  for (const [key, expected] of Object.entries(expectedEntry)) {
    const actual = manifest.entry[key as keyof typeof expectedEntry];
    if (actual !== expected) {
      errors.push(
        issue('PACKAGE_ENTRY_INVALID', `manifest.entry.${key} must be "${expected}" but is "${actual}"`, {
          path: 'manifest.json'
        })
      );
    }
  }
  if (manifest.checksums !== CHECKSUMS_FILE) {
    errors.push(
      issue('PACKAGE_ENTRY_INVALID', `manifest.checksums must be "${CHECKSUMS_FILE}"`, { path: 'manifest.json' })
    );
  }
  if (errors.length > 0) return failResult<PackageContents>(errors, warnings);

  // --- checksums -----------------------------------------------------------------
  const parsed = parseChecksums(readText(CHECKSUMS_FILE));
  for (const line of parsed.malformed) {
    errors.push(issue('PACKAGE_CHECKSUMS_MALFORMED', `Malformed checksum line: ${line}`, { path: CHECKSUMS_FILE }));
  }
  for (const [path, expected] of parsed.entries) {
    if (path === CHECKSUMS_FILE) {
      errors.push(issue('PACKAGE_CHECKSUMS_MALFORMED', 'checksums.sha256 must not list itself', { path }));
      continue;
    }
    const data = files.get(path);
    if (!data) {
      errors.push(issue('PACKAGE_CHECKSUM_TARGET_MISSING', `Checksummed file "${path}" is missing`, { path }));
      continue;
    }
    const actual = sha256OfBytes(data);
    if (actual !== expected) {
      errors.push(
        issue('PACKAGE_CHECKSUM_MISMATCH', `Checksum mismatch for "${path}"`, {
          path,
          details: { expected, actual },
          suggestion: 'Re-export the package or restore the original file'
        })
      );
    }
  }
  for (const path of files.keys()) {
    if (path === CHECKSUMS_FILE) continue;
    if (!parsed.entries.has(path)) {
      errors.push(issue('PACKAGE_CHECKSUM_MISSING', `File "${path}" is not covered by checksums.sha256`, { path }));
    }
  }
  if (errors.length > 0) return failResult<PackageContents>(errors, warnings);

  // --- scene ---------------------------------------------------------------------
  let scene: Scene;
  try {
    scene = JSON.parse(readText('scene.json')) as Scene;
  } catch (error) {
    return failResult<PackageContents>(
      [issue('PACKAGE_SCENE_INVALID', `scene.json is not valid JSON: ${(error as Error).message}`, { path: 'scene.json' })],
      warnings
    );
  }

  const sources = new Map<string, string>();
  for (const [path, data] of files) {
    if (path.startsWith('nodes/')) sources.set(path, decoder.decode(data));
  }

  const validation = validateScene(scene, { sources });
  if (!validation.ok) {
    return failResult<PackageContents>(
      validation.errors.map((error) => ({ ...error, stage: STAGE })),
      validation.warnings
    );
  }
  warnings.push(...validation.warnings);

  if (scene.schemaVersion !== manifest.sceneSchemaVersion) {
    errors.push(
      issue(
        'PACKAGE_SCENE_VERSION_MISMATCH',
        `manifest.sceneSchemaVersion ${manifest.sceneSchemaVersion} does not match scene.schemaVersion ${scene.schemaVersion}`,
        { path: 'scene.json' }
      )
    );
  }

  // --- referenced files ----------------------------------------------------------
  for (const font of scene.assets?.fonts ?? []) {
    if (font.source === 'system-fallback') continue;
    const data = files.get(font.path);
    if (!data) {
      errors.push(issue('PACKAGE_ASSET_MISSING', `Font asset "${font.id}" file is missing`, { assetId: font.id, path: font.path }));
      continue;
    }
    if (data.byteLength > LIMITS.maxFontBytes) {
      errors.push(issue('PACKAGE_FILE_TOO_LARGE', `Font "${font.id}" exceeds ${LIMITS.maxFontBytes} bytes`, { assetId: font.id, path: font.path }));
    }
    if (sha256OfBytes(data) !== font.sha256) {
      errors.push(issue('PACKAGE_ASSET_HASH_MISMATCH', `Font asset "${font.id}" hash does not match`, { assetId: font.id, path: font.path }));
    }
  }
  for (const image of scene.assets?.images ?? []) {
    const data = files.get(image.path);
    if (!data) {
      errors.push(issue('PACKAGE_ASSET_MISSING', `Image asset "${image.id}" file is missing`, { assetId: image.id, path: image.path }));
      continue;
    }
    if (data.byteLength > LIMITS.maxImageBytes) {
      errors.push(issue('PACKAGE_FILE_TOO_LARGE', `Image "${image.id}" exceeds ${LIMITS.maxImageBytes} bytes`, { assetId: image.id, path: image.path }));
    }
    if (sha256OfBytes(data) !== image.sha256) {
      errors.push(issue('PACKAGE_ASSET_HASH_MISMATCH', `Image asset "${image.id}" hash does not match`, { assetId: image.id, path: image.path }));
    }
  }

  // Source files must be referenced by the matching node kind, and nothing else may live in nodes/.
  const referenced = new Map<string, 'css' | 'svg' | 'js'>();
  for (const style of scene.styles ?? []) referenced.set(style.source.path, 'css');
  const walk = (node: SceneNode): void => {
    if (node.type === 'svg') referenced.set(node.source.path, 'svg');
    if (node.type === 'canvas') referenced.set(node.source.path, 'js');
    if (node.type === 'group') node.children.forEach(walk);
  };
  walk(scene.root);

  for (const [path, data] of files) {
    if (!path.startsWith('nodes/')) continue;
    const kind = SOURCE_KIND_BY_EXTENSION[extensionOf(path)];
    if (!kind) {
      errors.push(
        issue('PACKAGE_SOURCE_EXTENSION_INVALID', `Source "${path}" must be .css, .svg or .js`, {
          path,
          suggestion: 'nodes/ only holds CSS, SVG and Canvas sources; HTML is never a source'
        })
      );
      continue;
    }
    if (data.byteLength > LIMITS.maxSourceBytes) {
      errors.push(issue('PACKAGE_SOURCE_TOO_LARGE', `Source "${path}" exceeds ${LIMITS.maxSourceBytes} bytes`, { path }));
    }
    const expected = referenced.get(path);
    if (!expected) {
      errors.push(issue('PACKAGE_SOURCE_UNREFERENCED', `Source "${path}" is not referenced by the scene`, { path }));
      continue;
    }
    if (expected !== kind) {
      errors.push(
        issue('PACKAGE_SOURCE_KIND_MISMATCH', `Source "${path}" is referenced as ${expected} but has a .${kind} extension`, {
          path
        })
      );
    }
  }
  for (const [path, kind] of referenced) {
    if (!files.has(path)) {
      errors.push(issue('PACKAGE_SOURCE_MISSING', `Referenced ${kind} source "${path}" is missing`, { path }));
    }
  }

  // --- preview -------------------------------------------------------------------
  const preview = files.get('preview.png')!;
  const previewSize = readPngSize(preview);
  if (!previewSize) {
    errors.push(issue('PACKAGE_PREVIEW_INVALID', 'preview.png is not a valid PNG', { path: 'preview.png' }));
  } else if (previewSize.width !== manifest.canvas.width || previewSize.height !== manifest.canvas.height) {
    errors.push(
      issue(
        'PACKAGE_PREVIEW_SIZE_MISMATCH',
        `preview.png is ${previewSize.width}x${previewSize.height} but manifest canvas is ${manifest.canvas.width}x${manifest.canvas.height}`,
        { path: 'preview.png' }
      )
    );
  }

  // --- manifest consistency ------------------------------------------------------
  if (
    manifest.canvas.width !== scene.canvas.width ||
    manifest.canvas.height !== scene.canvas.height
  ) {
    errors.push(
      issue('PACKAGE_CANVAS_MISMATCH', 'manifest.canvas does not match scene.canvas', { path: 'manifest.json' })
    );
  }
  const hasScripts = [...referenced.values()].includes('js');
  if (manifest.containsExecutableCode !== hasScripts) {
    errors.push(
      issue('PACKAGE_CAPABILITY_MISMATCH', 'manifest.containsExecutableCode does not match the scene', {
        path: 'manifest.json'
      })
    );
  }
  if (hasScripts && !manifest.capabilities.includes('scripts')) {
    errors.push(issue('PACKAGE_CAPABILITY_MISMATCH', 'manifest.capabilities must include "scripts"', { path: 'manifest.json' }));
  }

  for (const path of files.keys()) {
    const check = checkRelativePath(path);
    if (!check.ok) {
      errors.push(issue('PACKAGE_PATH_UNSAFE', `Entry "${path}" is unsafe: ${check.reason}`, { path }));
    }
  }

  if (errors.length > 0) return failResult<PackageContents>(errors, warnings);

  let renderReport: unknown;
  try {
    renderReport = JSON.parse(readText('diagnostics/render-report.json'));
  } catch (error) {
    return failResult<PackageContents>(
      [
        issue('PACKAGE_RENDER_REPORT_INVALID', `render-report.json is not valid JSON: ${(error as Error).message}`, {
          path: 'diagnostics/render-report.json'
        })
      ],
      warnings
    );
  }

  return okResult<PackageContents>(
    {
      manifest,
      scene,
      preview,
      compiledHtml: readText(COMPILED_HTML_PATH),
      renderReport,
      files,
      warnings
    },
    warnings
  );
}

/** Verify and unpack a `.cgpkg` archive. Never executes package content. */
export function unpackPackage(bytes: Uint8Array): Result<PackageContents> {
  const { files, errors } = readZip(bytes);
  if (errors.length > 0) return failResult<PackageContents>(errors, []);
  return verifyPackageFiles(files);
}
