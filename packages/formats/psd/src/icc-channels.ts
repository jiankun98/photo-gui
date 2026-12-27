import { getLayerImageData, type Layer, type Psd, type LayerRawData } from 'ag-psd';
import { zlibSync } from 'fflate';
import type { Samples } from './icc-engine.js';

type Channel = LayerRawData['channels'][number];

// Decode planes as uninterpreted components. Mapping K into the fourth slot
// avoids the decoder's built-in device CMYK -> RGB approximation.
export function samples(raw: LayerRawData, width: number, height: number) {
  if (width <= 0 || height <= 0 || width * height > 32000000) throw Error('Unsupported ICC layer dimensions');
  const channels = raw.channels.filter(c => c.id >= 0);
  const n = raw.colorMode;
  if (channels.length !== n || new Set(channels.map(c => c.id)).size !== n || channels.some(c => c.id >= n || !c.data))
    throw Error('Incomplete or extra color planes');
  const proxy: Layer = { top: 0, left: 0, bottom: height, right: width, rawData: { ...raw, colorMode: 3,
    channels: channels.map(c => c.id === 3 ? { ...c, id: -1 } : c) } };
  const decoded = getLayerImageData(proxy);
  if (!decoded) throw Error('Missing layer channels');
  const data = decoded.data;
  const result = allocate(width * height * n, raw.bitsPerChannel);
  const max = raw.bitsPerChannel === 16 ? 65535 : 255;
  for (let p = 0, i = 0; p < data.length; p += 4) {
    for (let c = 0; c < n; c++) result[i++] = n === 4 ? max - data[p + c] : data[p + c];
  }
  return result;
}

function allocate(count: number, bits: number) {
  return bits === 16 ? new Uint16Array(count) : new Uint8Array(count);
}

// Read merged RGB/CMYK planes without crossing an 8-bit RGBA intermediate.
export function merged(doc: Psd) {
  const { width, height, rawCompositeData: data, bitsPerChannel: bits, colorMode: mode } = doc;
  if (!data || !bits || !mode || doc.channels !== mode || doc.rawCompositeDataInfo?.globalAlpha)
    throw Error('ICC proof requires an opaque composite without spot channels');
  return samples({ colorMode: mode, bitsPerChannel: bits, large: !!doc.rawCompositeDataInfo?.large,
    channels: mergedPlanes(doc) }, width, height);
}

// Composite PackBits tables precede all channel payloads. Split them back
// into per-plane streams, skipping allocation for unwanted color channels.
export function mergedPlanes(doc: Psd, first = 0) {
  const { width, height, rawCompositeData: data, bitsPerChannel: bits, channels: mode } = doc;
  if (!data || !bits || !mode) throw Error('Missing merged planes');
  const large = !!doc.rawCompositeDataInfo?.large;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const compression = view.getUint16(0);
  if (compression !== 0 && compression !== 1) throw Error('Unsupported merged compression');
  const rowBytes = large ? 4 : 2;
  const table = compression ? height * rowBytes : 0;
  let cursor = 2 + table * mode;
  const channels: Channel[] = [];
  for (let id = 0; id < mode; id++) {
    let size = table ? 0 : width * height * bits / 8;
    const start = 2 + id * table;
    for (let i = start; i < start + table; i += rowBytes) size += large ? view.getUint32(i) : view.getUint16(i);
    if (cursor + size > data.length) throw Error('Truncated merged channel');
    if (id < first) { cursor += size; continue; }
    const plane = new Uint8Array(table + size);
    if (table) plane.set(data.subarray(start, start + table));
    plane.set(data.subarray(cursor, cursor + size), table);
    channels.push({ id, data: plane, compression });
    cursor += size;
  }
  return channels;
}

function plane(data: Samples, n: number, c: number) {
  const bytes = new Uint8Array(data.byteLength / n);
  const high = data instanceof Uint16Array;
  const max = high ? 65535 : 255;
  for (let i = c, p = 0; i < data.length; i += n) {
    const v = n === 4 ? max - data[i] : data[i];
    if (high) bytes[p++] = v >>> 8;
    bytes[p++] = v;
  }
  return bytes;
}

export function encoded(raw: LayerRawData, data: Samples, mode: number): LayerRawData {
  const channels = raw.channels.filter(c => c.id < 0);
  for (let id = 0; id < mode; id++) channels.push({ id, compression: 2, data: zlibSync(plane(data, mode, id)) });
  return { ...raw, channels, colorMode: mode };
}

// The normal ag-psd composite writer expects RGBA and would convert CMYK again.
export function setMerged(bytes: Uint8Array, data: Samples, mode: number, large: boolean, alpha?: Samples, extras: Samples[] = []) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 26;
  for (let i = 0; i < 2; i++) p += 4 + view.getUint32(p);
  if (large && view.getUint32(p)) throw Error('Layer section exceeds addressable range');
  p += large ? 8 + view.getUint32(p + 4) : 4 + view.getUint32(p);
  if (p > bytes.length || view.getUint16(12) !== mode + Number(!!alpha)) throw Error('Unexpected composite header');
  const tail = alpha ? [alpha, ...extras] : extras;
  const size = data.byteLength / mode;
  if (tail.some(a => a.byteLength !== size)) throw Error('Mismatched extra channel size');
  const out = new Uint8Array(p + 2 + data.byteLength + size * tail.length);
  out.set(bytes.subarray(0, p));
  for (let c = 0; c < mode; c++) out.set(plane(data, mode, c), p + 2 + c * data.byteLength / mode);
  tail.forEach((a, i) => out.set(plane(a, 1, 0), p + 2 + (mode + i) * size));
  new DataView(out.buffer).setUint16(12, mode + tail.length);
  return out;
}
