import { describe, expect, it } from 'vitest';
import { writePsd, type Layer, type Psd } from 'ag-psd';
import { validateUddDocument, projectUddToScene } from '@canvas-gui/document';
import { detectPsd, importPsd, psdImporter } from '@canvas-gui/formats-psd';

function pixelLayer(name: string, width: number, height: number, rgb: [number, number, number], extra: Partial<Layer> = {}): Layer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = rgb[0];
    data[i + 1] = rgb[1];
    data[i + 2] = rgb[2];
    data[i + 3] = 255;
  }
  return {
    name,
    top: extra.top ?? 0,
    left: extra.left ?? 0,
    right: (extra.left ?? 0) + width,
    bottom: (extra.top ?? 0) + height,
    opacity: extra.opacity ?? 1,
    blendMode: extra.blendMode ?? 'normal',
    imageData: { width, height, data },
    ...extra
  };
}

function previewPixels(width: number, height: number, rgba: [number, number, number, number]): {
  width: number;
  height: number;
  data: Uint8ClampedArray;
} {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = rgba[0];
    data[i + 1] = rgba[1];
    data[i + 2] = rgba[2];
    data[i + 3] = rgba[3];
  }
  return { width, height, data };
}

function samplePsdBytes(): Uint8Array {
  const shape: Layer = {
    name: 'Card',
    top: 24,
    left: 24,
    right: 136,
    bottom: 88,
    opacity: 1,
    blendMode: 'normal',
    // Photoshop vector layers also carry a raster preview; include one so ag-psd writes bounds.
    imageData: previewPixels(112, 64, [90, 140, 220, 255]),
    vectorFill: {
      name: 'Card Fill',
      type: 'solid',
      colorStops: [{ color: { r: 90, g: 140, b: 220 }, location: 0, midpoint: 0.5 }],
      opacityStops: [{ opacity: 1, location: 0, midpoint: 0.5 }],
      smoothness: 1
    },
    vectorStroke: {
      strokeEnabled: true,
      lineWidth: { units: 'Pixels', value: 3 },
      lineAlignment: 'inside',
      content: {
        type: 'color',
        color: { r: 20, g: 20, b: 20 }
      }
    },
    effects: {
      dropShadow: [
        {
          present: true,
          enabled: true,
          size: { units: 'Pixels', value: 6 },
          angle: 90,
          distance: { units: 'Pixels', value: 4 },
          color: { r: 0, g: 0, b: 0, a: 1 },
          opacity: 0.35,
          blendMode: 'multiply'
        }
      ]
    }
  };
  const title: Layer = {
    name: 'Title',
    top: 110,
    left: 24,
    right: 220,
    bottom: 150,
    opacity: 1,
    blendMode: 'normal',
    text: {
      text: 'Hello PSD',
      transform: [1, 0, 0, 1, 24, 110],
      style: {
        font: { name: 'Arial-BoldMT' },
        fontSize: 28,
        fillColor: { r: 20, g: 30, b: 40 },
        underline: true
      },
      paragraphStyle: { justification: 'center' }
    }
  };
  const group: Layer = {
    name: 'Header',
    top: 24,
    left: 24,
    right: 240,
    bottom: 150,
    opacity: 0.95,
    blendMode: 'normal',
    children: [shape, title]
  };
  const psd: Psd = {
    width: 160,
    height: 120,
    channels: 3,
    bitsPerChannel: 8,
    colorMode: 3,
    children: [
      pixelLayer('Background', 16, 16, [240, 230, 210], { top: 0, left: 0, opacity: 0.5, blendMode: 'multiply' }),
      group,
      pixelLayer('Hidden Layer', 8, 8, [10, 20, 30], { top: 100, left: 140, hidden: true })
    ]
  };
  const out = writePsd(psd, { generateThumbnail: false });
  return out instanceof Uint8Array ? out : new Uint8Array(out);
}

describe('PSD importer', () => {
  it('detects and imports layers, groups, text, shapes and pixels into UDD', async () => {
    const bytes = samplePsdBytes();
    expect(await detectPsd(bytes)).toBe(true);
    expect(await psdImporter.detect(bytes)).toBe(true);

    const result = await importPsd(bytes, { fileName: 'poster.psd' });
    expect(result.ok).toBe(true);
    const data = result.data!;
    expect(data.document.pages).toHaveLength(1);
    expect(validateUddDocument(data.document).ok).toBe(true);
    expect(data.document.compatibility.importer).toBe('@canvas-gui/formats-psd');

    const frame = data.document.pages[0]!.children[0]!;
    expect(frame.kind).toBe('frame');
    expect(frame.frame).toEqual({ x: 0, y: 0, width: 160, height: 120 });
    const children = frame.children ?? [];
    expect(children.map((child) => child.kind)).toEqual(['image', 'group', 'image']);
    expect(children[0]?.opacity).toBeCloseTo(0.5);
    expect(children[0]?.blendMode).toBe('multiply');
    expect(children[2]?.visible).toBe(false);

    const header = children[1]!;
    expect(header.kind).toBe('group');
    expect(header.opacity).toBeCloseTo(0.95);
    const card = header.children?.[0];
    expect(card?.kind).toBe('shape');
    expect(card?.shape).toEqual({ type: 'rectangle' });
    expect(card?.fills?.[0]).toMatchObject({ type: 'solid', color: '#5a8cdc' });
    expect(card?.strokes?.[0]).toMatchObject({ color: '#141414', width: 3, position: 'inside' });
    expect(card?.effects?.some((effect) => effect.type === 'shadow')).toBe(true);
    expect(card?.effects?.find((effect) => effect.type === 'shadow')).toMatchObject({ blur: 6 });

    const text = header.children?.[1];
    expect(text?.kind).toBe('text');
    if (text?.kind === 'text') {
      expect(text.text.runs.map((run) => run.text).join('')).toBe('Hello PSD');
      const style = text.text.runs[0]?.style;
      expect(style?.fontFamily).toBe('Arial-BoldMT');
      expect(style?.fontWeight).toBe(700);
      expect(style?.fontSize).toBe(28);
      expect(style?.color).toBe('#141e28');
      expect(style?.textAlign).toBe('center');
      expect(style?.textDecoration).toBe('underline');
    }
    expect(data.degraded.some((record) => record.feature === 'vector.shape-without-path')).toBe(true);
    expect(data.degraded.some((record) => record.feature === 'text.bounds')).toBe(true);

    expect(data.document.assets.images).toHaveLength(2);
    const original = await data.assets.get(data.original.ref);
    expect(original?.byteLength).toBe(bytes.byteLength);
    const pngAsset = data.document.assets.images[0]!;
    const pngBytes = await data.assets.get(pngAsset.sha256);
    expect(pngBytes?.bytes[0]).toBe(0x89);
  });

  it('projects an imported PSD to a valid Scene', async () => {
    const imported = await importPsd(samplePsdBytes());
    expect(imported.ok).toBe(true);
    const projected = await projectUddToScene(imported.data!.document, {
      assets: imported.data!.assets,
      defaultFont: { family: 'Arial', bytes: new Uint8Array([8, 8, 8]), weight: 400 }
    });
    expect(projected.ok).toBe(true);
    const scene = projected.data!.scene;
    expect(scene.canvas.width).toBe(160);
    expect(scene.canvas.height).toBe(120);
    expect(scene.root.children.map((node) => node.type)).toEqual(['image', 'group', 'image']);
    expect(scene.assets.images.length).toBeGreaterThanOrEqual(2);
    expect(scene.assets.fonts).toHaveLength(1);
    expect(projected.data!.assets.size).toBeGreaterThan(0);
  });

  it('rejects malformed input with structured errors', async () => {
    expect(await detectPsd(new Uint8Array([1, 2, 3, 4]))).toBe(false);
    const result = await importPsd(new TextEncoder().encode('not a psd'));
    expect(result.ok).toBe(false);
    expect(result.errors[0]?.code).toBe('PSD_HEADER_INVALID');
  });
});
