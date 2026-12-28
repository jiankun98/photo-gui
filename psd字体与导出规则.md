# PSD 字体与导出规则（供智能体与转换调用方遵守）

适用范围：把 `.cgpkg`、PSD/PSB、Sketch、Figma 桥接 JSON 转成**可编辑 PSD** 并交付他人使用的场景。目标是在字体交付到位的前提下，PS 首开与另存重开均无错误/警告，且打开即显示文字。

## 1. 字体命名硬规则（一律以 PostScript 名为准）

- PSD 的文字层属性 `TySh` 和文档排版 `Txt2` 都是按 **PostScript 名**匹配字体的，例如 `ArialMT`、`Arial-BoldMT`、`REEJI-QingtianGB-ExtraHeavy`；不是界面显示名（`'Arial Bold'`、`'信黑简 W4S'`）或字族名（`'Arial'`）。
- UDD / 场景输入侧推荐两种写法之一：
  1. `fontFamily` 直接填 PostScript 名（最精确，例如 `'Arial-BoldMT'`）；或
  2. `fontFamily` 填字族名（`'Arial'`）并同时给明确的 `fontWeight`（100–900）与 `fontStyle`（`'normal'` / `'italic'`）。
- 导出器已内置消歧：按资产 `id` → `postScriptName`（精确/忽略大小写）→ `family` 查找，多候选按 `fontWeight` 距离与 `fontStyle` 选最近匹配，再把资产/字体的真实 PostScript 名写入 `TySh` 与 Txt2。
- 智能体若自己组装 `UddFontAsset`：必须填写准确的 `postScriptName`、`family`、`weight`、`style`；不要把 `'Arial Bold'` 这种带空格的显示名塞进 `postScriptName`。子集字体里的 `postScriptName` 才是渲染匹配的键。

## 2. 打开即见字规则（`textPreviews`）

**背景**：Photoshop 打开 PSD 时使用各文字层自带的像素通道显示，不会自动按 Txt2/TySh 光栅化。若导出时文字层没有预览位图，像素框是 `0×0`，会出现“0 警告但画面上看不到字，需手动点一下文字”的情况。

从 `.cgpkg` 导出 PSD 时，CLI 默认生成文字预览，同时渲染 SVG、复杂 CSS 并执行 Canvas 脚本。仅对可信包使用默认命令。来源不明时加 `--no-execute-canvas-scripts` 跳过 Canvas。只需要文字预览时加 `--no-rasterize --text-previews`。MCP 和 SDK 仍需显式开启文字预览。

| 调用方式 | 参数 / 命令 |
| --- | --- |
| CLI | `pnpm cg convert --input design.cgpkg --to psd` |
| MCP `cg_convert` | `{ input, output, to: 'psd', textPreviews: true }`（输入为 `.cgpkg`） |
| SDK `convertDesign` | `convertDesign(bytes, { to: 'psd', textPreviews: true, textPreviewRasterizer })` |

约束：
- 需要本机存在 Chromium/Chrome/Edge 可执行文件（环境变量 `CG_CHROMIUM_EXECUTABLE` 可指定路径）；找不到时明确报 `RASTERIZE_NO_CHROMIUM`，不会静默交付无预览的 PSD。
- 仅支持 `.cgpkg` 输入与 `--to psd`；不能和 `--rasterize-text` 同时使用（后者直接把文字转成图片、失去文字可编辑性）。
- `textPreviews` 开启后，`degraded` 不应再出现 `text.raster-preview`；文字层 `right > left` 且 `bottom > top`。

## 3. 字体交付包规则（`--font-package`）

PSD 格式本身不能内嵌字体二进制，只发 PSD 到未装字体的机器仍会报缺字体。需要对外交付时，使用字体交付包：

| 调用方式 | 参数 / 命令 |
| --- | --- |
| CLI | `--font-package`（默认在 PSD 旁生成 `<输出文件名>.fonts/`）或 `--font-package <指定目录>` |
| MCP `cg_convert` | `fontPackage: true`（默认 `<输出>.fonts`）或 `fontPackageDir: '<目录>'`（自动开启） |
| Node 函数 | `writeFontPackage(...)`，位于 `packages/agent/src/cli/font-package.ts` |

产物目录结构：

```text
poster.fonts/
├─ fonts/                  # 字体二进制文件（.ttf / .otf，文件名按 PostScript 名清洗）
│  ├─ NotoSansSC-Thin.ttf
│  └─ ...
├─ fonts-map.json          # 机器可读清单：PostScript 名 ↔ 文件 ↔ SHA256 ↔ 覆盖与授权元数据
└─ 安装说明.md             # 给人看的安装步骤、PostScript 对照表与缺字/子集风险提示
```

### 同源铁律（glyph ID 必须一一对应）

Txt2 里存的是**字形编号（glyph ID）和字体度量**。同名但不同来源/版本的字体（尤其是“设计内嵌子集字体” vs “本机完整字体”）glyph ID 往往不同；只换字体文件而不重做 Txt2 会导致串字。

因此：
- 使用 `--font-package` 时导出器自动启用 `preferResolvedFontBytes`：若本机系统字体目录中存在**PostScript 名完全相同**的完整字体文件，Txt2 生成与字体包**都优先采用这份系统完整字体**（字形编号匹配 Txt2，同时包含完整字符集，方便对方后续改稿）。
- 若本机没有该 PostScript 名的字体文件，则回退使用设计包字体资产（或 `resolveFontBytes` 解析到的同名字体），**Txt2 用哪份二进制生成，字体包就打包哪份二进制**（通过 `onFontUsed` 回调把同源二进制回传给打包器）。
- 交付方不要手工用另一个来源的同名字体替换 `fonts/` 里的文件；如需换完整字体，请在装好完整字体的机器上**重新执行转换**生成新的 PSD + 字体包。

## 4. 子集字体、缺失字体与授权风险区分

读 `fonts-map.json` 区分三类问题：

1. **完全缺字体（`missing` 非空）**：设计资产和本机系统都找不到该字体二进制。`missing[]` 给出 `family`、`postScriptName`、`weight`、涉及的层数和示例层名。接收方必须另行获取并安装这些字体，否则打开会报缺字体（属于允许的外部缺字体提示）。
2. **字重/字面回退（`resolvedAsPostScriptName` 字段存在）**：请求的精确字重/斜体未找到，系统解析器回退到了同族另一个 PostScript 名的字体文件。需在报告中提示核对字重外观，或补装精确字重字体后重转。
3. **子集风险（`possiblySubset: true`）**：字体是设计内嵌子集（例如汉字映射数 `cjkMappedCount` 很小或总字形数很少），只能保证现有文案字形；对方以后输入新汉字可能缺字。若预期要大幅改稿，应补充完整字体文件后在装了完整字体的环境重转。
4. **授权嵌入级别**：`embeddingPermission` 取值为 `installable` / `editable` / `print-preview` / `restricted` / `unknown`（读取自字体 `OS/2.fsType`）；`licenseRestricted: true` 的字体对外分发前须确认字体许可。

## 5. 智能体标准交付 SOP 与验收清单

推荐一条命令同时带上文字预览和字体包（`.cgpkg` 输入）：

```bash
pnpm cg convert --input ./design.cgpkg --to psd \
  --font-package \
  --output ./dist/design.psd --report ./dist/design.report.json
# 产物：./dist/design.psd 与 ./dist/design.fonts/
```

交付前核对：
1. 把 `design.psd` 和同目录的 `design.fonts/` **一起**打包发给对方（不要只发 PSD）。
2. 告知对方：**先安装 `design.fonts/fonts/` 里的字体并重启 Photoshop**，再打开 PSD；不要自行混装其他来源的同名字体版本。
3. 离线自检：`node scripts/verify-psd-font-package.mjs`（无需 PS/Chromium）、`node scripts/verify-psd-generate-txt2.mjs`。
4. Photoshop 实机验收（本机装有对应字体时）：
   - 首开与另存重开：每个文字层 `textWarningLevel == 0` 且 `textKey.oldText` 不为 `true`。
   - 使用 `textPreviews` 时：首开不做任何编辑，所有文字层 `bounds` 宽、高均大于 0（已渲染像素非空）。
   - 实机脚本可复用 `scripts/verify-psd-p0-live.ps1`（检查首开与另存重开警告）或按需读取 `layer.bounds`。
