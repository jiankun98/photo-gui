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
- **只调整结构**时，删除、重排和跨组移动可以返回 `nativeDelta.rewrittenLayers === 0`。导出器按输出层数和原始路径识别结构变化。显式指定 `preserveOriginal: false` 会跳过直通和差分，执行完整重建；
- **修改/新增层**使用重建后的图层记录与通道。原始蒙版随未改层保留，重写的图层仍可能报告 `mask.layer` 降级。重复 `rawRef` 不会重复拼接原始图层记录。差分按 `lyid` 读取原 ID，唯一匹配的修改层保留原 ID，新增和来源重复的层使用新 ID，避免与保留层或已删除层冲突。完整重建也会给所有导出层分配唯一 ID；
- **文字层与 Txt2**。未修改文字层在全局 `Txt2` 逐字节相同或输出省略该块时保留原始 `TySh` 和像素通道。全局排版改变时复用重建的 `TySh`，使 `TextIndex` 对应新排版。无法生成排版时移除失效的 `Txt2`。
- 原始文件头、图像资源、色彩模式数据、全局蒙版/附加块和原始合成图字节保持原样。合成图字节保留意味着外部缩略图可能滞后；已用 Photoshop 2026 验证其打开后按图层实际渲染，渲染结果与原生修改参考图一致；
- 补丁写回前会用 `readPsd` 回读并校验 `inspectPsdTextLayout`，不匹配时自动回退完整重建。结果带 `nativeDelta: { preservedLayers, rewrittenLayers }`。

**文字警告注意（Photoshop 2026 实测）**：PS 2026 在文档缺少 `Txt2` 时会对所有可编辑文字层给出 `textWarningLevel`/`oldText` 标记（图层仍可编辑，字符串不丢）。若提供字体资产（例如 `assets` 中有对应字体文件），原生 `Txt2` 不能整份复用时导出器会自动改用 `writeGeneratedLayout` 重新生成覆盖全部文字层的 Txt2（报告中记录 `text.native-layout` / `regenerate-txt2`），此时文字修改/重排差分件在 PS 首开与另存重开均为 0 警告。无字体字节时未改文字层虽已逐字节保留原生排版块，但仍受 PS 的全局无 Txt2 警告策略影响，可在 PS 中执行“文字 → 更新所有文字图层”。

构建后在仓库根目录运行以下 PowerShell 命令。前三项离线检查无需 Photoshop。最后一项通过 Windows COM 记录首开和另存重开时的文字警告、位深、色彩模式及 `nativeLayers` 中的蒙版、剪贴和效果标志，并生成 PNG。

```powershell
$run = Join-Path ./artifacts ([guid]::NewGuid().ToString('N'))
$env:PSD_DELTA_DEMO_DIR = Join-Path $run 'samples'
try { node scripts/verify-psd-native-delta.mjs } finally { Remove-Item Env:PSD_DELTA_DEMO_DIR }
node scripts/verify-psd-p0.mjs
node scripts/verify-psd-live-safety.mjs
$files = (Get-ChildItem -LiteralPath "$run/samples" -Filter '*.psd').FullName
./scripts/verify-psd-p0-live.ps1 -Paths $files -OutDir "$run/reports"
```

实机脚本拒绝验证已经打开的输入文件，也不会覆盖已有输出。请使用新报告目录。脚本仅关闭本次打开的文档和渲染副本，退出时恢复活动文档、标尺单位与对话框设置。检查失败时会报告错误并返回失败状态。加 `-EditText` 可在副本中给首个文字层追加 “ 7”，检查所有层文字是否在另存重开后符合预期。报告中 `open`、`edited`、`reopen` 分别记录三个阶段，需单独核对警告数和字体。

### 复杂分层样本

在仓库根目录运行。生成器需要 Chromium 和本机 Noto Sans SC 可变字体，默认读取 `C:/Windows/Fonts/NotoSansSC-VF.ttf`，可在输出目录后传入字体路径。样本不嵌入字体文件。使用新的输出目录，实机步骤需要 Windows Photoshop 和相同字体。

```powershell
pnpm build
New-Item -ItemType Directory -Path artifacts/orbit-run
node scripts/make-psd-regression.mjs artifacts/orbit-run/input
$files = (Get-ChildItem artifacts/orbit-run/input -Filter '*.psd').FullName
./scripts/verify-psd-p0-live.ps1 -Paths $files -OutDir artifacts/orbit-run/ps -EditText
node scripts/check-psd-regression.mjs artifacts/orbit-run/ps
```

脚本创建 900×1120 的原创分层海报和四个变体，核对直通、删除、重排、跨组移动和透明度变化。实机脚本在内存中给第一层文字追加“ 7”，另存新文件并重开。检查器验证文字、字体、ID、蒙版、剪贴、效果、结构和透明度，再比较改字前由 Photoshop 输出的 PNG 像素。该检查不评估不同系统的字体替换或色彩管理。

### P1 图层与文字回归

- `node scripts/verify-psd-txt2.mjs --strict sample1.psd sample2.psd` 对所有指定样本要求保留原生 Txt2，任一回退都会返回失败。普通模式允许检测预期回退。
- `node scripts/verify-psd-p1.mjs` 使用本地 `NotoSansSC-VF.ttf` 和 `NotoSerifSC-VF.ttf` 检查多语言、400/600/700 字重、原生往返和缺字回退。默认查找 Windows 字体目录，未找到会注明跳过。可设 `PSD_P1_FONT_DIR` 指定目录。设 `PSD_P1_OUT` 为新目录时要求两份字体齐全，并调用 Chromium 生成带预览的 PSD。
- 在 Windows Photoshop 2026 上用 `./scripts/verify-psd-p0-live.ps1 -Paths $files -OutDir "$run/edited" -EditText` 复测。输入应为包含可编辑文字的 PSD。

## 重建路径保留位深、色彩模式与图像资源

对来自原生 PSD/PSB、画布尺寸未变且未指定页/画板筛选的重建导出（非直通），默认保留原始文档级格式信息：

- `bitsPerChannel` 与 `colorMode`：支持分层写入的组合为 RGB 8/16/32 位、灰度 8/16/32 位、CMYK 8/16 位。其他组合（如位图 Bitmap、索引色 Indexed 等不支持图层的模式）回退 8 位 RGB 并在 `degraded` 中记录 `colorMode.<mode>.<bits>` / `rgb8-rebuild`。
- **图像资源**：原始 `imageResources`（含分辨率 DPI、ICC 色彩配置文件字节等）随重建写回；非空原始色彩模式数据段（如 32 位 `hdrt`、CMYK 自定义数据）原字节写回。
- **合成图**：未显式传入 `compositePng` 时，按导出图层自底向上合成 RGBA 合并预览（支持 `normal`、`multiply`、`screen`、`darken`、`lighten`、`overlay` 混合与组不透明度），替代旧版默认的全透明空合成图。
- 报告字段 `preservedFormat: { bitsPerChannel, colorMode }` 会出现在 `exportPsd`、`convertDesign`、CLI `--report` 和 MCP `cg_convert` 输出中。传 `preserveColorMode: false`（CLI `--no-preserve-color-mode`、MCP `preserveColorMode: false`）可强制 8 位 RGB 重建。

原生图层引用唯一、图层内容和图片资产未改动、边界及格式匹配时，重建可直接复用原始通道。PSD 与 PSB 互转时，RLE 通道仅改写逐行长度表。16/32 位 RGB 和 8 位 CMYK 样本已在 Windows Photoshop 27.0.0 中验证 PSD、PSB 打开和重存。此结果不覆盖超大文件和所有压缩组合。

RGB 16/32 位原生通道和合成预览支持[高位深像素编辑](#高位深像素编辑)。来自 RGBA8 的新图层、替换图像和显式 PNG 合成预览受原始精度限制。默认 CMYK 重新编码使用近似转换。要按 ICC 转换，可使用下文的 `convertPsdIcc` 或 [Photoshop 原生入口](../../agent/README.md#icc-转换)。

## 通用文本样式：渐变、描边、阴影与旋转

PSD 与 CGPKG/Scene 之间往返支持以下可直接用于案例图的通用文字样式：

- 纯色文字与旋转（`node.rotation`）；
- 文字渐变填充：CSS `background-image: linear-gradient(...)` + `background-clip: text` + `-webkit-text-fill-color: transparent` 对应 PSD `Gradient Overlay` 效果；支持任意 CSS 角度的线性渐变、颜色与透明度停止点；
- 文字描边：CSS `-webkit-text-stroke` / `-webkit-text-stroke-width` / `-webkit-text-stroke-color` 对应 PSD 文字层的 `Stroke` 效果，居中描边，支持颜色、宽度与透明度；
- 文本框边框：从 `.cgpkg` 导出时，`border: 4px solid #40e4bf` 或等价的 `borderWidth`、`borderStyle`、`borderColor` 会生成同组的独立形状层和可编辑文字层。形状使用内侧描边，颜色透明度写入形状层的不透明度。支持像素圆角、旋转、实线、虚线和点线。虚线和点线的间距、拐角衔接可能与浏览器有差异。单边边框、各边宽度不同等复杂样式在开启渲染时会将整个文字节点转为像素图层，报告标记为 `text-style:text-border`。
- 文字阴影：`text-shadow` 与 `filter: drop-shadow(...)` 都可映射为多个 PSD 投影效果，使用正常混合模式并保留偏移、模糊和颜色/透明度。

其他无法结构化的文字样式（如径向/锥形渐变文字、`blur()` 等非 `drop-shadow` 滤镜、竖排 `writing-mode`、文字层背景）在提供 `--rasterize` 时会**按节点自动栅格化为图片图层**，并在 `degraded` 中记录 `scene.text` / `rasterize`；没有栅格化器时保留可编辑文字并记录忽略的 CSS 属性。基础通用样式已验证可生成可编辑 PSD 文字与 `Txt2`；Photoshop 实机外观复核仍待补。

## 独立生成复杂文字和转换 ICC

Node 和支持 WebAssembly、Intl.Segmenter 的现代浏览器可直接调用以下接口。排版需要字体二进制，校色需要 ICC 二进制。生成端无需启动 Photoshop。

### 可编辑文字

在 UDD 文字节点上显式指定 `text.layout`。完整的多字体资产绑定示例见 [independent-layout.mjs](../../../scripts/independent-layout.mjs)。

```ts
node.text.layout = { type: 'paragraph', width: 526, height: 298 };
const result = await exportPsd(document, { assets, generateTextLayout: true });
if (!result.ok) throw new Error(JSON.stringify(result.errors));
```

- 使用 72 ppi、RGB8 画布。框原点为段落左上角或点文字基线锚点。支持 `point`、`paragraph`、`vertical`、`arc` 和 `curve`。弧形使用 `bend` 百分比，曲线使用相对框原点的三次贝塞尔控制点，见[路径样稿](../../../scripts/fixtures/path.layout.json)。竖排、弧形、曲线限单行。
- HarfBuzz 与 bidi-js 处理塑形与双向顺序。字体轮廓生成图层预览，TySh 和 Txt2 记录可编辑文字。区域文字按字形宽度折行，包含常用中文标点的比例宽度及避头处理。提供 `fontVariationSettings` 时按字体轴范围校验。
- 缺字、字号区间切开字素、溢出段落高度、超出路径长度、仿射或旋转变换等不支持情形返回 `PSD_TEXT_COMPOSITION`。不要同时指定原生保留或外部合成图。字体须在 Photoshop 端匹配。独立预览将水平基线吸附到像素网格，Txt2 保留小数坐标。弧形按内侧弦长计算半径。相同样式和方向的相邻左到右字形在分脚本塑形后合并写入。段落和中文横竖排均用 `crisp`。预览按字号选择字形原点的水平子像素网格，常规字形采用 4 × 4 采样和 4 位覆盖率，大字和弧形保留连续覆盖率。曲线预览平滑旋转原点，独立于可编辑路径的精细弧长表。竖排保留独立段尾标记和整数旋转字段。不同字体的轮廓、弧形扭曲和边缘栅格化仍可能产生差异。见[八层多语言样稿](../../../scripts/fixtures/harbour.layout.json)。

### ICC 转换

```ts
import { convertPsdIcc } from '@canvas-gui/formats-psd';

const { bytes, textLayers } = await convertPsdIcc(input, {
  destination: targetIccBytes, intent: 'relative', blackPoint: true,
  flatten: false, dither: false
});
```

- 读取内嵌源配置，按目标 ICC 决定 RGB 或 CMYK 并嵌入目标配置。缺失、损坏、模式不符或无法建立变换时抛错。意图可选 `relative`、`perceptual`、`absolute`、`saturation`。默认相对色度、开启黑点补偿、关闭抖动。8 位可选有序抖动，16 位保持整数通道精度。
- 输入限 RGB/CMYK 8 或 16 位，每画布及单层上限 3200 万像素，合成图需不透明、无专色并使用原始或 RLE 压缩。分层保留像素透明度、文字及样式。调整层、智能对象、含颜色的矢量层和图层效果需另选 `flatten: true` 校样，输出单层。分层输出的合成预览取自源合成图，Photoshop 按目标色域重新混合后可能出现局部色差。
- 对普通 RGB8 图文转 CMYK8 的样稿，实测启用 `refineInks: true` 调整小色板量化，同时用 `compensateTextEdges: true` 校正不透明底色上的文字边缘。两项默认关闭。前者不能与抖动同时开启，后者要求无组、正常混合、全不透明度、无蒙版及剪贴。边缘补偿仅修改当前背景对应的文字缓存，改字、移动或换底后需重新检查。
- 需要保持半透明图层在当前背景上的外观时，可用 `compensateBlends: true`，默认关闭。支持 RGB8 分层输入、正常、正片叠底、滤色及图层不透明度。每个参与混合的可见像素需有不透明底，不支持组、蒙版、剪贴或压平。按原图叠加结果反算目标前景，再通过 ICC 逆变换比较候选颜色。此模式覆盖文字边缘补偿，保留原透明度和混合模式，但会改变图层自身的色值。后续换底、移动、改字均需重新核对。CMYK 色域外颜色仍会有偏差。
- Vite 等打包器应发布 HarfBuzz 和 LittleCMS 的 WASM 资源。可用 `wasmUrl` 指定 lcms.wasm 的访问地址。例见[浏览器端逐字节验证](../../../scripts/check-independent-browser.mjs)。

### 独立生成实机复验

构建后运行 `node scripts/verify-psd-independent.mjs` 可用仓库内测试字体和合成 ICC 离线验证。实机复验使用文末原生脚本输出的固定色彩对照目录。需保留相同的源 PSD、配置文件及渲染图，变更控制文件后需单独建立基线。

```powershell
./scripts/verify-independent-live.ps1 -OutDir artifacts/independent-run -Profiles artifacts/precision-run -Controls artifacts/psd-p0-live/fixtures
```

## 默认从字体生成 Txt2

以下行为适用于没有显式设置 `text.layout` 的文字节点。

导出含可编辑文字的 PSD 或 PSB 时，会自动尝试生成文档级 Txt2。需要提供字体文件所在的资产存储，无需源 PSD。命令行示例在仓库根目录构建后运行。

```bash
pnpm cg convert --input ./design.cgpkg --to psd --output ./layout-test.psd --report ./layout-test.json
```

```ts
const result = await exportPsd(document, { assets });
if (result.ok && result.data) console.log(result.data.degraded);
```

CLI 从 `.cgpkg` 转 PSD 默认渲染 SVG、复杂 CSS 和文字预览，并执行 Canvas 脚本。只对可信文件使用默认命令。用 `--no-execute-canvas-scripts` 跳过 Canvas，或用 `--no-rasterize` 关闭自动渲染。

CLI 保留显式开启开关 `--generate-txt2`，用 `--no-generate-txt2` 关闭。`exportPsd`、`convertDesign`、`exportDesign` 和 MCP 的 `cg_convert` 使用 `generateTextLayout: false` 关闭。关闭后仍导出可编辑文字。使用 `--rasterize-text` 会把文字转为图片并跳过自动排版，不能同时显式指定 `--generate-txt2`。

- 支持横排点文字、同层多字体、多字号、多颜色样式区间、常用简繁汉字、拉丁字符及 BMP 常用符号（如 `→ € ¥ © ® ™ ± × ÷ ●`）、显式换行（含空行与尾部换行）、左中右及 `justify-*` 对齐、旋转、字距、下划线（Txt2 键 `16: 2`）与删除线（键 `15: 2`）。字体须有可识别的 PostScript 名、Unicode cmap 4 或 12 和水平度量表。
- 行高支持数值像素或字符串（`'24px'`、`'1.4'`、`'1.5em'`、`'120%'`、`'normal'`），统一换算为像素 leading，TySh 与 Txt2 保持一致。复杂塑形脚本区（阿拉伯、希伯来、天城文、泰文、缅甸文、组合附加符号等）和仿射矩阵仍不支持生成，触发整份回退。
- 字体资产按 `id` → `postScriptName` → `family`（含大小写容错）查找，多候选按 `fontWeight` 距离与 `fontStyle` 消歧；把 PostScript 名直接写在 `fontFamily` 中也能正确映射到对应字重。
- 文档资产缺少字体二进制时，可传 `resolveFontBytes`（`exportPsd` / `exportDesign` / `convertDesign` 的同名选项）提供外部字体文件字节（如本机已安装字体）；CLI `cg convert` 与 MCP `cg_convert` 导出 PSD 时默认启用内置系统字体解析器（只读扫描系统字体目录，按 `OS/2.usWeightClass` 匹配字重、内置位标记斜体，不安装或修改任何字体），CLI 可用 `--no-system-fonts` 关闭。
- 做配套字体交付包时，可传 `preferResolvedFontBytes: true`（`PsdExportOptions` / `ExportDesignOptions` / `ConvertOptions`）：当外部解析器能提供 PostScript 名完全一致的字体文件字节时，Txt2 优先用该二进制生成，保证字形编号与将要交付的完整字体一致；并用 `onFontUsed` 回调获取 Txt2 实际使用的每个唯一字体二进制。Node 侧完整打包实现见 `packages/agent/src/cli/font-package.ts`，规则文档见根目录《psd字体与导出规则.md》。
- 写入 Txt2 版本 13，包含引擎信息、字体版本（如有）、逐行字形和位置。关闭自动字偶距和连字。未实现复杂文字塑形、自动折行及通用的 Photoshop 基线算法。字体仍需另行安装，尤其注意子集字体与本机完整版的字形编号可能不同。
- 支持包含 `wght` 的多轴可变字体。可使用 `fontVariationSettings: { wght: 600, wdth: 85 }` 指定坐标。缺省字重优先使用文字样式的字重，其次为字体资产声明值，均未指定时采用 `fvar` 默认值。不同坐标组合各有独立的字体记录，不再叠加仿粗。非默认字重支持 HVAR 隐式索引及显式 DeltaSetIndexMap 格式 0/1，支持 avar 1.0 映射。Noto Sans SC 与 Noto Serif SC 的假名混排按行判断数字所属文字，假名后的数字使用默认字形，切换到拉丁字母后恢复 `locl`。未知轴、越界、无法计算字宽或需要多轴 CJK 轮廓插值时整份回退。
- 拉丁非 CJK 行框采用 Photoshop 2026 实测关系：外层顶线 `top = (units + sCapHeight)/2`，内层顶线 `innerTop = top`，内层底线 `innerBottom = (units - sCapHeight)/2`，外层底线 `bottom = -head.yMin`（已核对 14 种拉丁字体原生 Txt2）；无 `sCapHeight` 时回退原字体度量。CJK 字体按 `typoAsc` 作顶线，并使用 `gvar` 计算当前字重下 h、p 轮廓上下界作内层行框；CJK 判定改为扫描 `cmap` 是否映射 `U+4E00–9FFF` 汉字（兼容缺少 U+4E00 的子集字体）。
- `text.variable-font` 的 `experimental-weight-axis` 记录列出实际写入的字重。TySh 单独无法保存此轴值，若 Photoshop 放弃 Txt2，仍可能显示默认实例。可用 `inspectPsdTextLayout` 查看样式的 `designCoordinates`，其顺序对应字体轴顺序。
- 缺字（字形不在字体中）、复杂塑形或回读不一致时，导出器放弃整份 Txt2，按原流程导出，并在 `degraded` 中记录 `text.generated-layout`。没有可编辑文字层时不生成 Txt2。单独指定 `preserveNativeTextLayout: true` 时只尝试保留原生排版。显式将保留和生成都设为 `true` 时按冲突回退。
- Photoshop 打开 PSD 时使用文字层自带的像素通道显示。若 UDD 没有 `text.preview`，报告的 `degraded` 会记录 `text.raster-preview`，可能需要触发文字重排才显示。仅渲染文字预览时，CLI 使用 `--no-rasterize --text-previews`，MCP 使用 `textPreviews: true`，SDK 的 `convertDesign` 还需提供 `textPreviewRasterizer`。

[Windows Photoshop 2026 实测](../../../后续解决方案评估.md) 中，峰会海报的 35 层和小票海报的 20 层文字首次打开及编辑另存重开均无警告。缺少本机擎天简字体时，峰会海报使用该字体的 3 层仍会报警。验证新字体或新版本时，请在副本上检查图层警告、文字和位置，编辑后另存、关闭再重开。离线自检可运行 `node scripts/verify-psd-generate-txt2.mjs`。

### 检查导出结果

先查看转换报告的 `degraded`。若有 `text.generated-layout`，请按该条记录的 `message` 排查回退原因。若只出现 `text.variable-font`，可按其 `path` 区分同名字体的不同实例。再从仓库根目录检查生成的文件。

```bash
node scripts/verify-psd-txt2.mjs --inspect ./layout-test.psd
```

确认 `version` 为 `13`，在 `layers` 中按图层名和原文找到目标层，核对 `styles` 内的 `font`、`designCoordinates` 和 `tracking`。例如峰会海报的“扫码报名”使用 `NotoSansSC-Thin`，设计坐标为 `[600]`，字距为 `42`。字体名中的 Thin 是该字体文件的默认实例名，仅凭名称无法判断写入的字重。

## 实验功能：保留原始 PSD 的文字排版

如果源 PSD 已经有 Photoshop 写入的文档级排版数据（`Txt2`），且文字未修改，重建导出时会优先复用原始排版。导入过的 PSD 文档在默认重建（未显式传入文字排版选项）时自动尝试该路径；直接调用 `exportPsd` 时也可显式传入 `preserveNativeTextLayout: true`。请传入导入时返回的 `assets`，导出器会重新读取源文件和图层像素，额外占用内存。

目前只尝试保留 8 位 RGB 文档中的横排、单字体点文字。支持重排图层，但要保留原始图层来源、预览和画布。若原始文字层的像素框为空且没有位图，使用和导入时相同的文字框估算与样式签名核对。此路径只保留排版，不补绘预览。删除已有预览、改字、换字体或移动仍会触发保护。任一文字层不符合条件、缺少原文件或写入后回读不一致时，整份文件按默认方式导出，原因见 `degraded` 中的 `text.native-layout`。省略的段落属性按 ag-psd 的默认值等价比较，不再因 `paragraphStyle` 默认值差异回退。此选项无法为新建文档或改写过的文字生成新排版。交付前请在 Photoshop 中检查字体、编辑和另存重开。

诊断时可把 `ag-psd` 的 `readPsd` 结果传给 `inspectPsdTextLayout`，查看字体表、图层索引、变换、样式区间和逐行字形编号。缺少 `Txt2`、版本不支持或校验失败时会抛出错误。也可在仓库根目录构建后运行 `node scripts/verify-psd-txt2.mjs --inspect sample.psd`。报告包含文字原文。

### P3 排版与通道复验

已有 Photoshop 排版通过原生 TySh 和 Txt2 一起保留。区域文字、竖排、弧形变形、曲线路径、阿拉伯文和泰文验证的是保留、在 Photoshop 内编辑与重开。纯 TypeScript 生成器支持横排点文字。Windows 可使用 [Photoshop 排版入口](../../agent/README.md#从-json-生成可编辑文字) 从 JSON 创建复杂文字。段落收窄测试由 Photoshop 执行重排。

以下命令在项目根目录执行，使用已构建的包、Windows Photoshop、Edge 以及样稿所用字体。各输出目录必须是新目录。可把最后三个控制文件路径替换为自己的 16 位 RGB、32 位 RGB 和 8 位 CMYK 样本。仅验证文字时省略控制文件、控制目录和相应的循环。

```powershell
$root = 'artifacts/my-p3'
./scripts/verify-psd-p3-live.ps1 -Create -OutDir "$root/master"
node scripts/make-psd-p3-type.mjs "$root/type"
node scripts/prepare-psd-p3.mjs "$root/master" "$root/type" "$root/input" native-16bit.psd real-32bit.psd native-cmyk.psd
$files = (Get-ChildItem "$root/input" -File | Where-Object Name -Match '^(Atlas|Path|Specimen)-.*\.ps[bd]$').FullName
./scripts/verify-psd-p3-live.ps1 -Paths $files -OutDir "$root/live"
foreach ($ext in 'psd', 'psb') {
  $controls = (Get-ChildItem "$root/input" -Filter "*.$ext" | Where-Object Name -Match '^(native-|real-)').FullName
  ./scripts/verify-psd-p0-live.ps1 -Paths $controls -OutDir "$root/control-$ext"
}
node scripts/check-psd-p3.mjs "$root/input" "$root/live" "$root/control-psd" "$root/control-psb"
$edited = (Get-ChildItem "$root/live" -Filter '*.edited.psd').FullName
node scripts/verify-psd-txt2.mjs --strict @edited
```

### 高位深像素编辑

在 `exportPsd` 中用 `highDepthEdits` 按 Photoshop 原始图层数字 ID 修改像素。导出器会绕过原文件直通，解码指定图层，执行同步回调，再写回高位深通道并计算合成预览。源文件与 UDD 图片资产保持原样。示例将 7 号图层的蓝色分量减半。

```ts
import { exportPsd, type HighDepthEdits } from '@canvas-gui/formats-psd';

const edits: HighDepthEdits = new Map([[7, ({ data }) => {
  for (let i = 2; i < data.length; i += 4) data[i] *= 0.5;
}]]);
const result = await exportPsd(document, { assets, highDepthEdits: edits });
if (!result.ok) console.error(result.errors);
```

- 回调接收 `width`、`height`、`data`。数据为非预乘 RGBA。16 位为 `Uint16Array`，写入前自行限制到 0–65535。32 位为线性 `Float32Array`，RGB 可以超过 1，Alpha 必须在 0–1 范围，所有值必须有限。
- 要求可绑定到原始 PSD/PSB 的普通 RGB 16/32 位像素层。不可同时覆盖合成图或关闭原始色彩模式保留。支持带单个像素蒙版的图层，现存蒙版随图层保留。缺失 ID、复合蒙版、智能对象、文字层和无效 HDR 样本会触发 `PSD_HIGH_DEPTH_EDIT`，不会直接返回未改动的原稿。
- 透明度、可见性等图层属性可以独立变化。替换 RGBA8 资产不能恢复原图精度。合成器支持的混合模式见上文，图层效果、剪贴和蒙版的最终外观仍需在 Photoshop 中核对。

### 独立通道编辑

需要修改单个分色、蒙版或嵌入对象时，可直接传入 PSD/PSB 字节。下例反转 16 位 CMYK 的青色分色。图层 ID 来自原文件的 `lyid`。

```ts
import { editPsdChannels } from '@canvas-gui/formats-psd';

const { bytes, warnings } = await editPsdChannels(input, {
  psb: true,
  edits: [{
    layerId: 9, channel: 'cyan',
    edit({ data }) {
      if (!(data instanceof Uint16Array)) throw Error('Expected CMYK16');
      for (let i = 0; i < data.length; i++) data[i] = 65535 - data[i];
    }
  }]
});
```

- 回调同步原地修改一维平面，按从左至右、从上到下存储。默认沿用容器类型。支持 RGB 的 `red/green/blue`、CMYK 的 `cyan/magenta/yellow/black`，及已有的 `alpha`、`mask`。蒙版宽高独立于图层。8/16 位分别为 Uint8Array、Uint16Array，数值增大代表墨量或覆盖率增加。RGB32 为 Float32Array，颜色可超过 1，蒙版与透明度须在 0–1 内。
- 本路径保留原 ICC 配置与未改动通道的压缩载荷。切换容器时会转换 RLE 行长度表。分色编辑不经过 RGB。CMYK8/16 合成会单独写入透明度，按白纸底色保存反相分色。画布和单层均限制 1600 万像素，解码时还受内存限制。32 位 RGB 写入 ZIP 预测编码。重复 ID、无效样本和未绑定通道会报错。
- `{ channel: 'spot', spot: 'Vermilion', edit }` 通过唯一名称编辑已有的 RGB/CMYK 8/16 位专色版。用 `await listPsdChannels(bytes)` 枚举。0 表示无墨，满量程表示满墨。仅编辑专色且容器不变时，直接替换合成数据的额外平面，原始图层和印刷色样本不变。支持原始或 PackBits 压缩，保存的选区不作为专色，额外通道总计至多 3200 万个样本。通道描述与平面数不匹配时拒绝写入。ICC 转换接口的限制仍然独立生效。
- 复合蒙版的 `mask` 操作编辑用户像素蒙版，保留独立的矢量路径。如果存在 -3 用户蒙版，会同时刷新 -2 合成缓存。按每像素 16 × 16 采样计算三次曲线、奇偶或非零绕组、合并、相减、相交和排除，再应用密度和羽化。复杂度超限时拒绝生成。
- 合成预览考虑栅格蒙版、剪贴栈、组透明度和常见混合模式，包括强光、差值、排除。小范围羽化使用两遍高斯滤波，半径取羽化量的 2.5 倍向上取整。半径超过 512 或单遍采样超过 1.28 亿次时，改用四轮滑动窗口近似高斯滤波。RGB8/16 支持以临时像素计算实色叠加预览。羽化参数和原始蒙版始终保留。图层效果、调整层、矢量及羽化蒙版等会提示预览近似，交付前请检查 `warnings` 和 Photoshop 实机外观。
- 嵌入对象使用 `{ layerId: 8, embedded: [{ layerId: 23, channel: 'red', edit }] }`。支持同位深 RGB PSD/PSB，最多三层嵌套。所有共享实例同时更新。支持完整边界内的缩放、镜像、仿射旋转和凸四边形透视。使用逆投影和原生位深的预乘透明度双线性采样。边界按像素中心取样，强制在 Photoshop 重新插值后可能有差异。裁切边界、退化或非凸投影、网格变形及外链写入会失败。只保留外链记录，不读取外部路径。可传 `availableLinks: new Set([...])`，按链接 GUID 识别缺失资源，未传时提示未核验。

- 嵌入 RGB 对象可按 Photoshop 应用顺序叠加高斯模糊、反相、方框模糊，保留关闭的滤镜。支持逐项不透明度以及正常、正片叠底、滤色、变暗、变亮、叠加、强光、差值、排除。每个实例最多重算 32 个启用的滤镜，像素数与启用滤镜数的乘积最多 6400 万。未支持的滤镜和混合模式会阻止重算。程序模糊核与 Photoshop 有取整和边缘差异。
- 用 `{ layerId: 8, channel: 'filterMask', edit }` 编辑已有智能滤镜蒙版，或通过 `listPsdChannels` 查找。回调只收到蒙版本身范围内的灰度平面，零值隐藏效果。支持反转、局部和羽化覆盖，保留原始坐标与边界外默认值。普通图层蒙版仍用 `mask`。写入时保留滤镜参数、FEid 原图及完整滤镜结果，在合成预览中按预乘透明度应用一次滤镜蒙版。FEid 原图须与实例边界和位深一致。

用下方交付脚本生成 `plates` 目录后，可重建 Photoshop 对照稿并验证另存副本。每次使用新输出目录。

```powershell
node scripts/verify-psd-advanced.mjs
./scripts/verify-psd-advanced-live.ps1 -Plates artifacts/delivery/plates -OutDir artifacts/advanced
```

### 字体交付与大文件复验

`await preflightPsdFonts(input, fontBinaries)` 从有效 Txt2 排版中提取实际使用的字体、版本、设计轴和图层。第二个参数为待交付的字体文件字节数组。按 PostScript 名和可变字体命名实例比对，报告 `matched`、`missing`、`ambiguous`、`version-mismatch`、`unknown-version` 或 `axis-mismatch`。返回的 `inventory` 列出所有同名候选的 SHA-256、版本和命名实例坐标。即使静态版与可变版使用同一 PostScript 名，也会检查是否有字体轴冲突。版本相同也可能有不同字形集，交付仍需匹配字体二进制。不会扫描系统或安装字体。

构建后可运行以下命令。前两条离线执行。第三条在 Windows Photoshop 环境中使用内嵌 Japan Color 2001 Coated 配置的 PSD。实机检查包含独立预期图、逐通道对照、打开和另存重开，覆盖超出普通 PSD 宽度限制的 32768 × 256 PSB。该控制文件约 66 MB，数 GB 文件另用下方流式测试。峰值内存取自独立 Node 进程，包含样本生成及回读。

```powershell
node scripts/verify-psd-channels.mjs
node scripts/verify-psd-portability.mjs
./scripts/verify-psd-delivery-live.ps1 -OutDir artifacts/delivery -Japan artifacts/precision-run/Japan.psd
```

打开输出目录中的 `comparison.html` 查看不同阶段及放大差异。`metrics.json` 保存通道结果和版本信息。字体缺失用例预期出现一次警告。版本变化用例只修改 PSD 内声明，未安装不同字体。Sketch 归档改字和[原生客户端验收](../sketch/README.md#第三方保存后验收)分开记录。

### 流式编辑超大 PSB

`streamFlatPsb(source, channel, edit)` 接受 `{ size, read(offset, length) }`，异步读取函数需每次返回指定长度的新 Uint8Array。调用方用 `for await` 按序写入新文件，失败时丢弃未完成的副本。只接收无图层、无额外通道、未压缩的 RGB8 或 RGB16 PSB。允许 Photoshop 另存的空图层记录和已识别的文档元数据区块，遇到非空图层、全局图层蒙版或未知区块时拒绝写入。同步回调接收主机字节序的样本和通道内起始像素索引。每次最多处理 1 MiB，未选择通道和原始资源不变。内嵌缩略图不会重建。不能用来修改常规分层大文件。

以下第二条会产生两份 2.21 GB 样本。第三条还会产生一份 Photoshop 另存副本，需预留充足的输出空间和 Photoshop 暂存盘空间。第四条仅检查磁盘样本和已有 PNG，不打开 Photoshop。缺少重开渲染时返回 `reopen: null`。

```powershell
node scripts/verify-psd-stream.mjs
node scripts/verify-psd-stream.mjs artifacts/stream
./scripts/verify-psb-size.ps1 -Dir artifacts/stream -Stream
node scripts/check-psb-stream.mjs artifacts/stream
```

另存阶段完成后会立即记录结果。重开失败时可在新的 Photoshop 会话中执行 `./scripts/verify-psb-size.ps1 -Dir artifacts/stream -Stream -Stage Reopen`，复用已有副本。指定 `-ResultDir` 可单独保存重开记录和缩图。把原稿、编辑稿和重开的三张 PNG 放在同一目录，作为 `check-psb-stream.mjs` 的第二个路径参数即可分离大文件和报告。

### 浏览器交付复验

构建 Web 生产版，准备独立校色和交付样本。在测试机提供 NotoSansSC-VF.ttf 与 Noto Sans SC (TrueType).otf。两版字体在当前 Photoshop 中可能发生同名替换，独立记录静态版警告。此对照不更改字体安装。

```powershell
pnpm web:build
node scripts/check-psd-web.mjs artifacts/downloads artifacts/independent-run/blend artifacts/delivery/plates
./scripts/verify-psd-web-live.ps1 -Dir artifacts/downloads
```

### 从零排版、ICC 和像素复验

在仓库根目录执行 `pnpm build` 后，可运行下列命令。第一条离线执行。实机脚本要求 Windows、Photoshop、样稿字体和 sRGB、Adobe RGB (1998)、Japan Color 2001 Coated 配置文件。输出目录须为新目录。固定色差阈值针对本项目两份控制样本，其他图片需按实际色域另行评估。

```powershell
node scripts/verify-psd-precision.mjs
$fixtures = 'artifacts/psd-p0-live/fixtures'
./scripts/verify-psd-precision-live.ps1 -OutDir artifacts/precision-run -Cmyk "$fixtures/native-cmyk.psd" -Rgb16 "$fixtures/native-16bit.psd"
node scripts/psd-precision-viewer.mjs artifacts/precision-run
```

`metrics.json` 记录相同阶段的原稿和输出对比。打开 `comparison.html` 可离线查看图像、移动分隔线、放大差异。页面内嵌渲染内容，分享时请留意样稿中是否有敏感信息。ICC 对照先合并各自的最终外观，再统一转换到 sRGB。RGB 平均绝对误差和通道最大差均按 0–255 统计，不能代替印刷 ΔE 检测。
