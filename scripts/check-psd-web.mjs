// Drive the shipped toolbar and inspect actual downloads. No network fonts or profiles.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { readPsd } from 'ag-psd';
import { resolveChromium } from '../packages/agent/dist/cli/node-rasterizer.js';
import { startStaticServer } from '../packages/core/dist/renderer/server.js';
import { editPsdChannels, inspectPsdTextLayout } from '../packages/formats/psd/dist/index.js';

const [out, blend, plates, fonts = 'C:/Windows/Fonts', advanced] = process.argv.slice(2);
mkdirSync(out);
const { chromium } = createRequire(new URL('../packages/core/package.json', import.meta.url))('playwright-core');
const server = await startStaticServer('packages/web/dist');
let browser;
try {
  browser = await chromium.launch({ executablePath: await resolveChromium(), headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', r => new URL(r.request().url()).origin === server.url ? r.continue() : r.abort());
  await page.goto(server.url);
  const dialog = page.locator('dialog');
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const open = async file => {
    await page.locator('input[type=file]').first().setInputFiles(file);
    await page.locator('.file-name').filter({ hasText: file.split(/[\\/]/).pop() }).waitFor();
    await click('PSD 工具');
  };
  async function download(name) {
    const download = page.waitForEvent('download', { timeout: 20000 });
    await click('生成并下载');
    const result = await download;
    const path = join(out, name + '.psd');
    await result.saveAs(path);
    console.log(name, result.suggestedFilename());
    return readFileSync(path);
  }
  const field = key => dialog.locator('[name="' + key + '"]');
  await click('PSD 工具');
  for (const [label, font] of [['Variable', 'NotoSansSC-VF.ttf'], ['Static', 'Noto Sans SC (TrueType).otf']]) {
    await field('text').fill('字形与节奏     /     Typography');
    await field('font').setInputFiles(join(fonts, font));
    await field('layout').selectOption('point');
    await field('size').fill('32');
    await field('leading').fill('56');
    await page.screenshot({ path: join(out, 'editor.png') });
    const file = await download(label);
    const info = inspectPsdTextLayout(readPsd(file, { skipLayerImageData: true, skipCompositeImageData: true }));
    assert.equal(info.layers[0].text, '字形与节奏     /     Typography');
  }
  await click('关闭');
  await open(join(out, 'Variable.psd'));
  await click('字体检查');
  await field('fonts').setInputFiles(join(fonts, 'NotoSansSC-VF.ttf'));
  await click('检查字体');
  await dialog.getByRole('status').filter({ hasText: '版本与字体轴匹配' }).waitFor();
  await click('关闭');
  await open(join(out, 'Static.psd'));
  await click('字体检查');
  await field('fonts').setInputFiles(join(fonts, 'NotoSansSC-VF.ttf'));
  await click('检查字体');
  await dialog.getByRole('status').filter({ hasText: '字体轴不匹配' }).waitFor();
  await field('fonts').setInputFiles(['NotoSansSC-VF.ttf', 'Noto Sans SC (TrueType).otf'].map(n => join(fonts, n)));
  await click('检查字体');
  await dialog.getByRole('status').filter({ hasText: '同名字体冲突' }).waitFor();
  await page.screenshot({ path: join(out, 'conflict.png') });
  await click('关闭');
  const source = join(plates, 'RGB16-source.psd');
  await open(source);
  await click('通道编辑');
  await field('plane').selectOption({ label: 'Group / Gradient · 红 #7' });
  const channel = await download('Channel');
  const expected = await editPsdChannels(readFileSync(source), { edits: [{ layerId: 7, channel: 'red',
    edit({ data }) { for (let i = 0; i < data.length; i++) data[i] = 65535 - data[i]; } }] });
  assert.ok(channel.equals(expected.bytes));
  writeFileSync(join(out, 'Channel-reference.psd'), expected.bytes);
  await click('关闭');
  if (advanced) {
    const input = join(advanced, 'CMYK16-source.psd');
    await open(input);
    await click('通道编辑');
    await field('plane').selectOption({ label: 'Vermilion · 专色' });
    const spot = await download('Spot');
    const reference = await editPsdChannels(readFileSync(input), { edits: [{ channel: 'spot', spot: 'Vermilion',
      edit({ data }) { for (let i = 0; i < data.length; i++) data[i] = 65535 - data[i]; } }] });
    assert.ok(spot.equals(reference.bytes));
    await click('关闭');
    await open(join(advanced, 'Stack-source.psd'));
    await click('通道编辑');
    await field('plane').selectOption({ label: 'Smart · 智能滤镜蒙版 #8' });
    const mask = await download('Filter-mask');
    assert.ok(mask.equals(readFileSync(join(advanced, 'Mask-edited.psd'))));
    writeFileSync(join(out, 'Filter-reference.psd'), readFileSync(join(advanced, 'Mask-expected.psd')));
    await click('关闭');
  }
  await open(join(blend, 'Blend.psd'));
  await click('ICC 校色');
  const ref = readFileSync(join(blend, 'Japan.psd'));
  const icc = readPsd(ref, { skipLayerImageData: true, skipCompositeImageData: true }).imageResources.iccProfile;
  await field('profile').setInputFiles({ name: 'Japan.icc', mimeType: 'application/octet-stream', buffer: Buffer.from(icc) });
  await field('policy').selectOption('blend');
  assert.ok((await download('Blend-web')).equals(ref));
  assert.deepEqual(errors, []);
  console.log('Web downloads verified', browser.version());
} catch (e) {
  const page = browser?.contexts()[0]?.pages()[0];
  if (page) console.error((await page.locator('body').innerText()).slice(0, 1200));
  throw e;
} finally {
  await browser?.close();
  await server.close();
}
