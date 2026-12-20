/**
 * Minimal deterministic PNG encoder for converted layer bitmaps.
 * Uses zlib from fflate so the same code runs in browsers, workers and Node tests.
 */

import { unzlibSync, zlibSync } from 'fflate';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    crc = (CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.byteLength, false);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.byteLength, crc32(out.subarray(4, 8 + data.byteLength)), false);
  return out;
}

/**
 * Encode RGBA pixels (width * height * 4 bytes) as a PNG.
 * Returns undefined when dimensions or data length are invalid.
 */
export function encodePngRgba(width: number, height: number, rgba: Uint8Array | Uint8ClampedArray): Uint8Array | undefined {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return undefined;
  if (rgba.byteLength < width * height * 4) return undefined;
  const raw = new Uint8Array(height * (width * 4 + 1));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0;
    const sourceStart = y * width * 4;
    raw.set(rgba.subarray(sourceStart, sourceStart + width * 4), rowStart + 1);
  }
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = zlibSync(raw, { level: 6 });
  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunks = [chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', new Uint8Array(0))];
  const total = signature.byteLength + chunks.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  out.set(signature, offset);
  offset += signature.byteLength;
  for (const part of chunks) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export interface DecodedPng {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/**
 * Decode a non-interlaced 8-bit PNG (RGBA/RGB/gray/gray-alpha/palette) into RGBA pixels.
 * Supports files produced by this project's encoders and common Sketch/PSD PNG assets.
 */
export function decodePngRgba(bytes: Uint8Array): DecodedPng | undefined {
  if (bytes.byteLength < 33) return undefined;
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < signature.length; i += 1) {
    if (bytes[i] !== signature[i]) return undefined;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Uint8Array | undefined;
  let transparency: Uint8Array | undefined;
  const idatParts: Uint8Array[] = [];
  let sawEnd = false;
  while (offset + 12 <= bytes.byteLength) {
    const length = view.getUint32(offset, false);
    const typeStart = offset + 4;
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.byteLength) return undefined;
    const type = String.fromCharCode(bytes[typeStart]!, bytes[typeStart + 1]!, bytes[typeStart + 2]!, bytes[typeStart + 3]!);
    const data = bytes.subarray(dataStart, dataEnd);
    offset = dataEnd + 4;
    if (type === 'IHDR') {
      if (length < 13) return undefined;
      width = view.getUint32(dataStart, false);
      height = view.getUint32(dataStart + 4, false);
      bitDepth = bytes[dataStart + 8]!;
      colorType = bytes[dataStart + 9]!;
      if (bytes[dataStart + 10] !== 0 || bytes[dataStart + 11] !== 0) return undefined;
      interlace = bytes[dataStart + 12]!;
    } else if (type === 'PLTE') {
      palette = data.slice();
    } else if (type === 'tRNS') {
      transparency = data.slice();
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      sawEnd = true;
      break;
    }
  }
  if (!sawEnd || width <= 0 || height <= 0 || bitDepth !== 8 || interlace !== 0) return undefined;
  if (width * height > 100_000_000) return undefined;
  const channelsByType: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const channels = channelsByType[colorType];
  if (!channels) return undefined;
  if (colorType === 3 && !palette) return undefined;
  const compressed = new Uint8Array(idatParts.reduce((sum, part) => sum + part.byteLength, 0));
  let idatOffset = 0;
  for (const part of idatParts) {
    compressed.set(part, idatOffset);
    idatOffset += part.byteLength;
  }
  let raw: Uint8Array;
  try {
    raw = unzlibSync(compressed);
  } catch {
    return undefined;
  }
  const rowBytes = width * channels;
  if (raw.byteLength < height * (rowBytes + 1)) return undefined;
  const pixels = new Uint8Array(height * rowBytes);
  const bpp = Math.max(1, channels);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (rowBytes + 1)];
    const sourceStart = y * (rowBytes + 1) + 1;
    const rowStart = y * rowBytes;
    for (let x = 0; x < rowBytes; x += 1) {
      const value = raw[sourceStart + x]!;
      const left = x >= bpp ? pixels[rowStart + x - bpp]! : 0;
      const up = y > 0 ? pixels[rowStart - rowBytes + x]! : 0;
      const upperLeft = y > 0 && x >= bpp ? pixels[rowStart - rowBytes + x - bpp]! : 0;
      let decoded: number;
      switch (filter) {
        case 0:
          decoded = value;
          break;
        case 1:
          decoded = value + left;
          break;
        case 2:
          decoded = value + up;
          break;
        case 3:
          decoded = value + ((left + up) >> 1);
          break;
        case 4:
          decoded = value + paeth(left, up, upperLeft);
          break;
        default:
          return undefined;
      }
      pixels[rowStart + x] = decoded & 0xff;
    }
  }
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, p = 0; i < width * height; i += 1, p += channels) {
    const out = i * 4;
    if (colorType === 6) {
      rgba[out] = pixels[p]!;
      rgba[out + 1] = pixels[p + 1]!;
      rgba[out + 2] = pixels[p + 2]!;
      rgba[out + 3] = pixels[p + 3]!;
    } else if (colorType === 2) {
      rgba[out] = pixels[p]!;
      rgba[out + 1] = pixels[p + 1]!;
      rgba[out + 2] = pixels[p + 2]!;
      rgba[out + 3] = 255;
    } else if (colorType === 0) {
      const gray = pixels[p]!;
      rgba[out] = gray;
      rgba[out + 1] = gray;
      rgba[out + 2] = gray;
      rgba[out + 3] = 255;
    } else if (colorType === 4) {
      const gray = pixels[p]!;
      rgba[out] = gray;
      rgba[out + 1] = gray;
      rgba[out + 2] = gray;
      rgba[out + 3] = pixels[p + 1]!;
    } else {
      const index = pixels[p]!;
      const pal = palette!;
      rgba[out] = pal[index * 3] ?? 0;
      rgba[out + 1] = pal[index * 3 + 1] ?? 0;
      rgba[out + 2] = pal[index * 3 + 2] ?? 0;
      rgba[out + 3] = transparency && index < transparency.byteLength ? transparency[index]! : 255;
    }
  }
  return { width, height, data: rgba };
}
