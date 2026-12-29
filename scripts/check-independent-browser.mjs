// Launch a clean browser with just the UDD generator, fonts, and ICC inputs.
// No source PSD is given to the layout test.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join, relative, resolve } from 'node:path';
import { readPsd } from 'ag-psd';
import { resolveChromium } from '../packages/agent/dist/cli/node-rasterizer.js';
import { startStaticServer } from '../packages/core/dist/renderer/server.js';
import { files } from './independent-layout.mjs';

const [type, refs, icc, fonts = 'C:/Windows/Fonts', blend] = process.argv.slice(2);
const web = createRequire(new URL('../packages/web/package.json', import.meta.url));
const { build } = await import(pathToFileURL(web.resolve('vite')).href);
const { chromium } = createRequire(new URL('../packages/core/package.json', import.meta.url))('playwright-core');
const root = mkdtempSync(resolve(type, '../browser-'));
const base = relative(root, fileURLToPath(new URL('../', import.meta.url))).replaceAll('\\', '/');
writeFileSync(join(root, 'index.html'), '<input type="file" multiple><script type="module" src="./main.js"></script>');
writeFileSync(join(root, 'main.js'), `
  import { generate } from '${base}/scripts/independent-layout.mjs';
  import { convertPsdIcc } from '${base}/packages/formats/psd/dist/index.js';
  import wasmUrl from '${base}/packages/formats/psd/node_modules/lcms-wasm/dist/lcms.wasm?url';
  const read = async name => new Uint8Array(await Array.from(document.querySelector('input').files)
    .find(f => f.name === name).arrayBuffer());
  window.make = async (name, spec, blends) => {
    const bytes = spec ? await generate(name, spec, read) :
      (await convertPsdIcc(await read(blends ? 'Blend.psd' : 'Atlas.psd'), { destination: await read('destination.icc'),
        ...(blends ? { compensateBlends: true } : { refineInks: true, compensateTextEdges: true }), wasmUrl })).bytes;
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
  };`);
await build({ root, configFile: false, logLevel: 'error', build: { target: 'esnext' } });
const server = await startStaticServer(join(root, 'dist'));
let browser;
try {
  browser = await chromium.launch({ executablePath: await resolveChromium(), headless: true });
  const page = await browser.newPage();
  page.on('pageerror', e => console.error(e.message));
  await page.route('**/*', r => new URL(r.request().url()).origin === server.url ? r.continue() : r.abort());
  await page.goto(server.url);
  const input = page.locator('input');
  const check = async (name, dir, spec) => {
    const actual = await page.evaluate(args => window.make(...args), [name, spec, dir === blend]);
    const expected = await crypto.subtle.digest('SHA-256', readFileSync(join(dir, name + '.psd')));
    assert.deepEqual(actual, Array.from(new Uint8Array(expected)), name);
    console.log(name, 'identical to Node', browser.version());
  };
  await input.setInputFiles(Object.values(files).map(file => join(fonts, file)));
  for (const name of ['Atlas', 'Path', 'Bilingual', 'Harbour']) {
    await check(name, type, JSON.parse(readFileSync(new URL('./fixtures/' + name.toLowerCase() + '.layout.json', import.meta.url))));
  }
  const destination = readPsd(readFileSync(join(refs, 'Japan.psd')), { skipThumbnail: true,
    skipLayerImageData: true, skipCompositeImageData: true }).imageResources.iccProfile;
  await input.setInputFiles([{ name: 'Atlas.psd', mimeType: 'application/octet-stream', buffer: readFileSync(join(refs, 'Atlas.psd')) },
    { name: 'destination.icc', mimeType: 'application/octet-stream', buffer: Buffer.from(destination) }]);
  await check('Japan', icc);
  if (blend) for (const name of ['Japan', 'Adobe']) {
    const profile = readPsd(readFileSync(join(refs, name + '.psd')), { skipThumbnail: true,
      skipLayerImageData: true, skipCompositeImageData: true }).imageResources.iccProfile;
    await input.setInputFiles([
      { name: 'Blend.psd', mimeType: 'application/octet-stream', buffer: readFileSync(join(blend, 'Blend.psd')) },
      { name: 'destination.icc', mimeType: 'application/octet-stream', buffer: Buffer.from(profile) }
    ]);
    await check(name, blend);
  }
} finally {
  await browser?.close();
  await server.close();
}
