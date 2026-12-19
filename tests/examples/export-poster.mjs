/**
 * 把 ST20261217002 的 poster-v.html 按 canvas-gui 模型重建，并导出正式产物：
 *   - poster-rebuilt.png      目标尺寸 PNG
 *   - poster-rebuilt.html     独立自包含 HTML（只读交付物，不能回读）
 *   - poster-rebuilt.cgpkg    设计文件（可无损导回工作区继续编辑）
 *   - compare.png             与随包交付的 poster-v.png 并排对比
 *
 * 运行：
 *   CG_CHROMIUM_EXECUTABLE="C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" \
 *     node tests/examples/export-poster.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const posterDir = path.join(here, 'ST20261217002', 'posters');
const outDir = path.join(here, 'canvas-gui-out');
const require = createRequire(path.join(repo, 'packages', 'core', 'package.json'));
const { PNG } = require('pngjs');
const { createProject } = await import(pathToFileURL(path.join(repo, 'packages/agent/dist/sdk/index.js')).href);

const chromium = process.env.CG_CHROMIUM_EXECUTABLE;

// ---------- 读取原成品 ----------
const html = fs.readFileSync(path.join(posterDir, 'poster-v.html'), 'utf8');
const svg = [...html.matchAll(/<svg\b[\s\S]*?<\/svg>/gi)][0][0];
const css = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)][0][1];

// 标题的斜星条纹理是一个 data:image/svg+xml 的 background-image。
// 节点 style 禁止 data:（ADR 0009），但场景级 CSS 只禁远程 url()，所以放进场景样式表。
const titleRule = /#title\s*\{([\s\S]*?)\}/.exec(css)?.[1] ?? '';
const titleBackgroundImage = /background-image\s*:\s*([^\n]*);/.exec(titleRule)?.[1]?.trim();
if (!titleBackgroundImage) throw new Error('未能从原 CSS 提取 #title 的 background-image');

// ---------- 重建场景 ----------
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-export-'));
const project = await createProject({
  directory: path.join(workspace, 'ws'),
  canvas: { width: 1242, height: 1660, background: '#06101F' },
  meta: { title: '圣诞快乐 · 星垂 — ST20261217002（canvas-gui 重建）' }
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

await project.addSvg({
  id: 'scene',
  frame: { x: 0, y: 0, width: 1242, height: 1660 },
  source: svg.replace('<svg id="scene"', '<svg'),
  fit: 'contain'
});

const texts = [
  {
    id: 'eyebrow',
    frame: { x: 84, y: 73, width: 1074, height: 46 },
    text: '平安夜',
    fontAsset: 'font-xin',
    style: { fontSize: 35, fontWeight: 700, lineHeight: '46px', letterSpacing: '0.06em', color: '#EDF4FC', textAlign: 'left' }
  },
  {
    id: 'topRight',
    frame: { x: 84, y: 84, width: 1074, height: 30 },
    text: 'all is calm, all is bright',
    fontAsset: 'font-xin',
    style: { fontSize: 24, lineHeight: '30px', letterSpacing: '0.12em', color: '#B7CCE0', textAlign: 'right' }
  },
  {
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
      filter: 'drop-shadow(0 9px 0 rgba(15,42,68,.42))'
    }
  },
  {
    id: 'en',
    frame: { x: 0, y: 1494, width: 1242, height: 76 },
    text: 'Merry Christmas',
    fontAsset: 'font-pop',
    style: { fontSize: 68, lineHeight: '76px', letterSpacing: '0.05em', color: '#10382C', textAlign: 'center' }
  },
  {
    id: 'colophon',
    frame: { x: 0, y: 1573, width: 1242, height: 40 },
    text: '字玩卡通POP 大粗',
    fontAsset: 'font-xin',
    style: { fontSize: 40, lineHeight: '40px', letterSpacing: '0.02em', color: '#123C33', textAlign: 'center' }
  }
];
for (const node of texts) {
  const result = await project.addText(node);
  if (!result.ok) throw new Error(`addText ${node.id} failed: ${JSON.stringify(result.error)}`);
}
await project.setStylesheet(
  'poster-layout',
  [
    '[data-cg-id="title"]{',
    'transform:translateX(9.5px);',
    `background-image:${titleBackgroundImage};`,
    'background-size:100% 100%,100% 100%;',
    'background-repeat:no-repeat;',
    '-webkit-background-clip:text;background-clip:text',
    '}'
  ].join('\n')
);

const validation = await project.validate();
console.log(`校验 ok=${validation.ok} errors=${validation.errors.length}`);
if (!validation.ok) {
  for (const error of validation.errors) console.log(`  - ${error.code}: ${error.message}`);
  process.exit(1);
}

// ---------- 导出 ----------
fs.mkdirSync(outDir, { recursive: true });
const pngPath = path.join(outDir, 'poster-rebuilt.png');
const htmlPath = path.join(outDir, 'poster-rebuilt.html');
const pkgPath = path.join(outDir, 'poster-rebuilt.cgpkg');

const png = await project.exportPng(pngPath, { executablePath: chromium });
console.log(`PNG   ok=${png.ok} ${png.width}x${png.height} sha256=${png.sha256 ?? '-'}`);
for (const error of png.errors) console.log(`  - ${error.code}: ${error.message}`);

const standalone = await project.exportHtml(htmlPath, { standalone: true });
console.log(`HTML  ok=${standalone.ok} bytes=${standalone.bytes}`);
for (const error of standalone.errors) console.log(`  - ${error.code}: ${error.message}`);

const pkg = await project.exportPackage(pkgPath, { executablePath: chromium });
console.log(`PKG   ok=${pkg.ok} bytes=${pkg.bytes} sha256=${pkg.sha256 ?? '-'}`);
for (const error of pkg.errors) console.log(`  - ${error.code}: ${error.message}`);

// ---------- 并排对比 ----------
if (png.ok) {
  const reference = PNG.sync.read(fs.readFileSync(path.join(posterDir, 'poster-v.png')));
  const rebuilt = PNG.sync.read(fs.readFileSync(pngPath));
  const gap = 24;
  const width = reference.width + gap + rebuilt.width;
  const height = Math.max(reference.height, rebuilt.height);
  const compare = new PNG({ width, height });
  compare.data.fill(255);
  for (let i = 3; i < compare.data.length; i += 4) compare.data[i] = 255;

  PNG.bitblt(reference, compare, 0, 0, reference.width, reference.height, 0, 0);
  PNG.bitblt(rebuilt, compare, 0, 0, rebuilt.width, rebuilt.height, reference.width + gap, 0);

  const comparePath = path.join(outDir, 'compare.png');
  fs.writeFileSync(comparePath, PNG.sync.write(compare));
  console.log(`对比图 ${comparePath} (左=原 poster-v.png，右=canvas-gui 重建)`);
}

console.log(`\n产物目录：${outDir}`);
console.log(`临时工作区：${workspace}`);
