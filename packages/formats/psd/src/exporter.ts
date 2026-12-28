/**
 * UDD -> PSD/PSB exporter built on `ag-psd` writePsdUint8Array.
 *
 * Layers are rebuilt from UDD: pixel images, text layers, vector-filled shapes and groups.
 * Preview rasters are generated for shape layers so Photoshop/ag-psd preserve layer bounds;
 * unsupported features are reported explicitly.
 */

import {
  writePsdUint8Array,
  type BezierKnot,
  type BezierPath,
  type Color,
  type Layer,
  type LayerEffectsInfo,
  type ParagraphStyle,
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
  validateUddDocument,
  textPreviewSignature,
  type AssetStore,
  type UddDegradationRecord,
  type UddDocument,
  type UddFill,
  type UddFontAsset,
  type UddFrame,
  type UddImageAsset,
  type UddNode,
  type UddShadowEffect,
  type UddStroke,
  type UddTextNode,
  type UddTextStyle
} from '@canvas-gui/document';
import {
  decodePngRgba,
  pixelEffects,
  formatError,
  normalizeSvgPath,
  parseColor,
  readFontMetrics,
  type Diagnostic,
  type ExportOptions,
  type ExportResult
} from '@canvas-gui/formats-shared';
import { writeWithNativeLayout, writeWithSketchLayout } from './text-layout.js';
import { resolveFontAssetForStyle, resolveLineHeightPx } from './font-resolve.js';
import { rectangleBorder } from './rectangle-border.js';
import type { Txt2GenerationOptions, UsedTxt2Font } from './generate-text-layout.js';
import { psdDocumentDigest, readPsdNativeOrigin } from './native-origin.js';
import { tryPatchNativeDelta } from './native-delta.js';
import {
  composeLayersRgba,
  composeHighDepth,
  editHighDepthLayers,
  type HighDepthEdits,
  restoreLayerChannels,
  readOriginalRebuildMeta,
  replaceColorModeDataSection,
  supportsLayeredModeBits
} from './native-rebuild.js';

export const PSD_EXPORTER_ID = '@canvas-gui/formats-psd';
export const PSD_EXPORTER_VERSION = '0.1.0';
const STAGE = 'format.psd.export';
const MIME = 'image/vnd.adobe.photoshop';
const MAX_PREVIEW_PIXELS = 16_000_000;

const PSD_BLEND_MODES = new Set([
  'normal',
  'dissolve',
  'darken',
  'multiply',
  'color burn',
  'linear burn',
  'darker color',
  'lighten',
  'screen',
  'color dodge',
  'linear dodge',
  'lighter color',
  'overlay',
  'soft light',
  'hard light',
  'vivid light',
  'linear light',
  'pin light',
  'hard mix',
  'difference',
  'exclusion',
  'subtract',
  'divide',
  'hue',
  'saturation',
  'color',
  'luminosity'
]);

export interface PsdExportOptions extends ExportOptions {
  /** Synchronous in-place edits keyed by original Photoshop layer ID. Requires native 16/32-bit RGB. */
  highDepthEdits?: HighDepthEdits;
  /** Reuse validated Txt2 for unchanged native PSD text. */
  preserveNativeTextLayout?: boolean;
  /** Compose Txt2 from editable point text and font assets. Defaults on unless preserving native layout. */
  generateTextLayout?: boolean;
  /**
   * Return the original PSD/PSB bytes when the imported document is unchanged.
   * Defaults on. Set false to force a rebuilt export.
   */
  preserveOriginal?: boolean;
  /**
   * Preserve original PSD bit depth and color mode on full rebuild when supported.
   * Defaults on. Set false to force 8-bit RGB rebuild.
   */
  preserveColorMode?: boolean;
  /**
   * Optional fallback to load missing font binaries (e.g. installed system font files)
   * so Txt2 can be generated even when UDD font assets lack embedded bytes.
   */
  resolveFontBytes?: Txt2GenerationOptions['resolveFontBytes'];
  /**
   * Txt2 only: prefer external font bytes from `resolveFontBytes` (when PostScript name matches)
   * over embedded document font binaries. Useful with font delivery packages.
   */
  preferResolvedFontBytes?: boolean;
  /** Txt2 only: reports each unique font binary used for composition so callers can ship matching font files. */
  onFontUsed?: (font: UsedTxt2Font) => void;
}

interface ExportCtx {
  regenerateSketchText: boolean;
  textLayers?: Map<Layer, UddTextNode>;
  layerOriginRefs: Map<Layer, string | undefined>;
  document: UddDocument;
  store: AssetStore | undefined;
  errors: CgErrorShape[];
  warnings: Diagnostic[];
  degraded: UddDegradationRecord[];
  imageCache: Map<string, Uint8ClampedArray | undefined>;
  fontMetrics: Map<string, Promise<ReturnType<typeof readFontMetrics>>>;
}

async function textFontMetrics(style: UddTextStyle | undefined, ctx: ExportCtx): Promise<ReturnType<typeof readFontMetrics>> {
  const font = resolveFontAssetForStyle(style, ctx.document.assets.fonts);
  if (!font?.sha256 || !ctx.store) return undefined;
  let metrics = ctx.fontMetrics.get(font.sha256);
  if (!metrics) {
    metrics = ctx.store.get(font.sha256).then((asset) => asset ? readFontMetrics(asset.bytes) : undefined);
    ctx.fontMetrics.set(font.sha256, metrics);
  }
  return metrics;
}

interface RgbColor {
  r: number;
  g: number;
  b: number;
}

function rgb(value: string | undefined): RgbColor | undefined {
  const parsed = parseColor(value);
  if (!parsed) return undefined;
  return { r: parsed.r, g: parsed.g, b: parsed.b };
}

function psdBlendMode(
  value: string | undefined,
  nodeId: string,
  ctx: ExportCtx
): Layer['blendMode'] {
  if (!value || value === 'pass through') return 'normal';
  if (PSD_BLEND_MODES.has(value)) return value as Layer['blendMode'];
  ctx.degraded.push({
    feature: `blendMode:${value}`,
    strategy: 'normal-fallback',
    message: `Blend mode "${value}" is not supported by PSD export; using normal`,
    nodeId
  });
  return 'normal';
}

function rgbaFill(
  width: number,
  height: number,
  value: string | undefined
): { width: number; height: number; data: Uint8ClampedArray } | undefined {
  if (width <= 0 || height <= 0 || width * height > MAX_PREVIEW_PIXELS) return undefined;
  const parsed = parseColor(value);
  const data = new Uint8ClampedArray(width * height * 4);
  if (!parsed) return { width, height, data };
  for (let i = 0; i < data.length; i += 4) {
    data[i] = parsed.r;
    data[i + 1] = parsed.g;
    data[i + 2] = parsed.b;
    data[i + 3] = Math.round(parsed.a * 255);
  }
  return { width, height, data };
}

function transparentFill(
  width: number,
  height: number
): { width: number; height: number; data: Uint8ClampedArray } | undefined {
  if (width <= 0 || height <= 0 || width * height > MAX_PREVIEW_PIXELS) return undefined;
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

function ellipseFill(
  width: number,
  height: number,
  value: string | undefined
): { width: number; height: number; data: Uint8ClampedArray } | undefined {
  if (width <= 0 || height <= 0 || width * height > MAX_PREVIEW_PIXELS) return undefined;
  const parsed = parseColor(value);
  const data = new Uint8ClampedArray(width * height * 4);
  if (!parsed) return { width, height, data };
  const alpha = Math.round(parsed.a * 255);
  const rx = width / 2;
  const ry = height / 2;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const dx = (x + 0.5 - rx) / rx;
      const dy = (y + 0.5 - ry) / ry;
      if (dx * dx + dy * dy <= 1) {
        const index = (y * width + x) * 4;
        data[index] = parsed.r;
        data[index + 1] = parsed.g;
        data[index + 2] = parsed.b;
        data[index + 3] = alpha;
      }
    }
  }
  return { width, height, data };
}

function vectorFillFromUdd(fills: UddFill[] | undefined): VectorContent | undefined {
  const fill = fills?.find((item) => item.enabled !== false && (item.type === 'solid' || item.type === 'gradient'));
  if (!fill) return undefined;
  if (fill.type === 'solid') {
    const color = parseColor(fill.color);
    if (!color) return undefined;
    return { type: 'color', color: { r: color.r, g: color.g, b: color.b } };
  }
  if (fill.type === 'gradient') {
    const stops = fill.stops
      .slice()
      .sort((a, b) => a.position - b.position)
      .map((stop) => {
        const color = parseColor(stop.color) ?? { r: 0, g: 0, b: 0, a: 1 };
        return {
          color: { r: color.r, g: color.g, b: color.b },
          location: stop.position,
          midpoint: 0.5
        };
      });
    if (stops.length === 0) return undefined;
    const opacityStops = fill.stops
      .slice()
      .sort((a, b) => a.position - b.position)
      .map((stop) => {
        const color = parseColor(stop.color);
        return {
          opacity: (fill.opacity ?? 1) * (stop.opacity ?? 1) * (color?.a ?? 1),
          location: stop.position,
          midpoint: 0.5
        };
      });
    return {
      name: 'canvas-gui gradient',
      type: 'solid',
      smoothness: 1,
      colorStops: stops,
      opacityStops,
      style: fill.gradientType === 'radial' ? 'radial' : fill.gradientType === 'angular' ? 'angle' : 'linear'
    } as VectorContent;
  }
  return undefined;
}

function vectorStrokeFromUdd(strokes: UddStroke[] | undefined): Layer['vectorStroke'] | undefined {
  const stroke = strokes?.find((item) => item.enabled !== false && item.width > 0);
  if (!stroke) return undefined;
  const color = parseColor(stroke.color);
  if (!color) return undefined;
  return {
    strokeEnabled: true,
    lineWidth: { units: 'Pixels', value: stroke.width },
    ...(stroke.dash?.length ? {
      lineDashSet: stroke.dash.map(value => ({ units: 'Points' as const, value })),
      lineCapType: stroke.dash[0] === 0 ? 'round' as const : 'butt' as const
    } : {}),
    lineAlignment: stroke.position === 'inside' || stroke.position === 'outside' ? stroke.position : 'center',
    content: { type: 'color', color: { r: color.r, g: color.g, b: color.b } },
    opacity: (stroke.opacity ?? 1) * color.a
  };
}

function vectorPaint(fill: Layer['vectorFill'], stroke: Layer['vectorStroke']): Partial<Layer> {
  // A stroke-only shape needs a content descriptor with the interior explicitly disabled.
  if (stroke) return { vectorFill: fill ?? stroke.content, vectorStroke: { ...stroke, fillEnabled: !!fill } };
  return fill ? { vectorFill: fill } : {};
}

function shadowToPsd(effect: UddShadowEffect): Record<string, unknown> {
  const color = parseColor(effect.color) ?? { r: 0, g: 0, b: 0, a: 1 };
  const distance = Math.hypot(effect.x, effect.y);
  let angle = 0;
  if (distance > 0) {
    angle = (Math.atan2(effect.y, effect.x) * 180) / Math.PI;
    if (angle < 0) angle += 360;
  }
  return {
    present: true,
    showInDialog: true,
    enabled: true,
    blendMode: effect.blendMode && PSD_BLEND_MODES.has(effect.blendMode) ? effect.blendMode : 'multiply',
    size: { units: 'Pixels', value: effect.blur },
    distance: { units: 'Pixels', value: Number(distance.toFixed(3)) },
    angle: Number(angle.toFixed(3)),
    color: { r: color.r, g: color.g, b: color.b },
    opacity: (effect.opacity ?? 1) * color.a,
    useGlobalLight: false,
    antialiased: true,
    noise: 0,
    choke: { units: 'Pixels', value: effect.spread ?? 0 },
    layerConceals: true,
    // Photoshop expects a contour; ag-psd writes an empty curve when omitted.
    contour: {
      name: 'Linear',
      curve: [
        { x: 0, y: 0 },
        { x: 255, y: 255 }
      ]
    }
  };
}

function cssAngleOfGradient(fill: NonNullable<UddTextStyle['fillGradient']>): number {
  if (!fill.from || !fill.to) return 180;
  const angle = (Math.atan2(fill.to.x - fill.from.x, -(fill.to.y - fill.from.y)) * 180) / Math.PI;
  return Number.isFinite(angle) ? angle : 180;
}

function gradientOverlayFromUdd(fill: NonNullable<UddTextStyle['fillGradient']>): Record<string, unknown> {
  const stops = fill.stops
    .slice()
    .sort((a, b) => a.position - b.position)
    .map((stop) => {
      const color = parseColor(stop.color) ?? { r: 0, g: 0, b: 0, a: 1 };
      return {
        color,
        position: Math.max(0, Math.min(1, stop.position)),
        opacity: Math.max(0, Math.min(1, (stop.opacity ?? 1) * color.a))
      };
    });
  const effective =
    stops.length >= 2
      ? stops
      : stops.length === 1
        ? [{ ...stops[0]!, position: 0 }, { ...stops[0]!, position: 1 }]
        : [
            { color: { r: 0, g: 0, b: 0, a: 1 }, position: 0, opacity: 1 },
            { color: { r: 255, g: 255, b: 255, a: 1 }, position: 1, opacity: 1 }
          ];
  const cssAngle = cssAngleOfGradient(fill);
  // Photoshop's gradient overlay angle uses the counter-clockwise convention
  // (0deg right, 90deg up) and expects signed angles (-180..180);
  // css = 90 - photoshop, so photoshop = 90 - css.
  const rawAngle = 90 - cssAngle;
  let angle = ((rawAngle % 360) + 360) % 360;
  if (angle > 180) angle -= 360;
  angle = Number(angle.toFixed(3));
  const type = fill.gradientType === 'radial' ? 'radial' : fill.gradientType === 'angular' ? 'angle' : 'linear';
  return {
    present: true,
    showInDialog: true,
    enabled: true,
    blendMode: 'normal',
    opacity: fill.opacity ?? 1,
    align: true,
    scale: 1,
    dither: false,
    reverse: false,
    type,
    angle,
    offset: { x: 0, y: 0 },
    gradient: {
      name: 'canvas-gui gradient',
      type: 'solid',
      smoothness: 1,
      colorStops: effective.map((stop) => ({
        color: { r: stop.color.r, g: stop.color.g, b: stop.color.b },
        location: stop.position,
        midpoint: 0.5
      })),
      opacityStops: effective.map((stop) => ({
        opacity: stop.opacity,
        location: stop.position,
        midpoint: 0.5
      }))
    }
  };
}

function textStrokeEffectFromUdd(stroke: NonNullable<UddTextStyle['stroke']>): Record<string, unknown> {
  const color = parseColor(stroke.color) ?? { r: 0, g: 0, b: 0, a: 1 };
  return {
    present: true,
    showInDialog: true,
    enabled: true,
    position: stroke.position === 'inside' || stroke.position === 'outside' ? stroke.position : 'center',
    fillType: 'color',
    blendMode: 'normal',
    opacity: (stroke.opacity ?? 1) * color.a,
    size: { units: 'Pixels', value: stroke.width },
    color: { r: color.r, g: color.g, b: color.b }
  };
}

function effectsFromUdd(node: UddNode, ctx: ExportCtx): LayerEffectsInfo | undefined {
  const dropShadow: Record<string, unknown>[] = [];
  const innerShadow: Record<string, unknown>[] = [];
  const gradientOverlay: Record<string, unknown>[] = [];
  const stroke: Record<string, unknown>[] = [];
  let solidFill: LayerEffectsInfo['solidFill'];
  if (node.kind === 'text') {
    const textStyle = node.text.runs[0]?.style;
    if (textStyle?.fillGradient) gradientOverlay.push(gradientOverlayFromUdd(textStyle.fillGradient));
    if (textStyle?.stroke && textStyle.stroke.width > 0) stroke.push(textStrokeEffectFromUdd(textStyle.stroke));
  }
  for (const effect of node.effects ?? []) {
    if (effect.enabled === false) continue;
    if (effect.type === 'shadow') dropShadow.push(shadowToPsd(effect));
    else if (effect.type === 'inner-shadow') innerShadow.push(shadowToPsd(effect));
    else if (effect.type === 'blur' || effect.type === 'background-blur') {
      ctx.degraded.push({
        feature: `effect:${effect.type}`,
        strategy: 'drop',
        message: `Blur effect (${effect.type}) is not representable as a PSD layer effect in this exporter`,
        nodeId: node.id
      });
      ctx.warnings.push(
        formatError(STAGE, 'PSD_EXPORT_EFFECT_DROPPED', `Blur effect dropped for node "${node.id}"`, {
          nodeId: node.id
        })
      );
    } else {
      if (node.kind === 'image' && effect.type === 'unknown') {
        if (effect.name === 'psd-stroke') {
          const native = pixelEffects({ stroke: effect.raw });
          if (native?.stroke) { stroke.push(...native.stroke); continue; }
        }
        if (effect.name === 'psd-solidFill') {
          solidFill = pixelEffects({ solidFill: effect.raw })?.solidFill;
          if (solidFill) continue;
        }
      }
      const unknownName = effect.type === 'unknown' ? effect.name : effect.type;
      ctx.degraded.push({
        feature: `effect:${unknownName}`,
        strategy: 'drop',
        message: `Unknown effect "${unknownName}" dropped during PSD export`,
        nodeId: node.id
      });
    }
  }
  if (!solidFill && dropShadow.length === 0 && innerShadow.length === 0 && gradientOverlay.length === 0 && stroke.length === 0) {
    return undefined;
  }
  return {
    ...(solidFill ? { solidFill } : {}),
    ...(dropShadow.length > 0 ? { dropShadow: dropShadow as unknown as LayerEffectsInfo['dropShadow'] } : {}),
    ...(innerShadow.length > 0 ? { innerShadow: innerShadow as unknown as LayerEffectsInfo['innerShadow'] } : {}),
    ...(gradientOverlay.length > 0
      ? { gradientOverlay: gradientOverlay as unknown as LayerEffectsInfo['gradientOverlay'] }
      : {}),
    ...(stroke.length > 0 ? { stroke: stroke as unknown as LayerEffectsInfo['stroke'] } : {})
  };
}

/**
 * 文本层的字体引用。
 *
 * PSD 的 TySh FontSet 里存的是字体的 **PostScript 名**（真实 Photoshop 文件中 Arial
 * 写的是 `ArialMT`，不是显示名 "Arial"），Photoshop 按它匹配本机字体。
 * 因此这里优先写文档字体资产登记的 postScriptName，缺失时才退回 family。
 *
 * 只写显示名会导致"对方装了同一个字体却仍报缺字体"。
 */
function fontReferenceOf(
  style: UddTextStyle | undefined,
  fonts: readonly UddFontAsset[]
): { name: string } | undefined {
  const family = style?.fontFamily;
  if (!family) return undefined;
  const asset = resolveFontAssetForStyle(style, fonts);
  const postScriptName = asset?.postScriptName;
  return { name: postScriptName && postScriptName.trim() !== '' ? postScriptName : family };
}

function textStyleFromUdd(
  style: UddTextStyle | undefined,
  fonts: readonly UddFontAsset[] = []
): TextStyle {
  const result: TextStyle = {};
  const color = parseColor(style?.color);
  const font = fontReferenceOf(style, fonts);
  if (font) result.font = font;
  if (typeof style?.fontSize === 'number') result.fontSize = style.fontSize;
  if (color) {
    const fillColor: Color = { r: color.r, g: color.g, b: color.b };
    result.fillColor = fillColor;
  } else if (style?.fillGradient?.stops[0]) {
    const fallback = parseColor(style.fillGradient.stops[0].color);
    if (fallback) result.fillColor = { r: fallback.r, g: fallback.g, b: fallback.b };
  }
  if (style?.textDecoration === 'underline') result.underline = true;
  if (style?.textDecoration === 'line-through') result.strikethrough = true;
  if (style?.fontStyle === 'italic') result.fauxItalic = true;
  const fontAsset = resolveFontAssetForStyle(style, fonts);
  if (
    typeof style?.fontWeight === 'number' &&
    style.fontWeight >= 600 &&
    (fontAsset?.weight === undefined || Math.abs(fontAsset.weight - style.fontWeight) >= 100)
  ) {
    result.fauxBold = true;
  }
  if (typeof style?.letterSpacing === 'number' && style.fontSize && style.fontSize > 0) {
    // Photoshop expects integer thousandths of an em. Fractional tracking can break text edits.
    result.tracking = Math.round((style.letterSpacing / style.fontSize) * 1000);
  }
  const leadingPx = resolveLineHeightPx(style?.lineHeight, style?.fontSize ?? 16);
  if (leadingPx !== undefined) {
    result.leading = leadingPx;
    result.autoLeading = false;
  }
  return result;
}

function textTransform(frame: UddFrame, anchorX: number, baseline: number, rotation = 0): number[] {
  if (!rotation) return [1, 0, 0, 1, anchorX, frame.y + baseline];
  // Rotate the point-text baseline anchor about the same frame center as the preview.
  const radians = rotation * Math.PI / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const cx = frame.x + frame.width / 2;
  const cy = frame.y + frame.height / 2;
  const dx = anchorX - cx;
  const dy = baseline - frame.height / 2;
  return [cos, sin, -sin, cos, cx + cos * dx - sin * dy, cy + sin * dx + cos * dy];
}

function paragraphStyleFromUdd(style: UddTextStyle | undefined): ParagraphStyle | undefined {
  if (!style?.textAlign) return undefined;
  const justification =
    style.textAlign === 'center'
      ? 'center'
      : style.textAlign === 'right'
        ? 'right'
        : style.textAlign === 'justify'
          ? 'justify-left'
          : 'left';
  return { justification };
}

interface LocalPoint {
  x: number;
  y: number;
  in?: { x: number; y: number };
  out?: { x: number; y: number };
}

interface LocalSubpath {
  points: LocalPoint[];
  closed: boolean;
}

function parseSvgPathPoints(d: string): LocalSubpath[] | undefined {
  const normalized = normalizeSvgPath(d);
  if (!normalized) return undefined;
  const tokens = normalized.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g);
  if (!tokens) return [];
  const paths: LocalSubpath[] = [];
  let current: LocalSubpath | undefined;
  let cx = 0;
  let cy = 0;
  let index = 0;
  let command = '';
  const num = (): number | undefined => {
    if (index >= tokens.length) return undefined;
    const token = tokens[index]!;
    if (/^[a-zA-Z]$/.test(token)) return undefined;
    index += 1;
    const value = Number(token);
    return Number.isFinite(value) ? value : undefined;
  };
  while (index < tokens.length) {
    if (/^[a-zA-Z]$/.test(tokens[index]!)) {
      command = tokens[index]!;
      index += 1;
    } else if (!command) return undefined;
    if (command === 'Z' || command === 'z') {
      if (current) current.closed = true;
      command = '';
      continue;
    }
    if (!['M', 'm', 'L', 'l', 'H', 'h', 'V', 'v', 'C', 'c'].includes(command)) return undefined;
    const relative = command === command.toLowerCase();
    const upper = command.toUpperCase();
    if (upper === 'M') {
      const x = num();
      const y = num();
      if (x === undefined || y === undefined) return undefined;
      cx = relative ? cx + x : x;
      cy = relative ? cy + y : y;
      current = { points: [{ x: cx, y: cy }], closed: false };
      paths.push(current);
      command = relative ? 'l' : 'L';
    } else if (upper === 'L') {
      const x = num();
      const y = num();
      if (x === undefined || y === undefined || !current) return undefined;
      cx = relative ? cx + x : x;
      cy = relative ? cy + y : y;
      current.points.push({ x: cx, y: cy });
    } else if (upper === 'H') {
      const x = num();
      if (x === undefined || !current) return undefined;
      cx = relative ? cx + x : x;
      current.points.push({ x: cx, y: cy });
    } else if (upper === 'V') {
      const y = num();
      if (y === undefined || !current) return undefined;
      cy = relative ? cy + y : y;
      current.points.push({ x: cx, y: cy });
    } else if (upper === 'C') {
      const x1 = num();
      const y1 = num();
      const x2 = num();
      const y2 = num();
      const x = num();
      const y = num();
      if ([x1, y1, x2, y2, x, y].some((value) => value === undefined) || !current) return undefined;
      const c1 = { x: relative ? cx + x1! : x1!, y: relative ? cy + y1! : y1! };
      const c2 = { x: relative ? cx + x2! : x2!, y: relative ? cy + y2! : y2! };
      const end = { x: relative ? cx + x! : x!, y: relative ? cy + y! : y! };
      const prev = current.points[current.points.length - 1]!;
      prev.out = c1;
      current.points.push({ x: end.x, y: end.y, in: c2 });
      cx = end.x;
      cy = end.y;
    }
  }
  return paths.filter((path) => path.points.length > 0);
}

function parseSvgPathToPsdPaths(
  d: string,
  offsetX: number,
  offsetY: number
): BezierPath[] | undefined {
  const paths = parseSvgPathPoints(d);
  if (!paths) return undefined;
  const result: BezierPath[] = [];
  for (const path of paths) {
    const knots: BezierKnot[] = path.points.map((point) => {
      const anchorX = point.x + offsetX;
      const anchorY = point.y + offsetY;
      const pre = point.in ? { x: point.in.x + offsetX, y: point.in.y + offsetY } : { x: anchorX, y: anchorY };
      const post = point.out ? { x: point.out.x + offsetX, y: point.out.y + offsetY } : { x: anchorX, y: anchorY };
      return {
        linked: true,
        points: [pre.x, pre.y, anchorX, anchorY, post.x, post.y]
      };
    });
    if (knots.length === 0) continue;
    result.push({
      open: !path.closed,
      knots,
      fillRule: 'non-zero'
    });
  }
  return result;
}

/**
 * 矩形轮廓（四角直线锚点）。
 *
 * 必须与 vectorFill 成对写入：Photoshop 遇到"有矢量填充但无矢量遮罩"的图层，
 * 会把填充应用到整个画布而不是图层范围——表现为该图层盖住下方所有内容。
 */
function rectBezierPaths(frame: UddFrame): BezierPath[] {
  const x0 = frame.x;
  const y0 = frame.y;
  const x1 = frame.x + frame.width;
  const y1 = frame.y + frame.height;
  const knots: BezierKnot[] = [
    { linked: true, points: [x0, y0, x0, y0, x0, y0] },
    { linked: true, points: [x1, y0, x1, y0, x1, y0] },
    { linked: true, points: [x1, y1, x1, y1, x1, y1] },
    { linked: true, points: [x0, y1, x0, y1, x0, y1] }
  ];
  return [{ open: false, knots, fillRule: 'non-zero' }];
}

function ellipseBezierPaths(frame: UddFrame): BezierPath[] {
  const cx = frame.x + frame.width / 2;
  const cy = frame.y + frame.height / 2;
  const rx = frame.width / 2;
  const ry = frame.height / 2;
  const k = 0.5522847498307936;
  const knots: BezierKnot[] = [
    {
      linked: true,
      points: [cx - k * rx, cy - ry, cx, cy - ry, cx + k * rx, cy - ry]
    },
    {
      linked: true,
      points: [cx + rx, cy - k * ry, cx + rx, cy, cx + rx, cy + k * ry]
    },
    {
      linked: true,
      points: [cx + k * rx, cy + ry, cx, cy + ry, cx - k * rx, cy + ry]
    },
    {
      linked: true,
      points: [cx - rx, cy + k * ry, cx - rx, cy, cx - rx, cy - k * ry]
    }
  ];
  return [{ open: false, knots, fillRule: 'non-zero' }];
}

function flattenSubpath(subpath: LocalSubpath, steps = 10): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  const points = subpath.points;
  if (points.length === 0) return out;
  out.push({ x: points[0]!.x, y: points[0]!.y });
  const segments = subpath.closed ? points.length : points.length - 1;
  for (let i = 0; i < segments; i += 1) {
    const prev = points[i]!;
    const current = points[(i + 1) % points.length]!;
    const p0 = { x: prev.x, y: prev.y };
    const p3 = { x: current.x, y: current.y };
    if (prev.out || current.in) {
      const c1 = prev.out ? { x: prev.out.x, y: prev.out.y } : p0;
      const c2 = current.in ? { x: current.in.x, y: current.in.y } : p3;
      for (let step = 1; step <= steps; step += 1) {
        const t = step / steps;
        const mt = 1 - t;
        const x =
          mt * mt * mt * p0.x + 3 * mt * mt * t * c1.x + 3 * mt * t * t * c2.x + t * t * t * p3.x;
        const y =
          mt * mt * mt * p0.y + 3 * mt * mt * t * c1.y + 3 * mt * t * t * c2.y + t * t * t * p3.y;
        out.push({ x, y });
      }
    } else {
      out.push(p3);
    }
  }
  return out;
}

function pointInContours(point: { x: number; y: number }, contours: { x: number; y: number }[][]): boolean {
  let inside = false;
  for (const contour of contours) {
    for (let i = 0, j = contour.length - 1; i < contour.length; j = i, i += 1) {
      const a = contour[i]!;
      const b = contour[j]!;
      const intersects =
        a.y > point.y !== b.y > point.y &&
        point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y || 1e-12) + a.x;
      if (intersects) inside = !inside;
    }
  }
  return inside;
}

function distanceToSegment(
  px: number,
  py: number,
  a: { x: number; y: number },
  b: { x: number; y: number }
): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq === 0) return Math.hypot(px - a.x, py - a.y);
  let t = ((px - a.x) * dx + (py - a.y) * dy) / lengthSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}

const MAX_PATH_RASTER_PIXELS = 2_000_000;

function rasterizePath(
  d: string,
  width: number,
  height: number,
  fillValue: string | undefined,
  strokeValue: string | undefined,
  strokeWidth: number
): { width: number; height: number; data: Uint8ClampedArray } | undefined {
  if (width <= 0 || height <= 0 || width * height > MAX_PATH_RASTER_PIXELS) return undefined;
  const subpaths = parseSvgPathPoints(d);
  if (!subpaths || subpaths.length === 0) return undefined;
  const contours = subpaths.map((subpath) => flattenSubpath(subpath));
  const fill = parseColor(fillValue);
  const stroke = parseColor(strokeValue);
  const data = new Uint8ClampedArray(width * height * 4);
  if (!fill && !stroke) return { width, height, data };
  const halfStroke = Math.max(0.5, strokeWidth / 2);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const px = x + 0.5;
      const py = y + 0.5;
      let color = fill;
      if (stroke) {
        let near = false;
        for (const contour of contours) {
          const segments = contour.length > 1 ? contour.length - 1 : 0;
          for (let i = 0; i < segments; i += 1) {
            if (distanceToSegment(px, py, contour[i]!, contour[i + 1]!) <= halfStroke) {
              near = true;
              break;
            }
          }
          if (near) break;
        }
        if (near) color = stroke;
        else if (fill && pointInContours({ x: px, y: py }, contours)) color = fill;
        else color = undefined;
      } else if (fill && pointInContours({ x: px, y: py }, contours)) {
        color = fill;
      } else {
        color = undefined;
      }
      if (color) {
        const index = (y * width + x) * 4;
        data[index] = color.r;
        data[index + 1] = color.g;
        data[index + 2] = color.b;
        data[index + 3] = Math.round(color.a * 255);
      }
    }
  }
  return { width, height, data };
}

function resampleImage(
  source: Uint8ClampedArray,
  sourceWidth: number,
  sourceHeight: number,
  targetWidth: number,
  targetHeight: number,
  fit: string | undefined
): Uint8ClampedArray {
  const target = new Uint8ClampedArray(targetWidth * targetHeight * 4);
  let scale = 1;
  let drawWidth = sourceWidth;
  let drawHeight = sourceHeight;
  if (fit === 'fill') {
    // simple stretch: map target pixels directly to source
    for (let y = 0; y < targetHeight; y += 1) {
      const sy = Math.min(sourceHeight - 1, Math.floor((y + 0.5) * (sourceHeight / targetHeight)));
      for (let x = 0; x < targetWidth; x += 1) {
        const sx = Math.min(sourceWidth - 1, Math.floor((x + 0.5) * (sourceWidth / targetWidth)));
        const src = (sy * sourceWidth + sx) * 4;
        const dst = (y * targetWidth + x) * 4;
        target[dst] = source[src]!;
        target[dst + 1] = source[src + 1]!;
        target[dst + 2] = source[src + 2]!;
        target[dst + 3] = source[src + 3]!;
      }
    }
    return target;
  }
  if (fit === 'contain') {
    scale = Math.min(targetWidth / sourceWidth, targetHeight / sourceHeight);
  } else if (fit === 'none') {
    scale = 1;
  } else if (fit === 'scale-down') {
    scale = Math.min(1, Math.min(targetWidth / sourceWidth, targetHeight / sourceHeight));
  } else {
    scale = Math.max(targetWidth / sourceWidth, targetHeight / sourceHeight);
  }
  drawWidth = sourceWidth * scale;
  drawHeight = sourceHeight * scale;
  const offsetX = (targetWidth - drawWidth) / 2;
  const offsetY = (targetHeight - drawHeight) / 2;
  for (let y = 0; y < targetHeight; y += 1) {
    const srcYFloat = (y + 0.5 - offsetY) / scale - 0.5;
    const sy = Math.round(srcYFloat);
    if (sy < 0 || sy >= sourceHeight) continue;
    for (let x = 0; x < targetWidth; x += 1) {
      const srcXFloat = (x + 0.5 - offsetX) / scale - 0.5;
      const sx = Math.round(srcXFloat);
      if (sx < 0 || sx >= sourceWidth) continue;
      const src = (sy * sourceWidth + sx) * 4;
      const dst = (y * targetWidth + x) * 4;
      target[dst] = source[src]!;
      target[dst + 1] = source[src + 1]!;
      target[dst + 2] = source[src + 2]!;
      target[dst + 3] = source[src + 3]!;
    }
  }
  return target;
}

function backgroundLayerFromFills(
  name: string,
  width: number,
  height: number,
  fills: UddFill[] | undefined,
  hidden: boolean,
  opacity = 1,
  x = 0,
  y = 0
): Layer | undefined {
  const solid = fills?.find(
    (item): item is Extract<UddFill, { type: 'solid' }> => item.type === 'solid' && item.enabled !== false
  );
  const gradient = fills?.find(
    (item): item is Extract<UddFill, { type: 'gradient' }> => item.type === 'gradient' && item.enabled !== false
  );
  const fill = solid ?? gradient;
  if (!fill) return undefined;
  if (
    solid &&
    (() => {
      const color = parseColor(solid.color);
      return Boolean(color && color.r === 255 && color.g === 255 && color.b === 255 && color.a === 1);
    })()
  ) {
    return undefined;
  }
  const previewColor = solid ? solid.color : gradient?.stops[0]?.color;
  const preview = rgbaFill(width, height, previewColor);
  if (!preview) return undefined;
  const vectorFill = vectorFillFromUdd([fill]);
  const layer: Layer = {
    name,
    top: Math.round(y),
    left: Math.round(x),
    right: Math.round(x) + width,
    bottom: Math.round(y) + height,
    opacity,
    hidden,
    blendMode: 'normal',
    imageData: preview
  };
  if (vectorFill) {
    layer.vectorFill = vectorFill;
    // vectorFill 必须配 vectorMask，否则 Photoshop 会把填充铺满整个画布。
    layer.vectorMask = {
      paths: rectBezierPaths({ x, y, width, height }),
      disable: false,
      invert: false
    };
  }
  return layer;
}

async function getAssetPixels(
  ctx: ExportCtx,
  asset: UddImageAsset,
  nodeId: string
): Promise<Uint8ClampedArray | undefined> {
  if (ctx.imageCache.has(asset.sha256)) return ctx.imageCache.get(asset.sha256);
  if (!ctx.store) {
    ctx.errors.push(
      formatError(STAGE, 'PSD_EXPORT_ASSETS_REQUIRED', 'PSD export requires an AssetStore for image assets', {
        nodeId,
        assetId: asset.id
      })
    );
    ctx.imageCache.set(asset.sha256, undefined);
    return undefined;
  }
  const stored = await ctx.store.get(asset.sha256);
  if (!stored) {
    ctx.errors.push(
      formatError(STAGE, 'PSD_EXPORT_ASSET_MISSING', `Image bytes for asset "${asset.id}" are missing from the store`, {
        nodeId,
        assetId: asset.id,
        path: asset.sha256
      })
    );
    ctx.imageCache.set(asset.sha256, undefined);
    return undefined;
  }
  const decoded = decodePngRgba(stored.bytes);
  if (!decoded || decoded.width !== asset.width || decoded.height !== asset.height) {
    ctx.degraded.push({
      feature: 'image.decode',
      strategy: 'transparent-placeholder',
      message: `Image asset "${asset.id}" (${asset.mime}) could not be decoded as 8-bit PNG; placeholder transparent layer written`,
      nodeId
    });
    ctx.warnings.push(
      formatError(STAGE, 'PSD_EXPORT_IMAGE_UNSUPPORTED', `Image "${asset.id}" could not be decoded as PNG`, {
        nodeId,
        assetId: asset.id
      })
    );
    ctx.imageCache.set(asset.sha256, undefined);
    return undefined;
  }
  ctx.imageCache.set(asset.sha256, decoded.data);
  return decoded.data;
}

function nodeLayerBase(
  node: UddNode,
  frame: UddFrame,
  ctx: ExportCtx
): Layer {
  return {
    name: node.name,
    top: Math.round(frame.y),
    left: Math.round(frame.x),
    right: Math.round(frame.x + frame.width),
    bottom: Math.round(frame.y + frame.height),
    opacity: node.opacity,
    hidden: node.visible === false,
    blendMode: psdBlendMode(node.blendMode, node.id, ctx)
  };
}

function findComponentNode(document: UddDocument, symbolId: string | undefined, componentId: string | undefined): UddNode | undefined {
  if (!symbolId && !componentId) return undefined;
  const definitionNodeId = componentId
    ? document.components.find((definition) => definition.id === componentId)?.nodeId
    : undefined;
  const walk = (nodes: UddNode[] | undefined): UddNode | undefined => {
    for (const node of nodes ?? []) {
      if (
        node.kind === 'component' &&
        ((symbolId && node.component.symbolId === symbolId) ||
          (componentId && node.component.componentId === componentId) ||
          (definitionNodeId && node.id === definitionNodeId))
      ) {
        return node;
      }
      const nested = walk(node.children);
      if (nested) return nested;
    }
    return undefined;
  };
  for (const page of document.pages) {
    const found = walk(page.children);
    if (found) return found;
  }
  return undefined;
}

async function convertNode(
  ctx: ExportCtx,
  node: UddNode,
  originX: number,
  originY: number,
  depth = 0
): Promise<Layer | undefined> {
  const converted = await convertNodeInner(ctx, node, originX, originY, depth);
  if (converted) {
    const rawRef = node.source?.format === 'psd' ? node.source.rawRef : undefined;
    ctx.layerOriginRefs.set(converted, rawRef);
    const nativeId = rawRef && Number(node.source?.nativeId);
    if (nativeId && Number.isInteger(nativeId) && nativeId > 0 && nativeId <= 0xffffffff) {
      converted.id = nativeId;
    }
  }
  return converted;
}

async function convertNodeInner(
  ctx: ExportCtx,
  node: UddNode,
  originX: number,
  originY: number,
  depth = 0
): Promise<Layer | undefined> {
  if (depth > 32) return undefined;
  const frame: UddFrame = {
    x: node.frame.x - originX,
    y: node.frame.y - originY,
    width: node.frame.width,
    height: node.frame.height
  };
  const base = nodeLayerBase(node, frame, ctx);
  // Sketch represents bitmap layers as rectangles with one image pattern.
  // Reuse the pixel exporter only when the rectangle needs no clipping or border.
  const fills = node.fills?.filter(fill => fill.enabled !== false);
  const pattern = fills?.length === 1 && fills[0]?.type === 'image' ? fills[0] : undefined;
  const squareCorners = Array.isArray(node.cornerRadius)
    ? node.cornerRadius.every(radius => radius === 0) : !node.cornerRadius;
  if (node.kind === 'shape' && node.shape.type === 'rectangle' && pattern && pattern.fit !== 'tile' &&
      squareCorners && !node.strokes?.some(s => s.enabled !== false && s.width > 0)) {
    ctx.degraded.push({
      feature: 'fill.image', strategy: 'rasterize',
      message: 'Rectangle image fill exported as a pixel layer', nodeId: node.id
    });
    base.opacity = node.opacity * (pattern.opacity ?? 1);
    node = { ...node, kind: 'image', image: { assetId: pattern.assetId, fit: pattern.fit } };
  } else if (fills?.some(fill => fill.type === 'image')) {
    ctx.degraded.push({
      feature: 'fill.image',
      strategy: 'drop',
      message: 'Image fill was not exported to PSD; vector/pixel preview uses solid fallback or transparency',
      nodeId: node.id
    });
    ctx.warnings.push(
      formatError(STAGE, 'PSD_EXPORT_IMAGE_FILL_DROPPED', `Image fill on node "${node.name}" was dropped`, {
        nodeId: node.id
      })
    );
  }
  if (node.masks && node.masks.length > 0) {
    ctx.degraded.push({
      feature: 'mask.layer',
      strategy: 'drop',
      message: 'Layer mask metadata was not exported to PSD in this pass',
      nodeId: node.id
    });
    ctx.warnings.push(
      formatError(STAGE, 'PSD_EXPORT_MASK_DROPPED', `Layer mask on "${node.name}" was not exported`, {
        nodeId: node.id
      })
    );
  }

  if (node.kind === 'opaque' && node.source?.format === 'psd' &&
      node.opaque.nativeClass === 'emptyPixelLayer' && !frame.width && !frame.height) {
    return base;
  }
  if (node.kind === 'opaque' || node.kind === 'canvas') {
    ctx.degraded.push({
      feature: node.kind,
      strategy: 'skip',
      message: `${node.kind} node skipped during PSD export`,
      nodeId: node.id
    });
    ctx.warnings.push(
      formatError(STAGE, 'PSD_EXPORT_NODE_SKIPPED', `${node.kind} node "${node.name}" skipped`, { nodeId: node.id })
    );
    return undefined;
  }
  if (node.kind === 'mask') {
    ctx.degraded.push({
      feature: 'mask',
      strategy: 'skip',
      message: 'Standalone mask node skipped during PSD export',
      nodeId: node.id
    });
    ctx.warnings.push(formatError(STAGE, 'PSD_EXPORT_MASK_SKIPPED', 'Mask node skipped', { nodeId: node.id }));
    return undefined;
  }
  if (node.kind === 'instance') {
    const master = findComponentNode(
      ctx.document,
      node.instance.symbolId,
      node.instance.componentId
    );
    if (master && (master.children?.length ?? 0) > 0) {
      const dx = node.frame.x - master.frame.x;
      const dy = node.frame.y - master.frame.y;
      const children: Layer[] = [];
      for (const child of master.children ?? []) {
        const shifted = {
          ...child,
          frame: { ...child.frame, x: child.frame.x + dx, y: child.frame.y + dy }
        } as UddNode;
        const converted = await convertNode(ctx, shifted, originX, originY, depth + 1);
        if (converted) children.push(converted);
      }
      ctx.degraded.push({
        feature: 'component.instance',
        strategy: 'expand-component',
        message: 'Component instance expanded from its master; instance scale/overrides are not applied',
        nodeId: node.id
      });
      return {
        ...base,
        name: node.name,
        ...(children.length > 0 ? { children } : {})
      };
    }
    ctx.degraded.push({
      feature: 'component.instance',
      strategy: 'skip',
      message: 'Unresolved component instance skipped during PSD export',
      nodeId: node.id
    });
    ctx.warnings.push(
      formatError(STAGE, 'PSD_EXPORT_INSTANCE_SKIPPED', 'Unresolved instance skipped', { nodeId: node.id })
    );
    return undefined;
  }

  if (node.kind === 'frame' || node.kind === 'group' || node.kind === 'component') {
    const children: Layer[] = [];
    const background = backgroundLayerFromFills(
      `${node.name} Background`,
      Math.round(frame.width),
      Math.round(frame.height),
      node.fills,
      false,
      1,
      frame.x,
      frame.y
    );
    if (background) children.push(background);
    for (const child of node.children ?? []) {
      const converted = await convertNode(ctx, child, originX, originY, depth + 1);
      if (converted) children.push(converted);
    }
    if (node.kind === 'component') {
      ctx.degraded.push({
        feature: 'component',
        strategy: 'group',
        message: 'UDD component exported as PSD group (native component semantics not available)',
        nodeId: node.id
      });
    }
    if (node.strokes?.length || node.effects?.length) {
      ctx.degraded.push({
        feature: 'container.style',
        strategy: 'drop',
        message: 'Container-level strokes/effects are not exported as PSD group styles in this pass',
        nodeId: node.id
      });
    }
    return {
      ...base,
      name: node.name,
      ...(children.length > 0 ? { children } : {})
    };
  }

  if (node.kind === 'text') {
    const runs = node.text.runs.length > 0 ? node.text.runs : [{ text: '' }];
    const text = runs.map((run) => run.text).join('');
    const docFonts = ctx.document.assets.fonts ?? [];
    const baseStyle = textStyleFromUdd(runs[0]?.style, docFonts);
    const paragraphStyle = paragraphStyleFromUdd(runs[0]?.style);
    const effects = effectsFromUdd(node, ctx);
    const style = runs[0]?.style;
    const fontSize = style?.fontSize ?? 16;
    const metrics = await textFontMetrics(style, ctx) ?? { ascent: 0.8, descent: 0.2, lineGap: 0 };
    const specifiedLineHeight = resolveLineHeightPx(style?.lineHeight, fontSize);
    const lineHeight = specifiedLineHeight && specifiedLineHeight > 0
      ? specifiedLineHeight
      : (metrics.ascent + metrics.descent + metrics.lineGap) * fontSize;
    const lineCount = text.split(/\r?\n/).length;
    const remainingHeight = Math.max(0, frame.height - lineHeight * lineCount);
    const verticalOffset = style?.verticalAlign === 'center' ? remainingHeight / 2 : style?.verticalAlign === 'bottom' ? remainingHeight : 0;
    const baseline = verticalOffset + (lineHeight - (metrics.ascent + metrics.descent) * fontSize) / 2 + metrics.ascent * fontSize;
    const anchorX = frame.x + (style?.textAlign === 'center' ? frame.width / 2 : style?.textAlign === 'right' ? frame.width : 0);
    const differing = runs.some((run, index) => index > 0 && JSON.stringify(run.style) !== JSON.stringify(runs[0]?.style));
    const styleRuns = differing
      ? runs.map((run) => ({ length: run.text.length, style: textStyleFromUdd(run.style, docFonts) }))
      : undefined;
    if (differing) {
      ctx.degraded.push({
        feature: 'text.styleRuns',
        strategy: 'styleRuns',
        message: 'Rich text runs are exported as PSD style runs (visual result requires Photoshop/PoC render verification)',
        nodeId: node.id
      });
    }
    let preview: Partial<Layer> | undefined;
    const rotation = node.transform?.rotation;
    if (node.text.preview?.signature === textPreviewSignature(runs, node.frame, rotation)) {
      const asset = ctx.document.assets.images.find((item) => item.id === node.text.preview!.assetId);
      if (asset?.width && asset.height && asset.width * asset.height <= MAX_PREVIEW_PIXELS) {
        const data = await getAssetPixels(ctx, asset, node.id);
        if (data) {
          const left = Math.round(node.text.preview.frame.x - originX);
          const top = Math.round(node.text.preview.frame.y - originY);
          preview = { left, top, right: left + asset.width, bottom: top + asset.height,
            imageData: { width: asset.width, height: asset.height, data } };
        }
      }
    }
    const regenerate = ctx.regenerateSketchText && !preview && !node.text.layout && !rotation &&
      !node.transform?.matrix && !/[\r\n]/.test(text) && text.trim().length > 0 && style?.textAlign !== 'justify';
    const anchor = regenerate && node.text.pointAnchor?.length === 2 &&
      node.text.pointAnchor.every(v => Number.isFinite(v) && Math.abs(v) <= 30000) ? node.text.pointAnchor : undefined;
    if (regenerate) {
      ctx.degraded.push({ feature: 'text.sketch-layout', strategy: 'point',
        message: anchor ? 'Recomposed a single line with its original point-text anchor.' :
          'Estimated a point-text baseline from Sketch geometry. Original baseline and shape may differ.',
        nodeId: node.id });
    } else if (!preview && !node.text.layout) {
      ctx.degraded.push({
        feature: 'text.raster-preview',
        strategy: 'omit',
        message: 'PSD text layer has no rendered bitmap preview; Photoshop may require a text update',
        nodeId: node.id
      });
    }
    const layer: Layer = {
      ...base,
      ...preview,
      ...(effects ? { effects } : {}),
      name: node.name,
      text: {
        text,
        transform: node.text.layout ? [1, 0, 0, 1, frame.x, frame.y] :
          anchor ? [1, 0, 0, 1, frame.x + anchor[0], frame.y + anchor[1]] :
          textTransform(frame, anchorX, baseline, rotation),
        style: baseStyle,
        ...(styleRuns ? { styleRuns } : {}),
        ...(paragraphStyle ? { paragraphStyle } : {})
      }
    };
    if (node.text.layout) ctx.textLayers ??= new Map();
    // Use the computed baseline above. Keep the imported UDD and its caches immutable.
    ctx.textLayers?.set(layer, regenerate ? { ...node, text: { ...node.text, layout: { type: 'point' } } } : node);
    return layer;
  }

  if (node.kind === 'image') {
    const asset = ctx.document.assets.images.find((item) => item.id === node.image.assetId);
    if (!asset) {
      ctx.errors.push(
        formatError(STAGE, 'PSD_EXPORT_ASSET_NOT_FOUND', `Image asset "${node.image.assetId}" does not exist`, {
          nodeId: node.id,
          assetId: node.image.assetId
        })
      );
      return undefined;
    }
    const pixels = await getAssetPixels(ctx, asset, node.id);
    const targetWidth = Math.max(1, Math.round(frame.width || asset.width || 1));
    const targetHeight = Math.max(1, Math.round(frame.height || asset.height || 1));
    if (pixels && asset.width && asset.height && targetWidth * targetHeight <= MAX_PREVIEW_PIXELS) {
      const resized =
        targetWidth === asset.width && targetHeight === asset.height
          ? pixels
          : resampleImage(pixels, asset.width, asset.height, targetWidth, targetHeight, node.image.fit);
      if (targetWidth !== asset.width || targetHeight !== asset.height) {
        ctx.degraded.push({
          feature: 'image.resample',
          strategy: 'nearest-neighbor',
          message: `Image resampled from ${asset.width}x${asset.height} to ${targetWidth}x${targetHeight} for PSD layer bounds`,
          nodeId: node.id
        });
      }
      const effects = effectsFromUdd(node, ctx);
      return {
        ...base,
        name: node.name,
        ...(effects ? { effects } : {}),
        imageData: { width: targetWidth, height: targetHeight, data: resized }
      };
    }
    const placeholder = transparentFill(targetWidth, targetHeight);
    if (!placeholder) {
      ctx.degraded.push({
        feature: 'image.size',
        strategy: 'skip',
        message: 'Image layer skipped because it exceeds the preview pixel limit',
        nodeId: node.id
      });
      return undefined;
    }
    return {
      ...base,
      name: node.name,
      imageData: placeholder
    };
  }

  if (node.kind === 'shape') {
    const fill = node.fills?.find(
      (item): item is Extract<UddFill, { type: 'solid' }> => item.type === 'solid' && item.enabled !== false
    );
    const gradient = node.fills?.find(
      (item): item is Extract<UddFill, { type: 'gradient' }> => item.type === 'gradient' && item.enabled !== false
    );
    const fillColor = fill?.color ?? gradient?.stops[0]?.color;
    const width = Math.round(frame.width);
    const height = Math.round(frame.height);
    if (node.shape.type === 'ellipse') {
      const preview = ellipseFill(width, height, fillColor);
      if (!preview) {
        ctx.degraded.push({
          feature: 'shape.ellipse',
          strategy: 'skip',
          message: 'Ellipse shape skipped because it exceeds the preview pixel limit',
          nodeId: node.id
        });
        return undefined;
      }
      const vectorFill = vectorFillFromUdd(node.fills);
      const vectorStroke = vectorStrokeFromUdd(node.strokes);
      const effects = effectsFromUdd(node, ctx);
      return {
        ...base,
        name: node.name,
        imageData: preview,
        ...vectorPaint(vectorFill, vectorStroke),
        ...(effects ? { effects } : {}),
        vectorMask: { paths: ellipseBezierPaths(frame), disable: false, invert: false }
      };
    }
    if (node.shape.type === 'path' && node.shape.path) {
      const paths = parseSvgPathToPsdPaths(node.shape.path, frame.x, frame.y);
      if (paths && paths.length > 0) {
        const preview =
          rasterizePath(
            node.shape.path,
            width,
            height,
            fillColor,
            node.strokes?.find((item) => item.enabled !== false && item.width > 0)?.color,
            node.strokes?.find((item) => item.enabled !== false && item.width > 0)?.width ?? 1
          ) ?? transparentFill(width, height);
        if (!preview) return undefined;
        if (preview.data.every((value) => value === 0)) {
          ctx.degraded.push({
            feature: 'vector.raster-preview',
            strategy: 'transparent',
            message: 'Vector shape preview raster is transparent; PSD consumers should render the vector mask/fill',
            nodeId: node.id
          });
        }
        const vectorFill = vectorFillFromUdd(node.fills);
        const vectorStroke = vectorStrokeFromUdd(node.strokes);
        const effects = effectsFromUdd(node, ctx);
        return {
          ...base,
          name: node.name,
          imageData: preview,
          ...vectorPaint(vectorFill, vectorStroke),
          ...(effects ? { effects } : {}),
          vectorMask: { paths, disable: false, invert: false }
        };
      }
      ctx.degraded.push({
        feature: 'shape.path',
        strategy: 'rectangle-fallback',
        message: 'Shape path could not be converted; exported as rectangle',
        nodeId: node.id
      });
    }
    const vectorStroke = vectorStrokeFromUdd(node.strokes);
    if (!fillColor && node.shape.type === 'rectangle' && vectorStroke?.lineAlignment === 'inside') {
      const border = rectangleBorder(frame, node, vectorStroke, MAX_PREVIEW_PIXELS);
      if (border) return { ...base, ...border, effects: effectsFromUdd(node, ctx) };
    }
    const preview = rgbaFill(width, height, fillColor);
    if (!preview) {
      ctx.degraded.push({
        feature: 'shape.size',
        strategy: 'skip',
        message: 'Shape skipped because it exceeds the preview pixel limit',
        nodeId: node.id
      });
      return undefined;
    }
    const vectorFill = vectorFillFromUdd(node.fills);
    const effects = effectsFromUdd(node, ctx);
    return {
      ...base,
      name: node.name,
      imageData: preview,
      ...vectorPaint(vectorFill, vectorStroke),
      ...(effects ? { effects } : {}),
      // vectorFill 必须配 vectorMask，否则 Photoshop 会把填充铺满整个画布。
      ...(vectorFill || vectorStroke
        ? { vectorMask: { paths: rectBezierPaths(frame), disable: false, invert: false } }
        : {})
    };
  }

  if (node.kind === 'vector') {
    const width = Math.round(frame.width);
    const height = Math.round(frame.height);
    const paths: BezierPath[] = [];
    for (const path of node.vector.paths) {
      const parsed = parseSvgPathToPsdPaths(path.d, frame.x, frame.y);
      if (parsed) paths.push(...parsed);
    }
    if (paths.length === 0) {
      ctx.degraded.push({
        feature: 'vector.path',
        strategy: 'rectangle-fallback',
        message: 'Vector paths could not be converted; exported as rectangle',
        nodeId: node.id
      });
      const fill = node.fills?.find(
        (item): item is Extract<UddFill, { type: 'solid' }> => item.type === 'solid' && item.enabled !== false
      );
      const fallback = rgbaFill(width, height, fill?.color);
      if (!fallback) return undefined;
      return { ...base, name: node.name, imageData: fallback };
    }
    const solidFill = node.fills?.find(
      (item): item is Extract<UddFill, { type: 'solid' }> => item.type === 'solid' && item.enabled !== false
    );
    const gradientFill = node.fills?.find(
      (item): item is Extract<UddFill, { type: 'gradient' }> => item.type === 'gradient' && item.enabled !== false
    );
    const fillColor = solidFill?.color ?? gradientFill?.stops[0]?.color;
    const stroke = node.strokes?.find((item) => item.enabled !== false && item.width > 0);
    const combinedPath = node.vector.paths.map((path) => path.d).join(' ');
    const preview =
      rasterizePath(combinedPath, width, height, fillColor, stroke?.color, stroke?.width ?? 1) ??
      transparentFill(width, height);
    if (!preview) {
      ctx.degraded.push({
        feature: 'vector.size',
        strategy: 'skip',
        message: 'Vector node skipped because it exceeds the preview pixel limit',
        nodeId: node.id
      });
      return undefined;
    }
    if (preview.data.every((value) => value === 0)) {
      ctx.degraded.push({
        feature: 'vector.raster-preview',
        strategy: 'transparent',
        message: 'Vector preview raster is transparent; PSD consumers should render the vector mask/fill',
        nodeId: node.id
      });
    }
    const vectorFill = vectorFillFromUdd(node.fills);
    const vectorStroke = vectorStrokeFromUdd(node.strokes);
    const effects = effectsFromUdd(node, ctx);
    return {
      ...base,
      name: node.name,
      imageData: preview,
      ...vectorPaint(vectorFill, vectorStroke),
      ...(effects ? { effects } : {}),
      vectorMask: { paths, disable: false, invert: false }
    };
  }

  return undefined;
}

/**
 * Byte-identical passthrough for unchanged imported PSD/PSB files.
 * Explicit text-layout options keep the existing rebuild workflows intact.
 */
async function tryPreserveOriginal(
  document: UddDocument,
  options: PsdExportOptions,
  psb: boolean
): Promise<Uint8Array | undefined> {
  if (options.preserveOriginal === false || options.highDepthEdits?.size) return undefined;
  if (
    options.generateTextLayout !== undefined ||
    options.preserveNativeTextLayout !== undefined ||
    options.pageId ||
    options.frameId ||
    options.compositePng
  ) {
    return undefined;
  }
  const origin = readPsdNativeOrigin(document);
  if (!origin) return undefined;
  if (
    document.source.format !== 'psd' ||
    document.source.sha256 !== origin.sourceSha256 ||
    document.source.byteLength !== origin.byteLength ||
    origin.psb !== psb
  ) {
    return undefined;
  }
  if (psdDocumentDigest(document) !== origin.documentDigest) return undefined;
  const stored = await options.assets?.get(document.source.originalRef);
  if (
    !stored ||
    stored.bytes.byteLength !== origin.byteLength ||
    sha256OfBytes(stored.bytes) !== origin.sourceSha256
  ) {
    return undefined;
  }
  const bytes = stored.bytes;
  if (bytes[0] !== 0x38 || bytes[1] !== 0x42 || bytes[2] !== 0x50 || bytes[3] !== 0x53) return undefined;
  const version = (bytes[4]! << 8) | bytes[5]!;
  if ((version === 2) !== origin.psb) return undefined;
  return bytes.slice();
}

export async function exportPsd(
  document: UddDocument,
  options: PsdExportOptions = {}
): Promise<Result<ExportResult>> {
  const validation = validateUddDocument(document);
  if (!validation.ok) return failResult<ExportResult>(validation.errors, validation.warnings);
  const fileName = options.fileName ?? 'design.psd';
  const psb = fileName.toLowerCase().endsWith('.psb');
  const preserved = await tryPreserveOriginal(document, options, psb);
  if (preserved) {
    return okResult<ExportResult>(
      {
        bytes: preserved,
        fileName,
        mime: MIME,
        warnings: [...validation.warnings],
        degraded: [],
        preservedOriginal: true
      },
      validation.warnings
    );
  }
  const errors: CgErrorShape[] = [];
  const warnings: Diagnostic[] = [...validation.warnings];
  const degraded: UddDegradationRecord[] = [];

  const page = options.pageId
    ? document.pages.find((candidate) => candidate.id === options.pageId)
    : document.pages[0];
  if (!page) {
    return failResult<ExportResult>([
      formatError(STAGE, 'PSD_EXPORT_PAGE_NOT_FOUND', `Page "${options.pageId ?? '(first)'}" does not exist`)
    ]);
  }
  let artboard: UddNode | undefined;
  if (options.frameId) {
    const find = (nodes: UddNode[]): UddNode | undefined => {
      for (const node of nodes) {
        if (node.id === options.frameId) return node;
        const nested = node.children ? find(node.children) : undefined;
        if (nested) return nested;
      }
      return undefined;
    };
    artboard = find(page.children);
    if (!artboard || artboard.kind !== 'frame') {
      return failResult<ExportResult>([
        formatError(STAGE, 'PSD_EXPORT_FRAME_NOT_FOUND', `Frame "${options.frameId}" does not exist`)
      ]);
    }
  } else {
    artboard = page.children.find((node) => node.kind === 'frame');
  }

  let originX = 0;
  let originY = 0;
  let width = 0;
  let height = 0;
  let contentNodes: UddNode[];
  if (artboard) {
    originX = artboard.frame.x;
    originY = artboard.frame.y;
    width = Math.round(artboard.frame.width);
    height = Math.round(artboard.frame.height);
    contentNodes = artboard.children ?? [];
  } else {
    contentNodes = page.children;
    if (page.frame) {
      width = Math.round(page.frame.width);
      height = Math.round(page.frame.height);
      originX = page.frame.x;
      originY = page.frame.y;
    } else if (contentNodes.length > 0) {
      const minX = Math.min(...contentNodes.map((node) => node.frame.x));
      const minY = Math.min(...contentNodes.map((node) => node.frame.y));
      const maxX = Math.max(...contentNodes.map((node) => node.frame.x + node.frame.width));
      const maxY = Math.max(...contentNodes.map((node) => node.frame.y + node.frame.height));
      originX = minX;
      originY = minY;
      width = Math.max(1, Math.round(maxX - minX));
      height = Math.max(1, Math.round(maxY - minY));
    }
  }
  if (width <= 0 || height <= 0) {
    return failResult<ExportResult>([
      formatError(STAGE, 'PSD_EXPORT_EMPTY_CANVAS', 'Selected page/artboard has no positive canvas size')
    ]);
  }

  // Imported PSD/PSB documents default to preserving their native Txt2 on rebuild,
  // unless the caller explicitly selects generation or legacy export. This keeps
  // unchanged text layers lossless even when other parts of the document changed.
  const preferNativeByDefault =
    options.preserveNativeTextLayout === undefined &&
    options.generateTextLayout === undefined &&
    ((document.source.format === 'psd' && Boolean(document.source.originalRef)) ||
      (document.source.format === 'sketch' && Boolean(document.extensions?.psdTextCache)));
  const generateTextLayout =
    options.generateTextLayout ?? !(options.preserveNativeTextLayout || preferNativeByDefault);
  const useNativeLayout = !generateTextLayout && (options.preserveNativeTextLayout === true || preferNativeByDefault);
  const ctx: ExportCtx = {
    regenerateSketchText: document.source.format === 'sketch' && options.generateTextLayout === true,
    textLayers: generateTextLayout || useNativeLayout ? new Map() : undefined,
    layerOriginRefs: new Map(),
    document,
    store: options.assets,
    errors,
    warnings,
    degraded,
    imageCache: new Map(),
    fontMetrics: new Map()
  };

  const layers: Layer[] = [];
  if (artboard) {
    const background = backgroundLayerFromFills(
      `${artboard.name} Background`,
      width,
      height,
      artboard.fills,
      artboard.visible === false
    );
    if (background) {
      layers.push(background);
    } else if (artboard.fills?.length) {
      const hasUnsupportedFill = artboard.fills.some(
        (fill) => fill.enabled !== false && fill.type !== 'solid' && fill.type !== 'gradient'
      );
      if (hasUnsupportedFill) {
        degraded.push({
          feature: 'canvas.background',
          strategy: 'drop',
          message: 'Artboard image fill background is not exported to PSD',
          nodeId: artboard.id
        });
        warnings.push(
          formatError(STAGE, 'PSD_EXPORT_BACKGROUND_DROPPED', 'Artboard image fill background was not exported', {
            nodeId: artboard.id
          })
        );
      }
    }
    if (artboard.strokes?.length || artboard.effects?.length) {
      degraded.push({
        feature: 'artboard.style',
        strategy: 'drop',
        message: 'Artboard-level stroke/effects are not exported as PSD artboard effects in this pass',
        nodeId: artboard.id
      });
    }
  }

  for (const node of contentNodes) {
    const converted = await convertNode(ctx, node, originX, originY);
    if (converted) layers.push(converted);
  }
  if (layers.length === 0) {
    return failResult<ExportResult>([
      formatError(STAGE, 'PSD_EXPORT_EMPTY', 'No exportable layers remain for PSD output')
    ]);
  }
  if (errors.length > 0) return failResult<ExportResult>(errors, warnings);

  const origin = document.source.format === 'psd' ? readPsdNativeOrigin(document) : undefined;
  const canUseOriginMeta = Boolean(
    origin &&
      options.preserveColorMode !== false &&
      !options.pageId &&
      !options.frameId &&
      origin.header.width === width &&
      origin.header.height === height
  );
  const originalMeta = canUseOriginMeta && origin && options.assets
    ? await options.assets.get(document.source.originalRef).then((asset) =>
        asset && sha256OfBytes(asset.bytes) === origin.sourceSha256
          ? readOriginalRebuildMeta(asset.bytes)
          : undefined
      )
    : undefined;
  const keepModeBits = Boolean(originalMeta && supportsLayeredModeBits(originalMeta.colorMode, originalMeta.bitsPerChannel));
  const isDefaultRgb8 = originalMeta && originalMeta.colorMode === 3 && originalMeta.bitsPerChannel === 8;

  // A full rebuild (including a new Txt2 document) also needs stable lyid
  // blocks so its next import can bind the native text layers unambiguously.
  const usedIds = new Set<number>();
  const unassigned: Layer[] = [];
  function reserveIds(items: Layer[]) {
    for (const layer of items) {
      if (layer.id && !usedIds.has(layer.id)) usedIds.add(layer.id);
      else unassigned.push(layer);
      if (layer.children) reserveIds(layer.children);
    }
  }
  reserveIds(layers);
  let nextId = 1;
  for (const layer of unassigned) {
    while (usedIds.has(nextId)) nextId++;
    layer.id = nextId++;
  }
  let nativeChannels: Set<string> | undefined;
  if (keepModeBits && origin && (!isDefaultRgb8 || psb || origin.psb) && options.assets) {
    const blob = await options.assets.get(document.source.originalRef);
    if (blob && sha256OfBytes(blob.bytes) === origin.sourceSha256) {
      try {
        nativeChannels = restoreLayerChannels(blob.bytes, document, origin, ctx.layerOriginRefs, psb);
      } catch (error) {
        degraded.push({ feature: 'pixel.native-channels', strategy: 'rebuild', message: String(error) });
      }
    }
  }
  const psd: Psd = {
    width,
    height,
    channels: 4,
    bitsPerChannel: keepModeBits ? originalMeta!.bitsPerChannel : 8,
    colorMode: keepModeBits ? originalMeta!.colorMode : 3,
    // Photoshop displays the last written layer on top. UDD already uses paint order.
    children: layers
  };
  const highDepth = psd.colorMode === 3 && (psd.bitsPerChannel === 16 || psd.bitsPerChannel === 32);
  if (options.highDepthEdits?.size) {
    try {
      if (!highDepth || options.compositePng) throw Error('Pixel edits require native 16/32-bit RGB without a composite override');
      editHighDepthLayers(layers, options.highDepthEdits);
    } catch (error) {
      return failResult<ExportResult>([formatError(STAGE, 'PSD_HIGH_DEPTH_EDIT', String(error))], warnings);
    }
  }
  if (originalMeta?.imageResources) {
    psd.imageResources = { ...originalMeta.imageResources };
  }
  if (originalMeta && !keepModeBits) {
    degraded.push({
      feature: `colorMode.${originalMeta.colorMode}.${originalMeta.bitsPerChannel}`,
      strategy: 'rgb8-rebuild',
      message: `Original color mode ${originalMeta.colorMode} / ${originalMeta.bitsPerChannel}-bit cannot be written with layered PSD export; rebuilt as 8-bit RGB`
    });
  } else if (keepModeBits && !isDefaultRgb8) {
    if ((originalMeta!.bitsPerChannel ?? 8) !== 8 && (!highDepth || options.compositePng ||
        [...ctx.layerOriginRefs.keys()].some(layer => layer.imageData?.data.BYTES_PER_ELEMENT === 1 && !layer.rawData))) {
      degraded.push({
        feature: 'pixel.bit-depth',
        strategy: 'rgba8-source-rebuild',
        message: `Preserved native channels on ${nativeChannels?.size ?? 0} layers. New or replaced RGBA8 images and explicit PNG previews are promoted to ${originalMeta!.bitsPerChannel} bits.`
      });
    }
    if (originalMeta!.colorMode === 4) {
      degraded.push({
        feature: 'colorMode.cmyk',
        strategy: 'rgba-to-cmyk',
        message: `Preserved native channels on ${nativeChannels?.size ?? 0} layers. Newly rendered CMYK pixels use RGBA conversion without ICC proofing.`
      });
    }
  }

  if (options.compositePng) {
    const composite = decodePngRgba(options.compositePng);
    if (composite?.width === width && composite.height === height) {
      psd.imageData = { width, height, data: composite.data };
    } else {
      warnings.push(formatError(STAGE, 'PSD_EXPORT_COMPOSITE_INVALID', 'Composite PNG is invalid or does not match the selected canvas'));
    }
  }
  if (!psd.imageData) {
    // Compose a real merged preview from the rebuilt layers instead of writing a blank canvas.
    try {
      const data = highDepth ? composeHighDepth(layers, width, height, psd.bitsPerChannel!)
        : composeLayersRgba(layers, width, height);
      psd.imageData = { width, height, data };
    } catch (error) {
      return failResult<ExportResult>([formatError(STAGE, 'PSD_COMPOSITE_FAILED', String(error))], warnings);
    }
  }

  let bytes: Uint8Array | undefined;
  const explicitLayout = [...ctx.textLayers?.values() ?? []].some(node => node.text.layout);
  if (ctx.textLayers?.size) {
    try {
      if (explicitLayout && [...ctx.textLayers.values()].some(n => n.text.layout && n.transform?.rotation))
        throw Error('Rotated explicit text layout is unsupported');
      if (explicitLayout && (!generateTextLayout || psd.bitsPerChannel !== 8 || psd.colorMode !== 3 || options.compositePng))
        throw Error('Explicit text composition requires generation on an RGB8 canvas without a composite override');
      if (generateTextLayout) {
        if (options.preserveNativeTextLayout) throw new Error('Select either generation or preservation');
        const { writeGeneratedLayout } = await import('./generate-text-layout.js');
        const generated = await writeGeneratedLayout(psd, psb, document, ctx.store, ctx.textLayers, {
          ...(options.resolveFontBytes ? { resolveFontBytes: options.resolveFontBytes } : {}),
          ...(options.preferResolvedFontBytes ? { preferResolvedFontBytes: true } : {}),
          ...(options.onFontUsed ? { onFontUsed: options.onFontUsed } : {})
        });
        bytes = generated.bytes;
        for (const { name, weight, index } of generated.variableFonts) {
          degraded.push({
            feature: 'text.variable-font', strategy: 'experimental-weight-axis',
            path: 'Txt2/FontSet/' + index,
            message: name + ' wght=' + weight + ' encoded in Txt2. TySh alone cannot preserve the axis. Verify weight after editing in Photoshop.'
          });
        }
      } else {
        if (!useNativeLayout) throw new Error('Document Txt2 was disabled');
        if (originX || originY) throw new Error('Canvas origin changed');
        try {
          const writeLayout = document.source.format === 'sketch' ? writeWithSketchLayout : writeWithNativeLayout;
          bytes = await writeLayout(psd, psb, document, ctx.store, ctx.textLayers);
        } catch (nativeError) {
          if (!preferNativeByDefault || options.preserveNativeTextLayout === true) throw nativeError;
          // Native Txt2 cannot be reused as a whole (e.g. one text layer edited or order changed).
          // Regenerate a complete, self-consistent Txt2 from font assets so other text layers stay intact.
          try {
            const { writeGeneratedLayout } = await import('./generate-text-layout.js');
            const generated = await writeGeneratedLayout(psd, psb, document, ctx.store, ctx.textLayers, {
              ...(options.resolveFontBytes ? { resolveFontBytes: options.resolveFontBytes } : {}),
              ...(options.preferResolvedFontBytes ? { preferResolvedFontBytes: true } : {}),
              ...(options.onFontUsed ? { onFontUsed: options.onFontUsed } : {})
            });
            bytes = generated.bytes;
            degraded.push({
              feature: 'text.native-layout',
              strategy: 'regenerate-txt2',
              message: 'Rebuilt Txt2 from font assets because native Txt2 could not be reused: ' +
                (nativeError instanceof Error ? nativeError.message : String(nativeError))
            });
            for (const { name, weight, index } of generated.variableFonts) {
              degraded.push({
                feature: 'text.variable-font', strategy: 'experimental-weight-axis',
                path: 'Txt2/FontSet/' + index,
                message: name + ' wght=' + weight + ' encoded in Txt2.'
              });
            }
          } catch (regenError) {
            throw new Error(
              `${nativeError instanceof Error ? nativeError.message : String(nativeError)}; regeneration failed: ${
                regenError instanceof Error ? regenError.message : String(regenError)
              }`
            );
          }
        }
      }
    } catch (error) {
      if (explicitLayout) return failResult<ExportResult>([formatError(STAGE, 'PSD_TEXT_COMPOSITION', String(error))], warnings);
      degraded.push({
        feature: generateTextLayout ? 'text.generated-layout' : 'text.native-layout',
        strategy: 'omit',
        message: 'Skipped document Txt2: ' + (error instanceof Error ? error.message : String(error))
      });
    }
  }
  try {
    bytes ??= writePsdUint8Array(psd, { generateThumbnail: false, psb });
  } catch (error) {
    return failResult<ExportResult>([
      formatError(STAGE, 'PSD_EXPORT_WRITE_FAILED', `PSD writing failed: ${(error as Error).message}`)
    ], warnings);
  }

  let nativeDelta: { preservedLayers: number; rewrittenLayers: number } | undefined;
  let preservedMaskNodeIds: Set<string> | undefined = nativeChannels;
  let preservedFormat: { bitsPerChannel: number; colorMode: number } | undefined;
  if (
    !psb &&
    origin &&
    options.preserveOriginal !== false &&
    !options.compositePng &&
    !options.pageId &&
    !options.frameId &&
    psd.bitsPerChannel === 8 &&
    psd.colorMode === 3
  ) {
    const rebuiltOriginRefs = new Map<string, string | undefined>();
    const collectOrigin = (layerList: Layer[], prefix: string): void => {
      layerList.forEach((layer, index) => {
        const ref = `${prefix}/${index}`;
        rebuiltOriginRefs.set(ref, ctx.layerOriginRefs.get(layer));
        if (layer.children) collectOrigin(layer.children, `${ref}/children`);
      });
    };
    collectOrigin(layers, 'layers');
    try {
      const patched = await tryPatchNativeDelta({
        document,
        origin,
        store: options.assets,
        rebuiltBytes: bytes,
        rebuiltOriginRefs
      });
      if (patched) {
        bytes = patched.bytes;
        preservedMaskNodeIds = patched.preservedMaskNodeIds;
        nativeDelta = {
          preservedLayers: patched.preservedLayers,
          rewrittenLayers: patched.rewrittenLayers
        };
        preservedFormat = { bitsPerChannel: 8, colorMode: 3 };
      }
    } catch {
      // Delta patching is opportunistic; fall back to the complete rebuild on any mismatch.
    }
  }

  if (!nativeDelta && keepModeBits && originalMeta) {
    if (originalMeta.colorModeDataLength > 0) {
      bytes = replaceColorModeDataSection(bytes, originalMeta.colorModeDataSection);
    }
    preservedFormat = { bitsPerChannel: originalMeta.bitsPerChannel, colorMode: originalMeta.colorMode };
  }

  // The provisional rebuild drops masks, but a successful patch restores the
  // original channels and records for the individual layers it preserved.
  const finalWarnings = warnings.filter(w =>
    !(w.code === 'PSD_EXPORT_MASK_DROPPED' && w.nodeId && preservedMaskNodeIds?.has(w.nodeId)));
  const finalDegraded = degraded.filter(d =>
    !(d.feature === 'mask.layer' && d.nodeId && preservedMaskNodeIds?.has(d.nodeId)));
  return okResult<ExportResult>(
    {
      bytes,
      fileName,
      mime: psb ? 'image/vnd.adobe.photoshop' : MIME,
      warnings: finalWarnings,
      degraded: finalDegraded,
      ...(nativeDelta ? { nativeDelta } : {}),
      ...(preservedFormat ? { preservedFormat } : {})
    },
    finalWarnings
  );
}

export const psdExporter = {
  id: PSD_EXPORTER_ID,
  version: PSD_EXPORTER_VERSION,
  format: 'psd',
  capability: {
    format: 'psd',
    read: 'partial' as const,
    write: 'partial' as const,
    fidelity: 'B' as const,
    notes: [
      'Rebuilds PSD/PSB layers from UDD using ag-psd writePsdUint8Array.',
      'Text layers, pixel images, groups, vector masks/fills, shadows and opacity are mapped; ellipse/vector preview semantics and advanced effects are reported as degraded.',
      'Editable text requires installed fonts. Tracking is rounded to integer thousandths of an em for Photoshop.'
    ]
  },
  export: exportPsd
} as const;
