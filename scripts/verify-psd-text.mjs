// Run after pnpm build. No installed fonts, Photoshop or Chromium required.
import assert from 'node:assert/strict';
import { readPsd } from 'ag-psd';
import { readFontNames } from '../packages/formats/shared/dist/index.js';
import { importSceneToUdd } from '../packages/formats/convert/dist/scene-to-udd.js';
import { exportPsd } from '../packages/formats/psd/dist/index.js';
import { createNodeRasterizer } from '../packages/agent/dist/cli/node-rasterizer.js';

// Minimal SFNT name table with localized Windows records in either order.
function fontTable(records) {
  const strings = records.map(([, , text]) => Buffer.from(text, 'utf16le').swap16());
  const header = Buffer.alloc(28 + 6 + 12 * records.length);
  header.writeUInt32BE(0x10000);
  header.writeUInt16BE(1, 4);
  header.write('name', 12);
  header.writeUInt32BE(28, 20);
  header.writeUInt16BE(records.length, 30);
  header.writeUInt16BE(header.length - 28, 32);
  let offset = 0;
  records.forEach(([language, id], i) => {
    [3, 1, language, id, strings[i].length, offset].forEach((value, j) =>
      header.writeUInt16BE(value, 34 + i * 12 + j * 2));
    offset += strings[i].length;
  });
  header.writeUInt32BE(header.length - 28 + offset, 24);
  return Buffer.concat([header, ...strings]);
}

const names = [[0x409, 6, 'SimHei'], [0x804, 6, '黑体'], [0x804, 1, '黑体']];
const font = fontTable(names);
for (const bytes of [font, fontTable(names.toReversed())]) {
  assert.deepEqual(readFontNames(bytes), { family: '黑体', postScriptName: 'SimHei' });
}

const text = {
  id: 'title', type: 'text', fontAsset: 'sans', text: '标题', rotation: 90,
  frame: { x: 100, y: 100, width: 600, height: 320 },
  style: { fontSize: 276, letterSpacing: '3px', lineHeight: '320px', textAlign: 'center' }
};
const contents = {
  files: new Map([['font.ttf', font]]),
  scene: {
    canvas: { width: 1000, height: 1000 },
    assets: { fonts: [{ id: 'sans', family: '黑体', path: 'font.ttf', mime: 'font/ttf' }] },
    root: { id: 'root', type: 'group', children: [text] }
  }
};
const requests = [];
const imported = await importSceneToUdd(contents, {
  fileName: 'test.cgpkg', sha256: '0'.repeat(64), byteLength: 1, textPreviews: true,
  rasterize: async request => { requests.push(request); }
});
assert.equal(imported.ok, true, JSON.stringify(imported.errors));
assert.equal(requests[0].textPreview, true);
assert.ok(requests[0].height >= text.frame.width);
const exported = await exportPsd(imported.data.document, { assets: imported.data.assets });
assert.equal(exported.ok, true, JSON.stringify(exported.errors));
const psd = readPsd(exported.data.bytes, { skipLayerImageData: true, skipCompositeImageData: true });
const layer = psd.children.find(child => child.text);
assert.equal(layer.text.style.font.name, 'SimHei');
assert.equal(layer.text.style.tracking, 11);
const [a, b, c, d, x, y] = layer.text.transform;
assert.ok(Math.abs(a) < 1e-8 && b === 1 && c === -1 && Math.abs(d) < 1e-8);
assert.ok(Math.abs(x - 317.2) < 1e-8 && Math.abs(y - 260) < 1e-8);

const rasterize = createNodeRasterizer({ contents, executablePath: '' });
await assert.rejects(rasterize({ node: { type: 'canvas' } }), /--execute-canvas-scripts/);
console.log('PSD text and Canvas opt-in checks passed');
