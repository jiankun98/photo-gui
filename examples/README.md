# 格式转换示例（sample-poster）

用 `scripts/make-sample.mjs` 生成的 480×320 示例 PSD，以及由它经 UDD 转换出的各格式产物，用于人工在 Photoshop / Sketch / Figma 中试开。

## 文件清单

| 文件 | 说明 |
|---|---|
| `sample-poster.psd` | 源文件（`node scripts/make-sample.mjs` 生成） |
| `sample-poster.sketch` | PSD → Sketch |
| `sample-poster.figma.json` | PSD → Figma bridge JSON（图片 base64 内嵌） |
| `sample-poster.roundtrip.psb` | Sketch → PSD(PSB) 链式回转 |
| `sample-poster.from-figma.psd` | Figma bridge → PSD |
| `sample-poster.from-figma.sketch` | Figma bridge → Sketch |
| `*.report.json` | 每次转换的结构化降级报告 |
| `preview/*.png` | 各产物的浏览器渲染预览（派生产物，非原生转换结果） |

源 PSD 覆盖：图层组、矢量矩形（填充+描边+投影）、矢量椭圆（贝塞尔路径）、渐变填充、两个文字图层、正片叠底半透明图层、隐藏图层、条纹图片。

## 怎么试

**Photoshop**：打开 `sample-poster.psd` 与 `sample-poster.roundtrip.psb` 对比。重点看图层树结构、文字是否仍可编辑、椭圆是否仍是矢量形状、渐变是否保留。

**Sketch**：打开 `sample-poster.sketch` 与 `sample-poster.from-figma.sketch`。

**Figma**：把 `sample-poster.figma.json` 导入 —— 在 Figma Desktop 中导入 `packages/formats/figma/plugin/` 插件，然后用插件的导入功能载入该 JSON。

**只想快速看效果**：直接看 `preview/` 下的 PNG。

## 重新生成

```bash
npx tsc -b                                   # 确保 dist 存在
node scripts/make-sample.mjs                 # 生成示例 PSD
node scripts/preview-format.mjs --input examples/sample-poster.psd --out examples/preview/01-source-psd.png
```

六条路径的转换命令：

```bash
CG="node packages/agent/dist/cli/main.js convert"

$CG --input examples/sample-poster.psd        --to sketch --output examples/sample-poster.sketch
$CG --input examples/sample-poster.psd        --to figma  --output examples/sample-poster.figma.json
$CG --input examples/sample-poster.sketch     --to psd    --output examples/sample-poster.roundtrip.psb
$CG --input examples/sample-poster.figma.json --to psd    --output examples/sample-poster.from-figma.psd
$CG --input examples/sample-poster.figma.json --to sketch --output examples/sample-poster.from-figma.sketch
```

加 `--report <file>` 可另存结构化降级报告。

## 当前已知表现

- **链式视觉无损**：`sample-poster.psd` 与 `sample-poster.roundtrip.psb` 的浏览器渲染 SHA-256 完全一致。
- **降级项**：`vector.shape-without-path`（Card 与 Gradient Bar 无 vectorMask，矩形回退）、`text.bounds`（文字层无栅格预览时按字号估算）、`text.raster-preview: omit`（PSD 文字层不写渲染位图）。
- **未实机验证**：以上产物均只经本仓库适配器回读与 Chromium 渲染验证，未在 Photoshop / Sketch.app / Figma 客户端中实际打开。
- 文字使用注入的默认字体渲染预览，与专业软件中的实际排版可能有差异。
