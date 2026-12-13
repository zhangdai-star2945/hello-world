/**
 * 定期购 · 应用图标生成器（零依赖，Node 内置 zlib 手写 PNG + ICO 容器）
 * ------------------------------------------------------------------
 * 用法：node tools/make-icon.mjs
 * 产物：src/assets/app-icon.ico（多尺寸，供 rcedit 写入 exe 资源）
 *      src/assets/app-icon-256.png（PNG，供 PNG2ICO 与文档使用）
 *
 * 设计：图标 = 圆角方块底 + 日历页签（顶部两个挂环）+ 日历网格 + 右下角「到点」对勾。
 * 	颜色取项目既有品牌令牌（tokens.css）：主色 #FF5C39，深主色 #E2482A，白 #FFFFFF。
 * 	4×4 超采样抗锯齿；每个尺寸独立渲染，避免缩放糊边。
 */

import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 构建期素材目录：图标不属于运行时资源，放在 tools/assets/ 下，
// 避免被 SEA 打进 exe 内嵌资源（那样交付夹会多出没人引用的文件，check-runtime 会报"多余"）。
const OUT_DIR = path.join(ROOT, 'tools', 'assets');
const SIZES = [256, 128, 64, 48, 32, 24, 16];
const SS = 4; // 超采样倍数

const BRAND = [0xff, 0x5c, 0x39];
const BRAND_DARK = [0xe2, 0x48, 0x2a];
const WHITE = [255, 255, 255];

const mix = (a, b, t) => [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * t));

/**
 * 圆角矩形覆盖率（**像素空间**，4×4 超采样抗锯齿）
 * 注意：几何一律换成像素坐标再算，超采样步长才是 1/SS 像素；
 * 早先版本在归一化坐标上以 1/SS 步进（≈ 半张图），导致覆盖率恒偏小、整幅图被稀释成半透明。
 * @returns {number} 0..1 覆盖率
 */
function roundedRectCoverage(px, py, rect, radius) {
  const { x, y, w, h } = rect;
  let hit = 0;
  for (let sy = 0; sy < SS; sy += 1) {
    for (let sx = 0; sx < SS; sx += 1) {
      const cx = px + (sx + 0.5) / SS;
      const cy = py + (sy + 0.5) / SS;
      if (cx < x || cx > x + w || cy < y || cy > y + h) continue;
      const dx = Math.max(x + radius - cx, 0, cx - (x + w - radius));
      const dy = Math.max(y + radius - cy, 0, cy - (y + h - radius));
      if (dx * dx + dy * dy <= radius * radius) hit += 1;
    }
  }
  return hit / (SS * SS);
}

/**
 * 渲染第 size 个尺寸的图标为 RGBA 像素缓冲
 * 画法（对比度优先，保证 16×16 仍可辨认）：
 *   品牌色圆角方块底 → 白色日历卡 → 深色日历头 → 白色挂环 → 深色网格点 → 橙底白勾
 * 所有几何用 0..1 归一化坐标，按 SS 超采样抗锯齿；每个尺寸独立渲染，不用缩放。
 */
function renderIcon(size) {
  const buf = Buffer.alloc(size * size * 4, 0);
  const put = (x, y, color, alpha) => {
    if (alpha <= 0) return;
    const i = (y * size + x) * 4;
    const a = Math.min(1, alpha);
    const dstA = buf[i + 3] / 255;
    const outA = a + dstA * (1 - a);
    if (outA <= 0) return;
    for (let c = 0; c < 3; c += 1) {
      buf[i + c] = Math.round((color[c] * a + buf[i + c] * dstA * (1 - a)) / outA);
    }
    buf[i + 3] = Math.round(outA * 255);
  };

  // 归一化几何 → 像素几何
  const toPx = (rect) => ({
    x: rect.x * size,
    y: rect.y * size,
    w: rect.w * size,
    h: rect.h * size,
  });
  const px = (v) => v * size;

  const BG = toPx({ x: 0.03, y: 0.03, w: 0.94, h: 0.94 });
  const CARD = toPx({ x: 0.185, y: 0.235, w: 0.63, h: 0.575 });
  const HEAD = toPx({ x: 0.185, y: 0.235, w: 0.63, h: 0.145 });
  const RINGS = [
    toPx({ x: 0.305, y: 0.155, w: 0.055, h: 0.13 }),
    toPx({ x: 0.64, y: 0.155, w: 0.055, h: 0.13 }),
  ];
  const DARK = [0x8a, 0x2c, 0x14];
  const DEEP = [0xc2, 0x36, 0x18];

  const distToSegment = (cx, cy, ax, ay, bx, by) => {
    const vx = bx - ax;
    const vy = by - ay;
    const t = Math.max(0, Math.min(1, ((cx - ax) * vx + (cy - ay) * vy) / (vx * vx + vy * vy)));
    return Math.hypot(cx - (ax + t * vx), cy - (ay + t * vy));
  };

  const CHK = [
    [px(0.655), px(0.545)],
    [px(0.715), px(0.615)],
    [px(0.845), px(0.435)],
  ];
  const CHK_W = px(0.062);
  const CHK_HALO = px(0.028);

  // 小尺寸（≤24px）走简化画法：小卡 + 深色日历头 + 右下角白勾（勾压在橙底上，与白卡分离）。
  // 图标设计的常规做法——小尺寸下细节会糊成噪点，不如只保留可辨认的轮廓与品牌色。
  if (size <= 24) {
    const SMALL_CARD = toPx({ x: 0.19, y: 0.25, w: 0.50, h: 0.42 });
    const SMALL_HEAD = toPx({ x: 0.19, y: 0.25, w: 0.50, h: 0.15 });
    const S_CHK = [
      [px(0.585), px(0.63)],
      [px(0.665), px(0.73)],
      [px(0.885), px(0.42)],
    ];
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const bg = roundedRectCoverage(x, y, BG, px(0.21));
        if (bg <= 0) continue;
        put(x, y, BRAND, bg);
        const card = roundedRectCoverage(x, y, SMALL_CARD, px(0.07));
        if (card > 0) put(x, y, WHITE, card);
        const head = roundedRectCoverage(x, y, SMALL_HEAD, px(0.07));
        if (head > 0) put(x, y, DEEP, head);
        const d = Math.min(
          distToSegment(x + 0.5, y + 0.5, S_CHK[0][0], S_CHK[0][1], S_CHK[1][0], S_CHK[1][1]),
          distToSegment(x + 0.5, y + 0.5, S_CHK[1][0], S_CHK[1][1], S_CHK[2][0], S_CHK[2][1]),
        );
        if (d <= px(0.075)) put(x, y, WHITE, 1);
      }
    }
    return buf;
  }

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      // 1) 品牌色圆角底
      const bg = roundedRectCoverage(x, y, BG, px(0.21));
      if (bg <= 0) continue;
      put(x, y, BRAND, bg);

      // 2) 挂环（先画，随后被日历头压住上半，露出环身）
      for (const ring of RINGS) {
        const cov = roundedRectCoverage(x, y, ring, px(0.027));
        if (cov > 0) put(x, y, WHITE, cov * 0.92);
      }
      // 3) 白色日历卡
      const card = roundedRectCoverage(x, y, CARD, px(0.075));
      if (card > 0) put(x, y, WHITE, card);
      // 4) 日历头（深色）
      const head = roundedRectCoverage(x, y, HEAD, px(0.075));
      if (head > 0) put(x, y, DEEP, head);
      // 5) 网格：3 列 × 2 行圆角小方块（右下角给对勾留白）
      for (let row = 0; row < 2; row += 1) {
        for (let col = 0; col < 3; col += 1) {
          const cellPx = px(0.105);
          const gx = px(0.235 + col * (0.105 + 0.058));
          const gy = px(0.475 + row * (0.105 + 0.095));
          const cov = roundedRectCoverage(x, y, { x: gx, y: gy, w: cellPx, h: cellPx }, cellPx * 0.3);
          if (cov > 0) put(x, y, DARK, cov * 0.85);
        }
      }
      // 6) 白勾（带深色描边，避免糊在品牌色上）
      const d = Math.min(
        distToSegment(x + 0.5, y + 0.5, CHK[0][0], CHK[0][1], CHK[1][0], CHK[1][1]),
        distToSegment(x + 0.5, y + 0.5, CHK[1][0], CHK[1][1], CHK[2][0], CHK[2][1]),
      );
      if (d <= CHK_W) put(x, y, WHITE, 1);
      else if (d <= CHK_W + CHK_HALO) put(x, y, DEEP, Math.min(1, (CHK_W + CHK_HALO - d) / CHK_HALO) * 0.8);
    }
  }
  return buf;
}

/* ------------------------- PNG 编码（零依赖） ------------------------- */

const crcTable = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([length, typeBuf, data, crc]);
}

/** RGBA 像素缓冲 → PNG */
function encodePng(rgba, size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ------------------------- ICO 容器 ------------------------- */

/** 把多张 PNG 打包成 ICO（Vista+ 支持 PNG 内嵌，256 尺寸必须用 PNG） */
function encodeIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);
  const directory = Buffer.alloc(16 * entries.length);
  let offset = 6 + 16 * entries.length;
  entries.forEach((entry, index) => {
    const base = index * 16;
    directory[base] = entry.size >= 256 ? 0 : entry.size;
    directory[base + 1] = entry.size >= 256 ? 0 : entry.size;
    directory[base + 2] = 0; // palette
    directory[base + 3] = 0;
    directory.writeUInt16LE(1, base + 4); // color planes
    directory.writeUInt16LE(32, base + 6); // bits per pixel
    directory.writeUInt32BE(0, base + 8);
    directory.writeUInt32LE(entry.png.length, base + 8);
    directory.writeUInt32LE(offset, base + 12);
    offset += entry.png.length;
  });
  return Buffer.concat([header, directory, ...entries.map((entry) => entry.png)]);
}

/* ------------------------- 主流程 ------------------------- */

mkdirSync(OUT_DIR, { recursive: true });
const entries = SIZES.map((size) => {
  const png = encodePng(renderIcon(size), size);
  return { size, png };
});
const ico = encodeIco(entries);
const icoPath = path.join(OUT_DIR, 'app-icon.ico');
writeFileSync(icoPath, ico);
const pngPath = path.join(OUT_DIR, 'app-icon-256.png');
writeFileSync(pngPath, entries[0].png);

console.log('定期购 · 应用图标已生成');
console.log('  ' + path.relative(ROOT, icoPath) + '  ' + ico.length + ' 字节（含 ' + SIZES.join(' / ') + ' 共 ' + SIZES.length + ' 个尺寸）');
console.log('  ' + path.relative(ROOT, pngPath) + '  ' + entries[0].png.length + ' 字节（256×256 PNG）');
