export {
  PSD_IMPORTER_ID,
  PSD_IMPORTER_VERSION,
  detectPsd,
  importPsd,
  psdImporter
} from './importer.js';
export { PSD_EXPORTER_ID, PSD_EXPORTER_VERSION, exportPsd, psdExporter, type PsdExportOptions } from './exporter.js';
export { resolveFontAssetForStyle, resolveLineHeightPx } from './font-resolve.js';
export type { UsedTxt2Font } from './generate-text-layout.js';
export { inspectPsdTextLayout, createTextLayoutCache } from './text-layout.js';
export type { HighDepthEdits, NativePixelBuffer } from './native-rebuild.js';
export type { IccOptions } from './icc-engine.js';
/** Native channel conversion with LittleCMS. Loaded only on explicit requests. */
export async function convertPsdIcc(input: Uint8Array, options: import('./icc-engine.js').IccOptions) {
  const { transformPsd } = await import('./icc.js');
  return transformPsd(input, options);
}
export type { ChannelEdit, ChannelEditOptions, Plane } from './channel-edit.js';
export async function editPsdChannels(input: Uint8Array, options: import('./channel-edit.js').ChannelEditOptions) {
  return (await import('./channel-edit.js')).editPsdChannels(input, options);
}
export async function preflightPsdFonts(input: Uint8Array, fonts: readonly Uint8Array[]) {
  return (await import('./font-preflight.js')).preflightPsdFonts(input, fonts);
}
export async function listPsdChannels(input: Uint8Array) {
  return (await import('./channel-edit.js')).listPsdChannels(input);
}
export { streamFlatPsb, type PsbSource } from './flat-psb.js';
