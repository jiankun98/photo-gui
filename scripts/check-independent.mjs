// Verify independent outputs against a fresh Photoshop layout master and
// fixed color controls. Keep ICC inputs constant across baseline revisions.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { initializeCanvas, readPsd } from 'ag-psd';
import { precisionChecks } from './precision-checks.mjs';
import { requireEmbeddedProfile } from '../packages/agent/dist/sdk/photoshop.js';

const [root, refs, type, master, icc, blend] = process.argv.slice(2);
const report = { type: [], color: [], ramps: [], blend: [] };
const { live, compare, layout } = precisionChecks(root, report);
const baseline = JSON.parse(readFileSync(join(refs, 'metrics.json')));
const controls = join(root, 'controls');
mkdirSync(controls, { recursive: true });
const copy = file => {
  copyFileSync(join(refs, 'icc-live', file), join(controls, file));
  return 'controls/' + file;
};

for (const name of ['Atlas', 'Path', 'Bilingual', 'Harbour']) {
  const file = '/' + name + '.psd', ref = master + '-live' + file, current = type + '-live' + file;
  const original = live(ref + '.json'), native = live(current + '.json');
  const content = state => state.texts.map(({ name, text, font }) => ({ name, text, font }));
  assert.equal(native.open.textCount, name === 'Atlas' ? 11 : name === 'Harbour' ? 8 : 1);
  for (const key of ['open', 'edited', 'reopen']) assert.deepEqual(content(native[key]), content(original[key]));
  for (const t of native.open.texts) {
    assert.equal(native.edited.texts.find(l => l.name === t.name).text, t.text + (['Vertical', 'Side'].includes(t.name) ? '字' : ' 7'));
  }
  // Editor indices depend on creation order. Compare shape, styles, transform,
  // design axes and each glyph line of every layer in paint order.
  // The native layout command may write integer coordinates a few ulps
  // above or below the target (e.g. 132.00000000000003).
  const logical = path => layout(path).map(({ index, transform, ...layer }) =>
    ({ ...layer, transform: transform.map(v => Number(v.toFixed(10))) }));
  assert.deepEqual(logical(type + file), logical(master + file));
  assert.deepEqual(logical(current + '.edited.psd'), logical(ref + '.edited.psd'));
  if (name === 'Atlas') {
    const counts = path => logical(path).find(l => l.name === 'Paragraph').glyphLines.map(g => g.length);
    report.reflow = [counts(type + file), counts(current + '.edited.psd')];
    assert.deepEqual(report.reflow, [[36, 39, 40, 6], [36, 29, 37, 21]]);
  }
  if (name === 'Bilingual') {
    const counts = path => logical(path)[0].glyphLines.map(g => g.length);
    report.bilingual = [counts(type + file), counts(current + '.edited.psd')];
    assert.deepEqual(report.bilingual, [[21, 18, 18], [19, 15, 16, 9]]);
  }
  for (const stage of ['before', 'edited', 'reopen']) {
    const result = compare(ref + '.' + stage + '.png', current + '.' + stage + '.png');
    if (stage === 'before') {
      // Keep first-open cache quality separate from Photoshop's native reflow.
      const [mae, max] = { Atlas: [0.48, 204], Path: [0.11, 165], Bilingual: [0.25, 140], Harbour: [0.40, 240] }[name];
      assert.ok(result.mae < mae && result.max <= max, JSON.stringify(result));
    } else assert.equal(result.changed, 0, name + ' ' + stage);
    report.type.push(result);
  }
  assert.equal(compare(current + '.edited.png', current + '.reopen.png').changed, 0);
}

for (const { source, output, profile } of baseline.color) {
  const b = icc + '-live/' + output, flat = output.startsWith('flat');
  const src = live(copy(source + '.ps-live.json')).open, dst = live(b + '.ps-live.json').open;
  assert.equal(dst.profile, profile);
  assert.equal(dst.mode, output.toLowerCase().includes('japan') ? 'CMYK' : 'RGB');
  assert.equal(dst.bits, src.bits);
  assert.equal(dst.layerCount, flat ? 1 : src.layerCount);
  assert.equal(dst.textCount, flat ? 0 : src.textCount);
  if (!flat) assert.deepEqual(dst.texts.map(t => t.text), src.texts.map(t => t.text));
  await requireEmbeddedProfile(join(root, icc, output + '.psd'));
  await requireEmbeddedProfile(join(root, b + '.ps-resaved.psd'));
  const result = compare(copy(source + '.ps-render.png'), b + '.ps-render.png');
  if (output === 'Japan') {
    assert.ok(result.mae <= 1.153949 && result.max < 45 && result.over4 < 19091);
  }
  if (flat) assert.ok(result.max <= 4);
  report.color.push({ source, output, profile, ...result });
}

initializeCanvas(() => { throw Error('No canvas'); },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));
const atlas = readPsd(readFileSync(join(refs, 'Atlas.psd')), {
  useImageData: true, skipThumbnail: true, skipCompositeImageData: true });
const edges = new Uint8Array(atlas.width * atlas.height);
for (const layer of atlas.children.filter(l => l.text)) {
  const { width, height, data } = layer.imageData;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const alpha = data[(y * width + x) * 4 + 3];
    if (alpha > 0 && alpha < 255) edges[(y + layer.top) * atlas.width + x + layer.left] = 1;
  }
}
const japan = report.color.find(r => r.output === 'Japan');
const stats = path => ({
  textEdges: compare(japan.a, path, p => edges[p]),
  remaining: compare(japan.a, path, p => !edges[p])
});
report.regions = { baseline: stats(copy('Japan.ps-render.png')), current: stats(japan.b) };
assert.ok(report.regions.current.textEdges.mae < report.regions.baseline.textEdges.mae);

const control = blend + '-live/Blend';
const original = live(control + '.ps-live.json').open;
for (const name of ['Japan', 'Adobe']) {
  const dst = blend + '-live/' + name;
  const sample = live(dst + '.ps-live.json').open;
  assert.equal(sample.layerCount, 4);
  assert.deepEqual(sample.topNamesPS, original.topNamesPS);
  const row = compare(control + '.ps-render.png', dst + '.ps-render.png');
  const regions = {};
  for (const [i, mode] of ['normal', 'multiply', 'screen'].entries()) {
    regions[mode] = compare(row.a, row.b, p => Math.floor(p / (original.w * 120)) === i);
  }
  regions.transparent = compare(row.a, row.b, p => p % original.w < 3);
  regions.partial = compare(row.a, row.b, p => p % original.w >= 3 && p % original.w < 765);
  assert.ok(row.mae < (name === 'Japan' ? 2 : 0.35), name + ' blended MAE');
  assert.ok(row.max <= (name === 'Japan' ? 21 : 5), name + ' blended peak');
  report.blend.push({ name, ...row, regions });
}
writeFileSync(join(root, 'metrics.json'), JSON.stringify(report, null, 2));
console.log('Independent runs verified in Photoshop', report.version);
