/**
 * Rebuild-path preservation helpers: original bit depth / color mode / image
 * resources / color mode data and a composite computed from exported layers.
 */

import { getLayerImageData, getLayerMaskImageData, getLayerRealMaskImageData, readPsd, type Layer } from 'ag-psd';
import { vectorCoverage } from './vector-coverage.js';
import type { UddDocument } from '@canvas-gui/document';
import { collectPsdLayerState, type PsdNativeOrigin } from './native-origin.js';

// PackBits uses a big-endian byte count for each scanline. Only the table
// changes width between PSD and PSB. Keep the compressed payload verbatim.
export function nativeChannels(layer: Layer, raw: NonNullable<Layer['rawData']>, psb: boolean) {
  if (raw.large === psb) return raw;
  const from = raw.large ? 4 : 2, to = psb ? 4 : 2;
  const channels = [];
  for (const channel of raw.channels) {
    const { id, data } = channel;
    if (channel.compression !== 1 || !data?.length) {
      channels.push(channel);
      continue;
    }
    const box = id === -2 ? layer.mask : id === -3 ? layer.realMask : layer;
    if (box?.bottom === undefined || box.top === undefined) return;
    const rows = box.bottom - box.top;
    if (rows <= 0 || rows * from > data.length) return;
    const input = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const output = new Uint8Array(data.length + rows * (to - from));
    const view = new DataView(output.buffer);
    let total = rows * from;
    for (let i = 0; i < rows; i++) {
      const length = raw.large ? input.getUint32(i * from) : input.getUint16(i * from);
      if (!psb && length > 65535) return;
      if (psb) view.setUint32(i * to, length);
      else view.setUint16(i * to, length);
      total += length;
    }
    if (total !== data.length) return;
    output.set(data.subarray(rows * from), rows * to);
    channels.push({ ...channel, data: output });
  }
  return { ...raw, large: psb, channels };
}

// Preserve the encoded channel planes before the writer can round them through
// RGBA8 or apply its device-CMYK approximation. Never reuse a duplicate binding.
export function restoreLayerChannels(
  bytes: Uint8Array, document: UddDocument, origin: PsdNativeOrigin, refs: Map<Layer, string | undefined>, psb: boolean
): Set<string> {
  const state = collectPsdLayerState(document);
  const seen = new Set<string>(), duplicate = new Set<string>();
  for (const ref of state.order) {
    if (seen.has(ref)) duplicate.add(ref);
    seen.add(ref);
  }
  const source = readPsd(bytes, {
    useRawData: true, skipCompositeImageData: true, skipThumbnail: true, skipLinkedFilesData: true,
    totalMemoryLimit: 512 * 1024 * 1024
  });
  const layers = new Map<string, Layer>();
  function visit(list: Layer[], prefix: string) {
    list.forEach((layer, i) => {
      const ref = prefix + '/' + i;
      layers.set(ref, layer);
      if (layer.children) visit(layer.children, ref + '/children');
    });
  }
  visit(source.children ?? [], 'layers');
  const restored = new Set<string>();
  for (const [target, ref] of refs) {
    if (!ref || duplicate.has(ref) || !state.digests[ref]) continue;
    const samePixels = state.pixelDigests[ref] && state.pixelDigests[ref] === origin.pixelDigests?.[ref];
    if (!samePixels && state.digests[ref] !== origin.layerDigests?.[ref]) continue;
    const layer = layers.get(ref), raw = layer?.rawData;
    if (layer?.children && target.children && layer.id === target.id && raw) {
      const converted = nativeChannels(layer, raw, psb);
      if (converted) {
        target.rawData = converted;
        target.mask = layer.mask;
        target.clipping = layer.clipping;
        target.effects = layer.effects;
      }
      continue;
    }
    if (!layer || !raw || !target.imageData || layer.children || !layer.id || layer.id !== target.id ||
        layer.left !== target.left || layer.top !== target.top || layer.right !== target.right ||
        layer.bottom !== target.bottom || raw.colorMode !== origin.header.colorMode ||
        raw.bitsPerChannel !== origin.header.bitsPerChannel) continue;
    const converted = nativeChannels(layer, raw, psb);
    if (!converted) continue;
    if (layer.placedLayer || layer.adjustment || layer.vectorMask || layer.vectorFill) continue;
    target.rawData = converted;
    target.mask = layer.mask;
    target.realMask = layer.realMask;
    target.effects = layer.effects;
    target.clipping = layer.clipping;
    restored.add(state.nodes[ref].id);
  }
  return restored;
}

export interface OriginalRebuildMeta {
  bitsPerChannel: number;
  colorMode: number;
  imageResources: Record<string, unknown>;
  /** Section bytes including the 4-byte length prefix. */
  colorModeDataSection: Uint8Array;
  colorModeDataLength: number;
}

const WRITABLE_LAYERED_BITS: Record<number, number[]> = {
  1: [8, 16, 32], // Grayscale
  3: [8, 16, 32], // RGB
  4: [8, 16] // CMYK
};

export function supportsLayeredModeBits(colorMode: number, bitsPerChannel: number): boolean {
  return WRITABLE_LAYERED_BITS[colorMode]?.includes(bitsPerChannel) ?? false;
}

export function readOriginalRebuildMeta(bytes: Uint8Array): OriginalRebuildMeta | undefined {
  try {
    if (bytes.byteLength < 30) return undefined;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const colorLength = view.getUint32(26, false);
    if (26 + 4 + colorLength > bytes.byteLength) return undefined;
    const psd = readPsd(bytes, {
      skipLayerImageData: true,
      skipCompositeImageData: true,
      skipThumbnail: true,
      skipLinkedFilesData: true,
      totalMemoryLimit: 512 * 1024 * 1024
    } as Parameters<typeof readPsd>[1]);
    const headerBits = view.getUint16(22, false);
    const headerMode = view.getUint16(24, false);
    return {
      bitsPerChannel: psd.bitsPerChannel ?? headerBits,
      colorMode: psd.colorMode ?? headerMode,
      imageResources: { ...(psd.imageResources as Record<string, unknown> | undefined ?? {}) },
      colorModeDataSection: bytes.slice(26, 26 + 4 + colorLength),
      colorModeDataLength: colorLength
    };
  } catch {
    return undefined;
  }
}

/** Replace the color mode data section (right after the 26-byte header) in a PSD/PSB. */
export function replaceColorModeDataSection(psdBytes: Uint8Array, sectionWithLength: Uint8Array): Uint8Array {
  if (psdBytes.byteLength < 30) return psdBytes;
  const view = new DataView(psdBytes.buffer, psdBytes.byteOffset, psdBytes.byteLength);
  const currentLength = view.getUint32(26, false);
  const afterCurrent = 26 + 4 + currentLength;
  if (afterCurrent > psdBytes.byteLength) return psdBytes;
  const out = new Uint8Array(psdBytes.byteLength - (4 + currentLength) + sectionWithLength.byteLength);
  out.set(psdBytes.subarray(0, 26), 0);
  out.set(sectionWithLength, 26);
  out.set(psdBytes.subarray(afterCurrent), 26 + sectionWithLength.byteLength);
  return out;
}

type BlendFn = (sr: number, sg: number, sb: number, dr: number, dg: number, db: number) => [number, number, number];

function components(fn: (source: number, backdrop: number) => number): BlendFn {
  return (sr, sg, sb, dr, dg, db) => [fn(sr, dr), fn(sg, dg), fn(sb, db)];
}

function overlay(s: number, d: number) {
  return d < 127.5 ? 2 * s * d / 255 : 255 - 2 * (255 - s) * (255 - d) / 255;
}

export const BLENDS: Readonly<Record<string, BlendFn>> = {
  normal: (sr, sg, sb) => [sr, sg, sb],
  multiply: (sr, sg, sb, dr, dg, db) => [(sr * dr) / 255, (sg * dg) / 255, (sb * db) / 255],
  screen: (sr, sg, sb, dr, dg, db) => [255 - ((255 - sr) * (255 - dr)) / 255, 255 - ((255 - sg) * (255 - dg)) / 255, 255 - ((255 - sb) * (255 - db)) / 255],
  darken: (sr, sg, sb, dr, dg, db) => [Math.min(sr, dr), Math.min(sg, dg), Math.min(sb, db)],
  lighten: (sr, sg, sb, dr, dg, db) => [Math.max(sr, dr), Math.max(sg, dg), Math.max(sb, db)],
  overlay: components(overlay),
  'hard light': components((s, d) => overlay(d, s)),
  difference: components((s, d) => Math.abs(s - d)),
  exclusion: components((s, d) => s + d - 2 * s * d / 255)
};

interface RgbaBuf {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint16Array | Float32Array;
}

function compositeOver(dst: RgbaBuf, src: RgbaBuf, srcLeft: number, srcTop: number, opacity: number, blend: BlendFn,
  mask?: Coverage, lockAlpha = false): void {
  if (opacity <= 0) return;
  const peak = dst.data instanceof Float32Array ? 1 : dst.data instanceof Uint16Array ? 65535 : 255;
  const scale = peak / 255;
  const store = (v: number) => peak === 1 ? v : Math.max(0, Math.min(peak, Math.round(v)));
  const x0 = Math.max(0, Math.round(srcLeft));
  const y0 = Math.max(0, Math.round(srcTop));
  const x1 = Math.min(dst.width, Math.round(srcLeft + src.width));
  const y1 = Math.min(dst.height, Math.round(srcTop + src.height));
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const sp = ((y - Math.round(srcTop)) * src.width + (x - Math.round(srcLeft))) * 4;
      const sa = (src.data[sp + 3]! / peak) * opacity * (mask ? mask(x, y) : 1);
      if (sa <= 0) continue;
      const dp = (y * dst.width + x) * 4;
      const da = dst.data[dp + 3]! / peak;
      const sr = src.data[sp]!, sg = src.data[sp + 1]!, sb = src.data[sp + 2]!;
      const dr = dst.data[dp]!, dg = dst.data[dp + 1]!, db = dst.data[dp + 2]!;
      // Keep HDR values outside [0,1]. The blend equations use 255 as
      // reference white, but no intermediate color is quantized to 8 bits.
      const [br, bg, bb] = blend(sr / scale, sg / scale, sb / scale, dr / scale, dg / scale, db / scale);
      if (lockAlpha) {
        if (da > 0) {
          dst.data[dp] = store(dr + sa * (br * scale - dr));
          dst.data[dp + 1] = store(dg + sa * (bg * scale - dg));
          dst.data[dp + 2] = store(db + sa * (bb * scale - db));
        }
        continue;
      }
      // W3C compositing formula (non-premultiplied colors, premultiplied alpha).
      const outA = sa + da * (1 - sa);
      if (outA <= 0) continue;
      dst.data[dp] = store((sa * (1 - da) * sr + sa * da * br * scale + (1 - sa) * da * dr) / outA);
      dst.data[dp + 1] = store((sa * (1 - da) * sg + sa * da * bg * scale + (1 - sa) * da * dg) / outA);
      dst.data[dp + 2] = store((sa * (1 - da) * sb + sa * da * bb * scale + (1 - sa) * da * db) / outA);
      dst.data[dp + 3] = store(outA * peak);
    }
  }
}

type Coverage = (x: number, y: number) => number;

// Four sliding box passes approximate the Gaussian at large radii. Use
// clamped edge samples, including when the radius exceeds an entire row.
export function boxFilter(sample: Coverage, width: number, height: number, radius: number, passes = 1): Coverage {
  const size = width * height, a = new Float32Array(size), b = new Float32Array(size);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) a[y * width + x] = sample(x, y);
  function blur(src: Float32Array, dst: Float32Array, lines: number, length: number, step: number, stride: number) {
    for (let i = 0; i < lines; i++) {
      const start = i * stride;
      const at = (j: number) => src[start + step * Math.max(0, Math.min(length - 1, j))];
      let sum = at(0) * (radius + 1) + at(length - 1) * Math.max(0, radius - length + 1);
      for (let j = 1; j <= Math.min(radius, length - 1); j++) sum += at(j);
      for (let j = 0; j < length; j++) {
        dst[start + j * step] = sum / (2 * radius + 1);
        sum += at(j + radius + 1) - at(j - radius);
      }
    }
  }
  for (let pass = 0; pass < passes; pass++) {
    blur(a, b, height, width, 1, width);
    blur(b, a, width, height, width, 1);
  }
  return (x, y) => a[y * width + x];
}

// Separable Gaussian for small raster feathers. Clamp at canvas edges, use
// the mask default outside its own bounds and apply density after filtering.
export function feather(sample: Coverage, width: number, height: number, sigma: number, extent = 2.5): Coverage {
  const radius = Math.ceil(extent * sigma);
  const size = width * height;
  if (!Number.isFinite(radius) || size > 16000000 || sigma > 30000) return sample;
  if (size * (2 * radius + 1) > 128000000 || radius > 512)
    return boxFilter(sample, width, height, Math.max(1, Math.round((Math.sqrt(1 + 3 * sigma * sigma) - 1) / 2)), 4);
  const weights = Float64Array.from({ length: radius * 2 + 1 }, (_, i) =>
    Math.exp(-0.5 * ((i - radius) / sigma) ** 2));
  const total = weights.reduce((a, b) => a + b);
  for (let i = 0; i < weights.length; i++) weights[i] /= total;
  const temp = new Float32Array(size);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let i = -radius; i <= radius; i++)
      sum += weights[i + radius] * sample(Math.max(0, Math.min(width - 1, x + i)), y);
    temp[y * width + x] = sum;
  }
  return (x, y) => {
    let sum = 0;
    for (let i = -radius; i <= radius; i++)
      sum += weights[i + radius] * temp[Math.max(0, Math.min(height - 1, y + i)) * width + x];
    return sum;
  };
}

export function coverage(layer: Layer, dst: { width: number; height: number }): Coverage | undefined {
  const params = layer.mask;
  const mask = layer.realMask ?? (params?.fromVectorData && layer.vectorMask ? undefined : params);
  let vector: Coverage | undefined;
  if (layer.vectorMask && !layer.vectorMask.disable) {
    const v = vectorCoverage(layer.vectorMask, dst.width, dst.height);
    const radius = params?.vectorMaskFeather ?? 0, density = params?.vectorMaskDensity ?? 1;
    const soft = radius > 0 ? feather(v, dst.width, dst.height, radius) : v;
    vector = (x, y) => 1 - density * (1 - soft(x, y));
  }
  if (!mask || mask.disabled) return vector;
  const image = !layer.rawData ? mask.imageData :
    layer.realMask ? getLayerRealMaskImageData(layer) : getLayerMaskImageData(layer);
  const peak = image?.data instanceof Float32Array ? 1 : image?.data instanceof Uint16Array ? 65535 : 255;
  const density = params?.userMaskDensity ?? 1;
  const background = (mask.defaultColor ?? 0) / 255;
  const sample: Coverage = (x, y) => {
    x -= mask.left ?? 0;
    y -= mask.top ?? 0;
    const v = image && x >= 0 && y >= 0 && x < image.width && y < image.height
      ? image.data[(y * image.width + x) * 4] / peak : background;
    return Math.max(0, Math.min(1, v));
  };
  const sigma = params?.userMaskFeather ?? 0;
  const filtered = sigma > 0 ? feather(sample, dst.width, dst.height, sigma) : sample;
  return (x, y) => (1 - density * (1 - filtered(x, y))) * (vector ? vector(x, y) : 1);
}

function buffer(dst: RgbaBuf): RgbaBuf {
  const data = dst.data instanceof Float32Array ? new Float32Array(dst.data.length) :
    dst.data instanceof Uint16Array ? new Uint16Array(dst.data.length) : new Uint8ClampedArray(dst.data.length);
  return { width: dst.width, height: dst.height, data };
}

export function supportsBlend(mode: string) {
  return Object.hasOwn(BLENDS, mode) || mode === 'pass through';
}

// Apply color overlays to a temporary raster, preserving the layer planes.
function overlays(layer: Layer, image: RgbaBuf): RgbaBuf {
  if (layer.effects?.disabled || !layer.effects?.solidFill?.length || image.data instanceof Float32Array)
    return image;
  const data = image.data.slice(), scale = data instanceof Uint16Array ? 257 : 1;
  for (const effect of layer.effects.solidFill) {
    const color = effect.color, blend = BLENDS[effect.blendMode ?? 'normal'];
    if (!blend || !color || !('r' in color) || effect.enabled === false || effect.present === false) continue;
    const alpha = effect.opacity ?? 1;
    for (let p = 0; p < data.length; p += 4) {
      if (!data[p + 3]) continue;
      const rgb = blend(color.r, color.g, color.b, data[p] / scale, data[p+1] / scale, data[p+2] / scale);
      for (let c = 0; c < 3; c++) data[p+c] = Math.round(data[p+c] * (1 - alpha) + rgb[c] * scale * alpha);
    }
  }
  return { ...image, data };
}

function paintList(dst: RgbaBuf, layers: Layer[], lockAlpha = false): void {
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i];
    if (layer.hidden) continue;
    const opacity = Math.max(0, Math.min(1, layer.opacity ?? 1));
    if (opacity <= 0) continue;
    const blend = BLENDS[layer.blendMode ?? 'normal'] ?? BLENDS.normal!;
    const mask = coverage(layer, dst);
    // Apply a clipping stack to the base color before applying its mask,
    // opacity and blend mode. Clipped layers must not accumulate extra alpha.
    if (!lockAlpha && layers[i + 1]?.clipping) {
      let end = i + 1;
      while (layers[end]?.clipping) end++;
      const stack = buffer(dst);
      paintList(stack, [{ ...layer, opacity: 1, mask: undefined, realMask: undefined, vectorMask: undefined, blendMode: 'normal' }]);
      paintList(stack, layers.slice(i + 1, end), true);
      compositeOver(dst, stack, 0, 0, opacity, blend, mask);
      i = end - 1;
      continue;
    }
    if (layer.clipping && !lockAlpha) continue;
    if (layer.children) {
      const pass = !lockAlpha && (layer.blendMode === 'pass through' || layer.blendMode === undefined);
      if (pass && opacity === 1 && !mask) {
        paintList(dst, layer.children);
        continue;
      }
      const group = buffer(dst);
      if (pass) group.data.set(dst.data);
      paintList(group, layer.children);
      if (pass) {
        // Interpolate premultiplied results, including a transparent backdrop.
        const round = dst.data instanceof Float32Array ? (n: number) => n : Math.round;
        for (let p = 0; p < dst.data.length; p += 4) {
          const weight = opacity * (mask ? mask(p / 4 % dst.width, Math.floor(p / 4 / dst.width)) : 1);
          const a = group.data[p + 3] * weight, b = dst.data[p + 3] * (1 - weight);
          if (a + b) for (let c = p; c < p + 3; c++) dst.data[c] = round((group.data[c] * a + dst.data[c] * b) / (a + b));
          dst.data[p + 3] = round(a + b);
        }
      } else compositeOver(dst, group, 0, 0, opacity, blend, mask, lockAlpha);
      continue;
    }
    const image = layer.rawData && layer.rawData.colorMode === 3 ? getLayerImageData(layer) : layer.imageData;
    if (!image || image.width <= 0 || image.height <= 0) continue;
    const left = layer.left ?? 0;
    const top = layer.top ?? 0;
    const data = image.data;
    if (dst.data.BYTES_PER_ELEMENT > 1) {
      let samples;
      if (data instanceof Uint8ClampedArray || data instanceof Uint8Array) {
        // Match ag-psd's RGBA8 -> native conversion. Alpha is always linear.
        samples = dst.data instanceof Float32Array
          ? Float32Array.from(data, (v, i) => i % 4 === 3 ? v / 255 : Math.pow(v / 255, 2.2))
          : Uint16Array.from(data, v => v * 257);
      } else {
        if (data.BYTES_PER_ELEMENT !== dst.data.BYTES_PER_ELEMENT) throw Error('Mixed native bit depths');
        samples = data;
      }
      compositeOver(dst, overlays(layer, { width: image.width, height: image.height, data: samples }), left, top, opacity * (layer.fillOpacity ?? 1), blend, mask, lockAlpha);
      continue;
    }
    const rgba: Uint8ClampedArray = data.BYTES_PER_ELEMENT === 2
      ? (() => {
          const out = new Uint8ClampedArray(image.width * image.height * 4);
          for (let i = 0; i < out.length; i += 1) out[i] = Math.round(Number(data[i]) / 257);
          return out;
        })()
      : data instanceof Float32Array
        ? (() => {
            const out = new Uint8ClampedArray(image.width * image.height * 4);
            for (let i = 0; i < out.length; i += 1) out[i] = Math.round(Math.min(1, Math.max(0, Number(data[i]))) * 255);
            return out;
          })()
        : (data as Uint8ClampedArray);
    compositeOver(dst, overlays(layer, { width: image.width, height: image.height, data: rgba }), left, top, opacity * (layer.fillOpacity ?? 1), blend, mask, lockAlpha);
  }
}

/** Compose visible layers bottom-to-top into an 8-bit RGBA composite for the PSD merged preview. */
export function composeLayersRgba(layers: Layer[], width: number, height: number): Uint8ClampedArray {
  const dst = { width, height, data: new Uint8ClampedArray(width * height * 4) };
  paintList(dst, layers);
  return dst.data;
}

export interface NativePixelBuffer {
  readonly width: number;
  readonly height: number;
  /** Unassociated RGBA. Float pixels are linear HDR with alpha in [0,1]. */
  readonly data: Uint16Array | Float32Array;
}

export type HighDepthEdits = ReadonlyMap<number, (image: NativePixelBuffer) => void>;

export function editHighDepthLayers(layers: Layer[], edits: HighDepthEdits) {
  const pending = new Map(edits);
  function visit(items: Layer[]) {
    for (const layer of items) {
      if (layer.children) visit(layer.children);
      const id = layer.id, raw = layer.rawData;
      if (!id || !pending.has(id)) continue;
      if (!raw || raw.colorMode !== 3 || layer.text || layer.realMask || layer.vectorMask ||
          layer.placedLayer || layer.adjustment || layer.children || raw.channels.some(c => c.id < -2 || c.id > 2))
        throw Error('Expected an unmodified native RGB pixel layer with at most one raster mask at ID ' + id);
      const pixels = getLayerImageData(layer);
      if (!pixels || !(pixels.data instanceof Uint16Array || pixels.data instanceof Float32Array))
        throw Error('Missing high-depth pixels on layer ' + id);
      const { width, height, data } = pixels;
      const edit = pending.get(id)!;
      if (edit.constructor.name === 'AsyncFunction') throw Error('Pixel edits must be synchronous');
      const result: unknown = edit({ width, height, data });
      if (result instanceof Promise) {
        void result.catch(() => undefined);
        throw Error('Pixel edits must be synchronous');
      }
      if (data.length !== width * height * 4) throw Error('Invalid pixel array length');
      if (data instanceof Float32Array) {
        for (let i = 0; i < data.length; i++) {
          const v = data[i];
          if (!Number.isFinite(v) || (i % 4 === 3 && (v < 0 || v > 1))) throw Error('Invalid HDR sample at index ' + i);
        }
      }
      if (layer.mask) layer.mask.imageData = getLayerMaskImageData(layer);
      layer.imageData = pixels;
      delete layer.rawData;
      pending.delete(id);
    }
  }
  visit(layers);
  if (pending.size) throw Error('Unbound native pixel layer: ' + [...pending.keys()].join(', '));
}

export function composeHighDepth(layers: Layer[], width: number, height: number, bits: number) {
  const data = bits === 32 ? new Float32Array(width * height * 4) : new Uint16Array(width * height * 4);
  paintList({ width, height, data }, layers);
  return data;
}
