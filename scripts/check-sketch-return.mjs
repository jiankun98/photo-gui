// Verify two externally saved copies of the single-headline Sketch control.
// This script reads archives. It does not launch Sketch or attest client provenance.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPsd } from 'ag-psd';
import { importSketch } from '../packages/formats/sketch/dist/index.js';
import { convertDesign } from '../packages/formats/convert/dist/index.js';
import { readFormatZip } from '../packages/formats/shared/dist/index.js';

const [saved, edited, out, font] = process.argv.slice(2);
assert.ok(out, 'Supply saved.sketch, edited.sketch and a fresh report directory');
mkdirSync(out);
const report = [];
for (const [name, path, expected] of [['Saved', saved, 'PSD'], ['Edited', edited, 'DSP']]) {
  const input = readFileSync(path);
  const imported = await importSketch(input);
  assert.ok(imported.ok, JSON.stringify(imported.errors));
  const { document } = imported.data;
  const meta = readFormatZip(input).files.get('meta.json');
  const client = meta && JSON.parse(new TextDecoder().decode(meta));
  const result = await convertDesign(input, { from: 'sketch', to: 'psd',
    ...(font && !document.extensions?.psdTextCache ? {
      generateTextLayout: true, resolveFontBytes: async ({ family }) => family === 'ArialMT' ? readFileSync(font) : undefined
    } : {}) });
  assert.ok(result.ok, JSON.stringify(result.errors));
  const psd = readPsd(result.data.bytes, { skipThumbnail: true, skipLayerImageData: true, skipCompositeImageData: true });
  const flatten = layers => layers.flatMap(l => l.children ? flatten(l.children) : [l]);
  const text = flatten(psd.children).filter(l => l.text);
  assert.deepEqual(text.map(l => l.text.text), [expected]);
  const layoutCache = !!document.extensions?.psdTextCache;
  if (name === 'Edited') assert.ok(!layoutCache, 'Stale Photoshop layout retained after edit');
  report.push({ name, app: client?.app, appVersion: client?.appVersion, build: client?.build,
    text: text[0].text.text, layoutCache, txt2: !!psd.engineData, degraded: result.data.degraded });
  writeFileSync(join(out, name + '.psd'), result.data.bytes);
}
writeFileSync(join(out, 'return.json'), JSON.stringify(report, null, 2));
console.log('Verified editable text in both returned archives. Check return.json for missing previews or layout.');
