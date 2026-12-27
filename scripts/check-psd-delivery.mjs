// Read the actual resaved PSD/PSB, independently of Photoshop's PNG rendering.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getLayerImageData, getLayerMaskImageData, readPsd } from 'ag-psd';
import { ensureReaderHooks } from '../packages/formats/psd/dist/importer.js';
import { samples } from '../packages/formats/psd/dist/icc-channels.js';
import { precisionChecks } from './precision-checks.mjs';
const root = process.argv[2];
ensureReaderHooks();
const json = file => JSON.parse(readFileSync(join(root, file), 'utf8'));
const read = file => readPsd(typeof file === 'string' ? readFileSync(join(root, file)) : file, {
  useRawData: true, skipThumbnail: true, skipCompositeImageData: true
});
const report = { views: [], cases: [], fontTests: [], size: { node: json('size/node.json'), photoshop: json('size/photoshop.json') },
  preflight: json('portability/preflight.json') };
const { compare, live } = precisionChecks(root, report);
function planes(q) {
  if (q.colorMode === 4) return [samples(q.children[0].rawData, q.width, q.height)];
  if (q.linkedFiles?.length) {
    const object = q.children.at(-1);
    assert.equal(object.placedLayer.id, q.linkedFiles[0].id);
    return [getLayerImageData(object).data, getLayerImageData(read(q.linkedFiles[0].data).children[0]).data];
  }
  const top = q.children.at(-1);
  if (top.mask?.userMaskFeather) {
    if (top.effects?.solidFill) {
      assert.equal(top.mask.userMaskFeather, 150);
      const fill = top.effects.solidFill[0];
      assert.ok(fill.enabled && fill.opacity === 1 && fill.blendMode === 'normal');
      assert.deepEqual(['r','g','b'].map(c => Math.round(fill.color[c])), [220, 65, 23]);
    } else assert.equal(top.mask.userMaskFeather, 8);
    assert.equal(top.blendMode, 'difference');
    return [getLayerMaskImageData(top).data];
  }
  const group = q.children[1], [gradient, clip] = group.children;
  assert.equal(group.opacity, 160 / 255);
  assert.ok(gradient.mask && clip.clipping && clip.blendMode === 'multiply');
  return [getLayerImageData(gradient).data, getLayerMaskImageData(gradient).data];
}
const list = [
  ['RGB16', '16 位 RGB', '同时反转红通道和渐变蒙版。保留组不透明度和正片叠底剪贴层。'],
  ['RGB32', '32 位 HDR', '调整红通道和蒙版。独立核对浮点样本，重开后高光为 1.25。'],
  ['CMYK8', '8 位 CMYK', '反转青色分色。输出前后另三路分色的压缩字节一致。'],
  ['CMYK16', '16 位 CMYK', '反转青色分色。独立核对青、品红、黄和黑通道。'],
  ['Smart', '嵌入式智能对象', '修改嵌入 PSB 的红通道。另存后同时核对对象内容和外层缓存。'],
  ['Turn', '旋转与缩放', '对象顺时针旋转 90°，原纵轴放大两倍。使用独立计算的目标像素，另存后核对变换四角及内部 PSB。'],
  ['Project', '透视智能对象', '修改嵌入对象红通道。通过独立的梯形扫描线公式检查投影、透明区及另存后的四个顶点。'],
  ['Wide', '大半径羽化与颜色叠加', '反转蒙版，同时保留 150 像素羽化、差值混合和颜色叠加效果。'],
  ['Feather', '16 位羽化蒙版', '反转差值图层的蒙版，保留 8 像素羽化。另存后检查原始蒙版和参数。']
];
for (const [name, title, note] of list) {
  const prefix = 'plates-live/' + name + '-';
  const expected = read('plates/' + name + '-expected.psd'), reference = planes(expected);
  const category = name.startsWith('CMYK') ? 'CMYK 分色' : '高位深与对象';
  const png = stage => prefix + stage + '.ps-render.png';
  const change = compare(png('source'), png('edited'));
  assert.ok(change.changed);
  report.views.push({ category, title: title + ' · 查看改动', left: '编辑前', right: '编辑后', note, ...change });
  for (const stage of ['source', 'expected']) live(prefix + stage + '.ps-live.json');
  for (const stage of ['Smart', 'Turn', 'Feather', 'Project', 'Wide'].includes(name) ? ['edited'] : ['edited', 'large']) {
    const container = stage === 'large' ? 'PSB' : 'PSD';
    const run = live(prefix + stage + '.ps-live.json');
    assert.deepEqual(run.open.nativeLayers, run.reopen.nativeLayers);
    const doc = read(prefix + stage + '.ps-resaved.psd');
    assert.equal(doc.bitsPerChannel, expected.bitsPerChannel);
    assert.equal(doc.colorMode, expected.colorMode);
    if (name === 'Turn') assert.deepEqual(doc.children.at(-1).placedLayer.transform,
      expected.children.at(-1).placedLayer.transform);
    if (name === 'Project') assert.deepEqual(doc.children.at(-1).placedLayer.nonAffineTransform,
      expected.children.at(-1).placedLayer.nonAffineTransform);
    const errors = planes(doc).map((plane, i) => {
      assert.equal(plane.length, reference[i].length);
      const max = plane.reduce((m, v, j) => Math.max(m, Math.abs(v - reference[i][j])), 0);
      const levels = new Set(plane.filter((_, j) => j % 4 === 0)).size;
      // Projective interpolation can land on a half-sample before Photoshop's
      // 15+1 bit rounding. Bound this separately from all original controls.
      if (name === 'Project' && !i) {
        assert.ok(max <= 2 && levels > 16000);
        return { max, levels, first: plane[0] };
      }
      assert.ok(max <= (doc.bitsPerChannel === 32 ? 2e-7 : doc.bitsPerChannel === 16 ? 1 : 0), name + ' ' + max);
      if (i === 0 && doc.bitsPerChannel !== 8) assert.equal(levels, ['Feather', 'Wide'].includes(name) ? 2 : 1024);
      if (name === 'RGB32' && !i) assert.equal(plane[0], 1.25);
      return { max, levels, first: plane[0] };
    });
    const visual = compare(png('expected'), png(stage));
    assert.equal(visual.changed, 0, name + ' ' + container);
    if (name === 'Feather' || name === 'Wide') {
      live(prefix + 'preview.ps-live.json');
      const diff = compare(png(stage), png('preview'));
      assert.ok(diff.mae < (name === 'Wide' ? 0.4 : 0.1) && diff.max <= 4);
      report.views.push({ category, title: title + ' · 合成预览', left: 'Photoshop 分层渲染', right: '程序合成预览',
        note: '同一编辑结果，比较程序计算的高斯羽化和 Photoshop 的实际渲染。', ...diff });
    }
    report.cases.push({ name, container, errors, visual });
    report.views.push({ category, title: title + ' · ' + container + ' 验证', left: '独立预期图', right: '实际输出图', note, ...visual });
  }
}
for (const name of ['Original', 'Absent', 'OtherVersion', 'Reserialized']) {
  const r = json('font-live/' + name + '.ps-live.json');
  assert.ok(!r.error && r.version === report.version);
  for (const s of [r.open, r.reopen]) {
    assert.equal(s.warnings, name === 'Absent' ? 1 : 0);
    assert.equal(s.textCount, 1);
    assert.equal(s.texts[0].text, 'PSD');
  }
  report.fontTests.push({ name, open: r.open.texts, reopen: r.reopen.texts });
}
const original = live('text-live/Original.psd.json');
const returned = live('text-live/Reserialized.psd.json');
assert.equal(returned.edited.texts[0].text, 'PSD 7');
assert.equal(returned.edited.texts[0].text, original.edited.texts[0].text);
for (const [stage, label] of [['before','首次打开'], ['edited','同步改字'], ['reopen','另存重开']]) {
  const diff = compare('text-live/Original.psd.' + stage + '.png', 'text-live/Reserialized.psd.' + stage + '.png');
  assert.equal(diff.changed, 0);
  report.views.push({ category: '文字交付', title: 'Sketch 归档 · ' + label, left: '原始 PSD', right: '归档回转 PSD',
    note: '在本地重排 Sketch 归档 JSON 的键顺序和空白，再转回 PSD。未经过 Sketch.app。', ...diff });
}
const edited = live('recovered-live/Edited.psd.json');
assert.equal(edited.open.texts[0].text, 'DSP');
assert.equal(edited.reopen.texts[0].text, 'DSP 7');
const anchor = path => read(path).children.find(l => l.text).text.transform;
assert.deepEqual(anchor('recovered/Edited.psd'), anchor('portability/Original.psd'));
assert.deepEqual(anchor('recovered-live/Edited.psd.edited.psd'), anchor('text-live/Original.psd.edited.psd'));
report.recoveredAnchor = anchor('recovered/Edited.psd');
const recovery = compare('recovered-live/Saved.psd.before.png', 'recovered-live/Edited.psd.before.png');
assert.ok(recovery.changed);
report.views.push({ category: '文字交付', title: 'Sketch 归档 · 改字后重排', left: '原文 PSD', right: '新文字 DSP',
  note: '模拟第三方改字后弃用旧缓存，使用 Arial 字体重新生成可编辑文字。两图内容不同，差异为预期变化。', ...recovery });
const size = read('size/Panorama-resaved.psb');
const image = getLayerImageData(size.children[0]);
assert.deepEqual([size.width, size.height, size.bitsPerChannel], [32768, 256, 16]);
let peak = 0;
const levels = new Set();
for (let i = 0; i < image.data.length; i += 4) {
  const p = i / 4;
  levels.add(image.data[i]);
  peak = Math.max(peak, Math.abs(image.data[i] - (65535 - p % size.width * 2)),
    Math.abs(image.data[i + 1] - Math.floor(p / size.width) * 257), Math.abs(image.data[i + 2] - 49152));
}
assert.equal(levels.size, 32768);
assert.ok(peak <= 1);
report.size.resaved = { levels: levels.size, peak };
writeFileSync(join(root, 'metrics.json'), JSON.stringify(report, null, 2));
console.log(report.version, report.cases.length, 'native checks,', report.fontTests.length, 'font controls, PSB levels', levels.size);
