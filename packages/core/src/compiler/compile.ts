/**
 * Scene → deterministic HTML compiler.
 * The compiler is the only producer of HTML: agents never supply markup.
 *
 * Cascade order inside the stage Shadow Root (ADR 0009):
 *   tokens (--*) → compiler base rules → node generated rules (frame + common + style)
 *   → scene styles (array order) → clip guarantee
 *
 * Node styles are emitted as `[data-cg-id="..."]` rules, never as inline `style`
 * attributes, so scene CSS can override them.
 */

import { cgError } from '../schema/errors.js';
import { styleMapToDeclarations, toCssPropertyName, type StyleMap } from '../schema/style.js';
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

export const COMPILER_VERSION = '0.1.0';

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

function px(value: number): string {
  return `${value}px`;
}

/** CSS attribute selector value escaping for node ids. */
function selectorId(id: string): string {
  return id.replace(/["\\]/g, (char) => `\\${char}`);
}

export function fontAliasOf(fontAssetId: string): string {
  return `CG Font ${fontAssetId}`;
}

/**
 * Ensure the bound font alias leads the font stack so no system font is silently used.
 *
 * When the node's `style.fontFamily` already names a concrete family (e.g. a system-font
 * fallback emitted by the UDD projector for a font with no bytes), the alias is still
 * prepended: it has no `@font-face` rule, so the browser skips it and lands on the real
 * family. Keeping the alias first preserves the "bound font wins" invariant for every
 * other case.
 */
export function ensureFontAlias(fontFamily: string | undefined, fontAssetId: string): string {
  const alias = fontAliasOf(fontAssetId);
  if (!fontFamily || fontFamily.trim() === '') return `"${alias}"`;
  if (fontFamily.includes(alias)) return fontFamily;
  return `"${alias}", ${fontFamily}`;
}

const URL_PATTERN = /url\(\s*(['"]?)([^)'"]*)\1\s*\)/gi;

/**
 * Rewrite package-relative `url()` targets. `#fragment` and inline `data:` URLs are
 * already self-contained and must be left untouched.
 */
function rewriteCssUrls(css: string, resolve: (target: string) => string): string {
  return css.replace(URL_PATTERN, (match, _quote: string, target: string) => {
    const trimmed = target.trim();
    if (trimmed.startsWith('#') || /^data:/i.test(trimmed)) return match;
    return `url("${resolve(trimmed)}")`;
  });
}

export function compileScene(
  scene: Scene,
  assets: CompileAssets,
  options: CompileOptions = {}
): CompiledDocument {
  const assetMode = options.assetMode ?? 'inline';
  const prefix = options.assetUrlPrefix ?? '';
  const canvasNodeIds: string[] = [];
  const generatedRules: string[] = [];
  const clipRules: string[] = [];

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

  /** Rewrite a package-relative `url()` target found in CSS text or a node style value. */
  const resolveCssUrl = (target: string): string => assetSrc(target.trim());

  const rewriteStyleUrls = (value: string): string => rewriteCssUrls(value, resolveCssUrl);

  const nodeDeclarations = (node: SceneNode): string[] => {
    const declarations = [
      `left:${px(node.frame.x)}`,
      `top:${px(node.frame.y)}`,
      `width:${px(node.frame.width)}`,
      `height:${px(node.frame.height)}`
    ];
    if (node.opacity !== undefined && node.opacity !== 1) declarations.push(`opacity:${node.opacity}`);
    if (node.rotation) declarations.push(`transform:rotate(${node.rotation}deg)`);
    if (node.transformOrigin) declarations.push(`transform-origin:${node.transformOrigin}`);
    if (node.blendMode && node.blendMode !== 'normal') declarations.push(`mix-blend-mode:${node.blendMode}`);
    return declarations;
  };

  const styleDeclarations = (style: StyleMap | undefined, extra: string[] = []): string[] => {
    const declarations = styleMapToDeclarations(style).map(rewriteStyleUrls);
    return [...declarations, ...extra];
  };

  const pushRule = (selector: string, declarations: string[]): void => {
    if (declarations.length === 0) return;
    generatedRules.push(`${selector}{${declarations.join(';')}}`);
  };

  const wrapperAttributes = (node: SceneNode): string => {
    const attributes = [
      `id="cg-node-${escapeAttribute(node.id)}"`,
      `data-cg-id="${escapeAttribute(node.id)}"`,
      `data-cg-type="${node.type}"`
    ];
    if (node.clip) attributes.push('data-cg-clip="rect"');
    const classes = node.classes ?? [];
    if (classes.length > 0) attributes.push(`class="${escapeAttribute(classes.join(' '))}"`);
    if (node.name) attributes.push(`data-cg-name="${escapeAttribute(node.name)}"`);
    return attributes.join(' ');
  };

  const emitWrapperRule = (node: SceneNode, extra: string[] = [], style?: StyleMap): void => {
    pushRule(`[data-cg-id="${selectorId(node.id)}"]`, [
      ...nodeDeclarations(node),
      ...styleDeclarations(style ?? node.style, extra)
    ]);
    if (node.clip) {
      clipRules.push(
        `[data-cg-id="${selectorId(node.id)}"][data-cg-clip]{overflow:hidden;border-radius:${px(node.clip.radius)}}`
      );
    }
  };

  const emitText = (node: TextNode): string => {
    const style: StyleMap = { ...(node.style ?? {}) };
    const font = scene.assets?.fonts?.find((asset) => asset.id === node.fontAsset);
    if (font?.source === 'system-fallback') {
      style.fontFamily = typeof style.fontFamily === 'string' ? style.fontFamily : `"${font.family}", sans-serif`;
    } else {
      style.fontFamily = ensureFontAlias(typeof style.fontFamily === 'string' ? style.fontFamily : undefined, node.fontAsset);
    }
    const vertical = typeof style.verticalAlign === 'string' ? style.verticalAlign : 'top';
    const alignItems = vertical === 'center' ? 'center' : vertical === 'bottom' ? 'flex-end' : 'flex-start';
    emitWrapperRule(node, [`display:flex`, `align-items:${alignItems}`], style);
    return (
      `<div ${wrapperAttributes(node)}>` +
      `<span data-cg-text data-cg-font-asset="${escapeAttribute(node.fontAsset)}">` +
      `${escapeText(node.text)}</span>` +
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
    emitWrapperRule(node);
    pushRule(`[data-cg-id="${selectorId(node.id)}"] > img`, [
      `object-fit:${node.fit ?? 'cover'}`,
      `object-position:${node.position ?? '50% 50%'}`
    ]);
    return (
      `<div ${wrapperAttributes(node)}>` +
      `<img data-cg-asset="${escapeAttribute(node.asset)}" src="${escapeAttribute(src)}" ` +
      `alt="${escapeAttribute(node.alt ?? '')}">` +
      `</div>`
    );
  };

  const emitSvg = (node: SvgNode): string => {
    const source = requireSource(node.source.path, 'SVG');
    const fit = node.fit ?? 'contain';
    let markup = source;
    if (fit === 'cover' || fit === 'fill') {
      const ratio = fit === 'cover' ? 'xMidYMid slice' : 'none';
      markup = markup.replace(/<svg\b([^>]*)>/i, (_match, attrs: string) => {
        const cleaned = attrs.replace(/\spreserveAspectRatio="[^"]*"/i, '');
        return `<svg${cleaned} preserveAspectRatio="${ratio}">`;
      });
    }
    emitWrapperRule(node);
    return (
      `<div ${wrapperAttributes(node)} data-cg-svg data-cg-fit="${fit}">` +
      `<template>${markup}</template>` +
      `</div>`
    );
  };

  const emitCanvas = (node: CanvasNode): string => {
    canvasNodeIds.push(node.id);
    emitWrapperRule(node);
    return (
      `<div ${wrapperAttributes(node)}>` +
      `<canvas data-cg-canvas-id="${escapeAttribute(node.id)}"></canvas>` +
      `</div>`
    );
  };

  const emitNode = (node: SceneNode, sceneAssets: Scene['assets']): string => {
    // `visible: false` nodes stay in the scene but are neither compiled nor rendered.
    if (node.visible === false) return '';
    switch (node.type) {
      case 'group': {
        const group = node as GroupNode;
        const children = group.children.map((child) => emitNode(child, sceneAssets)).join('');
        emitWrapperRule(group);
        return `<div ${wrapperAttributes(group)}>${children}</div>`;
      }
      case 'box':
        emitWrapperRule(node);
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

  const rootVisible = scene.root.visible !== false;
  const stageBody = rootVisible
    ? scene.root.children.map((child) => emitNode(child, scene.assets)).join('')
    : '';

  if (rootVisible) {
    const rootDeclarations: string[] = [];
    if (scene.root.opacity !== undefined && scene.root.opacity !== 1) {
      rootDeclarations.push(`opacity:${scene.root.opacity}`);
    }
    if (scene.root.rotation) rootDeclarations.push(`transform:rotate(${scene.root.rotation}deg)`);
    if (scene.root.transformOrigin) rootDeclarations.push(`transform-origin:${scene.root.transformOrigin}`);
    if (scene.root.blendMode && scene.root.blendMode !== 'normal') {
      rootDeclarations.push(`mix-blend-mode:${scene.root.blendMode}`);
    }
    pushRule('#cg-stage', [...rootDeclarations, ...styleDeclarations(scene.root.style)]);
    if (scene.root.clip) {
      clipRules.push(`#cg-stage{overflow:hidden;border-radius:${px(scene.root.clip.radius)}}`);
    }
  }

  const fonts = scene.assets?.fonts ?? [];
  // 无字节的占位字体（`source: 'system-fallback'`）不生成 @font-face：
  // 它的 path 没有对应资源，生成坏规则只会让浏览器多一次无效请求。
  // 文字节点此时已在 style.fontFamily 中给出宿主字体族，由宿主解析。
  const fontFaces = fonts
    .filter((font) => font.source !== 'system-fallback')
    .map(
      (font) =>
        `@font-face{font-family:'${fontAliasOf(font.id)}';src:url('${assetSrc(font.path)}');` +
        `font-weight:${font.weight};font-style:${font.style};font-display:block}`
    )
    .join('\n');

  const tokenDeclarations = Object.entries(scene.tokens?.cssVariables ?? {})
    .map(([name, value]) => `${name}:${value}`)
    .join(';');

  const background = scene.canvas.background ?? '#ffffff';

  const tokensCss =
    `:host{display:block}\n` +
    `#cg-stage{position:relative;width:${scene.canvas.width}px;height:${scene.canvas.height}px;` +
    `overflow:hidden;background:${background}${tokenDeclarations ? `;${tokenDeclarations}` : ''}}`;

  const baseCss =
    `[data-cg-id]{position:absolute;box-sizing:border-box;transform-origin:50% 50%}\n` +
    `[data-cg-type="text"]{overflow:visible}\n` +
    `[data-cg-text]{display:block;flex:1 1 auto;min-width:0;margin:0}\n` +
    `[data-cg-id] > img,[data-cg-id] > canvas{display:block;width:100%;height:100%}`;

  const generatedCss = generatedRules.join('\n');
  const clipCss = clipRules.join('\n');

  const stageStyles = (scene.styles ?? [])
    .map((style) => {
      const css = rewriteCssUrls(requireSource(style.source.path, 'CSS'), resolveCssUrl);
      return `<style data-cg-stylesheet="${escapeAttribute(style.id)}">${escapeStyleBlock(css)}</style>`;
    })
    .join('\n');

  const documentCss =
    `html,body{margin:0;padding:0;width:${scene.canvas.width}px;height:${scene.canvas.height}px;overflow:hidden}\n` +
    fontFaces;

  const canvasNodes = collectCanvasNodes(scene).filter((node) => node.visible !== false);

  const config = {
    canvas: {
      width: scene.canvas.width,
      height: scene.canvas.height,
      deviceScaleFactor: scene.canvas.deviceScaleFactor ?? 1
    },
    tokens: scene.tokens?.cssVariables ?? {},
    fonts: fonts.filter((font) => font.source !== 'system-fallback').map((font) => ({ id: font.id, family: fontAliasOf(font.id) })),
    images: (scene.assets?.images ?? []).map((image) => ({ id: image.id, src: assetSrc(image.path) })),
    canvases: canvasNodes.map((node) => ({
      id: node.id,
      width: node.frame.width,
      height: node.frame.height,
      deviceScaleFactor: scene.canvas.deviceScaleFactor ?? 1,
      seed: node.seed,
      params: node.params ?? {}
    }))
  };

  const canvasScripts = canvasNodes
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
    `<style data-cg-layer="tokens">${escapeStyleBlock(tokensCss)}</style>\n` +
    `<style data-cg-layer="base">${escapeStyleBlock(baseCss)}</style>\n` +
    `<style data-cg-layer="generated">${escapeStyleBlock(generatedCss)}</style>\n` +
    `${stageStyles}\n` +
    `<style data-cg-layer="clip">${escapeStyleBlock(clipCss)}</style>\n` +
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

/** Normalized CSS property name for a style key; exported for tests and tooling. */
export { toCssPropertyName };
