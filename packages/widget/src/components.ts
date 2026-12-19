/**
 * The six component definitions plus their node builders.
 * Builders fill defaults, bind the font alias and normalize inputs into canonical nodes.
 * Whole-scene validation stays in `core`; widget only validates what it constructs.
 */

import {
  CgError,
  IMAGE_FITS,
  SVG_FITS,
  TEXT_VERTICAL_ALIGN_VALUES,
  type CanvasNode,
  type GroupNode,
  type ImageFit,
  type ImageNode,
  type SceneNode,
  type SourceRef,
  type StyleMap,
  type SvgFit,
  type SvgNode,
  type TextNode,
  type BoxNode
} from '@canvas-gui/core/schema';
import { COMMON_DEFAULTS, COMMON_PARAMS, applyCommon, type CommonNodeInput } from './common.js';
import { STYLE_PARAM_GROUPS } from './style-catalog.js';
import type { ComponentDefinition, ParamMeta, StyleParamMeta } from './types.js';

const STAGE = 'widget.build';

function widgetError(code: string, message: string, extra: Record<string, unknown> = {}): CgError {
  return new CgError({ code, message, stage: STAGE, ...extra });
}

function styleParam(param: StyleParamMeta, groupId: string): ParamMeta {
  return {
    name: param.name,
    layer: 'style',
    type: param.type === 'number' ? 'number' : param.enum ? 'enum' : 'string',
    required: false,
    default: param.default,
    enum: param.enum,
    unit: param.unit === 'px' ? 'px' : 'none',
    group: groupId,
    description: param.description,
    example: param.example
  };
}

function styleParamsFor(groupIds: string[]): ParamMeta[] {
  return STYLE_PARAM_GROUPS.filter((group) => groupIds.includes(group.id)).flatMap((group) =>
    group.params.map((param) => styleParam(param, group.id))
  );
}

const OPEN_STYLE_PARAM: ParamMeta = {
  name: 'style',
  layer: 'style',
  type: 'style',
  required: false,
  default: {},
  group: 'open',
  description:
    '开放集合：合法 CSS 声明减去 core/schema 的拒绝清单后都可以进入 style；参数目录只是常用分组导航。'
};

function requireString(value: unknown, field: string, nodeId: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw widgetError('WIDGET_FIELD_INVALID', `${field} is required and must be a non-empty string`, { nodeId });
  }
  return value;
}

function requireSourceRef(value: unknown, nodeId: string, extension: '.svg' | '.js'): SourceRef {
  if (!value || typeof value !== 'object') {
    throw widgetError('WIDGET_SOURCE_INVALID', 'source is required and must be { path, sha256 }', { nodeId });
  }
  const record = value as Record<string, unknown>;
  const path = requireString(record.path, 'source.path', nodeId);
  if (!path.startsWith('nodes/') || !path.endsWith(extension)) {
    throw widgetError('WIDGET_SOURCE_PATH_INVALID', `source.path must be a nodes/*.${extension.slice(1)} file`, {
      nodeId,
      path
    });
  }
  const sha256 = requireString(record.sha256, 'source.sha256', nodeId);
  if (!/^[a-f0-9]{64}$/.test(sha256)) {
    throw widgetError('WIDGET_SOURCE_HASH_INVALID', 'source.sha256 must be 64 lowercase hex characters', { nodeId, path });
  }
  return { path, sha256 };
}

/** `CG Font <fontAssetId>` alias registered by the compiler for every font asset. */
export function fontAlias(fontAssetId: string): string {
  return `CG Font ${fontAssetId}`;
}

/** Ensure the bound font alias leads the font stack. */
export function bindFontAlias(fontFamily: string | undefined, fontAssetId: string): string {
  const alias = fontAlias(fontAssetId);
  if (!fontFamily || fontFamily.trim() === '') return `"${alias}"`;
  if (fontFamily.includes(alias)) return fontFamily;
  return `"${alias}", ${fontFamily}`;
}

/** Default text `style` values (docs/03-scene-format.md §5.2). */
export function textStyleDefaults(
  fontAssetId: string,
  font: { weight?: number; style?: 'normal' | 'italic' } = {}
): StyleMap {
  return {
    fontFamily: `"${fontAlias(fontAssetId)}"`,
    fontSize: 16,
    fontWeight: font.weight ?? 400,
    fontStyle: font.style ?? 'normal',
    lineHeight: 1.4,
    letterSpacing: 0,
    textAlign: 'left',
    verticalAlign: 'top',
    writingMode: 'horizontal-tb',
    whiteSpace: 'normal',
    overflowWrap: 'break-word',
    color: '#000000'
  };
}

// --- group -----------------------------------------------------------------------

export interface GroupInput extends CommonNodeInput {
  children?: SceneNode[];
}

export const groupDefinition: ComponentDefinition = {
  type: 'group',
  title: 'group 分组',
  summary: '用于分组、变换、裁切与透明度；只有 group 允许 children。',
  commonParams: [...COMMON_PARAMS],
  structuralParams: [
    {
      name: 'children',
      layer: 'structural',
      type: 'array',
      required: false,
      default: [],
      description: '子节点数组；子节点 frame 相对父节点内容框，group 的 padding/border 会缩小内容框。',
      example: []
    }
  ],
  styleParams: [
    OPEN_STYLE_PARAM,
    ...styleParamsFor(['background', 'border', 'shadow-filter', 'mask', 'custom-properties'])
  ],
  params: [],
  defaults: { ...COMMON_DEFAULTS, children: [] },
  styleDefaults: {},
  invariants: [
    '只有 group 允许 children',
    '最大嵌套深度 32',
    '空 group 合法',
    'group 不接受文本或 HTML 源码'
  ]
};

export function buildGroup(input: GroupInput): GroupNode {
  const common = applyCommon(input);
  const children = input.children ?? [];
  if (!Array.isArray(children)) {
    throw widgetError('WIDGET_GROUP_CHILDREN_INVALID', 'group.children must be an array', { nodeId: common.id });
  }
  return { ...common, type: 'group', children: children.map((child) => ({ ...child })) };
}

// --- box -------------------------------------------------------------------------

export interface BoxInput extends CommonNodeInput {}

export const boxDefinition: ComponentDefinition = {
  type: 'box',
  title: 'box 盒子',
  summary: '无内容的装饰容器：背景、渐变、边框、阴影、圆角、滤镜与伪元素装饰。',
  commonParams: [...COMMON_PARAMS],
  structuralParams: [],
  styleParams: [OPEN_STYLE_PARAM, ...styleParamsFor(['background', 'border', 'shadow-filter', 'mask', 'custom-properties'])],
  params: [],
  defaults: { ...COMMON_DEFAULTS },
  styleDefaults: {},
  invariants: ['box 不接受 HTML 源码、文本或子节点', '文字必须由独立 text 节点承载', '装饰伪元素由场景 CSS 提供']
};

export function buildBox(input: BoxInput): BoxNode {
  const common = applyCommon(input);
  return { ...common, type: 'box' };
}

// --- text ------------------------------------------------------------------------

export interface TextInput extends CommonNodeInput {
  text: string;
  fontAsset: string;
  /** Optional font asset metadata used to fill fontWeight / fontStyle defaults. */
  font?: { weight?: number; style?: 'normal' | 'italic' };
}

export const textDefinition: ComponentDefinition = {
  type: 'text',
  title: 'text 文字',
  summary: '结构化文字节点，编译为真实 DOM 文本；全部排版与装饰参数走 style。',
  commonParams: [...COMMON_PARAMS],
  structuralParams: [
    {
      name: 'text',
      layer: 'structural',
      type: 'string',
      required: true,
      description: '纯文本字符串，最多 100,000 字符，编译为真实 DOM 文本，不解析 HTML。',
      example: '冬至'
    },
    {
      name: 'fontAsset',
      layer: 'structural',
      type: 'string',
      required: true,
      description: '指向 assets.fonts 中真实字体资源的 ID；编译器注册 `CG Font <fontAsset>` 别名。',
      example: 'font-main'
    }
  ],
  styleParams: [
    OPEN_STYLE_PARAM,
    ...styleParamsFor(['font', 'typography', 'text-decoration', 'text-paint', 'background', 'border', 'shadow-filter', 'mask', 'custom-properties'])
  ],
  params: [],
  defaults: { ...COMMON_DEFAULTS, verticalAlign: 'top' },
  styleDefaults: textStyleDefaults('font-main'),
  invariants: [
    'text.fontAsset 必填且必须指向 assets.fonts',
    'style.fontFamily 未包含 `CG Font <fontAsset>` 时由编译器自动前置',
    'style.verticalAlign 是 top | center | bottom 布局参数，不映射原生 CSS vertical-align',
    '第一阶段不支持富文本 spans'
  ]
};

export function buildText(input: TextInput): TextNode {
  const common = applyCommon(input, true);
  const nodeId = common.id;
  const text = typeof input.text === 'string' ? input.text : requireString(input.text, 'text', nodeId);
  const fontAsset = requireString(input.fontAsset, 'fontAsset', nodeId);
  const defaults = textStyleDefaults(fontAsset, input.font);
  const style: StyleMap = { ...defaults, ...(common.style ?? {}) };
  style.fontFamily = bindFontAlias(typeof style.fontFamily === 'string' ? style.fontFamily : undefined, fontAsset);
  return { ...common, type: 'text', text, fontAsset, style };
}

// --- image -----------------------------------------------------------------------

export interface ImageInput extends CommonNodeInput {
  asset: string;
  fit?: ImageFit;
  position?: string;
  alt?: string;
}

export const imageDefinition: ComponentDefinition = {
  type: 'image',
  title: 'image 图片',
  summary: '包内图片节点；尺寸适配由 fit / position 控制。',
  commonParams: [...COMMON_PARAMS],
  structuralParams: [
    { name: 'asset', layer: 'structural', type: 'string', required: true, description: '指向 assets.images 的图片资源 ID。', example: 'bg-main' },
    { name: 'fit', layer: 'structural', type: 'enum', required: false, default: 'cover', enum: IMAGE_FITS, description: '图片适配方式，映射到内部 <img> 的 object-fit。' },
    { name: 'position', layer: 'structural', type: 'string', required: false, default: '50% 50%', description: 'object-position 值。', example: '50% 50%' },
    { name: 'alt', layer: 'structural', type: 'string', required: false, default: '', description: '替代文本，不参与视觉渲染。' }
  ],
  styleParams: [OPEN_STYLE_PARAM, ...styleParamsFor(['background', 'border', 'shadow-filter', 'mask', 'custom-properties'])],
  params: [],
  defaults: { ...COMMON_DEFAULTS, fit: 'cover', position: '50% 50%', alt: '' },
  styleDefaults: {},
  invariants: [
    'image.asset 必须指向 assets.images',
    '尺寸适配使用 fit / position，不在 style 中重复设置 objectFit / objectPosition'
  ]
};

export function buildImage(input: ImageInput): ImageNode {
  const common = applyCommon(input);
  const nodeId = common.id;
  const asset = requireString(input.asset, 'asset', nodeId);
  const fit = input.fit ?? 'cover';
  if (!IMAGE_FITS.includes(fit)) {
    throw widgetError('WIDGET_IMAGE_FIT_INVALID', `fit "${String(fit)}" is not supported`, { nodeId });
  }
  return {
    ...common,
    type: 'image',
    asset,
    fit,
    position: input.position ?? '50% 50%',
    alt: input.alt ?? ''
  };
}

// --- svg -------------------------------------------------------------------------

export interface SvgInput extends CommonNodeInput {
  source: SourceRef;
  fit?: SvgFit;
}

export const svgDefinition: ComponentDefinition = {
  type: 'svg',
  title: 'svg 矢量',
  summary: '静态 SVG 源码节点，放入节点级 Shadow DOM 隔离 ID 冲突。',
  commonParams: [...COMMON_PARAMS],
  structuralParams: [
    { name: 'source', layer: 'structural', type: 'source', required: true, description: 'nodes/*.svg 源码引用：{ path, sha256 }。', example: { path: 'nodes/ornament.svg', sha256: '0'.repeat(64) } },
    { name: 'fit', layer: 'structural', type: 'enum', required: false, default: 'contain', enum: SVG_FITS, description: '映射到根 <svg> 的 preserveAspectRatio；none 表示原始尺寸居中。' }
  ],
  styleParams: [OPEN_STYLE_PARAM, ...styleParamsFor(['text-paint', 'background', 'border', 'shadow-filter', 'mask', 'custom-properties'])],
  params: [],
  defaults: { ...COMMON_DEFAULTS, fit: 'contain' },
  styleDefaults: {},
  invariants: [
    'svg.source 必须指向 nodes/*.svg',
    '禁止 <script>、事件属性、foreignObject、外部引用与动画',
    'style.color 可通过 currentColor 被 SVG 继承'
  ]
};

export function buildSvg(input: SvgInput): SvgNode {
  const common = applyCommon(input);
  const nodeId = common.id;
  const source = requireSourceRef(input.source, nodeId, '.svg');
  const fit = input.fit ?? 'contain';
  if (!SVG_FITS.includes(fit)) {
    throw widgetError('WIDGET_SVG_FIT_INVALID', `fit "${String(fit)}" is not supported`, { nodeId });
  }
  return { ...common, type: 'svg', source, fit };
}

// --- canvas ----------------------------------------------------------------------

export interface CanvasInput extends CommonNodeInput {
  source: SourceRef;
  seed: number;
  renderer?: 'canvas2d';
  apiVersion?: number;
  params?: Record<string, unknown>;
}

export const canvasDefinition: ComponentDefinition = {
  type: 'canvas',
  title: 'canvas 脚本',
  summary: 'Canvas 2D 脚本节点：固定种子、一次性执行、只通过 env 访问上下文。',
  commonParams: [...COMMON_PARAMS],
  structuralParams: [
    { name: 'renderer', layer: 'structural', type: 'enum', required: false, default: 'canvas2d', enum: ['canvas2d'], description: '第一阶段固定为 canvas2d。' },
    { name: 'apiVersion', layer: 'structural', type: 'number', required: false, default: 1, description: 'Canvas 脚本协议版本，对应 CG.registerCanvas(id, fn)。' },
    { name: 'source', layer: 'structural', type: 'source', required: true, description: 'nodes/*.js 源码引用；每个文件必须且只能注册与节点 ID 相同的 renderer。', example: { path: 'nodes/paper-texture.js', sha256: '0'.repeat(64) } },
    { name: 'seed', layer: 'structural', type: 'number', required: true, description: '整数随机种子，运行时以 mulberry32 生成 env.rng。', example: 20261219 },
    { name: 'params', layer: 'structural', type: 'object', required: false, default: {}, description: '任意 JSON 对象，原样作为 env.params 传入脚本。', example: { grain: 0.08 } }
  ],
  styleParams: [OPEN_STYLE_PARAM, ...styleParamsFor(['background', 'border', 'shadow-filter', 'mask', 'custom-properties'])],
  params: [],
  defaults: { ...COMMON_DEFAULTS, renderer: 'canvas2d', apiVersion: 1, params: {} },
  styleDefaults: {},
  invariants: [
    'canvas.renderer 第一阶段固定为 canvas2d',
    'canvas.source 必须指向 nodes/*.js 且只被 canvas 节点引用',
    '脚本禁止 Math.random、时间、网络、DOM 与定时器'
  ]
};

export function buildCanvas(input: CanvasInput): CanvasNode {
  const common = applyCommon(input);
  const nodeId = common.id;
  const source = requireSourceRef(input.source, nodeId, '.js');
  if (!Number.isInteger(input.seed)) {
    throw widgetError('WIDGET_CANVAS_SEED_INVALID', 'canvas seed must be an integer', { nodeId });
  }
  const renderer = input.renderer ?? 'canvas2d';
  if (renderer !== 'canvas2d') {
    throw widgetError('WIDGET_CANVAS_RENDERER_UNSUPPORTED', `renderer "${String(renderer)}" is not supported in phase 1`, { nodeId });
  }
  const apiVersion = input.apiVersion ?? 1;
  if (apiVersion !== 1) {
    throw widgetError('WIDGET_CANVAS_API_UNSUPPORTED', `canvas apiVersion ${apiVersion} is not supported`, { nodeId });
  }
  return {
    ...common,
    type: 'canvas',
    renderer,
    apiVersion,
    source,
    seed: input.seed,
    params: input.params ?? {}
  };
}

// --- registry --------------------------------------------------------------------

for (const definition of [
  groupDefinition,
  boxDefinition,
  textDefinition,
  imageDefinition,
  svgDefinition,
  canvasDefinition
]) {
  definition.params = [...definition.commonParams, ...definition.structuralParams, ...definition.styleParams];
}

export const COMPONENT_DEFINITIONS: readonly ComponentDefinition[] = [
  groupDefinition,
  boxDefinition,
  textDefinition,
  imageDefinition,
  svgDefinition,
  canvasDefinition
];

export const TEXT_VERTICAL_ALIGN_ENUM = TEXT_VERTICAL_ALIGN_VALUES;
