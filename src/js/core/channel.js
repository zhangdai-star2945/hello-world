/**
 * 渠道管理与一级推荐返点 · 纯逻辑引擎（task-79 / channel-referral-design-v1）
 * 约束：Node 可直接 import；不依赖 DOM / 本地存储 / 网络；金额整数分，比例 bp（10000=100%）。
 * 约定：引擎函数签名 `fn(state, ...args)`，原地修改 state 并返回 `{ok:true,data}` / `{ok:false,error:{code,message}}`；
 *       持久层 `api/channel-api.js` 负责克隆状态、落库与演示种子。当前时间取 options.now / 参数 atMs，缺省 Date.now()。
 */
export const CHANNEL_STATE_VERSION = 1;
export const CHANNEL_STATE_KEY = 'sxg:channel:state';
export const PRICE_SOURCE_LABEL = { special: '个人特殊价', level: '等级价', 'merchant-default': '商家默认价', none: '无' };
export const REBATE_SOURCE_LABEL = { special: '个人特殊返点', level: '等级返点', 'merchant-default': '商家默认返点', none: '无' };
export const REBATE_STATUS_LABEL = { 'pending-confirm': '待确认', 'pending-settle': '待结算', settled: '已结算', reversed: '已冲正/已撤销', cancelled: '已取消' };

const ok = (data) => ({ ok: true, data });
const fail = (code, message, extra) => ({ ok: false, data: null, error: { code, message, ...(extra || {}) } });
const clone = (v) => JSON.parse(JSON.stringify(v));
const isInt = (n) => typeof n === 'number' && Number.isFinite(n) && Number.isInteger(n);
const nowOf = (v) => (v !== undefined && v !== null && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : Date.now());
const trim = (v) => String(v === null || v === undefined ? '' : v).trim();
const money = (n) => isInt(n) && n >= 0;
const newSeq = (state, key) => { state._seq = state._seq || {}; state._seq[key] = (state._seq[key] || 0) + 1; return state._seq[key]; };

/* ============================== 审计 / 身份 ============================== */
export function actorLabel(actor, fallback = 'system') {
  if (actor === undefined || actor === null || actor === '') return fallback;
  if (typeof actor === 'string') return actor;
  if (actor && typeof actor === 'object') return actor.userId || actor.memberId || actor.merchantId || actor.name || fallback;
  return String(actor);
}
function actorBelongs(state, merchantId, actor) {
  if (actor === undefined || actor === null || actor === '') return true; // 纯引擎/内部调用可省略 actor；UI 始终传入
  if (typeof actor === 'string') {
    if (actor === merchantId) return true;
    return (state.members || []).some((m) => m.merchantId === merchantId && (m.id === actor || m.subjectId === actor))
      || (state.operators || []).some((o) => o.merchantId === merchantId && o.operatorUserId === actor);
  }
  if (typeof actor === 'object') {
    if (actor.role === 'platform') return true;
    if (actor.merchantId && actor.merchantId !== merchantId) return false;
    if (actor.merchantId === merchantId) return true;
    if (actor.memberId) return (state.members || []).some((m) => m.merchantId === merchantId && (m.id === actor.memberId || m.subjectId === actor.memberId));
    if (actor.userId) return (state.members || []).some((m) => m.merchantId === merchantId && m.subjectId === actor.userId) || (state.operators || []).some((o) => o.merchantId === merchantId && o.operatorUserId === actor.userId);
    return false;
  }
  return false;
}
function guardActor(state, merchantId, actor) {
  if (!actorBelongs(state, merchantId, actor)) return fail('CHANNEL_FORBIDDEN', '无权访问该商家的渠道数据（商家隔离）');
  return null;
}
function audit(state, { actor, action, merchantId, target, detail, at }) {
  state.audit = Array.isArray(state.audit) ? state.audit : [];
  const entry = { at: nowOf(at), actor: actorLabel(actor, merchantId || 'system'), action: String(action || ''), merchantId: merchantId || '', target: target === undefined ? '' : target, detail: detail === undefined ? null : detail };
  state.audit.push(entry);
  return entry;
}
function getMerchant(state, merchantId) {
  const id = trim(merchantId);
  if (!id) return { error: fail('CHANNEL_INVALID_INPUT', '缺少 merchantId', { field: 'merchantId' }) };
  const merchant = state && state.merchants ? state.merchants[id] : null;
  if (!merchant) return { error: fail('CHANNEL_MERCHANT_NOT_FOUND', '商家不存在：' + id) };
  return { merchant };
}
function findMember(state, merchantId, memberId) {
  const key = trim(memberId);
  if (!key) return null;
  return (state.members || []).find((m) => m.merchantId === merchantId && (m.id === key || m.subjectId === key)) || null;
}
function findLevel(state, merchantId, levelId) {
  const key = trim(levelId);
  if (!key) return null;
  return (state.levels || []).find((l) => l.merchantId === merchantId && l.id === key) || null;
}
function findProduct(state, merchantId, productId) {
  const key = trim(productId);
  if (!key) return null;
  return (state.catalog || []).find((p) => p.merchantId === merchantId && p.productId === key) || null;
}
function findOrder(state, orderId) {
  return (state.orders || []).find((o) => o.id === String(orderId || '')) || null;
}
function findRebate(state, rebateId) {
  return (state.rebates || []).find((r) => r.id === String(rebateId || '')) || null;
}
function levelActive(state, merchantId, levelId) {
  const level = findLevel(state, merchantId, levelId);
  return level && level.status === 'active' ? level : null;
}
function inWindow(rule, atMs) {
  const from = rule.effectiveFrom === undefined || rule.effectiveFrom === null ? 0 : Number(rule.effectiveFrom);
  const to = rule.effectiveTo === undefined || rule.effectiveTo === null ? Infinity : Number(rule.effectiveTo);
  return from <= atMs && atMs < to;
}
function overlaps(aFrom, aTo, bFrom, bTo) { const aT = aTo === null || aTo === undefined ? Infinity : Number(aTo); const bT = bTo === null || bTo === undefined ? Infinity : Number(bTo); return Number(aFrom || 0) < bT && Number(bFrom || 0) < aT; }
export function normalizePermissions(input) {
  const p = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  if (Array.isArray(input)) return { purchasePermission: input.indexOf('purchase') >= 0, referralPermission: input.indexOf('referral') >= 0 };
  return {
    purchasePermission: Boolean(p.purchasePermission !== undefined ? p.purchasePermission : (p.purchase !== undefined ? p.purchase : false)),
    referralPermission: Boolean(p.referralPermission !== undefined ? p.referralPermission : (p.referral !== undefined ? p.referral : false)),
  };
}

/* ============================== 演示种子 ============================== */
export function createChannelSeedState(now=Date.now()) {
  const t = nowOf(now);
  const seedBase = () => ({ createdAt: t, updatedAt: t });
  const state = {
    version: 1,
    catalog: [
      { productId: 'p-a1', merchantId: 'm-demo-a', name: '五常大米 5kg 礼盒', unit: '盒', retailPriceCents: 1130 },
      { productId: 'p-a2', merchantId: 'm-demo-a', name: '有机杂粮礼盒', unit: '盒', retailPriceCents: 6000, taxBasis: 'tax-excluded', nominalRateBp: 900, actualRateBp: 600, conversionRateBp: 600 },
      { productId: 'p-a3', merchantId: 'm-demo-a', name: '高钙纯牛奶 250ml×10', unit: '箱', retailPriceCents: 2120, taxBasis: 'tax-included', nominalRateBp: 600, actualRateBp: 600, conversionRateBp: 600 },
      { productId: 'p-b1', merchantId: 'm-demo-b', name: '潮汕手打牛肉丸 2kg', unit: '袋', retailPriceCents: 8800 },
    ],
    merchants: {
      'm-demo-a': { merchantId: 'm-demo-a', name: '定期购华东渠道商（演示）', channelEnabled: true, taxDefaults: { priceBasis: 'tax-included', nominalRateBp: 1300, actualRateBp: 1300, conversionRateBp: 1300 }, defaultRebateRateBp: 300, rebateRuleVersionSeq: 0, ...seedBase() },
      'm-demo-b': { merchantId: 'm-demo-b', name: '定期购华南渠道商（演示）', channelEnabled: true, taxDefaults: { priceBasis: 'tax-excluded', nominalRateBp: 900, actualRateBp: 600, conversionRateBp: 600 }, defaultRebateRateBp: 150, rebateRuleVersionSeq: 0, ...seedBase() },
    },
    members: [
      { id: 'u-alice', merchantId: 'm-demo-a', subjectType: 'user', subjectId: 'u-alice', memberType: 'personal', name: 'Alice（金牌渠道·推荐人）', status: 'active', purchasePermission: true, referralPermission: true, levelId: 'lv-a-gold', specialPrices: { 'p-a2': 4200 }, specialRebateRateBp: 500, referrerMemberId: null, ...seedBase() },
      { id: 'u-bob', merchantId: 'm-demo-a', subjectType: 'user', subjectId: 'u-bob', memberType: 'personal', name: 'Bob（银牌渠道·Alice 直接推荐）', status: 'active', purchasePermission: true, referralPermission: false, levelId: 'lv-a-silver', specialPrices: {}, specialRebateRateBp: null, referrerMemberId: 'u-alice', ...seedBase() },
      { id: 'u-carol', merchantId: 'm-demo-a', subjectType: 'enterprise', subjectId: 'ent-carol', memberType: 'enterprise', name: 'Carol 企业采购主体（多操作员）', status: 'active', purchasePermission: true, referralPermission: true, levelId: null, specialPrices: {}, specialRebateRateBp: null, referrerMemberId: null, ...seedBase() },
      { id: 'u-dave', merchantId: 'm-demo-a', subjectType: 'user', subjectId: 'u-dave', memberType: 'personal', name: 'Dave（个人申请者）', status: 'pending', purchasePermission: true, referralPermission: true, levelId: null, specialPrices: {}, specialRebateRateBp: null, referrerMemberId: null, pendingReferrerMemberId: null, requestedPermissions: { purchase: true, referral: true }, ...seedBase() },
      { id: 'u-erin', merchantId: 'm-demo-a', subjectType: 'user', subjectId: 'u-erin', memberType: 'personal', name: 'Erin（Carol 推荐）', status: 'pending', purchasePermission: true, referralPermission: false, levelId: null, specialPrices: {}, specialRebateRateBp: null, referrerMemberId: null, pendingReferrerMemberId: 'u-carol', requestedPermissions: { purchase: true, referral: false }, ...seedBase() },
      { id: 'u-alice', merchantId: 'm-demo-b', subjectType: 'user', subjectId: 'u-alice', memberType: 'personal', name: 'Alice（华南·银牌渠道）', status: 'active', purchasePermission: true, referralPermission: true, levelId: 'lv-b-silver', specialPrices: { 'p-b1': 7000 }, specialRebateRateBp: 180, referrerMemberId: null, ...seedBase() },
      { id: 'u-bob', merchantId: 'm-demo-b', subjectType: 'user', subjectId: 'u-bob', memberType: 'personal', name: 'Bob（华南·银牌渠道）', status: 'active', purchasePermission: true, referralPermission: false, levelId: 'lv-b-silver', specialPrices: {}, specialRebateRateBp: null, referrerMemberId: null, ...seedBase() },
      { id: 'u-carol', merchantId: 'm-demo-b', subjectType: 'enterprise', subjectId: 'ent-carol', memberType: 'enterprise', name: 'Carol 企业采购主体（华南）', status: 'active', purchasePermission: true, referralPermission: true, levelId: null, specialPrices: {}, specialRebateRateBp: null, referrerMemberId: null, ...seedBase() },
      { id: 'u-frank', merchantId: 'm-demo-b', subjectType: 'user', subjectId: 'u-frank', memberType: 'personal', name: 'Frank（华南申请者）', status: 'pending', purchasePermission: true, referralPermission: true, levelId: null, specialPrices: {}, specialRebateRateBp: null, referrerMemberId: null, pendingReferrerMemberId: null, requestedPermissions: { purchase: true, referral: true }, ...seedBase() },
    ],
    operators: [
      { id: 'op-a-carol-1', merchantId: 'm-demo-a', memberId: 'u-carol', operatorUserId: 'u-op1', permissionScope: ['purchase'], status: 'active', grantedAt: t, revokedAt: null, grantedBy: 'seed' },
      { id: 'op-a-carol-2', merchantId: 'm-demo-a', memberId: 'u-carol', operatorUserId: 'u-op2', permissionScope: ['purchase', 'referral'], status: 'active', grantedAt: t, revokedAt: null, grantedBy: 'seed' },
      { id: 'op-a-carol-3', merchantId: 'm-demo-a', memberId: 'u-carol', operatorUserId: 'u-op3', permissionScope: ['referral'], status: 'active', grantedAt: t, revokedAt: null, grantedBy: 'seed' },
      { id: 'op-b-carol-1', merchantId: 'm-demo-b', memberId: 'u-carol', operatorUserId: 'u-op1', permissionScope: ['purchase'], status: 'active', grantedAt: t, revokedAt: null, grantedBy: 'seed' },
      { id: 'op-b-carol-2', merchantId: 'm-demo-b', memberId: 'u-carol', operatorUserId: 'u-op2', permissionScope: ['purchase', 'referral'], status: 'active', grantedAt: t, revokedAt: null, grantedBy: 'seed' },
    ],
    levels: [
      { id: 'lv-a-silver', merchantId: 'm-demo-a', name: '银牌渠道', code: 'SILVER', status: 'active', purchasePriceRules: { 'p-a1': 1100, 'p-a2': 4800 }, rebateRateBp: 200, effectiveFrom: 0, effectiveTo: null, createdAt: t, updatedAt: t },
      { id: 'lv-a-gold', merchantId: 'm-demo-a', name: '金牌渠道', code: 'GOLD', status: 'active', purchasePriceRules: { 'p-a1': 1050, 'p-a2': 4600 }, rebateRateBp: 250, effectiveFrom: 0, effectiveTo: null, createdAt: t, updatedAt: t },
      { id: 'lv-b-silver', merchantId: 'm-demo-b', name: '银牌渠道', code: 'SILVER', status: 'active', purchasePriceRules: { 'p-b1': 7800 }, rebateRateBp: 100, effectiveFrom: 0, effectiveTo: null, createdAt: t, updatedAt: t },
    ],
    priceRules: [],
    rebateRules: [],
    referrals: [
      { id: 'ref-a-alice-bob', merchantId: 'm-demo-a', referrerMemberId: 'u-alice', referredMemberId: 'u-bob', status: 'active', boundAt: t, effectiveFrom: t, effectiveTo: null, terminationReason: '', createdBy: 'seed', updatedBy: 'seed', history: [{ at: t, action: 'bound', by: 'seed', detail: '种子直接推荐关系' }] },
      { id: 'ref-b-alice-bob', merchantId: 'm-demo-b', referrerMemberId: 'u-alice', referredMemberId: 'u-bob', status: 'active', boundAt: t, effectiveFrom: t, effectiveTo: null, terminationReason: '', createdBy: 'seed', updatedBy: 'seed', history: [{ at: t, action: 'bound', by: 'seed', detail: '种子直接推荐关系（华南）' }] },
    ],
    orders: [], rebates: [], refunds: [], audit: [],
    _seq: { member: 0, level: 0, priceRule: 0, rebateRule: 0, referral: 0, rebate: 0, order: 0, operator: 0 },
  };
  const addPrice = (merchantId, productId, levelId, memberId, priceCents) => {
    state.priceRules.push({ id: 'pr-a' + (state.priceRules.length + 1), merchantId, productId, levelId: levelId || null, memberId: memberId || null, priceCents, priority: memberId ? 30 : (levelId ? 20 : 10), effectiveFrom: 0, effectiveTo: null, createdBy: 'seed', createdAt: t });
  };
  // m-demo-a：默认 10 / 等级 20 / 个人特殊 30 三级并存
  addPrice('m-demo-a', 'p-a1', null, null, 1130); addPrice('m-demo-a', 'p-a2', null, null, 5200); addPrice('m-demo-a', 'p-a3', null, null, 1900);
  addPrice('m-demo-a', 'p-a1', 'lv-a-silver', null, 1100); addPrice('m-demo-a', 'p-a2', 'lv-a-silver', null, 4800);
  addPrice('m-demo-a', 'p-a1', 'lv-a-gold', null, 1050); addPrice('m-demo-a', 'p-a2', 'lv-a-gold', null, 4600);
  addPrice('m-demo-a', 'p-a2', null, 'u-alice', 4200);
  // m-demo-b：默认/等级/个人特殊
  addPrice('m-demo-b', 'p-b1', null, null, 8000); addPrice('m-demo-b', 'p-b1', 'lv-b-silver', null, 7800); addPrice('m-demo-b', 'p-b1', null, 'u-alice', 7000);
  const addRebate = (merchantId, levelId, memberId, rateBp) => {
    const m = state.merchants[merchantId]; m.rebateRuleVersionSeq = (m.rebateRuleVersionSeq || 0) + 1;
    state.rebateRules.push({ id: 'rr-' + merchantId.replace('m-demo-', '') + '-' + state.rebateRules.length, merchantId, memberId: memberId || null, levelId: levelId || null, rebateRateBp: rateBp, priority: memberId ? 30 : (levelId ? 20 : 10), effectiveFrom: 0, effectiveTo: null, ruleVersion: m.rebateRuleVersionSeq, createdBy: 'seed', createdAt: t, updatedAt: t });
  };
  addRebate('m-demo-a', null, null, 300); addRebate('m-demo-a', 'lv-a-silver', null, 200); addRebate('m-demo-a', 'lv-a-gold', null, 250); addRebate('m-demo-a', null, 'u-alice', 500);
  addRebate('m-demo-b', null, null, 150); addRebate('m-demo-b', 'lv-b-silver', null, 100); addRebate('m-demo-b', null, 'u-alice', 180);
  return state;
}

/* ============================== 商家配置 / 渠道开关 / 等级 ============================== */
function validTaxDefaults(td, base) {
  const out = { ...base, ...(td && typeof td === 'object' ? td : {}) };
  const basis = out.priceBasis !== undefined ? out.priceBasis : out.taxBasis;
  if (['tax-included', 'tax-excluded'].indexOf(basis) < 0) return { error: fail('CHANNEL_INVALID_INPUT', 'taxDefaults.priceBasis 只能是 tax-included 或 tax-excluded', { field: 'taxDefaults.priceBasis' }) };
  out.priceBasis = basis;
  for (const k of ['nominalRateBp', 'actualRateBp', 'conversionRateBp']) {
    const n = Number(out[k]);
    if (!isInt(n) || n < 0 || n > 100000) return { error: fail('CHANNEL_INVALID_INPUT', 'taxDefaults.' + k + ' 需为非负整数 bp', { field: 'taxDefaults.' + k }) };
    out[k] = n;
  }
  return { value: out };
}
export function configureMerchant(state, merchantId, payload = {}) {
  const id = trim(merchantId || payload.merchantId);
  if (!id) return fail('CHANNEL_INVALID_INPUT', '缺少 merchantId');
  const at = nowOf(payload.now);
  state.merchants = state.merchants || {};
  const existing = state.merchants[id] || null;
  if (!existing && !trim(payload.name)) return fail('CHANNEL_INVALID_INPUT', '新建商家需提供 name');
  const baseTax = existing ? existing.taxDefaults : { priceBasis: 'tax-included', nominalRateBp: 1300, actualRateBp: 1300, conversionRateBp: 1300 };
  let taxDefaults = existing ? existing.taxDefaults : baseTax;
  if (payload.taxDefaults !== undefined) { const v = validTaxDefaults(payload.taxDefaults, baseTax); if (v.error) return v.error; taxDefaults = v.value; }
  let defaultRebateRateBp = existing ? existing.defaultRebateRateBp : 200;
  if (payload.defaultRebateRateBp !== undefined) { const n = Number(payload.defaultRebateRateBp); if (!isInt(n) || n < 0 || n > 10000) return fail('CHANNEL_INVALID_INPUT', 'defaultRebateRateBp 需为 0–10000 的整数 bp', { field: 'defaultRebateRateBp' }); defaultRebateRateBp = n; }
  const merchant = existing || { merchantId: id, name: trim(payload.name), channelEnabled: true, taxDefaults, defaultRebateRateBp, rebateRuleVersionSeq: 0, createdAt: at, updatedAt: at };
  if (payload.name !== undefined) { if (!trim(payload.name)) return fail('CHANNEL_INVALID_INPUT', 'name 不能为空'); merchant.name = trim(payload.name); }
  merchant.taxDefaults = taxDefaults; merchant.defaultRebateRateBp = defaultRebateRateBp;
  if (payload.channelEnabled !== undefined) merchant.channelEnabled = Boolean(payload.channelEnabled);
  merchant.updatedAt = at;
  state.merchants[id] = merchant;
  audit(state, { actor: payload.actor || id, action: existing ? 'merchant.configure' : 'merchant.create', merchantId: id, target: id, detail: { name: merchant.name, defaultRebateRateBp, channelEnabled: merchant.channelEnabled, taxDefaults: clone(taxDefaults) }, at });
  // 若设置/修改默认返点比例，则同步商家默认返点规则（priority 10，ruleVersion 单调递增）；已有同值默认规则时不重复递增
  if (payload.defaultRebateRateBp !== undefined) {
    state.rebateRules = state.rebateRules || [];
    const def = (state.rebateRules || []).find((r) => r.merchantId === id && !r.memberId && !r.levelId && r.effectiveTo === null);
    const hasSame = def && def.rebateRateBp === defaultRebateRateBp && def.effectiveFrom === 0;
    if (!hasSame) {
      merchant.rebateRuleVersionSeq = (merchant.rebateRuleVersionSeq || 0) + 1;
      const version = merchant.rebateRuleVersionSeq;
      if (def) { def.rebateRateBp = defaultRebateRateBp; def.ruleVersion = version; def.updatedAt = at; def.updatedBy = actorLabel(payload.actor || id); }
      else state.rebateRules.push({ id: 'rr-' + id + '-default-' + version, merchantId: id, memberId: null, levelId: null, rebateRateBp: defaultRebateRateBp, priority: 10, effectiveFrom: 0, effectiveTo: null, ruleVersion: version, createdBy: actorLabel(payload.actor || id), createdAt: at, updatedAt: at });
      audit(state, { actor: payload.actor || id, action: 'rebateRule.default.sync', merchantId: id, target: def ? def.id : ('rr-' + id + '-default-' + version), detail: { rateBp: defaultRebateRateBp, ruleVersion: version }, at });
    }
  }
  return ok({ merchant: clone(merchant) });
}
export function setChannelEnabled(state, merchantId, enabled, actor) {
  const g = getMerchant(state, merchantId); if (g.error) return g.error;
  const guard = guardActor(state, merchantId, actor); if (guard) return guard;
  g.merchant.channelEnabled = Boolean(enabled); g.merchant.updatedAt = Date.now();
  audit(state, { actor, action: enabled ? 'channel.enabled' : 'channel.disabled', merchantId, target: merchantId, detail: { channelEnabled: g.merchant.channelEnabled }, at: g.merchant.updatedAt });
  return ok({ merchant: clone(g.merchant) });
}

export function createLevel(state, merchantId, payload = {}) {
  const id = trim(merchantId || payload.merchantId); const g = getMerchant(state, id); if (g.error) return g.error;
  const guard = guardActor(state, id, payload.actor); if (guard) return guard;
  const name = trim(payload.name); if (name.length < 1 || name.length > 40) return fail('CHANNEL_INVALID_INPUT', '等级名称需为 1–40 字', { field: 'name' });
  const code = trim(payload.code || name); const dup = state.levels.find((l) => l.merchantId === id && (l.code === code || l.name === name));
  if (dup) return fail('CHANNEL_LEVEL_DUPLICATE', '同商家等级名称或编码不能重复');
  const status = payload.status === 'disabled' ? 'disabled' : 'active';
  const rules = {}; const rawRules = payload.purchasePriceRules || {};
  for (const [pid, price] of Object.entries(rawRules)) { const p = findProduct(state, id, pid); if (!p) return fail('CHANNEL_PRODUCT_NOT_FOUND', '等级价商品不存在或不属于该商家：' + pid); if (!isInt(Number(price)) || Number(price) <= 0) return fail('CHANNEL_INVALID_INPUT', '等级价需为正整数分', { field: 'purchasePriceRules' }); rules[pid] = Number(price); }
  let rebateRateBp = null; if (payload.rebateRateBp !== undefined && payload.rebateRateBp !== null) { const n = Number(payload.rebateRateBp); if (!isInt(n) || n < 0 || n > 10000) return fail('CHANNEL_INVALID_INPUT', 'rebateRateBp 需为 0–10000 整数', { field: 'rebateRateBp' }); rebateRateBp = n; }
  const at = nowOf(payload.now); const seq = newSeq(state, 'level'); const levelId = 'lv-' + id.replace(/^m-/, '') + '-' + seq;
  const level = { id: levelId, merchantId: id, name, code, status, purchasePriceRules: rules, rebateRateBp, effectiveFrom: payload.effectiveFrom !== undefined ? Number(payload.effectiveFrom) : 0, effectiveTo: payload.effectiveTo !== undefined && payload.effectiveTo !== null ? Number(payload.effectiveTo) : null, createdAt: at, updatedAt: at };
  state.levels = state.levels || []; state.levels.push(level);
  // 同步等级价/等级返点规则到统一规则表（priority 20），供快照记录 ruleId
  syncLevelRules(state, level, payload.actor, at);
  audit(state, { actor: payload.actor || id, action: 'level.create', merchantId: id, target: levelId, detail: { name, code, rules, rebateRateBp }, at });
  return ok({ level: clone(level) });
}
function syncLevelRules(state, level, actor, at) {
  state.priceRules = state.priceRules || []; state.rebateRules = state.rebateRules || [];
  for (const [pid, price] of Object.entries(level.purchasePriceRules || {})) {
    let r = state.priceRules.find((x) => x.merchantId === level.merchantId && x.levelId === level.id && x.memberId === null && x.productId === pid && x.effectiveTo === null);
    if (r) { r.priceCents = price; r.effectiveFrom = level.effectiveFrom || 0; r.effectiveTo = level.effectiveTo === undefined ? null : level.effectiveTo; r.updatedAt = at; }
    else state.priceRules.push({ id: 'pr-auto-lv-' + state.priceRules.length + '-' + Date.now().toString(36), merchantId: level.merchantId, productId: pid, levelId: level.id, memberId: null, priceCents: price, priority: 20, effectiveFrom: level.effectiveFrom || 0, effectiveTo: level.effectiveTo === undefined ? null : level.effectiveTo, createdBy: actorLabel(actor, level.merchantId), createdAt: at, updatedAt: at });
  }
  if (level.rebateRateBp !== null && level.rebateRateBp !== undefined) {
    const m = state.merchants[level.merchantId];
    let r = state.rebateRules.find((x) => x.merchantId === level.merchantId && x.levelId === level.id && x.memberId === null && x.effectiveTo === null);
    if (r) { r.effectiveFrom = level.effectiveFrom || 0; r.effectiveTo = level.effectiveTo === undefined ? null : level.effectiveTo; if (r.rebateRateBp !== level.rebateRateBp) { m.rebateRuleVersionSeq = (m.rebateRuleVersionSeq || 0) + 1; r.rebateRateBp = level.rebateRateBp; r.ruleVersion = m.rebateRuleVersionSeq; r.ruleVersionUpdatedAt = at; r.updatedAt = at; } }
    else { m.rebateRuleVersionSeq = (m.rebateRuleVersionSeq || 0) + 1; state.rebateRules.push({ id: 'rr-auto-lv-' + state.rebateRules.length + '-' + Date.now().toString(36), merchantId: level.merchantId, memberId: null, levelId: level.id, rebateRateBp: level.rebateRateBp, priority: 20, effectiveFrom: level.effectiveFrom || 0, effectiveTo: level.effectiveTo === undefined ? null : level.effectiveTo, ruleVersion: m.rebateRuleVersionSeq, createdBy: actorLabel(actor, level.merchantId), createdAt: at, updatedAt: at }); }
  }
}
export function editLevel(state, merchantId, levelId, payload = {}) {
  const id = trim(merchantId); const g = getMerchant(state, id); if (g.error) return g.error;
  const guard = guardActor(state, id, payload.actor); if (guard) return guard;
  const level = findLevel(state, id, levelId); if (!level) return fail('CHANNEL_LEVEL_NOT_FOUND', '等级不存在或不属于该商家');
  if (payload.name !== undefined) { const name = trim(payload.name); if (!name || name.length > 40) return fail('CHANNEL_INVALID_INPUT', '等级名称需为 1–40 字', { field: 'name' }); if (state.levels.some((l) => l.merchantId === id && l.id !== level.id && l.name === name)) return fail('CHANNEL_LEVEL_DUPLICATE', '同商家等级名称不能重复'); level.name = name; }
  if (payload.code !== undefined) { const code = trim(payload.code); if (!code) return fail('CHANNEL_INVALID_INPUT', 'code 不能为空'); if (state.levels.some((l) => l.merchantId === id && l.id !== level.id && l.code === code)) return fail('CHANNEL_LEVEL_DUPLICATE', '同商家等级编码不能重复'); level.code = code; }
  let rulesChanged = false;
  if (payload.purchasePriceRules !== undefined) {
    const rules = {}; for (const [pid, price] of Object.entries(payload.purchasePriceRules || {})) { const p = findProduct(state, id, pid); if (!p) return fail('CHANNEL_PRODUCT_NOT_FOUND', '等级价商品不存在或不属于该商家：' + pid); if (!isInt(Number(price)) || Number(price) <= 0) return fail('CHANNEL_INVALID_INPUT', '等级价需为正整数分', { field: 'purchasePriceRules' }); rules[pid] = Number(price); }
    level.purchasePriceRules = rules; rulesChanged = true;
  }
  if (payload.rebateRateBp !== undefined) { const n = payload.rebateRateBp === null ? null : Number(payload.rebateRateBp); if (n !== null && (!isInt(n) || n < 0 || n > 10000)) return fail('CHANNEL_INVALID_INPUT', 'rebateRateBp 需为 0–10000 整数', { field: 'rebateRateBp' }); level.rebateRateBp = n; }
  if (payload.effectiveFrom !== undefined) level.effectiveFrom = Number(payload.effectiveFrom);
  if (payload.effectiveTo !== undefined) level.effectiveTo = payload.effectiveTo === null ? null : Number(payload.effectiveTo);
  if (level.effectiveTo !== null && level.effectiveTo <= level.effectiveFrom) return fail('CHANNEL_INVALID_INPUT', 'effectiveTo 必须晚于 effectiveFrom');
  const at = nowOf(payload.now); level.updatedAt = at;
  if (rulesChanged || payload.rebateRateBp !== undefined || payload.effectiveFrom !== undefined || payload.effectiveTo !== undefined) syncLevelRules(state, level, payload.actor, at);
  // 删除已不在等级价表里的自动等级价规则
  for (const r of state.priceRules || []) { if (r.merchantId === id && r.levelId === level.id && r.memberId === null && r.id.startsWith('pr-auto-lv-') && !(r.productId in (level.purchasePriceRules || {}))) r.effectiveTo = 0; }
  audit(state, { actor: payload.actor || id, action: 'level.edit', merchantId: id, target: level.id, detail: { name: level.name, rebateRateBp: level.rebateRateBp, purchasePriceRules: level.purchasePriceRules }, at });
  return ok({ level: clone(level) });
}
export function setLevelStatus(state, merchantId, levelId, status, actor) {
  const id = trim(merchantId); const g = getMerchant(state, id); if (g.error) return g.error;
  const guard = guardActor(state, id, actor); if (guard) return guard;
  const level = findLevel(state, id, levelId); if (!level) return fail('CHANNEL_LEVEL_NOT_FOUND', '等级不存在或不属于该商家');
  const next = status === 'disabled' ? 'disabled' : (status === 'active' ? 'active' : '');
  if (!next) return fail('CHANNEL_INVALID_INPUT', '等级状态只能是 active 或 disabled');
  level.status = next; level.updatedAt = Date.now();
  audit(state, { actor, action: next === 'active' ? 'level.enable' : 'level.disable', merchantId: id, target: level.id, detail: { status: next }, at: level.updatedAt });
  return ok({ level: clone(level) });
}
export function assignMemberLevel(state, merchantId, memberId, levelId, actor, options = {}) {
  const id = trim(merchantId); const g = getMerchant(state, id); if (g.error) return g.error;
  const guard = guardActor(state, id, actor); if (guard) return guard;
  const member = findMember(state, id, memberId); if (!member) return fail('CHANNEL_NOT_FOUND', '成员不存在或不属于该商家');
  if (member.status === 'pending' || member.status === 'terminated') return fail('CHANNEL_MEMBER_STATE', '仅 active/paused 成员可调整等级（pending 请审核时设置；terminated 不可调整）');
  let level = null;
  if (levelId !== null && levelId !== undefined && levelId !== '') { level = findLevel(state, id, levelId); if (!level) return fail('CHANNEL_LEVEL_NOT_FOUND', '等级不存在或不属于该商家'); if (level.status !== 'active') return fail('CHANNEL_LEVEL_DISABLED', '等级已停用，不能指派'); }
  const prev = member.levelId || null; member.levelId = level ? level.id : null; member.updatedAt = nowOf(options.now);
  audit(state, { actor, action: 'member.level.assign', merchantId: id, target: member.id, detail: { from: prev, to: member.levelId }, at: member.updatedAt });
  return ok({ member: clone(member) });
}

/* ============================== 价格规则 / 返点规则 ============================== */
export function setPriceRule(state, payload = {}) {
  const merchantId = trim(payload.merchantId); const g = getMerchant(state, merchantId); if (g.error) return g.error;
  const guard = guardActor(state, merchantId, payload.actor); if (guard) return guard;
  const product = findProduct(state, merchantId, payload.productId); if (!product) return fail('CHANNEL_PRODUCT_NOT_FOUND', '商品不存在或不属于该商家');
  let member = null; let level = null;
  if (payload.memberId) { member = findMember(state, merchantId, payload.memberId); if (!member) return fail('CHANNEL_NOT_FOUND', '成员不存在或不属于该商家'); member = member.status === 'pending' ? null : member; }
  if (payload.levelId) { level = findLevel(state, merchantId, payload.levelId); if (!level) return fail('CHANNEL_LEVEL_NOT_FOUND', '等级不存在或不属于该商家'); }
  if (payload.memberId && payload.levelId) return fail('CHANNEL_INVALID_INPUT', '个人特殊价（memberId）与等级价（levelId）不能同时设置');
  const priority = payload.memberId ? 30 : (payload.levelId ? 20 : 10);
  if (payload.priority !== undefined && Number(payload.priority) !== priority) return fail('CHANNEL_RULE_PRIORITY_FIXED', '价格规则优先级固定：个人特殊 30 > 等级 20 > 商家默认 10，不可自定义');
  const price = Number(payload.priceCents); if (!isInt(price) || price <= 0) return fail('CHANNEL_INVALID_INPUT', 'priceCents 需为正整数分', { field: 'priceCents' });
  const from = payload.effectiveFrom === undefined || payload.effectiveFrom === null ? 0 : Number(payload.effectiveFrom); const to = payload.effectiveTo === undefined || payload.effectiveTo === null ? null : Number(payload.effectiveTo);
  if (!Number.isFinite(from) || (to !== null && (!Number.isFinite(to) || to <= from))) return fail('CHANNEL_INVALID_INPUT', '生效期需满足 effectiveFrom < effectiveTo（[from,to)）');
  state.priceRules = state.priceRules || [];
  let target = payload.id || payload.ruleId ? state.priceRules.find((r) => r.id === (payload.id || payload.ruleId) && r.merchantId === merchantId) : null;
  if ((payload.id || payload.ruleId) && !target) return fail('CHANNEL_PRICE_RULE_NOT_FOUND', '价格规则不存在或不属于该商家');
  const keyMatches = (r) => r.id !== (target && target.id) && r.merchantId === merchantId && r.productId === product.productId && r.priority === priority && String(r.memberId || '') === String(payload.memberId || '') && String(r.levelId || '') === String(payload.levelId || '');
  if (state.priceRules.some((r) => keyMatches(r) && overlaps(r.effectiveFrom || 0, r.effectiveTo, from, to))) return fail('CHANNEL_PRICE_RULE_CONFLICT', '同商品/同成员或等级/同优先级已存在生效期重叠的价格规则，请修改原规则或先调整其生效期');
  const at = nowOf(payload.now);
  if (target) {
    if (target.productId !== product.productId) return fail('CHANNEL_INVALID_INPUT', '更新价格规则不可更换商品；请新建规则');
    Object.assign(target, { memberId: payload.memberId || null, levelId: payload.levelId || null, priceCents: price, effectiveFrom: from, effectiveTo: to, updatedAt: at, updatedBy: actorLabel(payload.actor, merchantId) });
    if (member) { member.specialPrices = member.specialPrices || {}; member.specialPrices[product.productId] = price; member.updatedAt = at; }
    if (level) { /* level.purchasePriceRules 可独立维护；统一解析以 priceRules 为准 */ }
    audit(state, { actor: payload.actor || merchantId, action: 'priceRule.update', merchantId, target: target.id, detail: { productId: product.productId, levelId: target.levelId, memberId: target.memberId, priceCents: price, effectiveFrom: from, effectiveTo: to, priority }, at });
    return ok({ rule: clone(target) });
  }
  const seq = newSeq(state, 'priceRule'); const rule = { id: 'pr-' + seq, merchantId, productId: product.productId, levelId: payload.levelId || null, memberId: payload.memberId || null, priceCents: price, priority, effectiveFrom: from, effectiveTo: to, createdBy: actorLabel(payload.actor, merchantId), createdAt: at, updatedAt: at };
  state.priceRules.push(rule);
  if (member) { member.specialPrices = member.specialPrices || {}; member.specialPrices[product.productId] = price; member.updatedAt = at; }
  audit(state, { actor: payload.actor || merchantId, action: 'priceRule.create', merchantId, target: rule.id, detail: { productId: product.productId, levelId: rule.levelId, memberId: rule.memberId, priceCents: price, effectiveFrom: from, effectiveTo: to, priority }, at });
  return ok({ rule: clone(rule) });
}
export function setRebateRule(state, payload = {}) {
  const merchantId = trim(payload.merchantId); const g = getMerchant(state, merchantId); if (g.error) return g.error;
  const guard = guardActor(state, merchantId, payload.actor); if (guard) return guard;
  if (payload.memberId && payload.levelId) return fail('CHANNEL_INVALID_INPUT', '个人特殊返点（memberId）与等级返点（levelId）不能同时设置');
  if (payload.memberId) { const m = findMember(state, merchantId, payload.memberId); if (!m) return fail('CHANNEL_NOT_FOUND', '成员不存在或不属于该商家'); }
  if (payload.levelId) { const l = findLevel(state, merchantId, payload.levelId); if (!l) return fail('CHANNEL_LEVEL_NOT_FOUND', '等级不存在或不属于该商家'); }
  const priority = payload.memberId ? 30 : (payload.levelId ? 20 : 10);
  if (payload.priority !== undefined && Number(payload.priority) !== priority) return fail('CHANNEL_RULE_PRIORITY_FIXED', '返点规则优先级固定：个人特殊 30 > 等级 20 > 商家默认 10，不可自定义');
  const rate = Number(payload.rebateRateBp); if (!isInt(rate) || rate < 0 || rate > 10000) return fail('CHANNEL_INVALID_INPUT', 'rebateRateBp 需为 0–10000 的整数 bp', { field: 'rebateRateBp' });
  const from = payload.effectiveFrom === undefined || payload.effectiveFrom === null ? undefined : Number(payload.effectiveFrom); const to = payload.effectiveTo === undefined || payload.effectiveTo === null ? null : Number(payload.effectiveTo);
  if (from !== undefined && !Number.isFinite(from)) return fail('CHANNEL_INVALID_INPUT', 'effectiveFrom 非法');
  if (to !== null && (!Number.isFinite(to) || to <= (from === undefined ? 0 : from))) return fail('CHANNEL_INVALID_INPUT', '生效期需满足 effectiveFrom < effectiveTo（[from,to)）');
  state.rebateRules = state.rebateRules || [];
  let target = payload.id || payload.ruleId ? state.rebateRules.find((r) => r.id === (payload.id || payload.ruleId) && r.merchantId === merchantId) : null;
  if ((payload.id || payload.ruleId) && !target) return fail('CHANNEL_REBATE_RULE_NOT_FOUND', '返点规则不存在或不属于该商家');
  const at = nowOf(payload.now); const m = g.merchant;
  if (!target) {
    target = state.rebateRules.find((r) => r.merchantId === merchantId && r.priority === priority && String(r.memberId || '') === String(payload.memberId || '') && String(r.levelId || '') === String(payload.levelId || '') && (from === undefined || Number(r.effectiveFrom || 0) === from) && (to === null ? r.effectiveTo === null : Number(r.effectiveTo) === to)) || null;
  }
  m.rebateRuleVersionSeq = (m.rebateRuleVersionSeq || 0) + 1; const version = m.rebateRuleVersionSeq;
  if (target) {
    target.ruleVersion = version; target.rebateRateBp = rate;
    if (from !== undefined) target.effectiveFrom = from; if (payload.effectiveTo !== undefined) target.effectiveTo = to;
    if (target.effectiveTo !== null && target.effectiveTo <= target.effectiveFrom) return fail('CHANNEL_INVALID_INPUT', '生效期需满足 effectiveFrom < effectiveTo（[from,to)）');
    target.updatedAt = at; target.updatedBy = actorLabel(payload.actor, merchantId);
    const action = 'rebateRule.update';
    audit(state, { actor: payload.actor || merchantId, action, merchantId, target: target.id, detail: { memberId: target.memberId, levelId: target.levelId, rebateRateBp: rate, priority, ruleVersion: version, effectiveFrom: target.effectiveFrom, effectiveTo: target.effectiveTo }, at });
    return ok({ rule: clone(target) });
  }
  const rule = { id: 'rr-' + newSeq(state, 'rebateRule'), merchantId, memberId: payload.memberId || null, levelId: payload.levelId || null, rebateRateBp: rate, priority, effectiveFrom: from === undefined ? 0 : from, effectiveTo: to, ruleVersion: version, createdBy: actorLabel(payload.actor, merchantId), createdAt: at, updatedAt: at };
  state.rebateRules.push(rule);
  audit(state, { actor: payload.actor || merchantId, action: 'rebateRule.create', merchantId, target: rule.id, detail: { memberId: rule.memberId, levelId: rule.levelId, rebateRateBp: rate, priority, ruleVersion: version, effectiveFrom: rule.effectiveFrom, effectiveTo: rule.effectiveTo }, at });
  return ok({ rule: clone(rule) });
}

/* ============================== 成员申请 / 审核 / 状态 / 权限 ============================== */
function validateReferrer(state, merchantId, referrerMemberId, applicant) {
  const ref = findMember(state, merchantId, referrerMemberId);
  if (!ref) return { error: fail('CHANNEL_NOT_FOUND', '推荐人不存在或不属于该商家') };
  if (applicant && (ref.id === applicant.id || ref.subjectId === applicant.subjectId)) return { error: fail('REFERRAL_SELF', '不能推荐自己') };
  if (ref.status !== 'active') return { error: fail('REFERRAL_REFERRER_INVALID', '推荐人须为 active 状态') };
  if (!ref.referralPermission) return { error: fail('REFERRAL_REFERRER_INVALID', '推荐人未开通推荐权限') };
  return { referrer: ref };
}
function createReferralRecord(state, merchantId, referrerMemberId, referredMemberId, actor, at, reasonText) {
  const referred = findMember(state, merchantId, referredMemberId);
  const existing = (state.referrals || []).find((r) => r.merchantId === merchantId && r.referredMemberId === referred.id && r.status === 'active');
  if (existing) { if (existing.referrerMemberId === referrerMemberId) return { existing }; return { error: fail('REFERRAL_ALREADY_BOUND', '该被推荐人在本商家已有有效推荐人，同一被推荐人最多 1 个 active 推荐关系') }; }
  const seq = newSeq(state, 'referral'); const rid = 'ref-' + seq;
  const rec = { id: rid, merchantId, referrerMemberId, referredMemberId: referred.id, status: 'active', boundAt: at, effectiveFrom: at, effectiveTo: null, terminationReason: '', createdBy: actorLabel(actor, merchantId), updatedBy: actorLabel(actor, merchantId), history: [{ at, action: 'bound', by: actorLabel(actor, merchantId), detail: reasonText || '推荐绑定' }] };
  state.referrals = state.referrals || []; state.referrals.push(rec);
  referred.referrerMemberId = referrerMemberId; referred.updatedAt = at; delete referred.pendingReferrerMemberId;
  audit(state, { actor, action: 'referral.bind', merchantId, target: rid, detail: { referrerMemberId, referredMemberId: referred.id }, at });
  return { referral: rec };
}
export function applyMember(state, payload = {}) {
  const merchantId = trim(payload.merchantId); const g = getMerchant(state, merchantId); if (g.error) return g.error;
  if (!g.merchant.channelEnabled) return fail('CHANNEL_DISABLED', '商家渠道已停用，暂不接受新成员申请');
  const subjectType = payload.subjectType === 'enterprise' ? 'enterprise' : (payload.subjectType === 'user' || !payload.subjectType ? 'user' : '');
  if (!subjectType) return fail('CHANNEL_INVALID_INPUT', 'subjectType 只能是 user 或 enterprise');
  const subjectId = trim(payload.subjectId); if (!subjectId) return fail('CHANNEL_INVALID_INPUT', '缺少 subjectId', { field: 'subjectId' });
  const memberType = payload.memberType === 'enterprise' ? 'enterprise' : (payload.memberType === 'personal' || !payload.memberType ? 'personal' : '');
  if (!memberType) return fail('CHANNEL_INVALID_INPUT', 'memberType 只能是 personal 或 enterprise');
  if (subjectType === 'enterprise' && memberType !== 'enterprise') return fail('CHANNEL_INVALID_INPUT', 'enterprise 主体须为 enterprise 成员类型');
  const name = trim(payload.name); if (name.length < 1 || name.length > 60) return fail('CHANNEL_INVALID_INPUT', '成员名称需为 1–60 字', { field: 'name' });
  const dup = (state.members || []).find((m) => m.merchantId === merchantId && m.subjectId === subjectId && (m.subjectType || 'user') === subjectType && (m.status === 'pending' || m.status === 'active'));
  if (dup) return fail('CHANNEL_MEMBER_DUPLICATE', '该主体在本商家已有待审核或有效成员记录，不能重复申请');
  const perms = normalizePermissions(payload.requestedPermissions || payload.permissions || payload);
  if (!perms.purchasePermission && !perms.referralPermission) return fail('CHANNEL_INVALID_INPUT', 'requestedPermissions 至少申请采购或推荐一项权限', { field: 'requestedPermissions' });
  let pendingReferrerMemberId = null;
  if (payload.referrerMemberId) { const v = validateReferrer(state, merchantId, payload.referrerMemberId, { subjectId }); if (v.error) return v.error; pendingReferrerMemberId = v.referrer.id; }
  const at = nowOf(payload.now); const seq = newSeq(state, 'member'); const mid = 'mem-' + seq;
  const member = { id: mid, merchantId, subjectType, subjectId, memberType, name, status: 'pending', purchasePermission: perms.purchasePermission, referralPermission: perms.referralPermission, requestedPermissions: { purchase: perms.purchasePermission, referral: perms.referralPermission }, levelId: null, specialPrices: {}, specialRebateRateBp: null, referrerMemberId: null, pendingReferrerMemberId, createdAt: at, updatedAt: at, statusReason: '' };
  state.members = state.members || []; state.members.push(member);
  audit(state, { actor: payload.actor || payload.requestedBy || subjectId, action: 'member.apply', merchantId, target: mid, detail: { subjectType, subjectId, memberType, name, requestedPermissions: perms, pendingReferrerMemberId }, at });
  return ok({ member: clone(member) });
}
export function reviewApplication(state, merchantId, memberId, payload = {}) {
  const id = trim(merchantId); const g = getMerchant(state, id); if (g.error) return g.error;
  const guard = guardActor(state, id, payload.actor || id); if (guard) return guard;
  const member = findMember(state, id, memberId); if (!member) return fail('CHANNEL_NOT_FOUND', '成员申请不存在或不属于该商家');
  if (member.status !== 'pending') return fail('CHANNEL_MEMBER_STATE', '仅 pending 申请可审核（当前状态：' + member.status + '）');
  const at = nowOf(payload.now); const approve = payload.approve === true;
  if (!approve) {
    member.status = 'terminated'; member.statusReason = trim(payload.reason) || 'rejected'; member.reviewedAt = at; member.reviewedBy = actorLabel(payload.actor || id); member.updatedAt = at;
    audit(state, { actor: payload.actor || id, action: 'member.reject', merchantId: id, target: member.id, detail: { reason: member.statusReason }, at });
    return ok({ member: clone(member), approved: false });
  }
  if (!g.merchant.channelEnabled) return fail('CHANNEL_DISABLED', '商家渠道已停用，不能通过新成员申请');
  let perms = { purchasePermission: member.purchasePermission, referralPermission: member.referralPermission };
  if (payload.permissions !== undefined) perms = normalizePermissions(payload.permissions);
  let level = null;
  if (payload.levelId !== undefined && payload.levelId !== null && payload.levelId !== '') { level = findLevel(state, id, payload.levelId); if (!level) return fail('CHANNEL_LEVEL_NOT_FOUND', '等级不存在或不属于该商家'); if (level.status !== 'active') return fail('CHANNEL_LEVEL_DISABLED', '等级已停用，不能指派'); }
  const referrerId = payload.referrerMemberId !== undefined ? payload.referrerMemberId : (member.pendingReferrerMemberId || null);
  let refValidation = null;
  if (referrerId) { refValidation = validateReferrer(state, id, referrerId, member); if (refValidation.error) return refValidation.error; }
  member.status = 'active'; member.purchasePermission = perms.purchasePermission; member.referralPermission = perms.referralPermission; member.levelId = level ? level.id : null; member.reviewedAt = at; member.reviewedBy = actorLabel(payload.actor || id); member.updatedAt = at; member.statusReason = '';
  audit(state, { actor: payload.actor || id, action: 'member.approve', merchantId: id, target: member.id, detail: { permissions: perms, levelId: member.levelId, referrerMemberId: referrerId || null }, at });
  let referral = null;
  if (referrerId) { const r = createReferralRecord(state, id, refValidation.referrer.id, member.id, payload.actor || id, at, '审核通过并绑定推荐关系'); if (r.error) { member.status = 'pending'; member.levelId = null; return r.error; } referral = r.existing || r.referral; }
  return ok({ member: clone(member), approved: true, referral: referral ? clone(referral) : null });
}
export function setMemberStatus(state, merchantId, memberId, status, options = {}) {
  const id = trim(merchantId); const g = getMerchant(state, id); if (g.error) return g.error;
  const guard = guardActor(state, id, options.actor); if (guard) return guard;
  const member = findMember(state, id, memberId); if (!member) return fail('CHANNEL_NOT_FOUND', '成员不存在或不属于该商家');
  const next = status === 'paused' ? 'paused' : (status === 'terminated' ? 'terminated' : (status === 'active' ? 'active' : ''));
  if (!next) return fail('CHANNEL_INVALID_INPUT', '成员状态只能是 active / paused / terminated');
  if (member.status === 'pending') return fail('CHANNEL_MEMBER_STATE', 'pending 申请请通过审核或拒绝处理');
  if (next === 'active' && !g.merchant.channelEnabled) return fail('CHANNEL_DISABLED', '商家渠道已停用，不能恢复成员');
  if (member.status === next) return ok({ member: clone(member), unchanged: true });
  const at = nowOf(options.now); const prev = member.status; member.status = next; member.statusReason = trim(options.reason) || (next === 'active' ? '' : member.statusReason || ''); member.updatedAt = at;
  audit(state, { actor: options.actor || id, action: next === 'active' ? 'member.resume' : (next === 'paused' ? 'member.pause' : 'member.terminate'), merchantId: id, target: member.id, detail: { from: prev, to: next, reason: member.statusReason || '' }, at });
  return ok({ member: clone(member) });
}
export function updateMemberPermissions(state, merchantId, memberId, payload = {}) {
  const id = trim(merchantId); const g = getMerchant(state, id); if (g.error) return g.error;
  const guard = guardActor(state, id, payload.actor); if (guard) return guard;
  const member = findMember(state, id, memberId); if (!member) return fail('CHANNEL_NOT_FOUND', '成员不存在或不属于该商家');
  if (member.status === 'pending') return fail('CHANNEL_MEMBER_STATE', 'pending 成员请在审核时设置权限');
  if ((payload.purchasePermission === undefined) && (payload.referralPermission === undefined)) return fail('CHANNEL_INVALID_INPUT', '请至少提供 purchasePermission 或 referralPermission');
  const before = { purchasePermission: member.purchasePermission, referralPermission: member.referralPermission };
  if (payload.purchasePermission !== undefined) member.purchasePermission = Boolean(payload.purchasePermission);
  if (payload.referralPermission !== undefined) member.referralPermission = Boolean(payload.referralPermission);
  const at = nowOf(payload.now); member.updatedAt = at;
  audit(state, { actor: payload.actor || id, action: 'member.permissions.update', merchantId: id, target: member.id, detail: { before, after: { purchasePermission: member.purchasePermission, referralPermission: member.referralPermission } }, at });
  return ok({ member: clone(member) });
}
export function setMemberSpecialPrice(state, merchantId, memberId, productId, priceCents, actor) {
  const id = trim(merchantId); const g = getMerchant(state, id); if (g.error) return g.error;
  const guard = guardActor(state, id, actor); if (guard) return guard;
  const member = findMember(state, id, memberId); if (!member) return fail('CHANNEL_NOT_FOUND', '成员不存在或不属于该商家');
  const product = findProduct(state, id, productId); if (!product) return fail('CHANNEL_PRODUCT_NOT_FOUND', '商品不存在或不属于该商家');
  const at = Date.now(); member.specialPrices = member.specialPrices || {};
  if (priceCents === null || priceCents === undefined || priceCents === '' || Number(priceCents) === 0) {
    delete member.specialPrices[product.productId];
    for (const r of state.priceRules || []) { if (r.merchantId === id && r.memberId === member.id && r.productId === product.productId && r.priority === 30 && r.effectiveTo === null) r.effectiveTo = at; }
    member.updatedAt = at;
    audit(state, { actor: actor || id, action: 'member.specialPrice.clear', merchantId: id, target: member.id, detail: { productId: product.productId }, at });
    return ok({ member: clone(member), cleared: true });
  }
  const price = Number(priceCents); if (!isInt(price) || price <= 0) return fail('CHANNEL_INVALID_INPUT', '个人特殊价需为正整数分', { field: 'priceCents' });
  const res = setPriceRule(state, { merchantId: id, productId: product.productId, memberId: member.id, priceCents: price, effectiveFrom: at, effectiveTo: null, actor: actor || id, now: at, priority: 30 });
  // 若已有同一特殊价 active 规则，setPriceRule 会冲突；此时尝试更新已有规则（保持单条有效）
  if (!res.ok && res.error.code === 'CHANNEL_PRICE_RULE_CONFLICT') {
    const existing = (state.priceRules || []).find((r) => r.merchantId === id && r.memberId === member.id && r.productId === product.productId && r.priority === 30 && r.effectiveTo === null);
    if (existing) { existing.priceCents = price; existing.updatedAt = at; existing.updatedBy = actorLabel(actor, id); member.specialPrices[product.productId] = price; member.updatedAt = at; audit(state, { actor: actor || id, action: 'member.specialPrice.update', merchantId: id, target: member.id, detail: { productId: product.productId, priceCents: price, ruleId: existing.id }, at }); return ok({ member: clone(member), rule: clone(existing) }); }
    return res;
  }
  if (!res.ok) return res;
  member.specialPrices[product.productId] = price; member.updatedAt = at;
  return ok({ member: clone(member), rule: res.data.rule });
}
export function setMemberSpecialRebateRate(state, merchantId, memberId, rebateRateBp, actor) {
  const id = trim(merchantId); const g = getMerchant(state, id); if (g.error) return g.error;
  const guard = guardActor(state, id, actor); if (guard) return guard;
  const member = findMember(state, id, memberId); if (!member) return fail('CHANNEL_NOT_FOUND', '成员不存在或不属于该商家');
  const at = Date.now();
  if (rebateRateBp === null || rebateRateBp === undefined || rebateRateBp === '') {
    member.specialRebateRateBp = null; member.updatedAt = at;
    for (const r of state.rebateRules || []) { if (r.merchantId === id && r.memberId === member.id && r.priority === 30 && r.effectiveTo === null) r.effectiveTo = 0; }
    audit(state, { actor: actor || id, action: 'member.specialRebate.clear', merchantId: id, target: member.id, detail: {}, at });
    return ok({ member: clone(member), cleared: true });
  }
  const rate = Number(rebateRateBp); if (!isInt(rate) || rate < 0 || rate > 10000) return fail('CHANNEL_INVALID_INPUT', '个人特殊返点需为 0–10000 整数 bp', { field: 'rebateRateBp' });
  member.specialRebateRateBp = rate; member.updatedAt = at;
  const res = setRebateRule(state, { merchantId: id, memberId: member.id, rebateRateBp: rate, effectiveFrom: 0, effectiveTo: null, actor: actor || id, now: at, priority: 30 });
  if (!res.ok) return res;
  return ok({ member: clone(member), rule: res.data.rule });
}

/* ============================== 推荐关系 / 企业操作员 ============================== */
export function bindReferral(state, merchantId, referredMemberId, referrerMemberId, payload = {}) {
  const id = trim(merchantId); const g = getMerchant(state, id); if (g.error) return g.error;
  const guard = guardActor(state, id, payload.actor || id); if (guard) return guard;
  if (payload.referrerMemberId && payload.referredMemberId) { const tmp = referrerMemberId; referrerMemberId = referredMemberId; referredMemberId = tmp; }
  const referred = findMember(state, id, referredMemberId); if (!referred) return fail('CHANNEL_NOT_FOUND', '被推荐成员不存在或不属于该商家');
  if (referred.status === 'pending') return fail('CHANNEL_MEMBER_STATE', 'pending 成员请在申请或审核时指定推荐人');
  const v = validateReferrer(state, id, referrerMemberId, referred); if (v.error) return v.error;
  const at = nowOf(payload.now);
  // 幂等：同一被推荐人已有同推荐人的 active 关系 → 返回已有；不同推荐人 → REFERRAL_ALREADY_BOUND
  const r = createReferralRecord(state, id, v.referrer.id, referred.id, payload.actor || id, at, payload.reason || '商家绑定推荐关系');
  if (r.error) return r.error;
  if (r.existing) return ok({ referral: clone(r.existing), idempotent: true });
  return ok({ referral: clone(r.referral) });
}
export function terminateReferral(state, merchantId, referralId, payload = {}) {
  const id = trim(merchantId); const g = getMerchant(state, id); if (g.error) return g.error;
  const guard = guardActor(state, id, payload.actor || id); if (guard) return guard;
  const rec = (state.referrals || []).find((r) => r.id === String(referralId || '') && r.merchantId === id);
  if (!rec) return fail('REFERRAL_NOT_FOUND', '推荐关系不存在或不属于该商家');
  if (rec.status === 'terminated') return ok({ referral: clone(rec), idempotent: true });
  const reason = trim(payload.reason); if (!reason) return fail('CHANNEL_INVALID_INPUT', '解除推荐关系必须填写原因', { field: 'reason' });
  const at = nowOf(payload.now); rec.status = 'terminated'; rec.effectiveTo = at; rec.terminationReason = reason; rec.updatedBy = actorLabel(payload.actor || id); rec.updatedAt = at;
  rec.history = Array.isArray(rec.history) ? rec.history : []; rec.history.push({ at, action: 'terminated', by: actorLabel(payload.actor || id), detail: reason });
  const referred = findMember(state, id, rec.referredMemberId); if (referred && referred.referrerMemberId === rec.referrerMemberId) referred.referrerMemberId = null;
  audit(state, { actor: payload.actor || id, action: 'referral.terminate', merchantId: id, target: rec.id, detail: { reason, referrerMemberId: rec.referrerMemberId, referredMemberId: rec.referredMemberId }, at });
  return ok({ referral: clone(rec) });
}
export function rebindReferral(state, merchantId, referredMemberId, newReferrerMemberId, payload = {}) {
  const id = trim(merchantId); const g = getMerchant(state, id); if (g.error) return g.error;
  const guard = guardActor(state, id, payload.actor || id); if (guard) return guard;
  const referred = findMember(state, id, referredMemberId); if (!referred) return fail('CHANNEL_NOT_FOUND', '被推荐成员不存在或不属于该商家');
  const newRef = payload.newReferrerMemberId || newReferrerMemberId;
  const v = validateReferrer(state, id, newRef, referred); if (v.error) return v.error;
  const old = (state.referrals || []).filter((r) => r.merchantId === id && r.referredMemberId === referred.id && r.status === 'active');
  if (old.length === 1 && old[0].referrerMemberId === v.referrer.id) return ok({ referral: clone(old[0]), idempotent: true, terminated: [] });
  const at = nowOf(payload.now); const reason = trim(payload.reason) || '改绑推荐人'; const terminated = [];
  for (const rec of old) { rec.status = 'terminated'; rec.effectiveTo = at; rec.terminationReason = reason; rec.updatedBy = actorLabel(payload.actor || id); rec.updatedAt = at; rec.history = Array.isArray(rec.history) ? rec.history : []; rec.history.push({ at, action: 'terminated-for-rebind', by: actorLabel(payload.actor || id), detail: reason }); terminated.push(clone(rec)); audit(state, { actor: payload.actor || id, action: 'referral.terminate', merchantId: id, target: rec.id, detail: { reason, forRebind: true }, at }); }
  referred.referrerMemberId = null;
  const r = createReferralRecord(state, id, v.referrer.id, referred.id, payload.actor || id, at, reason);
  if (r.error) return r.error;
  return ok({ referral: clone(r.referral), terminated });
}
export function grantOperator(state, merchantId, memberId, operatorUserId, permissionScope, actor) {
  const id = trim(merchantId); const g = getMerchant(state, id); if (g.error) return g.error;
  const guard = guardActor(state, id, actor || id); if (guard) return guard;
  const member = findMember(state, id, memberId); if (!member) return fail('CHANNEL_NOT_FOUND', '成员不存在或不属于该商家');
  if (member.memberType !== 'enterprise' && member.subjectType !== 'enterprise') return fail('CHANNEL_OPERATOR_NOT_ENTERPRISE', '仅企业成员可授权操作员');
  const opUser = trim(operatorUserId); if (!opUser) return fail('CHANNEL_INVALID_INPUT', '缺少 operatorUserId', { field: 'operatorUserId' });
  if (opUser === member.subjectId || opUser === member.id) return fail('CHANNEL_INVALID_INPUT', '操作员不能与成员主体相同');
  const scope = Array.isArray(permissionScope) ? Array.from(new Set(permissionScope.filter((x) => x === 'purchase' || x === 'referral'))) : [];
  if (!scope.length) return fail('CHANNEL_INVALID_INPUT', 'permissionScope 至少包含 purchase 或 referral');
  state.operators = state.operators || [];
  const dup = state.operators.find((o) => o.merchantId === id && o.memberId === member.id && o.operatorUserId === opUser && o.status === 'active');
  if (dup) { if (scope.every((s) => dup.permissionScope.includes(s)) && scope.length === dup.permissionScope.length) return ok({ operator: clone(dup), idempotent: true }); return fail('CHANNEL_OPERATOR_DUPLICATE', '该操作员已有效授权；请先撤销或修改现有授权'); }
  const at = Date.now(); const seq = newSeq(state, 'operator'); const rec = { id: 'op-' + id.replace(/^m-/, '') + '-' + seq, merchantId: id, memberId: member.id, operatorUserId: opUser, permissionScope: scope, status: 'active', grantedAt: at, revokedAt: null, grantedBy: actorLabel(actor || id) };
  state.operators.push(rec);
  audit(state, { actor: actor || id, action: 'operator.grant', merchantId: id, target: rec.id, detail: { memberId: member.id, operatorUserId: opUser, permissionScope: scope }, at });
  return ok({ operator: clone(rec) });
}
export function revokeOperator(state, merchantId, operatorId, payload = {}) {
  const actor = payload && typeof payload === 'object' ? payload.actor : payload;
  let id = trim(merchantId); let opId = trim(operatorId || (payload && typeof payload === 'object' ? payload.operatorId : ''));
  const g = getMerchant(state, id); if (g.error) return g.error;
  const guard = guardActor(state, id, actor || id); if (guard) return guard;
  const rec = (state.operators || []).find((o) => o.id === opId && o.merchantId === id);
  if (!rec) return fail('CHANNEL_OPERATOR_NOT_FOUND', '操作员授权不存在或不属于该商家');
  if (rec.status === 'revoked') return ok({ operator: clone(rec), idempotent: true });
  const at = Date.now(); rec.status = 'revoked'; rec.revokedAt = at; rec.revokedBy = actorLabel(actor || id); rec.updatedAt = at;
  audit(state, { actor: actor || id, action: 'operator.revoke', merchantId: id, target: rec.id, detail: { memberId: rec.memberId, operatorUserId: rec.operatorUserId, scope: rec.permissionScope }, at });
  return ok({ operator: clone(rec) });
}

/* ============================== 价格 / 返点解析（只读） ============================== */
function taxConfigOf(merchant, product) {
  const d = (merchant && merchant.taxDefaults) || {};
  const pd = product || {};
  const basis = pd.taxBasis !== undefined && pd.taxBasis !== null && pd.taxBasis !== '' ? pd.taxBasis : (d.priceBasis !== undefined ? d.priceBasis : d.taxBasis);
  if (['tax-included', 'tax-excluded'].indexOf(basis) < 0) return { error: fail('CHANNEL_TAX_INVALID', '商品/商家税务口径非法：只能 tax-included 或 tax-excluded') };
  const out = { taxBasis: basis };
  for (const k of ['nominalRateBp', 'actualRateBp', 'conversionRateBp']) {
    const raw = pd[k] !== undefined && pd[k] !== null && pd[k] !== '' ? pd[k] : d[k];
    const n = Number(raw);
    if (!isInt(n) || n < 0 || n > 100000) return { error: fail('CHANNEL_TAX_INVALID', '税务参数 ' + k + ' 非法（需非负整数 bp；商品缺省继承商家）') };
    out[k] = n;
  }
  return { config: out };
}
/** 单行税务计算（正整数分；名义/实际/换算率彼此独立，不做税法推断） */
export function computeLineTax(netGrossCents, cfg = {}) {
  const net = Number(netGrossCents) || 0;
  const basis = cfg.taxBasis === 'tax-excluded' ? 'tax-excluded' : 'tax-included';
  const nominalRateBp = Number(cfg.nominalRateBp) || 0; const actualRateBp = Number(cfg.actualRateBp) || 0; const conversionRateBp = Number(cfg.conversionRateBp) || 0;
  if (basis === 'tax-included') {
    const excludedCents = Math.round(net * 10000 / (10000 + conversionRateBp));
    const taxCents = net - excludedCents;
    return { taxBasis: basis, nominalRateBp, actualRateBp, conversionRateBp, excludedCents, taxCents, grossIncludedCents: net };
  }
  const excludedCents = net; const taxCents = Math.round(excludedCents * actualRateBp / 10000);
  return { taxBasis: basis, nominalRateBp, actualRateBp, conversionRateBp, excludedCents, taxCents, grossIncludedCents: excludedCents + taxCents };
}
/** 订单级优惠按行净额比例分摊：最大余数法；余数相同按行顺序；返回每行分摊额（整数分） */
export function allocateOrderDiscount(lines, orderDiscountCents) {
  const total = Number(orderDiscountCents) || 0;
  if (!isInt(total) || total < 0) return fail('CHANNEL_INVALID_INPUT', 'orderDiscountCents 需为非负整数分', { field: 'orderDiscountCents' });
  const bases = (Array.isArray(lines) ? lines : []).map((l) => Number(l && (l.netBeforeOrderDiscount !== undefined ? l.netBeforeOrderDiscount : (l.baseCents !== undefined ? l.baseCents : (l.grossCents || 0)))));
  if (bases.some((b) => !isInt(b) || b < 0)) return fail('CHANNEL_ORDER_INVALID', '行净额非法');
  const totalBase = bases.reduce((a, b) => a + b, 0);
  if (!total) return ok(bases.map(() => 0));
  if (total > totalBase) return fail('CHANNEL_ORDER_INVALID', '订单级优惠（' + total + ' 分）不能超过商品行净额合计（' + totalBase + ' 分）', { field: 'orderDiscountCents' });
  if (totalBase <= 0) return fail('CHANNEL_ORDER_INVALID', '商品行净额合计为 0，无法分摊订单级优惠');
  const floors = []; const rems = []; let sum = 0;
  bases.forEach((b, i) => { const num = total * b; const fl = Math.floor(num / totalBase); floors.push(fl); rems.push({ i, rem: num - fl * totalBase }); sum += fl; });
  let left = total - sum;
  rems.slice().sort((a, b) => (b.rem - a.rem) || (a.i - b.i)).forEach((x) => { if (left > 0) { floors[x.i] += 1; left -= 1; } });
  return ok(floors);
}
export function resolvePurchasePrice(state, merchantId, productId, memberId, atMs) {
  const g = getMerchant(state, merchantId); if (g.error) return g.error;
  if (!g.merchant.channelEnabled) return fail('CHANNEL_DISABLED', '商家渠道已停用，不能进行渠道采购');
  const member = findMember(state, merchantId, memberId); if (!member) return fail('CHANNEL_NOT_FOUND', '成员不存在或不属于该商家');
  if (member.status !== 'active') return fail('CHANNEL_MEMBER_INACTIVE', '成员当前状态为 ' + member.status + '，不能按渠道价采购');
  if (!member.purchasePermission) return fail('CHANNEL_PERMISSION_DENIED', '成员未开通采购权限');
  const product = findProduct(state, merchantId, productId); if (!product) return fail('CHANNEL_PRODUCT_NOT_FOUND', '商品不存在或不属于该商家');
  const at = atMs === undefined || atMs === null ? Date.now() : Number(atMs);
  const level = member.levelId ? levelActive(state, merchantId, member.levelId) : null;
  const candidates = (state.priceRules || []).filter((r) => r.merchantId === merchantId && r.productId === product.productId && inWindow(r, at) && (
    (r.memberId && r.memberId === member.id && r.priority === 30) ||
    (r.levelId && level && r.levelId === level.id && !r.memberId && r.priority === 20) ||
    (!r.memberId && !r.levelId && r.priority === 10)
  ));
  candidates.sort((a, b) => (b.priority - a.priority) || ((b.effectiveFrom || 0) - (a.effectiveFrom || 0)) || ((b.createdAt || 0) - (a.createdAt || 0)));
  if (!candidates.length) return fail('CHANNEL_PRICE_NOT_FOUND', '该商品暂无对当前成员生效的渠道采购价（个人特殊/等级/商家默认均无有效规则）');
  const rule = candidates[0]; const source = rule.priority === 30 ? 'special' : (rule.priority === 20 ? 'level' : 'merchant-default');
  return ok({ merchantId, productId: product.productId, memberId: member.id, priceCents: rule.priceCents, source, ruleId: rule.id, priority: rule.priority, atMs: at, retailPriceCents: product.retailPriceCents });
}
export function resolveRebateRate(state, merchantId, memberId, atMs) {
  const g = getMerchant(state, merchantId); if (g.error) return g.error;
  if (!g.merchant.channelEnabled) return fail('CHANNEL_DISABLED', '商家渠道已停用');
  const member = findMember(state, merchantId, memberId); if (!member) return fail('CHANNEL_NOT_FOUND', '推荐人不存在或不属于该商家');
  if (member.status !== 'active') return fail('CHANNEL_REFERRAL_FORBIDDEN', '推荐人须为 active 状态（当前：' + member.status + '）');
  if (!member.referralPermission) return fail('CHANNEL_REFERRAL_FORBIDDEN', '推荐人未开通推荐权限');
  const at = atMs === undefined || atMs === null ? Date.now() : Number(atMs);
  const level = member.levelId ? levelActive(state, merchantId, member.levelId) : null;
  const candidates = (state.rebateRules || []).filter((r) => r.merchantId === merchantId && inWindow(r, at) && (
    (r.memberId && r.memberId === member.id && r.priority === 30) ||
    (r.levelId && level && r.levelId === level.id && !r.memberId && r.priority === 20) ||
    (!r.memberId && !r.levelId && r.priority === 10)
  ));
  candidates.sort((a, b) => (b.priority - a.priority) || ((b.ruleVersion || 0) - (a.ruleVersion || 0)));
  if (!candidates.length) return ok({ merchantId, memberId: member.id, rateBp: 0, source: 'none', ruleId: null, ruleVersion: null, priority: 0, atMs: at });
  const rule = candidates[0]; const source = rule.priority === 30 ? 'special' : (rule.priority === 20 ? 'level' : 'merchant-default');
  return ok({ merchantId, memberId: member.id, rateBp: rule.rebateRateBp, source, ruleId: rule.id, ruleVersion: rule.ruleVersion, priority: rule.priority, atMs: at });
}
function validatePurchaseOperator(state, merchantId, member, operatorUserId) {
  const isEnterprise = member.memberType === 'enterprise' || member.subjectType === 'enterprise';
  if (!isEnterprise) return ok(null);
  if (!trim(operatorUserId)) return fail('CHANNEL_OPERATOR_REQUIRED', '企业成员采购必须指定有效操作员（operatorUserId）');
  const op = (state.operators || []).find((o) => o.merchantId === merchantId && o.memberId === member.id && o.operatorUserId === trim(operatorUserId) && o.status === 'active');
  if (!op) return fail('CHANNEL_OPERATOR_REQUIRED', '企业成员采购必须由有效授权操作员发起（操作员不存在、不属于该企业或已撤销）');
  if (!Array.isArray(op.permissionScope) || op.permissionScope.indexOf('purchase') < 0) return fail('CHANNEL_OPERATOR_FORBIDDEN', '该操作员未被授权采购权限');
  return ok(op);
}

/* ============================== 渠道采购单 / 支付 / 取消 ============================== */
export function createChannelOrder(state, payload = {}) {
  const merchantId = trim(payload.merchantId); const g = getMerchant(state, merchantId); if (g.error) return g.error;
  const guard = guardActor(state, merchantId, payload.actor); if (guard) return guard;
  if (!g.merchant.channelEnabled) return fail('CHANNEL_DISABLED', '商家渠道已停用，不能创建渠道采购单');
  const member = findMember(state, merchantId, payload.memberId); if (!member) return fail('CHANNEL_NOT_FOUND', '成员不存在或不属于该商家');
  if (member.status !== 'active') return fail('CHANNEL_MEMBER_INACTIVE', '成员当前状态为 ' + member.status + '，不能采购');
  if (!member.purchasePermission) return fail('CHANNEL_PERMISSION_DENIED', '成员未开通采购权限');
  const operatorCheck = validatePurchaseOperator(state, merchantId, member, payload.operatorUserId); if (!operatorCheck.ok) return operatorCheck;
  const operator = operatorCheck.data;
  const rawItems = Array.isArray(payload.items) ? payload.items : [];
  if (!rawItems.length) return fail('CHANNEL_ORDER_INVALID', '采购单至少需要 1 个商品行');
  const at = nowOf(payload.now || payload.atMs);
  const temps = [];
  for (let i = 0; i < rawItems.length; i += 1) {
    const it = rawItems[i] || {};
    const product = findProduct(state, merchantId, it.productId); if (!product) return fail('CHANNEL_PRODUCT_NOT_FOUND', '商品不存在或不属于该商家：' + String(it.productId || ''));
    const qty = Number(it.qty); if (!isInt(qty) || qty < 1 || qty > 999999) return fail('CHANNEL_ORDER_INVALID', '第 ' + (i + 1) + ' 行数量需为 1–999999 的整数', { field: 'items[' + i + '].qty' });
    const price = resolvePurchasePrice(state, merchantId, product.productId, member.id, at); if (!price.ok) return price;
    const grossCents = price.data.priceCents * qty;
    const lineDiscount = it.discountCents === undefined || it.discountCents === null || it.discountCents === '' ? 0 : Number(it.discountCents);
    if (!isInt(lineDiscount) || lineDiscount < 0) return fail('CHANNEL_ORDER_INVALID', '第 ' + (i + 1) + ' 行优惠需为非负整数分', { field: 'items[' + i + '].discountCents' });
    if (lineDiscount > grossCents) return fail('CHANNEL_ORDER_INVALID', '第 ' + (i + 1) + ' 行优惠不能超过行原价（' + grossCents + ' 分）');
    const taxCfg = taxConfigOf(g.merchant, product); if (taxCfg.error) return taxCfg.error;
    temps.push({ lineId: 'L' + (i + 1), product, qty, price: price.data, grossCents, lineDiscount, netBeforeOrderDiscount: grossCents - lineDiscount, taxCfg: taxCfg.config });
  }
  const orderDiscountCents = payload.orderDiscountCents === undefined || payload.orderDiscountCents === null || payload.orderDiscountCents === '' ? 0 : Number(payload.orderDiscountCents);
  const allocRes = allocateOrderDiscount(temps.map((t) => ({ netBeforeOrderDiscount: t.netBeforeOrderDiscount })), orderDiscountCents); if (!allocRes.ok) return allocRes;
  const allocations = allocRes.data;
  // 推荐快照：仅 active 直接推荐关系 + 推荐人 active + referralPermission + 其自身有效返点规则（不是被推荐人）
  let referral = (state.referrals || []).find((r) => r.merchantId === merchantId && r.referredMemberId === member.id && r.status === 'active' && inWindow({ effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo }, at)) || null;
  let referrer = referral ? findMember(state, merchantId, referral.referrerMemberId) : null;
  let rebateSnap = { rateBp: 0, source: 'none', ruleId: null, ruleVersion: null, priority: 0 };
  if (referral && referrer && referrer.status === 'active' && referrer.referralPermission) {
    const rr = resolveRebateRate(state, merchantId, referrer.id, at);
    if (rr.ok && rr.data.rateBp > 0) rebateSnap = { rateBp: rr.data.rateBp, source: rr.data.source, ruleId: rr.data.ruleId, ruleVersion: rr.data.ruleVersion, priority: rr.data.priority };
  }
  const items = temps.map((t, i) => {
    const discountCents = t.lineDiscount + allocations[i]; const netGrossCents = t.grossCents - discountCents;
    if (netGrossCents < 0) return null;
    const tax = computeLineTax(netGrossCents, t.taxCfg);
    const useRebate = Boolean(referral && rebateSnap.rateBp > 0);
    const rebateBaseCents = tax.excludedCents; const rebateAmountCents = useRebate ? Math.round(rebateBaseCents * rebateSnap.rateBp / 10000) : 0;
    return {
      lineId: t.lineId, productId: t.product.productId, name: t.product.name, qty: t.qty,
      retailUnitPriceCents: t.product.retailPriceCents, channelUnitPriceCents: t.price.priceCents, priceSource: t.price.source, priceRuleId: t.price.ruleId,
      grossCents: t.grossCents, discountCents, lineDiscountCents: t.lineDiscount, orderDiscountAllocCents: allocations[i], netGrossCents,
      taxBasis: tax.taxBasis, nominalRateBp: tax.nominalRateBp, actualRateBp: tax.actualRateBp, conversionRateBp: tax.conversionRateBp, excludedCents: tax.excludedCents, taxCents: tax.taxCents, grossIncludedCents: tax.grossIncludedCents,
      referrerMemberId: useRebate ? referrer.id : null, referralId: useRebate ? referral.id : null,
      rebateRateBp: useRebate ? rebateSnap.rateBp : 0, rebateSource: useRebate ? rebateSnap.source : 'none', rebateRuleId: useRebate ? rebateSnap.ruleId : null, rebateRuleVersion: useRebate ? rebateSnap.ruleVersion : null, rebateRulePriority: useRebate ? rebateSnap.priority : 0,
      rebateRuleSnapshot: useRebate ? { ruleId: rebateSnap.ruleId, ruleVersion: rebateSnap.ruleVersion, rateBp: rebateSnap.rateBp, priority: rebateSnap.priority, source: rebateSnap.source, referralId: referral.id, referrerMemberId: referrer.id } : null,
      rebateBaseCents, rebateAmountCents, refundedGrossCents: 0, refundedNetGrossCents: 0, refundedQty: 0, refundedExcludedCents: 0, refundedTaxCents: 0, reversedRebateCents: 0,
    };
  });
  if (items.some((x) => !x)) return fail('CHANNEL_ORDER_INVALID', '订单行净额非法');
  const seq = newSeq(state, 'order'); const orderId = 'ord-' + seq;
  const order = {
    id: orderId, merchantId, memberId: member.id, operatorUserId: operator ? operator.operatorUserId : null, buyerSubjectId: member.subjectId, status: 'pending-payment',
    createdAt: at, updatedAt: at, paidAt: null, paymentRef: null, cancelledAt: null, items,
    subtotalGrossCents: items.reduce((s, x) => s + x.grossCents, 0), discountTotalCents: items.reduce((s, x) => s + x.discountCents, 0),
    excludedTotalCents: items.reduce((s, x) => s + x.excludedCents, 0), taxCents: items.reduce((s, x) => s + x.taxCents, 0), totalGrossCents: items.reduce((s, x) => s + x.grossIncludedCents, 0),
    refundedNetGrossCents: 0, reversedRebateCents: 0,
  };
  state.orders = state.orders || []; state.orders.push(order);
  audit(state, { actor: payload.actor || member.id, action: 'order.create', merchantId, target: orderId, detail: { memberId: member.id, operatorUserId: order.operatorUserId, items: items.map((x) => ({ lineId: x.lineId, productId: x.productId, qty: x.qty, channelUnitPriceCents: x.channelUnitPriceCents, priceSource: x.priceSource, rebateRateBp: x.rebateRateBp, rebateSource: x.rebateSource })), totalGrossCents: order.totalGrossCents, orderDiscountCents: Number(orderDiscountCents) || 0 }, at });
  return ok({ order: clone(order) });
}
export function payOrder(state, orderId, payload = {}) {
  const order = findOrder(state, orderId); if (!order) return fail('CHANNEL_ORDER_NOT_FOUND', '渠道采购单不存在');
  if (payload.merchantId && payload.merchantId !== order.merchantId) return fail('CHANNEL_FORBIDDEN', '跨商家访问采购单被拒绝');
  const guard = guardActor(state, order.merchantId, payload.actor); if (guard) return guard;
  const existingRebates = () => (state.rebates || []).filter((r) => r.merchantId === order.merchantId && r.orderId === order.id && r.type === 'referral-l1').map(clone);
  if (['paid', 'partially-refunded', 'refunded'].indexOf(order.status) >= 0) return ok({ already: true, order: clone(order), rebates: existingRebates(), paymentRef: order.paymentRef || null, samePaymentRef: !payload.paymentRef || payload.paymentRef === order.paymentRef });
  if (order.status !== 'pending-payment') return fail('CHANNEL_ORDER_STATE', '仅待支付采购单可支付（当前状态：' + order.status + '）');
  const paymentRef = trim(payload.paymentRef); if (!paymentRef) return fail('CHANNEL_INVALID_INPUT', '支付需提供 paymentRef（演示支付流水号）', { field: 'paymentRef' });
  const at = nowOf(payload.now); order.status = 'paid'; order.paidAt = at; order.updatedAt = at; order.paymentRef = paymentRef;
  state.rebates = state.rebates || [];
  const created = [];
  for (const line of order.items) {
    if (!line.referrerMemberId || !(line.rebateRateBp > 0) || !(line.rebateAmountCents > 0)) continue;
    const idempotencyKey = order.id + ':' + line.lineId + ':' + line.referrerMemberId + ':referral-l1';
    if (state.rebates.some((r) => r.idempotencyKey === idempotencyKey)) continue;
    const id = 'rb-' + newSeq(state, 'rebate');
    const rec = {
      id, merchantId: order.merchantId, orderId: order.id, orderItemId: line.lineId, type: 'referral-l1', idempotencyKey,
      referrerMemberId: line.referrerMemberId, referredMemberId: order.memberId, baseCents: line.rebateBaseCents, rateBp: line.rebateRateBp, amountCents: line.rebateAmountCents, status: 'pending-confirm',
      taxSnapshot: { taxBasis: line.taxBasis, nominalRateBp: line.nominalRateBp, actualRateBp: line.actualRateBp, conversionRateBp: line.conversionRateBp, excludedCents: line.excludedCents, taxCents: line.taxCents, grossIncludedCents: line.grossIncludedCents, netGrossCents: line.netGrossCents },
      priceSnapshot: { channelUnitPriceCents: line.channelUnitPriceCents, priceSource: line.priceSource, priceRuleId: line.priceRuleId, grossCents: line.grossCents, discountCents: line.discountCents, netGrossCents: line.netGrossCents },
      ruleSnapshot: { ruleId: line.rebateRuleId, ruleVersion: line.rebateRuleVersion, rateBp: line.rebateRateBp, priority: line.rebateRulePriority, source: line.rebateSource, referralId: line.referralId, referrerMemberId: line.referrerMemberId },
      settlementBatchId: null, reversalOfId: null, reversalOfRefundId: null, reversalOfEntryId: null, reversedCents: 0, recoveryReceivable: false, settlementStatus: null,
      createdAt: at, updatedAt: at, settledAt: null, reason: '', originalStatusAtReversal: null,
    };
    rec.reversalOfEntryId = id;
    state.rebates.push(rec); created.push(clone(rec));
    audit(state, { actor: payload.actor || order.memberId, action: 'rebate.generate', merchantId: order.merchantId, target: id, detail: { orderId: order.id, lineId: line.lineId, referrerMemberId: rec.referrerMemberId, baseCents: rec.baseCents, rateBp: rec.rateBp, amountCents: rec.amountCents, ruleVersion: line.rebateRuleVersion }, at });
  }
  audit(state, { actor: payload.actor || order.memberId, action: 'order.pay', merchantId: order.merchantId, target: order.id, detail: { paymentRef, rebates: created.map((r) => r.id), totalPaidCents: order.totalGrossCents }, at });
  return ok({ already: false, order: clone(order), rebates: created });
}
export function cancelOrder(state, orderId, payload = {}) {
  const order = findOrder(state, orderId); if (!order) return fail('CHANNEL_ORDER_NOT_FOUND', '渠道采购单不存在');
  if (payload.merchantId && payload.merchantId !== order.merchantId) return fail('CHANNEL_FORBIDDEN', '跨商家访问采购单被拒绝');
  const guard = guardActor(state, order.merchantId, payload.actor); if (guard) return guard;
  if (order.status === 'cancelled') return ok({ order: clone(order), already: true });
  if (order.status !== 'pending-payment') return fail('CHANNEL_ORDER_STATE', '仅未支付采购单可取消（当前状态：' + order.status + '）');
  const at = nowOf(payload.now); order.status = 'cancelled'; order.cancelledAt = at; order.updatedAt = at;
  audit(state, { actor: payload.actor || order.memberId, action: 'order.cancel', merchantId: order.merchantId, target: order.id, detail: { reason: trim(payload.reason) || '' }, at });
  return ok({ order: clone(order), already: false });
}

/* ============================== 返点状态流转 / 批量结算 ============================== */
function actorGuardRebate(state, rebate, payload) {
  if (payload.merchantId && payload.merchantId !== rebate.merchantId) return fail('CHANNEL_FORBIDDEN', '跨商家访问返点流水被拒绝');
  return guardActor(state, rebate.merchantId, payload.actor);
}
export function confirmRebate(state, rebateId, payload = {}) {
  const rb = findRebate(state, rebateId); if (!rb) return fail('CHANNEL_REBATE_NOT_FOUND', '返点流水不存在');
  const guard = actorGuardRebate(state, rb, payload); if (guard) return guard;
  if (rb.type !== 'referral-l1' || rb.status !== 'pending-confirm') return fail('CHANNEL_REBATE_STATE', '仅待确认的 referral-l1 返点可确认（当前：' + rb.type + '/' + rb.status + '）');
  const at = nowOf(payload.now); rb.status = 'pending-settle'; rb.updatedAt = at; rb.confirmedAt = at; rb.confirmedBy = actorLabel(payload.actor, rb.merchantId);
  audit(state, { actor: payload.actor || rb.merchantId, action: 'rebate.confirm', merchantId: rb.merchantId, target: rb.id, detail: { amountCents: rb.amountCents, referrerMemberId: rb.referrerMemberId }, at });
  return ok({ rebate: clone(rb) });
}
export function settleRebate(state, rebateId, payload = {}) {
  const rb = findRebate(state, rebateId); if (!rb) return fail('CHANNEL_REBATE_NOT_FOUND', '返点流水不存在');
  const guard = actorGuardRebate(state, rb, payload); if (guard) return guard;
  if (rb.type !== 'referral-l1' || rb.status !== 'pending-settle') return fail('CHANNEL_REBATE_STATE', '仅待结算返点可结算（当前：' + rb.type + '/' + rb.status + '）');
  const at = nowOf(payload.now); const batchId = trim(payload.batchId) || ('BATCH-' + new Date(at).toISOString().slice(0, 10));
  rb.status = 'settled'; rb.settlementBatchId = batchId; rb.settledAt = at; rb.updatedAt = at; rb.settledBy = actorLabel(payload.actor, rb.merchantId);
  audit(state, { actor: payload.actor || rb.merchantId, action: 'rebate.settle', merchantId: rb.merchantId, target: rb.id, detail: { amountCents: rb.amountCents, batchId, referrerMemberId: rb.referrerMemberId }, at });
  return ok({ rebate: clone(rb), batchId });
}
export function settleRebates(state, merchantId, rebateIds, payload = {}) {
  let mid = merchantId; let ids = rebateIds; let opts = payload;
  if (merchantId && typeof merchantId === 'object') { opts = merchantId; mid = opts.merchantId; ids = opts.rebateIds || opts.ids; }
  else if (rebateIds && typeof rebateIds === 'object' && !Array.isArray(rebateIds)) { opts = rebateIds; ids = opts.rebateIds || opts.ids; }
  mid = trim(mid);
  const g = getMerchant(state, mid); if (g.error) return g.error;
  const guard = guardActor(state, mid, opts.actor || mid); if (guard) return guard;
  let targets;
  if (Array.isArray(ids)) { targets = []; for (const id of ids) { const rb = findRebate(state, id); if (!rb || rb.merchantId !== mid) return fail('CHANNEL_REBATE_NOT_FOUND', '返点流水不存在或不属于该商家：' + id); if (rb.type !== 'referral-l1' || rb.status !== 'pending-settle') return fail('CHANNEL_REBATE_STATE', '返点 ' + id + ' 当前不可结算（' + rb.type + '/' + rb.status + '）'); targets.push(rb); } }
  else targets = (state.rebates || []).filter((r) => r.merchantId === mid && r.type === 'referral-l1' && r.status === 'pending-settle');
  const at = nowOf(opts.now); const batchId = trim(opts.batchId) || ('BATCH-' + new Date(at).toISOString().slice(0, 10)); const settled = [];
  for (const rb of targets) { rb.status = 'settled'; rb.settlementBatchId = batchId; rb.settledAt = at; rb.updatedAt = at; rb.settledBy = actorLabel(opts.actor || mid); settled.push(clone(rb)); audit(state, { actor: opts.actor || mid, action: 'rebate.settle', merchantId: mid, target: rb.id, detail: { amountCents: rb.amountCents, batchId, referrerMemberId: rb.referrerMemberId, batch: true }, at }); }
  return ok({ settled, batchId, count: settled.length });
}

/* ============================== 退款 / 返点冲正（按原订单快照） ============================== */
export function refundOrder(state, orderId, payload = {}) {
  const order = findOrder(state, orderId); if (!order) return fail('CHANNEL_ORDER_NOT_FOUND', '渠道采购单不存在');
  if (payload.merchantId && payload.merchantId !== order.merchantId) return fail('CHANNEL_FORBIDDEN', '跨商家退款被拒绝');
  const guard = guardActor(state, order.merchantId, payload.actor); if (guard) return guard;
  const refundId = trim(payload.refundId); if (!refundId) return fail('CHANNEL_INVALID_INPUT', '退款需提供 refundId（幂等键）', { field: 'refundId' });
  state.refunds = state.refunds || [];
  const existing = state.refunds.find((r) => r.merchantId === order.merchantId && r.refundId === refundId);
  if (existing) {
    if (existing.orderId !== order.id) return fail('CHANNEL_REFUND_INVALID', '退款幂等键 refundId 已用于其他订单');
    const revs = (state.rebates || []).filter((r) => r.merchantId === order.merchantId && r.reversalOfRefundId === refundId && r.type === 'reversal').map(clone);
    return ok({ already: true, refund: clone(existing), reversals: revs, orderStatus: order.status });
  }
  if (order.status !== 'paid' && order.status !== 'partially-refunded') return fail('CHANNEL_ORDER_STATE', '仅已支付/部分退款订单可退款（当前状态：' + order.status + '）');
  const type = payload.type === 'full' ? 'full' : (payload.type === 'partial' ? 'partial' : '');
  if (!type) return fail('CHANNEL_INVALID_INPUT', '退款类型只能是 full 或 partial');
  const reason = trim(payload.reason) || '';
  const at = nowOf(payload.now);
  const reqLines = type === 'full' ? order.items.filter((l) => (l.netGrossCents - (l.refundedNetGrossCents || 0)) > 0 || (l.qty - (l.refundedQty || 0)) > 0).map((l) => ({ lineId: l.lineId })) : (Array.isArray(payload.lines) ? payload.lines : []);
  if (!reqLines.length) return fail('CHANNEL_REFUND_INVALID', '退款至少需要指定 1 个订单行');
  if (type === 'partial') { const seen = new Set(); for (const r of reqLines) { if (!r || !r.lineId) return fail('CHANNEL_REFUND_INVALID', '退款行需包含 lineId'); if (seen.has(r.lineId)) return fail('CHANNEL_REFUND_INVALID', '同一退款请求不能重复指定同一订单行：' + r.lineId); seen.add(r.lineId); } }
  const plans = [];
  for (const req of reqLines) {
    const line = order.items.find((l) => l.lineId === req.lineId); if (!line) return fail('CHANNEL_REFUND_INVALID', '退款订单行不存在：' + String(req.lineId || ''));
    const prevNet = line.refundedNetGrossCents || 0; const remainingNet = line.netGrossCents - prevNet; const prevQty = line.refundedQty || 0; const remainingQty = line.qty - prevQty;
    if (remainingNet <= 0) { if (type === 'full') continue; return fail('CHANNEL_REFUND_EXCEEDS', '订单行 ' + line.lineId + ' 已无可退金额'); }
    let refundNet; let qtyRefund;
    if (type === 'full') { refundNet = remainingNet; qtyRefund = Math.max(0, remainingQty); }
    else {
      const hasQty = req.qty !== undefined && req.qty !== null && req.qty !== ''; const hasGross = req.grossCents !== undefined && req.grossCents !== null && req.grossCents !== '';
      if (!hasQty && !hasGross) return fail('CHANNEL_REFUND_INVALID', '部分退款行 ' + line.lineId + ' 需提供 qty 或 grossCents');
      const qtyVal = hasQty ? Number(req.qty) : null; const grossVal = hasGross ? Number(req.grossCents) : null;
      if (hasQty && (!isInt(qtyVal) || qtyVal <= 0 || qtyVal > remainingQty)) return fail('CHANNEL_REFUND_EXCEEDS', '订单行 ' + line.lineId + ' 退款数量超过剩余可退数量（最多 ' + remainingQty + '）');
      if (hasGross && (!isInt(grossVal) || grossVal <= 0 || grossVal > remainingNet)) return fail('CHANNEL_REFUND_EXCEEDS', '订单行 ' + line.lineId + ' 退款金额超过剩余可退净额（最多 ' + remainingNet + ' 分）');
      if (hasGross) { refundNet = grossVal; qtyRefund = hasQty ? qtyVal : (refundNet === remainingNet ? Math.max(0, remainingQty) : 0); }
      else { refundNet = qtyVal === remainingQty ? remainingNet : Math.min(remainingNet, Math.round(line.netGrossCents * qtyVal / line.qty)); qtyRefund = qtyVal; }
      if (refundNet <= 0) return fail('CHANNEL_REFUND_INVALID', '订单行 ' + line.lineId + ' 退款净额为 0，无法退款');
    }
    const refundedExcluded = line.netGrossCents > 0 ? Math.round(line.excludedCents * refundNet / line.netGrossCents) : 0;
    const refundedTax = line.netGrossCents > 0 ? Math.round(line.taxCents * refundNet / line.netGrossCents) : 0;
    const origRebate = (state.rebates || []).find((r) => r.merchantId === order.merchantId && r.orderId === order.id && r.orderItemId === line.lineId && r.type === 'referral-l1') || null;
    let reversal = 0;
    if (origRebate && line.rebateRateBp > 0) {
      const calc = Math.round(refundedExcluded * line.rebateRateBp / 10000);
      const lineRemaining = Math.max(0, (line.rebateAmountCents || 0) - (line.reversedRebateCents || 0));
      const origRemaining = Math.max(0, (origRebate.amountCents || 0) - (origRebate.reversedCents || 0));
      reversal = Math.max(0, Math.min(calc, lineRemaining, origRemaining));
    }
    plans.push({ line, refundNet, qtyRefund, refundedExcluded, refundedTax, reversal, origRebate });
  }
  if (!plans.length) return fail('CHANNEL_REFUND_INVALID', '没有可退款的订单行（可能已全部退款）');
  const refundRecord = { id: refundId, refundId, merchantId: order.merchantId, orderId: order.id, type, lineRefunds: [], reason, createdAt: at, createdBy: actorLabel(payload.actor, order.merchantId), reversals: [] };
  const reversalRecords = [];
  for (const plan of plans) {
    const l = plan.line;
    l.refundedGrossCents = (l.refundedGrossCents || 0) + plan.refundNet;
    l.refundedNetGrossCents = (l.refundedNetGrossCents || 0) + plan.refundNet;
    l.refundedQty = (l.refundedQty || 0) + plan.qtyRefund;
    l.refundedExcludedCents = (l.refundedExcludedCents || 0) + plan.refundedExcluded;
    l.refundedTaxCents = (l.refundedTaxCents || 0) + plan.refundedTax;
    l.reversedRebateCents = (l.reversedRebateCents || 0) + plan.reversal;
    const lineRefund = { lineId: l.lineId, qty: plan.qtyRefund, grossCents: plan.refundNet, netGrossRefundCents: plan.refundNet, refundedExcludedCents: plan.refundedExcluded, refundedTaxCents: plan.refundedTax, reversalCents: plan.reversal, originalNetGrossCents: l.netGrossCents, originalExcludedCents: l.excludedCents, originalRateBp: l.rebateRateBp };
    if (plan.reversal > 0 && plan.origRebate) {
      const orig = plan.origRebate; const before = orig.status;
      const wasSettled = before === 'settled';
      const revId = 'rb-' + newSeq(state, 'rebate');
      const rev = {
        id: revId, merchantId: order.merchantId, orderId: order.id, orderItemId: l.lineId, type: 'reversal', idempotencyKey: order.id + ':' + refundId + ':' + l.lineId + ':reversal',
        referrerMemberId: orig.referrerMemberId, referredMemberId: orig.referredMemberId, baseCents: plan.refundedExcluded, rateBp: orig.rateBp, amountCents: -plan.reversal, status: 'reversed',
        taxSnapshot: { ...(orig.taxSnapshot || {}), refundedExcludedCents: plan.refundedExcluded }, priceSnapshot: { ...(orig.priceSnapshot || {}) }, ruleSnapshot: clone(orig.ruleSnapshot || {}), settlementBatchId: null,
        reversalOfId: orig.id, reversalOfRefundId: refundId, reversalOfEntryId: revId, recoveryReceivable: wasSettled, originalStatusAtReversal: before, reversedCents: 0,
        createdAt: at, updatedAt: at, settledAt: null, reason: reason || (wasSettled ? '已结算返点退款冲回（应收追偿）' : '退款冲正'),
      };
      orig.reversedCents = (orig.reversedCents || 0) + plan.reversal; orig.updatedAt = at;
      if (wasSettled) { orig.recoveryReceivable = true; }
      else if (orig.type === 'referral-l1' && (orig.reversedCents >= orig.amountCents)) { orig.status = 'reversed'; orig.reversedAt = at; }
      state.rebates.push(rev); reversalRecords.push(clone(rev)); lineRefund.reversalId = revId; lineRefund.reversalOfId = orig.id; lineRefund.recoveryReceivable = wasSettled;
      refundRecord.reversals.push({ rebateId: revId, reversalOfId: orig.id, amountCents: -plan.reversal, status: 'reversed', recoveryReceivable: wasSettled, originalStatusAtReversal: before });
      audit(state, { actor: payload.actor || order.merchantId, action: 'rebate.reversal', merchantId: order.merchantId, target: revId, detail: { orderId: order.id, lineId: l.lineId, refundId, reversalOfId: orig.id, amountCents: -plan.reversal, recoveryReceivable: wasSettled, originalStatusAtReversal: before }, at });
    } else if (plan.reversal === 0 && plan.origRebate) { lineRefund.reversalId = null; lineRefund.reversalOfId = plan.origRebate.id; lineRefund.recoveryReceivable = false; }
    refundRecord.lineRefunds.push(lineRefund);
  }
  order.refundedNetGrossCents = order.items.reduce((s, x) => s + (x.refundedNetGrossCents || 0), 0);
  order.reversedRebateCents = order.items.reduce((s, x) => s + (x.reversedRebateCents || 0), 0);
  order.refundedGrossCents = order.refundedNetGrossCents;
  const fully = order.items.every((l) => l.netGrossCents - (l.refundedNetGrossCents || 0) <= 0);
  order.status = fully ? 'refunded' : 'partially-refunded'; order.updatedAt = at;
  state.refunds.push(refundRecord);
  audit(state, { actor: payload.actor || order.merchantId, action: 'order.refund', merchantId: order.merchantId, target: order.id, detail: { refundId, type, reason, lineRefunds: refundRecord.lineRefunds.map((x) => ({ lineId: x.lineId, qty: x.qty, grossCents: x.grossCents, reversalCents: x.reversalCents })), orderStatus: order.status }, at });
  return ok({ already: false, refund: clone(refundRecord), reversals: reversalRecords, orderStatus: order.status, order: clone(order) });
}

/* ============================== 查询（商家后台 / 成员中心） ============================== */
export function getMerchantDashboard(state, merchantId, actor) {
  const g = getMerchant(state, merchantId); if (g.error) return g.error;
  const guard = guardActor(state, merchantId, actor); if (guard) return guard;
  const own = (arr) => (arr || []).filter((x) => x.merchantId === merchantId).map(clone);
  const members = own(state.members); const rebates = own(state.rebates);
  return ok({
    merchant: clone(g.merchant), taxDefaults: clone(g.merchant.taxDefaults), defaultRebateRateBp: g.merchant.defaultRebateRateBp,
    catalog: own(state.catalog), members, pendingMembers: members.filter((m) => m.status === 'pending'), activeMembers: members.filter((m) => m.status === 'active'),
    operators: own(state.operators), levels: own(state.levels), priceRules: own(state.priceRules), rebateRules: own(state.rebateRules), referrals: own(state.referrals),
    rebates, refunds: own(state.refunds), orders: own(state.orders), audit: own(state.audit),
    summary: { members: members.length, pending: members.filter((m) => m.status === 'pending').length, active: members.filter((m) => m.status === 'active').length, orders: own(state.orders).length, rebates: rebates.length, pendingConfirmCents: rebates.filter((r) => r.status === 'pending-confirm').reduce((s, r) => s + r.amountCents, 0), pendingSettleCents: rebates.filter((r) => r.status === 'pending-settle').reduce((s, r) => s + r.amountCents, 0), settledCents: rebates.filter((r) => r.status === 'settled').reduce((s, r) => s + r.amountCents, 0) },
  });
}
export function getMemberDashboard(state, merchantId, memberId, operatorUserId) {
  const g = getMerchant(state, merchantId); if (g.error) return g.error;
  const member = findMember(state, merchantId, memberId); if (!member) return fail('CHANNEL_NOT_FOUND', '成员不存在或不属于该商家');
  let operatorView = null;
  if (operatorUserId !== undefined && operatorUserId !== null && trim(operatorUserId) !== '') {
    const op = (state.operators || []).find((o) => o.merchantId === merchantId && o.memberId === member.id && o.operatorUserId === trim(operatorUserId));
    if (!op || op.status !== 'active') return fail('CHANNEL_OPERATOR_FORBIDDEN', '操作员未有效授权或已撤销');
    if (Array.isArray(op.permissionScope) && op.permissionScope.indexOf('purchase') < 0 && op.permissionScope.indexOf('referral') < 0) return fail('CHANNEL_OPERATOR_FORBIDDEN', '操作员无可用权限');
    operatorView = clone(op);
  } else if (member.memberType === 'enterprise' || member.subjectType === 'enterprise') {
    // 仅供商家/演示视角读取企业身份；实际采购/成员操作必须传有效 operatorUserId
  }
  const level = member.levelId ? findLevel(state, merchantId, member.levelId) : null;
  const operators = (state.operators || []).filter((o) => o.merchantId === merchantId && o.memberId === member.id).map(clone);
  const identity = {
    id: member.id, memberId: member.id, merchantId, subjectType: member.subjectType, subjectId: member.subjectId, memberType: member.memberType, name: member.name, status: member.status,
    purchasePermission: member.purchasePermission, referralPermission: member.referralPermission, levelId: member.levelId || null, levelName: level ? level.name : null, levelStatus: level ? level.status : null,
    specialPrices: clone(member.specialPrices || {}), specialRebateRateBp: member.specialRebateRateBp === undefined ? null : member.specialRebateRateBp, referrerMemberId: member.referrerMemberId || null,
    operators, operatorView, channelEnabled: g.merchant.channelEnabled, merchantName: g.merchant.name,
  };
  const catalog = (state.catalog || []).filter((p) => p.merchantId === merchantId).map((p) => {
    let price = null; let unavailableReason = '';
    if (member.status === 'active' && member.purchasePermission && g.merchant.channelEnabled) { const r = resolvePurchasePrice(state, merchantId, p.productId, member.id); if (r.ok) price = r.data; else unavailableReason = r.error.code; }
    return { productId: p.productId, name: p.name, unit: p.unit || '件', retailPriceCents: p.retailPriceCents, channelUnitPriceCents: price ? price.priceCents : null, priceSource: price ? price.source : 'unavailable', priceRuleId: price ? price.ruleId : null, taxBasis: p.taxBasis || g.merchant.taxDefaults.priceBasis, unavailableReason };
  });
  const allReferrals = (state.referrals || []).filter((r) => r.merchantId === merchantId && r.referrerMemberId === member.id);
  const directIds = new Set(allReferrals.map((r) => r.referredMemberId));
  const directReferrals = allReferrals.map((r) => { const m = findMember(state, merchantId, r.referredMemberId); return { referralId: r.id, referredMemberId: r.referredMemberId, referredName: m ? m.name : '', referredStatus: m ? m.status : '', status: r.status, boundAt: r.boundAt, effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo, terminationReason: r.terminationReason || '', history: clone(r.history || []) }; });
  const paidOrders = (state.orders || []).filter((o) => o.merchantId === merchantId && ['paid', 'partially-refunded', 'refunded'].indexOf(o.status) >= 0);
  const perfBy = {};
  for (const id of directIds) perfBy[id] = { referredMemberId: id, referredName: (findMember(state, merchantId, id) || {}).name || '', orderCount: 0, gmvCents: 0, excludedPurchaseCents: 0 };
  for (const o of paidOrders) { if (!directIds.has(o.memberId)) continue; const p = perfBy[o.memberId]; p.orderCount += 1; p.gmvCents += o.totalGrossCents || 0; p.excludedPurchaseCents += o.excludedTotalCents || 0; }
  const directPerformance = Object.values(perfBy);
  const referralPerformance = { directOnly: true, referredMemberCount: directReferrals.length, activeReferredCount: directReferrals.filter((r) => r.status === 'active').length, orderCount: directPerformance.reduce((s, p) => s + p.orderCount, 0), gmvCents: directPerformance.reduce((s, p) => s + p.gmvCents, 0), excludedPurchaseCents: directPerformance.reduce((s, p) => s + p.excludedPurchaseCents, 0), byReferredMember: directPerformance, privacy: '仅直接推荐成员有限汇总（订单数/GMV/不含税采购额）；不返回被推荐人订单明细、地址、电话或间接网络' };
  const myRebates = (state.rebates || []).filter((r) => r.merchantId === merchantId && r.referrerMemberId === member.id).map(clone);
  const sumBy = (st) => myRebates.filter((r) => r.type === 'referral-l1' && r.status === st).reduce((s, r) => s + r.amountCents, 0);
  const reversalRecords = myRebates.filter((r) => r.type === 'reversal');
  const rebateSummary = { pendingConfirmCents: sumBy('pending-confirm'), pendingSettleCents: sumBy('pending-settle'), settledCents: sumBy('settled'), reversedCents: reversalRecords.reduce((s, r) => s + Math.abs(r.amountCents), 0), recoveryReceivableCents: reversalRecords.filter((r) => r.recoveryReceivable).reduce((s, r) => s + Math.abs(r.amountCents), 0), recordCount: myRebates.length };
  const myOrders = (state.orders || []).filter((o) => o.merchantId === merchantId && o.memberId === member.id).map(clone);
  return ok({ merchantId, memberId: member.id, identity, catalog, directReferrals, referralPerformance, myRebates, rebateSummary, orders: myOrders });
}

export const channelEngine = {
  CHANNEL_STATE_VERSION, CHANNEL_STATE_KEY, PRICE_SOURCE_LABEL, REBATE_SOURCE_LABEL, REBATE_STATUS_LABEL,
  createChannelSeedState, normalizePermissions, actorLabel,
  configureMerchant, setChannelEnabled, createLevel, editLevel, setLevelStatus, assignMemberLevel,
  setPriceRule, setRebateRule, setMemberSpecialPrice, setMemberSpecialRebateRate,
  applyMember, reviewApplication, setMemberStatus, updateMemberPermissions,
  bindReferral, terminateReferral, rebindReferral, grantOperator, revokeOperator,
  resolvePurchasePrice, resolveRebateRate, computeLineTax, allocateOrderDiscount,
  createChannelOrder, payOrder, cancelOrder, confirmRebate, settleRebate, settleRebates, refundOrder,
  getMerchantDashboard, getMemberDashboard,
};
export default channelEngine;
