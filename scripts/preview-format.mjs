/**
 * 把设计文件（PSD/PSB、Sketch、Figma bridge JSON）导入 UDD、投影为 Scene，
 * 再经 core 编译器 + 无头 Chromium 渲染成 PNG 预览，便于人工快速肉眼比对。
 *
 * 用法：
 *   node scripts/preview-format.mjs --input <file> --out <png> [--font <ttf>] [--family <name>]
 *
 * 示例：
 *   node scripts/preview-format.mjs --input examples/sample-poster.psd --out /tmp/poster.png
 *
 * 说明：这是派生预览产物，不等同于原生格式转换；文字使用注入的默认字体渲染，
 * 与 Photoshop / Sketch 中的实际排版可能存在差异。
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileScene } from '../packages/core/dist/compiler/index.js';
import { renderBuild, writeBuild } from '../packages/core/dist/renderer/index.js';
import { projectUddToScene } from '../packages/document/dist/index.js';
import { importPsd } from '../packages/formats/psd/dist/index.js';
import { importSketch } from '../packages/formats/sketch/dist/index.js';
import { importFigma } from '../packages/formats/figma/dist/index.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const CHROMIUM_CANDIDATES = [
  process.env.CG_CHROMIUM_EXECUTABLE,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].filter((candidate) => typeof candidate === 'string' && candidate.length > 0);

const DEFAULT_FONT = path.join(
  repoRoot,
  'tests/examples/ST20261217002/posters/fonts/XinGothic-W4S.ttf'
);

function parseArgs(argv) {
  const options = { input: '', out: '', font: DEFAULT_FONT, family: 'XinGothic' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--input') options.input = argv[++i] ?? '';
    else if (arg === '--out') options.out = argv[++i] ?? '';
    else if (arg === '--font') options.font = argv[++i] ?? '';
    else if (arg === '--family') options.family = argv[++i] ?? '';
  }
  return options;
}

async function resolveChromium() {
  for (const candidate of CHROMIUM_CANDIDATES) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // 继续尝试下一个候选
    }
  }
  return undefined;
}

function mimeOf(file) {
  if (file.endsWith('.png')) return 'image/png';
  if (file.endsWith('.jpg') || file.endsWith('.jpeg')) return 'image/jpeg';
  if (file.endsWith('.ttf')) return 'font/ttf';
  if (file.endsWith('.otf')) return 'font/otf';
  if (file.endsWith('.woff2')) return 'font/woff2';
  return 'application/octet-stream';
}

function pickImporter(fileName) {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.psd') || lower.endsWith('.psb')) return importPsd;
  if (lower.endsWith('.sketch')) return importSketch;
  if (lower.endsWith('.figma.json') || lower.endsWith('.json')) return importFigma;
  return null;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!options.input || !options.out) {
    console.error('用法：node scripts/preview-format.mjs --input <file> --out <png>');
    process.exitCode = 1;
    return;
  }

  const inputPath = path.resolve(options.input);
  const outPath = path.resolve(options.out);
  const fileName = path.basename(inputPath);
  const importer = pickImporter(fileName);
  if (!importer) {
    console.error(`不支持的输入类型：${fileName}`);
    process.exitCode = 1;
    return;
  }

  const chromiumPath = await resolveChromium();
  if (!chromiumPath) {
    console.error('未找到 Chromium/Chrome/Edge 可执行文件；可设置 CG_CHROMIUM_EXECUTABLE。');
    process.exitCode = 1;
    return;
  }

  const bytes = new Uint8Array(await fs.readFile(inputPath));
  const imported = await importer(bytes, { fileName });
  if (!imported.ok || !imported.data) {
    console.error('导入失败：', JSON.stringify(imported.errors, null, 2));
    process.exitCode = 1;
    return;
  }

  const fontBytes = new Uint8Array(await fs.readFile(path.resolve(options.font)));
  const projected = await projectUddToScene(imported.data.document, {
    assets: imported.data.assets,
    defaultFont: { family: options.family, bytes: fontBytes, weight: 400, license: 'preview script' }
  });
  if (!projected.ok || !projected.data) {
    console.error('Scene 投影失败：', JSON.stringify(projected.errors, null, 2));
    process.exitCode = 1;
    return;
  }

  const data = projected.data;
  const compiled = compileScene(
    data.scene,
    {
      getSource: (sourcePath) => data.sources.get(sourcePath),
      getAsset: (assetPath) => {
        const asset = data.assets.get(assetPath);
        return asset ? { mime: mimeOf(assetPath), base64: Buffer.from(asset).toString('base64') } : undefined;
      }
    },
    { assetMode: 'inline', title: fileName }
  );

  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'cg-preview-'));
  try {
    const buildDir = path.join(temp, 'build');
    await writeBuild(buildDir, compiled.html);
    const rendered = await renderBuild({
      buildDir,
      width: compiled.width,
      height: compiled.height,
      executablePath: chromiumPath
    });
    if (!rendered.ok || !rendered.png) {
      console.error('渲染失败：', JSON.stringify(rendered.errors, null, 2));
      process.exitCode = 1;
      return;
    }
    await fs.mkdir(path.dirname(outPath), { recursive: true });
    await fs.writeFile(outPath, rendered.png);
    console.log(
      `已渲染 ${fileName} -> ${outPath}（${compiled.width}×${compiled.height}，sha256 ${rendered.sha256?.slice(0, 12) ?? '-'}）`
    );
    if (imported.data.degraded.length > 0) {
      console.log('降级记录：' + imported.data.degraded.map((d) => d.feature).join(', '));
    }
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
