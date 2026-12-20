# 总体架构

## 1. 分包概览

项目由五个包组成：`core`、`widget`、`agent`、`web`、`client`。其中四个包按受众划分，`widget` 是智能体与人侧共用的组件契约层。整体分为两类交付：

| 包 | 面向 | 职责 | 依赖 |
|---|---|---|---|
| `core` | 智能体与人共用 | 场景模型、编译、渲染、设计文件读写与校验 | 无（仅第三方库） |
| `widget` | 智能体与人共用 | 组件定义、完整参数目录、默认值、创建/规范化函数、示例 | `core/schema` |
| `agent` | 智能体 | Node SDK、MCP Server、CLI；从 0 创建或导入设计文件后自由编辑 | `core` + `widget` |
| `web` | 人 | 浏览器只读界面：预览、节点树、资源、元数据、警告 | `core` 的浏览器安全子集，可选复用 `widget` 参数元数据 |
| `client` | 人 | 桌面外壳：本地文件、双击打开、离线使用、调用系统浏览器预览 | `web` + `core` |

当前仓库已建立 `core`、`widget`、`agent` 三个包的工程脚手架；`web` 与 `client` 在后续阶段创建。

分工原则：

- 智能体的全部能力（创建、导入、编辑、渲染、导出）由 `core` + `agent` 实现；
- 组件定义、参数目录、默认值与节点构建函数只在 `widget` 维护；`agent` 通过 `widget` 构造节点，语义校验仍归 `core`；
- `core` 不依赖 `widget`，编译器、渲染器和包读写只识别场景 JSON；
- 人的全部能力（查看）都在 `web` + `client`；
- 人侧第一阶段只读，不写回任何设计文件；
- 五个包不共享业务逻辑副本，只按固定方向共享 `core` 与 `widget`；
- 组件参数模型与分包决策见 [ADR 0009](decisions/0009-widget-package-and-full-css-style.md)。

## 2. 仓库结构

```text
canvas-gui/
├── README.md
├── package.json
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── docs/
├── packages/
│   ├── core/
│   │   ├── src/
│   │   │   ├── schema/        场景与包 Schema、类型、迁移
│   │   │   ├── scene/         场景操作、修订、撤销、资源注册
│   │   │   ├── compiler/      结构化 DOM / CSS / SVG / Canvas 编译
│   │   │   ├── renderer/      Playwright 隔离渲染与报告
│   │   │   └── package/       .cgpkg 打包、解包、校验
│   │   └── package.json
│   ├── widget/
│   │   ├── src/
│   │   │   ├── components/    六类组件定义与参数目录
│   │   │   ├── style/         CSS 样式参数目录与分组
│   │   │   ├── builders/      节点创建与规范化
│   │   │   └── examples/      组件参数示例
│   │   └── package.json
│   ├── agent/
│   │   ├── src/
│   │   │   ├── sdk/           Node SDK
│   │   │   ├── mcp/           MCP Server
│   │   │   └── cli/           cg 命令
│   │   └── package.json
│   ├── web/
│   │   ├── src/
│   │   └── package.json
│   └── client/
│       ├── src/
│       └── package.json
├── fixtures/
│   ├── scenes/
│   ├── packages/
│   └── golden/
└── scripts/
```

包名约定：

- `@canvas-gui/core`
- `@canvas-gui/widget`
- `@canvas-gui/agent`
- `@canvas-gui/web`
- `@canvas-gui/client`

## 3. `core`

`core` 是唯一实现业务语义的包，内部按子路径导出，外部按需引入：

```text
@canvas-gui/core/schema
@canvas-gui/core/scene
@canvas-gui/core/compile
@canvas-gui/core/render
@canvas-gui/core/package
@canvas-gui/core/package/browser
```

### 3.1 `core/schema`

负责：

- 场景 JSON Schema；
- 包 manifest Schema；
- TypeScript 类型；
- 格式版本；
- 迁移入口；
- 字段级校验错误；
- `style` 映射的键/值规则、拒绝属性清单、无单位属性清单与注入检查常量，供 `widget` 和 `compiler` 复用。

`core/schema` 不定义组件默认值与节点构建函数（归 `widget`）。不得依赖 Node 文件系统、浏览器或 Playwright。

### 3.2 `core/scene`

负责：

- 场景创建和打开；
- 从 `.cgpkg` 无损解包为工作区；
- 节点增删改查；
- 稳定节点 ID；
- 顺序、分组和移动；
- 修订号；
- 操作日志；
- 撤销和重做；
- 资源注册；
- 引用完整性；
- 场景差异。

不得直接写 HTML 或调用浏览器。

### 3.3 `core/compiler`

负责：

- 把场景编译为固定尺寸 HTML；
- 生成节点包装层、`data-cg-id` 和 classes；
- 注入 CSS 变量；
- 注入并隔离场景 CSS 样式表；
- 隔离 SVG 源码；
- 创建 Canvas 元素；
- 生成资源加载和 ready 协议；
- 生成运行时诊断；
- 生成独立自包含 HTML 导出。

编译器不负责截图。

### 3.4 `core/renderer`

负责：

- 启动隔离 Chromium；
- 加载编译结果；
- 阻止网络和下载；
- 等待字体、图片、Canvas 脚本完成；
- 固定视口和像素比；
- 截取整页；
- 输出渲染报告。

渲染器不修改场景。

### 3.5 `core/package`

负责：

- `.cgpkg` 打包和解包；
- manifest；
- 哈希；
- 路径和大小限制；
- 能力声明；
- 包校验；
- 版本迁移。

必须提供两个入口：

- `@canvas-gui/core/package`：Node 环境，使用文件系统；
- `@canvas-gui/core/package/browser`：浏览器环境，使用 `ArrayBuffer`/`Blob`，不引入 `node:fs`、Playwright 或任何 Node 内置模块。

### 3.6 内部与跨包依赖方向

```text
core/schema ← core/scene ← core/compiler ← core/renderer
core/schema ← core/package
core/schema ← widget
core/* + widget ← agent
core/schema + core/package/browser（可选 widget）← web
web ← client
```

`core/schema` 同时提供浏览器安全与 Node 安全的纯数据定义，是 `core` 与 `widget` 的唯一共享基础。

禁止：

- `scene` 依赖 `compiler` 或 `renderer`；
- `compiler` 依赖 `renderer` 或 `widget`；
- `renderer` 依赖 `widget`、`agent`、`web` 或 `client`；
- `core` 任何子路径依赖 `widget`；
- 任何模块通过编译 HTML 反向覆盖场景。

内部与跨包依赖方向用 lint 规则（如 `eslint-plugin-import` 的 `no-restricted-paths`）强制，不靠约定。

## 4. `widget` 组件包

`widget` 是组件契约的单一来源，使用单入口 `@canvas-gui/widget`。它只依赖 `@canvas-gui/core/schema`。

### 4.1 职责

- 六类组件的定义与注册表：`group`、`box`、`text`、`image`、`svg`、`canvas`；
- 每个组件的完整参数目录：公共字段、结构字段、`style` 样式参数；
- 组件默认值：公共字段默认值、文字默认样式、`fit` / `position` 等默认值；
- 节点创建与规范化函数：补齐默认值、绑定字体别名、把输入整理为规范节点；
- 参数分组、说明、示例和枚举，供 CLI 帮助、MCP 输入 Schema、后续参数面板复用；
- 包内不变量与来源引用约束的声明（例如 `text.fontAsset` 必填、`svg.source` 指向 `nodes/`、`canvas.renderer` 固定为 `canvas2d`）。

### 4.2 边界

- 不读写文件，不调用浏览器、Playwright、文件系统或 Node 内置模块；
- 不渲染、不编译 HTML、不打包 `.cgpkg`；
- 不实现场景修改语义（增删改、reorder、undo/redo、revision 由 `core/scene` 负责）；
- 不重复实现整场景校验；最终合法性以 `core/schema` 和 `core/scene` 为准；
- 可被 `agent`、`web` 及 MCP Schema 生成逻辑复用，因此只能依赖浏览器安全子集。

### 4.3 参数模型

组件参数分三层，详见 [ADR 0009](decisions/0009-widget-package-and-full-css-style.md) 与 [场景格式](03-scene-format.md)：

1. 公共字段：`id`、`name`、`visible`、`locked`、`opacity`、`blendMode`、`rotation`、`transformOrigin`、`frame`、`clip`、`classes`、`style`；
2. 结构字段：各组件语义字段，例如 `text.text`、`text.fontAsset`、`image.asset`、`image.fit`、`svg.source`、`canvas.seed`、`canvas.params`；
3. `style`：开放的 CSS 声明映射，键为 camelCase CSS 属性名或 `--*`，值为字符串或有限数字；文字的全部排版与装饰属性、各节点的颜色/背景/边框/阴影/滤镜/裁剪等均从这里设置。

## 5. `agent`

`agent` 只做编排和协议适配，不实现任何场景语义。它依赖 `core` 与 `widget`，不向 `core` 反向注入组件逻辑。

### 5.1 `agent/sdk`

- 把 `core/scene`、`core/compiler`、`core/renderer`、`core/package` 组合成稳定 API；
- 提供从 0 创建项目和从 `.cgpkg` 导入项目两条入口；
- 节点创建与参数规范化调用 `widget`，所有场景修改通过 `core/scene` 操作完成；
- 接收内联源码/样式时由 SDK 落盘并计算哈希，场景中只保存引用。

### 5.2 `agent/mcp`

- MCP 工具注册；
- 输入 Schema（组件参数目录来自 `widget`，最终校验来自 `core`）；
- 结构化返回值；
- 图像内容返回；
- 错误映射；
- 工作目录和文件句柄；
- 项目级操作锁。

不复制业务逻辑。

### 5.3 `agent/cli`

- 本地命令行操作；
- 批处理；
- Python 等其他语言通过进程调用；
- CI 和脚本化使用；
- `cg preview`：把设计文件或工作区编译后用系统浏览器打开。

## 6. `web`

`web` 是人侧的浏览器界面，第一阶段只读。

- React + Vite；
- 只依赖 `@canvas-gui/core/schema` 和 `@canvas-gui/core/package/browser`，可选复用 `widget` 的纯浏览器安全参数元数据；
- 不依赖 `core/renderer`、Playwright 或任何 Node 模块；
- 显示包内 `preview.png`、节点树、资源、元数据、警告；
- 不执行包内脚本，不加载 `compiled/index.html`；
- 可作为独立静态站点部署，也可被 `client` 嵌入。

## 7. `client`

`client` 是人侧的桌面外壳。

- 推荐 Tauri 2；备选 Electron；
- 职责：
  - 本地文件选择与拖入；
  - 双击 `.cgpkg` 打开；
  - 离线使用；
  - 嵌入 `web` 界面；
  - 调用系统浏览器打开预览；
  - 后续可调用本地 `core` 重新编译与渲染。
- 第一阶段保持只读：不写回设计文件，不上传文件。

选择 Tauri 的理由：不需要额外打包一份 Chromium；渲染一致性由 `core` 的 Playwright Chromium 保证，`client` 只显示 `preview.png`，系统 WebView 足够。若后续需要与 `core` 共享同一浏览器内核，再评估 Electron。

## 8. 数据流

### 8.1 智能体侧

```text
Agent
  → agent (SDK / MCP / CLI)
    → widget          组件定义、参数目录、默认值、节点构建
    → core/scene      创建、导入、编辑、校验
    → core/compiler   编译 HTML
    → core/renderer   渲染 PNG
    → core/package    导出 .cgpkg
  → exports: PNG / 独立 HTML / .cgpkg
```

### 8.2 人侧

```text
.cgpkg
  → web（浏览器）或 client（桌面）
    → core/package/browser  校验与解包
    → core/schema           场景解析
    → widget（可选）        参数名称与说明
  → 显示 preview.png / 节点树 / 资源 / 警告
```

### 8.3 命令行预览

```text
cg preview design.cgpkg
  → core/package   校验
  → core/compiler  编译（或直接使用 compiled/index.html）
  → 系统浏览器打开
```

预览不产生新的设计文件，也不修改工作区。

## 9. 技术选型

| 领域 | 选择 | 理由 |
|---|---|---|
| 核心语言 | TypeScript | Node、MCP、浏览器和 JSON Schema 共享类型 |
| 包管理 | pnpm workspace | 多包依赖清晰 |
| Schema | JSON Schema + Ajv | 跨语言、可生成类型和文档 |
| 组件与参数目录 | `@canvas-gui/widget` 纯数据 + 构建函数 | 组件契约、默认值和参数说明单一来源，浏览器安全 |
| 浏览器自动化 | Playwright | 固定 Chromium、截图和 CDP 能力 |
| MCP | TypeScript MCP SDK | 与核心同语言 |
| Web 界面 | React + Vite | 只读 UI 足够，生态成熟 |
| 桌面外壳 | Tauri 2（备选 Electron） | 体积小，复用系统 WebView |
| ZIP | 流式 ZIP 库 | 支持大小限制和哈希 |
| YAML/XML | 后续序列化适配 | 第一阶段不实现 |
| 测试 | Vitest + Playwright | 单元、集成和渲染测试 |

## 10. 运行边界

### 10.1 智能体进程

可以读写项目工作目录、调用渲染器和生成包。

### 10.2 渲染浏览器

- 独立 browser context；
- 禁止外部网络；
- 禁止下载；
- 不暴露宿主凭据；
- 只访问本次编译目录；
- 使用固定 viewport、device scale factor 和 Chromium 版本。

### 10.3 `web`

- 在用户浏览器本地解析包；
- 不上传文件；
- 不执行包内 Canvas 脚本，也不加载编译 HTML；
- 只把图片作为图像解码；
- 所有文本按纯文本显示。

### 10.4 `client`

- 本地文件系统访问只限用户显式选择的文件；
- 不上传文件；
- 不执行包内脚本；
- 重新渲染属于后续阶段，且必须走 `core/renderer` 的隔离规则。

## 11. 错误模型

所有核心接口返回结构化错误：

```json
{
  "ok": false,
  "error": {
    "code": "SCENE_NODE_NOT_FOUND",
    "message": "Node does not exist",
    "nodeId": "hero-title",
    "path": "$.root.children[2]",
    "stage": "scene.validate",
    "details": {},
    "suggestion": "Query the node list before updating"
  }
}
```

错误至少包含：

- 稳定错误码；
- 阶段；
- 节点 ID 或资源 ID；
- 字段路径；
- 详情；
- 可执行修复建议。

`agent`、`web`、`client` 只能包装和转发 `core` 的错误，不得改写错误码语义。

## 12. 版本策略

需要分别版本化：

- 场景 Schema；
- 包格式；
- 编译器；
- 渲染器；
- Canvas 脚本协议；
- 组件参数目录（`widget`）；
- MCP 工具；
- 五个包自身。

包 manifest 记录格式与工具版本。读取方遇到未知主版本必须拒绝，不能猜测兼容。

## 13. 架构不变量

1. 场景是唯一事实源。
2. 节点 ID 在场景生命周期内稳定。
3. 资源通过 ID 引用，不通过任意绝对路径引用。
4. 编译结果不写回场景。
5. 渲染器不修改设计。
6. 人侧界面不执行设计。
7. HTML 只能由编译器生成和导出，不能作为输入或导入格式。
8. 所有外部资源必须进入包。
9. 所有随机过程必须固定种子。
10. 所有失败必须可定位。
11. 后续 renderer 不能改变场景模型的基本语义。
12. `core` 不依赖 `widget`、`agent`、`web`、`client`。
13. `widget` 只依赖 `core/schema`，不读写文件、不调用浏览器、不负责渲染和整场景校验。
14. 组件参数、默认值和节点构建函数只在 `widget` 维护；`agent` 不复制组件逻辑。
15. `agent` 不实现场景语义，只做编排与协议适配。
16. `web` 不依赖 Node 专属模块与渲染器。
17. 人侧第一阶段不写回设计文件。

## 14. M1 扩展包边界（UDD 与格式适配器）

M0/M1 在不改动上述 `core` / `Scene v1` / `.cgpkg` 语义的前提下新增：

| 包 | 职责 | 依赖 |
|---|---|---|
| `@canvas-gui/document` | UDD 类型、校验、迁移、Scene 投影、内容寻址 `AssetStore`（Memory/IndexedDB） | 仅 `@canvas-gui/core/schema` |
| `@canvas-gui/formats-shared` | 适配器契约、诊断/降级记录、安全 ZIP、纯 JS PNG 编码 | `document` + `core/schema` + `fflate` |
| `@canvas-gui/formats-sketch` | `.sketch` ZIP+JSON 导入/导出 UDD，图片提取/写回与降级报告 | `formats-shared` + `document` |
| `@canvas-gui/formats-psd` | PSD/PSB 导入/导出到 UDD（`ag-psd` + 纯数组解码 hooks）；导出写回图层/文字/图片/矢量/效果 | `formats-shared` + `document` + `ag-psd` |
| `@canvas-gui/formats-figma` | Figma bridge：Plugin/REST 节点 JSON ↔ UDD；内置 Figma 插件（`plugin/`）；不读写原生 `.fig` | `formats-shared` + `document` |
| `@canvas-gui/formats-convert` | 格式检测、PSD/PSB、Sketch、Figma bridge JSON 经 UDD 转换编排与降级报告 | `formats-shared` + `formats-sketch` + `formats-psd` + `formats-figma` + `document` |

约束：

- `document` 是导入/编辑事实源；`Scene` 只是投影目标，编译/渲染产物不能反向覆盖 UDD。
- 格式适配器只做原生格式 ↔ UDD 映射与原始数据保留，不实现编辑器业务逻辑；不执行任何输入内容。
- **Axure 适配已移除**；Figma 暂不做原生适配器，后续仅按官方客户端/插件桥接规划（原生 `.fig` 写入不承诺）。
- 详细研究与决策见 `docs/research/` 与 ADR 0010–0016；格式转换使用与降级矩阵见 `docs/11-format-conversion.md`。  
- `agent` 的 SDK / CLI / MCP 均暴露转换入口：`convertDesign`、`cg convert`、`cg_convert`；`formats/figma` 同时提供 Figma Plugin bridge（`packages/formats/figma/plugin`），其实际运行依赖官方 Figma 客户端。
