import { sha256OfText } from '@canvas-gui/core/schema';

export const PREVIEW_KEY = 'org.canvas-gui.text-preview.v1';
export const EFFECTS_KEY = 'org.canvas-gui.pixel-effects.v1';

// A changed Sketch layer invalidates its optional pixel cache. This is a cache
// key, not an authenticity check. Only local image entries are ever read.
// A save can reformat JSON or reorder object keys. Keep array order and
// every property value significant, including text, style and geometry.
export function sketchJsonKey(value: unknown) {
  return sha256OfText(JSON.stringify(value, (_, obj) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
    return Object.fromEntries(Object.keys(obj).sort().map(key => [key, obj[key]]));
  }));
}

export function sketchPreviewKey(layer: Record<string, unknown>, ...metadata: unknown[]): string {
  const { userInfo, ...content } = layer;
  return sketchJsonKey([content, ...metadata]);
}

export function matchesSketchKey(key: unknown, layer: Record<string, unknown>, ...metadata: unknown[]) {
  const { userInfo, ...content } = layer;
  return typeof key === 'string' && (key === sketchPreviewKey(layer, ...metadata) ||
    key === sha256OfText(JSON.stringify([content, ...metadata])));
}
