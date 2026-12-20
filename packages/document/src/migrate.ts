/**
 * UDD schema migrations.
 *
 * Draft schemaVersion 0 came from the research plan and omitted some defaults now required
 * by schemaVersion 1. Migrations are explicit, preserve unknown fields and never repair
 * malformed values silently.
 */

import { failResult, type CgErrorShape, type Result } from '@canvas-gui/core/schema';
import { UDD_FORMAT, UDD_SCHEMA_VERSION, type UddDocument } from './types.js';
import { validateUddDocument } from './validate.js';

const STAGE = 'document.migrate';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function migrateV0Node(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const node: Record<string, unknown> = { ...value };
  if (node.opacity === undefined) node.opacity = 1;
  if (node.visible === undefined) node.visible = true;
  if (node.locked === undefined) node.locked = false;
  if (Array.isArray(node.children)) node.children = node.children.map(migrateV0Node);
  return node;
}

function migrateV0ToV1(value: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = {
    ...value,
    format: value.format ?? UDD_FORMAT,
    schemaVersion: 1,
    meta: isRecord(value.meta) ? { ...value.meta } : {}
  };
  if (Array.isArray(value.pages)) {
    next.pages = value.pages.map((page) => {
      if (!isRecord(page)) return page;
      return {
        ...page,
        children: Array.isArray(page.children) ? page.children.map(migrateV0Node) : page.children
      };
    });
  }
  if (isRecord(value.assets)) {
    next.assets = {
      ...value.assets,
      images: Array.isArray(value.assets.images) ? value.assets.images : [],
      fonts: Array.isArray(value.assets.fonts) ? value.assets.fonts : [],
      blobs: Array.isArray(value.assets.blobs) ? value.assets.blobs : []
    };
  }
  next.components = Array.isArray(value.components) ? value.components : [];
  next.variables = isRecord(value.variables) ? value.variables : {};
  next.prototypes = Array.isArray(value.prototypes) ? value.prototypes : [];
  if (!isRecord(next.compatibility)) {
    next.compatibility = {
      importer: 'unknown',
      importerVersion: '0.0.0',
      level: 'D',
      unsupported: []
    };
  }
  return next;
}

export function migrateUddDocument(value: unknown): Result<UddDocument> {
  if (!isRecord(value)) {
    return failResult<UddDocument>([
      { code: 'UDD_DOCUMENT_INVALID', message: 'Document must be a JSON object', stage: STAGE }
    ]);
  }
  const version = value.schemaVersion;
  if (version === UDD_SCHEMA_VERSION) {
    return validateUddDocument(value);
  }
  if (version === 0) {
    return validateUddDocument(migrateV0ToV1(value));
  }
  const errors: CgErrorShape[] = [
    {
      code: 'UDD_SCHEMA_VERSION_UNSUPPORTED',
      message: `schemaVersion ${String(version)} is not supported (current ${UDD_SCHEMA_VERSION})`,
      stage: STAGE,
      path: '$.schemaVersion',
      suggestion: 'Upgrade the document with a supported migration step first'
    }
  ];
  return failResult<UddDocument>(errors);
}

export interface CreateUddDocumentInput {
  format: UddDocument['source']['format'];
  fileName: string;
  mime: string;
  sha256: string;
  byteLength: number;
  originalRef?: string;
  title?: string;
  importer: string;
  importerVersion: string;
  level?: UddDocument['compatibility']['level'];
}

/** Create an empty, valid schemaVersion 1 document shell for an importer. */
export function createUddDocument(input: CreateUddDocumentInput): UddDocument {
  return {
    format: UDD_FORMAT,
    schemaVersion: UDD_SCHEMA_VERSION,
    revision: 1,
    meta: input.title ? { title: input.title } : {},
    pages: [],
    assets: { images: [], fonts: [], blobs: [] },
    components: [],
    variables: {},
    prototypes: [],
    source: {
      format: input.format,
      fileName: input.fileName,
      mime: input.mime,
      sha256: input.sha256,
      byteLength: input.byteLength,
      originalRef: input.originalRef ?? input.sha256
    },
    compatibility: {
      importer: input.importer,
      importerVersion: input.importerVersion,
      level: input.level ?? 'B',
      unsupported: []
    }
  };
}
