import { readPsd, writePsdUint8Array, type Layer, type LayerTextData, type Psd } from 'ag-psd';
import { sha256OfBytes } from '@canvas-gui/core/schema';
import type { AssetStore, UddDocument, UddTextNode } from '@canvas-gui/document';
import { readPointFont, type PointFont } from './point-font.js';
import { coordinates, encodePointEngine, engineVersion, paint, real, type Dictionary, type EngineFont } from './txt2-engine.js';
import { inspectPsdTextLayout } from './text-layout.js';
import { resolveFontAssetForStyle, resolveLineHeightPx } from './font-resolve.js';

// AdobeInvisFont marker widths measured in 16.16 em units on the v13 controls.
const spaceMarker = 13565 / 65536;
const paragraphMarker = 30212 / 65536;

// Allowed BMP glyphs that map 1-to-1 to font glyphs (no RTL/Indic/Thai shaping, no surrogates or invisible controls).
function isComposableLine(line: string): boolean {
  for (let i = 0; i < line.length; i += 1) {
    const cp = line.charCodeAt(i);
    if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || cp === 0xad) return false;
    if (cp >= 0x200b && cp <= 0x200f) return false;
    if (cp === 0x2028 || cp === 0x2029 || cp === 0xfeff) return false;
    if ((cp >= 0x0590 && cp <= 0x08ff) || (cp >= 0x0900 && cp <= 0x0dff) ||
        (cp >= 0x0e00 && cp <= 0x0e7f) || (cp >= 0x1000 && cp <= 0x109f)) return false;
    if (cp >= 0xd800 && cp <= 0xdfff) return false;
    if (cp >= 0xfb1d && cp <= 0xfdff) return false;
    if (cp >= 0xfe70 && cp <= 0xfeff) return false;
  }
  return true;
}

export interface UsedTxt2Font {
  /** PostScript name recorded in Txt2 FontSet. */
  name: string;
  /** Exact font binary whose glyph IDs and metrics Txt2 was composed with. */
  bytes: Uint8Array;
  origin: 'document' | 'resolved';
}

export interface Txt2GenerationOptions {
  /** Resolve missing font binary bytes (e.g. from locally installed fonts) when UDD assets lack them. */
  resolveFontBytes?: (query: { family: string; postScriptName?: string; weight?: number }) => Promise<Uint8Array | undefined>;
  /**
   * When true and `resolveFontBytes` is given, prefer external font bytes whose PostScript
   * name matches the expected face over document-embedded font binaries. Useful with font
   * delivery packages so delivered full fonts match Txt2 glyph IDs and carry complete glyph sets.
   */
  preferResolvedFontBytes?: boolean;
  /** Reports each unique font binary actually used to compose Txt2 (once per binary). */
  onFontUsed?: (font: UsedTxt2Font) => void;
}

// Scope: explicit lines of horizontal point text. Rotation and translation belong
// to the TySh transform. All dimensions in the composition tree are local.
function compose(text: LayerTextData, face: PointFont, fontIndex: number, index: number) {
  const style = text.style!;
  const size = style.fontSize ?? 16;
  const tracking = style.tracking ?? 0;
  const leading = style.leading ?? size * 1.2;
  const justification = text.paragraphStyle?.justification ?? 'left';
  const justifications = ['left', 'right', 'center', 'justify-left', 'justify-right', 'justify-center', 'justify-all'];
  const align = justifications.indexOf(justification);
  if (align < 0 || !(size > 0 && size <= 1296) || !(leading > 0 && leading <= 5000) ||
      !Number.isInteger(tracking) || Math.abs(tracking) > 1000) {
    throw new Error('Unsupported point text style');
  }
  const color = style.fillColor ?? { r: 0, g: 0, b: 0 };
  if (!('r' in color)) throw new Error('Expected an RGB fill');
  const character: Dictionary = {
    0: fontIndex, 1: real(size), 2: !!style.fauxBold, 3: !!style.fauxItalic,
    4: style.leading === undefined, 5: real(style.leading ?? 0), 8: tracking,
    11: 0, 15: style.strikethrough ? 2 : 0, 16: style.underline ? 2 : 0,
    18: false, 53: paint(color.r, color.g, color.b), 91: fontIndex, 92: real(0)
  };
  const lines = text.text.split('\n');
  const top = -face.ascent * size;
  const bottom = face.descent * size;
  const innerTop = -face.innerAscent * size, innerBottom = face.innerDescent * size;
  const spacing = tracking * size / 1000;
  const space = face.glyph(32);
  const glyphLines: number[][] = [];
  let left = 0, right = 0, offset = 0;
  const composed = lines.map((line, row) => {
    // Each line includes one terminal CR, represented in the glyph list by space.
    // Empty lines are allowed (a paragraph of just CR); complex-shaping scripts are not.
    if (line.length > 8192 || !isComposableLine(line)) {
      throw new Error('Expected lines without complex-shaping scripts');
    }
    const ids: number[] = [];
    const positions = [0], markers: number[] = [], markerPositions: number[] = [];
    let pen = 0;
    for (let i = 0; i < line.length; i++) {
      const glyph = face.glyph(line.charCodeAt(i));
      ids.push(glyph.id);
      const step = glyph.advance * size + spacing;
      if (step <= 0) throw new Error('Non-positive glyph advance');
      // The separate /22 run places visible whitespace markers.
      if (line[i] === ' ') {
        markers.push(114);
        markerPositions.push(pen + (step - spaceMarker * size) / 2);
      }
      pen += step;
      positions.push(pen);
    }
    // Tracking affects the next origin but is excluded from the visible width.
    const width = line.length ? pen - spacing : 0;
    if (width < 0) throw new Error('Non-positive text advance');
    ids.push(space.id);
    const end = pen + space.advance * size + spacing;
    if (end <= pen) throw new Error('Non-positive terminal advance');
    positions.push(end);
    markers.push(row === lines.length - 1 ? 4 : 115);
    markerPositions.push(pen, end);
    glyphLines.push(ids);
    const x = align === 2 || align === 5 ? -width / 2 : align === 1 || align === 4 ? -width : 0;
    left = Math.min(left, x);
    right = Math.max(right, x + width);
    const y = row * leading;
    const glyph: Dictionary = {
      99: '/G', 1: coordinates(0, top, width, bottom),
      6: spacing ? { 0: [{ 3: real(spacing) }], 1: [ids.length] } : undefined,
      8: coordinates(x, y + top, x + width, y + bottom),
      9: coordinates(x, y + top, x + pen + paragraphMarker * size, y + bottom),
      11: true, 12: real(top), 13: real(bottom), 20: 0,
      21: { 0: ids, 1: coordinates(...positions), 2: coordinates(-top), 5: 1 },
      22: { 0: markers, 1: coordinates(...markerPositions), 2: coordinates(-top) },
      23: true, 24: 0, 25: real(innerTop), 26: real(innerBottom)
    };
    const span: Dictionary = {
      99: '/S', 0: x ? { 0: coordinates(x, 0) } : undefined,
      15: { 0: ids.length, 2: 0, 5: false, 6: 0 }, 20: offset, 6: [glyph]
    };
    offset += ids.length;
    return {
      99: '/L', 0: y ? { 0: coordinates(0, y) } : undefined, 1: coordinates(0, top, 0, bottom),
      10: y ? real(y) : undefined, 14: real(top), 15: real(bottom),
      16: real(innerTop), 17: real(innerBottom), 6: [span]
    };
  });
  const paragraphs = lines.map(line => ({
    0: { 0: { 0: '', 5: { 0: align, 9: false, 35: 0 }, 6: 0 } }, 1: line.length + 1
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
      2: [{ 99: '/PC', 5: 0, 6: [frame] }], 4: engineVersion, 5: 0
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
  psd: Psd, psb: boolean, document: UddDocument, store: AssetStore | undefined, targets: Map<Layer, UddTextNode>,
  options?: Txt2GenerationOptions
) {
  if (!store || !targets.size || targets.size > 2048) throw new Error('Expected font assets and 1–2048 text layers');
  const fonts: EngineFont[] = [{ name: 'AdobeInvisFont', type: 0, script: 0 }];
  const faces = new Map<string, ReturnType<typeof readPointFont>>();
  const reportedFaceKeys = new Set<string>();
  const editors: Dictionary[] = [];
  const expected: { text: LayerTextData; glyphLines: number[][]; weight?: number }[] = [];
  const replacements = new Map<Layer, LayerTextData>();
  let units = 0;
  let lines = 0;
  for (const [layer, node] of targets) {
    try {
      const source = layer.text!;
      const inputStyle = node.text.runs[0]?.style;
      const family = inputStyle?.fontFamily;
      if (source.styleRuns || node.transform?.matrix) {
        throw new Error('Rich text style runs and affine matrices are unsupported');
      }
      const asset = resolveFontAssetForStyle(inputStyle, document.assets.fonts);
      const queryWeight = inputStyle?.fontWeight ?? asset?.weight;
      let bytes: Uint8Array | undefined;
      let fromDocumentAsset = false;
      if (options?.preferResolvedFontBytes && options.resolveFontBytes) {
        const expectedPs = asset?.postScriptName ?? family;
        const external = await options.resolveFontBytes({
          family: family ?? '',
          ...(asset?.postScriptName ? { postScriptName: asset.postScriptName } : {}),
          ...(queryWeight !== undefined ? { weight: queryWeight } : {})
        });
        // Only substitute external bytes when they are the exact requested PostScript face,
        // so Txt2 glyph IDs match the binary that will also be shipped in the font package.
        if (external && (!expectedPs || readPointFont(external).name === expectedPs)) bytes = external;
      }
      if (!bytes && asset?.sha256 && store) {
        const found = await store.get(asset.sha256);
        if (found && sha256OfBytes(found.bytes) === asset.sha256) {
          bytes = found.bytes;
          fromDocumentAsset = true;
        }
      }
      if (!bytes && options?.resolveFontBytes && family) {
        bytes = await options.resolveFontBytes({
          family,
          ...(asset?.postScriptName ? { postScriptName: asset.postScriptName } : {}),
          ...(queryWeight !== undefined ? { weight: queryWeight } : {})
        });
      }
      if (!bytes) throw new Error('Missing font asset or system font file for ' + family);
      const faceKey = fromDocumentAsset && asset?.sha256 ? asset.sha256 : 'external:' + sha256OfBytes(bytes);
      let font = faces.get(faceKey);
      if (!font) {
        const parsed = readPointFont(bytes);
        if (fonts.some(f => f.name === parsed.name)) throw new Error('Ambiguous PostScript name ' + parsed.name);
        if (parsed.version && parsed.version.length > 1024) throw new Error('Excessive font version length');
        font = parsed;
        faces.set(faceKey, font);
      }
      const { name, version, type, script } = font;
      if (!reportedFaceKeys.has(faceKey)) {
        reportedFaceKeys.add(faceKey);
        options?.onFontUsed?.({ name, bytes, origin: fromDocumentAsset ? 'document' : 'resolved' });
      }
      // Only trust asset postScriptName against document-supplied font bytes; when bytes came
      // from an external/system font file, that font's own name table is authoritative.
      if (fromDocumentAsset && asset?.postScriptName && asset.postScriptName !== name) {
        throw new Error('Font PostScript name mismatch');
      }
      const face = font.instance(inputStyle?.fontWeight ?? asset?.weight);
      const weight = face.weight;
      let fontIndex = fonts.findIndex(f => f.name === name && f.weight === weight);
      if (fontIndex < 0) {
        fontIndex = fonts.length;
        fonts.push({ name, version, script, type, weight });
      }
      const content = source.text.replace(/\r\n?/g, '\n');
      units += content.length;
      lines += content.split('\n').length;
      if (units > 250000 || lines > 8192) throw new Error('Txt2 composition limit exceeded');
      const index = editors.length;
      const text: LayerTextData = {
        ...source, text: content, index, shapeType: 'point', orientation: 'horizontal',
        paragraphStyle: { ...source.paragraphStyle, autoHyphenate: false },
        style: { ...source.style, font: { name, script, type }, fontSize: source.style?.fontSize ?? 16,
          ...(weight !== undefined ? { fauxBold: false } : {}),
          tracking: source.style?.tracking ?? 0, ligatures: false, autoKerning: false, kerning: 0 }
      };
      const { editor, glyphLines, bounds } = compose(text, face, fontIndex, index);
      text.bounds = bounds;
      editors.push(editor);
      replacements.set(layer, text);
      expected.push({ text, glyphLines, weight });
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
    const { text, glyphLines, weight } = expected[order];
    if (report.version !== 13 || result.index !== order || result.text !== text.text ||
        result.styles[0].font !== text.style?.font?.name ||
        result.styles[0].designCoordinates?.[0] !== (weight === undefined ? undefined : weight / 65536) ||
        JSON.stringify(result.transform) !== JSON.stringify(text.transform) ||
        JSON.stringify(result.glyphLines) !== JSON.stringify(glyphLines)) {
      throw new Error('Generated text verification failed at ' + result.rawRef);
    }
  }
  const variableFonts = fonts.flatMap((f, index) => f.weight === undefined ? [] :
    [{ index, name: f.name, weight: f.weight / 65536 }]);
  return { bytes, variableFonts };
}
