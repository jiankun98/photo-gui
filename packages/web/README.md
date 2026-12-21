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
