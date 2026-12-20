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
export function getEnterpriseProfile(merchantId) {
  const id = String(merchantId || '');
  const stored = readEnterprises()[id] || {};
  const DAY = 86400000;
  const profile = Object.assign({
    merchantId: id, creditScore: P.creditScoreDefault, depositCents: 0, creditGuarantee: false,
    blacklist: false, violations: [], volumeCents: 0, noResponseCount: 0, demo: true,
    blacklistType: '', autoBlacklistUntil: null, lastCreditRecoveryAt: 0, lastViolationAt: 0, creditRecoveries: [],
  }, stored, { merchantId: id });
  const now = nowMs();
  let changed = false;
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
  profile.creditGuarantee = enabled === true;
  profile.creditGuaranteedAt = enabled === true ? nowMs() : null;
  profile.demo = true;
  saveEnterprise(profile);
  return ok({ profile, demoNotice: '演示信用承保：不真实授信，仅用于本机规则演示' });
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
  } else if (wasBlacklisted) {
    // 手动解除后从解除时起算 30 天恢复周期（不追溯黑名单期间的周期）
    profile.lastCreditRecoveryAt = nowMs();
  }
  profile.demo = true;
  saveEnterprise(profile);
  return ok({ profile, demoNotice: '演示黑名单：仅本机记录，不真实限制外部主体' });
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
  if (!demand) return { ok: true, exempt: true, requiredDepositCents: 0, profile };
  const cls = classifyCategory(demand.categoryId);
  if (cls.essential) return { ok: true, exempt: true, requiredDepositCents: 0, profile };
  const targetAmount = intOf(demand.targetPriceCents) * intOf(demand.targetQty);
  if (targetAmount < P.enterpriseTargetThresholdCents) return { ok: true, exempt: true, requiredDepositCents: 0, profile };
  const required = Math.max(P.depositMinCents, Math.round((targetAmount * P.depositRateBp) / 10000));
  if (profile.creditGuarantee || intOf(profile.depositCents) >= required) {
    return { ok: true, exempt: false, requiredDepositCents: required, profile };
  }
  return { ok: false, code: 'GOV_DEPOSIT_REQUIRED', message: '非必需且目标额≥¥10,000：需演示保证金≥¥' + yuan(required) + '（或开通信用承保）；当前保证金 ¥' + yuan(profile.depositCents), requiredDepositCents: required, profile };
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
    .filter((item) => (!filter.merchantId || item.merchantId === filter.merchantId) && (!filter.buyerId || item.buyerId === filter.buyerId) && (!year || intOf(item.year) === year))
    .slice().sort((a, b) => intOf(b.at) - intOf(a.at));
  const summary = {
    deals: items.length,
    gmvCents: items.reduce((sum, item) => sum + intOf(item.dealCents), 0),
    feeCents: items.reduce((sum, item) => sum + intOf(item.feeCents), 0),
    feeCappedDeals: items.filter((item) => item.feeCapped).length,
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
  const deals = read(GOV_KEYS.ledger, []).filter((item) => intOf(item.year) === year);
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
  // N1（task-70）：计划上架等特定成交可跳过粗粒度参考价历史（仍写服务费台账/GMV/买家统计/企业成交量等）
  const skipPriceHistory = input.skipPriceHistory === true;
  const meta = getDemandMeta(demandId) || {};
  const longTerm = input.longTerm === true || meta.longTerm === true || demand.longTerm === true;
  const termDays = longTerm ? (intOf(meta.termDays) || P.longTermDays) : 0;
  const year = yearOf(atMs);
  const ledger = read(GOV_KEYS.ledger, []);
  const quote = quoteServiceFee({ categoryId, dealCents, longTerm });
  const accrued = ledger.filter((item) => item.merchantId === merchantId && intOf(item.year) === year).reduce((sum, item) => sum + intOf(item.feeCents), 0);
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
    feeBaseCents: quote.feeBaseCents, feeRateBp: quote.feeRateBp, feeCents, feeCapped, feeCapReason, feeStatus: quote.feeStatus, tierLabel: quote.tierLabel,
    skipPriceHistory, priceHistoryRecorded: !skipPriceHistory,
  };
  write(GOV_KEYS.ledger, ledger.concat([deal]));
  if (!skipPriceHistory) {
    const prices = read(GOV_KEYS.prices, []);
    write(GOV_KEYS.prices, prices.concat([{ id: 'PH' + atMs + '-' + (prices.length + 1), demandId, categoryId, unit, priceCents, qty, dealCents, merchantId, buyerId, at: atMs }]));
  }
  const profile = getEnterpriseProfile(merchantId);
  profile.volumeCents = intOf(profile.volumeCents) + dealCents;
  saveEnterprise(profile);
  // 用户统计：发布时已记入窗口的订单更新为成交金额；旧需求（无发布记录）补记一条；复核队列由发布预检/成交低标记入
  const buyers = readBuyers();
  const buyer = buyers[buyerId] && Array.isArray(buyers[buyerId].orders) ? buyers[buyerId] : { orders: [] };
  const hit = buyer.orders.find((item) => item.demandId === demandId);
  if (hit) { hit.amountCents = dealCents; hit.at = atMs; hit.categoryId = categoryId; hit.dealId = deal.id; }
  else buyer.orders = buyer.orders.concat([{ at: atMs, demandId, amountCents: dealCents, categoryId, dealId: deal.id }]);
  buyers[buyerId] = buyer;
  write(GOV_KEYS.buyers, buyers);
  let review = null;
  let agreement = null;
  if (longTerm) {
    const list = read(GOV_KEYS.agreements, []);
    agreement = { id: 'LT' + atMs + '-' + (list.length + 1), demandId, proposalId, buyerId, merchantId, categoryId, unit, priceCents, lockedQty: qty, termDays, startsAt: atMs, endsAt: atMs + termDays * DAY_MS, status: 'active', feeRateBp: quote.feeRateBp, createdAt: atMs, demo: true };
    write(GOV_KEYS.agreements, list.concat([agreement]));
  }
  return ok({ deal, agreement, review, feeQuote: quote });
}

/* ============================ 汇总（治理页用） ============================ */
export function getGovernanceSummary() {
  const ledger = read(GOV_KEYS.ledger, []);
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
    agreements: read(GOV_KEYS.agreements, []).length,
    priceSamples: read(GOV_KEYS.prices, []).length,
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
  getEnterpriseProfile, topUpDeposit, setCreditGuarantee, setBlacklist, adjustEnterpriseCredit, checkEnterpriseEligibility,
  checkBuyerRisk, getBuyerRisk, recordBuyerPublish, listReviews, resolveReview, flagBuyerRiskReview, recordMerchantPenalty, getMerchantPenalties, getLedger, getLongTermAgreements, settleAnnual, getSettlements, recordDeal, getGovernanceSummary,
};
