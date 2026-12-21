# @canvas-gui/formats-figma

将 Figma 桥接 JSON 和 UDD 互相转换。输出通常命名为 `.figma.json`，通过仓库内的 Figma 插件导入。

```ts
import { importFigma, exportFigmaBridge } from '@canvas-gui/formats-figma';

const imported = await importFigma(bytes, { fileName: 'poster.figma.json' });
if (!imported.ok || !imported.data) throw new Error(JSON.stringify(imported.errors));
const exported = await exportFigmaBridge(imported.data.document, { assets: imported.data.assets });
if (!exported.ok || !exported.data) throw new Error(JSON.stringify(exported.errors));
```

在 Figma 的开发插件菜单中导入 `plugin/manifest.json`。打开插件后可导出当前页面 JSON，或选择 JSON 文件导入当前页面。优先使用文件选择来处理包含图片的较大文件。原生 `.fig` 文件不在支持范围内。
