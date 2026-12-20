# 09 后续开发路线图

> Axure 适配已移除；范围：PSD / Sketch / Figma + Web 自由编辑器。  
> 日期：2026-12-20。

## 1. 里程碑状态

| 里程碑 | 范围 | 状态 | 交付/证据 |
|---|---|---|---|
| **M0 技术探索** | 文档调研、架构审查、PoC、ADR 0010–0016、`docs/research/00–10` | **已完成（按本轮范围）** | 研究报告与 ADR 已落库；PSD/Sketch 导入 PoC 与浏览器渲染已验证；Figma 与视口引擎基准标为未实测 |
| **M1 UDD 与格式基础** | `document`、UDD schema/校验/迁移、Scene 投影、Worker 兼容资源存储、Sketch/PSD 导入适配器 | **已完成** | 新增 `@canvas-gui/document`、`@canvas-gui/formats-shared`、`@canvas-gui/formats-sketch`、`@canvas-gui/formats-psd`；全部测试通过；PSD/Sketch 合成夹具渲染 e2e 通过 |
| **转换首版（提前实施）** | Sketch/PSD/Figma 桥接导出、UDD 转换编排、SDK/CLI/MCP 入口、确定性输出与降级报告 | **已完成**（Figma 客户端实机未验证） | 新增 `@canvas-gui/formats-convert`、`@canvas-gui/formats-figma`（含 plugin）、`exportSketch`/`exportPsd`/`exportFigmaBridge`、`convertDesign`、CLI `convert`、MCP `cg_convert`；PSD/PSB、Sketch、Figma bridge JSON 六条路径转换、image fill/渐变/椭圆/矢量路径/混合模式/实例展开、确定性、转换后 Chromium 渲染 e2e；真实 PSD 样本链式 CLI 转换通过 |
| **M2 编辑器 MVP** | `editor/core`、Konva 视口、选择/变换/图层/属性/历史/快捷键、`.cgpkg`/PNG 导出、自动保存恢复 | 待开始 | 进入前先完成 Konva 1000/5000 节点交互基准（W4/W6 遗留） |
| **M3 原生导出与可靠性** | 原生导出收尾（原始载荷透传/实机验证）、自动保存恢复、性能优化、安全加固、回归 | 部分完成（首版转换已落地） | 需要 Photoshop/Sketch 实机打开验证环境与更复杂样本回归 |
| **M4 后续格式与高级编辑** | Figma 插件桥接、组件/实例、蒙版/矢量/富文本进阶、多页面完整支持 | 条件触发 | 不承诺纯 Web 原生 `.fig` 写入 |

## 2. M2 建议任务拆解（下一步）

1. **基准先行**：在真实浏览器用 Konva 建 1000/5000 矩形节点场景，测拖拽/缩放 FPS、内存、命中测试耗时；决定 Konva 或切换 PixiJS 后端。
2. **editor/core**：UDD 命令/事务、反向补丁历史、选区模型（单选/多选/框选）、空间索引、吸附/对齐/参考线基础。
3. **viewport + overlay**：Konva `RendererPort` 适配器；DOM/SVG 覆盖层负责手柄、参考线、文本编辑与路径编辑。
4. **web 接入**：新编辑器接入 `document` + `formats/shared`；保留现有 `.cgpkg` 查看/兼容视图。
5. **导出与持久化**：UDD → Scene → `core/package` / `core/compile` / `core/render` 导出 `.cgpkg`、PNG；IndexedDB 自动保存与恢复；导出带降级报告。
6. **格式接入**：在 Worker 内运行 `importPsd`/`importSketch`（M1 已浏览器安全）；UI 提供导入进度/取消/错误展示。

## 3. M3 建议任务拆解

> 首版转换（UDD ↔ PSD/Sketch、PSD ↔ Sketch 编排、CLI）已提前落地；剩余工作：

1. 实机验证与载荷透传：用 Sketch.app / Photoshop 打开导出文件；保留未改节点原始载荷与未知字段；处理 Sketch 组件/实例、PSD 蒙版/智能对象/调整图层更完整映射。
2. 预览与导出保真：PSD 文本/矢量预览栅格、Sketch 图像填充、复杂渐变/描边位置/字体渲染的回读与视觉回归。
3. 大文件性能：超大 PSD/PSB 分块/延迟加载、Worker 池、内存预算、缩略图缓存、虚拟化。
4. 安全：fuzz ZIP/PSD/Sketch 解析、依赖升级审计、CSP 与覆盖层防注入回归。
5. 端到端回归：导入→编辑→导出→重新导入/实机打开；确定性校验。

## 4. M4 条件触发（不阻塞 MVP）

- Figma Plugin 桥接（导入/导出节点与样式，保留降级清单）；REST API 只作为可选导入源，需要令牌与权限声明。
- 组件/实例解析与展开、蒙版/剪贴应用、富文本 runs 编辑、矢量路径编辑、Auto Layout 降级规则完善。

## 5. 明确不做（当前阶段）

- Axure 任何形式的适配/导入/转换；
- 纯 Web 直接写入原生 `.fig`；
- 交互原型编辑/预览、动画时间轴、多人协作、云端存储、PDF/印刷色彩；
- 推翻现有 `core` / `.cgpkg` / `agent` 链路。
