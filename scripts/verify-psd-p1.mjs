// Run after build. Set PSD_P1_OUT to generate PSD samples with Chromium previews.
// PSD_P1_FONT_DIR may point to a local copy of the two single-axis fonts.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPsd } from 'ag-psd';
import { createScene } from '../packages/core/dist/scene/index.js';
import { sha256OfBytes } from '../packages/core/dist/schema/index.js';
import { createNodeRasterizer, resolveChromium } from '../packages/agent/dist/cli/node-rasterizer.js';
import { importSceneToUdd } from '../packages/formats/convert/dist/scene-to-udd.js';
import { exportPsd, importPsd, inspectPsdTextLayout } from '../packages/formats/psd/dist/index.js';
import { readPointFont } from '../packages/formats/psd/dist/point-font.js';

const out = process.env.PSD_P1_OUT;
const directory = process.env.PSD_P1_FONT_DIR ?? 'C:/Windows/Fonts';
const metadata = { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true };
const samples = [
  [400, '中文 0123456789，标点。\nEnglish 2026: A-Z!'],
  [600, '東京・カフェ 42 / Café 12,50 €'],
  [700, 'ΑΘΗΝΑ 123 — Москва 456']
];
if (out) mkdirSync(out, { recursive: true });
for (const family of ['Noto Sans SC', 'Noto Serif SC']) {
  const name = family.replaceAll(' ', '');
  const path = name + '-VF.ttf';
  const file = join(directory, path);
  if (!existsSync(file) && !process.env.PSD_P1_FONT_DIR && !out) {
    console.log('Skipped local font:', file);
    continue;
  }
  const bytes = new Uint8Array(readFileSync(file));
  const scene = createScene({ canvas: { width: 840, height: 300 } });
  scene.assets.fonts = [{ id: 'face', family, path, mime: 'font/ttf', sha256: sha256OfBytes(bytes), style: 'normal' }];
  scene.root.children = samples.map(([fontWeight, text], i) => ({
    type: 'text', id: 'layer-' + i, name: name + '-' + fontWeight, fontAsset: 'face', text,
    frame: { x: 20, y: 10 + 92 * i, width: 800, height: 88 },
    style: { fontFamily: family, fontWeight, fontSize: 30, lineHeight: '40px', color: '#193354', whiteSpace: 'pre' }
  }));
  const contents = { scene, files: new Map([[path, bytes]]) };
  const executablePath = out && await resolveChromium();
  if (out) assert.ok(executablePath, 'Chromium is required to generate preview samples');
  const input = await importSceneToUdd(contents, {
    fileName: name + '.cgpkg', sha256: '0'.repeat(64), byteLength: 1,
    ...(out && { textPreviews: true, textPreviewRasterizer: createNodeRasterizer({ contents, executablePath }) })
  });
  assert.ok(input.ok, JSON.stringify(input.errors));
  const result = await exportPsd(input.data.document, { assets: input.data.assets });
  assert.ok(result.ok, JSON.stringify(result.errors));
  const parsed = readPsd(result.data.bytes, metadata);
  assert.ok(parsed.engineData, JSON.stringify(result.data.degraded));
  const report = inspectPsdTextLayout(parsed);
  assert.equal(report.layers.length, samples.length);
  for (const [i, layer] of report.layers.entries()) {
    const [weight, text] = samples[i];
    assert.equal(layer.text, text);
    assert.deepEqual(layer.styles[0].designCoordinates, [weight]);
    assert.equal(layer.glyphLines.length, text.split('\n').length);
    assert.ok(layer.glyphLines.flat().every(id => id > 0));
    if (out) assert.ok(parsed.children[i].right > parsed.children[i].left);
  }
  const imported = await importPsd(result.data.bytes, { fileName: name + '.psd' });
  assert.ok(imported.ok);
  const again = await exportPsd(imported.data.document, { assets: imported.data.assets, preserveNativeTextLayout: true });
  assert.ok(again.ok, JSON.stringify(again.errors));
  const copy = readPsd(again.data.bytes, metadata);
  assert.ok(copy.engineData, JSON.stringify(again.data.degraded));
  assert.equal(copy.engineData, parsed.engineData);
  assert.deepEqual(inspectPsdTextLayout(copy), report);
  // A font version may gain accented Greek coverage. Exercise the fallback
  // only when this face actually lacks the glyph.
  const face = readPointFont(bytes).instance(700);
  const missing = ['ή', '\u0378'].find(ch => {
    try { face.glyph(ch.charCodeAt(0)); return false; }
    catch { return true; }
  });
  assert.ok(missing);
  const changed = structuredClone(input.data.document);
  changed.pages[0].children[0].children[2].text.runs[0].text += missing;
  const fallback = await exportPsd(changed, { assets: input.data.assets });
  assert.ok(fallback.ok && !readPsd(fallback.data.bytes, metadata).engineData);
  assert.ok(fallback.data.degraded.some(d => d.feature === 'text.generated-layout' && d.message.includes('lacks U+')));
  if (out) writeFileSync(join(out, name + '.psd'), result.data.bytes, { flag: 'wx' });
  console.log(name, '400/600/700 multilingual Txt2 and native round-trip passed');
}
