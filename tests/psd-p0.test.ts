import { describe, expect, it } from 'vitest';
import { readPsd, writePsdUint8Array, type Layer, type Psd } from 'ag-psd';
import { collectUddNodes } from '@canvas-gui/document';
import { exportPsd, importPsd } from '@canvas-gui/formats-psd';
import { convertDesign } from '@canvas-gui/formats-convert';
import { inspectNativePsd } from '../packages/formats/psd/src/native-delta.js';

function pixels(width: number, height: number, rgb: [number, number, number]): { width: number; height: number; data: Uint8ClampedArray } {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = rgb[0]; data[i + 1] = rgb[1]; data[i + 2] = rgb[2]; data[i + 3] = 255;
  }
  return { width, height, data };
}

function findLayer(psd: Psd, name: string): Layer | undefined {
  let found: Layer | undefined;
  const walk = (ls?: Layer[]) => (ls ?? []).forEach((l) => {
    if (l.name === name) found = l;
    if (l.children) walk(l.children);
  });
  walk(psd.children);
  return found;
}

function textLayer(name: string, text: string, left: number, top: number): Layer {
  return {
    name, left, top, right: left + 140, bottom: top + 32,
    text: { text, transform: [1, 0, 0, 1, left, top + 22], style: { font: { name: 'ArialMT' }, fontSize: 20, fillColor: { r: 255, g: 255, b: 255 } } },
    imageData: pixels(140, 32, [255, 255, 255])
  };
}

describe('P0 lossless PSD conversion', () => {
  it('native delta patches text edits and add/remove/reorder while keeping untouched raw records byte-identical', async () => {
    const source = writePsdUint8Array({
      width: 320, height: 220,
      children: [
        {
          name: 'Masked', left: 20, top: 20, right: 90, bottom: 90, opacity: 0.9, clipping: true,
          imageData: pixels(70, 70, [220, 80, 60]),
          mask: { top: 20, left: 20, right: 90, bottom: 90, defaultColor: 0, imageData: pixels(70, 70, [255, 255, 255]) },
          effects: { outerGlow: { present: true, enabled: true, size: { units: 'Pixels', value: 3 }, color: { r: 255, g: 200, b: 0 }, opacity: 0.5, blendMode: 'screen' } }
        },
        { name: 'MoveMe', left: 120, top: 20, right: 180, bottom: 80, imageData: pixels(60, 60, [40, 160, 90]) },
        { name: 'DeleteMe', left: 190, top: 20, right: 250, bottom: 80, imageData: pixels(60, 60, [90, 60, 180]) },
        textLayer('TextA', 'Alpha Original', 20, 110),
        textLayer('TextB', 'Beta Original', 20, 150)
      ],
      imageResources: {
        resolutionInfo: {
          horizontalResolution: 300, horizontalResolutionUnit: 'PPI', widthUnit: 'Inches',
          verticalResolution: 300, verticalResolutionUnit: 'PPI', heightUnit: 'Inches'
        }
      }
    }, { generateThumbnail: false });

    const imp = await importPsd(source, { fileName: 'src.psd' });
    expect(imp.ok).toBe(true);
    if (!imp.ok) return;
    const { assets } = imp.data;
    const doc = structuredClone(imp.data.document);
    const frame = doc.pages[0]!.children[0]!;
    const tA = collectUddNodes(doc).find((n) => n.name === 'TextA') as Extract<typeof tA, { kind: 'text' }>;
    tA.text.runs[0]!.text = 'Alpha EDITED';
    const moveMe = collectUddNodes(doc).find((n) => n.name === 'MoveMe');
    if (moveMe) moveMe.opacity = 0.42;
    frame.children = frame.children.filter((n) => n.name !== 'DeleteMe');
    frame.children.reverse();
    frame.children.push({
      id: 'added-shape', name: 'AddedRect', kind: 'shape', frame: { x: 200, y: 110, width: 80, height: 30 },
      opacity: 1, visible: true, locked: false, shape: { type: 'rectangle' }, fills: [{ type: 'solid', color: '#e03030' }]
    });

    const out = await exportPsd(doc, { assets, fileName: 'out.psd', generateTextLayout: false });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.data.nativeDelta).toBeTruthy();
    expect(out.data.nativeDelta?.rewrittenLayers).toBe(3); // TextA, MoveMe, AddedRect
    expect(out.data.preservedFormat).toEqual({ bitsPerChannel: 8, colorMode: 3 });

    const origRaw = inspectNativePsd(source)!;
    const outRaw = inspectNativePsd(out.data.bytes)!;
    expect(outRaw).toBeTruthy();
    expect(Buffer.from(outRaw.composite).equals(Buffer.from(origRaw.composite))).toBe(true);
    expect(Buffer.from(outRaw.header).equals(Buffer.from(origRaw.header))).toBe(true);

    const maskedRef = collectUddNodes(imp.data.document).find((n) => n.name === 'Masked')!.source!.rawRef!;
    const maskedIdx = origRaw.refToRecord.get(maskedRef)!;
    const origRecord = origRaw.records[maskedIdx]!;
    const found = outRaw.records.some((r) =>
      Buffer.from(r.recordBytes).equals(Buffer.from(origRecord.recordBytes)) &&
      r.channels.length === origRecord.channels.length &&
      r.channels.every((c, i) => Buffer.from(c).equals(Buffer.from(origRecord.channels[i]!)))
    );
    expect(found).toBe(true);

    const parsed = readPsd(out.data.bytes, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true, skipLinkedFilesData: true });
    expect(parsed.children!.map((l) => l.name)).toEqual(frame.children.map((n) => n.name));
    expect(findLayer(parsed, 'TextA')?.text?.text).toBe('Alpha EDITED');
    expect(findLayer(parsed, 'TextB')?.text?.text).toBe('Beta Original');
    expect(findLayer(parsed, 'Masked')?.clipping).toBe(true);
    expect(findLayer(parsed, 'Masked')?.effects?.outerGlow).toBeTruthy();
    expect(findLayer(parsed, 'DeleteMe')).toBeUndefined();
  });

  it('keeps LyId unique for cloned layers sharing a source rawRef', async () => {
    const source = writePsdUint8Array({
      width: 48, height: 32,
      children: [{ name: 'A', left: 0, top: 0, right: 20, bottom: 20, imageData: pixels(20, 20, [10, 20, 30]) }]
    }, { generateThumbnail: false });
    const imp = await importPsd(source, { fileName: 'a.psd' });
    expect(imp.ok).toBe(true);
    if (!imp.ok) return;
    const doc = structuredClone(imp.data.document);
    const frame = doc.pages[0]!.children[0]!;
    const clone = structuredClone(frame.children[0]!);
    clone.id = 'clone-a';
    frame.children.push(clone);
    const out = await exportPsd(doc, { assets: imp.data.assets, fileName: 'clone.psd', generateTextLayout: false });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const parsed = readPsd(out.data.bytes, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true });
    const ids = parsed.children!.map((l) => l.id).filter((id) => id !== undefined);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('preserves bit depth, color mode, ICC profile, resolution resources and non-blank composite on rebuild', async () => {
    const icc = new Uint8Array(128).fill(19);
    const cases = [
      { label: '16-bit RGB', colorMode: 3, bitsPerChannel: 16 },
      { label: '32-bit RGB', colorMode: 3, bitsPerChannel: 32 },
      { label: 'CMYK 8-bit', colorMode: 4, bitsPerChannel: 8 },
      { label: 'Grayscale 8-bit', colorMode: 1, bitsPerChannel: 8 }
    ];
    for (const c of cases) {
      const src = writePsdUint8Array({
        width: 24, height: 16, colorMode: c.colorMode, bitsPerChannel: c.bitsPerChannel, channels: 4,
        children: [{ name: 'Layer', left: 0, top: 0, right: 24, bottom: 16, imageData: pixels(24, 16, [180, 90, 50]) }],
        imageResources: {
          resolutionInfo: {
            horizontalResolution: 200, horizontalResolutionUnit: 'PPI', widthUnit: 'Inches',
            verticalResolution: 200, verticalResolutionUnit: 'PPI', heightUnit: 'Inches'
          },
          iccProfile: icc
        }
      }, { generateThumbnail: false });
      const imp = await importPsd(src, { fileName: 'in.psd' });
      expect(imp.ok).toBe(true);
      if (!imp.ok) continue;
      const doc = structuredClone(imp.data.document);
      const layer = collectUddNodes(doc).find((n) => n.name === 'Layer');
      if (layer) layer.opacity = 0.6;
      const out = await exportPsd(doc, { assets: imp.data.assets, fileName: 'out.psd', generateTextLayout: false });
      expect(out.ok).toBe(true);
      if (!out.ok) continue;
      expect(out.data.preservedFormat).toEqual({ bitsPerChannel: c.bitsPerChannel, colorMode: c.colorMode });
      const parsed = readPsd(out.data.bytes, { useImageData: true, skipLayerImageData: true, skipThumbnail: true });
      expect(parsed.bitsPerChannel).toBe(c.bitsPerChannel);
      expect(parsed.colorMode).toBe(c.colorMode);
      expect(parsed.imageResources?.resolutionInfo?.horizontalResolution).toBe(200);
      expect(Buffer.from(parsed.imageResources!.iccProfile!).equals(Buffer.from(icc))).toBe(true);
      let nonZeroAlpha = 0;
      for (let i = 3; i < parsed.imageData!.data.length; i += 4) if (parsed.imageData!.data[i] > 0) nonZeroAlpha += 1;
      expect(nonZeroAlpha).toBeGreaterThan(100);
    }
  });

  it('reports preservedFormat through convertDesign and supports preserveColorMode=false', async () => {
    const src = writePsdUint8Array({
      width: 16, height: 16, colorMode: 3, bitsPerChannel: 16, channels: 3,
      children: [{ name: 'A', left: 0, top: 0, right: 16, bottom: 16, imageData: pixels(16, 16, [100, 150, 200]) }]
    }, { generateThumbnail: false });
    const conv = await convertDesign(src, { to: 'psd' });
    expect(conv.ok).toBe(true);
    if (!conv.ok) return;
    expect(conv.data.preservedOriginal).toBe(true); // unchanged same-format passthrough wins

    const convRebuild = await convertDesign(src, { to: 'psd', generateTextLayout: false, preserveColorMode: true, preserveOriginal: false });
    expect(convRebuild.ok).toBe(true);
    if (convRebuild.ok) expect(convRebuild.data.preservedFormat).toEqual({ bitsPerChannel: 16, colorMode: 3 });

    const convOverride = await convertDesign(src, { to: 'psd', generateTextLayout: false, preserveColorMode: false, preserveOriginal: false });
    expect(convOverride.ok).toBe(true);
    if (convOverride.ok) {
      const view = new DataView(convOverride.data.bytes.buffer, convOverride.data.bytes.byteOffset);
      expect(view.getUint16(22, false)).toBe(8);
    }
  });
});
