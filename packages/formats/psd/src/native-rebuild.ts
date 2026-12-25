/**
 * Rebuild-path preservation helpers: original bit depth / color mode / image
 * resources / color mode data and a composite computed from exported layers.
 */

import { readPsd, type Layer } from 'ag-psd';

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

const BLENDS: Record<string, BlendFn> = {
  normal: (sr, sg, sb) => [sr, sg, sb],
  multiply: (sr, sg, sb, dr, dg, db) => [(sr * dr) / 255, (sg * dg) / 255, (sb * db) / 255],
  screen: (sr, sg, sb, dr, dg, db) => [255 - ((255 - sr) * (255 - dr)) / 255, 255 - ((255 - sg) * (255 - dg)) / 255, 255 - ((255 - sb) * (255 - db)) / 255],
  darken: (sr, sg, sb, dr, dg, db) => [Math.min(sr, dr), Math.min(sg, dg), Math.min(sb, db)],
  lighten: (sr, sg, sb, dr, dg, db) => [Math.max(sr, dr), Math.max(sg, dg), Math.max(sb, db)],
  overlay: (sr, sg, sb, dr, dg, db) => [
    dr < 128 ? (2 * sr * dr) / 255 : 255 - (2 * (255 - sr) * (255 - dr)) / 255,
    dg < 128 ? (2 * sg * dg) / 255 : 255 - (2 * (255 - sg) * (255 - dg)) / 255,
    db < 128 ? (2 * sb * db) / 255 : 255 - (2 * (255 - sb) * (255 - db)) / 255
  ]
};

interface RgbaBuf {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

function compositeOver(dst: RgbaBuf, src: RgbaBuf, srcLeft: number, srcTop: number, opacity: number, blend: BlendFn): void {
  if (opacity <= 0) return;
  const x0 = Math.max(0, Math.round(srcLeft));
  const y0 = Math.max(0, Math.round(srcTop));
  const x1 = Math.min(dst.width, Math.round(srcLeft + src.width));
  const y1 = Math.min(dst.height, Math.round(srcTop + src.height));
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const sp = ((y - Math.round(srcTop)) * src.width + (x - Math.round(srcLeft))) * 4;
      const sa = (src.data[sp + 3]! / 255) * opacity;
      if (sa <= 0) continue;
      const dp = (y * dst.width + x) * 4;
      const da = dst.data[dp + 3]! / 255;
      const sr = src.data[sp]!, sg = src.data[sp + 1]!, sb = src.data[sp + 2]!;
      const dr = dst.data[dp]!, dg = dst.data[dp + 1]!, db = dst.data[dp + 2]!;
      const [br, bg, bb] = blend(sr, sg, sb, dr, dg, db);
      // W3C compositing formula (non-premultiplied colors, premultiplied alpha).
      const outA = sa + da * (1 - sa);
      if (outA <= 0) continue;
      dst.data[dp] = Math.round((sa * (1 - da) * sr + sa * da * br + (1 - sa) * da * dr) / outA);
      dst.data[dp + 1] = Math.round((sa * (1 - da) * sg + sa * da * bg + (1 - sa) * da * dg) / outA);
      dst.data[dp + 2] = Math.round((sa * (1 - da) * sb + sa * da * bb + (1 - sa) * da * db) / outA);
      dst.data[dp + 3] = Math.round(outA * 255);
    }
  }
}

function paintList(dst: RgbaBuf, layers: Layer[]): void {
  // ag-psd / PSD layer order is bottom-to-top: index 0 is the bottom layer.
  for (const layer of layers) {
    if (layer.hidden) continue;
    const opacity = layer.opacity === undefined ? 1 : Math.max(0, Math.min(1, layer.opacity));
    if (opacity <= 0) continue;
    const blend = BLENDS[layer.blendMode ?? 'normal'] ?? BLENDS.normal!;
    if (layer.children) {
      if (layer.blendMode === 'pass through' || layer.blendMode === undefined) {
        if (opacity === 1) {
          paintList(dst, layer.children);
          continue;
        }
      }
      const groupBuf: RgbaBuf = { width: dst.width, height: dst.height, data: new Uint8ClampedArray(dst.width * dst.height * 4) };
      paintList(groupBuf, layer.children);
      compositeOver(dst, groupBuf, 0, 0, opacity, blend);
      continue;
    }
    const image = layer.imageData;
    if (!image || image.width <= 0 || image.height <= 0) continue;
    const left = layer.left ?? 0;
    const top = layer.top ?? 0;
    const data = image.data;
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
    compositeOver(dst, { width: image.width, height: image.height, data: rgba }, left, top, opacity, blend);
  }
}

/** Compose visible layers bottom-to-top into an 8-bit RGBA composite for the PSD merged preview. */
export function composeLayersRgba(layers: Layer[], width: number, height: number): Uint8ClampedArray {
  const dst: RgbaBuf = { width, height, data: new Uint8ClampedArray(width * height * 4) };
  paintList(dst, layers);
  return dst.data;
}
