/**
 * Browser entry for `@canvas-gui/core/package/browser`.
 *
 * Pure `ArrayBuffer`/`Uint8Array` API: no `node:fs`, no Playwright, no Node built-ins.
 * Verification logic is shared with the Node entry, so both return identical results.
 */

export * from './types.js';
export * from './checksums.js';
export * from './json.js';
export * from '../shared/png.js';
export * from './zip.js';
export * from './pack.js';
export * from './unpack.js';
