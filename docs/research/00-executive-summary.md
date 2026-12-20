# 00 执行摘要：可行性结论与 M0/M1 交付状态

> 日期：2026-12-20
> 范围：PSD / Sketch / Figma + Web 自由编辑器。**Axure 适配已按需求移除**，不进入模型、格式包、转换矩阵与路线图。
> 证据等级：`已验证` 表示本仓库有可重复执行代码/测试；`待验证` 表示仅有文档调研或缺少样本/实机软件。

## 1. 结论

- photo-gui **适合**在保留现有 `core` / `widget` / `agent` / `.cgpkg` 链路的前提下，升级为“统一文档模型 UDD + 格式适配器 + Web 编辑器”的结构。
- 不应把多页面、组件、蒙版、原型等编辑语义硬塞进 `Scene v1`。已落地独立 `@canvas-gui/document` 包，`Scene v1` 继续作为渲染/智能体投影目标。
- 纯 Web 可行性的当前判断：
  - **PSD/PSB**：浏览器/Worker 可解析图层、文字、矢量填充、像素图层和基础效果；M1 已实现导入适配器。原生写入未实现，计划 M3。
  - **Sketch**：ZIP + JSON 结构适合纯 Web 解析与后续重打包；M1 已实现结构化导入并提取图片资源。原生导出与 Sketch.app 实机打开验证待 M3。
  - **Figma**：REST API 需要令牌；Plugin API 需要 Figma 客户端；没有可靠的纯 Web 原生 `.fig` 写入能力。按“降级/桥接（C）/原生写入 D”规划，不纳入 M1/M2。
  - **Axure**：需求已明确去掉适配，因此不提供原生或 HTML 产物导入。
- Web 编辑器建议采用“文档层 UDD + 命令/事务 + 视口适配器（Konva 候选）+ DOM/SVG 覆盖层 + Worker 解析/资源存储”的混合架构。M1 已实现 UDD 校验/迁移/Scene 投影和 Worker 可用的内容寻址资源存储；视口与交互属于 M2。

## 2. 可行性评分（有依据的判断）

| 领域 | 评分（10 分制） | 依据 |
|---|---:|---|
| 现有架构复用度 | 8.5 | `core` 未改动语义；新增包依赖方向清晰；`.cgpkg` 兼容 |
| PSD 导入（只读） | 7.5 | `ag-psd` MIT，纯数组解码可在无 Canvas 环境运行；已用真实样本与浏览器渲染验证；高清效果/蒙版/智能对象需降级；写入未做 |
| Sketch 导入（只读） | 8.0 | 纯 Web ZIP+JSON 解析、图片提取、UDD/Scene/浏览器渲染已通过；实机 Sketch.app 未验证 |
| Figma 导入/导出 | 3.5 | API/Plugin 可读但依赖官方端/令牌；原生 `.fig` 写入不可行；本轮未实测 |
| Web 自由编辑器 | 7.0 | 渲染与投影链路已验证；Canvas 交互、1000/5000 节点 FPS、自动恢复尚未做 PoC/实现 |
| 整体（第一阶段目标） | 7.5 | 纵向链路可行，但须按阶段交付，并把降级显式化 |

## 3. 六条格式转换路径结论（详见 03）

| 路径 | 纯 Web 原生 | 桥接/降级 | 状态 |
|---|---|---|---|
| PSD → Sketch | B（条件：Sketch 写入与实机验证通过） | — | 规划，未实现 |
| PSD → Figma | D | C（经 Figma 插件重建） | 规划 |
| Sketch → PSD | B（条件：PSD 写入与回读验证） | — | 规划，未实现 |
| Sketch → Figma | D | C（插件重建） | 规划 |
| Figma → PSD | D | C（REST/插件导出后重建） | 规划 |
| Figma → Sketch | D | C（REST/插件导出后重建） | 规划 |

当前已验证的是 **PSD → UDD、Sketch → UDD、UDD → Scene → PNG** 的纵向链路；转换实现已覆盖 **PSD/PSB ↔ Sketch** 经 UDD 的双向转换，以及 **Figma 桥接 JSON（插件/REST 节点树）↔ UDD ↔ PSD/Sketch** 的 C 级桥接（含内置 Figma 插件；原生 `.fig` 仍不支持）。Sketch.app/Photoshop/Figma 客户端实机验证仍未完成。

## 4. M0 / M1 实际交付

- **M0 技术探索**：已补齐 `docs/research/00–10` 与 ADR 0010–0016；范围已去掉 Axure；PoC 结果与未验证项在 07 中区分。
- **M1 UDD 与格式基础**：
  - `@canvas-gui/document`：UDD schemaVersion 1 类型、校验、v0→v1 迁移、Scene 投影、内容寻址 `AssetStore`（内存 + IndexedDB 适配器）。
  - `@canvas-gui/formats-shared`：适配器契约、能力声明、结构化诊断/降级记录、安全 ZIP 读写、纯 JS PNG 编码。
  - `@canvas-gui/formats-sketch`：`detect` / `import`，解析 `document.json`/`meta.json`/pages、图层树、文本 runs、样式、图片资源，保留不支持的节点/特性记录。
  - `@canvas-gui/formats-psd`：基于 `ag-psd` 的 `detect` / `import`，映射组、文本、矢量填充/路径、像素图层、效果，原始文件与图片进入资源存储。
  - 验证：全仓库 170 项测试通过；PSD/Sketch 合成样本可导入 UDD、投影为合法 Scene，并在无头 Chromium 渲染 PNG。

## 5. 第一阶段 MVP 建议

- M2 先做单页面/单画板 + 选择/变换/图层/属性/历史/快捷键 + `.cgpkg`/PNG 导出。
- M3 做首个原生导出（优先 Sketch 写入或 PSD 写入取决于实机验证样本）、自动保存恢复、性能和安全性回归。
- Figma 桥接、组件/实例、蒙版/矢量/富文本进阶放在 M4 条件触发。
- **不承诺**纯 Web 原生 `.fig` 写入、Axure 适配、Photoshop/Sketch 全部高级效果无损往返。

## 6. 主要风险与待确认

1. Sketch/PSD 原生写入尚未实现，且没有 Photoshop/Sketch 实机环境；后续需要真实软件打开验证。
2. Figma 缺少令牌/云端样本，本轮未做实测；仅做架构判断。
3. 大文件（超大 PSD/PSB、多图层）仅在真实小样本上验证，Worker 分块、内存峰值与 5000 节点拖拽 FPS 待 M2/M3 基准。
4. 字体文件不随 PSD/Sketch 导入自动获得；投影文本需要调用方提供 `resolveFont` 或 `defaultFont`，否则返回结构化 `UDD_PROJECTION_FONT_MISSING`。
