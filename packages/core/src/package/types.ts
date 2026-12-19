import type { CgErrorShape } from '../schema/errors.js';
import type { Scene } from '../schema/types.js';

export const PACKAGE_FORMAT = 'canvas-gui.package';
export const PACKAGE_VERSION = 1;
export const CANVAS_API_VERSION = 1;

export interface PackageManifest {
  format: typeof PACKAGE_FORMAT;
  packageVersion: number;
  sceneSchemaVersion: number;
  createdAt: string;
  generator: { name: string; version: string };
  compilerVersion: string;
  rendererVersion: string;
  canvasApiVersion: number;
  chromiumVersion?: string;
  entry: {
    scene: string;
    preview: string;
    compiled: string;
    renderReport: string;
  };
  canvas: { width: number; height: number; deviceScaleFactor: number };
  capabilities: string[];
  containsExecutableCode: boolean;
  checksums: string;
}

export interface PackageFile {
  path: string;
  data: Uint8Array;
}

export interface PackInput {
  scene: Scene;
  /** Source text by package path (`nodes/*.css|svg|js`). */
  sources: Map<string, string>;
  /** Binary assets by package path (`assets/**`). */
  assets: Map<string, Uint8Array>;
  preview: Uint8Array;
  compiledHtml: string;
  renderReport: unknown;
  versions: {
    generator?: string;
    compiler: string;
    renderer: string;
    chromium?: string;
  };
  createdAt?: string;
}

export interface PackageContents {
  manifest: PackageManifest;
  scene: Scene;
  preview: Uint8Array;
  compiledHtml: string;
  renderReport: unknown;
  /** Every entry in the package, keyed by path. */
  files: Map<string, Uint8Array>;
  warnings: CgErrorShape[];
}
