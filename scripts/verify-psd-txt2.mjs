// Build first. These offline checks neither start Photoshop nor write any PSD files.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readPsd, writePsdUint8Array } from 'ag-psd';
import { serializeEngineData } from 'ag-psd/dist/engineData.js';
import { inspectNativePsd } from '../packages/formats/psd/dist/native-delta.js';
import { importSketch } from '../packages/formats/sketch/dist/index.js';
import { convertDesign } from '../packages/formats/convert/dist/index.js';
import { readFormatZip, writeFormatZip } from '../packages/formats/shared/dist/index.js';
import { exportPsd, importPsd, inspectPsdTextLayout } from '../packages/formats/psd/dist/index.js';

const metadata = { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true, skipLinkedFilesData: true };
const encode = raw => Buffer.from(serializeEngineData(raw, true)).toString('base64');
// ag-psd writes explicit paragraph defaults; Photoshop files may omit them.
const paragraphDefaults = {
  justification: 'left', firstLineIndent: 0, startIndent: 0, endIndent: 0, spaceBefore: 0, spaceAfter: 0,
  autoHyphenate: true, hyphenatedWordSize: 6, preHyphen: 2, postHyphen: 2, consecutiveHyphens: 8, zone: 36,
  wordSpacing: [0.8, 1, 1.33], letterSpacing: [0, 0, 0], glyphSpacing: [1, 1, 1], autoLeading: 1.2,
  leadingType: 0, hanging: false, burasagari: false, kinsokuOrder: 0, everyLineComposer: false
};
const normalizedText = text => text.paragraphStyle
  ? { ...text, paragraphStyle: { ...paragraphDefaults, ...text.paragraphStyle } }
  : text;

// In-memory parser fixtures only. No glyph shaping or Photoshop compatibility implied.
function fixture() {
  const font = 'MicrosoftYaHei';
  const strings = ['重复', '重复', '中A\n文😀'];
  const raw = {
    98: { 0: 7 },
    0: {
      1: { 0: [{ 0: { 0: { 0: font } } }] },
      8: { 0: strings.map(() => ({ 0: { 2: { 6: [-1, -1] } } })) }
    },
    1: { 1: strings.map((text, index) => {
      const lines = text.split('\n');
      return {
        0: {
          0: lines.join('\r') + '\r',
          5: { 0: lines.map(line => ({ 1: line.length + 1 })) },
          6: { 0: [{ 0: { 0: { 6: { 0: 0, 1: 12, 8: 20 } } }, 1: text.length + 1 }] }
        },
        1: {
          0: [{ 0: index }],
          2: [{ 99: '/F', 10: index, 6: lines.map((_, line) => ({
            99: '/L', 6: [{ 99: '/G', ...(index === 2 ? { 21: { 0: [20 + line] } } : { 5: [10 + index] }) }]
          })) }]
        }
      };
    }) }
  };
  function layer(index) {
    const x = 4 + index * 8;
    return {
      id: 100 + index, name: 'same', left: x, top: 3,
      imageData: { width: 2, height: 2, data: new Uint8ClampedArray(16).fill(180 + index) },
      text: {
        index, text: strings[index], style: { font: { name: font }, fontSize: 12, tracking: 20 },
        shapeType: 'point', transform: index === 1 ? [0, 1, -1, 0, x, 3] : [1, 0, 0, 1, x, 3]
      }
    };
  }
  return { raw, psd: { width: 40, height: 30, children: [
    { id: 7, name: 'group', children: [layer(2), layer(0)] }, layer(1)
  ], engineData: encode(raw) } };
}

async function load(bytes) {
  const imported = await importPsd(bytes, { fileName: 'sample.psd' });
  assert.ok(imported.ok, JSON.stringify(imported.errors));
  return imported.data;
}

async function write({ document, assets }, enabled = true) {
  const result = await exportPsd(document, { assets, ...(enabled ? { preserveNativeTextLayout: true } : { generateTextLayout: false }) });
  assert.ok(result.ok, JSON.stringify(result.errors));
  const { bytes, degraded } = result.data;
  assert.ok(!degraded.some(d => d.feature === 'text.generated-layout'));
  return { bytes, psd: readPsd(bytes, metadata), reason: degraded.find(d => d.feature === 'text.native-layout')?.message };
}

function pixels(bytes) {
  const psd = readPsd(bytes, { ...metadata, skipLayerImageData: false, useImageData: true });
  const layers = new Map();
  function collect(layer) {
    if (layer.text) layers.set(layer.id, { text: normalizedText(layer.text), image: layer.imageData, x: layer.left, y: layer.top });
    layer.children?.forEach(collect);
  }
  collect(psd);
  return layers;
}

async function fallback(data) {
  const normal = await write(data, false);
  assert.equal(normal.reason, undefined);
  assert.equal(normal.psd.engineData, undefined);
  const actual = await write(data);
  assert.ok(actual.reason);
  assert.equal(actual.psd.engineData, undefined);
  assert.deepEqual(actual.bytes, normal.bytes, 'fallback leaked partial native data');
}

async function regression() {
  const { psd, raw } = fixture();
  const source = writePsdUint8Array(psd);
  const original = readPsd(source, metadata);
  const report = inspectPsdTextLayout(original);
  assert.deepEqual(report.layers.map(l => l.index), [2, 0, 1]);
  assert.deepEqual(report.layers[0].glyphLines, [[20], [21]]);
  assert.deepEqual(report.layers[0].paragraphs, [3, 4]);
  const blank = structuredClone(original);
  blank.children.unshift({ id: 932, name: 'Blank', hidden: true });
  const withBlank = await write(await load(writePsdUint8Array(blank)));
  assert.equal(withBlank.psd.children[0].id, 932);
  assert.equal(withBlank.psd.children[0].hidden, true);
  assert.deepEqual(inspectPsdTextLayout(withBlank.psd), inspectPsdTextLayout(blank));
  // Native Photoshop 2026 files can have independent editor and frame orders.
  const reordered = structuredClone(raw);
  reordered[98][0] = 13;
  for (const [i, editor] of reordered[1][1].entries()) {
    const frame = (i + 1) % 3;
    editor[1][0][0][0] = frame;
    editor[1][2][0][10] = frame;
  }
  const modern = inspectPsdTextLayout({ ...original, engineData: encode(reordered) });
  assert.deepEqual(modern.layers.map(l => [l.index, l.frameIndex]), [[2, 0], [0, 1], [1, 2]]);
  reordered[1][1][0][1][0][0][0] = 0;
  reordered[1][1][0][1][2][0][10] = 0;
  assert.throws(() => inspectPsdTextLayout({ ...original, engineData: encode(reordered) }), /Invalid Txt2 frame/);
  assert.throws(() => inspectPsdTextLayout({}), /Missing document Txt2/);
  for (const [edit, pattern] of [
    [r => r[1][1][0][0][0] = '错误\r', /text mismatch/],
    [r => r[1][1][0][0][6][0][0][1]++, /run lengths/],
    [r => r[1][1][0][0][6][0][0][0][0][5] = 42, /Unknown Txt2 style/],
    [r => r[1][1][0][0][6][0][0][0][0][6][0] = 2, /Unknown Txt2 font/],
    [r => r[1][1][0][0][6][0][0][0][0][6][1] = 13, /font size mismatch/],
    [r => r[1][1][0][0][6][0][0][0][0][6][8] = 10000, /tracking mismatch/],
    [r => r[0][1][0][0][0][0][0] = 'Different', /font mismatch/],
    [r => r[1][1][0][1][2][0][10] = 1, /frame mismatch/],
    [r => r[1][1][0][1][2][0][6] = [], /Incomplete Txt2/],
    [r => r[98][0] = 1234, /version/]
  ]) {
    const invalid = structuredClone(raw);
    edit(invalid);
    assert.throws(() => inspectPsdTextLayout({ ...original, engineData: encode(invalid) }), pattern);
  }
  const duplicate = structuredClone(original);
  duplicate.children[1].text.index = 0;
  assert.throws(() => inspectPsdTextLayout(duplicate), /duplicate/);
  const swapped = structuredClone(original);
  swapped.children[0].children[0].text.index = 1;
  swapped.children[1].text.index = 2;
  assert.throws(() => inspectPsdTextLayout(swapped), /text mismatch/);

  const vertical = structuredClone(raw);
  const glyph = vertical[1][1][0][1][2][0][6][0][6][0];
  glyph[21] = { 0: [10], 1: [6], 2: [0, 12], 5: 3 };
  const v = structuredClone(psd);
  v.children[0].children[1].text.orientation = 'vertical';
  v.engineData = encode(vertical);
  const verticalBytes = writePsdUint8Array(v);
  const verticalCopy = await write(await load(verticalBytes));
  assert.equal(verticalCopy.psd.engineData, v.engineData);
  assert.equal(verticalCopy.psd.children[0].children[1].text.orientation, 'vertical');
  glyph[21][2] = [0];
  assert.throws(() => inspectPsdTextLayout({ ...v, engineData: encode(vertical) }), /glyph positions/);
  const sketch = await convertDesign(verticalBytes, { from: 'psd', to: 'sketch' });
  assert.ok(sketch.ok);
  const back = await convertDesign(sketch.data.bytes, { from: 'sketch', to: 'psd' });
  assert.ok(back.ok, JSON.stringify(back.errors));
  assert.equal(readPsd(back.data.bytes, metadata).engineData, v.engineData);
  const imported = await importSketch(sketch.data.bytes);
  assert.ok(imported.ok && imported.data.document.extensions?.psdTextCache);
  const { document: changedPreview, assets } = imported.data;
  const images = changedPreview.assets.images;
  assert.ok(images.length > 1);
  images[0].sha256 = images[1].sha256;
  const replaced = await exportPsd(changedPreview, { assets });
  assert.ok(replaced.ok);
  assert.equal(readPsd(replaced.data.bytes, metadata).engineData, undefined);
  const files = readFormatZip(sketch.data.bytes).files;
  const page = [...files.keys()].find(k => k.startsWith('pages/'));
  const changed = new TextDecoder().decode(files.get(page)).replace('"string":"重复"', '"string":"更新"');
  assert.ok(changed.includes('更新'));
  files.set(page, new TextEncoder().encode(changed));
  const stale = await convertDesign(writeFormatZip(files), { from: 'sketch', to: 'psd' });
  assert.ok(stale.ok);
  assert.equal(readPsd(stale.data.bytes, metadata).engineData, undefined);

  const data = await load(source);
  const layers = data.document.pages[0].children[0].children;
  layers[0].children.reverse();
  layers.reverse();
  const copy = await write(data);
  assert.equal(copy.reason, undefined);
  assert.equal(copy.psd.engineData, original.engineData);
  assert.deepEqual(inspectPsdTextLayout(copy.psd).layers.map(l => l.index), [1, 0, 2]);
  assert.deepEqual(pixels(copy.bytes), pixels(source));
  const automatic = await exportPsd(data.document, { assets: data.assets });
  assert.ok(automatic.ok, JSON.stringify(automatic.errors));
  assert.equal(automatic.data.preservedOriginal, undefined);
  assert.equal(readPsd(automatic.data.bytes, metadata).engineData, original.engineData);
  assert.ok(automatic.data.nativeDelta);
  const before = inspectNativePsd(source);
  const after = inspectNativePsd(automatic.data.bytes);
  for (const id of [100, 101, 102]) {
    const oldLayer = before.records.find(record => record.lyId === id);
    const newLayer = after.records.find(record => record.lyId === id);
    assert.ok(oldLayer && newLayer);
    assert.deepEqual(newLayer.recordBytes, oldLayer.recordBytes, 'unchanged Txt2 must preserve native TySh');
    assert.deepEqual(newLayer.channels, oldLayer.channels);
  }
  for (const edit of [
    node => node.text.runs[0].text += '!',
    node => node.text.runs[0].style.fontFamily = 'Different',
    node => node.frame.x++,
    node => node.transform = { rotation: 30 },
    node => node.source.nativeId = '100',
    node => node.source.dirty = true,
    node => delete node.text.preview,
    (node, doc) => node.text.preview.assetId = doc.pages[0].children[0].children[0].text.preview.assetId,
    (_, doc) => doc.pages[0].children[0].children.pop(),
    (_, doc) => doc.source.sha256 = '0'.repeat(64)
  ]) {
    const doc = structuredClone(data.document);
    edit(doc.pages[0].children[0].children[1].children[1], doc);
    await fallback({ ...data, document: doc });
  }
  await fallback(await load(writePsdUint8Array({ ...psd, engineData: undefined })));
  // Photoshop can keep TySh and Txt2 with zero-sized, uncached text layers.
  const empty = structuredClone(psd);
  delete empty.children[1].imageData;
  empty.children[1].left = empty.children[1].top = 0;
  const uncachedBytes = writePsdUint8Array(empty);
  const uncached = await load(uncachedBytes);
  const uncachedCopy = await write(uncached);
  assert.equal(uncachedCopy.reason, undefined);
  assert.equal(uncachedCopy.psd.engineData, original.engineData);
  assert.deepEqual(pixels(uncachedCopy.bytes), pixels(uncachedBytes));
  for (const edit of [
    n => n.text.runs[0].text += '!',
    n => n.text.runs[0].style.fontFamily = 'Replaced',
    n => n.text.runs[0].style.fontSize++,
    n => n.frame.x++,
    n => n.transform = { rotation: 30 },
    n => n.source.dirty = true
  ]) {
    const doc = structuredClone(uncached.document);
    edit(doc.pages[0].children[0].children[1]);
    await fallback({ ...uncached, document: doc });
  }
  console.log('Txt2 mapping, reordering, pixel comparison and fallback checks passed');
}

async function verifySample(file) {
  const bytes = readFileSync(file);
  const psd = readPsd(bytes, metadata);
  const report = inspectPsdTextLayout(psd);
  const data = await load(bytes);
  const output = await write(data);
  if (output.reason) {
    assert.equal(output.psd.engineData, undefined);
    await fallback(data);
    console.log(file, report.layers.length, output.reason);
    return false;
  }
  assert.equal(output.psd.engineData, psd.engineData);
  assert.deepEqual(inspectPsdTextLayout(output.psd), report);
  assert.deepEqual(pixels(output.bytes), pixels(bytes));
  console.log(file, report.layers.length, 'native text and pixels preserved');
  return true;
}

const args = process.argv.slice(2);
if (args[0] === '--inspect') {
  assert.equal(args.length, 2, 'Usage: --inspect file.psd');
  console.log(JSON.stringify(inspectPsdTextLayout(readPsd(readFileSync(args[1]), metadata)), null, 2));
} else {
  const strict = args[0] === '--strict';
  if (strict) {
    args.shift();
    assert.ok(args.length, '--strict requires at least one PSD sample');
  }
  await regression();
  let preserved = 0;
  for (const file of args) if (await verifySample(file)) preserved++;
  if (args.length) console.log('Preserved ' + preserved + '/' + args.length + ' native documents');
  if (strict) assert.equal(preserved, args.length, 'Native layout fallback during strict regression');
}
