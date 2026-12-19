/** Deterministic JSON serialization: object keys sorted, arrays preserved. */

export function stableStringify(value: unknown, indent = 2): string {
  return `${render(value, indent, 0)}\n`;
}

function render(value: unknown, indent: number, depth: number): string {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'number') {
    if (!Number.isFinite(value as number)) throw new TypeError('Cannot serialize a non-finite number');
    return JSON.stringify(value);
  }
  if (type === 'boolean' || type === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    const pad = ' '.repeat(indent * (depth + 1));
    const closePad = ' '.repeat(indent * depth);
    const items = value.map((item) => `${pad}${render(item, indent, depth + 1)}`);
    return `[\n${items.join(',\n')}\n${closePad}]`;
  }
  if (type === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    if (keys.length === 0) return '{}';
    const pad = ' '.repeat(indent * (depth + 1));
    const closePad = ' '.repeat(indent * depth);
    const items = keys.map((key) => `${pad}${JSON.stringify(key)}: ${render(record[key], indent, depth + 1)}`);
    return `{\n${items.join(',\n')}\n${closePad}}`;
  }
  throw new TypeError(`Cannot serialize a value of type ${type}`);
}
