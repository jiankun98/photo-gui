/**
 * Common node fields shared by all six components (ADR 0009, layer 1).
 */

import {
  BLEND_MODES,
  CgError,
  validateStyleMap,
  type BlendMode,
  type Clip,
  type Frame,
  type SceneNode,
  type StyleMap
} from '@canvas-gui/core/schema';
import type { ParamMeta } from './types.js';

export interface CommonNodeInput {
  id: string;
  frame: Frame;
  name?: string;
  classes?: string[];
  visible?: boolean;
  locked?: boolean;
  opacity?: number;
  blendMode?: BlendMode;
  rotation?: number;
  transformOrigin?: string;
  clip?: Clip | null;
  style?: StyleMap;
}

export const COMMON_DEFAULTS = {
  visible: true,
  locked: false,
  opacity: 1,
  blendMode: 'normal' as BlendMode,
  rotation: 0,
  transformOrigin: '50% 50%',
  clip: null,
  classes: [] as string[],
  style: {} as StyleMap
};

export const COMMON_PARAMS: readonly ParamMeta[] = [
  {
    name: 'id',
    layer: 'common',
    type: 'string',
    required: true,
    description: '稳定且唯一的节点 ID，允许字符 a-z A-Z 0-9 - _，创建后不可复用。',
    example: 'hero-title'
  },
  {
    name: 'name',
    layer: 'common',
    type: 'string',
    required: false,
    description: '可读名称，不参与渲染。',
    example: '主标题'
  },
  {
    name: 'frame',
    layer: 'common',
    type: 'frame',
    required: true,
    description: '相对父节点内容框的矩形：x / y / width / height，单位 CSS px。',
    example: { x: 120, y: 300, width: 900, height: 220 }
  },
  {
    name: 'visible',
    layer: 'common',
    type: 'boolean',
    required: false,
    default: true,
    description: '为 false 时不编译、不渲染，但节点仍保留在场景中。'
  },
  {
    name: 'locked',
    layer: 'common',
    type: 'boolean',
    required: false,
    default: false,
    description: '编辑保护标记，第一阶段不影响渲染。'
  },
  {
    name: 'opacity',
    layer: 'common',
    type: 'number',
    required: false,
    default: 1,
    unit: 'ratio',
    description: '不透明度，范围 0..1。'
  },
  {
    name: 'blendMode',
    layer: 'common',
    type: 'enum',
    required: false,
    default: 'normal',
    enum: BLEND_MODES,
    description: '混合模式。'
  },
  {
    name: 'rotation',
    layer: 'common',
    type: 'number',
    required: false,
    default: 0,
    unit: 'deg',
    description: '旋转角度，范围 -360..360，代替 CSS transform。'
  },
  {
    name: 'transformOrigin',
    layer: 'common',
    type: 'string',
    required: false,
    default: '50% 50%',
    description: '变换原点，使用 CSS transform-origin 语法。',
    example: '50% 50%'
  },
  {
    name: 'clip',
    layer: 'common',
    type: 'clip',
    required: false,
    default: null,
    description: '裁剪：{ type: "rect", radius } 或 null。',
    example: { type: 'rect', radius: 32 }
  },
  {
    name: 'classes',
    layer: 'common',
    type: 'array',
    required: false,
    default: [],
    description: '供场景 CSS 选择的 class 名称数组；不允许重复，不允许 cg- 前缀。',
    example: ['hero', 'title']
  },
  {
    name: 'style',
    layer: 'common',
    type: 'style',
    required: false,
    default: {},
    description: '开放的 CSS 声明映射：键为 camelCase CSS 属性名或 --*，值为字符串或有限数字。',
    example: { fontSize: 180, color: '#1d1a16' }
  }
];

const ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const CLASS_PATTERN = /^-?[A-Za-z_][A-Za-z0-9_-]*$/;

function widgetError(code: string, message: string, extra: Record<string, unknown> = {}): CgError {
  return new CgError({ code, message, stage: 'widget.build', ...extra });
}

export function requireId(id: unknown): string {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    throw widgetError('WIDGET_NODE_ID_INVALID', `Node id "${String(id)}" must match [A-Za-z0-9_-]+`, { nodeId: String(id) });
  }
  return id;
}

export function requireFrame(frame: unknown, nodeId: string): Frame {
  if (!frame || typeof frame !== 'object') {
    throw widgetError('WIDGET_FRAME_INVALID', 'frame is required and must be an object', { nodeId });
  }
  const record = frame as Record<string, unknown>;
  for (const key of ['x', 'y', 'width', 'height']) {
    const value = record[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw widgetError('WIDGET_FRAME_INVALID', `frame.${key} must be a finite number`, { nodeId });
    }
  }
  if ((record.width as number) < 0 || (record.height as number) < 0) {
    throw widgetError('WIDGET_FRAME_INVALID', 'frame.width and frame.height must be >= 0', { nodeId });
  }
  return { x: record.x as number, y: record.y as number, width: record.width as number, height: record.height as number };
}

/** Deduplicate and trim class names; invalid names are rejected, not silently dropped. */
export function normalizeClasses(classes: unknown, nodeId: string): string[] {
  if (classes === undefined) return [];
  if (!Array.isArray(classes)) {
    throw widgetError('WIDGET_CLASSES_INVALID', 'classes must be an array of strings', { nodeId });
  }
  const out: string[] = [];
  for (const raw of classes) {
    if (typeof raw !== 'string' || !CLASS_PATTERN.test(raw)) {
      throw widgetError('WIDGET_CLASSES_INVALID', `class "${String(raw)}" is not a CSS identifier`, { nodeId });
    }
    if (raw.startsWith('cg-')) {
      throw widgetError('WIDGET_CLASS_RESERVED', `class "${raw}" uses the reserved cg- prefix`, { nodeId });
    }
    if (!out.includes(raw)) out.push(raw);
  }
  return out;
}

export function normalizeOpacity(value: unknown, nodeId: string): number {
  if (value === undefined) return COMMON_DEFAULTS.opacity;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw widgetError('WIDGET_OPACITY_INVALID', 'opacity must be within 0..1', { nodeId });
  }
  return value;
}

export function normalizeRotation(value: unknown, nodeId: string): number {
  if (value === undefined) return COMMON_DEFAULTS.rotation;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < -360 || value > 360) {
    throw widgetError('WIDGET_ROTATION_INVALID', 'rotation must be within -360..360', { nodeId });
  }
  return value;
}

export function normalizeBlendMode(value: unknown, nodeId: string): BlendMode {
  if (value === undefined) return COMMON_DEFAULTS.blendMode;
  if (typeof value !== 'string' || !BLEND_MODES.includes(value as BlendMode)) {
    throw widgetError('WIDGET_BLEND_MODE_INVALID', `blendMode "${String(value)}" is not supported`, { nodeId });
  }
  return value as BlendMode;
}

export function normalizeClip(value: unknown, nodeId: string): Clip | null {
  if (value === undefined || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record.type !== 'rect' || typeof record.radius !== 'number' || !Number.isFinite(record.radius) || record.radius < 0) {
    throw widgetError('WIDGET_CLIP_INVALID', 'clip must be { type: "rect", radius >= 0 } or null', { nodeId });
  }
  return { type: 'rect', radius: record.radius };
}

/** Validate a node style map with the shared core rules; widget never re-implements them. */
export function normalizeStyle(style: unknown, nodeId: string, isText: boolean): StyleMap {
  if (style === undefined) return {};
  const errors = validateStyleMap(style, {
    nodeId,
    path: 'style',
    stage: 'widget.build',
    allowTextVerticalAlign: isText
  });
  if (errors.length > 0) {
    const first = errors[0]!;
    throw new CgError({
      code: first.code,
      message: first.message,
      stage: 'widget.build',
      nodeId,
      path: first.path,
      details: { errors },
      suggestion: first.suggestion
    });
  }
  return { ...(style as StyleMap) };
}

export interface CommonFields {
  id: string;
  name?: string;
  frame: Frame;
  visible: boolean;
  locked: boolean;
  opacity: number;
  blendMode: BlendMode;
  rotation: number;
  transformOrigin: string;
  clip: Clip | null;
  classes: string[];
  style: StyleMap;
}

export function applyCommon(input: CommonNodeInput, isText = false): CommonFields {
  const id = requireId(input.id);
  return {
    id,
    name: input.name,
    frame: requireFrame(input.frame, id),
    visible: input.visible ?? COMMON_DEFAULTS.visible,
    locked: input.locked ?? COMMON_DEFAULTS.locked,
    opacity: normalizeOpacity(input.opacity, id),
    blendMode: normalizeBlendMode(input.blendMode, id),
    rotation: normalizeRotation(input.rotation, id),
    transformOrigin: input.transformOrigin ?? COMMON_DEFAULTS.transformOrigin,
    clip: normalizeClip(input.clip, id),
    classes: normalizeClasses(input.classes, id),
    style: normalizeStyle(input.style, id, isText)
  };
}
