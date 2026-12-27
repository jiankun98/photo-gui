// Run in a fresh Node process. maxRSS includes sample generation, export and verification.
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { writePsdUint8Array, readPsd, getLayerImageData } from 'ag-psd';
import { editPsdChannels } from '../packages/formats/psd/dist/index.js';
const out = process.argv[2];
mkdirSync(out);
const width = 32768, height = 256, count = width * height;
const started = performance.now();
const data = new Uint16Array(count * 4);
for (let i = 0; i < count; i++) {
  data[4 * i] = (i % width) * 2;
  data[4 * i + 1] = Math.floor(i / width) * 257;
  data[4 * i + 2] = 49152;
  data[4 * i + 3] = 65535;
}
const imageData = { width, height, data };
const input = writePsdUint8Array({ width, height, bitsPerChannel: 16, imageData,
  children: [{ id: 9, name: 'Panorama', imageData }] }, { psb: true });
const editStart = performance.now();
const result = await editPsdChannels(input, { edits: [{ layerId: 9, channel: 'red', edit({ data }) {
  for (let i = 0; i < data.length; i++) data[i] = 65535 - data[i];
} }] });
const editMs = performance.now() - editStart;
assert.equal(result.bytes[5], 2);
const read = bytes => readPsd(bytes, { useRawData: true, skipCompositeImageData: true, skipThumbnail: true }).children[0];
const layer = read(result.bytes);
const pixels = getLayerImageData(layer).data;
for (let i = 0; i < count; i++) if (pixels[i * 4] !== 65535 - data[i * 4]) assert.fail('Red sample mismatch ' + i);
assert.deepEqual(layer.rawData.channels.filter(c => c.id !== 0), read(input).rawData.channels.filter(c => c.id !== 0));
writeFileSync(join(out, 'Panorama.psb'), result.bytes);
const stats = { version: process.version, platform: process.platform, arch: process.arch, width, height,
  inputBytes: input.length, outputBytes: result.bytes.length, editMs, totalMs: performance.now() - started,
  peakMiB: process.resourceUsage().maxRSS / 1024 };
writeFileSync(join(out, 'node.json'), JSON.stringify(stats, null, 2));
console.log(stats);
