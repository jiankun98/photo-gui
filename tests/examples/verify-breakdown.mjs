/**
 * 验证拆解视图现在渲染真实画面（而不是结构示意）。
 *
 * 运行：node tests/examples/verify-breakdown.mjs [package.cgpkg]
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const require = createRequire(path.join(repo, 'packages', 'core', 'package.json'));
const { chromium } = require('playwright-core');

const outDir = path.join(here, 'breakdown-out');
const packageFile = process.argv[2] ?? path.join(here, 'scratch-out', 'from-scratch.cgpkg');
const base = process.env.WEB_URL ?? 'http://127.0.0.1:4173/';

fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CG_CHROMIUM_EXECUTABLE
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

const check = (label, ok, extra = '') => {
  console.log(`${ok ? '✔' : '✘'} ${label}${extra ? ` · ${extra}` : ''}`);
  if (!ok) process.exitCode = 1;
};

await page.goto(base, { waitUntil: 'load' });
await page.locator('input[type="file"]').first().setInputFiles(packageFile);
await page.waitForSelector('.tree-row', { timeout: 15000 });
await page.getByRole('button', { name: '结构拆解' }).click();
await page.waitForTimeout(1500);
await page.screenshot({ path: path.join(outDir, '01-breakdown.png') });

// 真实画面：编译后的舞台挂载在 .stage-compiled 里
const mounted = await page.evaluate(() => {
  const host = document.querySelector('.stage-compiled');
  const stage = host?.firstElementChild;
  const shadow = stage?.shadowRoot;
  return {
    hasHost: Boolean(host),
    hasStage: Boolean(stage),
    hasShadow: Boolean(shadow),
    stageRect: stage ? [Math.round(stage.getBoundingClientRect().x), Math.round(stage.getBoundingClientRect().y), stage.offsetWidth, stage.offsetHeight] : null,
    nodeCount: shadow ? shadow.querySelectorAll('[data-cg-id]').length : 0,
    textCount: shadow ? shadow.querySelectorAll('[data-cg-text]').length : 0,
    canvasCount: shadow ? shadow.querySelectorAll('canvas').length : 0,
    svgCount: shadow ? shadow.querySelectorAll('[data-cg-svg]').length : 0,
    canvasPainted: (() => {
      const canvas = shadow?.querySelector('canvas');
      if (!canvas) return null;
      const ctx = canvas.getContext('2d');
      const data = ctx?.getImageData(0, 0, canvas.width, canvas.height).data;
      if (!data) return null;
      let painted = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) painted += 1;
      return painted;
    })(),
    bgStyle: (() => {
      const el = shadow?.querySelector('[data-cg-id="bg"]');
      return el ? getComputedStyle(el).backgroundImage : null;
    })(),
    cardShadow: (() => {
      const el = shadow?.querySelector('[data-cg-id="card"]');
      return el ? getComputedStyle(el).boxShadow : null;
    })()
  };
});

console.log(JSON.stringify(mounted, null, 2));
check('编译舞台已挂载', mounted.hasStage && mounted.hasShadow);
check('舞台尺寸等于画布', mounted.stageRect?.[2] === 1200 && mounted.stageRect?.[3] === 900, String(mounted.stageRect));
check('节点规则已生成', mounted.nodeCount >= 10, `${mounted.nodeCount} 个`);
check('文本节点存在', mounted.textCount >= 5, `${mounted.textCount} 个`);
check('渐变背景已应用', Boolean(mounted.bgStyle && mounted.bgStyle.includes('gradient')), mounted.bgStyle ?? '');
check('卡片阴影已应用', Boolean(mounted.cardShadow && mounted.cardShadow !== 'none'), mounted.cardShadow ?? '');
check('Canvas 脚本已执行并出图', (mounted.canvasPainted ?? 0) > 100, `${mounted.canvasPainted} 个不透明像素`);

// 叠加层仍然可交互
const itemBoxes = await page.locator('.svg-item-box').count();
check('可移动项包围盒仍在', itemBoxes > 0, `${itemBoxes} 个`);
const overlaysTransparent = await page.evaluate(() => {
  const node = document.querySelector('.bd-node');
  return node ? getComputedStyle(node).backgroundColor : null;
});
check('叠加层不再画假底色', overlaysTransparent === 'rgba(0, 0, 0, 0)', String(overlaysTransparent));

// 回归：可移动项框必须能被打中，即使它被后绘制的节点盖住。
// （曾因给 .bd-node 加 z-index 形成层叠上下文，导致 item 框被 Canvas 节点遮住、拖不动。）
const hit = await page.evaluate(() => {
  const box = document.querySelector('.svg-item-box');
  if (!box) return null;
  const r = box.getBoundingClientRect();
  const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  return el ? el.className : null;
});
check('可移动项框可被命中', typeof hit === 'string' && hit.includes('svg-item-box'), String(hit));

const boxBefore = await page.locator('.svg-item-box').first().boundingBox();
await page.mouse.move(boxBefore.x + boxBefore.width / 2, boxBefore.y + boxBefore.height / 2);
await page.mouse.down();
await page.mouse.move(boxBefore.x + boxBefore.width / 2 + 60, boxBefore.y + boxBefore.height / 2 + 30, { steps: 6 });
await page.waitForTimeout(150);
const midDrag = await page.evaluate(() => {
  const el = document.querySelector('.svg-item-box');
  return { cls: el?.className ?? '', transform: el ? getComputedStyle(el).transform : null };
});
check('拖拽中有实时预览', midDrag.cls.includes('dragging') && midDrag.transform !== 'none', midDrag.transform ?? '');
await page.mouse.up();
await page.waitForTimeout(500);
const boxAfter = await page.locator('.svg-item-box').first().boundingBox();
check(
  '拖拽后位置已提交',
  Math.abs(boxAfter.x - boxBefore.x) > 10 || Math.abs(boxAfter.y - boxBefore.y) > 10,
  `Δ=(${(boxAfter.x - boxBefore.x).toFixed(1)}, ${(boxAfter.y - boxBefore.y).toFixed(1)})`
);
await page.screenshot({ path: path.join(outDir, '02-after-drag.png') });

await page.locator('.tree-row:has(.type-svg-item)').first().click();
await page.waitForTimeout(400);
await page.screenshot({ path: path.join(outDir, '03-item-selected.png') });

console.log(`\n非本机网络请求：${externalRequests.length}`);
console.log(`控制台错误：${consoleErrors.length}`);
if (consoleErrors.length > 0) console.log(consoleErrors.slice(0, 8));
check('无外部网络请求', externalRequests.length === 0);
check('无控制台错误', consoleErrors.length === 0);

await browser.close();
console.log(`\n产物目录：${outDir}`);
