import { describe, expect, it } from 'vitest';
import { compileScene } from '@canvas-gui/core/compile';
import { createScene } from '@canvas-gui/core/scene';
import type { Scene } from '@canvas-gui/core/schema';

function scene(): Scene {
  const base = createScene({
    canvas: { width: 400, height: 300, background: '#f5f1e8' },
    tokens: { '--cg-color-ink': '#1d1a16' }
  });
  base.assets = {
    fonts: [
      {
        id: 'font-main',
        path: 'assets/fonts/main.woff2',
        mime: 'font/woff2',
        sha256: '0'.repeat(64),
        family: 'Example Display',
        weight: 400,
        style: 'normal',
        license: 'user-supplied',
        source: 'internal'
      }
    ],
    images: [
      {
        id: 'bg-main',
        path: 'assets/images/bg.png',
        mime: 'image/png',
        sha256: '0'.repeat(64),
        width: 400,
        height: 300,
        license: 'user-supplied',
        source: 'internal'
      }
    ]
  };
  base.styles = [{ id: 'main-style', source: { path: 'nodes/main.css', sha256: '0'.repeat(64) } }];
  base.root.children = [
    {
      id: 'background',
      type: 'image',
      frame: { x: 0, y: 0, width: 400, height: 300 },
      asset: 'bg-main',
      fit: 'cover'
    },
    {
      id: 'hero-title',
      type: 'text',
      frame: { x: 20, y: 40, width: 300, height: 120 },
      text: '冬至',
      fontAsset: 'font-main',
      style: {
        fontSize: 180,
        color: '#1d1a16',
        textDecorationLine: 'underline',
        verticalAlign: 'center'
      }
    },
    {
      id: 'info-panel',
      type: 'box',
      classes: ['panel'],
      frame: { x: 20, y: 200, width: 360, height: 80 },
      clip: { type: 'rect', radius: 16 },
      style: { backgroundImage: 'url(assets/images/bg.png)' }
    }
  ];
  return base;
}

const sources = new Map<string, string>([
  ['nodes/main.css', '[data-cg-id="info-panel"] { border: 1px solid #1d1a16; }'],
  ['nodes/ornament.svg', '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>']
]);

const assets = {
  getSource: (path: string) => sources.get(path),
  getAsset: (path: string) =>
    path === 'assets/images/bg.png'
      ? { mime: 'image/png', base64: 'AAAA' }
      : path === 'assets/fonts/main.woff2'
        ? { mime: 'font/woff2', base64: 'BBBB' }
        : undefined
};

describe('compiler', () => {
  it('emits generated rules instead of inline styles', () => {
    const { html } = compileScene(scene(), assets, { assetMode: 'url' });
    expect(html).not.toMatch(/<div[^>]*\sstyle="/);
    expect(html).toContain('[data-cg-id="hero-title"]');
    expect(html).toContain('font-size:180px');
  });

  it('keeps the ADR 0009 cascade order', () => {
    const { html } = compileScene(scene(), assets, { assetMode: 'url' });
    const order = ['data-cg-layer="tokens"', 'data-cg-layer="base"', 'data-cg-layer="generated"', 'data-cg-stylesheet="main-style"', 'data-cg-layer="clip"'];
    let last = -1;
    for (const marker of order) {
      const index = html.indexOf(marker);
      expect(index, `${marker} should be present`).toBeGreaterThan(-1);
      expect(index, `${marker} should come after the previous layer`).toBeGreaterThan(last);
      last = index;
    }
  });

  it('guarantees clip semantics after scene CSS', () => {
    const { html } = compileScene(scene(), assets, { assetMode: 'url' });
    const clipLayer = html.slice(html.indexOf('data-cg-layer="clip"'));
    expect(clipLayer).toContain('[data-cg-id="info-panel"][data-cg-clip]');
    expect(clipLayer).toContain('overflow:hidden');
    expect(clipLayer).toContain('border-radius:16px');
  });

  it('prepends the bound font alias and never emits native vertical-align', () => {
    const { html } = compileScene(scene(), assets, { assetMode: 'url' });
    expect(html).toContain('"CG Font font-main"');
    expect(html).toContain("font-family:'CG Font font-main'");
    expect(html).not.toContain('vertical-align:');
    expect(html).toContain('align-items:center');
  });

  it('rewrites package url() for standalone HTML', () => {
    const inline = compileScene(scene(), assets, { assetMode: 'inline' }).html;
    expect(inline).toContain('url("data:image/png;base64,AAAA")');
    const url = compileScene(scene(), assets, { assetMode: 'url' }).html;
    expect(url).toContain('url("assets/images/bg.png")');
  });

  it('skips invisible nodes and never emits an html node type', () => {
    const target = scene();
    target.root.children.push({
      id: 'hidden',
      type: 'box',
      visible: false,
      frame: { x: 0, y: 0, width: 10, height: 10 }
    });
    const { html } = compileScene(target, assets, { assetMode: 'url' });
    expect(html).not.toContain('data-cg-id="hidden"');
    expect(html).not.toContain('data-cg-type="html"');
  });
});
