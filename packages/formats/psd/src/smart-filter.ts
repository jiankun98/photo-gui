import { getFilterEffectsMaskExtraImageData, getFilterEffectsMaskImageData, getLayerImageData,
  getLayerMaskImageData, getLayerRealMaskImageData, type Filter, type FilterEffectsMask, type Layer,
  type PixelData, type Psd } from 'ag-psd';
import { BLENDS, boxFilter, feather } from './native-rebuild.js';

function peak(image: PixelData) {
  return image.data instanceof Float32Array ? 1 : image.data instanceof Uint16Array ? 65535 : 255;
}

export function filterRecord(doc: Psd, layer: Layer) {
  const placed = layer.placedLayer;
  if (!placed?.filter) return;
  const matches = [...(doc.filterEffectsMasks ?? []), ...(layer.filterEffectsMasks ?? [])]
    .filter(m => m.id === placed.placed);
  if (matches.length > 1) throw Error('Duplicate smart filter cache');
  return matches[0];
}

export function maskPixels(cache: FilterEffectsMask) {
  const m = cache.extra;
  if (!m || !(m.right > m.left && m.bottom > m.top) ||
      (m.right - m.left) * (m.bottom - m.top) > 16000000) throw Error('Invalid filter mask dimensions');
  const mask = getFilterEffectsMaskExtraImageData(cache);
  if (!mask) throw Error('Missing filter mask samples');
  return mask;
}

// Photoshop's layer planes store the complete, unmasked filter result.
// FEid contains the original pixels and a separate mask in document space.
// Interpolate only for the merged preview, once after the entire stack.
export function maskedPreview(doc: Psd, layer: Layer): Layer {
  if (layer.children) return { ...layer, children: layer.children.map(l => maskedPreview(doc, l)) };
  const stack = layer.placedLayer?.filter;
  if (!stack?.enabled || !stack.maskEnabled) return layer;
  const cache = filterRecord(doc, layer);
  const m = cache?.extra;
  if (!cache || !m) {
    if (!stack.maskExtendWithWhite) throw Error('Missing smart filter mask');
    return layer;
  }
  if (cache.depth !== doc.bitsPerChannel || cache.left !== layer.left || cache.top !== layer.top ||
      cache.right !== layer.right || cache.bottom !== layer.bottom || cache.channels.length < 5 ||
      !cache.channels[0] || !cache.channels[1] || !cache.channels[2])
    throw Error('Unsupported smart filter cache bounds');
  const mask = maskPixels(cache), max = peak(mask);
  if (m.left <= cache.left && m.top <= cache.top && m.right >= cache.right && m.bottom >= cache.bottom &&
      mask.data.every(v => v === max)) return layer;
  const before = getFilterEffectsMaskImageData(cache), after = getLayerImageData(layer);
  if (!before || !after) throw Error('Missing smart filter pixels');
  const imageData = mix(before, after, i => {
    const x = cache.left + i % before.width - m.left;
    const y = cache.top + Math.floor(i / before.width) - m.top;
    return x >= 0 && x < mask.width && y >= 0 && y < mask.height
      ? mask.data[(y * mask.width + x) * 4] / max : Number(stack.maskExtendWithWhite);
  });
  return { ...layer, rawData: undefined, imageData,
    mask: layer.mask && { ...layer.mask, imageData: getLayerMaskImageData(layer) },
    realMask: layer.realMask && { ...layer.realMask, imageData: getLayerRealMaskImageData(layer) } };
}

function mix(original: PixelData, filtered: PixelData, weight: (i: number) => number, mode = 'normal'): PixelData {
  if (original.width !== filtered.width || original.height !== filtered.height || peak(original) !== peak(filtered))
    throw Error('Incompatible filter pixels');
  const a = original.data, b = filtered.data, data = a.slice();
  const scale = peak(original) / 255;
  const store = a instanceof Float32Array ? (x: number) => x : Math.round;
  for (let p = 0; p < a.length; p += 4) {
    const w = weight(p / 4);
    if (!Number.isFinite(w) || w < 0 || w > 1) throw Error('Invalid filter coverage');
    if (!w) continue;
    const base = (1-w) * a[p+3], top = w * b[p+3], alpha = base + top;
    const color = mode === 'normal' ? undefined : BLENDS[mode](b[p]/scale, b[p+1]/scale, b[p+2]/scale,
      a[p]/scale, a[p+1]/scale, a[p+2]/scale);
    for (let c = 0; c < 3; c++) {
      const v = color ? color[c] * scale : b[p+c];
      data[p+c] = alpha ? store((a[p+c] * base + v * top) / alpha) : 0;
    }
    data[p+3] = store(alpha);
  }
  return { ...original, data };
}

// filterFXList is serialized in application order, bottom to top in the UI.
export function filterCache(layer: Layer, image: PixelData): PixelData {
  const stack = layer.placedLayer?.filter;
  if (!stack?.enabled) return image;
  const list = stack.list.filter(f => f.enabled && f.opacity !== 0);
  if (list.length > 32 || list.length * image.width * image.height > 64000000)
    throw Error('Excessive smart filter stack');
  for (const f of list) {
    if (!Object.hasOwn(BLENDS, f.blendMode) || !(f.opacity > 0 && f.opacity <= 1))
      throw Error('Unsupported smart filter blending');
    const effect = applyFilter(image, f);
    image = f.blendMode === 'normal' && f.opacity === 1 ? effect :
      mix(image, effect, () => f.opacity, f.blendMode);
  }
  return image;
}

function applyFilter(image: PixelData, f: Filter): PixelData {
  const { width, height, data: src } = image;
  const data = src.slice(), max = peak(image);
  const store = max === 1 ? (v: number) => v : Math.round;
  if (f.type === 'invert') {
    for (let i = 0; i < data.length; i++) if (i % 4 !== 3)
      data[i] = store(max - src[i]);
  } else if (f.type === 'gaussian blur' || f.type === 'box blur') {
    const { units, value } = f.filter.radius;
    if (units !== 'Pixels' || !(value > 0 && value <= 1000)) throw Error('Invalid smart blur radius');
    const alpha = new Float32Array(width * height);
    for (const c of [3, 0, 1, 2]) {
      const sample = (x: number, y: number) => {
        const p = (y * width + x) * 4;
        return src[p + 3] / max * (c === 3 ? 1 : src[p + c]);
      };
      const blur = f.type === 'box blur' ? boxFilter(sample, width, height, Math.round(value)) :
        feather(sample, width, height, value, 3.5);
      for (let i = 0; i < alpha.length; i++) {
        const v = blur(i % width, Math.floor(i / width));
        if (c === 3) {
          alpha[i] = v;
          data[4 * i + c] = store(alpha[i] * max);
        } else data[4 * i + c] = alpha[i] ? store(v / alpha[i]) : 0;
      }
    }
  } else throw Error('Unsupported smart filter ' + f.type);
  return { width, height, data };
}
