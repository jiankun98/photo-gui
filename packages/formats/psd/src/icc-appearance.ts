import { getLayerImageData, type Layer } from 'ag-psd';
import type { IccEngine, Samples } from './icc-engine.js';

// Ordered thresholds stay aligned between layer coordinates and the canvas.
// Process a bounded batch so the 16-bit working buffers don't scale with a PSD.
const bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
export function ditherPixels(engine: IccEngine, src: Samples, width: number, x = 0, y = 0) {
  if (!(src instanceof Uint8Array)) throw Error('Dithering requires 8-bit channels');
  const { from, to } = engine;
  const out = new Uint8Array(src.length / from * to);
  for (let start = 0; start < src.length / from; start += 65536) {
    const input = src.subarray(start * from, (start + 65536) * from);
    const high = engine.convert(Uint16Array.from(input, v => v * 257));
    for (let i = 0; i < high.length / to; i++) {
      const p = start + i;
      const rank = bayer[((y + Math.floor(p / width)) & 3) * 4 + ((x + p % width) & 3)];
      for (let c = 0; c < to; c++) out[p * to + c] = Math.floor(high[i * to + c] / 257 + (rank + 0.5) / 16);
    }
  }
  return out;
}

// Select a nearby integer ink value by round-tripping through the actual
// profiles. Limit search to small quantization errors, not arbitrary gamut
// mapping or changes in black generation.
export function inkRounding(engine: IccEngine) {
  const cache = new Map<number, Uint8Array>();
  return (src: Samples, dst: Samples) => {
    if (engine.from !== 3 || engine.to !== 4 || !(src instanceof Uint8Array) || !(dst instanceof Uint8Array)) return;
    const key = (i: number) => src[i] * 65536 + src[i + 1] * 256 + src[i + 2];
    const colors = new Map<number, number>();
    for (let i = 0; i < src.length && cache.size + colors.size < 8192; i += 3) {
      const k = key(i);
      if (!cache.has(k)) colors.set(k, i);
    }
    // Keep total ink within the original rounding budget. Evaluate a batch
    // per coordinate for flat colors and antialiased glyph edges.
    const entries = [...colors.entries()];
    if (entries.length) {
      const best = new Uint8Array(entries.length * 4);
      entries.forEach(([, i], j) => best.set(dst.subarray(i / 3 * 4, i / 3 * 4 + 4), j * 4));
      const original = best.slice();
      const error = new Float64Array(entries.length).fill(Infinity);
      for (const d of [0, -1, 1, -2, 2]) for (let c = 0; c < (d ? 3 : 1); c++) {
        const trial = best.slice();
        for (let i = c; i < best.length; i += 4) trial[i] = Math.min(255, Math.max(0, original[i] + d));
        const rgb = engine.convert(trial, true);
        entries.forEach(([, i], j) => {
          const k = 4 * j;
          let delta = 0;
          for (let a = 0; a < 3; a++) delta += trial[k + a] - original[k + a];
          if (delta > 2) return;
          let e = 0;
          for (let a = 0; a < 3; a++) e += (rgb[3 * j + a] - src[i + a]) ** 2;
          if (e < error[j]) {
            best.set(trial.subarray(k, k + 4), k);
            error[j] = e;
          }
        });
      }
      entries.forEach(([k], i) => cache.set(k, best.slice(4 * i, 4 * i + 4)));
    }
    for (let i = 0; i < src.length; i += 3) {
      const v = cache.get(key(i));
      if (v) dst.set(v, i / 3 * 4);
    }
  };
}

// With a fixed backdrop these blend functions are affine in the foreground.
// ICC samples use increasing ink in CMYK, so multiply and screen exchange roles.
function coefficients(mode: Layer['blendMode'], inks: boolean) {
  if (!mode || mode === 'normal') return { offset: 0, slope: (_bg: number) => 1 };
  if ((mode === 'multiply') !== inks) return { offset: 0, slope: (bg: number) => bg / 255 };
  return { offset: 1, slope: (bg: number) => 1 - bg / 255 };
}

export function layerAppearance(engine: IccEngine, width: number, height: number, blends: boolean) {
  const { from, to } = engine;
  const src = new Uint8Array(width * height * from);
  const dst = new Uint8Array(width * height * to);
  const covered = new Uint8Array(width * height);
  return (layer: Layer, input: Samples, output: Samples) => {
    if (layer.hidden) return;
    const mode = layer.blendMode ?? 'normal';
    const opacity = (layer.opacity ?? 1) * (layer.fillOpacity ?? 1);
    if (layer.children || layer.clipping || layer.mask || layer.realMask || layer.vectorMask ||
        (mode !== 'normal' && !(blends && (mode === 'multiply' || mode === 'screen'))) ||
        (!blends && opacity !== 1)) throw Error('Unsupported blend, mask or opacity for appearance correction');
    const pixels = getLayerImageData(layer);
    if (!pixels) throw Error('Missing alpha plane');
    const source = coefficients(mode, false), target = coefficients(mode, to === 4);
    const alpha = (i: number) => pixels.data[4 * i + 3] * opacity / 255;
    const composite = (bg: number, fg: number, a: number) =>
      Math.round(bg * (1 - a) + (target.offset * bg + target.slope(bg) * fg) * a);

    // Process each layer in bounded batches. No two samples in a layer share a pixel.
    const edges: number[] = [];
    function flush() {
      if (!edges.length) return;
      const colors = new Uint8Array(edges.length / 2 * from);
      for (let j = 0; j < edges.length; j += 2) {
        const p = edges[j] * from;
        colors.set(src.subarray(p, p + from), j / 2 * from);
      }
      const converted = engine.convert(colors);
      const proposed = new Uint8Array(converted.length);
      const best = new Uint8Array(converted.length);
      const errors = new Float64Array(edges.length / 2).fill(Infinity);
      // Compare the unmodified result with progressively stronger corrections.
      // Legacy text-only compensation interpolates toward paper, as before.
      const factors = blends ? [0, 1, 0.75, 0.5, 0.25] : to === 4 ? [1, 0.75, 0.5, 0.25, 0] : [1];
      for (const factor of factors) {
        const trial = new Uint8Array(converted.length);
        for (let j = 0; j < edges.length; j += 2) {
          const p = edges[j], i = edges[j + 1], a = alpha(i);
          for (let c = 0; c < to; c++) {
            const bg = dst[p * to + c], k = j / 2 * to + c;
            const original = output[i * to + c], slope = target.slope(bg);
            const mixed = bg + (converted[k] - bg) / a;
            const fg = slope ? (mixed - target.offset * bg) / slope : original;
            proposed[k] = Math.round(Math.max(0, Math.min(255, fg)) * factor + (blends ? original * (1 - factor) : 0));
            trial[k] = composite(bg, proposed[k], a);
          }
        }
        const prediction = engine.convert(trial, true);
        for (let i = 0; i < errors.length; i++) {
          let peak = 0, total = 0;
          for (let c = 0; c < from; c++) {
            const delta = Math.abs(prediction[i * from + c] - colors[i * from + c]);
            peak = Math.max(peak, delta);
            total += delta;
          }
          const score = peak * 4 + total;
          if (score >= errors[i]) continue;
          errors[i] = score;
          for (let c = 0; c < to; c++) best[i * to + c] = proposed[i * to + c];
        }
      }
      for (let j = 0; j < edges.length; j += 2) {
        const p = edges[j], i = edges[j + 1], a = alpha(i);
        for (let c = 0; c < to; c++) {
          const k = p * to + c, v = best[j / 2 * to + c];
          output[i * to + c] = v;
          dst[k] = composite(dst[k], v, a);
        }
      }
      edges.length = 0;
    }
    for (let i = 0; i < input.length / from; i++) {
      const x = (layer.left ?? 0) + i % pixels.width;
      const y = (layer.top ?? 0) + Math.floor(i / pixels.width);
      const a = alpha(i);
      if (x < 0 || y < 0 || x >= width || y >= height || !a) continue;
      const p = y * width + x;
      const opaque = a === 1 && mode === 'normal';
      if (opaque) covered[p] = 1;
      if (!covered[p]) {
        if (blends) throw Error('Blend correction requires an opaque backdrop');
        continue;
      }
      for (let c = 0; c < from; c++) {
        const k = p * from + c, bg = src[k];
        const mixed = source.offset * bg + source.slope(bg) * input[i * from + c];
        src[k] = Math.round(mixed * a + bg * (1 - a));
      }
      if (!opaque && (blends || layer.text)) {
        edges.push(p, i);
        if (edges.length >= 65536) flush();
      } else {
        for (let c = 0; c < to; c++) {
          const k = p * to + c;
          dst[k] = composite(dst[k], output[i * to + c], a);
        }
      }
    }
    flush();
  };
}
