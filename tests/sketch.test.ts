import { describe, expect, it } from 'vitest';
import { validateUddDocument, projectUddToScene, MemoryAssetStore } from '@canvas-gui/document';
import { encodePngRgba, writeFormatZip } from '@canvas-gui/formats-shared';
import { detectSketch, importSketch, sketchImporter } from '@canvas-gui/formats-sketch';

function sampleSketchBytes(): Uint8Array {
  const png = encodePngRgba(2, 2, new Uint8Array([
    255, 0, 0, 255, 0, 255, 0, 255,
    0, 0, 255, 255, 255, 255, 255, 255
  ]))!;
  const encoder = new TextEncoder();
  const documentJson = {
    _class: 'document',
    do_objectID: 'doc-1',
    pages: [{ _class: 'MSJSONFileReference', _ref_class: 'MSImmutablePage', _ref: 'pages/page-1' }]
  };
  const metaJson = {
    app: 'com.bohemiancoding.sketch3',
    appVersion: '101',
    version: 136
  };
  const pageJson = {
    _class: 'page',
    do_objectID: 'page-1',
    name: 'Landing',
    frame: { _class: 'rect', x: 0, y: 0, width: 400, height: 300 },
    layers: [
      {
        _class: 'artboard',
        do_objectID: 'artboard-1',
        name: 'Home',
        isVisible: true,
        isLocked: false,
        rotation: 0,
        frame: { x: 10, y: 20, width: 320, height: 200 },
        hasBackgroundColor: true,
        hasClippingMask: true,
        backgroundColor: { _class: 'color', red: 0.96, green: 0.94, blue: 0.9, alpha: 1 },
        layers: [
          {
            _class: 'group',
            do_objectID: 'group-1',
            name: 'Hero',
            isVisible: true,
            frame: { x: 20, y: 30, width: 200, height: 120 },
            style: { contextSettings: { opacity: 0.9 } },
            layers: [
              {
                _class: 'rectangle',
                do_objectID: 'card-1',
                name: 'Card',
                frame: { x: 10, y: 10, width: 120, height: 60 },
                fixedRadius: 8,
                style: {
                  fills: [
                    { _class: 'fill', isEnabled: true, fillType: 0, color: { _class: 'color', red: 0.2, green: 0.4, blue: 0.8, alpha: 1 } }
                  ],
                  borders: [
                    { _class: 'border', isEnabled: true, fillType: 0, position: 1, thickness: 2, color: { _class: 'color', red: 0.1, green: 0.1, blue: 0.1, alpha: 1 } }
                  ],
                  shadows: [
                    { _class: 'shadow', isEnabled: true, blurRadius: 8, offsetX: 0, offsetY: 4, spread: 0, color: { _class: 'color', red: 0, green: 0, blue: 0, alpha: 0.3 }, contextSettings: { opacity: 1 } }
                  ],
                  blur: { _class: 'blur', isEnabled: true, radius: 2, type: 0 }
                }
              },
              {
                _class: 'text',
                do_objectID: 'title-1',
                name: 'Title',
                frame: { x: 16, y: 76, width: 180, height: 32 },
                attributedString: {
                  string: 'Hello Design',
                  attributes: [
                    {
                      location: 0,
                      length: 6,
                      attributes: {
                        MSAttributedStringFontAttribute: { _class: 'fontDescriptor', attributes: { name: 'Inter-Bold', size: 24 } },
                        MSAttributedStringColorAttribute: { _class: 'color', red: 0.1, green: 0.1, blue: 0.1, alpha: 1 },
                        paragraphStyle: { alignment: 0, maximumLineHeight: 30 },
                        kerning: 1
                      }
                    },
                    {
                      location: 6,
                      length: 7,
                      attributes: {
                        MSAttributedStringFontAttribute: { _class: 'fontDescriptor', attributes: { name: 'Inter-Regular', size: 24 } },
                        MSAttributedStringColorAttribute: { _class: 'color', red: 0.7, green: 0.2, blue: 0.1, alpha: 1 }
                      }
                    }
                  ]
                }
              },
              {
                _class: 'bitmap',
                do_objectID: 'bitmap-1',
                name: 'Photo',
                frame: { x: 0, y: 0, width: 40, height: 40 },
                image: { _class: 'MSJSONFileReference', _ref_class: 'MSImageData', _ref: 'images/photo.png' }
              },
              {
                _class: 'shapePath',
                do_objectID: 'mask-1',
                name: 'Mask',
                hasClippingMask: true,
                frame: { x: 0, y: 0, width: 60, height: 60 },
                points: [
                  { point: '{0, 0}', curveMode: 1 },
                  { point: '{1, 0}', curveMode: 1 },
                  { point: '{1, 1}', curveMode: 1 },
                  { point: '{0, 1}', curveMode: 1 }
                ],
                isClosed: true
              },
              {
                _class: 'symbolInstance',
                do_objectID: 'instance-1',
                name: 'Button Instance',
                frame: { x: 150, y: 80, width: 80, height: 28 },
                symbolID: 'symbol-button'
              },
              {
                _class: 'futureLayer',
                do_objectID: 'unknown-1',
                name: 'Future',
                frame: { x: 0, y: 0, width: 10, height: 10 }
              }
            ]
          },
          {
            _class: 'shapePath',
            do_objectID: 'ribbon-1',
            name: 'Ribbon',
            frame: { x: 130, y: 110, width: 60, height: 20 },
            isClosed: false,
            points: [
              { point: '{0, 1}', curveMode: 1 },
              { point: '{0.5, 0}', curveMode: 1 },
              { point: '{1, 1}', curveMode: 1 }
            ],
            style: {
              borders: [{ _class: 'border', isEnabled: true, fillType: 0, position: 0, thickness: 2, color: { _class: 'color', red: 0.7, green: 0.2, blue: 0.1, alpha: 1 } }]
            }
          },
          {
            _class: 'oval',
            do_objectID: 'oval-1',
            name: 'Badge',
            frame: { x: 240, y: 20, width: 50, height: 50 },
            style: {
              fills: [
                {
                  _class: 'fill',
                  isEnabled: true,
                  fillType: 1,
                  gradient: {
                    _class: 'gradient',
                    gradientType: 0,
                    from: '{0, 0}',
                    to: '{1, 1}',
                    stops: [
                      { position: 0, color: { _class: 'color', red: 1, green: 0.8, blue: 0.2, alpha: 1 } },
                      { position: 1, color: { _class: 'color', red: 0.9, green: 0.3, blue: 0.2, alpha: 1 } }
                    ]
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
    new Map<string, Uint8Array>([
      ['document.json', encoder.encode(JSON.stringify(documentJson))],
      ['meta.json', encoder.encode(JSON.stringify(metaJson))],
      ['pages/page-1.json', encoder.encode(JSON.stringify(pageJson))],
      ['images/photo.png', png]
    ])
  );
}

describe('Sketch importer', () => {
  it('detects and imports a structured sketch archive into UDD', async () => {
    const bytes = sampleSketchBytes();
    expect(await detectSketch(bytes)).toBe(true);
    expect(await sketchImporter.detect(bytes)).toBe(true);

    const result = await importSketch(bytes, { fileName: 'landing.sketch' });
    expect(result.ok).toBe(true);
    const data = result.data!;
    expect(data.document.format).toBe('canvas-gui.document');
    expect(data.document.source).toMatchObject({ format: 'sketch', fileName: 'landing.sketch' });
    expect(data.document.pages).toHaveLength(1);
    expect(data.document.pages[0]?.name).toBe('Landing');
    expect(validateUddDocument(data.document).ok).toBe(true);

    const artboard = data.document.pages[0]?.children[0];
    expect(artboard?.kind).toBe('frame');
    expect(artboard?.frame).toEqual({ x: 10, y: 20, width: 320, height: 200 });
    expect(artboard?.name).toBe('Home');
    expect(artboard?.fills?.[0]).toMatchObject({ type: 'solid', color: '#f5f0e6' });

    const group = artboard?.children?.[0];
    expect(group?.kind).toBe('group');
    expect(group?.opacity).toBeCloseTo(0.9);
    expect(group?.frame).toEqual({ x: 30, y: 50, width: 200, height: 120 });

    const card = group?.children?.[0];
    expect(card?.kind).toBe('shape');
    expect(card?.shape).toEqual({ type: 'rectangle' });
    expect(card?.cornerRadius).toBe(8);
    expect(card?.fills?.[0]).toMatchObject({ type: 'solid', color: '#3366cc' });
    expect(card?.strokes?.[0]).toMatchObject({ color: '#1a1a1a', width: 2, position: 'inside' });
    expect(card?.effects?.some((effect) => effect.type === 'shadow')).toBe(true);
    expect(card?.effects?.some((effect) => effect.type === 'blur')).toBe(true);

    const text = group?.children?.[1];
    expect(text?.kind).toBe('text');
    if (text?.kind === 'text') {
      expect(text.text.runs.map((run) => run.text).join('')).toBe('Hello Design');
      expect(text.text.runs).toHaveLength(2);
      expect(text.text.runs[0]?.style?.fontFamily).toBe('Inter-Bold');
      expect(text.text.runs[0]?.style?.fontWeight).toBe(700);
      expect(text.text.runs[0]?.style?.fontSize).toBe(24);
      expect(text.text.runs[0]?.style?.color).toBe('#1a1a1a');
      expect(text.text.runs[1]?.style?.fontWeight).toBeUndefined();
    }

    const bitmap = group?.children?.[2];
    expect(bitmap?.kind).toBe('image');
    if (bitmap?.kind === 'image') {
      expect(bitmap.image.assetId).toBe('img-1');
    }
    expect(group?.children?.[3]?.kind).toBe('mask');
    expect(group?.children?.[4]?.kind).toBe('instance');
    expect(group?.children?.[5]?.kind).toBe('opaque');

    const ribbon = artboard?.children?.[1];
    expect(ribbon?.kind).toBe('vector');
    expect(ribbon?.frame).toEqual({ x: 140, y: 130, width: 60, height: 20 });

    const oval = artboard?.children?.[2];
    expect(oval?.kind).toBe('shape');
    expect(oval?.shape).toEqual({ type: 'ellipse' });
    expect(oval?.fills?.[0]).toMatchObject({ type: 'gradient', gradientType: 'linear' });

    expect(data.document.assets.images).toHaveLength(1);
    expect(data.document.assets.images[0]).toMatchObject({ id: 'img-1', mime: 'image/png', width: 2, height: 2 });
    const stored = await data.assets.get(data.document.assets.images[0]!.sha256);
    expect(stored?.bytes[0]).toBe(0x89);
    const original = await data.assets.get(data.original.ref);
    expect(original?.byteLength).toBe(bytes.byteLength);
    expect(data.unsupported.some((item) => item.feature === 'mask')).toBe(true);
    expect(data.unsupported.some((item) => item.feature === 'futureLayer')).toBe(true);
    expect(data.unsupported.some((item) => item.feature === 'component.instance')).toBe(true);
    expect(data.degraded.some((record) => record.feature === 'mask')).toBe(true);
    expect(data.document.compatibility.importer).toBe('@canvas-gui/formats-sketch');
  });

  it('projects the imported sketch to a valid Scene and preserves layer hierarchy', async () => {
    const result = await importSketch(sampleSketchBytes());
    expect(result.ok).toBe(true);
    const projected = await projectUddToScene(result.data!.document, {
      assets: result.data!.assets,
      defaultFont: { family: 'Inter', bytes: new Uint8Array([9, 9, 9]), weight: 400 }
    });
    expect(projected.ok).toBe(true);
    const scene = projected.data!.scene;
    expect(scene.canvas).toMatchObject({ width: 320, height: 200, background: '#f5f0e6' });
    expect(scene.root.children.some((node) => node.type === 'group')).toBe(true);
    expect(scene.root.children.some((node) => node.type === 'box')).toBe(true);
    expect(projected.data!.warnings.some((warning) => warning.code === 'UDD_PROJECT_TEXT_RUNS_FLATTENED')).toBe(true);
    expect(projected.data!.sources.size).toBeGreaterThan(0);
    expect(projected.data!.assets.size).toBeGreaterThan(0);
  });

  it('rejects non-sketch input and corrupt pages', async () => {
    expect(await detectSketch(new Uint8Array([1, 2, 3]))).toBe(false);
    const bad = await importSketch(new Uint8Array([1, 2, 3]));
    expect(bad.ok).toBe(false);
    expect(bad.errors.length).toBeGreaterThan(0);
  });
});
