/**
 * CSS color parser shared by exporters. Returns sRGB bytes plus alpha in 0..1.
 */

export interface ParsedColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

const BASIC_CSS_COLORS: Record<string, string> = {
  aqua: '#00ffff', black: '#000000', blue: '#0000ff', fuchsia: '#ff00ff',
  gray: '#808080', green: '#008000', lime: '#00ff00', maroon: '#800000',
  navy: '#000080', olive: '#808000', orange: '#ffa500', purple: '#800080',
  red: '#ff0000', silver: '#c0c0c0', teal: '#008080', white: '#ffffff', yellow: '#ffff00'
};

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function clampAlpha(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function parseRgbComponent(raw: string): number | undefined {
  const value = raw.trim();
  if (value.endsWith('%')) {
    const percent = Number(value.slice(0, -1));
    if (!Number.isFinite(percent)) return undefined;
    return clampByte((percent / 100) * 255);
  }
  const number = Number(value);
  if (!Number.isFinite(number)) return undefined;
  return clampByte(number);
}

function parseAlpha(raw: string | undefined): number {
  if (raw === undefined) return 1;
  const value = raw.trim();
  if (value.endsWith('%')) {
    const percent = Number(value.slice(0, -1));
    return Number.isFinite(percent) ? clampAlpha(percent / 100) : 1;
  }
  const number = Number(value);
  return Number.isFinite(number) ? clampAlpha(number) : 1;
}

/** Parse #rgb/#rgba/#rrggbb/#rrggbbaa, rgb()/rgba(), transparent and a few named colors. */
export function parseColor(value: string | undefined): ParsedColor | undefined {
  if (!value) return undefined;
  const raw = value.trim().toLowerCase();
  const text = BASIC_CSS_COLORS[raw] ?? raw;
  if (text.length === 0) return undefined;
  if (text === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  if (text === 'white') return { r: 255, g: 255, b: 255, a: 1 };
  if (text === 'black') return { r: 0, g: 0, b: 0, a: 1 };
  if (text.startsWith('#')) {
    const hex = text.slice(1);
    if (!/^[0-9a-f]+$/.test(hex)) return undefined;
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0]! + hex[0]!, 16);
      const g = parseInt(hex[1]! + hex[1]!, 16);
      const b = parseInt(hex[2]! + hex[2]!, 16);
      const a = hex.length === 4 ? parseInt(hex[3]! + hex[3]!, 16) / 255 : 1;
      return { r, g, b, a };
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      return { r, g, b, a };
    }
    return undefined;
  }
  const functional = /^rgba?\((.*)\)$/.exec(text);
  if (functional) {
    const body = functional[1]!;
    const parts = body.includes(',')
      ? body.split(',').map((part) => part.trim())
      : body.split(/[\s/]+/).filter((part) => part.length > 0);
    if (parts.length < 3) return undefined;
    const r = parseRgbComponent(parts[0]!);
    const g = parseRgbComponent(parts[1]!);
    const b = parseRgbComponent(parts[2]!);
    if (r === undefined || g === undefined || b === undefined) return undefined;
    return { r, g, b, a: parseAlpha(parts[3]) };
  }
  return undefined;
}
