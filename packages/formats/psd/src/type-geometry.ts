import type { UddTextLayout } from '@canvas-gui/document';
import type { LayerTextData } from 'ag-psd';
import { coordinates, real, type Dictionary } from './txt2-engine.js';

type Point = [number, number];

function cubic(a: Point, b: Point, c: Point, d: Point, t: number): Point {
  const u = 1 - t;
  const at = (i: number) => u ** 3 * a[i] + 3 * t * u ** 2 * b[i] + 3 * u * t ** 2 * c[i] + t ** 3 * d[i];
  return [at(0), at(1)];
}

// Photoshop stores two handles per anchor and repeats shared endpoints in Txt2.
export function geometry(layout: UddTextLayout, text: LayerTextData) {
  const vertical = layout.type === 'vertical';
  const path: Dictionary = { 2: { 1: vertical ? 2 : undefined, 6: coordinates(-1, -1),
    11: { 4: -1, 18: -1, 22: real(0.025) } } };
  let width = 0, height = 0;
  text.orientation = vertical ? 'vertical' : 'horizontal';
  text.shapeType = 'point';
  text.pointBase = [0, 0];
  let length = 0;
  const samples: { x: number; y: number; length: number }[] = [];
  if (layout.type === 'paragraph') {
    width = layout.width;
    height = layout.height;
    if (!(width > 0 && height > 0 && width <= 30000 && height <= 30000)) throw Error('Invalid paragraph box');
    text.shapeType = 'box';
    delete text.pointBase;
    text.boxBounds = [0, 0, width, height];
    const corners = [[0, 0], [width, 0], [width, height], [0, height], [0, 0]];
    path[1] = { 0: coordinates(...corners.slice(1).flatMap((p, i) => [...corners[i], ...corners[i], ...p, ...p])) };
    path[2] = { 0: 1, 6: coordinates(-2, -2), 11: { 4: -2, 18: -2, 22: real(0.025) } };
  } else if (layout.type === 'curve') {
    const { knots } = layout;
    if (knots.length < 2 || knots.length > 256) throw Error('Invalid curve length');
    const controls: number[] = [];
    for (let i = 1; i < knots.length; i++) {
      const a = knots[i - 1], b = knots[i];
      const points: [Point, Point, Point, Point] = [a.anchor, a.left, b.right, b.anchor];
      if (points.some(p => p.length !== 2 || p.some(v => !Number.isFinite(v) || Math.abs(v) > 100000)))
        throw Error('Invalid curve coordinates');
      controls.push(...points.flat());
      for (let j = i === 1 ? 0 : 1; j <= 256; j++) {
        const [x, y] = cubic(...points, j / 256);
        const prev = samples[samples.length - 1];
        const distance = prev ? Math.hypot(x - prev.x, y - prev.y) : 0;
        if (prev && !distance) continue;
        length += distance;
        samples.push({ x, y, length });
      }
    }
    if (!length) throw Error('Empty curve');
    const xs = samples.map(p => p.x), ys = samples.map(p => p.y);
    const x = Math.min(...xs), y = Math.min(...ys);
    width = Math.max(...xs) - x;
    height = Math.max(...ys) - y;
    text.shapeType = 'box';
    delete text.pointBase;
    text.boxBounds = [x, y, x + width, y + height];
    path[1] = { 0: coordinates(...controls) };
    path[2] = { 0: 2, 6: coordinates(0, knots.length - 1) };
  } else if (layout.type === 'arc') {
    if (!Number.isFinite(layout.bend) || Math.abs(layout.bend) > 100) throw Error('Invalid arc bend');
    text.warp = { style: 'arc', value: layout.bend, perspective: 0, perspectiveOther: 0, rotate: 'horizontal' };
  } else if (!vertical && layout.type !== 'point') throw Error('Unknown text layout');

  function along(distance: number, preview = false) {
    let low = 0, high = samples.length - 1;
    while (high - low > 1) {
      const mid = (low + high) >>> 1;
      if (samples[mid].length < distance) low = mid;
      else high = mid;
    }
    // Use two adjacent segments to stabilize the rotation of rasterized
    // glyphs. Keep the finer arc-length table for the editable Txt2 data.
    if (preview) {
      low -= low % 2;
      high = Math.min(low + 2, samples.length - 1);
    }
    const a = samples[low], b = samples[high];
    const cos = (b.x - a.x) / (b.length - a.length), sin = (b.y - a.y) / (b.length - a.length);
    return { x: a.x + (distance - a.length) * cos, y: a.y + (distance - a.length) * sin, cos, sin };
  }
  return { path: { 0: path }, width, height, length, along, vertical };
}
