// Compare Photoshop output after identical edits. Use decoded RGBA, not PNG file hashes.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { readPsd } from 'ag-psd';
import { inspectPsdTextLayout } from '../packages/formats/psd/dist/index.js';

const { PNG } = createRequire(new URL('../packages/core/package.json', import.meta.url))('pngjs');
const [inputs, live, psd, psb] = process.argv.slice(2);
assert.ok(live, 'Supply input and Photoshop report folders, optionally followed by PSD and PSB control folders');
const summary = { layersEdited: 0, edits: {}, comparisons: [], controls: [] };
const read = path => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
function diff(a, b) {
  const src = PNG.sync.read(readFileSync(a));
  const dst = PNG.sync.read(readFileSync(b));
  const { width, height } = src;
  assert.deepEqual([dst.width, dst.height], [width, height]);
  let pixels = 0, max = 0;
  for (let i = 0; i < src.data.length; i += 4) {
    if (src.data.readUInt32LE(i) === dst.data.readUInt32LE(i)) continue;
    pixels++;
    for (let c = i; c < i + 4; c++) max = Math.max(max, Math.abs(src.data[c] - dst.data[c]));
  }
  return { width, height, pixels, max };
}
function equal(a, b) {
  const result = diff(a, b);
  assert.equal(result.pixels, 0, a + ' vs ' + b + ': ' + JSON.stringify(result));
  return result;
}
function layout(path) {
  const doc = readPsd(readFileSync(path), {
    skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true, skipLinkedFilesData: true
  });
  return inspectPsdTextLayout(doc).layers.map(({ nativeId, rawRef, index, frameIndex, ...rest }) => rest);
}
function checkSource(report, file) {
  assert.ok(!report.error, report.error);
  assert.ok(readFileSync(report.file).equals(readFileSync(join(inputs, file))), 'Wrong input ' + file);
  summary.photoshop ??= report.version;
  assert.equal(report.version, summary.photoshop);
  for (const state of [report.open, report.edited, report.reopen].filter(Boolean)) {
    assert.equal(state.warnings, 0, file);
    assert.equal(state.textCount, report.open.textCount, file);
    assert.equal(state.texts.length, state.textCount, file);
    assert.ok(state.texts.every(t => !t.warn), file);
  }
}

for (const [name, count] of Object.entries({ Atlas: 11, Path: 1, Specimen: 7 })) {
  const source = name + '-source.psd';
  const before = layout(join(inputs, source));
  const reference = layout(join(live, source + '.edited.psd'));
  assert.equal(reference.length, count);
  const originalStyles = rows => rows.map(l => l.styles.map(({ length, ...style }) => style));
  assert.deepEqual(originalStyles(reference), originalStyles(before), name + ' font or axis changed after editing');
  const changed = diff(join(live, source + '.before.png'), join(live, source + '.edited.png'));
  assert.ok(changed.pixels > 0, name + ' did not change');
  summary.edits[name] = { count, changedPixels: changed.pixels };
  if (name === 'Atlas') {
    const lines = rows => rows.find(l => l.name === 'Paragraph').glyphLines.map(l => l.length);
    const reflow = [lines(before), lines(reference)];
    assert.notDeepEqual(reflow[0].slice(0, -1), reflow[1].slice(0, -1));
    summary.edits[name].reflow = reflow;
  }
  for (const variant of ['source.psd', 'out.psd', 'out.psb', 'sketch.psd']) {
    const file = name + '-' + variant;
    const prefix = join(live, file);
    const report = read(prefix + '.json');
    checkSource(report, file);
    const { open, edited, reopen } = report;
    assert.equal(open.textCount, count);
    assert.deepEqual(edited.texts, reopen.texts, file);
    for (const [i, t] of open.texts.entries()) {
      assert.equal(edited.texts[i].id, t.id);
      assert.equal(edited.texts[i].text, t.text + (t.name === 'Vertical' ? '字' : ' 7'), file);
    }
    summary.layersEdited += count;
    equal(prefix + '.edited.png', prefix + '.reopen.png');
    if (file === source) continue;
    assert.deepEqual(layout(prefix + '.edited.psd'), reference, file);
    for (const stage of ['before', 'edited', 'reopen']) {
      const suffix = '.' + stage + '.png';
      const metrics = equal(join(live, source + suffix), prefix + suffix);
      summary.comparisons.push({ name, variant, stage, ...metrics });
    }
  }
}
if (psd || psb) {
  assert.ok(psd && psb, 'Supply both control folders');
  for (const name of ['native-16bit', 'real-32bit', 'native-cmyk']) {
    const src = join(psd, name + '-source');
    const original = read(src + '.ps-live.json');
    checkSource(original, name + '-source.psd');
    const spec = s => [s.w, s.h, s.bits, s.mode, s.textCount, s.layerCount];
    assert.deepEqual(spec(original.open), spec(original.reopen));
    for (const ext of ['psd', 'psb']) {
      const dst = join(ext === 'psd' ? psd : psb, name + '-out');
      const report = read(dst + '.ps-live.json');
      checkSource(report, name + '-out.' + ext);
      for (const stage of [report.open, report.reopen]) assert.deepEqual(spec(stage), spec(original.open));
      const metrics = equal(src + '.ps-render.png', dst + '.ps-render.png');
      summary.controls.push({ name, ext, ...metrics });
    }
  }
}
console.log(JSON.stringify(summary, null, 2));
