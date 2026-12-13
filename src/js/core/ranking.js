/**
 * 定期购 · 榜单聚合纯逻辑（CR-01 §五 + docs/01b-cr01-search-design.md §7）
 * 文件：src/js/core/ranking.js｜纯 ESM：不得访问 window / document / localStorage
 *
 * 窗口口径（RUL-12 / 01b §7.2，**定死为滚动窗口**）：
 *   日榜 = (now − 24h, now]，周榜 = (now − 168h, now]，左开右闭，windowRange 是 now 的纯函数。
 * 榜单全部由事件聚合派生，页面与种子数据中不得出现任何写死的名次数组。
 *
 * 签名兼容：01b §9.3 的 rankBySearch(events, win, now, products, limit) 与
 *   B（S2）的 rankBySearch(events, products, win, limit, { now }) 两种调用都支持
 *   （第 2 个参数为字符串 → 01b 口径；为数组 → B 口径）。
 */

import { RANKING_LIMIT, RANKING_WINDOWS, RANKING_WINDOW_LABELS } from './constants.js';

export const WINDOW_MS = {
  day: 24 * 60 * 60 * 1000,
  week: 7 * 24 * 60 * 60 * 1000,
};

const asArray = (value) => (Array.isArray(value) ? value : []);

/**
 * 滚动窗口区间（01b §7.2）
 * @param {'day'|'week'} windowKey 非法值回退 day
 * @param {number} now
 * @returns {{key:string,label:string,durationMs:number,from:number,to:number,start:number,end:number}}
 */
export function windowRange(windowKey, now = 0) {
  const key = RANKING_WINDOWS[windowKey] ? windowKey : 'day';
  const durationMs = WINDOW_MS[key];
  const start = now - durationMs;
  return {
    key,
    label: RANKING_WINDOW_LABELS[key],
    durationMs,
    from: start,
    to: now,
    start,
    end: now,
  };
}

/** 左开右闭：at ∈ (start, end] */
export function inWindow(at, range) {
  if (!range || typeof at !== 'number' || !Number.isFinite(at)) return false;
  const start = range.start === undefined ? range.from : range.start;
  const end = range.end === undefined ? range.to : range.end;
  return at > start && at <= end;
}

/** 过滤出窗口内的事件（B/S2 兼容签名：windowKey + now） */
export function eventsInWindow(events, windowKey, now = 0) {
  const range = typeof windowKey === 'object' && windowKey ? windowKey : windowRange(windowKey, now);
  return asArray(events).filter((event) => event && inWindow(event.at, range));
}

const qtyOf = (event) => {
  const qty = Number(event && event.qty);
  return Number.isFinite(qty) ? Math.max(1, Math.trunc(qty)) : 1;
};

/**
 * 搜索事件聚合（01b §7.3）
 * metric = 该商品作为结果第 1 名被搜到的次数（productId === null 的事件只计入「搜索总次数」）
 * top5Hits = 事件 topProductIds 中包含该商品的次数
 * @returns {Array<{productId:string, metric:number, top5Hits:number, lastAt:number}>}
 */
export function aggregateSearch(events, range) {
  const rows = new Map();
  let total = 0;
  for (const event of asArray(events)) {
    if (!event || !inWindow(event.at, range)) continue;
    total += 1;
    const at = typeof event.at === 'number' ? event.at : 0;
    if (event.productId) {
      const entry = rows.get(event.productId) || { productId: event.productId, metric: 0, top5Hits: 0, lastAt: 0 };
      entry.metric += 1;
      entry.lastAt = Math.max(entry.lastAt, at);
      rows.set(event.productId, entry);
    }
    for (const productId of asArray(event.topProductIds)) {
      if (!productId) continue;
      const entry = rows.get(productId) || { productId, metric: 0, top5Hits: 0, lastAt: 0 };
      entry.top5Hits += 1;
      entry.lastAt = Math.max(entry.lastAt, at);
      rows.set(productId, entry);
    }
  }
  return { rows: Array.from(rows.values()), total };
}

/**
 * 成交事件聚合（01b §7.3）：metric = Σ qty，amountCents = Σ (qty × unitPriceCents)
 * @returns {Array<{productId:string, metric:number, amountCents:number, lastAt:number}>}
 */
export function aggregateDeal(events, range) {
  const rows = new Map();
  let total = 0;
  for (const event of asArray(events)) {
    if (!event || !event.productId || !inWindow(event.at, range)) continue;
    total += 1;
    const at = typeof event.at === 'number' ? event.at : 0;
    const qty = qtyOf(event);
    const price = Number.isFinite(Number(event.unitPriceCents)) ? Number(event.unitPriceCents) : 0;
    const entry = rows.get(event.productId) || { productId: event.productId, metric: 0, amountCents: 0, lastAt: 0 };
    entry.metric += qty;
    entry.amountCents += qty * price;
    entry.lastAt = Math.max(entry.lastAt, at);
    rows.set(event.productId, entry);
  }
  return { rows: Array.from(rows.values()), total };
}

/** B（S2）签名兼容别名：返回 { counts: Map<productId, metric>, keywordCounts } */
export function aggregateSearchEvents(events, products, options = {}) {
  const range = options.range || { start: -Infinity, end: Infinity };
  const { rows } = aggregateSearch(events, range);
  const counts = new Map(rows.filter((row) => row.productId).map((row) => [row.productId, row.metric]));
  const keywordCounts = new Map();
  for (const event of asArray(events)) {
    const keyword = String((event && event.keyword) || '').trim();
    if (!keyword) continue;
    keywordCounts.set(keyword, (keywordCounts.get(keyword) || 0) + 1);
  }
  return { counts, keywordCounts };
}

/** B（S2）签名兼容别名：返回 { counts: Map<productId, qty>, keywordCounts } */
export function aggregateDealEvents(events, range) {
  const { rows } = aggregateDeal(events, range || { start: -Infinity, end: Infinity });
  return { counts: new Map(rows.map((row) => [row.productId, row.metric])), keywordCounts: new Map() };
}

function normalizeRankArgs(arg1, arg2, arg3, arg4, arg5) {
  // 01b §9.3：rankBy*(events, win, now, products, limit)
  if (typeof arg1 === 'string' || arg1 === undefined) {
    return {
      win: RANKING_WINDOWS[arg1] ? arg1 : 'day',
      now: typeof arg2 === 'number' ? arg2 : 0,
      products: asArray(arg3),
      limit: typeof arg4 === 'number' ? arg4 : RANKING_LIMIT,
      options: arg5 && typeof arg5 === 'object' ? arg5 : {},
    };
  }
  // B/S2：rankBy*(events, products, windowKey, limit, options)
  const options = arg4 && typeof arg4 === 'object' ? arg4 : {};
  return {
    win: RANKING_WINDOWS[arg2] ? arg2 : 'day',
    now: typeof options.now === 'number' ? options.now : typeof arg4 === 'number' ? arg4 : 0,
    products: asArray(arg1),
    limit: typeof arg3 === 'number' ? arg3 : RANKING_LIMIT,
    options,
  };
}

/**
 * 排序并生成名次（01b §7.3 并列规则：逐级比较到 productId，名次不做并列）
 * @param {Array} rows 聚合行
 * @param {object[]} products 商品快照（用于第 3、4 级：销量、价格；查不到的商品直接跳过）
 * @param {number} limit
 * @param {(row:object, product:object)=>object} extra 追加字段
 */
function buildRankedList(rows, products, limit, extra) {
  const byId = new Map(asArray(products).map((product) => [product.id, product]));
  const list = [];
  for (const row of rows) {
    const product = byId.get(row.productId);
    if (!product) continue; // 商品已下架：整条跳过，名次顺延
    list.push({ ...row, product });
  }
  list.sort(
    (a, b) =>
      b.metric - a.metric ||
      (extra ? extra(b) - extra(a) : 0) ||
      (b.product.sales || 0) - (a.product.sales || 0) ||
      (a.product.priceCents || 0) - (b.product.priceCents || 0) ||
      (String(a.productId) < String(b.productId) ? -1 : String(a.productId) > String(b.productId) ? 1 : 0),
  );
  return list.slice(0, limit).map((row, index) => ({
    rank: index + 1,
    productId: row.productId,
    product: row.product,
    metric: row.metric,
    top5Hits: row.top5Hits || 0,
    amountCents: row.amountCents || 0,
    lastAt: row.lastAt || 0,
    isFallback: false,
  }));
}

/**
 * 最近高频搜索榜（01b §7.3）
 * 支持 rankBySearch(events, 'day', now, products, 10) 与 rankBySearch(events, products, 'day', 10, { now })
 */
export function rankBySearch(events, arg1, arg2, arg3, arg4) {
  const { win, now, products, limit, options } = normalizeRankArgs(arg1, arg2, arg3, arg4);
  const range = windowRange(win, now);
  const { rows } = aggregateSearch(events, range);
  const list = buildRankedList(rows, products, limit, (row) => row.top5Hits || 0);
  return list.map((row) => ({
    ...row,
    metricUnit: '次',
    metricLabel: row.metric + ' 次',
    minScore: options.minScore,
  }));
}

/**
 * 最近高频成交榜（01b §7.3）
 * 支持 rankByDeal(events, 'day', now, products, 10) 与 rankByDeal(events, products, 'day', 10, { now })
 */
export function rankByDeal(events, arg1, arg2, arg3, arg4) {
  const { win, now, products, limit } = normalizeRankArgs(arg1, arg2, arg3, arg4);
  const range = windowRange(win, now);
  const { rows } = aggregateDeal(events, range);
  const list = buildRankedList(rows, products, limit, (row) => row.amountCents || 0);
  return list.map((row) => ({ ...row, metricUnit: '件', metricLabel: row.metric + ' 件' }));
}

/**
 * 近 7 天成交热度（01b §9.3，供检索排序第 3 级使用）
 * @returns {Map<string, number>} productId → Σ qty
 */
export function dealHeatMap(events, now, products) {
  const range = windowRange('week', now);
  const { rows } = aggregateDeal(events, range);
  const byId = new Set(asArray(products).map((product) => product.id));
  const map = new Map();
  for (const row of rows) {
    if (products && products.length && !byId.has(row.productId)) continue;
    map.set(row.productId, row.metric);
  }
  return map;
}

/**
 * 热门搜索词（01b §9.3）
 * @param {object[]} events
 * @param {{start:number,end:number}|'day'|'week'} rangeOrWindow
 * @returns {Array<{keyword:string,count:number,lastAt:number}>}
 */
export function hotKeywords(events, rangeOrWindow, limit = 6) {
  const range = typeof rangeOrWindow === 'object' && rangeOrWindow ? rangeOrWindow : windowRange(rangeOrWindow || 'week', 0);
  const counts = new Map();
  for (const event of asArray(events)) {
    if (!event || !inWindow(event.at, range)) continue;
    const keyword = String(event.keyword || '').trim();
    if (!keyword) continue;
    const entry = counts.get(keyword) || { keyword, count: 0, lastAt: 0 };
    entry.count += 1;
    entry.lastAt = Math.max(entry.lastAt, typeof event.at === 'number' ? event.at : 0);
    counts.set(keyword, entry);
  }
  return Array.from(counts.values())
    .sort((a, b) => b.count - a.count || b.lastAt - a.lastAt || (a.keyword < b.keyword ? -1 : a.keyword > b.keyword ? 1 : 0))
    .slice(0, limit);
}

/** 热门搜索词（B/S2 兼容签名：topKeywords(events, 'week', 8, { now })） */
export function topKeywords(events, windowKey = 'week', limit = 8, options = {}) {
  const now = typeof options.now === 'number' ? options.now : 0;
  return hotKeywords(eventsInWindow(events, windowKey, now), windowRange(windowKey, now), limit).map((item) => ({
    keyword: item.keyword,
    count: item.count,
  }));
}

/**
 * 榜单为空时的兜底（01b §7.5）：全量销量榜，isFallback = true
 * @returns {Array<{rank:number, productId:string, product:object, metric:number, metricUnit:string, isFallback:boolean}>}
 */
export function fallbackRankList(products, limit = RANKING_LIMIT) {
  return asArray(products)
    .slice()
    .sort(
      (a, b) =>
        (b.sales || 0) - (a.sales || 0) ||
        (a.priceCents || 0) - (b.priceCents || 0) ||
        (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0),
    )
    .slice(0, limit)
    .map((product, index) => ({
      rank: index + 1,
      productId: product.id,
      product,
      metric: product.sales || 0,
      metricUnit: '件',
      metricLabel: '累计销量 ' + (product.sales || 0),
      top5Hits: 0,
      amountCents: 0,
      lastAt: 0,
      isFallback: true,
    }));
}

/** 统一入口：kind = 'search' | 'deal'（B/S2 兼容签名 getRanking(kind, events, products, win, limit, options)） */
export function getRanking(kind, events, products, windowKey = 'day', limit = RANKING_LIMIT, options = {}) {
  return kind === 'deal'
    ? rankByDeal(events, products, windowKey, limit, options)
    : rankBySearch(events, products, windowKey, limit, options);
}

export default {
  WINDOW_MS,
  windowRange,
  inWindow,
  eventsInWindow,
  aggregateSearch,
  aggregateDeal,
  aggregateSearchEvents,
  aggregateDealEvents,
  rankBySearch,
  rankByDeal,
  dealHeatMap,
  hotKeywords,
  topKeywords,
  fallbackRankList,
  getRanking,
};
