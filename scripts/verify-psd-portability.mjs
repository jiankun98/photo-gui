// Offline delivery checks. With an output directory also emit Windows font
// controls and a .sketch handoff for native clients. Never install a font.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPsd } from 'ag-psd';
import { generate } from './independent-layout.mjs';
import { preflightPsdFonts, inspectPsdTextLayout } from '../packages/formats/psd/dist/index.js';
import { convertDesign } from '../packages/formats/convert/dist/index.js';
import { importSketch } from '../packages/formats/sketch/dist/index.js';
import { readFormatZip, writeFormatZip } from '../packages/formats/shared/dist/index.js';
const [out, fonts = 'C:/Windows/Fonts'] = process.argv.slice(2);
if (out) mkdirSync(out);
const save = (name, bytes) => { if (out) writeFileSync(join(out, name), bytes, { flag: 'wx' }); };
const metadata = bytes => readPsd(bytes, { skipThumbnail: true, skipCompositeImageData: true, skipLayerImageData: true });
const fixture = readFileSync(new URL('../tests/fixtures/RenderTest.ttf', import.meta.url));
const make = font => generate('FontProof', { width: 512, height: 180, background: 'white', layers: [
  { kind: 'text', name: 'Headline', x: 32, y: 119, size: 84, text: 'PSD', font: 'ArialMT', color: '183046' }
] }, () => font);
const missing = await make(fixture);
save('Absent.psd', missing);
const font = out ? readFileSync(join(fonts, 'arial.ttf')) : fixture;
const source = await make(font);
save('Original.psd', source);
const check = async (bytes, candidates, status) => {
  const result = await preflightPsdFonts(bytes, candidates);
  assert.equal(result.length, 1);
  assert.equal(result[0].status, status);
  return result[0];
};
const matched = await check(source, [font], 'matched');
await check(source, [font, font], 'ambiguous');
const absent = await check(missing, out ? [font] : [], 'missing');
// Change only the PSD declaration, preserving the actual installed font.
const altered = Buffer.from(source);
const version = Buffer.from(matched.version, 'utf16le').swap16();
const engine = Buffer.from(metadata(source).engineData, 'base64');
const start = altered.indexOf(engine);
assert.ok(start >= 0 && engine.includes(version));
for (let i = engine.indexOf(version); i >= 0; i = engine.indexOf(version, i + version.length))
  altered[start + i + version.length - 1] = version.at(-1) === 48 ? 49 : 48;
const changedVersion = await check(altered, [font], 'version-mismatch');
save('OtherVersion.psd', altered);
save('preflight.json', JSON.stringify({ matched, absent, changedVersion }, null, 2));

const sketch = await convertDesign(source, { from: 'psd', to: 'sketch' });
assert.ok(sketch.ok, JSON.stringify(sketch.errors));
save('Original.sketch', sketch.data.bytes);
const original = metadata(source);
for (const kind of ['Reserialized', 'Edited', 'NoCache', 'Partial', 'Corrupt']) {
  const { files } = readFormatZip(sketch.data.bytes);
  const path = [...files.keys()].find(k => k.startsWith('pages/'));
  const page = JSON.parse(new TextDecoder().decode(files.get(path)));
  const doc = JSON.parse(new TextDecoder().decode(files.get('document.json')));
  const encode = json => new TextEncoder().encode(JSON.stringify(json, null, 2));
  function rewrite(obj) {
    if (!obj || typeof obj !== 'object') return obj;
    if (Array.isArray(obj)) return obj.map(rewrite);
    if (kind === 'NoCache') delete obj.userInfo;
    if (kind === 'Edited' && obj._class === 'text') obj.attributedString.string = 'DSP';
    return Object.fromEntries(Object.entries(obj).reverse().map(([k,v]) => [k, rewrite(v)]));
  }
  files.set(path, encode(rewrite(page)));
  if (kind === 'NoCache') {
    delete doc.userInfo;
    files.set('document.json', encode(doc));
  }
  if (kind === 'NoCache' || kind === 'Partial') files.delete('user/psd-text.bin');
  if (kind === 'Corrupt') files.get('user/psd-text.bin')[0] ^= 1;
  const bytes = writeFormatZip(files);
  if (kind === 'Edited' || kind === 'Reserialized') save('Simulated-' + kind + '.sketch', bytes);
  const imported = await importSketch(bytes);
  assert.ok(imported.ok, JSON.stringify(imported.errors));
  const valid = kind === 'Reserialized';
  assert.equal(!!imported.data.document.extensions?.psdTextCache, valid);
  if (!valid && kind !== 'NoCache') assert.ok(imported.data.degraded.some(d => d.feature === 'text.sketch-layout'));
  const copy = await convertDesign(bytes, { from: 'sketch', to: 'psd' });
  assert.ok(copy.ok, JSON.stringify(copy.errors));
  const result = metadata(copy.data.bytes);
  const layer = result.children.find(l => l.text);
  assert.equal(layer.text.text, kind === 'Edited' ? 'DSP' : 'PSD');
  if (valid) {
    assert.equal(result.engineData, original.engineData);
    assert.equal(inspectPsdTextLayout(result).layers.length, 1);
    save('Reserialized.psd', copy.data.bytes);
  } else {
    assert.notEqual(result.engineData, original.engineData);
    if (kind === 'Edited' || kind === 'NoCache') {
      assert.ok(copy.data.degraded.some(d => d.feature === 'text.raster-preview'));
      const rebuilt = await convertDesign(bytes, { from: 'sketch', to: 'psd', generateTextLayout: true,
        resolveFontBytes: async () => font });
      assert.ok(rebuilt.ok, JSON.stringify(rebuilt.errors));
      assert.ok(rebuilt.data.degraded.some(d => d.strategy === 'point'));
      assert.equal(inspectPsdTextLayout(metadata(rebuilt.data.bytes)).layers[0].text, layer.text.text);
      const raster = readPsd(rebuilt.data.bytes, { useImageData: true, skipThumbnail: true });
      if (kind === 'Edited') assert.deepEqual(raster.children.find(l => l.text).text.transform,
        original.children.find(l => l.text).text.transform);
      assert.ok(raster.children.find(l => l.text).imageData.data.some((v, i) => i % 4 === 3 && v > 0));
    }
  }
}
console.log('Font inventory and five Sketch archive mutations passed');
