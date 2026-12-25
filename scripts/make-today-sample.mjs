// Build a single handcrafted blank PSD containing all current PSD optimizations:
// native-only layer data (raster mask / clipping / outer glow), editable pixel layers,
// gradient text, text stroke, multiple drop shadows, rotation, resolution resource,
// unchanged byte passthrough and native delta patching of one layer.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import pngjs from '../packages/core/node_modules/pngjs/lib/png.js';
import { readPsd, writePsdUint8Array } from 'ag-psd';
import { createNodeRasterizer } from '../packages/agent/dist/cli/node-rasterizer.js';
import { exportPsd, importPsd } from '../packages/formats/psd/dist/index.js';
import { inspectNativePsd } from '../packages/formats/psd/dist/native-delta.js';
import { collectUddNodes } from '../packages/document/dist/index.js';

const { PNG } = pngjs;

function pixels(width, height, value) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = value[0];
    data[i + 1] = value[1];
    data[i + 2] = value[2];
    data[i + 3] = value[3] ?? 255;
  }
  return { width, height, data };
}

const paragraphStyle = {
  justification: 'left',
  firstLineIndent: 0,
  startIndent: 0,
  endIndent: 0,
  spaceBefore: 0,
  spaceAfter: 0,
  autoHyphenate: false,
  hyphenatedWordSize: 6,
  preHyphen: 2,
  postHyphen: 2,
  consecutiveHyphens: 8,
  zone: 36,
  wordSpacing: [0.8, 1, 1.33],
  letterSpacing: [0, 0, 0],
  glyphSpacing: [1, 1, 1],
  autoLeading: 1.2,
  leadingType: 0,
  hanging: false,
  burasagari: false,
  kinsokuOrder: 0,
  everyLineComposer: false
};

function style(fontName, fontSize, fillColor, tracking) {
  return {
    font: { name: fontName, script: 0, type: 1, synthetic: 0 },
    fontSize,
    fauxBold: false,
    fauxItalic: false,
    autoLeading: true,
    leading: Math.round(fontSize * 1.2),
    horizontalScale: 1,
    verticalScale: 1,
    tracking,
    autoKerning: true,
    kerning: 0,
    baselineShift: 0,
    fontCaps: 0,
    fontBaseline: 0,
    underline: false,
    strikethrough: false,
    ligatures: true,
    dLigatures: false,
    baselineDirection: 2,
    tsume: 0,
    styleRunAlignment: 2,
    language: 0,
    noBreak: false,
    fillColor,
    strokeColor: { r: 0, g: 0, b: 0 },
    fillFlag: true,
    strokeFlag: false,
    fillFirst: false,
    yUnderline: 1,
    outlineWidth: 1,
    characterDirection: 0,
    hindiNumbers: false,
    kashida: 1,
    diacriticPos: 2
  };
}

function transform(anchorX, anchorY, degrees) {
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return [cos, sin, -sin, cos, anchorX, anchorY];
}

function shadow(distance, size, color, opacity, angle = 90) {
  return {
    present: true,
    showInDialog: true,
    enabled: true,
    blendMode: 'normal',
    size: { units: 'Pixels', value: size },
    distance: { units: 'Pixels', value: distance },
    angle,
    color,
    opacity,
    useGlobalLight: false,
    antialiased: true,
    noise: 0,
    choke: { units: 'Pixels', value: 0 },
    layerConceals: true,
    contour: { name: 'Linear', curve: [{ x: 0, y: 0 }, { x: 255, y: 255 }] }
  };
}

function gradientOverlay() {
  return {
    present: true,
    showInDialog: true,
    enabled: true,
    blendMode: 'normal',
    opacity: 1,
    align: true,
    scale: 1,
    dither: false,
    reverse: false,
    type: 'linear',
    angle: -90,
    offset: { x: 0, y: 0 },
    gradient: {
      name: 'Today Gradient',
      type: 'solid',
      smoothness: 1,
      colorStops: [
        { color: { r: 255, g: 255, b: 255 }, location: 0, midpoint: 0.5 },
        { color: { r: 255, g: 211, b: 92 }, location: 0.5, midpoint: 0.5 },
        { color: { r: 242, g: 156, b: 51 }, location: 1, midpoint: 0.5 }
      ],
      opacityStops: [
        { opacity: 1, location: 0, midpoint: 0.5 },
        { opacity: 1, location: 0.5, midpoint: 0.5 },
        { opacity: 1, location: 1, midpoint: 0.5 }
      ]
    }
  };
}

let rasterizePreview;
let previewScene;
const previewFiles = new Map();
const previewFonts = [];
const CHROMIUM_CANDIDATES = [
  process.env.CG_CHROMIUM_EXECUTABLE,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
].filter(Boolean);
let CHROMIUM = CHROMIUM_CANDIDATES[0];
const SYSTEM_FONTS = {
  'arial-bold': { file: 'C:/Windows/Fonts/arialbd.ttf', postScriptName: 'Arial-BoldMT', family: 'Arial', weight: 700 },
  'arial-regular': { file: 'C:/Windows/Fonts/arial.ttf', postScriptName: 'ArialMT', family: 'Arial', weight: 400 }
};

async function initPreviewRenderer(canvasWidth, canvasHeight) {
  let found = false;
  for (const candidate of CHROMIUM_CANDIDATES) {
    try { await fs.access(candidate); CHROMIUM = candidate; found = true; break; } catch { /* try next */ }
  }
  if (!found) throw new Error('No Chromium/Chrome/Edge executable found; set CG_CHROMIUM_EXECUTABLE');
  for (const [id, font] of Object.entries(SYSTEM_FONTS)) {
    const relative = `fonts/${id}.ttf`;
    previewFiles.set(relative, new Uint8Array(await fs.readFile(font.file)));
    previewFonts.push({
      id,
      path: relative,
      mime: 'font/ttf',
      sha256: '',
      family: font.family,
      weight: font.weight,
      style: 'normal',
      license: 'system-font',
      source: 'handcrafted-sample'
    });
  }
  previewScene = {
    format: 'canvas-gui.scene',
    schemaVersion: 1,
    revision: 1,
    canvas: { width: canvasWidth, height: canvasHeight, background: 'transparent' },
    assets: { fonts: previewFonts },
    root: {
      id: 'root',
      type: 'group',
      frame: { x: 0, y: 0, width: canvasWidth, height: canvasHeight },
      style: {},
      children: []
    }
  };
  rasterizePreview = createNodeRasterizer({
    // createNodeRasterizer only reads scene + files at runtime.
    contents: { scene: previewScene, files: previewFiles },
    executablePath: CHROMIUM,
    executeCanvasScripts: false
  });
}

async function renderTextPreview(options) {
  const node = {
    id: options.id,
    type: 'text',
    text: options.text,
    fontAsset: options.fontAsset,
    rotation: options.rotation,
    frame: { x: 0, y: 0, width: options.frame.width, height: options.frame.height },
    style: {
      fontFamily: SYSTEM_FONTS[options.fontAsset].family,
      fontWeight: SYSTEM_FONTS[options.fontAsset].weight,
      fontSize: `${options.fontSize}px`,
      lineHeight: '1',
      letterSpacing: `${options.letterSpacing ?? 0}px`,
      color: options.color,
      textAlign: 'center',
      verticalAlign: 'center',
      whiteSpace: 'nowrap'
    }
  };
  const png = await rasterizePreview({
    node,
    frame: { x: 0, y: 0, width: options.frame.width, height: options.frame.height },
    width: options.frame.width,
    height: options.frame.height,
    textPreview: true
  });
  if (!png) throw new Error(`Text preview renderer returned no PNG for ${options.name}`);
  const decoded = PNG.sync.read(Buffer.from(png));
  return {
    width: decoded.width,
    height: decoded.height,
    data: new Uint8ClampedArray(decoded.data)
  };
}

async function textLayer(name, text, fontSize, color, tracking, frame, rotation, effects, previewOptions) {
  const anchorX = frame.x + frame.width / 2;
  const anchorY = frame.y + frame.height / 2 + fontSize * 0.35;
  const imageData = await renderTextPreview({
    id: name,
    name,
    text,
    fontAsset: previewOptions.fontAsset,
    fontSize,
    letterSpacing: previewOptions.letterSpacing ?? 0,
    color: previewOptions.color,
    frame,
    rotation
  });
  return {
    name,
    left: frame.x,
    top: frame.y,
    right: frame.x + frame.width,
    bottom: frame.y + frame.height,
    opacity: 1,
    blendMode: 'normal',
    imageData,
    text: {
      text,
      transform: transform(anchorX, anchorY, rotation),
      antiAlias: 'sharp',
      orientation: 'horizontal',
      shapeType: 'point',
      warp: { style: 'none', value: 0, perspective: 0, perspectiveOther: 0, rotate: 'horizontal' },
      style: style(previewOptions.postScriptName, fontSize, color, tracking),
      paragraphStyle: { ...paragraphStyle, justification: 'center' },
      bounds: {
        top: { units: 'Points', value: -fontSize * 0.95 },
        left: { units: 'Points', value: 0 },
        right: { units: 'Points', value: text.length * fontSize * 0.7 },
        bottom: { units: 'Points', value: fontSize * 0.3 }
      }
    },
    ...(effects ? { effects } : {})
  };
}

const width = 560;
const height = 340;

async function buildFixture() {
  const gradientTitle = await textLayer(
    'Gradient Title',
    'TODAY',
    64,
    { r: 255, g: 255, b: 255 },
    30,
    { x: 150, y: 45, width: 380, height: 130 },
    8,
    {
      gradientOverlay: [gradientOverlay()],
      stroke: [{
        present: true,
        showInDialog: true,
        enabled: true,
        position: 'center',
        fillType: 'color',
        blendMode: 'normal',
        opacity: 1,
        size: { units: 'Pixels', value: 2.5 },
        color: { r: 18, g: 28, b: 46 }
      }],
      dropShadow: [
        shadow(4, 0, { r: 29, g: 78, b: 216 }, 1),
        shadow(8, 0, { r: 6, g: 40, b: 108 }, 1),
        shadow(12, 0, { r: 3, g: 20, b: 54 }, 1),
        shadow(14, 10, { r: 0, g: 0, b: 0 }, 0.45)
      ]
    },
    {
      fontAsset: 'arial-bold',
      postScriptName: 'Arial-BoldMT',
      color: '#FFFFFF',
      letterSpacing: 2
    }
  );
  const shadowSubtitle = await textLayer(
    'Shadow Subtitle',
    'PSD STYLES',
    22,
    { r: 255, g: 231, b: 160 },
    80,
    { x: 150, y: 205, width: 380, height: 80 },
    -6,
    {
      dropShadow: [
        shadow(3, 0, { r: 142, g: 20, b: 33 }, 1),
        shadow(6, 8, { r: 0, g: 0, b: 0 }, 0.5)
      ]
    },
    {
      fontAsset: 'arial-regular',
      postScriptName: 'ArialMT',
      color: '#FFE7A0',
      letterSpacing: 3
    }
  );

  return {
    width,
    height,
    children: [
      {
        name: 'Blank',
        left: 0,
        top: 0,
        right: width,
        bottom: height,
        opacity: 1,
        imageData: pixels(width, height, [16, 30, 44])
      },
      {
        name: 'Masked Native',
        left: 24,
        top: 24,
        right: 104,
        bottom: 84,
        opacity: 0.9,
        clipping: true,
        imageData: pixels(80, 60, [220, 80, 60, 220]),
        mask: {
          top: 24,
          left: 24,
          right: 104,
          bottom: 84,
          defaultColor: 0,
          imageData: pixels(80, 60, [255, 255, 255])
        },
        effects: {
          outerGlow: {
            present: true,
            enabled: true,
            size: { units: 'Pixels', value: 5 },
            color: { r: 255, g: 200, b: 0 },
            opacity: 0.5,
            blendMode: 'screen'
          }
        }
      },
      {
        name: 'Editable',
        left: 24,
        top: 120,
        right: 104,
        bottom: 180,
        opacity: 0.8,
        imageData: pixels(80, 60, [60, 180, 120])
      },
      gradientTitle,
      shadowSubtitle
    ],
    imageResources: {
      resolutionInfo: {
        horizontalResolution: 300,
        horizontalResolutionUnit: 'PPI',
        widthUnit: 'Inches',
        verticalResolution: 300,
        verticalResolutionUnit: 'PPI',
        heightUnit: 'Inches'
      }
    }
  };
}

async function main() {
  const outDir = path.resolve(process.env.PSD_TODAY_DEMO_DIR ?? 'artifacts/psd-today');
  await fs.mkdir(outDir, { recursive: true });
  await initPreviewRenderer(width, height);
  const fixture = await buildFixture();
  const source = writePsdUint8Array(fixture, { generateThumbnail: false });
  const sourcePath = path.join(outDir, 'today-sample.psd');
  await fs.writeFile(sourcePath, source);

  const imported = await importPsd(source, { fileName: 'today-sample.psd' });
  assert.ok(imported.ok, JSON.stringify(imported.errors));
  const { document, assets } = imported.data;

  // 1. Unchanged PSD -> byte-identical passthrough.
  const unchanged = await exportPsd(document, { assets, fileName: 'today-sample.psd' });
  assert.ok(unchanged.ok && unchanged.data.preservedOriginal, JSON.stringify(unchanged.errors));
  assert.deepEqual(unchanged.data.bytes, source);

  // 2. Edit only the non-text Editable layer -> native delta preserves the rest.
  const nodes = collectUddNodes(document);
  const editable = nodes.find((node) => node.name === 'Editable');
  const masked = nodes.find((node) => node.name === 'Masked Native');
  const title = nodes.find((node) => node.name === 'Gradient Title');
  const subtitle = nodes.find((node) => node.name === 'Shadow Subtitle');
  assert.ok(editable && masked && title && subtitle);
  assert.ok(title.text.runs[0].style.fillGradient?.stops.length === 3);
  assert.equal(title.text.runs[0].style.stroke?.width, 2.5);
  assert.equal(title.effects?.length, 4);
  assert.ok(Math.abs(title.transform.rotation - 8) < 1e-6);
  assert.equal(title.text.runs[0].style.color?.toUpperCase(), '#FFFFFF');
  assert.equal(subtitle.effects?.length, 2);
  assert.ok(Math.abs(subtitle.transform.rotation - -6) < 1e-6);

  const editedDoc = structuredClone(document);
  const editedNode = collectUddNodes(editedDoc).find((node) => node.id === editable.id);
  assert.ok(editedNode);
  editedNode.opacity = 0.35;
  const edited = await exportPsd(editedDoc, {
    assets,
    fileName: 'today-sample-edited.psd',
    generateTextLayout: false
  });
  assert.ok(edited.ok, JSON.stringify(edited.errors));
  assert.ok(edited.data.nativeDelta, 'expected native delta');
  assert.equal(edited.data.nativeDelta.rewrittenLayers, 1);
  assert.ok(edited.data.nativeDelta.preservedLayers >= 4, JSON.stringify(edited.data.nativeDelta));
  const editedPath = path.join(outDir, 'today-sample-edited.psd');
  await fs.writeFile(editedPath, edited.data.bytes);

  const originalRaw = inspectNativePsd(source);
  const patchedRaw = inspectNativePsd(edited.data.bytes);
  assert.ok(originalRaw && patchedRaw);
  assert.deepEqual(patchedRaw.header, originalRaw.header);
  assert.deepEqual(patchedRaw.colorModeData, originalRaw.colorModeData);
  assert.deepEqual(patchedRaw.imageResources, originalRaw.imageResources);
  // Explicit generateTextLayout:false omits rebuilt Txt2, so global Txt2 is dropped rather than left stale.
  if (originalRaw.tailBlocks.some((b) => b.block.key === 'Txt2')) {
    assert.ok(!patchedRaw.tailBlocks.some((b) => b.block.key === 'Txt2'));
  } else {
    assert.deepEqual(patchedRaw.tailAfterLayerInfo, originalRaw.tailAfterLayerInfo);
  }
  assert.deepEqual(patchedRaw.composite, originalRaw.composite);
  const editedRecord = originalRaw.refToRecord.get(editable.source.rawRef);
  assert.ok(editedRecord !== undefined);
  for (let i = 0; i < originalRaw.records.length; i += 1) {
    if (i === editedRecord) continue;
    assert.deepEqual(patchedRaw.records[i].recordBytes, originalRaw.records[i].recordBytes, `record ${i}`);
    assert.deepEqual(patchedRaw.records[i].channels, originalRaw.records[i].channels, `channels ${i}`);
  }

  const parsed = readPsd(edited.data.bytes, {
    skipLayerImageData: true,
    skipCompositeImageData: true,
    skipThumbnail: true,
    skipLinkedFilesData: true
  });
  const check = (name) => parsed.children.find((layer) => layer.name === name);
  const maskedLayer = check('Masked Native');
  const editableLayer = check('Editable');
  const titleLayer = check('Gradient Title');
  const subtitleLayer = check('Shadow Subtitle');
  assert.ok(maskedLayer && editableLayer && titleLayer && subtitleLayer);
  assert.ok(maskedLayer.mask);
  assert.equal(maskedLayer.clipping, true);
  assert.ok(maskedLayer.effects?.outerGlow);
  assert.ok(Math.abs(editableLayer.opacity - 0.35) < 0.01);
  assert.equal(titleLayer.effects?.gradientOverlay?.[0].angle, -90);
  assert.equal(titleLayer.effects?.gradientOverlay?.[0].gradient?.colorStops.length, 3);
  assert.equal(titleLayer.effects?.stroke?.[0].size?.value, 2.5);
  assert.equal(titleLayer.effects?.dropShadow?.length, 4);
  assert.equal(subtitleLayer.effects?.dropShadow?.length, 2);
  assert.ok(Math.abs((Math.atan2(titleLayer.text.transform[1], titleLayer.text.transform[0]) * 180) / Math.PI - 8) < 1e-6);
  assert.equal(parsed.imageResources.resolutionInfo.horizontalResolution, 300);

  console.log('Today PSD sample written:', sourcePath);
  console.log('Edited delta sample written:', editedPath);
  console.log('Today PSD sample checks passed (unchanged passthrough + native delta + styled text + native-only layers)');
}

await main();
