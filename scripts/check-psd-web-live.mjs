import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { precisionChecks } from './precision-checks.mjs';

const root = process.argv[2];
const report = { views: [] };
const { compare, live } = precisionChecks(root, report);
const first = 'type-live/Variable.psd', second = 'type-live/Static.psd';
const variable = live(first + '.json');
const fixed = JSON.parse(readFileSync(join(root, second + '.json')));
assert.equal(variable.version, fixed.version);
assert.equal(variable.open.texts[0].font, 'NotoSansSC-Regular');
for (const stage of ['open', 'edited', 'reopen'])
  assert.equal(variable[stage].texts[0].text, fixed[stage].texts[0].text);
report.fonts = { variable: variable.open.texts[0], static: fixed.open.texts[0] };
for (const [stage, label] of [['before', '首次打开'], ['edited', '同步改字'], ['reopen', '另存重开']]) {
  const suffix = '.' + stage + '.png';
  report.views.push({ category: 'Web 下载', title: '字体版本 · ' + label, left: '静态版', right: '可变版 400',
    note: '同名字体的交付对照。静态版在此环境的首开告警数为 ' + fixed.open.warnings +
      '，Photoshop 实际选择 ' + fixed.open.texts[0].font + '。可变版使用 ' + variable.open.texts[0].font + '。',
    ...compare(second + suffix, first + suffix) });
}
for (const file of [first, second]) assert.equal(compare(file + '.edited.png', file + '.reopen.png').changed, 0);
for (const file of ['Channel', 'Channel-reference', 'Blend-web']) live('color-live/' + file + '.ps-live.json');
if (existsSync(join(root, 'Spot.psd'))) {
  live('color-live/Spot.ps-live.json');
  const { readPsd } = await import('ag-psd');
  const { extraChannels } = await import('../packages/formats/psd/dist/extra-channels.js');
  const spot = path => {
    const doc = readPsd(readFileSync(join(root, path)), { skipThumbnail: true, useRawData: true });
    assert.ok(doc.rawCompositeDataInfo.globalAlpha);
    assert.equal(doc.channels, 6);
    return extraChannels(doc).spot('Vermilion');
  };
  assert.deepEqual(spot('Spot.psd'), spot('color-live/Spot.ps-resaved.psd'));
}
if (existsSync(join(root, 'Filter-mask.psd'))) {
  for (const name of ['Filter-reference', 'Filter-mask']) live('color-live/' + name + '.ps-live.json');
  const mask = compare('color-live/Filter-reference.ps-render.png', 'color-live/Filter-mask.ps-render.png');
  assert.equal(mask.changed, 0);
  report.views.push({ category: 'Web 下载', title: 'RGB16 · 智能滤镜蒙版', left: 'Photoshop 反选', right: '浏览器下载',
    note: '在浏览器反转羽化蒙版，核对三层智能滤镜的局部效果。', ...mask });
}
const delta = compare('color-live/Channel-reference.ps-render.png', 'color-live/Channel.ps-render.png');
assert.equal(delta.changed, 0);
report.views.push({ category: 'Web 下载', title: 'RGB16 · 反转红通道', left: 'Node 输出', right: '浏览器下载',
  note: '从工具栏选择渐变图层的红通道并反转。检查浏览器下载与 Node 输出的实际渲染。', ...delta });
writeFileSync(join(root, 'metrics.json'), JSON.stringify(report, null, 2));
console.log('Photoshop verified browser downloads', report.fonts);
