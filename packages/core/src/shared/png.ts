/** Minimal, dependency-free PNG header reader shared by the Node and browser entries. */

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export interface PngSize {
  width: number;
  height: number;
}

export function readPngSize(bytes: Uint8Array): PngSize | undefined {
  if (bytes.byteLength < 24) return undefined;
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return undefined;
  }
  // IHDR chunk: length(4) type(4) width(4) height(4)
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (width <= 0 || height <= 0) return undefined;
  return { width, height };
}

export function isPng(bytes: Uint8Array): boolean {
  return readPngSize(bytes) !== undefined;
}
