// Compare flattened Photoshop previews in a common space and inspect native data separately.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { readPsd } from 'ag-psd';
import { inspectPsdTextLayout } from '../packages/formats/psd/dist/index.js';
const { PNG } = createRequire(new URL('../packages/core/package.json', import.meta.url))('pngjs');

export function precisionChecks(root, report) {
  function live(name) {
    const r = JSON.parse(readFileSync(join(root, name), 'utf8'));
    assert.ok(!r.error, r.error);
    report.version ??= r.version;
    assert.equal(r.version, report.version);
    for (const state of [r.open, r.edited, r.reopen].filter(Boolean)) {
      assert.equal(state.warnings, 0, name);
      for (const key of ['bits', 'w', 'h', 'mode', 'layerCount', 'textCount']) assert.equal(state[key], r.open[key], key);
    }
    assert.deepEqual(r.reopen.texts, (r.edited ?? r.open).texts);
    return r;
  }
  function compare(a, b, include) {
    const src = PNG.sync.read(readFileSync(join(root, a)));
    const dst = PNG.sync.read(readFileSync(join(root, b)));
    assert.deepEqual([src.width, src.height], [dst.width, dst.height]);
    let pixels = 0, changed = 0, max = 0, sum = 0, over4 = 0;
    for (let i = 0; i < src.data.length; i += 4) {
      if (include && !include(i / 4)) continue;
      pixels++;
      assert.equal(src.data[i + 3], dst.data[i + 3]);
      const dr = Math.abs(src.data[i] - dst.data[i]);
      const dg = Math.abs(src.data[i+1] - dst.data[i+1]);
      const db = Math.abs(src.data[i+2] - dst.data[i+2]);
      const error = Math.max(dr, dg, db);
      if (error) changed++;
      if (error > 4) over4++;
      sum += dr + dg + db;
      max = Math.max(max, error);
    }
    return { a, b, pixels, changed, max, over4, mae: pixels ? sum / (pixels * 3) : null };
  }
  function layout(file) {
    const psd = readPsd(readFileSync(join(root, file)), {
      skipCompositeImageData: true, skipLayerImageData: true, skipThumbnail: true
    });
    return inspectPsdTextLayout(psd).layers.map(({ nativeId, rawRef, ...l }) => l);
  }
  return { live, compare, layout };
}
