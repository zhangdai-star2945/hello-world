/**
 * 二手闲置 · 使用时长档位 + 会计折旧（直线法）
 * ------------------------------------------------------------------
 * 两块纯函数：
 *   ① 使用时长 chip 档位（`USED_DURATION_CHIPS`）与自定义换算（`usedDaysOf`）
 *   ② 按**会计折旧**估二手售价（`suggestUsedPrice`）—— 不参考市场价，
 *      只看「原值 + 使用时长 + 品类年限 + 残值率」。
 *
 * 原则：算出来的只是**建议价**，用户必须能改（页面据此自动填充，手动改后不再覆盖）。
 * 纯函数、零依赖：不碰 window / document / localStorage。
 */

/* ------------------------------------------------------------------ *
 * 一、使用时长
 * ------------------------------------------------------------------ */

/**
 * 10 个档位：**前期密、后期疏**（"一周内 vs 1 个月"对买家很重要，"3 年 vs 5 年"差别不大）
 * 顺序即页面 chip 顺序；`custom` 永远放最后。
 */
export const USED_DURATION_CHIPS = [
  { key: 'w1', label: '一周内', days: 7 },
  { key: 'm1', label: '1 个月', days: 30 },
  { key: 'm3', label: '3 个月', days: 90 },
  { key: 'h1', label: '半年', days: 180 },
  { key: 'y1', label: '1 年', days: 365 },
  { key: 'y2', label: '2 年', days: 730 },
  { key: 'y3', label: '3 年', days: 1095 },
  { key: 'y5', label: '5 年', days: 1825 },
  { key: 'y5p', label: '5 年以上', days: 2190 },
  { key: 'custom', label: '自定义', days: null },
];

/** 自定义可选的单位与换算（按 30 天/月、365 天/年） */
export const USED_DURATION_UNITS = [
  { key: 'day', label: '天', days: 1 },
  { key: 'week', label: '周', days: 7 },
  { key: 'month', label: '月', days: 30 },
  { key: 'year', label: '年', days: 365 },
];

/** 一周内（含 7 天）统一显示为「一周内」 */
export function usedLabelOf(usedDays) {
  const days = Math.trunc(Number(usedDays));
  if (!Number.isFinite(days) || days < 0) return '';
  if (days <= 7) return '一周内';
  return days + ' 天';
}

/**
 * 自定义时长 → 天数
 * @param {{ amount:number, unit:string }} input
 * @returns {{ ok:boolean, usedDays?:number, usedLabel?:string, error?:{field,message} }}
 */
export function usedDaysOf(input = {}) {
  const amount = Number(input.amount);
  const unit = USED_DURATION_UNITS.find((item) => item.key === String(input.unit || ''));
  if (!Number.isInteger(amount) || amount < 1) {
    return { ok: false, error: { field: 'usedAmount', message: '时长必须是 ≥1 的整数' } };
  }
  if (!unit) {
    return { ok: false, error: { field: 'usedUnit', message: '时长单位只能是 天 / 周 / 月 / 年' } };
  }
  const usedDays = amount * unit.days;
  return { ok: true, usedDays, usedLabel: usedDays <= 7 ? '一周内' : usedDays + ' 天' };
}

/** 选 chip（非自定义）→ { usedDays, usedLabel } */
export function chipOf(key) {
  const chip = USED_DURATION_CHIPS.find((item) => item.key === String(key || ''));
  if (!chip || chip.days === null) return null;
  return { usedDays: chip.days, usedLabel: usedLabelOf(chip.days) };
}

/* ------------------------------------------------------------------ *
 * 二、会计折旧（直线法）
 * ------------------------------------------------------------------ */

/** 各品类折旧年限（年） */
export const DEPRECIATION_YEARS = {
  electronics: 3,
  apparel: 2,
  consumable: 1,
  appliance: 8,
  furniture: 10,
  hardware: 10,
  other: 5,
};

/** 残值率 5%（折旧到底也保留残值） */
export const SALVAGE_RATE = 0.05;

/**
 * 按直线法估算二手售价
 * @param {{ purchasePriceCents:number, usedDays:number, categoryKey?:string }} input
 * @returns {{ ok:boolean, suggestCents:number, basis:object, reason?:string }}
 */
export function suggestUsedPrice(input = {}) {
  const purchaseCents = Math.trunc(Number(input.purchasePriceCents));
  const usedDays = Math.trunc(Number(input.usedDays));
  const categoryKey = DEPRECIATION_YEARS[input.categoryKey] ? input.categoryKey : 'other';
  const years = DEPRECIATION_YEARS[categoryKey];

  if (!Number.isFinite(purchaseCents) || purchaseCents <= 0) {
    return { ok: false, suggestCents: 0, basis: { categoryKey, years, salvageRate: SALVAGE_RATE, formula: 'straight-line' }, reason: '缺少有效的当初购买价' };
  }
  if (!Number.isFinite(usedDays) || usedDays < 0) {
    return { ok: false, suggestCents: 0, basis: { purchaseCents, categoryKey, years, salvageRate: SALVAGE_RATE, formula: 'straight-line' }, reason: '缺少有效的使用时长' };
  }

  const usedYears = usedDays / 365;
  const depreciableCents = purchaseCents * (1 - SALVAGE_RATE);
  const annualDepreciationCents = depreciableCents / years;
  const depreciatedCents = annualDepreciationCents * usedYears;
  const remaining = purchaseCents - depreciatedCents;
  const floor = purchaseCents * SALVAGE_RATE;
  const clamped = Math.max(floor, Math.min(purchaseCents, remaining));
  const suggestCents = Math.round(clamped);

  return {
    ok: true,
    suggestCents,
    basis: {
      purchaseCents,
      usedDays,
      usedYears: Number(usedYears.toFixed(4)),
      years,
      salvageRate: SALVAGE_RATE,
      annualDepreciationCents: Math.round(annualDepreciationCents),
      depreciatedCents: Math.round(depreciatedCents),
      salvageCents: Math.round(floor),
      suggestCents,
      categoryKey,
      formula: 'straight-line',
      // 页面说明文案用的三个金额（与上面一致）
      text: '原价 ' + yuanText(purchaseCents) + ' − 已折旧 ' + yuanText(Math.round(depreciatedCents)) + ' = ' + yuanText(suggestCents),
    },
  };
}

/** 分 → ¥ 文本（与 formatCents 同口径，避免 core 依赖 api 层） */
function yuanText(cents) {
  const value = (Math.trunc(Number(cents)) || 0) / 100;
  return '¥' + value.toFixed(2);
}

/**
 * 闲置发布草稿校验（C 端）
 * @param {{ purchasePriceCents?:number|null, usedDays?:number|null, priceCents:number, usedLabel?:string }} draft
 */
export function validateIdleDraft(draft = {}) {
  const priceCents = Number(draft.priceCents);
  if (!Number.isInteger(priceCents) || priceCents <= 0) {
    return { field: 'priceCents', message: '售价必须大于 0（精确到分）' };
  }
  if (draft.purchasePriceCents !== undefined && draft.purchasePriceCents !== null && draft.purchasePriceCents !== '') {
    const purchase = Number(draft.purchasePriceCents);
    // 只要求 > 0；**不校验必须高于售价**（可能低价急出）
    if (!Number.isInteger(purchase) || purchase <= 0) {
      return { field: 'purchasePriceCents', message: '当初购买价必须大于 0（精确到分）' };
    }
  }
  if (draft.usedDays === undefined || draft.usedDays === null || draft.usedDays === '') {
    return { field: 'usedDays', message: '请选择使用时长' };
  }
  const usedDays = Number(draft.usedDays);
  if (!Number.isInteger(usedDays) || usedDays < 0) {
    return { field: 'usedDays', message: '使用时长必须是 ≥0 的整数天' };
  }
  if (usedDays <= 7) {
    const label = String(draft.usedLabel || '');
    if (label && label !== '一周内') {
      return { field: 'usedLabel', message: '使用时长 ≤7 天时，展示文案应为「一周内」' };
    }
  }
  return null;
}

export default {
  USED_DURATION_CHIPS,
  USED_DURATION_UNITS,
  DEPRECIATION_YEARS,
  SALVAGE_RATE,
  usedLabelOf,
  usedDaysOf,
  chipOf,
  suggestUsedPrice,
  validateIdleDraft,
};
