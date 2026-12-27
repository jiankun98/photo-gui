declare module 'bidi-js' {
  export default function create(): {
    getEmbeddingLevels(text: string): { levels: Uint8Array };
    getReorderedIndices(text: string, levels: { levels: Uint8Array }): number[];
  };
}

declare module 'lcms-wasm' {
  export const TYPE_RGB_8: number, TYPE_RGB_16: number, TYPE_CMYK_8: number, TYPE_CMYK_16: number;
  export const cmsFLAGS_BLACKPOINTCOMPENSATION: number;
  export function instantiate(options?: { locateFile?: (file: string) => string }): Promise<{
    cmsOpenProfileFromMem(bytes: Uint8Array, length: number): number;
    cmsGetColorSpaceASCII(profile: number): string;
    cmsCreateTransform(src: number, input: number, dst: number, output: number, intent: number, flags: number): number;
    cmsDoTransform(transform: number, samples: Uint8Array | Uint16Array, count: number): Uint8Array | Uint16Array;
    cmsDeleteTransform(transform: number): void;
    cmsCloseProfile(profile: number): void;
  }>;
}
