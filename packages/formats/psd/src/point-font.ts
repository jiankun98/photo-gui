import { readFontMetrics, readFontNames } from '@canvas-gui/formats-shared';

// Limited to one Unicode scalar per glyph. No GSUB/GPOS, variable-axis interpolation
// or fallback across faces. Reject missing glyphs rather than writing .notdef.
function unicodeMap(cmap: DataView) {
  const count = cmap.getUint16(2);
  let selected = -1;
  let rank = 0;
  for (let i = 0; i < count; i++) {
    const pos = 4 + i * 8;
    const platform = cmap.getUint16(pos);
    const encoding = cmap.getUint16(pos + 2);
    if (platform !== 0 && !(platform === 3 && (encoding === 1 || encoding === 10))) continue;
    const start = cmap.getUint32(pos + 4);
    const format = cmap.getUint16(start);
    if ((format === 4 || format === 12) && format > rank) {
      selected = start;
      rank = format;
    }
  }
  if (selected < 0) throw new Error('Missing Unicode cmap format 4/12');
  const length = rank === 12 ? cmap.getUint32(selected + 4) : cmap.getUint16(selected + 2);
  if (selected + length > cmap.byteLength) throw new Error('Truncated cmap');
  const table = new DataView(cmap.buffer, cmap.byteOffset + selected, length);
  if (rank === 12) {
    const groups = table.getUint32(12);
    if (16 + groups * 12 > length) throw new Error('Invalid cmap groups');
    return (cp: number) => {
      let lo = 0, hi = groups;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        const p = 16 + mid * 12;
        const start = table.getUint32(p);
        if (cp < start) hi = mid;
        else if (cp > table.getUint32(p + 4)) lo = mid + 1;
        else return table.getUint32(p + 8) + cp - start;
      }
      return 0;
    };
  }
  const size = table.getUint16(6);
  if (size % 2 || 16 + 4 * size > length) throw new Error('Invalid cmap segments');
  return (cp: number) => {
    let lo = 0, hi = size / 2;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (table.getUint16(14 + 2 * mid) < cp) lo = mid + 1;
      else hi = mid;
    }
    if (lo === size / 2) return 0;
    const pos = 16 + size + 2 * lo;
    const start = table.getUint16(pos);
    if (cp < start) return 0;
    const delta = table.getInt16(pos + size);
    const address = pos + 2 * size;
    const offset = table.getUint16(address);
    if (!offset) return (cp + delta) & 0xffff;
    const id = table.getUint16(address + offset + 2 * (cp - start));
    return id ? (id + delta) & 0xffff : 0;
  };
}

export function readPointFont(bytes: Uint8Array) {
  const name = readFontNames(bytes)?.postScriptName;
  const metrics = readFontMetrics(bytes);
  if (!name || !metrics || metrics.ascent <= 0 || metrics.descent < 0) throw new Error('Expected a named SFNT font');
  const sfnt = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tables = new Map<string, DataView>();
  const count = sfnt.getUint16(4);
  for (let i = 0; i < count; i++) {
    const pos = 12 + 16 * i;
    const tag = String.fromCharCode(...bytes.subarray(pos, pos + 4));
    const start = sfnt.getUint32(pos + 8);
    const length = sfnt.getUint32(pos + 12);
    if (start + length > bytes.length || tables.has(tag)) throw new Error('Invalid font table ' + tag);
    tables.set(tag, new DataView(bytes.buffer, bytes.byteOffset + start, length));
  }
  function table(tag: string) {
    const value = tables.get(tag);
    if (!value) throw new Error('Missing font table ' + tag);
    return value;
  }
  const units = table('head').getUint16(18);
  const glyphCount = table('maxp').getUint16(4);
  const widths = table('hmtx');
  const advances = table('hhea').getUint16(34);
  if (units < 16 || units > 16384 || !advances || advances > glyphCount ||
    widths.byteLength < advances * 4 + (glyphCount - advances) * 2) throw new Error('Invalid font metrics');
  const lookup = unicodeMap(table('cmap'));
  const cjk = lookup(0x4e00) !== 0;
  function glyph(cp: number) {
    const id = lookup(cp);
    if (!id || id >= glyphCount) throw new Error(name + ' lacks U+' + cp.toString(16).toUpperCase());
    return { id, advance: widths.getUint16(4 * Math.min(id, advances - 1)) / units };
  }
  return {
    name, glyph, ...metrics, variable: tables.has('fvar'),
    script: cjk ? 3 : 0,
    type: tables.has('CFF ') || tables.has('CFF2') ? (cjk ? 2 : 0) : 1
  };
}

export type PointFont = ReturnType<typeof readPointFont>;
