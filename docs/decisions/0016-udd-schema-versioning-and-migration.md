# ADR 0016：UDD 独立版本化与显式迁移

## 状态

已采纳（M1 已实现）。

## 背景

UDD 独立于 Scene 版本，但自身仍会演进（新增节点特性/字段）。不能把未知版本静默按当前版本解析，也不能丢弃未知扩展字段。

## 决策

- UDD 使用 `format: "canvas-gui.document"` 与独立 `schemaVersion`；当前版本为 `1`。
- `validateUddDocument` 对当前版本做严格语义校验（结构、唯一 ID、引用、数值范围、兼容性报告），失败关闭。
- `migrateUddDocument` 只接受已知版本的显式迁移：
  - 当前版本 1 直接校验；
  - 规划稿版本 0 迁移到 1：补齐 `meta`、`assets.blobs`、`components`、`variables`、`prototypes`、节点 `opacity/visible/locked` 默认值与缺失的 compatibility 壳；
  - 其他版本返回 `UDD_SCHEMA_VERSION_UNSUPPORTED`。
- 迁移与校验保留未知字段/`extensions`，不做静默修复。
- `.cgpkg`/Scene 版本不随 UDD 版本变化；M1 不改变 `.cgpkg` 文件结构。

## 理由

- 明确版本边界，便于后续 M2/M3 增加字段（如蒙版/组件更多语义）而不破坏旧文档。
- 未知字段保留支持来自不同应用版本的 Sketch/PSD 原生数据。

## 后果

- 每次 UDD 结构变更都需要新增迁移函数与迁移测试。
- 需要文档同步更新 schemaVersion 说明。

## 替代方案

- 复用 Scene `schemaVersion`：会把两个独立演进周期耦合，拒绝。
- 忽略未知版本继续解析：可能产生静默数据损坏，拒绝。
