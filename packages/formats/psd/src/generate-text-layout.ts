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
  if (/[\p{Mark}\p{Cf}]/u.test(line)) return false;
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
export interface Fragment {
  shaped?: import('./type-shaping.js').ShapedFont;
  length: number;
  style: NonNullable<LayerTextData['style']>;
  face: PointFont;
  fontIndex: number;
}

export function metrics({ style, fontIndex, face, length }: Fragment) {
  const size = style.fontSize ?? 16, tracking = style.tracking ?? 0;
  const leading = style.leading ?? size * 1.2;
  if (!(size > 0 && size <= 1296 && leading > 0 && leading <= 5000) ||
      !Number.isInteger(tracking) || Math.abs(tracking) > 1000) throw new Error('Unsupported point text style');
  const color = style.fillColor ?? { r: 0, g: 0, b: 0 };
  if (!('r' in color)) throw new Error('Expected an RGB fill');
  const character: Dictionary = {
    0: fontIndex, 1: real(size), 2: !!style.fauxBold, 3: !!style.fauxItalic,
    4: style.leading === undefined, 5: real(style.leading ?? 0), 8: tracking,
    11: 0, 15: style.strikethrough ? 2 : 0, 16: style.underline ? 2 : 0,
    18: false, 53: paint(color.r, color.g, color.b), 91: fontIndex, 92: real(0)
  };
  return { face, size, leading, spacing: tracking * size / 1000, character, length,
    top: -face.ascent * size, bottom: face.descent * size,
    innerTop: -face.innerAscent * size, innerBottom: face.innerDescent * size };
}

function compose(text: LayerTextData, fragments: Fragment[], index: number) {
  const justifications = ['left', 'right', 'center', 'justify-left', 'justify-right', 'justify-center', 'justify-all'];
  const align = justifications.indexOf(text.paragraphStyle?.justification ?? 'left');
  if (align < 0) throw new Error('Unsupported alignment');
  const lines = text.text.split('\n');
  const runs = fragments.map(metrics);
  // The final carriage return takes the last run's font. Internal CRs already
  // occupy one UTF-16 unit in the input and can themselves mark a style break.
  runs[runs.length - 1].length++;
  const glyphLines: number[][] = [];
  let left = 0, right = 0, offset = 0, y = 0, firstTop = 0, lastBottom = 0;
  let run = 0, runEnd = runs[0].length;
  const composed = lines.map((line, row) => {
    if (line.length > 8192 || !isComposableLine(line)) throw new Error('Expected lines without complex-shaping scripts');
    const kana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
    let kanaRun = kana.test(line.match(/\p{Letter}/u)?.[0] ?? '');
    const pieces = [];
    const allIds: number[] = [];
    let width = 0, advance = 0;
    for (let start = 0; start <= line.length;) {
      if (offset + start === runEnd) runEnd += runs[++run].length;
      const style = runs[run];
      const { face, size, spacing } = style;
      const limit = Math.min(line.length + 1, runEnd - offset);
      const ids: number[] = [], positions = [0], markers: number[] = [], markerPositions: number[] = [];
      let pen = 0;
      for (let i = start; i < limit; i++) {
        const terminal = i === line.length;
        if (!terminal && /\p{Letter}/u.test(line[i])) kanaRun = kana.test(line[i]);
        const glyph = face.glyph(terminal ? 32 : line.charCodeAt(i), !kanaRun);
        ids.push(glyph.id);
        allIds.push(glyph.id);
        const step = glyph.advance * size + spacing;
        if (step <= 0) throw new Error('Non-positive glyph advance');
        if (terminal) {
          markers.push(row === lines.length - 1 ? 4 : 115);
          markerPositions.push(pen);
        } else {
          if (line[i] === ' ') {
            markers.push(114);
            markerPositions.push(pen + (step - spaceMarker * size) / 2);
          }
          width = advance + pen + step - spacing;
        }
        pen += step;
        positions.push(pen);
      }
      if (markers.length) markerPositions.push(pen);
      pieces.push({ style, start, ids, positions, markers, markerPositions, origin: advance });
      advance += pen;
      start = limit;
    }
    if (width < 0) throw new Error('Non-positive text advance');
    glyphLines.push(allIds);
    const x = align === 2 || align === 5 ? -width / 2 : align === 1 || align === 4 ? -width : 0;
    const top = Math.min(...pieces.map(p => p.style.top)), bottom = Math.max(...pieces.map(p => p.style.bottom));
    const innerTop = Math.min(...pieces.map(p => p.style.innerTop)), innerBottom = Math.max(...pieces.map(p => p.style.innerBottom));
    if (row) y += Math.max(...pieces.map(p => p.style.leading));
    else firstTop = top;
    lastBottom = y + bottom;
    left = Math.min(left, x);
    right = Math.max(right, x + width);
    const glyphs: Dictionary[] = pieces.map(({ style, start, ids, positions, markers, markerPositions, origin }, i) => {
      const last = i === pieces.length - 1;
      const edge = last ? width : origin + positions[positions.length - 1];
      const pen = origin + positions[positions.length - 2];
      return {
        99: '/G', 0: origin ? { 0: coordinates(origin, 0) } : undefined,
        1: coordinates(0, style.top, edge - origin, style.bottom),
        6: style.spacing ? { 0: [{ 3: real(style.spacing) }], 1: [ids.length] } : undefined,
        8: coordinates(x + origin, y + top, x + edge, y + bottom),
        9: last ? coordinates(x + origin, y + top, x + pen + paragraphMarker * style.size, y + bottom) : undefined,
        10: pieces.length > 1 ? { 0: [{ 0: start, 8: false, 9: 0, 10: 0 }], 1: [ids.length] } : undefined,
        11: last || undefined, 12: real(top), 13: real(bottom), 20: 0,
        21: { 0: ids, 1: coordinates(...positions), 2: coordinates(-top), 5: 1 },
        22: markers.length ? { 0: markers, 1: coordinates(...markerPositions), 2: coordinates(-top) } : undefined,
        23: last || undefined, 24: 0, 25: real(innerTop), 26: real(innerBottom)
      };
    });
    const span: Dictionary = {
      99: '/S', 0: x ? { 0: coordinates(x, 0) } : undefined,
      15: { 0: allIds.length, 2: 0, 5: false, 6: 0 }, 20: offset, 6: glyphs
    };
    offset += allIds.length;
    return {
      99: '/L', 0: y ? { 0: coordinates(0, y) } : undefined, 1: coordinates(0, top, 0, bottom),
      10: y ? real(y) : undefined, 14: real(top), 15: real(bottom),
      16: real(innerTop), 17: real(innerBottom), 6: [span]
    };
  });
  if (offset !== runEnd || run !== runs.length - 1) throw new Error('Style run coverage mismatch');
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
      6: { 0: runs.map(r => ({ 0: { 0: { 0: '', 5: 0, 6: r.character } }, 1: r.length })) },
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
  const bounds = { left: points(left), top: points(firstTop), right: points(right),
    bottom: points(lastBottom) };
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
  const verifiedAssets = new Map<string, Uint8Array>();
  const reportedFaceKeys = new Set<string>();
  const editors: Dictionary[] = [];
  const paths: (Dictionary | undefined)[] = [];
  const previews = new Map<Layer, Partial<Layer>>();
  const shapedFonts = new Map<string, import('./type-shaping.js').ShapedFont>();
  const expected: { text: LayerTextData; glyphLines: number[][]; fragments: Fragment[] }[] = [];
  const replacements = new Map<Layer, LayerTextData>();
  let units = 0;
  let lines = 0;
  for (const [layer, node] of targets) {
    try {
      const source = layer.text!;
      if (node.transform?.matrix) throw new Error('Unsupported affine transform');
      const rich = !!source.styleRuns;
      const runs = rich ? node.text.runs : [node.text.runs[0]];
      if (!runs.length || runs.length > 2048) throw new Error('Unsupported style run count');
      const fragments: Fragment[] = [];
      let content = '';
      for (const [i, run] of runs.entries()) {
        const inputStyle = run?.style;
        const family = inputStyle?.fontFamily;
        const part = (rich ? run.text : source.text).replace(/\r\n?/g, '\n');
        if (!part.length) continue;
        content += part;
        const originalStyle = source.styleRuns?.[i]?.style ?? source.style;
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
          bytes = verifiedAssets.get(asset.sha256);
          if (!bytes) {
            const found = await store.get(asset.sha256);
            if (found && sha256OfBytes(found.bytes) === asset.sha256) {
              bytes = found.bytes;
              verifiedAssets.set(asset.sha256, bytes);
            }
          }
          fromDocumentAsset = !!bytes;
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
        let shaped: Fragment['shaped'];
        if (node.text.layout) {
          const key = JSON.stringify([faceKey, queryWeight, inputStyle?.fontVariationSettings]);
          shaped = shapedFonts.get(key);
          if (!shaped) {
            const { createShapedFont } = await import('./type-shaping.js');
            shaped = createShapedFont(bytes, font, queryWeight, inputStyle?.fontVariationSettings);
            shapedFonts.set(key, shaped);
          }
        }
        const face = shaped?.metrics ?? font.instance(queryWeight, inputStyle?.fontVariationSettings);
        const fontName = shaped?.name ?? name;
        const weight = face.weight;
        let fontIndex = fonts.findIndex(f => f.name === fontName && JSON.stringify(f.design) === JSON.stringify(face.design));
        if (fontIndex < 0) {
          fontIndex = fonts.length;
          fonts.push({ name: fontName, version, script, type, weight, design: face.design });
        }
        const style = { ...originalStyle, font: { name: fontName, script, type }, fontSize: originalStyle?.fontSize ?? 16,
          fauxBold: weight === undefined && !!originalStyle?.fauxBold, fauxItalic: !!originalStyle?.fauxItalic,
          underline: !!originalStyle?.underline, strikethrough: !!originalStyle?.strikethrough,
          tracking: originalStyle?.tracking ?? 0, ligatures: false, autoKerning: false, kerning: 0 };
        if (shaped) { style.ligatures = true; style.autoKerning = true; }
        fragments.push({ style, face, shaped, fontIndex, length: part.length });
      }
      if (!fragments.length || content !== source.text.replace(/\r\n?/g, '\n')) throw new Error('Invalid text run boundaries');
      units += content.length;
      lines += content.split('\n').length;
      if (units > 250000 || lines > 8192) throw new Error('Txt2 composition limit exceeded');
      const index = editors.length;
      const text: LayerTextData = {
        ...source, text: content, index, shapeType: 'point', orientation: 'horizontal',
        paragraphStyle: { ...source.paragraphStyle, autoHyphenate: false },
        style: rich ? {} : fragments[0].style,
        styleRuns: rich ? fragments.map(({ length, style }) => ({ length, style })) : undefined
      };
      let composition;
      if (node.text.layout) {
        const { composeShaped } = await import('./type-shaping.js');
        const result = composeShaped(text, fragments, index, node.text.layout);
        paths[index] = result.path;
        previews.set(layer, result.preview);
        composition = result;
      } else composition = compose(text, fragments, index);
      const { editor, glyphLines, bounds } = composition;
      text.bounds = bounds;
      editors.push(editor);
      replacements.set(layer, text);
      expected.push({ text, glyphLines, fragments });
    } catch (error) {
      throw new Error(node.id + ': ' + (error instanceof Error ? error.message : String(error)));
    }
  }
  function copy(layer: Layer): Layer {
    const text = replacements.get(layer);
    if (text) return { ...layer, ...previews.get(layer), text };
    return layer.children ? { ...layer, children: layer.children.map(copy) } : { ...layer };
  }
  const engineData = encodePointEngine(fonts, editors, paths);
  const candidate = { ...psd, children: psd.children?.map(copy), engineData };
  if (previews.size) {
    const { composeLayersRgba } = await import('./native-rebuild.js');
    const { width, height } = psd;
    candidate.imageData = { width, height, data: composeLayersRgba(candidate.children ?? [], width, height) };
  }
  const bytes = writePsdUint8Array(candidate, { generateThumbnail: false, psb });
  const written = readPsd(bytes, {
    skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true,
    skipLinkedFilesData: true, totalMemoryLimit: 512 * 1024 * 1024
  });
  if (written.engineData !== engineData) throw new Error('Generated Txt2 changed during write');
  const report = inspectPsdTextLayout(written);
  for (const [order, result] of report.layers.entries()) {
    const { text, glyphLines, fragments } = expected[order];
    if (report.version !== 13 || result.index !== order || result.text !== text.text ||
        result.styles.length !== fragments.length ||
        fragments.some(({ style, face, length }, i) => result.styles[i].font !== style.font?.name ||
          result.styles[i].length !== length + Number(i === fragments.length - 1) ||
          JSON.stringify(result.styles[i].designCoordinates) !== JSON.stringify(face.design?.map(v => v / 65536))) ||
        JSON.stringify(result.transform) !== JSON.stringify(text.transform) ||
        JSON.stringify(result.glyphLines) !== JSON.stringify(glyphLines)) {
      throw new Error('Generated text verification failed at ' + result.rawRef);
    }
  }
  const variableFonts = fonts.flatMap((f, index) => f.weight === undefined ? [] :
    [{ index, name: f.name, weight: f.weight / 65536 }]);
  return { bytes, variableFonts };
}
