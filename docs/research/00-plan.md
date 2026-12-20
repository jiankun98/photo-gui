# 后续技术方案计划：从结构化场景工具到 Web 设计文件编辑器

> 状态：M0 技术探索已完成、M1（UDD 与格式基础）已实现；**Axure 适配已按需求移除**，范围收敛为 PSD / Sketch / Figma。
> 说明：规划中的能力等级以 `docs/research/07-poc-results.md` 实测结果为准；未实测项均在报告中明确标注。

## 0. 结论先行

1. **不重写现有 `core` / `widget` / `agent` / `.cgpkg` 链路**。`Scene` 继续作为渲染与智能体链路的稳定场景模型；`compiler`、`renderer`、`package` 保持兼容。
2. **新增独立 UDD（统一设计文档）模型与编辑器内核**，不把多页面、组件实例、蒙版、原型交互硬塞进 `schemaVersion: 1` 的 `Scene`。否则会破坏编译器、校验器、包格式和安全边界。
3. **新增 `document`、`formats/*`、`editor` 包**。依赖方向固定为：
   `document → formats/* / editor/* → web`，`Scene` 由 `document` 向下投影（projection）后交给现有 `core/compiler`，**不允许编译产物反向覆盖 UDD**。
4. **纯 Web 能力初步判断（待验证）**：
   - PSD / PSB：可用 `ag-psd` 做浏览器端读取与有限写入；图层、文字、蒙版的完整语义与效果保留需 PoC 定级，**不能把“能读”当作“能完整编辑和写回”**。
   - Sketch：`.sketch` 是 ZIP + JSON + 资源，纯 Web 解析、修改、重新打包的可行性最高，建议作为首个“高保真双向”候选（待 PoC 用 Sketch 实机打开验证）。
   - Figma：REST API 可读云端文件，Plugin API 可在 Figma 内运行，但**没有官方能力把外部数据写成可编辑的原生 `.fig` 文件**，本地 `.fig` 解析也不应假设有稳定可靠的第三方实现；纯 Web 原生双向应规划为**不可行 / 需官方客户端或插件桥接**。
   - Axure：已按需求明确**移除适配**，不进入数据模型、格式包、转换矩阵与路线图。
5. **Web 编辑器不建议继续用“编译后 DOM 快照”承载编辑**。现有 `web` 是优秀的只读/验证原型，应保留为兼容视图；正式编辑器采用：
   - 文档层：UDD + 命令/事务 + 撤销重做；
   - 视图层：Canvas 交互渲染 + DOM/SVG 覆盖层（选择框、控制点、参考线、富文本、矢量路径编辑）；
   - 解析/导出/哈希/缩略图：Web Worker；
   - 持久化与恢复：IndexedDB + OPFS；
   - 渲染引擎先以 Konva.js（Canvas 2D）做 MVP 验证，保留 `RendererPort` 抽象；若 1000–5000 节点性能不达标，再把主视口切换为 PixiJS/WebGL，DOM/SVG 覆盖层不变。
6. **第一阶段 MVP 只做一个纵切**：单页面/单画板 + PSD/Sketch 导入（以 PoC 胜出者为准）+ 基础自由编辑 + 一种原生格式导出 + `.cgpkg`/PNG 导出 + 自动保存恢复。Figma 的高级桥接与交互原型后置；Axure 不纳入。

---

## 1. 现状审查与差距

### 1.1 已经具备且应保留

| 模块 | 现状 | 结论 |
|---|---|---|
| `core/schema` | 6 类节点 `group/box/text/image/svg/canvas`，单一画布，根节点为 `group`，有 `frame`、`rotation`、`opacity`、`blendMode`、`clip`、开放 CSS `style` | 保留，作为 Scene v1；不承载 UDD 高级语义 |
| `core/scene` | 场景操作、修订号、操作日志、撤销重做语义 | 保留，用于 `.cgpkg`/智能体链路 |
| `core/compiler` | 场景编译为固定尺寸 HTML，支持 CSS、SVG、Canvas 2D、字体/图片 | 保留，作为 UDD 投影后的渲染后端 |
| `core/renderer` | Playwright 隔离 Chromium、禁网、确定性截图 | 保留，用于最终验证与 PNG 渲染 |
| `core/package` | `.cgpkg` 打包/解包、哈希、校验、Node/browser 双入口 | 保留；后续评估可选嵌入 UDD 快照 |
| `widget` | 六类组件契约、参数目录、默认值、构建函数 | 保留，继续只依赖 `core/schema` |
| `agent` | SDK / CLI / MCP | 保留；后续可暴露编辑器命令接口 |
| `web` | React + Vite；导入 `.cgpkg`；预览与结构拆解；节点拖拽/颜色/透明度；SVG 可移动项；撤销重做；浏览器导出 PNG/`.cgpkg` | 作为 Phase 0 基线与兼容视图保留；其快照编辑模型不扩展为正式编辑器内核 |

### 1.2 现有 `web` 编辑器的真实边界

当前实现基于 `EditSnapshot`（`sources` + `nodes` 补丁叠加在 `.cgpkg` 内容上），不是通用设计编辑器：

- **已实现**：导入 `.cgpkg`、缩放/适应窗口、节点单选与高亮、节点拖拽改 `frame`、修改 `opacity`/`backgroundColor`/`color`、SVG 可移动项拖拽与 `opacity/fill/stroke` 修改、点选补 `data-cg-item`、撤销/重做（上限 100 步）、浏览器导出 PNG/HTML/`.cgpkg`。
- **部分/受限**：编辑只覆盖少量字段；每步修改都会重新校验整场景；实时渲染依赖编译后的 DOM 与浏览器截图路径；Canvas 节点在预览中默认不执行。
- **未实现**：多选/框选、缩放手柄、旋转手柄、对齐/分布、复制/粘贴/删除/新增节点、图层排序/锁定/隐藏编辑、完整属性面板、标尺/网格/吸附/参考线、多页面/多画板、自动保存/崩溃恢复、超大文档分块与虚拟化、PSD/Figma/Sketch 导入导出。

### 1.3 Scene v1 与目标能力的差距

| 能力 | Scene v1 情况 | 处理方式 |
|---|---|---|
| 多页面、多画板 | 仅单 `canvas` + 单 `root` | UDD 表达；渲染时按活动页面/画板投影为 Scene |
| 图层分组/层级/排序 | `group.children`，顺序即绘制顺序 | 复用 |
| 变换矩阵 | 只有 `frame` + `rotation` + `transformOrigin` | UDD 增加完整 transform；投影时尽量降解为 Scene |
| 富文本 | 单字符串，不支持 spans | UDD 用 text runs；MVP 渲染可先降级或按节点拆分 |
| 图片/矢量/SVG Path | 图片资源、静态 `svg` 节点 | 复用资源与 SVG 承载；路径级编辑走 UDD/覆盖层 |
| 裁剪/蒙版 | 仅矩形圆角 `clip` + CSS `clip-path` 等 | UDD 增加 mask 节点/语义；渲染支持不了的走栅格降级 |
| 混合模式/效果 | 6 种 CSS 混合 + 开放 `style`（阴影、滤镜等） | 部分复用；UDD 结构化 fills/strokes/effects 并记录降级 |
| 渐变/描边/阴影/模糊 | 可通过 CSS `style` 表达 | 复用 CSS 表达；结构化保存供编辑面板使用 |
| 组件/实例/引用 | 无 | UDD 新增 component/instance；MVP 可只读展示或展开 |
| 约束/Auto Layout | 无 | UDD 记录规则；MVP 转为绝对定位 + 降级提示 |
| 原型交互/状态/动画 | 无，渲染固定静态 | UDD 预留 prototype；仅作为数据保留，不承诺跨格式转换 |
| 字体/图片资源 | 有 `assets.fonts` / `assets.images` | 复用内容寻址资源存储 |
| 原生格式元数据 | 仅 `extensions` | UDD 按节点与文档两级保存 native/raw 引用 |

**结论**：保留 Scene v1 的“渲染投影”定位，新增 UDD 作为编辑器唯一事实源，是成本最低且兼容性风险最小的方案。

---

## 2. 目标架构与包边界

### 2.1 拟新增包

```text
packages/
├── core/                     # 保留：schema / scene / compiler / renderer / package
├── widget/                   # 保留
├── agent/                    # 保留
├── document/                 # 新增：UDD schema、类型、校验、命令/事务、投影到 Scene
├── formats/
│   ├── shared/               # 格式适配器契约、能力声明、降级报告、原始文件存储
│   ├── psd/                  # PSD/PSB 导入（M1 已实现），导出待 M3
│   └── sketch/               # Sketch 导入（M1 已实现），导出待 M3
├── editor/
│   ├── core/                 # 选择模型、命令总线、历史、空间索引、吸附/对齐
│   ├── viewport-konva/       # 第一候选交互渲染后端（可替换）
│   └── overlay/              # DOM/SVG 覆盖层：手柄、参考线、文本、路径
└── web/                      # React 编辑器外壳与面板；保留只读兼容模式
```

依赖方向：

```text
core/schema ← core/scene ← ...（现有链路不变）
core/schema ← widget
core/* + widget ← agent

document ──→ core/schema（仅类型/基础校验；不依赖 compiler/renderer）
formats/shared ──→ document
formats/psd|sketch ──→ formats/shared + document（formats/figma 后置到桥接阶段）
editor/core ──→ document
editor/viewport-* ──→ editor/core + document
web ──→ editor/* + formats/* + core/package/browser + core/compile（导出/预览）
```

约束：

- `core` 不依赖任何新增包；现有子路径导出保持稳定。
- `document`、`formats`、`editor` 全部浏览器安全，不引入 Node 专属模块。
- 格式适配器只做“原生格式 ↔ UDD”映射与保真记录，不实现业务编辑语义。
- 编辑器只操作 UDD；导出 `.cgpkg`/PNG/HTML 时把 UDD 投影为 Scene 交给 `core`。

### 2.2 格式适配器契约（草案）

```ts
export type Fidelity = 'A' | 'B' | 'C' | 'D';

export interface FormatCapability {
  format: string;                 // 'psd' | 'sketch' | 'figma'
  read: boolean | 'partial';
  write: boolean | 'partial';
  requiresOfficialClient?: boolean;
  notes: string[];
}

export interface ImportResult {
  document: UddDocument;
  warnings: Diagnostic[];
  unsupported: UnsupportedFeature[];
  original: { name: string; mime: string; sha256: string; blobRef: string };
}

export interface ExportResult {
  bytes: Uint8Array;
  warnings: Diagnostic[];
  degraded: DegradationRecord[];
}

export interface FormatImporter {
  readonly capability: FormatCapability;
  detect(input: Blob): Promise<boolean>;
  import(input: Blob, options?: ImportOptions): Promise<ImportResult>;
}

export interface FormatExporter {
  readonly capability: FormatCapability;
  export(document: UddDocument, options?: ExportOptions): Promise<ExportResult>;
}
```

每个导出器必须产出**降级报告**：哪些节点/特性未导出、是否被栅格化、是否丢失交互语义。没有报告不得宣称转换成功。

---

## 3. 统一设计文档模型（UDD）草案

### 3.1 设计原则

1. **标准化字段**：几何、层级、文本、填充/描边/效果、资源、组件、变量、原型等使用统一结构。
2. **原生扩展**：`extensions` 按命名空间保存格式专属属性。
3. **原始数据保留**：导入时保存原文件与节点级原始片段引用；未修改节点导出时优先走原生透传，减少往返损失。
4. **脏标记**：只有被编辑的节点/页面重新生成；未改动部分复用原始载荷（在适配器能力允许时）。
5. **降级显式化**：无法表达的特性记录为 `opaque` 节点或 `unsupported` 清单，绝不静默丢弃。
6. **可迁移版本化**：UDD 独立于 Scene 版本，支持迁移；未知字段保留。

### 3.2 顶层结构（示例）

```json
{
  "format": "canvas-gui.document",
  "schemaVersion": 0,
  "revision": 3,
  "meta": { "title": "首页设计", "createdAt": "2026-12-20T00:00:00Z" },
  "pages": [
    {
      "id": "page-1",
      "name": "Page 1",
      "children": [
        {
          "id": "frame-home",
          "kind": "frame",
          "name": "Home 1440",
          "frame": { "x": 0, "y": 0, "width": 1440, "height": 900 },
          "fills": [{ "type": "solid", "color": "#ffffff" }],
          "children": [
            {
              "id": "title-1",
              "kind": "text",
              "name": "主标题",
              "frame": { "x": 80, "y": 64, "width": 520, "height": 56 },
              "transform": { "rotation": 0, "matrix": [1, 0, 0, 1, 0, 0] },
              "opacity": 1,
              "visible": true,
              "locked": false,
              "text": {
                "runs": [
                  {
                    "text": "Hello",
                    "style": { "fontFamily": "Inter", "fontSize": 40, "fontWeight": 700, "fill": "#111111" }
                  }
                ]
              },
              "source": {
                "format": "sketch",
                "nativeId": "0A1B2C3D",
                "rawRef": "raw/sketch/page-1.json#/layers/0",
                "dirty": false
              },
              "extensions": {}
            }
          ]
        }
      ]
    }
  ],
  "assets": { "images": [], "fonts": [], "blobs": [] },
  "components": [],
  "variables": {},
  "prototypes": [],
  "source": {
    "format": "sketch",
    "fileName": "design.sketch",
    "sha256": "...",
    "originalRef": "raw/original.sketch"
  },
  "compatibility": {
    "importer": "@canvas-gui/formats-sketch@0.1.0",
    "level": "A",
    "unsupported": []
  }
}
```

节点公共字段：`id/kind/name/frame/transform/opacity/visible/locked/blendMode/fills/strokes/effects/masks/clip/children/source/extensions`。
首批节点类型：`frame`、`group`、`shape`、`text`、`image`、`vector`、`mask`、`component`、`instance`；`opaque` 作为无法解析/不支持内容的占位节点。原型/交互作为文档级 `prototypes` 引用节点 ID，不混入视觉节点。

### 3.3 与现有 Scene 的投影关系

| UDD 元素 | 投影到 Scene v1 |
|---|---|
| 页面/画板 `frame` | 选择活动画板作为 `canvas`，投影为根 `group` |
| `group` | `group` 节点 |
| `text` | 单 run 映射 `text` 节点；多 run 在 MVP 先拆分或按纯文本降级 |
| `image` | `image` 节点 + 图片资源 |
| `shape` / `vector` / `path` | 生成或引用 `svg` 节点；复杂形状走 SVG 源码 |
| `mask` / 蒙版裁剪 | 优先用 `clip`/CSS `clip-path`；不支持时栅格化并记录降级 |
| fills / strokes / effects | 映射到 `style`（背景、边框、阴影、滤镜等） |
| 组件/实例 | MVP 展开实例为普通节点；后续如需编译期复用得扩展 Scene/compiler |
| prototype / 交互 | 不参与 Scene 静态渲染，只保留在 UDD 与原生导出 |

导出 `.cgpkg` 仍以 Scene 为中心；是否在 `.cgpkg` v2 中内嵌 `document/document.json` 由 Phase 0 ADR 决定，MVP 可先采用“编辑器工作区持久化 UDD，导出 `.cgpkg` 为当前画板 Scene”。

---

## 4. 第一阶段：技术探索与 PoC 计划（先做，不改生产代码）

目标：在 2–3 周内用最小实验回答 `document.md` 的五个核心问题，产出 `docs/research/00–10` 报告与 ADR，确认后再进入正式开发。

### 4.1 工作包

| 编号 | 内容 | 产出 |
|---|---|---|
| W0 | 仓库架构审计（已完成初稿，补齐测试/包格式/ADR 核对） | `01-current-architecture-audit.md` |
| W1 | 四种格式规范与实现边界调研 | `02-format-analysis.md` |
| W2 | 3 种格式 6 条转换路径逐条分析 + 等级假设 | `03-conversion-matrix.md` |
| W3 | UDD 模型与兼容性/原生保留方案 | `04-unified-document-model.md` |
| W4 | Web 编辑器技术选型与小基准 | `05-web-editor-architecture.md` |
| W5 | 开源项目、许可证、维护状态核查 | `06-open-source-landscape.md` |
| W6 | 三种格式 PoC 的浏览器实测 | `07-poc-results.md` |
| W7 | 性能/内存/安全测试（ZIP Bomb、超大 PSD、1000/5000 节点） | `08-performance-security.md` |
| W8 | 路线图、决策与 ADR 建议（0010–0016） | `09-roadmap.md`、`10-technical-decisions.md` |

### 4.2 PoC 与验收门槛

| PoC | 最小验证 | 通过门槛 | 失败处理 |
|---|---|---|---|
| PSD/PSB | `ag-psd` 在浏览器/Worker 中读取图层树、文字、图片与效果；导出 PSD | 浏览器完成导入与回读；记录是否经 Photoshop 实机打开与耗时/内存 | 只读能力保留，写入降级；PSB 单独标注限制 |
| Sketch | 解压 ZIP、解析 `document.json`/pages、提取图片、转 UDD、修改、重打包 | 重新生成的 `.sketch` 可被 Sketch 实机打开（无法实机验证则明确标注） | 若无法实机验证，先定为“待验证”，不能宣称 A 级 |
| Figma | REST 读取节点树、Plugin 导出数据、尝试解析本地 `.fig`、转为 UDD | 明确区分 API 读 / 本地文件读 / 原生写入三件事；写入失败也形成结论 | 原生 `.fig` 写入默认按 D 级规划，Plugin 桥接另列 |
| 编辑器基准 | Konva/Fabric/Pixi 最小场景：1000/5000 节点拖拽、缩放、内存 | 记录 FPS、内存与实现复杂度，据此确定视口引擎 | 若 Konva 不达标，采用 PixiJS 主视口 + 覆盖层 |

测试文件要求：每个格式准备小型、中型、含高级特性（蒙版/效果/组件/交互）的样本，并记录来源、大小、测试环境、步骤、截图/日志、成功与失败原因。缺少实机软件（Photoshop/Sketch/Figma）的验收环节必须标注“未实机验证”。Axure 已移除，不再要求样本与 PoC。

### 4.3 探索阶段禁止事项

- 不改动 `core` 既有语义，不引入未经 PoC 验证的大型运行时依赖。
- 不把 `ag-psd` 可读、Figma API 可读等同于原生双向转换。
- 不将 PNG/HTML 导出宣称为设计文件转换。

---

## 5. 转换矩阵规划假设（预 PoC）

> 以下为 3 种格式（PSD / Sketch / Figma）之间 6 条有向路径的初始假设；最终等级以 `07-poc-results.md` 与 `03-conversion-matrix.md` 的实测结论为准。
> “原生”指纯 Web 直接读写目标格式；“桥接”指需要 Figma 客户端/插件或其他外部工具。

| 路径 | 纯 Web 原生方向预期 | 桥接/降级路径预期 | 关键前提 |
|---|---|---|---|
| PSD → Sketch | B（图层、文字、图片、分组；效果/蒙版部分降级） | — | Sketch JSON 写入与实机验证通过 |
| PSD → Figma | D（无法生成 .fig） | C（导出中间图层/图像，经 Figma 插件重建） | 需 Figma 官方客户端/插件 |
| Sketch → PSD | B（基础图层与文字；高级效果降级） | — | ag-psd 写入能力验证 |
| Sketch → Figma | D（无法生成 .fig） | C（插件重建基础节点） | 需 Figma 客户端/插件 |
| Figma → PSD | D（无本地 .fig 读写链路） | C（REST/插件导出节点与图像后重建） | 需 Figma 云端与令牌/插件 |
| Figma → Sketch | D（原生 .fig 读取不可靠） | C（导出结构/图像后重建） | 同上 |

---

## 6. Web 自由编辑器技术方案

### 6.1 选型对比

| 方案 | 图层/对象编辑 | 矢量 | 大文档性能 | 文字编辑 | 结论 |
|---|---|---|---|---|---|
| Konva.js（MIT） | 场景图、变换器、拖拽、事件成熟 | 中（路径/自定义形状需扩展） | Canvas 2D，1000 节点可行，5000 需缓存/分层/验证 | 弱，需 DOM 覆盖层 | **MVP 候选**：交付快、编辑交互完善 |
| Fabric.js（MIT） | 对象模型和控件成熟，SVG 导入导出强 | 强 | 中等；大量对象性能需优化 | 内置文字对象编辑较强 | 备选；富文本/矢量多时考虑 |
| PixiJS（MIT） | 渲染内核强，无编辑器语义，需要自研选择/变换/吸附 | 支持 Graphics 但编辑工具需自建 | WebGL/WebGPU，适合 5000+ 节点 | 弱，需 DOM 覆盖层 | **大文档升级后端**，通过 `RendererPort` 接入 |
| SVG + DOM | 与矢量/CSS 天然一致，调试方便 | 强 | 数千节点与复杂滤镜易掉帧 | 原生文本较强 | 作为矢量/文本覆盖层与导出验证，不作为主视口唯一实现 |

**推荐**：`editor/core`（与渲染库无关）+ `viewport` 适配器。首版以 Konva.js 验证交互与性能；若基准不达标，再接入 PixiJS 后端。文本编辑、路径节点编辑、选择手柄/参考线使用 DOM/SVG 覆盖层，不把复杂编辑器 UI 全部塞进画布库。

### 6.2 技术栈建议

- 前端：保留 React 19 + Vite + TypeScript。
- 状态：Zustand（UI/编辑器状态分离），文档修改只走命令总线。
- 历史：命令模式 + 反向补丁/事务合并；限制历史条数与内存；导入/导出不可直接入历史。
- 解析/导出：Web Worker 池；大文件流式 ZIP（如 `fflate`）；解析与哈希不占主线程；需要时用 Wasm 做图像/字体辅助。
- 图像：`createImageBitmap` + 缩略图缓存 + LRU 内存预算；超大画布分块/剔除。
- 字体：`FontFace` 加载；缺字/未嵌入字体明确告警；不自动联网下载。
- 持久化：IndexedDB（文档快照/命令日志/自动保存）+ OPFS（大资源与原始文件缓存）；版本化迁移与崩溃恢复。
- 命中测试：空间索引（如 `rbush`）或渲染后端命中接口；避免全量遍历（尤其 5000 节点）。
- 安全：解析库版本锁定；ZIP 条目数/解压总大小/压缩比/单文件大小限制；SVG 白名单净化；禁用脚本、事件属性、外部 URL；不把导入的 HTML/SVG 直接插入 DOM；CSP；`eval`/`new Function` 禁用。

### 6.3 功能分期

**MVP（必须）**
- 打开 `.cgpkg`、PSD 与/或 Sketch（以 PoC 结论选择首个原生格式）及本地项目恢复；
- 画布平移/缩放/适应窗口；单页面 + 多画板基础；
- 单选/多选/框选；拖拽移动、缩放手柄、旋转；对齐/分布；吸附/参考线（基础）；
- 图层树展开/折叠/重命名/显示/锁定/排序；删除/复制/粘贴/重复；
- 属性面板：位置/尺寸/旋转/透明度/可见性/填充/描边/圆角/文字基础；
- 撤销/重做；自动保存与崩溃恢复；导出 `.cgpkg`、PNG 与一种原生格式（带降级报告）。

**第二阶段**
- 多页面完整支持、图层蒙版/剪贴蒙版、渐变/阴影/模糊效果编辑、矢量路径节点编辑、富文本 runs、组件/实例基础、样式与变量、标尺/网格、性能达标 5000 节点。

**暂缓**
- 精确 Auto Layout/Constraints 引擎、交互原型编辑与预览、动画/时间轴、多人协作、云端存储、PDF/印刷色彩、Figma 原生 `.fig` 写入。

---

## 7. 里程碑与工期估算（待确认）

按 2 名前端/编辑器工程师 + 1 名格式/算法工程师估算，后续可校准：

| 里程碑 | 内容 | 估算 | 退出标准 |
|---|---|---|---|
| M0 技术探索 | 全部 PoC、基准、许可证审计、`docs/research/00–10` 与 ADR 0010–0016 | 2–3 周 | 关键结论有实测证据；格式等级与首期范围确认 |
| M1 UDD 与格式基础 | `document` 包、UDD schema/校验/迁移、Scene 投影、Worker 资源存储、Sketch/PSD 导入适配器 | 3–4 周 | PSD/Sketch 样本可导入 UDD 并投影渲染；降级报告完整 |
| M2 编辑器 MVP | editor core、Konva 视口、选择/变换/图层/属性/历史/快捷键、`.cgpkg`/PNG 导出 | 5–6 周 | 1000 节点可编辑、拖拽达标；桌面浏览器端到端通过 |
| M3 原生导出与可靠性 | 首个原生格式导出、自动保存/恢复、性能优化、安全加固、端到端回归 | 3–4 周 | 原生导出经实机/回读验证；中等文件导入与 60 FPS 达标（或明确差距） |
| M4 后续格式与高级编辑 | Figma 插件桥接、组件/实例、蒙版/矢量/富文本进阶 | 4–6 周（条件触发） | 各桥接等级与降级清单经用户验收 |

预计到 M3 约 13–17 周（探索 + MVP + 原生导出），总工作量随 PoC 结论调整。

---

## 8. 主要风险与应对

| 风险 | 影响 | 应对 |
|---|---|---|
| Figma 无原生 `.fig` 写入能力 | 原生双向不可交付 | 明确降级为 REST/Plugin 桥接；不纳入 MVP 承诺 |
| PSD 高级特性（智能对象、调整图层、完整效果/蒙版） | 往返失真 | 原生透传未改节点；修改节点最小重建；显式降级报告；限定支持范围 |
| 浏览器大文件内存压力（PSD/PSB、多图层） | 崩溃/卡顿 | Worker 解析、分块读取、内存预算、缩略图、延迟加载、IndexedDB/OPFS、明确最大文件限制 |
| Sketch 版本格式演进 | 导出文件打不开 | 固定规范版本、实机回归、保留未知字段、版本探测 |
| 渲染保真与 Scene 投影差异 | 编辑器画面与导出 PNG 不一致 | 明确“编辑视口为交互近似、最终导出走 core 编译/渲染校验”；视觉回归测试 |
| 许可证/商业限制 | 合规风险 | Phase 0 核查每个依赖许可证与资源授权；字体/图片沿用用户提供与记录授权 |
| ZIP Bomb/恶意 SVG/字体 | 安全风险 | 解压与资源上限、Worker 隔离、白名单解析、禁止脚本/远程请求、CSP |

---

## 9. 需要确认的事项

进入 M0 前需要确认：

1. 可提供的测试文件：PSD/PSB、Sketch、Figma 云端文件或 `.fig`（含可公开测试素材）。
2. 是否接受 Figma 通过官方客户端/插件桥接（而不是纯 Web 原生 `.fig` 写入）。
3. 原生导出验收是否要求 Photoshop / Sketch 实机打开验证，以及可用的验证环境。
4. 首个 MVP 原生格式优先级：建议先 PSD 导入 + Sketch 双向（以 PoC 结果为准），或由业务指定。
5. 是否同意“新增 UDD，不扩展 Scene v1；Scene 仅作渲染投影”的架构决策。

## 10. 立即执行顺序（获得确认后）

1. 冻结 Phase 0 范围与样本清单；
2. 并行执行 PSD/PSB、Sketch PoC 与编辑器引擎基准；
3. 同步完成 Figma 可行性取证与开源许可证审查；
4. 产出安全/性能报告；
5. 汇总 `docs/research/` 报告与 ADR 0010–0016，进行 Go/No-Go 评审；
6. 评审通过后才启动 M1 编码。
