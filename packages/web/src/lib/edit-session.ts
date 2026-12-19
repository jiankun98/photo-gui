/**
 * Edit session: an ordered history of package snapshots with undo/redo.
 *
 * A snapshot holds two kinds of override:
 *   - `sources`: edited SVG source text by package path (surgical byte patches);
 *   - `nodes`: structured node patches by node id (frame, opacity, colour).
 *
 * Sources are small text files (the schema caps them at 2 MiB) and node patches are a
 * handful of fields, so storing whole values keeps undo trivially correct — there are
 * no inverse operations to get wrong.
 *
 * Pure and browser-safe: every function returns a new session.
 */

import type { PackageContents } from '@canvas-gui/core/package/browser';
import type { Frame } from '@canvas-gui/core/schema';

export interface NodePatch {
  /** Whole frame; a partial frame would need merge semantics on every undo. */
  frame?: Frame;
  /** `null` removes the structured `opacity` field. */
  opacity?: number | null;
  /** `null` removes `style.backgroundColor`. */
  backgroundColor?: string | null;
  /** `null` removes `style.color`. */
  color?: string | null;
}

export interface EditSnapshot {
  /** Edited SVG source text by package path. Only paths that differ from the package. */
  sources: Map<string, string>;
  /** Node patches by node id. Only nodes that differ from the package. */
  nodes: Map<string, NodePatch>;
  /** Human-readable description of the edit that produced this snapshot. */
  label: string;
}

export interface EditSession {
  /** Current state. */
  present: EditSnapshot;
  past: EditSnapshot[];
  future: EditSnapshot[];
}

export const EDIT_HISTORY_LIMIT = 100;

export function emptySnapshot(label = '初始状态'): EditSnapshot {
  return { sources: new Map(), nodes: new Map(), label };
}

export function createSession(): EditSession {
  return { present: emptySnapshot(), past: [], future: [] };
}

function cloneSnapshot(snapshot: EditSnapshot): EditSnapshot {
  return {
    sources: new Map(snapshot.sources),
    nodes: new Map([...snapshot.nodes].map(([id, patch]) => [id, { ...patch }])),
    label: snapshot.label
  };
}

/** Push a new state. A no-op edit (identical overrides) is rejected so history stays clean. */
export function commit(session: EditSession, next: EditSnapshot): EditSession {
  if (sameSnapshot(session.present, next)) return session;
  const past = [...session.past, cloneSnapshot(session.present)];
  if (past.length > EDIT_HISTORY_LIMIT) past.splice(0, past.length - EDIT_HISTORY_LIMIT);
  return { present: cloneSnapshot(next), past, future: [] };
}

export function canUndo(session: EditSession): boolean {
  return session.past.length > 0;
}

export function canRedo(session: EditSession): boolean {
  return session.future.length > 0;
}

export function undo(session: EditSession): EditSession {
  const previous = session.past[session.past.length - 1];
  if (!previous) return session;
  return {
    present: cloneSnapshot(previous),
    past: session.past.slice(0, -1),
    future: [cloneSnapshot(session.present), ...session.future]
  };
}

export function redo(session: EditSession): EditSession {
  const [next, ...rest] = session.future;
  if (!next) return session;
  return {
    present: cloneSnapshot(next),
    past: [...session.past, cloneSnapshot(session.present)],
    future: rest
  };
}

export function isDirty(session: EditSession): boolean {
  return session.present.sources.size > 0 || session.present.nodes.size > 0;
}

/** Current source text for a package path, falling back to the package bytes. */
export function readSource(contents: PackageContents, session: EditSession, path: string): string {
  const override = session.present.sources.get(path);
  if (override !== undefined) return override;
  const data = contents.files.get(path);
  return data ? new TextDecoder('utf-8').decode(data) : '';
}

/** Replace one source and return the next snapshot (caller commits it). */
export function withSource(session: EditSession, path: string, source: string, label: string): EditSnapshot {
  const sources = new Map(session.present.sources);
  sources.set(path, source);
  return { sources, nodes: new Map(session.present.nodes), label };
}

/** Merge a patch into one node and return the next snapshot (caller commits it). */
export function withNodePatch(
  session: EditSession,
  nodeId: string,
  patch: NodePatch,
  label: string
): EditSnapshot {
  const nodes = new Map(session.present.nodes);
  const merged: NodePatch = { ...(nodes.get(nodeId) ?? {}), ...patch };
  // Drop fields that were explicitly reset, so the map only carries real differences.
  for (const key of Object.keys(merged) as (keyof NodePatch)[]) {
    if (merged[key] === undefined) delete merged[key];
  }
  if (Object.keys(merged).length === 0) nodes.delete(nodeId);
  else nodes.set(nodeId, merged);
  return { sources: new Map(session.present.sources), nodes, label };
}

function sameSources(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [path, value] of a) {
    if (b.get(path) !== value) return false;
  }
  return true;
}

function sameNodes(a: ReadonlyMap<string, NodePatch>, b: ReadonlyMap<string, NodePatch>): boolean {
  if (a.size !== b.size) return false;
  for (const [id, patch] of a) {
    const other = b.get(id);
    if (!other) return false;
    if (JSON.stringify(patch) !== JSON.stringify(other)) return false;
  }
  return true;
}

function sameSnapshot(a: EditSnapshot, b: EditSnapshot): boolean {
  return sameSources(a.sources, b.sources) && sameNodes(a.nodes, b.nodes);
}
