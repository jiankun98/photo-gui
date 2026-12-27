import { describe, expect, it } from 'vitest';
import { createScene } from '@canvas-gui/core/scene';
import { sha256OfBytes, sha256OfText, type Scene } from '@canvas-gui/core/schema';
import {
  packPackage,
  unpackPackage as unpackNode,
  readZip,
  scanZip
} from '@canvas-gui/core/package';
import { unpackPackage as unpackBrowser, packPackage as packBrowser } from '@canvas-gui/core/package/browser';
import { makePng } from './helpers/png.js';

function scene(): Scene {
  const base = createScene({ canvas: { width: 64, height: 48, background: '#f5f1e8' } });
  base.assets = {
    fonts: [
      {
        id: 'font-main',
        path: 'assets/fonts/main.woff2',
        mime: 'font/woff2',
        sha256: '0'.repeat(64),
        family: 'Example Display',
        weight: 400,
        style: 'normal',
        license: 'user-supplied',
        source: 'internal'
      }
    ],
    images: []
  };
  base.styles = [{ id: 'main-style', source: { path: 'nodes/main.css', sha256: '0'.repeat(64) } }];
  base.root.children = [
    {
      id: 'hero-title',
      type: 'text',
      frame: { x: 4, y: 4, width: 40, height: 20 },
      text: '冬至',
      fontAsset: 'font-main',
      style: { fontSize: 24, color: '#1d1a16' }
    }
  ];
  return base;
}

async function buildInput() {
  const target = scene();
  const css = '[data-cg-id="hero-title"] { color: #1d1a16; }';
  target.styles![0]!.source = { path: 'nodes/main.css', sha256: sha256OfText(css) };
  const fontBytes = new Uint8Array([1, 2, 3, 4]);
  target.assets!.fonts![0]!.sha256 = sha256OfBytes(fontBytes);

  return {
    scene: target,
    sources: new Map<string, string>([['nodes/main.css', css]]),
    assets: new Map<string, Uint8Array>([['assets/fonts/main.woff2', fontBytes]]),
    preview: makePng(64, 48),
    compiledHtml: '<!DOCTYPE html><html><body><div id="cg-host"></div></body></html>',
    renderReport: { ok: true, renderer: { version: '0.1.0', chromium: '143.0.0.0' } },
    versions: { compiler: '0.1.0', renderer: '0.1.0', chromium: '143.0.0.0' },
    createdAt: '2026-12-19T00:00:00.000Z'
  };
}

describe('package round trip', () => {
  it('packs and verifies losslessly', async () => {
    const input = await buildInput();
    const packed = packPackage(input);
    const result = unpackNode(packed.bytes);

    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.data?.scene.root.children[0]?.id).toBe('hero-title');
    expect(result.data?.manifest.canvas).toEqual({ width: 64, height: 48, deviceScaleFactor: 1 });
    expect(result.data?.files.get('nodes/main.css')).toBeDefined();
  });

  it('is deterministic', async () => {
    const input = await buildInput();
    const a = packPackage(input).bytes;
    const b = packPackage(input).bytes;
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });

  it('gives identical verification results in the Node and browser entries', async () => {
    const input = await buildInput();
    const nodeBytes = packPackage(input).bytes;
    const browserBytes = packBrowser(input).bytes;
    expect(Buffer.from(nodeBytes).equals(Buffer.from(browserBytes))).toBe(true);

    const nodeResult = unpackNode(nodeBytes);
    const browserResult = unpackBrowser(browserBytes);
    expect(browserResult.ok).toBe(nodeResult.ok);
    expect(browserResult.errors).toEqual(nodeResult.errors);
    expect(browserResult.warnings).toEqual(nodeResult.warnings);
  });

  it('rejects a tampered archive', async () => {
    const input = await buildInput();
    const packed = packPackage(input);
    const files = readZip(packed.bytes).files;
    files.set('nodes/main.css', new TextEncoder().encode('[data-cg-id="hero-title"] { color: red; }'));
    const { writeDeterministicZip } = await import('@canvas-gui/core/package');
    const tampered = writeDeterministicZip(files);
    const result = unpackNode(tampered);
    expect(result.ok).toBe(false);
    expect(result.errors.some((error) => error.code === 'PACKAGE_CHECKSUM_MISMATCH')).toBe(true);
  });

  it('rejects unsafe entry paths without decompressing', async () => {
    const { writeDeterministicZip } = await import('@canvas-gui/core/package');
    const files = new Map<string, Uint8Array>([['../escape.txt', new TextEncoder().encode('x')]]);
    const bytes = writeDeterministicZip(files);
    const scan = scanZip(bytes);
    expect(scan.errors.some((error) => error.code === 'PACKAGE_PATH_UNSAFE')).toBe(true);
    expect(readZip(bytes).files.size).toBe(0);
  });

  it('rejects a preview that does not match the canvas', async () => {
    const input = await buildInput();
    input.preview = makePng(32, 32);
    expect(() => packPackage(input)).toThrowError(/preview\.png/);
  });
});
