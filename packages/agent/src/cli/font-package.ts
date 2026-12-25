import fs from 'node:fs/promises';
import path from 'node:path';
import { sha256OfBytes } from '@canvas-gui/core/schema';
import { readFontNames } from '@canvas-gui/formats-shared';
import { resolveFontAssetForStyle, type ConvertResult } from '@canvas-gui/formats-convert';

type UddDoc = ConvertResult['document'];
type FontAsset = NonNullable<UddDoc['assets']['fonts']>[number];
type TextStyleLike = { fontFamily?: string; fontWeight?: number; fontStyle?: string };

export interface FontPackageStoreLike {
  get(sha256: string): Promise<{ bytes: Uint8Array } | undefined>;
}

export interface FontPackageManifestFont {
  postScriptName: string;
  file: string;
  family: string;
  origin: 'document' | 'resolved';
  sha256: string;
  byteLength: number;
  glyphCount?: number;
  cjkMappedCount: number;
  /** Heuristic hint: embedded CJK font with few CJK ideographs or very few glyphs total. */
  possiblySubset: boolean;
  embeddingPermission: 'installable' | 'editable' | 'print-preview' | 'restricted' | 'unknown';
  licenseRestricted: boolean;
  layerCount: number;
  sampleLayers: string[];
  /** Set when fallback resolution returned a different face (e.g. only another weight installed). */
  resolvedAsPostScriptName?: string;
}

export interface FontPackageManifest {
  version: 1;
  psdFileName: string;
  fontCount: number;
  missingCount: number;
  fonts: FontPackageManifestFont[];
  missing: { family: string; postScriptName?: string; weight?: number; layerCount: number; sampleLayers: string[] }[];
}

export interface FontPackageReport {
  directory: string;
  fontDirectory: string;
  mapPath: string;
  guidePath: string;
  fontCount: number;
  missingCount: number;
  missing: FontPackageManifest['missing'];
  possiblySubsetFonts: string[];
  restrictedFonts: string[];
}

export interface FontPackageOptions {
  directory: string;
  psdFileName?: string;
  document: UddDoc;
  store?: FontPackageStoreLike;
  /** Exact font binaries actually used by Txt2 composition (from `onFontUsed`), keyed by PostScript name. */
  usedFonts?: Map<string, { name: string; bytes: Uint8Array; origin: 'document' | 'resolved' }>;
  resolveFontBytes?: (query: { family: string; postScriptName?: string; weight?: number }) => Promise<Uint8Array | undefined>;
}

function tableMap(bytes: Uint8Array): { view: DataView; tables: Map<string, number> } | undefined {
  if (bytes.byteLength < 12) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const numTables = view.getUint16(4);
  const tables = new Map<string, number>();
  for (let i = 0; i < numTables; i += 1) {
    const pos = 12 + i * 16;
    if (pos + 16 > bytes.byteLength) return undefined;
    const tag = String.fromCharCode(...bytes.subarray(pos, pos + 4));
    tables.set(tag, view.getUint32(pos + 8));
  }
  return { view, tables };
}

function countCjkMapped(bytes: Uint8Array): number {
  const info = tableMap(bytes);
  const cmap = info?.tables.get('cmap');
  if (!info || cmap === undefined || cmap + 4 > bytes.byteLength) return 0;
  const { view } = info;
  let selected = -1, rank = 0;
  const count = view.getUint16(cmap + 2);
  for (let i = 0; i < count; i += 1) {
    const pos = cmap + 4 + i * 8;
    if (pos + 8 > bytes.byteLength) return 0;
    const platform = view.getUint16(pos), encoding = view.getUint16(pos + 2), start = cmap + view.getUint32(pos + 4);
    if (platform !== 0 && !(platform === 3 && (encoding === 1 || encoding === 10))) continue;
    if (start + 4 > bytes.byteLength) continue;
    const format = view.getUint16(start);
    if ((format === 4 || format === 12) && format > rank) { selected = start; rank = format; }
  }
  if (selected < 0) return 0;
  let found = 0;
  if (rank === 12) {
    const groups = view.getUint32(selected + 12);
    for (let g = 0; g < groups; g += 1) {
      const p = selected + 16 + g * 12;
      if (p + 12 > bytes.byteLength) break;
      const start = view.getUint32(p), end = view.getUint32(p + 4), gid = view.getUint32(p + 8);
      if (end < 0x4e00 || start > 0x9fff || gid === 0) continue;
      found += Math.min(end, 0x9fff) - Math.max(start, 0x4e00) + 1;
    }
    return found;
  }
  const size = view.getUint16(selected + 6);
  if (size % 2) return 0;
  const segN = size / 2, endO = selected + 14, startO = endO + 2 * segN + 2, deltaO = startO + 2 * segN, rangeO = deltaO + 2 * segN;
  for (let s = 0; s < segN; s += 1) {
    const segEnd = view.getUint16(endO + 2 * s), segStart = view.getUint16(startO + 2 * s);
    if (segEnd < 0x4e00 || segEnd === 0xffff || segStart > 0x9fff) continue;
    const lo = Math.max(segStart, 0x4e00), hi = Math.min(segEnd, 0x9fff);
    for (let cp = lo; cp <= hi; cp += 1) {
      const delta = view.getInt16(deltaO + 2 * s), offset = view.getUint16(rangeO + 2 * s);
      if (!offset) { if (((cp + delta) & 0xffff) !== 0) found += 1; }
      else {
        const addr = rangeO + 2 * s + offset + 2 * (cp - segStart);
        if (addr + 2 <= bytes.byteLength) {
          const id = view.getUint16(addr);
          if (id && ((id + delta) & 0xffff) !== 0) found += 1;
        }
      }
    }
  }
  return found;
}

function sfntSummary(bytes: Uint8Array) {
  const info = tableMap(bytes);
  const glyphCount = info?.tables.get('maxp') !== undefined ? info.view.getUint16(info.tables.get('maxp')! + 4) : undefined;
  const fsType = info?.tables.get('OS/2') !== undefined ? info.view.getUint16(info.tables.get('OS/2')! + 8) : undefined;
  const embeddingPermission: FontPackageManifestFont['embeddingPermission'] =
    fsType === undefined ? 'unknown'
      : (fsType & 0x0002) !== 0 ? 'restricted'
      : (fsType & 0x0008) !== 0 ? 'editable'
      : (fsType & 0x0004) !== 0 ? 'print-preview'
      : 'installable';
  const cjkMappedCount = countCjkMapped(bytes);
  return {
    isOtf: Boolean(info && (info.tables.has('CFF ') || info.tables.has('CFF2'))),
    ...(glyphCount !== undefined ? { glyphCount } : {}),
    cjkMappedCount,
    possiblySubset: (cjkMappedCount > 0 && cjkMappedCount < 3000) || (glyphCount !== undefined && glyphCount < 96),
    embeddingPermission,
    licenseRestricted: embeddingPermission === 'restricted'
  };
}

function safeName(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || 'font';
}

interface NeededFont {
  key: string;
  family: string;
  postScriptName?: string;
  weight?: number;
  asset?: FontAsset;
  layerNames: Set<string>;
}

function collectNeededFonts(document: UddDoc): Map<string, NeededFont> {
  const needed = new Map<string, NeededFont>();
  const fonts = document.assets.fonts ?? [];
  function visit(node: Record<string, unknown>) {
    if (node.kind === 'text' && node.text && typeof node.text === 'object') {
      const runs = (node.text as { runs?: { style?: TextStyleLike }[] }).runs;
      const style = runs?.[0]?.style;
      const asset = resolveFontAssetForStyle(style, fonts);
      const family = asset?.family ?? style?.fontFamily;
      const postScriptName = asset?.postScriptName;
      const key = postScriptName ?? family ?? '';
      if (key) {
        let entry = needed.get(key);
        if (!entry) {
          entry = {
            key, family: family ?? key,
            ...(postScriptName ? { postScriptName } : {}),
            ...((style?.fontWeight ?? asset?.weight) !== undefined ? { weight: style?.fontWeight ?? asset?.weight } : {}),
            ...(asset ? { asset } : {}),
            layerNames: new Set<string>()
          };
          needed.set(key, entry);
        }
        entry.layerNames.add(typeof node.name === 'string' && node.name ? node.name : String(node.id ?? key));
      }
    }
    const children = node.children;
    if (Array.isArray(children)) for (const child of children) visit(child as Record<string, unknown>);
  }
  for (const page of document.pages) {
    const frameChildren = (page as unknown as { frame?: unknown; children?: unknown[] }).children ?? [];
    for (const child of frameChildren) visit(child as Record<string, unknown>);
  }
  return needed;
}

/**
 * Writes a companion font delivery package for a PSD:
 * - `fonts/` font binaries that match Txt2 glyph IDs (`usedFonts` when available),
 * - `fonts-map.json` machine-readable PostScript-name mapping and coverage metadata,
 * - `安装说明.md` install and PostScript mapping instructions.
 */
export async function writeFontPackage(options: FontPackageOptions): Promise<FontPackageReport> {
  const fontsDir = path.join(options.directory, 'fonts');
  await fs.mkdir(fontsDir, { recursive: true });
  const needed = collectNeededFonts(options.document);
  const used = options.usedFonts ?? new Map<string, { name: string; bytes: Uint8Array; origin: 'document' | 'resolved' }>();
  const consumedUsed = new Set<string>();
  const wantedPostScriptNames = new Set<string>();

  interface Candidate {
    postScriptName: string;
    family: string;
    bytes: Uint8Array;
    origin: 'document' | 'resolved';
    layerNames: string[];
    resolvedAsPostScriptName?: string;
  }
  const candidates = new Map<string, Candidate>();
  const missing: FontPackageManifest['missing'] = [];

  function addCandidate(c: Candidate) {
    const key = c.postScriptName.toLowerCase();
    const prev = candidates.get(key);
    if (prev) {
      prev.layerNames = [...new Set([...prev.layerNames, ...c.layerNames])];
      return;
    }
    candidates.set(key, c);
  }

  for (const n of needed.values()) {
    const wantedPs = n.postScriptName ?? (n.key !== n.family ? n.key : undefined) ?? n.key;
    let matchedUsedKey: string | undefined;
    for (const u of used.values()) {
      if (u.name === wantedPs || (n.postScriptName && u.name === n.postScriptName)) { matchedUsedKey = u.name; break; }
    }
    if (!matchedUsedKey) {
      // Match Txt2 fonts by exact PostScript name first; never merge distinct weights of the same family.
      for (const [mapKey, u] of used) {
        if (mapKey === n.postScriptName) { matchedUsedKey = u.name; break; }
      }
    }
    if (matchedUsedKey) {
      const u = used.get(matchedUsedKey)!;
      consumedUsed.add(matchedUsedKey);
      wantedPostScriptNames.add(u.name);
      addCandidate({ postScriptName: u.name, family: n.family, bytes: u.bytes, origin: u.origin, layerNames: [...n.layerNames] });
      continue;
    }
    let bytes: Uint8Array | undefined;
    let origin: 'document' | 'resolved' = 'document';
    if (n.asset?.sha256 && options.store) {
      const stored = await options.store.get(n.asset.sha256);
      if (stored) bytes = stored.bytes;
    }
    const psHint = n.postScriptName ?? (!n.family.includes(' ') ? n.family : undefined);
    if (!bytes && options.resolveFontBytes) {
      const resolved = await options.resolveFontBytes({
        family: n.family,
        ...(psHint ? { postScriptName: psHint } : {}),
        ...(n.weight !== undefined ? { weight: n.weight } : {})
      });
      if (resolved) { bytes = resolved; origin = 'resolved'; }
    }
    if (!bytes) {
      missing.push({
        family: n.family, ...(psHint ? { postScriptName: psHint } : {}),
        ...(n.weight !== undefined ? { weight: n.weight } : {}),
        layerCount: n.layerNames.size, sampleLayers: [...n.layerNames].slice(0, 10)
      });
      continue;
    }
    const resolvedPs = readFontNames(bytes)?.postScriptName;
    const entryPs = resolvedPs ?? n.postScriptName ?? n.key;
    addCandidate({
      postScriptName: entryPs, family: n.family, bytes, origin, layerNames: [...n.layerNames],
      ...(n.postScriptName && resolvedPs && resolvedPs !== n.postScriptName ? { resolvedAsPostScriptName: resolvedPs } : {})
    });
  }

  // Keep any Txt2-used font binaries that did not match a text node walk (never lose glyph consistency).
  for (const [mapKey, u] of used) {
    if (consumedUsed.has(mapKey) || candidates.has(u.name.toLowerCase())) continue;
    addCandidate({ postScriptName: u.name, family: u.name, bytes: u.bytes, origin: u.origin, layerNames: [] });
  }

  const manifestFonts: FontPackageManifestFont[] = [];
  const usedFiles = new Set<string>();
  for (const c of [...candidates.values()].sort((a, b) => a.postScriptName.localeCompare(b.postScriptName))) {
    const summary = sfntSummary(c.bytes);
    const base = safeName(c.postScriptName);
    let fileName = `${base}.${summary.isOtf ? 'otf' : 'ttf'}`;
    let suffix = 2;
    while (usedFiles.has(fileName.toLowerCase())) fileName = `${base}-${suffix++}.${summary.isOtf ? 'otf' : 'ttf'}`;
    usedFiles.add(fileName.toLowerCase());
    await fs.writeFile(path.join(fontsDir, fileName), c.bytes);
    const names = readFontNames(c.bytes);
    manifestFonts.push({
      postScriptName: c.postScriptName,
      file: `fonts/${fileName}`,
      family: names?.family ?? c.family,
      origin: c.origin,
      sha256: sha256OfBytes(c.bytes),
      byteLength: c.bytes.byteLength,
      ...(summary.glyphCount !== undefined ? { glyphCount: summary.glyphCount } : {}),
      cjkMappedCount: summary.cjkMappedCount,
      possiblySubset: summary.possiblySubset,
      embeddingPermission: summary.embeddingPermission,
      licenseRestricted: summary.licenseRestricted,
      layerCount: c.layerNames.length,
      sampleLayers: c.layerNames.slice(0, 10),
      ...(c.resolvedAsPostScriptName ? { resolvedAsPostScriptName: c.resolvedAsPostScriptName } : {})
    });
  }

  const psdFileName = options.psdFileName ?? 'design.psd';
  const manifest: FontPackageManifest = {
    version: 1,
    psdFileName,
    fontCount: manifestFonts.length,
    missingCount: missing.length,
    fonts: manifestFonts,
    missing
  };
  const mapPath = path.join(options.directory, 'fonts-map.json');
  const guidePath = path.join(options.directory, '安装说明.md');
  await fs.writeFile(mapPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  const guideLines = [
    `# ${psdFileName} 配套字体安装说明`,
    '',
    '## 使用方法（先装字体，再打开 PSD）',
    '',
    '1. 先解压/保留本文件夹结构，不要只拷贝 PSD。',
    '2. Windows：进入 `fonts/` 目录，全选 `.ttf` / `.otf` 文件 → 右键选择“为所有用户安装”（或“安装”）。',
    '3. macOS：全选字体文件 → 右键“打开”用字体册安装。',
    '4. **安装完成后重启 Photoshop**（若 PS 已打开），再打开 PSD。字体名称以 PostScript 名匹配，不要只看显示名。',
    '5. 文字层是可编辑文字；Txt2 排版里的字形编号与本次附带字体文件一一对应。**请勿换成同名但不同版本/来源的字体文件**，否则字重或个别字形可能串号。',
    '',
    '## PostScript 名与字体文件对照表',
    '',
    '| PostScript 名（PS 匹配依据） | 字体文件 | 字族 | 来源 | 字形数 | CJK 汉字覆盖 | 子集风险 | 授权嵌入级别 |',
    '| --- | --- | --- | --- | ---: | ---: | --- | --- |',
    ...manifestFonts.map(f =>
      `| \`${f.postScriptName}\` | \`${f.file}\` | ${f.family} | ${f.origin === 'resolved' ? '本机完整字体' : '设计包内字体'} | ${f.glyphCount ?? '-'} | ${f.cjkMappedCount} | ${f.possiblySubset ? '可能为子集（缺字风险）' : '完整或未见子集迹象'} | ${f.embeddingPermission} |`
    ),
    '',
    ...(missing.length ? [
      '## 未能收集到字体文件的字体（需另行获取并安装）',
      '',
      ...missing.map(m => `- ${m.postScriptName ? `\`${m.postScriptName}\`` : m.family}（字族 ${m.family}${m.weight ? `，字重 ${m.weight}` : ''}，涉及 ${m.layerCount} 个文字层：${m.sampleLayers.join('、')}）`),
      ''
    ] : []),
    '## 注意事项',
    '',
    '- **子集字体**：标有“子集风险”的字体来自设计包内嵌子集，只包含设计稿里用到的少量汉字/字形；改稿输入新汉字前，建议换用同字体的完整版（并同步重新导出 PSD）。',
    '- **授权**：`embeddingPermission = restricted` 的字体在字体元数据中声明了受限嵌入许可（`OS/2.fsType`），分发或商业使用前请确认字体授权。',
    `- 机器可读清单见同目录 \`fonts-map.json\`（共 ${manifest.fontCount} 个字体文件，缺失 ${manifest.missingCount} 项）。`,
    ''
  ];
  await fs.writeFile(guidePath, guideLines.join('\n'), 'utf8');

  return {
    directory: options.directory,
    fontDirectory: fontsDir,
    mapPath,
    guidePath,
    fontCount: manifest.fontCount,
    missingCount: manifest.missingCount,
    missing: manifest.missing,
    possiblySubsetFonts: manifestFonts.filter(f => f.possiblySubset).map(f => f.postScriptName),
    restrictedFonts: manifestFonts.filter(f => f.licenseRestricted).map(f => f.postScriptName)
  };
}
