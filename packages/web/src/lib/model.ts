/**
 * Pure scene model helpers for the viewer.
 *
 * The viewer never executes package code and never inserts SVG markup into the DOM,
 * so this module only computes structure: tree shape, absolute frames and a small,
 * strictly validated subset of visual values.
 */

import type { Frame, GroupNode, Scene, SceneNode, StyleMap, SvgItemScan } from '@canvas-gui/core/schema';

export interface TreeItem {
  node: SceneNode;
  depth: number;
  /** Frame accumulated through the ancestor chain. */
  abs: Frame;
  /** JSON path of the node inside `scene.json`. */
  path: string;
  children: TreeItem[];
  /** Present on `svg` nodes: the movable items declared in the SVG source. */
  svgScan?: SvgItemScan;
}

export function isGroup(node: SceneNode): node is GroupNode {
  return node.type === 'group';
}

export function buildTree(root: GroupNode, depth = 0, offsetX = 0, offsetY = 0, path = '$.root'): TreeItem {
  const abs: Frame = {
    x: offsetX + root.frame.x,
    y: offsetY + root.frame.y,
    width: root.frame.width,
    height: root.frame.height
  };
  const insets = contentInsets(root.style);
  const childOriginX = abs.x + insets.left;
  const childOriginY = abs.y + insets.top;

  return {
    node: root,
    depth,
    abs,
    path,
    children: root.children.map((child, index) => {
      const childPath = `${path}.children[${index}]`;
      if (isGroup(child)) {
        return buildTree(child, depth + 1, childOriginX, childOriginY, childPath);
      }
      return {
        node: child,
        depth: depth + 1,
        abs: {
          x: childOriginX + child.frame.x,
          y: childOriginY + child.frame.y,
          width: child.frame.width,
          height: child.frame.height
        },
        path: childPath,
        children: []
      };
    })
  };
}

/** Paint order: parent first, then children in array order. */
export function flattenTree(item: TreeItem, out: TreeItem[] = []): TreeItem[] {
  out.push(item);
  for (const child of item.children) flattenTree(child, out);
  return out;
}

export function findTreeItem(item: TreeItem, id: string): TreeItem | undefined {
  if (item.node.id === id) return item;
  for (const child of item.children) {
    const found = findTreeItem(child, id);
    if (found) return found;
  }
  return undefined;
}

export function countNodes(scene: Scene): number {
  let count = 0;
  const walk = (node: SceneNode): void => {
    count += 1;
    if (isGroup(node)) node.children.forEach(walk);
  };
  walk(scene.root);
  return count;
}

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

const ZERO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

/** `px` or unitless numbers only; anything else (`%`, `calc()`, …) is treated as unknown. */
export function parsePx(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  const match = /^(-?\d+(?:\.\d+)?)(px)?$/.exec(trimmed);
  if (!match) return undefined;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function shorthand(values: string): number[] {
  const parts = values.trim().split(/\s+/).filter(Boolean);
  const numbers = parts.map(parsePx);
  if (numbers.some((value) => value === undefined)) return [];
  const [top = 0, right = top, bottom = top, left = right] = numbers as number[];
  return [top, right, bottom, left];
}

/**
 * Padding + border width of a node, used to locate the child content box.
 * Returns `exact: false` when a value cannot be parsed as px.
 */
export function contentInsets(style: StyleMap | undefined): Insets & { exact: boolean } {
  if (!style) return { ...ZERO_INSETS, exact: true };

  let padding: Insets = { ...ZERO_INSETS };
  let border: Insets = { ...ZERO_INSETS };
  let exact = true;

  const apply = (target: Insets, values: number[]): void => {
    target.top = values[0]!;
    target.right = values[1]!;
    target.bottom = values[2]!;
    target.left = values[3]!;
  };

  if (typeof style.padding === 'string') {
    const values = shorthand(style.padding);
    if (values.length === 4) apply(padding, values);
    else exact = false;
  } else if (style.padding !== undefined) {
    exact = false;
  }

  if (typeof style.borderWidth === 'string') {
    const values = shorthand(style.borderWidth);
    if (values.length === 4) apply(border, values);
    else exact = false;
  }

  if (typeof style.border === 'string') {
    const width = parsePx(style.border.trim().split(/\s+/)[0]);
    if (width === undefined) exact = false;
    else border = { top: width, right: width, bottom: width, left: width };
  }

  for (const [key, side] of [
    ['paddingTop', 'top'],
    ['paddingRight', 'right'],
    ['paddingBottom', 'bottom'],
    ['paddingLeft', 'left']
  ] as const) {
    const value = style[key];
    if (value === undefined) continue;
    const parsed = parsePx(value);
    if (parsed === undefined) exact = false;
    else padding[side] = parsed;
  }

  for (const [key, side] of [
    ['borderTopWidth', 'top'],
    ['borderRightWidth', 'right'],
    ['borderBottomWidth', 'bottom'],
    ['borderLeftWidth', 'left']
  ] as const) {
    const value = style[key];
    if (value === undefined) continue;
    const parsed = parsePx(value);
    if (parsed === undefined) exact = false;
    else border[side] = parsed;
  }

  return {
    top: padding.top + border.top,
    right: padding.right + border.right,
    bottom: padding.bottom + border.bottom,
    left: padding.left + border.left,
    exact
  };
}

const NAMED_COLORS = new Set([
  'transparent', 'black', 'white', 'red', 'green', 'blue', 'gray', 'grey', 'yellow', 'orange',
  'purple', 'pink', 'brown', 'cyan', 'magenta', 'navy', 'teal', 'olive', 'maroon', 'silver',
  'gold', 'rebeccapurple', 'currentcolor'
]);

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FUNCTIONAL = /^(?:rgb|rgba|hsl|hsla)\(\s*[-0-9.,%\s/deg]+\s*\)$/i;

/**
 * Strictly validated colour for the breakdown view.
 * Anything that is not a plain colour literal is dropped: the viewer never passes
 * unvalidated strings into the DOM.
 */
export function safeColor(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  if (NAMED_COLORS.has(trimmed.toLowerCase())) return trimmed;
  if (HEX.test(trimmed)) return trimmed;
  if (FUNCTIONAL.test(trimmed)) return trimmed;
  return undefined;
}

/** Background colour of a node, from `backgroundColor` or a single-colour `background`. */
export function nodeFillColor(style: StyleMap | undefined): string | undefined {
  if (!style) return undefined;
  const direct = safeColor(style.backgroundColor);
  if (direct) return direct;
  const shorthandValue = style.background;
  if (typeof shorthandValue === 'string') {
    const candidate = safeColor(shorthandValue);
    if (candidate) return candidate;
  }
  return undefined;
}

export function nodeFontSize(style: StyleMap | undefined): number | undefined {
  if (!style) return undefined;
  return parsePx(style.fontSize);
}

export function nodeTextColor(style: StyleMap | undefined): string | undefined {
  if (!style) return undefined;
  return safeColor(style.color);
}

export interface NodeSummary {
  id: string;
  type: string;
  name?: string;
  visible: boolean;
  locked: boolean;
  opacity: number;
  frame: Frame;
}

export function summarizeNode(node: SceneNode): NodeSummary {
  return {
    id: node.id,
    type: node.type,
    name: node.name,
    visible: node.visible !== false,
    locked: node.locked === true,
    opacity: node.opacity ?? 1,
    frame: node.frame
  };
}

export function matchesQuery(node: SceneNode, query: string): boolean {
  if (query === '') return true;
  const needle = query.toLowerCase();
  return (
    node.id.toLowerCase().includes(needle) ||
    (node.name ?? '').toLowerCase().includes(needle) ||
    node.type.toLowerCase().includes(needle)
  );
}

/** Ancestor ids of a node, so a filtered tree can auto-expand to matches. */
export function ancestorIds(scene: Scene, targetId: string): string[] {
  const trail: string[] = [];
  const walk = (node: SceneNode, path: string[]): boolean => {
    if (node.id === targetId) {
      trail.push(...path);
      return true;
    }
    if (isGroup(node)) {
      for (const child of node.children) {
        if (walk(child, [...path, node.id])) return true;
      }
    }
    return false;
  };
  walk(scene.root, []);
  return trail;
}
