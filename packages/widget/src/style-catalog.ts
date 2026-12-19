/**
 * Style parameter catalog.
 *
 * The catalog is a navigation aid, NOT a whitelist: every legal CSS declaration that is
 * not on the rejected list may enter a node `style` map. The rejected lists themselves
 * come from `@canvas-gui/core/schema` so `widget`, `compiler` and `core` never diverge.
 */

import {
  STYLE_REJECTED_PREFIXES,
  STYLE_REJECTED_PROPERTIES,
  STYLE_UNITLESS_PROPERTIES,
  TEXT_VERTICAL_ALIGN_VALUES
} from '@canvas-gui/core/schema';
import type { StyleParamGroup } from './types.js';

export { STYLE_REJECTED_PREFIXES, STYLE_REJECTED_PROPERTIES, STYLE_UNITLESS_PROPERTIES };

/** Widget-level text layout parameter. It is never emitted as native CSS `vertical-align`. */
export const TEXT_VERTICAL_ALIGN_PARAM = {
  name: 'verticalAlign',
  css: '(widget layout parameter)',
  type: 'string' as const,
  unit: 'none' as const,
  default: 'top',
  enum: TEXT_VERTICAL_ALIGN_VALUES,
  description: 'Vertical placement of the text block inside the node frame (top | center | bottom).',
  example: 'center'
};

export const STYLE_PARAM_GROUPS: readonly StyleParamGroup[] = [
  {
    id: 'font',
    title: '字体',
    description: '字体族、字号、字重与字体特性。文字节点必须通过 fontAsset 绑定真实字体资源。',
    params: [
      { name: 'fontFamily', css: 'font-family', type: 'string', unit: 'none', description: '字体回退栈；未包含 `CG Font <fontAsset>` 时由编译器自动前置。', example: '"CG Font font-main", "Example Display", serif' },
      { name: 'fontSize', css: 'font-size', type: 'number', unit: 'px', default: 16, description: '字号，数字按 px 编译。', example: 180 },
      { name: 'fontWeight', css: 'font-weight', type: 'number', unit: 'none', description: '字重，保持无单位数字。', example: 700 },
      { name: 'fontStyle', css: 'font-style', type: 'string', unit: 'none', enum: ['normal', 'italic', 'oblique'], description: '字体样式。', example: 'italic' },
      { name: 'fontVariant', css: 'font-variant', type: 'string', unit: 'none', description: '字体变体。', example: 'small-caps' },
      { name: 'fontStretch', css: 'font-stretch', type: 'string', unit: 'none', description: '字体宽度。', example: 'condensed' },
      { name: 'fontKerning', css: 'font-kerning', type: 'string', unit: 'none', description: '字偶间距开关。', example: 'normal' },
      { name: 'fontFeatureSettings', css: 'font-feature-settings', type: 'string', unit: 'none', description: 'OpenType 特性。', example: '"liga" 1, "kern" 1' },
      { name: 'fontVariationSettings', css: 'font-variation-settings', type: 'string', unit: 'none', description: '可变字体轴。', example: '"wght" 650' },
      { name: 'fontOpticalSizing', css: 'font-optical-sizing', type: 'string', unit: 'none', description: '光学尺寸。', example: 'auto' },
      { name: 'fontSynthesis', css: 'font-synthesis', type: 'string', unit: 'none', description: '合成粗斜体策略。', example: 'none' }
    ]
  },
  {
    id: 'typography',
    title: '文字排版',
    description: '行高、字距、对齐、书写模式与换行策略。',
    params: [
      { name: 'lineHeight', css: 'line-height', type: 'number', unit: 'none', default: 1.4, description: '行高，数字保持无单位倍率。', example: 1.1 },
      { name: 'letterSpacing', css: 'letter-spacing', type: 'number', unit: 'px', default: 0, description: '字距，数字按 px 编译。', example: 4 },
      { name: 'wordSpacing', css: 'word-spacing', type: 'number', unit: 'px', description: '词距。', example: 8 },
      { name: 'textAlign', css: 'text-align', type: 'string', unit: 'none', default: 'left', enum: ['left', 'center', 'right', 'justify', 'start', 'end'], description: '水平对齐。', example: 'center' },
      { name: 'textAlignLast', css: 'text-align-last', type: 'string', unit: 'none', description: '末行对齐。', example: 'center' },
      { name: 'textIndent', css: 'text-indent', type: 'string', unit: 'none', description: '首行缩进。', example: '2em' },
      { name: 'textTransform', css: 'text-transform', type: 'string', unit: 'none', description: '大小写变换。', example: 'uppercase' },
      TEXT_VERTICAL_ALIGN_PARAM,
      { name: 'writingMode', css: 'writing-mode', type: 'string', unit: 'none', default: 'horizontal-tb', description: '书写模式。', example: 'vertical-rl' },
      { name: 'direction', css: 'direction', type: 'string', unit: 'none', description: '文字方向。', example: 'rtl' },
      { name: 'whiteSpace', css: 'white-space', type: 'string', unit: 'none', default: 'normal', description: '空白与换行处理。', example: 'nowrap' },
      { name: 'wordBreak', css: 'word-break', type: 'string', unit: 'none', description: '断词策略。', example: 'break-all' },
      { name: 'overflowWrap', css: 'overflow-wrap', type: 'string', unit: 'none', default: 'break-word', description: '长词换行策略。', example: 'break-word' },
      { name: 'textOverflow', css: 'text-overflow', type: 'string', unit: 'none', description: '溢出处理。', example: 'ellipsis' },
      { name: 'textWrap', css: 'text-wrap', type: 'string', unit: 'none', description: '换行平衡。', example: 'balance' },
      { name: 'hyphens', css: 'hyphens', type: 'string', unit: 'none', description: '连字符。', example: 'auto' },
      { name: 'tabSize', css: 'tab-size', type: 'number', unit: 'none', description: '制表符宽度，保持数字。', example: 4 },
      { name: 'webkitLineClamp', css: '-webkit-line-clamp', type: 'number', unit: 'none', description: '行数截断，保持数字。', example: 2 },
      { name: 'overflow', css: 'overflow', type: 'string', unit: 'none', description: '包装层溢出处理。', example: 'hidden' },
      { name: 'overflowX', css: 'overflow-x', type: 'string', unit: 'none', description: '水平溢出处理。', example: 'hidden' },
      { name: 'overflowY', css: 'overflow-y', type: 'string', unit: 'none', description: '垂直溢出处理。', example: 'hidden' }
    ]
  },
  {
    id: 'text-decoration',
    title: '文字装饰',
    description: '下划线、删除线、着重号等装饰参数。',
    params: [
      { name: 'textDecoration', css: 'text-decoration', type: 'string', unit: 'none', description: '装饰简写。', example: 'underline wavy #b5432f' },
      { name: 'textDecorationLine', css: 'text-decoration-line', type: 'string', unit: 'none', description: '装饰线类型，可组合下划线与删除线。', example: 'underline line-through' },
      { name: 'textDecorationStyle', css: 'text-decoration-style', type: 'string', unit: 'none', enum: ['solid', 'double', 'dotted', 'dashed', 'wavy'], description: '装饰线样式。', example: 'wavy' },
      { name: 'textDecorationColor', css: 'text-decoration-color', type: 'string', unit: 'none', description: '装饰线颜色。', example: '#b5432f' },
      { name: 'textDecorationThickness', css: 'text-decoration-thickness', type: 'number', unit: 'px', description: '装饰线粗细，数字按 px 编译。', example: 6 },
      { name: 'textUnderlineOffset', css: 'text-underline-offset', type: 'number', unit: 'px', description: '下划线偏移，数字按 px 编译。', example: 12 },
      { name: 'textUnderlinePosition', css: 'text-underline-position', type: 'string', unit: 'none', description: '下划线位置。', example: 'under' },
      { name: 'textDecorationSkipInk', css: 'text-decoration-skip-ink', type: 'string', unit: 'none', description: '是否跳过墨迹。', example: 'auto' },
      { name: 'textEmphasis', css: 'text-emphasis', type: 'string', unit: 'none', description: '着重号简写。', example: 'filled circle #b5432f' },
      { name: 'textEmphasisStyle', css: 'text-emphasis-style', type: 'string', unit: 'none', description: '着重号样式。', example: 'filled circle' },
      { name: 'textEmphasisColor', css: 'text-emphasis-color', type: 'string', unit: 'none', description: '着重号颜色。', example: '#b5432f' },
      { name: 'textEmphasisPosition', css: 'text-emphasis-position', type: 'string', unit: 'none', description: '着重号位置。', example: 'over right' }
    ]
  },
  {
    id: 'text-paint',
    title: '文字阴影 / 描边 / 填充',
    description: '文字颜色、阴影、描边与填充顺序。',
    params: [
      { name: 'color', css: 'color', type: 'string', unit: 'none', default: '#000000', description: '文字填充颜色。', example: '#1d1a16' },
      { name: 'textShadow', css: 'text-shadow', type: 'string', unit: 'none', description: '文字阴影，可传多组阴影。', example: '0 6px 24px rgba(0, 0, 0, 0.35)' },
      { name: 'webkitTextStroke', css: '-webkit-text-stroke', type: 'string', unit: 'none', description: '描边简写。', example: '2px #f5f1e8' },
      { name: 'webkitTextStrokeWidth', css: '-webkit-text-stroke-width', type: 'number', unit: 'px', description: '描边宽度，数字按 px 编译。', example: 2 },
      { name: 'webkitTextStrokeColor', css: '-webkit-text-stroke-color', type: 'string', unit: 'none', description: '描边颜色。', example: '#f5f1e8' },
      { name: 'webkitTextFillColor', css: '-webkit-text-fill-color', type: 'string', unit: 'none', description: '文字填充颜色。', example: '#1d1a16' },
      { name: 'paintOrder', css: 'paint-order', type: 'string', unit: 'none', description: '绘制顺序。', example: 'stroke fill' }
    ]
  },
  {
    id: 'background',
    title: '背景与颜色',
    description: '背景、渐变与混合。',
    params: [
      { name: 'background', css: 'background', type: 'string', unit: 'none', description: '背景简写，支持渐变。', example: 'linear-gradient(135deg, #fff8e8, #f5e6c8)' },
      { name: 'backgroundColor', css: 'background-color', type: 'string', unit: 'none', description: '背景颜色。', example: '#f5f1e8' },
      { name: 'backgroundImage', css: 'background-image', type: 'string', unit: 'none', description: '背景图或渐变；url() 只能引用包内相对路径。', example: 'linear-gradient(180deg, #fff8e8, #f5e6c8)' },
      { name: 'backgroundSize', css: 'background-size', type: 'string', unit: 'none', description: '背景尺寸。', example: 'cover' },
      { name: 'backgroundPosition', css: 'background-position', type: 'string', unit: 'none', description: '背景位置。', example: '50% 50%' },
      { name: 'backgroundRepeat', css: 'background-repeat', type: 'string', unit: 'none', description: '背景重复。', example: 'no-repeat' },
      { name: 'backgroundClip', css: 'background-clip', type: 'string', unit: 'none', description: '背景裁剪。', example: 'text' },
      { name: 'backgroundOrigin', css: 'background-origin', type: 'string', unit: 'none', description: '背景原点。', example: 'border-box' },
      { name: 'backgroundBlendMode', css: 'background-blend-mode', type: 'string', unit: 'none', description: '背景混合模式。', example: 'multiply' },
      { name: 'backgroundAttachment', css: 'background-attachment', type: 'string', unit: 'none', description: '背景附着方式。', example: 'scroll' }
    ]
  },
  {
    id: 'border',
    title: '边框与圆角',
    description: '边框、圆角与轮廓。',
    params: [
      { name: 'border', css: 'border', type: 'string', unit: 'none', description: '边框简写。', example: '2px solid #1d1a16' },
      { name: 'borderWidth', css: 'border-width', type: 'string', unit: 'none', description: '边框宽度。', example: '2px' },
      { name: 'borderStyle', css: 'border-style', type: 'string', unit: 'none', description: '边框样式。', example: 'solid' },
      { name: 'borderColor', css: 'border-color', type: 'string', unit: 'none', description: '边框颜色。', example: '#1d1a16' },
      { name: 'borderTop', css: 'border-top', type: 'string', unit: 'none', description: '上边框简写。', example: '1px solid #1d1a16' },
      { name: 'borderRight', css: 'border-right', type: 'string', unit: 'none', description: '右边框简写。', example: '1px solid #1d1a16' },
      { name: 'borderBottom', css: 'border-bottom', type: 'string', unit: 'none', description: '下边框简写。', example: '1px solid #1d1a16' },
      { name: 'borderLeft', css: 'border-left', type: 'string', unit: 'none', description: '左边框简写。', example: '1px solid #1d1a16' },
      { name: 'borderRadius', css: 'border-radius', type: 'number', unit: 'px', description: '圆角，数字按 px 编译。', example: 24 },
      { name: 'borderTopLeftRadius', css: 'border-top-left-radius', type: 'number', unit: 'px', description: '左上圆角。', example: 24 },
      { name: 'borderTopRightRadius', css: 'border-top-right-radius', type: 'number', unit: 'px', description: '右上圆角。', example: 24 },
      { name: 'borderBottomRightRadius', css: 'border-bottom-right-radius', type: 'number', unit: 'px', description: '右下圆角。', example: 24 },
      { name: 'borderBottomLeftRadius', css: 'border-bottom-left-radius', type: 'number', unit: 'px', description: '左下圆角。', example: 24 },
      { name: 'outline', css: 'outline', type: 'string', unit: 'none', description: '轮廓简写。', example: '2px dashed #b5432f' },
      { name: 'outlineOffset', css: 'outline-offset', type: 'number', unit: 'px', description: '轮廓偏移。', example: 4 },
      { name: 'padding', css: 'padding', type: 'string', unit: 'none', description: '内边距；group 的内边距会缩小内容框。', example: '24px 32px' }
    ]
  },
  {
    id: 'shadow-filter',
    title: '阴影与滤镜',
    description: '盒阴影与滤镜。',
    params: [
      { name: 'boxShadow', css: 'box-shadow', type: 'string', unit: 'none', description: '盒阴影，可传多组阴影。', example: '0 18px 40px rgba(0, 0, 0, 0.18)' },
      { name: 'filter', css: 'filter', type: 'string', unit: 'none', description: '滤镜。', example: 'drop-shadow(0 4px 12px rgba(0, 0, 0, 0.2))' },
      { name: 'backdropFilter', css: 'backdrop-filter', type: 'string', unit: 'none', description: '背景滤镜。', example: 'blur(12px)' }
    ]
  },
  {
    id: 'mask',
    title: '裁剪与蒙版',
    description: 'clipPath 与 mask 系列。',
    params: [
      { name: 'clipPath', css: 'clip-path', type: 'string', unit: 'none', description: '裁剪路径。', example: 'circle(40% at 50% 50%)' },
      { name: 'mask', css: 'mask', type: 'string', unit: 'none', description: '蒙版简写。', example: 'linear-gradient(#000, transparent)' },
      { name: 'maskImage', css: 'mask-image', type: 'string', unit: 'none', description: '蒙版图像。', example: 'url(assets/images/mask.png)' },
      { name: 'maskSize', css: 'mask-size', type: 'string', unit: 'none', description: '蒙版尺寸。', example: 'cover' },
      { name: 'maskPosition', css: 'mask-position', type: 'string', unit: 'none', description: '蒙版位置。', example: '50% 50%' },
      { name: 'maskRepeat', css: 'mask-repeat', type: 'string', unit: 'none', description: '蒙版重复。', example: 'no-repeat' },
      { name: 'maskMode', css: 'mask-mode', type: 'string', unit: 'none', description: '蒙版模式。', example: 'alpha' },
      { name: 'maskOrigin', css: 'mask-origin', type: 'string', unit: 'none', description: '蒙版原点。', example: 'border-box' },
      { name: 'maskClip', css: 'mask-clip', type: 'string', unit: 'none', description: '蒙版裁剪。', example: 'border-box' },
      { name: 'maskComposite', css: 'mask-composite', type: 'string', unit: 'none', description: '蒙版合成。', example: 'intersect' }
    ]
  },
  {
    id: 'custom-properties',
    title: '自定义属性',
    description: '`--*` 自定义属性，值按字符串输出，可在场景 CSS 与其他节点的 var() 中引用。',
    params: [
      { name: '--cg-color-ink', css: '--cg-color-ink', type: 'string', unit: 'none', description: '示例自定义属性。', example: '#1d1a16' }
    ]
  }
];

/** Flat list of every catalogued style parameter. */
export const STYLE_PARAMS: readonly StyleParamMetaFlat[] = STYLE_PARAM_GROUPS.flatMap((group) =>
  group.params.map((param) => ({ ...param, group: group.id }))
);

export interface StyleParamMetaFlat {
  name: string;
  css: string;
  type: 'string' | 'number';
  unit: 'px' | 'none';
  default?: unknown;
  enum?: readonly string[];
  description: string;
  example?: unknown;
  group: string;
}

export function findStyleParam(name: string): StyleParamMetaFlat | undefined {
  return STYLE_PARAMS.find((param) => param.name === name);
}

export function listStyleGroups(): readonly StyleParamGroup[] {
  return STYLE_PARAM_GROUPS;
}
