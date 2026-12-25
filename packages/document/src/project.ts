/**
 * UDD -> Scene v1 projection.
 *
 * The Scene model is a render/agent projection target only. Projection converts one
 * artboard/page at a time, records every lossy decision and never mutates the UDD.
 */

import {
  BLEND_MODES,
  SCENE_FORMAT,
  SCENE_SCHEMA_VERSION,
  failResult,
  okResult,
  sha256OfBytes,
  sha256OfText,
  validateScene,
  type BlendMode,
  type BoxNode,
  type CgErrorShape,
  type Frame,
  type GroupNode,
  type ImageAsset,
  type ImageNode,
  type Result,
  type Scene,
  type SceneNode,
  type StyleMap,
  type SvgNode,
  type TextNode,
  type FontAsset
} from '@canvas-gui/core/schema';
import type { AssetStore } from './assets.js';
import { findUddNode, validateUddDocument } from './validate.js';
import type {
  UddDocument,
  UddDegradationRecord,
  UddFill,
  UddFrame,
  UddImageAsset,
  UddNode,
  UddPage,
  UddStroke,
  UddTextNode,
  UddTextStyle
} from './types.js';

const STAGE = 'document.project';

export interface ProjectFont {
  family: string;
  weight?: number;
  style?: 'normal' | 'italic';
  mime?: string;
  bytes: Uint8Array;
  license?: string;
  source?: string;
}

export interface FontRequest {
  family?: string;
  weight?: number;
  italic?: boolean;
}

export type ProjectFontResolver = (
  request: FontRequest
) => ProjectFont | undefined | Promise<ProjectFont | undefined>;

export interface ProjectSceneOptions {
  pageId?: string;
  frameId?: string;
  assets?: AssetStore;
  resolveFont?: ProjectFontResolver;
  defaultFont?: ProjectFont;
  /**
   * 允许在拿不到字体字节时回退到 CSS 字体族，而不是让文字节点投影失败。
   *
   * 浏览器编辑器没有可靠的字体文件来源（系统字体不能读、仓库也不内置字体），
   * 若不放开这一项，任何含文字的设计文件都无法投影。开启后会：
   *   - 注册一个**无字节**的占位字体资产（`fontAsset` 仍满足 schema 引用约束）；
   *   - 把 `style.fontFamily` 写成请求的族名 + 通用后备，由宿主环境解析；
   *   - 记录 `font.bytes-missing` 降级，提示排版与原文件可能不一致。
   *
   * 导出/确定性渲染路径不要开启此项；它只用于交互式预览。
   */
  allowSystemFonts?: boolean;
  /** `allowSystemFonts` 时追加的通用字体族，默认 `sans-serif`。 */
  systemFontFallback?: string;
}

export interface ProjectedScene {
  scene: Scene;
  sources: Map<string, string>;
  assets: Map<string, Uint8Array>;
  warnings: CgErrorShape[];
  degraded: UddDegradationRecord[];
  pageId: string;
  frameId?: string;
}

const ID_SAFE = /[^A-Za-z0-9_-]/g;

function safeId(value: string): string {
  const cleaned = value.replace(ID_SAFE, '-').replace(/^-+|-+$/g, '');
  return cleaned.length > 0 ? cleaned : 'id';
}

function finite(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function roundCanvas(value: number): number {
  return Math.max(1, Math.round(value));
}

function mapFrame(frame: UddFrame): Frame {
  return {
    x: finite(frame.x),
    y: finite(frame.y),
    width: Math.max(0, finite(frame.width)),
    height: Math.max(0, finite(frame.height))
  };
}

function normalizeColor(color: string | undefined): string | undefined {
  if (!color) return undefined;
  const value = color.trim();
  return value.length > 0 ? value : undefined;
}

function isEnabled(item: { enabled?: boolean }): boolean {
  return item.enabled !== false;
}

function firstStroke(strokes: UddStroke[] | undefined): UddStroke | undefined {
  return strokes?.find((stroke) => isEnabled(stroke) && stroke.width > 0 && stroke.color);
}

function colorWithOpacity(color: string, opacity = 1): string {
  const alpha = Math.max(0, Math.min(1, opacity));
  if (alpha === 1) return color;
  const hex = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.exec(color.trim())?.[1];
  if (hex) {
    const full = hex.length < 5 ? [...hex].map((digit) => digit + digit).join('') : hex;
    const channels = [0, 2, 4].map((offset) => Number.parseInt(full.slice(offset, offset + 2), 16));
    const existing = full.length === 8 ? Number.parseInt(full.slice(6), 16) / 255 : 1;
    return `rgba(${channels.join(', ')}, ${Number((existing * alpha).toFixed(5))})`;
  }
  const rgb = /^rgba?\(([^)]+)\)$/i.exec(color.trim());
  if (rgb) {
    const parts = rgb[1]!.split(/[,\s/]+/).filter(Boolean);
    if (parts.length >= 3) return `rgba(${parts.slice(0, 3).join(', ')}, ${Number(((parts[3] ? Number(parts[3]) : 1) * alpha).toFixed(5))})`;
  }
  return `color-mix(in srgb, ${color} ${alpha * 100}%, transparent)`;
}

function gradientStops(fill: Extract<UddFill, { type: 'gradient' }>): string {
  return fill.stops
    .slice()
    .sort((a, b) => a.position - b.position)
    .map((stop) => {
      const percent = Math.max(0, Math.min(1, stop.position)) * 100;
      return `${colorWithOpacity(stop.color, (stop.opacity ?? 1) * (fill.opacity ?? 1))} ${percent.toFixed(2)}%`;
    })
    .join(', ');
}

function gradientCss(fill: Extract<UddFill, { type: 'gradient' }>): string {
  const stops = gradientStops(fill);
  if (fill.gradientType === 'linear') {
    let angle = 180;
    if (fill.from && fill.to) {
      const dx = fill.to.x - fill.from.x;
      const dy = fill.to.y - fill.from.y;
      angle = (Math.atan2(dx, -dy) * 180) / Math.PI;
      if (!Number.isFinite(angle)) angle = 180;
    }
    return `linear-gradient(${angle.toFixed(2)}deg, ${stops})`;
  }
  if (fill.gradientType === 'radial') {
    return `radial-gradient(circle at 50% 50%, ${stops})`;
  }
  return `conic-gradient(from 0deg at 50% 50%, ${stops})`;
}

function strokeCss(stroke: UddStroke): string {
  return `${Math.max(0, stroke.width)}px ${stroke.dash?.length ? 'dashed' : 'solid'} ${colorWithOpacity(stroke.color, stroke.opacity)}`;
}

function shadowCss(effects: UddNode['effects']): string | undefined {
  if (!effects || effects.length === 0) return undefined;
  const parts: string[] = [];
  for (const effect of effects) {
    if (!isEnabled(effect)) continue;
    if (effect.type === 'shadow' || effect.type === 'inner-shadow') {
      const inset = effect.type === 'inner-shadow' ? 'inset ' : '';
      const spread = effect.spread ? ` ${effect.spread}px` : '';
      parts.push(
        `${inset}${effect.x}px ${effect.y}px ${effect.blur}px${spread} ${colorWithOpacity(effect.color, effect.opacity)}`
      );
    }
  }
  return parts.length > 0 ? parts.join(', ') : undefined;
}

function filterCss(effects: UddNode['effects']): { filter?: string; backdropFilter?: string } {
  if (!effects || effects.length === 0) return {};
  const filters: string[] = [];
  const backdrops: string[] = [];
  for (const effect of effects) {
    if (!isEnabled(effect)) continue;
    if (effect.type === 'blur') filters.push(`blur(${Math.max(0, effect.radius)}px)`);
    if (effect.type === 'background-blur') backdrops.push(`blur(${Math.max(0, effect.radius)}px)`);
  }
  return {
    ...(filters.length > 0 ? { filter: filters.join(' ') } : {}),
    ...(backdrops.length > 0 ? { backdropFilter: backdrops.join(' ') } : {})
  };
}

function radiusOf(node: UddNode): number {
  if (typeof node.cornerRadius === 'number') return Math.max(0, node.cornerRadius);
  if (Array.isArray(node.cornerRadius)) return Math.max(0, ...node.cornerRadius.map((v) => finite(v)));
  return 0;
}

function cornerRadiusCss(node: UddNode): string | number | undefined {
  if (typeof node.cornerRadius === 'number') return Math.max(0, node.cornerRadius);
  if (Array.isArray(node.cornerRadius)) {
    return node.cornerRadius.map((v) => `${Math.max(0, finite(v))}px`).join(' ');
  }
  return undefined;
}

function blendModeOf(
  value: string | undefined,
  nodeId: string,
  warnings: CgErrorShape[],
  degraded: UddDegradationRecord[]
): BlendMode | undefined {
  if (!value) return undefined;
  if ((BLEND_MODES as readonly string[]).includes(value)) return value as BlendMode;
  warnings.push({
    code: 'UDD_PROJECT_BLEND_MODE_DEGRADED',
    stage: STAGE,
    message: `Blend mode "${value}" is not supported by Scene v1; using normal`,
    nodeId
  });
  degraded.push({
    feature: `blendMode:${value}`,
    strategy: 'fallback-normal',
    message: `Blend mode "${value}" degraded to normal`,
    nodeId
  });
  return undefined;
}

function mimeExtension(mime: string | undefined, fallback: string): string {
  switch ((mime ?? '').toLowerCase()) {
    case 'image/png':
      return 'png';
    case 'image/jpeg':
      return 'jpg';
    case 'image/webp':
      return 'webp';
    case 'image/gif':
      return 'gif';
    case 'font/ttf':
    case 'font/sfnt':
      return 'ttf';
    case 'font/otf':
      return 'otf';
    case 'font/woff':
      return 'woff';
    case 'font/woff2':
      return 'woff2';
    default:
      return fallback;
  }
}

function sanitizeSvgPathData(value: string, nodeId: string, degraded: UddDegradationRecord[]): string {
  const allowed = value.replace(/[^0-9A-Za-z\s.,+\-eE]/g, '');
  if (allowed !== value) {
    degraded.push({
      feature: 'vector.path',
      strategy: 'strip-unsupported-characters',
      message: 'Vector path data contained characters outside SVG path syntax and were stripped',
      nodeId
    });
  }
  return allowed.trim();
}

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function buildSvgMarkup(
  node: UddNode,
  width: number,
  height: number,
  degraded: UddDegradationRecord[]
): string {
  const paths: Array<{ d: string; fill: string; stroke: string; fillRule?: string }> = [];
  const nodeStroke = firstStroke(node.strokes);
  const solidFill = node.fills?.find(
    (fill): fill is Extract<UddFill, { type: 'solid' }> => fill.type === 'solid' && isEnabled(fill)
  );
  const primaryFill = normalizeColor(solidFill?.color) ?? 'none';
  const borderAttr = nodeStroke
    ? ` stroke="${escapeXml(nodeStroke.color)}" stroke-width="${Math.max(0, nodeStroke.width)}"`
    : '';

  if (node.kind === 'shape') {
    const shape = node.shape;
    if (shape.type === 'path' && shape.path) {
      paths.push({
        d: sanitizeSvgPathData(shape.path, node.id, degraded),
        fill: primaryFill,
        stroke: nodeStroke ? nodeStroke.color : 'none'
      });
    } else if (shape.type === 'line' && Array.isArray(shape.points) && shape.points.length >= 4) {
      const [x1 = 0, y1 = 0, x2 = width, y2 = height] = shape.points;
      paths.push({
        d: `M ${x1} ${y1} L ${x2} ${y2}`,
        fill: 'none',
        stroke: nodeStroke ? nodeStroke.color : primaryFill === 'none' ? '#000000' : primaryFill
      });
    } else if (shape.type === 'polygon' && Array.isArray(shape.points) && shape.points.length >= 6) {
      const parts: string[] = [];
      for (let i = 0; i + 1 < shape.points.length; i += 2) {
        parts.push(`${i === 0 ? 'M' : 'L'} ${shape.points[i]} ${shape.points[i + 1]}`);
      }
      if (shape.closed !== false) parts.push('Z');
      paths.push({ d: parts.join(' '), fill: primaryFill, stroke: nodeStroke ? nodeStroke.color : 'none' });
    } else if (shape.path) {
      paths.push({
        d: sanitizeSvgPathData(shape.path, node.id, degraded),
        fill: primaryFill,
        stroke: nodeStroke ? nodeStroke.color : 'none'
      });
    }
  } else if (node.kind === 'vector') {
    for (const path of node.vector.paths) {
      const pathFill = path.fill?.find(
        (fill): fill is Extract<UddFill, { type: 'solid' }> => fill.type === 'solid' && isEnabled(fill)
      );
      const pathStroke = firstStroke(path.stroke);
      paths.push({
        d: sanitizeSvgPathData(path.d, node.id, degraded),
        fill: normalizeColor(pathFill?.color) ?? primaryFill,
        stroke: pathStroke?.color ?? (nodeStroke ? nodeStroke.color : 'none'),
        fillRule: path.fillRule
      });
    }
  }

  if (paths.length === 0) {
    paths.push({ d: `M 0 0 H ${width} V ${height} H 0 Z`, fill: primaryFill, stroke: nodeStroke?.color ?? 'none' });
  }

  const widthAttr = width > 0 ? width : 1;
  const heightAttr = height > 0 ? height : 1;
  const body = paths
    .map((path) => {
      const strokeAttr =
        path.stroke !== 'none' && nodeStroke
          ? ` stroke="${escapeXml(path.stroke)}" stroke-width="${Math.max(0, nodeStroke.width)}"`
          : path.stroke !== 'none'
            ? ` stroke="${escapeXml(path.stroke)}" stroke-width="1"`
            : '';
      const fillRule = path.fillRule ? ` fill-rule="${escapeXml(path.fillRule)}"` : '';
      return `<path d="${escapeXml(path.d)}" fill="${escapeXml(path.fill)}"${strokeAttr}${fillRule}${borderAttr && !strokeAttr ? borderAttr : ''}/>`;
    })
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${widthAttr} ${heightAttr}" preserveAspectRatio="none">${body}</svg>`;
}

function firstSolidColor(fills: UddFill[] | undefined): string | undefined {
  const fill = fills?.find(
    (item): item is Extract<UddFill, { type: 'solid' }> => item.type === 'solid' && isEnabled(item)
  );
  return normalizeColor(fill?.color);
}

function applyBoxFills(
  node: UddNode,
  style: StyleMap,
  registerImage: (assetId: string) => { id: string; path: string } | undefined,
  nodeId: string,
  warnings: CgErrorShape[],
  degraded: UddDegradationRecord[]
): void {
  const fills = (node.fills ?? []).filter(isEnabled);
  if (fills.length === 0) return;
  if (fills.length > 1) {
    degraded.push({
      feature: 'fills.multiple',
      strategy: 'first-fill-only',
      message: `${fills.length} fills were imported; Scene v1 renders only the first fill`,
      nodeId
    });
  }
  const fill = fills[0]!;
  if (fill.type === 'solid') {
    style.backgroundColor = colorWithOpacity(fill.color, fill.opacity);
  } else if (fill.type === 'gradient') {
    style.backgroundImage = gradientCss(fill);
  } else if (fill.type === 'image') {
    const registered = registerImage(fill.assetId);
    if (!registered) {
      warnings.push({
        code: 'UDD_PROJECT_IMAGE_ASSET_MISSING',
        stage: STAGE,
        message: `Image fill references missing asset "${fill.assetId}"`,
        nodeId
      });
      return;
    }
    style.backgroundImage = `url("${registered.path}")`;
    style.backgroundRepeat = fill.fit === 'tile' ? 'repeat' : 'no-repeat';
    style.backgroundPosition = 'center';
    style.backgroundSize = fill.fit === 'contain' ? 'contain' : fill.fit === 'fill' ? '100% 100%' : fill.fit === 'none' ? 'auto' : 'cover';
  }
}

function textStyleFromUdd(
  node: UddTextNode,
  degraded: UddDegradationRecord[],
  warnings: CgErrorShape[]
): UddTextStyle {
  const runs = node.text.runs;
  const styledRuns = runs.filter((run) => run.text.length > 0 && run.style);
  const first = styledRuns[0]?.style ?? runs[0]?.style ?? {};
  const signature = (style: UddTextStyle | undefined): string =>
    JSON.stringify([
      style?.fontFamily,
      style?.fontSize,
      style?.fontWeight,
      style?.fontStyle,
      style?.color,
      style?.textDecoration,
      style?.fillGradient,
      style?.stroke
    ]);
  const firstSignature = signature(first);
  const differs = styledRuns.some((run) => signature(run.style) !== firstSignature);
  if (differs) {
    degraded.push({
      feature: 'text.rich-runs',
      strategy: 'flatten-to-first-run-style',
      message: 'Multiple text run styles were flattened into one Scene text node',
      nodeId: node.id
    });
    warnings.push({
      code: 'UDD_PROJECT_TEXT_RUNS_FLATTENED',
      stage: STAGE,
      message: 'Rich text runs were flattened into a single Scene text node',
      nodeId: node.id
    });
  }
  return first;
}

/**
 * Project one page/artboard of a UDD document to a validated Scene v1 plus its generated
 * SVG sources and binary assets.
 */
export async function projectUddToScene(
  input: UddDocument,
  options: ProjectSceneOptions = {}
): Promise<Result<ProjectedScene>> {
  const validation = validateUddDocument(input);
  if (!validation.ok) return failResult<ProjectedScene>(validation.errors, validation.warnings);
  const doc = input;
  const errors: CgErrorShape[] = [];
  const warnings: CgErrorShape[] = [...validation.warnings];
  const degraded: UddDegradationRecord[] = [];

  const page: UddPage | undefined = options.pageId
    ? doc.pages.find((candidate) => candidate.id === options.pageId)
    : doc.pages[0];
  if (!page) {
    errors.push({
      code: 'UDD_PAGE_NOT_FOUND',
      stage: STAGE,
      message: `Page "${options.pageId ?? '(first)'}" does not exist`
    });
    return failResult<ProjectedScene>(errors, warnings);
  }

  let artboard: UddNode | undefined;
  if (options.frameId) {
    const found = findUddNode(doc, options.frameId);
    if (!found || found.kind !== 'frame') {
      errors.push({
        code: 'UDD_FRAME_NOT_FOUND',
        stage: STAGE,
        message: `Frame "${options.frameId}" does not exist or is not a frame node`
      });
      return failResult<ProjectedScene>(errors, warnings);
    }
    artboard = found;
  } else {
    artboard = page.children.find((node) => node.kind === 'frame');
  }

  let contentNodes: UddNode[];
  let bounds: UddFrame;
  if (artboard) {
    contentNodes = artboard.children ?? [];
    bounds = mapFrame(artboard.frame);
  } else {
    contentNodes = page.children;
    if (page.frame) {
      bounds = mapFrame(page.frame);
    } else {
      const boxes = contentNodes.map((node) => node.frame);
      if (boxes.length === 0) {
        bounds = { x: 0, y: 0, width: 1, height: 1 };
      } else {
        const x = Math.min(...boxes.map((frame) => frame.x));
        const y = Math.min(...boxes.map((frame) => frame.y));
        const right = Math.max(...boxes.map((frame) => frame.x + frame.width));
        const bottom = Math.max(...boxes.map((frame) => frame.y + frame.height));
        bounds = { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
      }
    }
  }

  const canvasWidth = roundCanvas(bounds.width);
  const canvasHeight = roundCanvas(bounds.height);
  if (Math.abs(canvasWidth - bounds.width) > 1e-6 || Math.abs(canvasHeight - bounds.height) > 1e-6) {
    warnings.push({
      code: 'UDD_PROJECT_CANVAS_ROUNDED',
      stage: STAGE,
      message: `Canvas size rounded from ${bounds.width}x${bounds.height} to ${canvasWidth}x${canvasHeight}`,
      nodeId: artboard?.id
    });
  }

  const originX = bounds.x;
  const originY = bounds.y;

  const sceneFonts: FontAsset[] = [];
  const fontCache = new Map<string, FontAsset>();
  const outputAssets = new Map<string, Uint8Array>();
  const sceneImages: ImageAsset[] = [];
  const imageCache = new Map<string, ImageAsset>();
  const sources = new Map<string, string>();
  const components = new Map<string, Extract<UddNode, { kind: 'component' }>>();
  const indexComponents = (node: UddNode): void => {
    if (node.kind === 'component') {
      for (const key of [node.id, node.component.componentId, node.component.symbolId, node.source?.nativeId]) {
        if (key) components.set(key, node);
      }
    }
    for (const child of node.children ?? []) indexComponents(child);
  };
  for (const documentPage of doc.pages) for (const child of documentPage.children) indexComponents(child);
  const activeComponents = new Set<string>();

  const imageAssetById = new Map<string, UddImageAsset>();
  for (const asset of doc.assets.images) imageAssetById.set(asset.id, asset);

  const registerImage = (assetId: string): { id: string; path: string } | undefined => {
    const existing = imageCache.get(assetId);
    if (existing) return { id: existing.id, path: existing.path };
    const sourceAsset = imageAssetById.get(assetId);
    if (!sourceAsset) return undefined;
    const sceneId = `img-${sceneImages.length + 1}`;
    const extension = mimeExtension(sourceAsset.mime, 'bin');
    const path = `assets/images/${sceneId}.${extension}`;
    const asset: ImageAsset = {
      id: sceneId,
      path,
      mime: sourceAsset.mime,
      sha256: sourceAsset.sha256,
      width: sourceAsset.width && sourceAsset.width > 0 ? sourceAsset.width : 1,
      height: sourceAsset.height && sourceAsset.height > 0 ? sourceAsset.height : 1,
      license: 'imported',
      source: `udd:${sourceAsset.id}`
    };
    if (!sourceAsset.width || !sourceAsset.height) {
      warnings.push({
        code: 'UDD_PROJECT_IMAGE_DIMENSIONS_MISSING',
        stage: STAGE,
        message: `Image asset "${assetId}" has no dimensions; Scene metadata defaults to 1x1`,
        assetId: sourceAsset.id
      });
    }
    sceneImages.push(asset);
    imageCache.set(assetId, asset);
    return { id: asset.id, path: asset.path };
  };

  const resolveFont = async (
    request: FontRequest
  ): Promise<{ font: ProjectFont; asset: FontAsset } | undefined> => {
    let resolved: ProjectFont | undefined;
    if (options.resolveFont) resolved = await options.resolveFont(request);
    if (!resolved) resolved = options.defaultFont;
    if (!resolved) {
      if (!options.allowSystemFonts) return undefined;
      // 无字体字节时注册占位资产：schema 要求 text.fontAsset 引用已注册字体，
      // 这里给出一个无字节资产，由 style.fontFamily 交给宿主解析。
      const fallback = options.systemFontFallback ?? 'sans-serif';
      const family = request.family && request.family.trim() !== '' ? request.family : fallback;
      const weight = Math.max(1, Math.min(1000, Math.round(request.weight ?? 400)));
      const style: 'normal' | 'italic' = request.italic ? 'italic' : 'normal';
      const key = `system|${family}|${weight}|${style}`;
      const cached = fontCache.get(key);
      if (cached) return { font: { family, bytes: new Uint8Array() }, asset: cached };
      const id = `font-${sceneFonts.length + 1}`;
      const asset: FontAsset = {
        id,
        path: `assets/fonts/${id}.system`,
        mime: 'font/ttf',
        sha256: sha256OfBytes(new Uint8Array()),
        family,
        weight,
        style,
        license: 'system',
        source: 'system-fallback'
      };
      sceneFonts.push(asset);
      fontCache.set(key, asset);
      return { font: { family, bytes: new Uint8Array() }, asset };
    }
    const weight = Math.max(1, Math.min(1000, Math.round(resolved.weight ?? request.weight ?? 400)));
    const style: 'normal' | 'italic' = resolved.style ?? (request.italic ? 'italic' : 'normal');
    const sha = sha256OfBytes(resolved.bytes);
    const key = `${resolved.family}|${weight}|${style}|${sha}`;
    const cached = fontCache.get(key);
    if (cached) return { font: resolved, asset: cached };
    const id = `font-${sceneFonts.length + 1}`;
    const mime = resolved.mime ?? 'font/ttf';
    const path = `assets/fonts/${id}.${mimeExtension(mime, 'ttf')}`;
    const asset: FontAsset = {
      id,
      path,
      mime,
      sha256: sha,
      family: resolved.family,
      weight,
      style,
      license: resolved.license ?? 'unknown',
      source: resolved.source ?? 'projection'
    };
    sceneFonts.push(asset);
    fontCache.set(key, asset);
    outputAssets.set(path, resolved.bytes);
    return { font: resolved, asset };
  };

  // --- main recursive conversion -------------------------------------------------
  const convertNode = async (
    node: UddNode,
    parentAbsX: number,
    parentAbsY: number
  ): Promise<SceneNode | undefined> => {
    const frame = mapFrame(node.frame);
    const localFrame: Frame = {
      x: frame.x - parentAbsX,
      y: frame.y - parentAbsY,
      width: frame.width,
      height: frame.height
    };
    const baseStyle: StyleMap = {};
    const common: Partial<SceneNode> = {
      id: safeId(node.id),
      name: node.name,
      frame: localFrame,
      visible: node.visible,
      locked: node.locked,
      opacity: node.opacity
    };
    const rotation = node.transform?.rotation;
    if (typeof rotation === 'number' && Number.isFinite(rotation) && rotation % 360 !== 0) {
      const normalized = ((rotation % 360) + 540) % 360 - 180;
      common.rotation = Math.max(-360, Math.min(360, normalized));
    }
    if (node.transform?.matrix) {
      const matrix = node.transform.matrix;
      const identity = matrix.every((value, index) => Math.abs(value - [1, 0, 0, 1, 0, 0][index]!) < 1e-6);
      if (!identity) {
        degraded.push({
          feature: 'transform.matrix',
          strategy: 'rotation-only',
          message: 'Full affine matrix was not projected; only rotation is preserved where available',
          nodeId: node.id
        });
        warnings.push({
          code: 'UDD_PROJECT_MATRIX_DEGRADED',
          stage: STAGE,
          message: 'Node transform matrix was flattened to rotation',
          nodeId: node.id
        });
      }
    }
    const blend = blendModeOf(node.blendMode, node.id, warnings, degraded);
    if (blend && blend !== 'normal') common.blendMode = blend;

    if (node.masks && node.masks.length > 0) {
      warnings.push({
        code: 'UDD_PROJECT_MASKS_DEGRADED',
        stage: STAGE,
        message: 'Layer masks are preserved in UDD but not applied by M1 Scene projection',
        nodeId: node.id
      });
      degraded.push({
        feature: 'mask.layer',
        strategy: 'ignore',
        message: 'Layer mask ignored by M1 Scene projection',
        nodeId: node.id
      });
    }

    if (node.kind === 'mask') {
      warnings.push({
        code: 'UDD_PROJECT_MASK_SKIPPED',
        stage: STAGE,
        message: 'Mask nodes are not projected to Scene v1 yet; mask visuals were skipped',
        nodeId: node.id
      });
      degraded.push({
        feature: 'mask',
        strategy: 'skip',
        message: 'Mask node skipped in Scene projection',
        nodeId: node.id
      });
      return undefined;
    }
    if (node.kind === 'opaque') {
      warnings.push({
        code: 'UDD_PROJECT_OPAQUE_SKIPPED',
        stage: STAGE,
        message: `Opaque placeholder node skipped: ${node.opaque.reason}`,
        nodeId: node.id
      });
      degraded.push({
        feature: 'opaque',
        strategy: 'skip',
        message: `Opaque node skipped (${node.opaque.reason})`,
        nodeId: node.id
      });
      return undefined;
    }
    if (node.kind === 'canvas') {
      warnings.push({
        code: 'UDD_PROJECT_CANVAS_SKIPPED',
        stage: STAGE,
        message: 'Canvas nodes are not projected from imported files',
        nodeId: node.id
      });
      degraded.push({
        feature: 'canvas',
        strategy: 'skip',
        message: 'Canvas node skipped in Scene projection',
        nodeId: node.id
      });
      return undefined;
    }
    if (node.kind === 'instance') {
      const master = components.get(node.instance.symbolId ?? '') ?? components.get(node.instance.componentId ?? '');
      if (master && !activeComponents.has(master.id) && master.frame.width > 0 && master.frame.height > 0) {
        const sx = frame.width / master.frame.width, sy = frame.height / master.frame.height;
        const overrides = Array.isArray(node.instance.overrides?.values) ? node.instance.overrides.values : [];
        const textOverrides = new Map<string, string>();
        let ignored = 0;
        for (const value of overrides) {
          if (!value || typeof value !== 'object') { ignored += 1; continue; }
          const entry = value as { overrideName?: unknown; value?: unknown };
          const match = typeof entry.overrideName === 'string' ? /(?:^|\/)([^/]+)_stringValue$/.exec(entry.overrideName) : null;
          if (match && typeof entry.value === 'string') textOverrides.set(match[1]!, entry.value);
          else ignored += 1;
        }
        if (node.instance.overrides && !Array.isArray(node.instance.overrides.values) && Object.keys(node.instance.overrides).length) ignored += 1;
        const expand = (child: UddNode): UddNode => {
          const nativeId = child.source?.nativeId ?? child.id;
          const override = textOverrides.get(nativeId) ?? textOverrides.get(child.id);
          const copy = { ...child, id: `${node.id}-${child.id}`, frame: {
            x: frame.x + (child.frame.x - master.frame.x) * sx,
            y: frame.y + (child.frame.y - master.frame.y) * sy,
            width: child.frame.width * sx, height: child.frame.height * sy
          }, ...(child.children ? { children: child.children.map(expand) } : {}) } as UddNode;
          if (copy.kind === 'text' && override !== undefined) {
            copy.text = { runs: [{ text: override, style: copy.text.runs[0]?.style }] };
            textOverrides.delete(nativeId); textOverrides.delete(child.id);
          }
          return copy;
        };
        const children = (master.children ?? []).map(expand);
        degraded.push({ feature: 'component.instance', strategy: 'expand-component', nodeId: node.id,
          message: 'Component instance expanded to editable layers in the Scene projection' });
        if (ignored || textOverrides.size) degraded.push({ feature: 'component.overrides', strategy: 'partial', nodeId: node.id,
          message: 'Some component overrides could not be applied' });
        if (sx !== 1 || sy !== 1) degraded.push({ feature: 'component.scale', strategy: 'approximate', nodeId: node.id,
          message: 'Instance bounds were scaled; typography and effects retain their master values' });
        activeComponents.add(master.id);
        try {
          return await convertNode({ ...node, kind: 'group', children }, parentAbsX, parentAbsY);
        } finally {
          activeComponents.delete(master.id);
        }
      }
      warnings.push({
        code: 'UDD_PROJECT_INSTANCE_UNRESOLVED',
        stage: STAGE,
        message: 'Component instance has no resolved children in Scene projection',
        nodeId: node.id
      });
      degraded.push({
        feature: 'component.instance',
        strategy: 'skip',
        message: 'Unresolved instance skipped in Scene projection',
        nodeId: node.id
      });
      return undefined;
    }

    applyBoxFills(node, baseStyle, registerImage, node.id, warnings, degraded);
    const stroke = firstStroke(node.strokes);
    if (stroke) baseStyle.border = strokeCss(stroke);
    const shadow = shadowCss(node.effects);
    if (shadow) baseStyle.boxShadow = shadow;
    Object.assign(baseStyle, filterCss(node.effects));
    const radius = cornerRadiusCss(node);
    if (radius !== undefined) baseStyle.borderRadius = radius;
    if (node.clipsContent) {
      common.clip = { type: 'rect', radius: radiusOf(node) };
    }
    for (const effect of node.effects ?? []) {
      if (isEnabled(effect) && effect.type === 'unknown') {
        degraded.push({
          feature: `effect:${effect.name}`,
          strategy: 'ignore',
          message: `Unknown effect "${effect.name}" was not projected`,
          nodeId: node.id
        });
        warnings.push({
          code: 'UDD_PROJECT_EFFECT_IGNORED',
          stage: STAGE,
          message: `Effect "${effect.name}" was ignored by Scene projection`,
          nodeId: node.id
        });
      }
    }
    for (const fill of node.fills ?? []) {
      if (fill.type === 'image' && isEnabled(fill)) {
        const registered = registerImage(fill.assetId);
        if (registered && !imageCache.has(fill.assetId)) {
          warnings.push({
            code: 'UDD_PROJECT_IMAGE_ASSET_MISSING',
            stage: STAGE,
            message: `Image fill asset "${fill.assetId}" is missing`,
            nodeId: node.id
          });
        }
      }
    }

    switch (node.kind) {
      case 'frame':
      case 'group':
      case 'component': {
        const children: SceneNode[] = [];
        for (const child of node.children ?? []) {
          const projected = await convertNode(child, frame.x, frame.y);
          if (projected) children.push(projected);
        }
        const group: GroupNode = {
          id: safeId(node.id),
          type: 'group',
          name: node.name,
          frame: localFrame,
          visible: node.visible,
          locked: node.locked,
          opacity: node.opacity,
          ...(blend && blend !== 'normal' ? { blendMode: blend } : {}),
          ...(common.rotation !== undefined ? { rotation: common.rotation } : {}),
          ...(common.clip ? { clip: common.clip } : {}),
          ...(Object.keys(baseStyle).length > 0 ? { style: baseStyle } : {}),
          children
        };
        return group;
      }
      case 'shape': {
        const shape = node.shape;
        if (shape.type === 'rectangle' || shape.type === 'ellipse' || shape.type === 'unknown') {
          if (shape.type === 'unknown') {
            degraded.push({
              feature: 'shape.unknown',
              strategy: 'rectangle-fallback',
              message: 'Unknown shape type projected as a rectangle',
              nodeId: node.id
            });
          }
          const style: StyleMap = { ...baseStyle };
          if (shape.type === 'ellipse') style.borderRadius = '50%';
          const box: BoxNode = {
            id: safeId(node.id),
            type: 'box',
            name: node.name,
            frame: localFrame,
            visible: node.visible,
            locked: node.locked,
            opacity: node.opacity,
            ...(blend && blend !== 'normal' ? { blendMode: blend } : {}),
            ...(common.rotation !== undefined ? { rotation: common.rotation } : {}),
            ...(Object.keys(style).length > 0 ? { style } : {})
          };
          return box;
        }
        // path / line / polygon -> SVG source
        const safe = safeId(node.id);
        const path = `nodes/${safe}.svg`;
        const svg = buildSvgMarkup(node, localFrame.width, localFrame.height, degraded);
        sources.set(path, svg);
        const svgNode: SvgNode = {
          id: safe,
          type: 'svg',
          name: node.name,
          frame: localFrame,
          visible: node.visible,
          locked: node.locked,
          opacity: node.opacity,
          ...(blend && blend !== 'normal' ? { blendMode: blend } : {}),
          ...(common.rotation !== undefined ? { rotation: common.rotation } : {}),
          source: { path, sha256: sha256OfText(svg) },
          fit: 'fill'
        };
        return svgNode;
      }
      case 'vector': {
        const safe = safeId(node.id);
        const path = `nodes/${safe}.svg`;
        const svg = buildSvgMarkup(node, localFrame.width, localFrame.height, degraded);
        sources.set(path, svg);
        const svgNode: SvgNode = {
          id: safe,
          type: 'svg',
          name: node.name,
          frame: localFrame,
          visible: node.visible,
          locked: node.locked,
          opacity: node.opacity,
          ...(blend && blend !== 'normal' ? { blendMode: blend } : {}),
          ...(common.rotation !== undefined ? { rotation: common.rotation } : {}),
          source: { path, sha256: sha256OfText(svg) },
          fit: 'fill'
        };
        return svgNode;
      }
      case 'text': {
        const textStyle = textStyleFromUdd(node, degraded, warnings);
        const request: FontRequest = {
          family: textStyle.fontFamily,
          weight: textStyle.fontWeight,
          italic: textStyle.fontStyle === 'italic'
        };
        const resolved = await resolveFont(request);
        if (!resolved) {
          errors.push({
            code: 'UDD_PROJECTION_FONT_MISSING',
            stage: STAGE,
            message: `No font bytes available for text node "${node.id}" (${request.family ?? 'default family'})`,
            nodeId: node.id,
            suggestion: 'Provide resolveFont or defaultFont when projecting text to Scene'
          });
          return undefined;
        }
        const usesSystemFont = resolved.asset.source === 'system-fallback';
        if (usesSystemFont) {
          degraded.push({
            feature: 'font.bytes-missing',
            strategy: 'system-font-fallback',
            message: `Text node "${node.name}" has no embedded font bytes; using host font family "${resolved.asset.family}"`,
            nodeId: node.id
          });
        }
        const text = node.text.runs.map((run) => run.text).join('');
        const style: StyleMap = { ...baseStyle };
        delete style.backgroundColor;
        delete style.backgroundImage;
        delete style.border;
        delete style.borderRadius;
        delete style.boxShadow;
        const color = normalizeColor(textStyle.color) ?? firstSolidColor(node.fills) ?? '#000000';
        style.color = color;
        if (textStyle.fillGradient) {
          style.backgroundImage = gradientCss(textStyle.fillGradient);
          style.backgroundClip = 'text';
          style.WebkitBackgroundClip = 'text';
          style.WebkitTextFillColor = 'transparent';
        }
        if (textStyle.stroke && textStyle.stroke.width > 0) {
          style.WebkitTextStrokeWidth = `${Math.max(0, textStyle.stroke.width)}px`;
          style.WebkitTextStrokeColor = colorWithOpacity(textStyle.stroke.color, textStyle.stroke.opacity);
        }
        style.fontSize = textStyle.fontSize ?? 16;
        style.fontWeight = textStyle.fontWeight ?? resolved.asset.weight;
        if (textStyle.fontStyle) style.fontStyle = textStyle.fontStyle;
        if (textStyle.lineHeight !== undefined) style.lineHeight = typeof textStyle.lineHeight === 'number'
          ? `${textStyle.lineHeight}px` : textStyle.lineHeight;
        if (textStyle.letterSpacing !== undefined) style.letterSpacing = textStyle.letterSpacing;
        if (textStyle.textAlign) style.textAlign = textStyle.textAlign;
        if (textStyle.verticalAlign) style.verticalAlign = textStyle.verticalAlign;
        if (textStyle.textDecoration && textStyle.textDecoration !== 'none') {
          style.textDecorationLine = textStyle.textDecoration;
        }
        if (shadow) style.textShadow = shadow;
        if (usesSystemFont) {
          // 编译器会把 `CG Font <id>` 别名置于字体栈首位；占位资产没有字节，
          // 因此这里显式给出宿主字体族与通用后备，避免落到未定义的别名上。
          const fallback = options.systemFontFallback ?? 'sans-serif';
          const family = resolved.asset.family;
          style.fontFamily = family === fallback ? fallback : `"${family}", ${fallback}`;
        }
        const textNode: TextNode = {
          id: safeId(node.id),
          type: 'text',
          name: node.name,
          frame: localFrame,
          visible: node.visible,
          locked: node.locked,
          opacity: node.opacity,
          ...(common.rotation !== undefined ? { rotation: common.rotation } : {}),
          text,
          fontAsset: resolved.asset.id,
          style
        };
        return textNode;
      }
      case 'image': {
        const registered = registerImage(node.image.assetId);
        if (!registered) {
          errors.push({
            code: 'UDD_ASSET_NOT_FOUND',
            stage: STAGE,
            message: `Image node "${node.id}" references missing asset "${node.image.assetId}"`,
            nodeId: node.id
          });
          return undefined;
        }
        let fit = node.image.fit ?? 'cover';
        if (fit === 'tile') {
          fit = 'cover';
          degraded.push({
            feature: 'image.fit:tile',
            strategy: 'cover',
            message: 'Tiled image fit degraded to cover in Scene v1',
            nodeId: node.id
          });
        }
        const imageNode: ImageNode = {
          id: safeId(node.id),
          type: 'image',
          name: node.name,
          frame: localFrame,
          visible: node.visible,
          locked: node.locked,
          opacity: node.opacity,
          ...(blend && blend !== 'normal' ? { blendMode: blend } : {}),
          ...(common.rotation !== undefined ? { rotation: common.rotation } : {}),
          asset: registered.id,
          fit,
          ...(node.image.position ? { position: node.image.position } : {}),
          ...(node.image.alt ? { alt: node.image.alt } : {}),
          ...(Object.keys(baseStyle).length > 0 ? { style: baseStyle } : {})
        };
        return imageNode;
      }
    }
    return undefined;
  };

  const rootChildren: SceneNode[] = [];
  for (const child of contentNodes) {
    const projected = await convertNode(child, originX, originY);
    if (projected) rootChildren.push(projected);
  }

  if (options.assets) {
    for (const asset of doc.assets.images) {
      const stored = await options.assets.get(asset.sha256);
      if (stored) {
        const sceneAsset = imageCache.get(asset.id);
        if (sceneAsset) outputAssets.set(sceneAsset.path, stored.bytes);
      }
    }
  }
  for (const asset of sceneImages) {
    if (!outputAssets.has(asset.path)) {
      warnings.push({
        code: 'UDD_PROJECT_ASSET_BYTES_MISSING',
        stage: STAGE,
        message: `Image bytes for "${asset.id}" were not available in the asset store`,
        assetId: asset.id,
        path: asset.path
      });
    }
  }

  let background = '#ffffff';
  const artboardFills = (artboard?.fills ?? []).filter(isEnabled);
  if (artboardFills.length > 1) degraded.push({ feature: 'canvas.fills', strategy: 'first-fill-only',
    nodeId: artboard?.id, message: 'Only the first artboard fill is projected into Scene' });
  if (artboardFills.length > 0) {
    const fill = artboardFills[0]!;
    if (fill.type === 'solid') background = colorWithOpacity(fill.color, fill.opacity);
    else if (fill.type === 'gradient') background = gradientCss(fill);
    else {
      const registered = registerImage(fill.assetId);
      const source = imageAssetById.get(fill.assetId);
      const stored = source && options.assets ? await options.assets.get(source.sha256) : undefined;
      if (registered && stored) {
        outputAssets.set(registered.path, stored.bytes);
        background = 'transparent';
        rootChildren.unshift({ id: safeId(`background-${artboard?.id ?? 'page'}`), type: 'image', name: 'Artboard background',
          frame: { x: 0, y: 0, width: canvasWidth, height: canvasHeight }, asset: registered.id,
          fit: fill.fit === 'tile' ? 'cover' : fill.fit ?? 'cover', opacity: fill.opacity ?? 1 });
        if (fill.fit === 'tile') degraded.push({ feature: 'canvas.image-fit', strategy: 'cover', nodeId: artboard?.id,
          message: 'Tiled artboard image was projected using cover' });
      } else {
        degraded.push({ feature: 'canvas.image-fill', strategy: 'solid-fallback',
          message: 'Artboard image bytes are unavailable; background fell back to white', nodeId: artboard?.id });
        warnings.push({ code: 'UDD_PROJECT_CANVAS_IMAGE_FILL_MISSING', stage: STAGE,
          message: 'Artboard image bytes are unavailable', nodeId: artboard?.id });
      }
    }
  } else if (page.backgroundColor) {
    background = page.backgroundColor;
  }

  const rootStyle: StyleMap = {};
  if (artboard) {
    const stroke = firstStroke(artboard.strokes);
    if (stroke) rootStyle.border = strokeCss(stroke);
    const shadow = shadowCss(artboard.effects);
    if (shadow) rootStyle.boxShadow = shadow;
    Object.assign(rootStyle, filterCss(artboard.effects));
  }

  const root: GroupNode = {
    id: 'root',
    type: 'group',
    name: artboard?.name ?? page.name,
    visible: true,
    locked: true,
    opacity: 1,
    blendMode: 'normal',
    rotation: 0,
    transformOrigin: '50% 50%',
    frame: { x: 0, y: 0, width: canvasWidth, height: canvasHeight },
    ...(artboard?.clipsContent ? { clip: { type: 'rect', radius: radiusOf(artboard) } } : {}),
    ...(Object.keys(rootStyle).length > 0 ? { style: rootStyle } : {}),
    children: rootChildren
  };

  const scene: Scene = {
    format: SCENE_FORMAT,
    schemaVersion: SCENE_SCHEMA_VERSION,
    revision: Math.max(1, doc.revision),
    meta: { ...doc.meta },
    canvas: {
      width: canvasWidth,
      height: canvasHeight,
      unit: 'px',
      background,
      colorSpace: 'srgb',
      deviceScaleFactor: 1
    },
    tokens: { cssVariables: {} },
    styles: [],
    assets: { fonts: sceneFonts, images: sceneImages },
    root,
    render: { mode: 'static', time: 0, waitForReady: true, network: 'disabled', animationPolicy: 'frozen' },
    provenance: {
      generator: 'canvas-gui.document',
      sourceFormat: doc.source.format,
      sourceFileName: doc.source.fileName,
      sourceSha256: doc.source.sha256,
      importer: doc.compatibility.importer,
      uddRevision: doc.revision
    },
    extensions: {
      udd: {
        schemaVersion: doc.schemaVersion,
        pageId: page.id,
        frameId: artboard?.id ?? null,
        pages: doc.pages.length
      }
    }
  };

  if (errors.length > 0) return failResult<ProjectedScene>(errors, warnings);

  const sceneValidation = validateScene(scene, { sources });
  if (!sceneValidation.ok) {
    return failResult<ProjectedScene>(
      sceneValidation.errors.map((error) => ({ ...error, stage: STAGE })),
      [...warnings, ...sceneValidation.warnings]
    );
  }
  warnings.push(...sceneValidation.warnings);

  return okResult<ProjectedScene>(
    {
      scene,
      sources,
      assets: outputAssets,
      warnings,
      degraded: [...degraded, ...(doc.compatibility.degraded ?? [])],
      pageId: page.id,
      ...(artboard ? { frameId: artboard.id } : {})
    },
    warnings
  );
}
