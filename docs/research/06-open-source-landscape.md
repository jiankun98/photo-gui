# 06 开源项目与许可证调研

> 查询日期：2026-12-20，版本/许可证来自 npm registry 与仓库 `package.json`；未做法律意见，仅工程合规筛查。  
> Axure 相关项目不在调研范围。

## 1. 已采用依赖

| 项目 | 地址 | 协议 | 当前版本（仓库/实测） | 技术栈 | 读取 | 写入 | 浏览器 | 结论 |
|---|---|---|---|---|---|---|---|---|
| `ag-psd` | https://github.com/Agamnentzar/ag-psd | MIT | 34.2.8 | TypeScript/JS，依赖 `base64-js`(MIT)、`pako`(MIT) | PSD/PSB 图层树、文字、矢量、像素、效果、蒙版字段 | 提供 `writePsd`；M1 未启用导出 | 支持浏览器；M1 注入纯数组 hooks，Node/Worker 也可解码像素 | **可直接使用**（导入）；写入需 M3 PoC |
| `fflate` | https://github.com/101arrowz/fflate | MIT | 0.8.4 | TypeScript/JS | ZIP 扫描/解压/压缩 | 确定性 ZIP 打包 | 是 | **可直接使用**（core 已有，新格式包复用） |
| `@noble/hashes` | https://github.com/paulmillr/noble-hashes | MIT | 核心锁定 1.8.0（registry 最新 2.5.1） | JS 纯实现 | SHA-256 | — | 是 | **可直接使用**（原有 core 依赖） |
| `image-size` | https://github.com/image-size/image-size | MIT | 2.4.0（core 已有） | JS | 图片尺寸 | — | 是 | 已有，保留 |
| `pngjs` | https://github.com/pngjs/pngjs | MIT | 7.0.0（core 已有） | JS | PNG 解码（测试/渲染） | PNG | Node 侧 | 已有，保留 |

新增运行时依赖只有 `ag-psd`（复用 `fflate`）；根开发依赖新增 `ag-psd`、`fflate` 供测试夹具生成。未发现复制粘贴式 copyleft/商业限制；仍需在发布时保留许可证文本并遵守品牌/商标条款。

## 2. 候选/参考项目（未集成）

| 项目 | 地址 | 协议 | registry 版本 | 维护/技术栈 | 能力 | 与 photo-gui 兼容判断 |
|---|---|---|---|---|---|---|
| Konva.js | https://github.com/konvajs/konva | MIT | 10.14.0 | 活跃 Canvas 2D 场景图/事件/变换器 | 图层对象编辑、拖拽、变形；矢量/文本需扩展或覆盖层 | **MVP 候选**，可经 RendererPort 接入；待 M2 FPS 基准 |
| Fabric.js | https://github.com/fabricjs/fabric.js | MIT | 7.4.0 | 活跃对象模型/SVG | 对象编辑、SVG 导入导出、文字 | 可参考/备选；UDD 映射需自研 |
| PixiJS | https://github.com/pixijs/pixijs | MIT | 8.24.0 | 活跃 WebGL/WebGPU 渲染 | 高性能渲染，无编辑器语义 | **大文档升级参考/后端候选**，需自研选择/变换/吸附 |
| `rbush` 等空间索引 | — | 常见 MIT | 未安装 | — | 命中测试/视口剔除 | 参考，M2 按需引入并审计 |
| Zustand | — | MIT | 未安装 | 轻量状态 | UI 状态管理 | 参考，M2 评估 |
| Figma REST / Plugin API | https://developers.figma.com/docs/rest-api/ / https://developers.figma.com/docs/plugins/ | 官方服务条款（非可自由嵌入的开源库） | — | 官方 API | REST 读云端；Plugin 在客户端内执行 | **需外部官方端/令牌**；桥接 C，不是纯 Web 原生写入 |
| Sketch 官方文件格式 | https://developer.sketch.com/file-format/ | 官方规范（工具/品牌受各自条款约束） | — | ZIP+JSON | 解析/写入参考 | **可参考实现**；M1 按公开 JSON 结构实现解析 |

## 3. 分类结论

- **可以直接使用**：`ag-psd`（PSD 导入）、`fflate`（ZIP）、`@noble/hashes`（哈希）。
- **可以参考/备选实现**：Konva.js（M2 首选候选）、Fabric.js（对象编辑备选）、PixiJS（大文档渲染后端）、Sketch 官方文件格式（写回规范）。
- **只能借鉴思路**：Figma Plugin 桥接（需在 Figma 内运行）、通用编辑器命令/历史设计。
- **不适合直接使用/不采用**：
  - 试图纯 Web 写原生 `.fig` 的未验证逆向库（稳定性和合规风险未知）；
  - 任何 Axure 解析/适配（需求已移除，且 `.rp` 无公开可靠格式）。

## 4. 许可与合规注意

1. 所有已引入运行时依赖为 MIT；锁文件保留 integrity；发布时附带第三方 notices。
2. 不把 Sketch/Figma/Adobe 的商标或专有格式描述为“官方支持/认证”。
3. 用户导入的 PSD/Sketch/Figma 文件与其中字体/图片资源版权归用户/原权利人；格式适配器只做本地解析，不默认上传。
4. 未对 `ag-psd` 的间接依赖（`pako`、`base64-js`）做法律审查，只确认 npm 元数据为 MIT；发布前应生成 SBOM/许可证清单。
5. 实机软件（Photoshop/Sketch/Figma）仅用于验收，不随项目分发，不构成开源依赖。
