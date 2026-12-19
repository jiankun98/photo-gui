/**
 * 生成一个带 data-cg-item 标记的夹具包，用于验证 web 的可移动项解析与显示。
 *
 * 运行：node tests/examples/make-items-fixture.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const outDir = path.join(here, 'items-out');
const require = createRequire(path.join(repo, 'packages', 'core', 'package.json'));
const { PNG } = require('pngjs');

const { createScene } = await import(pathToFileURL(path.join(repo, 'packages/core/dist/scene/index.js')).href);
const { sha256OfBytes, sha256OfText } = await import(pathToFileURL(path.join(repo, 'packages/core/dist/schema/index.js')).href);
const { packPackage } = await import(pathToFileURL(path.join(repo, 'packages/core/dist/package/index.js')).href);

const W = 800;
const H = 600;

const art = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600" width="800" height="600">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#06101F"/>
      <stop offset="1" stop-color="#2C5A79"/>
    </linearGradient>
  </defs>
  <rect width="800" height="600" fill="url(#sky)"/>
  <circle cx="120" cy="90" r="4" fill="#fff"/>
  <circle cx="640" cy="70" r="3" fill="#fff"/>
  <circle cx="420" cy="140" r="5" fill="#fff"/>

  <g data-cg-item="tree" data-cg-kind="tree">
    <polygon points="400,120 560,470 240,470" fill="#1c5643"/>
    <polygon points="400,200 520,470 280,470" fill="#237a5c"/>
  </g>

  <g data-cg-item="sock-1" data-cg-kind="sock" opacity="0.85" fill="#b5432f">
    <path d="M 330 300 L 370 300 L 370 350 Q 370 370 350 370 L 330 370 Z"/>
  </g>

  <g data-cg-item="sock-2" data-cg-kind="sock" fill="#f5e6c8" transform="translate(60,40)">
    <path d="M 430 300 L 470 300 L 470 350 Q 470 370 450 370 L 430 370 Z"/>
  </g>

  <rect x="0" y="470" width="800" height="130" fill="#EAF3FB"/>
</svg>`;

const fontFile = path.join(here, 'ST20261217002', 'posters', 'fonts', 'XinGothic-W4S.ttf');
const fontBytes = new Uint8Array(fs.readFileSync(fontFile));

const scene = createScene({
  canvas: { width: W, height: H, background: '#06101F' },
  meta: { title: '可移动项夹具' }
});
scene.assets = {
  fonts: [
    {
      id: 'font-cjk',
      path: 'assets/fonts/font-cjk.ttf',
      mime: 'font/ttf',
      sha256: sha256OfBytes(fontBytes),
      family: 'XinGothic W4S',
      weight: 400,
      style: 'normal',
      license: 'user-supplied',
      source: 'internal'
    }
  ],
  images: []
};
scene.root.children = [
  {
    id: 'art',
    type: 'svg',
    frame: { x: 0, y: 0, width: W, height: H },
    source: { path: 'nodes/art.svg', sha256: sha256OfText(art) },
    fit: 'contain'
  },
  {
    id: 'caption',
    type: 'text',
    frame: { x: 40, y: 500, width: 720, height: 60 },
    text: '可移动项夹具：tree / sock-1 / sock-2',
    fontAsset: 'font-cjk',
    style: { fontSize: 28, color: '#1d1a16', textAlign: 'center' }
  }
];

const preview = new PNG({ width: W, height: H });
for (let i = 0; i < preview.data.length; i += 4) {
  preview.data[i] = 12;
  preview.data[i + 1] = 34;
  preview.data[i + 2] = 66;
  preview.data[i + 3] = 255;
}

const packed = packPackage({
  scene,
  sources: new Map([['nodes/art.svg', art]]),
  assets: new Map([['assets/fonts/font-cjk.ttf', fontBytes]]),
  preview: new Uint8Array(PNG.sync.write(preview)),
  compiledHtml: '<!DOCTYPE html><html><body><div id="cg-host"></div></body></html>',
  renderReport: { ok: true, renderer: { version: '0.1.0', chromium: 'fixture' } },
  versions: { compiler: '0.1.0', renderer: '0.1.0' },
  createdAt: '2026-12-19T00:00:00.000Z'
});

fs.mkdirSync(outDir, { recursive: true });
const file = path.join(outDir, 'items.cgpkg');
fs.writeFileSync(file, packed.bytes);
console.log(`夹具包：${file}（${packed.bytes.byteLength} 字节）`);
