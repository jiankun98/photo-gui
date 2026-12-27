// ag-psd writes the 14-byte global LMsk with 2-byte alignment. Photoshop
// advances to the next 4-byte boundary before reading the following tag.
// Walk section boundaries only, never search for signatures in pixel data.
export function alignGlobalMask(bytes: Uint8Array, psb: boolean) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = psb ? 8 : 4;
  const size = (p: number, wide: boolean) => wide ? Number(view.getBigUint64(p)) : view.getUint32(p);
  let section = 26;
  for (let i = 0; i < 2; i++) section += 4 + view.getUint32(section);
  const length = size(section, psb), end = section + n + length;
  let p = section + n;
  if (!length) return bytes;
  p += n + size(p, psb);
  p += 4 + view.getUint32(p);
  while (p + 12 <= end) {
    const wide = view.getUint32(p) === 0x38423634;
    const len = size(p + 8, wide);
    const next = p + (wide ? 16 : 12);
    if (view.getUint32(p + 4) === 0x4c4d736b && len === 14) {
      const at = next + len;
      if (at > end) throw Error('Truncated global user mask');
      if (at + 2 <= end && view.getUint16(at) === 0) return bytes;
      const out = new Uint8Array(bytes.length + 2);
      out.set(bytes.subarray(0, at));
      out.set(bytes.subarray(at), at + 2);
      const patched = new DataView(out.buffer);
      if (psb) patched.setBigUint64(section, BigInt(length + 2));
      else patched.setUint32(section, length + 2);
      return out;
    }
    p = next + Math.ceil(len / 4) * 4;
  }
  return bytes;
}
