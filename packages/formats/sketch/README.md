# @canvas-gui/formats-sketch

在 `.sketch` 文件与 UDD 之间转换页面、图层、文字、图片和部分样式。

```ts
import { importSketch, exportSketch } from '@canvas-gui/formats-sketch';

const imported = await importSketch(bytes, { fileName: 'poster.sketch' });
if (!imported.ok || !imported.data) throw new Error(JSON.stringify(imported.errors));
const exported = await exportSketch(imported.data.document, {
  fileName: 'copy.sketch',
  assets: imported.data.assets
});
if (!exported.ok || !exported.data) throw new Error(JSON.stringify(exported.errors));
console.log(exported.data.bytes, exported.data.degraded);
```

`detectSketch` 可检测文件。复杂效果和组件语义可能降级，字体显示取决于目标环境。交付前建议在 Sketch 中打开检查。

### PSD 经 Sketch 回转

导出时，矩形图片使用图案填充。返回 PSD 时，单一非平铺图片填充、无圆角和边框的矩形可转为像素层。多填充、平铺、圆角和边框仍需查看降级报告。

已有的有效文字 PNG 预览随 Sketch 图片资源保存。文字层、预览偏移和图片内容匹配时，回读可复用预览。文字改动后会放弃旧预览，避免显示旧字。普通混合模式下的 RGB 颜色叠加与纯色描边按受限字段保存在图层 `userInfo` 中，供转换器回写 PSD。Sketch 端不会直接渲染这部分元数据。第三方编辑器若改写图层或删除元数据，缓存可能失效。

完整 PSD 转 Sketch 时，转换器可在 `user/psd-text.bin` 中写入 1×1 的排版缓存，包含原生文字、样式和文字路径。它不含原始画布像素或完整 PSD。项目转换器在回转时校验页面、缓存摘要及各文字预览，导入后的节点或图片资产变更也会使缓存失效。此功能用于恢复未改动的 Photoshop 排版，无法保证第三方编辑器保留这些字段或按 Photoshop 方式显示文字。

使用 `node scripts/verify-real-samples.mjs --out artifacts/public-run` 生成公开样本。在 Windows Photoshop 上用 `scripts/verify-psd-p0-live.ps1` 打开该目录中的六份 PSD，将报告目录作为 `scripts/check-psd-regression.mjs` 的第二个参数，可在[复杂样本验证](../psd/README.md#复杂分层样本)中同时核对三组原件和回转件的像素。

### 第三方保存后验收

新版缓存键允许 JSON 重新缩进、对象属性顺序变化，保留数组顺序和属性值检查。旧版按原始字节计算的键仍可读取。页面变动、布局数据损坏或部分元数据缺失会丢弃旧排版。若预览也失效，导出时可显式指定 `generateTextLayout: true` 和匹配的 `resolveFontBytes`，尝试为无旋转、无矩阵、非两端对齐的单行文字生成点文字和预览。原始水平点文字的局部基线偏移随预览元数据独立保存。改字后若仍能校验该偏移，按原锚点重排。元数据丢失时只能估算位置。检查 `degraded` 中的 `text.sketch-layout`、`text.sketch-preview` 和 `text.raster-preview`，尤其要复核基线。此降级不能恢复原路径、变形或段落框。

1. 使用 [PSD 交付复验](../psd/README.md#字体交付与大文件复验)生成的 `portability/Original.sketch`。在真实 Sketch 客户端打开并另存为 `Saved.sketch`。复制后将 Headline 的文字从 PSD 改成 DSP，保存为 `Edited.sketch` 并重开核对，记录 macOS 和 Sketch 版本。
2. 在仓库构建完成后运行 `node scripts/check-sketch-return.mjs Saved.sketch Edited.sketch artifacts/sketch-return C:/Windows/Fonts/arial.ttf`。最后一个参数可换成实际 Arial 字体文件，省略时只验证文字内容和默认回退。
3. 检查 `return.json` 和生成的两个 PSD。在 Photoshop 打开、再次编辑并另存重开，记录警告和外观。归档中的应用版本字段可被第三方重写，不能证明实际使用过该客户端。

`Simulated-*.sketch` 来自测试程序，仅用于复测归档层。未经过真实 Sketch.app 的结果须单列。
