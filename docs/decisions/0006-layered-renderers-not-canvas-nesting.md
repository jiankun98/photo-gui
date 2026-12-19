# ADR 0006：多渲染器采用同级分层，不做 Canvas 嵌套

## 状态

已采纳。

## 背景

粒子、3D、WebGL 等效果需要各自独立的渲染表面。一个常见做法是把多个 `<canvas>` 互相嵌套或把 DOM 塞进 Canvas，但这在浏览器里有硬限制：同一个 canvas 元素不能同时持有 2D 和 WebGL context，嵌套也无法实现真正的跨渲染器合成。

## 决策

- DOM、SVG、Canvas 2D、WebGL 是**同级渲染层**，按场景树顺序合成；
- 不做 DOM `<canvas>` 嵌套，也不把 DOM 内容绘制进 Canvas；
- 跨渲染器协作通过 `drawImage`、`OffscreenCanvas`、纹理和 render target 完成；
- 场景模型中 `canvas` 节点带 `renderer` 字段，第一阶段固定为 `canvas2d`；
- 未来新增 renderer 只增加 `renderer` 取值，不改变节点基本结构；
- 整页截图由浏览器合成完成，不使用单个 Canvas 的 `toDataURL()` 代替。

## 理由

- 符合浏览器实际能力边界，避免不可实现的架构承诺；
- 场景树顺序天然对应 z-order，合成结果可预测；
- 新增渲染器时不必改动已有节点语义和包格式。

## 后果

- 跨渲染器效果需要在 Canvas 源码中显式使用 `drawImage` 等方式；
- 第一阶段只实现 `canvas2d`，其他 renderer 需要额外协议和测试；
- 合成正确性依赖浏览器层，截图必须走整页 clip。

## 替代方案

- Canvas 嵌套：受 context 类型限制，无法覆盖 2D + WebGL 组合。
- 全部改用 WebGL：失去 DOM 文本、真实字体和 CSS 的优势。
- 自建合成器：成本高，且与浏览器排版结果不一致。
