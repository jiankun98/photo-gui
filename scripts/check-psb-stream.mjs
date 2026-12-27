// Verify uncompressed 16-bit PSB payloads without allocating a document.
// The Photoshop re-open test is independent and may be unavailable.
import { open } from 'node:fs/promises';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { precisionChecks } from './precision-checks.mjs';

import { streamFlatPsb } from '../packages/formats/psd/dist/index.js';
const root = process.argv[2], proofs = process.argv[3] ?? root;
const input = await open(join(root, 'Panorama.psb'));
const saved = await open(join(root, 'Panorama-resaved.psb'));
async function exact(file, buf, offset) {
  const result = await file.read(buf, 0, buf.length, offset);
  assert.equal(result.bytesRead, buf.length);
  return buf;
}
async function offset(file) {
  const header = await exact(file, Buffer.alloc(34), 0);
  assert.equal(header.toString('ascii', 0, 4), '8BPS');
  assert.equal(header.readUInt16BE(4), 2);
  assert.equal(header.readUInt16BE(12), 3);
  assert.equal(header.readUInt16BE(22), 16);
  assert.equal(header.readUInt16BE(24), 3);
  assert.equal(header.readUInt32BE(26), 0);
  const start = header.readUInt32BE(30) + 34;
  const layerSize = Number((await exact(file, Buffer.alloc(8), start)).readBigUInt64BE());
  const data = start + 8 + layerSize;
  assert.equal((await exact(file, Buffer.alloc(2), data)).readUInt16BE(), 0);
  const length = header.readUInt32BE(14) * header.readUInt32BE(18) * 6;
  assert.equal(data + 2 + length, (await file.stat()).size);
  return { header: header.subarray(0, 30), start: data + 2, length };
}
try {
  const a = await offset(input), b = await offset(saved);
  assert.deepEqual(a.header, b.header);
  const batch = 1024 * 1024, x = Buffer.alloc(batch), y = Buffer.alloc(batch);
  let peak = 0, changed = 0;
  for (let i = 0; i < a.length; i += batch) {
    const n = Math.min(batch, a.length - i);
    const l = await exact(input, x.subarray(0, n), a.start + i);
    const r = await exact(saved, y.subarray(0, n), b.start + i);
    if (!l.equals(r)) for (let j = 0; j < n; j += 2) {
      const delta = Math.abs(l.readUInt16BE(j) - r.readUInt16BE(j));
      if (delta) changed++;
      peak = Math.max(peak, delta);
    }
  }
  assert.ok(peak <= 1);
  let position = 0;
  const source = { size: (await saved.stat()).size, read: (p, n) => exact(saved, Buffer.alloc(n), p) };
  for await (const bytes of streamFlatPsb(source, 'red', v => {
    for (let i = 0; i < v.length; i++) v[i] = 65535 - v[i];
  })) {
    if (position >= b.start) {
      const rel = position - b.start;
      const original = await exact(saved, x.subarray(0, bytes.length), position);
      if (rel < b.length / 3) for (let i = 0; i < bytes.length; i += 2)
        assert.equal(bytes.readUInt16BE(i) + original.readUInt16BE(i), 65535);
      else assert.ok(original.equals(bytes));
    }
    position += bytes.length;
  }
  assert.equal(position, source.size);
  const { compare } = precisionChecks(proofs, {});
  const change = compare('Panorama-source.png', 'Panorama-edited.png');
  assert.ok(change.changed);
  const reopen = existsSync(join(proofs, 'Panorama-reopen.png'))
    ? compare('Panorama-edited.png', 'Panorama-reopen.png') : null;
  if (reopen) assert.equal(reopen.changed, 0);
  const report = { streamedBytes: position, samples: a.length / 2, peak, changed, change, reopen };
  writeFileSync(join(proofs, 'metrics.json'), JSON.stringify(report, null, 2));
  console.log(report);
} finally {
  await input.close();
  await saved.close();
}
