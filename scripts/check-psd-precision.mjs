// Compare flattened Photoshop previews in a common space and inspect native data separately.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPsd } from 'ag-psd';
import { precisionChecks } from './precision-checks.mjs';
import { requireEmbeddedProfile } from '../packages/agent/dist/sdk/photoshop.js';
const [root, cmyk = 'native-cmyk', rgb16 = 'native-16bit'] = process.argv.slice(2);
assert.ok(root, 'Supply the Photoshop precision test folder');
const report = { type: [], color: [], ramps: [] };
const { live, compare, layout } = precisionChecks(root, report);
for (const name of ['Atlas', 'Path']) {
  const file = name + '.psd';
  const ref = 'references/' + file, current = 'type-live/' + file;
  const original = live(ref + '.json'), native = live(current + '.json');
  assert.equal(native.open.textCount, name === 'Atlas' ? 11 : 1);
  assert.deepEqual(layout(file), layout('master/' + file));
  assert.deepEqual(layout(current + '.edited.psd'), layout(ref + '.edited.psd'));
  for (const [i, t] of native.open.texts.entries()) {
    assert.equal(t.text, original.open.texts[i].text);
    assert.equal(native.edited.texts[i].text, t.text + (t.name === 'Vertical' ? '字' : ' 7'));
  }
  for (const stage of ['before', 'edited', 'reopen']) {
    const result = compare(ref + '.' + stage + '.png', current + '.' + stage + '.png');
    assert.equal(result.changed, 0, JSON.stringify(result));
    report.type.push(result);
  }
  assert.ok(compare(current + '.before.png', current + '.edited.png').changed);
  assert.equal(compare(current + '.edited.png', current + '.reopen.png').changed, 0);
}

const srgb = 'sRGB IEC61966-2.1', japan = 'Japan Color 2001 Coated', adobe = 'Adobe RGB (1998)';
for (const [source, output, profile, maxMae, limit] of [
  [cmyk,'sRGB',srgb,1,64], [rgb16,'Adobe16',adobe,0.25,8], ['Atlas','Adobe',adobe,0.1,8],
  ['Atlas','Japan',japan,2,64], ['Atlas','back',srgb,2,16], [cmyk,'flatRGB',srgb,0,0],
  [rgb16,'flat16',adobe,0.01,2], ['Atlas','flatAdobe',adobe,0.1,2], ['Atlas','flatJapan',japan,2,12]
]) {
  const a = 'icc-live/' + source, flat = output.startsWith('flat');
  const b = (flat ? 'proof-live/' : 'icc-live/') + output;
  const src = live(a + '.ps-live.json').open, dst = live(b + '.ps-live.json').open;
  assert.equal(dst.profile, profile);
  assert.equal(dst.mode, profile === japan ? 'CMYK' : 'RGB');
  assert.equal(dst.bits, src.bits);
  assert.equal(dst.textCount, flat ? 0 : src.textCount);
  assert.equal(dst.layerCount, flat ? 1 : src.layerCount);
  if (!flat) assert.deepEqual(dst.texts.map(t => t.text), src.texts.map(t => t.text));
  await requireEmbeddedProfile(join(root, output + '.psd'));
  await requireEmbeddedProfile(join(root, b + '.ps-resaved.psd'));
  const result = compare(a + '.ps-render.png', b + '.ps-render.png');
  // Regression limits for these fixed controls, not general print tolerances.
  assert.ok(result.mae <= maxMae && result.max <= limit, JSON.stringify(result));
  report.color.push({ source, output, profile, ...result });
}
for (const bits of [16, 32]) {
  const prefix = 'ramps-live/Ramp' + bits + '-';
  for (const stage of ['source', 'expected', 'edited']) {
    assert.equal(live(prefix + stage + '.ps-live.json').open.bits, bits);
  }
  const saved = readPsd(readFileSync(join(root, prefix + 'edited.ps-resaved.psd')), {
    useImageData: true, skipLayerImageData: true, skipThumbnail: true
  });
  const data = saved.imageData.data;
  const levels = new Set(data.filter((_, i) => i % 4 === 0)).size;
  assert.equal(levels, 1024);
  if (bits === 32) assert.ok(data[0] > 1);
  const edited = prefix + 'edited.ps-render.png';
  const change = compare(prefix + 'source.ps-render.png', edited);
  assert.ok(change.changed > 0);
  const result = compare(prefix + 'expected.ps-render.png', edited);
  assert.equal(result.changed, 0);
  report.ramps.push({ bits, levels, red: data[0], change, ...result });
}
writeFileSync(join(root, 'metrics.json'), JSON.stringify(report, null, 2));
console.log(report.type.length, 'layout comparisons,', report.color.length, 'profile comparisons and',
  report.ramps.length, 'high-depth edits passed in Photoshop', report.version);
