// Original layered acceptance fixture. No source artwork or font files are redistributed.
// node scripts/make-psd-regression.mjs <fresh directory> [NotoSansSC-VF.ttf]
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPsd, writePsdUint8Array } from 'ag-psd';
import { createScene } from '../packages/core/dist/scene/index.js';
import { sha256OfBytes } from '../packages/core/dist/schema/index.js';
import { createNodeRasterizer, resolveChromium } from '../packages/agent/dist/cli/node-rasterizer.js';
import { importSceneToUdd } from '../packages/formats/convert/dist/scene-to-udd.js';
import { exportPsd, importPsd, inspectPsdTextLayout } from '../packages/formats/psd/dist/index.js';
import { ensureReaderHooks } from '../packages/formats/psd/dist/importer.js';
import { inspectNativePsd } from '../packages/formats/psd/dist/native-delta.js';
import { composeLayersRgba } from '../packages/formats/psd/dist/native-rebuild.js';

const [, , out, font = 'C:/Windows/Fonts/NotoSansSC-VF.ttf'] = process.argv;
assert.ok(out, 'Supply an unused output directory');
const width = 900, height = 1120;
const family = 'Noto Sans SC', path = 'NotoSansSC-VF.ttf';
const face = new Uint8Array(readFileSync(font));
const executablePath = await resolveChromium();
assert.ok(executablePath, 'Set CG_CHROMIUM_EXECUTABLE');
const scene = createScene({ canvas: { width, height } });
scene.assets.fonts = [{ id: 'face', family, path, mime: 'font/ttf', sha256: sha256OfBytes(face), style: 'normal' }];
const white = '#f7f3e6', gold = '#ffbd68', blue = '#9ab8df';
const labels = [
  ['Series', '天体档案    /    CELESTIAL ARCHIVE', 54, 40, 17, 600, gold],
  ['Plate', 'PLATE    07', 741, 40, 17, 600, white],
  ['Title', 'ORBIT', 46, 64, 126, 700, white],
  ['Subtitle', '轨 道 研 究', 58, 232, 27, 400, white],
  ['Data', 'INCLINATION     23.4°\nPERIOD               84.0 Y', 629, 193, 16, 400, blue],
  ['Index', '01    /    反照率', 55, 1002, 21, 600, gold],
  ['Caption', '光谱观测记录     ·     SPECTRAL SURVEY', 55, 1043, 16, 400, blue],
  ['Date', '2026.12', 704, 1004, 33, 600, white]
];
scene.root.children = labels.map(([name, text, x, y, fontSize, fontWeight, color], index) => ({
  type: 'text', name, text, id: 'label-' + index, fontAsset: 'face',
  frame: { x, y, width: width - x, height: Math.ceil(fontSize * 1.5 * text.split('\n').length) },
  style: { fontFamily: family, fontSize, fontWeight, color, lineHeight: Math.ceil(fontSize * 1.4) + 'px', whiteSpace: 'pre' }
}));
const contents = { scene, files: new Map([[path, face]]) };
const input = await importSceneToUdd(contents, {
  fileName: 'orbit.cgpkg', sha256: '0'.repeat(64), byteLength: 1, textPreviews: true,
  textPreviewRasterizer: createNodeRasterizer({ contents, executablePath })
});
assert.ok(input.ok, JSON.stringify(input.errors));
const result = await exportPsd(input.data.document, { assets: input.data.assets });
assert.ok(result.ok, JSON.stringify(result.errors));
ensureReaderHooks();
const options = { useImageData: true, skipCompositeImageData: true, skipThumbnail: true };
const type = readPsd(result.data.bytes, options);
assert.ok(type.engineData, JSON.stringify(result.data.degraded));
assert.equal(inspectPsdTextLayout(type).layers.length, labels.length);

function pixels(w, h, sample) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const rgba = sample(i % w, Math.floor(i / w));
    if (rgba) data.set(rgba, i * 4);
  }
  return { width: w, height: h, data };
}
let id = 100;
const layer = (name, left, top, imageData, extra) => ({ id: id++, name, left, top, imageData, ...extra });
const group = (name, children) => ({ id: id++, name, children, blendMode: 'pass through' });
let seed = 73;
const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
const sky = layer('Indigo', 0, 0, pixels(width, height, (x, y) => {
  const g = Math.exp(-(((x - 405) / 410) ** 2 + ((y - 550) / 380) ** 2));
  const n = random() * 5;
  return [6 + g * 13 + n, 11 + g * 39 + n, 26 + g * 78 + n, 255];
}));
const stars = layer('Star field', 0, 0, pixels(width, height, () =>
  random() < 0.0013 ? [213, 235, 255, random() * 190] : null), { blendMode: 'screen' });
const cx = 450, cy = 618, r = 246;
function ring(front) {
  return layer(front ? 'Near arc' : 'Far arc', 0, 300, pixels(width, 640, (x, y) => {
    const u = (x - cx) * 0.92 - (y + 300 - cy) * 0.392;
    const v = (x - cx) * 0.392 + (y + 300 - cy) * 0.92;
    if ((v > 0) !== front) return;
    const d = Math.hypot(u, v * 3.85);
    const a = Math.max(0, 1 - Math.abs(d - 431) / 1.9, 0.7 - Math.abs(d - 366) / 3,
      0.5 - Math.abs(d - 459) / 2, d > 378 && d < 411 ? 0.47 + 0.35 * Math.sin(d * 1.38) : 0);
    if (a) return [255, 189 + a * 35, 98 + a * 45, a * 255];
  }));
}
const body = layer('Ice giant', cx - r, cy - r, pixels(2 * r, 2 * r, (x, y) => {
  const u = x / r - 1, v = y / r - 1;
  const d = Math.hypot(u, v);
  if (d >= 1) return;
  const z = Math.sqrt(1 - d * d);
  const lat = u * 0.392 + v * 0.92 + z * 0.24 + Math.sin(u * 17 + 4 * v) * 0.009;
  const bands = Math.sin(lat * 37) * 0.06 + Math.sin(lat * 124) * 0.033 + random() * 0.036;
  const light = Math.max(0, -0.63 * u - 0.72 * v + z * 0.26) * (0.88 + bands);
  const rim = d ** 18;
  return [5 + light ** 3 * 182 + rim * 36, 12 + light ** 2 * 213 + rim * 80,
    33 + light * 210 + rim * 110, 255 * Math.min(1, (1 - d) * r)];
}));
const moon = layer('Satellite', 679, 334, pixels(62, 62, (x, y) => {
  const d = Math.hypot(x - 31, y - 31);
  return d < 31 ? [255, 125 + 2 * (62 - y), 55 + 1.6 * (62 - y), 255 * (31 - d)] : null;
}));
const flare = layer('Solar flare', 679, 334, pixels(62, 62, (x, y) =>
  Math.hypot(x - 31, y - 31) < 30 ? [255, 202, 129, 160] : null), {
  opacity: 0.8, clipping: true, blendMode: 'screen',
  mask: { left: 679, top: 334, right: 741, bottom: 396, defaultColor: 0,
    imageData: pixels(62, 62, (x, y) => {
      const a = 255 - (x + y) * 3;
      return [a, a, a, 255];
    }) },
  effects: { outerGlow: { present: true, enabled: true, size: { units: 'Pixels', value: 18 },
    color: { r: 255, g: 162, b: 32 }, opacity: 0.68, blendMode: 'screen' } }
});
const rule = layer('Scale', 55, 968, pixels(790, 12, (x, y) =>
  y === 11 || (x % 15 === 0 && (x % 75 === 0 || y > 6)) ? [167, 189, 215, 180] : null));
const proof = layer('Hidden swatch', 55, 310, pixels(65, 18, () => [255, 137, 65, 255]), { hidden: true });
const children = [
  sky, stars,
  group('System', [ring(false), body, ring(true), group('Companion', [moon, flare])]),
  group('Labels', type.children), rule, proof
];
const original = writePsdUint8Array({
  width, height, children, engineData: type.engineData, imageResources: type.imageResources,
  imageData: { width, height, data: composeLayersRgba(children, width, height) }
});
const imported = await importPsd(original, { fileName: 'Orbit.psd' });
assert.ok(imported.ok, JSON.stringify(imported.errors));
const { document, assets } = imported.data;
const copy = await exportPsd(document, { assets });
assert.ok(copy.ok && copy.data.preservedOriginal);
assert.deepEqual(copy.data.bytes, original);

const raw = inspectNativePsd(original);
// Moving a sibling changes positional paths. Compare all other text metadata.
function layout(psd) {
  const report = inspectPsdTextLayout(psd);
  return { ...report, layers: report.layers.map(({ rawRef, ...layer }) => layer) };
}
const report = layout(readPsd(original, options));
const variants = new Map([['Orbit', original]]);
for (const [name, edit] of [
  ['Orbit-delete', layers => layers.pop()],
  ['Orbit-order', layers => layers.splice(2, 0, ...layers.splice(4, 1))],
  ['Orbit-group', layers => layers[2].children.push(...layers.splice(4, 1))],
  ['Orbit-opacity', layers => { layers[1].opacity = 0.35; }]
]) {
  const changed = structuredClone(document);
  const layers = changed.pages[0].children[0].children;
  assert.deepEqual(layers.map(l => l.name), children.map(l => l.name));
  edit(layers);
  const saved = await exportPsd(changed, { assets });
  assert.ok(saved.ok && saved.data.nativeDelta, JSON.stringify(saved.errors ?? saved.data?.degraded));
  const parsed = readPsd(saved.data.bytes, options);
  assert.equal(parsed.engineData, type.engineData);
  assert.deepEqual(layout(parsed), report);
  const delta = inspectNativePsd(saved.data.bytes);
  function check(nodes, written, prefix) {
    assert.deepEqual(written.map(l => l.name), nodes.map(l => l.name));
    for (const [i, node] of nodes.entries()) {
      const ref = prefix + '/' + i;
      const before = raw.records[raw.refToRecord.get(node.source.rawRef)];
      const after = delta.records[delta.refToRecord.get(ref)];
      if (name === 'Orbit-opacity' && node.name === 'Star field') {
        assert.ok(Math.abs(written[i].opacity - 0.35) < 0.005);
      } else {
        assert.ok(Buffer.from(before.recordBytes).equals(after.recordBytes), node.name);
        assert.deepEqual(after.channels, before.channels, node.name);
      }
      if (node.children?.length) check(node.children, written[i].children, ref + '/children');
    }
  }
  check(layers, parsed.children, 'layers');
  console.log(name, saved.data.nativeDelta);
  variants.set(name, saved.data.bytes);
}
mkdirSync(out);
for (const [name, bytes] of variants) writeFileSync(join(out, name + '.psd'), bytes, { flag: 'wx' });
