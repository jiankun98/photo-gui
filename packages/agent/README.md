# @canvas-gui/agent

通过 Node SDK、CLI 或 MCP 创建、编辑、渲染和导出场景。项目工作区保存场景及其资源。

## SDK

```ts
import { Project } from '@canvas-gui/agent/sdk';

const project = await Project.create({ directory: './demo-project', canvas: { width: 800, height: 600 } });
const result = await project.addBox({
  id: 'card',
  frame: { x: 40, y: 40, width: 320, height: 160 },
  style: { backgroundColor: '#2367dd' }
});
if (!result.ok) throw new Error(result.error.message);
console.log(project.summary());
```

已有工作区用 `Project.open`，已有设计包用 `Project.importPackage`。修改方法默认保存场景，返回值包含版本、变更和警告。`render`、`exportPng` 和 `exportPackage` 需要 Chromium。

## CLI 与 MCP

构建后从仓库根目录运行

```bash
pnpm cg --help
pnpm cg convert --help
pnpm cg scene get --project ./demo-project
pnpm cg export html --project ./demo-project --output ./demo.html
pnpm cg-mcp
```

CLI 默认输出 JSON。MCP 通过标准输入输出连接客户端，入口为 `@canvas-gui/agent/mcp`。格式转换方法也从 SDK 导出。
