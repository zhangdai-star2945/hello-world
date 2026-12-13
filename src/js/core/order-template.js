/**
 * 订单清单（模板）· 领域模型
 * ------------------------------------------------------------------
 * 产品文案叫「清单」，代码里统一叫 template。
 *
 * **核心原则：模板只存「商品引用 + 数量」，绝不存价格参与计算。**
 *   · `priceSnapshotCents` 仅用于「价格已变化」提示，不参与下单金额计算；
 *   · 调用模板一律按**当前价**（商详/购物车同一口径），避免下单价与商详不一致。
 *
 * 纯函数、零依赖：不碰 window / document / localStorage。
 */

export const TEMPLATE_LIMITS = {
  nameMin: 1,
  nameMax: 20,
  itemsMax: 50,
  qtyMin: 1,
  qtyMax: 99,
  /** 每人最多保存的清单数 */
  countMax: 30,
};

/** 归一化名称：trim + 折叠空白 */
export function normalizeTemplateName(raw) {
  return String(raw === undefined || raw === null ? '' : raw).replace(/\s+/g, ' ').trim();
}

/** 名称校验：返回 null 或 { field, message } */
export function validateTemplateName(raw) {
  const name = normalizeTemplateName(raw);
  if (name.length < TEMPLATE_LIMITS.nameMin) {
    return { field: 'name', message: '清单名称必填' };
  }
  if (name.length > TEMPLATE_LIMITS.nameMax) {
    return { field: 'name', message: '清单名称不超过 ' + TEMPLATE_LIMITS.nameMax + ' 字' };
  }
  return null;
}

/**
 * 从购物车行生成模板条目：
 * **只保留商品引用 + 数量 + 展示快照**；`priceSnapshotCents` 仅供「价格已变化」对比。
 */
export function templateItemOf(line, product) {
  const source = line || {};
  const meta = product || {};
  const qty = Math.max(TEMPLATE_LIMITS.qtyMin, Math.trunc(Number(source.qty) || 1));
  const spec = ((meta.specs || []).find((entry) => entry && entry.id === source.specId)) || {};
  return {
    productId: String(source.productId || ''),
    specId: String(source.specId || ''),
    qty,
    // —— 以下仅作展示快照，**不参与定价** ——
    titleSnapshot: String(source.title || meta.title || ''),
    specSnapshot: String(source.specLabel || spec.label || ''),
    emoji: String(meta.emoji || '🛍️'),
    coverColor: String(meta.coverColor || ''),
    priceSnapshotCents: Number.isFinite(Number(source.unitPriceCents))
      ? Math.trunc(Number(source.unitPriceCents))
      : (Number.isFinite(Number(source.priceCents)) ? Math.trunc(Number(source.priceCents)) : null),
  };
}

/** 校验整份模板（名称 + 条目） */
export function validateTemplate(draft) {
  const item = draft || {};
  const nameError = validateTemplateName(item.name);
  if (nameError) return nameError;
  const items = Array.isArray(item.items) ? item.items : [];
  if (!items.length) return { field: 'items', message: '清单里至少要有一件商品' };
  if (items.length > TEMPLATE_LIMITS.itemsMax) {
    return { field: 'items', message: '单个清单最多 ' + TEMPLATE_LIMITS.itemsMax + ' 种商品' };
  }
  for (const line of items) {
    if (!line || !line.productId) return { field: 'items', message: '清单条目缺少商品' };
    const qty = Number(line.qty);
    if (!Number.isInteger(qty) || qty < TEMPLATE_LIMITS.qtyMin || qty > TEMPLATE_LIMITS.qtyMax) {
      return { field: 'items', message: '单个商品数量须为 ' + TEMPLATE_LIMITS.qtyMin + '–' + TEMPLATE_LIMITS.qtyMax + ' 的整数' };
    }
  }
  return null;
}

/**
 * 调用模板时的逐项判定（纯函数，**不做任何价格计算**，只出提示与可加入数量）。
 *
 * @param {Array<object>} items 模板条目
 * @param {{ lookup:(productId:string)=>object|null, priceOf:(productId:string,specId:string)=>number|null,
 *           availableOf:(productId:string,specId:string)=>number|null }} ctx
 * @returns {Array<{ productId, specId, qty, status, addQty, message, priceChanged, currentUnitPriceCents }>}
 */
export function planTemplateApply(items, ctx = {}) {
  const lookup = typeof ctx.lookup === 'function' ? ctx.lookup : () => null;
  const priceOf = typeof ctx.priceOf === 'function' ? ctx.priceOf : () => null;
  const availableOf = typeof ctx.availableOf === 'function' ? ctx.availableOf : () => null;

  return (Array.isArray(items) ? items : []).map((line) => {
    const productId = String((line && line.productId) || '');
    const specId = String((line && line.specId) || '');
    const wantQty = Math.max(TEMPLATE_LIMITS.qtyMin, Math.trunc(Number(line && line.qty) || 1));
    const product = lookup(productId);
    const base = {
      productId,
      specId,
      qty: wantQty,
      titleSnapshot: String((line && line.titleSnapshot) || ''),
      specSnapshot: String((line && line.specSnapshot) || ''),
      priceChanged: false,
      currentUnitPriceCents: null,
      addQty: 0,
    };

    // ① 已下架 / 已删除
    if (!product || product.status === 'offline' || product.listed === false) {
      return { ...base, status: 'unavailable', message: '商品已下架' };
    }

    const available = availableOf(productId, specId);
    const remaining = Number.isFinite(Number(available)) ? Math.max(0, Math.trunc(Number(available))) : null;

    // ③ 售罄
    if (remaining !== null && remaining <= 0) {
      return { ...base, status: 'sold-out', message: '已售罄' };
    }

    // ② 库存不足：数量夹到上限
    let addQty = wantQty;
    let message = '';
    let status = 'ok';
    if (remaining !== null && remaining < wantQty) {
      addQty = remaining;
      status = 'clamped';
      message = '仅剩 ' + remaining + ' 件';
    }

    // 价格变化提示（只提示，不参与计算）
    const current = priceOf(productId, specId);
    const currentCents = Number.isFinite(Number(current)) ? Math.trunc(Number(current)) : null;
    const snapshot = Number(line && line.priceSnapshotCents);
    const priceChanged = Number.isFinite(snapshot) && currentCents !== null && snapshot !== currentCents;

    return {
      ...base,
      addQty,
      status,
      message: message || (priceChanged ? '价格已变化' : ''),
      priceChanged,
      currentUnitPriceCents: currentCents,
    };
  });
}

/** 汇总：是否全部不可用（用于「该清单内商品均已不可购买」） */
export function applySummary(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const usable = list.filter((row) => row.addQty > 0 && row.status !== 'unavailable' && row.status !== 'sold-out');
  return {
    total: list.length,
    usable: usable.length,
    unavailable: list.filter((row) => row.status === 'unavailable').length,
    soldOut: list.filter((row) => row.status === 'sold-out').length,
    clamped: list.filter((row) => row.status === 'clamped').length,
    priceChanged: list.filter((row) => row.priceChanged).length,
    allUnavailable: list.length > 0 && usable.length === 0,
    addQty: usable.reduce((sum, row) => sum + row.addQty, 0),
  };
}

export default {
  TEMPLATE_LIMITS,
  normalizeTemplateName,
  validateTemplateName,
  templateItemOf,
  validateTemplate,
  planTemplateApply,
  applySummary,
};
