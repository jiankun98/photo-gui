/**
 * PSD / PSB importer built on `ag-psd` with pure-array image decoding.
 *
 * `ag-psd` normally asks for a canvas when decoding pixels. We initialize its hooks with
 * a pure JS ImageData factory and read with `useImageData: true`, so the same code runs
 * in Node tests, browsers and Workers without canvas or Node built-ins.
 */

import {
  initializeCanvas,
  readPsd,
  type BezierPath,
  type Color,
  type Layer,
  type LayerEffectsInfo,
  type PixelData,
  type Psd,
  type TextStyle,
  type VectorContent
} from 'ag-psd';
import {
  failResult,
  okResult,
  sha256OfBytes,
  type CgErrorShape,
  type Result
} from '@canvas-gui/core/schema';
import {
  MemoryAssetStore,
  createUddDocument,
  textPreviewSignature,
  validateUddDocument,
  type AssetStore,
  type UddDegradationRecord,
  type UddDocument,
  type UddFill,
  type UddFrame,
  type UddImageAsset,
  type UddMaskData,
  type UddNode,
  type UddPage,
  type UddStroke,
  type UddTextRun,
  type UddTextStroke,
  type UddTextStyle,
  type UddUnsupportedFeature,
  type UddVectorPath
} from '@canvas-gui/document';
import {
  encodePngRgba,
  pixelEffects,
  formatError,
  parseColor,
  type ImportOptions,
  type ImportResult
} from '@canvas-gui/formats-shared';
import { setPsdNativeOrigin } from './native-origin.js';

export const PSD_IMPORTER_ID = '@canvas-gui/formats-psd';
export const PSD_IMPORTER_VERSION = '0.1.0';
const STAGE = 'format.psd';
const MIME = 'image/vnd.adobe.photoshop';

let readerHooksReady = false;

export function ensureReaderHooks(): void {
  if (readerHooksReady) return;
  initializeCanvas(
    (width: number, height: number) => {
      if (typeof OffscreenCanvas !== 'undefined') {
        return new OffscreenCanvas(width, height) as unknown as HTMLCanvasElement;
      }
      if (typeof document !== 'undefined') {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        return canvas;
      }
      throw new Error('Canvas is not available');
    },
    (width: number, height: number) =>
      ({ width, height, data: new Uint8ClampedArray(width * height * 4), colorSpace: 'srgb' }) as ImageData
  );
  readerHooksReady = true;
}

interface PsdHeader {
  version: 1 | 2;
  channels: number;
  width: number;
  height: number;
  bitsPerChannel: number;
  colorMode: number;
}

function parseHeader(bytes: Uint8Array): PsdHeader | undefined {
  if (bytes.byteLength < 26) return undefined;
  const sig = String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!);
  if (sig !== '8BPS') return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint16(4, false);
  if (version !== 1 && version !== 2) return undefined;
  return {
    version,
    channels: view.getUint16(12, false),
    height: view.getUint32(14, false),
    width: view.getUint32(18, false),
    bitsPerChannel: view.getUint16(22, false),
    colorMode: view.getUint16(24, false)
  };
}

class IdAllocator {
  private readonly used = new Set<string>();
  private counter = 0;

  allocate(raw: unknown, prefix: string): string {
    const base = String(raw ?? '')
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

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function channel(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function unitValue(value: unknown, fallback = 0): number {
  if (typeof value === 'number') return value;
  if (value && typeof value === 'object' && typeof (value as { value?: unknown }).value === 'number') {
    return (value as { value: number }).value;
  }
  return fallback;
}

function rgbToCss(r: number, g: number, b: number, alpha = 1): string {
  const clampByte = (input: number): number => Math.max(0, Math.min(255, Math.round(input)));
  const red = clampByte(r);
  const green = clampByte(g);
  const blue = clampByte(b);
  const a = clamp01(alpha);
  if (a >= 0.999) {
    return `#${[red, green, blue].map((part) => part.toString(16).padStart(2, '0')).join('')}`;
  }
  return `rgba(${red}, ${green}, ${blue}, ${Number(a.toFixed(4))})`;
}

function colorToCss(value: Color | undefined): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const color = value as unknown as Record<string, number>;
  if ('r' in color && 'g' in color && 'b' in color) {
    const rawAlpha = 'a' in color ? color.a! : 1;
    const alpha = rawAlpha > 1 ? rawAlpha / 255 : rawAlpha;
    return rgbToCss(color.r!, color.g!, color.b!, alpha);
  }
  if ('fr' in color && 'fg' in color && 'fb' in color) {
    return rgbToCss(color.fr! * 255, color.fg! * 255, color.fb! * 255, 1);
  }
  if ('k' in color) {
    const gray = color.k! <= 1 ? color.k! * 255 : color.k!;
    return rgbToCss(gray, gray, gray, 1);
  }
  if ('c' in color && 'm' in color && 'y' in color && 'k' in color) {
    const scale = color.c! <= 1 && color.k! <= 1 ? 1 : 100;
    const c = color.c! / scale;
    const m = color.m! / scale;
    const y = color.y! / scale;
    const k = color.k! / scale;
    return rgbToCss(255 * (1 - c) * (1 - k), 255 * (1 - m) * (1 - k), 255 * (1 - y) * (1 - k));
  }
  return undefined;
}

export function normalizePixels(pixelData: PixelData): Uint8ClampedArray | undefined {
  const { width, height, data } = pixelData;
  if (!width || !height || width * height * 4 > data.length) return undefined;
  const length = width * height * 4;
  if (data instanceof Uint8ClampedArray || data instanceof Uint8Array) {
    return data.length === length ? new Uint8ClampedArray(data.buffer, data.byteOffset, length).slice() : new Uint8ClampedArray(data).slice(0, length);
  }
  const out = new Uint8ClampedArray(length);
  if (data instanceof Uint16Array) {
    for (let i = 0; i < length; i += 1) out[i] = Math.round(data[i]! / 257);
    return out;
  }
  if (data instanceof Float32Array) {
    for (let i = 0; i < length; i += 1) out[i] = Math.round(clamp01(data[i]!) * 255);
    return out;
  }
  return undefined;
}

export function boundsOfLayer(layer: Layer): UddFrame {
  const left = typeof layer.left === 'number' ? layer.left : 0;
  const top = typeof layer.top === 'number' ? layer.top : 0;
  const right = typeof layer.right === 'number' ? layer.right : left;
  const bottom = typeof layer.bottom === 'number' ? layer.bottom : top;
  return {
    x: left,
    y: top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top)
  };
}

function unionFrames(frames: UddFrame[]): UddFrame {
  if (frames.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  const x = Math.min(...frames.map((frame) => frame.x));
  const y = Math.min(...frames.map((frame) => frame.y));
  const right = Math.max(...frames.map((frame) => frame.x + frame.width));
  const bottom = Math.max(...frames.map((frame) => frame.y + frame.height));
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

function parsePsdTextStyle(value: TextStyle | undefined, paragraph?: { justification?: unknown }): UddTextStyle {
  const style: UddTextStyle = {};
  if (!value && !paragraph) return style;
  const fontName = value?.font?.name;
  if (typeof fontName === 'string' && fontName.length > 0) {
    style.fontFamily = fontName;
    if (/bold|heavy|black/i.test(fontName)) style.fontWeight = 700;
    else if (/semibold|demi/i.test(fontName)) style.fontWeight = 600;
    else if (/medium/i.test(fontName)) style.fontWeight = 500;
    else if (/light/i.test(fontName)) style.fontWeight = 300;
    else if (/thin|ultralight/i.test(fontName)) style.fontWeight = 200;
    if (/italic|oblique/i.test(fontName) || value?.fauxItalic) style.fontStyle = 'italic';
  }
  const fontSize = value?.fontSize;
  if (typeof fontSize === 'number' && fontSize > 0) style.fontSize = fontSize;
  if (typeof value?.leading === 'number' && value.leading > 0 && value.autoLeading === false) style.lineHeight = value.leading;
  const fillColor = colorToCss(value?.fillColor);
  if (fillColor) style.color = fillColor;
  if (value?.underline) style.textDecoration = 'underline';
  if (value?.strikethrough) style.textDecoration = 'line-through';
  if (typeof value?.tracking === 'number' && value.tracking !== 0 && fontSize && fontSize > 0) {
    style.letterSpacing = value.tracking * fontSize / 1000;
  }
  if (paragraph && typeof paragraph.justification === 'string') {
    const justification = paragraph.justification;
    style.textAlign = justification.includes('center')
      ? 'center'
      : justification.includes('right')
        ? 'right'
        : justification.includes('justify')
          ? 'justify'
          : 'left';
  }
  return style;
}

export function parseTextRuns(layer: Layer): UddTextRun[] {
  const text = layer.text;
  if (!text) return [];
  const content = text.text;
  const baseStyle = parsePsdTextStyle(text.style, text.paragraphStyle);
  const runsData = Array.isArray(text.styleRuns) ? text.styleRuns : [];
  if (runsData.length <= 1) return [{ text: content, style: baseStyle }];
  const runs: UddTextRun[] = [];
  let offset = 0;
  for (const run of runsData) {
    const length = Math.max(0, Math.round(typeof run.length === 'number' ? run.length : 0));
    if (length <= 0) continue;
    runs.push({
      text: content.slice(offset, offset + length),
      style: { ...baseStyle, ...parsePsdTextStyle(run.style, text.paragraphStyle) }
    });
    offset += length;
  }
  if (offset < content.length) runs.push({ text: content.slice(offset), style: baseStyle });
  return runs.length > 0 ? runs : [{ text: content, style: baseStyle }];
}

function parseVectorFill(value: VectorContent | undefined): UddFill | undefined {
  if (!value) return undefined;
  if (value.type === 'color') {
    const color = colorToCss(value.color);
    return color ? { type: 'solid', color } : undefined;
  }
  if (value.type === 'solid') {
    const colorStops = Array.isArray(value.colorStops) ? value.colorStops : [];
    if (colorStops.length === 0) return undefined;
    if (colorStops.length === 1) {
      const color = colorToCss(colorStops[0]!.color);
      const opacity = Array.isArray(value.opacityStops) ? value.opacityStops[0]?.opacity : undefined;
      return color ? { type: 'solid', color, ...(typeof opacity === 'number' ? { opacity: clamp01(opacity) } : {}) } : undefined;
    }
    const opacityStops = (Array.isArray(value.opacityStops) ? value.opacityStops : [])
      .filter((stop) => typeof stop.location === 'number' && typeof stop.opacity === 'number')
      .slice().sort((a, b) => a.location - b.location);
    const stops = colorStops
      .map((stop, index) => {
        const color = colorToCss(stop.color);
        if (!color) return undefined;
        return {
          position: clamp01(typeof stop.location === 'number' ? stop.location : 0),
          color
        };
      })
      .filter((stop): stop is { position: number; color: string } => stop !== undefined)
      .sort((a, b) => a.position - b.position);
    if (stops.length < 2) return undefined;
    const positions = [...new Set([...stops.map((stop) => stop.position), ...opacityStops.map((stop) => clamp01(stop.location))])]
      .sort((a, b) => a - b);
    const combined = positions.map((position) => {
      const rightIndex = stops.findIndex((stop) => stop.position >= position);
      const right = stops[rightIndex < 0 ? stops.length - 1 : rightIndex]!;
      const left = stops[Math.max(0, rightIndex - 1)] ?? right;
      const a = parseColor(left.color), b = parseColor(right.color);
      const t = right.position === left.position ? 0 : clamp01((position - left.position) / (right.position - left.position));
      const color = a && b ? rgbToCss(a.r + (b.r - a.r) * t, a.g + (b.g - a.g) * t, a.b + (b.b - a.b) * t) : left.color;
      const opacityRightIndex = opacityStops.findIndex((stop) => stop.location >= position);
      const opacityRight = opacityStops[opacityRightIndex < 0 ? opacityStops.length - 1 : opacityRightIndex];
      const opacityLeft = opacityStops[Math.max(0, opacityRightIndex - 1)] ?? opacityRight;
      if (!opacityRight || !opacityLeft) return { position, color };
      const amount = opacityRight.location === opacityLeft.location ? 0 : clamp01((position - opacityLeft.location) / (opacityRight.location - opacityLeft.location));
      return { position, color, opacity: clamp01(opacityLeft.opacity + (opacityRight.opacity - opacityLeft.opacity) * amount) };
    });
    const styleValue = (value as { style?: unknown }).style;
    const gradientType =
      styleValue === 'radial' ? 'radial' : styleValue === 'angle' ? 'angular' : 'linear';
    return {
      type: 'gradient',
      gradientType,
      stops: combined
    };
  }
  return undefined;
}

function parseVectorStroke(layer: Layer): UddStroke | undefined {
  const stroke = layer.vectorStroke;
  if (!stroke) return undefined;
  if (stroke.strokeEnabled === false) return undefined;
  const width = unitValue(stroke.lineWidth, 1);
  if (!(width > 0)) return undefined;
  const content = stroke.content;
  if (!content || content.type !== 'color') return undefined;
  const color = colorToCss(content.color);
  if (!color) return undefined;
  const alignment = stroke.lineAlignment === 'inside' || stroke.lineAlignment === 'outside' ? stroke.lineAlignment : 'center';
  return {
    color,
    width,
    position: alignment,
    ...(stroke.lineDashSet?.length ? { dash: stroke.lineDashSet.map(item => item.value) } : {}),
    ...(stroke.opacity !== undefined ? { opacity: clamp01(stroke.opacity) } : {})
  };
}

function interpolateGradientStops(
  colorStops: { location: number; color: string }[],
  opacityStops: { location: number; opacity: number }[]
): Extract<UddFill, { type: 'gradient' }>['stops'] {
  const positions = [...new Set([...colorStops.map((stop) => stop.location), ...opacityStops.map((stop) => stop.location)])]
    .sort((a, b) => a - b);
  return positions.map((position) => {
    const rightIndex = colorStops.findIndex((stop) => stop.location >= position);
    const right = colorStops[rightIndex < 0 ? colorStops.length - 1 : rightIndex]!;
    const left = colorStops[Math.max(0, rightIndex - 1)] ?? right;
    const a = parseColor(left.color);
    const b = parseColor(right.color);
    const t = right.location === left.location ? 0 : clamp01((position - left.location) / (right.location - left.location));
    const color = a && b ? rgbToCss(a.r + (b.r - a.r) * t, a.g + (b.g - a.g) * t, a.b + (b.b - a.b) * t) : left.color;
    let opacity: number | undefined;
    if (opacityStops.length > 0) {
      const opacityRightIndex = opacityStops.findIndex((stop) => stop.location >= position);
      const opacityRight = opacityStops[opacityRightIndex < 0 ? opacityStops.length - 1 : opacityRightIndex]!;
      const opacityLeft = opacityStops[Math.max(0, opacityRightIndex - 1)] ?? opacityRight;
      const amount = opacityRight.location === opacityLeft.location
        ? 0
        : clamp01((position - opacityLeft.location) / (opacityRight.location - opacityLeft.location));
      opacity = clamp01(opacityLeft.opacity + (opacityRight.opacity - opacityLeft.opacity) * amount);
    }
    return { position, color, ...(opacity !== undefined ? { opacity } : {}) };
  });
}

function psdGradientOverlayToUdd(value: unknown): Extract<UddFill, { type: 'gradient' }> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const overlay = value as {
    present?: boolean;
    enabled?: boolean;
    opacity?: number;
    reverse?: boolean;
    type?: string;
    angle?: number;
    gradient?: unknown;
  };
  if (overlay.present === false || overlay.enabled === false) return undefined;
  const raw = overlay.gradient as
    | {
        type?: string;
        colorStops?: Array<{ color?: Color; location?: number }>;
        opacityStops?: Array<{ opacity?: number; location?: number }>;
      }
    | undefined;
  if (!raw || raw.type !== 'solid' || !Array.isArray(raw.colorStops) || raw.colorStops.length === 0) return undefined;
  const reversePosition = (location: number): number => (overlay.reverse ? clamp01(1 - location) : clamp01(location));
  const colorStops = raw.colorStops
    .map((stop) => ({
      location: reversePosition(typeof stop.location === 'number' ? stop.location : 0),
      color: colorToCss(stop.color) ?? '#000000'
    }))
    .sort((a, b) => a.location - b.location);
  const opacityStops = (Array.isArray(raw.opacityStops) ? raw.opacityStops : [])
    .map((stop) => ({
      location: reversePosition(typeof stop.location === 'number' ? stop.location : 0),
      opacity: clamp01(typeof stop.opacity === 'number' ? stop.opacity : 1)
    }))
    .sort((a, b) => a.location - b.location);
  if (colorStops.length === 0) return undefined;
  const stops = interpolateGradientStops(colorStops, opacityStops);
  const style = overlay.type ?? 'linear';
  const gradientType =
    style === 'linear' ? 'linear' : style === 'radial' ? 'radial' : style === 'angle' ? 'angular' : undefined;
  if (!gradientType) return undefined;
  const rawAngle = typeof overlay.angle === 'number' ? overlay.angle : 90;
  const cssAngle = (((90 - rawAngle) % 360) + 360) % 360;
  const radians = ((cssAngle - 90) * Math.PI) / 180;
  const dx = Math.cos(radians) / 2;
  const dy = Math.sin(radians) / 2;
  return {
    type: 'gradient',
    gradientType,
    from: { x: 0.5 - dx, y: 0.5 - dy },
    to: { x: 0.5 + dx, y: 0.5 + dy },
    stops,
    ...(typeof overlay.opacity === 'number' ? { opacity: clamp01(overlay.opacity) } : {})
  };
}

function psdStrokeEffectToUdd(value: unknown): UddTextStroke | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const effect = value as {
    present?: boolean;
    enabled?: boolean;
    fillType?: string;
    position?: string;
    opacity?: number;
    size?: unknown;
    color?: Color;
  };
  if (effect.present === false || effect.enabled === false) return undefined;
  if (effect.fillType && effect.fillType !== 'color') return undefined;
  const color = colorToCss(effect.color);
  const width = unitValue(effect.size, 0);
  if (!color || !(width > 0)) return undefined;
  const position =
    effect.position === 'inside' || effect.position === 'outside' || effect.position === 'center'
      ? effect.position
      : 'center';
  return {
    color,
    width,
    position,
    ...(typeof effect.opacity === 'number' ? { opacity: clamp01(effect.opacity) } : {})
  };
}

function extractPsdTextStyleEffects(effects: LayerEffectsInfo | undefined): {
  fillGradient?: Extract<UddFill, { type: 'gradient' }>;
  stroke?: UddTextStroke;
  consumedGradient: boolean;
  consumedStroke: boolean;
} {
  if (!effects) return { consumedGradient: false, consumedStroke: false };
  const gradientList = (
    Array.isArray(effects.gradientOverlay)
      ? effects.gradientOverlay
      : effects.gradientOverlay
        ? [effects.gradientOverlay]
        : []
  ) as unknown[];
  const gradientEffect = gradientList.find((item) => {
    if (!item || typeof item !== 'object') return false;
    const record = item as { present?: boolean; enabled?: boolean };
    return record.present !== false && record.enabled !== false;
  });
  const fillGradient = gradientEffect ? psdGradientOverlayToUdd(gradientEffect) : undefined;
  const strokeList = (
    Array.isArray(effects.stroke) ? effects.stroke : effects.stroke ? [effects.stroke] : []
  ) as unknown[];
  const strokeEffect = strokeList.find((item) => {
    if (!item || typeof item !== 'object') return false;
    const record = item as { present?: boolean; enabled?: boolean };
    return record.present !== false && record.enabled !== false;
  });
  const stroke = strokeEffect ? psdStrokeEffectToUdd(strokeEffect) : undefined;
  return {
    ...(fillGradient ? { fillGradient } : {}),
    ...(stroke ? { stroke } : {}),
    consumedGradient: Boolean(fillGradient),
    consumedStroke: Boolean(stroke)
  };
}

function parseEffectsFromPsd(
  effects: LayerEffectsInfo | undefined,
  nodeId: string,
  rawRef: string,
  degraded: UddDegradationRecord[],
  unsupported: UddUnsupportedFeature[]
): UddNode['effects'] {
  if (!effects || effects.disabled) return undefined;
  const out: NonNullable<UddNode['effects']> = [];
  const shadow = (value: LayerEffectShadowLike, type: 'shadow' | 'inner-shadow'): void => {
    if (!value || value.present === false || value.enabled === false) return;
    const color = colorToCss(value.color);
    if (!color) return;
    const distance = unitValue(value.distance, 0);
    const angle = ((typeof value.angle === 'number' ? value.angle : 120) * Math.PI) / 180;
    const x = Math.cos(angle) * distance;
    const y = Math.sin(angle) * distance;
    out.push({
      type,
      color,
      x: Number(x.toFixed(3)),
      y: Number(y.toFixed(3)),
      blur: Math.max(0, unitValue(value.size, 0)),
      ...(value.choke !== undefined ? { spread: unitValue(value.choke, 0) } : {}),
      ...(value.opacity !== undefined ? { opacity: clamp01(value.opacity) } : {}),
      ...(typeof value.blendMode === 'string' && value.blendMode !== '' ? { blendMode: value.blendMode } : {})
    });
  };
  for (const shadowValue of Array.isArray(effects.dropShadow) ? effects.dropShadow : []) shadow(shadowValue, 'shadow');
  for (const shadowValue of Array.isArray(effects.innerShadow) ? effects.innerShadow : []) shadow(shadowValue, 'inner-shadow');
  const unsupportedEffects: string[] = [];
  if (Array.isArray(effects.solidFill) && effects.solidFill.some(e => e.present !== false && e.enabled !== false)) {
    unsupportedEffects.push('solidFill');
  }
  if (effects.outerGlow?.present && effects.outerGlow.enabled !== false) unsupportedEffects.push('outerGlow');
  if (effects.innerGlow?.present && effects.innerGlow.enabled !== false) unsupportedEffects.push('innerGlow');
  if (effects.bevel?.present && effects.bevel.enabled !== false) unsupportedEffects.push('bevel');
  if (effects.satin?.present && effects.satin.enabled !== false) unsupportedEffects.push('satin');
  if ((Array.isArray(effects.gradientOverlay) && effects.gradientOverlay.some((e) => e.present !== false && e.enabled !== false)) || (effects.gradientOverlay && !Array.isArray(effects.gradientOverlay))) {
    unsupportedEffects.push('gradientOverlay');
  }
  if (effects.patternOverlay?.present && effects.patternOverlay.enabled !== false) unsupportedEffects.push('patternOverlay');
  if (
    (Array.isArray(effects.stroke) && effects.stroke.some((effect) => effect.present !== false && effect.enabled !== false)) ||
    (effects.stroke && !Array.isArray(effects.stroke))
  ) {
    unsupportedEffects.push('stroke');
  }
  for (const name of unsupportedEffects) {
    out.push({ type: 'unknown', name: `psd-${name}` });
    unsupported.push({
      feature: `effect:${name}`,
      nodeId,
      path: rawRef,
      message: `Photoshop layer effect "${name}" is preserved as metadata only in M1`
    });
    degraded.push({
      feature: `effect:${name}`,
      strategy: 'ignore',
      message: `Photoshop layer effect "${name}" is not projected to Scene v1`,
      nodeId,
      path: rawRef
    });
  }
  return out.length > 0 ? out : undefined;
}

interface LayerEffectShadowLike {
  present?: boolean;
  enabled?: boolean;
  size?: unknown;
  angle?: number;
  distance?: unknown;
  color?: Color;
  opacity?: number;
  blendMode?: string;
  choke?: unknown;
}

function vectorPathsFromMask(layer: Layer, frame: UddFrame, nodeId: string, degraded: UddDegradationRecord[]): UddVectorPath[] {
  const mask = layer.vectorMask;
  if (!mask || mask.disable || !Array.isArray(mask.paths)) return [];
  const out: UddVectorPath[] = [];
  const fmt = (value: number): string => Number(value.toFixed(3)).toString();
  for (const path of mask.paths as BezierPath[]) {
    const knots = Array.isArray(path.knots) ? path.knots : [];
    if (knots.length === 0) continue;
    const points = knots.map((knot) => {
      const nums = Array.isArray(knot.points) ? knot.points : [];
      if (nums.length >= 6) {
        return {
          pre: { x: nums[0]! - frame.x, y: nums[1]! - frame.y },
          anchor: { x: nums[2]! - frame.x, y: nums[3]! - frame.y },
          post: { x: nums[4]! - frame.x, y: nums[5]! - frame.y }
        };
      }
      if (nums.length >= 4) {
        return {
          pre: { x: nums[0]! - frame.x, y: nums[1]! - frame.y },
          anchor: { x: nums[2]! - frame.x, y: nums[3]! - frame.y },
          post: { x: nums[2]! - frame.x, y: nums[3]! - frame.y }
        };
      }
      if (nums.length >= 2) {
        const anchor = { x: nums[0]! - frame.x, y: nums[1]! - frame.y };
        return { pre: anchor, anchor, post: anchor };
      }
      return undefined;
    }).filter((point): point is NonNullable<typeof point> => point !== undefined);
    if (points.length === 0) continue;
    const parts: string[] = [`M ${fmt(points[0]!.anchor.x)} ${fmt(points[0]!.anchor.y)}`];
    for (let index = 1; index < points.length; index += 1) {
      const prev = points[index - 1]!;
      const current = points[index]!;
      parts.push(
        `C ${fmt(prev.post.x)} ${fmt(prev.post.y)} ${fmt(current.pre.x)} ${fmt(current.pre.y)} ${fmt(current.anchor.x)} ${fmt(current.anchor.y)}`
      );
    }
    if (!path.open) {
      const last = points[points.length - 1]!;
      const first = points[0]!;
      parts.push(
        `C ${fmt(last.post.x)} ${fmt(last.post.y)} ${fmt(first.pre.x)} ${fmt(first.pre.y)} ${fmt(first.anchor.x)} ${fmt(first.anchor.y)}`
      );
      parts.push('Z');
    }
    out.push({
      d: parts.join(' '),
      fillRule: path.fillRule === 'even-odd' ? 'evenodd' : 'nonzero'
    });
  }
  if (out.length === 0) {
    degraded.push({
      feature: 'vectorMask.paths',
      strategy: 'empty',
      message: 'Vector mask paths could not be decoded',
      nodeId
    });
  }
  return out;
}

interface ImportCtx {
  store: AssetStore;
  ids: IdAllocator;
  images: Map<string, UddImageAsset>;
  imageBySha: Map<string, UddImageAsset>;
  unsupported: UddUnsupportedFeature[];
  degraded: UddDegradationRecord[];
  warnings: CgErrorShape[];
  maxImagePixels: number;
}

async function registerImage(
  ctx: ImportCtx,
  bytes: Uint8Array,
  width: number,
  height: number,
  name: string,
  source: string,
  nodeId?: string
): Promise<UddImageAsset | undefined> {
  if (width * height > ctx.maxImagePixels) {
    ctx.unsupported.push({
      feature: 'image',
      nodeId,
      message: `Image "${name}" exceeds ${ctx.maxImagePixels} pixels`
    });
    return undefined;
  }
  const sha = sha256OfBytes(bytes);
  const existing = ctx.imageBySha.get(sha);
  if (existing) return existing;
  const stored = await ctx.store.put(bytes, 'image/png');
  const asset: UddImageAsset = {
    id: ctx.ids.allocate(`img-${ctx.images.size + 1}`, 'img'),
    name,
    mime: 'image/png',
    sha256: stored.sha256,
    byteLength: stored.byteLength,
    width,
    height,
    source
  };
  ctx.images.set(asset.id, asset);
  ctx.imageBySha.set(sha, asset);
  return asset;
}

async function layerImageAsset(
  ctx: ImportCtx,
  layer: Layer,
  name: string,
  source: string,
  nodeId: string
): Promise<UddImageAsset | undefined> {
  if (!layer.imageData) return undefined;
  const pixels = normalizePixels(layer.imageData);
  if (!pixels) {
    ctx.degraded.push({
      feature: 'pixel-data',
      strategy: 'skip',
      message: `Unsupported pixel format in layer "${name}"`,
      nodeId
    });
    return undefined;
  }
  const png = encodePngRgba(layer.imageData.width, layer.imageData.height, pixels);
  if (!png) return undefined;
  return registerImage(ctx, png, layer.imageData.width, layer.imageData.height, name, source, nodeId);
}

// Native Txt2 validation must reconstruct the same editable frame even when
// Photoshop saved an empty raster rectangle for the text layer.
export function projectPsdText(layer: Layer, textStyleEffects = extractPsdTextStyleEffects(layer.effects)) {
  const text = layer.text!;
  const frame = boundsOfLayer(layer);
  const fontSize = text.style?.fontSize ?? 12;
  const runs = parseTextRuns(layer).map((run) =>
    textStyleEffects.fillGradient || textStyleEffects.stroke
      ? {
          ...run,
          style: {
            ...(run.style ?? {}),
            ...(textStyleEffects.fillGradient ? { fillGradient: textStyleEffects.fillGradient } : {}),
            ...(textStyleEffects.stroke ? { stroke: textStyleEffects.stroke } : {})
          }
        }
      : run
  );
  let textFrame = frame;
  if (textFrame.width <= 0 || textFrame.height <= 0) {
    const lines = text.text.split(/\r?\n/);
    const longest = Math.max(1, ...lines.map((line) => line.length));
    const width = Math.max(1, Math.round(longest * fontSize * 0.62));
    const style = runs[0]?.style;
    const lineHeight = typeof style?.lineHeight === 'number' ? style.lineHeight : fontSize;
    const anchorX = text.transform?.[4] ?? frame.x;
    const baselineY = text.transform?.[5] ?? frame.y;
    const alignment = style?.textAlign;
    textFrame = {
      x: anchorX - (alignment === 'center' ? width / 2 : alignment === 'right' ? width : 0),
      y: baselineY - (lineHeight - fontSize) / 2 - fontSize * 0.8,
      width,
      height: Math.max(1, Math.round(lines.length * fontSize * 1.25))
    };
  }
  return { runs, textFrame };
}

async function convertLayer(
  ctx: ImportCtx,
  layer: Layer,
  rawRef: string,
  depth: number
): Promise<UddNode | undefined> {
  if (depth > 64) return undefined;
  const name = layer.name || 'Layer';
  const id = ctx.ids.allocate(layer.id !== undefined ? `layer-${layer.id}` : undefined, 'layer');
  const frame = boundsOfLayer(layer);
  const opacity = clamp01(typeof layer.opacity === 'number' ? layer.opacity : 1);
  const visible = layer.hidden !== true;
  const locked = false;
  const blendMode = typeof layer.blendMode === 'string' ? layer.blendMode : undefined;
  const base = {
    id,
    name,
    frame,
    opacity,
    visible,
    locked,
    ...(blendMode && blendMode !== 'normal' && blendMode !== 'pass through' ? { blendMode } : {}),
    source: {
      format: 'psd' as const,
      ...(layer.id !== undefined ? { nativeId: String(layer.id) } : {}),
      rawRef,
      dirty: false
    },
    extensions: { psd: { rawRef } }
  };

  const textStyleEffects = layer.text
    ? extractPsdTextStyleEffects(layer.effects)
    : { consumedGradient: false, consumedStroke: false };
  const remainingEffects =
    layer.effects && (textStyleEffects.consumedGradient || textStyleEffects.consumedStroke)
      ? ({
          ...layer.effects,
          ...(textStyleEffects.consumedGradient ? { gradientOverlay: undefined } : {}),
          ...(textStyleEffects.consumedStroke ? { stroke: undefined } : {})
        } as LayerEffectsInfo)
      : layer.effects;
  const effects = parseEffectsFromPsd(remainingEffects, id, rawRef, ctx.degraded, ctx.unsupported);
  let fills: UddFill[] = [];
  const strokes: UddStroke[] = [];
  // A stroke-only path still carries a fill descriptor. Keep the old fill fallback for
  // legacy shapes without paths, where the descriptor is the only interior information.
  const outlineOnly = layer.vectorMask?.paths.length && layer.vectorStroke?.fillEnabled === false;
  const vectorFill = outlineOnly ? undefined : parseVectorFill(layer.vectorFill);
  if (vectorFill) fills.push(vectorFill);
  const vectorStroke = parseVectorStroke(layer);
  if (vectorStroke) strokes.push(vectorStroke);

  const masks: UddMaskData[] = [];
  if (layer.mask && !layer.mask.disabled) {
    masks.push({ type: 'alpha', enabled: true });
    ctx.unsupported.push({
      feature: 'mask',
      nodeId: id,
      path: rawRef,
      message: 'Pixel layer mask is preserved as metadata but not applied in M1 projection'
    });
    ctx.degraded.push({
      feature: 'mask',
      strategy: 'metadata-only',
      message: 'Pixel layer mask is not applied by M1 Scene projection',
      nodeId: id,
      path: rawRef
    });
  }
  if (layer.realMask && !layer.realMask.disabled) {
    masks.push({ type: 'alpha', enabled: true });
  }
  if (layer.clipping) {
    ctx.unsupported.push({
      feature: 'clipping-mask',
      nodeId: id,
      path: rawRef,
      message: 'Photoshop clipping mask flag is preserved but clipping group is not applied in M1'
    });
    ctx.degraded.push({
      feature: 'clipping-mask',
      strategy: 'metadata-only',
      message: 'Photoshop clipping mask is not applied by M1 Scene projection',
      nodeId: id,
      path: rawRef
    });
  }
  if ((layer as { placedLayer?: unknown }).placedLayer) {
    ctx.unsupported.push({
      feature: 'smart-object',
      nodeId: id,
      path: rawRef,
      message: 'Smart object placed layer is preserved as a raster layer or opaque node'
    });
  }

  const common = {
    ...base,
    ...(fills.length > 0 ? { fills } : {}),
    ...(strokes.length > 0 ? { strokes } : {}),
    ...(effects ? { effects } : {}),
    ...(masks.length > 0 ? { masks } : {})
  };

  // Text layers take precedence over their raster preview.
  if (layer.text && typeof layer.text.text === 'string') {
    const { runs, textFrame } = projectPsdText(layer, textStyleEffects);
    if (frame.width <= 0 || frame.height <= 0) {
      ctx.degraded.push({
        feature: 'text.bounds',
        strategy: 'estimate-from-font-size',
        message: 'Text layer bounds were empty; estimated from font size and line count',
        nodeId: id,
        path: rawRef
      });
    }
    const transform = layer.text.transform;
    let rotation: number | undefined;
    if (Array.isArray(transform) && transform.length >= 6) {
      const [a, b, c, d] = transform;
      if (Math.abs(a - 1) > 1e-4 || Math.abs(d - 1) > 1e-4 || Math.abs(c) > 1e-4 || Math.abs(b) > 1e-4) {
        const angle = (Math.atan2(b, a) * 180) / Math.PI;
        if (Math.abs(angle) > 1e-4) rotation = angle;
        if (Math.abs(Math.hypot(a, b) - 1) > 1e-3 || Math.abs(Math.hypot(c, d) - 1) > 1e-3) {
          ctx.degraded.push({
            feature: 'text.transform.scale',
            strategy: 'rotation-only',
            message: 'Text layer transform scale was not preserved; rotation only',
            nodeId: id,
            path: rawRef
          });
        }
      }
    }
    const pointAnchor: [number, number] | undefined = layer.text.shapeType === 'point' &&
      layer.text.orientation !== 'vertical' && (!layer.text.warp || layer.text.warp.style === 'none') &&
      transform?.length === 6 && transform.slice(0, 4).every((v, i) => v === (i % 3 ? 0 : 1))
      ? [transform[4] - textFrame.x, transform[5] - textFrame.y] : undefined;
    const preview = frame.width > 0 && frame.height > 0
      ? await layerImageAsset(ctx, layer, name, `psd:${rawRef}:text-preview`, id)
      : undefined;
    return {
      ...common,
      kind: 'text',
      frame: textFrame,
      ...(rotation ? { transform: { rotation } } : {}),
      text: { runs, ...(pointAnchor ? { pointAnchor } : {}), ...(preview ? { preview: { assetId: preview.id, frame,
        signature: textPreviewSignature(runs, textFrame, rotation) } } : {}) }
    };
  }

  // Vector shape layers.
  const paths = vectorPathsFromMask(layer, frame, id, ctx.degraded);
  if (paths.length > 0) {
    return {
      ...common,
      kind: 'vector',
      vector: { paths, viewBox: frame }
    };
  }
  if (layer.vectorFill && frame.width > 0 && frame.height > 0) {
    ctx.degraded.push({
      feature: 'vector.shape-without-path',
      strategy: 'rectangle-fallback',
      message: 'Vector fill had no readable vector mask; approximated as a rectangle',
      nodeId: id,
      path: rawRef
    });
    return {
      ...common,
      kind: 'shape',
      shape: { type: 'rectangle' }
    };
  }

  // Adjustment layers and other non-pixel layers.
  if (layer.adjustment) {
    const type = (layer.adjustment as { type?: string }).type ?? 'unknown';
    ctx.unsupported.push({
      feature: `adjustment:${type}`,
      nodeId: id,
      path: rawRef,
      message: `Adjustment layer "${type}" is preserved as opaque placeholder`
    });
    return {
      ...common,
      kind: 'opaque',
      opaque: { reason: `Adjustment layer: ${type}`, rawRef, nativeClass: 'adjustment' }
    };
  }

  // Group layers.
  if (Array.isArray(layer.children) && layer.children.length > 0) {
    const children: UddNode[] = [];
    for (let index = 0; index < layer.children.length; index += 1) {
      const child = await convertLayer(ctx, layer.children[index]!, `${rawRef}/children/${index}`, depth + 1);
      if (child) children.push(child);
    }
    const groupFrame = frame.width > 0 && frame.height > 0 ? frame : unionFrames(children.map((child) => child.frame));
    return {
      ...common,
      kind: 'group',
      frame: groupFrame,
      children
    };
  }

  // Pixel layers (and text/shape raster previews that had no vector/text data).
  const asset = await layerImageAsset(ctx, layer, name, `psd:${rawRef}`, id);
  if (asset) {
    const native = pixelEffects(layer.effects);
    if (native) {
      for (const effect of effects ?? []) {
        if (effect.type !== 'unknown') continue;
        if (effect.name === 'psd-stroke' && native.stroke) effect.raw = native.stroke;
        if (effect.name === 'psd-solidFill' && native.solidFill) effect.raw = native.solidFill;
      }
    }
    return {
      ...common,
      kind: 'image',
      image: { assetId: asset.id, fit: 'fill' }
    };
  }

  if (layer.sectionDivider) {
    return {
      ...common,
      kind: 'opaque',
      opaque: { reason: 'Section divider without children', rawRef, nativeClass: 'sectionDivider' }
    };
  }

  // A zero-sized raster is a real layer in Photoshop. Dropping it shifts
  // every subsequent native reference, including editable text layers.
  if (!frame.width && !frame.height && !layer.placedLayer && !layer.vectorFill &&
      !layer.vectorMask && !layer.mask && !layer.realMask && !layer.effects) {
    return {
      ...common,
      kind: 'opaque',
      opaque: { reason: 'Empty pixel layer', rawRef, nativeClass: 'emptyPixelLayer' }
    };
  }

  ctx.unsupported.push({
    feature: 'empty-layer',
    nodeId: id,
    path: rawRef,
    message: `Layer "${name}" has no supported visual content and is preserved as opaque`
  });
  return {
    ...common,
    kind: 'opaque',
    opaque: { reason: 'Layer has no supported visual content', rawRef }
  };
}

/** Detect PSD/PSB by file signature and header. */
export async function detectPsd(input: Uint8Array): Promise<boolean> {
  const header = parseHeader(input);
  return header !== undefined && header.width > 0 && header.height > 0;
}

export async function importPsd(
  input: Uint8Array,
  options: ImportOptions = {}
): Promise<Result<ImportResult>> {
  const header = parseHeader(input);
  if (!header) {
    return failResult<ImportResult>([
      formatError(STAGE, 'PSD_HEADER_INVALID', 'File does not have a valid PSD/PSB header')
    ]);
  }
  if (header.width <= 0 || header.height <= 0) {
    return failResult<ImportResult>([
      formatError(STAGE, 'PSD_SIZE_INVALID', `Invalid document size ${header.width}x${header.height}`)
    ]);
  }
  const maxImagePixels = options.limits?.maxImagePixels ?? 100_000_000;
  if (header.width * header.height > maxImagePixels) {
    return failResult<ImportResult>([
      formatError(
        STAGE,
        'PSD_PIXEL_LIMIT_EXCEEDED',
        `Document ${header.width}x${header.height} exceeds ${maxImagePixels} pixels`,
        { suggestion: 'Use a smaller document or raise format limits deliberately' }
      )
    ]);
  }

  ensureReaderHooks();
  const store = options.store ?? new MemoryAssetStore();
  const fileName = options.fileName ?? (header.version === 2 ? 'design.psb' : 'design.psd');
  const originalSha = sha256OfBytes(input);
  const originalStored = await store.put(input, MIME);

  let psd: Psd;
  try {
    psd = readPsd(input as unknown as ArrayBuffer, {
      useImageData: true,
      skipCompositeImageData: true,
      skipThumbnail: true,
      skipLinkedFilesData: true,
      totalMemoryLimit: options.limits?.maxTotalBytes ?? 512 * 1024 * 1024
    });
  } catch (error) {
    return failResult<ImportResult>([
      formatError(STAGE, 'PSD_PARSE_FAILED', `PSD parsing failed: ${(error as Error).message}`)
    ]);
  }

  const ctx: ImportCtx = {
    store,
    ids: new IdAllocator(),
    images: new Map(),
    imageBySha: new Map(),
    unsupported: [],
    degraded: [],
    warnings: [],
    maxImagePixels
  };

  const doc = createUddDocument({
    format: 'psd',
    fileName,
    mime: MIME,
    sha256: originalSha,
    byteLength: input.byteLength,
    originalRef: originalSha,
    ...(fileName ? { title: fileName.replace(/\.(psd|psb)$/i, '') } : {}),
    importer: PSD_IMPORTER_ID,
    importerVersion: PSD_IMPORTER_VERSION,
    level: 'B'
  });
  doc.assets.blobs.push({
    id: ctx.ids.allocate('blob-original', 'blob'),
    name: fileName,
    mime: MIME,
    sha256: originalSha,
    byteLength: input.byteLength,
    kind: 'original'
  });

  const artboardId = ctx.ids.allocate('artboard-1', 'artboard');
  const children: UddNode[] = [];
  if (Array.isArray(psd.children) && psd.children.length > 0) {
    for (let index = 0; index < psd.children.length; index += 1) {
      const node = await convertLayer(ctx, psd.children[index]!, `layers/${index}`, 0);
      if (node) children.push(node);
    }
  } else {
    // Flattened PSD: decode the composite image as a single image layer.
    let flat: Psd;
    try {
      flat = readPsd(input as unknown as ArrayBuffer, {
        useImageData: true,
        skipLayerImageData: true,
        skipThumbnail: true,
        skipLinkedFilesData: true,
        totalMemoryLimit: options.limits?.maxTotalBytes ?? 512 * 1024 * 1024
      });
    } catch (error) {
      return failResult<ImportResult>([
        formatError(STAGE, 'PSD_COMPOSITE_FAILED', `PSD composite decode failed: ${(error as Error).message}`)
      ]);
    }
    if (flat.imageData) {
      const pixels = normalizePixels(flat.imageData);
      const png = pixels ? encodePngRgba(flat.imageData.width, flat.imageData.height, pixels) : undefined;
      if (png) {
        const asset = await registerImage(
          ctx,
          png,
          flat.imageData.width,
          flat.imageData.height,
          'Composite',
          'psd:composite',
          artboardId
        );
        if (asset) {
          const nodeId = ctx.ids.allocate('composite', 'layer');
          children.push({
            id: nodeId,
            name: 'Composite',
            kind: 'image',
            frame: { x: 0, y: 0, width: flat.width, height: flat.height },
            opacity: 1,
            visible: true,
            locked: false,
            image: { assetId: asset.id, fit: 'fill' },
            source: { format: 'psd', rawRef: 'composite', dirty: false }
          });
        }
      }
    }
  }

  if (children.length === 0) {
    return failResult<ImportResult>([
      formatError(STAGE, 'PSD_EMPTY', 'PSD contains no layers or readable composite image')
    ]);
  }

  const frameNode: UddNode = {
    id: artboardId,
    kind: 'frame',
    name: fileName.replace(/\.(psd|psb)$/i, '') || 'PSD Artboard',
    frame: { x: 0, y: 0, width: psd.width, height: psd.height },
    opacity: 1,
    visible: true,
    locked: false,
    fills: [{ type: 'solid', color: '#ffffff' }],
    clipsContent: true,
    children,
    source: { format: 'psd', rawRef: 'layers', dirty: false }
  };
  const pageId = ctx.ids.allocate('page-1', 'page');
  const page: UddPage = {
    id: pageId,
    name: 'Page 1',
    frame: { x: 0, y: 0, width: psd.width, height: psd.height },
    children: [frameNode],
    source: { format: 'psd', rawRef: 'layers', dirty: false }
  };
  doc.pages = [page];
  doc.assets.images = [...ctx.images.values()];
  doc.compatibility = {
    importer: PSD_IMPORTER_ID,
    importerVersion: PSD_IMPORTER_VERSION,
    level: 'B',
    unsupported: ctx.unsupported,
    degraded: ctx.degraded,
    notes: [
      `Parsed PSD header: version ${header.version}, ${header.width}x${header.height}, ${header.bitsPerChannel}-bit, colorMode ${header.colorMode}.`,
      'ag-psd reads layer structure, text, vector masks/fills, effects and pixel data in pure JS.',
      'Native PSD writing is not implemented in M1 (planned for M3).'
    ]
  };

  setPsdNativeOrigin(doc, {
    version: 1,
    sourceSha256: originalSha,
    byteLength: input.byteLength,
    psb: header.version === 2,
    header: {
      version: header.version,
      channels: header.channels,
      width: header.width,
      height: header.height,
      bitsPerChannel: header.bitsPerChannel,
      colorMode: header.colorMode
    }
  });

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

export const psdImporter = {
  id: PSD_IMPORTER_ID,
  version: PSD_IMPORTER_VERSION,
  format: 'psd',
  mime: MIME,
  capability: {
    format: 'psd',
    read: 'partial',
    write: 'partial',
    fidelity: 'B',
    notes: [
      'Pure Web/Worker parsing via ag-psd (MIT) with useImageData; no canvas dependency for decoding.',
      'PSD/PSB export is available via exportPsd; text, images, vector fills/masks and shadows are mapped with degradation reports.',
      'Validate large documents against the configured pixel and memory limits.'
    ]
  },
  detect: detectPsd,
  import: importPsd
} as const;
