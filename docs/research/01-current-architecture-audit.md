# 01 现有架构审查

> 审查范围：`packages/core`、`packages/widget`、`packages/agent`、`packages/web`、`docs`、`docs/decisions`、`tests`、根配置。  
> 审查方式：直接阅读源码与测试，而不是仅依据 README。

## 1. 现有包与职责

| 包 | 实际职责 | 本次结论 |
|---|---|---|
| `@canvas-gui/core` | `schema`（ajv/样式/源检查）、`scene`（workspace/ops/ids）、`compiler`、`renderer`、`package`（Node + browser 双入口）、`shared`（hash/png） | 保留；M1 未改动其语义 |
| `@canvas-gui/widget` | 六类组件定义、三层参数目录、默认值、节点构建/规范化 | 保留；只依赖 `core/schema` |
| `@canvas-gui/agent` | SDK、CLI、MCP；组合 `core` + `widget` | 保留；可后续接编辑器命令 |
| `@canvas-gui/web` | React/Vite 浏览器查看与受限编辑（`.cgpkg` 导入、预览、拖拽、颜色/透明度、SVG item 编辑、撤销重做、导出） | 保留为基线与兼容视图；不当作正式编辑器内核 |
| `client` | 尚未实现 | 后置 |

## 2. 现有 Schema 与目标能力对照

| 能力 | 当前支持情况 | 是否需要扩展 | 兼容性风险 |
|---|---|---|---|
| 多页面/多画板 | 单 `canvas` + 单 `root` | 在 UDD 中新增 pages/frames，不扩展 Scene | 低；投影单画板即可 |
| 图层分组/嵌套/排序 | `group.children` 顺序即绘制顺序 | 复用 | 低 |
| 坐标/尺寸/旋转/变换矩阵 | `frame`、`rotation`、`transformOrigin` | UDD 增加完整 transform；Scene 只投影旋转 | 中；矩阵/缩放会降级 |
| 文字/富文本 | 单字符串 `text`，不支持 runs | UDD 用 `text.runs`；投影首版合并 runs | 中；富文本样式与多字体降级 |
| 图片资源 | `assets.images` + `image` 节点 | 复用 | 低 |
| 矢量/SVG Path | 静态 `svg` 节点 + `nodes/*.svg` 源 | UDD 保存 `vector.paths`，投影生成 SVG 源 | 低 |
| 裁剪/蒙版 | 矩形圆角 `clip`、CSS `clip-path` 等 | UDD 记录 `masks`/mask 节点 | 中；M1 只记录不应用 |
| 混合模式 | 6 种 CSS `blendMode` | 复用；其他模式降级记录 | 中 |
| 渐变/描边/阴影/模糊 | 可通过开放 CSS `style` 表达 | UDD 结构化 fills/strokes/effects | 低 |
| 组件/实例/引用 | 无 | UDD 增加 component/instance；MVP 保留不解析 | 中；M1 投影跳过未解析实例并告警 |
| Auto Layout/约束 | 无 | UDD 扩展保留，M1 不投影 | 中；转为绝对定位并记录 |
| 原型交互/动画 | 无 | UDD 预留 `prototypes` 数据 | 低；不承诺转换 |
| 字体资源 | `assets.fonts` + `FontAsset` | 复用；导入的文本需外部提供字体 | 中；缺字体显式报错 |

## 3. 现有 Web 编辑器能力核查

| 能力 | 实际状态 | 说明 |
|---|---|---|
| 独立画布渲染层 | **部分/无独立编辑内核** | 依赖编译后 HTML/DOM 快照与浏览器渲染；不是 Konva/Canvas 编辑视口 |
| 元素选中 | 已实现（单选） | 节点点击高亮 |
| 多选/框选 | 未实现 | `EditSnapshot` 单节点补丁 |
| 拖拽移动 | 已实现 | 修改节点 `frame`；SVG 可移动项也可拖拽 |
| 缩放/旋转手柄 | 未实现 | 仅改几何字段，无手柄 |
| 图层树 | 已实现只读/结构拆解 | 不具备完整图层树编辑 |
| 属性面板 | **部分实现** | 支持几何、颜色、透明度、SVG item 属性；非完整设计属性面板 |
| 快捷键 | 基础（撤销/重做） | 非完整快捷键体系 |
| 撤销/重做 | 已实现 | 上限 100 步，快照式 |
| 复制/粘贴/删除 | 未实现 | 无新增/删除节点编辑 |
| 吸附/参考线 | 未实现 | 无标尺/网格/吸附 |
| 锁定/隐藏编辑 | 未实现 | 仅场景字段存在，不在 Web 编辑 |
| 大画布/大量节点 | 未验证 | 无虚拟化、空间索引、Worker 分块；Canvas 节点默认不执行 |

## 4. 可扩展性结论

- **根本性问题**：`Scene v1` 是渲染/智能体链路契约，不适合承载多页面、组件、蒙版、原型等编辑模型；现有 `web` 的 `EditSnapshot` 补丁模型也只适合受限编辑。
- **不需要重写**：`core/schema`、`scene`、`compiler`、`renderer`、`package`、`widget`、`agent` 与 `.cgpkg` 均可保留。
- **M1 实际新增的包边界**：
  - `document ──→ core/schema`
  - `formats/shared ──→ document (+ core/schema 错误/哈希类型)`
  - `formats/sketch ──→ formats/shared + document`
  - `formats/psd ──→ formats/shared + document + ag-psd`
  - `web` 暂未接入新包，避免破坏现有功能；M2 再接入 `document`/`editor`。

## 5. 测试与依赖现状

- 原仓库有 153 项测试；M1 新增 `document.test.ts`（9）、`sketch.test.ts`（3）、`psd.test.ts`（3）、`formats-render.e2e.test.ts`（2），当前共 **170 项全部通过**。
- `core` 现有依赖（`ajv`、`fflate`、`css-tree`、`acorn`、`@xmldom/xmldom`、`playwright-core`、`pngjs` 等）均未被移除或改变版本。
- 新增运行时依赖：`ag-psd@34.2.8`（MIT）；复用 `fflate@0.8.4`（MIT）。根开发依赖新增 `ag-psd`、`fflate` 仅用于测试夹具生成。
