/**
 * 定期购 · 生产建议量模型（P4）
 * ------------------------------------------------------------------
 * 链路最后一环：**需求预测 → 生产建议量**。
 *   rawNeed          = forecast + safety − onHand − wip          （毛需求）
 *   adjustedForYield = rawNeed / yieldRate                      （按良品率还原投产量）
 *   roundedToBatch   = ceil(adjustedForYield / minBatch) × minBatch（宁多勿少）
 *   suggestedQty     = min(roundedToBatch, capacityCap)         （产能截断，显式报缺口）
 *   shortfall        = roundedToBatch − suggestedQty
 *
 * 硬约束（docs/19 §十五）：
 *   ① `yieldRate` 必须在 (0, 1]，0 会除零、>1 是无效值 → 直接报错；
 *   ② 取整**向上**（缺货损失 > 库存成本）；
 *   ③ 产能截断**必须**返回 `shortfall`，绝不静默少给；
 *   ④ 只给建议，**绝不自动生成生产批次**（生产端是「静息态 + 人工触发」）。
 *
 * 纯函数、零依赖：文件内不访问 window / document / localStorage，不取当前时间。
 */

/** 生产参数的保守默认（未填写时使用，并标 defaulted） */
export const DEFAULT_PRODUCTION = {
  yieldRate: 1,
  minBatchQty: 1,
  capacityCapPerPeriod: null,
  leadTimeDays: null,
};

/** 服务水平 → z 值（安全库存 = z × σ） */
export const SERVICE_LEVELS = {
  '0.90': 1.28,
  '0.95': 1.65,
  '0.99': 2.33,
};

/** 默认服务水平 90% */
export const DEFAULT_SERVICE_LEVEL = 0.9;

/** 安全库存退回旧口径时的比例与下限（与 linkage.js 的方案 A 保持一致） */
export const FALLBACK_SAFETY_RATIO = 0.3;
export const FALLBACK_SAFETY_MIN = 10;

/** 服务水平 → z（四舍五入到两位档位；未知档位取最近的已知档） */
export function zOf(serviceLevel = DEFAULT_SERVICE_LEVEL) {
  const level = Number(serviceLevel);
  const keys = Object.keys(SERVICE_LEVELS);
  if (SERVICE_LEVELS[String(level)]) return SERVICE_LEVELS[String(level)];
  // 就近匹配
  let best = keys[0];
  let bestDiff = Infinity;
  for (const key of keys) {
    const diff = Math.abs(Number(key) - level);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = key;
    }
  }
  return SERVICE_LEVELS[best];
}

const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const toInt = (value) => (isFiniteNumber(Number(value)) ? Math.round(Number(value)) : 0);
const toNonNeg = (value) => Math.max(0, toInt(value));

/**
 * 归一化生产参数（商品级 → 规格级浅合并），未填字段走保守默认并标 defaulted。
 * @param {object} product 商品（含 production）
 * @param {string} [specId] 规格 id（该规格可覆盖商品级）
 * @returns {{ yieldRate:number, minBatchQty:number, capacityCapPerPeriod:number|null,
 *             leadTimeDays:number|null, defaulted:boolean, fields:string[] }}
 */
export function normalizeProductionParams(product, specId) {
  const item = product || {};
  const base = item.production && typeof item.production === 'object' ? item.production : {};
  const specs = Array.isArray(item.specs) ? item.specs : [];
  const spec = specId ? specs.find((entry) => entry && entry.id === specId) : null;
  const override = spec && spec.production && typeof spec.production === 'object' ? spec.production : {};
  const merged = { ...base, ...override };

  const fields = [];
  let yieldRate = Number(merged.yieldRate);
  if (!isFiniteNumber(yieldRate) || yieldRate <= 0 || yieldRate > 1) {
    yieldRate = DEFAULT_PRODUCTION.yieldRate;
    fields.push('yieldRate');
  }
  let minBatchQty = Math.trunc(Number(merged.minBatchQty));
  if (!isFiniteNumber(minBatchQty) || minBatchQty < 1) {
    minBatchQty = DEFAULT_PRODUCTION.minBatchQty;
    fields.push('minBatchQty');
  }
  let capacityCapPerPeriod = merged.capacityCapPerPeriod;
  if (capacityCapPerPeriod === undefined || capacityCapPerPeriod === '' || capacityCapPerPeriod === null) {
    capacityCapPerPeriod = null;
  } else if (!isFiniteNumber(Number(capacityCapPerPeriod)) || Number(capacityCapPerPeriod) <= 0) {
    capacityCapPerPeriod = null;
    fields.push('capacityCapPerPeriod');
  } else {
    capacityCapPerPeriod = Math.trunc(Number(capacityCapPerPeriod));
  }
  let leadTimeDays = merged.leadTimeDays;
  if (leadTimeDays === undefined || leadTimeDays === '' || leadTimeDays === null) {
    leadTimeDays = null;
  } else if (!isFiniteNumber(Number(leadTimeDays)) || Number(leadTimeDays) < 0) {
    leadTimeDays = null;
    fields.push('leadTimeDays');
  } else {
    leadTimeDays = Math.trunc(Number(leadTimeDays));
  }

  return {
    yieldRate,
    minBatchQty,
    capacityCapPerPeriod,
    leadTimeDays,
    defaulted: fields.length > 0,
    fields,
    specOverridden: Boolean(spec && spec.production),
  };
}

/** 生产参数校验（B 端录入用；返回 null 表示通过） */
export function validateProductionParams(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  if (Object.prototype.hasOwnProperty.call(source, 'yieldRate')) {
    const raw = Number(source.yieldRate);
    if (!Number.isFinite(raw) || raw <= 0 || raw > 1) {
      return { field: 'yieldRate', message: '良品率必须在 0–100% 之间（不含 0）' };
    }
  }
  if (Object.prototype.hasOwnProperty.call(source, 'minBatchQty')) {
    const raw = Number(source.minBatchQty);
    if (!Number.isInteger(raw) || raw < 1) {
      return { field: 'minBatchQty', message: '最小批量必须是 ≥1 的整数' };
    }
  }
  if (Object.prototype.hasOwnProperty.call(source, 'capacityCapPerPeriod')
    && source.capacityCapPerPeriod !== null && source.capacityCapPerPeriod !== '') {
    const raw = Number(source.capacityCapPerPeriod);
    if (!Number.isInteger(raw) || raw < 1) {
      return { field: 'capacityCapPerPeriod', message: '周期产能上限必须是 ≥1 的整数（留空表示不限）' };
    }
    const minBatch = Number(source.minBatchQty);
    if (Number.isFinite(minBatch) && minBatch >= 1 && raw < minBatch) {
      return { field: 'capacityCapPerPeriod', message: '产能上限不能小于最小批量（' + minBatch + '）' };
    }
  }
  if (Object.prototype.hasOwnProperty.call(source, 'leadTimeDays')
    && source.leadTimeDays !== null && source.leadTimeDays !== '') {
    const raw = Number(source.leadTimeDays);
    if (!Number.isInteger(raw) || raw < 0 || raw > 365) {
      return { field: 'leadTimeDays', message: '生产提前期需为 0–365 天的整数（留空表示未填）' };
    }
  }
  return null;
}

/**
 * 安全库存（P4 升级为统计口径）
 *
 *   可用 σ 时：`z × σ`（z 按服务水平，默认 90% → 1.28）
 *   σ 不可用时：退回原口径 `max(10, round(种子库存 × 0.3))`，并标 `basis`
 *
 * @param {{ sigma?:number|null, serviceLevel?:number, seedStock?:number }} input
 * @returns {{ value:number, basis:string, source:'statistical'|'fixed', sigma:number|null, z:number }}
 */
export function safetyStockOf(input = {}) {
  const sigma = isFiniteNumber(Number(input.sigma)) && Number(input.sigma) > 0 ? Number(input.sigma) : null;
  const z = zOf(input.serviceLevel === undefined ? DEFAULT_SERVICE_LEVEL : input.serviceLevel);
  if (sigma !== null) {
    const value = Math.max(0, Math.round(z * sigma));
    return {
      value,
      basis: '按需求波动 z×σ（z=' + z + '，σ=' + Number(sigma.toFixed(2)) + '）',
      source: 'statistical',
      sigma,
      z,
    };
  }
  const seed = Math.max(0, Number(input.seedStock) || 0);
  const value = Math.max(FALLBACK_SAFETY_MIN, Math.round(seed * FALLBACK_SAFETY_RATIO));
  return {
    value,
    basis: 'σ不可用，退回固定派生（种子库存 ' + seed + ' × ' + FALLBACK_SAFETY_RATIO + '，下限 ' + FALLBACK_SAFETY_MIN + '）',
    source: 'fixed',
    sigma: null,
    z,
  };
}

/**
 * 生产建议量（核心纯函数）
 *
 * @param {{ forecastQty?:number, safetyStock?:number, onHand?:number, wip?:number,
 *           yieldRate?:number, minBatchQty?:number, capacityCap?:number|null }} input
 * @returns {{ rawNeed:number, adjustedForYield:number, roundedToBatch:number,
 *             suggestedQty:number, truncated:boolean, shortfall:number,
 *             reason:Array<{part:string,value:*,note:string}>, error?:{field:string,message:string} }}
 */
export function suggestProduction(input = {}) {
  const forecastQty = toNonNeg(input.forecastQty);
  const safetyStock = toNonNeg(input.safetyStock);
  const onHand = toNonNeg(input.onHand);
  const wip = toNonNeg(input.wip);
  const minBatchQty = Math.max(1, Math.trunc(Number(input.minBatchQty) || 1));
  const rawYield = input.yieldRate === undefined || input.yieldRate === null ? 1 : Number(input.yieldRate);
  const capacityCap = input.capacityCap === undefined || input.capacityCap === null || input.capacityCap === ''
    ? null
    : Math.max(0, Math.trunc(Number(input.capacityCap)));

  // ① 良品率校验：(0, 1] —— 0 会除零、>1 是无效值
  if (!isFiniteNumber(rawYield) || rawYield <= 0 || rawYield > 1) {
    return {
      rawNeed: 0,
      adjustedForYield: 0,
      roundedToBatch: 0,
      suggestedQty: 0,
      truncated: false,
      shortfall: 0,
      reason: [],
      error: { field: 'yieldRate', message: '良品率必须在 (0, 1] 之间，实际 ' + String(input.yieldRate) },
    };
  }

  // ② 毛需求 = 预测 + 安全库存 − 在库 − 在制
  const rawNeed = forecastQty + safetyStock - onHand - wip;
  const reason = [
    { part: '毛需求', value: rawNeed, note: '预测 ' + forecastQty + ' + 安全库存 ' + safetyStock + ' − 在库 ' + onHand + ' − 在制 ' + wip },
  ];

  if (rawNeed <= 0) {
    reason.push({ part: '结论', value: 0, note: '库存+在制已覆盖预测，无需生产' });
    return {
      rawNeed,
      adjustedForYield: 0,
      roundedToBatch: 0,
      suggestedQty: 0,
      truncated: false,
      shortfall: 0,
      reason,
    };
  }

  // ③ 按良品率还原投产量（保留两位，便于解释；取整在下一步）
  const adjustedForYield = Math.round((rawNeed / rawYield) * 100) / 100;
  reason.push({
    part: '良品率还原',
    value: adjustedForYield,
    note: '毛需求 ' + rawNeed + ' ÷ 良品率 ' + Math.round(rawYield * 1000) / 10 + '%',
  });

  // ④ 按最小批量**向上**取整
  const batches = Math.ceil(adjustedForYield / minBatchQty - 1e-9);
  const roundedToBatch = batches * minBatchQty;
  reason.push({
    part: '最小批量取整',
    value: roundedToBatch,
    note: Math.round(adjustedForYield * 100) / 100 + ' 按最小批量 ' + minBatchQty + ' 向上取整 → ' + batches + ' 批',
  });

  // ⑤ 产能上限截断（必须显式报缺口）
  let suggestedQty = roundedToBatch;
  let truncated = false;
  let shortfall = 0;
  if (capacityCap !== null && capacityCap < roundedToBatch) {
    suggestedQty = capacityCap;
    truncated = true;
    shortfall = roundedToBatch - capacityCap;
    reason.push({
      part: '产能截断',
      value: suggestedQty,
      note: '产能上限 ' + capacityCap + ' < 取整后 ' + roundedToBatch + '，缺口 ' + shortfall + ' 件',
    });
  }

  return {
    rawNeed,
    adjustedForYield,
    roundedToBatch,
    suggestedQty,
    truncated,
    shortfall,
    reason,
  };
}

export default {
  DEFAULT_PRODUCTION,
  SERVICE_LEVELS,
  DEFAULT_SERVICE_LEVEL,
  FALLBACK_SAFETY_RATIO,
  FALLBACK_SAFETY_MIN,
  zOf,
  normalizeProductionParams,
  validateProductionParams,
  safetyStockOf,
  suggestProduction,
};
