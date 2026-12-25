/**
 * 图片压缩（浏览器端）—— 无后端，图片只能留在本地
 * ------------------------------------------------------------------
 * 链路：`<input type="file">` → FileReader → Image → canvas → JPEG dataURL
 * 参数：最长边 ≤1200px、JPEG quality 0.72；压缩后仍 >150KB 时降到 0.5 重压，
 *       仍超限则**拒绝该张**并给出原因（上层负责提示，不在这里弹 toast）。
 *
 * 约束：顶层不得访问 document / window（与 core 其余模块一致，Node 可安全 import）；
 *       真正的 DOM 访问都发生在函数体内，且仅在浏览器里被调用。
 */

import { IDLE_LIMITS, imageBytesOf, formatBytes } from './idle-listing.js';

const fail = (message) => ({ ok: false, dataURL: '', bytes: 0, width: 0, height: 0, quality: 0, error: message });

/** File → dataURL 字符串（异步；失败 reject 由调用方 catch） */
export function readAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

/** dataURL → HTMLImageElement（异步） */
export function loadImage(dataURL) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('图片解码失败'));
    image.src = dataURL;
  });
}

/** 按最长边等比缩放（不放大：小图保持原尺寸） */
export function fitSize(width, height, maxEdge) {
  const w = Math.max(1, Math.trunc(Number(width) || 0));
  const h = Math.max(1, Math.trunc(Number(height) || 0));
  const edge = Math.max(w, h);
  if (!maxEdge || edge <= maxEdge) return { width: w, height: h, scaled: false };
  const ratio = maxEdge / edge;
  return { width: Math.max(1, Math.round(w * ratio)), height: Math.max(1, Math.round(h * ratio)), scaled: true };
}

/** 画到 canvas 并导出 JPEG dataURL */
export function drawToJpeg(image, size, quality) {
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('当前浏览器不支持 canvas 压缩');
  // 透明 PNG 转 JPEG 会变黑：先铺白底
  context.fillStyle = '#FFFFFF';
  context.fillRect(0, 0, size.width, size.height);
  context.drawImage(image, 0, 0, size.width, size.height);
  return canvas.toDataURL('image/jpeg', quality);
}

/**
 * 压缩一个图片文件
 * @param {File|Blob} file
 * @param {{ maxEdge?:number, quality?:number, fallbackQuality?:number, maxBytes?:number }} [options]
 * @returns {Promise<{ ok:boolean, dataURL:string, bytes:number, width:number, height:number,
 *                     quality:number, scaled:boolean, error?:string }>}
 */
export async function compressImageFile(file, options = {}) {
  const maxEdge = Number(options.maxEdge) || IDLE_LIMITS.COMPRESS_MAX_EDGE;
  const quality = Number(options.quality) || IDLE_LIMITS.COMPRESS_QUALITY;
  const fallbackQuality = Number(options.fallbackQuality) || IDLE_LIMITS.COMPRESS_QUALITY_FALLBACK;
  const maxBytes = Number(options.maxBytes) || IDLE_LIMITS.IMAGE_MAX_BYTES;

  if (!file) return fail('没有读到文件');
  const type = String(file.type || '');
  if (type && type.indexOf('image/') !== 0) return fail('只能选择图片文件');

  let rawURL = '';
  try {
    rawURL = await readAsDataURL(file);
  } catch (error) {
    return fail('读取图片失败，请重试');
  }
  if (!rawURL) return fail('读取图片失败，请重试');

  let image = null;
  try {
    image = await loadImage(rawURL);
  } catch (error) {
    return fail('这张图片无法解码，请换一张');
  }

  const naturalWidth = Number(image.naturalWidth) || Number(image.width) || 0;
  const naturalHeight = Number(image.naturalHeight) || Number(image.height) || 0;
  if (!naturalWidth || !naturalHeight) return fail('这张图片无法解码，请换一张');
  const size = fitSize(naturalWidth, naturalHeight, maxEdge);

  let dataURL = '';
  let bytes = 0;
  let usedQuality = quality;
  try {
    dataURL = drawToJpeg(image, size, quality);
    bytes = imageBytesOf(dataURL);
    // 单张超过 150KB → 降 quality 到 0.5 重压
    if (bytes > maxBytes) {
      usedQuality = Math.min(quality, fallbackQuality);
      dataURL = drawToJpeg(image, size, usedQuality);
      bytes = imageBytesOf(dataURL);
    }
  } catch (error) {
    return fail('图片压缩失败，请换一张');
  }

  if (bytes > maxBytes) {
    return {
      ok: false,
      dataURL: '',
      bytes,
      width: size.width,
      height: size.height,
      quality: usedQuality,
      scaled: size.scaled,
      error: '压缩后仍为 ' + formatBytes(bytes) + '（上限 ' + formatBytes(maxBytes) + '），请换一张更小的图',
    };
  }

  return {
    ok: true,
    dataURL,
    bytes,
    width: size.width,
    height: size.height,
    quality: usedQuality,
    scaled: size.scaled,
    error: '',
  };
}

export default { readAsDataURL, loadImage, fitSize, drawToJpeg, compressImageFile };
