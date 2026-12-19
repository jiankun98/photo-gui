/** Node id rules: stable, unique, ASCII. */

const ID_PATTERN = /^[A-Za-z0-9_-]+$/;

export function isValidNodeId(id: string): boolean {
  return ID_PATTERN.test(id);
}

let counter = 0;

/** Deterministic-ish fallback id generator; agents should prefer semantic ids. */
export function generateNodeId(prefix: string): string {
  counter += 1;
  return `${prefix}-${counter.toString(36)}`;
}

export function resetNodeIdCounter(): void {
  counter = 0;
}
