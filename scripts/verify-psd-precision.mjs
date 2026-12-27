// Offline checks. Pass a fresh directory to retain the controls for Photoshop.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPsd, writePsdUint8Array } from 'ag-psd';
import { importPsd, exportPsd } from '../packages/formats/psd/dist/index.js';
import { photoshopLayout, requireEmbeddedProfile } from '../packages/agent/dist/sdk/photoshop.js';

const out = process.argv[2];
if (out) mkdirSync(out);
const save = (name, bytes) => {
  if (out) writeFileSync(join(out, name + '.psd'), bytes, { flag: 'wx' });
};
const read = bytes => readPsd(bytes, { useImageData: true, skipThumbnail: true });
const atlas = photoshopLayout.parse(JSON.parse(readFileSync(new URL('./fixtures/atlas.layout.json', import.meta.url))));
const path = photoshopLayout.parse(JSON.parse(readFileSync(new URL('./fixtures/path.layout.json', import.meta.url))));
assert.equal(atlas.layers.filter(l => l.kind === 'text').length, 11);
assert.equal(path.layers[0].layout.knots.length, 3);
const mixed = atlas.layers.find(l => l.styles);
for (const change of [
  { styles: [{ end: 0 }] }, { styles: [{ end: 1 }] }, { text: '😀', styles: [{ end: 1 }, { end: 2 }] },
  { layout: { type: 'curve', knots: [] } }, { layout: { type: 'paragraph', width: -1, height: 1 } },
  { layout: { type: 'arc', bend: 101 } }, { color: 'red' }, { script: 'invalid' }
]) assert.equal(photoshopLayout.safeParse({ ...atlas, layers: [{ ...mixed, ...change }] }).success, false);
await assert.rejects(requireEmbeddedProfile(new URL('./fixtures/path.layout.json', import.meta.url)), /Invalid PSD/);

const width = out ? 1024 : 65, height = out ? 384 : 16;
for (const bits of [16, 32]) {
  const max = bits === 16 ? 65535 : 1;
  const ArrayType = bits === 16 ? Uint16Array : Float32Array;
  const source = new ArrayType(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const x = (i % width + 0.33) / width, y = Math.floor(i / width) / height;
    source.set([x * max, (0.2 + 0.7 * y) * max, (1 - x) * max, max], i * 4);
  }
  // Independent expected array. Include linear HDR highlights above reference white.
  const expected = ArrayType.from(source, (v, i) => i % 4 === 0 ? (bits === 16 ? 65535 - v : 1.25 - v)
    : i % 4 === 2 ? v / 2 : v);
  const encode = data => writePsdUint8Array({
    width, height, bitsPerChannel: bits, colorMode: 3, imageData: { width, height, data },
    children: [{ id: 7, name: 'Ramp', imageData: { width, height, data } }]
  }, { generateThumbnail: false });
  const input = encode(source);
  const { document, assets } = (await importPsd(input, { fileName: 'Ramp.psd' })).data;
  const transform = image => {
    const { data } = image;
    assert.ok(data instanceof ArrayType);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = max - data[i] + (bits === 32 ? 0.25 : 0);
      data[i + 2] *= 0.5;
    }
  };
  const edits = new Map([[7, transform]]);
  const result = await exportPsd(document, { assets, highDepthEdits: edits });
  assert.ok(result.ok, JSON.stringify(result.errors));
  assert.ok(!result.data.preservedOriginal);
  const actual = read(result.data.bytes);
  assert.equal(actual.bitsPerChannel, bits);
  assert.equal(actual.children[0].id, 7);
  for (const image of [actual.children[0].imageData, actual.imageData]) {
    assert.ok(image.data instanceof ArrayType);
    const mismatch = image.data.findIndex((v, i) => v !== expected[i]);
    assert.equal(mismatch, -1, 'Channel mismatch ' + bits + ' at ' + mismatch + ': ' + image.data[mismatch] + ' vs ' + expected[mismatch]);
    assert.equal(image.data.length, expected.length);
    assert.equal(new Set(image.data.filter((_, i) => i % 4 === 0)).size, width);
  }
  save('Ramp' + bits + '-source', input);
  save('Ramp' + bits + '-expected', encode(expected));
  save('Ramp' + bits + '-edited', result.data.bytes);
  if (out) await assert.rejects(requireEmbeddedProfile(join(out, 'Ramp' + bits + '-source.psd')), /embedded source/);
  for (const options of [
    { highDepthEdits: new Map([[99, transform]]) }, { highDepthEdits: edits, preserveColorMode: false },
    { highDepthEdits: edits, compositePng: new Uint8Array(5) },
    ...(bits === 32 ? [{ highDepthEdits: new Map([[7, ({ data }) => { data[0] = NaN; }]]) }] : [])
  ]) {
    const failed = await exportPsd(document, { assets, ...options });
    assert.ok(!failed.ok && failed.errors[0].code === 'PSD_HIGH_DEPTH_EDIT');
  }
  // Changing opacity must not replace the colors with the RGBA8 projection.
  const bg = new ArrayType(source.length);
  for (let i = 3; i < bg.length; i += 4) bg[i] = max;
  const multi = writePsdUint8Array({
    width, height, bitsPerChannel: bits, colorMode: 3, children: [
      { id: 5, name: 'Base', imageData: { width, height, data: bg } },
      { id: 7, name: 'Ramp', imageData: { width, height, data: source } }
    ]
  });
  const layered = (await importPsd(multi, { fileName: 'Layers.psd' })).data;
  const ramp = layered.document.pages[0].children[0].children.find(n => n.name === 'Ramp');
  ramp.opacity = 128 / 255;
  const mixedResult = await exportPsd(layered.document, { assets: layered.assets, highDepthEdits: edits });
  assert.ok(mixedResult.ok, JSON.stringify(mixedResult.errors));
  const composite = read(mixedResult.data.bytes);
  assert.ok(composite.children[1].imageData.data.every((v, i) => v === expected[i]));
  for (let i = 0; i < expected.length; i += 4) {
    const v = expected[i] * ramp.opacity;
    assert.equal(composite.imageData.data[i], bits === 16 ? Math.round(v) : Math.fround(v));
  }
  const unchanged = await exportPsd(document, { assets });
  assert.deepEqual(unchanged.data.bytes, input);
  console.log(bits + '-bit native edit and composite verified, ' + width + ' distinct red levels');
}
