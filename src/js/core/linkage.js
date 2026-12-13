/**
 * 定期购 · 库存联动（方案 A）纯函数层
 * ------------------------------------------------------------------
 * 口径来源：docs/13-inventory-linkage.md §「方案 A · 安全库存线 + 库存驱动的补货量」
 *
 *   WIP（在制）   = Σ 状态 ∈ {待排产 queued, 生产中 running} 的批次 qty
 *   需求 D        = Σ 状态 = pooled（待确认）的订单任务 qty，且只统计未过期
 *   安全库存 S    = max(10, round(**稳定基线** × 0.3))
 *   可用量 A      = 基础库存(sxg:products[].stock) + WIP
 *   建议补货量 R  = max(0, D + S − A)
 *
 * ★ 基线纠正（见 task-9 与 docs §3 的「基线矛盾」）：
 *   文档原写 S = max(10, round(当前库存 × 0.3))，但 A = 库存 + WIP ≥ 库存 > round(库存 × 0.3)，
 *   「低于安全线」恒不可达（只剩 20 件时 S=10、A=20，仍 ≥ S）。故改为由**不随当前库存变化的
 *   种子库存**（catalog 的 SEED_PRODUCTS[].stock）派生基线，本模块只负责「给定基线算 S」。
 *
 * 纪律：零依赖（不碰 window / document / localStorage）；
 * P4 起唯一允许的 import 是同层的 `core/production-plan.js`（纯函数，用于统计口径安全库存 z×σ）。
 *
 * ★ 状态互斥化（第二处规格对齐）：
 *   文档的三态里，「A < S → 红」与「R > 0 且 D === 0 → 纯备货」会相互吞并 ——
 *   因为 A = 库存 + 在制 且 R = max(0, D + S − A)，当 D = 0 时 R > 0 与 A < S 是**同一件事**，
 *   按字面优先级写会有一个状态恒不可达。故按文档红态的原文补上「且没有在制」这一限定：
 *   红 ⟺ A < S 且 WIP === 0；纯备货 ⟺ R > 0 且 D === 0（此时必然有在制）。三态仍各自可达。
 */
import { DEFAULT_SERVICE_LEVEL, safetyStockOf, zOf } from './production-plan.js';

/** 基线 → 安全线的缺省比例（无商家后台，用缺省值派生，避免加表单） */
export const SAFETY_RATIO = 0.3;
/** 安全库存下限：无论基线多小，至少留 10 件缓冲 */
export const SAFETY_MIN = 10;

/** 四态：三态展示 + 「有需求时的补货」 */
export const LINKAGE_STATE = {
  /** 可用量低于安全线（红）：先补产 */
  below: 'below',
  /** R > 0 且 D === 0：纯备货 */
  stockUp: 'stockUp',
  /** R > 0 且 D > 0：按需求补货 */
  replenish: 'replenish',
  /** R === 0：库存充足 */
  enough: 'enough',
};

export const LINKAGE_STATE_LABEL = {
  below: '低于安全线',
  stockUp: '纯备货',
  replenish: '按需求补货',
  enough: '库存充足',
};

const toInt = (value) => (Number.isFinite(Number(value)) ? Math.round(Number(value)) : 0);
const toNonNeg = (value) => Math.max(0, toInt(value));

/**
 * 稳定基线库存：优先显式传入的种子值，其次商品上自带的种子字段，都没有则 0。
 * 关键点：**绝不回落到 product.stock（当前库存）** —— 那正是「低于安全线」不可达的成因。
 */
export function baselineStockOf(product, seedStock) {
  const candidates = [seedStock, product && product.seedStock, product && product.baselineStock];
  for (const candidate of candidates) {
    if (Number.isFinite(Number(candidate))) return toNonNeg(candidate);
  }
  return 0;
}

/** 安全库存线 S = max(10, round(基线 × 0.3))，基线取商品**种子库存**（不随当前库存变化）
 *
 * P4 升级：可选传入 `options.sigma` —— 有残差标准差时改用统计口径 `z × σ`（见 core/production-plan.js）。
 * 传了 σ 则忽略比例口径；没传（或 σ 不可用）时保持原口径，保证既有调用完全兼容。
 *
 * @param {object} product
 * @param {number} seedStock
 * @param {{ sigma?:number|null, serviceLevel?:number }} [options]
 */
export function safetyLineOf(product, seedStock, options = {}) {
  const sigma = Number(options && options.sigma);
  if (Number.isFinite(sigma) && sigma > 0) {
    const stat = safetyStockOf({ sigma, serviceLevel: options && options.serviceLevel });
    return stat.value;
  }
  return Math.max(SAFETY_MIN, Math.round(baselineStockOf(product, seedStock) * SAFETY_RATIO));
}

/**
 * 安全库存及其**依据**（页面要展示「按波动 z×σ」还是「按种子库存 30%」，否则数字变化会被当成算错）
 * @param {object} product
 * @param {number} seedStock
 * @param {{ sigma?:number|null, serviceLevel?:number }} [options]
 * @returns {{ value:number, basis:string, source:'statistical'|'fixed', sigma:number|null, z:number }}
 */
export function safetyLineInfo(product, seedStock, options = {}) {
  const sigma = Number(options && options.sigma);
  if (Number.isFinite(sigma) && sigma > 0) {
    return safetyStockOf({ sigma, serviceLevel: options && options.serviceLevel });
  }
  const value = safetyLineOf(product, seedStock);
  return {
    value,
    basis: '按种子库存 ' + baselineStockOf(product, seedStock) + ' × ' + SAFETY_RATIO + '（下限 ' + SAFETY_MIN + '）',
    source: 'fixed',
    sigma: null,
    z: zOf(DEFAULT_SERVICE_LEVEL),
  };
}

/**
 * 单商品的补货建议（纯函数）
 *
 * 状态口径（三态展示的**互斥化**，见文件头「状态互斥化」说明）：
 *   1) A < S 且 WIP === 0 → below     红「低于安全线」（文档原话：低于安全线，**且没有在制**，先补产）
 *   2) R > 0 且 D === 0    → stockUp   纯备货（有在制但不足以覆盖安全线，且没有未交付需求）
 *   3) R > 0               → replenish 按需求补货
 *   4) R === 0             → enough    库存充足
 * 注意 1) 与 2) 必须靠 WIP 区分：若不加 WIP 条件，「A<S」会吞掉「D=0 且 R>0」，
 * 纯备货态恒不可达（数学上 D=0 时 R>0 ⟺ A<S）。
 *
 * @param {{ stock?:number, wip?:number, demand?:number, safety?:number }} input
 * @returns {{ stock:number, wip:number, demand:number, safety:number, available:number,
 *             target:number, suggest:number, state:string, label:string, alert:boolean }}
 */
export function suggestReplenishment(input = {}) {
  const stock = toNonNeg(input.stock);
  const wip = toNonNeg(input.wip);
  const demand = toNonNeg(input.demand);
  const safety = toNonNeg(input.safety);

  const available = stock + wip;
  const target = demand + safety;
  const suggest = Math.max(0, target - available);

  let state;
  if (available < safety && wip === 0) state = LINKAGE_STATE.below;
  else if (suggest > 0 && demand === 0) state = LINKAGE_STATE.stockUp;
  else if (suggest > 0) state = LINKAGE_STATE.replenish;
  else state = LINKAGE_STATE.enough;

  return {
    stock,
    wip,
    demand,
    safety,
    // P4：安全库存的依据（'statistical' = z×σ / 'fixed' = 种子库存×0.3）；不传时按 fixed
    safetySource: input && input.safetySource ? String(input.safetySource) : 'fixed',
    safetyBasis: input && input.safetyBasis ? String(input.safetyBasis) : '',
    available,
    target,
    suggest,
    state,
    label: LINKAGE_STATE_LABEL[state],
    // 只有「低于安全线」才置红（三态展示的第一态）
    alert: state === LINKAGE_STATE.below,
  };
}

/** 一句话建议文案（页面直接复用，避免文案散落） */
export function replenishText(result) {
  if (!result) return '';
  switch (result.state) {
    case LINKAGE_STATE.below:
      return '低于安全线：可用 ' + result.available + ' 件 < 安全线 ' + result.safety + ' 件，先补产 ' + result.suggest + ' 件';
    case LINKAGE_STATE.stockUp:
      return '纯备货：建议采购/生产 ' + result.suggest + ' 件（覆盖安全线）';
    case LINKAGE_STATE.replenish:
      return '按需求补货：建议采购/生产 ' + result.suggest + ' 件';
    default:
      return '库存充足，不需要动';
  }
}

export default {
  SAFETY_RATIO,
  SAFETY_MIN,
  LINKAGE_STATE,
  LINKAGE_STATE_LABEL,
  baselineStockOf,
  safetyLineOf,
  safetyLineInfo,
  suggestReplenishment,
  replenishText,
};
