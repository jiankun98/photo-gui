# @canvas-gui/formats-shared

格式适配器共用的类型、诊断、ZIP、PNG、颜色、字体和 SVG 路径工具。通常由格式包调用。

```ts
import { parseColor, encodePngRgba } from '@canvas-gui/formats-shared';

console.log(parseColor('#2367dd'));
const png = encodePngRgba(1, 1, new Uint8Array([35, 103, 221, 255]));
if (!png) throw new Error('Invalid pixel data');
```

实现适配器时使用 `FormatImporter`、`FormatExporter` 和 `FormatCapability`。导入结果包含文档、资源、警告、未支持项和降级记录。`readFormatZip`、`writeFormatZip` 用于格式归档。
