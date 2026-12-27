import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateScene } from '@canvas-gui/core/schema';
import { createScene } from '@canvas-gui/core/scene';
import {
  COMPONENT_EXAMPLES,
  STYLE_PARAM_GROUPS,
  buildBox,
  buildGroup,
  buildNode,
  buildText,
  getComponent,
  listComponents,
  listParams,
  normalizeNode,
  textStyleDefaults
} from '@canvas-gui/widget';

describe('widget registry', () => {
  it('covers the six component types', () => {
    expect(listComponents().map((definition) => definition.type).sort()).toEqual(
      ['box', 'canvas', 'group', 'image', 'svg', 'text']
    );
  });

  it('exposes common, structural and style parameter layers', () => {
    for (const definition of listComponents()) {
      expect(definition.commonParams.length).toBeGreaterThan(0);
      expect(definition.styleParams.length).toBeGreaterThan(0);
      expect(definition.params.length).toBe(
        definition.commonParams.length + definition.structuralParams.length + definition.styleParams.length
      );
      expect(definition.params.some((param) => param.layer === 'common')).toBe(true);
      expect(definition.params.some((param) => param.layer === 'style')).toBe(true);
      expect(definition.params.every((param) => typeof param.description === 'string' && param.description.length > 0)).toBe(true);
    }
    expect(getComponent('text').structuralParams.map((param) => param.name)).toEqual(['text', 'fontAsset']);
    expect(listParams('box', 'structural')).toEqual([]);
  });

  it('catalogues the full text style surface', () => {
    const text = getComponent('text');
    const styleNames = new Set(text.styleParams.map((param) => param.name));
    for (const name of [
      'fontFamily',
      'fontSize',
      'fontWeight',
      'lineHeight',
      'letterSpacing',
      'color',
      'textShadow',
      'textDecorationLine',
      'textDecorationColor',
      'textDecorationThickness',
      'textUnderlineOffset',
      'webkitTextStrokeWidth',
      'webkitTextStrokeColor',
      'background',
      'border',
      'borderRadius',
      'boxShadow',
      'filter',
      'verticalAlign'
    ]) {
      expect(styleNames.has(name), `${name} should be catalogued`).toBe(true);
    }
    expect(STYLE_PARAM_GROUPS.length).toBeGreaterThanOrEqual(8);
  });

  it('rejects unknown component types', () => {
    expect(() => getComponent('html')).toThrowError(/Unknown component type/);
  });
});

describe('widget builders', () => {
  it('fills defaults and binds the font alias', () => {
    const node = buildText({
      id: 'hero-title',
      frame: { x: 0, y: 0, width: 100, height: 40 },
      text: '冬至',
      fontAsset: 'font-main'
    });
    expect(node.style?.fontFamily).toBe('"CG Font font-main"');
    expect(node.style?.fontSize).toBe(16);
    expect(node.style?.lineHeight).toBe(1.4);
    expect(node.style?.verticalAlign).toBe('top');
    expect(node.style?.color).toBe('#000000');
    expect(node.visible).toBe(true);
    expect(node.opacity).toBe(1);
    expect(node.classes).toEqual([]);
  });

  it('prepends the alias when a fallback stack is provided', () => {
    const node = buildText({
      id: 'hero-title',
      frame: { x: 0, y: 0, width: 100, height: 40 },
      text: '冬至',
      fontAsset: 'font-main',
      style: { fontFamily: '"Example Display", serif' }
    });
    expect(node.style?.fontFamily).toBe('"CG Font font-main", "Example Display", serif');
  });

  it('rejects style properties that duplicate structured fields', () => {
    expect(() =>
      buildBox({ id: 'panel', frame: { x: 0, y: 0, width: 10, height: 10 }, style: { position: 'absolute' } })
    ).toThrowError(/not allowed/);
    expect(() =>
      buildBox({ id: 'panel', frame: { x: 0, y: 0, width: 10, height: 10 }, style: { color: 'red; background: red' } })
    ).toThrowError(/unsafe/);
  });

  it('rejects verticalAlign on non-text nodes', () => {
    expect(() =>
      buildBox({ id: 'panel', frame: { x: 0, y: 0, width: 10, height: 10 }, style: { verticalAlign: 'center' } })
    ).toThrowError(/only available on text nodes/);
  });

  it('produces nodes that pass core schema validation', () => {
    const scene = createScene({ canvas: { width: 200, height: 200 } });
    scene.assets = {
      fonts: [
        {
          id: 'font-main',
          path: 'assets/fonts/main.woff2',
          mime: 'font/woff2',
          sha256: '0'.repeat(64),
          family: 'Example',
          weight: 400,
          style: 'normal',
          license: 'user-supplied',
          source: 'internal'
        }
      ],
      images: []
    };
    scene.root.children = [
      buildGroup({ id: 'hero-group', frame: { x: 0, y: 0, width: 200, height: 200 }, children: [] }),
      buildBox({ id: 'panel', frame: { x: 0, y: 0, width: 100, height: 100 }, classes: ['panel', 'panel'] }),
      buildText({
        id: 'title',
        frame: { x: 0, y: 0, width: 100, height: 40 },
        text: '冬至',
        fontAsset: 'font-main',
        style: { fontSize: 48, textDecorationLine: 'underline line-through', verticalAlign: 'center' }
      }),
      buildNode('canvas', {
        id: 'texture',
        frame: { x: 0, y: 0, width: 100, height: 100 },
        source: { path: 'nodes/texture.js', sha256: '0'.repeat(64) },
        seed: 42
      })
    ];
    const result = validateScene(scene);
    expect(result.errors).toEqual([]);
    expect(scene.root.children[1]?.classes).toEqual(['panel']);
  });

  it('normalizes imported nodes without changing ids', () => {
    const node = normalizeNode({
      id: 'title',
      type: 'text',
      frame: { x: 1, y: 2, width: 3, height: 4 },
      text: 'x',
      fontAsset: 'font-main'
    });
    expect(node.id).toBe('title');
    expect(node.style?.fontFamily).toBe('"CG Font font-main"');
  });

  it('ships examples for every component', () => {
    expect(COMPONENT_EXAMPLES.map((example) => example.type).sort()).toEqual(
      ['box', 'canvas', 'group', 'image', 'svg', 'text']
    );
    expect(textStyleDefaults('font-main').fontFamily).toBe('"CG Font font-main"');
  });
});

describe('widget boundaries', () => {
  it('does not import Node built-ins, the filesystem or a renderer', () => {
    const root = path.resolve(process.cwd(), 'packages/widget/src');
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir)) {
        const full = path.join(dir, entry);
        if (statSync(full).isDirectory()) walk(full);
        else if (full.endsWith('.ts')) files.push(full);
      }
    };
    walk(root);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      expect(source, `${file} must not import node built-ins`).not.toMatch(/from\s+['"]node:/);
      expect(source, `${file} must not import core scene/compiler/renderer`).not.toMatch(
        /@canvas-gui\/core\/(scene|compile|render|package)/
      );
      expect(source, `${file} must not use the filesystem`).not.toMatch(/\bfs\.(read|write)/);
    }
  });
});
