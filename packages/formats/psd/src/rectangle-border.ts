import type { BezierKnot, BezierPath, Layer } from 'ag-psd';
import type { UddFrame, UddShapeNode } from '@canvas-gui/document';
import { vectorCoverage } from './vector-coverage.js';

/** CSS border-box and Photoshop inside strokes share the outer contour. */
export function rectangleBorder(frame: UddFrame, node: UddShapeNode,
  stroke: NonNullable<Layer['vectorStroke']>, pixelLimit: number): Partial<Layer> | undefined {
  const { width: w, height: h } = frame;
  const cx = frame.x + w / 2, cy = frame.y + h / 2;
  const angle = (node.transform?.rotation ?? 0) * Math.PI / 180;
  const c = Math.cos(angle), s = Math.sin(angle);
  const dx = (Math.abs(c * w) + Math.abs(s * h)) / 2;
  const dy = (Math.abs(s * w) + Math.abs(c * h)) / 2;
  const left = Math.floor(cx - dx), top = Math.floor(cy - dy);
  const width = Math.ceil(cx + dx) - left, height = Math.ceil(cy + dy) - top;
  if (width <= 0 || height <= 0 || width * height > pixelLimit) return;
  const radii = Array.isArray(node.cornerRadius) ? node.cornerRadius : Array<number>(4).fill(node.cornerRadius ?? 0);
  const [tl, tr, br, bl] = radii;
  const scale = Math.min(1, w / (tl + tr), w / (bl + br), h / (tl + bl), h / (tr + br));
  function contour(inset: number, ox: number, oy: number): BezierPath {
    const knots: BezierKnot[] = [];
    function point(x: number, y: number) {
      return [cx - ox + c * x - s * y, cy - oy + s * x + c * y];
    }
    // Walk clockwise. Each rounded corner consists of two anchors and a quarter-circle cubic.
    for (let i = 0; i < 4; i++) {
      const x = (i === 0 || i === 3 ? -1 : 1) * (w / 2 - inset);
      const y = (i < 2 ? -1 : 1) * (h / 2 - inset);
      const r = Math.max(0, radii[i] * scale - inset);
      if (!r) {
        const p = point(x, y);
        knots.push({ linked: false, points: [...p, ...p, ...p] });
        continue;
      }
      const k = 1 - 0.5522847498307936;
      const rx = -Math.sign(x) * r, ry = -Math.sign(y) * r;
      const offsets = [[0, ry], [rx, 0]];
      if (i % 2) offsets.reverse();
      const [[u, v], [p, q]] = offsets;
      const first = point(x + u, y + v), last = point(x + p, y + q);
      knots.push({ linked: true, points: [...first, ...first, ...point(x + k * u, y + k * v)] },
        { linked: true, points: [...point(x + k * p, y + k * q), ...last, ...last] });
    }
    return { open: false, knots, fillRule: 'non-zero' };
  }
  if (!stroke.lineWidth || stroke.content?.type !== 'color' || !('r' in stroke.content.color)) return;
  const thickness = stroke.lineWidth.value;
  const paths = [contour(0, left, top)];
  if (2 * thickness < Math.min(w, h)) paths.push({ ...contour(thickness, left, top), operation: 'subtract' });
  const coverage = vectorCoverage({ paths }, width, height);
  const data = new Uint8ClampedArray(width * height * 4);
  const color = stroke.content.color;
  const [dash, gap] = stroke.lineDashSet?.map(length => length.value) ?? [];
  // Approximate the dash phase along the four edges for readers using pixel caches.
  // Photoshop itself draws the exact path using the native lineDashSet below.
  function dashAlpha(x: number, y: number) {
    const px = left + x + 0.5 - cx, py = top + y + 0.5 - cy;
    const u = px * c + py * s + w / 2, v = py * c - px * s + h / 2;
    const edge = Math.min(u, v, w - u, h - v);
    const distance = edge === v ? u : edge === w - u ? w + v :
      edge === h - v ? 2 * w + h - u : 2 * (w + h) - v;
    const phase = distance % (dash + gap);
    if (dash > 0) return phase < dash ? 1 : 0;
    const radius = thickness / 2;
    return Math.min(1, Math.max(0, radius + 0.5 - Math.hypot(Math.min(phase, gap - phase), edge - radius)));
  }
  for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p += 4) {
    const alpha = coverage(x, y);
    if (!alpha) continue;
    data[p] = color.r;
    data[p + 1] = color.g;
    data[p + 2] = color.b;
    data[p + 3] = 255 * alpha * (gap > 0 ? dashAlpha(x, y) : 1);
  }
  // Photoshop needs a content descriptor even when the shape's interior is disabled.
  return { left, top, right: left + width, bottom: top + height, imageData: { width, height, data },
    // PS 27 can display an opaque outline despite retaining strokeStyleOpacity in the descriptor.
    opacity: node.opacity * (stroke.opacity ?? 1),
    vectorFill: stroke.content, vectorStroke: { ...stroke, opacity: 1, fillEnabled: false, lineJoinType: 'miter' },
    vectorMask: { paths: [contour(0, 0, 0)] } };
}
