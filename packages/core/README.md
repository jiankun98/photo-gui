# @canvas-gui/core

场景模型、编译、渲染和 `.cgpkg` 读写的基础包。先安装并构建仓库依赖，再从对应子路径导入。

| 入口 | 用途 |
| --- | --- |
| `@canvas-gui/core/schema` | 场景类型、校验、错误与通用工具 |
| `@canvas-gui/core/scene` | 创建和修改场景、工作区读写 |
| `@canvas-gui/core/compile` | 将场景编译为 HTML |
| `@canvas-gui/core/render` | 使用 Chromium 渲染 PNG、检查画面 |
| `@canvas-gui/core/package` | Node 端 `.cgpkg` 读写 |
| `@canvas-gui/core/package/browser` | 浏览器和 Worker 中的字节读写 |

```ts
import { createScene } from '@canvas-gui/core/scene';
import { validateScene } from '@canvas-gui/core/schema';

const scene = createScene({
  canvas: { width: 800, height: 600, unit: 'px', colorSpace: 'srgb', deviceScaleFactor: 1, background: '#fff' }
});
const result = validateScene(scene);
if (!result.ok) console.error(result.errors);
```

编译需要通过 `getSource` 和 `getAsset` 提供场景引用的资源。渲染可用 `renderBuild`，并通过 `executablePath` 或 `CG_CHROMIUM_EXECUTABLE` 指定浏览器路径。
