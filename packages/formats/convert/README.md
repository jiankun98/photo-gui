# @canvas-gui/formats-convert

统一的设计格式转换入口。支持 PSD/PSB、Sketch、Figma 桥接 JSON 和 `.cgpkg`，通过 UDD 交换图层。

```ts
import { readFile, writeFile } from 'node:fs/promises';
import { convertDesign } from '@canvas-gui/formats-convert';

const input = new Uint8Array(await readFile('examples/sample-poster.psd'));
const result = await convertDesign(input, { to: 'sketch', fileName: 'sample-poster.psd' });
if (!result.ok || !result.data) throw new Error(JSON.stringify(result.errors));
await writeFile('poster.sketch', result.data.bytes);
console.log(result.data.unsupported, result.data.degraded);
```

需要编辑中间文档时，使用 `importDesign`，再把返回的 `document` 和 `assets` 传给 `exportDesign`。`detectDesignFormat` 可检测输入格式。

从 `.cgpkg` 转换复杂节点可提供 `rasterize` 回调。导出 `.cgpkg` 需要 `renderPreview` 回调。CLI 的 `convert` 命令可代为提供渲染。Figma 输出为桥接 JSON，需要插件导入。请检查结果中的警告、未支持项和降级记录。
