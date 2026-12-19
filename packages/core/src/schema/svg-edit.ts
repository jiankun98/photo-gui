/**
 * Surgical SVG source editing.
 *
 * The scene stores SVG as opaque source, so edits must not rewrite the whole document:
 * a DOM serializer would reorder attributes, normalise whitespace and change every byte.
 * This module locates byte ranges inside the original text and patches only those ranges.
 *
 * Browser-safe and pure: every function takes a source string and returns a new one.
 */

export interface SvgAttributeLocation {
  name: string;
  /** Start of the attribute name. */
  start: number;
  /** End of the whole attribute (after value and closing quote). */
  end: number;
  valueStart: number;
  valueEnd: number;
  quote: '"' | "'" | '';
}

export interface SvgElementLocation {
  /** Same structural path as `scanSvgMovableItems`, e.g. `svg>g[1]>g[2]`. */
  path: string;
  tag: string;
  /** Index of `<`. */
  startTagStart: number;
  /** Index after `>` (or after `/>`). */
  startTagEnd: number;
  selfClosing: boolean;
  attributes: SvgAttributeLocation[];
}

const NAME_PATTERN = /[A-Za-z_:][A-Za-z0-9_.:-]*/y;

function readName(source: string, from: number): { name: string; end: number } | undefined {
  NAME_PATTERN.lastIndex = from;
  const match = NAME_PATTERN.exec(source);
  if (!match) return undefined;
  return { name: match[0], end: from + match[0].length };
}

function isSpace(char: string | undefined): boolean {
  return char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '\f';
}

function skipSpace(source: string, from: number): number {
  let index = from;
  while (index < source.length && isSpace(source[index])) index += 1;
  return index;
}

/**
 * Locate every element start tag with byte ranges.
 * Comments, CDATA, processing instructions and doctypes are skipped.
 */
export function locateSvgElements(source: string): SvgElementLocation[] {
  const out: SvgElementLocation[] = [];
  const stack: { path: string; counters: Map<string, number> }[] = [];
  let index = 0;

  while (index < source.length) {
    const lt = source.indexOf('<', index);
    if (lt < 0) break;

    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt + 4);
      index = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith('<![CDATA[', lt)) {
      const end = source.indexOf(']]>', lt + 9);
      index = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith('<?', lt)) {
      const end = source.indexOf('?>', lt + 2);
      index = end < 0 ? source.length : end + 2;
      continue;
    }
    if (source.startsWith('<!', lt)) {
      // Doctype or other declaration: skip to the matching `>` honouring quotes.
      let cursor = lt + 2;
      let quote: string | undefined;
      while (cursor < source.length) {
        const char = source[cursor]!;
        if (quote) {
          if (char === quote) quote = undefined;
        } else if (char === '"' || char === "'") {
          quote = char;
        } else if (char === '>') {
          break;
        }
        cursor += 1;
      }
      index = cursor + 1;
      continue;
    }

    if (source.startsWith('</', lt)) {
      const end = source.indexOf('>', lt);
      stack.pop();
      index = end < 0 ? source.length : end + 1;
      continue;
    }

    const nameInfo = readName(source, lt + 1);
    if (!nameInfo) {
      index = lt + 1;
      continue;
    }

    const tag = nameInfo.name;
    const attributes: SvgAttributeLocation[] = [];
    let cursor = nameInfo.end;
    let selfClosing = false;
    let startTagEnd = source.length;

    while (cursor < source.length) {
      cursor = skipSpace(source, cursor);
      const char = source[cursor];
      if (char === undefined) break;
      if (char === '>') {
        startTagEnd = cursor + 1;
        break;
      }
      if (char === '/' && source[cursor + 1] === '>') {
        selfClosing = true;
        startTagEnd = cursor + 2;
        break;
      }

      const attrStart = cursor;
      const attrName = readName(source, cursor);
      if (!attrName) {
        cursor += 1;
        continue;
      }
      cursor = skipSpace(source, attrName.end);

      let valueStart = cursor;
      let valueEnd = cursor;
      let quote: '"' | "'" | '' = '';

      if (source[cursor] === '=') {
        cursor = skipSpace(source, cursor + 1);
        const opener = source[cursor];
        if (opener === '"' || opener === "'") {
          quote = opener;
          valueStart = cursor + 1;
          const close = source.indexOf(opener, valueStart);
          if (close < 0) {
            startTagEnd = source.length;
            break;
          }
          valueEnd = close;
          cursor = close + 1;
        } else {
          valueStart = cursor;
          while (cursor < source.length && !isSpace(source[cursor]) && source[cursor] !== '>') cursor += 1;
          valueEnd = cursor;
        }
      }

      attributes.push({
        name: attrName.name,
        start: attrStart,
        end: cursor,
        valueStart,
        valueEnd,
        quote
      });
    }

    const parent = stack[stack.length - 1];
    let path: string;
    if (!parent) {
      path = 'svg';
    } else {
      const next = (parent.counters.get(tag) ?? 0) + 1;
      parent.counters.set(tag, next);
      path = `${parent.path}>${tag}[${next}]`;
    }

    out.push({ path, tag, startTagStart: lt, startTagEnd, selfClosing, attributes });

    if (!selfClosing) stack.push({ path, counters: new Map() });
    index = startTagEnd;
  }

  return out;
}

export function findSvgElement(source: string, path: string): SvgElementLocation | undefined {
  return locateSvgElements(source).find((element) => element.path === path);
}

function escapeAttributeValue(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function findAttribute(element: SvgElementLocation, name: string): SvgAttributeLocation | undefined {
  return element.attributes.find((attribute) => attribute.name === name);
}

/** Set or insert an attribute, touching only that attribute's byte range. */
export function setSvgAttribute(
  source: string,
  element: SvgElementLocation,
  name: string,
  value: string
): string {
  const escaped = escapeAttributeValue(value);
  const existing = findAttribute(element, name);
  if (existing) {
    return source.slice(0, existing.valueStart) + escaped + source.slice(existing.valueEnd);
  }
  const insertAt = element.selfClosing ? element.startTagEnd - 2 : element.startTagEnd - 1;
  return `${source.slice(0, insertAt)} ${name}="${escaped}"${source.slice(insertAt)}`;
}

export function removeSvgAttribute(source: string, element: SvgElementLocation, name: string): string {
  const existing = findAttribute(element, name);
  if (!existing) return source;
  let start = existing.start;
  while (start > element.startTagStart && isSpace(source[start - 1])) start -= 1;
  return source.slice(0, start) + source.slice(existing.end);
}

export function readSvgAttribute(source: string, element: SvgElementLocation, name: string): string | undefined {
  const existing = findAttribute(element, name);
  if (!existing) return undefined;
  return source.slice(existing.valueStart, existing.valueEnd);
}

const NUMBER = '[-+]?(?:\\d+\\.?\\d*|\\.\\d+)';
/** Separators may be spaces, a comma, or both: `translate(1 , 2)` is valid SVG. */
const LEADING_TRANSLATE = new RegExp(
  `^\\s*translate\\(\\s*(${NUMBER})(?:[\\s,]+(${NUMBER}))?\\s*\\)`
);

/** The editor offset of an element, i.e. its leading `translate(x,y)`. */
export function readLeadingTranslate(value: string | null | undefined): { x: number; y: number } | null {
  if (!value) return null;
  const match = LEADING_TRANSLATE.exec(value);
  if (!match) return null;
  const x = Number(match[1]);
  const y = match[2] === undefined ? 0 : Number(match[2]);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

function formatNumber(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

function addLeadingTranslate(value: string | null | undefined, dx: number, dy: number): string {
  const current = readLeadingTranslate(value);
  const x = (current?.x ?? 0) + dx;
  const y = (current?.y ?? 0) + dy;
  const fn = `translate(${formatNumber(x)},${formatNumber(y)})`;

  if (!value || value.trim() === '') return fn;
  const match = LEADING_TRANSLATE.exec(value);
  if (match) {
    return value.slice(0, match.index) + fn + value.slice(match.index + match[0].length);
  }
  return `${fn} ${value.trim()}`;
}

/**
 * Move an element by adding to its leading translate.
 * The element's own coordinates and the rest of its transform chain stay untouched.
 */
export function translateSvgElement(
  source: string,
  element: SvgElementLocation,
  dx: number,
  dy: number
): string {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return source;
  const current = readSvgAttribute(source, element, 'transform');
  return setSvgAttribute(source, element, 'transform', addLeadingTranslate(current, dx, dy));
}

/** Mark an element as movable. */
export function setSvgItemId(source: string, element: SvgElementLocation, id: string): string {
  return setSvgAttribute(source, element, 'data-cg-item', id);
}

export const SVG_EDITABLE_ATTRIBUTES = ['transform', 'opacity', 'fill', 'stroke'] as const;
export type SvgEditableAttribute = (typeof SVG_EDITABLE_ATTRIBUTES)[number];

/** Editable attribute values must stay plain: no quotes, no markup, no `url(`. */
export function isSafeEditableValue(name: SvgEditableAttribute, value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === '') return false;
  if (/[<>"'&;{}]/.test(trimmed)) return false;
  if (/url\s*\(/i.test(trimmed)) return false;
  if (name === 'opacity') {
    const numeric = Number(trimmed);
    return Number.isFinite(numeric) && numeric >= 0 && numeric <= 1;
  }
  if (name === 'transform') {
    return /^[a-zA-Z]+\([^)]*\)(\s+[a-zA-Z]+\([^)]*\))*$/i.test(trimmed);
  }
  // fill / stroke: plain colour literals only, so a gradient reference is never clobbered silently.
  return /^(?:#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgb|rgba|hsl|hsla)\([^)]*\)|[a-zA-Z]+)$/i.test(trimmed);
}
