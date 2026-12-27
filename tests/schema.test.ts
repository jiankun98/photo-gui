import { describe, expect, it } from 'vitest';
import {
  checkCssSource,
  checkStyleProperty,
  styleMapToDeclarations,
  toCssPropertyName,
  toErrorShape,
  validateScene,
  validateStyleMap,
  type Scene,
  type SceneNode
} from '@canvas-gui/core/schema';
import { createScene } from '@canvas-gui/core/scene';

function baseScene(): Scene {
  const scene = createScene({ canvas: { width: 400, height: 300 } });
  return scene;
}

function withNode(node: SceneNode): Scene {
  const scene = baseScene();
  scene.assets = { fonts: [{ id: 'font-main', path: 'assets/fonts/main.woff2', mime: 'font/woff2', sha256: '0'.repeat(64), family: 'Example', weight: 400, style: 'normal', license: 'user-supplied', source: 'internal' }], images: [] };
  scene.root.children = [node];
  return scene;
}

describe('style key normalization', () => {
  it('converts camelCase and vendor prefixes', () => {
    expect(toCssPropertyName('fontSize')).toBe('font-size');
    expect(toCssPropertyName('textDecorationLine')).toBe('text-decoration-line');
    expect(toCssPropertyName('webkitTextStrokeWidth')).toBe('-webkit-text-stroke-width');
    expect(toCssPropertyName('WebkitLineClamp')).toBe('-webkit-line-clamp');
    expect(toCssPropertyName('font-size')).toBe('font-size');
    expect(toCssPropertyName('--cg-color-ink')).toBe('--cg-color-ink');
  });
});

describe('style rejection rules', () => {
  it('rejects geometry, transform and dynamic properties', () => {
    for (const key of ['position', 'top', 'left', 'width', 'height', 'display', 'flex', 'grid', 'gap', 'alignItems', 'justifyContent', 'transform', 'opacity', 'mixBlendMode', 'animation', 'transition', 'content', 'verticalAlign', 'objectFit']) {
      const errors = validateStyleMap({ [key]: 'x' });
      expect(errors.some((error) => error.code === 'STYLE_PROPERTY_REJECTED'), `${key} should be rejected`).toBe(true);
    }
  });

  it('accepts an open set of legal CSS declarations', () => {
    const errors = validateStyleMap({
      fontSize: 180,
      color: '#1d1a16',
      textShadow: '0 6px 24px rgba(0, 0, 0, 0.35)',
      backgroundImage: 'linear-gradient(180deg, #fff8e8, #f5e6c8)',
      boxShadow: '0 18px 40px rgba(0, 0, 0, 0.18), 0 2px 6px rgba(0,0,0,0.2)',
      filter: 'drop-shadow(0 4px 12px rgba(0, 0, 0, 0.2))',
      '--cg-color-ink': '#1d1a16'
    });
    expect(errors).toEqual([]);
  });

  it('rejects declaration injection and unsafe values', () => {
    expect(validateStyleMap({ color: 'red; background: url(x)' })[0]?.code).toBe('STYLE_VALUE_UNSAFE');
    expect(validateStyleMap({ color: 'red !important' })[0]?.code).toBe('STYLE_VALUE_UNSAFE');
    expect(validateStyleMap({ color: 'expression(alert(1))' })[0]?.code).toBe('STYLE_VALUE_UNSAFE');
    expect(validateStyleMap({ backgroundImage: 'url(https://example.com/a.png)' })[0]?.code).toBe('STYLE_URL_FORBIDDEN');
    expect(validateStyleMap({ backgroundImage: 'url(data:image/png;base64,AAAA)' })[0]?.code).toBe('STYLE_VALUE_UNSAFE');
    expect(validateStyleMap({ backgroundImage: 'url(/abs/path.png)' })[0]?.code).toBe('STYLE_URL_FORBIDDEN');
    expect(validateStyleMap({ color: 12 })[0]).toBeUndefined();
    expect(validateStyleMap({ color: Number.NaN })[0]?.code).toBe('STYLE_VALUE_INVALID');
  });

  it('allows package-relative url() and #fragment only', () => {
    expect(validateStyleMap({ backgroundImage: 'url(assets/images/paper.png)' })).toEqual([]);
    expect(validateStyleMap({ backgroundImage: 'url(#clip-a)' })).toEqual([]);
    expect(validateStyleMap({ backgroundImage: 'url(../secret.png)' })[0]?.code).toBe('STYLE_URL_FORBIDDEN');
  });

  it('keeps the data: ban scoped to node style, not scene-level CSS', () => {
    // Node style: forbidden (ADR 0009 §3, 03-scene-format §4.10, 08-security §4.4).
    expect(validateStyleMap({ backgroundImage: 'url(data:image/svg+xml;charset=utf-8,%3Csvg%3E)' })[0]?.code).toBe(
      'STYLE_VALUE_UNSAFE'
    );

    // Scene-level CSS: only REMOTE urls are forbidden (06-render-pipeline §6.4, 08-security §4.1).
    expect(checkCssSource('.a{background-image:url("data:image/svg+xml;charset=utf-8,%3Csvg%3E")}', 'nodes/a.css')).toEqual(
      []
    );
    expect(checkCssSource('.a{background-image:url(https://example.com/a.png)}', 'nodes/a.css')[0]?.code).toBe(
      'SOURCE_CSS_REMOTE_URL_FORBIDDEN'
    );
    expect(checkCssSource('.a{background-image:url(data:text/html,%3Cscript%3E)}', 'nodes/a.css')[0]?.code).toBe(
      'SOURCE_CSS_REMOTE_URL_FORBIDDEN'
    );
  });

  it('allows widget verticalAlign only on text nodes', () => {
    expect(validateStyleMap({ verticalAlign: 'center' }, { allowTextVerticalAlign: true })).toEqual([]);
    expect(validateStyleMap({ verticalAlign: 'middle' }, { allowTextVerticalAlign: true })[0]?.code).toBe(
      'STYLE_VERTICAL_ALIGN_INVALID'
    );
    expect(validateStyleMap({ verticalAlign: 'center' })[0]?.code).toBe('STYLE_PROPERTY_REJECTED');
  });

  it('compiles numbers to px except for unitless properties', () => {
    expect(styleMapToDeclarations({ fontSize: 180, fontWeight: 700, lineHeight: 1.1, letterSpacing: 4 })).toEqual([
      'font-size:180px',
      'font-weight:700',
      'line-height:1.1',
      'letter-spacing:4px'
    ]);
    expect(styleMapToDeclarations({ verticalAlign: 'top' })).toEqual([]);
  });

  it('exposes rejection metadata for widget reuse', () => {
    expect(checkStyleProperty('position').rejected).toBe(true);
    expect(checkStyleProperty('color').rejected).toBe(false);
  });
});

describe('scene validation', () => {
  it('accepts a text node whose typography lives in style', () => {
    const scene = withNode({
      id: 'hero-title',
      type: 'text',
      frame: { x: 10, y: 10, width: 200, height: 80 },
      text: '冬至',
      fontAsset: 'font-main',
      style: { fontSize: 180, color: '#1d1a16', verticalAlign: 'center' }
    });
    const result = validateScene(scene);
    expect(result.errors).toEqual([]);
  });

  it('rejects a text node without a bound font asset', () => {
    const scene = withNode({
      id: 'hero-title',
      type: 'text',
      frame: { x: 10, y: 10, width: 200, height: 80 },
      text: '冬至',
      fontAsset: 'missing'
    });
    const result = validateScene(scene);
    expect(result.errors.some((error) => error.code === 'SCENE_FONT_NOT_FOUND')).toBe(true);
  });

  it('rejects html nodes and unknown node types', () => {
    const scene = baseScene();
    (scene.root.children as unknown as SceneNode[]).push({
      id: 'page',
      type: 'html',
      frame: { x: 0, y: 0, width: 10, height: 10 }
    } as unknown as SceneNode);
    const result = validateScene(scene);
    expect(result.errors.some((error) => error.code === 'SCENE_HTML_NODE_FORBIDDEN')).toBe(true);
  });

  it('rejects a rejected style property on a node', () => {
    const scene = withNode({
      id: 'panel',
      type: 'box',
      frame: { x: 0, y: 0, width: 100, height: 100 },
      style: { position: 'absolute' }
    });
    const result = validateScene(scene);
    expect(result.errors.some((error) => error.code === 'STYLE_PROPERTY_REJECTED')).toBe(true);
  });
});

describe('toErrorShape', () => {
  it('passes through an already-shaped error object', () => {
    // 回归：Result.errors 里的元素已是 CgErrorShape，早期实现会退化成
    // String(obj) === "[object Object]"，在 CLI 上丢掉 code/stage/message。
    const shape = {
      code: 'PSD_EXPORT_EMPTY_CANVAS',
      message: 'Selected page/artboard has no positive canvas size',
      stage: 'format.psd.export'
    };
    expect(toErrorShape(shape)).toEqual(shape);
  });

  it('keeps optional nodeId and path on a shaped error', () => {
    const shape = {
      code: 'X',
      message: 'y',
      stage: 'z',
      nodeId: 'node-1',
      path: 'layers/0'
    };
    expect(toErrorShape(shape)).toEqual(shape);
  });

  it('still wraps Error instances and unknown values', () => {
    expect(toErrorShape(new Error('boom'))).toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'boom'
    });
    expect(toErrorShape('plain')).toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'plain'
    });
  });
});
