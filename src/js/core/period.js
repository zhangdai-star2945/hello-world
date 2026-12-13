/**
 * 定期购 · 周期工具（P0 地基）
 * ------------------------------------------------------------------
 * 目标：把「周期」变成一个可落库的维度，供需求历史分桶 / 上卷 / 波动率使用。
 *
 * 口径（docs/23-forecast-capability-assessment.md §四）：
 *   · **周以周一为界，按 UTC+8**（与项目既有 at8() / buildOrderId 的时区口径一致）；
 *   · **落库粒度统一用「周」**：月/季/半年/年都由 `rollup()` 从周桶上卷出来 ——
 *     上卷随时可做，细粒度丢了补不回来，所以只存最细的一层。
 *
 * 纯函数、零副作用；顶层不访问 window / document / localStorage。
 */

const DAY_MS = 86400000;
const HOUR8_MS = 8 * 3600 * 1000;

/** 周期单位 */
export const PERIOD_UNITS = ['week', 'month', 'quarter', 'half', 'year'];

/** 落库单位：恒为周（唯一的写入口径） */
export const STORAGE_UNIT = 'week';

/** 保留窗口：最近 26 周（半年） */
export const RETENTION_WEEKS = 26;

/** 时间戳 → 以 UTC+8 视角读的 Date（用 getUTC* 读出来的就是东八区本地值） */
export function toUtc8Date(ts) {
  const num = Number(ts);
  return new Date((Number.isFinite(num) ? num : 0) + HOUR8_MS);
}

/** 某时刻所在周的**周一 00:00（UTC+8）**的毫秒时间戳 */
export function weekStartOf(ts) {
  const d = toUtc8Date(ts);
  const dow = d.getUTCDay(); // 0=周日 … 6=周六
  const daysFromMonday = (dow + 6) % 7; // 周一 = 0
  const mondayUtc = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - daysFromMonday);
  return mondayUtc - HOUR8_MS;
}

/** 周一 00:00 的毫秒 + n 周 */
export function addWeeks(ts, n) {
  return Number(ts) + Math.trunc(Number(n) || 0) * 7 * DAY_MS;
}

/**
 * 周期键
 *   week    → '2026-W50'（ISO 周，周一起算，UTC+8）
 *   month   → '2026-12'
 *   quarter → '2026-Q4'
 *   half    → '2026-H2'
 *   year    → '2026'
 */
export function periodKeyOf(ts, unit = STORAGE_UNIT) {
  if (unit === 'week') return isoWeekKeyOf(ts);
  const d = toUtc8Date(ts);
  const year = d.getUTCFullYear();
  if (unit === 'month') return year + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
  if (unit === 'quarter') return year + '-Q' + (Math.floor(d.getUTCMonth() / 3) + 1);
  if (unit === 'half') return year + '-H' + (d.getUTCMonth() < 6 ? 1 : 2);
  if (unit === 'year') return String(year);
  throw new Error('未知周期单位：' + unit);
}

/** ISO 周键（周四决定归属年，跨年周不会错位） */
export function isoWeekKeyOf(ts) {
  const monday = weekStartOf(ts);
  const thursday = toUtc8Date(monday + 3 * DAY_MS); // 该周周四（东八区视角）
  const year = thursday.getUTCFullYear();
  // 用「东八区周四的日期」与 UTC 的 1 月 1 日相减 —— 两边都取日期零点，避免 8 小时的错位
  const thursdayUtc = Date.UTC(year, thursday.getUTCMonth(), thursday.getUTCDate());
  const jan1 = Date.UTC(year, 0, 1);
  const week = Math.floor((thursdayUtc - jan1) / DAY_MS / 7) + 1;
  return year + '-W' + String(week).padStart(2, '0');
}

/** 周键 → 该周周一 00:00（UTC+8）时间戳；非法返回 null */
export function weekKeyToStart(key) {
  const matched = String(key || '').match(/^(\d{4})-W(\d{1,2})$/);
  if (!matched) return null;
  const year = Number(matched[1]);
  const week = Number(matched[2]);
  if (!(week >= 1 && week <= 53)) return null;
  // ISO：第 1 周的周一是「含 1 月 4 日的那一周」的周一
  const jan4 = Date.UTC(year, 0, 4) - HOUR8_MS;
  const jan4Monday = weekStartOf(jan4);
  return jan4Monday + (week - 1) * 7 * DAY_MS;
}

/** 周键列表 → 升序 */
export function sortWeekKeys(keys) {
  return (Array.isArray(keys) ? keys.slice() : []).sort((a, b) => {
    const ta = weekKeyToStart(a);
    const tb = weekKeyToStart(b);
    return (ta === null ? 0 : ta) - (tb === null ? 0 : tb);
  });
}

/** 某个周期键覆盖的时间桶（用于缺货时长按周切分）：返回 {start, end} */
export function periodSpanOf(key) {
  const start = weekKeyToStart(key);
  if (start === null) return null;
  return { start, end: start + 7 * DAY_MS };
}

/**
 * 上卷：把「周桶」聚合成月 / 季 / 半年 / 年。
 * 归属规则：一周归到**该周周一**所在的月/季/半年/年（跨月周不切分，口径写进文档）。
 * @param {Record<string, object>} weeklyBuckets 形如 { '2026-W50': {...} }
 * @param {'week'|'month'|'quarter'|'half'|'year'} unit
 * @param {(a:object,b:object)=>object} [merge] 桶合并函数（默认数值字段累加）
 */
export function rollup(weeklyBuckets, unit, merge) {
  const source = weeklyBuckets && typeof weeklyBuckets === 'object' ? weeklyBuckets : {};
  if (unit === STORAGE_UNIT) {
    const copy = {};
    for (const key of sortWeekKeys(Object.keys(source))) copy[key] = { ...source[key] };
    return copy;
  }
  const mergeFn = typeof merge === 'function' ? merge : defaultMerge;
  const out = {};
  for (const weekKey of sortWeekKeys(Object.keys(source))) {
    const start = weekKeyToStart(weekKey);
    if (start === null) continue;
    const target = periodKeyOf(start, unit);
    out[target] = out[target] ? mergeFn(out[target], source[weekKey]) : { ...source[weekKey] };
  }
  return out;
}

/** 默认合并：数值字段累加，其它字段取后者 */
export function defaultMerge(a, b) {
  const out = { ...a };
  for (const [key, value] of Object.entries(b || {})) {
    if (typeof value === 'number' && typeof out[key] === 'number') out[key] = out[key] + value;
    else out[key] = value;
  }
  return out;
}

/** 空桶 */
export function emptyBucket() {
  return { actualQty: 0, orderCount: 0, preorderQty: 0, expiredQty: 0, stockoutMs: 0 };
}

/** 桶字段白名单（防脏字段写库） */
export const BUCKET_FIELDS = ['actualQty', 'orderCount', 'preorderQty', 'expiredQty', 'stockoutMs'];
