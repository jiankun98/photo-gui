// Run after building. No Photoshop, native PSD, template, system fonts or browser required.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readPsd } from 'ag-psd';
import { parseEngineData } from 'ag-psd/dist/engineData.js';
import { createProgram } from '../packages/agent/dist/cli/index.js';
import { packPackage } from '../packages/core/dist/package/browser.js';
import { createScene } from '../packages/core/dist/scene/index.js';
import { sha256OfBytes } from '../packages/core/dist/schema/index.js';
import { encodePngRgba } from '../packages/formats/shared/dist/png.js';
import { importSceneToUdd } from '../packages/formats/convert/dist/scene-to-udd.js';
import { convertDesign, exportDesign } from '../packages/formats/convert/dist/index.js';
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
function font(name, format, extra = {}, codes = [32, 40, 41, 65, 92, 0x4e2d]) {
  const names = Buffer.from(name, 'utf16le').swap16();
  const version = Buffer.from('Version 1.23', 'utf16le').swap16();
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
  const result = await exportPsd(doc, { assets, ...opts });
  assert.ok(result.ok, JSON.stringify(result.errors));
  return result.data;
}

const output = await write(document);
assert.deepEqual(output.bytes, (await write(document, { generateTextLayout: true })).bytes);
assert.deepEqual(output.bytes, (await exportDesign(document, { assets, to: 'psd' })).data.bytes);
assert.equal(output.degraded.find(d => d.feature === 'text.generated-layout')?.message, undefined);
const psd = read(output.bytes);
const report = inspectPsdTextLayout(psd);
assert.equal(report.version, 13);
assert.deepEqual(report.fonts, ['AdobeInvisFont', 'TestFour', 'TestTwelve']);
assert.deepEqual(report.layers.map(l => l.index), [0, 1, 2]);
assert.ok(report.layers.every(l => l.nativeId > 0));
assert.equal(new Set(report.layers.map(l => l.nativeId)).size, 3);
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
const conflict = await write(document, { preserveNativeTextLayout: true, generateTextLayout: true });
assert.ok(conflict.degraded.some(d => d.feature === 'text.generated-layout'));
assert.equal(read(conflict.bytes).engineData, undefined);

// Previously unsupported but now composed cleanly into Txt2: underline, strikethrough,
// empty/trailing lines, justify alignment and CSS string line heights.
for (const [stylePatch, textValue] of [
  [{ textDecoration: 'underline' }, 'A中'],
  [{ textDecoration: 'line-through' }, 'A中'],
  [{ textAlign: 'justify' }, 'A中'],
  [{ lineHeight: '1.4' }, 'A\n\n中'],
  [{ lineHeight: '120%' }, 'A中\n']
]) {
  const doc = structuredClone(document);
  const node = doc.pages[0].children[0].children[0];
  Object.assign(node.text.runs[0].style, stylePatch);
  node.text.runs[0].text = textValue;
  const result = await write(doc);
  assert.ok(!result.degraded.some(d => d.feature === 'text.generated-layout'), JSON.stringify(result.degraded));
  const p = read(result.bytes);
  assert.ok(p.engineData);
  inspectPsdTextLayout(p);
}
const underDoc = structuredClone(document);
underDoc.pages[0].children[0].children[0].text.runs[0].style.textDecoration = 'underline';
const underRaw = parseEngineData(Buffer.from(read((await write(underDoc)).bytes).engineData, 'base64'), { totalMemoryLimit: 1e7, log: assert.fail });
assert.equal(underRaw[1][1][0][0][6][0][0][0][0][6][16], 2);
const strikeDoc = structuredClone(document);
strikeDoc.pages[0].children[0].children[0].text.runs[0].style.textDecoration = 'line-through';
const strikeRaw = parseEngineData(Buffer.from(read((await write(strikeDoc)).bytes).engineData, 'base64'), { totalMemoryLimit: 1e7, log: assert.fail });
assert.equal(strikeRaw[1][1][0][0][6][0][0][0][0][6][15], 2);

for (const edit of [
  (last, doc) => delete doc.assets.fonts[1].sha256,
  (last, doc) => doc.assets.fonts[1].postScriptName = 'Other',
  last => last.text.runs[0].text = 'B',
  last => last.text.runs[0].text = 'A\u0301',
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
async function variable(extra, weights, text = 'A A') {
  const contents = structuredClone(input);
  contents.files.set('a.ttf', font('Variable-Thin', 4, extra));
  contents.scene.root.children = weights.map((weight, i) => {
    const item = layer('var' + i, 'a', text);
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
// Joint axis support. A region contributes 80 units at its peak and 20 at
// half the normalized distance along both wght and wdth.
const twoAxes = Buffer.concat([u16(1, 0, 16, 2, 2, 20, 0, 12), fvar.subarray(16), Buffer.from('wdth'),
  u32(50 << 16, 100 << 16, 150 << 16), u16(0, 257)]);
const twoDeltas = Buffer.concat([u32(65536, 20, 0, 0, 0), u16(1), u32(12), u16(1), u32(28),
  u16(2, 1, 0, 16384, 16384, -16384, -16384, 0), u16(8, 1, 1, 0), u16(0, 0, 0, 0, 80, 0, 0, 0)]);
{
  const { readPointFont } = await import('../packages/formats/psd/dist/point-font.js');
  const face = readPointFont(font('TwoAxes', 4, { fvar: twoAxes, HVAR: twoDeltas }));
  const narrow = face.instance(500, { wdth: 75 });
  assert.deepEqual(narrow.design, [500 * 65536, 75 * 65536]);
  assert.equal(narrow.glyph(65).advance, Math.round(0.62 * 65536) / 65536);
  assert.equal(face.instance(500, { wdth: 100 }).glyph(65).advance, advance / 20);
  assert.throws(() => face.instance(500, { wdth: 200 }), /range/);
  assert.throws(() => face.instance(500, { opsz: 14 }), /axes/);
}
{
  const rich = structuredClone(document);
  rich.pages[0].children[0].children[0].text.runs = [
    { text: 'A', style: { fontFamily: 'a', fontSize: 18, color: '#ff0000' } },
    { text: '中\nA', style: { fontFamily: 'b', fontSize: 26, letterSpacing: 1.3 } },
    { text: 'A', style: { fontFamily: 'a', fontSize: 16, textDecoration: 'underline' } }
  ];
  const bytes = (await write(rich)).bytes;
  const layer = inspectPsdTextLayout(read(bytes)).layers[0];
  assert.deepEqual(layer.styles.map(s => [s.font, s.fontSize, s.length, s.tracking]),
    [['TestFour', 18, 1, 0], ['TestTwelve', 26, 3, 50], ['TestFour', 16, 2, 0]]);
  assert.deepEqual(layer.glyphLines.map(line => line.length), [3, 3]);
  assert.deepEqual(layer.paragraphs, [3, 3]);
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
// Explicit HVAR map: space -> outer 0 row 1, A -> outer 1 row 0.
// A is beyond the end of the map and uses its last entry.
function mappedHvar(format, last = 2) {
  const store = Buffer.concat([
    u16(1), u32(16), u16(2), u32(26, 38), u16(1, 1, 0, 16384, 16384),
    u16(2, 1, 1, 0, 0, -16), u16(1, 1, 1, 0, 80)
  ]);
  const map = format === 0 ? Buffer.from([0, 0, 0, 3, 0, 1, last])
    : Buffer.concat([Buffer.from([1, 0x10]), u32(3), u16(0, 1, last)]);
  return Buffer.concat([u32(65536, 20, 20 + store.length, 0, 0), store, map]);
}
for (const format of [0, 1]) {
  const mapped = await variable({ fvar, avar, HVAR: mappedHvar(format) }, [undefined, 600, 900, 600]);
  assert.deepEqual(mapped.generated.bytes, generated.bytes);
}
for (const [tables, weight] of [
  [{ fvar, HVAR: mappedHvar(0, 3) }, 600], [{ fvar, HVAR: mappedHvar(1, 4) }, 600],
  [{ fvar, HVAR: mappedHvar(0).subarray(0, -1) }, 600],
  [{ fvar, avar, HVAR }, 901], [{ fvar }, 600], [{ fvar, avar, HVAR: HVAR.subarray(0, -1) }, 600],
  [{ fvar, avar: avar.subarray(0, -2), HVAR }, 600], [{ fvar: fvar.subarray(0, 18) }, 600]
]) {
  const { generated, normal } = await variable(tables, [100, weight]);
  assert.ok(generated.degraded.some(d => d.feature === 'text.generated-layout'));
  assert.deepEqual(generated.bytes, normal.bytes);
}

// Small CJK variable face: space, zero, h, p, 一 map to glyphs 2..6.
// The Latin default locl lookup replaces zero with glyph 7. The same cmap
// glyph in a font without GSUB must keep its original ID and advance.
const cjkCodes = [32, 48, 104, 112, 0x4e00];
const cmap = Buffer.concat([u16(0, 1, 3, 10), u32(12, 12 << 16, 16 + 12 * cjkCodes.length, 0, cjkCodes.length,
  ...cjkCodes.flatMap((cp, i) => [cp, cp, i + 2]))]);
const head = Buffer.concat([Buffer.alloc(18), u16(1000), Buffer.alloc(18), u16(-400), Buffer.alloc(12)]);
const GSUB = Buffer.concat([
  u16(1, 0, 10, 30, 44),
  u16(1), Buffer.from('latn'), u16(8, 4, 0, 0, 65535, 1, 0),
  u16(1), Buffer.from('locl'), u16(8, 0, 1, 0),
  u16(1, 4, 1, 0, 1, 8, 2, 8, 1, 7, 2, 1, 3, 3, 0)
]);
// Each glyph has two points. Both X coordinates are unchanged, and the Y
// coordinates are signed words. At 600, +16 and +32 scale to +7 and +14.
const simple = (low, high) => Buffer.concat([u16(1, 0, low, 0, high, 1, 0), Buffer.from([0x19, 1]), u16(low, high - low)]);
const glyf = Buffer.concat([simple(0, 750), simple(-200, 500)]);
const loca = u16(0, 0, 0, 0, 0, 10, 20, 20, 20);
const tuple = (a, b) => Buffer.concat([u16(0x8001, 8, 5, 0), Buffer.from([0, 0x85, 1, a, b, 0x83])]);
const gvar = Buffer.concat([u16(1, 0, 1, 1), u32(38), u16(8, 0), u32(40),
  u16(0, 0, 0, 0, 0, 7, 14, 14, 14, 16384), tuple(0, 16), tuple(32, 0)]);
const hmtx = u16(500, 0, 250, 0, 300, 0, 450, 0, 600, 0, 0, 0, 0);
const cjk = { fvar, avar, HVAR, head, cmap, glyf, loca, gvar, hmtx };
const withDigits = await variable({ ...cjk, GSUB }, [100, 600], '0一');
const cjkPsd = read(withDigits.generated.bytes);
assert.ok(cjkPsd.engineData, JSON.stringify(withDigits.generated.degraded));
const engine = parseEngineData(Buffer.from(cjkPsd.engineData, 'base64'), { totalMemoryLimit: 1e7, log: assert.fail });
const cjkLine = i => engine[1][1][i][1][2][0][6][0][6][0][6][0][6][0];
const point = units => Math.round(units * 65536 / 1000) * 20 / 65536;
for (const [i, bottom, h, p] of [[0, 400, 750, 200], [1, 386, 757, 186]]) {
  const line = cjkLine(i), glyph = line[6][0][6][0];
  assert.deepEqual(glyph[21][0], [7, 6, 2]);
  assert.ok(Math.abs(glyph[21][1][1] - point(600) - 1) < 1e-5);
  assert.equal(cjkPsd.children[i].text.bounds.bottom.value, point(bottom));
  for (const [value, expected] of [[line[15], bottom], [line[16], -h], [line[17], p],
    [glyph[13], bottom], [glyph[25], -h], [glyph[26], p]]) {
    assert.ok(Math.abs(value - point(expected)) < 1e-5);
  }
}
const withoutDigits = await variable(cjk, [600], '0一');
assert.deepEqual(inspectPsdTextLayout(read(withoutDigits.generated.bytes)).layers[0].glyphLines, [[3, 6, 2]]);
// Add kana coverage to the in-memory face. Both ASCII and kana contexts
// use the same face instance, so a cached Latin digit must not leak across runs.
const kanaMap = [...cjkCodes.slice(0, 4), 0x304b, 0x30ab, 0x4e00];
const kanaCmap = Buffer.concat([u16(0, 1, 3, 10), u32(12, 12 << 16, 16 + 12 * kanaMap.length, 0, kanaMap.length,
  ...kanaMap.flatMap((cp, i) => [cp, cp, Math.min(i + 2, 6)]))]);
const kanaMix = await variable({ ...cjk, cmap: kanaCmap, GSUB }, [600], 'h0 カ 0 h0\n0 か\n0');
assert.deepEqual(inspectPsdTextLayout(read(kanaMix.generated.bytes)).layers[0].glyphLines,
  [[4, 7, 2, 6, 2, 3, 2, 4, 7, 2], [3, 2, 6, 2], [7, 2]]);
// Format 1 uses a signed glyph delta and a flat coverage list. An unrelated
// feature with the same lookup must not be enabled by accident.
const deltaSub = Buffer.concat([GSUB.subarray(0, 56), u16(1, 6, 4, 1, 1, 3)]);
const otherFeature = Buffer.from(deltaSub);
otherFeature.write('fwid', 32);
for (const [table, id] of [[deltaSub, 7], [otherFeature, 3]]) {
  const { generated } = await variable({ ...cjk, GSUB: table }, [600], '0一');
  assert.deepEqual(inspectPsdTextLayout(read(generated.bytes)).layers[0].glyphLines, [[id, 6, 2]]);
}
const sparse = Buffer.from(gvar);
sparse[48] = 1;
const overrun = Buffer.from(gvar);
overrun[49] = 0x86;
for (const invalid of [{ GSUB: GSUB.subarray(0, -4) }, { gvar: gvar.subarray(0, -2) },
  { glyf: glyf.subarray(0, -1) }, { gvar: sparse }, { gvar: overrun }]) {
  const { generated, normal } = await variable({ ...cjk, ...invalid }, [100, 600], '0一');
  assert.ok(generated.degraded.some(d => d.feature === 'text.generated-layout'));
  assert.deepEqual(generated.bytes, normal.bytes);
}
// Exercise actual argument parsing and option forwarding. Use a fresh command
// for each invocation so an explicit switch cannot leak into the next case.
const scene = createScene({ canvas: { width: 160, height: 120 } });
const data = input.files.get('a.ttf');
const path = 'assets/fonts/a.ttf';
scene.assets.fonts = [{ id: 'a', family: 'TestFour', path, mime: 'font/ttf', weight: 400,
  source: 'internal', style: 'normal', license: 'test', sha256: sha256OfBytes(data) }];
scene.root.children = [layer('title', 'a', 'A中')];
const pkg = packPackage({ scene, assets: new Map([[path, data]]), sources: new Map(), compiledHtml: '',
  preview: encodePngRgba(160, 120, new Uint8Array(160 * 120 * 4)), renderReport: {},
  versions: { renderer: '1', compiler: '1' } }).bytes;
const dir = await mkdtemp(join(tmpdir(), 'cg-txt2-'));
const previousExitCode = process.exitCode;
try {
  const source = join(dir, 'input.cgpkg');
  await writeFile(source, pkg);
  async function cli(name, to, ...flags) {
    let response;
    const output = join(dir, name + '.' + to);
    const program = createProgram({ stdout: json => { response = JSON.parse(json); }, stderr: () => {} });
    // Keep this layout-only check independent of a browser and match the SDK without a rasterizer.
    await program.parseAsync(['convert', '--input', source, '--to', to, '--output', output, '--no-rasterize', ...flags], { from: 'user' });
    if (!response.ok) return response;
    return { ...response, file: await readFile(output) };
  }
  const auto = await cli('auto', 'psd');
  assert.ok(auto.ok, JSON.stringify(auto.error));
  assert.equal(inspectPsdTextLayout(read(auto.file)).version, 13);
  assert.deepEqual((await cli('on', 'psd', '--generate-txt2')).file, auto.file);
  const off = await cli('off', 'psd', '--no-generate-txt2');
  assert.equal(read(off.file).engineData, undefined);
  assert.equal(read(off.file).children[0].text.text, 'A中');
  assert.ok(!off.degraded.some(d => d.feature === 'text.generated-layout'));
  assert.deepEqual(off.file, Buffer.from((await convertDesign(pkg, { to: 'psd', generateTextLayout: false })).data.bytes));
  assert.ok((await cli('other', 'figma')).ok);
  assert.equal((await cli('conflict-raster', 'psd', '--rasterize-text')).error.code, 'RASTERIZE_REQUIRED');
  assert.equal((await cli('conflict', 'psd', '--generate-txt2', '--rasterize-text')).error.code, 'PSD_TXT2_CONFLICT');
  assert.equal((await cli('invalid', 'figma', '--generate-txt2')).error.code, 'PSD_TXT2_CONFLICT');
} finally {
  process.exitCode = previousExitCode;
  await rm(dir, { recursive: true, force: true });
}

// Font asset disambiguation and line-height parsing helpers
{
  const { resolveFontAssetForStyle, resolveLineHeightPx } = await import('../packages/formats/psd/dist/font-resolve.js');
  const fonts = [
    { id: 'f400', family: 'Family A', postScriptName: 'FamA-Regular', weight: 400, style: 'normal' },
    { id: 'f700', family: 'Family A', postScriptName: 'FamA-Bold', weight: 700, style: 'normal' },
    { id: 'i400', family: 'Family A', postScriptName: 'FamA-Italic', weight: 400, style: 'italic' }
  ];
  assert.equal(resolveFontAssetForStyle({ fontFamily: 'Family A', fontWeight: 700 }, fonts)?.postScriptName, 'FamA-Bold');
  assert.equal(resolveFontAssetForStyle({ fontFamily: 'FamA-Bold' }, fonts)?.id, 'f700');
  assert.equal(resolveFontAssetForStyle({ fontFamily: 'family a', fontWeight: 400, fontStyle: 'italic' }, fonts)?.id, 'i400');
  assert.equal(resolveLineHeightPx('140%', 20), 28);
  assert.equal(resolveLineHeightPx('1.3', 20), 26);
  assert.equal(resolveLineHeightPx('24px', 20), 24);
  assert.equal(resolveLineHeightPx('1.5em', 20), 30);
  assert.equal(resolveLineHeightPx('normal', 20), undefined);
  assert.equal(resolveLineHeightPx('-1.2', 20), undefined);
}

// Latin cap-height line box rule and subset CJK detection (missing U+4E00)
{
  const { readPointFont } = await import('../packages/formats/psd/dist/point-font.js');
  const makeOs2 = (typoA, typoD, capH) => {
    const b = Buffer.alloc(96);
    b.writeUInt16BE(4, 0); b.writeInt16BE(typoA, 68); b.writeInt16BE(typoD, 70); b.writeInt16BE(capH, 88);
    return b;
  };
  const latin = readPointFont(font('CapLatin', 4, { 'OS/2': makeOs2(800, -200, 700) }, [32, 40, 41, 65, 92]));
  assert.equal(latin.script, 0);
  const lf = latin.instance(400);
  assert.equal(lf.ascent, (1000 + 700) / 2000);
  assert.equal(lf.innerAscent, (1000 + 700) / 2000);
  assert.equal(lf.innerDescent, (1000 - 700) / 2000);
  // Subset font maps U+4E2D but not U+4E00 -> still CJK (script 3, typo ascent)
  const subCjk = readPointFont(font('SubsetCJK', 4, { 'OS/2': makeOs2(880, -120, 740) }));
  assert.equal(subCjk.script, 3);
  assert.equal(subCjk.instance(400).ascent, Math.round(0.88 * 65536) / 65536);
}

// System font resolver with explicit directories reads files from disk only
{
  const { createSystemFontResolver } = await import('../packages/agent/dist/cli/system-fonts.js');
  const fontDir = await mkdtemp(join(tmpdir(), 'cg-sysfonts-'));
  try {
    const sample = font('SysFontBold', 4);
    await writeFile(join(fontDir, 'sys-bold.ttf'), sample);
    const resolve = createSystemFontResolver({ directories: [fontDir] });
    assert.deepEqual(await resolve({ family: 'SysFontBold' }), new Uint8Array(sample));
    assert.deepEqual(await resolve({ family: 'Anything', postScriptName: 'SysFontBold' }), new Uint8Array(sample));
    assert.equal(await resolve({ family: 'NonexistentFontXYZ123' }), undefined);
  } finally {
    await rm(fontDir, { recursive: true, force: true });
  }
}

console.log('Txt2 v13, gvar metrics, locl digits, PSD/PSB, CLI defaults, opt-out, atomic fallback, font resolution and line metrics passed');
