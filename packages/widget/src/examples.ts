/**
 * Component parameter examples.
 * They are plain data so CLI help, MCP schema generation and docs can reuse them.
 */

import type { BoxInput, CanvasInput, GroupInput, ImageInput, SvgInput, TextInput } from './components.js';

export interface ComponentExample {
  type: 'group' | 'box' | 'text' | 'image' | 'svg' | 'canvas';
  title: string;
  input: GroupInput | BoxInput | TextInput | ImageInput | SvgInput | CanvasInput;
}

const ZERO_HASH = '0'.repeat(64);

export const COMPONENT_EXAMPLES: readonly ComponentExample[] = [
  {
    type: 'group',
    title: '带裁剪与渐变背景的分组',
    input: {
      id: 'hero-group',
      frame: { x: 0, y: 0, width: 1242, height: 900 },
      clip: { type: 'rect', radius: 32 },
      style: {
        backgroundImage: 'linear-gradient(180deg, #f5f1e8, #eadfc8)',
        border: '2px solid #1d1a16',
        boxShadow: '0 18px 48px rgba(0, 0, 0, 0.16)'
      },
      children: []
    }
  },
  {
    type: 'box',
    title: '半透明信息面板',
    input: {
      id: 'info-panel',
      classes: ['panel'],
      frame: { x: 80, y: 900, width: 1080, height: 300 },
      style: {
        background: 'linear-gradient(135deg, rgba(255,255,255,0.92), rgba(245,241,232,0.78))',
        border: '1px solid rgba(29,26,22,0.18)',
        borderRadius: 28,
        boxShadow: '0 20px 48px rgba(29,26,22,0.16)',
        backdropFilter: 'blur(12px)'
      }
    }
  },
  {
    type: 'text',
    title: '完整文字样式（字体、字号、颜色、阴影、下划线、描边）',
    input: {
      id: 'hero-title',
      frame: { x: 120, y: 300, width: 900, height: 220 },
      text: '冬至',
      fontAsset: 'font-main',
      style: {
        fontFamily: '"CG Font font-main", "Example Display", serif',
        fontSize: 180,
        fontWeight: 700,
        lineHeight: 1.1,
        letterSpacing: 4,
        color: '#1d1a16',
        textDecorationLine: 'underline',
        textDecorationColor: '#b5432f',
        textDecorationThickness: 6,
        textUnderlineOffset: 12,
        textShadow: '0 6px 24px rgba(0, 0, 0, 0.35)',
        webkitTextStrokeWidth: 2,
        webkitTextStrokeColor: '#f5f1e8',
        verticalAlign: 'center'
      }
    }
  },
  {
    type: 'image',
    title: '铺满画布的背景图',
    input: {
      id: 'background',
      frame: { x: 0, y: 0, width: 1242, height: 1660 },
      asset: 'bg-main',
      fit: 'cover',
      position: '50% 50%',
      alt: '',
      style: {
        borderRadius: 32,
        boxShadow: '0 24px 64px rgba(0, 0, 0, 0.28)',
        filter: 'saturate(1.05) contrast(1.02)'
      }
    }
  },
  {
    type: 'svg',
    title: '继承 currentColor 的矢量装饰',
    input: {
      id: 'ornament',
      frame: { x: 100, y: 100, width: 400, height: 400 },
      source: { path: 'nodes/ornament.svg', sha256: ZERO_HASH },
      fit: 'contain',
      style: {
        color: '#b5432f',
        filter: 'drop-shadow(0 8px 18px rgba(0, 0, 0, 0.25))'
      }
    }
  },
  {
    type: 'canvas',
    title: '固定种子的程序化纸纹',
    input: {
      id: 'paper-texture',
      frame: { x: 0, y: 0, width: 1242, height: 1660 },
      source: { path: 'nodes/paper-texture.js', sha256: ZERO_HASH },
      seed: 20261219,
      params: { grain: 0.08, warmth: 0.35 },
      style: { filter: 'blur(1px)', borderRadius: 24 }
    }
  }
];

export function exampleFor(type: string): ComponentExample | undefined {
  return COMPONENT_EXAMPLES.find((example) => example.type === type);
}
