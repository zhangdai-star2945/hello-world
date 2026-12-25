/**
 * 激励纠偏 §1.2 · 商家平台服务评分（纯函数；零 DOM / 零存储 / 零 IO）
 * 文件：src/js/core/merchant-reputation.js
 *
 * 口径：
 *   · 初始 serviceScore = 100（范围 0–100）。
 *   · 负面事件（adverse）四类：售后被商家拒绝、售后待处理超时、退货待确认超时、发货超时；
 *     每条事件 {id,key,buyerUserId,type,orderId,afterSaleId,at,note} 只记录一次（按 key 幂等去重）。
 *   · 按 buyerUserId 去重：同一买家无论拒绝 + 多笔超时，只占「不同用户」1 个名额（事件仍全部留审计）。
 *   · 当不同用户数每达到 3 的倍数（3、6、9…）→ 扣 10 分（下限 0），写 deductions 审计 + warnings 弹窗提醒；
 *     提醒由工厂页确认关闭（acknowledged）；本模块只产出 pendingWarning(s)，不写通知 / 存储。
 *   · 存储（mock-api 所有）：sxg:merchant:reputation —— 保存原始 buyerUserId 供平台审计；对外 API 脱敏。
 */

export const REPUTATION_STORAGE_KEY = 'sxg:merchant:reputation';

export const INITIAL_SERVICE_SCORE = 100;
export const MIN_SERVICE_SCORE = 0;
export const MAX_SERVICE_SCORE = 100;
export const ADVERSE_BUYERS_PER_DEDUCTION = 3;
export const SCORE_PENALTY_PER_TIER = 10;

export const REPUTATION_POLICY = Object.freeze({
  initialScore: INITIAL_SERVICE_SCORE,
  minScore: MIN_SERVICE_SCORE,
  maxScore: MAX_SERVICE_SCORE,
  distinctBuyersPerDeduction: ADVERSE_BUYERS_PER_DEDUCTION,
  penaltyPerTier: SCORE_PENALTY_PER_TIER,
  tiers: [3, 6, 9, 12, 15, 18, 21, 24, 27, 30],
});

export const ADVERSE_TYPES = Object.freeze({
  AFTER_SALE_REJECTED: 'after-sale-rejected',
  AFTER_SALE_TIMEOUT: 'after-sale-timeout',
  RETURN_CONFIRM_TIMEOUT: 'return-confirm-timeout',
  SHIPPING_DELAY: 'shipping-delay',
});

export const ADVERSE_TYPE_LABELS = Object.freeze({
  'after-sale-rejected': '售后被商家拒绝',
  'after-sale-timeout': '售后待处理超时（超过 24 小时未处理）',
  'return-confirm-timeout': '退货待确认超时（超过 48 小时未确认收货）',
  'shipping-delay': '发货超时（超过 48 小时未发货）',
});

const textOf = (value) => String(value === null || value === undefined ? '' : value).trim();
const numOf = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const intOf = (value) => (Number.isFinite(Number(value)) ? Math.max(0, Math.trunc(Number(value))) : 0);
const clampScore = (value, fallback = INITIAL_SERVICE_SCORE) =>
  Math.max(MIN_SERVICE_SCORE, Math.min(MAX_SERVICE_SCORE, Math.round(Number.isFinite(Number(value)) ? Number(value) : fallback)));

/** 事件去重键：同一售后单同类型 / 同一订单发货超时只记一次 */
export function adverseEventKey(type, orderId, afterSaleId = '') {
  return textOf(type) + '|' + textOf(orderId) + '|' + textOf(afterSaleId);
}

export function createReputationState(now = 0) {
  return {
    version: 1,
    initialScore: INITIAL_SERVICE_SCORE,
    serviceScore: INITIAL_SERVICE_SCORE,
    adverseEvents: [],
    adverseBuyers: [],
    deductions: [],
    warnings: [],
    updatedAt: numOf(now),
  };
}

/** 不同用户数 → 服务分：每 3 位不同用户扣 10 分（下限 0） */
export function computeServiceScore(distinctBuyersCount, initialScore = INITIAL_SERVICE_SCORE) {
  const count = intOf(distinctBuyersCount);
  const initial = clampScore(initialScore);
  const tiers = Math.floor(count / ADVERSE_BUYERS_PER_DEDUCTION);
  return Math.max(MIN_SERVICE_SCORE, initial - tiers * SCORE_PENALTY_PER_TIER);
}

/** 有效扣分档数（分数触底后不再产生新扣分档，但不同用户数仍继续累计） */
export function effectiveTierCount(distinctBuyersCount, initialScore = INITIAL_SERVICE_SCORE) {
  const initial = clampScore(initialScore);
  const maxTiers = SCORE_PENALTY_PER_TIER > 0 ? Math.floor(initial / SCORE_PENALTY_PER_TIER) : 0;
  return Math.min(Math.floor(intOf(distinctBuyersCount) / ADVERSE_BUYERS_PER_DEDUCTION), maxTiers);
}

function normalizeEvent(raw) {
  const e = raw && typeof raw === 'object' ? raw : {};
  const type = textOf(e.type);
  const orderId = textOf(e.orderId);
  const afterSaleId = textOf(e.afterSaleId);
  return {
    id: textOf(e.id) || 'ADV-' + numOf(e.at) + '-' + adverseEventKey(type, orderId, afterSaleId),
    key: textOf(e.key) || adverseEventKey(type, orderId, afterSaleId),
    buyerUserId: textOf(e.buyerUserId),
    type,
    orderId,
    afterSaleId,
    at: numOf(e.at),
    note: textOf(e.note),
  };
}

/**
 * 旧 / 损坏 state 兼容归一：事件按 key 去重；不同买家从事件重建（union 旧 adverseBuyers）；
 * serviceScore / deductions 由不同买家数重算补全（缺审计档位时以 updatedAt/now 追认）。
 */
export function normalizeReputationState(raw, now = 0) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const initialScore = clampScore(src.initialScore, INITIAL_SERVICE_SCORE);
  const nowAt = numOf(now) || numOf(src.updatedAt) || Date.now();
  const seenKeys = new Set();
  const events = [];
  for (const item of Array.isArray(src.adverseEvents) ? src.adverseEvents : []) {
    if (!item || typeof item !== 'object') continue;
    const event = normalizeEvent(item);
    if (!event.buyerUserId || !event.type) continue;
    if (seenKeys.has(event.key)) continue;
    seenKeys.add(event.key);
    events.push(event);
  }
  const buyers = [];
  const addBuyer = (id) => {
    const value = textOf(id);
    if (value && !buyers.includes(value)) buyers.push(value);
  };
  for (const event of events) addBuyer(event.buyerUserId);
  for (const id of Array.isArray(src.adverseBuyers) ? src.adverseBuyers : []) addBuyer(id);
  // 兼容：仅有旧 serviceScore 没有事件 / 买家时保留分数；其余一律按不同买家重算，避免重复扣分
  const legacyScoreOnly = events.length === 0 && buyers.length === 0 && src.serviceScore !== undefined;
  const effectiveTiers = effectiveTierCount(buyers.length, initialScore);
  const serviceScore = legacyScoreOnly ? clampScore(src.serviceScore, initialScore) : computeServiceScore(buyers.length, initialScore);
  const rawDeductions = Array.isArray(src.deductions) ? src.deductions.filter((d) => d && typeof d === 'object') : [];
  const deductions = [];
  for (let i = 0; i < effectiveTiers; i += 1) {
    const tier = i + 1;
    const existing = rawDeductions.find((d) => intOf(d.tier) === tier) || rawDeductions[i] || {};
    const scoreBefore = Math.max(0, initialScore - (tier - 1) * SCORE_PENALTY_PER_TIER);
    const scoreAfter = Math.max(0, initialScore - tier * SCORE_PENALTY_PER_TIER);
    deductions.push({
      id: textOf(existing.id) || 'REPD-' + nowAt + '-T' + tier,
      tier,
      at: numOf(existing.at) || numOf(src.updatedAt) || nowAt,
      points: -(scoreBefore - scoreAfter),
      distinctBuyers: tier * ADVERSE_BUYERS_PER_DEDUCTION,
      newBuyerIds: Array.isArray(existing.newBuyerIds) && existing.newBuyerIds.length
        ? existing.newBuyerIds.map(String)
        : buyers.slice((tier - 1) * ADVERSE_BUYERS_PER_DEDUCTION, tier * ADVERSE_BUYERS_PER_DEDUCTION),
      scoreBefore,
      scoreAfter,
      reason: textOf(existing.reason) || '累计 ' + tier * ADVERSE_BUYERS_PER_DEDUCTION + ' 位不同用户售后拒绝/超时，平台服务评分降低 ' + (scoreBefore - scoreAfter) + ' 分',
    });
  }
  const warnings = (Array.isArray(src.warnings) ? src.warnings : [])
    .filter((w) => w && typeof w === 'object')
    .map((w, i) => {
      const tier = intOf(w.tier) || i + 1;
      const scoreBefore = Number.isFinite(Number(w.scoreBefore)) ? Number(w.scoreBefore) : Math.max(0, initialScore - (tier - 1) * SCORE_PENALTY_PER_TIER);
      const scoreAfter = Number.isFinite(Number(w.scoreAfter)) ? Number(w.scoreAfter) : Math.max(0, initialScore - tier * SCORE_PENALTY_PER_TIER);
      const distinctBuyers = intOf(w.distinctBuyers) || tier * ADVERSE_BUYERS_PER_DEDUCTION;
      return {
        id: textOf(w.id) || 'WARN-' + numOf(w.at) + '-T' + tier,
        at: numOf(w.at) || nowAt,
        tier,
        distinctBuyers,
        points: Number.isFinite(Number(w.points)) ? Number(w.points) : -(scoreBefore - scoreAfter),
        scoreBefore,
        scoreAfter,
        message: textOf(w.message) || '您已累计 ' + distinctBuyers + ' 位不同用户售后拒绝/超时，平台服务评分已降低 ' + (scoreBefore - scoreAfter) + ' 分（当前 ' + scoreAfter + ' 分），请规范售后处理。',
        acknowledged: w.acknowledged === true,
        acknowledgedAt: numOf(w.acknowledgedAt),
      };
    });
  return {
    version: 1,
    initialScore,
    serviceScore,
    adverseEvents: events,
    adverseBuyers: buyers,
    deductions,
    warnings,
    updatedAt: numOf(src.updatedAt) || nowAt,
  };
}

export function isAdverseRecorded(stateInput, type, orderId, afterSaleId = '') {
  const state = normalizeReputationState(stateInput);
  const key = adverseEventKey(type, orderId, afterSaleId);
  return state.adverseEvents.some((event) => event.key === key);
}

export function pendingWarningsOf(stateInput) {
  return normalizeReputationState(stateInput).warnings.filter((warning) => warning.acknowledged !== true);
}

/** 最新一条未确认的商家提醒（工厂页加载 / 刷新时弹窗）；无则 null */
export function pendingWarningOf(stateInput) {
  const pending = pendingWarningsOf(stateInput);
  return pending.length ? pending[pending.length - 1] : null;
}

/**
 * 记录一条商家负面事件（幂等）。
 * @param {object} stateInput 规范 / 原始 reputation state
 * @param {{buyerUserId:string,type:string,orderId?:string,afterSaleId?:string,at?:number,note?:string}} event
 * @param {number} [now]
 * @returns {{state:object, changed:boolean, duplicate:boolean, event:object|null, newBuyer:boolean,
 *            newBuyers:string[], deduction:object|null, warning:object|null, deductionTriggered:boolean,
 *            distinctBuyers:number, scoreBefore:number, scoreAfter:number, tier:number}}
 */
export function recordAdverse(stateInput, event = {}, now = Date.now()) {
  const at = numOf(event.at) || numOf(now) || Date.now();
  const state = normalizeReputationState(stateInput, at);
  const buyerUserId = textOf(event.buyerUserId);
  const type = textOf(event.type);
  const orderId = textOf(event.orderId);
  const afterSaleId = textOf(event.afterSaleId);
  const noChange = {
    state,
    changed: false,
    duplicate: true,
    event: null,
    newBuyer: false,
    newBuyers: [],
    deduction: null,
    warning: null,
    deductionTriggered: false,
    distinctBuyers: state.adverseBuyers.length,
    scoreBefore: state.serviceScore,
    scoreAfter: state.serviceScore,
    tier: Math.floor(state.adverseBuyers.length / ADVERSE_BUYERS_PER_DEDUCTION),
  };
  if (!buyerUserId || !type) return noChange;
  const key = adverseEventKey(type, orderId, afterSaleId);
  if (state.adverseEvents.some((item) => item.key === key)) return noChange;
  const seq = state.adverseEvents.length + 1;
  const record = {
    id: 'ADV-' + at + '-' + seq,
    key,
    buyerUserId,
    type,
    orderId,
    afterSaleId,
    at,
    note: textOf(event.note),
  };
  const events = [...state.adverseEvents, record];
  const buyersBefore = state.adverseBuyers.slice();
  const newBuyer = !buyersBefore.includes(buyerUserId);
  const buyers = newBuyer ? [...buyersBefore, buyerUserId] : buyersBefore;
  const initial = state.initialScore;
  const beforeEffective = effectiveTierCount(buyersBefore.length, initial);
  const afterEffective = effectiveTierCount(buyers.length, initial);
  const scoreBefore = state.serviceScore;
  const deductions = state.deductions.slice();
  const warnings = state.warnings.slice();
  let deduction = null;
  let warning = null;
  let newBuyers = [];
  if (afterEffective > beforeEffective) {
    newBuyers = buyers.slice(beforeEffective * ADVERSE_BUYERS_PER_DEDUCTION, afterEffective * ADVERSE_BUYERS_PER_DEDUCTION);
    for (let tier = beforeEffective + 1; tier <= afterEffective; tier += 1) {
      const sb = Math.max(0, initial - (tier - 1) * SCORE_PENALTY_PER_TIER);
      const sa = Math.max(0, initial - tier * SCORE_PENALTY_PER_TIER);
      const points = sb - sa;
      const tierBuyers = buyers.slice((tier - 1) * ADVERSE_BUYERS_PER_DEDUCTION, tier * ADVERSE_BUYERS_PER_DEDUCTION);
      const entry = {
        id: 'REPD-' + at + '-T' + tier,
        tier,
        at,
        points: -points,
        distinctBuyers: tier * ADVERSE_BUYERS_PER_DEDUCTION,
        newBuyerIds: tierBuyers,
        scoreBefore: sb,
        scoreAfter: sa,
        reason: '累计 ' + tier * ADVERSE_BUYERS_PER_DEDUCTION + ' 位不同用户售后拒绝/超时，平台服务评分降低 ' + points + ' 分',
      };
      deductions.push(entry);
      const warn = {
        id: 'WARN-' + at + '-T' + tier,
        at,
        tier,
        distinctBuyers: tier * ADVERSE_BUYERS_PER_DEDUCTION,
        points: -points,
        scoreBefore: sb,
        scoreAfter: sa,
        message: '您已累计 ' + tier * ADVERSE_BUYERS_PER_DEDUCTION + ' 位不同用户售后拒绝/超时，平台服务评分已降低 ' + points + ' 分（当前 ' + sa + ' 分），请规范操作、及时处理售后。',
        acknowledged: false,
        acknowledgedAt: 0,
      };
      warnings.push(warn);
      if (tier === afterEffective) {
        deduction = entry;
        warning = warn;
      }
    }
  }
  const scoreAfter = computeServiceScore(buyers.length, initial);
  const nextState = {
    ...state,
    serviceScore: scoreAfter,
    adverseEvents: events,
    adverseBuyers: buyers,
    deductions,
    warnings,
    updatedAt: at,
  };
  return {
    state: nextState,
    changed: true,
    duplicate: false,
    event: record,
    newBuyer,
    newBuyers,
    deduction,
    warning,
    deductionTriggered: Boolean(deduction),
    distinctBuyers: buyers.length,
    scoreBefore,
    scoreAfter,
    tier: Math.floor(buyers.length / ADVERSE_BUYERS_PER_DEDUCTION),
  };
}

/**
 * 确认关闭商家提醒（工厂页弹窗点击确认）
 * warningId 省略 → 所有未确认提醒都标已确认；返回 {state, acknowledged}
 */
export function acknowledgeWarning(stateInput, warningId, now = Date.now()) {
  const at = numOf(now) || Date.now();
  const state = normalizeReputationState(stateInput, at);
  const wanted = warningId === undefined || warningId === null ? '' : String(warningId);
  let acknowledged = 0;
  const warnings = state.warnings.map((warning) => {
    if (warning.acknowledged === true) return warning;
    if (wanted && warning.id !== wanted) return warning;
    acknowledged += 1;
    return { ...warning, acknowledged: true, acknowledgedAt: at };
  });
  return { state: { ...state, warnings, updatedAt: acknowledged > 0 ? at : state.updatedAt }, acknowledged };
}

/** 服务分等级文案 */
export function serviceLevelLabel(score) {
  const value = clampScore(score);
  if (value >= 90) return '优秀';
  if (value >= 75) return '良好';
  if (value >= 60) return '一般';
  return '需整改';
}

/** 对外摘要（不含 buyerUserId 等个人信息） */
export function serviceStanding(stateInput) {
  const state = normalizeReputationState(stateInput);
  const pending = pendingWarningsOf(state);
  return {
    serviceScore: state.serviceScore,
    initialScore: state.initialScore,
    minScore: MIN_SERVICE_SCORE,
    maxScore: MAX_SERVICE_SCORE,
    distinctBuyersCount: state.adverseBuyers.length,
    deductionsCount: state.deductions.length,
    totalDeducted: Math.max(0, state.initialScore - state.serviceScore),
    tiersCount: Math.floor(state.adverseBuyers.length / ADVERSE_BUYERS_PER_DEDUCTION),
    statusLabel: serviceLevelLabel(state.serviceScore),
    pendingWarningCount: pending.length,
    updatedAt: state.updatedAt,
    policy: REPUTATION_POLICY,
  };
}

export default {
  REPUTATION_STORAGE_KEY,
  INITIAL_SERVICE_SCORE,
  MIN_SERVICE_SCORE,
  MAX_SERVICE_SCORE,
  ADVERSE_BUYERS_PER_DEDUCTION,
  SCORE_PENALTY_PER_TIER,
  REPUTATION_POLICY,
  ADVERSE_TYPES,
  ADVERSE_TYPE_LABELS,
  adverseEventKey,
  createReputationState,
  computeServiceScore,
  effectiveTierCount,
  normalizeReputationState,
  isAdverseRecorded,
  pendingWarningsOf,
  pendingWarningOf,
  recordAdverse,
  acknowledgeWarning,
  serviceLevelLabel,
  serviceStanding,
};
