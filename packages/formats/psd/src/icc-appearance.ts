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

// ICC transforms are nonlinear. For normal text drawn over an opaque base,
// transform the original composited edge, then solve for the unassociated
// color in the destination space. Never modify alpha, TySh or the backdrop.
export function textEdges(engine: IccEngine, width: number, height: number) {
  const src = new Uint8Array(width * height * engine.from);
  const dst = new Uint8Array(width * height * engine.to);
  const covered = new Uint8Array(width * height);
  return (layer: Layer, input: Samples, output: Samples) => {
    if (layer.hidden) return;
    if (layer.children || layer.clipping || layer.mask || layer.realMask || layer.vectorMask ||
        (layer.blendMode && layer.blendMode !== 'normal') || (layer.opacity ?? 1) !== 1 ||
        (layer.fillOpacity ?? 1) !== 1) throw Error('Edge correction requires normal, unmasked layers at full opacity');
    const pixels = getLayerImageData(layer);
    if (!pixels) throw Error('Missing alpha plane');
    const edges: number[] = [];
    const { from, to } = engine;
    for (let i = 0; i < input.length / from; i++) {
      const x = (layer.left ?? 0) + i % pixels.width;
      const y = (layer.top ?? 0) + Math.floor(i / pixels.width);
      const a = pixels.data[i * 4 + 3];
      if (x < 0 || y < 0 || x >= width || y >= height || !a) continue;
      const p = y * width + x;
      if (a === 255) covered[p] = 1;
      if (!covered[p]) continue;
      for (let c = 0; c < from; c++) {
        const k = p * from + c;
        src[k] = Math.round((input[i * from + c] * a + src[k] * (255 - a)) / 255);
      }
      if (a < 255 && layer.text) {
        edges.push(p, i);
        continue;
      }
      for (let c = 0; c < to; c++) {
        const k = p * to + c;
        dst[k] = Math.round((output[i * to + c] * a + dst[k] * (255 - a)) / 255);
      }
    }
    if (!edges.length) return;
    const colors = new Uint8Array(edges.length / 2 * from);
    for (let j = 0; j < edges.length; j += 2) {
      const p = edges[j] * from;
      colors.set(src.subarray(p, p + from), j / 2 * from);
    }
    const converted = engine.convert(colors);
    // When the inverse would require negative ink, independently clamping
    // channels can leave a large cast. Compare the nearest feasible solutions
    // in the source color space without increasing the alpha or total ink.
    const proposed = new Uint8Array(converted.length);
    const best = new Uint8Array(converted.length);
    const errors = new Float64Array(edges.length / 2).fill(Infinity);
    for (const factor of to === 4 ? [1, 0.75, 0.5, 0.25, 0] : [1]) {
      const composite = new Uint8Array(converted.length);
      for (let j = 0; j < edges.length; j += 2) {
        const p = edges[j], i = edges[j + 1], a = pixels.data[i * 4 + 3];
        for (let c = 0; c < to; c++) {
          const bg = dst[p * to + c], k = j / 2 * to + c;
          const foreground = bg + (converted[k] - bg) * 255 / a;
          proposed[k] = Math.round(Math.max(0, Math.min(255, foreground)) * factor);
          composite[k] = Math.round((proposed[k] * a + bg * (255 - a)) / 255);
        }
      }
      const prediction = engine.convert(composite, true);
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
      const p = edges[j], i = edges[j + 1], a = pixels.data[i * 4 + 3];
      for (let c = 0; c < to; c++) {
        const k = p * to + c, bg = dst[k], v = best[j / 2 * to + c];
        output[i * to + c] = v;
        dst[k] = Math.round((v * a + bg * (255 - a)) / 255);
      }
    }
  };
}
