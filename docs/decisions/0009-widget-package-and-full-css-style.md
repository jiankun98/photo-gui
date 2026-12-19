# ADR 0009：`widget` 独立成包，组件参数采用结构化字段 + 完整 CSS `style` 映射

## 状态

已采纳。扩展 ADR 0007 的分包结论，不改变其 `core` / `agent` / `web` / `client` 受众边界。

## 背景

第一阶段需要向智能体提供 `group`、`box`、`text`、`image`、`svg`、`canvas` 六类组件。组件定义既要说明参数、默认值和返回节点，也要让智能体在不阅读编译器源码的情况下知道“这个组件能设置哪些样式”。

如果把组件定义直接放进 `core` 或 `agent`：

- `core` 会同时承担渲染引擎和面向调用方的组件文档，边界变混；
- `agent` 会出现大量组件构造逻辑，违反“只做编排和协议适配”的约束；
- 后续 `web` 展示参数说明、MCP 生成输入 Schema 时没有单一来源。

同时，CSS 可设置的视觉属性远多于最初的 `fontSize` / `color` / `textAlign`。如果为每个组件维护一份封闭的 CSS 白名单，会不断出现“常见属性不支持”的问题，例如文字阴影、下划线/删除线、描边、渐变背景、边框圆角、滤镜和裁剪。

## 决策

### 1. 新增 `@canvas-gui/widget` 包

- `widget` 存放六类组件的定义、完整参数目录、默认值、创建/规范化函数和示例；
- 依赖方向固定为：`widget → @canvas-gui/core/schema`；
- `agent` 依赖 `core` + `widget`，通过 `widget` 构造节点，通过 `core/scene` 修改场景；
- `core` 不依赖 `widget`，编译器、渲染器和包读写只识别场景 JSON；
- `widget` 不读写文件、不调用浏览器、不负责校验整个场景或渲染；不得导入 Node 内置模块，后续可被 `web` 和 MCP 的 Schema 生成复用；
- 组件注册表覆盖：`group`、`box`、`text`、`image`、`svg`、`canvas`。

### 2. 组件参数分三层

每个组件的输入参数由以下三层组成：

1. **公共字段**：`id`、`name`、`visible`、`locked`、`opacity`、`blendMode`、`rotation`、`transformOrigin`、`frame`、`clip`、`classes`、`style`；
2. **结构字段**：由节点语义决定，例如 `group.children`、`text.text` / `text.fontAsset`、`image.asset` / `fit` / `position`、`svg.source` / `fit`、`canvas.renderer` / `source` / `seed` / `params`；
3. **样式字段 `style`**：一个 CSS 声明映射，键使用 camelCase CSS 属性名（如 `fontSize`、`fontFamily`、`textShadow`、`textDecorationLine`、`boxShadow`、`backgroundImage`、`filter`）或 CSS 自定义属性 `--*`，值为字符串或有限数字。

组件定义必须同时暴露这三层参数元数据，而不是只暴露 `x/y/width/height/text` 等少量字段。

### 3. `style` 采用开放集合，而非封闭白名单

- 所有 CSS 声明默认可以进入 `style` 映射；编译器把 camelCase 转为 kebab-case 后输出到该节点的生成规则；
- 与场景语义重复或破坏静态确定性的属性在 `style` 中被拒绝，并明确提示应使用的结构化字段：
  - 几何与布局：`position`、`inset*`、`top/right/bottom/left`、`width/height/min-*/max-*`、`display`、`float/clear`、`flex*`、`grid*`、`gap*`、`align*/justify*/place*`、`order`、`columns*`、`z-index`；
  - 变换与合成：`transform*`、`translate/rotate/scale`、`opacity`、`mix-blend-mode`；
  - 动态或注入风险：`animation*`、`transition*`、`content`、`behavior`、`-moz-binding`；
  - 上述限制不影响在场景级 CSS 样式表中使用布局相关声明来控制编译器生成的舞台 DOM。
- 字符串值禁止包含声明注入字符（`;`、`{`、`}`、`@`、`<`、`>`、控制字符）和 `!important`；`url()` 只允许包内相对资源路径或 `#fragment`，禁止远程地址、绝对路径和 `data:`；
- 数字值：对需要长度的属性编译为 `px`；对无单位属性（如 `fontWeight`、多数无单位倍率由字符串表达）保持数字。需要百分比、`calc()`、`clamp()` 等表达式时使用字符串；
- `text.verticalAlign` 是文字组件专用的 `top | center | bottom` 布局参数，不映射为原生 CSS `vertical-align`；原生 `vertical-align` 不进入 `style`；
- 专属结构字段优先于同名 CSS 能力：`frame`、`rotation`、`opacity`、`blendMode`、`clip` 控制节点包装层；`image.fit` / `image.position` 控制图片适配；`rotation` 代替 `transform`。

### 4. 文字字体必须绑定真实字体资源

- `text.fontAsset` 必填，指向 `assets.fonts` 中的字体；
- 编译器为每个字体资源注册 `CG Font <fontAssetId>` 别名，并通过 `@font-face` 从包内加载；
- `style.fontFamily` 可以传入回退字体栈；如果未包含 `CG Font <fontAssetId>`，编译器自动把该别名放在最前面，避免静默依赖系统字体；
- `fontSize`、`fontWeight`、`fontStyle`、`lineHeight`、`letterSpacing`、`textShadow`、`textDecoration*`、`webkitTextStroke*` 等文字参数统一走 `style`，不再为每个 CSS 属性增加结构字段。

### 5. 层叠顺序

节点生成的最终样式按以下顺序生效：

```text
场景 tokens（--*） → 编译器基础规则 → 节点生成规则（frame + 公共字段 + style） → 场景级 styles（按数组顺序）
```

场景级 CSS 可以覆盖节点 `style` 的值；编译器通过 `[data-cg-id="..."]` 规则输出节点生成样式，而不是依赖不可覆盖的内联 `style` 属性。`clip` 非空时，编译器最后确保包装层的裁剪语义不被普通样式意外破坏。

## 理由

- 组件契约和渲染引擎解耦，后续人侧参数面板、MCP Schema 和文档可以复用同一份组件元数据；
- 开放 `style` 映射避免 CSS 能力追着白名单跑，用户举例的字体、字号、阴影、颜色、下划线/删除线都能直接表达；渐变、边框、滤镜等也无需逐个增加字段；
- 几何、变换和合成仍有唯一的结构化来源，节点树可稳定编辑和检查；
- 字体绑定真实资源，保持确定性渲染和缺字可诊断。

## 后果

- `core/schema` 必须维护 `style` 键格式、拒绝属性清单、无单位属性清单和值安全校验；`widget` 复用这些定义生成参数目录；
- `widget` 的组件构建函数负责补齐公共字段和文字默认样式，`core/scene` 仍负责最终结构校验和修改语义；
- 编译器需要把 `style` 生成为可被场景 CSS 覆盖的规则，并在独立 HTML 中重写包内 `url()`；
- 测试需要覆盖：六类组件参数目录、`style` 键/值拒绝规则、文字完整样式、层叠覆盖、SVG/Canvas 参数与安全限制。

## 替代方案

- **把组件定义放进 `core`**：引擎包承担调用方文档和默认值，后续界面和 MCP 难以复用，且会让 `core` 边界膨胀。
- **只把组件定义放进 `agent`**：`web` 无法复用，MCP Schema 与 CLI 容易各自维护一份默认值。
- **封闭 CSS 白名单**：安全可控但会持续缺失合法 CSS 属性，违背“完整参数”的目标；更适合作为编辑器 UI 的“常用参数”分组，而不是场景格式限制。
- **把全部 CSS 做成一等结构字段**：每个节点会膨胀出上百个字段，CSS 演进难以跟进，最终仍会退化为 `style` 映射。
