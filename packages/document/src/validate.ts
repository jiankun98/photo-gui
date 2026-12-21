/**
 * UDD semantic validation. Fail closed with structured errors; nothing is silently repaired.
 */

import { cgError, type CgErrorShape, type Result, okResult, failResult } from '@canvas-gui/core/schema';
import {
  UDD_FIDELITY_LEVELS,
  UDD_FORMAT,
  UDD_SCHEMA_VERSION,
  type UddDocument,
  type UddNode
} from './types.js';

const STAGE = 'document.validate';
const ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const NODE_KINDS = new Set([
  'frame',
  'group',
  'shape',
  'text',
  'image',
  'vector',
  'mask',
  'component',
  'instance',
  'canvas',
  'opaque'
]);
const SOURCE_FORMATS = new Set(['psd', 'sketch', 'figma', 'cgpkg', 'unknown']);

function issue(code: string, message: string, extra: Partial<CgErrorShape> = {}): CgErrorShape {
  return { code, message, stage: STAGE, ...extra };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function checkId(
  value: unknown,
  kind: string,
  path: string,
  seen: Set<string>,
  errors: CgErrorShape[]
): value is string {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
    errors.push(issue('UDD_ID_INVALID', `${kind} id "${String(value)}" must match [A-Za-z0-9_-]+`, { path }));
    return false;
  }
  if (seen.has(value)) {
    errors.push(issue('UDD_ID_DUPLICATE', `Duplicate ${kind.toLowerCase()} id "${value}"`, { path }));
    return false;
  }
  seen.add(value);
  return true;
}

function checkFrame(value: unknown, path: string, errors: CgErrorShape[]): void {
  if (!isRecord(value)) {
    errors.push(issue('UDD_FRAME_INVALID', 'frame must be an object', { path }));
    return;
  }
  for (const key of ['x', 'y', 'width', 'height']) {
    if (!isFiniteNumber(value[key])) {
      errors.push(issue('UDD_FRAME_INVALID', `frame.${key} must be a finite number`, { path: `${path}.${key}` }));
    }
  }
  if (isFiniteNumber(value.width) && value.width < 0) {
    errors.push(issue('UDD_FRAME_INVALID', 'frame.width must be >= 0', { path: `${path}.width` }));
  }
  if (isFiniteNumber(value.height) && value.height < 0) {
    errors.push(issue('UDD_FRAME_INVALID', 'frame.height must be >= 0', { path: `${path}.height` }));
  }
}

function checkFills(
  fills: unknown,
  imageAssetIds: Set<string>,
  path: string,
  nodeId: string,
  errors: CgErrorShape[]
): void {
  if (fills === undefined) return;
  if (!Array.isArray(fills)) {
    errors.push(issue('UDD_FILLS_INVALID', 'fills must be an array', { nodeId, path }));
    return;
  }
  fills.forEach((fill, index) => {
    const p = `${path}[${index}]`;
    if (!isRecord(fill)) {
      errors.push(issue('UDD_FILL_INVALID', 'fill must be an object', { nodeId, path: p }));
      return;
    }
    if (fill.type === 'solid') {
      if (typeof fill.color !== 'string' || fill.color.length === 0) {
        errors.push(issue('UDD_FILL_INVALID', 'solid fill requires a color string', { nodeId, path: `${p}.color` }));
      }
    } else if (fill.type === 'gradient') {
      if (!['linear', 'radial', 'angular'].includes(String(fill.gradientType))) {
        errors.push(issue('UDD_FILL_INVALID', 'gradientType must be linear | radial | angular', { nodeId, path: p }));
      }
      if (!Array.isArray(fill.stops) || fill.stops.length < 2) {
        errors.push(issue('UDD_FILL_INVALID', 'gradient fill requires at least two stops', { nodeId, path: p }));
      } else {
        fill.stops.forEach((stop, stopIndex) => {
          if (!isRecord(stop) || !isFiniteNumber(stop.position) || typeof stop.color !== 'string') {
            errors.push(
              issue('UDD_FILL_INVALID', 'gradient stop requires numeric position and color', {
                nodeId,
                path: `${p}.stops[${stopIndex}]`
              })
            );
          }
        });
      }
    } else if (fill.type === 'image') {
      if (typeof fill.assetId !== 'string' || !imageAssetIds.has(fill.assetId)) {
        errors.push(
          issue('UDD_ASSET_NOT_FOUND', `Image fill references unknown asset "${String(fill.assetId)}"`, {
            nodeId,
            path: `${p}.assetId`
          })
        );
      }
    } else {
      errors.push(issue('UDD_FILL_INVALID', `Unknown fill type "${String(fill.type)}"`, { nodeId, path: p }));
    }
  });
}

function checkStrokes(value: unknown, path: string, nodeId: string, errors: CgErrorShape[]): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    errors.push(issue('UDD_STROKES_INVALID', 'strokes must be an array', { nodeId, path }));
    return;
  }
  value.forEach((stroke, index) => {
    const p = `${path}[${index}]`;
    if (!isRecord(stroke)) {
      errors.push(issue('UDD_STROKE_INVALID', 'stroke must be an object', { nodeId, path: p }));
      return;
    }
    if (typeof stroke.color !== 'string' || stroke.color.length === 0) {
      errors.push(issue('UDD_STROKE_INVALID', 'stroke requires a color string', { nodeId, path: `${p}.color` }));
    }
    if (!isFiniteNumber(stroke.width) || stroke.width < 0) {
      errors.push(issue('UDD_STROKE_INVALID', 'stroke width must be >= 0', { nodeId, path: `${p}.width` }));
    }
  });
}

function checkEffects(value: unknown, path: string, nodeId: string, errors: CgErrorShape[]): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    errors.push(issue('UDD_EFFECTS_INVALID', 'effects must be an array', { nodeId, path }));
    return;
  }
  value.forEach((effect, index) => {
    const p = `${path}[${index}]`;
    if (!isRecord(effect) || typeof effect.type !== 'string') {
      errors.push(issue('UDD_EFFECT_INVALID', 'effect must be an object with a type', { nodeId, path: p }));
    }
  });
}

function checkNode(
  value: unknown,
  path: string,
  nodeIds: Set<string>,
  imageAssetIds: Set<string>,
  componentIds: Set<string>,
  errors: CgErrorShape[]
): void {
  if (!isRecord(value)) {
    errors.push(issue('UDD_NODE_INVALID', 'Node must be an object', { path }));
    return;
  }
  const node = value as Partial<UddNode> & Record<string, unknown>;
  const nodeId = typeof node.id === 'string' ? node.id : String(node.id);
  checkId(node.id, 'Node', `${path}.id`, nodeIds, errors);
  const kind = String(node.kind);
  if (!NODE_KINDS.has(kind)) {
    errors.push(issue('UDD_NODE_KIND_UNKNOWN', `Unknown node kind "${kind}"`, { nodeId, path: `${path}.kind` }));
    return;
  }
  if (typeof node.name !== 'string') {
    errors.push(issue('UDD_NODE_NAME_INVALID', 'Node name must be a string', { nodeId, path: `${path}.name` }));
  }
  checkFrame(node.frame, `${path}.frame`, errors);
  if (!isFiniteNumber(node.opacity) || node.opacity < 0 || node.opacity > 1) {
    errors.push(issue('UDD_NODE_OPACITY_INVALID', 'opacity must be within 0..1', { nodeId, path: `${path}.opacity` }));
  }
  if (typeof node.visible !== 'boolean') {
    errors.push(issue('UDD_NODE_VISIBLE_INVALID', 'visible must be a boolean', { nodeId, path: `${path}.visible` }));
  }
  if (typeof node.locked !== 'boolean') {
    errors.push(issue('UDD_NODE_LOCKED_INVALID', 'locked must be a boolean', { nodeId, path: `${path}.locked` }));
  }
  if (node.transform !== undefined) {
    if (!isRecord(node.transform)) {
      errors.push(issue('UDD_TRANSFORM_INVALID', 'transform must be an object', { nodeId, path: `${path}.transform` }));
    } else {
      if (node.transform.rotation !== undefined && !isFiniteNumber(node.transform.rotation)) {
        errors.push(
          issue('UDD_TRANSFORM_INVALID', 'transform.rotation must be a finite number', {
            nodeId,
            path: `${path}.transform.rotation`
          })
        );
      }
      if (node.transform.matrix !== undefined) {
        const matrix = node.transform.matrix;
        if (!Array.isArray(matrix) || matrix.length !== 6 || matrix.some((entry) => !isFiniteNumber(entry))) {
          errors.push(
            issue('UDD_TRANSFORM_INVALID', 'transform.matrix must be 6 finite numbers', {
              nodeId,
              path: `${path}.transform.matrix`
            })
          );
        }
      }
    }
  }
  checkFills(node.fills, imageAssetIds, `${path}.fills`, nodeId, errors);
  checkStrokes(node.strokes, `${path}.strokes`, nodeId, errors);
  checkEffects(node.effects, `${path}.effects`, nodeId, errors);

  if (node.source !== undefined) {
    if (!isRecord(node.source)) {
      errors.push(issue('UDD_SOURCE_INVALID', 'node source must be an object', { nodeId, path: `${path}.source` }));
    } else if (!SOURCE_FORMATS.has(String(node.source.format))) {
      errors.push(
        issue('UDD_SOURCE_INVALID', `Unknown source format "${String(node.source.format)}"`, {
          nodeId,
          path: `${path}.source.format`
        })
      );
    }
  }

  const requireChildren = (): void => {
    if (!Array.isArray(node.children)) {
      errors.push(
        issue('UDD_CHILDREN_REQUIRED', `${kind} node requires children array`, {
          nodeId,
          path: `${path}.children`
        })
      );
      return;
    }
    node.children.forEach((child, index) =>
      checkNode(child, `${path}.children[${index}]`, nodeIds, imageAssetIds, componentIds, errors)
    );
  };

  switch (kind) {
    case 'frame':
    case 'group':
      requireChildren();
      break;
    case 'component': {
      if (!isRecord(node.component)) {
        errors.push(
          issue('UDD_COMPONENT_INVALID', 'component node requires component data', { nodeId, path: `${path}.component` })
        );
      }
      if (node.children !== undefined) {
        if (!Array.isArray(node.children)) {
          errors.push(issue('UDD_CHILDREN_INVALID', 'children must be an array', { nodeId, path: `${path}.children` }));
        } else {
          node.children.forEach((child, index) =>
            checkNode(child, `${path}.children[${index}]`, nodeIds, imageAssetIds, componentIds, errors)
          );
        }
      }
      const symbolId = isRecord(node.component) ? node.component.symbolId : undefined;
      if (typeof symbolId === 'string' && componentIds.size > 0 && !componentIds.has(symbolId)) {
        // Component definitions are optional for imported masters; keep as metadata only.
      }
      break;
    }
    case 'shape': {
      if (!isRecord(node.shape) || typeof node.shape.type !== 'string') {
        errors.push(
          issue('UDD_SHAPE_INVALID', 'shape node requires shape.type', { nodeId, path: `${path}.shape` })
        );
      } else if (node.shape.type === 'path' && typeof node.shape.path !== 'string') {
        errors.push(
          issue('UDD_SHAPE_INVALID', 'shape type "path" requires shape.path', { nodeId, path: `${path}.shape.path` })
        );
      }
      break;
    }
    case 'text': {
      const text = node.text;
      if (!isRecord(text) || !Array.isArray(text.runs)) {
        errors.push(issue('UDD_TEXT_INVALID', 'text node requires text.runs array', { nodeId, path: `${path}.text` }));
      } else {
        text.runs.forEach((run, index) => {
          if (!isRecord(run) || typeof run.text !== 'string') {
            errors.push(
              issue('UDD_TEXT_INVALID', 'text run requires a text string', {
                nodeId,
                path: `${path}.text.runs[${index}]`
              })
            );
          }
        });
        if (text.preview !== undefined) {
          const preview = text.preview;
          if (!isRecord(preview) || typeof preview.assetId !== 'string' || !imageAssetIds.has(preview.assetId) ||
              typeof preview.signature !== 'string' || !SHA256_PATTERN.test(preview.signature)) {
            errors.push(issue('UDD_TEXT_PREVIEW_INVALID', 'text preview requires an image asset and a SHA-256 signature',
              { nodeId, path: `${path}.text.preview` }));
          } else {
            checkFrame(preview.frame, `${path}.text.preview.frame`, errors);
          }
        }
      }
      break;
    }
    case 'image': {
      if (!isRecord(node.image)) {
        errors.push(issue('UDD_IMAGE_INVALID', 'image node requires image data', { nodeId, path: `${path}.image` }));
      } else if (typeof node.image.assetId !== 'string' || !imageAssetIds.has(node.image.assetId)) {
        errors.push(
          issue('UDD_ASSET_NOT_FOUND', `Image node references unknown asset "${String(node.image.assetId)}"`, {
            nodeId,
            path: `${path}.image.assetId`
          })
        );
      }
      break;
    }
    case 'vector': {
      if (!isRecord(node.vector) || !Array.isArray(node.vector.paths)) {
        errors.push(
          issue('UDD_VECTOR_INVALID', 'vector node requires vector.paths array', { nodeId, path: `${path}.vector` })
        );
      } else {
        node.vector.paths.forEach((vectorPath, index) => {
          if (!isRecord(vectorPath) || typeof vectorPath.d !== 'string') {
            errors.push(
              issue('UDD_VECTOR_INVALID', 'vector path requires a d string', {
                nodeId,
                path: `${path}.vector.paths[${index}]`
              })
            );
          }
        });
      }
      break;
    }
    case 'mask': {
      if (!isRecord(node.mask) || !['alpha', 'outline', 'vector'].includes(String(node.mask.type))) {
        errors.push(
          issue('UDD_MASK_INVALID', 'mask node requires mask.type alpha | outline | vector', {
            nodeId,
            path: `${path}.mask`
          })
        );
      }
      break;
    }
    case 'instance': {
      if (!isRecord(node.instance)) {
        errors.push(
          issue('UDD_INSTANCE_INVALID', 'instance node requires instance data', { nodeId, path: `${path}.instance` })
        );
      }
      break;
    }
    case 'canvas': {
      if (!isRecord(node.canvas)) {
        errors.push(issue('UDD_CANVAS_INVALID', 'canvas node requires canvas data', { nodeId, path: `${path}.canvas` }));
      }
      break;
    }
    case 'opaque': {
      if (!isRecord(node.opaque) || typeof node.opaque.reason !== 'string') {
        errors.push(
          issue('UDD_OPAQUE_INVALID', 'opaque node requires opaque.reason string', {
            nodeId,
            path: `${path}.opaque`
          })
        );
      }
      break;
    }
  }

  if (node.children !== undefined && !['frame', 'group', 'component'].includes(kind)) {
    errors.push(
      issue('UDD_CHILDREN_FORBIDDEN', `Node kind "${kind}" must not define children`, {
        nodeId,
        path: `${path}.children`
      })
    );
  }
}

export function validateUddDocument(value: unknown): Result<UddDocument> {
  const errors: CgErrorShape[] = [];
  const warnings: CgErrorShape[] = [];
  if (!isRecord(value)) {
    return failResult<UddDocument>([issue('UDD_DOCUMENT_INVALID', 'Document must be a JSON object')], warnings);
  }
  if (value.format !== UDD_FORMAT) {
    errors.push(issue('UDD_FORMAT_INVALID', `format must be "${UDD_FORMAT}"`, { path: '$.format' }));
  }
  if (value.schemaVersion !== UDD_SCHEMA_VERSION) {
    errors.push(
      issue(
        'UDD_SCHEMA_VERSION_UNSUPPORTED',
        `schemaVersion ${String(value.schemaVersion)} is not supported (expected ${UDD_SCHEMA_VERSION})`,
        { path: '$.schemaVersion', suggestion: 'Run migrateUddDocument before validating' }
      )
    );
  }
  if (!Number.isInteger(value.revision) || (value.revision as number) < 1) {
    errors.push(issue('UDD_REVISION_INVALID', 'revision must be an integer >= 1', { path: '$.revision' }));
  }
  if (!isRecord(value.meta)) {
    errors.push(issue('UDD_META_INVALID', 'meta must be an object', { path: '$.meta' }));
  }

  const assets = isRecord(value.assets) ? value.assets : undefined;
  if (!assets) {
    errors.push(issue('UDD_ASSETS_INVALID', 'assets must be an object', { path: '$.assets' }));
  }
  const images = Array.isArray(assets?.images) ? (assets.images as unknown[]) : [];
  const fonts = Array.isArray(assets?.fonts) ? (assets.fonts as unknown[]) : [];
  const blobs = Array.isArray(assets?.blobs) ? (assets.blobs as unknown[]) : [];
  if (assets && (!Array.isArray(assets.images) || !Array.isArray(assets.fonts) || !Array.isArray(assets.blobs))) {
    errors.push(
      issue('UDD_ASSETS_INVALID', 'assets must contain images, fonts and blobs arrays', { path: '$.assets' })
    );
  }

  const assetIds = new Set<string>();
  const imageAssetIds = new Set<string>();
  const blobHashes = new Set<string>();
  images.forEach((image, index) => {
    const p = `$.assets.images[${index}]`;
    if (!isRecord(image)) {
      errors.push(issue('UDD_ASSET_INVALID', 'Image asset must be an object', { path: p }));
      return;
    }
    const id = checkId(image.id, 'Asset', `${p}.id`, assetIds, errors);
    if (id) imageAssetIds.add(image.id as string);
    if (typeof image.mime !== 'string' || image.mime.length === 0) {
      errors.push(issue('UDD_ASSET_INVALID', 'Image asset requires mime', { path: `${p}.mime` }));
    }
    if (typeof image.sha256 !== 'string' || !SHA256_PATTERN.test(image.sha256)) {
      errors.push(issue('UDD_ASSET_INVALID', 'Image asset sha256 must be 64 lowercase hex characters', { path: `${p}.sha256` }));
    }
    if (!Number.isInteger(image.byteLength) || (image.byteLength as number) < 0) {
      errors.push(issue('UDD_ASSET_INVALID', 'Image asset byteLength must be an integer >= 0', { path: `${p}.byteLength` }));
    }
    for (const key of ['width', 'height'] as const) {
      if (image[key] !== undefined && (!Number.isInteger(image[key]) || (image[key] as number) < 1)) {
        errors.push(issue('UDD_ASSET_INVALID', `Image asset ${key} must be a positive integer`, { path: `${p}.${key}` }));
      }
    }
  });
  fonts.forEach((font, index) => {
    const p = `$.assets.fonts[${index}]`;
    if (!isRecord(font)) {
      errors.push(issue('UDD_ASSET_INVALID', 'Font asset must be an object', { path: p }));
      return;
    }
    checkId(font.id, 'Asset', `${p}.id`, assetIds, errors);
    if (typeof font.family !== 'string' || font.family.length === 0) {
      errors.push(issue('UDD_ASSET_INVALID', 'Font asset requires family', { path: `${p}.family` }));
    }
    if (font.sha256 !== undefined && (typeof font.sha256 !== 'string' || !SHA256_PATTERN.test(font.sha256))) {
      errors.push(issue('UDD_ASSET_INVALID', 'Font asset sha256 must be 64 lowercase hex characters', { path: `${p}.sha256` }));
    }
  });
  blobs.forEach((blob, index) => {
    const p = `$.assets.blobs[${index}]`;
    if (!isRecord(blob)) {
      errors.push(issue('UDD_ASSET_INVALID', 'Blob asset must be an object', { path: p }));
      return;
    }
    checkId(blob.id, 'Asset', `${p}.id`, assetIds, errors);
    if (typeof blob.sha256 !== 'string' || !SHA256_PATTERN.test(blob.sha256)) {
      errors.push(issue('UDD_ASSET_INVALID', 'Blob sha256 must be 64 lowercase hex characters', { path: `${p}.sha256` }));
    }
    if (typeof blob.mime !== 'string' || typeof blob.kind !== 'string' || !Number.isInteger(blob.byteLength)) {
      errors.push(issue('UDD_ASSET_INVALID', 'Blob requires mime, kind and integer byteLength', { path: p }));
    } else {
      blobHashes.add(blob.sha256 as string);
    }
  });

  if (!isRecord(value.source)) {
    errors.push(issue('UDD_SOURCE_INVALID', 'source must be an object', { path: '$.source' }));
  } else {
    const source = value.source;
    if (!SOURCE_FORMATS.has(String(source.format))) {
      errors.push(issue('UDD_SOURCE_INVALID', `Unknown source format "${String(source.format)}"`, { path: '$.source.format' }));
    }
    if (typeof source.fileName !== 'string' || typeof source.mime !== 'string') {
      errors.push(issue('UDD_SOURCE_INVALID', 'source requires fileName and mime strings', { path: '$.source' }));
    }
    if (typeof source.sha256 !== 'string' || !SHA256_PATTERN.test(source.sha256)) {
      errors.push(issue('UDD_SOURCE_INVALID', 'source.sha256 must be 64 lowercase hex characters', { path: '$.source.sha256' }));
    }
    if (typeof source.originalRef !== 'string' || source.originalRef.length === 0) {
      errors.push(issue('UDD_SOURCE_INVALID', 'source.originalRef must be a non-empty string', { path: '$.source.originalRef' }));
    }
  }

  if (!isRecord(value.compatibility)) {
    errors.push(issue('UDD_COMPATIBILITY_INVALID', 'compatibility must be an object', { path: '$.compatibility' }));
  } else {
    const compatibility = value.compatibility;
    if (typeof compatibility.importer !== 'string' || typeof compatibility.importerVersion !== 'string') {
      errors.push(issue('UDD_COMPATIBILITY_INVALID', 'compatibility requires importer and importerVersion', { path: '$.compatibility' }));
    }
    if (!UDD_FIDELITY_LEVELS.includes(compatibility.level as never)) {
      errors.push(issue('UDD_COMPATIBILITY_INVALID', 'compatibility.level must be A | B | C | D', { path: '$.compatibility.level' }));
    }
    if (!Array.isArray(compatibility.unsupported)) {
      errors.push(issue('UDD_COMPATIBILITY_INVALID', 'compatibility.unsupported must be an array', { path: '$.compatibility.unsupported' }));
    }
    if (compatibility.degraded !== undefined && !Array.isArray(compatibility.degraded)) {
      errors.push(issue('UDD_COMPATIBILITY_INVALID', 'compatibility.degraded must be an array', { path: '$.compatibility.degraded' }));
    }
  }

  if (value.components !== undefined && !Array.isArray(value.components)) {
    errors.push(issue('UDD_COMPONENTS_INVALID', 'components must be an array', { path: '$.components' }));
  }
  if (value.variables !== undefined && !isRecord(value.variables)) {
    errors.push(issue('UDD_VARIABLES_INVALID', 'variables must be an object', { path: '$.variables' }));
  }
  if (value.prototypes !== undefined && !Array.isArray(value.prototypes)) {
    errors.push(issue('UDD_PROTOTYPES_INVALID', 'prototypes must be an array', { path: '$.prototypes' }));
  }

  const pages = Array.isArray(value.pages) ? value.pages : [];
  if (!Array.isArray(value.pages) || pages.length === 0) {
    errors.push(issue('UDD_PAGES_INVALID', 'pages must be a non-empty array', { path: '$.pages' }));
  }
  const ids = new Set<string>();
  const componentIds = new Set<string>();
  if (Array.isArray(value.components)) {
    value.components.forEach((component, index) => {
      if (!isRecord(component)) {
        errors.push(issue('UDD_COMPONENT_DEFINITION_INVALID', 'component definition must be an object', { path: `$.components[${index}]` }));
        return;
      }
      checkId(component.id, 'Component', `$.components[${index}].id`, ids, errors);
      if (typeof component.id === 'string') componentIds.add(component.id);
      if (typeof component.name !== 'string') {
        errors.push(issue('UDD_COMPONENT_DEFINITION_INVALID', 'component definition requires name', { path: `$.components[${index}].name` }));
      }
    });
  }
  pages.forEach((page, index) => {
    const p = `$.pages[${index}]`;
    if (!isRecord(page)) {
      errors.push(issue('UDD_PAGE_INVALID', 'Page must be an object', { path: p }));
      return;
    }
    checkId(page.id, 'Page', `${p}.id`, ids, errors);
    if (typeof page.name !== 'string') {
      errors.push(issue('UDD_PAGE_INVALID', 'Page requires name', { path: `${p}.name` }));
    }
    if (page.frame !== undefined) checkFrame(page.frame, `${p}.frame`, errors);
    if (!Array.isArray(page.children)) {
      errors.push(issue('UDD_PAGE_INVALID', 'Page requires children array', { path: `${p}.children` }));
      return;
    }
    page.children.forEach((child, childIndex) =>
      checkNode(child, `${p}.children[${childIndex}]`, ids, imageAssetIds, componentIds, errors)
    );
  });

  if (errors.length > 0) return failResult<UddDocument>(errors, warnings);
  return okResult<UddDocument>(value as unknown as UddDocument, warnings);
}

/** Throwing wrapper used by adapters and tests. */
export function assertValidUddDocument(value: unknown): asserts value is UddDocument {
  const result = validateUddDocument(value);
  if (!result.ok) {
    const first = result.errors[0];
    throw cgError(first?.code ?? 'UDD_INVALID', STAGE, first?.message ?? 'Invalid UDD document', {
      nodeId: first?.nodeId,
      path: first?.path,
      details: { errors: result.errors }
    });
  }
}

export function collectUddNodes(document: UddDocument): UddNode[] {
  const out: UddNode[] = [];
  const walk = (node: UddNode): void => {
    out.push(node);
    for (const child of node.children ?? []) walk(child);
  };
  for (const page of document.pages) {
    for (const node of page.children) walk(node);
  }
  return out;
}

export function findUddNode(document: UddDocument, id: string): UddNode | undefined {
  return collectUddNodes(document).find((node) => node.id === id);
}
