# canvas-gui

面向智能体与用户的视觉场景工具。

当前阶段：**M0 技术探索与 M1（UDD 与格式基础）已完成**。`core`、`widget`、`agent`、`web` 保持原有能力；新增 `document`（UDD）与 `formats/shared`、`formats/sketch`、`formats/psd`，支持 Sketch/PSD 导入 UDD 并投影为 Scene 渲染。Axure 适配已移除；Figma 桥接后置。

第一阶段目标是：

1. 智能体通过 `agent` 包（Node SDK / MCP / CLI）从 0 创建场景，或导入 `.cgpkg` 继续编辑；
2. 场景可组合结构化 `group/box/text/image`、CSS 样式表、SVG、Canvas 2D、图片和真实字体；
3. 组件由独立 `widget` 包定义，提供完整参数目录、默认值和节点构建函数；
4. 工具把场景编译为确定性 HTML，并导出目标尺寸 PNG 或独立 HTML；
5. 工具导出可移植的 `.cgpkg` 设计文件；
6. 用户通过 `web`（浏览器）或 `client`（桌面）导入 `.cgpkg`，查看预览、图层、资源和校验信息，并可调整 SVG 可移动项的位置、颜色与透明度后重新导出。

## 分包

| 包 | 面向 | 职责 | 状态 |
|---|---|---|--|
| `core` | 智能体与人共用 | 场景模型、编译、渲染、`.cgpkg` 读写与校验 | 已实现 |
| `widget` | 智能体与人共用 | 组件定义、完整参数目录、默认值、创建/规范化函数、示例；只依赖 `core/schema` | 已实现 |
| `agent` | 智能体 | Node SDK、MCP、CLI；组合 `core` 与 `widget`，从 0 创建、导入、编辑、渲染、导出 | 已实现 |
| `document` | 智能体与人共用 | 统一设计文档（UDD）：类型、校验、v0→v1 迁移、Scene 投影、内容寻址资源存储（内存/IndexedDB） | 已实现（M1） |
| `formats/shared` | 内部共用 | 格式适配器契约、能力声明、诊断/降级记录、安全 ZIP、纯 JS PNG 编码 | 已实现（M1） |
| `formats/sketch` | 智能体与人共用 | Sketch `.sketch`（ZIP+JSON）浏览器安全导入/导出 UDD，提取/写回图片，记录降级 | 导入/导出已实现 |
| `formats/psd` | 智能体与人共用 | `ag-psd` 导入/导出 PSD/PSB ↔ UDD（图层/文字/矢量/像素），无需 Canvas 解码 | 导入/导出已实现 |
| `formats/convert` | 智能体与人共用 | PSD/PSB ↔ Sketch 转换编排（经 UDD）、格式检测、降级报告 | 已实现 |
| `formats/figma` | 智能体与人共用 | Figma 桥接：Plugin/REST 节点 JSON ↔ UDD，导出 bridge JSON 供内置 Figma 插件导入；原生 `.fig` 不支持 | 桥接已实现（实机未验证） |
| `web` | 人 | 浏览器编辑器：导入 `.cgpkg`、预览图、结构拆解、属性/资源/元数据/诊断；可拖拽节点与 SVG 可移动项、改几何/颜色/透明度，支持撤销重做与导出 `.cgpkg` / PNG | 已实现 |
| `client` | 人 | 桌面外壳，嵌入 `web`，提供本地文件与离线能力 | 待定 |

Axure 适配已按要求去掉。格式转换当前支持 **PSD/PSB ↔ Sketch ↔ Figma（桥接 JSON，需在 Figma 客户端运行内置插件）**，输出降级报告；原生 `.fig` 不支持，Sketch.app / Photoshop / Figma 实机验证仍待完成。

依赖方向：

```text
core/schema ← core/scene ← core/compiler ← core/renderer
core/schema ← core/package
core/schema ← widget
core/* + widget ← agent
core/schema ← document
document + core/schema ← formats/shared ← formats/psd / formats/sketch
formats/shared + formats/psd + formats/sketch + formats/figma ← formats/convert
core/schema + core/package/browser（可选 widget）← web
web ← client
```

- 编辑能力集中在 `core` + `agent`，人侧只做受限编辑：位置、颜色、透明度；更专业的效果交给专业编辑器；
- `document` 是导入/编辑事实源，`Scene v1` 只作渲染与智能体投影目标；`core` 不依赖任何新包；
- `formats/*` 只做原生格式 ↔ UDD 映射与降级记录，不做编辑器业务逻辑，不执行输入内容；`formats/convert` 负责经 UDD 的 PSD/PSB ↔ Sketch 转换编排；
- `core` 不依赖 `widget`，编译器只识别场景 JSON；
- `widget` 不读写文件、不调用浏览器、不负责渲染或整场景校验；
- 人侧编辑只改写 SVG 源码字节，不改场景结构；导出时重新校验并重新打包。

组件与参数模型见 [docs/decisions/0009-widget-package-and-full-css-style.md](docs/decisions/0009-widget-package-and-full-css-style.md)。

## 当前仓库结构

```text
canvas-gui/
├── package.json                  # pnpm workspace 根配置与公共脚本
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── tsconfig.json                 # 项目引用：core / document / formats / widget / agent
├── vitest.config.ts              # 测试子路径别名
├── docs/
├── tests/                        # 根测试：schema / scene / compiler / package / widget / agent / document / formats / 渲染 e2e
└── packages/
    ├── core/                     # @canvas-gui/core
    │   └── src/{schema,scene,compiler,renderer,package,shared}
    ├── document/                 # @canvas-gui/document（UDD / 投影 / 资源存储）
    ├── formats/
    │   ├── shared/               # @canvas-gui/formats-shared
    │   ├── sketch/               # @canvas-gui/formats-sketch
    │   ├── psd/                  # @canvas-gui/formats-psd
    │   ├── figma/                # @canvas-gui/formats-figma（含 plugin/）
    │   └── convert/              # @canvas-gui/formats-convert
    ├── widget/                   # @canvas-gui/widget
    │   └── src/{components,style-catalog,registry,examples}
    └── agent/                    # @canvas-gui/agent
        └── src/{sdk,cli,mcp}
```

已冻结的 `core` 子路径导出：`@canvas-gui/core/schema`、`/scene`、`/compile`、`/render`、`/package`、`/package/browser`；`widget` 使用单入口 `@canvas-gui/widget`；`agent` 导出 `/sdk`、`/cli`、`/mcp`，并提供 `cg` 与 `cg-mcp` 可执行命令；新增包均使用单入口：`@canvas-gui/document`、`@canvas-gui/formats-shared`、`@canvas-gui/formats-sketch`、`@canvas-gui/formats-psd`、`@canvas-gui/formats-figma`、`@canvas-gui/formats-convert`。

## 开发状态

- 已完成：产品范围、场景格式、`.cgpkg` 格式、渲染管线、安全与测试规范、ADR 0001–0016；
- 已完成：`core/schema`（含 ADR 0009 的 `style` 规则）、`core/scene`、`core/compiler`、`core/renderer`、`core/package`（Node 与 browser 双入口）；
- 已完成：`widget` 六类组件定义、三层参数目录、默认值、构建/规范化函数与示例；
- 已完成：`agent/sdk`、`agent/cli`（含 `cg preview`）、`agent/mcp`（工具注册 + 项目锁）；
- 已完成：`web` 编辑器：导入 `.cgpkg`、包内预览图、结构拆解渲染、属性/资源/元数据/诊断、浏览器内导出 PNG；
- 已完成：SVG 可移动项编辑：拖拽移动、`opacity` / `fill` / `stroke`、点选背景元素补 `data-cg-item`、撤销重做、导出含编辑的 `.cgpkg`；
- 已完成：节点几何（`frame` 的 x/y/width/height）、节点 `opacity` 与 `backgroundColor` / `color` 的人侧编辑；
- 已完成：`core/schema/svg-items`（可移动项与全元素扫描、坐标点选）与 `core/schema/svg-edit`（按字节区间外科手术式写回）；
- 已完成（M0）：`docs/research/00–10` 可行性报告与 ADR 0010–0016；Axure 适配已移除；
- 已完成（M1）：`@canvas-gui/document` UDD 模型/校验/迁移/Scene 投影/资源存储；`@canvas-gui/formats-shared`；`@canvas-gui/formats-sketch` 与 `@canvas-gui/formats-psd` 导入适配器；
- 已完成（M1 验证）：全仓库 170 项测试；Sketch/PSD 导入 → UDD → Scene → 无头 Chromium 渲染 e2e；真实 PSD/Sketch 公开样本解析；
- 已完成（转换）：`@canvas-gui/formats-sketch` 导出（支持 image fill / blend mode）、`@canvas-gui/formats-psd` 导出（PSB、椭圆贝塞尔矢量、渐变的矢量填充、容器背景、路径预览栅格、图片按显示尺寸重采样、组件实例展开、混合模式）、`@canvas-gui/formats-figma` 桥接（Plugin/REST 节点 JSON ↔ UDD + 内置 Figma 插件）、`@canvas-gui/formats-convert` 转换编排；SDK / CLI `cg convert` / MCP `cg_convert` 三入口；PSD/PSB、Sketch、Figma bridge JSON 六条路径转换；确定性输出与降级报告；回读 + Chromium 渲染 e2e 通过；真实 PSD 样本链式转换通过；
- 已完成：根 `tests/` 单测与渲染端到端测试；
- 待定：M2 编辑器 MVP（editor core/Konva 视口/覆盖层/自动保存恢复）；M3 原生导出与可靠性；M4 Figma 桥接等条件项；`client`；旋转、圆角、阴影等更专业的效果（按设计交给专业编辑器）。

## 常用命令

```bash
pnpm install                 # 安装 workspace 依赖
npx tsc -b                   # 构建（项目引用 core → document/formats → widget → agent）
npx tsc -b --pretty false    # 类型检查
npx vitest run               # 全部测试
node packages/agent/dist/cli/main.js --help   # CLI
node packages/agent/dist/cli/main.js convert --input sample.psd --to sketch --output sample.sketch --report report.json
node packages/agent/dist/cli/main.js convert --input sample.sketch --to psd --output sample.psd
node packages/agent/dist/cli/main.js convert --input sample.psd --to figma --output sample.figma.json
node packages/agent/dist/cli/main.js convert --input sample.figma.json --to sketch --output sample.sketch

pnpm web:dev                 # 启动 web 检查器（http://127.0.0.1:5173）
pnpm web:build               # 构建 web 静态站点
pnpm web:typecheck           # web 类型检查
```

渲染需要 Chromium：`CG_CHROMIUM_EXECUTABLE=/path/to/chrome`，或 `npx playwright-core install chromium`。

## 第一阶段不做

- 用户可视化编辑；
- 任意现有 HTML 的无损反向解析；
- WebGL、3D、粒子系统和视频时间线；
- 云端协作、账号、数据库和在线发布；
- PDF、CMYK 和印刷预检；
- 复杂排版编辑器；
- 纯 Web 原生 `.fig` 写入、Axure 适配（Axure 已明确移除）；PSD/Sketch/Figma 原生导出按 M3/M4 推进（M1 已实现 PSD/Sketch 导入，不包含原生导出）。

这些能力在格式和架构上预留扩展点，但不进入第一阶段实现。

## 文档索引

| 文档                                                                 | 内容                        |
| -------------------------------------------------------------------- | --------------------------- |
| **[docs/10-agent-usage.md](docs/10-agent-usage.md)**                 | **给智能体的使用说明：环境、最短路径、模型速查、踩坑清单、错误码** |
| [docs/research/00-executive-summary.md](docs/research/00-executive-summary.md) | M0 可行性总结与 M0/M1 状态 |
| [docs/research/00-plan.md](docs/research/00-plan.md)                   | 后续技术方案计划（Axure 已移除） |
| [docs/research/01-current-architecture-audit.md](docs/research/01-current-architecture-audit.md) | 现有架构审查 |
| [docs/research/02-format-analysis.md](docs/research/02-format-analysis.md) | PSD / Sketch / Figma 格式分析 |
| [docs/research/03-conversion-matrix.md](docs/research/03-conversion-matrix.md) | 6 条转换路径等级 |
| [docs/research/04-unified-document-model.md](docs/research/04-unified-document-model.md) | UDD 模型与投影规则 |
| [docs/research/05-web-editor-architecture.md](docs/research/05-web-editor-architecture.md) | Web 编辑器架构与选型 |
| [docs/research/06-open-source-landscape.md](docs/research/06-open-source-landscape.md) | 开源项目与许可证调研 |
| [docs/research/07-poc-results.md](docs/research/07-poc-results.md) | PoC 实测结果（含未实测标注） |
| [docs/research/08-performance-security.md](docs/research/08-performance-security.md) | 性能与安全分析 |
| [docs/research/09-roadmap.md](docs/research/09-roadmap.md)             | M0/M1 状态与 M2–M4 路线图 |
| [docs/research/10-technical-decisions.md](docs/research/10-technical-decisions.md) | 决策与 ADR 索引 |
| [docs/11-format-conversion.md](docs/11-format-conversion.md) | 格式转换说明：支持矩阵、CLI/SDK/MCP、降级与限制 |
| [docs/00-development-plan.md](docs/00-development-plan.md)           | 开发路线、里程碑和完成定义  |
| [docs/01-product-scope.md](docs/01-product-scope.md)                 | 用户、场景、范围与非目标    |
| [docs/02-architecture.md](docs/02-architecture.md)                   | 分包边界、模块、技术选型和运行边界 |
| [docs/03-scene-format.md](docs/03-scene-format.md)                   | 场景模型、组件参数和字段规范 |
| [docs/04-package-format.md](docs/04-package-format.md)               | `.cgpkg` 文件结构、清单和校验 |
| [docs/05-agent-api.md](docs/05-agent-api.md)                         | `agent` 包：SDK、MCP 工具和操作语义 |
| [docs/06-render-pipeline.md](docs/06-render-pipeline.md)             | 编译、Canvas 协议、截图和确定性 |
| [docs/07-viewer.md](docs/07-viewer.md)                               | 人侧界面：`web` 与 `client` |
| [docs/08-security-determinism.md](docs/08-security-determinism.md)   | 安全、隔离、复现和资源限制  |
| [docs/09-testing-acceptance.md](docs/09-testing-acceptance.md)       | 测试矩阵和第一阶段验收标准  |
| [docs/decisions](docs/decisions)                                     | 架构决策记录                |

## 当前冻结的关键决策

- 结构化场景是唯一事实源，HTML/CSS/SVG/Canvas 是编译产物。
- JSON 是规范场景格式；YAML/XML 以后作为同一模型的序列化视图。
- `.cgpkg` 是第一阶段唯一正式设计文件，字体和图片随包携带。
- 核心使用 TypeScript、Node 和 Playwright；`web` 使用 React 与 Vite；`client` 推荐 Tauri 2。
- 组件定义独立在 `widget` 包，只依赖 `core/schema`；`core` 不依赖 `widget`，`agent` 组合两者。
- 组件参数分三层：公共字段、结构字段、完整 CSS `style` 映射；`style` 采用开放 CSS 声明集合，仅拒绝与场景语义冲突或破坏静态确定性的属性。
- 几何、变换、透明度、混合模式、裁剪、图片适配由结构字段控制；颜色、字体、字号、阴影、下划线/删除线、描边、边框、渐变、滤镜等视觉属性由 `style` 控制。
- 智能体只通过场景接口提供结构化节点、CSS、SVG 和 Canvas 2D 源码；HTML 不作为输入。
- 编译器生成的 HTML 是只读产物，支持独立 HTML、PNG 和 `.cgpkg` 导出。
- 人侧界面只接受 `.cgpkg`，不导入 HTML、PNG 或其他设计格式。
- 人侧界面默认只显示包内 `preview.png`，不执行设计文件中的脚本。
- 第一阶段 Canvas 只实现 Canvas 2D，WebGL 作为后续 renderer 扩展。
- 用户可以用 `cg preview` 直接打开只读预览，但预览不能替代设计文件。
- UDD（`@canvas-gui/document`）是导入/编辑事实源，Scene v1 只作投影目标；格式适配器只映射 UDD 并显式报告降级；Axure 适配已移除，Figma 原生写入不承诺（ADR 0010–0016）。
