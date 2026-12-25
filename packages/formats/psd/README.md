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

## 部分修改时的原生差分保留

导入的 **PSD v1 8 位 RGB** 文档在画布尺寸不变时，重建导出会尝试做原生差分补丁（不再要求图层结构或文字完全不变）：

- **未修改层**（以原始 `source.rawRef` 唯一匹配且 UDD 浅层字段摘要不变为准）的原始图层记录和通道数据（包括 UDD 不表达的栅格蒙版、剪贴标记、外发光等图层效果）逐字节保留。图层新增、删除、重排或跨组移动不影响其他未修改层的保留；
- **修改/新增层**使用重建后的图层记录与通道。`LyId` 会与保留层自动去重（包括克隆节点残留相同 `rawRef` 的情况）；
- **文字层与 Txt2**：未改文字层在输出含重建 `Txt2` 时保留原记录与像素预览并复用重建的 `TySh` 以匹配 `TextIndex`；输出不含 `Txt2` 时连原始 `TySh` 也逐字节保留。全局 `Txt2` 取自重建结果（通过回读一致性校验）；重建无法生成 `Txt2`（例如无字体二进制）时**移除陈旧 `Txt2`** 而不是留下错误索引；
- 原始文件头、图像资源、色彩模式数据、全局蒙版/附加块和原始合成图字节保持原样。合成图字节保留意味着外部缩略图可能滞后；已用 Photoshop 2026 验证其打开后按图层实际渲染，渲染结果与原生修改参考图一致；
- 补丁写回前会用 `readPsd` 回读并校验 `inspectPsdTextLayout`，不匹配时自动回退完整重建。结果带 `nativeDelta: { preservedLayers, rewrittenLayers }`。

**文字警告注意（Photoshop 2026 实测）**：PS 2026 在文档缺少 `Txt2` 时会对所有可编辑文字层给出 `textWarningLevel`/`oldText` 标记（图层仍可编辑，字符串不丢）。若提供字体资产（例如 `assets` 中有对应字体文件），原生 `Txt2` 不能整份复用时导出器会自动改用 `writeGeneratedLayout` 重新生成覆盖全部文字层的 Txt2（报告中记录 `text.native-layout` / `regenerate-txt2`），此时文字修改/重排差分件在 PS 首开与另存重开均为 0 警告。无字体字节时未改文字层虽已逐字节保留原生排版块，但仍受 PS 的全局无 Txt2 警告策略影响，可在 PS 中执行“文字 → 更新所有文字图层”。

离线验证运行 `node scripts/verify-psd-native-delta.mjs` 和 `node scripts/verify-psd-p0.mjs`；汇总示例可运行 `node scripts/make-today-sample.mjs`（输出 `artifacts/psd-today/`）。本机 Photoshop COM 实机检查（首开 + 另存重开警告、位深/色彩模式、渲染 PNG）可运行 `pwsh -File scripts/verify-psd-p0-live.ps1 -Paths <导出文件列表> -OutDir <报告目录>`。

## 重建路径保留位深、色彩模式与图像资源

对来自原生 PSD/PSB、画布尺寸未变且未指定页/画板筛选的重建导出（非直通），默认保留原始文档级格式信息：

- `bitsPerChannel` 与 `colorMode`：支持分层写入的组合为 RGB 8/16/32 位、灰度 8/16/32 位、CMYK 8/16 位。其他组合（如位图 Bitmap、索引色 Indexed 等不支持图层的模式）回退 8 位 RGB 并在 `degraded` 中记录 `colorMode.<mode>.<bits>` / `rgb8-rebuild`。
- **图像资源**：原始 `imageResources`（含分辨率 DPI、ICC 色彩配置文件字节等）随重建写回；非空原始色彩模式数据段（如 32 位 `hdrt`、CMYK 自定义数据）原字节写回。
- **合成图**：未显式传入 `compositePng` 时，按导出图层自底向上合成 RGBA 合并预览（支持 `normal`、`multiply`、`screen`、`darken`、`lighten`、`overlay` 混合与组不透明度），替代旧版默认的全透明空合成图。
- 报告字段 `preservedFormat: { bitsPerChannel, colorMode }` 会出现在 `exportPsd`、`convertDesign`、CLI `--report` 和 MCP `cg_convert` 输出中。传 `preserveColorMode: false`（CLI `--no-preserve-color-mode`、MCP `preserveColorMode: false`）可强制 8 位 RGB 重建。

限制：完整重建的图层像素来自 UDD 的 8 位 RGBA 预览/图像资产，因此 16/32 位导出仅文件头与文档格式保留原位深，被重建层的有效位精度不恢复（`pixel.bit-depth` / `rgba8-source-rebuild` 降级记录；原生差分不适用于 16 位 `Lr16` 结构）。CMYK 重建的像素从 RGBA 转换且未按 ICC 校色（`colorMode.cmyk` / `rgba-to-cmyk` 记录），但色彩模式、位深和原始 ICC 资源字节保持。另外，ag-psd 直接写出的 PSB 文件在 Photoshop 2026 中可能无法打开；PSB 原样直通不受影响。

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

- 支持横排点文字、每层单一样式、常用简繁汉字、拉丁字符及 BMP 常用符号（如 `→ € ¥ © ® ™ ± × ÷ ●`）、显式换行（含空行与尾部换行）、左中右及 `justify-*` 对齐、旋转、字距、下划线（Txt2 键 `16: 2`）与删除线（键 `15: 2`）。字体须有可识别的 PostScript 名、Unicode cmap 4 或 12 和水平度量表。
- 行高支持数值像素或字符串（`'24px'`、`'1.4'`、`'1.5em'`、`'120%'`、`'normal'`），统一换算为像素 leading，TySh 与 Txt2 保持一致。复杂塑形脚本区（阿拉伯、希伯来、天城文、泰文、缅甸文、组合附加符号等）、混合样式 `styleRuns` 和仿射矩阵仍不支持生成，触发整份回退。
- 字体资产按 `id` → `postScriptName` → `family`（含大小写容错）查找，多候选按 `fontWeight` 距离与 `fontStyle` 消歧；把 PostScript 名直接写在 `fontFamily` 中也能正确映射到对应字重。
- 文档资产缺少字体二进制时，可传 `resolveFontBytes`（`exportPsd` / `exportDesign` / `convertDesign` 的同名选项）提供外部字体文件字节（如本机已安装字体）；CLI `cg convert` 与 MCP `cg_convert` 导出 PSD 时默认启用内置系统字体解析器（只读扫描系统字体目录，按 `OS/2.usWeightClass` 匹配字重、内置位标记斜体，不安装或修改任何字体），CLI 可用 `--no-system-fonts` 关闭。
- 做配套字体交付包时，可传 `preferResolvedFontBytes: true`（`PsdExportOptions` / `ExportDesignOptions` / `ConvertOptions`）：当外部解析器能提供 PostScript 名完全一致的字体文件字节时，Txt2 优先用该二进制生成，保证字形编号与将要交付的完整字体一致；并用 `onFontUsed` 回调获取 Txt2 实际使用的每个唯一字体二进制。Node 侧完整打包实现见 `packages/agent/src/cli/font-package.ts`，规则文档见根目录《psd字体与导出规则.md》。
- 写入 Txt2 版本 13，包含引擎信息、字体版本（如有）、逐行字形和位置。关闭自动字偶距和连字。未实现复杂文字塑形、自动折行及通用的 Photoshop 基线算法。字体仍需另行安装，尤其注意子集字体与本机完整版的字形编号可能不同。
- 可变字体仅支持单一 `wght` 轴。优先使用文字样式的字重，其次为字体资产声明值，均未指定时采用 `fvar` 默认值。不同字重各有独立的字体记录，不再叠加仿粗。非默认字重需要隐式字形索引的 HVAR，支持 avar 1.0 映射。多轴、越界或无法计算字宽时整份回退。
- 拉丁非 CJK 行框采用 Photoshop 2026 实测关系：外层顶线 `top = (units + sCapHeight)/2`，内层顶线 `innerTop = top`，内层底线 `innerBottom = (units - sCapHeight)/2`，外层底线 `bottom = -head.yMin`（已核对 14 种拉丁字体原生 Txt2）；无 `sCapHeight` 时回退原字体度量。CJK 字体按 `typoAsc` 作顶线，并使用 `gvar` 计算当前字重下 h、p 轮廓上下界作内层行框；CJK 判定改为扫描 `cmap` 是否映射 `U+4E00–9FFF` 汉字（兼容缺少 U+4E00 的子集字体）。
- `text.variable-font` 的 `experimental-weight-axis` 记录列出实际写入的字重。TySh 单独无法保存此轴值，若 Photoshop 放弃 Txt2，仍可能显示默认实例。可用 `inspectPsdTextLayout` 查看样式的 `designCoordinates`，其顺序对应字体轴顺序。
- 缺字（字形不在字体中）、复杂塑形、混合样式或回读不一致时，导出器放弃整份 Txt2，按原流程导出，并在 `degraded` 中记录 `text.generated-layout`。没有可编辑文字层时不生成 Txt2。单独指定 `preserveNativeTextLayout: true` 时只尝试保留原生排版。显式将保留和生成都设为 `true` 时按冲突回退。
- **文字层像素缓存与“打开即见字”**：Photoshop 打开 PSD 时使用文字层自带的像素通道显示，不会自动按 Txt2/TySh 光栅化。若 UDD 没有 `text.preview`，文字层像素框为空（`degraded` 记录 `text.raster-preview`），虽然文字参数 0 警告且可编辑，画面上需触发一次文字重排（如编辑文字）才显示。从 `.cgpkg` 转出时推荐用 **`--text-previews`**（CLI）/ `textPreviews: true`（MCP `cg_convert`、SDK `convertDesign` 需配 `textPreviewRasterizer`）：它只为可编辑文字渲染预览位图（内部走独立 `textPreviewRasterizer` 钩子），**不会**像 `--rasterize` 那样把 SVG/Canvas/复杂 CSS 节点也栅格化，所有文字层保持可编辑、Txt2 保留且首开即见字。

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
