// Offline checks for textPreviews and font delivery packages.
// No Photoshop, Chromium or system fonts required. Run after `npx tsc -b`.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readPsd } from 'ag-psd';
import { createProgram } from '../packages/agent/dist/cli/index.js';
import { createMcpServer } from '../packages/agent/dist/mcp/index.js';
import { writeFontPackage } from '../packages/agent/dist/cli/font-package.js';
import { packPackage } from '../packages/core/dist/package/browser.js';
import { createScene } from '../packages/core/dist/scene/index.js';
import { sha256OfBytes } from '../packages/core/dist/schema/index.js';
import { encodePngRgba } from '../packages/formats/shared/dist/png.js';
import { convertDesign } from '../packages/formats/convert/dist/index.js';
import { exportPsd, inspectPsdTextLayout } from '../packages/formats/psd/dist/index.js';
import { createUddDocument, MemoryAssetStore } from '../packages/document/dist/index.js';

function u16(...values) {
  const out = Buffer.alloc(values.length * 2);
  values.forEach((value, i) => out.writeUInt16BE(value & 65535, i * 2));
  return out;
}
function u32(...values) {
  const out = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => out.writeUInt32BE(value, i * 4));
  return out;
}
function font(name, versionText = 'Version 1.23') {
  const names = Buffer.from(name, 'utf16le').swap16();
  const version = Buffer.from(versionText, 'utf16le').swap16();
  const codes = [32, 65, 66, 0x4e2d];
  const n = codes.length + 1;
  const map = Buffer.concat([
    u16(4, 16 + n * 8 + 2, 0, 2 * n, 8, 2, 2 * n - 8),
    u16(...codes, 65535, 0, ...codes, 65535),
    u16(...codes.map((cp, i) => i + 1 - cp), 1),
    u16(0, 0, 0, 0, 0, 4, 0, 5)
  ]);
  const tables = Object.entries({
    head: Buffer.concat([Buffer.alloc(18), u16(1000)]),
    hhea: Buffer.concat([u32(65536), u16(800, -200, 0), Buffer.alloc(24), u16(5)]),
    hmtx: u16(500, 0, 250, 0, 300, 0, 300, 0, 600, 0, 0, 0, 0),
    maxp: Buffer.concat([u32(65536), u16(8)]),
    name: Buffer.concat([u16(0, 3, 42, 3, 1, 1033, 1, names.length, 0, 3, 1, 1033, 6, names.length, 0,
      3, 1, 1033, 5, version.length, names.length), names, version]),
    cmap: Buffer.concat([u16(0, 1, 3, 1), u32(12), map])
  });
  let offset = 12 + tables.length * 16;
  const records = tables.map(([tag, data]) => {
    const record = Buffer.concat([Buffer.from(tag), u32(0, offset, data.length)]);
    offset += data.length;
    return record;
  });
  return new Uint8Array(Buffer.concat([u32(65536), u16(tables.length, 0, 0, 0), ...records, ...tables.map(([, data]) => data)]));
}

function solidPng(width, height) {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) { data[i] = 30; data[i + 3] = 255; }
  return encodePngRgba(width, height, data);
}

const fontA = font('PkgTest');
const fontB = font('PkgTest', 'Version 9.99'); // same PS name, different binary
const fontOther = font('OtherFace');
const svgText = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="15" fill="#f00"/></svg>';
const svgBytes = new TextEncoder().encode(svgText);
const fontPath = 'assets/fonts/a.ttf';

const scene = createScene({ canvas: { width: 200, height: 140 } });
scene.assets.fonts = [{ id: 'f1', family: 'PkgTest', path: fontPath, mime: 'font/ttf', weight: 700,
  source: 'internal', style: 'normal', license: 'test', sha256: sha256OfBytes(fontA) }];
scene.root.children = [
  { type: 'text', id: 't1', name: 'T1', fontAsset: 'f1', text: 'AABB',
    frame: { x: 10, y: 10, width: 140, height: 30 },
    style: { fontSize: 20, color: '#102030', fontWeight: 700, textDecoration: 'underline' } },
  { type: 'svg', id: 'deco', name: 'Deco', frame: { x: 20, y: 60, width: 40, height: 40 },
    fit: 'contain', source: { path: 'nodes/deco.svg', sha256: sha256OfBytes(svgBytes) }, style: {} }
];
const pkg = packPackage({
  scene,
  assets: new Map([[fontPath, fontA]]),
  sources: new Map([['nodes/deco.svg', svgText]]), compiledHtml: '',
  preview: solidPng(200, 140), renderReport: {}, versions: { renderer: '1', compiler: '1' }
}).bytes;

// 1. textPreviews rasterizes ONLY text previews, never SVG/non-text nodes
{
  const calls = [];
  const result = await convertDesign(pkg, {
    to: 'psd', textPreviews: true,
    textPreviewRasterizer: async (req) => { calls.push(req); return solidPng(req.width, req.height); }
  });
  assert.ok(result.ok, JSON.stringify(result.errors));
  assert.ok(calls.length >= 1 && calls.every(c => c.textPreview === true), 'non-text rasterization leaked into textPreviewRasterizer');
  const p = readPsd(result.data.bytes, { skipLayerImageData: true, skipCompositeImageData: true });
  const tl = p.children.filter(l => l.text);
  assert.equal(tl.length, 1);
  assert.ok(tl[0].right > tl[0].left && tl[0].bottom > tl[0].top, 'preview text layer should have non-empty pixel bounds');
  assert.equal(result.data.degraded.filter(d => d.feature === 'text.raster-preview').length, 0);
  inspectPsdTextLayout(p);

  const baseline = await convertDesign(pkg, { to: 'psd' });
  assert.ok(baseline.ok);
  const bp = readPsd(baseline.data.bytes, { skipLayerImageData: true, skipCompositeImageData: true });
  assert.ok(bp.children.filter(l => l.text)[0].right === bp.children.filter(l => l.text)[0].left);
  assert.equal(baseline.data.degraded.filter(d => d.feature === 'text.raster-preview').length, 1);
}

// 2. preferResolvedFontBytes and onFontUsed binary identity
{
  async function build(resolveBytes) {
    const store = new MemoryAssetStore();
    const st = await store.put(fontA, 'font/ttf');
    const doc = createUddDocument({ format: 'cgpkg', fileName: 't.cgpkg', mime: 'application/zip',
      sha256: '0'.repeat(64), byteLength: 1, importer: 'test', importerVersion: '1', level: 'A' });
    doc.assets.fonts = [{ id: 'f1', family: 'PkgTest', postScriptName: 'PkgTest', weight: 700,
      mime: 'font/ttf', sha256: st.sha256, byteLength: st.byteLength }];
    doc.pages = [{ id: 'p1', name: 'P', frame: { x: 0, y: 0, width: 200, height: 80 },
      children: [{ id: 't1', name: 'T1', kind: 'text', frame: { x: 10, y: 10, width: 180, height: 40 },
        opacity: 1, visible: true, locked: false,
        text: { runs: [{ text: 'AABB', style: { fontFamily: 'PkgTest', fontWeight: 700, fontSize: 22, color: '#000' } }] } }] }];
    const used = new Map();
    const exp = await exportPsd(doc, {
      assets: store, generateTextLayout: true, preferResolvedFontBytes: true,
      resolveFontBytes: resolveBytes,
      onFontUsed: (f) => used.set(f.name, f)
    });
    assert.ok(exp.ok, JSON.stringify(exp.errors));
    inspectPsdTextLayout(readPsd(exp.data.bytes, { skipLayerImageData: true, skipCompositeImageData: true }));
    return used.get('PkgTest');
  }
  const resolvedB = await build(async () => fontB);
  assert.equal(resolvedB.origin, 'resolved');
  assert.equal(sha256OfBytes(resolvedB.bytes), sha256OfBytes(fontB));
  // PS name mismatch from external resolver -> falls back to exact store asset bytes
  const fallbackDoc = await build(async () => fontOther);
  assert.equal(fallbackDoc.origin, 'document');
  assert.equal(sha256OfBytes(fallbackDoc.bytes), sha256OfBytes(fontA));
}

// 3. writeFontPackage directory, subset heuristic, missing list and manifest hashes
const tmp = await mkdtemp(join(tmpdir(), 'cg-fontpkg-'));
const prevExitCode = process.exitCode;
try {
  const store = new MemoryAssetStore();
  const st = await store.put(fontA, 'font/ttf');
  const doc = createUddDocument({ format: 'cgpkg', fileName: 'fp.cgpkg', mime: 'application/zip',
    sha256: '0'.repeat(64), byteLength: 1, importer: 'test', importerVersion: '1', level: 'A' });
  doc.assets.fonts = [{ id: 'f1', family: 'PkgTest', postScriptName: 'PkgTest', weight: 400,
    mime: 'font/ttf', sha256: st.sha256, byteLength: st.byteLength }];
  doc.pages = [{ id: 'p1', name: 'P', frame: { x: 0, y: 0, width: 200, height: 80 },
    children: [
      { id: 't1', name: 'Layer A', kind: 'text', frame: { x: 10, y: 10, width: 180, height: 30 },
        opacity: 1, visible: true, locked: false,
        text: { runs: [{ text: '中A', style: { fontFamily: 'PkgTest', fontSize: 20, color: '#000' } }] } },
      { id: 't2', name: 'Layer Missing', kind: 'text', frame: { x: 10, y: 45, width: 180, height: 30 },
        opacity: 1, visible: true, locked: false,
        text: { runs: [{ text: 'M', style: { fontFamily: 'NoSuchFontPS', fontSize: 20, color: '#000' } }] } }
    ] }];
  const used = new Map([['PkgTest', { name: 'PkgTest', bytes: fontB, origin: 'document' }]]);
  const dir = join(tmp, 'out.fonts');
  const report = await writeFontPackage({ directory: dir, psdFileName: 'out.psd', document: doc, store, usedFonts: used });
  assert.equal(report.fontCount, 1);
  assert.equal(report.missingCount, 1);
  assert.equal(report.missing[0].postScriptName, 'NoSuchFontPS');
  assert.deepEqual(report.possiblySubsetFonts, ['PkgTest']); // tiny CJK subset font (<3000 CJK chars)
  const manifest = JSON.parse(await readFile(report.mapPath, 'utf8'));
  assert.equal(sha256OfBytes(new Uint8Array(await readFile(join(dir, manifest.fonts[0].file)))), manifest.fonts[0].sha256);
  const guide = await readFile(report.guidePath, 'utf8');
  assert.ok(guide.includes('PkgTest') && guide.includes('NoSuchFontPS'));

  // 4a. CLI validation errors (offline, fail before reading input or launching Chromium)
  await writeFile(join(tmp, 'dummy.psd'), 'not-a-psd');
  async function cliError(...flags) {
    let response;
    const program = createProgram({ stdout: json => { response = JSON.parse(json); }, stderr: () => {} });
    await program.parseAsync(['convert', ...flags], { from: 'user' });
    return response;
  }
  assert.equal((await cliError('--input', join(tmp, 'dummy.psd'), '--to', 'sketch', '--text-previews')).error.code, 'TEXT_PREVIEWS_CONFLICT');
  assert.equal((await cliError('--input', join(tmp, 'dummy.psd'), '--to', 'psd', '--text-previews', '--rasterize-text')).error.code, 'TEXT_PREVIEWS_CONFLICT');
  assert.equal((await cliError('--input', join(tmp, 'dummy.psd'), '--to', 'psd', '--text-previews')).error.code, 'TEXT_PREVIEWS_REQUIRES_CGPKG');
  assert.equal((await cliError('--input', join(tmp, 'dummy.psd'), '--to', 'sketch', '--font-package')).error.code, 'FONT_PACKAGE_REQUIRES_PSD');

  // 4b. MCP cg_convert validation and end-to-end fontPackage from .cgpkg (no Chromium needed for fontPackage alone)
  const server = createMcpServer();
  const toolEntry = server._registeredTools.cg_convert;
  const callTool = toolEntry.handler ?? toolEntry.callback;
  const bad = await callTool({ input: join(tmp, 'dummy.psd'), output: join(tmp, 'o.psd'), to: 'sketch', fontPackage: true }, {});
  assert.equal(bad.isError, true);
  assert.ok(bad.content[0].text.includes('FONT_PACKAGE_REQUIRES_PSD'));

  const inputPkg = join(tmp, 'in.cgpkg');
  await writeFile(inputPkg, pkg);
  const mcpOut = join(tmp, 'mcp.psd');
  const mcpRes = await callTool({
    input: inputPkg, output: mcpOut, to: 'psd', from: 'cgpkg', fontPackage: true, fontPackageDir: join(tmp, 'mcp.fonts')
  }, {});
  const mcpJson = JSON.parse(mcpRes.content[0].text);
  assert.equal(mcpJson.ok, true, JSON.stringify(mcpJson));
  assert.equal(mcpJson.fontPackage.fontCount, 1);
  assert.equal(mcpJson.fontPackage.missingCount, 0);
  const mcpManifest = JSON.parse(await readFile(mcpJson.fontPackage.mapPath, 'utf8'));
  const mcpPsd = readPsd(new Uint8Array(await readFile(mcpOut)), { skipLayerImageData: true, skipCompositeImageData: true });
  const txt2Fonts = inspectPsdTextLayout(mcpPsd).fonts.filter(n => n !== 'AdobeInvisFont');
  for (const name of txt2Fonts) {
    assert.ok(mcpManifest.fonts.some(f => f.postScriptName === name), `packaged font missing Txt2 face ${name}`);
  }
  assert.ok(mcpPsd.children.filter(l => l.text)[0].right === mcpPsd.children.filter(l => l.text)[0].left);

  process.exitCode = prevExitCode;
} finally {
  process.exitCode = prevExitCode;
  await rm(tmp, { recursive: true, force: true });
}
console.log('textPreviews text-only rasterization, preview pixel bounds, preferResolvedFontBytes, font package contents/subset/missing flags, CLI/MCP checks passed');
