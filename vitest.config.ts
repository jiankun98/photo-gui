import { defineConfig } from "vitest/config";
import path from "node:path";

const r = (p: string) => path.resolve(process.cwd(), p);

export default defineConfig({
  resolve: {
    alias: [
      { find: '@canvas-gui/formats-psd/importer', replacement: r('packages/formats/psd/src/importer.ts') },
      { find: '@canvas-gui/formats-sketch/importer', replacement: r('packages/formats/sketch/src/importer.ts') },
      { find: /^@canvas-gui\/core\/schema$/, replacement: r("packages/core/src/schema/index.ts") },
      { find: /^@canvas-gui\/core\/scene$/, replacement: r("packages/core/src/scene/index.ts") },
      { find: /^@canvas-gui\/core\/compile$/, replacement: r("packages/core/src/compiler/index.ts") },
      { find: /^@canvas-gui\/core\/render$/, replacement: r("packages/core/src/renderer/index.ts") },
      { find: /^@canvas-gui\/core\/package\/browser$/, replacement: r("packages/core/src/package/browser.ts") },
      { find: /^@canvas-gui\/core\/package$/, replacement: r("packages/core/src/package/index.ts") },
      { find: /^@canvas-gui\/widget$/, replacement: r("packages/widget/src/index.ts") },
      { find: /^@canvas-gui\/document$/, replacement: r("packages/document/src/index.ts") },
      { find: /^@canvas-gui\/formats-shared$/, replacement: r("packages/formats/shared/src/index.ts") },
      { find: /^@canvas-gui\/formats-sketch$/, replacement: r("packages/formats/sketch/src/index.ts") },
      { find: /^@canvas-gui\/formats-psd$/, replacement: r("packages/formats/psd/src/index.ts") },
      { find: /^@canvas-gui\/formats-figma$/, replacement: r("packages/formats/figma/src/index.ts") },
      { find: /^@canvas-gui\/formats-convert$/, replacement: r("packages/formats/convert/src/index.ts") },
      { find: /^@canvas-gui\/agent\/sdk$/, replacement: r("packages/agent/src/sdk/index.ts") },
      { find: /^@canvas-gui\/agent\/cli$/, replacement: r("packages/agent/src/cli/index.ts") },
      { find: /^@canvas-gui\/agent\/mcp$/, replacement: r("packages/agent/src/mcp/index.ts") }
    ]
  },
  test: {
    include: ["tests/**/*.test.ts"],
    exclude: ["tests/examples/**", "tests/**/node_modules/**"],
    testTimeout: 60000,
    hookTimeout: 60000,
    pool: "forks"
  }
});
