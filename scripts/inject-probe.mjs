/**
 * 二分定位：把「我们的图层」与「我们的图片」分别注入真实 Sketch 文件。
 *
 * 基准已确认（probe-A）：真实文件在 Figma 里正常渲染，问题在我们的结构。
 * probe-B/C 说明不是 PNG 编码问题。此脚本进一步隔离两个变量：
 *
 *   probe-D-real-with-our-layer.sketch  真实文件，其中一个图片图层换成我们导出的图层 JSON
 *   probe-E-real-with-our-image.sketch  真实文件，其中一张图片的字节换成我们的 PNG
 *
 * 判读：
 *   D 异常      -> 问题在我们的图层 JSON（再逐字段二分）
 *   D 正常 E 异常 -> 问题在我们的 PNG 字节
 *   D、E 都正常 -> 问题在图层之外（document.json / meta.json / ZIP 结构）
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { zipSync, unzipSync } from 'fflate';

const { encodePngRgba } = await import('../packages/formats/shared/dist/index.js');
const { exportSketch } = await import('../packages/formats/sketch/dist/index.js');
const { MemoryAssetStore, createUddDocument } = await import('../packages/document/dist/index.js');

function checkerPng(width, height) {
  const data = new Uint8Array(width * height * 4);
  const cell = Math.max(1, Math.floor(Math.min(width, height) / 8));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const on = (Math.floor(x / cell) + Math.floor(y / cell)) % 2 === 0;
      const i = (y * width + x) * 4;
      data[i] = on ? 255 : 20;
      data[i + 1] = on ? 80 : 20;
      data[i + 2] = on ? 40 : 30;
      data[i + 3] = 255;
    }
  }
  return encodePngRgba(width, height, data);
}

function walk(node, visit) {
  visit(node);
  for (const child of node.layers ?? []) walk(child, visit);
}

/** 找到第一个含图片填充的图层，返回 { pageName, layer }。 */
function findImageLayer(files) {
  for (const name of Object.keys(files).filter((n) => n.startsWith('pages/'))) {
    const page = JSON.parse(Buffer.from(files[name]).toString('utf8'));
    let hit = null;
    walk(page, (node) => {
      if (hit) return;
      const fills = node.style?.fills ?? [];
      if (fills.some((fill) => fill.image?._ref)) hit = node;
    });
    if (hit) return { pageName: name, layer: hit };
  }
  return null;
}

/** 用我们的导出器生成一个与目标框一致的图片图层。 */
async function buildOurLayer(frame, name) {
  const store = new MemoryAssetStore();
  const width = Math.max(1, Math.round(frame.width));
  const height = Math.max(1, Math.round(frame.height));
  const png = checkerPng(width, height);
  const stored = await store.put(png, 'image/png');

  const doc = createUddDocument({
    format: 'sketch',
    fileName: 'inject.sketch',
    mime: 'application/vnd.sketch',
    sha256: 'b'.repeat(64),
    byteLength: 1,
    importer: 'probe',
    importerVersion: '0.1.0'
  });
  doc.pages = [
    {
      id: 'page-1',
      name: 'Inject',
      children: [
        {
          id: 'board',
          kind: 'frame',
          name: 'Board',
          frame: { x: 0, y: 0, width, height },
          opacity: 1,
          visible: true,
          locked: false,
          children: [
            {
              id: 'probe-image',
              kind: 'image',
              name,
              frame: { x: 0, y: 0, width, height },
              opacity: 1,
              visible: true,
              locked: false,
              image: { assetId: 'probe' }
            }
          ]
        }
      ]
    }
  ];
  doc.assets.images.push({
    id: 'probe',
    name: 'probe.png',
    mime: 'image/png',
    sha256: stored.sha256,
    byteLength: stored.byteLength,
    width,
    height,
    source: 'probe'
  });

  const exported = await exportSketch(doc, { fileName: 'inject.sketch', assets: store });
  if (!exported.ok) throw new Error(exported.errors.map((e) => e.message).join('; '));
  const out = unzipSync(exported.data.bytes);
  const pageName = Object.keys(out).find((n) => n.startsWith('pages/'));
  const page = JSON.parse(Buffer.from(out[pageName]).toString('utf8'));
  let layer = null;
  walk(page, (node) => {
    if (!layer && (node.style?.fills ?? []).some((fill) => fill.image?._ref)) layer = node;
  });
  const ref = layer.style.fills.find((fill) => fill.image._ref).image._ref;
  return { layer, ref, bytes: out[ref] };
}

async function main() {
  const realPath = process.argv[2];
  const outDir = process.argv[3];
  if (!realPath || !outDir) throw new Error('用法: node inject-probe.mjs <真实.sketch> <输出目录>');
  await fs.mkdir(outDir, { recursive: true });

  const realBytes = new Uint8Array(await fs.readFile(realPath));
  const files = unzipSync(realBytes);
  const found = findImageLayer(files);
  if (!found) throw new Error('真实文件里没有图片图层');
  const { pageName, layer: target } = found;
  const frame = target.frame;
  console.log('目标图层:', target.name, `${Math.round(frame.width)}x${Math.round(frame.height)}`);

  // D：把真实文件里的该图层替换成我们导出的图层
  const ours = await buildOurLayer(frame, 'PROBE-D-OUR-LAYER');
  const dFiles = { ...files };
  dFiles[ours.ref] = ours.bytes;
  const dPage = JSON.parse(Buffer.from(files[pageName]).toString('utf8'));
  // 按 do_objectID 匹配：findImageLayer 解析出的对象与这里重新解析的不是同一批实例。
  const targetId = target.do_objectID;
  let replaced = 0;
  walk(dPage, (node) => {
    if (node.do_objectID !== targetId) return;
    for (const key of Object.keys(node)) delete node[key];
    Object.assign(node, ours.layer);
    replaced += 1;
  });
  if (replaced !== 1) throw new Error(`替换图层失败，命中 ${replaced} 处`);
  dFiles[pageName] = new TextEncoder().encode(JSON.stringify(dPage));
  const dPath = path.join(outDir, 'probe-D-real-with-our-layer.sketch');
  await fs.writeFile(dPath, zipSync(dFiles));
  console.log('已生成', dPath);

  // E：只把真实文件里一张图片的字节换成我们的 PNG
  const eFiles = { ...files };
  const originalRef = target.style.fills.find((fill) => fill.image._ref).image._ref;
  eFiles[originalRef] = checkerPng(Math.max(1, Math.round(frame.width)), Math.max(1, Math.round(frame.height)));
  const ePath = path.join(outDir, 'probe-E-real-with-our-image.sketch');
  await fs.writeFile(ePath, zipSync(eFiles));
  console.log('已生成', ePath);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
