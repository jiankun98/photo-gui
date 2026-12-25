// Run after pnpm build. Offline checks for common text styles across
// CGPKG (CSS) <-> UDD <-> PSD (TySh / layer effects), plus raster fallback.
import assert from 'node:assert/strict';
import { readPsd } from 'ag-psd';
import { encodePngRgba } from '../packages/formats/shared/dist/index.js';
import { importSceneToUdd } from '../packages/formats/convert/dist/index.js';
import { exportPsd, importPsd } from '../packages/formats/psd/dist/index.js';
import { collectUddNodes, projectUddToScene } from '../packages/document/dist/index.js';

function fontTable(records) {
  const strings = records.map(([, , text]) => Buffer.from(text, 'utf16le').swap16());
  const header = Buffer.alloc(28 + 6 + 12 * records.length);
  header.writeUInt32BE(0x10000, 0);
  header.writeUInt16BE(1, 4);
  header.write('name', 12);
  header.writeUInt32BE(28, 20);
  header.writeUInt16BE(records.length, 30);
  header.writeUInt16BE(header.length - 28, 32);
  let offset = 0;
  records.forEach(([language, id], i) => {
    [3, 1, language, id, strings[i].length, offset].forEach((value, j) =>
      header.writeUInt16BE(value, 34 + i * 12 + j * 2)
    );
    offset += strings[i].length;
  });
  header.writeUInt32BE(header.length - 28 + offset, 24);
  return Buffer.concat([header, ...strings]);
}

const font = fontTable([[0x409, 1, 'GoldFont'], [0x409, 2, 'Regular'], [0x409, 6, 'GoldFont-Regular']]);
const scene = {
  format: 'canvas-gui.scene',
  schemaVersion: 1,
  revision: 1,
  canvas: { width: 600, height: 480, background: '#102030' },
  assets: {
    fonts: [{
      id: 'sans', family: 'GoldFont', path: 'font.ttf', mime: 'font/ttf',
      sha256: '0'.repeat(64), weight: 400, style: 'normal', license: 'test', source: 'test'
    }]
  },
  root: {
    id: 'root', type: 'group', frame: { x: 0, y: 0, width: 600, height: 480 }, style: {},
    children: [
      {
        id: 'title', type: 'text', name: 'Gradient Title',
        frame: { x: 40, y: 40, width: 520, height: 140 }, rotation: 12, text: 'GOLD', fontAsset: 'sans',
        style: {
          fontSize: 120, fontWeight: 400, lineHeight: 1, letterSpacing: 4,
          textAlign: 'center', verticalAlign: 'center', whiteSpace: 'nowrap', writingMode: 'horizontal-tb',
          color: '#FFE7A0',
          backgroundImage: 'linear-gradient(180deg, #FFFFFF 0%, #FFD700 50%, #AA7700 100%)',
          backgroundClip: 'text', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent',
          WebkitTextStroke: '3px #442200',
          textShadow: '0 2px 4px rgba(0, 0, 0, 0.4)',
          filter: 'drop-shadow(0 4px 0 #331100) drop-shadow(0 10px 8px rgba(0, 0, 0, 0.5))'
        }
      },
      {
        id: 'plain', type: 'text', name: 'Plain Title',
        frame: { x: 60, y: 230, width: 300, height: 60 }, rotation: -8, text: 'SALE', fontAsset: 'sans',
        style: {
          fontSize: 48, lineHeight: 1.2, color: '#123456',
          WebkitTextStrokeWidth: '2px', WebkitTextStrokeColor: '#ffffff'
        }
      },
      {
        id: 'radial', type: 'text', name: 'Unsupported Gradient',
        frame: { x: 60, y: 320, width: 300, height: 60 }, text: 'RADIAL', fontAsset: 'sans',
        style: {
          fontSize: 32, lineHeight: 1, color: '#FFFFFF',
          backgroundImage: 'radial-gradient(circle, #FFFFFF, #0044FF)',
          backgroundClip: 'text', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent'
        }
      },
      {
        id: 'blurred', type: 'text', name: 'Unsupported Filter',
        frame: { x: 60, y: 400, width: 300, height: 60 }, text: 'BLUR', fontAsset: 'sans',
        style: { fontSize: 32, lineHeight: 1, color: '#FFFFFF', filter: 'blur(2px)' }
      }
    ]
  }
};
const contents = {
  files: new Map([['font.ttf', font]]),
  scene,
  preview: new Uint8Array(),
  compiledHtml: '',
  renderReport: {}
};
const importOptions = { fileName: 'styled.cgpkg', sha256: '0'.repeat(64), byteLength: 1 };

async function main() {
  const imported = await importSceneToUdd(contents, importOptions);
  assert.ok(imported.ok, JSON.stringify(imported.errors));
  const { document, assets } = imported.data;
  const nodes = collectUddNodes(document);
  const title = nodes.find((node) => node.name === 'Gradient Title');
  const plain = nodes.find((node) => node.name === 'Plain Title');
  const radial = nodes.find((node) => node.name === 'Unsupported Gradient');
  const blurred = nodes.find((node) => node.name === 'Unsupported Filter');
  assert.ok(title && plain && radial && blurred);
  assert.equal(title.kind, 'text');
  assert.equal(radial.kind, 'text');
  assert.equal(blurred.kind, 'text');

  const titleStyle = title.text.runs[0].style;
  assert.equal(titleStyle.fillGradient?.gradientType, 'linear');
  assert.equal(titleStyle.fillGradient?.stops.length, 3);
  assert.equal(titleStyle.fillGradient?.stops[0].color.toUpperCase(), '#FFFFFF');
  assert.equal(titleStyle.stroke?.width, 3);
  assert.equal(titleStyle.stroke?.color, '#442200');
  assert.equal(title.effects?.length, 3);
  assert.ok(title.effects?.every((effect) => effect.type === 'shadow' && effect.blendMode === 'normal'));
  assert.equal(title.transform?.rotation, 12);
  assert.equal(plain.transform?.rotation, -8);
  assert.equal(plain.text.runs[0].style.stroke?.width, 2);
  assert.ok(!imported.data.degraded.some((record) => record.nodeId === 'title' && record.feature === 'css.properties'));
  assert.ok(imported.data.degraded.some((record) => record.nodeId === 'radial' && record.feature === 'css.properties'));
  assert.ok(imported.data.degraded.some((record) => record.nodeId === 'blurred' && record.feature === 'css.properties'));

  const exported = await exportPsd(document, { assets, fileName: 'styled.psd', generateTextLayout: false });
  assert.ok(exported.ok, JSON.stringify(exported.errors));
  const psd = readPsd(exported.data.bytes, {
    skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true, skipLinkedFilesData: true
  });
  const psdTitle = psd.children.find((layer) => layer.text?.text === 'GOLD');
  const psdPlain = psd.children.find((layer) => layer.text?.text === 'SALE');
  assert.ok(psdTitle && psdPlain);
  assert.equal(psdTitle.effects?.dropShadow?.length, 3);
  assert.ok(psdTitle.effects?.dropShadow?.every((shadow) => shadow.blendMode === 'normal'));
  assert.ok(psdTitle.effects?.dropShadow?.every((shadow) =>
    shadow.contour?.name === 'Linear' && shadow.contour.curve.length === 2
  ));
  assert.equal(psdTitle.effects?.gradientOverlay?.length, 1);
  assert.equal(psdTitle.effects?.gradientOverlay?.[0].type, 'linear');
  assert.equal(psdTitle.effects?.gradientOverlay?.[0].angle, -90);
  assert.deepEqual(psdTitle.effects?.gradientOverlay?.[0].offset, { x: 0, y: 0 });
  assert.equal(psdTitle.effects?.gradientOverlay?.[0].gradient?.colorStops.length, 3);
  assert.equal(psdTitle.effects?.stroke?.[0].size?.value, 3);
  assert.equal(psdTitle.effects?.stroke?.[0].position, 'center');
  assert.deepEqual(
    [psdTitle.effects?.stroke?.[0].color?.r, psdTitle.effects?.stroke?.[0].color?.g, psdTitle.effects?.stroke?.[0].color?.b],
    [68, 34, 0]
  );
  assert.equal(psdPlain.effects?.stroke?.[0].size?.value, 2);
  const matrix = psdTitle.text.transform;
  const angle = (Math.atan2(matrix[1], matrix[0]) * 180) / Math.PI;
  assert.ok(Math.abs(angle - 12) < 1e-6, `rotation ${angle}`);

  const reimported = await importPsd(exported.data.bytes, { fileName: 'styled.psd' });
  assert.ok(reimported.ok, JSON.stringify(reimported.errors));
  const reNodes = collectUddNodes(reimported.data.document);
  const reTitle = reNodes.find((node) => node.kind === 'text' && node.text.runs[0]?.text === 'GOLD');
  assert.ok(reTitle);
  const reStyle = reTitle.text.runs[0].style;
  assert.equal(reStyle.fillGradient?.gradientType, 'linear');
  assert.equal(reStyle.fillGradient?.stops.length, 3);
  assert.equal(reStyle.stroke?.width, 3);
  assert.equal(reTitle.effects?.length, 3);
  assert.ok(Math.abs((reTitle.transform?.rotation ?? 0) - 12) < 1e-6);
  assert.ok(!reimported.data.degraded.some((record) => record.feature === 'effect:gradientOverlay'));
  assert.ok(!reimported.data.degraded.some((record) => record.feature === 'effect:stroke'));
  assert.equal(reimported.data.unsupported.filter((item) => item.feature === 'effect:stroke').length, 0);

  const projected = await projectUddToScene(reimported.data.document, {
    assets: reimported.data.assets, allowSystemFonts: true
  });
  assert.ok(projected.ok, JSON.stringify(projected.errors));
  const sceneTitle = projected.data.scene.root.children.find((node) => node.name === 'Gradient Title');
  assert.ok(sceneTitle?.style);
  assert.equal(sceneTitle.style.backgroundClip, 'text');
  assert.equal(sceneTitle.style.WebkitBackgroundClip, 'text');
  assert.equal(sceneTitle.style.WebkitTextFillColor, 'transparent');
  assert.ok(String(sceneTitle.style.backgroundImage).startsWith('linear-gradient(180.00deg,'));
  assert.equal(sceneTitle.style.WebkitTextStrokeWidth, '3px');
  assert.equal(sceneTitle.style.WebkitTextStrokeColor, '#442200');
  assert.ok(String(sceneTitle.style.textShadow).includes('0px 2px 4px rgba(0, 0, 0, 0.4)'));
  assert.ok(String(sceneTitle.style.textShadow).includes('0px 4px 0px #331100'));
  assert.equal(sceneTitle.rotation, 12);

  const rasterCalls = [];
  const tinyPng = encodePngRgba(4, 4, new Uint8ClampedArray(4 * 4 * 4).fill(255));
  assert.ok(tinyPng);
  const fallback = await importSceneToUdd(contents, {
    ...importOptions,
    rasterize: async (request) => {
      rasterCalls.push(request.node.id);
      return tinyPng;
    }
  });
  assert.ok(fallback.ok, JSON.stringify(fallback.errors));
  const fallbackNodes = collectUddNodes(fallback.data.document);
  assert.equal(fallbackNodes.find((node) => node.name === 'Gradient Title')?.kind, 'text');
  assert.equal(fallbackNodes.find((node) => node.name === 'Unsupported Gradient')?.kind, 'image');
  assert.equal(fallbackNodes.find((node) => node.name === 'Unsupported Filter')?.kind, 'image');
  assert.deepEqual(rasterCalls, ['radial', 'blurred']);
  assert.ok(fallback.data.degraded.some((record) =>
    record.nodeId === 'radial' && record.feature === 'scene.text' && record.strategy === 'rasterize'
  ));
  assert.ok(fallback.data.degraded.some((record) =>
    record.nodeId === 'blurred' && record.feature === 'scene.text' && record.strategy === 'rasterize'
  ));

  console.log('PSD text gradient, stroke, shadow, rotation and raster fallback checks passed');
}

await main();
