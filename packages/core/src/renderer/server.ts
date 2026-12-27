/**
 * Loopback-only static server for the render build directory.
 * The renderer never touches the host file system through the browser: pages can only
 * read files that were materialized into this build directory.
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.wasm': 'application/wasm',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8'
};

export interface StaticServer {
  url: string;
  close(): Promise<void>;
}

export async function startStaticServer(rootDir: string): Promise<StaticServer> {
  const root = path.resolve(rootDir);

  const server = http.createServer((req, res) => {
    void (async () => {
      try {
        const requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
        const decoded = decodeURIComponent(requestUrl.pathname);
        const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
        const target = path.resolve(root, relative);
        if (target !== root && !target.startsWith(root + path.sep)) {
          res.writeHead(403).end('forbidden');
          return;
        }
        const data = await fs.readFile(target);
        const mime = MIME[path.extname(target).toLowerCase()] ?? 'application/octet-stream';
        res.writeHead(200, { 'content-type': mime, 'cache-control': 'no-store' });
        res.end(data);
      } catch {
        res.writeHead(404).end('not found');
      }
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error('static server did not bind to a TCP port');
  }

  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}
