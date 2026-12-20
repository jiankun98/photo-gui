# 07 PoC 实测结果

> 运行环境：Windows，Node v22.22.2 / v24.12.0，pnpm 11.21.0，Playwright 驱动 Microsoft Edge 159.0.4402.72（headless, `--disable-lcd-text` 等固定参数），日期 2026-12-20。  
> 说明：所有结果来自本仓库可重复执行的测试/脚本；没有实机软件（Photoshop/Sketch/Figma）参与的环节均明确标注“未实机验证”。

## 1. 本轮实际验证命令与总览

- `npx tsc -b --pretty false`：通过。
- `npx vitest run`：**18 个测试文件、190 项测试全部通过**。
- 新增 e2e：`tests/formats-render.e2e.test.ts` 通过 PSD/Sketch → UDD → Scene → 编译器 → 无头 Chromium 渲染，并验证 Sketch 连续两次渲染 SHA-256 一致。
- 新增可重跑脚本：
  - `node scripts/verify-real-samples.mjs`：下载官方样本、校验 SHA-256、执行链式 CLI 转换并输出 `summary.json`。
  - `node scripts/make-sample.mjs`：生成 `examples/sample-poster.psd` 示例。
  - `node scripts/preview-format.mjs`：把任意支持格式渲染为 PNG 预览。

## 2. PSD / PSB PoC

### 2.1 合成夹具（自动化）

`tests/psd.test.ts` 使用 `ag-psd.writePsd` 生成 160×120 含组、矢量填充/描边、投影效果、文字、像素图层、隐藏图层的 PSD：

- `detect` 返回 true；`importPsd` 成功，UDD 校验通过；
- 节点映射：`frame` + `group`（含 `shape`/`text`）+ 像素 `image`；隐藏层 `visible=false`，半透明/正片叠底层保留；
- 文本：保留内容、字体名 `Arial-BoldMT`→字重 700、字号 28、颜色 `#141e28`、居中、下划线；
- 降级记录：`vector.shape-without-path`（合成夹具无 vectorMask 时矩形回退）、`text.bounds`（合成文字层无栅格预览时按字号估算）；
- 原始 PSD 与 PNG 图片资产进入 `AssetStore`；
- 投影 Scene 校验通过；GitHub Actions/本机 e2e 在 Chromium 中渲染 200×120 PSD PoC 成功。

### 2.2 导出（UDD → PSD/PSB）

**已实现并验证（自回读 + 浏览器渲染）**：

- `exportPsd` 输出 8-bit RGB PSD/PSB（`ag-psd` `writePsdUint8Array`），图层树保持；
- 文本写为可编辑 PSD 文字图层（变换、样式、段落对齐、styleRuns）；不写渲染位图时记录 `text.raster-preview: omit`；
- 形状：矩形/椭圆/自定义路径生成矢量填充/描边/矢量化路径（PSD vectorMask）+ 近似像素预览；椭圆使用贝塞尔矢量路径；
- 图片按 UDD frame 尺寸重采样并记录 `image.resample`，保留显示尺寸与位置；
- 画板/组的纯色与渐变填充生成背景图层；
- 组件实例可从 component master 展开（`expand-component`）；
- 混合模式、蒙版等高级特性进入结构化降级报告。

**未验证**：Photoshop 实机打开；PSB 大文件内存基准；真实 Photoshop 复杂智能对象/调整图层/像素蒙版往返。

### 2.3 真实 PSD 样本（从 ag-psd 官方测试目录获取）

来源：<https://github.com/Agamnentzar/ag-psd/tree/master/test>（通过 GitHub API 下载到临时目录，不提交到仓库；`test.psd`/`text-test.psd`/`multiple-strokes-test.psd` 为 ag-psd 测试资源）。

| 文件 | 大小 | SHA-256 | 导入结果 | 耗时（Node） | 投影 |
|---|---:|---|---|---:|---|
| `test.psd` | 58,672 B | `85716cc2a63ab024471f583c3c22f3662e47d224615b239845290007a8accd48` | ok：1 frame + 1 image | 22.1 ms | ok（4.1 ms） |
| `text-test.psd` | 64,216 B | `a5886fffd61870bb5503b9cd35b94de4505f6544317e7eb0a2ac47e14955f6fa` | ok：1 frame + 2 text | 8.5 ms | ok（16.9 ms，需注入测试字体） |
| `multiple-strokes-test.psd` | 162,988 B | `b329cc9b04e5b9b308bda7557961e4c21186d385606f04af105b46ad073e44a8` | ok：1 frame + 2 image | 31.4 ms | ok（0.4 ms） |

完整 SHA-256：

- `test.psd`：`85716cc2a63ab024471f583c3c22f3662e47d224615b239845290007a8accd48`
- `text-test.psd`：`a5886fffd61870bb5503b9cd35b94de4505f6544317e7eb0a2ac47e14955f6fa`
- `multiple-strokes-test.psd`：`b329cc9b04e5b9b308bda7557961e4c21186d385606f04af105b46ad073e44a8`

**可复现性**：`scripts/verify-real-samples.mjs` 会下载上述样本、校验 SHA-256、执行 PSD → Sketch → PSD 链式 CLI 转换与 Figma bridge 导出，并把每个产物回读验证，结果写入 `summary.json`。

**实测结果**（经 `CG_HTTPS_PROXY` 走本地代理，2026-12-20）：

| 样本 | SHA-256 | 转换结果 |
|---|---|---|
| `test.psd` | 一致 | 4/4 成功（sketch / psd / figma / 链式回转） |
| `text-test.psd` | 一致 | 4/4 成功 |
| `multiple-strokes-test.psd` | 一致 | 4/4 成功 |
| `with-assistants.sketch` | 一致 | 1/2 成功，1 项**预期内拒绝** |

`with-assistants.sketch` 页面为空、无画布尺寸，导出 PSD 被 `PSD_EXPORT_EMPTY_CANVAS` 合理拒绝——这是正确行为，脚本已将其标记为 `expectedRejection` 而非缺陷。

> 环境说明：直接访问 `raw.githubusercontent.com` 会被网络策略拦截，脚本改用 curl 并支持 `CG_HTTPS_PROXY` / `HTTPS_PROXY`；无可用代理时记录 `network-error` 并跳过样本，可用 `--offline` 配合已缓存样本重跑。

### 2.4 示例文件六路径转换（`examples/sample-poster.psd`）

`scripts/make-sample.mjs` 生成 480×320 示例 PSD，含图层组、矢量矩形（填充+描边+投影）、矢量椭圆、渐变填充、两个文字图层、正片叠底半透明图层、隐藏图层与条纹图片。

`cg convert` 六条路径全部跑通，且产物经本仓库适配器回读验证：

| 路径 | 产物 | 回读结果 |
|---|---|---|
| PSD → Sketch | `sample-poster.sketch` | 结构/文本/矢量/渐变/隐藏层保留 |
| PSD → Figma bridge | `sample-poster.figma.json` | 同上；文字颜色写入 SOLID fill |
| Sketch → PSD(PSB) | `sample-poster.roundtrip.psb` | 渲染 SHA-256 与源 PSD **完全一致** |
| Figma → PSD | `sample-poster.from-figma.psd` | 结构与文本保留 |
| Figma → Sketch | `sample-poster.from-figma.sketch` | 结构与文本保留 |

渲染预览见 `examples/preview/*.png`（`scripts/preview-format.mjs` 生成，属派生预览产物，不等同于原生格式转换）。

结论：

- 纯 JS 即可解码 PSD 像素：调用 `initializeCanvas(canvasFactory, createImageData)` 注入纯数组 `ImageData` 工厂并传 `useImageData: true`，**不需要 node-canvas**。
- 真实样本较简单，未触发效果/蒙版降级；复杂特性由合成夹具与导入器测试覆盖记录。
- **未验证**：PSB 大文件内存基准、真实 Photoshop 复杂智能对象/调整图层/像素蒙版、Photoshop 实机打开（均标“未实机验证”）。

## 3. Sketch PoC

### 3.1 合成夹具（结构化 + 浏览器渲染）

`tests/sketch.test.ts` 生成 320×200 `.sketch`（ZIP），包含 artboard（背景色/裁剪）、group、rectangle（圆角/填充/描边/阴影/模糊）、text（两段协作字体/颜色 runs + 居中/行高/字距）、bitmap（PNG）、mask、symbolInstance、未知类、shapePath 矢量、带渐变填充的 oval：

- 安全 ZIP 解析与 `detectSketch`/`importSketch` 成功；UDD 校验通过；
- 所有节点映射与降级记录符合预期（mask/instance/未知类 unsupported；rgba、渐变、圆角、阴影、模糊保留）；
- 图片从 `images/photo.png` 提取为 2×2 PNG 资产，SHA-256 校验与原始文件存储通过；
- 投影 Scene 成功，生成 SVG 源与字体/图片资产；`tests/formats-render.e2e.test.ts` 在无头 Chromium 渲染 200×120 成功且两次渲染 SHA-256 相同。

### 3.2 官方仓库样本

来源：<https://github.com/sketch-hq/sketch-document/tree/main/packages/file/src/__tests__>。

| 文件 | 大小 | SHA-256 | 结果 |
|---|---:|---|---|
| `with-assistants.sketch` | 2,357 B | `dd75a330c590d6374a7db18c4893a78335e4dcdcea8d84194a73fe78b92b0d0b` | 解析成功（6.9 ms），页面 “Page 1” 为空，投影 ok（0 可见节点） |
| `with-workspace-data.sketch` | 3,137 B | `b2739e853c8b24e013d5ccf285ae7373e38a41c49cc529130e7b48bcf9b11303` | 解析成功（1.1 ms），页面为空，投影 ok |

- 说明：官方小样本是真实 Sketch 文档结构但页面为空，不能替代含图层的大样本。
- **导出已实现并验证**：`exportSketch` 输出确定性 ZIP；支持 image fill（pattern fill）导出与重新导入、填充/描边/阴影/内阴影/blur/混合模式映射；mask 与图层 mask 不再静默丢失，进入降级报告。
- **未验证**：无 Sketch.app 实机环境，**未实机验证**；富文本/符号在 Scene 投影中降级/跳过；大文件（如官方 9 MB 样本）未做内存基准。

## 4. Figma PoC

- **桥接首版已实现**（`@canvas-gui/formats-figma`）：Figma Plugin/REST 节点 JSON ↔ UDD，覆盖 Frame/Group/Component/Instance、Text、Vector、Rectangle/Ellipse、Solid/Gradient/Image Paint、Stroke、Effects、Blend Mode、Mask 元数据。
- 内置插件 `packages/formats/figma/plugin/`（`manifest.json` / `code.js` / `ui.html`）可在 Figma Desktop 导入，用于导出当前页 / 导入 bridge JSON。
- **未执行实测**：当前环境没有 Figma 访问令牌、云端文件或本地 `.fig` 样本，**插件未在 Figma 客户端内实际运行**；原生 `.fig` 读写按 D 级规划，不承诺。
- 已完成的官方文档与架构分析见 `02-format-analysis.md`：REST API 读取需要令牌且不是本地项目文件；Plugin API 在 Figma 官方客户端内运行，属于桥接路径（C）。
- 结论标记：桥接适配器**已实现并经本仓库测试验证**（`tests/figma.test.ts`）；Figma 客户端内运行与 REST 令牌取证**未实测**。

### 4.1 本轮修复：文字颜色经 Figma 桥接丢失

示例验证中发现真实缺陷：UDD 把文字颜色放在 `run.style.color`，而 Figma 表达为节点 SOLID fill；早期导出器两者都未写出，导致经 Figma 桥接后文字退化为默认黑色。

- 修复：导出器在节点无 SOLID fill 时用首个 run 的颜色补写 SOLID paint（多段文字同时写段级 `fills`），并在 style 中保留 `color`；导入器为 `styledTextSegments` 补读段级/节点级 fill 颜色。
- 回归测试：`tests/figma.test.ts` 的 `preserves text color through Figma bridge export and re-import`。

## 5. Axure

按需求 **去掉适配**：无 `formats/axure` 包、无 PoC、无测试、无路线图条目。

## 6. 编辑器引擎基准 PoC

- **未执行** Konva/Fabric/Pixi 的 1000/5000 节点拖拽 FPS 与内存测试（M2 开始前补做）；不能给出 FPS 实测数值。
- 已执行 UDD 层基准（Node，临时脚本，调用 `@canvas-gui/document` 构建/校验/投影）：

| 节点数 | UDD 校验 | UDD→Scene 投影 | 堆增量（粗测） |
|---:|---:|---:|---:|
| 1000 | 1.5 ms | 9 ms | +1.2 MB |
| 5000 | 2.9 ms | 20 ms | +2.9 MB |

该数据仅说明 UDD 模型层开销较小，不代表 Canvas 交互/渲染帧率。

## 7. 测试输出摘要

```text
Test Files  18 passed (18)
Tests       190 passed (190)
```

测试覆盖：

- `tests/document.test.ts` (10)：UDD 校验/迁移、AssetStore 限制、Scene 投影（分组/文字/矢量/图片/降级/缺字体错误）、1000 节点确定性、ZIP/PNG helper。
- `tests/sketch.test.ts` (3)：检测/导入/降级/投影/非法输入。
- `tests/psd.test.ts` (3)：检测/导入/真实结构映射/投影/非法输入。
- `tests/figma.test.ts` (5)：bridge JSON 导入/导出、PSD → Figma → Sketch、Figma → PSD/Sketch、非法输入与 image-fill 降级、文字颜色往返回归。
- `tests/convert.test.ts` (10)：PSD/PSB 导出回读、渐变、椭圆矢量、容器背景、混合模式、组件实例展开、图片尺寸保持、Sketch image fill 回读、CLI `cg convert`、链式确定性。
- `tests/formats-render.e2e.test.ts` (3)：Sketch/PSD 导入→投影→浏览器渲染；Sketch 确定性渲染；Sketch ↔ PSD 转换产物 Chromium 渲染。

## 8. Web 编辑器接入（浏览器实测）

`packages/web` 已接入格式导入：`lib/design-import.ts` 把 PSD/PSB、Sketch、Figma bridge JSON
导入为 UDD，投影成 Scene，再组装成既有编辑器消费的 `PackageContents`。

用无头 Chromium 驱动真实页面实测（`vite` dev server + playwright-core）：

| 格式 | 导入 | 渲染 | 图层树 | 交互编辑 |
|---|---|---|---|---|
| `sample-poster.psd` | ok | ok（11 节点） | ok | 选中 / 拖拽 / 属性编辑 / 撤销 均生效 |
| `sample-poster.sketch` | ok | ok | ok | 同上 |
| `sample-poster.figma.json` | ok | ok | ok | 同上 |

- 拖拽后状态栏显示「已修改 · layer-4 几何」，属性面板可改 x/y/宽高/透明度/背景色/文字色，撤销按钮启用。
- 设计格式导入后默认走「结构拆解」实时渲染：导入路径没有包内 `preview.png`（那是导出时的旧图）。
- 降级面板摊开导入阶段丢失的特性（如 `vector.shape-without-path`、`text.bounds`、`font.bytes-missing`），不静默丢弃。

**浏览器端的字体限制**：浏览器没有可靠的字体文件来源（系统字体不可读、仓库不内置字体），
因此投影新增 `allowSystemFonts` 选项——注册无字节占位字体资产、`style.fontFamily` 交给宿主解析，
并记录 `font.bytes-missing` 降级。**这意味着浏览器内的文字排版与 Photoshop/Sketch 中可能不一致**，
仅用于交互预览；导出与确定性渲染路径不启用该选项。

## 9. 遗留与下一步

- Photoshop / Sketch.app / Figma 客户端实机打开验证（需要相应软件环境）。
- Konva/Fabric/Pixi 的 1000/5000 节点交互 FPS 与内存基准（M2 开工前补做）。
- 超大 PSD/PSB 与大量图层的内存/耗时基准。
- Web 端从编辑器导出回设计格式（当前只能导出 `.cgpkg` / PNG / HTML）。
- 浏览器端文字排版与专业软件的一致性（受 `allowSystemFonts` 限制）。
