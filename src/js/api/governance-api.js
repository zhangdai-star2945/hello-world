/**
 * 治理层数据接口（网页端 MVP；全部本地 localStorage sidecar：sxg:governance:*）
 * ------------------------------------------------------------------
 * 原则：不改 core、不改旧业务存储/返回结构；旧数据无 sidecar 时按「无治理记录」降级。
 * 全部金额为整数分；服务费/保证金/信用承保/返利均为演示记录（不真实扣款/吸储/授信）。
 */
import { STORAGE_KEYS } from '../core/constants.js';
import { local } from './storage.js';
import { nowMs, yearOf } from '../governance/clock.js';
import { GOVERNANCE_POLICY as P, getPolicy, classifyCategory, quoteServiceFee } from '../governance/policy.js';

export const GOV_PREFIX = 'sxg:governance:';
export const GOV_KEYS = {
  demands: GOV_PREFIX + 'demands',
  proposals: GOV_PREFIX + 'proposals',
  prices: GOV_PREFIX + 'price-history',
  enterprises: GOV_PREFIX + 'enterprises',
  buyers: GOV_PREFIX + 'buyers',
  ledger: GOV_PREFIX + 'ledger',
  reviews: GOV_PREFIX + 'reviews',
  agreements: GOV_PREFIX + 'agreements',
  settlements: GOV_PREFIX + 'settlements',
  penalties: GOV_PREFIX + 'merchant-penalties',
  switchLog: GOV_PREFIX + 'switch-log',
  relatedGroups: GOV_PREFIX + 'related-groups',
  relatedReviews: GOV_PREFIX + 'related-reviews',
  breaches: GOV_PREFIX + 'cancellation-breaches',
  platformFeed: GOV_PREFIX + 'platform-feed',
  fulfillmentIncidents: GOV_PREFIX + 'fulfillment-incidents',
};
const DAY_MS = 86400000;
const ok = (data) => ({ ok: true, data, error: null });
const fail = (code, message, extra) => ({ ok: false, data: null, error: { code, message, ...(extra || {}) } });
const intOf = (value) => { const num = Number(value); return Number.isFinite(num) ? Math.trunc(num) : 0; };
const read = (key, fallback) => { const value = local.get(key, fallback); return value === null || value === undefined ? fallback : value; };
const write = (key, value) => { local.set(key, value); return value; };
const nowOr = (atMs) => (Number.isFinite(Number(atMs)) ? Number(atMs) : nowMs());
const yuan = (cents) => (intOf(cents) / 100).toFixed(2);
const readDemands = () => { const list = local.get(STORAGE_KEYS.demands, []); return Array.isArray(list) ? list : []; };
const findDemand = (demandId) => readDemands().find((item) => item && item.id === String(demandId || '')) || null;
const scoreOf = (score) => Math.max(0, Math.min(intOf(P.creditMax) || 100, intOf(score)));
/** 信用承保开关次数上限：基础 2 次；信用≥90 → 4 次；信用≥95 → 6 次（滚动 30 天） */
export function creditSwitchLimitForScore(score) {
  const s = intOf(score);
  if (s >= Number(P.creditSwitchExcellentScore)) return intOf(P.creditSwitchExcellentLimit);
  if (s >= Number(P.creditSwitchGoodScore)) return intOf(P.creditSwitchGoodLimit);
  return intOf(P.creditSwitchBaseLimit);
}
/** 信用承保额度：80–89→¥2,000；90–94→¥5,000；≥95→¥10,000；低于 80/黑名单→0 */
export function creditGuaranteeLimitForScore(score, blacklist = false) {
  if (blacklist) return 0;
  const s = intOf(score);
  if (s < Number(P.creditGuaranteeMinScore)) return 0;
  if (s >= Number(P.creditSwitchExcellentScore)) return intOf(P.creditGuaranteeLimitExcellentCents);
  if (s >= Number(P.creditSwitchGoodScore)) return intOf(P.creditGuaranteeLimitGoodCents);
  return intOf(P.creditGuaranteeLimitCents);
}
/** V2-R1 信用承保演示保费（分/次，仅成功开启）：80–89 ¥10；90–94 ¥20；≥95 ¥30；低于80/不可开启为0 */
export function creditGuaranteePremiumForScore(score) {
  const s = intOf(score);
  if (s < Number(P.creditGuaranteeMinimumScore || P.creditGuaranteeMinScore)) return 0;
  if (s >= Number(P.creditSwitchExcellentScore)) return intOf(P.creditGuaranteePremiumExcellentCents);
  if (s >= Number(P.creditSwitchGoodScore)) return intOf(P.creditGuaranteePremiumGoodCents);
  return intOf(P.creditGuaranteePremiumBaseCents);
}
function switchWindowMs() { return Math.max(1, Number(P.creditSwitchWindowDays) || 30) * DAY_MS; }
function recentSwitchHistory(profile, now) {
  const history = Array.isArray(profile.switchHistory) ? profile.switchHistory : [];
  const since = now - switchWindowMs();
  return history.filter((item) => item && intOf(item.at) > since && intOf(item.at) <= now).sort((a, b) => intOf(a.at) - intOf(b.at));
}
function guaranteeActiveOf(profile, now) {
  if (profile.creditGuarantee !== true) return false;
  if (profile.blacklist || intOf(profile.creditScore) < Number(P.creditGuaranteeMinScore)) return false;
  const until = intOf(profile.creditGuaranteedUntil);
  return until > 0 && now < until;
}

/* ============================ 政策 / 费率 ============================ */
export { getPolicy, classifyCategory, quoteServiceFee };
export function getPolicySummary() {
  return {
    policy: P,
    essential: Object.keys(P.essentialCategories).map((id) => ({ id, name: P.essentialCategories[id] })),
    nonEssential: Object.keys(P.nonEssentialCategories).map((id) => ({ id, name: P.nonEssentialCategories[id] })),
    tiers: P.feeTiers.map((t) => ({ label: t.label, rateBp: t.rateBp })),
    demoNotice: P.demoNotice,
  };
}

/* ============================ 需求挂载（longTerm 等 sidecar） ============================ */
function readDemandMetaMap() { const map = read(GOV_KEYS.demands, {}); return map && typeof map === 'object' && !Array.isArray(map) ? map : {}; }
export function getDemandMeta(demandId) { return readDemandMetaMap()[String(demandId || '')] || null; }
export function attachDemand(demandId, meta = {}) {
  const id = String(demandId || '');
  if (!id) return fail('DEMAND_REQUIRED', '缺少需求编号');
  const map = readDemandMetaMap();
  const longTerm = meta.longTerm === true;
  const record = {
    demandId: id,
    longTerm,
    termDays: longTerm ? (intOf(meta.termDays) || P.longTermDays) : 0,
    categoryId: String(meta.categoryId || ''),
    targetUnit: String(meta.targetUnit || ''),
    targetQty: intOf(meta.targetQty),
    targetPriceCents: intOf(meta.targetPriceCents),
    requesterId: String(meta.requesterId || ''),
    attachedAt: nowOr(meta.atMs),
    ...(meta.longTermRequested !== undefined ? { longTermRequested: meta.longTermRequested === true, longTermCommitmentOk: meta.longTermCommitmentOk === true, longTermRejectedReason: String(meta.longTermRejectedReason || '') } : {}),
    ...(meta.longTermExemption !== undefined ? { longTermExemption: meta.longTermExemption === true, longTermExemptionBasis: meta.longTermExemptionBasis || null } : {}),
  };
  map[id] = record;
  write(GOV_KEYS.demands, map);
  return ok({ meta: record });
}

/* ============================ 成交价历史 / 参考价（30 天，模拟时钟） ============================ */
export function getPriceHistory(filter = {}) {
  const sinceMs = Number.isFinite(Number(filter.sinceMs)) ? Number(filter.sinceMs) : 0;
  return read(GOV_KEYS.prices, []).filter((item) => {
    if (!item) return false;
    // §1.7 参考价只统计有效成交：剔除已作废/取消/退款/无效样本（除非显式审计查询）
    if (filter.includeInvalid !== true && filter.includeVoid !== true) {
      if (item.voidedAt || item.valid === false || item.provisional === true || item.finalized === false || ['void', 'invalid', 'canceled', 'refunded', 'provisional', 'pending'].indexOf(String(item.status || '')) >= 0) return false;
    }
    if (filter.categoryId && item.categoryId !== filter.categoryId) return false;
    if (filter.unit && item.unit !== filter.unit) return false;
    if (filter.demandId && item.demandId !== filter.demandId) return false;
    if (filter.merchantId && item.merchantId !== filter.merchantId) return false;
    return intOf(item.at) >= sinceMs;
  });
}
/** 近 30 天（按模拟时钟）同品类同单位最低成交价；无历史 → null（冷启动） */
export function getReferencePrice(params = {}) {
  const atMs = nowOr(params.atMs);
  const windowDays = Number.isFinite(Number(params.windowDays)) ? Number(params.windowDays) : P.referenceWindowDays;
  const list = getPriceHistory({ categoryId: String(params.categoryId || ''), unit: String(params.unit || '') })
    .filter((item) => intOf(item.at) >= atMs - windowDays * DAY_MS && intOf(item.at) <= atMs);
  if (!list.length) return null;
  const min = list.reduce((best, item) => (intOf(item.priceCents) < intOf(best.priceCents) ? item : best), list[0]);
  return { categoryId: min.categoryId, unit: min.unit, priceCents: intOf(min.priceCents), sampleCount: list.length, windowDays, atMs, minAt: intOf(min.at), demandId: min.demandId || '' };
}

/* ============================ 提案治理评估 ============================ */
/**
 * @param {{demandId?:string,demand?:object,categoryId?:string,unit?:string,priceCents:number,costCents?:number|null,merchantId?:string,atMs?:number}} input
 * @returns {{ok:boolean,errors:Array<{code:string,message:string,field?:string}>,flags:string[],warnings:string[],marginBp:number|null,costCents:number|null,costUndisclosed:boolean,reference:object|null,category:object}}
 */
export function evaluateProposalMeta(input = {}) {
  const atMs = nowOr(input.atMs);
  const demand = input.demand || findDemand(input.demandId) || {};
  const categoryId = String(input.categoryId || demand.categoryId || '');
  const unit = String(input.unit || demand.targetUnit || '');
  const priceCents = intOf(input.priceCents);
  const category = classifyCategory(categoryId);
  const errors = [];
  const flags = [];
  const warnings = [];
  const capBp = Number.isFinite(Number(input.marginCapBp)) ? Number(input.marginCapBp) : P.necessityMarginCapBp;
  let costCents = null;
  const rawCost = input.costCents;
  const costProvided = rawCost !== undefined && rawCost !== null && rawCost !== '';
  if (costProvided) {
    const n = Number(rawCost);
    if (!Number.isInteger(n) || n < 0) errors.push({ code: 'GOV_COST_INVALID', message: '成本单价需为不小于 0 的金额（精确到分）', field: 'costCents' });
    else costCents = n;
  }
  let marginBp = null;
  if (costCents !== null && priceCents > 0) {
    marginBp = Math.round(((priceCents - costCents) / priceCents) * 10000);
  }
  let costUndisclosed = false;
  if (category.essential) {
    if (costCents === null) {
      costUndisclosed = true;
      warnings.push('costUndisclosed');
      flags.push('costUndisclosed');
      // R3 裁决：必需品成本公开为硬约束（缺失 → GOV_COST_REQUIRED；非法值已在上方报 GOV_COST_INVALID）
      if (!costProvided) errors.push({ code: 'GOV_COST_REQUIRED', message: '生活必需品需公开成本单价（元/单位）后才能提交方案', field: 'costCents' });
    } else if (priceCents > 0) {
      if (priceCents < costCents) errors.push({ code: 'GOV_BELOW_COST', message: '必需品报价不得低于公开成本价（成本 ' + yuan(costCents) + ' 元，报价 ' + yuan(priceCents) + ' 元）', field: 'priceCents' });
      else if (marginBp > capBp) errors.push({ code: 'GOV_MARGIN_CAP', message: '必需品毛利率不得超过 ' + (capBp / 100) + '%（当前 ' + (marginBp / 100).toFixed(1) + '%）', field: 'priceCents' });
    }
  }
  const ref = getReferencePrice({ categoryId, unit, atMs });
  let reference = null;
  if (ref) {
    reference = { priceCents: ref.priceCents, sampleCount: ref.sampleCount, diffBp: ref.priceCents > 0 ? Math.round(((priceCents - ref.priceCents) / ref.priceCents) * 10000) : 0 };
    if (priceCents * 10000 > ref.priceCents * (10000 + P.highPriceBp)) flags.push('highPrice');
    if (priceCents * 10000 < ref.priceCents * (10000 - P.abnormalLowBp)) flags.push('abnormalLow');
  }
  return { ok: errors.length === 0, errors, flags, warnings, marginBp, costCents, costUndisclosed, reference, category, atMs };
}

/** 记录提案治理元数据（成本/毛利/标记/参考价）；abnormalLow → 进复核队列 */
export function recordProposalMeta(demandId, proposalId, meta = {}) {
  const map = read(GOV_KEYS.proposals, {});
  const key = String(demandId || '') + '|' + String(proposalId || '');
  const flags = Array.isArray(meta.flags) ? meta.flags.slice() : [];
  const record = {
    demandId: String(demandId || ''), proposalId: String(proposalId || ''), merchantId: String(meta.merchantId || ''),
    priceCents: intOf(meta.priceCents), costCents: meta.costCents === null || meta.costCents === undefined ? null : intOf(meta.costCents),
    marginBp: meta.marginBp === null || meta.marginBp === undefined ? null : intOf(meta.marginBp),
    costUndisclosed: meta.costUndisclosed === true, flags,
    referencePriceCents: meta.referencePriceCents === null || meta.referencePriceCents === undefined ? null : intOf(meta.referencePriceCents),
    at: nowOr(meta.atMs),
  };
  map[key] = record;
  write(GOV_KEYS.proposals, map);
  let review = null;
  if (flags.indexOf('abnormalLow') >= 0) {
    review = pushReview({ type: 'abnormalLow', demandId: record.demandId, proposalId: record.proposalId, merchantId: record.merchantId, priceCents: record.priceCents, referencePriceCents: record.referencePriceCents, at: record.at });
  }
  return ok({ meta: record, review });
}
export function getProposalMeta(demandId, proposalId) { return read(GOV_KEYS.proposals, {})[String(demandId || '') + '|' + String(proposalId || '')] || null; }

/* ============================ 企业信用 / 保证金 / 黑名单 ============================ */
function readEnterprises() { const map = read(GOV_KEYS.enterprises, {}); return map && typeof map === 'object' && !Array.isArray(map) ? map : {}; }
function defaultStarterCredit() {
  return { status: 'none', limitCents: P.starterCreditLimitCents, usedOrders: 0, maxOrders: P.starterCreditMaxOrders, grantedAt: null, expiresAt: null, lastUsedAt: null, revokedReason: '', usages: [], usedRefs: [] };
}
/** 旧 profile 缺字段兼容 + 自动到期/撤销/用尽归一（写回由调用方 saveEnterprise 负责） */
function normalizeStarterCredit(profile, now) {
  const d = defaultStarterCredit();
  const raw = profile.starterCredit && typeof profile.starterCredit === 'object' ? profile.starterCredit : {};
  const sc = { ...d, ...raw };
  sc.limitCents = intOf(raw.limitCents) > 0 ? intOf(raw.limitCents) : d.limitCents;
  sc.maxOrders = intOf(raw.maxOrders) > 0 ? intOf(raw.maxOrders) : d.maxOrders;
  sc.usedOrders = Math.max(0, intOf(raw.usedOrders));
  sc.usages = Array.isArray(raw.usages) ? raw.usages : [];
  sc.usedRefs = Array.isArray(raw.usedRefs) ? raw.usedRefs.map((x) => String(x)).filter(Boolean) : [];
  // 旧 profile 只有 usedOrders 没有 usedRefs：保留旧已用次数，不回退也不伪造 demand 绑定
  if (sc.usedOrders < sc.usedRefs.length) sc.usedOrders = sc.usedRefs.length;
  if (['none', 'active', 'used-up', 'expired', 'revoked'].indexOf(sc.status) < 0) sc.status = 'none';
  sc.revokedReason = typeof raw.revokedReason === 'string' ? raw.revokedReason : '';
  if (sc.status === 'active') {
    if (sc.expiresAt && now >= intOf(sc.expiresAt)) {
      sc.status = 'expired';
    } else if (profile.blacklist || intOf(profile.creditScore) < Number(P.starterCreditMinCreditScore)) {
      sc.status = 'revoked';
      sc.revokedReason = profile.blacklist ? '黑名单限制：启航信用自动撤销' : ('信用分低于 ' + P.starterCreditMinCreditScore + '：启航信用自动撤销');
    } else if (sc.usedOrders >= sc.maxOrders) {
      sc.status = 'used-up';
    }
  }
  return sc;
}
export function getEnterpriseProfile(merchantId) {
  const id = String(merchantId || '');
  const stored = readEnterprises()[id] || {};
  const DAY = 86400000;
  const profile = Object.assign({
    merchantId: id, creditScore: P.creditScoreDefault, depositCents: 0, creditGuarantee: false,
    blacklist: false, violations: [], volumeCents: 0, noResponseCount: 0, demo: true,
    blacklistType: '', autoBlacklistUntil: null, lastCreditRecoveryAt: 0, lastViolationAt: 0, creditRecoveries: [],
    starterCredit: defaultStarterCredit(),
    creditGuaranteedAt: null, creditGuaranteedUntil: null, creditGuaranteeExpiredAt: null, switchHistory: [], guaranteeFees: [],
    enterpriseInfo: null, relatedGroupId: '', relatedEnterprises: [], suspectedSameController: false, relatedWarnings: [],
  }, stored, { merchantId: id });
  const now = nowMs();
  let changed = false;
  if (!Array.isArray(profile.switchHistory)) { profile.switchHistory = []; changed = true; }
  profile.switchHistory = profile.switchHistory.filter((item) => item && Number.isFinite(Number(item.at))).map((item) => ({ ...item, at: intOf(item.at), enabled: item.enabled === true }));
  if (!Array.isArray(profile.relatedEnterprises)) profile.relatedEnterprises = [];
  if (!Array.isArray(profile.relatedWarnings)) profile.relatedWarnings = [];
  if (!Array.isArray(profile.guaranteeFees)) { profile.guaranteeFees = []; changed = true; }
  profile.guaranteeFees = profile.guaranteeFees.filter((f) => f && Number.isFinite(Number(f.at))).map((f) => ({ ...f, at: intOf(f.at), premiumCents: Math.max(0, intOf(f.premiumCents)), creditScore: intOf(f.creditScore), status: String(f.status || 'accrued-demo') }));
  if (!profile.creditGuaranteedAt) profile.creditGuaranteedAt = null;
  const prevStarterCredit = JSON.stringify(profile.starterCredit || null);
  profile.starterCredit = normalizeStarterCredit(profile, now);
  if (JSON.stringify(profile.starterCredit) !== prevStarterCredit) changed = true;
  // §1.4 信用承保：旧 profile 的 true 无期限 → 迁移为自 grantedAt/now 起 90 天；到期自动失效
  const validDays = Number(P.creditGuaranteeValidDays) || 90;
  if (profile.creditGuarantee === true && !(intOf(profile.creditGuaranteedUntil) > 0)) {
    const baseAt = intOf(profile.creditGuaranteedAt) > 0 ? intOf(profile.creditGuaranteedAt) : now;
    profile.creditGuaranteedAt = baseAt;
    profile.creditGuaranteedUntil = baseAt + validDays * DAY_MS;
    profile.creditGuaranteeMigratedAt = now;
    changed = true;
  }
  if (profile.creditGuarantee === true && intOf(profile.creditGuaranteedUntil) > 0 && now >= intOf(profile.creditGuaranteedUntil)) {
    profile.creditGuarantee = false;
    profile.creditGuaranteeExpiredAt = now;
    profile.creditGuaranteeExpiredFromUntil = profile.creditGuaranteedUntil;
    changed = true;
  }
  profile.creditGuarantee = profile.creditGuarantee === true;
  // task-72：自动拉黑 30 天到期自动解除并恢复信用至 60（手动黑名单 indefinite，不在此解除）
  if (profile.blacklist && profile.blacklistType === 'auto' && intOf(profile.autoBlacklistUntil) > 0 && now >= intOf(profile.autoBlacklistUntil)) {
    const before = intOf(profile.creditScore);
    const recoverScore = Number.isFinite(Number(P.autoBlacklistRecoveryScore)) ? Number(P.autoBlacklistRecoveryScore) : 60;
    profile.blacklist = false; profile.blacklistType = ''; profile.blacklistReason = ''; profile.autoBlacklistUntil = null;
    profile.creditScore = Math.max(before, recoverScore);
    profile.lastCreditRecoveryAt = now; profile.autoBlacklistLiftedAt = now;
    profile.creditRecoveries = (profile.creditRecoveries || []).concat([{ at: now, type: 'auto-blacklist-expired', scoreBefore: before, scoreAfter: profile.creditScore, note: '自动拉黑期满 ' + (Number(P.autoBlacklistDays) || 30) + ' 天：解除并恢复信用至 ' + profile.creditScore }]);
    changed = true;
  }
  // task-72：非黑名单且距上次违规/上次恢复满 30 自然日，每周期 +5（上限 100）
  if (!profile.blacklist && intOf(profile.creditScore) < (P.creditMax || 100)) {
    const days = Number(P.creditRecoveryDays) || 30;
    const bonus = Number(P.creditRecoveryBonus) || 5;
    const maxScore = P.creditMax || 100;
    let anchor = Math.max(intOf(profile.lastViolationAt) || 0, intOf(profile.lastCreditRecoveryAt) || 0);
    if (!anchor) { profile.lastCreditRecoveryAt = now; anchor = now; changed = true; }
    let guard = 0;
    while (!profile.blacklist && intOf(profile.creditScore) < maxScore && now - anchor >= days * DAY && guard < 200) {
      const at = anchor + days * DAY;
      const before = intOf(profile.creditScore);
      const after = Math.min(maxScore, before + bonus);
      profile.creditScore = after; profile.lastCreditRecoveryAt = at;
      profile.creditRecoveries = (profile.creditRecoveries || []).concat([{ at, type: 'periodic-credit-recovery', delta: bonus, scoreBefore: before, scoreAfter: after, note: '非黑名单满 ' + days + ' 天周期：信用 +' + bonus }]);
      anchor = at; guard += 1; changed = true;
    }
  }
  const recentSwitches = recentSwitchHistory(profile, now);
  const switchLimit = creditSwitchLimitForScore(profile.creditScore);
  profile.switchUsed = recentSwitches.length;
  profile.switchLimit = switchLimit;
  profile.remainingSwitches = Math.max(0, switchLimit - recentSwitches.length);
  profile.creditSwitchUsed = profile.switchUsed;
  profile.creditSwitchLimit = profile.switchLimit;
  profile.creditSwitchRemaining = profile.remainingSwitches;
  profile.creditSwitchWindowDays = Number(P.creditSwitchWindowDays) || 30;
  profile.creditSwitchResetAt = recentSwitches.length ? intOf(recentSwitches[0].at) + switchWindowMs() : null;
  profile.guaranteeLimitCents = creditGuaranteeLimitForScore(profile.creditScore, profile.blacklist);
  profile.creditGuaranteeLimitCents = profile.guaranteeLimitCents;
  profile.creditGuaranteeActive = guaranteeActiveOf(profile, now);
  profile.creditGuaranteeValidDays = validDays;
  profile.guaranteePremiumCents = creditGuaranteePremiumForScore(profile.creditScore); // 当前信用档“本次开启”建议演示保费
  profile.guaranteePremiumTotalCents = profile.guaranteeFees.reduce((sum, fee) => sum + intOf(fee.premiumCents), 0);
  profile.lastGuaranteePremiumCents = profile.guaranteeFees.length ? intOf(profile.guaranteeFees[profile.guaranteeFees.length - 1].premiumCents) : 0;
  profile.creditGuaranteePremiumTierLabel = intOf(profile.creditScore) >= Number(P.creditSwitchExcellentScore) ? '优秀档（≥95）' : (intOf(profile.creditScore) >= Number(P.creditSwitchGoodScore) ? '良好档（90–94）' : (intOf(profile.creditScore) >= Number(P.creditGuaranteeMinScore) ? '基础档（80–89）' : '不可开启（<80/黑名单）'));
  if (changed) saveEnterprise(profile);
  return profile;
}
function saveEnterprise(profile) { const map = readEnterprises(); map[profile.merchantId] = profile; write(GOV_KEYS.enterprises, map); return profile; }
export function topUpDeposit(merchantId, amountCents) {
  const id = String(merchantId || '');
  if (!id) return fail('UNAUTHORIZED', '缺少企业账号');
  const amount = Number(amountCents);
  if (!Number.isInteger(amount) || amount <= 0) return fail('GOV_AMOUNT_INVALID', '演示充值金额需为正整数（分）');
  const profile = getEnterpriseProfile(id);
  profile.depositCents = intOf(profile.depositCents) + amount;
  profile.lastTopUpAt = nowMs();
  profile.demo = true;
  saveEnterprise(profile);
  return ok({ profile, demoNotice: P.demoNotice });
}
export function setCreditGuarantee(merchantId, enabled) {
  const id = String(merchantId || '');
  if (!id) return fail('UNAUTHORIZED', '缺少企业账号');
  const profile = getEnterpriseProfile(id);
  const now = nowMs();
  const want = enabled === true;
  const activeNow = guaranteeActiveOf(profile, now);
  // V2-R1：同值重复设置（已开再开/已关再关，含有效/过期归一后）幂等 no-op：不计开关次数、不延有效期、不加/不退保费
  if (want === activeNow) {
    const fresh = getEnterpriseProfile(id);
    if (!want && fresh.creditGuarantee === true) { fresh.creditGuarantee = false; saveEnterprise(fresh); }
    return ok({
      profile: fresh, creditGuarantee: fresh.creditGuarantee === true, active: fresh.creditGuaranteeActive === true,
      idempotent: true, counted: false, chargeCents: 0, premiumCents: 0, fee: null, fees: fresh.guaranteeFees || [], totalPremiumCents: intOf(fresh.guaranteePremiumTotalCents), switch: null,
      limit: fresh.switchLimit, used: fresh.switchUsed, remaining: fresh.remainingSwitches, expiresAt: fresh.creditGuaranteedUntil || null, guaranteeLimitCents: fresh.guaranteeLimitCents,
      message: want ? '信用承保已生效中（幂等 no-op：不重复计次、不延长有效期、不计保费）' : '信用承保已关闭（幂等 no-op：不重复计次、不计保费）',
      demoNotice: '演示信用承保：不真实授信/扣款；同值重复设置幂等不计次；仅成功开启按信用档记演示保费 accrued-demo，关闭不退',
    });
  }
  const minScore = Number(P.creditGuaranteeMinScore) || 80;
  if (want) {
    if (profile.blacklist) return fail('GOV_GUARANTEE_BLACKLISTED', '已列入黑名单，不能开启信用承保；请先解除黑名单');
    if (intOf(profile.creditScore) < minScore) return fail('GOV_GUARANTEE_SCORE_LOW', '信用分需≥' + minScore + ' 才能开启信用承保（当前 ' + intOf(profile.creditScore) + '）');
    const relatedGate = relatedFacilityGate(profile, 'creditGuarantee', now);
    if (!relatedGate.ok) return fail(relatedGate.code, relatedGate.message, relatedGate.extra || {});
  }
  const recent = recentSwitchHistory(profile, now);
  const limit = creditSwitchLimitForScore(profile.creditScore);
  const windowDays = Number(P.creditSwitchWindowDays) || 30;
  if (recent.length >= limit) {
    const resetAt = recent.length ? intOf(recent[0].at) + switchWindowMs() : null;
    return fail('GOV_GUARANTEE_SWITCH_LIMIT', '信用承保开启/关闭近 ' + windowDays + ' 天已用 ' + recent.length + '/' + limit + ' 次，达到上限；请' + (resetAt ? '于 ' + new Date(resetAt).toLocaleString('zh-CN') + ' 后' : '稍后') + '再试（信用分≥90 可提升至 ' + P.creditSwitchGoodLimit + ' 次、≥95 可提升至 ' + P.creditSwitchExcellentLimit + ' 次）', { windowDays, window: windowDays, limit, used: recent.length, remaining: 0, resetAt, creditScore: intOf(profile.creditScore) });
  }
  const validDays = Number(P.creditGuaranteeValidDays) || 90;
  const premiumCents = want ? creditGuaranteePremiumForScore(profile.creditScore) : 0;
  const fee = want ? {
    id: 'GF' + now + '-' + ((profile.guaranteeFees || []).length + 1), at: now, premiumCents, creditScore: intOf(profile.creditScore),
    tierLabel: profile.creditGuaranteePremiumTierLabel, status: 'accrued-demo', note: '信用承保成功开启演示保费（不真实扣款，关闭不退）',
  } : null;
  profile.creditGuarantee = want;
  if (want) {
    profile.creditGuaranteedAt = now;
    profile.creditGuaranteedUntil = now + validDays * DAY_MS;
    profile.creditGuaranteeExpiredAt = null;
  } else {
    // 关闭不延长有效期：清空 until，保留历史授予时间
    profile.creditGuaranteedUntil = null;
    profile.creditGuaranteeClosedAt = now;
  }
  const guaranteeLimitCents = creditGuaranteeLimitForScore(profile.creditScore, profile.blacklist);
  const entry = {
    at: now, enabled: want, creditScore: intOf(profile.creditScore), limit, usedBefore: recent.length, usedAfter: recent.length + 1,
    guaranteeLimitCents, expiresAt: want ? profile.creditGuaranteedUntil : null,
    premiumCents, premiumCharged: want, feeStatus: want ? 'accrued-demo' : '', feeId: fee ? fee.id : '',
  };
  profile.switchHistory = profile.switchHistory.concat([entry]);
  if (want && fee) profile.guaranteeFees = (profile.guaranteeFees || []).concat([fee]);
  profile.lastGuaranteeSwitchAt = now;
  profile.demo = true;
  saveEnterprise(profile);
  appendSwitchLog({ ...entry, merchantId: id });
  if (want) noteRelatedAllocation(profile, 'creditGuarantee', now);
  const fresh = getEnterpriseProfile(id);
  return ok({
    profile: fresh, creditGuarantee: fresh.creditGuarantee === true, active: fresh.creditGuaranteeActive === true,
    idempotent: false, counted: true, chargeCents: premiumCents, premiumCents, fee, fees: fresh.guaranteeFees || [], totalPremiumCents: intOf(fresh.guaranteePremiumTotalCents),
    limit: fresh.switchLimit, used: fresh.switchUsed, remaining: fresh.remainingSwitches,
    expiresAt: fresh.creditGuaranteedUntil || null, guaranteeLimitCents: fresh.guaranteeLimitCents,
    switch: entry,
    message: want ? '已开启演示信用承保：有效期 ' + validDays + ' 天，额度 ¥' + yuan(guaranteeLimitCents) + '；本次演示保费 ¥' + yuan(premiumCents) + '（accrued-demo，不真实扣款，关闭不退）' : '已关闭演示信用承保（不延长有效期；已记演示保费不退还）',
    demoNotice: '演示信用承保：不真实授信/扣款；有效期 ' + validDays + ' 天，额度按信用分档（¥' + yuan(guaranteeLimitCents) + '）；成功开启按信用档记演示保费（不真实扣款，关闭不退）',
  });
}
export function setBlacklist(merchantId, enabled, reason = '') {
  const id = String(merchantId || '');
  if (!id) return fail('UNAUTHORIZED', '缺少企业账号');
  const profile = getEnterpriseProfile(id);
  const wasBlacklisted = profile.blacklist === true;
  profile.blacklist = enabled === true;
  profile.blacklistReason = enabled === true ? String(reason || '演示拉黑') : '';
  profile.blacklistType = enabled === true ? 'manual' : '';
  profile.autoBlacklistUntil = null;
  if (enabled === true) {
    const now = nowMs();
    profile.violations = (profile.violations || []).concat([{ at: now, type: 'blacklist', note: profile.blacklistReason }]);
    profile.lastViolationAt = now;
    if (intOf(profile.creditScore) > 0) profile.creditScore = Math.max(0, intOf(profile.creditScore) - 20);
    if (profile.starterCredit && profile.starterCredit.status === 'active') {
      profile.starterCredit.status = 'revoked';
      profile.starterCredit.revokedReason = '列入黑名单：启航信用撤销' + (profile.blacklistReason ? '（' + profile.blacklistReason + '）' : '');
    }
  } else if (wasBlacklisted) {
    // 手动解除后从解除时起算 30 天恢复周期（不追溯黑名单期间的周期）
    profile.lastCreditRecoveryAt = nowMs();
  }
  profile.demo = true;
  saveEnterprise(profile);
  return ok({ profile, demoNotice: '演示黑名单：仅本机记录，不真实限制外部主体' });
}
function starterCreditStateOf(profile, atMs) {
  const sc = profile.starterCredit || defaultStarterCredit();
  const now = nowOr(atMs);
  const validStatus = sc.status === 'active' && !(sc.expiresAt && now >= intOf(sc.expiresAt)) && sc.usedOrders < sc.maxOrders;
  const active = Boolean(validStatus && !profile.blacklist && intOf(profile.creditScore) >= Number(P.starterCreditMinCreditScore));
  const maxOrders = intOf(sc.maxOrders) > 0 ? intOf(sc.maxOrders) : intOf(P.starterCreditMaxOrders);
  const usedOrders = Math.max(0, intOf(sc.usedOrders));
  const limitCents = intOf(sc.limitCents) > 0 ? intOf(sc.limitCents) : intOf(P.starterCreditLimitCents);
  return {
    active, status: sc.status || 'none', limitCents,
    usedOrders, maxOrders, remainingOrders: active ? Math.max(0, maxOrders - usedOrders) : 0,
    grantedAt: sc.grantedAt || null, expiresAt: sc.expiresAt || null, lastUsedAt: sc.lastUsedAt || null,
    coverageCents: active ? limitCents : 0,
    revokedReason: sc.revokedReason || '', creditScore: intOf(profile.creditScore), blacklist: Boolean(profile.blacklist), demoNotice: P.demoNotice,
  };
}
/**
 * 制度 A（演示）：新供货方启航信用
 * - 一次性开通：未黑名单、信用分≥80、未自备保证金≥¥500 且未开信用承保；
 * - 有效额度 ¥1,000 等价保证金，有效期 90 天，最多 3 笔成功认领/提案（仅在实际使用启航信用抵扣时扣次）；
 * - 重复开通 active 幂等；used-up/expired/revoked 不可重领（转正常保证金/信用承保）；不真实授信。
 */
export function activateStarterCredit(merchantId) {
  const id = String(merchantId || '');
  if (!id) return fail('UNAUTHORIZED', '缺少企业账号');
  const profile = getEnterpriseProfile(id);
  const sc = profile.starterCredit;
  const now = nowMs();
  if (sc.status === 'active') {
    return ok({ profile, starterCredit: starterCreditStateOf(profile, now), idempotent: true, message: '启航信用已生效中（无需重复开通）', demoNotice: P.demoNotice });
  }
  if (sc.status === 'used-up' || sc.status === 'expired' || sc.status === 'revoked') {
    return fail('STARTER_CREDIT_UNAVAILABLE', '启航信用已' + (sc.status === 'used-up' ? '用完' : (sc.status === 'expired' ? '到期' : '被撤销')) + (sc.revokedReason ? '（' + sc.revokedReason + '）' : '') + '，不可重复领取；请自备演示保证金≥¥' + yuan(P.depositMinCents) + ' 或开通信用承保（演示）');
  }
  if (profile.blacklist) return fail('STARTER_CREDIT_BLACKLISTED', '当前企业已被列入黑名单，不能开通新商启航信用（演示）；请先解除黑名单');
  const minScore = Number(P.starterCreditMinCreditScore) || 80;
  if (intOf(profile.creditScore) < minScore) return fail('STARTER_CREDIT_SCORE_LOW', '信用分需≥' + minScore + ' 才能开通新商启航信用（当前 ' + intOf(profile.creditScore) + '）；请恢复正常信用后再试，或自备保证金/信用承保');
  if (profile.creditGuarantee || intOf(profile.depositCents) >= intOf(P.depositMinCents)) {
    return fail('STARTER_CREDIT_NOT_NEEDED', '已开通信用承保或自备演示保证金≥¥' + yuan(P.depositMinCents) + '，无需领取启航信用；原保证金/信用承保通道继续有效');
  }
  const relatedGate = relatedFacilityGate(profile, 'starterCredit', now);
  if (!relatedGate.ok) return fail(relatedGate.code, relatedGate.message, relatedGate.extra || {});
  const days = Number(P.starterCreditDays) || 90;
  const limit = intOf(P.starterCreditLimitCents) || 100000;
  const maxOrders = intOf(P.starterCreditMaxOrders) || 3;
  profile.starterCredit = { ...defaultStarterCredit(), status: 'active', limitCents: limit, usedOrders: 0, maxOrders, grantedAt: now, expiresAt: now + days * DAY_MS, lastUsedAt: null, revokedReason: '', usages: [], usedRefs: [] };
  profile.demo = true;
  saveEnterprise(profile);
  noteRelatedAllocation(profile, 'starterCredit', now);
  return ok({ profile, starterCredit: starterCreditStateOf(profile, now), idempotent: false, message: '已开通新商启航信用（演示）：最高等价保证金 ¥' + yuan(limit) + '，' + days + ' 天内最多 ' + maxOrders + ' 单成功认领/提案使用（同一需求认领+提案/多提案仅计 1 单），不真实授信', demoNotice: P.demoNotice });
}
/** 读取启航信用状态；到期 active 自动标记 expired 并落库（atMs 可选，默认治理时钟 nowMs） */
export function getStarterCreditState(merchantId, atMs) {
  const id = String(merchantId || '');
  if (!id) return fail('UNAUTHORIZED', '缺少企业账号');
  const profile = getEnterpriseProfile(id);
  const now = nowOr(atMs);
  if (profile.starterCredit && profile.starterCredit.status === 'active' && profile.starterCredit.expiresAt && now >= intOf(profile.starterCredit.expiresAt)) {
    profile.starterCredit.status = 'expired';
    saveEnterprise(profile);
  }
  const state = starterCreditStateOf(profile, now);
  return ok({ ...state, profile });
}
/** 记录一次启航信用使用（仅 bounty-claim-api 在实际新增认领/提案成功且本单使用了启航信用时调用） */
export function recordStarterCreditUse(merchantId, ref) {
  const id = String(merchantId || '');
  if (!id) return fail('UNAUTHORIZED', '缺少企业账号');
  const profile = getEnterpriseProfile(id);
  const now = nowMs();
  const sc = profile.starterCredit;
  sc.usedRefs = Array.isArray(sc.usedRefs) ? sc.usedRefs.map((x) => String(x)).filter(Boolean) : [];
  const isObj = ref && typeof ref === 'object';
  const demandId = String((isObj ? (ref.demandId || '') : '') || '').trim();
  const fallbackKey = isObj ? String(ref.refId || ref.id || ref.proposalId || ref.claimId || '').trim() : String(ref === undefined || ref === null ? '' : ref).trim();
  const dedupKey = demandId || fallbackKey || ('auto-' + now + '-' + ((sc.usages || []).length + 1));
  // §1.4：按需求去重——同一 demandId 的认领+提案/多提案只扣 1 次；已计过的需求直接幂等返回（即使已 used-up）
  if (demandId && sc.usedRefs.includes(dedupKey)) {
    return ok({ ...starterCreditStateOf(profile, now), deduplicated: true, exhausted: sc.status === 'used-up', usage: null, profile });
  }
  if (profile.starterCredit.status === 'active' && profile.starterCredit.expiresAt && now >= intOf(profile.starterCredit.expiresAt)) profile.starterCredit.status = 'expired';
  if (profile.starterCredit.status === 'expired') saveEnterprise(profile);
  const state = starterCreditStateOf(profile, now);
  if (!state.active) {
    const why = state.status === 'expired' ? '已到期' : (state.status === 'used-up' ? '已用完' : (state.status === 'revoked' ? '已被撤销' : (profile.blacklist ? '企业处于黑名单' : (intOf(profile.creditScore) < Number(P.starterCreditMinCreditScore) ? '信用分不足' : '尚未开通'))));
    return fail('STARTER_CREDIT_NOT_ACTIVE', '启航信用当前不可用（' + why + '）；请改用演示保证金或信用承保，或先开通/恢复资格');
  }
  if (fallbackKey && !demandId && sc.usedRefs.includes(dedupKey)) {
    return ok({ ...state, deduplicated: true, exhausted: sc.status === 'used-up', usage: null, profile });
  }
  sc.usedOrders = intOf(sc.usedOrders) + 1; sc.lastUsedAt = now;
  sc.usedRefs.push(dedupKey);
  const usage = { at: now, dedupKey, refunded: false, ref: isObj ? { type: ref.type || 'use', refId: ref.refId || ref.id || '', demandId, proposalId: ref.proposalId || '', claimId: ref.claimId || '' } : String(ref === undefined || ref === null ? '' : ref) };
  sc.usages = (Array.isArray(sc.usages) ? sc.usages : []).concat([usage]);
  if (sc.usedOrders >= sc.maxOrders) sc.status = 'used-up';
  profile.demo = true; saveEnterprise(profile);
  const next = starterCreditStateOf(profile, now);
  return ok({ ...next, deduplicated: false, exhausted: sc.status === 'used-up', usage, profile });
}
/**
 * §1.4/§1.7：成交后取消（agreed→canceled）冲回该需求占用的启航信用 1 次；
 * 仅冲回按需求记过的 usedRefs；若因此从 used-up 恢复且未到期/未撤销/非黑名单/信用≥80 → 恢复 active。
 * 已过期/已撤销不复活；不返还已关闭的信用承保开关次数。
 */
export function refundStarterCreditUse(merchantId, demandId, reason = '') {
  const id = String(merchantId || '');
  const key = String(demandId || '').trim();
  if (!id) return fail('UNAUTHORIZED', '缺少企业账号');
  if (!key) return fail('DEMAND_REQUIRED', '缺少需求编号');
  const profile = getEnterpriseProfile(id);
  const now = nowMs();
  const sc = profile.starterCredit;
  sc.usedRefs = Array.isArray(sc.usedRefs) ? sc.usedRefs.map((x) => String(x)).filter(Boolean) : [];
  const index = sc.usedRefs.indexOf(key);
  if (index < 0) {
    return ok({ ...starterCreditStateOf(profile, now), refunded: false, refundedRef: key, profile });
  }
  sc.usedRefs.splice(index, 1);
  sc.usedOrders = Math.max(0, intOf(sc.usedOrders) - 1);
  sc.usages = (Array.isArray(sc.usages) ? sc.usages : []).concat([{ at: now, type: 'refund', dedupKey: key, demandId: key, reason: String(reason || 'agreed 后取消：返还启航信用使用次数') }]);
  if (sc.status === 'used-up' && sc.usedOrders < sc.maxOrders && !(sc.expiresAt && now >= intOf(sc.expiresAt)) && !profile.blacklist && intOf(profile.creditScore) >= Number(P.starterCreditMinCreditScore)) sc.status = 'active';
  profile.demo = true;
  saveEnterprise(profile);
  const next = starterCreditStateOf(profile, now);
  return ok({ ...next, refunded: true, refundedRef: key, profile });
}
/**
 * 调整企业信用分（计划上架责任对齐，task-67）：clamp 0..100；可记违规事件；无响应计数 +1；
 * 信用分低于 lowCreditThreshold(60) → 自动进入黑名单（restricted，阻止再创建/运营计划上架）。
 * @returns {{ok:true,data:{profile:object,autoBlacklisted:boolean}}}
 */
export function adjustEnterpriseCredit(merchantId, delta, eventType = '', note = '') {
  const id = String(merchantId || '');
  if (!id) return fail('UNAUTHORIZED', '缺少企业账号');
  const now = nowMs();
  const DAY = 86400000;
  const profile = getEnterpriseProfile(id);
  const before = intOf(profile.creditScore);
  const score = Math.max(0, Math.min(P.creditMax || 100, before + intOf(delta)));
  profile.creditScore = score;
  if (eventType) {
    profile.violations = (profile.violations || []).concat([{ at: now, type: eventType, note: String(note || ''), delta: intOf(delta), scoreAfter: score }]);
  }
  if (eventType === 'merchant-no-response') profile.noResponseCount = intOf(profile.noResponseCount) + 1;
  if (eventType && (intOf(delta) < 0 || eventType === 'merchant-no-response' || eventType === 'merchant-cancelled')) {
    profile.lastViolationAt = now;
    // 新的违规重置周期恢复锚点
    if (intOf(profile.lastCreditRecoveryAt) < now) profile.lastCreditRecoveryAt = 0;
  }
  let autoBlacklisted = false;
  const threshold = Number.isFinite(Number(P.lowCreditThreshold)) ? Number(P.lowCreditThreshold) : 60;
  if (score < threshold && !profile.blacklist) {
    const days = Number(P.autoBlacklistDays) || 30;
    const recoverScore = Number.isFinite(Number(P.autoBlacklistRecoveryScore)) ? Number(P.autoBlacklistRecoveryScore) : 60;
    profile.blacklist = true;
    profile.blacklistType = 'auto';
    profile.autoBlacklistUntil = now + days * DAY;
    profile.blacklistReason = '信用分低于 ' + threshold + ' 自动限制（演示，' + days + ' 天后自动解除并恢复至 ' + recoverScore + '）';
    profile.violations = (profile.violations || []).concat([{ at: now, type: 'auto-blacklist', note: profile.blacklistReason, delta: 0, scoreAfter: score, autoBlacklistUntil: profile.autoBlacklistUntil }]);
    autoBlacklisted = true;
  } else if (score < threshold) autoBlacklisted = true;
  if (profile.starterCredit && profile.starterCredit.status === 'active' && (intOf(delta) < 0 || score < Number(P.starterCreditMinCreditScore))) {
    profile.starterCredit.status = 'revoked';
    profile.starterCredit.revokedReason = '信用分调整（' + (intOf(delta) >= 0 ? '+' : '') + intOf(delta) + ' → ' + score + '）：启航信用撤销' + (note ? '（' + String(note).slice(0, 80) + '）' : '');
  }
  profile.demo = true;
  saveEnterprise(profile);
  return ok({ profile, autoBlacklisted, autoBlacklistUntil: profile.blacklistType === 'auto' ? (profile.autoBlacklistUntil || null) : null });
}
/** 认领/提案资格：黑名单禁止；非必需且目标额 ≥¥10,000 需保证金 ≥ max(¥500, 目标额 2%) 或信用承保 */
export function checkEnterpriseEligibility(merchantId, demandId, options = {}) {
  const input = merchantId && typeof merchantId === 'object' ? merchantId : Object.assign({ merchantId, demandId }, options);
  const id = String(input.merchantId || '');
  if (!id) return { ok: false, code: 'UNAUTHORIZED', message: '请先登录企业账号' };
  const profile = getEnterpriseProfile(id);
  if (profile.blacklist) return { ok: false, code: 'GOV_BLACKLIST', message: '该企业已被列入黑名单，暂不能认领或提案' };
  const demand = input.demand || findDemand(input.demandId);
  const now = nowOr(input.atMs);
  if (!demand) return { ok: true, exempt: true, requiredDepositCents: 0, starterCreditApplied: false, creditGuaranteeApplied: false, depositApplied: false, profile };
  const cls = classifyCategory(demand.categoryId);
  if (cls.essential) return { ok: true, exempt: true, requiredDepositCents: 0, starterCreditApplied: false, creditGuaranteeApplied: false, depositApplied: false, profile };
  const explicitAmount = Number(input.amountCents);
  const targetAmount = Number.isFinite(explicitAmount) && explicitAmount > 0 ? Math.round(explicitAmount) : intOf(demand.targetPriceCents) * intOf(demand.targetQty);
  if (targetAmount < P.enterpriseTargetThresholdCents) return { ok: true, exempt: true, requiredDepositCents: 0, starterCreditApplied: false, creditGuaranteeApplied: false, depositApplied: false, profile };
  const required = Math.max(P.depositMinCents, Math.round((targetAmount * P.depositRateBp) / 10000));
  const guaranteeActive = guaranteeActiveOf(profile, now);
  const guaranteeLimit = creditGuaranteeLimitForScore(profile.creditScore, profile.blacklist);
  if (intOf(profile.depositCents) >= required) {
    return { ok: true, exempt: false, requiredDepositCents: required, starterCreditApplied: false, creditGuaranteeApplied: false, depositApplied: true, profile };
  }
  if (guaranteeActive && required <= guaranteeLimit) {
    return {
      ok: true, exempt: false, requiredDepositCents: required, starterCreditApplied: false, creditGuaranteeApplied: true,
      creditGuaranteeLimitCents: guaranteeLimit, creditGuaranteeCoverageCents: guaranteeLimit,
      creditGuaranteeExpiresAt: intOf(profile.creditGuaranteedUntil) || null, depositApplied: false, profile,
    };
  }
  // §1.4 启航信用按需求计次：若本需求已占用最后一次额度（status=used-up 且 usedRefs 含本 demandId），
  // 在未到期/未撤销/非黑名单/信用≥80 的前提下仍视为本单有效；但不恢复剩余次数、不可用于其他新单。
  let starter = starterCreditStateOf(profile, now);
  const demandKey = String(input.demandId || demand.id || '');
  const scRaw = profile.starterCredit || {};
  if (!starter.active && demandKey && scRaw.status === 'used-up' && Array.isArray(scRaw.usedRefs) && scRaw.usedRefs.includes(demandKey)
    && !profile.blacklist && intOf(profile.creditScore) >= Number(P.starterCreditMinCreditScore)
    && !(scRaw.expiresAt && now >= intOf(scRaw.expiresAt)) && !scRaw.revokedReason) {
    starter = { ...starter, active: true, remainingOrders: 0, coverageCents: starter.limitCents };
  }
  if (starter.active && required <= starter.limitCents) {
    return {
      ok: true, exempt: false, requiredDepositCents: required, creditGuaranteeApplied: false, depositApplied: false,
      creditGuaranteeLimitCents: guaranteeLimit, creditGuaranteeActive: guaranteeActive,
      starterCreditApplied: true, starterCreditCoverageCents: starter.limitCents, starterCreditRemainingOrders: starter.remainingOrders,
      starterCreditUsedOrders: starter.usedOrders, starterCreditMaxOrders: starter.maxOrders, starterCreditExpiresAt: starter.expiresAt, starterCreditStatus: starter.status,
      profile,
    };
  }
  const starterNote = starter.active && required > starter.limitCents ? ('；本单需保证金 ¥' + yuan(required) + ' 超过启航信用额度 ¥' + yuan(starter.limitCents)) : '';
  const guaranteeNote = guaranteeActive && required > guaranteeLimit
    ? ('；信用承保当前额度 ¥' + yuan(guaranteeLimit) + ' 不足以覆盖本单保证金 ¥' + yuan(required) + '（信用分对应额度：80–89 ¥2,000 / 90–94 ¥5,000 / ≥95 ¥10,000）')
    : ((profile.creditGuarantee === true || profile.creditGuaranteeExpiredAt) && !guaranteeActive ? '；信用承保已过期或当前信用分/黑名单导致失效' : '');
  return { ok: false, code: 'GOV_DEPOSIT_REQUIRED', message: '非必需且目标额≥¥10,000：需演示保证金≥¥' + yuan(required) + '（或开通信用承保；或开通新商启航信用（最高 ¥1,000/90 天/3 单，演示）' + guaranteeNote + starterNote + '）；当前保证金 ¥' + yuan(profile.depositCents), requiredDepositCents: required, creditGuaranteeLimitCents: guaranteeLimit, creditGuaranteeActive: guaranteeActive, starterCreditApplied: false, creditGuaranteeApplied: false, depositApplied: false, profile };
}

/* ============================ 开关审计 / 关联企业 / 人工审核（§1.4 §1.5） ============================ */
function appendSwitchLog(entry) {
  const list = read(GOV_KEYS.switchLog, []);
  const safe = Array.isArray(list) ? list : [];
  safe.push({ ...entry, id: 'SW' + intOf(entry.at) + '-' + (safe.length + 1), demo: true });
  write(GOV_KEYS.switchLog, safe.slice(-500));
}
export function getCreditGuaranteeSwitchLog(filter = {}) {
  const items = read(GOV_KEYS.switchLog, []).filter((item) => (!filter.merchantId || item.merchantId === filter.merchantId));
  return ok({ items: items.slice().sort((a, b) => intOf(b.at) - intOf(a.at)), total: items.length });
}
function readGroups() { const map = read(GOV_KEYS.relatedGroups, {}); return map && typeof map === 'object' && !Array.isArray(map) ? map : {}; }
function writeGroups(groups) { write(GOV_KEYS.relatedGroups, groups); return groups; }
function readRelatedReviews() { const list = read(GOV_KEYS.relatedReviews, []); return Array.isArray(list) ? list : []; }
function writeRelatedReviews(list) { write(GOV_KEYS.relatedReviews, list); return list; }
function normText(value) { return String(value === undefined || value === null ? '' : value).trim().toLowerCase().replace(/\s+/g, '').replace(/[（）()·\-_,，。.\/]/g, ''); }
function normalizeEnterpriseInfo(info = {}, existing = {}) {
  const pick = (keys) => { for (const key of keys) { const v = info[key] !== undefined && info[key] !== null ? String(info[key]).trim() : ''; if (v) return v; } return ''; };
  const at = nowOr(info.atMs || info.certifiedAt || existing.updatedAt);
  return {
    enterpriseName: pick(['enterpriseName', 'name']),
    creditCode: pick(['creditCode', 'taxNo']).toUpperCase().replace(/\s+/g, ''),
    legalName: pick(['legalName', 'contactName', 'legalRepresentative']),
    contactName: pick(['contactName', 'legalName', 'legalRepresentative']),
    address: pick(['address', 'region']),
    region: pick(['region', 'address']),
    contactPhone: pick(['contactPhone', 'phone']),
    registeredAt: intOf(existing.registeredAt) || at,
    updatedAt: at,
  };
}
function compareEnterpriseInfo(a, b) {
  const fields = [];
  const strong = [];
  const sameName = normText(a.enterpriseName) && normText(a.enterpriseName) === normText(b.enterpriseName);
  const sameCode = normText(a.creditCode) && normText(a.creditCode) === normText(b.creditCode);
  const sameContact = normText(a.contactName || a.legalName) && normText(a.contactName || a.legalName) === normText(b.contactName || b.legalName);
  const sameAddress = normText(a.address || a.region) && normText(a.address || a.region) === normText(b.address || b.region);
  const samePhone = normText(a.contactPhone) && normText(a.contactPhone) === normText(b.contactPhone);
  if (sameCode) { fields.push('统一社会信用代码'); strong.push('creditCode'); }
  if (sameName) { fields.push('企业名称'); strong.push('enterpriseName'); }
  if (sameContact) fields.push('法人/联系人姓名');
  if (sameAddress) fields.push('地址');
  if (samePhone) fields.push('联系电话');
  if (sameContact && sameAddress) strong.push('controllerAddress');
  return { overlap: fields.length > 0, fields, strongFields: strong, sameContact, sameAddress, samePhone, sameName, sameCode };
}
function relatedKeyOf(info, comparison) {
  if (comparison && comparison.strongFields.indexOf('creditCode') >= 0) return 'creditCode:' + normText(info.creditCode);
  if (comparison && comparison.strongFields.indexOf('enterpriseName') >= 0) return 'name:' + normText(info.enterpriseName);
  if (comparison && comparison.strongFields.indexOf('controllerAddress') >= 0) return 'controllerAddress:' + normText(info.contactName || info.legalName) + '|' + normText(info.address || info.region);
  return 'solo:' + normText(info.enterpriseName || info.creditCode || info.contactName || info.contactPhone || String(Date.now()));
}
/**
 * §1.5 企业认证/资料登记：与既有企业比较名称/信用代码/法人或联系人/地址/电话，弱重叠仅提醒；
 * 同一信用代码、同名企业、或同法人+同地址 → 归入关联企业组并标记 suspectedSameController/relatedEnterprises。
 * 同组仅首个账号可享启航/信用承保一次；旧账号有负面时新账号申请走人工审核（relatedFacilityGate）。
 */
export function registerEnterpriseIdentity(merchantId, info = {}) {
  const id = String(merchantId || '');
  if (!id) return fail('UNAUTHORIZED', '缺少企业账号');
  let profile = getEnterpriseProfile(id);
  const now = nowOr(info.atMs || info.certifiedAt);
  const existing = profile.enterpriseInfo && typeof profile.enterpriseInfo === 'object' ? profile.enterpriseInfo : {};
  const normalized = normalizeEnterpriseInfo(info, existing);
  if (!normalized.enterpriseName && !normalized.creditCode) return fail('ENTERPRISE_INFO_REQUIRED', '缺少企业名称/统一社会信用代码，无法登记关联识别');
  profile.enterpriseInfo = normalized;
  const raw = readEnterprises();
  const comparisons = [];
  let warnings = [];
  let strongMatches = [];
  for (const otherId of Object.keys(raw)) {
    if (otherId === id) continue;
    const other = raw[otherId];
    if (!other || !other.enterpriseInfo || typeof other.enterpriseInfo !== 'object') continue;
    const cmp = compareEnterpriseInfo(normalized, other.enterpriseInfo);
    if (!cmp.overlap) continue;
    const otherName = other.enterpriseInfo.enterpriseName || otherId;
    const msg = '疑似与已登记企业「' + otherName + '」（账号 ' + otherId + '）存在重叠：' + cmp.fields.join('、') + '，请确认是否同一主体';
    warnings.push(msg);
    comparisons.push({ with: otherId, fields: cmp.fields, strongFields: cmp.strongFields });
    if (cmp.strongFields.length) strongMatches.push({ id: otherId, cmp, info: other.enterpriseInfo });
  }
  warnings = Array.from(new Set(warnings));
  const groups = readGroups();
  let groupId = profile.relatedGroupId && groups[profile.relatedGroupId] ? profile.relatedGroupId : '';
  if (!groupId) {
    groupId = 'rg-' + (Object.keys(groups).length + 1) + '-' + String(now).slice(-5);
    groups[groupId] = { groupId, relatedKey: relatedKeyOf(normalized), firstMerchantId: id, members: [id], evidence: [], createdAt: now, updatedAt: now, starterCreditAllocatedTo: '', creditGuaranteeAllocatedTo: '', allocations: [], reviews: [] };
  }
  let group = groups[groupId];
  if (!Array.isArray(group.members)) group.members = [id];
  if (group.members.indexOf(id) < 0) group.members.push(id);
  if (strongMatches.length) {
    // 归入最早存在的关联组；若匹配到多个组则合并到最早创建的组
    const targetIds = Array.from(new Set(strongMatches.map((m) => raw[m.id] && raw[m.id].relatedGroupId).filter((g) => g && groups[g] && g !== groupId)));
    const targetId = targetIds.sort((a, b) => intOf(groups[a].createdAt) - intOf(groups[b].createdAt))[0] || groupId;
    if (targetId !== groupId) {
      const dst = groups[targetId]; const src = groups[groupId];
      dst.members = Array.from(new Set([...(dst.members || []), ...(src.members || []), id]));
      dst.evidence = (dst.evidence || []).concat(src.evidence || []);
      dst.createdAt = Math.min(intOf(dst.createdAt) || now, intOf(src.createdAt) || now);
      dst.updatedAt = now;
      delete groups[groupId];
      groupId = targetId; group = dst;
    }
    const allRaw = readEnterprises();
    const memberTimes = group.members.map((mid) => ({ mid, at: intOf(allRaw[mid] && allRaw[mid].enterpriseInfo && allRaw[mid].enterpriseInfo.registeredAt) || now }));
    // 保持既有首账号；只有目标组原本为空时才取最早注册
    if (!group.firstMerchantId || group.members.indexOf(group.firstMerchantId) < 0) memberTimes.sort((a, b) => a.at - b.at || a.mid.localeCompare(b.mid)), group.firstMerchantId = memberTimes[0].mid;
    const strongFieldsAll = Array.from(new Set(strongMatches.flatMap((m) => m.cmp.strongFields)));
    const cmpForKey = { strongFields: strongFieldsAll };
    group.relatedKey = relatedKeyOf(normalized, cmpForKey);
    group.suspectedSameController = true;
    group.evidence.push({ at: now, detectedFor: id, matchedWith: strongMatches.map((m) => m.id), strongFields: strongFieldsAll, fields: Array.from(new Set(strongMatches.flatMap((m) => m.cmp.fields))), warnings });
    group.updatedAt = now;
  }
  group.members = Array.from(new Set(group.members));
  profile.relatedGroupId = groupId;
  profile.suspectedSameController = group.members.length > 1;
  profile.relatedEnterprises = group.members.filter((mid) => mid !== id);
  profile.relatedWarnings = warnings;
  profile.relatedCheckedAt = now;
  groups[groupId] = group;
  writeGroups(groups);
  // 同步同组其他账号的关联信息（不覆盖其 enterpriseInfo/信用等业务字段）
  for (const mid of group.members) {
    if (mid === id) continue;
    const other = getEnterpriseProfile(mid);
    other.relatedGroupId = groupId;
    other.relatedEnterprises = group.members.filter((x) => x !== mid);
    other.suspectedSameController = group.members.length > 1;
    other.relatedCheckedAt = now;
    saveEnterprise(other);
  }
  profile.demo = true;
  saveEnterprise(profile);
  return ok({ profile, groupId, group, warnings, suspectedSameController: profile.suspectedSameController, relatedEnterprises: profile.relatedEnterprises, matches: strongMatches.map((m) => m.id) });
}
function relatedFacilityGate(profile, facility, now) {
  if (!profile || !profile.relatedGroupId) return { ok: true };
  const groups = readGroups();
  const group = groups[profile.relatedGroupId];
  if (!group || !Array.isArray(group.members) || group.members.length <= 1) return { ok: true };
  const others = group.members.filter((mid) => mid !== profile.merchantId);
  if (!others.length) return { ok: true };
  const allocKey = facility === 'starterCredit' ? 'starterCreditAllocatedTo' : 'creditGuaranteeAllocatedTo';
  const otherProfiles = others.map((mid) => getEnterpriseProfile(mid));
  const facilityLabel = facility === 'starterCredit' ? '启航信用' : '信用承保';
  let priorUsed = false;
  if (facility === 'starterCredit') {
    priorUsed = otherProfiles.some((p) => p.starterCredit && p.starterCredit.status !== 'none' && p.starterCredit.status !== 'revoked');
    if (!priorUsed && group[allocKey] && group[allocKey] !== profile.merchantId) {
      const owner = otherProfiles.find((p) => p.merchantId === group[allocKey]);
      const st = owner && owner.starterCredit ? owner.starterCredit.status : 'none';
      if (st !== 'revoked' && st !== 'none') priorUsed = true;
    }
  } else {
    priorUsed = otherProfiles.some((p) => p.creditGuarantee === true || intOf(p.creditGuaranteedAt) > 0 || intOf(p.creditGuaranteedUntil) > 0 || intOf(p.creditGuaranteeClosedAt) > 0);
  }
  if (priorUsed) {
    return {
      ok: false, code: 'GOV_RELATED_CREDIT_USED',
      message: '关联企业组（' + group.groupId + '）的信用额度仅分配一次：旧账号已领取/使用' + facilityLabel + '，本账号不能再领；如非同一主体请联系平台人工复核',
      extra: { relatedGroupId: group.groupId, relatedEnterprises: others, facility, priorUsed: true, suspectedSameController: true },
    };
  }
  const negatives = [];
  for (const p of otherProfiles) {
    const reasons = [];
    if (p.blacklist) reasons.push('黑名单');
    if (intOf(p.creditScore) < Number(P.creditGuaranteeMinScore)) reasons.push('低信用分(' + intOf(p.creditScore) + ')');
    if (Array.isArray(p.violations) && p.violations.length) reasons.push('违规记录(' + p.violations.length + ')');
    if (p.starterCredit && p.starterCredit.status === 'revoked') reasons.push('启航信用被撤销');
    if (reasons.length) negatives.push({ merchantId: p.merchantId, reasons });
  }
  if (negatives.length) {
    const reviews = readRelatedReviews();
    const approved = reviews.find((r) => r.groupId === group.groupId && r.merchantId === profile.merchantId && r.facility === facility && r.status === 'approved');
    if (approved) return { ok: true, approvedReviewId: approved.id };
    let pending = reviews.find((r) => r.groupId === group.groupId && r.merchantId === profile.merchantId && r.facility === facility && r.status === 'pending');
    if (!pending) {
      pending = {
        id: 'RR' + intOf(now) + '-' + (reviews.length + 1), reviewId: 'RR' + intOf(now) + '-' + (reviews.length + 1), groupId: group.groupId, merchantId: profile.merchantId, facility,
        status: 'pending', createdAt: now, reviewedAt: null, reviewedBy: '', reviewNote: '',
        note: '关联组旧账号存在负面信用记录，新账号申请' + facilityLabel + '需平台人工审核',
        negatives, evidence: group.evidence || [],
      };
      writeRelatedReviews(reviews.concat([pending]));
    }
    return {
      ok: false, code: 'GOV_RELATED_MANUAL_REVIEW',
      message: '关联企业组（' + group.groupId + '）旧账号存在负面信用记录（' + negatives.map((n) => n.merchantId + '：' + n.reasons.join('/')).join('；') + '），本账号开通' + facilityLabel + '需平台人工审核（pendingManualReview）；审核通过前不享受',
      extra: { pendingManualReview: true, reviewId: pending.id, relatedGroupId: group.groupId, facility, negatives, relatedEnterprises: others },
    };
  }
  const firstMerchantId = group.firstMerchantId || group.members[0];
  if (profile.merchantId !== firstMerchantId) {
    return {
      ok: false, code: 'GOV_RELATED_FIRST_ACCOUNT_ONLY',
      message: '同一实控/关联企业组（' + group.groupId + '）仅首个账号可享启航/信用承保一次；本账号为同组新账号，不能重复领取',
      extra: { relatedGroupId: group.groupId, relatedEnterprises: others, facility, firstMerchantId, suspectedSameController: true },
    };
  }
  return { ok: true };
}
function noteRelatedAllocation(profile, facility, now) {
  if (!profile || !profile.relatedGroupId) return;
  const groups = readGroups();
  const group = groups[profile.relatedGroupId];
  if (!group) return;
  const key = facility === 'starterCredit' ? 'starterCreditAllocatedTo' : 'creditGuaranteeAllocatedTo';
  group[key] = profile.merchantId;
  group.allocations = (Array.isArray(group.allocations) ? group.allocations : []).concat([{ at: now, facility, merchantId: profile.merchantId }]);
  group.updatedAt = now;
  writeGroups(groups);
}
export function getRelatedEnterpriseGroups(filter = {}) {
  const groups = readGroups();
  const reviews = readRelatedReviews();
  const raw = readEnterprises();
  const items = Object.keys(groups).map((gid) => {
    const g = groups[gid];
    const members = Array.isArray(g.members) ? g.members.slice() : [];
    const membersDetail = members.map((mid) => {
      const p = raw[mid] || {};
      return {
        merchantId: mid, enterpriseInfo: p.enterpriseInfo || null, creditScore: p.creditScore === undefined ? null : intOf(p.creditScore), blacklist: p.blacklist === true,
        violations: Array.isArray(p.violations) ? p.violations.length : 0, starterCreditStatus: p.starterCredit ? p.starterCredit.status : 'none',
        creditGuarantee: Boolean(p.creditGuarantee), creditGuaranteedUntil: intOf(p.creditGuaranteedUntil) || null,
        relatedWarnings: Array.isArray(p.relatedWarnings) ? p.relatedWarnings : [],
      };
    });
    return { ...g, members, membersDetail, reviews: reviews.filter((r) => r.groupId === gid).map((r) => ({ ...r, reviewId: r.reviewId || r.id })), suspectedSameController: g.suspectedSameController === true || members.length > 1 };
  }).filter((g) => (!filter.groupId || g.groupId === filter.groupId));
  const pendingReviews = reviews.filter((r) => r.status === 'pending');
  return ok({ items: items.slice().sort((a, b) => intOf(b.updatedAt) - intOf(a.updatedAt)), pendingReviews, pending: pendingReviews.length, total: items.length });
}
export function getRelatedReviews(filter = {}) {
  const items = readRelatedReviews().filter((r) => (!filter.status || r.status === filter.status) && (!filter.groupId || r.groupId === filter.groupId) && (!filter.merchantId || r.merchantId === filter.merchantId));
  return ok({ items: items.slice().sort((a, b) => intOf(b.createdAt) - intOf(a.createdAt)), pending: items.filter((r) => r.status === 'pending').length });
}
export function resolveRelatedReview(reviewId, approve, options = {}) {
  const id = String(reviewId || '');
  if (!id) return fail('REVIEW_REQUIRED', '缺少人工审核编号');
  const reviews = readRelatedReviews();
  const index = reviews.findIndex((r) => r.id === id);
  if (index < 0) return fail('REVIEW_NOT_FOUND', '人工审核记录不存在');
  if (reviews[index].status !== 'pending') return fail('REVIEW_CLOSED', '该人工审核已处理（' + reviews[index].status + '），不能重复审核');
  const approved = approve === true || approve === 'approved' || approve === 'approve' || approve === 'pass';
  const now = nowOr(options.atMs);
  const next = { ...reviews[index], reviewId: reviews[index].reviewId || reviews[index].id, status: approved ? 'approved' : 'rejected', reviewedAt: now, reviewedBy: String(options.reviewedBy || 'platform-demo'), reviewNote: String(options.note || options.reason || '') };
  const copy = reviews.slice(); copy[index] = next; writeRelatedReviews(copy);
  const groups = readGroups();
  if (groups[next.groupId]) {
    const g = groups[next.groupId];
    g.reviews = (Array.isArray(g.reviews) ? g.reviews : []).concat([{ reviewId: next.id, merchantId: next.merchantId, facility: next.facility, status: next.status, reviewedAt: now, reviewedBy: next.reviewedBy, note: next.reviewNote }]);
    g.updatedAt = now; writeGroups(groups);
  }
  const profile = getEnterpriseProfile(next.merchantId);
  profile.relatedReviewStatus = next.status; profile.relatedReviewId = next.id; profile.relatedReviewUpdatedAt = now;
  saveEnterprise(profile);
  appendPlatformFeed({ at: now, type: 'related-review', reviewId: next.id, groupId: next.groupId, merchantId: next.merchantId, facility: next.facility, status: next.status, note: next.reviewNote, by: next.reviewedBy });
  return ok({ review: next, approved, groupId: next.groupId, merchantId: next.merchantId, facility: next.facility });
}

/* ============================ §1.7 成交后取消：违约/作废/价格清洗/启航返还 ============================ */
function appendPlatformFeed(entry) {
  const list = read(GOV_KEYS.platformFeed, []);
  const safe = Array.isArray(list) ? list : [];
  safe.push({ ...entry, id: 'PF' + intOf(entry.at) + '-' + (safe.length + 1), demo: true });
  write(GOV_KEYS.platformFeed, safe.slice(-500));
}
export function getPlatformFeed(filter = {}) {
  const items = read(GOV_KEYS.platformFeed, []).filter((x) => !filter.type || x.type === filter.type);
  return ok({ items: items.slice().sort((a, b) => intOf(b.at) - intOf(a.at)) });
}
export function recordCancellationBreach(input = {}) {
  const atMs = nowOr(input.atMs);
  const demand = input.demand || findDemand(input.demandId) || {};
  const demandId = String(input.demandId || demand.id || '');
  if (!demandId) return fail('DEMAND_REQUIRED', '缺少需求编号');
  const buyerId = String(input.buyerId || demand.requesterId || '');
  const claims = Array.isArray(demand.claims) ? demand.claims : [];
  const agreedProposalId = String(input.proposalId || demand.agreedProposalId || '');
  let claim = input.claim || null; let proposal = input.proposal || null;
  if (!proposal || !claim) {
    for (const c of claims) {
      const p = (c.proposals || []).find((x) => x && x.id === agreedProposalId);
      if (p) { proposal = proposal || p; claim = claim || c; break; }
    }
  }
  const merchantId = String(input.merchantId || (claim && (claim.supplierId || claim.supplierBy)) || (proposal && proposal.by) || '');
  const ledger = read(GOV_KEYS.ledger, []);
  const activeDeals = ledger.filter((item) => item && item.demandId === demandId && item.status !== 'void');
  const deal = activeDeals[0] || null;
  const dealCents = deal ? intOf(deal.dealCents) : (proposal ? intOf(proposal.priceCents) * intOf(proposal.qty) : 0);
  const rateBp = Number(P.cancellationPenaltyRateBp) || 500;
  const capCents = Number(P.cancellationPenaltyCapCents) || 50000;
  const penaltyCents = Math.min(capCents, Math.max(0, Math.round((dealCents * rateBp) / 10000)));
  const creditPenalty = Number(P.cancellationBreachCreditPenalty) || 10;
  // 采购方信用扣分 + 违规记录（cancellationBreach）；buyer 可能为个人，亦记本地演示信用
  const scoreBefore = buyerId ? intOf(getEnterpriseProfile(buyerId).creditScore) : 100;
  if (buyerId) adjustEnterpriseCredit(buyerId, -creditPenalty, 'cancellationBreach', '成交后采购方取消需求：违约金演示 ¥' + yuan(penaltyCents) + '（成交额5%封顶¥500）');
  const scoreAfter = buyerId ? intOf(getEnterpriseProfile(buyerId).creditScore) : scoreBefore;
  // 供方服务费/GMV/成交量撤销：ledger 标 void + 供应商 volume 回退
let volumeReversedCents = 0; let voidedDeals = 0; let provisionalVoided = false;
const updatedLedger = ledger.map((item) => {
  if (item && item.demandId === demandId && item.status !== 'void') {
    voidedDeals += 1;
    const counted = item.provisional !== true && item.finalized !== false && item.status !== 'provisional';
    if (counted) volumeReversedCents += intOf(item.dealCents); else provisionalVoided = true;
    return { ...item, status: 'void', voidedAt: atMs, voidReason: 'cancellation-breach', statusBefore: item.status, wasFinalized: counted };
  }
  return item;
});
if (voidedDeals) write(GOV_KEYS.ledger, updatedLedger);
for (const d of activeDeals) {
  if (d.provisional === true || d.finalized === false || d.status === 'provisional') continue;
  const supplierId = String(d.merchantId || '');
    if (!supplierId) continue;
    const supplier = getEnterpriseProfile(supplierId);
    supplier.volumeCents = Math.max(0, intOf(supplier.volumeCents) - intOf(d.dealCents));
    saveEnterprise(supplier);
  }
  // 价格历史样本作废（默认 getPriceHistory/getReferencePrice 过滤 void，参考价重算）
  const prices = read(GOV_KEYS.prices, []);
  let priceHistoryVoided = 0;
  const updatedPrices = prices.map((item) => {
    if (item && item.demandId === demandId && !item.voidedAt && item.status !== 'void') {
      priceHistoryVoided += 1;
      return { ...item, status: 'void', voidedAt: atMs, voidReason: 'cancellation-breach' };
    }
    return item;
  });
  if (priceHistoryVoided) write(GOV_KEYS.prices, updatedPrices);
  // 受影响的异常复核作废/失效
  const reviews = read(GOV_KEYS.reviews, []);
  let reviewsVoided = 0;
  const updatedReviews = reviews.map((r) => {
    if (r && r.demandId === demandId && r.status !== 'void') {
      reviewsVoided += 1;
      return { ...r, status: 'void', voidedAt: atMs, resolvedAt: atMs, resolutionNote: 'demand-canceled-breach：成交后取消，复核失效' };
    }
    return r;
  });
  if (reviewsVoided) write(GOV_KEYS.reviews, updatedReviews);
  // 长期协议作废
  const agreements = read(GOV_KEYS.agreements, []).map((a) => (a && a.demandId === demandId && a.status === 'active' ? { ...a, status: 'void', voidedAt: atMs, voidReason: 'cancellation-breach' } : a));
  write(GOV_KEYS.agreements, agreements);
  // 启航信用返还该需求 1 次
  let starterRefund = null;
  if (merchantId && typeof refundStarterCreditUse === 'function') {
    const rr = refundStarterCreditUse(merchantId, demandId, 'agreed 后采购方取消：返还该需求占用的启航信用 1 次');
    starterRefund = rr.ok ? rr.data : null;
  }
  const breaches = read(GOV_KEYS.breaches, []);
  const record = {
    id: 'CB' + atMs + '-' + (breaches.length + 1), demandId, proposalId: agreedProposalId, buyerId, merchantId,
    dealCents, penaltyRateBp: rateBp, penaltyCents, creditPenalty, creditScoreBefore: scoreBefore, creditScoreAfter: scoreAfter,
    type: 'cancellationBreach', status: 'recorded-demo', voidedDeals, provisionalVoided, priceHistoryVoided, reviewsVoided, volumeReversedCents,
    starterCreditRefunded: Boolean(starterRefund && starterRefund.refunded), starterCreditRefund: starterRefund || null,
    notifications: { supplier: '供方成交/服务费/GMV/成交量已作废，启航次数已返还；平台已记录采购方违约', platform: '采购方成交后取消：违约金演示记账与信用扣分已入平台审计' },
    at: atMs, demo: true,
    note: '成交后采购方取消需求：记违约 cancellationBreach，信用分 -' + creditPenalty + '，违约金按成交额 ' + (rateBp / 100) + '% 封顶 ¥' + yuan(capCents) + '（演示记账 ¥' + yuan(penaltyCents) + '）；供方台账/GMV/成交量/价格样本/复核/协议作废',
  };
  write(GOV_KEYS.breaches, breaches.concat([record]));
  appendPlatformFeed({ at: atMs, type: 'cancellationBreach', demandId, breachId: record.id, buyerId, merchantId, penaltyCents, note: record.note });
  return ok({ breach: record, penaltyCents, creditPenalty, scoreBefore, scoreAfter, voidedDeals, priceHistoryVoided, reviewsVoided, volumeReversedCents, starterCreditRefund: starterRefund });
}
export function getCancellationBreaches(filter = {}) {
  const items = read(GOV_KEYS.breaches, []).filter((b) => (!filter.demandId || b.demandId === filter.demandId) && (!filter.buyerId || b.buyerId === filter.buyerId) && (!filter.merchantId || b.merchantId === filter.merchantId));
  const sorted = items.slice().sort((a, b) => intOf(b.at) - intOf(a.at));
  return ok({ items: sorted, total: sorted.length, totalPenaltyCents: sorted.reduce((s, b) => s + intOf(b.penaltyCents), 0) });
}
export function findPendingAbnormalReview(demandId, proposalId) {
  return read(GOV_KEYS.reviews, []).find((r) => r && r.status === 'pending' && r.type === 'abnormalLow' && r.demandId === String(demandId || '') && (!proposalId || r.proposalId === String(proposalId || ''))) || null;
}

/* ============================ 用户限购 / 异常复核 / 复核队列 ============================ */
function readBuyers() { const map = read(GOV_KEYS.buyers, {}); return map && typeof map === 'object' && !Array.isArray(map) ? map : {}; }
function windowOrders(buyerId, atMs, days) {
  const list = (readBuyers()[String(buyerId || '')] || {}).orders || [];
  return list.filter((item) => intOf(item.at) >= atMs - days * DAY_MS && intOf(item.at) <= atMs);
}
/** 非必需近 30 天 ≤12 单且 ≤¥500,000；近 7 天 ≥4 单标异常复核；必需品不设限 */
export function checkBuyerRisk(buyerId, payload = {}) {
  const id = String(buyerId || '');
  const atMs = nowOr(payload.atMs);
  const categoryId = String(payload.categoryId || '');
  const cls = classifyCategory(categoryId);
  if (cls.essential) return { ok: true, exempt: true, category: cls };
  if (!id) return { ok: false, code: 'UNAUTHORIZED', message: '请先登录' };
  const amount = Math.max(0, intOf(payload.targetPriceCents) * intOf(payload.targetQty));
  const recent = windowOrders(id, atMs, P.buyerWindowDays).filter((item) => !classifyCategory(item.categoryId).essential);
  const usedOrders = recent.length;
  const usedAmount = recent.reduce((sum, item) => sum + intOf(item.amountCents), 0);
  if (usedOrders + 1 > P.buyerMaxOrders) return { ok: false, code: 'GOV_BUYER_ORDER_LIMIT', message: '非必需品类近 ' + P.buyerWindowDays + ' 天最多 ' + P.buyerMaxOrders + ' 单，已发布 ' + usedOrders + ' 单，请稍后再试' };
  if (usedAmount + amount > P.buyerMaxAmountCents) return { ok: false, code: 'GOV_BUYER_AMOUNT_LIMIT', message: '非必需品类近 ' + P.buyerWindowDays + ' 天累计金额不得超过 ¥' + yuan(P.buyerMaxAmountCents) + '，本次将超过上限' };
  const shortCount = windowOrders(id, atMs, P.buyerShortWindowDays).filter((item) => !classifyCategory(item.categoryId).essential).length + 1;
  return {
    ok: true, exempt: false, usedOrders, usedAmountCents: usedAmount, amountCents: amount,
    projectedOrders: usedOrders + 1, projectedAmountCents: usedAmount + amount,
    reviewFlag: shortCount >= P.buyerShortMaxOrders,
    reviewReason: shortCount >= P.buyerShortMaxOrders ? '近 ' + P.buyerShortWindowDays + ' 天非必需下单/发布将达到 ' + shortCount + ' 单（阈值 ' + P.buyerShortMaxOrders + '），标记异常复核' : '',
  };
}
export function getBuyerRisk(buyerId) {
  const id = String(buyerId || '');
  const atMs = nowMs();
  const recent = windowOrders(id, atMs, P.buyerWindowDays).filter((item) => !classifyCategory(item.categoryId).essential);
  const short = windowOrders(id, atMs, P.buyerShortWindowDays).filter((item) => !classifyCategory(item.categoryId).essential);
  return {
    buyerId: id, atMs, windowDays: P.buyerWindowDays, shortWindowDays: P.buyerShortWindowDays,
    orders30: recent.length, amount30Cents: recent.reduce((sum, item) => sum + intOf(item.amountCents), 0),
    orders7: short.length, shortWindowFlag: short.length >= P.buyerShortMaxOrders,
    limits: { maxOrders: P.buyerMaxOrders, maxAmountCents: P.buyerMaxAmountCents, shortMaxOrders: P.buyerShortMaxOrders },
    orders: recent.slice().sort((a, b) => intOf(b.at) - intOf(a.at)),
  };
}
/** 发布成功后的用户统计：非必需订单计入近 30 天窗口；近 7 天达到阈值 → 进异常复核队列 */
export function recordBuyerPublish(buyerId, payload = {}) {
  const id = String(buyerId || '');
  if (!id) return fail('UNAUTHORIZED', '请先登录');
  const atMs = nowOr(payload.atMs);
  const cls = classifyCategory(payload.categoryId);
  if (cls.essential) return ok({ exempt: true, review: null });
  const buyers = readBuyers();
  const buyer = buyers[id] && Array.isArray(buyers[id].orders) ? buyers[id] : { orders: [] };
  buyer.orders = buyer.orders.filter((item) => intOf(item.at) >= atMs - 400 * DAY_MS).concat([{ at: atMs, demandId: String(payload.demandId || ''), amountCents: intOf(payload.amountCents), categoryId: String(payload.categoryId || '') }]);
  buyers[id] = buyer;
  write(GOV_KEYS.buyers, buyers);
  const shortList = buyer.orders.filter((item) => intOf(item.at) >= atMs - P.buyerShortWindowDays * DAY_MS && intOf(item.at) <= atMs && !classifyCategory(item.categoryId).essential);
  let review = null;
  if (shortList.length >= P.buyerShortMaxOrders) {
    const note = '买家近 ' + P.buyerShortWindowDays + ' 天非必需发布 ' + shortList.length + ' 单（阈值 ' + P.buyerShortMaxOrders + '），标记异常复核';
    const exists = read(GOV_KEYS.reviews, []).some((item) => item.type === 'buyerVelocity' && item.buyerId === id && item.demandId === String(payload.demandId || ''));
    if (!exists) review = pushReview({ type: 'buyerVelocity', buyerId: id, demandId: String(payload.demandId || ''), at: atMs, note });
  }
  return ok({ exempt: false, review });
}
export function listReviews(filter = {}) {
  const items = read(GOV_KEYS.reviews, []).filter((item) => !filter.status || item.status === filter.status);
  return ok({ items: items.slice().sort((a, b) => intOf(b.at) - intOf(a.at)), pending: read(GOV_KEYS.reviews, []).filter((item) => item.status === 'pending').length });
}
/** task-72：为非必需预定实时限购预检命中「异常复核」时登记一条 buyerVelocity 复核（不写 buyers.orders，转单 recordDeal 才计订单） */
export function flagBuyerRiskReview(buyerId, meta = {}) {
  const id = String(buyerId || '');
  if (!id) return fail('UNAUTHORIZED', '缺少买家账号');
  const now = nowOr(meta.atMs);
  const listingId = String(meta.listingId || '');
  const exists = read(GOV_KEYS.reviews, []).some((r) => r.type === 'buyerVelocity' && r.buyerId === id && r.listingId === listingId && r.source === 'plan-listing-reserve');
  if (exists) return ok({ review: null, already: true });
  const review = pushReview({ type: 'buyerVelocity', buyerId: id, listingId, source: 'plan-listing-reserve', at: now, note: String(meta.note || '计划上架预定预检：近 7 天非必需订单达到复核阈值（仅标记，不阻断）') });
  return ok({ review, already: false });
}
/** task-72：无响应商家现金等价惩罚（演示应计，不真实扣款）1× 本次全额退定总额，写治理 sidecar sxg:governance:merchant-penalties */
export function recordMerchantPenalty(input = {}) {
  const now = nowOr(input.atMs);
  const list = read(GOV_KEYS.penalties, []);
  const base = intOf(input.baseCents);
  const amount = input.penaltyCents === undefined ? base : intOf(input.penaltyCents);
  const record = {
    id: 'MP' + now + '-' + (list.length + 1), merchantId: String(input.merchantId || ''), listingId: String(input.listingId || ''),
    type: String(input.type || 'merchant-no-response'), baseCents: base, penaltyCents: Math.max(0, amount), status: 'accrued-demo',
    note: String(input.note || '商家无响应：按本次全额退定总额 1× 计演示现金等价惩罚（应计不真实扣款）'), at: now, demo: true,
  };
  write(GOV_KEYS.penalties, list.concat([record]));
  return ok({ penalty: record });
}
export function getMerchantPenalties(filter = {}) {
  const items = read(GOV_KEYS.penalties, []).filter((p) => (!filter.merchantId || p.merchantId === filter.merchantId) && (!filter.listingId || p.listingId === filter.listingId)).slice().sort((a, b) => intOf(b.at) - intOf(a.at));
  const totalCents = items.reduce((sum, p) => sum + intOf(p.penaltyCents), 0);
  return ok({ items, totalCents, merchantPenaltyTotalCents: totalCents });
}
function pushReview(input) {
  const list = read(GOV_KEYS.reviews, []);
  const record = { id: 'RV' + intOf(input.at) + '-' + (list.length + 1), type: input.type, demandId: input.demandId || '', proposalId: input.proposalId || '', listingId: input.listingId || '', source: input.source || '', merchantId: input.merchantId || '', buyerId: input.buyerId || '', priceCents: input.priceCents === undefined ? null : intOf(input.priceCents), referencePriceCents: input.referencePriceCents === undefined || input.referencePriceCents === null ? null : intOf(input.referencePriceCents), note: input.note || '', status: 'pending', at: intOf(input.at), resolvedAt: null };
  write(GOV_KEYS.reviews, list.concat([record]));
  return record;
}
export function resolveReview(reviewId, resolution = 'resolved', note = '') {
  if (!reviewId || typeof reviewId !== 'string') return fail('REVIEW_REQUIRED', '缺少复核编号');
  const list = read(GOV_KEYS.reviews, []);
  const index = list.findIndex((item) => item.id === reviewId);
  if (index < 0) return fail('REVIEW_NOT_FOUND', '复核记录不存在');
  const status = ['resolved', 'dismissed', 'rejected'].indexOf(resolution) >= 0 ? resolution : 'resolved';
  const next = Object.assign({}, list[index], { status, resolutionNote: String(note || ''), resolvedAt: nowMs() });
  const copy = list.slice(); copy[index] = next; write(GOV_KEYS.reviews, copy);
  return ok({ review: next });
}

/* ============================ 台账 / 年度结算 / 长期协议 ============================ */
export function getLedger(filter = {}) {
  const year = intOf(filter.year) || 0;
  const items = read(GOV_KEYS.ledger, [])
    .filter((item) => filter.includeVoid === true || item.status !== 'void')
    .filter((item) => (!filter.merchantId || item.merchantId === filter.merchantId) && (!filter.buyerId || item.buyerId === filter.buyerId) && (!year || intOf(item.year) === year))
    .slice().sort((a, b) => intOf(b.at) - intOf(a.at));
  const activeItems = items.filter((item) => item.provisional !== true && item.finalized !== false && ['provisional', 'pending', 'void'].indexOf(String(item.status || '')) < 0);
  const summary = {
    deals: activeItems.length,
    gmvCents: activeItems.reduce((sum, item) => sum + intOf(item.dealCents), 0),
    feeCents: activeItems.reduce((sum, item) => sum + intOf(item.feeCents), 0),
    feeCappedDeals: activeItems.filter((item) => item.feeCapped).length,
    provisionalDeals: items.filter((item) => item.provisional === true || item.status === 'provisional').length,
    provisionalGmvCents: items.filter((item) => item.provisional === true || item.status === 'provisional').reduce((sum, item) => sum + intOf(item.dealCents), 0),
  };
  return ok({ items, summary });
}
export function getLongTermAgreements(filter = {}) {
  const items = read(GOV_KEYS.agreements, []).filter((item) => (!filter.buyerId || item.buyerId === filter.buyerId) && (!filter.merchantId || item.merchantId === filter.merchantId)).slice().sort((a, b) => intOf(b.createdAt) - intOf(a.createdAt));
  return ok({ items });
}
export function settleAnnual(options = {}) {
  const atMs = nowOr(options.atMs);
  const year = intOf(options.year) || yearOf(atMs);
  const returnBp = Number.isFinite(Number(options.returnBp)) ? Math.max(0, Math.min(10000, Number(options.returnBp))) : P.surplusReturnBp;
  const deals = read(GOV_KEYS.ledger, []).filter((item) => intOf(item.year) === year && item.status !== 'void' && item.provisional !== true && item.finalized !== false && ['provisional', 'pending'].indexOf(String(item.status || '')) < 0);
  const feeIncomeCents = deals.reduce((sum, item) => sum + intOf(item.feeCents), 0);
  const operatingCostCents = Math.round((feeIncomeCents * P.operatingCostBp) / 10000);
  const surplusCents = feeIncomeCents - operatingCostCents;
  const returnPoolCents = Math.round((surplusCents * returnBp) / 10000);
  const platformRetainCents = surplusCents - returnPoolCents;
  const byBuyer = new Map();
  let totalVolume = 0;
  deals.forEach((item) => {
    const id = String(item.buyerId || '');
    totalVolume += intOf(item.dealCents);
    byBuyer.set(id, (byBuyer.get(id) || 0) + intOf(item.dealCents));
  });
  const allocations = [];
  if (returnPoolCents > 0 && totalVolume > 0) {
    const rows = Array.from(byBuyer.entries()).map(([buyerId, volumeCents]) => {
      const exact = (returnPoolCents * volumeCents) / totalVolume;
      return { buyerId, volumeCents, base: Math.floor(exact), remain: exact - Math.floor(exact) };
    });
    let left = returnPoolCents - rows.reduce((sum, row) => sum + row.base, 0);
    rows.sort((a, b) => b.remain - a.remain || b.volumeCents - a.volumeCents);
    rows.forEach((row, index) => { if (index < left) row.base += 1; });
    rows.slice().sort((a, b) => b.volumeCents - a.volumeCents).forEach((row) => {
      allocations.push({ buyerId: row.buyerId, volumeCents: row.volumeCents, shareBp: Math.round((row.volumeCents / totalVolume) * 10000), returnCents: row.base });
    });
  }
  const settlement = {
    id: 'GS' + year + '-' + (read(GOV_KEYS.settlements, []).length + 1),
    year, at: atMs, feeIncomeCents, operatingCostCents, surplusCents, returnPoolCents, platformRetainCents,
    returnBp, platformRetainBp: surplusCents > 0 ? Math.round((platformRetainCents / surplusCents) * 10000) : 0,
    allocations,
    assumptions: {
      demo: true,
      operatingCostRule: '演示假设：运营成本 = 服务费收入 × ' + (P.operatingCostBp / 100) + '%（非真实成本核算）',
      returnRule: '盈余（服务费收入 − 演示运营成本）的 ' + (returnBp / 100) + '% 按交易额比例返还买家，平台自留不超过 40%',
      reserveNote: '平台自留部分用于公积金 / 公益金 / 风险准备（演示口径，不真实计提）；不构成结算、返利或开票依据',
    },
  };
  write(GOV_KEYS.settlements, read(GOV_KEYS.settlements, []).concat([settlement]));
  return ok({ settlement });
}
export function getSettlements() { return read(GOV_KEYS.settlements, []); }

/**
 * 成交落账（acceptProposal 成功后调用）：写服务费台账/价格历史/长期协议/用户与企业统计/复核
 * @param {{demand?:object, demandId?:string, proposal?:object, proposalId?:string, claim?:object, merchantId?:string, buyerId?:string, atMs?:number}} input
 */
export function recordDeal(input = {}) {
  const atMs = nowOr(input.atMs);
  const demand = input.demand || findDemand(input.demandId) || {};
  const demandId = String(input.demandId || demand.id || '');
  const proposal = input.proposal || {};
  const proposalId = String(input.proposalId || proposal.id || '');
  const categoryId = String(input.categoryId || demand.categoryId || '');
  const unit = String(input.unit || demand.targetUnit || '');
  const priceCents = intOf(input.priceCents !== undefined ? input.priceCents : proposal.priceCents);
  const qty = intOf(input.qty !== undefined ? input.qty : proposal.qty);
  const buyerId = String(input.buyerId || demand.requesterId || '');
  const merchantId = String(input.merchantId || proposal.by || (input.claim && input.claim.supplierId) || '');
  const dealCents = priceCents * qty;
  // R5 双轨：acceptProposal 传 provisional:true → 只记 provisional（不写价格历史/不计成交量/GMV/服务费）；
  // 旧调用/直接种子不传 provisional → 保持原口径 active（legacy 兼容，参考价/台账统计照旧）。
  const provisional = input.provisional === true || input.status === 'provisional';
  // N1（task-70）：计划上架等特定成交可跳过粗粒度参考价历史（仍写服务费台账/GMV/买家统计/企业成交量等）
  const skipPriceHistory = input.skipPriceHistory === true;
  const meta = getDemandMeta(demandId) || {};
  const longTerm = input.longTerm === true || meta.longTerm === true || demand.longTerm === true;
  const termDays = longTerm ? (intOf(meta.termDays) || P.longTermDays) : 0;
  const year = yearOf(atMs);
  const ledger = read(GOV_KEYS.ledger, []);
  const quote = quoteServiceFee({ categoryId, dealCents, longTerm });
  const accrued = ledger.filter((item) => item.merchantId === merchantId && intOf(item.year) === year && item.status !== 'void' && item.provisional !== true && item.finalized !== false && ['provisional', 'pending'].indexOf(String(item.status || '')) < 0).reduce((sum, item) => sum + intOf(item.feeCents), 0);
  let feeCents = quote.feeCents;
  let feeCapped = quote.feeCapped;
  let feeCapReason = quote.feeCapReason;
  const annualRemain = Math.max(0, P.feeCapPerEnterpriseYearCents - accrued);
  if (feeCents > annualRemain) {
    feeCents = annualRemain;
    feeCapped = true;
    feeCapReason = (feeCapReason ? feeCapReason + '；' : '') + '年度封顶 ¥20,000';
  }
  const deal = {
    id: 'GD' + atMs + '-' + (ledger.length + 1), demandId, proposalId, buyerId, merchantId, categoryId, unit,
    title: String(input.title || demand.title || ''), priceCents, qty, dealCents, longTerm, termDays, year, at: atMs,
    feeBaseCents: quote.feeBaseCents, feeRateBp: quote.feeRateBp,
    feeCents: provisional ? 0 : feeCents, feeCapped: provisional ? false : feeCapped, feeCapReason: provisional ? '' : feeCapReason,
    quotedFeeCents: quote.feeCents, quotedFeeCapped: quote.feeCapped,
    feeStatus: provisional ? 'provisional-demo' : quote.feeStatus, tierLabel: quote.tierLabel,
    skipPriceHistory, priceHistoryRecorded: provisional ? false : !skipPriceHistory, priceHistoryPending: provisional && !skipPriceHistory,
    status: provisional ? 'provisional' : 'active', provisional, finalized: !provisional,
    acceptedAt: atMs, confirmedAt: provisional ? null : atMs, finalizedAt: provisional ? null : atMs, voidedAt: null,
    volumeRecorded: !provisional,
  };
  write(GOV_KEYS.ledger, ledger.concat([deal]));
  if (!provisional && !skipPriceHistory) {
    const prices = read(GOV_KEYS.prices, []);
    write(GOV_KEYS.prices, prices.concat([{ id: 'PH' + atMs + '-' + (prices.length + 1), demandId, proposalId, dealId: deal.id, categoryId, unit, priceCents, qty, dealCents, merchantId, buyerId, at: atMs, status: 'valid', finalized: true }]));
  }
  if (!provisional) {
    const profile = getEnterpriseProfile(merchantId);
    profile.volumeCents = intOf(profile.volumeCents) + dealCents;
    saveEnterprise(profile);
  }
  // 用户统计：发布时已记入窗口的订单更新为成交金额；旧需求（无发布记录）补记一条；复核队列由发布预检/成交低标记入
  const buyers = readBuyers();
  const buyer = buyers[buyerId] && Array.isArray(buyers[buyerId].orders) ? buyers[buyerId] : { orders: [] };
  const hit = buyer.orders.find((item) => item.demandId === demandId);
  if (hit) { hit.amountCents = dealCents; hit.at = atMs; hit.categoryId = categoryId; hit.dealId = deal.id; hit.provisional = provisional; hit.finalized = !provisional; hit.finalizedAt = provisional ? null : atMs; }
  else buyer.orders = buyer.orders.concat([{ at: atMs, demandId, amountCents: dealCents, categoryId, dealId: deal.id, provisional, finalized: !provisional, finalizedAt: provisional ? null : atMs }]);
  buyers[buyerId] = buyer;
  write(GOV_KEYS.buyers, buyers);
  let review = null;
  let agreement = null;
  if (longTerm) {
    const list = read(GOV_KEYS.agreements, []);
    agreement = { id: 'LT' + atMs + '-' + (list.length + 1), demandId, proposalId, dealId: deal.id, buyerId, merchantId, categoryId, unit, priceCents, lockedQty: qty, termDays, startsAt: atMs, endsAt: atMs + termDays * DAY_MS, status: 'active', feeRateBp: quote.feeRateBp, createdAt: atMs, provisional, finalized: !provisional, confirmedAt: provisional ? null : atMs, demo: true };
    write(GOV_KEYS.agreements, list.concat([agreement]));
  }
  return ok({ deal, agreement, review, feeQuote: quote, provisional });
}

/**
 * R5：最终验收通过时把 provisional 成交最终化（idempotent）：
 * - status provisional → confirmed；按最终化时年度已计提服务费重算年度封顶；feeStatus 转 accrued-demo
 * - 写入有效价格样本（仅一次）、累计供方成交量、买家统计 finalized=true、长期协议确认
 * - 旧 active/legacy 或已 confirmed 成交直接返回 alreadyFinalized=true（不重复计费/写样本/加成交量）
 */
export function finalizeDeal(input = {}, options = {}) {
  const demandId = typeof input === 'string' ? String(input) : String((input && (input.demandId || (input.demand && input.demand.id))) || '');
  if (!demandId) return fail('DEMAND_REQUIRED', '缺少需求编号');
  const rawAt = options && options.atMs !== undefined ? options.atMs : (typeof input === 'object' && input ? (input.atMs !== undefined ? input.atMs : input.now) : undefined);
  const atMs = nowOr(rawAt);
  const ledger = read(GOV_KEYS.ledger, []);
  const index = ledger.findIndex((item) => item && item.demandId === demandId && item.status !== 'void');
  if (index < 0) return ok({ deal: null, alreadyFinalized: false, noDeal: true });
  const deal = ledger[index];
  if (deal.provisional !== true && deal.finalized !== false && ['active', 'confirmed', 'legacy'].indexOf(String(deal.status || '')) >= 0) {
    return ok({ deal, alreadyFinalized: true, noDeal: false });
  }
  const year = intOf(deal.year) || yearOf(atMs);
  const quote = quoteServiceFee({ categoryId: deal.categoryId, dealCents: intOf(deal.dealCents), longTerm: deal.longTerm === true });
  const accrued = ledger.filter((item) => item && item.id !== deal.id && item.merchantId === deal.merchantId && intOf(item.year) === year && item.status !== 'void' && item.provisional !== true && item.finalized !== false && ['provisional', 'pending'].indexOf(String(item.status || '')) < 0).reduce((sum, item) => sum + intOf(item.feeCents), 0);
  let feeCents = quote.feeCents;
  let feeCapped = quote.feeCapped;
  let feeCapReason = quote.feeCapReason;
  const annualRemain = Math.max(0, P.feeCapPerEnterpriseYearCents - accrued);
  if (feeCents > annualRemain) {
    feeCents = annualRemain; feeCapped = true;
    feeCapReason = (feeCapReason ? feeCapReason + '；' : '') + '年度封顶 ¥20,000';
  }
  let next = {
    ...deal, status: 'confirmed', provisional: false, finalized: true, confirmedAt: atMs, finalizedAt: atMs,
    feeBaseCents: quote.feeBaseCents, feeRateBp: quote.feeRateBp, feeCents, feeCapped, feeCapReason,
    feeStatus: quote.feeStatus, tierLabel: quote.tierLabel, quotedFeeCents: quote.feeCents,
    priceHistoryRecorded: !deal.skipPriceHistory, priceHistoryPending: false, volumeRecorded: true,
  };
  const prices = read(GOV_KEYS.prices, []);
  if (!deal.skipPriceHistory && !prices.some((p) => p && p.demandId === demandId && !p.voidedAt && ['void', 'invalid', 'canceled', 'refunded'].indexOf(String(p.status || '')) < 0)) {
    const sample = { id: 'PH' + atMs + '-' + (prices.length + 1), demandId, proposalId: deal.proposalId, dealId: deal.id, categoryId: deal.categoryId, unit: deal.unit, priceCents: deal.priceCents, qty: deal.qty, dealCents: deal.dealCents, merchantId: deal.merchantId, buyerId: deal.buyerId, at: atMs, status: 'valid', finalized: true };
    next = { ...next, priceSampleId: sample.id };
    write(GOV_KEYS.prices, prices.concat([sample]));
  }
  const ledgerCopy = ledger.slice(); ledgerCopy[index] = next; write(GOV_KEYS.ledger, ledgerCopy);
  if (deal.volumeRecorded === false || deal.provisional === true) {
    const profile = getEnterpriseProfile(deal.merchantId);
    profile.volumeCents = intOf(profile.volumeCents) + intOf(deal.dealCents);
    saveEnterprise(profile);
  }
  const buyers = readBuyers();
  if (buyers[deal.buyerId] && Array.isArray(buyers[deal.buyerId].orders)) {
    const hit = buyers[deal.buyerId].orders.find((item) => item && item.demandId === demandId);
    if (hit) { hit.provisional = false; hit.finalized = true; hit.finalizedAt = atMs; hit.dealId = deal.id; }
    write(GOV_KEYS.buyers, buyers);
  }
  if (deal.longTerm === true) {
    const agreements = read(GOV_KEYS.agreements, []);
    let changed = false;
    const updated = agreements.map((a) => {
      if (a && a.demandId === demandId && a.status === 'active') { changed = true; return { ...a, dealId: deal.id, provisional: false, finalized: true, confirmedAt: atMs }; }
      return a;
    });
    if (!changed) {
      const list = agreements;
      const termDays = intOf(deal.termDays) || P.longTermDays;
      updated.push({ id: 'LT-FINAL-' + atMs + '-' + (list.length + 1), demandId, proposalId: deal.proposalId, dealId: deal.id, buyerId: deal.buyerId, merchantId: deal.merchantId, categoryId: deal.categoryId, unit: deal.unit, priceCents: deal.priceCents, lockedQty: deal.qty, termDays, startsAt: atMs, endsAt: atMs + termDays * DAY_MS, status: 'active', feeRateBp: quote.feeRateBp, createdAt: atMs, provisional: false, finalized: true, confirmedAt: atMs, demo: true });
    }
    write(GOV_KEYS.agreements, updated);
  }
  return ok({ deal: next, alreadyFinalized: false, noDeal: false, feeQuote: quote });
}

/**
 * R5：履约取消/争议退款/超时未交付等作废成交（不处罚买方；供方/买方信用扣分由调用方通过 recordDemandIncident 幂等处理）：
 * - ledger 标 void（provisional 未计入 volume/价格则无需回退）；已 finalize/legacy 的成交回退供方 volume、价格样本 void、协议/复核 void
 * - 返还供方为该需求占用的启航次数（若已用）
 */
export function voidDemandDeal(demandIdInput, options = {}) {
  const demandId = String(demandIdInput || options.demandId || '');
  if (!demandId) return fail('DEMAND_REQUIRED', '缺少需求编号');
  const atMs = nowOr(options.atMs !== undefined ? options.atMs : options.now);
  const reason = String(options.reason || options.type || 'fulfillment-void');
  const ledger = read(GOV_KEYS.ledger, []);
  const voidedDealIds = []; let volumeReversedCents = 0; let wasFinalized = false; let provisionalVoided = false;
  const merchantTotals = new Map();
  const updatedLedger = ledger.map((item) => {
    if (!item || item.demandId !== demandId || item.status === 'void') return item;
    const counted = item.provisional !== true && item.finalized !== false && item.status !== 'provisional';
    voidedDealIds.push(item.id);
    if (counted) { wasFinalized = true; volumeReversedCents += intOf(item.dealCents); merchantTotals.set(item.merchantId, (merchantTotals.get(item.merchantId) || 0) + intOf(item.dealCents)); } else provisionalVoided = true;
    return { ...item, status: 'void', voidedAt: atMs, voidReason: reason, voidType: String(options.type || 'fulfillment'), statusBefore: item.status, wasFinalized: counted };
  });
  if (voidedDealIds.length) write(GOV_KEYS.ledger, updatedLedger);
  for (const [merchantId, amount] of merchantTotals.entries()) {
    if (!merchantId) continue;
    const profile = getEnterpriseProfile(merchantId);
    profile.volumeCents = Math.max(0, intOf(profile.volumeCents) - amount);
    saveEnterprise(profile);
  }
  // 价格样本作废（provisional 本来没有样本）
  const prices = read(GOV_KEYS.prices, []);
  let priceHistoryVoided = 0;
  const updatedPrices = prices.map((item) => {
    if (item && item.demandId === demandId && !item.voidedAt && item.status !== 'void') {
      priceHistoryVoided += 1;
      return { ...item, status: 'void', voidedAt: atMs, voidReason: reason };
    }
    return item;
  });
  if (priceHistoryVoided) write(GOV_KEYS.prices, updatedPrices);
  // 受影响复核作废/失效
  const reviews = read(GOV_KEYS.reviews, []);
  let reviewsVoided = 0;
  const updatedReviews = reviews.map((r) => {
    if (r && r.demandId === demandId && r.status !== 'void') {
      reviewsVoided += 1;
      return { ...r, status: 'void', voidedAt: atMs, resolvedAt: atMs, resolutionNote: reason + '：履约终止，复核失效' };
    }
    return r;
  });
  if (reviewsVoided) write(GOV_KEYS.reviews, updatedReviews);
  // 长期协议作废
  let agreementsVoided = 0;
  const agreements = read(GOV_KEYS.agreements, []).map((a) => {
    if (a && a.demandId === demandId && a.status === 'active') { agreementsVoided += 1; return { ...a, status: 'void', voidedAt: atMs, voidReason: reason }; }
    return a;
  });
  if (agreementsVoided) write(GOV_KEYS.agreements, agreements);
  // 买家统计里该需求成交标 void（保留窗口防绕过）
  const buyers = readBuyers();
  let buyerOrderAdjusted = false;
  for (const bid of Object.keys(buyers)) {
    const orders = buyers[bid] && Array.isArray(buyers[bid].orders) ? buyers[bid].orders : [];
    for (const order of orders) {
      if (order && order.demandId === demandId && order.status !== 'void') { order.status = 'void'; order.voidedAt = atMs; order.voidReason = reason; buyerOrderAdjusted = true; }
    }
  }
  if (buyerOrderAdjusted) write(GOV_KEYS.buyers, buyers);
  const supplierId = String(options.supplierId || (updatedLedger.find((d) => d && d.demandId === demandId && d.status === 'void') || {}).merchantId || '');
  let starterCreditRefund = null;
  if (supplierId) {
    const rr = refundStarterCreditUse(supplierId, demandId, '履约终止/退款：返还该需求占用的启航信用 1 次');
    starterCreditRefund = rr.ok ? rr.data : null;
  }
  return ok({ demandId, voidedDeals: voidedDealIds.length, voidedDealIds, wasFinalized, provisionalVoided, volumeReversedCents, priceHistoryVoided, reviewsVoided, agreementsVoided, starterCreditRefund, starterCreditRefunded: Boolean(starterCreditRefund && starterCreditRefund.refunded), at: atMs, reason });
}

/** R5：履约/SLA/争议违约事件幂等记录（按 key 去重；同一事件只扣一次信用、发一次平台流水） */
export function recordDemandIncident(input = {}) {
  const demandId = String(input.demandId || '');
  if (!demandId) return fail('DEMAND_REQUIRED', '缺少需求编号');
  const atMs = nowOr(input.atMs !== undefined ? input.atMs : input.now);
  const type = String(input.type || 'fulfillment');
  const key = String(input.key || (type + '|' + demandId));
  const list = read(GOV_KEYS.fulfillmentIncidents, []);
  const existing = list.find((item) => item && item.key === key);
  if (existing) return ok({ incident: existing, already: true, creditApplied: false });
  const delta = intOf(input.creditDelta);
  const targetId = String(input.merchantId || input.supplierId || input.buyerId || '');
  let scoreBefore = null; let scoreAfter = null; let creditApplied = false;
  if (delta !== 0 && targetId) {
    const before = getEnterpriseProfile(targetId);
    scoreBefore = intOf(before.creditScore);
    adjustEnterpriseCredit(targetId, delta, String(input.eventType || type), String(input.note || ''));
    const after = getEnterpriseProfile(targetId);
    scoreAfter = intOf(after.creditScore);
    creditApplied = true;
  }
  const incident = {
    id: 'FI' + atMs + '-' + (list.length + 1), key, type, demandId,
    supplierId: String(input.supplierId || ''), buyerId: String(input.buyerId || ''), merchantId: targetId,
    creditDelta: delta, creditTargetId: delta !== 0 ? targetId : '', scoreBefore, scoreAfter, creditApplied,
    note: String(input.note || ''), status: 'recorded-demo', at: atMs, demo: true,
  };
  write(GOV_KEYS.fulfillmentIncidents, list.concat([incident]));
  appendPlatformFeed({ at: atMs, type: 'fulfillment-' + type, demandId, incidentId: incident.id, supplierId: incident.supplierId, buyerId: incident.buyerId, creditDelta: delta, note: incident.note });
  return ok({ incident, already: false, creditApplied });
}
export function getDemandIncidents(filter = {}) {
  const items = read(GOV_KEYS.fulfillmentIncidents, []).filter((item) => item && (!filter.demandId || item.demandId === filter.demandId) && (!filter.type || item.type === filter.type));
  const sorted = items.slice().sort((a, b) => intOf(b.at) - intOf(a.at));
  return ok({ items: sorted, total: sorted.length, totalCreditPenaltyCents: sorted.reduce((sum, item) => sum + Math.max(0, -intOf(item.creditDelta)), 0), overdueCount: sorted.filter((item) => item.type === 'overdue-delivery').length, autoAcceptedCount: sorted.filter((item) => item.type === 'auto-accepted').length });
}
export function getDemandDisputeQueue(filter = {}) {
  const rows = readDemands().filter((d) => d && d.fulfillment && (d.fulfillment.status === 'disputed' || d.status === 'disputed'));
  const items = rows.map((d) => {
    const f = d.fulfillment || {};
    const claims = Array.isArray(d.claims) ? d.claims : [];
    const won = claims.find((c) => c && c.status === 'won');
    return { demandId: d.id, id: d.id, title: d.title || '', buyerId: d.requesterId || '', supplierId: (f.dispute && f.dispute.respondentId) || (won && (won.supplierId || won.by)) || '', reason: (f.dispute && f.dispute.reason) || '', raisedAt: (f.dispute && f.dispute.raisedAt) || 0, fulfillmentStatus: f.status, demandStatus: d.status, dispute: f.dispute || null };
  }).filter((item) => !filter.demandId || item.demandId === filter.demandId).sort((a, b) => intOf(b.raisedAt) - intOf(a.raisedAt));
  return ok({ items, pending: items.length, total: items.length });
}

/* ============================ 汇总（治理页用） ============================ */
export function getGovernanceSummary() {
  const ledger = read(GOV_KEYS.ledger, []).filter((item) => item.status !== 'void' && item.provisional !== true && item.finalized !== false && ['provisional', 'pending'].indexOf(String(item.status || '')) < 0);
  const year = yearOf(nowMs());
  const reviews = read(GOV_KEYS.reviews, []);
  return {
    at: nowMs(), year,
    ledgerDeals: ledger.length,
    gmvCents: ledger.reduce((sum, item) => sum + intOf(item.dealCents), 0),
    feeCents: ledger.reduce((sum, item) => sum + intOf(item.feeCents), 0),
    feeCentsThisYear: ledger.filter((item) => intOf(item.year) === year).reduce((sum, item) => sum + intOf(item.feeCents), 0),
    reviewsPending: reviews.filter((item) => item.status === 'pending').length,
    reviewsTotal: reviews.length,
    agreements: read(GOV_KEYS.agreements, []).filter((a) => a && a.status !== 'void').length,
    priceSamples: read(GOV_KEYS.prices, []).filter((p) => p && !p.voidedAt && p.valid !== false && p.provisional !== true && p.finalized !== false && ['void', 'invalid', 'canceled', 'refunded', 'provisional', 'pending'].indexOf(String(p.status || '')) < 0).length,
    provisionalDeals: read(GOV_KEYS.ledger, []).filter((item) => item && item.status === 'provisional').length,
    enterprises: Object.keys(readEnterprises()).length,
    settlements: read(GOV_KEYS.settlements, []).length,
    merchantPenaltyTotalCents: read(GOV_KEYS.penalties, []).reduce((sum, p) => sum + intOf(p.penaltyCents), 0),
    merchantPenalties: read(GOV_KEYS.penalties, []).length,
    demoNotice: P.demoNotice,
  };
}

export default {
  getPolicy, classifyCategory, quoteServiceFee, getPolicySummary, attachDemand, getDemandMeta,
  getPriceHistory, getReferencePrice, evaluateProposalMeta, recordProposalMeta, getProposalMeta,
  getEnterpriseProfile, topUpDeposit, setCreditGuarantee, setBlacklist, activateStarterCredit, getStarterCreditState, recordStarterCreditUse, refundStarterCreditUse, adjustEnterpriseCredit, checkEnterpriseEligibility,
  creditSwitchLimitForScore, creditGuaranteeLimitForScore, creditGuaranteePremiumForScore, getCreditGuaranteeSwitchLog, registerEnterpriseIdentity, getRelatedEnterpriseGroups, getRelatedReviews, resolveRelatedReview,
  recordCancellationBreach, getCancellationBreaches, getPlatformFeed, findPendingAbnormalReview,
  finalizeDeal, voidDemandDeal, recordDemandIncident, getDemandIncidents, getDemandDisputeQueue,
  checkBuyerRisk, getBuyerRisk, recordBuyerPublish, listReviews, resolveReview, flagBuyerRiskReview, recordMerchantPenalty, getMerchantPenalties, getLedger, getLongTermAgreements, settleAnnual, getSettlements, recordDeal, getGovernanceSummary,
};
