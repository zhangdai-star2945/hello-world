/**
 * 筛选项（Facet）· 国标提取 + 涌现阈值 + 位次编排（纯函数）
 * ------------------------------------------------------------------
 * 设计要点（docs 用户原话）：
 *   · 我们看中的是产品质量 → **国标是核心筛选项**
 *   · 筛选条件是**涌现**的：基于商品详情页的参数规格自动生成，人工不维护
 *   · 要有**冗余设计**：以后新增商品带来新 key，自动出现；key 覆盖率下降，自动隐藏
 *
 * 本模块只做纯计算：标准号提取/规范化、国标 facet 聚合、涌现阈值过滤、按身份排序。
 * 阈值全部收敛到 `FACET_LIMITS`，不散落硬编码。
 */

/** 国标正则：GB/T、GB、GB/Z、SB/T、QB/T、NY/T、JB/T、HJ（-年份保留，不同年份是不同标准） */
export const STANDARD_PATTERN = /(GB\/T|GB\/Z|GB|SB\/T|QB\/T|NY\/T|JB\/T|HJ)\s*\d+(\.\d+)?(-\d{4})?/g;

/** 涌现阈值与展示上限（唯一真源） */
export const FACET_LIMITS = {
  /** 某 key 覆盖率 < 该值 → 不作为 facet（涌现的「隐藏」条件） */
  minCoverage: 0.3,
  /** 某 key 去重值数 > 该值 → 不作为 facet（避免长尾噪声） */
  maxDistinctValues: 20,
  /** 每个大类最多展示多少个 facet */
  maxFacetsPerCategory: 8,
  /** 每个 facet 最多展示多少个值 */
  maxValuesPerFacet: 12,
  /** 全平台国标筛选值上限（超出不再新增，改走搜索） */
  maxStandardsGlobal: 40,
  /** 单品类首屏最多展示的国标数 */
  maxStandardsFirstScreen: 6,
  /** 7–15 个国标 → 折叠进「更多」 */
  standardsCollapseAbove: 7,
  /** > 15 个国标 → 不做该项筛选（改走搜索） */
  standardsDisableAbove: 15,
};

/**
 * 标准号规范化：去空格、统一大写；`-年份` 保留
 * `GB/T20808` / `gb/t 20808` / `GB/T 20808` → `GB/T 20808`
 */
export function normalizeStandardNumber(raw) {
  const text = String(raw === undefined || raw === null ? '' : raw).toUpperCase().replace(/\s+/g, '');
  const match = text.match(/(GB\/T|GB\/Z|GB|SB\/T|QB\/T|NY\/T|JB\/T|HJ)(\d+(?:\.\d+)?)(?:-(\d{4}))?/);
  if (!match) return '';
  const [, prefix, number, year] = match;
  return prefix + ' ' + number + (year ? '-' + year : '');
}

/**
 * 从商品里提取标准号（national / quality / extra 三个字段都扫）
 * @param {object} product
 * @returns {string[]} 规范化后的标准号（去重、稳定顺序）
 */
export function extractStandards(product) {
  const standards = (product && product.standards) || {};
  const out = [];
  for (const key of ['national', 'quality', 'extra']) {
    const text = String(standards[key] || '');
    if (!text) continue;
    const matches = text.match(STANDARD_PATTERN) || [];
    for (const raw of matches) {
      const normalized = normalizeStandardNumber(raw);
      if (normalized && out.indexOf(normalized) < 0) out.push(normalized);
    }
  }
  return out;
}

/**
 * 国标 facet：`[{ value, label, count }]`，按出现次数降序、同次数按字典序
 * @param {Array<object>} products 同一范围（大类/搜索结果）内的商品
 */
export function buildStandardsFacet(products) {
  const counter = new Map();
  for (const product of Array.isArray(products) ? products : []) {
    for (const standard of extractStandards(product)) {
      counter.set(standard, (counter.get(standard) || 0) + 1);
    }
  }
  return Array.from(counter.entries())
    .map(([value, count]) => ({ value, label: value, count }))
    .sort((a, b) => (b.count - a.count) || (a.value < b.value ? -1 : 1));
}

/**
 * 涌现判定：某 key 是否值得作为 facet
 * @param {{ covered:number, total:number, distinct:number }} stat
 */
export function shouldEmerge(stat, limits = FACET_LIMITS) {
  const total = Number(stat && stat.total) || 0;
  if (total <= 0) return false;
  const covered = Number(stat && stat.covered) || 0;
  const distinct = Number(stat && stat.distinct) || 0;
  if (covered / total < limits.minCoverage) return false;
  if (distinct <= 0 || distinct > limits.maxDistinctValues) return false;
  return true;
}

/** 收集某范围商品的 filterable 参数 key 统计（覆盖率 / 去重值数） */
export function collectParamStats(products) {
  const list = Array.isArray(products) ? products : [];
  const stats = new Map();
  for (const product of list) {
    const params = Array.isArray(product && product.params) ? product.params : [];
    const seenKeys = new Set();
    for (const param of params) {
      if (!param || param.filterable !== true) continue;
      const key = String(param.key || '');
      if (!key) continue;
      if (!stats.has(key)) stats.set(key, { key, label: String(param.label || key), covered: 0, values: new Map() });
      const entry = stats.get(key);
      if (!seenKeys.has(key)) {
        entry.covered += 1;
        seenKeys.add(key);
      }
      const value = String(param.value === undefined || param.value === null ? '' : param.value).trim();
      if (value) entry.values.set(value, (entry.values.get(value) || 0) + 1);
    }
  }
  return Array.from(stats.values()).map((entry) => ({
    key: entry.key,
    label: entry.label,
    covered: entry.covered,
    total: list.length,
    distinct: entry.values.size,
    coverage: list.length ? entry.covered / list.length : 0,
    values: Array.from(entry.values.entries())
      .map(([value, count]) => ({ value, label: value, count }))
      .sort((a, b) => (b.count - a.count) || (a.value < b.value ? -1 : 1)),
  }));
}

/**
 * 两级面板编排：大类未选 → 不给子 facet；选了才展开，并按身份决定国标位置
 *
 * @param {{ products:Array<object>, standardsFacet?:Array, paramStats?:Array,
 *           identity?:'consumer'|'business', limits?:object }} input
 * @returns {{ level2Visible:boolean, facets:Array<{key,label,kind,values,overflow}>, more:Array }}
 */
export function composeFacetPanel(input = {}) {
  const limits = { ...FACET_LIMITS, ...(input.limits || {}) };
  const identity = input.identity === 'business' ? 'business' : 'consumer';
  const standards = Array.isArray(input.standardsFacet) ? input.standardsFacet : [];
  const stats = Array.isArray(input.paramStats) ? input.paramStats : [];

  const facets = [];
  if (standards.length) {
    facets.push({
      key: 'standard',
      label: '国标',
      kind: 'standards',
      values: standards.slice(0, limits.maxValuesPerFacet),
      overflow: Math.max(0, standards.length - limits.maxValuesPerFacet),
      // 企业用户默认展开，个人用户默认折叠进「更多筛选」
      pinned: identity === 'business',
      collapsed: identity !== 'business',
    });
  }

  for (const stat of stats) {
    if (!shouldEmerge(stat, limits)) continue;
    facets.push({
      key: 'param:' + stat.key,
      label: stat.label,
      kind: 'param',
      values: stat.values.slice(0, limits.maxValuesPerFacet),
      overflow: Math.max(0, stat.values.length - limits.maxValuesPerFacet),
      pinned: false,
      collapsed: false,
    });
  }

  // 企业：国标排最前；个人：国标排最后（进「更多筛选」）
  const ordered = identity === 'business'
    ? facets
    : facets.filter((item) => item.kind !== 'standards').concat(facets.filter((item) => item.kind === 'standards'));

  const shown = ordered.slice(0, limits.maxFacetsPerCategory);
  const more = ordered.slice(limits.maxFacetsPerCategory);
  return {
    level2Visible: Boolean(input.categorySelected),
    identity,
    facets: shown,
    more,
    limits,
  };
}

export default {
  STANDARD_PATTERN,
  FACET_LIMITS,
  normalizeStandardNumber,
  extractStandards,
  buildStandardsFacet,
  shouldEmerge,
  collectParamStats,
  composeFacetPanel,
};

/**
 * 国标聚合（按**基础号**合并）
 *
 * 规则：
 *   · 同一基础号（去掉 -YYYY）存在 **≥2 个不同年份版本** → 合并成一个 facet 值，count 相加，
 *     label 标注版本，筛选语义 = 命中所有该基础号的版本；
 *   · 只有单一版本 → **保持带年份原样**（不把 `GB 4943.1-2022` 显示成 `GB 4943.1` 丢信息）。
 *
 * 为什么：实测 18 个商品 14 个原始标准号被年份拆成 12 个筛选项、每项 count=1，
 * 点任何一个只命中 1 件商品 —— 筛选形同虚设。
 */
export function buildStandardsFacetMerged(products) {
  const fullCounts = new Map();
  for (const product of Array.isArray(products) ? products : []) {
    for (const standard of extractStandards(product)) {
      fullCounts.set(standard, (fullCounts.get(standard) || 0) + 1);
    }
  }
  const groups = new Map();
  for (const [full, count] of fullCounts.entries()) {
    const match = full.match(/^(.*?)(?:-(\d{4}))?$/);
    const base = (match[1] || full).trim();
    if (!groups.has(base)) groups.set(base, []);
    groups.get(base).push({ full, year: match[2] || '', count });
  }

  const rows = [];
  for (const [base, versions] of groups.entries()) {
    if (versions.length >= 2) {
      const count = versions.reduce((sum, item) => sum + item.count, 0);
      const years = versions.map((item) => item.year).filter(Boolean).sort();
      rows.push({
        value: base,
        label: years.length ? base + '（含 ' + years.join(' / ') + ' 版）' : base,
        count,
        merged: true,
        versions: versions.map((item) => item.full).sort(),
      });
    } else {
      const only = versions[0];
      rows.push({ value: only.full, label: only.full, count: only.count, merged: false, versions: [only.full] });
    }
  }
  return rows.sort((a, b) => (b.count - a.count) || (a.value < b.value ? -1 : 1));
}

/** 选中的国标值 → 是否命中某商品（基础号前缀匹配：选 `GB 2762` 命中 `GB 2762-2022`） */
export function matchesStandardSelection(product, selected) {
  const wanted = Array.isArray(selected) ? selected : [];
  if (!wanted.length) return true;
  const own = extractStandards(product);
  return wanted.some((value) => {
    const target = normalizeStandardNumber(value) || String(value || '');
    const base = target.replace(/-\d{4}$/, '');
    return own.some((standard) => standard === target || standard.replace(/-\d{4}$/, '') === base);
  });
}
