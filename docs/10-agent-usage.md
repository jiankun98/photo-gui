# canvas-gui 使用说明（给智能体）

这份文档面向**第一次使用 canvas-gui 作图的智能体**。目标是让你在读完一遍后，就能独立完成「从 0 写场景 → 校验 → 出图 → 交付」的全过程，并且避开已知的坑。

规格细节见 [05-agent-api.md](05-agent-api.md)、[03-scene-format.md](03-scene-format.md)、[06-render-pipeline.md](06-render-pipeline.md)；本文只讲怎么用。

---

## 1. 心智模型（先读这三条）

1. **场景（scene）是唯一真相**。你写的是结构化的场景 JSON，不是 HTML。
2. **HTML 和 PNG 都只是编译产物**，永远不要手写 HTML，也不要把 HTML 当输入。导入入口只有 `.cgpkg`。
3. **一切都会先校验再渲染**。校验不过就不会出图，报错带错误码和修复建议——照着改，不要绕过。

节点只有六类：`group` / `box` / `text` / `image` / `svg` / `canvas`。文字必须是独立的 `text` 节点（CSS 不能凭空生成文字），HTML 节点被明令禁止。

---

## 2. 环境准备

```bash
pnpm install          # 安装 workspace 依赖
npx tsc -b            # 构建 core → widget → agent（必须先构建，产物在 dist/）
```

**渲染需要 Chromium，且必须显式指定**，否则 `render` 会返回 `ok: false`（不抛异常）：

```bash
export CG_CHROMIUM_EXECUTABLE="C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
```

MCP 与 SDK 的 `render` 只认这个环境变量；CLI 额外支持 `--chromium <file>`。**每次 `render` / `export` 后都要检查 `ok`**，不要只看有没有抛错。

三个可执行入口：

| 入口 | 命令 | 什么时候用 |
|---|---|---|
| **MCP** | `cg-mcp`（`node packages/agent/dist/mcp/main.js`） | **推荐**。你在对话里直接调工具 |
| **SDK** | `import { createProject } from '@canvas-gui/agent/sdk'` | 写脚本、批量生成、复杂编排 |
| **CLI** | `cg`（`node packages/agent/dist/cli/main.js`） | 批处理、跨语言调用；输出 JSON，退出码 0/1/2 |

---

## 3. 最短路径：从 0 到一张 PNG

完整可运行版本见 [`tests/examples/make-from-scratch.mjs`](../tests/examples/make-from-scratch.mjs)（12 节点、含 SVG 与 Canvas，实测出图且两次渲染哈希一致）。骨架如下：

```ts
import { createProject } from '@canvas-gui/agent/sdk';

const project = await createProject({
  directory: './workspace',
  canvas: { width: 1200, height: 900, background: '#0d1b2a' },
  meta: { title: '标题' },
  tokens: { '--ink': '#f4f1ea', '--accent': '#e07a5f' }
});

// 1) 字体必须先注册，text 节点才能引用
await project.addFont({
  id: 'font-cjk',
  file: './XinGothic-W4S.ttf',
  family: 'XinGothic W4S',
  weight: 400,
  style: 'normal',
  license: 'user-supplied'
});

// 2) 装饰用 box，全部视觉走 style
await project.addBox({
  id: 'card',
  frame: { x: 72, y: 96, width: 1056, height: 708 },
  style: {
    background: 'linear-gradient(160deg, rgba(255,255,255,0.09), rgba(255,255,255,0.02))',
    border: '1px solid rgba(255,255,255,0.16)',
    borderRadius: '28px',
    boxShadow: '0 40px 90px rgba(0,0,0,0.45)'
  }
});

// 3) 文字用 text，fontAsset 必填
await project.addText({
  id: 'title',
  frame: { x: 610, y: 244, width: 480, height: 150 },
  text: '智能体写场景，\n渲染器出图。',
  fontAsset: 'font-cjk',
  style: { fontSize: 52, lineHeight: '66px', color: '#f4f1ea', fontWeight: 700, whiteSpace: 'pre-wrap' }
});

// 4) 校验 → 渲染 → 交付（每一步都要看 ok）
const validation = await project.validate();
if (!validation.ok) throw new Error(validation.errors[0].message);

const rendered = await project.render({ output: './out.png', report: './report.json' });
if (!rendered.ok) throw new Error(rendered.errors[0]?.message ?? '渲染失败');

const packed = await project.exportPackage('./design.cgpkg');
if (!packed.ok) throw new Error(packed.errors[0]?.message ?? '打包失败');
```

用 MCP 时把上面每一步换成工具调用：

```
cg_project_create → cg_asset_add → cg_node_add ×N → cg_validate → cg_render → cg_export_package
```

**`cg_render` 传 `includeImage: true` 会把 PNG 直接内联返回**，你可以真的看到出图结果再决定要不要改——比只看 `sha256` 有用得多。

**开工前先调一次 `cg_component_catalog`**：它返回六类组件的全部参数（公共字段 / 结构字段 / style 参数）、默认值和示例。不确定参数名就查它，不要猜。

---

## 4. 场景模型速查

### 4.1 画布与根

- `canvas` 决定输出尺寸，`deviceScaleFactor` 固定为 1。
- `root` 是 group，**它的 frame 必须等于画布且位于 0,0**，改它必然被校验拒绝。
- 节点完全落在画布外会得到 `SCENE_NODE_OUT_OF_CANVAS` 警告（不阻断渲染）。

### 4.2 frame

`frame = { x, y, width, height }`，**相对父节点的内容框**。父节点的 `padding` 和 `border` 会把内容框往里缩，所以子节点坐标要自己算进去。宽度高度不能为负。

### 4.3 六类节点的结构字段

| 类型 | 必填结构字段 | 说明 |
|---|---|---|
| `group` | — | 唯一能带 `children` 的类型 |
| `box` | — | 纯装饰容器：背景、边框、阴影、圆角、滤镜 |
| `text` | `text`、`fontAsset` | `fontAsset` 必须指向已注册字体；排版全走 `style` |
| `image` | `asset` | `asset` 必须指向已注册图片；`fit` / `position` 控制适配 |
| `svg` | `source` | 源码写在 `nodes/*.svg`；`fit` 控制适配 |
| `canvas` | `source`、`seed` | 源码写在 `nodes/*.js`；见 §6 |

公共字段（所有节点）：`id`（`[A-Za-z0-9_-]+`，全局唯一）、`frame`、`name`、`classes`、`visible`、`locked`、`opacity`（0..1）、`blendMode`、`rotation`（±360）、`transformOrigin`、`clip`、`style`。

### 4.4 style：开放集合，但有三条硬规则

`style` 是**开放的 CSS 声明表**，不是白名单——除了下面这些，任何合法 CSS 都能写。键用 camelCase（`fontSize`）或 `--*` 自定义属性。

**规则一：几何与变换归结构字段，写进 style 会被拒收。**
拒收属性：`position` `top` `right` `bottom` `left` `width` `height` `display` `float` `clear` `order` `z-index` `translate` `rotate` `scale` `opacity` `mix-blend-mode` `content` `content-visibility` `behavior` `-moz-binding` `vertical-align` `object-fit` `object-position`。
拒收前缀：`inset` `min-` `max-` `flex` `grid` `gap` `row-gap` `column` `align` `justify` `place` `transform` `animation` `transition`。
→ 位置尺寸用 `frame`，透明度用 `opacity`，旋转用 `rotation`，图片适配用 `fit`。

**规则二：数字默认编译成 `px`。**
`fontSize: 52` → `font-size:52px`。以下属性保持无单位：`font-weight` `line-height` `opacity` `z-index` `zoom` `order` `flex` `flex-grow` `flex-shrink` `column-count` `orphans` `widows` `aspect-ratio` `tab-size` `font-size-adjust` `stroke-miterlimit` `stroke-opacity` `fill-opacity` `flood-opacity` `stop-opacity` `-webkit-line-clamp` `line-clamp`。
→ 想要别的单位（`%`、`calc()`、`clamp()`）就写成字符串：`lineHeight: '1.6'`、`width` 类同理。

**规则三：值里不能有会逃逸声明的东西。**
禁字符：`;` `{` `}` `@` `<` `>` `\`；禁词：`!important` `expression(` `javascript:` `vbscript:` `data:`。
`url()` 只能指向包内相对路径或 `#fragment`，且图片必须已在 `assets.images` 注册。

`style.verticalAlign`（`top` / `center` / `bottom`）是**文字节点专属**的布局参数，不是原生 CSS `vertical-align`。

### 4.5 tokens、样式表、资源

- `tokens.cssVariables`：定义 `--*` 变量，在场景 CSS 和节点 style 里引用。
- `scene.styles`：场景级 CSS（写在 `nodes/*.css`），可以覆盖节点生成的规则。禁止 `@import`、动画、过渡、`position:fixed`、远程 `url()`、用 `content` 造字。
- 资源必须**先注册再引用**：`addFont` / `addImageAsset` 会把文件拷进 `assets/` 并算好哈希。

---

## 5. 必知坑清单（踩过的）

### 5.1 文本里的 `\n` 默认不换行 ⚠️

`text` 节点的 `whiteSpace` 默认是 `normal`，**换行符会被折叠**，文字按框宽自然折行。写多行文案必须显式声明：

```ts
style: { whiteSpace: 'pre-wrap' }
```

不声明不会报错，只会排版走样——这是最容易 unnoticed 的坑。

### 5.2 `data:` 的作用域分两种

- **节点 `style` 里禁用 `data:`**（ADR 0009）。
- **场景 CSS 和 SVG 的 `<style>` / `style` 属性里允许 `data:image/*`**，只禁远程地址。

要内嵌小图（斜条纹、噪点）就写在 SVG 里，别放节点 style。

### 5.3 SVG 必须是静态自包含的

禁用元素：`script` `foreignObject` `animate` `animateTransform` `animateMotion` `set` `handler`。
禁用 `on*` 事件属性。`href` / `xlink:href` 不能指向远程地址。

### 5.4 Canvas 脚本不能碰环境

见 §6。

### 5.5 尺寸上限

节点 10,000 个、分组嵌套 32 层、单份源码 2 MiB、单段文本 100,000 字符、图片 64 MiB、字体 64 MiB、包内条目 5,000 个。

---

## 6. Canvas 2D 协议

源码写在 `nodes/<id>.js`，**必须调用一次 `CG.registerCanvas`，且 id 字符串字面量必须等于节点 id**：

```js
CG.registerCanvas('grain', async (env) => {
  const { ctx, width, height, rng } = env;
  ctx.clearRect(0, 0, width, height);
  for (let i = 0; i < 260; i += 1) {
    ctx.globalAlpha = 0.15 + rng() * 0.45;   // 用 env.rng，不要用 Math.random
    ctx.beginPath();
    ctx.arc(rng() * width, rng() * height, 1 + rng() * 2, 0, Math.PI * 2);
    ctx.fill();
  }
});
```

`env` 提供：`id` `canvas` `ctx` `width` `height` `deviceScaleFactor` `seed` `rng`（mulberry32 固定种子）`params` `time`（恒为 0）`assets.hasImage/getImage` `report.warn`。

**禁用**：`document` `window` `globalThis` `self` `fetch` `XMLHttpRequest` `WebSocket` `EventSource` `localStorage` `sessionStorage` `indexedDB` `setTimeout` `setInterval` `requestAnimationFrame` `Worker` `SharedWorker`、`Math.random` `Date.now` `performance.now` `navigator.sendBeacon`、动态 `import()`。

这是确定性渲染的保证：同一个 `seed` 必须画出同一张图。

---

## 7. SVG 可移动项：给人留的编辑入口

在 SVG 元素上加 `data-cg-item="<id>"`（可选 `data-cg-kind="<语义名>"`），这个元素就成为**人可在 web 编辑器里拖拽和改色的可移动项**；其余元素是背景，不进解析树、不可编辑。

```xml
<g data-cg-item="sun" data-cg-kind="sun">
  <circle cx="300" cy="128" r="38" fill="#e07a5f"/>
</g>
```

规则：id 在同一个 SVG 内唯一、不能为空、不能放在 `<defs>` 里（那里的元素不会被绘制）。生成期就把「哪些能让人动」定好——这是人机分工的约定。

---

## 8. 标准循环

```
写场景 → validate → render → （看图 / inspect）→ 改 → export
```

- **`validate`**：先跑它，错误码 + 建议直接告诉你怎么改。
- **`render`**：编译成 HTML 后在隔离的 Chromium 里截图。外部请求全部拦截，页面报错就不出图。**返回 `ok: false` 时不会抛异常**，一定要看 `ok` 和 `errors`。
- **`inspect`**：读真实渲染状态（节点矩形、字体是否真的加载、图片是否解码成功）。**看图不理想时先 inspect**，它能告诉你是不是字体没加载或图片缺失。
- **确定性**：同一份场景两次渲染的 PNG sha256 必须一致。不一致说明脚本用了非确定性来源。

`cg preview --project <dir>` 能在浏览器里打开预览，但预览是派生产物，不是设计文件。

---

## 9. 常见错误码

| 错误码 | 含义 | 怎么改 |
|---|---|---|
| `SCENE_ROOT_FRAME_INVALID` | 根 frame 不等于画布 | 根固定 `{x:0,y:0,width:画布宽,height:画布高}` |
| `SCENE_FONT_NOT_FOUND` | text 引用了未注册字体 | 先 `addFont` 再引用 |
| `SCENE_IMAGE_NOT_FOUND` | image 引用了未注册图片 | 先 `addImageAsset` 再引用 |
| `SCENE_SOURCE_NOT_FOUND` | svg/canvas 源码文件缺失 | 用 `addSvg` / `addCanvas` 或 `setNodeSource` 写入 |
| `STYLE_PROPERTY_REJECTED` | style 里写了被拒收的属性 | 改用结构字段（见 §4.4 规则一） |
| `STYLE_VALUE_UNSAFE` | style 值含非法字符或词 | 去掉 `;` `{}` `<>` `\` `!important` 等 |
| `STYLE_URL_FORBIDDEN` / `STYLE_URL_UNKNOWN_ASSET` | `url()` 指向非法或未注册目标 | 只能用包内相对路径或 `#fragment`，图片要先注册 |
| `SOURCE_SVG_PARSE_ERROR` | SVG 不是合法 XML | 标签必须闭合、单一 `<svg>` 根 |
| `SOURCE_SVG_ELEMENT_FORBIDDEN` | SVG 含脚本/动画/foreignObject | 去掉该元素 |
| `SOURCE_SVG_ITEM_ID_DUPLICATE` | `data-cg-item` 重复 | 同一 SVG 内 id 唯一 |
| `SOURCE_CANVAS_NOT_REGISTERED` / `SOURCE_CANVAS_ID_MISMATCH` | 脚本没注册或 id 不匹配 | 调一次 `CG.registerCanvas('<节点id>', fn)` |
| `SOURCE_CANVAS_API_FORBIDDEN` | 脚本用了被禁 API | 用 `env.rng` / `env.time` 替代 |
| `SOURCE_CSS_ANIMATION_FORBIDDEN` | CSS 含动画/过渡 | 只渲染静态单帧 |
| `PACKAGE_SOURCE_HASH_MISMATCH` | 源码哈希与场景引用不符 | 通过 SDK 写源码，别手改文件 |

---

## 10. 交付

```ts
await project.exportPng('./design.png');            // 目标尺寸 PNG
await project.exportHtml('./design.html');          // 独立 HTML（资源内联）
await project.exportPackage('./design.cgpkg');      // 唯一可再导入的设计文件
```

**`.cgpkg` 是交付给人的正式产物**，人可以在 web 编辑器里继续做这些事：

- 拖拽移动节点与 SVG 可移动项
- 改节点几何（x / y / width / height）、透明度、`backgroundColor` / `color`
- 改 SVG 可移动项的 `opacity` / `fill` / `stroke`
- 点选背景元素，把它补成可移动项
- 撤销 / 重做，然后重新导出 `.cgpkg` 或 PNG

旋转、圆角、阴影这类更专业的效果人侧不做，由你（智能体）在场景里写好，或交给专业设计工具。

---

## 11. 文档索引

| 文档 | 内容 |
|---|---|
| [03-scene-format.md](03-scene-format.md) | 场景格式全貌、style 规则、错误码 |
| [04-package-format.md](04-package-format.md) | `.cgpkg` 结构与校验 |
| [05-agent-api.md](05-agent-api.md) | SDK / MCP / CLI 完整接口 |
| [06-render-pipeline.md](06-render-pipeline.md) | 编译与隔离渲染 |
| [08-security-determinism.md](08-security-determinism.md) | 安全边界与确定性 |
| [decisions/0009-…md](decisions/0009-widget-package-and-full-css-style.md) | `style` 开放集合的由来 |
| [decisions/0002-…md](decisions/0002-html-is-output-only.md) | 为什么 HTML 只能是产物 |
