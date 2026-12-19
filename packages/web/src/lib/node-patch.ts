/**
 * Node patch application. Leaf module: no dependency on the export or edit layers, so
 * `export-package` and `node-edit-ops` can both use it without a cycle.
 */

import type { Scene, SceneNode } from '@canvas-gui/core/schema';
import type { NodePatch } from './edit-session';

/** Apply every node patch to a cloned scene. The input scene is never mutated. */
export function applyNodePatches(scene: Scene, nodes: ReadonlyMap<string, NodePatch>): Scene {
  if (nodes.size === 0) return scene;
  const next = structuredClone(scene) as Scene;

  const walk = (node: SceneNode): void => {
    const patch = nodes.get(node.id);
    if (patch) {
      if (patch.frame) node.frame = { ...patch.frame };
      if (patch.opacity !== undefined) {
        if (patch.opacity === null) delete node.opacity;
        else node.opacity = patch.opacity;
      }
      for (const key of ['backgroundColor', 'color'] as const) {
        const value = patch[key];
        if (value === undefined) continue;
        const style = { ...(node.style ?? {}) } as Record<string, unknown>;
        if (value === null) delete style[key];
        else style[key] = value;
        if (Object.keys(style).length === 0) delete node.style;
        else node.style = style as SceneNode['style'];
      }
    }
    if (node.type === 'group') node.children.forEach(walk);
  };
  walk(next.root);

  return next;
}
