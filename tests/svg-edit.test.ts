import { describe, expect, it } from 'vitest';
import {
  SVG_EDITABLE_ATTRIBUTES,
  findSvgElement,
  isSafeEditableValue,
  locateSvgElements,
  readLeadingTranslate,
  readSvgAttribute,
  removeSvgAttribute,
  setSvgAttribute,
  setSvgItemId,
  translateSvgElement
} from '@canvas-gui/core/schema';
import { scanSvgMovableItems } from '@canvas-gui/core/schema';

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="200" height="200">
  <!-- a comment with <g data-cg-item="ghost"> inside -->
  <defs>
    <linearGradient id="g1"><stop offset="0" stop-color="#fff"/></linearGradient>
  </defs>
  <rect x="0" y="0" width="200" height="200" fill="#06101F"/>
  <g data-cg-item="tree" data-cg-kind="tree">
    <polygon points="100,20 140,120 60,120" fill="#1c5643"/>
  </g>
  <g transform="translate(20,40)">
    <g data-cg-item="sock-1" data-cg-kind="sock" opacity="0.8" fill="#b5432f">
      <path d="M 0 0 L 20 0 L 20 30 L 0 30 Z"/>
    </g>
  </g>
  <circle cx="180" cy="20" r="6" fill="#fff"/>
</svg>`;

/** Byte ranges that differ between two strings, as [start, end) pairs. */
function changedRanges(before: string, after: string): { start: number; end: number }[] {
  let prefix = 0;
  const max = Math.min(before.length, after.length);
  while (prefix < max && before[prefix] === after[prefix]) prefix += 1;

  let suffix = 0;
  while (
    suffix < max - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  return [{ start: prefix, end: after.length - suffix }];
}

describe('locateSvgElements', () => {
  const elements = locateSvgElements(SVG);

  it('uses the same structural paths as scanSvgMovableItems', () => {
    const scan = scanSvgMovableItems(SVG, 'nodes/scene.svg');
    for (const item of scan.items) {
      expect(elements.some((element) => element.path === item.path)).toBe(true);
    }
    expect(elements[0]?.path).toBe('svg');
  });

  it('skips comments, CDATA, processing instructions and doctypes', () => {
    const tricky = `<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG" "http://x/a.dtd">
<svg xmlns="http://www.w3.org/2000/svg"><style><![CDATA[ .a { fill: red } ]]></style><rect width="1" height="1"/></svg>`;
    const found = locateSvgElements(tricky);
    expect(found.map((element) => element.tag)).toEqual(['svg', 'style', 'rect']);
  });

  it('keeps `>` inside quoted attribute values out of the tag scan', () => {
    const source = `<svg xmlns="http://www.w3.org/2000/svg"><title>a > b</title><rect data-note="x > y" width="1" height="1"/></svg>`;
    const rect = findSvgElement(source, 'svg>rect[1]');
    expect(rect).toBeDefined();
    expect(readSvgAttribute(source, rect!, 'data-note')).toBe('x > y');
  });

  it('records attribute byte ranges that slice back to the source', () => {
    for (const element of elements) {
      for (const attribute of element.attributes) {
        const raw = SVG.slice(attribute.start, attribute.end);
        const value = SVG.slice(attribute.valueStart, attribute.valueEnd);
        expect(raw.startsWith(attribute.name)).toBe(true);
        expect(raw.includes(value)).toBe(true);
        if (attribute.quote !== '') {
          expect(SVG[attribute.valueStart - 1]).toBe(attribute.quote);
          expect(SVG[attribute.valueEnd]).toBe(attribute.quote);
          expect(raw.endsWith(attribute.quote)).toBe(true);
        }
        // The whole attribute range must be inside the element's start tag.
        expect(attribute.start).toBeGreaterThanOrEqual(element.startTagStart);
        expect(attribute.end).toBeLessThanOrEqual(element.startTagEnd);
      }
    }
  });

  it('marks self-closing elements', () => {
    expect(findSvgElement(SVG, 'svg>circle[1]')?.selfClosing).toBe(true);
    expect(findSvgElement(SVG, 'svg>g[1]')?.selfClosing).toBe(false);
  });
});

describe('setSvgAttribute / removeSvgAttribute / readSvgAttribute', () => {
  it('patches only the value bytes', () => {
    const element = findSvgElement(SVG, 'svg>g[2]>g[1]')!;
    const next = setSvgAttribute(SVG, element, 'opacity', '0.25');
    const [range] = changedRanges(SVG, next)!;
    expect(range.start).toBeGreaterThanOrEqual(element.attributes.find((a) => a.name === 'opacity')!.valueStart);
    expect(next).toContain('opacity="0.25"');
    expect(next.length).toBe(SVG.length - '0.8'.length + '0.25'.length);
  });

  it('inserts a new attribute before the closing bracket', () => {
    const element = findSvgElement(SVG, 'svg>circle[1]')!;
    const next = setSvgAttribute(SVG, element, 'data-cg-item', 'moon');
    expect(next).toContain('<circle cx="180" cy="20" r="6" fill="#fff" data-cg-item="moon"/>');
  });

  it('escapes values so markup can never leak in', () => {
    const element = findSvgElement(SVG, 'svg>circle[1]')!;
    const next = setSvgAttribute(SVG, element, 'fill', '"><script/>');
    expect(next).not.toContain('<script');
    expect(next).toContain('&quot;&gt;&lt;script/&gt;');
  });

  it('removes an attribute together with its leading whitespace', () => {
    const element = findSvgElement(SVG, 'svg>g[2]>g[1]')!;
    const next = removeSvgAttribute(SVG, element, 'opacity');
    expect(next).not.toContain('opacity=');
    expect(next).toContain('fill="#b5432f"');
    expect(next.length).toBe(SVG.length - ' opacity="0.8"'.length);
  });

  it('is a no-op when removing a missing attribute', () => {
    const element = findSvgElement(SVG, 'svg>circle[1]')!;
    expect(removeSvgAttribute(SVG, element, 'stroke')).toBe(SVG);
  });

  it('returns undefined for a missing attribute', () => {
    const element = findSvgElement(SVG, 'svg>circle[1]')!;
    expect(readSvgAttribute(SVG, element, 'stroke')).toBeUndefined();
    expect(readSvgAttribute(SVG, element, 'fill')).toBe('#fff');
  });
});

describe('readLeadingTranslate', () => {
  it('reads translate with one or two numbers', () => {
    expect(readLeadingTranslate('translate(10,20)')).toEqual({ x: 10, y: 20 });
    expect(readLeadingTranslate('translate(5)')).toEqual({ x: 5, y: 0 });
    expect(readLeadingTranslate('translate( -3.5 , 4 )')).toEqual({ x: -3.5, y: 4 });
  });

  it('returns null when there is no leading translate', () => {
    expect(readLeadingTranslate('scale(2) translate(3,4)')).toBeNull();
    expect(readLeadingTranslate(null)).toBeNull();
    expect(readLeadingTranslate('')).toBeNull();
  });
});

describe('translateSvgElement', () => {
  it('merges into an existing leading translate and keeps the rest of the chain', () => {
    const source = `<svg xmlns="http://www.w3.org/2000/svg"><g transform="translate(10,20) scale(2) rotate(30)"/></svg>`;
    const element = findSvgElement(source, 'svg>g[1]')!;
    const next = translateSvgElement(source, element, 5, -4);
    expect(next).toContain('transform="translate(15,16) scale(2) rotate(30)"');
  });

  it('prepends a translate when the element has another transform first', () => {
    const source = `<svg xmlns="http://www.w3.org/2000/svg"><g transform="scale(2)"/></svg>`;
    const element = findSvgElement(source, 'svg>g[1]')!;
    const next = translateSvgElement(source, element, 7, 0);
    expect(next).toContain('transform="translate(7,0) scale(2)"');
  });

  it('creates a transform attribute when the element has none', () => {
    const source = `<svg xmlns="http://www.w3.org/2000/svg"><g data-cg-item="tree"/></svg>`;
    const element = findSvgElement(source, 'svg>g[1]')!;
    const next = translateSvgElement(source, element, -2.5, 3);
    expect(next).toContain('transform="translate(-2.5,3)"');
  });

  it('is a no-op for a zero or non-finite offset', () => {
    const element = findSvgElement(SVG, 'svg>g[1]')!;
    expect(translateSvgElement(SVG, element, 0, 0)).toBe(SVG);
    expect(translateSvgElement(SVG, element, Number.NaN, 1)).toBe(SVG);
    expect(translateSvgElement(SVG, element, 1, Number.POSITIVE_INFINITY)).toBe(SVG);
  });

  it('accumulates across repeated calls', () => {
    const element = findSvgElement(SVG, 'svg>g[2]>g[1]')!;
    let next = translateSvgElement(SVG, element, 10, 10);
    next = translateSvgElement(next, findSvgElement(next, 'svg>g[2]>g[1]')!, 5, -10);
    expect(readSvgAttribute(next, findSvgElement(next, 'svg>g[2]>g[1]')!, 'transform')).toBe('translate(15,0)');
  });
});

describe('setSvgItemId', () => {
  it('turns a background element into a movable item and re-scan sees it', () => {
    const element = findSvgElement(SVG, 'svg>circle[1]')!;
    const next = setSvgItemId(SVG, element, 'moon');
    const scan = scanSvgMovableItems(next, 'nodes/scene.svg');
    expect(scan.items.map((item) => item.id)).toEqual(['tree', 'sock-1', 'moon']);
    expect(scan.errors).toEqual([]);
  });
});

describe('isSafeEditableValue', () => {
  it('accepts plain opacity values in range', () => {
    for (const value of ['0', '1', '0.5', '.25', '1.0']) {
      expect(isSafeEditableValue('opacity', value)).toBe(true);
    }
  });

  it('rejects out-of-range or non-numeric opacity', () => {
    for (const value of ['1.5', '-0.1', '50%', 'auto', '']) {
      expect(isSafeEditableValue('opacity', value)).toBe(false);
    }
  });

  it('accepts plain colour literals for fill / stroke', () => {
    for (const value of ['#fff', '#ffffff', '#ffffffff', 'rgb(1,2,3)', 'rgba(1,2,3,0.5)', 'hsl(0 0% 0%)', 'red', 'none']) {
      expect(isSafeEditableValue('fill', value)).toBe(true);
      expect(isSafeEditableValue('stroke', value)).toBe(true);
    }
  });

  it('rejects references and markup so gradients are never silently clobbered', () => {
    for (const value of ['url(#g1)', 'URL(#g1)', 'red" onload="x', 'red/><script', 'red;x', 'a{b}', 'red&amp;']) {
      expect(isSafeEditableValue('fill', value)).toBe(false);
    }
  });

  it('accepts a transform chain and rejects free-form text', () => {
    expect(isSafeEditableValue('transform', 'translate(1,2)')).toBe(true);
    expect(isSafeEditableValue('transform', 'translate(1,2) scale(2)')).toBe(true);
    expect(isSafeEditableValue('transform', 'translate(1,2) scale(2) rotate(30)')).toBe(true);
    expect(isSafeEditableValue('transform', 'expression(alert(1))')).toBe(false);
    expect(isSafeEditableValue('transform', '1 2 3')).toBe(false);
  });

  it('covers exactly the documented editable attributes', () => {
    expect([...SVG_EDITABLE_ATTRIBUTES]).toEqual(['transform', 'opacity', 'fill', 'stroke']);
  });
});

describe('edit round-trip', () => {
  it('keeps the document valid and re-scannable after a full edit pass', () => {
    let source = SVG;
    source = translateSvgElement(source, findSvgElement(source, 'svg>g[1]')!, 12, -8);
    source = setSvgAttribute(source, findSvgElement(source, 'svg>g[2]>g[1]')!, 'opacity', '0.4');
    source = setSvgAttribute(source, findSvgElement(source, 'svg>g[2]>g[1]')!, 'fill', '#204a3c');
    source = setSvgItemId(source, findSvgElement(source, 'svg>circle[1]')!, 'moon');

    const scan = scanSvgMovableItems(source, 'nodes/scene.svg');
    expect(scan.errors).toEqual([]);
    expect(scan.items.map((item) => item.id)).toEqual(['tree', 'sock-1', 'moon']);

    const tree = scan.items.find((item) => item.id === 'tree')!;
    // 原 bbox 60,20 · 80×100，整体平移 (12,-8)
    expect(tree.bbox).toEqual({ x: 72, y: 12, width: 80, height: 100 });

    const sock = scan.items.find((item) => item.id === 'sock-1')!;
    expect(sock.opacity).toBe('0.4');
    expect(sock.fill).toBe('#204a3c');
  });
});
