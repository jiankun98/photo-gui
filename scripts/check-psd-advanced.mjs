import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPsd, getLayerMaskImageData, getLayerRealMaskImageData, getFilterEffectsMaskExtraImageData, getFilterEffectsMaskImageData } from 'ag-psd';
import { ensureReaderHooks } from '../packages/formats/psd/dist/importer.js';
import { extraChannels } from '../packages/formats/psd/dist/extra-channels.js';
import { precisionChecks } from './precision-checks.mjs';
const { PNG } = createRequire(new URL('../packages/core/package.json', import.meta.url))('pngjs');
ensureReaderHooks();
const root = process.argv[2];
const report = { views: [] };
const { live, compare } = precisionChecks(root, report);
function native(file) {
  return readPsd(readFileSync(join(root, file+'.psd')), { useRawData: true, skipThumbnail: true });
}
function view(category, title, left, right, a, b, note) {
  const result = compare(a, b);
  report.views.push({ category, title, left, right, note, ...result });
  console.log(title, 'changed', result.changed, 'max', result.max, 'mae', result.mae.toFixed(5));
  return result;
}
function plate(doc, file) {
  const values = extraChannels(doc).spot('Vermilion');
  const png = new PNG({ width: doc.width, height: doc.height });
  for (let i = 0; i < values.length; i++) {
    const v = Math.round(values[i] / (doc.bitsPerChannel === 16 ? 257 : 1));
    png.data.set([v,v,v,255], i * 4);
  }
  writeFileSync(join(root, file), PNG.sync.write(png));
  return values;
}
function equal(a,b,max) {
  assert.equal(a.length, b.length);
  const i = a.findIndex((v,i) => !(Math.abs(v - b[i]) <= max));
  assert.equal(i, -1, 'Native sample ' + i + ' differs by ' + Math.abs(a[i] - b[i]));
}
for (const [name, label, note] of [
  ['Stack','多滤镜堆叠','依次执行高斯模糊、反相和方框模糊，使用 22 像素羽化的四边形蒙版。'],
  ['Mask','滤镜蒙版','只反转智能滤镜蒙版。独立参考在 Photoshop 中先反选再创建滤镜。'],
  ['Filter','智能滤镜','16 位嵌入对象反转红通道，保留 6 像素高斯模糊。'],
  ['Vector8','复合蒙版 8 位','矩形、三次曲线挖孔、交集、排除与渐变像素蒙版。'],
  ['Vector16','复合蒙版 16 位','高位深矢量路径与可编辑渐变蒙版叠加。'],
  ['CMYK8','透明 CMYK 8 位','反转半透明图层的青版和独立专色。合成图之外另行核对专色版。'],
  ['CMYK16','透明 CMYK 16 位','保留叠印位置、透明度和专色定义，另行比较专色版。']
]) {
  const base = 'live/' + name + '-';
  for (const suffix of ['source','expected','edited']) live(base+suffix+'.ps-live.json');
  const copy = 'reopened/'+name+'-edited.ps-resaved';
  live(copy+'.ps-live.json');
  const result = native(base+'edited.ps-resaved'), ref = native('controls/'+name+'-expected');
  const source = base+'source.ps-render.png', target = base+'expected.ps-render.png', output = base+'edited.ps-render.png';
  const change = view(label, '编辑前后', '原稿', '编辑稿', source, output, note);
  assert.ok(change.changed);
  const match = view(label, '目标与输出', '独立目标稿', '编辑稿', target, output, note);
  const reopen = view(label, '另存重开', '编辑稿', 'Photoshop 重开', output, copy+'.ps-render.png', note);
  if (name.startsWith('Vector')) {
    live(base+'preview.ps-live.json');
    const preview = view(label, '合成预览', 'Photoshop 图层合成', '程序预览', output,
      base+'preview.ps-render.png', '检查路径边缘的采样和栅格蒙版覆盖率。');
    assert.equal(result.children[1].vectorMask.paths.length, 4);
    // Photoshop 27 saves the raster plane at -3 for the 8-bit control,
    // but drops the combined cache and saves it at -2 for the 16-bit one.
    const layer = result.children[1];
    const raster = layer.realMask ? getLayerRealMaskImageData(layer) :
      !layer.mask?.fromVectorData && getLayerMaskImageData(layer);
    assert.ok(raster);
    equal(raster.data, getLayerRealMaskImageData(ref.children[1]).data, 1);
    assert.ok(preview.max <= 8 && preview.mae < (name === 'Vector8' ? 0.004 : 0.11));
  } else if (!name.startsWith('CMYK')) {
    if (name !== 'Filter') {
      const filters = result.children[1].placedLayer.filter;
      assert.equal(filters.maskEnabled, true);
      assert.deepEqual(filters.list.map(f => f.type), ['gaussian blur', 'invert', 'box blur']);
      const mask = doc => getFilterEffectsMaskExtraImageData(doc.filterEffectsMasks[0]).data;
      equal(mask(result), mask(ref), 1);
    }
    const item = result.children[1].placedLayer.filter.list[0];
    assert.equal(item.type, 'gaussian blur');
    assert.equal(item.filter.radius.value, 6);
    equal(getFilterEffectsMaskImageData(result.filterEffectsMasks[0]).data,
      getFilterEffectsMaskImageData(ref.filterEffectsMasks[0]).data, 2);
  } else {
    assert.equal(result.channels, 6);
    assert.ok(result.rawCompositeDataInfo.globalAlpha);
    assert.deepEqual(result.imageResources.alphaChannelDisplayInfo, ref.imageResources.alphaChannelDisplayInfo);
    const a = name+'-spot-expected.png', b = name+'-spot-saved.png', original = name+'-spot-original.png';
    plate(native('controls/'+name+'-source'), original);
    equal(plate(ref,a), plate(result,b), 0);
    const desc = '从 PSD 原生专色通道提取灰度图。黑色表示满墨，白色表示无墨。';
    assert.ok(view(label,'专色编辑','原稿','重开副本',original,b,desc).changed);
    assert.equal(view(label,'专色核对','目标稿','重开副本',a,b,desc).changed,0);
  }
  assert.equal(match.changed, 0);
  assert.equal(reopen.changed, 0);
}
writeFileSync(join(root, 'metrics.json'), JSON.stringify(report, null, 2));
