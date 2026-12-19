/**
 * Structured error model shared by core, agent, widget and future human-side packages.
 * Every failure must be locatable: code + stage + optional node/asset/path + suggestion.
 */

export interface CgErrorShape {
  code: string;
  message: string;
  stage: string;
  nodeId?: string;
  assetId?: string;
  path?: string;
  details?: Record<string, unknown>;
  suggestion?: string;
}

export class CgError extends Error implements CgErrorShape {
  readonly code: string;
  readonly stage: string;
  readonly nodeId?: string;
  readonly assetId?: string;
  readonly path?: string;
  readonly details?: Record<string, unknown>;
  readonly suggestion?: string;

  constructor(shape: CgErrorShape) {
    super(shape.message);
    this.name = 'CgError';
    this.code = shape.code;
    this.stage = shape.stage;
    this.nodeId = shape.nodeId;
    this.assetId = shape.assetId;
    this.path = shape.path;
    this.details = shape.details;
    this.suggestion = shape.suggestion;
  }

  toShape(): CgErrorShape {
    const shape: CgErrorShape = { code: this.code, message: this.message, stage: this.stage };
    if (this.nodeId !== undefined) shape.nodeId = this.nodeId;
    if (this.assetId !== undefined) shape.assetId = this.assetId;
    if (this.path !== undefined) shape.path = this.path;
    if (this.details !== undefined) shape.details = this.details;
    if (this.suggestion !== undefined) shape.suggestion = this.suggestion;
    return shape;
  }
}

export function cgError(
  code: string,
  stage: string,
  message: string,
  extra: Omit<CgErrorShape, 'code' | 'stage' | 'message'> = {}
): CgError {
  return new CgError({ code, stage, message, ...extra });
}

export function toErrorShape(error: unknown): CgErrorShape {
  if (error instanceof CgError) return error.toShape();
  if (error instanceof Error) {
    return { code: 'INTERNAL_ERROR', message: error.message, stage: 'unknown' };
  }
  return { code: 'INTERNAL_ERROR', message: String(error), stage: 'unknown' };
}

export interface Result<T> {
  ok: boolean;
  data?: T;
  errors: CgErrorShape[];
  warnings: CgErrorShape[];
}

export function okResult<T>(data: T, warnings: CgErrorShape[] = []): Result<T> {
  return { ok: true, data, errors: [], warnings };
}

export function failResult<T>(errors: CgErrorShape[], warnings: CgErrorShape[] = []): Result<T> {
  return { ok: false, errors, warnings };
}
