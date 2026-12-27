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
  const layers = view(await read(34 + resources, 10));
  if (layers.getBigUint64(0) !== 0n || layers.getUint16(8) !== 0)
    throw Error('Streaming requires a flat uncompressed PSB');
  const start = 44 + resources, plane = height * width * (bits / 8);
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
