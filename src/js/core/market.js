/**
 * 定期购 · 市场演化模拟器（确定性纯函数，顶层不得访问 window / document / localStorage）
 * 为什么需要：演示数据是静态的，条件（到手价达标、到货、评价数达标）永远不会成立。
 * 本模块用「商品 id + 计划日」作为种子做**确定性**演化——同一个 day 永远算出同一个价格/库存，
 * 因此可以任意回溯历史与预览未来，不需要保存任何历史数据。
 * 口径来源：docs/09-plan-design.md §3.2（规则逐条冻结，测试会断言）
 */

export const DAY_MS = 86400000;
const HOUR_MS = 3600000;
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/** fnv1a 32 位散列：把字符串稳定映射为整数种子 */
export function hashCode(text) {
  const raw = String(text === null || text === undefined ? '' : text);
  let hash = 0x811c9dc5;
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** mulberry32：给定 32 位种子返回 [0,1) 的确定性伪随机数 */
export function rand01(seed, salt) {
  let state = (seed ^ Math.imul(salt >>> 0, 2654435761)) >>> 0;
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1) >>> 0;
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  t = (t ^ (t >>> 14)) >>> 0;
  return t / 4294967296;
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export const clockDayOf = (ts, baseTs) => Math.floor((Number(ts) - Number(baseTs || 0)) / DAY_MS);

/** 计划时钟的当前毫秒 */
export function clockNow(clock) {
  const safe = clock || {};
  const baseTs = Number.isFinite(safe.baseTs) ? safe.baseTs : Date.now();
  const day = Number.isFinite(safe.day) ? safe.day : 0;
  return baseTs + day * DAY_MS;
}

export function createClock(baseTs, day = 0) {
  const base = Number.isFinite(baseTs) ? baseTs : Date.now();
  return { day: Math.max(0, Math.round(Number(day) || 0)), baseTs: base, updatedAt: base };
}

/** 计划时钟的「第 N 天 00:00」毫秒 */
export function clockDayStart(clock, day) {
  const safe = clock || {};
  const baseTs = Number.isFinite(safe.baseTs) ? safe.baseTs : Date.now();
  const d = new Date(baseTs);
  d.setHours(0, 0, 0, 0);
  return d.getTime() + Math.round(Number(day) || 0) * DAY_MS;
}

/** 把毫秒格式化为「2026-10-10 周六」 */
export function formatClockDate(ts) {
  const d = new Date(ts);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return yyyy + '-' + mm + '-' + dd + ' ' + WEEKDAYS[d.getDay()];
}

/** 「2026-10-10 周六 · 第 0 天」 */
export function clockDateText(clock) {
  return formatClockDate(clockNow(clock)) + ' · 第 ' + (Number(clock && clock.day) || 0) + ' 天';
}

/** 「2026-10-10」 */
export function formatDayShort(ts) {
  const d = new Date(ts);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

/** 「09:00」 */
export function formatHourMinute(ts) {
  const d = new Date(ts);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

/**
 * 商品在「计划第 day 天」的市场快照
 * @param {object} product 目录商品（sxg:products 的条目）
 * @param {{ day:number, specId?:string, baseTs?:number }} options
 */
export function marketSnapshot(product, options = {}) {
  if (!product) return null;
  const day = Math.round(Number(options.day) || 0);
  const specId = options.specId || (product.specs && product.specs[0] && product.specs[0].id) || '';
  const spec = ((product.specs || []).find((item) => item.id === specId)) || { priceDeltaCents: 0, label: '' };
  const delta = Number(spec.priceDeltaCents) || 0;
  // 种子只与商品相关：同一商品的不同规格在同一时刻的价差必须恰好等于规格差价
  const seed = hashCode(product.id + '@market');

  const baseCents = Math.max(1, Number(product.priceCents) || 0);
  const originBaseCents = Math.max(baseCents, Number(product.originPriceCents) || 0);
  // 振幅取三者的较大值：保证「等降价 5% 再买」这类常见阈值一定能在数周内被触发，
  // 否则有些商品的价格带宽太窄，条件永远成立不了（见 tools/plan-check.mjs 的入口可触发性断言）。
  const amp = Math.max(
    100,
    Math.round((originBaseCents - baseCents) * 0.35),
    Math.round(baseCents * 0.12),
  );
  const wave =
    Math.sin(((day + (seed % 97)) / 7) * 2 * Math.PI) * amp * 0.5 + (rand01(seed, day) - 0.5) * amp * 0.6;
  const corePriceCents = clamp(Math.round(baseCents + wave), Math.floor(baseCents * 0.55), originBaseCents);
  const priceCents = corePriceCents + delta;
  const listPriceCents = baseCents + delta;
  const originPriceCents = originBaseCents + delta;

  const baseStock = Math.max(1, Number(product.stock) || 0);
  const outOfStock = rand01(seed, day + 31) < 0.12;
  const stock = outOfStock ? 0 : clamp(Math.round(baseStock * (0.35 + 1.3 * rand01(seed, day + 7))), 1, baseStock * 2);

  const reviewCount =
    Math.max(0, Number(product.reviewCount) || 0) + Math.round(day * 1.7 * (0.6 + 0.8 * rand01(seed, 2)));
  const rating = Number.isFinite(Number(product.rating)) ? Number(product.rating) : 0;

  return {
    productId: product.id,
    specId,
    specLabel: spec.label || product.specLabel || '',
    title: product.title || '',
    emoji: product.emoji || '🛍️',
    day,
    priceCents,
    listPriceCents,
    originPriceCents,
    priceDeltaCents: priceCents - listPriceCents,
    discountRate: originPriceCents > 0 ? Math.round((priceCents / originPriceCents) * 100) / 100 : 1,
    stock,
    inStock: stock > 0,
    sales: Math.max(0, Number(product.sales) || 0) + Math.round(day * 3.1),
    rating,
    reviewCount,
  };
}

/** 近 N 天的到手价序列（迷你走势图用；day 为最后一天） */
export function priceSeries(product, options = {}) {
  const day = Math.round(Number(options.day) || 0);
  const days = clamp(Math.round(Number(options.days) || 14), 2, 60);
  const out = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const snapshot = marketSnapshot(product, { day: day - i, specId: options.specId });
    if (snapshot) out.push({ day: snapshot.day, priceCents: snapshot.priceCents });
  }
  return out;
}

export const marketFormat = { clamp };

export default {
  DAY_MS,
  hashCode,
  rand01,
  clockNow,
  clockDayOf,
  clockDayStart,
  createClock,
  clockDateText,
  formatClockDate,
  formatDayShort,
  formatHourMinute,
  marketSnapshot,
  priceSeries,
};
