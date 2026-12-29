import { getLayerImageData, readPsd, writePsdUint8Array, type Layer, type Psd, type PixelData } from 'ag-psd';
import { zlibSync } from 'fflate';
import { ensureReaderHooks } from './importer.js';
import { coverage, composeHighDepth, composeLayersRgba, nativeChannels, replaceColorModeDataSection, supportsBlend } from './native-rebuild.js';
import { alignGlobalMask } from './global-mask.js';
import { filterCache, filterRecord, maskedPreview, maskPixels } from './smart-filter.js';
import { extraChannels, spotNames } from './extra-channels.js';
import { setMerged } from './icc-channels.js';

export interface Plane {
  readonly width: number;
  readonly height: number;
  /** Native units. CMYK uses increasing ink, alpha and mask use increasing coverage. */
  readonly data: Uint8Array | Uint16Array | Float32Array;
}

type RasterEdit = {
  layerId: number;
  channel: 'red' | 'green' | 'blue' | 'cyan' | 'magenta' | 'yellow' | 'black' | 'alpha' | 'mask' | 'filterMask';
  edit: (plane: Plane) => void;
};
export type ChannelEdit = RasterEdit | {
  channel: 'spot';
  spot: string;
  edit: (plane: Plane) => void;
} | {
  layerId: number;
  /** Edit an embedded RGB PSD/PSB and refresh all its instances. */
  embedded: ChannelEdit[];
};

export interface ChannelEditOptions {
  edits: readonly ChannelEdit[];
  psb?: boolean;
  /** No files are opened by this API. Supply known external IDs to diagnose broken links. */
  availableLinks?: ReadonlySet<string>;
}

function pixels(w: number, h: number) {
  if (!(w > 0 && h > 0 && w * h <= 16000000)) throw Error('Invalid or excessive native plane dimensions');
}

function encode(data: Plane['data'], invert: boolean, width: number) {
  const bytes = new Uint8Array(data.byteLength), view = new DataView(bytes.buffer);
  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    if (data instanceof Float32Array) view.setFloat32(i * 4, v);
    else if (data instanceof Uint16Array) view.setUint16(i * 2, invert ? 65535 - v : v);
    else bytes[i] = invert ? 255 - v : v;
  }
  if (data instanceof Float32Array) {
    // Photoshop expects ZIP prediction for HDR planes. Shuffle each row by
    // byte significance before delta coding, restarting at the next row.
    const row = new Uint8Array(width * 4);
    for (let p = 0; p < bytes.length; p += row.length) {
      for (let b = 0; b < 4; b++) for (let x = 0; x < width; x++) row[b * width + x] = bytes[p + 4 * x + b];
      bytes[p] = row[0];
      for (let i = 1; i < row.length; i++) bytes[p + i] = row[i] - row[i - 1];
    }
  }
  return zlibSync(bytes);
}

/** List actual editable planes, including those on nested layers, without decoding pixels. */
export function listPsdChannels(input: Uint8Array) {
  ensureReaderHooks();
  const doc = readPsd(input, { useRawData: true, skipThumbnail: true, skipCompositeImageData: true,
    skipLinkedFilesData: true, totalMemoryLimit: 512 * 1024 * 1024 });
  type Name = RasterEdit['channel'];
  const names: Name[] = doc.colorMode === 4 ? ['cyan', 'magenta', 'yellow', 'black'] : ['red', 'green', 'blue'];
  const result: { layerId: number; path: string; channel: Name }[] = [];
  function visit(layer: Layer, parent: string) {
    const path = parent + (layer.name || '#' + layer.id);
    if (layer.id && layer.rawData) for (const { id, data } of layer.rawData.channels) {
      const channel = id === (layer.realMask ? -3 : -2) ? 'mask' : id === -1 ? 'alpha' : names[id];
      if (!channel || !data?.length || (channel === 'mask'
        ? !layer.mask || (!layer.realMask && layer.mask.fromVectorData)
        : layer.text || layer.placedLayer || layer.children || layer.vectorFill || layer.adjustment)) continue;
      result.push({ layerId: layer.id, path, channel });
    }
    if (doc.colorMode === 3 && layer.id && filterRecord(doc, layer)?.extra)
      result.push({ layerId: layer.id, path, channel: 'filterMask' });
    layer.children?.forEach(l => visit(l, path + ' / '));
  }
  if (doc.colorMode === 3 || doc.colorMode === 4) doc.children?.forEach(l => visit(l, ''));
  const spots = doc.bitsPerChannel === 32 ? [] : spotNames(doc).map(spot =>
    ({ path: spot, spot, channel: 'spot' as const }));
  return [...result, ...spots];
}

function patch(doc: Psd, layer: Layer, op: RasterEdit) {
  const raw = layer.rawData;
  if (op.channel === 'filterMask') {
    const cache = filterRecord(doc, layer);
    if (doc.colorMode !== 3 || !cache?.extra || cache.depth !== doc.bitsPerChannel)
      throw Error('Expected a native RGB smart filter mask');
    const mask = maskPixels(cache);
    const native = mask.data.filter((_, i) => i % 4 === 0);
    const data = native instanceof Uint8ClampedArray ? new Uint8Array(native.buffer) : native;
    runEdit(op.edit, { width: mask.width, height: mask.height, data });
    if (data instanceof Float32Array && data.some(v => !(v >= 0 && v <= 1)))
      throw Error('Invalid native filter mask samples');
    cache.extra.data = encode(data, false, mask.width);
    cache.extra.compressionMode = data instanceof Float32Array ? 3 : 2;
    return;
  }
  const mask = op.channel === 'mask';
  const rect = mask ? layer.realMask ?? layer.mask : layer;
  if (!raw || !rect || (mask ? (layer.realMask ?? layer.mask)?.fromVectorData :
      layer.text || layer.placedLayer || layer.children || layer.vectorFill || layer.adjustment))
    throw Error('Expected an editable raster channel at ID ' + op.layerId);
  const names = raw.colorMode === 4 ? ['cyan', 'magenta', 'yellow', 'black'] : ['red', 'green', 'blue'];
  const id = mask ? (layer.realMask ? -3 : -2) : op.channel === 'alpha' ? -1 : names.indexOf(op.channel);
  if (id === -1 && op.channel !== 'alpha') throw Error('Channel does not match document mode');
  const channels = raw.channels.filter(c => c.id === id);
  if (channels.length !== 1 || !channels[0].data?.length) throw Error('Missing or duplicate channel ' + op.channel);
  const channel = channels[0], width = rect.right! - rect.left!, height = rect.bottom! - rect.top!;
  pixels(width, height);
  // Remap just this plane into the red slot. Do not invoke device-CMYK conversion.
  const decoded = getLayerImageData({ left: 0, top: 0, right: width, bottom: height, rawData: {
    ...raw, colorMode: 3, channels: [{ ...channel, id: 0 }]
  } });
  if (!decoded) throw Error('Unreadable native channel');
  const count = width * height;
  const data = raw.bitsPerChannel === 32 ? new Float32Array(count) :
    raw.bitsPerChannel === 16 ? new Uint16Array(count) : new Uint8Array(count);
  const invert = raw.colorMode === 4 && id >= 0;
  const max = raw.bitsPerChannel === 16 ? 65535 : 255;
  for (let i = 0; i < count; i++) data[i] = invert ? max - decoded.data[4 * i] : decoded.data[4 * i];
  runEdit(op.edit, { width, height, data });
  if (data instanceof Float32Array &&
      data.some(v => !Number.isFinite(v) || (id < 0 && (v < 0 || v > 1)))) throw Error('Invalid native channel samples');
  channel.data = encode(data, invert, width);
  channel.compression = data instanceof Float32Array ? 3 : 2;
  if (mask && layer.realMask) {
    const cache = raw.channels.find(c => c.id === -2);
    if (!cache || !layer.mask || !layer.vectorMask) throw Error('Unsupported compound mask');
    const sample = coverage(layer, doc);
    const merged = raw.bitsPerChannel === 32 ? new Float32Array(doc.width * doc.height) :
      raw.bitsPerChannel === 16 ? new Uint16Array(doc.width * doc.height) : new Uint8Array(doc.width * doc.height);
    for (let i = 0; i < merged.length; i++) {
      const v = sample?.(i % doc.width, Math.floor(i / doc.width)) ?? 1;
      merged[i] = raw.bitsPerChannel === 32 ? v : Math.round(max * v);
    }
    Object.assign(layer.mask, { left: 0, top: 0, right: doc.width, bottom: doc.height, fromVectorData: true });
    cache.data = encode(merged, false, doc.width);
    cache.compression = channel.compression;
  }
}

function runEdit(edit: RasterEdit['edit'], { width, height, data }: Plane) {
  if (edit.constructor.name === 'AsyncFunction') throw Error('Channel edits must be synchronous');
  const result: unknown = edit({ width, height, data });
  if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
    void Promise.resolve(result).catch(() => undefined);
    throw Error('Channel edits must be synchronous');
  }
  if (data.length !== width * height) throw Error('Invalid native channel samples');
}

// CMYK planes in a PSD are inverted. Blend them as additive components in
// two passes with identical transparency. The second pass carries K in R.
function composite(doc: Psd): PixelData & { black?: PixelData['data'] } {
  const { width, height, children = [], bitsPerChannel: bits, colorMode } = doc;
  function render(layers: Layer[]): PixelData {
    return { width, height, data: bits === 8 ? composeLayersRgba(layers, width, height) :
      composeHighDepth(layers, width, height, bits!) };
  }
  if (colorMode === 3) return render(children.map(l => maskedPreview(doc, l)));
  function project(layer: Layer, black: boolean): Layer {
    const raw = layer.rawData;
    if (layer.children) return { ...layer, children: layer.children.map(l => project(l, black)) };
    if (!raw) return layer;
    return { ...layer, effects: undefined, rawData: { ...raw, colorMode: 3, channels: raw.channels
      .filter(c => c.id < 0 || (black ? c.id === 3 : c.id < 3)).map(c => c.id === 3 ? { ...c, id: 0 } : c) } };
  }
  const image = render(children.map(l => project(l, false)));
  const black = render(children.map(l => project(l, true))).data;
  return { ...image, black };
}

// Sample pixel centers in the original object. In the basis of the two
// edges at corner 0, a convex quadrilateral has corners (0,0), (1,0),
// (A,B), (0,1). Invert the projective map from the unit square.
function transformCache(layer: Layer, image: PixelData): PixelData {
  const placed = layer.placedLayer!;
  const t = placed.nonAffineTransform ?? placed.transform;
  const { left = 0, top = 0 } = layer;
  const width = layer.right! - left, height = layer.bottom! - top;
  pixels(width, height);
  if (t.length !== 8 || !t.every(Number.isFinite) ||
      (placed.width !== undefined && placed.width !== image.width) ||
      (placed.height !== undefined && placed.height !== image.height))
    throw Error('Unsupported smart object dimensions or perspective');
  const [x, y, x1, y1, x2, y2, x3, y3] = t;
  const ux = x1 - x, uy = y1 - y, vx = x3 - x, vy = y3 - y;
  const det = ux * vy - uy * vx;
  const a2 = ((x2 - x) * vy - (y2 - y) * vx) / det;
  const b2 = ((y2 - y) * ux - (x2 - x) * uy) / det;
  if (Math.abs(det) < 1e-8 || !(a2 > 0 && b2 > 0 && a2 + b2 > 1) ||
      Math.floor(Math.min(x, x1, x2, x3)) !== left || Math.floor(Math.min(y, y1, y2, y3)) !== top ||
      Math.ceil(Math.max(x, x1, x2, x3)) !== layer.right || Math.ceil(Math.max(y, y1, y2, y3)) !== layer.bottom)
    throw Error('Expected complete rectangular cache bounds around a convex perspective transform');
  const rect = (!ux && !vy || !uy && !vx) && a2 === 1 && b2 === 1;
  if (rect && ux === image.width && vy === image.height && x === left && y === top) return image;
  const fu = (a2 + b2 - 1) / a2, fv = (a2 + b2 - 1) / b2;
  const src = image.data, count = width * height * 4;
  const data = src instanceof Float32Array ? new Float32Array(count) :
    src instanceof Uint16Array ? new Uint16Array(count) : new Uint8ClampedArray(count);
  const store = data instanceof Float32Array ? (n: number) => n : Math.round;
  const u = ux || uy, v = vx || vy;
  for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
    const dx = left + i + 0.5 - x, dy = top + j + 0.5 - y;
    let sx: number, sy: number;
    if (rect) {
      sx = (ux ? dx : dy) * image.width / u;
      sy = (vx ? dx : dy) * image.height / v;
    } else {
      const du = (dx * vy - dy * vx) / det, dv = (dy * ux - dx * uy) / det;
      const w = 1 + (fu - 1) * du + (fv - 1) * dv;
      if (w <= 0) continue;
      sx = du * fu / w * image.width;
      sy = dv * fv / w * image.height;
    }
    if (sx < 0 || sy < 0 || sx >= image.width || sy >= image.height) continue;
    const a = Math.max(0, Math.min(image.width - 1, sx - 0.5));
    const b = Math.max(0, Math.min(image.height - 1, sy - 0.5));
    const ix = Math.floor(a), iy = Math.floor(b), fx = a - ix, fy = b - iy;
    const p = (j * width + i) * 4, q = (iy * image.width + ix) * 4;
    if (!fx && !fy) {
      for (let c = 0; c < 4; c++) data[p + c] = src[q + c];
      continue;
    }
    // Bilinear interpolation in premultiplied native precision prevents
    // transparent neighbors leaking their RGB into visible edges.
    const r = q + (fx ? 4 : 0), step = fy ? image.width * 4 : 0;
    const w0 = (1 - fx) * (1 - fy) * src[q + 3], w1 = fx * (1 - fy) * src[r + 3];
    const w2 = (1 - fx) * fy * src[q + step + 3], w3 = fx * fy * src[r + step + 3];
    const alpha = w0 + w1 + w2 + w3;
    if (alpha > 0) for (let c = 0; c < 3; c++)
      data[p + c] = store((w0 * src[q+c] + w1 * src[r+c] + w2 * src[q+step+c] + w3 * src[r+step+c]) / alpha);
    data[p + 3] = store(alpha);
  }
  return { width, height, data };
}

function updateCache(doc: Psd, layer: Layer, image: PixelData) {
  const placed = layer.placedLayer!, raw = layer.rawData;
  const { width: w, height: h } = image;
  // Photoshop and ag-psd both emit an identity 4x4 warp mesh for unwarped instances.
  const warp = placed.warp, points = warp?.customEnvelopeWarp?.meshPoints;
  const identity = !warp || warp.style === 'none' || (warp.style === 'custom' && !warp.value &&
    !warp.perspective && !warp.perspectiveOther && warp.uOrder === 4 && warp.vOrder === 4 && points?.length === 16 &&
    points.every((p, i) => Math.abs(p.x - w * (i % 4) / 3) < 1e-6 && Math.abs(p.y - h * Math.floor(i / 4) / 3) < 1e-6));
  if (!raw || placed.external || !identity)
    throw Error('Embedded image requires instances without external references or warps');
  const original = transformCache(layer, image);
  const m = filterRecord(doc, layer);
  if (m) {
    if (m.depth !== raw.bitsPerChannel || m.left !== layer.left || m.top !== layer.top ||
        m.right !== layer.right || m.bottom !== layer.bottom || m.channels.length < 5 ||
        m.channels.slice(3, -1).some(Boolean)) throw Error('Unsupported filter cache geometry or mask');
    for (let c = 0; c < 4; c++) {
      const index = c === 3 ? m.channels.length - 1 : c;
      const plane = original.data.filter((_, i) => i % 4 === c);
      const values = plane instanceof Uint8ClampedArray ? new Uint8Array(plane.buffer) : plane;
      m.channels[index] = { compressionMode: values instanceof Float32Array ? 3 : 2,
        data: encode(values, false, original.width) };
    }
  }
  const { width, height, data } = filterCache(layer, original);
  for (let c = 0; c < 4; c++) {
    const channel = raw.channels.find(ch => ch.id === (c === 3 ? -1 : c));
    const plane = data instanceof Float32Array ? new Float32Array(width * height) :
      data instanceof Uint16Array ? new Uint16Array(width * height) : new Uint8Array(width * height);
    for (let i = 0; i < plane.length; i++) plane[i] = data[i * 4 + c];
    if (!channel) {
      if (c === 3 && plane.every(v => v === (data instanceof Float32Array ? 1 : data instanceof Uint16Array ? 65535 : 255))) continue;
      throw Error('Missing smart object cache plane');
    }
    channel.data = encode(plane, false, width);
    channel.compression = plane instanceof Float32Array ? 3 : 2;
  }
}

function rebuild(input: Uint8Array, options: ChannelEditOptions, warnings: Set<string>, depth: number) {
  if (depth > 3 || !options.edits.length) throw Error('Invalid edit depth or empty edit list');
  const psb = options.psb ?? (input[5] === 2);
  const doc = readPsd(input, { useRawData: true, skipThumbnail: true,
    totalMemoryLimit: 512 * 1024 * 1024 });
  const bits = doc.bitsPerChannel!, mode = doc.colorMode!;
  if (!(mode === 3 && [8, 16, 32].includes(bits) || mode === 4 && [8, 16].includes(bits)))
    throw Error('Unsupported native color mode, bit depth or extra channels');
  if (!psb && (doc.width > 30000 || doc.height > 30000)) throw Error('Canvas requires PSB');
  pixels(doc.width, doc.height);
  const extra = extraChannels(doc);
  function editSpot(op: Extract<ChannelEdit, { spot: string }>) {
    const values = extra.spot(op.spot);
    const peak = bits === 16 ? 65535 : 255;
    const data = values.map(v => peak - v);
    runEdit(op.edit, { width: doc.width, height: doc.height, data });
    for (let i = 0; i < values.length; i++) values[i] = peak - data[i];
  }
  if (!depth && psb === (input[5] === 2) && options.edits.every(op => 'spot' in op)) {
    for (const op of options.edits) editSpot(op);
    return { bytes: extra.replacePlates(input), image: undefined, bits };
  }
  delete doc.rawCompositeData;
  const layers: Layer[] = [];
  function visit(layer: Layer, level: number) {
    if (level > 32) throw Error('Excessive layer nesting');
    layers.push(layer);
    const raw = layer.rawData;
    if (raw) {
      const ids = raw.channels.map(c => c.id);
      if (ids.some(id => id < -3 || id >= mode) || new Set(ids).size !== ids.length)
        throw Error('Unexpected or duplicate layer channel at ' + layer.name);
      const converted = nativeChannels(layer, raw, psb);
      if (!converted) throw Error('Cannot preserve encoded channel table');
      layer.rawData = converted;
    }
    for (const rect of [layer, layer.mask, layer.realMask]) {
      if (rect && rect.right! > rect.left! && rect.bottom! > rect.top!) pixels(rect.right! - rect.left!, rect.bottom! - rect.top!);
    }
    if (layer.placedLayer?.filter?.enabled || layer.adjustment || layer.effects || layer.realMask || layer.vectorMask || layer.mask?.userMaskFeather || layer.mask?.positionRelativeToLayer ||
        !supportsBlend(layer.blendMode ?? 'normal'))
      warnings.add('Approximate merged preview for layer ' + (layer.name ?? layer.id));
    const placed = layer.placedLayer;
    if (placed) {
      const link = doc.linkedFiles?.find(f => f.id === placed.id);
      if (!link) throw Error('Missing smart object record ' + placed.id);
      if (placed.external || link.linkedFile) {
        if (!options.availableLinks?.has(placed.id)) warnings.add((options.availableLinks ? 'Missing' : 'Unchecked') +
          ' external link ' + placed.id + ' (' + link.name + ')');
      }
    }
    layer.children?.forEach(l => visit(l, level + 1));
  }
  doc.children?.forEach(l => visit(l, 0));
  const seen = new Set<string>();
  for (const op of options.edits) {
    if ('spot' in op) { editSpot(op); continue; }
    const matches = layers.filter(l => l.id === op.layerId);
    if (!Number.isSafeInteger(op.layerId) || op.layerId <= 0 || matches.length !== 1) throw Error('Unknown or ambiguous layer ID ' + op.layerId);
    const layer = matches[0];
    if ('channel' in op) { patch(doc, layer, op); continue; }
    const id = layer.placedLayer?.id, link = doc.linkedFiles?.find(f => f.id === id);
    if (!id || !link?.data || link.linkedFile || seen.has(id) || mode !== 3)
      throw Error('Expected a unique embedded RGB PSD or PSB');
    seen.add(id);
    const nested = rebuild(link.data, { edits: op.embedded, availableLinks: options.availableLinks }, warnings, depth + 1);
    if (!nested.image || nested.bits !== bits) throw Error('Embedded color mode or depth mismatch');
    link.data = nested.bytes;
    for (const instance of layers) if (instance.placedLayer?.id === id) updateCache(doc, instance, nested.image);
  }
  const image = composite(doc);
  const { width, height, data, black } = image;
  const max = bits === 32 ? 1 : bits === 16 ? 65535 : 255;
  const transparent = data.some((v, i) => i % 4 === 3 && v !== max);
  extra.syncAlpha(transparent);
  doc.imageData = image;
  let bytes = writePsdUint8Array(doc, { psb, generateThumbnail: false });
  if (doc.userMask) bytes = alignGlobalMask(bytes, psb);
  if (black || extra.planes.length) {
    // Process channels are stored over white paper, then alpha, then plates.
    const Type = bits === 16 ? Uint16Array : Uint8Array;
    const colors = new Type(width * height * mode);
    const alpha = transparent ? new Type(width * height) : undefined;
    for (let i = 0; i < width * height; i++) {
      const a = data[i * 4 + 3];
      if (alpha) alpha[i] = a;
      for (let c = 0; c < mode; c++) {
        const v = c === 3 ? black![i * 4] : data[i * 4 + c];
        const ink = Math.round((max - v) * a / max);
        colors[i * mode + c] = black ? ink : max - ink;
      }
    }
    bytes = setMerged(bytes, colors, mode, psb, alpha, extra.planes);
  }
  const length = new DataView(input.buffer, input.byteOffset, input.byteLength).getUint32(26);
  if (length) bytes = replaceColorModeDataSection(bytes, input.subarray(26, 30 + length));
  return { bytes, image: mode === 3 ? image : undefined, bits };
}

export function editPsdChannels(input: Uint8Array, options: ChannelEditOptions) {
  ensureReaderHooks();
  const warnings = new Set<string>();
  const { bytes } = rebuild(input, options, warnings, 0);
  return { bytes, warnings: [...warnings] };
}
