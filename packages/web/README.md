# @canvas-gui/web

浏览器中的设计文件工作台。可以查看 `.cgpkg`、PSD/PSB、Sketch 和 Figma 桥接 JSON，检查图层与资源，进行轻量调整。

```bash
pnpm web:dev
```

在终端显示的地址打开页面，点击打开文件或直接拖入文件。切换预览和结构拆解，选中图层后调整位置、尺寸、颜色或透明度。工具栏可撤销、重做并导出 `.cgpkg`、PNG 或 HTML。

包内 `preview.png` 可能是编辑前的画面。切换到结构拆解查看当前内容，或使用“导出 PNG”重新渲染。导入设计文件时也可查看降级报告。

```bash
pnpm web:typecheck
pnpm web:build
pnpm web:preview
```

首屏只加载文件选择界面。选择文件后加载编辑器、校验器和对应的格式导入模块，渲染导出时再加载 snapdom。打开失败时保留上一份文件的编辑会话。

先执行 `pnpm build` 和 `pnpm web:build`，再用 `pnpm web:verify` 启动本地回环服务器和无头浏览器。脚本检查首屏实际请求的 JS 总量低于 300 kB，单个 JS 文件不超过 500 kB，并验证按需加载、PSD/PSB、Sketch、Figma JSON、撤销与重做、损坏输入、PNG 像素和 CGPKG 重开结果。可用 `node scripts/verify-web.mjs path/to/local.psd` 追加本地文件打开检查。
