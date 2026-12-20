/**
 * 生成 Figma 导入对照实验文件（一次性定位用）。
 *
 * 思路：用最小变量法隔离「图片格式」与「图层结构」两个变量，
 * 配合真实 Sketch 文件做基准，避免继续靠猜。
 *
 * 产物（写入 --out 目录）：
 *   probe-A-real.sketch        真实 Sketch 文件原样（基准：Figma 能否正常渲染图片）
 *   probe-B-ours-tinypng.sketch  我们的导出器 + 2x2 极简 PNG（排除 Chromium PNG 编码差异）
 *   probe-C-ours-chromium.sketch 我们的导出器 + Chromium 截图 PNG（实际管线）
 *
 * 判读：
 *   A 不显示      -> 问题在 Figma/环境，与我们的文件无关
 *   A 正常、B 正常 -> 问题在 Chromium 产出的 PNG
 *   A 正常、B 异常 -> 问题在我们的图层结构（再进一步二分）
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const { encodePngRgba } = await import('../packages/formats/shared/dist/index.js');
const { exportSketch } = await import('../packages/formats/sketch/dist/index.js');
const { MemoryAssetStore, createUddDocument } = await import('../packages/document/dist/index.js');

function docWithImage(name) {
  const doc = createUddDocument({
    format: 'sketch',
    fileName: name,
    mime: 'application/vnd.sketch',
    sha256: 'a'.repeat(64),
    byteLength: 1,
    importer: 'probe',
    importerVersion: '0.1.0'
  });
  doc.pages = [
    {
      id: 'page-1',
      name: 'Probe',
      children: [
        {
          id: 'board',
          kind: 'frame',
          name: 'Board',
          frame: { x: 0, y: 0, width: 400, height: 200 },
          opacity: 1,
          visible: true,
          locked: false,
          children: [
            {
              id: 'photo',
              kind: 'image',
              name: 'PROBE-IMAGE',
              frame: { x: 0, y: 0, width: 400, height: 200 },
              opacity: 1,
              visible: true,
              locked: false,
              image: { assetId: 'photo' }
            }
          ]
        }
      ]
    }
  ];
  return doc;
}

/** 明显的棋盘图案，便于肉眼确认图片是否渲染。 */
function checkerPng(width, height) {
  const data = new Uint8Array(width * height * 4);
  const cell = Math.max(1, Math.floor(Math.min(width, height) / 4));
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

async function writeProbe(outDir, fileName, png, assetW, assetH) {
  const store = new MemoryAssetStore();
  const stored = await store.put(png, 'image/png');
  const doc = docWithImage(fileName);
  doc.assets.images.push({
    id: 'photo',
    name: 'probe.png',
    mime: 'image/png',
    sha256: stored.sha256,
    byteLength: stored.byteLength,
    width: assetW,
    height: assetH,
    source: 'probe'
  });
  const exported = await exportSketch(doc, { fileName, assets: store });
  if (!exported.ok) throw new Error(exported.errors.map((e) => e.message).join('; '));
  const target = path.join(outDir, fileName);
  await fs.writeFile(target, exported.data.bytes);
  console.log('已生成', target, `(${(exported.data.bytes.byteLength / 1024).toFixed(1)} KB)`);
}

async function main() {
  const outDir = process.argv[2] ?? 'C:/Users/54751/Desktop/figma-probe';
  await fs.mkdir(outDir, { recursive: true });

  // A：真实 Sketch 文件原样（基准）
  const realPath = process.argv[3];
  if (realPath) {
    try {
      await fs.copyFile(realPath, path.join(outDir, 'probe-A-real.sketch'));
      console.log('已生成', path.join(outDir, 'probe-A-real.sketch'), '(真实文件原样)');
    } catch (error) {
      console.log('基准文件复制失败：', error.message);
    }
  } else {
    console.log('未提供真实文件路径，跳过 probe-A');
  }

  // B：我们自己的 PNG 编码器产出的小图（排除 Chromium 截图差异）
  const tiny = checkerPng(2, 2);
  await writeProbe(outDir, 'probe-B-ours-tinypng.sketch', tiny, 2, 2);

  // C：中等尺寸，同样是我们自己的编码器（验证尺寸是否有影响）
  const mid = checkerPng(400, 200);
  await writeProbe(outDir, 'probe-C-ours-400x200.sketch', mid, 400, 200);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
