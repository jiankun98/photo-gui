# 编译与渲染管线

## 1. 目标

把结构化场景编译为固定尺寸、确定性、可隔离运行的 HTML，再由 Playwright 截取整页 PNG。

HTML 在本项目中**只是编译产物**：

- 智能体不提供 HTML 源码；
- 场景中没有 HTML 节点；
- 编译器不读取任何输入 HTML；
- 产出的 HTML 只能被导出和审计，不能重新导入。

第一阶段支持：

- 结构化 `group`、`box`、`text` 节点编译为 DOM；
- 场景级 CSS 样式表；
- SVG；
- Canvas 2D；
- 图片；
- 真实字体；
- 静态渲染。

## 2. 管线阶段

```text
scene validate
  → resolve sources/assets
  → compile HTML
  → launch isolated Chromium
  → load compiled document
  → wait for fonts/images/canvas
  → freeze static state
  → capture stage
  → validate output
  → write render report
```

每个阶段失败都必须返回阶段名和关联节点。

编译产物有两条出口：

```text
build/index.html          渲染输入，可写入 .cgpkg 的 compiled/
exports/<name>.html       独立自包含 HTML，只读交付物
exports/<name>.png        最终 PNG
```

## 3. 编译输出

```text
build/
├── index.html
├── runtime.js
├── assets/
├── nodes/
└── render-report.json
```

编译结果必须：

- 固定舞台尺寸；
- `overflow:hidden`；
- 不使用响应式布局；
- 不访问网络；
- 不依赖系统时间；
- 不依赖外部 CDN；
- 字体和图片使用包内路径；
- 暴露统一 ready 状态。

独立 HTML 导出在 `build/` 基础上内联资源，使单个文件可离线打开，但**不具备导入能力**。

## 4. 舞台结构

编译器把场景节点树一对一生成 DOM，不生成任何来源不明的标记：

```html
<div id="cg-stage" data-cg-width="1242" data-cg-height="1660">
  <div id="cg-node-background" data-cg-id="background" data-cg-type="image"></div>
  <div id="cg-node-paper-texture" data-cg-id="paper-texture" data-cg-type="canvas">
    <canvas></canvas>
  </div>
  <div id="cg-node-ornament" data-cg-id="ornament" data-cg-type="svg"></div>
  <div id="cg-node-hero-title" data-cg-id="hero-title" data-cg-type="text">冬至</div>
  <div id="cg-node-info-panel" data-cg-id="info-panel" data-cg-type="box" class="panel"></div>
</div>
```

每个节点包装层负责：

- frame；
- rotation；
- transform origin；
- opacity；
- blend mode；
- clip；
- visibility；
- `data-cg-id` / `data-cg-type`；
- 由节点 `classes` 生成的 class。

`data-cg-type` 的取值集合是固定的：`group`、`box`、`text`、`image`、`svg`、`canvas`。不存在 `html`。

## 5. 基础舞台 CSS

编译器生成等价规则：

```css
html,
body {
  margin: 0;
  padding: 0;
  width: 1242px;
  height: 1660px;
  overflow: hidden;
}

#cg-stage {
  position: relative;
  width: 1242px;
  height: 1660px;
  overflow: hidden;
}

[data-cg-id] {
  position: absolute;
  box-sizing: border-box;
  transform-origin: 50% 50%;
}
```

实际类名由编译器统一管理，不要求智能体手写。

## 6. 结构化节点与场景 CSS

### 6.1 隔离方式

整个舞台挂在一个 Shadow Root 上，场景 CSS 样式表注入该 Shadow Root：

```html
<div id="cg-host">
  #shadow-root
    <style>/* tokens.cssVariables */</style>
    <style>/* styles[0] */</style>
    <style>/* styles[1] */</style>
    <div id="cg-stage" data-cg-width="1242" data-cg-height="1660">
      ...
    </div>
</div>
```

`styles` 数组顺序即层叠顺序。规则：

- CSS 只作用于编译器生成的舞台 DOM；
- 不存在 HTML 输入节点，因此不存在“节点自带 HTML”这种来源；
- 选择目标限于 `[data-cg-id="..."]`、节点 `classes`、编译器固定标签和伪元素；
- 智能体不能通过 CSS 插入标签，只能改变已有节点的外观。

### 6.2 `box` 节点

`box` 编译为无内容 `div`：

- 由编译器创建，内容为空；
- 不接受 HTML 源码、文本或子节点；
- 外观来自节点公共属性和场景 CSS；
- 允许 `::before`、`::after`，但 `content` 只能是空串或纯装饰字符；
- 文字必须由独立 `text` 节点承载。

### 6.3 CSS 变量

`tokens.cssVariables` 注入舞台 Shadow Root 和每个 SVG 节点 Shadow Root。

### 6.4 静态限制

第一阶段禁止：

- `@keyframes`
- `animation`
- `transition`
- 外部 `@import`
- 远程 `url()`
- `position: fixed`
- 非空文字 `content`
- `<script>`、`style` 标签注入以外的任何标记生成

如果源码包含动画声明，校验阶段返回错误，不在渲染时猜测如何冻结。

## 7. SVG 节点

SVG 源码放入节点级 Shadow DOM，避免 `id`、gradient、mask 和 clipPath 冲突。

编译步骤：

1. 解析 SVG；
2. 拒绝脚本、事件属性、foreignObject、动画和外部引用；
3. 注入到节点 Shadow Root；
4. 按 frame 和 `fit` 设置尺寸；
5. 等待 SVG 资源完成。

第一阶段不允许：

- `<script>`
- `on*` 事件属性
- `<animate>`、`<animateTransform>`、`<set>`
- `<foreignObject>`
- 外部 `href`
- CSS animation/transition

## 8. 结构化文字节点

编译为真实 DOM 文本，并设置：

- `data-cg-id`
- `data-cg-text`
- `data-cg-font-asset`
- 字体 family、字号、字重、行高、字距、颜色和书写模式；
- `white-space`；
- 文本对齐。

字体通过包内 `@font-face` 加载。渲染器必须等待 `document.fonts.ready`，并验证文字节点实际使用的字体。

## 9. 图片节点

图片通过包内相对路径加载。编译和渲染阶段记录：

- 请求路径；
- MIME；
- 实际宽高；
- decode 状态；
- 失败原因。

图片必须等待 `decode()` 完成。加载失败时渲染失败，不使用空白占位。

## 10. Canvas 2D 节点

### 10.1 源码协议

Canvas 源码是经典脚本，通过全局 `CG` 注册一个渲染函数：

```js
CG.registerCanvas('paper-texture', async function (env) {
  const { ctx, width, height, rng, params, assets } = env;

  ctx.clearRect(0, 0, width, height);
  // 使用 Canvas 2D API 绘制
});
```

每个文件必须且只能注册一个与节点 ID 相同的 renderer。

### 10.2 `env`

```ts
interface CanvasEnvironment {
  id: string;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  deviceScaleFactor: number;
  seed: number;
  rng: () => number;
  params: Record<string, unknown>;
  time: 0;
  assets: {
    getImage(id: string): Promise<ImageBitmap | HTMLImageElement>;
    hasImage(id: string): boolean;
  };
  report: {
    warn(message: string, details?: Record<string, unknown>): void;
  };
}
```

### 10.3 行为要求

Canvas renderer 必须：

- 只调用一次；
- 完成绘制后 resolve；
- 不在以后继续修改 Canvas；
- 不使用 `Math.random()`、`Date.now()`、`performance.now()`；
- 不使用 `fetch`、XHR、WebSocket、动态 `import()`；
- 不使用 timer 或 `requestAnimationFrame`；
- 不访问 `window`、`document`、storage 或 parent；
- 只通过 `env` 获取上下文、参数、随机数和资源；
- 相同输入产生相同像素。

### 10.4 Canvas 尺寸

Canvas backing store 尺寸为：

```text
frame.width × deviceScaleFactor
frame.height × deviceScaleFactor
```

第一阶段 `deviceScaleFactor = 1`。CSS 尺寸仍等于 frame。

### 10.5 随机数

运行时使用固定 seed 初始化 `mulberry32`。同一个 Canvas 节点每次渲染得到相同随机序列。

### 10.6 资源

Canvas 只能读取场景中已注册的图片资源。运行时在调用 renderer 前完成图片解码，并通过 `env.assets` 提供。

### 10.7 错误

以下情况渲染失败：

- 未注册 renderer；
- 注册 ID 与节点 ID 不一致；
- 注册多个 renderer；
- renderer 抛出异常；
- Promise reject；
- 使用禁止 API；
- 绘制后仍继续修改 Canvas。

错误必须包含节点 ID、源码路径和堆栈摘要。

## 11. 静态源码检查

编译器使用 JavaScript AST 解析 Canvas 源码，至少检查：

- `Math.random`
- `Date.now`
- `performance.now`
- `fetch`
- `XMLHttpRequest`
- `WebSocket`
- `import()`
- `setTimeout`
- `setInterval`
- `requestAnimationFrame`
- `document`
- `window`
- `localStorage`
- `sessionStorage`
- `navigator.sendBeacon`

AST 检查是契约校验，不替代运行时隔离。

## 12. Ready 协议

编译页面暴露：

```js
window.__CG_STATE__ = {
  ready: false,
  fonts: [],
  images: [],
  canvases: [],
  errors: [],
  warnings: []
};

window.__CG_READY__ = Promise<RenderState>;
```

ready 条件：

1. DOM 构建完成；
2. 所有字体 loaded；
3. 所有图片 decoded；
4. 所有 SVG 资源完成；
5. 所有 Canvas renderer resolve；
6. 没有 error。

## 13. Playwright 渲染器

### 13.1 浏览器配置

固定：

- Chromium 版本；
- viewport = 画布尺寸；
- deviceScaleFactor = 1；
- locale = `zh-CN`；
- timezone = `UTC`；
- colorScheme = `light`；
- reducedMotion = `reduce`。

### 13.2 网络

渲染 context 禁止：

- HTTP/HTTPS 请求；
- WebSocket；
- DNS；
- 下载；
- 弹窗；
- 权限请求。

只允许读取本次构建目录。

### 13.3 等待

渲染器等待：

```js
await page.evaluate(() => window.__CG_READY__);
```

随后读取 `__CG_STATE__`。存在 error 时不截图。

### 13.4 截图

使用 stage clip 截取整页合成结果：

```text
x = 0
y = 0
width = canvas.width
height = canvas.height
```

不得使用单个 Canvas 的 `toDataURL()` 代替整页截图，因为 DOM、SVG 和 Canvas 需要共同合成。

### 13.5 输出校验

截图后检查：

- PNG 可解码；
- 宽高等于画布；
- 非全透明，除非场景背景为 transparent；
- 文件大小未异常；
- SHA-256 已记录。

## 14. 字体验证

结构化文字节点使用 CDP 平台字体查询确认实际渲染 family。Canvas 文字无法按 DOM 节点查询，应至少验证：

- 字体已加载；
- `ctx.font` 使用指定 family；
- `ctx.measureText()` 返回有效尺寸；
- renderer 无错误。

Canvas 字体验证不等同于 DOM 字体实证，报告中必须区分。

## 15. 渲染报告

报告包含：

- 场景 revision；
- 编译器和渲染器版本；
- Chromium 版本；
- viewport 和像素比；
- 字体状态；
- 图片状态；
- Canvas 状态；
- 每阶段耗时；
- 警告和错误；
- 输出哈希。

## 16. 确定性要求

禁止：

- 当前时间；
- 未固定随机数；
- 网络；
- 系统字体静默回退；
- 浏览器自动动画；
- 异步竞态；
- 依赖上一次渲染状态。

同一环境重复渲染应得到相同 PNG 哈希。跨 Chromium 或 GPU 版本不承诺逐像素一致，但必须记录版本。
