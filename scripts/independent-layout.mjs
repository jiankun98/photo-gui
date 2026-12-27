import { createUddDocument, MemoryAssetStore } from '../packages/document/dist/index.js';
import { exportPsd } from '../packages/formats/psd/dist/index.js';

export const files = { ArialMT: 'arial.ttf', 'Arial-BoldMT': 'arialbd.ttf', 'NotoSansSC-Regular': 'NotoSansSC-VF.ttf',
  Tahoma: 'tahoma.ttf', 'Bahnschrift-Regular': 'bahnschrift.ttf' };

export async function generate(name, spec, readFont) {
  const assets = new MemoryAssetStore();
  const doc = createUddDocument({ format: 'cgpkg', fileName: name + '.json', mime: 'application/json',
    sha256: '0'.repeat(64), originalRef: '0'.repeat(64), byteLength: 1, importer: 'layout', importerVersion: '1', level: 'B' });
  const base = { opacity: 1, visible: true, locked: false };
  const frame = { x: 0, y: 0, width: spec.width, height: spec.height };
  const children = [];
  const layers = [...spec.layers];
  if (spec.background === 'white') layers.unshift({ ...frame, kind: 'rect', color: 'ffffff', name: 'Paper' });
  for (const l of layers) {
    const box = { x: l.x, y: l.y, width: l.width ?? l.layout?.width ?? 1, height: l.height ?? l.layout?.height ?? 1 };
    const node = { ...base, frame: box, id: 'node-' + children.length, name: l.name };
    if (l.kind === 'rect') {
      children.push({ ...node, kind: 'shape', shape: { type: 'rectangle' }, fills: [{ type: 'solid', color: '#' + l.color }] });
      continue;
    }
    const runs = [];
    let start = 0;
    for (const span of l.styles ?? [{ end: l.text.length }]) {
      const family = span.font ?? l.font;
      if (!doc.assets.fonts.some(f => f.family === family)) {
        const bytes = await readFont(files[family]);
        const asset = await assets.put(bytes, 'font/ttf');
        doc.assets.fonts.push({ id: family, family, name: files[family], mime: 'font/ttf',
          byteLength: bytes.length, sha256: asset.sha256 });
      }
      const size = span.size ?? l.size;
      runs.push({ text: l.text.slice(start, span.end), style: { fontFamily: family, fontSize: size, fontWeight: 400,
        color: '#' + (span.color ?? l.color), letterSpacing: (span.tracking ?? 0) * size / 1000,
        lineHeight: l.leading ?? size * 1.75 } });
      start = span.end;
    }
    children.push({ ...node, kind: 'text', text: { runs, layout: l.layout ?? { type: 'point' } } });
  }
  doc.pages = [{ id: 'page', name, frame, children: [{ ...base, id: 'board', name, kind: 'frame', frame, children }] }];
  const result = await exportPsd(doc, { assets });
  if (!result.ok) throw Error(JSON.stringify(result.errors));
  return result.data.bytes;
}
