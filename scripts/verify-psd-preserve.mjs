// Run after pnpm build. Offline check for byte-identical PSD/PSB passthrough.
// Optional: pass real files to verify unchanged round-trips:
//   node scripts/verify-psd-preserve.mjs ./sample.psd ./sample.psb
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { writePsdUint8Array } from 'ag-psd';
import { exportPsd, importPsd } from '../packages/formats/psd/dist/index.js';

const sameBytes = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

function fixture() {
  const width = 12;
  const height = 10;
  const background = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < background.length; i += 4) {
    background[i] = 200;
    background[i + 1] = 40;
    background[i + 2] = 80;
    background[i + 3] = 255;
  }
  const mask = new Uint8ClampedArray(4 * 3 * 4);
  for (let i = 0; i < mask.length; i += 4) {
    mask[i] = 255;
    mask[i + 1] = 255;
    mask[i + 2] = 255;
    mask[i + 3] = 255;
  }
  const tag = new Uint8ClampedArray(4 * 3 * 4).fill(128);
  return {
    width,
    height,
    children: [
      {
        name: 'Background',
        left: 0,
        top: 0,
        right: width,
        bottom: height,
        opacity: 1,
        imageData: { width, height, data: background }
      },
      {
        name: 'Tag',
        left: 2,
        top: 2,
        right: 6,
        bottom: 5,
        opacity: 0.5,
        clipping: true,
        // Raster mask, clipping and image resource are dropped by a UDD rebuild.
        mask: {
          top: 2,
          left: 2,
          right: 6,
          bottom: 5,
          defaultColor: 0,
          imageData: { width: 4, height: 3, data: mask }
        },
        imageData: { width: 4, height: 3, data: tag }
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
}

async function load(bytes, fileName) {
  const imported = await importPsd(bytes, { fileName });
  assert.ok(imported.ok, JSON.stringify(imported.errors));
  return imported.data;
}

async function main() {
  const source = writePsdUint8Array(fixture(), { generateThumbnail: false });
  const data = await load(source, 'fixture.psd');

  const preserved = await exportPsd(data.document, { assets: data.assets, fileName: 'copy.psd' });
  assert.ok(preserved.ok, JSON.stringify(preserved.errors));
  assert.equal(preserved.data.preservedOriginal, true);
  assert.equal(preserved.data.degraded.length, 0);
  assert.ok(sameBytes(preserved.data.bytes, source), 'unchanged PSD must be byte-identical');

  const fromJson = JSON.parse(JSON.stringify(data.document));
  const persisted = await exportPsd(fromJson, { assets: data.assets, fileName: 'copy.psd' });
  assert.ok(persisted.ok && persisted.data.preservedOriginal);
  assert.ok(sameBytes(persisted.data.bytes, source), 'digest must survive JSON persistence');

  const rebuilt = await exportPsd(data.document, {
    assets: data.assets,
    fileName: 'copy.psd',
    preserveOriginal: false
  });
  assert.ok(rebuilt.ok, JSON.stringify(rebuilt.errors));
  assert.equal(rebuilt.data.preservedOriginal, undefined);
  assert.ok(!sameBytes(rebuilt.data.bytes, source), 'forced rebuild must actually rebuild');
  assert.ok(rebuilt.data.degraded.some((record) => record.feature === 'mask.layer'));

  const edited = structuredClone(data.document);
  edited.pages[0].children[0].children[0].opacity = 0.4;
  const changed = await exportPsd(edited, { assets: data.assets, fileName: 'copy.psd' });
  assert.ok(changed.ok, JSON.stringify(changed.errors));
  assert.equal(changed.data.preservedOriginal, undefined);
  assert.ok(!sameBytes(changed.data.bytes, source), 'edited document must not reuse original bytes');

  const explicitLayout = await exportPsd(data.document, {
    assets: data.assets,
    fileName: 'copy.psd',
    preserveNativeTextLayout: true
  });
  assert.ok(explicitLayout.ok);
  assert.equal(explicitLayout.data.preservedOriginal, undefined);

  const wrongExtension = await exportPsd(data.document, { assets: data.assets, fileName: 'copy.psb' });
  assert.ok(wrongExtension.ok, JSON.stringify(wrongExtension.errors));
  assert.equal(wrongExtension.data.preservedOriginal, undefined);

  const noStore = await exportPsd(data.document, { fileName: 'copy.psd' });
  assert.ok(!noStore.ok || !noStore.data.preservedOriginal);

  const psbSource = writePsdUint8Array(fixture(), { generateThumbnail: false, psb: true });
  const psbData = await load(psbSource, 'fixture.psb');
  const psbPreserved = await exportPsd(psbData.document, { assets: psbData.assets, fileName: 'copy.psb' });
  assert.ok(psbPreserved.ok && psbPreserved.data.preservedOriginal);
  assert.ok(sameBytes(psbPreserved.data.bytes, psbSource), 'unchanged PSB must be byte-identical');
  const psbToPsd = await exportPsd(psbData.document, { assets: psbData.assets, fileName: 'copy.psd' });
  assert.ok(psbToPsd.ok, JSON.stringify(psbToPsd.errors));
  assert.equal(psbToPsd.data.preservedOriginal, undefined);

  for (const file of process.argv.slice(2)) {
    const bytes = readFileSync(file);
    const fileName = file.split(/[\\/]/).pop();
    const loaded = await load(bytes, fileName);
    const result = await exportPsd(loaded.document, { assets: loaded.assets, fileName });
    assert.ok(result.ok, JSON.stringify(result.errors));
    assert.equal(result.data.preservedOriginal, true, file);
    assert.ok(sameBytes(result.data.bytes, bytes), `unchanged round-trip differs: ${file}`);
    console.log(file, 'byte-identical');
  }
  console.log('PSD/PSB unchanged passthrough checks passed');
}

await main();
