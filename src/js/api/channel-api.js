/**
 * 渠道管理与一级推荐返点 · 持久层（task-79）
 * 独立存储键 `sxg:channel:state`（v1 单对象）；不读写旧 invite/rebate/零售订单键，不改旧行为。
 * 对外返回统一 `{ok:true,data}` / `{ok:false,error:{code,message}}`。
 */
import { local } from './storage.js';
import engine, { CHANNEL_STATE_KEY, CHANNEL_STATE_VERSION, createChannelSeedState } from '../core/channel.js';

const KEY = CHANNEL_STATE_KEY;
const fail = (code, message, extra) => ({ ok: false, data: null, error: { code, message, ...(extra || {}) } });
const clone = (v) => JSON.parse(JSON.stringify(v));
const ok = (data) => ({ ok: true, data });

function isValidState(s) { return Boolean(s && typeof s === 'object' && s.version === CHANNEL_STATE_VERSION && s.merchants && s.members && s.catalog); }
function readRaw() {
  let raw = null;
  try { raw = local.get(KEY, null); } catch (e) { raw = null; }
  return isValidState(raw) ? raw : null;
}
/** 幂等：仅当无有效状态时写入种子；已有状态永不重置 */
export function ensureChannelSeed() {
  const existing = readRaw();
  if (existing) {
    const dirty = needsDefaults(existing);
    engine.ensureStateDefaults(existing);
    if (dirty) { try { local.set(KEY, existing); } catch (e) { /* 增量补默认字段失败不影响本次内存读取 */ } }
    return existing;
  }
  const seeded = createChannelSeedState(Date.now());
  try { local.set(KEY, seeded); } catch (e) { /* 存储降级时仍返回内存种子 */ }
  return seeded;
}
function needsDefaults(s) {
  if (!Array.isArray(s.referralRequests) || !Array.isArray(s.settlementBatches) || !s._seq || !Number.isFinite(Number(s._seq.taxConfig)) || !Number.isFinite(Number(s._seq.referralRequest))) return true;
  return Object.values(s.merchants || {}).some((m) => !m || !Array.isArray(m.taxConfigs) || !m.settlementConfig || typeof m.settlementConfig !== 'object' || m.settlementConfig.allowReferralChangeRequest === undefined || m.settlementConfig.cycle === undefined || m.settlementConfig.method === undefined || m.settlementConfig.notes === undefined);
}
export function resetChannelDemo() {
  const seeded = createChannelSeedState(Date.now());
  const written = local.set(KEY, seeded);
  return ok({ state: clone(seeded), persisted: Boolean(written) });
}
export function getChannelStateSnapshot() { return ok(clone(ensureChannelSeed())); }

function withWrite(fn) {
  try {
    const state = clone(ensureChannelSeed());
    const res = fn(state);
    if (res && res.ok) { try { local.set(KEY, state); } catch (e) { /* 降级内存模式，本次结果仍有效 */ } }
    return res || fail('CHANNEL_INTERNAL_ERROR', '渠道引擎未返回结果');
  } catch (e) { return fail('CHANNEL_INTERNAL_ERROR', '渠道操作异常：' + String(e && e.message || e)); }
}
function withRead(fn) {
  try { return fn(clone(ensureChannelSeed())); } catch (e) { return fail('CHANNEL_INTERNAL_ERROR', '渠道查询异常：' + String(e && e.message || e)); }
}
function argsOf(merchantId, payload) {
  if (merchantId && typeof merchantId === 'object') return { merchantId: merchantId.merchantId, payload: merchantId };
  return { merchantId, payload: payload || {} };
}

export function configureMerchant(merchantId, payload) { const a = argsOf(merchantId, payload); return withWrite((s) => engine.configureMerchant(s, a.merchantId, a.payload)); }
export function setChannelEnabled(merchantId, enabled, actor) { return withWrite((s) => engine.setChannelEnabled(s, merchantId, enabled, actor)); }
export function createLevel(merchantId, payload) { const a = argsOf(merchantId, payload); return withWrite((s) => engine.createLevel(s, a.merchantId, a.payload)); }
export function editLevel(merchantId, levelId, payload) { return withWrite((s) => engine.editLevel(s, merchantId, levelId, payload || {})); }
export function setLevelStatus(merchantId, levelId, status, actor) { return withWrite((s) => engine.setLevelStatus(s, merchantId, levelId, status, actor)); }
export function assignMemberLevel(merchantId, memberId, levelId, actor, options) { return withWrite((s) => engine.assignMemberLevel(s, merchantId, memberId, levelId, actor, options)); }
export function setPriceRule(payload) { return withWrite((s) => engine.setPriceRule(s, payload || {})); }
export function setRebateRule(payload) { return withWrite((s) => engine.setRebateRule(s, payload || {})); }
export function applyMember(payload) { return withWrite((s) => engine.applyMember(s, payload || {})); }
export function reviewApplication(merchantId, memberId, payload) { return withWrite((s) => engine.reviewApplication(s, merchantId, memberId, payload || {})); }
export function setMemberStatus(merchantId, memberId, status, options) { return withWrite((s) => engine.setMemberStatus(s, merchantId, memberId, status, options || {})); }
export function updateMemberPermissions(merchantId, memberId, payload, actor) {
  // 兼容两种调用：角色字段放在 payload.actor（UI/多数用例），或作为第 4 个参数传入（旧测试/脚本）
  const p = { ...(payload && typeof payload === 'object' ? payload : {}) };
  if (actor !== undefined) p.actor = actor;
  return withWrite((s) => engine.updateMemberPermissions(s, merchantId, memberId, p));
}
export function setMemberSpecialPrice(merchantId, memberId, productId, priceCents, actor) { return withWrite((s) => engine.setMemberSpecialPrice(s, merchantId, memberId, productId, priceCents, actor)); }
export function setMemberSpecialRebateRate(merchantId, memberId, rebateRateBp, actor) { return withWrite((s) => engine.setMemberSpecialRebateRate(s, merchantId, memberId, rebateRateBp, actor)); }
export function bindReferral(merchantId, referredMemberId, referrerMemberId, payload) { return withWrite((s) => engine.bindReferral(s, merchantId, referredMemberId, referrerMemberId, payload || {})); }
export function terminateReferral(merchantId, referralId, payload) { return withWrite((s) => engine.terminateReferral(s, merchantId, referralId, payload || {})); }
export function rebindReferral(merchantId, referredMemberId, newReferrerMemberId, payload) { return withWrite((s) => engine.rebindReferral(s, merchantId, referredMemberId, newReferrerMemberId, payload || {})); }
export function grantOperator(merchantId, memberId, operatorUserId, permissionScope, actor) { return withWrite((s) => engine.grantOperator(s, merchantId, memberId, operatorUserId, permissionScope, actor)); }
export function revokeOperator(merchantId, operatorId, actor) { return withWrite((s) => engine.revokeOperator(s, merchantId, operatorId, { actor })); }
export function resolvePurchasePrice(merchantId, productId, memberId, atMs) { return withRead((s) => engine.resolvePurchasePrice(s, merchantId, productId, memberId, atMs)); }
export function resolveRebateRate(merchantId, memberId, atMs) { return withRead((s) => engine.resolveRebateRate(s, merchantId, memberId, atMs)); }
export function createChannelOrder(payload) { return withWrite((s) => engine.createChannelOrder(s, payload || {})); }
export function payOrder(orderId, payload) { const p = payload || {}; return withWrite((s) => engine.payOrder(s, orderId, p)); }
export function cancelOrder(orderId, payload) { return withWrite((s) => engine.cancelOrder(s, orderId, payload || {})); }
export function confirmRebate(rebateId, payload) { return withWrite((s) => engine.confirmRebate(s, rebateId, payload || {})); }
export function settleRebate(rebateId, payload) { return withWrite((s) => engine.settleRebate(s, rebateId, payload || {})); }
export function settleRebates(merchantId, rebateIds, payload) { return withWrite((s) => engine.settleRebates(s, merchantId, rebateIds, payload || {})); }
export function refundOrder(orderId, payload) { return withWrite((s) => engine.refundOrder(s, orderId, payload || {})); }
/* —— 渠道补全 v2：商品税配 / 结算配置与批次 / 推荐变更申请 / 平台后台 / CSV —— */
export function setProductTaxConfig(merchantId, payload) { const a = argsOf(merchantId, payload); return withWrite((s) => engine.setProductTaxConfig(s, a.merchantId, a.payload)); }
export function clearProductTaxConfig(merchantId, productId, options) {
  if (merchantId && typeof merchantId === 'object') { const o = merchantId; return withWrite((s) => engine.clearProductTaxConfig(s, o.merchantId, o.productId, { ...o, ...(options && typeof options === 'object' ? options : {}) })); }
  let opts = options === undefined || options === null ? {} : options; if (typeof opts === 'string') opts = { actor: opts };
  return withWrite((s) => engine.clearProductTaxConfig(s, merchantId, productId, opts));
}
export function resolveProductTax(merchantId, productId, atMs) { return withRead((s) => engine.resolveProductTax(s, merchantId, productId, atMs)); }
export function configureSettlement(merchantId, payload) { const a = argsOf(merchantId, payload); return withWrite((s) => engine.configureSettlement(s, a.merchantId, a.payload)); }
export function requestReferralChange(payload) { return withWrite((s) => engine.requestReferralChange(s, payload || {})); }
export function reviewReferralRequest(merchantId, requestId, payload) { return withWrite((s) => engine.reviewReferralRequest(s, merchantId, requestId, payload || {})); }
export function getPlatformDashboard(actor) { return withRead((s) => engine.getPlatformDashboard(s, actor)); }
export function platformSetMerchantChannelEnabled(merchantId, enabled, actor) { return withWrite((s) => engine.platformSetMerchantChannelEnabled(s, merchantId, enabled, actor)); }
export function getPlatformAuditLogs(actor, filters) { return withRead((s) => engine.getPlatformAuditLogs(s, actor, filters || {})); }
function exportArgs(merchantId, actor, options) {
  if (merchantId && typeof merchantId === 'object') { const { merchantId: mid, actor: a, ...rest } = merchantId; return { mid, actor: a, options: { ...rest, ...(options && typeof options === 'object' ? options : {}) } }; }
  return { mid: merchantId, actor, options: options && typeof options === 'object' ? options : {} };
}
export function exportRebatesCsv(merchantId, actor, options) { const a = exportArgs(merchantId, actor, options); return withRead((s) => engine.exportRebatesCsv(s, a.mid, a.actor, a.options)); }
export function exportTaxOrdersCsv(merchantId, actor, options) { const a = exportArgs(merchantId, actor, options); return withRead((s) => engine.exportTaxOrdersCsv(s, a.mid, a.actor, a.options)); }
export function exportAuditCsv(merchantId, actor, options) { const a = exportArgs(merchantId, actor, options); return withRead((s) => engine.exportAuditCsv(s, a.mid, a.actor, a.options)); }
export function getMerchantDashboard(merchantId, actor) { return withRead((s) => engine.getMerchantDashboard(s, merchantId, actor)); }
export function getMemberDashboard(merchantId, memberId, operatorUserId) { return withRead((s) => engine.getMemberDashboard(s, merchantId, memberId, operatorUserId)); }
export function computeLineTax(netGrossCents, cfg) { return engine.computeLineTax(netGrossCents, cfg); }
export function allocateOrderDiscount(lines, orderDiscountCents) { return engine.allocateOrderDiscount(lines, orderDiscountCents); }

export const CHANNEL_DEMO = { merchants: ['m-demo-a', 'm-demo-b'], memberMerchantA: ['u-alice', 'u-bob', 'u-carol', 'u-dave', 'u-erin'], memberMerchantB: ['u-alice', 'u-bob', 'u-carol', 'u-frank'], operatorsA: ['u-op1', 'u-op2', 'u-op3'] };
export const channelApi = {
  ensureChannelSeed, resetChannelDemo, getChannelStateSnapshot,
  configureMerchant, setChannelEnabled, configureSettlement, createLevel, editLevel, setLevelStatus, assignMemberLevel,
  setPriceRule, setRebateRule, applyMember, reviewApplication, setMemberStatus, updateMemberPermissions, setMemberSpecialPrice, setMemberSpecialRebateRate,
  bindReferral, terminateReferral, rebindReferral, requestReferralChange, reviewReferralRequest, grantOperator, revokeOperator,
  setProductTaxConfig, clearProductTaxConfig, resolveProductTax, resolvePurchasePrice, resolveRebateRate, computeLineTax, allocateOrderDiscount,
  createChannelOrder, payOrder, cancelOrder, confirmRebate, settleRebate, settleRebates, refundOrder,
  getMerchantDashboard, getMemberDashboard, getPlatformDashboard, platformSetMerchantChannelEnabled, getPlatformAuditLogs,
  exportRebatesCsv, exportTaxOrdersCsv, exportAuditCsv, CHANNEL_DEMO,
};
export default channelApi;
