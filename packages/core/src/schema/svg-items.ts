/**
 * Movable-item scanner for SVG sources.
 *
 * A scene marks the SVG elements an editor may move with `data-cg-item="<id>"` and an
 * optional `data-cg-kind="<semantic name>"`. Everything else is background: it is never
 * exposed, never selectable and never editable.
 *
 * The scanner is read-only and browser-safe (no Node built-ins).
 */

import { DOMParser } from '@xmldom/xmldom';
import type { CgErrorShape } from './errors.js';

export const SVG_ITEM_ATTRIBUTE = 'data-cg-item';
export const SVG_ITEM_KIND_ATTRIBUTE = 'data-cg-kind';

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SvgMovableItem {
  /** `data-cg-item` value; unique inside the SVG. */
  id: string;
  /** Optional semantic label, e.g. `sock`. */
  kind?: string;
  tag: string;
  /** Structural path from the root, e.g. `svg>g[2]>g[1]`. */
  path: string;
  transform: string | null;
  opacity: string | null;
  fill: string | null;
  stroke: string | null;
  /** Bounding box in the root user space, or null when it cannot be determined. */
  bbox: Box | null;
}

export interface SvgItemScan {
  items: SvgMovableItem[];
  elementCount: number;
  /** Elements outside every movable item; they form the inert background. */
  backgroundElementCount: number;
  /** Root `viewBox`, used to map item boxes onto the node frame. */
  viewBox: Box | null;
  errors: CgErrorShape[];
}

/** Every element of an SVG, with geometry in the root user space. */
export interface SvgElementInfo {
  path: string;
  tag: string;
  /** `data-cg-item` of this element, when present. */
  itemId: string | null;
  /** True when an ancestor is a movable item. */
  insideItem: boolean;
  /** True when the element is inside `<defs>` or another non-rendered container. */
  inDefs: boolean;
  /** The element's own geometry, or null when it has none (e.g. a bare `<g>`). */
  box: Box | null;
  /** Geometry of the whole subtree. */
  subtreeBox: Box | null;
}

export interface SvgElementScan {
  elements: SvgElementInfo[];
  viewBox: Box | null;
  errors: CgErrorShape[];
}

/** Elements whose subtree is never painted directly. */
const NON_RENDERED_CONTAINERS = new Set([
  'defs',
  'clippath',
  'mask',
  'filter',
  'pattern',
  'marker',
  'symbol',
  'lineargradient',
  'radialgradient'
]);

type Matrix = [number, number, number, number, number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

function multiply(a: Matrix, b: Matrix): Matrix {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5]
  ];
}

function applyMatrix(m: Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

const TRANSFORM_PATTERN = /([a-zA-Z]+)\s*\(([^)]*)\)/g;

/** Parse an SVG `transform` attribute into a single matrix. */
export function parseTransform(value: string | null | undefined): Matrix {
  if (!value) return IDENTITY;
  let result: Matrix = IDENTITY;
  TRANSFORM_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TRANSFORM_PATTERN.exec(value)) !== null) {
    const name = match[1]!.toLowerCase();
    const numbers = (match[2] ?? '')
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(Number)
      .filter((n) => Number.isFinite(n));
    let current: Matrix = IDENTITY;
    switch (name) {
      case 'translate': {
        const tx = numbers[0] ?? 0;
        const ty = numbers[1] ?? 0;
        current = [1, 0, 0, 1, tx, ty];
        break;
      }
      case 'scale': {
        const sx = numbers[0] ?? 1;
        const sy = numbers[1] ?? sx;
        current = [sx, 0, 0, sy, 0, 0];
        break;
      }
      case 'rotate': {
        const angle = ((numbers[0] ?? 0) * Math.PI) / 180;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const cx = numbers[1] ?? 0;
        const cy = numbers[2] ?? 0;
        current = multiply([1, 0, 0, 1, cx, cy], multiply([cos, sin, -sin, cos, 0, 0], [1, 0, 0, 1, -cx, -cy]));
        break;
      }
      case 'skewx': {
        const angle = ((numbers[0] ?? 0) * Math.PI) / 180;
        current = [1, 0, Math.tan(angle), 1, 0, 0];
        break;
      }
      case 'skewy': {
        const angle = ((numbers[0] ?? 0) * Math.PI) / 180;
        current = [1, Math.tan(angle), 0, 1, 0, 0];
        break;
      }
      case 'matrix': {
        if (numbers.length >= 6) {
          current = [numbers[0]!, numbers[1]!, numbers[2]!, numbers[3]!, numbers[4]!, numbers[5]!];
        }
        break;
      }
      default:
        current = IDENTITY;
    }
    result = multiply(result, current);
  }
  return result;
}

function unionBox(a: Box | null, b: Box | null): Box | null {
  if (!a) return b;
  if (!b) return a;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const right = Math.max(a.x + a.width, b.x + b.width);
  const bottom = Math.max(a.y + a.height, b.y + b.height);
  return { x, y, width: right - x, height: bottom - y };
}

function transformBox(box: Box, m: Matrix): Box {
  const corners: [number, number][] = [
    applyMatrix(m, box.x, box.y),
    applyMatrix(m, box.x + box.width, box.y),
    applyMatrix(m, box.x, box.y + box.height),
    applyMatrix(m, box.x + box.width, box.y + box.height)
  ];
  const xs = corners.map((point) => point[0]);
  const ys = corners.map((point) => point[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

function boxFromPoints(points: [number, number][]): Box | null {
  if (points.length === 0) return null;
  const xs = points.map((point) => point[0]);
  const ys = points.map((point) => point[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  const width = Math.max(...xs) - x;
  const height = Math.max(...ys) - y;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) return null;
  return { x, y, width, height };
}

const PATH_COMMAND_PARAMS: Record<string, number> = {
  m: 2,
  l: 2,
  h: 1,
  v: 1,
  c: 6,
  s: 4,
  q: 4,
  t: 2,
  a: 7,
  z: 0
};

/** Approximate a path bbox from its coordinate hull (control points included). */
export function pathPoints(d: string): [number, number][] {
  const points: [number, number][] = [];
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) ?? [];
  let index = 0;
  let currentX = 0;
  let currentY = 0;
  let startX = 0;
  let startY = 0;
  let command = '';
  // Case matters: `M` is absolute, `m` is relative. Lowercasing the command must not lose it.
  let isRelative = false;

  const readNumber = (): number | undefined => {
    const token = tokens[index];
    if (token === undefined || /^[a-zA-Z]$/.test(token)) return undefined;
    index += 1;
    const value = Number(token);
    return Number.isFinite(value) ? value : undefined;
  };

  while (index < tokens.length) {
    const token = tokens[index]!;
    if (/^[a-zA-Z]$/.test(token)) {
      command = token.toLowerCase();
      isRelative = /^[a-z]$/.test(token);
      index += 1;
      if (command === 'z') {
        currentX = startX;
        currentY = startY;
        continue;
      }
    } else if (command === '') {
      index += 1;
      continue;
    }

    const arity = PATH_COMMAND_PARAMS[command];
    if (arity === undefined) {
      index += 1;
      continue;
    }

    const params: number[] = [];
    for (let i = 0; i < arity; i += 1) {
      const value = readNumber();
      if (value === undefined) break;
      params.push(value);
    }
    if (params.length < arity) break;

    const relative = isRelative;
    const abs = (x: number, y: number): [number, number] => [relative ? currentX + x : x, relative ? currentY + y : y];

    switch (command) {
      case 'm':
      case 'l':
      case 't': {
        const [x, y] = abs(params[0]!, params[1]!);
        points.push([x, y]);
        currentX = x;
        currentY = y;
        if (command === 'm') {
          startX = x;
          startY = y;
          // Implicit coordinates after `m` are treated as `l`, keeping the original case.
          command = 'l';
        }
        break;
      }
      case 'h': {
        const x = relative ? currentX + params[0]! : params[0]!;
        points.push([x, currentY]);
        currentX = x;
        break;
      }
      case 'v': {
        const y = relative ? currentY + params[0]! : params[0]!;
        points.push([currentX, y]);
        currentY = y;
        break;
      }
      case 'c': {
        const p1 = abs(params[0]!, params[1]!);
        const p2 = abs(params[2]!, params[3]!);
        const p3 = abs(params[4]!, params[5]!);
        points.push(p1, p2, p3);
        currentX = p3[0];
        currentY = p3[1];
        break;
      }
      case 's':
      case 'q': {
        const p1 = abs(params[0]!, params[1]!);
        const p2 = abs(params[2]!, params[3]!);
        points.push(p1, p2);
        currentX = p2[0];
        currentY = p2[1];
        break;
      }
      case 'a': {
        const [x, y] = abs(params[5]!, params[6]!);
        points.push([x, y]);
        currentX = x;
        currentY = y;
        break;
      }
      default:
        break;
    }
  }

  return points;
}

interface XmlAttributeLike {
  name: string;
  value: string | null;
}

interface XmlElementLike {
  nodeType: number;
  nodeName: string;
  childNodes: { length: number; item(index: number): XmlElementLike | null };
  attributes?: { length: number; item(index: number): XmlAttributeLike | null };
  getAttribute?(name: string): string | null;
}

function attributeOf(element: XmlElementLike, name: string): string | null {
  if (typeof element.getAttribute === 'function') {
    const value = element.getAttribute(name);
    if (value !== null && value !== undefined) return value;
  }
  const attrs = element.attributes;
  if (!attrs) return null;
  for (let i = 0; i < attrs.length; i += 1) {
    const attr = attrs.item(i);
    if (attr && attr.name.toLowerCase() === name.toLowerCase()) return attr.value ?? null;
  }
  return null;
}

function numberOf(element: XmlElementLike, name: string, fallback = 0): number {
  const raw = attributeOf(element, name);
  if (raw === null) return fallback;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? value : fallback;
}

function childElements(element: XmlElementLike): XmlElementLike[] {
  const out: XmlElementLike[] = [];
  const children = element.childNodes;
  for (let i = 0; i < children.length; i += 1) {
    const child = children.item(i);
    if (child && child.nodeType === 1) out.push(child);
  }
  return out;
}

/** Geometry of a single element in its own coordinate space. */
function shapeBox(element: XmlElementLike, tag: string): Box | null {
  switch (tag) {
    case 'rect':
    case 'image':
    case 'use':
    case 'svg':
    case 'foreignobject': {
      const x = numberOf(element, 'x');
      const y = numberOf(element, 'y');
      const width = numberOf(element, 'width');
      const height = numberOf(element, 'height');
      if (width <= 0 || height <= 0) return null;
      return { x, y, width, height };
    }
    case 'circle': {
      const cx = numberOf(element, 'cx');
      const cy = numberOf(element, 'cy');
      const r = numberOf(element, 'r');
      if (r <= 0) return null;
      return { x: cx - r, y: cy - r, width: r * 2, height: r * 2 };
    }
    case 'ellipse': {
      const cx = numberOf(element, 'cx');
      const cy = numberOf(element, 'cy');
      const rx = numberOf(element, 'rx');
      const ry = numberOf(element, 'ry');
      if (rx <= 0 || ry <= 0) return null;
      return { x: cx - rx, y: cy - ry, width: rx * 2, height: ry * 2 };
    }
    case 'line': {
      const x1 = numberOf(element, 'x1');
      const y1 = numberOf(element, 'y1');
      const x2 = numberOf(element, 'x2');
      const y2 = numberOf(element, 'y2');
      return boxFromPoints([
        [x1, y1],
        [x2, y2]
      ]);
    }
    case 'polygon':
    case 'polyline': {
      const raw = attributeOf(element, 'points') ?? '';
      const numbers = raw
        .split(/[\s,]+/)
        .filter(Boolean)
        .map(Number)
        .filter((n) => Number.isFinite(n));
      const points: [number, number][] = [];
      for (let i = 0; i + 1 < numbers.length; i += 2) points.push([numbers[i]!, numbers[i + 1]!]);
      return boxFromPoints(points);
    }
    case 'path': {
      const raw = attributeOf(element, 'd');
      if (!raw) return null;
      return boxFromPoints(pathPoints(raw));
    }
    default:
      return null;
  }
}

function subtreeBoxInRoot(element: XmlElementLike, tag: string, matrix: Matrix): Box | null {
  if (NON_RENDERED_CONTAINERS.has(tag)) return null;
  let result = shapeBox(element, tag);
  if (result) result = transformBox(result, matrix);
  for (const child of childElements(element)) {
    const childTag = child.nodeName.toLowerCase();
    const childMatrix = multiply(matrix, parseTransform(attributeOf(child, 'transform')));
    result = unionBox(result, subtreeBoxInRoot(child, childTag, childMatrix));
  }
  return result;
}

function issue(code: string, message: string, path: string, extra: Partial<CgErrorShape> = {}): CgErrorShape {
  return { code, message, stage: 'source.check', path, ...extra };
}

export interface ParsedSvg {
  root: XmlElementLike | null;
  viewBox: Box | null;
  errors: CgErrorShape[];
}

/**
 * Parse an SVG into a DOM without ever throwing.
 *
 * `@xmldom` reports recoverable problems through `onError` but THROWS on a fatal
 * mismatch such as an unclosed tag. The editor re-scans after every user edit, so a
 * malformed document must come back as a structured error, never as an exception.
 */
export function parseSvgDocument(svg: string, path: string): ParsedSvg {
  const parseErrors: string[] = [];
  let doc: { documentElement: XmlElementLike | null } | undefined;
  try {
    doc = new DOMParser({
      onError: (level: string, message: unknown) => {
        if (level === 'error' || level === 'fatalError') parseErrors.push(String(message));
      }
    } as never).parseFromString(svg, 'image/svg+xml') as unknown as {
      documentElement: XmlElementLike | null;
    };
  } catch (error) {
    parseErrors.push(error instanceof Error ? error.message : String(error));
  }

  if (parseErrors.length > 0) {
    return {
      root: null,
      viewBox: null,
      errors: [issue('SOURCE_SVG_PARSE_ERROR', `SVG cannot be parsed: ${parseErrors[0]}`, path)]
    };
  }

  const root = doc?.documentElement ?? null;
  if (!root) {
    return {
      root: null,
      viewBox: null,
      errors: [issue('SOURCE_SVG_ROOT_INVALID', 'SVG root element is missing', path)]
    };
  }

  const viewBoxRaw = attributeOf(root, 'viewBox');
  let viewBox: Box | null = null;
  if (viewBoxRaw) {
    const parts = viewBoxRaw.split(/[\s,]+/).filter(Boolean).map(Number);
    if (parts.length === 4 && parts.every((n) => Number.isFinite(n))) {
      viewBox = { x: parts[0]!, y: parts[1]!, width: parts[2]!, height: parts[3]! };
    }
  }

  return { root, viewBox, errors: [] };
}

/**
 * Pick the background element under a point in SVG user space.
 *
 * Later elements paint on top, so the scan is walked in reverse document order and the
 * first element whose own geometry contains the point wins. Elements that are already
 * inside a movable item, live in a non-rendered container or are the root are skipped.
 */
export function pickSvgElement(scan: SvgElementScan, x: number, y: number): SvgElementInfo | undefined {
  const contains = (box: Box | null): boolean =>
    box !== null && x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height;

  const pickable = (element: SvgElementInfo): boolean =>
    element.itemId === null && !element.insideItem && !element.inDefs && !NON_RENDERED_CONTAINERS.has(element.tag) && element.tag !== 'svg';

  for (let index = scan.elements.length - 1; index >= 0; index -= 1) {
    const element = scan.elements[index]!;
    if (pickable(element) && contains(element.box)) return element;
  }
  // Fall back to a container whose subtree covers the point (e.g. a bare <g>).
  for (let index = scan.elements.length - 1; index >= 0; index -= 1) {
    const element = scan.elements[index]!;
    if (pickable(element) && contains(element.subtreeBox)) return element;
  }
  return undefined;
}

/**
 * Scan every element of an SVG with its geometry in the root user space.
 * Read-only; used by the editor to hit-test background elements.
 */
export function scanSvgElements(svg: string, path: string): SvgElementScan {
  const elements: SvgElementInfo[] = [];
  const parsed = parseSvgDocument(svg, path);
  if (parsed.errors.length > 0 || !parsed.root) {
    return { elements, viewBox: null, errors: parsed.errors };
  }

  const walk = (
    element: XmlElementLike,
    parentMatrix: Matrix,
    pathPrefix: string,
    insideDefs: boolean,
    insideItem: boolean
  ): void => {
    const tag = element.nodeName.toLowerCase();
    const ownMatrix = multiply(parentMatrix, parseTransform(attributeOf(element, 'transform')));
    const itemId = attributeOf(element, SVG_ITEM_ATTRIBUTE);
    const inDefs = insideDefs || tag === 'defs';
    const own = shapeBox(element, tag);

    elements.push({
      path: pathPrefix,
      tag,
      itemId,
      insideItem,
      inDefs,
      box: own ? transformBox(own, ownMatrix) : null,
      subtreeBox: subtreeBoxInRoot(element, tag, ownMatrix)
    });

    const perTagIndex = new Map<string, number>();
    for (const child of childElements(element)) {
      const childTag = child.nodeName.toLowerCase();
      const index = (perTagIndex.get(childTag) ?? 0) + 1;
      perTagIndex.set(childTag, index);
      walk(child, ownMatrix, `${pathPrefix}>${childTag}[${index}]`, inDefs, insideItem || itemId !== null);
    }
  };

  walk(parsed.root, IDENTITY, 'svg', false, false);

  return { elements, viewBox: parsed.viewBox, errors: [] };
}

/**
 * Scan an SVG source for movable items.
 * Returns structured errors for duplicate ids, empty ids and items inside `<defs>`.
 */
export function scanSvgMovableItems(svg: string, path: string): SvgItemScan {
  const errors: CgErrorShape[] = [];
  const items: SvgMovableItem[] = [];
  let elementCount = 0;
  let backgroundElementCount = 0;

  const parsed = parseSvgDocument(svg, path);
  if (parsed.errors.length > 0 || !parsed.root) {
    return {
      items,
      elementCount: 0,
      backgroundElementCount: 0,
      viewBox: null,
      errors: parsed.errors
    };
  }

  const root = parsed.root;
  const viewBox = parsed.viewBox;

  const seen = new Map<string, string>();

  const walk = (
    element: XmlElementLike,
    parentMatrix: Matrix,
    pathPrefix: string,
    insideDefs: boolean,
    insideItem: boolean
  ): void => {
    const tag = element.nodeName.toLowerCase();
    elementCount += 1;

    const itemId = attributeOf(element, SVG_ITEM_ATTRIBUTE);
    const ownMatrix = multiply(parentMatrix, parseTransform(attributeOf(element, 'transform')));
    const inDefs = insideDefs || tag === 'defs';

    if (itemId !== null) {
      const trimmed = itemId.trim();
      if (trimmed === '') {
        errors.push(
          issue('SOURCE_SVG_ITEM_ID_EMPTY', `${SVG_ITEM_ATTRIBUTE} must not be empty`, path, {
            suggestion: `Give the element a stable id, e.g. ${SVG_ITEM_ATTRIBUTE}="sock-1"`
          })
        );
      } else {
        const previous = seen.get(trimmed);
        if (previous) {
          errors.push(
            issue(
              'SOURCE_SVG_ITEM_ID_DUPLICATE',
              `${SVG_ITEM_ATTRIBUTE}="${trimmed}" is used by both ${previous} and ${pathPrefix}`,
              path,
              { suggestion: 'Movable item ids must be unique inside one SVG' }
            )
          );
        } else {
          seen.set(trimmed, pathPrefix);
        }

        if (inDefs) {
          errors.push(
            issue('SOURCE_SVG_ITEM_IN_DEFS', `Movable item "${trimmed}" is inside <defs> and is never painted`, path, {
              suggestion: 'Mark a rendered element, not a definition'
            })
          );
        }

        items.push({
          id: trimmed,
          kind: attributeOf(element, SVG_ITEM_KIND_ATTRIBUTE) ?? undefined,
          tag,
          path: pathPrefix,
          transform: attributeOf(element, 'transform'),
          opacity: attributeOf(element, 'opacity'),
          fill: attributeOf(element, 'fill'),
          stroke: attributeOf(element, 'stroke'),
          bbox: subtreeBoxInRoot(element, tag, ownMatrix)
        });
      }
    } else if (!insideItem) {
      backgroundElementCount += 1;
    }

    const perTagIndex = new Map<string, number>();
    for (const child of childElements(element)) {
      const childTag = child.nodeName.toLowerCase();
      const index = (perTagIndex.get(childTag) ?? 0) + 1;
      perTagIndex.set(childTag, index);
      walk(child, ownMatrix, `${pathPrefix}>${childTag}[${index}]`, inDefs, insideItem || itemId !== null);
    }
  };

  walk(root, IDENTITY, 'svg', false, false);

  return { items, elementCount, backgroundElementCount, viewBox, errors };
}
