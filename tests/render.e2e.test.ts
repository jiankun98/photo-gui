import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createProject, openPackage, type Project } from '@canvas-gui/agent/sdk';
import { readPngSize } from '@canvas-gui/core/package';
import { makePng } from './helpers/png.js';

const CANDIDATES = [
  process.env.CG_CHROMIUM_EXECUTABLE,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].filter((candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0);

async function resolveChromium(): Promise<string | undefined> {
  for (const candidate of CANDIDATES) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // try the next candidate
    }
  }
  return undefined;
}

let root: string;
let chromiumPath: string | undefined;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'cg-render-'));
  chromiumPath = await resolveChromium();
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function seed(): Promise<Project> {
  const project = await createProject({
    directory: path.join(root, 'workspace'),
    canvas: { width: 160, height: 120, background: '#f5f1e8' }
  });

  const imageFile = path.join(root, 'bg.png');
  await fs.writeFile(imageFile, makePng(160, 120, [245, 241, 232, 255]));
  await project.addImageAsset({ id: 'bg-main', file: imageFile, license: 'user-supplied' });

  await project.addImage({ id: 'background', frame: { x: 0, y: 0, width: 160, height: 120 }, asset: 'bg-main' });
  await project.addBox({
    id: 'panel',
    frame: { x: 16, y: 16, width: 128, height: 88 },
    clip: { type: 'rect', radius: 12 },
    style: { background: 'linear-gradient(135deg, #fff8e8, #f5e6c8)', border: '2px solid #1d1a16' }
  });
  await project.addSvg({
    id: 'ornament',
    frame: { x: 40, y: 30, width: 80, height: 80 },
    source: '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="#b5432f"/></svg>'
  });
  await project.addCanvas({
    id: 'texture',
    frame: { x: 0, y: 0, width: 160, height: 120 },
    seed: 20261219,
    source:
      "CG.registerCanvas('texture', async ({ ctx, width, height, rng }) => { ctx.fillStyle = 'rgba(0,0,0,0.08)'; ctx.fillRect(0, 0, width * rng(), height); });"
  });

  return project;
}

describe('render pipeline (e2e)', () => {
  it('renders a deterministic PNG', async () => {
    if (!chromiumPath) {
      console.warn('skipping: no Chromium executable found (set CG_CHROMIUM_EXECUTABLE)');
      return;
    }
    const project = await seed();
    const validation = await project.validate();
    expect(validation.errors).toEqual([]);

    const first = await project.render({ output: path.join(root, 'first.png'), executablePath: chromiumPath });
    expect(first.errors).toEqual([]);
    expect(first.ok).toBe(true);

    const bytes = await fs.readFile(path.join(root, 'first.png'));
    const size = readPngSize(new Uint8Array(bytes));
    expect(size).toEqual({ width: 160, height: 120 });

    const second = await project.render({ output: path.join(root, 'second.png'), executablePath: chromiumPath });
    expect(second.sha256).toBe(first.sha256);
  }, 120_000);

  it('inspects the rendered stage', async () => {
    if (!chromiumPath) {
      console.warn('skipping: no Chromium executable found (set CG_CHROMIUM_EXECUTABLE)');
      return;
    }
    const project = await seed();
    const result = await project.inspect('panel', { executablePath: chromiumPath });
    expect(result.errors).toEqual([]);
    expect(result.stage).toEqual({ width: 160, height: 120 });
    expect(result.nodes?.[0]?.id).toBe('panel');
  }, 120_000);

  it('exports a .cgpkg and re-imports it losslessly', async () => {
    if (!chromiumPath) {
      console.warn('skipping: no Chromium executable found (set CG_CHROMIUM_EXECUTABLE)');
      return;
    }
    const project = await seed();
    const output = path.join(root, 'exports', 'design.cgpkg');
    const exported = await project.exportPackage(output, { executablePath: chromiumPath });
    expect(exported.errors).toEqual([]);
    expect(exported.ok).toBe(true);

    const imported = await openPackage({ file: output, directory: path.join(root, 'imported') });
    expect(imported.revision).toBe(project.revision);
    expect(imported.summary().nodeCount).toBe(project.summary().nodeCount);
    expect(await imported.getSource('nodes/ornament.svg')).toContain('<svg');

    const edited = await imported.updateNode('panel', { opacity: 0.8 });
    expect(edited.ok).toBe(true);
    expect((await imported.validate()).errors).toEqual([]);
  }, 120_000);
});
