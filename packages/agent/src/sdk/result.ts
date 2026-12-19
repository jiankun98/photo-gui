/**
 * Result envelope shared by SDK, CLI and MCP.
 * `agent` only wraps and forwards `core` errors; it never rewrites error codes.
 */

import { toErrorShape, type CgErrorShape } from '@canvas-gui/core/schema';
import type { SceneChange } from '@canvas-gui/core/scene';

export interface OpSuccess<T = unknown> {
  ok: true;
  revision: number;
  changed: SceneChange[];
  warnings: CgErrorShape[];
  data?: T;
}

export interface OpFailure {
  ok: false;
  revision: number;
  error: CgErrorShape;
  warnings: CgErrorShape[];
}

export type OpResult<T = unknown> = OpSuccess<T> | OpFailure;

export function success<T>(revision: number, changed: SceneChange[] = [], data?: T, warnings: CgErrorShape[] = []): OpSuccess<T> {
  const result: OpSuccess<T> = { ok: true, revision, changed, warnings };
  if (data !== undefined) result.data = data;
  return result;
}

export function failure(revision: number, error: unknown, warnings: CgErrorShape[] = []): OpFailure {
  return { ok: false, revision, error: toErrorShape(error), warnings };
}

export interface SceneDiffEntry {
  nodeId: string;
  op: 'added' | 'removed' | 'changed';
  before?: unknown;
  after?: unknown;
}

export interface SceneDiff {
  from: number;
  to: number;
  entries: SceneDiffEntry[];
}
