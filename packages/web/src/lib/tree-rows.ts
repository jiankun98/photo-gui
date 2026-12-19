/** Flatten a scene tree into the rows the layer panel renders. */

import type { SvgItemScan, SvgMovableItem } from '@canvas-gui/core/schema';
import type { TreeItem } from './model';
import { matchesQuery } from './model';

export interface TreeRow {
  item: TreeItem;
  depth: number;
  hasChildren: boolean;
  collapsed: boolean;
  /** Set when the row is an SVG movable item declared inside `item`. */
  svgItem?: SvgMovableItem;
  /** Set when the row summarises the inert SVG background of `item`. */
  svgBackground?: SvgItemScan;
}

function subtreeMatches(item: TreeItem, query: string): boolean {
  if (matchesQuery(item.node, query)) return true;
  if (item.svgScan?.items.some((svgItem) => svgItem.id.toLowerCase().includes(query))) return true;
  return item.children.some((child) => subtreeMatches(child, query));
}

/**
 * Pre-order flatten: a parent is always emitted before its children, a collapsed group
 * hides its descendants, and an active query keeps every ancestor of a match.
 *
 * `svg` nodes with movable items emit one row per item plus a background summary row.
 */
export function buildTreeRows(
  tree: TreeItem,
  query: string,
  collapsed: ReadonlySet<string>
): TreeRow[] {
  const trimmed = query.trim();
  const needle = trimmed.toLowerCase();
  const out: TreeRow[] = [];

  const walk = (item: TreeItem, depth: number): void => {
    if (trimmed !== '' && !subtreeMatches(item, needle)) return;
    const isCollapsed = trimmed === '' && collapsed.has(item.node.id);
    const scan = item.svgScan;
    const hasSvgRows = Boolean(scan && (scan.items.length > 0 || scan.backgroundElementCount > 0));

    out.push({
      item,
      depth,
      hasChildren: item.children.length > 0 || hasSvgRows,
      collapsed: isCollapsed
    });
    if (isCollapsed) return;

    if (scan) {
      for (const svgItem of scan.items) {
        if (trimmed !== '' && !svgItem.id.toLowerCase().includes(needle)) continue;
        out.push({ item, depth: depth + 1, hasChildren: false, collapsed: false, svgItem });
      }
      if (scan.backgroundElementCount > 0 && trimmed === '') {
        out.push({ item, depth: depth + 1, hasChildren: false, collapsed: false, svgBackground: scan });
      }
    }

    for (const child of item.children) walk(child, depth + 1);
  };

  walk(tree, 0);
  return out;
}
