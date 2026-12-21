/**
 * 需求悬赏单 · 数据服务入口（D1 发布/列表/取消 + D2 认领/提案编排）
 * ------------------------------------------------------------------
 * 存储：`sxg:demands`（读写与迁移见 bounty-store.js）
 * 契约：与 mock-api 一致，所有方法返回 { ok, data, error }，失败 resolve 不 throw。
 *
 * 模块拆分（单文件 ≤600 行）：
 *   · 本文件：发布 / 广场 / 我的 / 详情 / 取消 / 修改 / 过期清理 + 对外聚合
 *   · bounty-claim-api.js：认领 / 提案 / 接受 / 拒绝 / 结束协商
 *   · bounty-views.js：视图构造（不可见性口径都在那里）
 *   · bounty-product-api.js：D3 生成商品与合规审核
 */

import { STORAGE_KEYS } from '../core/constants.js';
import {
  CLAIM_STATUS_LABEL,
  DEMAND_ACTIONS,
  DEMAND_LIMITS,
  DEMAND_STATUS,
  SUBJECTS,
  assertTransition,
  canAct,
  claimOfSupplier,
  claimsOf,
  effectiveStatus,
  expiresAtOf,
  needsResponseNudge,
  subjectOf,
  validateDraft,
} from '../core/demand-bounty.js';
import { bountyClaimApi } from './bounty-claim-api.js';
import { acceptedView, claimDetail, requesterClaims } from './bounty-views.js';
import { categoryNameOf, currentUser, effectiveSubjectOf, gateView, nowTs, readDemands, viewOf, writeDemands } from './bounty-store.js';
import { local } from './storage.js';
import { attachDemand, checkBuyerRisk, recordBuyerPublish } from './governance-api.js';
import {
  DEMAND_TYPE_LABEL, enterpriseDemandSummary, normalizeEnterpriseDemand, validateEnterpriseDemandPayload, validatePersonalDemandPayload,
} from '../utils/enterprise-demand.js';

export * from './bounty-claim-api.js';

const ok = (data) => ({ ok: true, data, error: null });
const fail = (code, message, extra) => ({ ok: false, data: null, error: { code, message, ...(extra || {}) } });

const MESSAGES_BOUNTY = {
  loginRequired: '请先登录',
  notFound: '需求不存在或已被删除',
};

/* ---------------------------- task-75：身份 / 类型 权限 ---------------------------- */
export function identityOfUser(user) { return user && user.identity === 'enterprise' ? 'enterprise' : 'personal'; }
export function enterpriseCertifiedOf(user) { return Boolean(user && user.enterpriseProfile && user.enterpriseProfile.certified === true); }
/** 发布前双重校验：个人只能发个人需求；企业（已认证）只能发企业需求 */
export function publishIdentityError(user, demandType) {
  if (!user) return { code: 'DEMAND_LOGIN_REQUIRED', message: '请先登录后再发布需求' };
  const active = identityOfUser(user);
  if (demandType === 'enterprise') {
    if (active !== 'enterprise') return { code: 'DEMAND_IDENTITY_FORBIDDEN', message: '请先切换为企业认证用户再发布企业需求' };
    if (!enterpriseCertifiedOf(user)) return { code: 'IDENTITY_ENTERPRISE_NOT_CERTIFIED', message: '请先完成企业认证（演示）再发布企业需求' };
    return null;
  }
  if (active !== 'personal') return { code: 'DEMAND_IDENTITY_FORBIDDEN', message: '请切换为个人用户发布个人需求' };
  return null;
}
/** 认领/提案前校验：仅企业身份 + 已认证 + 具备供货资质 */
export function claimIdentityError(user) {
  if (!user) return { code: 'DEMAND_LOGIN_REQUIRED', message: '请先登录' };
  if (identityOfUser(user) !== 'enterprise') return { code: 'DEMAND_IDENTITY_FORBIDDEN', message: '仅已认证企业供货方可认领需求（请切换为企业身份并具备供货资质）' };
  if (!enterpriseCertifiedOf(user)) return { code: 'IDENTITY_ENTERPRISE_NOT_CERTIFIED', message: '请先完成企业认证（演示）后再认领需求' };
  if (!(user.enterpriseProfile && user.enterpriseProfile.supplyQualified === true)) return { code: 'DEMAND_SUPPLY_QUALIFICATION_REQUIRED', message: '当前企业仅完成采购认证；认领/供货需具备供货资质（演示：企业认证时勾选供货资质或使用预认证供货账号）' };
  return null;
}

/** 需求编号：DM + 年月日 + 4 位序号 */
function nextDemandId(list, now) {
  const date = new Date(now);
  const ymd = String(date.getFullYear()) + String(date.getMonth() + 1).padStart(2, '0') + String(date.getDate()).padStart(2, '0');
  const prefix = 'DM' + ymd;
  const used = (list || []).filter((item) => item && String(item.id).startsWith(prefix)).length;
  let seq = used + 1;
  let id = prefix + String(seq).padStart(4, '0');
  while ((list || []).some((item) => item && item.id === id)) {
    seq += 1;
    id = prefix + String(seq).padStart(4, '0');
  }
  return id;
}

/** 需求方能否改需求：还没人提交方案时才允许（避免报价被事后改参数）；已过期不可改 */
function canUpdateBounty(demand, user, now) {
  if (!user) return false;
  if (String(demand.requesterId) !== String(user.id)) return false;
  if ([DEMAND_STATUS.open, DEMAND_STATUS.claimed].indexOf(String(demand.status)) < 0) return false;
  if (effectiveStatus(demand, now) === DEMAND_STATUS.expired) return false;
  return claimsOf(demand).every((claim) => !(claim.proposals || []).length);
}

/* ------------------------------------------------------------------ *
 * 二、查询
 * ------------------------------------------------------------------ */

/**
 * 需求广场：公开列表。
 * D2 起**已认领 / 协商中**的悬赏单仍留在广场（多家竞争：其他企业可继续认领并提案），
 * 过期单也保留展示（不可认领）。
 */
export async function listBounties(params = {}) {
  const user = currentUser();
  const who = effectiveSubjectOf(user);
  const gate = canAct(who, DEMAND_ACTIONS.view);
  if (!gate.ok) return fail(gate.code, gate.message);
  const now = Number(params.now) || nowTs();
  const categories = local.get(STORAGE_KEYS.categories, []);
  const visible = [DEMAND_STATUS.open, DEMAND_STATUS.claimed, DEMAND_STATUS.negotiating, DEMAND_STATUS.expired];
  const allRows = readDemands()
    .map((item) => viewOf(item, now))
    .filter((item) => visible.indexOf(item.displayStatus) >= 0);
  const counts = {
    all: allRows.length,
    enterprise: allRows.filter((item) => item.demandType === 'enterprise').length,
    personal: allRows.filter((item) => item.demandType !== 'enterprise').length,
  };
  const type = params.type === 'enterprise' || params.type === 'personal' ? params.type : 'all';
  let rows = type === 'all' ? allRows : allRows.filter((item) => (item.demandType === 'enterprise' ? 'enterprise' : 'personal') === type);
  if (params.categoryId) rows = rows.filter((item) => item.categoryId === params.categoryId);
  rows.sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
  const userId = (user && user.id) || '';
  return ok({
    list: rows.map((item) => {
      const claimCount = claimsOf(item).length;
      const myClaim = who === SUBJECTS.supply ? claimOfSupplier(item, userId) : null;
      return {
        id: item.id,
        title: item.title,
        description: item.description,
        categoryId: item.categoryId,
        categoryName: item.categoryName || categoryNameOf(categories, item.categoryId),
        targetQty: item.targetQty,
        targetUnit: item.targetUnit,
        targetPriceCents: item.targetPriceCents,
        deliveryDeadline: item.deliveryDeadline,
        region: item.region,
        status: item.status,
        displayStatus: item.displayStatus,
        displayStatusLabel: item.displayStatusLabel,
        expired: item.expired,
        createdAt: item.createdAt,
        expiresAt: item.expiresAt,
        claimCount,
        claimCountLabel: claimCount ? claimCount + ' 家企业已认领' : '暂无企业认领',
        myClaimStatus: myClaim ? myClaim.status : '',
        myClaimStatusLabel: myClaim ? (CLAIM_STATUS_LABEL[myClaim.status] || myClaim.status) : '',
        canClaim: canAct(who, DEMAND_ACTIONS.claim, gateView(item, now), userId).ok,
        // task-75：混合广场徽标/企业正式摘要（旧数据迁移后 demandType=personal）
        demandType: item.demandType === 'enterprise' ? 'enterprise' : 'personal',
        demandTypeLabel: DEMAND_TYPE_LABEL[item.demandType === 'enterprise' ? 'enterprise' : 'personal'],
        requesterIdentity: item.requesterIdentity === 'enterprise' ? 'enterprise' : 'personal',
        requesterName: item.requesterName || '',
        enterpriseCertified: item.demandType === 'enterprise' ? item.enterpriseCertified !== false : false,
        enterpriseSummary: item.demandType === 'enterprise' ? enterpriseDemandSummary(item) : null,
      };
    }),
    total: rows.length,
    counts,
    type,
    subject: who,
    now,
  });
}

/** 我的需求：我发布的所有单据（各状态）+ 认领 / 提案计数 + 0 投标提醒 */
export async function listMyBounties(params = {}) {
  const user = currentUser();
  if (!user) return fail('DEMAND_LOGIN_REQUIRED', MESSAGES_BOUNTY.loginRequired);
  const now = Number(params.now) || nowTs();
  const rows = readDemands()
    .filter((item) => item && String(item.requesterId) === String(user.id))
    .map((item) => {
      const view = viewOf(item, now);
      const claims = claimsOf(item);
      const proposals = claims.reduce((sum, claim) => sum + (claim.proposals || []).length, 0);
      const pending = claims.reduce((sum, claim) => sum + (claim.proposals || []).filter((p) => p.status === 'pending').length, 0);
      return {
        ...view,
        claimCount: claims.length,
        proposalCount: proposals,
        pendingCount: pending,
        // 费米估算：约 25–30% 的悬赏单 0 投标 → 挂单超 2/3 有效期仍无人响应时给醒目提示
        needsNudge: needsResponseNudge(item, now),
        canCancel: canAct(subjectOf(user), DEMAND_ACTIONS.cancel, gateView(item, now), user.id).ok,
        demandTypeLabel: DEMAND_TYPE_LABEL[item.demandType === 'enterprise' ? 'enterprise' : 'personal'],
        enterpriseSummary: item.demandType === 'enterprise' ? enterpriseDemandSummary(item) : null,
      };
    })
    .sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
  return ok({ list: rows, total: rows.length, now });
}

/**
 * 详情：按角色返回不同可见范围
 *   · 发起方 → 全部 claim（含各企业提案明细，按价格/交付期排序）
 *   · 认领企业 → 只看到自己的 claim（含自己的提案历史与剩余次数）
 *   · 其他人 → 只看到认领家数（不泄露报价）
 */
export async function getBounty(id, params = {}) {
  const user = currentUser();
  const who = effectiveSubjectOf(user);
  const gate = canAct(who, DEMAND_ACTIONS.view);
  if (!gate.ok) return fail(gate.code, gate.message);
  const now = Number(params.now) || nowTs();
  const found = readDemands().find((item) => item && item.id === String(id));
  if (!found) return fail('DEMAND_NOT_FOUND', MESSAGES_BOUNTY.notFound);

  const view = viewOf(found, now);
  const userId = (user && user.id) || '';
  const isRequester = Boolean(user && String(found.requesterId) === String(user.id));
  const claims = claimsOf(found);
  const ownClaim = who === SUBJECTS.supply ? claimOfSupplier(found, userId) : null;
  const myClaim = ownClaim ? claimDetail(ownClaim) : null;
  // task-75：企业需求认领强制认证校验（按需求方所选认证；不要求/其他不拦；演示按供货企业档案声明）
  let certCheck = { required: [], missing: [], ok: true };
  if (found.demandType === 'enterprise' && found.enterpriseDemand) {
    const edm = normalizeEnterpriseDemand(found.enterpriseDemand);
    const required = edm.inspection.certifications.filter((c) => c !== 'none' && c !== 'other');
    const owned = (user && user.enterpriseProfile && Array.isArray(user.enterpriseProfile.certifications)) ? user.enterpriseProfile.certifications : [];
    const missing = required.filter((c) => owned.indexOf(c) < 0);
    certCheck = { required, owned, missing, ok: missing.length === 0 };
  }

  let claimList = [];
  if (isRequester) claimList = requesterClaims(found);
  else if (myClaim) claimList = [myClaim];

  return ok({
    demand: {
      ...view,
      isRequester,
      subject: who,
      claimCount: claims.length,
      claimsVisible: DEMAND_LIMITS.claimsVisible,
      claims: claimList,
      myClaim,
      acceptedProposal: acceptedView(found),
      canClaim: canAct(who, DEMAND_ACTIONS.claim, gateView(found, now), userId).ok,
      canPropose: canAct(who, DEMAND_ACTIONS.propose, gateView(found, now), userId).ok,
      canCancel: canAct(who, DEMAND_ACTIONS.cancel, gateView(found, now), userId).ok,
      canUpdate: canUpdateBounty(found, user, now),
      demandType: found.demandType === 'enterprise' ? 'enterprise' : 'personal',
      demandTypeLabel: DEMAND_TYPE_LABEL[found.demandType === 'enterprise' ? 'enterprise' : 'personal'],
      requesterIdentity: found.requesterIdentity === 'enterprise' ? 'enterprise' : 'personal',
      enterpriseCertified: found.demandType === 'enterprise' ? found.enterpriseCertified !== false : false,
      enterpriseSummary: found.demandType === 'enterprise' ? enterpriseDemandSummary(found) : null,
      certCheck,
      limits: {
        maxProposals: DEMAND_LIMITS.maxProposals,
        maxRejections: DEMAND_LIMITS.maxRejections,
        certAttemptsMax: DEMAND_LIMITS.certAttemptsMax,
        claimsMax: DEMAND_LIMITS.claimsMax,
      },
    },
  });
}

/**
 * 我的认领（task-75）：仅企业身份 + 已认证 + 供货资质可见；包含个人/企业需求认领；
 * 企业需求显示硬性参数逐项达标/偏离摘要；旧认领记录保留并归为个人需求认领。
 */
export async function listMyClaims() {
  const user = currentUser();
  const gateErr = claimIdentityError(user);
  if (gateErr) return fail(gateErr.code, gateErr.message);
  const now = nowTs();
  const rows = [];
  readDemands().forEach((d) => {
    const view = viewOf(d, now);
    const edm = d.demandType === 'enterprise' && d.enterpriseDemand ? normalizeEnterpriseDemand(d.enterpriseDemand) : null;
    const params = edm ? edm.quality.parameters : [];
    claimsOf(d).filter((claim) => String(claim.supplierId) === String(user.id)).forEach((claim) => {
      const proposals = Array.isArray(claim.proposals) ? claim.proposals : [];
      const latest = proposals.length ? proposals[proposals.length - 1] : null;
      const responses = latest
        ? (Array.isArray(latest.qualityResponses) ? latest.qualityResponses : [])
        : (Array.isArray(claim.qualityResponses) ? claim.qualityResponses : []);
      const hardList = [];
      params.forEach((p, index) => { if (p.hardness === 'hard') hardList.push({ p, index }); });
      const respOf = (index) => responses.find((r) => Number(r.paramIndex) === index) || null;
      const hardResults = edm ? hardList.map(({ p, index }) => { const r = respOf(index); return { paramIndex: index, name: p.name, direction: p.direction, threshold: p.threshold, min: p.min, max: p.max, unit: p.unit, status: r ? r.status : 'missing', note: r ? r.note : '' }; }) : [];
      const allHardMet = edm ? hardResults.length > 0 && hardResults.every((r) => r.status === 'meet') : null;
      const deviations = hardResults.filter((r) => r.status === 'deviate').map((r) => r.name + (r.note ? '（' + r.note + '）' : ''));
      const quote = latest
        ? { priceCents: latest.priceCents, qty: latest.qty, deliveryDays: latest.deliveryDays, note: latest.note || '', taxIncluded: latest.taxIncluded === undefined ? null : latest.taxIncluded }
        : (claim.quote || null);
      rows.push({
        demandId: d.id, demandTitle: d.title, demandType: d.demandType === 'enterprise' ? 'enterprise' : 'personal',
        demandTypeLabel: DEMAND_TYPE_LABEL[d.demandType === 'enterprise' ? 'enterprise' : 'personal'],
        demandDisplayStatus: view.displayStatus, demandDisplayStatusLabel: view.displayStatusLabel,
        claimId: claim.id, claimStatus: claim.status, claimStatusLabel: CLAIM_STATUS_LABEL[claim.status] || claim.status, claimedAt: claim.claimedAt,
        quote, deliveryDays: quote ? quote.deliveryDays : claim.deliveryDays,
        qualityResponses: hardResults.length ? hardResults : responses,
        hardResults, allHardMet, deviations,
        proposalsCount: proposals.length, latestProposalStatus: latest ? latest.status : '',
        isLegacy: !d.demandType ? true : false,
      });
    });
  });
  rows.sort((a, b) => Number(b.claimedAt) - Number(a.claimedAt));
  return ok({ list: rows, total: rows.length, now });
}

/* ------------------------------------------------------------------ *
 * 三、写入（发布 / 取消 / 修改 / 过期清理）
 * ------------------------------------------------------------------ */

/** 发布需求（task-75）：个人身份 → 个人需求（简易校验）；企业认证身份 → 企业需求（专业字段/质量参数/附件校验）；校验通过立即发布 */
export async function publishBounty(payload = {}) {
  const user = currentUser();
  if (!user) return fail('DEMAND_LOGIN_REQUIRED', MESSAGES_BOUNTY.loginRequired);
  if (payload.demandType !== undefined && payload.demandType !== null && payload.demandType !== '' && ['personal', 'enterprise'].indexOf(payload.demandType) < 0) {
    return fail('DEMAND_TYPE_FORBIDDEN', '需求类型只能是 personal（个人需求）或 enterprise（企业需求）', { field: 'demandType' });
  }
  const demandType = payload.demandType === 'enterprise' || payload.demandType === 'personal' ? payload.demandType : identityOfUser(user);
  const identityError = publishIdentityError(user, demandType);
  if (identityError) return fail(identityError.code, identityError.message);
  const now = nowTs();
  const categories = local.get(STORAGE_KEYS.categories, []);
  const categoryIds = (Array.isArray(categories) ? categories : []).map((item) => item.id);
  const expiresAt = expiresAtOf(now);
  let enterpriseDemand = null;
  let region = String(payload.region || '').trim();
  let deliveryDeadline = payload.deliveryDeadline ? Number(payload.deliveryDeadline) : null;
  if (demandType === 'personal') {
    const error = validatePersonalDemandPayload(payload, { now, categoryIds });
    if (error) return fail(error.code, error.message, { field: error.field });
  } else {
    const checked = validateEnterpriseDemandPayload(payload, { now, expiresAt });
    if (!checked.ok) return fail(checked.code, checked.message, { field: checked.field, missing: checked.missing || [], errors: checked.errors || [] });
    enterpriseDemand = checked.enterpriseDemand;
    region = enterpriseDemand.delivery.region;
    deliveryDeadline = Number.isFinite(new Date(enterpriseDemand.delivery.expectedDate + 'T00:00:00').getTime()) ? new Date(enterpriseDemand.delivery.expectedDate + 'T00:00:00').getTime() : null;
  }
  // 治理层（sidecar）：非必需品类发布前做用户限购/异常复核预检；必需品不设限；超限拒绝发布
  const risk = checkBuyerRisk(user.id, { categoryId: payload.categoryId, targetPriceCents: Number(payload.targetPriceCents), targetQty: Number(payload.targetQty), atMs: now });
  if (!risk.ok) return fail(risk.code, risk.message);

  const list = readDemands();
  const who = subjectOf(user);
  const longTermDays = enterpriseDemand ? Number(enterpriseDemand.commercial.longTermDays) : 0;
  const longTerm = payload.longTerm === true || (Number.isInteger(longTermDays) && longTermDays > 0);
  const termDays = longTerm ? (longTermDays > 0 ? longTermDays : (Number(payload.termDays) || 30)) : 0;
  const demand = {
    id: nextDemandId(list, now),
    requesterId: user.id,
    requesterName: demandType === 'enterprise' ? enterpriseDemand.buyer.enterpriseName : (user.nickname || ''),
    requesterType: demandType === 'enterprise' ? 'enterprise' : (who === SUBJECTS.procure ? 'enterprise' : 'consumer'),
    requesterIdentity: demandType,
    demandType,
    ...(demandType === 'enterprise' ? { enterpriseDemand, enterpriseCertified: true } : {}),
    title: String(payload.title).trim(),
    description: String(payload.description || '').trim(),
    categoryId: String(payload.categoryId),
    categoryName: String(payload.categoryName || categoryNameOf(categories, payload.categoryId)),
    targetQty: Math.trunc(Number(payload.targetQty)),
    targetUnit: String(payload.targetUnit),
    targetPriceCents: Math.trunc(Number(payload.targetPriceCents)),
    budgetCents: Math.trunc(Number(payload.targetPriceCents)),
    deliveryDeadline,
    region,
    status: DEMAND_STATUS.open,
    createdAt: now,
    updatedAt: now,
    expiresAt,
    /** 多家竞争：一张悬赏单可以有多个 claim（D2 起的新结构，旧 claim 单对象由 migrateDemand 迁入） */
    claims: [],
    agreedProposalId: null,
    productId: null,
    certReview: null,
    timeline: [{ at: now, by: user.id, action: 'created', note: demandType === 'enterprise' ? '发布企业采购需求' : '发布个人需求' }],
  };
  writeDemands([demand].concat(list));
  // 治理层（sidecar）：只记长期协议/治理元数据，不往旧需求对象加字段、不改返回结构
  attachDemand(demand.id, {
    longTerm,
    termDays,
    categoryId: demand.categoryId, targetUnit: demand.targetUnit, targetQty: demand.targetQty,
    targetPriceCents: demand.targetPriceCents, requesterId: user.id, atMs: now,
  });
  if (!risk.exempt) recordBuyerPublish(user.id, { demandId: demand.id, amountCents: risk.amountCents, categoryId: demand.categoryId, atMs: now });
  return ok({ demand: viewOf(demand, now) });
}

/** 取消：仅发起方；未终态均可取消 */
export async function cancelBounty(id) {
  const user = currentUser();
  const who = subjectOf(user);
  const list = readDemands();
  const index = list.findIndex((item) => item && item.id === String(id));
  if (index < 0) return fail('DEMAND_NOT_FOUND', MESSAGES_BOUNTY.notFound);
  const target = list[index];
  const now = nowTs();
  const gate = canAct(who, DEMAND_ACTIONS.cancel, gateView(target, now), user && user.id);
  if (!gate.ok) return fail(gate.code, gate.message);

  const from = effectiveStatus(target, now);
  const transition = assertTransition(from, DEMAND_STATUS.canceled);
  if (transition) return fail(transition.code, transition.message);

  const next = {
    ...target,
    status: DEMAND_STATUS.canceled,
    updatedAt: now,
    timeline: (target.timeline || []).concat([
      { at: now, by: user.id, action: 'canceled', note: '发起方取消' },
    ]),
  };
  const copy = list.slice();
  copy[index] = next;
  writeDemands(copy);
  return ok({ demand: viewOf(next, now) });
}

/**
 * 修改需求（发起方）：只在**还没有企业提交方案**时允许，可改标题 / 描述 / 数量 / 单价 / 交付期 / 地区，
 * 也可「延长挂单期」（extendDays）。0 投标空态里的「修改需求」入口走这里。
 */
export async function updateBounty(id, patch = {}) {
  const user = currentUser();
  if (!user) return fail('DEMAND_LOGIN_REQUIRED', MESSAGES_BOUNTY.loginRequired);
  const list = readDemands();
  const index = list.findIndex((item) => item && item.id === String(id));
  if (index < 0) return fail('DEMAND_NOT_FOUND', MESSAGES_BOUNTY.notFound);
  const target = list[index];
  if (!canUpdateBounty(target, user, nowTs())) {
    return fail('DEMAND_UPDATE_FORBIDDEN', '已有企业提交方案或状态已变更，不能再修改需求（可取消后重新发布）');
  }

  const now = nowTs();
  const merged = {
    title: patch.title !== undefined ? patch.title : target.title,
    description: patch.description !== undefined ? patch.description : target.description,
    categoryId: patch.categoryId !== undefined ? patch.categoryId : target.categoryId,
    targetQty: patch.targetQty !== undefined ? patch.targetQty : target.targetQty,
    targetUnit: patch.targetUnit !== undefined ? patch.targetUnit : target.targetUnit,
    targetPriceCents: patch.targetPriceCents !== undefined ? patch.targetPriceCents : target.targetPriceCents,
    deliveryDeadline: patch.deliveryDeadline !== undefined ? patch.deliveryDeadline : target.deliveryDeadline,
    region: patch.region !== undefined ? patch.region : target.region,
  };
  const categories = local.get(STORAGE_KEYS.categories, []);
  const categoryIds = (Array.isArray(categories) ? categories : []).map((item) => item.id);
  const error = validateDraft(merged, { now, categoryIds });
  if (error) return fail('DEMAND_INVALID', error.message, { field: error.field });

  let expiresAt = Number(target.expiresAt) || 0;
  if (patch.extendDays !== undefined && patch.extendDays !== null && patch.extendDays !== '') {
    const days = Number(patch.extendDays);
    if (!Number.isInteger(days) || days < 1 || days > DEMAND_LIMITS.ttlDays) {
      return fail('DEMAND_INVALID', '延长天数必须是 1–' + DEMAND_LIMITS.ttlDays + ' 的整数', { field: 'extendDays' });
    }
    expiresAt = Math.max(now, expiresAt) + days * 86400000;
  }

  const next = {
    ...target,
    ...merged,
    categoryName: categoryNameOf(categories, merged.categoryId),
    expiresAt,
    updatedAt: now,
    timeline: (target.timeline || []).concat([
      { at: now, by: user.id, action: 'updated', note: '发起方修改需求' },
    ]),
  };
  const copy = list.slice();
  copy[index] = next;
  writeDemands(copy);
  return ok({ demand: viewOf(next, now) });
}

/** 把「超期未处理」的单批量转成 expired（读列表时调用一次，纯落库动作，可由页面/探针触发） */
export async function sweepExpired(params = {}) {
  const now = Number(params.now) || nowTs();
  const list = readDemands();
  let changed = 0;
  const next = list.map((item) => {
    if (!item) return item;
    const shown = effectiveStatus(item, now);
    if (shown === DEMAND_STATUS.expired && item.status !== DEMAND_STATUS.expired) {
      changed += 1;
      return {
        ...item,
        status: DEMAND_STATUS.expired,
        updatedAt: now,
        timeline: (item.timeline || []).concat([{ at: now, by: 'system', action: 'expired', note: '超过有效期自动关闭' }]),
      };
    }
    return item;
  });
  if (changed) writeDemands(next);
  return ok({ changed, now });
}

export const bountyApi = {
  ...bountyClaimApi,
  listBounties,
  listMyBounties,
  listMyClaims,
  getBounty,
  publishBounty,
  cancelBounty,
  updateBounty,
  sweepExpired,
};

export default bountyApi;
