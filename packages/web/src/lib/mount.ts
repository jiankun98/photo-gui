/**
 * Mount a compiled canvas-gui document into the current page.
 *
 * This is the browser-side twin of `core/compiler/runtime.ts`: it builds the stage
 * Shadow DOM, isolates SVG, loads package fonts and decodes images. Package Canvas
 * scripts are only executed when `executeCanvasScripts` is true — the read-only viewer
 * keeps it false so no package code ever runs.
 */

import type { PackageContents } from '@canvas-gui/core/package/browser';

export interface MountOptions {
  /** Execute package Canvas 2D scripts. Read-only mode must keep this false. */
  executeCanvasScripts?: boolean;
  /** Called with the ids of canvas nodes that were skipped. */
  onSkippedCanvasNodes?(ids: string[]): void;
}

export interface MountedStage {
  host: HTMLElement;
  width: number;
  height: number;
  /** Resolves when fonts and images are ready. */
  ready: Promise<void>;
  /** Canvas node ids present in the scene. */
  canvasNodeIds: string[];
  dispose(): void;
}

interface CompiledConfig {
  canvas: { width: number; height: number; deviceScaleFactor: number };
  tokens: Record<string, string>;
  fonts: { id: string; family: string }[];
  images: { id: string; src: string }[];
  canvases: {
    id: string;
    width: number;
    height: number;
    deviceScaleFactor: number;
    seed: number;
    params: Record<string, unknown>;
  }[];
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Register package fonts with the FontFace API. Blob URLs avoid huge data: strings. */
async function registerFonts(contents: PackageContents, fonts: CompiledConfig['fonts']): Promise<void> {
  const loads: Promise<unknown>[] = [];
  for (const font of fonts) {
    const asset = (contents.scene.assets?.fonts ?? []).find((item) => item.id === font.id);
    if (!asset) continue;
    const data = contents.files.get(asset.path);
    if (!data) continue;
    const face = new FontFace(font.family, data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer, {
      weight: String(asset.weight),
      style: asset.style
    });
    loads.push(
      face
        .load()
        .then((loaded) => {
          (document as unknown as { fonts: { add(face: FontFace): void } }).fonts.add(loaded);
        })
        .catch(() => undefined)
    );
  }
  await Promise.all(loads);
}

function isolateSvg(shadow: ShadowRoot, tokens: Record<string, string>): void {
  const declarations = Object.entries(tokens)
    .map(([name, value]) => `${name}:${value}`)
    .join(';');
  for (const wrapper of Array.from(shadow.querySelectorAll('[data-cg-svg]'))) {
    const template = wrapper.querySelector('template');
    if (!template) continue;
    const root = wrapper.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    const fit = wrapper.getAttribute('data-cg-fit') || 'contain';
    style.textContent =
      `:host{display:block;width:100%;height:100%${declarations ? `;${declarations}` : ''}}` +
      'svg{display:block;width:100%;height:100%}' +
      (fit === 'none'
        ? ':host{display:flex;align-items:center;justify-content:center}svg{width:auto;height:auto;max-width:100%;max-height:100%}'
        : '');
    root.appendChild(style);
    root.appendChild(template.content.cloneNode(true));
    wrapper.removeChild(template);
  }
}

async function decodeImages(shadow: ShadowRoot): Promise<void> {
  const images = Array.from(shadow.querySelectorAll('img'));
  await Promise.all(
    images.map(async (image) => {
      try {
        await image.decode();
      } catch {
        // A failed decode must not block the capture; the pixel result will show it.
      }
    })
  );
}

/** Build the stage from a compiled document string, without executing its scripts. */
export function mountCompiledDocument(
  compiledHtml: string,
  contents: PackageContents,
  options: MountOptions = {}
): MountedStage {
  const parsed = new DOMParser().parseFromString(compiledHtml, 'text/html');
  const template = parsed.getElementById('cg-template') as HTMLTemplateElement | null;
  const configScript = parsed.getElementById('cg-config');
  if (!template || !configScript) {
    throw new Error('编译结果缺少 cg-template 或 cg-config');
  }
  const config = JSON.parse(configScript.textContent || '{}') as CompiledConfig;

  const host = document.createElement('div');
  host.style.position = 'relative';
  host.style.width = `${config.canvas.width}px`;
  host.style.height = `${config.canvas.height}px`;
  host.style.overflow = 'hidden';
  host.style.background = contents.scene.canvas.background ?? '#ffffff';

  const shadow = host.attachShadow({ mode: 'open' });
  shadow.appendChild(template.content.cloneNode(true));
  isolateSvg(shadow, config.tokens ?? {});

  const canvasNodeIds = config.canvases.map((canvas) => canvas.id);
  const skipped: string[] = [];

  const ready = (async () => {
    await registerFonts(contents, config.fonts ?? []);
    await decodeImages(shadow);

    if (!options.executeCanvasScripts) {
      skipped.push(...canvasNodeIds);
      return;
    }

    // Executing package code is only allowed in the future edit mode.
    const registry = new Map<string, (env: unknown) => Promise<void>>();
    const cg = {
      registerCanvas(id: string, renderer: (env: unknown) => Promise<void>) {
        registry.set(id, renderer);
      }
    };
    for (const node of config.canvases) {
      const source = parsed.querySelector(`script[data-cg-canvas-source="${node.id}"]`);
      if (!source?.textContent) continue;
      // eslint-disable-next-line no-new-func
      new Function('CG', source.textContent)(cg);
    }

    const decoded = new Map<string, HTMLImageElement>();
    for (const asset of config.images ?? []) {
      const image = new Image();
      image.src = asset.src;
      try {
        await image.decode();
        decoded.set(asset.id, image);
      } catch {
        // ignore: the renderer will report a missing asset
      }
    }

    for (const node of config.canvases) {
      const element = shadow.querySelector(`canvas[data-cg-canvas-id="${node.id}"]`) as HTMLCanvasElement | null;
      const renderer = registry.get(node.id);
      if (!element || !renderer) continue;
      element.width = Math.round(node.width * node.deviceScaleFactor);
      element.height = Math.round(node.height * node.deviceScaleFactor);
      const ctx = element.getContext('2d');
      if (!ctx) continue;
      await renderer({
        id: node.id,
        canvas: element,
        ctx,
        width: element.width,
        height: element.height,
        deviceScaleFactor: node.deviceScaleFactor,
        seed: node.seed,
        rng: mulberry32(node.seed),
        params: node.params ?? {},
        time: 0,
        assets: {
          hasImage: (id: string) => decoded.has(id),
          getImage: async (id: string) => decoded.get(id)
        },
        report: { warn: () => undefined }
      });
    }
  })().then(() => {
    if (skipped.length > 0) options.onSkippedCanvasNodes?.(skipped);
  });

  return {
    host,
    width: config.canvas.width,
    height: config.canvas.height,
    ready,
    canvasNodeIds,
    dispose: () => host.remove()
  };
}
