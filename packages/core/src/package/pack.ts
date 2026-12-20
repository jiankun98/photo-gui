/**
 * `.cgpkg` packing. Pure: no filesystem access, so the Node and browser entries
 * produce byte-identical archives for identical input.
 */

import { cgError } from '../schema/errors.js';
import { flattenNodes, validateScene } from '../schema/validate.js';
import type { Scene } from '../schema/types.js';
import { sha256OfBytes, sha256OfText } from '../shared/hash.js';
import { CHECKSUMS_FILE, buildChecksums } from './checksums.js';
import { stableStringify } from './json.js';
import { readPngSize } from '../shared/png.js';
import {
  CANVAS_API_VERSION,
  PACKAGE_FORMAT,
  PACKAGE_VERSION,
  type PackInput,
  type PackageManifest
} from './types.js';
import { assertZipWritable, writeDeterministicZip } from './zip.js';

const STAGE = 'package.pack';

/** Deterministic fallback when the caller does not supply a timestamp. */
export const DEFAULT_CREATED_AT = '1970-01-01T00:00:00.000Z';

export const PACKAGE_GENERATOR_NAME = 'canvas-gui';

export interface PackResult {
  bytes: Uint8Array;
  manifest: PackageManifest;
  files: Map<string, Uint8Array>;
}

export function sceneCapabilities(scene: Scene): string[] {
  const nodes = flattenNodes(scene.root);
  const capabilities = new Set<string>(['structured-dom']);
  if ((scene.styles ?? []).length > 0) capabilities.add('css');
  if (nodes.some((node) => node.type === 'svg')) capabilities.add('svg');
  if (nodes.some((node) => node.type === 'canvas')) capabilities.add('canvas2d');
  if ((scene.assets?.fonts ?? []).length > 0) capabilities.add('fonts');
  if ((scene.assets?.images ?? []).length > 0) capabilities.add('images');
  if (nodes.some((node) => node.type === 'canvas')) capabilities.add('scripts');
  return [...capabilities].sort();
}

function assertReferencesResolve(scene: Scene, input: PackInput): void {
  for (const font of scene.assets?.fonts ?? []) {
    // System fallback fonts are named references and have no embedded file.
    if (font.source === 'system-fallback') continue;
    if (!input.assets.has(font.path)) {
      throw cgError('PACKAGE_ASSET_MISSING', STAGE, `Font asset "${font.id}" file "${font.path}" is missing`, {
        assetId: font.id,
        path: font.path
      });
    }
  }
  for (const image of scene.assets?.images ?? []) {
    if (!input.assets.has(image.path)) {
      throw cgError('PACKAGE_ASSET_MISSING', STAGE, `Image asset "${image.id}" file "${image.path}" is missing`, {
        assetId: image.id,
        path: image.path
      });
    }
  }

  const checkSource = (ref: { path: string; sha256: string }, owner: string): void => {
    const content = input.sources.get(ref.path);
    if (content === undefined) {
      throw cgError('PACKAGE_SOURCE_MISSING', STAGE, `Source "${ref.path}" referenced by ${owner} is missing`, {
        path: ref.path
      });
    }
    const actual = sha256OfText(content);
    if (actual !== ref.sha256) {
      throw cgError(
        'PACKAGE_SOURCE_HASH_MISMATCH',
        STAGE,
        `Source "${ref.path}" hash does not match the scene reference`,
        { path: ref.path, suggestion: 'Re-write the source through core/scene so the hash is refreshed' }
      );
    }
  };

  for (const style of scene.styles ?? []) checkSource(style.source, `stylesheet "${style.id}"`);
  for (const node of flattenNodes(scene.root)) {
    if (node.type === 'svg' || node.type === 'canvas') {
      checkSource(node.source, `node "${node.id}"`);
    }
  }
}

export function buildManifest(input: PackInput): PackageManifest {
  const { scene } = input;
  return {
    format: PACKAGE_FORMAT,
    packageVersion: PACKAGE_VERSION,
    sceneSchemaVersion: scene.schemaVersion,
    createdAt: input.createdAt ?? DEFAULT_CREATED_AT,
    generator: {
      name: PACKAGE_GENERATOR_NAME,
      version: input.versions.generator ?? '0.1.0'
    },
    compilerVersion: input.versions.compiler,
    rendererVersion: input.versions.renderer,
    canvasApiVersion: CANVAS_API_VERSION,
    ...(input.versions.chromium ? { chromiumVersion: input.versions.chromium } : {}),
    entry: {
      scene: 'scene.json',
      preview: 'preview.png',
      compiled: 'compiled/index.html',
      renderReport: 'diagnostics/render-report.json'
    },
    canvas: {
      width: scene.canvas.width,
      height: scene.canvas.height,
      deviceScaleFactor: scene.canvas.deviceScaleFactor ?? 1
    },
    capabilities: sceneCapabilities(scene),
    containsExecutableCode: flattenNodes(scene.root).some((node) => node.type === 'canvas'),
    checksums: CHECKSUMS_FILE
  };
}

/** Build the package file map (manifest + scene + preview + compiled + report + assets + sources). */
export function buildPackageFiles(input: PackInput): { files: Map<string, Uint8Array>; manifest: PackageManifest } {
  const validation = validateScene(input.scene, { sources: input.sources });
  if (!validation.ok) {
    const first = validation.errors[0];
    throw cgError(first?.code ?? 'PACKAGE_SCENE_INVALID', STAGE, first?.message ?? 'Scene is invalid', {
      nodeId: first?.nodeId,
      assetId: first?.assetId,
      path: first?.path,
      details: { errors: validation.errors },
      suggestion: first?.suggestion ?? 'Fix the scene before exporting a package'
    });
  }

  const previewSize = readPngSize(input.preview);
  if (!previewSize) {
    throw cgError('PACKAGE_PREVIEW_INVALID', STAGE, 'preview.png is not a valid PNG', { path: 'preview.png' });
  }
  if (previewSize.width !== input.scene.canvas.width || previewSize.height !== input.scene.canvas.height) {
    throw cgError(
      'PACKAGE_PREVIEW_SIZE_MISMATCH',
      STAGE,
      `preview.png is ${previewSize.width}x${previewSize.height} but the canvas is ${input.scene.canvas.width}x${input.scene.canvas.height}`,
      { path: 'preview.png', suggestion: 'Re-render the preview from the compiled document' }
    );
  }

  assertReferencesResolve(input.scene, input);

  const encoder = new TextEncoder();
  const manifest = buildManifest(input);
  const files = new Map<string, Uint8Array>();

  files.set('manifest.json', encoder.encode(stableStringify(manifest)));
  files.set('scene.json', encoder.encode(stableStringify(input.scene)));
  files.set('preview.png', input.preview);
  files.set('compiled/index.html', encoder.encode(input.compiledHtml));
  files.set('diagnostics/render-report.json', encoder.encode(stableStringify(input.renderReport)));

  for (const [path, data] of input.assets) files.set(path, data);
  for (const [path, content] of input.sources) files.set(path, encoder.encode(content));

  files.set(CHECKSUMS_FILE, encoder.encode(buildChecksums(files)));
  return { files, manifest };
}

/** Build a deterministic `.cgpkg` archive. */
export function packPackage(input: PackInput): PackResult {
  const { files, manifest } = buildPackageFiles(input);
  assertZipWritable(files);
  const bytes = writeDeterministicZip(files);
  return { bytes, manifest, files };
}

/** Content hash of the archive bytes; used for determinism tests and provenance. */
export function packageDigest(bytes: Uint8Array): string {
  return sha256OfBytes(bytes);
}
