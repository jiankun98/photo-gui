import { compileScene, COMPILER_VERSION } from '@canvas-gui/core/compile';
import { packPackage } from '@canvas-gui/core/package/browser';
import { failResult, okResult, type Result, type Scene } from '@canvas-gui/core/schema';
import { projectUddToScene, type UddDocument } from '@canvas-gui/document';
import { formatError, type ExportOptions, type ExportResult } from '@canvas-gui/formats-shared';

export interface PackagePreview {
  preview: Uint8Array;
  report: unknown;
  rendererVersion: string;
  chromiumVersion?: string;
}

/** A caller supplies the renderer so the conversion package can also run in a Worker. */
export type PackagePreviewRenderer = (scene: Scene, html: string) => Promise<PackagePreview>;

export interface CgpkgExportOptions extends ExportOptions {
  renderPreview?: PackagePreviewRenderer;
}

function base64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 0x8000)));
  }
  return btoa(chunks.join(''));
}

export async function exportCgpkg(document: UddDocument, options: CgpkgExportOptions): Promise<Result<ExportResult>> {
  if (!options.renderPreview) return failResult([formatError('format.cgpkg.export', 'CGPKG_RENDERER_REQUIRED',
    'Exporting a .cgpkg requires a preview renderer')]);
  const projected = await projectUddToScene(document, {
    ...(options.pageId ? { pageId: options.pageId } : {}),
    ...(options.frameId ? { frameId: options.frameId } : {}),
    assets: options.assets,
    allowSystemFonts: true,
    resolveFont: async (request) => {
      if (!request.family || !options.assets) return undefined;
      const family = request.family.toLowerCase();
      const candidates = document.assets.fonts.filter((font) => font.sha256 &&
        (font.family.toLowerCase() === family || font.postScriptName?.toLowerCase() === family));
      candidates.sort((a, b) => Number((b.style === 'italic') === Boolean(request.italic)) -
        Number((a.style === 'italic') === Boolean(request.italic)) ||
        Math.abs((a.weight ?? 400) - (request.weight ?? 400)) - Math.abs((b.weight ?? 400) - (request.weight ?? 400)));
      for (const font of candidates) {
        const stored = await options.assets.get(font.sha256!);
        if (stored) return { family: font.family, weight: font.weight, style: font.style,
          mime: font.mime ?? stored.mime, bytes: stored.bytes };
      }
      return undefined;
    }
  });
  if (!projected.ok || !projected.data) return failResult(projected.errors, projected.warnings);
  const { scene, sources, assets, degraded, warnings } = projected.data;
  try {
    const compiled = compileScene(scene, {
      getSource: (path) => sources.get(path),
      getAsset: (path) => {
        const bytes = assets.get(path);
        if (!bytes) return undefined;
        const mime = [...(scene.assets?.images ?? []), ...(scene.assets?.fonts ?? [])].find((asset) => asset.path === path)?.mime;
        return { mime: mime ?? 'application/octet-stream', base64: base64(bytes) };
      }
    });
    const rendered = await options.renderPreview(scene, compiled.html);
    const packed = packPackage({ scene, sources, assets, preview: rendered.preview, compiledHtml: compiled.html,
      renderReport: rendered.report, versions: { compiler: COMPILER_VERSION, renderer: rendered.rendererVersion,
        chromium: rendered.chromiumVersion } });
    return okResult({ bytes: packed.bytes, fileName: options.fileName ?? 'design.cgpkg',
      mime: 'application/vnd.canvas-gui.package', warnings, degraded }, warnings);
  } catch (error) {
    return failResult([formatError('format.cgpkg.export', 'CGPKG_EXPORT_FAILED',
      error instanceof Error ? error.message : String(error))], warnings);
  }
}
