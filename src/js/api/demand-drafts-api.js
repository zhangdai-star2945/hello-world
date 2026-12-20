/**
 * 待发布需求草稿（AI 定期购未匹配商品时的转存出口）· sidecar `sxg:demand-drafts`
 * 仅本地演示；发布时复用 bountyApi.publishBounty（保留原发布校验/守卫）。
 */
import { local } from './storage.js';
import { currentUser } from './bounty-store.js';
import { DEMAND_UNITS, DEMAND_LIMITS } from '../core/demand-constants.js';
import bountyApi from './bounty-api.js';

export const DEMAND_DRAFTS_KEY = 'sxg:demand-drafts';
const ok = (data) => ({ ok: true, data, error: null });
const fail = (code, message, extra) => ({ ok: false, data: null, error: { code, message, ...(extra || {}) } });
const readAll = () => { const list = local.get(DEMAND_DRAFTS_KEY, []); return Array.isArray(list) ? list : []; };
const writeAll = (list) => local.set(DEMAND_DRAFTS_KEY, list);
const intOf = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.trunc(n) : NaN; };

function normalizeDraft(input = {}) {
  return {
    title: String(input.title === undefined || input.title === null ? '' : input.title).trim(),
    description: String(input.description || '').trim(),
    categoryId: String(input.categoryId || '').trim(),
    categoryName: String(input.categoryName || '').trim(),
    targetQty: intOf(input.targetQty !== undefined ? input.targetQty : input.qty),
    targetUnit: String(input.targetUnit !== undefined ? input.targetUnit : (input.unit || '')).trim(),
    targetPriceCents: intOf(input.targetPriceCents !== undefined ? input.targetPriceCents : input.priceCents),
    region: String(input.region || '').trim(),
    deliveryDeadline: input.deliveryDeadline === undefined || input.deliveryDeadline === null || input.deliveryDeadline === '' ? null : Number(input.deliveryDeadline),
  };
}

function validateDraft(draft) {
  if (draft.title.length < DEMAND_LIMITS.titleMin || draft.title.length > DEMAND_LIMITS.titleMax) return { field: 'title', message: '需求标题需 ' + DEMAND_LIMITS.titleMin + '–' + DEMAND_LIMITS.titleMax + ' 字' };
  if (draft.description.length > DEMAND_LIMITS.descMax) return { field: 'description', message: '描述不超过 ' + DEMAND_LIMITS.descMax + ' 字' };
  if (!draft.categoryId) return { field: 'categoryId', message: '请选择分类' };
  if (!Number.isInteger(draft.targetQty) || draft.targetQty < 1 || draft.targetQty > DEMAND_LIMITS.qtyMax) return { field: 'targetQty', message: '数量需为 1–' + DEMAND_LIMITS.qtyMax + ' 的整数' };
  if (DEMAND_UNITS.indexOf(draft.targetUnit) < 0) return { field: 'targetUnit', message: '单位只能是：' + DEMAND_UNITS.join(' / ') };
  if (!Number.isInteger(draft.targetPriceCents) || draft.targetPriceCents < 1 || draft.targetPriceCents > DEMAND_LIMITS.priceMaxCents) return { field: 'targetPriceCents', message: '预算需大于 0 且不超过 1000000 元' };
  if (draft.region.length > DEMAND_LIMITS.regionMax) return { field: 'region', message: '地区不超过 ' + DEMAND_LIMITS.regionMax + ' 字' };
  if (draft.deliveryDeadline !== null && !Number.isFinite(draft.deliveryDeadline)) return { field: 'deliveryDeadline', message: '交付日期不合法' };
  return null;
}

/** 列出当前登录用户的待发布需求草稿 */
export function listDemandDrafts() {
  const user = currentUser();
  if (!user) return fail('UNAUTHORIZED', '请先登录');
  const list = readAll().filter((item) => item && item.userId === user.id).slice().sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt));
  return ok({ list });
}
export function getDemandDraft(id) {
  const user = currentUser();
  if (!user) return fail('UNAUTHORIZED', '请先登录');
  const hit = readAll().find((item) => item && item.id === String(id) && item.userId === user.id) || null;
  return hit ? ok({ draft: hit }) : fail('DRAFT_NOT_FOUND', '草稿不存在或已删除');
}
/** 新增或更新（带 id 则更新）；保存前做与原发布一致的基础校验 */
export function saveDemandDraft(input = {}) {
  const user = currentUser();
  if (!user) return fail('UNAUTHORIZED', '请先登录');
  const all = readAll();
  const now = Date.now();
  const existing = input.id ? all.find((item) => item.id === String(input.id) && item.userId === user.id) : null;
  if (input.id && !existing) return fail('DRAFT_NOT_FOUND', '草稿不存在或已删除');
  const merged = normalizeDraft({ ...(existing || {}), ...input });
  const error = validateDraft(merged);
  if (error) return fail('DRAFT_INVALID', error.message, { field: error.field });
  let record;
  let next;
  if (existing) {
    record = { ...existing, ...merged, updatedAt: now };
    next = all.map((item) => (item.id === record.id ? record : item));
  } else {
    const id = 'DD' + now + '-' + (all.length + 1);
    record = { id, userId: user.id, ...merged, source: String(input.source || 'plan-import'), createdAt: now, updatedAt: now };
    next = all.concat([record]);
  }
  writeAll(next);
  return ok({ draft: record });
}
export function updateDemandDraft(id, patch = {}) {
  return saveDemandDraft({ ...patch, id: String(id || '') });
}
export function deleteDemandDraft(id) {
  const user = currentUser();
  if (!user) return fail('UNAUTHORIZED', '请先登录');
  const all = readAll();
  const hit = all.find((item) => item && item.id === String(id) && item.userId === user.id);
  if (!hit) return fail('DRAFT_NOT_FOUND', '草稿不存在或已删除');
  writeAll(all.filter((item) => item.id !== hit.id));
  return ok({ id: hit.id });
}
/** 发布草稿：转成正式悬赏需求（bountyApi.publishBounty），成功后从草稿箱移除 */
export async function publishDemandDraft(id) {
  const user = currentUser();
  if (!user) return fail('UNAUTHORIZED', '请先登录');
  const all = readAll();
  const hit = all.find((item) => item && item.id === String(id) && item.userId === user.id);
  if (!hit) return fail('DRAFT_NOT_FOUND', '草稿不存在或已删除');
  const payload = {
    title: hit.title, description: hit.description, categoryId: hit.categoryId,
    targetQty: hit.targetQty, targetUnit: hit.targetUnit, targetPriceCents: hit.targetPriceCents,
    region: hit.region, deliveryDeadline: hit.deliveryDeadline === null ? undefined : hit.deliveryDeadline,
  };
  const result = await bountyApi.publishBounty(payload);
  if (!result.ok) return result;
  writeAll(readAll().filter((item) => item.id !== hit.id));
  return result;
}

export default { listDemandDrafts, getDemandDraft, saveDemandDraft, updateDemandDraft, deleteDemandDraft, publishDemandDraft, DEMAND_DRAFTS_KEY };
