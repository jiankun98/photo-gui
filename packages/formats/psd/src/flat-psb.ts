/** Random access input, e.g. File.slice() in a browser or a Node FileHandle. */
export interface PsbSource {
  size: number;
  /** Return a fresh, writable buffer with exactly the requested number of bytes. */
  read(offset: number, length: number): Promise<Uint8Array>;
}

/**
 * Stream a flat, uncompressed RGB PSB into a new file. Never modify a layered
 * composite alone, as Photoshop would ignore it when recomputing the image.
 * The caller owns the sink and should publish its output only after completion.
 */
export async function* streamFlatPsb(source: PsbSource, channel: 'red' | 'green' | 'blue',
  edit: (values: Uint8Array | Uint16Array, firstPixel: number) => void) {
  const size = source.size, target = ['red', 'green', 'blue'].indexOf(channel);
  if (!Number.isSafeInteger(size) || size < 44 || target < 0) throw Error('Invalid PSB source or channel');
  async function read(start: number, n: number) {
    if (start + n > size) throw Error('Truncated PSB section');
    const bytes = await source.read(start, n);
    if (bytes.byteLength !== n) throw Error('Short PSB read');
    return bytes;
  }
  const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
  const head = view(await read(0, 30));
  const height = head.getUint32(14), width = head.getUint32(18), bits = head.getUint16(22);
  if (head.getUint32(0) !== 0x38425053 || head.getUint16(4) !== 2 || head.getUint16(12) !== 3 ||
      !height || !width || height > 300000 || width > 300000 || ![8, 16].includes(bits) ||
      head.getUint16(24) !== 3 || head.getUint32(26) !== 0)
    throw Error('Expected RGB8/16 PSB without extra channels');
  const resources = view(await read(30, 4)).getUint32(0);
  const section = 42 + resources;
  const length = Number(view(await read(section - 8, 8)).getBigUint64(0));
  const end = section + length;
  function unsupported(): never { throw Error('Streaming requires a flat uncompressed PSB'); }
  if (length) {
    // Photoshop keeps global metadata even on a flattened PSB. Accept only
    // known non-layer blocks after empty layer info and global layer mask.
    if (length < 12 || end > size - 2) unsupported();
    const info = view(await read(section, 12));
    if (info.getBigUint64(0) || info.getUint32(8)) unsupported();
    const allowed = new Set(['8BIMCAI ', '8BIMOCIO', '8BIMGenI', '8B64FMsk', '8B64cinf']);
    let blocks = 0;
    for (let p = section + 12; p < end;) {
      if (++blocks > 1024 || end - p < 12) unsupported();
      const tag = String.fromCharCode(...await read(p, 8));
      if (!allowed.has(tag)) unsupported();
      const wide = tag.startsWith('8B64');
      const n = view(await read(p + 8, wide ? 8 : 4));
      const payload = wide ? Number(n.getBigUint64(0)) : n.getUint32(0);
      p += (wide ? 16 : 12) + Math.ceil(payload / 4) * 4;
      if (p > end) unsupported();
    }
  }
  if (view(await read(end, 2)).getUint16(0)) unsupported();
  const start = end + 2, plane = height * width * (bits / 8);
  if (start + 3 * plane !== size) throw Error('PSB pixel length mismatch');
  const batch = 1024 * 1024;
  for (let offset = 0; offset < start; offset += batch)
    yield await read(offset, Math.min(batch, start - offset));
  for (let c = 0; c < 3; c++) for (let i = 0; i < plane; i += batch) {
    const bytes = await read(start + c * plane + i, Math.min(batch, plane - i));
    if (c === target) {
      const raw = view(bytes);
      const values = bits === 8 ? bytes : new Uint16Array(bytes.length / 2);
      if (bits === 16) for (let j = 0; j < values.length; j++) values[j] = raw.getUint16(j * 2);
      const result: unknown = edit(values, i * 8 / bits);
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(result).catch(() => undefined);
        throw Error('PSB edit must be synchronous');
      }
      if (values.byteLength !== raw.byteLength) throw Error('Detached PSB plane');
      if (bits === 16) for (let j = 0; j < values.length; j++) raw.setUint16(j * 2, values[j]);
    }
    yield bytes;
  }
}
