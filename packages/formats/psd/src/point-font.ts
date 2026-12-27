import { readFontMetrics, readFontNames } from '@canvas-gui/formats-shared';
import { pointWeight } from './point-weight.js';
import { outlineY } from './point-outline.js';
import { localizedDigit } from './point-digits.js';

// Limited to one Unicode scalar per glyph. No general shaping or font fallback.
// Reject missing glyphs rather than writing .notdef.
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
    const lookup = (cp: number) => {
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
    let hasCjk = false;
    for (let g = 0; g < groups; g += 1) {
      const p = 16 + g * 12;
      const start = table.getUint32(p), end = table.getUint32(p + 4);
      if (end < 0x4e00 || start > 0x9fff || table.getUint32(p + 8) === 0) continue;
      hasCjk = true;
      break;
    }
    return { lookup, hasCjk };
  }
  const size = table.getUint16(6);
  if (size % 2 || 16 + 4 * size > length) throw new Error('Invalid cmap segments');
  const lookup = (cp: number) => {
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
  let hasCjk = false;
  const segN = size / 2;
  for (let i = 0; i < segN && !hasCjk; i += 1) {
    const segEnd = table.getUint16(14 + 2 * i);
    if (segEnd < 0x4e00 || segEnd === 0xffff) continue;
    const segStart = table.getUint16(16 + size + 2 * i);
    if (segStart > 0x9fff) continue;
    const lo = Math.max(segStart, 0x4e00), hi = Math.min(segEnd, 0x9fff);
    for (let cp = lo; cp <= hi && cp - lo < 256; cp += 1) {
      if (lookup(cp)) { hasCjk = true; break; }
    }
  }
  return { lookup, hasCjk };
}

export function readPointFont(bytes: Uint8Array) {
  const names = readFontNames(bytes);
  const name = names?.postScriptName;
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
  const { lookup, hasCjk: cjk } = unicodeMap(table('cmap'));
  const head = table('head');
  const os = tables.get('OS/2');
  const em = (value: number) => Math.round(value / units * 65536) / 65536;
  const typoTop = os && os.byteLength >= 72 ? em(os.getInt16(68)) : 0;
  const typoBottom = os && os.byteLength >= 72 ? -em(os.getInt16(70)) : 0;
  const extent = head.byteLength >= 40 ? -em(head.getInt16(38)) : 0;
  function outline(cp: number) {
    const loca = tables.get('loca'), glyf = tables.get('glyf');
    const id = lookup(cp);
    if (!id || id >= glyphCount || !loca || !glyf || head.byteLength < 52) return;
    const offset = (i: number) => head.getInt16(50) ? loca.getUint32(4 * i) : 2 * loca.getUint16(2 * i);
    const start = offset(id), end = offset(id + 1);
    if (end > glyf.byteLength || end < start) throw new Error('Invalid glyph offsets');
    if (end < start + 10) return;
    return { id, data: new DataView(glyf.buffer, glyf.byteOffset + start, end - start) };
  }
  const h = cjk ? outline(104) : undefined, p = cjk ? outline(112) : undefined;
  const gvar = tables.get('gvar'), gsub = tables.get('GSUB');
  const digits = new Map<number, number>();
  // Photoshop 2026 centers Latin lines around cap height: outer top equals inner
  // top at (units + capHeight)/2, inner bottom at (units - capHeight)/2, and outer
  // bottom at -head.yMin. Verified against PS-authored Txt2 for 14 Latin faces.
  const capHeight = os && os.byteLength >= 90 ? os.getInt16(88) : 0;
  const latinCap = !cjk && capHeight > 0 && capHeight < units;
  const ascent = latinCap ? (units + capHeight) / (2 * units) : (cjk && typoTop) || metrics.ascent;
  const instance = (requested?: number, settings?: Record<string, number>) => {
    const weight = pointWeight(tables, glyphCount, requested, settings);
    if ((h || p) && gvar && weight?.varied && weight.design.length > 1) {
      throw new Error('Unsupported multi-axis CJK outlines');
    }
    // Photoshop 2026 uses the instance's h/p extrema for the CJK inner line box.
    // In the CJK variable samples the outer bottom shifts with the p descender.
    const x = weight?.x;
    const top = h && (x && gvar ? outlineY(h.data, gvar, glyphCount, h.id, x).max : h.data.getInt16(8));
    const bottom = p && (x && gvar ? outlineY(p.data, gvar, glyphCount, p.id, x).min : p.data.getInt16(4));
    const innerAscent = latinCap ? ascent : top ? em(top) : typoTop || metrics.ascent;
    const innerDescent = latinCap ? (units - capHeight) / (2 * units) : bottom ? em(-bottom) : typoBottom || metrics.descent;
    const shift = p && bottom !== undefined ? p.data.getInt16(4) - bottom : 0;
    const descent = extent > 0 ? em(-head.getInt16(38) + shift) : metrics.descent;
    if (!(ascent > 0 && descent >= 0 && innerAscent > 0 && innerDescent >= 0)) throw new Error('Invalid line metrics');
    function glyph(cp: number, useLatinDigits = true) {
      let id = lookup(cp);
      if (id && id < glyphCount && cjk && weight && gsub && useLatinDigits && cp >= 48 && cp <= 57) {
        if (!digits.has(cp)) digits.set(cp, localizedDigit(gsub, id));
        id = digits.get(cp)!;
      }
      if (!id || id >= glyphCount) throw new Error(name + ' lacks U+' + cp.toString(16).toUpperCase());
      const width = widths.getUint16(4 * Math.min(id, advances - 1)) + (weight?.delta(id) ?? 0);
      if (width < 0 || width > 65535) throw new Error('Invalid glyph advance');
      return { id, advance: em(Math.round(width)) };
    }
    return { glyph, weight: weight?.fixed, design: weight?.design, ascent, descent, innerAscent, innerDescent };
  };
  return { name, version: names.version, instance, script: cjk ? 3 : 0,
    type: tables.has('CFF ') || tables.has('CFF2') ? (cjk ? 2 : 0) : 1 };
}

export type PointFont = ReturnType<ReturnType<typeof readPointFont>['instance']>;
