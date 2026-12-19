/**
 * Immutable scene operations. Every operation validates its input, returns a new scene,
 * bumps the revision and reports what changed. Nothing writes back into the old scene.
 */

import { cgError } from '../schema/errors.js';
import {
  SCENE_FORMAT,
  SCENE_SCHEMA_VERSION,
  isGroupNode,
  type CanvasNode,
  type CanvasSpec,
  type FontAsset,
  type Frame,
  type GroupNode,
  type ImageAsset,
  type Scene,
  type SceneMeta,
  type SceneNode,
  type SourceRef,
  type StylesheetRef,
  type SvgNode
} from '../schema/types.js';
import { findNode, flattenNodes } from '../schema/validate.js';

export interface SceneChange {
  op: string;
  nodeId?: string;
  assetId?: string;
  before?: unknown;
  after?: unknown;
}

export interface SceneOpResult {
  scene: Scene;
  changed: SceneChange[];
}

const STAGE = 'scene.update';

function clone<T>(value: T): T {
  return structuredClone(value);
}

function next(scene: Scene, changed: SceneChange[]): SceneOpResult {
  return { scene: { ...scene, revision: scene.revision + 1 }, changed };
}

export interface CreateSceneInput {
  canvas: CanvasSpec;
  meta?: SceneMeta;
  tokens?: Record<string, string>;
}

export function createScene(input: CreateSceneInput): Scene {
  const { width, height } = input.canvas;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw cgError('SCENE_INVALID_CANVAS', 'scene.create', 'Canvas width and height must be positive integers', {
      suggestion: 'Use integer pixel dimensions, e.g. 1242x1660'
    });
  }
  return {
    format: SCENE_FORMAT,
    schemaVersion: SCENE_SCHEMA_VERSION,
    revision: 1,
    meta: input.meta ?? {},
    canvas: {
      unit: 'px',
      colorSpace: 'srgb',
      deviceScaleFactor: 1,
      background: '#ffffff',
      ...input.canvas
    },
    tokens: { cssVariables: input.tokens ?? {} },
    styles: [],
    assets: { fonts: [], images: [] },
    root: {
      id: 'root',
      type: 'group',
      name: 'Root',
      visible: true,
      locked: true,
      opacity: 1,
      blendMode: 'normal',
      rotation: 0,
      transformOrigin: '50% 50%',
      frame: { x: 0, y: 0, width, height },
      clip: null,
      children: []
    },
    render: { mode: 'static', time: 0, waitForReady: true, network: 'disabled', animationPolicy: 'frozen' },
    provenance: { generator: 'canvas-gui' },
    extensions: {}
  };
}

interface Located {
  parent: GroupNode | null;
  index: number;
  node: SceneNode;
}

function locate(root: GroupNode, id: string, parent: GroupNode | null = null): Located | undefined {
  if (root.id === id) return { parent, index: 0, node: root };
  for (let index = 0; index < root.children.length; index += 1) {
    const child = root.children[index]!;
    if (child.id === id) return { parent: root, index, node: child };
    if (isGroupNode(child)) {
      const found = locate(child, id, child);
      if (found) return found;
    }
  }
  return undefined;
}

function requireNode(scene: Scene, id: string): Located {
  const located = locate(scene.root, id);
  if (!located) {
    throw cgError('SCENE_NODE_NOT_FOUND', STAGE, `Node "${id}" does not exist`, {
      nodeId: id,
      suggestion: 'Query the node list before updating'
    });
  }
  return located;
}

function requireParentGroup(scene: Scene, parentId: string): { parent: GroupNode; index: number } {
  const located = requireNode(scene, parentId);
  if (!isGroupNode(located.node)) {
    throw cgError('SCENE_PARENT_NOT_GROUP', STAGE, `Node "${parentId}" cannot contain children`, {
      nodeId: parentId,
      suggestion: 'Only group nodes accept children'
    });
  }
  return { parent: located.node, index: located.index };
}

function assertIdFree(scene: Scene, id: string): void {
  if (findNode(scene.root, id)) {
    throw cgError('SCENE_NODE_ID_DUPLICATE', STAGE, `Node id "${id}" already exists`, { nodeId: id });
  }
}

export interface AddNodeOptions {
  parentId?: string;
  index?: number;
}

export function addNode(scene: Scene, node: SceneNode, options: AddNodeOptions = {}): SceneOpResult {
  const nextScene = clone(scene);
  assertIdFree(nextScene, node.id);
  const parentId = options.parentId ?? nextScene.root.id;
  const { parent } = requireParentGroup(nextScene, parentId);
  const index = options.index ?? parent.children.length;
  if (!Number.isInteger(index) || index < 0 || index > parent.children.length) {
    throw cgError('SCENE_INDEX_OUT_OF_RANGE', STAGE, `Index ${index} is out of range`, { nodeId: parentId });
  }
  parent.children.splice(index, 0, clone(node));
  return next(nextScene, [{ op: 'node.add', nodeId: node.id, after: node }]);
}

export function updateNode(scene: Scene, id: string, patch: Partial<SceneNode>): SceneOpResult {
  if ('id' in patch && patch.id !== id) {
    throw cgError('SCENE_NODE_IMMUTABLE_FIELD', STAGE, 'Node id cannot be changed', { nodeId: id });
  }
  if ('type' in patch) {
    throw cgError('SCENE_NODE_IMMUTABLE_FIELD', STAGE, 'Node type cannot be changed', { nodeId: id });
  }
  const nextScene = clone(scene);
  const { node } = requireNode(nextScene, id);
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'id' || key === 'type') continue;
    before[key] = (node as unknown as Record<string, unknown>)[key];
    after[key] = value;
    (node as unknown as Record<string, unknown>)[key] = value;
  }
  return next(nextScene, [{ op: 'node.update', nodeId: id, before, after }]);
}

export function removeNode(scene: Scene, id: string): SceneOpResult {
  if (id === scene.root.id) {
    throw cgError('SCENE_ROOT_IMMUTABLE', STAGE, 'The root node cannot be removed', { nodeId: id });
  }
  const nextScene = clone(scene);
  const { parent, index, node } = requireNode(nextScene, id);
  if (!parent) {
    throw cgError('SCENE_ROOT_IMMUTABLE', STAGE, 'The root node cannot be removed', { nodeId: id });
  }
  parent.children.splice(index, 1);
  return next(nextScene, [{ op: 'node.remove', nodeId: id, before: node }]);
}

export interface MoveNodeOptions {
  parentId?: string;
  index?: number;
}

/**
 * Reorder or reparent a node. The frame stays relative to the new parent, so reparenting
 * changes the absolute position unless the caller adjusts the frame.
 */
export function moveNode(scene: Scene, id: string, options: MoveNodeOptions): SceneOpResult {
  if (id === scene.root.id) {
    throw cgError('SCENE_ROOT_IMMUTABLE', STAGE, 'The root node cannot be moved', { nodeId: id });
  }
  const nextScene = clone(scene);
  const located = requireNode(nextScene, id);
  if (!located.parent) {
    throw cgError('SCENE_ROOT_IMMUTABLE', STAGE, 'The root node cannot be moved', { nodeId: id });
  }
  const parentId = options.parentId ?? located.parent.id;
  const { parent: target } = requireParentGroup(nextScene, parentId);
  if (target.id === id || (isGroupNode(located.node) && findNode(located.node, parentId))) {
    throw cgError('SCENE_MOVE_INTO_SELF', STAGE, 'A node cannot be moved into itself or its descendants', {
      nodeId: id
    });
  }
  located.parent.children.splice(located.index, 1);
  const index = options.index ?? target.children.length;
  const bounded = Math.max(0, Math.min(index, target.children.length));
  target.children.splice(bounded, 0, located.node);
  return next(nextScene, [{ op: 'node.move', nodeId: id, after: { parentId, index: bounded } }]);
}

export interface GroupNodesOptions {
  id: string;
  name?: string;
}

function boundingFrame(nodes: SceneNode[]): Frame {
  const x = Math.min(...nodes.map((node) => node.frame.x));
  const y = Math.min(...nodes.map((node) => node.frame.y));
  const right = Math.max(...nodes.map((node) => node.frame.x + node.frame.width));
  const bottom = Math.max(...nodes.map((node) => node.frame.y + node.frame.height));
  return { x, y, width: right - x, height: bottom - y };
}

export function groupNodes(scene: Scene, ids: string[], options: GroupNodesOptions): SceneOpResult {
  if (ids.length === 0) {
    throw cgError('SCENE_GROUP_EMPTY', STAGE, 'groupNodes requires at least one node id');
  }
  const nextScene = clone(scene);
  assertIdFree(nextScene, options.id);

  const located = ids.map((id) => requireNode(nextScene, id));
  const parentId = located[0]!.parent?.id;
  if (!parentId) {
    throw cgError('SCENE_ROOT_IMMUTABLE', STAGE, 'The root node cannot be grouped', { nodeId: located[0]!.node.id });
  }
  for (const entry of located) {
    if (entry.parent?.id !== parentId) {
      throw cgError('SCENE_GROUP_PARENT_MISMATCH', STAGE, 'All grouped nodes must share the same parent', {
        nodeId: entry.node.id,
        suggestion: 'Move the nodes under one parent before grouping'
      });
    }
  }

  const parent = located[0]!.parent!;
  const firstIndex = Math.min(...located.map((entry) => entry.index));
  const ordered = [...located].sort((a, b) => a.index - b.index).map((entry) => entry.node);
  const frame = boundingFrame(ordered);

  const group: GroupNode = {
    id: options.id,
    type: 'group',
    name: options.name,
    visible: true,
    opacity: 1,
    blendMode: 'normal',
    rotation: 0,
    transformOrigin: '50% 50%',
    frame,
    clip: null,
    children: ordered.map((node) => ({
      ...node,
      frame: { ...node.frame, x: node.frame.x - frame.x, y: node.frame.y - frame.y }
    }))
  };

  const idSet = new Set(ids);
  parent.children = parent.children.filter((child) => !idSet.has(child.id));
  parent.children.splice(Math.min(firstIndex, parent.children.length), 0, group);

  return next(nextScene, [{ op: 'node.group', nodeId: options.id, after: { ids, frame } }]);
}

export function ungroupNode(scene: Scene, id: string): SceneOpResult {
  if (id === scene.root.id) {
    throw cgError('SCENE_ROOT_IMMUTABLE', STAGE, 'The root node cannot be ungrouped', { nodeId: id });
  }
  const nextScene = clone(scene);
  const { parent, index, node } = requireNode(nextScene, id);
  if (!parent) {
    throw cgError('SCENE_ROOT_IMMUTABLE', STAGE, 'The root node cannot be ungrouped', { nodeId: id });
  }
  if (!isGroupNode(node)) {
    throw cgError('SCENE_NOT_A_GROUP', STAGE, `Node "${id}" is not a group`, { nodeId: id });
  }
  const restored = node.children.map((child) => ({
    ...child,
    frame: { ...child.frame, x: child.frame.x + node.frame.x, y: child.frame.y + node.frame.y }
  }));
  parent.children.splice(index, 1, ...restored);
  return next(nextScene, [{ op: 'node.ungroup', nodeId: id, before: node }]);
}

export function setStylesheet(scene: Scene, ref: StylesheetRef): SceneOpResult {
  const nextScene = clone(scene);
  nextScene.styles = nextScene.styles ?? [];
  const index = nextScene.styles.findIndex((style) => style.id === ref.id);
  const before = index >= 0 ? nextScene.styles[index] : undefined;
  if (index >= 0) nextScene.styles[index] = ref;
  else nextScene.styles.push(ref);
  return next(nextScene, [{ op: 'stylesheet.set', before, after: ref }]);
}

export function removeStylesheet(scene: Scene, id: string): SceneOpResult {
  const nextScene = clone(scene);
  const styles = nextScene.styles ?? [];
  const index = styles.findIndex((style) => style.id === id);
  if (index < 0) {
    throw cgError('SCENE_STYLESHEET_NOT_FOUND', STAGE, `Stylesheet "${id}" does not exist`, {
      suggestion: 'List scene.styles before removing'
    });
  }
  const [removed] = styles.splice(index, 1);
  nextScene.styles = styles;
  return next(nextScene, [{ op: 'stylesheet.remove', before: removed }]);
}

export function setTokens(scene: Scene, cssVariables: Record<string, string>): SceneOpResult {
  const nextScene = clone(scene);
  const before = nextScene.tokens?.cssVariables ?? {};
  nextScene.tokens = { ...(nextScene.tokens ?? {}), cssVariables: { ...cssVariables } };
  return next(nextScene, [{ op: 'tokens.set', before, after: cssVariables }]);
}

export function setNodeSource(scene: Scene, nodeId: string, ref: SourceRef): SceneOpResult {
  const nextScene = clone(scene);
  const { node } = requireNode(nextScene, nodeId);
  if (node.type !== 'svg' && node.type !== 'canvas') {
    throw cgError('SCENE_SOURCE_NOT_SUPPORTED', STAGE, `Node "${nodeId}" does not accept a source reference`, {
      nodeId
    });
  }
  const before = (node as SvgNode | CanvasNode).source;
  (node as SvgNode | CanvasNode).source = ref;
  return next(nextScene, [{ op: 'source.set', nodeId, before, after: ref }]);
}

export function addFontAsset(scene: Scene, asset: FontAsset): SceneOpResult {
  const nextScene = clone(scene);
  nextScene.assets = nextScene.assets ?? {};
  nextScene.assets.fonts = nextScene.assets.fonts ?? [];
  if (nextScene.assets.fonts.some((font) => font.id === asset.id)) {
    throw cgError('SCENE_ASSET_ID_DUPLICATE', STAGE, `Font asset "${asset.id}" already exists`, { assetId: asset.id });
  }
  nextScene.assets.fonts.push(asset);
  return next(nextScene, [{ op: 'asset.add', assetId: asset.id, after: asset }]);
}

export function addImageAsset(scene: Scene, asset: ImageAsset): SceneOpResult {
  const nextScene = clone(scene);
  nextScene.assets = nextScene.assets ?? {};
  nextScene.assets.images = nextScene.assets.images ?? [];
  if (nextScene.assets.images.some((image) => image.id === asset.id)) {
    throw cgError('SCENE_ASSET_ID_DUPLICATE', STAGE, `Image asset "${asset.id}" already exists`, { assetId: asset.id });
  }
  nextScene.assets.images.push(asset);
  return next(nextScene, [{ op: 'asset.add', assetId: asset.id, after: asset }]);
}

export function removeAsset(scene: Scene, assetId: string): SceneOpResult {
  const nextScene = clone(scene);
  const fonts = nextScene.assets?.fonts ?? [];
  const images = nextScene.assets?.images ?? [];
  const inUse = flattenNodes(nextScene.root).some(
    (node) =>
      (node.type === 'text' && node.fontAsset === assetId) ||
      (node.type === 'image' && node.asset === assetId)
  );
  if (inUse) {
    throw cgError('SCENE_ASSET_IN_USE', STAGE, `Asset "${assetId}" is referenced by a node`, {
      assetId,
      suggestion: 'Remove or repoint the referencing nodes first'
    });
  }
  const fontIndex = fonts.findIndex((font) => font.id === assetId);
  const imageIndex = images.findIndex((image) => image.id === assetId);
  if (fontIndex < 0 && imageIndex < 0) {
    throw cgError('SCENE_ASSET_NOT_FOUND', STAGE, `Asset "${assetId}" does not exist`, { assetId });
  }
  const before = fontIndex >= 0 ? fonts.splice(fontIndex, 1)[0] : images.splice(imageIndex, 1)[0];
  nextScene.assets = { fonts, images };
  return next(nextScene, [{ op: 'asset.remove', assetId, before }]);
}

export function setMeta(scene: Scene, meta: SceneMeta): SceneOpResult {
  const nextScene = clone(scene);
  const before = nextScene.meta ?? {};
  nextScene.meta = { ...before, ...meta };
  return next(nextScene, [{ op: 'meta.set', before, after: nextScene.meta }]);
}
