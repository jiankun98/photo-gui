import { getLayerImageData, type Psd } from 'ag-psd';
import { mergedPlanes } from './icc-channels.js';

export function spotNames(doc: Psd) {
  const r = doc.imageResources;
  return (r?.alphaChannelNames ?? []).filter((name, i, names) =>
    name && r?.alphaChannelDisplayInfo?.[i]?.kind === 'spot' && names.indexOf(name) === names.lastIndexOf(name));
}

// Preserve saved selections too. Only named spot plates are user-editable.
export function extraChannels(doc: Psd) {
  const { width, height, bitsPerChannel: bits, imageResources: r, rawCompositeDataInfo: info } = doc;
  const offset = Number(!!info?.globalAlpha), first = doc.colorMode! + offset;
  const count = doc.channels! - first;
  const names = r?.alphaChannelNames, display = r?.alphaChannelDisplayInfo, ids = r?.alphaIdentifiers;
  if (count < 0 || (count && (bits === 32 || !names || width * height * count > 32000000)) ||
      [names, display, ids].some(a => a && a.length !== count + offset) ||
      (offset && display?.[0]?.kind === 'spot')) throw Error('Unsupported or ambiguous extra channels');
  const planes = count ? mergedPlanes(doc, first).map(channel => {
    const image = getLayerImageData({ left: 0, top: 0, right: width, bottom: height, rawData: {
      bitsPerChannel: bits!, colorMode: 3, large: !!info?.large, channels: [{ ...channel, id: 0 }]
    } });
    if (!image) throw Error('Missing extra channel');
    const values = bits === 16 ? new Uint16Array(width * height) : new Uint8Array(width * height);
    for (let i = 0; i < values.length; i++) values[i] = image.data[i * 4];
    return values;
  }) : [];
  function spot(name: string) {
    if (!spotNames(doc).includes(name)) throw Error('Unknown or ambiguous spot channel ' + name);
    return planes[names!.indexOf(name) - offset];
  }
  function syncAlpha(transparent: boolean) {
    if (transparent === !!offset) return;
    if (transparent) {
      names?.unshift('Transparency');
      ids?.unshift(0);
      display?.unshift({ kind: 'protected', opacity: 1, color: { r: 255, g: 0, b: 0 } });
    } else {
      names?.shift();
      ids?.shift();
      display?.shift();
    }
  }
  // A spot-only edit must not flatten adjustments or alter any process or
  // alpha sample. Copy everything before the extra planes, including the
  // original compressed process streams and all Photoshop-private records.
  function replacePlates(input: Uint8Array) {
    const raw = doc.rawCompositeData!;
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const rle = view.getUint16(0) === 1;
    const stride = info?.large ? 4 : 2, row = width * bits! / 8;
    const encoded = row + (rle ? Math.ceil(row / 128) : 0);
    const base = input.length - raw.length;
    let pos = base + 2;
    if (rle) {
      pos += doc.channels! * height * stride;
      for (let i = 0; i < first * height; i++)
        pos += info?.large ? view.getUint32(2 + i * stride) : view.getUint16(2 + i * stride);
    } else pos += first * height * row;
    if (pos > input.length || (rle && stride === 2 && encoded > 65535)) throw Error('Invalid spot stream');
    const bytes = new Uint8Array(pos + count * encoded * height);
    bytes.set(input.subarray(0, pos));
    const output = new DataView(bytes.buffer);
    for (const [index, values] of planes.entries()) {
      for (let y = 0; y < height; y++) {
        if (rle) {
          const offset = base + 2 + ((first + index) * height + y) * stride;
          if (info?.large) output.setUint32(offset, encoded);
          else output.setUint16(offset, encoded);
        }
        for (let x = 0; x < row; x += bits! / 8) {
          // PackBits literal runs of at most 128 bytes, reset each scanline.
          if (rle && x % 128 === 0) bytes[pos++] = Math.min(128, row - x) - 1;
          const v = values[y * width + x * 8 / bits!];
          if (bits === 16) bytes[pos++] = v >>> 8;
          bytes[pos++] = v;
        }
      }
    }
    return bytes;
  }
  return { planes, spot, syncAlpha, replacePlates };
}
