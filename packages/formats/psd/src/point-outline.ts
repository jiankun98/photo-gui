// Vertical extrema of a simple TrueType glyph at a normalized wght coordinate.
// Limited to full-point gvar tuples. Sparse points require IUP interpolation.
export function outlineY(glyph: DataView, gvar: DataView, glyphCount: number, id: number, x: number) {
  const contours = glyph.getInt16(0);
  if (contours <= 0 || contours > 1024) throw new Error('Expected simple h/p outlines');
  const count = glyph.getUint16(8 + 2 * contours) + 1;
  if (count > 4096) throw new Error('Excessive h/p point count');
  const instructions = 10 + 2 * contours;
  let pos = instructions + 2 + glyph.getUint16(instructions);
  const flags: number[] = [];
  let xBytes = 0;
  while (flags.length < count) {
    const flag = glyph.getUint8(pos++);
    const repeats = flag & 8 ? 1 + glyph.getUint8(pos++) : 1;
    if (flags.length + repeats > count) throw new Error('Invalid glyf flag run');
    xBytes += repeats * (flag & 2 ? 1 : flag & 16 ? 0 : 2);
    for (let i = 0; i < repeats; i++) flags.push(flag);
  }
  pos += xBytes;
  let y = 0;
  const points = flags.map(flag => {
    if (flag & 4) y += (flag & 32 ? 1 : -1) * glyph.getUint8(pos++);
    else if (!(flag & 32)) { y += glyph.getInt16(pos); pos += 2; }
    return y;
  });
  if (gvar.getUint32(0) !== 0x10000 || gvar.getUint16(4) !== 1 || gvar.getUint16(12) !== glyphCount) {
    throw new Error('Invalid single-axis gvar');
  }
  const base = gvar.getUint32(16);
  const long = gvar.getUint16(14) & 1;
  const offset = (i: number) => base + (long ? gvar.getUint32(20 + 4 * i) : 2 * gvar.getUint16(20 + 2 * i));
  const start = offset(id), end = offset(id + 1);
  if (base < 20 + (glyphCount + 1) * (long ? 4 : 2) || end < start || end > gvar.byteLength) {
    throw new Error('Invalid gvar glyph offsets');
  }
  if (start !== end) {
    const header = gvar.getUint16(start);
    const tuples = header & 0xfff;
    let h = start + 4;
    const data = start + gvar.getUint16(start + 2);
    pos = data;
    if (tuples > 64 || data > end || ((header & 0x8000) && gvar.getUint8(pos++) !== 0)) {
      throw new Error('Unsupported gvar tuple count or shared points');
    }
    for (let t = 0; t < tuples; t++) {
      const stop = pos + gvar.getUint16(h);
      const index = gvar.getUint16(h + 2);
      h += 4;
      const shared = index & 0xfff;
      const embedded = index & 0x8000;
      if (stop > end || (index & 0x4000) || (!embedded && shared >= gvar.getUint16(6))) {
        throw new Error('Unsupported gvar tuple');
      }
      const peak = gvar.getInt16(embedded ? h : gvar.getUint32(8) + shared * 2) / 16384;
      if (embedded) h += 2;
      if (h > data || Math.abs(peak) > 1 || ((index & 0x2000) && gvar.getUint8(pos++) !== 0)) {
        throw new Error('Unsupported gvar peak or private points');
      }
      const scalar = peak === 0 ? 1 : x * peak <= 0 ? 0 : Math.min(1, x / peak);
      // Packed X then Y deltas include four phantom points in each dimension.
      for (let axis = 0; axis < 2; axis++) {
        for (let i = 0; i < count + 4;) {
          const run = gvar.getUint8(pos++);
          const limit = i + (run & 63) + 1;
          const size = run & 128 ? 0 : run & 64 ? 2 : 1;
          if (limit > count + 4 || pos + size * (limit - i) > stop || (run & 192) === 192) {
            throw new Error('Invalid gvar delta run');
          }
          for (; i < limit; i++, pos += size) {
            if (axis && i < count && size) points[i] += scalar * (size === 2 ? gvar.getInt16(pos) : gvar.getInt8(pos));
          }
        }
      }
      if (pos !== stop) throw new Error('Invalid gvar tuple size');
    }
  }
  return { min: Math.round(Math.min(...points)), max: Math.round(Math.max(...points)) };
}
