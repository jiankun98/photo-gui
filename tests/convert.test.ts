import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readPsd, writePsd, type Layer, type Psd } from 'ag-psd';
import { MemoryAssetStore, createUddDocument, projectUddToScene, validateUddDocument } from '@canvas-gui/document';
import {
  decodePngRgba,
  encodePngRgba,
  readFormatZip,
  preferredFontFamily,
  readFontNames,
  writeFormatZip,
  type Diagnostic
} from '@canvas-gui/formats-shared';
import { detectSketch, importSketch, exportSketch } from '@canvas-gui/formats-sketch';
import { detectPsd, importPsd, exportPsd } from '@canvas-gui/formats-psd';
import { convertDesign, detectDesignFormat } from '@canvas-gui/formats-convert';
import { packPackage } from '@canvas-gui/core/package';
import { sha256OfBytes, sha256OfText } from '@canvas-gui/core/schema';
import { createProgram } from '@canvas-gui/agent/cli';

function rgbaPixels(
  width: number,
  height: number,
  rgba: [number, number, number, number]
): { width: number; height: number; data: Uint8ClampedArray } {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
  return { width, height, data };
}

function psdFixture(): Uint8Array {
  const shape: Layer = {
    name: 'Card',
    top: 16,
    left: 16,
    right: 136,
    bottom: 76,
    opacity: 1,
    blendMode: 'normal',
    imageData: rgbaPixels(120, 60, [60, 120, 210, 255]),
    vectorFill: {
      name: 'Card Fill',
      type: 'solid',
      colorStops: [{ color: { r: 60, g: 120, b: 210 }, location: 0, midpoint: 0.5 }],
      opacityStops: [{ opacity: 1, location: 0, midpoint: 0.5 }],
      smoothness: 1
    },
    vectorStroke: {
      strokeEnabled: true,
      lineWidth: { units: 'Pixels', value: 2 },
      lineAlignment: 'inside',
      content: { type: 'color', color: { r: 20, g: 20, b: 20 } }
    }
  };
  const title: Layer = {
    name: 'Title',
    top: 88,
    left: 16,
    right: 180,
    bottom: 120,
    opacity: 1,
    blendMode: 'normal',
    text: {
      text: 'Hello Convert',
      transform: [1, 0, 0, 1, 16, 88],
      style: {
        font: { name: 'Arial-BoldMT' },
        fontSize: 22,
        fillColor: { r: 25, g: 25, b: 25 }
      },
      paragraphStyle: { justification: 'left' }
    }
  };
  const photo: Layer = {
    name: 'Photo',
    top: 16,
    left: 150,
    right: 184,
    bottom: 50,
    opacity: 1,
    blendMode: 'normal',
    imageData: rgbaPixels(34, 34, [220, 90, 40, 255])
  };
  const psd: Psd = {
    width: 200,
    height: 130,
    channels: 4,
    bitsPerChannel: 8,
    colorMode: 3,
    children: [
      {
        name: 'Header',
        top: 16,
        left: 16,
        right: 184,
        bottom: 120,
        opacity: 1,
        blendMode: 'normal',
        children: [shape, title]
      },
      photo
    ]
  };
  const out = writePsd(psd, { generateThumbnail: false });
  return out instanceof Uint8Array ? out : new Uint8Array(out);
}

function sketchFixture(): Uint8Array {
  const png = encodePngRgba(2, 2, new Uint8Array([
    255, 0, 0, 255, 0, 255, 0, 255,
    0, 0, 255, 255, 255, 255, 255, 255
  ]))!;
  const encoder = new TextEncoder();
  const document = {
    _class: 'document',
    do_objectID: 'doc-1',
    pages: [{ _class: 'MSJSONFileReference', _ref: 'pages/page-1' }]
  };
  const page = {
    _class: 'page',
    do_objectID: 'page-1',
    name: 'Conversion',
    frame: { _class: 'rect', x: 0, y: 0, width: 200, height: 130 },
    layers: [
      {
        _class: 'artboard',
        do_objectID: 'board-1',
        name: 'Board',
        frame: { _class: 'rect', x: 0, y: 0, width: 200, height: 130 },
        hasBackgroundColor: true,
        backgroundColor: { _class: 'color', red: 0.95, green: 0.93, blue: 0.88, alpha: 1 },
        layers: [
          {
            _class: 'rectangle',
            do_objectID: 'rect-1',
            name: 'Panel',
            frame: { _class: 'rect', x: 12, y: 12, width: 176, height: 50 },
            fixedRadius: 10,
            style: {
              fills: [
                { _class: 'fill', isEnabled: true, fillType: 0, color: { _class: 'color', red: 0.1, green: 0.5, blue: 0.3, alpha: 1 } }
              ],
              borders: [
                { _class: 'border', isEnabled: true, position: 1, thickness: 2, color: { _class: 'color', red: 0.1, green: 0.1, blue: 0.1, alpha: 1 } }
              ]
            }
          },
          {
            _class: 'text',
            do_objectID: 'text-1',
            name: 'Heading',
            frame: { _class: 'rect', x: 20, y: 70, width: 160, height: 30 },
            attributedString: {
              string: 'Sketch Convert',
              attributes: [
                {
                  location: 0,
                  length: 13,
                  attributes: {
                    MSAttributedStringFontAttribute: { _class: 'fontDescriptor', attributes: { name: 'Inter-Bold', size: 20 } },
                    MSAttributedStringColorAttribute: { _class: 'color', red: 0.1, green: 0.1, blue: 0.1, alpha: 1 }
                  }
                }
              ]
            }
          },
          {
            _class: 'bitmap',
            do_objectID: 'bitmap-1',
            name: 'Avatar',
            frame: { _class: 'rect', x: 150, y: 70, width: 32, height: 32 },
            image: { _class: 'MSJSONFileReference', _ref_class: 'MSImageData', _ref: 'images/avatar.png' }
          }
        ]
      }
    ]
  };
  return writeFormatZip(
    new Map<string, Uint8Array>([
      ['document.json', encoder.encode(JSON.stringify(document))],
      ['meta.json', encoder.encode(JSON.stringify({ appVersion: '101' }))],
      ['pages/page-1.json', encoder.encode(JSON.stringify(page))],
      ['images/avatar.png', png]
    ])
  );
}

function kindsOf(document: ReturnType<typeof validateUddDocument>['data']): string[] {
  const out: string[] = [];
  const walk = (node: { kind: string; children?: unknown[] }): void => {
    out.push(node.kind);
    for (const child of (node.children ?? []) as { kind: string; children?: unknown[] }[]) walk(child);
  };
  if (!document) return out;
  for (const page of document.pages) {
    for (const node of page.children) walk(node as unknown as { kind: string; children?: unknown[] });
  }
  return out;
}

function collectText(document: ReturnType<typeof validateUddDocument>['data']): string[] {
  const out: string[] = [];
  const walk = (node: Record<string, unknown>): void => {
    if (node.kind === 'text' && node.text && typeof node.text === 'object') {
      const runs = (node.text as { runs?: { text: string }[] }).runs ?? [];
      out.push(runs.map((run) => run.text).join(''));
    }
    for (const child of (node.children ?? []) as Record<string, unknown>[]) walk(child);
  };
  if (!document) return out;
  for (const page of document.pages) {
    for (const node of page.children) walk(node as unknown as Record<string, unknown>);
  }
  return out;
}

function warningCodes(warnings: Diagnostic[]): string[] {
  return warnings.map((warning) => warning.code);
}

function collectNodes(document: ReturnType<typeof validateUddDocument>['data']): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const walk = (node: Record<string, unknown>): void => {
    out.push(node);
    for (const child of (node.children ?? []) as Record<string, unknown>[]) walk(child);
  };
  for (const page of document?.pages ?? []) {
    for (const node of page.children) walk(node as unknown as Record<string, unknown>);
  }
  return out;
}

describe('format conversion via UDD', () => {
  it('decodes PNG output produced by the shared encoder', () => {
    const rgba = new Uint8Array([255, 10, 20, 255, 0, 128, 255, 200, 9, 8, 7, 6, 4, 3, 2, 1]);
    const png = encodePngRgba(2, 2, rgba)!;
    const decoded = decodePngRgba(png)!;
    expect(decoded.width).toBe(2);
    expect(decoded.height).toBe(2);
    expect(Array.from(decoded.data)).toEqual(Array.from(rgba));
  });

  it('converts PSD -> Sketch and keeps text, shape and image re-importable', async () => {
    const input = psdFixture();
    expect(await detectDesignFormat(input)).toBe('psd');
    expect(await detectPsd(input)).toBe(true);

    const converted = await convertDesign(input, { to: 'sketch', fileName: 'sample.psd' });
    expect(converted.ok).toBe(true);
    const result = converted.data!;
    expect(result.from).toBe('psd');
    expect(result.to).toBe('sketch');
    expect(result.fileName).toBe('sample.sketch');
    expect(result.mime).toBe('application/vnd.sketch');
    expect(result.bytes[0]).toBe(0x50);
    expect(result.bytes[1]).toBe(0x4b);
    expect(Array.isArray(result.warnings)).toBe(true);

    // Re-import converted Sketch bytes through the Sketch adapter.
    expect(await detectSketch(result.bytes)).toBe(true);
    const reimported = await importSketch(result.bytes, { fileName: 'sample.sketch' });
    expect(reimported.ok).toBe(true);
    const document = reimported.data!.document;
    expect(validateUddDocument(document).ok).toBe(true);
    const kinds = kindsOf(document);
    expect(kinds).toContain('frame');
    expect(kinds).toContain('shape');
    expect(kinds).toContain('text');
    // 图片导出为「矩形 + 图案填充」（真实 Sketch 文件的惯用表达，Figma 能正常渲染），
    // 回读为带图片填充的 shape，而不是独立的 image 节点。
    expect(kinds).toContain('shape');
    expect(collectText(document)).toEqual(['Hello Convert']);
    expect(reimported.data!.document.assets.images.length).toBeGreaterThan(0);
    const stored = await reimported.data!.assets.get(
      reimported.data!.document.assets.images[0]!.sha256
    );
    expect(stored?.bytes[0]).toBe(0x89);
    expect(result.document.pages[0]?.children[0]?.kind).toBe('frame');
    expect(result.degraded.length).toBeGreaterThan(0);

    const projected = await projectUddToScene(document, {
      assets: reimported.data!.assets,
      defaultFont: { family: 'Arial', bytes: new Uint8Array([1, 2, 3]), weight: 400 }
    });
    expect(projected.ok).toBe(true);
  });

  it('preserves visible pixels and editable text across PSD -> Sketch -> PSD', async () => {
    const bitmap = rgbaPixels(10, 6, [32, 82, 172, 255]);
    const preview = rgbaPixels(7, 5, [177, 58, 16, 208]);
    const input = writePsd({
      width: 48, height: 48, children: [
        { name: 'Photo', left: 1, top: 2, imageData: bitmap, effects: {
          solidFill: [{ enabled: true, blendMode: 'normal', color: { r: 180, g: 180, b: 180 }, opacity: 1 }],
          stroke: [2, 4, 8].map(value => ({
            enabled: true, present: true, fillType: 'color', position: 'outside', blendMode: 'normal',
            size: { units: 'Pixels', value }, opacity: 1, color: { r: 128, g: value * 16, b: 60 }
          }))
        } },
        { name: 'Label', left: 15, top: 18, imageData: preview,
          text: { text: 'Ink', transform: [1, 0, 0, 1, 16, 22], style: { fontSize: 12 } } }
      ]
    });
    const sketch = await convertDesign(new Uint8Array(input), { from: 'psd', to: 'sketch' });
    expect(sketch.ok).toBe(true);
    const back = await convertDesign(sketch.data!.bytes, { from: 'sketch', to: 'psd' });
    expect(back.ok).toBe(true);
    const layers = readPsd(back.data!.bytes, { useImageData: true, skipCompositeImageData: true }).children!;
    expect(layers[0]).toMatchObject({ name: 'Photo', left: 1, top: 2 });
    expect(layers[1]).toMatchObject({ name: 'Label', left: 15, top: 18, text: { text: 'Ink' } });
    expect(layers[0]!.imageData!.data).toEqual(bitmap.data);
    expect(layers[0]!.effects?.solidFill?.[0]?.color).toMatchObject({ r: 180, g: 180, b: 180 });
    expect(layers[0]!.effects?.stroke?.map(effect => effect.size?.value)).toEqual([2, 4, 8]);
    expect(layers[1]!.imageData!.data).toEqual(preview.data);
    expect(back.data!.warnings.some(w => w.code === 'PSD_EXPORT_IMAGE_FILL_DROPPED')).toBe(false);

    // A Sketch editor can change the text or delete the cached image independently.
    const files = readFormatZip(sketch.data!.bytes).files;
    const page = [...files.keys()].find(key => key.startsWith('pages/'))!;
    const original = new TextDecoder().decode(files.get(page)!);
    const changed = original.replace('"string":"Ink"', '"string":"New"');
    expect(changed).not.toBe(original);
    files.set(page, new TextEncoder().encode(changed));
    const edited = await convertDesign(writeFormatZip(files), { from: 'sketch', to: 'psd' });
    expect(edited.ok).toBe(true);
    const text = readPsd(edited.data!.bytes, { useImageData: true }).children![1]!;
    expect(text.text!.text).toBe('New');
    expect(text.imageData?.data.length ?? 0).toBe(0);
    expect(edited.data!.degraded.some(d => d.feature === 'text.raster-preview')).toBe(true);
  });

  it('converts Sketch -> PSD and keeps text, shape and image re-importable', async () => {
    const input = sketchFixture();
    expect(await detectDesignFormat(input)).toBe('sketch');
    expect(await detectSketch(input)).toBe(true);

    const converted = await convertDesign(input, { to: 'psd', fileName: 'sample.sketch' });
    expect(converted.ok).toBe(true);
    const result = converted.data!;
    expect(result.from).toBe('sketch');
    expect(result.to).toBe('psd');
    expect(result.fileName).toBe('sample.psd');
    expect(result.bytes[0]).toBe(0x38);
    expect(result.bytes[1]).toBe(0x42);
    expect(result.bytes[2]).toBe(0x50);
    expect(result.bytes[3]).toBe(0x53);

    expect(await detectPsd(result.bytes)).toBe(true);
    const reimported = await importPsd(result.bytes, { fileName: 'sample.psd' });
    expect(reimported.ok).toBe(true);
    const document = reimported.data!.document;
    expect(validateUddDocument(document).ok).toBe(true);
    const kinds = kindsOf(document);
    expect(kinds).toContain('frame');
    // 矩形现在带真实矢量轮廓（vectorMask），回读为 vector 而非退化的 shape。
    expect(kinds).toContain('vector');
    expect(kinds).toContain('text');
    expect(kinds).toContain('image');
    expect(collectText(document)).toEqual(['Sketch Convert']);
    expect(reimported.data!.document.assets.images.length).toBeGreaterThan(0);
    const imageNode = collectNodes(document).find((node) => node.kind === 'image');
    expect(imageNode?.frame).toMatchObject({ x: 150, y: 70, width: 32, height: 32 });

    const projected = await projectUddToScene(document, {
      assets: reimported.data!.assets,
      defaultFont: { family: 'Inter', bytes: new Uint8Array([1, 2, 3]), weight: 400 }
    });
    expect(projected.ok).toBe(true);
    expect(result.warnings).toEqual(expect.any(Array));
    expect(result.degraded.length).toBeGreaterThan(0);
  });

  it('chains PSD -> Sketch -> PSD deterministically', async () => {
    const toSketch = await convertDesign(psdFixture(), { to: 'sketch', fileName: 'chain.psd' });
    expect(toSketch.ok).toBe(true);
    const toPsd = await convertDesign(toSketch.data!.bytes, {
      from: 'sketch',
      to: 'psd',
      fileName: 'chain.sketch'
    });
    expect(toPsd.ok).toBe(true);
    const again = await convertDesign(psdFixture(), { to: 'sketch', fileName: 'chain.psd' });
    expect(toSketch.data!.bytes).toEqual(again.data!.bytes);
    const secondPsd = await convertDesign(again.data!.bytes, {
      from: 'sketch',
      to: 'psd',
      fileName: 'chain.sketch'
    });
    expect(toPsd.data!.bytes).toEqual(secondPsd.data!.bytes);
  });

  it('preserves vector paths through Sketch and PSD export/re-import', async () => {
    const doc = createUddDocument({
      format: 'sketch',
      fileName: 'vector.sketch',
      mime: 'application/vnd.sketch',
      sha256: 'b'.repeat(64),
      byteLength: 1,
      importer: 'test',
      importerVersion: '0.1.0'
    });
    doc.pages = [
      {
        id: 'page-1',
        name: 'Page',
        children: [
          {
            id: 'board',
            kind: 'frame',
            name: 'Board',
            frame: { x: 0, y: 0, width: 100, height: 80 },
            opacity: 1,
            visible: true,
            locked: false,
            fills: [{ type: 'solid', color: '#ffffff' }],
            clipsContent: true,
            children: [
              {
                id: 'triangle',
                kind: 'vector',
                name: 'Triangle',
                frame: { x: 10, y: 10, width: 50, height: 40 },
                opacity: 1,
                visible: true,
                locked: false,
                vector: { paths: [{ d: 'M 0 40 L 25 0 L 50 40 Z' }] },
                fills: [{ type: 'solid', color: '#ff8800' }],
                strokes: [{ color: '#222222', width: 2, position: 'inside' }]
              }
            ]
          }
        ]
      }
    ];

    const findVector = (document: ReturnType<typeof validateUddDocument>['data']) => {
      const walk = (node: Record<string, unknown>): Record<string, unknown> | undefined => {
        if (node.kind === 'vector') return node;
        for (const child of (node.children ?? []) as Record<string, unknown>[]) {
          const found = walk(child);
          if (found) return found;
        }
        return undefined;
      };
      for (const page of document?.pages ?? []) {
        for (const node of page.children) {
          const found = walk(node as unknown as Record<string, unknown>);
          if (found) return found;
        }
      }
      return undefined;
    };

    const sketch = await exportSketch(doc, { fileName: 'vector.sketch' });
    expect(sketch.ok).toBe(true);
    const sketchImport = await importSketch(sketch.data!.bytes, { fileName: 'vector.sketch' });
    expect(sketchImport.ok).toBe(true);
    const sketchVector = findVector(sketchImport.data!.document);
    expect(sketchVector).toBeDefined();
    expect((sketchVector!.vector as { paths: { d: string }[] }).paths[0]!.d).toContain('M');

    const psd = await exportPsd(doc, { fileName: 'vector.psd' });
    expect(psd.ok).toBe(true);
    const psdImport = await importPsd(psd.data!.bytes, { fileName: 'vector.psd' });
    expect(psdImport.ok).toBe(true);
    const psdVector = findVector(psdImport.data!.document);
    expect(psdVector).toBeDefined();
    const paths = (psdVector!.vector as { paths: { d: string }[] }).paths;
    expect(paths.length).toBeGreaterThan(0);
    expect(paths[0]!.d).toContain('M');
    expect(psdImport.data!.degraded.some((item) => item.feature === 'vector.raster-preview')).toBe(false);
  });

  it('preserves gradients, ellipse vectors, container fills and PSB output through PSD export', async () => {
    const doc = createUddDocument({
      format: 'sketch',
      fileName: 'rich.sketch',
      mime: 'application/vnd.sketch',
      sha256: 'c'.repeat(64),
      byteLength: 1,
      importer: 'test',
      importerVersion: '0.1.0'
    });
    doc.pages = [
      {
        id: 'page-rich',
        name: 'Page',
        children: [
          {
            id: 'board-rich',
            kind: 'frame',
            name: 'Board',
            frame: { x: 0, y: 0, width: 120, height: 90 },
            opacity: 1,
            visible: true,
            locked: false,
            fills: [
              {
                type: 'gradient',
                gradientType: 'linear',
                from: { x: 0, y: 0 },
                to: { x: 1, y: 1 },
                stops: [
                  { position: 0, color: '#ffcc00' },
                  { position: 1, color: '#ff3366' }
                ]
              }
            ],
            clipsContent: true,
            children: [
              {
                id: 'ellipse-1',
                kind: 'shape',
                name: 'Ellipse',
                frame: { x: 10, y: 10, width: 40, height: 30 },
                opacity: 1,
                visible: true,
                locked: false,
                shape: { type: 'ellipse' },
                fills: [{ type: 'solid', color: '#3366ff' }],
                strokes: [{ color: '#111111', width: 2, position: 'inside' }]
              },
              {
                id: 'gradient-card',
                kind: 'shape',
                name: 'Gradient Card',
                frame: { x: 60, y: 10, width: 50, height: 30 },
                opacity: 1,
                visible: true,
                locked: false,
                shape: { type: 'rectangle' },
                fills: [
                  {
                    type: 'gradient',
                    gradientType: 'linear',
                    stops: [
                      { position: 0, color: '#00ff88' },
                      { position: 1, color: '#0044ff' }
                    ]
                  }
                ]
              },
              {
                id: 'inner-group',
                kind: 'group',
                name: 'Inner',
                frame: { x: 10, y: 50, width: 100, height: 30 },
                opacity: 0.8,
                visible: true,
                locked: false,
                fills: [{ type: 'solid', color: '#224466' }],
                children: [
                  {
                    id: 'inner-rect',
                    kind: 'shape',
                    name: 'Inner Rect',
                    frame: { x: 20, y: 55, width: 30, height: 20 },
                    opacity: 1,
                    visible: true,
                    locked: false,
                    shape: { type: 'rectangle' },
                    fills: [{ type: 'solid', color: '#ffffff' }]
                  }
                ]
              }
            ]
          }
        ]
      }
    ];

    const exportedPsd = await exportPsd(doc, { fileName: 'rich.psb' });
    expect(exportedPsd.ok).toBe(true);
    const importedPsd = await importPsd(exportedPsd.data!.bytes, { fileName: 'rich.psb' });
    expect(importedPsd.ok).toBe(true);
    const reimported = importedPsd.data!.document;
    expect(validateUddDocument(reimported).ok).toBe(true);
    const kinds = kindsOf(reimported);
    expect(kinds).toContain('vector');
    // 矩形现在带真实矢量轮廓，回读为 vector（不再是退化的 shape）。
    expect(kinds).toContain('vector');
    expect(kinds).toContain('group');
    const collect = (nodes: unknown[], out: Record<string, unknown>[] = []): Record<string, unknown>[] => {
      for (const raw of nodes) {
        const node = raw as Record<string, unknown>;
        out.push(node);
        const children = node.children as Record<string, unknown>[] | undefined;
        if (children) collect(children, out);
      }
      return out;
    };
    const allNodes = collect(
      reimported.pages.flatMap((page) => page.children as unknown[])
    );
    const gradients = allNodes.filter((node) =>
      Array.isArray(node.fills) && (node.fills as { type?: string }[]).some((fill) => fill.type === 'gradient')
    );
    expect(gradients.length).toBeGreaterThan(0);
    const vectorNode = allNodes.find((node) => node.kind === 'vector');
    expect(vectorNode).toBeDefined();
    expect((vectorNode!.vector as { paths: { d: string }[] }).paths[0]!.d).toContain('C');
    const groupNode = allNodes.find((node) => node.kind === 'group');
    expect(groupNode).toBeDefined();
    expect((groupNode!.children as unknown[]).length).toBeGreaterThanOrEqual(2);

    // Convert the rich UDD to Sketch too, and re-import it.
    const exportedSketch = await exportSketch(doc, { fileName: 'rich.sketch' });
    expect(exportedSketch.ok).toBe(true);
    const importedSketch = await importSketch(exportedSketch.data!.bytes, { fileName: 'rich.sketch' });
    expect(importedSketch.ok).toBe(true);
    const sketchKinds = kindsOf(importedSketch.data!.document);
    expect(sketchKinds).toContain('shape');
    expect(sketchKinds).toContain('group');
    const sketchNodes = collect(importedSketch.data!.document.pages.flatMap((page) => page.children as unknown[]));
    expect(sketchNodes.some((node) => node.kind === 'shape' && (node.shape as { type?: string })?.type === 'ellipse')).toBe(true);
  });

  it('preserves blend modes, reports masks, and expands component instances for PSD export', async () => {
    const doc = createUddDocument({
      format: 'sketch',
      fileName: 'component.sketch',
      mime: 'application/vnd.sketch',
      sha256: 'e'.repeat(64),
      byteLength: 1,
      importer: 'test',
      importerVersion: '0.1.0'
    });
    doc.pages = [
      {
        id: 'page-comp',
        name: 'Page',
        children: [
          {
            id: 'board-comp',
            kind: 'frame',
            name: 'Board',
            frame: { x: 0, y: 0, width: 160, height: 100 },
            opacity: 1,
            visible: true,
            locked: false,
            fills: [{ type: 'solid', color: '#ffffff' }],
            clipsContent: true,
            children: [
              {
                id: 'component-master',
                kind: 'component',
                name: 'Button',
                frame: { x: 10, y: 10, width: 40, height: 20 },
                opacity: 1,
                visible: true,
                locked: false,
                component: { symbolId: 'symbol-button', componentId: 'comp-button' },
                fills: [{ type: 'solid', color: '#2266cc' }],
                children: [
                  {
                    id: 'component-label',
                    kind: 'shape',
                    name: 'Label',
                    frame: { x: 14, y: 14, width: 20, height: 8 },
                    opacity: 1,
                    visible: true,
                    locked: false,
                    shape: { type: 'rectangle' },
                    fills: [{ type: 'solid', color: '#ffffff' }]
                  }
                ]
              },
              {
                id: 'component-instance',
                kind: 'instance',
                name: 'Button Copy',
                frame: { x: 80, y: 20, width: 40, height: 20 },
                opacity: 1,
                visible: true,
                locked: false,
                instance: { symbolId: 'symbol-button', componentId: 'comp-button' }
              },
              {
                id: 'masked-shape',
                kind: 'shape',
                name: 'Masked Shape',
                frame: { x: 10, y: 50, width: 40, height: 20 },
                opacity: 1,
                visible: true,
                locked: false,
                masks: [{ type: 'alpha', enabled: true }],
                blendMode: 'multiply',
                shape: { type: 'rectangle' },
                fills: [{ type: 'solid', color: '#dd8844' }]
              }
            ]
          }
        ]
      }
    ];

    const psd = await exportPsd(doc, { fileName: 'component.psd' });
    expect(psd.ok).toBe(true);
    expect(psd.data!.degraded.some((item) => item.feature === 'mask.layer' && item.strategy === 'drop')).toBe(true);
    const psdImported = await importPsd(psd.data!.bytes, { fileName: 'component.psd' });
    expect(psdImported.ok).toBe(true);
    const nodes = collectNodes(psdImported.data!.document);
    expect(nodes.some((node) => node.name === 'Button Copy' && node.kind === 'group')).toBe(true);
    const masked = nodes.find((node) => node.name === 'Masked Shape');
    expect(masked?.blendMode).toBe('multiply');

    const sketch = await exportSketch(doc, { fileName: 'component.sketch' });
    expect(sketch.ok).toBe(true);
    expect(sketch.data!.degraded.some((item) => item.feature === 'mask.layer')).toBe(true);
    const sketchImported = await importSketch(sketch.data!.bytes, { fileName: 'component.sketch' });
    expect(sketchImported.ok).toBe(true);
    const sketchNodes = collectNodes(sketchImported.data!.document);
    const sketchMasked = sketchNodes.find((node) => node.name === 'Masked Shape');
    expect(sketchMasked?.blendMode).toBe('multiply');
    expect(sketchNodes.some((node) => node.kind === 'instance')).toBe(true);
  });

  it('roundtrips image fills through Sketch and reports PSD image-fill degradation', async () => {
    const store = new MemoryAssetStore();
    const png = encodePngRgba(2, 2, new Uint8Array([
      12, 34, 56, 255, 78, 90, 12, 255,
      34, 56, 78, 255, 90, 12, 34, 255
    ]))!;
    const stored = await store.put(png, 'image/png');
    const doc = createUddDocument({
      format: 'sketch',
      fileName: 'fill.sketch',
      mime: 'application/vnd.sketch',
      sha256: 'd'.repeat(64),
      byteLength: 1,
      importer: 'test',
      importerVersion: '0.1.0'
    });
    doc.assets.images.push({
      id: 'pattern',
      name: 'pattern.png',
      mime: 'image/png',
      sha256: stored.sha256,
      byteLength: stored.byteLength,
      width: 2,
      height: 2
    });
    doc.pages = [
      {
        id: 'page-fill',
        name: 'Page',
        children: [
          {
            id: 'board-fill',
            kind: 'frame',
            name: 'Board',
            frame: { x: 0, y: 0, width: 60, height: 40 },
            opacity: 1,
            visible: true,
            locked: false,
            fills: [{ type: 'solid', color: '#ffffff' }],
            clipsContent: true,
            children: [
              {
                id: 'pattern-rect',
                kind: 'shape',
                name: 'Pattern',
                frame: { x: 5, y: 5, width: 40, height: 30 },
                opacity: 1,
                visible: true,
                locked: false,
                shape: { type: 'rectangle' },
                fills: [{ type: 'image', assetId: 'pattern', fit: 'cover' }]
              }
            ]
          }
        ]
      }
    ];

    const sketch = await exportSketch(doc, { fileName: 'fill.sketch', assets: store });
    expect(sketch.ok).toBe(true);
    const imported = await importSketch(sketch.data!.bytes, { fileName: 'fill.sketch' });
    expect(imported.ok).toBe(true);
    const importedNodes = collectNodes(imported.data!.document);
    const patternNode = importedNodes.find((node) => node.kind === 'shape');
    expect(patternNode).toBeDefined();
    expect(Array.isArray(patternNode!.fills)).toBe(true);
    const imageFill = (patternNode!.fills as { type?: string; assetId?: string }[]).find((fill) => fill.type === 'image');
    expect(imageFill).toBeDefined();
    expect(typeof imageFill!.assetId).toBe('string');
    expect(imported.data!.document.assets.images.length).toBe(1);

    const psd = await exportPsd(doc, { fileName: 'fill.psd', assets: store });
    expect(psd.ok).toBe(true);
    expect(psd.data!.degraded.some(item => item.feature === 'fill.image' && item.strategy === 'rasterize')).toBe(true);
    const rect = doc.pages[0]!.children[0]!.children![0]!;
    rect.cornerRadius = 6;
    const rounded = await exportPsd(doc, { fileName: 'rounded.psd', assets: store });
    expect(rounded.data!.degraded.some(item => item.feature === 'fill.image' && item.strategy === 'drop')).toBe(true);
  });

  it('exposes cg convert CLI with output file and JSON report', async () => {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'cg-convert-cli-'));
    const previousExitCode = process.exitCode;
    try {
      const inputPath = path.join(temp, 'cli-input.psd');
      const outputPath = path.join(temp, 'cli-output.sketch');
      const reportPath = path.join(temp, 'report.json');
      await fs.writeFile(inputPath, psdFixture());
      const output: string[] = [];
      const stderr: string[] = [];
      const program = createProgram({
        stdout: (text) => output.push(text),
        stderr: (text) => stderr.push(text)
      });
      await program.parseAsync([
        'node',
        'cg',
        'convert',
        '--input',
        inputPath,
        '--to',
        'sketch',
        '--output',
        outputPath,
        '--report',
        reportPath
      ]);
      expect(process.exitCode).toBe(0);
      expect(stderr).toEqual([]);
      const report = JSON.parse(output.at(-1)!) as {
        ok: boolean;
        from: string;
        to: string;
        output: string;
        bytes: number;
        degraded: unknown[];
      };
      expect(report.ok).toBe(true);
      expect(report.from).toBe('psd');
      expect(report.to).toBe('sketch');
      expect(report.output).toBe(outputPath);
      expect(report.bytes).toBeGreaterThan(100);
      const written = new Uint8Array(await fs.readFile(outputPath));
      expect(written[0]).toBe(0x50);
      expect(written[1]).toBe(0x4b);
      const savedReport = JSON.parse(await fs.readFile(reportPath, 'utf8')) as { ok: boolean };
      expect(savedReport.ok).toBe(true);
    } finally {
      process.exitCode = previousExitCode;
      await fs.rm(temp, { recursive: true, force: true });
    }
  });

  it('supports explicit PSD -> Sketch export and rejects unsupported formats', async () => {
    const imported = await importPsd(psdFixture(), { fileName: 'sample.psd' });
    expect(imported.ok).toBe(true);
    const exported = await exportSketch(imported.data!.document, {
      fileName: 'direct.sketch',
      assets: imported.data!.assets
    });
    expect(exported.ok).toBe(true);
    expect(exported.data!.bytes.byteLength).toBeGreaterThan(100);

    const importedSketch = await importSketch(sketchFixture(), { fileName: 'sample.sketch' });
    expect(importedSketch.ok).toBe(true);
    const exportedPsd = await exportPsd(importedSketch.data!.document, {
      fileName: 'direct.psd',
      assets: importedSketch.data!.assets
    });
    expect(exportedPsd.ok).toBe(true);
    expect(exportedPsd.data!.bytes.byteLength).toBeGreaterThan(100);

    const unsupported = await convertDesign(psdFixture(), { to: 'png' as never });
    expect(unsupported.ok).toBe(false);
    expect(unsupported.errors[0]?.code).toBe('FORMAT_UNSUPPORTED');
    const garbage = await convertDesign(new Uint8Array([1, 2, 3]), { to: 'sketch' });
    expect(garbage.ok).toBe(false);
    expect(garbage.errors[0]?.code).toBe('FORMAT_DETECT_FAILED');
    const missingAssets = await exportSketch(imported.data!.document, { fileName: 'missing.sketch' });
    expect(missingAssets.ok).toBe(false);
    expect(missingAssets.errors[0]?.code).toBe('SKETCH_EXPORT_ASSETS_REQUIRED');
  });
});

describe('.cgpkg -> design formats', () => {
  const FONT_BYTES = new Uint8Array([0, 1, 2, 3]);
  const DECO_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 90"><circle cx="60" cy="45" r="20" fill="#ff3366"/></svg>';
  function cgpkgFixture(withShadow = false, textStyle: Record<string, string | number> = {}): Uint8Array {
    const scene = {
      format: 'canvas-gui.scene',
      schemaVersion: 1,
      revision: 1,
      canvas: { width: 120, height: 90, unit: 'px', colorSpace: 'srgb', background: '#101828', deviceScaleFactor: 1 },
      root: {
        id: 'root',
        type: 'group',
        frame: { x: 0, y: 0, width: 120, height: 90 },
        style: {},
        children: [
          {
            id: 'panel',
            type: 'box',
            name: 'Panel',
            frame: { x: 10, y: 10, width: 60, height: 40 },
            style: { backgroundColor: '#3366ff', borderRadius: '8px', ...(withShadow ? { boxShadow: '2px 3px 4px 1px #000000' } : {}) }
          },
          {
            id: 'title',
            type: 'text',
            name: 'Title',
            frame: { x: 12, y: 14, width: 56, height: 20 },
            fontAsset: 'font-1',
            text: 'Hello',
            style: { color: '#ffffff', fontSize: 14, fontWeight: 700, textAlign: 'center', ...textStyle }
          },
          {
            id: 'deco',
            type: 'svg',
            name: 'Deco',
            frame: { x: 0, y: 0, width: 120, height: 90 },
            fit: 'contain',
            source: { path: 'nodes/deco.svg', sha256: sha256OfText(DECO_SVG) },
            style: {}
          }
        ]
      },
      assets: {
        fonts: [
          { id: 'font-1', path: 'assets/fonts/font-1.ttf', family: 'Test Sans', weight: 400, style: 'normal', mime: 'font/ttf', sha256: sha256OfBytes(FONT_BYTES), license: 'test', source: 'test' }
        ],
        images: []
      },
      tokens: { cssVariables: {} },
      styles: []
    } as never;

    const sources = new Map<string, string>([['nodes/deco.svg', DECO_SVG]]);
    const assets = new Map<string, Uint8Array>([['assets/fonts/font-1.ttf', FONT_BYTES]]);

    return packPackage({
      scene,
      sources,
      assets,
      preview: encodePngRgba(120, 90, new Uint8Array(120 * 90 * 4).fill(255))!,
      compiledHtml: '<!DOCTYPE html><html><body></body></html>',
      renderReport: { ok: true },
      versions: { compiler: '0.1.0', renderer: '0.1.0' },
      createdAt: '2026-12-20T00:00:00.000Z'
    }).bytes;
  }

  it('detects .cgpkg and keeps text editable and boxes vector in PSD output', async () => {
    const bytes = cgpkgFixture();
    expect(await detectDesignFormat(bytes)).toBe('cgpkg');

    // 不提供 rasterize：SVG 节点应被记为不支持，而不是静默产出空图层。
    const converted = await convertDesign(bytes, { to: 'psd', fileName: 'design.cgpkg' });
    expect(converted.ok).toBe(true);
    const data = converted.data!;
    expect(data.from).toBe('cgpkg');
    expect(data.unsupported.some((item) => item.feature === 'scene.svg')).toBe(true);
    // 文字必须保持可编辑（不是栅格化）。
    expect(data.degraded.some((item) => item.feature === 'font.not-embedded')).toBe(true);

    const reimported = await importPsd(data.bytes, { fileName: 'out.psd' });
    expect(reimported.ok).toBe(true);
    const kinds: string[] = [];
    const walk = (node: { kind: string; children?: unknown[] }): void => {
      kinds.push(node.kind);
      for (const child of (node.children ?? []) as { kind: string; children?: unknown[] }[]) walk(child);
    };
    for (const node of reimported.data!.document.pages[0]!.children) {
      walk(node as { kind: string; children?: unknown[] });
    }
    expect(kinds).toContain('text');
    // 矩形现在带真实矢量轮廓，回读为 vector（不再是退化的 shape）。
    expect(kinds).toContain('vector');
  });

  it('keeps a text box border independent from editable glyphs, their stroke and preview', async () => {
    const bytes = cgpkgFixture(false, { border: '2px solid rgba(12, 120, 234, 0.5)', WebkitTextStroke: '1px #112233' });
    const requests: unknown[] = [];
    const result = await convertDesign(bytes, { to: 'psd', textPreviews: true,
      textPreviewRasterizer: async ({ node, frame, width, height }) => {
        requests.push({ border: node.style?.border, frame });
        return encodePngRgba(width, height, new Uint8Array(width * height * 4).fill(255));
      } });
    expect(result.errors).toEqual([]);
    expect(requests).toEqual([{ border: undefined, frame: { x: 14, y: 16, width: 52, height: 16 } }]);
    expect(result.data!.degraded.some(d => d.feature === 'css.properties' && d.nodeId === 'title')).toBe(false);
    const imported = await importPsd(result.data!.bytes);
    expect(imported.errors).toEqual([]);
    const outline = collectNodes(imported.data!.document).find(n => n.name === 'Title Border');
    expect(outline?.fills).toBeUndefined();
    expect(outline?.strokes).toMatchObject([{ width: 2, position: 'inside' }]);
    const psd = readPsd(result.data!.bytes, { useImageData: true, skipCompositeImageData: true });
    const [box, text] = psd.children!.find(layer => layer.name === 'Title')!.children!;
    expect(text!.text?.text).toBe('Hello');
    expect(text!.effects?.stroke?.[0].size?.value).toBe(1);
    expect(text!.imageData?.width).toBe(52);
    expect(box!.opacity).toBeCloseTo(0.5, 2);
    expect(box!.vectorStroke).toMatchObject({ strokeEnabled: true, fillEnabled: false, lineAlignment: 'inside',
      content: { color: { r: 12, g: 120, b: 234 } } });
    expect(box!.vectorMask!.paths[0].knots.length).toBe(4);
    const pixels = box!.imageData!;
    expect(pixels.data[3]).toBe(255);
    expect(pixels.data[(pixels.width * 10 + 20) * 4 + 3]).toBe(0);
  });

  it.each(['solid', 'dashed', 'dotted'])('preserves rounded %s borders from CSS longhands', async style => {
    const result = await convertDesign(cgpkgFixture(false, {
      'border-style': style, 'border-width': 2, 'border-color': '#fff', 'border-radius': '5px'
    }), { to: 'psd' });
    expect(result.errors).toEqual([]);
    const psd = readPsd(result.data!.bytes, { skipLayerImageData: true, skipCompositeImageData: true });
    const border = psd.children!.find(l => l.name === 'Title')!.children![0]!;
    expect(border.vectorMask!.paths[0].knots.length).toBe(8);
    expect(border.vectorStroke?.lineWidth?.value).toBe(2);
    expect(border.vectorStroke?.lineDashSet?.length).toBe(style === 'solid' ? 0 : 2);
    if (style === 'dotted') expect(border.vectorStroke?.lineCapType).toBe('round');
  });

  it('leaves disabled borders alone and reports raster fallback for asymmetric borders', async () => {
    const plain = await convertDesign(cgpkgFixture(false, { border: 'none' }), { to: 'psd' });
    expect(collectNodes(plain.data!.document).find(n => n.id === 'title')?.kind).toBe('text');
    expect(plain.data!.degraded.some(d => d.nodeId === 'title' && d.feature === 'css.properties')).toBe(false);
    const asymmetric = await convertDesign(cgpkgFixture(false, { borderLeft: '3px solid red' }), {
      to: 'psd', rasterize: async ({ width, height }) => encodePngRgba(width, height, new Uint8Array(width * height * 4))
    });
    expect(asymmetric.data!.degraded).toContainEqual(expect.objectContaining({
      feature: 'scene.text', strategy: 'rasterize', nodeId: 'title', message: expect.stringContaining('text-border')
    }));
  });

  it('rasterizes SVG nodes when a rasterizer is supplied', async () => {
    const bytes = cgpkgFixture();
    let requested = 0;
    const converted = await convertDesign(bytes, {
      to: 'psd',
      fileName: 'design.cgpkg',
      rasterize: async (request) => {
        requested += 1;
        if (request.node.id === 'deco') {
          expect(request.width).toBe(120);
          expect(request.height).toBe(90);
        } else {
          expect(request.node.id).toBe('title');
        }
        return encodePngRgba(request.width, request.height, new Uint8Array(request.width * request.height * 4).fill(128));
      }
    });
    expect(converted.ok).toBe(true);
    expect(requested).toBe(2);
    const data = converted.data!;
    expect(data.unsupported.some((item) => item.feature === 'scene.svg')).toBe(false);
    expect(data.degraded.some((item) => item.feature === 'scene.svg' && item.strategy === 'rasterize')).toBe(true);
  });

  it('anchors centered PSD text at the center and places its baseline below the frame top', async () => {
    const converted = await convertDesign(cgpkgFixture(), { to: 'psd', fileName: 'design.cgpkg' });
    expect(converted.ok).toBe(true);
    const psd = readPsd(converted.data!.bytes, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true });
    const title = psd.children?.find((layer) => layer.name === 'Title');
    expect(title?.text?.transform?.[4]).toBe(40);
    expect(title?.text?.transform?.[5]).toBeCloseTo(25.2);
  });

  it('writes and imports PSD layers in Photoshop paint order', async () => {
    const converted = await convertDesign(cgpkgFixture(), { to: 'psd', fileName: 'design.cgpkg' });
    expect(converted.ok).toBe(true);
    const psd = readPsd(converted.data!.bytes, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true });
    const names = psd.children!.map((layer) => layer.name);
    expect(names.indexOf('Panel')).toBeLessThan(names.indexOf('Title'));
    const imported = await importPsd(converted.data!.bytes, { fileName: 'out.psd' });
    const importedNames = collectNodes(imported.data!.document).map((node) => node.name);
    expect(importedNames.indexOf('Panel')).toBeLessThan(importedNames.indexOf('Title'));
  });

  it('stores the package preview as the PSD composite when all nodes are converted', async () => {
    const converted = await convertDesign(cgpkgFixture(), {
      to: 'psd',
      rasterize: async (request) => encodePngRgba(request.width, request.height, new Uint8Array(request.width * request.height * 4))
    });
    expect(converted.ok).toBe(true);
    await importPsd(converted.data!.bytes);
    const psd = readPsd(converted.data!.bytes, { useImageData: true, skipLayerImageData: true, skipThumbnail: true });
    expect(psd.imageData?.width).toBe(120);
    expect(Array.from(psd.imageData!.data.slice(0, 4))).toEqual([255, 255, 255, 255]);
  });

  it('keeps editable PSD text and its rendered bitmap, then discards stale previews', async () => {
    const converted = await convertDesign(cgpkgFixture(), {
      to: 'psd',
      rasterize: async (request) => encodePngRgba(request.width, request.height,
        new Uint8Array(request.width * request.height * 4).fill(180))
    });
    expect(converted.ok).toBe(true);
    const imported = await importPsd(converted.data!.bytes);
    expect(imported.ok).toBe(true);
    const psd = readPsd(converted.data!.bytes, { useImageData: true, skipCompositeImageData: true, skipThumbnail: true });
    const title = psd.children!.find((layer) => layer.name === 'Title');
    expect(title?.text?.text).toBe('Hello');
    expect(title?.imageData?.width).toBe(56);
    expect(title?.imageData?.height).toBe(20);
    expect(title?.imageData?.data[0]).toBe(180);
    const node = collectNodes(imported.data!.document).find((item) => item.kind === 'text');
    expect(node?.kind).toBe('text');
    if (node?.kind !== 'text') throw new Error('Text layer missing');
    expect(node.text.preview).toBeDefined();
    node.text.runs[0]!.text = 'Changed';
    const edited = await exportPsd(imported.data!.document, { assets: imported.data!.assets });
    expect(edited.ok).toBe(true);
    expect(edited.data!.degraded.some((item) => item.feature === 'text.raster-preview')).toBe(true);
  });

  it('reports a failed text preview without dropping editable text', async () => {
    const converted = await convertDesign(cgpkgFixture(), {
      to: 'psd',
      rasterize: async (request) => request.node.type === 'text' ? undefined :
        encodePngRgba(request.width, request.height, new Uint8Array(request.width * request.height * 4))
    });
    expect(converted.ok).toBe(true);
    expect(converted.data!.warnings.some((item) => item.code === 'CGPKG_TEXT_PREVIEW_FAILED')).toBe(true);
    expect(converted.data!.unsupported.some((item) => item.feature === 'scene.text')).toBe(false);
    expect(collectNodes(converted.data!.document).some((item) => item.kind === 'text')).toBe(true);
  });

  it('rasterizes CSS shadows with room outside the frame', async () => {
    const requests: { id: string; width: number; height: number; padding?: number }[] = [];
    const converted = await convertDesign(cgpkgFixture(true), {
      to: 'psd',
      rasterize: async (request) => {
        requests.push({ id: request.node.id, width: request.width, height: request.height, padding: request.padding });
        return encodePngRgba(request.width, request.height, new Uint8Array(request.width * request.height * 4));
      }
    });
    expect(converted.ok).toBe(true);
    expect(requests.find((request) => request.id === 'panel')).toEqual({ id: 'panel', width: 92, height: 72, padding: 16 });
    const panel = collectNodes(converted.data!.document).find((node) => node.id === 'panel');
    expect(panel?.kind).toBe('image');
    expect(panel?.frame).toEqual({ x: -6, y: -6, width: 92, height: 72 });
  });
});

describe('Sketch image layers', () => {
  it('exports images as rectangle + pattern fill, not bitmap layers', async () => {
    // 回归：早期导出器用 bitmap 层写图片，Figma 导入 .sketch 时会建出图层却渲染不出
    // 图片（空白/纯黑）。真实 Sketch 文件一律把图片挂在 rectangle 的 pattern fill 上。
    const store = new MemoryAssetStore();
    const png = encodePngRgba(2, 2, new Uint8Array(2 * 2 * 4).fill(200))!;
    const stored = await store.put(png, 'image/png');
    const doc = createUddDocument({
      format: 'sketch',
      fileName: 'image.sketch',
      mime: 'application/vnd.sketch',
      sha256: 'e'.repeat(64),
      byteLength: 1,
      importer: 'test',
      importerVersion: '0.1.0'
    });
    doc.pages = [
      {
        id: 'page-1',
        name: 'Page',
        children: [
          {
            id: 'board',
            kind: 'frame',
            name: 'Board',
            frame: { x: 0, y: 0, width: 40, height: 30 },
            opacity: 1,
            visible: true,
            locked: false,
            children: [
              {
                id: 'photo',
                kind: 'image',
                name: 'Photo',
                frame: { x: 0, y: 0, width: 40, height: 30 },
                opacity: 1,
                visible: true,
                locked: false,
                image: { assetId: 'photo' }
              }
            ]
          }
        ]
      }
    ];
    doc.assets.images.push({
      id: 'photo',
      name: 'photo.png',
      mime: 'image/png',
      sha256: stored.sha256,
      byteLength: stored.byteLength,
      width: 2,
      height: 2,
      source: 'test'
    });

    const exported = await exportSketch(doc, { fileName: 'image.sketch', assets: store });
    expect(exported.ok).toBe(true);
    const files = readFormatZip(exported.data!.bytes).files;
    const pageName = [...files.keys()].find((name) => name.startsWith('pages/'))!;
    const page = JSON.parse(new TextDecoder().decode(files.get(pageName)!)) as Record<string, unknown>;

    let bitmaps = 0;
    let patternRects = 0;
    const walk = (node: Record<string, unknown>): void => {
      if (node._class === 'bitmap') bitmaps += 1;
      const style = node.style as Record<string, unknown> | undefined;
      const fills = (style?.fills ?? []) as Record<string, unknown>[];
      if (node._class === 'rectangle' && fills.some((fill) => fill.fillType === 4 && fill.image)) {
        patternRects += 1;
      }
      for (const child of (node.layers ?? []) as Record<string, unknown>[]) walk(child);
    };
    walk(page);
    expect(bitmaps).toBe(0);
    expect(patternRects).toBe(1);
  });
});


describe('font name mapping', () => {
  it('reads font name tables and writes PostScript names into PSD text layers', async () => {
    // 回归：PSD 的 TySh FontSet 存的是 PostScript 名（真实 Photoshop 文件里 Arial 写作
    // "ArialMT"）。早期导出器只写显示名，对方装了同一个字体仍被判定为"缺字体"。
    const names = readFontNames(minimalTtf('TestFamily', 'TestFamily-Bold', 'Test Family Bold'));
    expect(names?.family).toBe('TestFamily');
    expect(names?.postScriptName).toBe('TestFamily-Bold');
    expect(preferredFontFamily(names)).toBe('TestFamily');

    const store = new MemoryAssetStore();
    const doc = createUddDocument({
      format: 'sketch',
      fileName: 'font.sketch',
      mime: 'application/vnd.sketch',
      sha256: 'f'.repeat(64),
      byteLength: 1,
      importer: 'test',
      importerVersion: '0.1.0'
    });
    doc.assets.fonts.push({
      id: 'font-1',
      family: 'TestFamily',
      postScriptName: 'TestFamily-Bold',
      weight: 700,
      source: 'test'
    });
    doc.pages = [
      {
        id: 'page-1',
        name: 'Page',
        children: [
          {
            id: 'board',
            kind: 'frame',
            name: 'Board',
            frame: { x: 0, y: 0, width: 200, height: 60 },
            opacity: 1,
            visible: true,
            locked: false,
            children: [
              {
                id: 'title',
                kind: 'text',
                name: 'Title',
                frame: { x: 0, y: 0, width: 200, height: 40 },
                opacity: 1,
                visible: true,
                locked: false,
                text: { runs: [{ text: 'Hello', style: { fontFamily: 'TestFamily', fontSize: 20 } }] }
              }
            ]
          }
        ]
      }
    ];

    const exported = await exportPsd(doc, { fileName: 'font.psd', assets: store });
    expect(exported.ok).toBe(true);
    const reimported = await importPsd(exported.data!.bytes, { fileName: 'font.psd' });
    expect(reimported.ok).toBe(true);
    const textNode = collectNodes(reimported.data!.document).find((node) => node.kind === 'text');
    expect(textNode?.kind).toBe('text');
    if (textNode?.kind === 'text') {
      // 回读得到的是 PSD 里实际写入的字体引用。
      expect(textNode.text.runs[0]?.style.fontFamily).toBe('TestFamily-Bold');
    }
    const sketch = await exportSketch(doc, { fileName: 'font.sketch', assets: store });
    expect(sketch.ok).toBe(true);
    const files = readFormatZip(sketch.data!.bytes).files;
    const page = [...files.entries()].find(([name]) => name.startsWith('pages/'))!;
    expect(new TextDecoder().decode(page[1])).toContain('TestFamily-Bold');
  });
});

/** 构造只含 name 表的最小 TTF，用于验证名称解析。 */
function minimalTtf(family: string, postScriptName: string, fullName: string): Uint8Array {
  const records: Array<{ nameId: number; value: string }> = [
    { nameId: 1, value: family },
    { nameId: 4, value: fullName },
    { nameId: 6, value: postScriptName }
  ];
  const encoded = records.map((record) => {
    const bytes: number[] = [];
    for (const char of record.value) {
      const code = char.charCodeAt(0);
      bytes.push((code >> 8) & 0xff, code & 0xff);
    }
    return { nameId: record.nameId, bytes };
  });

  const headerSize = 12 + 16;
  const count = encoded.length;
  const storageSize = encoded.reduce((sum, item) => sum + item.bytes.length, 0);
  const out = new Uint8Array(headerSize + 6 + count * 12 + storageSize);
  const view = new DataView(out.buffer);

  view.setUint32(0, 0x00010000);
  view.setUint16(4, 1); // table count
  out.set([0x6e, 0x61, 0x6d, 0x65], 12); // 'name'
  view.setUint32(20, headerSize);
  view.setUint32(24, 6 + count * 12 + storageSize);

  const nameTable = headerSize;
  view.setUint16(nameTable, 0);
  view.setUint16(nameTable + 2, count);
  view.setUint16(nameTable + 4, 6 + count * 12);

  let storageOffset = 0;
  encoded.forEach((item, index) => {
    const record = nameTable + 6 + index * 12;
    view.setUint16(record, 3); // platform: Windows
    view.setUint16(record + 2, 1); // encoding: Unicode BMP
    view.setUint16(record + 4, 0x409); // language
    view.setUint16(record + 6, item.nameId);
    view.setUint16(record + 8, item.bytes.length);
    view.setUint16(record + 10, storageOffset);
    out.set(item.bytes, nameTable + 6 + count * 12 + storageOffset);
    storageOffset += item.bytes.length;
  });

  return out;
}
