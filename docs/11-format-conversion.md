# 格式转换说明（PSD / PSB ↔ Sketch via UDD）

> 状态：转换首版已实现并通过测试；Sketch.app / Photoshop 实机打开与复杂高级特性仍是后续工作。  
> Axure 不在范围内；Figma 仅保留桥接规划（原生 `.fig` 写入不承诺）。

## 1. 支持矩阵

| 输入 → 输出 | 状态 | 入口 | 说明 |
|---|---|---|---|
| PSD → Sketch | 已实现 | `convertDesign` / `cg convert` / MCP `cg_convert` | 经 UDD 重建 Sketch ZIP；结构化图层/文本/图片/矢量/填充/描边/阴影/模糊/混合模式 |
| PSB → Sketch | 已实现 | 同上 | 使用 `ag-psd` 同一解析流程；大文件内存限制待后续验证 |
| Sketch → PSD | 已实现 | 同上 | 写回 PSD 图层；形状生成像素预览 + 矢量填充/描边/蒙版；文字为可编辑 PSD 文本数据 |
| Sketch → PSB | 已实现 | 同上（`--output x.psb`） | `exportPsd` 按 `.psb` 扩展名写 PSB |
| PSD ↔ PSD / Sketch ↔ Sketch | 已实现 | `exportPsd` / `exportSketch` | 经 UDD 重建并输出降级报告 |
| Figma → PSD/Sketch | 桥接首版已实现（需官方 Figma 客户端） | `convertDesign` / `cg convert` / 内置插件 / REST JSON | Figma bridge JSON（插件/REST 节点树）→ UDD → PSD/Sketch；不解析原生 `.fig`；真实 Figma 实机未验证 |
| PSD/Sketch → Figma | 桥接首版已实现（需官方 Figma 客户端） | `convertDesign` / `cg convert` / 内置插件 | UDD → bridge JSON（含 base64 图片）→ 在 Figma 客户端运行 `packages/formats/figma/plugin` 导入当前页；不生成原生 `.fig` |

## 2. 使用方式

### CLI

```bash
# PSD/PSB -> Sketch
node packages/agent/dist/cli/main.js convert \
  --input sample.psd --to sketch --output sample.sketch --report report.json

# Sketch -> PSD（或 --output out.psb 输出 PSB）
node packages/agent/dist/cli/main.js convert \
  --input sample.sketch --to psd --output sample.psd

# 可选：指定 PSD 输出的 UDD 页面/画板（多页面场景）
# --page <pageId> --frame <frameId>
```

### SDK

```ts
import { convertDesign, detectDesignFormat } from '@canvas-gui/agent/sdk';

const result = await convertDesign(bytes, {
  to: 'sketch',          // 'psd' | 'sketch'
  // from: 'psd',        // 省略时自动检测
  fileName: 'input.psd',
  outputFileName: 'output.sketch'
});
if (!result.ok) console.error(result.errors);
else {
  console.log(result.data.bytes, result.data.warnings, result.data.degraded);
}
```

### MCP

工具 `cg_convert`：

```json
{
  "input": "D:/design/sample.psd",
  "output": "D:/design/sample.sketch",
  "to": "sketch",
  "report": "D:/design/report.json"
}
```

### Figma 桥接（需官方 Figma 客户端）

1. 在 Figma Desktop 中通过 Plugins → Development → Import plugin from manifest 导入
   `packages/formats/figma/plugin/manifest.json`。
2. 导出：运行插件点击 “Export current page”，得到 `canvas-gui.figma-bridge` JSON；
   用 `cg convert --input page.figma.json --to sketch|psd` 转换。
3. 导入：`cg convert --input sample.psd --to figma --output sample.figma.json`，
   在插件中粘贴 JSON 并点击 “Import JSON” 创建节点（图片以 base64 解码并创建 Figma image）。
4. 说明：这是 C 级桥接而不是原生 `.fig` 读写；插件代码在官方客户端中的实际运行尚未在本仓库环境验证。

## 3. 映射与降级报告

每次转换返回：

- `warnings`：结构化诊断（code/stage/nodeId/path/message）；
- `unsupported`：源格式中无法转换/未实现的特性清单；
- `degraded`：已执行但近似的策略（如 `nearest-neighbor` 缩放、预览栅格近似、透明预览等）；
- 原始输入在导入时进入内容寻址 `AssetStore`，节点保留 `source.rawRef`。

### PSD import → UDD

已映射：图层树/组、名称/边界/显隐/透明度/混合模式、文字（字体名/字号/颜色/对齐/下划线/删除线/字距/富文本 styleRuns）、像素图层（解码为 RGBA，输出 PNG 资源）、矢量填充/描边/矢量蒙版路径、投影/内阴影、基础效果；不支持项显式记录（调整图层/智能对象/蒙版应用/高级效果等）。

### Sketch import → UDD

已映射：artboard、group、rectangle/oval/shapePath/shapeGroup/polygon/star/triangle（矢量点转路径）、text（attributedString runs、字体/字号/颜色/对齐/行高/字距/装饰）、bitmap 图片提取、solid/gradient/image 填充、边框、阴影/内阴影、blur、混合模式、mask（元数据）、symbolMaster/ symbolInstance（保留/实例）。

### UDD → Sketch export

- 输出 `document.json` / `meta.json` / `pages/*.json` / `images/*` 的标准 ZIP 容器。
- 支持 artboard、组、矩形/椭圆、矢量 shapePath/shapeGroup、文本 runs、位图图片、image fill（pattern fill）、solid/gradient 填充、描边、阴影/内阴影、blur、混合模式；按页面/画板输出。
- 未解析实例保留为 `symbolInstance`；opaque/canvas 跳过并报告；层 mask 元数据丢失报告；超出能力的效果报告。

### UDD → PSD/PSB export

- 输出 8-bit RGB PSD/PSB（`ag-psd` `writePsdUint8Array`），图层树保持。
- 文本：editable PSD text layer（变换、样式、段落对齐、styleRuns）；不写位图预览栅格时记录 `text.raster-preview: omit`。
- 形状：矩形/椭圆/自定义路径生成矢量填充/描边/矢量化路径（PSD vectorMask）+ 近似像素预览；椭圆使用贝塞尔矢量路径；路径预览使用简单扫描线光栅近似。
- 图片：PNG 解码后按 frame 尺寸最近邻重采样（记录 `image.resample`），保留显示尺寸与位置；非 PNG/无法解码图片写透明占位并报告。
- 容器：画板/组填充生成背景图层；组级描边/效果报告降级。
- 组件实例：若文档中存在对应 component master，展开其子节点（`expand-component`，不应用 scale/overrides）；否则跳过并报告。
- 实际 Photoshop 打开与视觉效果验证尚未完成。

## 4. 确定性与失败策略

- 同一输入 + 同一资源存储 → 相同输出字节（Sketch 导出确定性 ZIP；PSD 由 `ag-psd` 写出确定性字节）；转换测试覆盖 PSD → Sketch → PSD 链式确定性。
- 所有失败返回结构化 `Result`（`ok:false` + `errors`），不输出半成品文件；CLI 失败退出码 1 并返回 JSON 错误。
- 转换不执行输入中的任何脚本/HTML/事件；所有输入先经格式解析与 UDD 校验。

## 5. 已知限制与后续

1. **实机验证缺失**：没有 Sketch.app / Photoshop 安装环境；导出文件仅通过本仓库适配器回读与 Chromium 渲染验证。
2. **PSD 文本/矢量预览**：PSD 文本层不写渲染位图；矢量预览栅格是近似；Photoshop 中高级效果/蒙版/智能对象/调整图层无法完全往返。
3. **Sketch 高级特性**：未解析 symbolInstance 不展开；富文本/矢量填充规则/复杂遮罩/共享样式等有降级；图片仅 PNG 可被 PSD 导出解码，其他图片格式写透明占位并报告。
4. **大文件**：超大 PSD/PSB 与大量图层的内存/耗时未做基准；PSD 预览像素上限 16M、路径预览 2M 像素，超限会降级/跳过并报告。
5. **Figma**：桥接首版已实现（Figma Plugin/REST JSON ↔ UDD + 内置插件），但原生 `.fig` 读写不承诺、Figma 客户端内实际执行尚未验证；REST 令牌/实机还有待后续取证。
