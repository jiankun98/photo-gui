/**
 * Browser-side PNG rendering.
 *
 * scene → core/compiler → mount in page → snapdom capture → PNG bytes.
 * Package Canvas scripts are NOT executed unless explicitly enabled (edit mode only),
 * so the read-only viewer never runs package code.
 */

import { compileScene } from '@canvas-gui/core/compile';
import { readPngSize } from '@canvas-gui/core/package/browser';
import type { PackageContents } from '@canvas-gui/core/package/browser';
import { blobUrl, mimeOfPath } from './blob';
import { mountCompiledDocument } from './mount';

export interface RenderPngOptions {
  /** Only the future edit mode may enable this. */
  executeCanvasScripts?: boolean;
}

export interface RenderPngResult {
  png: Uint8Array;
  width: number;
  height: number;
  /** Canvas nodes left blank because package scripts were not executed. */
  skippedCanvasNodeIds: string[];
  compiledHtml: string;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function compileSceneForBrowser(contents: PackageContents): string {
  return compileScene(
    contents.scene,
    {
      getSource: (path) => new TextDecoder('utf-8').decode(contents.files.get(path) ?? new Uint8Array()),
      getAsset: (path) => {
        const data = contents.files.get(path);
        if (!data) return undefined;
        return { mime: mimeOfPath(path), base64: toBase64(data) };
      }
    },
    { assetMode: 'inline' }
  ).html;
}

export async function renderSceneToPng(
  contents: PackageContents,
  options: RenderPngOptions = {}
): Promise<RenderPngResult> {
  const { snapdom } = await import('@zumer/snapdom');
  const compiledHtml = compileSceneForBrowser(contents);

  const skipped: string[] = [];
  const stage = mountCompiledDocument(compiledHtml, contents, {
    executeCanvasScripts: options.executeCanvasScripts,
    onSkippedCanvasNodes: (ids) => skipped.push(...ids)
  });

  // Kept in the layout (painted behind the app) so snapdom can snapshot computed styles.
  const sandbox = document.createElement('div');
  sandbox.style.position = 'fixed';
  sandbox.style.left = '0';
  sandbox.style.top = '0';
  sandbox.style.zIndex = '-1';
  sandbox.style.pointerEvents = 'none';
  sandbox.appendChild(stage.host);
  document.body.appendChild(sandbox);
  const fontUrls: string[] = [];

  try {
    await stage.ready;

    const localFonts = (contents.scene.assets?.fonts ?? []).map((font) => {
      const data = contents.files.get(font.path);
      const src = data ? blobUrl(data, font.mime) : '';
      if (src) fontUrls.push(src);
      return {
        family: `CG Font ${font.id}`,
        src,
        weight: String(font.weight),
        style: font.style
      };
    });

    const capture = await snapdom(stage.host, {
      scale: 1,
      width: stage.width,
      height: stage.height,
      embedFonts: true,
      localFonts: localFonts.filter((font) => font.src !== '')
    });

    const canvas = await capture.toCanvas({ width: stage.width, height: stage.height, scale: 1 });
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((value) => (value ? resolve(value) : reject(new Error('canvas.toBlob 返回空'))), 'image/png');
    });

    const png = new Uint8Array(await blob.arrayBuffer());
    const size = readPngSize(png);
    if (!size || size.width !== stage.width || size.height !== stage.height) {
      throw new Error(
        `导出 PNG 尺寸不符：得到 ${size?.width ?? 0}x${size?.height ?? 0}，期望 ${stage.width}x${stage.height}`
      );
    }

    return { png, width: stage.width, height: stage.height, skippedCanvasNodeIds: skipped, compiledHtml };
  } finally {
    for (const url of fontUrls) URL.revokeObjectURL(url);
    sandbox.remove();
    stage.dispose();
  }
}
