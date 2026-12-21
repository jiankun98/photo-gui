import { readPsd, writePsdUint8Array, type Layer, type LayerTextData, type Psd } from 'ag-psd';
import { sha256OfBytes } from '@canvas-gui/core/schema';
import type { AssetStore, UddDocument, UddTextNode } from '@canvas-gui/document';
import { readPointFont, type PointFont } from './point-font.js';
import { coordinates, encodePointEngine, paint, real, type Dictionary, type EngineFont } from './txt2-engine.js';
import { inspectPsdTextLayout } from './text-layout.js';

// Scope: explicit lines of horizontal point text. Rotation and translation belong
// to the TySh transform. All dimensions in the composition tree are local.
function compose(text: LayerTextData, face: PointFont, fontIndex: number, index: number) {
  const style = text.style!;
  const size = style.fontSize ?? 16;
  const tracking = style.tracking ?? 0;
  const leading = style.leading ?? size * 1.2;
  const align = ['left', 'right', 'center'].indexOf(text.paragraphStyle?.justification ?? 'left');
  if (align < 0 || !(size > 0 && size <= 1296) || !(leading > 0 && leading <= 5000) ||
      !Number.isInteger(tracking) || Math.abs(tracking) > 1000 || style.underline || style.strikethrough) {
    throw new Error('Unsupported point text style');
  }
  const color = style.fillColor ?? { r: 0, g: 0, b: 0 };
  if (!('r' in color)) throw new Error('Expected an RGB fill');
  const character: Dictionary = {
    0: fontIndex, 1: real(size), 2: !!style.fauxBold, 3: !!style.fauxItalic,
    4: style.leading === undefined, 5: real(style.leading ?? 0), 8: tracking,
    11: 0, 18: false, 53: paint(color.r, color.g, color.b)
  };
  const lines = text.text.split('\n');
  const top = -face.ascent * size;
  const bottom = face.descent * size;
  const spacing = tracking * size / 1000;
  const space = face.glyph(32);
  const glyphLines: number[][] = [];
  let left = 0, right = 0;
  const composed = lines.map((line, row) => {
    // Each line includes one terminal CR, represented in the glyph list by space.
    if (!line || line.length > 8192 ||
        !/^[\u0020-\u007e\u00a0-\u00ac\u00ae-\u00ff\u2010-\u2022\u2026\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uff01-\uff60]+$/.test(line)) {
      throw new Error('Expected nonempty Latin or Chinese lines without complex shaping');
    }
    const ids: number[] = [];
    let width = 0;
    for (let i = 0; i < line.length; i++) {
      const glyph = face.glyph(line.charCodeAt(i));
      ids.push(glyph.id);
      width += glyph.advance * size + spacing;
    }
    if (width <= 0) throw new Error('Non-positive text advance');
    ids.push(space.id);
    glyphLines.push(ids);
    const x = align === 2 ? -width / 2 : align === 1 ? -width : 0;
    left = Math.min(left, x);
    right = Math.max(right, x + width);
    const y = row * leading;
    const glyph: Dictionary = {
      99: '/G', 1: coordinates(0, top, width, bottom), 5: ids,
      6: spacing ? { 0: [{ 3: real(spacing) }], 1: [ids.length] } : undefined,
      8: coordinates(x, y + top, x + width, y + bottom),
      9: coordinates(x, y + top, x + width + space.advance * size, y + bottom),
      11: true, 12: real(top), 13: real(bottom), 20: 0
    };
    const span: Dictionary = {
      99: '/S', 0: x ? { 0: coordinates(x, 0) } : undefined,
      15: { 0: ids.length, 2: 0, 5: false }, 6: [glyph]
    };
    return {
      99: '/L', 0: y ? { 0: coordinates(0, y) } : undefined, 1: coordinates(0, top, 0, bottom),
      10: y ? real(y) : undefined, 14: real(top), 15: real(bottom), 6: [span]
    };
  });
  const paragraphs = lines.map(line => ({
    0: { 0: { 0: '', 5: { 0: align, 9: false }, 6: 0 } }, 1: line.length + 1
  }));
  const content = lines.join('\r') + '\r';
  const frame: Dictionary = {
    99: '/F', 10: index, 5: 2, 6: [{ 99: '/R', 6: [{ 99: '/R', 5: 2, 6: composed }] }]
  };
  const editor: Dictionary = {
    0: {
      0: content, 5: { 0: paragraphs },
      6: { 0: [{ 0: { 0: { 0: '', 5: 0, 6: character } }, 1: content.length }] },
      10: { 0: 4, 2: true }
    },
    1: {
      0: [{ 0: index }],
      1: lines.length > 1 ? { 0: lines.map(line => ({ 0: { 1: 1 }, 1: line.length + 1 })) } : undefined,
      2: [{ 99: '/PC', 5: 0, 6: [frame] }]
    }
  };
  // The new PSD uses the default 72 ppi. Point bounds are relative to the first baseline.
  const points = (value: number) => ({ units: 'Points' as const, value });
  const bounds = { left: points(left), top: points(top), right: points(right),
    bottom: points(bottom + (lines.length - 1) * leading) };
  return { editor, glyphLines, bounds };
}

// Assign TextIndex once to the layer, its editor and its frame. Build on a copy:
// a failure anywhere, including read-back, leaves normal export untouched.
export async function writeGeneratedLayout(
  psd: Psd, psb: boolean, document: UddDocument, store: AssetStore | undefined, targets: Map<Layer, UddTextNode>
) {
  if (!store || !targets.size || targets.size > 2048) throw new Error('Expected font assets and 1–2048 text layers');
  const fonts: EngineFont[] = [{ name: 'AdobeInvisFont', type: 0, script: 0 }];
  const faces = new Map<string, { face: PointFont; index: number }>();
  const editors: Dictionary[] = [];
  const expected: { text: LayerTextData; glyphLines: number[][] }[] = [];
  const replacements = new Map<Layer, LayerTextData>();
  let units = 0;
  let lines = 0;
  for (const [layer, node] of targets) {
    try {
      const source = layer.text!;
      const inputStyle = node.text.runs[0]?.style;
      const family = inputStyle?.fontFamily;
      if (source.styleRuns || node.transform?.matrix || typeof inputStyle?.lineHeight === 'string') {
        throw new Error('Rich text, affine matrices and unresolved line heights are unsupported');
      }
      const matches = document.assets.fonts.filter(f => f.id === family || f.family === family);
      const asset = matches[0];
      if (!family || matches.length !== 1 || !asset?.sha256) throw new Error('Missing or ambiguous font asset');
      let resolved = faces.get(asset.sha256);
      if (!resolved) {
        const bytes = (await store.get(asset.sha256))?.bytes;
        if (!bytes || sha256OfBytes(bytes) !== asset.sha256) throw new Error('Missing or changed font bytes');
        const face = readPointFont(bytes);
        if (fonts.some(f => f.name === face.name)) throw new Error('Ambiguous PostScript name ' + face.name);
        resolved = { face, index: fonts.length };
        fonts.push({ name: face.name, type: face.type, script: face.script });
        faces.set(asset.sha256, resolved);
      }
      const { face, index: fontIndex } = resolved;
      if (asset.postScriptName && asset.postScriptName !== face.name) throw new Error('Font PostScript name mismatch');
      const content = source.text.replace(/\r\n?/g, '\n');
      units += content.length;
      lines += content.split('\n').length;
      if (units > 250000 || lines > 8192) throw new Error('Txt2 composition limit exceeded');
      const index = editors.length;
      const text: LayerTextData = {
        ...source, text: content, index, shapeType: 'point', orientation: 'horizontal',
        paragraphStyle: { ...source.paragraphStyle, autoHyphenate: false },
        style: { ...source.style, font: fonts[fontIndex], fontSize: source.style?.fontSize ?? 16,
          tracking: source.style?.tracking ?? 0, ligatures: false, autoKerning: false, kerning: 0 }
      };
      const { editor, glyphLines, bounds } = compose(text, face, fontIndex, index);
      text.bounds = bounds;
      editors.push(editor);
      replacements.set(layer, text);
      expected.push({ text, glyphLines });
    } catch (error) {
      throw new Error(node.id + ': ' + (error instanceof Error ? error.message : String(error)));
    }
  }
  function copy(layer: Layer): Layer {
    const text = replacements.get(layer);
    if (text) return { ...layer, text };
    return layer.children ? { ...layer, children: layer.children.map(copy) } : { ...layer };
  }
  const engineData = encodePointEngine(fonts, editors);
  const candidate = { ...psd, children: psd.children?.map(copy), engineData };
  const bytes = writePsdUint8Array(candidate, { generateThumbnail: false, psb });
  const written = readPsd(bytes, {
    skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true,
    skipLinkedFilesData: true, totalMemoryLimit: 512 * 1024 * 1024
  });
  if (written.engineData !== engineData) throw new Error('Generated Txt2 changed during write');
  const report = inspectPsdTextLayout(written);
  for (const [order, result] of report.layers.entries()) {
    const { text, glyphLines } = expected[order];
    if (result.index !== order || result.text !== text.text || result.styles[0].font !== text.style?.font?.name ||
        JSON.stringify(result.transform) !== JSON.stringify(text.transform) ||
        JSON.stringify(result.glyphLines) !== JSON.stringify(glyphLines)) {
      throw new Error('Generated text verification failed at ' + result.rawRef);
    }
  }
  return { bytes, variableFonts: [...faces.values()].filter(item => item.face.variable).map(item => item.face.name) };
}
