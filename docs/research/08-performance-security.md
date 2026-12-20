# 08 性能与安全分析

## 1. 目标与当前实测状态

| 项目 | 目标（探索阶段） | 当前状态/实测 |
|---|---|---|
| 轻量文件导入 | ≤3 s | **已测（Node）**：PSD 真实样本 8.5–31.4 ms；Sketch 合成/官方样本合计 <30 ms。浏览器 Worker 耗时未测 |
| 中型文件导入 | ≤10 s | 未测：缺中型多图层样本与 Worker 调度基准 |
| 基础拖拽交互 | 目标 60 FPS | **未测**：M2 视口未实现；Konva/Fabric/Pixi 基准待做 |
| 1000 节点 | 可正常编辑 | UDD 校验 1.5 ms / 投影 9 ms（Node）；Canvas 编辑未测 |
| 5000 节点 | 可正常编辑（优化后） | UDD 校验 2.9 ms / 投影 20 ms（Node）；Canvas/内存压力未测 |
| 大文件解析 | 不阻塞主线程 | M1 包均为浏览器安全、无 DOM/Node 强依赖；PSD 可在 Worker 用纯数组 hooks。Worker 调度与分块尚未接入 |
| 文件恢复 | 支持自动恢复 | `IndexedDbAssetStore` 已实现但未做浏览器崩溃恢复 e2e；自动保存/恢复属于 M2/M3 |
| 渲染确定性 | 同输入同结果 | **已验证**：Sketch 导入→投影→Chromium 连续两次渲染 SHA-256 一致 |

> 以上仅为本轮实测；不把 Node 毫秒数当作浏览器 UI 帧率或中型文件性能。

## 2. 内存与性能风险

1. **PSD/PSB 像素解码**：`ag-psd` 的 `useImageData` 会为每个图层生成 RGBA 像素数组；图层总像素面积决定内存。M1 设置：
   - 文档像素上限（默认 100,000,000 像素）；
   - 传给 `readPsd` 的 `totalMemoryLimit`（默认 512 MB，可由 `limits.maxTotalBytes` 覆盖）；
   - 跳过 composite/thumbnail/linked files 默认用于图层解析，仅扁平化 PSD 回退读取 composite。
   - 仍需 M3 做超大 PSD/PSB 实测、分块/延迟加载与峰值内存记录。
2. **Sketch 图片**：读取 ZIP 全量解压（受 `FormatLimits` 约束）；M1 未实现流式解压/分块。大文件需后续按条目流式读取并限制解压总量。
3. **图片/字体资源**：`AssetStore` 按内容 SHA-256 去重并限制单条目 256 MB、总量 1 GB（可调）；PNG 编码（`encodePngRgba`）先把原始像素转为扫描行再 `zlibSync`，大图层临时内存约 2×像素 + 压缩缓冲。
4. **Scene 投影**：按节点递归并生成新 Scene 对象；1000/5000 节点实测线性增长；深嵌套限制由 `validateScene` 的 maxGroupDepth=32 兜底（UDD 校验仅检查 depth 递归；过深投影会被 Scene 校验拒绝并报错）。
5. **撤销/重做**：未来命令历史需限制条数与内存（M2），不把导入/导出放入历史。

## 3. 已实现的安全边界

| 风险 | 措施（已实现/已测试） |
|---|---|
| ZIP Bomb / 压缩比 | `formats/shared/zip.ts` 先扫描中央目录，再决定是否解压；限制条目数 10,000、单条目 256 MB、总解压 512 MB、压缩比 200；`tests/document.test.ts` 验证高压缩数据被 `FORMAT_ZIP_BOMB_SUSPECTED` 拒绝 |
| 路径穿越 / 符号链接 / 加密 / 目录条目 | 拒绝 `..`、绝对路径、反斜杠、重复与大小写冲突、加密条目、非普通文件、ZIP64；`FORMAT_PATH_UNSAFE` 已测试 |
| 不可信设计文件 | 只解析数据，不执行任何 HTML/JS/原型逻辑；不把导入内容插入 DOM；导入图片仅存字节并重新编码 PNG，不执行资源内容 |
| 上传/网络 | 所有解析/存储本地完成，无网络请求；不自动下载缺失字体 |
| 资源/内存上限 | FormatLimits、AssetStore 限制、PSD 像素/内存上限、Scene 现有 maxNodes/maxSourceBytes 等 |
| 输出注入 | UDD 投影生成 SVG 时仅接受路径数据合法字符并转义 XML 属性；颜色/字体来自受控编码；最终 Scene 通过 `core/validateScene` 的 SVG/CSS/Canvas 源检查（禁止 script/事件属性/远程 URL/动画） |
| 错误显式化 | UDD 校验和适配器失败返回结构化 `code/stage/path/nodeId`；不静默修复非法结构 |

## 4. 尚未覆盖/后续加固

- 未在真实浏览器 Worker 中跑 PSD/Sketch 解析与内存/耗时基准；未测超大 PSD/PSB（>100 MB）与 5,000 图层。
- `IndexedDbAssetStore` 未做浏览器端 quota/事务失败/崩溃恢复 e2e。
- Sketch ZIP 仍一次性解压；后续可按 central directory 按需解压条目并加单条目上限/取消信号。
- 恶意字体（未解析字体二进制，仅作为资源字节嵌入渲染；渲染器已有隔离浏览器上下文/禁网）与极端图片解码内存需在 M2 视口接入图片解码时补充测试。
- Figma 桥接（未实现）涉及令牌与云端数据，后续需单独做权限与隐私评估。
- 安全测试目前是单测级，尚未形成 fuzz/DAST 流程；`ag-psd` 需锁定版本并关注安全公告/升级审查。
