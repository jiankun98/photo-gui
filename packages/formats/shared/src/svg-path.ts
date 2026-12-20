interface Point { x: number; y: number }

/** Convert SVG path commands to absolute M/L/C/Z for native Bezier layers. */
export function normalizeSvgPath(data: string): string | undefined {
  const pattern = /[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g;
  const tokens: string[] = [];
  let end = 0;
  for (const match of data.matchAll(pattern)) {
    if (!/^[\s,]*$/.test(data.slice(end, match.index))) return undefined;
    tokens.push(match[0]);
    end = match.index! + match[0].length;
  }
  if (!/^[\s,]*$/.test(data.slice(end))) return undefined;
  const output: string[] = [];
  const write = (command: string, ...values: number[]): void => {
    output.push(command, ...values.map((value) => String(Number(value.toFixed(8)))));
  };
  let current: Point = { x: 0, y: 0 }, start = current;
  let cubic: Point | undefined, quadratic: Point | undefined;
  let index = 0, command = '', hasMove = false;
  const isCommand = (token: string | undefined): boolean => Boolean(token && /^[a-zA-Z]$/.test(token));
  const number = (): number | undefined => {
    if (index >= tokens.length || isCommand(tokens[index])) return undefined;
    const value = Number(tokens[index++]);
    return Number.isFinite(value) ? value : undefined;
  };
  while (index < tokens.length) {
    if (isCommand(tokens[index])) command = tokens[index++]!;
    else if (!command) return undefined;
    const upper = command.toUpperCase(), relative = command !== upper;
    if (!hasMove && upper !== 'M') return undefined;
    if (upper === 'Z') {
      write('Z'); current = start; cubic = quadratic = undefined; command = ''; continue;
    }
    const arity: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7 };
    const count = arity[upper];
    if (!count) return undefined;
    const values: number[] = [];
    for (let n = 0; n < count; n += 1) {
      const value = number();
      if (value === undefined) return undefined;
      values.push(value);
    }
    const point = (offset: number): Point => ({ x: values[offset]! + (relative ? current.x : 0),
      y: values[offset + 1]! + (relative ? current.y : 0) });
    let nextCubic: Point | undefined, nextQuadratic: Point | undefined;
    let destination = current;
    if (upper === 'M' || upper === 'L') {
      destination = point(0); write(upper, destination.x, destination.y);
      if (upper === 'M') { start = destination; hasMove = true; command = relative ? 'l' : 'L'; }
    } else if (upper === 'H' || upper === 'V') {
      destination = upper === 'H' ? { x: values[0]! + (relative ? current.x : 0), y: current.y } :
        { x: current.x, y: values[0]! + (relative ? current.y : 0) };
      write('L', destination.x, destination.y);
    } else if (upper === 'C' || upper === 'S') {
      const first = upper === 'C' ? point(0) : cubic ? { x: 2 * current.x - cubic.x, y: 2 * current.y - cubic.y } : current;
      const second = point(upper === 'C' ? 2 : 0);
      destination = point(upper === 'C' ? 4 : 2); nextCubic = second;
      write('C', first.x, first.y, second.x, second.y, destination.x, destination.y);
    } else if (upper === 'Q' || upper === 'T') {
      const control = upper === 'Q' ? point(0) : quadratic ? { x: 2 * current.x - quadratic.x, y: 2 * current.y - quadratic.y } : current;
      destination = point(upper === 'Q' ? 2 : 0); nextQuadratic = control;
      write('C', current.x + (control.x - current.x) * 2 / 3, current.y + (control.y - current.y) * 2 / 3,
        destination.x + (control.x - destination.x) * 2 / 3, destination.y + (control.y - destination.y) * 2 / 3,
        destination.x, destination.y);
    } else if (upper === 'A') {
      if (![0, 1].includes(values[3]!) || ![0, 1].includes(values[4]!)) return undefined;
      destination = point(5);
      const curves = arcCurves(current, destination, values[0]!, values[1]!, values[2]!, Boolean(values[3]), Boolean(values[4]));
      if (curves === undefined) return undefined;
      if (curves === null) write('L', destination.x, destination.y);
      else for (const curve of curves) write('C', ...curve);
    }
    current = destination; cubic = nextCubic; quadratic = nextQuadratic;
  }
  return hasMove ? output.join(' ') : undefined;
}

function arcCurves(start: Point, end: Point, rx: number, ry: number, degrees: number, large: boolean, sweep: boolean): number[][] | null | undefined {
  rx = Math.abs(rx); ry = Math.abs(ry);
  if (start.x === end.x && start.y === end.y) return [];
  if (!rx || !ry) return null;
  const phi = degrees * Math.PI / 180, cos = Math.cos(phi), sin = Math.sin(phi);
  const dx = (start.x - end.x) / 2, dy = (start.y - end.y) / 2;
  const x = cos * dx + sin * dy, y = -sin * dx + cos * dy;
  const scale = x * x / (rx * rx) + y * y / (ry * ry);
  if (scale > 1) { rx *= Math.sqrt(scale); ry *= Math.sqrt(scale); }
  const denominator = rx * rx * y * y + ry * ry * x * x;
  const factor = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0,
    (rx * rx * ry * ry - denominator) / denominator));
  const cx = factor * rx * y / ry, cy = -factor * ry * x / rx;
  const center = { x: cos * cx - sin * cy + (start.x + end.x) / 2, y: sin * cx + cos * cy + (start.y + end.y) / 2 };
  const angle = (ux: number, uy: number, vx: number, vy: number): number => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const ux = (x - cx) / rx, uy = (y - cy) / ry, vx = (-x - cx) / rx, vy = (-y - cy) / ry;
  let theta = Math.atan2(uy, ux), delta = angle(ux, uy, vx, vy);
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  if (sweep && delta < 0) delta += 2 * Math.PI;
  if (!Number.isFinite(delta)) return undefined;
  const segments = Math.ceil(Math.abs(delta) / (Math.PI / 2)) || 1, step = delta / segments;
  const map = (px: number, py: number): Point => ({ x: center.x + cos * rx * px - sin * ry * py,
    y: center.y + sin * rx * px + cos * ry * py });
  const curves: number[][] = [];
  for (let i = 0; i < segments; i += 1) {
    const next = theta + step, k = 4 / 3 * Math.tan(step / 4);
    const a = map(Math.cos(theta) - k * Math.sin(theta), Math.sin(theta) + k * Math.cos(theta));
    const b = map(Math.cos(next) + k * Math.sin(next), Math.sin(next) - k * Math.cos(next));
    const finish = map(Math.cos(next), Math.sin(next));
    curves.push([a.x, a.y, b.x, b.y, finish.x, finish.y]);
    theta = next;
  }
  return curves;
}
