/**
 * `@canvas-gui/agent/sdk` — Node SDK.
 * Composition only: `widget` builds nodes, `core` owns every scene semantic.
 */

export * from './result.js';
export * from './project.js';
export {
  FORMAT_CONVERT_VERSION,
  DESIGN_FORMATS,
  detectDesignFormat,
  importDesign,
  exportDesign,
  convertDesign,
  conversionCapabilities
} from '@canvas-gui/formats-convert';
export type {
  DesignFormat,
  ImportDesignOptions,
  ImportDesignResult,
  ExportDesignOptions,
  ConvertOptions,
  ConvertResult
} from '@canvas-gui/formats-convert';
export { renderPhotoshop, photoshopLayout, type PhotoshopJob } from './photoshop.js';
