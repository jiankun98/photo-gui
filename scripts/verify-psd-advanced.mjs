// With no arguments run deterministic controls. With a directory, also
// process the independent, native Photoshop references from make-psd-advanced.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPsd, writePsdUint8Array, getLayerImageData, getLayerRealMaskImageData,
  getFilterEffectsMaskExtraImageData, getFilterEffectsMaskImageData } from 'ag-psd';
import { ensureReaderHooks } from '../packages/formats/psd/dist/importer.js';
import { editPsdChannels, listPsdChannels } from '../packages/formats/psd/dist/index.js';
import { encoded, mergedPlanes, setMerged } from '../packages/formats/psd/dist/icc-channels.js';
import { filterCache, maskedPreview } from '../packages/formats/psd/dist/smart-filter.js';
ensureReaderHooks();
const dir = process.argv[2];
const read = b => readPsd(b, { useRawData: true, skipThumbnail: true });
const load = name => readFileSync(join(dir, name + '.psd'));
const save = (name, bytes) => {
  if (dir) writeFileSync(join(dir, name + '.psd'), bytes, { flag: 'wx' });
};
function edit({ data }) {
  const peak = data instanceof Uint16Array ? 65535 : 255;
  for (let i = 0; i < data.length; i++) data[i] = peak - data[i];
}
function close(a, b, max = 0) {
  assert.equal(a.length, b.length);
  const index = a.findIndex((v, i) => !(Math.abs(v - b[i]) <= max));
  assert.equal(index, -1, 'Sample ' + index + ' got ' + a[index] + ', expected ' + b[index]);
}
const width = 512, height = 256;
function path(operation, points) {
  return { open: false, operation, fillRule: 'non-zero', knots: points.map(p =>
    ({ linked: false, points: p.length === 2 ? [...p, ...p, ...p] : p })) };
}
const box = (op, x, y, a, b) => path(op, [[x,y],[a,y],[a,b],[x,b]]);
const vectorMask = { paths: [box('combine', 32,24,480,232),
  path('subtract', [[156,60,194,60,232,60],[262,90,262,128,262,166],
    [232,196,194,196,156,196],[126,166,126,128,126,90]]),
  box('intersect', 64,0,512,216), box('exclude', 340,72,496,168)] };
for (const bits of [8, 16]) {
  const peak = bits === 16 ? 65535 : 255, Type = bits === 16 ? Uint16Array : Uint8ClampedArray;
  const image = fn => {
    const data = new Type(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      const v = fn(i % width, Math.floor(i / width));
      for (let c = 0; c < 4; c++) data[i * 4 + c] = Math.round(peak * v[c]);
    }
    return { width, height, data };
  };
  const gray = v => [v, v, v, 1];
  const fg = image(() => [1,0.26,0.05,1]), bg = image(() => [0.05,0.1,0.18,1]);
  function fixture(inverse) {
    const ramp = x => (inverse ? width-1-x : x) / (width-1);
    const real = image(x => gray(ramp(x)));
    // Analytic circle is an independent approximation to the cubic hole.
    const mask = image((x,y) => {
      const area = x >= 64 && x < 480 && y >= 24 && y < 216 && Math.hypot(x+0.5-194,y+0.5-128) > 68;
      const cut = x >= 340 && x < 496 && y >= 72 && y < 168;
      return gray(area !== cut ? ramp(x) : 0);
    });
    return writePsdUint8Array({ width, height, bitsPerChannel: bits, children: [
      { id: 1, name: 'Paper', imageData: bg },
      { id: 2, name: 'Compound', imageData: fg, vectorMask,
        mask: { fromVectorData: true, imageData: mask }, realMask: { imageData: real } }
    ] });
  }
  const name = 'Vector' + bits;
  const source = fixture(false), expected = fixture(true);
  const planes = await listPsdChannels(source);
  assert.equal(planes.filter(p => p.channel === 'mask').length, 1);
  const edits = [{ layerId: 2, channel: 'mask', edit }];
  const { bytes } = await editPsdChannels(source, { edits });
  const layer = read(bytes).children[1];
  close(getLayerRealMaskImageData(layer).data, getLayerRealMaskImageData(read(expected).children[1]).data);
  assert.deepEqual(layer.vectorMask, read(source).children[1].vectorMask);
  const preview = readPsd(bytes, { useImageData: true, skipLayerImageData: true }).imageData;
  const red = (x,y) => preview.data[(width*y+x)*4]/peak;
  assert.ok(red(100,128) > 0.78 && red(194,128) < 0.06 && red(345,128) < 0.06 && red(40,100) < 0.06);
  save(name+'-source', source);
  save(name+'-expected', expected);
  save(name+'-edited', bytes);
  save(name+'-preview', writePsdUint8Array({ width, height, bitsPerChannel: bits, imageData: preview,
    children: [{ name: 'Merged', imageData: preview }] }));
}
console.log('Compound cubic vector and raster mask PSD8/16 passed');

function planes(doc) {
  return mergedPlanes(doc).map(channel => getLayerImageData({ left: 0, top: 0, right: doc.width, bottom: doc.height,
    rawData: { colorMode: 3, bitsPerChannel: doc.bitsPerChannel, large: doc.rawCompositeDataInfo.large,
      channels: [{ ...channel, id: 0 }] } }).data.filter((_, i) => i % 4 === 0));
}
for (const bits of [8, 16]) {
  const Type = bits === 16 ? Uint16Array : Uint8Array, max = bits === 16 ? 65535 : 255;
  const inks = new Type(32).fill(12);
  const rawData = encoded({ bitsPerChannel: bits, large: false, colorMode: 4, channels: [] }, inks, 4);
  const name = 'Vermilion';
  const bytes = writePsdUint8Array({ width: 4, height: 2, bitsPerChannel: bits, colorMode: 4,
    userMask: { colorSpace: { r: 255, g: 0, b: 0 }, opacity: 0.5 },
    imageResources: { alphaChannelNames: [name, 'Saved'], alphaIdentifiers: [4,5],
      alphaChannelDisplayInfo: [{ kind: 'spot', opacity: 0.85, color: { r: 245, g: 80, b: 10 } },
        { kind: 'selected', opacity: 1, color: { r: 0, g: 0, b: 0 } }] },
    children: [{ id: 2, opacity: 0.5, left: 0, top: 0, right: 4, bottom: 2, rawData }] });
  const spot = Type.from([0,1,2,3,4,5,6,max]), saved = new Type(8).fill(73);
  const source = setMerged(bytes, inks, 4, false, undefined, [spot,saved]);
  const op = (await listPsdChannels(source)).find(p => p.channel === 'spot');
  assert.equal(op.spot, name);
  const spotOnly = (await editPsdChannels(source, { edits: [{ ...op, edit }] })).bytes;
  close(spotOnly.subarray(0, source.length - saved.byteLength * 2), source.subarray(0, source.length - saved.byteLength * 2));
  close(planes(read(spotOnly))[4], spot.map(v => max-v));
  for (const psb of [true,false]) {
    const d = read((await editPsdChannels(source, { psb, edits: [{ ...op, edit }, { layerId: 2, channel: 'cyan', edit }] })).bytes);
    assert.equal(d.channels, 7);
    assert.equal(d.rawCompositeDataInfo.globalAlpha, true);
    const channels = planes(d);
    close(channels[4], new Type(8).fill(Math.round(max*128/255)));
    close(channels[5], spot.map(v => max-v));
    close(channels[6], saved);
    assert.equal(d.imageResources.alphaChannelNames[1], name);
    assert.equal(d.imageResources.alphaChannelDisplayInfo[1].kind, 'spot');
  }
  await assert.rejects(editPsdChannels(source, { edits: [{ channel: 'spot', spot: 'Saved', edit }] }), /spot/);
}
const sample = { width: 3, height: 1, data: Uint16Array.from([0,0,0,65535,65535,0,0,65535,0,0,0,65535]) };
function filter(type) {
  return filterCache({ placedLayer: { filter: { enabled: true, list: [
    { type, opacity: 1, enabled: true, blendMode: 'normal', filter: { radius: { units: 'Pixels', value: 1 } } }
  ] } } }, sample).data;
}
assert.equal(filter('invert')[0], 65535);
assert.equal(filter('box blur')[4], 21845);
assert.ok(filter('gaussian blur')[4] > 21845);
assert.throws(() => filter('motion blur'), /Unsupported/);
// Ordered filters are noncommutative with per-filter blending. Disabled
// entries remain in the descriptor but have no effect on cached samples.
const invert = { type: 'invert', enabled: true, opacity: 1, blendMode: 'normal' };
const multiply = { ...invert, blendMode: 'multiply' };
const disabled = { type: 'motion blur', enabled: false, opacity: 1 };
const input = { width: 1, height: 1, data: Uint8ClampedArray.of(51,51,51,255) };
const run = list => filterCache({ placedLayer: { filter: { enabled: true, list } } }, input).data[0];
// Opaque 20% gray with an 80% gray filter result. Overlay and hard
// light have different outputs, so reversing the two inputs is visible.
for (const [blendMode, expected] of Object.entries({
  normal: 204, multiply: 41, screen: 214, darken: 51, lighten: 204,
  overlay: 82, 'hard light': 173, difference: 153, exclusion: 173
})) assert.equal(run([{ ...invert, blendMode }]), expected, blendMode);
assert.equal(run([multiply, disabled, invert]), 214);
assert.equal(run([invert, multiply]), 41);
assert.equal(run([{ ...invert, opacity: 0.5 }]), 128);
assert.throws(() => run([invert, { ...invert, blendMode: 'hue' }]), /blending/);
assert.throws(() => run(Array(33).fill(invert)), /Excessive/);
assert.equal(input.data[0], 51);
const record = { id: 'instance', depth: 8, left: 2, top: 3, right: 5, bottom: 4,
  channels: [0,1,2].map(() => ({ compressionMode: 0, data: Uint8Array.of(0,0,0) })).concat([undefined,undefined]),
  extra: { left: 3, top: 3, right: 4, bottom: 4, compressionMode: 0, data: Uint8Array.of(128) } };
const stack = { enabled: true, maskEnabled: true, maskExtendWithWhite: false, list: [invert] };
const masked = { left: 2, top: 3, right: 5, bottom: 4, placedLayer: { placed: 'instance', filter: stack },
  rawData: { colorMode: 3, bitsPerChannel: 8, large: false, channels: [0,1,2].map(id =>
    ({ id, compression: 0, data: Uint8Array.of(255,255,255) })) } };
const preview = () => maskedPreview({ filterEffectsMasks: [record], bitsPerChannel: 8 }, masked);
close(preview().imageData.data, [0,0,0,255,128,128,128,255,0,0,0,255]);
stack.maskExtendWithWhite = true;
close(preview().imageData.data, [255,255,255,255,128,128,128,255,255,255,255,255]);
stack.maskEnabled = false;
assert.equal(preview(), masked);
console.log('Smart filters, transparency, named spot and saved selection PSD/PSB passed');
if (dir) {
  save('Mask-source', load('Stack-source'));
  for (const name of ['CMYK8','CMYK16','Filter','Stack','Mask']) {
    const source = load(name+'-source'), target = read(load(name+'-expected'));
    const smart = !name.startsWith('CMYK');
    const edits = name === 'Mask' ? [{ layerId: 8, channel: 'filterMask', edit }] :
      smart ? [{ layerId: 8, embedded: [{ layerId: 23, channel: 'red', edit }] }] :
      [{ layerId: 2, channel: 'cyan', edit }, { channel: 'spot', spot: 'Vermilion', edit }];
    const { bytes } = await editPsdChannels(source, { edits });
    const result = read(bytes), ref = planes(target);
    if (!smart) {
      const spotOnly = read((await editPsdChannels(source, { edits: [edits[1]] })).bytes);
      const original = planes(read(source));
      planes(spotOnly).forEach((a, i) => close(a, i === 5 ? ref[i] : original[i]));
    }
    assert.equal(result.channels, target.channels);
    const max = { Filter: 12, Stack: 5, Mask: 1, CMYK8: 1, CMYK16: 2 }[name];
    planes(result).forEach((a, i) => close(a, ref[i], i === 5 ? 0 : max));
    if (smart) {
      if (name !== 'Filter') {
        assert.ok((await listPsdChannels(source)).some(p => p.layerId === 8 && p.channel === 'filterMask'));
        const mask = doc => getFilterEffectsMaskExtraImageData(doc.filterEffectsMasks[0]).data;
        assert.ok(mask(target).some(v => v > 0 && v < 65535));
        close(mask(result), mask(target));
        close(getLayerImageData(result.children[1]).data, getLayerImageData(target.children[1]).data, name === 'Mask' ? 0 : 10);
      }
      assert.deepEqual(result.children[1].placedLayer.filter, target.children[1].placedLayer.filter);
      close(getFilterEffectsMaskImageData(result.filterEffectsMasks[0]).data,
        getFilterEffectsMaskImageData(target.filterEffectsMasks[0]).data, 1);
    } else {
      assert.deepEqual(result.imageResources.alphaChannelDisplayInfo, target.imageResources.alphaChannelDisplayInfo);
      assert.deepEqual(result.imageResources.alphaIdentifiers, target.imageResources.alphaIdentifiers);
    }
    save(name+'-edited', bytes);
  }
}
