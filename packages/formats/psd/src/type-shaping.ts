import * as hb from 'harfbuzzjs';
import createBidi from 'bidi-js';
import type { LayerTextData } from 'ag-psd';
import type { UddTextLayout } from '@canvas-gui/document';
import type { readPointFont } from './point-font.js';
import { metrics, type Fragment } from './generate-text-layout.js';
import { geometry } from './type-geometry.js';
import { outlinePreview } from './type-preview.js';
import { coordinates, real, engineVersion, type Dictionary } from './txt2-engine.js';

const bidi = createBidi();

// A named variable instance can have its own PostScript name. Photoshop
// matches that name together with the axis coordinates in Txt2.
export function* namedInstances(face: hb.Face) {
  // A name lookup may grow the WASM heap and detach the original view.
  const bytes = face.referenceTable('fvar')?.slice();
  if (!bytes || bytes.length < 16) return;
  const table = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const axes = table.getUint16(8), stride = table.getUint16(14);
  if (!axes || stride !== 6 + axes * 4) return;
  const start = table.getUint16(4) + axes * table.getUint16(10);
  const end = start + stride * table.getUint16(12);
  if (end > bytes.length) throw Error('Truncated named font instances');
  for (let p = start; p < end; p += stride) {
    const id = table.getUint16(p + stride - 2);
    const name = id === 0xffff ? undefined : face.getName(id, 'en');
    if (name) yield { name, design: Array.from({ length: axes }, (_, i) => table.getInt32(p + 4 + i * 4)) };
  }
}

export function instanceName(face: hb.Face, design: number[]) {
  if (!design.length) return;
  for (const instance of namedInstances(face)) {
    if (design.length === instance.design.length && design.every((v, i) => instance.design[i] === v))
      return instance.name;
  }
}

export function createShapedFont(bytes: Uint8Array, parsed: ReturnType<typeof readPointFont>,
  weight?: number, settings: Record<string, number> = {}) {
  const face = new hb.Face(new hb.Blob(bytes), 0);
  const font = new hb.Font(face);
  const axes = Object.values(face.getAxisInfos()).sort((a, b) => a.axisIndex - b.axisIndex);
  if (Object.keys(settings).some(k => !axes.some(a => a.tag === k))) throw Error('Unknown variation axis');
  const design = axes.map(axis => {
    const n = settings[axis.tag] ?? (axis.tag === 'wght' ? weight : undefined) ?? axis.default;
    if (!Number.isFinite(n) || n < axis.min || n > axis.max) throw Error('Invalid ' + axis.tag + ' coordinate');
    return Math.round(n * 65536);
  });
  font.setVariations(axes.map((axis, i) => new hb.Variation(axis.tag, design[i] / 65536)));
  const base = parsed.instance();
  const p = font.glyphExtents(font.nominalGlyph(112) ?? 0);
  if (parsed.script === 3 && p) {
    const descent = Math.round(-(p.yBearing + p.height) / face.upem * 65536) / 65536;
    base.descent += descent - base.innerDescent;
    base.innerAscent = base.ascent;
    base.innerDescent = 1 - base.ascent;
  }
  return { font, cjk: parsed.script === 3, name: instanceName(face, design), units: face.upem, metrics: { ...base, weight: design[axes.findIndex(a => a.tag === 'wght')],
    design: axes.length ? design : undefined } };
}
export type ShapedFont = ReturnType<typeof createShapedFont>;
type Run = ReturnType<typeof metrics> & { shaped: ShapedFont; color: { r: number; g: number; b: number } };
type Glyph = { id: number; advance: number; dx: number; dy: number; cluster: number };
type Piece = { run: Run; level: number; glyphs: Glyph[] };
const segmenter = new Intl.Segmenter('und', { granularity: 'grapheme' });

function shape(value: string, start: number, run: Run, level: number, vertical: boolean) {
  const buf = new hb.Buffer();
  buf.addText(value);
  buf.guessSegmentProperties();
  buf.setDirection(vertical ? hb.Direction.TTB : level % 2 ? hb.Direction.RTL : hb.Direction.LTR);
  // Apply the font's proportional CJK punctuation metrics without narrowing
  // Latin or ideographic advances in the same script run.
  const features = vertical ? [] : Array.from(value.matchAll(/[，。！？、：；（）【】《》]/gu),
    m => new hb.Feature('palt', 1, m.index, m.index + 1));
  // Native horizontal CJK layouts use the nominal ASCII figures, even
  // after a Latin span. Leave other localized glyphs and punctuation alone.
  if (!vertical && run.shaped.cjk) {
    for (const m of value.matchAll(/[0-9]+/g))
      features.push(new hb.Feature('locl', 0, m.index, m.index + m[0].length));
  }
  hb.shape(run.shaped.font, buf, features);
  const scale = run.size / run.shaped.units;
  return buf.getGlyphInfosAndPositions().map(g => {
    if (!g.codepoint) throw Error('Missing glyph at UTF-16 offset ' + (start + g.cluster));
    const advance = vertical ? -g.yAdvance! : g.xAdvance!;
    // Photoshop rounds the CJK ascender outward to whole font units.
    // Carry that fraction through the vertical pen instead of accumulating
    // an offset between the native reflow and the cached outlines.
    const extra = vertical && run.shaped.cjk && advance === run.shaped.units
      ? Math.ceil(run.face.ascent * run.shaped.units) - Math.round(run.face.ascent * run.shaped.units) : 0;
    return { id: g.codepoint, advance: (advance + extra) * scale + run.spacing,
      dx: g.xOffset! * scale, dy: -g.yOffset! * scale, cluster: start + g.cluster };
  });
}

// Resolve embedding levels before visual reordering. Keep combining marks with
// the script of their base and shape entire script runs, not individual letters.
function pieces(value: string, base: number, styles: Run[], vertical: boolean): Piece[] {
  const embedding = bidi.getEmbeddingLevels(value);
  const indices = bidi.getReorderedIndices(value, embedding);
  const groups: { start: number; end: number; run: Run; level: number; script: string }[] = [];
  const groupAt: number[] = [];
  for (const { segment, index } of segmenter.segment(value)) {
    const run = styles[base + index], level = embedding.levels[index];
    const script = /\p{Script=Thai}/u.test(segment) ? 'thai' : /\p{Script=Arabic}/u.test(segment) ? 'arabic' :
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(segment) ? 'cjk' :
      /\p{Letter}/u.test(segment) ? 'other' : '';
    const prev = groups[groups.length - 1];
    if (!prev || prev.level !== level || prev.run !== run || (script && prev.script && prev.script !== script)) {
      groups.push({ start: index, end: index + segment.length, run, level, script });
    } else {
      prev.end += segment.length;
      prev.script ||= script;
    }
    for (let j = 0; j < segment.length; j++) {
      if (styles[base + index + j] !== run) throw Error('Style splits a grapheme');
      groupAt.push(groups.length - 1);
    }
  }
  return [...new Set(indices.map(i => groupAt[i]))].map(i => {
    const { start, end, run, level } = groups[i];
    return { run, level, glyphs: shape(value.slice(start, end), base + start, run, level, vertical) };
  });
}

function wrap(value: string, base: number, styles: Run[], measure: number): number[] {
  if (!measure || !value) return [value.length];
  const widths = new Map<number, number>();
  for (const piece of pieces(value, base, styles, false)) for (const g of piece.glyphs) {
    const i = g.cluster - base;
    widths.set(i, (widths.get(i) ?? 0) + g.advance);
  }
  const ends: number[] = [];
  let width = 0, last = 0, breakAt = 0, breakWidth = 0;
  for (const { segment, index } of segmenter.segment(value)) {
    if (!widths.has(index)) continue;
    const advance = widths.get(index)!;
    const space = /^\s+$/u.test(segment);
    // Reserve closing punctuation with its base. At the line boundary,
    // hanging punctuation would otherwise move an extra glyph onto the line.
    let required = advance;
    for (let j = index + segment.length; j < value.length && /[，。！？、：；）】》]/u.test(value[j]); j++)
      required += widths.get(j) ?? 0;
    if (!space && width + required > measure && index > last && !/^[，。！？、：；）】》]/u.test(segment)) {
      last = breakAt > last ? breakAt : index;
      ends.push(last);
      width = last === index ? 0 : width - breakWidth;
    }
    width += advance;
    if (space || /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\-。，、]/u.test(segment)) {
      breakAt = index + segment.length;
      breakWidth = width;
    }
  }
  ends.push(value.length);
  return ends;
}

// Photoshop positions rotated outlines near integer pixel origins. Ease the
// transition across the middle sixteenth of each pixel to avoid whole-pixel
// jumps when the sampled path crosses a rounding boundary.
function curveOrigin(v: number) {
  const base = Math.floor(v);
  return base + Math.max(0, Math.min(1, 0.5 + 16 * (v - base - 0.5)));
}

export function composeShaped(text: LayerTextData, fragments: Fragment[], index: number, layout: UddTextLayout) {
  const { path, width, height, vertical, along, length } = geometry(layout, text);

  const ratio = (fragments[0].style.leading ?? fragments[0].style.fontSize! * 1.2) / fragments[0].style.fontSize!;
  const curve = layout.type === 'curve', box = layout.type === 'paragraph';
  text.antiAlias = 'crisp';
  text.paragraphStyle = { ...text.paragraphStyle, everyLineComposer: false, autoLeading: ratio, leadingType: 1 };

  const runs = fragments.map(f => {
    const color = f.style.fillColor ?? { r: 0, g: 0, b: 0 };
    if (!('r' in color) || !f.shaped) throw Error('Expected RGB shaped font');
    const m = metrics(f);
    if (vertical) { m.top = m.innerTop = -m.size / 2; m.bottom = m.innerBottom = m.size / 2; }
    return { ...m, color, shaped: f.shaped };
  });
  runs[runs.length - 1].length++;
  const styles = runs.flatMap(run => Array<Run>(run.length).fill(run));
  const content = text.text.replace(/\n/g, '\r') + '\r';
  if (styles.length !== content.length || content.length > 32768) throw Error('Invalid text run length');
  const align = ['left', 'right', 'center'].indexOf(text.paragraphStyle?.justification ?? 'left');
  if (align < 0) throw Error('Unsupported shaped alignment');
  // Large and warped outlines have a continuous alpha cache.
  const preview = outlinePreview(layout.type !== 'arc' && runs.every(r => r.size < 100));
  const lines: Dictionary[] = [], glyphLines: number[][] = [], counts: Dictionary[] = [], paragraphs: Dictionary[] = [];
  let offset = 0, y = 0, previousAscent = 0, left = 0, right = width, top = 0, bottom = height;
  for (const paragraph of text.text.split('\n')) {
    if (paragraph.length > 8192) throw Error('Paragraph too long');
    const ends = wrap(paragraph, offset, styles, box ? width : 0);
    paragraphs.push({ 0: { 0: { 0: '', 5: { 0: align, 7: real(ratio), 8: 1, 9: false, 24: 0, 27: 3, 28: 2, 29: false, 35: 1 }, 6: 1 } }, 1: paragraph.length + 1 });
    counts.push({ 0: { 1: ends.length }, 1: paragraph.length + 1 });
    let start = 0;
    for (const end of ends) {
      if (lines.length >= 8192 || ((curve || vertical || layout.type === 'arc') && lines.length))
        throw Error('Unsupported multiline geometry');
      const terminal = end === paragraph.length;
      const line = paragraph.slice(start, end);
      // Photoshop shapes the implicit paragraph terminator as a space. Include
      // its kerning pair in the last LTR advance, especially for warp bounds.
      const joinMarker = terminal && !vertical && !/[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(line);
      const shaped = pieces(line + (joinMarker ? ' ' : ''), offset + start, styles, vertical);
      // Shape each script separately, then pack adjacent LTR glyphs with the
      // same character style into a single Photoshop rendering group.
      const chunks: Piece[] = [];
      for (const part of shaped) {
        const prev = chunks.at(-1);
        if (prev && !vertical && !curve && !prev.level && !part.level && prev.run === part.run)
          prev.glyphs.push(...part.glyphs);
        else chunks.push(part);
      }
      const tail = styles[offset + end];
      if (terminal && !joinMarker) {
        // Photoshop keeps the vertical paragraph terminator in a separate
        // rotated group with the horizontal space advance.
        const blank = shape(' ', offset + end, tail, 0, false);
        const last = chunks[chunks.length - 1];
        if (last?.level === 0 && last.run === tail && !vertical) last.glyphs.push(...blank);
        else chunks.push({ run: tail, level: 0, glyphs: blank });
      }
      const active = chunks.map(p => p.run);
      const ascent = Math.min(...active.map(r => r.top)), descent = Math.max(...active.map(r => r.bottom));
      const innerTop = Math.min(...active.map(r => r.innerTop)), innerBottom = Math.max(...active.map(r => r.innerBottom));
      if (lines.length) y += Math.max(...active.map(r => r.leading)) + previousAscent - ascent;
      else if (box) y = Math.max(...active.map(r => Math.max(0.5, 2 * r.face.ascent - 1) * r.size));
      previousAscent = ascent;
      if (box && y + innerBottom > height) throw Error('Paragraph exceeds box height');
      const glyphs = chunks.flatMap(chunk => chunk.glyphs);
      const ids = glyphs.map(g => g.id);
      const lineWidth = glyphs.reduce((sum, g) => sum + (g.cluster === offset + end ? 0 : g.advance), 0);
      if (curve && lineWidth > length) throw Error('Text exceeds curve');
      const x = ((curve ? length : box ? width : 0) - lineWidth) * (align === 2 ? 0.5 : align);
      if (!lines.length) top = y + ascent;
      bottom = Math.max(bottom, y + descent);
      left = Math.min(left, x);
      right = Math.max(right, x + lineWidth);
      if (vertical) { left = ascent; right = descent; top = 0; bottom = lineWidth; }
      const [tx, ty] = text.transform!.slice(4);
      const bend = layout.type === 'arc' ? layout.bend * Math.PI / 100 : 0;
      let pen = 0;
      const groups: Dictionary[] = chunks.map(({ run, level, glyphs }, part) => {
        const origin = pen, xs: number[] = [], ys: number[] = [], advance: number[] = [], matrices: number[] = [];
        const last = part === chunks.length - 1 && terminal;
        const scale = run.size / run.shaped.units;
        let local = 0;
        for (const g of glyphs) {
          const distance = x + pen, middle = g.advance / 2;
          const loc = curve ? along(distance + middle) : { x: distance + middle, y, cos: 1, sin: 0 };
          const baseX = loc.x - middle * loc.cos, baseY = loc.y - middle * loc.sin;
          if (curve) {
            xs.push(baseX - text.boxBounds![0]); ys.push(baseY - text.boxBounds![1] - ascent);
            matrices.push(loc.cos, loc.sin, -loc.sin, loc.cos, 0, 0);
          } else if (vertical) {
            xs.push(-ascent); ys.push(local);
          } else {
            xs.push(local + g.dx); ys.push(-ascent + g.dy);
          }
          advance.push(local);
          if (g.cluster !== offset + end) {
            // Subpixel positioning is finer for smaller glyphs. Quantize
            // only the raster origin, never advances or cluster offsets.
            const grid = run.size < 24 ? 4 : run.size < 32 ? 2 : 1;
            const raster = curve ? along(distance + middle, true) : loc;
            const drawX = curve ? curveOrigin(tx + raster.x - middle * raster.cos) :
              run.spacing ? tx + baseX : Math.round((tx + baseX) * grid) / grid;
            const drawY = curve ? curveOrigin(ty + raster.y - middle * raster.sin) : Math.round(ty + baseY);
            preview.glyph(run.shaped.font, g.id, run.color, (u, v) => {
              const a = u * scale + g.dx, b = -v * scale + g.dy;
              if (vertical) {
                const unit = run.shaped.units;
                const rise = Math.ceil(run.face.ascent * unit) / unit;
                if (run.shaped.cjk && Math.abs(g.dy - run.size) < 1e-6)
                  return [Math.round(tx + g.dx) + u * scale, Math.round(ty + distance + rise * run.size) - v * scale];
                return [tx + a, ty + distance + b - (run.face.ascent - 0.76) * run.size];
              }
              if (bend && lineWidth) {
                const angle = ((pen + a) / lineWidth - 0.5) * bend;
                // The undeformed line is the inner chord. The glyphs extend
                // outward from its lower (positive) or upper (negative) edge.
                const radius = lineWidth / (2 * Math.sin(bend / 2));
                const center = bend > 0 ? descent : ascent;
                return [tx + x + lineWidth / 2 + (radius - b + center) * Math.sin(angle),
                  ty + center + radius * Math.cos(bend / 2) - (radius - b + center) * Math.cos(angle)];
              }
              return [drawX + a * raster.cos - b * raster.sin, drawY + b * raster.cos + a * raster.sin];
            });
          }
          pen += g.advance;
          local += g.advance;
        }
        advance.push(local);
        if (curve) {
          const loc = along(x + pen);
          xs.push(loc.x - text.boxBounds![0]); ys.push(loc.y - text.boxBounds![1] - ascent);
          matrices.push(loc.cos, loc.sin, -loc.sin, loc.cos, 0, 0);
        } else if (vertical) { xs.push(-ascent); ys.push(local); }
        else { xs.push(local); ys.push(-ascent); }
        const markerX = (1 - run.face.ascent) * run.size;
        const edge = last ? lineWidth : pen;
        const bounds = vertical ? coordinates(ascent, origin, descent, edge)
          : coordinates(x + origin, y + ascent, x + edge, y + descent);
        return {
          99: '/G', 0: origin ? { 0: coordinates(origin, 0) } : undefined,
          1: coordinates(0, ascent, edge - origin, descent), 8: bounds, 9: last ? bounds : undefined,
          10: { 0: [{ 0: glyphs[0].cluster - offset - start || (vertical ? undefined : 0), 3: vertical ? (last ? 2 : 1) : undefined,
            8: false, 9: level, 10: 0 }], 1: [glyphs.length] },
          11: last || undefined, 12: real(ascent), 13: real(descent), 14: true, 20: 0,
          21: { 0: glyphs.map(g => g.id), 1: vertical ? coordinates(last ? markerX : -ascent) : coordinates(...xs), 2: coordinates(...ys),
            3: curve ? coordinates(...matrices) : undefined, 4: !vertical ? coordinates(...advance) : undefined,
            5: curve ? undefined : vertical ? 3 : 1 },
          22: last && vertical ? { 0: [4], 1: coordinates(markerX), 2: coordinates(local / 2, local) } :
            last && !curve ? {
            0: [offset + end === content.length - 1 ? 4 : 115],
            1: coordinates(edge - origin, local), 2: coordinates(-ascent)
          } : undefined,
          23: vertical || last || undefined, 24: 0, 25: real(innerTop), 26: real(innerBottom)
        };
      });
      const units = end - start + Number(terminal);
      let cursor = 0;
      const advances = glyphs.map(g => cursor += g.advance);
      const lengths = vertical ? chunks.map(c => c.glyphs.length) : [units];
      let position = 0;
      const starts = lengths.map(n => { const at = position; position += n; return at; });
      const positions = units === ids.length && !curve && chunks.every(c => c.level === 0)
        ? { 0: units, 1: units, 2: units, 3: lengths.flatMap((n, i) => [n, starts[i]]), 5: units,
            7: coordinates(...advances), 13: false, 14: [units * 16 + 1], 15: { 0: starts, 1: lengths }, 17: units } : undefined;
      const span: Dictionary = { 99: '/S', 0: x ? { 0: coordinates(x, 0) } : undefined,
        15: { 0: units, 2: positions ? units : 0, 5: !!positions, 6: 0, 7: positions }, 20: offset + start, 6: groups };
      lines.push({ 99: '/L', 0: y ? { 0: coordinates(0, y) } : undefined,
        1: coordinates(0, ascent, width, descent), 6: [span], 10: y ? real(y) : undefined,
        14: real(ascent), 15: real(descent), 16: real(innerTop), 17: real(innerBottom) });
      glyphLines.push(ids);
      start = end;
    }
    offset += paragraph.length + 1;
  }
  const rect = box || curve ? coordinates(0, 0, width, height) : undefined;
  const frame: Dictionary = {
    // The vertical frame rotation is an integer enum in Txt2. A real 90.0
    // triggers a compatibility warning with Photoshop’s crisp rasterizer.
    99: '/F', 0: vertical ? { 1: 90 } : undefined, 1: rect, 5: 2, 10: index,
    6: [{ 99: '/R', 1: rect, 6: [{ 99: '/R', 1: rect, 5: 2, 6: lines }] }]
  };
  const editor: Dictionary = {
    0: { 0: content, 5: { 0: paragraphs },
      6: { 0: runs.map(r => ({ 0: { 0: { 0: '', 5: 0, // Pair nominal CJK digits with Photoshop's corresponding language
        // setting. Using the default Latin run here triggers font substitution.
        6: { ...r.character, 11: 1, 18: true, 38: r.shaped.cjk && !vertical ? 64 : undefined } } },
        1: r.length })) },
      10: { 0: 1, 2: true } },
    1: { 0: [{ 0: index }], 1: { 0: counts }, 2: [{ 99: '/PC', 5: 0, 6: [frame] }], 4: engineVersion, 5: 0 }
  };
  const points = (value: number) => ({ units: 'Points' as const, value });
  const pixels = preview.render();
  if (curve) {
    left = pixels.left; right = Math.max(pixels.right, text.boxBounds![2]);
    top = pixels.top; bottom = Math.max(pixels.bottom, text.boxBounds![3]);
  }
  if (layout.type === 'arc') {
    text.boundingBox = { left: points(left), top: points(top), bottom: points(bottom), right: points(right) };
    Object.assign(text, { left, top, bottom, right });
  }
  return { editor, path, glyphLines, preview: pixels,
    bounds: { left: points(left), top: points(top), right: points(right), bottom: points(bottom) } };
}
