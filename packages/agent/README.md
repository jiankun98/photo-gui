# @canvas-gui/agent

通过 Node SDK、CLI 或 MCP 创建、编辑、渲染和导出场景。项目工作区保存场景及其资源。

## SDK

```ts
import { Project } from '@canvas-gui/agent/sdk';

const project = await Project.create({ directory: './demo-project', canvas: { width: 800, height: 600 } });
const result = await project.addBox({
  id: 'card',
  frame: { x: 40, y: 40, width: 320, height: 160 },
  style: { backgroundColor: '#2367dd' }
});
if (!result.ok) throw new Error(result.error.message);
console.log(project.summary());
```

已有工作区用 `Project.open`，已有设计包用 `Project.importPackage`。修改方法默认保存场景，返回值包含版本、变更和警告。`render`、`exportPng` 和 `exportPackage` 需要 Chromium。

## CLI 与 MCP

构建后从仓库根目录运行

```bash
pnpm cg --help
pnpm cg convert --help
pnpm cg scene get --project ./demo-project
pnpm cg export html --project ./demo-project --output ./demo.html
pnpm cg-mcp
```

CLI 默认输出 JSON。MCP 通过标准输入输出连接客户端，入口为 `@canvas-gui/agent/mcp`。格式转换方法也从 SDK 导出。

## Photoshop 排版和 ICC 转换

`cg photoshop` 通过 Windows COM 调用已安装的 Photoshop。此命令需要可交互的桌面会话，默认的 `cg convert` 和浏览器导入不会启动 Photoshop。请先构建项目，以下命令在仓库根目录执行。目标目录须存在，输出必须是新的 `.psd` 文件。

```powershell
node packages/agent/dist/cli/main.js photoshop --layout scripts/fixtures/atlas.layout.json --output Atlas.psd
node packages/agent/dist/cli/main.js photoshop --layout scripts/fixtures/path.layout.json --output Path.psd
node packages/agent/dist/cli/main.js photoshop --input Atlas.psd --profile "Japan Color 2001 Coated" --output Print.psd
node packages/agent/dist/cli/main.js photoshop --input Print.psd --profile "sRGB IEC61966-2.1" --flatten-proof --output Proof.psd
```

### 从 JSON 生成可编辑文字

可参考[综合样稿](../../scripts/fixtures/atlas.layout.json)和[曲线样稿](../../scripts/fixtures/path.layout.json)。JSON 包含画布尺寸、背景和从下到上排列的图层，使用 72 ppi。坐标和尺寸按像素给出，颜色用六位 RGB 十六进制串。新文档使用 Photoshop 的 RGB 工作空间。

- `rect` 为实色矩形。文字层使用 `kind: "text"`、`font`、`size`、`text`、`color`、`x`、`y` 和 `name`。字体必须使用本机已安装字体的 PostScript 名。示例需要 Arial、Noto Sans SC、Tahoma、Bahnschrift。
- `layout.type` 默认为 `point`。区域文字 `paragraph` 指定 `width` 和 `height`，由 Photoshop 自动折行。竖排用 `vertical`，弧形用 `arc` 和 -100 至 100 的 `bend`，开放曲线用 `curve` 和 `knots`。每个平滑锚点给出 `anchor`、`left`、`right` 三对坐标。
- `styles` 按区间覆盖字号、字体、颜色和字距。每段 `end` 是不含结束位置的 UTF-16 下标，换行先统一为一个 CR，末段必须覆盖全文。可指定 `alignment`、`leading` 和以千分之一 em 为单位的 `tracking`。
- 可用 `photoshopLayout.parse(json)` 离线检查输入。样稿在同一台 Windows Photoshop 2026 上实测。字体版本、语言设置、颜色工作空间和 Photoshop 版本都可能影响结果。

### ICC 转换

`--layout` 和 `--input` 二选一。使用 `--input` 时必须指定目标 `--profile`，输入 PSD/PSB 需包含与文档色彩模式相符的 ICC 资源。转换前检查 ICC 头，实际颜色转换由 Photoshop 完成。目标配置文件必须已安装，名称须与 Photoshop 一致。输入只读，处理在临时副本中进行。

- 默认保留分层，检查转换前后的图层和文字层数量。某些混合效果、边缘及超出目标色域的颜色仍可能变化。
- `--flatten-proof` 先合并副本再校色。适用于屏幕外观对照，输出没有独立可编辑文字层。
- `--intent` 支持 `relative`、`perceptual`、`absolute`、`saturation`。默认使用相对比色、开启黑点补偿、关闭抖动。可用 `--no-black-point` 和 `--dither` 调整。

Node SDK 也提供相同入口。

```ts
import { renderPhotoshop } from '@canvas-gui/agent/sdk';

const result = await renderPhotoshop({
  input: './Atlas.psd',
  output: './Adobe.psd',
  conversion: { profile: 'Adobe RGB (1998)', intent: 'relative' }
});
console.log(result.sourceProfile, result.profile, result.textLayers);
```

[高位深编辑和实机复验](../formats/psd/README.md#高位深像素编辑)
