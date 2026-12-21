# @canvas-gui/document

统一设计文档 UDD 用于保存页面、图层、样式、组件和资源。格式适配器通过 UDD 交换设计内容，场景投影可供编译和预览。

```ts
import { validateUddDocument, collectUddNodes } from '@canvas-gui/document';

// document 来自格式导入结果或自行构造的 UDD。
const validation = validateUddDocument(document);
if (validation.ok && validation.data) console.log(collectUddNodes(validation.data).length);
else console.error(validation.errors);
```

`createUddDocument` 创建文档，`migrateUddDocument` 处理版本迁移，`findUddNode` 按 ID 查询。`MemoryAssetStore` 和 `IndexedDbAssetStore` 保存图片、字体等资源。使用 `projectUddToScene` 将指定页面投影为 Scene，传入导入结果的 `assets` 以解析资源。

修改文字或文本框后，旧的文字位图预览会失效。需要时重新生成预览。
