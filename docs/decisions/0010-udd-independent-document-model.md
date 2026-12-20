# ADR 0010：UDD 作为独立文档模型，Scene v1 只作投影目标

## 状态

已采纳（M1 已实现）。

## 背景

现有 `Scene v1` 面向确定性渲染与智能体编辑：单画布、单根 `group`、六类节点。后续自由编辑需要多页面/画板、完整变换、富文本、蒙版、组件实例与原生格式元数据；直接扩展 `Scene v1` 会破坏编译器、校验器、`.cgpkg` 与安全边界。

## 决策

- 新增 `@canvas-gui/document` 包，定义 UDD（`format: "canvas-gui.document"`）作为导入/编辑事实源。
- `document` 只依赖 `@canvas-gui/core/schema` 的基础类型/哈希/错误形状，不依赖 `compiler`/`renderer`/`package`。
- 渲染、预览、`.cgpkg`/PNG/HTML 导出时将单个页面/画板通过 `projectUddToScene` 投影为 `Scene v1`，交给现有 `core` 校验/编译/渲染。
- 编译产物永远不能反向覆盖 UDD；UDD 投影为新增函数，不改动 Scene 语义。

## 理由

- 保留现有稳定链路，规避 `.cgpkg` 与 schema 兼容性风险。
- 编辑器扩展不污染智能体/渲染契约；格式适配器仅映射到 UDD。

## 后果

- 投影存在有损降级（多 run 文本、蒙版、矩阵变换、多填充、未知效果等），必须显式记录 warnings/degraded。
- 需要维护 UDD 与 Scene 的映射测试与投影校验。

## 替代方案

- 直接扩展 `Scene v1`：会破坏现有校验与确定性，拒绝。
- 重写渲染链路使用 UDD：成本高、回归风险大，拒绝。
