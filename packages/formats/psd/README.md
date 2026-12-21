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

## 实验功能：保留原始 PSD 的文字排版

如果源 PSD 已经有 Photoshop 写入的文档级排版数据（`Txt2`），且文字未修改，可在上面的 `exportPsd` 选项中加入 `preserveNativeTextLayout: true`。请传入导入时返回的 `assets`，导出器会重新读取源文件和图层像素，额外占用内存。默认关闭。

目前只尝试保留 8 位 RGB 文档中的横排、单字体点文字。支持重排图层，但要保留原始图层来源、预览和画布。任一文字层不符合条件、缺少原文件或写入后回读不一致时，整份文件按默认方式导出，原因见 `degraded` 中的 `text.native-layout`。此选项无法为新建文档或改写过的文字生成新排版。交付前请在 Photoshop 中检查字体、编辑和另存重开。

诊断时可把 `ag-psd` 的 `readPsd` 结果传给 `inspectPsdTextLayout`，查看字体表、图层索引、变换、样式区间和逐行字形编号。缺少 `Txt2`、版本不支持或校验失败时会抛出错误。也可在仓库根目录构建后运行 `node scripts/verify-psd-txt2.mjs --inspect sample.psd`。报告包含文字原文。
