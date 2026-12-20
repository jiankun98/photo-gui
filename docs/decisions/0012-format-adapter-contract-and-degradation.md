# ADR 0012：格式适配器契约与显式降级报告

## 状态

已采纳（M1 已实现）。

## 背景

“能读取文件”不等于“能完整双向转换”。不同格式在蒙版、效果、组件、交互等语义上存在不可无损映射的部分，静默丢数据会造成错误预期。

## 决策

- `@canvas-gui/formats-shared` 定义 `FormatImporter`/`FormatExporter` 契约、`FormatCapability`、`ImportResult`、`ExportResult`、`FormatLimits`：
  - 导入返回 `document`（UDD）、`warnings`、`unsupported`、`degraded`、`original`、`assets`。
  - `capability` 声明 `read`/`write`（boolean 或 `partial`）、`fidelity`、`requiresOfficialClient`、`notes`。
- 每个适配器必须保存原始文件（内容寻址）与节点 `source.rawRef`，支持未来未改节点透传。
- 不支持/降级项必须进入 `compatibility.unsupported`/`compatibility.degraded` 与 warnings；没有报告不得宣称转换成功。
- Fidelity 等级固定 A/B/C/D；原生能力与桥接/降级能力分开声明。

## 理由

- 让调用方/用户看到真实丢失与降级清单，避免“截图冒充转换”。
- 统一接口便于新增格式而不改 `core` 与编辑器核心。

## 后果

- 适配器实现量增加（诊断/降级收集）；未来导出器也须产出降级清单。
- 兼容性等级会随 PoC 结果调整，但不能静默提升。

## 替代方案

- 适配器直接返回 Scene/HTML：丢失编辑语义且不可扩展，拒绝。
- 不记录降级只给日志：无法结构化验收，拒绝。
