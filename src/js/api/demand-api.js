/**
 * 定期购 · 需求历史服务（P0 地基）
 * ------------------------------------------------------------------
 * 职责：把「周期」落成数据维度 —— 订单 / 预定 / 过期 / 售罄 四类事实按**周**分桶落库，
 * 供后续（P1）的波动率与预测使用。
 *
 * **旁路原则（最重要的约束）**：
 *   本模块的任何写入**都不得影响业务**。所有导出函数内部 try/catch 兜住一切异常，
 *   失败只 `console.warn` 一条日志并返回 `{ ok:false }`；调用方（createOrder / createPreorder /
 *   生产端概览）**不检查返回值**，因此记录失败绝不会让下单 / 预定失败。
 *
 * 存储：
 *   sxg:demand:history  { [productId]: { '2026-W50': { actualQty, orderCount, preorderQty, expiredQty, stockoutMs } } }
 *   sxg:demand:stockout { [batchId]: 售罄起点毫秒 }（结算后删除）
 *   sxg:demand:listing  { [batchId]: 'on-sale' | 'sold-out' }（上一次观测到的上架状态，用于识别状态迁移）
 *   sxg:demand:expired  [taskId…]（已计入 expiredQty 的 pooled 任务，防重复累加）
 *
 * 口径说明（写进 docs/23）：
 *   · 取消预定 / 取消订单**不回滚**历史 —— 历史是「当时确实发生过」的事实记录；
 *   · stockoutMs 归到**售罄开始那一周**（跨周不切分，P0 取最简口径）。
 */

import { BUCKET_FIELDS, RETENTION_WEEKS, emptyBucket, periodKeyOf, rollup } from '../core/period.js';
import { accumulate, computeVolatility, prune, seriesOf } from '../core/demand.js';
import { BATCH_STATUS } from '../core/production.js';
import { LISTING_STATUS, PREORDER_STATUS, STORAGE_KEYS, storageKey } from '../core/constants.js';
// PLAN_STATUS 定义在 core/plan.js（常量区没有），只读引用
import { PLAN_STATUS } from '../core/plan.js';
import { clockNow } from '../core/market.js';
import { withBatchListing } from '../core/domain.js';
import {
  DEFAULT_SERVICE_LEVEL,
  normalizeProductionParams,
  safetyStockOf,
  suggestProduction,
} from '../core/production-plan.js';
import {
  ALGO_VERSION,
  FORECAST_DEFAULTS,
  buildForecastSeries,
  computeFulfillment,
  countOutcomes,
  expandPlan,
  mergeExpansions,
  rollupHistoryRows,
  forecastSeries,
} from '../core/forecast.js';
import { local } from './storage.js';

const warn = (message, error) => {
  if (typeof console !== 'undefined' && console.warn) console.warn('[sxg][demand] ' + message, error && error.message ? error.message : error);
};

const readArray = (key) => {
  const raw = local.get(key, []);
  return Array.isArray(raw) ? raw : [];
};

/* ------------------------------------------------------------------ *
 * 一、写入（全部旁路）
 * ------------------------------------------------------------------ */

/** 读历史（容错：任何异常都当作空历史） */
function readHistory() {
  const raw = local.get(STORAGE_KEYS.demandHistory, {});
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

/** 写历史（带 26 周裁剪；返回是否成功） */
function writeHistory(history, now) {
  const pruned = prune(history, now, RETENTION_WEEKS);
  local.set(STORAGE_KEYS.demandHistory, pruned.history);
  return { ok: true, removed: pruned.removed };
}

/**
 * 累加一条（内部核心，失败静默）
 * @param {string} productId
 * @param {object} patch 只允许 BUCKET_FIELDS 里的数值字段
 * @param {number} at
 */
function record(productId, patch, at) {
  try {
    const id = String(productId || '');
    if (!id) return { ok: false, reason: 'missing productId' };
    const now = Number(at) || Date.now();
    const clean = {};
    for (const field of BUCKET_FIELDS) {
      const value = Number(patch && patch[field]);
      if (Number.isFinite(value) && value !== 0) clean[field] = value;
    }
    if (!Object.keys(clean).length) return { ok: true, skipped: true };
    const key = periodKeyOf(now, 'week');
    const next = accumulate(readHistory(), id, key, clean);
    writeHistory(next, now);
    return { ok: true, period: key };
  } catch (error) {
    warn('记录需求历史失败（已忽略，不影响业务）', error);
    return { ok: false, reason: 'record-failed' };
  }
}

/** 下单成功：按订单行累加成交件数与成交行数 */
export function recordOrderDemand(items, at) {
  try {
    const list = Array.isArray(items) ? items : [];
    for (const item of list) {
      if (!item || !item.productId) continue;
      record(item.productId, { actualQty: Math.max(0, Math.trunc(Number(item.qty) || 0)), orderCount: 1 }, at);
    }
    return { ok: true, lines: list.length };
  } catch (error) {
    warn('下单需求记录失败（已忽略）', error);
    return { ok: false };
  }
}

/** 创建预定：累加预定量 */
export function recordPreorderDemand(productId, qty, at) {
  try {
    return record(productId, { preorderQty: Math.max(0, Math.trunc(Number(qty) || 0)) }, at);
  } catch (error) {
    warn('预定需求记录失败（已忽略）', error);
    return { ok: false };
  }
}

/**
 * pooled 任务过期：按任务明细累加 expiredQty（**同一 taskId 只记一次**）
 * 这是修 V1「需求凭空蒸发造成断崖」的关键写入。
 * @param {Array<{taskId:string, items:Array<{productId:string, qty:number}>}>} tasks
 */
export function recordExpiredPooled(tasks, at) {
  try {
    const list = Array.isArray(tasks) ? tasks : [];
    if (!list.length) return { ok: true, tasks: 0 };
    const recorded = readArray(STORAGE_KEYS.demandExpired);
    const seen = new Set(recorded);
    let count = 0;
    for (const task of list) {
      const taskId = String((task && task.taskId) || '');
      if (!taskId || seen.has(taskId)) continue;
      for (const item of Array.isArray(task.items) ? task.items : []) {
        if (!item || !item.productId) continue;
        record(item.productId, { expiredQty: Math.max(0, Math.trunc(Number(item.qty) || 0)) }, at);
      }
      seen.add(taskId);
      count += 1;
    }
    if (count) {
      // 只保留最近 2000 个 taskId，防止无限增长
      local.set(STORAGE_KEYS.demandExpired, Array.from(seen).slice(-2000));
    }
    return { ok: true, tasks: count };
  } catch (error) {
    warn('过期需求记录失败（已忽略）', error);
    return { ok: false };
  }
}

/** 读取全部批次（生产域 + 演示在售域），并派生当前上架状态 */
function readBatchesForStockout() {
  const pick = (key) => readArray(key);
  return pick(STORAGE_KEYS.factoryBatches).concat(pick(STORAGE_KEYS.saleBatches));
}

/**
 * 售罄时长结算（**旁路**）：对比「上次观测到的上架状态」与当前状态，
 * 识别 on-sale → sold-out（记起点）与 sold-out → on-sale（结算差值并累加 stockoutMs）。
 *
 * 不依赖调用时机：下单、下单后刷新、创建预定、生产端完工、读取需求历史时都会顺手同步一次，
 * 因此即使用户在别的标签页把批次买光，下一次任意写入/读取也能把区间补上。
 * @param {{ at?: number, batches?: Array }} [options]
 */
export function syncStockout(options = {}) {
  try {
    const now = Number(options.at) || Date.now();
    const batches = Array.isArray(options.batches) ? options.batches : readBatchesForStockout();
    const prev = local.get(STORAGE_KEYS.demandListing, {});
    const previous = prev && typeof prev === 'object' && !Array.isArray(prev) ? prev : {};
    const markers = local.get(STORAGE_KEYS.demandStockout, {});
    const starts = markers && typeof markers === 'object' && !Array.isArray(markers) ? markers : {};
    let history = readHistory();
    const nextState = { ...previous };
    const nextStarts = { ...starts };
    let settled = 0;

    for (const batch of batches) {
      if (!batch || !batch.batchId || !batch.productId) continue;
      const listing = batch.listing === LISTING_STATUS.soldOut ? LISTING_STATUS.soldOut
        : batch.listing === LISTING_STATUS.onSale ? LISTING_STATUS.onSale
          : String(batch.listing || 'unknown');
      const before = previous[batch.batchId];
      // 进入售罄：只有「之前不是售罄」才算新起点（避免重复起算）
      if (listing === LISTING_STATUS.soldOut && before !== LISTING_STATUS.soldOut && !nextStarts[batch.batchId]) {
        nextStarts[batch.batchId] = now;
      }
      // 恢复在售：结算售罄时长，归到售罄开始那一周
      if (listing !== LISTING_STATUS.soldOut && nextStarts[batch.batchId]) {
        const startAt = Number(nextStarts[batch.batchId]) || now;
        const span = Math.max(0, now - startAt);
        if (span > 0) {
          history = accumulate(history, batch.productId, periodKeyOf(startAt, 'week'), { stockoutMs: span });
          settled += 1;
        }
        delete nextStarts[batch.batchId];
      }
      nextState[batch.batchId] = listing;
    }

    // 批次被删除：清掉状态与未结算的起点（不臆造区间）
    for (const batchId of Object.keys(nextState)) {
      if (!batches.some((batch) => batch && batch.batchId === batchId)) {
        delete nextState[batchId];
        delete nextStarts[batchId];
      }
    }

    if (settled) writeHistory(history, now);
    local.set(STORAGE_KEYS.demandListing, nextState);
    local.set(STORAGE_KEYS.demandStockout, nextStarts);
    return { ok: true, settled, openStarts: Object.keys(nextStarts).length };
  } catch (error) {
    warn('售罄时长结算失败（已忽略）', error);
    return { ok: false };
  }
}

/* ------------------------------------------------------------------ *
 * 二、读取（上卷 + 波动性）
 * ------------------------------------------------------------------ */

/**
 * 需求历史序列（默认最近 8 周，可按 unit 上卷）
 * @param {{ productId?:string, unit?:string, from?:number, to?:number, periods?:number }} [query]
 */
export async function getDemandHistory(query = {}) {
  syncStockout();
  const productId = String(query.productId || '');
  const unit = query.unit || 'week';
  const history = readHistory();
  const now = Number(query.to) || Date.now();
  const periods = Math.max(1, Math.trunc(Number(query.periods) || 8));
  const from = Number(query.from);

  const build = (buckets) => {
    if (Number.isFinite(from)) {
      // 显式区间：按周枚举，再用目标 unit 上卷
      const weekly = {};
      let cursor = from;
      let guard = 0;
      while (cursor <= now && guard < 520) {
        const key = periodKeyOf(cursor, 'week');
        weekly[key] = { ...emptyBucket(), ...((buckets && buckets[key]) || {}) };
        cursor += 7 * 86400000;
        guard += 1;
      }
      const rolled = rollup(weekly, unit);
      return Object.keys(rolled).sort().map((key) => ({ period: key, ...rolled[key] }));
    }
    const series = seriesOf(buckets, now, periods);
    if (unit === 'week') return series;
    const weekly = {};
    for (const row of series) weekly[row.period] = row;
    const rolled = rollup(weekly, unit);
    return Object.keys(rolled).sort().map((key) => ({ period: key, ...rolled[key] }));
  };

  if (productId) {
    return { ok: true, productId, unit, series: build(history[productId]) };
  }
  // 不传 productId：返回全部商品的聚合序列 + 各商品序列
  const totals = {};
  const byProduct = {};
  for (const [id, buckets] of Object.entries(history)) {
    byProduct[id] = build(buckets);
    for (const row of byProduct[id]) {
      const target = totals[row.period] || { period: row.period, ...emptyBucket() };
      for (const field of BUCKET_FIELDS) target[field] = (Number(target[field]) || 0) + (Number(row[field]) || 0);
      totals[row.period] = target;
    }
  }
  return {
    ok: true,
    unit,
    series: Object.keys(totals).sort().map((key) => totals[key]),
    byProduct,
  };
}

/**
 * 波动性指标（P1 骨架）
 * 数据不足时返回 `{ ok:true, data:{ available:false, reason } }` —— **不返回 0**。
 * @param {{ productId?:string, unit?:string, periods?:number }} [query]
 */
export async function getVolatility(query = {}) {
  syncStockout();
  const productId = String(query.productId || '');
  const unit = query.unit || 'week';
  const periods = Math.max(1, Math.trunc(Number(query.periods) || 8));
  const history = readHistory();
  const buckets = history[productId] || {};
  const weekly = seriesOf(buckets, Number(query.to) || Date.now(), periods);
  const series = unit === 'week'
    ? weekly
    : Object.keys(rollup(weekly.reduce((acc, row) => { acc[row.period] = row; return acc; }, {}), unit))
      .sort()
      .map((key) => ({ period: key, ...rollup(weekly.reduce((acc, row) => { acc[row.period] = row; return acc; }, {}), unit)[key] }));
  return { ok: true, productId, unit, data: computeVolatility(series) };
}

/* ------------------------------------------------------------------ *
 * 三、P2：计划展开 / 履约率 / 未来需求（**只读**，不改任何业务行为）
 * ------------------------------------------------------------------ */

/** 读某账号的计划 / 执行记录 / 模拟时钟（全部只读） */
function readUserPlanState(userId) {
  const id = String(userId || '');
  const plans = local.get(storageKey.plans(id), []);
  const logs = local.get(storageKey.planLogs(id), []);
  const clock = local.get(storageKey.clock(id), null);
  return {
    userId: id,
    plans: Array.isArray(plans) ? plans : [],
    logs: Array.isArray(logs) ? logs : [],
    clock,
    // **必须用账号模拟时钟**：定期购由 sxg:clock:<userId> 驱动，用墙钟会算错
    nowTs: clockNow(clock || { day: 0, baseTs: Date.now() }),
  };
}

/** 扫描所有「有计划的账号」（只读；用 storage 封装的 keys()，兼容真/假存储） */
function accountsWithPlans() {
  const ids = new Set();
  const keys = typeof local.keys === "function" ? local.keys() : [];
  for (const key of keys) {
    if (!key || key.indexOf(STORAGE_KEYS.plansPrefix) !== 0) continue;
    const userId = key.slice(STORAGE_KEYS.plansPrefix.length);
    const raw = local.get(storageKey.plans(userId), []);
    if (Array.isArray(raw) && raw.length) ids.add(userId);
  }
  return Array.from(ids).sort();
}

/** 某账号下**在跑**的计划（暂停 / 已完成一律排除） */
function activePlansOf(plans) {
  return (Array.isArray(plans) ? plans : []).filter((plan) => plan && plan.status === PLAN_STATUS.active);
}

/** 单个计划的命中率样本（来自执行记录，只读） */
function samplesOf(logs, planId) {
  return countOutcomes(logs, { planId });
}

/**
 * 计划展开：未来各周期的预期需求量
 * @param {{ productId?:string, specId?:string, unit?:string, periods?:number }} [query]
 */
export async function getPlanExpansion(query = {}) {
  try {
    syncStockout();
    const unit = query.unit || 'week';
    const periods = Math.max(1, Math.trunc(Number(query.periods) || 8));
    const rows = [];
    const plansOut = [];
    const ids = accountsWithPlans();
    for (const userId of ids) {
      const state = readUserPlanState(userId);
      const toTs = state.nowTs + periods * 7 * 86400000;
      for (const plan of activePlansOf(state.plans)) {
        if (query.productId && plan.productId !== query.productId) continue;
        if (query.specId && plan.specId !== query.specId) continue;
        const samples = samplesOf(state.logs, plan.id);
        const expansion = expandPlan(plan, {
          now: state.nowTs,
          toTs,
          unit,
          attempts: samples.attempts,
          hits: samples.hits,
        });
        for (const row of expansion) rows.push(row);
        const first = expansion[0] || null;
        plansOut.push({
          planId: plan.id,
          planName: plan.name,
          userId,
          productId: plan.productId,
          specId: plan.specId,
          qty: plan.qty,
          frequencyDays: (plan.schedule && plan.schedule.everyDays) || 0,
          scheduleKind: (plan.schedule && plan.schedule.kind) || '',
          clockDay: Number(state.clock && state.clock.day) || 0,
          clockNowTs: state.nowTs,
          attempts: samples.attempts,
          hits: samples.hits,
          hitRate: first ? first.hitRate : null,
          confidence: first ? first.confidence : 'low',
          defaulted: first ? first.defaulted : true,
          periods: expansion.length,
        });
      }
    }
    return {
      ok: true,
      unit,
      periods,
      series: mergeExpansions(rows),
      plans: plansOut,
      accounts: ids.length,
    };
  } catch (error) {
    warn('计划展开失败', error);
    return { ok: false, error: { code: 'EXPANSION_FAILED', message: '计划展开失败：' + (error && error.message) } };
  }
}

/**
 * 履约率（命中率）。样本不足返回 available:false（绝不返回 0 / 1）。
 * @param {{ userId?:string, planId?:string, productId?:string, windowWeeks?:number }} [query]
 */
export async function getFulfillmentRate(query = {}) {
  try {
    const windowWeeks = Math.max(1, Math.trunc(Number(query.windowWeeks) || 8));
    const ids = query.userId ? [String(query.userId)] : accountsWithPlans();
    let attempts = 0;
    let hits = 0;
    const planIds = [];
    for (const userId of ids) {
      const state = readUserPlanState(userId);
      const fromTs = state.nowTs - windowWeeks * 7 * 86400000;
      for (const plan of state.plans) {
        if (!plan) continue;
        if (query.planId && plan.id !== query.planId) continue;
        if (query.productId && plan.productId !== query.productId) continue;
        const sample = countOutcomes(state.logs, { planId: plan.id, fromTs, toTs: state.nowTs });
        attempts += sample.attempts;
        hits += sample.hits;
        planIds.push(plan.id);
      }
    }
    return { ok: true, ...computeFulfillment({ attempts, hits, windowWeeks, planIds }) };
  } catch (error) {
    warn('履约率统计失败', error);
    return { ok: false, error: { code: 'FULFILLMENT_FAILED', message: '履约率统计失败：' + (error && error.message) } };
  }
}

/**
 * 未来需求汇总（P3 输入）：historyQty / planQty / preorderQty / totalQty
 * @param {{ productId:string, specId?:string, unit?:string, periods?:number, userId?:string, to?:number }} query
 */
export async function getForecastInput(query = {}) {
  try {
    syncStockout();
    const productId = String(query.productId || '');
    const specId = query.specId ? String(query.specId) : '';
    const unit = query.unit || 'week';
    const periods = Math.max(1, Math.trunc(Number(query.periods) || 8));
    const now = Number(query.to) || Date.now();
    const buckets = readHistory()[productId] || {};
    const weekly = seriesOf(buckets, now, periods);
    const historyRows = rollupHistoryRows(weekly, unit);
    const periodIds = historyRows.map((row) => row.period);

    // 计划展开：只算未来（已发生的触发早已进 historyQty，不重复计）
    const planRows = [];
    const ids = accountsWithPlans();
    for (const userId of ids) {
      if (query.userId && userId !== String(query.userId)) continue;
      const state = readUserPlanState(userId);
      const toTs = state.nowTs + periods * 7 * 86400000;
      for (const plan of activePlansOf(state.plans)) {
        if (plan.productId !== productId) continue;
        if (specId && plan.specId !== specId) continue;
        const samples = samplesOf(state.logs, plan.id);
        const expansion = expandPlan(plan, { now: state.nowTs, toTs, unit, attempts: samples.attempts, hits: samples.hits });
        for (const row of expansion) planRows.push(row);
      }
    }
    const merged = mergeExpansions(planRows);

    // 已排队未履约的预定（fulfilled 已生成订单 → 进 history；canceled 不再占需求）
    // 按 sxg:preorders: 前缀独立扫描：没有定期购计划的账号也可能有预定
    const preorderOwners = new Set(ids);
    for (const key of typeof local.keys === "function" ? local.keys() : []) {
      if (key && key.indexOf(STORAGE_KEYS.preordersPrefix) === 0) preorderOwners.add(key.slice(STORAGE_KEYS.preordersPrefix.length));
    }
    const preorders = [];
    for (const userId of Array.from(preorderOwners).sort()) {
      const list = local.get(storageKey.preorders(userId), []);
      for (const order of Array.isArray(list) ? list : []) {
        if (!order || order.status !== PREORDER_STATUS.queued) continue;
        if (order.productId !== productId) continue;
        if (specId && order.specId !== specId) continue;
        preorders.push(order);
      }
    }

    const allPeriods = periodIds.concat(merged.map((row) => row.periodId));
    return {
      ok: true,
      productId,
      specId,
      unit,
      periods,
      series: buildForecastSeries({ periods: allPeriods, history: historyRows, planRows: merged, preorders, specId }),
      plans: merged,
    };
  } catch (error) {
    warn('未来需求汇总失败', error);
    return { ok: false, error: { code: 'FORECAST_FAILED', message: '未来需求汇总失败：' + (error && error.message) } };
  }
}

/* ------------------------------------------------------------------ *
 * 四、P3：预测接口（读数据 + 落库留痕，**不改任何业务路径**）
 * ------------------------------------------------------------------ */

/** 季节长度（按周期类型） */
function seasonLengthOf(unit) {
  if (unit === 'month') return 12;
  if (unit === 'quarter') return 4;
  if (unit === 'half') return 2;
  return unit === 'week' ? 52 : 1;
}

/**
 * 生成未来各期需求预测（P3）
 * @param {{ productId:string, specId?:string, unit?:string, periods?:number, historyPeriods?:number }} query
 */
export async function forecast(query = {}) {
  try {
    syncStockout();
    const productId = String(query.productId || '');
    const specId = query.specId ? String(query.specId) : '';
    const unit = query.unit || 'week';
    const periods = Math.max(1, Math.min(26, Math.trunc(Number(query.periods) || 4)));
    if (!productId) {
      return { ok: false, error: { code: 'PRODUCT_REQUIRED', message: '缺少 productId' } };
    }
    const now = Number(query.to) || Date.now();
    const historyPeriods = Math.max(2, Math.trunc(Number(query.historyPeriods) || 8));

    // ① 历史（P0）——上卷到目标单位
    const buckets = readHistory()[productId] || {};
    const weekly = seriesOf(buckets, now, Math.max(historyPeriods, periods + 4));
    const historyRows = rollupHistoryRows(weekly, unit);
    const historyValues = historyRows.map((row) => Math.max(0, Number(row.actualQty) || 0));
    const historyStockoutMs = historyRows.map((row) => Math.max(0, Number(row.stockoutMs) || 0));

    // ② 计划展开（P2）+ 预定（下限）
    const planRowsByPeriod = new Map();
    const planCountByPeriod = new Map();
    const ids = accountsWithPlans();
    for (const userId of ids) {
      if (query.userId && userId !== String(query.userId)) continue;
      const state = readUserPlanState(userId);
      const toTs = state.nowTs + periods * 7 * 86400000;
      for (const plan of activePlansOf(state.plans)) {
        if (plan.productId !== productId) continue;
        if (specId && plan.specId !== specId) continue;
        const samples = samplesOf(state.logs, plan.id);
        const expansion = expandPlan(plan, { now: state.nowTs, toTs, unit, attempts: samples.attempts, hits: samples.hits });
        for (const row of expansion) {
          planRowsByPeriod.set(row.periodId, (planRowsByPeriod.get(row.periodId) || 0) + row.expectedQty);
          planCountByPeriod.set(row.periodId, (planCountByPeriod.get(row.periodId) || 0) + 1);
        }
      }
    }

    const preorderByPeriod = new Map();
    const preorderOwners = new Set(ids);
    for (const key of typeof local.keys === 'function' ? local.keys() : []) {
      if (key && key.indexOf(STORAGE_KEYS.preordersPrefix) === 0) preorderOwners.add(key.slice(STORAGE_KEYS.preordersPrefix.length));
    }
    for (const userId of Array.from(preorderOwners)) {
      const list = local.get(storageKey.preorders(userId), []);
      for (const order of Array.isArray(list) ? list : []) {
        if (!order || order.status !== PREORDER_STATUS.queued) continue;
        if (order.productId !== productId) continue;
        if (specId && order.specId !== specId) continue;
        const key = periodKeyOf(Number(order.createdAt) || now, unit);
        preorderByPeriod.set(key, (preorderByPeriod.get(key) || 0) + (Math.trunc(Number(order.qty)) || 0));
      }
    }

    // ③ 未来周期列表（按目标单位往后排 periods 期）
    const future = [];
    const baseStart = periodKeyOf(now, unit);
    let cursor = now;
    for (let i = 0; i < periods; i += 1) {
      const key = periodKeyOf(cursor, unit);
      future.push(key);
      // 推进一个完整周期
      const step = unit === 'week' ? 7 : unit === 'month' ? 30 : unit === 'quarter' ? 91 : unit === 'half' ? 182 : 365;
      cursor += step * 86400000;
    }
    const uniqueFuture = Array.from(new Set(future)).filter((key) => key >= baseStart);

    const rows = forecastSeries({
      unit,
      historyValues,
      historyStockoutMs,
      seasonLength: seasonLengthOf(unit),
      window: query.window,
      weights: query.weights,
      periods: uniqueFuture.map((periodId) => ({
        periodId,
        planQty: planRowsByPeriod.get(periodId) || 0,
        preorderQty: preorderByPeriod.get(periodId) || 0,
        planCount: planCountByPeriod.get(periodId) || 0,
      })),
    });

    const generatedAt = now;
    const enriched = rows.map((row) => ({
      periodId: row.periodId,
      forecastQty: row.forecastQty,
      range: row.range,
      confidence: row.confidence,
      basis: row.basis,
      coldStart: row.coldStart,
      rangeBasis: row.rangeBasis,
      algoVersion: ALGO_VERSION,
      generatedAt,
      unit,
      productId,
      specId,
      historyPeriods: historyValues.length,
    }));

    // ④ 落库留痕（**旁路**：失败不影响返回）
    writeForecastRecords(enriched);

    return {
      ok: true,
      productId,
      specId,
      unit,
      generatedAt,
      algoVersion: ALGO_VERSION,
      series: enriched,
    };
  } catch (error) {
    warn('预测生成失败', error);
    return { ok: false, error: { code: 'FORECAST_FAILED', message: '预测生成失败：' + (error && error.message) } };
  }
}

/**
 * 写预测留痕（旁路）：只保留最近 26 期 × 商品数，超出裁剪。
 * 任何异常都不抛出 —— P5 的 MAPE 回校依赖它，但**不能让留痕失败拖垮预测**。
 */
function writeForecastRecords(rows, now = Date.now()) {
  try {
    if (!Array.isArray(rows) || !rows.length) return { ok: true, written: 0 };
    const existing = local.get(STORAGE_KEYS.forecastRecords, []);
    const list = Array.isArray(existing) ? existing : [];
    const created = rows.map((row, index) => ({
      id: 'FR' + String(now) + '-' + index + '-' + Math.random().toString(36).slice(2, 6),
      productId: row.productId,
      specId: row.specId || '',
      periodId: row.periodId,
      unit: row.unit,
      forecastQty: row.forecastQty,
      range: row.range,
      confidence: row.confidence,
      basis: row.basis,
      generatedAt: now,
      algoVersion: ALGO_VERSION,
    }));
    // 同商品同周期同算法：后来的覆盖先前的（回校用的应是「最后一次发布的预测」）
    const keyOf = (record) => record.productId + '|' + (record.specId || '') + '|' + record.unit + '|' + record.periodId + '|' + record.algoVersion;
    const fresh = new Map();
    for (const record of created) fresh.set(keyOf(record), record);
    const merged = [];
    for (const record of list) {
      const key = keyOf(record);
      if (fresh.has(key)) continue; // 被新预测覆盖
      merged.push(record);
    }
    const next = merged.concat(Array.from(fresh.values()));
    // 容量裁剪：按「商品 × 26 期」保留（超出按生成时间从旧到新丢弃）
    const perProduct = new Map();
    for (const record of next) {
      const key = record.productId + '|' + (record.specId || '');
      if (!perProduct.has(key)) perProduct.set(key, []);
      perProduct.get(key).push(record);
    }
    const kept = [];
    for (const group of perProduct.values()) {
      group.sort((a, b) => (Number(b.generatedAt) || 0) - (Number(a.generatedAt) || 0));
      const seen = new Set();
      const unique = [];
      for (const record of group) {
        if (seen.has(record.periodId)) continue;
        seen.add(record.periodId);
        unique.push(record);
      }
      kept.push(...unique.slice(0, FORECAST_DEFAULTS.retentionPeriods));
    }
    local.set(STORAGE_KEYS.forecastRecords, kept);
    return { ok: true, written: created.length, kept: kept.length };
  } catch (error) {
    warn('预测留痕写入失败（已忽略，不影响预测返回）', error);
    return { ok: false, reason: 'record-failed' };
  }
}

/** 查历史预测留痕（P5 回校用） */
export async function getForecastRecords(query = {}) {
  try {
    const list = local.get(STORAGE_KEYS.forecastRecords, []);
    let rows = Array.isArray(list) ? list : [];
    if (query.productId) rows = rows.filter((row) => row.productId === String(query.productId));
    if (query.specId) rows = rows.filter((row) => (row.specId || '') === String(query.specId));
    if (query.periodId) rows = rows.filter((row) => row.periodId === String(query.periodId));
    if (query.unit) rows = rows.filter((row) => row.unit === String(query.unit));
    rows = rows.slice().sort((a, b) => (Number(b.generatedAt) || 0) - (Number(a.generatedAt) || 0));
    return { ok: true, list: rows, total: rows.length };
  } catch (error) {
    warn('预测留痕读取失败', error);
    return { ok: false, error: { code: 'RECORDS_FAILED', message: '预测留痕读取失败：' + (error && error.message) } };
  }
}

/* ------------------------------------------------------------------ *
 * 五、P4：生产建议量（读 P3 预测 + 库存/在制 → 建议；**只读、不自动开批次**）
 * ------------------------------------------------------------------ */

/**
 * 生产建议量：把 P3 的需求预测转成「下一批该生产多少」
 *
 * 口径：
 *   · forecastQty 取 P3 的**下一期**预测（periods=1）
 *   · safetyStock 用统计口径 z×σ；σ 不可用时退回「种子库存×30%」并标 basis
 *   · onHand = 该商品在售批次剩余之和（无批次则退回 product.stock）
 *   · wip = 生产端 queued/running 批次数量之和
 *   · **只给建议，绝不自动生成生产批次**
 *
 * @param {{ productId?:string, unit?:string, serviceLevel?:number }} [query]
 */
export async function getProductionSuggestions(query = {}) {
  try {
    syncStockout();
    const unit = query.unit || 'week';
    const serviceLevel = query.serviceLevel === undefined ? DEFAULT_SERVICE_LEVEL : Number(query.serviceLevel);
    const products = local.get(STORAGE_KEYS.products, []);
    const list = Array.isArray(products) ? products : [];
    const nowBatches = readBatchesForStockout().map((batch) => withBatchListing(batch, Date.now()));
    const factoryBatches = readArray(STORAGE_KEYS.factoryBatches);

    const targets = query.productId ? list.filter((item) => item && item.id === String(query.productId)) : list;
    const suggestions = [];
    for (const product of targets) {
      if (!product) continue;
      const specs = Array.isArray(product.specs) && product.specs.length ? product.specs : [{ id: '', label: '' }];
      const ownBatches = nowBatches.filter((batch) => batch && batch.productId === product.id);
      const onHand = ownBatches.length
        ? ownBatches.reduce((sum, batch) => sum + Math.max(0, Number(batch.sellableQty || 0) - Number(batch.soldQty || 0)), 0)
        : Math.max(0, Math.trunc(Number(product.stock) || 0));
      const wip = factoryBatches
        .filter((batch) => batch && batch.productId === product.id && (batch.status === BATCH_STATUS.queued || batch.status === BATCH_STATUS.running))
        .reduce((sum, batch) => sum + Math.max(0, Math.trunc(Number(batch.qty) || 0)), 0);

      const forecastResult = await forecast({ productId: product.id, unit, periods: 1 });
      const next = forecastResult && forecastResult.ok && forecastResult.series.length ? forecastResult.series[0] : null;
      const forecastQty = next ? Math.max(0, Number(next.forecastQty) || 0) : 0;
      const sigma = next && Number.isFinite(Number(next.sigma)) ? Number(next.sigma) : null;
      const seedStock = Number(product.seedStock) || Number(product.stock) || 0;
      const safety = safetyStockOf({ sigma, serviceLevel, seedStock });

      for (const spec of specs) {
        const params = normalizeProductionParams(product, spec.id);
        const specOnHand = ownBatches.length
          ? ownBatches
            .filter((batch) => (batch.specId || '') === (spec.id || ''))
            .reduce((sum, batch) => sum + Math.max(0, Number(batch.sellableQty || 0) - Number(batch.soldQty || 0)), 0)
          : onHand;
        const result = suggestProduction({
          forecastQty,
          safetyStock: safety.value,
          onHand: specOnHand,
          wip,
          yieldRate: params.yieldRate,
          minBatchQty: params.minBatchQty,
          capacityCap: params.capacityCapPerPeriod,
        });
        suggestions.push({
          productId: product.id,
          productTitle: product.title,
          emoji: product.emoji || '🛍️',
          specId: spec.id || '',
          specLabel: spec.label || '',
          forecastQty,
          forecastConfidence: next ? next.confidence : 'low',
          coldStart: next ? Boolean(next.coldStart) : true,
          forecastRange: next ? next.range : null,
          safetyStock: safety.value,
          safetyBasis: safety.basis,
          safetySource: safety.source,
          sigma: safety.sigma,
          z: safety.z,
          onHand: specOnHand,
          wip,
          production: {
            yieldRate: params.yieldRate,
            minBatchQty: params.minBatchQty,
            capacityCapPerPeriod: params.capacityCapPerPeriod,
            leadTimeDays: params.leadTimeDays,
            defaulted: params.defaulted,
            specOverridden: params.specOverridden,
          },
          ...result,
        });
      }
    }

    const actionable = suggestions.filter((row) => !row.error && row.suggestedQty > 0);
    const truncated = suggestions.filter((row) => row.truncated);
    return {
      ok: true,
      unit,
      serviceLevel,
      list: suggestions,
      totals: {
        products: suggestions.length,
        actionable: actionable.length,
        suggestedQty: actionable.reduce((sum, row) => sum + row.suggestedQty, 0),
        truncated: truncated.length,
        shortfall: truncated.reduce((sum, row) => sum + row.shortfall, 0),
      },
      generatedAt: Date.now(),
    };
  } catch (error) {
    warn('生产建议生成失败', error);
    return { ok: false, error: { code: 'SUGGEST_FAILED', message: '生产建议生成失败：' + (error && error.message) } };
  }
}

export const demandApi = {
  recordOrderDemand,
  recordPreorderDemand,
  recordExpiredPooled,
  syncStockout,
  getDemandHistory,
  getVolatility,
  getPlanExpansion,
  getFulfillmentRate,
  getForecastInput,
  forecast,
  getForecastRecords,
  getProductionSuggestions,
};

export default demandApi;
