/**
 * Sketch `.sketch` importer.
 *
 * A `.sketch` file is a ZIP container with JSON pages plus image binaries. This importer
 * reads document.json/meta.json/pages/*.json, extracts image assets, maps supported layer
 * types to UDD and records every unsupported or degraded feature explicitly.
 */

import {
  failResult,
  okResult,
  sha1OfBytes,
  sha256OfBytes,
  sha256OfText,
  type CgErrorShape,
  type Result
} from '@canvas-gui/core/schema';
import {
  MemoryAssetStore,
  textPreviewSignature,
  createUddDocument,
  validateUddDocument,
  type AssetStore,
  type UddComponentDefinition,
  type UddDegradationRecord,
  type UddDocument,
  type UddFill,
  type UddFrame,
  type UddImageAsset,
  type UddNode,
  type UddPage,
  type UddShapeData,
  type UddStroke,
  type UddTextRun,
  type UddTextStyle,
  type UddUnsupportedFeature,
  type UddVectorPath
} from '@canvas-gui/document';
import { formatError, pixelEffects, readFormatZip, scanFormatZip, type ImportOptions, type ImportResult } from '@canvas-gui/formats-shared';
import { EFFECTS_KEY, PREVIEW_KEY, matchesSketchKey, sketchJsonKey } from './text-preview.js';

export const SKETCH_IMPORTER_ID = '@canvas-gui/formats-sketch';
export const SKETCH_IMPORTER_VERSION = '0.1.0';
const STAGE = 'format.sketch';
const MIME = 'application/vnd.sketch';
const ZIP_MIME = 'application/zip';

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as JsonRecord) : undefined;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

class IdAllocator {
  private readonly used = new Set<string>();
  private counter = 0;

  allocate(raw: unknown, prefix: string): string {
    const base = asString(raw)
      .replace(/[^A-Za-z0-9_-]/g, '-')
      .replace(/^-+|-+$/g, '');
    const stem = base.length > 0 ? base : `${prefix}-${(this.counter += 1)}`;
    let candidate = stem;
    let suffix = 2;
    while (this.used.has(candidate)) {
      candidate = `${stem}-${suffix}`;
      suffix += 1;
    }
    this.used.add(candidate);
    return candidate;
  }
}

function parseSketchPoint(value: unknown): { x: number; y: number } | undefined {
  if (typeof value !== 'string') return undefined;
  const match = /^\s*\{\s*([-+]?[0-9.eE]+)\s*,\s*([-+]?[0-9.eE]+)\s*\}\s*$/.exec(value);
  if (!match) return undefined;
  const x = Number(match[1]);
  const y = Number(match[2]);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
  return { x, y };
}

function sketchColor(value: unknown): string | undefined {
  const color = asRecord(value);
  if (!color) return undefined;
  const r = Math.round(clamp01(asNumber(color.red, 0)) * 255);
  const g = Math.round(clamp01(asNumber(color.green, 0)) * 255);
  const b = Math.round(clamp01(asNumber(color.blue, 0)) * 255);
  const a = clamp01(asNumber(color.alpha, 1));
  if (a >= 0.999) {
    return `#${[r, g, b].map((part) => part.toString(16).padStart(2, '0')).join('')}`;
  }
  return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(4))})`;
}

function colorFromAny(value: unknown): string | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  if (record._class === 'color' || 'red' in record) return sketchColor(record);
  return undefined;
}

const SKETCH_BLEND_MODE_NAMES: Record<number, string> = {
  0: 'normal',
  1: 'darken',
  2: 'multiply',
  3: 'color burn',
  4: 'lighten',
  5: 'screen',
  6: 'color dodge',
  7: 'overlay',
  8: 'soft light',
  9: 'hard light',
  10: 'difference',
  11: 'exclusion',
  12: 'hue',
  13: 'saturation',
  14: 'color',
  15: 'luminosity'
};

function sketchBlendModeName(code: number): string | undefined {
  return SKETCH_BLEND_MODE_NAMES[code];
}

function fillOpacityOf(fill: JsonRecord): number {
  const settings = asRecord(fill.contextSettings);
  const opacity = asNumber(settings?.opacity, 1);
  return clamp01(opacity);
}

function parseGradient(gradientValue: unknown): Extract<UddFill, { type: 'gradient' }> | undefined {
  const gradient = asRecord(gradientValue);
  if (!gradient) return undefined;
  const stops = asArray(gradient.stops)
    .map((stopValue) => {
      const stop = asRecord(stopValue);
      if (!stop) return undefined;
      const color = sketchColor(stop.color);
      if (!color) return undefined;
      return { position: clamp01(asNumber(stop.position, 0)), color };
    })
    .filter((stop): stop is { position: number; color: string } => stop !== undefined)
    .sort((a, b) => a.position - b.position);
  if (stops.length < 2) return undefined;
  const typeNumber = asNumber(gradient.gradientType, 0);
  const gradientType = typeNumber === 1 ? 'radial' : typeNumber === 2 ? 'angular' : 'linear';
  const from = parseSketchPoint(gradient.from);
  const to = parseSketchPoint(gradient.to);
  return {
    type: 'gradient',
    gradientType,
    stops,
    ...(from ? { from } : {}),
    ...(to ? { to } : {})
  };
}

async function parseFills(
  style: JsonRecord | undefined,
  ctx: ParseContext,
  nodeId: string,
  frameWidth: number,
  frameHeight: number
): Promise<UddFill[]> {
  const fills: UddFill[] = [];
  for (const raw of asArray(style?.fills)) {
    const fill = asRecord(raw);
    if (!fill || fill.isEnabled === false) continue;
    const fillType = asNumber(fill.fillType, 0);
    if (fillType === 0) {
      const color = colorFromAny(fill.color);
      if (!color) continue;
      const entry: Extract<UddFill, { type: 'solid' }> = { type: 'solid', color };
      const opacity = fillOpacityOf(fill);
      if (opacity < 0.999) entry.opacity = opacity;
      fills.push(entry);
    } else if (fillType === 1) {
      const gradient = parseGradient(fill.gradient);
      if (gradient) {
        const opacity = fillOpacityOf(fill);
        if (opacity < 0.999) gradient.opacity = opacity;
        fills.push(gradient);
      }
    } else if (fillType === 4) {
      const imageRef = asString(asRecord(fill.image)?._ref);
      if (!imageRef) continue;
      const asset = await registerSketchImage(ctx, imageRef, nodeId, frameWidth, frameHeight);
      if (!asset) continue;
      const patternType = asNumber(fill.patternFillType, 1);
      const fit =
        patternType === 0 ? 'tile' : patternType === 2 ? 'fill' : patternType === 3 ? 'contain' : 'cover';
      const entry: Extract<UddFill, { type: 'image' }> = {
        type: 'image',
        assetId: asset.id,
        fit
      };
      const opacity = fillOpacityOf(fill);
      if (opacity < 0.999) entry.opacity = opacity;
      fills.push(entry);
    }
  }
  return fills;
}

function parseBorders(style: JsonRecord | undefined): UddStroke[] {
  const strokes: UddStroke[] = [];
  for (const raw of asArray(style?.borders)) {
    const border = asRecord(raw);
    if (!border || border.isEnabled === false) continue;
    const color = colorFromAny(border.color);
    if (!color) continue;
    const positionCode = asNumber(border.position, 0);
    const position = positionCode === 1 ? 'inside' : positionCode === 2 ? 'outside' : 'center';
    const stroke: UddStroke = { color, width: Math.max(0, asNumber(border.thickness, 1)), position };
    const dash = asArray(asRecord(style?.borderOptions)?.dashPattern).filter((value): value is number => typeof value === 'number' && value >= 0);
    if (dash.length) stroke.dash = dash;
    const settings = asRecord(border.contextSettings);
    const opacity = clamp01(asNumber(settings?.opacity, 1));
    if (opacity < 0.999) stroke.opacity = opacity;
    strokes.push(stroke);
  }
  return strokes;
}

function parseEffects(style: JsonRecord | undefined): UddNode['effects'] {
  const effects: NonNullable<UddNode['effects']> = [];
  for (const raw of asArray(style?.shadows)) {
    const shadow = asRecord(raw);
    if (!shadow || shadow.isEnabled === false) continue;
    const color = colorFromAny(shadow.color);
    if (!color) continue;
    effects.push({
      type: 'shadow',
      color,
      x: asNumber(shadow.offsetX, 0),
      y: asNumber(shadow.offsetY, 0),
      blur: Math.max(0, asNumber(shadow.blurRadius, 0)),
      spread: asNumber(shadow.spread, 0),
      opacity: clamp01(asNumber(asRecord(shadow.contextSettings)?.opacity, 1))
    });
  }
  for (const raw of asArray(style?.innerShadows)) {
    const shadow = asRecord(raw);
    if (!shadow || shadow.isEnabled === false) continue;
    const color = colorFromAny(shadow.color);
    if (!color) continue;
    effects.push({
      type: 'inner-shadow',
      color,
      x: asNumber(shadow.offsetX, 0),
      y: asNumber(shadow.offsetY, 0),
      blur: Math.max(0, asNumber(shadow.blurRadius, 0)),
      spread: asNumber(shadow.spread, 0),
      opacity: clamp01(asNumber(asRecord(shadow.contextSettings)?.opacity, 1))
    });
  }
  const blur = asRecord(style?.blur);
  if (blur && blur.isEnabled !== false) {
    const radius = Math.max(0, asNumber(blur.radius, 0));
    const type = asNumber(blur.type, 0);
    if (radius > 0) {
      if (type === 0) effects.push({ type: 'blur', radius });
      else if (type === 3) effects.push({ type: 'background-blur', radius });
      else effects.push({ type: 'unknown', name: `sketch-blur-type-${type}`, raw: blur });
    }
  }
  return effects.length > 0 ? effects : undefined;
}

function parseCornerRadius(layer: JsonRecord, style: JsonRecord | undefined): number | [number, number, number, number] | undefined {
  const fixedRadius = layer.fixedRadius;
  if (typeof fixedRadius === 'number' && fixedRadius > 0) return fixedRadius;
  const pointRadii = asArray(layer.points).map((point) => asNumber(asRecord(point)?.cornerRadius, 0));
  if (pointRadii.length === 4 && pointRadii.some((value) => value > 0)) {
    return [pointRadii[0]!, pointRadii[1]!, pointRadii[2]!, pointRadii[3]!];
  }
  const radius = asNumber(asRecord(style?.borderOptions)?.radius, 0);
  return radius > 0 ? radius : undefined;
}

function parseFrame(layer: JsonRecord, parentX: number, parentY: number): UddFrame {
  const frame = asRecord(layer.frame);
  return {
    x: parentX + asNumber(frame?.x, 0),
    y: parentY + asNumber(frame?.y, 0),
    width: Math.max(0, asNumber(frame?.width, 0)),
    height: Math.max(0, asNumber(frame?.height, 0))
  };
}

function pointsToPath(
  pointsValue: unknown,
  width: number,
  height: number,
  closed: boolean
): string | undefined {
  const points = asArray(pointsValue)
    .map((raw) => {
      const point = asRecord(raw);
      if (!point) return undefined;
      const p = parseSketchPoint(point.point);
      if (!p) return undefined;
      return {
        p: { x: p.x * width, y: p.y * height },
        curveFrom: parseSketchPoint(point.curveFrom) ?? parseSketchPoint(point.curveTo),
        curveTo: parseSketchPoint(point.curveTo) ?? parseSketchPoint(point.curveFrom)
      };
    })
    .filter((point): point is NonNullable<typeof point> => point !== undefined);
  if (points.length === 0) return undefined;
  const fmt = (value: number): string => Number(value.toFixed(3)).toString();
  const parts: string[] = [`M ${fmt(points[0]!.p.x)} ${fmt(points[0]!.p.y)}`];
  for (let index = 1; index < points.length; index += 1) {
    const prev = points[index - 1]!;
    const current = points[index]!;
    const hasCurve =
      Boolean(asRecord(asArray(pointsValue)[index - 1]!)?.hasCurveFrom) ||
      Boolean(asRecord(asArray(pointsValue)[index]!)?.hasCurveTo);
    if (hasCurve && (prev.curveTo || current.curveFrom)) {
      const c1 = prev.curveTo
        ? { x: prev.curveTo.x * width, y: prev.curveTo.y * height }
        : prev.p;
      const c2 = current.curveFrom
        ? { x: current.curveFrom.x * width, y: current.curveFrom.y * height }
        : current.p;
      parts.push(
        `C ${fmt(c1.x)} ${fmt(c1.y)} ${fmt(c2.x)} ${fmt(c2.y)} ${fmt(current.p.x)} ${fmt(current.p.y)}`
      );
    } else {
      parts.push(`L ${fmt(current.p.x)} ${fmt(current.p.y)}`);
    }
  }
  if (closed) {
    const firstRaw = asRecord(asArray(pointsValue)[0]);
    const lastRaw = asRecord(asArray(pointsValue)[points.length - 1]);
    if ((firstRaw?.hasCurveTo || lastRaw?.hasCurveFrom) && closed) {
      const last = points[points.length - 1]!;
      const first = points[0]!;
      const c1 = last.curveTo ? { x: last.curveTo.x * width, y: last.curveTo.y * height } : last.p;
      const c2 = first.curveFrom ? { x: first.curveFrom.x * width, y: first.curveFrom.y * height } : first.p;
      parts.push(`C ${fmt(c1.x)} ${fmt(c1.y)} ${fmt(c2.x)} ${fmt(c2.y)} ${fmt(first.p.x)} ${fmt(first.p.y)}`);
    }
    parts.push('Z');
  }
  return parts.join(' ');
}

function parseTextStyle(attributes: JsonRecord | undefined): UddTextStyle {
  const style: UddTextStyle = {};
  if (!attributes) return style;
  const font = asRecord(attributes.MSAttributedStringFontAttribute);
  const fontAttributes = asRecord(font?.attributes);
  const name = asString(fontAttributes?.name) || asString(attributes.fontFamily);
  if (name) {
    style.fontFamily = name;
    if (/-bold|heavy|black/i.test(name)) style.fontWeight = 700;
    else if (/-semibold|demi/i.test(name)) style.fontWeight = 600;
    else if (/-medium/i.test(name)) style.fontWeight = 500;
    else if (/-light/i.test(name)) style.fontWeight = 300;
    else if (/-thin|ultralight/i.test(name)) style.fontWeight = 200;
    if (/-italic|oblique/i.test(name)) style.fontStyle = 'italic';
  }
  const size = asNumber(fontAttributes?.size, NaN);
  if (Number.isFinite(size) && size > 0) style.fontSize = size;
  const color = colorFromAny(attributes.MSAttributedStringColorAttribute);
  if (color) style.color = color;
  const paragraph = asRecord(attributes.paragraphStyle);
  if (paragraph) {
    const alignment = asNumber(paragraph.alignment, 0);
    style.textAlign = alignment === 1 ? 'right' : alignment === 2 ? 'center' : alignment === 3 ? 'justify' : 'left';
    const lineHeight = asNumber(paragraph.maximumLineHeight, asNumber(paragraph.minimumLineHeight, 0));
    if (lineHeight > 0) style.lineHeight = lineHeight;
  }
  const kerning = asNumber(attributes.kerning, NaN);
  if (Number.isFinite(kerning)) style.letterSpacing = kerning;
  const underline = attributes.underlineStyle;
  if (asNumber(underline, 0) > 0) style.textDecoration = 'underline';
  if (attributes.strikethroughStyle && asNumber(attributes.strikethroughStyle, 0) > 0) {
    style.textDecoration = 'line-through';
  }
  return style;
}

function parseTextRuns(layer: JsonRecord): UddTextRun[] {
  const attributed = asRecord(layer.attributedString);
  const text = asString(attributed?.string);
  const attributes = asArray(attributed?.attributes);
  if (attributes.length === 0) return [{ text, style: {} }];
  const runs: UddTextRun[] = [];
  const utf16 = text;
  let cursor = 0;
  for (const raw of attributes) {
    const attribute = asRecord(raw);
    if (!attribute) continue;
    const location = Math.max(0, Math.round(asNumber(attribute.location, 0)));
    const length = Math.max(0, Math.round(asNumber(attribute.length, 0)));
    if (location > cursor) runs.push({ text: utf16.slice(cursor, location) });
    if (length > 0) {
      runs.push({
        text: utf16.slice(location, location + length),
        style: parseTextStyle(asRecord(attribute.attributes))
      });
      cursor = location + length;
    }
  }
  if (cursor < utf16.length) runs.push({ text: utf16.slice(cursor) });
  return runs.length > 0 ? runs : [{ text, style: {} }];
}

function imageSizeFromBytes(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (
    bytes.byteLength >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint32(16, false), height: view.getUint32(20, false) };
  }
  if (bytes.byteLength >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.byteLength) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = bytes[offset + 1]!;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const height = (bytes[offset + 5]! << 8) | bytes[offset + 6]!;
        const width = (bytes[offset + 7]! << 8) | bytes[offset + 8]!;
        if (width > 0 && height > 0) return { width, height };
      }
      const length = (bytes[offset + 2]! << 8) | bytes[offset + 3]!;
      if (length < 2) break;
      offset += 2 + length;
    }
  }
  return undefined;
}

function imageMime(path: string, bytes: Uint8Array): string {
  // Native Sketch image references often have no file extension.
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return 'image/webp';
  const lower = path.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  return 'application/octet-stream';
}

interface ParseContext {
  store: AssetStore;
  files: Map<string, Uint8Array>;
  ids: IdAllocator;
  images: Map<string, UddImageAsset>;
  components: Map<string, UddComponentDefinition>;
  unsupported: UddUnsupportedFeature[];
  degraded: UddDegradationRecord[];
  warnings: CgErrorShape[];
  maxImagePixels: number;
}

async function registerSketchImage(
  ctx: ParseContext,
  ref: string,
  nodeId: string,
  fallbackWidth: number,
  fallbackHeight: number
): Promise<UddImageAsset | undefined> {
  const existing = ctx.images.get(ref);
  if (existing) return existing;
  const paths = [ref, ref.replace(/^images\//, '')];
  const bytes = paths.flatMap((path) => [path, `${path}.png`, `${path}.jpg`, `${path}.jpeg`, `${path}.webp`, `${path}.gif`])
    .map((path) => ctx.files.get(path))
    .find((data) => data !== undefined);
  if (!bytes) {
    ctx.unsupported.push({
      feature: 'image',
      nodeId,
      message: `Image reference "${ref}" is missing from the sketch archive`
    });
    ctx.warnings.push(
      formatError(STAGE, 'SKETCH_IMAGE_MISSING', `Image reference "${ref}" is missing from the archive`, {
        nodeId,
        path: ref
      })
    );
    return undefined;
  }
  const mime = imageMime(ref, bytes);
  const stored = await ctx.store.put(bytes, mime);
  const dimensions = imageSizeFromBytes(bytes);
  const width = dimensions?.width ?? Math.max(1, Math.round(fallbackWidth));
  const height = dimensions?.height ?? Math.max(1, Math.round(fallbackHeight));
  if (width * height > ctx.maxImagePixels) {
    ctx.unsupported.push({
      feature: 'image',
      nodeId,
      message: `Image "${ref}" exceeds ${ctx.maxImagePixels} pixels`
    });
    return undefined;
  }
  const asset: UddImageAsset = {
    id: ctx.ids.allocate(`img-${ctx.images.size + 1}`, 'img'),
    name: ref.split('/').pop() ?? ref,
    mime,
    sha256: stored.sha256,
    byteLength: stored.byteLength,
    width,
    height,
    source: `sketch:${ref}`
  };
  ctx.images.set(ref, asset);
  return asset;
}

async function convertLayer(
  ctx: ParseContext,
  rawLayer: unknown,
  parentX: number,
  parentY: number,
  rawRef: string,
  depth: number
): Promise<UddNode | undefined> {
  const layer = asRecord(rawLayer);
  if (!layer || depth > 64) return undefined;
  const nativeClass = asString(layer._class, 'unknown');
  const nativeId = asString(layer.do_objectID) || undefined;
  const name = asString(layer.name, nativeClass);
  const frame = parseFrame(layer, parentX, parentY);
  const id = ctx.ids.allocate(layer.do_objectID, 'node');
  const style = asRecord(layer.style);
  const fills = await parseFills(style, ctx, id, frame.width, frame.height);
  const strokes = parseBorders(style);
  const effects = parseEffects(style) ?? [];
  const saved = asRecord(asRecord(layer.userInfo)?.[EFFECTS_KEY]);
  if (nativeClass === 'rectangle' && saved && matchesSketchKey(saved.key, layer, saved.paint)) {
    const paint = pixelEffects(saved.paint);
    if (paint?.stroke) effects.push({ type: 'unknown', name: 'psd-stroke', raw: paint.stroke });
    if (paint?.solidFill) effects.push({ type: 'unknown', name: 'psd-solidFill', raw: paint.solidFill });
  }
  const cornerRadius = parseCornerRadius(layer, style);
  const layerOpacity = clamp01(asNumber(asRecord(style?.contextSettings)?.opacity, 1));
  const blendMode = sketchBlendModeName(asNumber(asRecord(style?.contextSettings)?.blendMode, 0));
  const visible = layer.isVisible !== false;
  const locked = layer.isLocked === true;
  const rotation = asNumber(layer.rotation, 0);
  const transform = rotation % 360 !== 0 ? { rotation } : undefined;
  const source = {
    format: 'sketch' as const,
    ...(nativeId ? { nativeId } : {}),
    rawRef,
    dirty: false
  };
  const base = {
    id,
    name,
    frame,
    ...(transform ? { transform } : {}),
    opacity: layerOpacity,
    visible,
    locked,
    ...(blendMode && blendMode !== 'normal' ? { blendMode } : {}),
    ...(fills.length > 0 ? { fills } : {}),
    ...(strokes.length > 0 ? { strokes } : {}),
    ...(effects.length ? { effects } : {}),
    ...(cornerRadius !== undefined ? { cornerRadius } : {}),
    source,
    extensions: { sketch: { _class: nativeClass } }
  };

  const isMask = layer.hasClippingMask === true && nativeClass !== 'artboard';
  if (isMask) {
    ctx.degraded.push({
      feature: 'mask',
      strategy: 'preserve-metadata',
      message: 'Sketch clipping mask is imported as a mask node; Scene projection skips masks',
      nodeId: id,
      path: rawRef
    });
    ctx.unsupported.push({
      feature: 'mask',
      nodeId: id,
      path: rawRef,
      message: 'Mask clipping is not applied by Scene projection in M1'
    });
    return {
      ...base,
      kind: 'mask',
      mask: { type: 'outline', enabled: true }
    };
  }

  if (layer.flipHorizontally === true || layer.flipVertically === true) {
    ctx.degraded.push({
      feature: 'transform.flip',
      strategy: 'ignore',
      message: 'Layer flip is not represented in UDD v1',
      nodeId: id,
      path: rawRef
    });
  }

  switch (nativeClass) {
    case 'artboard': {
      const children: UddNode[] = [];
      const layers = asArray(layer.layers);
      for (let index = 0; index < layers.length; index += 1) {
        const child = await convertLayer(
          ctx,
          layers[index],
          frame.x,
          frame.y,
          `${rawRef}/layers/${index}`,
          depth + 1
        );
        if (child) children.push(child);
      }
      const background = colorFromAny(layer.backgroundColor);
      const backgroundFills: UddFill[] =
        background && layer.hasBackgroundColor !== false ? [{ type: 'solid', color: background }] : [];
      return {
        ...base,
        kind: 'frame',
        ...(fills.length === 0 && backgroundFills.length > 0 ? { fills: backgroundFills } : {}),
        clipsContent: true,
        children
      };
    }
    case 'group': {
      const children: UddNode[] = [];
      const layers = asArray(layer.layers);
      for (let index = 0; index < layers.length; index += 1) {
        const child = await convertLayer(
          ctx,
          layers[index],
          frame.x,
          frame.y,
          `${rawRef}/layers/${index}`,
          depth + 1
        );
        if (child) children.push(child);
      }
      return { ...base, kind: 'group', children };
    }
    case 'rectangle':
    case 'oval':
    case 'shapePath':
    case 'polygon':
    case 'star':
    case 'triangle': {
      if (nativeClass === 'rectangle' || nativeClass === 'oval') {
        return {
          ...base,
          kind: 'shape',
          shape: { type: nativeClass === 'oval' ? 'ellipse' : 'rectangle' }
        };
      }
      const path = pointsToPath(layer.points, frame.width, frame.height, layer.isClosed !== false);
      if (!path) {
        ctx.unsupported.push({
          feature: nativeClass,
          nodeId: id,
          path: rawRef,
          message: `Sketch ${nativeClass} has no usable points`
        });
        return {
          ...base,
          kind: 'opaque',
          opaque: { reason: `Sketch ${nativeClass} has no usable points`, rawRef, nativeClass }
        };
      }
      const vectorPaths: UddVectorPath[] = [
        {
          d: path,
          ...(layer.isClosed === false ? { fillRule: 'nonzero' as const } : {})
        }
      ];
      return { ...base, kind: 'vector', vector: { paths: vectorPaths } };
    }
    case 'shapeGroup': {
      const shapes = asArray(layer.layers);
      if (shapes.length === 1) {
        const child = asRecord(shapes[0]);
        const childClass = asString(child?._class);
        if (childClass === 'rectangle' || childClass === 'oval' || childClass === 'shapePath') {
          if (childClass === 'rectangle' || childClass === 'oval') {
            return {
              ...base,
              kind: 'shape',
              shape: { type: childClass === 'oval' ? 'ellipse' : 'rectangle' }
            };
          }
          const path = pointsToPath(child?.points, frame.width, frame.height, child?.isClosed !== false);
          if (path) {
            return { ...base, kind: 'vector', vector: { paths: [{ d: path }] } };
          }
        }
      }
      const paths: UddVectorPath[] = [];
      for (const childRaw of shapes) {
        const child = asRecord(childRaw);
        if (!child) continue;
        const childClass = asString(child._class);
        if (childClass === 'rectangle') {
          paths.push({ d: `M 0 0 H ${frame.width} V ${frame.height} H 0 Z` });
        } else if (childClass === 'oval') {
          const rx = frame.width / 2;
          const ry = frame.height / 2;
          paths.push({
            d: `M 0 ${ry} A ${rx} ${ry} 0 1 0 ${frame.width} ${ry} A ${rx} ${ry} 0 1 0 0 ${ry} Z`
          });
        } else {
          const path = pointsToPath(child.points, frame.width, frame.height, child.isClosed !== false);
          if (path) paths.push({ d: path });
        }
      }
      if (paths.length > 0) return { ...base, kind: 'vector', vector: { paths } };
      ctx.unsupported.push({
        feature: 'shapeGroup',
        nodeId: id,
        path: rawRef,
        message: 'Shape group has no supported child paths'
      });
      return {
        ...base,
        kind: 'opaque',
        opaque: { reason: 'Shape group has no supported child paths', rawRef, nativeClass }
      };
    }
    case 'text': {
      const runs = parseTextRuns(layer);
      const cache = asRecord(asRecord(layer.userInfo)?.[PREVIEW_KEY]);
      // A text edit invalidates the pixels but can retain the original local
      // baseline. Never restore the glyph cache on this anchor check alone.
      const anchor = cache?.pointAnchor;
      const pointAnchor: [number, number] | undefined = Array.isArray(anchor) && anchor.length === 2 &&
        anchor.every(v => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 30000) &&
        cache?.anchorKey === sketchJsonKey([layer.do_objectID, anchor]) ? [anchor[0], anchor[1]] : undefined;
      const text = { runs, ...(pointAnchor ? { pointAnchor } : {}) };
      if (cache) {
        const ref = asString(cache.ref);
        const dx = asNumber(cache.dx, NaN);
        const dy = asNumber(cache.dy, NaN);
        const bytes = ctx.files.get(ref);
        if (bytes && /^images\/[a-f0-9]{40}$/.test(ref) && Number.isFinite(dx) && Number.isFinite(dy) &&
            matchesSketchKey(cache.key, layer, ref, dx, dy) && ref === 'images/' + sha1OfBytes(bytes) &&
            imageMime(ref, bytes) === 'image/png' && imageSizeFromBytes(bytes)) {
          const asset = await registerSketchImage(ctx, ref, id, frame.width, frame.height);
          if (asset?.width && asset.height) {
            const preview = {
              assetId: asset.id,
              frame: { x: frame.x + dx, y: frame.y + dy, width: asset.width, height: asset.height },
              signature: textPreviewSignature(runs, frame, rotation)
            };
            return { ...base, kind: 'text', text: { ...text, preview } };
          }
        }
        ctx.degraded.push({ feature: 'text.sketch-preview', strategy: 'omit', nodeId: id,
          message: 'Changed Sketch text or missing preview asset. Discarded cached pixels.' });
      }
      return { ...base, kind: 'text', text };
    }
    case 'bitmap': {
      const imageRef = asString(asRecord(layer.image)?._ref);
      if (!imageRef) {
        ctx.unsupported.push({
          feature: 'bitmap',
          nodeId: id,
          path: rawRef,
          message: 'Bitmap layer has no image reference'
        });
        return { ...base, kind: 'opaque', opaque: { reason: 'Bitmap layer has no image reference', rawRef, nativeClass } };
      }
      const asset = await registerSketchImage(ctx, imageRef, id, frame.width, frame.height);
      if (!asset) {
        return { ...base, kind: 'opaque', opaque: { reason: `Missing image ${imageRef}`, rawRef, nativeClass } };
      }
      return { ...base, kind: 'image', image: { assetId: asset.id, fit: 'fill' } };
    }
    case 'symbolMaster': {
      const symbolId = asString(layer.symbolID);
      let component = ctx.components.get(symbolId);
      if (!component && symbolId) {
        component = { id: ctx.ids.allocate(symbolId, 'component'), name, nodeId: id };
        ctx.components.set(symbolId, component);
      }
      const children: UddNode[] = [];
      const layers = asArray(layer.layers);
      for (let index = 0; index < layers.length; index += 1) {
        const child = await convertLayer(
          ctx,
          layers[index],
          frame.x,
          frame.y,
          `${rawRef}/layers/${index}`,
          depth + 1
        );
        if (child) children.push(child);
      }
      return {
        ...base,
        kind: 'component',
        component: { ...(component ? { componentId: component.id } : {}), ...(symbolId ? { symbolId } : {}) },
        children
      };
    }
    case 'symbolInstance': {
      const symbolId = asString(layer.symbolID);
      return {
        ...base,
        kind: 'instance',
        instance: {
          ...(symbolId ? { symbolId } : {}),
          ...(Array.isArray(layer.overrideValues) ? { overrides: { values: layer.overrideValues } } : {})
        }
      };
    }
    case 'slice':
    case 'hotspot': {
      ctx.unsupported.push({
        feature: nativeClass,
        nodeId: id,
        path: rawRef,
        message: `Sketch ${nativeClass} layers are not design content and are skipped`
      });
      ctx.warnings.push(
        formatError(STAGE, 'SKETCH_LAYER_SKIPPED', `Sketch ${nativeClass} layer skipped`, {
          nodeId: id,
          path: rawRef
        })
      );
      return undefined;
    }
    default: {
      ctx.unsupported.push({
        feature: nativeClass,
        nodeId: id,
        path: rawRef,
        nativeClass,
        message: `Unsupported Sketch layer class "${nativeClass}" preserved as opaque node`
      });
      ctx.warnings.push(
        formatError(STAGE, 'SKETCH_LAYER_UNSUPPORTED', `Unsupported Sketch layer class "${nativeClass}"`, {
          nodeId: id,
          path: rawRef
        })
      );
      return {
        ...base,
        kind: 'opaque',
        opaque: { reason: `Unsupported Sketch layer class "${nativeClass}"`, rawRef, nativeClass }
      };
    }
  }
}

/** Detect a Sketch archive by ZIP signature plus required entries. */
export async function detectSketch(input: Uint8Array): Promise<boolean> {
  if (input.byteLength < 4 || input[0] !== 0x50 || input[1] !== 0x4b) return false;
  const scan = scanFormatZip(input);
  if (scan.errors.length > 0) return false;
  const paths = new Set(scan.entries.map((entry) => entry.path));
  return paths.has('document.json') && paths.has('meta.json');
}

export async function importSketch(
  input: Uint8Array,
  options: ImportOptions = {}
): Promise<Result<ImportResult>> {
  const store = options.store ?? new MemoryAssetStore();
  const fileName = options.fileName ?? 'design.sketch';
  const originalSha = sha256OfBytes(input);
  const originalStored = await store.put(input, ZIP_MIME);
  const { files, errors } = readFormatZip(input, options.limits);
  if (errors.length > 0) return failResult<ImportResult>(errors, []);

  let documentJson: JsonRecord;
  try {
    documentJson = JSON.parse(new TextDecoder('utf-8').decode(files.get('document.json')!)) as JsonRecord;
  } catch (error) {
    return failResult<ImportResult>([
      formatError(STAGE, 'SKETCH_DOCUMENT_INVALID', `document.json is not valid JSON: ${(error as Error).message}`, {
        path: 'document.json'
      })
    ]);
  }
  let metaJson: JsonRecord = {};
  if (files.has('meta.json')) {
    try {
      metaJson = JSON.parse(new TextDecoder('utf-8').decode(files.get('meta.json')!)) as JsonRecord;
    } catch (error) {
      return failResult<ImportResult>([
        formatError(STAGE, 'SKETCH_META_INVALID', `meta.json is not valid JSON: ${(error as Error).message}`, {
          path: 'meta.json'
        })
      ]);
    }
  }

  const ctx: ParseContext = {
    store,
    files,
    ids: new IdAllocator(),
    images: new Map(),
    components: new Map(),
    unsupported: [],
    degraded: [],
    warnings: [],
    maxImagePixels: options.limits?.maxImagePixels ?? 100_000_000
  };

  const title = asString(metaJson.appVersion);
  const doc = createUddDocument({
    format: 'sketch',
    fileName,
    mime: MIME,
    sha256: originalSha,
    byteLength: input.byteLength,
    originalRef: originalSha,
    ...(title ? { title } : {}),
    importer: SKETCH_IMPORTER_ID,
    importerVersion: SKETCH_IMPORTER_VERSION,
    level: 'B'
  });
  doc.assets.blobs.push({
    id: ctx.ids.allocate('blob-original', 'blob'),
    name: fileName,
    mime: ZIP_MIME,
    sha256: originalSha,
    byteLength: input.byteLength,
    kind: 'original'
  });

  const pageRefs = asArray(documentJson.pages);
  if (pageRefs.length === 0) {
    return failResult<ImportResult>([
      formatError(STAGE, 'SKETCH_PAGES_MISSING', 'document.json contains no page references', {
        path: 'document.json#/pages'
      })
    ]);
  }

  const pages: UddPage[] = [];
  for (let pageIndex = 0; pageIndex < pageRefs.length; pageIndex += 1) {
    const refRecord = asRecord(pageRefs[pageIndex]);
    const ref = asString(refRecord?._ref);
    if (!ref) continue;
    const entryPath = ref.endsWith('.json') ? ref : `${ref}.json`;
    const bytes = files.get(entryPath);
    if (!bytes) {
      ctx.warnings.push(
        formatError(STAGE, 'SKETCH_PAGE_MISSING', `Page file "${entryPath}" is missing from the archive`, {
          path: entryPath
        })
      );
      continue;
    }
    let pageJson: JsonRecord;
    try {
      pageJson = JSON.parse(new TextDecoder('utf-8').decode(bytes)) as JsonRecord;
    } catch (error) {
      ctx.warnings.push(
        formatError(STAGE, 'SKETCH_PAGE_INVALID', `Page file "${entryPath}" is not valid JSON: ${(error as Error).message}`, {
          path: entryPath
        })
      );
      continue;
    }
    const pageId = ctx.ids.allocate(pageJson.do_objectID ?? `page-${pageIndex + 1}`, 'page');
    const children: UddNode[] = [];
    const layers = asArray(pageJson.layers);
    for (let layerIndex = 0; layerIndex < layers.length; layerIndex += 1) {
      const layer = asRecord(layers[layerIndex]);
      const layerName = asString(layer?.name);
      const node = await convertLayer(
        ctx,
        layers[layerIndex],
        asNumber(asRecord(pageJson.frame)?.x, 0),
        asNumber(asRecord(pageJson.frame)?.y, 0),
        `${entryPath}#/layers/${layerIndex}`,
        0
      );
      if (node) {
        if (node.kind === 'frame' && !node.name) node.name = layerName || 'Artboard';
        children.push(node);
      }
    }
    const pageFrame = asRecord(pageJson.frame);
    const page: UddPage = {
      id: pageId,
      name: asString(pageJson.name, `Page ${pageIndex + 1}`),
      frame: {
        x: asNumber(pageFrame?.x, 0),
        y: asNumber(pageFrame?.y, 0),
        width: Math.max(0, asNumber(pageFrame?.width, 0)),
        height: Math.max(0, asNumber(pageFrame?.height, 0))
      },
      children,
      source: {
        format: 'sketch',
        ...(typeof pageJson.do_objectID === 'string' ? { nativeId: pageJson.do_objectID } : {}),
        rawRef: entryPath,
        dirty: false
      }
    };
    pages.push(page);
  }

  if (pages.length === 0) {
    return failResult<ImportResult>([
      formatError(STAGE, 'SKETCH_PAGES_MISSING', 'No readable Sketch pages were found')
    ]);
  }
  doc.pages = pages;
  doc.assets.images = [...ctx.images.values()];
  const layout = asRecord(asRecord(documentJson.userInfo)?.['org.canvas-gui.psd-text.v1']);
  const text = files.get('user/psd-text.bin');
  const pageBytes = pages.length === 1 ? files.get(pages[0].source?.rawRef ?? '') : undefined;
  if (layout && text && text.length <= 16 * 1024 * 1024 && pageBytes &&
      (layout.page === sha256OfBytes(pageBytes) ||
        layout.page === sketchJsonKey(JSON.parse(new TextDecoder().decode(pageBytes)))) && layout.sha === sha256OfBytes(text)) {
    const blob = await store.put(text, 'application/octet-stream');
    doc.extensions = { ...doc.extensions, psdTextCache: {
      sha: blob.sha256, projection: sha256OfText(JSON.stringify([pages, doc.assets.images]))
    } };
  } else if (layout || text) {
    ctx.degraded.push({ feature: 'text.sketch-layout', strategy: 'omit',
      message: 'Missing or changed Sketch layout metadata. Ignored cached Photoshop text layout.' });
  }
  const checkInstances = (node: UddNode): void => {
    if (node.kind === 'instance' && (!node.instance.symbolId || !ctx.components.has(node.instance.symbolId))) {
      ctx.unsupported.push({ feature: 'component.instance', nodeId: node.id, path: node.source?.rawRef,
        message: 'Symbol master is unavailable in this Sketch document; the instance reference was preserved' });
    }
    for (const child of node.children ?? []) checkInstances(child);
  };
  for (const page of pages) for (const child of page.children) checkInstances(child);
  doc.components = [...ctx.components.values()];
  doc.compatibility = {
    importer: SKETCH_IMPORTER_ID,
    importerVersion: SKETCH_IMPORTER_VERSION,
    level: 'B',
    unsupported: ctx.unsupported,
    degraded: ctx.degraded,
    notes: [
      'Structured Sketch import: layers, groups, artboards, text, images, fills, borders, shadows and blur.',
      'Sketch export rebuilds supported layers and validates optional PSD text caches.'
    ]
  };

  const validation = validateUddDocument(doc);
  if (!validation.ok) {
    return failResult<ImportResult>(
      validation.errors.map((error) => ({ ...error, stage: STAGE })),
      [...ctx.warnings, ...validation.warnings]
    );
  }

  return okResult<ImportResult>(
    {
      document: doc,
      warnings: [...ctx.warnings, ...validation.warnings],
      unsupported: ctx.unsupported,
      degraded: ctx.degraded,
      original: {
        fileName,
        mime: MIME,
        sha256: originalSha,
        byteLength: input.byteLength,
        ref: originalStored.sha256
      },
      assets: store
    },
    [...ctx.warnings, ...validation.warnings]
  );
}

export const sketchImporter = {
  id: SKETCH_IMPORTER_ID,
  version: SKETCH_IMPORTER_VERSION,
  format: 'sketch',
  mime: MIME,
  capability: {
    format: 'sketch',
    read: true,
    write: 'partial',
    fidelity: 'B',
    notes: [
      'Pure Web ZIP + JSON parsing with image extraction.',
      'Sketch export is available via exportSketch (structured rebuild); real Sketch.app open verification still pending.',
      'Symbols and masks are preserved as metadata/unresolved nodes where not resolvable.'
    ]
  },
  detect: detectSketch,
  import: importSketch
} as const;
