/**
 * 全新画板上的能力覆盖试验：
 *   A. SVG 元素与特性全覆盖
 *   B. Canvas 2D 绘制 API 全覆盖
 *   C. CSS 常用属性（颜色 / 阴影 / 边框 / 背景 / 滤镜 / 裁剪 / 排版）全覆盖
 *
 * 运行：
 *   CG_CHROMIUM_EXECUTABLE="C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" \
 *     node tests/examples/probe-coverage.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const outDir = path.join(here, 'coverage-out');
const require = createRequire(path.join(repo, 'packages', 'core', 'package.json'));
const { PNG } = require('pngjs');
const { createProject } = await import(pathToFileURL(path.join(repo, 'packages/agent/dist/sdk/index.js')).href);

const FONT_CJK = path.join(here, 'ST20261217002', 'posters', 'fonts', 'XinGothic-W4S.ttf');
const FONT_POP = path.join(here, 'ST20261217002', 'posters', 'fonts', 'popbold_subset.ttf');

const W = 1600;
const H = 4480;

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-coverage-'));
const project = await createProject({
  directory: path.join(workspace, 'ws'),
  canvas: { width: W, height: H, background: '#f5f1e8' },
  meta: { title: 'canvas-gui 能力覆盖画板' }
});

// ---------- 资源 ----------
function checkerPng(size) {
  const png = new PNG({ width: size, height: size });
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const i = (y * size + x) * 4;
      const on = ((x >> 3) + (y >> 3)) % 2 === 0;
      png.data[i] = on ? 233 : 60;
      png.data[i + 1] = on ? 196 : 72;
      png.data[i + 2] = on ? 106 : 120;
      png.data[i + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}
const imageFile = path.join(workspace, 'checker.png');
fs.writeFileSync(imageFile, checkerPng(64));
await project.addImageAsset({ id: 'img-checker', file: imageFile, license: 'user-supplied' });
await project.addFont({ id: 'font-cjk', file: FONT_CJK, family: 'XinGothic W4S', weight: 400, license: 'user-supplied' });
await project.addFont({ id: 'font-pop', file: FONT_POP, family: 'Joyfonts Pop Bold', weight: 400, license: 'user-supplied' });

const sectionTitle = async (id, y, text) =>
  project.addText({
    id,
    frame: { x: 40, y, width: W - 80, height: 56 },
    text,
    fontAsset: 'font-cjk',
    style: { fontSize: 34, fontWeight: 700, color: '#1d1a16', letterSpacing: 2, textAlign: 'left' }
  });

// =====================================================================
// A. SVG
// =====================================================================
await sectionTitle('sec-svg', 40, 'A. SVG 元素与特性');

const SVG_ELEMENTS = [
  'svg', 'title', 'desc', 'style', 'defs', 'g', 'symbol', 'use',
  'linearGradient', 'radialGradient', 'stop', 'pattern',
  'clipPath', 'mask', 'filter',
  'feGaussianBlur', 'feOffset', 'feFlood', 'feComposite', 'feMerge', 'feMergeNode',
  'feColorMatrix', 'feTurbulence', 'feDisplacementMap', 'feBlend',
  'marker', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path',
  'text', 'tspan', 'image'
];
const SVG_ATTRIBUTES = [
  'viewBox', 'width', 'height', 'x', 'y', 'rx', 'ry', 'cx', 'cy', 'r', 'x1', 'y1', 'x2', 'y2',
  'points', 'd', 'transform', 'opacity', 'fill', 'fill-opacity', 'stroke', 'stroke-width',
  'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-opacity',
  'style', 'class', 'href', 'offset', 'stop-color', 'stop-opacity', 'gradientUnits',
  'patternUnits', 'patternTransform', 'clip-path', 'mask', 'filter', 'marker-end', 'marker-start',
  'font-family', 'font-size', 'text-anchor', 'dx', 'dy', 'preserveAspectRatio', 'gradientTransform',
  'in', 'in2', 'result', 'stdDeviation', 'dx', 'dy', 'flood-color', 'flood-opacity', 'type', 'values',
  'baseFrequency', 'numOctaves', 'scale', 'mode', 'orient', 'refX', 'refY', 'markerWidth', 'markerHeight'
];

const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" width="1600" height="1000">
  <title>SVG 元素覆盖</title>
  <desc>覆盖结构、图形、文本、渐变、图案、裁剪、蒙版、滤镜、标记、符号与图片</desc>
  <style>
    .swatch { stroke: #1d1a16; stroke-width: 2; }
    .label { font-family: 'CG Font font-cjk'; font-size: 20px; fill: #1d1a16; }
    .dashed { stroke-dasharray: 10 6; }
  </style>
  <defs>
    <linearGradient id="lg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#b5432f"/>
      <stop offset="0.5" stop-color="#f5e6c8"/>
      <stop offset="1" stop-color="#1c5643"/>
    </linearGradient>
    <radialGradient id="rg" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#ffffff"/>
      <stop offset="1" stop-color="#1c5643"/>
    </radialGradient>
    <linearGradient id="maskGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffffff"/>
      <stop offset="1" stop-color="#000000"/>
    </linearGradient>
    <pattern id="pat" width="24" height="24" patternUnits="userSpaceOnUse" patternTransform="rotate(30)">
      <rect width="12" height="24" fill="#b5432f"/>
      <rect x="12" width="12" height="24" fill="#f5f1e8"/>
    </pattern>
    <clipPath id="clipCircle"><circle cx="0" cy="0" r="60"/></clipPath>
    <mask id="fadeMask"><rect x="0" y="0" width="300" height="200" fill="url(#maskGrad)"/></mask>
    <filter id="blur" x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur stdDeviation="6"/>
    </filter>
    <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%">
      <feFlood flood-color="#1d1a16" flood-opacity="0.45" result="flood"/>
      <feComposite in="flood" in2="SourceAlpha" operator="in" result="mask"/>
      <feOffset in="mask" dx="6" dy="8" result="offset"/>
      <feGaussianBlur in="offset" stdDeviation="4" result="blurred"/>
      <feMerge>
        <feMergeNode in="blurred"/>
        <feMergeNode in="SourceGraphic"/>
      </feMerge>
    </filter>
    <filter id="tint" x="0" y="0" width="100%" height="100%">
      <feColorMatrix type="matrix" values="1 0 0 0 0  0 0.6 0 0 0  0 0 0.4 0 0  0 0 0 1 0"/>
    </filter>
    <filter id="warp" x="0" y="0" width="100%" height="100%">
      <feTurbulence type="fractalNoise" baseFrequency="0.02" numOctaves="2" result="noise"/>
      <feDisplacementMap in="SourceGraphic" in2="noise" scale="14" xChannelSelector="R" yChannelSelector="G"/>
    </filter>
    <filter id="blend" x="0" y="0" width="100%" height="100%">
      <feBlend mode="multiply" in="SourceGraphic" in2="SourceGraphic"/>
    </filter>
    <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
      <path d="M 0 0 L 10 5 L 0 10 z" fill="#1d1a16"/>
    </marker>
    <symbol id="star" viewBox="0 0 100 100">
      <polygon points="50,4 62,38 98,38 69,60 80,96 50,74 20,96 31,60 2,38 38,38" fill="#f5e6c8" stroke="#b5432f" stroke-width="4" stroke-linejoin="round"/>
    </symbol>
  </defs>

  <g transform="translate(40,40)">
    <rect class="swatch" x="0" y="0" width="160" height="120" rx="18" ry="18" fill="url(#lg)"/>
    <text class="label" x="0" y="150">rect + rx/ry + linearGradient</text>
  </g>
  <g transform="translate(240,40)">
    <circle class="swatch" cx="80" cy="60" r="60" fill="url(#rg)"/>
    <text class="label" x="0" y="150">circle + radialGradient</text>
  </g>
  <g transform="translate(440,40)">
    <ellipse class="swatch" cx="90" cy="60" rx="90" ry="55" fill="url(#pat)"/>
    <text class="label" x="0" y="150">ellipse + pattern</text>
  </g>
  <g transform="translate(660,40)">
    <line class="swatch dashed" x1="0" y1="20" x2="180" y2="20" marker-start="url(#arrow)" marker-end="url(#arrow)"/>
    <line class="swatch" x1="0" y1="60" x2="180" y2="60" stroke-linecap="round" stroke-width="10"/>
    <line class="swatch" x1="0" y1="100" x2="180" y2="100" stroke-linejoin="miter" stroke-width="8" stroke-opacity="0.6"/>
    <text class="label" x="0" y="150">line + marker + dash</text>
  </g>
  <g transform="translate(880,40)">
    <polyline class="swatch" points="0,100 40,20 80,80 120,10 180,90" fill="none"/>
    <text class="label" x="0" y="150">polyline</text>
  </g>
  <g transform="translate(1100,40)">
    <polygon class="swatch" points="90,5 175,115 5,115" fill="#1c5643" fill-opacity="0.8"/>
    <text class="label" x="0" y="150">polygon</text>
  </g>
  <g transform="translate(1320,40)">
    <use href="#star" x="0" y="0" width="140" height="140"/>
    <text class="label" x="0" y="150">symbol + use</text>
  </g>

  <g transform="translate(40,240)">
    <path class="swatch" d="M 0 60 L 60 10 H 120 V 70 C 150 90 170 40 200 60 S 240 110 260 60 Q 290 10 320 60 T 360 60 A 30 30 0 0 1 400 60 Z" fill="#f5e6c8"/>
    <text class="label" x="0" y="150">path 全部指令 M L H V C S Q T A Z</text>
  </g>
  <g transform="translate(480,240)">
    <g clip-path="url(#clipCircle)" transform="translate(60,60)">
      <rect x="-60" y="-60" width="240" height="180" fill="url(#pat)"/>
    </g>
    <text class="label" x="0" y="150">clipPath</text>
  </g>
  <g transform="translate(720,240)">
    <rect x="0" y="0" width="300" height="120" fill="url(#lg)" mask="url(#fadeMask)"/>
    <text class="label" x="0" y="150">mask</text>
  </g>
  <g transform="translate(1060,240)">
    <rect x="0" y="0" width="160" height="120" fill="#b5432f" filter="url(#shadow)"/>
    <rect x="180" y="0" width="160" height="120" fill="#1c5643" filter="url(#blur)"/>
    <text class="label" x="0" y="150">filter 阴影 / 模糊</text>
  </g>
  <g transform="translate(1340,240)">
    <rect x="0" y="0" width="160" height="120" fill="#f5e6c8" filter="url(#tint)"/>
    <rect x="0" y="0" width="160" height="120" fill="none" stroke="#1d1a16" stroke-width="2" filter="url(#warp)" opacity="0.5"/>
    <text class="label" x="0" y="150">feColorMatrix / feTurbulence</text>
  </g>

  <g transform="translate(40,440)">
    <text class="label" x="0" y="30" font-size="30">text + tspan
      <tspan dx="10" dy="6" fill="#b5432f" font-weight="700">红色 tspan</tspan>
      <tspan dx="10" dy="-6" fill="#1c5643">绿色 tspan</tspan>
    </text>
    <text class="label" x="0" y="80" text-anchor="middle" font-size="24">text-anchor: middle</text>
    <text class="label" x="0" y="120" text-anchor="end" font-size="24">text-anchor: end</text>
  </g>
  <g transform="translate(560,440)">
    <image href="assets/images/img-checker.png" x="0" y="0" width="120" height="120" preserveAspectRatio="xMidYMid slice"/>
    <text class="label" x="0" y="150">image（包内相对路径）</text>
  </g>
  <g transform="translate(760,440)">
    <rect x="0" y="0" width="160" height="120" fill="#1c5643" filter="url(#blend)"/>
    <rect x="180" y="0" width="160" height="120" fill="url(#lg)" style="mix-blend-mode:soft-light"/>
    <text class="label" x="0" y="150">feBlend / style 属性</text>
  </g>
  <g transform="translate(1140,440)" opacity="0.55">
    <use href="#star" x="0" y="0" width="120" height="120"/>
    <use href="#star" x="130" y="0" width="120" height="120" transform="rotate(18 190 60)"/>
    <text class="label" x="0" y="150">g opacity + transform</text>
  </g>

  <g transform="translate(40,640)">
    <rect x="0" y="0" width="1520" height="300" fill="none" stroke="#1d1a16" stroke-width="2" stroke-dasharray="4 8"/>
    <text class="label" x="20" y="50">覆盖清单：${SVG_ELEMENTS.length} 种元素 / ${SVG_ATTRIBUTES.length} 种属性</text>
    <text class="label" x="20" y="100">结构 svg title desc style defs g symbol use</text>
    <text class="label" x="20" y="140">图形 rect circle ellipse line polyline polygon path</text>
    <text class="label" x="20" y="180">文本 text tspan ｜ 渐变 linearGradient radialGradient stop ｜ 图案 pattern</text>
    <text class="label" x="20" y="220">裁剪 clipPath ｜ 蒙版 mask ｜ 标记 marker ｜ 图片 image</text>
    <text class="label" x="20" y="260">滤镜 filter feGaussianBlur feOffset feFlood feComposite feMerge feMergeNode feColorMatrix feTurbulence feDisplacementMap feBlend</text>
  </g>
</svg>`;

const svgResult = await project.addSvg({
  id: 'svg-all',
  frame: { x: 0, y: 110, width: W, height: 1000 },
  source: svgMarkup,
  fit: 'contain'
});
if (!svgResult.ok) throw new Error(`SVG 节点失败: ${JSON.stringify(svgResult.error)}`);

// =====================================================================
// B. Canvas 2D
// =====================================================================
await sectionTitle('sec-canvas', 1150, 'B. Canvas 2D 绘制 API');

const CANVAS_METHODS = {
  'canvas-paths': [
    'clearRect', 'fillRect', 'strokeRect', 'beginPath', 'closePath', 'moveTo', 'lineTo',
    'bezierCurveTo', 'quadraticCurveTo', 'arc', 'arcTo', 'ellipse', 'rect', 'roundRect',
    'fill', 'stroke', 'clip', 'save', 'restore', 'translate', 'rotate', 'scale',
    'transform', 'setTransform', 'resetTransform', 'isPointInPath', 'isPointInStroke',
    'setLineDash', 'fillStyle', 'strokeStyle', 'lineWidth', 'lineCap', 'lineJoin', 'miterLimit',
    'lineDashOffset', 'globalAlpha', 'globalCompositeOperation',
    'shadowColor', 'shadowBlur', 'shadowOffsetX', 'shadowOffsetY'
  ],
  'canvas-text': [
    'fillText', 'strokeText', 'measureText', 'font', 'textAlign', 'textBaseline', 'direction',
    'letterSpacing', 'wordSpacing', 'fontKerning',
    'createLinearGradient', 'createRadialGradient', 'createConicGradient', 'addColorStop',
    'createPattern', 'drawImage', 'imageSmoothingEnabled', 'imageSmoothingQuality', 'filter'
  ],
  'canvas-pixels': ['createImageData', 'getImageData', 'putImageData']
};

const canvasPaths = `CG.registerCanvas('canvas-paths', async function (env) {
  var ctx = env.ctx, w = env.width, h = env.height, used = [];
  function mark(name) { used.push(name); }
  ctx.clearRect(0, 0, w, h); mark('clearRect');
  ctx.fillStyle = '#f5f1e8'; mark('fillStyle'); ctx.fillRect(0, 0, w, h); mark('fillRect');
  ctx.strokeStyle = '#1d1a16'; mark('strokeStyle'); ctx.lineWidth = 2; mark('lineWidth'); ctx.strokeRect(10, 10, w - 20, h - 20); mark('strokeRect');

  ctx.save(); mark('save');
  ctx.translate(120, 120); mark('translate');
  ctx.rotate(0.2); mark('rotate');
  ctx.scale(1.2, 0.9); mark('scale');
  ctx.transform(1, 0, 0, 1, 10, 10); mark('transform');
  ctx.setTransform(1, 0, 0, 1, 0, 0); mark('setTransform');
  ctx.resetTransform(); mark('resetTransform');
  ctx.restore(); mark('restore');

  ctx.beginPath(); mark('beginPath');
  ctx.moveTo(40, 200); mark('moveTo');
  ctx.lineTo(140, 80); mark('lineTo');
  ctx.bezierCurveTo(200, 20, 260, 200, 320, 90); mark('bezierCurveTo');
  ctx.quadraticCurveTo(380, 20, 440, 120); mark('quadraticCurveTo');
  ctx.arc(520, 120, 60, 0, Math.PI * 2); mark('arc');
  ctx.arcTo(600, 40, 680, 120, 40); mark('arcTo');
  ctx.ellipse(780, 120, 90, 50, 0.3, 0, Math.PI * 2); mark('ellipse');
  ctx.rect(900, 60, 120, 120); mark('rect');
  if (typeof ctx.roundRect === 'function') { ctx.roundRect(1060, 60, 120, 120, 24); mark('roundRect'); }
  ctx.closePath(); mark('closePath');
  ctx.fillStyle = 'rgba(181, 67, 47, 0.55)'; ctx.fill(); mark('fill');
  ctx.strokeStyle = '#b5432f'; ctx.lineWidth = 4; ctx.stroke(); mark('stroke');

  ctx.lineCap = 'round'; mark('lineCap');
  ctx.lineJoin = 'round'; mark('lineJoin');
  ctx.miterLimit = 4; mark('miterLimit');
  ctx.setLineDash([12, 8]); mark('setLineDash');
  ctx.lineDashOffset = 4; mark('lineDashOffset');
  ctx.beginPath(); ctx.moveTo(40, 280); ctx.lineTo(600, 280); ctx.stroke();
  ctx.setLineDash([]);

  ctx.save();
  ctx.beginPath(); ctx.rect(1240, 40, 300, 200); ctx.clip(); mark('clip');
  ctx.fillStyle = '#1c5643'; ctx.fillRect(1240, 40, 300, 200);
  ctx.restore();

  ctx.globalAlpha = 0.7; mark('globalAlpha');
  ctx.globalCompositeOperation = 'multiply'; mark('globalCompositeOperation');
  ctx.shadowColor = 'rgba(0,0,0,0.35)'; mark('shadowColor');
  ctx.shadowBlur = 12; mark('shadowBlur');
  ctx.shadowOffsetX = 6; mark('shadowOffsetX');
  ctx.shadowOffsetY = 8; mark('shadowOffsetY');
  ctx.fillStyle = '#1c5643'; ctx.fillRect(1240, 260, 140, 80);
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetX = 0; ctx.shadowOffsetY = 0;

  ctx.beginPath(); ctx.rect(40, 320, 60, 40);
  var inside = ctx.isPointInPath(60, 340); mark('isPointInPath');
  var onStroke = ctx.isPointInStroke(40, 320); mark('isPointInStroke');
  ctx.fillStyle = '#1d1a16';
  ctx.font = "20px 'CG Font font-cjk'";
  ctx.fillText('isPointInPath=' + inside + ' isPointInStroke=' + onStroke, 120, 348);

  ctx.font = "13px 'CG Font font-cjk'";
  ctx.fillStyle = '#1d1a16';
  ctx.fillText('已调用方法 ' + used.length + ' 个：' + used.join(' '), 40, h - 24);
  env.report.warn('canvas-coverage', { node: env.id, count: used.length, methods: used });
});`;

const canvasText = `CG.registerCanvas('canvas-text', async function (env) {
  var ctx = env.ctx, w = env.width, h = env.height, used = [];
  function mark(name) { used.push(name); }
  ctx.fillStyle = '#f5f1e8'; ctx.fillRect(0, 0, w, h);

  ctx.font = "56px 'CG Font font-pop'"; mark('font');
  ctx.textAlign = 'left'; mark('textAlign');
  ctx.textBaseline = 'alphabetic'; mark('textBaseline');
  ctx.direction = 'ltr'; mark('direction');
  if ('letterSpacing' in ctx) { ctx.letterSpacing = '4px'; mark('letterSpacing'); }
  if ('wordSpacing' in ctx) { ctx.wordSpacing = '6px'; mark('wordSpacing'); }
  if ('fontKerning' in ctx) { ctx.fontKerning = 'normal'; mark('fontKerning'); }
  ctx.fillStyle = '#1d1a16';
  ctx.fillText('Merry Christmas 圣诞快乐', 40, 80); mark('fillText');
  ctx.strokeStyle = '#b5432f'; ctx.lineWidth = 2;
  ctx.strokeText('strokeText 描边文字', 40, 150); mark('strokeText');
  var metrics = ctx.measureText('Merry Christmas'); mark('measureText');
  ctx.font = "16px 'CG Font font-cjk'";
  ctx.fillText('measureText width=' + metrics.width.toFixed(1), 40, 185);

  var lg = ctx.createLinearGradient(700, 0, 1000, 0); mark('createLinearGradient');
  lg.addColorStop(0, '#b5432f'); mark('addColorStop');
  lg.addColorStop(0.5, '#f5e6c8');
  lg.addColorStop(1, '#1c5643');
  ctx.fillStyle = lg; ctx.fillRect(700, 40, 300, 120);

  var rg = ctx.createRadialGradient(1150, 100, 10, 1150, 100, 90); mark('createRadialGradient');
  rg.addColorStop(0, '#ffffff'); rg.addColorStop(1, '#1c5643');
  ctx.fillStyle = rg; ctx.fillRect(1050, 20, 200, 160);

  if (typeof ctx.createConicGradient === 'function') {
    var cg = ctx.createConicGradient(0.6, 1450, 100); mark('createConicGradient');
    cg.addColorStop(0, '#b5432f'); cg.addColorStop(0.5, '#f5e6c8'); cg.addColorStop(1, '#b5432f');
    ctx.fillStyle = cg; ctx.fillRect(1360, 20, 180, 160);
  }

  var image = await env.assets.getImage('img-checker');
  var pattern = ctx.createPattern(image, 'repeat'); mark('createPattern');
  ctx.fillStyle = pattern; ctx.fillRect(40, 220, 320, 140);

  ctx.imageSmoothingEnabled = true; mark('imageSmoothingEnabled');
  ctx.imageSmoothingQuality = 'high'; mark('imageSmoothingQuality');
  ctx.drawImage(image, 400, 220); mark('drawImage');
  ctx.drawImage(image, 480, 220, 96, 96);
  ctx.drawImage(image, 0, 0, 32, 32, 600, 220, 96, 96);

  ctx.filter = 'drop-shadow(6px 8px 6px rgba(0,0,0,0.35))'; mark('filter');
  ctx.fillStyle = '#1c5643'; ctx.fillRect(740, 220, 160, 120);
  ctx.filter = 'none';

  ctx.font = "13px 'CG Font font-cjk'";
  ctx.fillStyle = '#1d1a16';
  ctx.fillText('已调用方法 ' + used.length + ' 个：' + used.join(' '), 40, h - 24);
  env.report.warn('canvas-coverage', { node: env.id, count: used.length, methods: used });
});`;

const canvasPixels = `CG.registerCanvas('canvas-pixels', async function (env) {
  var ctx = env.ctx, w = env.width, h = env.height, rng = env.rng, params = env.params, used = [];
  function mark(name) { used.push(name); }
  ctx.fillStyle = '#f5f1e8'; ctx.fillRect(0, 0, w, h);

  var created = ctx.createImageData(64, 64); mark('createImageData');
  for (var i = 0; i < created.data.length; i += 4) {
    created.data[i] = Math.floor(rng() * 255);
    created.data[i + 1] = Math.floor(rng() * 255);
    created.data[i + 2] = Math.floor(rng() * 255);
    created.data[i + 3] = 255;
  }
  ctx.putImageData(created, 40, 40); mark('putImageData');

  var read = ctx.getImageData(40, 40, 64, 64); mark('getImageData');
  var sum = 0;
  for (var j = 0; j < read.data.length; j += 4) sum += read.data[j];
  ctx.fillStyle = '#1d1a16';
  ctx.font = "18px 'CG Font font-cjk'";
  ctx.fillText('getImageData 平均 R=' + (sum / (read.data.length / 4)).toFixed(1), 130, 78);
  ctx.fillText('seed=' + env.seed + ' params=' + JSON.stringify(params), 130, 110);

  ctx.font = "18px 'CG Font font-cjk'";
  ctx.fillText('已调用方法 ' + used.length + ' 个：' + used.join(' '), 40, h - 24);
  env.report.warn('canvas-coverage', { node: env.id, count: used.length, methods: used });
});`;

const canvasNodes = [
  { id: 'canvas-paths', source: canvasPaths, y: 1220, height: 420, params: {} },
  { id: 'canvas-text', source: canvasText, y: 1660, height: 420, params: {} },
  { id: 'canvas-pixels', source: canvasPixels, y: 2100, height: 220, params: { grain: 0.08 } }
];
for (const node of canvasNodes) {
  const result = await project.addCanvas({
    id: node.id,
    frame: { x: 0, y: node.y, width: W, height: node.height },
    seed: 20261219,
    params: node.params,
    source: node.source
  });
  if (!result.ok) throw new Error(`${node.id} 失败: ${JSON.stringify(result.error)}`);
}

// =====================================================================
// C. CSS 常用属性
// =====================================================================
await sectionTitle('sec-css', 2360, 'C. CSS 常用属性');

const CSS_CASES = [
  // 颜色
  { id: 'c-named', label: '命名色', style: { backgroundColor: 'rebeccapurple', color: '#ffffff' } },
  { id: 'c-hex', label: 'hex #rgb / #rrggbb / #rrggbbaa', style: { background: '#b5432f', border: '4px solid #1d1a1680' } },
  { id: 'c-rgb', label: 'rgb() / rgba()', style: { background: 'rgba(28, 86, 67, 0.85)', color: 'rgb(255, 248, 232)' } },
  { id: 'c-hsl', label: 'hsl() / hsla()', style: { background: 'hsla(205, 62%, 32%, 0.9)', color: 'hsl(40, 60%, 92%)' } },
  { id: 'c-mix', label: 'color-mix()', style: { background: 'color-mix(in srgb, #b5432f 40%, #f5f1e8)', color: '#1d1a16' } },
  { id: 'c-current', label: 'currentColor', style: { color: '#b5432f', background: '#f5f1e8', border: '6px solid currentColor' } },
  { id: 'c-transparent', label: 'transparent', style: { background: 'transparent', border: '4px dashed #1d1a16' } },
  { id: 'c-var', label: 'var(--*)', style: { '--cg-accent': '#1c5643', background: 'var(--cg-accent)', color: '#ffffff' } },

  // 背景与渐变
  { id: 'b-linear', label: 'linear-gradient', style: { backgroundImage: 'linear-gradient(135deg, #fff8e8, #f5e6c8, #b5432f)' } },
  { id: 'b-radial', label: 'radial-gradient', style: { backgroundImage: 'radial-gradient(circle at 30% 30%, #ffffff, #1c5643)' } },
  { id: 'b-conic', label: 'conic-gradient', style: { backgroundImage: 'conic-gradient(from 45deg, #b5432f, #f5e6c8, #1c5643, #b5432f)' } },
  { id: 'b-repeat', label: 'repeating-linear-gradient', style: { backgroundImage: 'repeating-linear-gradient(45deg, #b5432f 0 12px, #f5f1e8 12px 24px)' } },
  { id: 'b-multi', label: '多层背景 + size/position/repeat', style: { backgroundImage: 'linear-gradient(#b5432f, #b5432f), linear-gradient(90deg, #1c5643, #1c5643)', backgroundSize: '100% 30%, 100% 100%', backgroundPosition: '0 0, 0 0', backgroundRepeat: 'no-repeat' } },
  { id: 'b-clip', label: 'background-clip / origin', style: { backgroundImage: 'linear-gradient(90deg, #b5432f, #1c5643)', backgroundClip: 'padding-box', backgroundOrigin: 'border-box', border: '10px dashed #1d1a16' } },
  { id: 'b-blend', label: 'background-blend-mode', style: { backgroundImage: 'linear-gradient(90deg, #b5432f, #1c5643), url(assets/images/img-checker.png)', backgroundBlendMode: 'multiply', backgroundSize: 'cover, 64px 64px' } },
  { id: 'b-attach', label: 'background-attachment', style: { backgroundImage: 'linear-gradient(#1c5643, #f5e6c8)', backgroundAttachment: 'scroll' } },

  // 边框与圆角
  { id: 'bd-shorthand', label: 'border 简写', style: { border: '6px solid #1d1a16', background: '#f5f1e8' } },
  { id: 'bd-sides', label: 'border-top/right/bottom/left', style: { borderTop: '8px solid #b5432f', borderRight: '8px dashed #1c5643', borderBottom: '8px dotted #1d1a16', borderLeft: '8px double #b5432f' } },
  { id: 'bd-radius', label: 'border-radius 四角', style: { background: '#1c5643', borderRadius: '40px 8px 40px 8px' } },
  { id: 'bd-ellipse', label: '椭圆圆角 / 百分比', style: { background: '#b5432f', borderRadius: '50% / 25%' } },
  { id: 'bd-outline', label: 'outline + offset', style: { background: '#f5f1e8', border: '2px solid #1d1a16', outline: '6px dashed #b5432f', outlineOffset: 8 } },
  { id: 'bd-width-style', label: 'border-width/style/color', style: { borderWidth: '10px', borderStyle: 'ridge', borderColor: '#1c5643' } },

  // 阴影与滤镜
  { id: 'sh-box', label: 'box-shadow 多层 + inset', style: { background: '#f5f1e8', boxShadow: '0 18px 40px rgba(0,0,0,0.18), 0 2px 6px rgba(0,0,0,0.25), inset 0 0 0 6px #b5432f' } },
  { id: 'sh-drop', label: 'filter: drop-shadow', style: { background: '#1c5643', filter: 'drop-shadow(8px 10px 8px rgba(0,0,0,0.35))' } },
  { id: 'f-chain', label: 'filter 链', style: { background: '#b5432f', filter: 'saturate(1.4) contrast(1.1) hue-rotate(-10deg) brightness(1.05)' } },
  { id: 'f-blur', label: 'filter: blur / invert / sepia', style: { background: 'linear-gradient(90deg, #b5432f, #1c5643)', filter: 'blur(3px) invert(0.15) sepia(0.3)' } },
  { id: 'f-backdrop', label: 'backdrop-filter', style: { background: 'rgba(255,255,255,0.35)', backdropFilter: 'blur(10px) saturate(1.4)' } },

  // 裁剪、蒙版、溢出、内边距
  { id: 'm-circle', label: 'clip-path: circle', style: { background: 'linear-gradient(135deg, #b5432f, #1c5643)', clipPath: 'circle(45% at 50% 50%)' } },
  { id: 'm-polygon', label: 'clip-path: polygon', style: { background: '#1c5643', clipPath: 'polygon(50% 0, 100% 38%, 82% 100%, 18% 100%, 0 38%)' } },
  { id: 'm-inset', label: 'clip-path: inset + round', style: { background: '#b5432f', clipPath: 'inset(10% 10% 10% 10% round 24px)' } },
  { id: 'm-mask', label: 'mask-image 渐变蒙版', style: { background: 'linear-gradient(90deg, #1c5643, #b5432f)', maskImage: 'linear-gradient(180deg, #000 30%, transparent 100%)', maskSize: '100% 100%', maskRepeat: 'no-repeat' } },
  { id: 'o-overflow', label: 'overflow / padding', style: { background: '#f5f1e8', border: '2px solid #1d1a16', padding: '20px 28px', overflow: 'hidden' } }
];

const COLS = 4;
const CELL_W = 370;
const CELL_H = 190;
const GAP = 20;
const START_X = 30;
const START_Y = 2440;

for (const [index, item] of CSS_CASES.entries()) {
  const col = index % COLS;
  const row = Math.floor(index / COLS);
  const x = START_X + col * (CELL_W + GAP);
  const y = START_Y + row * (CELL_H + GAP);

  if (item.id === 'f-backdrop') {
    const behind = await project.addBox({
      id: 'box-f-backdrop-src',
      frame: { x, y, width: CELL_W, height: CELL_H },
      style: {
        backgroundImage: 'repeating-linear-gradient(45deg, #b5432f 0 14px, #1c5643 14px 28px)'
      }
    });
    if (!behind.ok) throw new Error(`backdrop 底图失败: ${JSON.stringify(behind.error)}`);
  }

  const box = await project.addBox({
    id: `box-${item.id}`,
    frame: { x, y, width: CELL_W, height: CELL_H },
    style: item.style
  });
  if (!box.ok) throw new Error(`box-${item.id} 失败: ${JSON.stringify(box.error)}`);

  const label = await project.addText({
    id: `label-${item.id}`,
    frame: { x: x + 12, y: y + 10, width: CELL_W - 24, height: 30 },
    text: item.label,
    fontAsset: 'font-cjk',
    style: { fontSize: 17, color: '#1d1a16', textAlign: 'left' }
  });
  if (!label.ok) throw new Error(`label-${item.id} 失败: ${JSON.stringify(label.error)}`);
}

// 文字排版属性
const TEXT_CASES = [
  { id: 't-decor', text: '下划线 + 删除线', style: { fontSize: 30, textDecorationLine: 'underline line-through', textDecorationColor: '#b5432f', textDecorationThickness: 4, textUnderlineOffset: 8, color: '#1d1a16' } },
  { id: 't-stroke', text: '描边文字', style: { fontSize: 40, color: 'transparent', webkitTextFillColor: 'transparent', webkitTextStroke: '3px #1d1a16', paintOrder: 'stroke fill' } },
  { id: 't-shadow', text: '多层文字阴影', style: { fontSize: 34, color: '#b5432f', textShadow: '0 4px 0 #1d1a16, 0 10px 24px rgba(0,0,0,0.35)' } },
  { id: 't-align', text: 'text-align: right', style: { fontSize: 26, textAlign: 'right', color: '#1c5643' } },
  { id: 't-transform', text: 'uppercase 转换', style: { fontSize: 26, textTransform: 'uppercase', letterSpacing: 6, color: '#1d1a16' } },
  { id: 't-emphasis', text: '着重号 text-emphasis', style: { fontSize: 28, textEmphasis: 'filled circle #b5432f', color: '#1d1a16' } },
  { id: 't-indent', text: '首行缩进 text-indent 2em', style: { fontSize: 22, textIndent: '2em', color: '#1d1a16', whiteSpace: 'normal' } },
  { id: 't-vertical', text: '竖排 writing-mode', style: { fontSize: 26, writingMode: 'vertical-rl', color: '#1c5643', verticalAlign: 'center' } }
];
const TEXT_Y = START_Y + Math.ceil(CSS_CASES.length / COLS) * (CELL_H + GAP) + 20;
for (const [index, item] of TEXT_CASES.entries()) {
  const col = index % 2;
  const row = Math.floor(index / 2);
  const result = await project.addText({
    id: item.id,
    frame: { x: 40 + col * 760, y: TEXT_Y + row * 70, width: 720, height: 60 },
    text: item.text,
    fontAsset: 'font-cjk',
    style: item.style
  });
  if (!result.ok) throw new Error(`${item.id} 失败: ${JSON.stringify(result.error)}`);
}

// 场景级 CSS：节点 style 拒绝的几何与变换
await project.setStylesheet(
  'coverage-layout',
  [
    '[data-cg-id="box-bd-outline"]{transform:rotate(-2deg)}',
    '[data-cg-id="box-sh-box"]{z-index:2}',
    '.coverage-note::after{content:""}'
  ].join('\n')
);

// =====================================================================
// 校验、渲染、导出
// =====================================================================
const validation = await project.validate();
console.log(`\n校验 ok=${validation.ok} errors=${validation.errors.length} warnings=${validation.warnings.length}`);
for (const error of validation.errors.slice(0, 20)) console.log(`  - ${error.code} @ ${error.path ?? ''}: ${error.message}`);
for (const warning of validation.warnings.slice(0, 6)) console.log(`  ! ${warning.code} @ ${warning.path ?? ''}: ${warning.message}`);
if (!validation.ok) process.exit(1);

fs.mkdirSync(outDir, { recursive: true });
const pngPath = path.join(outDir, 'coverage.png');
const htmlPath = path.join(outDir, 'coverage.html');
const pkgPath = path.join(outDir, 'coverage.cgpkg');

const render = await project.render({ output: pngPath, executablePath: process.env.CG_CHROMIUM_EXECUTABLE });
console.log(`PNG   ok=${render.ok} ${render.width}x${render.height} sha256=${render.sha256 ?? '-'}`);
for (const error of render.errors.slice(0, 20)) console.log(`  - ${error.code}: ${error.message}`);
for (const warning of render.warnings.slice(0, 20)) console.log(`  ! ${warning.code}: ${warning.message}`);

console.log(`\nCanvas 节点状态：${JSON.stringify(render.report.canvasNodes)}`);
console.log(`字体状态：${JSON.stringify(render.report.fonts)}`);
console.log(`图片状态：${JSON.stringify(render.report.images)}`);
console.log(`SVG 节点状态：${JSON.stringify(render.report.svgs)}`);
console.log(`被拦截的外部请求：${render.report.blockedRequests.length}`);

const coverage = render.report.warnings.filter((warning) => warning.code === 'RENDER_PAGE_WARNING');
console.log(`\nCanvas 覆盖回报（实际调用 vs 预期清单）：`);
for (const warning of coverage) {
  const details = warning.details ?? {};
  const used = Array.isArray(details.methods) ? details.methods : [];
  const expected = CANVAS_METHODS[warning.nodeId] ?? [];
  const missing = expected.filter((name) => !used.includes(name));
  const extra = used.filter((name) => !expected.includes(name));
  console.log(`  - ${warning.nodeId}: 实际 ${used.length} / 预期 ${expected.length}；缺失 [${missing.join(', ')}]；额外 [${extra.join(', ')}]`);
}

const html = await project.exportHtml(htmlPath, { standalone: true });
console.log(`\nHTML  ok=${html.ok} bytes=${html.bytes}`);
for (const error of html.errors) console.log(`  - ${error.code}: ${error.message}`);

const pkg = await project.exportPackage(pkgPath, { executablePath: process.env.CG_CHROMIUM_EXECUTABLE });
console.log(`PKG   ok=${pkg.ok} bytes=${pkg.bytes} sha256=${pkg.sha256 ?? '-'}`);
for (const error of pkg.errors) console.log(`  - ${error.code}: ${error.message}`);

// ---------- 覆盖清单 ----------
const allCanvasMethods = Object.values(CANVAS_METHODS).flat();
const inventory = {
  canvas: { width: W, height: H, background: '#f5f1e8' },
  svg: { elements: SVG_ELEMENTS, attributes: [...new Set(SVG_ATTRIBUTES)], count: SVG_ELEMENTS.length },
  canvas2d: { byNode: CANVAS_METHODS, total: allCanvasMethods.length },
  css: {
    nodeStyleCases: CSS_CASES.map((item) => ({ id: item.id, properties: Object.keys(item.style) })),
    textStyleCases: TEXT_CASES.map((item) => ({ id: item.id, properties: Object.keys(item.style) })),
    sceneCss: ['transform', 'z-index', '::after content:""']
  }
};
fs.writeFileSync(path.join(outDir, 'coverage-inventory.json'), `${JSON.stringify(inventory, null, 2)}\n`);
console.log(`\n覆盖清单：SVG ${SVG_ELEMENTS.length} 元素 / ${new Set(SVG_ATTRIBUTES).size} 属性；Canvas ${allCanvasMethods.length} 方法；CSS ${CSS_CASES.length} 个节点样式用例 + ${TEXT_CASES.length} 个文字用例`);
console.log(`产物目录：${outDir}`);
