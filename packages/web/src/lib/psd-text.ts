import { createUddDocument, MemoryAssetStore, type UddTextLayout } from '@canvas-gui/document';
import { readFontNames } from '@canvas-gui/formats-shared';
import { exportPsd } from '@canvas-gui/formats-psd';

export async function makeTextPsd(data: FormData) {
  const font = data.get('font') as File;
  const bytes = new Uint8Array(await font.arrayBuffer());
  const family = readFontNames(bytes)?.postScriptName;
  if (!family) throw Error('请选择可识别的 TTF 或 OTF 字体。');
  const text = String(data.get('text')).replace(/\r\n?/g, '\n');
  if (!text.trim()) throw Error('请填写文字。');
  const size = Number(data.get('size')), width = Number(data.get('width')), height = Number(data.get('height'));
  const type = String(data.get('layout')) as UddTextLayout['type'];
  const pad = Math.ceil(size * 0.75), w = width - 2 * pad, h = height - 2 * pad;
  if (w <= size || h <= size || width * height > 8000000) throw Error('请调小字号或调整画布，最多 800 万像素。');
  const layout: UddTextLayout = type === 'paragraph' ? { type, width: w, height: h } :
    type === 'arc' ? { type, bend: Number(data.get('bend')) } :
    type === 'curve' ? { type, knots: [
      { anchor: [0, h * 0.65], left: [w / 3, 0], right: [0, h * 0.65] },
      { anchor: [w, h * 0.65], left: [w, h * 0.65], right: [2 * w / 3, h] }
    ] } : { type };
  const assets = new MemoryAssetStore();
  const content = new TextEncoder().encode(text);
  const source = await assets.put(content, 'text/plain');
  const doc = createUddDocument({ format: 'unknown', fileName: 'text.txt', mime: 'text/plain',
    sha256: source.sha256, originalRef: source.sha256, byteLength: content.length,
    importer: 'web', importerVersion: '1', level: 'B' });
  const mime = font.name.toLowerCase().endsWith('.otf') ? 'font/otf' : 'font/ttf';
  const asset = await assets.put(bytes, mime);
  doc.assets.fonts.push({ id: 'font', family, postScriptName: family, mime, byteLength: bytes.length, sha256: asset.sha256 });
  const frame = { x: 0, y: 0, width, height };
  const base = { opacity: 1, visible: true, locked: false, frame };
  const x = type === 'vertical' ? width / 2 : pad;
  const y = type === 'arc' ? height / 2 : type === 'point' ? pad + size : pad;
  doc.pages = [{ id: 'page', name: 'Page', frame, children: [
    { ...base, id: 'board', name: 'Board', kind: 'frame', children: [
      { ...base, id: 'bg', name: 'Paper', kind: 'shape', shape: { type: 'rectangle' },
        fills: [{ type: 'solid', color: '#ffffff' }] },
      { ...base, id: 'type', name: 'Text', kind: 'text', frame: { x, y, width: w, height: h },
        text: { layout, runs: [{ text, style: { fontFamily: family, fontSize: size, fontWeight: 400,
          color: String(data.get('color')), lineHeight: Number(data.get('leading')) } }] } }
    ] }
  ] }];
  const result = await exportPsd(doc, { assets });
  if (!result.ok || !result.data) throw Error(result.errors.map(e => e.message).join(' '));
  return result.data.bytes;
}
