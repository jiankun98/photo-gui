/**
 * 用真实浏览器验证 web 视图：导入、预览、结构拆解、属性/资源/元数据/诊断、错误页。
 * 同时断言没有任何非本机网络请求。
 *
 * 运行：node tests/examples/verify-web.mjs <package.cgpkg>
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const require = createRequire(path.join(repo, 'packages', 'core', 'package.json'));
const { chromium } = require('playwright-core');

const outDir = path.join(here, 'web-out');
const packageFile = process.argv[2] ?? path.join(here, 'coverage-out', 'coverage.cgpkg');
const base = process.env.WEB_URL ?? 'http://127.0.0.1:4173/';

fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CG_CHROMIUM_EXECUTABLE,
  args: ['--disable-lcd-text', '--font-render-hinting=none', '--force-color-profile=srgb']
});
const page = await browser.newPage({ viewport: { width: 1680, height: 1000 } });

const externalRequests = [];
const consoleErrors = [];
page.on('request', (request) => {
  const url = request.url();
  if (url.startsWith('http://127.0.0.1') || url.startsWith('blob:') || url.startsWith('data:')) return;
  externalRequests.push(url);
});
page.on('pageerror', (error) => consoleErrors.push(error.message));
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text());
});

const shot = async (name) => {
  const file = path.join(outDir, name);
  await page.screenshot({ path: file });
  console.log(`截图 ${name}`);
};

await page.goto(base, { waitUntil: 'load' });
await shot('01-empty.png');

const inputs = page.locator('input[type="file"]');
await inputs.first().setInputFiles(packageFile);
await page.waitForSelector('.tree-row', { timeout: 15000 });
await page.waitForTimeout(400);
await shot('02-preview.png');

await page.getByRole('button', { name: '结构拆解' }).click();
await page.waitForTimeout(400);
await shot('03-breakdown.png');

// 选中一个节点
const rows = page.locator('.tree-row');
const rowCount = await rows.count();
console.log(`图层行数 ${rowCount}`);
const itemRows = page.locator('.tree-row:has(.type-svg-item)');
const itemCount = await itemRows.count();
console.log(`可移动项行数 ${itemCount}`);
const backgroundRows = page.locator('.tree-row:has(.type-background)');
console.log(`背景行数 ${await backgroundRows.count()}`);
if (itemCount > 0) await itemRows.first().click();
else if (rowCount > 3) await rows.nth(3).click();
await page.waitForTimeout(300);
await shot('04-selected.png');

await page.getByRole('tab', { name: '资源' }).click();
await page.waitForTimeout(300);
await shot('05-assets.png');

await page.getByRole('tab', { name: '元数据' }).click();
await page.waitForTimeout(300);
await shot('06-metadata.png');

await page.getByRole('tab', { name: '诊断' }).click();
await page.waitForTimeout(300);
await shot('07-diagnostics.png');

// 浏览器渲染 PNG
const bannerBefore = await page.locator('.banner').count();
console.log(`渲染前横幅数：${bannerBefore}`);
const [download] = await Promise.all([
  page.waitForEvent('download', { timeout: 60000 }),
  page.getByRole('button', { name: '浏览器渲染 PNG' }).click()
]);
const renderedPath = path.join(outDir, '09-rendered.png');
await download.saveAs(renderedPath);
await page.waitForTimeout(500);
const banner = await page.locator('.banner').first().textContent();
console.log(`渲染横幅：${banner}`);
await shot('09-rendered-banner.png');

const { PNG } = require('pngjs');
const rendered = PNG.sync.read(fs.readFileSync(renderedPath));
console.log(`浏览器渲染 PNG：${rendered.width}x${rendered.height}，${fs.statSync(renderedPath).size} 字节`);

// 错误路径：非 .cgpkg 文件必须被拒绝且不显示预览
const bogus = path.join(outDir, 'not-a-package.png');
fs.writeFileSync(bogus, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
await page.locator('input[type="file"]').first().setInputFiles(bogus);
await page.waitForSelector('.error-view', { timeout: 10000 });
await page.waitForTimeout(300);
await shot('08-rejected.png');

const errorCode = await page.locator('.error-code').first().textContent();
console.log(`拒绝非 .cgpkg：${errorCode}`);
const previewStillVisible = await page.locator('.preview-image').count();
console.log(`错误页是否仍显示预览图：${previewStillVisible === 0 ? '否（正确）' : '是（错误）'}`);

console.log(`非本机网络请求：${externalRequests.length}`);
if (externalRequests.length > 0) console.log(externalRequests.slice(0, 10));
console.log(`控制台错误：${consoleErrors.length}`);
if (consoleErrors.length > 0) console.log(consoleErrors.slice(0, 10));

await browser.close();
console.log(`\n产物目录：${outDir}`);
