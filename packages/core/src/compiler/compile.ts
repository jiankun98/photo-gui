/**
 * Scene → deterministic HTML compiler.
 * The compiler is the only producer of HTML: agents never supply markup.
 */

import { cgError } from '../schema/errors.js';
import {
  isGroupNode,
  type CanvasNode,
  type GroupNode,
  type ImageNode,
  type Scene,
  type SceneNode,
  type SvgNode,
  type TextNode
} from '../schema/types.js';
import { CANVAS_RUNTIME_SOURCE } from './runtime.js';

export interface CompileAssets {
  /** CSS / SVG / Canvas source text by package path. */
  getSource(path: string): string | undefined;
  /** Binary asset by package path. Only required for inline mode. */
  getAsset(path: string): { mime: string; base64: string } | undefined;
}

export interface CompileOptions {
  /** `inline` embeds assets as data URLs (standalone HTML); `url` references them. */
  assetMode?: 'inline' | 'url';
  assetUrlPrefix?: string;
  title?: string;
}

export interface CompiledDocument {
  html: string;
  width: number;
  height: number;
  canvasNodeIds: string[];
}

const STAGE = 'compile';

function escapeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttribute(value: string): string {
  return escapeText(value).replace(/"/g, '&quot;');
}

function escapeStyleBlock(css: string): string {
  return css.replace(/<\/style/gi, '<\\/style');
}

function escapeScriptBlock(code: string): string {
  return code.replace(/<\/script/gi, '<\\/script');
}

function numberToCss(value: number): string {
  return Number.isInteger(value) ? `${value}px` : `${value}px`;
}

function fontFamilyOf(assetId: string): string {
  return `CG Font ${assetId}`;
}

export function compileScene(
  scene: Scene,
  assets: CompileAssets,
  options: CompileOptions = {}
): CompiledDocument {
  const assetMode = options.assetMode ?? 'inline';
  const prefix = options.assetUrlPrefix ?? '';
  const canvasNodeIds: string[] = [];

  const requireSource = (path: string, kind: string): string => {
    const source = assets.getSource(path);
    if (source === undefined) {
      throw cgError('COMPILE_SOURCE_NOT_FOUND', STAGE, `${kind} source "${path}" is missing`, { path });
    }
    return source;
  };

  const assetSrc = (path: string): string => {
    if (assetMode === 'url') return `${prefix}${path}`;
    const asset = assets.getAsset(path);
    if (!asset) {
      throw cgError('COMPILE_ASSET_NOT_FOUND', STAGE, `Asset "${path}" is missing`, { path });
    }
    return `data:${asset.mime};base64,${asset.base64}`;
  };

  const requireAsset = (path: string): string => {
    const asset = assets.getAsset(path);
    if (!asset) {
      throw cgError('COMPILE_ASSET_NOT_FOUND', STAGE, `Asset "${path}" is missing`, { path });
    }
    return asset.mime;
  };

  const wrapperStyle = (node: SceneNode): string => {
    const parts = [
      `left:${numberToCss(node.frame.x)}`,
      `top:${numberToCss(node.frame.y)}`,
      `width:${numberToCss(node.frame.width)}`,
      `height:${numberToCss(node.frame.height)}`
    ];
    if (node.opacity !== undefined && node.opacity !== 1) parts.push(`opacity:${node.opacity}`);
    if (node.rotation) parts.push(`transform:rotate(${node.rotation}deg)`);
    if (node.transformOrigin) parts.push(`transform-origin:${node.transformOrigin}`);
    if (node.blendMode && node.blendMode !== 'normal') parts.push(`mix-blend-mode:${node.blendMode}`);
    if (node.visible === false) parts.push('display:none');
    if (node.clip) parts.push('overflow:hidden', `border-radius:${numberToCss(node.clip.radius)}`);
    return parts.join(';');
  };

  const wrapperAttributes = (node: SceneNode, extraStyle = ''): string => {
    const classes = (node.classes ?? []).join(' ');
    const style = extraStyle ? `${wrapperStyle(node)};${extraStyle}` : wrapperStyle(node);
    const attributes = [
      `id="cg-node-${escapeAttribute(node.id)}"`,
      `data-cg-id="${escapeAttribute(node.id)}"`,
      `data-cg-type="${node.type}"`,
      `style="${escapeAttribute(style)}"`
    ];
    if (classes) attributes.push(`class="${escapeAttribute(classes)}"`);
    if (node.name) attributes.push(`data-cg-name="${escapeAttribute(node.name)}"`);
    return attributes.join(' ');
  };

  const emitText = (node: TextNode): string => {
    const style = node.style;
    const align = style.textAlign ?? 'left';
    const vertical = style.verticalAlign ?? 'top';
    const alignItems = vertical === 'middle' ? 'center' : vertical === 'bottom' ? 'flex-end' : 'flex-start';
    const inner = [
      `font-family:'${fontFamilyOf(node.fontAsset)}'`,
      `font-size:${numberToCss(style.fontSize)}`,
      `color:${style.color}`,
      `text-align:${align}`,
      `white-space:${style.whiteSpace ?? 'normal'}`,
      'flex:1 1 auto',
      'display:block'
    ];
    if (style.fontWeight !== undefined) inner.push(`font-weight:${style.fontWeight}`);
    if (style.fontStyle) inner.push(`font-style:${style.fontStyle}`);
    if (style.lineHeight !== undefined) inner.push(`line-height:${style.lineHeight}`);
    if (style.letterSpacing !== undefined) inner.push(`letter-spacing:${numberToCss(style.letterSpacing)}`);
    if (style.writingMode && style.writingMode !== 'horizontal-tb') inner.push(`writing-mode:${style.writingMode}`);
    if (style.fontFamily) inner.push(`font-family:'${style.fontFamily}'`);

    return (
      `<div ${wrapperAttributes(node, `display:flex;align-items:${alignItems}`)}>` +
      `<span data-cg-text data-cg-font-asset="${escapeAttribute(node.fontAsset)}" ` +
      `style="${escapeAttribute(inner.join(';'))}">${escapeText(node.text)}</span>` +
      `</div>`
    );
  };

  const emitImage = (node: ImageNode, sceneAssets: Scene['assets']): string => {
    const asset = (sceneAssets?.images ?? []).find((image) => image.id === node.asset);
    if (!asset) {
      throw cgError('COMPILE_ASSET_NOT_FOUND', STAGE, `Image asset "${node.asset}" is missing`, {
        nodeId: node.id,
        assetId: node.asset
      });
    }
    const src = assetSrc(asset.path);
    const imgStyle = [
      'display:block',
      'width:100%',
      'height:100%',
      `object-fit:${node.fit ?? 'cover'}`,
      `object-position:${node.position ?? '50% 50%'}`
    ].join(';');
    return (
      `<div ${wrapperAttributes(node)}>` +
      `<img data-cg-asset="${escapeAttribute(node.asset)}" src="${escapeAttribute(src)}" ` +
      `alt="${escapeAttribute(node.alt ?? '')}" style="${escapeAttribute(imgStyle)}">` +
      `</div>`
    );
  };

  const emitSvg = (node: SvgNode): string => {
    const source = requireSource(node.source.path, 'SVG');
    const fit = node.fit ?? 'contain';
    let markup = source;
    if (fit === 'cover' || fit === 'fill') {
      const ratio = fit === 'cover' ? 'xMidYMid slice' : 'none';
      markup = markup.replace(/<svg\b([^>]*)>/i, (match, attrs: string) => {
        const cleaned = attrs.replace(/\spreserveAspectRatio="[^"]*"/i, '');
        return `<svg${cleaned} preserveAspectRatio="${ratio}">`;
      });
    }
    return (
      `<div ${wrapperAttributes(node)} data-cg-svg data-cg-fit="${fit}">` +
      `<template>${markup}</template>` +
      `</div>`
    );
  };

  const emitCanvas = (node: CanvasNode): string => {
    canvasNodeIds.push(node.id);
    const canvasStyle = 'display:block;width:100%;height:100%';
    return (
      `<div ${wrapperAttributes(node)}>` +
      `<canvas data-cg-canvas-id="${escapeAttribute(node.id)}" style="${escapeAttribute(canvasStyle)}"></canvas>` +
      `</div>`
    );
  };

  const emitNode = (node: SceneNode, sceneAssets: Scene['assets']): string => {
    switch (node.type) {
      case 'group': {
        const group = node as GroupNode;
        const children = group.children.map((child) => emitNode(child, sceneAssets)).join('');
        return `<div ${wrapperAttributes(group)}>${children}</div>`;
      }
      case 'box':
        return `<div ${wrapperAttributes(node)}></div>`;
      case 'text':
        return emitText(node);
      case 'image':
        return emitImage(node, sceneAssets);
      case 'svg':
        return emitSvg(node);
      case 'canvas':
        return emitCanvas(node);
      default:
        throw cgError('COMPILE_NODE_TYPE_UNKNOWN', STAGE, `Unsupported node type "${(node as SceneNode).type}"`, {
          nodeId: (node as SceneNode).id
        });
    }
  };

  const stageBody = scene.root.children.map((child) => emitNode(child, scene.assets)).join('');

  const fonts = scene.assets?.fonts ?? [];
  const fontFaces = fonts
    .map((font) => {
      const src = assetSrc(font.path);
      if (assetMode === 'inline') requireAsset(font.path);
      return (
        `@font-face{font-family:'${fontFamilyOf(font.id)}';src:url('${src}');` +
        `font-weight:${font.weight};font-style:${font.style};font-display:block}`
      );
    })
    .join('\n');

  const tokenDeclarations = Object.entries(scene.tokens?.cssVariables ?? {})
    .map(([name, value]) => `${name}:${value}`)
    .join(';');

  const stageStyles = (scene.styles ?? [])
    .map((style) => `<style data-cg-stylesheet="${escapeAttribute(style.id)}">${escapeStyleBlock(requireSource(style.source.path, 'CSS'))}</style>`)
    .join('\n');

  const background = scene.canvas.background ?? '#ffffff';

  const baseStageCss =
    `:host{display:block}\n` +
    `#cg-stage{position:relative;width:${scene.canvas.width}px;height:${scene.canvas.height}px;` +
    `overflow:hidden;background:${background}${tokenDeclarations ? `;${tokenDeclarations}` : ''}}\n` +
    `[data-cg-id]{position:absolute;box-sizing:border-box;transform-origin:50% 50%}\n` +
    `[data-cg-type="text"]{overflow:visible}`;

  const documentCss =
    `html,body{margin:0;padding:0;width:${scene.canvas.width}px;height:${scene.canvas.height}px;overflow:hidden}\n` +
    fontFaces;

  const config = {
    canvas: {
      width: scene.canvas.width,
      height: scene.canvas.height,
      deviceScaleFactor: scene.canvas.deviceScaleFactor ?? 1
    },
    fonts: fonts.map((font) => ({ id: font.id, family: fontFamilyOf(font.id) })),
    images: (scene.assets?.images ?? []).map((image) => ({ id: image.id, src: assetSrc(image.path) })),
    canvases: collectCanvasNodes(scene).map((node) => ({
      id: node.id,
      width: node.frame.width,
      height: node.frame.height,
      deviceScaleFactor: scene.canvas.deviceScaleFactor ?? 1,
      seed: node.seed,
      params: node.params ?? {}
    }))
  };

  const canvasScripts = collectCanvasNodes(scene)
    .map(
      (node) =>
        `<script data-cg-canvas-source="${escapeAttribute(node.id)}">` +
        escapeScriptBlock(requireSource(node.source.path, 'Canvas')) +
        `</script>`
    )
    .join('\n');

  const title = options.title ?? scene.meta?.title ?? 'canvas-gui';

  const html =
    `<!DOCTYPE html>\n` +
    `<html lang="${escapeAttribute(String(scene.meta?.language ?? 'zh-CN'))}">\n` +
    `<head>\n` +
    `<meta charset="utf-8">\n` +
    `<meta name="viewport" content="width=${scene.canvas.width}, initial-scale=1">\n` +
    `<title>${escapeText(String(title))}</title>\n` +
    `<style>${escapeStyleBlock(documentCss)}</style>\n` +
    `</head>\n` +
    `<body>\n` +
    `<div id="cg-host"></div>\n` +
    `<template id="cg-template">\n` +
    `<style>${escapeStyleBlock(baseStageCss)}</style>\n` +
    `${stageStyles}\n` +
    `<div id="cg-stage" data-cg-width="${scene.canvas.width}" data-cg-height="${scene.canvas.height}">` +
    `${stageBody}</div>\n` +
    `</template>\n` +
    `<script>${escapeScriptBlock(CANVAS_RUNTIME_SOURCE)}</script>\n` +
    `<script type="application/json" id="cg-config">${escapeScriptBlock(JSON.stringify(config))}</script>\n` +
    `${canvasScripts}\n` +
    `<script>window.CG.__start();</script>\n` +
    `</body>\n` +
    `</html>\n`;

  return { html, width: scene.canvas.width, height: scene.canvas.height, canvasNodeIds };
}

function collectCanvasNodes(scene: Scene): CanvasNode[] {
  const out: CanvasNode[] = [];
  const walk = (node: SceneNode): void => {
    if (node.type === 'canvas') out.push(node);
    if (isGroupNode(node)) node.children.forEach(walk);
  };
  walk(scene.root);
  return out;
}
