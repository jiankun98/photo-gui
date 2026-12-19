# ADR 0007：按受众分成四个包

## 状态

已采纳，由 [ADR 0009](0009-widget-package-and-full-css-style.md) 扩展：新增组件包 `widget`，不改变本记录中 `core` / `agent` / `web` / `client` 的受众边界。

## 背景

早期结构按技术模块拆分（`scene-schema`、`scene-core`、`compiler`、`renderer`、`package-format`、`agent-sdk`、`mcp-server`、`cli`、`apps/viewer`）。这种拆法的问题是：看不出谁在用、交付边界模糊、人侧和智能体侧的依赖混在一起，也无法单独发布或延后某一侧。

## 决策

项目按**受众**分成四个包：

- `core`：场景模型、编译器、渲染器、`.cgpkg` 读写与校验；
- `agent`：Node SDK、MCP Server、CLI，服务智能体；
- `web`：浏览器只读界面，服务人；
- `client`：桌面外壳，服务人。

约束：

- `core` 不依赖 `agent`、`web`、`client`；
- `agent` 只做编排与协议适配，不实现场景语义；
- `web` 只依赖 `core/schema` 与 `core/package/browser`，可选复用 `widget` 的纯浏览器安全参数元数据，不引入 Node 模块和渲染器；
- `client` 复用 `web` 的界面与逻辑，不另写一套查看逻辑；
- `core` 内部仍保留 schema / scene / compiler / renderer / package 子模块，用子路径导出并用 lint 规则强制依赖方向；
- `core/package` 必须同时提供 Node 入口和浏览器入口。

## 理由

- 交付边界清楚：智能体链路和人侧链路可以分别推进；
- 人侧包可以延后，不阻塞智能体能力；
- 依赖方向可用工具强制，而不是靠约定；
- `core` 保持唯一业务实现，避免语义分叉。

## 后果

- `core/package` 需要维护两套入口，测试必须覆盖二者一致性；
- 跨包改动需要同步版本号；
- 内部子模块不能再作为独立包发布。

## 替代方案

- 保持按技术模块拆分：依赖清晰，但交付边界和受众不清楚。
- 拆成更多独立包（每个模块一个包）：依赖管理成本高，版本同步负担重。
- 单体包：最简单，但无法单独延后或发布人侧能力。
