// Input directories from verify-psd-p3-live.ps1 -Create and make-psd-p3-type.mjs.
// Additional PSDs can be supplied for channel precision checks.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { readPsd } from 'ag-psd';
import { convertDesign } from '../packages/formats/convert/dist/index.js';
import { exportPsd, importPsd, inspectPsdTextLayout } from '../packages/formats/psd/dist/index.js';

const [, , master, type, out, ...controls] = process.argv;
assert.ok(out, 'Usage: node scripts/prepare-psd-p3.mjs master type fresh-output [control.psd ...]');
mkdirSync(out);
function write(name, bytes) {
  writeFileSync(join(out, name), bytes, { flag: 'wx' });
}
function metadata(bytes) {
  return readPsd(bytes, { useRawData: true, skipCompositeImageData: true, skipThumbnail: true, skipLinkedFilesData: true });
}
function layers(doc) {
  return (doc.children ?? []).flatMap(layer => layer.children ? layers(layer) : [layer]);
}
for (const name of ['Atlas', 'Path', 'Specimen']) {
  const fileName = name + '.psd';
  const source = readFileSync(join(name === 'Specimen' ? type : master, fileName));
  const original = metadata(source);
  const layout = inspectPsdTextLayout(original);
  const { document, assets } = (await importPsd(source, { fileName })).data;
  const copy = await exportPsd(document, { assets });
  assert.ok(copy.data.preservedOriginal && Buffer.from(copy.data.bytes).equals(source));
  write(name + '-source.psd', source);
  const sketch = await convertDesign(source, { fileName, to: 'sketch' });
  assert.ok(sketch.ok, JSON.stringify(sketch.errors));
  write(name + '.sketch', sketch.data.bytes);
  const viaSketch = await convertDesign(sketch.data.bytes, { fileName: name + '.sketch', to: 'psd' });
  const checks = [
    ['-sketch.psd', viaSketch],
    ['-out.psd', await exportPsd(document, { assets, preserveOriginal: false })],
    ['-out.psb', await exportPsd(document, { assets, preserveOriginal: false, fileName: name + '.psb' })]
  ];
  for (const [suffix, result] of checks) {
    assert.ok(result.ok, JSON.stringify(result.errors));
    assert.ok(!result.data.preservedOriginal);
    const psd = metadata(result.data.bytes);
    assert.ok(psd.engineData && psd.engineData === original.engineData, JSON.stringify(result.data.degraded));
    const rows = report => report.layers.map(({ nativeId, rawRef, ...rest }) => rest);
    assert.deepEqual(rows(inspectPsdTextLayout(psd)), rows(layout));
    for (const layer of layers(original).filter(l => l.text)) {
      const other = layers(psd).find(l => l.text?.index === layer.text.index);
      for (const field of ['shapeType', 'orientation', 'warp', 'textPath', 'boxBounds', 'styleRuns']) {
        assert.deepEqual(other.text[field], layer.text[field], name + ' ' + field);
      }
    }
    write(name + suffix, result.data.bytes);
    console.log(name + suffix, layout.layers.length, 'editable text layers verified');
  }
}
for (const path of controls) {
  const source = readFileSync(path), fileName = basename(path), name = fileName.replace(/\.psd$/i, '');
  const { document, assets } = (await importPsd(source, { fileName })).data;
  const original = metadata(source);
  write(name + '-source.psd', source);
  for (const ext of ['psd', 'psb']) {
    const output = await exportPsd(document, { assets, fileName: name + '.' + ext, preserveOriginal: false });
    assert.ok(output.ok, JSON.stringify(output.errors));
    let psd = metadata(output.data.bytes);
    // PSD and PSB encode RLE row sizes as 16 and 32 bits respectively.
    // Narrow again before checking every byte of the original streams.
    if (ext === 'psb' && layers(original).some(l => l.rawData?.channels.some(c => c.compression === 1))) {
      const large = await importPsd(output.data.bytes, { fileName: name + '.psb' });
      assert.ok(large.ok);
      const restored = await exportPsd(large.data.document, { assets: large.data.assets, fileName, preserveOriginal: false });
      assert.ok(restored.ok);
      psd = metadata(restored.data.bytes);
    }
    assert.deepEqual([psd.colorMode, psd.bitsPerChannel], [original.colorMode, original.bitsPerChannel]);
    let preserved = 0;
    for (const layer of layers(original)) {
      const other = layers(psd).find(l => l.id === layer.id);
      assert.ok(other && layer.rawData && other.rawData, layer.name);
      assert.deepEqual(other.rawData.channels, layer.rawData.channels, layer.name + ' native channels');
      preserved++;
    }
    write(name + '-out.' + ext, output.data.bytes);
    console.log(name + '.' + ext, preserved, 'layers with byte-identical channel streams');
  }
}
