/**
 * Scene（`.cgpkg`）→ UDD 导入适配器。
 *
 * `.cgpkg` 是本项目自己的包格式，转换编排此前只接受 PSD/Sketch/Figma，
 * 这里补上"自家格式 → 统一文档模型"这一环，使 cgpkg 也能导出为设计格式。
 *
 * 映射原则：
 *   - 能结构化表达的一律结构化（文字保持可编辑、矩形保持矢量、组保持层级）；
 *   - 表达不了的（SVG 装饰、Canvas 程序化绘制、多层叠加的 CSS 渐变）通过
 *     `rasterize` 钩子栅格化为图片图层，并记录降级——不静默丢失；
 *   - 没有任何输入脚本被本模块执行；Canvas/SVG 的栅格化由调用方决定是否执行。
 *
 * 纯函数、浏览器/Worker 安全：不做文件 IO，不访问 DOM。
 */

import { failResult, okResult, type CgErrorShape, type Result } from '@canvas-gui/core/schema';
import { readPngSize, type PackageContents } from '@canvas-gui/core/package/browser';
import { parseColor, preferredFontFamily, readFontNames } from '@canvas-gui/formats-shared';
import {
  MemoryAssetStore,
  createUddDocument,
  textPreviewSignature,
  type AssetStore,
  type UddDegradationRecord,
  type UddEffect,
  type UddDocument,
  type UddFill,
  type UddFontAsset,
  type UddImageAsset,
  type UddNode,
  type UddStroke,
  type UddTextStroke,
  type UddUnsupportedFeature
} from '@canvas-gui/document';
import { flattenNodes, toCssPropertyName, type Frame, type SceneNode, type StyleMap } from '@canvas-gui/core/schema';

const STAGE = 'format.cgpkg.import';

/** 单个节点的栅格化请求：调用方返回 PNG 字节，或 undefined 表示放弃。 */
export interface RasterizeRequest {
  node: SceneNode;
  /** 节点在页面中的绝对框。 */
  frame: Frame;
  width: number;
  height: number;
  /** Transparent space around the node for effects extending beyond its frame. */
  padding?: number;
  /** Editable text previews must include the node rotation in the bitmap. */
  textPreview?: boolean;
}

export type SceneRasterizer = (
  request: RasterizeRequest
) => Promise<Uint8Array | undefined>;

export interface ImportSceneOptions {
  fileName: string;
  sha256: string;
  byteLength: number;
  store?: AssetStore;
  /**
   * 栅格化钩子。缺省时无法结构化的节点会被记为不支持并跳过（不产出图层），
   * 这样浏览器/Worker 等没有渲染后端的环境也不会假装转换成功。
   */
  rasterize?: SceneRasterizer;
  /**
   * 把文字节点栅格化为图片图层，而不是导出为可编辑文本层。
   *
   * PSD/Sketch 的文本层**无法内嵌字体**，接收方没装同名字体时文字会整体消失或被替换。
   * 需要"对方打开即正常显示"时开启此项：文字以像素形式交付，版式与原文件一致，
   * 代价是目标文件里不能再编辑文字。默认关闭（保留可编辑性）。
   */
  rasterizeText?: boolean;
  /** Render a bitmap preview alongside editable text for PSD consumers. */
  textPreviews?: boolean;
  /**
   * Optional rasterizer used only for editable text preview bitmaps (`preview === true`),
   * leaving non-text nodes untouched by `options.rasterize` rules.
   */
  textPreviewRasterizer?: SceneRasterizer;
}

export interface ImportSceneResult {
  document: UddDocument;
  assets: AssetStore;
  unsupported: UddUnsupportedFeature[];
  degraded: UddDegradationRecord[];
  warnings: CgErrorShape[];
}

function finite(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/** Match the same camelCase and kebab-case declarations accepted by the compiler. */
function normalizeStyle(style: StyleMap | undefined): StyleMap {
  const normalized: StyleMap = {};
  for (const [key, value] of Object.entries(style ?? {})) {
    const css = toCssPropertyName(key);
    const name = css.startsWith('--') ? css : css.replace(/-([a-z])/g, (_, char: string) => char.toUpperCase());
    normalized[name] = value;
  }
  return normalized;
}

function resolveStyleVariables(style: StyleMap, inherited: Record<string, string>): { style: StyleMap; variables: Record<string, string> } {
  const variables = { ...inherited };
  for (const [key, value] of Object.entries(style)) if (key.startsWith('--')) variables[key] = String(value);
  const resolved: StyleMap = {};
  for (const [key, value] of Object.entries(style)) {
    if (typeof value !== 'string' || key.startsWith('--')) { resolved[key] = value; continue; }
    let current = value;
    for (let pass = 0; pass < 12; pass += 1) {
      const next = current.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*))?\)/g,
        (match, name: string, fallback: string | undefined) => variables[name] ?? fallback?.trim() ?? match);
      if (next === current) break;
      current = next;
    }
    resolved[key] = current;
  }
  return { style: resolved, variables };
}

function splitCssLayers(value: string): string[] {
  const layers: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] === '(') depth += 1;
    else if (value[index] === ')') depth -= 1;
    else if (value[index] === ',' && depth === 0) {
      layers.push(value.slice(start, index).trim());
      start = index + 1;
    }
  }
  layers.push(value.slice(start).trim());
  return layers.filter(Boolean);
}

function safeId(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9_-]/g, '-').replace(/^-+|-+$/g, '');
  return cleaned.length > 0 ? cleaned : 'node';
}

/** 解析 `linear-gradient(<angle>, <stop>, ...)`，仅支持单层线性渐变。 */
function parseLinearGradient(value: string): UddFill | undefined {
  const match = /linear-gradient\(([\s\S]*)\)\s*$/.exec(value.trim());
  if (!match) return undefined;
  const body = match[1]!;
  // 顶层逗号切分（括号内的逗号属于颜色函数）。
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of body) {
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (char === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  if (current.trim() !== '') parts.push(current.trim());
  if (parts.length < 2) return undefined;

  let angle = 180;
  let stopParts = parts;
  const first = parts[0]!;
  if (/^-?[\d.]+deg$/.test(first)) {
    angle = Number.parseFloat(first);
    stopParts = parts.slice(1);
  } else if (first === 'to bottom') {
    angle = 180;
    stopParts = parts.slice(1);
  } else if (first === 'to top') {
    angle = 0;
    stopParts = parts.slice(1);
  } else if (first === 'to right') {
    angle = 90;
    stopParts = parts.slice(1);
  } else if (first === 'to left') {
    angle = 270;
    stopParts = parts.slice(1);
  }
  if (stopParts.length < 2) return undefined;

  const stops: { position: number; color: string }[] = [];
  for (const part of stopParts) {
    const stopMatch = /^(.*?)(?:\s+(-?[\d.]+)%)?$/.exec(part.trim());
    if (!stopMatch) return undefined;
    const color = stopMatch[1]!.trim();
    if (!parseColor(color)) return undefined;
    const position = stopMatch[2] !== undefined ? clamp01(Number.parseFloat(stopMatch[2]) / 100) : undefined;
    stops.push({ position: position ?? -1, color });
  }
  // 补齐缺省位置：首尾固定 0/1，中间均分。
  if (stops[0]!.position < 0) stops[0]!.position = 0;
  if (stops[stops.length - 1]!.position < 0) stops[stops.length - 1]!.position = 1;
  for (let i = 1; i < stops.length - 1; i += 1) {
    if (stops[i]!.position < 0) stops[i]!.position = i / (stops.length - 1);
  }
  // CSS 角度（0deg 朝上、顺时针）转成 from/to 方向向量。
  const rad = ((angle - 90) * Math.PI) / 180;
  const dx = Math.cos(rad) / 2;
  const dy = Math.sin(rad) / 2;
  return {
    type: 'gradient',
    gradientType: 'linear',
    from: { x: 0.5 - dx, y: 0.5 - dy },
    to: { x: 0.5 + dx, y: 0.5 + dy },
    stops
  };
}

/** Keep an opaque bottom gradient when a layered CSS background cannot be rendered. */
function opaqueBaseGradient(style: StyleMap | undefined): UddFill | undefined {
  if (typeof style?.background !== 'string') return undefined;
  const background = style.background.trim();
  let depth = 0;
  let lastSeparator = -1;
  for (let i = 0; i < background.length; i += 1) {
    const char = background[i];
    if (char === '(') depth += 1;
    else if (char === ')') depth -= 1;
    else if (char === ',' && depth === 0) lastSeparator = i;
  }
  if (lastSeparator < 0) return undefined;
  const fill = parseLinearGradient(background.slice(lastSeparator + 1).trim());
  if (!fill || fill.type !== 'gradient' || !fill.stops.every((stop) => parseColor(stop.color)?.a === 1)) {
    return undefined;
  }
  return fill;
}

/** 判断 style 能否结构化表达为填充；不能则需要栅格化。 */
function fillsFromStyle(style: StyleMap | undefined): { fills: UddFill[] } | { raster: true; reason: string } {
  const fills: UddFill[] = [];
  const background = typeof style?.background === 'string' ? style.background.trim() : '';
  const backgroundColor = typeof style?.backgroundColor === 'string' ? style.backgroundColor.trim() : '';
  const backgroundImage = typeof style?.backgroundImage === 'string' ? style.backgroundImage.trim() : '';
  if (backgroundColor && !parseColor(backgroundColor)) return { raster: true, reason: 'unparsable-css-background-color' };
  if (backgroundImage && backgroundImage !== 'none') {
    if (splitCssLayers(backgroundImage).length > 1 || /radial-gradient\(|conic-gradient\(|url\(/i.test(backgroundImage)) {
      return { raster: true, reason: 'unsupported-css-background-image' };
    }
    const gradient = parseLinearGradient(backgroundImage);
    if (!gradient) return { raster: true, reason: 'unparsable-css-background-image' };
    if (backgroundColor && parseColor(backgroundColor)?.a !== 0) {
      return { raster: true, reason: 'layered-css-background' };
    }
    return { fills: [gradient] };
  }

  if (background !== '') {
    if (parseColor(background)) return { fills: [{ type: 'solid', color: background }] };
    // 多层渐变、径向渐变、url() 图片都无法映射到单个 PSD 填充。
    const gradientCount = (background.match(/-gradient\(/g) ?? []).length;
    if (gradientCount > 1) return { raster: true, reason: 'stacked-css-gradients' };
    if (/radial-gradient\(|conic-gradient\(|url\(/i.test(background)) {
      return { raster: true, reason: 'unsupported-css-background' };
    }
    const gradient = parseLinearGradient(background);
    if (!gradient) return { raster: true, reason: 'unparsable-css-background' };
    fills.push(gradient);
  }
  if (backgroundColor !== '') fills.push({ type: 'solid', color: backgroundColor });
  if (fills.length === 0) return { fills: [] };
  return { fills };
}

function shadowEffects(value: unknown): UddEffect[] | undefined {
  if (typeof value !== 'string' || value.trim() === '' || value.trim() === 'none') return [];
  const effects: UddEffect[] = [];
  for (const layer of splitCssLayers(value)) {
    const inset = /\binset\b/i.test(layer);
    let rest = layer.replace(/\binset\b/gi, '').trim();
    const colorMatch = rest.match(/(?:rgba?\([^)]*\)|#[\da-f]{3,8}\b|\b(?:transparent|black|white)\b)/i);
    const color = colorMatch?.[0] ?? 'black';
    if (colorMatch) rest = rest.replace(colorMatch[0], '').trim();
    const lengths = rest.split(/\s+/);
    if (lengths.length < 2 || lengths.length > 4 || lengths.some((part) => !/^(?:-?[\d.]+px|0)$/.test(part))) return undefined;
    const [x = 0, y = 0, blur = 0, spread = 0] = lengths.map((part) => Number.parseFloat(part));
    if (blur < 0) return undefined;
    effects.push({ type: inset ? 'inner-shadow' : 'shadow', x, y, blur, spread, color, blendMode: 'normal' });
  }
  return effects;
}

function shadowPadding(effects: UddEffect[] | undefined): number {
  return Math.ceil(Math.max(0, ...(effects ?? []).map((effect) =>
    effect.type === 'shadow' || effect.type === 'inner-shadow'
      ? 3 * effect.blur + Math.abs(effect.spread ?? 0) + Math.max(Math.abs(effect.x), Math.abs(effect.y))
      : 0
  )));
}

function textPreviewStyle(style: StyleMap, fallbackColor: string | undefined): StyleMap {
  const preview: StyleMap = { ...style };
  for (const key of [
    'filter',
    'textShadow',
    'backgroundImage',
    'background',
    'backgroundClip',
    'WebkitBackgroundClip',
    'WebkitTextFillColor',
    'webkitTextFillColor',
    'WebkitTextStroke',
    'WebkitTextStrokeWidth',
    'WebkitTextStrokeColor',
    'webkitTextStroke',
    'webkitTextStrokeWidth',
    'webkitTextStrokeColor',
    'textStroke'
  ]) {
    delete preview[key];
  }
  if (fallbackColor !== undefined) preview.color = fallbackColor;
  return preview;
}

function isTransparentCssColor(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim().toLowerCase();
  if (trimmed === 'transparent') return true;
  const parsed = parseColor(trimmed);
  return parsed !== undefined && parsed.a <= 0.001;
}

function parseTextShadowEffects(value: unknown): { effects: UddEffect[]; valid: boolean } {
  if (typeof value !== 'string' || value.trim() === '' || value.trim().toLowerCase() === 'none') {
    return { effects: [], valid: true };
  }
  const effects = shadowEffects(value);
  return effects ? { effects, valid: true } : { effects: [], valid: false };
}

function parseFilterDropShadows(value: unknown): { effects: UddEffect[]; unsupported: boolean } {
  if (typeof value !== 'string' || value.trim() === '' || value.trim().toLowerCase() === 'none') {
    return { effects: [], unsupported: false };
  }
  const source = value.trim();
  const rawEffects: UddEffect[] = [];
  let unsupported = false;
  let index = 0;
  while (index < source.length) {
    while (index < source.length && /\s/.test(source[index]!)) index += 1;
    const start = index;
    while (index < source.length && /[\w-]/.test(source[index]!)) index += 1;
    const name = source.slice(start, index);
    if (!name || source[index] !== '(') {
      unsupported = true;
      break;
    }
    const begin = index + 1;
    let depth = 1;
    index += 1;
    while (index < source.length && depth > 0) {
      if (source[index] === '(') depth += 1;
      else if (source[index] === ')') depth -= 1;
      index += 1;
    }
    if (depth !== 0) {
      unsupported = true;
      break;
    }
    const argument = source.slice(begin, index - 1).trim();
    if (name.toLowerCase() !== 'drop-shadow') {
      unsupported = true;
      continue;
    }
    const parsed = shadowEffects(argument);
    if (!parsed) unsupported = true;
    else rawEffects.push(...parsed);
  }
  // CSS drop-shadow filters chain: each shadow is cast from the previous result
  // (including its shadows). Expand the chain into independent shadow copies so
  // Photoshop's multiple Drop Shadow effects reproduce the stacked extrusion.
  const effects: UddEffect[] = [];
  let silhouette: { x: number; y: number }[] = [{ x: 0, y: 0 }];
  const seen = new Set(['0,0']);
  for (const effect of rawEffects) {
    if (effect.type !== 'shadow' && effect.type !== 'inner-shadow') {
      effects.push(effect);
      continue;
    }
    const parsedColor = parseColor(effect.color);
    const blur = effect.blur ?? 0;
    const alpha = parsedColor?.a ?? 1;
    if (effect.type === 'shadow' && blur <= 0 && alpha >= 0.999) {
      const additions: { x: number; y: number }[] = [];
      for (const point of silhouette) {
        const nx = effect.x + point.x;
        const ny = effect.y + point.y;
        const key = `${Number(nx.toFixed(3))},${Number(ny.toFixed(3))}`;
        if (seen.has(key)) continue;
        seen.add(key);
        additions.push({ x: nx, y: ny });
      }
      for (const point of additions) effects.push({ ...effect, x: point.x, y: point.y });
      silhouette = [...silhouette, ...additions];
    } else {
      const extent = effect.y >= 0
        ? Math.max(0, ...silhouette.map((point) => point.y))
        : Math.min(0, ...silhouette.map((point) => point.y));
      effects.push({ ...effect, y: effect.y + extent });
    }
  }
  return { effects, unsupported };
}

function textClipFlag(style: StyleMap): boolean {
  return (
    (typeof style.backgroundClip === 'string' && /text/i.test(style.backgroundClip)) ||
    (typeof style.WebkitBackgroundClip === 'string' && /text/i.test(style.WebkitBackgroundClip))
  );
}

function parseTextGradientFill(style: StyleMap): Extract<UddFill, { type: 'gradient' }> | undefined {
  if (!textClipFlag(style)) return undefined;
  const fillColor = style.WebkitTextFillColor ?? style.webkitTextFillColor ?? style.color;
  if (!isTransparentCssColor(fillColor)) return undefined;
  const image =
    typeof style.backgroundImage === 'string' && style.backgroundImage.trim() !== 'none'
      ? style.backgroundImage.trim()
      : typeof style.background === 'string'
        ? style.background.trim()
        : '';
  if (!image || splitCssLayers(image).length !== 1 || !/linear-gradient\(/i.test(image)) return undefined;
  const gradient = parseLinearGradient(image);
  return gradient && gradient.type === 'gradient' ? gradient : undefined;
}

function parseTextStrokeStyle(style: StyleMap): { stroke?: UddTextStroke; valid: boolean } {
  const shorthandRaw = style.WebkitTextStroke ?? style.webkitTextStroke ?? style.textStroke;
  const shorthand = typeof shorthandRaw === 'string' ? shorthandRaw.trim() : '';
  let width = parsePx(style.WebkitTextStrokeWidth ?? style.webkitTextStrokeWidth);
  let color =
    typeof style.WebkitTextStrokeColor === 'string'
      ? style.WebkitTextStrokeColor.trim()
      : typeof style.webkitTextStrokeColor === 'string'
        ? style.webkitTextStrokeColor.trim()
        : undefined;
  const hasShorthand = shorthand !== '' && shorthand.toLowerCase() !== 'none';
  if (hasShorthand) {
    for (const token of shorthand.split(/\s+/)) {
      const px = parsePx(token);
      if (px !== undefined) {
        width ??= px;
        continue;
      }
      if (parseColor(token)) {
        color ??= token;
        continue;
      }
      return { valid: false };
    }
  }
  if (!hasShorthand && width === undefined && color === undefined) return { valid: true };
  width ??= 0;
  if (width <= 0) return { valid: true };
  if (!color && typeof style.color === 'string') color = style.color.trim();
  if (!color || !parseColor(color)) return { valid: false };
  return { stroke: { color, width, position: 'center' }, valid: true };
}

function unsupportedTextStyleReason(
  style: StyleMap,
  status: { gradient: boolean; shadowsValid: boolean; filterUnsupported: boolean; strokeValid: boolean }
): string | undefined {
  const backgroundImage =
    typeof style.backgroundImage === 'string' && style.backgroundImage.trim() !== '' && style.backgroundImage.trim() !== 'none'
      ? style.backgroundImage.trim()
      : '';
  const background = typeof style.background === 'string' ? style.background.trim() : '';
  if ((backgroundImage !== '' || background !== '') && !status.gradient) {
    return textClipFlag(style) ? 'text-gradient' : 'text-background';
  }
  if (!status.shadowsValid) return 'text-shadow';
  if (status.filterUnsupported) return 'filter';
  if (!status.strokeValid) return 'text-stroke';
  const fill = style.WebkitTextFillColor ?? style.webkitTextFillColor;
  if (isTransparentCssColor(fill) && !status.gradient) return 'text-fill';
  const writingMode = typeof style.writingMode === 'string' ? style.writingMode.trim() : '';
  if (writingMode !== '' && !/^(horizontal-tb|horizontal|normal|initial|inherit|unset|revert)$/i.test(writingMode)) {
    return 'writing-mode';
  }
  return undefined;
}

function strokeFromStyle(style: StyleMap): UddStroke | undefined {
  let width = parsePx(style.borderWidth);
  let color = typeof style.borderColor === 'string' ? style.borderColor : undefined;
  let kind = typeof style.borderStyle === 'string' ? style.borderStyle : 'solid';
  if (typeof style.border === 'string') {
    const match = /^(\d*\.?\d+)px\s+(solid|dashed|dotted)\s+(.+)$/i.exec(style.border.trim());
    if (match) {
      width ??= Number(match[1]);
      color ??= match[3];
      if (style.borderStyle === undefined) kind = match[2]!.toLowerCase();
    }
  }
  if (!width || width < 0 || !color || !parseColor(color) || !['solid', 'dashed', 'dotted'].includes(kind)) return undefined;
  return { width, color, ...(kind === 'dashed' ? { dash: [width * 3, width * 3] } :
    kind === 'dotted' ? { dash: [width, width] } : {}) };
}

function radiusFromStyle(value: unknown): number | [number, number, number, number] | undefined {
  if (typeof value === 'number') return value >= 0 ? value : undefined;
  if (typeof value !== 'string') return undefined;
  const parts = value.trim().split(/\s+/).map(part => part === '0' ? 0 : parsePx(part));
  if (parts.length < 1 || parts.length > 4 || parts.some((part) => part === undefined || part < 0)) return undefined;
  const [a, b = a, c = a, d = b] = parts as number[];
  if (parts.length === 1) return a;
  return [a!, b!, c!, d!];
}

const borderKeys = ['border', 'borderWidth', 'borderStyle', 'borderColor', 'borderRadius'];

/** The CSS border surrounds the text box. WebkitTextStroke still applies to the glyphs. */
function textBoxBorder(style: StyleMap) {
  const keys = Object.keys(style).filter(key => /^border(?:[A-Z]|$)/.test(key));
  if (!keys.some(key => !key.endsWith('Radius'))) return;
  if (keys.some(key => !borderKeys.includes(key))) return 'complex';
  const shorthand = String(style.border ?? '').trim();
  const kind = String(style.borderStyle ?? shorthand.match(/\b(solid|dashed|dotted|none|hidden)\b/i)?.[1] ?? '').toLowerCase();
  if (kind === 'none' || kind === 'hidden' || /^(0|0px)$/.test(shorthand) ||
      style.borderWidth === '0' || parsePx(style.borderWidth) === 0) return 'none';
  const parts = shorthand.replace(/\b(solid|dashed|dotted)\b/i, '').trim();
  const width = parts.match(/(?:^|\s)(\d*\.?\d+px|0)(?=\s|$)/i)?.[1];
  if (style.borderWidth === undefined && (width === '0' || parsePx(width) === 0)) return 'none';
  const color = String(style.borderColor ?? ((width ? parts.replace(width, '') : parts).trim() || 'currentColor'));
  const stroke = strokeFromStyle({
    borderWidth: style.borderWidth ?? width ?? '3px',
    borderStyle: kind,
    borderColor: color.toLowerCase() === 'currentcolor' ? style.color ?? '#000000' : color
  });
  const radius = radiusFromStyle(style.borderRadius);
  if (!stroke || (style.borderRadius !== undefined && radius === undefined)) return 'complex';
  // Chromium uses shorter segments for thicker dashed borders. A zero-length dash
  // with round caps produces a dot with the same diameter as the stroke width.
  if (kind === 'dashed' && stroke.width >= 3) stroke.dash = [1.5 * stroke.width, 1.5 * stroke.width];
  if (kind === 'dotted') stroke.dash = [0, 2 * stroke.width];
  return { stroke, radius };
}

function parsePx(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return undefined;
  const match = /^(-?[\d.]+)px$/.exec(value.trim());
  return match ? Number.parseFloat(match[1]!) : undefined;
}

function parseStyleNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return undefined;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function textLineHeight(value: unknown, fontSize: unknown): number | undefined {
  const px = parsePx(value);
  if (typeof value === 'string' && value.trim().endsWith('px')) return px;
  const ratio = typeof value === 'number' ? value : typeof value === 'string' && /^\d*\.?\d+$/.test(value.trim()) ? Number(value) : undefined;
  const size = parsePx(fontSize) ?? 16;
  return ratio !== undefined && ratio >= 0 ? ratio * size : undefined;
}

function textAlignOf(value: unknown): 'left' | 'center' | 'right' | 'justify' | undefined {
  if (value === 'left' || value === 'center' || value === 'right' || value === 'justify') return value;
  return undefined;
}

function verticalAlignOf(value: unknown): 'top' | 'center' | 'bottom' | undefined {
  if (value === 'top' || value === 'center' || value === 'bottom') return value;
  return undefined;
}

function textDecorationOf(value: unknown): 'none' | 'underline' | 'line-through' | undefined {
  if (typeof value !== 'string') return undefined;
  if (value.includes('underline')) return 'underline';
  if (value.includes('line-through')) return 'line-through';
  return undefined;
}

/** `.cgpkg` 的 text 节点用 `fontAsset` 引用字体；UDD 需要真实族名。 */
/**
 * 解析文字节点引用的字体。
 *
 * `resolved` 是以字体文件 name 表为准的映射（见 importSceneToUdd 的字体登记）：
 * 文本层必须引用真实族名，否则下游按名字匹配字体时会失配。
 */
function fontFamilyOf(
  node: SceneNode,
  contents: PackageContents,
  resolved?: Map<string, { family: string; weight?: number }>
): { family?: string; weight?: number } {
  const fontAssetId = (node as { fontAsset?: string }).fontAsset;
  if (!fontAssetId) return {};
  const mapped = resolved?.get(fontAssetId);
  if (mapped) return { family: mapped.family, weight: mapped.weight };
  const asset = (contents.scene.assets?.fonts ?? []).find((font) => font.id === fontAssetId);
  if (!asset) return {};
  return { family: asset.family, weight: asset.weight };
}

export async function importSceneToUdd(
  contents: PackageContents,
  options: ImportSceneOptions
): Promise<Result<ImportSceneResult>> {
  const scene = contents.scene;
  if (!scene || !scene.root) {
    return failResult([
      { code: 'CGPKG_SCENE_MISSING', message: 'Package has no scene root', stage: STAGE }
    ]);
  }

  const store = options.store ?? new MemoryAssetStore();
  const unsupported: UddUnsupportedFeature[] = [];
  const degraded: UddDegradationRecord[] = [];
  const warnings: CgErrorShape[] = [];
  const imageAssets = new Map<string, UddImageAsset>();
  const ids = new Set(flattenNodes(scene.root).map(node => safeId(node.id)));
  function uniqueId(base: string) {
    let id = base;
    for (let i = 2; ids.has(id); i++) id = base + '-' + i;
    ids.add(id);
    return id;
  }
  const fontAssets = new Map<string, UddFontAsset>();
  /** 字体 id → 真实族名，供文本层引用。 */
  const resolvedFontNames = new Map<string, { family: string; weight?: number }>();

  // 字体：登记真实族名与 PostScript 名。
  //
  // 上游（子集化 API）常把包内 family 改成哈希串，或与字体内部名不一致。
  // 设计工具靠 PostScript 名匹配字体，若文档沿用包内登记名，对方即使装了同一个
  // 字体文件也会被判定为"缺字体"。这里以字体文件的 name 表为准，不改写字体字节。
  for (const font of scene.assets?.fonts ?? []) {
    const bytes = contents.files.get(font.path);
    const names = bytes ? readFontNames(bytes) : undefined;
    const realFamily = preferredFontFamily(names);
    const postScriptName = names?.postScriptName;
    const storedFont = bytes ? await store.put(bytes, font.mime) : undefined;
    if (names && (realFamily !== font.family || postScriptName)) {
      degraded.push({
        feature: 'font.name-mapping',
        strategy: 'use-font-name-table',
        message: `Font "${font.id}" was declared as "${font.family}"; the font file registers as "${realFamily ?? font.family}"${postScriptName ? ` (PostScript "${postScriptName}")` : ''}`,
        nodeId: font.id
      });
    }
    resolvedFontNames.set(font.id, { family: realFamily ?? font.family, weight: font.weight });
    fontAssets.set(font.id, {
      id: font.id,
      family: realFamily ?? font.family,
      ...(postScriptName ? { postScriptName } : {}),
      weight: font.weight,
      style: font.style === 'italic' ? 'italic' : 'normal',
      mime: font.mime,
      ...(storedFont ? { sha256: storedFont.sha256, byteLength: storedFont.byteLength } : {}),
      source: 'cgpkg'
    });
  }

  const registerRaster = async (
    node: SceneNode,
    frame: Frame,
    reason: string,
    padding = 0,
    preview = false
  ): Promise<UddNode | undefined> => {
    const rasterizer = preview ? (options.textPreviewRasterizer ?? options.rasterize) : options.rasterize;
    if (!rasterizer) {
      unsupported.push({
        feature: `scene.${node.type}`,
        nodeId: node.id,
        message: `Node "${node.name ?? node.id}" (${node.type}) needs rasterization but no rasterizer was provided`
      });
      return undefined;
    }
    const w = Math.max(1, Math.round(frame.width));
    const h = Math.max(1, Math.round(frame.height));
    if (preview && node.rotation) {
      // Include the rotated shadow bounds while keeping the original center fixed.
      const angle = node.rotation * Math.PI / 180;
      const c = Math.abs(Math.cos(angle));
      const s = Math.abs(Math.sin(angle));
      const halfW = w / 2 + padding;
      const halfH = h / 2 + padding;
      padding = Math.max(padding, Math.ceil(Math.max(
        c * halfW + s * halfH - w / 2,
        s * halfW + c * halfH - h / 2
      )));
    }
    const width = w + padding * 2;
    const height = h + padding * 2;
    let png: Uint8Array | undefined;
    try {
      // Avoid rendering oversized rotated bitmaps that the PSD exporter would discard.
      if (preview && width * height > 16_000_000) throw new Error('Text preview exceeds 16 million pixels');
      png = await rasterizer({
        node, frame, width, height,
        ...(padding ? { padding } : {}),
        ...(preview ? { textPreview: true } : {})
      });
    } catch (error) {
      if (preview) {
        warnings.push({ code: 'CGPKG_TEXT_PREVIEW_FAILED', stage: STAGE, nodeId: node.id,
          message: `Text preview for "${node.name ?? node.id}" failed: ${(error as Error).message}` });
        return undefined;
      }
      unsupported.push({
        feature: `scene.${node.type}`,
        nodeId: node.id,
        message: `Rasterizing "${node.name ?? node.id}" failed: ${(error as Error).message}`
      });
      return undefined;
    }
    if (!png || png.byteLength === 0) {
      if (preview) {
        warnings.push({ code: 'CGPKG_TEXT_PREVIEW_FAILED', stage: STAGE, nodeId: node.id,
          message: `Text preview for "${node.name ?? node.id}" produced no bytes` });
        return undefined;
      }
      unsupported.push({
        feature: `scene.${node.type}`,
        nodeId: node.id,
        message: `Rasterizing "${node.name ?? node.id}" produced no bytes`
      });
      return undefined;
    }
    const size = readPngSize(png);
    if (preview && (!size || size.width !== width || size.height !== height)) {
      warnings.push({ code: 'CGPKG_TEXT_PREVIEW_FAILED', stage: STAGE, nodeId: node.id,
        message: `Text preview for "${node.name ?? node.id}" has unexpected dimensions` });
      return undefined;
    }
    const stored = await store.put(png, 'image/png');
    const assetId = `img-${stored.sha256.slice(0, 12)}`;
    if (!imageAssets.has(assetId)) {
      imageAssets.set(assetId, {
        id: assetId,
        name: node.name ?? node.id,
        mime: 'image/png',
        sha256: stored.sha256,
        byteLength: stored.byteLength,
        ...(size ? { width: size.width, height: size.height } : {}),
        source: `cgpkg-raster:${reason}`
      });
    }
    if (!preview) {
      degraded.push({
        feature: `scene.${node.type}`,
        strategy: 'rasterize',
        message: `Node "${node.name ?? node.id}" was rasterized (${reason}); it is no longer editable in the target format`,
        nodeId: node.id
      });
    }
    return {
      id: safeId(node.id),
      kind: 'image',
      name: node.name ?? node.id,
      frame: { x: frame.x - padding, y: frame.y - padding, width, height },
      opacity: clamp01(finite(node.opacity, 1)),
      visible: node.visible !== false,
      locked: node.locked === true,
      ...(node.blendMode && node.blendMode !== 'normal' ? { blendMode: node.blendMode } : {}),
      ...(finite(node.rotation) !== 0 ? { transform: { rotation: finite(node.rotation) } } : {}),
      image: { assetId, fit: 'fill' },
      source: { format: 'cgpkg', nativeId: node.id }
    };
  };

  const convert = async (
    node: SceneNode,
    parentX: number,
    parentY: number,
    depth: number,
    inheritedVariables: Record<string, string> = scene.tokens?.cssVariables ?? {}
  ): Promise<UddNode | undefined> => {
    if (depth > 64) return undefined;
    const frame: Frame = {
      x: parentX + finite(node.frame?.x),
      y: parentY + finite(node.frame?.y),
      width: Math.max(0, finite(node.frame?.width)),
      height: Math.max(0, finite(node.frame?.height))
    };
    const common = {
      id: safeId(node.id),
      name: node.name ?? node.id,
      frame,
      opacity: clamp01(finite(node.opacity, 1)),
      visible: node.visible !== false,
      locked: node.locked === true,
      ...(node.blendMode && node.blendMode !== 'normal' ? { blendMode: node.blendMode } : {}),
      ...(finite(node.rotation, 0) !== 0 ? { transform: { rotation: finite(node.rotation, 0) } } : {}),
      source: { format: 'cgpkg' as const, nativeId: node.id }
    };

    const resolvedStyle = resolveStyleVariables(normalizeStyle(node.style), inheritedVariables);
    const style = resolvedStyle.style;
    if (Object.values(style).some((value) => typeof value === 'string' && value.includes('var('))) {
      degraded.push({ feature: 'css.variables', strategy: 'unresolved', nodeId: node.id,
        message: 'Some CSS variables could not be resolved structurally' });
    }
    if (node.classes?.length) {
      degraded.push({ feature: 'css.classes', strategy: 'unresolved', nodeId: node.id,
        message: 'CSS classes are not evaluated by the structural converter' });
    }
    const recordIgnoredStyles = (supported: readonly string[]): void => {
      const ignored = Object.keys(style).filter((key) => !key.startsWith('--') && !supported.includes(key));
      if (ignored.length) degraded.push({ feature: 'css.properties', strategy: 'ignore', nodeId: node.id,
        message: `CSS properties not mapped for ${node.type}: ${ignored.join(', ')}` });
    };
    const shadow = shadowEffects(style.boxShadow);
    if (shadow === undefined) degraded.push({ feature: 'css.box-shadow', strategy: 'ignore', nodeId: node.id,
      message: 'The CSS shadow could not be mapped to a native shadow' });
    const effects = shadow?.length ? { effects: shadow } : {};

    if (node.type === 'group') {
      const children: UddNode[] = [];
      recordIgnoredStyles(['background', 'backgroundColor', 'backgroundImage', 'boxShadow', 'borderRadius', 'border', 'borderWidth', 'borderColor', 'borderStyle']);
      const background = fillsFromStyle(style);
      const radius = node.clip?.radius ?? radiusFromStyle(style.borderRadius);
      const stroke = strokeFromStyle(style);
      if ('fills' in background && (background.fills.length || stroke)) {
        children.push({ ...common, id: `${common.id}-background`, kind: 'shape', name: `${common.name} Background`,
          opacity: 1, transform: undefined, blendMode: undefined, shape: { type: 'rectangle' },
          ...(background.fills.length ? { fills: background.fills } : {}),
          ...(radius !== undefined ? { cornerRadius: radius } : {}),
          ...(stroke ? { strokes: [stroke] } : {}) });
      } else if ('raster' in background) {
        const backgroundNode: SceneNode = { ...node, type: 'box', id: `${node.id}-background`,
          opacity: 1, rotation: 0, blendMode: 'normal', style: { ...style, boxShadow: 'none' } };
        const raster = options.rasterize ? await registerRaster(backgroundNode, frame, background.reason) : undefined;
        if (raster) children.push(raster);
        else {
          const base = opaqueBaseGradient(style);
          if (base) children.push({ ...common, id: `${common.id}-background`, kind: 'shape', opacity: 1,
            transform: undefined, blendMode: undefined, shape: { type: 'rectangle' }, fills: [base] });
          degraded.push({ feature: 'scene.group-background', strategy: base ? 'base-gradient' : 'drop', nodeId: node.id,
            message: 'The group background could not be mapped completely' });
        }
      }
      for (const child of node.children ?? []) {
        const converted = await convert(child, frame.x, frame.y, depth + 1, resolvedStyle.variables);
        if (converted) children.push(converted);
      }
      return { ...common, ...effects, kind: 'group', children,
        ...(node.clip ? { clipsContent: true, cornerRadius: node.clip.radius } : {}) };
    }

    if (node.type === 'text') {
      const textShadow = parseTextShadowEffects(style.textShadow);
      const filterShadows = parseFilterDropShadows(style.filter);
      const textEffects = [...textShadow.effects, ...filterShadows.effects];
      if (options.rasterizeText && options.rasterize) {
        // 文字以像素交付：不需要对方安装字体，代价是目标文件里不可再编辑。
        return registerRaster({ ...node, style }, frame, 'text-font-not-embedded', shadowPadding(textEffects));
      }
      const gradient = parseTextGradientFill(style);
      const strokeResult = parseTextStrokeStyle(style);
      const border = textBoxBorder(style);
      const unsupported = border === 'complex' ? 'text-border' : unsupportedTextStyleReason(style, {
        gradient: Boolean(gradient),
        shadowsValid: textShadow.valid,
        filterUnsupported: filterShadows.unsupported,
        strokeValid: strokeResult.valid
      });
      if (unsupported && options.rasterize) {
        const raster = await registerRaster(
          { ...node, style },
          frame,
          `text-style:${unsupported}`,
          shadowPadding(textEffects)
        );
        if (raster) return raster;
      }
      const supported = [
        'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'color', 'lineHeight', 'letterSpacing',
        'textAlign', 'verticalAlign', 'textDecoration', 'textDecorationLine',
        'whiteSpace', 'overflowWrap', 'wordBreak', 'textOverflow'
      ];
      if (textShadow.valid) supported.push('textShadow');
      if (!filterShadows.unsupported) supported.push('filter');
      if (gradient) {
        supported.push('backgroundImage', 'background', 'backgroundClip', 'WebkitBackgroundClip', 'WebkitTextFillColor');
      } else if (typeof style.WebkitTextFillColor === 'string' &&
        !isTransparentCssColor(style.WebkitTextFillColor) && parseColor(style.WebkitTextFillColor)) {
        supported.push('WebkitTextFillColor');
      }
      if (strokeResult.valid) supported.push('WebkitTextStroke', 'WebkitTextStrokeWidth', 'WebkitTextStrokeColor', 'textStroke');
      if (border && border !== 'complex') supported.push(...borderKeys);
      if (unsupported !== 'writing-mode') supported.push('writingMode');
      recordIgnoredStyles(supported);
      const font = fontFamilyOf(node, contents, resolvedFontNames);
      const text = typeof (node as { text?: unknown }).text === 'string' ? (node as { text: string }).text : '';
      const rawFillColor = style.WebkitTextFillColor ?? style.webkitTextFillColor;
      const solidFillColor =
        typeof rawFillColor === 'string' && !isTransparentCssColor(rawFillColor) && parseColor(rawFillColor)
          ? rawFillColor
          : typeof style.color === 'string'
            ? style.color
            : undefined;
      const runStyle = {
        ...(font.family ? { fontFamily: font.family } : {}),
        ...(parseStyleNumber(style.fontSize) !== undefined ? { fontSize: parseStyleNumber(style.fontSize) } : {}),
        ...(parseStyleNumber(style.fontWeight) !== undefined
          ? { fontWeight: parseStyleNumber(style.fontWeight) }
          : font.weight !== undefined
            ? { fontWeight: font.weight }
            : {}),
        ...(style.fontStyle === 'italic' ? { fontStyle: 'italic' as const } : {}),
        ...(gradient?.stops[0]?.color ?? solidFillColor ? { color: gradient?.stops[0]?.color ?? solidFillColor } : {}),
        ...(gradient ? { fillGradient: gradient } : {}),
        ...(strokeResult.stroke ? { stroke: strokeResult.stroke } : {}),
        ...(textLineHeight(style.lineHeight, style.fontSize) !== undefined ? { lineHeight: textLineHeight(style.lineHeight, style.fontSize) } : {}),
        ...(parsePx(style.letterSpacing) !== undefined ? { letterSpacing: parsePx(style.letterSpacing) } : {}),
        ...(textAlignOf(style.textAlign) ? { textAlign: textAlignOf(style.textAlign) } : {}),
        ...(verticalAlignOf(style.verticalAlign) ? { verticalAlign: verticalAlignOf(style.verticalAlign) } : {}),
        ...(textDecorationOf(style.textDecoration ?? style.textDecorationLine) ? { textDecoration: textDecorationOf(style.textDecoration ?? style.textDecorationLine) } : {})
      };
      if (font.family) {
        degraded.push({
          feature: 'font.not-embedded',
          strategy: 'family-name-only',
          message: `Text "${node.name ?? node.id}" references font "${font.family}"; PSD text layers cannot embed font bytes, so the font must be installed to render identically`,
          nodeId: node.id
        });
      }
      const box = typeof border === 'object' ? border : undefined;
      const inset = box?.stroke.width ?? 0;
      // The compiler uses border-box. Inset both the editable baseline and its pixel cache.
      const textFrame = box ? { x: frame.x + inset, y: frame.y + inset,
        width: Math.max(1, frame.width - 2 * inset), height: Math.max(1, frame.height - 2 * inset) } : frame;
      const previewStyle = textPreviewStyle(style, typeof runStyle.color === 'string' ? runStyle.color : undefined);
      if (box) for (const key of borderKeys) delete previewStyle[key];
      const preview = options.textPreviews && (options.textPreviewRasterizer ?? options.rasterize)
        ? await registerRaster(
            { ...node, style: previewStyle },
            textFrame,
            'text-preview',
            0,
            true
          )
        : undefined;
      const runs = [{ text, style: runStyle }];
      const textNode: UddNode = {
        ...common, frame: textFrame,
        ...(textEffects.length > 0 ? { effects: textEffects } : {}),
        kind: 'text',
        text: {
          runs,
          ...(preview?.kind === 'image' ? { preview: { assetId: preview.image.assetId, frame: preview.frame,
            signature: textPreviewSignature(runs, textFrame, node.rotation) } } : {})
        }
      };
      if (!box) return textNode;
      // Keep opacity and blending on the group only. Both children rotate about the same center.
      const child = { ...common, opacity: 1, visible: true, locked: false, blendMode: 'normal' as const };
      const borderId = uniqueId(common.id + '-border');
      const borderName = common.name + ' Border';
      const outline: UddNode = { ...child, id: borderId, name: borderName, kind: 'shape',
        shape: { type: 'rectangle' }, cornerRadius: box.radius, strokes: [{ ...box.stroke, position: 'inside' }] };
      return { ...common, id: uniqueId(common.id + '-group'), kind: 'group', transform: undefined,
        children: [outline, { ...textNode, ...child, frame: textFrame }] };
    }

    if (node.type === 'image') {
      recordIgnoredStyles([]);
      if (node.fit === 'scale-down') degraded.push({ feature: 'image.fit', strategy: 'contain', nodeId: node.id,
        message: 'Scene scale-down was mapped to contain' });
      const assetRef = (node as { asset?: string }).asset ?? (node as { image?: { assetId?: string } }).image?.assetId;
      const asset = (scene.assets?.images ?? []).find((item) => item.id === assetRef);
      const data = asset ? contents.files.get(asset.path) : undefined;
      if (!asset || !data) {
        unsupported.push({
          feature: 'scene.image',
          nodeId: node.id,
          message: `Image node "${node.name ?? node.id}" references missing asset "${String(assetRef)}"`
        });
        return undefined;
      }
      const stored = await store.put(data, asset.mime);
      const assetId = `img-${stored.sha256.slice(0, 12)}`;
      if (!imageAssets.has(assetId)) {
        imageAssets.set(assetId, {
          id: assetId,
          name: asset.id,
          mime: asset.mime,
          sha256: stored.sha256,
          byteLength: stored.byteLength,
          width: asset.width,
          height: asset.height,
          source: 'cgpkg'
        });
      }
      return {
        ...common,
        kind: 'image',
        image: { assetId, fit: node.fit === 'scale-down' ? 'contain' : node.fit ?? 'cover',
          ...(node.position ? { position: node.position } : {}) },
        ...(node.clip ? { cornerRadius: node.clip.radius } : {})
      };
    }

    if (node.type === 'box') {
      recordIgnoredStyles(['background', 'backgroundColor', 'backgroundImage', 'boxShadow', 'borderRadius', 'border', 'borderWidth', 'borderColor', 'borderStyle']);
      // Preserve CSS shadow geometry and color without relying on native effect descriptors.
      if (options.rasterize && shadow?.length) {
        const padding = shadowPadding(shadow);
        const raster = await registerRaster({ ...node, style }, frame, 'css-box-shadow', padding);
        if (raster) return raster;
      }
      const parsed = fillsFromStyle(style);
      if ('raster' in parsed) {
        // 复杂背景无法结构化表达：栅格化该节点。
        const raster = options.rasterize ? await registerRaster({ ...node, style }, frame, parsed.reason) : undefined;
        if (raster) return raster;
        const base = opaqueBaseGradient(style);
        if (base) {
          degraded.push({
            feature: 'scene.box',
            strategy: 'base-gradient',
            message: `Node "${node.name ?? node.id}" retained its opaque base gradient; upper background layers were unavailable`,
            nodeId: node.id
          });
          return { ...common, kind: 'shape', shape: { type: 'rectangle' }, fills: [base] };
        }
        return options.rasterize ? undefined : registerRaster({ ...node, style }, frame, parsed.reason);
      }
      const cornerRadius = node.clip?.radius ?? radiusFromStyle(style.borderRadius);
      const ellipse = !node.clip && typeof style.borderRadius === 'string' && style.borderRadius.trim() === '50%';
      const stroke = strokeFromStyle(style);
      if (style.borderRadius !== undefined && cornerRadius === undefined && !ellipse) degraded.push({
        feature: 'css.border-radius', strategy: 'ignore', nodeId: node.id, message: 'The CSS radius could not be mapped to native corners' });
      if (!stroke && (style.border !== undefined || style.borderWidth !== undefined || style.borderColor !== undefined)) {
        degraded.push({ feature: 'css.border', strategy: 'ignore', nodeId: node.id, message: 'The CSS border could not be mapped to a native stroke' });
      }
      return {
        ...common,
        ...effects,
        kind: 'shape',
        shape: { type: ellipse ? 'ellipse' : 'rectangle' },
        ...(parsed.fills.length > 0 ? { fills: parsed.fills } : {}),
        ...(cornerRadius !== undefined ? { cornerRadius } : {}),
        ...(stroke ? { strokes: [stroke] } : {})
      };
    }

    if (node.type === 'svg' || node.type === 'canvas') {
      return registerRaster(node, frame, node.type === 'svg' ? 'svg-source' : 'canvas-script');
    }

    const unknown = node as { type?: string; id?: string };
    unsupported.push({
      feature: `scene.${String(unknown.type)}`,
      nodeId: unknown.id,
      message: `Scene node type "${String(unknown.type)}" has no UDD mapping`
    });
    return undefined;
  };

  const rootChildren: UddNode[] = [];
  const root = scene.root;
  const hasRootAppearance = Boolean(root.style && Object.keys(root.style).length || root.classes?.length || root.clip ||
    root.visible === false || (root.opacity !== undefined && root.opacity !== 1) || root.rotation ||
    (root.blendMode && root.blendMode !== 'normal'));
  if (hasRootAppearance) {
    const converted = await convert(root, 0, 0, 0);
    if (converted) rootChildren.push(converted);
  } else {
    for (const child of root.children ?? []) {
      const converted = await convert(child, 0, 0, 1);
      if (converted) rootChildren.push(converted);
    }
  }
  if (scene.styles?.length) degraded.push({ feature: 'css.stylesheets', strategy: 'unresolved',
    message: 'External stylesheets are not evaluated by the structural converter' });

  let canvasFills: UddFill[] = [];
  if (typeof scene.canvas.background === 'string') {
    const background = fillsFromStyle({ background: scene.canvas.background });
    if ('fills' in background) canvasFills = background.fills;
    else {
      const frame = { x: 0, y: 0, width: scene.canvas.width, height: scene.canvas.height };
      const canvasBackground: SceneNode = { id: 'canvas-background', type: 'box', frame,
        style: { background: scene.canvas.background } };
      const raster = options.rasterize ? await registerRaster(canvasBackground, frame, background.reason) : undefined;
      if (raster) rootChildren.unshift(raster);
      else {
        const base = opaqueBaseGradient(canvasBackground.style);
        if (base) canvasFills = [base];
        degraded.push({ feature: 'scene.canvas-background', strategy: base ? 'base-gradient' : 'drop',
          message: 'The canvas background could not be mapped completely' });
      }
    }
  }

  const document = createUddDocument({
    format: 'cgpkg',
    fileName: options.fileName,
    mime: 'application/vnd.canvas-gui.package',
    sha256: options.sha256,
    byteLength: options.byteLength,
    importer: '@canvas-gui/formats-convert/scene',
    importerVersion: '0.1.0',
    level: 'C'
  });

  document.pages = [
    {
      id: 'page-1',
      name: 'Page 1',
      children: [
        {
          id: 'artboard',
          kind: 'frame',
          name: options.fileName,
          frame: { x: 0, y: 0, width: scene.canvas.width, height: scene.canvas.height },
          opacity: 1,
          visible: true,
          locked: false,
          clipsContent: true,
          ...(canvasFills.length ? { fills: canvasFills } : {}),
          children: rootChildren,
          source: { format: 'cgpkg' }
        }
      ]
    }
  ];
  document.assets.images = [...imageAssets.values()];
  document.assets.fonts = [...fontAssets.values()];
  document.compatibility.unsupported = unsupported;

  return okResult({ document, assets: store, unsupported, degraded, warnings });
}
