/** Attach movable-item scans to `svg` nodes and map item boxes onto node frames. */

import { scanSvgMovableItems } from '@canvas-gui/core/schema';
import type { Box, Frame, SvgItemScan, SvgMovableItem } from '@canvas-gui/core/schema';
import type { PackageContents } from '@canvas-gui/core/package/browser';
import { flattenTree, type TreeItem } from './model';

export function attachSvgScans(tree: TreeItem, contents: PackageContents): Map<string, SvgItemScan> {
  const map = new Map<string, SvgItemScan>();
  const decoder = new TextDecoder('utf-8');

  for (const item of flattenTree(tree)) {
    const node = item.node;
    if (node.type !== 'svg') continue;
    const data = contents.files.get(node.source.path);
    if (!data) continue;
    const scan = scanSvgMovableItems(decoder.decode(data), node.source.path);
    item.svgScan = scan;
    map.set(node.id, scan);
  }

  return map;
}

export interface FrameScale {
  scaleX: number;
  scaleY: number;
  offsetX: number;
  offsetY: number;
  source: Box;
}

/**
 * How the SVG user space maps onto the node frame.
 * Mirrors the compiler's `fit` handling: contain/cover scale uniformly and centre,
 * fill stretches, none keeps the original size centred.
 */
export function frameScale(viewBox: Box | null, frame: Frame, fit: string | undefined): FrameScale {
  const source = viewBox ?? { x: 0, y: 0, width: frame.width, height: frame.height };
  if (source.width <= 0 || source.height <= 0) {
    return { scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0, source };
  }

  let scaleX = 1;
  let scaleY = 1;
  if (fit === 'none') {
    scaleX = 1;
    scaleY = 1;
  } else if (fit === 'fill') {
    scaleX = frame.width / source.width;
    scaleY = frame.height / source.height;
  } else {
    const uniform = fit === 'cover'
      ? Math.max(frame.width / source.width, frame.height / source.height)
      : Math.min(frame.width / source.width, frame.height / source.height);
    scaleX = uniform;
    scaleY = uniform;
  }

  return {
    scaleX,
    scaleY,
    offsetX: (frame.width - source.width * scaleX) / 2,
    offsetY: (frame.height - source.height * scaleY) / 2,
    source
  };
}

/** Map a box expressed in the SVG root user space onto the node frame. */
export function mapBoxToFrame(box: Box, viewBox: Box | null, frame: Frame, fit: string | undefined): Box {
  const { scaleX, scaleY, offsetX, offsetY, source } = frameScale(viewBox, frame, fit);
  return {
    x: offsetX + (box.x - source.x) * scaleX,
    y: offsetY + (box.y - source.y) * scaleY,
    width: box.width * scaleX,
    height: box.height * scaleY
  };
}

/** Inverse of `mapBoxToFrame` for a point: node-frame coordinates → SVG user space. */
export function framePointToSvg(
  x: number,
  y: number,
  viewBox: Box | null,
  frame: Frame,
  fit: string | undefined
): { x: number; y: number } {
  const { scaleX, scaleY, offsetX, offsetY, source } = frameScale(viewBox, frame, fit);
  return {
    x: source.x + (x - offsetX) / (scaleX === 0 ? 1 : scaleX),
    y: source.y + (y - offsetY) / (scaleY === 0 ? 1 : scaleY)
  };
}

/** A drag delta in node-frame pixels expressed in SVG user units. */
export function frameDeltaToSvg(
  dx: number,
  dy: number,
  viewBox: Box | null,
  frame: Frame,
  fit: string | undefined
): { dx: number; dy: number } {
  const { scaleX, scaleY } = frameScale(viewBox, frame, fit);
  return {
    dx: dx / (scaleX === 0 ? 1 : scaleX),
    dy: dy / (scaleY === 0 ? 1 : scaleY)
  };
}

export function itemBoxInNodeFrame(item: SvgMovableItem, scan: SvgItemScan, frame: Frame, fit: string | undefined): Box | null {
  if (!item.bbox) return null;
  return mapBoxToFrame(item.bbox, scan.viewBox, frame, fit);
}
