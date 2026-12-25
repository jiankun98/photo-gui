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

## 未修改文件原样返回

导入的 PSD/PSB 在文档内容未修改、导出为同类型扩展名时，默认直接返回原始字节，不经过 UDD 重建。因此蒙版、剪贴、调整层、智能对象、图像资源、合成图和原始位深/色彩模式等全部原样保留。

- 需要传入导入时返回的 `assets`，其中要能读到原始 blob；结果包含 `preservedOriginal: true`，CLI 和 MCP 转换报告也会写入该字段。
- 改动任意会影响导出的 UDD 内容、修改 PSD/PSB 扩展名、传入页/画板筛选或 `compositePng` 时，会自动回到重建路径并照常报告降级。来自 PSD 的重建在未显式指定文字排版选项时，会优先尝试保留未修改文字层的原生 `Txt2`，失败后才回退旧导出流程。
- 显式传入 `generateTextLayout` 或 `preserveNativeTextLayout` 时仍走原有文字排版流程。要强制重建未修改文件，传 `preserveOriginal: false`。
- 导入时保存的内容指纹会随 UDD 一起持久化，JSON 序列化后仍可识别未修改文件。升级前导入的旧文档没有指纹，仍按原方式重建。

## 部分修改时的原生差分保留（实验）

导入的 PSD v1 8 位 RGB 文档在**图层结构不变、只修改非文字层**时，重建导出会尝试做原生差分补丁：

- 未修改层的原始图层记录和通道数据（包括 UDD 不表达的栅格蒙版、剪贴标记、部分图层效果等）逐字节保留；
- 原始图像资源、全局蒙版/文档附加块和合成图保持原字节；
- 只替换发生变化的图层记录和通道；结果带 `nativeDelta: { preservedLayers, rewrittenLayers }`。

当前限制：只支持 PSD v1（不含 PSB）8 位 RGB、同一图层顺序与结构、且变动层不是文字层；文字变化、增删/重排图层或结构不匹配时自动回退完整重建。合成图字节按要求保留，因此像素变化后的外部缩略图可能滞后，Photoshop 打开时会按图层重新合成。离线验证运行 `node scripts/verify-psd-native-delta.mjs`；今日全部优化汇总到单张手工空白示例可运行 `node scripts/make-today-sample.mjs`（输出 `artifacts/psd-today/`）。

## 通用文本样式：渐变、描边、阴影与旋转

PSD 与 CGPKG/Scene 之间往返支持以下可直接用于案例图的通用文字样式：

- 纯色文字与旋转（`node.rotation`）；
- 文字渐变填充：CSS `background-image: linear-gradient(...)` + `background-clip: text` + `-webkit-text-fill-color: transparent` 对应 PSD `Gradient Overlay` 效果；支持任意 CSS 角度的线性渐变、颜色与透明度停止点；
- 文字描边：CSS `-webkit-text-stroke` / `-webkit-text-stroke-width` / `-webkit-text-stroke-color` 对应 PSD 文字层的 `Stroke` 效果，居中描边，支持颜色、宽度与透明度；
- 文字阴影：`text-shadow` 与 `filter: drop-shadow(...)` 都可映射为多个 PSD 投影效果，使用正常混合模式并保留偏移、模糊和颜色/透明度。

其他无法结构化的文字样式（如径向/锥形渐变文字、`blur()` 等非 `drop-shadow` 滤镜、竖排 `writing-mode`、文字层背景）在提供 `--rasterize` 时会**按节点自动栅格化为图片图层**，并在 `degraded` 中记录 `scene.text` / `rasterize`；没有栅格化器时保留可编辑文字并记录忽略的 CSS 属性。基础通用样式已验证可生成可编辑 PSD 文字与 `Txt2`；Photoshop 实机外观复核仍待补。

## 默认从字体生成 Txt2

导出含可编辑文字的 PSD 或 PSB 时，会自动尝试生成文档级 Txt2。需要提供字体文件所在的资产存储，无需源 PSD。命令行示例在仓库根目录构建后运行。

```bash
pnpm cg convert --input ./design.cgpkg --to psd --rasterize --output ./layout-test.psd --report ./layout-test.json
```

```ts
const result = await exportPsd(document, { assets });
if (result.ok && result.data) console.log(result.data.degraded);
```

CLI 保留显式开启开关 `--generate-txt2`，用 `--no-generate-txt2` 关闭。`exportPsd`、`convertDesign`、`exportDesign` 和 MCP 的 `cg_convert` 使用 `generateTextLayout: false` 关闭。关闭后仍导出可编辑文字。使用 `--rasterize` 可以为可编辑文字附带预览。配合 `--rasterize-text` 会把文字转为图片并跳过自动排版，不能同时显式指定 `--generate-txt2`。

- 支持横排点文字、每层单一样式、常用简繁汉字和拉丁字符、显式换行、左中右对齐、旋转及字距。字体须有可识别的 PostScript 名、Unicode cmap 4 或 12 和水平度量表。
- 写入 Txt2 版本 13，包含引擎信息、字体版本（如有）、逐行字形和位置。关闭自动字偶距和连字。未实现复杂文字塑形、自动折行及通用的 Photoshop 基线算法。字体仍需另行安装，尤其注意子集字体与本机完整版的字形编号可能不同。
- 可变字体仅支持单一 `wght` 轴。优先使用文字样式的字重，其次为字体资产声明值，均未指定时采用 `fvar` 默认值。不同字重各有独立的字体记录，不再叠加仿粗。非默认字重需要隐式字形索引的 HVAR，支持 avar 1.0 映射。多轴、越界或无法计算字宽时整份回退。
- 对包含汉字的可变 TrueType 字体，使用 `gvar` 计算当前字重下 h、p 的轮廓上下界，按 Noto Sans SC 实测关系估计行框。只支持简单轮廓和完整点集的单轴变化，不支持稀疏点插值或中间区域。ASCII 数字使用 GSUB 的 `latn` 默认语言系统下的 `locl` 单字形替换。此路径未覆盖任意脚本、语言或复杂塑形。其他字体的行框仍可能与 Photoshop 不同。
- `text.variable-font` 的 `experimental-weight-axis` 记录列出实际写入的字重。TySh 单独无法保存此轴值，若 Photoshop 放弃 Txt2，仍可能显示默认实例。可用 `inspectPsdTextLayout` 查看样式的 `designCoordinates`，其顺序对应字体轴顺序。
- 缺字、缺字体资产、混合样式、空行或回读不一致时，导出器放弃整份 Txt2，按原流程导出，并在 `degraded` 中记录 `text.generated-layout`。没有可编辑文字层时不生成 Txt2。单独指定 `preserveNativeTextLayout: true` 时只尝试保留原生排版。显式将保留和生成都设为 `true` 时按冲突回退。

[Windows Photoshop 2026 实测](../../../后续解决方案评估.md) 中，峰会海报的 35 层和小票海报的 20 层文字首次打开及编辑另存重开均无警告。缺少本机擎天简字体时，峰会海报使用该字体的 3 层仍会报警。验证新字体或新版本时，请在副本上检查图层警告、文字和位置，编辑后另存、关闭再重开。离线自检可运行 `node scripts/verify-psd-generate-txt2.mjs`。

### 检查导出结果

先查看转换报告的 `degraded`。若有 `text.generated-layout`，请按该条记录的 `message` 排查回退原因。若只出现 `text.variable-font`，可按其 `path` 区分同名字体的不同实例。再从仓库根目录检查生成的文件。

```bash
node scripts/verify-psd-txt2.mjs --inspect ./layout-test.psd
```

确认 `version` 为 `13`，在 `layers` 中按图层名和原文找到目标层，核对 `styles` 内的 `font`、`designCoordinates` 和 `tracking`。例如峰会海报的“扫码报名”使用 `NotoSansSC-Thin`，设计坐标为 `[600]`，字距为 `42`。字体名中的 Thin 是该字体文件的默认实例名，仅凭名称无法判断写入的字重。

## 实验功能：保留原始 PSD 的文字排版

如果源 PSD 已经有 Photoshop 写入的文档级排版数据（`Txt2`），且文字未修改，重建导出时会优先复用原始排版。导入过的 PSD 文档在默认重建（未显式传入文字排版选项）时自动尝试该路径；直接调用 `exportPsd` 时也可显式传入 `preserveNativeTextLayout: true`。请传入导入时返回的 `assets`，导出器会重新读取源文件和图层像素，额外占用内存。

目前只尝试保留 8 位 RGB 文档中的横排、单字体点文字。支持重排图层，但要保留原始图层来源、预览和画布。任一文字层不符合条件、缺少原文件或写入后回读不一致时，整份文件按默认方式导出，原因见 `degraded` 中的 `text.native-layout`。省略的段落属性按 ag-psd 的默认值等价比较，不再因 `paragraphStyle` 默认值差异回退。此选项无法为新建文档或改写过的文字生成新排版。交付前请在 Photoshop 中检查字体、编辑和另存重开。

诊断时可把 `ag-psd` 的 `readPsd` 结果传给 `inspectPsdTextLayout`，查看字体表、图层索引、变换、样式区间和逐行字形编号。缺少 `Txt2`、版本不支持或校验失败时会抛出错误。也可在仓库根目录构建后运行 `node scripts/verify-psd-txt2.mjs --inspect sample.psd`。报告包含文字原文。
