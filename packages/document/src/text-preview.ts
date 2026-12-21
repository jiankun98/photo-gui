import { sha256OfText } from '@canvas-gui/core/schema';
import type { UddFrame, UddTextRun } from './types.js';

/** Identifies the text and layout for which a bitmap preview was rendered. */
export function textPreviewSignature(runs: UddTextRun[], frame: UddFrame, rotation = 0): string {
  return sha256OfText(JSON.stringify({ runs, frame, ...(rotation ? { rotation } : {}) }));
}
