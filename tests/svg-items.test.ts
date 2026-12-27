import { describe, expect, it } from 'vitest';
import {
  checkSvgSource,
  parseTransform,
  pathPoints,
  pickSvgElement,
  scanSvgElements,
  scanSvgMovableItems
} from '@canvas-gui/core/schema';

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="200" height="200">
  <defs>
    <linearGradient id="g1"><stop offset="0" stop-color="#fff"/></linearGradient>
    <circle id="notRendered" cx="10" cy="10" r="5" fill="url(#g1)"/>
  </defs>
  <rect x="0" y="0" width="200" height="200" fill="#06101F"/>
  <g data-cg-item="tree" data-cg-kind="tree">
    <polygon points="100,20 140,120 60,120" fill="#1c5643"/>
  </g>
  <g transform="translate(20,40)">
    <g data-cg-item="sock-1" data-cg-kind="sock" opacity="0.8" fill="#b5432f">
      <path d="M 0 0 L 20 0 L 20 30 L 0 30 Z"/>
    </g>
  </g>
  <circle cx="180" cy="20" r="6" fill="#fff"/>
</svg>`;

describe('parseTransform', () => {
  it('parses translate / scale / rotate / matrix', () => {
    expect(parseTransform('translate(10,20)')).toEqual([1, 0, 0, 1, 10, 20]);
    expect(parseTransform('scale(2)')).toEqual([2, 0, 0, 2, 0, 0]);
    expect(parseTransform('matrix(1,2,3,4,5,6)')).toEqual([1, 2, 3, 4, 5, 6]);
    expect(parseTransform(null)).toEqual([1, 0, 0, 1, 0, 0]);
  });

  it('composes multiple transforms', () => {
    const m = parseTransform('translate(10,0) scale(2)');
    // x' = 2x + 10
    expect(m[0]).toBe(2);
    expect(m[4]).toBe(10);
  });
});

describe('pathPoints', () => {
  it('collects the coordinate hull of every command', () => {
    const points = pathPoints('M 0 0 L 10 0 C 12 5 14 5 20 10 Z');
    expect(points.length).toBeGreaterThan(0);
    expect(Math.max(...points.map((p) => p[0]))).toBe(20);
  });

  it('handles relative commands and arcs', () => {
    const points = pathPoints('m 5 5 l 10 0 a 5 5 0 0 1 10 0 z');
    expect(Math.max(...points.map((p) => p[0]))).toBe(25);
  });
});

describe('scanSvgMovableItems', () => {
  const scan = scanSvgMovableItems(SVG, 'nodes/scene.svg');

  it('finds only the marked elements', () => {
    expect(scan.items.map((item) => item.id)).toEqual(['tree', 'sock-1']);
    expect(scan.items[0]?.kind).toBe('tree');
    expect(scan.items[1]?.tag).toBe('g');
    expect(scan.errors).toEqual([]);
  });

  it('exposes the editable attributes', () => {
    const sock = scan.items.find((item) => item.id === 'sock-1');
    expect(sock?.opacity).toBe('0.8');
    expect(sock?.fill).toBe('#b5432f');
    expect(sock?.transform).toBeNull();
  });

  it('computes a bbox in root space including the ancestor transform', () => {
    const sock = scan.items.find((item) => item.id === 'sock-1');
    // path 0,0 → 20,30 translated by (20,40)
    expect(sock?.bbox).toEqual({ x: 20, y: 40, width: 20, height: 30 });

    const tree = scan.items.find((item) => item.id === 'tree');
    expect(tree?.bbox).toEqual({ x: 60, y: 20, width: 80, height: 100 });
  });

  it('counts the background separately', () => {
    // svg + rect + g(tree 的外层无关) + g + circle，减去两个 item 及其子树
    expect(scan.elementCount).toBeGreaterThan(scan.items.length);
    expect(scan.backgroundElementCount).toBeGreaterThan(0);
  });

  it('rejects duplicate ids', () => {
    const bad = SVG.replace('data-cg-item="sock-1"', 'data-cg-item="tree"');
    const result = scanSvgMovableItems(bad, 'nodes/scene.svg');
    expect(result.errors.some((error) => error.code === 'SOURCE_SVG_ITEM_ID_DUPLICATE')).toBe(true);
  });

  it('rejects an empty id', () => {
    const bad = SVG.replace('data-cg-item="sock-1"', 'data-cg-item=""');
    const result = scanSvgMovableItems(bad, 'nodes/scene.svg');
    expect(result.errors.some((error) => error.code === 'SOURCE_SVG_ITEM_ID_EMPTY')).toBe(true);
  });

  it('rejects an item inside defs', () => {
    const bad = SVG.replace('<circle id="notRendered"', '<circle data-cg-item="ghost"');
    const result = scanSvgMovableItems(bad, 'nodes/scene.svg');
    expect(result.errors.some((error) => error.code === 'SOURCE_SVG_ITEM_IN_DEFS')).toBe(true);
  });

  it('is enforced by checkSvgSource', () => {
    const bad = SVG.replace('data-cg-item="sock-1"', 'data-cg-item="tree"');
    const errors = checkSvgSource(bad, 'nodes/scene.svg');
    expect(errors.some((error) => error.code === 'SOURCE_SVG_ITEM_ID_DUPLICATE')).toBe(true);
  });
});

describe('scanSvgElements', () => {
  const scan = scanSvgElements(SVG, 'nodes/scene.svg');

  it('reports the same viewBox as the item scanner', () => {
    expect(scan.viewBox).toEqual(scanSvgMovableItems(SVG, 'nodes/scene.svg').viewBox);
    expect(scan.errors).toEqual([]);
  });

  it('covers every element, including defs and item subtrees', () => {
    const paths = scan.elements.map((element) => element.path);
    expect(paths).toContain('svg');
    expect(paths).toContain('svg>defs[1]');
    expect(paths).toContain('svg>g[1]');
    expect(paths).toContain('svg>g[1]>polygon[1]');
    expect(paths).toContain('svg>g[2]>g[1]>path[1]');
    expect(scan.elements.length).toBe(scanSvgMovableItems(SVG, 'nodes/scene.svg').elementCount);
  });

  it('flags item membership and defs membership', () => {
    const byPath = new Map(scan.elements.map((element) => [element.path, element]));
    expect(byPath.get('svg>g[1]')?.itemId).toBe('tree');
    expect(byPath.get('svg>g[1]')?.insideItem).toBe(false);
    expect(byPath.get('svg>g[1]>polygon[1]')?.insideItem).toBe(true);
    expect(byPath.get('svg>defs[1]')?.inDefs).toBe(true);
    expect(byPath.get('svg>defs[1]>lineargradient[1]')?.inDefs).toBe(true);
    expect(byPath.get('svg>g[1]')?.inDefs).toBe(false);
  });

  it('gives containers no own box but a subtree box', () => {
    const byPath = new Map(scan.elements.map((element) => [element.path, element]));
    const tree = byPath.get('svg>g[1]')!;
    expect(tree.box).toBeNull();
    expect(tree.subtreeBox).toEqual({ x: 60, y: 20, width: 80, height: 100 });
    expect(byPath.get('svg>g[1]>polygon[1]')?.box).toEqual({ x: 60, y: 20, width: 80, height: 100 });
  });

  it('reports a parse error instead of throwing', () => {
    const broken = scanSvgElements('<svg><g></svg>', 'nodes/scene.svg');
    expect(broken.errors.some((error) => error.code === 'SOURCE_SVG_PARSE_ERROR')).toBe(true);
    expect(broken.elements).toEqual([]);
  });
});

describe('pickSvgElement', () => {
  const scan = scanSvgElements(SVG, 'nodes/scene.svg');

  it('picks the topmost background element under the point', () => {
    // 背景圆 (174,14)-(186,26) 在最上层
    expect(pickSvgElement(scan, 180, 20)?.path).toBe('svg>circle[1]');
    expect(pickSvgElement(scan, 100, 100)?.path).toBe('svg>rect[1]');
  });

  it('never picks an element inside a movable item', () => {
    // 树的多边形覆盖 (60,20)-(140,120)，但它属于 item，不能被点选为背景
    const picked = pickSvgElement(scan, 100, 100);
    expect(picked?.path).not.toBe('svg>g[1]>polygon[1]');
    expect(picked?.insideItem).toBe(false);
  });

  it('never picks defs content or the root', () => {
    expect(pickSvgElement(scan, 10, 10)?.tag).not.toBe('lineargradient');
    expect(pickSvgElement(scan, 100, 100)?.tag).not.toBe('svg');
  });

  it('returns undefined outside every element', () => {
    expect(pickSvgElement(scan, -50, -50)).toBeUndefined();
  });

  it('falls back to a container when no leaf geometry matches', () => {
    const hollow = scanSvgElements(
      '<svg viewBox="0 0 100 100"><g><g data-cg-kind="empty"/></g></svg>',
      'nodes/scene.svg'
    );
    // 空 <g> 没有几何，命中靠子树包围盒；这里没有任何可绘制元素
    expect(pickSvgElement(hollow, 50, 50)).toBeUndefined();
  });

  it('picks the later sibling when two background shapes overlap', () => {
    const overlapping = scanSvgElements(
      '<svg viewBox="0 0 100 100"><rect x="0" y="0" width="50" height="50"/><rect x="25" y="25" width="50" height="50"/></svg>',
      'nodes/scene.svg'
    );
    expect(pickSvgElement(overlapping, 40, 40)?.path).toBe('svg>rect[2]');
    expect(pickSvgElement(overlapping, 10, 10)?.path).toBe('svg>rect[1]');
  });
});
