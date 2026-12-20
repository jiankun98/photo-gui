/**
 * 文件级二分：隔离「我们多了什么」与「我们少了什么」。
 *
 * probe-D/E 已确认：我们的图层 JSON 与 PNG 字节在真实文件里都能正常渲染。
 * 因此问题在文件级别（document.json / meta.json / ZIP 条目）。
 *
 * 对比真实文件后，文件级差异有：
 *   我们多出：document.json 的 layerSymbols（空的 symbolContainer）
 *   我们缺少：user.json、previews/preview.png、
 *             meta.coeditCompatibilityVersion、
 *             document.previewArtboardID / userInfo / perDocumentLibraries
 *
 * 产物：
 *   probe-F-ours-minus-layerSymbols.sketch  只删掉 layerSymbols
 *   probe-G-ours-plus-real-filefields.sketch 补齐真实文件有而我们缺的字段与条目
 *
 * 判读：
 *   F 正常 -> layerSymbols 是元凶
 *   G 正常 -> 缺字段/缺条目是元凶（再细分哪一项）
 *   都不正常 -> 问题在页面结构或图层顺序等更深处
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { zipSync, unzipSync } from 'fflate';

const { encodePngRgba } = await import('../packages/formats/shared/dist/index.js');

function ourPageId(files) {
  const name = Object.keys(files).find((n) => n.startsWith('pages/'));
  return name.replace('pages/', '').replace('.json', '');
}

function ourArtboardId(files) {
  const name = Object.keys(files).find((n) => n.startsWith('pages/'));
  const page = JSON.parse(Buffer.from(files[name]).toString('utf8'));
  let id = null;
  const walk = (node) => {
    if (!id && node._class === 'artboard') id = node.do_objectID;
    for (const child of node.layers ?? []) walk(child);
  };
  walk(page);
  return id;
}

function editJson(files, entry, mutate) {
  const json = JSON.parse(Buffer.from(files[entry]).toString('utf8'));
  mutate(json);
  files[entry] = new TextEncoder().encode(JSON.stringify(json));
}

async function main() {
  const oursPath = process.argv[2];
  const outDir = process.argv[3];
  if (!oursPath || !outDir) throw new Error('用法: node file-probe.mjs <我们的.sketch> <输出目录>');
  await fs.mkdir(outDir, { recursive: true });

  const base = unzipSync(new Uint8Array(await fs.readFile(oursPath)));

  // F：只删掉 layerSymbols
  const f = { ...base };
  editJson(f, 'document.json', (doc) => {
    delete doc.layerSymbols;
  });
  const fPath = path.join(outDir, 'probe-F-ours-minus-layerSymbols.sketch');
  await fs.writeFile(fPath, zipSync(f));
  console.log('已生成', fPath);

  // G：补齐真实文件有而我们缺的字段与条目
  const g = { ...base };
  const pageId = ourPageId(g);
  const artboardId = ourArtboardId(g);

  editJson(g, 'document.json', (doc) => {
    delete doc.layerSymbols;
    doc.previewArtboardID = artboardId ?? '';
    doc.userInfo = {};
    doc.perDocumentLibraries = [];
  });
  editJson(g, 'meta.json', (meta) => {
    meta.coeditCompatibilityVersion = 145;
  });
  // user.json：真实文件里是视口与侧栏状态，这里给最小骨架。
  g['user.json'] = new TextEncoder().encode(
    JSON.stringify({
      document: { pageListHeight: 85, pageListCollapsed: 0, pageListDividerPosition: 300 },
      'page-1': { scrollOrigin: '{0, 0}', zoomValue: 1 }
    })
  );
  // previews/preview.png：Sketch 存最后编辑页的预览。
  const preview = encodePngRgba(64, 32, new Uint8Array(64 * 32 * 4).fill(255));
  if (preview) g['previews/preview.png'] = preview;

  const gPath = path.join(outDir, 'probe-G-ours-plus-real-filefields.sketch');
  await fs.writeFile(gPath, zipSync(g));
  console.log('已生成', gPath, `(page=${pageId}, artboard=${artboardId})`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
