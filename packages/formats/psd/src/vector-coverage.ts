import type { LayerVectorMask } from 'ag-psd';

type Edge = { x: number; y: number; end: number; slope: number; dir: number };

// Rasterize the Boolean result at 16x16 sample centers. Combining already
// downsampled alpha masks would leave a seam along coincident edges.
export function vectorCoverage(mask: LayerVectorMask, width: number, height: number) {
  // One 16-bit word per pixel on a subscanline. Path operations act on
  // all horizontal samples at once, including coincident curved edges.
  const scale = 16;
  const full = 0xffff;
  const groups: { op: string; winding: boolean; edges: Edge[] }[] = [];
  let budget = 200000;
  for (const path of mask.paths) {
    if (path.operation || !groups.length)
      groups.push({ op: path.operation ?? 'combine', winding: path.fillRule === 'non-zero', edges: [] });
    const { edges } = groups[groups.length - 1];
    function curve(x: number, y: number, a: number, b: number, c: number, d: number,
      u: number, v: number, depth: number) {
      if (--budget < 0) throw Error('Excessive vector mask complexity');
      // Bound the deviation of both control points from a linear cubic.
      if (depth < 14 && Math.max(Math.abs(3*a-2*x-u), Math.abs(3*b-2*y-v),
          Math.abs(3*c-x-2*u), Math.abs(3*d-y-2*v)) > 0.18 && !(x === a && y === b && c === u && d === v)) {
        const ax = (x+a)/2, ay = (y+b)/2, cx = (c+u)/2, cy = (d+v)/2;
        const bx = (ax+(a+c)/2)/2, by = (ay+(b+d)/2)/2;
        const dx = (cx+(a+c)/2)/2, dy = (cy+(b+d)/2)/2;
        const mx = (bx+dx)/2, my = (by+dy)/2;
        curve(x,y,ax,ay,bx,by,mx,my,depth+1);
        curve(mx,my,dx,dy,cx,cy,u,v,depth+1);
      } else if (y !== v) {
        const slope = (u-x)/(v-y);
        edges.push(y < v ? { x, y, end: v, slope, dir: 1 } : { x: u, y: v, end: y, slope, dir: -1 });
      }
    }
    const knots = path.knots;
    for (let i = 0; i < knots.length; i++) {
      const p = knots[i].points, q = knots[(i+1) % knots.length].points;
      if (p.length !== 6 || !p.every(Number.isFinite)) throw Error('Invalid vector mask knot');
      curve(p[2],p[3],p[4],p[5],q[0],q[1],q[2],q[3],0);
    }
  }
  const scanWork = groups.reduce((n, g) => n + g.edges.length + width, 0) * height * scale;
  if (width * height > 16000000 || scanWork > 1200000000)
    throw Error('Excessive vector mask work');
  const row = new Uint16Array(width), shape = new Uint16Array(width);
  const coverage = new Uint16Array(width * height);
  function span(start: number, end: number) {
    if (end <= start) return;
    const first = start >> 4, last = (end - 1) >> 4;
    const a = full << (start & 15), b = full >>> (15 - ((end - 1) & 15));
    if (first === last) shape[first] |= a & b;
    else {
      shape[first] |= a;
      shape.fill(full, first + 1, last);
      shape[last] |= b;
    }
  }
  for (let j = 0; j < height * scale; j++) {
    const y = (j + 0.5) / scale;
    row.fill(mask.fillStartsWithAllPixels ? full : 0);
    for (const { edges, winding, op } of groups) {
      const hits = [];
      for (const e of edges) if (y >= e.y && y < e.end)
        hits.push({ x: e.x + (y - e.y) * e.slope, dir: e.dir });
      hits.sort((a, b) => a.x - b.x);
      shape.fill(0);
      let count = 0, start = 0;
      for (const h of hits) {
        const end = Math.max(0, Math.min(width * scale, Math.ceil(h.x * scale - 0.5)));
        if (winding ? count : count % 2) span(start, end);
        count += h.dir;
        start = end;
      }
      for (let i = 0; i < row.length; i++) {
        if (op === 'subtract') row[i] &= ~shape[i];
        else if (op === 'intersect') row[i] &= shape[i];
        else if (op === 'exclude') row[i] ^= shape[i];
        else row[i] |= shape[i];
      }
    }
    const offset = Math.floor(j / scale) * width;
    for (let i = 0; i < width; i++) {
      // Population count of a single subscanline word.
      let v = row[i] - ((row[i] >>> 1) & 0x5555);
      v = (v & 0x3333) + ((v >>> 2) & 0x3333);
      v = (v + (v >>> 4)) & 0x0f0f;
      coverage[offset + i] += (v + (v >>> 8)) & 31;
    }
  }
  return (x: number, y: number) => {
    const a = coverage[y * width + x] / (scale * scale);
    return mask.invert ? 1 - a : a;
  };
}
