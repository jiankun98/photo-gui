# canvas-gui

面向智能体与用户的视觉场景工具。

当前阶段为**基础架构阶段**：文档、格式规范、组件参数模型、monorepo 与包边界已经确定并搭好脚手架；尚未开始编写 `core` / `widget` / `agent` 的功能源码，`packages/*` 目前只有 `package.json` 与 `tsconfig.json`。

第一阶段目标是：

1. 智能体通过 `agent` 包（Node SDK / MCP / CLI）从 0 创建场景，或导入 `.cgpkg` 继续编辑；
2. 场景可组合结构化 `group/box/text/image`、CSS 样式表、SVG、Canvas 2D、图片和真实字体；
3. 组件由独立 `widget` 包定义，提供完整参数目录、默认值和节点构建函数；
4. 工具把场景编译为确定性 HTML，并导出目标尺寸 PNG 或独立 HTML；
5. 工具导出可移植的 `.cgpkg` 设计文件；
6. 用户通过 `web`（浏览器）或 `client`（桌面）导入 `.cgpkg`，只读查看预览、图层、资源和校验信息。

## 分包

| 包 | 面向 | 职责 | 当前脚手架 |
|---|---|---|--|
| `core` | 智能体与人共用 | 场景模型、编译、渲染、`.cgpkg` 读写与校验 | 已建立 |
| `widget` | 智能体与人共用 | 组件定义、完整参数目录、默认值、创建/规范化函数、示例；只依赖 `core/schema` | 已建立 |
| `agent` | 智能体 | Node SDK、MCP、CLI；组合 `core` 与 `widget`，从 0 创建、导入、编辑、渲染、导出 | 已建立 |
| `web` | 人 | 浏览器只读界面 | 后续阶段 |
| `client` | 人 | 桌面外壳，嵌入 `web`，提供本地文件与离线能力 | 后续阶段 |

依赖方向：

```text
core/schema ← core/scene ← core/compiler ← core/renderer
core/schema ← core/package
core/schema ← widget
core/* + widget ← agent
core/schema + core/package/browser（可选 widget）← web
web ← client
```

- 编辑能力集中在 `core` + `agent`；组件契约集中在 `widget`；
- `core` 不依赖 `widget`，编译器只识别场景 JSON；
- `widget` 不读写文件、不调用浏览器、不负责渲染或整场景校验；
- 人侧第一阶段只读。

组件与参数模型见 [docs/decisions/0009-widget-package-and-full-css-style.md](docs/decisions/0009-widget-package-and-full-css-style.md)。

## 当前仓库结构

```text
canvas-gui/
├── package.json                  # pnpm workspace 根配置与公共脚本
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── tsconfig.json                 # 项目引用：core / widget / agent
├── vitest.config.ts              # 测试子路径别名
├── docs/
└── packages/
    ├── core/                     # @canvas-gui/core（仅工程脚手架）
    ├── widget/                   # @canvas-gui/widget（仅工程脚手架）
    └── agent/                    # @canvas-gui/agent（仅工程脚手架）
```

已冻结的 `core` 子路径导出：`@canvas-gui/core/schema`、`/scene`、`/compile`、`/render`、`/package`、`/package/browser`；`widget` 使用单入口 `@canvas-gui/widget`；`agent` 导出 `/sdk`、`/cli`、`/mcp`，并提供 `cg` 与 `cg-mcp` 可执行命令。

## 开发状态

- 已完成：产品范围、场景格式、`.cgpkg` 格式、渲染管线、安全与测试规范、ADR 0001–0009；
- 已完成：pnpm workspace、TypeScript 项目引用、Vitest 配置与 `core` / `widget` / `agent` 三个包的工程脚手架；
- 未开始：所有 `src/` 功能代码与测试用例；
- 下一步实现顺序：`core/schema` → `core/scene` / `core/package` → `widget` 组件定义 → `core/compiler` / `core/renderer` → `agent/sdk` / `agent/cli` / `agent/mcp`。

## 第一阶段不做

- 用户可视化编辑；
- 任意现有 HTML 的无损反向解析；
- WebGL、3D、粒子系统和视频时间线；
- 云端协作、账号、数据库和在线发布；
- PDF、CMYK 和印刷预检；
- 复杂排版编辑器；
- 生成 PSD / Sketch / Figma 等外部编辑器格式（后续作为兼容导出另立需求）。

这些能力在格式和架构上预留扩展点，但不进入第一阶段实现。

## 文档索引

| 文档                                                                 | 内容                        |
| -------------------------------------------------------------------- | --------------------------- |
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
