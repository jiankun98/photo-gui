# canvas-gui

用结构化场景制作、查看和转换设计文件。可以通过命令行或 Node SDK 创建场景，也可以在浏览器中打开设计文件、检查图层并进行轻量调整。

## 开始使用

项目使用 Node.js 20 及以上版本和 pnpm。以下命令在仓库根目录运行。

```bash
pnpm install
pnpm build
pnpm cg --help
```

创建工作区。将下面的内容保存为 `demo-box.json`，即可添加矩形并检查场景。

```json
{
  "id": "hero-box",
  "frame": { "x": 40, "y": 40, "width": 320, "height": 160 },
  "style": { "backgroundColor": "#2367dd", "borderRadius": "12px" }
}
```

```bash
pnpm cg project create --directory ./demo-project --width 800 --height 600 --background "#ffffff"
pnpm cg node add --project ./demo-project --type box --input-file ./demo-box.json
pnpm cg validate --project ./demo-project
```

生成 PNG 或可继续使用的 `.cgpkg` 文件需要 Chromium。使用本机 Chrome 或 Edge 时，可通过 `CG_CHROMIUM_EXECUTABLE` 指定可执行文件路径，也可为渲染命令传入 `--chromium`。

```bash
pnpm cg render --project ./demo-project --output ./demo.png
pnpm cg export package --project ./demo-project --output ./demo.cgpkg
pnpm cg preview --package ./demo.cgpkg
```

## 转换设计文件

```bash
pnpm cg convert --input ./input.psd --to sketch --output ./output/poster.sketch --report ./output/report.json
pnpm cg convert --input ./input.sketch --to psd --output ./output/poster.psd
pnpm cg convert --input ./input.psd --to figma --output ./output/poster.figma.json
```

支持 PSD/PSB、Sketch、Figma 桥接 JSON 和 `.cgpkg` 之间的转换。Figma JSON 可通过 `packages/formats/figma/plugin/manifest.json` 对应的开发插件导入或导出。原生 `.fig` 文件不受支持。

CLI 将可信的 `.cgpkg` 转为 PSD 时，默认使用 Chromium、Chrome 或 Edge 渲染 SVG、Canvas 和复杂 CSS，并为可编辑文字生成像素预览。省略 `--output` 会在输入文件旁写入同名 PSD。

```bash
pnpm cg convert --input ./poster.cgpkg --to psd
```

**默认会执行包内 Canvas 脚本。** 对来源不明的文件，加 `--no-execute-canvas-scripts` 跳过 Canvas，仍渲染 SVG 和文字预览。加 `--no-rasterize` 可关闭全部自动渲染，无需浏览器。请检查报告中的 `unsupported`、`degraded` 和 `warnings`，确认没有遗漏必要图层。其他目标格式仍需显式开启 `--rasterize`，执行 Canvas 还需 `--execute-canvas-scripts`。

PSD/PSB 导出默认从字体资产为可编辑文字生成 Txt2 版本 13，可省略 `--generate-txt2`。支持横排点文字、显式换行（含空行）、左中右与 justify 对齐、常用符号、下划线、删除线、字符串行高（`'24px'`/`'1.4'`/`'120%'` 等），字体资产按 PostScript 名/字重消歧。文档未附字体二进制时，CLI 与 MCP 默认从本机已安装字体读取文件字节补齐 Txt2（CLI 可用 `--no-system-fonts` 关闭；SDK 可传 `resolveFontBytes`）。要使用原来的导出方式，加 `--no-generate-txt2`。在 SDK 的 `convertDesign`、`exportDesign`、`exportPsd` 或 MCP 的 `cg_convert` 中，传入 `generateTextLayout: false` 即可关闭。关闭后文字仍可编辑。

注意 Photoshop 打开 PSD 依赖文字层自带的像素缓存显示文字：若导出时未附带文字预览（`degraded` 含 `text.raster-preview`），虽然文字 0 警告且可编辑，但首次打开需触发一次文字编辑/重排才显示文字像素。从 `.cgpkg` 转出时：
- CLI 默认生成文字预览。若只需文字预览，使用 `--no-rasterize --text-previews`。若希望文字也转成像素图层，使用 `--rasterize-text`，文字将无法作为文本编辑。
- 加 **`--font-package [目录]`** 同时生成配套字体交付目录（`fonts/` 字体文件、`fonts-map.json` 映射清单、`安装说明.md`），自动优先用本机同 PostScript 名的完整字体生成 Txt2 并同源打包，保证交付字体的字形编号与 Txt2 一致。MCP `cg_convert` 对应参数为 `textPreviews`、`fontPackage`/`fontPackageDir`。
- 智能体交付规范详见根目录 [`psd字体与导出规则.md`](./psd字体与导出规则.md)。

包内缺少所需字体、文字样式不支持或排版校验失败时，整份文件自动回退到原来的文字导出方式。查看报告中 `degraded` 的 `text.generated-layout` 可了解原因。打开 PSD 的电脑仍需安装匹配字体。若 Photoshop 提示需要更新版面，可在副本上执行“文字 → 更新所有文字图层”，检查排版后另存。详见 [PSD 包的支持范围和回退说明](packages/formats/psd/README.md) 及 [Photoshop 实测与后处理脚本](后续解决方案评估.md)。

导入的 PSD/PSB 若内容未修改并导出为同类型文件，默认直接返回原始字节，报告中带 `preservedOriginal: true`，蒙版、剪贴、效果、调整层、图像资源和原始位深/色彩模式均保持不变。显式文字排版选项、页/画板筛选、`compositePng` 或 `preserveOriginal: false` 会触发重建。

导入的 PSD v1 8 位 RGB 在修改部分图层（含文字编辑、图层增删/重排）时默认走原生差分：未改层的原始记录、通道（含蒙版/剪贴/效果）与图像资源逐字节保留，报告带 `nativeDelta`。重建路径（如 16/32 位、CMYK、灰度或强制重建）默认保留原始位深与色彩模式（支持分层写入的组合）、图像资源（含分辨率与 ICC 配置）和非空色彩模式数据，并合成非空合并预览；报告带 `preservedFormat`，可用 `--no-preserve-color-mode` 或 `preserveColorMode: false` 关闭。详见 [PSD 包说明](packages/formats/psd/README.md)。

文字转换现支持案例图常用的通用样式：纯色、线性渐变填充、描边、多个阴影（`text-shadow` / `drop-shadow`）和旋转；PSD 与 CGPKG 双向映射这些样式。其他无法结构化的文字样式在 `--rasterize` 模式下按节点自动栅格化为图片图层，保持可编辑的文字与其他文字分离。

## 浏览器工作台

```bash
pnpm web:dev
```

在终端显示的地址打开页面，选择或拖入 `.cgpkg`、PSD/PSB、Sketch 或 Figma 桥接 JSON。切换预览和结构拆解，选中图层后调整位置、尺寸、颜色或透明度。使用工具栏导出 `.cgpkg`、PNG 或 HTML。包内预览与当前编辑可能不同，导出 PNG 会重新渲染。

## Node SDK

```ts
import { Project } from '@canvas-gui/agent/sdk';

const project = await Project.create({
  directory: './demo-sdk',
  canvas: { width: 800, height: 600, background: '#ffffff' }
});
const added = await project.addBox({
  id: 'card',
  frame: { x: 40, y: 40, width: 320, height: 160 },
  style: { backgroundColor: '#2367dd', borderRadius: '12px' }
});
if (!added.ok) throw new Error(added.error.message);
console.log(project.summary());
```

格式转换也可调用 `convertDesign`，传入文件字节与 `to`，从结果中读取输出字节和降级报告。MCP 服务可通过 `pnpm cg-mcp` 启动，使用标准输入输出连接客户端。

## 包入口

| 包 | 用途 |
| --- | --- |
| [core](packages/core/README.md) | 场景模型、编译、渲染和 `.cgpkg` 读写 |
| [widget](packages/widget/README.md) | 节点构建与组件参数目录 |
| [agent](packages/agent/README.md) | Node SDK、CLI 和 MCP |
| [document](packages/document/README.md) | 统一设计文档 UDD、校验和场景投影 |
| [formats/convert](packages/formats/convert/README.md) | 统一格式转换入口 |
| [formats/psd](packages/formats/psd/README.md) | PSD/PSB 导入和导出 |
| [formats/sketch](packages/formats/sketch/README.md) | Sketch 导入和导出 |
| [formats/figma](packages/formats/figma/README.md) | Figma 桥接 JSON 和插件 |
| [formats/shared](packages/formats/shared/README.md) | 格式契约、诊断与共享工具 |
| [web](packages/web/README.md) | 浏览器查看与轻量编辑 |

## Photoshop 排版与像素编辑

- Node 与浏览器可用 [PSD 独立排版与 ICC 接口](packages/formats/psd/README.md#独立生成复杂文字和转换-icc) 从字体生成可编辑文字，或在保留图层与合并校样之间选择。
- Windows 桌面端可用 [`cg photoshop`](packages/agent/README.md#photoshop-排版和-icc-转换) 从 JSON 创建可编辑的区域文字、竖排和曲线文字，也可用本机 ICC 配置文件转换 PSD/PSB 副本。
- [高位深 RGB 编辑接口](packages/formats/psd/README.md#高位深像素编辑)直接访问 16 位整数或 32 位浮点样本，支持线性 HDR 高光。实机复验脚本可生成离线视觉对照页。

## 开发与验证

```bash
pnpm install --frozen-lockfile
pnpm verify
```

`pnpm verify` 依次运行 TypeScript 构建、Vitest、`pnpm test:psd`、Web 类型检查、生产构建和 `pnpm web:verify`。完整验证需要 Chrome、Edge 或 Chromium，可设置环境变量 `CG_CHROMIUM_EXECUTABLE` 指定可执行文件路径。单跑 `pnpm test` 时缺少浏览器会明确跳过渲染用例，`pnpm web:verify` 缺少浏览器会失败。特定系统字体的用例会标明跳过原因或条件。

测试源码、PNG 辅助函数和自制的 5×7 点阵测试字体 `tests/fixtures/RenderTest.ttf` 随仓库分发。字体只包含测试字串所需字符。私人素材目录 `tests/examples/`、`examples/` 和验证产物 `artifacts/` 保持忽略。

以下四项 PSD 文字检查自带内存样本，无需 Photoshop 或系统字体。复杂分层样本和实机流程见 [PSD 回归说明](packages/formats/psd/README.md#复杂分层样本)。

```bash
pnpm build
node scripts/verify-psd-text.mjs
node scripts/verify-psd-txt2.mjs
node scripts/verify-psd-generate-txt2.mjs
node scripts/verify-psd-font-package.mjs
```
