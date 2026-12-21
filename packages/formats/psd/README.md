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
