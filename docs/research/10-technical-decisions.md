# 10 技术决策与 ADR 建议

## 1. 已采纳决策（ADR 0010–0016）

| 编号 | 标题 | 状态 | 摘要 |
|---|---|---|---|
| [0010](../decisions/0010-udd-independent-document-model.md) | UDD 作为独立文档模型，Scene v1 只作投影目标 | 已采纳并实现 | 不扩展 Scene v1；`@canvas-gui/document` 只依赖 `core/schema` |
| [0011](../decisions/0011-browser-first-worker-architecture.md) | 浏览器优先与 Worker 可运行边界 | 已采纳（M1 部分实现） | 解析/投影/资源存储无 Node/DOM 强依赖；PSD 用纯 `ImageData` hooks |
| [0012](../decisions/0012-format-adapter-contract-and-degradation.md) | 格式适配器契约与显式降级报告 | 已采纳并实现 | `FormatImporter` 返回 UDD + warnings/unsupported/degraded + 原始文件 |
| [0013](../decisions/0013-format-scope-without-axure.md) | 格式范围：PSD/Sketch 导入，Figma 桥接后置，移除 Axure | 已采纳 | Axure 不做适配；原生 `.fig` 写入按 D 级；不承诺纯 Web 双向 |
| [0014](../decisions/0014-editor-konva-overlay-renderer-port.md) | 编辑器混合渲染：Editor core + Konva 候选视口 + DOM/SVG 覆盖层 | 已采纳（M2 实施） | `RendererPort` 可切换 PixiJS；覆盖层负责手柄/文本/路径；基准未做前为候选 |
| [0015](../decisions/0015-untrusted-format-security-limits.md) | 不可信设计文件与归档安全限制 | 已采纳并实现基础 | 解压前扫描、路径/压缩比/体积限制、不执行内容、资源内容寻址、错误显式化 |
| [0016](../decisions/0016-udd-schema-versioning-and-migration.md) | UDD 独立版本化与显式迁移 | 已采纳并实现 | UDD schemaVersion 1；v0 迁移补齐默认；未知版本拒绝；未知字段保留 |

## 2. 对任务最终问题的明确回答

1. **photo-gui 是否适合升级为通用设计文件编辑器？** 适合，但采用“UDD + 适配器 + 混合编辑器”渐进方案，不重写现有链路。
2. **哪些保留？** `core`（schema/scene/compiler/renderer/package）、`widget`、`agent`、`.cgpkg`、`web` 现有兼容能力。
3. **哪些必须重构？** 不需要重写；现有 `web` 的 `EditSnapshot` 编辑模型不扩展为正式编辑器内核，M2 新建 `document`/`editor` 路径。
4. **是否引入新统一数据模型？** 是，已引入 UDD（`@canvas-gui/document`）。
5. **PSD 是否适合作为第一种导入和导出格式？** 导入适合且已实现（`ag-psd` 纯 JS）；导出需 M3 验证 `writePsd` 回读与 Photoshop 实机。
6. **Figma 是否可以实现本地文件双向转换？** 纯 Web 原生 `.fig` 写入不可行/不可靠；可用 REST/Plugin 桥接，依赖官方端/令牌。本轮未实测 Figma。
7. **Sketch 是否可以实现纯 Web 双向转换？** 解析/读取已实现且结构适合；写回（M3）技术可行但尚未实现，实机 Sketch.app 打开未验证。
8. **Axure 是否适合纳入？** 已按需求移除适配，不纳入。
9. **6 条转换路径等级？** 见 `03-conversion-matrix.md`：PSD↔Sketch 规划 B；其余原生 D、桥接 C。
10. **是否能完全 Web 端实现？** 解析/UDD/投影/编辑器核心与多数导出可纯 Web；Figma 桥接/原生 `.fig`、实机验收、部分原生写入需外部工具或实机软件。
11. **哪些需要外部依赖？** Figma 官方客户端/插件或 REST 令牌；Photoshop/Sketch 实机用于验收；字体文件由用户/环境提供。
12. **知识产权/许可证/商业限制？** 已用依赖均为 MIT（`ag-psd`、`fflate`、`@noble/hashes` 等）；Figma API 受官方条款；用户设计文件与字体/图片资源版权归原权利人；发布前需 SBOM/许可证清单复核。
13. **预计成本与主要风险？** M2 5–6 周、M3 3–4 周（原估算，按 2 前端+1 格式工程师）；风险集中在大文件内存/Worker、原生写入与实机验证、蒙版/效果/组件降级、字体缺失。

## 3. 不建议当前实现

- Axure 适配；
- 纯 Web 原生 `.fig` 写入；
- 交互原型编辑/预览、动画时间轴、多人协作/云端存储；
- PDF/印刷色彩、精确 Auto Layout/Constraints 引擎；
- 未经验证的大型画布/格式依赖；
- 用 PNG 截图冒充原生格式转换。

## 4. Go/No-Go 结论

- **Go（M1 已完成）**：UDD 与 PSD/Sketch 导入基础已落地并通过测试，现有链路零回归。
- **进入 M2 条件**：补做 Konva/Fabric/Pixi 1000/5000 节点浏览器基准；确认 M2 MVP 范围。
- **进入 M3 条件**：确定首个原生导出格式与可用的 Photoshop/Sketch 实机验收环境；补做 PSD/Sketch 写入 PoC。
- **Figma 不阻塞主线**：有令牌/样本后再开 M4 桥接；Axure 保持移除。
