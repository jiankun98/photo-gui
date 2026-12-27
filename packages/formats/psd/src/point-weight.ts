// OpenType variable point text. Keep design coordinates (16.16) separate
// from normalized variation coordinates (F2DOT14) used for advance deltas.
function remap(avar: DataView, offset: number, x: number) {
  if (avar.getUint32(0) !== 0x10000 || avar.getUint16(6) < 1) throw new Error('Unsupported avar');
  const count = avar.getUint16(offset);
  let prevX = -1, prevY = -1, result = x, hasZero = false;
  if (count < 3 || offset + 2 + count * 4 > avar.byteLength) throw new Error('Invalid avar segment count');
  for (let i = 0; i < count; i++) {
    const from = avar.getInt16(offset + 2 + i * 4) / 16384;
    const to = avar.getInt16(offset + 4 + i * 4) / 16384;
    if (i === 0 ? from !== -1 || to !== -1 : from <= prevX || to < prevY) throw new Error('Invalid avar mapping');
    if (from === 0 && to === 0) hasZero = true;
    if (prevX < x && x <= from) result = prevY + (x - prevX) * (to - prevY) / (from - prevX);
    prevX = from;
    prevY = to;
  }
  if (!hasZero || prevX !== 1 || prevY !== 1) throw new Error('Invalid avar anchors');
  return { result, next: offset + 2 + count * 4 };
}

// HVAR advanceWidthMapping is an optional OpenType DeltaSetIndexMap.
// The outer index selects an ItemVariationData table, the inner selects its row.
function advanceIndices(hvar: DataView, offset: number) {
  if (!offset) return (id: number) => ({ outer: 0, inner: id });
  if (offset < 20 || offset + 4 > hvar.byteLength) throw new Error('Invalid HVAR map offset');
  const format = hvar.getUint8(offset);
  const entry = hvar.getUint8(offset + 1);
  const size = ((entry >> 4) & 3) + 1;
  const bits = (entry & 15) + 1;
  const start = offset + (format === 0 ? 4 : 6);
  if (format > 1 || (entry & 0xc0) || bits > 8 * size || start > hvar.byteLength) {
    throw new Error('Unsupported HVAR index map');
  }
  const count = format === 0 ? hvar.getUint16(offset + 2) : hvar.getUint32(offset + 2);
  if (!count || start + count * size > hvar.byteLength) throw new Error('Invalid HVAR map length');
  return (id: number) => {
    const pos = start + Math.min(id, count - 1) * size;
    let value = 0;
    for (let i = 0; i < size; i++) value = value * 256 + hvar.getUint8(pos + i);
    return { outer: value >>> bits, inner: value & ((1 << bits) - 1) };
  };
}

function horizontalDeltas(hvar: DataView | undefined, coords: number[], glyphCount: number) {
  if (!hvar || hvar.byteLength < 20 || hvar.getUint32(0) !== 0x10000) {
    throw new Error('Non-default weight requires HVAR 1.0');
  }
  const mapOffset = hvar.getUint32(8);
  const indices = advanceIndices(hvar, mapOffset);
  const store = hvar.getUint32(4);
  if (store < 20 || store + 8 > hvar.byteLength || hvar.getUint16(store) !== 1) {
    throw new Error('Invalid HVAR variation store');
  }
  const regions = store + hvar.getUint32(store + 2);
  const dataCount = hvar.getUint16(store + 6);
  const headerEnd = store + 8 + dataCount * 4;
  if (!dataCount || regions < headerEnd || regions + 4 > hvar.byteLength || hvar.getUint16(regions) !== coords.length) {
    throw new Error('Invalid HVAR variation regions');
  }
  const regionCount = hvar.getUint16(regions + 2);
  const regionEnd = regions + 4 + regionCount * 6 * coords.length;
  if (regionEnd > hvar.byteLength) throw new Error('Truncated HVAR regions');
  const readers = new Map<number, (inner: number) => number>();
  return (id: number) => {
    const { outer, inner } = indices(id);
    if (outer >= dataCount) throw new Error('Invalid HVAR outer index');
    let read = readers.get(outer);
    if (!read) {
      const data = store + hvar.getUint32(store + 8 + outer * 4);
      if (data < headerEnd || data + 6 > hvar.byteLength) throw new Error('Invalid HVAR data offset');
      const rows = hvar.getUint16(data);
      if (!mapOffset && rows !== glyphCount) throw new Error('Invalid HVAR implicit row count');
      read = deltaReader(hvar, data, rows, regions, regionCount, coords);
      readers.set(outer, read);
    }
    return read(inner);
  };
}

function deltaReader(hvar: DataView, data: number, rows: number, regions: number, regionCount: number, coords: number[]) {
  const shorts = hvar.getUint16(data + 2);
  const count = hvar.getUint16(data + 4);
  const stride = count + shorts;
  const start = data + 6 + count * 2;
  const end = start + stride * rows;
  if (count > 64 || shorts > count || end > hvar.byteLength ||
      (data < regions + 4 + regionCount * 6 * coords.length && regions < end)) throw new Error('Unsupported HVAR delta sets');
  const scalars = Array.from({ length: count }, (_, i) => {
    const index = hvar.getUint16(data + 6 + 2 * i);
    if (index >= regionCount) throw new Error('Invalid HVAR region');
    let scalar = 1;
    for (let axis = 0; axis < coords.length; axis++) {
      const p = regions + 4 + (index * coords.length + axis) * 6;
      const x = coords[axis];
      const low = hvar.getInt16(p) / 16384, peak = hvar.getInt16(p + 2) / 16384, high = hvar.getInt16(p + 4) / 16384;
      if (low < -1 || high > 1 || low > peak || peak > high || (low < 0 && high > 0 && peak !== 0))
        throw new Error('Invalid HVAR region');
      if (!peak || x === peak) continue;
      if (x <= low || x >= high) return 0;
      scalar *= x < peak ? (x - low) / (peak - low) : (high - x) / (high - peak);
    }
    return scalar;
  });
  return (id: number) => {
    if (id >= rows) throw new Error('Invalid HVAR inner index');
    let delta = 0, pos = start + stride * id;
    for (let i = 0; i < count; i++) {
      delta += scalars[i] * (i < shorts ? hvar.getInt16(pos) : hvar.getInt8(pos));
      pos += i < shorts ? 2 : 1;
    }
    return delta;
  };
}

export function pointWeight(tables: Map<string, DataView>, glyphCount: number, requested?: number,
  settings: Record<string, number> = {}) {
  const fvar = tables.get('fvar');
  if (!fvar) {
    if (Object.keys(settings).length) throw new Error('Axis settings on a static font');
    return undefined;
  }
  const start = fvar.getUint16(4), count = fvar.getUint16(8);
  if (fvar.getUint32(0) !== 0x10000 || start < 16 || !count || count > 16 ||
      fvar.getUint16(10) !== 20 || start + count * 20 > fvar.byteLength) throw new Error('Invalid fvar axes');
  const avar = tables.get('avar');
  if (avar && avar.getUint16(6) !== count) throw new Error('Unsupported avar');
  let offset = 8;
  const tags: string[] = [], design: number[] = [], coords: number[] = [];
  for (let i = 0; i < count; i++) {
    const p = start + 20 * i;
    const tag = String.fromCharCode(...[0, 1, 2, 3].map(j => fvar.getUint8(p + j)));
    if (tags.includes(tag) || !/^[ -~]{4}$/.test(tag)) throw new Error('Invalid axis tag');
    tags.push(tag);
    const min = fvar.getInt32(p + 4), base = fvar.getInt32(p + 8), max = fvar.getInt32(p + 12);
    const value = settings[tag] ?? (tag === 'wght' ? requested : undefined);
    const fixed = value === undefined ? base : Math.round(value * 65536);
    if ((value !== undefined && !Number.isFinite(value)) ||
        !(min <= base && base <= max && min < max && fixed >= min && fixed <= max))
      throw new Error('Invalid or out-of-range ' + tag + ' coordinate');
    design.push(fixed);
    let x = fixed === base ? 0 : (fixed - base) / (fixed < base ? base - min : max - base);
    if (avar) {
      const mapped = remap(avar, offset, x);
      x = mapped.result;
      offset = mapped.next;
    }
    coords.push(Math.round(x * 16384) / 16384);
  }
  if (!tags.includes('wght') || Object.keys(settings).some(tag => !tags.includes(tag)))
    throw new Error('Unsupported font variation axes');
  const index = tags.indexOf('wght');
  const varied = coords.some(x => x !== 0);
  return { fixed: design[index], design, x: coords[index], varied,
    delta: varied ? horizontalDeltas(tables.get('HVAR'), coords, glyphCount) : () => 0 };
}
