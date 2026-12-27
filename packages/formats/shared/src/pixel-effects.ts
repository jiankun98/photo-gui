// Only this bounded subset of Photoshop effects crosses the Sketch metadata
// boundary. Build fresh values instead of handing plugin JSON to a PSD writer.
function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function between(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max;
}

export function pixelEffects(value: unknown) {
  const source = record(value);
  if (!source || source.disabled || (source.scale !== undefined && source.scale !== 1)) return;
  const entries = (key: string) => {
    const list = source[key];
    if (!Array.isArray(list) || list.length > 10) return [];
    return list.map(record).filter(e => e && e.enabled !== false && e.present !== false);
  };
  function paint(item: Record<string, unknown> | undefined) {
    const color = record(item?.color);
    const opacity = item?.opacity ?? 1;
    if (!item || (item.blendMode ?? 'normal') !== 'normal' || !between(opacity, 1) ||
        !color || !between(color.r, 255) || !between(color.g, 255) || !between(color.b, 255)) return;
    return {
      present: true, enabled: true, showInDialog: true, blendMode: 'normal' as const,
      opacity, color: { r: color.r, g: color.g, b: color.b }
    };
  }
  const solidFill = entries('solidFill').flatMap(item => {
    const base = paint(item);
    return base ? [base] : [];
  });
  const stroke = entries('stroke').flatMap(item => {
    const base = paint(item);
    const size = record(item?.size);
    const position = item?.position;
    if (!base || item?.fillType !== 'color' || size?.units !== 'Pixels' || !between(size.value, 250) ||
        (position !== 'inside' && position !== 'center' && position !== 'outside')) return [];
    return [{ ...base, fillType: 'color' as const, position, size: { units: 'Pixels' as const, value: size.value } } as const];
  });
  if (!solidFill.length && !stroke.length) return;
  return { ...(solidFill.length > 0 ? { solidFill } : {}), ...(stroke.length > 0 ? { stroke } : {}) };
}
