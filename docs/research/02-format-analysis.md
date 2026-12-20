# 02 格式分析（PSD / Sketch / Figma）

> Axure 适配已移除，本报告不包含 Axure。  
> 官方资料与调研结论用于架构判断；实际执行结果见 `07-poc-results.md`。

## 1. PSD / PSB

### 1.1 文件结构调研

PSD/PSB 是 Adobe Photoshop 的二进制分层格式（官方文档：<https://www.adobe.com/devnet-apps/photoshop/fileformatashtml/>）：

- 文件头：`8BPS` 签名、版本（1=PSD，2=PSB）、通道数、宽高、位深（1/8/16/32）、色彩模式（Bitmap/Grayscale/Indexed/RGB/CMYK/Multichannel/Duotone/Lab）。
- Color Mode Data、Image Resources（ICC、缩略图等）、Layer and Mask Information、Image Data。
- 图层记录包含边界、通道、混合模式、透明度、clipping 标记、附加信息（名称、文字 `TySh`、矢量蒙版/填充、效果 `lrFX`、智能对象、调整图层等）。
- 像素数据支持 Raw/RLE/ZIP 压缩；PSB 使用 64 位长度字段，限制更大。

### 1.2 `ag-psd` 实际边界（M1 验证）

`ag-psd@34.2.8`（MIT，<https://github.com/Agamnentzar/ag-psd>）：

- **可读**：图层树/组、名称、边界、透明度、混合模式、隐藏/锁定/剪贴标记、文字内容与样式、矢量大样式与填充/描边、像素通道、图层效果（阴影、描边等部分字段）、蒙版数据。
- **可写**：提供 `writePsd` / `writePsdUint8Array`，但 M1 未实现 PSD 导出；本报告不把“库可写”等价为“已实现原生双向”。
- **浏览器/Worker**：默认读取像素依赖 Canvas；M1 在导入器中调用 `initializeCanvas` 注入纯 JS `ImageData` 工厂并传 `useImageData: true`，使 PSD 像素解码可在无 Canvas 的 Node/Worker 环境执行。**实测**：3 个真实 PSD 样本无需 node-canvas 解析成功。
- **限制**：智能对象、调整图层、复杂矢量路径、蒙版应用、颜色模式/位深高级特性需要降级或仅保留元数据；PSB 未做大文件实测。

### 1.3 M1 映射策略

| PSD 元素 | UDD / Scene 处理 | 降级 |
|---|---|---|
| 图层树/组 | `group` 节点，保持顺序与嵌套 | 无 |
| 文字图层 | `text` 节点 + text runs/字体/颜色/对齐 | 文字边界为空时按字号估算并记录 `text.bounds` |
| 像素图层 | 解码为 RGBA → 自研纯 JS PNG → `image` 节点 + 资源存储 | 非 8bit 位深按比例转换，必要时记录 |
| 矢量填充/路径 | `vector`（有可解码 path）或 `shape` 矩形回退 | `vector.shape-without-path` 记录 |
| 图层效果 | 投影/内阴影映射到 UDD shadow | 外发光/内发光/斜面/渐变/图案叠加等记 unsupported |
| 蒙版/剪贴 | `mask` 元数据保留 | 投影显式忽略并告警 |
| 调整图层/无内容 | `opaque` 占位节点 | 显式 unsupported |
| 原始文件 | 内容寻址存入 `AssetStore`，记录 SHA-256 | 无 |

## 2. Sketch

### 2.1 文件结构调研

`.sketch` 是 ZIP 容器（官方文件格式：<https://developer.sketch.com/file-format/>，规范：<https://developer.sketch.com/file-format/spec>）：

- `document.json`：页面引用（`pages[]._ref`）、共享样式/变量/颜色资源、文档设置。
- `meta.json`：版本、应用版本、兼容性信息。
- `pages/<id>.json`：页面 `layers`，节点 `_class`（artboard/group/rectangle/oval/shapePath/shapeGroup/text/bitmap/symbolMaster/symbolInstance 等）。
- `images/<hash>.png` 等：位图资源；样式存于 `style`（fills/borders/shadows/innerShadows/blur/contextSettings），文字在 `attributedString`。
- Sketch 新版本持续演进，未知字段需保留。

### 2.2 纯 Web 能力判断与 M1 实现

- **读取/解析**：已验证。`fflate` 解 ZIP，安全扫描先于解压，解析 JSON 与图片。
- **修改**：UDD 内存模型保留节点公共字段、分层样式、rawRef 与原始文件；M1 未实现 Sketch 编辑器 UI。
- **重新生成 `.sketch`**：未实现（M3）。需要保留未修改节点原始载荷与页面引用，写回时使用确定性 ZIP 打包并保持 `meta.json`/`document.json`/`pages` 兼容版本。**没有 Sketch.app 实机环境，实机打开验证标记为“未实机验证”。**
- **版本兼容**：解析按宽容读取（未知 `_class` → `opaque` + unsupported），不依赖固定 `appVersion`；写回前需固定版本策略。

### 2.3 M1 映射策略

| Sketch 元素 | UDD 处理 |
|---|---|
| artboard | `frame`（绝对坐标、背景色、clipsContent） |
| group / symbolMaster | `group` / `component` |
| rectangle / oval | `shape`（rectangle / ellipse） |
| shapePath / polygon / star / triangle / shapeGroup | `vector`（由 points 生成 path） |
| text | `text`（`attributedString` → runs，字体、字号、颜色、对齐、字距） |
| bitmap | `image`（提取 `images/*` 并注册资源） |
| symbolInstance | `instance`（保留 symbolID/overrides，M1 不解析） |
| clipping mask | `mask` 节点 + 降级记录 |
| slice / hotspot / 未知 class | 跳过或 `opaque` + unsupported |
| 原始文件 | `AssetStore` 内容寻址保存 |

## 3. Figma

Figma 需要区分三件事（官方文档：REST <https://developers.figma.com/docs/rest-api/>，Plugin API <https://developers.figma.com/docs/plugins/>，导入导出帮助 <https://help.figma.com/hc/en-us/articles/360040027794-Guide-to-imports-in-Figma-Design>）：

1. **REST API 读取云端文件**：可获得节点树、样式/组件/变量等（需访问令牌与云端文件），但不负责写入本地可编辑项目文件。
2. **解析本地 `.fig`**：`fig-kiwi` 等逆向导出的实现存在但非官方稳定协议；M0 未取得可用 `.fig` 样本，不能承诺可靠读写。标记“待验证/不依赖”。
3. **写回原生 `.fig` / 可编辑 Figma 文件**：没有官方公开写入能力；纯 Web 原生写入结论为 **D**。可行路线是 Figma Plugin 在客户端内重建节点（桥接，C），依赖官方客户端/插件与用户授权。

### Figma 能力判断

- Frame/Group/Text/Component/Instance/Vector/Auto Layout/Variables/Styles/Effects/Prototype 在 Figma 模型内很完整。
- 与 UDD 的公共交集：几何、层级、填充/描边、文本基础、图片/矢量、变量/组件元数据；SSOT 仍是 UDD。
- **本项目 M1 实现**：未实现 Figma 适配器；文档示例仅作为调研结论。建议在 M4 条件触发，以 Plugin 桥接为先，不把 REST 读取当作原生互转。
- **未实测声明**：本轮没有 Figma 令牌、云端文件或本地 `.fig` 样本，未执行 Figma PoC；所有 Figma 结论为官方文档与架构推断。

## 4. Axure

按需求 **Axure 适配已移除**：不新增 `formats/axure`，不做 `.rp` 解析、HTML 发布产物降级导入或交互语义转换；相关调研、PoC 与路线图条目一并删除。

## 5. 格式能力速览

| 格式 | 纯 Web 读取 | 纯 Web 原生写入 | 浏览器 Worker | 本次状态 |
|---|---|---|---|---|
| PSD/PSB | 可行（`ag-psd` + 纯数组 hooks） | 技术可行但未实现 | 可行（无 Canvas 解码） | 导入已实现；真实样本通过；写入 M3 |
| Sketch | 可行（ZIP+JSON） | 可行但未实现 | 可行 | 导入已实现；写入 M3；实机未验证 |
| Figma | REST 需令牌；本地 `.fig` 待验证 | 不可行（无官方能力） | REST 在服务端；插件在官方客户端 | 本轮未实现/未实测 |
