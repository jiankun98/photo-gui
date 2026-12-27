// Rebuild both containers and compare against independently generated document
// planes. Pass a fresh output directory for the full Photoshop controls.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPsd, writePsdUint8Array, getLayerImageData, getLayerMaskImageData } from 'ag-psd';
import { editPsdChannels, importPsd, exportPsd } from '../packages/formats/psd/dist/index.js';
import { encoded, samples, merged, setMerged } from '../packages/formats/psd/dist/icc-channels.js';
const [out, japan] = process.argv.slice(2);
if (out) mkdirSync(out);
const width = out ? 1024 : 65, height = out ? 192 : 12, count = width * height;
const read = bytes => readPsd(bytes, { useRawData: true, skipThumbnail: true });
const save = (name, bytes, psb = false) => {
  if (out) writeFileSync(join(out, name + (psb ? '.psb' : '.psd')), bytes, { flag: 'wx' });
};
function equal(actual, expected, epsilon = 0) {
  assert.equal(actual.length, expected.length);
  const i = actual.findIndex((v, i) => !(Math.abs(v - expected[i]) <= epsilon));
  assert.equal(i, -1, 'Sample ' + i + ' actual ' + actual[i] + ' expected ' + expected[i]);
}
const id = '20953ddb-9391-11ec-b4f1-c15674f50bc4';
for (const bits of [16, 32]) {
  const Type = bits === 16 ? Uint16Array : Float32Array, peak = bits === 16 ? 65535 : 1;
  const scale = v => bits === 16 ? Math.round(v * peak) : Math.fround(v);
  const make = fn => {
    const data = new Type(count * 4);
    for (let i = 0; i < count; i++) data.set(fn((i % width) / (width - 1), Math.floor(i / width) / (height - 1)).map(scale), 4 * i);
    return { width, height, data };
  };
  const bg = make(() => [0.2, 0.4, 0.6, 1]), clip = make(() => [0.8, 0.5, 1, 1]);
  const raster = make((x, y) => [x, y, 0.7, 1]), mask = make((x, y) => [y, y, y, 1]);
  const end = bits === 32 ? 1.25 : 65535;
  const rgb = make((x, y) => [bits === 32 ? 1.25 - x : 1 - x, y, 0.7, 1]);
  const alpha = make((x, y) => [1 - y, 1 - y, 1 - y, 1]);
  function build(pixels, coverage) {
    const data = new Type(count * 4);
    for (let i = 0; i < count; i++) {
      const p = 4 * i, a = coverage.data[p] / peak * (160 / 255);
      for (let c = p; c < p + 3; c++) {
        const mixed = pixels.data[c] * clip.data[c] / peak;
        data[c] = scale((mixed * a + bg.data[c] * (1 - a)) / peak);
      }
      data[p + 3] = peak;
    }
    const imageData = { width, height, data };
    const bytes = writePsdUint8Array({ width, height, colorMode: 3, bitsPerChannel: bits, imageData, children: [
      { name: 'Paper', id: 4, imageData: bg },
      { name: 'Group', id: 5, opacity: 160 / 255, blendMode: 'normal', children: [
        { name: 'Gradient', id: 7, imageData: pixels, mask: { imageData: coverage, defaultColor: 0 } },
        { name: 'Clip', id: 8, imageData: clip, clipping: true, blendMode: 'multiply' }
      ] }
    ] });
    return { bytes, data };
  }
  const source = build(raster, mask).bytes, expected = build(rgb, alpha);
  const name = 'RGB' + bits;
  save(name + '-source', source);
  save(name + '-expected', expected.bytes);
  const invert = max => ({ data }) => { for (let i = 0; i < data.length; i++) data[i] = max - data[i]; };
  const edits = [{ layerId: 7, channel: 'red', edit: invert(end) }, { layerId: 7, channel: 'mask', edit: invert(peak) }];
  const base = read(source).children[1].children[0];
  for (const psb of [false, true]) {
    const result = await editPsdChannels(source, { edits, psb });
    assert.deepEqual(result.warnings, []);
    const doc = read(result.bytes);
    const [layer, clipped] = doc.children[1].children;
    assert.equal(clipped.clipping, true);
    assert.equal(clipped.blendMode, 'multiply');
    assert.equal(doc.children[1].opacity, 160 / 255);
    equal(getLayerImageData(layer).data, rgb.data, bits === 16 ? 1 : 2e-7);
    equal(getLayerMaskImageData(layer).data, alpha.data, bits === 16 ? 1 : 2e-7);
    for (const c of base.rawData.channels.filter(c => ![0, -2].includes(c.id)))
      assert.deepEqual(layer.rawData.channels.find(v => v.id === c.id).data, c.data);
    const rendered = readPsd(result.bytes, { useImageData: true, skipThumbnail: true, skipLayerImageData: true });
    equal(rendered.imageData.data, expected.data, bits === 16 ? 2 : 3e-7);
    save(name + (psb ? '-large' : '-edited'), result.bytes, psb);
  }
  for (const [single, unchanged] of [[edits[0], -2], [edits[1], 0]]) {
    const result = await editPsdChannels(source, { edits: [single] });
    const untouched = l => l.rawData.channels.find(c => c.id === unchanged);
    assert.deepEqual(untouched(read(result.bytes).children[1].children[0]), untouched(base));
  }
  const udd = (await importPsd(source, { fileName: name + '.psd' })).data;
  const exported = await exportPsd(udd.document, { assets: udd.assets, highDepthEdits: new Map([[7, ({ data }) => {
    for (let i = 0; i < data.length; i += 4) data[i] = end - data[i];
  }]]) });
  assert.ok(exported.ok, JSON.stringify(exported.errors));
  const masked = read(exported.data.bytes).children[1].children[0];
  equal(getLayerMaskImageData(masked).data, mask.data);
  equal(getLayerImageData(masked).data, rgb.data, bits === 16 ? 1 : 2e-7);
  await assert.rejects(editPsdChannels(source, { edits: [{ ...edits[0], channel: 'cyan' }] }), /mode/);
  await assert.rejects(editPsdChannels(source, { edits: [{ ...edits[0], edit: async () => {} }] }), /synchronous/);
  if (bits === 32) await assert.rejects(editPsdChannels(source, { edits: [
    { ...edits[1], edit: ({ data }) => { data[0] = 1.1; } }
  ] }), /Invalid native/);
  console.log(name, 'mask, color, clipped multiply, group opacity and composite passed');
  if (bits !== 16) continue;
  const object = pixels => writePsdUint8Array({ width, height, colorMode: 3, bitsPerChannel: bits,
    imageData: pixels, children: [{ id: 23, name: 'Artwork', imageData: pixels }] }, { psb: true });
  const smart = (pixels, external = false) => writePsdUint8Array({
    width, height, colorMode: 3, bitsPerChannel: bits, imageData: pixels,
    linkedFiles: [{ id, name: 'Artwork.psb', type: '8BPB', ...(external ?
      { linkedFile: { fileSize: 1, name: 'Artwork.psb', fullPath: 'file:///missing/Artwork.psb',
        originalPath: '/missing/Artwork.psb', relativePath: 'Artwork.psb' } } : { data: object(pixels) }) }],
    children: [{ id: 7, name: 'Base', imageData: bg },
      { id: 8, name: 'Smart', imageData: pixels, placedLayer: { id, external, type: 'raster', width, height,
        transform: [0, 0, width, 0, width, height, 0, height] } }]
  });
  const operations = [{ layerId: 8, embedded: [{ ...edits[0], layerId: 23 }] }];
  const original = smart(raster);
  const output = await editPsdChannels(original, { edits: operations });
  const result = read(output.bytes);
  equal(getLayerImageData(result.children[1]).data, rgb.data, 1);
  equal(getLayerImageData(read(result.linkedFiles[0].data).children[0]).data, rgb.data, 1);
  save('Smart-source', original);
  save('Smart-expected', smart(rgb));
  save('Smart-edited', output.bytes);
  // Rotate clockwise and stretch the object's original Y axis twofold.
  // Construct the oracle directly by walking source rows in reverse order.
  const turn = pixels => {
    const w = height * 2, h = width, data = new Type(w * h * 4);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const row = height - 1 - Math.floor(i / 2);
      const neighbor = Math.max(0, Math.min(height - 1, row + (i % 2 ? -1 : 1)));
      for (let c = 0; c < 4; c++) data[(j * w + i) * 4 + c] = Math.round(
        (3 * pixels.data[(row * width + j) * 4 + c] + pixels.data[(neighbor * width + j) * 4 + c]) / 4);
    }
    const imageData = { width: w, height: h, data };
    return writePsdUint8Array({ width: w, height: h, bitsPerChannel: bits, imageData,
      linkedFiles: [{ id, name: 'Artwork.psb', type: '8BPB', data: object(pixels) }],
      children: [{ id: 7, name: 'Paper', imageData: { width: w, height: h, data: new Type(data.length).fill(peak) } },
        { id: 8, name: 'Rotated', imageData, placedLayer: { id, type: 'raster', width, height,
          transform: [w, 0, w, h, 0, h, 0, 0] } }] });
  };
  const rotated = turn(raster), target = turn(rgb);
  const turnEdit = await editPsdChannels(rotated, { edits: operations });
  equal(getLayerImageData(read(turnEdit.bytes).children[1]).data, getLayerImageData(read(target).children[1]).data, 1);
  save('Turn-source', rotated);
  save('Turn-expected', target);
  save('Turn-edited', turnEdit.bytes);
  // Trapezoid whose top edge is half the width of the bottom edge.
  // Invert each scanline analytically, independently of the projective solver.
  function trapezoid(pixels) {
    const data = new Type(count * 4);
    for (let i = 0; i < count; i++) {
      const y = (Math.floor(i / width) + 0.5) / height;
      const u = ((i % width + 0.5) / width - (1 - y) / 4) * 2 / (1 + y);
      if (u < 0 || u >= 1) continue;
      const x0 = Math.max(0, Math.min(width - 1, u * width - 0.5));
      const y0 = Math.max(0, Math.min(height - 1, 2 * y / (1 + y) * height - 0.5));
      const lerp = (p, delta, v) => pixels.data[p] * (1 - v) + (v ? pixels.data[p + delta] * v : 0);
      data.set([Math.round(lerp(Math.floor(x0) * 4, 4, x0 % 1)),
        Math.round(lerp(Math.floor(y0) * width * 4 + 1, 4 * width, y0 % 1)), pixels.data[2], peak], 4 * i);
    }
    const doc = read(smart(pixels));
    const l = doc.children[1];
    delete l.rawData;
    l.imageData = { width, height, data };
    l.placedLayer.nonAffineTransform = [width / 4, 0, width * 0.75, 0, width, height, 0, height];
    return writePsdUint8Array(doc);
  }
  const project = trapezoid(raster), warped = trapezoid(rgb);
  const projectEdit = await editPsdChannels(project, { edits: operations });
  equal(getLayerImageData(read(projectEdit.bytes).children[1]).data, getLayerImageData(read(warped).children[1]).data, 1);
  save('Project-source', project);
  save('Project-expected', warped);
  save('Project-edited', projectEdit.bytes);
  const shared = read(original);
  const twin = shared.children[1];
  shared.children.push({ ...twin, id: 9, name: 'Mirror', placedLayer: { ...twin.placedLayer,
    transform: [width, 0, 0, 0, 0, height, width, height] } });
  const sharedEdit = read((await editPsdChannels(writePsdUint8Array(shared), { edits: operations })).bytes);
  equal(getLayerImageData(sharedEdit.children[1]).data, rgb.data, 1);
  equal(getLayerImageData(sharedEdit.children[2]).data, raster.data, 1);
  shared.children[2].placedLayer.transform[4] = width;
  await assert.rejects(editPsdChannels(writePsdUint8Array(shared), { edits: operations }), /rectangular|perspective/);

  // Compare the stored preview against a known Gaussian step, and the
  // editable layer against a separately created Photoshop control.
  const paper = make(() => [0, 0, 0, 1]), white = make(() => [1, 1, 1, 1]);
  const soft = (reverse, wide = false) => writePsdUint8Array({ width, height, bitsPerChannel: bits, imageData: paper, children: [
    { id: 4, name: 'Paper', imageData: paper },
    { id: 7, name: 'Feather', imageData: white, blendMode: 'difference',
      effects: wide ? { solidFill: [{ enabled: true, blendMode: 'normal', opacity: 1, color: { r: 220, g: 65, b: 23 } }] } : undefined,
      mask: { defaultColor: 0, userMaskFeather: wide ? 150 : 8, imageData: make(x => {
        const value = Number((x < 0.5) === reverse);
        return [value, value, value, 1];
      }) } }
  ] });
  const sharp = soft(true);
  const blurred = await editPsdChannels(sharp, { edits: [edits[1]] });
  assert.match(blurred.warnings.join(' '), /Approximate merged preview/);
  const preview = readPsd(blurred.bytes, { useImageData: true, skipLayerImageData: true }).imageData;
  const center = Math.floor(width / 2);
  assert.ok(Math.abs(preview.data[4 * center] / peak - 0.525) < 0.005);
  assert.ok(Math.abs(preview.data[4 * (center - 8)] / peak - 0.173) < 0.01);
  save('Feather-source', sharp);
  save('Feather-expected', soft(false));
  save('Feather-edited', blurred.bytes);
  save('Feather-preview', writePsdUint8Array({ width, height, bitsPerChannel: bits, imageData: preview,
    children: [{ name: 'Merged', imageData: preview }] }));
  const wide = soft(true, true);
  const wideEdit = await editPsdChannels(wide, { edits: [edits[1]] });
  const smooth = readPsd(wideEdit.bytes, { useImageData: true, skipLayerImageData: true }).imageData;
  assert.ok(smooth.data[4 * center] > smooth.data[4 * center + 1] * 3);
  assert.ok(Math.abs(smooth.data[4 * center] / peak - 0.43) < 0.02);
  save('Wide-source', wide);
  save('Wide-expected', soft(false, true));
  save('Wide-edited', wideEdit.bytes);
  save('Wide-preview', writePsdUint8Array({ width, height, bitsPerChannel: bits, imageData: smooth,
    children: [{ name: 'Preview', imageData: smooth }] }));
  const external = smart(raster, true);
  const linked = await editPsdChannels(external, { edits: [edits[0]], availableLinks: new Set() });
  assert.match(linked.warnings.join(' '), /Missing external link/);
  assert.deepEqual(read(linked.bytes).linkedFiles[0].linkedFile, read(external).linkedFiles[0].linkedFile);
  await assert.rejects(editPsdChannels(external, { edits: operations }), /embedded/);
  console.log('Embedded PSB content, instance cache and missing external link passed');
}

for (const bits of [8, 16]) {
  const Type = bits === 8 ? Uint8Array : Uint16Array, peak = bits === 8 ? 255 : 65535;
  const inks = Type.from({ length: count * 4 }, (_, i) => Math.round(peak * [
    (i / 4 % width) / width, 0.27, 0.02, Math.floor(i / 4 / width) / height * 0.4
  ][i % 4]));
  const expected = inks.map((v, i) => i % 4 ? v : peak - v);
  function make(data) {
    const rawData = encoded({ bitsPerChannel: bits, colorMode: 4, large: false, channels: [] }, data, 4);
    const bytes = writePsdUint8Array({ width, height, colorMode: 4, bitsPerChannel: bits,
      imageResources: japan ? { iccProfile: read(readFileSync(japan)).imageResources.iccProfile } : undefined,
      children: [{ id: 9, name: 'Plates', rawData, left: 0, top: 0, right: width, bottom: height }] });
    return setMerged(bytes, data, 4, false);
  }
  const source = make(inks), name = 'CMYK' + bits;
  save(name + '-source', source);
  save(name + '-expected', make(expected));
  for (const psb of [false, true]) {
    const { bytes } = await editPsdChannels(source, { psb, edits: [{ layerId: 9, channel: 'cyan',
      edit({ data }) { for (let i = 0; i < data.length; i++) data[i] = peak - data[i]; } }] });
    const doc = read(bytes), raw = doc.children[0].rawData;
    equal(samples(raw, width, height), expected);
    equal(merged(doc), expected);
    for (const c of raw.channels.filter(c => c.id !== 0))
      assert.deepEqual(c.data, read(source).children[0].rawData.channels.find(v => v.id === c.id).data);
    save(name + (psb ? '-large' : '-edited'), bytes, psb);
  }
  console.log(name, 'PSD/PSB independent cyan edit, M/Y/K byte-identical');
}
