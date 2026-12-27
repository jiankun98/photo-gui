// Check real Photoshop output from make-psd-regression + verify-psd-p0-live.ps1 -EditText.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { readPsd } from 'ag-psd';

const { PNG } = createRequire(new URL('../packages/core/package.json', import.meta.url))('pngjs');
const dir = process.argv[2];
assert.ok(dir, 'Supply the Photoshop report directory');
const read = name => readFileSync(join(dir, name));
const pixels = name => PNG.sync.read(read(name + '.ps-render.png')).data;
const base = pixels('Orbit');
for (const name of ['Orbit', 'Orbit-order', 'Orbit-delete', 'Orbit-group', 'Orbit-opacity']) {
  const result = JSON.parse(read(name + '.ps-live.json'));
  const { open, edited, reopen } = result;
  assert.ok(!result.error, result.error);
  for (const doc of [open, edited, reopen]) {
    assert.equal(doc.layerCount, name === 'Orbit-delete' ? 19 : 20);
    assert.deepEqual([doc.w, doc.h, doc.mode, doc.bits], [900, 1120, 'RGB', 8]);
    assert.deepEqual([doc.textCount, doc.warnings], [8, 0]);
    assert.deepEqual(doc.texts.map(t => t.id), [8, 7, 6, 5, 4, 3, 2, 1]);
    assert.deepEqual(doc.texts.map(t => t.font), open.texts.map(t => t.font));
    assert.deepEqual(doc.nativeLayers.find(l => l.name === 'Solar flare'),
      { name: 'Solar flare', mask: true, clipping: true, effects: true });
    assert.deepEqual(doc.topNamesPS, open.topNamesPS);
  }
  const expected = open.texts.map((t, i) => t.text + (i === 0 ? ' 7' : ''));
  for (const doc of [edited, reopen]) assert.deepEqual(doc.texts.map(t => t.text), expected);
  const { children } = readPsd(read(name + '.ps-resaved.psd'), {
    skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true
  });
  const system = children.find(l => l.name === 'System');
  assert.equal(system.children.some(l => l.name === 'Scale'), name === 'Orbit-group');
  const proof = children.find(l => l.name === 'Hidden swatch');
  if (name === 'Orbit-delete') assert.equal(proof, undefined);
  else assert.ok(proof.hidden);
  const scale = children.findIndex(l => l.name === 'Scale');
  assert.equal(scale, name === 'Orbit-group' ? -1 : name === 'Orbit-order' ? 2 : 4);
  const opacity = children.find(l => l.name === 'Star field').opacity;
  assert.ok(Math.abs(opacity - (name === 'Orbit-opacity' ? 0.35 : 1)) < 0.005);
  const data = pixels(name);
  assert.equal(data.length, base.length);
  let changed = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data.readUInt32LE(i) !== base.readUInt32LE(i)) changed++;
  }
  if (name === 'Orbit-opacity') assert.ok(changed > 0 && changed < 900 * 1120 * 0.01);
  else assert.equal(changed, 0);
  console.log(name, 'Photoshop', result.version, 'passed, changed pixels', changed);
}

// Optional reports from the public PSD -> Sketch -> PSD fixtures.
const publicDir = process.argv[3];
if (publicDir) {
  for (const name of ['test', 'text-test', 'multiple-strokes-test']) {
    function render(suffix) {
      const path = join(publicDir, name + suffix);
      const { open, reopen, error } = JSON.parse(readFileSync(path + '.ps-live.json'));
      assert.ok(!error, error);
      assert.equal(open.warnings + reopen.warnings, 0);
      assert.equal(open.textCount, reopen.textCount);
      const image = PNG.sync.read(readFileSync(path + '.ps-render.png'));
      assert.deepEqual([image.width, image.height], [open.w, open.h]);
      return image;
    }
    const source = render('');
    const roundtrip = render('.chain');
    assert.deepEqual([roundtrip.width, roundtrip.height], [source.width, source.height]);
    assert.ok(source.data.some((v, i) => i % 4 !== 3 && v < 255 && source.data[i - i % 4 + 3] > 0), name);
    assert.ok(roundtrip.data.equals(source.data), name + ' round-trip has visible differences');
    console.log(name, 'Photoshop round-trip pixels match');
  }
}
