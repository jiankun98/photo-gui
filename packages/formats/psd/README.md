# @canvas-gui/formats-psd

在 PSD/PSB 和 UDD 之间转换图层、文字、像素、矢量形状及部分样式。

```ts
import { importPsd, exportPsd } from '@canvas-gui/formats-psd';

const imported = await importPsd(bytes, { fileName: 'poster.psd' });
if (!imported.ok || !imported.data) throw new Error(JSON.stringify(imported.errors));
const exported = await exportPsd(imported.data.document, {
  fileName: 'copy.psd',
  assets: imported.data.assets
});
if (!exported.ok || !exported.data) throw new Error(JSON.stringify(exported.errors));
console.log(exported.data.bytes, exported.data.degraded);
```

`detectPsd` 可检测文件。输出文件名以 `.psb` 结尾时生成 PSB。文字可同时携带编辑属性和位图预览。编辑时可能需要安装对应字体。部分蒙版和效果会降级，请查看结果中的 `degraded`。

## 实验功能：从字体生成 Txt2

新建文档或从 `.cgpkg` 转换时，使用 `generateTextLayout: true`。需要提供字体文件所在的资产存储，无需源 PSD。命令行示例在仓库根目录构建后运行。

```bash
pnpm cg convert --input ./design.cgpkg --to psd --rasterize --generate-txt2 --output ./layout-test.psd --report ./layout-test.json
```

```ts
const result = await exportPsd(document, { assets, generateTextLayout: true });
if (result.ok && result.data) console.log(result.data.degraded);
```

`convertDesign` 和 `exportDesign` 也接受该选项。使用 `--rasterize` 可以为可编辑文字附带预览。`--rasterize-text` 会把文字转为图片，不能与 `--generate-txt2` 合用。

- 支持横排点文字、每层单一样式、常用简繁汉字和拉丁字符、显式换行、左中右对齐、旋转及字距。字体须有可识别的 PostScript 名、Unicode cmap 4 或 12 和水平度量表。
- 写入 Txt2 版本 13，包含引擎信息、字体版本（如有）、逐行字形和位置。关闭自动字偶距和连字。未实现复杂文字塑形、自动折行及通用的 Photoshop 基线算法。字体仍需另行安装，尤其注意子集字体与本机完整版的字形编号可能不同。
- 可变字体仅支持单一 `wght` 轴。优先使用文字样式的字重，其次为字体资产声明值，均未指定时采用 `fvar` 默认值。不同字重各有独立的字体记录，不再叠加仿粗。非默认字重需要隐式字形索引的 HVAR，支持 avar 1.0 映射。多轴、越界或无法计算字宽时整份回退。行框仍使用默认轮廓估计，未插值字形轮廓。
- `text.variable-font` 的 `experimental-weight-axis` 记录列出实际写入的字重。TySh 单独无法保存此轴值，若 Photoshop 放弃 Txt2，仍可能显示默认实例。可用 `inspectPsdTextLayout` 查看样式的 `designCoordinates`，其顺序对应字体轴顺序。
- 缺字、缺字体、混合样式、空行或回读不一致时，导出器放弃整份 Txt2，按原流程导出，并在 `degraded` 中记录 `text.generated-layout`。与 `preserveNativeTextLayout` 同时启用也会回退。没有可编辑文字层时不生成 Txt2。

此功能默认关闭。[Photoshop 2026 实测](../../../后续解决方案评估.md) 中，旧版写入器生成的单层 Arial 触发更新提示，海报的 Noto Sans SC 图层进入编辑后字重变细。版本 13 仅完成离线验证。此前对不完整排版记录的实验曾导致 Photoshop 异常。请保存其他工作，在独立 Photoshop 会话中测试副本，核对警告、文字内容和位置，编辑后另存、关闭再重开。离线自检可运行 `node scripts/verify-psd-generate-txt2.mjs`。

### 检查导出结果

先查看转换报告的 `degraded`。若有 `text.generated-layout`，请按该条记录的 `message` 排查回退原因。若只出现 `text.variable-font`，可按其 `path` 区分同名字体的不同实例。再从仓库根目录检查生成的文件。

```bash
node scripts/verify-psd-txt2.mjs --inspect ./layout-test.psd
```

确认 `version` 为 `13`，在 `layers` 中按图层名和原文找到目标层，核对 `styles` 内的 `font`、`designCoordinates` 和 `tracking`。例如峰会海报的“扫码报名”使用 `NotoSansSC-Thin`，设计坐标为 `[600]`，字距为 `42`。字体名中的 Thin 是该字体文件的默认实例名，仅凭名称无法判断写入的字重。

## 实验功能：保留原始 PSD 的文字排版

如果源 PSD 已经有 Photoshop 写入的文档级排版数据（`Txt2`），且文字未修改，可在上面的 `exportPsd` 选项中加入 `preserveNativeTextLayout: true`。请传入导入时返回的 `assets`，导出器会重新读取源文件和图层像素，额外占用内存。默认关闭。

目前只尝试保留 8 位 RGB 文档中的横排、单字体点文字。支持重排图层，但要保留原始图层来源、预览和画布。任一文字层不符合条件、缺少原文件或写入后回读不一致时，整份文件按默认方式导出，原因见 `degraded` 中的 `text.native-layout`。此选项无法为新建文档或改写过的文字生成新排版。交付前请在 Photoshop 中检查字体、编辑和另存重开。

诊断时可把 `ag-psd` 的 `readPsd` 结果传给 `inspectPsdTextLayout`，查看字体表、图层索引、变换、样式区间和逐行字形编号。缺少 `Txt2`、版本不支持或校验失败时会抛出错误。也可在仓库根目录构建后运行 `node scripts/verify-psd-txt2.mjs --inspect sample.psd`。报告包含文字原文。
