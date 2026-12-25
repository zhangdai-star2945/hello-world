/**
 * 成本智能估算 · 「隐形实际成本」纯函数（零 DOM / 存储 / 网络）
 * ------------------------------------------------------------------
 * 用途：仅平台成本监督队列使用的参考估算，用来发现「自报成本明显偏离可信信号」的批次：
 *   · 虚高（COST_OVERESTIMATED）：自报成本 > shadow × 1.30 —— 想用虚高成本多拿保底；
 *   · 虚低（COST_UNDERESTIMATED）：自报成本 < shadow × 0.70 —— 明显低于可信成本，提示核查。
 *
 * 诚实边界：
 *   · shadowCostCents 只是「可信信号的中位数」，不是真实成本认定，不进入任何结算/补贴公式；
 *   · 没有可信信号时返回 null（宁缺勿编），有信号但无自报成本时也不算可疑；
 *   · 仅平台可见：商家 API / 页面不得返回或展示本模块输出（见 api/cost-audit-api.js）。
 *
 * 信号（每个信号等权，先各自取稳健中位数，再对信号列表取中位数）：
 *   1) 目录 / 规格成本 catalogCostCents（已核验的目录成本）；
 *   2) 同商品已核验成本 verifiedPeerCosts[] 的中位数；
 *   3) 目录售价 priceCents × 同类已核验成本比 categoryCostRatios[] 的中位数。
 */

export const COST_INTELLIGENCE_THRESHOLDS = {
  /** 自报 / 估算 > 1.30 → 虚高 */
  overRatio: 1.3,
  /** 自报 / 估算 < 0.70 → 虚低 */
  underRatio: 0.7,
  /** 对应的基点偏差（展示用：+3000bp = 高 30%） */
  overBp: 3000,
  underBp: -3000,
};

export const COST_INTELLIGENCE_FLAGS = {
  overestimated: 'COST_OVERESTIMATED',
  underestimated: 'COST_UNDERESTIMATED',
};

const positive = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** 稳健中位数（只取有限正数；空 → null；偶数个取中间两数均值） */
export function medianOf(values) {
  const list = (Array.isArray(values) ? values : [])
    .map(positive)
    .filter((v) => v !== null)
    .sort((a, b) => a - b);
  if (!list.length) return null;
  const mid = Math.floor(list.length / 2);
  return list.length % 2 === 1 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
}

/**
 * 估算隐形实际成本并判断偏差（纯函数）。
 * @param {object} input
 * @param {object} [input.product] 商品（仅作上下文，不参与计算）
 * @param {number} [input.priceCents] 目录售价（整数分）
 * @param {number} [input.catalogCostCents] 目录 / 规格可信成本（整数分）
 * @param {number[]} [input.verifiedPeerCosts] 同商品已核验批次成本（分）
 * @param {number[]} [input.categoryCostRatios] 同类已核验「成本 / 售价」比值（0–1 小数）
 * @param {number} [input.reportedCostCents] 批次自报成本（分）
 * @returns {{shadowCostCents:number|null, deviationBp:number|null, ratio:number|null, suspicious:boolean, flags:string[], reportedCostCents:number|null, signals:object, thresholds:object}}
 */
export function estimateShadowCost(input) {
  const src = input && typeof input === 'object' ? input : {};
  const priceCents = positive(src.priceCents);
  const catalogCostCents = positive(src.catalogCostCents);
  const reportedCostCents = positive(src.reportedCostCents);

  const peerList = (Array.isArray(src.verifiedPeerCosts) ? src.verifiedPeerCosts : []).map(positive).filter((v) => v !== null);
  const peerMedian = medianOf(peerList);
  const ratioList = (Array.isArray(src.categoryCostRatios) ? src.categoryCostRatios : []).map(positive).filter((v) => v !== null);
  const categoryRatioMedian = medianOf(ratioList);
  const categoryDerived = priceCents !== null && categoryRatioMedian !== null ? Math.round(priceCents * categoryRatioMedian) : null;

  const signalValues = [];
  if (catalogCostCents !== null) signalValues.push(Math.round(catalogCostCents));
  if (peerMedian !== null) signalValues.push(Math.round(peerMedian));
  if (categoryDerived !== null && categoryDerived > 0) signalValues.push(categoryDerived);

  const shadowRaw = medianOf(signalValues);
  const shadowCostCents = shadowRaw === null ? null : Math.max(1, Math.round(shadowRaw));
  const signals = {
    catalogCostCents,
    peerCostCount: peerList.length,
    peerMedianCostCents: peerMedian === null ? null : Math.round(peerMedian),
    categoryRatioCount: ratioList.length,
    categoryRatioMedian,
    categoryDerivedCostCents: categoryDerived,
    signalValues,
    signalCount: signalValues.length,
  };

  const thresholds = { ...COST_INTELLIGENCE_THRESHOLDS };
  let ratio = null;
  let deviationBp = null;
  let flags = [];
  if (shadowCostCents !== null && reportedCostCents !== null) {
    ratio = reportedCostCents / shadowCostCents;
    deviationBp = Math.round((ratio - 1) * 10000);
    if (ratio > thresholds.overRatio) flags.push(COST_INTELLIGENCE_FLAGS.overestimated);
    else if (ratio < thresholds.underRatio) flags.push(COST_INTELLIGENCE_FLAGS.underestimated);
  }
  return {
    shadowCostCents,
    deviationBp,
    ratio: ratio === null ? null : Math.round(ratio * 10000) / 10000,
    suspicious: flags.length > 0,
    flags,
    reportedCostCents,
    signals,
    thresholds,
  };
}

export const FLAG_LABEL = {
  COST_OVERESTIMATED: '自报成本虚高（高于可信估算）',
  COST_UNDERESTIMATED: '自报成本虚低（低于可信估算）',
};

/* ================================================================== *
 * R3 · 结构化成本凭证自动核对 + 重复失信成本（纯函数，零存储/网络）
 * ================================================================== */

export const EVIDENCE_AUTO_CODES = {
  FIELDS_INCOMPLETE: 'EVIDENCE_FIELDS_INCOMPLETE',
  AMOUNT_MISMATCH: 'EVIDENCE_AMOUNT_MISMATCH',
  QUANTITY_MISMATCH: 'EVIDENCE_QUANTITY_MISMATCH',
  UNIT_UNCONVERTIBLE: 'EVIDENCE_UNIT_UNCONVERTIBLE',
  DATE_AFTER_COMPLETION: 'EVIDENCE_DATE_AFTER_COMPLETION',
  DATE_UNREASONABLE: 'EVIDENCE_DATE_UNREASONABLE',
  INVOICE_DUPLICATE: 'INVOICE_DUPLICATE',
  SELF_ISSUED: 'EVIDENCE_SELF_ISSUED',
  SHADOW_UNAVAILABLE: 'SHADOW_UNAVAILABLE',
  COST_OVERESTIMATED: 'COST_OVERESTIMATED',
  COST_UNDERESTIMATED: 'COST_UNDERESTIMATED',
};

/** 自动核对常量（可在平台页/报告引用） */
export const COST_EVIDENCE_AUTO_LIMITS = {
  amountTolerance: 0.10, // 凭证金额 vs 批次数量×单位成本 偏差 ≤ ±10%
  quantityTolerance: 0.01, // 数量换算一致容差 1%
  maxAgeDays: 365, // 凭证日期不得早于完工/当前日 365 天
  annualStrikeLimit: 2, // 自然年内累计 2 次失信 → 限制
  restrictionDays: 30, // 暂停自报成本用于保底 30 天
  costDeviationRatio: { over: 1.3, under: 0.7 }, // 自报成本/隐形估算 偏差 >30% 标可疑
};
/** 视作可信自报成本的凭证状态（自动核对全过仍需平台可复核；pending/rejected 不计保底） */
export const EVIDENCE_TRUSTED_STATUSES = ['verified', 'auto_passed'];
export const COST_RISK_STORAGE_KEY = 'sxg:cost:risk';
export const COST_RISK_STRIKE_KINDS = { auto_fail: '证据自动核对失败', manual_reject: '平台人工驳回/核验虚报' };

const DAY_MS = 86400000;
const pad2 = (n) => String(n).padStart(2, '0');
/** 时间戳 → Asia/Shanghai 日历日 YYYY-MM-DD */
export function shanghaiDayOf(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '';
  const d = new Date(n + 8 * 3600000);
  return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
}
/** 解析日期：'YYYY-MM-DD' → 该日 Asia/Shanghai 00:00 的毫秒时间戳；也接受已有毫秒数；非法返回 null */
export function parseEvidenceDate(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' || /^\d{12,}$/.test(String(value))) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
  }
  const m = String(value).trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3]);
  const utc = Date.UTC(y, mo - 1, d);
  const check = new Date(utc);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  return utc - 8 * 3600000;
}
/** 票据/凭证号归一（去空白、大写）用于唯一性比对 */
export function normalizeInvoiceKey(value) {
  return String(value === null || value === undefined ? '' : value).replace(/\s+/g, '').toUpperCase();
}
const normName = (value) => String(value === null || value === undefined ? '' : value).replace(/\s+/g, '').toLowerCase();
const positiveNumber = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const MASS_TO_KG = { kg: 1, 公斤: 1, g: 0.001, 克: 0.001, 斤: 0.5, 吨: 1000, t: 1000 };
const VOLUME_TO_L = { l: 1, 升: 1, ml: 0.001, 毫升: 0.001 };
const COUNT_SYNONYM = { 颗: '颗', 粒: '颗', 只: '只', 枚: '只', 套: '套', 双: '双', 盒: '盒', 袋: '袋', 包: '包', 罐: '罐', 瓶: '瓶', 桶: '桶', 卷: '卷', 箱: '箱', 件: '件', 个: '件', 托: '托', 托盘: '托' };

/**
 * 凭证数量/单位 vs 批次数量（订单单位：件）一致性核对。
 * 可换算依据：① 凭证单位就是订单单位（件/个）或规格的包装别名（如「罐」「盒」「箱」）；
 * ② 规格字面可证的 1 件净含量/包装数量（specCalibration.orderUnitSize + orderUnitBase：kg/L/颗/只/套/双/盒…）；
 * 其余单位（无法换算）→ unconvertible（需人工），不臆造换算。
 * @returns {{status:'pass'|'mismatch'|'unconvertible'|'invalid', code?:string, detail:string}}
 */
export function checkEvidenceQuantity({ quantity, unit, qty, specCalibration }) {
  const qEvidence = positiveNumber(quantity);
  const uRaw = String(unit === null || unit === undefined ? '' : unit).trim();
  const orderQty = positiveNumber(qty);
  if (qEvidence === null || !uRaw || orderQty === null) {
    return { status: 'invalid', code: EVIDENCE_AUTO_CODES.FIELDS_INCOMPLETE, detail: '凭证数量/单位或批次数量缺失' };
  }
  const tol = COST_EVIDENCE_AUTO_LIMITS.quantityTolerance;
  const cmp = (actual, expected, label) => {
    const diff = Math.abs(actual - expected);
    const rel = expected > 0 ? diff / expected : Infinity;
    if (diff <= 0.010001 || rel <= tol) return { status: 'pass', detail: label + '：凭证 ' + actual + ' ≈ 批次 ' + expected + '（偏差 ' + (rel * 100).toFixed(2) + '%）' };
    return { status: 'mismatch', code: EVIDENCE_AUTO_CODES.QUANTITY_MISMATCH, detail: label + '：凭证 ' + actual + ' ≠ 批次 ' + expected + '（偏差 ' + (rel * 100).toFixed(2) + '% > ' + (tol * 100) + '%）' };
  };
  const uLower = uRaw.toLowerCase();
  if (uRaw === '件' || uRaw === '个') return cmp(qEvidence, orderQty, '订单单位（件）');
  const spec = specCalibration && typeof specCalibration === 'object' ? specCalibration : null;
  if (!spec || !(Number(spec.orderUnitSize) > 0) || !spec.orderUnitBase) {
    return { status: 'unconvertible', code: EVIDENCE_AUTO_CODES.UNIT_UNCONVERTIBLE, detail: '凭证单位「' + uRaw + '」与该商品规格无确证换算（仅能核对件/个），需人工核验' };
  }
  const alias = String(spec.orderUnitAlias || '').trim();
  if (alias && (uRaw === alias || (alias.length >= 2 && uRaw.startsWith(alias.slice(0, 1)) && alias.indexOf(uRaw) >= 0))) {
    return cmp(qEvidence, orderQty, '规格包装单位（' + alias + '）');
  }
  const size = Number(spec.orderUnitSize);
  const base = String(spec.orderUnitBase || '');
  if (base === 'kg') {
    const f = MASS_TO_KG[uRaw] ?? MASS_TO_KG[uLower];
    if (f === undefined || f === null) return { status: 'unconvertible', code: EVIDENCE_AUTO_CODES.UNIT_UNCONVERTIBLE, detail: '凭证单位「' + uRaw + '」不能换算为质量基准 kg，需人工核验' };
    return cmp(qEvidence * f, orderQty * size, '质量换算（kg）');
  }
  if (base === 'L') {
    const f = VOLUME_TO_L[uRaw] ?? VOLUME_TO_L[uLower];
    if (f === undefined || f === null) return { status: 'unconvertible', code: EVIDENCE_AUTO_CODES.UNIT_UNCONVERTIBLE, detail: '凭证单位「' + uRaw + '」不能换算为体积基准 L，需人工核验' };
    return cmp(qEvidence * f, orderQty * size, '体积换算（L）');
  }
  const evCount = COUNT_SYNONYM[uRaw] || COUNT_SYNONYM[uLower] || uRaw;
  const baseNorm = COUNT_SYNONYM[base] || base;
  if (evCount === baseNorm) return cmp(qEvidence, orderQty * size, '计数换算（' + baseNorm + '）');
  return { status: 'unconvertible', code: EVIDENCE_AUTO_CODES.UNIT_UNCONVERTIBLE, detail: '凭证单位「' + uRaw + '」与规格基准单位「' + base + '」不同且无确证换算，需人工核验' };
}

/**
 * R3 成本凭证自动核对（纯函数）
 * @param {object} args { evidence, batch, unitCostCents, qty, shadowCostCents, existingInvoiceNos[], specCalibration?, merchantNames?[], merchantName?, now? }
 *   - unitCostCents：批次自报单位成本（分）；qty：批次数量（件）；shadowCostCents：隐形估算（分，可为 null）
 *   - existingInvoiceNos：平台内其他批次已使用的发票号/凭证号（归一后比对）
 *   - merchantNames：商户名称候选（用于识别自开票）；也可用 args.merchantName / evidence.merchantName / batch.merchantName
 * @returns {{verdict:'auto_passed'|'needs_manual'|'rejected', passed:boolean, codes:string[], checks:object, strikeWorthy:boolean, strikeReasons:string[], summary:string, checkedAt:number}}
 */
export function verifyCostEvidenceAutomatically(args = {}) {
  const a = args && typeof args === 'object' ? args : {};
  const ev = a.evidence && typeof a.evidence === 'object' ? a.evidence : {};
  const batch = a.batch && typeof a.batch === 'object' ? a.batch : {};
  const now = Number(a.now) || Date.now();
  const C = EVIDENCE_AUTO_CODES;
  const checks = {};
  const codes = [];
  let hard = false; let soft = false;
  const setCheck = (key, status, code, detail) => {
    checks[key] = { status, ...(code ? { code } : {}), detail };
    if (code && codes.indexOf(code) < 0) codes.push(code);
    if (status === 'fail') { if (code === C.AMOUNT_MISMATCH || code === C.QUANTITY_MISMATCH || code === C.UNIT_UNCONVERTIBLE || code === C.FIELDS_INCOMPLETE || code === C.SHADOW_UNAVAILABLE || code === C.COST_OVERESTIMATED || code === C.COST_UNDERESTIMATED) soft = true; else hard = true; }
  };
  const type = String(ev.type || '');
  const referenceNo = String(ev.referenceNo || '').trim();
  const invoiceNo = String(ev.invoiceNo || '').trim();
  const issuerName = String(ev.issuerName || '').trim();
  const invoiceDateMs = parseEvidenceDate(ev.invoiceDate);
  const amountCents = positiveNumber(ev.amountCents);
  const quantity = positiveNumber(ev.quantity);
  const unit = String(ev.unit || '').trim();
  const missing = [];
  if (!referenceNo) missing.push('凭证号 referenceNo');
  if (type === 'purchase-invoice' && !invoiceNo) missing.push('发票号 invoiceNo（采购发票必填）');
  if (!issuerName) missing.push('开票方/出具方 issuerName');
  if (invoiceDateMs === null) missing.push('票据日期 invoiceDate');
  if (amountCents === null) missing.push('金额 amountCents');
  if (quantity === null) missing.push('数量 quantity');
  if (!unit) missing.push('单位 unit');
  if (missing.length) {
    setCheck('fields', 'fail', C.FIELDS_INCOMPLETE, '结构化凭证字段缺失/非法：' + missing.join('、'));
  } else {
    setCheck('fields', 'pass', null, '结构化字段齐全（凭证号/开票方/日期/金额/数量/单位' + (type === 'purchase-invoice' ? '/发票号' : '') + '）');
  }
  // ① 金额 vs 数量×单位成本（≤ ±10%）
  const unitCost = positiveNumber(a.unitCostCents);
  const orderQty = positiveNumber(a.qty !== undefined ? a.qty : batch.qty);
  if (amountCents === null || unitCost === null || orderQty === null) {
    setCheck('amount', 'skipped', null, '金额/单位成本/批次数量不完整，金额核对跳过');
  } else {
    const expected = orderQty * unitCost;
    const rel = Math.abs(amountCents - expected) / expected;
    if (rel <= COST_EVIDENCE_AUTO_LIMITS.amountTolerance + 1e-9) {
      setCheck('amount', 'pass', null, '金额 ' + (amountCents / 100).toFixed(2) + ' 元 ≈ 数量 ' + orderQty + ' × 单位成本 ' + (unitCost / 100).toFixed(2) + ' = ' + (expected / 100).toFixed(2) + ' 元（偏差 ' + (rel * 100).toFixed(2) + '% ≤ 10%）');
    } else {
      setCheck('amount', 'fail', C.AMOUNT_MISMATCH, '凭证金额 ' + (amountCents / 100).toFixed(2) + ' 元 vs 批次自报总成本 数量 ' + orderQty + ' × ' + (unitCost / 100).toFixed(2) + ' = ' + (expected / 100).toFixed(2) + ' 元，偏差 ' + (rel * 100).toFixed(2) + '% > ±10%');
    }
  }
  // ② 数量/单位一致性
  if (quantity === null || !unit || orderQty === null) {
    setCheck('quantity', 'skipped', null, '数量/单位不完整，数量核对跳过');
  } else {
    const qc = checkEvidenceQuantity({ quantity, unit, qty: orderQty, specCalibration: a.specCalibration });
    if (qc.status === 'pass') setCheck('quantity', 'pass', null, qc.detail);
    else if (qc.status === 'unconvertible') setCheck('quantity', 'fail', C.UNIT_UNCONVERTIBLE, qc.detail);
    else if (qc.status === 'mismatch') setCheck('quantity', 'fail', C.QUANTITY_MISMATCH, qc.detail);
    else setCheck('quantity', 'fail', C.FIELDS_INCOMPLETE, qc.detail);
  }
  // ③ 日期：不晚于完工日（未完工按当前日）；不早于合理期限（365 天）
  const refTs = Number(a.completedAt) || Number(batch.completedAt) || Number(batch.updatedAt) || now;
  if (invoiceDateMs === null) {
    setCheck('date', 'skipped', null, '票据日期缺失/非法，日期核对跳过（已计入字段不完整）');
  } else {
    const invDay = shanghaiDayOf(invoiceDateMs);
    const refDay = shanghaiDayOf(refTs);
    const ageDays = Math.round((Date.UTC(Number(refDay.slice(0, 4)), Number(refDay.slice(5, 7)) - 1, Number(refDay.slice(8, 10))) - Date.UTC(Number(invDay.slice(0, 4)), Number(invDay.slice(5, 7)) - 1, Number(invDay.slice(8, 10)))) / DAY_MS);
    if (invDay > refDay) {
      setCheck('date', 'fail', C.DATE_AFTER_COMPLETION, '票据日期 ' + invDay + ' 晚于完工/参考日 ' + refDay + '（不可用未来凭证）');
    } else if (!(ageDays <= COST_EVIDENCE_AUTO_LIMITS.maxAgeDays)) {
      setCheck('date', 'fail', C.DATE_UNREASONABLE, '票据日期 ' + invDay + ' 距完工/参考日 ' + refDay + ' 已 ' + ageDays + ' 天，超过合理期限 ' + COST_EVIDENCE_AUTO_LIMITS.maxAgeDays + ' 天');
    } else {
      setCheck('date', 'pass', null, '票据日期 ' + invDay + ' ≤ 参考日 ' + refDay + '，距参考日 ' + ageDays + ' 天（≤' + COST_EVIDENCE_AUTO_LIMITS.maxAgeDays + ' 天）');
    }
  }
  // ④ 发票号/凭证号平台内唯一
  const invKey = normalizeInvoiceKey(invoiceNo || referenceNo);
  const existing = (Array.isArray(a.existingInvoiceNos) ? a.existingInvoiceNos : []).map(normalizeInvoiceKey).filter(Boolean);
  if (!invKey) {
    setCheck('invoiceUnique', 'skipped', null, '发票号/凭证号缺失，唯一性核对跳过');
  } else if (existing.indexOf(invKey) >= 0) {
    setCheck('invoiceUnique', 'fail', C.INVOICE_DUPLICATE, '发票号/凭证号「' + (invoiceNo || referenceNo) + '」已在平台其他批次使用，禁止重复报销/重复入账');
  } else {
    setCheck('invoiceUnique', 'pass', null, '发票号/凭证号「' + (invoiceNo || referenceNo) + '」在平台内唯一');
  }
  // ⑤ 开票方 ≠ 商户名（自开票异常）
  const names = [];
  if (Array.isArray(a.merchantNames)) for (const n of a.merchantNames) names.push(n);
  for (const n of [a.merchantName, ev.merchantName, batch.merchantName]) names.push(n);
  const merchantSet = Array.from(new Set(names.map(normName).filter((n) => n.length >= 2)));
  const issuerNorm = normName(issuerName);
  if (!issuerNorm) {
    setCheck('issuer', 'skipped', null, '开票方缺失，自开票核对跳过（已计入字段不完整）');
  } else if (merchantSet.some((n) => issuerNorm === n || (n.length >= 4 && issuerNorm.indexOf(n) >= 0))) {
    setCheck('issuer', 'fail', C.SELF_ISSUED, '开票方「' + issuerName + '」与商户名相同/包含，疑似自开票，凭证无效');
  } else {
    setCheck('issuer', 'pass', null, '开票方「' + issuerName + '」与商户名不同');
  }
  // ⑥ 自报成本 vs 隐形估算（偏差 >30% 标可疑；缺估算信号 → 无法交叉核对，需人工；不臆断）
  const shadow = positiveNumber(a.shadowCostCents);
  if (shadow === null) {
    setCheck('costDeviation', 'fail', C.SHADOW_UNAVAILABLE, '缺少可信估算信号（目录/参考成本、已核验同商品成本、同类成本比均不可用），无法交叉核对自报成本，转人工核验');
  } else if (unitCost === null) {
    setCheck('costDeviation', 'skipped', null, '自报单位成本缺失，成本偏差核对跳过');
  } else {
    const ratio = unitCost / shadow;
    if (ratio > COST_EVIDENCE_AUTO_LIMITS.costDeviationRatio.over) {
      setCheck('costDeviation', 'fail', C.COST_OVERESTIMATED, '自报单位成本 ' + (unitCost / 100).toFixed(2) + ' 元高于可信估算 ' + (shadow / 100).toFixed(2) + ' 元的 ' + ratio.toFixed(2) + ' 倍（>1.30），标虚高可疑');
    } else if (ratio < COST_EVIDENCE_AUTO_LIMITS.costDeviationRatio.under) {
      setCheck('costDeviation', 'fail', C.COST_UNDERESTIMATED, '自报单位成本 ' + (unitCost / 100).toFixed(2) + ' 元低于可信估算 ' + (shadow / 100).toFixed(2) + ' 元的 ' + ratio.toFixed(2) + ' 倍（<0.70），标虚低可疑');
    } else {
      setCheck('costDeviation', 'pass', null, '自报单位成本 ' + (unitCost / 100).toFixed(2) + ' 元 / 可信估算 ' + (shadow / 100).toFixed(2) + ' 元 = ' + ratio.toFixed(2) + ' 倍，处于 [0.70, 1.30] 合理区间');
    }
  }
  const verdict = hard ? 'rejected' : soft ? 'needs_manual' : 'auto_passed';
  const failedDetails = Object.keys(checks).filter((k) => checks[k].status === 'fail').map((k) => checks[k].detail);
  const summary = verdict === 'auto_passed'
    ? '自动核对全部通过（字段/金额/数量单位/日期/票号唯一/开票方/成本偏差）；状态 auto_passed，仍可由平台人工复核'
    : (verdict === 'rejected' ? '自动核对拒绝：' + failedDetails.join('；') : '待平台人工核验：' + failedDetails.join('；'));
  const strikeCodes = [C.AMOUNT_MISMATCH, C.QUANTITY_MISMATCH, C.COST_OVERESTIMATED, C.COST_UNDERESTIMATED];
  const strikeReasons = codes.filter((code) => (verdict === 'rejected' && code !== C.SHADOW_UNAVAILABLE) || strikeCodes.indexOf(code) >= 0);
  return { verdict, passed: verdict === 'auto_passed', codes, checks, strikeWorthy: strikeReasons.length > 0, strikeReasons, summary, checkedAt: now, limits: { ...COST_EVIDENCE_AUTO_LIMITS } };
}

/* ---------------------------- 重复失信成本（costRisk，纯函数状态机） ---------------------------- */

function yearOfShanghaiTs(ms) {
  const n = Number(ms);
  const at = Number.isFinite(n) && n > 0 ? n : Date.now();
  return new Date(at + 8 * 3600000).getUTCFullYear();
}
const cloneState = (v) => (v === undefined || v === null ? null : JSON.parse(JSON.stringify(v)));

/** 归一 costRisk 状态（向后兼容空/缺字段） */
export function normalizeCostRiskState(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const merchants = src.merchants && typeof src.merchants === 'object' && !Array.isArray(src.merchants) ? src.merchants : {};
  const out = { version: 1, merchants: {} };
  for (const [mid, m] of Object.entries(merchants)) {
    if (!m || typeof m !== 'object') continue;
    out.merchants[String(mid)] = {
      merchantId: String(m.merchantId || mid),
      merchantName: String(m.merchantName || ''),
      records: Array.isArray(m.records) ? m.records.filter((r) => r && typeof r === 'object').map((r) => ({ ...r, revoked: r.revoked === true })) : [],
      restrictions: Array.isArray(m.restrictions) ? m.restrictions.filter((r) => r && typeof r === 'object') : [],
      restrictedUntil: Number(m.restrictedUntil) || 0,
      updatedAt: Number(m.updatedAt) || 0,
    };
  }
  return out;
}
/** 某商家在 now 所属自然年的有效失信次数（未撤销的记录） */
export function annualStrikeCountOf(merchantState, now = Date.now()) {
  const year = yearOfShanghaiTs(now);
  const records = merchantState && Array.isArray(merchantState.records) ? merchantState.records : [];
  return records.filter((r) => r && r.revoked !== true && (Number(r.year) || yearOfShanghaiTs(r.at)) === year).length;
}
/** 当前生效的限制（restrictedUntil > now）；过期自动视为已恢复（不改写状态，仅比较时间） */
export function activeRestrictionOf(merchantState, now = Date.now()) {
  const until = Number(merchantState && merchantState.restrictedUntil) || 0;
  const active = until > Number(now);
  const last = merchantState && Array.isArray(merchantState.restrictions) && merchantState.restrictions.length ? merchantState.restrictions[merchantState.restrictions.length - 1] : null;
  return { restricted: active, restrictedUntil: until, expired: until > 0 && !active, reason: active ? ((last && last.reason) || '自然年内成本凭证失信累计达 2 次') : (until > 0 ? '限制期已届满，自动恢复（自然年内累计次数仍在；再失信会再次触发 30 天限制）' : ''), annualStrikeCount: annualStrikeCountOf(merchantState, now), annualLimit: COST_EVIDENCE_AUTO_LIMITS.annualStrikeLimit, restrictionDays: COST_EVIDENCE_AUTO_LIMITS.restrictionDays };
}
/** 当前 active 限制的商家 id 列表（供 resolveTrustedCost ctx.restrictedMerchants 使用） */
export function activeRestrictedMerchantIds(state, now = Date.now()) {
  const s = normalizeCostRiskState(state);
  return Object.keys(s.merchants).filter((mid) => Number(s.merchants[mid].restrictedUntil) > Number(now));
}
/**
 * 记录一次失信（纯函数，返回新状态）：
 *   - 同一商家 + 同一批次 + 同一证据提交时间（evidenceSubmittedAt）只计一次（幂等去重，跨 auto_fail/manual_reject 合并）；
 *   - 自然年内有效记录数达到 2 次 → restrictedUntil = max(现有限制截止, now + 30 天)，写 restriction 事件；
 *     限制期内再次失信 → 从该次失信起再延 30 天；期满自动恢复（按时间比较），但自然年计数仍保留，再失信会再次触发；
 *   - 跨自然年：按记录 year 落入新年重新计数（records 永久留档）。
 */
export function applyCostRiskStrike(state, strike = {}) {
  const s = normalizeCostRiskState(state);
  const st = strike && typeof strike === 'object' ? strike : {};
  const now = Number(st.now) || Date.now();
  const merchantId = String(st.merchantId || '').trim();
  if (!merchantId) return { state: s, changed: false, duplicate: false, restricted: false, restrictedUntil: 0, annualStrikeCount: 0, record: null, triggeredRestriction: false };
  const limit = COST_EVIDENCE_AUTO_LIMITS.annualStrikeLimit;
  const days = COST_EVIDENCE_AUTO_LIMITS.restrictionDays;
  if (!s.merchants[merchantId]) s.merchants[merchantId] = { merchantId, merchantName: '', records: [], restrictions: [], restrictedUntil: 0, updatedAt: 0 };
  const merchant = s.merchants[merchantId];
  if (st.merchantName) merchant.merchantName = String(st.merchantName);
  const year = yearOfShanghaiTs(now);
  const submittedAt = Number(st.evidenceSubmittedAt) || 0;
  const existing = merchant.records.find((r) => r && r.batchId === String(st.batchId || '') && Number(r.evidenceSubmittedAt || 0) === submittedAt && submittedAt > 0);
  let record = existing || null;
  let duplicate = false;
  if (existing) {
    duplicate = true;
    if (existing.revoked !== true) {
      existing.kind = String(st.kind || existing.kind);
      existing.codes = Array.from(new Set([...(existing.codes || []), ...(Array.isArray(st.codes) ? st.codes : [])]));
      existing.reason = String(st.reason || existing.reason || '');
      if (!existing.merchantName && st.merchantName) existing.merchantName = String(st.merchantName);
    } else {
      return { state: s, changed: false, duplicate: true, revoked: true, record: existing, ...activeRestrictionOf(merchant, now) };
    }
  } else {
    const seq = merchant.records.length + 1;
    record = {
      id: String(st.id || ('CR-' + now + '-' + String(seq).padStart(3, '0'))),
      at: now,
      year,
      kind: String(st.kind || 'auto_fail'),
      batchId: String(st.batchId || ''),
      evidenceRefNo: String(st.evidenceRefNo || ''),
      invoiceNo: String(st.invoiceNo || ''),
      evidenceSubmittedAt: submittedAt,
      codes: Array.isArray(st.codes) ? st.codes.slice() : [],
      reason: String(st.reason || ''),
      revoked: false,
    };
    merchant.records.push(record);
  }
  const annualCount = annualStrikeCountOf(merchant, now);
  let triggered = false;
  const beforeUntil = Number(merchant.restrictedUntil) || 0;
  if (annualCount >= limit) {
    const candidate = now + days * DAY_MS;
    if (candidate > beforeUntil) {
      merchant.restrictedUntil = candidate;
      merchant.restrictions.push({
        at: now,
        until: candidate,
        triggerRecordId: record.id,
        annualStrikeCount: annualCount,
        reason: st.kind === 'manual_reject' ? '平台人工驳回/核验虚报' : '证据自动核对失败',
        note: String(st.reason || ''),
      });
      triggered = true;
    }
  }
  if (merchant.restrictedUntil > beforeUntil || !merchant.updatedAt) {
    // 即使未触发新限制，独立首次记录也更新 updatedAt
    merchant.updatedAt = now;
  }
  return { state: s, changed: true, duplicate, record: record ? { ...record } : null, triggeredRestriction: triggered, annualStrikeCount: annualCount, restricted: Number(merchant.restrictedUntil) > now, restrictedUntil: Number(merchant.restrictedUntil) || 0 };
}
/** 平台人工撤销误判：标记记录 revoked；若撤销后本自然年有效次数 < 2 且当前在限制期 → 立即解除限制；写 restriction 事件留痕 */
export function revokeCostRiskRecord(state, options = {}) {
  const s = normalizeCostRiskState(state);
  const opts = options && typeof options === 'object' ? options : {};
  const now = Number(opts.now) || Date.now();
  const merchantId = String(opts.merchantId || '').trim();
  const recordId = String(opts.recordId || '').trim();
  const merchant = s.merchants[merchantId];
  if (!merchant) return { state: s, changed: false, error: 'MERCHANT_NOT_FOUND' };
  const record = merchant.records.find((r) => r && r.id === recordId);
  if (!record) return { state: s, changed: false, error: 'RECORD_NOT_FOUND' };
  if (record.revoked === true) return { state: s, changed: false, error: 'RECORD_ALREADY_REVOKED', merchant, annualStrikeCount: annualStrikeCountOf(merchant, now), restrictedUntil: Number(merchant.restrictedUntil) || 0 };
  record.revoked = true;
  record.revokedAt = now;
  record.revokedBy = String(opts.actor || '');
  record.revokeNote = String(opts.note || '');
  const annualCount = annualStrikeCountOf(merchant, now);
  const beforeUntil = Number(merchant.restrictedUntil) || 0;
  let restrictionCleared = false;
  if (annualCount < COST_EVIDENCE_AUTO_LIMITS.annualStrikeLimit && beforeUntil > now) {
    merchant.restrictedUntil = 0;
    restrictionCleared = true;
    merchant.restrictions.push({ at: now, until: 0, kind: 'revoked', triggerRecordId: recordId, annualStrikeCount: annualCount, reason: '平台人工复核撤销误判，解除自报成本限制', note: String(opts.note || ''), by: String(opts.actor || '') });
  }
  merchant.updatedAt = now;
  return { state: s, changed: true, error: null, merchant: { ...merchant }, record: { ...record }, annualStrikeCount: annualCount, restrictedUntil: Number(merchant.restrictedUntil) || 0, restrictionCleared, restricted: Number(merchant.restrictedUntil) > now };
}
/** 平台队列/商家摘要用的只读视图 */
export function costRiskSummary(state, now = Date.now()) {
  const s = normalizeCostRiskState(state);
  return Object.keys(s.merchants).map((mid) => {
    const m = s.merchants[mid];
    const active = activeRestrictionOf(m, now);
    return {
      merchantId: mid,
      merchantName: m.merchantName || '',
      annualStrikeCount: active.annualStrikeCount,
      annualLimit: active.annualLimit,
      restricted: active.restricted,
      restrictedUntil: active.restrictedUntil,
      restrictionDays: active.restrictionDays,
      restrictionReason: active.reason,
      records: m.records.map((r) => ({ ...r })),
      restrictions: m.restrictions.map((r) => ({ ...r })),
      updatedAt: m.updatedAt || 0,
    };
  });
}

export default {
  COST_INTELLIGENCE_THRESHOLDS, COST_INTELLIGENCE_FLAGS, FLAG_LABEL, medianOf, estimateShadowCost,
  EVIDENCE_AUTO_CODES, COST_EVIDENCE_AUTO_LIMITS, EVIDENCE_TRUSTED_STATUSES, COST_RISK_STORAGE_KEY, COST_RISK_STRIKE_KINDS,
  shanghaiDayOf, parseEvidenceDate, normalizeInvoiceKey, checkEvidenceQuantity, verifyCostEvidenceAutomatically,
  normalizeCostRiskState, annualStrikeCountOf, activeRestrictionOf, activeRestrictedMerchantIds, applyCostRiskStrike, revokeCostRiskRecord, costRiskSummary,
};
