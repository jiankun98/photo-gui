import { Face, Blob } from 'harfbuzzjs';
import { readPsd } from 'ag-psd';
import { readFontNames } from '@canvas-gui/formats-shared';
import { inspectPsdTextLayout } from './text-layout.js';
import { instanceName } from './type-shaping.js';

// Check an explicit delivery inventory, without installing or scanning host fonts.
// Even equal names and versions do not prove identical font binaries.
export function preflightPsdFonts(input: Uint8Array, fonts: readonly Uint8Array[]) {
  const psd = readPsd(input, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true,
    skipLinkedFilesData: true, totalMemoryLimit: 512 * 1024 * 1024 });
  const { layers, fontInfo } = inspectPsdTextLayout(psd);
  const available = fonts.map(bytes => {
    const names = readFontNames(bytes);
    if (!names?.postScriptName) throw Error('Expected a named font binary');
    const face = new Face(new Blob(bytes), 0);
    const axes = Object.values(face.getAxisInfos()).sort((a, b) => a.axisIndex - b.axisIndex);
    return { name: names.postScriptName, version: names.version, face, axes };
  });
  return fontInfo.flatMap(({ name, version, axes }) => {
    const used = layers.filter(l => l.styles.some(s => s.font === name &&
      JSON.stringify(s.designCoordinates) === JSON.stringify(axes))).map(l => l.name);
    if (!used.length) return [];
    const candidates = available.filter(f => f.name === name || (axes && axes.length === f.axes.length &&
      instanceName(f.face, axes.map(v => Math.round(v * 65536))) === name));
    const match = candidates.find(f => !axes || (axes.length === f.axes.length &&
      axes.every((value, i) => value >= f.axes[i].min && value <= f.axes[i].max)));
    const status = !candidates.length ? 'missing' : candidates.length > 1 ? 'ambiguous' :
      !match ? 'axis-mismatch' : !version || !match.version ? 'unknown-version' :
      version === match.version ? 'matched' : 'version-mismatch';
    return [{ name, version, axes, layers: used, status, availableVersion: match?.version }];
  });
}
