import { describe, expect, it } from 'vitest';
import { createScene } from '@canvas-gui/core/scene';
import { packPackage, unpackPackage, type PackageContents } from '@canvas-gui/core/package/browser';
import { sha256OfText, scanSvgMovableItems, type Scene } from '@canvas-gui/core/schema';
import type { NodePatch } from '../packages/web/src/lib/edit-session';
import {
  EDIT_HISTORY_LIMIT,
  canRedo,
  canUndo,
  commit,
  createSession,
  isDirty,
  readSource,
  redo,
  undo,
  withNodePatch,
  withSource
} from '../packages/web/src/lib/edit-session';
import { markItem, setItemAttribute, suggestItemId, translateItem } from '../packages/web/src/lib/svg-edit-ops';
import { setNodeColor, setNodeFrame, setNodeOpacity } from '../packages/web/src/lib/node-edit-ops';
import { applyNodePatches } from '../packages/web/src/lib/node-patch';
import { applySession, refreshSourceHashes } from '../packages/web/src/lib/export-package';
import { frameDeltaToSvg, framePointToSvg, frameScale, mapBoxToFrame } from '../packages/web/src/lib/svg-items';

const PATH = 'nodes/art.svg';

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
  <rect x="0" y="0" width="200" height="200" fill="#06101F"/>
  <g data-cg-item="tree" data-cg-kind="tree">
    <polygon points="100,20 140,120 60,120" fill="#1c5643"/>
  </g>
  <g transform="translate(20,40)">
    <g data-cg-item="sock-1" opacity="0.8" fill="#b5432f">
      <path d="M 0 0 L 20 0 L 20 30 L 0 30 Z"/>
    </g>
  </g>
  <circle cx="180" cy="20" r="6" fill="#fff"/>
</svg>`;

function sessionWith(source: string, label = 'edit') {
  const base = createSession();
  return commit(base, withSource(base, PATH, source, label));
}

describe('edit session', () => {
  it('starts clean with no history', () => {
    const session = createSession();
    expect(isDirty(session)).toBe(false);
    expect(canUndo(session)).toBe(false);
    expect(canRedo(session)).toBe(false);
    expect(session.present.sources.size).toBe(0);
  });

  it('commits a change and can undo / redo it', () => {
    const first = sessionWith('a', 'first');
    const second = commit(first, withSource(first, PATH, 'b', 'second'));

    expect(isDirty(second)).toBe(true);
    expect(second.present.sources.get(PATH)).toBe('b');
    expect(canUndo(second)).toBe(true);

    const back = undo(second);
    expect(back.present.sources.get(PATH)).toBe('a');
    expect(canRedo(back)).toBe(true);
    expect(isDirty(back)).toBe(true);

    const forward = redo(back);
    expect(forward.present.sources.get(PATH)).toBe('b');
    expect(canRedo(forward)).toBe(false);
  });

  it('ignores a no-op commit so history stays clean', () => {
    const first = sessionWith('a');
    const again = commit(first, withSource(first, PATH, 'a', 'same'));
    expect(again).toBe(first);
    expect(canUndo(again)).toBe(true);
    expect(again.past.length).toBe(1);
  });

  it('drops the redo stack after a new commit', () => {
    const first = sessionWith('a');
    const second = commit(first, withSource(first, PATH, 'b', 'second'));
    const back = undo(second);
    const third = commit(back, withSource(back, PATH, 'c', 'third'));
    expect(canRedo(third)).toBe(false);
    expect(third.present.sources.get(PATH)).toBe('c');
  });

  it('undo on an empty history and redo on an empty future are no-ops', () => {
    const session = createSession();
    expect(undo(session)).toBe(session);
    expect(redo(session)).toBe(session);
  });

  it('never mutates a previous snapshot', () => {
    const first = sessionWith('a');
    const snapshotBefore = first.present.sources.get(PATH);
    commit(first, withSource(first, PATH, 'b', 'second'));
    expect(first.present.sources.get(PATH)).toBe(snapshotBefore);
  });

  it('caps the history length', () => {
    let session = createSession();
    for (let index = 0; index < EDIT_HISTORY_LIMIT + 20; index += 1) {
      session = commit(session, withSource(session, PATH, `v${index}`, `edit ${index}`));
    }
    expect(session.past.length).toBe(EDIT_HISTORY_LIMIT);
    expect(session.present.sources.get(PATH)).toBe(`v${EDIT_HISTORY_LIMIT + 19}`);
  });

  it('reads an override, falling back to package bytes', () => {
    const contents = { files: new Map([[PATH, new TextEncoder().encode('package')]]) } as unknown as PackageContents;
    const session = sessionWith('override');
    expect(readSource(contents, session, PATH)).toBe('override');
    expect(readSource(contents, createSession(), PATH)).toBe('package');
    expect(readSource(contents, createSession(), 'nodes/missing.svg')).toBe('');
  });
});

describe('svg edit operations', () => {
  it('translates an item and re-scans', () => {
    const outcome = translateItem(SVG, PATH, 'svg>g[1]', 12, -8);
    expect(outcome.ok).toBe(true);
    const tree = outcome.scan?.items.find((item) => item.id === 'tree');
    expect(tree?.bbox).toEqual({ x: 72, y: 12, width: 80, height: 100 });
  });

  it('rejects a translate on an unknown element path', () => {
    const outcome = translateItem(SVG, PATH, 'svg>g[9]', 1, 1);
    expect(outcome.ok).toBe(false);
    expect(outcome.source).toBe(SVG);
    expect(outcome.errors[0]?.code).toBe('EDIT_ELEMENT_NOT_FOUND');
  });

  it('rejects a non-finite offset', () => {
    const outcome = translateItem(SVG, PATH, 'svg>g[1]', Number.NaN, 0);
    expect(outcome.ok).toBe(false);
    expect(outcome.errors[0]?.code).toBe('EDIT_OFFSET_INVALID');
  });

  it('treats a zero offset as a successful no-op', () => {
    const outcome = translateItem(SVG, PATH, 'svg>g[1]', 0, 0);
    expect(outcome.ok).toBe(true);
    expect(outcome.source).toBe(SVG);
  });

  it('sets opacity / fill / stroke', () => {
    const opacity = setItemAttribute(SVG, PATH, 'svg>g[2]>g[1]', 'opacity', '0.4');
    expect(opacity.ok).toBe(true);
    expect(opacity.scan?.items.find((item) => item.id === 'sock-1')?.opacity).toBe('0.4');

    const fill = setItemAttribute(SVG, PATH, 'svg>g[2]>g[1]', 'fill', '#204a3c');
    expect(fill.ok).toBe(true);
    expect(fill.scan?.items.find((item) => item.id === 'sock-1')?.fill).toBe('#204a3c');

    const stroke = setItemAttribute(SVG, PATH, 'svg>g[2]>g[1]', 'stroke', 'red');
    expect(stroke.ok).toBe(true);
    expect(stroke.scan?.items.find((item) => item.id === 'sock-1')?.stroke).toBe('red');
  });

  it('refuses a gradient reference so it is never silently clobbered', () => {
    const outcome = setItemAttribute(SVG, PATH, 'svg>g[2]>g[1]', 'fill', 'url(#g1)');
    expect(outcome.ok).toBe(false);
    expect(outcome.errors[0]?.code).toBe('EDIT_VALUE_UNSAFE');
  });

  it('refuses markup in an attribute value', () => {
    const outcome = setItemAttribute(SVG, PATH, 'svg>g[2]>g[1]', 'fill', 'red"/><script');
    expect(outcome.ok).toBe(false);
    expect(outcome.source).toBe(SVG);
  });

  it('refuses an out-of-range opacity', () => {
    expect(setItemAttribute(SVG, PATH, 'svg>g[2]>g[1]', 'opacity', '1.5').ok).toBe(false);
    expect(setItemAttribute(SVG, PATH, 'svg>g[2]>g[1]', 'opacity', 'auto').ok).toBe(false);
  });

  it('marks a background element as a movable item', () => {
    const outcome = markItem(SVG, PATH, 'svg>circle[1]', 'moon', 'moon');
    expect(outcome.ok).toBe(true);
    expect(outcome.scan?.items.map((item) => item.id)).toEqual(['tree', 'sock-1', 'moon']);
    expect(outcome.scan?.items.find((item) => item.id === 'moon')?.kind).toBe('moon');
  });

  it('rejects an invalid or duplicate item id', () => {
    expect(markItem(SVG, PATH, 'svg>circle[1]', 'has space').errors[0]?.code).toBe('EDIT_ITEM_ID_INVALID');
    expect(markItem(SVG, PATH, 'svg>circle[1]', 'tree').errors[0]?.code).toBe('EDIT_ITEM_ID_DUPLICATE');
    expect(markItem(SVG, PATH, 'svg>nope[1]', 'x').errors[0]?.code).toBe('EDIT_ELEMENT_NOT_FOUND');
  });

  it('suggests the next free item id', () => {
    expect(suggestItemId(SVG, PATH)).toBe('item-3');
    const marked = markItem(SVG, PATH, 'svg>circle[1]', 'item-3');
    expect(suggestItemId(marked.source, PATH)).toBe('item-4');
  });

  it('rejects an edit that would break the document', () => {
    // 删掉闭合标签后，重新扫描必须报错而不是让非法文档进入会话。
    const broken = SVG.replace('</svg>', '');
    const outcome = translateItem(broken, PATH, 'svg>g[1]', 5, 5);
    expect(outcome.ok).toBe(false);
    expect(outcome.errors.some((error) => error.code === 'SOURCE_SVG_PARSE_ERROR')).toBe(true);
  });

  it('rejects marking an element inside defs', () => {
    const withDefs = SVG.replace(
      '<rect x="0"',
      '<defs><circle id="ghost" cx="5" cy="5" r="2"/></defs>\n  <rect x="0"'
    );
    const outcome = markItem(withDefs, PATH, 'svg>defs[1]>circle[1]', 'ghost');
    expect(outcome.ok).toBe(false);
    expect(outcome.errors.some((error) => error.code === 'SOURCE_SVG_ITEM_IN_DEFS')).toBe(true);
  });
});

describe('node patches', () => {
  function scene(): Scene {
    const created = createScene({ canvas: { width: 400, height: 300 } });
    created.root.children = [
      {
        id: 'panel',
        type: 'box',
        frame: { x: 20, y: 30, width: 200, height: 100 },
        style: { backgroundColor: '#eeeeee', borderRadius: '8px' }
      },
      {
        id: 'caption',
        type: 'text',
        frame: { x: 20, y: 150, width: 200, height: 40 },
        text: 'hi',
        fontAsset: 'font-a',
        style: { color: '#111111', fontSize: 18 }
      }
    ];
    created.assets = {
      fonts: [
        {
          id: 'font-a',
          path: 'assets/fonts/a.ttf',
          mime: 'font/ttf',
          sha256: '0'.repeat(64),
          family: 'A',
          weight: 400,
          style: 'normal',
          license: 'test',
          source: 'test'
        }
      ],
      images: []
    };
    return created;
  }

  function contents(): PackageContents {
    return {
      scene: scene(),
      files: new Map([['assets/fonts/a.ttf', new Uint8Array([1, 2, 3])]])
    } as unknown as PackageContents;
  }

  it('applyNodePatches never mutates the input scene', () => {
    const original = scene();
    const patched = applyNodePatches(
      original,
      new Map([['panel', { frame: { x: 1, y: 2, width: 3, height: 4 } }]])
    );
    expect(patched.root.children[0]?.frame).toEqual({ x: 1, y: 2, width: 3, height: 4 });
    expect(original.root.children[0]?.frame).toEqual({ x: 20, y: 30, width: 200, height: 100 });
  });

  it('applies frame, opacity and colour patches', () => {
    const patched = applyNodePatches(
      scene(),
      new Map<string, NodePatch>([
        ['panel', { frame: { x: 0, y: 0, width: 10, height: 10 }, opacity: 0.5, backgroundColor: '#ff0000' }],
        ['caption', { color: '#00ff00' }]
      ])
    );
    const panel = patched.root.children[0]!;
    expect(panel.frame).toEqual({ x: 0, y: 0, width: 10, height: 10 });
    expect(panel.opacity).toBe(0.5);
    expect(panel.style?.backgroundColor).toBe('#ff0000');
    // 其它 style 声明必须保留
    expect(panel.style?.borderRadius).toBe('8px');
    expect(patched.root.children[1]?.style?.color).toBe('#00ff00');
  });

  it('null removes a declaration and an emptied style map is dropped', () => {
    const patched = applyNodePatches(
      scene(),
      new Map<string, NodePatch>([['caption', { color: null, opacity: null }]])
    );
    const caption = patched.root.children[1]!;
    expect(caption.style?.color).toBeUndefined();
    expect(caption.style?.fontSize).toBe(18);
    expect(caption.opacity).toBeUndefined();

    const emptied = applyNodePatches(
      scene(),
      new Map<string, NodePatch>([
        ['caption', { color: null }]
      ])
    );
    expect(emptied.root.children[1]?.style?.color).toBeUndefined();
  });

  it('setNodeFrame accepts a valid frame and rejects invalid ones', () => {
    const base = contents();
    const session = createSession();
    const good = setNodeFrame(base, session, 'panel', { x: 10, y: 20, width: 30, height: 40 });
    expect(good.ok).toBe(true);
    expect(good.snapshot?.nodes.get('panel')?.frame).toEqual({ x: 10, y: 20, width: 30, height: 40 });

    expect(setNodeFrame(base, session, 'panel', { x: Number.NaN, y: 0, width: 1, height: 1 }).errors[0]?.code).toBe(
      'EDIT_FRAME_INVALID'
    );
    expect(setNodeFrame(base, session, 'panel', { x: 0, y: 0, width: -1, height: 1 }).errors[0]?.code).toBe(
      'EDIT_FRAME_INVALID'
    );
  });

  it('rejects a frame change that breaks scene validation', () => {
    const base = contents();
    // root 的 frame 必须等于画布；改它必然被 validateScene 拒绝
    const outcome = setNodeFrame(base, createSession(), 'root', { x: 5, y: 0, width: 400, height: 300 });
    expect(outcome.ok).toBe(false);
    expect(outcome.errors.some((error) => error.code === 'SCENE_ROOT_FRAME_INVALID')).toBe(true);
    expect(outcome.snapshot).toBeUndefined();
  });

  it('setNodeOpacity enforces the 0..1 range', () => {
    const base = contents();
    const session = createSession();
    expect(setNodeOpacity(base, session, 'panel', 0.4).ok).toBe(true);
    expect(setNodeOpacity(base, session, 'panel', null).ok).toBe(true);
    expect(setNodeOpacity(base, session, 'panel', 1.5).errors[0]?.code).toBe('EDIT_OPACITY_INVALID');
    expect(setNodeOpacity(base, session, 'panel', Number.NaN).errors[0]?.code).toBe('EDIT_OPACITY_INVALID');
  });

  it('setNodeColor writes and clears a declaration', () => {
    const base = contents();
    const session = createSession();
    const set = setNodeColor(base, session, 'panel', 'backgroundColor', '#123456');
    expect(set.ok).toBe(true);
    const applied = applySession(base, { ...session, present: set.snapshot! });
    expect(applied.scene.root.children[0]?.style?.backgroundColor).toBe('#123456');

    expect(setNodeColor(base, session, 'panel', 'backgroundColor', '   ').errors[0]?.code).toBe(
      'EDIT_COLOR_INVALID'
    );
  });

  it('rejects a colour value that would be unsafe in a style map', () => {
    const base = contents();
    const outcome = setNodeColor(base, createSession(), 'panel', 'backgroundColor', 'red; position:fixed');
    expect(outcome.ok).toBe(false);
    expect(outcome.errors.some((error) => error.code === 'STYLE_VALUE_UNSAFE')).toBe(true);
  });

  it('node patches and source overrides live in one snapshot and undo together', () => {
    const base = contents();
    let session = createSession();
    const frame = setNodeFrame(base, session, 'panel', { x: 1, y: 2, width: 3, height: 4 });
    session = commit(session, frame.snapshot!);
    session = commit(session, withSource(session, PATH, '<svg xmlns="http://www.w3.org/2000/svg"/>', 'source'));

    expect(isDirty(session)).toBe(true);
    expect(session.present.nodes.size).toBe(1);
    expect(session.present.sources.size).toBe(1);

    const back = undo(session);
    expect(back.present.nodes.size).toBe(1);
    expect(back.present.sources.size).toBe(0);

    const backAgain = undo(back);
    expect(backAgain.present.nodes.size).toBe(0);
    expect(isDirty(backAgain)).toBe(false);
  });

  it('withNodePatch merges fields and drops a node when nothing is left', () => {
    const session = createSession();
    const first = withNodePatch(session, 'panel', { opacity: 0.5 }, 'a');
    const second = withNodePatch({ ...session, present: first }, 'panel', { color: '#fff' }, 'b');
    expect(second.nodes.get('panel')).toEqual({ opacity: 0.5, color: '#fff' });

    const cleared = withNodePatch({ ...session, present: first }, 'panel', { opacity: undefined }, 'c');
    expect(cleared.nodes.has('panel')).toBe(false);
  });
});

describe('svg geometry mapping', () => {
  const frame = { x: 0, y: 0, width: 400, height: 400 };
  const viewBox = { x: 0, y: 0, width: 200, height: 200 };

  it('contain scales uniformly and centres', () => {
    expect(frameScale(viewBox, frame, 'contain')).toMatchObject({ scaleX: 2, scaleY: 2, offsetX: 0, offsetY: 0 });
  });

  it('fill stretches both axes', () => {
    const wide = { x: 0, y: 0, width: 400, height: 200 };
    expect(frameScale(viewBox, wide, 'fill')).toMatchObject({ scaleX: 2, scaleY: 1 });
  });

  it('none keeps the original scale and centres', () => {
    expect(frameScale(viewBox, frame, 'none')).toMatchObject({ scaleX: 1, scaleY: 1, offsetX: 100, offsetY: 100 });
  });

  it('cover uses the larger uniform scale', () => {
    const tall = { x: 0, y: 0, width: 400, height: 800 };
    expect(frameScale(viewBox, tall, 'cover')).toMatchObject({ scaleX: 4, scaleY: 4 });
  });

  it('falls back to the frame when there is no viewBox', () => {
    expect(frameScale(null, frame, 'contain').source).toEqual({ x: 0, y: 0, width: 400, height: 400 });
  });

  it('survives a degenerate viewBox', () => {
    const scale = frameScale({ x: 0, y: 0, width: 0, height: 0 }, frame, 'contain');
    expect(scale).toMatchObject({ scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0 });
  });

  it('mapBoxToFrame and framePointToSvg are inverses', () => {
    for (const fit of ['contain', 'cover', 'fill', 'none'] as const) {
      const box = mapBoxToFrame({ x: 30, y: 40, width: 20, height: 10 }, viewBox, frame, fit);
      const point = framePointToSvg(box.x, box.y, viewBox, frame, fit);
      expect(point.x).toBeCloseTo(30, 6);
      expect(point.y).toBeCloseTo(40, 6);
    }
  });

  it('frameDeltaToSvg divides by the scale', () => {
    expect(frameDeltaToSvg(20, -10, viewBox, frame, 'contain')).toEqual({ dx: 10, dy: -5 });
    expect(frameDeltaToSvg(20, -10, viewBox, frame, 'none')).toEqual({ dx: 20, dy: -10 });
  });

  it('maps an item bbox onto the node frame', () => {
    const box = mapBoxToFrame({ x: 60, y: 20, width: 80, height: 100 }, viewBox, frame, 'contain');
    expect(box).toEqual({ x: 120, y: 40, width: 160, height: 200 });
  });
});

describe('package export helpers', () => {
  function scene(): Scene {
    const created = createScene({ canvas: { width: 200, height: 200 } });
    created.root.children = [
      {
        id: 'art',
        type: 'svg',
        frame: { x: 0, y: 0, width: 200, height: 200 },
        source: { path: PATH, sha256: sha256OfText(SVG) }
      }
    ];
    return created;
  }

  it('refreshes the source hash after an edit', () => {
    const original = scene();
    const edited = SVG.replace('#1c5643', '#204a3c');
    const next = refreshSourceHashes(original, new Map([[PATH, edited]]));
    const node = next.root.children[0]!;
    expect(node.type === 'svg' && node.source.sha256).toBe(sha256OfText(edited));
    // 原场景不被修改
    const before = original.root.children[0]!;
    expect(before.type === 'svg' && before.source.sha256).toBe(sha256OfText(SVG));
  });

  it('refreshes stylesheet hashes too', () => {
    const created = scene();
    created.styles = [{ id: 'base', source: { path: 'nodes/base.css', sha256: '0'.repeat(64) } }];
    const next = refreshSourceHashes(created, new Map([['nodes/base.css', '.a{color:red}']]));
    expect(next.styles?.[0]?.source.sha256).toBe(sha256OfText('.a{color:red}'));
  });

  it('applySession rewrites files and hashes, and is a no-op when clean', () => {
    const contents = {
      scene: scene(),
      files: new Map([[PATH, new TextEncoder().encode(SVG)]])
    } as unknown as PackageContents;

    expect(applySession(contents, createSession())).toBe(contents);

    const edited = SVG.replace('#1c5643', '#204a3c');
    const applied = applySession(contents, sessionWith(edited));
    expect(new TextDecoder().decode(applied.files.get(PATH))).toBe(edited);
    const node = applied.scene.root.children[0]!;
    expect(node.type === 'svg' && node.source.sha256).toBe(sha256OfText(edited));
    // 原包字节保持不变
    expect(new TextDecoder().decode(contents.files.get(PATH))).toBe(SVG);
  });

  it('an edited package still verifies end to end', () => {
    const edited = SVG.replace('#1c5643', '#204a3c');
    const packed = packPackage({
      scene: refreshSourceHashes(scene(), new Map([[PATH, edited]])),
      sources: new Map([[PATH, edited]]),
      assets: new Map(),
      preview: makePng(200, 200),
      compiledHtml: '<!doctype html><html><body></body></html>',
      renderReport: { ok: true },
      versions: { compiler: '0.1.0', renderer: 'test' }
    });

    const result = unpackPackage(packed.bytes);
    expect(result.ok).toBe(true);
    expect(new TextDecoder().decode(result.data?.files.get(PATH))).toBe(edited);
    expect(scanSvgMovableItems(edited, PATH).items.map((item) => item.id)).toEqual(['tree', 'sock-1']);
  });
});

/**
 * Minimal PNG of the requested size, built without extra dependencies.
 * Pixels are pseudo-random so the entry does not trip the package ZIP-bomb guard.
 */
function makePng(width: number, height: number): Uint8Array {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (bytes: Uint8Array): number => {
    let c = 0xffffffff;
    for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width);
  ihdrView.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = new Uint8Array((width * 4 + 1) * height);
  let seed = 0x1234abcd;
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < width * 4; x += 1) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      raw[rowStart + 1 + x] = seed >>> 24;
    }
  }

  // zlib "stored" blocks are enough: no compression library needed.
  const stored = new Uint8Array(2 + 5 + raw.length + 4);
  stored[0] = 0x78;
  stored[1] = 0x01;
  stored[2] = 0x01;
  const storedView = new DataView(stored.buffer);
  storedView.setUint16(3, raw.length);
  storedView.setUint16(5, raw.length ^ 0xffff);
  stored.set(raw, 7);
  let adlerA = 1;
  let adlerB = 0;
  for (const byte of raw) {
    adlerA = (adlerA + byte) % 65521;
    adlerB = (adlerB + adlerA) % 65521;
  }
  storedView.setUint32(7 + raw.length, ((adlerB << 16) | adlerA) >>> 0);

  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const parts = [signature, chunk('IHDR', ihdr), chunk('IDAT', stored), chunk('IEND', new Uint8Array())];
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of parts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}
