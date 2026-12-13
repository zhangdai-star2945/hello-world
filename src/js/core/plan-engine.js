/**
 * 定期购 · 触发引擎（纯函数，零副作用，顶层不得访问 window / document / localStorage）
 * 职责：条件求值 → 决策（自动下单 / 待确认 / 跳过）→ 周期推进与补跑。
 * 不碰 storage、不调用 api；写库与下单由 api/plan-api.js 负责（纯函数算结果，api 层执行副作用）。
 * 口径来源：docs/09-plan-design.md §3.3
 */

import {
  DAY_MS,
  PLAN_LIMITS,
  PLAN_ACTION,
  PLAN_STATUS,
  computeNextRun,
  conditionLabel,
  runWindow,
} from './plan.js';
import { CONDITION_MODE } from './constants.js';

const yuan = (cents) => {
  const value = Number(cents) || 0;
  const text = (value / 100).toFixed(2);
  return '¥' + (text.endsWith('.00') ? text.slice(0, -3) : text);
};

const daysBetween = (fromTs, toTs) => (Number(toTs) - Number(fromTs)) / DAY_MS;

/**
 * 单条条件求值
 * @param {object} condition
 * @param {{ market:object, product:object, plan:object, nowTs:number, lastPurchasedAt:number|null }} context
 * @returns {{ condition:object, kind:string, label:string, ok:boolean, actualText:string, expectText:string }}
 */
export function evaluateCondition(condition, context = {}) {
  const market = context.market || {};
  const plan = context.plan || {};
  const nowTs = Number(context.nowTs) || 0;
  const kind = condition && condition.kind;
  const value = Number(condition && condition.value) || 0;
  const base = {
    condition,
    kind,
    label: conditionLabel(kind),
    ok: false,
    actualText: '未知',
    expectText: '',
  };

  if (kind === 'price') {
    const actual = Number(market.priceCents) || 0;
    const ok = condition.op === '<' ? actual < value : actual <= value;
    return { ...base, ok, actualText: yuan(actual), expectText: (condition.op === '<' ? '< ' : '≤ ') + yuan(value) };
  }
  if (kind === 'stock') {
    if (condition.op === 'in_stock') {
      return { ...base, ok: market.inStock === true, actualText: market.inStock ? '有货' : '缺货', expectText: '有货' };
    }
    const actual = Number(market.stock) || 0;
    return { ...base, ok: actual >= value, actualText: actual + ' 件', expectText: '≥ ' + value + ' 件' };
  }
  if (kind === 'rating') {
    const actual = Number(market.rating) || 0;
    return { ...base, ok: actual >= value, actualText: actual + '%', expectText: '≥ ' + value + '%' };
  }
  if (kind === 'reviewCount') {
    const actual = Number(market.reviewCount) || 0;
    return { ...base, ok: actual >= value, actualText: actual + ' 条', expectText: '≥ ' + value + ' 条' };
  }
  if (kind === 'sinceLastPurchase') {
    const last = context.lastPurchasedAt;
    if (!last) return { ...base, ok: true, actualText: '从未采购', expectText: '≥ ' + value + ' 天' };
    const days = Math.floor(daysBetween(last, nowTs));
    return { ...base, ok: days >= value, actualText: days + ' 天前', expectText: '≥ ' + value + ' 天' };
  }
  if (kind === 'leadDays') {
    const next = Number(plan.nextRunAt);
    if (!Number.isFinite(next)) return { ...base, ok: true, actualText: '无周期', expectText: '≤ ' + value + ' 天' };
    const days = Math.ceil(daysBetween(nowTs, next));
    return { ...base, ok: days <= value, actualText: '还有 ' + Math.max(0, days) + ' 天', expectText: '≤ ' + value + ' 天' };
  }
  return base;
}

/**
 * 整组条件求值（all / any；空条件视为成立）
 * @returns {{ ok:boolean, mode:string, results:Array, matchedText:string }}
 */
export function evaluateConditions(plan, context = {}) {
  const conditions = (plan && plan.conditions) || { mode: 'all', items: [] };
  const items = Array.isArray(conditions.items) ? conditions.items : [];
  const mode = conditions.mode === CONDITION_MODE.any ? CONDITION_MODE.any : CONDITION_MODE.all;
  if (!items.length) return { ok: true, mode, results: [], matchedText: '无条件（按周期直接采购）' };
  const results = items.map((condition) => evaluateCondition(condition, context));
  const ok = mode === CONDITION_MODE.any ? results.some((item) => item.ok) : results.every((item) => item.ok);
  const hit = results.filter((item) => item.ok);
  const matchedText = hit.length
    ? hit.map((item) => item.label + ' ' + item.actualText + ' 满足 ' + item.expectText).join(' · ')
    : '条件未满足：' + results.map((item) => item.label + ' ' + item.actualText).join(' · ');
  return { ok, mode, results, matchedText };
}

/**
 * 决策：把「是否该买、怎么买」算成一个可审计的结果
 * 优先级：暂停 → 无货 → 条件不满足 → 超预算 → 自动下单 → 待确认
 */
export function decide({ plan, context = {}, unitPriceCents }) {
  const qty = Math.max(1, Math.round(Number(plan && plan.qty) || 1));
  const unit = Math.max(0, Math.round(Number(unitPriceCents) || 0));
  const total = unit * qty;
  const evaluated = evaluateConditions(plan, context);
  const guards = (plan && plan.guards) || {};
  const decision = {
    planId: plan ? plan.id : '',
    planName: plan ? plan.name : '',
    due: true,
    matched: evaluated.ok,
    mode: evaluated.mode,
    results: evaluated.results,
    matchedText: evaluated.matchedText,
    action: 'skip',
    skipReason: '',
    qty,
    unitPriceCents: unit,
    totalCents: total,
    message: '',
    day: context.day,
    at: context.nowTs,
  };

  if (!plan || plan.status !== PLAN_STATUS.active) {
    return { ...decision, skipReason: 'paused', message: '任务已暂停，本次不执行' };
  }
  if (!evaluated.ok) {
    return { ...decision, skipReason: 'condition-unmet', message: evaluated.matchedText };
  }
  if (context.market && context.market.inStock === false) {
    return { ...decision, skipReason: 'out-of-stock', message: '商品缺货，等到货后再执行' };
  }
  const budget = Number(guards.budgetCents) || 0;
  if (budget > 0 && total > budget) {
    return {
      ...decision,
      skipReason: 'budget-exceeded',
      message: '单次金额 ' + yuan(total) + ' 超过预算上限 ' + yuan(budget) + '，本次跳过',
    };
  }
  const autoMax = Number(guards.autoMaxCents) || 0;
  const wantAuto = plan.action === PLAN_ACTION.auto;
  if (wantAuto && (autoMax === 0 || total <= autoMax)) {
    return { ...decision, action: 'auto', message: evaluated.matchedText + '，自动下单 ' + qty + ' 件' };
  }
  const reasonText = wantAuto ? '金额 ' + yuan(total) + ' 超过自动下单上限，转为待确认' : '已生成待确认采购单';
  return { ...decision, action: 'confirm', message: evaluated.matchedText + '，' + reasonText };
}

/** 任务是否已进入检查窗口（含过期未跑） */
export function isDueAt(plan, nowTs) {
  if (!plan || plan.status !== PLAN_STATUS.active) return false;
  if (!Number.isFinite(plan.nextRunAt)) return false;
  return nowTs >= runWindow(plan).start;
}

/**
 * 周期推进 / 补跑：从 plan.nextRunAt 起，把所有「已经到点的周期」逐个评估
 * 每个周期使用**该周期对应日期**的市场快照（不得用当前快照回溯过去），
 * 且上一次执行会推进 lastPurchasedAt（供「距上次采购满 N 天」条件使用）。
 *
 * @param {object} plan
 * @param {{ nowTs:number, baseTs:number, product:object, marketAt:(day:number)=>object, maxCycles?:number }} options
 * @returns {{ decisions:Array, nextRunAt:number, lastPurchasedAt:number|null, lastRunAt:number|null, cycles:number }}
 */
export function planCycle(plan, options = {}) {
  const nowTs = Number(options.nowTs) || 0;
  const baseTs = Number(options.baseTs) || 0;
  const maxCycles = Math.max(1, Math.min(PLAN_LIMITS.CATCH_UP_MAX, Math.round(Number(options.maxCycles) || PLAN_LIMITS.CATCH_UP_MAX)));
  const marketAt = typeof options.marketAt === 'function' ? options.marketAt : () => null;
  const decisions = [];
  // 注意：nextRunAt 为 null（一次性任务已执行完）时不得退化为 0，否则会被误判成「已到期」
  const rawNext = plan.nextRunAt;
  let nextRunAt = typeof rawNext === 'number' && Number.isFinite(rawNext) ? rawNext : NaN;
  let lastPurchasedAt = plan.lastPurchasedAt || null;
  let lastRunAt = plan.lastRunAt || null;
  let cycles = 0;

  if (!Number.isFinite(nextRunAt)) {
    return { decisions, nextRunAt, lastPurchasedAt, lastRunAt, cycles };
  }

  const lead = Math.max(0, Number(plan.schedule && plan.schedule.leadDays) || 0) * DAY_MS;

  while (cycles < maxCycles && nextRunAt - lead <= nowTs) {
    const day = Math.floor((nextRunAt - baseTs) / DAY_MS);
    const market = marketAt(day);
    const decision = decide({
      plan,
      context: { nowTs: nextRunAt, day, baseTs, product: options.product, market, plan, lastPurchasedAt },
      unitPriceCents: market ? market.priceCents : 0,
    });
    const window = runWindow({ ...plan, nextRunAt });
    decision.catchUp = nowTs > window.end;
    decision.nextRunAt = nextRunAt;
    decisions.push(decision);
    if (decision.action !== 'skip') {
      lastPurchasedAt = nextRunAt;
      lastRunAt = nextRunAt;
    }
    cycles += 1;
    nextRunAt = computeNextRun({ ...plan, lastRunAt: nextRunAt }, nextRunAt);
    if (!Number.isFinite(nextRunAt)) break;
  }

  return { decisions, nextRunAt, lastPurchasedAt, lastRunAt, cycles };
}

/** 过滤出已经到点的任务（供 api 决定跑哪些） */
export function duePlans(plans, nowTs) {
  return (Array.isArray(plans) ? plans : []).filter((plan) => isDueAt(plan, nowTs));
}

export default { evaluateCondition, evaluateConditions, decide, planCycle, duePlans, isDueAt };
