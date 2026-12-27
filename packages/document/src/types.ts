/**
 * Unified Design Document (UDD) types.
 *
 * UDD is the editor-side source of truth for imported design files and future free editing.
 * Scene v1 (`@canvas-gui/core/schema`) remains the render/agent projection target and is
 * never extended with editor-only semantics.
 */

export const UDD_FORMAT = 'canvas-gui.document';
export const UDD_SCHEMA_VERSION = 1;

/** Conversion / import fidelity grade from the M0 feasibility matrix. */
export type UddFidelity = 'A' | 'B' | 'C' | 'D';

export const UDD_FIDELITY_LEVELS: readonly UddFidelity[] = ['A', 'B', 'C', 'D'];

export type UddSourceFormat = 'psd' | 'sketch' | 'figma' | 'cgpkg' | 'unknown';
export type UddNodeKind =
  | 'frame'
  | 'group'
  | 'shape'
  | 'text'
  | 'image'
  | 'vector'
  | 'mask'
  | 'component'
  | 'instance'
  | 'canvas'
  | 'opaque';

export interface UddFrame {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface UddTransform {
  rotation?: number;
  /** Affine matrix [a, b, c, d, tx, ty]. */
  matrix?: [number, number, number, number, number, number];
}

export interface UddGradientStop {
  position: number;
  color: string;
  opacity?: number;
}

export interface UddSolidFill {
  type: 'solid';
  color: string;
  opacity?: number;
  enabled?: boolean;
}

export interface UddGradientFill {
  type: 'gradient';
  gradientType: 'linear' | 'radial' | 'angular';
  stops: UddGradientStop[];
  from?: { x: number; y: number };
  to?: { x: number; y: number };
  /** Third gradient control point, used to preserve non-uniform transforms. */
  third?: { x: number; y: number };
  opacity?: number;
  enabled?: boolean;
}

export interface UddImageFill {
  type: 'image';
  assetId: string;
  fit?: 'cover' | 'contain' | 'fill' | 'none' | 'tile';
  opacity?: number;
  enabled?: boolean;
}

export type UddFill = UddSolidFill | UddGradientFill | UddImageFill;

export interface UddStroke {
  color: string;
  width: number;
  position?: 'center' | 'inside' | 'outside';
  opacity?: number;
  dash?: number[];
  enabled?: boolean;
}

export interface UddShadowEffect {
  type: 'shadow' | 'inner-shadow';
  color: string;
  x: number;
  y: number;
  blur: number;
  spread?: number;
  opacity?: number;
  blendMode?: string;
  enabled?: boolean;
}

export interface UddBlurEffect {
  type: 'blur' | 'background-blur';
  radius: number;
  enabled?: boolean;
}

export interface UddUnknownEffect {
  type: 'unknown';
  name: string;
  raw?: unknown;
  enabled?: boolean;
}

export type UddEffect = UddShadowEffect | UddBlurEffect | UddUnknownEffect;

export interface UddNodeSource {
  format: UddSourceFormat;
  nativeId?: string;
  /** Path inside the original source archive/blob, e.g. `pages/<id>.json#/layers/0`. */
  rawRef?: string;
  dirty?: boolean;
}

export interface UddTextStroke {
  color: string;
  width: number;
  position?: 'center' | 'inside' | 'outside';
  opacity?: number;
}

export interface UddTextStyle {
  /** OpenType design coordinates, e.g. { wght: 600, wdth: 85 }. */
  fontVariationSettings?: Record<string, number>;
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: number;
  fontStyle?: 'normal' | 'italic';
  color?: string;
  lineHeight?: number | string;
  letterSpacing?: number;
  textAlign?: 'left' | 'center' | 'right' | 'justify';
  textDecoration?: 'none' | 'underline' | 'line-through';
  verticalAlign?: 'top' | 'center' | 'bottom';
  /** Gradient fill for glyphs (PSD Gradient Overlay / CSS background-clip: text). */
  fillGradient?: UddGradientFill;
  /** Outline stroke around glyphs (PSD Stroke effect / CSS -webkit-text-stroke). */
  stroke?: UddTextStroke;
  extensions?: Record<string, unknown>;
}

export interface UddTextRun {
  text: string;
  style?: UddTextStyle;
}

export interface UddBezierKnot {
  anchor: [number, number];
  left: [number, number];
  right: [number, number];
}

/** Explicit editable layout. Coordinates are local to the text frame at 72 ppi. */
export type UddTextLayout =
  | { type: 'point' | 'vertical' }
  | { type: 'paragraph'; width: number; height: number }
  | { type: 'arc'; bend: number }
  | { type: 'curve'; knots: UddBezierKnot[] };

export interface UddTextData {
  /** Use the frame origin as the baseline anchor (top left for a paragraph). */
  layout?: UddTextLayout;
  /** Original point-text baseline anchor relative to the visible ink frame. */
  pointAnchor?: [number, number];
  runs: UddTextRun[];
  /** Optional rendered pixels and their absolute page bounds, retained alongside editable text. */
  preview?: { assetId: string; frame: UddFrame; signature: string };
}

export interface UddImageData {
  assetId: string;
  fit?: 'cover' | 'contain' | 'fill' | 'none' | 'tile';
  position?: string;
  alt?: string;
}

export interface UddShapeData {
  type: 'rectangle' | 'ellipse' | 'line' | 'polygon' | 'path' | 'unknown';
  path?: string;
  points?: number[];
  closed?: boolean;
  viewBox?: UddFrame;
}

export interface UddVectorPath {
  d: string;
  fillRule?: 'nonzero' | 'evenodd';
  fill?: UddFill[];
  stroke?: UddStroke[];
}

export interface UddVectorData {
  paths: UddVectorPath[];
  viewBox?: UddFrame;
}

export interface UddMaskData {
  type: 'alpha' | 'outline' | 'vector';
  enabled?: boolean;
  inverted?: boolean;
}

export interface UddComponentData {
  componentId?: string;
  symbolId?: string;
  children?: UddNode[];
}

export interface UddInstanceData {
  componentId?: string;
  symbolId?: string;
  overrides?: Record<string, unknown>;
}

export interface UddOpaqueData {
  reason: string;
  rawRef?: string;
  nativeClass?: string;
}

export interface UddNodeBase {
  id: string;
  kind: UddNodeKind;
  name: string;
  /** Frame in absolute page coordinates. */
  frame: UddFrame;
  transform?: UddTransform;
  opacity: number;
  visible: boolean;
  locked: boolean;
  blendMode?: string;
  fills?: UddFill[];
  strokes?: UddStroke[];
  effects?: UddEffect[];
  cornerRadius?: number | [number, number, number, number];
  /** Whether children are clipped to the node frame (corner radius applies when present). */
  clipsContent?: boolean;
  masks?: UddMaskData[];
  children?: UddNode[];
  source?: UddNodeSource;
  extensions?: Record<string, unknown>;
}

export interface UddFrameNode extends UddNodeBase {
  kind: 'frame';
  children: UddNode[];
}

export interface UddGroupNode extends UddNodeBase {
  kind: 'group';
  children: UddNode[];
}

export interface UddShapeNode extends UddNodeBase {
  kind: 'shape';
  shape: UddShapeData;
}

export interface UddTextNode extends UddNodeBase {
  kind: 'text';
  text: UddTextData;
}

export interface UddImageNode extends UddNodeBase {
  kind: 'image';
  image: UddImageData;
}

export interface UddVectorNode extends UddNodeBase {
  kind: 'vector';
  vector: UddVectorData;
}

export interface UddMaskNode extends UddNodeBase {
  kind: 'mask';
  mask: UddMaskData;
}

export interface UddComponentNode extends UddNodeBase {
  kind: 'component';
  component: UddComponentData;
  children?: UddNode[];
}

export interface UddInstanceNode extends UddNodeBase {
  kind: 'instance';
  instance: UddInstanceData;
}

export interface UddCanvasNode extends UddNodeBase {
  kind: 'canvas';
  canvas: {
    width?: number;
    height?: number;
  };
}

export interface UddOpaqueNode extends UddNodeBase {
  kind: 'opaque';
  opaque: UddOpaqueData;
}

export type UddNode =
  | UddFrameNode
  | UddGroupNode
  | UddShapeNode
  | UddTextNode
  | UddImageNode
  | UddVectorNode
  | UddMaskNode
  | UddComponentNode
  | UddInstanceNode
  | UddCanvasNode
  | UddOpaqueNode;

export interface UddPage {
  id: string;
  name: string;
  frame?: UddFrame;
  backgroundColor?: string;
  children: UddNode[];
  source?: UddNodeSource;
  extensions?: Record<string, unknown>;
}

export interface UddImageAsset {
  id: string;
  name?: string;
  mime: string;
  sha256: string;
  byteLength: number;
  width?: number;
  height?: number;
  source?: string;
}

export interface UddFontAsset {
  id: string;
  family: string;
  postScriptName?: string;
  weight?: number;
  style?: 'normal' | 'italic';
  mime?: string;
  sha256?: string;
  byteLength?: number;
  source?: string;
}

export interface UddBlobAsset {
  id: string;
  name?: string;
  mime: string;
  sha256: string;
  byteLength: number;
  kind: 'original' | 'raw' | 'image' | 'font' | 'other';
}

export interface UddAssets {
  images: UddImageAsset[];
  fonts: UddFontAsset[];
  blobs: UddBlobAsset[];
}

export interface UddMeta {
  title?: string;
  description?: string;
  language?: string;
  createdAt?: string;
  updatedAt?: string;
  [key: string]: unknown;
}

export interface UddSourceFile {
  format: UddSourceFormat;
  fileName: string;
  mime: string;
  sha256: string;
  byteLength: number;
  /** Content-addressed reference to the untouched original file in the asset store. */
  originalRef: string;
}

export interface UddComponentDefinition {
  id: string;
  name: string;
  nodeId?: string;
  description?: string;
  extensions?: Record<string, unknown>;
}

export interface UddVariable {
  id?: string;
  name?: string;
  type: 'color' | 'number' | 'string' | 'boolean' | 'unknown';
  value: unknown;
}

export interface UddPrototype {
  id: string;
  name?: string;
  sourceNodeId?: string;
  targetNodeId?: string;
  trigger?: string;
  action?: string;
  data?: Record<string, unknown>;
}

export interface UddUnsupportedFeature {
  feature: string;
  message: string;
  nodeId?: string;
  path?: string;
  nativeClass?: string;
}

export interface UddDegradationRecord {
  feature: string;
  strategy: string;
  message: string;
  nodeId?: string;
  path?: string;
}

export interface UddCompatibility {
  importer: string;
  importerVersion: string;
  level: UddFidelity;
  unsupported: UddUnsupportedFeature[];
  degraded?: UddDegradationRecord[];
  notes?: string[];
}

export interface UddDocument {
  format: typeof UDD_FORMAT;
  schemaVersion: number;
  revision: number;
  meta: UddMeta;
  pages: UddPage[];
  assets: UddAssets;
  components: UddComponentDefinition[];
  variables: Record<string, UddVariable>;
  prototypes: UddPrototype[];
  source: UddSourceFile;
  compatibility: UddCompatibility;
  extensions?: Record<string, unknown>;
}
