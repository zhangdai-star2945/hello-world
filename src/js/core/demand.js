/**
 * 定期购 · 需求历史与波动性（P0 地基，纯函数）
 * ------------------------------------------------------------------
 * 数据结构（`sxg:demand:history`，按 productId 归集，每周一条）：
 *   history[productId]['2026-W50'] = {
 *     actualQty, orderCount, preorderQty, expiredQty, stockoutMs
 *   }
 *
 * 为什么这几个字段（docs/23 §五的 V1/V2/V4）：
 *   · actualQty     真实成交 —— 基础序列
 *   · preorderQty   预定量 —— 修「售罄期间需求被低估」（V2）
 *   · expiredQty    过期失效的 pooled 任务量 —— 修「需求凭空蒸发造成的断崖」（V1）
 *   · stockoutMs    售罄时长 —— 修「幸存者偏差」（V4）
 *
 * 本文件只有纯函数：不读写存储、不碰时间（now 一律由调用方传入）。
 */

import { RETENTION_WEEKS, addWeeks, emptyBucket, periodKeyOf, sortWeekKeys, weekKeyToStart } from './period.js';

/** 单桶合并（数值累加） */
export function mergeBucket(target, patch) {
  const out = { ...emptyBucket(), ...(target || {}) };
  for (const [key, value] of Object.entries(patch || {})) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      out[key] = (Number(out[key]) || 0) + value;
    }
  }
  return out;
}

/** 在历史里累加一条（返回**新**对象，不改入参） */
export function accumulate(history, productId, periodKey, patch) {
  const base = history && typeof history === 'object' ? history : {};
  const product = String(productId || '');
  if (!product || !periodKey) return base;
  const bucket = (base[product] && base[product][periodKey]) || emptyBucket();
  return {
    ...base,
    [product]: {
      ...(base[product] || {}),
      [periodKey]: mergeBucket(bucket, patch),
    },
  };
}

/**
 * 26 周滚动裁剪：只保留「以 now 所在周为终点」往前 26 周的桶。
 * 返回 { history, removed }（removed = 被裁掉的周键数，便于断言）
 */
export function prune(history, now, weeks = RETENTION_WEEKS) {
  const base = history && typeof history === 'object' ? history : {};
  const currentStart = weekKeyToStart(periodKeyOf(now, 'week'));
  const cutoff = addWeeks(currentStart === null ? Number(now) : currentStart, -(Math.max(1, weeks) - 1));
  let removed = 0;
  const out = {};
  for (const [productId, buckets] of Object.entries(base)) {
    const kept = {};
    for (const key of sortWeekKeys(Object.keys(buckets || {}))) {
      const start = weekKeyToStart(key);
      if (start === null || start < cutoff) {
        removed += 1;
        continue;
      }
      kept[key] = buckets[key];
    }
    if (Object.keys(kept).length) out[productId] = kept;
  }
  return { history: out, removed, cutoff };
}

/** 读取某商品最近 n 周（含空周补零）的序列：[{ period, actualQty, ... }]，按时间升序 */
export function seriesOf(buckets, now, periods) {
  const count = Math.max(1, Math.trunc(Number(periods) || 8));
  const currentStart = weekKeyToStart(periodKeyOf(now, 'week'));
  const list = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const start = addWeeks(currentStart === null ? Number(now) : currentStart, -i);
    const key = periodKeyOf(start, 'week');
    list.push({ period: key, ...emptyBucket(), ...((buckets && buckets[key]) || {}) });
  }
  return list;
}

/** 均值 */
export function mean(list) {
  const arr = Array.isArray(list) ? list : [];
  if (!arr.length) return 0;
  return arr.reduce((sum, value) => sum + (Number(value) || 0), 0) / arr.length;
}

/** 总体标准差（population，不除 n-1：周期序列就是全量观测） */
export function stddev(list) {
  const arr = Array.isArray(list) ? list : [];
  if (arr.length < 2) return 0;
  const avg = mean(arr);
  const variance = arr.reduce((sum, value) => sum + (Number(value) - avg) ** 2, 0) / arr.length;
  return Math.sqrt(variance);
}

/** 数据点太少时的门槛：至少 3 个周期（2 个点算不出「波动」） */
export const MIN_PERIODS = 3;

/**
 * 波动性指标（P1 的骨架）
 *
 * 返回 `{ available: true, ...metrics }` 或 `{ available: false, reason }`。
 * **数据不足时绝不返回 0** —— 0 会被误读成「没有波动」，而事实是「算不出来」。
 *
 * @param {Array<object>} series 周期序列（seriesOf 的输出）
 * @param {{ minPeriods?: number, weekMs?: number }} [options]
 */
export function computeVolatility(series, options = {}) {
  const list = Array.isArray(series) ? series : [];
  const minPeriods = Math.max(2, Math.trunc(Number(options.minPeriods) || MIN_PERIODS));
  const weekMs = Number(options.weekMs) || 7 * 86400000;

  if (list.length < minPeriods) {
    return {
      available: false,
      reason: '数据不足：至少需要 ' + minPeriods + ' 个周期的成交记录，当前 ' + list.length + ' 个',
      periods: list.length,
    };
  }

  const actual = list.map((row) => Math.max(0, Number(row.actualQty) || 0));
  const totalActual = actual.reduce((sum, value) => sum + value, 0);
  const avg = mean(actual);
  const sd = stddev(actual);
  const peak = Math.max(...actual);

  // 总需求量 = 成交 + 预定 + 过期（后两者代表「没成交但确实存在的需求」）
  const totalDemand = list.reduce((sum, row) => sum
    + (Number(row.actualQty) || 0)
    + (Number(row.preorderQty) || 0)
    + (Number(row.expiredQty) || 0), 0);
  const expired = list.reduce((sum, row) => sum + (Number(row.expiredQty) || 0), 0);
  const stockoutMs = list.reduce((sum, row) => sum + (Number(row.stockoutMs) || 0), 0);

  if (totalActual === 0 && totalDemand === 0) {
    return {
      available: false,
      reason: '窗口内没有任何需求记录（成交 / 预定 / 过期都为 0），波动性无意义',
      periods: list.length,
    };
  }
  if (avg === 0) {
    return {
      available: false,
      reason: '窗口内成交均值为 0（只有预定 / 过期），无法计算变异系数',
      periods: list.length,
    };
  }

  return {
    available: true,
    periods: list.length,
    totalActual,
    totalDemand,
    mean: avg,
    stddev: sd,
    cv: sd / avg,
    peakToAvg: peak / avg,
    stockoutMs,
    stockoutRate: stockoutMs / (list.length * weekMs),
    expiredRatio: totalDemand > 0 ? expired / totalDemand : 0,
  };
}
