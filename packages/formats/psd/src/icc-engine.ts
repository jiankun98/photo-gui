import { instantiate, TYPE_CMYK_8, TYPE_CMYK_16, TYPE_RGB_8, TYPE_RGB_16,
  cmsFLAGS_BLACKPOINTCOMPENSATION } from 'lcms-wasm';

export interface IccOptions {
  /** Complete ICC file. An embedded source profile is mandatory. */
  destination: Uint8Array;
  intent?: 'relative' | 'absolute' | 'perceptual' | 'saturation';
  blackPoint?: boolean;
  /** Ordered dithering when reducing the 16-bit transform result to RGB8 or CMYK8. */
  dither?: boolean;
  /** Convert the source merged image and omit editable layers. */
  flatten?: boolean;
  /** Opt in for normal RGB8 text over opaque backdrops. */
  compensateTextEdges?: boolean;
  /** Preserve appearance of normal, multiply and screen layers over an opaque RGB8 base. */
  compensateBlends?: boolean;
  /** Refine RGB8 to CMYK8 quantization for graphics using a small palette. */
  refineInks?: boolean;
  /** Browser bundlers can supply the emitted lcms.wasm URL. */
  wasmUrl?: string;
}

export type Samples = Uint8Array | Uint16Array;
const intents = { perceptual: 0, relative: 1, saturation: 2, absolute: 3 } as const;

function space(profile: Uint8Array) {
  if (!profile || profile.length < 132 || profile.length > 32 * 1024 * 1024 ||
      new DataView(profile.buffer, profile.byteOffset, 4).getUint32(0) !== profile.length ||
      String.fromCharCode(...profile.subarray(36, 40)) !== 'acsp') throw Error('Missing or invalid ICC profile');
  const name = String.fromCharCode(...profile.subarray(16, 20));
  if (name === 'RGB ') return 3;
  if (name === 'CMYK') return 4;
  throw Error('ICC conversion supports RGB and CMYK only');
}

export async function openIcc(source: Uint8Array, mode: number, bits: number, options: IccOptions) {
  const from = space(source), to = space(options.destination);
  if (from !== mode || (bits !== 8 && bits !== 16)) throw Error('ICC color mode mismatch or unsupported depth');
  const intent = intents[options.intent ?? 'relative'];
  if (!Number.isInteger(intent)) throw Error('Unsupported ICC intent');
  const cms = await instantiate(options.wasmUrl ? { locateFile: () => options.wasmUrl! } : {});
  const src = cms.cmsOpenProfileFromMem(source, source.length);
  let dst = 0;
  const handles = new Map<string, number>();
  // cmsFLAGS_NOOPTIMIZE keeps the full ICC transforms for small palettes.
  const flags = (options.blackPoint === false ? 0 : cmsFLAGS_BLACKPOINTCOMPENSATION) | 0x0400;
  function close() {
    for (const h of handles.values()) cms.cmsDeleteTransform(h);
    if (dst) cms.cmsCloseProfile(dst);
    if (src) cms.cmsCloseProfile(src);
  }
  function convert(data: Samples, reverse = false): Samples {
    const high = data instanceof Uint16Array;
    const rgb = high ? TYPE_RGB_16 : TYPE_RGB_8, cmyk = high ? TYPE_CMYK_16 : TYPE_CMYK_8;
    const input = reverse ? to : from, output = reverse ? from : to;
    const key = high + '/' + reverse;
    let h = handles.get(key);
    if (!h) {
      h = cms.cmsCreateTransform(reverse ? dst : src, input === 3 ? rgb : cmyk,
        reverse ? src : dst, output === 3 ? rgb : cmyk, intent, flags);
      if (!h) throw Error('ICC transformation unavailable');
      handles.set(key, h);
    }
    const size = data.length / input;
    if (!Number.isInteger(size)) throw Error('Invalid ICC sample count');
    const result = high ? new Uint16Array(size * output) : new Uint8Array(size * output);
    for (let i = 0; i < size; i += 65536) {
      const count = Math.min(65536, size - i);
      result.set(cms.cmsDoTransform(h, data.subarray(i * input, (i + count) * input), count), i * output);
    }
    return result;
  }
  try {
    dst = cms.cmsOpenProfileFromMem(options.destination, options.destination.length);
    if (!src || !dst || cms.cmsGetColorSpaceASCII(src) !== (from === 3 ? 'RGB' : 'CMYK') ||
        cms.cmsGetColorSpaceASCII(dst) !== (to === 3 ? 'RGB' : 'CMYK')) throw Error('Cannot read ICC profiles');
    return { from, to, close, convert };
  } catch (error) {
    close();
    throw error;
  }
}

export type IccEngine = Awaited<ReturnType<typeof openIcc>>;
