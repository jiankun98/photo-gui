/**
 * JSON Schema layer. Ajv validates the scene envelope and the package manifest;
 * nodes are validated semantically in validate.ts so agents get precise error codes.
 */

import * as ajvModule from 'ajv/dist/2020.js';
import type { ErrorObject, ValidateFunction } from 'ajv';
import type { CgErrorShape } from './errors.js';

/**
 * ajv ships CommonJS with `module.exports = Ajv2020`, so the ESM namespace shape varies
 * between bundlers and Node. Resolve the constructor defensively and type it locally.
 */
interface AjvLike {
  compile(schema: object): ValidateFunction;
}

const AjvConstructor = ((ajvModule as unknown as { default?: unknown }).default ??
  ajvModule) as unknown as new (options?: Record<string, unknown>) => AjvLike;

const SHA256 = '^[a-f0-9]{64}$';

export const sceneEnvelopeSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  additionalProperties: false,
  required: ['format', 'schemaVersion', 'revision', 'canvas', 'root'],
  properties: {
    format: { const: 'canvas-gui.scene' },
    schemaVersion: { type: 'integer', minimum: 1 },
    revision: { type: 'integer', minimum: 1 },
    meta: { type: 'object' },
    canvas: {
      type: 'object',
      additionalProperties: false,
      required: ['width', 'height'],
      properties: {
        width: { type: 'integer', minimum: 1 },
        height: { type: 'integer', minimum: 1 },
        unit: { const: 'px' },
        background: { type: 'string', minLength: 1 },
        colorSpace: { const: 'srgb' },
        deviceScaleFactor: { const: 1 }
      }
    },
    tokens: {
      type: 'object',
      additionalProperties: false,
      properties: {
        cssVariables: { type: 'object', additionalProperties: { type: 'string' } }
      }
    },
    styles: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'source'],
        properties: {
          id: { type: 'string', minLength: 1 },
          source: { $ref: '#/$defs/sourceRef' }
        }
      }
    },
    assets: {
      type: 'object',
      additionalProperties: false,
      properties: {
        fonts: { type: 'array', items: { $ref: '#/$defs/fontAsset' } },
        images: { type: 'array', items: { $ref: '#/$defs/imageAsset' } }
      }
    },
    root: {
      type: 'object',
      required: ['id', 'type', 'frame'],
      properties: {
        id: { type: 'string', minLength: 1 },
        type: { const: 'group' },
        frame: { $ref: '#/$defs/frame' },
        children: { type: 'array' }
      }
    },
    render: {
      type: 'object',
      additionalProperties: false,
      properties: {
        mode: { const: 'static' },
        time: { const: 0 },
        waitForReady: { type: 'boolean' },
        network: { const: 'disabled' },
        animationPolicy: { const: 'frozen' }
      }
    },
    provenance: { type: 'object' },
    extensions: { type: 'object' }
  },
  $defs: {
    frame: {
      type: 'object',
      additionalProperties: false,
      required: ['x', 'y', 'width', 'height'],
      properties: {
        x: { type: 'number' },
        y: { type: 'number' },
        width: { type: 'number', minimum: 0 },
        height: { type: 'number', minimum: 0 }
      }
    },
    sourceRef: {
      type: 'object',
      additionalProperties: false,
      required: ['path', 'sha256'],
      properties: {
        path: { type: 'string', minLength: 1 },
        sha256: { type: 'string', pattern: SHA256 }
      }
    },
    fontAsset: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'path', 'mime', 'sha256', 'family', 'weight', 'style', 'license', 'source'],
      properties: {
        id: { type: 'string', minLength: 1 },
        path: { type: 'string', minLength: 1 },
        mime: { type: 'string', minLength: 1 },
        sha256: { type: 'string', pattern: SHA256 },
        family: { type: 'string', minLength: 1 },
        weight: { type: 'integer', minimum: 1, maximum: 1000 },
        style: { enum: ['normal', 'italic'] },
        license: { type: 'string' },
        source: { type: 'string' }
      }
    },
    imageAsset: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'path', 'mime', 'sha256', 'width', 'height', 'license', 'source'],
      properties: {
        id: { type: 'string', minLength: 1 },
        path: { type: 'string', minLength: 1 },
        mime: { type: 'string', minLength: 1 },
        sha256: { type: 'string', pattern: SHA256 },
        width: { type: 'integer', minimum: 1 },
        height: { type: 'integer', minimum: 1 },
        license: { type: 'string' },
        source: { type: 'string' }
      }
    }
  }
} as const;

export const manifestSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  additionalProperties: false,
  required: [
    'format',
    'packageVersion',
    'sceneSchemaVersion',
    'createdAt',
    'generator',
    'compilerVersion',
    'rendererVersion',
    'canvasApiVersion',
    'entry',
    'canvas',
    'capabilities',
    'containsExecutableCode',
    'checksums'
  ],
  properties: {
    format: { const: 'canvas-gui.package' },
    packageVersion: { type: 'integer', minimum: 1 },
    sceneSchemaVersion: { type: 'integer', minimum: 1 },
    createdAt: { type: 'string', minLength: 1 },
    generator: {
      type: 'object',
      additionalProperties: false,
      required: ['name', 'version'],
      properties: { name: { type: 'string' }, version: { type: 'string' } }
    },
    compilerVersion: { type: 'string' },
    rendererVersion: { type: 'string' },
    canvasApiVersion: { type: 'integer', minimum: 1 },
    chromiumVersion: { type: 'string' },
    entry: {
      type: 'object',
      additionalProperties: false,
      required: ['scene', 'preview', 'compiled', 'renderReport'],
      properties: {
        scene: { type: 'string' },
        preview: { type: 'string' },
        compiled: { type: 'string' },
        renderReport: { type: 'string' }
      }
    },
    canvas: {
      type: 'object',
      additionalProperties: false,
      required: ['width', 'height', 'deviceScaleFactor'],
      properties: {
        width: { type: 'integer', minimum: 1 },
        height: { type: 'integer', minimum: 1 },
        deviceScaleFactor: { type: 'integer', minimum: 1 }
      }
    },
    capabilities: { type: 'array', items: { type: 'string' } },
    containsExecutableCode: { type: 'boolean' },
    checksums: { type: 'string' }
  }
} as const;

const ajv = new AjvConstructor({ allErrors: true, strict: false });

const validateEnvelope = ajv.compile(sceneEnvelopeSchema as unknown as object);
const validateManifestSchema = ajv.compile(manifestSchema as unknown as object);

function toIssues(errors: ErrorObject[] | null | undefined, stage: string, code: string): CgErrorShape[] {
  if (!errors || errors.length === 0) return [];
  return errors.map((error) => ({
    code,
    message: `${error.instancePath || '/'} ${error.message ?? 'is invalid'}`.trim(),
    stage,
    path: error.instancePath || '/',
    details: { keyword: error.keyword, params: error.params as Record<string, unknown> }
  }));
}

export function validateSceneEnvelope(value: unknown): CgErrorShape[] {
  const valid = validateEnvelope(value);
  return valid ? [] : toIssues(validateEnvelope.errors, 'scene.validate', 'SCENE_SCHEMA_INVALID');
}

export function validateManifestShape(value: unknown): CgErrorShape[] {
  const valid = validateManifestSchema(value);
  return valid ? [] : toIssues(validateManifestSchema.errors, 'package.verify', 'PACKAGE_MANIFEST_INVALID');
}
