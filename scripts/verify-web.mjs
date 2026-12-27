// Exercise the shipped Vite output in a real browser. Run after build and web:build.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writePsdUint8Array, readPsd } from 'ag-psd';
import { resolveChromium } from '../packages/agent/dist/cli/node-rasterizer.js';
import { startStaticServer } from '../packages/core/dist/renderer/server.js';
import { convertDesign } from '../packages/formats/convert/dist/index.js';

const requireCore = createRequire(new URL('../packages/core/package.json', import.meta.url));
const { chromium } = requireCore('playwright-core');
const { PNG } = requireCore('pngjs');
const executablePath = await resolveChromium();
assert.ok(executablePath, 'Set CG_CHROMIUM_EXECUTABLE to Chromium, Chrome or Edge');
const root = fileURLToPath(new URL('../packages/web/dist', import.meta.url));
const assets = join(root, 'assets');
const chunks = new Map();
for (const file of await readdir(assets)) {
  if (!file.endsWith('.js')) continue;
  const size = (await readFile(join(assets, file))).length;
  assert.ok(size <= 500000, file + ' exceeds 500 kB');
  const { sources } = JSON.parse(await readFile(join(assets, file + '.map'), 'utf8'));
  chunks.set(file, { size, sources });
}

const data = new Uint8ClampedArray(96 * 64 * 4);
for (let i = 0; i < data.length; i += 4) data.set([36, 102, 220, 255], i);
const design = { width: 96, height: 64, children: [
  { name: 'Blue', imageData: { width: 96, height: 64, data } }
] };
const psd = writePsdUint8Array(design);
const server = await startStaticServer(root);
let browser;
try {
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  const loaded = new Set();
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.resourceType() === 'script') loaded.add(basename(new URL(request.url()).pathname));
  });
  await page.route('**/*', route => new URL(route.request().url()).origin === server.url
    ? route.continue() : route.abort());
  await page.goto(server.url);
  await page.getByText('打开设计文件', { exact: true }).first().waitFor();
  const initial = [...loaded].reduce((sum, file) => sum + chunks.get(file).size, 0);
  assert.ok(initial > 0 && initial < 300000, 'Unexpected startup size ' + initial);
  console.log('Initial JS bytes', initial, 'largest chunk', Math.max(...Array.from(chunks.values(), c => c.size)));
  const has = part => [...loaded].some(file => chunks.get(file)?.sources.some(s => s.includes(part)));
  const formats = () => ['psd', 'sketch', 'figma'].filter(name => has('/formats/' + name + '/src/'));
  assert.deepEqual(formats(), []);
  assert.ok(!has('/ajv/') && !has('/App.tsx') && !has('/snapdom/'));

  const pick = (name, bytes) => page.locator('input[type=file]').first()
    .setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) });
  async function open(name, bytes) {
    await pick(name, bytes);
    await page.locator('.file-name').filter({ hasText: name }).waitFor();
    await page.locator('.tree-row').first().waitFor();
    console.log('Opened', name);
  }
  const button = name => page.getByRole('button', { name, exact: true });
  async function download(name) {
    const [file] = await Promise.all([page.waitForEvent('download'), button(name).click()]);
    return readFile(await file.path());
  }
  await button('PSD 工具').click();
  const panel = page.getByRole('dialog');
  await panel.locator('[name=text]').fill('PSD PSD PSD');
  await panel.locator('[name=font]').setInputFiles(fileURLToPath(new URL('../tests/fixtures/RenderTest.ttf', import.meta.url)));
  const textFile = readPsd(await download('生成并下载'), {
    skipCompositeImageData: true, skipLayerImageData: true, skipThumbnail: true
  });
  assert.equal(textFile.children.at(-1).text.text, 'PSD PSD PSD');
  assert.ok(textFile.engineData);
  await button('关闭').click();
  await open('input.psd', psd);
  assert.deepEqual(formats(), ['psd']);
  assert.ok(!has('/snapdom/'));
  await page.locator('.tree-name').filter({ hasText: 'Blue' }).first().click();
  const opacity = page.locator('#edit-node-opacity');
  await opacity.fill('0.5');
  await opacity.press('Enter');
  await button('撤销').click();
  await page.waitForFunction(() => document.querySelector('#edit-node-opacity')?.value === '1');
  await button('重做').click();
  await page.waitForFunction(() => document.querySelector('#edit-node-opacity')?.value === '0.5');
  await pick('broken.psd', [1, 2, 3]);
  await page.getByRole('alert').filter({ hasText: 'broken.psd' }).waitFor();
  await page.waitForFunction(() => document.querySelector('#edit-node-opacity')?.value === '0.5');
  await button('关闭').click();
  const png = await download('导出 PNG');
  assert.ok(has('/snapdom/'));
  const rendered = PNG.sync.read(png);
  assert.deepEqual([rendered.width, rendered.height], [96, 64]);
  const center = (32 * 96 + 48) * 4;
  const rgba = Array.from(rendered.data.subarray(center, center + 4));
  assert.ok(rgba[2] > rgba[0] + 60 && rgba[3] > 0, 'Unexpected blue layer color ' + rgba);
  await open('edited.cgpkg', await download('导出 .cgpkg'));
  await page.locator('.tree-name').filter({ hasText: 'Blue' }).first().click();
  await page.waitForFunction(() => document.querySelector('#edit-node-opacity')?.value === '0.5');
  await open('large.psb', writePsdUint8Array(design, { psb: true }));
  for (const to of ['sketch', 'figma']) {
    const result = await convertDesign(psd, { from: 'psd', to });
    assert.ok(result.ok, JSON.stringify(result.errors));
    await open(to === 'sketch' ? 'input.sketch' : 'input.figma.json', result.data.bytes);
    assert.deepEqual(formats(), to === 'sketch' ? ['psd', 'sketch'] : ['psd', 'sketch', 'figma']);
  }
  for (const file of process.argv.slice(2)) await open(basename(file), await readFile(file));
  assert.deepEqual(errors, []);
  console.log('Web production regression passed in Chromium', browser.version());
} catch (error) {
  const page = browser?.contexts()[0]?.pages()[0];
  if (page) console.error((await page.locator('body').innerText()).slice(0, 900));
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
