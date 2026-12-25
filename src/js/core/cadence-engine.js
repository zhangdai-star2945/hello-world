/**
 * CadenceQuota v1 · 运筹节拍影子引擎（纯 ESM、零依赖、确定性）
 * ------------------------------------------------------------------
 * 设计依据：
 *   .dsh/artifacts/dingqigou-20261221/remediation-round2-design-and-conflict-review.md §三
 *   .dsh/artifacts/dingqigou-20261224-cadence-research/cadence-research-report.md §五–七
 *
 * 边界：只读输入快照，返回建议（releaseOrders 只是 proposed / planned 行），
 * 不创建订单、批次、扣款，不修改用户已付款 / 已确认承诺；所有时间、容量、配额、
 * 最小批量都由调用方显式注入。没有隐式当前时间、随机数或浏览器存储访问。
 *
 * 记号：T = horizon 槽数；N = 需求行数；S = SKU 数；C = maxBatchLookahead（0..6）。
 */

export const ALGORITHM = 'CadenceQuota-v1';
export const ENGINE_VERSION = '1.0.0';
export const MAX_HORIZON_SLOTS = 52;
export const MAX_LOOKAHEAD = 6;
export const MAX_CARRYOVER_PERIODS = 3;
export const DAY_MS = 86400000;

export const CADENCE_REASON_LABELS = Object.freeze({
  capacity: '产能 / 槽位容量不足',
  quota: '渠道配额不足（含结转摊分后）',
  'min-batch': '最小批量不足，未形成可释放批次',
  'unit-mismatch': '单位不一致或缺少换算',
  'unknown-sku': '未匹配到商品规格供给参数',
  budget: '预算 / 价格护栏超限',
  freeze: '处于冻结窗口，软需求不可排入',
  'no-feasible-slot': '没有可行槽',
  'price-unconfirmed': '价格未确认',
});

const EPS = 1e-9;

/* ================================================================== *
 * 通用：确定性哈希、整数工具、舍入
 * ================================================================== */

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function finiteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function canonicalize(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'object') return value;
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (value[key] === undefined) continue;
    out[key] = canonicalize(value[key]);
  }
  return out;
}

function stableStringify(value) {
  return JSON.stringify(canonicalize(value));
}

/** FNV-1a 32-bit，稳定、无随机、跨运行一致 */
export function stableHash(text) {
  const str = String(text === undefined || text === null ? '' : text);
  let hash = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function round6(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return Math.round((value + Number.EPSILON) * 1e6) / 1e6;
}

function parseIntSafe(value, fallback = 0) {
  const num = finiteNumber(value);
  return num === null ? fallback : Math.trunc(num);
}

function slotIdOf(index) {
  return 'slot-' + (index + 1);
}

function sum(list) {
  let total = 0;
  for (const value of list) total += value;
  return total;
}

function inputForGood(qty, yieldRate) {
  const good = Math.max(0, Math.trunc(Number(qty) || 0));
  if (good === 0) return 0;
  const rate = Number(yieldRate) > 0 ? Number(yieldRate) : 1;
  return Math.max(1, Math.ceil(good / rate - EPS));
}

function maxGoodForInput(inputQty, yieldRate) {
  const input = Math.max(0, Math.floor(Number(inputQty) || 0));
  if (input === 0) return 0;
  const rate = Number(yieldRate) > 0 ? Number(yieldRate) : 1;
  let good = Math.floor(input * rate + EPS);
  while (good > 0 && inputForGood(good, rate) > input) good -= 1;
  while (inputForGood(good + 1, rate) <= input) good += 1;
  return Math.max(0, good);
}

/**
 * 等额 / 权重 + 最大余数整数化；总量 >= 渠道数时，每个渠道至少保底 1 单位。
 * 返回 values 总和严格等于 total。
 */
function allocateIntegerQuota(total, rawWeights) {
  const amount = Math.max(0, Math.floor(Number(total) || 0));
  const n = rawWeights.length;
  if (n === 0) return { values: [], fallbackEqual: false, minOneGranted: [], exact: [] };
  let weights = rawWeights.map((w) => (Number.isFinite(Number(w)) && Number(w) >= 0 ? Number(w) : 1));
  let sumW = sum(weights);
  let fallbackEqual = false;
  if (!(sumW > 0)) {
    weights = new Array(n).fill(1);
    sumW = n;
    fallbackEqual = true;
  }
  const exact = weights.map((w) => (amount * w) / sumW);
  const values = exact.map((share) => Math.max(0, Math.floor(share + EPS)));
  let remainder = amount - sum(values);
  if (remainder > 0) {
    const order = values
      .map((_, index) => ({ index, frac: exact[index] - values[index] }))
      .sort((a, b) => (Math.abs(b.frac - a.frac) > 1e-12 ? b.frac - a.frac : a.index - b.index));
    for (let i = 0; i < remainder; i += 1) values[order[i % n].index] += 1;
  }
  const minOneGranted = new Array(n).fill(false);
  if (amount >= n && n > 1) {
    for (let i = 0; i < n; i += 1) {
      if (values[i] > 0) continue;
      let donor = -1;
      for (let j = 0; j < n; j += 1) {
        if (values[j] < 2) continue;
        if (
          donor < 0 ||
          values[j] > values[donor] ||
          (values[j] === values[donor] && exact[j] - values[j] > exact[donor] - values[donor]) ||
          (values[j] === values[donor] &&
            Math.abs((exact[j] - values[j]) - (exact[donor] - values[donor])) <= 1e-12 &&
            j > donor)
        ) {
          donor = j;
        }
      }
      if (donor >= 0) {
        values[donor] -= 1;
        values[i] = 1;
        minOneGranted[i] = true;
      }
    }
  }
  // ponytail: 保底 1 会从最大配额渠道回拨，保持总量守恒；若业务要求严格按权重不保底，可显式关闭
  return { values, fallbackEqual, minOneGranted, exact, weights, weightSum: sumW };
}

function distributeEqual(total, count) {
  if (count <= 0 || total <= 0) return [];
  return allocateIntegerQuota(total, new Array(count).fill(1)).values;
}

/* ================================================================== *
 * 输入校验与归一化
 * ================================================================== */

function parseAsOf(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.trunc(value);
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

function parseSlotRef(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  const text = String(value).trim();
  const matched = /^(?:slot-)?(\d+)$/i.exec(text);
  if (matched) return Number(matched[1]) - 1;
  return null;
}

function tierRank(tier) {
  if (typeof tier === 'number' && Number.isFinite(tier)) return tier;
  const map = {
    critical: 4, urgent: 4, vip: 4,
    high: 3, key: 3, enterprise: 3,
    normal: 2, standard: 2,
    forecast: 1, low: 0,
  };
  return map[String(tier === undefined || tier === null ? '' : tier).toLowerCase()] ?? 1;
}

function readSlotSeries(raw, T, fallback) {
  if (raw === undefined || raw === null) return null;
  const out = [];
  if (Array.isArray(raw)) {
    for (let t = 0; t < T; t += 1) {
      const value = t < raw.length ? raw[t] : fallback;
      out.push(parseIntSafe(value, fallback));
    }
    return out;
  }
  if (isObject(raw)) {
    for (let t = 0; t < T; t += 1) {
      const value = raw[slotIdOf(t)] ?? raw[t] ?? raw[String(t)] ?? fallback;
      out.push(parseIntSafe(value, fallback));
    }
    return out;
  }
  return null;
}

function normalizeInput(input) {
  const errors = [];
  const warnings = [];
  const addError = (code, field, message) => errors.push({ code, field, message });
  const addWarning = (code, message, refId = '') => warnings.push({ code, refId, message, severity: code.startsWith('DEFAULT') ? 'info' : 'warning' });
  const cfg = {
    asOfMs: 0, horizon: 0, slotDays: 1, categories: [], categoriesById: new Map(),
    skus: [], skuByKey: new Map(), skuByProduct: new Map(), demands: [], demandById: new Map(),
    policy: {}, capacitySource: 'unspecified-input', assumptions: [],
  };

  if (!isObject(input)) {
    addError('INPUT_REQUIRED', 'input', '输入必须是一个快照对象');
    return { errors, warnings, cfg };
  }

  const asOfMs = parseAsOf(input.asOf);
  if (asOfMs === null) addError('ASOF_INVALID', 'asOf', 'asOf 必须是有限的毫秒时间戳或可解析的时间字符串');
  cfg.asOfMs = asOfMs;
  cfg.capacitySource = String(input.capacitySource || (isObject(input.meta) && input.meta.capacitySource) || 'unspecified-input');
  cfg.assumptions = Array.isArray(input.assumptions) ? input.assumptions.map((x) => String(x)).filter(Boolean) : [];

  const rawHorizon = input.horizon;
  const horizonSlots = isObject(rawHorizon) ? rawHorizon.slots : rawHorizon;
  const T = parseIntSafe(horizonSlots, NaN);
  if (!Number.isFinite(T) || T < 1) addError('HORIZON_INVALID', 'horizon', 'horizon 槽数必须是正整数');
  else if (T > MAX_HORIZON_SLOTS) addError('HORIZON_TOO_LARGE', 'horizon', 'horizon 槽数最多 ' + MAX_HORIZON_SLOTS);
  cfg.horizon = Number.isFinite(T) && T >= 1 ? Math.min(T, MAX_HORIZON_SLOTS) : 0;

  const slotDaysRaw = finiteNumber(input.slotDays ?? (isObject(rawHorizon) ? rawHorizon.slotDays : undefined)) ?? 1;
  if (slotDaysRaw <= 0) addError('SLOT_DAYS_INVALID', 'slotDays', 'slotDays 必须大于 0');
  else if (slotDaysRaw > 366) addError('SLOT_DAYS_INVALID', 'slotDays', 'slotDays 不能超过 366');
  cfg.slotDays = slotDaysRaw > 0 ? slotDaysRaw : 1;

  /* ---------------- policy ---------------- */
  const rawPolicy = isObject(input.policy) ? input.policy : {};
  const rawRule = rawPolicy.quotaRule === undefined ? 'equal' : String(rawPolicy.quotaRule);
  if (rawRule !== 'equal' && rawRule !== 'weighted') addError('QUOTA_RULE_INVALID', 'policy.quotaRule', 'quotaRule 只能是 equal 或 weighted');
  let lookahead = parseIntSafe(rawPolicy.maxBatchLookahead ?? MAX_LOOKAHEAD, MAX_LOOKAHEAD);
  if (lookahead < 0) {
    addWarning('LOOKAHEAD_CLAMPED', 'maxBatchLookahead < 0，已归一为 0');
    lookahead = 0;
  }
  if (lookahead > MAX_LOOKAHEAD) {
    addWarning('LOOKAHEAD_CLAMPED', 'maxBatchLookahead 超过 ' + MAX_LOOKAHEAD + '，已限制为 ' + MAX_LOOKAHEAD);
    lookahead = MAX_LOOKAHEAD;
  }
  let freezeSlots = parseIntSafe(rawPolicy.freezeSlots ?? 0, 0);
  if (freezeSlots < 0) {
    addWarning('FREEZE_CLAMPED', 'freezeSlots < 0，已归一为 0');
    freezeSlots = 0;
  }
  if (cfg.horizon > 0 && freezeSlots > cfg.horizon) {
    addWarning('FREEZE_CLAMPED', 'freezeSlots 超过 horizon，已限制为 ' + cfg.horizon);
    freezeSlots = cfg.horizon;
  }
  let policyCarryMax = parseIntSafe(rawPolicy.carryoverMax ?? MAX_CARRYOVER_PERIODS, MAX_CARRYOVER_PERIODS);
  if (policyCarryMax < 0) policyCarryMax = 0;
  if (policyCarryMax > MAX_CARRYOVER_PERIODS) {
    addWarning('CARRYOVER_CLAMPED', 'policy.carryoverMax 超过 ' + MAX_CARRYOVER_PERIODS + '，已限制');
    policyCarryMax = MAX_CARRYOVER_PERIODS;
  }
  const channelWeights = {};
  if (rawPolicy.channelWeights !== undefined) {
    if (!isObject(rawPolicy.channelWeights)) addError('CHANNEL_WEIGHTS_INVALID', 'policy.channelWeights', 'channelWeights 必须是对象');
    else {
      for (const [channel, value] of Object.entries(rawPolicy.channelWeights)) {
        const weight = finiteNumber(value);
        if (weight === null || weight < 0) {
          addError('CHANNEL_WEIGHT_INVALID', 'policy.channelWeights.' + channel, '渠道权重必须是非负有限数');
        } else channelWeights[channel] = weight;
      }
    }
  }
  cfg.policy = {
    quotaRule: rawRule === 'weighted' ? 'weighted' : 'equal',
    channelWeights,
    maxBatchLookahead: lookahead,
    freezeSlots,
    allowCarryover: rawPolicy.allowCarryover !== false,
    carryoverMax: policyCarryMax,
  };

  /* ---------------- categories ---------------- */
  if (input.categories !== undefined && input.categories !== null && !Array.isArray(input.categories)) {
    addError('CATEGORIES_INVALID', 'categories', 'categories 必须是数组');
  }
  const rawCategories = Array.isArray(input.categories) ? input.categories : [];
  const categoryOrder = [];
  const ensureCategory = (raw, index) => {
    if (!isObject(raw)) {
      addError('CATEGORY_INVALID', 'categories[' + index + ']', '品类配置必须是对象');
      return;
    }
    const categoryId = String(raw.categoryId ?? raw.id ?? '').trim();
    if (!categoryId) {
      addError('CATEGORY_ID_REQUIRED', 'categories[' + index + '].categoryId', '品类缺少 categoryId');
      return;
    }
    if (cfg.categoriesById.has(categoryId)) {
      addError('CATEGORY_DUPLICATE', 'categories.' + categoryId, 'categoryId 重复：' + categoryId);
      return;
    }
    const periodSlots = parseIntSafe(raw.periodSlots ?? (cfg.horizon || 1), cfg.horizon || 1);
    if (periodSlots < 1) addError('PERIOD_SLOTS_INVALID', 'categories.' + categoryId + '.periodSlots', 'periodSlots 必须是正整数');
    let carryoverMax = parseIntSafe(raw.carryoverMax ?? cfg.policy.carryoverMax, cfg.policy.carryoverMax);
    if (carryoverMax < 0) carryoverMax = 0;
    if (carryoverMax > MAX_CARRYOVER_PERIODS) {
      addWarning('CARRYOVER_CLAMPED', '品类 ' + categoryId + ' 的 carryoverMax 已限制为 ' + MAX_CARRYOVER_PERIODS);
      carryoverMax = MAX_CARRYOVER_PERIODS;
    }
    let channelsRaw = raw.channels;
    let channelsArray = null;
    let channelWeightsInline = {};
    if (Array.isArray(channelsRaw)) {
      channelsArray = channelsRaw.map((ch) => String(ch).trim()).filter(Boolean);
    } else if (isObject(channelsRaw)) {
      channelsArray = Object.keys(channelsRaw).map((ch) => String(ch).trim()).filter(Boolean);
      for (const [ch, val] of Object.entries(channelsRaw)) {
        const weight = finiteNumber(val);
        if (weight === null || weight < 0) addError('CHANNEL_WEIGHT_INVALID', 'categories.' + categoryId + '.channels.' + ch, '渠道权重必须是非负有限数');
        else channelWeightsInline[String(ch).trim()] = weight;
      }
    } else if (channelsRaw !== undefined && channelsRaw !== null) {
      addWarning('CHANNELS_IGNORED', '品类 ' + categoryId + ' 的 channels 既不是数组也不是权重对象，已忽略');
    }
    const category = {
      categoryId, periodSlots: periodSlots >= 1 ? periodSlots : (cfg.horizon || 1), carryoverMax,
      channelsRaw: channelsArray, channelWeightsInline, configuredChannels: channelsArray,
    };
    cfg.categories.push(category);
    cfg.categoriesById.set(categoryId, category);
    categoryOrder.push(categoryId);
  };
  rawCategories.forEach(ensureCategory);
  if (rawCategories.length === 0) addWarning('DEFAULT_CATEGORY', '未提供 categories，使用默认周期（整个 horizon 视为 1 个配额周期）');

  /* ---------------- skus ---------------- */
  if (!Array.isArray(input.skus)) addError('SKUS_REQUIRED', 'skus', 'skus 必须是数组');
  else {
    input.skus.forEach((raw, index) => {
      if (!isObject(raw)) {
        addError('SKU_INVALID', 'skus[' + index + ']', 'SKU 必须是对象');
        return;
      }
      const productId = String(raw.productId ?? raw.id ?? '').trim();
      const specId = String(raw.specId ?? '').trim();
      const baseUnit = String(raw.baseUnit ?? raw.unit ?? '').trim();
      if (!productId) {
        addError('SKU_PRODUCT_REQUIRED', 'skus[' + index + '].productId', 'SKU 缺少 productId');
        return;
      }
      if (!baseUnit) {
        addError('SKU_UNIT_REQUIRED', 'skus[' + index + '].baseUnit', 'SKU 缺少 baseUnit（基本单位），不能参与数量分配');
        return;
      }
      const key = productId + '::' + specId;
      if (cfg.skuByKey.has(key)) {
        addError('SKU_DUPLICATE', 'skus.' + key, 'SKU 重复：' + productId + '/' + (specId || '(无规格)'));
        return;
      }
      let categoryId = String(raw.categoryId ?? '').trim();
      if (!categoryId) categoryId = cfg.categories.length === 1 ? cfg.categories[0].categoryId : 'default';
      if (!cfg.categoriesById.has(categoryId)) {
        const fallbackCategory = {
          categoryId, periodSlots: cfg.horizon || 1, carryoverMax: cfg.policy.carryoverMax,
          channelsRaw: null, channelWeightsInline: {}, configuredChannels: null, synthesized: true,
        };
        cfg.categories.push(fallbackCategory);
        cfg.categoriesById.set(categoryId, fallbackCategory);
        addWarning('CATEGORY_DEFAULTED', '品类 ' + categoryId + ' 未在 categories 中配置，按整个 horizon 设为 1 个周期且不结转');
      }
      const safetyStockQty = Math.max(0, parseIntSafe(raw.safetyStockQty ?? 0, 0));
      const onHandQty = Math.max(0, parseIntSafe(raw.onHandQty ?? 0, 0));
      let capacityBySlot = new Array(cfg.horizon).fill(0);
      let capacityInvalid = false;
      const explicit = raw.availableBySlot ?? raw.atpBySlot;
      const perSlotFallback = parseIntSafe(raw.capacityPerSlot ?? raw.capacity ?? 0, 0);
      if (perSlotFallback < 0) {
        addError('CAPACITY_INVALID', 'skus[' + index + '].capacityPerSlot', '产能不能为负');
        capacityInvalid = true;
      }
      if (explicit !== undefined && explicit !== null) {
        const series = readSlotSeries(explicit, cfg.horizon, 0);
        if (!series || series.some((v) => v < 0)) {
          addError('CAPACITY_INVALID', 'skus[' + index + '].availableBySlot', '显式可用量必须是非负整数槽序列');
          capacityInvalid = true;
        } else capacityBySlot = series;
      } else {
        const rawSeries = readSlotSeries(raw.capacityBySlot, cfg.horizon, raw.capacityBySlot !== undefined ? perSlotFallback : 0);
        const vals = rawSeries || new Array(cfg.horizon).fill(raw.capacityPerSlot !== undefined ? perSlotFallback : 0);
        if (raw.capacityBySlot === undefined && raw.capacityPerSlot === undefined && raw.capacity === undefined && raw.onHandQty === undefined) {
          addWarning('CAPACITY_MISSING', 'SKU ' + key + ' 未提供产能，按 0 处理');
        }
        if (vals.some((v) => v < 0) || perSlotFallback < 0) {
          addError('CAPACITY_INVALID', 'skus[' + index + '].capacityBySlot', '产能序列不能为负');
          capacityInvalid = true;
        }
        capacityBySlot = vals.map((v, t) => {
          const rawCap = v;
          const net = rawCap - safetyStockQty + (t === 0 ? onHandQty : 0);
          return Math.max(0, net);
        });
      }
      // 显式 availableBySlot 已是净可用投入量，不再二次扣减安全库存 / 加在库
      if (capacityInvalid) capacityBySlot = new Array(cfg.horizon).fill(0);

      let minBatchQty = parseIntSafe(raw.minBatchQty, NaN);
      let minBatchDefaulted = false;
      if (!Number.isFinite(minBatchQty)) {
        minBatchQty = 1;
        minBatchDefaulted = true;
        addWarning('DEFAULTED_INPUT', 'SKU ' + key + ' 未提供 minBatchQty，使用显式默认 1', key);
      } else if (minBatchQty < 1) {
        addError('MIN_BATCH_INVALID', 'skus[' + index + '].minBatchQty', 'minBatchQty 必须是 ≥1 的整数');
        minBatchQty = 1;
      }
      let yieldRate = 1;
      let yieldDefaulted = false;
      if (raw.yieldRate === undefined || raw.yieldRate === null || raw.yieldRate === '') {
        yieldDefaulted = true;
        addWarning('DEFAULTED_INPUT', 'SKU ' + key + ' 未提供 yieldRate，使用显式默认 1', key);
      } else {
        const yr = finiteNumber(raw.yieldRate);
        if (yr === null || yr <= 0 || yr > 1) {
          addError('YIELD_RATE_INVALID', 'skus[' + index + '].yieldRate', 'yieldRate 必须在 (0, 1] 内');
        } else yieldRate = yr;
      }
      const unitConversions = {};
      if (isObject(raw.unitConversions)) {
        for (const [unit, factor] of Object.entries(raw.unitConversions)) {
          const f = finiteNumber(factor);
          if (f !== null && f > 0) unitConversions[String(unit)] = f;
        }
      }
      let industryBaseline = null;
      if (isObject(raw.industryBaseline) && raw.industryBaseline.calibrated === true) {
        const bQty = finiteNumber(raw.industryBaseline.baselineBatchQty ?? raw.industryBaseline.qty ?? raw.industryBaseline.medianBatchQty);
        const bUnit = String(raw.industryBaseline.unit ?? raw.industryBaseline.orderUnit ?? '').trim();
        if (bQty !== null && bQty > 0 && bUnit === baseUnit) {
          industryBaseline = { calibrated: true, qty: Math.floor(bQty), unit: bUnit };
        } else {
          industryBaseline = { calibrated: false, qty: null, unit: bUnit };
        }
      } else if (isObject(raw.industryBaseline)) {
        industryBaseline = { calibrated: false, qty: null, unit: String(raw.industryBaseline.unit ?? '') };
      }
      const sku = {
        key, productId, specId, categoryId, baseUnit, capacityBySlot, minBatchQty, minBatchDefaulted,
        yieldRate, yieldDefaulted, onHandQty, safetyStockQty, unitConversions, industryBaseline,
        explicitAtp: explicit !== undefined && explicit !== null,
      };
      cfg.skus.push(sku);
      cfg.skuByKey.set(key, sku);
      if (!cfg.skuByProduct.has(productId)) cfg.skuByProduct.set(productId, []);
      cfg.skuByProduct.get(productId).push(sku);
    });
  }

  /* ---------------- demands（按 demandId + version 去重，高版本优先） ---------------- */
  if (!Array.isArray(input.demands)) addError('DEMANDS_REQUIRED', 'demands', 'demands 必须是数组');
  else {
    const seen = new Map();
    input.demands.forEach((raw, index) => {
      if (!isObject(raw)) {
        addError('DEMAND_INVALID', 'demands[' + index + ']', '需求行必须是对象');
        return;
      }
      const demandId = String(raw.demandId ?? raw.id ?? '').trim();
      if (!demandId) {
        addError('DEMAND_ID_REQUIRED', 'demands[' + index + '].demandId', '需求行缺少 demandId');
        return;
      }
      const version = finiteNumber(raw.version) ?? 1;
      if (seen.has(demandId)) {
        const prev = seen.get(demandId);
        if (version > prev.version) {
          cfg.demands = cfg.demands.filter((d) => d.demandId !== demandId);
          addWarning('DUPLICATE_DEMAND_DEDUPED', '重复 demandId ' + demandId + ' 采用更高版本 ' + version, demandId);
        } else {
          addWarning('DUPLICATE_DEMAND_DEDUPED', '重复 demandId ' + demandId + ' 已去重（保留版本 ' + prev.version + '）', demandId);
          return;
        }
      }
      const unit = String(raw.unit ?? '').trim();
      if (!unit) {
        addError('DEMAND_UNIT_REQUIRED', 'demands[' + index + '].unit', '需求 ' + demandId + ' 缺少 unit，不能静默按 SKU 单位处理');
      }
      const qtyRaw = finiteNumber(raw.qty);
      if (qtyRaw === null || qtyRaw <= 0 || !Number.isInteger(qtyRaw)) {
        addError('DEMAND_QTY_INVALID', 'demands[' + index + '].qty', '需求 ' + demandId + ' 的 qty 必须是正整数基本单位');
      }
      const productId = String(raw.productId ?? '').trim();
      let specId = String(raw.specId ?? '').trim();
      let sku = cfg.skuByKey.get(productId + '::' + specId) || null;
      if (!sku && !specId) {
        const candidates = cfg.skuByProduct.get(productId) || [];
        if (candidates.length === 1) sku = candidates[0];
      }
      if (sku && !specId) specId = sku.specId;
      let qtyGood = qtyRaw === null ? 0 : qtyRaw;
      let converted = false;
      let conversionFactor = 1;
      let unitValid = false;
      if (sku && unit && Number.isInteger(qtyRaw) && qtyRaw > 0) {
        if (unit === sku.baseUnit) {
          unitValid = true;
        } else if (Object.prototype.hasOwnProperty.call(sku.unitConversions, unit)) {
          conversionFactor = sku.unitConversions[unit];
          const convertedQty = qtyRaw * conversionFactor;
          if (Number.isInteger(convertedQty) && convertedQty >= 1) {
            qtyGood = convertedQty;
            converted = true;
            unitValid = true;
          }
        }
      }
      const channel = String(raw.channel ?? raw.salesChannel ?? 'default').trim() || 'default';
      const buyerKey = String(raw.buyerKey ?? raw.buyerId ?? 'anonymous').trim() || 'anonymous';
      const source = String(raw.source ?? 'manual').trim() || 'manual';
      const sourceRef = String(raw.sourceRef ?? raw.sourceId ?? '').trim();
      const committed = raw.committed === true;
      const priorityNum = finiteNumber(raw.priority) ?? 0;
      const tierValue = raw.tier === undefined ? 'normal' : raw.tier;
      const earliestRaw = parseSlotRef(raw.earliestSlot ?? raw.earliestSlotId ?? raw.earliestSlotIndex);
      const dueRaw = parseSlotRef(raw.dueSlot ?? raw.dueSlotId ?? raw.dueSlotIndex);
      const toleranceInput = finiteNumber(raw.toleranceSlots);
      const toleranceRaw = toleranceInput !== null ? Math.max(0, Math.trunc(toleranceInput)) : null;
      const allowShiftRaw = raw.allowShift === true ? true : (raw.allowShift === false ? false : null);
      const targetIndex = dueRaw !== null ? dueRaw : (earliestRaw !== null ? earliestRaw : 0);
      const Tn = cfg.horizon || 1;
      let winStart = 0;
      let winEnd = Tn - 1;
      let flexible = false;
      let toleranceSlots = 0;
      if (committed) {
        winStart = Math.max(0, earliestRaw ?? 0);
        winEnd = Math.min(Tn - 1, dueRaw ?? (Tn - 1));
      } else {
        toleranceSlots = allowShiftRaw === false ? 0 : (toleranceRaw !== null ? toleranceRaw : (allowShiftRaw === true ? 1 : 0));
        flexible = allowShiftRaw !== false && (allowShiftRaw === true || (toleranceRaw !== null && toleranceRaw > 0));
        if (toleranceSlots > 0 && allowShiftRaw !== false) {
          if (earliestRaw === null && dueRaw === null) {
            winStart = 0;
            winEnd = Tn - 1;
          } else if (earliestRaw !== null) {
            winStart = Math.max(0, earliestRaw);
            const anchorEnd = dueRaw !== null ? dueRaw : earliestRaw;
            winEnd = Math.min(Tn - 1, anchorEnd + toleranceSlots);
          } else {
            winStart = Math.max(0, dueRaw - toleranceSlots);
            winEnd = Math.min(Tn - 1, dueRaw + toleranceSlots);
          }
        } else {
          winStart = Math.max(0, earliestRaw ?? 0);
          winEnd = Math.min(Tn - 1, dueRaw ?? (Tn - 1));
        }
      }
      const unitPriceCents = finiteNumber(raw.unitPriceCents);
      const maxBudgetCents = finiteNumber(raw.maxBudgetCents);
      const maxUnitPriceCents = finiteNumber(raw.maxUnitPriceCents);
      const demand = {
        seq: index, demandId, version, qtyRaw: qtyRaw === null ? 0 : qtyRaw, qtyGood: Number.isFinite(qtyGood) ? qtyGood : 0,
        unit, converted, conversionFactor, unitValid, productId, specId, skuKey: sku ? sku.key : null,
        categoryId: sku ? sku.categoryId : null, channel, buyerKey, source, sourceRef, committed,
        tier: tierValue, tierRank: tierRank(tierValue), priority: priorityNum,
        earliestRaw, dueRaw, targetIndex, toleranceSlots, allowShift: allowShiftRaw, flexible,
        winStart, winEnd, windowInvalid: winStart > winEnd || winStart > Tn - 1 || winEnd < 0,
        unitPriceCents, maxBudgetCents, maxUnitPriceCents,
        budgetScope: String(raw.budgetScope ?? 'total'),
        planId: raw.planId ? String(raw.planId) : null,
        remainingQty: Number.isFinite(qtyGood) ? qtyGood : 0, fulfilledQty: 0, reason: '', preCleanupRemaining: 0,
        preCleanupReason: '', minBatchRemovedQty: 0, blockedReason: '', origQty: qtyRaw === null ? 0 : qtyRaw,
      };
      if (!sku) demand.blockedReason = 'unknown-sku';
      else if (!unitValid) demand.blockedReason = 'unit-mismatch';
      // 预算 / 价格护栏：只在调用方显式给出所需数值时启用；已承诺订单的 API 适配器不注入此护栏
      if (!demand.blockedReason && maxBudgetCents !== null && unitPriceCents !== null) {
        const overBudget = demand.budgetScope === 'unit'
          ? unitPriceCents > maxBudgetCents + EPS
          : unitPriceCents * demand.qtyRaw > maxBudgetCents + EPS;
        if (overBudget) demand.blockedReason = 'budget';
      } else if (!demand.blockedReason && maxUnitPriceCents !== null && unitPriceCents !== null && unitPriceCents > maxUnitPriceCents + EPS) {
        demand.blockedReason = 'budget';
      }
      if (!demand.blockedReason && maxBudgetCents !== null && unitPriceCents === null) {
        addWarning('PRICE_UNCONFIRMED', '需求 ' + demandId + ' 给出了预算但缺少单价，预算护栏无法判定而跳过', demandId);
      }
      if (demand.blockedReason === 'unknown-sku') {
        addWarning('UNKNOWN_SKU', '需求 ' + demandId + ' 未匹配到 SKU ' + productId + '/' + (specId || '(无规格)') + '，进入 backlog', demandId);
      } else if (demand.blockedReason === 'unit-mismatch') {
        addWarning('UNIT_MISMATCH', '需求 ' + demandId + ' 的单位「' + (unit || '(缺失)') + '」与 SKU 基本单位「' + (sku ? sku.baseUnit : '?') + '」不一致且无可靠换算，进入 backlog', demandId);
      } else if (demand.blockedReason === 'budget') {
        addWarning('BUDGET_EXCEEDED', '需求 ' + demandId + ' 触发预算 / 价格护栏，进入 backlog', demandId);
      }
      if (converted) addWarning('UNIT_CONVERTED', '需求 ' + demandId + ' 按显式换算 ' + unit + '→' + sku.baseUnit + ' ×' + conversionFactor + ' 归一为 ' + qtyGood, demandId);
      if (raw.version !== undefined && version > (seen.get(demandId)?.version ?? -Infinity)) {
        // 已替换旧版本；Map 记录新版本
      }
      seen.set(demandId, { version, demand });
      cfg.demands.push(demand);
    });
  }
  cfg.demandById = new Map(cfg.demands.map((d) => [d.demandId, d]));

  /* ---------------- 渠道集合（配置 ∪ 策略权重键 ∪ 活跃需求渠道） ---------------- */
  const activeChannelsByCategory = new Map();
  for (const demand of cfg.demands) {
    if (!demand.skuKey) continue;
    if (!activeChannelsByCategory.has(demand.categoryId)) activeChannelsByCategory.set(demand.categoryId, new Set());
    activeChannelsByCategory.get(demand.categoryId).add(demand.channel);
  }
  for (const category of cfg.categories) {
    let configured = category.configuredChannels;
    if (!configured || configured.length === 0) {
      if (Object.keys(category.channelWeightsInline).length) configured = Object.keys(category.channelWeightsInline);
      else if (Object.keys(cfg.policy.channelWeights).length) configured = Object.keys(cfg.policy.channelWeights);
    }
    const activeSet = activeChannelsByCategory.get(category.categoryId) || new Set();
    const active = Array.from(activeSet).sort();
    const list = [];
    for (const ch of [...(configured || []), ...active]) {
      const channel = String(ch).trim();
      if (channel && !list.includes(channel)) list.push(channel);
    }
    if (!list.length) list.push('default');
    category.channels = list;
    category.weights = {};
    for (const ch of list) {
      let weight = 1;
      if (Object.prototype.hasOwnProperty.call(category.channelWeightsInline, ch)) weight = category.channelWeightsInline[ch];
      else if (Object.prototype.hasOwnProperty.call(cfg.policy.channelWeights, ch)) weight = cfg.policy.channelWeights[ch];
      category.weights[ch] = weight;
    }
    if (cfg.policy.quotaRule === 'weighted' && sum(list.map((ch) => category.weights[ch])) <= 0) {
      addWarning('CHANNEL_WEIGHTS_ZERO_FALLBACK', '品类 ' + category.categoryId + ' 的渠道权重全为 0，已回退为等额配额');
    }
  }

  return { errors, warnings, cfg };
}

/** 公开校验：不做资源分配，只校验并返回结构化错误 / 警告 */
export function validateCadenceInput(input) {
  const { errors, warnings } = normalizeInput(input);
  return { valid: errors.length === 0, errors, warnings };
}

/* ================================================================== *
 * 空指标 / 无效计划
 * ================================================================== */

function emptyBaselineComparison() {
  return {
    method: 'all-planned-qty-in-first-slot',
    baseline: { series: [], periodCV: null, peakToMean: null, peakToCapacity: null, peakQty: null },
    cadence: { series: [], periodCV: null, peakToMean: null, peakToCapacity: null, peakQty: null },
    improvement: { peakToMeanDeltaPct: null, periodCVDropPct: null, peakQtyDeltaPct: null },
  };
}

function emptyMetrics() {
  return {
    periodCV: null, peakToMean: null, peakToCapacity: null,
    committedFulfilled: 0, committedTotal: 0, committedFillRate: null,
    backlogQty: 0, avgDelaySlots: null, maxDelaySlots: null,
    mergeRate: null, releaseCount: 0, belowBaselineRatio: null, jainFairness: null,
    baselinePeakToMean: null, baselinePeriodCV: null, baselinePeakToCapacity: null,
    baselineComparison: emptyBaselineComparison(),
    series: [], releaseQty: 0, avgSlotUtilization: null,
  };
}

function invalidPlan(input, errors, warnings) {
  const asOfMs = isObject(input) ? parseAsOf(input.asOf) : null;
  const slots = isObject(input) ? parseIntSafe(isObject(input.horizon) ? input.horizon.slots : input.horizon, 0) : 0;
  const exceptions = [
    ...warnings,
    ...errors.map((e) => ({ code: e.code, refId: e.field || '', message: e.message, severity: 'error' })),
  ];
  return {
    ok: false,
    error: { code: 'INVALID_INPUT', message: '输入校验未通过：' + (errors[0] ? errors[0].message : '未知错误'), errors },
    cadencePlan: {
      planId: 'invalid', version: ENGINE_VERSION, algorithm: ALGORITHM, mode: 'shadow',
      asOf: asOfMs === null ? null : new Date(asOfMs).toISOString(), asOfMs,
      horizon: { slots: slots > 0 ? slots : 0, slotDays: finiteNumber(isObject(input) ? input.slotDays : undefined) ?? 1 },
      capacitySource: isObject(input) ? String(input.capacitySource || 'unspecified-input') : 'unspecified-input',
      assumptions: isObject(input) && Array.isArray(input.assumptions) ? input.assumptions : [],
      policyVersion: '-',
    },
    cycleSlots: [], quotas: [], releaseOrders: [], backlog: [], exceptions, trace: [],
    metrics: emptyMetrics(), validation: { valid: false, errors, warnings },
  };
}

/* ================================================================== *
 * 核心计划器
 * ================================================================== */

export function planCadence(input) {
  const { errors, warnings, cfg } = normalizeInput(input);
  if (errors.length > 0) return invalidPlan(input, errors, warnings);

  const T = cfg.horizon;
  const asOfMs = cfg.asOfMs;
  const slotStarts = [];
  const slotEnds = [];
  for (let t = 0; t < T; t += 1) {
    const start = asOfMs + t * cfg.slotDays * DAY_MS;
    const end = start + cfg.slotDays * DAY_MS;
    slotStarts.push(start);
    slotEnds.push(end);
  }
  const slotStartIso = (t) => new Date(slotStarts[t]).toISOString();
  const slotEndIso = (t) => new Date(slotEnds[t]).toISOString();

  /* ---------------- 1) ATP 与槽容量 ---------------- */
  const atpBySku = new Map();
  const maxGoodBySku = new Map();
  for (const sku of cfg.skus) {
    const atp = sku.capacityBySlot.map((v) => Math.max(0, Math.floor(v)));
    const maxGood = atp.map((v) => maxGoodForInput(v, sku.yieldRate));
    atpBySku.set(sku.key, atp);
    maxGoodBySku.set(sku.key, maxGood);
  }

  /* ---------------- 2) 配额行（SKU × 品类周期 × 渠道） ---------------- */
  const quotaRows = [];
  const quotaByKey = new Map();
  const quotaKeyOf = (categoryId, skuKey, channel, periodIndex) => categoryId + '|' + skuKey + '|' + channel + '|' + periodIndex;
  const categoryPeriodOfSlot = (sku, slotIndex) => Math.floor(slotIndex / cfg.categoriesById.get(sku.categoryId).periodSlots);
  for (const category of cfg.categories) {
    const categorySkus = cfg.skus.filter((s) => s.categoryId === category.categoryId);
    if (!categorySkus.length) continue;
    const P = category.periodSlots;
    const periodCount = Math.ceil(T / P);
    for (const sku of categorySkus) {
      const maxGood = maxGoodBySku.get(sku.key);
      for (let p = 0; p < periodCount; p += 1) {
        const periodSlots = [];
        for (let t = p * P; t < Math.min((p + 1) * P, T); t += 1) periodSlots.push(t);
        const baseLimitQty = sum(periodSlots.map((t) => maxGood[t]));
        const weights = category.channels.map((ch) => (cfg.policy.quotaRule === 'weighted' ? category.weights[ch] ?? 1 : 1));
        const shares = allocateIntegerQuota(baseLimitQty, weights);
        const n = periodSlots.length;
        const carryLimit = cfg.policy.allowCarryover ? Math.min(MAX_CARRYOVER_PERIODS, category.carryoverMax, cfg.policy.carryoverMax ?? MAX_CARRYOVER_PERIODS) : 0;
        category.channels.forEach((channel, cIndex) => {
          const rowBaseLimit = shares.values[cIndex];
          const baseTokens = periodSlots.map((_, j) => Math.floor((rowBaseLimit * (j + 1)) / n) - Math.floor((rowBaseLimit * j) / n));
          const periodId = 'P:' + category.categoryId + ':p' + (p + 1);
          const row = {
            quotaId: 'quota-' + category.categoryId + '-p' + (p + 1) + '-' + sku.key + '-' + channel,
            key: quotaKeyOf(category.categoryId, sku.key, channel, p),
            categoryId: category.categoryId, productId: sku.productId, specId: sku.specId, skuKey: sku.key,
            channel, channelOrder: cIndex, periodIndex: p, periodId, periodSlots,
            periodStartSlot: periodSlots[0], periodEndSlot: periodSlots[n - 1], periodCount,
            baseLimitQty: rowBaseLimit,
            weight: weights[cIndex], weightShare: shares.weightSum > 0 ? weights[cIndex] / shares.weightSum : null,
            rule: cfg.policy.quotaRule, fallbackEqual: shares.fallbackEqual, minOneGranted: shares.minOneGranted[cIndex] === true,
            carryLimit,
            baseTokenAllowedBySlot: new Array(T).fill(0),
            carryAddBySlot: new Array(T).fill(0),
            tokenUsedBySlot: new Array(T).fill(0),
            carrySources: [],
            carryInQty: 0, carryOutQty: 0, carryExpiredQty: 0, carryUsedQty: 0,
            hardUsedQty: 0, softUsedQty: 0, baseUsedQty: 0, usedQty: 0,
            baseUsedAfterPass1: 0, baseUnusedForCarry: 0, overflowQty: 0,
          };
          periodSlots.forEach((t, j) => { row.baseTokenAllowedBySlot[t] = baseTokens[j]; });
          quotaRows.push(row);
          quotaByKey.set(row.key, row);
        });
      }
    }
  }

  const slotBatchGood = new Map();
  for (const sku of cfg.skus) slotBatchGood.set(sku.key, new Array(T).fill(0));
  const allocations = [];

  const quotaRowFor = (demand, slotIndex) => {
    const sku = cfg.skuByKey.get(demand.skuKey);
    if (!sku) return null;
    const category = cfg.categoriesById.get(sku.categoryId);
    const periodIndex = Math.floor(slotIndex / category.periodSlots);
    return quotaByKey.get(quotaKeyOf(category.categoryId, sku.key, demand.channel, periodIndex)) || null;
  };
  const commitChunk = (demand, slotIndex, qty, rule, carry = false) => {
    const sku = cfg.skuByKey.get(demand.skuKey);
    const row = quotaRowFor(demand, slotIndex);
    const alloc = {
      demandId: demand.demandId, skuKey: sku.key, slotIndex, origSlotIndex: slotIndex, qty,
      committed: demand.committed, flexible: demand.flexible, channel: demand.channel, buyerKey: demand.buyerKey,
      quotaKey: row ? row.key : '', quotaPeriodIndex: row ? row.periodIndex : -1,
      rule, carry: Boolean(carry), movedByBatch: false, seq: allocations.length,
    };
    allocations.push(alloc);
    slotBatchGood.get(sku.key)[slotIndex] += qty;
    if (row) {
      row.tokenUsedBySlot[slotIndex] += qty;
      row.usedQty += qty;
      row.baseUsedQty += qty;
      if (demand.committed) row.hardUsedQty += qty;
      else row.softUsedQty += qty;
      if (carry) row.carryUsedQty += qty;
    }
    demand.fulfilledQty += qty;
    demand.remainingQty -= qty;
    return alloc;
  };
  const loadRatioAt = (sku, slotIndex) => {
    const cap = atpBySku.get(sku.key)[slotIndex];
    if (cap <= 0) return Infinity;
    const good = slotBatchGood.get(sku.key)[slotIndex];
    return inputForGood(good, sku.yieldRate) / cap;
  };
  const capacitySlackGood = (sku, slots) => {
    const maxGood = maxGoodBySku.get(sku.key);
    const current = slotBatchGood.get(sku.key);
    let slack = 0;
    for (const t of slots) slack += Math.max(0, maxGood[t] - current[t]);
    return slack;
  };
  const eligibleSlotsFor = (demand, includeFrozen) => {
    if (demand.windowInvalid) return [];
    const out = [];
    const start = demand.committed ? demand.winStart : Math.max(demand.winStart, includeFrozen ? 0 : cfg.policy.freezeSlots);
    for (let t = Math.max(0, start); t <= Math.min(T - 1, demand.winEnd); t += 1) out.push(t);
    return out;
  };
  const computeReasonAfterShortfall = (demand) => {
    if (demand.committed) return 'capacity';
    const slots = eligibleSlotsFor(demand, false);
    const sku = cfg.skuByKey.get(demand.skuKey);
    if (!slots.length) {
      return eligibleSlotsFor(demand, true).length > 0 ? 'freeze' : 'no-feasible-slot';
    }
    const slack = capacitySlackGood(sku, slots);
    return slack < demand.remainingQty ? 'capacity' : 'quota';
  };

  /* ---------------- 3) 排序：硬承诺 > 政策优先级 > 到期风险 > 稳定 ID ---------------- */
  const sortDemands = (list) => list.slice().sort((a, b) => {
    if (a.committed !== b.committed) return a.committed ? -1 : 1;
    if (b.priority !== a.priority) return b.priority - a.priority;
    if (b.tierRank !== a.tierRank) return b.tierRank - a.tierRank;
    if (a.targetIndex !== b.targetIndex) return a.targetIndex - b.targetIndex;
    if (a.winEnd !== b.winEnd) return a.winEnd - b.winEnd;
    if (a.demandId !== b.demandId) return a.demandId < b.demandId ? -1 : 1;
    return a.seq - b.seq;
  });
  const hardDemands = sortDemands(cfg.demands.filter((d) => d.committed));
  const softDemands = sortDemands(cfg.demands.filter((d) => !d.committed));

  /* ---------------- 4) 硬承诺：最早可行槽；不被配额令牌 / 软预测挤占 ---------------- */
  for (const demand of hardDemands) {
    if (demand.blockedReason) {
      demand.reason = demand.blockedReason;
      continue;
    }
    const sku = cfg.skuByKey.get(demand.skuKey);
    const slots = eligibleSlotsFor(demand, true);
    if (!slots.length) {
      demand.reason = 'no-feasible-slot';
      continue;
    }
    const maxGood = maxGoodBySku.get(sku.key);
    const batch = slotBatchGood.get(sku.key);
    for (const t of slots) {
      if (demand.remainingQty <= 0) break;
      const take = Math.min(demand.remainingQty, Math.max(0, maxGood[t] - batch[t]));
      if (take > 0) commitChunk(demand, t, take, 'hard-commit-earliest', false);
    }
    if (demand.remainingQty > 0) demand.reason = 'capacity';
  }

  /* ---------------- 5) 软需求 Pass 1：仅用基础配额令牌；低负载可行槽 ---------------- */
  const trySoftAllocate = (demand, useCarry) => {
    const sku = cfg.skuByKey.get(demand.skuKey);
    const maxGood = maxGoodBySku.get(sku.key);
    const batch = slotBatchGood.get(sku.key);
    const slots = eligibleSlotsFor(demand, false);
    if (!slots.length) return false;
    let guard = 0;
    while (demand.remainingQty > 0 && guard < T + 2) {
      guard += 1;
      const candidates = [];
      for (const t of slots) {
        const capAdd = Math.max(0, maxGood[t] - batch[t]);
        if (capAdd <= 0) continue;
        const row = quotaRowFor(demand, t);
        let tokenRoom = Infinity;
        if (row) {
          const allowed = row.baseTokenAllowedBySlot[t] + (useCarry ? row.carryAddBySlot[t] : 0);
          tokenRoom = allowed - row.tokenUsedBySlot[t];
        }
        if (tokenRoom <= 0) continue;
        const allocatable = Math.min(demand.remainingQty, capAdd, tokenRoom);
        if (allocatable > 0) candidates.push({ t, allocatable, ratio: loadRatioAt(sku, t) });
      }
      if (!candidates.length) break;
      candidates.sort((a, b) => {
        if (Math.abs(a.ratio - b.ratio) > 1e-12) return a.ratio - b.ratio;
        return a.t - b.t;
      });
      const picked = candidates[0];
      commitChunk(demand, picked.t, picked.allocatable, useCarry ? 'soft-carryover' : 'soft-load-balance', useCarry);
    }
    return true;
  };

  for (const demand of softDemands) {
    if (demand.blockedReason) {
      demand.reason = demand.blockedReason;
      continue;
    }
    if (demand.windowInvalid) {
      demand.reason = 'no-feasible-slot';
      continue;
    }
    if (eligibleSlotsFor(demand, true).length === 0) {
      demand.reason = 'no-feasible-slot';
      continue;
    }
    if (eligibleSlotsFor(demand, false).length === 0) {
      demand.reason = 'freeze';
      continue;
    }
    trySoftAllocate(demand, false);
    if (demand.remainingQty > 0) demand.reason = computeReasonAfterShortfall(demand);
  }

  /* ---------------- 6) 结转：未用基础配额最多向后续 3 个周期、摊到槽 ---------------- */
  for (const row of quotaRows) {
    row.baseUsedAfterPass1 = row.baseUsedQty;
    const baseUnused = Math.max(0, row.baseLimitQty - row.baseUsedQty);
    row.baseUnusedForCarry = baseUnused;
    if (!(baseUnused > 0) || row.carryLimit <= 0) {
      row.carryExpiredQty = baseUnused;
      continue;
    }
    const P = cfg.categoriesById.get(row.categoryId).periodSlots;
    const lastPeriod = row.periodCount - 1;
    const fromPeriod = row.periodIndex + 1;
    const toPeriod = Math.min(lastPeriod, row.periodIndex + row.carryLimit);
    const targetSlots = [];
    for (let p2 = fromPeriod; p2 <= toPeriod; p2 += 1) {
      for (let t = p2 * P; t < Math.min((p2 + 1) * P, T); t += 1) targetSlots.push(t);
    }
    if (!targetSlots.length) {
      row.carryExpiredQty = baseUnused;
      continue;
    }
    const amounts = distributeEqual(baseUnused, targetSlots.length);
    const perTargetRow = new Map();
    targetSlots.forEach((t, idx) => {
      const amount = amounts[idx];
      if (amount <= 0) return;
      const p2 = Math.floor(t / P);
      const target = quotaByKey.get(quotaKeyOf(row.categoryId, row.skuKey, row.channel, p2));
      if (!target) return;
      target.carryAddBySlot[t] += amount;
      target.carryInQty += amount;
      row.carryOutQty += amount;
      if (!perTargetRow.has(target)) perTargetRow.set(target, { amount: 0, slots: [], slotAdds: [] });
      const entry = perTargetRow.get(target);
      entry.amount += amount;
      entry.slots.push(t);
      entry.slotAdds.push({ slotIndex: t, amount });
    });
    for (const [target, info] of perTargetRow.entries()) {
      target.carrySources.push({
        sourceQuotaId: row.quotaId, sourcePeriodIndex: row.periodIndex, sourcePeriodId: row.periodId,
        amount: info.amount, slotIndexes: info.slots, slotAdds: info.slotAdds.map((x) => ({ ...x })),
      });
    }
    row.carryExpiredQty = baseUnused - row.carryOutQty;
  }

  /* ---------------- 7) 软需求 Pass 2：仅用结转令牌补足 quota 缺口 ---------------- */
  for (const demand of softDemands) {
    if (demand.blockedReason || demand.remainingQty <= 0) continue;
    if (demand.reason !== 'quota') continue;
    trySoftAllocate(demand, true);
    if (demand.remainingQty > 0) demand.reason = computeReasonAfterShortfall(demand);
    else demand.reason = '';
  }

  /* ---------------- 8) 同 SKU 有界合批（按 SKU × 配额周期；仅可让渡软需求移动） ---------------- */
  const rebuildTokenUsage = () => {
    for (const row of quotaRows) row.tokenUsedBySlot.fill(0);
    for (const sku of cfg.skus) slotBatchGood.get(sku.key).fill(0);
    for (const alloc of allocations) {
      slotBatchGood.get(alloc.skuKey)[alloc.slotIndex] += alloc.qty;
      if (alloc.quotaKey) {
        const row = quotaByKey.get(alloc.quotaKey);
        if (row) row.tokenUsedBySlot[alloc.slotIndex] += alloc.qty;
      }
    }
  };
  const meanDemandBySku = new Map();
  for (const sku of cfg.skus) {
    const valid = cfg.demands.filter((d) => d.skuKey === sku.key && d.qtyGood > 0);
    meanDemandBySku.set(sku.key, valid.length ? sum(valid.map((d) => d.qtyGood)) / valid.length : 0);
  }
  const compareCosts = (a, b) => {
    for (let i = 0; i < a.length; i += 1) {
      if (Math.abs(a[i] - b[i]) > 1e-9) return a[i] - b[i];
    }
    return 0;
  };
  const BEAM_WIDTH = 24;
  const MAX_DEPTH = 8;
  const MAX_EVALS = 2500;
  for (const sku of cfg.skus) {
    const minBatch = sku.minBatchQty;
    if (minBatch <= 1) continue;
    const category = cfg.categoriesById.get(sku.categoryId);
    const P = category.periodSlots;
    const periodCount = Math.ceil(T / P);
    const maxGood = maxGoodBySku.get(sku.key);
    const refBatch = Math.max(minBatch, meanDemandBySku.get(sku.key) || 0);
    for (let p = 0; p < periodCount; p += 1) {
      const periodStart = p * P;
      const periodEnd = Math.min((p + 1) * P, T) - 1;
      const inPeriod = allocations.filter((a) => a.skuKey === sku.key && a.slotIndex >= periodStart && a.slotIndex <= periodEnd);
      if (!inPeriod.length) continue;
      const slotQtyNow = new Array(T).fill(0);
      for (const a of inPeriod) slotQtyNow[a.slotIndex] += a.qty;
      let hasLowSoftBatch = false;
      for (let t = periodStart; t <= periodEnd && !hasLowSoftBatch; t += 1) {
        const qty = slotQtyNow[t];
        if (qty <= 0 || qty >= minBatch) continue;
        if (inPeriod.some((a) => a.slotIndex === t && !a.committed)) hasLowSoftBatch = true;
      }
      if (!hasLowSoftBatch) continue;
      const pinned = inPeriod.filter((a) => a.committed || !a.flexible);
      const movableAll = inPeriod.filter((a) => !a.committed && a.flexible);
      if (!movableAll.length) continue;

      const pinnedQty = new Array(T).fill(0);
      const pinnedSoftQty = new Array(T).fill(0);
      const pinnedTokenByRowSlot = new Map();
      for (const a of pinned) {
        pinnedQty[a.slotIndex] += a.qty;
        if (!a.committed) pinnedSoftQty[a.slotIndex] += a.qty;
        if (!pinnedTokenByRowSlot.has(a.quotaKey)) pinnedTokenByRowSlot.set(a.quotaKey, new Array(T).fill(0));
        pinnedTokenByRowSlot.get(a.quotaKey)[a.slotIndex] += a.qty;
      }
      const rowTokenRoom = new Map();
      for (const rowKey of new Set(inPeriod.map((a) => a.quotaKey))) {
        const row = quotaByKey.get(rowKey);
        const pinnedRow = pinnedTokenByRowSlot.get(rowKey) || new Array(T).fill(0);
        const room = new Array(T).fill(Infinity);
        if (row) {
          for (let t = periodStart; t <= periodEnd; t += 1) {
            const allowed = row.baseTokenAllowedBySlot[t] + row.carryAddBySlot[t];
            room[t] = Math.max(0, allowed - pinnedRow[t]);
          }
        }
        rowTokenRoom.set(rowKey, room);
      }
      const movable = movableAll.map((alloc) => {
        const demand = cfg.demandById.get(alloc.demandId);
        const opts = [];
        for (let t = Math.max(periodStart, demand.winStart, cfg.policy.freezeSlots); t <= Math.min(periodEnd, demand.winEnd); t += 1) {
          if (Math.abs(t - alloc.origSlotIndex) <= cfg.policy.maxBatchLookahead) opts.push(t);
        }
        if (!opts.includes(alloc.origSlotIndex) && alloc.origSlotIndex >= periodStart && alloc.origSlotIndex <= periodEnd) {
          opts.push(alloc.origSlotIndex);
          opts.sort((a, b) => a - b);
        }
        return { alloc, demand, opts, qty: alloc.qty, quotaKey: alloc.quotaKey, orig: alloc.origSlotIndex, dueIndex: demand.targetIndex };
      });
      if (!movable.some((m) => m.opts.length > 1)) continue;
      const pinnedDelay = pinned.reduce((acc, a) => {
        const d = cfg.demandById.get(a.demandId);
        return acc + a.qty * Math.max(0, a.slotIndex - d.targetIndex);
      }, 0);
      const evaluate = (assign) => {
        const slotQty = pinnedQty.slice();
        const movableRowSlot = new Map();
        let delay = pinnedDelay;
        for (let i = 0; i < movable.length; i += 1) {
          const m = movable[i];
          const t = assign[i];
          slotQty[t] += m.qty;
          delay += m.qty * Math.max(0, t - m.dueIndex);
          if (!movableRowSlot.has(m.quotaKey)) movableRowSlot.set(m.quotaKey, new Array(T).fill(0));
          movableRowSlot.get(m.quotaKey)[t] += m.qty;
        }
        for (let t = periodStart; t <= periodEnd; t += 1) {
          if (slotQty[t] > maxGood[t]) return null;
        }
        for (const [rowKey, bySlot] of movableRowSlot.entries()) {
          const room = rowTokenRoom.get(rowKey);
          for (let t = periodStart; t <= periodEnd; t += 1) {
            if (bySlot[t] > (room[t] ?? 0) + EPS) return null;
          }
        }
        let unmetSoft = 0;
        let peak = 0;
        let closeness = 0;
        for (let t = periodStart; t <= periodEnd; t += 1) {
          const qty = slotQty[t];
          if (qty <= 0) continue;
          if (qty > peak) peak = qty;
          closeness += Math.abs(qty - refBatch);
          if (qty < minBatch) {
            let movableHere = 0;
            for (let i = 0; i < movable.length; i += 1) if (assign[i] === t) movableHere += movable[i].qty;
            unmetSoft += pinnedSoftQty[t] + movableHere;
          }
        }
        return [unmetSoft, delay, peak, round6(closeness)];
      };
      const initial = movable.map((m) => m.orig);
      let bestAssign = initial.slice();
      let bestCost = evaluate(bestAssign);
      if (!bestCost) bestCost = [Infinity, Infinity, Infinity, Infinity];
      let evaluations = 0;
      let frontier = [{ assign: initial.slice(), cost: bestCost, sig: initial.join(',') }];
      const visited = new Set([initial.join(',')]);
      for (let depth = 0; depth < MAX_DEPTH && evaluations < MAX_EVALS; depth += 1) {
        const candidates = [];
        for (const node of frontier) {
          for (let i = 0; i < movable.length; i += 1) {
            for (const t of movable[i].opts) {
              if (t === node.assign[i]) continue;
              const nextAssign = node.assign.slice();
              nextAssign[i] = t;
              const sig = nextAssign.join(',');
              if (visited.has(sig)) continue;
              visited.add(sig);
              const cost = evaluate(nextAssign);
              evaluations += 1;
              if (!cost) continue;
              const candidate = { assign: nextAssign, cost, sig };
              candidates.push(candidate);
              const cmp = compareCosts(cost, bestCost);
              if (cmp < 0 || (cmp === 0 && sig < bestAssign.join(','))) {
                bestCost = cost;
                bestAssign = nextAssign.slice();
              }
              if (evaluations >= MAX_EVALS) break;
            }
            if (evaluations >= MAX_EVALS) break;
          }
          if (evaluations >= MAX_EVALS) break;
        }
        if (!candidates.length) break;
        candidates.sort((a, b) => {
          const cmp = compareCosts(a.cost, b.cost);
          if (cmp !== 0) return cmp;
          return a.sig < b.sig ? -1 : (a.sig > b.sig ? 1 : 0);
        });
        frontier = candidates.slice(0, BEAM_WIDTH);
      }
      if (bestAssign.join(',') !== initial.join(',')) {
        movable.forEach((m, i) => {
          if (bestAssign[i] !== m.alloc.slotIndex) {
            m.alloc.slotIndex = bestAssign[i];
            m.alloc.movedByBatch = true;
          }
        });
        rebuildTokenUsage();
      }
    }
  }

  /* ---------------- 9) 最小批量收尾：不足的软需求回 backlog(min-batch)，硬承诺保留并注明 ---------------- */
  for (const demand of cfg.demands) {
    demand.preCleanupRemaining = demand.remainingQty;
    demand.preCleanupReason = demand.reason || (demand.remainingQty > 0 && !demand.blockedReason ? 'no-feasible-slot' : '');
  }
  const skuOrderIndex = new Map(cfg.skus.map((s, i) => [s.key, i]));
  const groups = new Map();
  for (const alloc of allocations) {
    const k = alloc.skuKey + '|' + alloc.slotIndex;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(alloc);
  }
  const removedAllocations = new Set();
  for (const [groupKey, group] of groups.entries()) {
    const skuKey = group[0].skuKey;
    const sku = cfg.skuByKey.get(skuKey);
    const slotIndex = group[0].slotIndex;
    const qty = sum(group.map((a) => a.qty));
    if (qty <= 0 || qty >= sku.minBatchQty) continue;
    const softOnes = group.filter((a) => !a.committed);
    if (!softOnes.length) continue;
    let removedQty = 0;
    for (const alloc of softOnes) {
      removedAllocations.add(alloc);
      const demand = cfg.demandById.get(alloc.demandId);
      demand.minBatchRemovedQty += alloc.qty;
      demand.remainingQty += alloc.qty;
      demand.fulfilledQty -= alloc.qty;
      removedQty += alloc.qty;
      const row = alloc.quotaKey ? quotaByKey.get(alloc.quotaKey) : null;
      if (row) {
        row.tokenUsedBySlot[alloc.slotIndex] -= alloc.qty;
        row.usedQty -= alloc.qty;
        row.baseUsedQty -= alloc.qty;
        row.softUsedQty -= alloc.qty;
        if (alloc.carry) row.carryUsedQty -= alloc.qty;
      }
      slotBatchGood.get(skuKey)[slotIndex] -= alloc.qty;
    }
    void groupKey;
    void removedQty;
  }
  const finalAllocations = allocations.filter((a) => !removedAllocations.has(a));

  /* ---------------- 10) 输出：releaseOrders / trace / backlog / exceptions / cycleSlots / quotas ---------------- */
  const exceptions = warnings.map((w) => ({ ...w }));
  const exceptionKeys = new Set(exceptions.map((e) => e.code + '|' + (e.refId || '') + '|' + e.message));
  const addException = (code, refId, message, severity = 'warning') => {
    const key = code + '|' + refId + '|' + message;
    if (exceptionKeys.has(key)) return;
    exceptionKeys.add(key);
    exceptions.push({ code, refId, message, severity });
  };

  const releaseGroups = new Map();
  for (const alloc of finalAllocations) {
    const k = alloc.skuKey + '|' + alloc.slotIndex;
    if (!releaseGroups.has(k)) releaseGroups.set(k, []);
    releaseGroups.get(k).push(alloc);
  }
  const releaseOrders = [];
  for (const group of releaseGroups.values()) {
    const skuKey = group[0].skuKey;
    const sku = cfg.skuByKey.get(skuKey);
    const slotIndex = group[0].slotIndex;
    const qty = sum(group.map((a) => a.qty));
    const sources = Array.from(new Set(group.map((a) => a.demandId))).sort();
    const origSlots = Array.from(new Set(group.map((a) => a.origSlotIndex))).sort((a, b) => a - b);
    const mergedSlots = origSlots.slice();
    const reasons = [];
    if (mergedSlots.length > 1) reasons.push('merged-adjacent-slots');
    if (qty < sku.minBatchQty) {
      reasons.push('committed-below-min-batch');
      const releaseIdPreview = 'rel-' + slotIdOf(slotIndex) + '-' + stableHash(skuKey);
      addException(
        'COMMITTED_BELOW_MIN_BATCH', releaseIdPreview,
        '槽 ' + (slotIndex + 1) + ' 的「' + sku.productId + '/' + (sku.specId || '-') + '」含硬承诺仅 ' + qty + '，低于最小批量 ' + sku.minBatchQty + '，不移动硬承诺、不丢需求，保留 planned 并豁免',
        'info',
      );
    }
    releaseOrders.push({
      releaseId: 'rel-' + slotIdOf(slotIndex) + '-' + stableHash(skuKey),
      slotId: slotIdOf(slotIndex), slotIndex, productId: sku.productId, specId: sku.specId, categoryId: sku.categoryId,
      qty, unit: sku.baseUnit, inputQty: inputForGood(qty, sku.yieldRate),
      sourceDemandIds: sources, sourceDemandCount: sources.length,
      origin: 'cadence-engine', batchCount: mergedSlots.length, mergedSlots, status: 'planned', reasons,
      minBatchQty: sku.minBatchQty, yieldRate: sku.yieldRate,
      taskCount: mergedSlots.length,
      _order: [slotIndex, skuOrderIndex.get(skuKey) ?? 0],
    });
  }
  releaseOrders.sort((a, b) => (a._order[0] - b._order[0]) || (a._order[1] - b._order[1]) || (a.releaseId < b.releaseId ? -1 : 1));
  for (const r of releaseOrders) delete r._order;

  const trace = finalAllocations.map((alloc) => {
    const demand = cfg.demandById.get(alloc.demandId);
    const sku = cfg.skuByKey.get(alloc.skuKey);
    let rule = alloc.rule;
    if (alloc.slotIndex !== alloc.origSlotIndex) rule = 'batch-merge';
    else if (alloc.carry) rule = 'soft-carryover';
    else if (alloc.committed) rule = 'hard-commit-earliest';
    return {
      demandId: demand.demandId, slotId: slotIdOf(alloc.slotIndex), slotIndex: alloc.slotIndex,
      productId: sku.productId, specId: sku.specId, skuKey: alloc.skuKey,
      qty: alloc.qty, unit: sku.baseUnit, committed: demand.committed, channel: demand.channel,
      buyerKey: demand.buyerKey, rule, allocationRule: alloc.rule, originalSlotIndex: alloc.origSlotIndex,
      delaySlots: Math.max(0, alloc.slotIndex - demand.targetIndex), quotaId: alloc.quotaKey || null,
      inputsUsed: {
        source: demand.source, sourceRef: demand.sourceRef,
        earliestSlot: demand.earliestRaw, dueSlot: demand.dueRaw, feasibleWindow: [demand.winStart, demand.winEnd],
        targetIndex: demand.targetIndex, carry: alloc.carry === true,
      },
      _order: [alloc.slotIndex, demand.seq, alloc.origSlotIndex, alloc.qty],
    };
  });
  trace.sort((a, b) => (a._order[0] - b._order[0]) || (a._order[1] - b._order[1]) || (a._order[2] - b._order[2]));
  for (const t of trace) delete t._order;

  /* 每个需求的最终槽位（用于 earliestFeasibleSlot 与 backlog 关联） */
  const firstFeasibleSlotFor = (demand, respectSoftFreeze) => {
    if (!demand.skuKey) return null;
    if (demand.windowInvalid) return null;
    const sku = cfg.skuByKey.get(demand.skuKey);
    const maxGood = maxGoodBySku.get(sku.key);
    const batch = slotBatchGood.get(sku.key);
    let start = Math.max(0, demand.winStart);
    if (!demand.committed && respectSoftFreeze) start = Math.max(start, cfg.policy.freezeSlots);
    const limit = Math.min(T - 1, Math.max(demand.winEnd, 0));
    for (let t = start; t <= limit; t += 1) {
      if (maxGood[t] - batch[t] > 0) return t;
    }
    if (demand.committed) {
      for (let t = Math.max(limit + 1, start); t < T; t += 1) {
        if (maxGood[t] - batch[t] > 0) return t;
      }
    }
    return null;
  };
  const makeBacklogRow = (demand, qty, reasonCode) => {
    const sku = demand.skuKey ? cfg.skuByKey.get(demand.skuKey) : null;
    let earliestFeasibleSlot = null;
    if (reasonCode !== 'budget' && reasonCode !== 'unit-mismatch' && reasonCode !== 'unknown-sku') {
      earliestFeasibleSlot = firstFeasibleSlotFor(demand, true);
    }
    const waitSlots = earliestFeasibleSlot !== null ? Math.max(0, earliestFeasibleSlot - demand.targetIndex) : null;
    return {
      demandId: demand.demandId, remainingQty: qty, reasonCode, committed: demand.committed,
      earliestFeasibleSlot,
      earliestFeasibleSlotId: earliestFeasibleSlot !== null ? slotIdOf(earliestFeasibleSlot) : null,
      waitSlots, slaRisk: demand.committed ? 'high' : 'normal',
      source: demand.source, sourceRef: demand.sourceRef, productId: demand.productId, specId: demand.specId,
      unit: demand.unit, channel: demand.channel, buyerKey: demand.buyerKey, tier: demand.tier,
      priority: demand.priority, reasonLabel: CADENCE_REASON_LABELS[reasonCode] || reasonCode,
    };
  };
  const backlog = [];
  for (const demand of cfg.demands) {
    const initialQty = demand.preCleanupRemaining || 0;
    const initialReason = demand.preCleanupReason || demand.reason || (demand.blockedReason || 'no-feasible-slot');
    if (initialQty > 0) backlog.push(makeBacklogRow(demand, initialQty, initialReason));
    if (demand.minBatchRemovedQty > 0) {
      backlog.push(makeBacklogRow(demand, demand.minBatchRemovedQty, 'min-batch'));
      addException(
        'MIN_BATCH_NOT_MET', demand.demandId,
        '需求 ' + demand.demandId + ' 的 ' + demand.minBatchRemovedQty + ' 单位在合批后仍不足最小批量，已回 backlog(min-batch)，未静默丢弃',
        'warning',
      );
    }
  }

  /* cycleSlots：由最终分配重建 */
  const cycleSlots = [];
  for (let t = 0; t < T; t += 1) {
    const loads = [];
    let capacityTotal = 0;
    let allocatedInputTotal = 0;
    let allocatedGoodTotal = 0;
    for (const sku of cfg.skus) {
      const capacity = atpBySku.get(sku.key)[t];
      const allocatedGood = slotBatchGood.get(sku.key)[t];
      const allocatedInput = inputForGood(allocatedGood, sku.yieldRate);
      const remainingInput = Math.max(0, capacity - allocatedInput);
      capacityTotal += capacity;
      allocatedInputTotal += allocatedInput;
      allocatedGoodTotal += allocatedGood;
      loads.push({
        productId: sku.productId, specId: sku.specId, skuKey: sku.key, unit: sku.baseUnit,
        capacity, allocatedGood, allocatedInput, remainingInput, yieldRate: sku.yieldRate,
        utilization: capacity > 0 ? round6(allocatedInput / capacity) : null,
      });
    }
    const frozen = t < cfg.policy.freezeSlots;
    cycleSlots.push({
      slotId: slotIdOf(t), index: t, label: '第 ' + (t + 1) + ' 槽',
      startAt: slotStartIso(t), endAt: slotEndIso(t), startMs: slotStarts[t], endMs: slotEnds[t],
      capacity: capacityTotal, allocated: allocatedInputTotal, allocatedGood: allocatedGoodTotal,
      remaining: Math.max(0, capacityTotal - allocatedInputTotal),
      utilization: capacityTotal > 0 ? round6(allocatedInputTotal / capacityTotal) : null,
      state: frozen ? 'locked' : 'open', frozen, loads,
    });
  }

  /* quotas 公开输出 + 硬承诺超额例外 */
  const publicQuotas = quotaRows.map((row) => {
    const limitQty = row.baseLimitQty + row.carryInQty;
    const usedQty = row.usedQty;
    const overflowQty = Math.max(0, usedQty - limitQty);
    row.overflowQty = overflowQty;
    if (overflowQty > 0) {
      addException(
        'HARD_COMMITMENT_OVER_QUOTA', row.quotaId,
        '渠道「' + row.channel + '」在 ' + row.periodId + ' 的硬承诺超出配额 ' + overflowQty + ' 单位，硬承诺不被软预测或配额挤出，已显式记超额',
        'warning',
      );
    }
    const slotTokens = row.periodSlots.map((t) => {
      const baseQty = row.baseTokenAllowedBySlot[t];
      const carryInQty = row.carryAddBySlot[t];
      const allowedQty = baseQty + carryInQty;
      const usedSlotQty = row.tokenUsedBySlot[t];
      return {
        slotId: slotIdOf(t), slotIndex: t, baseQty, carryInQty, allowedQty, usedQty: usedSlotQty,
        remainingQty: Math.max(0, allowedQty - usedSlotQty), overPaceQty: Math.max(0, usedSlotQty - allowedQty),
      };
    });
    let expiresAt = null;
    if (row.carryOutQty > 0) {
      let lastSlot = row.periodEndSlot;
      for (const source of row.carrySources || []) void source;
      for (const t of row.periodSlots) void t;
      // 结转到期 = 最后一次实际摊入槽的结束时间
      for (let p2 = row.periodIndex + 1; p2 <= Math.min(row.periodCount - 1, row.periodIndex + row.carryLimit); p2 += 1) {
        for (let t = p2 * cfg.categoriesById.get(row.categoryId).periodSlots; t < Math.min((p2 + 1) * cfg.categoriesById.get(row.categoryId).periodSlots, T); t += 1) {
          if (t > lastSlot) lastSlot = t;
        }
      }
      expiresAt = slotEndIso(lastSlot);
    } else expiresAt = slotEndIso(row.periodEndSlot);
    row.expiresAt = expiresAt;
    return {
      quotaId: row.quotaId, periodId: row.periodId, periodIndex: row.periodIndex,
      periodStartSlot: row.periodStartSlot, periodEndSlot: row.periodEndSlot,
      categoryId: row.categoryId, productId: row.productId, specId: row.specId, channel: row.channel,
      unit: cfg.skuByKey.get(row.skuKey).baseUnit,
      baseLimitQty: row.baseLimitQty, carryInQty: row.carryInQty, limitQty,
      usedQty, reservedQty: row.hardUsedQty, softUsedQty: row.softUsedQty, carryUsedQty: row.carryUsedQty,
      carryOutQty: row.carryOutQty, carryExpiredQty: row.carryExpiredQty, unusedQty: Math.max(0, limitQty - usedQty), overflowQty,
      slotTokens, carrySources: row.carrySources.map((s) => ({ ...s, slotIndexes: s.slotIndexes.slice(), slotAdds: (s.slotAdds || []).map((x) => ({ ...x })) })),
      expiresAt,
      basis: {
        rule: row.rule, weight: row.weight, weightShare: round6(row.weightShare),
        guaranteeMin1: row.minOneGranted, fallbackEqual: row.fallbackEqual,
        tokenFormula: 'floor(baseLimitQty * (j+1) / slots) - floor(baseLimitQty * j / slots)',
        carryoverLimitPeriods: row.carryLimit, carryoverSpread: 'equal-largest-remainder-across-following-slots',
      },
      _order: [row.periodIndex, row.categoryId, row.productId, row.specId, row.channelOrder],
    };
  });
  publicQuotas.sort((a, b) => {
    for (let i = 0; i < a._order.length; i += 1) {
      if (a._order[i] < b._order[i]) return -1;
      if (a._order[i] > b._order[i]) return 1;
    }
    return 0;
  });
  for (const q of publicQuotas) delete q._order;

  /* planId / policyVersion：仅由归一化输入决定 */
  const canonical = {
    asOfMs, horizon: T, slotDays: cfg.slotDays, capacitySource: cfg.capacitySource,
    categories: cfg.categories.map((c) => ({ categoryId: c.categoryId, periodSlots: c.periodSlots, carryoverMax: c.carryoverMax, channels: c.channels, weights: c.weights })),
    skus: cfg.skus.map((s) => ({
      productId: s.productId, specId: s.specId, categoryId: s.categoryId, baseUnit: s.baseUnit,
      capacityBySlot: s.capacityBySlot, minBatchQty: s.minBatchQty, yieldRate: s.yieldRate,
      onHandQty: s.onHandQty, safetyStockQty: s.safetyStockQty, unitConversions: s.unitConversions,
      industryBaseline: s.industryBaseline, explicitAtp: s.explicitAtp,
    })),
    demands: cfg.demands.map((d) => ({
      demandId: d.demandId, version: d.version, qtyRaw: d.qtyRaw, unit: d.unit, productId: d.productId, specId: d.specId,
      channel: d.channel, buyerKey: d.buyerKey, source: d.source, sourceRef: d.sourceRef, committed: d.committed,
      tier: d.tier, priority: d.priority, earliestRaw: d.earliestRaw, dueRaw: d.dueRaw,
      toleranceSlots: d.toleranceSlots, allowShift: d.allowShift, unitPriceCents: d.unitPriceCents,
      maxBudgetCents: d.maxBudgetCents, maxUnitPriceCents: d.maxUnitPriceCents, budgetScope: d.budgetScope,
    })),
    policy: cfg.policy,
  };
  const planId = 'cq1-' + stableHash(stableStringify(canonical));
  const policyVersion = 'cq1-policy-' + stableHash(stableStringify(cfg.policy));

  const cadencePlan = {
    planId, version: ENGINE_VERSION, algorithm: ALGORITHM, mode: 'shadow', asOf: new Date(asOfMs).toISOString(), asOfMs,
    horizon: { slots: T, slotDays: cfg.slotDays, from: slotStartIso(0), to: slotEndIso(T - 1) },
    capacitySource: cfg.capacitySource, policyVersion, policy: { ...cfg.policy },
    assumptions: cfg.assumptions.slice(),
    note: '影子计划：仅建议，不自动改订单、不扣款、不改计划或生产批次',
  };

  const plan = {
    ok: true,
    cadencePlan, cycleSlots, quotas: publicQuotas, releaseOrders, backlog, exceptions, trace,
    metrics: emptyMetrics(),
    metricNotes: {
      series: '周期波动的序列 = 每槽 planned 释放建议的好品数量合计（基本单位）；held/backlog/未分配不计入释放。',
      baseline: '平滑前基线 = 将同一批已计划释放量全部放入首槽（仅作算术对照，容量/交期可行性不适用）；平滑后 = 实际逐槽建议。',
      committedFillRate: '已计划满足的硬承诺数量 / 纳入可计量基本单位的硬承诺总量；单位不匹配 / 未知 SKU 的硬承诺另列异常，不混入分母。',
      fairness: 'Jain 公平指数按买家 buyerKey（缺失时退回渠道）的满足率 x=已计划满足量/请求量，J=(Σx)^2/(nΣx^2)；n<2 → null。',
      belowBaselineRatio: '仅统计 industryBaseline.calibrated=true 且单位一致的 SKU 的 planned 释放批量；商品级观察值，不是违规判定或 MOQ。',
      delay: '延迟槽数 = max(0, 实际槽索引 - (dueSlot 优先，其次 earliestSlot，否则 0))；按 trace 中已计划数量加权。无已计划释放 → null。',
      peakToCapacity: '每槽对每个 SKU 的投入量 / 净可用投入容量求和后取最大（无量纲）；无释放或无容量 → null。',
    },
  };
  plan.metrics = computeCadenceMetrics(plan, input);
  return plan;
}

/* ================================================================== *
 * 指标：从输出 + 输入复算（无闭包、可独立调用）
 * ================================================================== */

export function computeCadenceMetrics(plan, input) {
  const metrics = emptyMetrics();
  if (!plan || !Array.isArray(plan.releaseOrders) || !Array.isArray(plan.cycleSlots)) return metrics;
  const T = plan.cycleSlots.length;
  const slotIndexBySlotId = new Map();
  plan.cycleSlots.forEach((slot, i) => {
    const idx = Number.isInteger(slot.index) ? slot.index : i;
    slotIndexBySlotId.set(slot.slotId, idx);
  });
  const releaseIndex = (row) => (Number.isInteger(row.slotIndex) ? row.slotIndex : slotIndexBySlotId.get(row.slotId));
  const planned = plan.releaseOrders.filter((r) => r && r.status === 'planned' && Number(r.qty) > 0);
  const series = new Array(T).fill(0);
  let releaseQty = 0;
  for (const r of planned) {
    const idx = releaseIndex(r);
    if (!Number.isInteger(idx) || idx < 0 || idx >= T) continue;
    series[idx] += Number(r.qty) || 0;
    releaseQty += Number(r.qty) || 0;
  }
  metrics.series = series;
  metrics.releaseQty = releaseQty;
  metrics.releaseCount = planned.length;
  const mean = T > 0 ? releaseQty / T : 0;
  if (T > 0 && mean > 0) {
    const variance = sum(series.map((v) => (v - mean) * (v - mean))) / T;
    metrics.periodCV = round6(Math.sqrt(variance) / mean);
    metrics.peakToMean = round6(Math.max(...series) / mean);
  }

  /* peakToCapacity：用 trace（每 SKU×槽好品量）与 cycleSlots.loads 的投入容量、良率 */
  const demandQuantities = new Map();
  const trace = Array.isArray(plan.trace) ? plan.trace : [];
  const skuBySlotQty = new Map();
  for (const entry of trace) {
    if (!entry || !(Number(entry.qty) > 0)) continue;
    const idx = Number.isInteger(entry.slotIndex) ? entry.slotIndex : slotIndexBySlotId.get(entry.slotId);
    if (!Number.isInteger(idx)) continue;
    const productId = entry.productId || '';
    const specId = entry.specId || '';
    let key = entry.skuKey || '';
    if (!key) {
      for (const slot of plan.cycleSlots) {
        const loads = Array.isArray(slot.loads) ? slot.loads : [];
        const found = loads.find((l) => (l.skuKey && entry.skuKey === l.skuKey) || (l.productId === productId && (l.specId ?? '') === specId));
        if (found) { key = found.skuKey || (found.productId + '::' + (found.specId || '')); break; }
      }
    }
    if (!key) continue;
    if (!skuBySlotQty.has(key)) skuBySlotQty.set(key, new Array(T).fill(0));
    skuBySlotQty.get(key)[idx] += Number(entry.qty);
    const demandId = entry.demandId;
    if (demandId) demandQuantities.set(demandId, (demandQuantities.get(demandId) || 0) + Number(entry.qty));
  }
  let peakUtil = null;
  let anyCapacity = false;
  const loadIndex = new Map();
  for (const slot of plan.cycleSlots) {
    const loads = Array.isArray(slot.loads) ? slot.loads : [];
    for (const load of loads) {
      if (!load) continue;
      const key = load.skuKey || ((load.productId || '') + '::' + (load.specId || ''));
      if (!loadIndex.has(key)) loadIndex.set(key, new Map());
      loadIndex.get(key).set(Number.isInteger(slot.index) ? slot.index : plan.cycleSlots.indexOf(slot), load);
      if ((Number(load.capacity) || 0) > 0) anyCapacity = true;
    }
  }
  if (releaseQty > 0 && anyCapacity) {
    for (let t = 0; t < T; t += 1) {
      let util = 0;
      let usedCapacity = false;
      for (const [key, qtyBySlot] of skuBySlotQty.entries()) {
        const good = qtyBySlot[t] || 0;
        if (good <= 0) continue;
        const load = loadIndex.get(key)?.get(t);
        if (!load || !(Number(load.capacity) > 0)) { util = Infinity; usedCapacity = true; break; }
        const rate = Number(load.yieldRate) > 0 ? Number(load.yieldRate) : 1;
        util += inputForGood(good, rate) / Number(load.capacity);
        usedCapacity = true;
      }
      if (usedCapacity) peakUtil = peakUtil === null ? util : Math.max(peakUtil, util);
    }
    metrics.peakToCapacity = peakUtil === null || !Number.isFinite(peakUtil) ? null : round6(peakUtil);
  }
  const slotUtils = plan.cycleSlots.map((s) => (Number.isFinite(Number(s.utilization)) ? Number(s.utilization) : null)).filter((v) => v !== null);
  metrics.avgSlotUtilization = slotUtils.length ? round6(sum(slotUtils) / slotUtils.length) : null;

  /* backlog / 需求分母 / 公平 / 延迟 */
  const backlogRows = Array.isArray(plan.backlog) ? plan.backlog : [];
  metrics.backlogQty = sum(backlogRows.map((b) => Number(b.remainingQty) || 0));
  const committedBacklog = sum(backlogRows.filter((b) => b.committed === true).map((b) => Number(b.remainingQty) || 0));
  metrics.committedBacklogQty = committedBacklog;
  metrics.softBacklogQty = Math.max(0, metrics.backlogQty - committedBacklog);

  let committedTotal = 0;
  let committedFulfilled = 0;
  let measuredCommittedCount = 0;
  let unquantifiedCommittedCount = 0;
  const fairness = new Map();
  if (input && typeof input === 'object') {
    const { errors, cfg } = normalizeInput(input);
    if (!errors.length) {
      for (const d of cfg.demands) {
        const fulfilled = demandQuantities.get(d.demandId) || 0;
        if (d.committed) {
          if (d.skuKey && d.unitValid) {
            committedTotal += d.qtyGood;
            committedFulfilled += fulfilled;
            measuredCommittedCount += 1;
          } else unquantifiedCommittedCount += 1;
        }
        const group = d.buyerKey || d.channel || 'unknown';
        if (!fairness.has(group)) fairness.set(group, { requested: 0, fulfilled: 0 });
        const entry = fairness.get(group);
        if (d.skuKey && d.unitValid && d.qtyGood > 0) {
          entry.requested += d.qtyGood;
          entry.fulfilled += fulfilled;
        }
      }
    }
  }
  metrics.committedFulfilled = committedFulfilled;
  metrics.committedTotal = committedTotal;
  metrics.committedFillRate = committedTotal > 0 ? round6(committedFulfilled / committedTotal) : null;
  metrics.measuredCommittedCount = measuredCommittedCount;
  metrics.unquantifiedCommittedCount = unquantifiedCommittedCount;

  let delayWeighted = 0;
  let delayQty = 0;
  let maxDelay = null;
  for (const entry of trace) {
    if (!entry || !(Number(entry.qty) > 0)) continue;
    const qty = Number(entry.qty);
    let delay = Number(entry.delaySlots);
    if (!Number.isFinite(delay)) {
      const d = input && typeof input === 'object' && Array.isArray(input.demands) ? input.demands.find((x) => x && x.demandId === entry.demandId) : null;
      if (!d) continue;
      const target = parseSlotRef(d.dueSlot ?? d.dueSlotId) ?? parseSlotRef(d.earliestSlot ?? d.earliestSlotId) ?? 0;
      const idx = Number.isInteger(entry.slotIndex) ? entry.slotIndex : slotIndexBySlotId.get(entry.slotId);
      if (!Number.isInteger(idx)) continue;
      delay = Math.max(0, idx - target);
    }
    delay = Math.max(0, delay);
    delayWeighted += qty * delay;
    delayQty += qty;
    maxDelay = maxDelay === null ? delay : Math.max(maxDelay, delay);
  }
  if (delayQty > 0) {
    metrics.avgDelaySlots = round6(delayWeighted / delayQty);
    metrics.maxDelaySlots = maxDelay;
  }

  if (releaseQty > 0) {
    const mergedQty = sum(planned.filter((r) => Array.isArray(r.sourceDemandIds) && r.sourceDemandIds.length >= 2).map((r) => Number(r.qty) || 0));
    metrics.mergeRate = round6(mergedQty / releaseQty);
    metrics.mergedQty = mergedQty;
    metrics.mergedReleaseCount = planned.filter((r) => Array.isArray(r.sourceDemandIds) && r.sourceDemandIds.length >= 2).length;
    metrics.mergeOrderRate = round6(metrics.mergedReleaseCount / planned.length);
  }

  /* belowBaselineRatio：只对校准且单位一致的 SKU */
  const baselineInfo = new Map();
  if (input && Array.isArray(input.skus)) {
    for (const sku of input.skus) {
      if (!isObject(sku)) continue;
      const key = String(sku.productId ?? '') + '::' + String(sku.specId ?? '');
      const ib = sku.industryBaseline;
      let info = null;
      if (isObject(ib) && ib.calibrated === true) {
        const qty = finiteNumber(ib.baselineBatchQty ?? ib.qty ?? ib.medianBatchQty);
        const unit = String(ib.unit ?? ib.orderUnit ?? sku.baseUnit ?? '');
        if (qty !== null && qty > 0 && unit === String(sku.baseUnit ?? '')) info = { qty, unit };
      }
      baselineInfo.set(key, info);
    }
  }
  let calibratedQty = 0;
  let belowQty = 0;
  for (const r of planned) {
    const key = String(r.productId ?? '') + '::' + String(r.specId ?? '');
    const info = baselineInfo.get(key);
    if (!info || info.unit !== String(r.unit ?? info.unit)) continue;
    const qty = Number(r.qty) || 0;
    calibratedQty += qty;
    if (qty < info.qty) belowQty += qty;
  }
  metrics.belowBaselineRatio = calibratedQty > 0 ? round6(belowQty / calibratedQty) : null;
  metrics.calibratedReleaseQty = calibratedQty;

  /* Jain 公平指数：按 buyerKey（缺失时渠道）满足率 */
  if (fairness.size >= 2) {
    const xs = [];
    let valid = true;
    for (const entry of fairness.values()) {
      if (!(entry.requested > 0)) { valid = false; break; }
      xs.push(entry.fulfilled / entry.requested);
    }
    if (valid) {
      const sumX = sum(xs);
      const sumSq = sum(xs.map((x) => x * x));
      if (sumSq > 0) metrics.jainFairness = round6((sumX * sumX) / (xs.length * sumSq));
      metrics.jainGroupCount = xs.length;
      metrics.jainMinFill = round6(Math.min(...xs));
      metrics.jainMaxFill = round6(Math.max(...xs));
    }
  }

  /* 平滑前 vs 平滑后（同一批 planned 释放量全部塞首槽） */
  if (T > 0 && releaseQty > 0) {
    const baselineSeries = new Array(T).fill(0);
    baselineSeries[0] = releaseQty;
    const baseMean = releaseQty / T;
    const baseVar = sum(baselineSeries.map((v) => (v - baseMean) * (v - baseMean))) / T;
    const baseCV = round6(Math.sqrt(baseVar) / baseMean);
    const baseP2M = round6(releaseQty / baseMean);
    let baselinePeakCap = 0;
    let baselineCapValid = true;
    for (const [key, qtyBySlot] of skuBySlotQty.entries()) {
      const totalSku = sum(qtyBySlot);
      if (totalSku <= 0) continue;
      const load0 = loadIndex.get(key)?.get(0);
      if (!load0 || !(Number(load0.capacity) > 0)) { baselineCapValid = false; break; }
      const rate = Number(load0.yieldRate) > 0 ? Number(load0.yieldRate) : 1;
      baselinePeakCap += inputForGood(totalSku, rate) / Number(load0.capacity);
    }
    const baselinePeakCapRounded = baselineCapValid ? round6(baselinePeakCap) : null;
    metrics.baselinePeakToMean = baseP2M;
    metrics.baselinePeriodCV = baseCV;
    metrics.baselinePeakToCapacity = baselinePeakCapRounded;
    metrics.baselineComparison = {
      method: 'all-planned-qty-in-first-slot',
      baseline: { series: baselineSeries, periodCV: baseCV, peakToMean: baseP2M, peakToCapacity: baselinePeakCapRounded, peakQty: releaseQty },
      cadence: { series: series.slice(), periodCV: metrics.periodCV, peakToMean: metrics.peakToMean, peakToCapacity: metrics.peakToCapacity, peakQty: Math.max(...series) },
      improvement: {
        peakToMeanDeltaPct: metrics.peakToMean !== null && baseP2M > 0 ? round6(((baseP2M - metrics.peakToMean) / baseP2M) * 100) : null,
        peakToMeanAbsolute: metrics.peakToMean !== null ? round6(baseP2M - metrics.peakToMean) : null,
        periodCVDropPct: metrics.periodCV !== null && baseCV > 0 ? round6(((baseCV - metrics.periodCV) / baseCV) * 100) : null,
        periodCVDropAbsolute: metrics.periodCV !== null ? round6(baseCV - metrics.periodCV) : null,
        peakQtyDeltaPct: baseP2M > 0 && metrics.peakToMean !== null ? round6(((baseP2M - metrics.peakToMean) / baseP2M) * 100) : null,
      },
      caveat: '仅同批已计划释放量的算术重排对照（全塞首槽），不代表真实业务收益；容量/交期可行性不适用于基线。',
    };
  }
  return metrics;
}

export default {
  ALGORITHM, ENGINE_VERSION, MAX_HORIZON_SLOTS, MAX_LOOKAHEAD, MAX_CARRYOVER_PERIODS,
  CADENCE_REASON_LABELS, planCadence, validateCadenceInput, computeCadenceMetrics, stableHash,
};
