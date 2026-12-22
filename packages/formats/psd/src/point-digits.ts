// Photoshop's default Latin language system selects localized figures in
// Noto Sans SC. Only apply locl single substitutions to ASCII digits.
export function localizedDigit(gsub: DataView, glyph: number) {
  const u16 = (p: number) => gsub.getUint16(p);
  const child = (base: number, p: number) => {
    const offset = u16(p);
    if (!offset) throw new Error('Missing GSUB offset');
    return base + offset;
  };
  const entry = (base: number, index: number, size: number) => {
    if (index >= u16(base)) throw new Error('Invalid GSUB index');
    return base + 2 + size * index;
  };
  function substitute(sub: number) {
    const coverage = child(sub, sub + 2);
    const format = u16(coverage);
    if (format !== 1 && format !== 2) throw new Error('Invalid GSUB coverage');
    let lo = 0, hi = u16(coverage + 2);
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const pos = coverage + 4 + mid * (format === 1 ? 2 : 6);
      const first = u16(pos);
      const last = format === 1 ? first : u16(pos + 2);
      if (glyph < first) hi = mid;
      else if (glyph > last) lo = mid + 1;
      else {
        if (u16(sub) === 1) return (glyph + gsub.getInt16(sub + 4)) & 0xffff;
        if (u16(sub) !== 2) throw new Error('Unsupported GSUB substitution');
        const i = format === 1 ? mid : u16(pos + 4) + glyph - first;
        return u16(entry(sub + 4, i, 2));
      }
    }
  }
  if (u16(0) !== 1) throw new Error('Unsupported GSUB version');
  const scripts = child(0, 4), features = child(0, 6), lookups = child(0, 8);
  for (let i = 0; i < u16(scripts); i++) {
    const rec = entry(scripts, i, 6);
    if (gsub.getUint32(rec) !== 0x6c61746e) continue; // latn
    const script = child(scripts, rec + 4);
    if (!u16(script)) break;
    const lang = script + u16(script);
    for (let j = 0; j < u16(lang + 4); j++) {
      const feature = entry(features, u16(lang + 6 + j * 2), 6);
      if (gsub.getUint32(feature) !== 0x6c6f636c) continue; // locl
      const list = child(features, feature + 4);
      if (u16(list + 2) > 64) throw new Error('Excessive locl lookups');
      for (let k = 0; k < u16(list + 2); k++) {
        const lookup = child(lookups, entry(lookups, u16(list + 4 + k * 2), 2));
        if (u16(lookup) !== 1 || u16(lookup + 2) || u16(lookup + 4) > 64) throw new Error('Unsupported locl lookup');
        for (let m = 0; m < u16(lookup + 4); m++) {
          const id = substitute(child(lookup, lookup + 6 + m * 2));
          if (id !== undefined) { glyph = id; break; }
        }
      }
      break;
    }
    break;
  }
  return glyph;
}
