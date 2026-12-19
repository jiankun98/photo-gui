import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderBuild } from '@canvas-gui/core/render';

let buildDir: string;

beforeEach(async () => {
  buildDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cg-renderer-'));
  await fs.writeFile(path.join(buildDir, 'index.html'), '<!DOCTYPE html><html><body></body></html>', 'utf8');
});

afterEach(async () => {
  await fs.rm(buildDir, { recursive: true, force: true });
});

function tcpServerCount(): number {
  const info = (process as unknown as { getActiveResourcesInfo?: () => string[] }).getActiveResourcesInfo?.() ?? [];
  return info.filter((resource) => resource === 'TCPSERVERWRAP').length;
}

describe('renderer resource hygiene', () => {
  it('does not leak the loopback server when the browser cannot be launched', async () => {
    const before = tcpServerCount();

    const result = await renderBuild({
      buildDir,
      width: 10,
      height: 10,
      executablePath: path.join(buildDir, 'definitely-not-a-browser.exe')
    });

    expect(result.ok).toBe(false);
    expect(result.errors[0]?.code).toBe('RENDER_FAILED');

    // A leaked server would keep the event loop alive and hang the caller process.
    expect(tcpServerCount()).toBe(before);
  }, 30_000);
});
