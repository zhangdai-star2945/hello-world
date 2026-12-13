/**
 * 需求悬赏单 · 校验与排序（纯函数）
 * ------------------------------------------------------------------
 * ① 发布草稿校验 `validateDraft`（标题/数量/单价/分类/单位/交付期）
 * ② 提案校验 `validateProposal`（单价/可供数量/交付天数/说明长度）
 * ③ 提案展示排序 `compareProposal`（先价格升序，再交付天数升序）
 * ④ 默认有效期 `expiresAtOf`
 * 需要「现在」的地方一律由调用方传 now。
 */

import { DEMAND_LIMITS, DEMAND_UNITS } from './demand-constants.js';

const DAY_MS = 86400000;

/** 校验草稿（纯函数）：返回第一条错误或 null */
export function validateDraft(draft, options = {}) {
  const item = draft || {};
  const now = Number(options.now) || 0;
  const categoryIds = Array.isArray(options.categoryIds) ? options.categoryIds : null;

  const title = String(item.title || '').trim();
  if (title.length < DEMAND_LIMITS.titleMin || title.length > DEMAND_LIMITS.titleMax) {
    return { field: 'title', message: '标题必填，且不超过 ' + DEMAND_LIMITS.titleMax + ' 字' };
  }
  const desc = String(item.description || '').trim();
  if (desc.length > DEMAND_LIMITS.descMax) {
    return { field: 'description', message: '描述不超过 ' + DEMAND_LIMITS.descMax + ' 字' };
  }
  const qty = Number(item.targetQty);
  if (!Number.isInteger(qty) || qty < 1 || qty > DEMAND_LIMITS.qtyMax) {
    return { field: 'targetQty', message: '数量必须是 ≥1 的整数' };
  }
  const priceCents = Number(item.targetPriceCents);
  if (!Number.isInteger(priceCents) || priceCents <= 0 || priceCents > DEMAND_LIMITS.priceMaxCents) {
    return { field: 'targetPriceCents', message: '期望单价必须大于 0（精确到分）' };
  }
  const categoryId = String(item.categoryId || '');
  if (!categoryId) return { field: 'categoryId', message: '请选择分类' };
  if (categoryIds && categoryIds.indexOf(categoryId) < 0) {
    return { field: 'categoryId', message: '分类不在现有分类中' };
  }
  const unit = String(item.targetUnit || '');
  if (DEMAND_UNITS.indexOf(unit) < 0) {
    return { field: 'targetUnit', message: '计量单位只能是：' + DEMAND_UNITS.join(' / ') };
  }
  const region = String(item.region || '').trim();
  if (region.length > DEMAND_LIMITS.regionMax) {
    return { field: 'region', message: '期望地区不超过 ' + DEMAND_LIMITS.regionMax + ' 字' };
  }
  // 交付期：可空；填了必须是未来日期（按「当天结束」比较，避免同一天被误判过去）
  if (item.deliveryDeadline !== undefined && item.deliveryDeadline !== null && item.deliveryDeadline !== '') {
    const deadline = Number(item.deliveryDeadline);
    if (!Number.isFinite(deadline)) return { field: 'deliveryDeadline', message: '交付日期格式不正确' };
    if (now && deadline < now - DAY_MS) {
      return { field: 'deliveryDeadline', message: '交付日期必须是未来日期' };
    }
  }
  return null;
}

/**
 * 校验提案（纯函数）：单价 / 可供数量 / 交付天数 / 说明
 * @returns {null | {field:string, message:string}}
 */
export function validateProposal(payload = {}) {
  const item = payload || {};
  const priceCents = Number(item.priceCents);
  if (!Number.isInteger(priceCents) || priceCents <= 0 || priceCents > DEMAND_LIMITS.proposalPriceMaxCents) {
    return { field: 'priceCents', message: '方案单价必须大于 0（精确到分）' };
  }
  const qty = Number(item.qty);
  if (!Number.isInteger(qty) || qty < 1 || qty > DEMAND_LIMITS.proposalQtyMax) {
    return { field: 'qty', message: '可供数量必须是 ≥1 的整数' };
  }
  const days = Number(item.deliveryDays);
  if (!Number.isInteger(days) || days < 1 || days > DEMAND_LIMITS.deliveryDaysMax) {
    return { field: 'deliveryDays', message: '交付天数必须是 1–' + DEMAND_LIMITS.deliveryDaysMax + ' 的整数' };
  }
  const note = String(item.note || '').trim();
  if (note.length > DEMAND_LIMITS.proposalNoteMax) {
    return { field: 'note', message: '方案说明不超过 ' + DEMAND_LIMITS.proposalNoteMax + ' 字' };
  }
  return null;
}

/** 提案展示排序：先价格升序，再交付天数升序（需求方「按价格 / 交付期排序」） */
export function compareProposal(a, b) {
  const priceA = Number(a && a.priceCents) || 0;
  const priceB = Number(b && b.priceCents) || 0;
  if (priceA !== priceB) return priceA - priceB;
  const daysA = Number(a && a.deliveryDays) || 0;
  const daysB = Number(b && b.deliveryDays) || 0;
  if (daysA !== daysB) return daysA - daysB;
  return 0;
}

/** 默认有效期（毫秒）：createdAt + ttlDays */
export function expiresAtOf(createdAt, ttlDays = DEMAND_LIMITS.ttlDays) {
  const base = Number(createdAt);
  const days = Number(ttlDays) || DEMAND_LIMITS.ttlDays;
  return (Number.isFinite(base) ? base : 0) + days * DAY_MS;
}

export default { validateDraft, validateProposal, compareProposal, expiresAtOf };
