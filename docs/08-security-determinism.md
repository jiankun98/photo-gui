# 安全与确定性

## 1. 威胁模型

设计文件是不可信输入。

攻击面包括：

- ZIP 容器（路径穿越、ZIP bomb、符号链接）；
- `scene.json`（超大、超深、循环、数值异常）；
- CSS（远程 URL、`@import`、动画、非空 `content`）；
- SVG（脚本、事件属性、foreignObject、外部引用）；
- Canvas 脚本（网络、时间、DOM、随机数、定时器）；
- 字体和图片（伪造 MIME、超大文件、畸形解码）；
- 编译 HTML（外部引用、绝对路径、凭据泄漏）。

基本原则：**失败即停止（fail closed）**，不静默降级。

## 2. 信任边界

```text
可信：core（scene / compiler / renderer / package）与 agent 自身代码
不可信：scene.json、CSS、SVG、Canvas 脚本、字体、图片、manifest
隔离执行：编译 HTML 在独立 Chromium context 中运行
不执行：web / client 中的任何包内代码
```

任何跨越边界的输入都必须先校验再使用。

## 3. 渲染隔离

渲染浏览器必须：

- 使用独立 browser context，不复用用户 profile；
- 禁止 HTTP/HTTPS、WebSocket、DNS；
- 禁止下载；
- 禁止弹窗、权限请求和剪贴板访问；
- 不注入宿主 Cookie、localStorage、扩展；
- 只允许读取本次构建目录；
- 固定 viewport、deviceScaleFactor、locale、timezone、colorScheme、reducedMotion；
- 固定 Chromium 版本并写入报告。

实现建议：

- 使用 `context.route('**', route => route.abort())` 拦截所有非本地请求；
- 使用 CDP `Network.emulateNetworkConditions` 关闭网络；
- 监听 `pageerror`、`console`、`requestfailed` 并写入报告；
- 渲染结束后立即关闭 context。

## 4. 源码静态检查

### 4.1 CSS

拒绝：

- `@import`
- 远程 `url()`（只允许包内相对路径）
- `@keyframes`、`animation`、`transition`
- `position: fixed`
- 非空文字 `content`
- `@font-face` 中的远程源（字体只来自 `assets/fonts/`）

### 4.2 SVG

拒绝：

- `<script>`
- `on*` 事件属性
- `<animate>`、`<animateTransform>`、`<set>`、`<animateMotion>`
- `<foreignObject>`
- 外部 `href` / `xlink:href`
- CSS animation / transition
- `style` 中的远程 `url()`

### 4.3 Canvas 脚本

AST 层面拒绝：

- `Math.random`、`Date.now`、`performance.now`
- `fetch`、`XMLHttpRequest`、`WebSocket`、`EventSource`
- 动态 `import()`
- `setTimeout`、`setInterval`、`requestAnimationFrame`
- `document`、`window`、`globalThis`、`self`
- `localStorage`、`sessionStorage`、`indexedDB`、`navigator.sendBeacon`
- `Worker`、`SharedWorker`

运行时仍然使用受限环境执行，AST 检查不替代隔离。

### 4.4 结构化节点

- 场景不允许任何 HTML 输入节点；
- `nodes/` 中出现 `.html` 直接拒绝；
- 文本只能来自 `text` 节点；
- `box` 不接受内容；
- 节点 `style` 只接受 CSS 声明映射：键必须匹配 CSS 属性名或 `--*`，值只能是字符串或有限数字；拒绝声明注入字符、`!important`、`expression(`、`javascript:`、远程/绝对/`data:` `url()` 以及与结构字段冲突的几何、布局、变换、合成和动态属性；
- `style` 中的包内 `url()` 必须指向 `assets/images/` 中已注册文件，导出独立 HTML 时重写为内联数据，不产生外部请求。

## 5. 包安全

导入和打包都必须执行：

- ZIP 条目数、总解压大小、单文件大小、压缩比限制；
- 拒绝绝对路径、`..`、反斜杠、空路径段、重复路径、大小写冲突；
- 拒绝符号链接和设备文件；
- 扩展名白名单；
- `nodes/` 禁止 `.html`；
- `.js` 只能被 `canvas` 节点引用；
- `.css` 只能被顶层 `styles` 引用；
- `.svg` 只能被 `svg` 节点引用；
- 逐文件 SHA-256 校验；
- 版本检查，未知主版本拒绝。

超过限制或疑似 ZIP bomb 时立即停止解压，不尝试“读一部分”。

## 6. 人侧安全（`web` 与 `client`）

`web`：

- 不执行包内脚本；
- 不加载 `compiled/index.html`；
- 不把 SVG 源码插入 DOM；
- 文本一律按纯文本渲染；
- 不发起网络请求；
- 不上传文件；
- 校验失败不显示预览；
- 只依赖 `core/schema` 与 `core/package/browser`，不引入 Node 模块和渲染器。

`client`：

- 继承 `web` 的全部约束；
- 本地文件访问只限用户显式选择的文件；
- 不因桌面形态引入额外执行能力；
- 不上传文件。

`cg preview` 打开的预览属于派生产物：只读、不可回读、不修改工作区、不生成设计文件。

## 7. 资源与隐私

- 不得在场景、manifest、报告或日志中记录 API key、token、Cookie；
- `provenance` 只记录工具、版本和任务 ID，不记录凭据；
- 渲染报告记录路径和哈希，不记录资源内容；
- 字体和图片的 `license`、`source` 必填，但不要求包含个人信息；
- 独立 HTML 导出不得包含宿主绝对路径。

## 8. 确定性清单

禁止：

| 类别 | 禁止内容 |
|---|---|
| 时间 | `Date.now()`、`performance.now()`、系统时间依赖 |
| 随机 | 未固定种子的随机数 |
| 网络 | 任何远程请求、DNS、CDN |
| 环境 | 系统字体静默回退、宿主 CSS、宿主脚本 |
| 动画 | CSS/SVG 动画、transition、rAF |
| 状态 | 依赖上一次渲染结果、缓存污染 |
| 布局 | 响应式断点、滚动条、视口变化 |

必须：

- Canvas 使用固定 seed 的 `mulberry32`；
- 渲染前等待字体、图片、SVG、Canvas 全部 ready；
- 截图使用固定 clip；
- 报告记录 Chromium、编译器和渲染器版本。

## 9. 复现要求

同一环境（同一 Chromium、同一编译器、同一渲染器、同一资源）重复渲染必须得到相同 PNG 哈希。

跨 Chromium 或 GPU 版本不承诺逐像素一致，但必须：

- 记录版本；
- 在报告中标记差异；
- 不把跨版本一致作为第一阶段验收条件。

## 10. 失败策略

- 校验失败：返回结构化错误，不导出；
- 编译失败：返回阶段和节点，不渲染；
- 渲染失败：不截图，不生成包；
- 包校验失败：删除临时产物，不交付；
- 人侧校验失败：显示错误页，不显示预览；
- 导入工作区失败：不创建工作区，不留半成品目录。

任何“看似成功但内容缺失”的结果都视为缺陷。
