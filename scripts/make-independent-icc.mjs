import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { readPsd } from 'ag-psd';
import { convertPsdIcc, inspectPsdTextLayout } from '../packages/formats/psd/dist/index.js';

const [, , refs, controls, out] = process.argv;
mkdirSync(out);
const read = b => readPsd(b, { skipThumbnail: true, skipCompositeImageData: true, skipLayerImageData: true });
const profile = name => read(readFileSync(join(refs, name + '.psd'))).imageResources.iccProfile;
const srgb = profile('Atlas'), adobe = profile('Adobe'), japan = profile('Japan');
const atlas = readFileSync(join(refs, 'Atlas.psd'));
const cmyk = readFileSync(join(controls, 'native-cmyk.psd'));
const hi = readFileSync(join(controls, 'native-16bit.psd'));
const docs = {};
for (const [name, input, destination] of [
  ['Japan', atlas, japan], ['Adobe', atlas, adobe], ['sRGB', cmyk, srgb], ['Adobe16', hi, adobe],
  ['back', null, srgb], ['flatJapan', atlas, japan], ['flatAdobe', atlas, adobe],
  ['flatRGB', cmyk, srgb], ['flat16', hi, adobe]
]) {
  const src = input ?? docs.Japan, flatten = name.startsWith('flat');
  const { bytes, textLayers, convertedLayers } = await convertPsdIcc(src, { destination, flatten, compensateTextEdges: name === 'Japan', refineInks: destination === japan });
  const psd = read(bytes), original = read(src);
  assert.equal(psd.bitsPerChannel, original.bitsPerChannel);
  assert.ok(Buffer.from(psd.imageResources.iccProfile).equals(destination));
  if (!flatten) {
    assert.deepEqual(inspectPsdTextLayout(psd), inspectPsdTextLayout(original));
    assert.equal(psd.children.length, original.children.length);
  } else assert.equal(textLayers, 0);
  docs[name] = bytes;
  writeFileSync(join(out, name + '.psd'), bytes);
  console.log(name, psd.colorMode, psd.bitsPerChannel, textLayers, convertedLayers);
}
