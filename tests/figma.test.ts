import { describe, expect, it } from 'vitest';
import { writePsd, type Psd } from 'ag-psd';
import { projectUddToScene, validateUddDocument } from '@canvas-gui/document';
import { encodePngRgba, writeFormatZip } from '@canvas-gui/formats-shared';
import {
  FIGMA_BRIDGE_FORMAT,
  bytesToBase64,
  detectFigma,
  exportFigmaBridge,
  importFigma
} from '@canvas-gui/formats-figma';
import { importSketch } from '@canvas-gui/formats-sketch';
import { importPsd } from '@canvas-gui/formats-psd';
import { convertDesign, detectDesignFormat } from '@canvas-gui/formats-convert';

function bridgeFixture(): Record<string, unknown> {
  const png = encodePngRgba(2, 2, new Uint8Array([
    255, 0, 0, 255, 0, 255, 0, 255,
    0, 0, 255, 255, 255, 255, 255, 255
  ]))!;
  return {
    format: FIGMA_BRIDGE_FORMAT,
    version: 1,
    name: 'Figma Bridge Test',
    images: {
      photo: {
        mime: 'image/png',
        base64: bytesToBase64(png),
        width: 2,
        height: 2
      }
    },
    document: {
      id: 'doc',
      name: 'Figma Bridge Test',
      type: 'DOCUMENT',
      children: [
        {
          id: 'page-1',
          type: 'CANVAS',
          name: 'Page 1',
          children: [
            {
              id: 'frame-1',
              type: 'FRAME',
              name: 'Home',
              x: 0,
              y: 0,
              width: 200,
              height: 120,
              clipsContent: true,
              fills: [{ type: 'SOLID', color: { r: 0.95, g: 0.93, b: 0.88, a: 1 } }],
              children: [
                {
                  id: 'rect-1',
                  type: 'RECTANGLE',
                  name: 'Card',
                  x: 10,
                  y: 10,
                  width: 80,
                  height: 40,
                  cornerRadius: 8,
                  fills: [
                    {
                      type: 'GRADIENT_LINEAR',
                      gradientStops: [
                        { position: 0, color: { r: 1, g: 0.5, b: 0, a: 1 } },
                        { position: 1, color: { r: 0.8, g: 0.1, b: 0.3, a: 1 } }
                      ],
                      gradientHandlePositions: [
                        { x: 0, y: 0 },
                        { x: 1, y: 1 }
                      ]
                    }
                  ],
                  strokes: [{ type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.1, a: 1 } }],
                  strokeWeight: 2,
                  strokeAlign: 'INSIDE'
                },
                {
                  id: 'vector-1',
                  type: 'VECTOR',
                  name: 'Triangle',
                  x: 100,
                  y: 10,
                  width: 40,
                  height: 30,
                  fills: [{ type: 'SOLID', color: { r: 0.2, g: 0.6, b: 0.4, a: 1 } }],
                  vectorPaths: [{ windingRule: 'NONZERO', data: 'M 0 30 L 20 0 L 40 30 Z' }]
                },
                {
                  id: 'text-1',
                  type: 'TEXT',
                  name: 'Title',
                  x: 10,
                  y: 60,
                  width: 160,
                  height: 30,
                  characters: 'Hello Figma',
                  style: {
                    fontFamily: 'Inter',
                    fontSize: 20,
                    fontWeight: 700,
                    textAlignHorizontal: 'LEFT'
                  },
                  fills: [{ type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.1, a: 1 } }]
                },
                {
                  id: 'image-1',
                  type: 'RECTANGLE',
                  name: 'Photo',
                  x: 150,
                  y: 60,
                  width: 32,
                  height: 32,
                  fills: [{ type: 'IMAGE', imageHash: 'photo', scaleMode: 'FILL' }]
                },
                {
                  id: 'mask-1',
                  type: 'RECTANGLE',
                  name: 'Mask',
                  x: 0,
                  y: 0,
                  width: 20,
                  height: 20,
                  isMask: true,
                  fills: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 } }]
                },
                {
                  id: 'comp-1',
                  type: 'COMPONENT',
                  name: 'Badge',
                  x: 10,
                  y: 90,
                  width: 40,
                  height: 20,
                  fills: [{ type: 'SOLID', color: { r: 0.2, g: 0.3, b: 0.9, a: 1 } }],
                  children: [
                    {
                      id: 'comp-child',
                      type: 'RECTANGLE',
                      name: 'Badge Dot',
                      x: 4,
                      y: 4,
                      width: 6,
                      height: 6,
                      fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1, a: 1 } }]
                    }
                  ]
                },
                {
                  id: 'inst-1',
                  type: 'INSTANCE',
                  name: 'Badge Copy',
                  x: 60,
                  y: 90,
                  width: 40,
                  height: 20,
                  componentId: 'comp-1'
                }
              ]
            }
          ]
        }
      ]
    }
  };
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

/** 仅含一个白色文字图层的 PSD，用于验证文字颜色经 Figma 桥接往返。 */
function psdWithColoredText(): Uint8Array {
  const psd: Psd = {
    width: 120,
    height: 40,
    channels: 3,
    bitsPerChannel: 8,
    colorMode: 3,
    children: [
      {
        name: 'Title',
        top: 4,
        left: 4,
        right: 116,
        bottom: 36,
        opacity: 1,
        blendMode: 'normal',
        text: {
          text: 'White Title',
          transform: [1, 0, 0, 1, 4, 4],
          style: {
            font: { name: 'Arial-BoldMT' },
            fontSize: 20,
            fillColor: { r: 255, g: 255, b: 255 }
          },
          paragraphStyle: { justification: 'left' }
        }
      }
    ]
  };
  const out = writePsd(psd, { generateThumbnail: false });
  return out instanceof Uint8Array ? out : new Uint8Array(out);
}

/** 在 bridge JSON 中递归找到第一个 TEXT 节点。 */
function findFigmaText(payload: {
  document?: Record<string, unknown>;
  children?: Record<string, unknown>[];
}): Record<string, unknown> | undefined {
  const roots = payload.document ? [payload.document] : (payload.children ?? []);
  const walk = (node: Record<string, unknown>): Record<string, unknown> | undefined => {
    if (node.type === 'TEXT') return node;
    for (const child of (node.children ?? []) as Record<string, unknown>[]) {
      const found = walk(child);
      if (found) return found;
    }
    return undefined;
  };
  for (const root of roots) {
    const found = walk(root);
    if (found) return found;
  }
  return undefined;
}

function simplePsd(): Uint8Array {
  const data = new Uint8ClampedArray(8 * 8 * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 30;
    data[i + 1] = 120;
    data[i + 2] = 220;
    data[i + 3] = 255;
  }
  const psd: Psd = {
    width: 16,
    height: 16,
    channels: 4,
    bitsPerChannel: 8,
    colorMode: 3,
    children: [
      {
        name: 'Layer',
        top: 2,
        left: 2,
        right: 10,
        bottom: 10,
        opacity: 1,
        blendMode: 'normal',
        imageData: { width: 8, height: 8, data }
      }
    ]
  };
  const out = writePsd(psd, { generateThumbnail: false });
  return out instanceof Uint8Array ? out : new Uint8Array(out);
}

function simpleSketch(): Uint8Array {
  const encoder = new TextEncoder();
  const doc = { _class: 'document', do_objectID: 'doc-1', pages: [{ _ref: 'pages/p1' }] };
  const page = {
    _class: 'page',
    do_objectID: 'p1',
    name: 'Page 1',
    layers: [
      {
        _class: 'artboard',
        do_objectID: 'board-1',
        name: 'Board',
        frame: { x: 0, y: 0, width: 80, height: 60 },
        hasBackgroundColor: true,
        backgroundColor: { red: 1, green: 1, blue: 1, alpha: 1 },
        layers: [
          {
            _class: 'rectangle',
            do_objectID: 'rect-1',
            name: 'Box',
            frame: { x: 10, y: 10, width: 40, height: 30 },
            style: { fills: [{ isEnabled: true, fillType: 0, color: { red: 0.8, green: 0.2, blue: 0.2, alpha: 1 } }] }
          }
        ]
      }
    ]
  };
  return writeFormatZip(
    new Map([
      ['document.json', encoder.encode(JSON.stringify(doc))],
      ['meta.json', encoder.encode('{"appVersion":"101"}')],
      ['pages/p1.json', encoder.encode(JSON.stringify(page))]
    ])
  );
}

describe('Figma bridge adapter', () => {
  it('imports plugin/REST bridge JSON into UDD, validates and projects to Scene', async () => {
    const payload = bridgeFixture();
    const bytes = new TextEncoder().encode(JSON.stringify(payload));
    expect(await detectFigma(bytes)).toBe(true);
    expect(await detectDesignFormat(bytes)).toBe('figma');

    const imported = await importFigma(bytes, { fileName: 'figma-bridge.figma.json' });
    expect(imported.ok).toBe(true);
    const data = imported.data!;
    expect(data.document.source.format).toBe('figma');
    expect(data.document.compatibility.level).toBe('C');
    expect(validateUddDocument(data.document).ok).toBe(true);

    const nodes = collectNodes(data.document);
    expect(nodes.some((node) => node.kind === 'frame' && node.name === 'Home')).toBe(true);
    const card = nodes.find((node) => node.name === 'Card');
    expect(card?.kind).toBe('shape');
    expect((card?.fills as { type?: string }[])[0]?.type).toBe('gradient');
    expect((card?.strokes as { color?: string }[])[0]?.color).toBe('#1a1a1a');
    const triangle = nodes.find((node) => node.name === 'Triangle');
    expect(triangle?.kind).toBe('vector');
    const title = nodes.find((node) => node.name === 'Title');
    expect(title?.kind).toBe('text');
    const imageNode = nodes.find((node) => node.name === 'Photo');
    expect(imageNode?.kind).toBe('shape');
    expect((imageNode?.fills as { type?: string }[])[0]).toMatchObject({ type: 'image' });
    expect(nodes.some((node) => node.kind === 'mask')).toBe(true);
    expect(nodes.some((node) => node.kind === 'component')).toBe(true);
    expect(nodes.some((node) => node.kind === 'instance' && node.name === 'Badge Copy')).toBe(true);
    expect(data.document.assets.images).toHaveLength(1);
    const stored = await data.assets.get(data.document.assets.images[0]!.sha256);
    expect(stored?.bytes[0]).toBe(0x89);
    expect(data.degraded.some((item) => item.feature === 'mask')).toBe(true);

    const projected = await projectUddToScene(data.document, {
      assets: data.assets,
      defaultFont: { family: 'Inter', bytes: new Uint8Array([1, 2, 3]), weight: 400 }
    });
    expect(projected.ok).toBe(true);
    expect(projected.data!.scene.root.children.length).toBeGreaterThan(0);
  });

  it('converts Figma bridge JSON to Sketch and PSD, and re-exports UDD to Figma bridge JSON', async () => {
    const bytes = new TextEncoder().encode(JSON.stringify(bridgeFixture()));
    const imported = await importFigma(bytes, { fileName: 'in.figma.json' });
    expect(imported.ok).toBe(true);

    const toSketch = await convertDesign(bytes, { to: 'sketch', fileName: 'in.figma.json' });
    expect(toSketch.ok).toBe(true);
    const sketchImported = await importSketch(toSketch.data!.bytes, { fileName: 'out.sketch' });
    expect(sketchImported.ok).toBe(true);
    expect(collectNodes(sketchImported.data!.document).some((node) => node.kind === 'text')).toBe(true);

    const toPsd = await convertDesign(bytes, { to: 'psd', fileName: 'in.figma.json' });
    expect(toPsd.ok).toBe(true);
    const psdImported = await importPsd(toPsd.data!.bytes, { fileName: 'out.psd' });
    expect(psdImported.ok).toBe(true);
    expect(collectNodes(psdImported.data!.document).some((node) => node.kind === 'text')).toBe(true);
    expect(collectNodes(psdImported.data!.document).some((node) => node.name === 'Badge Copy')).toBe(true);

    const exported = await exportFigmaBridge(imported.data!.document, {
      fileName: 'roundtrip.figma.json',
      assets: imported.data!.assets
    });
    expect(exported.ok).toBe(true);
    expect(await detectFigma(exported.data!.bytes)).toBe(true);
    const reimported = await importFigma(exported.data!.bytes, { fileName: 'roundtrip.figma.json' });
    expect(reimported.ok).toBe(true);
    expect(validateUddDocument(reimported.data!.document).ok).toBe(true);
    expect(collectNodes(reimported.data!.document).some((node) => node.kind === 'image' || (node.fills as { type?: string }[] | undefined)?.some((fill) => fill.type === 'image'))).toBe(true);
  });

  it('converts PSD and Sketch inputs to Figma bridge JSON and back', async () => {
    const psdToFigma = await convertDesign(simplePsd(), { to: 'figma', fileName: 'simple.psd' });
    expect(psdToFigma.ok).toBe(true);
    expect(psdToFigma.data!.fileName).toBe('simple.figma.json');
    expect(await detectFigma(psdToFigma.data!.bytes)).toBe(true);
    const figmaDoc = await importFigma(psdToFigma.data!.bytes, { fileName: 'simple.figma.json' });
    expect(figmaDoc.ok).toBe(true);
    expect(validateUddDocument(figmaDoc.data!.document).ok).toBe(true);

    const sketchToFigma = await convertDesign(simpleSketch(), { to: 'figma', fileName: 'simple.sketch' });
    expect(sketchToFigma.ok).toBe(true);
    expect(await detectFigma(sketchToFigma.data!.bytes)).toBe(true);
    const figmaDoc2 = await importFigma(sketchToFigma.data!.bytes, { fileName: 'simple.figma.json' });
    expect(figmaDoc2.ok).toBe(true);
    expect(collectNodes(figmaDoc2.data!.document).some((node) => node.kind === 'shape')).toBe(true);
  });

  it('rejects invalid JSON and reports image-fill degradation when bytes are missing', async () => {
    expect(await detectFigma(new TextEncoder().encode('{"hello":1}'))).toBe(false);
    const bad = await importFigma(new TextEncoder().encode('{"hello":1}'));
    expect(bad.ok).toBe(false);
    expect(bad.errors[0]?.code).toBe('FIGMA_FORMAT_UNSUPPORTED');

    const payload = bridgeFixture();
    delete (payload.images as Record<string, unknown>).photo;
    const imported = await importFigma(new TextEncoder().encode(JSON.stringify(payload)));
    expect(imported.ok).toBe(true);
    expect(imported.data!.degraded.some((item) => item.feature === 'fill.image')).toBe(true);
    expect(imported.data!.warnings.some((item) => item.code === 'FIGMA_IMAGE_FILL_MISSING')).toBe(true);
  });

  it('preserves text color through Figma bridge export and re-import', async () => {
    // 回归：文字颜色在 UDD 中位于 run.style.color，Figma 表达为节点 SOLID fill；
    // 早期导出器两者都没写，导致经 Figma 桥接后文字退化为默认黑色。
    const imported = await importPsd(psdWithColoredText(), { fileName: 'text.psd' });
    expect(imported.ok).toBe(true);
    const sourceText = collectNodes(imported.data!.document).find((node) => node.kind === 'text');
    expect(sourceText?.kind).toBe('text');
    const sourceColor = sourceText?.kind === 'text' ? sourceText.text.runs[0]?.style.color : undefined;
    expect(sourceColor).toBe('#ffffff');

    const exported = await exportFigmaBridge(imported.data!.document, { fileName: 'text.figma.json' });
    expect(exported.ok).toBe(true);
    const payload = JSON.parse(new TextDecoder().decode(exported.data!.bytes)) as {
      document?: Record<string, unknown>;
      children?: Record<string, unknown>[];
    };
    const textNode = findFigmaText(payload);
    expect(textNode).toBeDefined();
    expect(Array.isArray(textNode?.fills)).toBe(true);

    const reimported = await importFigma(exported.data!.bytes, { fileName: 'text.figma.json' });
    expect(reimported.ok).toBe(true);
    const roundText = collectNodes(reimported.data!.document).find((node) => node.kind === 'text');
    expect(roundText?.kind).toBe('text');
    const roundColor = roundText?.kind === 'text' ? roundText.text.runs[0]?.style.color : undefined;
    expect(roundColor).toBe('#ffffff');
  });
});
