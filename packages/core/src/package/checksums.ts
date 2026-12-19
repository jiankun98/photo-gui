import { sha256OfBytes } from '../shared/hash.js';

export const CHECKSUMS_FILE = 'checksums.sha256';

/** `<sha256>  <path>` per line, sorted by path, never including the checksum file itself. */
export function buildChecksums(files: Map<string, Uint8Array>): string {
  const lines: string[] = [];
  for (const path of [...files.keys()].sort()) {
    if (path === CHECKSUMS_FILE) continue;
    lines.push(`${sha256OfBytes(files.get(path)!)}  ${path}`);
  }
  return `${lines.join('\n')}\n`;
}

export interface ParsedChecksums {
  entries: Map<string, string>;
  malformed: string[];
}

export function parseChecksums(text: string): ParsedChecksums {
  const entries = new Map<string, string>();
  const malformed: string[] = [];
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (line === '') continue;
    const match = /^([a-f0-9]{64})\s\s(.+)$/.exec(line);
    if (!match) {
      malformed.push(line);
      continue;
    }
    entries.set(match[2]!, match[1]!);
  }
  return { entries, malformed };
}
