import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { writePsd, type Psd } from 'ag-psd';
import { packPackage, unpackPackage } from '@canvas-gui/core/package/browser';
import { sha256OfBytes } from '@canvas-gui/core/schema';
import { createUddDocument, MemoryAssetStore, projectUddToScene } from '@canvas-gui/document';
import { convertDesign, exportDesign, importSceneToUdd, conversionCapabilities } from '@canvas-gui/formats-convert';
import { encodePngRgba, normalizeSvgPath } from '@canvas-gui/formats-shared';
import { importPsd } from '@canvas-gui/formats-psd';

function preview(width: number, height: number): Uint8Array {
  return encodePngRgba(width, height, new Uint8Array(width * height * 4).fill(255))!;
}

describe('format conversion regressions', () => {
  it('maps CSS backgrounds, borders, shadows, groups and image fitting', async () => {
    const image = preview(2, 2);
    const scene = {
      format: 'canvas-gui.scene', schemaVersion: 1, revision: 1,
      canvas: { width: 40, height: 30, background: '#fff' },
      root: { id: 'root', type: 'group', frame: { x: 0, y: 0, width: 40, height: 30 }, children: [
        { id: 'group', type: 'group', frame: { x: 2, y: 3, width: 30, height: 20 },
          style: { '--panel': '#123456', 'background-color': 'var(--panel)', border: '2px solid #abcdef', boxShadow: '1px 2px 4px #000' }, children: [
            { id: 'gradient', type: 'box', frame: { x: 1, y: 1, width: 10, height: 10 },
              style: { 'background-image': 'linear-gradient(90deg, var(--panel), #00f)', borderRadius: '2px 4px' } },
            { id: 'photo', type: 'image', asset: 'photo', fit: 'contain', position: 'left top',
              frame: { x: 12, y: 1, width: 10, height: 10 } }
          ] }
      ] },
      assets: { images: [{ id: 'photo', path: 'assets/photo.png', mime: 'image/png', sha256: sha256OfBytes(image),
        width: 2, height: 2, license: 'test', source: 'test' }], fonts: [] }
    } as const;
    const packed = packPackage({ scene: scene as never, sources: new Map(), assets: new Map([['assets/photo.png', image]]),
      preview: preview(40, 30), compiledHtml: '<html></html>', renderReport: {}, versions: { compiler: 'test', renderer: 'test' } });
    const unpacked = unpackPackage(packed.bytes);
    expect(unpacked.ok).toBe(true);
    const unchanged = await convertDesign(packed.bytes, { to: 'cgpkg' });
    expect(unchanged.ok).toBe(true);
    expect(unchanged.data!.bytes).toEqual(packed.bytes);
    const result = await importSceneToUdd(unpacked.data!, { fileName: 'test.cgpkg', sha256: 'a'.repeat(64), byteLength: packed.bytes.length });
    expect(result.ok).toBe(true);
    const group = result.data!.document.pages[0]!.children[0]!.children![0]!;
    expect(group.effects?.[0]).toMatchObject({ type: 'shadow', x: 1, y: 2, blur: 4 });
    const [background, gradient, photo] = group.children!;
    expect(background).toMatchObject({ kind: 'shape', fills: [{ type: 'solid', color: '#123456' }], strokes: [{ width: 2 }] });
    expect(gradient).toMatchObject({ kind: 'shape', fills: [{ type: 'gradient', gradientType: 'linear' }], cornerRadius: [2, 4, 2, 4] });
    expect(photo).toMatchObject({ kind: 'image', image: { fit: 'contain', position: 'left top' } });
  });

  it('exports an actual cgpkg and requires a renderer', async () => {
    const document = createUddDocument({ format: 'sketch', fileName: 'test.sketch', mime: 'application/vnd.sketch',
      sha256: 'a'.repeat(64), byteLength: 1, importer: 'test', importerVersion: '1' });
    document.pages = [{ id: 'page', name: 'Page', children: [{ id: 'board', kind: 'frame', name: 'Board',
      frame: { x: 0, y: 0, width: 20, height: 10 }, opacity: 1, visible: true, locked: false,
      children: [{ id: 'text', kind: 'text', name: 'Text', frame: { x: 0, y: 0, width: 10, height: 10 },
        opacity: 1, visible: true, locked: false, text: { runs: [{ text: 'Hi', style: { fontFamily: 'Example', fontSize: 8, lineHeight: 10 } }] } }] }] }];
    const missing = await exportDesign(document, { to: 'cgpkg' });
    expect(missing.ok).toBe(false);
    expect(missing.errors[0]?.code).toBe('CGPKG_RENDERER_REQUIRED');
    expect(conversionCapabilities().find((pair) => pair.from === 'sketch' && pair.to === 'cgpkg')?.supported).toBe(false);
    const result = await exportDesign(document, { to: 'cgpkg', renderPreview: async (scene, html) => {
      expect(html).toContain('Hi');
      return { preview: preview(scene.canvas.width, scene.canvas.height), report: { ok: true }, rendererVersion: 'test' };
    } });
    expect(result.ok).toBe(true);
    const unpacked = unpackPackage(result.data!.bytes);
    expect(unpacked.errors).toEqual([]);
    expect(unpacked.ok).toBe(true);
    expect(unpacked.data!.scene.canvas).toMatchObject({ width: 20, height: 10 });
    expect(result.data!.degraded.some((entry) => entry.feature === 'font.bytes-missing')).toBe(true);
  });

  it('normalizes quadratic, smooth and arc paths for native exporters', () => {
    expect(normalizeSvgPath('M0 0 Q 3 6 6 0 T 12 0')).toBe('M 0 0 C 2 4 4 4 6 0 C 8 -4 10 -4 12 0');
    expect(normalizeSvgPath('m 0 0 c 1 0 2 1 3 1 s 2 1 3 0')).toBe('M 0 0 C 1 0 2 1 3 1 C 4 1 5 2 6 1');
    const arc = normalizeSvgPath('M 0 0 A 10 10 0 0 1 20 0');
    expect(arc).toMatch(/^M 0 0 C /);
    expect(arc).toMatch(/20 0$/);
    expect(normalizeSvgPath('M 0 0 A 10 10 0 2 1 20 0')).toBeUndefined();
  });

  it('expands local component instances and applies simple Sketch text overrides', async () => {
    const document = createUddDocument({ format: 'sketch', fileName: 'symbols.sketch', mime: 'application/vnd.sketch',
      sha256: 'b'.repeat(64), byteLength: 1, importer: 'test', importerVersion: '1' });
    const common = { opacity: 1, visible: true, locked: false };
    document.pages = [{ id: 'page', name: 'Page', children: [{ ...common, id: 'board', kind: 'frame', name: 'Board',
      frame: { x: 0, y: 0, width: 100, height: 60 }, children: [
        { ...common, id: 'master', kind: 'component', name: 'Master', component: { symbolId: 'symbol' },
          frame: { x: 0, y: 0, width: 20, height: 10 }, children: [
            { ...common, id: 'label', kind: 'text', name: 'Label', source: { format: 'sketch', nativeId: 'native-label' },
              frame: { x: 1, y: 1, width: 18, height: 8 }, text: { runs: [{ text: 'Original', style: { fontFamily: 'Arial' } }] } }
          ] },
        { ...common, id: 'instance', kind: 'instance', name: 'Copy', frame: { x: 30, y: 20, width: 40, height: 20 },
          instance: { symbolId: 'symbol', overrides: { values: [{ overrideName: 'native-label_stringValue', value: 'Changed' }] } } }
      ] }] }];
    const result = await projectUddToScene(document, { allowSystemFonts: true });
    expect(result.ok).toBe(true);
    const instance = result.data!.scene.root.children[1]!;
    expect(instance.type).toBe('group');
    if (instance.type !== 'group') throw new Error('Expected expanded group');
    expect(instance.children[0]).toMatchObject({ type: 'text', text: 'Changed', frame: { x: 2, y: 2, width: 36, height: 16 } });
    expect(result.data!.degraded.some((entry) => entry.strategy === 'expand-component')).toBe(true);
  });

  it('projects image artboard backgrounds and gradient stop opacity', async () => {
    const assets = new MemoryAssetStore();
    const image = await assets.put(preview(2, 2), 'image/png');
    const document = createUddDocument({ format: 'sketch', fileName: 'background.sketch', mime: 'application/vnd.sketch',
      sha256: 'c'.repeat(64), byteLength: 1, importer: 'test', importerVersion: '1' });
    document.assets.images = [{ id: 'image', mime: 'image/png', sha256: image.sha256, byteLength: image.byteLength, width: 2, height: 2 }];
    const common = { opacity: 1, visible: true, locked: false };
    document.pages = [{ id: 'page', name: 'Page', children: [{ ...common, id: 'board', kind: 'frame', name: 'Board',
      frame: { x: 0, y: 0, width: 20, height: 10 }, fills: [{ type: 'image', assetId: 'image', fit: 'contain' }],
      children: [{ ...common, id: 'shape', kind: 'shape', name: 'Shape', frame: { x: 0, y: 0, width: 10, height: 10 },
        shape: { type: 'rectangle' }, fills: [{ type: 'gradient', gradientType: 'linear',
          stops: [{ position: 0, color: '#ff0000', opacity: 0.5 }, { position: 1, color: '#0000ff' }] }] }] }] }];
    const projected = await projectUddToScene(document, { assets });
    expect(projected.errors).toEqual([]);
    const [background, shape] = projected.data!.scene.root.children;
    expect(background).toMatchObject({ type: 'image', fit: 'contain' });
    expect(shape?.style?.backgroundImage).toContain('rgba(255, 0, 0, 0.5)');
  });

  it('round-trips Figma gradient transforms in the bridge plugin', () => {
    const code = readFileSync('packages/formats/figma/plugin/code.js', 'utf8');
    const plugin = runInNewContext(`${code}; ({ gradientHandlesFromTransform, gradientTransformFromHandles })`, {
      figma: { showUI() {}, ui: {} }, __html__: ''
    }) as { gradientHandlesFromTransform: (matrix: number[][]) => unknown; gradientTransformFromHandles: (handles: unknown) => number[][] };
    const matrix = [[0, 2, -0.25], [-1, 0, 1]];
    const restored = plugin.gradientTransformFromHandles(plugin.gradientHandlesFromTransform(matrix));
    expect(JSON.stringify(restored)).toBe(JSON.stringify(matrix));
  });

  it('preserves varying PSD gradient opacity and angular type', async () => {
    const psd: Psd = { width: 8, height: 8, bitsPerChannel: 8, colorMode: 3, channels: 4, children: [{
      name: 'Gradient', left: 0, top: 0, right: 8, bottom: 8,
      imageData: { width: 8, height: 8, data: new Uint8ClampedArray(8 * 8 * 4).fill(255) },
      vectorFill: { type: 'solid', style: 'angle', smoothness: 1,
        colorStops: [{ color: { r: 255, g: 0, b: 0 }, location: 0, midpoint: 0.5 },
          { color: { r: 0, g: 0, b: 255 }, location: 1, midpoint: 0.5 }],
        opacityStops: [{ opacity: 0, location: 0, midpoint: 0.5 }, { opacity: 1, location: 0.5, midpoint: 0.5 },
          { opacity: 0.5, location: 1, midpoint: 0.5 }] }
    }] };
    const bytes = writePsd(psd, { generateThumbnail: false });
    const imported = await importPsd(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
    expect(imported.ok).toBe(true);
    const layer = imported.data!.document.pages[0]!.children[0]!.children![0]!;
    const fill = layer.fills?.[0];
    expect(fill?.type).toBe('gradient');
    if (fill?.type !== 'gradient') throw new Error('Expected gradient');
    expect(fill.gradientType).toBe('angular');
    expect(fill.stops.map((stop) => stop.opacity)).toEqual([0, 1, 0.5]);
  });
});
