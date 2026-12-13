/**
 * C 端「发布闲置」纯逻辑（零依赖、零 DOM、零 storage）
 * ------------------------------------------------------------------
 * 三块纯函数，页面（pages/publish-idle.js）与 API 层（api/idle-api.js）共用同一份口径，
 * 不允许各写一套：
 *   ① 限额 `IDLE_LIMITS` / 单位白名单 `IDLE_UNITS`（C 端限制：单规格、无批次、在售 ≤5 件）
 *   ② 表单校验 `validateIdleDraft`（页面即时反馈 + API 落库前权威校验）
 *   ③ 商品记录构造 `buildIdleProductRecord`（写入 sxg:products 的**唯一**结构口径）
 *
 * 图片只存 dataURL，因此这里还提供 dataURL 体积估算（base64 → 字节），
 * 用于「单张 ≤150KB / 合计 ≤2MB」两道配额闸门。
 */

import { USED_DURATION_CHIPS, suggestUsedPrice, usedLabelOf } from './depreciation.js';

/* ------------------------------------------------------------------ *
 * 一、限额与白名单
 * ------------------------------------------------------------------ */

export const IDLE_LIMITS = {
  /** 图片张数：至少 1 张、最多 5 张 */
  IMAGES_MIN: 1,
  IMAGES_MAX: 5,
  /** 单张压缩后上限 150KB；超过先降 quality 重压，仍超则拒绝该张 */
  IMAGE_MAX_BYTES: 150 * 1024,
  /** 一次发布图片总占用上限 2MB（localStorage 只有约 5MB） */
  IMAGE_TOTAL_MAX_BYTES: 2 * 1024 * 1024,
  /** 压缩：最长边 ≤1200px、JPEG quality 0.72（超限时降到 0.5） */
  COMPRESS_MAX_EDGE: 1200,
  COMPRESS_QUALITY: 0.72,
  COMPRESS_QUALITY_FALLBACK: 0.5,
  TITLE_MAX: 40,
  CONDITION_MAX: 200,
  /** 个人卖家同时在售上限（闲置按单件出售，故「5 个在售」即「5 件」） */
  MAX_ON_SALE: 5,
  /** 每条闲置的库存：单件 */
  STOCK_PER_LISTING: 1,
};

/** 单位白名单（必选） */
export const IDLE_UNITS = ['件', '箱', '斤', 'kg', '盒', '袋'];

/** C 端卖家类型（B 端为 'factory' 语义的生产批次，这里显式区分） */
export const SELLER_TYPE = { consumer: 'consumer' };

/** 销售模式：C 端闲置是「简单挂卖」，没有批次与合格证明 */
export const IDLE_SALE_MODE = 'simple';

/**
 * 分类 → 折旧年限档位（core/depreciation.js 的 DEPRECIATION_YEARS 键）
 * 生鲜 / 粮油 / 零食 / 日清属快消（1 年）；数码家电按电子设备（3 年）；运动户外按服装鞋帽（2 年）。
 */
export const IDLE_DEPRECIATION_CATEGORY = {
  'cat-fresh': 'consumable',
  'cat-staple': 'consumable',
  'cat-snack': 'consumable',
  'cat-home': 'consumable',
  'cat-digital': 'electronics',
  'cat-sport': 'apparel',
};

/** 分类 id → 折旧档位键（未知分类一律 other，绝不抛错） */
export function depreciationKeyOf(categoryId) {
  return IDLE_DEPRECIATION_CATEGORY[String(categoryId || '')] || 'other';
}

/* ------------------------------------------------------------------ *
 * 二、金额 / dataURL 体积
 * ------------------------------------------------------------------ */

/**
 * 「元」文本 → 整数分（精确到分，不用浮点乘法）
 * 允许 `199` / `199.5` / `199.50`；空、负数、超过两位小数一律 null。
 * @param {string|number} value
 * @returns {number|null}
 */
export function yuanToCents(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const [yuan, frac = ''] = text.split('.');
  const cents = Number(yuan) * 100 + Number((frac + '00').slice(0, 2));
  return Number.isSafeInteger(cents) ? cents : null;
}

/** 整数分 → 输入框用的「元」文本（两位小数） */
export function centsToYuan(cents) {
  const value = Math.trunc(Number(cents) || 0) / 100;
  return value.toFixed(2);
}

/**
 * dataURL 的**原始字节数**（base64 长度换算，不 decode）
 * 非 dataURL / 空值 → 0。
 */
export function imageBytesOf(dataUrl) {
  const text = String(dataUrl || '');
  const comma = text.indexOf(',');
  if (!text.startsWith('data:') || comma < 0 || text.indexOf(';base64,') < 0) return 0;
  const body = text.slice(comma + 1);
  if (!body) return 0;
  const padding = body.endsWith('==') ? 2 : (body.endsWith('=') ? 1 : 0);
  return Math.max(0, Math.floor((body.length * 3) / 4) - padding);
}

/** 一组图片的总字节数 */
export function totalImageBytes(images) {
  return (Array.isArray(images) ? images : []).reduce((sum, item) => sum + imageBytesOf(item), 0);
}

/** 字节 → 人类可读（KB / MB，仅用于提示文案） */
export function formatBytes(bytes) {
  const value = Math.max(0, Number(bytes) || 0);
  if (value >= 1024 * 1024) return (value / (1024 * 1024)).toFixed(1) + 'MB';
  if (value >= 1024) return Math.round(value / 1024) + 'KB';
  return value + 'B';
}

/* ------------------------------------------------------------------ *
 * 三、折旧建议价（只做分类映射，算法本身在 depreciation.js）
 * ------------------------------------------------------------------ */

/**
 * 按直线折旧估算二手售价
 * @param {{ purchasePriceCents:number, usedDays:number, categoryId:string }} input
 * @returns {{ ok:boolean, suggestCents:number, text:string, basis:object, reason?:string }}
 *          text 形如「原价 ¥299.00 − 已折旧 ¥94.68 = ¥204.32」
 */
export function depreciationPriceOf(input = {}) {
  const result = suggestUsedPrice({
    purchasePriceCents: Number(input.purchasePriceCents),
    usedDays: Number(input.usedDays),
    categoryKey: depreciationKeyOf(input.categoryId),
  });
  if (!result.ok) {
    return { ok: false, suggestCents: 0, text: '', basis: result.basis || {}, reason: result.reason || '' };
  }
  return {
    ok: true,
    suggestCents: result.suggestCents,
    text: result.basis.text,
    basis: result.basis,
  };
}

/** chip key → { usedDays, usedLabel }（非自定义档位） */
export function durationOfChip(key) {
  const chip = USED_DURATION_CHIPS.find((item) => item.key === String(key || ''));
  if (!chip || chip.days === null) return null;
  return { usedDays: chip.days, usedLabel: usedLabelOf(chip.days) };
}

/* ------------------------------------------------------------------ *
 * 四、表单校验
 * ------------------------------------------------------------------ */

const error = (code, field, message) => ({ code, field, message });

/**
 * 校验 C 端闲置草稿
 * @param {{ images?:string[], title?:string, categoryId?:string, unit?:string, priceCents?:number,
 *          purchasePriceCents?:number|null, usedDays?:number|null, condition?:string }} draft
 * @param {{ onSaleCount?:number }} [options]
 * @returns {null | { code:string, field:string, message:string }} 通过返回 null
 */
export function validateIdleDraft(draft = {}, options = {}) {
  const onSaleCount = Math.max(0, Math.trunc(Number(options.onSaleCount) || 0));
  // ① 在售上限（C 端硬限制：先拦，避免用户白填一遍）
  if (onSaleCount >= IDLE_LIMITS.MAX_ON_SALE) {
    return error('IDLE_ON_SALE_LIMIT', 'onSale', '个人卖家最多同时上架 ' + IDLE_LIMITS.MAX_ON_SALE + ' 件，请先下架部分商品');
  }

  // ② 图片：张数 → 单张上限 → 合计上限
  const images = Array.isArray(draft.images) ? draft.images : [];
  if (images.length < IDLE_LIMITS.IMAGES_MIN) return error('IDLE_IMAGES_REQUIRED', 'images', '至少上传 1 张商品图片');
  if (images.length > IDLE_LIMITS.IMAGES_MAX) return error('IDLE_IMAGES_TOO_MANY', 'images', '最多上传 ' + IDLE_LIMITS.IMAGES_MAX + ' 张商品图片');
  for (const image of images) {
    if (imageBytesOf(image) > IDLE_LIMITS.IMAGE_MAX_BYTES) {
      return error('IDLE_IMAGE_TOO_LARGE', 'images', '单张图片超过 150KB，请换一张更小的图');
    }
  }
  if (totalImageBytes(images) > IDLE_LIMITS.IMAGE_TOTAL_MAX_BYTES) {
    return error('IDLE_IMAGES_TOO_HEAVY', 'images', '图片占用过大，请减少张数或换更小的图');
  }

  // ③ 标题
  const title = String(draft.title || '').trim();
  if (!title) return error('IDLE_TITLE_REQUIRED', 'title', '请填写商品标题');
  if (title.length > IDLE_LIMITS.TITLE_MAX) {
    return error('IDLE_TITLE_TOO_LONG', 'title', '标题最多 ' + IDLE_LIMITS.TITLE_MAX + ' 个字');
  }

  // ④ 分类 / 单位
  if (!String(draft.categoryId || '')) return error('IDLE_CATEGORY_REQUIRED', 'categoryId', '请选择商品分类');
  if (IDLE_UNITS.indexOf(String(draft.unit || '')) < 0) {
    return error('IDLE_UNIT_REQUIRED', 'unit', '请选择商品单位（' + IDLE_UNITS.join(' / ') + '）');
  }

  // ⑤ 售价（必填，>0）
  const priceCents = Number(draft.priceCents);
  if (!Number.isInteger(priceCents) || priceCents <= 0) {
    return error('IDLE_PRICE_INVALID', 'priceCents', '售价必须大于 0（精确到分）');
  }

  // ⑥ 当初购买价（选填，填了就必须 >0）
  const rawPurchase = draft.purchasePriceCents;
  if (rawPurchase !== null && rawPurchase !== undefined && rawPurchase !== '') {
    const purchaseCents = Number(rawPurchase);
    if (!Number.isInteger(purchaseCents) || purchaseCents <= 0) {
      return error('IDLE_PURCHASE_INVALID', 'purchasePriceCents', '当初购买价必须大于 0（精确到分）');
    }
  }

  // ⑦ 使用时长（必选）
  if (draft.usedDays === null || draft.usedDays === undefined || draft.usedDays === '') {
    return error('IDLE_DURATION_REQUIRED', 'usedDays', '请选择使用时长');
  }
  const usedDays = Number(draft.usedDays);
  if (!Number.isInteger(usedDays) || usedDays < 0) {
    return error('IDLE_DURATION_REQUIRED', 'usedDays', '请选择使用时长');
  }

  // ⑧ 成色与描述（选填，≤200 字）
  if (String(draft.condition || '').length > IDLE_LIMITS.CONDITION_MAX) {
    return error('IDLE_CONDITION_TOO_LONG', 'condition', '成色与描述最多 ' + IDLE_LIMITS.CONDITION_MAX + ' 字');
  }

  return null;
}

/* ------------------------------------------------------------------ *
 * 五、商品记录构造（写入 sxg:products 的唯一结构）
 * ------------------------------------------------------------------ */

/**
 * 草稿 → 商品记录（**不含 id**，id 由 mock-api 的唯一写入口生成）
 *
 * 与 B 端批次的区别（字段级）：
 *   · 单规格：`specs` 只有一条 `单规格`，`specLabel='规格'`
 *   · 无批次：`sale.mode='simple'`，不写 batches / 批次货号 / 合格证明 / 检测机构
 *   · 记 `sellerType='consumer'`，与生产端入库的商品区分开
 *
 * @param {object} draft
 * @param {{ sellerId?:string, now?:number, categoryName?:string }} [options]
 */
export function buildIdleProductRecord(draft = {}, options = {}) {
  const title = String(draft.title || '').trim();
  const categoryId = String(draft.categoryId || '');
  const unit = String(draft.unit || IDLE_UNITS[0]);
  const priceCents = Math.trunc(Number(draft.priceCents) || 0);
  const rawPurchase = draft.purchasePriceCents;
  const purchasePriceCents = rawPurchase === null || rawPurchase === undefined || rawPurchase === ''
    ? null
    : Math.trunc(Number(rawPurchase) || 0);
  const usedDays = Math.trunc(Number(draft.usedDays) || 0);
  const usedLabel = String(draft.usedLabel || usedLabelOf(usedDays) || '');
  const condition = String(draft.condition || '').trim();
  const images = (Array.isArray(draft.images) ? draft.images : []).filter(Boolean).slice(0, IDLE_LIMITS.IMAGES_MAX);
  const now = Math.trunc(Number(options.now) || Date.now());
  const subtitle = (condition || '个人闲置 · 使用 ' + usedLabel).slice(0, 60);
  const keywords = [];
  for (const word of [title, '闲置', unit, (options.categoryName || ''), condition.slice(0, 12)]) {
    const text = String(word || '').trim();
    if (text && keywords.indexOf(text) < 0) keywords.push(text);
  }

  return {
    title,
    subtitle,
    categoryId,
    brand: '',
    keywords: keywords.slice(0, 8),
    priceCents,
    // 原价：填了当初购买价就用它（商详划线价），没填则等于售价（不造假折扣）
    originPriceCents: purchasePriceCents || priceCents,
    sales: 0,
    tags: ['闲置'],
    emoji: '📦',
    stock: IDLE_LIMITS.STOCK_PER_LISTING,
    specLabel: '规格',
    // C 端限制：只允许单规格
    specs: [{ id: 's-idle', label: '单规格', priceDeltaCents: 0 }],
    dealId: null,
    rating: 0,
    desc: [
      condition || '个人闲置转手，' + usedLabel + '使用。',
      '出售单位：' + unit + ' · 单规格单件出售，不支持多规格与批次。',
      '演示环境：图片保存在本浏览器，不上传服务器；换设备或清缓存后不可见。',
    ],
    // —— C 端闲置专有字段（现有商品模型是对象扩展，直接容纳，无需改 schema）——
    sellerType: SELLER_TYPE.consumer,
    sellerId: String(options.sellerId || ''),
    images,
    purchasePriceCents,
    usedDays,
    usedLabel,
    condition,
    unit,
    sale: { mode: IDLE_SALE_MODE },
    createdAt: now,
    updatedAt: now,
  };
}

/** 在售（库存 > 0 的 C 端闲置）判定：列表页与配额检查复用同一口径 */
export function isIdleOnSale(product) {
  if (!product || typeof product !== 'object') return false;
  if (product.sellerType !== SELLER_TYPE.consumer) return false;
  return Math.trunc(Number(product.stock) || 0) > 0;
}

/** 统计 C 端在售数量 */
export function countIdleOnSale(products) {
  return (Array.isArray(products) ? products : []).filter(isIdleOnSale).length;
}

export default {
  IDLE_LIMITS,
  IDLE_UNITS,
  SELLER_TYPE,
  IDLE_SALE_MODE,
  IDLE_DEPRECIATION_CATEGORY,
  depreciationKeyOf,
  yuanToCents,
  centsToYuan,
  imageBytesOf,
  totalImageBytes,
  formatBytes,
  depreciationPriceOf,
  durationOfChip,
  validateIdleDraft,
  buildIdleProductRecord,
  isIdleOnSale,
  countIdleOnSale,
};
