/**
 * Lossless same-format preservation metadata for imported PSD/PSB files.
 *
 * The importer records a fingerprint of the UDD projection alongside the original
 * blob reference. When nothing in the projection changed, exportPsd returns the
 * original bytes verbatim instead of rebuilding a lossy approximation.
 */

import { sha256OfText } from '@canvas-gui/core/schema';
import type { UddDocument, UddNode } from '@canvas-gui/document';

const ORIGIN_KEY = 'nativeOrigin';

export interface PsdNativeOrigin {
  version: 1;
  sourceSha256: string;
  byteLength: number;
  psb: boolean;
  header: {
    version: 1 | 2;
    channels: number;
    width: number;
    height: number;
    bitsPerChannel: number;
    colorMode: number;
  };
  /** Digest of the UDD fields that affect PSD export, excluding the origin itself and `revision`. */
  documentDigest: string;
  /** Ordered raw layer refs and per-layer shallow digests used for native delta patching. */
  layerOrder?: string[];
  layerDigests?: Record<string, string>;
  pixelDigests?: Record<string, string>;
}

type OriginInput = Omit<PsdNativeOrigin, 'documentDigest' | 'layerOrder' | 'layerDigests' | 'pixelDigests'>;

const LAYER_REF = /^layers\/(?:\d+\/children\/)*\d+$/;

export function collectPsdLayerState(document: UddDocument): {
  order: string[];
  digests: Record<string, string>;
  pixelDigests: Record<string, string>;
  nodes: Record<string, UddNode>;
} {
  const order: string[] = [];
  const digests: Record<string, string> = {};
  const pixelDigests: Record<string, string> = {};
  const nodes: Record<string, UddNode> = {};
  const images = new Map(document.assets.images.map(asset => [asset.id, asset]));
  const visit = (node: UddNode): void => {
    const ref = node.source?.format === 'psd' ? node.source.rawRef : undefined;
    if (ref && LAYER_REF.test(ref)) {
      order.push(ref);
      nodes[ref] = node;
      const { children: _children, ...shallow } = node;
      // Replacing the asset behind an existing ID must invalidate its channels.
      const imageId = node.kind === 'image' ? node.image.assetId :
        node.kind === 'text' ? node.text.preview?.assetId : undefined;
      const asset = imageId ? images.get(imageId) : undefined;
      digests[ref] = sha256OfText(JSON.stringify(canonicalize(asset ? [shallow, asset.sha256, asset.width, asset.height] : shallow)));
      if (asset && node.kind === 'image') {
        // These fields affect the layer record, never its encoded pixels.
        const { name, opacity, visible, blendMode, ...content } = shallow;
        pixelDigests[ref] = sha256OfText(JSON.stringify(canonicalize([
          content, asset.sha256, asset.width, asset.height
        ])));
      }
    }
    for (const child of node.children ?? []) visit(child);
  };
  for (const page of document.pages) for (const child of page.children) visit(child);
  return { order, digests, pixelDigests, nodes };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonicalize(item));
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const entry = value[key];
      if (entry !== undefined) out[key] = canonicalize(entry);
    }
    return out;
  }
  if (typeof value === 'number' && Object.is(value, -0)) return 0;
  return value;
}

/**
 * Stable hash of the UDD fields that influence PSD export. Excludes the origin
 * record and the monotonically increasing `revision` counter.
 */
export function psdDocumentDigest(document: UddDocument): string {
  const { revision: _revision, extensions: rawExtensions, ...rest } = document;
  let extensions: Record<string, unknown> | undefined;
  if (isRecord(rawExtensions)) {
    const copy: Record<string, unknown> = { ...rawExtensions };
    if (isRecord(copy.psd)) {
      const { [ORIGIN_KEY]: _origin, ...otherPsd } = copy.psd;
      if (Object.keys(otherPsd).length > 0) copy.psd = otherPsd;
      else delete copy.psd;
    }
    if (Object.keys(copy).length > 0) extensions = copy;
  }
  const view = {
    ...rest,
    ...(extensions ? { extensions } : {})
  };
  return sha256OfText(JSON.stringify(canonicalize(view)));
}

/** Attach the native-origin record to a freshly imported UDD document. */
export function setPsdNativeOrigin(document: UddDocument, input: OriginInput): PsdNativeOrigin {
  const layerState = collectPsdLayerState(document);
  const origin: PsdNativeOrigin = {
    ...input,
    documentDigest: psdDocumentDigest(document),
    layerOrder: layerState.order,
    layerDigests: layerState.digests,
    pixelDigests: layerState.pixelDigests
  };
  const extensions: Record<string, unknown> = isRecord(document.extensions)
    ? { ...document.extensions }
    : {};
  const psd: Record<string, unknown> = isRecord(extensions.psd) ? { ...extensions.psd } : {};
  psd[ORIGIN_KEY] = origin;
  extensions.psd = psd;
  document.extensions = extensions;
  return origin;
}

/** Read a structurally valid native-origin record, or undefined for legacy documents. */
export function readPsdNativeOrigin(document: UddDocument): PsdNativeOrigin | undefined {
  if (!isRecord(document.extensions) || !isRecord(document.extensions.psd)) return undefined;
  const origin = document.extensions.psd[ORIGIN_KEY];
  if (!isRecord(origin) || origin.version !== 1) return undefined;
  if (
    typeof origin.sourceSha256 !== 'string' ||
    !Number.isInteger(origin.byteLength) ||
    (origin.byteLength as number) <= 0 ||
    typeof origin.psb !== 'boolean' ||
    typeof origin.documentDigest !== 'string' ||
    !Array.isArray(origin.layerOrder) ||
    typeof origin.layerDigests !== 'object' ||
    origin.layerDigests === null ||
    isRecord(origin.layerOrder) ||
    !isRecord(origin.header)
  ) {
    return undefined;
  }
  if (!origin.layerOrder.every((item) => typeof item === 'string') ||
      !Object.values(origin.layerDigests).every((item) => typeof item === 'string')) {
    return undefined;
  }
  const header = origin.header;
  if (
    (header.version !== 1 && header.version !== 2) ||
    typeof header.channels !== 'number' ||
    typeof header.width !== 'number' ||
    typeof header.height !== 'number' ||
    typeof header.bitsPerChannel !== 'number' ||
    typeof header.colorMode !== 'number'
  ) {
    return undefined;
  }
  return origin as unknown as PsdNativeOrigin;
}
