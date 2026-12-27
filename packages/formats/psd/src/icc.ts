import { readPsd, writePsdUint8Array, type Color, type Layer } from 'ag-psd';
import { ensureReaderHooks } from './importer.js';
import { openIcc, type IccEngine, type IccOptions } from './icc-engine.js';
import { ditherPixels, inkRounding, layerAppearance } from './icc-appearance.js';
import { encoded, merged, samples, setMerged } from './icc-channels.js';

function ink(engine: IccEngine, values: number[]) {
  const converted = engine.convert(Uint16Array.from(values, v => Math.round(Math.max(0, Math.min(1, v)) * 65535)));
  return Array.from(converted, v => v / 65535);
}

function color(engine: IccEngine, value: Color): Color {
  const src = 'r' in value ? [value.r, value.g, value.b] :
    'c' in value ? [value.c, value.m, value.y, value.k] : undefined;
  if (!src || src.length !== engine.from) return value;
  const [a, b, c, d] = ink(engine, src.map(v => v / 255)).map(v => v * 255);
  return engine.to === 3 ? { r: a, g: b, b: c } : { c: a, m: b, y: c, k: d };
}

// Change only paint dictionaries outside literal strings. Preserve encoded
// UTF-16, run lengths, glyph positions and Photoshop's typed real numbers.
function paints(data: string, engine: IccEngine) {
  const paint = /\/SimplePaint\s+\/0\s*<<\s*\/0\s+([12])\s+\/1\s*\[([.\d\s+-]+)\]/g;
  function replace(part: string) {
    return part.replace(paint, (source, type, raw: string) => {
      if (Number(type) + 2 !== engine.from) return source;
      const [alpha, ...components] = raw.trim().split(/\s+/).map(Number);
      if (components.length !== engine.from || ![alpha, ...components].every(Number.isFinite))
        throw Error('Invalid Txt2 color');
      const channels = [alpha, ...ink(engine, components)].map(v => v.toFixed(6));
      return '/SimplePaint /0 << /0 ' + (engine.to - 2) + ' /1 [ ' + channels.join(' ') + ' ]';
    });
  }
  const bytes = atob(data);
  let start = 0, result = '';
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== '(') continue;
    result += replace(bytes.slice(start, i));
    start = i;
    while (++i < bytes.length && bytes[i] !== ')') if (bytes[i] === '\\') i++;
    if (i === bytes.length) throw Error('Unterminated Txt2 string');
    result += bytes.slice(start, i + 1);
    start = i + 1;
  }
  return btoa(result + replace(bytes.slice(start)));
}

export async function transformPsd(input: Uint8Array, options: IccOptions) {
  ensureReaderHooks();
  const doc = readPsd(input, { useRawData: true, skipThumbnail: true, skipLayerImageData: !!options.flatten,
    totalMemoryLimit: 512 * 1024 * 1024 });
  const profile = doc.imageResources?.iccProfile;
  if (!profile) throw Error('An embedded source ICC profile is required');
  if (doc.width * doc.height > 32000000) throw Error('ICC canvas exceeds 32 MP');
  const engine = await openIcc(profile, doc.colorMode!, doc.bitsPerChannel!, options);
  try {
    const { from, to } = engine;
    const composite = merged(doc);
    if (options.refineInks && (options.dither || from !== 3 || to !== 4 || doc.bitsPerChannel !== 8))
      throw Error('Ink refinement requires RGB8 to CMYK8 without dithering');
    const preview = options.dither ? ditherPixels(engine, composite, doc.width) : engine.convert(composite);
    const compensate = options.compensateBlends || options.compensateTextEdges;
    if (compensate && (options.flatten || from !== 3 || doc.bitsPerChannel !== 8))
      throw Error('Edge correction requires a layered RGB8 source');
    const refine = options.refineInks ? inkRounding(engine) : undefined;
    refine?.(composite, preview);
    const edges = compensate ? layerAppearance(engine, doc.width, doc.height, !!options.compensateBlends) : undefined;
    const psb = input[5] === 2;
    let textLayers = 0, convertedLayers = 0;
    function convert(layer: Layer) {
      if (layer.placedLayer || layer.adjustment || layer.vectorFill || layer.vectorStroke || layer.effects)
        throw Error('Unsupported color-bearing layer: ' + layer.name + '. Use a flattened proof.');
      if (layer.children) {
        if (edges) throw Error('Edge correction does not support layer groups');
        layer.children.forEach(convert);
        return;
      }
      const width = (layer.right ?? 0) - (layer.left ?? 0), height = (layer.bottom ?? 0) - (layer.top ?? 0);
      const raw = layer.rawData;
      if (width && height) {
        if (!raw) throw Error('Missing native pixel data: ' + layer.name);
        const pixels = samples(raw, width, height);
        const output = options.dither ? ditherPixels(engine, pixels, width, layer.left, layer.top) : engine.convert(pixels);
        refine?.(pixels, output);
        edges?.(layer, pixels, output);
        layer.rawData = encoded(raw, output, to);
        convertedLayers++;
      } else delete layer.rawData;
      if (layer.text) {
        textLayers++;
        for (const style of [layer.text.style, ...(layer.text.styleRuns ?? []).map(r => r.style)]) {
          if (style?.fillColor) style.fillColor = color(engine, style.fillColor);
          if (style?.strokeColor) style.strokeColor = color(engine, style.strokeColor);
        }
      }
    }
    if (!options.flatten) {
      doc.children?.forEach(convert);
      if (doc.engineData) doc.engineData = paints(doc.engineData, engine);
    }
    const bytes = writePsdUint8Array({
      width: doc.width, height: doc.height, bitsPerChannel: doc.bitsPerChannel, colorMode: to, channels: to,
      children: options.flatten || !doc.children?.length ? [{
        name: 'Proof', id: 1, top: 0, left: 0, right: doc.width, bottom: doc.height,
        rawData: encoded({ colorMode: to, bitsPerChannel: doc.bitsPerChannel!, large: psb, channels: [] }, preview, to)
      }] : doc.children, engineData: options.flatten ? undefined : doc.engineData,
      imageResources: { ...doc.imageResources, iccProfile: options.destination }
    }, { generateThumbnail: false, psb });
    return { bytes: setMerged(bytes, preview, to, psb), from, to, textLayers, convertedLayers };
  } finally {
    engine.close();
  }
}
