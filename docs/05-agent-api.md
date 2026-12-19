# 智能体接口

## 1. 目标

本文件描述 `agent` 包对外暴露的接口。`agent` 只做编排和协议适配：组件参数、默认值与节点构建来自 `widget`，场景语义、编译、渲染和包读写全部来自 `core`。`agent` 不复制组件定义或场景逻辑。

智能体通过稳定、结构化、可诊断的接口完成设计，不直接操作编译 HTML、浏览器 DOM 或 ZIP 文件。

第一阶段提供：

- Node SDK：完整本地能力；
- MCP Server：智能体工具调用；
- CLI：批处理和跨语言调用。

Python 第一阶段通过 CLI 或 MCP 使用核心能力，不单独实现渲染器。

智能体有两条入口：

1. 从 0 创建项目；
2. 导入已有 `.cgpkg`，在包内容基础上继续编辑。

两条入口进入同一套工作区模型，后续操作完全一致。

## 2. 工作区模型

智能体操作一个项目工作目录：

```text
workspace/
├── scene.json
├── assets/
│   ├── fonts/
│   └── images/
├── nodes/
├── build/
│   ├── index.html
│   ├── preview.png
│   └── render-report.json
└── exports/
    ├── design.png
    ├── design.html
    └── design.cgpkg
```

工作区是编辑过程使用的目录；`exports/` 是只读交付物，其中 `.cgpkg` 是唯一可导入的设计文件。

## 3. Node SDK

### 3.1 创建项目

```ts
const project = await createProject({
  directory: './workspace',
  canvas: {
    width: 1242,
    height: 1660,
    background: '#f5f1e8'
  },
  meta: {
    title: '冬至案例图'
  }
});
```

### 3.2 导入设计文件

```ts
const project = await openPackage({
  file: './design.cgpkg',
  directory: './workspace'
});
```

导入必须：

- 先执行完整包校验（版本、路径、哈希、限制）；
- 无损解包场景、字体、图片和源码到工作区；
- 保留节点 ID、revision 从原值继续递增；
- 保留 `provenance` 并追加导入记录；
- 校验失败时不创建工作区。

导入后的工作区与从 0 创建的工作区没有区别，可以继续执行全部编辑操作。

### 3.3 添加结构化节点

```ts
project.addImage({
  id: 'background',
  asset: 'bg-main',
  frame: { x: 0, y: 0, width: 1242, height: 1660 },
  fit: 'cover'
});

project.addText({
  id: 'hero-title',
  text: '冬至',
  fontAsset: 'font-main',
  frame: { x: 120, y: 300, width: 900, height: 220 },
  style: {
    fontFamily: '"CG Font font-main", "Example Display", serif',
    fontSize: 180,
    fontWeight: 700,
    lineHeight: 1.1,
    letterSpacing: 4,
    color: '#1d1a16',
    textShadow: '0 6px 24px rgba(0, 0, 0, 0.35)',
    textDecorationLine: 'underline',
    textDecorationColor: '#b5432f',
    textDecorationThickness: 6,
    textUnderlineOffset: 12
  }
});

project.addBox({
  id: 'info-panel',
  classes: ['panel'],
  frame: { x: 120, y: 1180, width: 1000, height: 260 },
  style: {
    background: 'linear-gradient(135deg, #fff8e8, #f5e6c8)',
    border: '1px solid rgba(29, 26, 22, 0.18)',
    borderRadius: 28,
    boxShadow: '0 20px 48px rgba(29, 26, 22, 0.16)'
  }
});
```

`addText` / `addBox` / `addGroup` / `addImage` / `addSvg` / `addCanvas` 的输入参数由 `widget` 的组件定义提供：公共字段（`frame`、`opacity`、`rotation`、`clip`、`classes` 等）、组件结构字段（`text`、`fontAsset`、`asset`、`fit`、`source`、`seed`、`params` 等）和完整 CSS `style` 映射。SDK 补齐默认值并把文字 `fontFamily` 绑定到 `CG Font <fontAsset>` 后，再交给 `core/scene` 修改场景。完整参数表见 `03-scene-format.md` 与 ADR 0009。

### 3.4 添加 CSS、SVG 和 Canvas 源码

```ts
project.addSvg({
  id: 'ornament',
  frame: { x: 760, y: 120, width: 360, height: 360 },
  source: '<svg viewBox="0 0 100 100">...</svg>'
});

project.addStylesheet({
  id: 'main-style',
  source: '[data-cg-id="info-panel"] { border: 1px solid #1d1a16; }'
});

project.addCanvas({
  id: 'paper-texture',
  renderer: 'canvas2d',
  frame: { x: 0, y: 0, width: 1242, height: 1660 },
  seed: 20261219,
  params: { grain: 0.08 },
  source: `CG.registerCanvas('paper-texture', async ({ ctx, width, height, rng, params }) => { ... });`
});
```

SDK 接收内联 CSS、SVG 和 Canvas 源码，保存工作区时写入 `nodes/` 并在 `scene.json` 中记录路径和哈希。SDK 不接受 HTML 源码。

### 3.5 修改节点

```ts
project.updateNode('hero-title', {
  frame: { x: 140, y: 320, width: 900, height: 220 },
  opacity: 0.96
});

project.setStyle('hero-title', {
  fontSize: 172,
  color: '#221d18',
  textDecorationLine: 'underline line-through',
  textShadow: '0 4px 18px rgba(0, 0, 0, 0.4)'
});

project.reorder('hero-title', { parentId: 'root', index: 3 });
project.group(['ornament', 'hero-title'], { id: 'hero-group' });
project.removeNode('paper-texture');
```

所有修改必须通过操作接口，不允许 SDK 暴露任意 JSON 路径写入。

### 3.6 资源

```ts
await project.addFont({
  id: 'font-main',
  file: './fonts/main.woff2',
  family: 'Example Display',
  weight: 400,
  style: 'normal',
  license: 'user-supplied'
});

await project.addImageAsset({
  id: 'bg-main',
  file: './images/background.png',
  license: 'user-supplied'
});
```

资源注册必须复制到工作区、计算哈希、识别 MIME 和尺寸，并验证引用。

### 3.7 校验、渲染和导出

```ts
const validation = await project.validate();
if (!validation.ok) throw validation.error;

const render = await project.render({
  output: './build/preview.png',
  report: './build/render-report.json'
});

const png = await project.exportPng({
  output: './exports/design.png'
});

const html = await project.exportHtml({
  output: './exports/design.html',
  standalone: true
});

const pkg = await project.exportPackage({
  output: './exports/design.cgpkg'
});
```

`exportHtml` 生成自包含只读 HTML，不能重新导入项目。`exportPng` 输出最终 PNG。`exportPackage` 必须先执行完整校验和渲染，再写包并重新读取验证。

## 4. 操作结果

成功结果：

```json
{
  "ok": true,
  "revision": 12,
  "changed": [
    {
      "op": "node.update",
      "nodeId": "hero-title",
      "before": { "frame": { "x": 120 } },
      "after": { "frame": { "x": 140 } }
    }
  ],
  "warnings": [],
  "data": {}
}
```

失败结果：

```json
{
  "ok": false,
  "revision": 11,
  "error": {
    "code": "SCENE_INVALID_FRAME",
    "message": "Node frame exceeds the canvas",
    "nodeId": "hero-title",
    "path": "$.root.children[3].frame",
    "stage": "scene.update",
    "suggestion": "Move or resize the node before rendering"
  }
}
```

## 5. 并发与修订

每个修改操作支持：

```ts
project.updateNode(id, patch, { expectedRevision: 11 });
```

如果当前 revision 不匹配，返回 `SCENE_REVISION_CONFLICT`，不覆盖新状态。

MCP Server 为每个项目维护操作锁。同一项目同一时刻只允许一个写操作；只读查询可以并发。

## 6. MCP 工具

### 6.1 项目

- `cg_project_create`：从 0 创建工作区；
- `cg_project_import`：从 `.cgpkg` 导入为工作区；
- `cg_project_open`：打开已有工作区目录；
- `cg_project_info`
- `cg_project_close`

### 6.2 场景读取

- `cg_scene_get`：返回场景摘要，不默认返回源码全文；
- `cg_scene_query`：按 ID、类型、名称、可见性、frame 查询节点；
- `cg_node_get`：返回单个节点及源码引用；
- `cg_source_get`：按需读取 CSS/SVG/Canvas 源码；
- `cg_diff`：比较两个 revision。

### 6.3 场景修改

- `cg_node_add`
- `cg_node_update`
- `cg_node_remove`
- `cg_node_move`
- `cg_node_reorder`
- `cg_node_group`
- `cg_node_ungroup`
- `cg_style_set`
- `cg_tokens_set`
- `cg_stylesheet_set`
- `cg_source_set`
- `cg_asset_add`
- `cg_asset_remove`

### 6.4 校验与输出

- `cg_validate`
- `cg_render`
- `cg_inspect`
- `cg_export_png`
- `cg_export_html`
- `cg_export_package`

## 7. MCP 输入原则

- 使用节点 ID，不使用 CSS selector；
- 使用结构化 frame 和 style，不接受任意 DOM 路径；
- 源码通过专门工具提交，不嵌入其他工具的无关字段；
- 文件路径必须是项目目录内路径；
- 所有工具都带 `projectId` 或工作区句柄；
- 修改工具支持 `expectedRevision`；
- 大型源码和资源通过文件引用，不通过超长 MCP 文本返回。

## 8. `cg_render`

输入：

```json
{
  "projectId": "winter-case",
  "output": "build/preview.png",
  "report": "build/render-report.json",
  "includeImage": true
}
```

输出：

```json
{
  "ok": true,
  "path": "build/preview.png",
  "width": 1242,
  "height": 1660,
  "sha256": "...",
  "warnings": [],
  "reportPath": "build/render-report.json"
}
```

当 MCP 客户端支持图像内容时，`includeImage: true` 同时返回 PNG；否则只返回路径和摘要。

## 9. `cg_inspect`

用于智能体查看真实渲染状态，不修改场景。

返回：

- 节点可见性；
- 实际 DOM 包围盒；
- 计算样式；
- 文本节点实际字体；
- 图片加载状态；
- Canvas 节点执行状态；
- 溢出、裁切和越界；
- 警告和错误。

默认返回摘要。指定节点 ID 时才返回该节点详情，避免上下文膨胀。

## 10. CLI

第一阶段命令：

```text
cg project create
cg project import
cg project open
cg scene get
cg node add
cg node update
cg node remove
cg source set
cg stylesheet set
cg asset add
cg validate
cg render
cg inspect
cg export png
cg export html
cg export package
cg preview
cg diff
```

`cg preview` 面向人和本地调试：校验设计文件或工作区后，用系统浏览器打开只读预览。它不修改工作区，也不产生新的设计文件。

CLI 必须：

- 输出 JSON 到 stdout；
- 诊断输出到 stderr；
- 使用稳定退出码；
- 支持 `--json` 和文件输入；
- 不把密钥或完整资源内容写入日志。

Python 包装层可以通过 `subprocess` 调用 CLI，并生成 Pydantic 模型。

## 11. 智能体完整工作流

```text
cg_project_create  或  cg_project_import
  → cg_asset_add
  → cg_node_add
  → cg_source_set
  → cg_validate
  → cg_render
  → cg_inspect
  → 必要时 cg_node_update
  → 再次 cg_validate / cg_render
  → cg_export_png
  → cg_export_html
  → cg_export_package
```

导入包后的工作流从 `cg_project_import` 开始，后续步骤完全相同。

导出前必须满足：

- 场景校验通过；
- 渲染成功；
- 没有 error；
- 警告已确认或处理；
- 包自检通过。

## 12. 接口不变量

1. 智能体不直接写 `scene.json`。
2. 智能体不提供、不修改 HTML 源码，只导出编译 HTML。
3. 智能体不直接操作浏览器 DOM。
4. 所有修改可追踪到 revision。
5. 所有源码有大小和路径限制。
6. 所有错误可定位到节点或资源。
7. 渲染和导出是显式操作，不隐式发生。
8. MCP、SDK 和 CLI 使用同一核心实现。
9. `agent` 不实现场景语义，只调用 `core`；组件定义、默认值与节点构建只调用 `widget`。
10. 导入 `.cgpkg` 必须无损，导入后可以继续编辑并重新导出。
