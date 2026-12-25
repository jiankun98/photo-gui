/**
 * Byte-preserving patch of an imported PSD v1 when only some non-text layers changed.
 *
 * Strategy: keep the original file header, color mode data, image resources,
 * global-mask/additional-info tail and composite image bytes. Keep the raw layer
 * record and channel blobs for every unchanged layer, and splice in freshly
 * serialized records only for changed layers. Any structural or unsupported
 * change falls back to the normal full rebuild.
 */

import { sha256OfBytes } from '@canvas-gui/core/schema';
import type { AssetStore, UddDocument } from '@canvas-gui/document';
import { collectPsdLayerState, type PsdNativeOrigin } from './native-origin.js';

interface RawLayerRecord {
  recordBytes: Uint8Array;
  channels: Uint8Array[];
  sectionType?: number;
}

export interface ParsedRawPsd {
  header: Uint8Array;
  colorModeData: Uint8Array;
  imageResources: Uint8Array;
  countValue: number;
  records: RawLayerRecord[];
  tailAfterLayerInfo: Uint8Array;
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
    const extraLength = uval32(cursor);
    cursor += 4;
    const extraStart = cursor;
    const extraEnd = extraStart + extraLength;
    if (extraEnd > layerInfoEnd) return undefined;
    records.push({
      recordBytes: bytes.slice(start, extraEnd),
      channels: [],
      sectionType: findSectionType(bytes, extraStart, extraEnd)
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
  return {
    header,
    colorModeData,
    imageResources,
    countValue,
    records,
    tailAfterLayerInfo,
    composite,
    refsInOrder,
    refToRecord,
    recordToRef
  };
}

function findSectionType(bytes: Uint8Array, start: number, end: number): number | undefined {
  // Layer record extra begins with mask data + blending ranges + pascal name;
  // scanning for the lsct/lsdk additional-info signature avoids duplicating
  // their padding rules here.
  for (let offset = start; offset + 16 <= end; offset += 1) {
    if (bytes[offset] !== 0x38 || bytes[offset + 1] !== 0x42 || bytes[offset + 2] !== 0x49 || bytes[offset + 3] !== 0x4d) continue;
    const key = tag(bytes, offset + 4);
    if (key === 'lsct' || key === 'lsdk') {
      const dataLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset + 8, false);
      if (dataLength >= 4 && offset + 12 + 4 <= end) {
        return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset + 12, false);
      }
    }
  }
  return undefined;
}

export interface NativeDeltaResult {
  bytes: Uint8Array;
  preservedLayers: number;
  rewrittenLayers: number;
}

export async function tryPatchNativeDelta(params: {
  document: UddDocument;
  origin: PsdNativeOrigin;
  store: AssetStore | undefined;
  rebuiltBytes: Uint8Array;
}): Promise<NativeDeltaResult | undefined> {
  const { document, origin, store, rebuiltBytes } = params;
  if (!store || origin.psb) return undefined;
  const current = collectPsdLayerState(document);
  const originOrder = origin.layerOrder;
  const originDigests = origin.layerDigests;
  if (!originOrder || !originDigests || originOrder.length === 0) return undefined;
  if (current.order.length !== originOrder.length ||
      current.order.some((ref, index) => ref !== originOrder[index])) {
    return undefined;
  }
  const changed = new Set<string>();
  for (const ref of current.order) {
    if (originDigests[ref] === undefined || current.digests[ref] !== originDigests[ref]) changed.add(ref);
  }
  if (changed.size === 0) return undefined;
  for (const ref of changed) {
    const node = current.nodes[ref];
    // Text records are tied to document Txt2/TySh indices; leave them to the
    // full rebuild path until per-layer text records are handled.
    if (!node || node.kind === 'text') return undefined;
  }
  const stored = await store.get(document.source.originalRef);
  if (!stored || stored.bytes.byteLength !== origin.byteLength ||
      sha256OfBytes(stored.bytes) !== origin.sourceSha256) {
    return undefined;
  }
  const original = parseRawPsd(stored.bytes);
  const rebuilt = parseRawPsd(rebuiltBytes);
  if (!original || !rebuilt) return undefined;
  if (original.refsInOrder.length !== rebuilt.refsInOrder.length ||
      original.refsInOrder.some((ref, index) => ref !== rebuilt.refsInOrder[index])) {
    return undefined;
  }

  const selectedRecords: Uint8Array[] = [];
  const selectedChannels: Uint8Array[][] = [];
  let preservedLayers = 0;
  let rewrittenLayers = 0;
  for (let i = 0; i < original.records.length; i += 1) {
    const ref = original.recordToRef[i];
    if (ref && changed.has(ref)) {
      const newIndex = rebuilt.refToRecord.get(ref);
      if (newIndex === undefined) return undefined;
      const replacement = rebuilt.records[newIndex]!;
      selectedRecords.push(replacement.recordBytes);
      selectedChannels.push(replacement.channels);
      rewrittenLayers += 1;
    } else {
      const source = original.records[i]!;
      selectedRecords.push(source.recordBytes);
      selectedChannels.push(source.channels);
      if (ref) preservedLayers += 1;
    }
  }

  const count = new Uint8Array(2);
  new DataView(count.buffer).setInt16(0, original.countValue, false);
  const payloadChunks: Uint8Array[] = [count, ...selectedRecords];
  for (const channels of selectedChannels) payloadChunks.push(...channels);
  const payload = concat(payloadChunks);
  const paddedLength = align(payload.byteLength, 4);
  const paddedPayload = new Uint8Array(paddedLength);
  paddedPayload.set(payload);
  const layerInfoBlock = concat([u32(paddedLength), paddedPayload]);
  const outerPayload = concat([layerInfoBlock, original.tailAfterLayerInfo]);
  const outerPadded = outerPayload.byteLength % 4 === 0
    ? outerPayload
    : concat([outerPayload, new Uint8Array(4 - (outerPayload.byteLength % 4))]);
  const bytes = concat([
    original.header,
    original.colorModeData,
    original.imageResources,
    u32(outerPadded.byteLength),
    outerPadded,
    original.composite
  ]);
  return { bytes, preservedLayers, rewrittenLayers };
}

export function inspectNativePsd(bytes: Uint8Array): ParsedRawPsd | undefined {
  return parseRawPsd(bytes);
}
