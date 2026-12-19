/**
 * 试验脚本：用 ST20261217002 的成品 `posters/poster-v.html` 检验 canvas-gui 工具链。
 *
 * A. 静态检查：把海报的 CSS / SVG / script 交给 core/schema 的源码检查。
 * B. style 覆盖：统计海报 CSS 声明里有多少能进节点 style、多少必须留在场景级 CSS。
 * C. 重建：用 agent SDK 按 canvas-gui 模型重建同一张海报，校验 → 编译 → 渲染，
 *    并与随包交付的 poster-v.png 做尺寸与像素对比。
 *
 * 运行：node tests/examples/probe-canvas-gui.mjs
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const posterDir = path.join(here, 'ST20261217002', 'posters');
const require = createRequire(path.join(repo, 'packages', 'core', 'package.json'));
const { PNG } = require('pngjs');

const schema = await import(pathToFileURL(path.join(repo, 'packages/core/dist/schema/index.js')).href);
const { createProject } = await import(pathToFileURL(path.join(repo, 'packages/agent/dist/sdk/index.js')).href);

const html = await fs.readFile(path.join(posterDir, 'poster-v.html'), 'utf8');
const css = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)][0][1];
const svg = [...html.matchAll(/<svg\b[\s\S]*?<\/svg>/gi)][0][0];
const script = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)][0][1];

function section(title) {
  console.log(`\n========== ${title} ==========`);
}

// ---------- A. 静态检查 ----------
section('A. core/schema 静态源码检查');
const cssErrors = schema.checkCssSource(css, 'nodes/poster.css');
console.log(`CSS 检查错误 ${cssErrors.length} 条`);
for (const error of cssErrors.slice(0, 8)) console.log(`  - ${error.code}: ${error.message}`);

const svgErrors = schema.checkSvgSource(svg, 'nodes/scene.svg');
console.log(`SVG 检查错误 ${svgErrors.length} 条`);
for (const error of svgErrors.slice(0, 8)) console.log(`  - ${error.code}: ${error.message}`);

const scriptErrors = schema.checkCanvasSource(script, 'nodes/poster.js', { expectedId: 'poster' });
console.log(`页面脚本按 Canvas 协议检查错误 ${scriptErrors.length} 条`);
for (const error of scriptErrors.slice(0, 12)) console.log(`  - ${error.code}: ${error.message}`);

// ---------- B. style 覆盖率 ----------
section('B. 节点 style 开放集合覆盖率');
const declarations = [];
for (const match of css.matchAll(/([a-zA-Z-]+)\s*:\s*([^;{}]+)[;}]/g)) {
  const property = match[1].trim();
  if (property.startsWith('--')) continue;
  declarations.push({ property, value: match[2].trim() });
}
const rejected = new Map();
const accepted = new Map();
for (const declaration of declarations) {
  const check = schema.checkStyleProperty(declaration.property.toLowerCase());
  const bucket = check.rejected ? rejected : accepted;
  bucket.set(declaration.property, (bucket.get(declaration.property) ?? 0) + 1);
}
console.log(`声明总数 ${declarations.length}`);
console.log(`可进节点 style 的属性 ${accepted.size} 种：${[...accepted.keys()].join(', ')}`);
console.log(`被节点 style 拒绝、必须留在场景级 CSS 的属性 ${rejected.size} 种：`);
for (const [property, count] of rejected) {
  const check = schema.checkStyleProperty(property.toLowerCase());
  console.log(`  - ${property} (${count}) → ${check.suggestion}`);
}

// ---------- C. 用 canvas-gui 模型重建 ----------
section('C. 用 agent SDK 重建海报并渲染');
const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'cg-poster-'));
const project = await createProject({
  directory: path.join(workspace, 'ws'),
  canvas: { width: 1242, height: 1660, background: '#06101F' },
  meta: { title: '圣诞快乐 · 星垂 — ST20261217002' }
});

await project.addFont({
  id: 'font-pop',
  file: path.join(posterDir, 'fonts', 'popbold_subset.ttf'),
  family: 'Joyfonts-PopGB Bold',
  weight: 400,
  license: 'user-supplied'
});
await project.addFont({
  id: 'font-xin',
  file: path.join(posterDir, 'fonts', 'XinGothic-W4S.ttf'),
  family: 'XinGothic W4S',
  weight: 400,
  license: 'user-supplied'
});

// 场景 SVG：原样作为不透明源码，fit=contain 铺满画布
await project.addSvg({
  id: 'scene',
  frame: { x: 0, y: 0, width: 1242, height: 1660 },
  source: svg.replace('<svg id="scene"', '<svg'),
  fit: 'contain'
});

// 文字节点：几何走 frame，排版走 style；只有 transform 需要场景级 CSS
await project.addText({
  id: 'eyebrow',
  frame: { x: 84, y: 73, width: 1074, height: 46 },
  text: '平安夜',
  fontAsset: 'font-xin',
  style: { fontSize: 35, fontWeight: 700, lineHeight: '46px', letterSpacing: '0.06em', color: '#EDF4FC', textAlign: 'left' }
});
await project.addText({
  id: 'topRight',
  frame: { x: 84, y: 84, width: 1074, height: 30 },
  text: 'all is calm, all is bright',
  fontAsset: 'font-xin',
  style: { fontSize: 24, lineHeight: '30px', letterSpacing: '0.12em', color: '#B7CCE0', textAlign: 'right' }
});
await project.addText({
  id: 'title',
  frame: { x: 0, y: 1232, width: 1242, height: 236 },
  text: '圣诞快乐',
  fontAsset: 'font-pop',
  style: {
    fontSize: 236,
    lineHeight: '236px',
    letterSpacing: 8,
    textAlign: 'center',
    whiteSpace: 'nowrap',
    color: 'transparent',
    webkitTextFillColor: 'transparent',
    webkitTextStroke: '17px #FBF6E9',
    paintOrder: 'stroke fill',
    backgroundImage: 'linear-gradient(180deg,#1C5643 0%,#10402F 52%,#0A2E24 100%)',
    backgroundSize: '100% 100%',
    backgroundRepeat: 'no-repeat',
    backgroundClip: 'text',
    filter: 'drop-shadow(0 9px 0 rgba(15,42,68,.42))'
  }
});
await project.addText({
  id: 'en',
  frame: { x: 0, y: 1494, width: 1242, height: 76 },
  text: 'Merry Christmas',
  fontAsset: 'font-pop',
  style: { fontSize: 68, lineHeight: '76px', letterSpacing: '0.05em', color: '#10382C', textAlign: 'center' }
});
await project.addText({
  id: 'colophon',
  frame: { x: 0, y: 1573, width: 1242, height: 40 },
  text: '字玩卡通POP 大粗',
  fontAsset: 'font-xin',
  style: { fontSize: 40, lineHeight: '40px', letterSpacing: '0.02em', color: '#123C33', textAlign: 'center' }
});

// 场景级 CSS：承载节点 style 拒绝的变换声明
await project.setStylesheet(
  'poster-layout',
  '[data-cg-id="title"]{transform:translateX(9.5px)}'
);

const validation = await project.validate();
console.log(`场景校验 ok=${validation.ok} errors=${validation.errors.length} warnings=${validation.warnings.length}`);
for (const error of validation.errors.slice(0, 10)) {
  console.log(`  - ${error.code} @ ${error.path ?? ''}: ${error.message}`);
}

const render = await project.render({
  output: path.join(workspace, 'rebuilt.png'),
  executablePath: process.env.CG_CHROMIUM_EXECUTABLE
});
console.log(`渲染 ok=${render.ok} errors=${render.errors.length}`);
for (const error of render.errors.slice(0, 10)) console.log(`  - ${error.code}: ${error.message}`);
for (const warning of render.warnings.slice(0, 10)) console.log(`  ! ${warning.code}: ${warning.message}`);
console.log(`输出 ${render.width}x${render.height} sha256=${render.sha256 ?? '-'}`);
console.log(`被拦截的外部请求 ${render.report.blockedRequests.length} 条`);
console.log(`字体状态 ${JSON.stringify(render.report.fonts)}`);

// ---------- 对比 ----------
section('D. 与随包交付的 poster-v.png 对比');
const reference = PNG.sync.read(await fs.readFile(path.join(posterDir, 'poster-v.png')));
console.log(`参考图 ${reference.width}x${reference.height}`);
if (render.ok) {
  const rebuilt = PNG.sync.read(await fs.readFile(path.join(workspace, 'rebuilt.png')));
  console.log(`重建图 ${rebuilt.width}x${rebuilt.height}`);
  const total = reference.width * reference.height;
  let differing = 0;
  let sumAbs = 0;
  for (let i = 0; i < total * 4; i += 4) {
    const dr = Math.abs(reference.data[i] - rebuilt.data[i]);
    const dg = Math.abs(reference.data[i + 1] - rebuilt.data[i + 1]);
    const db = Math.abs(reference.data[i + 2] - rebuilt.data[i + 2]);
    if (dr + dg + db > 0) differing += 1;
    sumAbs += dr + dg + db;
  }
  console.log(`不同像素占比 ${((differing / total) * 100).toFixed(2)}%`);
  console.log(`平均每像素通道差 ${(sumAbs / (total * 3)).toFixed(3)}`);
}

console.log(`\n工作区：${workspace}`);
