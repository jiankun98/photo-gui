# 架构决策记录

每条 ADR 记录一个已冻结的决策，格式统一为：状态、背景、决策、理由、后果、替代方案。

新增决策时递增编号，不修改已发布 ADR 的结论；推翻旧决策时新增一条并标记旧条为“已取代”。

| 编号 | 标题 | 状态 |
|---|---|---|
| [0001](0001-scene-is-source-of-truth.md) | 场景是唯一事实源 | 已采纳 |
| [0002](0002-html-is-output-only.md) | HTML 只作为编译产物 | 已采纳 |
| [0003](0003-cgpkg-is-the-only-design-file.md) | `.cgpkg` 是唯一正式设计文件 | 已采纳 |
| [0004](0004-structured-nodes-plus-opaque-source.md) | 结构化节点与不透明源码并存 | 已采纳 |
| [0005](0005-typescript-node-playwright-core.md) | 核心使用 TypeScript、Node 与 Playwright | 已采纳 |
| [0006](0006-layered-renderers-not-canvas-nesting.md) | 多渲染器采用同级分层，不做 Canvas 嵌套 | 已采纳 |
| [0007](0007-four-package-split.md) | 按受众分成 `core` / `agent` / `web` / `client` 四个包 | 已采纳，由 0009 扩展 |
| [0008](0008-preview-html-is-not-a-design-file.md) | 可直接预览的 HTML 不替代设计文件 | 已采纳 |
| [0009](0009-widget-package-and-full-css-style.md) | `widget` 独立成包，组件参数采用结构化字段 + 完整 CSS `style` 映射 | 已采纳 |
| [0010](0010-udd-independent-document-model.md) | UDD 作为独立文档模型，Scene v1 只作投影目标 | 已采纳 |
| [0011](0011-browser-first-worker-architecture.md) | 浏览器优先与 Worker 可运行边界 | 已采纳 |
| [0012](0012-format-adapter-contract-and-degradation.md) | 格式适配器契约与显式降级报告 | 已采纳 |
| [0013](0013-format-scope-without-axure.md) | 格式范围：PSD/Sketch 导入、Figma 后置、移除 Axure | 已采纳 |
| [0014](0014-editor-konva-overlay-renderer-port.md) | 编辑器混合渲染：Editor core + Konva 候选 + DOM/SVG 覆盖层 | 已采纳（M2 实施） |
| [0015](0015-untrusted-format-security-limits.md) | 不可信设计文件与归档安全限制 | 已采纳 |
| [0016](0016-udd-schema-versioning-and-migration.md) | UDD 独立版本化与显式迁移 | 已采纳 |
