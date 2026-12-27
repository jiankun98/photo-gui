/**
 * Byte-preserving native delta patch for an imported PSD v1 (8-bit RGB).
 *
 * Final layer order/structure follows the rebuilt export. For every rebuilt layer
 * slot that maps 1:1 to an unchanged UDD node (by original rawRef + shallow digest),
 * we splice the original raw record bytes and original channel blobs back in.
 * When the rebuilt document changes `Txt2`, copy the rebuilt `TySh` so `TextIndex`
 * matches it. Keep original text records if the layout is byte-identical or omitted.
 * Global header, color mode data, image resources, global mask section and the
 * original composite bytes are kept verbatim. Any mismatch falls back to rebuild.
 */

import { readPsd, type Layer, type Psd } from 'ag-psd';
import { sha256OfBytes } from '@canvas-gui/core/schema';
import type { AssetStore, UddDocument } from '@canvas-gui/document';
import { inspectPsdTextLayout } from './text-layout.js';
import { collectPsdLayerState, type PsdNativeOrigin } from './native-origin.js';

interface InfoBlock {
  key: string;
  start: number; // absolute offset of signature
  end: number; // absolute offset of next block start (includes trailing pad bytes)
  dataStart: number;
  dataLength: number;
  value?: number; // first uint32 of data for lsct/lyid
}

interface RawLayerRecord {
  recordBytes: Uint8Array;
  channels: Uint8Array[];
  sectionType?: number;
  lyId?: number;
  extraLenOffsetInRecord: number;
  extraPrefix: Uint8Array; // mask section + blending ranges + padded pascal name
  blocks: { block: InfoBlock; raw: Uint8Array }[];
}

export interface ParsedRawPsd {
  header: Uint8Array;
  colorModeData: Uint8Array;
  imageResources: Uint8Array;
  countValue: number;
  records: RawLayerRecord[];
  tailAfterLayerInfo: Uint8Array;
  tailPrefix: Uint8Array; // global layer mask section before global info blocks
  tailBlocks: { block: InfoBlock; raw: Uint8Array }[];
  composite: Uint8Array;
  refsInOrder: string[];
  refToRecord: Map<string, number>;
  recordToRef: (string | undefined)[];
}

function tag(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(bytes[offset]!, bytes[offset + 1]!, bytes[offset + 2]!, bytes[offset + 3]!);
}

function align(value: number, to: number): number {
  return Math.ceil(value / to) * to;
}

function concat(chunks: Uint8Array[]): Uint8Array {
  let length = 0;
  for (const chunk of chunks) length += chunk.byteLength;
  const out = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function u32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, false);
  return out;
}

function isBlockStart(bytes: Uint8Array, view: DataView, offset: number, limit: number): boolean {
  if (offset === limit) return true;
  if (offset < 0 || offset >= limit) return false;
  // Allow 1-3 trailing zero alignment bytes at the very end of the region.
  if (limit - offset <= 3) {
    let zeros = true;
    for (let i = offset; i < limit; i += 1) if (bytes[i] !== 0) { zeros = false; break; }
    if (zeros) return true;
  }
  if (offset + 12 > limit) return false;
  const sig = tag(bytes, offset);
  if (sig !== '8BIM' && sig !== '8B64') return false;
  const headerSize = sig === '8B64' ? 16 : 12;
  for (let i = 0; i < 4; i += 1) {
    const c = bytes[offset + 4 + i]!;
    if (c < 32 || c > 126) return false;
  }
  const len = view.getUint32(offset + headerSize - 4, false);
  return offset + headerSize + len <= limit;
}

function parseInfoBlocks(
  bytes: Uint8Array,
  view: DataView,
  start: number,
  end: number
): { block: InfoBlock; raw: Uint8Array }[] | undefined {
  const out: { block: InfoBlock; raw: Uint8Array }[] = [];
  let pos = start;
  let guard = 0;
  while (pos < end) {
    if (++guard > 100000) return undefined;
    if (pos + 12 > end) {
      // Allow trailing zero padding at the end of the region.
      for (let i = pos; i < end; i += 1) if (bytes[i] !== 0) return undefined;
      break;
    }
    const sig = tag(bytes, pos);
    if (sig !== '8BIM' && sig !== '8B64') {
      // Trailing zeros only.
      let allZero = true;
      for (let i = pos; i < end; i += 1) if (bytes[i] !== 0) { allZero = false; break; }
      if (allZero) break;
      return undefined;
    }
    const headerSize = sig === '8B64' ? 16 : 12;
    const len = view.getUint32(pos + headerSize - 4, false);
    if (pos + headerSize + len > end) return undefined;
    const exact = pos + headerSize + len;
    const candidates = [...new Set([align(exact, 4), exact, align(exact, 2)])];
    const next = candidates.find((candidate) => isBlockStart(bytes, view, candidate, end));
    if (next === undefined) return undefined;
    const dataStart = pos + headerSize;
    out.push({
      block: {
        key: tag(bytes, pos + 4),
        start: pos,
        end: next,
        dataStart,
        dataLength: len,
        value: len >= 4 ? view.getUint32(dataStart, false) : undefined
      },
      raw: bytes.slice(pos, next)
    });
    pos = next;
  }
  return out;
}

function parseRecordExtra(
  bytes: Uint8Array,
  view: DataView,
  extraStart: number,
  extraEnd: number
): { sectionType?: number; lyId?: number; extraPrefix: Uint8Array; blocks: { block: InfoBlock; raw: Uint8Array }[] } | undefined {
  if (extraStart + 8 > extraEnd) return undefined;
  const maskLength = view.getUint32(extraStart, false);
  const blendCandidates = [extraStart + 4 + maskLength, extraStart + 4 + align(maskLength, 4)];
  for (const blendStart of [...new Set(blendCandidates)]) {
    if (blendStart + 4 > extraEnd) continue;
    const blendLength = view.getUint32(blendStart, false);
    const nameStart = blendStart + 4 + blendLength;
    if (nameStart + 1 > extraEnd) continue;
    const nameLength = bytes[nameStart]!;
    const blocksStart = nameStart + align(nameLength + 1, 4);
    if (blocksStart > extraEnd) continue;
    const blocks = parseInfoBlocks(bytes, view, blocksStart, extraEnd);
    if (!blocks) continue;
    const lsct = blocks.find((b) => b.block.key === 'lsct' || b.block.key === 'lsdk')?.block;
    const lyId = blocks.find((b) => b.block.key === 'lyid')?.block.value;
    return {
      ...(lsct?.value !== undefined ? { sectionType: lsct.value } : {}),
      ...(lyId !== undefined ? { lyId } : {}),
      extraPrefix: bytes.slice(extraStart, blocksStart),
      blocks
    };
  }
  return undefined;
}

function rebuildRecordBytes(
  record: RawLayerRecord,
  update: {
    replaceBlockRaw?: { key: string; raw: Uint8Array };
    upsertDataBlock?: { key: string; data: Uint8Array };
  }
): Uint8Array {
  const parts: Uint8Array[] = [record.extraPrefix];
  let replaced = false;
  let upserted = false;
  for (const { block, raw } of record.blocks) {
    if (update.replaceBlockRaw && block.key === update.replaceBlockRaw.key) {
      parts.push(update.replaceBlockRaw.raw);
      replaced = true;
      continue;
    }
    if (update.upsertDataBlock && block.key === update.upsertDataBlock.key) {
      parts.push(makeDataBlock(update.upsertDataBlock.key, update.upsertDataBlock.data));
      upserted = true;
      continue;
    }
    parts.push(raw);
  }
  if (update.replaceBlockRaw && !replaced) parts.push(update.replaceBlockRaw.raw);
  if (update.upsertDataBlock && !upserted) {
    parts.push(makeDataBlock(update.upsertDataBlock.key, update.upsertDataBlock.data));
  }
  const body = concat(parts);
  const padded = new Uint8Array(align(body.byteLength, 4));
  padded.set(body);
  return concat([
    record.recordBytes.slice(0, record.extraLenOffsetInRecord),
    u32(padded.byteLength),
    padded
  ]);
}

function makeDataBlock(key: string, data: Uint8Array): Uint8Array {
  const padded = new Uint8Array(align(data.byteLength, 4));
  padded.set(data);
  return concat([new TextEncoder().encode(`8BIM${key}`), u32(data.byteLength), padded]);
}

function parseRawPsd(bytes: Uint8Array): ParsedRawPsd | undefined {
  if (bytes.byteLength < 26 || tag(bytes, 0) !== '8BPS') return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (offset: number): number => view.getUint16(offset, false);
  const i16 = (offset: number): number => view.getInt16(offset, false);
  const uval32 = (offset: number): number => view.getUint32(offset, false);
  const version = u16(4);
  const bitsPerChannel = u16(22);
  const colorMode = u16(24);
  if (version !== 1 || bitsPerChannel !== 8 || colorMode !== 3) return undefined;

  const header = bytes.slice(0, 26);
  let p = 26;
  if (p + 4 > bytes.byteLength) return undefined;
  const colorLength = uval32(p);
  if (p + 4 + colorLength > bytes.byteLength) return undefined;
  const colorModeData = bytes.slice(p, p + 4 + colorLength);
  p += 4 + colorLength;

  if (p + 4 > bytes.byteLength) return undefined;
  const resourceLength = uval32(p);
  if (p + 4 + resourceLength > bytes.byteLength) return undefined;
  const imageResources = bytes.slice(p, p + 4 + resourceLength);
  p += 4 + resourceLength;

  if (p + 4 > bytes.byteLength) return undefined;
  const layerMaskLength = uval32(p);
  const layerMaskStart = p + 4;
  const layerMaskEnd = layerMaskStart + layerMaskLength;
  if (layerMaskLength < 4 || layerMaskEnd > bytes.byteLength) return undefined;

  const layerInfoLength = uval32(layerMaskStart);
  const layerInfoStart = layerMaskStart + 4;
  const layerInfoEnd = layerInfoStart + layerInfoLength;
  if (layerInfoLength < 2 || layerInfoEnd > layerMaskEnd) return undefined;
  let cursor = layerInfoStart;
  const countValue = i16(cursor);
  cursor += 2;
  const count = Math.abs(countValue);
  if (!Number.isInteger(count) || count <= 0 || count > 10000) return undefined;

  const records: RawLayerRecord[] = [];
  const channelLengths: number[][] = [];
  for (let i = 0; i < count; i += 1) {
    const start = cursor;
    if (cursor + 34 > layerInfoEnd) return undefined;
    cursor += 16;
    const channelCount = u16(cursor);
    cursor += 2;
    if (channelCount < 0 || channelCount > 56) return undefined;
    const lengths: number[] = [];
    for (let c = 0; c < channelCount; c += 1) {
      if (cursor + 6 > layerInfoEnd) return undefined;
      cursor += 2; // channel id
      lengths.push(uval32(cursor));
      cursor += 4;
    }
    if (cursor + 12 > layerInfoEnd) return undefined;
    cursor += 12; // blend signature/key + opacity/clipping/flags/filler
    const extraLenOffsetInRecord = cursor - start;
    const extraLength = uval32(cursor);
    cursor += 4;
    const extraStart = cursor;
    const extraEnd = extraStart + extraLength;
    if (extraEnd > layerInfoEnd) return undefined;
    const extra = parseRecordExtra(bytes, view, extraStart, extraEnd);
    if (!extra) return undefined;
    records.push({
      recordBytes: bytes.slice(start, extraEnd),
      channels: [],
      sectionType: extra.sectionType,
      lyId: extra.lyId,
      extraLenOffsetInRecord,
      extraPrefix: extra.extraPrefix,
      blocks: extra.blocks
    });
    channelLengths.push(lengths);
    cursor = extraEnd;
  }
  for (let i = 0; i < records.length; i += 1) {
    for (const length of channelLengths[i]!) {
      if (cursor + length > layerInfoEnd) return undefined;
      records[i]!.channels.push(bytes.slice(cursor, cursor + length));
      cursor += length;
    }
  }

  const tailAfterLayerInfo = bytes.slice(layerInfoEnd, layerMaskEnd);
  if (tailAfterLayerInfo.byteLength < 4) return undefined;
  const tailMaskLength = new DataView(
    tailAfterLayerInfo.buffer,
    tailAfterLayerInfo.byteOffset,
    tailAfterLayerInfo.byteLength
  ).getUint32(0, false);
  const tailBlocksStart = 4 + tailMaskLength;
  if (tailBlocksStart > tailAfterLayerInfo.byteLength) return undefined;
  const tailBlocksParsed = parseInfoBlocks(
    tailAfterLayerInfo,
    new DataView(tailAfterLayerInfo.buffer, tailAfterLayerInfo.byteOffset, tailAfterLayerInfo.byteLength),
    tailBlocksStart,
    tailAfterLayerInfo.byteLength
  );
  if (!tailBlocksParsed) return undefined;
  // Rebase block offsets to be relative to tailAfterLayerInfo.
  const tailBlocks = tailBlocksParsed.map(({ block, raw }) => ({
    raw,
    block: { ...block }
  }));
  // For slice replacements on tail we use indices into tailBlocks order instead of absolute offsets.
  const tailPrefix = tailAfterLayerInfo.slice(0, tailBlocksStart);
  const composite = bytes.slice(layerMaskEnd);

  const root = { recordIndex: -1, children: [] as { recordIndex: number; children: unknown[] }[] };
  const stack: typeof root[] = [root];
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const type = records[i]!.sectionType ?? 0;
    if (type === 1 || type === 2) {
      const node = { recordIndex: i, children: [] as typeof root.children };
      stack[stack.length - 1]!.children.unshift(node);
      stack.push(node as unknown as typeof root);
    } else if (type === 3) {
      if (stack.length > 1) stack.pop();
    } else {
      stack[stack.length - 1]!.children.unshift({ recordIndex: i, children: [] });
    }
  }
  const refsInOrder: string[] = [];
  const recordToRef: (string | undefined)[] = new Array(records.length);
  const refToRecord = new Map<string, number>();
  const walk = (nodes: { recordIndex: number; children: unknown[] }[], prefix: string): void => {
    nodes.forEach((node, index) => {
      const ref = `${prefix}/${index}`;
      refsInOrder.push(ref);
      refToRecord.set(ref, node.recordIndex);
      recordToRef[node.recordIndex] = ref;
      if (node.children.length > 0) {
        walk(node.children as { recordIndex: number; children: unknown[] }[], `${ref}/children`);
      }
    });
  };
  walk(root.children as { recordIndex: number; children: unknown[] }[], 'layers');
  // Ensure every non-divider record got a ref; otherwise structural mapping is ambiguous.
  if (refsInOrder.length !== records.filter((r) => (r.sectionType ?? 0) !== 3).length) return undefined;

  return {
    header,
    colorModeData,
    imageResources,
    countValue,
    records,
    tailAfterLayerInfo,
    tailPrefix,
    tailBlocks,
    composite,
    refsInOrder,
    refToRecord,
    recordToRef
  };
}

function rebuildTail(
  original: ParsedRawPsd,
  rebuilt: ParsedRawPsd,
  txt2Override?: Uint8Array | null
): Uint8Array | undefined {
  const rebuiltTxt2 = txt2Override !== undefined
    ? (txt2Override ? { raw: txt2Override } : undefined)
    : rebuilt.tailBlocks.find((b) => b.block.key === 'Txt2');
  const parts: Uint8Array[] = [original.tailPrefix];
  let sawOriginalTxt2 = false;
  for (const { block, raw } of original.tailBlocks) {
    if (block.key === 'Txt2') {
      sawOriginalTxt2 = true;
      if (rebuiltTxt2) parts.push(rebuiltTxt2.raw);
      continue;
    }
    parts.push(raw);
  }
  if (!sawOriginalTxt2 && rebuiltTxt2) parts.push(rebuiltTxt2.raw);
  const body = concat(parts);
  const padded = new Uint8Array(align(body.byteLength, 4));
  padded.set(body);
  return padded;
}

function isGroupSection(sectionType: number | undefined): boolean {
  return sectionType === 1 || sectionType === 2;
}

function countTextLayers(layers: Layer[] | undefined): number {
  let total = 0;
  for (const layer of layers ?? []) {
    if (layer.text) total += 1;
    total += countTextLayers(layer.children);
  }
  return total;
}

export interface NativeDeltaResult {
  bytes: Uint8Array;
  preservedLayers: number;
  rewrittenLayers: number;
  preservedMaskNodeIds: Set<string>;
}

export async function tryPatchNativeDelta(params: {
  document: UddDocument;
  origin: PsdNativeOrigin;
  store: AssetStore | undefined;
  rebuiltBytes: Uint8Array;
  /**
   * Maps each rebuilt layer's positional tree path (`layers/0`, `layers/2/children/1`,
   * matching `ParsedRawPsd.recordToRef`) to the original UDD `source.rawRef` of the
   * node that produced it, or undefined for newly created/synthetic layers.
   */
  rebuiltOriginRefs: Map<string, string | undefined>;
}): Promise<NativeDeltaResult | undefined> {
  const { document, origin, store, rebuiltBytes, rebuiltOriginRefs } = params;
  const bail = (reason: string): undefined => {
    if (typeof process !== 'undefined' && process.env?.PSD_DELTA_DEBUG) {
      console.error('[native-delta] fallback:', reason);
    }
    return undefined;
  };
  if (!store || origin.psb) return bail('requires non-PSB PSD with asset store');
  const originDigests = origin.layerDigests;
  if (!origin.layerOrder || !originDigests || origin.layerOrder.length === 0) return bail('missing origin layer digests');
  if (origin.header.bitsPerChannel !== 8 || origin.header.colorMode !== 3 || origin.header.version !== 1) {
    return bail('origin is not 8-bit RGB PSD v1');
  }

  const stored = await store.get(document.source.originalRef);
  if (!stored || stored.bytes.byteLength !== origin.byteLength ||
      sha256OfBytes(stored.bytes) !== origin.sourceSha256) {
    return bail('source blob missing or altered');
  }
  const original = parseRawPsd(stored.bytes);
  const rebuilt = parseRawPsd(rebuiltBytes);
  if (!original || !rebuilt) return bail('raw PSD parse failed');
  for (let i = 14; i < 22; i += 1) {
    if (original.header[i] !== rebuilt.header[i]) return bail('canvas size changed');
  }

  const current = collectPsdLayerState(document);
  const currentRefCounts = new Map<string, number>();
  for (const ref of current.order) currentRefCounts.set(ref, (currentRefCounts.get(ref) ?? 0) + 1);
  const rebuiltRefCounts = new Map<string, number>();
  for (const ref of rebuiltOriginRefs.values()) {
    if (ref !== undefined) rebuiltRefCounts.set(ref, (rebuiltRefCounts.get(ref) ?? 0) + 1);
  }

  const selectedRecords: Uint8Array[] = [];
  const selectedChannels: Uint8Array[][] = [];
  const expectedIds = new Map<string, number>();
  const sourceLayout = original.tailBlocks.find(b => b.block.key === 'Txt2')?.raw;
  const outputLayout = rebuilt.tailBlocks.find(b => b.block.key === 'Txt2')?.raw;
  // Re-serializing TySh can round transforms and drop native attributes, even when
  // only an unrelated pixel layer moved. Identical Txt2 keeps the same index space.
  const replaceText = outputLayout !== undefined && (
    sourceLayout?.length !== outputLayout.length ||
    !outputLayout.every((byte, i) => byte === sourceLayout[i])
  );
  const rebuiltTySh = (record: RawLayerRecord): Uint8Array | undefined =>
    record.blocks.find((b) => b.block.key === 'TySh')?.raw;

  let preservedLayers = 0;
  let rewrittenLayers = 0;
  const preservedMaskNodeIds = new Set<string>();
  const preservedLyIds = new Set<number>();
  const allOriginalLyIds = new Set<number>();
  for (const rec of original.records) if (rec.lyId !== undefined) allOriginalLyIds.add(rec.lyId);
  const rewrittenSelections: { selectedIndex: number; rebuiltRecord: RawLayerRecord; originalId?: number }[] = [];

  for (let ri = 0; ri < rebuilt.records.length; ri += 1) {
    const rebuiltRecord = rebuilt.records[ri]!;
    if ((rebuiltRecord.sectionType ?? 0) === 3) {
      // Structural group divider: always take rebuilt's to match rebuilt nesting.
      selectedRecords.push(rebuiltRecord.recordBytes);
      selectedChannels.push(rebuiltRecord.channels);
      if (rebuiltRecord.lyId !== undefined) {
        rewrittenSelections.push({ selectedIndex: selectedRecords.length - 1, rebuiltRecord });
      }
      continue;
    }
    const rebuiltRef = rebuilt.recordToRef[ri];
    const candRef = rebuiltRef !== undefined ? rebuiltOriginRefs.get(rebuiltRef) : undefined;
    const origIndex = candRef !== undefined ? original.refToRecord.get(candRef) : undefined;
    const origRecord = origIndex !== undefined ? original.records[origIndex] : undefined;
    const uniqueSource =
      candRef !== undefined &&
      origRecord !== undefined &&
      currentRefCounts.get(candRef) === 1 &&
      rebuiltRefCounts.get(candRef) === 1;

    if (
      uniqueSource &&
      originDigests[candRef] !== undefined &&
      current.digests[candRef] === originDigests[candRef] &&
      (origRecord.sectionType ?? 0) !== 3 &&
      isGroupSection(origRecord.sectionType) === isGroupSection(rebuiltRecord.sectionType)
    ) {
      const rebuiltTyShBlock = replaceText ? rebuiltTySh(rebuiltRecord) : undefined;
      const recordBytes = rebuiltTyShBlock
        ? rebuildRecordBytes(origRecord, { replaceBlockRaw: { key: 'TySh', raw: rebuiltTyShBlock } })
        : origRecord.recordBytes;
      selectedRecords.push(recordBytes);
      selectedChannels.push(origRecord.channels);
      const node = current.nodes[candRef];
      if (node?.masks?.length) preservedMaskNodeIds.add(node.id);
      if (origRecord.lyId !== undefined) {
        if (preservedLyIds.has(origRecord.lyId)) return bail('duplicate source lyid');
        preservedLyIds.add(origRecord.lyId);
        expectedIds.set(rebuiltRef!, origRecord.lyId);
      }
      preservedLayers += 1;
    } else {
      selectedRecords.push(rebuiltRecord.recordBytes);
      selectedChannels.push(rebuiltRecord.channels);
      rewrittenSelections.push({
        selectedIndex: selectedRecords.length - 1, rebuiltRecord,
        ...(uniqueSource && origRecord.lyId !== undefined ? { originalId: origRecord.lyId } : {})
      });
      rewrittenLayers += 1;
    }
  }

  if (preservedLayers === 0) return bail('no original layers to preserve');
  if (rewrittenLayers === 0) {
    // Deleting the last layer changes only the count. Reparenting can change
    // paths without changing traversal order. Neither requires a new record.
    const structureChanged = original.refsInOrder.length !== rebuilt.refsInOrder.length ||
      rebuilt.refsInOrder.some(ref => rebuiltOriginRefs.get(ref) !== ref);
    if (!structureChanged) return bail('no layer edits or structural changes');
  }

  // Keep IDs of uniquely matched edits. Reserve even removed IDs so a new
  // layer cannot inherit a reference from an original resource or layer comp.
  const usedLyIds = new Set(preservedLyIds);
  let nextLyId = 1;
  for (const { selectedIndex, rebuiltRecord, originalId } of rewrittenSelections) {
    let id = originalId;
    if (!id || usedLyIds.has(id)) {
      while (allOriginalLyIds.has(nextLyId) || usedLyIds.has(nextLyId)) nextLyId++;
      id = nextLyId++;
    }
    usedLyIds.add(id);
    const ref = rebuilt.recordToRef[selectedIndex];
    if (ref !== undefined) expectedIds.set(ref, id);
    if (id === rebuiltRecord.lyId) continue;
    selectedRecords[selectedIndex] = rebuildRecordBytes(rebuiltRecord, {
      upsertDataBlock: { key: 'lyid', data: u32(id) }
    });
  }

  const assemble = (records: Uint8Array[], tail: Uint8Array): Uint8Array => {
    const countSign = original.countValue < 0 ? -1 : 1;
    const count = new Uint8Array(2);
    new DataView(count.buffer).setInt16(0, countSign * records.length, false);
    const payloadChunks: Uint8Array[] = [count, ...records];
    for (const channels of selectedChannels) payloadChunks.push(...channels);
    const payload = concat(payloadChunks);
    const paddedLength = align(payload.byteLength, 4);
    const paddedPayload = new Uint8Array(paddedLength);
    paddedPayload.set(payload);
    const layerInfoBlock = concat([u32(paddedLength), paddedPayload]);
    const outerPayload = concat([layerInfoBlock, tail]);
    const outerPadded = outerPayload.byteLength % 4 === 0
      ? outerPayload
      : concat([outerPayload, new Uint8Array(4 - (outerPayload.byteLength % 4))]);
    return concat([
      original.header,
      original.colorModeData,
      original.imageResources,
      u32(outerPadded.byteLength),
      outerPadded,
      original.composite
    ]);
  };
  const defaultTail = rebuildTail(original, rebuilt);
  if (!defaultTail) return bail('tail rebuild failed');

  function checkLayerIds(layers: Layer[], prefix: string): number {
    let matched = 0;
    for (const [index, layer] of layers.entries()) {
      const ref = prefix + '/' + index;
      const id = expectedIds.get(ref);
      if (id !== undefined && layer.id === id) matched++;
      if (layer.children) matched += checkLayerIds(layer.children, ref + '/children');
    }
    return matched;
  }

  const verify = (bytes: Uint8Array, expectTxt2: boolean): boolean => {
    try {
      const written = readPsd(bytes, {
        skipLayerImageData: true,
        skipCompositeImageData: true,
        skipThumbnail: true,
        skipLinkedFilesData: true,
        totalMemoryLimit: 512 * 1024 * 1024
      } as Parameters<typeof readPsd>[1]) as Psd;
      if (countTextLayers(written.children) !== expectedTextCount) return false;
      if (checkLayerIds(written.children ?? [], 'layers') !== expectedIds.size) return false;
      if (written.engineData) {
        const report = inspectPsdTextLayout(written);
        return expectTxt2 && report.layers.length === expectedTextCount;
      }
      return !expectTxt2;
    } catch {
      return false;
    }
  };

  const rebuiltCheck = readPsd(rebuiltBytes, {
    skipLayerImageData: true,
    skipCompositeImageData: true,
    skipThumbnail: true,
    skipLinkedFilesData: true,
    totalMemoryLimit: 512 * 1024 * 1024
  } as Parameters<typeof readPsd>[1]) as Psd;
  const expectedTextCount = countTextLayers(rebuiltCheck.children);

  const rebuiltHasTxt2 = Boolean(rebuiltCheck.engineData);
  const defaultBytes = assemble(selectedRecords, defaultTail);
  const stats = { preservedLayers, rewrittenLayers, preservedMaskNodeIds };
  if (verify(defaultBytes, rebuiltHasTxt2)) {
    return { bytes: defaultBytes, ...stats };
  }
  // Last resort: plain TySh without stale Txt2.
  if (!rebuiltHasTxt2) return bail('self-check failed');
  const noTxt2Tail = rebuildTail(original, rebuilt, null);
  if (noTxt2Tail) {
    const fallbackBytes = assemble(selectedRecords, noTxt2Tail);
    if (verify(fallbackBytes, false)) return { bytes: fallbackBytes, ...stats };
  }
  return bail('self-check failed');
}

export function inspectNativePsd(bytes: Uint8Array): ParsedRawPsd | undefined {
  return parseRawPsd(bytes);
}
