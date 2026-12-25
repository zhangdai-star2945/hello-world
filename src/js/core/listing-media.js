/**
 * 企业上架媒体（含税声明 + 本地图片）· 纯逻辑
 * ------------------------------------------------------------------
 * 适用范围：需求成交后企业发布/编辑商品（D3）、企业「商品管理」展示资料、产品计划上架。
 * 规则（与用户裁决一致）：
 *   · 含税只作企业声明与展示，不改变价格数值、不重算税费；旧商品缺字段显示「未标注」；
 *   · 图片最多 6 张，仅 JPG/PNG/WEBP，本地 canvas 压缩为 JPEG 且单张 ≤500KB，合计 ≤3MB；
 *   · 图片只存本机 localStorage / sessionStorage 草稿，不上传云端；存储配额失败必须给提示；
 *   · 图片为选填（0 张合法），不阻塞没有图片的既有上架/发布流程。
 *
 * 本模块顶层不访问 window / document / localStorage（Node 可直接 import）。
 */

import { formatBytes, imageBytesOf } from './idle-listing.js';

export const LISTING_MEDIA_LIMITS = {
  MAX_IMAGES: 6,
  /** 单张压缩后上限 500KB */
  MAX_IMAGE_BYTES: 500 * 1024,
  /** 一次上架/发布全部图片合计上限 3MB（localStorage 约 5MB，给商品/订单等其它数据留余量） */
  MAX_TOTAL_BYTES: 3 * 1024 * 1024,
  MAX_EDGE: 1200,
  QUALITY: 0.72,
  FALLBACK_QUALITY: 0.5,
  ACCEPT_TYPES: ['image/jpeg', 'image/png', 'image/webp'],
  ACCEPT_EXTENSIONS: ['jpg', 'jpeg', 'png', 'webp'],
  ACCEPT_ATTR: 'image/jpeg,image/png,image/webp',
};

export const TAX_LABEL = { included: '含税', excluded: '不含税', unmarked: '未标注' };

/** 含税标签：true → 含税；false → 不含税；缺失/非布尔（旧数据）→ 未标注 */
export function taxIncludedLabel(value) {
  if (value === true) return TAX_LABEL.included;
  if (value === false) return TAX_LABEL.excluded;
  return TAX_LABEL.unmarked;
}

/** 含税标签样式色调（配合现有 .tag--success / .tag--muted / .tag--warning） */
export function taxIncludedTone(value) {
  if (value === true) return 'success';
  if (value === false) return 'muted';
  return 'warning';
}

const IMAGE_DATA_URL = /^data:image\/(jpeg|png|webp);base64,/i;

/** 是否为允许的图片文件（按 MIME，缺 MIME 时按扩展名兜底） */
export function isAllowedImageFile(file) {
  if (!file || typeof file !== 'object') return false;
  const type = String(file.type || '').toLowerCase().trim();
  if (type) return LISTING_MEDIA_LIMITS.ACCEPT_TYPES.indexOf(type) >= 0 || type === 'image/jpg';
  const name = String(file.name || '').toLowerCase();
  const ext = name.indexOf('.') >= 0 ? name.slice(name.lastIndexOf('.') + 1) : '';
  return LISTING_MEDIA_LIMITS.ACCEPT_EXTENSIONS.indexOf(ext) >= 0;
}

/** 单个 dataURL 校验：只接受 base64 的 JPEG/PNG/WEBP，且压缩后 ≤ maxBytes */
export function imageDataUrlError(dataUrl, options = {}) {
  const maxBytes = Number(options.maxBytes) || LISTING_MEDIA_LIMITS.MAX_IMAGE_BYTES;
  if (typeof dataUrl !== 'string' || !IMAGE_DATA_URL.test(dataUrl)) return '只支持 JPG/PNG/WEBP 图片（base64 本地图片）';
  const bytes = imageBytesOf(dataUrl);
  if (bytes <= 0) return '图片数据无效，请重新选择图片';
  if (bytes > maxBytes) {
    return '单张图片压缩后 ' + formatBytes(bytes) + '，超过上限 ' + formatBytes(maxBytes) + '，请换一张更小的图';
  }
  return '';
}

/**
 * 校验一组待保存的图片（API 层与控制器共用）。
 * @returns {{ ok:boolean, images:string[], error:?{field:string, code:string, message:string} }}
 */
export function validateListingImages(images, options = {}) {
  const L = LISTING_MEDIA_LIMITS;
  const max = Number(options.maxImages) || L.MAX_IMAGES;
  const maxBytes = Number(options.maxBytes) || L.MAX_IMAGE_BYTES;
  const maxTotal = Number(options.maxTotalBytes) || L.MAX_TOTAL_BYTES;
  const fail = (code, message) => ({ ok: false, images: [], error: { field: 'images', code, message } });
  if (images === undefined || images === null) return { ok: true, images: [], error: null };
  if (!Array.isArray(images)) return fail('LISTING_IMAGES_INVALID', '图片数据格式不正确（应为图片数组）');
  if (images.length > max) return fail('LISTING_IMAGES_TOO_MANY', '最多上传 ' + max + ' 张图片');
  const clean = [];
  let total = 0;
  for (const item of images) {
    const message = imageDataUrlError(item, { maxBytes });
    if (message) return fail('LISTING_IMAGE_INVALID', message);
    total += imageBytesOf(item);
    clean.push(item);
  }
  if (total > maxTotal) {
    return fail('LISTING_IMAGES_TOO_HEAVY', '图片合计 ' + formatBytes(total) + '，超过上限 ' + formatBytes(maxTotal) + '，请减少张数或换更小的图');
  }
  return { ok: true, images: clean, error: null };
}

/** 校验含税 + 图片草稿（API 层） */
export function validateListingMediaDraft(draft = {}) {
  if (draft.taxIncluded !== undefined && draft.taxIncluded !== null && typeof draft.taxIncluded !== 'boolean') {
    return { field: 'taxIncluded', code: 'LISTING_TAX_INVALID', message: '含税标记必须为布尔值（含税 / 不含税）' };
  }
  const result = validateListingImages(draft.images);
  return result.ok ? null : result.error;
}

/** 直接取合法的图片数组（API 写入用；先经 validateListingMediaDraft 校验） */
export function sanitizeListingImages(images) {
  const result = validateListingImages(images);
  return result.ok ? result.images : [];
}

/**
 * 选图入列预检（控制器用）：先按张数与类型筛，再逐张压缩。
 * @param {{ currentCount:number, files:Array, maxImages?:number }} input
 */
export function planImageIntake(input = {}) {
  const L = LISTING_MEDIA_LIMITS;
  const max = Number(input.maxImages) || L.MAX_IMAGES;
  const currentCount = Math.max(0, Math.trunc(Number(input.currentCount) || 0));
  const files = Array.prototype.slice.call(input.files || []);
  const room = Math.max(0, max - currentCount);
  const accepted = [];
  const rejected = [];
  if (room <= 0 && files.length) {
    return { accepted, rejected: files.map((file) => ({ file, reason: '最多上传 ' + max + ' 张图片，请先删除部分图片' })), overflow: files.length };
  }
  let overflow = 0;
  for (const file of files) {
    if (!isAllowedImageFile(file)) {
      rejected.push({ file, reason: '仅支持 JPG/PNG/WEBP 图片' + (file && file.name ? '：' + file.name : '') });
      continue;
    }
    if (accepted.length >= room) { overflow += 1; continue; }
    accepted.push(file);
  }
  return { accepted, rejected, overflow };
}

/**
 * 判断一张压缩结果能否入列（控制器用）。
 * @param {{ ok:boolean, dataURL?:string, bytes?:number, error?:string }} result
 */
export function evaluateCompressedImage(result, options = {}) {
  const L = LISTING_MEDIA_LIMITS;
  const maxBytes = Number(options.maxBytes) || L.MAX_IMAGE_BYTES;
  const maxTotal = Number(options.maxTotalBytes) || L.MAX_TOTAL_BYTES;
  const existingBytes = Math.max(0, Math.trunc(Number(options.existingBytes) || 0));
  if (!result || !result.ok) return { accept: false, error: (result && result.error) || '图片压缩失败，请换一张' };
  const message = imageDataUrlError(result.dataURL, { maxBytes });
  if (message) return { accept: false, error: message };
  const bytes = imageBytesOf(result.dataURL);
  if (existingBytes + bytes > maxTotal) {
    return { accept: false, error: '图片合计将超过 ' + formatBytes(maxTotal) + '（本机存储约 5MB），请减少张数或换更小的图' };
  }
  return { accept: true, error: '', bytes };
}

export default {
  LISTING_MEDIA_LIMITS,
  TAX_LABEL,
  taxIncludedLabel,
  taxIncludedTone,
  isAllowedImageFile,
  imageDataUrlError,
  validateListingImages,
  validateListingMediaDraft,
  sanitizeListingImages,
  planImageIntake,
  evaluateCompressedImage,
};
