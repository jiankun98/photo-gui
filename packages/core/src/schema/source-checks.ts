/**
 * Static source checks for CSS, SVG and Canvas 2D sources.
 * These are contract checks, not a sandbox: the renderer still runs in an isolated context.
 */

import * as acorn from 'acorn';
import * as csstree from 'css-tree';
import type { CgErrorShape } from './errors.js';
import { parseSvgDocument, scanSvgMovableItems } from './svg-items.js';

function issue(
  code: string,
  message: string,
  path: string,
  extra: Partial<CgErrorShape> = {}
): CgErrorShape {
  return { code, message, stage: 'source.check', path, ...extra };
}

const REMOTE_URL = /^(?:[a-z][a-z0-9+.-]*:|\/\/|\/)/i;

/**
 * `url()` inside scene-level CSS (and SVG inline `style` attributes).
 *
 * Docs only forbid REMOTE urls here (`06-render-pipeline.md` §6.4, `08-security-determinism.md` §4.1);
 * the `data:` ban is scoped to node `style` maps (ADR 0009 §3, `03-scene-format.md` §4.10,
 * `08-security-determinism.md` §4.4). Inline `data:image/*` is therefore allowed in sources,
 * and is never fetched from the network.
 */
function isAllowedCssUrl(raw: string): boolean {
  const value = raw.trim().replace(/^['"]|['"]$/g, '');
  if (value === '') return false;
  if (value.startsWith('#')) return true;
  if (/^data:image\//i.test(value)) return true;
  if (REMOTE_URL.test(value)) return false;
  if (value.includes('..') || value.includes('\\')) return false;
  return true;
}

function collectUrls(value: string): string[] {
  const out: string[] = [];
  const re = /url\(\s*([^)]*)\s*\)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(value)) !== null) out.push(m[1] ?? '');
  return out;
}

/** CSS must be static, local and must not synthesize text. */
export function checkCssSource(css: string, path: string): CgErrorShape[] {
  const errors: CgErrorShape[] = [];
  let ast: csstree.CssNode;
  try {
    ast = csstree.parse(css, { positions: true });
  } catch (error) {
    return [
      issue('SOURCE_CSS_PARSE_ERROR', `CSS cannot be parsed: ${(error as Error).message}`, path, {
        suggestion: 'Fix the CSS syntax before compiling'
      })
    ];
  }

  csstree.walk(ast, (node) => {
    if (node.type === 'Atrule') {
      const name = node.name.toLowerCase();
      if (name === 'import') {
        errors.push(
          issue('SOURCE_CSS_IMPORT_FORBIDDEN', 'CSS @import is not allowed', path, {
            suggestion: 'Move the rules into a stylesheet registered in scene.styles'
          })
        );
      }
      if (name.endsWith('keyframes')) {
        errors.push(
          issue('SOURCE_CSS_ANIMATION_FORBIDDEN', 'CSS keyframes are not allowed', path, {
            suggestion: 'Phase 1 renders a single static frame'
          })
        );
      }
      return;
    }

    if (node.type !== 'Declaration') return;
    const property = node.property.toLowerCase();
    const value = csstree.generate(node.value).trim();

    if (property === 'animation' || property.startsWith('animation-')) {
      errors.push(
        issue('SOURCE_CSS_ANIMATION_FORBIDDEN', `CSS ${property} is not allowed`, path, {
          suggestion: 'Phase 1 renders a single static frame'
        })
      );
    }
    if (property === 'transition' || property.startsWith('transition-')) {
      errors.push(
        issue('SOURCE_CSS_TRANSITION_FORBIDDEN', `CSS ${property} is not allowed`, path, {
          suggestion: 'Phase 1 renders a single static frame'
        })
      );
    }
    if (property === 'position' && value.toLowerCase() === 'fixed') {
      errors.push(
        issue('SOURCE_CSS_POSITION_FIXED_FORBIDDEN', 'position: fixed is not allowed', path, {
          suggestion: 'Use absolute positioning inside the fixed stage'
        })
      );
    }
    if (property === 'content') {
      const normalized = value.replace(/\s+/g, '');
      const empty =
        normalized === '' ||
        normalized === 'none' ||
        normalized === 'normal' ||
        normalized === '""' ||
        normalized === "''";
      if (!empty) {
        errors.push(
          issue('SOURCE_CSS_CONTENT_TEXT_FORBIDDEN', 'CSS content must not generate text', path, {
            suggestion: 'Add a text node instead of synthesizing copy through CSS'
          })
        );
      }
    }
    for (const raw of collectUrls(value)) {
      if (!isAllowedCssUrl(raw)) {
        errors.push(
          issue('SOURCE_CSS_REMOTE_URL_FORBIDDEN', `CSS url(${raw}) is not allowed`, path, {
            suggestion: 'Reference packaged assets with a relative path'
          })
        );
      }
    }
  });

  return errors;
}

const BANNED_SVG_ELEMENTS = new Set([
  'script',
  'foreignobject',
  'animate',
  'animatetransform',
  'animatemotion',
  'set',
  'handler'
]);

interface XmlAttributeLike {
  name: string;
  value: string | null;
}

interface XmlNodeLike {
  nodeType: number;
  nodeName: string;
  nodeValue?: string | null;
  childNodes: { length: number; item(index: number): XmlNodeLike | null };
  attributes?: { length: number; item(index: number): XmlAttributeLike | null };
}

function textContentOf(node: XmlNodeLike): string {
  let out = '';
  const children = node.childNodes;
  for (let i = 0; i < children.length; i += 1) {
    const child = children.item(i);
    if (!child) continue;
    if (child.nodeType === 3 || child.nodeType === 4) out += child.nodeValue ?? '';
    else out += textContentOf(child);
  }
  return out;
}

/** SVG must be static, script-free and self-contained. */
export function checkSvgSource(svg: string, path: string): CgErrorShape[] {
  const errors: CgErrorShape[] = [];
  const parsed = parseSvgDocument(svg, path);
  if (parsed.errors.length > 0 || !parsed.root) return parsed.errors;

  const root = parsed.root as unknown as XmlNodeLike;
  if (!root || root.nodeName.toLowerCase() !== 'svg') {
    return [
      issue('SOURCE_SVG_ROOT_INVALID', 'SVG root element must be <svg>', path, {
        suggestion: 'Wrap the markup in a single <svg> element'
      })
    ];
  }

  const visit = (node: XmlNodeLike): void => {
    if (node.nodeType === 1) {
      const name = node.nodeName.toLowerCase();
      if (BANNED_SVG_ELEMENTS.has(name)) {
        errors.push(
          issue('SOURCE_SVG_ELEMENT_FORBIDDEN', `SVG <${name}> is not allowed`, path, {
            suggestion: 'SVG must be static: no scripts, animation or foreignObject'
          })
        );
      }
      const attrs = node.attributes;
      if (attrs) {
        for (let i = 0; i < attrs.length; i += 1) {
          const attr = attrs.item(i);
          if (!attr) continue;
          const attrName = attr.name.toLowerCase();
          const attrValue = attr.value ?? '';
          if (attrName.startsWith('on')) {
            errors.push(
              issue('SOURCE_SVG_EVENT_FORBIDDEN', `SVG event attribute ${attr.name} is not allowed`, path)
            );
          }
          if (attrName === 'href' || attrName === 'xlink:href') {
            if (REMOTE_URL.test(attrValue.trim())) {
              errors.push(
                issue('SOURCE_SVG_EXTERNAL_REF_FORBIDDEN', `SVG ${attr.name}="${attrValue}" is external`, path, {
                  suggestion: 'Only package-relative references are allowed'
                })
              );
            }
          }
          if (attrName === 'style') {
            if (/animation|transition/i.test(attrValue)) {
              errors.push(
                issue('SOURCE_SVG_ANIMATION_FORBIDDEN', 'SVG inline animation is not allowed', path)
              );
            }
            for (const raw of collectUrls(attrValue)) {
              if (!isAllowedCssUrl(raw)) {
                errors.push(
                  issue('SOURCE_SVG_REMOTE_URL_FORBIDDEN', `SVG style url(${raw}) is not allowed`, path)
                );
              }
            }
          }
        }
      }

      // An inline <style> element carries the same CSS contract as a scene stylesheet:
      // no @import, animation, transition, position:fixed, remote url() or generated text.
      if (name === 'style') {
        errors.push(...checkCssSource(textContentOf(node), path));
      }
    }
    const children = node.childNodes;
    for (let i = 0; i < children.length; i += 1) {
      const child = children.item(i);
      if (child) visit(child);
    }
  };

  visit(root);

  // Movable items declared with data-cg-item must be addressable and paintable.
  errors.push(...scanSvgMovableItems(svg, path).errors);

  return errors;
}

const BANNED_IDENTIFIERS = new Set([
  'document',
  'window',
  'globalThis',
  'self',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'setTimeout',
  'setInterval',
  'requestAnimationFrame',
  'Worker',
  'SharedWorker'
]);

const BANNED_MEMBERS: Record<string, string[]> = {
  Math: ['random'],
  Date: ['now'],
  performance: ['now'],
  navigator: ['sendBeacon']
};

interface AstNode {
  type: string;
  [key: string]: unknown;
}

function walkAst(node: unknown, visit: (node: AstNode) => void): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) walkAst(item, visit);
    return;
  }
  const candidate = node as AstNode;
  if (typeof candidate.type === 'string') visit(candidate);
  for (const [key, value] of Object.entries(candidate)) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'range') continue;
    walkAst(value, visit);
  }
}

function memberName(node: AstNode): { object: string; property: string } | undefined {
  if (node.type !== 'MemberExpression') return undefined;
  const object = node.object as AstNode | undefined;
  const property = node.property as AstNode | undefined;
  if (!object || object.type !== 'Identifier') return undefined;
  if (!property) return undefined;
  const propertyName =
    property.type === 'Identifier'
      ? (property.name as string)
      : property.type === 'Literal'
        ? String(property.value)
        : undefined;
  if (!propertyName) return undefined;
  return { object: object.name as string, property: propertyName };
}

export interface CanvasSourceCheckOptions {
  /** Node id the source must register. */
  expectedId?: string;
}

/**
 * Canvas 2D source must register exactly one renderer and must not touch time,
 * randomness, network, DOM, timers or workers.
 */
export function checkCanvasSource(
  code: string,
  path: string,
  options: CanvasSourceCheckOptions = {}
): CgErrorShape[] {
  const errors: CgErrorShape[] = [];
  let ast: unknown;
  try {
    ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script' });
  } catch (error) {
    return [
      issue('SOURCE_CANVAS_PARSE_ERROR', `Canvas source cannot be parsed: ${(error as Error).message}`, path, {
        suggestion: 'Provide a classic script that calls CG.registerCanvas(id, fn)'
      })
    ];
  }

  const registrations: string[] = [];

  walkAst(ast, (node) => {
    if (node.type === 'ImportExpression') {
      errors.push(issue('SOURCE_CANVAS_DYNAMIC_IMPORT_FORBIDDEN', 'Dynamic import() is not allowed', path));
      return;
    }
    if (node.type === 'Identifier') {
      const name = node.name as string;
      if (BANNED_IDENTIFIERS.has(name)) {
        errors.push(
          issue('SOURCE_CANVAS_API_FORBIDDEN', `Canvas source must not use ${name}`, path, {
            suggestion: 'Use only the env object provided to the renderer'
          })
        );
      }
      return;
    }
    const member = memberName(node);
    if (member) {
      const banned = BANNED_MEMBERS[member.object];
      if (banned && banned.includes(member.property)) {
        errors.push(
          issue(
            'SOURCE_CANVAS_API_FORBIDDEN',
            `Canvas source must not use ${member.object}.${member.property}`,
            path,
            { suggestion: 'Use env.rng for randomness; time is fixed at 0' }
          )
        );
      }
      return;
    }
    if (node.type === 'CallExpression') {
      const callee = node.callee as AstNode | undefined;
      if (!callee || callee.type !== 'MemberExpression') return;
      const target = memberName(callee);
      if (!target || target.object !== 'CG' || target.property !== 'registerCanvas') return;
      const args = node.arguments as AstNode[];
      const first = args[0];
      if (first && first.type === 'Literal' && typeof first.value === 'string') {
        registrations.push(first.value);
      } else {
        errors.push(
          issue('SOURCE_CANVAS_REGISTER_ID_INVALID', 'CG.registerCanvas must take a string literal id', path)
        );
      }
    }
  });

  if (registrations.length === 0) {
    errors.push(
      issue('SOURCE_CANVAS_NOT_REGISTERED', 'Canvas source does not call CG.registerCanvas', path, {
        suggestion: "Call CG.registerCanvas('<node-id>', async env => { ... })"
      })
    );
  } else if (registrations.length > 1) {
    errors.push(
      issue('SOURCE_CANVAS_MULTIPLE_REGISTRATIONS', 'Canvas source registers more than one renderer', path, {
        suggestion: 'Each file must register exactly one renderer'
      })
    );
  } else if (options.expectedId && registrations[0] !== options.expectedId) {
    errors.push(
      issue(
        'SOURCE_CANVAS_ID_MISMATCH',
        `Canvas source registers "${registrations[0]}" but the node id is "${options.expectedId}"`,
        path,
        { nodeId: options.expectedId, suggestion: 'Register the renderer with the node id' }
      )
    );
  }

  return errors;
}
