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
export const PLATFORM_ACTOR_ID = 'u-platform-admin';
export const SETTLEMENT_CYCLES = ['weekly', 'monthly', 'manual'];
export const SETTLEMENT_METHODS = ['offline-bank', 'offline-cash', 'other'];
export const REFERRAL_REQUEST_STATUS_LABEL = { pending: '待审核', approved: '已通过', rejected: '已拒绝', cancelled: '已取消' };
export const TAX_SOURCE_LABEL = { 'product-config': '商品税配覆盖', product: '商品固定税参', 'merchant-default': '继承商家默认' };

const ok = (data) => ({ ok: true, data });
const fail = (code, message, extra) => ({ ok: false, data: null, error: { code, message, ...(extra || {}) } });
const clone = (v) => JSON.parse(JSON.stringify(v));
const isInt = (n) => typeof n === 'number' && Number.isFinite(n) && Number.isInteger(n);
const nowOf = (v) => (v !== undefined && v !== null && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : Date.now());
const trim = (v) => String(v === null || v === undefined ? '' : v).trim();
const money = (n) => isInt(n) && n >= 0;
const newSeq = (state, key) => { state._seq = state._seq || {}; state._seq[key] = (state._seq[key] || 0) + 1; return state._seq[key]; };

/* ============================== 增量字段兼容 / 平台身份 ============================== */
export function defaultSettlementConfig() {
  return { cycle: 'manual', method: 'offline-bank', notes: '', allowReferralChangeRequest: true, updatedAt: null, updatedBy: null };
}
/** 稳定读取结算配置：旧 state 缺失字段一律回退默认值（manual / offline-bank / 允许成员申请变更） */
export function settlementConfigOf(merchant) {
  const d = defaultSettlementConfig();
  const c = merchant && merchant.settlementConfig && typeof merchant.settlementConfig === 'object' ? merchant.settlementConfig : {};
  return {
    cycle: SETTLEMENT_CYCLES.indexOf(c.cycle) >= 0 ? c.cycle : d.cycle,
    method: SETTLEMENT_METHODS.indexOf(c.method) >= 0 ? c.method : d.method,
    notes: typeof c.notes === 'string' ? c.notes : '',
    allowReferralChangeRequest: c.allowReferralChangeRequest === undefined ? true : Boolean(c.allowReferralChangeRequest),
    updatedAt: c.updatedAt === undefined ? null : c.updatedAt,
    updatedBy: c.updatedBy === undefined ? null : c.updatedBy,
  };
}
/** 幂等补齐 v1 增量字段（不重置已有数据）；返回 state 本身 */
export function ensureStateDefaults(state) {
  if (!state || typeof state !== 'object') return state;
  if (!Array.isArray(state.referralRequests)) state.referralRequests = [];
  if (!Array.isArray(state.settlementBatches)) state.settlementBatches = [];
  if (!Array.isArray(state.audit)) state.audit = [];
  if (!state._seq || typeof state._seq !== 'object') state._seq = {};
  for (const k of ['member', 'level', 'priceRule', 'rebateRule', 'referral', 'rebate', 'order', 'operator', 'taxConfig', 'referralRequest']) {
    if (!Number.isFinite(Number(state._seq[k]))) state._seq[k] = 0;
  }
  state.merchants = state.merchants && typeof state.merchants === 'object' ? state.merchants : {};
  for (const m of Object.values(state.merchants)) {
    if (!m || typeof m !== 'object') continue;
    if (!Array.isArray(m.taxConfigs)) m.taxConfigs = [];
    if (!m.settlementConfig || typeof m.settlementConfig !== 'object') m.settlementConfig = defaultSettlementConfig();
    else {
      const d = defaultSettlementConfig();
      for (const k of ['cycle', 'method', 'notes', 'allowReferralChangeRequest', 'updatedAt', 'updatedBy']) if (m.settlementConfig[k] === undefined) m.settlementConfig[k] = d[k];
    }
  }
  for (const k of ['members', 'operators', 'levels', 'priceRules', 'rebateRules', 'referrals', 'orders', 'rebates', 'refunds', 'catalog']) if (!Array.isArray(state[k])) state[k] = [];
  return state;
}
/** 平台身份：仅 `{role:'platform', userId}` 或演示平台管理员 ID 字符串 */
export function isPlatformActor(actor) {
  if (actor === undefined || actor === null || actor === '') return false;
  if (typeof actor === 'string') return actor === PLATFORM_ACTOR_ID;
  if (typeof actor === 'object') return actor.role === 'platform' || ((!actor.role) && actor.userId === PLATFORM_ACTOR_ID && !actor.merchantId && !actor.memberId);
  return false;
}
function requirePlatform(actor) {
  if (!isPlatformActor(actor)) return fail('CHANNEL_FORBIDDEN', '仅平台管理员可访问/操作平台后台接口');
  return null;
}
function isMerchantAdminActor(merchantId, actor) {
  if (actor === undefined || actor === null || actor === '') return false;
  if (isPlatformActor(actor)) return false;
  if (typeof actor === 'string') return actor === merchantId;
  if (typeof actor === 'object') {
    if (actor.role && ['merchant', 'admin', 'merchant-admin'].indexOf(actor.role) < 0) return false;
    if (actor.memberId || actor.memberSubjectId || actor.operatorUserId) return false;
    return actor.merchantId === merchantId || actor.userId === merchantId;
  }
  return false;
}
/**
 * 商家管理写操作统一授权闸门（安全回归 P1）：
 * - 仅接受商家管理员：字符串 actor === merchantId，或对象 actor（role 为 merchant/admin/merchant-admin 或缺省 + merchantId/userId 精确匹配），
 *   且不得携带 memberId/memberSubjectId/operatorUserId（普通成员、企业操作员、平台账号、其他商家一律拒绝）；
 * - 不再允许省略 actor 的“内部默认商家”旁路：所有公开写接口必须显式传入管理员身份；
 * - 引擎内部需要连续写时，调用方已通过管理员校验并把同一个 actor 传入下一函数。
 */
function requireMerchantAdmin(merchantId, actor) {
  if (!isMerchantAdminActor(merchantId, actor)) return fail('CHANNEL_FORBIDDEN', '仅商家管理员可执行该配置/审核操作（成员、企业操作员、平台账号、其他商家均不可）');
  return null;
}

/* ============================== 审计 / 身份 ============================== */
export function actorLabel(actor, fallback = 'system') {
  if (actor === undefined || actor === null || actor === '') return fallback;
  if (typeof actor === 'string') return actor;
  if (actor && typeof actor === 'object') return actor.userId || actor.memberId || actor.merchantId || actor.name || fallback;
  return String(actor);
}
function actorBelongs(state, merchantId, actor) {
  if (actor === undefined || actor === null || actor === '') return true; // 纯引擎/内部调用可省略 actor；UI 始终传入
  if (isPlatformActor(actor)) return false; // 平台账号只能走平台接口（启停 + 审计），不进入商家业务数据面
  if (typeof actor === 'string') {
    if (actor === merchantId) return true;
    return (state.members || []).some((m) => m.merchantId === merchantId && (m.id === actor || m.subjectId === actor))
      || (state.operators || []).some((o) => o.merchantId === merchantId && o.operatorUserId === actor);
  }
  if (typeof actor === 'object') {
    if (actor.merchantId && actor.merchantId !== merchantId) return false;
    if (actor.merchantId === merchantId) return true;
    if (actor.memberId) return (state.members || []).some((m) => m.merchantId === merchantId && (m.id === actor.memberId || m.subjectId === actor.memberId));
    if (actor.userId) return (state.members || []).some((m) => m.merchantId === merchantId && m.subjectId === actor.userId) || (state.operators || []).some((o) => o.merchantId === merchantId && o.operatorUserId === actor.userId);
    return false;
  }
  return false;
}
function guardActor(state, merchantId, actor) {
  if (isPlatformActor(actor)) return fail('CHANNEL_FORBIDDEN', '平台管理员仅可启停渠道与审计，不能读取或修改商家价格/返点/成员/推荐/税参/结算等业务数据');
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
      'm-demo-a': { merchantId: 'm-demo-a', name: '定期购华东渠道商（演示）', channelEnabled: true, taxDefaults: { priceBasis: 'tax-included', nominalRateBp: 1300, actualRateBp: 1300, conversionRateBp: 1300 }, defaultRebateRateBp: 300, rebateRuleVersionSeq: 0, taxConfigs: [], settlementConfig: defaultSettlementConfig(), ...seedBase() },
      'm-demo-b': { merchantId: 'm-demo-b', name: '定期购华南渠道商（演示）', channelEnabled: true, taxDefaults: { priceBasis: 'tax-excluded', nominalRateBp: 900, actualRateBp: 600, conversionRateBp: 600 }, defaultRebateRateBp: 150, rebateRuleVersionSeq: 0, taxConfigs: [], settlementConfig: defaultSettlementConfig(), ...seedBase() },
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
    orders: [], rebates: [], refunds: [], audit: [], referralRequests: [], settlementBatches: [],
    _seq: { member: 0, level: 0, priceRule: 0, rebateRule: 0, referral: 0, rebate: 0, order: 0, operator: 0, taxConfig: 0, referralRequest: 0 },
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
  const guard = requireMerchantAdmin(id, payload.actor); if (guard) return guard;
  const at = nowOf(payload.now);
  state.merchants = state.merchants || {};
  const existing = state.merchants[id] || null;
  if (!existing && !trim(payload.name)) return fail('CHANNEL_INVALID_INPUT', '新建商家需提供 name');
  const baseTax = existing ? existing.taxDefaults : { priceBasis: 'tax-included', nominalRateBp: 1300, actualRateBp: 1300, conversionRateBp: 1300 };
  let taxDefaults = existing ? existing.taxDefaults : baseTax;
  if (payload.taxDefaults !== undefined) { const v = validTaxDefaults(payload.taxDefaults, baseTax); if (v.error) return v.error; taxDefaults = v.value; }
  let defaultRebateRateBp = existing ? existing.defaultRebateRateBp : 200;
  if (payload.defaultRebateRateBp !== undefined) { const n = Number(payload.defaultRebateRateBp); if (!isInt(n) || n < 0 || n > 10000) return fail('CHANNEL_INVALID_INPUT', 'defaultRebateRateBp 需为 0–10000 的整数 bp', { field: 'defaultRebateRateBp' }); defaultRebateRateBp = n; }
  const merchant = existing || { merchantId: id, name: trim(payload.name), channelEnabled: true, taxDefaults, defaultRebateRateBp, rebateRuleVersionSeq: 0, taxConfigs: [], settlementConfig: defaultSettlementConfig(), createdAt: at, updatedAt: at };
  if (!Array.isArray(merchant.taxConfigs)) merchant.taxConfigs = [];
  if (!merchant.settlementConfig || typeof merchant.settlementConfig !== 'object') merchant.settlementConfig = defaultSettlementConfig();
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
  const guard = requireMerchantAdmin(merchantId, actor); if (guard) return guard;
  g.merchant.channelEnabled = Boolean(enabled); g.merchant.updatedAt = Date.now();
  audit(state, { actor, action: enabled ? 'channel.enabled' : 'channel.disabled', merchantId, target: merchantId, detail: { channelEnabled: g.merchant.channelEnabled }, at: g.merchant.updatedAt });
  return ok({ merchant: clone(g.merchant) });
}
/** 结算配置：周期 weekly/monthly/manual、方式 offline-bank/offline-cash/other、备注、是否允许成员申请变更推荐人；只做配置记录，不接真实打款/提现 */
export function configureSettlement(state, merchantId, payload = {}) {
  ensureStateDefaults(state);
  const id = trim(merchantId || payload.merchantId); const g = getMerchant(state, id); if (g.error) return g.error;
  const guard = requireMerchantAdmin(id, payload.actor); if (guard) return guard;
  const allowedKeys = ['merchantId', 'actor', 'now', 'cycle', 'method', 'notes', 'allowReferralChangeRequest'];
  const unknown = Object.keys(payload || {}).filter((k) => allowedKeys.indexOf(k) < 0);
  if (unknown.length) return fail('CHANNEL_SETTLEMENT_CONFIG_INVALID', '未知字段：' + unknown.join('、'), { field: unknown[0] });
  const before = settlementConfigOf(g.merchant); const next = { ...before }; let provided = 0;
  if (payload.cycle !== undefined) { if (SETTLEMENT_CYCLES.indexOf(payload.cycle) < 0) return fail('CHANNEL_SETTLEMENT_CONFIG_INVALID', 'cycle 只能是 weekly / monthly / manual', { field: 'cycle' }); next.cycle = payload.cycle; provided += 1; }
  if (payload.method !== undefined) { if (SETTLEMENT_METHODS.indexOf(payload.method) < 0) return fail('CHANNEL_SETTLEMENT_CONFIG_INVALID', 'method 只能是 offline-bank / offline-cash / other', { field: 'method' }); next.method = payload.method; provided += 1; }
  if (payload.notes !== undefined) { if (typeof payload.notes !== 'string') return fail('CHANNEL_SETTLEMENT_CONFIG_INVALID', 'notes 需为字符串（≤200 字）', { field: 'notes' }); const notes = payload.notes.trim(); if (notes.length > 200) return fail('CHANNEL_SETTLEMENT_CONFIG_INVALID', 'notes 最多 200 字', { field: 'notes' }); next.notes = notes; provided += 1; }
  if (payload.allowReferralChangeRequest !== undefined) { if (typeof payload.allowReferralChangeRequest !== 'boolean') return fail('CHANNEL_SETTLEMENT_CONFIG_INVALID', 'allowReferralChangeRequest 需为布尔值', { field: 'allowReferralChangeRequest' }); next.allowReferralChangeRequest = payload.allowReferralChangeRequest; provided += 1; }
  if (!provided) return fail('CHANNEL_SETTLEMENT_CONFIG_INVALID', '至少提供 cycle / method / notes / allowReferralChangeRequest 之一');
  const at = nowOf(payload.now); next.updatedAt = at; next.updatedBy = actorLabel(payload.actor, id);
  g.merchant.settlementConfig = next;
  audit(state, { actor: payload.actor || id, action: 'settlement.configure', merchantId: id, target: id, detail: { before, after: clone(next) }, at });
  return ok({ settlementConfig: clone(next) });
}

export function createLevel(state, merchantId, payload = {}) {
  const id = trim(merchantId || payload.merchantId); const g = getMerchant(state, id); if (g.error) return g.error;
  const guard = requireMerchantAdmin(id, payload.actor); if (guard) return guard;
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
  const guard = requireMerchantAdmin(id, payload.actor); if (guard) return guard;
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
  const guard = requireMerchantAdmin(id, actor); if (guard) return guard;
  const level = findLevel(state, id, levelId); if (!level) return fail('CHANNEL_LEVEL_NOT_FOUND', '等级不存在或不属于该商家');
  const next = status === 'disabled' ? 'disabled' : (status === 'active' ? 'active' : '');
  if (!next) return fail('CHANNEL_INVALID_INPUT', '等级状态只能是 active 或 disabled');
  level.status = next; level.updatedAt = Date.now();
  audit(state, { actor, action: next === 'active' ? 'level.enable' : 'level.disable', merchantId: id, target: level.id, detail: { status: next }, at: level.updatedAt });
  return ok({ level: clone(level) });
}
export function assignMemberLevel(state, merchantId, memberId, levelId, actor, options = {}) {
  const id = trim(merchantId); const g = getMerchant(state, id); if (g.error) return g.error;
  const guard = requireMerchantAdmin(id, actor); if (guard) return guard;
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
  const guard = requireMerchantAdmin(merchantId, payload.actor); if (guard) return guard;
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
  const guard = requireMerchantAdmin(merchantId, payload.actor); if (guard) return guard;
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
/**
 * 推荐图防环（安全回归 P2）：active 推荐关系构成有向边 被推荐人→推荐人；
 * 给 referred 设置推荐人 referrer 前，从 referrer 沿 active 边向上走，若能回到 referred 则说明会形成直接/间接互推环。
 * 仅 active 关系参与成环判断；终止的历史关系不阻断新的合法改绑。
 */
function validateReferralNoCycle(state, merchantId, referrer, referred, actionLabel) {
  if (!referrer || !referred || !referred.id) return null;
  const seen = new Set();
  let cursor = referrer.id;
  while (cursor) {
    if (cursor === referred.id) {
      return fail('REFERRAL_CYCLE', '不能形成直接或间接互推/循环推荐关系' + (actionLabel ? '（' + actionLabel + '）' : '') + '：推荐人不得是被推荐人的下级或被推荐人本人推荐链上的人');
    }
    if (seen.has(cursor)) break; // 已存在的历史环（异常数据）避免遍历死循环
    seen.add(cursor);
    const edge = (state.referrals || []).find((r) => r.merchantId === merchantId && r.referredMemberId === cursor && r.status === 'active');
    cursor = edge ? edge.referrerMemberId : null;
  }
  return null;
}
function validateReferrer(state, merchantId, referrerMemberId, applicant) {
  const ref = findMember(state, merchantId, referrerMemberId);
  if (!ref) return { error: fail('CHANNEL_NOT_FOUND', '推荐人不存在或不属于该商家') };
  if (applicant && (ref.id === applicant.id || ref.subjectId === applicant.subjectId)) return { error: fail('REFERRAL_SELF', '不能推荐自己') };
  if (ref.status !== 'active') return { error: fail('REFERRAL_REFERRER_INVALID', '推荐人须为 active 状态') };
  if (!ref.referralPermission) return { error: fail('REFERRAL_REFERRER_INVALID', '推荐人未开通推荐权限') };
  const cycle = validateReferralNoCycle(state, merchantId, ref, applicant);
  if (cycle) return { error: cycle };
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
  if (isPlatformActor(payload.actor)) return fail('CHANNEL_FORBIDDEN', '平台管理员不可提交成员申请或更改成员数据');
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
  const guard = requireMerchantAdmin(id, payload.actor); if (guard) return guard;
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
  const guard = requireMerchantAdmin(id, options.actor); if (guard) return guard;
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
  const guard = requireMerchantAdmin(id, payload.actor); if (guard) return guard;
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
  const guard = requireMerchantAdmin(id, actor); if (guard) return guard;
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
  const guard = requireMerchantAdmin(id, actor); if (guard) return guard;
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
  const guard = requireMerchantAdmin(id, payload.actor); if (guard) return guard;
  if (!g.merchant.channelEnabled) return fail('CHANNEL_DISABLED', '商家渠道已停用，不能新增或变更推荐关系');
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
  const guard = requireMerchantAdmin(id, payload.actor); if (guard) return guard;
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
  const guard = requireMerchantAdmin(id, payload.actor); if (guard) return guard;
  if (!g.merchant.channelEnabled) return fail('CHANNEL_DISABLED', '商家渠道已停用，不能新增或变更推荐关系');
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
/* ============================== 推荐变更申请（成员本人/授权操作员 → 商家审核） ============================== */
function currentActiveReferralOf(state, merchantId, member) {
  return (state.referrals || []).find((r) => r.merchantId === merchantId && r.referredMemberId === member.id && r.status === 'active') || null;
}
function memberSelfActorCheck(state, merchantId, member, actor) {
  const deny = () => ({ error: fail('CHANNEL_FORBIDDEN', '仅成员本人或该成员已授权推荐权限的操作员可提交推荐变更申请（商家请直接改绑；平台不可操作）') });
  if (actor === undefined || actor === null || actor === '') return { via: 'self' };
  if (isPlatformActor(actor)) return { error: fail('CHANNEL_FORBIDDEN', '平台管理员不可提交或干预成员推荐变更申请') };
  const operatorAllowed = (op) => {
    if (!op || op.merchantId !== merchantId || op.memberId !== member.id || op.status !== 'active') return null;
    if (!Array.isArray(op.permissionScope) || op.permissionScope.indexOf('referral') < 0) return { error: fail('CHANNEL_OPERATOR_FORBIDDEN', '该操作员未被授权推荐权限，不能提交推荐变更申请') };
    return { via: 'operator', operatorUserId: op.operatorUserId };
  };
  if (typeof actor === 'string') {
    if (actor === member.id || actor === member.subjectId) return { via: 'self' };
    if (actor === merchantId) return deny();
    const op = (state.operators || []).find((o) => o.merchantId === merchantId && o.memberId === member.id && o.operatorUserId === actor);
    if (op) return operatorAllowed(op);
    return deny();
  }
  if (typeof actor === 'object') {
    if (actor.merchantId && actor.merchantId !== merchantId) return deny();
    const mid = actor.memberId || actor.memberSubjectId || '';
    if (mid) return (mid === member.id || mid === member.subjectId) ? { via: 'self' } : deny();
    const opUser = actor.operatorUserId || actor.userId || '';
    if (opUser) {
      if (opUser === member.id || opUser === member.subjectId) return { via: 'self' };
      if (opUser === merchantId) return deny();
      const op = (state.operators || []).find((o) => o.merchantId === merchantId && o.memberId === member.id && o.operatorUserId === opUser);
      if (op) return operatorAllowed(op);
    }
    return deny();
  }
  return deny();
}
export function requestReferralChange(state, payload = {}) {
  ensureStateDefaults(state);
  const merchantId = trim(payload.merchantId); const g = getMerchant(state, merchantId); if (g.error) return g.error;
  const member = findMember(state, merchantId, payload.memberId); if (!member) return fail('CHANNEL_NOT_FOUND', '成员不存在或不属于该商家');
  const who = memberSelfActorCheck(state, merchantId, member, payload.actor); if (who.error) return who.error;
  if (!g.merchant.channelEnabled) return fail('CHANNEL_DISABLED', '商家渠道已停用，暂不受理新的推荐变更申请');
  if (member.status !== 'active') return fail('CHANNEL_MEMBER_INACTIVE', '仅有效（active）成员可申请变更推荐人（当前：' + member.status + '）');
  const cfg = settlementConfigOf(g.merchant);
  if (!cfg.allowReferralChangeRequest) return fail('CHANNEL_REFERRAL_CHANGE_DISABLED', '商家未开启「允许成员申请变更推荐人」，请联系商家处理');
  const reason = trim(payload.reason);
  if (!reason || reason.length > 200) return fail('CHANNEL_REFERRAL_REQUEST_INVALID', '申请变更推荐人必须填写原因（1–200 字）', { field: 'reason' });
  const requestedRaw = trim(payload.requestedReferrerMemberId);
  if (!requestedRaw) return fail('CHANNEL_REFERRAL_REQUEST_INVALID', '缺少新推荐人 requestedReferrerMemberId', { field: 'requestedReferrerMemberId' });
  const requested = findMember(state, merchantId, requestedRaw);
  if (!requested) return fail('CHANNEL_NOT_FOUND', '新推荐人不存在或不属于该商家');
  if (requested.id === member.id || requested.subjectId === member.subjectId) return fail('REFERRAL_SELF', '不能申请变更为自己推荐自己');
  if (requested.status !== 'active') return fail('REFERRAL_REFERRER_INVALID', '新推荐人须为 active 状态');
  if (!requested.referralPermission) return fail('REFERRAL_REFERRER_INVALID', '新推荐人未开通推荐权限');
  const current = currentActiveReferralOf(state, merchantId, member);
  const currentReferrerId = current ? current.referrerMemberId : (member.referrerMemberId || null);
  if (requested.id === currentReferrerId) return fail('CHANNEL_REFERRAL_REQUEST_INVALID', '新推荐人与当前有效推荐人相同，无需申请变更', { field: 'requestedReferrerMemberId' });
  // 提前拦截明显成环的申请（审核通过前仍会以最新推荐图再次 DFS 校验，防止等待期间关系变化）
  const cycleEarly = validateReferralNoCycle(state, merchantId, requested, member, '推荐变更申请');
  if (cycleEarly) return cycleEarly;
  const dup = state.referralRequests.find((r) => r.merchantId === merchantId && r.memberId === member.id && r.status === 'pending');
  if (dup) return fail('CHANNEL_REFERRAL_REQUEST_DUPLICATE', '该成员已有待审核的推荐变更申请（' + dup.id + '），请等待商家审核或先由商家处理');
  const at = nowOf(payload.now); const seq = newSeq(state, 'referralRequest');
  const rec = { id: 'rrq-' + seq, merchantId, memberId: member.id, requestedReferrerMemberId: requested.id, currentReferrerMemberId: currentReferrerId, currentReferralId: current ? current.id : null, reason, status: 'pending', createdAt: at, createdBy: actorLabel(payload.actor, member.id), updatedAt: at, reviewedBy: null, reviewedAt: null, reviewReason: '', referralId: null, previousReferralId: null, requestedVia: who.via, operatorUserId: who.operatorUserId || null };
  state.referralRequests.push(rec);
  audit(state, { actor: payload.actor || member.id, action: 'referralChange.request', merchantId, target: rec.id, detail: { memberId: member.id, currentReferrerMemberId: currentReferrerId, requestedReferrerMemberId: requested.id, reason, via: who.via, operatorUserId: who.operatorUserId || null }, at });
  return ok({ request: clone(rec) });
}
export function reviewReferralRequest(state, merchantId, requestId, payload = {}) {
  ensureStateDefaults(state);
  const id = trim(merchantId); const g = getMerchant(state, id); if (g.error) return g.error;
  const adminGuard = requireMerchantAdmin(id, payload.actor);
  if (adminGuard) return adminGuard;
  const adminActor = payload.actor;
  const req = state.referralRequests.find((r) => r.id === String(requestId === undefined || requestId === null ? '' : requestId) && r.merchantId === id);
  if (!req) return fail('CHANNEL_NOT_FOUND', '推荐变更申请不存在或不属于该商家');
  if (req.status !== 'pending') return fail('CHANNEL_REFERRAL_REQUEST_STATE', '仅待审核（pending）的推荐变更申请可审核（当前：' + req.status + '）');
  const at = nowOf(payload.now); const approve = payload.approve === true; const reason = trim(payload.reason);
  if (reason.length > 200) return fail('CHANNEL_REFERRAL_REQUEST_INVALID', '审核原因最多 200 字', { field: 'reason' });
  const reviewedBy = actorLabel(adminActor, id);
  if (!approve) {
    req.status = 'rejected'; req.reviewedBy = reviewedBy; req.reviewedAt = at; req.reviewReason = reason || 'rejected'; req.updatedAt = at;
    audit(state, { actor: adminActor, action: 'referralChange.reject', merchantId: id, target: req.id, detail: { memberId: req.memberId, requestedReferrerMemberId: req.requestedReferrerMemberId, reason: req.reviewReason }, at });
    return ok({ request: clone(req), approved: false, referral: null, terminated: [] });
  }
  if (!g.merchant.channelEnabled) return fail('CHANNEL_DISABLED', '商家渠道已停用，不能通过推荐变更申请');
  const member = findMember(state, id, req.memberId); if (!member) return fail('CHANNEL_NOT_FOUND', '申请人成员记录不存在');
  if (member.status !== 'active') return fail('CHANNEL_MEMBER_INACTIVE', '申请人当前不是 active 状态，不能通过推荐变更');
  const requested = findMember(state, id, req.requestedReferrerMemberId); if (!requested) return fail('CHANNEL_NOT_FOUND', '新推荐人不存在或不属于该商家');
  if (requested.id === member.id || requested.subjectId === member.subjectId) return fail('REFERRAL_REFERRER_INVALID', '新推荐人不可以是成员本人');
  if (requested.status !== 'active' || !requested.referralPermission) return fail('REFERRAL_REFERRER_INVALID', '新推荐人已不满足 active + 推荐权限，不能通过（申请保持待审核）');
  // 审批时再次以当前最新推荐图做 DFS 环检测：申请提交后若推荐关系被其他绑定改变，仍不得通过形成互推/循环
  const cycleAtApprove = validateReferralNoCycle(state, id, requested, member, '推荐变更审批');
  if (cycleAtApprove) return cycleAtApprove;
  const current = currentActiveReferralOf(state, id, member);
  let referral = null; let terminated = [];
  if (current && current.referrerMemberId === requested.id) {
    referral = current; // 期间商家已手动改绑为同一人：幂等通过，不重复改绑
  } else {
    const rb = rebindReferral(state, id, member.id, requested.id, { reason: '推荐变更申请通过：' + req.reason, actor: adminActor, now: at, newReferrerMemberId: requested.id });
    if (!rb.ok) return rb;
    referral = rb.data.referral; terminated = rb.data.terminated || [];
  }
  req.status = 'approved'; req.reviewedBy = reviewedBy; req.reviewedAt = at; req.reviewReason = reason || 'approved'; req.updatedAt = at;
  req.referralId = referral.id; req.previousReferralId = terminated.length ? terminated[0].id : (req.currentReferralId || null);
  audit(state, { actor: adminActor, action: 'referralChange.approve', merchantId: id, target: req.id, detail: { memberId: member.id, from: req.currentReferrerMemberId, to: requested.id, referralId: referral.id, previousReferralId: req.previousReferralId, reason: req.reviewReason }, at });
  return ok({ request: clone(req), approved: true, referral: clone(referral), terminated: clone(terminated) });
}
export function grantOperator(state, merchantId, memberId, operatorUserId, permissionScope, actor) {
  const id = trim(merchantId); const g = getMerchant(state, id); if (g.error) return g.error;
  const guard = requireMerchantAdmin(id, actor); if (guard) return guard;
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
  const guard = requireMerchantAdmin(id, actor); if (guard) return guard;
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
/* ============================== 商品级税配覆盖（生效窗口 / 清除回退 / 时点解析） ============================== */
function hasTaxValue(v) { return v !== undefined && v !== null && v !== ''; }
function baseTaxOf(merchant, product) {
  const d = (merchant && merchant.taxDefaults) || {};
  const pd = product || {};
  const basis = hasTaxValue(pd.taxBasis) ? pd.taxBasis : (d.priceBasis !== undefined ? d.priceBasis : d.taxBasis);
  if (['tax-included', 'tax-excluded'].indexOf(basis) < 0) return { error: fail('CHANNEL_TAX_INVALID', '商品/商家税务口径非法：只能 tax-included 或 tax-excluded') };
  const out = { taxBasis: basis };
  let explicit = hasTaxValue(pd.taxBasis);
  for (const k of ['nominalRateBp', 'actualRateBp', 'conversionRateBp']) {
    const useProduct = hasTaxValue(pd[k]);
    if (useProduct) explicit = true;
    const raw = useProduct ? pd[k] : d[k];
    const n = Number(raw);
    if (!hasTaxValue(raw) || typeof raw === 'boolean' || !isInt(n) || n < 0 || n > 100000) return { error: fail('CHANNEL_TAX_INVALID', '税务参数 ' + k + ' 非法（需非负整数 bp；商品缺省继承商家）') };
    out[k] = n;
  }
  return { value: out, explicit };
}
function validTaxBp(raw) {
  if (!hasTaxValue(raw) || typeof raw === 'boolean') return null;
  const n = Number(raw);
  return isInt(n) && n >= 0 && n <= 100000 ? n : null;
}
/** 新增/更新商品级税务覆盖配置；窗口 [effectiveFrom, effectiveTo) 同商品不允许重叠 */
export function setProductTaxConfig(state, merchantId, payload = {}) {
  ensureStateDefaults(state);
  const id = trim(merchantId || payload.merchantId); const g = getMerchant(state, id); if (g.error) return g.error;
  const guard = requireMerchantAdmin(id, payload.actor); if (guard) return guard;
  const product = findProduct(state, id, payload.productId); if (!product) return fail('CHANNEL_PRODUCT_NOT_FOUND', '商品不存在或不属于该商家：' + String(payload.productId || ''));
  const at = nowOf(payload.now);
  let target = null;
  if (hasTaxValue(payload.id)) {
    target = g.merchant.taxConfigs.find((c) => c.id === trim(payload.id) && c.productId === product.productId) || null;
    if (!target) return fail('CHANNEL_TAX_CONFIG_NOT_FOUND', '税务配置不存在或不属于该商品：' + trim(payload.id));
  }
  const base = baseTaxOf(g.merchant, product); if (base.error) return base.error;
  const ref = target || base.value;
  const taxBasis = hasTaxValue(payload.taxBasis) ? payload.taxBasis : ref.taxBasis;
  if (['tax-included', 'tax-excluded'].indexOf(taxBasis) < 0) return fail('CHANNEL_TAX_CONFIG_INVALID', 'taxBasis 只能是 tax-included 或 tax-excluded', { field: 'taxBasis' });
  const out = { taxBasis };
  for (const k of ['nominalRateBp', 'actualRateBp', 'conversionRateBp']) {
    const raw = hasTaxValue(payload[k]) ? payload[k] : ref[k];
    const n = validTaxBp(raw);
    if (n === null) return fail('CHANNEL_TAX_CONFIG_INVALID', k + ' 需为 0–100000 的整数 bp', { field: k });
    out[k] = n;
  }
  let effectiveFrom;
  if (hasTaxValue(payload.effectiveFrom)) {
    if (typeof payload.effectiveFrom === 'boolean') return fail('CHANNEL_TAX_CONFIG_INVALID', 'effectiveFrom 需为非负毫秒时间戳', { field: 'effectiveFrom' });
    effectiveFrom = Number(payload.effectiveFrom);
    if (!Number.isFinite(effectiveFrom) || effectiveFrom < 0) return fail('CHANNEL_TAX_CONFIG_INVALID', 'effectiveFrom 需为非负毫秒时间戳', { field: 'effectiveFrom' });
  } else if (target) effectiveFrom = Number(target.effectiveFrom) || 0;
  else effectiveFrom = at; // 缺省：保存时刻起生效（不追溯历史订单）
  let effectiveTo = null;
  if (hasTaxValue(payload.effectiveTo)) {
    if (typeof payload.effectiveTo === 'boolean') return fail('CHANNEL_TAX_CONFIG_INVALID', 'effectiveTo 需为 null 或晚于 effectiveFrom 的毫秒时间戳', { field: 'effectiveTo' });
    effectiveTo = Number(payload.effectiveTo);
    if (!Number.isFinite(effectiveTo)) return fail('CHANNEL_TAX_CONFIG_INVALID', 'effectiveTo 需为 null 或晚于 effectiveFrom 的毫秒时间戳', { field: 'effectiveTo' });
    if (effectiveTo <= effectiveFrom) return fail('CHANNEL_TAX_CONFIG_INVALID', 'effectiveTo 必须晚于 effectiveFrom（生效窗口 [effectiveFrom, effectiveTo)）', { field: 'effectiveTo' });
  } else if (target && payload.effectiveTo === undefined) effectiveTo = target.effectiveTo === undefined ? null : target.effectiveTo;
  if (effectiveTo !== null && effectiveTo <= effectiveFrom) return fail('CHANNEL_TAX_CONFIG_INVALID', 'effectiveTo 必须晚于 effectiveFrom（生效窗口 [effectiveFrom, effectiveTo)）', { field: 'effectiveTo' });
  for (const c of g.merchant.taxConfigs) {
    if (target && c.id === target.id) continue;
    if (!c || c.productId !== product.productId) continue;
    if (overlaps(Number(c.effectiveFrom) || 0, c.effectiveTo === undefined ? null : c.effectiveTo, effectiveFrom, effectiveTo)) return fail('CHANNEL_TAX_CONFIG_CONFLICT', '同商品已存在生效期重叠的税务配置（' + c.id + '），请调整生效期或先修改/清除原配置');
  }
  const actor = payload.actor || id; const by = actorLabel(actor, id);
  let saved;
  if (target) {
    Object.assign(target, out, { effectiveFrom, effectiveTo, status: 'active', updatedAt: at, updatedBy: by });
    delete target.clearedAt; delete target.clearedBy;
    saved = target;
  } else {
    const seq = newSeq(state, 'taxConfig');
    saved = { id: 'taxcfg-' + seq, merchantId: id, productId: product.productId, ...out, effectiveFrom, effectiveTo, status: 'active', createdBy: by, createdAt: at, updatedAt: at, updatedBy: by };
    g.merchant.taxConfigs.push(saved);
  }
  g.merchant.updatedAt = at;
  audit(state, { actor, action: 'taxConfig.set', merchantId: id, target: saved.id, detail: { productId: product.productId, configId: saved.id, update: Boolean(target), ...out, effectiveFrom, effectiveTo }, at });
  return ok({ config: clone(saved) });
}
/** 清除商品当前生效/待生效的税配覆盖：历史窗口截断至清除时刻并保留记录，清除后回退商品固定税参/商家默认 */
export function clearProductTaxConfig(state, merchantId, productId, options = {}) {
  ensureStateDefaults(state);
  let opts = options === undefined || options === null ? {} : options;
  if (typeof opts === 'string') opts = { actor: opts };
  const id = trim(merchantId || opts.merchantId); const g = getMerchant(state, id); if (g.error) return g.error;
  const guard = requireMerchantAdmin(id, opts.actor); if (guard) return guard;
  const product = findProduct(state, id, productId || opts.productId); if (!product) return fail('CHANNEL_PRODUCT_NOT_FOUND', '商品不存在或不属于该商家：' + String(productId || ''));
  const at = nowOf(opts.atMs !== undefined ? opts.atMs : opts.now);
  const by = actorLabel(opts.actor, id); const clearedIds = [];
  for (const cfg of g.merchant.taxConfigs) {
    if (!cfg || cfg.productId !== product.productId) continue;
    if (cfg.status === 'cleared' || cfg.status === 'cancelled') continue;
    const end = cfg.effectiveTo === undefined || cfg.effectiveTo === null ? Infinity : Number(cfg.effectiveTo);
    if (!(end > at)) continue; // 已自然到期：属历史记录，不改动
    const from = Number(cfg.effectiveFrom) || 0;
    if (from >= at) { cfg.status = 'cancelled'; cfg.effectiveTo = from; } else { cfg.status = 'cleared'; cfg.effectiveTo = at; }
    cfg.clearedAt = at; cfg.clearedBy = by; cfg.updatedAt = at;
    clearedIds.push(cfg.id);
  }
  if (!clearedIds.length) return fail('CHANNEL_TAX_CONFIG_NOT_FOUND', '该商品没有可清除的生效/待生效税务覆盖配置');
  g.merchant.updatedAt = at;
  audit(state, { actor: opts.actor || id, action: 'taxConfig.clear', merchantId: id, target: product.productId, detail: { productId: product.productId, clearedIds: clone(clearedIds), clearedAt: at }, at });
  return ok({ cleared: true, productId: product.productId, merchantId: id, clearedCount: clearedIds.length, clearedIds: clone(clearedIds), configs: clone(g.merchant.taxConfigs.filter((c) => c && c.productId === product.productId)) });
}
/** 时点解析某商品税务口径：生效窗口内商品税配 > 商品固定税参 > 商家默认（逐项继承） */
export function resolveProductTax(state, merchantId, productId, atMs) {
  const id = trim(merchantId);
  const g = getMerchant(state, id); if (g.error) return g.error;
  const product = findProduct(state, id, productId); if (!product) return fail('CHANNEL_PRODUCT_NOT_FOUND', '商品不存在或不属于该商家：' + String(productId || ''));
  const at = atMs === undefined || atMs === null || atMs === '' ? Date.now() : Number(atMs);
  if (!Number.isFinite(at)) return fail('CHANNEL_TAX_CONFIG_INVALID', 'atMs 需为有效时间戳', { field: 'atMs' });
  const cfgs = (Array.isArray(g.merchant.taxConfigs) ? g.merchant.taxConfigs : []).filter((c) => c && c.productId === product.productId && inWindow(c, at));
  cfgs.sort((a, b) => ((Number(b.effectiveFrom) || 0) - (Number(a.effectiveFrom) || 0)) || ((Number(b.createdAt) || 0) - (Number(a.createdAt) || 0)));
  if (cfgs.length) {
    const c = cfgs[0];
    const n0 = validTaxBp(c.nominalRateBp); const n1 = validTaxBp(c.actualRateBp); const n2 = validTaxBp(c.conversionRateBp);
    if (['tax-included', 'tax-excluded'].indexOf(c.taxBasis) < 0 || n0 === null || n1 === null || n2 === null) return fail('CHANNEL_TAX_CONFIG_INVALID', '生效中的商品税务配置参数非法：' + c.id);
    return ok({ merchantId: id, productId: product.productId, atMs: at, taxBasis: c.taxBasis, nominalRateBp: n0, actualRateBp: n1, conversionRateBp: n2, source: 'product-config', configId: c.id, effectiveFrom: Number(c.effectiveFrom) || 0, effectiveTo: c.effectiveTo === undefined || c.effectiveTo === null ? null : Number(c.effectiveTo) });
  }
  const base = baseTaxOf(g.merchant, product); if (base.error) return base.error;
  return ok({ merchantId: id, productId: product.productId, atMs: at, taxBasis: base.value.taxBasis, nominalRateBp: base.value.nominalRateBp, actualRateBp: base.value.actualRateBp, conversionRateBp: base.value.conversionRateBp, source: base.explicit ? 'product' : 'merchant-default', configId: null, effectiveFrom: null, effectiveTo: null });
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
/**
 * 成员/操作员订单操作身份绑定（P1 最小权限补充）：
 * - 商家管理员可代为操作本商家订单（沿用既有管理能力）；
 * - 普通成员只能操作“本人的订单”（actor 为成员 id/subjectId；创建时 memberId 即本人）；
 * - 企业成员订单须由该成员名下 active 且具 purchase 权限的操作员发起（创建时另由 validatePurchaseOperator 校验 operatorUserId）；
 * - 其他成员、其他企业操作员、平台账号、跨商家、缺省 actor 一律 CHANNEL_FORBIDDEN，不能借同商家成员身份绕过。
 */
function requireMemberOperationActor(state, merchantId, member, actor, operationLabel) {
  if (isMerchantAdminActor(merchantId, actor)) return null;
  const forbidden = () => fail('CHANNEL_FORBIDDEN', '仅' + (operationLabel || '订单') + '所属成员本人、该成员已授权采购操作员或商家管理员可操作（其他成员/操作员/平台/其他商家/缺省 actor 均不可）');
  if (actor === undefined || actor === null || actor === '' || isPlatformActor(actor) || !member) return forbidden();
  const opAllowed = (uid) => Boolean((state.operators || []).find((o) => o.merchantId === merchantId && o.memberId === member.id && o.operatorUserId === uid && o.status === 'active' && Array.isArray(o.permissionScope) && o.permissionScope.indexOf('purchase') >= 0));
  if (typeof actor === 'string') {
    if (actor === member.id || actor === member.subjectId) return null;
    if (opAllowed(actor)) return null;
    return forbidden();
  }
  if (typeof actor === 'object') {
    if (actor.merchantId && actor.merchantId !== merchantId) return forbidden();
    const mid = actor.memberId || actor.memberSubjectId || '';
    if (mid) return (mid === member.id || mid === member.subjectId) ? null : forbidden();
    const uid = actor.operatorUserId || actor.userId || '';
    if (!uid || uid === merchantId) return forbidden();
    if (uid === member.id || uid === member.subjectId) return null;
    return opAllowed(uid) ? null : forbidden();
  }
  return forbidden();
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
  const actorBind = requireMemberOperationActor(state, merchantId, member, payload.actor, '采购单创建'); if (actorBind) return actorBind;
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
    // 下单时点解析生效税务配置（商品税配覆盖 [effectiveFrom,effectiveTo) > 商品固定字段 > 商家默认），并写入订单行快照
    const taxRes = resolveProductTax(state, merchantId, product.productId, at); if (!taxRes.ok) return taxRes;
    const taxCfg = taxRes.data;
    temps.push({ lineId: 'L' + (i + 1), product, qty, price: price.data, grossCents, lineDiscount, netBeforeOrderDiscount: grossCents - lineDiscount, taxCfg, taxMeta: { taxSource: taxCfg.source, taxConfigId: taxCfg.configId || null, taxConfigEffectiveFrom: taxCfg.effectiveFrom === undefined ? null : taxCfg.effectiveFrom, taxConfigEffectiveTo: taxCfg.effectiveTo === undefined ? null : taxCfg.effectiveTo } });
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
      taxSource: t.taxMeta.taxSource, taxConfigId: t.taxMeta.taxConfigId, taxConfigEffectiveFrom: t.taxMeta.taxConfigEffectiveFrom, taxConfigEffectiveTo: t.taxMeta.taxConfigEffectiveTo,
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
  audit(state, { actor: payload.actor || member.id, action: 'order.create', merchantId, target: orderId, detail: { memberId: member.id, operatorUserId: order.operatorUserId, items: items.map((x) => ({ lineId: x.lineId, productId: x.productId, qty: x.qty, channelUnitPriceCents: x.channelUnitPriceCents, priceSource: x.priceSource, taxSource: x.taxSource, taxConfigId: x.taxConfigId, rebateRateBp: x.rebateRateBp, rebateSource: x.rebateSource })), totalGrossCents: order.totalGrossCents, orderDiscountCents: Number(orderDiscountCents) || 0 }, at });
  return ok({ order: clone(order) });
}
export function payOrder(state, orderId, payload = {}) {
  const order = findOrder(state, orderId); if (!order) return fail('CHANNEL_ORDER_NOT_FOUND', '渠道采购单不存在');
  if (payload.merchantId && payload.merchantId !== order.merchantId) return fail('CHANNEL_FORBIDDEN', '跨商家访问采购单被拒绝');
  const guard = guardActor(state, order.merchantId, payload.actor); if (guard) return guard;
  const orderMember = findMember(state, order.merchantId, order.memberId);
  const actorBind = requireMemberOperationActor(state, order.merchantId, orderMember, payload.actor, '订单支付'); if (actorBind) return actorBind;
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
  const orderMember = findMember(state, order.merchantId, order.memberId);
  const actorBind = requireMemberOperationActor(state, order.merchantId, orderMember, payload.actor, '订单取消'); if (actorBind) return actorBind;
  if (order.status === 'cancelled') return ok({ order: clone(order), already: true });
  if (order.status !== 'pending-payment') return fail('CHANNEL_ORDER_STATE', '仅未支付采购单可取消（当前状态：' + order.status + '）');
  const at = nowOf(payload.now); order.status = 'cancelled'; order.cancelledAt = at; order.updatedAt = at;
  audit(state, { actor: payload.actor || order.memberId, action: 'order.cancel', merchantId: order.merchantId, target: order.id, detail: { reason: trim(payload.reason) || '' }, at });
  return ok({ order: clone(order), already: false });
}

/* ============================== 返点状态流转 / 批量结算 ============================== */
function actorGuardRebate(state, rebate, payload) {
  if (payload.merchantId && payload.merchantId !== rebate.merchantId) return fail('CHANNEL_FORBIDDEN', '跨商家访问返点流水被拒绝');
  return requireMerchantAdmin(rebate.merchantId, payload.actor);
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
  ensureStateDefaults(state);
  const at = nowOf(payload.now); const batchId = trim(payload.batchId) || ('BATCH-' + new Date(at).toISOString().slice(0, 10));
  const merchant = state.merchants[rb.merchantId];
  const recorded = recordSettlementBatch(state, merchant, [rb], { batchId, at, actor: payload.actor || rb.merchantId });
  rb.status = 'settled';
  audit(state, { actor: payload.actor || rb.merchantId, action: 'rebate.settle', merchantId: rb.merchantId, target: rb.id, detail: { amountCents: rb.amountCents, batchId, referrerMemberId: rb.referrerMemberId, cycle: recorded.batch.cycle, method: recorded.batch.method }, at });
  return ok({ rebate: clone(rb), batchId, batch: clone(recorded.batch), already: false });
}
/** 写入/合并结算批次快照：批次、周期、方式、备注、笔数、金额、操作人、时间、逐条明细；结算配置在结算时点快照，后续改配置不影响历史 */
function recordSettlementBatch(state, merchant, targets, { batchId, at, actor }) {
  const settledBy = actorLabel(actor, merchant.merchantId);
  const cfg = settlementConfigOf(merchant);
  const configSnapshot = { cycle: cfg.cycle, method: cfg.method, notes: cfg.notes, allowReferralChangeRequest: cfg.allowReferralChangeRequest };
  const entries = [];
  let sum = 0;
  for (const rb of targets) {
    rb.status = 'settled'; rb.settlementBatchId = batchId; rb.settledAt = at; rb.updatedAt = at; rb.settledBy = settledBy;
    rb.settlementSnapshot = { batchId, cycle: cfg.cycle, method: cfg.method, notes: cfg.notes, settledAt: at, settledBy };
    entries.push({ rebateId: rb.id, orderId: rb.orderId, orderItemId: rb.orderItemId, referrerMemberId: rb.referrerMemberId, amountCents: rb.amountCents, settledAt: at, cycle: cfg.cycle, method: cfg.method, notes: cfg.notes });
    sum += rb.amountCents;
  }
  state.settlementBatches = Array.isArray(state.settlementBatches) ? state.settlementBatches : [];
  let batch = state.settlementBatches.find((b) => b && b.merchantId === merchant.merchantId && b.batchId === batchId) || null;
  if (batch) {
    // 同 batchId 再次结算：合并入同一批次，保留首次创建时间/操作人，追加明细并累计，不覆盖历史
    for (const e of entries) { if (batch.rebateIds.indexOf(e.rebateId) < 0) { batch.rebateIds.push(e.rebateId); batch.entries.push(e); batch.totalCents += e.amountCents; } }
    batch.count = batch.rebateIds.length; batch.settledAt = at; batch.settledBy = settledBy; batch.updatedAt = at; batch.cycle = cfg.cycle; batch.method = cfg.method; batch.notes = cfg.notes; batch.configSnapshot = configSnapshot;
  } else {
    batch = { batchId, merchantId: merchant.merchantId, rebateIds: entries.map((e) => e.rebateId), count: entries.length, totalCents: sum, cycle: cfg.cycle, method: cfg.method, notes: cfg.notes, configSnapshot, entries, settledAt: at, settledBy, createdAt: at, updatedAt: at };
    state.settlementBatches.push(batch);
  }
  return { batch, totalCents: sum };
}
export function settleRebates(state, merchantId, rebateIds, payload = {}) {
  let mid = merchantId; let ids = rebateIds; let opts = payload;
  if (merchantId && typeof merchantId === 'object') { opts = merchantId; mid = opts.merchantId; ids = opts.rebateIds || opts.ids; }
  else if (rebateIds && typeof rebateIds === 'object' && !Array.isArray(rebateIds)) { opts = rebateIds; ids = opts.rebateIds || opts.ids; }
  mid = trim(mid);
  const g = getMerchant(state, mid); if (g.error) return g.error;
  const guard = requireMerchantAdmin(mid, opts.actor); if (guard) return guard;
  ensureStateDefaults(state);
  let targets;
  if (Array.isArray(ids)) { targets = []; const seen = new Set(); for (const id of ids) { const key = String(id === undefined || id === null ? '' : id); if (seen.has(key)) continue; seen.add(key); const rb = findRebate(state, id); if (!rb || rb.merchantId !== mid) return fail('CHANNEL_REBATE_NOT_FOUND', '返点流水不存在或不属于该商家：' + id); if (rb.type !== 'referral-l1' || rb.status !== 'pending-settle') return fail('CHANNEL_REBATE_STATE', '返点 ' + id + ' 当前不可结算（' + rb.type + '/' + rb.status + '）'); targets.push(rb); } }
  else targets = (state.rebates || []).filter((r) => r.merchantId === mid && r.type === 'referral-l1' && r.status === 'pending-settle');
  const at = nowOf(opts.now); const batchId = trim(opts.batchId) || ('BATCH-' + new Date(at).toISOString().slice(0, 10)); const settled = [];
  if (!targets.length) return ok({ settled: [], batchId, count: 0, totalCents: 0, batch: null, already: false });
  const recorded = recordSettlementBatch(state, g.merchant, targets, { batchId, at, actor: opts.actor || mid });
  for (const rb of targets) { settled.push(clone(rb)); audit(state, { actor: opts.actor || mid, action: 'rebate.settle', merchantId: mid, target: rb.id, detail: { amountCents: rb.amountCents, batchId, referrerMemberId: rb.referrerMemberId, batch: true, cycle: recorded.batch.cycle, method: recorded.batch.method }, at }); }
  return ok({ settled, batchId, count: settled.length, totalCents: recorded.totalCents, batch: clone(recorded.batch), already: false });
}

/* ============================== 退款 / 返点冲正（按原订单快照） ============================== */
/**
 * 退款权限（P1 修复的“冻结/结算/退款按既有契约+最小权限”部分）：
 * - 商家管理员：可对本商家订单做全额/部分退款（沿用既有商家后台契约）；
 * - 成员本人 / 同成员已授权且具采购权限的操作员：仅可对“自己的订单”发起全额退款（保留成员中心「成员侧演示全额退款」合法能力）；
 * - 其他成员、无采购权限或已撤销的操作员、平台账号、其他商家：一律 CHANNEL_FORBIDDEN。
 */
function canSelfFullRefund(state, order, actor) {
  if (actor === undefined || actor === null || actor === '' || isPlatformActor(actor)) return false;
  const member = findMember(state, order.merchantId, order.memberId);
  if (!member) return false;
  const opAllowed = (operatorUserId) => {
    const op = (state.operators || []).find((o) => o.merchantId === order.merchantId && o.memberId === member.id && o.operatorUserId === operatorUserId && o.status === 'active');
    return Boolean(op && Array.isArray(op.permissionScope) && op.permissionScope.indexOf('purchase') >= 0);
  };
  if (typeof actor === 'string') {
    if (actor === member.id || actor === member.subjectId) return true;
    if (actor === order.merchantId) return false; // 管理员走 isMerchantAdminActor 分支
    return opAllowed(actor);
  }
  if (typeof actor === 'object') {
    if (actor.merchantId && actor.merchantId !== order.merchantId) return false;
    const mid = actor.memberId || actor.memberSubjectId || '';
    if (mid) return mid === member.id || mid === member.subjectId;
    const uid = actor.operatorUserId || actor.userId || '';
    if (!uid) return false;
    if (uid === member.id || uid === member.subjectId) return true;
    return opAllowed(uid);
  }
  return false;
}
export function refundOrder(state, orderId, payload = {}) {
  const order = findOrder(state, orderId); if (!order) return fail('CHANNEL_ORDER_NOT_FOUND', '渠道采购单不存在');
  if (payload.merchantId && payload.merchantId !== order.merchantId) return fail('CHANNEL_FORBIDDEN', '跨商家退款被拒绝');
  const refundAdmin = isMerchantAdminActor(order.merchantId, payload.actor);
  const refundTypeEarly = payload.type === 'full' ? 'full' : (payload.type === 'partial' ? 'partial' : '');
  if (!refundAdmin) {
    if (!canSelfFullRefund(state, order, payload.actor)) return fail('CHANNEL_FORBIDDEN', '仅商家管理员可退款；成员仅可全额退款本人订单（企业成员须由已授权采购操作员操作）');
    if (refundTypeEarly !== 'full') return fail('CHANNEL_FORBIDDEN', '成员/操作员仅可对本人订单发起全额退款；部分退款需商家管理员操作');
  }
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

/* ============================== 异常检测（订单 / 返点 / 隔离） ============================== */
const PAID_ORDER_STATUSES = ['paid', 'partially-refunded', 'refunded'];
export function detectAnomalies(state) {
  const orders = []; const rebates = []; const isolation = [];
  const st = state || {};
  const merchants = st.merchants || {};
  const members = Array.isArray(st.members) ? st.members : [];
  const catalog = Array.isArray(st.catalog) ? st.catalog : [];
  const ordersArr = Array.isArray(st.orders) ? st.orders : [];
  const rebatesArr = Array.isArray(st.rebates) ? st.rebates : [];
  const findM = (mid, key) => members.find((m) => m.merchantId === mid && (m.id === key || m.subjectId === key)) || null;
  const hasProduct = (mid, pid) => catalog.some((p) => p.merchantId === mid && p.productId === pid);
  const validMerchants = new Set(Object.keys(merchants));
  const addIso = (merchantId, code, entity, entityId, message) => isolation.push({ merchantId: merchantId || '', code, entity, entityId: String(entityId === undefined || entityId === null ? '' : entityId), message });
  const addOrder = (o, code, message) => orders.push({ merchantId: o.merchantId || '', orderId: String(o.id || ''), code, message });
  const addRebate = (r, code, message) => rebates.push({ merchantId: r.merchantId || '', rebateId: String(r.id || ''), orderId: String(r.orderId || ''), code, message });
  /* --- 隔离检查：跨商家引用 / 孤儿记录 --- */
  for (const m of members) if (!validMerchants.has(m.merchantId)) addIso(m.merchantId, 'ORPHAN_MEMBER', 'member', m.id, '成员归属的商家不存在');
  for (const op of st.operators || []) {
    if (!validMerchants.has(op.merchantId)) { addIso(op.merchantId, 'ORPHAN_OPERATOR', 'operator', op.id, '操作员归属商家不存在'); continue; }
    if (!members.some((m) => m.merchantId === op.merchantId && m.id === op.memberId)) addIso(op.merchantId, 'ORPHAN_OPERATOR_MEMBER', 'operator', op.id, '操作员关联的企业成员不存在于本商家');
  }
  for (const l of st.levels || []) if (!validMerchants.has(l.merchantId)) addIso(l.merchantId, 'ORPHAN_LEVEL', 'level', l.id, '等级归属商家不存在');
  for (const r of st.priceRules || []) {
    if (!validMerchants.has(r.merchantId)) { addIso(r.merchantId, 'ORPHAN_PRICE_RULE', 'priceRule', r.id, '价格规则商家不存在'); continue; }
    if (!hasProduct(r.merchantId, r.productId)) addIso(r.merchantId, 'ISOLATION_PRICE_RULE_PRODUCT', 'priceRule', r.id, '价格规则引用非本商家或不存在的商品 ' + r.productId);
    if (r.memberId && !findM(r.merchantId, r.memberId)) addIso(r.merchantId, 'ISOLATION_PRICE_RULE_MEMBER', 'priceRule', r.id, '价格规则引用非本商家或不存在的成员 ' + r.memberId);
    if (r.levelId && !(st.levels || []).some((l) => l.merchantId === r.merchantId && l.id === r.levelId)) addIso(r.merchantId, 'ISOLATION_PRICE_RULE_LEVEL', 'priceRule', r.id, '价格规则引用非本商家或不存在的等级 ' + r.levelId);
  }
  for (const r of st.rebateRules || []) {
    if (!validMerchants.has(r.merchantId)) { addIso(r.merchantId, 'ORPHAN_REBATE_RULE', 'rebateRule', r.id, '返点规则商家不存在'); continue; }
    if (r.memberId && !findM(r.merchantId, r.memberId)) addIso(r.merchantId, 'ISOLATION_REBATE_RULE_MEMBER', 'rebateRule', r.id, '返点规则引用非本商家或不存在的成员 ' + r.memberId);
    if (r.levelId && !(st.levels || []).some((l) => l.merchantId === r.merchantId && l.id === r.levelId)) addIso(r.merchantId, 'ISOLATION_REBATE_RULE_LEVEL', 'rebateRule', r.id, '返点规则引用非本商家或不存在的等级 ' + r.levelId);
  }
  for (const r of st.referrals || []) {
    if (!validMerchants.has(r.merchantId)) { addIso(r.merchantId, 'ORPHAN_REFERRAL', 'referral', r.id, '推荐关系商家不存在'); continue; }
    if (!findM(r.merchantId, r.referrerMemberId)) addIso(r.merchantId, 'ISOLATION_REFERRAL_REFERRER', 'referral', r.id, '推荐关系推荐人不属于该商家或不存在 ' + r.referrerMemberId);
    if (!findM(r.merchantId, r.referredMemberId)) addIso(r.merchantId, 'ISOLATION_REFERRAL_REFERRED', 'referral', r.id, '推荐关系被推荐人不属于该商家或不存在 ' + r.referredMemberId);
  }
  for (const m of Object.values(merchants)) for (const c of (m && Array.isArray(m.taxConfigs) ? m.taxConfigs : [])) {
    if (!hasProduct(m.merchantId, c.productId)) addIso(m.merchantId, 'ISOLATION_TAX_CONFIG_PRODUCT', 'taxConfig', c.id, '商品税配引用非本商家或不存在的商品 ' + c.productId);
  }
  for (const b of st.settlementBatches || []) {
    if (!validMerchants.has(b.merchantId)) { addIso(b.merchantId, 'ORPHAN_SETTLEMENT_BATCH', 'settlementBatch', b.batchId, '结算批次商家不存在'); continue; }
    for (const id of (Array.isArray(b.rebateIds) ? b.rebateIds : [])) {
      const rb = rebatesArr.find((x) => x.id === id);
      if (!rb) addIso(b.merchantId, 'ORPHAN_SETTLEMENT_BATCH_REBATE', 'settlementBatch', b.batchId + ':' + id, '结算批次引用不存在的返点流水 ' + id);
      else if (rb.merchantId !== b.merchantId) addIso(b.merchantId, 'ISOLATION_SETTLEMENT_BATCH_REBATE', 'settlementBatch', b.batchId + ':' + id, '结算批次引用其他商家的返点流水 ' + id);
    }
  }
  for (const rf of st.refunds || []) {
    if (!validMerchants.has(rf.merchantId)) { addIso(rf.merchantId, 'ORPHAN_REFUND', 'refund', rf.refundId || rf.id, '退款记录商家不存在'); continue; }
    const o = ordersArr.find((x) => x.id === rf.orderId);
    if (!o) addIso(rf.merchantId, 'ORPHAN_REFUND_ORDER', 'refund', rf.refundId || rf.id, '退款记录关联订单不存在 ' + rf.orderId);
    else if (o.merchantId !== rf.merchantId) addIso(rf.merchantId, 'ISOLATION_REFUND_ORDER', 'refund', rf.refundId || rf.id, '退款记录与订单分属不同商家');
  }
  for (const rr of st.referralRequests || []) {
    if (!validMerchants.has(rr.merchantId)) { addIso(rr.merchantId, 'ORPHAN_REFERRAL_REQUEST', 'referralRequest', rr.id, '推荐变更申请商家不存在'); continue; }
    if (!findM(rr.merchantId, rr.memberId)) addIso(rr.merchantId, 'ORPHAN_REFERRAL_REQUEST_MEMBER', 'referralRequest', rr.id, '推荐变更申请成员不属于该商家或不存在 ' + rr.memberId);
    if (rr.requestedReferrerMemberId && !findM(rr.merchantId, rr.requestedReferrerMemberId)) addIso(rr.merchantId, 'ISOLATION_REFERRAL_REQUEST_REFERRER', 'referralRequest', rr.id, '推荐变更申请的新推荐人不属于该商家或不存在 ' + rr.requestedReferrerMemberId);
  }
  /* --- 订单金额一致性 / 状态一致性 --- */
  for (const o of ordersArr) {
    if (!validMerchants.has(o.merchantId)) { addIso(o.merchantId, 'ORPHAN_ORDER', 'order', o.id, '订单归属商家不存在'); continue; }
    if (!findM(o.merchantId, o.memberId)) addIso(o.merchantId, 'ORPHAN_ORDER_MEMBER', 'order', o.id, '订单成员不属于该商家或不存在：' + o.memberId);
    if (o.operatorUserId && !(st.operators || []).some((op) => op.merchantId === o.merchantId && op.memberId === o.memberId && op.operatorUserId === o.operatorUserId)) addIso(o.merchantId, 'ORPHAN_ORDER_OPERATOR', 'order', o.id, '订单操作员授权记录不属于该成员/商家：' + o.operatorUserId);
    const items = Array.isArray(o.items) ? o.items : [];
    const sum = (fn) => items.reduce((s, x) => s + (Number(fn(x)) || 0), 0);
    if (!isInt(o.totalGrossCents) || o.totalGrossCents < 0) addOrder(o, 'ORDER_AMOUNT_INVALID', '订单含税成交额非法');
    if (o.totalGrossCents !== sum((x) => x.grossIncludedCents)) addOrder(o, 'ORDER_TOTAL_MISMATCH', '订单含税成交额与行合计不一致');
    if (o.excludedTotalCents !== sum((x) => x.excludedCents)) addOrder(o, 'ORDER_EXCLUDED_MISMATCH', '订单不含税合计与行合计不一致');
    if (o.taxCents !== sum((x) => x.taxCents)) addOrder(o, 'ORDER_TAX_MISMATCH', '订单税额与行合计不一致');
    if (o.discountTotalCents !== sum((x) => x.discountCents)) addOrder(o, 'ORDER_DISCOUNT_MISMATCH', '订单优惠合计与行合计不一致');
    if ((Number(o.refundedNetGrossCents) || 0) !== sum((x) => x.refundedNetGrossCents || 0)) addOrder(o, 'ORDER_REFUND_TOTAL_MISMATCH', '订单已退净额与行合计不一致');
    if ((Number(o.reversedRebateCents) || 0) !== sum((x) => x.reversedRebateCents || 0)) addOrder(o, 'ORDER_REVERSAL_TOTAL_MISMATCH', '订单已冲正返点与行合计不一致');
    for (const it of items) {
      if (!hasProduct(o.merchantId, it.productId)) addIso(o.merchantId, 'ISOLATION_ORDER_PRODUCT', 'order', o.id + ':' + it.lineId, '订单行引用非本商家或不存在的商品 ' + it.productId);
      if (!isInt(it.grossCents) || !isInt(it.discountCents) || !isInt(it.netGrossCents) || it.grossCents < 0 || it.discountCents < 0 || it.netGrossCents < 0) addOrder(o, 'ORDER_LINE_AMOUNT_INVALID', '订单行金额非法 ' + it.lineId);
      else {
        if (it.discountCents > it.grossCents) addOrder(o, 'ORDER_LINE_DISCOUNT_INVALID', '订单行优惠超过行原价 ' + it.lineId);
        if (it.grossCents !== it.channelUnitPriceCents * it.qty) addOrder(o, 'ORDER_LINE_GROSS_MISMATCH', '订单行原价 ≠ 渠道单价×数量 ' + it.lineId);
        if (it.netGrossCents !== it.grossCents - it.discountCents) addOrder(o, 'ORDER_LINE_NET_MISMATCH', '订单行净额 ≠ 原价−优惠 ' + it.lineId);
      }
      if (it.excludedCents + it.taxCents !== it.grossIncludedCents) addOrder(o, 'ORDER_TAX_SPLIT_MISMATCH', '订单行不含税+税额 ≠ 含税成交额 ' + it.lineId);
      if ((Number(it.refundedNetGrossCents) || 0) > it.netGrossCents || (Number(it.refundedNetGrossCents) || 0) < 0) addOrder(o, 'ORDER_REFUND_EXCEEDS', '订单行已退净额超过净额 ' + it.lineId);
      if ((Number(it.refundedQty) || 0) > it.qty || (Number(it.refundedQty) || 0) < 0) addOrder(o, 'ORDER_REFUND_QTY_EXCEEDS', '订单行已退数量超过数量 ' + it.lineId);
      if ((Number(it.reversedRebateCents) || 0) > (Number(it.rebateAmountCents) || 0) || (Number(it.reversedRebateCents) || 0) < 0) addOrder(o, 'ORDER_REVERSAL_EXCEEDS', '订单行已冲正返点超过返点金额 ' + it.lineId);
    }
    if (PAID_ORDER_STATUSES.indexOf(o.status) >= 0) { if (!o.paidAt || !o.paymentRef) addOrder(o, 'ORDER_PAYMENT_SNAPSHOT_MISSING', '已支付订单缺少支付时间/支付流水'); }
    else if (o.status === 'pending-payment' || o.status === 'cancelled') { if (o.paidAt || o.paymentRef) addOrder(o, 'ORDER_STATE_MISMATCH', '未支付/已取消订单不应有支付时间或支付流水'); }
    else addOrder(o, 'ORDER_STATUS_INVALID', '未知订单状态：' + o.status);
    const refunded = Number(o.refundedNetGrossCents) || 0;
    const remaining = items.reduce((s, x) => s + Math.max(0, (x.netGrossCents || 0) - (x.refundedNetGrossCents || 0)), 0);
    if (o.status === 'paid' && refunded > 0) addOrder(o, 'ORDER_STATUS_MISMATCH', '已支付订单存在退款净额但状态未更新');
    if (o.status === 'refunded' && remaining > 0) addOrder(o, 'ORDER_STATUS_MISMATCH', '已退款订单仍有未退净额');
    if (o.status === 'partially-refunded' && (refunded <= 0 || remaining <= 0)) addOrder(o, 'ORDER_STATUS_MISMATCH', '部分退款订单的退款/剩余净额矛盾');
  }
  /* --- 返点金额一致性 / 冲正完整性 --- */
  const seenKeys = new Set();
  for (const r of rebatesArr) {
    if (!validMerchants.has(r.merchantId)) { addIso(r.merchantId, 'ORPHAN_REBATE', 'rebate', r.id, '返点归属商家不存在'); continue; }
    const o = ordersArr.find((x) => x.id === r.orderId);
    if (!o) addIso(r.merchantId, 'ORPHAN_REBATE_ORDER', 'rebate', r.id, '返点关联订单不存在 ' + r.orderId);
    else if (o.merchantId !== r.merchantId) addIso(r.merchantId, 'ISOLATION_REBATE_ORDER', 'rebate', r.id, '返点与订单分属不同商家');
    if (!findM(r.merchantId, r.referrerMemberId)) addIso(r.merchantId, 'ISOLATION_REBATE_REFERRER', 'rebate', r.id, '返点推荐人不属于该商家或不存在 ' + r.referrerMemberId);
    if (r.type === 'referral-l1') {
      if (seenKeys.has(r.idempotencyKey)) addRebate(r, 'REBATE_DUPLICATE_IDEMPOTENCY', '返点幂等键重复：' + r.idempotencyKey);
      seenKeys.add(r.idempotencyKey);
      if (!isInt(r.amountCents) || r.amountCents < 0) addRebate(r, 'REBATE_AMOUNT_INVALID', '返点金额非法');
      else { const expected = Math.round((Number(r.baseCents) || 0) * (Number(r.rateBp) || 0) / 10000); if (r.amountCents !== expected) addRebate(r, 'REBATE_AMOUNT_MISMATCH', '返点金额 ' + r.amountCents + ' 与基数×比例应得 ' + expected + ' 不一致'); }
      if (!isInt(r.reversedCents) || r.reversedCents < 0 || r.reversedCents > r.amountCents) addRebate(r, 'REBATE_REVERSED_EXCEEDS', '已冲正金额超过原返点或非法');
      if (r.status === 'settled' && (!r.settlementBatchId || !r.settledAt)) addRebate(r, 'REBATE_SETTLEMENT_SNAPSHOT_MISSING', '已结算返点缺少结算批次/结算时间');
      if (r.status === 'reversed' && (Number(r.reversedCents) || 0) < r.amountCents) addRebate(r, 'REBATE_STATUS_MISMATCH', '已冲正状态但冲正金额未覆盖原返点');
    } else if (r.type === 'reversal') {
      if (!isInt(r.amountCents) || r.amountCents >= 0) addRebate(r, 'REVERSAL_AMOUNT_INVALID', '负向冲正金额必须为负整数分');
      if (!r.reversalOfId) addRebate(r, 'REVERSAL_ORIGIN_MISSING', '冲正记录缺少原返点 ID');
      const orig = rebatesArr.find((x) => x.id === r.reversalOfId);
      if (!orig) addIso(r.merchantId, 'ORPHAN_REVERSAL_ORIGIN', 'rebate', r.id, '冲正记录指向不存在的原返点 ' + r.reversalOfId);
      else if (orig.merchantId !== r.merchantId) addIso(r.merchantId, 'ISOLATION_REVERSAL_ORIGIN', 'rebate', r.id, '冲正记录与原返点分属不同商家');
      else if (Math.abs(r.amountCents) > orig.amountCents) addRebate(r, 'REVERSAL_EXCEEDS_ORIGINAL', '单条冲正超过原返点金额');
    } else addRebate(r, 'REBATE_TYPE_INVALID', '未知返点类型：' + r.type);
  }
  for (const orig of rebatesArr) if (orig.type === 'referral-l1') {
    const revs = rebatesArr.filter((x) => x.type === 'reversal' && x.reversalOfId === orig.id);
    const revSum = revs.reduce((s, x) => s + Math.abs(Number(x.amountCents) || 0), 0);
    if (revSum !== (Number(orig.reversedCents) || 0)) addRebate(orig, 'REBATE_REVERSAL_SUM_MISMATCH', '原返点已冲正 ' + orig.reversedCents + ' 与冲正记录合计 ' + revSum + ' 不一致');
    if (revSum > orig.amountCents) addRebate(orig, 'REBATE_OVER_REVERSED', '冲正记录合计超过原返点金额');
  }
  return { orders, rebates, isolation };
}
function buildMerchantSummary(state, merchantId, anomalies) {
  const own = (arr) => (arr || []).filter((x) => x.merchantId === merchantId);
  const members = own(state.members); const orders = own(state.orders); const rebates = own(state.rebates);
  const paidOrders = orders.filter((o) => PAID_ORDER_STATUSES.indexOf(o.status) >= 0);
  const sum = (arr, fn) => arr.reduce((s, x) => s + (Number(fn(x)) || 0), 0);
  const memberStatusCounts = { pending: 0, active: 0, paused: 0, terminated: 0 };
  for (const m of members) memberStatusCounts[m.status] = (memberStatusCounts[m.status] || 0) + 1;
  const orderStatusCounts = { 'pending-payment': 0, paid: 0, cancelled: 0, 'partially-refunded': 0, refunded: 0 };
  for (const o of orders) orderStatusCounts[o.status] = (orderStatusCounts[o.status] || 0) + 1;
  const originals = rebates.filter((r) => r.type === 'referral-l1'); const reversals = rebates.filter((r) => r.type === 'reversal');
  const rebateByStatus = {};
  for (const st of ['pending-confirm', 'pending-settle', 'settled', 'reversed', 'cancelled']) { const list = originals.filter((r) => r.status === st); rebateByStatus[st] = { count: list.length, cents: sum(list, (r) => r.amountCents) }; }
  const rebateGrossCents = sum(originals, (r) => r.amountCents);
  const reversalCents = sum(reversals, (r) => Math.abs(r.amountCents));
  const rebateNetCents = rebateGrossCents - reversalCents;
  const recoveryList = reversals.filter((r) => r.recoveryReceivable);
  const recoveryReceivableCents = sum(recoveryList, (r) => Math.abs(r.amountCents));
  const priceSourceDistribution = { special: 0, level: 0, 'merchant-default': 0 };
  for (const o of paidOrders) for (const it of (o.items || [])) { const key = it.priceSource === 'special' || it.priceSource === 'level' ? it.priceSource : 'merchant-default'; priceSourceDistribution[key] += 1; }
  const batches = own(state.settlementBatches);
  const ais = anomalies ? anomalies.isolation.filter((x) => x.merchantId === merchantId) : [];
  const ao = anomalies ? anomalies.orders.filter((x) => x.merchantId === merchantId) : [];
  const ar = anomalies ? anomalies.rebates.filter((x) => x.merchantId === merchantId) : [];
  const gmvCents = sum(paidOrders, (o) => o.totalGrossCents); const excludedCents = sum(paidOrders, (o) => o.excludedTotalCents); const taxCents = sum(paidOrders, (o) => o.taxCents); const discountCents = sum(paidOrders, (o) => o.discountTotalCents); const refundedCents = sum(paidOrders, (o) => o.refundedNetGrossCents); const reversedRebateCents = sum(paidOrders, (o) => o.reversedRebateCents);
  return {
    members: members.length, pending: memberStatusCounts.pending, active: memberStatusCounts.active, paused: memberStatusCounts.paused, terminated: memberStatusCounts.terminated, memberStatusCounts,
    effectiveReferralCount: own(state.referrals).filter((r) => r.status === 'active').length,
    orders: orders.length, paidOrderCount: paidOrders.length, orderStatusCounts,
    gmvCents, excludedCents, taxCents, discountCents, refundedCents, reversedRebateCents,
    orderMetrics: { total: orders.length, paid: paidOrders.length, pendingPayment: orderStatusCounts['pending-payment'], cancelled: orderStatusCounts.cancelled, partiallyRefunded: orderStatusCounts['partially-refunded'], refunded: orderStatusCounts.refunded, gmvCents, excludedCents, taxCents, discountCents, refundedCents, reversedRebateCents },
    rebates: rebates.length, pendingConfirmCents: rebates.filter((r) => r.status === 'pending-confirm').reduce((s, r) => s + r.amountCents, 0), pendingSettleCents: rebates.filter((r) => r.status === 'pending-settle').reduce((s, r) => s + r.amountCents, 0), settledCents: rebates.filter((r) => r.status === 'settled').reduce((s, r) => s + r.amountCents, 0),
    rebateByStatus, rebateGrossCents, reversalCents, rebateNetCents, reversalCount: reversals.length, recoveryReceivableCents, recoveryReceivableCount: recoveryList.length,
    priceSourceDistribution, priceSourceLineCount: priceSourceDistribution.special + priceSourceDistribution.level + priceSourceDistribution['merchant-default'],
    settlementBatchCount: batches.length, settlementBatchTotalCents: sum(batches, (b) => b.totalCents),
    anomalyOrderCount: ao.length, anomalyRebateCount: ar.length, anomalyIsolationCount: ais.length, anomalyCount: ao.length + ar.length + ais.length,
  };
}
/* ============================== 查询（商家后台 / 成员中心） ============================== */
export function getMerchantDashboard(state, merchantId, actor) {
  ensureStateDefaults(state);
  const g = getMerchant(state, merchantId); if (g.error) return g.error;
  const guard = guardActor(state, merchantId, actor); if (guard) return guard;
  const own = (arr) => (arr || []).filter((x) => x.merchantId === merchantId).map(clone);
  const members = own(state.members); const rebates = own(state.rebates);
  const anomalies = detectAnomalies(state);
  const mine = (x) => x.merchantId === merchantId;
  return ok({
    merchant: clone(g.merchant), taxDefaults: clone(g.merchant.taxDefaults), defaultRebateRateBp: g.merchant.defaultRebateRateBp,
    taxConfigs: clone(g.merchant.taxConfigs || []), settlementConfig: clone(settlementConfigOf(g.merchant)), settlementBatches: own(state.settlementBatches), referralRequests: own(state.referralRequests),
    catalog: own(state.catalog), members, pendingMembers: members.filter((m) => m.status === 'pending'), activeMembers: members.filter((m) => m.status === 'active'),
    operators: own(state.operators), levels: own(state.levels), priceRules: own(state.priceRules), rebateRules: own(state.rebateRules), referrals: own(state.referrals),
    rebates, refunds: own(state.refunds), orders: own(state.orders), audit: own(state.audit),
    anomalies: { orders: anomalies.orders.filter(mine).map(clone), rebates: anomalies.rebates.filter(mine).map(clone), isolation: anomalies.isolation.filter(mine).map(clone) },
    summary: buildMerchantSummary(state, merchantId, anomalies),
  });
}
export function getMemberDashboard(state, merchantId, memberId, operatorUserId) {
  ensureStateDefaults(state);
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
  const catalogAt = Date.now();
  const catalog = (state.catalog || []).filter((p) => p.merchantId === merchantId).map((p) => {
    let price = null; let unavailableReason = '';
    if (member.status === 'active' && member.purchasePermission && g.merchant.channelEnabled) { const r = resolvePurchasePrice(state, merchantId, p.productId, member.id); if (r.ok) price = r.data; else unavailableReason = r.error.code; }
    const taxRes = resolveProductTax(state, merchantId, p.productId, catalogAt);
    return { productId: p.productId, name: p.name, unit: p.unit || '件', retailPriceCents: p.retailPriceCents, channelUnitPriceCents: price ? price.priceCents : null, priceSource: price ? price.source : 'unavailable', priceRuleId: price ? price.ruleId : null, taxBasis: taxRes.ok ? taxRes.data.taxBasis : (p.taxBasis || g.merchant.taxDefaults.priceBasis), taxSource: taxRes.ok ? taxRes.data.source : '', unavailableReason };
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
  /* 自身渠道采购业绩：仅统计本人（memberId === member.id）作为买方的订单，不混入被推荐人订单 */
  const sum = (arr, fn) => arr.reduce((s, x) => s + (Number(fn(x)) || 0), 0);
  const ownPaidOrders = paidOrders.filter((o) => o.memberId === member.id);
  const ownGmvCents = sum(ownPaidOrders, (o) => o.totalGrossCents);
  const ownRefundedCents = sum(ownPaidOrders, (o) => o.refundedNetGrossCents);
  const ownPerformance = {
    scope: 'self-only', paidOrderCount: ownPaidOrders.length, orderCount: ownPaidOrders.length,
    gmvCents: ownGmvCents, excludedCents: sum(ownPaidOrders, (o) => o.excludedTotalCents), taxCents: sum(ownPaidOrders, (o) => o.taxCents), discountCents: sum(ownPaidOrders, (o) => o.discountTotalCents),
    refundedCents: ownRefundedCents, refundedExcludedCents: sum(ownPaidOrders, (o) => sum(o.items || [], (it) => it.refundedExcludedCents || 0)), refundedTaxCents: sum(ownPaidOrders, (o) => sum(o.items || [], (it) => it.refundedTaxCents || 0)), reversedRebateCents: sum(ownPaidOrders, (o) => o.reversedRebateCents),
    netGmvCents: ownGmvCents - ownRefundedCents,
    recentOrders: myOrders.slice().sort((a, b) => ((b.createdAt || 0) - (a.createdAt || 0)) || ((b.paidAt || 0) - (a.paidAt || 0))).slice(0, 5).map((o) => ({ id: o.id, status: o.status, createdAt: o.createdAt, paidAt: o.paidAt, totalGrossCents: o.totalGrossCents, excludedTotalCents: o.excludedTotalCents, taxCents: o.taxCents, discountTotalCents: o.discountTotalCents, refundedNetGrossCents: o.refundedNetGrossCents || 0, reversedRebateCents: o.reversedRebateCents || 0, items: clone(o.items || []) })),
  };
  const cfg = settlementConfigOf(g.merchant);
  const current = currentActiveReferralOf(state, merchantId, member);
  const currentReferrerMemberId = current ? current.referrerMemberId : (member.referrerMemberId || null);
  const myRequests = (state.referralRequests || []).filter((r) => r.merchantId === merchantId && r.memberId === member.id).map(clone).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const referralCandidates = (state.members || []).filter((m) => m.merchantId === merchantId && m.status === 'active' && m.referralPermission && m.id !== member.id && m.subjectId !== member.subjectId && m.id !== currentReferrerMemberId).map((m) => ({ memberId: m.id, name: m.name }));
  const referralChangeAllowed = Boolean(cfg.allowReferralChangeRequest && g.merchant.channelEnabled && member.status === 'active');
  return ok({ merchantId, memberId: member.id, identity, catalog, directReferrals, referralPerformance, myRebates, rebateSummary, orders: myOrders, ownPerformance, referralRequests: myRequests, referralChangeRequestEnabled: cfg.allowReferralChangeRequest, referralChangeAllowed, currentReferrerMemberId, referralCandidates });
}

/* ============================== 平台后台（只读看板 + 启停 + 审计筛选） ============================== */
export function getPlatformDashboard(state, actor) {
  const guard = requirePlatform(actor); if (guard) return guard;
  ensureStateDefaults(state);
  const anomalies = detectAnomalies(state);
  const list = Object.values(state.merchants || {}).map((m) => {
    const s = buildMerchantSummary(state, m.merchantId, anomalies);
    return {
      merchantId: m.merchantId, name: m.name, channelEnabled: Boolean(m.channelEnabled), createdAt: m.createdAt || null, updatedAt: m.updatedAt || null, settlementConfig: clone(settlementConfigOf(m)),
      memberCount: s.members, activeMemberCount: s.active, memberStatusCounts: s.memberStatusCounts, orderCount: s.orders, paidOrderCount: s.paidOrderCount,
      gmvCents: s.gmvCents, excludedCents: s.excludedCents, taxCents: s.taxCents, refundedCents: s.refundedCents, discountCents: s.discountCents,
      rebateGrossCents: s.rebateGrossCents, reversalCents: s.reversalCents, rebateNetCents: s.rebateNetCents, settledCents: s.settledCents, pendingConfirmCents: s.pendingConfirmCents, pendingSettleCents: s.pendingSettleCents, recoveryReceivableCents: s.recoveryReceivableCents,
      anomalyOrderCount: s.anomalyOrderCount, anomalyRebateCount: s.anomalyRebateCount, anomalyIsolationCount: s.anomalyIsolationCount, anomalyCount: s.anomalyCount,
    };
  });
  list.sort((a, b) => String(a.merchantId).localeCompare(String(b.merchantId)));
  const sum = (k) => list.reduce((s, m) => s + (Number(m[k]) || 0), 0);
  const summary = {
    merchantCount: list.length, enabledCount: list.filter((m) => m.channelEnabled).length, disabledCount: list.filter((m) => !m.channelEnabled).length,
    memberCount: sum('memberCount'), activeMemberCount: sum('activeMemberCount'), orderCount: sum('orderCount'), paidOrderCount: sum('paidOrderCount'),
    gmvCents: sum('gmvCents'), excludedCents: sum('excludedCents'), taxCents: sum('taxCents'), refundedCents: sum('refundedCents'), discountCents: sum('discountCents'),
    rebateGrossCents: sum('rebateGrossCents'), reversalCents: sum('reversalCents'), rebateNetCents: sum('rebateNetCents'), settledCents: sum('settledCents'), recoveryReceivableCents: sum('recoveryReceivableCents'),
    anomalyOrderCount: sum('anomalyOrderCount'), anomalyRebateCount: sum('anomalyRebateCount'), isolationIssueCount: anomalies.isolation.length, anomalyCount: sum('anomalyOrderCount') + sum('anomalyRebateCount') + anomalies.isolation.length,
  };
  const auditActions = Array.from(new Set((state.audit || []).map((x) => x.action))).sort();
  return ok({ platform: { role: 'platform', userId: actorLabel(actor, 'platform'), name: '平台管理员（演示）', permissions: ['merchant.channel.toggle', 'audit.read'] }, merchants: list, summary, anomalies: { orders: clone(anomalies.orders), rebates: clone(anomalies.rebates) }, isolation: { issueCount: anomalies.isolation.length, issues: clone(anomalies.isolation) }, auditCount: (state.audit || []).length, auditActions });
}
export function platformSetMerchantChannelEnabled(state, merchantId, enabled, actor) {
  const guard = requirePlatform(actor); if (guard) return guard;
  const g = getMerchant(state, merchantId); if (g.error) return g.error;
  const next = Boolean(enabled); const prev = Boolean(g.merchant.channelEnabled); const at = Date.now();
  if (prev === next) return ok({ merchant: clone(g.merchant), changed: false, channelEnabled: next });
  g.merchant.channelEnabled = next; g.merchant.updatedAt = at;
  audit(state, { actor, action: next ? 'platform.channel.enabled' : 'platform.channel.disabled', merchantId: g.merchant.merchantId, target: g.merchant.merchantId, detail: { channelEnabled: next, from: prev, by: 'platform' }, at });
  return ok({ merchant: clone(g.merchant), changed: true, channelEnabled: next });
}
export function getPlatformAuditLogs(state, actor, filters = {}) {
  const guard = requirePlatform(actor); if (guard) return guard;
  ensureStateDefaults(state);
  const f = filters && typeof filters === 'object' ? filters : {};
  let logs = (state.audit || []).map((x, i) => ({ x, i }));
  if (f.merchantId !== undefined && f.merchantId !== null && String(f.merchantId).trim() !== '') { const mid = String(f.merchantId).trim(); logs = logs.filter((e) => e.x.merchantId === mid); }
  if (f.action !== undefined && f.action !== null && f.action !== '') { const acts = Array.isArray(f.action) ? f.action.map(String) : [String(f.action)]; logs = logs.filter((e) => acts.indexOf(e.x.action) >= 0); }
  if (f.actor !== undefined && f.actor !== null && String(f.actor).trim() !== '') { const who = String(f.actor).trim(); logs = logs.filter((e) => e.x.actor === who); }
  if (f.target !== undefined && f.target !== null && String(f.target).trim() !== '') { const tgt = String(f.target).trim(); logs = logs.filter((e) => String(e.x.target) === tgt); }
  const hasFrom = f.from !== undefined && f.from !== null && f.from !== ''; const hasTo = f.to !== undefined && f.to !== null && f.to !== '';
  if (hasFrom) { const from = Number(f.from); if (!Number.isFinite(from)) return fail('CHANNEL_INVALID_INPUT', 'from 需为有效时间戳', { field: 'from' }); logs = logs.filter((e) => e.x.at >= from); }
  if (hasTo) { const to = Number(f.to); if (!Number.isFinite(to)) return fail('CHANNEL_INVALID_INPUT', 'to 需为有效时间戳', { field: 'to' }); logs = logs.filter((e) => e.x.at <= to); }
  if (f.keyword !== undefined && f.keyword !== null && String(f.keyword).trim() !== '') { const kw = String(f.keyword).trim().toLowerCase(); logs = logs.filter((e) => (e.x.action + ' ' + e.x.actor + ' ' + e.x.target + ' ' + JSON.stringify(e.x.detail === undefined ? null : e.x.detail)).toLowerCase().indexOf(kw) >= 0); }
  logs.sort((a, b) => ((b.x.at || 0) - (a.x.at || 0)) || (b.i - a.i));
  const total = logs.length; let limit = Number(f.limit); if (!Number.isFinite(limit) || limit <= 0) limit = 200; limit = Math.min(1000, Math.floor(limit));
  const out = logs.slice(0, limit).map((e) => clone(e.x));
  return ok({ logs: out, total, totalAll: (state.audit || []).length, limit, filters: { merchantId: f.merchantId ? String(f.merchantId) : '', action: f.action ? f.action : '', actor: f.actor ? String(f.actor) : '', target: f.target ? String(f.target) : '', from: hasFrom ? Number(f.from) : null, to: hasTo ? Number(f.to) : null, keyword: f.keyword ? String(f.keyword) : '' } });
}

/* ============================== CSV 导出（UTF-8 BOM + RFC4180 转义 + 分→元两位） ============================== */
export function centsToYuanText(cents) {
  const n = Math.round(Number(cents) || 0); const neg = n < 0; const abs = Math.abs(n);
  return (neg ? '-' : '') + Math.floor(abs / 100) + '.' + String(abs % 100).padStart(2, '0');
}
/** RFC4180 单元格：含逗号/双引号/换行时用双引号包裹，内部双引号翻倍 */
export function csvCell(value) {
  if (value === null || value === undefined) return '';
  const s = String(value);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
/** 自由文本防 CSV 公式注入：以 = + - @ 制表符/回车 开头的文本前置单引号（金额等数值列不走此函数） */
export function csvText(value) {
  const s = value === null || value === undefined ? '' : String(value);
  return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
}
export function buildCsv(header, rows) { return '\uFEFF' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n'; }
function isoTime(ms) { if (ms === undefined || ms === null || ms === '' || !Number.isFinite(Number(ms))) return ''; return new Date(Number(ms)).toISOString(); }
function exportFilename(prefix, parts, options) { return prefix + '-' + parts.join('-') + '-' + new Date(nowOf(options.now)).toISOString().slice(0, 10) + '.csv'; }
function exportActorScope(state, merchantId, actor) {
  const forbidden = () => ({ error: fail('CHANNEL_FORBIDDEN', '无权导出该商家的数据（仅本商家管理员或本商家成员可导出自身返点）') });
  if (actor === undefined || actor === null || actor === '') return { error: fail('CHANNEL_FORBIDDEN', '导出必须指定操作身份（actor）') };
  if (isPlatformActor(actor)) return { error: fail('CHANNEL_FORBIDDEN', '平台账号不能导出商家 CSV，请使用平台审计接口') };
  const byMemberId = (key) => (state.members || []).find((m) => m.merchantId === merchantId && (m.id === key || m.subjectId === key)) || null;
  const byOperator = (key) => {
    const op = (state.operators || []).find((o) => o.merchantId === merchantId && o.operatorUserId === key && o.status === 'active'); if (!op) return null;
    if (!Array.isArray(op.permissionScope) || op.permissionScope.indexOf('referral') < 0) return null; // 仅含 referral 权限的有效操作员可读取/导出本企业返点
    return (state.members || []).find((m) => m.merchantId === merchantId && m.id === op.memberId) || null;
  };
  if (typeof actor === 'string') {
    if (actor === merchantId) return { scope: 'merchant' };
    const m = byMemberId(actor) || byOperator(actor); if (m) return { scope: 'member', memberId: m.id };
    return forbidden();
  }
  if (typeof actor === 'object') {
    if (actor.merchantId && actor.merchantId !== merchantId) return forbidden();
    if (actor.merchantId === merchantId && !actor.memberId && !actor.memberSubjectId && !actor.operatorUserId) return { scope: 'merchant' };
    const mid = actor.memberId || actor.memberSubjectId; if (mid) { const m = byMemberId(mid); return m ? { scope: 'member', memberId: m.id } : forbidden(); }
    const uid = actor.operatorUserId || actor.userId; if (uid) { if (uid === merchantId) return { scope: 'merchant' }; const m = byMemberId(uid) || byOperator(uid); return m ? { scope: 'member', memberId: m.id } : forbidden(); }
    return forbidden();
  }
  return forbidden();
}
export function exportRebatesCsv(state, merchantId, actor, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const id = trim(merchantId); const g = getMerchant(state, id); if (g.error) return g.error;
  const sc = exportActorScope(state, id, actor); if (sc.error) return sc.error;
  let list = (state.rebates || []).filter((r) => r.merchantId === id);
  if (sc.scope === 'member') list = list.filter((r) => r.referrerMemberId === sc.memberId);
  else if (opts.referrerMemberId) list = list.filter((r) => r.referrerMemberId === opts.referrerMemberId);
  if (opts.status) list = list.filter((r) => r.status === opts.status);
  if (opts.type) list = list.filter((r) => r.type === opts.type);
  if (opts.from !== undefined && opts.from !== null && opts.from !== '') list = list.filter((r) => (Number(r.createdAt) || 0) >= Number(opts.from));
  if (opts.to !== undefined && opts.to !== null && opts.to !== '') list = list.filter((r) => (Number(r.createdAt) || 0) <= Number(opts.to));
  list.sort((a, b) => ((Number(a.createdAt) || 0) - (Number(b.createdAt) || 0)) || String(a.id).localeCompare(String(b.id)));
  const header = ['流水ID', '类型', '状态', '订单ID', '订单行ID', '推荐人ID', '被推荐人ID', '基数(元)', '比例(bp)', '金额(元)', '已冲正(元)', '结算批次', '结算周期', '结算方式', '发生时间', '确认时间', '结算时间', '冲正原流水', '退款幂等号', '应收追偿', '冲正前状态', '规则ID', '规则版本', '说明'];
  const rows = list.map((r) => {
    const rs = r.ruleSnapshot || {}; const ss = r.settlementSnapshot || {};
    return [csvText(r.id), r.type || '', r.status || '', csvText(r.orderId || ''), csvText(r.orderItemId || ''), csvText(r.referrerMemberId || ''), csvText(r.referredMemberId || ''), centsToYuanText(r.baseCents), String(r.rateBp === undefined ? '' : r.rateBp), centsToYuanText(r.amountCents), centsToYuanText(r.reversedCents || 0), csvText(r.settlementBatchId || ''), csvText(ss.cycle || ''), csvText(ss.method || ''), isoTime(r.createdAt), isoTime(r.confirmedAt), isoTime(r.settledAt), csvText(r.reversalOfId || ''), csvText(r.reversalOfRefundId || ''), r.recoveryReceivable ? '是' : '否', csvText(r.originalStatusAtReversal || ''), csvText(rs.ruleId || ''), rs.ruleVersion === undefined || rs.ruleVersion === null ? '' : String(rs.ruleVersion), csvText(r.reason || '')];
  });
  const text = buildCsv(header, rows);
  const filename = sc.scope === 'member' ? exportFilename('我的返点台账', [id, sc.memberId], opts) : exportFilename('返点台账', [id], opts);
  return ok({ filename, mime: 'text/csv;charset=utf-8', bom: true, text, content: text, csv: text, rowCount: rows.length, merchantId: id, scope: sc.scope, memberId: sc.memberId || null });
}
export function exportTaxOrdersCsv(state, merchantId, actor, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const id = trim(merchantId); const g = getMerchant(state, id); if (g.error) return g.error;
  const sc = exportActorScope(state, id, actor); if (sc.error) return sc.error;
  if (sc.scope !== 'merchant') return fail('CHANNEL_FORBIDDEN', '订单税务快照仅商家管理员可导出（成员/操作员无权限）');
  let orders = (state.orders || []).filter((o) => o.merchantId === id);
  if (opts.paidOnly === true) orders = orders.filter((o) => PAID_ORDER_STATUSES.indexOf(o.status) >= 0);
  if (opts.status) orders = orders.filter((o) => o.status === opts.status);
  if (opts.from !== undefined && opts.from !== null && opts.from !== '') orders = orders.filter((o) => (Number(o.createdAt) || 0) >= Number(opts.from));
  if (opts.to !== undefined && opts.to !== null && opts.to !== '') orders = orders.filter((o) => (Number(o.createdAt) || 0) <= Number(opts.to));
  orders.sort((a, b) => ((Number(a.createdAt) || 0) - (Number(b.createdAt) || 0)) || String(a.id).localeCompare(String(b.id)));
  const header = ['订单ID', '订单状态', '商家ID', '成员ID', '下单主体', '企业操作员', '下单时间', '支付时间', '支付流水', '订单行ID', '商品ID', '商品名称', '数量', '零售单价(元)', '渠道单价(元)', '价格来源', '行原价(元)', '行优惠(元)', '订单优惠分摊(元)', '优惠合计(元)', '净额(元)', '税务口径', '名义税率(bp)', '实际税率(bp)', '换算率(bp)', '不含税金额(元)', '税额(元)', '含税成交额(元)', '已退数量', '已退净额(元)', '已退不含税(元)', '已退税额(元)', '已冲正返点(元)', '返点比例(bp)', '返点金额(元)', '税务来源', '税务配置ID'];
  const rows = [];
  for (const o of orders) for (const it of (o.items || [])) {
    rows.push([csvText(o.id), o.status || '', csvText(o.merchantId), csvText(o.memberId || ''), csvText(o.buyerSubjectId || ''), csvText(o.operatorUserId || ''), isoTime(o.createdAt), isoTime(o.paidAt), csvText(o.paymentRef || ''), csvText(it.lineId || ''), csvText(it.productId || ''), csvText(it.name || ''), String(it.qty === undefined ? '' : it.qty), centsToYuanText(it.retailUnitPriceCents), centsToYuanText(it.channelUnitPriceCents), it.priceSource || '', centsToYuanText(it.grossCents), centsToYuanText(it.lineDiscountCents || 0), centsToYuanText(it.orderDiscountAllocCents || 0), centsToYuanText(it.discountCents), centsToYuanText(it.netGrossCents), it.taxBasis || '', String(it.nominalRateBp === undefined ? '' : it.nominalRateBp), String(it.actualRateBp === undefined ? '' : it.actualRateBp), String(it.conversionRateBp === undefined ? '' : it.conversionRateBp), centsToYuanText(it.excludedCents), centsToYuanText(it.taxCents), centsToYuanText(it.grossIncludedCents), String(it.refundedQty || 0), centsToYuanText(it.refundedNetGrossCents || 0), centsToYuanText(it.refundedExcludedCents || 0), centsToYuanText(it.refundedTaxCents || 0), centsToYuanText(it.reversedRebateCents || 0), String(it.rebateRateBp === undefined ? '' : it.rebateRateBp), centsToYuanText(it.rebateAmountCents || 0), it.taxSource || '', csvText(it.taxConfigId || '')]);
  }
  const text = buildCsv(header, rows);
  return ok({ filename: exportFilename('订单税务快照', [id], opts), mime: 'text/csv;charset=utf-8', bom: true, text, content: text, csv: text, rowCount: rows.length, merchantId: id, scope: sc.scope });
}
export function exportAuditCsv(state, merchantId, actor, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const id = trim(merchantId); const g = getMerchant(state, id); if (g.error) return g.error;
  const sc = exportActorScope(state, id, actor); if (sc.error) return sc.error;
  if (sc.scope !== 'merchant') return fail('CHANNEL_FORBIDDEN', '审计日志仅商家管理员可导出（成员/操作员无权限）');
  let list = (state.audit || []).filter((x) => x.merchantId === id);
  if (opts.action) { const acts = Array.isArray(opts.action) ? opts.action.map(String) : [String(opts.action)]; list = list.filter((x) => acts.indexOf(x.action) >= 0); }
  if (opts.actor) list = list.filter((x) => x.actor === String(opts.actor));
  if (opts.target) list = list.filter((x) => String(x.target) === String(opts.target));
  if (opts.from !== undefined && opts.from !== null && opts.from !== '') list = list.filter((x) => (Number(x.at) || 0) >= Number(opts.from));
  if (opts.to !== undefined && opts.to !== null && opts.to !== '') list = list.filter((x) => (Number(x.at) || 0) <= Number(opts.to));
  const header = ['序号', '时间', '操作人', '动作', '商家ID', '对象', '详情'];
  const rows = list.map((x, i) => [String(i + 1), isoTime(x.at), csvText(x.actor), csvText(x.action), x.merchantId || '', csvText(x.target), csvText(JSON.stringify(x.detail === undefined ? null : x.detail))]);
  const text = buildCsv(header, rows);
  return ok({ filename: exportFilename('审计日志', [id], opts), mime: 'text/csv;charset=utf-8', bom: true, text, content: text, csv: text, rowCount: rows.length, merchantId: id, scope: sc.scope });
}

export const channelEngine = {
  CHANNEL_STATE_VERSION, CHANNEL_STATE_KEY, PRICE_SOURCE_LABEL, REBATE_SOURCE_LABEL, REBATE_STATUS_LABEL, PLATFORM_ACTOR_ID, SETTLEMENT_CYCLES, SETTLEMENT_METHODS, REFERRAL_REQUEST_STATUS_LABEL, TAX_SOURCE_LABEL,
  createChannelSeedState, normalizePermissions, actorLabel, defaultSettlementConfig, settlementConfigOf, ensureStateDefaults, isPlatformActor,
  configureMerchant, setChannelEnabled, configureSettlement, createLevel, editLevel, setLevelStatus, assignMemberLevel,
  setPriceRule, setRebateRule, setMemberSpecialPrice, setMemberSpecialRebateRate,
  applyMember, reviewApplication, setMemberStatus, updateMemberPermissions,
  bindReferral, terminateReferral, rebindReferral, requestReferralChange, reviewReferralRequest, grantOperator, revokeOperator,
  setProductTaxConfig, clearProductTaxConfig, resolveProductTax, resolvePurchasePrice, resolveRebateRate, computeLineTax, allocateOrderDiscount,
  createChannelOrder, payOrder, cancelOrder, confirmRebate, settleRebate, settleRebates, refundOrder,
  detectAnomalies, getMerchantDashboard, getMemberDashboard, getPlatformDashboard, platformSetMerchantChannelEnabled, getPlatformAuditLogs,
  exportRebatesCsv, exportTaxOrdersCsv, exportAuditCsv, csvCell, csvText, centsToYuanText, buildCsv,
};
export default channelEngine;
