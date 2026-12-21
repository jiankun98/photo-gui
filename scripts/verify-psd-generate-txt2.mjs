// Run after building. No Photoshop, native PSD, template, system fonts or browser required.
import assert from 'node:assert/strict';
import { readPsd } from 'ag-psd';
import { parseEngineData } from 'ag-psd/dist/engineData.js';
import { importSceneToUdd } from '../packages/formats/convert/dist/scene-to-udd.js';
import { exportPsd, inspectPsdTextLayout } from '../packages/formats/psd/dist/index.js';

function u16(...values) {
  const out = Buffer.alloc(values.length * 2);
  values.forEach((value, i) => out.writeUInt16BE(value & 65535, i * 2));
  return out;
}
function u32(...values) {
  const out = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => out.writeUInt32BE(value, i * 4));
  return out;
}

// SFNT test tables with deliberately different glyph IDs in two faces. Format 4
// uses both idDelta and idRangeOffset, with the last hmtx advance shared.
function font(name, format, extra = {}) {
  const names = Buffer.from(name, 'utf16le').swap16();
  const version = Buffer.from('Version 1.23', 'utf16le').swap16();
  const codes = [32, 40, 41, 65, 92, 0x4e2d];
  const n = codes.length + 1;
  const map = format === 4 ? Buffer.concat([
    u16(4, 16 + n * 8 + 2, 0, 2 * n, 8, 2, 2 * n - 8),
    u16(...codes, 65535, 0, ...codes, 65535),
    u16(...codes.map((cp, i) => i === 5 ? 1 : i + 1 - cp), 1),
    u16(0, 0, 0, 0, 0, 4, 0, 5)
  ]) : u32(12 << 16, 16 + 12 * codes.length, 0, codes.length,
    ...codes.flatMap((cp, i) => [cp, cp, i + 2]));
  const tables = Object.entries({
    head: Buffer.concat([Buffer.alloc(18), u16(1000)]),
    hhea: Buffer.concat([u32(65536), u16(800, -200, 0), Buffer.alloc(24), u16(5)]),
    hmtx: u16(500, 0, 250, 0, 300, 0, 300, 0, 600, 0, 0, 0, 0),
    maxp: Buffer.concat([u32(65536), u16(8)]),
    name: Buffer.concat([u16(0, 3, 42, 3, 1, 1033, 1, names.length, 0, 3, 1, 1033, 6, names.length, 0,
      3, 1, 1033, 5, version.length, names.length), names, version]),
    cmap: Buffer.concat([u16(0, 1, 3, format === 4 ? 1 : 10), u32(12), map]),
    ...extra
  });
  let offset = 12 + tables.length * 16;
  const records = tables.map(([tag, data]) => {
    const record = Buffer.concat([Buffer.from(tag), u32(0, offset, data.length)]);
    offset += data.length;
    return record;
  });
  return Buffer.concat([u32(65536), u16(tables.length, 0, 0, 0), ...records, ...tables.map(([, data]) => data)]);
}

const layer = (id, fontAsset, text, rotation = 0) => ({
  id, name: 'duplicate', type: 'text', text, rotation, fontAsset,
  frame: { x: 20, y: 30, width: 90, height: 60 },
  style: { fontSize: 20, lineHeight: '24px', letterSpacing: '1px', color: '#ff8000', textAlign: 'center' }
});
const input = {
  files: new Map([['a.ttf', font('TestFour', 4)], ['b.ttf', font('TestTwelve', 12)]]),
  scene: {
    canvas: { width: 160, height: 120 },
    assets: { fonts: ['a', 'b'].map(id => ({ id, family: id, path: id + '.ttf', mime: 'font/ttf' })) },
    root: { type: 'group', id: 'root', children: [
      layer('a1', 'a', 'A中'),
      { type: 'group', id: 'nested', frame: { x: 0, y: 0, width: 160, height: 120 },
        children: [layer('a2', 'b', 'A中', 90), layer('a3', 'a', '(\\)\r\n中')] }
    ] }
  }
};
const imported = await importSceneToUdd(input, { fileName: 'fresh.cgpkg', sha256: '0'.repeat(64), byteLength: 1 });
assert.ok(imported.ok, JSON.stringify(imported.errors));
const { document, assets } = imported.data;
const read = bytes => readPsd(bytes, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true });
async function write(doc, opts = {}) {
  const result = await exportPsd(doc, { assets, generateTextLayout: true, ...opts });
  assert.ok(result.ok, JSON.stringify(result.errors));
  return result.data;
}

const output = await write(document);
assert.equal(output.degraded.find(d => d.feature === 'text.generated-layout')?.message, undefined);
const psd = read(output.bytes);
const report = inspectPsdTextLayout(psd);
assert.equal(report.version, 13);
assert.deepEqual(report.fonts, ['AdobeInvisFont', 'TestFour', 'TestTwelve']);
assert.deepEqual(report.layers.map(l => l.index), [0, 1, 2]);
assert.deepEqual(report.layers.map(l => l.glyphLines), [[[4, 6, 1]], [[5, 7, 2]], [[2, 5, 3, 1], [6, 1]]]);
assert.equal(report.layers[1].transform[1], 1);
assert.equal(report.layers[2].text, '(\\)\n中');
assert.deepEqual(report.layers[2].paragraphs, [4, 2]);
assert.equal(report.layers[0].styles[0].tracking, 50);
const binary = Buffer.from(psd.engineData, 'base64');
const raw = parseEngineData(binary, { totalMemoryLimit: 1e7, log: assert.fail });
const lines = index => raw[1][1][index][1][2][0][6][0][6][0][6][0][6];
const glyph = lines(0)[0][6][0][6][0];
assert.deepEqual(raw[1][4], { 0: 7, 1: 9, 2: 0, 3: 'Photoshop' });
assert.deepEqual(raw[1][1][0][1][4], raw[1][4]);
assert.equal(raw[0][1][0][1][0][0][5], 'Version 1.23');
assert.deepEqual(raw[1][5][0][4], [1, 2].map(i => ({ 0: i, 1: 'Version 1.23' })));
assert.match(binary.toString('latin1'), /\/3 \(01110\)/);
assert.equal(glyph[5], undefined);
assert.deepEqual(glyph[21][0], [4, 6, 1]);
assert.deepEqual(glyph[21][1], [0, 13.00012, 26.00024, 32.00024]);
assert.deepEqual(glyph[21][2], [16]);
assert.deepEqual(glyph[22][0], [4]);
assert.deepEqual(lines(2)[0][6][0][6][0][22][0], [115]);
assert.equal(lines(2)[1][6][0][20], 4);
assert.deepEqual(glyph[8], [-12.50012, -16, 12.50012, 4]);
const advance = Math.round(0.6 * 65536) / 65536 * 20;
assert.equal(psd.children[0].text.bounds.left.value, -advance - 0.5);
assert.equal(psd.children[0].text.bounds.right.value, advance + 0.5);
assert.equal(glyph[6][0][0][3], 1);
assert.deepEqual(lines(2)[1][0][0], [0, 24]);
assert.match(binary.toString('latin1'), /\/21 << \/0 \[ 4 6 1 \]/);
const broken = binary.toString('latin1').replace('26.00024 32.00024', '26.00024');
assert.throws(() => inspectPsdTextLayout({ ...psd, engineData: Buffer.from(broken, 'latin1').toString('base64') }),
  /glyph positions/);
assert.deepEqual((await write(document)).bytes, output.bytes);
assert.deepEqual(inspectPsdTextLayout(read((await write(document, { fileName: 'test.psb' })).bytes)), report);
assert.equal(read((await write(document, { generateTextLayout: false })).bytes).engineData, undefined);
const edited = structuredClone(document);
const first = edited.pages[0].children[0].children[0];
first.text.runs[0].style.textAlign = 'right';
first.text.runs[0].text = '中AA';
const changed = read((await write(edited)).bytes);
assert.deepEqual(inspectPsdTextLayout(changed).layers[0].glyphLines, [[6, 4, 4, 1]]);
assert.equal(changed.children[0].text.bounds.left.value, -(3 * advance + 2));
assert.equal(changed.children[0].text.bounds.right.value, 0);
assert.notEqual(changed.engineData, psd.engineData);
const conflict = await write(document, { preserveNativeTextLayout: true });
assert.ok(conflict.degraded.some(d => d.feature === 'text.generated-layout'));
assert.equal(read(conflict.bytes).engineData, undefined);

for (const edit of [
  (last, doc) => delete doc.assets.fonts[1].sha256,
  (last, doc) => doc.assets.fonts[1].postScriptName = 'Other',
  last => last.text.runs[0].text = 'B',
  last => last.text.runs[0].text = 'A\u0301',
  last => last.text.runs[0].text = 'A\n\nA',
  last => last.text.runs[0].style.letterSpacing = 200,
  last => last.text.runs.push({ text: 'A', style: { fontSize: 32 } })
]) {
  const doc = structuredClone(document);
  const nested = doc.pages[0].children[0].children[1];
  edit(nested.children[1], doc);
  const fallback = await write(doc);
  assert.ok(fallback.degraded.some(d => d.feature === 'text.generated-layout'));
  assert.equal(read(fallback.bytes).engineData, undefined);
  assert.deepEqual(fallback.bytes, (await write(doc, { generateTextLayout: false })).bytes);
}
// One variable font, multiple instances. At 600 the normalized coordinate
// .625 maps to .4375, so the +80 delta for A becomes +35 font units.
const fvar = Buffer.concat([u16(1, 0, 16, 2, 1, 20, 0, 8), Buffer.from('wght'),
  u32(100 << 16, 100 << 16, 900 << 16), u16(0, 256)]);
const avar = u16(1, 0, 0, 1, 4, -16384, -16384, 0, 0, 8192, 4096, 16384, 16384);
const HVAR = Buffer.concat([u32(65536, 20, 0, 0, 0),
  u16(1), u32(12), u16(1), u32(22), u16(1, 1, 0, 16384, 16384),
  u16(8, 1, 1, 0), u16(0, -16, 0, 0, 80, 0, 0, 0)]);
async function variable(extra, weights) {
  const contents = structuredClone(input);
  contents.files.set('a.ttf', font('Variable-Thin', 4, extra));
  contents.scene.root.children = weights.map((weight, i) => {
    const item = layer('var' + i, 'a', 'A A');
    if (weight !== undefined) item.style.fontWeight = weight;
    return item;
  });
  const result = await importSceneToUdd(contents, { fileName: 'weight.cgpkg', sha256: '0'.repeat(64), byteLength: 1 });
  assert.ok(result.ok);
  const { document, assets } = result.data;
  const generated = await write(document, { assets });
  const normal = await write(document, { assets, generateTextLayout: false });
  assert.equal(read(normal.bytes).engineData, undefined);
  return { generated, normal };
}
const { generated, normal } = await variable({ fvar, avar, HVAR }, [undefined, 600, 900, 600]);
const weighted = read(generated.bytes);
assert.deepEqual(inspectPsdTextLayout(weighted).layers.map(l => l.styles[0].designCoordinates),
  [[100], [600], [900], [600]]);
assert.equal(read(normal.bytes).children[1].text.style.fauxBold, true);
assert.equal(weighted.children[1].text.style.fauxBold, false);
assert.equal(generated.degraded.filter(d => d.feature === 'text.variable-font').length, 3);
const vr = parseEngineData(Buffer.from(weighted.engineData, 'base64'), { totalMemoryLimit: 1e7, log: assert.fail });
assert.equal(vr[0][1][0].length, 4);
assert.deepEqual(vr[0][1][0][2][0][0][4], [600 * 65536]);
const style = vr[1][1][1][0][6][0][0][0][0][6];
assert.equal(style[0], 2);
assert.equal(style[91], 2);
assert.equal(style[2], false);
const run = vr[1][1][1][1][2][0][6][0][6][0][6][0][6][0][6][0][6][0];
assert.deepEqual(run[22][0], [114, 4]);
assert.ok(Math.abs(run[21][1][1] - 13.7) < 0.0002);
assert.ok(Math.abs(run[21][1][2] - 19.56) < 0.0004);
for (const [tables, weight] of [
  [{ fvar, avar, HVAR }, 901], [{ fvar }, 600], [{ fvar, avar, HVAR: HVAR.subarray(0, -1) }, 600],
  [{ fvar, avar: avar.subarray(0, -2), HVAR }, 600], [{ fvar: fvar.subarray(0, 18) }, 600]
]) {
  const { generated, normal } = await variable(tables, [100, weight]);
  assert.ok(generated.degraded.some(d => d.feature === 'text.generated-layout'));
  assert.deepEqual(generated.bytes, normal.bytes);
}
console.log('Txt2 v13 positions, font versions, variable weights, PSD/PSB and atomic fallback passed');
