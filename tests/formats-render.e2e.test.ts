import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readPsd, writePsd, type Psd } from 'ag-psd';
import { createProgram } from '@canvas-gui/agent/cli';
import { createScene } from '@canvas-gui/core/scene';
import { sha256OfBytes, sha256OfText } from '@canvas-gui/core/schema';
import { compileScene } from '@canvas-gui/core/compile';
import { renderBuild, writeBuild } from '@canvas-gui/core/render';
import { packPackage, readPngSize } from '@canvas-gui/core/package';
import { unpackPackage } from '@canvas-gui/core/package/browser';
import type { ProjectedScene } from '@canvas-gui/document';
import { encodePngRgba, writeFormatZip } from '@canvas-gui/formats-shared';
import { importSketch } from '@canvas-gui/formats-sketch';
import { importPsd } from '@canvas-gui/formats-psd';
import { convertDesign } from '@canvas-gui/formats-convert';
import { createNodePackagePreviewRenderer, resolveChromium } from '../packages/agent/src/cli/node-rasterizer.js';

const chromiumPath = await resolveChromium();

function mimeOf(file: string): string {
  if (file.endsWith('.png')) return 'image/png';
  if (file.endsWith('.jpg')) return 'image/jpeg';
  if (file.endsWith('.ttf')) return 'font/ttf';
  if (file.endsWith('.otf')) return 'font/otf';
  if (file.endsWith('.woff2')) return 'font/woff2';
  return 'application/octet-stream';
}

async function renderProjected(projected: ProjectedScene, root: string, name: string, executablePath: string) {
  const compiled = compileScene(
    projected.scene,
    {
      getSource: (sourcePath) => projected.sources.get(sourcePath),
      getAsset: (assetPath) => {
        const bytes = projected.assets.get(assetPath);
        return bytes ? { mime: mimeOf(assetPath), base64: Buffer.from(bytes).toString('base64') } : undefined;
      }
    },
    { assetMode: 'inline', title: name }
  );
  const buildDir = path.join(root, name);
  await writeBuild(buildDir, compiled.html);
  return { buildDir, compiled };
}

function sketchFixture(): Uint8Array {
  const png = encodePngRgba(8, 8, new Uint8Array(8 * 8 * 4).fill(180))!;
  const encoder = new TextEncoder();
  const document = { _class: 'document', do_objectID: 'doc-1', pages: [{ _ref: 'pages/p1' }] };
  const meta = { appVersion: '101' };
  const page = {
    _class: 'page',
    do_objectID: 'p1',
    name: 'Page 1',
    layers: [
      {
        _class: 'artboard',
        do_objectID: 'board-1',
        name: 'Board',
        frame: { x: 0, y: 0, width: 200, height: 120 },
        hasBackgroundColor: true,
        backgroundColor: { red: 0.97, green: 0.95, blue: 0.9, alpha: 1 },
        layers: [
          {
            _class: 'rectangle',
            do_objectID: 'rect-1',
            name: 'Banner',
            frame: { x: 16, y: 16, width: 168, height: 88 },
            fixedRadius: 12,
            style: {
              fills: [{ isEnabled: true, fillType: 0, color: { red: 0.2, green: 0.45, blue: 0.8, alpha: 1 } }]
            }
          },
          {
            _class: 'bitmap',
            do_objectID: 'img-1',
            name: 'Photo',
            frame: { x: 24, y: 24, width: 32, height: 32 },
            image: { _ref: 'images/photo.png' }
          },
          {
            _class: 'text',
            do_objectID: 'text-1',
            name: 'Title',
            frame: { x: 64, y: 44, width: 120, height: 36 },
            attributedString: {
              string: 'Sketch PoC',
              attributes: [
                {
                  location: 0,
                  length: 10,
                  attributes: {
                    MSAttributedStringFontAttribute: { attributes: { name: 'RenderTest', size: 20 } },
                    MSAttributedStringColorAttribute: { red: 1, green: 1, blue: 1, alpha: 1 }
                  }
                }
              ]
            }
          }
        ]
      }
    ]
  };
  return writeFormatZip(
    new Map([
      ['document.json', encoder.encode(JSON.stringify(document))],
      ['meta.json', encoder.encode(JSON.stringify(meta))],
      ['pages/p1.json', encoder.encode(JSON.stringify(page))],
      ['images/photo.png', png]
    ])
  );
}

function psdFixture(): Uint8Array {
  const pixels = (width: number, height: number, rgba: [number, number, number, number]) => {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
    return { width, height, data };
  };
  const psd: Psd = {
    width: 200,
    height: 120,
    channels: 3,
    bitsPerChannel: 8,
    colorMode: 3,
    children: [
      {
        name: 'Banner',
        top: 16,
        left: 16,
        right: 184,
        bottom: 104,
        opacity: 1,
        blendMode: 'normal',
        imageData: pixels(168, 88, [51, 115, 204, 255]),
        vectorFill: {
          name: 'Banner Fill',
          type: 'solid',
          colorStops: [{ color: { r: 51, g: 115, b: 204 }, location: 0, midpoint: 0.5 }],
          opacityStops: [{ opacity: 1, location: 0, midpoint: 0.5 }],
          smoothness: 1
        }
      },
      {
        name: 'Band',
        top: 24,
        left: 24,
        right: 56,
        bottom: 56,
        opacity: 1,
        blendMode: 'normal',
        imageData: pixels(32, 32, [230, 120, 60, 255])
      },
      {
        name: 'Title',
        top: 44,
        left: 64,
        right: 180,
        bottom: 80,
        opacity: 1,
        blendMode: 'normal',
        text: {
          text: 'PSD PoC',
          transform: [1, 0, 0, 1, 64, 44],
          style: {
            font: { name: 'RenderTest' },
            fontSize: 20,
            fillColor: { r: 255, g: 255, b: 255 }
          }
        }
      }
    ]
  };
  const out = writePsd(psd, { generateThumbnail: false });
  return out instanceof Uint8Array ? out : new Uint8Array(out);
}

let root: string;
// Original 5x7 glyphs for the two fixture titles. No system or private fonts required.
const fontBytes = new Uint8Array(await fs.readFile(new URL('./fixtures/RenderTest.ttf', import.meta.url)));

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'cg-formats-render-'));
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe.skipIf(!chromiumPath)('imported formats render through core compiler (e2e)', () => {
  it('renders SVG, Canvas and editable text by default for CLI package to PSD, with opt-outs', async () => {
    const scene = createScene({ canvas: { width: 120, height: 60 } });
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="12"/></svg>';
    const script = 'CG.registerCanvas("art", env => env.ctx.fillRect(0, 0, 32, 32))';
    const frame = { x: 0, y: 0, width: 32, height: 32 };
    const fontPath = 'assets/fonts/test.ttf';
    scene.assets = { fonts: [{ id: 'font', path: fontPath, mime: 'font/ttf', family: 'RenderTest', weight: 400,
      style: 'normal', license: 'test', source: 'fixture', sha256: sha256OfBytes(fontBytes) }] };
    scene.root.children.push(
      { type: 'svg', id: 'icon', frame, style: {}, source: { path: 'nodes/icon.svg', sha256: sha256OfText(svg) } },
      { type: 'canvas', id: 'art', frame: { ...frame, x: 40 }, style: {}, renderer: 'canvas2d', apiVersion: 1,
        seed: 1, source: { path: 'nodes/art.js', sha256: sha256OfText(script) } },
      { type: 'text', id: 'title', frame: { ...frame, x: 80 }, text: 'A', fontAsset: 'font', style: { fontSize: 20 } }
    );
    const input = path.join(root, 'poster.cgpkg');
    await fs.writeFile(input, packPackage({ scene, assets: new Map([[fontPath, fontBytes]]),
      sources: new Map([['nodes/icon.svg', svg], ['nodes/art.js', script]]), compiledHtml: '',
      preview: encodePngRgba(120, 60, new Uint8Array(120 * 60 * 4))!, renderReport: {},
      versions: { renderer: '1', compiler: '1' } }).bytes);
    async function convert(...flags: string[]) {
      const previous = process.exitCode;
      let response = '';
      try {
        const program = createProgram({ stdout: value => { response = value; }, stderr: () => {} });
        await program.parseAsync(['convert', '--input', input, '--to', 'psd', ...flags], { from: 'user' });
        const report = JSON.parse(response);
        expect(report.ok, response).toBe(true);
        return report;
      } finally {
        process.exitCode = previous;
      }
    }
    expect((await convert()).unsupported).toEqual([]);
    const psd = readPsd(await fs.readFile(path.join(root, 'poster.psd')), {
      skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true
    });
    for (const name of ['icon', 'art', 'title']) {
      const layer = psd.children!.find(l => l.name === name)!;
      expect(layer.right! - layer.left!).toBeGreaterThan(0);
      if (name === 'title') expect(layer.text?.text).toBe('A');
    }
    expect((await convert('--no-execute-canvas-scripts')).unsupported).toMatchObject([{ feature: 'scene.canvas' }]);
    expect((await convert('--no-rasterize')).unsupported).toMatchObject([{ feature: 'scene.svg' }, { feature: 'scene.canvas' }]);
    expect((await convert('--rasterize-text')).unsupported).toEqual([]);
    expect(readPsd(await fs.readFile(path.join(root, 'poster.psd')), {
      skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true
    }).children!.some(layer => layer.text)).toBe(false);
  }, 120_000);

  it('exports a readable cgpkg with a Chromium preview', async () => {
    const converted = await convertDesign(sketchFixture(), { from: 'sketch', to: 'cgpkg', fileName: 'poc.sketch',
      renderPreview: createNodePackagePreviewRenderer(chromiumPath!) });
    expect(converted.errors).toEqual([]);
    const unpacked = unpackPackage(converted.data!.bytes);
    expect(unpacked.errors).toEqual([]);
    expect(readPngSize(unpacked.data!.preview)).toEqual({ width: 200, height: 120 });
  }, 120_000);

  it('imports Sketch to UDD, projects and renders deterministically', async () => {
    const imported = await importSketch(sketchFixture(), { fileName: 'poc.sketch' });
    expect(imported.ok).toBe(true);
    const { projectUddToScene } = await import('@canvas-gui/document');
    const projected = await projectUddToScene(imported.data!.document, {
      assets: imported.data!.assets,
      defaultFont: { family: 'RenderTest', bytes: fontBytes, weight: 400, license: 'test fixture' }
    });
    expect(projected.ok).toBe(true);
    const data = projected.data!;
    const { buildDir, compiled } = await renderProjected(data, root, 'sketch', chromiumPath);
    expect(compiled.width).toBe(200);
    expect(compiled.height).toBe(120);
    const first = await renderBuild({ buildDir, width: 200, height: 120, executablePath: chromiumPath });
    expect(first.errors).toEqual([]);
    expect(first.ok).toBe(true);
    expect(readPngSize(first.png!)).toEqual({ width: 200, height: 120 });
    const second = await renderBuild({ buildDir, width: 200, height: 120, executablePath: chromiumPath });
    expect(second.sha256).toBe(first.sha256);
  }, 120_000);

  it('imports PSD to UDD, projects and renders', async () => {
    const imported = await importPsd(psdFixture(), { fileName: 'poc.psd' });
    expect(imported.ok).toBe(true);
    const { projectUddToScene } = await import('@canvas-gui/document');
    const projected = await projectUddToScene(imported.data!.document, {
      assets: imported.data!.assets,
      defaultFont: { family: 'RenderTest', bytes: fontBytes, weight: 400, license: 'test fixture' }
    });
    expect(projected.ok).toBe(true);
    const { buildDir } = await renderProjected(projected.data!, root, 'psd', chromiumPath);
    const rendered = await renderBuild({ buildDir, width: 200, height: 120, executablePath: chromiumPath });
    expect(rendered.errors).toEqual([]);
    expect(rendered.ok).toBe(true);
    expect(readPngSize(rendered.png!)).toEqual({ width: 200, height: 120 });
  }, 120_000);

  it('renders converted Sketch -> PSD and PSD -> Sketch outputs through Chromium', async () => {
    const { projectUddToScene } = await import('@canvas-gui/document');
    const convertedToPsd = await convertDesign(sketchFixture(), {
      from: 'sketch',
      to: 'psd',
      fileName: 'poc.sketch'
    });
    expect(convertedToPsd.ok).toBe(true);
    const importedPsd = await importPsd(convertedToPsd.data!.bytes, { fileName: 'poc.psd' });
    expect(importedPsd.ok).toBe(true);
    const projectedPsd = await projectUddToScene(importedPsd.data!.document, {
      assets: importedPsd.data!.assets,
      defaultFont: { family: 'RenderTest', bytes: fontBytes, weight: 400, license: 'test fixture' }
    });
    expect(projectedPsd.ok).toBe(true);
    const psdBuild = await renderProjected(projectedPsd.data!, root, 'converted-psd', chromiumPath);
    const renderedPsd = await renderBuild({ buildDir: psdBuild.buildDir, width: 200, height: 120, executablePath: chromiumPath });
    expect(renderedPsd.ok).toBe(true);
    expect(readPngSize(renderedPsd.png!)).toEqual({ width: 200, height: 120 });

    const convertedToSketch = await convertDesign(psdFixture(), {
      from: 'psd',
      to: 'sketch',
      fileName: 'poc.psd'
    });
    expect(convertedToSketch.ok).toBe(true);
    const importedSketch = await importSketch(convertedToSketch.data!.bytes, { fileName: 'poc.sketch' });
    expect(importedSketch.ok).toBe(true);
    const projectedSketch = await projectUddToScene(importedSketch.data!.document, {
      assets: importedSketch.data!.assets,
      defaultFont: { family: 'RenderTest', bytes: fontBytes, weight: 400, license: 'test fixture' }
    });
    expect(projectedSketch.ok).toBe(true);
    const sketchBuild = await renderProjected(projectedSketch.data!, root, 'converted-sketch', chromiumPath);
    const renderedSketch = await renderBuild({
      buildDir: sketchBuild.buildDir,
      width: 200,
      height: 120,
      executablePath: chromiumPath
    });
    expect(renderedSketch.ok).toBe(true);
    expect(readPngSize(renderedSketch.png!)).toEqual({ width: 200, height: 120 });
  }, 120_000);
});
