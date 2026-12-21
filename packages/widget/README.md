# @canvas-gui/widget

为场景提供节点构建函数、默认值、参数目录和示例。支持 `group`、`box`、`text`、`image`、`svg` 和 `canvas`。

```ts
import { buildBox, listComponents, listParams } from '@canvas-gui/widget';

const box = buildBox({
  id: 'card',
  frame: { x: 40, y: 40, width: 320, height: 160 },
  style: { backgroundColor: '#2367dd', borderRadius: '12px' }
});
console.log(box, listComponents(), listParams('box'));
```

节点的几何和层级由结构字段描述，视觉样式放在 `style` 中。文字节点的 `fontAsset` 必须对应场景中的字体资源。使用 `getComponent`、`exampleFor` 和 `listStyleGroups` 查询参数及示例。整份场景可交给 `core/schema` 校验。
