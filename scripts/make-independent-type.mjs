// Create UDD from the same JSON controls as Photoshop, with no PSD inputs.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPsd, initializeCanvas } from 'ag-psd';
import { generate } from './independent-layout.mjs';
import { inspectPsdTextLayout } from '../packages/formats/psd/dist/index.js';

initializeCanvas(() => { throw Error('No canvas'); },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));
const [, , out, fonts = 'C:/Windows/Fonts'] = process.argv;
mkdirSync(out);
for (const name of ['Path', 'Atlas', 'Bilingual', 'Harbour']) {
  const spec = JSON.parse(readFileSync(new URL('./fixtures/' + name.toLowerCase() + '.layout.json', import.meta.url)));
  const bytes = await generate(name, spec, file => readFileSync(join(fonts, file)));
  const psd = readPsd(bytes, { skipThumbnail: true, skipCompositeImageData: true, useImageData: true });
  const report = inspectPsdTextLayout(psd);
  assert.equal(report.layers.length, spec.layers.filter(l => l.kind === 'text').length);
  if (name === 'Harbour' || name === 'Atlas') {
    const vertical = psd.children.find(l => l.text?.orientation === 'vertical');
    assert.equal(vertical.text.antiAlias, 'crisp');
    assert.match(Buffer.from(psd.engineData, 'base64').toString('latin1'), /\/99 \/F \/0 << \/1 90 >>/);
  }
  for (const l of psd.children.filter(l => l.text)) {
    assert.ok(l.imageData?.data.some((v, i) => i % 4 === 3 && v), l.name);
    console.log(l.name, l.left, l.top, l.right, l.bottom, report.layers.find(r => r.name === l.name).glyphLines.map(g => g.length));
  }
  writeFileSync(join(out, name + '.psd'), bytes);
  writeFileSync(join(out, name + '.json'), JSON.stringify(report, null, 2));
}
