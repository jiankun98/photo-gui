import type { Font } from 'harfbuzzjs';

type Point = [number, number];
type Color = { r: number; g: number; b: number };
type Edge = [number, number, number, number];

// Flatten Bézier outlines in document pixels. A non-zero winding scanline
// rasterizer keeps the preview independent of installed fonts and DOM APIs.
export function outlinePreview() {
  const shapes: { edges: Edge[]; color: Color }[] = [];
  let xMin = Infinity, yMin = Infinity, xMax = -Infinity, yMax = -Infinity, count = 0;
  function glyph(font: Font, id: number, color: Color, map: (x: number, y: number) => Point) {
    let pen: Point = [0, 0], first: Point = pen;
    const edges: Edge[] = [];
    function line(next: Point) {
      const [x, y] = next;
      if (!Number.isFinite(x + y) || ++count > 1500000) throw Error('Excessive outline complexity');
      xMin = Math.min(xMin, x); yMin = Math.min(yMin, y);
      xMax = Math.max(xMax, x); yMax = Math.max(yMax, y);
      if (y !== pen[1]) edges.push([pen[0], pen[1], x, y]);
      pen = next;
    }
    for (const { type, values: v } of font.glyphToJson(id)) {
      const p = map(v[0] ?? 0, v[1] ?? 0);
      if (type === 'M') first = pen = p;
      else if (type === 'Z') line(first);
      else if (type === 'L') line(p);
      else if (type === 'Q' || type === 'C') {
        const start = pen, q = map(v[2], v[3]), end = type === 'C' ? map(v[4], v[5]) : q;
        const steps = Math.max(4, Math.min(64, Math.ceil(Math.hypot(start[0] - end[0], start[1] - end[1]) / 3)));
        for (let j = 1; j <= steps; j++) {
          const t = j / steps, u = 1 - t;
          const at = (i: number) => type === 'Q' ? u*u*start[i] + 2*u*t*p[i] + t*t*end[i]
            : u**3*start[i] + 3*u*u*t*p[i] + 3*u*t*t*q[i] + t**3*end[i];
          line([at(0), at(1)]);
        }
      } else throw Error('Unsupported outline command ' + type);
    }
    if (edges.length) shapes.push({ edges, color });
  }
  function render() {
    if (!shapes.length) throw Error('No visible glyph outlines');
    const left = Math.floor(xMin), top = Math.floor(yMin);
    const right = Math.ceil(xMax), bottom = Math.ceil(yMax);
    const width = right - left, height = bottom - top;
    if (width * height > 16000000 || width > 30000 || height > 30000) throw Error('Text preview too large');
    const data = new Uint8ClampedArray(width * height * 4);
    const scale = 4;
    let work = 0;
    for (const { edges, color } of shapes) {
      const rows = new Map<number, [number, number][]>();
      for (const [x0, y0, x1, y1] of edges) {
        const start = Math.ceil((Math.min(y0, y1) - top) * scale - 0.5);
        const end = Math.ceil((Math.max(y0, y1) - top) * scale - 0.5);
        work += end - start;
        if (work > 16000000) throw Error('Text rasterization limit exceeded');
        for (let y = start; y < end; y++) {
          const xs = rows.get(y) ?? [];
          xs.push([x0 - left + (x1 - x0) * (top + (y + 0.5) / scale - y0) / (y1 - y0), y1 > y0 ? 1 : -1]);
          rows.set(y, xs);
        }
      }
      for (const [row, xs] of rows) {
        xs.sort((a, b) => a[0] - b[0]);
        let winding = 0, from = 0;
        for (const [to, sign] of xs) {
          if (winding) {
            for (let x = Math.max(0, Math.floor(from)); x < Math.min(width, to); x++) {
              const p = (Math.floor(row / scale) * width + x) * 4;
              const a = (Math.min(to, x + 1) - Math.max(from, x)) * 255 / scale;
              if (a <= 0) continue;
              data[p] = color.r; data[p+1] = color.g; data[p+2] = color.b; data[p+3] += a;
            }
          }
          winding += sign;
          from = to;
        }
      }
    }
    return { left, top, right, bottom, imageData: { width, height, data } };
  }
  return { glyph, render };
}
