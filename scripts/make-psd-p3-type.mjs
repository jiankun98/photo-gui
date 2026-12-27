// Generate editable typography from UDD runs. Render independent PNG previews in Chromium.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPsd } from 'ag-psd';
import { createUddDocument, MemoryAssetStore, textPreviewSignature } from '../packages/document/dist/index.js';
import { exportPsd, inspectPsdTextLayout } from '../packages/formats/psd/dist/index.js';
import { resolveChromium } from '../packages/agent/dist/cli/node-rasterizer.js';
const { chromium } = createRequire(new URL('../packages/core/package.json', import.meta.url))('playwright-core');
const [, , out, fonts = 'C:/Windows/Fonts'] = process.argv;
assert.ok(out, 'Pass a fresh output directory');
const store = new MemoryAssetStore();
const doc = createUddDocument({
  format: 'cgpkg', fileName: 'Type.cgpkg', mime: 'application/zip', sha256: '0'.repeat(64),
  originalRef: '0'.repeat(64), byteLength: 1, importer: 'p3', importerVersion: '1', level: 'B'
});
const faces = { Arial: 'arial.ttf', Georgia: 'georgia.ttf', Bahnschrift: 'bahnschrift.ttf' };
const browser = await chromium.launch({ executablePath: await resolveChromium(), headless: true });
try {
  const page = await browser.newPage();
  for (const [family, name] of Object.entries(faces)) {
    const bytes = readFileSync(join(fonts, name));
    const asset = await store.put(bytes, 'font/ttf');
    doc.assets.fonts.push({ id: family, family, name, mime: 'font/ttf', byteLength: bytes.length, sha256: asset.sha256 });
    await page.evaluate(async ([family, base64]) => {
      const font = new FontFace('Sample' + family, 'url(data:font/ttf;base64,' + base64 + ')',
        family === 'Bahnschrift' ? { weight: '300 700', stretch: '75% 100%' } : {});
      document.fonts.add(await font.load());
    }, [family, bytes.toString('base64')]);
  }
  const dark = '#122c42', red = '#ce5027';
  const run = (text, fontFamily, fontSize, color = dark, extra = {}) =>
    ({ text, style: { fontFamily, fontSize, lineHeight: 84, color, ...extra } });
  const axis = (text, wght, wdth, color) => run(text, 'Bahnschrift', 52, color, {
    fontWeight: wght, fontVariationSettings: { wght, wdth }
  });
  const rows = [
    [run('01    /    TYPE STUDIES', 'Arial', 20, red, { letterSpacing: 2 })],
    [run('The ', 'Georgia', 46), run('shape', 'Bahnschrift', 66, red), run(' of type', 'Georgia', 46)],
    [run('Two faces', 'Arial', 38), run('   /   ', 'Arial', 30, red), run('one line', 'Georgia', 46)],
    [axis('300    Light   /   100', 300, 100, dark)],
    [axis('600    Narrow   /   85', 600, 85, red)],
    [axis('700    Condensed   /   75', 700, 75, dark)],
    [run('Tracking  ', 'Arial', 36), run('A B C', 'Georgia', 36, red, { letterSpacing: 4, textDecoration: 'underline' })]
  ];
  const frame = { x: 0, y: 0, width: 800, height: 672 };
  const base = { opacity: 1, visible: true, locked: false };
  const layers = [];
  for (const [i, runs] of rows.entries()) {
    const box = { x: 46, y: 30 + 88 * i, width: 728, height: 84 };
    await page.evaluate(({ runs, box }) => {
      document.body.style.margin = '0';
      document.body.replaceChildren();
      const row = document.createElement('div');
      row.style.cssText = 'white-space:pre;font-size:0;line-height:0;font-kerning:none;font-variant-ligatures:none';
      for (const { text, style } of runs) {
        const span = document.createElement('span');
        span.textContent = text;
        const variation = style.fontVariationSettings;
        Object.assign(span.style, { fontFamily: 'Sample' + style.fontFamily, fontSize: style.fontSize + 'px',
          lineHeight: box.height + 'px', color: style.color, fontWeight: String(style.fontWeight ?? 400),
          fontVariationSettings: variation ? '"wght" ' + variation.wght + ', "wdth" ' + variation.wdth : 'normal',
          letterSpacing: (style.letterSpacing ?? 0) + 'px', textDecoration: style.textDecoration ?? 'none' });
        row.append(span);
      }
      document.body.append(row);
    }, { runs, box });
    const png = await page.screenshot({ clip: { x: 0, y: 0, width: box.width, height: box.height }, omitBackground: true });
    const asset = await store.put(png, 'image/png');
    const id = 'row-' + i;
    doc.assets.images.push({ id: 'png-' + i, name: id, mime: 'image/png', sha256: asset.sha256,
      byteLength: png.length, width: box.width, height: box.height });
    layers.push({ ...base, id, kind: 'text', name: id, frame: box, text: { runs, preview: {
      assetId: 'png-' + i, frame: box, signature: textPreviewSignature(runs, box)
    } } });
  }
  doc.pages = [{ id: 'page', name: 'Type', frame, children: [
    { ...base, id: 'board', kind: 'frame', name: 'Type', frame, fills: [{ type: 'solid', color: '#faf6e9' }], children: layers }
  ] }];
  const result = await exportPsd(doc, { assets: store });
  assert.ok(result.ok, JSON.stringify(result.errors));
  const psd = readPsd(result.data.bytes, { skipCompositeImageData: true, skipLayerImageData: true, skipThumbnail: true });
  assert.ok(psd.engineData, JSON.stringify(result.data.degraded));
  const report = inspectPsdTextLayout(psd);
  assert.deepEqual(report.layers.slice(3, 6).map(l => l.styles[0].designCoordinates), [[300,100],[600,85],[700,75]]);
  assert.deepEqual(report.layers[1].styles.map(s => s.fontSize), [46,66,46]);
  mkdirSync(out);
  writeFileSync(join(out, 'Specimen.psd'), result.data.bytes, { flag: 'wx' });
  writeFileSync(join(out, 'layout.json'), JSON.stringify(report, null, 2), { flag: 'wx' });
  console.log('Generated', report.layers.length, 'type layers');
} finally { await browser.close(); }
