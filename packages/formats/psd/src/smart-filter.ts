import { getFilterEffectsMaskExtraImageData, type FilterEffectsMask, type Layer, type PixelData } from 'ag-psd';
import { boxFilter, feather } from './native-rebuild.js';

// The descriptor remains editable. Refresh the native cache without mutating
// the shared embedded artwork, including when different instances use filters.
export function filterCache(layer: Layer, image: PixelData, cache?: FilterEffectsMask): PixelData {
  const stack = layer.placedLayer?.filter;
  if (!stack?.enabled) return image;
  const list = stack.list.filter(f => f.enabled && f.opacity !== 0);
  if (!list.length) return image;
  if (list.length > 1 || layer.filterEffectsMasks?.length || (stack.maskEnabled && !stack.maskExtendWithWhite))
    throw Error('Unsupported smart filter stack or custom filter mask');
  const f = list[0];
  if (f.blendMode !== 'normal' || !(f.opacity > 0 && f.opacity <= 1))
    throw Error('Unsupported smart filter blending');
  const { width, height, data: src } = image;
  const data = src.slice();
  const max = src instanceof Float32Array ? 1 : src instanceof Uint16Array ? 65535 : 255;
  if (stack.maskEnabled && cache?.extra) {
    const m = cache.extra;
    if (m.left !== layer.left || m.top !== layer.top || m.right !== layer.right || m.bottom !== layer.bottom ||
        !getFilterEffectsMaskExtraImageData(cache)?.data.every(v => v === max))
      throw Error('Unsupported custom smart filter mask');
  }
  const store = max === 1 ? (v: number) => v : Math.round;
  if (f.type === 'invert') {
    for (let i = 0; i < data.length; i++) if (i % 4 !== 3)
      data[i] = store(src[i] + f.opacity * (max - 2 * src[i]));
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
        const v = f.opacity * blur(i % width, Math.floor(i / width));
        const original = (1 - f.opacity) * src[4 * i + 3] / max;
        if (c === 3) {
          alpha[i] = original + v;
          data[4 * i + c] = store(alpha[i] * max);
        } else data[4 * i + c] = alpha[i] ? store((original * src[4 * i + c] + v) / alpha[i]) : 0;
      }
    }
  } else throw Error('Unsupported smart filter ' + f.type);
  return { width, height, data };
}
