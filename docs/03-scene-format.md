# 场景格式

## 1. 目标

场景格式是 `canvas-gui` 的唯一事实源，用于完整描述：

- 固定画布；
- 节点树和绘制顺序；
- 结构化 `group`、`box`、`text` 节点；
- CSS 样式表；
- SVG；
- 字体与图片资源；
- CSS 变量 token；
- 渲染参数；
- 来源和版本。

第一阶段使用 JSON。YAML 和 XML 后续必须从同一模型序列化，不能定义另一套语义。

## 2. 格式约定

- 编码：UTF-8，无 BOM。
- 坐标单位：CSS px。
- 原点：画布左上角。
- x 向右增加，y 向下增加。
- 节点 frame 相对于父节点内容框。
- 根节点固定为 `group`，frame 等于画布。
- 绘制顺序由树顺序决定，后出现的节点绘制在上层。
- 路径统一使用 POSIX `/`。
- 不允许绝对路径、`..` 和 URL。
- 所有数字必须是有限值，不允许 `NaN`、`Infinity`。
- 所有 ID 在整个场景内唯一。

## 3. 顶层结构

```json
{
  "format": "canvas-gui.scene",
  "schemaVersion": 1,
  "revision": 1,
  "meta": {},
  "canvas": {},
  "tokens": {},
  "styles": [],
  "assets": {},
  "root": {},
  "render": {},
  "provenance": {},
  "extensions": {}
}
```

### 3.1 `format`

固定值：`canvas-gui.scene`。

### 3.2 `schemaVersion`

场景格式主版本。第一阶段为 `1`。

读取方遇到未知主版本必须拒绝，不得猜测。

### 3.3 `revision`

场景修订号，从 `1` 开始。每次成功修改后递增。

### 3.4 `meta`

描述性信息：

- `title`
- `description`
- `tags`
- `language`
- `createdAt`
- `updatedAt`

`meta` 不参与画面渲染。

### 3.5 `canvas`

```json
{
  "width": 1242,
  "height": 1660,
  "unit": "px",
  "background": "#f5f1e8",
  "colorSpace": "srgb",
  "deviceScaleFactor": 1
}
```

第一阶段约束：

- `unit` 固定为 `px`；
- `colorSpace` 固定为 `srgb`；
- `deviceScaleFactor` 固定为 `1`；
- 宽高必须为正整数；
- 背景支持颜色或 `transparent`。

### 3.6 `tokens`

第一阶段只定义 CSS 变量：

```json
{
  "cssVariables": {
    "--cg-color-ink": "#1d1a16",
    "--cg-color-paper": "#f5f1e8",
    "--cg-space-safe": "80px"
  }
}
```

变量会注入舞台 Shadow Root 和每个 SVG 节点 Shadow Root，供 CSS 使用。

### 3.7 `styles`

场景级 CSS 样式表按数组顺序生效：

```json
[
  {
    "id": "main-style",
    "source": {
      "path": "nodes/main.css",
      "sha256": "..."
    }
  }
]
```

CSS 只作用于编译器生成的舞台 DOM，不接受 HTML 输入。常用选择目标包括：

- `[data-cg-id="hero-title"]`
- 节点 `classes` 生成的 class；
- 编译器生成的固定标签；
- `::before`、`::after` 等伪元素。

CSS 源码必须位于 `nodes/`。第一阶段禁止通过 CSS `content` 生成非空文字，避免场景出现无法追踪的隐藏文案。

### 3.8 `assets`

资源通过稳定 ID 引用：

```json
{
  "fonts": [
    {
      "id": "font-main",
      "path": "assets/fonts/main.woff2",
      "mime": "font/woff2",
      "sha256": "...",
      "family": "Example Display",
      "weight": 400,
      "style": "normal",
      "license": "user-supplied",
      "source": "internal"
    }
  ],
  "images": [
    {
      "id": "bg-main",
      "path": "assets/images/background.png",
      "mime": "image/png",
      "sha256": "...",
      "width": 1248,
      "height": 1664,
      "license": "user-supplied",
      "source": "internal"
    }
  ]
}
```

资源字段：

- `id`：场景内唯一；
- `path`：包内相对路径；
- `mime`：实际 MIME；
- `sha256`：文件内容哈希；
- `license`：授权说明；
- `source`：来源说明，不允许包含密钥。

字体额外记录 `family`、`weight`、`style`。图片额外记录原始宽高。

### 3.9 `root`

根节点必须是 `group`，其 frame 固定为：

```json
{
  "x": 0,
  "y": 0,
  "width": 1242,
  "height": 1660
}
```

### 3.10 `render`

```json
{
  "mode": "static",
  "time": 0,
  "waitForReady": true,
  "network": "disabled",
  "animationPolicy": "frozen"
}
```

第一阶段：

- `mode` 固定为 `static`；
- `time` 固定为 `0`；
- 不执行 CSS/SVG 动画；
- Canvas 脚本只渲染一次；
- 禁止网络。

### 3.11 `provenance`

记录：

- 创建工具和版本；
- 编译器版本；
- 渲染器版本；
- Chromium 版本；
- 智能体或用户操作来源；
- 可选的任务 ID。

不得记录 API key、token 或私人凭据。

### 3.12 `extensions`

仅用于向后兼容扩展。键必须使用命名空间：

```json
{
  "com.example.feature": {}
}
```

第一阶段核心读取方必须忽略未知扩展，不能据此改变核心渲染语义。

## 4. 节点公共字段

```json
{
  "id": "hero-title",
  "type": "text",
  "name": "主标题",
  "classes": ["hero", "title"],
  "visible": true,
  "locked": false,
  "opacity": 1,
  "blendMode": "normal",
  "rotation": 0,
  "transformOrigin": "50% 50%",
  "frame": {
    "x": 120,
    "y": 260,
    "width": 760,
    "height": 180
  },
  "clip": null,
  "style": {}
}
```

组件参数分三层：上面的**公共字段**、各组件自己的**结构字段**（如 `text`、`fontAsset`、`asset`、`fit`、`seed`、`params`）和**样式字段 `style`**。`style` 是开放的 CSS 声明映射，详见 4.10 与 5.7。

### 4.1 `id`

- 稳定且唯一；
- 创建后不允许复用；
- 建议使用语义化 ASCII ID；
- 允许字符：`a-z`、`A-Z`、`0-9`、`-`、`_`。

### 4.2 `classes`

可选的 class 名称数组。编译器把它们写入节点包装层，供场景 CSS 选择。

规则：

- 每个名称必须符合 CSS identifier；
- 不允许重复；
- 不允许以 `cg-` 开头，该前缀保留给编译器。

### 4.3 `visible`

为 `false` 时不编译、不渲染，但仍保留在场景中。

### 4.4 `locked`

第一阶段只作为未来编辑保护标记，不影响渲染。

### 4.5 `opacity`

范围 `0..1`。

### 4.6 `blendMode`

第一阶段允许：

- `normal`
- `multiply`
- `screen`
- `overlay`
- `darken`
- `lighten`

### 4.7 `rotation`

单位为度，范围 `-360..360`。

### 4.8 `transformOrigin`

使用 CSS transform-origin 语法。

### 4.9 `clip`

第一阶段支持：

```json
{ "type": "rect", "radius": 0 }
```

或 `null`。圆角使用像素值。

### 4.10 `style` 样式字段

`style` 是节点包装层的 CSS 声明映射，可选；文字节点的 `style` 也是同一个字段。它由 [ADR 0009](decisions/0009-widget-package-and-full-css-style.md) 冻结，组件参数目录由 `@canvas-gui/widget` 提供。

```json
{
  "style": {
    "fontFamily": "\"CG Font font-main\", \"Example Display\", serif",
    "fontSize": 180,
    "fontWeight": 700,
    "lineHeight": 1.1,
    "letterSpacing": 4,
    "color": "#1d1a16",
    "textDecorationLine": "underline",
    "textDecorationColor": "#b5432f",
    "textDecorationThickness": 6,
    "textUnderlineOffset": 12,
    "textShadow": "0 6px 24px rgba(0, 0, 0, 0.35)",
    "webkitTextStrokeWidth": 2,
    "webkitTextStrokeColor": "#f5f1e8",
    "backgroundImage": "linear-gradient(180deg, #fff8e8, #f5e6c8)",
    "border": "2px solid #1d1a16",
    "borderRadius": 24,
    "boxShadow": "0 18px 40px rgba(0, 0, 0, 0.18)",
    "filter": "drop-shadow(0 4px 12px rgba(0, 0, 0, 0.2))"
  }
}
```

规则：

- **键**：使用 camelCase 的 CSS 属性名（`fontSize`、`fontFamily`、`textShadow`、`textDecorationLine`、`backgroundImage`、`boxShadow`、`filter` 等），也可使用 kebab-case 或自定义属性 `--*`；编译器统一转为 CSS 声明输出；
- **值**：字符串或有限数字。数字在需要长度的属性上编译为 `px`（如 `fontSize: 180` → `180px`、`letterSpacing: 4` → `4px`），在无单位属性上保持数字（如 `fontWeight: 700`）；百分比、`calc()`、`clamp()`、渐变、阴影列表等使用字符串；
- **开放集合**：合法 CSS 声明均允许进入 `style`，不要求为每个属性增加结构字段；“常用参数”只是 `widget` 参数目录中的分组提示，不是封闭白名单；
- **安全与注入限制**：字符串值不得含 `;`、`{`、`}`、`@`、`<`、`>`、控制字符、`!important`、`expression(`、`javascript:`；`url()` 只允许包内相对资源路径（如 `url(assets/images/paper.png)`）或 `#fragment`，禁止远程地址、绝对路径和 `data:`；
- **与场景语义重复的属性被拒绝**，应使用对应的结构化字段：
  - 几何与布局：`position`、`inset*`、`top/right/bottom/left`、`width/height/min-*/max-*`、`display`、`float`、`clear`、`flex*`、`grid*`、`gap*`、`align*`、`justify*`、`place*`、`order`、`columns*`、`z-index`；
  - 变换与合成：`transform*`、`translate`、`rotate`、`scale`、`opacity`、`mix-blend-mode`；
  - 动态或注入：`animation*`、`transition*`、`content`、`behavior`、`-moz-binding`；
  - 原生 `vertical-align` 不进入 `style`；文字组件使用专属结构参数 `style.verticalAlign`（`top | center | bottom`），由编译器转换为文字容器布局；
- **结构字段优先**：`frame`、`rotation`、`opacity`、`blendMode`、`clip` 控制包装层；`image.fit` / `image.position` 控制图片适配；`text.fontAsset` 绑定真实字体；
- **可被场景 CSS 覆盖**：编译器把 `frame` + 公共字段 + `style` 输出为 `[data-cg-id="..."]` 生成规则（不使用内联 `style` 属性），层叠顺序为：

```text
场景 tokens（--*） → 编译器基础规则 → 节点生成规则（frame + 公共字段 + style） → 场景级 styles（按数组顺序）
```

`clip` 非空时，编译器最后保证包装层的裁剪语义不被普通样式意外破坏。

## 5. 节点类型

### 5.0 组件参数总览

| 组件 | 公共字段 | 结构字段 | `style` |
|---|---|---|---|
| `group` | 全部 | `children`（子节点 frame 相对父节点内容框） | 支持背景、边框、阴影、滤镜、`clipPath` 等容器外观；子节点相对内容框定位 |
| `box` | 全部 | 无（空内容，无子节点） | 支持全部允许的 CSS 外观属性；装饰伪元素由场景 CSS 提供 |
| `text` | 全部 | `text`、`fontAsset` | 支持完整文字排版、装饰、描边、阴影、背景、边框、滤镜等；见 5.2 |
| `image` | 全部 | `asset`、`fit`、`position`、`alt` | 支持包装层背景、边框、圆角、阴影、滤镜、裁剪等 |
| `svg` | 全部 | `source`、`fit` | 支持颜色继承、滤镜、背景、边框、阴影、裁剪等包装层外观 |
| `canvas` | 全部 | `renderer`、`apiVersion`、`source`、`seed`、`params` | 支持包装层透明度、滤镜、混合、背景、圆角等外观 |

`style` 的通用规则见 4.10；每个组件在 `@canvas-gui/widget` 中暴露三层参数的名称、类型、默认值、枚举、示例与说明。

### 5.1 `group`

用于分组、变换、裁切和透明度。

```json
{
  "id": "hero-group",
  "type": "group",
  "frame": { "x": 0, "y": 0, "width": 1242, "height": 900 },
  "clip": { "type": "rect", "radius": 32 },
  "style": {
    "backgroundImage": "linear-gradient(180deg, #f5f1e8, #eadfc8)",
    "border": "2px solid #1d1a16",
    "boxShadow": "0 18px 48px rgba(0, 0, 0, 0.16)"
  },
  "children": []
}
```

规则：

- 只有 `group` 允许 `children`；
- 子节点 frame 相对父节点的**内容框**；group 自身的 `style.padding*`、`style.border*` 会占据 group frame 内部空间并缩小内容框，因此子节点原点随内容框移动；
- group 可以嵌套，最大深度 32；
- 空 group 合法；
- 支持 `style`（背景、边框、阴影、滤镜、`clipPath` 等容器外观）；`opacity`、`blendMode`、`rotation`、`clip` 使用公共字段；
- group 不接受文本或 HTML 源码。

### 5.2 `text`

结构化文字节点，编译为真实 DOM 文本。`text` 与 `fontAsset` 为必填结构字段，`style` 承载完整文字样式。

```json
{
  "id": "hero-title",
  "type": "text",
  "frame": { "x": 120, "y": 260, "width": 760, "height": 180 },
  "text": "冬至",
  "fontAsset": "font-main",
  "style": {
    "fontFamily": "\"CG Font font-main\", \"Example Display\", serif",
    "fontSize": 180,
    "fontWeight": 400,
    "fontStyle": "normal",
    "lineHeight": 1,
    "letterSpacing": 0,
    "textAlign": "left",
    "verticalAlign": "top",
    "writingMode": "horizontal-tb",
    "color": "#1d1a16",
    "whiteSpace": "nowrap",
    "textDecorationLine": "underline",
    "textDecorationThickness": 4,
    "textUnderlineOffset": 10,
    "textShadow": "0 6px 24px rgba(0, 0, 0, 0.35)"
  }
}
```

结构字段：

- `text`：纯文本字符串，最多 100,000 字符，编译为真实 DOM 文本，不解析 HTML；
- `fontAsset`：必填，指向 `assets.fonts` 中真实字体资源；编译器注册 `CG Font <fontAssetId>` 别名并注入 `@font-face`，同时等待字体加载和验证实际平台字体。

`style` 未提供时的默认值（由 `widget` 补齐）：

| 参数 | 默认值 | 说明 |
|---|---|---|
| `fontFamily` | `"CG Font <fontAsset>"` | 传入字体栈时，若未包含别名，编译器自动把别名放到最前 |
| `fontSize` | `16` | 数字按 px 编译 |
| `fontWeight` | 字体资源的 `weight` | 可覆盖以请求合成或选择字重 |
| `fontStyle` | 字体资源的 `style` | `normal` / `italic` / `oblique` |
| `lineHeight` | `1.4` | 数字保持无单位倍率 |
| `letterSpacing` | `0` | 数字按 px 编译 |
| `textAlign` | `left` | `left` / `center` / `right` / `justify` / `start` / `end` |
| `verticalAlign` | `top` | 文字组件专属：`top` / `center` / `bottom` |
| `writingMode` | `horizontal-tb` | 支持 `vertical-rl`、`vertical-lr` 等 |
| `whiteSpace` | `normal` | 其余 CSS 值原样传递 |
| `overflowWrap` | `break-word` | 长词换行策略 |
| `color` | `#000000` | 文字填充颜色 |

文字 `style` 的完整参数分组（所有合法 CSS 声明均可用，见 5.7）：

- **字体**：`fontFamily`、`fontSize`、`fontWeight`、`fontStyle`、`fontVariant`、`fontStretch`、`fontKerning`、`fontFeatureSettings`、`fontVariationSettings`、`fontOpticalSizing`、`fontSynthesis`；
- **行与段落**：`lineHeight`、`letterSpacing`、`wordSpacing`、`textAlign`、`textAlignLast`、`textIndent`、`textTransform`、`verticalAlign`、`writingMode`、`direction`、`whiteSpace`、`wordBreak`、`overflowWrap`、`textOverflow`、`textWrap`、`hyphens`、`tabSize`、`webkitLineClamp`、`overflow` / `overflowX` / `overflowY`；
- **装饰（下划线 / 删除线等）**：`textDecoration`、`textDecorationLine`（如 `underline`、`line-through`、`underline line-through`）、`textDecorationStyle`、`textDecorationColor`、`textDecorationThickness`、`textUnderlineOffset`、`textUnderlinePosition`、`textDecorationSkipInk`、`textEmphasis`、`textEmphasisStyle`、`textEmphasisColor`、`textEmphasisPosition`；
- **颜色、阴影、描边与填充**：`color`、`textShadow`、`webkitTextStroke`、`webkitTextStrokeWidth`、`webkitTextStrokeColor`、`webkitTextFillColor`、`paintOrder`；
- **容器外观**：`background*`、`border*`、`borderRadius*`、`padding*`、`boxShadow`、`filter`、`backdropFilter`、`clipPath` 等同样可用；`opacity`、`blendMode`、`rotation`、`clip` 使用公共字段。

字体相关说明：

- 文字始终以 `fontAsset` 绑定的真实字体为首选字体，不允许只提供系统字体名而不绑定资源；
- 缺字或回退到平台字体时，渲染报告记录实际平台字体与警告，不静默隐藏；
- `fontWeight` / `fontStyle` 与资源元数据不一致时允许交给浏览器合成，但报告记录所用字体资源。

第一阶段不支持富文本 spans。复杂文字排版使用多个 `text`/`box` 节点和场景 CSS 样式表组合。

### 5.3 `image`

```json
{
  "id": "background",
  "type": "image",
  "frame": { "x": 0, "y": 0, "width": 1242, "height": 1660 },
  "asset": "bg-main",
  "fit": "cover",
  "position": "50% 50%",
  "alt": "",
  "style": {
    "borderRadius": 32,
    "boxShadow": "0 24px 64px rgba(0, 0, 0, 0.28)",
    "filter": "saturate(1.05) contrast(1.02)"
  }
}
```

结构字段：

- `asset`：必填，指向 `assets.images` 中的图片资源；
- `fit`：枚举 `cover`（默认）、`contain`、`fill`、`none`、`scale-down`，编译映射到内部 `<img>` 的 `object-fit`；
- `position`：`object-position` 值，默认 `"50% 50%"`；
- `alt`：替代文本，默认空字符串，不参与视觉渲染。

`style` 作用于图片包装层（圆角、边框、阴影、滤镜、裁剪等）；尺寸适配使用 `fit` / `position`，不在 `style` 中重复设置 `objectFit` / `objectPosition`。

### 5.4 `box`

由编译器生成的无内容 `div` 节点，用于背景、渐变、边框、阴影、圆角、滤镜、裁切和伪元素装饰。

```json
{
  "id": "info-panel",
  "type": "box",
  "classes": ["panel"],
  "frame": { "x": 80, "y": 900, "width": 1080, "height": 300 },
  "style": {
    "background": "linear-gradient(135deg, rgba(255,255,255,0.92), rgba(245,241,232,0.78))",
    "border": "1px solid rgba(29,26,22,0.18)",
    "borderRadius": 28,
    "boxShadow": "0 20px 48px rgba(29,26,22,0.16)",
    "backdropFilter": "blur(12px)"
  }
}
```

规则：

- `box` 不接受 HTML 源码、文本或子节点；
- 需要文字时添加独立的 `text` 节点；需要组合时使用 `group`；
- 外观由公共字段、`style` 和场景 CSS 样式表共同控制；`style` 支持全部允许的 CSS 视觉属性（开放集合，见 4.10）；
- 静态检查只允许 `::before`、`::after` 的 `content` 为空串或纯装饰符号，不得生成非空文字；
- 包装层几何、变换、透明度、混合模式与裁剪分别由 `frame`、`rotation`、`opacity`、`blendMode`、`clip` 控制。

### 5.5 `svg`

静态 SVG 节点。

```json
{
  "id": "ornament",
  "type": "svg",
  "frame": { "x": 100, "y": 100, "width": 400, "height": 400 },
  "source": { "path": "nodes/ornament.svg", "sha256": "..." },
  "fit": "contain",
  "style": {
    "color": "#b5432f",
    "filter": "drop-shadow(0 8px 18px rgba(0, 0, 0, 0.25))"
  }
}
```

结构字段：

- `source`：必填，`nodes/*.svg` 引用；SVG 源码内完整声明 `viewBox`、路径、渐变、描边、文字、滤镜等；
- `fit`：枚举 `contain`（默认）、`cover`、`fill`、`none`；前三个映射到根 `<svg>` 的 `preserveAspectRatio`（`xMidYMid meet` / `xMidYMid slice` / `none`），`none` 使用 SVG 原始尺寸居中显示。

规则与参数：

- 允许 SVG 图形、渐变、遮罩、`clipPath`、`filter` 和内联样式；
- 禁止 `<script>`、事件属性、`foreignObject`、外部引用、`javascript:` 和动画；
- 放入 Shadow DOM，避免不同 SVG 的 ID 冲突；场景 `tokens.cssVariables` 同样可用；
- `style` 作用于 SVG 宿主包装层：`color` 可通过 `currentColor` 被 SVG 继承，`filter`、`opacity`（公共字段）、`background*`、`border*`、`boxShadow`、`borderRadius`、`clipPath` 等容器外观均可用；
- 旋转、混合、裁剪使用公共字段；SVG 内部变换由源码自身负责。

### 5.6 `canvas`

Canvas 2D 脚本节点。

```json
{
  "id": "paper-texture",
  "type": "canvas",
  "renderer": "canvas2d",
  "apiVersion": 1,
  "frame": { "x": 0, "y": 0, "width": 1242, "height": 1660 },
  "source": { "path": "nodes/paper-texture.js", "sha256": "..." },
  "seed": 20261219,
  "params": {
    "grain": 0.08,
    "warmth": 0.35
  },
  "style": {
    "filter": "blur(1px)",
    "borderRadius": 24
  }
}
```

结构字段：

- `renderer`：第一阶段固定为 `canvas2d`；WebGL 以后使用新值，不改变节点结构；
- `apiVersion`：固定为 `1`，对应 `CG.registerCanvas(id, fn)` 脚本协议；
- `source`：必填，`nodes/*.js` 引用，每个文件必须且只能注册与节点 ID 相同的 renderer；
- `seed`：整数随机种子，运行时以 `mulberry32` 生成 `env.rng`，同一 seed 产生同一随机序列；
- `params`：任意 JSON 对象，原样作为 `env.params` 传入脚本，用于参数化纹理、粒子、图形等；
- Canvas 2D 绘制能力通过脚本中的 `ctx` 使用完整 Canvas 2D API（路径、填充、渐变、图案、变换、裁剪、合成、阴影、`drawImage`、文字等）；像素尺寸由 `frame` 与固定 `deviceScaleFactor=1` 决定。

`env` 字段：`id`、`canvas`、`ctx`、`width`、`height`、`deviceScaleFactor`、`seed`、`rng`、`params`、`time`（固定 `0`）、`assets.getImage(id)`、`assets.hasImage(id)`、`report.warn(message, details?)`。

`style` 作用于 Canvas 包装层：背景、边框、圆角、阴影、`filter`、`clipPath` 等；透明度、混合、旋转、裁剪使用公共字段。Canvas 脚本禁止 `Math.random`、时间、网络、DOM、定时器、动态 `import()` 等非确定 API，静态检查与运行时限制见 `06-render-pipeline.md`。

### 5.7 常用 `style` 参数分组

`widget` 的参数目录按以下分组暴露说明与示例。分组只是常用参数导航；**合法 CSS 声明减去 4.10 的拒绝清单后都可以进入 `style`**，因此渐变、多阴影、`calc()`、`clamp()`、`color-mix()` 等表达不需要等待枚举更新。

| 分组 | 代表参数 |
|---|---|
| 字体 | `fontFamily`、`fontSize`、`fontWeight`、`fontStyle`、`fontVariant`、`fontStretch`、`fontKerning`、`fontFeatureSettings`、`fontVariationSettings` |
| 文字排版 | `lineHeight`、`letterSpacing`、`wordSpacing`、`textAlign`、`textAlignLast`、`textIndent`、`textTransform`、`verticalAlign`、`writingMode`、`direction`、`whiteSpace`、`wordBreak`、`overflowWrap`、`textOverflow`、`textWrap`、`hyphens`、`tabSize`、`webkitLineClamp` |
| 文字装饰 | `textDecoration`、`textDecorationLine`、`textDecorationStyle`、`textDecorationColor`、`textDecorationThickness`、`textUnderlineOffset`、`textUnderlinePosition`、`textDecorationSkipInk`、`textEmphasis*` |
| 文字阴影 / 描边 / 填充 | `color`、`textShadow`、`webkitTextStroke`、`webkitTextStrokeWidth`、`webkitTextStrokeColor`、`webkitTextFillColor`、`paintOrder` |
| 背景与颜色 | `background`、`backgroundColor`、`backgroundImage`、`backgroundSize`、`backgroundPosition`、`backgroundRepeat`、`backgroundClip`、`backgroundOrigin`、`backgroundBlendMode`、`backgroundAttachment` |
| 边框与圆角 | `border`、`borderWidth`、`borderStyle`、`borderColor`、`borderTop/Right/Bottom/Left*`、`borderRadius`、`borderTopLeftRadius` 等四角圆角、`outline*` |
| 阴影与滤镜 | `boxShadow`、`filter`、`backdropFilter` |
| 裁剪与蒙版 | `clipPath`、`mask`、`maskImage`、`maskSize`、`maskPosition`、`maskRepeat`、`maskMode`、`maskOrigin`、`maskClip`、`maskComposite` |
| 自定义属性 | `--*`，值按字符串输出，可在场景 CSS 和其他节点的 `var(--*)` 中引用 |

## 6. 源码引用

CSS、SVG、Canvas 的源码保存在包内文件，场景只保存引用：

```json
{
  "path": "nodes/example.svg",
  "sha256": "..."
}
```

规则：

- 路径必须位于 `nodes/`；
- CSS、SVG、Canvas 扩展名必须与引用类型匹配；
- `nodes/` 中禁止 `.html`；
- 文件必须存在；
- 哈希必须一致；
- 源码大小受包限制约束。

SDK 可以接收内联字符串，但导出时必须落为包内文件。

## 7. 校验规则

### 7.1 结构校验

- 顶层字段和类型正确；
- 根节点是 group；
- 节点 ID 唯一；
- 子节点只能出现在 group；
- 树无循环；
- 所有资源引用存在；
- 所有源码引用存在；
- 路径合法。

### 7.2 数值校验

- frame 数值有限；
- width、height 非负；
- opacity 在 `0..1`；
- rotation 在 `-360..360`；
- 画布宽高为正整数。

### 7.3 内容校验

- 场景不包含 HTML 输入节点；
- SVG 禁止脚本、事件和外部引用；
- CSS 禁止远程 URL、`@import`、动画和非空 `content`；
- Canvas 源码只允许在 canvas 节点引用；
- 文本引用的字体必须存在；
- 字体应覆盖文字全部字符，缺字必须报告。

### 7.4 限制校验

第一阶段默认限制：

- 节点最大数量：10,000；
- group 最大深度：32；
- 单个源码文件：2 MB；
- 单个文本节点：100,000 字符；
- 单个 Canvas 脚本：2 MB；
- 单个图片：64 MB；
- 单个字体：64 MB。

限制由 Schema 和包读取器共同执行。

## 8. 修改语义

所有修改通过 `core/scene` 操作完成。每次操作：

1. 校验输入；
2. 生成新场景状态；
3. 递增 revision；
4. 记录操作日志；
5. 返回差异和诊断。

禁止直接替换整个 `scene.json`，除非使用显式导入操作。

## 9. 示例

最小完整示例见：

- `docs/examples/minimal-scene.json`

该示例展示图片、SVG、CSS 样式表、Canvas 2D、结构化 `box` 和文字节点。
