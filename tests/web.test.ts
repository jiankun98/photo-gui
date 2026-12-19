import { describe, expect, it } from 'vitest';
import { buildTree } from '../packages/web/src/lib/model';
import { buildTreeRows } from '../packages/web/src/lib/tree-rows';
import { createScene } from '@canvas-gui/core/scene';
import { scanSvgMovableItems } from '@canvas-gui/core/schema';
import type { SceneNode } from '@canvas-gui/core/schema';

function box(id: string, name?: string): SceneNode {
  return { id, type: 'box', name, frame: { x: 0, y: 0, width: 10, height: 10 } };
}

function tree() {
  const scene = createScene({ canvas: { width: 100, height: 100 } });
  scene.root.children = [
    {
      id: 'g',
      type: 'group',
      frame: { x: 0, y: 0, width: 50, height: 50 },
      children: [box('a'), box('b', 'target')]
    },
    box('c')
  ];
  return buildTree(scene.root);
}

describe('layer tree rows', () => {
  it('emits parents before children (pre-order)', () => {
    const rows = buildTreeRows(tree(), '', new Set());
    expect(rows.map((row) => row.item.node.id)).toEqual(['root', 'g', 'a', 'b', 'c']);
    expect(rows.map((row) => row.depth)).toEqual([0, 1, 2, 2, 1]);
  });

  it('hides descendants of a collapsed group', () => {
    const rows = buildTreeRows(tree(), '', new Set(['g']));
    expect(rows.map((row) => row.item.node.id)).toEqual(['root', 'g', 'c']);
    expect(rows[1]?.collapsed).toBe(true);
    expect(rows[1]?.hasChildren).toBe(true);
  });

  it('keeps ancestors of a match and ignores collapse while filtering', () => {
    const rows = buildTreeRows(tree(), 'target', new Set(['g']));
    expect(rows.map((row) => row.item.node.id)).toEqual(['root', 'g', 'b']);
    expect(rows.every((row) => row.collapsed === false)).toBe(true);
  });

  it('drops branches without a match', () => {
    const rows = buildTreeRows(tree(), 'zzz', new Set());
    expect(rows).toEqual([]);
  });

  it('emits movable item rows and a background row under an svg node', () => {
    const scene = createScene({ canvas: { width: 100, height: 100 } });
    const svg = `<svg viewBox="0 0 100 100"><rect width="100" height="100"/>
      <g data-cg-item="sock-1" data-cg-kind="sock"><rect x="10" y="10" width="10" height="10"/></g>
      <circle cx="80" cy="80" r="5"/></svg>`;
    scene.root.children = [
      {
        id: 'art',
        type: 'svg',
        frame: { x: 0, y: 0, width: 100, height: 100 },
        source: { path: 'nodes/art.svg', sha256: '0'.repeat(64) }
      }
    ];

    const built = buildTree(scene.root);
    const artItem = built.children[0]!;
    artItem.svgScan = scanSvgMovableItems(svg, 'nodes/art.svg');

    const rows = buildTreeRows(built, '', new Set());
    expect(rows.map((row) => row.svgItem?.id ?? row.svgBackground?.backgroundElementCount ?? row.item.node.id)).toEqual([
      'root',
      'art',
      'sock-1',
      3 // svg 根 + 背景 rect + 背景 circle；item 及其子树不计入
    ]);
    expect(rows[2]?.depth).toBe(2);
  });
});
