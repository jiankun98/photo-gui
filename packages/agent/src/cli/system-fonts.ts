import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { readFontNames } from '@canvas-gui/formats-shared';

export interface SystemFontQuery {
  family: string;
  postScriptName?: string;
  weight?: number;
}

interface SystemFontRecord {
  filePath: string;
  postScriptName?: string;
  family?: string;
  typographicFamily?: string;
  subfamily?: string;
  weightClass?: number;
  italic?: boolean;
}

// Locale-independent weight/italic from OS/2 and head (nameID 2 can be localized, e.g. 'Gras').
function readSfntStyleFlags(bytes: Uint8Array): { weightClass?: number; italic: boolean } {
  const result: { weightClass?: number; italic: boolean } = { italic: false };
  if (bytes.byteLength < 12) return result;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const numTables = view.getUint16(4);
  for (let i = 0; i < numTables; i += 1) {
    const pos = 12 + i * 16;
    if (pos + 16 > bytes.byteLength) return result;
    const tag = view.getUint32(pos), offset = view.getUint32(pos + 8);
    if (tag === 0x4f532f32 && offset + 64 <= bytes.byteLength) { // 'OS/2'
      const w = view.getUint16(offset + 4);
      if (w >= 100 && w <= 1000) result.weightClass = w;
      if ((view.getUint16(offset + 62) & 1) !== 0) result.italic = true;
    } else if (tag === 0x68656164 && offset + 46 <= bytes.byteLength) { // 'head'
      if ((view.getUint16(offset + 44) & 2) !== 0) result.italic = true;
    }
  }
  return result;
}

function subfamilyWeight(subfamily: string | undefined): number | undefined {
  if (!subfamily) return undefined;
  const s = subfamily.toLowerCase();
  if (s.includes('thin') || /\bw1\b/.test(s)) return 100;
  if (s.includes('extralight') || s.includes('ultralight') || /\bw2\b/.test(s)) return 200;
  if (s.includes('light') || /\bw3\b/.test(s)) return 300;
  if (s.includes('medium') || /\bw5\b/.test(s)) return 500;
  if (s.includes('semibold') || s.includes('demibold') || /\bw6\b/.test(s)) return 600;
  if (s.includes('extrabold') || s.includes('ultrabold') || /\bw8\b/.test(s)) return 800;
  if (s.includes('heavy') || s.includes('black') || /\bw9\b/.test(s)) return 900;
  if (s.includes('bold') || /\bw7\b/.test(s)) return 700;
  if (s.includes('regular') || s.includes('roman') || s.includes('book') || s.includes('normal')) return 400;
  return undefined;
}

function fontDirectories(): string[] {
  const dirs: string[] = [];
  if (process.platform === 'win32') {
    const windir = process.env.WINDIR ?? 'C:\\Windows';
    dirs.push(path.join(windir, 'Fonts'));
    const local = process.env.LOCALAPPDATA;
    if (local) dirs.push(path.join(local, 'Microsoft', 'Windows', 'Fonts'));
  } else if (process.platform === 'darwin') {
    dirs.push('/System/Library/Fonts', '/Library/Fonts', path.join(os.homedir(), 'Library', 'Fonts'));
  } else {
    dirs.push('/usr/share/fonts', '/usr/local/share/fonts', path.join(os.homedir(), '.fonts'), path.join(os.homedir(), '.local/share/fonts'));
  }
  return dirs;
}

async function walkFontFiles(dir: string, depth: number, out: string[]): Promise<void> {
  if (depth > 4) return;
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkFontFiles(full, depth + 1, out);
    } else if (/\.(ttf|otf)$/i.test(entry.name)) {
      out.push(full);
    }
  }
}

/**
 * Creates a lazy Node-only resolver that maps PostScript / family names to installed
 * system font files. Used to generate Txt2 when a PSD has font names but no embedded
 * font binary in the asset store (PSD never embeds font binaries). Never mutates or
 * installs fonts; only reads files already present on disk.
 */
export function createSystemFontResolver(options?: { directories?: string[] }): (query: SystemFontQuery) => Promise<Uint8Array | undefined> {
  let indexPromise: Promise<SystemFontRecord[]> | undefined;
  const fileCache = new Map<string, Uint8Array | undefined>();

  async function buildIndex(): Promise<SystemFontRecord[]> {
    const files: string[] = [];
    for (const dir of options?.directories ?? fontDirectories()) await walkFontFiles(dir, 0, files);
    const records: SystemFontRecord[] = [];
    const chunkSize = 32;
    for (let i = 0; i < files.length; i += chunkSize) {
      const batch = files.slice(i, i + chunkSize);
      await Promise.all(batch.map(async (filePath) => {
        try {
          const bytes = new Uint8Array(await fs.readFile(filePath));
          if (bytes.byteLength < 12) return;
          const names = readFontNames(bytes);
          if (names?.postScriptName || names?.family) {
            const flags = readSfntStyleFlags(bytes);
            records.push({
              filePath,
              ...(names.postScriptName ? { postScriptName: names.postScriptName } : {}),
              ...(names.family ? { family: names.family } : {}),
              ...(names.typographicFamily ? { typographicFamily: names.typographicFamily } : {}),
              ...(names.subfamily ? { subfamily: names.subfamily } : {}),
              ...(flags.weightClass !== undefined ? { weightClass: flags.weightClass } : {}),
              italic: flags.italic
            });
          }
        } catch {
          // Ignore unreadable or non-SFNT entries.
        }
      }));
    }
    return records;
  }

  return async (query: SystemFontQuery) => {
    indexPromise ??= buildIndex();
    const records = await indexPromise;
    const norm = (s?: string) => (s ?? '').toLowerCase().replace(/\s+/g, '');
    const qFamily = norm(query.family);
    const qPs = norm(query.postScriptName);

    let candidates = qPs ? records.filter((r) => norm(r.postScriptName) === qPs) : [];
    if (!candidates.length) candidates = qFamily ? records.filter((r) => norm(r.postScriptName) === qFamily) : [];
    if (!candidates.length && qFamily) {
      candidates = records.filter((r) => norm(r.family) === qFamily);
      if (!candidates.length) candidates = records.filter((r) => norm(r.typographicFamily) === qFamily);
    }
    if (!candidates.length) return undefined;

    const targetWeight = query.weight ?? 400;
    const wantItalic = /italic|oblique/i.test(query.family) || /italic|oblique/i.test(query.postScriptName ?? '');
    const scoreOf = (r: SystemFontRecord): number => {
      const w = r.weightClass ?? subfamilyWeight(r.subfamily);
      const italicPenalty = Boolean(r.italic) === wantItalic ? 0 : 25;
      if (w !== undefined) return Math.abs(w - targetWeight) + italicPenalty;
      return (targetWeight === 400 ? 50 : 500) + italicPenalty;
    };
    let best = candidates[0]!;
    let bestScore = scoreOf(best);
    for (let i = 1; i < candidates.length; i += 1) {
      const r = candidates[i]!;
      const score = scoreOf(r);
      if (score < bestScore) { best = r; bestScore = score; }
    }

    if (!fileCache.has(best.filePath)) {
      try {
        fileCache.set(best.filePath, new Uint8Array(await fs.readFile(best.filePath)));
      } catch {
        fileCache.set(best.filePath, undefined);
      }
    }
    return fileCache.get(best.filePath);
  };
}
