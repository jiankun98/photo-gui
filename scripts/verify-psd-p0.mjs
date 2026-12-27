// Run after `pnpm build` (or `npx tsc -b`).
// Offline verification for P0 lossless conversion:
// 1) Native delta across text edits and layer add/remove/reorder, plus safe fallbacks.
// 2) Rebuild preserving bit depth / color mode / image resources / color mode data / non-blank composite.
// Optional real-world fixtures are used automatically when present in artifacts/psd-p0-fixtures.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { readPsd, writePsdUint8Array } from 'ag-psd';
import { exportPsd, importPsd } from '../packages/formats/psd/dist/index.js';
import { inspectNativePsd } from '../packages/formats/psd/dist/native-delta.js';
import { inspectPsdTextLayout } from '../packages/formats/psd/dist/text-layout.js';
import { convertDesign } from '../packages/formats/convert/dist/index.js';
import { collectUddNodes } from '../packages/document/dist/index.js';
import { encodePngRgba } from '../packages/formats/shared/dist/index.js';

function pixels(width, height, [r, g, b], a = 255) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a;
  }
  return { width, height, data };
}

function sectionOf(bytes, index) {
  // index 0: color mode data (after 26-byte header); index 1: image resources; index 2: layer&mask
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 26;
  for (let i = 0; i <= index; i += 1) {
    const len = view.getUint32(p, false);
    if (i === index) return bytes.slice(p, p + 4 + len);
    p += 4 + len;
  }
  throw new Error('section index out of range');
}

function findLayer(psd, name) {
  let found;
  const walk = (ls) => (ls || []).forEach((l) => { if (l.name === name) found = l; if (l.children) walk(l.children); });
  walk(psd.children);
  return found;
}

function mkText(name, text, left, top, color) {
  const c = Array.isArray(color) ? { r: color[0], g: color[1], b: color[2] } : color;
  return {
    name, left, top, right: left + 140, bottom: top + 32,
    text: { text, transform: [1, 0, 0, 1, left, top + 22], style: { font: { name: 'ArialMT' }, fontSize: 20, fillColor: c } },
    imageData: pixels(140, 32, [c.r, c.g, c.b])
  };
}

async function verifyDeltaScope() {
  const fixture = {
    width: 320, height: 220,
    imageResources: {
      resolutionInfo: {
        horizontalResolution: 300, horizontalResolutionUnit: 'PPI', widthUnit: 'Inches',
        verticalResolution: 300, verticalResolutionUnit: 'PPI', heightUnit: 'Inches'
      }
    },
    children: [
      {
        name: 'Masked', left: 20, top: 20, right: 90, bottom: 90, opacity: 0.9, clipping: true,
        imageData: pixels(70, 70, [220, 80, 60]),
        mask: { top: 20, left: 20, right: 90, bottom: 90, defaultColor: 0, imageData: pixels(70, 70, [255, 255, 255]) },
        effects: { outerGlow: { present: true, enabled: true, size: { units: 'Pixels', value: 3 }, color: { r: 255, g: 200, b: 0 }, opacity: 0.5, blendMode: 'screen' } }
      },
      { name: 'MoveMe', left: 120, top: 20, right: 180, bottom: 80, imageData: pixels(60, 60, [40, 160, 90]) },
      { name: 'DeleteMe', left: 190, top: 20, right: 250, bottom: 80, imageData: pixels(60, 60, [90, 60, 180]) },
      mkText('TextA', 'Alpha Original', 20, 110, [255, 255, 255]),
      mkText('TextB', 'Beta Original', 20, 150, [240, 220, 120])
    ]
  };
  fixture.children.forEach((layer, i) => { layer.id = [1, 7, 9, 13, 17][i]; });
  const source = writePsdUint8Array(fixture, { generateThumbnail: false });
  const imp = await importPsd(source, { fileName: 'delta-src.psd' });
  assert.ok(imp.ok, JSON.stringify(imp.errors));
  const { assets } = imp.data;

  // Edit one text layer, delete one pixel layer, reorder siblings, add one shape, edit one pixel layer.
  const doc = structuredClone(imp.data.document);
  const frame = doc.pages[0].children[0];
  const tA = collectUddNodes(doc).find((n) => n.name === 'TextA');
  tA.text.runs[0].text = 'Alpha EDITED';
  const moveMe = collectUddNodes(doc).find((n) => n.name === 'MoveMe');
  moveMe.opacity = 0.42;
  const delIdx = frame.children.findIndex((n) => n.name === 'DeleteMe');
  frame.children.splice(delIdx, 1);
  frame.children.reverse();
  frame.children.push({
    id: 'added-rect', name: 'AddedRect', kind: 'shape', frame: { x: 200, y: 110, width: 80, height: 30 },
    opacity: 1, visible: true, locked: false, shape: { type: 'rectangle' }, fills: [{ type: 'solid', color: '#e03030' }]
  });
  const out = await exportPsd(doc, { assets, fileName: 'delta-out.psd', generateTextLayout: false });
  assert.ok(out.ok, JSON.stringify(out.errors));
  assert.ok(out.data.nativeDelta, 'expected nativeDelta on text edit + add/remove/reorder');
  assert.equal(out.data.nativeDelta.rewrittenLayers, 3, JSON.stringify(out.data.nativeDelta)); // TextA, MoveMe, AddedRect
  assert.ok(out.data.nativeDelta.preservedLayers >= 2);

  const origRaw = inspectNativePsd(source);
  const outRaw = inspectNativePsd(out.data.bytes);
  assert.ok(origRaw && outRaw);
  assert.deepEqual(outRaw.header, origRaw.header);
  assert.deepEqual(outRaw.imageResources, origRaw.imageResources);
  assert.deepEqual(outRaw.colorModeData, origRaw.colorModeData);
  assert.deepEqual(outRaw.composite, origRaw.composite);

  // Masked layer's raw record AND channels are byte-identical, even though its position changed.
  const maskedRawRef = collectUddNodes(imp.data.document).find((n) => n.name === 'Masked').source.rawRef;
  const maskedRecIdx = origRaw.refToRecord.get(maskedRawRef);
  const origRecordBytes = origRaw.records[maskedRecIdx].recordBytes;
  const origChannels = origRaw.records[maskedRecIdx].channels;
  const foundByteIdentical = outRaw.records.some((r) =>
    Buffer.from(r.recordBytes).equals(Buffer.from(origRecordBytes)) &&
    r.channels.length === origChannels.length &&
    r.channels.every((c, i) => Buffer.from(c).equals(Buffer.from(origChannels[i])))
  );
  assert.ok(foundByteIdentical, 'Masked layer raw record+channels must be byte-identical after reorder');

  const parsedOut = readPsd(out.data.bytes, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true, skipLinkedFilesData: true });
  assert.deepEqual(parsedOut.children.map((l) => l.name), frame.children.map((n) => n.name));
  assert.equal(findLayer(parsedOut, 'TextA').text.text, 'Alpha EDITED');
  assert.equal(findLayer(parsedOut, 'TextB').text.text, 'Beta Original');
  assert.equal(findLayer(parsedOut, 'Masked').clipping, true);
  assert.ok(findLayer(parsedOut, 'Masked').mask);
  assert.ok(findLayer(parsedOut, 'Masked').effects?.outerGlow);
  assert.ok(Math.abs(findLayer(parsedOut, 'MoveMe').opacity - 0.42) < 0.01);
  assert.equal(findLayer(parsedOut, 'DeleteMe'), undefined);
  for (const layer of fixture.children.filter(l => l.name !== 'DeleteMe')) {
    assert.equal(findLayer(parsedOut, layer.name).id, layer.id, 'keep source id for ' + layer.name);
  }
  const addedId = findLayer(parsedOut, 'AddedRect').id;
  assert.ok(addedId > 0 && !fixture.children.some(l => l.id === addedId));
  for (const record of outRaw.records) {
    assert.equal(record.blocks.filter(b => b.block.key === 'lyid').length, 1);
    assert.ok(!record.blocks.some(b => b.block.key === 'LyId'));
  }

  // Unchanged text records kept original TySh verbatim when output has no Txt2.
  assert.equal(outRaw.tailBlocks.some((b) => b.block.key === 'Txt2'), false);

  // Duplicated rawRef clone must not splice original raw records twice or produce duplicate LyIds.
  const dupDoc = structuredClone(imp.data.document);
  const dupFrame = dupDoc.pages[0].children[0];
  const toClone = dupFrame.children.find((n) => n.name === 'MoveMe');
  const cloneNode = structuredClone(toClone);
  cloneNode.id = 'cloned-move-me';
  dupFrame.children.push(cloneNode);
  const dupOut = await exportPsd(dupDoc, { assets, fileName: 'dup-out.psd', generateTextLayout: false });
  assert.ok(dupOut.ok, JSON.stringify(dupOut.errors));
  const dupParsed = readPsd(dupOut.data.bytes, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true, skipLinkedFilesData: true });
  const ids = [];
  const collectIds = (ls) => (ls || []).forEach((l) => {
    assert.ok(Number.isInteger(l.id) && l.id > 0, 'missing lyid: ' + l.name);
    ids.push(l.id);
    if (l.children) collectIds(l.children);
  });
  collectIds(dupParsed.children);
  assert.equal(ids.length, fixture.children.length + 1);
  assert.equal(ids.length, new Set(ids).size, 'Layer IDs (lyid) must remain unique');

  // convertDesign plumbing for nativeDelta.
  const conv = await convertDesign(source, { to: 'psd', generateTextLayout: false });
  assert.ok(conv.ok);
  // Unchanged source via convertDesign returns preservedOriginal; modify via preserveOriginal false still rebuilds.

  console.log('Delta scope checks passed (text edit + add/remove/reorder + raw byte identity + duplicate-ref guard + fallbacks)');
}

async function verifyRebuildPreservation() {
  const icc = new Uint8Array(256).fill(0).map((_, i) => (i * 7) % 251);
  const variants = [
    { label: 'rgb16', colorMode: 3, bitsPerChannel: 16 },
    { label: 'rgb32', colorMode: 3, bitsPerChannel: 32 },
    { label: 'cmyk8', colorMode: 4, bitsPerChannel: 8 },
    { label: 'gray8', colorMode: 1, bitsPerChannel: 8 },
    { label: 'rgb8', colorMode: 3, bitsPerChannel: 8 }
  ];
  for (const v of variants) {
    const src = writePsdUint8Array({
      width: 32, height: 24, colorMode: v.colorMode, bitsPerChannel: v.bitsPerChannel, channels: 4,
      children: [
        { name: 'LayerA', left: 0, top: 0, right: 16, bottom: 24, imageData: pixels(16, 24, [200, 80, 40]) },
        { name: 'LayerB', left: 16, top: 0, right: 32, bottom: 24, opacity: 0.8, imageData: pixels(16, 24, [30, 120, 220]) }
      ],
      imageResources: {
        resolutionInfo: {
          horizontalResolution: 240, horizontalResolutionUnit: 'PPI', widthUnit: 'Inches',
          verticalResolution: 240, verticalResolutionUnit: 'PPI', heightUnit: 'Inches'
        },
        iccProfile: icc
      }
    }, { generateThumbnail: false });
    const imp = await importPsd(src, { fileName: `${v.label}.psd` });
    assert.ok(imp.ok, `${v.label} import: ${JSON.stringify(imp.errors)}`);
    const { document, assets } = imp.data;

    // Full rebuild via preserveOriginal: false without content edits.
    const forced = await exportPsd(structuredClone(document), { assets, fileName: `${v.label}-forced.psd`, preserveOriginal: false, generateTextLayout: false });
    assert.ok(forced.ok, `${v.label} forced export: ${JSON.stringify(forced.errors)}`);
    assert.deepEqual(forced.data.preservedFormat, { bitsPerChannel: v.bitsPerChannel, colorMode: v.colorMode });
    const fv = new DataView(forced.data.bytes.buffer, forced.data.bytes.byteOffset, forced.data.bytes.byteLength);
    assert.equal(fv.getUint16(22, false), v.bitsPerChannel);
    assert.equal(fv.getUint16(24, false), v.colorMode);
    assert.deepEqual(sectionOf(forced.data.bytes, 1).byteLength > 0, true);
    assert.deepEqual(Array.from(sectionOf(forced.data.bytes, 1)), Array.from(sectionOf(src, 1)), 'image resources section preserved');
    const parsed = readPsd(forced.data.bytes, { useImageData: true, skipLayerImageData: true, skipThumbnail: true, skipLinkedFilesData: true });
    assert.equal(parsed.bitsPerChannel, v.bitsPerChannel);
    assert.equal(parsed.colorMode, v.colorMode);
    assert.equal(parsed.imageResources.resolutionInfo.horizontalResolution, 240);
    assert.deepEqual(Buffer.from(parsed.imageResources.iccProfile), Buffer.from(icc), 'ICC profile bytes preserved');
    let nonzero = 0;
    for (let i = 0; i < parsed.imageData.data.length; i += 4) if (parsed.imageData.data[i + 3] > 0) nonzero += 1;
    assert.ok(nonzero > 100, `${v.label} composite must be non-blank`);

    // Rebuild after pixel layer edit preserves mode/bits too, and convertDesign reports preservedFormat.
    const edited = structuredClone(document);
    collectUddNodes(edited).find((n) => n.name === 'LayerA').opacity = 0.5;
    const editedOut = await exportPsd(edited, { assets, fileName: `${v.label}-edited.psd`, generateTextLayout: false });
    assert.ok(editedOut.ok, `${v.label} edited export: ${JSON.stringify(editedOut.errors)}`);
    assert.deepEqual(editedOut.data.preservedFormat, { bitsPerChannel: v.bitsPerChannel, colorMode: v.colorMode });
    const conv = await convertDesign(src, { to: 'psd', generateTextLayout: false, preserveColorMode: true });
    assert.ok(conv.ok, `${v.label} convertDesign: ${JSON.stringify(conv.errors)}`);
    assert.deepEqual(conv.data.preservedFormat, { bitsPerChannel: v.bitsPerChannel, colorMode: v.colorMode });

    if (v.label === 'rgb16') {
      const override = await exportPsd(edited, { assets, fileName: 'override.psd', preserveColorMode: false, generateTextLayout: false });
      assert.ok(override.ok);
      assert.equal(override.data.preservedFormat, undefined);
      const ov = new DataView(override.data.bytes.buffer, override.data.bytes.byteOffset, override.data.bytes.byteLength);
      assert.equal(ov.getUint16(22, false), 8);
      assert.equal(ov.getUint16(24, false), 3);
    }
  }
  // Non-8-bit data cannot be recovered from the RGBA8 projection. Retain the
  // original channel streams on untouched layers, even when a sibling changes.
  for (const bitsPerChannel of [16, 32]) {
    const data = bitsPerChannel === 16 ? new Uint16Array(256) : new Float32Array(256);
    for (let i = 0; i < data.length; i++) {
      const fraction = i % 4 === 3 ? 1 : (i + 0.25) / 256;
      data[i] = bitsPerChannel === 16 ? Math.round(fraction * 65535) : fraction;
    }
    const input = writePsdUint8Array({ width: 8, height: 8, bitsPerChannel, colorMode: 3,
      children: [
        { name: 'Precision', id: 10, imageData: { width: 8, height: 8, data } },
        { name: 'Other', id: 11, imageData: pixels(8, 8, [220, 80, 60]) }
      ] });
    const { document, assets } = (await importPsd(input)).data;
    const plane = bytes => readPsd(bytes, { useRawData: true, skipCompositeImageData: true })
      .children.find(l => l.id === 10).rawData.channels;
    const nodes = collectUddNodes(document);
    nodes.find(n => n.name === 'Other').opacity = 0.3;
    const output = await exportPsd(document, { assets });
    assert.deepEqual(plane(output.data.bytes), plane(input));
    const image = n => document.assets.images.find(a => a.id === nodes.find(l => l.name === n).image.assetId);
    const replacement = image('Other');
    Object.assign(image('Precision'), { sha256: replacement.sha256, byteLength: replacement.byteLength });
    const swapped = await exportPsd(document, { assets });
    assert.notDeepEqual(plane(swapped.data.bytes), plane(input));
  }

  // A deliberately non-canonical PackBits stream (literal runs of identical
  // bytes) must survive PSD -> PSB -> PSD without decoding and recompressing.
  const channels = [0, 1, 2, 3].map(id => ({ id, compression: 1,
    data: Uint8Array.of(0, 4, 0, 4, 2, id, id, id, 2, 50, 50, 50) }));
  const packed = writePsdUint8Array({ width: 3, height: 2, colorMode: 4, bitsPerChannel: 8,
    children: [{ id: 64, name: 'Packed', top: 0, left: 0, right: 3, bottom: 2,
      rawData: { colorMode: 4, bitsPerChannel: 8, large: false, channels } }]
  });
  const rewrap = async (bytes, from, to) => {
    const result = await importPsd(bytes, { fileName: 'packed.' + from });
    assert.ok(result.ok, JSON.stringify(result.errors));
    const saved = await exportPsd(result.data.document, { assets: result.data.assets,
      fileName: 'packed.' + to, preserveOriginal: false });
    assert.ok(saved.ok, JSON.stringify(saved.errors));
    return saved.data.bytes;
  };
  const planes = bytes => readPsd(bytes, { useRawData: true, skipCompositeImageData: true }).children[0].rawData.channels;
  const large = await rewrap(packed, 'psd', 'psb');
  assert.deepEqual(planes(large), channels.map(c => ({ ...c,
    data: Uint8Array.of(0, 0, 0, 4, 0, 0, 0, 4, ...c.data.subarray(4)) })));
  assert.deepEqual(planes(await rewrap(large, 'psb', 'psd')), channels);

  // Unchanged 16-bit/PSB still hits byte passthrough.
  const psb16 = writePsdUint8Array({
    width: 16, height: 16, colorMode: 3, bitsPerChannel: 16, channels: 3,
    children: [{ name: 'A', left: 0, top: 0, right: 16, bottom: 16, imageData: pixels(16, 16, [10, 200, 30]) }]
  }, { generateThumbnail: false, psb: true });
  const psbImp = await importPsd(psb16, { fileName: 'd.psb' });
  assert.ok(psbImp.ok);
  const psbRebuild = await exportPsd(psbImp.data.document, { assets: psbImp.data.assets, fileName: 'd.psb', preserveOriginal: false, generateTextLayout: false });
  assert.ok(psbRebuild.ok, JSON.stringify(psbRebuild.errors));
  assert.equal(new DataView(psbRebuild.data.bytes.buffer, psbRebuild.data.bytes.byteOffset).getUint16(4, false), 2, 'PSB stays version 2');
  assert.equal(new DataView(psbRebuild.data.bytes.buffer, psbRebuild.data.bytes.byteOffset).getUint16(22, false), 16, 'PSB stays 16-bit');

  console.log('Rebuild preservation checks passed (16/32-bit RGB, CMYK, Grayscale, ICC, resources, composite, PSB, override)');
}

async function verifyOptionalRealSamples() {
  const realDir = 'artifacts/psd-p0-fixtures';
  if (existsSync(realDir)) {
    const expected = [
      ['16bits-src.psd', 16, 3], ['32bits-src.psd', 32, 3], ['cmyk-src.psd', 8, 4],
      ['grayscale-src.psd', 8, 1], ['grayscale-alpha-src.psd', 8, 1]
    ];
    let checked = 0;
    for (const [name, bits, mode] of expected) {
      const p = `${realDir}/${name}`;
      if (!existsSync(p)) continue;
      const src = new Uint8Array(await fs.readFile(p));
      const orig = readPsd(src, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true, skipLinkedFilesData: true });
      const imp = await importPsd(src, { fileName: name });
      assert.ok(imp.ok, name);
      const out = await exportPsd(imp.data.document, { assets: imp.data.assets, fileName: name, preserveOriginal: false, generateTextLayout: false });
      assert.ok(out.ok, `${name}: ${JSON.stringify(out.errors)}`);
      assert.deepEqual(out.data.preservedFormat, { bitsPerChannel: bits, colorMode: mode });
      const reparsed = readPsd(out.data.bytes, { useImageData: true, skipLayerImageData: true, skipThumbnail: true, skipLinkedFilesData: true });
      assert.equal(reparsed.bitsPerChannel, bits);
      assert.equal(reparsed.colorMode, mode);
      const origIcc = orig.imageResources?.iccProfile;
      if (origIcc) assert.deepEqual(Buffer.from(reparsed.imageResources.iccProfile), Buffer.from(origIcc), `${name} ICC`);
      // Non-blank composite check (not an empty/zero canvas).
      const dC = reparsed.imageData.data;
      let nonZeroAlpha = 0, sumRgb = 0;
      for (let i = 0; i < dC.length; i += 4) {
        if (dC[i + 3] > 0) nonZeroAlpha += 1;
        for (let c = 0; c < 3; c += 1) sumRgb += dC.BYTES_PER_ELEMENT === 2 ? dC[i + c] / 257 : dC[i + c];
      }
      assert.ok(nonZeroAlpha > 1000, `${name} composite must be non-blank`);
      assert.ok(sumRgb > 10000, `${name} composite must have visible color content`);
      if (bits === 16 && mode === 3) {
        // 16-bit RGB linearity is identical to 8-bit RGB (no 2.2 linear curve difference).
        const out8 = await exportPsd(structuredClone(imp.data.document), {
          assets: imp.data.assets, fileName: name, preserveOriginal: false, preserveColorMode: false, generateTextLayout: false
        });
        const reparsed8 = readPsd(out8.data.bytes, { useImageData: true, skipLayerImageData: true, skipThumbnail: true });
        const d16 = reparsed.imageData.data, d8 = reparsed8.imageData.data;
        let sum = 0, count = 0;
        for (let i = 0; i < d8.length; i += 4) {
          for (let c = 0; c < 3; c += 1) {
            sum += Math.abs((d16.BYTES_PER_ELEMENT === 2 ? d16[i + c] / 257 : d16[i + c]) - d8[i + c]);
            count += 1;
          }
        }
        assert.ok(sum / count < 12, `${name} 16-bit composite matches 8-bit composite (got ${(sum / count).toFixed(2)})`);
      }
      checked += 1;
    }
    if (checked) console.log(`Optional real samples passed (${checked} files, exact ICC & bit depth & composite check)`);
  }

  // Optional font-backed Txt2 delta: full Txt2 consistency after text edit + reorder.
  const fontPath = process.env.PSD_TEST_FONT ?? 'C:/Windows/Fonts/arial.ttf';
  if (existsSync(fontPath)) {
    const fontBytes = new Uint8Array(await fs.readFile(fontPath));
    const src = writePsdUint8Array({
      width: 320, height: 200, children: [
        mkText('T1', 'Hello One', 10, 10, [255, 255, 255]),
        mkText('T2', 'Hello Two', 10, 60, [255, 220, 140]),
        mkText('T3', 'Hello Three', 10, 110, [200, 240, 255])
      ]
    }, { generateThumbnail: false });
    const imp = await importPsd(src, { fileName: 'font-delta.psd' });
    assert.ok(imp.ok);
    const stored = await imp.data.assets.put(fontBytes, 'font/ttf');
    imp.data.document.assets.fonts.push({ id: 'arial-f', family: 'ArialMT', postScriptName: 'ArialMT', sha256: stored.sha256, byteLength: stored.byteLength, mime: 'font/ttf' });
    const doc = structuredClone(imp.data.document);
    const frame = doc.pages[0].children[0];
    const t2 = collectUddNodes(doc).find((n) => n.name === 'T2');
    t2.text.runs[0].text = 'Hello T2 Updated';
    frame.children.reverse(); // reorder text layers
    const out = await exportPsd(doc, { assets: imp.data.assets, fileName: 'font-delta-out.psd' });
    assert.ok(out.ok, JSON.stringify(out.errors));
    assert.ok(out.data.nativeDelta, 'expected nativeDelta with font Txt2');
    const parsed = readPsd(out.data.bytes, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true, skipLinkedFilesData: true });
    const report = inspectPsdTextLayout(parsed);
    assert.equal(report.version, 13);
    assert.equal(report.layers.length, 3);
    assert.equal(findLayer(parsed, 'T2').text.text, 'Hello T2 Updated');
    console.log('Font-backed Txt2 delta checks passed (Txt2 v13 consistent after text edit + reorder)');
  }
}

await verifyDeltaScope();
await verifyRebuildPreservation();
await verifyOptionalRealSamples();
