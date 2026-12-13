/**
 * 定期购 · 检索纯逻辑（CR-01 §四 binding 契约 + docs/01b-cr01-search-design.md §5 确定口径）
 * 文件：src/js/core/search.js｜纯 ESM：顶层与函数体内均不得访问 window / document / localStorage
 *
 * 流水线：归一化 → 分词 → 候选召回 → 相似度打分 → 排序 → 高亮区间
 * 确定性：本模块禁止 Math.random、禁止用 Date.now() 参与打分、所有排序给出全序比较器并以 id 兜底。
 *
 * 字段映射（01b §5.3）：CR 的 name/keywords/tags/brand/category/description
 *   对应商品实际字段 title / keywords[] / tags[] / brand / 分类名 /（subtitle + desc[]）。
 *
 * 对 B（S2）既有接口的兼容：normalizeQuery / editDistance / sortItems / searchProducts /
 *   highlightRanges(text, tokens) 仍然可用（见 docs/03-implementation-notes.md「对上游产物的调整点」）。
 */

/** 检索上限（01b §5.7） */
export const SEARCH_LIMITS = {
  MAX_RESULTS: 100,
  PAGE_SIZE: 12,
  SUGGEST_MAX: 6,
  HISTORY_MAX: 10,
  RANK_LIMIT: 10,
};

/** 打分表（01b §5.5，与 CR-01 §四·4 的分值区间逐条对应） */
export const SEARCH_SCORES = {
  EXACT: 100,
  NAME_CONTAINS: 90,
  KEYWORD_EXACT: 80,
  PARTIAL_MIN: 40,
  PARTIAL_MAX: 75,
  BRAND_CATEGORY: 60,
  DESCRIPTION: 30,
  FUZZY_MIN: 50,
  FUZZY_MAX: 70,
  FUZZY_THRESHOLD: 0.6,
  FUZZY_THRESHOLD_SHORT: 0.5,
  MIN_TOKEN_RATIO: 1 / 3,
  RELAXED_THRESHOLD: 0.35,
  RELAXED_DICE: 0.2,
  RELAXED_MIN: 30,
  RELAXED_MAX: 70,
  MAX_HIGHLIGHTS: 8,
  HIGHLIGHT_MAX_COVERAGE: 0.5,
};

/** 参与召回的商品字段（CR-01 §四·3） */
export const SEARCH_FIELDS = ['name', 'brand', 'category', 'tags', 'keywords', 'description'];

/** 命中字段展示优先级（01b §5.5） */
export const FIELD_PRIORITY = ['name', 'keywords', 'tags', 'brand', 'category', 'description'];

/** 相似度兜底参与字段（01b §5.4） */
export const FUZZY_FIELDS = ['name', 'keywords', 'tags', 'brand'];

const FULL_WIDTH_OFFSET = 0xfee0;
const CJK_ONLY = /^[\u4e00-\u9fff]+$/;
const LATIN_ONLY = /^[0-9a-z]+$/;

/* ============================ §5.1 归一化 ============================ */

/** 全角转半角（含表意空格），长度保持不变 */
export function toHalfWidth(text) {
  return String(text === null || text === undefined ? '' : text)
    .replace(/[\uFF01-\uFF5E]/g, (char) => String.fromCharCode(char.charCodeAt(0) - FULL_WIDTH_OFFSET))
    .replace(/\u3000/g, ' ');
}

/**
 * 检索用归一化（01b §5.1）：全角转半角 → 小写 → 非「数字/小写拉丁/CJK」折叠为空格 → 压缩空白
 * @param {*} input
 * @returns {string} 只可能包含 半角空格 / 0-9 / a-z / CJK
 */
export function normalizeText(input) {
  return toHalfWidth(input)
    .toLowerCase()
    .replace(/[^0-9a-z\u4e00-\u9fff]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 高亮用逐字符归一化（01b §5.2）：与输入**长度严格相等**，下标即原文下标
 * 不折叠空白、不删除字符。
 */
export function normalizeChars(input) {
  const source = String(input === null || input === undefined ? '' : input);
  let out = '';
  // QA-08 修复：按 UTF-16 码元迭代（而非码点），保证代理对（emoji 等）也「一对一」占位，长度严格相等
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    const half = toHalfWidth(char);
    const lower = half.toLowerCase();
    const folded = lower.length === 1 ? lower : half;
    out += /[0-9a-z\u4e00-\u9fff]/.test(folded) ? folded : ' ';
  }
  return out;
}

/** B（S2）兼容别名 */
export const normalizeQuery = normalizeText;

/* ============================ §5.4 分词与词典 ============================ */

/** 词典（01b §5.4）：keywords / tags / brand / 分类名 / 标题片段，长度 2–10，去重后按「长度降序 → 字典序升序」 */
export function buildDictionary(products, options = {}) {
  const categoryNames = options.categoryNames || {};
  const words = new Set();
  const add = (raw, min, max) => {
    const word = normalizeText(raw);
    if (!word || word.length < min || word.length > max) return;
    words.add(word);
  };
  for (const product of products || []) {
    const fields = fieldsOf(product, categoryNames);
    for (const keyword of fields.keywords) add(keyword, 2, 10);
    for (const tag of fields.tags) add(tag, 2, 10);
    add(fields.brand, 2, 10);
    add(fields.category, 2, 10);
    for (const fragment of fields.name.split(' ')) add(fragment, 2, 8);
  }
  return Array.from(words).sort((a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * 分词（01b §5.4）
 * @param {string} normalizedQuery 归一化后的查询串（传原文亦可，内部会再归一化）
 * @param {string[]} [dictionary] 词典词（长度 ≥ 2 且被查询串包含时作为独立 token）
 * @returns {string[]} 去重，顺序固定为「长度降序 → 同长度字典序升序」
 */
export function tokenize(normalizedQuery, dictionary = []) {
  const normalized = normalizeText(normalizedQuery);
  if (!normalized) return [];
  const tokens = new Set();

  for (const word of dictionary || []) {
    const normalizedWord = normalizeText(word);
    if (normalizedWord.length >= 2 && normalized.includes(normalizedWord)) tokens.add(normalizedWord);
  }

  const pushSegment = (segment) => {
    if (!segment) return;
    if (CJK_ONLY.test(segment)) {
      tokens.add(segment);
      if (segment.length > 2) {
        for (let i = 0; i + 2 <= segment.length; i += 1) tokens.add(segment.slice(i, i + 2));
      }
      return;
    }
    if (LATIN_ONLY.test(segment)) {
      tokens.add(segment);
      const parts = segment.split(/(?<=[a-z])(?=[0-9])|(?<=[0-9])(?=[a-z])/);
      for (const part of parts) if (part) tokens.add(part);
      return;
    }
    const chunks = segment.match(/[\u4e00-\u9fff]+|[0-9a-z]+/g) || [];
    for (const chunk of chunks) pushSegment(chunk);
  };

  for (const segment of normalized.split(' ')) pushSegment(segment);

  return Array.from(tokens)
    .filter((token) => token.length >= 1)
    .sort((a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0));
}

/* ============================ §5.4 相似度函数 ============================ */

/** 标准 Levenshtein 编辑距离（插入 / 删除 / 替换代价均为 1） */
export function levenshtein(a, b) {
  const s = String(a === null || a === undefined ? '' : a);
  const t = String(b === null || b === undefined ? '' : b);
  if (s === t) return 0;
  if (!s.length) return t.length;
  if (!t.length) return s.length;
  let prev = Array.from({ length: t.length + 1 }, (_, i) => i);
  for (let i = 1; i <= s.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= t.length; j += 1) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      current[j] = Math.min(prev[j] + 1, current[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = current;
  }
  return prev[t.length];
}

/** B（S2）兼容别名 */
export const editDistance = levenshtein;

/** 归一化编辑距离相似度：1 − 距离 / 较长串长度（两串皆空记 0） */
export function levSim(a, b) {
  const s = String(a === null || a === undefined ? '' : a);
  const t = String(b === null || b === undefined ? '' : b);
  if (!s.length && !t.length) return 0;
  const longest = Math.max(s.length, t.length);
  if (!longest) return 0;
  return Math.max(0, 1 - levenshtein(s, t) / longest);
}

function bigrams(text) {
  const s = String(text || '');
  if (!s.length) return [];
  if (s.length === 1) return [s];
  const grams = [];
  for (let i = 0; i + 2 <= s.length; i += 1) grams.push(s.slice(i, i + 2));
  return grams;
}

/** Dice 系数（有序多重集，交集按 min(计数) 求和；分母为 0 时返回 0） */
export function diceCoefficient(a, b) {
  const left = bigrams(a);
  const right = bigrams(b);
  if (!left.length || !right.length) return 0;
  const counts = new Map();
  for (const gram of left) counts.set(gram, (counts.get(gram) || 0) + 1);
  let shared = 0;
  for (const gram of right) {
    const remain = counts.get(gram) || 0;
    if (remain > 0) {
      shared += 1;
      counts.set(gram, remain - 1);
    }
  }
  return (2 * shared) / (left.length + right.length);
}

/** 综合相似度：完全相等记 1，否则 max(编辑距离相似度, Dice 系数) */
export function similarity(a, b) {
  const s = a === null || a === undefined ? '' : String(a);
  const t = b === null || b === undefined ? '' : String(b);
  if (s === t) return s.length || t.length ? 1 : 0;
  return Math.max(levSim(s, t), diceCoefficient(s, t));
}

/**
 * 等长滑窗相似度（01b §5.4 易错点 1）
 * field 比 q 短 → 直接比较整串；否则在所有等长窗口上取最大值。
 * 优化：窗口与 q 无公共字符时直接记 0，跳过 DP。
 */
export function windowSimilarity(query, field) {
  const q = String(query === null || query === undefined ? '' : query);
  const f = String(field === null || field === undefined ? '' : field);
  if (!q.length || !f.length) return 0;
  if (f.length < q.length) return similarity(q, f);
  const queryChars = new Set(q.split(''));
  let best = 0;
  const last = f.length - q.length;
  for (let i = 0; i <= last; i += 1) {
    const window = f.slice(i, i + q.length);
    let shares = false;
    for (const char of window) {
      if (queryChars.has(char)) {
        shares = true;
        break;
      }
    }
    if (!shares) continue;
    const value = similarity(q, window);
    if (value > best) best = value;
    if (best >= 1) break;
  }
  return best;
}

/** 相似度阈值（01b §2 裁定 2 / RUL-10）：len ≤ 2 取 0.5，否则 0.6 */
export function simThreshold(normalizedQuery) {
  return normalizeText(normalizedQuery).length <= 2 ? SEARCH_SCORES.FUZZY_THRESHOLD_SHORT : SEARCH_SCORES.FUZZY_THRESHOLD;
}

/** B（S2）兼容别名 */
export const fuzzyThresholdFor = simThreshold;

/* ============================ §5.3 召回字段 ============================ */

/**
 * 从商品对象抽取召回字段（兼容 CR-01 与 01 §6.2 两套命名）
 * @param {object} product
 * @param {Record<string,string>} [categoryNames] categoryId → 分类名
 */
export function fieldsOf(product, categoryNames = {}) {
  const source = product || {};
  const categoryId = source.categoryId || source.category || '';
  const desc = Array.isArray(source.desc) ? source.desc : source.desc ? [source.desc] : [];
  return {
    name: String(source.title || source.name || ''),
    brand: String(source.brand || ''),
    category: String((categoryNames && categoryNames[categoryId]) || source.categoryName || ''),
    tags: Array.isArray(source.tags) ? source.tags.map(String) : [],
    keywords: Array.isArray(source.keywords) ? source.keywords.map(String) : [],
    description: [source.subtitle, source.description, ...desc].filter(Boolean).join(' '),
  };
}

const normalizedList = (list) => (Array.isArray(list) ? list.map((item) => normalizeText(item)).filter(Boolean) : []);

/** 多值字段转比较串 */
function flatField(value) {
  return normalizeText(Array.isArray(value) ? value.join(' ') : value);
}

/* ============================ §5.5 打分 ============================ */

/**
 * 商品打分（01b §5.5）
 * 兼容两种调用：
 *   scoreProduct(product, tokens, { query, categoryNames })                    —— B（S2）签名
 *   scoreProduct(product, { normalized, tokens, dictionary, categoryName })    —— 01b §9.2 签名
 * @returns {{score:number, base:number, matchedFields:string[], bestField:string,
 *            matchedField:string, matchedText:string, highlights:number[][]}}
 */
export function scoreProduct(product, tokensOrCtx, maybeOptions = {}) {
  let ctx;
  let tokens;
  if (Array.isArray(tokensOrCtx) || tokensOrCtx === null || tokensOrCtx === undefined) {
    tokens = Array.isArray(tokensOrCtx) ? tokensOrCtx : null;
    ctx = maybeOptions || {};
  } else {
    ctx = tokensOrCtx;
    tokens = Array.isArray(ctx.tokens) ? ctx.tokens : null;
  }
  const categoryNames = ctx.categoryNames || {};
  const fields = ctx.fields || fieldsOf(product, categoryNames);
  const normalized = normalizeText(ctx.normalized !== undefined && ctx.normalized !== null && ctx.normalized !== '' ? ctx.normalized : ctx.query || '');
  const tokenList = tokens && tokens.length ? tokens.slice() : tokenize(normalized);
  const categoryName = ctx.categoryName ? String(ctx.categoryName) : categoryNames[(product && (product.categoryId || product.category)) || ''] || '';

  const empty = { score: 0, base: 0, matchedFields: [], bestField: '', matchedField: '', matchedText: '', highlights: [] };
  if (!normalized) return empty;

  const matched = new Set();
  let base = 0;
  const apply = (score, field) => {
    if (score > base) base = score;
    if (score > 0 && field) matched.add(field);
  };

  const name = normalizeText(fields.name);
  const keywords = normalizedList(fields.keywords);
  const tags = normalizedList(fields.tags);
  const brand = normalizeText(fields.brand);
  const category = normalizeText(categoryName);
  const description = normalizeText(fields.description);
  const long = normalized.length >= 2;

  // A = 100：name / keywords / tags 完全相等（RUL-09：=== 记 100）
  if (name && name === normalized) apply(SEARCH_SCORES.EXACT, 'name');
  if (keywords.includes(normalized)) apply(SEARCH_SCORES.EXACT, 'keywords');
  if (tags.includes(normalized)) apply(SEARCH_SCORES.EXACT, 'tags');

  // B = 90：name 包含完整查询串
  if (long && name.includes(normalized)) apply(SEARCH_SCORES.NAME_CONTAINS, 'name');

  // C = 80：keywords / tags 元素包含查询串（RUL-09：includes 记 80）
  if (long && keywords.some((item) => item.includes(normalized))) apply(SEARCH_SCORES.KEYWORD_EXACT, 'keywords');
  if (long && tags.some((item) => item.includes(normalized))) apply(SEARCH_SCORES.KEYWORD_EXACT, 'tags');

  // E = 60：brand 命中（包含或相等）或 category 命中
  if (long && brand && (brand.includes(normalized) || normalized.includes(brand))) apply(SEARCH_SCORES.BRAND_CATEGORY, 'brand');
  if (long && category && (category === normalized || category.includes(normalized) || normalized.includes(category))) {
    apply(SEARCH_SCORES.BRAND_CATEGORY, 'category');
  }

  // H = 30：description 命中
  if (long && description.includes(normalized)) apply(SEARCH_SCORES.DESCRIPTION, 'description');

  // G = 40–75：分词后「部分」命中（按命中词数比例）
  // 口径说明（见 03 号文档「对上游产物的调整点」）：单 token 查询不存在「部分命中」，
  // 此时按字面档计分；否则描述档 30 与品牌/分类档 60 会被恒为满比例的 G 档 75 全覆盖。
  if (tokenList.length >= 2) {
    const normalizedHaystack = normalizeText(
      [fields.name, fields.brand, categoryName, fields.tags.join(' '), fields.keywords.join(' '), fields.description].filter(Boolean).join(' '),
    );
    const hits = tokenList.filter((token) => normalizedHaystack.includes(token));
    const ratio = hits.length / tokenList.length;
    if (ratio >= SEARCH_SCORES.MIN_TOKEN_RATIO) {
      apply(Math.min(SEARCH_SCORES.PARTIAL_MAX, SEARCH_SCORES.PARTIAL_MIN + Math.round(ratio * (SEARCH_SCORES.PARTIAL_MAX - SEARCH_SCORES.PARTIAL_MIN))), '');
    }
  }

  // S = 50–70：相似度兜底（懒计算：仅当字面档最高分 < 50 时才计算，保证 P95 < 30ms）
  let bestField = '';
  if (base < SEARCH_SCORES.FUZZY_MIN) {
    const threshold = simThreshold(normalized);
    let simBest = 0;
    let simField = '';
    const candidates = { name: fields.name, keywords: flatField(fields.keywords), tags: flatField(fields.tags), brand: fields.brand };
    for (const field of FUZZY_FIELDS) {
      const value = windowSimilarity(normalized, flatField(candidates[field]));
      if (value > simBest) {
        simBest = value;
        simField = field;
      }
    }
    if (simBest > 0 && simBest >= threshold) {
      const ratio = (simBest - threshold) / (1 - threshold);
      apply(Math.min(SEARCH_SCORES.FUZZY_MAX, SEARCH_SCORES.FUZZY_MIN + Math.round(ratio * (SEARCH_SCORES.FUZZY_MAX - SEARCH_SCORES.FUZZY_MIN))), simField);
      bestField = simField;
    }
  }

  const matchedFields = FIELD_PRIORITY.filter((field) => matched.has(field));
  const bonus = Math.max(0, Math.min(5, matchedFields.length - 1));
  const score = Math.min(100, base + bonus);
  const highlights = score > 0 ? highlightRanges(fields.name, tokenList.concat(normalized)) : [];

  return {
    score,
    base,
    matchedFields,
    bestField: bestField || matchedFields[0] || '',
    matchedField: matchedFields[0] || '',
    matchedText: '',
    highlights,
  };
}

/* ============================ §5.8 高亮区间 ============================ */

function collectRanges(chars, needle, acc, max) {
  if (!needle) return;
  let index = chars.indexOf(needle);
  while (index >= 0 && acc.length < max) {
    acc.push([index, index + needle.length]);
    index = chars.indexOf(needle, index + needle.length);
  }
}

function mergeRanges(ranges) {
  if (!ranges.length) return [];
  const sorted = ranges.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [sorted[0].slice()];
  for (const range of sorted.slice(1)) {
    const last = merged[merged.length - 1];
    if (range[0] <= last[1] + 1) last[1] = Math.max(last[1], range[1]);
    else merged.push(range.slice());
  }
  return merged;
}

/**
 * 高亮区间（01b §5.8）。返回**区间数组**，同时挂载非枚举的 `ranges`（指向自身）与 `text`：
 * 因此 `highlightRanges(t, q).ranges`（01b §9.2 口径）与「直接把返回值当数组用」（B/S2 口径）同时成立。
 * @param {string} text 原文
 * @param {string|string[]} queryOrTokens 查询串或 token 列表
 * @returns {number[][] & {ranges:number[][], text:string}}
 */
export function highlightRanges(text, queryOrTokens) {
  const original = String(text === null || text === undefined ? '' : text);
  const chars = normalizeChars(original);
  const tokens = Array.isArray(queryOrTokens) ? queryOrTokens.slice() : [];
  const nq = Array.isArray(queryOrTokens) ? '' : normalizeText(queryOrTokens);

  const found = [];
  if (nq) collectRanges(chars, nq, found, SEARCH_SCORES.MAX_HIGHLIGHTS);
  if (!found.length) {
    const pool = tokens.length ? tokens : nq ? [nq] : [];
    for (const token of pool) {
      const normalizedToken = normalizeText(token);
      if (normalizedToken.length >= 2) collectRanges(chars, normalizedToken, found, SEARCH_SCORES.MAX_HIGHLIGHTS);
    }
  }
  if (!found.length && nq && chars.length >= nq.length) {
    let bestIndex = -1;
    let bestValue = 0;
    for (let i = 0; i + nq.length <= chars.length; i += 1) {
      const value = similarity(nq, chars.slice(i, i + nq.length));
      if (value > bestValue) {
        bestValue = value;
        bestIndex = i;
      }
    }
    if (bestIndex >= 0 && bestValue >= simThreshold(nq)) found.push([bestIndex, bestIndex + nq.length]);
  }

  const merged = mergeRanges(found);
  const coverage = merged.reduce((total, range) => total + (range[1] - range[0]), 0);
  const result = original.length && coverage > original.length * SEARCH_SCORES.HIGHLIGHT_MAX_COVERAGE ? merged.slice(0, 1) : merged;
  Object.defineProperty(result, 'ranges', { value: result, enumerable: false, configurable: true });
  Object.defineProperty(result, 'text', { value: original, enumerable: false, configurable: true });
  return result;
}

/* ============================ §5.6 排序 ============================ */

function dealHeatOf(item) {
  if (!item) return 0;
  if (typeof item.dealHeat === 'number') return item.dealHeat;
  if (item.product && typeof item.product.dealHeat === 'number') return item.product.dealHeat;
  return 0;
}

const idOf = (item) => String((item && item.product && item.product.id) || '');
const idTieBreak = (a, b) => (idOf(a) < idOf(b) ? -1 : idOf(a) > idOf(b) ? 1 : 0);

/** 全序比较器（01b §5.6）：匹配分↓ → 销量↓ → 近 7 天成交件数↓ → 价格↑ → id 字典序↑ */
export function compareRelevance(a, b) {
  if (b.score !== a.score) return b.score - a.score;
  const salesA = (a.product && a.product.sales) || 0;
  const salesB = (b.product && b.product.sales) || 0;
  if (salesB !== salesA) return salesB - salesA;
  const heatDelta = dealHeatOf(b) - dealHeatOf(a);
  if (heatDelta !== 0) return heatDelta;
  const priceA = (a.product && a.product.priceCents) || 0;
  const priceB = (b.product && b.product.priceCents) || 0;
  if (priceA !== priceB) return priceA - priceB;
  return idTieBreak(a, b);
}

/** 结果页排序（relevance / price-asc / price-desc / sales），同一命中集合上重排，全部以 id 兜底 */
export function sortItems(items, sort = 'relevance') {
  const list = items.slice();
  const sales = (item) => (item.product && item.product.sales) || 0;
  const price = (item) => (item.product && item.product.priceCents) || 0;
  if (sort === 'price-asc') list.sort((a, b) => price(a) - price(b) || b.score - a.score || sales(b) - sales(a) || idTieBreak(a, b));
  else if (sort === 'price-desc') list.sort((a, b) => price(b) - price(a) || b.score - a.score || sales(b) - sales(a) || idTieBreak(a, b));
  else if (sort === 'sales') list.sort((a, b) => sales(b) - sales(a) || b.score - a.score || price(a) - price(b) || idTieBreak(a, b));
  else list.sort(compareRelevance);
  return list;
}

/* ============================ 主检索入口 ============================ */

function nowMs() {
  return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
}

/**
 * 主检索（01b §9.2）
 * @param {object[]} products 商品快照
 * @param {string} query 用户输入
 * @param {{sort?:string, limit?:number, minScore?:number, dealHeat?:Map<string,number>,
 *          categoryNames?:Record<string,string>, categoryId?:string, dictionary?:string[], now?:number}} [options]
 * @returns {{list:Array, total:number, normalized:string, tokens:string[], elapsedMs:number, truncated:boolean}}
 */
export function searchCatalog(products, query, options = {}) {
  const started = nowMs();
  const list = Array.isArray(products) ? products : [];
  const categoryNames = options.categoryNames || {};
  const normalized = normalizeText(query);
  const dictionary = options.dictionary && options.dictionary.length ? options.dictionary : buildDictionary(list, { categoryNames });
  const tokens = normalized ? tokenize(normalized, dictionary) : [];
  const minScore = options.minScore === undefined ? 1 : options.minScore;
  const limit = options.limit === undefined ? SEARCH_LIMITS.MAX_RESULTS : options.limit;
  const dealHeat = options.dealHeat instanceof Map ? options.dealHeat : new Map();

  let items = [];
  if (normalized) {
    for (const product of list) {
      if (options.categoryId && (product.categoryId || product.category) !== options.categoryId) continue;
      const scored = scoreProduct(product, {
        normalized,
        tokens,
        dictionary,
        categoryNames,
        categoryName: categoryNames[product.categoryId || product.category] || '',
      });
      if (scored.score >= minScore) {
        items.push({
          product,
          score: scored.score,
          base: scored.base,
          matchedFields: scored.matchedFields,
          bestField: scored.bestField,
          matchedField: scored.matchedField,
          matchedText: '',
          highlights: scored.highlights,
          dealHeat: dealHeat.get(product.id) || 0,
        });
      }
    }
    items = sortItems(items, options.sort || 'relevance');
  }

  const total = items.length;
  const truncated = limit > 0 && total > limit;
  if (limit > 0) items = items.slice(0, limit);
  return {
    list: items,
    total,
    normalized,
    tokens,
    elapsedMs: Math.max(0, Math.round((nowMs() - started) * 100) / 100),
    truncated,
  };
}

/**
 * 放宽检索（01b §6.6）：主检索为 0 时用于「相近商品」兜底
 * T' = 0.35，额外接纳 Dice ≥ 0.20；score' = 30 + round(sim' × 40)（区间 30–70）
 */
export function relaxedSearch(products, query, options = {}) {
  const list = Array.isArray(products) ? products : [];
  const nq = normalizeText(query);
  const limit = options.limit === undefined ? 6 : options.limit;
  if (!nq) return [];
  const rows = [];
  for (const product of list) {
    const fields = fieldsOf(product, options.categoryNames || {});
    let best = 0;
    for (const field of FUZZY_FIELDS) {
      const value = windowSimilarity(nq, flatField(fields[field]));
      if (value > best) best = value;
    }
    const dice = diceCoefficient(nq, flatField(fields.name));
    if (best >= SEARCH_SCORES.RELAXED_THRESHOLD || dice >= SEARCH_SCORES.RELAXED_DICE) {
      rows.push({
        product,
        score: Math.min(SEARCH_SCORES.RELAXED_MAX, SEARCH_SCORES.RELAXED_MIN + Math.round(Math.max(best, dice) * 40)),
        base: SEARCH_SCORES.RELAXED_MIN,
        matchedFields: [],
        bestField: '',
        matchedField: '',
        matchedText: '',
        highlights: [],
        relaxed: true,
        dealHeat: 0,
      });
    }
  }
  return sortItems(rows, options.sort || 'relevance').slice(0, limit);
}

/** B（S2）兼容签名：返回 { query, normalized, tokens, items, total, tookMs, isEmpty } */
export function searchProducts(products, query, options = {}) {
  const catalog = searchCatalog(products, query, options);
  const limited = options.limit > 0;
  return {
    query: String(query === null || query === undefined ? '' : query),
    normalized: catalog.normalized,
    tokens: catalog.tokens,
    items: catalog.list,
    list: catalog.list,
    total: limited ? catalog.list.length : catalog.total,
    realTotal: catalog.total,
    truncated: catalog.truncated,
    tookMs: catalog.elapsedMs,
    elapsedMs: catalog.elapsedMs,
    isEmpty: catalog.total === 0,
  };
}

/* ============================ §4.3 联想建议 ============================ */

/**
 * 联想建议（01b §4.3）：候选来自 keywords / tags / 分类名 / 标题片段，最多 6 条
 * 排序：startsWith↓ → count↓ → 词长↑ → 字典序↑
 * @returns {Array<{word:string, count:number, type:'keyword'|'tag'|'category'|'title'}>}
 */
export function buildSuggestions(products, raw, options = {}) {
  const nq = normalizeText(raw);
  if (!nq) return [];
  const limit = options.limit === undefined ? SEARCH_LIMITS.SUGGEST_MAX : options.limit;
  const categoryNames = options.categoryNames || {};
  const candidates = new Map();
  const push = (word, type) => {
    const normalized = normalizeText(word);
    if (normalized.length < 2) return;
    if (!(normalized.startsWith(nq) || normalized.includes(nq))) return;
    const entry = candidates.get(normalized) || { word: String(word).trim(), count: 0, type, startsWith: false };
    entry.count += 1;
    if (normalized.startsWith(nq)) {
      entry.startsWith = true;
      entry.word = String(word).trim();
    }
    candidates.set(normalized, entry);
  };

  for (const product of products || []) {
    for (const keyword of product.keywords || []) push(keyword, 'keyword');
    for (const tag of product.tags || []) push(tag, 'tag');
    const categoryName = categoryNames[product.categoryId];
    if (categoryName) push(categoryName, 'category');
    for (const fragment of String(product.title || '').split(' ')) {
      const normalized = normalizeText(fragment);
      if (normalized.length >= 2 && normalized.length <= 8) push(fragment, 'title');
    }
  }

  return Array.from(candidates.values())
    .sort(
      (a, b) =>
        Number(b.startsWith) - Number(a.startsWith) ||
        b.count - a.count ||
        a.word.length - b.word.length ||
        (a.word < b.word ? -1 : a.word > b.word ? 1 : 0),
    )
    .slice(0, limit)
    .map((entry) => ({ word: entry.word, count: entry.count, type: entry.type }));
}

export default {
  SEARCH_LIMITS,
  SEARCH_SCORES,
  SEARCH_FIELDS,
  FIELD_PRIORITY,
  FUZZY_FIELDS,
  normalizeText,
  normalizeChars,
  normalizeQuery,
  toHalfWidth,
  buildDictionary,
  tokenize,
  levenshtein,
  editDistance,
  levSim,
  diceCoefficient,
  similarity,
  windowSimilarity,
  simThreshold,
  fuzzyThresholdFor,
  fieldsOf,
  scoreProduct,
  highlightRanges,
  compareRelevance,
  sortItems,
  searchCatalog,
  relaxedSearch,
  searchProducts,
  buildSuggestions,
};
