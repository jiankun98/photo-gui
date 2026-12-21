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
