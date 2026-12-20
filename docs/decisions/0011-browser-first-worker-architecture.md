# ADR 0011：浏览器优先与 Worker 可运行边界

## 状态

已采纳（M1 基础已实现，编辑器集成在 M2）。

## 背景

第一阶段要求纯 Web 可用；设计文件默认本地处理，不上传服务器。解析/导出/大资源处理不能阻塞主线程，且解析库不能假设 Node 专属 API 或 DOM Canvas 必然存在（Worker 环境）。

## 决策

- `document`、`formats/shared`、`formats/sketch`、`formats/psd` 均避免 Node 内置模块、DOM 专属依赖。
- 资源使用内容寻址 `AssetStore`：提供 `MemoryAssetStore`（Worker/测试）与 `IndexedDbAssetStore`（浏览器持久化懒打开）。
- PSD 导入通过 `ag-psd` 的 `initializeCanvas` 注入纯数组 `ImageData` 工厂，并传 `useImageData: true`，使像素解码不依赖 Canvas/DOM。
- 格式 ZIP 读写使用 `fflate`；PNG 编码使用 `fflate` zlib 的纯 JS 实现。
- 编辑器侧（M2）约定解析/导出/哈希在 Web Worker 中执行，UI 只收结构化结果。

## 理由

- 同一套解析逻辑可在 Node 测试、浏览器、Worker 中复用。
- 避免为 Canvas 初始化引入 node-canvas 或浏览器 DOM 依赖。

## 后果

- `ag-psd` 的全局 Canvas hooks 被初始化一次；调用方不得同时依赖其旧 Canvas 行为（本项目仅使用 `useImageData`）。
- IndexedDB 适配器需要浏览器 e2e 验证（M2/M3）。
- 大文件分块与 Worker 池尚未实现，需后续补齐。

## 替代方案

- 使用 node-canvas/OffscreenCanvas 解码：增加环境依赖或 Worker 兼容复杂度，拒绝。
- 服务端解析：违背本地处理与纯 Web 约束，拒绝。
