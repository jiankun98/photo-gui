/**
 * Figma bridge adapter.
 *
 * There is no reliable pure-Web native `.fig` writer. This adapter implements the
 * documented bridge path:
 *   - import Figma Plugin API / REST node trees (plain JSON) or our plugin bridge JSON -> UDD;
 *   - export UDD -> bridge JSON consumed by the bundled Figma plugin
 *     (packages/formats/figma/plugin).
 *
 * All conversions stay explicit about degraded features; real Figma execution requires
 * the official Figma client/plugin and is not verified in this repository environment.
 */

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
  validateUddDocument,
  type AssetStore,
  type UddComponentDefinition,
  type UddDegradationRecord,
  type UddDocument,
  type UddFill,
  type UddFrame,
  type UddImageAsset,
  type UddNode,
  type UddStroke,
  type UddTextRun,
  type UddTextStyle,
  type UddUnsupportedFeature,
  type UddVectorPath
} from '@canvas-gui/document';
import {
  formatError,
  parseColor,
  type Diagnostic,
  type ExportOptions,
  type ExportResult,
  type ImportOptions,
  type ImportResult
} from '@canvas-gui/formats-shared';

export const FIGMA_IMPORTER_ID = '@canvas-gui/formats-figma';
export const FIGMA_IMPORTER_VERSION = '0.1.0';
export const FIGMA_BRIDGE_FORMAT = 'canvas-gui.figma-bridge';
export const FIGMA_BRIDGE_VERSION = 1;
const STAGE = 'format.figma';
const MIME = 'application/vnd.canvas-gui.figma-bridge+json';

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

let base64Fallback: { from: (value: string) => Uint8Array; to: (bytes: Uint8Array) => string } | undefined;

function getBase64Codec(): { from: (value: string) => Uint8Array; to: (bytes: Uint8Array) => string } {
  if (base64Fallback) return base64Fallback;
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  base64Fallback = {
    from(value: string): Uint8Array {
      const normalized = value.replace(/\s+/g, '');
      const padding = normalized.endsWith('==') ? 2 : normalized.endsWith('=') ? 1 : 0;
      const out = new Uint8Array(Math.floor((normalized.length * 3) / 4) - padding);
      let outIndex = 0;
      let buffer = 0;
      let bits = 0;
      for (const char of normalized) {
        if (char === '=') break;
        const index = alphabet.indexOf(char);
        if (index < 0) continue;
        buffer = (buffer << 6) | index;
        bits += 6;
        if (bits >= 8) {
          bits -= 8;
          out[outIndex] = (buffer >> bits) & 0xff;
          outIndex += 1;
        }
      }
      return out;
    },
    to(bytes: Uint8Array): string {
      let out = '';
      let i = 0;
      while (i < bytes.length) {
        const a = bytes[i++]!;
        const b = i < bytes.length ? bytes[i++]! : NaN;
        const c = i < bytes.length ? bytes[i++]! : NaN;
        const triple = (a << 16) | ((Number.isNaN(b) ? 0 : b) << 8) | (Number.isNaN(c) ? 0 : c);
        out += alphabet[(triple >> 18) & 63]!;
        out += alphabet[(triple >> 12) & 63]!;
        out += Number.isNaN(b) ? '=' : alphabet[(triple >> 6) & 63]!;
        out += Number.isNaN(c) ? '=' : alphabet[triple & 63]!;
      }
      return out;
    }
  };
  return base64Fallback;
}

function bytesToBase64(bytes: Uint8Array): string {
  const btoaFn = (globalThis as { btoa?: (value: string) => string }).btoa;
  if (typeof btoaFn === 'function') {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      const slice = bytes.subarray(i, Math.min(bytes.length, i + chunk));
      binary += String.fromCharCode(...slice);
    }
    return btoaFn(binary);
  }
  return getBase64Codec().to(bytes);
}

function base64ToBytes(value: string): Uint8Array | undefined {
  try {
    const atobFn = (globalThis as { atob?: (value: string) => string }).atob;
    if (typeof atobFn === 'function') {
      const binary = atobFn(value.replace(/\s+/g, ''));
      const out = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
      return out;
    }
    return getBase64Codec().from(value);
  } catch {
    return undefined;
  }
}

function figmaIdSeed(raw: unknown, kind: string): string {
  return asString(raw) || `${kind}-unknown`;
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

function figmaColorToCss(value: unknown, opacity = 1): string | undefined {
  const color = asRecord(value);
  if (!color) return undefined;
  const r = Math.round(clamp01(asNumber(color.r, 0)) * 255);
  const g = Math.round(clamp01(asNumber(color.g, 0)) * 255);
  const b = Math.round(clamp01(asNumber(color.b, 0)) * 255);
  const a = clamp01(asNumber(color.a, 1)) * clamp01(opacity);
  if (a >= 0.999) {
    return `#${[r, g, b].map((part) => part.toString(16).padStart(2, '0')).join('')}`;
  }
  return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(4))})`;
}

function cssToFigmaColor(value: string | undefined, fallback = '#000000'): { r: number; g: number; b: number; a: number } {
  const color = parseColor(value) ?? parseColor(fallback) ?? { r: 0, g: 0, b: 0, a: 1 };
  return {
    r: color.r / 255,
    g: color.g / 255,
    b: color.b / 255,
    a: color.a
  };
}

function blendName(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  return value.toLowerCase();
}

function figmaBlendName(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  const map: Record<string, string> = {
    NORMAL: 'normal',
    DARKEN: 'darken',
    MULTIPLY: 'multiply',
    COLOR_BURN: 'color burn',
    LIGHTEN: 'lighten',
    SCREEN: 'screen',
    COLOR_DODGE: 'color dodge',
    OVERLAY: 'overlay',
    SOFT_LIGHT: 'soft light',
    HARD_LIGHT: 'hard light',
    DIFFERENCE: 'difference',
    EXCLUSION: 'exclusion',
    HUE: 'hue',
    SATURATION: 'saturation',
    COLOR: 'color',
    LUMINOSITY: 'luminosity'
  };
  return map[value.toUpperCase()] ?? value.toLowerCase().replace(/_/g, ' ');
}

function figmaBlendUppercase(value: string | undefined): string {
  if (!value || value === 'normal') return 'NORMAL';
  return value.toUpperCase().replace(/ /g, '_');
}

function fitFromScaleMode(value: unknown): 'cover' | 'contain' | 'fill' | 'none' | 'tile' {
  switch (asString(value).toUpperCase()) {
    case 'FIT':
      return 'contain';
    case 'CROP':
      return 'cover';
    case 'TILE':
      return 'tile';
    case 'STRETCH':
      return 'fill';
    case 'FILL':
    default:
      return 'cover';
  }
}

function scaleModeFromFit(fit: string | undefined): string {
  switch (fit) {
    case 'contain':
      return 'FIT';
    case 'tile':
      return 'TILE';
    case 'fill':
      return 'STRETCH';
    case 'none':
      return 'CROP';
    case 'cover':
    default:
      return 'FILL';
  }
}

interface ImportCtx {
  store: AssetStore;
  ids: IdAllocator;
  images: Map<string, string>;
  imageAssets: UddImageAsset[];
  unsupported: UddUnsupportedFeature[];
  degraded: UddDegradationRecord[];
  warnings: Diagnostic[];
  components: UddComponentDefinition[];
  pageId?: string;
}

// Registration needs async store.put, so pre-register bridge images before sync tree conversion.
async function prepareBridgeImages(
  ctx: ImportCtx,
  records: JsonRecord
): Promise<void> {
  for (const [key, raw] of Object.entries(records)) {
    const record = asRecord(raw);
    if (!record) continue;
    const base64 = asString(record.base64);
    if (!base64) continue;
    const bytes = base64ToBytes(base64);
    if (!bytes || bytes.length === 0) {
      ctx.warnings.push(
        formatError(STAGE, 'FIGMA_IMAGE_INVALID', `Image "${key}" has invalid base64 data`, { path: `images/${key}` })
      );
      continue;
    }
    const mime = asString(record.mime, 'image/png');
    const stored = await ctx.store.put(bytes, mime);
    const assetId = ctx.ids.allocate(`img-${ctx.imageAssets.length + 1}`, 'img');
    const asset: UddImageAsset = {
      id: assetId,
      name: asString(record.name, key),
      mime,
      sha256: stored.sha256,
      byteLength: stored.byteLength,
      width: Math.max(1, Math.round(asNumber(record.width, 1))),
      height: Math.max(1, Math.round(asNumber(record.height, 1))),
      source: `figma:${key}`
    };
    ctx.imageAssets.push(asset);
    ctx.images.set(key, assetId);
  }
}

/** 从一组 Figma paint 中取出第一个 SOLID 颜色的 CSS 值（文字段级 fills 用）。 */
function solidColorOfFigmaPaints(raw: unknown): string | undefined {
  for (const item of asArray(raw)) {
    const paint = asRecord(item);
    if (!paint || paint.visible === false) continue;
    if (asString(paint.type).toUpperCase() !== 'SOLID') continue;
    const color = figmaColorToCss(paint.color, clamp01(asNumber(paint.opacity, 1)));
    if (color) return color;
  }
  return undefined;
}

function parseFigmaFills(node: JsonRecord, ctx: ImportCtx, nodeId: string): UddFill[] {
  const fills: UddFill[] = [];
  for (const raw of asArray(node.fills)) {
    const paint = asRecord(raw);
    if (!paint || paint.visible === false) continue;
    const opacity = clamp01(asNumber(paint.opacity, 1));
    const type = asString(paint.type).toUpperCase();
    if (type === 'SOLID') {
      const color = figmaColorToCss(paint.color);
      if (!color) continue;
      const fill: Extract<UddFill, { type: 'solid' }> = { type: 'solid', color };
      if (opacity < 0.999) fill.opacity = opacity;
      fills.push(fill);
    } else if (type.startsWith('GRADIENT_')) {
      const gradientType = type.includes('RADIAL')
        ? 'radial'
        : type.includes('ANGULAR') || type.includes('DIAMOND')
          ? 'angular'
          : 'linear';
      const stops = asArray(paint.gradientStops)
        .map((rawStop) => {
          const stop = asRecord(rawStop);
          if (!stop) return undefined;
          const color = figmaColorToCss(stop.color, 1);
          if (!color) return undefined;
          return { position: clamp01(asNumber(stop.position, 0)), color };
        })
        .filter((stop): stop is { position: number; color: string } => stop !== undefined)
        .sort((a, b) => a.position - b.position);
      if (stops.length < 2) {
        ctx.degraded.push({
          feature: 'fill.gradient',
          strategy: 'drop',
          message: 'Figma gradient fill had fewer than two valid stops',
          nodeId
        });
        continue;
      }
      const handles = asArray(paint.gradientHandlePositions)
        .map((rawHandle) => {
          const handle = asRecord(rawHandle);
          return handle ? { x: asNumber(handle.x, 0), y: asNumber(handle.y, 0) } : undefined;
        })
        .filter((handle): handle is { x: number; y: number } => handle !== undefined);
      fills.push({
        type: 'gradient',
        gradientType,
        stops,
        from: handles[0] ?? { x: 0, y: 0.5 },
        to: handles[1] ?? { x: 1, y: 0.5 },
        ...(handles[2] ? { third: handles[2] } : {}),
        ...(opacity < 0.999 ? { opacity } : {})
      });
    } else if (type === 'IMAGE') {
      const hash = asString(paint.imageHash ?? asRecord(paint.image)?.hash);
      const assetId = hash ? ctx.images.get(hash) : undefined;
      if (!assetId) {
        ctx.degraded.push({
          feature: 'fill.image',
          strategy: 'drop',
          message: `Figma image fill${hash ? ` "${hash}"` : ''} has no embedded image bytes`,
          nodeId
        });
        ctx.warnings.push(
          formatError(STAGE, 'FIGMA_IMAGE_FILL_MISSING', 'Figma image fill was dropped because image bytes are missing', {
            nodeId,
            path: hash
          })
        );
        continue;
      }
      fills.push({
        type: 'image',
        assetId,
        fit: fitFromScaleMode(paint.scaleMode),
        ...(opacity < 0.999 ? { opacity } : {})
      });
    } else {
      ctx.degraded.push({
        feature: `fill:${type || 'unknown'}`,
        strategy: 'drop',
        message: `Unsupported Figma paint type "${type}" was dropped`,
        nodeId
      });
    }
  }
  return fills;
}

function parseFigmaStrokes(node: JsonRecord, ctx: ImportCtx, nodeId: string): UddStroke[] {
  const strokes: UddStroke[] = [];
  const weight = asNumber(node.strokeWeight, 0);
  const alignRaw = asString(node.strokeAlign).toUpperCase();
  const position = alignRaw === 'INSIDE' ? 'inside' : alignRaw === 'OUTSIDE' ? 'outside' : 'center';
  for (const raw of asArray(node.strokes)) {
    const paint = asRecord(raw);
    if (!paint || paint.visible === false) continue;
    const type = asString(paint.type).toUpperCase();
    if (type !== 'SOLID') {
      ctx.degraded.push({
        feature: 'stroke.paint',
        strategy: 'drop',
        message: `Non-solid Figma stroke paint (${type}) was dropped`,
        nodeId
      });
      continue;
    }
    const color = figmaColorToCss(paint.color, asNumber(paint.opacity, 1));
    if (!color) continue;
    const stroke: UddStroke = { color, width: Math.max(0, weight), position };
    const dashes = asArray(node.strokeDashes)
      .map((value) => asNumber(value, NaN))
      .filter((value) => Number.isFinite(value) && value >= 0);
    if (dashes.length > 0) stroke.dash = dashes;
    strokes.push(stroke);
  }
  return strokes;
}

function parseFigmaEffects(node: JsonRecord, ctx: ImportCtx, nodeId: string): UddNode['effects'] {
  const effects: NonNullable<UddNode['effects']> = [];
  for (const raw of asArray(node.effects)) {
    const effect = asRecord(raw);
    if (!effect || effect.visible === false) continue;
    const type = asString(effect.type).toUpperCase();
    if (type === 'DROP_SHADOW' || type === 'INNER_SHADOW') {
      const color = figmaColorToCss(effect.color, 1) ?? '#000000';
      const offset = asRecord(effect.offset);
      effects.push({
        type: type === 'INNER_SHADOW' ? 'inner-shadow' : 'shadow',
        color,
        x: asNumber(offset?.x, 0),
        y: asNumber(offset?.y, 0),
        blur: Math.max(0, asNumber(effect.radius, 0)),
        spread: asNumber(effect.spread, 0),
        opacity: clamp01(asNumber(effect.opacity, 1))
      });
    } else if (type === 'LAYER_BLUR') {
      effects.push({ type: 'blur', radius: Math.max(0, asNumber(effect.radius, 0)) });
    } else if (type === 'BACKGROUND_BLUR') {
      effects.push({ type: 'background-blur', radius: Math.max(0, asNumber(effect.radius, 0)) });
    } else {
      effects.push({ type: 'unknown', name: `figma-${type || 'effect'}` });
      ctx.degraded.push({
        feature: `effect:${type}`,
        strategy: 'metadata',
        message: `Figma effect "${type}" is preserved as unknown effect metadata`,
        nodeId
      });
    }
  }
  return effects.length > 0 ? effects : undefined;
}

function figmaAbsoluteFrame(node: JsonRecord, parentX: number, parentY: number): UddFrame {
  const bounds = asRecord(node.absoluteBoundingBox);
  if (bounds) {
    return {
      x: asNumber(bounds.x, 0),
      y: asNumber(bounds.y, 0),
      width: Math.max(0, asNumber(bounds.width, 0)),
      height: Math.max(0, asNumber(bounds.height, 0))
    };
  }
  return {
    x: parentX + asNumber(node.x, 0),
    y: parentY + asNumber(node.y, 0),
    width: Math.max(0, asNumber(node.width, 0)),
    height: Math.max(0, asNumber(node.height, 0))
  };
}

function cornerRadiusOf(node: JsonRecord): number | [number, number, number, number] | undefined {
  const radii = asArray(node.rectangleCornerRadii);
  if (radii.length === 4) {
    return [asNumber(radii[0], 0), asNumber(radii[1], 0), asNumber(radii[2], 0), asNumber(radii[3], 0)];
  }
  const radius = asNumber(node.cornerRadius, 0);
  return radius > 0 ? radius : undefined;
}

function textStyleFromFigmaNode(node: JsonRecord, base: JsonRecord | undefined): UddTextStyle {
  const style: UddTextStyle = {};
  const fontName = asRecord(base?.fontName) ?? asRecord(node.fontName);
  const family =
    asString(base?.fontFamily) ||
    asString(fontName?.family) ||
    asString(node.fontFamily);
  if (family) style.fontFamily = family;
  const fontSize = asNumber(base?.fontSize, asNumber(node.fontSize, NaN));
  if (Number.isFinite(fontSize) && fontSize > 0) style.fontSize = fontSize;
  const weight = asNumber(base?.fontWeight, NaN);
  if (Number.isFinite(weight)) style.fontWeight = weight;
  else if (/bold|semibold|demi|heavy|black/i.test(asString(fontName?.style))) style.fontWeight = 700;
  else if (/medium/i.test(asString(fontName?.style))) style.fontWeight = 500;
  else if (/italic/i.test(asString(fontName?.style)) || /italic/i.test(asString(fontName?.style))) style.fontStyle = 'italic';
  const lineHeight = asRecord(base?.lineHeight) ?? asRecord(node.lineHeight);
  if (lineHeight) {
    const value = asNumber(lineHeight.value, NaN);
    if (Number.isFinite(value) && value > 0) {
      style.lineHeight = asString(lineHeight.unit) === 'PERCENT' ? value / 100 * (style.fontSize ?? 16) : value;
    }
  } else {
    const px = asNumber(base?.lineHeightPx, NaN);
    if (Number.isFinite(px) && px > 0) style.lineHeight = px;
  }
  const letterSpacing = asRecord(base?.letterSpacing) ?? asRecord(node.letterSpacing);
  if (letterSpacing) {
    const value = asNumber(letterSpacing.value, NaN);
    if (Number.isFinite(value)) style.letterSpacing = asString(letterSpacing.unit) === 'PERCENT' ? value / 100 * (style.fontSize ?? 16) : value;
  }
  const align = asString(base?.textAlignHorizontal ?? node.textAlignHorizontal).toUpperCase();
  if (align === 'CENTER') style.textAlign = 'center';
  else if (align === 'RIGHT') style.textAlign = 'right';
  else if (align === 'JUSTIFIED') style.textAlign = 'justify';
  else style.textAlign = 'left';
  const decoration = asString(base?.textDecoration ?? node.textDecoration).toUpperCase();
  if (decoration.includes('UNDERLINE')) style.textDecoration = 'underline';
  else if (decoration.includes('STRIKETHROUGH')) style.textDecoration = 'line-through';
  return style;
}

function convertFigmaNode(
  raw: unknown,
  ctx: ImportCtx,
  parentX: number,
  parentY: number,
  depth: number,
  rawRef: string
): UddNode | undefined {
  const node = asRecord(raw);
  if (!node || depth > 64) return undefined;
  const type = asString(node.type).toUpperCase();
  const nativeId = asString(node.id);
  const name = asString(node.name, type || 'Node');
  const id = ctx.ids.allocate(figmaIdSeed(node.id, type.toLowerCase()), 'node');
  const frame = figmaAbsoluteFrame(node, parentX, parentY);
  const fills = parseFigmaFills(node, ctx, id);
  const strokes = parseFigmaStrokes(node, ctx, id);
  const effects = parseFigmaEffects(node, ctx, id);
  const cornerRadius = cornerRadiusOf(node);
  const base = {
    id,
    name,
    frame,
    opacity: clamp01(asNumber(node.opacity, 1)),
    visible: node.visible !== false,
    locked: node.locked === true,
    ...(typeof node.rotation === 'number' && node.rotation !== 0 ? { transform: { rotation: node.rotation } } : {}),
    ...(typeof node.blendMode === 'string' ? { blendMode: figmaBlendName(node.blendMode) } : {}),
    ...(fills.length > 0 ? { fills } : {}),
    ...(strokes.length > 0 ? { strokes } : {}),
    ...(effects ? { effects } : {}),
    ...(cornerRadius !== undefined ? { cornerRadius } : {}),
    source: { format: 'figma' as const, ...(nativeId ? { nativeId } : {}), rawRef, dirty: false }
  };

  if (type === 'SLICE') {
    ctx.unsupported.push({
      feature: 'slice',
      nodeId: id,
      path: rawRef,
      message: 'Figma slice node is not design content and was skipped'
    });
    return undefined;
  }
  if (type === 'CANVAS' || type === 'DOCUMENT') {
    return undefined;
  }
  if (node.isMask === true) {
    ctx.degraded.push({
      feature: 'mask',
      strategy: 'metadata',
      message: 'Figma mask node imported as mask metadata; Scene projection skips masks',
      nodeId: id,
      path: rawRef
    });
    ctx.unsupported.push({
      feature: 'mask',
      nodeId: id,
      path: rawRef,
      message: 'Figma mask clipping is not applied by M1 projection'
    });
    return { ...base, kind: 'mask', mask: { type: 'outline', enabled: true } };
  }

  const childrenOf = (): UddNode[] => {
    const out: UddNode[] = [];
    const children = asArray(node.children);
    for (let index = 0; index < children.length; index += 1) {
      const child = convertFigmaNode(children[index], ctx, frame.x, frame.y, depth + 1, `${rawRef}/children/${index}`);
      if (child) out.push(child);
    }
    return out;
  };

  if (type === 'FRAME' || type === 'SECTION') {
    return {
      ...base,
      kind: 'frame',
      clipsContent: type === 'FRAME' ? node.clipsContent !== false : false,
      children: childrenOf()
    };
  }
  if (type === 'GROUP' || type === 'BOOLEAN_OPERATION') {
    if (type === 'BOOLEAN_OPERATION') {
      ctx.degraded.push({
        feature: 'boolean-operation',
        strategy: 'group',
        message: 'Figma boolean operation imported as a group without boolean geometry evaluation',
        nodeId: id,
        path: rawRef
      });
    }
    return { ...base, kind: 'group', children: childrenOf() };
  }
  if (type === 'COMPONENT' || type === 'COMPONENT_SET') {
    const definitionId = ctx.ids.allocate(`component-${ctx.components.length + 1}`, 'component');
    ctx.components.push({ id: definitionId, name, nodeId: id, description: type });
    return {
      ...base,
      kind: 'component',
      component: { symbolId: asString(node.componentKey) || nativeId || definitionId, componentId: definitionId },
      children: childrenOf()
    };
  }
  if (type === 'INSTANCE') {
    const componentId = asString(
      node.componentId ?? asRecord(node.mainComponent)?.id ?? node.symbolId
    );
    return {
      ...base,
      kind: 'instance',
      instance: {
        ...(componentId ? { symbolId: componentId } : {}),
        ...(asRecord(node.overrides) ? { overrides: node.overrides as Record<string, unknown> } : {})
      }
    };
  }
  if (type === 'TEXT') {
    const characters = asString(node.characters);
    const runs: UddTextRun[] = [];
    const nodeSolidColor = fills.find(
      (fill): fill is Extract<UddFill, { type: 'solid' }> => fill.type === 'solid'
    )?.color;
    const segments = asArray(node.styledTextSegments);
    if (segments.length > 0) {
      for (const rawSegment of segments) {
        const segment = asRecord(rawSegment);
        if (!segment) continue;
        const style = textStyleFromFigmaNode(node, asRecord(segment.style));
        // 段级 fills 优先，其次回落到节点级 SOLID fill。
        const segmentColor = solidColorOfFigmaPaints(segment.fills) ?? nodeSolidColor;
        if (segmentColor) style.color = segmentColor;
        runs.push({
          text: asString(segment.characters),
          style
        });
      }
    }
    if (runs.length === 0) {
      const style = textStyleFromFigmaNode(node, asRecord(node.style));
      if (nodeSolidColor) style.color = nodeSolidColor;
      runs.push({ text: characters, style });
    }
    return { ...base, kind: 'text', text: { runs } };
  }
  if (type === 'VECTOR' || Array.isArray(node.vectorPaths)) {
    const paths: UddVectorPath[] = [];
    for (const rawPath of asArray(node.vectorPaths)) {
      const path = asRecord(rawPath);
      if (!path) continue;
      const d = asString(path.data);
      if (!d) continue;
      paths.push({
        d,
        ...(asString(path.windingRule).toUpperCase() === 'EVENODD' ? { fillRule: 'evenodd' as const } : {})
      });
    }
    if (paths.length > 0) {
      return { ...base, kind: 'vector', vector: { paths, viewBox: frame } };
    }
    if (type === 'VECTOR') {
      ctx.unsupported.push({
        feature: 'vectorPaths',
        nodeId: id,
        path: rawRef,
        message: 'Figma VECTOR has no readable vectorPaths and was preserved as opaque'
      });
      return { ...base, kind: 'opaque', opaque: { reason: 'Figma VECTOR has no vectorPaths', rawRef, nativeClass: type } };
    }
  }
  if (type === 'RECTANGLE') {
    return { ...base, kind: 'shape', shape: { type: 'rectangle' } };
  }
  if (type === 'ELLIPSE') {
    return { ...base, kind: 'shape', shape: { type: 'ellipse' } };
  }
  if (type === 'LINE') {
    return {
      ...base,
      kind: 'shape',
      shape: { type: 'line', points: [0, 0, frame.width, frame.height] }
    };
  }
  if (type === 'POLYGON' || type === 'STAR' || type === 'REGULAR_POLYGON') {
    ctx.degraded.push({
      feature: `shape:${type.toLowerCase()}`,
      strategy: 'rectangle-fallback',
      message: `Figma ${type} is approximated as a rectangle in this bridge pass`,
      nodeId: id,
      path: rawRef
    });
    return { ...base, kind: 'shape', shape: { type: 'unknown' } };
  }
  if (Array.isArray(node.children)) {
    return { ...base, kind: 'group', children: childrenOf() };
  }
  ctx.unsupported.push({
    feature: type || 'unknown',
    nodeId: id,
    path: rawRef,
    message: `Unsupported Figma node type "${type}" preserved as opaque`
  });
  ctx.warnings.push(
    formatError(STAGE, 'FIGMA_NODE_UNSUPPORTED', `Unsupported Figma node type "${type}"`, {
      nodeId: id,
      path: rawRef
    })
  );
  return { ...base, kind: 'opaque', opaque: { reason: `Unsupported Figma node type ${type}`, rawRef, nativeClass: type } };
}

function unpackFigmaInput(value: unknown): { document: JsonRecord; images: JsonRecord; title?: string } | undefined {
  const root = asRecord(value);
  if (!root) return undefined;
  const rootFormat = asString(root.format);
  if (rootFormat === FIGMA_BRIDGE_FORMAT) {
    const document = asRecord(root.document);
    if (!document) return undefined;
    return {
      document,
      images: asRecord(root.images) ?? {},
      ...(typeof root.name === 'string' ? { title: root.name } : {})
    };
  }
  // Figma REST API: { name, document: { ... } } or { nodes: { key: { document } } }
  if (root.nodes && typeof root.nodes === 'object') {
    for (const entry of Object.values(root.nodes as Record<string, unknown>)) {
      const node = asRecord(entry);
      const document = asRecord(node?.document);
      if (document) {
        return {
          document,
          images: asRecord(root.images) ?? {},
          ...(typeof root.name === 'string' ? { title: root.name } : {})
        };
      }
    }
  }
  const directDocument = asRecord(root.document);
  if (directDocument && typeof directDocument.type === 'string') {
    return {
      document: directDocument,
      images: asRecord(root.images) ?? {},
      ...(typeof root.name === 'string' ? { title: root.name } : {})
    };
  }
  if (typeof root.type === 'string') {
    return {
      document: { id: 'document', type: 'DOCUMENT', name: 'Document', children: [{ id: 'page-1', type: 'CANVAS', name: 'Page 1', children: [root] }] },
      images: asRecord(root.images) ?? {},
      ...(typeof root.name === 'string' ? { title: root.name } : {})
    };
  }
  return undefined;
}

/** Detect Figma plugin/REST/bridge JSON input (not native `.fig`). */
export async function detectFigma(input: Uint8Array): Promise<boolean> {
  const first = input.find((byte) => byte !== 0x20 && byte !== 0x0a && byte !== 0x0d && byte !== 0x09);
  if (first !== 0x7b && first !== 0x5b) return false;
  try {
    const parsed = JSON.parse(new TextDecoder('utf-8').decode(input)) as unknown;
    return unpackFigmaInput(parsed) !== undefined;
  } catch {
    return false;
  }
}

export async function importFigma(
  input: Uint8Array,
  options: ImportOptions = {}
): Promise<Result<ImportResult>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8').decode(input));
  } catch (error) {
    return failResult<ImportResult>([
      formatError(STAGE, 'FIGMA_JSON_INVALID', `Figma bridge JSON is not valid JSON: ${(error as Error).message}`)
    ]);
  }
  const unpacked = unpackFigmaInput(parsed);
  if (!unpacked) {
    return failResult<ImportResult>([
      formatError(STAGE, 'FIGMA_FORMAT_UNSUPPORTED', 'JSON is not a Figma bridge export or Figma REST/plugin node tree')
    ]);
  }
  const store = options.store ?? new MemoryAssetStore();
  const fileName = options.fileName ?? 'figma-bridge.json';
  const originalSha = sha256OfBytes(input);
  const originalStored = await store.put(input, 'application/json');
  const ctx: ImportCtx = {
    store,
    ids: new IdAllocator(),
    images: new Map(),
    imageAssets: [],
    unsupported: [],
    degraded: [],
    warnings: [],
    components: []
  };
  await prepareBridgeImages(ctx, unpacked.images);

  const doc = createUddDocument({
    format: 'figma',
    fileName,
    mime: MIME,
    sha256: originalSha,
    byteLength: input.byteLength,
    originalRef: originalSha,
    ...(unpacked.title ? { title: unpacked.title } : {}),
    importer: FIGMA_IMPORTER_ID,
    importerVersion: FIGMA_IMPORTER_VERSION,
    level: 'C'
  });
  doc.assets.blobs.push({
    id: ctx.ids.allocate('blob-original', 'blob'),
    name: fileName,
    mime: 'application/json',
    sha256: originalSha,
    byteLength: input.byteLength,
    kind: 'original'
  });

  const root = unpacked.document;
  const rootType = asString(root.type).toUpperCase();
  const canvases: JsonRecord[] = [];
  if (rootType === 'CANVAS') canvases.push(root);
  else if (rootType === 'DOCUMENT') {
    for (const child of asArray(root.children)) {
      const record = asRecord(child);
      if (record && asString(record.type).toUpperCase() === 'CANVAS') canvases.push(record);
    }
  }
  if (canvases.length === 0) {
    canvases.push({
      id: asString(root.id, 'page-1'),
      type: 'CANVAS',
      name: asString(root.name, 'Page 1'),
      children: rootType === 'DOCUMENT' || rootType === 'CANVAS' ? asArray(root.children) : [root]
    });
  }

  const pages = [];
  for (let pageIndex = 0; pageIndex < canvases.length; pageIndex += 1) {
    const canvas = canvases[pageIndex]!;
    const pageId = ctx.ids.allocate(asString(canvas.id) || `page-${pageIndex + 1}`, 'page');
    ctx.pageId = pageId;
    const children: UddNode[] = [];
    const canvasChildren = asArray(canvas.children);
    for (let index = 0; index < canvasChildren.length; index += 1) {
      const child = convertFigmaNode(
        canvasChildren[index],
        ctx,
        0,
        0,
        0,
        `pages/${pageIndex}/children/${index}`
      );
      if (child) children.push(child);
    }
    pages.push({
      id: pageId,
      name: asString(canvas.name, `Page ${pageIndex + 1}`),
      children,
      source: {
        format: 'figma' as const,
        ...(typeof canvas.id === 'string' ? { nativeId: canvas.id } : {}),
        rawRef: `pages/${pageIndex}`,
        dirty: false
      }
    });
  }
  doc.pages = pages;
  doc.assets.images = ctx.imageAssets;
  doc.components = ctx.components;
  doc.compatibility = {
    importer: FIGMA_IMPORTER_ID,
    importerVersion: FIGMA_IMPORTER_VERSION,
    level: 'C',
    unsupported: ctx.unsupported,
    degraded: ctx.degraded,
    notes: [
      'Figma bridge JSON input only; native .fig parsing/writing is not implemented.',
      'Bridge input comes from the bundled Figma plugin or Figma REST node JSON; real Figma execution is not verified here.',
      'Unsupported paints/effects/nodes are reported explicitly.'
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

// ---------------------------------------------------------------------------
// UDD -> Figma bridge JSON export
// ---------------------------------------------------------------------------

interface ExportCtx {
  document: UddDocument;
  store: AssetStore | undefined;
  images: Record<string, { mime: string; base64: string; width: number; height: number }>;
  errors: CgErrorShape[];
  warnings: Diagnostic[];
  degraded: UddDegradationRecord[];
}

function toFigmaPaint(fill: UddFill, ctx: ExportCtx, nodeId: string): Record<string, unknown> | undefined {
  if (fill.enabled === false) return undefined;
  if (fill.type === 'solid') {
    const color = cssToFigmaColor(fill.color);
    return {
      type: 'SOLID',
      visible: true,
      opacity: (fill.opacity ?? 1) * color.a,
      color: { r: color.r, g: color.g, b: color.b }
    };
  }
  if (fill.type === 'gradient') {
    const gradientType =
      fill.gradientType === 'radial'
        ? 'GRADIENT_RADIAL'
        : fill.gradientType === 'angular'
          ? 'GRADIENT_ANGULAR'
          : 'GRADIENT_LINEAR';
    const from = fill.from ?? { x: 0, y: 0.5 };
    const to = fill.to ?? { x: 1, y: 0.5 };
    return {
      type: gradientType,
      visible: true,
      opacity: fill.opacity ?? 1,
      gradientStops: fill.stops.map((stop) => ({
        position: stop.position,
        color: { ...cssToFigmaColor(stop.color), a: cssToFigmaColor(stop.color).a * (stop.opacity ?? 1) }
      })),
      gradientHandlePositions: [
        { x: from.x, y: from.y },
        { x: to.x, y: to.y },
        fill.third ?? { x: from.x - (to.y - from.y) / 2, y: from.y + (to.x - from.x) / 2 }
      ]
    };
  }
  if (fill.type === 'image') {
    if (!ctx.images[fill.assetId]) {
      ctx.errors.push(
        formatError(STAGE, 'FIGMA_EXPORT_IMAGE_MISSING', `Image asset "${fill.assetId}" is missing from bridge images`, {
          nodeId,
          assetId: fill.assetId
        })
      );
      return undefined;
    }
    return {
      type: 'IMAGE',
      visible: true,
      opacity: fill.opacity ?? 1,
      imageHash: fill.assetId,
      scaleMode: scaleModeFromFit(fill.fit)
    };
  }
  return undefined;
}

function toFigmaStroke(stroke: UddStroke, ctx: ExportCtx, nodeId: string): Record<string, unknown> | undefined {
  if (stroke.enabled === false) return undefined;
  const color = parseColor(stroke.color);
  if (!color) {
    ctx.degraded.push({
      feature: 'stroke.color',
      strategy: 'drop',
      message: `Invalid stroke color "${stroke.color}" was dropped`,
      nodeId
    });
    return undefined;
  }
  return {
    type: 'SOLID',
    visible: true,
    opacity: (stroke.opacity ?? 1) * color.a,
    color: { r: color.r / 255, g: color.g / 255, b: color.b / 255, a: 1 }
  };
}

function toFigmaEffects(node: UddNode, ctx: ExportCtx): Record<string, unknown>[] | undefined {
  const out: Record<string, unknown>[] = [];
  for (const effect of node.effects ?? []) {
    if (effect.enabled === false) continue;
    if (effect.type === 'shadow' || effect.type === 'inner-shadow') {
      const color = cssToFigmaColor(effect.color);
      out.push({
        type: effect.type === 'inner-shadow' ? 'INNER_SHADOW' : 'DROP_SHADOW',
        visible: true,
        radius: effect.blur,
        spread: effect.spread ?? 0,
        offset: { x: effect.x, y: effect.y },
        color: { ...color, a: color.a * (effect.opacity ?? 1) },
        opacity: effect.opacity ?? 1,
        blendMode: 'NORMAL'
      });
    } else if (effect.type === 'blur' || effect.type === 'background-blur') {
      out.push({
        type: effect.type === 'background-blur' ? 'BACKGROUND_BLUR' : 'LAYER_BLUR',
        visible: true,
        radius: effect.radius
      });
    } else {
      ctx.degraded.push({
        feature: `effect:${effect.type === 'unknown' ? effect.name : effect.type}`,
        strategy: 'drop',
        message: 'Unknown effect dropped during Figma bridge export',
        nodeId: node.id
      });
    }
  }
  return out.length > 0 ? out : undefined;
}

function figmaTextStyle(style: UddTextStyle | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (style?.fontFamily) {
    out.fontFamily = style.fontFamily;
    const weightName = (style.fontWeight ?? 400) >= 700 ? 'Bold' : (style.fontWeight ?? 400) >= 600 ? 'Semi Bold' :
      (style.fontWeight ?? 400) >= 500 ? 'Medium' : (style.fontWeight ?? 400) <= 300 ? 'Light' : 'Regular';
    out.fontName = { family: style.fontFamily, style: style.fontStyle === 'italic' ?
      (weightName === 'Regular' ? 'Italic' : `${weightName} Italic`) : weightName };
  }
  if (style?.fontSize) out.fontSize = style.fontSize;
  if (style?.fontWeight) out.fontWeight = style.fontWeight;
  if (style?.textAlign) {
    out.textAlignHorizontal =
      style.textAlign === 'center' ? 'CENTER' : style.textAlign === 'right' ? 'RIGHT' : style.textAlign === 'justify' ? 'JUSTIFIED' : 'LEFT';
  }
  if (style?.lineHeight !== undefined) {
    out.lineHeight = typeof style.lineHeight === 'number' ? { value: style.lineHeight, unit: 'PIXELS' } : style.lineHeight;
  }
  if (style?.letterSpacing !== undefined) {
    out.letterSpacing = { value: style.letterSpacing, unit: 'PIXELS' };
  }
  if (style?.textDecoration) {
    out.textDecoration = style.textDecoration === 'underline' ? 'UNDERLINE' : style.textDecoration === 'line-through' ? 'STRIKETHROUGH' : 'NONE';
  }
  if (style?.color) {
    // Figma 把文字颜色表达为节点的 SOLID fill，而不是 style 字段；
    // 这里同时写入 fills（见 convertUddNode 的 text 分支）与 style.color 以保证往返。
    out.color = style.color;
  }
  return out;
}

function shapePathData(node: UddNode): string | undefined {
  if (node.kind === 'shape') {
    if (node.shape.type === 'path' && node.shape.path) return node.shape.path;
    if (node.shape.type === 'polygon' && Array.isArray(node.shape.points) && node.shape.points.length >= 6) {
      const points = node.shape.points;
      const parts: string[] = [];
      for (let i = 0; i + 1 < points.length; i += 2) {
        parts.push(`${i === 0 ? 'M' : 'L'} ${points[i]} ${points[i + 1]}`);
      }
      if (node.shape.closed !== false) parts.push('Z');
      return parts.join(' ');
    }
    if (node.shape.type === 'line' && Array.isArray(node.shape.points) && node.shape.points.length >= 4) {
      return `M ${node.shape.points[0]} ${node.shape.points[1]} L ${node.shape.points[2]} ${node.shape.points[3]}`;
    }
  }
  if (node.kind === 'vector') {
    return node.vector.paths.map((path) => path.d).join(' ');
  }
  return undefined;
}

function collectImageAssetIds(document: UddDocument): Set<string> {
  const ids = new Set<string>();
  const walk = (node: UddNode): void => {
    if (node.kind === 'image') ids.add(node.image.assetId);
    for (const fill of node.fills ?? []) {
      if (fill.type === 'image') ids.add(fill.assetId);
    }
    for (const child of node.children ?? []) walk(child);
  };
  for (const page of document.pages) {
    for (const node of page.children) walk(node);
  }
  return ids;
}

function convertUddNode(
  node: UddNode,
  ctx: ExportCtx,
  parentX: number,
  parentY: number
): Record<string, unknown> | undefined {
  if (node.kind === 'opaque' || node.kind === 'canvas') {
    ctx.degraded.push({
      feature: node.kind,
      strategy: 'skip',
      message: `${node.kind} node skipped during Figma bridge export`,
      nodeId: node.id
    });
    ctx.warnings.push(
      formatError(STAGE, 'FIGMA_EXPORT_NODE_SKIPPED', `${node.kind} node "${node.name}" skipped`, {
        nodeId: node.id
      })
    );
    return undefined;
  }
  const frame = {
    x: node.frame.x - parentX,
    y: node.frame.y - parentY,
    width: node.frame.width,
    height: node.frame.height
  };
  const fills = (node.fills ?? [])
    .map((fill) => toFigmaPaint(fill, ctx, node.id))
    .filter((paint): paint is Record<string, unknown> => paint !== undefined);
  const strokes = (node.strokes ?? [])
    .map((stroke) => toFigmaStroke(stroke, ctx, node.id))
    .filter((paint): paint is Record<string, unknown> => paint !== undefined);
  const effects = toFigmaEffects(node, ctx);
  const base: Record<string, unknown> = {
    id: node.id,
    name: node.name,
    x: frame.x,
    y: frame.y,
    width: frame.width,
    height: frame.height,
    visible: node.visible,
    locked: node.locked,
    opacity: node.opacity,
    ...(node.blendMode ? { blendMode: figmaBlendUppercase(node.blendMode) } : {}),
    ...(node.transform?.rotation ? { rotation: node.transform.rotation } : {}),
    ...(fills.length > 0 ? { fills } : {}),
    ...(strokes.length > 0
      ? {
          strokes,
          strokeWeight: strokes.length > 0 ? node.strokes?.[0]?.width ?? 1 : 1,
          strokeAlign: (node.strokes?.[0]?.position === 'inside'
            ? 'INSIDE'
            : node.strokes?.[0]?.position === 'outside'
              ? 'OUTSIDE'
              : 'CENTER')
        }
      : {}),
    ...(effects ? { effects } : {}),
    ...(node.cornerRadius !== undefined ? { cornerRadius: node.cornerRadius } : {})
  };

  if (node.kind === 'frame') {
    return {
      ...base,
      type: 'FRAME',
      clipsContent: Boolean(node.clipsContent),
      children: (node.children ?? [])
        .map((child) => convertUddNode(child, ctx, node.frame.x, node.frame.y))
        .filter((child): child is Record<string, unknown> => child !== undefined)
    };
  }
  if (node.kind === 'group') {
    return {
      ...base,
      type: 'GROUP',
      children: (node.children ?? [])
        .map((child) => convertUddNode(child, ctx, node.frame.x, node.frame.y))
        .filter((child): child is Record<string, unknown> => child !== undefined)
    };
  }
  if (node.kind === 'component') {
    return {
      ...base,
      type: 'COMPONENT',
      componentKey: node.component.symbolId ?? node.component.componentId ?? node.id,
      children: (node.children ?? [])
        .map((child) => convertUddNode(child, ctx, node.frame.x, node.frame.y))
        .filter((child): child is Record<string, unknown> => child !== undefined)
    };
  }
  if (node.kind === 'instance') {
    return {
      ...base,
      type: 'INSTANCE',
      componentId: node.instance.symbolId ?? node.instance.componentId,
      ...(node.instance.overrides ? { overrides: node.instance.overrides } : {})
    };
  }
  if (node.kind === 'mask') {
    return { ...base, type: 'RECTANGLE', isMask: true };
  }
  if (node.kind === 'shape') {
    if (node.shape.type === 'rectangle' || node.shape.type === 'unknown') {
      return { ...base, type: 'RECTANGLE' };
    }
    if (node.shape.type === 'ellipse') return { ...base, type: 'ELLIPSE' };
    const path = shapePathData(node);
    if (path) {
      return {
        ...base,
        type: 'VECTOR',
        vectorPaths: [{ windingRule: node.shape.type === 'polygon' ? 'NONZERO' : 'NONZERO', data: path }]
      };
    }
    ctx.degraded.push({
      feature: `shape:${node.shape.type}`,
      strategy: 'rectangle-fallback',
      message: `Shape "${node.name}" exported as rectangle in Figma bridge`,
      nodeId: node.id
    });
    return { ...base, type: 'RECTANGLE' };
  }
  if (node.kind === 'vector') {
    return {
      ...base,
      type: 'VECTOR',
      vectorPaths: node.vector.paths.map((path) => ({
        windingRule: path.fillRule === 'evenodd' ? 'EVENODD' : 'NONZERO',
        data: path.d
      }))
    };
  }
  if (node.kind === 'text') {
    const runs = node.text.runs.length > 0 ? node.text.runs : [{ text: '' }];
    const characters = runs.map((run) => run.text).join('');
    const firstStyle = runs[0]?.style;
    const style = figmaTextStyle(firstStyle);
    // 文字颜色在 UDD 里位于 run.style.color，而 Figma 表达为节点的 SOLID fill。
    // 若节点自身没有 fills，则用首个 run 的颜色补一个 SOLID paint，避免导出后颜色丢失。
    const hasSolidFill = fills.some((paint) => paint.type === 'SOLID');
    const textColor = firstStyle?.color;
    const textFills =
      !hasSolidFill && textColor
        ? [{ type: 'SOLID', visible: true, opacity: 1, color: cssToFigmaColor(textColor) }]
        : fills;
    const differing = runs.some((run, index) => index > 0 && JSON.stringify(run.style) !== JSON.stringify(firstStyle));
    return {
      ...base,
      type: 'TEXT',
      characters,
      ...style,
      ...(textFills.length > 0 ? { fills: textFills } : {}),
      ...(differing
        ? {
            styledTextSegments: runs.map((run) => ({
              characters: run.text,
              style: figmaTextStyle(run.style),
              ...(run.style?.color
                ? { fills: [{ type: 'SOLID', visible: true, opacity: 1, color: cssToFigmaColor(run.style.color) }] }
                : {})
            }))
          }
        : {})
    };
  }
  if (node.kind === 'image') {
    if (!ctx.images[node.image.assetId]) {
      ctx.errors.push(
        formatError(STAGE, 'FIGMA_EXPORT_IMAGE_MISSING', `Image asset "${node.image.assetId}" is missing`, {
          nodeId: node.id,
          assetId: node.image.assetId
        })
      );
      return undefined;
    }
    return {
      ...base,
      type: 'RECTANGLE',
      fills: [
        {
          type: 'IMAGE',
          visible: true,
          imageHash: node.image.assetId,
          scaleMode: scaleModeFromFit(node.image.fit)
        },
        ...fills
      ]
    };
  }
  return undefined;
}

export async function exportFigmaBridge(
  document: UddDocument,
  options: ExportOptions = {}
): Promise<Result<ExportResult>> {
  const validation = validateUddDocument(document);
  if (!validation.ok) return failResult<ExportResult>(validation.errors, validation.warnings);
  const fileName = options.fileName ?? 'design.figma.json';
  const ctx: ExportCtx = {
    document,
    store: options.assets,
    images: {},
    errors: [],
    warnings: [...validation.warnings],
    degraded: []
  };
  const imageAssetIds = collectImageAssetIds(document);
  if (imageAssetIds.size > 0) {
    if (!options.assets) {
      return failResult<ExportResult>(
        [
          formatError(STAGE, 'FIGMA_EXPORT_ASSETS_REQUIRED', 'Figma bridge export requires an AssetStore for images', {
            suggestion: 'Pass the AssetStore returned by import'
          })
        ],
        ctx.warnings
      );
    }
    for (const assetId of imageAssetIds) {
      const asset = document.assets.images.find((item) => item.id === assetId);
      if (!asset) {
        ctx.errors.push(
          formatError(STAGE, 'FIGMA_EXPORT_ASSET_NOT_FOUND', `Image asset "${assetId}" does not exist`, { assetId })
        );
        continue;
      }
      const stored = await options.assets.get(asset.sha256);
      if (!stored) {
        ctx.errors.push(
          formatError(STAGE, 'FIGMA_EXPORT_ASSET_MISSING', `Image bytes for asset "${assetId}" are missing`, {
            assetId,
            path: asset.sha256
          })
        );
        continue;
      }
      ctx.images[assetId] = {
        mime: asset.mime,
        base64: bytesToBase64(stored.bytes),
        width: asset.width ?? 1,
        height: asset.height ?? 1
      };
    }
  }
  if (ctx.errors.length > 0) return failResult<ExportResult>(ctx.errors, ctx.warnings);

  const pages = document.pages.map((page) => ({
    id: page.id,
    name: page.name,
    type: 'CANVAS',
    children: page.children
      .map((node) => convertUddNode(node, ctx, 0, 0))
      .filter((node): node is Record<string, unknown> => node !== undefined)
  }));
  if (ctx.errors.length > 0) return failResult<ExportResult>(ctx.errors, ctx.warnings);

  const payload = {
    format: FIGMA_BRIDGE_FORMAT,
    version: FIGMA_BRIDGE_VERSION,
    name: document.meta.title ?? document.source.fileName,
    generatedBy: `@canvas-gui/formats-figma@${FIGMA_IMPORTER_VERSION}`,
    images: ctx.images,
    document: {
      id: `document-${document.source.sha256.slice(0, 8)}`,
      name: document.meta.title ?? document.source.fileName,
      type: 'DOCUMENT',
      children: pages
    }
  };
  const bytes = new TextEncoder().encode(`${JSON.stringify(payload, null, 2)}\n`);
  return okResult<ExportResult>(
    {
      bytes,
      fileName,
      mime: MIME,
      warnings: ctx.warnings,
      degraded: ctx.degraded
    },
    ctx.warnings
  );
}

export const figmaImporter = {
  id: FIGMA_IMPORTER_ID,
  version: FIGMA_IMPORTER_VERSION,
  format: 'figma',
  mime: MIME,
  capability: {
    format: 'figma',
    read: 'partial' as const,
    write: 'partial' as const,
    fidelity: 'C' as const,
    requiresOfficialClient: true,
    notes: [
      'Bridge JSON only: accepts bundled-plugin export or Figma REST/plugin node JSON; native .fig is not parsed or written.',
      'Figma -> UDD is structured for common nodes/paints/text/effects; masks/boolean ops/components/instances are metadata or approximations.',
      'UDD -> Figma produces bridge JSON for the bundled plugin; actual Figma execution requires the official Figma client/plugin.'
    ]
  },
  detect: detectFigma,
  import: importFigma
} as const;

export const figmaExporter = {
  id: FIGMA_IMPORTER_ID,
  version: FIGMA_IMPORTER_VERSION,
  format: 'figma',
  capability: {
    format: 'figma',
    read: 'partial' as const,
    write: 'partial' as const,
    fidelity: 'C' as const,
    requiresOfficialClient: true,
    notes: [
      'Writes Figma bridge JSON for the bundled plugin, not a native .fig file.',
      'Images are embedded as base64 for plugin import.',
      'Real Figma import/export verification is pending the official client.'
    ]
  },
  export: exportFigmaBridge
} as const;

export { bytesToBase64, base64ToBytes };
