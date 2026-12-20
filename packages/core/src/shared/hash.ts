import { sha256 } from '@noble/hashes/sha2';
import { sha1 } from '@noble/hashes/sha1';
import { bytesToHex } from '@noble/hashes/utils';

/** SHA-1 identifier used by Sketch for embedded image data. */
export function sha1OfBytes(bytes: Uint8Array): string {
  return bytesToHex(sha1(bytes));
}

/** SHA-256 hex digest. Pure JS so Node and browser entries share one implementation. */
export function sha256Hex(data: Uint8Array | string): string {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return bytesToHex(sha256(bytes));
}

export function sha256OfText(text: string): string {
  return sha256Hex(text);
}

export function sha256OfBytes(bytes: Uint8Array): string {
  return sha256Hex(bytes);
}
