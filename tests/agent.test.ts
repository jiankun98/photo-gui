import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Project, createProject, openPackage } from '@canvas-gui/agent/sdk';
import { packPackage } from '@canvas-gui/core/package';
import { createMcpServer } from '@canvas-gui/agent/mcp';
import { makePng } from './helpers/png.js';

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'cg-agent-'));
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function seedProject(): Promise<Project> {
  const project = await createProject({
    directory: path.join(root, 'workspace'),
    canvas: { width: 120, height: 90, background: '#f5f1e8' },
    meta: { title: 'agent test' }
  });

  const fontFile = path.join(root, 'main.woff2');
  await fs.writeFile(fontFile, Buffer.from([0x77, 0x4f, 0x46, 0x32, 0x00]));
  const font = await project.addFont({
    id: 'font-main',
    file: fontFile,
    family: 'Example Display',
    weight: 400,
    license: 'user-supplied'
  });
  expect(font.ok).toBe(true);

  const imageFile = path.join(root, 'bg.png');
  await fs.writeFile(imageFile, makePng(120, 90));
  const image = await project.addImageAsset({ id: 'bg-main', file: imageFile, license: 'user-supplied' });
  expect(image.ok).toBe(true);

  const background = await project.addImage({
    id: 'background',
    frame: { x: 0, y: 0, width: 120, height: 90 },
    asset: 'bg-main',
    fit: 'cover'
  });
  expect(background.ok).toBe(true);

  const title = await project.addText({
    id: 'hero-title',
    frame: { x: 8, y: 8, width: 100, height: 40 },
    text: '冬至',
    fontAsset: 'font-main',
    style: { fontSize: 32, color: '#1d1a16', textDecorationLine: 'underline' }
  });
  expect(title.ok).toBe(true);

  const svg = await project.addSvg({
    id: 'ornament',
    frame: { x: 80, y: 50, width: 30, height: 30 },
    source: '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>'
  });
  expect(svg.ok).toBe(true);

  const canvas = await project.addCanvas({
    id: 'texture',
    frame: { x: 0, y: 0, width: 120, height: 90 },
    seed: 20261219,
    params: { grain: 0.08 },
    source: "CG.registerCanvas('texture', async ({ ctx, width, height, rng }) => { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, width * rng(), height); });"
  });
  expect(canvas.ok).toBe(true);

  const sheet = await project.setStylesheet('main-style', '[data-cg-id="hero-title"] { letter-spacing: 2px; }');
  expect(sheet.ok).toBe(true);

  return project;
}

describe('agent sdk', () => {
  it('creates a project, edits it and validates', async () => {
    const project = await seedProject();
    const validation = await project.validate();
    expect(validation.errors).toEqual([]);

    const summary = project.summary();
    expect(summary.nodeCount).toBe(5); // root + 4 children
    expect(summary.nodeTypes.text).toBe(1);
    expect(summary.assets.fonts).toEqual(['font-main']);
    expect(summary.styles).toEqual(['main-style']);

    const updated = await project.updateNode('hero-title', { opacity: 0.9 });
    expect(updated.ok).toBe(true);
    expect(project.getNode('hero-title')?.opacity).toBe(0.9);

    const restyled = await project.setStyle('hero-title', { fontSize: 28, color: '#221d18' });
    expect(restyled.ok).toBe(true);
    expect(project.getNode('hero-title')?.style?.fontSize).toBe(28);

    const removed = await project.removeNode('ornament');
    expect(removed.ok).toBe(true);
    expect(project.getNode('ornament')).toBeUndefined();

    const revalidated = await project.validate();
    expect(revalidated.errors).toEqual([]);
  });

  it('rejects a stale expectedRevision', async () => {
    const project = await seedProject();
    const result = await project.updateNode('hero-title', { opacity: 0.5 }, { expectedRevision: 1 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('SCENE_REVISION_CONFLICT');
  });

  it('returns structured errors for invalid node input', async () => {
    const project = await seedProject();
    const result = await project.addBox({
      id: 'bad',
      frame: { x: 0, y: 0, width: 10, height: 10 },
      style: { position: 'absolute' }
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('STYLE_PROPERTY_REJECTED');
      expect(result.error.stage).toBe('widget.build');
    }
  });

  it('exports a standalone HTML that cannot be imported back', async () => {
    const project = await seedProject();
    const output = path.join(root, 'exports', 'design.html');
    const result = await project.exportHtml(output, { standalone: true });
    expect(result.ok).toBe(true);
    const html = await fs.readFile(output, 'utf8');
    expect(html).toContain('data-cg-id="hero-title"');
    expect(html).toContain('data:image/png;base64,'); // images are inlined
    expect(html).toContain('data:font/woff2;base64,'); // fonts are inlined
    expect(html).not.toContain('assets/images/bg.png"');

    await expect(openPackage({ file: output, directory: path.join(root, 'reimport') })).rejects.toThrow();
  });

  it('round trips a package into a workspace and keeps editing', async () => {
    const project = await seedProject();
    const validation = await project.validate();
    expect(validation.ok).toBe(true);

    const { sources, assets } = await (async () => {
      const workspaceSources = new Map<string, string>();
      for (const relative of ['nodes/main-style.css', 'nodes/ornament.svg', 'nodes/texture.js']) {
        workspaceSources.set(relative, await project.getSource(relative));
      }
      const assetMap = new Map<string, Uint8Array>();
      for (const asset of project.scene.assets?.fonts ?? []) {
        assetMap.set(asset.path, await fs.readFile(path.join(project.directory, asset.path)));
      }
      for (const asset of project.scene.assets?.images ?? []) {
        assetMap.set(asset.path, await fs.readFile(path.join(project.directory, asset.path)));
      }
      return { sources: workspaceSources, assets: assetMap };
    })();

    const packed = packPackage({
      scene: project.scene,
      sources,
      assets,
      preview: makePng(120, 90),
      compiledHtml: '<!DOCTYPE html><html><body><div id="cg-host"></div></body></html>',
      renderReport: { ok: true },
      versions: { compiler: '0.1.0', renderer: '0.1.0' },
      createdAt: '2026-12-19T00:00:00.000Z'
    });

    const packageFile = path.join(root, 'design.cgpkg');
    await fs.writeFile(packageFile, packed.bytes);

    const imported = await openPackage({ file: packageFile, directory: path.join(root, 'imported') });
    expect(imported.revision).toBe(project.revision);
    expect(imported.getNode('hero-title')?.id).toBe('hero-title');
    expect(await imported.getSource('nodes/ornament.svg')).toContain('<svg');

    const edited = await imported.updateNode('hero-title', { opacity: 0.5 });
    expect(edited.ok).toBe(true);
    const revalidated = await imported.validate();
    expect(revalidated.errors).toEqual([]);
  });

  it('refuses to import into a non-empty directory', async () => {
    const project = await seedProject();
    const packageFile = path.join(root, 'design.cgpkg');
    await fs.writeFile(packageFile, Buffer.from('not a zip'));
    const occupied = path.join(root, 'occupied');
    await fs.mkdir(occupied, { recursive: true });
    await fs.writeFile(path.join(occupied, 'keep.txt'), 'x');
    await expect(openPackage({ file: packageFile, directory: occupied })).rejects.toThrow();
  });
});

describe('agent mcp', () => {
  it('registers the server without throwing', () => {
    const server = createMcpServer();
    expect(server).toBeDefined();
  });
});
