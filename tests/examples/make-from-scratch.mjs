/**
 * 从 0 生成一张图：agent SDK 建场景 → 校验 → 编译 → 隔离渲染 → PNG / HTML / .cgpkg。
 *
 * 全程不读任何既有设计文件，只用代码描述场景，用来验证「智能体从零出图」这条链路。
 * 产物可以直接丢进 web 编辑器继续改（SVG 里带了 data-cg-item 可移动项）。
 *
 * 运行：node tests/examples/make-from-scratch.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const outDir = path.join(here, 'scratch-out');
const workDir = path.join(outDir, 'workspace');
const fontFile = path.join(here, 'ST20261217002', 'posters', 'fonts', 'XinGothic-W4S.ttf');

const { createProject } = await import(pathToFileURL(path.join(repo, 'packages/agent/dist/sdk/index.js')).href);

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const W = 1200;
const H = 900;
const executablePath = process.env.CG_CHROMIUM_EXECUTABLE;

function step(label) {
  console.log(`\n── ${label}`);
}
function must(result, label) {
  if (!result.ok) {
    console.error(`✘ ${label}`);
    for (const error of result.errors ?? []) {
      console.error(`   ${error.code}: ${error.message}`);
      if (error.suggestion) console.error(`   建议：${error.suggestion}`);
    }
    process.exit(1);
  }
  console.log(`✔ ${label}`);
  return result;
}

step('1. 创建空项目');
const project = await createProject({
  directory: workDir,
  canvas: { width: W, height: H, background: '#0d1b2a' },
  meta: { title: '从零生成验证', description: 'agent SDK 从空场景生成的测试图', language: 'zh-CN' },
  tokens: {
    '--ink': '#f4f1ea',
    '--ink-dim': '#9fb3c8',
    '--accent': '#e07a5f',
    '--ok': '#81b29a'
  }
});
console.log(`   revision ${project.revision} · ${project.directory}`);

step('2. 注册字体');
must(await project.addFont({
  id: 'font-cjk',
  file: fontFile,
  family: 'XinGothic W4S',
  weight: 400,
  style: 'normal',
  license: 'user-supplied',
  source: 'internal'
}), 'addFont');

step('3. 背景与卡片（box + style）');
must(await project.addBox({
  id: 'bg',
  frame: { x: 0, y: 0, width: W, height: H },
  style: {
    background:
      'radial-gradient(1200px 700px at 18% 8%, #24425f 0%, #0d1b2a 62%)'
  }
}), 'addBox bg');

must(await project.addBox({
  id: 'card',
  frame: { x: 72, y: 96, width: 1056, height: 708 },
  style: {
    background: 'linear-gradient(160deg, rgba(255,255,255,0.09), rgba(255,255,255,0.02))',
    border: '1px solid rgba(255,255,255,0.16)',
    borderRadius: '28px',
    boxShadow: '0 40px 90px rgba(0,0,0,0.45)'
  }
}), 'addBox card');

step('4. SVG 插画（带可移动项）');
const art = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 420" width="420" height="420">
  <defs>
    <linearGradient id="hill" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#81b29a"/>
      <stop offset="1" stop-color="#2f6f5b"/>
    </linearGradient>
  </defs>
  <circle cx="210" cy="210" r="196" fill="#16293d"/>
  <circle cx="210" cy="210" r="196" fill="none" stroke="#e07a5f" stroke-width="2" opacity="0.55"/>

  <g data-cg-item="sun" data-cg-kind="sun">
    <circle cx="300" cy="128" r="38" fill="#e07a5f"/>
    <circle cx="300" cy="128" r="58" fill="none" stroke="#e07a5f" stroke-width="2" opacity="0.4"/>
  </g>

  <g data-cg-item="hill" data-cg-kind="hill">
    <path d="M 34 320 Q 130 210 220 268 T 386 300 L 386 372 L 34 372 Z" fill="url(#hill)"/>
  </g>

  <g data-cg-item="house" data-cg-kind="house" fill="#f4f1ea">
    <rect x="150" y="252" width="96" height="72" rx="6"/>
    <path d="M 138 256 L 198 204 L 258 256 Z" fill="#e07a5f"/>
    <rect x="182" y="286" width="32" height="38" fill="#16293d"/>
  </g>

  <g data-cg-item="tree" data-cg-kind="tree">
    <rect x="76" y="286" width="14" height="58" fill="#7a5a44"/>
    <circle cx="83" cy="272" r="34" fill="#2f6f5b"/>
    <circle cx="62" cy="292" r="22" fill="#3d846c"/>
  </g>

  <g data-cg-item="bird" data-cg-kind="bird" stroke="#f4f1ea" stroke-width="3" fill="none" stroke-linecap="round">
    <path d="M 96 120 q 14 -14 28 0 q 14 -14 28 0"/>
    <path d="M 176 86 q 11 -11 22 0 q 11 -11 22 0"/>
  </g>
</svg>`;

must(await project.addSvg({
  id: 'art',
  frame: { x: 132, y: 180, width: 420, height: 420 },
  source: art,
  fit: 'contain'
}), 'addSvg art');

step('5. Canvas 2D 节点（固定种子）');
const script = `CG.registerCanvas('grain', async (env) => {
  const { ctx, width, height, rng } = env;
  ctx.clearRect(0, 0, width, height);
  for (let i = 0; i < 260; i += 1) {
    const x = rng() * width;
    const y = rng() * height;
    const r = 0.6 + rng() * 1.8;
    ctx.globalAlpha = 0.15 + rng() * 0.45;
    ctx.fillStyle = rng() > 0.5 ? '#f4f1ea' : '#9fb3c8';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
});`;

must(await project.addCanvas({
  id: 'grain',
  frame: { x: 72, y: 96, width: 1056, height: 708 },
  source: script,
  seed: 20261219
}), 'addCanvas grain');

step('6. 文字（真实字体）');
// 文本节点默认 white-space: normal，`\n` 会被折叠；多行文案必须显式声明 pre-wrap。
must(await project.addText({
  id: 'eyebrow',
  frame: { x: 610, y: 196, width: 460, height: 34 },
  text: 'CANVAS-GUI · 从零生成',
  fontAsset: 'font-cjk',
  style: { fontSize: 17, color: '#e07a5f', letterSpacing: '3px', fontWeight: 600 }
}), 'addText eyebrow');

must(await project.addText({
  id: 'title',
  frame: { x: 610, y: 244, width: 480, height: 150 },
  text: '智能体写场景，\n渲染器出图。',
  fontAsset: 'font-cjk',
  style: { fontSize: 52, lineHeight: '66px', color: '#f4f1ea', fontWeight: 700, whiteSpace: 'pre-wrap' }
}), 'addText title');

must(await project.addText({
  id: 'body',
  frame: { x: 610, y: 418, width: 460, height: 120 },
  text: '这份图由 agent SDK 从空场景生成：\n结构化节点 + 场景样式 + SVG + Canvas 2D，\n一次校验、一次编译、一次隔离渲染。',
  fontAsset: 'font-cjk',
  style: { fontSize: 17, lineHeight: '30px', color: '#9fb3c8', whiteSpace: 'pre-wrap' }
}), 'addText body');

step('7. 装饰条与角标');
must(await project.addBox({
  id: 'rule',
  frame: { x: 610, y: 566, width: 88, height: 4 },
  style: { background: '#e07a5f', borderRadius: '2px' }
}), 'addBox rule');

must(await project.addText({
  id: 'meta',
  frame: { x: 610, y: 592, width: 460, height: 30 },
  text: `${W} × ${H} · 12 个节点 · 2 份源码`,
  fontAsset: 'font-cjk',
  style: { fontSize: 14, color: '#81b29a' }
}), 'addText meta');

must(await project.addBox({
  id: 'chip',
  frame: { x: 610, y: 656, width: 172, height: 40 },
  style: { background: 'rgba(129,178,154,0.16)', border: '1px solid rgba(129,178,154,0.5)', borderRadius: '20px' }
}), 'addBox chip');

must(await project.addText({
  id: 'chip-label',
  frame: { x: 610, y: 666, width: 172, height: 22 },
  text: '确定性渲染',
  fontAsset: 'font-cjk',
  style: { fontSize: 14, color: '#81b29a', textAlign: 'center' }
}), 'addText chip-label');

step('8. 校验');
const validation = must(await project.validate(), 'validateScene');
if (validation.warnings.length > 0) {
  for (const warning of validation.warnings) console.log(`   警告 ${warning.code}: ${warning.message}`);
}
const summary = project.summary();
console.log(`   节点 ${summary.nodeCount} · 类型 ${JSON.stringify(summary.nodeTypes)}`);
console.log(`   源码 ${summary.sources.join(', ')}`);

step('9. 隔离渲染出图');
const pngPath = path.join(outDir, 'from-scratch.png');
const rendered = await project.render({ output: pngPath, report: path.join(outDir, 'render-report.json') });
must(rendered, 'render');
console.log(`   ${rendered.width}×${rendered.height} · sha256 ${rendered.sha256?.slice(0, 16)}…`);
console.log(`   字体 ${rendered.report.fonts.length} · 图片 ${rendered.report.images.length} · SVG ${rendered.report.svgs.length} · Canvas ${rendered.report.canvasNodes.length}`);
console.log(`   拦截请求 ${rendered.report.blockedRequests.length} · 页面错误 ${rendered.report.pageErrors.length}`);

step('10. 确定性复验（再渲染一次比对哈希）');
const again = await project.render({ buildDir: path.join(workDir, 'build2') });
must(again, 'render again');
console.log(`   两次 sha256 ${rendered.sha256 === again.sha256 ? '一致 ✔' : '不一致 ✘'}`);
if (rendered.sha256 !== again.sha256) process.exitCode = 1;

step('11. 导出独立 HTML 与 .cgpkg');
must(await project.exportHtml(path.join(outDir, 'from-scratch.html')), 'exportHtml');
must(await project.exportPackage(path.join(outDir, 'from-scratch.cgpkg'), { executablePath }), 'exportPackage');

console.log(`\n产物目录：${outDir}`);
for (const name of ['from-scratch.png', 'from-scratch.html', 'from-scratch.cgpkg']) {
  const file = path.join(outDir, name);
  if (fs.existsSync(file)) console.log(`  ${name} · ${fs.statSync(file).size} 字节`);
}
