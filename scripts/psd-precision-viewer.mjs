// Build a portable offline viewer for the verified Photoshop results.
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import assert from 'node:assert/strict';
const { PNG } = createRequire(new URL('../packages/core/package.json', import.meta.url))('pngjs');
const root = resolve(process.argv[2]);
const report = JSON.parse(readFileSync(join(root, 'metrics.json'), 'utf8'));
const images = {}, cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const path = resolve(root, file);
  assert.ok(path.startsWith(root + sep) && path.endsWith('.png'));
  const { width, height, data } = PNG.sync.read(readFileSync(path));
  const id = createHash('sha256').update(width + 'x' + height).update(data).digest('hex');
  // Keep decoded RGBA unchanged and omit Photoshop metadata.
  images[id] ??= 'data:image/png;base64,' + PNG.sync.write({ width, height, data }).toString('base64');
  const image = { width, height, id };
  cache.set(file, image);
  return image;
}
const rows = [];
function add(test, category, title, left, right, note) {
  const a = load(test.a), b = load(test.b);
  assert.deepEqual([a.width, a.height], [b.width, b.height]);
  assert.equal(a.width * a.height, test.pixels);
  assert.equal(a.id === b.id, test.changed === 0);
  const { changed, max, mae, over4 } = test;
  rows.push({ category, title, left, right, note, a: a.id, b: b.id, width: a.width, height: a.height,
    changed, max, mae, over4 });
}
for (const test of report.views ?? []) add(test, test.category, test.title, test.left, test.right, test.note);
for (const test of report.type ?? []) {
  const harbour = test.b.includes('Harbour.psd'), path = test.b.includes('Path.psd'), bilingual = test.b.includes('Bilingual.psd');
  const stage = test.b.endsWith('.before.png') ? '首次打开' : test.b.endsWith('.edited.png') ? '同步改字' : '另存重开';
  add(test, '文字排版', (harbour ? '城市夜航' : path ? '曲线路径' : bilingual ? '中英混排' : '综合排版') + ' · ' + stage, '独立母稿', report.reflow ? '独立生成' : 'JSON 生成',
    harbour ? '八层多语言版式，检查 47 像素中文竖排、中英混排数字、弧形和贝塞尔曲线、泰文及阿拉伯文。'
      : bilingual ? '30 磅中文与 35 磅英文混排，行距 52 像素。段落框收窄 14% 后，三行变为四行。'
      : path ? '贝塞尔曲线由三个锚点和方向手柄定义。追加字符后，检查行尾位置和旋转方向。'
      : '11 个可编辑文字层，含混合样式、自动折行、竖排、弧形、阿拉伯文和泰文。改字时段落框收窄 14%。');
}
const labels = {
  Japan: 'sRGB → CMYK', flatJapan: 'sRGB → CMYK', back: 'sRGB → CMYK → sRGB',
  sRGB: 'CMYK → sRGB', flatRGB: 'CMYK → sRGB',
  Adobe: 'sRGB → Adobe RGB', flatAdobe: 'sRGB → Adobe RGB',
  Adobe16: '16 位 sRGB → Adobe RGB', flat16: '16 位 sRGB → Adobe RGB'
};
for (const key of report.color ? Object.keys(labels) : []) {
  const test = report.color.find(t => t.output === key);
  const mode = key.startsWith('flat') ? '合并校样' : '保留图层';
  add(test, 'ICC 校色', labels[key] + ' · ' + mode, '源文件', mode,
    '使用 Photoshop 把两侧合成外观统一到 sRGB 再比较。CMYK 使用 Japan Color 2001 Coated。合并校样会将副本压平，无法继续编辑独立文字层。');
}
for (const test of report.blend ?? []) {
  const space = test.name === 'Japan' ? 'CMYK' : 'Adobe RGB';
  add(test, 'ICC 校色', space + ' · 透明渐变与混合模式', 'sRGB 原图', space + ' 分层',
    '三条色带从上到下分别为正常、正片叠底和滤色。每条色带的不透明度从左到右由 0% 增至 100%。');
}
for (const test of report.ramps ?? []) {
  const label = test.bits + ' 位 RGB';
  const note = '调整红、蓝通道。重开后红通道仍有 ' + test.levels + ' 个色阶。' +
    (test.bits === 32 ? '首个红通道样本为 ' + test.red.toFixed(5) + '，保留超白高光。' : '直接处理原始 16 位整数样本。');
  add(test, '高位深', label + ' · 检查精度', '独立预期图', '程序编辑图', note);
  add(test.change, '高位深', label + ' · 查看改动', '编辑前', '编辑后', note);
}
const data = JSON.stringify({ rows, images, version: report.version }).replaceAll('<', '\\u003c');
const template = readFileSync(new URL('./psd-precision-viewer.html', import.meta.url), 'utf8');
writeFileSync(join(root, 'comparison.html'), template.replace('/*RESULTS*/null', () => data));
console.log(rows.length, 'views,', Object.keys(images).length, 'unique Photoshop renders');
