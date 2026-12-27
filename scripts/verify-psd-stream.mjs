// No arguments runs a small regression. A fresh output directory opts in to
// two real files over 2 GiB, compared across every channel and batch boundary.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { streamFlatPsb } from '../packages/formats/psd/dist/index.js';

function header(w, h, depth) {
  const b = Buffer.alloc(44);
  b.write('8BPS');
  b.writeUInt16BE(2, 4);
  b.writeUInt16BE(3, 12);
  b.writeUInt32BE(h, 14);
  b.writeUInt32BE(w, 18);
  b.writeUInt16BE(depth, 22);
  b.writeUInt16BE(3, 24);
  return b;
}
const invert = data => {
  const max = data instanceof Uint16Array ? 65535 : 255;
  for (let i = 0; i < data.length; i++) data[i] = max - data[i];
};
async function run(input) {
  const chunks = [];
  const source = { size: input.length, read: async (p, n) => Buffer.from(input.subarray(p, p + n)) };
  for await (const b of streamFlatPsb(source, 'green', invert)) chunks.push(b);
  return Buffer.concat(chunks);
}
for (const depth of [8, 16]) {
  const length = 2049 * 513 * depth / 8;
  const input = Buffer.concat([header(2049, 513, depth), Buffer.alloc(length * 3, 73)]);
  const expected = Buffer.from(input);
  expected.fill(182, 44 + length, 44 + 2 * length);
  assert.ok((await run(input)).equals(expected));
  await assert.rejects(run(input.subarray(0, -1)), /length/);
  const meta = Buffer.alloc(32);
  meta.write('8B64cinf', 12);
  meta.writeUInt32BE(3, 24);
  const withInfo = b => {
    const copy = Buffer.concat([b.subarray(0, 42), meta, b.subarray(42)]);
    copy.writeUInt32BE(meta.length, 38);
    return copy;
  };
  assert.ok((await run(withInfo(input))).equals(withInfo(expected)));
  meta.write('Lr16', 16);
  await assert.rejects(run(withInfo(input)), /flat/);
  meta.write('cinf', 16);
  meta[7] = 4;
  await assert.rejects(run(withInfo(input)), /flat/);
  input[43] = 1;
  await assert.rejects(run(input), /uncompressed/);
  input[43] = 0; input[41] = 1;
  await assert.rejects(run(input), /flat/);
}
console.log('Streaming RGB8 and RGB16, uneven blocks and invalid PSB rejection passed');
const out = process.argv[2];
if (out) {
  mkdirSync(out);
  const width = 32768, height = 11264, size = 44 + width * height * 6;
  const started = performance.now();
  const src = await open(join(out, 'Original.psb'), 'wx+');
  const dst = await open(join(out, 'Panorama.psb'), 'wx+');
  try {
    const template = header(width, height, 16);
    await src.writeFile(template);
    const count = 16, stride = width * 2, chunk = stride * count;
    const ramp = Buffer.alloc(chunk);
    for (let i = 0; i < chunk / 2; i++) ramp.writeUInt16BE(i % width * 2, i * 2);
    for (let y = 0; y < height; y += count) await src.writeFile(ramp);
    const fill = Buffer.alloc(chunk);
    for (let c = 1; c < 3; c++) for (let y = 0; y < height; y += count) {
      for (let k = 0; k < count; k++) {
        const v = c === 1 ? Math.round(65535 * (y + k) / (height - 1)) : 41200;
        fill.fill(Buffer.from([v >> 8, v & 255]), k * stride, (k + 1) * stride);
      }
      await src.writeFile(fill);
    }
    assert.equal((await src.stat()).size, size);
    async function read(file, p, n) {
      const b = Buffer.alloc(n);
      assert.equal((await file.read(b, 0, n, p)).bytesRead, n);
      return b;
    }
    const before = performance.now();
    const source = { size, read: (p, n) => read(src, p, n) };
    for await (const bytes of streamFlatPsb(source, 'red', invert)) await dst.writeFile(bytes);
    const editMs = performance.now() - before;
    assert.equal((await dst.stat()).size, size);
    assert.ok((await read(dst, 0, 44)).equals(template));
    for (let i = 0; i < chunk / 2; i++) ramp.writeUInt16BE(65535 - i % width * 2, i * 2);
    for (let p = 44; p < size; p += chunk) {
      const expected = p < 44 + width * height * 2 ? ramp : await read(src, p, chunk);
      assert.ok((await read(dst, p, chunk)).equals(expected), 'Bad samples at ' + p);
    }
    const result = { width, height, size, editMs, totalMs: performance.now() - started,
      peakMiB: process.resourceUsage().maxRSS / 1024 };
    writeFileSync(join(out, 'node.json'), JSON.stringify(result, null, 2));
    console.log(result);
  } finally {
    await src.close();
    await dst.close();
  }
}
