/**
 * UDD -> Sketch `.sketch` exporter.
 *
 * Rebuilds a Sketch ZIP container (document.json / meta.json / pages/*.json / images/*)
 * from UDD nodes. The output is deterministic for identical UDD + asset store input and
 * records degradation for features Sketch cannot represent directly.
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
  textPreviewSignature,
  validateUddDocument,
  type AssetStore,
  type UddDegradationRecord,
  type UddDocument,
  type UddFill,
  type UddFrame,
  type UddImageAsset,
  type UddNode,
  type UddStroke,
  type UddTextStyle
} from '@canvas-gui/document';
import {
  formatError,
  parseColor,
  normalizeSvgPath,
  pixelEffects,
  writeFormatZip,
  type Diagnostic,
  type ExportOptions,
  type ExportResult
} from '@canvas-gui/formats-shared';

import { EFFECTS_KEY, PREVIEW_KEY, sketchJsonKey, sketchPreviewKey } from './text-preview.js';

export const SKETCH_EXPORTER_ID = '@canvas-gui/formats-sketch';
export const SKETCH_EXPORTER_VERSION = '0.1.0';
const STAGE = 'format.sketch.export';
const MIME = 'application/vnd.sketch';

interface ExportCtx {
  document: UddDocument;
  store: AssetStore | undefined;
  files: Map<string, Uint8Array>;
  encoder: TextEncoder;
  errors: CgErrorShape[];
  warnings: CgErrorShape[];
  degraded: UddDegradationRecord[];
  imageRefs: Map<string, string>;
}

function sketchUuid(seed: string): string {
  const raw = seed.trim();
  if (/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(raw)) {
    return raw.toUpperCase();
  }
  const hex = sha256OfText(`canvas-gui:sketch:${seed}`).slice(0, 32).toUpperCase();
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function frameJson(frame: UddFrame): Record<string, unknown> {
  return {
    _class: 'rect',
    constrainProportions: false,
    x: frame.x,
    y: frame.y,
    width: frame.width,
    height: frame.height
  };
}

function localFrame(frame: UddFrame, parentX: number, parentY: number): UddFrame {
  return {
    x: frame.x - parentX,
    y: frame.y - parentY,
    width: frame.width,
    height: frame.height
  };
}

function colorJson(value: string | undefined): Record<string, unknown> | undefined {
  const color = parseColor(value);
  if (!color) return undefined;
  return {
    _class: 'color',
    red: color.r / 255,
    green: color.g / 255,
    blue: color.b / 255,
    alpha: color.a
  };
}

function colorJsonOrFallback(
  value: string | undefined,
  ctx: ExportCtx,
  feature: string,
  nodeId: string
): Record<string, unknown> {
  const parsed = parseColor(value);
  if (parsed) {
    return {
      _class: 'color',
      red: parsed.r / 255,
      green: parsed.g / 255,
      blue: parsed.b / 255,
      alpha: parsed.a
    };
  }
  ctx.degraded.push({
    feature,
    strategy: 'black-fallback',
    message: `Unsupported color value "${String(value)}" fell back to #000000`,
    nodeId
  });
  return { _class: 'color', red: 0, green: 0, blue: 0, alpha: 1 };
}

/**
 * Sketch 填充对象的完整字段集。
 *
 * 真实 Sketch 文件里**每种** fillType 的字段都齐全（color / gradient / noiseIndex /
 * noiseIntensity / patternFillType / patternTileScale），与实际使用的填充类型无关。
 * 只写用得上的字段时，Figma 的 .sketch 导入器可能无法识别填充——表现为图层存在但
 * 图片/颜色不渲染。缺省值取自真实文件（macOS UI Kit）中 6 个图片填充的共同取值。
 */
function fillDefaults(): Record<string, unknown> {
  return {
    _class: 'fill',
    isEnabled: true,
    fillType: 0,
    color: { _class: 'color', alpha: 1, blue: 0.847, green: 0.847, red: 0.847 },
    gradient: {
      _class: 'gradient',
      elipseLength: 0,
      from: '{0.5, 0}',
      gradientType: 0,
      to: '{0.5, 1}',
      stops: [
        { _class: 'gradientStop', position: 0, color: { _class: 'color', alpha: 1, blue: 1, green: 1, red: 1 } },
        { _class: 'gradientStop', position: 1, color: { _class: 'color', alpha: 1, blue: 0, green: 0, red: 0 } }
      ]
    },
    noiseIndex: 0,
    noiseIntensity: 0,
    patternFillType: 1,
    patternTileScale: 1,
    contextSettings: { _class: 'graphicsContextSettings', blendMode: 0, opacity: 1 }
  };
}

async function mapFills(
  fills: UddFill[] | undefined,
  node: UddNode,
  ctx: ExportCtx
): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (const fill of fills ?? []) {
    if (fill.enabled === false) continue;
    if (fill.type === 'solid') {
      out.push({
        ...fillDefaults(),
        fillType: 0,
        color: colorJsonOrFallback(fill.color, ctx, 'fill.color', node.id),
        contextSettings: {
          _class: 'graphicsContextSettings',
          blendMode: 0,
          opacity: fill.opacity ?? 1
        }
      });
    } else if (fill.type === 'gradient') {
      const stops = fill.stops
        .slice()
        .sort((a, b) => a.position - b.position)
        .map((stop) => {
          const color = colorJsonOrFallback(stop.color, ctx, 'fill.gradient.color', node.id);
          return { _class: 'gradientStop', position: stop.position,
            color: { ...color, alpha: Number(color.alpha ?? 1) * (stop.opacity ?? 1) } };
        });
      const from = fill.from ?? { x: 0, y: 0 };
      const to = fill.to ?? { x: 1, y: 1 };
      out.push({
        ...fillDefaults(),
        fillType: 1,
        gradient: {
          _class: 'gradient',
          elipseLength: 0,
          gradientType: fill.gradientType === 'radial' ? 1 : fill.gradientType === 'angular' ? 2 : 0,
          from: `{${from.x}, ${from.y}}`,
          to: `{${to.x}, ${to.y}}`,
          stops
        },
        contextSettings: {
          _class: 'graphicsContextSettings',
          blendMode: 0,
          opacity: fill.opacity ?? 1
        }
      });
    } else if (fill.type === 'image') {
      const ref = await resolveImageRef(ctx, node, fill.assetId);
      if (!ref) continue;
      const patternFillType =
        fill.fit === 'tile' ? 0 : fill.fit === 'fill' ? 2 : fill.fit === 'contain' ? 3 : 1;
      out.push({
        ...fillDefaults(),
        fillType: 4,
        image: {
          _class: 'MSJSONFileReference',
          _ref_class: 'MSImageData',
          _ref: ref
        },
        patternFillType,
        patternTileScale: 1,
        contextSettings: {
          _class: 'graphicsContextSettings',
          blendMode: 0,
          opacity: fill.opacity ?? 1
        }
      });
    }
  }
  return out;
}

function mapBorders(strokes: UddStroke[] | undefined, ctx: ExportCtx, nodeId: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const stroke of strokes ?? []) {
    if (stroke.enabled === false) continue;
    const position = stroke.position === 'inside' ? 1 : stroke.position === 'outside' ? 2 : 0;
    out.push({
      _class: 'border',
      isEnabled: true,
      fillType: 0,
      position,
      thickness: stroke.width,
      color: colorJsonOrFallback(stroke.color, ctx, 'stroke.color', nodeId),
      contextSettings: {
        _class: 'graphicsContextSettings',
        blendMode: 0,
        opacity: stroke.opacity ?? 1
      }
    });
  }
  return out;
}

const SKETCH_BLEND_MODE_CODES: Record<string, number> = {
  normal: 0,
  darken: 1,
  multiply: 2,
  'color burn': 3,
  lighten: 4,
  screen: 5,
  'color dodge': 6,
  overlay: 7,
  'soft light': 8,
  'hard light': 9,
  difference: 10,
  exclusion: 11,
  hue: 12,
  saturation: 13,
  color: 14,
  luminosity: 15
};

function sketchBlendModeCode(node: UddNode, ctx: ExportCtx): number {
  if (!node.blendMode || node.blendMode === 'normal') return 0;
  const code = SKETCH_BLEND_MODE_CODES[node.blendMode];
  if (code !== undefined) return code;
  ctx.degraded.push({
    feature: `blendMode:${node.blendMode}`,
    strategy: 'normal-fallback',
    message: `Blend mode "${node.blendMode}" is not supported by Sketch export; using normal`,
    nodeId: node.id
  });
  return 0;
}

function nativePaint(node: UddNode) {
  if (node.kind !== 'image' && !(node.kind === 'shape' && node.shape.type === 'rectangle')) return;
  const raw: Record<string, unknown> = {};
  for (const effect of node.effects ?? []) {
    if (effect.type !== 'unknown' || effect.enabled === false) continue;
    if (effect.name === 'psd-solidFill') raw.solidFill = effect.raw;
    if (effect.name === 'psd-stroke') raw.stroke = effect.raw;
  }
  return pixelEffects(raw);
}

function attachPaint(layer: Record<string, unknown>, node: UddNode) {
  const paint = nativePaint(node);
  if (paint) layer.userInfo = { [EFFECTS_KEY]: { paint, key: sketchPreviewKey(layer, paint) } };
  return layer;
}

async function buildStyle(node: UddNode, ctx: ExportCtx): Promise<Record<string, unknown>> {
  const paint = nativePaint(node);
  const fills = await mapFills(node.fills, node, ctx);
  const borders = mapBorders(node.strokes, ctx, node.id);
  const shadows: Record<string, unknown>[] = [];
  const innerShadows: Record<string, unknown>[] = [];
  let blur: Record<string, unknown> | undefined;
  for (const effect of node.effects ?? []) {
    if (effect.enabled === false) continue;
    if (effect.type === 'shadow' || effect.type === 'inner-shadow') {
      const color = colorJson(effect.color) ?? { _class: 'color', red: 0, green: 0, blue: 0, alpha: 1 };
      const target = effect.type === 'inner-shadow' ? innerShadows : shadows;
      target.push({
        _class: 'shadow',
        isEnabled: true,
        blurRadius: effect.blur,
        offsetX: effect.x,
        offsetY: effect.y,
        spread: effect.spread ?? 0,
        color,
        contextSettings: {
          _class: 'graphicsContextSettings',
          blendMode: 0,
          opacity: effect.opacity ?? 1
        }
      });
    } else if (effect.type === 'blur' || effect.type === 'background-blur') {
      blur = {
        _class: 'blur',
        isEnabled: true,
        center: '{0.5, 0.5}',
        motionAngle: 0,
        radius: effect.radius,
        saturation: 1,
        type: effect.type === 'background-blur' ? 3 : 0
      };
    } else {
      const unknownName = effect.type === 'unknown' ? effect.name : effect.type;
      const keep = (unknownName === 'psd-stroke' && paint?.stroke) ||
        (unknownName === 'psd-solidFill' && paint?.solidFill);
      ctx.degraded.push({
        feature: `effect:${unknownName}`,
        strategy: keep ? 'metadata-only' : 'drop',
        message: keep ? `Effect "${unknownName}" retained for PSD round-trip, not rendered in Sketch`
          : `Unknown effect "${unknownName}" was not exported to Sketch`,
        nodeId: node.id
      });
    }
  }
  return {
    _class: 'style',
    do_objectID: sketchUuid(`style:${node.id}`),
    endMarkerType: 0,
    miterLimit: 10,
    startMarkerType: 0,
    windingRule: 1,
    blur: blur ?? {
      _class: 'blur',
      isEnabled: false,
      center: '{0.5, 0.5}',
      motionAngle: 0,
      radius: 10,
      saturation: 1,
      type: 0
    },
    borderOptions: {
      _class: 'borderOptions',
      isEnabled: true,
      dashPattern: node.strokes?.find((stroke) => stroke.enabled !== false && stroke.dash?.length)?.dash ?? [],
      lineCapStyle: 0,
      lineJoinStyle: 0
    },
    borders,
    colorControls: {
      _class: 'colorControls',
      isEnabled: false,
      brightness: 0,
      contrast: 1,
      hue: 0,
      saturation: 1
    },
    contextSettings: {
      _class: 'graphicsContextSettings',
      blendMode: sketchBlendModeCode(node, ctx),
      opacity: node.opacity
    },
    fills,
    innerShadows,
    shadows
  };
}

function exportOptionsJson(): Record<string, unknown> {
  return {
    _class: 'exportOptions',
    includedLayerIds: [],
    layerOptions: 0,
    shouldTrim: false,
    exportFormats: []
  };
}

async function baseLayer(
  node: UddNode,
  frame: UddFrame,
  ctx: ExportCtx,
  extra: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  return {
    do_objectID: sketchUuid(`node:${node.id}`),
    booleanOperation: -1,
    isFixedToViewport: false,
    isFlippedHorizontal: false,
    isFlippedVertical: false,
    isLocked: node.locked,
    isTemplate: false,
    isVisible: node.visible,
    layerListExpandedType: 0,
    name: node.name,
    nameIsFixed: false,
    resizingConstraint: 63,
    resizingType: 0,
    rotation: node.transform?.rotation ?? 0,
    shouldBreakMaskChain: false,
    exportOptions: exportOptionsJson(),
    frame: frameJson(frame),
    clippingMaskMode: 0,
    hasClippingMask: false,
    style: await buildStyle(node, ctx),
    ...extra
  };
}

function pointString(x: number, y: number): string {
  return `{${Number(x.toFixed(5))}, ${Number(y.toFixed(5))}}`;
}

interface PathPoint {
  x: number;
  y: number;
  in?: { x: number; y: number };
  out?: { x: number; y: number };
}

interface ParsedSubpath {
  points: PathPoint[];
  closed: boolean;
}

function parseSvgPath(d: string): ParsedSubpath[] | undefined {
  const normalized = normalizeSvgPath(d);
  if (!normalized) return undefined;
  const tokens = normalized.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g);
  if (!tokens) return [];
  const paths: ParsedSubpath[] = [];
  let current: ParsedSubpath | undefined;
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
  const isCommand = (token: string | undefined): boolean => token !== undefined && /^[a-zA-Z]$/.test(token);
  while (index < tokens.length) {
    if (isCommand(tokens[index])) {
      command = tokens[index]!;
      index += 1;
    } else if (!command) {
      return undefined;
    }
    if (command === 'Z' || command === 'z') {
      if (current) current.closed = true;
      command = '';
      continue;
    }
    if (!['M', 'm', 'L', 'l', 'H', 'h', 'V', 'v', 'C', 'c'].includes(command)) {
      return undefined;
    }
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

function sketchPointsJson(
  subpath: ParsedSubpath,
  width: number,
  height: number,
  cornerRadius?: number
): Record<string, unknown>[] {
  const w = width > 0 ? width : 1;
  const h = height > 0 ? height : 1;
  return subpath.points.map((point) => {
    const result: Record<string, unknown> = {
      _class: 'curvePoint',
      cornerRadius: cornerRadius ?? 0,
      curveMode: 1,
      hasCurveFrom: Boolean(point.in || point.out),
      hasCurveTo: Boolean(point.in || point.out),
      point: pointString(point.x / w, point.y / h)
    };
    if (point.in) result.curveFrom = pointString(point.in.x / w, point.in.y / h);
    if (point.out) result.curveTo = pointString(point.out.x / w, point.out.y / h);
    return result;
  });
}

function rectanglePoints(radius: number): Record<string, unknown>[] {
  const corners: [number, number][] = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1]
  ];
  return corners.map(([x, y]) => ({
    _class: 'curvePoint',
    cornerRadius: radius,
    curveMode: 1,
    hasCurveFrom: false,
    hasCurveTo: false,
    point: pointString(x, y)
  }));
}

function radiusValue(node: UddNode): number {
  if (typeof node.cornerRadius === 'number') return Math.max(0, node.cornerRadius);
  if (Array.isArray(node.cornerRadius)) return Math.max(0, ...node.cornerRadius);
  return 0;
}

function mapTextStyleToAttributes(
  style: UddTextStyle | undefined,
  node: UddNode,
  ctx: ExportCtx
): Record<string, unknown> {
  const fallbackFill = node.fills?.find(
    (fill): fill is Extract<UddFill, { type: 'solid' }> => fill.type === 'solid' && fill.enabled !== false
  );
  const font = ctx.document.assets.fonts.find((item) => item.family === style?.fontFamily || item.id === style?.fontFamily);
  const fontName = font?.postScriptName ?? style?.fontFamily ?? 'Arial';
  const fontSize = style?.fontSize ?? 16;
  const color =
    colorJson(style?.color) ??
    colorJson(fallbackFill?.color) ??
    colorJsonOrFallback('#000000', ctx, 'text.color', node.id);
  const alignment =
    style?.textAlign === 'right' ? 1 : style?.textAlign === 'center' ? 2 : style?.textAlign === 'justify' ? 3 : 0;
  const paragraphStyle: Record<string, unknown> = {
    _class: 'paragraphStyle',
    alignment
  };
  if (typeof style?.lineHeight === 'number' && style.lineHeight > 0) {
    paragraphStyle.maximumLineHeight = style.lineHeight;
    paragraphStyle.minimumLineHeight = style.lineHeight;
  }
  const attributes: Record<string, unknown> = {
    MSAttributedStringFontAttribute: {
      _class: 'fontDescriptor',
      attributes: {
        name: fontName,
        size: fontSize
      }
    },
    MSAttributedStringColorAttribute: color,
    paragraphStyle
  };
  if (typeof style?.letterSpacing === 'number' && style.letterSpacing !== 0) {
    attributes.kerning = style.letterSpacing;
  }
  if (style?.textDecoration === 'underline') attributes.underlineStyle = 1;
  if (style?.textDecoration === 'line-through') attributes.strikethroughStyle = 1;
  return attributes;
}

async function resolveImageRef(
  ctx: ExportCtx,
  node: UddNode,
  assetId: string
): Promise<string | undefined> {
  const asset: UddImageAsset | undefined = ctx.document.assets.images.find((item) => item.id === assetId);
  if (!asset) {
    ctx.errors.push(
      formatError(STAGE, 'SKETCH_EXPORT_ASSET_NOT_FOUND', `Image asset "${assetId}" does not exist`, {
        nodeId: node.id,
        assetId
      })
    );
    return undefined;
  }
  const cached = ctx.imageRefs.get(assetId);
  if (cached) return cached;
  if (!ctx.store) {
    ctx.errors.push(
      formatError(STAGE, 'SKETCH_EXPORT_ASSETS_REQUIRED', 'Sketch export requires an AssetStore for image assets', {
        nodeId: node.id,
        assetId
      })
    );
    return undefined;
  }
  const stored = await ctx.store.get(asset.sha256);
  if (!stored) {
    ctx.errors.push(
      formatError(STAGE, 'SKETCH_EXPORT_ASSET_MISSING', `Image bytes for asset "${assetId}" are missing from the store`, {
        nodeId: node.id,
        assetId,
        path: asset.sha256
      })
    );
    return undefined;
  }
  // Sketch stores image data under an extensionless content identifier. The
  // MSJSONFileReference must point to that same entry in the archive.
  const ref = `images/${sha1OfBytes(stored.bytes)}`;
  ctx.imageRefs.set(assetId, ref);
  ctx.files.set(ref, stored.bytes);
  return ref;
}

async function convertNode(
  ctx: ExportCtx,
  node: UddNode,
  parentX: number,
  parentY: number
): Promise<Record<string, unknown> | undefined> {
  if (node.kind === 'opaque') {
    ctx.degraded.push({
      feature: 'opaque',
      strategy: 'skip',
      message: `Opaque placeholder "${node.name}" skipped during Sketch export`,
      nodeId: node.id
    });
    ctx.warnings.push(
      formatError(STAGE, 'SKETCH_EXPORT_OPAQUE_SKIPPED', `Opaque node "${node.name}" skipped`, { nodeId: node.id })
    );
    return undefined;
  }
  if (node.kind === 'canvas') {
    ctx.degraded.push({
      feature: 'canvas',
      strategy: 'skip',
      message: 'Canvas node skipped during Sketch export',
      nodeId: node.id
    });
    ctx.warnings.push(formatError(STAGE, 'SKETCH_EXPORT_CANVAS_SKIPPED', 'Canvas node skipped', { nodeId: node.id }));
    return undefined;
  }
  const frame = localFrame(node.frame, parentX, parentY);
  if (node.masks && node.masks.length > 0) {
    ctx.degraded.push({
      feature: 'mask.layer',
      strategy: 'drop',
      message: 'Layer mask metadata was not exported to Sketch in this pass',
      nodeId: node.id
    });
    ctx.warnings.push(
      formatError(STAGE, 'SKETCH_EXPORT_MASK_DROPPED', `Layer mask on "${node.name}" was not exported`, {
        nodeId: node.id
      })
    );
  }

  if (node.kind === 'frame' || node.kind === 'group' || node.kind === 'component') {
    const children: Record<string, unknown>[] = [];
    for (const child of node.children ?? []) {
      const converted = await convertNode(ctx, child, node.frame.x, node.frame.y);
      if (converted) children.push(converted);
    }
    if (node.kind === 'frame') {
      const background = node.fills?.find(
        (fill): fill is Extract<UddFill, { type: 'solid' }> => fill.type === 'solid' && fill.enabled !== false
      );
      return baseLayer(node, frame, ctx, {
        _class: 'artboard',
        hasBackgroundColor: Boolean(background),
        includeBackgroundColorInExport: true,
        backgroundColor: colorJson(background?.color) ?? {
          _class: 'color',
          red: 1,
          green: 1,
          blue: 1,
          alpha: 1
        },
        hasClickThrough: true,
        isFlowHome: false,
        resizesContent: false,
        horizontalRulerData: { _class: 'rulerData', base: 0, guides: [] },
        verticalRulerData: { _class: 'rulerData', base: 0, guides: [] },
        layers: children
      });
    }
    if (node.kind === 'component') {
      const symbolId = node.component.symbolId ?? node.component.componentId ?? sketchUuid(`symbol:${node.id}`);
      return baseLayer(node, frame, ctx, {
        _class: 'symbolMaster',
        symbolID: symbolId,
        allowsOverrides: true,
        includeBackgroundColorInInstance: false,
        includeBackgroundColorInExport: true,
        hasBackgroundColor: false,
        backgroundColor: { _class: 'color', red: 1, green: 1, blue: 1, alpha: 1 },
        hasClickThrough: true,
        resizesContent: false,
        horizontalRulerData: { _class: 'rulerData', base: 0, guides: [] },
        verticalRulerData: { _class: 'rulerData', base: 0, guides: [] },
        layers: children
      });
    }
    return baseLayer(node, frame, ctx, {
      _class: 'group',
      hasClickThrough: true,
      groupLayout: { _class: 'MSImmutableFreeformGroupLayout' },
      layers: children
    });
  }

  if (node.kind === 'instance') {
    const symbolId = node.instance.symbolId ?? node.instance.componentId ?? '';
    const overrides = Array.isArray((node.instance.overrides as { values?: unknown })?.values)
      ? ((node.instance.overrides as { values: unknown[] }).values)
      : [];
    return baseLayer(node, frame, ctx, {
      _class: 'symbolInstance',
      symbolID: symbolId,
      overrideValues: overrides,
      scale: 1,
      horizontalSpacing: 0,
      verticalSpacing: 0
    });
  }

  if (node.kind === 'mask') {
    const layer = await baseLayer(node, frame, ctx, {
      _class: 'rectangle',
      edited: false,
      isClosed: true,
      fixedRadius: 0,
      points: rectanglePoints(0)
    });
    layer.hasClippingMask = true;
    return layer;
  }

  if (node.kind === 'shape') {
    if (node.shape.type === 'rectangle' || node.shape.type === 'unknown') {
      if (node.shape.type === 'unknown') {
        ctx.degraded.push({
          feature: 'shape.unknown',
          strategy: 'rectangle-fallback',
          message: 'Unknown shape type exported as rectangle',
          nodeId: node.id
        });
      }
      const radius = radiusValue(node);
      return attachPaint(await baseLayer(node, frame, ctx, {
        _class: 'rectangle',
        edited: false,
        isClosed: true,
        fixedRadius: radius,
        points: rectanglePoints(radius)
      }), node);
    }
    if (node.shape.type === 'ellipse') {
      return baseLayer(node, frame, ctx, {
        _class: 'oval',
        edited: false,
        isClosed: true
      });
    }
    const pathData = node.shape.path;
    if (pathData) {
      const subpaths = parseSvgPath(pathData);
      if (subpaths && subpaths.length > 0) {
        const children = subpaths.map((subpath) => ({
          _class: 'shapePath',
          do_objectID: sketchUuid(`shapepath:${node.id}:${subpath.points[0]?.x ?? 0}:${subpath.points[0]?.y ?? 0}`),
          booleanOperation: -1,
          edited: true,
          isClosed: subpath.closed,
          pointRadiusBehaviour: 1,
          points: sketchPointsJson(subpath, frame.width, frame.height)
        }));
        if (children.length === 1) {
          return baseLayer(node, frame, ctx, {
            _class: 'shapePath',
            edited: true,
            isClosed: subpaths[0]!.closed,
            pointRadiusBehaviour: 1,
            points: sketchPointsJson(subpaths[0]!, frame.width, frame.height)
          });
        }
        return baseLayer(node, frame, ctx, {
          _class: 'shapeGroup',
          hasClickThrough: false,
          windingRule: 1,
          layers: children
        });
      }
    }
    ctx.degraded.push({
      feature: 'shape.path',
      strategy: 'rectangle-fallback',
      message: 'Shape path could not be converted to Sketch points; exported as rectangle',
      nodeId: node.id
    });
    return baseLayer(node, frame, ctx, {
      _class: 'rectangle',
      edited: false,
      isClosed: true,
      fixedRadius: radiusValue(node),
      points: rectanglePoints(radiusValue(node))
    });
  }

  if (node.kind === 'vector') {
    const vectorLayers: Record<string, unknown>[] = [];
    for (let pathIndex = 0; pathIndex < node.vector.paths.length; pathIndex += 1) {
      const vectorPath = node.vector.paths[pathIndex]!;
      const subpaths = parseSvgPath(vectorPath.d);
      if (!subpaths || subpaths.length === 0) {
        ctx.degraded.push({
          feature: 'vector.path',
          strategy: 'drop',
          message: 'Vector path could not be converted to Sketch points and was skipped',
          nodeId: node.id
        });
        continue;
      }
      for (let subpathIndex = 0; subpathIndex < subpaths.length; subpathIndex += 1) {
        const subpath = subpaths[subpathIndex]!;
        vectorLayers.push({
          _class: 'shapePath',
          do_objectID: sketchUuid(`shapepath:${node.id}:${pathIndex}:${subpathIndex}`),
          booleanOperation: -1,
          edited: true,
          isClosed: subpath.closed,
          pointRadiusBehaviour: 1,
          points: sketchPointsJson(subpath, frame.width, frame.height)
        });
      }
    }
    if (vectorLayers.length === 0) {
      ctx.degraded.push({
        feature: 'vector',
        strategy: 'skip',
        message: 'Vector node had no exportable paths and was skipped',
        nodeId: node.id
      });
      return undefined;
    }
    if (vectorLayers.length === 1) {
      return baseLayer(node, frame, ctx, {
        _class: 'shapePath',
        edited: true,
        isClosed: Boolean((vectorLayers[0] as { isClosed?: boolean }).isClosed),
        pointRadiusBehaviour: 1,
        points: vectorLayers[0]!.points
      });
    }
    return baseLayer(node, frame, ctx, {
      _class: 'shapeGroup',
      hasClickThrough: false,
      windingRule: 1,
      layers: vectorLayers
    });
  }

  if (node.kind === 'text') {
    const runs = node.text.runs.length > 0 ? node.text.runs : [{ text: '' }];
    const string = runs.map((run) => run.text).join('');
    let location = 0;
    const attributes: Record<string, unknown>[] = [];
    for (const run of runs) {
      const length = run.text.length;
      attributes.push({
        location,
        length,
        attributes: mapTextStyleToAttributes(run.style, node, ctx)
      });
      location += length;
    }
    const layer = await baseLayer(node, frame, ctx, {
      _class: 'text',
      textBehaviour: 1,
      lineSpacingBehaviour: 2,
      automaticallyDrawOnUnderlyingPath: false,
      dontSynchroniseWithSymbol: false,
      glyphBounds: `{{0, 0}, {${frame.width}, ${frame.height}}}`,
      attributedString: {
        _class: 'attributedString',
        string,
        attributes
      }
    });
    const preview = node.text.preview;
    if (preview && ctx.store && preview.signature === textPreviewSignature(runs, node.frame, node.transform?.rotation)) {
      const asset = ctx.document.assets.images.find(image => image.id === preview.assetId);
      const stored = asset?.mime === 'image/png' && await ctx.store.get(asset.sha256);
      if (stored) {
        const ref = 'images/' + sha1OfBytes(stored.bytes);
        ctx.files.set(ref, stored.bytes);
        const dx = preview.frame.x - node.frame.x;
        const dy = preview.frame.y - node.frame.y;
        const pointAnchor = node.text.pointAnchor;
        const anchor = pointAnchor && { pointAnchor, anchorKey: sketchJsonKey([layer.do_objectID, pointAnchor]) };
        layer.userInfo = { [PREVIEW_KEY]: { ref, dx, dy, ...anchor, key: sketchPreviewKey(layer, ref, dx, dy) } };
      }
    }
    return layer;
  }

  if (node.kind === 'image') {
    const ref = await resolveImageRef(ctx, node, node.image.assetId);
    if (!ref) return undefined;
    // 图片用「矩形 + 图案填充」表达，而不是 bitmap 层。
    //
    // 真实 Sketch 文件（macOS UI Kit 等）里 bitmap 层几乎不出现，图片一律挂在
    // rectangle 图层的 pattern fill 上。Figma 的 .sketch 导入器对 bitmap 层支持不好——
    // 会建出图层却渲染不出图片（表现为空白或纯黑）。图案填充则能正常导入。
    const patternFillType =
      node.image.fit === 'tile' ? 0 : node.image.fit === 'fill' ? 2 : node.image.fit === 'contain' ? 3 : 1;
    const layer = await baseLayer(node, frame, ctx, {
      _class: 'rectangle',
      edited: false,
      isClosed: true,
      fixedRadius: 0,
      points: rectanglePoints(0)
    });
    const style = layer.style as Record<string, unknown>;
    style.fills = [
      {
        ...fillDefaults(),
        fillType: 4,
        image: {
          _class: 'MSJSONFileReference',
          _ref_class: 'MSImageData',
          _ref: ref
        },
        patternFillType,
        patternTileScale: 1
      }
    ];
    return attachPaint(layer, node);
  }

  return undefined;
}

export async function exportSketch(
  document: UddDocument,
  options: ExportOptions & { psdText?: Uint8Array } = {}
): Promise<Result<ExportResult>> {
  const validation = validateUddDocument(document);
  if (!validation.ok) return failResult<ExportResult>(validation.errors, validation.warnings);
  const fileName = options.fileName ?? 'design.sketch';
  const ctx: ExportCtx = {
    document,
    store: options.assets,
    files: new Map(),
    encoder: new TextEncoder(),
    errors: [],
    warnings: [...validation.warnings],
    degraded: [],
    imageRefs: new Map()
  };

  const pageFiles = new Map<string, Uint8Array>();
  const documentPages: Record<string, unknown>[] = [];
  const pagesAndArtboards: Record<string, unknown> = {};

  for (const page of document.pages) {
    const pageId = sketchUuid(`page:${page.id}`);
    const layers: Record<string, unknown>[] = [];
    const artboards: Record<string, unknown> = {};
    let maxRight = page.frame?.width ?? 0;
    let maxBottom = page.frame?.height ?? 0;
    for (const node of page.children) {
      const converted = await convertNode(ctx, node, 0, 0);
      if (converted) {
        layers.push(converted);
        if (node.kind === 'frame') {
          artboards[String(converted.do_objectID)] = { name: node.name };
        }
      }
      maxRight = Math.max(maxRight, node.frame.x + node.frame.width);
      maxBottom = Math.max(maxBottom, node.frame.y + node.frame.height);
    }
    const width = Math.max(0, maxRight);
    const height = Math.max(0, maxBottom);
    const pageJson = {
      _class: 'page',
      do_objectID: pageId,
      booleanOperation: -1,
      isFixedToViewport: false,
      isFlippedHorizontal: false,
      isFlippedVertical: false,
      isLocked: false,
      isTemplate: false,
      isVisible: true,
      layerListExpandedType: 0,
      name: page.name,
      nameIsFixed: false,
      resizingConstraint: 63,
      resizingType: 0,
      rotation: 0,
      shouldBreakMaskChain: false,
      exportOptions: exportOptionsJson(),
      frame: frameJson({ x: 0, y: 0, width, height }),
      clippingMaskMode: 0,
      hasClippingMask: false,
      style: {
        _class: 'style',
        do_objectID: sketchUuid(`page-style:${page.id}`),
        endMarkerType: 0,
        miterLimit: 10,
        startMarkerType: 0,
        windingRule: 1,
        blur: { _class: 'blur', isEnabled: false, center: '{0.5, 0.5}', motionAngle: 0, radius: 10, saturation: 1, type: 0 },
        borderOptions: { _class: 'borderOptions', isEnabled: true, dashPattern: [], lineCapStyle: 0, lineJoinStyle: 0 },
        borders: [],
        colorControls: { _class: 'colorControls', isEnabled: false, brightness: 0, contrast: 1, hue: 0, saturation: 1 },
        contextSettings: { _class: 'graphicsContextSettings', blendMode: 0, opacity: 1 },
        fills: [],
        innerShadows: [],
        shadows: []
      },
      hasClickThrough: true,
      groupLayout: { _class: 'MSImmutableFreeformGroupLayout' },
      layers,
      horizontalRulerData: { _class: 'rulerData', base: 0, guides: [] },
      verticalRulerData: { _class: 'rulerData', base: 0, guides: [] }
    };
    pageFiles.set(`pages/${pageId}.json`, ctx.encoder.encode(JSON.stringify(pageJson)));
    documentPages.push({ _class: 'MSJSONFileReference', _ref_class: 'MSImmutablePage', _ref: `pages/${pageId}` });
    pagesAndArtboards[pageId] = { name: page.name, artboards };
  }

  const text = options.psdText;
  const pageBytes = pageFiles.size === 1 ? [...pageFiles.values()][0] : undefined;
  const layout = text && pageBytes ? { sha: sha256OfBytes(text), page: sketchJsonKey(JSON.parse(new TextDecoder().decode(pageBytes))) } : undefined;
  if (layout && text) ctx.files.set('user/psd-text.bin', text);
  const documentJson = {
    _class: 'document',
    ...(layout ? { userInfo: { 'org.canvas-gui.psd-text.v1': layout } } : {}),
    do_objectID: sketchUuid(`document:${document.source.sha256}`),
    colorSpace: 1,
    currentPageIndex: 0,
    assets: {
      _class: 'assetCollection',
      do_objectID: sketchUuid(`assets:${document.source.sha256}`),
      images: [],
      colorAssets: [],
      exportPresets: [],
      gradientAssets: [],
      imageCollection: { _class: 'imageCollection', images: {} },
      colors: [],
      gradients: []
    },
    fontReferences: [],
    foreignLayerStyles: [],
    foreignSwatches: [],
    foreignSymbols: [],
    foreignTextStyles: [],
    layerStyles: { _class: 'sharedStyleContainer', do_objectID: sketchUuid('layerStyles'), objects: [] },
    layerSymbols: { _class: 'symbolContainer', do_objectID: sketchUuid('layerSymbols'), objects: [] },
    layerTextStyles: { _class: 'sharedTextStyleContainer', do_objectID: sketchUuid('layerTextStyles'), objects: [] },
    pages: documentPages,
    sharedSwatches: { _class: 'swatchContainer', do_objectID: sketchUuid('sharedSwatches'), objects: [] },
    documentState: { _class: 'documentState' }
  };
  const metaJson = {
    commit: 'canvas-gui',
    pagesAndArtboards,
    version: 136,
    compatibilityVersion: 99,
    app: 'com.bohemiancoding.sketch3',
    autosaved: 0,
    variant: 'NONAPPSTORE',
    created: {
      commit: 'canvas-gui',
      appVersion: '101',
      build: 0,
      app: 'com.bohemiancoding.sketch3',
      compatibilityVersion: 99,
      version: 136,
      variant: 'NONAPPSTORE'
    },
    saveHistory: ['NONAPPSTORE.0'],
    appVersion: '101',
    build: 0
  };
  ctx.files.set('document.json', ctx.encoder.encode(JSON.stringify(documentJson)));
  ctx.files.set('meta.json', ctx.encoder.encode(JSON.stringify(metaJson)));
  for (const [path, data] of pageFiles) ctx.files.set(path, data);

  if (ctx.errors.length > 0) return failResult<ExportResult>(ctx.errors, ctx.warnings);

  let bytes: Uint8Array;
  try {
    bytes = writeFormatZip(ctx.files);
  } catch (error) {
    return failResult<ExportResult>(
      [formatError(STAGE, 'SKETCH_EXPORT_ZIP_FAILED', `Sketch archive writing failed: ${(error as Error).message}`)],
      ctx.warnings
    );
  }

  return okResult<ExportResult>(
    {
      bytes,
      fileName,
      mime: MIME,
      warnings: ctx.warnings,
      degraded: [...ctx.degraded]
    },
    ctx.warnings
  );
}

export const sketchExporter = {
  id: SKETCH_EXPORTER_ID,
  version: SKETCH_EXPORTER_VERSION,
  format: 'sketch',
  capability: {
    format: 'sketch',
    read: true,
    write: 'partial' as const,
    fidelity: 'B' as const,
    notes: [
      'Rebuilds a Sketch ZIP container (document.json/meta.json/pages/images) from UDD.',
      'Structured layers, text runs, images, fills, borders, shadows and blur are mapped; unsupported effects/opaque nodes are reported.',
      'Real Sketch.app open verification is still pending; file structure follows official public JSON conventions.'
    ]
  },
  export: exportSketch
} as const;
