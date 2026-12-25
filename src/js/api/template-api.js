/**
 * 订单清单（模板）· 数据服务
 * ------------------------------------------------------------------
 * 存储键：`sxg:order-templates:<uid>`（每人一份）
 * 契约：所有方法返回 { ok, data, error }，失败 resolve 不 throw。
 *
 * **核心原则**：模板只存「商品引用 + 数量」。调用时一律取**当前价**，
 * 保存时的价格快照（priceSnapshotCents）只用于「价格已变化」提示。
 */

import { STORAGE_KEYS } from '../core/constants.js';
import { local } from './storage.js';
import api from './mock-api.js';
import planApi from './plan-api.js';
import { TEMPLATE_ATTRIBUTION_PREFIX } from './consumer-eligibility-api.js';
import {
  TEMPLATE_LIMITS,
  applySummary,
  normalizeTemplateName,
  planTemplateApply,
  templateItemOf,
  validateTemplate,
} from '../core/order-template.js';

const ok = (data) => ({ ok: true, data, error: null });
const fail = (code, message, extra) => ({ ok: false, data: null, error: { code, message, ...(extra || {}) } });

function currentUserId() {
  const session = local.get(STORAGE_KEYS.session, null);
  const userId = session && (session.userId || session.uid);
  return userId ? String(userId) : '';
}

function keyOf(userId) {
  return 'sxg:order-templates:' + userId;
}

function readAll(userId) {
  const list = local.get(keyOf(userId), []);
  return Array.isArray(list) ? list : [];
}

function writeAll(userId, list) {
  local.set(keyOf(userId), (Array.isArray(list) ? list : []).slice(0, TEMPLATE_LIMITS.countMax));
}

/* ------------------------------------------------------------------ *
 * 清单归因（R4 · 长期自用资格唯一清单侧依据）
 * 存储：sxg:template-attribution:<userId> = 追加式记录数组（最新在后，上限 TEMPLATE_ATTRIBUTION_MAX 条）
 *   { templateId, templateName, templateCreatedAt, appliedAt, itemsSnapshot:[{productId,specId,qty}], source }
 * source：created（创建清单）| apply-cart（加入购物车成功）| use-for-plan（用于定期购）| weekly-auto-plan（一键转每周自动，ok 即记录）
 * 口径：每次「创建/成功应用」都追加一条带 appliedAt 的归因快照（保留历史时间锚点，便于后续多笔真实订单分别匹配）；
 *       归因本身不构成资格，只有其后真实已支付未全额退款订单行覆盖快照才计数；useCount 仅展示，不参与资格。
 * ------------------------------------------------------------------ */
export { TEMPLATE_ATTRIBUTION_PREFIX };
export const TEMPLATE_ATTRIBUTION_MAX = 300;
const attributionKeyOf = (userId) => TEMPLATE_ATTRIBUTION_PREFIX + userId;

/** 只读：某用户的全部清单归因记录（按写入顺序，旧→新） */
export function readTemplateAttributions(userId) {
  const uid = String(userId || '');
  if (!uid) return [];
  const raw = local.get(attributionKeyOf(uid), []);
  return Array.isArray(raw) ? raw.filter((item) => item && typeof item === 'object') : [];
}

function attributionSnapshot(items) {
  return (Array.isArray(items) ? items : []).map((item) => ({
    productId: String((item && item.productId) || '').trim(),
    specId: String((item && item.specId) || '').trim(),
    qty: Math.max(1, Math.trunc(Number(item && item.qty) || 1)),
  }));
}

/**
 * 追加一条清单归因记录（同步；仅在用户已登录且确有清单时调用）。
 * 若同一模板本次 itemsSnapshot 与最近一条不同：仍追加新记录（快照随实际应用的可购行更新），旧记录保留供历史订单匹配。
 */
export function recordTemplateAttribution(userId, template, snapshot, source = 'apply', now = Date.now()) {
  const uid = String(userId || '');
  if (!uid || !template || !template.id) return null;
  const at = Number.isFinite(Number(now)) && Number(now) > 0 ? Number(now) : Date.now();
  const createdAt = Number(template.createdAt);
  const record = {
    templateId: String(template.id),
    templateName: String(template.name || ''),
    templateCreatedAt: Number.isFinite(createdAt) && createdAt > 0 ? createdAt : at,
    appliedAt: at,
    itemsSnapshot: attributionSnapshot(snapshot),
    source: String(source || 'apply'),
  };
  const list = readTemplateAttributions(uid);
  list.push(record);
  local.set(attributionKeyOf(uid), list.slice(-TEMPLATE_ATTRIBUTION_MAX));
  return record;
}

/** 列出我的清单（最近使用优先，其次更新时间） */
export async function listTemplates() {
  const userId = currentUserId();
  if (!userId) return fail('LOGIN_REQUIRED', '请先登录');
  const list = readAll(userId).slice().sort((a, b) => {
    const usedA = Number(a.lastUsedAt) || 0;
    const usedB = Number(b.lastUsedAt) || 0;
    if (usedA !== usedB) return usedB - usedA;
    return (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0);
  });
  return ok({ list, total: list.length });
}

/** 单个清单 */
export async function getTemplate(id) {
  const userId = currentUserId();
  if (!userId) return fail('LOGIN_REQUIRED', '请先登录');
  const found = readAll(userId).find((item) => item && item.id === String(id));
  if (!found) return fail('TEMPLATE_NOT_FOUND', '清单不存在或已删除');
  return ok({ template: found });
}

/**
 * 从购物车当前选中行保存为清单
 * @param {{ name:string }} payload
 */
export async function saveTemplateFromCart(payload = {}) {
  const userId = currentUserId();
  if (!userId) return fail('LOGIN_REQUIRED', '请先登录');
  const cart = await api.getCart();
  if (!cart.ok) return fail(cart.error.code, cart.error.message);
  const lines = (cart.data.lines || []).filter((line) => line.selected !== false);
  if (!lines.length) return fail('CART_EMPTY', '购物车里没有可保存的商品');
  const productsResult = await api.getProducts({});
  const index = new Map(
    (productsResult.ok ? productsResult.data.list : []).map((product) => [product.id, product]),
  );
  // 行里已带 unitPriceCents / priceCents（当前价快照），只用于「价格已变化」对比
  const items = lines.map((line) => templateItemOf(line, index.get(line.productId)));
  return createTemplate({ name: payload.name, items });
}

/** 新建清单（也可供「直接把某组商品存成清单」复用） */
export async function createTemplate(payload = {}) {
  const userId = currentUserId();
  if (!userId) return fail('LOGIN_REQUIRED', '请先登录');
  const list = readAll(userId);
  if (list.length >= TEMPLATE_LIMITS.countMax) {
    return fail('TEMPLATE_LIMIT', '最多保存 ' + TEMPLATE_LIMITS.countMax + ' 份清单，请先删除一些');
  }
  const now = Date.now();
  const draft = {
    name: normalizeTemplateName(payload.name),
    items: Array.isArray(payload.items) ? payload.items : [],
  };
  const error = validateTemplate(draft);
  if (error) return fail('TEMPLATE_INVALID', error.message, { field: error.field });

  const template = {
    id: 'TP' + now + String(Math.random()).slice(2, 5),
    name: draft.name,
    items: draft.items.map((line) => ({
      productId: String(line.productId || ''),
      specId: String(line.specId || ''),
      qty: Math.trunc(Number(line.qty) || 1),
      titleSnapshot: String(line.titleSnapshot || ''),
      specSnapshot: String(line.specSnapshot || ''),
      emoji: String(line.emoji || '🛍️'),
      coverColor: String(line.coverColor || ''),
      priceSnapshotCents: Number.isFinite(Number(line.priceSnapshotCents)) ? Math.trunc(Number(line.priceSnapshotCents)) : null,
    })),
    createdAt: now,
    updatedAt: now,
    useCount: 0,
    lastUsedAt: null,
  };
  writeAll(userId, [template].concat(list));
  // R4：创建清单即写一条归因（appliedAt=createdAt；之后订单须晚于它并覆盖清单条目）
  recordTemplateAttribution(userId, template, template.items, 'created', now);
  return ok({ template });
}

/** 重命名 */
export async function renameTemplate(id, name) {
  const userId = currentUserId();
  if (!userId) return fail('LOGIN_REQUIRED', '请先登录');
  const list = readAll(userId);
  const index = list.findIndex((item) => item && item.id === String(id));
  if (index < 0) return fail('TEMPLATE_NOT_FOUND', '清单不存在或已删除');
  const draft = { name, items: list[index].items };
  const error = validateTemplate(draft);
  if (error && error.field === 'name') return fail('TEMPLATE_INVALID', error.message, { field: 'name' });
  const next = {
    ...list[index],
    name: normalizeTemplateName(name),
    updatedAt: Date.now(),
  };
  const copy = list.slice();
  copy[index] = next;
  writeAll(userId, copy);
  return ok({ template: next });
}

/** 删除 */
export async function deleteTemplate(id) {
  const userId = currentUserId();
  if (!userId) return fail('LOGIN_REQUIRED', '请先登录');
  const list = readAll(userId);
  const next = list.filter((item) => item && item.id !== String(id));
  if (next.length === list.length) return fail('TEMPLATE_NOT_FOUND', '清单不存在或已删除');
  writeAll(userId, next);
  return ok({ removed: String(id), total: next.length });
}

/**
 * 逐项判定（不写库）：已下架 / 售罄 / 库存不足 / 价格变化
 * 供页面在「加入购物车」与「用于定期购」之前预览。
 */
export async function previewTemplate(id) {
  const userId = currentUserId();
  if (!userId) return fail('LOGIN_REQUIRED', '请先登录');
  const found = readAll(userId).find((item) => item && item.id === String(id));
  if (!found) return fail('TEMPLATE_NOT_FOUND', '清单不存在或已删除');
  const productsResult = await api.getProducts({});
  const list = productsResult.ok ? productsResult.data.list : [];
  const index = new Map(list.map((product) => [product.id, product]));
  const rows = planTemplateApply(found.items, {
    lookup: (productId) => index.get(productId) || null,
    priceOf: (productId, specId) => {
      const product = index.get(productId);
      if (!product) return null;
      const spec = ((product.specs || []).find((entry) => entry.id === specId)) || {};
      const base = Number(product.priceCents) || 0;
      return base + (Number(spec.priceDeltaCents) || 0);
    },
    availableOf: (productId, specId) => {
      const product = index.get(productId);
      if (!product) return null;
      const perSpec = (product.sale && product.sale.perSpec) || [];
      const wanted = specId || ((product.specs && product.specs[0] && product.specs[0].id) || '');
      const entry = perSpec.find((item) => item.specId === wanted) || (perSpec.length === 1 ? perSpec[0] : null);
      if (entry) return Math.max(0, Number(entry.remaining) || 0);
      return Math.max(0, Number(product.stockAvailable !== undefined ? product.stockAvailable : product.stock) || 0);
    },
  });
  return ok({ template: found, rows, summary: applySummary(rows) });
}

/** 调用模板 → 加入购物车（一律按当前价，价格快照不参与计算） */
export async function applyTemplateToCart(id) {
  const preview = await previewTemplate(id);
  if (!preview.ok) return preview;
  const { template, rows, summary } = preview.data;
  if (summary.allUnavailable) {
    return fail('TEMPLATE_EMPTY', '该清单内商品均已不可购买');
  }
  const added = [];
  const failed = [];
  for (const row of rows) {
    if (row.addQty <= 0) {
      failed.push(row);
      continue;
    }
    const result = await api.addToCart({ productId: row.productId, specId: row.specId, qty: row.addQty });
    if (result.ok) added.push({ ...row, addedQty: row.addQty });
    else failed.push({ ...row, message: result.error.message });
  }
  if (added.length) {
    await markUsed(id);
    // R4：按本次真实加入购物车的可购行（数量=实际加入数量）写归因快照
    recordTemplateAttribution(currentUserId(), template, added.map((row) => ({ productId: row.productId, specId: row.specId, qty: row.addedQty || row.addQty })), 'apply-cart');
  }
  return ok({ added, failed, summary });
}

/** 调用模板 → 直接用于定期购（返回可填充的条目，由计划编辑页填表） */
export async function useTemplateForPlan(id) {
  const preview = await previewTemplate(id);
  if (!preview.ok) return preview;
  const { template, rows, summary } = preview.data;
  if (summary.allUnavailable) {
    return fail('TEMPLATE_EMPTY', '该清单内商品均已不可购买');
  }
  const items = rows
    .filter((row) => row.addQty > 0)
    .map((row) => ({ productId: row.productId, specId: row.specId, qty: row.addQty }));
  if (!items.length) return fail('TEMPLATE_EMPTY', '该清单内商品均已不可购买');
  await markUsed(id);
  // R4：用于定期购成功 → 记归因（数量=可购行夹取后的数量）
  recordTemplateAttribution(currentUserId(), template, items, 'use-for-plan');
  return ok({ items, rows, summary });
}

/**
 * 清单复购 · 一键设为每周自动定期购（消费者保障）
 * 对清单内「当前可购」的每个 SKU 创建无条件 + 自动下单 + 每周计划：
 * - 预算/自动上限 = 当期目录（规格）价 × 数量（保价上限口径；可随时在定期购页暂停/取消）；
 * - 若清单内商品全部不可购 → 返回 TEMPLATE_EMPTY 错误提示；
 * - 已存在相同的每周无条件自动计划 / 清单内重复 / 达计划上限 → 由 plan-api 跳过并带原因说明；
 * - 仅当确实创建出新计划才记一次清单使用（useCount+1），避免重复点击虚增复购次数。
 */
export async function createWeeklyAutoPlansFromTemplate(id) {
  const preview = await previewTemplate(id);
  if (!preview.ok) return preview;
  const { template, rows, summary } = preview.data;
  const allRows = Array.isArray(rows) ? rows : [];
  const available = allRows.filter((row) => row.addQty > 0);
  if (summary.allUnavailable || !available.length) {
    return fail('TEMPLATE_EMPTY', '该清单内商品当前均不可购买，无法创建每周自动定期购');
  }
  const result = await planApi.createAutoPlansFromTemplateItems(
    available.map((row) => ({
      productId: row.productId,
      specId: row.specId,
      qty: row.addQty,
      titleSnapshot: row.titleSnapshot,
      currentUnitPriceCents: row.currentUnitPriceCents,
    })),
    { templateId: id, templateName: template.name },
  );
  if (!result.ok) return result;
  // R4：一键转每周自动定期购（成功应用清单）→ 记归因；即使本次因重复跳过未新建计划，也保留这次应用的时间锚点；
  // 归因本身不产生资格，仍须其后真实已支付订单行覆盖快照（plan 来源的自动订单满足条件同样可计入清单复购）。
  recordTemplateAttribution(currentUserId(), template, available.map((row) => ({ productId: row.productId, specId: row.specId, qty: row.addQty })), 'weekly-auto-plan');
  const skipped = (result.data.skipped || []).slice();
  for (const row of allRows) {
    if (row.addQty > 0) continue;
    skipped.push({
      productId: row.productId,
      specId: row.specId || '',
      title: row.titleSnapshot || row.productId,
      reason: '当前不可购买：' + (row.message || '已下架或售罄'),
    });
  }
  const failed = result.data.failed || [];
  const createdCount = result.data.createdCount;
  if (createdCount > 0) await markUsed(id);
  const parts = [];
  if (createdCount > 0) parts.push('已创建 ' + createdCount + ' 个每周自动定期购计划');
  else if (skipped.length) parts.push('未新建计划：' + skipped[0].reason + (skipped.length > 1 ? ' 等 ' + skipped.length + ' 项' : ''));
  if (createdCount > 0 && skipped.length) parts.push('跳过 ' + skipped.length + ' 项（' + skipped[0].reason + '）');
  if (failed.length) parts.push(failed.length + ' 项失败（' + failed[0].reason + '）');
  return ok({
    createdCount,
    created: result.data.created || [],
    skipped,
    failed,
    requested: result.data.requested,
    templateId: id,
    message: parts.join('；') || result.data.message || '清单内没有可创建的商品',
  });
}

/** 记录一次使用（useCount / lastUsedAt） */
export async function markUsed(id) {
  const userId = currentUserId();
  if (!userId) return fail('LOGIN_REQUIRED', '请先登录');
  const list = readAll(userId);
  const index = list.findIndex((item) => item && item.id === String(id));
  if (index < 0) return fail('TEMPLATE_NOT_FOUND', '清单不存在或已删除');
  const now = Date.now();
  const next = {
    ...list[index],
    useCount: (Number(list[index].useCount) || 0) + 1,
    lastUsedAt: now,
    updatedAt: now,
  };
  const copy = list.slice();
  copy[index] = next;
  writeAll(userId, copy);
  return ok({ template: next });
}

export const templateApi = {
  listTemplates,
  getTemplate,
  saveTemplateFromCart,
  createTemplate,
  renameTemplate,
  deleteTemplate,
  previewTemplate,
  applyTemplateToCart,
  useTemplateForPlan,
  createWeeklyAutoPlansFromTemplate,
  markUsed,
  recordTemplateAttribution,
  readTemplateAttributions,
  TEMPLATE_ATTRIBUTION_MAX,
  TEMPLATE_ATTRIBUTION_PREFIX,
};

export default templateApi;
