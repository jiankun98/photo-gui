/**
 * Semantic scene validation: structure, references, limits and optional source content checks.
 * Returns structured errors; nothing is silently repaired.
 */

import {
  BLEND_MODES,
  IMAGE_FITS,
  NODE_TYPES,
  SCENE_FORMAT,
  SCENE_SCHEMA_VERSION,
  SVG_FITS,
  isGroupNode,
  sourceKindOf,
  type CanvasNode,
  type GroupNode,
  type Scene,
  type SceneNode,
  type SourceRef,
  type SvgNode
} from './types.js';
import type { CgErrorShape, Result } from './errors.js';
import { failResult, okResult } from './errors.js';
import { LIMITS } from './limits.js';
import { checkRelativePath, checkSourcePath } from './paths.js';
import { validateSceneEnvelope } from './scene-schema.js';
import { checkCanvasSource, checkCssSource, checkSvgSource } from './source-checks.js';
import { findUnsafeStyleValue, validateStyleMap } from './style.js';

export interface ValidateSceneOptions {
  /** Source contents by package path; enables content checks and existence checks. */
  sources?: Map<string, string>;
  /** Reject unknown top-level extensions instead of ignoring them. */
  strictExtensions?: boolean;
}

const ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const CLASS_PATTERN = /^-?[A-Za-z_][A-Za-z0-9_-]*$/;

function err(
  code: string,
  message: string,
  extra: Partial<CgErrorShape> = {}
): CgErrorShape {
  return { code, message, stage: 'scene.validate', ...extra };
}

function warn(code: string, message: string, extra: Partial<CgErrorShape> = {}): CgErrorShape {
  return { code, message, stage: 'scene.validate', ...extra };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function validateFrame(frame: unknown, nodeId: string, path: string, errors: CgErrorShape[]): void {
  if (!frame || typeof frame !== 'object') {
    errors.push(err('SCENE_INVALID_FRAME', 'Node frame is missing', { nodeId, path }));
    return;
  }
  const f = frame as Record<string, unknown>;
  for (const key of ['x', 'y', 'width', 'height']) {
    if (!isFiniteNumber(f[key])) {
      errors.push(
        err('SCENE_INVALID_FRAME', `Frame ${key} must be a finite number`, {
          nodeId,
          path: `${path}.frame.${key}`
        })
      );
    }
  }
  if (isFiniteNumber(f.width) && f.width < 0) {
    errors.push(err('SCENE_INVALID_FRAME', 'Frame width must be >= 0', { nodeId, path: `${path}.frame.width` }));
  }
  if (isFiniteNumber(f.height) && f.height < 0) {
    errors.push(err('SCENE_INVALID_FRAME', 'Frame height must be >= 0', { nodeId, path: `${path}.frame.height` }));
  }
}

function validateSourceRef(
  ref: unknown,
  expectedExtension: '.css' | '.svg' | '.js',
  nodeId: string | undefined,
  path: string,
  errors: CgErrorShape[]
): ref is SourceRef {
  if (!ref || typeof ref !== 'object') {
    errors.push(err('SCENE_SOURCE_INVALID', 'Source reference is missing', { nodeId, path }));
    return false;
  }
  const source = ref as Record<string, unknown>;
  if (typeof source.path !== 'string') {
    errors.push(err('SCENE_SOURCE_INVALID', 'Source path must be a string', { nodeId, path: `${path}.path` }));
    return false;
  }
  const check = checkSourcePath(source.path, expectedExtension);
  if (!check.ok) {
    errors.push(
      err('SCENE_SOURCE_PATH_INVALID', `Invalid source path "${source.path}": ${check.reason}`, {
        nodeId,
        path: `${path}.path`,
        suggestion: 'Sources must be relative files under nodes/ with the matching extension'
      })
    );
    return false;
  }
  if (typeof source.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(source.sha256)) {
    errors.push(
      err('SCENE_SOURCE_HASH_INVALID', 'Source sha256 must be 64 lowercase hex characters', {
        nodeId,
        path: `${path}.sha256`
      })
    );
    return false;
  }
  return true;
}

export function validateScene(value: unknown, options: ValidateSceneOptions = {}): Result<Scene> {
  const errors: CgErrorShape[] = [];
  const warnings: CgErrorShape[] = [];

  const envelopeErrors = validateSceneEnvelope(value);
  if (envelopeErrors.length > 0) {
    return failResult<Scene>(envelopeErrors, warnings);
  }

  const scene = value as Scene;

  if (scene.format !== SCENE_FORMAT) {
    errors.push(err('SCENE_FORMAT_INVALID', `format must be "${SCENE_FORMAT}"`, { path: '$.format' }));
  }
  if (scene.schemaVersion !== SCENE_SCHEMA_VERSION) {
    errors.push(
      err(
        'SCENE_SCHEMA_VERSION_UNSUPPORTED',
        `schemaVersion ${scene.schemaVersion} is not supported (expected ${SCENE_SCHEMA_VERSION})`,
        { path: '$.schemaVersion', suggestion: 'Migrate the scene explicitly before reading it' }
      )
    );
    return failResult<Scene>(errors, warnings);
  }

  const fontIds = new Set<string>();
  const imageIds = new Set<string>();
  const assetIds = new Set<string>();

  for (const font of scene.assets?.fonts ?? []) {
    if (assetIds.has(font.id)) {
      errors.push(err('SCENE_ASSET_ID_DUPLICATE', `Duplicate asset id "${font.id}"`, { assetId: font.id }));
    }
    assetIds.add(font.id);
    fontIds.add(font.id);
    const check = checkRelativePath(font.path);
    if (!check.ok) {
      errors.push(err('SCENE_ASSET_PATH_INVALID', `Font path "${font.path}": ${check.reason}`, { assetId: font.id }));
    }
  }
  for (const image of scene.assets?.images ?? []) {
    if (assetIds.has(image.id)) {
      errors.push(err('SCENE_ASSET_ID_DUPLICATE', `Duplicate asset id "${image.id}"`, { assetId: image.id }));
    }
    assetIds.add(image.id);
    imageIds.add(image.id);
    const check = checkRelativePath(image.path);
    if (!check.ok) {
      errors.push(err('SCENE_ASSET_PATH_INVALID', `Image path "${image.path}": ${check.reason}`, { assetId: image.id }));
    }
  }

  const styleIds = new Set<string>();
  for (const [index, style] of (scene.styles ?? []).entries()) {
    const path = `$.styles[${index}]`;
    if (styleIds.has(style.id)) {
      errors.push(err('SCENE_STYLE_ID_DUPLICATE', `Duplicate stylesheet id "${style.id}"`, { path }));
    }
    styleIds.add(style.id);
    validateSourceRef(style.source, '.css', undefined, `${path}.source`, errors);
  }

  const sources = options.sources;
  const referencedSources = new Set<string>();

  if (sources) {
    for (const style of scene.styles ?? []) {
      referencedSources.add(style.source.path);
      const content = sources.get(style.source.path);
      if (content === undefined) {
        errors.push(
          err('SCENE_SOURCE_NOT_FOUND', `Stylesheet source "${style.source.path}" is missing`, {
            path: style.source.path
          })
        );
      } else {
        errors.push(...checkCssSource(content, style.source.path));
      }
    }
  }

  const nodeIds = new Set<string>();
  let nodeCount = 0;
  const imageAssetPaths = new Set<string>((scene.assets?.images ?? []).map((image) => image.path));

  const visit = (node: SceneNode, path: string, depth: number, offsetX: number, offsetY: number): void => {
    nodeCount += 1;
    if (nodeCount > LIMITS.maxNodes) {
      errors.push(err('SCENE_TOO_MANY_NODES', `Scene exceeds ${LIMITS.maxNodes} nodes`, { path }));
      return;
    }
    if (depth > LIMITS.maxGroupDepth) {
      errors.push(err('SCENE_TOO_DEEP', `Group nesting exceeds ${LIMITS.maxGroupDepth}`, { nodeId: node.id, path }));
      return;
    }

    const record = node as unknown as Record<string, unknown>;
    const nodeId = typeof node.id === 'string' ? node.id : '(unknown)';

    if (typeof node.id !== 'string' || !ID_PATTERN.test(node.id)) {
      errors.push(
        err('SCENE_NODE_ID_INVALID', `Node id "${String(node.id)}" must match [A-Za-z0-9_-]+`, { path: `${path}.id` })
      );
    } else if (nodeIds.has(node.id)) {
      errors.push(err('SCENE_NODE_ID_DUPLICATE', `Duplicate node id "${node.id}"`, { nodeId, path }));
    } else {
      nodeIds.add(node.id);
    }

    if (!NODE_TYPES.includes(node.type)) {
      if ((node.type as string) === 'html') {
        errors.push(
          err('SCENE_HTML_NODE_FORBIDDEN', 'HTML nodes are not allowed: HTML is a compile output only', {
            nodeId,
            path,
            suggestion: 'Use box/text nodes with scene stylesheets, or an svg/canvas node'
          })
        );
      } else {
        errors.push(err('SCENE_NODE_TYPE_UNKNOWN', `Unknown node type "${String(node.type)}"`, { nodeId, path }));
      }
      return;
    }

    validateFrame(node.frame, nodeId, path, errors);

    if (node.opacity !== undefined && (typeof node.opacity !== 'number' || node.opacity < 0 || node.opacity > 1)) {
      errors.push(err('SCENE_INVALID_OPACITY', 'opacity must be within 0..1', { nodeId, path: `${path}.opacity` }));
    }
    if (
      node.rotation !== undefined &&
      (typeof node.rotation !== 'number' || node.rotation < -360 || node.rotation > 360)
    ) {
      errors.push(
        err('SCENE_INVALID_ROTATION', 'rotation must be within -360..360', { nodeId, path: `${path}.rotation` })
      );
    }
    if (node.blendMode !== undefined && !BLEND_MODES.includes(node.blendMode)) {
      errors.push(
        err('SCENE_INVALID_BLEND_MODE', `blendMode "${node.blendMode}" is not supported`, {
          nodeId,
          path: `${path}.blendMode`
        })
      );
    }
    if (node.transformOrigin !== undefined) {
      const unsafe = typeof node.transformOrigin === 'string' ? findUnsafeStyleValue(node.transformOrigin) : 'must be a string';
      if (unsafe) {
        errors.push(
          err('SCENE_INVALID_TRANSFORM_ORIGIN', `transformOrigin is invalid: ${unsafe}`, {
            nodeId,
            path: `${path}.transformOrigin`
          })
        );
      }
    }
    if (node.classes !== undefined) {
      if (!Array.isArray(node.classes)) {
        errors.push(err('SCENE_INVALID_CLASSES', 'classes must be an array of strings', { nodeId, path: `${path}.classes` }));
      } else {
        const seen = new Set<string>();
        for (const className of node.classes) {
          if (typeof className !== 'string' || !CLASS_PATTERN.test(className)) {
            errors.push(
              err('SCENE_INVALID_CLASSES', `class "${String(className)}" is not a CSS identifier`, {
                nodeId,
                path: `${path}.classes`
              })
            );
            continue;
          }
          if (className.startsWith('cg-')) {
            errors.push(
              err('SCENE_RESERVED_CLASS', `class "${className}" uses the reserved cg- prefix`, {
                nodeId,
                path: `${path}.classes`
              })
            );
          }
          if (seen.has(className)) {
            errors.push(err('SCENE_DUPLICATE_CLASS', `class "${className}" is repeated`, { nodeId, path: `${path}.classes` }));
          }
          seen.add(className);
        }
      }
    }
    if (node.clip !== undefined && node.clip !== null) {
      const clip = node.clip as unknown as Record<string, unknown>;
      if (clip.type !== 'rect' || !isFiniteNumber(clip.radius) || clip.radius < 0) {
        errors.push(
          err('SCENE_INVALID_CLIP', 'clip must be { type: "rect", radius >= 0 } or null', {
            nodeId,
            path: `${path}.clip`
          })
        );
      }
    }

    if (node.style !== undefined) {
      errors.push(
        ...validateStyleMap(node.style, {
          nodeId,
          path: `${path}.style`,
          allowTextVerticalAlign: node.type === 'text',
          imageAssetPaths
        })
      );
    }

    const absoluteX = offsetX + (isFiniteNumber(node.frame?.x) ? node.frame.x : 0);
    const absoluteY = offsetY + (isFiniteNumber(node.frame?.y) ? node.frame.y : 0);
    const width = isFiniteNumber(node.frame?.width) ? node.frame.width : 0;
    const height = isFiniteNumber(node.frame?.height) ? node.frame.height : 0;
    if (
      node.visible !== false &&
      (absoluteX + width < 0 ||
        absoluteY + height < 0 ||
        absoluteX > scene.canvas.width ||
        absoluteY > scene.canvas.height)
    ) {
      warnings.push(
        warn('SCENE_NODE_OUT_OF_CANVAS', `Node "${nodeId}" is fully outside the canvas`, { nodeId, path })
      );
    }

    switch (node.type) {
      case 'group': {
        const children = (node as GroupNode).children;
        if (!Array.isArray(children)) {
          errors.push(err('SCENE_GROUP_CHILDREN_INVALID', 'group.children must be an array', { nodeId, path: `${path}.children` }));
          break;
        }
        children.forEach((child, index) => {
          visit(child, `${path}.children[${index}]`, depth + 1, absoluteX, absoluteY);
        });
        break;
      }
      case 'box': {
        for (const forbidden of ['children', 'text', 'html', 'source']) {
          if (forbidden in record) {
            errors.push(
              err('SCENE_BOX_CONTENT_FORBIDDEN', `box nodes must not define "${forbidden}"`, {
                nodeId,
                path: `${path}.${forbidden}`,
                suggestion: 'Use text nodes for copy and group nodes for composition'
              })
            );
          }
        }
        break;
      }
      case 'text': {
        if (typeof node.text !== 'string') {
          errors.push(err('SCENE_TEXT_INVALID', 'text must be a string', { nodeId, path: `${path}.text` }));
        } else if (node.text.length > LIMITS.maxTextChars) {
          errors.push(
            err('SCENE_TEXT_TOO_LONG', `text exceeds ${LIMITS.maxTextChars} characters`, {
              nodeId,
              path: `${path}.text`
            })
          );
        }
        if (typeof node.fontAsset !== 'string' || node.fontAsset.length === 0) {
          errors.push(
            err('SCENE_FONT_REQUIRED', 'text.fontAsset is required and must reference a registered font', {
              nodeId,
              path: `${path}.fontAsset`,
              suggestion: 'Register a font in assets.fonts and reference its id'
            })
          );
        } else if (!fontIds.has(node.fontAsset)) {
          errors.push(
            err('SCENE_FONT_NOT_FOUND', `text node references unknown font asset "${node.fontAsset}"`, {
              nodeId,
              path: `${path}.fontAsset`
            })
          );
        }
        break;
      }
      case 'image': {
        if (!imageIds.has(node.asset)) {
          errors.push(
            err('SCENE_IMAGE_NOT_FOUND', `image node references unknown asset "${node.asset}"`, {
              nodeId,
              path: `${path}.asset`
            })
          );
        }
        if (node.fit !== undefined && !IMAGE_FITS.includes(node.fit)) {
          errors.push(
            err('SCENE_IMAGE_FIT_INVALID', `fit "${node.fit}" is not supported`, { nodeId, path: `${path}.fit` })
          );
        }
        if (node.position !== undefined && typeof node.position !== 'string') {
          errors.push(
            err('SCENE_IMAGE_POSITION_INVALID', 'position must be an object-position string', {
              nodeId,
              path: `${path}.position`
            })
          );
        }
        break;
      }
      case 'svg': {
        const svgNode = node as SvgNode;
        if (svgNode.fit !== undefined && !SVG_FITS.includes(svgNode.fit)) {
          errors.push(
            err('SCENE_SVG_FIT_INVALID', `fit "${svgNode.fit}" is not supported`, { nodeId, path: `${path}.fit` })
          );
        }
        if (validateSourceRef(svgNode.source, '.svg', nodeId, `${path}.source`, errors) && sources) {
          referencedSources.add(svgNode.source.path);
          const content = sources.get(svgNode.source.path);
          if (content === undefined) {
            errors.push(
              err('SCENE_SOURCE_NOT_FOUND', `SVG source "${svgNode.source.path}" is missing`, {
                nodeId,
                path: svgNode.source.path
              })
            );
          } else {
            errors.push(...checkSvgSource(content, svgNode.source.path));
          }
        }
        break;
      }
      case 'canvas': {
        const canvasNode = node as CanvasNode;
        if (canvasNode.renderer !== 'canvas2d') {
          errors.push(
            err('SCENE_CANVAS_RENDERER_UNSUPPORTED', `renderer "${canvasNode.renderer}" is not supported in phase 1`, {
              nodeId,
              path: `${path}.renderer`
            })
          );
        }
        if (canvasNode.apiVersion !== 1) {
          errors.push(
            err('SCENE_CANVAS_API_UNSUPPORTED', `canvas apiVersion ${canvasNode.apiVersion} is not supported`, {
              nodeId,
              path: `${path}.apiVersion`
            })
          );
        }
        if (!Number.isInteger(canvasNode.seed)) {
          errors.push(err('SCENE_CANVAS_SEED_INVALID', 'canvas seed must be an integer', { nodeId, path: `${path}.seed` }));
        }
        if (validateSourceRef(canvasNode.source, '.js', nodeId, `${path}.source`, errors) && sources) {
          referencedSources.add(canvasNode.source.path);
          const content = sources.get(canvasNode.source.path);
          if (content === undefined) {
            errors.push(
              err('SCENE_SOURCE_NOT_FOUND', `Canvas source "${canvasNode.source.path}" is missing`, {
                nodeId,
                path: canvasNode.source.path
              })
            );
          } else {
            errors.push(...checkCanvasSource(content, canvasNode.source.path, { expectedId: nodeId }));
          }
        }
        break;
      }
    }
  };

  const root = scene.root;
  if (!root || root.type !== 'group') {
    errors.push(err('SCENE_ROOT_INVALID', 'root must be a group node', { path: '$.root' }));
  } else {
    if (
      root.frame.x !== 0 ||
      root.frame.y !== 0 ||
      root.frame.width !== scene.canvas.width ||
      root.frame.height !== scene.canvas.height
    ) {
      errors.push(
        err('SCENE_ROOT_FRAME_INVALID', 'root frame must equal the canvas frame at 0,0', {
          nodeId: root.id,
          path: '$.root.frame'
        })
      );
    }
    visit(root, '$.root', 0, 0, 0);
  }

  if (sources) {
    for (const path of sources.keys()) {
      if (!referencedSources.has(path) && !path.endsWith('.css')) continue;
      if (sourceKindOf(path) === undefined) {
        errors.push(err('SCENE_SOURCE_EXTENSION_INVALID', `Source "${path}" has an unsupported extension`, { path }));
      }
    }
  }

  return errors.length > 0 ? failResult<Scene>(errors, warnings) : okResult(scene, warnings);
}

/** Flatten the node tree in paint order. */
export function flattenNodes(root: SceneNode): SceneNode[] {
  const out: SceneNode[] = [];
  const walk = (node: SceneNode): void => {
    out.push(node);
    if (isGroupNode(node)) node.children.forEach(walk);
  };
  walk(root);
  return out;
}

export function findNode(root: SceneNode, id: string): SceneNode | undefined {
  if (root.id === id) return root;
  if (isGroupNode(root)) {
    for (const child of root.children) {
      const found = findNode(child, id);
      if (found) return found;
    }
  }
  return undefined;
}
