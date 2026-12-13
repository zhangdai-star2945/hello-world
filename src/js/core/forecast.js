/**
 * 定期购 · 预测纯计算层（P2）
 * ------------------------------------------------------------------
 * 三件事（docs/19 §十三/§十四、docs/23 P2）：
 *   1. `expandPlan()`      把单个定期购计划展开成「未来各周期的预期需求量」
 *   2. `computeFulfillment()` 计划的历史命中率（履约率）
 *   3. `buildForecastSeries()` 历史实销 + 计划展开 + 未履约预定 → 每期一条（P3 的输入）
 *
 * 三条硬约束（也是探针重点）：
 *   · **时间一律由调用方传入**（`now` 必须是「该账号模拟时钟」的毫秒），本文件绝不读 `Date.now()`；
 *   · **条件型计划用命中率折减**：`expectedQty = rawQty × hitRate`，否则系统性高估；
 *   · **样本不足返回 `available:false`**，绝不返回 0 / 1 冒充结论。
 *
 * 依赖：`core/plan.js` 的纯函数 `computeNextRun`（只读复用，不改判定逻辑）、`core/period.js` 的周期键。
 */

import { PREORDER_STATUS } from './constants.js';
import { computeNextRun } from './plan.js';
import { BUCKET_FIELDS, defaultMerge, periodKeyOf, rollup } from './period.js';
import { emptyBucket } from './period.js';

const DAY_MS = 86400000;

/** 冷启动命中率：没有历史样本时的默认值（必须带出去，便于解释） */
export const COLD_START_HIT_RATE = 0.5;

/** 履约率最小样本量：少于它一律 available:false */
export const MIN_FULFILLMENT_SAMPLE = 4;

/** 置信度门槛：≥4 次 high，1–3 次 mid，0 次 low */
export const CONFIDENCE_HIGH_SAMPLE = 4;

/**
 * 「算命中」的执行结果（条件满足 → 产生了需求，无论成交还是待确认/转预定）
 * 其余（`skipped` 等）算作「触发但未命中」。
 */
export const HIT_OUTCOMES = ['auto-ordered', 'pending', 'preordered'];

/** 一次展开里最多产出多少个触发点（防 while 死循环） */
export const MAX_OCCURRENCES = 400;

/* ------------------------------------------------------------------ *
 * 一、计划展开
 * ------------------------------------------------------------------ */

/**
 * 计划在 [fromTs, toTs] 内会触发的时刻列表（毫秒，升序）。
 * 只依赖 `plan.nextRunAt` / `plan.lastRunAt` 与 `computeNextRun`（纯函数，不改任何状态）。
 * **once 型**：只有 `nextRunAt` 落在窗口内才算 1 次（`computeNextRun` 对 once 返回 Infinity）。
 */
export function occurrenceInstants(plan, fromTs, toTs) {
  const item = plan || {};
  const from = Number(fromTs);
  const to = Number(toTs);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return [];
  const schedule = item.schedule || {};
  const kind = schedule.kind || "weekly";

  // once：只有 nextRunAt 落在窗口内才算 1 次
  if (kind === "once") {
    const at = Number(item.nextRunAt);
    return Number.isFinite(at) && at >= from && at <= to ? [at] : [];
  }

  // 间隔型：以「下一次运行时刻」为锚点做等差推进（与 plan-api 的 nextRunAt 口径一致），
  // 锚点不可用时退回 lastRunAt / createdAt。等差推进避免逐次 computeNextRun 时
  // 因 lastRunAt 与 nextRunAt 不在同一网格上而多算一次。
  if (kind === "interval") {
    const step = Math.max(1, Math.trunc(Number(schedule.everyDays) || 7)) * DAY_MS;
    let anchor = Number(item.nextRunAt);
    if (!Number.isFinite(anchor) || anchor < from) {
      const base = Number(item.lastRunAt);
      anchor = Number.isFinite(base) ? base : Number(item.createdAt);
    }
    if (!Number.isFinite(anchor)) return [];
    // 第一个 >= from 的网格点（anchor 本身若在窗口内则保留）
    let k = anchor >= from ? 0 : Math.ceil((from - anchor) / step);
    let ts = anchor + k * step;
    const out = [];
    let guard = 0;
    while (ts <= to && guard < MAX_OCCURRENCES) {
      out.push(ts);
      ts += step;
      guard += 1;
    }
    return out;
  }

  // weekly / monthly 等：用 computeNextRun 迭代（纯函数，只读）
  let cursor = Number(item.nextRunAt);
  if (!Number.isFinite(cursor)) cursor = computeNextRun(item, from);
  let guard = 0;
  while (cursor < from && guard < MAX_OCCURRENCES) {
    cursor = computeNextRun(item, cursor);
    guard += 1;
  }
  const out = [];
  while (Number.isFinite(cursor) && cursor <= to && guard < MAX_OCCURRENCES) {
    out.push(cursor);
    cursor = computeNextRun(item, cursor);
    guard += 1;
  }
  return out;
}

/**
 * 计划在一个周期内的触发次数（用于「freqDays=1 与 7 差 7 倍」这类断言）
 * @param {object} plan
 * @param {{ periodStart:number, periodEnd:number }} span
 */
export function occurrencesInSpan(plan, span) {
  const start = Number(span && span.periodStart);
  const end = Number(span && span.periodEnd);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 0;
  return occurrenceInstants(plan, start, end - 1).length;
}

/**
 * 单个计划的命中率（纯函数，入参是已经统计好的样本数）
 * @param {number} attempts 应触发次数（有判定记录的次数）
 * @param {number} hits 命中次数（条件满足 / 已下单 / 已转预定）
 * @returns {{hitRate:number, confidence:'high'|'mid'|'low', sampleSize:number, source:string, defaulted:boolean}}
 */
export function hitRateOf(attempts, hits) {
  const tries = Math.max(0, Math.trunc(Number(attempts) || 0));
  const ok = Math.max(0, Math.min(tries, Math.trunc(Number(hits) || 0)));
  if (tries === 0) {
    return {
      hitRate: COLD_START_HIT_RATE,
      confidence: 'low',
      sampleSize: 0,
      source: 'cold-start',
      defaulted: true,
      defaults: { hitRate: COLD_START_HIT_RATE, reason: '该计划还没有执行记录，用冷启动默认值' },
    };
  }
  return {
    hitRate: ok / tries,
    confidence: tries >= CONFIDENCE_HIGH_SAMPLE ? 'high' : 'mid',
    sampleSize: tries,
    source: 'history',
    defaulted: false,
    defaults: null,
  };
}

/**
 * 把单个计划展开成「每周期一条」的预期需求。
 *
 * @param {object} plan 计划对象（需含 schedule / qty / nextRunAt / status）
 * @param {{ now:number, toTs:number, unit?:string, attempts?:number, hits?:number }} options
 *        `now` **必须是该账号模拟时钟的毫秒**（不是墙钟）
 * @returns {Array<{periodId, occurrences, rawQty, hitRate, expectedQty, confidence, sampleSize, defaulted}>}
 */
export function expandPlan(plan, options = {}) {
  const item = plan || {};
  const now = Number(options.now);
  const toTs = Number(options.toTs);
  if (!Number.isFinite(now) || !Number.isFinite(toTs) || toTs < now) return [];
  const unit = options.unit || 'week';
  const rate = hitRateOf(options.attempts || 0, options.hits || 0);
  const qty = Math.max(0, Math.trunc(Number(item.qty) || 0));

  // 只展开**未来**（> now）：已经发生过的触发已计入历史实销，重复展开会虚高
  const instants = occurrenceInstants(item, now + 1, toTs - 1);
  if (!instants.length) return [];

  const buckets = new Map();
  for (const at of instants) {
    const periodId = periodKeyOf(at, unit);
    if (!buckets.has(periodId)) buckets.set(periodId, []);
    buckets.get(periodId).push(at);
  }

  return Array.from(buckets.keys()).sort().map((periodId) => {
    const occurrences = buckets.get(periodId).length;
    const rawQty = qty * occurrences;
    return {
      periodId,
      occurrences,
      rawQty,
      hitRate: rate.hitRate,
      expectedQty: rawQty * rate.hitRate,
      confidence: rate.confidence,
      sampleSize: rate.sampleSize,
      defaulted: rate.defaulted,
      defaults: rate.defaults,
    };
  });
}

/** 多计划展开后按周期合并（同一周期累加） */
export function mergeExpansions(rows) {
  const out = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row) continue;
    const current = out.get(row.periodId) || {
      periodId: row.periodId,
      occurrences: 0,
      rawQty: 0,
      expectedQty: 0,
      hitRateWeighted: 0,
      confidence: 'low',
      plans: 0,
    };
    current.occurrences += row.occurrences;
    current.rawQty += row.rawQty;
    current.expectedQty += row.expectedQty;
    current.plans += 1;
    const rank = { low: 0, mid: 1, high: 2 };
    if (rank[row.confidence] > rank[current.confidence]) current.confidence = row.confidence;
    out.set(row.periodId, current);
  }
  return Array.from(out.values())
    .sort((a, b) => (a.periodId < b.periodId ? -1 : a.periodId > b.periodId ? 1 : 0))
    .map((row) => ({
      periodId: row.periodId,
      occurrences: row.occurrences,
      rawQty: row.rawQty,
      expectedQty: row.expectedQty,
      // 合并后的有效命中率（按 rawQty 加权，仅用于解释）
      hitRate: row.rawQty > 0 ? row.expectedQty / row.rawQty : COLD_START_HIT_RATE,
      confidence: row.confidence,
      plans: row.plans,
    }));
}

/* ------------------------------------------------------------------ *
 * 二、履约率
 * ------------------------------------------------------------------ */

/**
 * 从执行记录里统计「应触发 / 命中」次数（纯函数）。
 * 只有带 `outcome` 的判定型记录才计入；`saved/paused/resumed/once-done` 这类非触发记录跳过。
 * @param {Array<object>} logs 计划执行记录（plan-api 写入的 sxg:plan-logs）
 * @param {{ planId?:string, fromTs?:number, toTs?:number }} [filter]
 */
export function countOutcomes(logs, filter = {}) {
  const list = Array.isArray(logs) ? logs : [];
  const planId = filter.planId ? String(filter.planId) : '';
  const from = Number.isFinite(Number(filter.fromTs)) ? Number(filter.fromTs) : -Infinity;
  const to = Number.isFinite(Number(filter.toTs)) ? Number(filter.toTs) : Infinity;
  const decisionOutcomes = new Set(['auto-ordered', 'pending', 'preordered', 'skipped']);
  let attempts = 0;
  let hits = 0;
  for (const log of list) {
    if (!log || !log.outcome) continue;
    if (planId && log.planId !== planId) continue;
    const at = Number(log.at);
    if (!Number.isFinite(at) || at < from || at > to) continue;
    if (!decisionOutcomes.has(log.outcome)) continue;
    attempts += 1;
    if (HIT_OUTCOMES.indexOf(log.outcome) >= 0) hits += 1;
  }
  return { attempts, hits };
}

/**
 * 履约率（命中率）。样本不足返回 `available:false`，**不返回 0/1**。
 * @param {{ attempts:number, hits:number, windowWeeks?:number, planIds?:Array<string> }} input
 */
export function computeFulfillment(input = {}) {
  const attempts = Math.max(0, Math.trunc(Number(input.attempts) || 0));
  const hits = Math.max(0, Math.min(attempts, Math.trunc(Number(input.hits) || 0)));
  const windowWeeks = Math.max(1, Math.trunc(Number(input.windowWeeks) || 8));
  const planIds = Array.isArray(input.planIds) ? input.planIds.slice() : [];
  if (attempts < MIN_FULFILLMENT_SAMPLE) {
    return {
      available: false,
      reason: '样本不足：窗口内只有 ' + attempts + ' 次触发记录，至少需要 ' + MIN_FULFILLMENT_SAMPLE + ' 次才能估计履约率',
      sampleSize: attempts,
      windowWeeks,
      planIds,
      minSample: MIN_FULFILLMENT_SAMPLE,
    };
  }
  return {
    available: true,
    rate: hits / attempts,
    hits,
    attempts,
    sampleSize: attempts,
    windowWeeks,
    planIds,
    confidence: attempts >= CONFIDENCE_HIGH_SAMPLE ? 'high' : 'mid',
  };
}

/* ------------------------------------------------------------------ *
 * 三、未来需求汇总（P3 输入）
 * ------------------------------------------------------------------ */

/**
 * 把「历史实销 / 计划展开 / 已排队预定」合成每期一条。
 *
 * **去重口径**（关键）：
 *   · `planQty` 只来自**未来**触发点（`expandPlan` 从 now+1 起展开），已发生的触发早已进 `historyQty`；
 *   · `preorderQty` 只算 `status==='queued'` 的预定（`fulfilled` 已生成订单 → 进 history，
 *     `canceled` 不再占需求），按 `createdAt` 归属周期；
 *   · 因此 `totalQty = historyQty + planQty + preorderQty` 不会重复计同一笔需求。
 *
 * @param {{ periods:Array<string>, history:Array<object>, planRows:Array<object>, preorders:Array<object>, specId?:string }} input
 */
export function buildForecastSeries(input = {}) {
  const periods = Array.isArray(input.periods) ? input.periods : [];
  const history = Array.isArray(input.history) ? input.history : [];
  const planRows = Array.isArray(input.planRows) ? input.planRows : [];
  const preorders = Array.isArray(input.preorders) ? input.preorders : [];

  const index = new Map();
  for (const periodId of periods) {
    index.set(periodId, { periodId, historyQty: 0, planQty: 0, preorderQty: 0 });
  }
  const ensure = (periodId) => {
    if (!index.has(periodId)) index.set(periodId, { periodId, historyQty: 0, planQty: 0, preorderQty: 0 });
    return index.get(periodId);
  };

  for (const row of history) {
    if (!row || !row.period) continue;
    ensure(row.period).historyQty += Math.max(0, Number(row.actualQty) || 0);
  }
  for (const row of planRows) {
    if (!row || !row.periodId) continue;
    ensure(row.periodId).planQty += Math.max(0, Math.round(Number(row.expectedQty) || 0));
  }
  for (const order of preorders) {
    if (!order || order.status !== PREORDER_STATUS.queued) continue;
    if (input.specId && order.specId !== input.specId) continue;
    const at = Number(order.createdAt);
    if (!Number.isFinite(at)) continue;
    ensure(periodKeyOf(at, 'week')).preorderQty += Math.max(0, Math.trunc(Number(order.qty) || 0));
  }

  return Array.from(index.values())
    .sort((a, b) => (a.periodId < b.periodId ? -1 : a.periodId > b.periodId ? 1 : 0))
    .map((row) => ({
      periodId: row.periodId,
      historyQty: row.historyQty,
      planQty: row.planQty,
      preorderQty: row.preorderQty,
      totalQty: row.historyQty + row.planQty + row.preorderQty,
    }));
}

/** 把周历史行上卷到目标单位（供 buildForecastSeries 的 periods 对齐） */
export function rollupHistoryRows(rows, unit) {
  const weekly = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || !row.period) continue;
    weekly[row.period] = row;
  }
  if (unit === 'week') return Object.keys(weekly).sort().map((key) => weekly[key]);
  const rolled = rollup(weekly, unit, defaultMerge);
  return Object.keys(rolled).sort().map((key) => ({ period: key, ...emptyBucket(), ...rolled[key] }));
}

export { BUCKET_FIELDS };

/* ------------------------------------------------------------------ *
 * 四、P3：预测模型 v1（加权移动平均 × 季节 + 计划 + 缺货修正 + 区间 + 可解释）
 * ------------------------------------------------------------------ */

/** 预测算法版本（留痕里带出去，P5 回校时按版本分组） */
export const ALGO_VERSION = 'v1';

/** P3 默认参数（全部可在调用时覆盖） */
export const FORECAST_DEFAULTS = {
  /** 加权移动平均的期数 */
  window: 4,
  /** 权重按**时间正序**（旧 → 新）：最后一个给最新一期，会自动归一化 */
  weights: [0.1, 0.2, 0.3, 0.4],
  /** 缺货修正系数上限（防「整期缺货」把预测炸到 ×2 以上） */
  maxStockoutFactor: 1.5,
  /** 样本不足时的经验区间比例（±30%） */
  fallbackRangeRatio: 0.3,
  /** 季节指数至少需要几期（完整周期） */
  seasonMinPeriods: 2,
  /** 留痕保留期数 */
  retentionPeriods: 26,
};

/** 周期毫秒长度（周固定；月/季/半年/年按月折算，仅用于缺货占比） */
function periodMsOf(unit) {
  if (unit === 'month') return 30 * 86400000;
  if (unit === 'quarter') return 91 * 86400000;
  if (unit === 'half') return 182 * 86400000;
  if (unit === 'year') return 365 * 86400000;
  return 7 * 86400000;
}

/**
 * 加权移动平均基线（纯函数）
 *
 * `weights` 按**时间正序**（旧 → 新）：最后一个权重给最新一期。默认 [0.1,0.2,0.3,0.4]，
 * 即「4 期历史 10/20/30/40 → 0.1×10 + 0.2×20 + 0.3×30 + 0.4×40 = 30」。
 * 不足 window 期时取权重表末尾若干项（保持「最新的权重最大」）并归一化。
 *
 * @param {number[]} values 升序的历史各期值（最后一个是最新一期）
 * @param {{ weights?:number[], window?:number }} [options]
 * @returns {{ baseline:number, used:number, weights:number[] }}
 */
export function weightedBaseline(values, options = {}) {
  const all = (Array.isArray(values) ? values : []).map((v) => Math.max(0, Number(v) || 0));
  const window = Math.max(1, Math.trunc(Number(options.window) || FORECAST_DEFAULTS.window));
  const take = all.slice(-window); // 保持时间正序：旧 → 新
  if (!take.length) return { baseline: 0, used: 0, weights: [] };
  const allWeights = Array.isArray(options.weights) ? options.weights : FORECAST_DEFAULTS.weights;
  const raw = allWeights.slice(-take.length); // 权重表末尾对应最近几期
  const sum = raw.reduce((acc, w) => acc + (Number(w) || 0), 0);
  const weights = sum > 0 ? raw.map((w) => (Number(w) || 0) / sum) : raw.map(() => 1 / take.length);
  const baseline = take.reduce((acc, value, index) => acc + value * (weights[index] || 0), 0);
  return { baseline, used: take.length, weights };
}

/**
 * 季节指数：同相位历史均值 / 总均值
 * 需要 ≥ `seasonMinPeriods` 个完整周期（同相位至少 2 个点）才算得出来，否则 1.0。
 * @param {number[]} values 升序历史（按周/月等）
 * @param {number} seasonLength 一个季节的长度（周=52、月=12、季=4、半年=2、年=1）
 */
export function seasonIndexOf(values, seasonLength) {
  const all = (Array.isArray(values) ? values : []).map((v) => Math.max(0, Number(v) || 0));
  const len = Math.max(1, Math.trunc(Number(seasonLength) || 1));
  if (len === 1) return { index: 1, available: false, reason: '年周期无季节可比（len=1）' };
  const mean = all.length ? all.reduce((a, b) => a + b, 0) / all.length : 0;
  if (!mean) return { index: 1, available: false, reason: '均值为 0，无法算季节指数' };
  // 取与「下一期」同相位的样本：位置 i ≡ 最新位置 (mod len)
  const samePhase = [];
  for (let i = all.length - len; i >= 0; i -= len) samePhase.push(all[i]);
  if (samePhase.length < FORECAST_DEFAULTS.seasonMinPeriods) {
    return { index: 1, available: false, reason: '数据不足=' + samePhase.length + ' 个同相位点（需 ≥' + FORECAST_DEFAULTS.seasonMinPeriods + '）' };
  }
  const phaseMean = samePhase.reduce((a, b) => a + b, 0) / samePhase.length;
  return { index: phaseMean / mean, available: true, reason: '同相位 ' + samePhase.length + ' 期均值 ' + phaseMean.toFixed(1) + ' / 总均值 ' + mean.toFixed(1) };
}

/**
 * 缺货修正系数：1 + 缺货天数/周期天数，**上限 1.5**
 * @param {number} stockoutMs 该期售罄毫秒
 * @param {string} unit 周期类型
 */
export function stockoutFactorOf(stockoutMs, unit = 'week') {
  const span = periodMsOf(unit);
  const ratio = Math.max(0, Math.min(1, (Number(stockoutMs) || 0) / span));
  const factor = Math.min(FORECAST_DEFAULTS.maxStockoutFactor, 1 + ratio);
  return {
    factor,
    ratio,
    stockoutDays: (ratio * span) / 86400000,
    periodDays: span / 86400000,
  };
}

/**
 * 残差标准差 σ（纯函数）：用最近 window 期「实际 - 基线」的残差
 * 样本不足（< 3）返回 null，由调用方退化为经验比例区间。
 */
export function residualStddev(values, window = FORECAST_DEFAULTS.window) {
  const all = (Array.isArray(values) ? values : []).map((v) => Math.max(0, Number(v) || 0));
  if (all.length < 3) return null;
  const take = all.slice(-Math.max(3, Math.trunc(window)));
  const residuals = take.map((value, index) => {
    const history = take.slice(0, index);
    if (!history.length) return 0;
    const base = history.reduce((a, b) => a + b, 0) / history.length;
    return value - base;
  });
  const mean = residuals.reduce((a, b) => a + b, 0) / residuals.length;
  const variance = residuals.reduce((sum, r) => sum + (r - mean) ** 2, 0) / residuals.length;
  return Math.sqrt(variance);
}

/**
 * 单期预测（核心纯函数）。入参全是**已经取好的数据**，不读存储、不取时间。
 *
 * @param {object} input
 * @param {number[]} input.historyValues   升序历史各期实销（P0 的 actualQty 上卷后）
 * @param {number[]} [input.historyStockoutMs] 与 historyValues 对齐的售罄毫秒
 * @param {number} [input.planQty]         该期计划展开量（P2 的 expectedQty，已含命中率折减）
 * @param {number} [input.preorderQty]     该期已排队预定量（下限，不是加项）
 * @param {number} [input.planCount]       参与的计划个数（用于 basis 文案）
 * @param {string} [input.unit]
 * @param {number} [input.seasonIndex]     季节指数（不传则按 historyValues 自算）
 * @param {number} [input.seasonLength]
 * @param {number} [input.stockoutMs]      预测期的缺货毫秒（无则用最近一期的）
 */
export function forecastOnce(input = {}) {
  const unit = input.unit || 'week';
  const historyValues = (Array.isArray(input.historyValues) ? input.historyValues : []).map((v) => Math.max(0, Number(v) || 0));
  const planQty = Math.max(0, Math.round(Number(input.planQty) || 0));
  const preorderQty = Math.max(0, Math.round(Number(input.preorderQty) || 0));
  const planCount = Math.max(0, Math.trunc(Number(input.planCount) || 0));

  // —— 冷启动：历史 < 2 期 → max(planQty, preorderQty)，标 low + 说明默认值 ——
  if (historyValues.length < 2) {
    const base = Math.max(planQty, preorderQty);
    const basis = [
      { part: '基线', value: 0, note: '历史不足（' + historyValues.length + ' 期，需 ≥2 期）→ 不用加权基线' },
      { part: '计划', value: planQty, note: planCount ? planCount + ' 个计划已含命中率折减' : '无在跑计划' },
      { part: '预定下限', value: preorderQty, note: '取 max(计划, 预定)，预定不是加项' },
      { part: '默认值', value: base, note: '冷启动：用 max(计划, 预定) 兜底，不返回 0 冒充没有需求' },
    ];
    return {
      forecastQty: base,
      range: [base, base],
      confidence: 'low',
      coldStart: true,
      basis,
      sigma: null,
      rangeBasis: '冷启动:不估区间',
    };
  }

  // ① 加权基线
  const base = weightedBaseline(historyValues, { window: input.window, weights: input.weights });
  // ② 季节指数
  const season = Number.isFinite(Number(input.seasonIndex))
    ? { index: Number(input.seasonIndex), available: true, reason: '调用方给定' }
    : seasonIndexOf(historyValues, input.seasonLength || 1);
  // ③ 计划叠加
  const withPlan = base.baseline * season.index + planQty;
  // ④ 预定下限（不是加项）
  const floored = Math.max(withPlan, preorderQty);
  // ⑤ 缺货修正（夹到 1.5）
  const stockoutSource = Number.isFinite(Number(input.stockoutMs))
    ? Number(input.stockoutMs)
    : (Array.isArray(input.historyStockoutMs) && input.historyStockoutMs.length
      ? Number(input.historyStockoutMs[input.historyStockoutMs.length - 1]) || 0
      : 0);
  const stock = stockoutFactorOf(stockoutSource, unit);
  const corrected = floored * stock.factor;

  // ⑥ 区间
  const sigma = residualStddev(historyValues, input.window);
  const rounded = Math.max(0, Math.round(corrected));
  let range;
  let rangeBasis;
  if (sigma !== null && sigma > 0) {
    range = [Math.max(0, Math.round(corrected - sigma)), Math.round(corrected + sigma)];
    rangeBasis = '残差标准差 σ=' + sigma.toFixed(2);
  } else {
    const spread = Math.round(corrected * FORECAST_DEFAULTS.fallbackRangeRatio);
    range = [Math.max(0, rounded - spread), rounded + spread];
    rangeBasis = '经验比例 ±' + Math.round(FORECAST_DEFAULTS.fallbackRangeRatio * 100) + '%（样本不足以估残差）';
  }

  const confidence = base.used >= 4 && season.available ? 'high' : base.used >= 2 ? 'mid' : 'low';
  const basis = [
    { part: '基线', value: Number(base.baseline.toFixed(2)), note: '近 ' + base.used + ' 期加权（' + base.weights.map((w) => Math.round(w * 100) + '%').join('/') + '）' },
    { part: '季节', value: Number(season.index.toFixed(3)), note: season.available ? season.reason : '季节:数据不足=1.0（' + season.reason + '）' },
    { part: '计划', value: planQty, note: planCount ? planCount + ' 个计划已含命中率折减' : '无在跑计划' },
    { part: '预定下限', value: preorderQty, note: preorderQty > withPlan ? '预定 ' + preorderQty + ' 件高于计算值 → 以预定为下限' : '计算值已高于预定量' },
    { part: '缺货修正', value: Number(stock.factor.toFixed(3)), note: '缺货 ' + stock.stockoutDays.toFixed(1) + ' 天 / ' + stock.periodDays + ' 天（上限 ' + FORECAST_DEFAULTS.maxStockoutFactor + '）' },
  ];

  return {
    forecastQty: rounded,
    range,
    confidence,
    coldStart: false,
    basis,
    sigma,
    rangeBasis,
    // 中间量（便于 P5 回校与调试，不对外承诺）
    trace: {
      baseline: base.baseline,
      seasonIndex: season.index,
      withPlan,
      floored,
      stockoutFactor: stock.factor,
      corrected,
    },
  };
}

/**
 * 多期预测：对「未来 N 期」逐期生成（每期的 planQty / preorderQty 由调用方按周期给）。
 * @param {{ unit?:string, historyValues:number[], historyStockoutMs?:number[],
 *           periods:Array<{periodId:string, planQty?:number, preorderQty?:number, planCount?:number, stockoutMs?:number}>,
 *           seasonLength?:number }} input
 */
export function forecastSeries(input = {}) {
  const unit = input.unit || 'week';
  const historyValues = Array.isArray(input.historyValues) ? input.historyValues : [];
  const historyStockoutMs = Array.isArray(input.historyStockoutMs) ? input.historyStockoutMs : [];
  const periods = Array.isArray(input.periods) ? input.periods : [];
  let rolling = historyValues.slice();
  return periods.map((period) => {
    const result = forecastOnce({
      unit,
      historyValues: rolling,
      historyStockoutMs,
      planQty: period.planQty,
      preorderQty: period.preorderQty,
      planCount: period.planCount,
      stockoutMs: period.stockoutMs,
      seasonLength: input.seasonLength,
      window: input.window,
      weights: input.weights,
    });
    // 滚动：把本期预测当作历史继续下推（避免多期全是同一基线）
    rolling = rolling.concat([result.forecastQty]);
    return { periodId: period.periodId, ...result };
  });
}
