import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const r = (p: string) => path.resolve(here, p);

/**
 * `web` only depends on the browser-safe core subpaths, the widget metadata and the
 * format adapters. Aliases point at source so the app never needs a prior `tsc -b`.
 */
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      { find: '@canvas-gui/formats-psd/importer', replacement: r('../formats/psd/src/importer.ts') },
      { find: '@canvas-gui/formats-sketch/importer', replacement: r('../formats/sketch/src/importer.ts') },
      { find: /^@canvas-gui\/core\/schema$/, replacement: r('../core/src/schema/index.ts') },
      { find: /^@canvas-gui\/core\/compile$/, replacement: r('../core/src/compiler/index.ts') },
      { find: /^@canvas-gui\/core\/package\/browser$/, replacement: r('../core/src/package/browser.ts') },
      { find: /^@canvas-gui\/widget$/, replacement: r('../widget/src/index.ts') },
      { find: /^@canvas-gui\/document$/, replacement: r('../document/src/index.ts') },
      { find: /^@canvas-gui\/formats-shared$/, replacement: r('../formats/shared/src/index.ts') },
      { find: /^@canvas-gui\/formats-psd$/, replacement: r('../formats/psd/src/index.ts') },
      { find: /^@canvas-gui\/formats-sketch$/, replacement: r('../formats/sketch/src/index.ts') },
      { find: /^@canvas-gui\/formats-figma$/, replacement: r('../formats/figma/src/index.ts') },
      { find: /^@canvas-gui\/formats-convert$/, replacement: r('../formats/convert/src/index.ts') }
    ]
  },
  server: { host: true, port: 5173 },
  build: {
    target: 'esnext',
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (/\/node_modules\/(acorn|css-tree|ajv|ajv-formats)\//.test(id)) return 'validators';
        }
      }
    }
  }
});
