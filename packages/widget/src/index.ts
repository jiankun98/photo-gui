/**
 * `@canvas-gui/widget` — component contract for canvas-gui scenes.
 *
 * Single entry point. Depends only on `@canvas-gui/core/schema`:
 * no filesystem, no browser, no Node built-ins, no rendering, no whole-scene validation.
 */

export * from './types.js';
export * from './common.js';
export * from './style-catalog.js';
export * from './components.js';
export * from './registry.js';
export * from './examples.js';
