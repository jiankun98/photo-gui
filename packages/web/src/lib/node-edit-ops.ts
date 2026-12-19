/**
 * Node-level edit operations.
 *
 * A patch is applied to a cloned scene and the whole scene is re-validated before the
 * patch is accepted. Anything that would produce an invalid scene is rejected and the
 * caller keeps the previous state.
 */

import type { PackageContents } from '@canvas-gui/core/package/browser';
import { validateScene, type CgErrorShape, type Frame } from '@canvas-gui/core/schema';
import { applySession, sourceMapOf } from './export-package';
import { withNodePatch, type EditSession, type NodePatch } from './edit-session';

export interface NodeEditOutcome {
  ok: boolean;
  /** The next snapshot; `undefined` when the edit was rejected. */
  snapshot?: ReturnType<typeof withNodePatch>;
  errors: CgErrorShape[];
  warnings: CgErrorShape[];
}

function reject(code: string, message: string): NodeEditOutcome {
  return {
    ok: false,
    errors: [{ code, message, stage: 'viewer.edit' }],
    warnings: []
  };
}

function commitPatch(
  contents: PackageContents,
  session: EditSession,
  nodeId: string,
  patch: NodePatch,
  label: string
): NodeEditOutcome {
  const snapshot = withNodePatch(session, nodeId, patch, label);
  const nextSession = { ...session, present: snapshot };
  const applied = applySession(contents, nextSession);
  const validation = validateScene(applied.scene, { sources: sourceMapOf(applied) });
  if (!validation.ok) {
    return { ok: false, errors: validation.errors, warnings: validation.warnings };
  }
  return { ok: true, snapshot, errors: [], warnings: validation.warnings };
}

/** Move / resize a node. */
export function setNodeFrame(
  contents: PackageContents,
  session: EditSession,
  nodeId: string,
  frame: Frame
): NodeEditOutcome {
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    if (!Number.isFinite(frame[key])) return reject('EDIT_FRAME_INVALID', `frame.${key} 必须是有限数值`);
  }
  if (frame.width < 0 || frame.height < 0) {
    return reject('EDIT_FRAME_INVALID', '宽高不能为负');
  }
  return commitPatch(contents, session, nodeId, { frame: { ...frame } }, `${nodeId} 几何`);
}

/** Set the structured `opacity`; `null` removes it. */
export function setNodeOpacity(
  contents: PackageContents,
  session: EditSession,
  nodeId: string,
  opacity: number | null
): NodeEditOutcome {
  if (opacity !== null && (!Number.isFinite(opacity) || opacity < 0 || opacity > 1)) {
    return reject('EDIT_OPACITY_INVALID', 'opacity 必须在 0..1 之间');
  }
  return commitPatch(contents, session, nodeId, { opacity }, `${nodeId} 透明度`);
}

/** Set `style.backgroundColor` or `style.color`; `null` removes the declaration. */
export function setNodeColor(
  contents: PackageContents,
  session: EditSession,
  nodeId: string,
  key: 'backgroundColor' | 'color',
  value: string | null
): NodeEditOutcome {
  if (value !== null && value.trim() === '') {
    return reject('EDIT_COLOR_INVALID', '颜色不能为空字符串，清除请用「恢复默认」');
  }
  return commitPatch(
    contents,
    session,
    nodeId,
    key === 'backgroundColor' ? { backgroundColor: value } : { color: value },
    `${nodeId} ${key}`
  );
}
