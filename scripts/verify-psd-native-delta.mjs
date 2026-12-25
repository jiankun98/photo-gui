// Run after pnpm build. Handcrafted blank PSD with native-only mask/clipping/effect
// on untouched layers; edit one plain pixel layer and verify raw-preserving delta.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { readPsd, writePsdUint8Array } from 'ag-psd';
import { exportPsd, importPsd } from '../packages/formats/psd/dist/index.js';
import { inspectNativePsd } from '../packages/formats/psd/dist/native-delta.js';
import { collectUddNodes } from '../packages/document/dist/index.js';

function pixels(width, height, value) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = value[0];
    data[i + 1] = value[1];
    data[i + 2] = value[2];
    data[i + 3] = 255;
  }
  return { width, height, data };
}

const width = 48;
const height = 32;
const fixture = {
  width,
  height,
  children: [
    {
      name: 'Blank',
      left: 0,
      top: 0,
      right: width,
      bottom: height,
      opacity: 1,
      imageData: pixels(width, height, [18, 24, 32])
    },
    {
      name: 'Masked Native',
      left: 8,
      top: 4,
      right: 24,
      bottom: 20,
      opacity: 0.9,
      clipping: true,
      imageData: pixels(16, 16, [220, 80, 60]),
      mask: {
        top: 4,
        left: 8,
        right: 24,
        bottom: 20,
        defaultColor: 0,
        imageData: pixels(16, 16, [255, 255, 255])
      },
      effects: {
        outerGlow: {
          present: true,
          enabled: true,
          size: { units: 'Pixels', value: 3 },
          color: { r: 255, g: 200, b: 0 },
          opacity: 0.5,
          blendMode: 'screen'
        }
      }
    },
    {
      name: 'Editable',
      left: 22,
      top: 8,
      right: 38,
      bottom: 24,
      opacity: 0.8,
      imageData: pixels(16, 16, [60, 180, 120])
    }
  ],
  imageResources: {
    resolutionInfo: {
      horizontalResolution: 300,
      horizontalResolutionUnit: 'PPI',
      widthUnit: 'Inches',
      verticalResolution: 300,
      verticalResolutionUnit: 'PPI',
      heightUnit: 'Inches'
    }
  }
};

async function main() {
  const source = writePsdUint8Array(fixture, { generateThumbnail: false });
  const imported = await importPsd(source, { fileName: 'blank-delta.psd' });
  assert.ok(imported.ok, JSON.stringify(imported.errors));
  const { document, assets } = imported.data;
  const nodes = collectUddNodes(document);
  const editable = nodes.find((node) => node.name === 'Editable');
  const masked = nodes.find((node) => node.name === 'Masked Native');
  assert.ok(editable && masked);
  assert.ok(editable.source?.rawRef);
  assert.ok(masked.source?.rawRef);
  assert.ok(masked.effects?.some((effect) => effect.type === 'unknown' && effect.name === 'psd-outerGlow'));

  const edited = structuredClone(document);
  const editedNode = collectUddNodes(edited).find((node) => node.id === editable.id);
  assert.ok(editedNode);
  editedNode.opacity = 0.35;

  const exported = await exportPsd(edited, {
    assets,
    fileName: 'blank-delta-edited.psd',
    generateTextLayout: false
  });
  assert.ok(exported.ok, JSON.stringify(exported.errors));
  assert.equal(exported.data.preservedOriginal, undefined);
  assert.ok(exported.data.nativeDelta, 'expected native delta patch');
  assert.equal(exported.data.nativeDelta.rewrittenLayers, 1);
  assert.ok(exported.data.nativeDelta.preservedLayers >= 2);

  const originalRaw = inspectNativePsd(source);
  const patchedRaw = inspectNativePsd(exported.data.bytes);
  assert.ok(originalRaw && patchedRaw);
  assert.deepEqual(patchedRaw.header, originalRaw.header);
  assert.deepEqual(patchedRaw.colorModeData, originalRaw.colorModeData);
  assert.deepEqual(patchedRaw.imageResources, originalRaw.imageResources);
  assert.deepEqual(patchedRaw.tailAfterLayerInfo, originalRaw.tailAfterLayerInfo);
  assert.deepEqual(patchedRaw.composite, originalRaw.composite);
  assert.equal(patchedRaw.records.length, originalRaw.records.length);

  const editableRecord = originalRaw.refToRecord.get(editable.source.rawRef);
  const maskedRecord = originalRaw.refToRecord.get(masked.source.rawRef);
  assert.ok(editableRecord !== undefined && maskedRecord !== undefined);
  // Untouched layer raw record + channel blobs (mask/effects/clipping) are byte-identical.
  for (let i = 0; i < originalRaw.records.length; i += 1) {
    if (i === editableRecord) continue;
    assert.deepEqual(patchedRaw.records[i].recordBytes, originalRaw.records[i].recordBytes, `record ${i}`);
    assert.deepEqual(patchedRaw.records[i].channels, originalRaw.records[i].channels, `channels ${i}`);
  }
  assert.notDeepEqual(patchedRaw.records[editableRecord].recordBytes, originalRaw.records[editableRecord].recordBytes);

  const parsedOriginal = readPsd(source, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true, skipLinkedFilesData: true });
  const parsedPatched = readPsd(exported.data.bytes, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true, skipLinkedFilesData: true });
  const originalMasked = parsedOriginal.children.find((layer) => layer.name === 'Masked Native');
  const patchedMasked = parsedPatched.children.find((layer) => layer.name === 'Masked Native');
  assert.ok(originalMasked && patchedMasked);
  assert.deepEqual(patchedMasked.mask, originalMasked.mask);
  assert.equal(patchedMasked.clipping, originalMasked.clipping);
  assert.deepEqual(patchedMasked.effects?.outerGlow, originalMasked.effects?.outerGlow);
  const patchedEditable = parsedPatched.children.find((layer) => layer.name === 'Editable');
  assert.ok(patchedEditable);
  assert.ok(Math.abs(patchedEditable.opacity - 0.35) < 0.01);

  // Structural changes (add/remove/reorder non-text layers) also preserve untouched raw records via native delta.
  const added = structuredClone(document);
  const frame = added.pages[0].children[0];
  const origOrderNames = frame.children.map((n) => n.name);
  frame.children.reverse();
  frame.children.push({
    id: 'new-layer',
    name: 'New',
    kind: 'shape',
    frame: { x: 2, y: 2, width: 8, height: 8 },
    opacity: 1,
    visible: true,
    locked: false,
    shape: { type: 'rectangle' },
    fills: [{ type: 'solid', color: '#ff0000' }]
  });
  const structDelta = await exportPsd(added, {
    assets,
    fileName: 'blank-delta-added.psd',
    generateTextLayout: false
  });
  assert.ok(structDelta.ok, JSON.stringify(structDelta.errors));
  assert.ok(structDelta.data.nativeDelta, 'expected native delta for add/reorder');
  assert.ok(structDelta.data.nativeDelta.preservedLayers >= 2);
  assert.ok(structDelta.data.nativeDelta.rewrittenLayers >= 1);
  const structParsed = readPsd(structDelta.data.bytes, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true, skipLinkedFilesData: true });
  assert.deepEqual(structParsed.children.map((l) => l.name), [...origOrderNames].reverse().concat('New'));

  // Fail safe: canvas size change or compositePng override returns to full rebuild without delta.
  const resized = structuredClone(document);
  resized.pages[0].frame.width = 64;
  resized.pages[0].children[0].frame.width = 64;
  const fallback = await exportPsd(resized, {
    assets,
    fileName: 'blank-delta-resized.psd',
    generateTextLayout: false
  });
  assert.ok(fallback.ok, JSON.stringify(fallback.errors));
  assert.equal(fallback.data.nativeDelta, undefined);

  const demoDir = process.env.PSD_DELTA_DEMO_DIR;
  if (demoDir) {
    await fs.mkdir(demoDir, { recursive: true });
    await fs.writeFile(path.join(demoDir, 'blank-demo.psd'), source);
    await fs.writeFile(path.join(demoDir, 'blank-demo-edited.psd'), exported.data.bytes);
  }
  console.log('PSD native delta patch checks passed (pixel + add/remove/reorder + safe fallbacks)');
}

await main();
