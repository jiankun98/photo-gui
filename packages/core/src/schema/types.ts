/**
 * Scene model types. The scene document is the single source of truth:
 * HTML, PNG and .cgpkg are derived artifacts.
 */

import type { StyleMap } from './style.js';

export type { StyleMap, StyleValue, TextVerticalAlign } from './style.js';

export const SCENE_FORMAT = 'canvas-gui.scene';
export const SCENE_SCHEMA_VERSION = 1;

export type NodeType = 'group' | 'box' | 'text' | 'image' | 'svg' | 'canvas';

export const NODE_TYPES: readonly NodeType[] = ['group', 'box', 'text', 'image', 'svg', 'canvas'];

export interface Frame {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type BlendMode = 'normal' | 'multiply' | 'screen' | 'overlay' | 'darken' | 'lighten';

export const BLEND_MODES: readonly BlendMode[] = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten'
];

export interface Clip {
  type: 'rect';
  radius: number;
}

export interface NodeBase {
  id: string;
  type: NodeType;
  name?: string;
  classes?: string[];
  visible?: boolean;
  locked?: boolean;
  opacity?: number;
  blendMode?: BlendMode;
  rotation?: number;
  transformOrigin?: string;
  frame: Frame;
  clip?: Clip | null;
  /**
   * Open CSS declaration map (ADR 0009). Keys are camelCase/kebab-case CSS property names
   * or `--*` custom properties; values are strings or finite numbers.
   */
  style?: StyleMap;
}

export interface GroupNode extends NodeBase {
  type: 'group';
  children: SceneNode[];
}

export interface BoxNode extends NodeBase {
  type: 'box';
}

/**
 * Text nodes carry only `text` and `fontAsset` as structural fields.
 * Every typographic and decorative parameter lives in the node `style` map.
 */
export interface TextNode extends NodeBase {
  type: 'text';
  text: string;
  fontAsset: string;
}

export type ImageFit = 'cover' | 'contain' | 'fill' | 'none' | 'scale-down';

export const IMAGE_FITS: readonly ImageFit[] = ['cover', 'contain', 'fill', 'none', 'scale-down'];

export interface ImageNode extends NodeBase {
  type: 'image';
  asset: string;
  fit?: ImageFit;
  position?: string;
  alt?: string;
}

export interface SourceRef {
  path: string;
  sha256: string;
}

export type SvgFit = 'contain' | 'cover' | 'fill' | 'none';

export const SVG_FITS: readonly SvgFit[] = ['contain', 'cover', 'fill', 'none'];

export interface SvgNode extends NodeBase {
  type: 'svg';
  source: SourceRef;
  fit?: SvgFit;
}

export interface CanvasNode extends NodeBase {
  type: 'canvas';
  renderer: 'canvas2d';
  apiVersion: number;
  source: SourceRef;
  seed: number;
  params?: Record<string, unknown>;
}

export type SceneNode = GroupNode | BoxNode | TextNode | ImageNode | SvgNode | CanvasNode;

export interface StylesheetRef {
  id: string;
  source: SourceRef;
}

export interface FontAsset {
  id: string;
  path: string;
  mime: string;
  sha256: string;
  family: string;
  weight: number;
  style: 'normal' | 'italic';
  license: string;
  source: string;
}

export interface ImageAsset {
  id: string;
  path: string;
  mime: string;
  sha256: string;
  width: number;
  height: number;
  license: string;
  source: string;
}

export interface SceneAssets {
  fonts?: FontAsset[];
  images?: ImageAsset[];
}

export interface CanvasSpec {
  width: number;
  height: number;
  unit?: 'px';
  background?: string;
  colorSpace?: 'srgb';
  deviceScaleFactor?: 1;
}

export interface SceneMeta {
  title?: string;
  description?: string;
  tags?: string[];
  language?: string;
  createdAt?: string;
  updatedAt?: string;
  [key: string]: unknown;
}

export interface RenderSpec {
  mode?: 'static';
  time?: 0;
  waitForReady?: boolean;
  network?: 'disabled';
  animationPolicy?: 'frozen';
}

export interface Scene {
  format: typeof SCENE_FORMAT;
  schemaVersion: number;
  revision: number;
  meta?: SceneMeta;
  canvas: CanvasSpec;
  tokens?: { cssVariables?: Record<string, string> };
  styles?: StylesheetRef[];
  assets?: SceneAssets;
  root: GroupNode;
  render?: RenderSpec;
  provenance?: Record<string, unknown>;
  extensions?: Record<string, unknown>;
}

/** Source file kinds that may live under `nodes/`. HTML is never allowed. */
export type SourceKind = 'css' | 'svg' | 'js';

export function sourceKindOf(path: string): SourceKind | undefined {
  if (path.endsWith('.css')) return 'css';
  if (path.endsWith('.svg')) return 'svg';
  if (path.endsWith('.js')) return 'js';
  return undefined;
}

export function isGroupNode(node: SceneNode): node is GroupNode {
  return node.type === 'group';
}
