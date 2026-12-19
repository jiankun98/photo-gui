/**
 * Node-level `style` contract, frozen by ADR 0009.
 *
 * `style` is an OPEN set of CSS declarations: keys are camelCase (or kebab-case) CSS
 * property names or `--*` custom properties, values are strings or finite numbers.
 * Only properties that duplicate scene semantics or break static determinism are rejected.
 *
 * These constants are the single source of truth and are reused by `widget`
 * (parameter catalog) and `core/compiler` (generated rules).
 */

import type { CgErrorShape } from './errors.js';
import { checkRelativePath } from './paths.js';

/** A style value: CSS text, or a finite number compiled by the property's unit rule. */
export type StyleValue = string | number;

/** Node-level CSS declaration map. Keys are camelCase/kebab-case CSS properties or `--*`. */
export type StyleMap = Record<string, StyleValue>;

/** Widget-level text layout parameter. It is NOT native CSS `vertical-align`. */
export type TextVerticalAlign = 'top' | 'center' | 'bottom';

export const TEXT_VERTICAL_ALIGN_VALUES: readonly TextVerticalAlign[] = ['top', 'center', 'bottom'];

/**
 * Exact property names that must never enter `style` because a structured field owns them.
 * Names are normalized (kebab-case, lower-case).
 */
export const STYLE_REJECTED_PROPERTIES: readonly string[] = [
  // geometry
  'position',
  'top',
  'right',
  'bottom',
  'left',
  'width',
  'height',
  'display',
  'float',
  'clear',
  'order',
  'z-index',
  // transform & compositing
  'translate',
  'rotate',
  'scale',
  'opacity',
  'mix-blend-mode',
  // dynamic / injection risk
  'content',
  'content-visibility',
  'behavior',
  '-moz-binding',
  // native vertical alignment is owned by the widget-level `verticalAlign` parameter
  'vertical-align',
  // image fitting is owned by image.fit / image.position
  'object-fit',
  'object-position'
];

/** Property name prefixes that are rejected (normalized kebab-case). */
export const STYLE_REJECTED_PREFIXES: readonly string[] = [
  'inset',
  'min-',
  'max-',
  'flex',
  'grid',
  'gap',
  'row-gap',
  'column',
  'align',
  'justify',
  'place',
  'transform',
  'animation',
  'transition'
];

/**
 * Properties whose numeric values stay unitless. Every other numeric value compiles to `px`.
 * Percentages, `calc()`, `clamp()` and friends must be passed as strings.
 */
export const STYLE_UNITLESS_PROPERTIES: readonly string[] = [
  'font-weight',
  'line-height',
  'opacity',
  'z-index',
  'zoom',
  'order',
  'flex',
  'flex-grow',
  'flex-shrink',
  'column-count',
  'orphans',
  'widows',
  'aspect-ratio',
  'tab-size',
  'font-size-adjust',
  'stroke-miterlimit',
  'stroke-opacity',
  'fill-opacity',
  'flood-opacity',
  'stop-opacity',
  '-webkit-line-clamp',
  'line-clamp'
];

/** Characters that could terminate a declaration or open a block / tag. */
export const STYLE_FORBIDDEN_VALUE_CHARS: readonly string[] = [';', '{', '}', '@', '<', '>', '\\'];

/** Case-insensitive substrings that are never allowed in a style value. */
export const STYLE_FORBIDDEN_VALUE_TOKENS: readonly string[] = [
  '!important',
  'expression(',
  'javascript:',
  'vbscript:',
  'data:'
];

const CUSTOM_PROPERTY_PATTERN = /^--[A-Za-z0-9_-]+$/;
const CSS_PROPERTY_PATTERN = /^-?[a-z][a-z0-9-]*$/;
/** Vendor-prefixed camelCase keys: `WebkitX`, `webkitX`, `MozX`, `mozX`, `msX`. */
const CAMEL_VENDOR_PATTERN = /^(Webkit|webkit|Moz|moz|ms)([A-Z])/;

export interface StylePropertyRejection {
  rejected: boolean;
  /** Structured field the caller should use instead. */
  suggestion?: string;
}

const REJECTION_SUGGESTIONS: Record<string, string> = {
  position: 'Use node.frame; the wrapper is always absolutely positioned inside the stage',
  top: 'Use frame.y',
  right: 'Use frame.x + frame.width',
  bottom: 'Use frame.y + frame.height',
  left: 'Use frame.x',
  width: 'Use frame.width',
  height: 'Use frame.height',
  display: 'Use node.visible to hide a node; the wrapper layout is compiler-owned',
  float: 'Layout is compiler-owned; use frame and group nesting',
  clear: 'Layout is compiler-owned; use frame and group nesting',
  order: 'Use the node order in the tree (paint order)',
  'z-index': 'Use the node order in the tree (later nodes paint on top)',
  translate: 'Use node.rotation / node.transformOrigin',
  rotate: 'Use node.rotation',
  scale: 'Use node.frame',
  opacity: 'Use node.opacity',
  'mix-blend-mode': 'Use node.blendMode',
  content: 'Add a text node instead of synthesizing copy through CSS',
  'content-visibility': 'Phase 1 renders a single static frame',
  behavior: 'Not supported',
  '-moz-binding': 'Not supported',
  'vertical-align': 'Text nodes use the widget-level style.verticalAlign (top | center | bottom)',
  'object-fit': 'Use image.fit',
  'object-position': 'Use image.position'
};

const PREFIX_SUGGESTIONS: Record<string, string> = {
  inset: 'Use node.frame',
  'min-': 'Use node.frame',
  'max-': 'Use node.frame',
  flex: 'Layout is compiler-owned; use group nesting and frame',
  grid: 'Layout is compiler-owned; use group nesting and frame',
  gap: 'Layout is compiler-owned; use group nesting and frame',
  'row-gap': 'Layout is compiler-owned; use group nesting and frame',
  column: 'Layout is compiler-owned; use group nesting and frame',
  align: 'Text nodes use style.verticalAlign; other alignment is compiler-owned',
  justify: 'Text nodes use style.textAlign; other alignment is compiler-owned',
  place: 'Layout is compiler-owned; use group nesting and frame',
  transform: 'Use node.rotation and node.transformOrigin',
  animation: 'Phase 1 renders a single static frame',
  transition: 'Phase 1 renders a single static frame'
};

const REJECTED_SET = new Set(STYLE_REJECTED_PROPERTIES);
const UNITLESS_SET = new Set(STYLE_UNITLESS_PROPERTIES);
const FORBIDDEN_TOKEN_SET = new Set(STYLE_FORBIDDEN_VALUE_TOKENS.map((token) => token.toLowerCase()));

/**
 * Convert a style key to its CSS property name.
 * `fontSize` → `font-size`, `webkitTextStrokeWidth` → `-webkit-text-stroke-width`,
 * `--cg-color-ink` stays untouched, already-kebab keys pass through.
 */
export function toCssPropertyName(key: string): string {
  if (key.startsWith('--')) return key;
  if (!/[A-Z]/.test(key)) return key;
  const vendor = CAMEL_VENDOR_PATTERN.exec(key);
  const body = vendor ? key.slice(vendor[1]!.length) : key;
  const kebab = body.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`);
  return vendor ? `-${vendor[1]!.toLowerCase()}${kebab}` : kebab;
}

export function isCustomProperty(cssName: string): boolean {
  return cssName.startsWith('--');
}

export function isUnitlessProperty(cssName: string): boolean {
  return UNITLESS_SET.has(cssName.toLowerCase());
}

export function checkStyleProperty(cssName: string): StylePropertyRejection {
  const name = cssName.toLowerCase();
  if (isCustomProperty(name)) return { rejected: false };
  if (REJECTED_SET.has(name)) {
    return { rejected: true, suggestion: REJECTION_SUGGESTIONS[name] ?? 'Use the structured field instead' };
  }
  for (const prefix of STYLE_REJECTED_PREFIXES) {
    if (name.startsWith(prefix)) {
      return {
        rejected: true,
        suggestion: PREFIX_SUGGESTIONS[prefix] ?? 'Use the structured field instead'
      };
    }
  }
  return { rejected: false };
}

/** Extract the raw argument of every `url(...)` occurrence. */
export function collectStyleUrls(value: string): string[] {
  const out: string[] = [];
  const re = /url\(\s*([^)]*?)\s*\)/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(value)) !== null) out.push(match[1] ?? '');
  return out;
}

function stripQuotes(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' || first === "'") && first === last) return value.slice(1, -1);
  }
  return value;
}

/**
 * `url()` in a style value may only reference a package-relative path or a `#fragment`.
 * Remote addresses, absolute paths and `data:` are rejected (fail closed).
 */
export function isAllowedStyleUrl(raw: string): boolean {
  const value = stripQuotes(raw);
  if (value === '') return false;
  if (value.startsWith('#')) return /^#[A-Za-z0-9_.:-]+$/.test(value);
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return false;
  if (value.startsWith('//') || value.startsWith('/')) return false;
  if (value.includes('..') || value.includes('\\')) return false;
  return checkRelativePath(value).ok;
}

/** Reject values that could break out of a declaration, open a block or execute code. */
export function findUnsafeStyleValue(value: string): string | undefined {
  for (const char of STYLE_FORBIDDEN_VALUE_CHARS) {
    if (value.includes(char)) return `value must not contain "${char}"`;
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(value)) return 'value must not contain control characters';
  const lowered = value.toLowerCase();
  for (const token of FORBIDDEN_TOKEN_SET) {
    if (lowered.includes(token)) return `value must not contain "${token}"`;
  }
  if (!isBalanced(value)) return 'value has unbalanced quotes or parentheses';
  return undefined;
}

function isBalanced(value: string): boolean {
  let depth = 0;
  let quote: string | undefined;
  for (const char of value) {
    if (quote) {
      if (char === quote) quote = undefined;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '(') depth += 1;
    else if (char === ')') {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0 && quote === undefined;
}

export interface ValidateStyleOptions {
  nodeId?: string;
  /** JSON path of the style object, e.g. `$.root.children[0].style`. */
  path?: string;
  stage?: string;
  /** Allow the widget-level `verticalAlign` layout parameter (text nodes only). */
  allowTextVerticalAlign?: boolean;
  /** Registered image asset paths; when given, package-relative `url()` targets must exist. */
  imageAssetPaths?: ReadonlySet<string>;
}

function styleError(
  code: string,
  message: string,
  options: ValidateStyleOptions,
  extra: Partial<CgErrorShape> = {}
): CgErrorShape {
  const error: CgErrorShape = {
    code,
    message,
    stage: options.stage ?? 'scene.validate',
    path: extra.path ?? options.path,
    ...extra
  };
  if (options.nodeId !== undefined && error.nodeId === undefined) error.nodeId = options.nodeId;
  return error;
}

/** Validate a node-level `style` map. Returns structured errors; nothing is repaired. */
export function validateStyleMap(value: unknown, options: ValidateStyleOptions = {}): CgErrorShape[] {
  const errors: CgErrorShape[] = [];
  if (value === undefined || value === null) return errors;

  if (typeof value !== 'object' || Array.isArray(value)) {
    errors.push(styleError('STYLE_INVALID', 'style must be an object of CSS declarations', options));
    return errors;
  }

  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const keyPath = options.path ? `${options.path}.${key}` : `style.${key}`;

    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      errors.push(styleError('STYLE_KEY_INVALID', `style key "${key}" is not allowed`, options, { path: keyPath }));
      continue;
    }

    const cssName = toCssPropertyName(key);
    const custom = isCustomProperty(cssName);

    if (!custom && !CSS_PROPERTY_PATTERN.test(cssName)) {
      errors.push(
        styleError(
          'STYLE_KEY_INVALID',
          `style key "${key}" is not a CSS property name or a --* custom property`,
          options,
          { path: keyPath, suggestion: 'Use camelCase CSS property names such as fontSize, or --* custom properties' }
        )
      );
      continue;
    }
    if (custom && !CUSTOM_PROPERTY_PATTERN.test(cssName)) {
      errors.push(
        styleError('STYLE_KEY_INVALID', `custom property "${key}" has invalid characters`, options, { path: keyPath })
      );
      continue;
    }

    if (key === 'verticalAlign') {
      if (!options.allowTextVerticalAlign) {
        errors.push(
          styleError('STYLE_PROPERTY_REJECTED', 'style.verticalAlign is only available on text nodes', options, {
            path: keyPath,
            suggestion: 'Text nodes use style.verticalAlign (top | center | bottom)'
          })
        );
        continue;
      }
      if (typeof raw !== 'string' || !TEXT_VERTICAL_ALIGN_VALUES.includes(raw as TextVerticalAlign)) {
        errors.push(
          styleError(
            'STYLE_VERTICAL_ALIGN_INVALID',
            `style.verticalAlign must be one of ${TEXT_VERTICAL_ALIGN_VALUES.join(' | ')}`,
            options,
            { path: keyPath }
          )
        );
      }
      continue;
    }

    const rejection = checkStyleProperty(cssName);
    if (rejection.rejected) {
      errors.push(
        styleError('STYLE_PROPERTY_REJECTED', `style property "${key}" is not allowed in a node style`, options, {
          path: keyPath,
          suggestion: rejection.suggestion
        })
      );
      continue;
    }

    if (typeof raw === 'number') {
      if (!Number.isFinite(raw)) {
        errors.push(
          styleError('STYLE_VALUE_INVALID', `style.${key} must be a finite number`, options, { path: keyPath })
        );
      }
      continue;
    }

    if (typeof raw !== 'string') {
      errors.push(
        styleError('STYLE_VALUE_INVALID', `style.${key} must be a string or a finite number`, options, {
          path: keyPath
        })
      );
      continue;
    }

    if (raw.trim() === '') {
      errors.push(styleError('STYLE_VALUE_INVALID', `style.${key} must not be empty`, options, { path: keyPath }));
      continue;
    }

    const unsafe = findUnsafeStyleValue(raw);
    if (unsafe) {
      errors.push(
        styleError('STYLE_VALUE_UNSAFE', `style.${key} is unsafe: ${unsafe}`, options, {
          path: keyPath,
          suggestion: 'Use a plain CSS value without declaration separators, blocks, escapes or !important'
        })
      );
      continue;
    }

    for (const url of collectStyleUrls(raw)) {
      if (!isAllowedStyleUrl(url)) {
        errors.push(
          styleError('STYLE_URL_FORBIDDEN', `style.${key} url(${url}) is not allowed`, options, {
            path: keyPath,
            suggestion: 'Only package-relative paths (e.g. assets/images/paper.png) or #fragment are allowed'
          })
        );
        continue;
      }
      const target = stripQuotes(url);
      if (!target.startsWith('#') && options.imageAssetPaths && !options.imageAssetPaths.has(target)) {
        errors.push(
          styleError('STYLE_URL_UNKNOWN_ASSET', `style.${key} references unknown asset "${target}"`, options, {
            path: keyPath,
            suggestion: 'Register the file in assets.images before referencing it from a node style'
          })
        );
      }
    }
  }

  return errors;
}

/** Compile one style entry to a CSS declaration. Returns `undefined` for widget-only parameters. */
export function styleEntryToDeclaration(key: string, value: StyleValue): string | undefined {
  if (key === 'verticalAlign') return undefined;
  const cssName = toCssPropertyName(key);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return undefined;
    if (isCustomProperty(cssName) || isUnitlessProperty(cssName)) return `${cssName}:${value}`;
    return `${cssName}:${value}px`;
  }
  return `${cssName}:${value}`;
}

/**
 * Compile a style map to CSS declarations, preserving key order.
 * `transform` is intentionally not supported here: rotation is a structured field.
 */
export function styleMapToDeclarations(style: StyleMap | undefined): string[] {
  if (!style) return [];
  const declarations: string[] = [];
  for (const [key, value] of Object.entries(style)) {
    const declaration = styleEntryToDeclaration(key, value);
    if (declaration) declarations.push(declaration);
  }
  return declarations;
}
