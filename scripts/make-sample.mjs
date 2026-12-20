/**
 * 生成一个内容丰富的示例 PSD，用于人工在 Photoshop / Sketch / Figma 中试开。
 *
 * 覆盖特性：图层组、像素图层、矢量矩形（填充+描边+投影）、矢量椭圆、渐变填充、
 * 文字图层（字号/颜色/对齐/下划线）、混合模式、半透明、隐藏图层。
 *
 * 用法：
 *   node scripts/make-sample.mjs [--out <file.psd>]
 *
 * 默认输出：examples/sample-poster.psd
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writePsd } from 'ag-psd';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseOut(argv) {
  const index = argv.indexOf('--out');
  if (index >= 0 && argv[index + 1]) {
    return path.resolve(argv[index + 1]);
  }
  return path.join(repoRoot, 'examples', 'sample-poster.psd');
}

/** 生成带简单渐变/条纹的像素数据，便于肉眼确认图片图层是否保留。 */
function pixels(width, height, shader) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = shader(x / Math.max(1, width - 1), y / Math.max(1, height - 1));
      const offset = (y * width + x) * 4;
      data[offset] = r;
      data[offset + 1] = g;
      data[offset + 2] = b;
      data[offset + 3] = a;
    }
  }
  return { width, height, data };
}

function pixelLayer(name, left, top, width, height, shader, extra = {}) {
  return {
    name,
    left,
    top,
    right: left + width,
    bottom: top + height,
    opacity: extra.opacity ?? 1,
    blendMode: extra.blendMode ?? 'normal',
    hidden: extra.hidden ?? false,
    imageData: pixels(width, height, shader),
    ...extra
  };
}

function buildSample() {
  const width = 480;
  const height = 320;

  // 背景：深色渐变。
  const background = pixelLayer('Background', 0, 0, width, height, (u, v) => [
    Math.round(18 + 30 * u),
    Math.round(22 + 40 * v),
    Math.round(40 + 60 * u),
    255
  ]);

  // 图片图层：斜条纹，方便确认图片在转换后仍按显示尺寸摆放。
  const photo = pixelLayer(
    'Photo',
    300,
    36,
    140,
    100,
    (u, v) => {
      const stripe = (Math.floor((u + v) * 12) % 2) === 0;
      return stripe ? [255, 196, 61, 255] : [239, 71, 111, 255];
    },
    { opacity: 0.92 }
  );

  // 矢量矩形卡片：纯色填充 + 描边 + 投影。
  const card = {
    name: 'Card',
    left: 36,
    top: 36,
    right: 276,
    bottom: 196,
    opacity: 1,
    blendMode: 'normal',
    imageData: pixels(240, 160, () => [90, 140, 220, 255]),
    vectorFill: {
      name: 'Card Fill',
      type: 'solid',
      colorStops: [{ color: { r: 90, g: 140, b: 220 }, location: 0, midpoint: 0.5 }],
      opacityStops: [{ opacity: 1, location: 0, midpoint: 0.5 }],
      smoothness: 1
    },
    vectorStroke: {
      strokeEnabled: true,
      lineWidth: { units: 'Pixels', value: 3 },
      lineAlignment: 'inside',
      content: { type: 'color', color: { r: 20, g: 20, b: 20 } }
    },
    effects: {
      dropShadow: [
        {
          present: true,
          enabled: true,
          size: { units: 'Pixels', value: 8 },
          angle: 90,
          distance: { units: 'Pixels', value: 5 },
          color: { r: 0, g: 0, b: 0, a: 1 },
          opacity: 0.4,
          blendMode: 'multiply'
        }
      ]
    }
  };

  // 渐变填充的矩形。
  // 注意：ag-psd 只在 vectorFill.type 为 'solid'（GdFl 渐变填充）或 'color'（SoCo 纯色）时写出该段；
  // 写成 'gradient' 会被静默丢弃，因此这里用 'solid' + 多个 colorStops 表达渐变。
  const gradientBar = {
    name: 'Gradient Bar',
    left: 36,
    top: 220,
    right: 276,
    bottom: 262,
    opacity: 1,
    blendMode: 'normal',
    imageData: pixels(240, 42, (u) => [
      Math.round(0 + 255 * u),
      Math.round(255 - 180 * u),
      Math.round(136 + 60 * u),
      255
    ]),
    vectorFill: {
      name: 'Gradient',
      type: 'solid',
      colorStops: [
        { color: { r: 0, g: 255, b: 136 }, location: 0, midpoint: 0.5 },
        { color: { r: 0, g: 68, b: 255 }, location: 1, midpoint: 0.5 }
      ],
      opacityStops: [
        { opacity: 1, location: 0, midpoint: 0.5 },
        { opacity: 1, location: 1, midpoint: 0.5 }
      ],
      smoothness: 1
    }
  };

  // 矢量椭圆：带 vectorMask 路径，导入时应识别为 ellipse/vector 而非栅格。
  const ellipse = {
    name: 'Ellipse Badge',
    left: 316,
    top: 164,
    right: 416,
    bottom: 244,
    opacity: 1,
    blendMode: 'normal',
    imageData: pixels(100, 80, () => [255, 209, 102, 255]),
    vectorFill: {
      name: 'Badge Fill',
      type: 'solid',
      colorStops: [{ color: { r: 255, g: 209, b: 102 }, location: 0, midpoint: 0.5 }],
      opacityStops: [{ opacity: 1, location: 0, midpoint: 0.5 }],
      smoothness: 1
    },
    vectorMask: {
      paths: [
        {
          open: false,
          knots: ellipseKnots(316, 164, 100, 80)
        }
      ],
      fillRule: 'nonzero'
    }
  };

  const title = {
    name: 'Title',
    left: 56,
    top: 60,
    right: 256,
    bottom: 104,
    opacity: 1,
    blendMode: 'normal',
    text: {
      text: 'Canvas GUI',
      transform: [1, 0, 0, 1, 56, 60],
      style: {
        font: { name: 'Arial-BoldMT' },
        fontSize: 32,
        fillColor: { r: 255, g: 255, b: 255 }
      },
      paragraphStyle: { justification: 'left' }
    }
  };

  const subtitle = {
    name: 'Subtitle',
    left: 56,
    top: 120,
    right: 256,
    bottom: 150,
    opacity: 0.9,
    blendMode: 'normal',
    text: {
      text: 'PSD / Sketch / Figma bridge',
      transform: [1, 0, 0, 1, 56, 120],
      style: {
        font: { name: 'ArialMT' },
        fontSize: 15,
        fillColor: { r: 220, g: 230, b: 245 },
        underline: true
      },
      paragraphStyle: { justification: 'left' }
    }
  };

  // 正片叠底 + 半透明图层，用于验证混合模式与不透明度。
  const overlay = pixelLayer(
    'Multiply Overlay',
    36,
    276,
    240,
    24,
    (u) => [Math.round(255 * u), 90, 140, 255],
    { opacity: 0.6, blendMode: 'multiply' }
  );

  const hidden = pixelLayer('Hidden Note', 400, 276, 60, 24, () => [200, 200, 200, 255], {
    hidden: true
  });

  return {
    width,
    height,
    channels: 3,
    bitsPerChannel: 8,
    colorMode: 3,
    children: [
      background,
      photo,
      {
        name: 'Hero Group',
        left: 36,
        top: 36,
        right: 276,
        bottom: 196,
        opacity: 0.98,
        blendMode: 'normal',
        children: [card, title, subtitle]
      },
      ellipse,
      gradientBar,
      overlay,
      hidden
    ]
  };
}

/**
 * 用四段贝塞尔近似椭圆。
 * ag-psd 的 BezierKnot.points 是扁平 6 数字数组： [preX, preY, anchorX, anchorY, postX, postY]
 * （绝对画布坐标），不是 {points, preceding, following} 对象形式。
 */
function ellipseKnots(left, top, width, height) {
  const k = 0.5522847498;
  const cx = left + width / 2;
  const cy = top + height / 2;
  const rx = width / 2;
  const ry = height / 2;
  // 依次为：上、右、下、左 四个锚点及其前后控制柄。
  return [
    [cx - rx * k, cy - ry, cx, cy - ry, cx + rx * k, cy - ry],
    [cx + rx, cy - ry * k, cx + rx, cy, cx + rx, cy + ry * k],
    [cx + rx * k, cy + ry, cx, cy + ry, cx - rx * k, cy + ry],
    [cx - rx, cy + ry * k, cx - rx, cy, cx - rx, cy - ry * k]
  ].map((points) => ({ linked: true, points }));
}

async function main() {
  const outPath = parseOut(process.argv.slice(2));
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  const psd = buildSample();
  const written = writePsd(psd, { generateThumbnail: false });
  const bytes = written instanceof Uint8Array ? written : new Uint8Array(written);
  await fs.writeFile(outPath, bytes);
  console.log(`已生成示例 PSD：${outPath}（${bytes.byteLength} 字节，${psd.width}×${psd.height}）`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
