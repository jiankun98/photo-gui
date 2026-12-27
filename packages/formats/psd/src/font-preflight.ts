import { Face, Blob } from 'harfbuzzjs';
import { readPsd } from 'ag-psd';
import { readFontNames } from '@canvas-gui/formats-shared';
import { inspectPsdTextLayout } from './text-layout.js';
import { sha256OfBytes } from '@canvas-gui/core/schema';
import { namedInstances } from './type-shaping.js';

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
    const instances = new Map(Array.from(namedInstances(face), item =>
      [item.name, item.design.map(v => v / 65536)] as const));
    return { name: names.postScriptName, version: names.version, instances, axes, sha256: sha256OfBytes(bytes) };
  });
  return fontInfo.flatMap(({ name, version, axes }) => {
    const used = layers.filter(l => l.styles.some(s => s.font === name &&
      JSON.stringify(s.designCoordinates) === JSON.stringify(axes))).map(l => l.name);
    if (!used.length) return [];
    // A static font and a named variable instance can share the same
    // PostScript name while loading with very different default weights.
    const candidates = available.filter(f => f.name === name || f.instances.has(name));
    const match = candidates.find(f => {
      if (!axes) return f.name === name && !f.axes.length;
      const named = f.instances.get(name);
      return axes.length === f.axes.length && axes.every((value, i) =>
        value >= f.axes[i].min && value <= f.axes[i].max && (!named || named[i] === value));
    });
    const status = !candidates.length ? 'missing' : candidates.length > 1 ? 'ambiguous' :
      !match ? 'axis-mismatch' : !version || !match.version ? 'unknown-version' :
      version === match.version ? 'matched' : 'version-mismatch';
    const inventory = candidates.map(f => ({ name: f.name, version: f.version, sha256: f.sha256,
      coordinates: f.instances.get(name) }));
    return [{ name, version, axes, layers: used, status, availableVersion: match?.version, inventory }];
  });
}
