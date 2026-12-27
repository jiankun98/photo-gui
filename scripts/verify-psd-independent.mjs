// Offline, cross-platform. The test font and a synthetic matrix/TRC profile
// exercise both WASM engines without Photoshop, native templates or system ICCs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeCanvas, readPsd, writePsdUint8Array } from 'ag-psd';
import { convertPsdIcc, inspectPsdTextLayout } from '../packages/formats/psd/dist/index.js';
import { generate } from './independent-layout.mjs';

initializeCanvas(() => { throw Error('No canvas'); },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));
const font = readFileSync(new URL('../tests/fixtures/RenderTest.ttf', import.meta.url));
const layer = { kind: 'text', name: 'Paragraph', x: 8, y: 8, size: 22, font: 'RenderTest',
  text: 'PSD PSD PSD', color: '172A40', layout: { type: 'paragraph', width: 62, height: 130 } };
const exportText = (changes = {}) => generate('test', { width: 240, height: 155, background: 'white',
  layers: [{ ...layer, ...changes }] }, () => font);
const doc = readPsd(await exportText(), { useImageData: true });
const lines = inspectPsdTextLayout(doc).layers[0].glyphLines;
assert.deepEqual(lines.map(line => line.length), [4, 4, 4]);
assert.ok(lines.flat().every(id => id > 0));
assert.equal(doc.children[1].text.shapeType, 'box');
assert.ok(doc.children[1].imageData.data.some((v, i) => i % 4 === 3 && v > 0 && v < 255));
await assert.rejects(exportText({ text: 'A' }), /Missing glyph/);
await assert.rejects(exportText({ layout: { ...layer.layout, height: 20 } }), /exceeds box/);
await assert.rejects(exportText({ layout: { type: 'curve', knots: [] } }), /Invalid curve/);

function profile(gamma) {
  const tags = { wtpt: [0.9642, 1, 0.8249], rXYZ: [0.436, 0.2225, 0.0139],
    gXYZ: [0.3851, 0.7169, 0.0971], bXYZ: [0.1431, 0.0606, 0.7139],
    rTRC: gamma, gTRC: gamma, bTRC: gamma };
  const entries = Object.entries(tags), base = 132 + 12 * entries.length;
  const data = Buffer.alloc(base + 20 * entries.length);
  data.writeUInt32BE(data.length);
  data.writeUInt32BE(0x02100000, 8);
  data.write('mntrRGB XYZ ', 12);
  data.write('acsp', 36);
  const xyz = (values, pos) => values.forEach((v, i) => data.writeInt32BE(Math.round(v * 65536), pos + 4 * i));
  xyz(tags.wtpt, 68);
  data.writeUInt32BE(entries.length, 128);
  entries.forEach(([name, value], i) => {
    const p = 132 + i * 12, q = base + i * 20;
    data.write(name, p);
    data.writeUInt32BE(q, p + 4);
    data.writeUInt32BE(Array.isArray(value) ? 20 : 14, p + 8);
    if (Array.isArray(value)) {
      data.write('XYZ ', q);
      xyz(value, q + 8);
    } else {
      data.write('curv', q);
      data.writeUInt32BE(1, q + 8);
      data.writeUInt16BE(value * 256, q + 12);
    }
  });
  return data;
}
const destination = profile(1), source = profile(2);
const imageData = { width: 4, height: 4, data: new Uint8ClampedArray(64).fill(128) };
for (let i = 3; i < 64; i += 4) imageData.data[i] = 255;
const fixture = iccProfile => writePsdUint8Array({ width: 4, height: 4, imageData,
  children: [{ name: 'base', imageData }], imageResources: { iccProfile } });
const input = fixture(source);
const read = bytes => readPsd(bytes, { useImageData: true });
const result = read((await convertPsdIcc(input, { destination, blackPoint: false })).bytes);
assert.equal(result.imageData.data[0], 64);
assert.deepEqual(result.imageData.data, result.children[0].imageData.data);
assert.ok(destination.equals(result.imageResources.iccProfile));
const proof = read((await convertPsdIcc(input, { destination, flatten: true, dither: true })).bytes);
assert.equal(proof.children[0].name, 'Proof');
assert.deepEqual([...new Set(proof.imageData.data)].sort((a,b) => a-b), [64, 65, 255]);
await assert.rejects(convertPsdIcc(fixture(), { destination }), /embedded source/);
await assert.rejects(convertPsdIcc(input, { destination: source.subarray(0, 100) }), /invalid ICC/);
// With gamma 2 -> 1, blending then converting is different from converting
// the foreground and background separately. Check the actual stored layers.
const blend = (blendMode, backdrop = true) => writePsdUint8Array({
  width: 4, height: 4, imageData, imageResources: { iccProfile: source },
  children: [...(backdrop ? [{ name: 'Paper', imageData }] : []),
    { name: 'Ink', blendMode, opacity: 192 / 255, imageData: {
      ...imageData, data: imageData.data.map((_, i) => i % 4 === 3 ? 170 : 224) } }]
});
const mix = (mode, bg, fg) => mode === 'normal' ? fg :
  mode === 'screen' ? bg + fg * (1 - bg / 255) : bg * fg / 255;
const opts = { destination, compensateBlends: true, blackPoint: false };
for (const mode of ['normal', 'multiply', 'screen']) {
  const [paper, ink] = read((await convertPsdIcc(blend(mode), opts)).bytes).children;
  assert.equal(ink.blendMode, mode);
  assert.equal(ink.imageData.data[3], 170);
  assert.equal(ink.opacity, 192 / 255);
  const a = ink.opacity * 170 / 255, bg = paper.imageData.data[0];
  const expected = Math.round(128 * (1 - a) + a * mix(mode, 128, 224)) ** 2 / 255;
  const rendered = bg * (1 - a) + a * mix(mode, bg, ink.imageData.data[0]);
  assert.ok(Math.abs(rendered - expected) < 1.5, mode);
}
await assert.rejects(convertPsdIcc(blend('overlay'), opts), /Unsupported blend/);
await assert.rejects(convertPsdIcc(blend('screen', false), opts), /opaque backdrop/);
await assert.rejects(convertPsdIcc(input, { ...opts, flatten: true }), /layered RGB8/);
const wrong = Buffer.from(source);
wrong.write('CMYK', 16);
await assert.rejects(convertPsdIcc(fixture(wrong), { destination }), /mode mismatch/);
await assert.rejects(convertPsdIcc(input, { destination, intent: 'wrong' }), /Unsupported ICC intent/);
console.log('Independent type, wrapped glyphs, ICC channels, ordered dither and rejection cases passed');
