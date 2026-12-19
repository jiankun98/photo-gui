/** Phase-1 hard limits, enforced by both the schema layer and the package reader. */
export const LIMITS = {
  maxNodes: 10_000,
  maxGroupDepth: 32,
  maxSourceBytes: 2 * 1024 * 1024,
  maxCanvasSourceBytes: 2 * 1024 * 1024,
  maxTextChars: 100_000,
  maxImageBytes: 64 * 1024 * 1024,
  maxFontBytes: 64 * 1024 * 1024,

  maxPackageEntries: 5_000,
  maxPackageUncompressedBytes: 256 * 1024 * 1024,
  maxPackageFileBytes: 64 * 1024 * 1024,
  maxPathLength: 240,
  maxCompressionRatio: 100
} as const;

export const PACKAGE_ALLOWED_EXTENSIONS = [
  '.json',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.svg',
  '.css',
  '.js',
  '.html',
  '.ttf',
  '.otf',
  '.woff',
  '.woff2',
  '.txt'
] as const;

export const PACKAGE_REQUIRED_FILES = [
  'manifest.json',
  'scene.json',
  'preview.png',
  'checksums.sha256',
  'compiled/index.html',
  'diagnostics/render-report.json'
] as const;

export const COMPILED_HTML_PATH = 'compiled/index.html';
