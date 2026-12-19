import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const r = (p: string) => path.resolve(here, p);

/**
 * `web` only depends on the browser-safe core subpaths and the widget metadata.
 * Aliases point at source so the app never needs a prior `tsc -b`.
 */
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      { find: /^@canvas-gui\/core\/schema$/, replacement: r('../core/src/schema/index.ts') },
      { find: /^@canvas-gui\/core\/compile$/, replacement: r('../core/src/compiler/index.ts') },
      { find: /^@canvas-gui\/core\/package\/browser$/, replacement: r('../core/src/package/browser.ts') },
      { find: /^@canvas-gui\/widget$/, replacement: r('../widget/src/index.ts') }
    ]
  },
  server: { host: true, port: 5173 },
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: true }
});
