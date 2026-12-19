/**
 * 用真实浏览器验证 web 编辑层：拖拽移动、改色/透明度、撤销重做、点选补 id、导出 .cgpkg。
 *
 * 运行：node tests/examples/verify-web-edit.mjs [package.cgpkg]
 * 需要先启动 `pnpm web:preview`（默认 http://127.0.0.1:4173/）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const require = createRequire(path.join(repo, 'packages', 'core', 'package.json'));
const { chromium } = require('playwright-core');

const outDir = path.join(here, 'web-edit-out');
const packageFile = process.argv[2] ?? path.join(here, 'items-out', 'items.cgpkg');
const base = process.env.WEB_URL ?? 'http://127.0.0.1:4173/';

fs.mkdirSync(outDir, { recursive: true });

const { unpackPackage } = await import(
  pathToFileURL(path.join(repo, 'packages/core/dist/package/browser.js')).href
);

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
  await page.screenshot({ path: path.join(outDir, name) });
  console.log(`截图 ${name}`);
};

const check = (label, ok, extra = '') => {
  console.log(`${ok ? '✔' : '✘'} ${label}${extra ? ` · ${extra}` : ''}`);
  if (!ok) process.exitCode = 1;
};

await page.goto(base, { waitUntil: 'load' });
await page.locator('input[type="file"]').first().setInputFiles(packageFile);
await page.waitForSelector('.tree-row', { timeout: 15000 });
await page.getByRole('button', { name: '结构拆解' }).click();
await page.waitForTimeout(500);
await shot('01-breakdown.png');

// ---- 1. SVG 以 <img> 渲染（源码不进 DOM），可移动项有包围盒 -------------------------
const svgImages = await page.locator('.bd-svg').count();
check('SVG 以 <img> 渲染', svgImages > 0, `${svgImages} 个`);
const inlineSvg = await page.locator('.bd-node svg').count();
check('拆解视图内没有内联 <svg>', inlineSvg === 0);
const itemBoxes = await page.locator('.svg-item-box').count();
check('可移动项包围盒', itemBoxes > 0, `${itemBoxes} 个`);

// ---- 2. 拖拽移动 -------------------------------------------------------------------
const firstBox = page.locator('.svg-item-box').first();
const itemLabel = await firstBox.locator('.svg-item-label').textContent();
const before = await firstBox.boundingBox();
await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
await page.mouse.down();
await page.mouse.move(before.x + before.width / 2 + 60, before.y + before.height / 2 + 30, { steps: 8 });
await shot('02-dragging.png');
await page.mouse.up();
await page.waitForTimeout(400);

const after = await firstBox.boundingBox();
const moved = Math.abs(after.x - before.x) > 10 || Math.abs(after.y - before.y) > 10;
check('拖拽后包围盒移动', moved, `${itemLabel} Δ=(${(after.x - before.x).toFixed(1)}, ${(after.y - before.y).toFixed(1)})`);
const dirty = await page.locator('.chip.warn', { hasText: '已修改' }).count();
check('工具栏标记已修改', dirty > 0);
await shot('03-after-drag.png');

// ---- 3. 撤销 / 重做 ----------------------------------------------------------------
await page.getByRole('button', { name: '撤销' }).click();
await page.waitForTimeout(400);
const undone = await page.locator('.svg-item-box').first().boundingBox();
check('撤销恢复原位', Math.abs(undone.x - before.x) < 2 && Math.abs(undone.y - before.y) < 2);
const chipAfterUndo = await page.locator('.chip.warn', { hasText: '已修改' }).count();
check('撤销后回到未修改状态', chipAfterUndo === 0);

await page.getByRole('button', { name: '重做' }).click();
await page.waitForTimeout(400);
const redone = await page.locator('.svg-item-box').first().boundingBox();
check('重做恢复移动', Math.abs(redone.x - after.x) < 2 && Math.abs(redone.y - after.y) < 2);

// ---- 4. 改颜色与透明度 --------------------------------------------------------------
await page.locator('.tree-row:has(.type-svg-item)').first().click();
await page.waitForTimeout(300);
const fillInput = page.locator('#edit-fill');
// 逐字输入：草稿态不应在中途被拒绝
await fillInput.click();
await fillInput.press('Control+A');
await fillInput.type('#00ff88', { delay: 30 });
await page.waitForTimeout(200);
const errorWhileTyping = await page.locator('.banner.error').count();
check('输入过程中不报错', errorWhileTyping === 0);
await fillInput.press('Enter');
await page.waitForTimeout(300);
const bannerAfterFill = await page.locator('.banner.error').count();
check('合法颜色被接受', bannerAfterFill === 0);

await fillInput.click();
await fillInput.press('Control+A');
await fillInput.type('url(#sky)', { delay: 20 });
await fillInput.press('Enter');
await page.waitForTimeout(300);
const gradientError = await page.locator('.banner.error').first().textContent();
check('渐变引用被拒绝', Boolean(gradientError && gradientError.includes('url(#sky)')), gradientError ?? '');

const opacityInput = page.locator('#edit-opacity');
await opacityInput.click();
await opacityInput.press('Control+A');
await opacityInput.type('0.3', { delay: 20 });
await opacityInput.press('Enter');
await page.waitForTimeout(300);
const opacityError = await page.locator('.banner.error').count();
check('合法透明度被接受', opacityError === 0);
await shot('04-edited-attributes.png');

// ---- 4b. 节点几何与颜色（文本节点） ---------------------------------------------------
await page.locator('.tree-row:has(.type-text)').first().click();
await page.waitForTimeout(300);
const captionBefore = await page.locator('.bd-node.bd-text').first().boundingBox();
await page.mouse.move(captionBefore.x + 20, captionBefore.y + captionBefore.height / 2);
await page.mouse.down();
await page.mouse.move(captionBefore.x + 20 + 80, captionBefore.y + captionBefore.height / 2 + 40, { steps: 6 });
await page.mouse.up();
await page.waitForTimeout(400);
const captionAfter = await page.locator('.bd-node.bd-text').first().boundingBox();
check(
  '拖拽文本节点移动位置',
  Math.abs(captionAfter.x - captionBefore.x - 80) < 3 && Math.abs(captionAfter.y - captionBefore.y - 40) < 3,
  `Δ=(${(captionAfter.x - captionBefore.x).toFixed(1)}, ${(captionAfter.y - captionBefore.y).toFixed(1)})`
);

const xInput = page.locator('#edit-frame-x');
await xInput.click();
await xInput.press('Control+A');
await xInput.type('40', { delay: 20 });
await xInput.press('Enter');
await page.waitForTimeout(300);
const xValue = await xInput.inputValue();
check('修改 frame.x 生效', xValue === '40', xValue);

const widthInput = page.locator('#edit-frame-width');
await widthInput.click();
await widthInput.press('Control+A');
await widthInput.type('-5', { delay: 20 });
await widthInput.press('Enter');
await page.waitForTimeout(300);
const widthError = await page.locator('.banner.error').first().textContent();
check('负宽度被拒绝', Boolean(widthError && widthError.includes('宽高')), widthError ?? '');

const colorInput = page.locator('#edit-node-color');
await colorInput.click();
await colorInput.press('Control+A');
await colorInput.type('#ff3366', { delay: 20 });
await colorInput.press('Enter');
await page.waitForTimeout(300);
check('修改文本颜色生效', (await colorInput.inputValue()) === '#ff3366');
await shot('04b-node-edited.png');

// ---- 5. 点选补 id --------------------------------------------------------------------
const itemCountBefore = await page.locator('.svg-item-box').count();
await page.getByRole('button', { name: '点选补 id' }).click();
await page.waitForTimeout(300);
// 点一个明显不属于任何可移动项的位置（右上角星星区域）
const svgNode = page.locator('.bd-node.bd-svg').first();
const nodeBox = await svgNode.boundingBox();
await page.mouse.move(nodeBox.x + nodeBox.width * 0.15, nodeBox.y + nodeBox.height * 0.15);
await page.waitForTimeout(300);
const hoverBox = await page.locator('.svg-pick-box').count();
check('点选模式显示悬停高亮', hoverBox > 0);
await shot('05-picking.png');
await page.mouse.click(nodeBox.x + nodeBox.width * 0.15, nodeBox.y + nodeBox.height * 0.15);
await page.waitForTimeout(400);
const itemCountAfter = await page.locator('.svg-item-box').count();
check('点选后新增可移动项', itemCountAfter === itemCountBefore + 1, `${itemCountBefore} → ${itemCountAfter}`);
await page.getByRole('button', { name: '点选补 id' }).click();
await shot('06-after-pick.png');

// ---- 6. 导出 .cgpkg -------------------------------------------------------------------
const [download] = await Promise.all([
  page.waitForEvent('download', { timeout: 120000 }),
  page.getByRole('button', { name: '导出 .cgpkg' }).click()
]);
const exportedPath = path.join(outDir, 'exported.cgpkg');
await download.saveAs(exportedPath);
await page.waitForTimeout(500);
const exportBanner = await page.locator('.banner').first().textContent();
console.log(`导出横幅：${exportBanner}`);
await shot('07-exported.png');

const bytes = new Uint8Array(fs.readFileSync(exportedPath));
const unpacked = unpackPackage(bytes);
check('导出的 .cgpkg 通过校验', unpacked.ok, unpacked.errors.map((e) => e.code).join(', '));
if (unpacked.ok && unpacked.data) {
  const svg = new TextDecoder().decode(unpacked.data.files.get('nodes/art.svg') ?? new Uint8Array());
  check('导出包内 SVG 含新增可移动项', /data-cg-item="item-\d+"/.test(svg));
  check('导出包内 SVG 含改后的颜色', svg.includes('#00ff88') || svg.toLowerCase().includes('#00ff88'));
  const moved2 = /translate\(([-\d.]+),([-\d.]+)\)/.exec(svg);
  console.log(`导出 SVG 中的 translate：${moved2 ? moved2[0] : '（无）'}`);

  const caption = unpacked.data.scene.root.children.find((node) => node.id === 'caption');
  check('导出场景保留文本节点几何改动', caption?.frame.x === 40, `x=${caption?.frame.x}`);
  check('导出场景保留文本颜色改动', caption?.style?.color === '#ff3366', String(caption?.style?.color));
}

console.log(`\n非本机网络请求：${externalRequests.length}`);
if (externalRequests.length > 0) console.log(externalRequests.slice(0, 10));
console.log(`控制台错误：${consoleErrors.length}`);
if (consoleErrors.length > 0) console.log(consoleErrors.slice(0, 10));
check('无外部网络请求', externalRequests.length === 0);
check('无控制台错误', consoleErrors.length === 0);

await browser.close();
console.log(`\n产物目录：${outDir}`);
