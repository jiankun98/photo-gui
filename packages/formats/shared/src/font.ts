/**
 * 字体文件 name 表读取（纯字节解析，浏览器/Worker 安全）。
 *
 * 为什么需要：设计工具之间靠 **PostScript 名**匹配字体，而不是显示用的 family 名。
 * 上游流程（子集化 API）常常把包内登记的 family 改成哈希串或与字体内部名不一致，
 * 导致 PSD/Sketch 写出的字体引用在 Photoshop/Figma 里被判定为"缺字体"——
 * 即使对方已经安装了同一个字体文件。
 *
 * 这里只读 name 表，不做子集化、命名改写或任何字节修改：
 * 让文档去匹配字体，而不是改字体去匹配文档（改写商业字体名称有授权与签名风险）。
 */

export interface FontNames {
  /** nameID 1：字体族名。 */
  family?: string;
  /** nameID 2：子族名（Regular / Bold / W4S …）。 */
  subfamily?: string;
  /** nameID 4：完整名。 */
  fullName?: string;
  /** nameID 5：字体版本，供 PSD 排版引擎核对字体。 */
  version?: string;
  /** nameID 6：PostScript 名——设计工具匹配字体的主键。 */
  postScriptName?: string;
  /** nameID 16：排版族名（可变字体或多字重族时比 nameID 1 更准确）。 */
  typographicFamily?: string;
  /** nameID 17：排版子族名。 */
  typographicSubfamily?: string;
}

const NAME_IDS = {
  family: 1,
  subfamily: 2,
  fullName: 4,
  version: 5,
  postScriptName: 6,
  typographicFamily: 16,
  typographicSubfamily: 17
} as const;

type NameKey = keyof typeof NAME_IDS;

function readUint16(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! << 8) | bytes[offset + 1]!;
}

function readUint32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) >>> 0) +
    ((bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!)
  );
}

function readTag(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset]!,
    bytes[offset + 1]!,
    bytes[offset + 2]!,
    bytes[offset + 3]!
  );
}

/**
 * 读取 TTF/OTF 的 name 表。
 *
 * 只接受 `sfnt` 容器（TrueType / OpenType）；WOFF/WOFF2 需要先解压，
 * 这里返回 undefined，由调用方决定如何处理。
 */
export function readFontNames(bytes: Uint8Array): FontNames | undefined {
  if (bytes.byteLength < 12) return undefined;
  const version = readUint32(bytes, 0);
  // 0x00010000 TrueType、'OTTO' CFF OpenType、'true' Apple TrueType
  const isSfnt =
    version === 0x00010000 ||
    readTag(bytes, 0) === 'OTTO' ||
    readTag(bytes, 0) === 'true';
  if (!isSfnt) return undefined;

  const tableCount = readUint16(bytes, 4);
  let nameOffset = -1;
  for (let i = 0; i < tableCount; i += 1) {
    const record = 12 + i * 16;
    if (record + 16 > bytes.byteLength) return undefined;
    if (readTag(bytes, record) === 'name') {
      nameOffset = readUint32(bytes, record + 8);
      break;
    }
  }
  if (nameOffset < 0 || nameOffset + 6 > bytes.byteLength) return undefined;

  const count = readUint16(bytes, nameOffset + 2);
  const stringStorage = nameOffset + readUint16(bytes, nameOffset + 4);
  const out: FontNames = {};
  let postScriptPriority = -1;
  let versionPriority = -1;

  for (let i = 0; i < count; i += 1) {
    const record = nameOffset + 6 + i * 12;
    if (record + 12 > bytes.byteLength) break;
    const platformId = readUint16(bytes, record);
    const nameId = readUint16(bytes, record + 6);
    const length = readUint16(bytes, record + 8);
    const offset = readUint16(bytes, record + 10);
    const start = stringStorage + offset;
    if (start + length > bytes.byteLength) continue;

    const key = (Object.keys(NAME_IDS) as NameKey[]).find((k) => NAME_IDS[k] === nameId);
    if (!key) continue;

    const raw = bytes.subarray(start, start + length);
    let value: string;
    if (platformId === 3 || platformId === 0) {
      // Windows / Unicode：UTF-16BE
      let text = '';
      for (let j = 0; j + 1 < raw.length; j += 2) {
        text += String.fromCharCode((raw[j]! << 8) | raw[j + 1]!);
      }
      value = text;
    } else {
      value = String.fromCharCode(...raw);
    }

    const trimmed = value.replace(/\0/g, '').trim();
    if (trimmed === '') continue;
    if (key === 'version' || key === 'postScriptName') {
      const languageId = readUint16(bytes, record + 4);
      const priority = platformId === 3 ? (languageId === 0x0409 ? 3 : 2) : platformId === 0 ? 1 : 0;
      if (key === 'version') {
        if (priority > versionPriority) {
          out.version = trimmed;
          versionPriority = priority;
        }
        continue;
      }
      // SimHei 等字体的本地化 nameID 6 可能是显示名。优先选用合法的 PostScript 标识符。
      if (!/^[!-~]{1,63}$/.test(trimmed) || /[\[\](){}<>\/%]/.test(trimmed)) continue;
      if (priority > postScriptPriority) {
        out.postScriptName = trimmed;
        postScriptPriority = priority;
      }
      continue;
    }
    // 优先保留 Windows 平台记录；Mac 记录只作为兜底（同一 nameID 可能出现两次）。
    if (out[key] === undefined || platformId === 3) out[key] = trimmed;
  }

  return out;
}

/** 导出设计格式时优先使用的族名：排版族名 > 族名。 */
export function preferredFontFamily(names: FontNames | undefined): string | undefined {
  if (!names) return undefined;
  const candidate = names.typographicFamily ?? names.family;
  return candidate && candidate.trim() !== '' ? candidate.trim() : undefined;
}

/** Read horizontal font metrics as fractions of an em from an SFNT font. */
export function readFontMetrics(bytes: Uint8Array): { ascent: number; descent: number; lineGap: number } | undefined {
  if (bytes.byteLength < 12) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const signature = view.getUint32(0);
  if (signature !== 0x00010000 && signature !== 0x4f54544f && signature !== 0x74727565) return undefined;
  const count = view.getUint16(4);
  let head = -1;
  let hhea = -1;
  for (let index = 0; index < count; index += 1) {
    const offset = 12 + index * 16;
    if (offset + 16 > bytes.byteLength) return undefined;
    const tag = view.getUint32(offset);
    const start = view.getUint32(offset + 8);
    const length = view.getUint32(offset + 12);
    if (start + length > bytes.byteLength) continue;
    if (tag === 0x68656164 && length >= 20) head = start;
    if (tag === 0x68686561 && length >= 10) hhea = start;
  }
  if (head < 0 || hhea < 0) return undefined;
  const units = view.getUint16(head + 18);
  if (!units) return undefined;
  return {
    ascent: view.getInt16(hhea + 4) / units,
    descent: -view.getInt16(hhea + 6) / units,
    lineGap: view.getInt16(hhea + 8) / units
  };
}
