import { describe, expect, it } from 'vitest';
import { createScene } from '@canvas-gui/core/scene';
import {
  addNode,
  groupNodes,
  moveNode,
  removeAsset,
  removeNode,
  setNodeSource,
  setStylesheet,
  setTokens,
  ungroupNode,
  updateNode
} from '@canvas-gui/core/scene';
import { CgError, flattenNodes, validateScene, type SceneNode } from '@canvas-gui/core/schema';

function box(id: string, x = 0): SceneNode {
  return { id, type: 'box', frame: { x, y: 0, width: 10, height: 10 } };
}

describe('scene operations', () => {
  it('adds, updates and removes nodes immutably', () => {
    const scene = createScene({ canvas: { width: 100, height: 100 } });
    const added = addNode(scene, box('a'));
    expect(scene.root.children).toHaveLength(0);
    expect(added.scene.root.children).toHaveLength(1);
    expect(added.scene.revision).toBe(scene.revision + 1);
    expect(added.changed[0]?.op).toBe('node.add');

    const updated = updateNode(added.scene, 'a', { opacity: 0.5 });
    expect(updated.scene.root.children[0]?.opacity).toBe(0.5);

    const removed = removeNode(updated.scene, 'a');
    expect(removed.scene.root.children).toHaveLength(0);
  });

  it('rejects immutable field changes and unknown nodes', () => {
    const scene = addNode(createScene({ canvas: { width: 100, height: 100 } }), box('a')).scene;
    expect(() => updateNode(scene, 'a', { id: 'b' } as never)).toThrowError(CgError);
    expect(() => updateNode(scene, 'missing', { opacity: 1 })).toThrowError(/does not exist/);
    expect(() => removeNode(scene, 'root')).toThrowError(/root node cannot be removed/);
  });

  it('reorders and reparent without cycles', () => {
    let scene = createScene({ canvas: { width: 100, height: 100 } });
    scene = addNode(scene, box('a')).scene;
    scene = addNode(scene, box('b')).scene;
    scene = addNode(scene, { id: 'g', type: 'group', frame: { x: 0, y: 0, width: 50, height: 50 }, children: [] }).scene;

    const moved = moveNode(scene, 'b', { parentId: 'g', index: 0 });
    expect(moved.scene.root.children.map((child) => child.id)).toEqual(['a', 'g']);
    expect((moved.scene.root.children[1] as { children: SceneNode[] }).children[0]?.id).toBe('b');

    expect(() => moveNode(moved.scene, 'g', { parentId: 'g' })).toThrowError(/cannot be moved into itself/);
  });

  it('groups and ungroups while preserving absolute positions', () => {
    let scene = createScene({ canvas: { width: 100, height: 100 } });
    scene = addNode(scene, box('a', 10)).scene;
    scene = addNode(scene, box('b', 30)).scene;

    const grouped = groupNodes(scene, ['a', 'b'], { id: 'g' });
    const group = grouped.scene.root.children[0] as { children: SceneNode[]; frame: { x: number } };
    expect(group.frame.x).toBe(10);
    expect(group.children.map((child) => child.frame.x)).toEqual([0, 20]);

    const ungrouped = ungroupNode(grouped.scene, 'g');
    expect(ungrouped.scene.root.children.map((child) => child.frame.x)).toEqual([10, 30]);
  });

  it('refuses to remove an asset that is still referenced', () => {
    const scene = createScene({ canvas: { width: 100, height: 100 } });
    scene.assets = {
      fonts: [],
      images: [
        {
          id: 'bg',
          path: 'assets/images/bg.png',
          mime: 'image/png',
          sha256: '0'.repeat(64),
          width: 10,
          height: 10,
          license: 'user-supplied',
          source: 'internal'
        }
      ]
    };
    const withImage = addNode(scene, {
      id: 'bg-node',
      type: 'image',
      frame: { x: 0, y: 0, width: 10, height: 10 },
      asset: 'bg'
    }).scene;
    expect(() => removeAsset(withImage, 'bg')).toThrowError(/referenced by a node/);
  });

  it('stores source references and tokens', () => {
    let scene = createScene({ canvas: { width: 100, height: 100 } });
    scene = addNode(scene, {
      id: 'ornament',
      type: 'svg',
      frame: { x: 0, y: 0, width: 10, height: 10 },
      source: { path: 'nodes/ornament.svg', sha256: '0'.repeat(64) }
    }).scene;

    const sourced = setNodeSource(scene, 'ornament', { path: 'nodes/ornament.svg', sha256: 'a'.repeat(64) });
    expect((sourced.scene.root.children[0] as { source: { sha256: string } }).source.sha256).toBe('a'.repeat(64));

    const styled = setStylesheet(sourced.scene, { id: 'main', source: { path: 'nodes/main.css', sha256: 'b'.repeat(64) } });
    expect(styled.scene.styles).toHaveLength(1);

    const tokened = setTokens(styled.scene, { '--cg-color-ink': '#1d1a16' });
    expect(tokened.scene.tokens?.cssVariables?.['--cg-color-ink']).toBe('#1d1a16');
    expect(validateScene(tokened.scene).errors).toEqual([]);
  });

  it('flattens in paint order', () => {
    let scene = createScene({ canvas: { width: 100, height: 100 } });
    scene = addNode(scene, box('a')).scene;
    scene = addNode(scene, { id: 'g', type: 'group', frame: { x: 0, y: 0, width: 10, height: 10 }, children: [box('b')] }).scene;
    expect(flattenNodes(scene.root).map((node) => node.id)).toEqual(['root', 'a', 'g', 'b']);
  });
});
