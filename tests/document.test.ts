import { describe, expect, it } from 'vitest';
import { zipSync } from 'fflate';
import { sha256OfBytes, type Scene } from '@canvas-gui/core/schema';
import { encodePngRgba, writeFormatZip, readFormatZip, scanFormatZip } from '@canvas-gui/formats-shared';
import {
  MemoryAssetStore,
  UDD_SCHEMA_VERSION,
  createUddDocument,
  migrateUddDocument,
  projectUddToScene,
  validateUddDocument,
  type UddDocument,
  type UddNode
} from '@canvas-gui/document';

function baseDoc(): UddDocument {
  return createUddDocument({
    format: 'sketch',
    fileName: 'sample.sketch',
    mime: 'application/vnd.sketch',
    sha256: 'a'.repeat(64),
    byteLength: 123,
    importer: '@test',
    importerVersion: '0.1.0',
    level: 'B'
  });
}

function sampleNode(id: string, frame = { x: 0, y: 0, width: 100, height: 80 }): UddNode {
  return {
    id,
    kind: 'shape',
    name: id,
    frame,
    opacity: 1,
    visible: true,
    locked: false,
    shape: { type: 'rectangle' },
    fills: [{ type: 'solid', color: '#336699' }]
  };
}

describe('UDD document model', () => {
  it('creates, validates and migrates a draft v0 document', () => {
    const doc = baseDoc();
    doc.pages = [{ id: 'page-1', name: 'Page 1', children: [sampleNode('n1')] }];
    expect(validateUddDocument(doc).ok).toBe(true);

    const draft = {
      ...doc,
      schemaVersion: 0,
      meta: undefined,
      compatibility: undefined,
      assets: { images: [], fonts: [] },
      pages: [
        {
          id: 'page-1',
          name: 'Page 1',
          children: [
            {
              id: 'n1',
              kind: 'shape',
              name: 'n1',
              frame: { x: 0, y: 0, width: 10, height: 10 },
              shape: { type: 'rectangle' }
            }
          ]
        }
      ]
    };
    const migrated = migrateUddDocument(draft);
    expect(migrated.ok).toBe(true);
    expect(migrated.data?.schemaVersion).toBe(UDD_SCHEMA_VERSION);
    expect(migrated.data?.pages[0]?.children[0]?.opacity).toBe(1);
    expect(migrated.data?.pages[0]?.children[0]?.visible).toBe(true);
    expect(migrated.data?.pages[0]?.children[0]?.locked).toBe(false);
    expect(migrated.data?.assets.blobs).toEqual([]);
  });

  it('rejects unsupported schema versions and malformed references', () => {
    const doc = baseDoc();
    doc.pages = [{ id: 'page-1', name: 'Page 1', children: [sampleNode('n1')] }];
    expect(migrateUddDocument({ ...doc, schemaVersion: 99 }).errors[0]?.code).toBe(
      'UDD_SCHEMA_VERSION_UNSUPPORTED'
    );
    const bad = structuredClone(doc);
    bad.pages[0]!.children.push(sampleNode('n1'));
    const result = validateUddDocument(bad);
    expect(result.ok).toBe(false);
    expect(result.errors.some((error) => error.code === 'UDD_ID_DUPLICATE')).toBe(true);

    const missingAsset = structuredClone(doc);
    missingAsset.pages[0]!.children.push({
      id: 'img',
      kind: 'image',
      name: 'img',
      frame: { x: 0, y: 0, width: 10, height: 10 },
      opacity: 1,
      visible: true,
      locked: false,
      image: { assetId: 'missing' }
    });
    expect(validateUddDocument(missingAsset).errors.some((error) => error.code === 'UDD_ASSET_NOT_FOUND')).toBe(true);
  });

  it('stores content-addressed assets and enforces limits', async () => {
    const store = new MemoryAssetStore({ maxEntryBytes: 32, maxTotalBytes: 40 });
    const a = await store.put(new Uint8Array([1, 2, 3]), 'image/png');
    const b = await store.put(new Uint8Array([1, 2, 3]), 'image/png');
    expect(a.sha256).toBe(sha256OfBytes(new Uint8Array([1, 2, 3])));
    expect(b.sha256).toBe(a.sha256);
    expect((await store.list()).length).toBe(1);
    await expect(store.put(new Uint8Array(33), 'image/png')).rejects.toThrow();
    await store.put(new Uint8Array(20).fill(7), 'image/png');
    await expect(store.put(new Uint8Array(20).fill(8), 'image/png')).rejects.toThrow();
    expect(await store.delete(a.sha256)).toBe(true);
    expect(await store.get(a.sha256)).toBeUndefined();
  });
});

describe('UDD -> Scene projection', () => {
  it('projects frames, nested groups, shapes, text, vectors and images', async () => {
    const store = new MemoryAssetStore();
    const png = encodePngRgba(2, 2, new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]))!;
    const stored = await store.put(png, 'image/png');
    const doc = baseDoc();
    doc.assets.images.push({
      id: 'photo',
      name: 'photo.png',
      mime: 'image/png',
      sha256: stored.sha256,
      byteLength: stored.byteLength,
      width: 2,
      height: 2
    });
    doc.pages = [
      {
        id: 'page-1',
        name: 'Page 1',
        children: [
          {
            id: 'board',
            kind: 'frame',
            name: 'Board',
            frame: { x: 100, y: 50, width: 320, height: 200 },
            opacity: 1,
            visible: true,
            locked: false,
            fills: [{ type: 'solid', color: '#f5f1e8' }],
            clipsContent: true,
            children: [
              {
                id: 'group-1',
                kind: 'group',
                name: 'Group',
                frame: { x: 120, y: 70, width: 120, height: 100 },
                opacity: 0.9,
                visible: true,
                locked: false,
                children: [
                  {
                    id: 'card',
                    kind: 'shape',
                    name: 'Card',
                    frame: { x: 130, y: 80, width: 80, height: 40 },
                    opacity: 1,
                    visible: true,
                    locked: false,
                    shape: { type: 'rectangle' },
                    fills: [{ type: 'solid', color: '#b5432f' }],
                    strokes: [{ color: '#1d1a16', width: 2, position: 'inside' }],
                    cornerRadius: 6,
                    effects: [{ type: 'shadow', color: 'rgba(0,0,0,0.2)', x: 0, y: 4, blur: 12 }]
                  },
                  {
                    id: 'title',
                    kind: 'text',
                    name: 'Title',
                    frame: { x: 140, y: 90, width: 100, height: 24 },
                    opacity: 1,
                    visible: true,
                    locked: false,
                    text: {
                      runs: [
                        { text: 'Hello ', style: { fontSize: 16, color: '#111111', fontFamily: 'Test' } },
                        { text: 'World', style: { fontSize: 18, color: '#222222', fontFamily: 'Test' } }
                      ]
                    }
                  },
                  {
                    id: 'vector-1',
                    kind: 'vector',
                    name: 'Slash',
                    frame: { x: 160, y: 150, width: 40, height: 20 },
                    opacity: 1,
                    visible: true,
                    locked: false,
                    vector: { paths: [{ d: 'M 0 20 L 40 0' }] },
                    strokes: [{ color: '#336699', width: 3 }]
                  }
                ]
              },
              {
                id: 'photo-node',
                kind: 'image',
                name: 'Photo',
                frame: { x: 260, y: 80, width: 120, height: 80 },
                opacity: 1,
                visible: true,
                locked: false,
                image: { assetId: 'photo', fit: 'cover' }
              },
              {
                id: 'mask-node',
                kind: 'mask',
                name: 'Mask',
                frame: { x: 0, y: 0, width: 10, height: 10 },
                opacity: 1,
                visible: true,
                locked: false,
                mask: { type: 'alpha' }
              }
            ]
          }
        ]
      }
    ];

    const result = await projectUddToScene(doc, {
      assets: store,
      defaultFont: { family: 'Test Sans', bytes: new Uint8Array([1, 2, 3, 4]), weight: 400, license: 'test' }
    });
    expect(result.ok).toBe(true);
    const data = result.data!;
    expect(data.scene.canvas).toMatchObject({ width: 320, height: 200, background: '#f5f1e8' });
    const root = data.scene.root;
    expect(root.frame).toEqual({ x: 0, y: 0, width: 320, height: 200 });
    const group = root.children[0]!;
    expect(group.type).toBe('group');
    expect(group.frame).toEqual({ x: 20, y: 20, width: 120, height: 100 });
    expect(group.clip).toBeUndefined();
    const projectedGroup = group as Scene['root'];
    if (projectedGroup.type === 'group') {
      expect(projectedGroup.children[0]?.frame).toEqual({ x: 10, y: 10, width: 80, height: 40 });
      expect(projectedGroup.children[1]?.type).toBe('text');
      expect(projectedGroup.children[2]?.type).toBe('svg');
    }
    expect(root.children[1]).toMatchObject({ type: 'image', asset: 'img-1', fit: 'cover' });
    expect(root.children.length).toBe(2);
    expect(data.sources.has('nodes/vector-1.svg')).toBe(true);
    expect(data.assets.has('assets/images/img-1.png')).toBe(true);
    expect(data.assets.has('assets/fonts/font-1.ttf')).toBe(true);
    expect(data.warnings.some((warning) => warning.code === 'UDD_PROJECT_MASK_SKIPPED')).toBe(true);
    expect(data.degraded.some((record) => record.feature === 'text.rich-runs')).toBe(true);
    expect(data.degraded.some((record) => record.feature === 'mask')).toBe(true);
  });

  it('fails explicitly when text needs a font and none is provided', async () => {
    const doc = baseDoc();
    doc.pages = [
      {
        id: 'page-1',
        name: 'Page 1',
        children: [
          {
            id: 'board',
            kind: 'frame',
            name: 'Board',
            frame: { x: 0, y: 0, width: 100, height: 100 },
            opacity: 1,
            visible: true,
            locked: false,
            children: [
              {
                id: 'text-1',
                kind: 'text',
                name: 'Text',
                frame: { x: 0, y: 0, width: 80, height: 20 },
                opacity: 1,
                visible: true,
                locked: false,
                text: { runs: [{ text: 'Hi' }] }
              }
            ]
          }
        ]
      }
    ];
    const result = await projectUddToScene(doc);
    expect(result.ok).toBe(false);
    expect(result.errors[0]?.code).toBe('UDD_PROJECTION_FONT_MISSING');
  });

  it('falls back to host font families when allowSystemFonts is set', async () => {
    // 浏览器编辑器没有可靠的字体字节来源；开启 allowSystemFonts 后文字仍应可投影。
    const doc = baseDoc();
    doc.pages = [
      {
        id: 'page-1',
        name: 'Page 1',
        children: [
          {
            id: 'board',
            kind: 'frame',
            name: 'Board',
            frame: { x: 0, y: 0, width: 100, height: 100 },
            opacity: 1,
            visible: true,
            locked: false,
            children: [
              {
                id: 'text-1',
                kind: 'text',
                name: 'Text',
                frame: { x: 0, y: 0, width: 80, height: 20 },
                opacity: 1,
                visible: true,
                locked: false,
                text: { runs: [{ text: 'Hi', style: { fontFamily: 'Arial-BoldMT', fontWeight: 700 } }] }
              }
            ]
          }
        ]
      }
    ];

    const result = await projectUddToScene(doc, { allowSystemFonts: true });
    expect(result.ok).toBe(true);
    const data = result.data!;
    const textNode = data.scene.root.children
      .flatMap((node) => (node.type === 'group' ? node.children : [node]))
      .find((node) => node.type === 'text');
    expect(textNode?.type).toBe('text');
    if (textNode?.type === 'text') {
      expect(textNode.fontAsset).toBeTruthy();
      expect(String(textNode.style?.fontFamily)).toContain('Arial-BoldMT');
      expect(String(textNode.style?.fontFamily)).toContain('sans-serif');
    }
    // 占位字体资产不产出字节，因此不写入 assets。
    const font = data.scene.assets?.fonts?.[0];
    expect(font?.source).toBe('system-fallback');
    expect(data.assets.has(font!.path)).toBe(false);
    // 必须记录降级，不能让用户误以为字体被完整保留。
    expect(data.degraded.some((record) => record.feature === 'font.bytes-missing')).toBe(true);
  });

  it('projects 1000 nodes deterministically', async () => {
    const doc = baseDoc();
    const children: UddNode[] = [];
    for (let i = 0; i < 1000; i += 1) {
      children.push(
        sampleNode(`n-${i}`, { x: (i % 40) * 8, y: Math.floor(i / 40) * 8, width: 6, height: 6 })
      );
    }
    doc.pages = [
      {
        id: 'page-1',
        name: 'Page 1',
        children: [
          {
            id: 'board',
            kind: 'frame',
            name: 'Board',
            frame: { x: 0, y: 0, width: 320, height: 200 },
            opacity: 1,
            visible: true,
            locked: false,
            children
          }
        ]
      }
    ];
    const a = await projectUddToScene(doc);
    const b = await projectUddToScene(doc);
    expect(a.ok).toBe(true);
    expect(a.data?.scene.root.children.length).toBe(1000);
    expect(a.data?.scene).toEqual(b.data?.scene);
  });
});

describe('format ZIP helper', () => {
  it('writes deterministic archives and reads them back', () => {
    const files = new Map<string, Uint8Array>([
      ['b.txt', new TextEncoder().encode('two')],
      ['a/c.txt', new TextEncoder().encode('three')]
    ]);
    const one = writeFormatZip(files);
    const two = writeFormatZip(new Map([...files.entries()].reverse()));
    expect(Buffer.from(one).equals(Buffer.from(two))).toBe(true);
    const read = readFormatZip(one);
    expect(read.errors).toEqual([]);
    expect(new TextDecoder().decode(read.files.get('a/c.txt'))).toBe('three');
  });

  it('rejects unsafe paths and compression bombs before extraction', () => {
    const traversal = zipSync({ '../evil.txt': new Uint8Array([1]) });
    expect(readFormatZip(traversal).errors[0]?.code).toBe('FORMAT_PATH_UNSAFE');

    // Highly compressible data triggers the ratio guard during central-directory scan.
    const bombData = new Uint8Array(1024 * 1024);
    const bomb = writeFormatZip(new Map([['bomb.bin', bombData]]));
    const scan = scanFormatZip(bomb, { maxCompressionRatio: 10 });
    expect(scan.errors.some((error) => error.code === 'FORMAT_ZIP_BOMB_SUSPECTED')).toBe(true);
    expect(readFormatZip(bomb, { maxCompressionRatio: 10 }).files.size).toBe(0);

    const tooMany = scanFormatZip(bomb, { maxArchiveEntries: 0 });
    expect(tooMany.errors[0]?.code).toBe('FORMAT_ZIP_TOO_MANY_ENTRIES');
  });

  it('encodes deterministic RGBA PNG bytes', () => {
    const rgba = new Uint8Array(2 * 2 * 4);
    rgba.set([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]);
    const a = encodePngRgba(2, 2, rgba)!;
    const b = encodePngRgba(2, 2, rgba)!;
    expect(a[0]).toBe(0x89);
    expect(a[1]).toBe(0x50);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
    expect(encodePngRgba(0, 2, rgba)).toBeUndefined();
  });
});
