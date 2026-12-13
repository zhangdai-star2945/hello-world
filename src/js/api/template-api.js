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
  const { rows, summary } = preview.data;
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
  if (added.length) await markUsed(id);
  return ok({ added, failed, summary });
}

/** 调用模板 → 直接用于定期购（返回可填充的条目，由计划编辑页填表） */
export async function useTemplateForPlan(id) {
  const preview = await previewTemplate(id);
  if (!preview.ok) return preview;
  const { rows, summary } = preview.data;
  if (summary.allUnavailable) {
    return fail('TEMPLATE_EMPTY', '该清单内商品均已不可购买');
  }
  const items = rows
    .filter((row) => row.addQty > 0)
    .map((row) => ({ productId: row.productId, specId: row.specId, qty: row.addQty }));
  if (!items.length) return fail('TEMPLATE_EMPTY', '该清单内商品均已不可购买');
  await markUsed(id);
  return ok({ items, rows, summary });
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
  markUsed,
};

export default templateApi;
