import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readPsd, writePsdUint8Array } from 'ag-psd';
import { convertPsdIcc } from '../packages/formats/psd/dist/index.js';

const [profiles, out] = process.argv.slice(2);
mkdirSync(out);
const profile = name => readPsd(readFileSync(join(profiles, name + '.psd')), {
  skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true
}).imageResources.iccProfile;
const width = 768, height = 360;
function pixels(w, h, sample) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(sample(x, y), 4 * (y * w + x));
  return { width: w, height: h, data };
}
const imageData = pixels(width, height, (x, y) => [50 + x / 6, 100 + y / 4, 166, 255]);
const children = [{ name: 'Paper', imageData: { ...imageData, data: imageData.data.slice() } }];
for (const [index, blendMode] of ['normal', 'multiply', 'screen'].entries()) {
  const top = index * 120;
  const layer = pixels(width, 120, (x, y) => {
    const alpha = Math.floor(x / 3), ink = [200, 80, 58 + y];
    for (let c = 0; c < 3; c++) {
      const i = 4 * ((top + y) * width + x) + c;
      const bg = imageData.data[i], v = ink[c];
      const blend = index === 0 ? v : index === 1 ? v * bg / 255 : 255 - (255 - bg) * (255 - v) / 255;
      imageData.data[i] = bg + (blend - bg) * alpha / 255;
    }
    return [...ink, alpha];
  });
  children.push({ name: blendMode, top, left: 0, blendMode, imageData: layer });
}
const src = writePsdUint8Array({ width, height, imageData, children, imageResources: { iccProfile: profile('Atlas') } });
writeFileSync(join(out, 'Blend.psd'), src);
for (const name of ['Japan', 'Adobe']) {
  const { bytes } = await convertPsdIcc(src, { destination: profile(name), compensateBlends: true });
  writeFileSync(join(out, name + '.psd'), bytes);
}
