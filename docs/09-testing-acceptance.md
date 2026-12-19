# 测试与验收

## 1. 测试层级

```text
core 单元测试      core/schema、core/scene、core/package
widget 测试        widget 组件注册表、参数目录、默认值、构建与样式安全规则
core 编译测试      core/compiler（快照 + 结构断言）
core 渲染测试      core/renderer（确定性 + 黄金图）
agent 接口测试     agent/sdk、agent/mcp、agent/cli
web 测试           packages/web
client 测试        packages/client
安全测试           恶意输入与隔离
端到端测试         黄金样例全链路
```

工具：Vitest（单元与集成）、Playwright（渲染与界面）。

## 2. 单元测试

### 2.1 `core/schema`

- 合法场景通过；
- 每个必填字段缺失时报错路径正确；
- 数值边界（opacity、rotation、frame）正确；
- 未知主版本被拒绝；
- 未知扩展键被忽略；
- 非法路径、绝对路径、`..` 被拒绝。

### 2.2 `core/scene`

- 节点增删改查结果与预期一致；
- ID 唯一且创建后不复用；
- 顺序、分组、移动结果正确；
- 只有 `group` 允许 `children`；
- 每次操作递增 revision；
- `expectedRevision` 不匹配时返回冲突；
- 撤销和重做还原状态；
- 引用完整性：删除被引用资源时报错；
- 导入 `.cgpkg` 为工作区后，节点 ID、revision、资源和源码与包内一致。

### 2.3 `core/package`

- 打包后重新解包内容一致；
- 哈希逐文件校验；
- 路径、扩展名、大小限制生效；
- 损坏包被拒绝；
- 缺失必需文件被拒绝；
- Node 入口与 browser 入口对同一包给出一致校验结果。

### 2.4 `widget`

- 六类组件均在注册表中，参数目录同时包含公共字段、结构字段和 `style`；
- 每个参数的名称、类型、默认值、枚举/单位、说明完整；
- 文字参数目录覆盖 `fontFamily`、`fontSize`、`fontWeight`、`lineHeight`、`letterSpacing`、`color`、`textShadow`、`textDecorationLine`（下划线/删除线）、`textDecorationColor`、`textDecorationThickness`、`textUnderlineOffset`、`webkitTextStroke*` 以及背景、边框、滤镜；
- 默认值补齐结果通过 `core/schema` 校验；文字 `fontFamily` 自动绑定 `CG Font <fontAsset>`；
- `style` 开放集合可接受渐变、多阴影、`calc()` 等字符串，拒绝与结构字段冲突的几何/变换/合成属性、注入字符和 `!important`；
- `widget` 只依赖 `@canvas-gui/core/schema`，不导入 Node 内置模块、文件系统或渲染器；
- 文字节点完整样式编译快照覆盖字体、字号、颜色、阴影、下划线/删除线、描边、背景和边框。

## 3. 编译测试

- 节点树生成的 DOM 结构与顺序符合预期；
- `data-cg-id`、`data-cg-type`、classes 正确；
- 舞台尺寸、overflow、绝对定位正确；
- 不存在任何 `data-cg-type="html"`；
- CSS 注入顺序与 `styles` 数组一致；
- SVG 进入节点 Shadow Root；
- Canvas 元素 backing store 尺寸正确；
- 编译产物不引用外部资源。

使用快照测试固定编译输出结构，避免无意识改动。

## 4. 渲染测试

### 4.1 确定性

同一场景连续渲染两次，PNG 哈希必须一致。

### 4.2 黄金图

维护 `fixtures/golden/`：

- 每个黄金样例保存期望 PNG 与容差；
- 比对方式：像素差 + 允许阈值；
- 阈值变更必须显式更新并记录原因。

### 4.3 失败定位

- 字体未加载 → 错误指向 `text` 节点；
- 图片解码失败 → 错误指向 `image` 节点和资源；
- Canvas 抛错 → 错误包含节点 ID、源码路径和堆栈摘要；
- 禁止 API → AST 阶段报错，不进入渲染。

## 5. `agent` 接口测试

- SDK、MCP、CLI 对同一操作返回一致语义；
- 错误结构包含 code、stage、nodeId、path、suggestion；
- MCP 工具输入 Schema 拒绝非法输入；
- 大型源码不通过 MCP 文本返回；
- `cg_inspect` 默认返回摘要，指定节点才返回详情；
- 导出前未通过校验时拒绝导出；
- 从 0 创建与从 `.cgpkg` 导入两条入口进入同一工作区模型；
- `cg preview` 不修改工作区、不产生 `.cgpkg`；
- `agent` 不含场景语义实现（改动只发生在 `core`）。

## 6. `web` 与 `client` 测试

- 只接受 `.cgpkg`，其他扩展名被拒绝；
- 校验失败显示错误页且不显示预览；
- 节点树与 `scene.json` 一致；
- 包内脚本不被执行（注入标记脚本，验证未运行）；
- `compiled/index.html` 不被加载；
- SVG 源码不进入 DOM；
- 断网状态下功能完整；
- `client` 与 `web` 对同一包显示一致；
- `client` 不写回原文件。

## 7. 安全测试

必须覆盖：

- ZIP 路径穿越（`../`、绝对路径、反斜杠）；
- ZIP bomb（高压缩比、超大解压后体积）；
- 符号链接条目；
- 超大条目数和超长路径；
- CSS 远程 `url()`、`@import`、动画、非空 `content`；
- SVG 脚本、事件属性、foreignObject、外部引用；
- Canvas 使用 `fetch`、`Date.now`、`Math.random`、`document`；
- 场景中伪造 `html` 节点或 `nodes/*.html`；
- 渲染期间的网络请求被拦截；
- 报告和日志中不出现凭据。

## 8. 黄金样例

第一阶段至少维护以下样例：

| 样例 | 覆盖 |
|---|---|
| `minimal` | 图片 + SVG + CSS + `box` + `text` + Canvas 2D |
| `typography` | 多字体、文字溢出、缺字检测 |
| `canvas-heavy` | 多个 Canvas 节点、固定种子、参数变化 |
| `svg-complex` | 渐变、遮罩、clipPath、filter |
| `large` | 节点数量与性能基线 |
| `invalid-*` | 各类非法输入的错误断言 |

`minimal` 必须通过全链路：创建 → 校验 → 渲染 → 导出 PNG/HTML → 导出包 → 重新导入为工作区 → 继续编辑 → 再次导出 → 人侧界面显示。

## 9. 第一阶段验收清单

1. 智能体仅通过公开接口完成一张包含全部首期节点类型的图片；
2. 智能体可以导入 `.cgpkg` 并继续编辑后重新导出；
3. 场景校验、渲染、导出错误全部结构化；
4. 同一场景重复渲染 PNG 哈希一致；
5. 导出 `.cgpkg` 后重新导入，场景与资源语义不变；
6. 独立 HTML 导出可离线打开，且不能被导入；
7. 人侧界面只接受 `.cgpkg`，可显示预览、节点树、资源和警告；
8. 人侧界面不执行任何包内代码，不写回设计文件；
9. 渲染过程无网络访问；
10. 安全测试全部通过；
11. 文档、Schema、`core`、`agent`、`web`、`client` 版本号一致；
12. 至少一个端到端黄金样例通过全部测试。

## 10. 性能基线

第一阶段记录但不强制优化：

| 指标 | 参考目标 |
|---|---|
| 10,000 节点场景校验 | < 2 s |
| 编译 | < 1 s |
| 1242×1660 渲染 | < 10 s |
| `.cgpkg` 导出 + 回读校验 | < 5 s |
| `web` 导入 100 MB 包 | < 5 s |

基线用于发现回归，不作为功能验收条件。
