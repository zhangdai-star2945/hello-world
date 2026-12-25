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
  DEMAND_FULFILLMENT_POLICY,
  DEMAND_ACTIONS,
  DEMAND_LIMITS,
  DEMAND_STATUS,
  FULFILLMENT_STATUS,
  FULFILLMENT_STATUS_LABEL,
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
import { attachDemand, checkBuyerRisk, recordBuyerPublish, recordCancellationBreach } from './governance-api.js';
import { getLongTermSelfUseEligibility } from './consumer-eligibility-api.js';
import { GOVERNANCE_POLICY as GOV_POLICY } from '../governance/policy.js';
import { pushNotification, ROLE_PLATFORM_TARGET } from './notifications-api.js';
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

/** §1.7 长期协议优惠承诺校验：至少约定期限≥3个月且预计月量>0（或双方确认），否则按普通费率 */
function longTermCommitmentOf(payload = {}, enterpriseDemand = null) {
  const requested = payload.longTerm === true || Boolean(enterpriseDemand && Number(enterpriseDemand.commercial && enterpriseDemand.commercial.longTermDays) > 0);
  if (!requested) return { requested: false, ok: false, months: 0, monthlyQty: 0, confirmed: false, reason: '' };
  let months = 0; let monthlyQty = 0; let confirmed = false;
  if (enterpriseDemand) {
    const c = enterpriseDemand.commercial || {}; const d = enterpriseDemand.delivery || {};
    const days = Number(c.longTermDays) || 0;
    months = Number(c.longTermMonths) > 0 ? Number(c.longTermMonths) : (days / 30);
    monthlyQty = Number(d.monthlyQty) || Number(c.monthlyQty) || 0;
    confirmed = c.longTermConfirmed === true || c.bothConfirmed === true || payload.longTermConfirmed === true;
  } else {
    months = Number(payload.longTermMonths) || 0;
    monthlyQty = Number(payload.monthlyQty) || 0;
    confirmed = payload.longTermConfirmed === true || payload.bothConfirmed === true;
  }
  const ok = months >= 3 && (monthlyQty > 0 || confirmed);
  return { requested: true, ok, months, monthlyQty, confirmed, reason: ok ? '' : '长期协议优惠（20bp）需真实长期承诺：约定期限≥3个月且预计月量>0（或双方确认）；当前不满足，按普通费率' };
}
/** §1.6 个人需求阀：<¥10,000 正常；≥¥10,000 或近30天个人累计>¥30,000 仅长期自用豁免（企业切个人同规则） */
function personalDemandGate(user, amountCents, now) {
  const threshold = Number(GOV_POLICY.personalLargeDemandThresholdCents) || 1000000;
  const cap = Number(GOV_POLICY.personalDemand30dCapCents) || 3000000;
  const windowDays = Number(GOV_POLICY.personalDemandWindowDays) || 30;
  const since = now - windowDays * 86400000;
  const prior = readDemands().filter((item) => item && item.requesterId === user.id && (item.demandType === 'personal' || !item.demandType) && Number(item.createdAt) >= since && Number(item.createdAt) <= now);
  const priorCents = prior.reduce((sum, item) => sum + Math.max(0, (Math.trunc(Number(item.targetPriceCents)) || 0) * (Math.trunc(Number(item.targetQty)) || 0)), 0);
  const cumulativeCents = priorCents + Math.max(0, amountCents);
  const needExemption = amountCents >= threshold || cumulativeCents > cap;
  if (!needExemption) return { ok: true, amountCents, priorCents, cumulativeCents, exemption: null };
  let eligibility = null;
  try { eligibility = getLongTermSelfUseEligibility(user.id, { now }); } catch (error) { eligibility = null; }
  if (eligibility && eligibility.eligible === true) {
    const basis = {
      eligible: true, checkedAt: now, thresholdCents: threshold, capCents: cap, windowDays, amountCents, priorCents, cumulativeCents,
      reason: amountCents >= threshold ? 'single-above-threshold' : '30d-cumulative-above-cap',
      policyVersion: eligibility.policyVersion || 'long-term-self-use-v1',
      autoPlan: eligibility.autoPlan || null, template: eligibility.template || null,
      reasons: Array.isArray(eligibility.reasons) ? eligibility.reasons : [], summary: String(eligibility.summary || ''),
    };
    return { ok: true, amountCents, priorCents, cumulativeCents, exemption: basis };
  }
  const reasons = eligibility && Array.isArray(eligibility.reasons) ? eligibility.reasons.slice(0, 4) : [];
  return {
    ok: false, code: 'DEMAND_PERSONAL_LARGE_GATE', amountCents, priorCents, cumulativeCents, threshold, cap,
    message: '个人单笔目标额≥¥10,000 仅向长期自用用户开放：近况需「无条件自动定期购真实自动订单≥1」+「清单复购真实已支付订单≥2（仅计未全额退款）」；近30天个人需求累计目标额（含本条）>¥30,000 且无长期豁免同样不能发布。当前单笔 ¥' + (amountCents / 100).toFixed(2) + '、近' + windowDays + '天累计 ¥' + (cumulativeCents / 100).toFixed(2) + '。请切换企业认证身份发布企业专业采购需求（A–F 企业合规采购），或先在「定期购」建立无条件自动定期购并完成真实清单复购订单后再发布。',
    field: 'targetAmount', eligibility: { eligible: false, autoPlan: eligibility && eligibility.autoPlan ? eligibility.autoPlan : null, template: eligibility && eligibility.template ? eligibility.template : null, reasons },
  };
}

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
  // §1.6 个人需求阀（企业认证账号切个人同样适用）：<¥10,000 正常；单笔≥¥10,000 或近30天个人累计>¥30,000 须长期自用豁免
  let personalGate = null;
  if (demandType === 'personal') {
    const amountCents = Math.max(0, (Math.trunc(Number(payload.targetPriceCents)) || 0) * (Math.trunc(Number(payload.targetQty)) || 0));
    personalGate = personalDemandGate(user, amountCents, now);
    if (!personalGate.ok) {
      return fail(personalGate.code, personalGate.message, {
        field: 'targetAmount', thresholdCents: personalGate.threshold, capCents: personalGate.cap,
        amountCents: personalGate.amountCents, priorCents: personalGate.priorCents, cumulativeCents: personalGate.cumulativeCents,
        eligibility: personalGate.eligibility,
      });
    }
  }
  // 治理层（sidecar）：非必需品类发布前做用户限购/异常复核预检；必需品不设限；超限拒绝发布
  const risk = checkBuyerRisk(user.id, { categoryId: payload.categoryId, targetPriceCents: Number(payload.targetPriceCents), targetQty: Number(payload.targetQty), atMs: now });
  if (!risk.ok) return fail(risk.code, risk.message);

  const list = readDemands();
  const who = subjectOf(user);
  const longTermDays = enterpriseDemand ? Number(enterpriseDemand.commercial.longTermDays) : 0;
  const longTermRequested = payload.longTerm === true || (Number.isInteger(longTermDays) && longTermDays > 0);
  const longTermCommitment = longTermCommitmentOf(payload, enterpriseDemand);
  const longTerm = longTermRequested && longTermCommitment.ok;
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
    ...(personalGate && personalGate.exemption ? { longTermExemption: true, longTermExemptionBasis: personalGate.exemption } : {}),
    createdAt: now,
    updatedAt: now,
    expiresAt,
    /** 多家竞争：一张悬赏单可以有多个 claim（D2 起的新结构，旧 claim 单对象由 migrateDemand 迁入） */
    claims: [],
    agreedProposalId: null,
    productId: null,
    certReview: null,
    timeline: [{ at: now, by: user.id, action: 'created', note: demandType === 'enterprise' ? '发布企业采购需求' : '发布个人需求' }]
      .concat(longTermRequested && !longTermCommitment.ok ? [{ at: now, by: 'system', action: 'long-term-fallback', note: longTermCommitment.reason }] : []),
  };
  writeDemands([demand].concat(list));
  // 治理层（sidecar）：只记长期协议/治理元数据，不往旧需求对象加字段、不改返回结构
  attachDemand(demand.id, {
    longTerm,
    termDays,
    longTermRequested,
    longTermCommitmentOk: longTermCommitment.requested ? longTermCommitment.ok : true,
    longTermRejectedReason: longTermRequested && !longTermCommitment.ok ? longTermCommitment.reason : '',
    longTermExemption: Boolean(personalGate && personalGate.exemption),
    longTermExemptionBasis: personalGate && personalGate.exemption ? personalGate.exemption : null,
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

  // §1.7 成交（agreed）后取消不再免费：违约罚款演示记账、采购方信用 -10、供方成交/服务费/价格样本/复核/协议作废、启航次数返还
  let breach = null;
  if (from === DEMAND_STATUS.agreed || from === DEMAND_STATUS.pendingCert) {
    const breachResult = recordCancellationBreach({ demand: target, demandId: target.id, proposalId: target.agreedProposalId || '', buyerId: user.id, atMs: now });
    if (!breachResult.ok) return fail(breachResult.error.code, '取消失败：' + breachResult.error.message, breachResult.error);
    breach = breachResult.data;
    // R5(5)：agreed/上架前取消违约接站内通知中心（买家确认、供方、平台角色；通知失败旁路不阻断取消）
    try {
      const b = breach.breach || {};
      if (b.buyerId) pushNotification(b.buyerId, { type: 'demand-cancellation-breach-buyer', title: '成交后取消已记违约（演示）', body: '需求「' + (target.title || target.id) + '」成交后取消：信用 -' + breach.creditPenalty + '，违约金演示记账 ¥' + (breach.penaltyCents / 100).toFixed(2) + '（成交额5%封顶¥500）；服务费/GMV/价格样本/协议作废（演示）。', orderId: target.id }, { now });
      if (b.merchantId) pushNotification(b.merchantId, { type: 'demand-cancellation-breach-supplier', title: '买方成交后取消：违约处罚与台账作废', body: '需求「' + (target.title || target.id) + '」买方成交后取消：已记买方违约/信用 -' + breach.creditPenalty + '；你的成交/服务费/GMV/成交量与价格样本已作废，启航该需求次数已返还（演示）。', orderId: target.id }, { now });
      pushNotification(ROLE_PLATFORM_TARGET, { type: 'demand-cancellation-breach-platform', title: '成交后取消违约入平台审计', body: '需求「' + (target.title || target.id) + '」买方成交后取消：违约金演示 ¥' + (breach.penaltyCents / 100).toFixed(2) + '，信用 -' + breach.creditPenalty + '；台账/价格样本/复核/协议已作废（演示）。', orderId: target.id }, { now });
    } catch (error) { /* 通知旁路 */ }
  }
  const next = {
    ...target,
    status: DEMAND_STATUS.canceled,
    updatedAt: now,
    ...(breach ? { canceledAt: now, cancellationBreach: breach.breach, cancellationBreachAt: now } : {}),
    timeline: (target.timeline || []).concat([
      { at: now, by: user.id, action: breach ? 'canceled-breach' : 'canceled', note: breach
        ? '成交后采购方取消：记违约 cancellationBreach，采购方信用 -' + breach.creditPenalty + '，违约金演示记账 ¥' + (breach.penaltyCents / 100).toFixed(2) + '（成交额5%封顶¥500）；供方成交/服务费/GMV/价格样本/复核/协议作废，启航次数返还'
        : '发起方取消' },
      ...(breach ? [{ at: now, by: 'system', action: 'cancellation-breach-notice', note: '已通知供方与平台（演示平台审计流水 ' + breach.breach.id + '）；不可零成本反悔' }] : []),
    ]),
  };
  const copy = list.slice();
  copy[index] = next;
  writeDemands(copy);
  return ok({ demand: viewOf(next, now), ...(breach ? { breach: breach.breach, penaltyCents: breach.penaltyCents, creditPenalty: breach.creditPenalty, scoreBefore: breach.scoreBefore, scoreAfter: breach.scoreAfter, starterCreditRefunded: Boolean(breach.starterCreditRefund && breach.starterCreditRefund.refunded) } : {}) });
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

/**
 * V2-R6 纯函数：当前阶段下一步责任方 + 动作 + 提示（含交付/自动验收倒计时，不减少既有步骤，只让各方下一步清晰可发现）。
 * @param {object} demand 需求（可含 fulfillment）
 * @param {{now?:number}|number} [options] 可注入 now（毫秒）
 * @returns {{demandId:string,stage:string,status:string,role:string,roleLabel:string,action:string,actionKey:string,actionLabel:string,label:string,title:string,hint:string,dueAt:number|null,autoAcceptAt:number|null,remainingMs:number|null,remainingDays:number|null,overdue:boolean,autoAcceptOverdue:boolean,terminal:boolean,terminalReason:string,urgency:string,nextStep:object}}
 */
export function getDemandNextStep(demand, options = {}) {
  const item = demand && typeof demand === 'object' ? demand : {};
  const rawNow = options && typeof options === 'object' ? (options.now !== undefined ? options.now : options.atMs) : options;
  const now = Number.isFinite(Number(rawNow)) && Number(rawNow) > 0 ? Number(rawNow) : Date.now();
  const DAY = 86400000;
  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.trunc(n) : 0; };
  const when = (ts) => { const n = num(ts); return n > 0 ? new Date(n).toLocaleString('zh-CN') : '—'; };
  const status = String(item.status || '');
  const f = item.fulfillment && typeof item.fulfillment === 'object' ? item.fulfillment : null;
  const dueDays = Math.max(1, Number(DEMAND_FULFILLMENT_POLICY.deliveryDueDays) || 7);
  const autoDays = Math.max(1, Number(DEMAND_FULFILLMENT_POLICY.autoAcceptDays) || 7);
  let fs = f && f.status ? String(f.status) : '';
  if (!fs && status === DEMAND_STATUS.listed) fs = FULFILLMENT_STATUS.pendingDelivery;
  if (!fs && status === DEMAND_STATUS.completed) fs = FULFILLMENT_STATUS.completed;
  if (!fs && status === DEMAND_STATUS.disputed) fs = FULFILLMENT_STATUS.disputed;
  const base = (override = {}) => {
    const step = {
      demandId: String(item.id || ''), stage: override.stage || status, status,
      role: 'none', roleLabel: '无待办', action: 'none', actionKey: 'none', actionLabel: '', label: '', title: '', hint: '',
      dueAt: null, autoAcceptAt: null, remainingMs: null, remainingDays: null, overdue: false, autoAcceptOverdue: false,
      terminal: false, terminalReason: '', urgency: 'normal', fulfillmentStatus: fs || null,
      ...override,
    };
    if (!step.label) step.label = '查看当前进度';
    if (!step.actionLabel) step.actionLabel = step.label;
    if (!step.actionKey) step.actionKey = step.action;
    if (!step.title) step.title = step.terminal ? step.label : ('下一步：' + step.label);
    step.nextStep = { role: step.role, roleLabel: step.roleLabel, action: step.action, actionKey: step.actionKey, actionLabel: step.actionLabel, label: step.label, hint: step.hint };
    return step;
  };
  const supplier = (label, action, hint, extra = {}) => base({ role: 'supplier', roleLabel: '中标供方', action, actionLabel: label, label, hint, ...extra });
  const buyer = (label, action, hint, extra = {}) => base({ role: 'buyer', roleLabel: '采购方（买方）', action, actionLabel: label, label, hint, ...extra });
  const platform = (label, action, hint, extra = {}) => base({ role: 'platform', roleLabel: '平台 / 治理复核', action, actionLabel: label, label, hint, ...extra });
  const terminal = (label, hint, terminalReason, extra = {}) => base({ role: 'none', roleLabel: '无待办（终态）', action: 'none', actionLabel: '无', label, hint, terminal: true, terminalReason, urgency: 'done', ...extra });

  if (status === DEMAND_STATUS.agreed) {
    return supplier('生成商品并上传合规证明', 'generate-product', '请进入下方「商品与合规审核」生成需求商品、填写批次并上传合格证明；平台合规审核通过上架后进入交付期（dueAt=上架+7天）。', { stage: 'agreed', stageLabel: '已达成 · 待上架' });
  }
  if (status === DEMAND_STATUS.pendingCert) {
    const att = num(item.certReview && item.certReview.attempts); const max = num(item.certReview && item.certReview.maxAttempts) || Number(DEMAND_LIMITS.certAttemptsMax) || 3;
    return supplier('上传 / 重新提交合格证明', 'submit-cert', '商品待平台合规审核；如被打回请在剩余 ' + Math.max(0, max - att) + ' 次机会内修改证明并重新提交（已用 ' + att + '/' + max + ' 次）。审核通过上架后自动进入交付期。', { stage: 'pending-cert', stageLabel: '待上传证明 / 待平台合规审核' });
  }
  if (status === DEMAND_STATUS.listed) {
    if (fs === FULFILLMENT_STATUS.pendingDelivery) {
      const listedAt = num(f && f.listedAt) || num(item.updatedAt) || now;
      const dueAt = num(f && f.dueAt) || (listedAt + dueDays * DAY);
      const remainingMs = dueAt - now;
      const overdue = dueAt > 0 && now > dueAt;
      const remainingDays = Math.max(0, Math.ceil(remainingMs / DAY));
      const overdueDays = overdue ? Math.max(1, Math.ceil((now - dueAt) / DAY)) : 0;
      if (overdue) {
        return supplier('供方已超交付期限：请尽快标记交付', 'ship-demand', '已超交付截止 ' + when(dueAt) + '（逾期约 ' + overdueDays + ' 天）：请尽快进入下方履约卡片点击「标记交付」填写承运商/物流单号；平台已/将记延迟违约（供方信用扣分），买方可在超期后无责取消（不扣买方信用，台账/启航返还）。', { stage: 'listed', stageLabel: FULFILLMENT_STATUS_LABEL[fs], dueAt, remainingMs, remainingDays: 0, overdue: true, overdueDays, urgency: 'overdue' });
      }
      return supplier('供方标记交付（填写承运商 / 物流单号）', 'ship-demand', '请在交付截止 ' + when(dueAt) + ' 前交付（剩余约 ' + remainingDays + ' 天）：进入下方「履约与验收」卡片点击「标记交付」，填写承运商、物流单号与备注。逾期未交付会记延迟违约，买方可在超期后无责取消。', { stage: 'listed', stageLabel: FULFILLMENT_STATUS_LABEL[fs], dueAt, remainingMs, remainingDays, overdue: false, urgency: remainingDays <= 1 ? 'soon' : 'normal' });
    }
    if (fs === FULFILLMENT_STATUS.delivered) {
      const deliveredAt = num(f && f.deliveredAt);
      const autoAcceptAt = num(f && f.autoAcceptAt) || (deliveredAt ? deliveredAt + autoDays * DAY : 0);
      const remainingMs = autoAcceptAt ? autoAcceptAt - now : null;
      const autoAcceptOverdue = autoAcceptAt > 0 && now >= autoAcceptAt;
      const remainingDays = remainingMs === null ? null : Math.max(0, Math.ceil(remainingMs / DAY));
      const logistics = f && f.carrier ? '（' + f.carrier + (f.trackingNo ? ' / ' + f.trackingNo : '') + '）' : '';
      if (autoAcceptOverdue) {
        return buyer('买方确认验收或提出异议（自动验收截止已到）', 'accept-or-dispute', '供方已交付' + logistics + '；自动验收截止 ' + when(autoAcceptAt) + ' 已到（剩余 0 天）。请立即在下方履约卡片点击「确认验收」或「提出异议」；未处理时 SLA 扫描将自动验收通过（保护供方），成交转正。', { stage: 'listed', stageLabel: FULFILLMENT_STATUS_LABEL[fs], autoAcceptAt, remainingMs: 0, remainingDays: 0, overdue: false, autoAcceptOverdue: true, urgency: 'overdue' });
      }
      return buyer('买方确认验收或提出异议', 'accept-or-dispute', '供方已交付' + logistics + '；请在自动验收截止 ' + when(autoAcceptAt) + ' 前确认验收或提出异议（剩余约 ' + remainingDays + ' 天）。逾期未验收系统将自动验收通过（保护供方）；如有质量问题请及时提出异议，由平台复核裁定。', { stage: 'listed', stageLabel: FULFILLMENT_STATUS_LABEL[fs], autoAcceptAt, remainingMs, remainingDays, autoAcceptOverdue: false, urgency: remainingDays !== null && remainingDays <= 1 ? 'soon' : 'normal' });
    }
    if (fs === FULFILLMENT_STATUS.disputed) {
      const reason = f && f.dispute && f.dispute.reason ? f.dispute.reason : '交付异议';
      return platform('平台裁定交付争议（buyer-win / supplier-win）', 'resolve-dispute', '买方对交付提出异议：' + reason + '；待平台/治理复核裁定：buyer-win → 退款/台账作废/供方违约信用扣分/启航返还；supplier-win → 视为验收通过/成交最终化。', { stage: 'disputed', stageLabel: FULFILLMENT_STATUS_LABEL[fs], urgency: 'action-required' });
    }
    if (fs === FULFILLMENT_STATUS.completed) return completedStep(f, when, num, autoDays, item.id);
    if (fs === FULFILLMENT_STATUS.refunded) return terminal('已取消：争议裁定买方胜诉（退款 / 台账作废，演示）', '平台裁定买方胜诉：全额退款演示记账，服务费/GMV/成交量/价格样本/协议作废，供方违约信用扣分并返还启航次数；无后续待办。', 'refunded', { stage: 'listed', stageLabel: FULFILLMENT_STATUS_LABEL[fs] });
    if (fs === FULFILLMENT_STATUS.canceledOverdue) return terminal('已取消：供方超时未交付，买方无责取消', '供方超交付期限未交付：买方无责取消/不扣信用，台账/价格样本作废，供方延迟违约，启航次数返还（演示）；无后续待办。', 'canceled-overdue', { stage: 'listed', stageLabel: FULFILLMENT_STATUS_LABEL[fs] });
  }
  if (status === DEMAND_STATUS.disputed) {
    const reason = f && f.dispute && f.dispute.reason ? f.dispute.reason : '交付异议';
    return platform('平台裁定交付争议（buyer-win / supplier-win）', 'resolve-dispute', '买方对交付提出异议：' + reason + '；待平台/治理复核裁定：buyer-win → 退款/台账作废/供方违约信用扣分/启航返还；supplier-win → 视为验收通过/成交最终化。', { stage: 'disputed', stageLabel: FULFILLMENT_STATUS_LABEL[FULFILLMENT_STATUS.disputed], urgency: 'action-required' });
  }
  if (status === DEMAND_STATUS.completed) return completedStep(f, when, num, autoDays, item.id);
  if (status === DEMAND_STATUS.canceled) {
    if (fs === FULFILLMENT_STATUS.refunded) return terminal('已取消：争议裁定买方胜诉（退款 / 台账作废，演示）', '平台裁定买方胜诉：全额退款演示记账，服务费/GMV/成交量/价格样本/协议作废，供方违约信用扣分并返还启航次数；无后续待办。', 'refunded');
    if (fs === FULFILLMENT_STATUS.canceledOverdue) return terminal('已取消：供方超时未交付，买方无责取消', '供方超交付期限未交付：买方无责取消/不扣信用，台账/价格样本作废，供方延迟违约，启航次数返还（演示）；无后续待办。', 'canceled-overdue');
    if (item.cancellationBreach) return terminal('已取消：成交后采购方取消，已记违约（演示）', '成交后采购方取消：已记买方违约/信用扣分/违约金演示记账，供方服务费/GMV/成交量/价格样本/协议作废并返还启航次数；无后续待办。', 'cancellation-breach');
    return terminal('已取消：无后续待办', '需求已取消，不再进入交付/验收；如为未达成取消不产生违约。', 'canceled');
  }
  if (status === DEMAND_STATUS.rejected) return terminal('已驳回：商品合规审核未通过，交易关闭', '商品 3 次提交机会用尽仍未通过合规审核，悬赏单关闭作废（演示）；无后续待办。', 'rejected');
  if (status === DEMAND_STATUS.expired) return terminal('已过期：超过有效期自动关闭', '需求超过有效期自动关闭；无后续待办。', 'expired');
  if (status === DEMAND_STATUS.open) return supplier('等待供货企业认领并提交方案', 'claim-or-propose', '需求已在广场公开；供货企业可认领并提交方案。发布方可等待响应，0 家响应时可调整期望价/延长挂单期。', { stage: 'open', stageLabel: '待认领' });
  if (status === DEMAND_STATUS.claimed) return supplier('认领企业提交方案 / 需求方择优', 'propose', '已有企业认领；请已认领企业提交方案（或需求方等待/催促），随后需求方在「认领与提案」中处理方案。', { stage: 'claimed', stageLabel: '已认领' });
  if (status === DEMAND_STATUS.negotiating) return buyer('采购方处理方案（接受 / 拒绝 / 结束协商）', 'decide-proposal', '供方已提交方案；请采购方在「认领与提案」中择优接受、拒绝或结束某家协商。接受后进入供方生成商品/上传证明阶段。', { stage: 'negotiating', stageLabel: '协商中' });
  return terminal('暂无待办', '当前状态无明确下一步动作；可查看时间线/履约进度。', 'unknown');
}
function completedStep(f, when, num, autoDays, demandId) {
  const auto = Boolean(f && f.autoAccepted);
  const acceptedAt = num(f && f.acceptedAt);
  const label = auto ? '已完成：系统自动验收通过，交易最终生效' : '已完成：买方验收通过，交易最终生效';
  return { demandId: String(demandId || ''), stage: 'completed', status: 'completed', role: 'none', roleLabel: '无待办（终态）', action: 'none', actionKey: 'none', actionLabel: '无', label, title: label,
    hint: '验收时间 ' + when(acceptedAt) + (auto ? '（交付后超 ' + autoDays + ' 天未验收，系统自动验收保护供方）' : '（买方确认验收）') + '；服务费/GMV/成交量/价格历史已转正确认（演示）；无后续待办。', dueAt: null, autoAcceptAt: num(f && f.autoAcceptAt) || null, remainingMs: null, remainingDays: null, overdue: false, autoAcceptOverdue: false, terminal: true, terminalReason: auto ? 'auto-accepted' : 'completed', urgency: 'done', fulfillmentStatus: 'completed', stageLabel: '已完成（验收通过）', nextStep: { role: 'none', roleLabel: '无待办（终态）', action: 'none', actionKey: 'none', actionLabel: '无', label, hint: '服务费/GMV/成交量/价格历史已转正确认；无后续待办。' } };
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
  getDemandNextStep,
};

export default bountyApi;
