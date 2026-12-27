import { readPsd, writePsdUint8Array, type Layer, type LayerTextData, type ParagraphStyle, type Psd } from 'ag-psd';
import { parseEngineData } from 'ag-psd/dist/engineData.js';
import { sha256OfBytes, sha256OfText } from '@canvas-gui/core/schema';
import { psdDocumentDigest, readPsdNativeOrigin } from './native-origin.js';
import { textPreviewSignature, type AssetStore, type UddDocument, type UddTextNode } from '@canvas-gui/document';
import { boundsOfLayer, ensureReaderHooks, normalizePixels, projectPsdText } from './importer.js';

// Numeric dictionaries in document EngineData (Txt2), distinct from per-layer TySh.
// Only interpret fields checked below. Keep the original bytes for all other fields.
interface CharacterStyle {
  0?: number; // FontSet index
  1?: number; // font size
  8?: number; // tracking, in thousandths of an em
}
interface Run {
  0: { 0: { 5?: number; 6?: CharacterStyle } };
  1: number;
}
interface LayoutNode {
  99: string;
  6?: LayoutNode[];
  10?: number;
  5?: number[];
  21?: { 0: number[]; 1?: number[]; 2?: number[]; 5?: number };
}
interface NativeLayout {
  98: { 0: number };
  0: {
    1: { 0: { 0: { 0: { 0: string; 4?: number[]; 5?: string } } }[] };
    5?: { 0: { 0: { 6?: CharacterStyle } }[] };
    8: { 0: unknown[] };
  };
  1: {
    1: {
      0: { 0: string; 5: { 0: Run[] }; 6: { 0: Run[] } };
      1: { 0: { 0: number }[]; 2: LayoutNode[] };
    }[];
    2?: CharacterStyle;
  };
}

function check(valid: unknown, message: string): asserts valid {
  if (!valid) throw new Error(message);
}

function textLayers(psd: Psd) {
  const entries = new Map<string, Layer>();
  function visit(layers: Layer[], prefix: string) {
    layers.forEach((layer, i) => {
      const ref = prefix + '/' + i;
      if (layer.text) entries.set(ref, layer);
      if (layer.children) visit(layer.children, ref + '/children');
    });
  }
  visit(psd.children ?? [], 'layers');
  return entries;
}

function glyphLines(roots: LayoutNode[], index: number) {
  const lines: number[][] = [];
  let frames = 0;
  function visit(node: LayoutNode, line?: number[]) {
    if (node[99] === '/F') {
      check(node[10] === index, 'Txt2 layout frame mismatch at ' + index);
      frames++;
    }
    if (node[99] === '/L') {
      line = [];
      lines.push(line);
    }
    if (node[99] === '/G') {
      const ids = node[21]?.[0] ?? node[5];
      check(line && Array.isArray(ids), 'Unknown Txt2 glyph layout at ' + index);
      const xs = node[21]?.[1], ys = node[21]?.[2];
      if (xs !== undefined || ys !== undefined) {
        // Photoshop uses direction 3 for vertical runs. The advancing axis
        // contains a final pen position, the other may be a shared baseline.
        const [advance, baseline] = node[21]?.[5] === 3 ? [ys, xs] : [xs, ys];
        check(Array.isArray(advance) && advance.length === ids.length + 1 && advance.every(Number.isFinite) &&
          Array.isArray(baseline) && (baseline.length === 1 || baseline.length === advance.length) &&
          baseline.every(Number.isFinite),
          'Invalid Txt2 glyph positions at ' + index);
      }
      for (const id of ids) {
        check(Number.isInteger(id) && id >= 0, 'Invalid Txt2 glyph at ' + index);
        line.push(id);
      }
      return;
    }
    if (Array.isArray(node[6])) for (const child of node[6]) visit(child, line);
  }
  for (const root of roots) visit(root);
  check(frames === 1 && lines.some(line => line.length), 'Incomplete Txt2 layout at ' + index);
  return lines;
}

interface StyleSpan {
  length: number;
  font: string;
  fontSize?: number;
  tracking?: number;
}

// TySh may split runs at kerning/color changes. Compare overlapping spans in UTF-16
// code units, excluding the extra terminal CR in Txt2.
function checkStyles(text: LayerTextData, runs: StyleSpan[]) {
  const styles = text.styleRuns?.length ? text.styleRuns : [{ length: text.text.length, style: text.style }];
  let offset = 0;
  let run = 0;
  let end = runs[0].length;
  for (const style of styles) {
    const font = style.style?.font?.name ?? text.style?.font?.name;
    const fontSize = style.style?.fontSize ?? text.style?.fontSize;
    const tracking = style.style?.tracking ?? text.style?.tracking;
    const limit = offset + style.length;
    check(Number.isInteger(style.length) && style.length > 0 && limit <= text.text.length, 'Invalid TySh run');
    while (offset < limit) {
      if (offset === end) {
        run++;
        check(run < runs.length, 'Incomplete Txt2 style runs');
        end += runs[run].length;
      }
      const native = runs[run];
      check(font === native.font, 'TySh/Txt2 font mismatch at ' + text.index);
      if (fontSize !== undefined) {
        check(native.fontSize !== undefined && Math.abs(fontSize - native.fontSize) < 1e-4,
          'TySh/Txt2 font size mismatch at ' + text.index);
      }
      if (tracking !== undefined) check(tracking === native.tracking, 'TySh/Txt2 tracking mismatch at ' + text.index);
      offset = Math.min(limit, end);
    }
  }
  check(offset === text.text.length, 'Incomplete TySh style runs');
}

/** Inspect an ag-psd document. Throws on missing, unsupported or inconsistent layout data. */
export function inspectPsdTextLayout(psd: Psd) {
  check(psd.engineData, 'Missing document Txt2');
  check(psd.engineData.length <= 64 * 1024 * 1024, 'Txt2 exceeds inspection limit');
  const binary = atob(psd.engineData);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  const raw: NativeLayout = parseEngineData(bytes, {
    totalMemoryLimit: 64 * 1024 * 1024,
    log: () => { throw new Error('Malformed Txt2'); }
  });
  const version = raw?.[98]?.[0];
  check(version === 7 || version === 13 || version === 14, 'Unsupported Txt2 version ' + version);
  check(Array.isArray(raw[0]?.[1]?.[0]) && raw[0]?.[8] && raw[1], 'Incomplete Txt2 resources');
  const fonts = raw[0][1][0].map(record => record[0][0][0]);
  const editors = raw[1][1];
  const frames = raw[0][8][0];
  const layers = textLayers(psd);
  check(layers.size > 0 && Array.isArray(editors) && Array.isArray(frames) && editors.length === layers.size &&
    frames.length === layers.size, 'Txt2 editor/frame count mismatch');
  const used = new Set<number>();
  const usedFrames = new Set<number>();
  const records = Array.from(layers, ([rawRef, layer]) => {
    const text = layer.text!;
    const index = text.index;
    check(index !== undefined && Number.isInteger(index) && editors[index] && !used.has(index),
      'Invalid or duplicate TextIndex at ' + rawRef);
    used.add(index);
    const { 0: editor, 1: layout } = editors[index];
    const content = editor[0];
    check(content === text.text.replace(/\r\n?|\n/g, '\r') + '\r', 'TySh/Txt2 text mismatch at ' + rawRef);
    // Photoshop 2026 can reorder editors on save while keeping the frame table
    // in its original order. TextIndex selects the editor, not its frame.
    const frameIndex = layout?.[0]?.[0]?.[0];
    check(Array.isArray(layout?.[0]) && layout[0].length === 1 && Number.isInteger(frameIndex) &&
      frames[frameIndex] && !usedFrames.has(frameIndex) && Array.isArray(layout[2]),
      'Invalid Txt2 frame at ' + rawRef);
    usedFrames.add(frameIndex);
    function checkedRuns(runs: Run[]) {
      check(Array.isArray(runs) && runs.every(r => Number.isInteger(r[1]) && r[1] > 0) &&
        runs.reduce((n, r) => n + r[1], 0) === content.length, 'Invalid Txt2 run lengths at ' + rawRef);
      return runs;
    }
    const paragraphs = checkedRuns(editor[5][0]).map(run => run[1]);
    const styles = checkedRuns(editor[6][0]).map(run => {
      const style = run[0][0];
      const base = style[5] === undefined ? undefined : raw[0][5]?.[0][style[5]];
      check(style[5] === undefined || (Number.isInteger(style[5]) && base), 'Unknown Txt2 style at ' + rawRef);
      const property = (key: keyof CharacterStyle) => style[6]?.[key] ?? base?.[0][6]?.[key] ?? raw[1][2]?.[key];
      const fontId = property(0);
      const font = fontId === undefined ? undefined : fonts[fontId];
      check(Number.isInteger(fontId) && typeof font === 'string' && font.length, 'Unknown Txt2 font at ' + rawRef);
      const fontSize = property(1);
      const tracking = property(8);
      check(fontSize === undefined || (Number.isFinite(fontSize) && fontSize > 0), 'Invalid Txt2 font size');
      check(tracking === undefined || Number.isFinite(tracking), 'Invalid Txt2 tracking');
      const axes = raw[0][1][0][fontId!][0][0][4];
      if (axes !== undefined) {
        check(Array.isArray(axes) && axes.every(v => Number.isInteger(v) && v >= -2147483648 && v <= 2147483647),
          'Invalid Txt2 design coordinates at ' + rawRef);
      }
      return { length: run[1], font, fontSize, tracking,
        ...(axes ? { designCoordinates: axes.map(v => v / 65536) } : {}) };
    });
    checkStyles(text, styles);
    const transform = text.transform;
    check(transform?.length === 6 && transform.every(Number.isFinite), 'Invalid TySh transform at ' + rawRef);
    return { rawRef, nativeId: layer.id, name: layer.name, index, frameIndex, text: text.text, transform,
      paragraphs, styles, glyphLines: glyphLines(layout[2], frameIndex) };
  });
  const fontInfo = raw[0][1][0].map(record => {
    const face = record[0][0];
    return { name: face[0], version: typeof face[5] === 'string' ? face[5] : undefined,
      axes: Array.isArray(face[4]) ? face[4].map(v => v / 65536) : undefined };
  });
  return { version, fonts, fontInfo, layers: records };
}

// ag-psd writes the complete paragraph defaults into TySh, while Photoshop files may
// omit fields whose values equal the same defaults. Treat omitted defaults as equal.
const defaultParagraphStyle: ParagraphStyle = {
  justification: 'left',
  firstLineIndent: 0,
  startIndent: 0,
  endIndent: 0,
  spaceBefore: 0,
  spaceAfter: 0,
  autoHyphenate: true,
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

function fillParagraphStyle(style: ParagraphStyle | undefined): ParagraphStyle | undefined {
  return style === undefined ? undefined : { ...defaultParagraphStyle, ...style };
}

function normalizeTextForCompare(text: LayerTextData): LayerTextData {
  return {
    ...text,
    ...(text.paragraphStyle !== undefined ? { paragraphStyle: fillParagraphStyle(text.paragraphStyle) } : {}),
    ...(Array.isArray(text.paragraphStyleRuns)
      ? {
          paragraphStyleRuns: text.paragraphStyleRuns.map((run) => ({
            ...run,
            style: fillParagraphStyle(run.style) ?? {}
          }))
        }
      : {})
  };
}

function readLayoutDocument(bytes: Uint8Array, includePixels = false) {
  if (includePixels) ensureReaderHooks();
  return readPsd(bytes, {
    useImageData: true, skipLayerImageData: !includePixels, skipCompositeImageData: true, skipThumbnail: true,
    skipLinkedFilesData: true, totalMemoryLimit: 512 * 1024 * 1024
  });
}

// A Sketch round-trip can carry a text-only PSD with a 1x1 canvas. Do not
// include source pixels, layer names, masks, history or linked files.
export async function createTextLayoutCache(document: UddDocument, store?: AssetStore) {
  const origin = readPsdNativeOrigin(document);
  if (!origin || !store || document.source.format !== 'psd' || psdDocumentDigest(document) !== origin.documentDigest) return;
  const bytes = (await store.get(document.source.originalRef))?.bytes;
  if (!bytes || sha256OfBytes(bytes) !== origin.sourceSha256) return;
  try {
    const original = readLayoutDocument(bytes);
    if (!original.engineData || original.engineData.length > 12 * 1024 * 1024) return;
    const report = inspectPsdTextLayout(original);
    const layers = [...textLayers(original).values()];
    if (layers.length > 2048 || layers.some(l => l.text?.substitutesUsed || !l.id)) return;
    const resolutionInfo = original.imageResources?.resolutionInfo;
    const cache = writePsdUint8Array({
      width: 1, height: 1, engineData: original.engineData,
      ...(resolutionInfo ? { imageResources: { resolutionInfo } } : {}),
      children: layers.map(({ id, text }) => ({ id, name: 'Type', text }))
    }, { generateThumbnail: false });
    if (cache.length > 16 * 1024 * 1024) return;
    const written = inspectPsdTextLayout(readLayoutDocument(cache));
    const key = (layout: typeof report) => JSON.stringify(layout.layers.map(({ rawRef, name, ...l }) => l));
    if (key(written) === key(report)) return cache;
  } catch {
    // Inconsistent or unsupported layouts use editable Sketch text and previews.
  }
}

export async function writeWithSketchLayout(
  psd: Psd, psb: boolean, document: UddDocument, store: AssetStore | undefined, targets: Map<Layer, UddTextNode>
) {
  const cache = document.extensions?.psdTextCache as { sha?: string; projection?: string } | undefined;
  check(document.source.format === 'sketch' && cache && typeof cache.sha === 'string' &&
    cache.projection === sha256OfText(JSON.stringify([document.pages, document.assets.images])), 'Sketch text layout changed');
  const bytes = (await store?.get(cache.sha))?.bytes;
  check(bytes && bytes.length <= 16 * 1024 * 1024 && sha256OfBytes(bytes) === cache.sha, 'Missing Sketch text layout');
  const original = readLayoutDocument(bytes);
  check(original.width === 1 && original.height === 1 && original.children?.length === targets.size,
    'Inconsistent Sketch text layout');
  inspectPsdTextLayout(original);
  const bindings = new Map<Layer, Layer>();
  for (const [target, node] of targets) {
    const native = original.children[bindings.size];
    check(native?.text && !native.text.substitutesUsed && !native.children &&
      native.text.text === target.text?.text && target.imageData && node.text.preview &&
      node.text.preview.signature === textPreviewSignature(node.text.runs, node.frame, node.transform?.rotation),
      'Sketch text or preview mismatch on ' + node.id);
    bindings.set(target, { ...target, text: native.text });
  }
  return writeBoundLayout(psd, psb, original, bindings);
}

export async function writeWithNativeLayout(
  psd: Psd, psb: boolean, document: UddDocument, store: AssetStore | undefined, targets: Map<Layer, UddTextNode>
) {
  const source = document.source;
  check(source?.format === 'psd' && source.originalRef, 'Requires an original PSD');
  const bytes = (await store?.get(source.originalRef))?.bytes;
  check(bytes && sha256OfBytes(bytes) === source.sha256, 'Missing or altered source PSD');
  const original = readLayoutDocument(bytes, true);
  check(original.bitsPerChannel === psd.bitsPerChannel && original.colorMode === psd.colorMode,
    'Text color mode or bit depth changed');
  check(original.width === psd.width && original.height === psd.height, 'Canvas dimensions changed');
  inspectPsdTextLayout(original);
  const remaining = textLayers(original);
  check(remaining.size === targets.size, 'Text layer count changed');
  const ids = new Set<number>();
  const bindings = new Map<Layer, Layer>();
  for (const [target, node] of targets) {
    const ref = node.source;
    check(ref?.format === 'psd' && ref.rawRef && !ref.dirty, 'Missing or edited source on ' + node.id);
    const layer = remaining.get(ref.rawRef);
    check(layer?.text && layer.id !== undefined && !ids.has(layer.id) && String(layer.id) === ref.nativeId,
      'Ambiguous source text layer on ' + node.id);
    remaining.delete(ref.rawRef);
    ids.add(layer.id);
    const text = layer.text;
    check(!text.substitutesUsed, 'TySh substitutesUsed for ' + text.style?.font?.name + ' at ' + ref.rawRef);
    // The original TySh and Txt2 are copied together. Checking the full UDD
    // projection below covers every run, including mixed fonts without a
    // common base font. Never infer advanced layout from a plain point layer.
    const [a, b] = text.transform!;
    const angle = Math.atan2(b, a) * 180 / Math.PI;
    const { runs, textFrame } = projectPsdText(layer);
    const signature = textPreviewSignature(runs, textFrame, Math.abs(angle) > 1e-4 ? angle : 0);
    check(!node.transform?.matrix && textPreviewSignature(node.text.runs, node.frame, node.transform?.rotation) === signature,
      'Text or transform changed on ' + node.id);
    const bounds = boundsOfLayer(layer);
    if ((!bounds.width || !bounds.height) && !layer.imageData?.data.length) {
      // Only a source with no bitmap can round-trip without a preview. Never
      // use this path to accept deletion or replacement of an existing one.
      check(!node.text.preview && !target.imageData, 'Unexpected preview on ' + node.id);
      bindings.set(target, layer);
      continue;
    }
    check(target.imageData && node.text.preview?.signature === signature &&
      target.left === layer.left && target.top === layer.top && target.right === layer.right && target.bottom === layer.bottom,
      'Text, transform or preview changed on ' + node.id);
    const pixels = layer.imageData && normalizePixels(layer.imageData);
    const preview = target.imageData.data;
    check(pixels && pixels.length === preview.length, 'Missing source preview on ' + node.id);
    for (let i = 0; i < preview.length; i++) {
      if (pixels[i] !== preview[i]) throw new Error('Preview pixels changed on ' + node.id);
    }
    bindings.set(target, layer);
  }
  return writeBoundLayout(psd, psb, original, bindings);
}

function writeBoundLayout(psd: Psd, psb: boolean, original: Psd, bindings: Map<Layer, Layer>) {
  function copy(target: Layer): Layer {
    const sourceLayer = bindings.get(target);
    if (sourceLayer) return {
      ...target, text: sourceLayer.text, id: sourceLayer.id,
      left: sourceLayer.left, top: sourceLayer.top, right: sourceLayer.right, bottom: sourceLayer.bottom
    };
    return target.children ? { ...target, children: target.children.map(copy) } : { ...target };
  }
  const resolutionInfo = original.imageResources?.resolutionInfo;
  const candidate: Psd = {
    ...psd, children: psd.children?.map(copy), engineData: original.engineData,
    ...(resolutionInfo ? { imageResources: { ...psd.imageResources, resolutionInfo } } : {})
  };
  const expected = textLayers(candidate);
  check(expected.size === bindings.size, 'Unexpected output text layers');
  const output = writePsdUint8Array(candidate, { generateThumbnail: false, psb });
  const written = readLayoutDocument(output);
  const actual = textLayers(written);
  check(written.engineData === original.engineData && actual.size === expected.size, 'Txt2 round-trip failed');
  for (const [ref, layer] of expected) {
    const result = actual.get(ref);
    check(result && result.id === layer.id && result.text && layer.text, 'TySh layer mismatch at ' + ref);
    const expectedText = normalizeTextForCompare(layer.text);
    const actualText = normalizeTextForCompare(result.text);
    if (JSON.stringify(actualText) !== JSON.stringify(expectedText)) {
      const keys = new Set([...Object.keys(expectedText), ...Object.keys(actualText)] as (keyof LayerTextData)[]);
      const fields = [...keys].filter(k => JSON.stringify(expectedText[k]) !== JSON.stringify(actualText[k]));
      throw new Error('TySh round-trip failed at ' + ref + ' (' + (fields.join(', ') || 'field order') + ')');
    }
  }
  return output;
}
