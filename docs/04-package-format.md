# `.cgpkg` 设计文件格式

## 1. 定位

`.cgpkg` 是第一阶段唯一正式设计文件。它是一个 ZIP 容器，用于把场景、字体、图片、源码、编译结果、预览和校验信息放在同一个可移植文件中。

单个 JSON 不作为正式设计文件，因为字体和图片是二进制资源。SDK 可以使用工作目录编辑，交付时统一导出 `.cgpkg`。

## 2. 文件扩展名与 MIME

- 扩展名：`.cgpkg`
- 容器：ZIP
- 建议 MIME：`application/vnd.canvas-gui.package+zip`
- 编码：ZIP 条目名使用 UTF-8，JSON 和文本使用 UTF-8

## 3. 标准目录

```text
example.cgpkg
├── manifest.json
├── scene.json
├── preview.png
├── checksums.sha256
├── assets/
│   ├── fonts/
│   └── images/
├── nodes/
│   ├── *.css
│   ├── *.svg
│   └── *.js
├── compiled/
│   └── index.html
└── diagnostics/
    └── render-report.json
```

第一阶段所有路径必须使用相对 POSIX 路径。

## 4. 必需文件

| 路径 | 必需 | 用途 |
|---|---|---|
| `manifest.json` | 是 | 包元数据、版本、入口和哈希 |
| `scene.json` | 是 | 规范场景 |
| `preview.png` | 是 | 人侧安全预览 |
| `checksums.sha256` | 是 | 文件完整性 |
| `compiled/index.html` | 是 | 编译结果和审计入口 |
| `diagnostics/render-report.json` | 是 | 渲染状态和警告 |

资源、节点源码按场景引用存在，不要求固定文件名。

## 5. `manifest.json`

```json
{
  "format": "canvas-gui.package",
  "packageVersion": 1,
  "sceneSchemaVersion": 1,
  "createdAt": "2026-12-19T07:30:00.000Z",
  "generator": {
    "name": "canvas-gui",
    "version": "0.1.0"
  },
  "compilerVersion": "0.1.0",
  "rendererVersion": "0.1.0",
  "canvasApiVersion": 1,
  "chromiumVersion": "143.0.0.0",
  "entry": {
    "scene": "scene.json",
    "preview": "preview.png",
    "compiled": "compiled/index.html",
    "renderReport": "diagnostics/render-report.json"
  },
  "canvas": {
    "width": 1242,
    "height": 1660,
    "deviceScaleFactor": 1
  },
  "capabilities": [
    "structured-dom",
    "css",
    "svg",
    "canvas2d",
    "fonts",
    "images",
    "scripts"
  ],
  "containsExecutableCode": true,
  "checksums": "checksums.sha256"
}
```

### 5.1 版本字段

- `packageVersion`：包容器版本；
- `sceneSchemaVersion`：场景格式版本；
- `compilerVersion`：编译结果生成版本；
- `rendererVersion`：截图渲染器版本；
- `canvasApiVersion`：Canvas 脚本协议版本；
- `chromiumVersion`：实际渲染浏览器版本。

未知主版本必须拒绝导入。

### 5.2 `capabilities`

声明包实际使用的能力。人侧界面据此显示提示，例如包含 `scripts` 时标记“设计包含 Canvas 脚本”。

### 5.3 `containsExecutableCode`

只要存在 Canvas 脚本节点即为 `true`。人侧界面第一阶段仍不执行。

## 6. `checksums.sha256`

采用每行一个文件的文本格式：

```text
<sha256>  manifest.json
<sha256>  scene.json
<sha256>  preview.png
<sha256>  compiled/index.html
```

规则：

- 算法固定为 SHA-256；
- 路径按字典序排列；
- `checksums.sha256` 不记录自身；
- 导入时逐文件验证；
- 哈希不一致必须拒绝。

`manifest.json` 自身也必须被校验，因此其哈希由 `checksums.sha256` 记录。

## 7. `preview.png`

- 必须由渲染器从 `compiled/index.html` 截取；
- 尺寸必须等于 manifest 画布尺寸；
- PNG，无透明裁切误差；
- 不包含选择框、控制点或调试信息；
- 人侧界面第一阶段只显示该文件。

## 8. `compiled/index.html`

编译结果用于：

- 审计场景实际渲染方式；
- 重现导出；
- 后续隔离运行；
- 排查资源路径和节点顺序。

第一阶段人侧界面不加载该文件。独立 HTML 导出是另一个只读产物，不属于 `.cgpkg` 导入入口。

编译 HTML 必须：

- 只引用包内相对资源；
- 不访问外部网络；
- 不包含宿主绝对路径；
- 不包含密钥；
- 可在独立 Chromium 上下文中运行。

## 9. `diagnostics/render-report.json`

```json
{
  "ok": true,
  "renderer": {
    "version": "0.1.0",
    "chromium": "143.0.0.0"
  },
  "canvas": {
    "width": 1242,
    "height": 1660,
    "deviceScaleFactor": 1
  },
  "timings": {},
  "fonts": [],
  "images": [],
  "canvasNodes": [],
  "warnings": [],
  "errors": []
}
```

报告应记录：

- 字体加载状态；
- 图片解码状态；
- Canvas 脚本状态；
- 渲染耗时；
- 警告和错误；
- 实际 viewport 和像素比。

不得记录资源内容、凭据或完整用户隐私数据。

## 10. 打包规则

### 10.1 确定性

导出器应：

- 固定 ZIP 条目顺序；
- 固定 ZIP 时间戳；
- 使用稳定压缩级别；
- JSON 使用稳定字段顺序；
- 不把当前临时路径写入包。

同一场景和资源在同一版本下应产生相同内容哈希。

### 10.2 路径

禁止：

- 绝对路径；
- `..`；
- 反斜杠；
- 空路径段；
- 重复路径；
- 大小写冲突路径；
- 符号链接；
- 设备文件。

### 10.3 允许的扩展名

第一阶段允许：

- `.json`
- `.png`
- `.jpg`
- `.jpeg`
- `.webp`
- `.svg`
- `.css`
- `.js`
- `.html`
- `.ttf`
- `.otf`
- `.woff`
- `.woff2`
- `.txt`

`.html` 只允许位于 `compiled/`，且第一阶段只允许 `compiled/index.html`。`nodes/` 中禁止任何 HTML 文件。

其他扩展名必须拒绝。

### 10.4 JavaScript 限制

`.js` 只能出现在 `nodes/`，并且只能被 `canvas` 节点引用。`.css` 只能被顶层 `styles` 引用，`.svg` 只能被 `svg` 节点引用。编译 HTML 不允许通过 JavaScript 引入额外远程脚本。

## 11. 默认大小限制

| 项目 | 默认上限 |
|---|---:|
| ZIP 条目数 | 5,000 |
| 解压后总大小 | 256 MB |
| 单个文件 | 64 MB |
| 单个源码文件 | 2 MB |
| 路径长度 | 240 字符 |
| 压缩比 | 100:1 |

超过限制或疑似 ZIP bomb 时必须拒绝，不继续解压。

## 12. 导出流程

```text
validate scene
  → resolve assets and sources
  → compile HTML
  → render preview
  → create render report
  → create manifest
  → calculate checksums
  → write deterministic ZIP
  → verify package by re-reading
```

导出后必须立即执行一次完整导入校验。校验失败时不得交付包。

## 13. 导入流程

```text
check ZIP limits
  → reject unsafe paths
  → read manifest
  → check package and schema versions
  → verify checksums
  → parse and validate scene
  → verify referenced files
  → verify preview dimensions
  → return package summary
```

第一阶段导入到此结束，不执行任何源码。

### 13.1 导入为工作区

智能体侧通过 `core/scene` 把包无损解包为工作区，用于继续编辑：

```text
校验包
  → 解包 scene.json / assets / nodes 到工作区
  → 保留节点 ID 与 revision
  → 保留 provenance 并追加导入记录
  → 重新校验引用完整性
  → 返回工作区句柄
```

要求：

- 解包必须无损，字体、图片、源码逐字节一致；
- 导入后的工作区与从 0 创建的工作区行为一致；
- 校验失败时不创建工作区，不留半成品目录；
- 导入不执行任何源码。

人侧（`web` / `client`）只做校验和只读展示，不解包为工作区。

## 14. 包校验错误

示例：

```json
{
  "ok": false,
  "error": {
    "code": "PACKAGE_CHECKSUM_MISMATCH",
    "message": "File checksum does not match",
    "path": "assets/images/background.png",
    "stage": "package.verify",
    "suggestion": "Re-export the package or restore the original file"
  }
}
```

## 15. 版本迁移

- 包读取器必须先读取 manifest，再决定迁移路径；
- 同一主版本内允许兼容新增可选字段；
- 主版本变化必须提供显式迁移；
- 迁移不得静默删除节点或资源；
- 无法迁移时返回明确错误。
