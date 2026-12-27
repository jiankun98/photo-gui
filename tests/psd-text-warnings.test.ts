import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { resolveFontAssetForStyle, resolveLineHeightPx } from '../packages/formats/psd/src/font-resolve';
import { readPointFont } from '../packages/formats/psd/src/point-font';
import { createSystemFontResolver } from '../packages/agent/src/cli/system-fonts';

describe('PSD text warning fixes', () => {
  it('resolves font assets by PostScript name, id, family and closest weight', () => {
    const fonts = [
      { id: 'r', family: 'Demo', postScriptName: 'Demo-Regular', weight: 400 },
      { id: 'b', family: 'Demo', postScriptName: 'Demo-Bold', weight: 700 }
    ] as never[];
    expect(resolveFontAssetForStyle({ fontFamily: 'Demo', fontWeight: 650 }, fonts)).toMatchObject({ id: 'b' });
    expect(resolveFontAssetForStyle({ fontFamily: 'Demo-Bold' }, fonts)).toMatchObject({ id: 'b' });
    expect(resolveFontAssetForStyle({ fontFamily: 'r' }, fonts)).toMatchObject({ id: 'r' });
  });

  it('parses CSS-like line heights safely', () => {
    expect(resolveLineHeightPx('125%', 16)).toBeCloseTo(20);
    expect(resolveLineHeightPx('1.25', 16)).toBeCloseTo(20);
    expect(resolveLineHeightPx('28px', 16)).toBe(28);
    expect(resolveLineHeightPx(0, 16)).toBeUndefined();
    expect(resolveLineHeightPx('999999', 16)).toBeUndefined();
  });

  it.skipIf(process.platform !== 'win32' || !fs.existsSync('C:/Windows/Fonts/arialbd.ttf'))(
    'finds installed Arial weight 700 via system font resolver on Windows', async () => {
      const resolve = createSystemFontResolver();
      const byPs = await resolve({ family: 'Arial', weight: 700, postScriptName: 'Arial-BoldMT' });
      expect(byPs).toBeDefined();
      expect(readPointFont(byPs!).name).toBe('Arial-BoldMT');
      const byFamily = await resolve({ family: 'Arial', weight: 700 });
      expect(readPointFont(byFamily!).name).toBe('Arial-BoldMT');
    });
});
