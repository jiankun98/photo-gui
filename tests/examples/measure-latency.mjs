/**
 * 测量 web 编辑器的「提交 → 画面更新」延迟，以及拖拽期间画面是否跟随。
 *
 * 运行：node tests/examples/measure-latency.mjs [package.cgpkg]
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const require = createRequire(path.join(repo, 'packages', 'core', 'package.json'));
const { chromium } = require('playwright-core');

const packageFile = process.argv[2] ?? path.join(here, 'scratch-out', 'from-scratch.cgpkg');
const base = process.env.WEB_URL ?? 'http://127.0.0.1:4173/';

const browser = await chromium.launch({ headless: true, executablePath: process.env.CG_CHROMIUM_EXECUTABLE });
const page = await browser.newPage({ viewport: { width: 1680, height: 1000 } });

await page.goto(base, { waitUntil: 'load' });
await page.locator('input[type="file"]').first().setInputFiles(packageFile);
await page.waitForSelector('.tree-row', { timeout: 15000 });
await page.getByRole('button', { name: '结构拆解' }).click();
await page.waitForTimeout(1500);

// 在页面里挂一个探针：记录每次重新挂载编译舞台的时刻
await page.evaluate(() => {
  window.__remounts = [];
  const host = document.querySelector('.stage-compiled');
  new MutationObserver(() => {
    window.__remounts.push(performance.now());
  }).observe(host, { childList: true });
});

const box = page.locator('.svg-item-box').first();
const bb = await box.boundingBox();

// --- 1. 拖拽期间：画面是否跟随 ---
await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
await page.mouse.down();
await page.mouse.move(bb.x + bb.width / 2 + 80, bb.y + bb.height / 2 + 40, { steps: 6 });
await page.waitForTimeout(200);
const remountsDuringDrag = await page.evaluate(() => window.__remounts.length);
const overlayMoved = await page.evaluate(() => {
  const el = document.querySelector('.svg-item-box');
  return el ? getComputedStyle(el).transform : null;
});
console.log(`拖拽中：重新挂载次数 ${remountsDuringDrag}，叠加框 transform = ${overlayMoved}`);
await page.mouse.up();
await page.waitForTimeout(600);
const remountsAfterDrag = await page.evaluate(() => window.__remounts.length);
console.log(`松手后：累计重新挂载 ${remountsAfterDrag} 次`);

// --- 2. 提交 → 画面更新 的延迟 ---
await page.evaluate(() => { window.__remounts = []; });
await page.locator('.tree-row:has(.type-svg-item)').first().click();
await page.waitForTimeout(400);

const fill = page.locator('#edit-fill');
await fill.click();
await fill.press('Control+A');
await fill.type('#ff00aa', { delay: 10 });
const t0 = Date.now();
await fill.press('Enter');
// 等到舞台真的重新挂载
await page.waitForFunction(() => (window.__remounts?.length ?? 0) > 0, { timeout: 20000 });
const remountMs = Date.now() - t0;

// 再等一帧，让画面真的画出来
const paintMs = await page.evaluate(async () => {
  const start = performance.now();
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return performance.now() - start;
});
console.log(`改 fill 提交 → 舞台重新挂载：${remountMs} ms（另加约 ${paintMs.toFixed(0)} ms 出帧）`);

await browser.close();
