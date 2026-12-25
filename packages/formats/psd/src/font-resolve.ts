import type { UddFontAsset } from '@canvas-gui/document';

/**
 * Resolve a UDD font asset for a text style using asset id, PostScript name or family
 * name, disambiguating multi-weight/multi-style families by requested fontWeight
 * and fontStyle instead of blindly taking the first entry of the family.
 */
export function resolveFontAssetForStyle(
  style: { fontFamily?: string; fontWeight?: number; fontStyle?: string | undefined } | undefined,
  fonts: readonly UddFontAsset[]
): UddFontAsset | undefined {
  const family = style?.fontFamily;
  if (!family) return undefined;
  const trimmed = family.trim();
  if (!trimmed) return undefined;

  const targetWeight = style?.fontWeight ?? 400;
  const stylePenalty = (f: UddFontAsset): number => {
    if (!style?.fontStyle || !f.style) return 0;
    const wantItalic = style.fontStyle === 'italic' || style.fontStyle === 'oblique';
    const isItalic = f.style === 'italic';
    return wantItalic === isItalic ? 0 : 10000;
  };
  const pickBest = (candidates: UddFontAsset[]): UddFontAsset | undefined => {
    if (candidates.length <= 1) return candidates[0];
    let best = candidates[0]!;
    let bestScore = Math.abs((best.weight ?? 400) - targetWeight) + stylePenalty(best);
    for (let i = 1; i < candidates.length; i += 1) {
      const cand = candidates[i]!;
      const score = Math.abs((cand.weight ?? 400) - targetWeight) + stylePenalty(cand);
      if (score < bestScore) {
        best = cand;
        bestScore = score;
      }
    }
    return best;
  };

  const byId = pickBest(fonts.filter((f) => f.id === trimmed));
  if (byId) return byId;

  const lower = trimmed.toLowerCase();
  const byPs = fonts.filter((f) => f.postScriptName === trimmed);
  const candidates = byPs.length
    ? byPs
    : fonts.filter((f) =>
        f.family === trimmed ||
        f.postScriptName?.toLowerCase() === lower ||
        f.family.toLowerCase() === lower
      );
  return pickBest(candidates);
}

/** Resolve CSS-like lineHeight (number px, '24px', '1.5', '1.5em', '120%') to pixel leading. */
export function resolveLineHeightPx(lineHeight: number | string | undefined, fontSize: number): number | undefined {
  if (typeof lineHeight === 'number' && Number.isFinite(lineHeight) && lineHeight > 0) return lineHeight;
  if (typeof lineHeight !== 'string') return undefined;
  const text = lineHeight.trim().toLowerCase();
  if (!text || text === 'normal') return undefined;
  let value: number | undefined;
  if (/^-?\d+(?:\.\d+)?$/.test(text)) {
    const multiplier = Number(text);
    value = multiplier > 0 ? multiplier * fontSize : undefined;
  } else if (text.endsWith('px')) {
    const v = Number.parseFloat(text.slice(0, -2));
    value = Number.isFinite(v) && v > 0 ? v : undefined;
  } else if (text.endsWith('em')) {
    const v = Number.parseFloat(text.slice(0, -2));
    value = Number.isFinite(v) && v > 0 ? v * fontSize : undefined;
  } else if (text.endsWith('%')) {
    const v = Number.parseFloat(text.slice(0, -1));
    value = Number.isFinite(v) && v > 0 ? (v / 100) * fontSize : undefined;
  }
  return value !== undefined && Number.isFinite(value) && value > 0 && value <= 5000 ? value : undefined;
}
