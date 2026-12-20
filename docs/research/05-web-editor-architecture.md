# 05 Web 自由编辑器架构与选型

> 目标约束：第一阶段纯 Web，不依赖 Electron/Tauri；本地文件默认不上传服务器；解析/导出不阻塞主线程。

## 1. 架构结论：混合渲染，不做单一引擎绑定

不建议把编辑器 UI、文档模型和某个画布库绑死。推荐分层：

```text
document (UDD schema/validate/migrate/project + AssetStore)          ← 已实现 M1
formats/shared + formats/psd + formats/sketch                        ← 导入已实现 M1
editor/core（命令/事务、选择、历史、空间索引、吸附/对齐）             ← M2
editor/viewport（RendererPort 适配器；MVP 候选 Konva.js）             ← M2
editor/overlay（DOM/SVG：选择框/手柄/参考线/富文本/路径编辑）          ← M2
web（React 19 + Vite + TypeScript 外壳与面板；保留现有 .cgpkg 兼容视图）
Worker（解析/导出/哈希、格式导入） + IndexedDB/OPFS（自动保存/原始文件/资源缓存）
renderer（最终导出/校验走现有 core/compile + core/render）
```

- 文档层：UDD 是唯一事实源；所有编辑通过命令/事务，历史保存反向补丁，导入/导出不直接入历史。
- 视口层：先以 Konva.js（Canvas 2D）实现高性能交互；通过 `RendererPort` 抽象，若基准不达标换 PixiJS/WebGL，覆盖层不变。
- 覆盖层：选择手柄、旋转/缩放控制点、参考线、文本编辑、矢量节点编辑用 DOM/SVG 覆盖层，不把复杂 UI 强塞进画布库。
- 最终导出：编辑器视口是交互近似，导出 `.cgpkg` 时把 UDD 投影为 Scene，交给现有 `core` 校验/编译/渲染，保证 PNG/HTML 确定性。

## 2. 画布引擎对比

| 技术 | 图层编辑 | 矢量编辑 | 大文件性能 | 文字编辑 | 适用判断 |
|---|---|---|---|---|---|
| Konva.js（10.14.0，MIT） | 场景图、Transformer、拖拽/事件成熟 | 中（需扩展路径编辑） | Canvas 2D；1000 节点可行，5000 需缓存/分层验证 | 需 DOM 覆盖层 | **MVP 候选**：交付快，先验证 |
| Fabric.js（7.4.0，MIT） | 对象模型/控件成熟，SVG 导入导出强 | 强 | 中等，大量对象需优化 | 内置文字对象较强 | 备选；富文本/矢量多时考虑 |
| PixiJS（8.24.0，MIT） | 渲染内核强，编辑语义需自研 | Graphics 支持但编辑需自建 | WebGL/WebGPU，适合 5000+ | 需 DOM 覆盖层 | **大文档升级后端**，经 RendererPort |
| SVG + DOM | 与矢量/CSS 一致，调试方便 | 强 | 数千节点+复杂滤镜易掉帧 | 原生文本较强 | 覆盖层与导出校验，不做唯一主视口 |

## 3. 技术栈建议

- React 19 + Vite + TypeScript（沿用 `web`）。
- Zustand 或等价轻量状态层：UI 状态与文档状态分离；文档修改只走命令总线。
- Worker：格式解析（PSD/Sketch/Figma 导出数据）、导出打包、哈希；M1 的 `formats/*` 与 `document` 无 Node/DOM 强依赖，可在 Worker 运行（PSD 需调用 `ag-psd` 的 `initializeCanvas` 注入纯 `ImageData` 工厂，已有实现）。
- 持久化：IndexedDB（UDD 快照/命令日志/自动保存）+ OPFS（大原始文件/资源缓存）；M1 已提供 `IndexedDbAssetStore`（未做浏览器端到端恢复测试）。
- 图像/字体：`createImageBitmap`、缩略图 LRU、`FontFace`；缺字/缺字体显式告警，不自动联网下载。
- 命中测试：空间索引（如 `rbush`）或视口后端命中接口；5000 节点避免全量遍历。
- 安全：导入文件视为不可信；不执行脚本、不把导入 SVG/HTML 直接插入 DOM、CSP、禁用 `eval/new Function`；解压前检查条目/体积/压缩比（M1 已实现）。

## 4. 编辑器功能分期

**MVP（M2 目标）**：打开 `.cgpkg`、PSD 导入、Sketch 导入、本地项目恢复；平移/缩放/适应窗口；单页面 + 多画板基础；单选/多选/框选；拖拽/缩放/旋转；基础对齐/吸附/参考线；图层树重命名/显隐/锁定/排序；删除/复制/粘贴/重复；位置/尺寸/旋转/透明度/填充/描边/圆角/文字基础；撤销/重做；自动保存与恢复；导出 `.cgpkg` / PNG（带降级报告）。

**第二阶段**：多页面完整支持、蒙版/剪贴蒙版、渐变/阴影/模糊编辑、矢量路径编辑、富文本 runs、组件/实例基础、样式/变量、标尺/网格、5000 节点性能优化。

**暂缓**：Auto Layout/Constraints 精确引擎、交互原型编辑/预览、动画/时间轴、多人协作、云端存储、PDF/印刷、Figma 原生 `.fig` 写入、任何 Axure 适配。

## 5. 本轮（M0/M1）实际完成与缺口

- 已完成：UDD 数据模型/校验/迁移/Scene 投影、内容寻址资源存储（内存/IndexedDB 适配）、格式适配器契约、PSD/Sketch 导入、浏览器端投影渲染 e2e。
- 未完成（属于 M2+）：editor core、Konva 视口、DOM/SVG 覆盖层、Worker 调度封装、IndexedDB 自动保存恢复、FPS/内存基准。
- **未实测声明**：Konva/Fabric/Pixi 的 1000/5000 节点 FPS 与内存基准尚未执行；当前只有 UDD 校验/投影层基准（见 08）。因此“Konva 为首版后端”仍是待基准确认的候选决策，不是已验证性能结论。
