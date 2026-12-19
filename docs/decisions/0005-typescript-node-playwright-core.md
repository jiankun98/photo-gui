# ADR 0005：核心使用 TypeScript、Node 与 Playwright

## 状态

已采纳。

## 背景

项目同时需要：结构化数据处理、浏览器渲染、跨语言调用（Python 智能体）、MCP 工具和只读前端。

## 决策

- 核心使用 TypeScript，monorepo 使用 pnpm workspace；
- Schema 使用 JSON Schema + Ajv；
- 渲染使用 Playwright + 固定 Chromium 版本；
- MCP 使用 TypeScript MCP SDK；
- `web` 使用 React + Vite；
- `client` 推荐 Tauri 2，备选 Electron；
- Python 第一阶段通过 CLI 或 MCP 使用核心能力，不单独实现渲染器。

## 理由

- 场景模型、编译器、渲染器和 MCP 共享同一套类型，减少语义漂移；
- Playwright 能固定浏览器行为并使用 CDP 做字体验证；
- CLI 提供跨语言入口，避免重复实现渲染逻辑；
- React + Vite 足以支撑只读界面；
- Tauri 复用系统 WebView，不需要额外打包一份 Chromium。

## 后果

- 需要固定并维护 Chromium 版本；
- 渲染依赖浏览器环境，跨机器需要一致的依赖安装；
- 核心必须保持无浏览器依赖分层（`core/scene` 不依赖 `core/compiler`、`core/renderer`）。

## 替代方案

- Python 核心：生态友好，但 MCP、人侧界面和类型共享成本更高。
- Puppeteer：可用，但 Playwright 的 context 隔离与 CDP 能力更完整。
- Electron：可与渲染共用 Chromium 内核，但体积更大。
