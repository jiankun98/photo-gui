/**
 * Edit operations on a single SVG source.
 *
 * Every operation: locate the element by its structural path, patch only the affected
 * bytes, then re-scan and re-validate. An operation that would produce an invalid
 * document is rejected and the original source is returned unchanged.
 */

import {
  checkSvgSource,
  findSvgElement,
  isSafeEditableValue,
  scanSvgMovableItems,
  setSvgAttribute,
  setSvgItemId,
  translateSvgElement,
  type CgErrorShape,
  type SvgEditableAttribute,
  type SvgItemScan
} from '@canvas-gui/core/schema';

export interface SvgEditOutcome {
  ok: boolean;
  /** The patched source; identical to the input when `ok` is false. */
  source: string;
  /** Re-scan of the patched source; present when `ok` is true. */
  scan?: SvgItemScan;
  errors: CgErrorShape[];
}

function reject(source: string, code: string, message: string, path: string): SvgEditOutcome {
  return {
    ok: false,
    source,
    errors: [{ code, message, stage: 'viewer.edit', path }]
  };
}

function finalize(patched: string, path: string): SvgEditOutcome {
  const errors = checkSvgSource(patched, path);
  if (errors.length > 0) {
    return { ok: false, source: patched, errors };
  }
  const scan = scanSvgMovableItems(patched, path);
  if (scan.errors.length > 0) {
    return { ok: false, source: patched, scan, errors: scan.errors };
  }
  return { ok: true, source: patched, scan, errors: [] };
}

/** Move a movable item by a delta in SVG user units. */
export function translateItem(source: string, path: string, itemPath: string, dx: number, dy: number): SvgEditOutcome {
  const element = findSvgElement(source, itemPath);
  if (!element) return reject(source, 'EDIT_ELEMENT_NOT_FOUND', `找不到元素 ${itemPath}`, path);
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
    return reject(source, 'EDIT_OFFSET_INVALID', '位移必须是有限数值', path);
  }
  if (dx === 0 && dy === 0) {
    return { ok: true, source, scan: scanSvgMovableItems(source, path), errors: [] };
  }
  return finalize(translateSvgElement(source, element, dx, dy), path);
}

/** Set `opacity` / `fill` / `stroke` on a movable item. */
export function setItemAttribute(
  source: string,
  path: string,
  itemPath: string,
  name: Exclude<SvgEditableAttribute, 'transform'>,
  value: string
): SvgEditOutcome {
  const element = findSvgElement(source, itemPath);
  if (!element) return reject(source, 'EDIT_ELEMENT_NOT_FOUND', `找不到元素 ${itemPath}`, path);
  if (!isSafeEditableValue(name, value)) {
    return reject(source, 'EDIT_VALUE_UNSAFE', `${name} 的取值 "${value}" 不被接受`, path);
  }
  return finalize(setSvgAttribute(source, element, name, value.trim()), path);
}

/**
 * Promote a background element to a movable item by giving it a `data-cg-item` id.
 * `kind` is optional and purely descriptive.
 */
export function markItem(
  source: string,
  path: string,
  elementPath: string,
  id: string,
  kind?: string
): SvgEditOutcome {
  const element = findSvgElement(source, elementPath);
  if (!element) return reject(source, 'EDIT_ELEMENT_NOT_FOUND', `找不到元素 ${elementPath}`, path);
  const trimmedId = id.trim();
  if (!/^[A-Za-z0-9_-]+$/.test(trimmedId)) {
    return reject(source, 'EDIT_ITEM_ID_INVALID', `可移动项 id "${id}" 只能包含字母、数字、下划线和连字符`, path);
  }
  const existing = scanSvgMovableItems(source, path).items.some((item) => item.id === trimmedId);
  if (existing) {
    return reject(source, 'EDIT_ITEM_ID_DUPLICATE', `可移动项 id "${trimmedId}" 已存在`, path);
  }

  let patched = setSvgItemId(source, element, trimmedId);
  if (kind && kind.trim() !== '') {
    const located = findSvgElement(patched, elementPath);
    if (located) patched = setSvgAttribute(patched, located, 'data-cg-kind', kind.trim());
  }
  return finalize(patched, path);
}

/** Suggest the next free item id, e.g. `item-3`. */
export function suggestItemId(source: string, path: string): string {
  const used = new Set(scanSvgMovableItems(source, path).items.map((item) => item.id));
  let index = used.size + 1;
  while (used.has(`item-${index}`)) index += 1;
  return `item-${index}`;
}
