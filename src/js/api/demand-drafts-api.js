/**
 * 待发布需求草稿 · sidecar `sxg:demand-drafts`（task-75 扩展）
 * - 草稿带 demandType（personal / enterprise）与 enterpriseDemand（企业专业草稿）；
 * - 旧草稿（无 demandType）迁移为 personal（旧 enterpriseDemand 字段保留到 legacyEnterpriseDemand 兼容字段）；
 * - 个人草稿沿用简易校验；企业草稿允许未完成（缺失必填用 missingItems 高亮），但附件/非法已填值仍校验；
 * - 发布时复用 bountyApi.publishBounty（身份/类型/企业必填/质量参数/附件全部严格校验）；补齐前不可发布；
 * - 本地存储配额不足时明确失败（DEMAND_ATTACHMENT_STORAGE_FULL）且不丢表单/不静默丢数据。
 */
import { local } from './storage.js';
import { currentUser } from './bounty-store.js';
import { DEMAND_UNITS, DEMAND_LIMITS } from '../core/demand-constants.js';
import bountyApi from './bounty-api.js';
import { getIdentity } from './identity-api.js';
import {
  DEMAND_TYPE_LABEL, enterpriseMissingItems, normalizeEnterpriseDemand, validateAttachments, localDateKey,
} from '../utils/enterprise-demand.js';

export const DEMAND_DRAFTS_KEY = 'sxg:demand-drafts';
const ok = (data) => ({ ok: true, data, error: null });
const fail = (code, message, extra) => ({ ok: false, data: null, error: { code, message, ...(extra || {}) } });
const intOf = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.trunc(n) : NaN; };
const trim = (v) => String(v === null || v === undefined ? '' : v).trim();

/** 读取全部草稿并幂等迁移旧草稿为个人草稿 */
function readAll() {
  const raw = local.get(DEMAND_DRAFTS_KEY, []);
  const list = Array.isArray(raw) ? raw : [];
  let changed = false;
  const next = list.map((item) => {
    if (!item || typeof item !== 'object') return item;
    let d = item;
    if (!d.demandType) {
      changed = true;
      const legacy = d.enterpriseDemand ? { ...d.enterpriseDemand } : null;
      d = { ...d, demandType: 'personal' };
      if (legacy) { d.legacyEnterpriseDemand = d.legacyEnterpriseDemand || legacy; delete d.enterpriseDemand; }
    }
    return d;
  });
  if (changed) local.set(DEMAND_DRAFTS_KEY, next);
  return next;
}
/** 原子写：local.set 返回 false（配额/禁用）时尝试回写旧值并返回 false，由调用方明确报错 */
function writeAll(list, previous) {
  const okSet = local.set(DEMAND_DRAFTS_KEY, list);
  if (okSet) return true;
  try { local.set(DEMAND_DRAFTS_KEY, Array.isArray(previous) ? previous : []); } catch (e) { /* ignore */ }
  return false;
}

function normalizeDraft(input = {}, existing = null, user = null) {
  const demandType = input.demandType === 'enterprise' ? 'enterprise' : (input.demandType === 'personal' ? 'personal' : ((existing && existing.demandType) || 'personal'));
  const qtyRaw = input.targetQty !== undefined ? input.targetQty : input.qty;
  const priceRaw = input.targetPriceCents !== undefined ? input.targetPriceCents : input.priceCents;
  const out = {
    title: trim(input.title),
    description: trim(input.description),
    categoryId: trim(input.categoryId),
    categoryName: trim(input.categoryName),
    targetQty: demandType === 'enterprise' ? (qtyRaw === '' || qtyRaw === null || qtyRaw === undefined ? null : intOf(qtyRaw)) : intOf(qtyRaw),
    targetUnit: trim(input.targetUnit !== undefined ? input.targetUnit : (input.unit || '')),
    targetPriceCents: demandType === 'enterprise' ? (priceRaw === '' || priceRaw === null || priceRaw === undefined ? null : intOf(priceRaw)) : intOf(priceRaw),
    region: trim(input.region),
    deliveryDeadline: input.deliveryDeadline === undefined || input.deliveryDeadline === null || input.deliveryDeadline === '' ? null : Number(input.deliveryDeadline),
    demandType,
    demandTypeLabel: DEMAND_TYPE_LABEL[demandType],
  };
  if (demandType === 'enterprise') {
    const edm = normalizeEnterpriseDemand(input.enterpriseDemand || {});
    // 从当前企业认证档案带入/补齐采购主体与开票默认值（已填值优先，绝不覆盖用户输入/解析结果）
    const idRes = user ? getIdentity() : null;
    const profile = idRes && idRes.ok ? idRes.data.enterprise.profile : null;
    if (profile) {
      const b = edm.buyer;
      if (!b.enterpriseName) b.enterpriseName = profile.enterpriseName || '';
      if (!b.creditCode) b.creditCode = profile.creditCode || '';
      if (!b.contactName) b.contactName = profile.contactName || '';
      if (!b.contactPhone) b.contactPhone = profile.contactPhone || '';
      if (!b.invoiceType) b.invoiceType = profile.invoiceType || '';
      if (!b.taxRate) b.taxRate = profile.taxRate || '';
      if (!b.taxRateNote) b.taxRateNote = profile.taxRateNote || '';
      if (!b.taxNo) b.taxNo = profile.taxNo || '';
      if (!b.bankInfo) b.bankInfo = profile.bankInfo || '';
      if (!b.region && !edm.delivery.region) { b.region = profile.region || ''; edm.delivery.region = b.region; }
      if (!edm.commercial.invoiceType) edm.commercial.invoiceType = b.invoiceType;
      if (!edm.commercial.taxRate) edm.commercial.taxRate = b.taxRate;
    }
    out.enterpriseDemand = edm;
    if (!out.region) out.region = edm.delivery.region || edm.buyer.region || '';
    if (!out.deliveryDeadline && edm.delivery.expectedDate) {
      const ms = new Date(edm.delivery.expectedDate + 'T23:59:59').getTime();
      out.deliveryDeadline = Number.isFinite(ms) ? ms : null;
    }
  } else if (existing && existing.legacyEnterpriseDemand) {
    out.legacyEnterpriseDemand = existing.legacyEnterpriseDemand;
  }
  return out;
}

/** 个人草稿沿用旧严格校验（既有测试口径：缺标题/非法单位/数量/预算被拒） */
function validatePersonalDraft(draft) {
  if (draft.title.length < DEMAND_LIMITS.titleMin || draft.title.length > DEMAND_LIMITS.titleMax) return { code: 'DRAFT_INVALID', field: 'title', message: '需求标题需 ' + DEMAND_LIMITS.titleMin + '–' + DEMAND_LIMITS.titleMax + ' 字' };
  if (draft.description.length > DEMAND_LIMITS.descMax) return { code: 'DRAFT_INVALID', field: 'description', message: '描述不超过 ' + DEMAND_LIMITS.descMax + ' 字' };
  if (!draft.categoryId) return { code: 'DRAFT_INVALID', field: 'categoryId', message: '请选择分类' };
  if (!Number.isInteger(draft.targetQty) || draft.targetQty < 1 || draft.targetQty > DEMAND_LIMITS.qtyMax) return { code: 'DRAFT_INVALID', field: 'targetQty', message: '数量需为 1–' + DEMAND_LIMITS.qtyMax + ' 的整数' };
  if (DEMAND_UNITS.indexOf(draft.targetUnit) < 0) return { code: 'DRAFT_INVALID', field: 'targetUnit', message: '单位只能是：' + DEMAND_UNITS.join(' / ') };
  if (!Number.isInteger(draft.targetPriceCents) || draft.targetPriceCents < 1 || draft.targetPriceCents > DEMAND_LIMITS.priceMaxCents) return { code: 'DRAFT_INVALID', field: 'targetPriceCents', message: '预算需大于 0 且不超过 1000000 元' };
  if (draft.region.length > DEMAND_LIMITS.regionMax) return { code: 'DRAFT_INVALID', field: 'region', message: '地区不超过 ' + DEMAND_LIMITS.regionMax + ' 字' };
  if (draft.deliveryDeadline !== null && !Number.isFinite(draft.deliveryDeadline)) return { code: 'DRAFT_INVALID', field: 'deliveryDeadline', message: '交付日期不合法' };
  return null;
}
/** 企业草稿：不做必填校验（允许未完成）；仅拒绝已填但越界/非法值，附件严格校验 */
function validateEnterpriseDraft(draft) {
  if (draft.title.length > DEMAND_LIMITS.titleMax) return { code: 'DRAFT_INVALID', field: 'title', message: '需求标题不超过 ' + DEMAND_LIMITS.titleMax + ' 字' };
  if (draft.description.length > DEMAND_LIMITS.descMax) return { code: 'DRAFT_INVALID', field: 'description', message: '描述不超过 ' + DEMAND_LIMITS.descMax + ' 字' };
  if (draft.categoryId && !draft.categoryName) { /* 手工/解析可只给 id */ }
  if (draft.targetQty !== null && draft.targetQty !== undefined && draft.targetQty !== '' && (!Number.isInteger(draft.targetQty) || draft.targetQty < 1 || draft.targetQty > DEMAND_LIMITS.qtyMax)) return { code: 'DRAFT_INVALID', field: 'targetQty', message: '数量需为 1–' + DEMAND_LIMITS.qtyMax + ' 的整数' };
  if (draft.targetUnit && DEMAND_UNITS.indexOf(draft.targetUnit) < 0) return { code: 'DRAFT_INVALID', field: 'targetUnit', message: '单位只能是：' + DEMAND_UNITS.join(' / ') };
  if (draft.targetPriceCents !== null && draft.targetPriceCents !== undefined && draft.targetPriceCents !== '' && (!Number.isInteger(draft.targetPriceCents) || draft.targetPriceCents < 1 || draft.targetPriceCents > DEMAND_LIMITS.priceMaxCents)) return { code: 'DRAFT_INVALID', field: 'targetPriceCents', message: '预算需大于 0 且不超过 1000000 元' };
  if (draft.region.length > 100) return { code: 'DRAFT_INVALID', field: 'region', message: '交付地区不超过 100 字' };
  if (draft.deliveryDeadline !== null && !Number.isFinite(draft.deliveryDeadline)) return { code: 'DRAFT_INVALID', field: 'deliveryDeadline', message: '交付日期不合法' };
  const edm = draft.enterpriseDemand || {};
  const att = validateAttachments(edm.attachments || []);
  if (!att.ok) return { code: att.code, field: att.field, message: att.message };
  if (edm.attachments && att.ok) edm.attachments = att.normalized;
  return null;
}

function personalMissingItems(draft) {
  const missing = [];
  if (draft.title.length < DEMAND_LIMITS.titleMin || draft.title.length > DEMAND_LIMITS.titleMax) missing.push({ field: 'title', label: '需求标题（2–40 字）', section: '个人需求' });
  if (!draft.categoryId) missing.push({ field: 'categoryId', label: '分类', section: '个人需求' });
  if (!Number.isInteger(draft.targetQty) || draft.targetQty < 1 || draft.targetQty > DEMAND_LIMITS.qtyMax) missing.push({ field: 'targetQty', label: '需求数量（1–999999 整数）', section: '个人需求' });
  if (DEMAND_UNITS.indexOf(draft.targetUnit) < 0) missing.push({ field: 'targetUnit', label: '单位（件/箱/斤/kg/盒/袋）', section: '个人需求' });
  if (!Number.isInteger(draft.targetPriceCents) || draft.targetPriceCents <= 0 || draft.targetPriceCents > DEMAND_LIMITS.priceMaxCents) missing.push({ field: 'targetPriceCents', label: '预算（必填数值 >0）', section: '个人需求' });
  return missing;
}
/** 计算草稿缺失清单（企业走完整企业必填清单；个人走个人必填） */
export function draftIssues(record) {
  const d = record || {};
  if (d.demandType === 'enterprise') {
    const missing = enterpriseMissingItems(d, { now: Date.now() });
    return { demandType: 'enterprise', missingItems: missing.map((x) => x.label), missing, publishable: missing.length === 0 };
  }
  const missing = personalMissingItems({ title: trim(d.title), categoryId: trim(d.categoryId), targetQty: d.targetQty, targetUnit: trim(d.targetUnit), targetPriceCents: d.targetPriceCents });
  return { demandType: 'personal', missingItems: missing.map((x) => x.label), missing, publishable: missing.length === 0 };
}
function decorate(record) { return { ...record, ...draftIssues(record) }; }

/** 列出当前登录用户当前身份的待发布需求草稿（?all=true 可列全部，供迁移/测试审计；切换身份不丢另一类草稿） */
export function listDemandDrafts(options = {}) {
  const user = currentUser();
  if (!user) return fail('UNAUTHORIZED', '请先登录');
  const active = getIdentity().ok ? getIdentity().data.identity : 'personal';
  const all = readAll().filter((item) => item && item.userId === user.id);
  const list = (options && options.all === true ? all : all.filter((item) => (item.demandType || 'personal') === active)).slice().sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt)).map(decorate);
  return ok({ list, identity: active });
}
export function getDemandDraft(id) {
  const user = currentUser();
  if (!user) return fail('UNAUTHORIZED', '请先登录');
  const hit = readAll().find((item) => item && item.id === String(id) && item.userId === user.id) || null;
  return hit ? ok({ draft: decorate(hit) }) : fail('DRAFT_NOT_FOUND', '草稿不存在或已删除');
}
/** 新增或更新（带 id 则更新）；按当前身份隔离类型；企业草稿允许未完成 */
export function saveDemandDraft(input = {}) {
  const user = currentUser();
  if (!user) return fail('UNAUTHORIZED', '请先登录');
  const idRes = getIdentity();
  if (!idRes.ok) return idRes;
  const active = idRes.data.identity;
  const all = readAll();
  const now = Date.now();
  const existing = input.id ? all.find((item) => item.id === String(input.id) && item.userId === user.id) : null;
  if (input.id && !existing) return fail('DRAFT_NOT_FOUND', '草稿不存在或已删除');
  const wantedType = input.demandType === 'enterprise' || input.demandType === 'personal' ? input.demandType : (existing ? (existing.demandType || 'personal') : active);
  if (wantedType !== active) return fail('DEMAND_IDENTITY_FORBIDDEN', wantedType === 'enterprise' ? '请先切换为企业认证用户再保存企业需求草稿' : '请切换为个人用户保存个人需求草稿');
  const mergedInput = { ...(existing || {}), ...input, demandType: wantedType };
  const merged = normalizeDraft(mergedInput, existing, user);
  const error = wantedType === 'enterprise' ? validateEnterpriseDraft(merged) : validatePersonalDraft(merged);
  if (error) return fail(error.code, error.message, { field: error.field });
  let record; let next;
  if (existing) {
    record = { ...existing, ...merged, demandType: wantedType, updatedAt: now };
    next = all.map((item) => (item.id === record.id ? record : item));
  } else {
    let seq = all.length + 1; let id = 'DD' + now + '-' + seq;
    while (all.some((item) => item.id === id)) { seq += 1; id = 'DD' + now + '-' + seq; }
    record = { id, userId: user.id, ...merged, demandType: wantedType, source: String(input.source || 'plan-import'), createdAt: now, updatedAt: now };
    next = all.concat([record]);
  }
  if (!writeAll(next, all)) return fail('DEMAND_ATTACHMENT_STORAGE_FULL', '本地演示存储空间不足，请删除部分附件或暂存草稿（当前输入未丢失，可移除附件后重试）', { field: 'enterpriseDemand.attachments', quota: true });
  return ok({ draft: decorate(record) });
}
export function updateDemandDraft(id, patch = {}) { return saveDemandDraft({ ...patch, id: String(id || '') }); }
export function deleteDemandDraft(id) {
  const user = currentUser();
  if (!user) return fail('UNAUTHORIZED', '请先登录');
  const all = readAll();
  const hit = all.find((item) => item && item.id === String(id) && item.userId === user.id);
  if (!hit) return fail('DRAFT_NOT_FOUND', '草稿不存在或已删除');
  const next = all.filter((item) => item.id !== hit.id);
  if (!writeAll(next, all)) return fail('DEMAND_STORAGE_FULL', '本地演示存储空间不足，无法更新草稿列表');
  return ok({ id: hit.id });
}
/** 发布草稿：严格走 publishBounty（身份/类型/企业全部必填/质量参数/附件校验）；成功后移出草稿箱；失败保留草稿并返回缺失清单 */
export async function publishDemandDraft(id) {
  const user = currentUser();
  if (!user) return fail('UNAUTHORIZED', '请先登录');
  const all = readAll();
  const hit = all.find((item) => item && item.id === String(id) && item.userId === user.id);
  if (!hit) return fail('DRAFT_NOT_FOUND', '草稿不存在或已删除');
  const demandType = hit.demandType === 'enterprise' ? 'enterprise' : 'personal';
  if (demandType === 'enterprise') {
    const issues = draftIssues(hit);
    if (!issues.publishable) return fail('DEMAND_ENTERPRISE_FIELDS_MISSING', '企业需求必填项未完成，补齐后才能发布：' + issues.missingItems.join('、'), { field: issues.missing[0] && issues.missing[0].field, missing: issues.missing });
  }
  const edm = demandType === 'enterprise' ? normalizeEnterpriseDemand(hit.enterpriseDemand || {}) : null;
  const payload = {
    demandType,
    title: hit.title, description: hit.description, categoryId: hit.categoryId, categoryName: hit.categoryName,
    targetQty: hit.targetQty, targetUnit: hit.targetUnit, targetPriceCents: hit.targetPriceCents,
    region: demandType === 'enterprise' ? (edm.delivery.region || edm.buyer.region || hit.region) : hit.region,
    deliveryDeadline: demandType === 'enterprise' ? (edm.delivery.expectedDate ? new Date(edm.delivery.expectedDate + 'T23:59:59').getTime() : undefined) : (hit.deliveryDeadline === null ? undefined : hit.deliveryDeadline),
    source: hit.source || 'draft',
    ...(demandType === 'enterprise' ? { enterpriseDemand: edm } : {}),
  };
  const result = await bountyApi.publishBounty(payload);
  if (!result.ok) return result;
  const latest = readAll();
  writeAll(latest.filter((item) => item.id !== hit.id), latest);
  return result;
}

export default { listDemandDrafts, getDemandDraft, saveDemandDraft, updateDemandDraft, deleteDemandDraft, publishDemandDraft, draftIssues, DEMAND_DRAFTS_KEY };
