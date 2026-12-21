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
function font(name, format) {
  const names = Buffer.from(name, 'utf16le').swap16();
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
    name: Buffer.concat([u16(0, 2, 30, 3, 1, 1033, 1, names.length, 0, 3, 1, 1033, 6, names.length, 0), names]),
    cmap: Buffer.concat([u16(0, 1, 3, format === 4 ? 1 : 10), u32(12), map])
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
assert.deepEqual(glyph[8], [-13, -16, 13, 4]);
assert.equal(psd.children[0].text.bounds.left.value, -13);
assert.equal(psd.children[0].text.bounds.right.value, 13);
assert.equal(glyph[6][0][0][3], 1);
assert.deepEqual(lines(2)[1][0][0], [0, 24]);
assert.match(binary.toString('latin1'), /\/5 \[ 4 6 1 \]/);
assert.deepEqual((await write(document)).bytes, output.bytes);
assert.deepEqual(inspectPsdTextLayout(read((await write(document, { fileName: 'test.psb' })).bytes)), report);
assert.equal(read((await write(document, { generateTextLayout: false })).bytes).engineData, undefined);
const edited = structuredClone(document);
const first = edited.pages[0].children[0].children[0];
first.text.runs[0].style.textAlign = 'right';
first.text.runs[0].text = '中AA';
const changed = read((await write(edited)).bytes);
assert.deepEqual(inspectPsdTextLayout(changed).layers[0].glyphLines, [[6, 4, 4, 1]]);
assert.equal(changed.children[0].text.bounds.left.value, -39);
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
console.log('Fresh Txt2 generation, metrics, indices, PSD/PSB and atomic fallback passed');
