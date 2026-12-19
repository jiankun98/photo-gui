import { LIMITS, PACKAGE_ALLOWED_EXTENSIONS } from './limits.js';

export interface PathCheck {
  ok: boolean;
  reason?: string;
}

/** Relative POSIX path, no traversal, no absolute, no backslash, bounded length. */
export function checkRelativePath(path: string): PathCheck {
  if (typeof path !== 'string' || path.length === 0) return { ok: false, reason: 'path is empty' };
  if (path.length > LIMITS.maxPathLength) return { ok: false, reason: 'path is too long' };
  if (path.includes('\\')) return { ok: false, reason: 'path contains a backslash' };
  if (path.startsWith('/')) return { ok: false, reason: 'path is absolute' };
  if (/^[a-zA-Z]:/.test(path)) return { ok: false, reason: 'path is absolute' };
  const segments = path.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return { ok: false, reason: 'path contains an empty or traversing segment' };
  }
  return { ok: true };
}

export function isSafeRelativePath(path: string): boolean {
  return checkRelativePath(path).ok;
}

export function hasAllowedExtension(path: string): boolean {
  const dot = path.lastIndexOf('.');
  if (dot < 0) return false;
  return (PACKAGE_ALLOWED_EXTENSIONS as readonly string[]).includes(path.slice(dot).toLowerCase());
}

/** Source files must live under `nodes/` and must never be HTML. */
export function checkSourcePath(path: string, expectedExtension: '.css' | '.svg' | '.js'): PathCheck {
  const base = checkRelativePath(path);
  if (!base.ok) return base;
  if (!path.startsWith('nodes/')) return { ok: false, reason: 'source must live under nodes/' };
  if (path.toLowerCase().endsWith('.html')) return { ok: false, reason: 'HTML sources are not allowed' };
  if (!path.endsWith(expectedExtension)) {
    return { ok: false, reason: `source must end with ${expectedExtension}` };
  }
  return { ok: true };
}

export function isNodesHtmlPath(path: string): boolean {
  return path.toLowerCase().startsWith('nodes/') && path.toLowerCase().endsWith('.html');
}
