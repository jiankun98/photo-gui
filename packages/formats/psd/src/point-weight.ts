// OpenType single-axis point text. Keep design coordinates (16.16) separate
// from normalized variation coordinates (F2DOT14) used for advance deltas.
function remap(avar: DataView, x: number) {
  if (avar.getUint32(0) !== 0x10000 || avar.getUint16(6) !== 1) throw new Error('Unsupported avar');
  const count = avar.getUint16(8);
  let prevX = -1, prevY = -1, result = x, hasZero = false;
  if (count < 3 || 10 + count * 4 > avar.byteLength) throw new Error('Invalid avar segment count');
  for (let i = 0; i < count; i++) {
    const from = avar.getInt16(10 + i * 4) / 16384;
    const to = avar.getInt16(12 + i * 4) / 16384;
    if (i === 0 ? from !== -1 || to !== -1 : from <= prevX || to < prevY) throw new Error('Invalid avar mapping');
    if (from === 0 && to === 0) hasZero = true;
    if (prevX < x && x <= from) result = prevY + (x - prevX) * (to - prevY) / (from - prevX);
    prevX = from;
    prevY = to;
  }
  if (!hasZero || prevX !== 1 || prevY !== 1) throw new Error('Invalid avar anchors');
  return result;
}

// Noto Sans SC uses implicit HVAR indices (outer 0, inner glyph ID).
// Refuse other stores rather than silently using default hmtx for a new weight.
function horizontalDeltas(hvar: DataView | undefined, x: number, glyphCount: number) {
  if (!hvar || hvar.getUint32(0) !== 0x10000 || hvar.getUint32(8) !== 0) {
    throw new Error('Non-default weight requires HVAR with implicit advance indices');
  }
  const store = hvar.getUint32(4);
  const regions = store + hvar.getUint32(store + 2);
  const data = store + hvar.getUint32(store + 8);
  const dataCount = hvar.getUint16(store + 6);
  const headerEnd = store + 8 + dataCount * 4;
  if (store < 20 || hvar.getUint16(store) !== 1 || !dataCount || regions < headerEnd || data < headerEnd ||
      hvar.getUint16(regions) !== 1 || hvar.getUint16(data) !== glyphCount) {
    throw new Error('Invalid HVAR variation store');
  }
  const regionCount = hvar.getUint16(regions + 2);
  const shorts = hvar.getUint16(data + 2);
  const count = hvar.getUint16(data + 4);
  const stride = count + shorts;
  const start = data + 6 + count * 2;
  if (count > 64 || shorts > count || start + stride * glyphCount > hvar.byteLength ||
      (data < regions + 4 + regionCount * 6 && regions < start + stride * glyphCount) ||
      regions + 4 + regionCount * 6 > hvar.byteLength) throw new Error('Unsupported HVAR delta sets');
  const scalars = Array.from({ length: count }, (_, i) => {
    const index = hvar.getUint16(data + 6 + 2 * i);
    const p = regions + 4 + index * 6;
    const low = hvar.getInt16(p) / 16384;
    const peak = hvar.getInt16(p + 2) / 16384;
    const high = hvar.getInt16(p + 4) / 16384;
    if (index >= regionCount || low < -1 || high > 1 || low > peak || peak > high ||
        (low < 0 && high > 0 && peak !== 0)) throw new Error('Invalid HVAR region');
    if (!peak || x === peak) return 1;
    if (x <= low || x >= high) return 0;
    return x < peak ? (x - low) / (peak - low) : (high - x) / (high - peak);
  });
  return (id: number) => {
    let delta = 0, pos = start + stride * id;
    for (let i = 0; i < count; i++) {
      delta += scalars[i] * (i < shorts ? hvar.getInt16(pos) : hvar.getInt8(pos));
      pos += i < shorts ? 2 : 1;
    }
    return delta;
  };
}

export function pointWeight(tables: Map<string, DataView>, glyphCount: number, requested?: number) {
  const fvar = tables.get('fvar');
  if (!fvar) return undefined;
  const axis = fvar.getUint16(4);
  if (fvar.getUint32(0) !== 0x10000 || axis < 16 || fvar.getUint16(8) !== 1 ||
      fvar.getUint16(10) !== 20 || axis + 20 > fvar.byteLength || fvar.getUint32(axis) !== 0x77676874) {
    throw new Error('Expected a single wght axis');
  }
  const min = fvar.getInt32(axis + 4), base = fvar.getInt32(axis + 8), max = fvar.getInt32(axis + 12);
  const fixed = requested === undefined ? base : Math.round(requested * 65536);
  if ((requested !== undefined && !Number.isFinite(requested)) ||
      !(min > 0 && min <= base && base <= max && min < max && fixed >= min && fixed <= max)) {
    throw new Error('Invalid or out-of-range wght coordinate');
  }
  if (fixed === base) return { fixed, x: 0, delta: () => 0 };
  const normalized = (fixed - base) / (fixed < base ? base - min : max - base);
  const avar = tables.get('avar');
  const x = Math.round((avar ? remap(avar, normalized) : normalized) * 16384) / 16384;
  return { fixed, x, delta: horizontalDeltas(tables.get('HVAR'), x, glyphCount) };
}
