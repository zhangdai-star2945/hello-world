/**
 * 小批保底计划（制度 B · 平台演示「小批共担金」）—— 政策 v2（2026-12-24 激励纠偏）
 * 纯函数模块：零 DOM / 存储 / 网络；金额一律整数分。
 *
 * 规则口径（small-batch-guarantee-v3 · 无凭证不补 + watch 封顶统一 ¥60 + R3 失信限制）：
 * - 自然年（Asia/Shanghai，UTC+8）前 13 个「合格完工批」受保，按 completedAt 升序先到先得：
 *   已完工 done + 数量有效 + 成本可信 + 有效收入 > 0；
 *   取消 / 未完工 / 无收入 / 成本不可信（缺成本、自报未核验、证据被驳回）不补、也不占年度额度；
 * - 固定换线/清场/首件质检成本默认 ¥60.00/批（batch.setupFeeCents 正数可覆盖）；
 * - 保底前利润 = 有效收入 − 有效数量×单位成本 − 固定换线费；
 * - 取消「>50 件一刀切」：规模批同样受保（没有数量上限悬崖）；
 * - R2 按「校准后的行业基线」分级（行业基线见 core/industry-batch-baselines.js）：
 *     · 未校准（calibrated=false，orderUnit 与行业中位单位无量纲换算依据）：不参与低批分级、不降 cap（正常 ¥120），
 *       仅平台标 BASELINE_UNCALIBRATED 待运营校准；
 *     · 已校准正常批（qty ≥ baselineBatchQty，订单单位「件」）：封顶 ¥120.00；
 *     · 已校准低批（qty < baseline，无论 watch 还是 suspicious）：单批封顶统一为 ¥60.00（≈固定换线费）；
 *       watch（≥50%）与 suspicious（<50%）仅保留为平台观察标签/低置信度分级，不再影响 cap；
 *     · 同商品同规格 7 天内多个候选批（已校准：多个低批；未校准：多个已完成且有可信成本/收入的批）→ 仅平台标
 *       SUSPECTED_SPLIT，仅作监督观察；不单独降低 cap（仅 calibrated suspicious 降 cap），不阻断；
 * - 拆单：suspicious 档拆单不再多赚（2×¥60=合并正常批 ¥120，且多耗额度）；watch 档不降 cap 为 R2 为避免
 *   轻微低于中位数即重罚的取舍，拆批仅由 SUSPECTED_SPLIT 供平台监督；
 * - V2-R2 无凭证不补：仅 costEvidence.status === 'verified'（平台已核验，且商家未被暂停自报成本）的批次自报成本
 *   才可作为保底基数（source='verified-evidence'）；目录/参考/参数成本仅作展示、平台估算与指标，不再作为可补基数；
 *   auto_passed 只是自动核对建议（待平台人工确认），不是已核验；未提交凭证 → COST_EVIDENCE_REQUIRED（补贴 0）；
 *   待核验/自动通过未确认 → COST_UNVERIFIED（补贴 0，完工快照锁定收入/数量/固定费/封顶/证据状态，平台核验通过后
 *   按完工锁定快照一次性补算，用核验通过的批次成本，cap 按当时档位、不因完工后改成本变化）；驳回 → COST_REJECTED；
 *   受限 → COST_RESTRICTED；
 * - 结算锁定：已完工批次的 economicsSnapshot 为锁定口径（见 production-api），本模块的
 *   economicsFromSnapshot 只在「快照后发生退款」时按有效来源重算，且补贴只降不升、不高于原锁定额；
 * - 全部为本地演示记账，不真实打款/补贴。
 *
 * 稳定的 reason 代码：
 *   ELIGIBLE / NOT_DONE / QTY_INVALID / COST_MISSING / COST_UNVERIFIED / COST_REJECTED / NO_REVENUE / OUT_OF_YEAR / OUT_OF_QUOTA
 *   （SCALE_BATCH 为 v1 旧口径，v2 不再产生，仅保留文案兼容）
 */
import { orderTaskKey } from './production.js';
import { baselineForProduct, INDUSTRY_BASELINE_META } from './industry-batch-baselines.js';

export const SMALL_BATCH_POLICY = {
  version: 'small-batch-guarantee-v3',
  annualGuaranteedBatches: 13, // 每自然年前 13 个合格完工批
  setupFeeCents: 6000, // 每批固定换线/清场/首件质检成本 ¥60.00（可按 batch.setupFeeCents 覆盖）
  perBatchGuaranteeCapCents: 12000, // 正常批（qty ≥ 行业基线）单批封顶 ¥120.00
  lowBatchGuaranteeCapCents: 6000, // 低批（qty < 行业基线）单批封顶 ¥60.00
  splitWindowDays: 7, // 同商品同规格多个低批的观察窗口
  splitMinLowBatches: 2, // 窗口内低批数达到 2 → 仅平台标记 SUSPECTED_SPLIT
  watchMinRatio: 0.5, // 已校准：qty/baseline ≥50% 且 <100% → watch（不降 cap）
  suspiciousBelowRatio: 0.5, // 已校准：qty/baseline <50% → suspicious（cap ¥60）
};

export const ECONOMICS_PLATFORM_FLAGS = {
  lowBatch: 'LOW_BATCH_SUSPECT',
  lowBatchWatch: 'LOW_BATCH_WATCH',
  uncalibrated: 'BASELINE_UNCALIBRATED',
  suspectedSplit: 'SUSPECTED_SPLIT',
};

export const COST_EVIDENCE_TYPES = ['purchase-invoice', 'production-record', 'payroll', 'utility', 'third-party-audit', 'other'];
export const COST_EVIDENCE_TYPE_LABEL = {
  'purchase-invoice': '采购发票',
  'production-record': '生产记录 / 报工单',
  payroll: '工资 / 工时表',
  utility: '水电能耗单据',
  'third-party-audit': '第三方审计 / 核验报告',
  other: '其他凭证',
};
export const COST_EVIDENCE_STATUS_LABEL = { none: '未提交', pending: '待核验', auto_passed: '自动核对通过（待平台人工确认）', verified: '已核验', rejected: '已驳回' };

export const BATCH_ECONOMICS_REASON_LABEL = {
  ELIGIBLE: '合格批次·纳入保底',
  NOT_DONE: '未完工·不计入',
  QTY_INVALID: '计划数量无效·不计入',
  SCALE_BATCH: '（旧口径）规模批·v2 已取消数量悬崖',
  COST_MISSING: '缺成本·不发放补贴',
  COST_EVIDENCE_REQUIRED: '未提交成本凭证·不发放补贴（仅已核验批次成本可补）',
  COST_UNVERIFIED: '成本凭证待平台核验·暂不发放补贴（通过后按完工快照一次性补算）',
  COST_REJECTED: '成本证据已驳回·不发放补贴',
  COST_RESTRICTED: '自报成本受限·暂不发放补贴（仅平台已核验凭证可补）',
  NO_REVENUE: '无有效收入·不发放补贴',
  OUT_OF_YEAR: '非本年度批次·不计入',
  OUT_OF_QUOTA: '超出年度13批额度·不保底（建议集单合批）',
};

const isInt = (n) => typeof n === 'number' && Number.isFinite(n) && Number.isInteger(n);
const positiveOrNull = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
};
function positiveOr(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** Asia/Shanghai（UTC+8）自然年，与治理层 yearOf 同口径 */
export function yearOfShanghai(ms) {
  const n = Number(ms);
  const at = Number.isFinite(n) && n > 0 ? n : Date.now();
  return new Date(at + 8 * 3600000).getUTCFullYear();
}

/** 批次完工归年时间：completedAt（缺失用 updatedAt/createdAt） */
function batchCompletedTime(batch) {
  for (const key of ['completedAt', 'updatedAt', 'createdAt']) {
    const n = Number(batch && batch[key]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}

/** 来源 → 复合键（与生产端分桶键同一口径：userId|orderId） */
export function sourceOrderKey(source) {
  const s = source && typeof source === 'object' ? source : {};
  return orderTaskKey(s.sourceUserId || s.userId || '', s.orderId || '');
}

/** 退款判断：快照/来源级 refunded 标记，或 ctx.refundedOrderKeys（数组 / Set / 对象映射）命中复合键 */
export function isSourceRefunded(source, ctx) {
  if (!source || typeof source !== 'object') return false;
  if (source.refunded === true || source.canceled === true) return true;
  const keys = ctx && ctx.refundedOrderKeys;
  const key = source.orderKey || sourceOrderKey(source);
  const has = (bag, k) => (bag instanceof Set ? bag.has(k) : Array.isArray(bag) ? bag.indexOf(k) >= 0 : (bag && typeof bag === 'object' ? bag[k] === true : false));
  if (keys && has(keys, key)) return true;
  // 行级退款（兼容按订单行退款的新字段）：key|lineId 或 key|sourceLineId
  const lineKeys = ctx && ctx.refundedLineKeys;
  if (lineKeys) {
    const lineId = source.lineId ? String(source.lineId) : '';
    const sourceLineId = source.sourceLineId ? String(source.sourceLineId) : '';
    if (lineId && has(lineKeys, key + '|' + lineId)) return true;
    if (sourceLineId && has(lineKeys, key + '|' + sourceLineId)) return true;
  }
  return false;
}

/** 来源收入：sources[].lineTotalCents 之和；缺失按 qty×unitPriceCents 兜底；无有效来源收入=0 */
function revenueOfSources(sources) {
  let total = 0;
  let missing = 0;
  for (const s of (Array.isArray(sources) ? sources : [])) {
    if (!s || typeof s !== 'object') { missing += 1; continue; }
    const rawLt = s.lineTotalCents;
    const lt = rawLt === null || rawLt === undefined || rawLt === '' ? NaN : Number(rawLt);
    if (Number.isFinite(lt) && lt >= 0) { total += Math.round(lt); continue; }
    const rawUp = s.unitPriceCents;
    const rawQ = s.qty;
    const up = rawUp === null || rawUp === undefined || rawUp === '' ? NaN : Number(rawUp);
    const q = rawQ === null || rawQ === undefined || rawQ === '' ? NaN : Number(rawQ);
    if (Number.isFinite(up) && up >= 0 && Number.isFinite(q) && q >= 0) { total += Math.round(up * q); continue; }
    missing += 1;
  }
  return { revenueCents: Math.max(0, total), missingRevenueSources: missing };
}

/** 单个来源可归属收入（用于退款时按来源精确扣除） */
function revenueOfOneSource(s) {
  if (!s || typeof s !== 'object') return { revenueCents: 0, missing: true };
  const rawLt = s.lineTotalCents;
  const lt = rawLt === null || rawLt === undefined || rawLt === '' ? NaN : Number(rawLt);
  if (Number.isFinite(lt) && lt >= 0) return { revenueCents: Math.round(lt), missing: false };
  const up = Number(s.unitPriceCents);
  const q = Number(s.qty);
  if (Number.isFinite(up) && up >= 0 && Number.isFinite(q) && q >= 0) return { revenueCents: Math.round(up * q), missing: false };
  return { revenueCents: 0, missing: true };
}

/**
 * 成本可信解析（v3 · V2-R2 无凭证不补）：
 *   1) 仅当 costEvidence.status === 'verified'（平台已核验）、批次自报成本>0、商家未被暂停自报成本
 *      （ctx.restrictedMerchants）→ 作为保底基数（costSource='verified-evidence', costTrusted=true）；
 *   2) auto_passed 只是自动核对建议（待平台人工确认），不算已核验；pending/auto_passed → 不可信（unverified）；
 *   3) 驳回 → rejected；已核验但商家受限 → restricted；未提交凭证（无 costEvidence）→ missing（COST_EVIDENCE_REQUIRED）；
 *   4) 目录成本 / 同规格参考成本 / 自报未核验只作展示、平台估算与指标（displayCostSource/displayUnitCostCents），
 *      绝不再作为可补基数（unitCostCents=null, costTrusted=false）。
 * restrictedMerchants：数组 / Set / 对象映射（merchantId → true），由 API 层从 sxg:cost:risk 读取当前生效限制传入。
 */
export function resolveTrustedCost(batch, ctx = {}) {
  const b = batch && typeof batch === 'object' ? batch : {};
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  const productId = String(b.productId || '');
  const specKey = productId + '#' + String(b.specId || '');
  const evidence = b.costEvidence && typeof b.costEvidence === 'object' ? b.costEvidence : null;
  const rawStatus = evidence ? String(evidence.status || 'pending') : 'none';
  const merchantId = evidence ? String(evidence.merchantId || evidence.submittedBy || '') : '';
  const restrictedBag = c.restrictedMerchants;
  const isRestricted = Boolean(merchantId) && Boolean(restrictedBag) && (restrictedBag instanceof Set ? restrictedBag.has(merchantId) : Array.isArray(restrictedBag) ? restrictedBag.indexOf(merchantId) >= 0 : restrictedBag[merchantId] === true);
  const evidenceStatus = rawStatus === 'verified' && isRestricted ? 'restricted' : rawStatus;
  const evidenceType = evidence ? String(evidence.type || '') : '';
  const evidenceRefNo = evidence && evidence.referenceNo ? String(evidence.referenceNo) : '';
  const reportedCostCents = positiveOrNull(b.costCents);
  const catalogCost = c.costByProductId && Object.prototype.hasOwnProperty.call(c.costByProductId, productId) ? positiveOrNull(c.costByProductId[productId]) : null;
  const refMap = c.referenceCostByKey && typeof c.referenceCostByKey === 'object' ? c.referenceCostByKey : {};
  const referenceCost = positiveOrNull(refMap[specKey]) ?? positiveOrNull(c.referenceCostByProductId && c.referenceCostByProductId[productId]) ?? positiveOrNull(b.referenceCostCents);

  const displayCostSource = catalogCost !== null ? 'catalog' : referenceCost !== null ? 'reference' : reportedCostCents !== null ? 'reported-unverified' : 'none';
  const displayUnitCostCents = catalogCost !== null ? catalogCost : referenceCost !== null ? referenceCost : reportedCostCents !== null ? reportedCostCents : null;
  const base = { evidenceStatus, rawEvidenceStatus: rawStatus, evidenceType, evidenceRefNo, reportedCostCents, catalogCost, referenceCost, displayCostSource, displayUnitCostCents, evidenceMerchantId: merchantId, merchantRestrictedAtEval: isRestricted };
  // ① 唯一可信口径：平台已核验（verified）的批次成本 + 未受限
  if (reportedCostCents !== null && evidenceStatus === 'verified') {
    return { ...base, unitCostCents: reportedCostCents, costSource: 'verified-evidence', costTrusted: true };
  }
  // ② 其余一律不可作为保底基数（目录/参考仅展示/估算/指标）
  let source = 'missing';
  if (!evidence) source = 'missing';
  else if (evidenceStatus === 'rejected') source = 'rejected';
  else if (evidenceStatus === 'restricted') source = 'restricted';
  else source = 'unverified';
  return { ...base, unitCostCents: null, costSource: source, costTrusted: false };
}

/** 解析行业基线（R2 校准；ctx 可覆盖：baselineBatchQty 全局情景覆盖 / baselineByProductId[productId] / categoryByProductId[productId]） */
export function resolveBaseline(productId, ctx = {}, specId = '') {
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  const pid = String(productId || '');
  const byProduct = c.baselineByProductId && typeof c.baselineByProductId === 'object' ? c.baselineByProductId[pid] : undefined;
  const override = byProduct !== undefined && Number(byProduct) > 0 ? Number(byProduct) : (c.baselineBatchQty !== undefined && Number(c.baselineBatchQty) > 0 ? Number(c.baselineBatchQty) : null);
  const categoryId = c.categoryByProductId && typeof c.categoryByProductId === 'object' ? c.categoryByProductId[pid] : '';
  const resolved = baselineForProduct(pid, { categoryId, override, specId: specId === null || specId === undefined ? '' : String(specId) });
  return {
    industryId: resolved.industryId,
    industryName: resolved.industryName,
    medianBatchQty: resolved.medianBatchQty,
    medianUnit: resolved.medianUnit,
    orderUnit: resolved.orderUnit || '件',
    conversionFactor: resolved.conversionFactor,
    calibrated: resolved.calibrated === true,
    calibrationNote: resolved.calibrationNote || '',
    confidence: resolved.confidence || 'low',
    baselineBatchQty: resolved.calibrated === true ? resolved.baselineBatchQty : null,
    baselineUnit: resolved.calibrated === true ? '件' : resolved.medianUnit,
    baselineSource: resolved.source,
    baselineMapped: resolved.mapped,
    flags: Array.isArray(resolved.flags) ? resolved.flags : [],
  };
}

function flagsOf(calibrated, below, suspicious, suspectedSplit) {
  const flags = [];
  if (!calibrated) flags.push(ECONOMICS_PLATFORM_FLAGS.uncalibrated);
  else if (below) flags.push(suspicious ? ECONOMICS_PLATFORM_FLAGS.lowBatch : ECONOMICS_PLATFORM_FLAGS.lowBatchWatch);
  if (suspectedSplit) flags.push(ECONOMICS_PLATFORM_FLAGS.suspectedSplit);
  return flags;
}

/**
 * 单批保底经济核算（纯函数；对尚未锁定/迁移冻结的批次实时计算，也用于完工时生成快照）。
 * 若批次已有 v2 economicsSnapshot，请用 economicsFromSnapshot（只按退款调整，不改锁定额）。
 * @param {object} batch 生产批次
 * @param {object} ctx { year, now, annualIndex, priorDoneCount, costByProductId, referenceCostByKey, referenceCostByProductId,
 *                       baselineBatchQty?, baselineByProductId?, categoryByProductId?, refundedOrderKeys?, annualGuaranteedBatches?, setupFeeCents?, perBatchGuaranteeCapCents?, lowBatchGuaranteeCapCents? }
 */
export function computeBatchEconomics(batch, ctx = {}) {
  const b = batch && typeof batch === 'object' ? batch : {};
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  const policy = SMALL_BATCH_POLICY;
  const quotaLimit = positiveOr(c.annualGuaranteedBatches, policy.annualGuaranteedBatches);
  const setupDefault = positiveOr(c.setupFeeCents, policy.setupFeeCents);
  const normalCap = positiveOr(c.perBatchGuaranteeCapCents, policy.perBatchGuaranteeCapCents);
  const lowCap = positiveOr(c.lowBatchGuaranteeCapCents, policy.lowBatchGuaranteeCapCents);

  const status = String(b.status || '');
  const completedAt = batchCompletedTime(b);
  const explicitYear = Number.isFinite(Number(c.year)) ? Math.trunc(Number(c.year)) : null;
  const batchYear = completedAt > 0 ? yearOfShanghai(completedAt) : (explicitYear || yearOfShanghai(c.now || Date.now()));
  const year = explicitYear || batchYear;

  const hasExplicitIndex = Object.prototype.hasOwnProperty.call(c, 'annualIndex');
  let annualIndex;
  if (hasExplicitIndex) {
    const n = Number(c.annualIndex);
    annualIndex = Number.isFinite(n) ? Math.trunc(n) : 0;
  } else if (Number.isFinite(Number(c.priorDoneCount))) {
    annualIndex = Math.max(0, Math.trunc(Number(c.priorDoneCount))) + 1;
  } else {
    annualIndex = 1;
  }

  // —— 退款过滤（有效来源）——
  const allSources = Array.isArray(b.sources) ? b.sources.filter((s) => s && typeof s === 'object') : [];
  const activeSources = allSources.filter((s) => !isSourceRefunded(s, c));
  const refundedSources = allSources.filter((s) => isSourceRefunded(s, c));
  const hadRefund = refundedSources.length > 0;
  const refundedAll = allSources.length > 0 && activeSources.length === 0;
  const refundQty = refundedSources.reduce((sum, s) => sum + Math.max(0, Number(s.qty) || 0), 0);
  const refundRevenue = refundedSources.reduce((sum, s) => sum + revenueOfOneSource(s).revenueCents, 0);
  const { revenueCents, missingRevenueSources } = revenueOfSources(activeSources);
  const rawQty = Number.isFinite(Number(b.qty)) ? Number(b.qty) : 0;
  const qty = hadRefund ? (refundedAll ? 0 : Math.max(0, rawQty - refundQty)) : rawQty;

  // —— 成本可信解析 ——
  const cost = resolveTrustedCost(b, c);
  // costMissing：完全没有任何可用成本档案（无自报/目录/参考）；evidenceMissing：连成本凭证都未提交（V2-R2 → COST_EVIDENCE_REQUIRED）
  const costMissing = cost.displayCostSource === 'none';
  const evidenceMissing = cost.rawEvidenceStatus === 'none';
  const costUntrusted = !cost.costTrusted;
  const unitCostCents = cost.costTrusted ? cost.unitCostCents : null;

  // —— R2 行业基线校准分级 / 阶梯封顶 ——
  const baseline = resolveBaseline(b.productId, c, b.specId);
  const baselineCalibrated = baseline.calibrated === true && Number(baseline.baselineBatchQty) > 0;
  const baselineQty = baselineCalibrated ? Number(baseline.baselineBatchQty) : null;
  const validQty = Number.isFinite(qty) && qty > 0;
  const watchMinRatio = positiveOr(c.watchMinRatio, policy.watchMinRatio);
  const lowBatchRatio = baselineCalibrated && validQty ? qty / baselineQty : null;
  const belowIndustryBaseline = baselineCalibrated && validQty && qty < baselineQty;
  const lowBatchSuspicious = belowIndustryBaseline && lowBatchRatio < policy.suspiciousBelowRatio;
  const lowBatchWatch = belowIndustryBaseline && !lowBatchSuspicious;
  let lowBatchLevel = 'normal';
  if (!baselineCalibrated) lowBatchLevel = 'uncalibrated';
  else if (belowIndustryBaseline) lowBatchLevel = lowBatchSuspicious ? 'suspicious' : 'watch';
  // V2 纠偏：所有已校准低批（qty < 校准基线，无论 watch 还是 suspicious 观察标签）单批 cap 统一 ¥60；
  // 仅 qty ≥ 基线 normal 批（以及未校准不参与分级）按正常 cap ¥120。watch/suspicious 仅保留平台观察标签与置信度。
  const capCents = belowIndustryBaseline ? lowCap : normalCap;

  const setupFeeRaw = Number(b.setupFeeCents);
  const setupFeeCents = Number.isFinite(setupFeeRaw) && setupFeeRaw > 0 ? Math.round(setupFeeRaw) : setupDefault;
  // 保底前利润只对「成本可信」的批次有意义；成本不可信不编造净结果
  const variableCostCents = unitCostCents === null ? null : Math.round(qty * unitCostCents);
  const preSubsidyProfitCents = variableCostCents === null ? null : revenueCents - variableCostCents - setupFeeCents;

  let reason = 'ELIGIBLE';
  if (status !== 'done') reason = 'NOT_DONE';
  else if (refundedAll) reason = 'NO_REVENUE';
  else if (!isInt(qty) || qty <= 0) reason = 'QTY_INVALID';
  else if (costUntrusted) {
    if (cost.costSource === 'missing') reason = 'COST_EVIDENCE_REQUIRED';
    else if (cost.costSource === 'rejected') reason = 'COST_REJECTED';
    else if (cost.costSource === 'restricted') reason = 'COST_RESTRICTED';
    else reason = 'COST_UNVERIFIED';
  }
  else if (!(revenueCents > 0)) reason = 'NO_REVENUE';
  else if (batchYear !== year) reason = 'OUT_OF_YEAR';
  else if (!(annualIndex >= 1 && annualIndex <= quotaLimit)) reason = 'OUT_OF_QUOTA';

  const eligible = reason === 'ELIGIBLE';
  const lossNeedCents = preSubsidyProfitCents === null ? 0 : Math.max(0, -preSubsidyProfitCents);
  const subsidyCents = eligible ? Math.min(lossNeedCents, capCents) : 0;
  const capped = eligible && lossNeedCents > capCents;
  const netProfitCents = preSubsidyProfitCents === null ? null : preSubsidyProfitCents + subsidyCents;
  const guaranteedBreakEven = eligible && preSubsidyProfitCents !== null && preSubsidyProfitCents < 0 && netProfitCents !== null && netProfitCents >= 0;
  const uncoveredLossCents = status !== 'done' || netProfitCents === null ? 0 : Math.max(0, -netProfitCents);

  const sourceBreakdown = allSources.map((s) => {
    const one = revenueOfOneSource(s);
    return {
      orderKey: s.orderKey || sourceOrderKey(s),
      userId: String(s.sourceUserId || s.userId || ''),
      orderId: String(s.orderId || ''),
      lineId: String(s.lineId || ''),
      sourceLineId: String(s.sourceLineId || ''),
      qty: Math.max(0, Number(s.qty) || 0),
      revenueCents: one.revenueCents,
      missing: one.missing,
    };
  });

  return {
    policyVersion: policy.version,
    batchId: String(b.batchId || ''),
    productId: String(b.productId || ''),
    specId: String(b.specId || ''),
    title: String(b.title || ''),
    status,
    qty,
    originalQty: rawQty,
    refundedQty: hadRefund ? refundQty : 0,
    refundedRevenueCents: hadRefund ? refundRevenue : 0,
    refundAdjusted: false,
    year,
    batchYear,
    completedAt: completedAt || null,
    annualIndex,
    revenueCents,
    missingRevenueSources,
    unitCostCents,
    costSource: cost.costSource,
    costTrusted: cost.costTrusted,
    costMissing,
    costUntrusted,
    evidenceMissing,
    displayCostSource: cost.displayCostSource || 'none',
    displayUnitCostCents: cost.displayUnitCostCents ?? null,
    costEvidenceStatus: cost.evidenceStatus,
    costEvidenceRawStatus: cost.rawEvidenceStatus,
    costEvidenceType: cost.evidenceType,
    costEvidenceRefNo: cost.evidenceRefNo,
    costEvidenceMerchantId: cost.evidenceMerchantId,
    merchantRestrictedAtEval: cost.merchantRestrictedAtEval === true,
    reportedCostCents: cost.reportedCostCents,
    catalogCostCents: cost.catalogCost,
    referenceCostCents: cost.referenceCost,
    variableCostCents,
    setupFeeCents,
    preSubsidyProfitCents,
    rawSubsidyNeedCents: lossNeedCents,
    subsidyCents,
    netProfitCents,
    eligible,
    reason,
    reasonLabel: BATCH_ECONOMICS_REASON_LABEL[reason] || reason,
    guaranteedBreakEven,
    capped,
    uncoveredLossCents,
    // —— R2 行业基线校准分级与阶梯封顶（仅平台；商家 API 会剥离这些字段）——
    baselineCalibrated,
    batchBaselineQty: baselineQty,
    batchBaselineUnit: baselineCalibrated ? '件' : null,
    industryMedianBatchQty: baseline.medianBatchQty,
    industryMedianUnit: baseline.medianUnit,
    baselineConversionFactor: baselineCalibrated ? baseline.conversionFactor : null,
    baselineConfidence: baseline.confidence,
    baselineCalibrationNote: baseline.calibrationNote,
    baselineIndustryId: baseline.industryId,
    baselineIndustryName: baseline.industryName,
    baselineUnit: baseline.baselineUnit,
    baselineSource: baseline.baselineSource,
    lowBatchRatio: lowBatchRatio === null ? null : Math.round(lowBatchRatio * 10000) / 10000,
    lowBatchLevel,
    belowIndustryBaseline,
    lowBatch: belowIndustryBaseline,
    lowBatchWatch,
    lowBatchSuspicious,
    suspectedSplit: false,
    splitSuspect: false,
    relatedLowBatchIds: [],
    flags: flagsOf(baselineCalibrated, belowIndustryBaseline, lowBatchSuspicious, false),
    capCents,
    appliedCapCents: capCents,
    normalCapCents: normalCap,
    lowCapCents: lowCap,
    perBatchGuaranteeCapCents: normalCap,
    annualGuaranteedBatches: quotaLimit,
    sourceBreakdown,
    baselineDataset: { generatedAt: INDUSTRY_BASELINE_META.generatedAt, methodologyVersion: INDUSTRY_BASELINE_META.methodologyVersion, calibrationVersion: INDUSTRY_BASELINE_META.calibrationVersion || 'r2-unit-calibration-1' },
    demo: true,
  };
}

/** 语义别名：单批经济核算 */
export function economicsOfBatch(batch, ctx = {}) { return computeBatchEconomics(batch, ctx); }

/** 是否有可用的 v2 锁定快照 */
export function hasLockedSnapshot(batch) {
  const snap = batch && batch.economicsSnapshot;
  return Boolean(snap && typeof snap === 'object' && snap.policyVersion === SMALL_BATCH_POLICY.version);
}

/**
 * 从锁定快照派生当前经济结果（纯函数，不修改入参）：
 *   · 无退款、凭证状态未变 → 返回与快照逐字段一致的对象；
 *   · 快照后来源订单被退款 → 只剔除退款来源的收入与数量，补贴取 min(原锁定补贴, 重算应补, 锁定封顶)，只降不升；
 *   · 全额退款 → 有效收入 0 → NO_REVENUE、不补、不占额度；
 *   · 快照为「成本未核验」且该批次凭证现已驳回 → 派生口径标 COST_REJECTED（快照本身仍不可变）。
 */
export function economicsFromSnapshot(batch, ctx = {}) {
  const b = batch && typeof batch === 'object' ? batch : {};
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  const snap = b.economicsSnapshot && typeof b.economicsSnapshot === 'object' ? b.economicsSnapshot : null;
  if (!snap) return null;
  const row = JSON.parse(JSON.stringify(snap));
  const breakdown = Array.isArray(snap.sourceBreakdown) ? snap.sourceBreakdown : [];

  // R3：凭证被驳回时的派生口径（快照本身仍不可变）
  //   a) 锁定口径本来就是「未核验/未采用自报成本、未发补贴」，且当前凭证正是那一张被驳回 → 标 COST_REJECTED，不改任何金额；
  //   b) 锁定口径采用了该批次自报成本（verified-evidence），而平台随后驳回同一张凭证（核验虚报/自动通过后被人工否决）
  //      → 派生撤销自报成本带来的保底：eligible=false / COST_REJECTED / subsidy=0 / 净结果回到保底前；
  //      （必须是同一张凭证引用号；完工后另交的新凭证被驳回不影响历史已锁定补贴）
  const curEvidence = b.costEvidence && typeof b.costEvidence === 'object' ? b.costEvidence : null;
  const curRejected = Boolean(curEvidence && curEvidence.status === 'rejected');
  const sameEvidenceRef = Boolean(curEvidence) && String(curEvidence.referenceNo || '') === String(snap.costEvidenceRefNo || '');
  if (curRejected && sameEvidenceRef && row.reason === 'COST_UNVERIFIED') {
    row.reason = 'COST_REJECTED';
    row.reasonLabel = BATCH_EVIDENCE_REJECT_LABEL;
    row.costEvidenceStatus = 'rejected';
    row.evidenceRejected = true;
  } else if (curRejected && sameEvidenceRef && snap.costSource === 'verified-evidence' && snap.costTrusted === true) {
    row.evidenceRevoked = true;
    row.costEvidenceStatus = 'rejected';
    row.costTrusted = false;
    row.eligible = false;
    row.reason = 'COST_REJECTED';
    row.reasonLabel = BATCH_EVIDENCE_REJECT_LABEL;
    row.subsidyCents = 0;
    row.rawSubsidyNeedCents = 0;
    row.capped = false;
    row.guaranteedBreakEven = false;
    row.netProfitCents = row.preSubsidyProfitCents;
    row.uncoveredLossCents = row.netProfitCents === null ? 0 : Math.max(0, -row.netProfitCents);
    row.revokedSubsidyCents = Math.max(0, Number(snap.subsidyCents) || 0);
  }

  const refunded = breakdown.filter((item) => isSourceRefunded({ orderKey: item.orderKey, userId: item.userId, orderId: item.orderId, lineId: item.lineId || '', sourceLineId: item.sourceLineId || '' }, c));
  if (!refunded.length) return row;

  const refundedRevenue = refunded.reduce((sum, item) => sum + Math.max(0, Number(item.revenueCents) || 0), 0);
  const refundedQty = refunded.reduce((sum, item) => sum + Math.max(0, Number(item.qty) || 0), 0);
  const effRevenue = Math.max(0, Math.round(Number(row.revenueCents) || 0) - refundedRevenue);
  const effQty = Math.max(0, Math.round(Number(row.qty) || 0) - refundedQty);
  const lockedSubsidy = Math.max(0, Math.round(Number(snap.subsidyCents) || 0));
  const cap = Math.max(0, Math.round(Number(snap.capCents) || 0));
  const setup = Math.max(0, Math.round(Number(snap.setupFeeCents) || 0));
  const lockedTrusted = snap.costTrusted === true && Number.isFinite(Number(snap.unitCostCents));

  row.refundAdjusted = true;
  row.refundedQty = refundedQty;
  row.refundedRevenueCents = refundedRevenue;
  row.refundedOrderKeys = Array.from(new Set(refunded.map((item) => item.orderKey)));
  row.lockedSubsidyCents = lockedSubsidy;
  row.originalQty = snap.qty;
  row.originalRevenueCents = snap.revenueCents;
  row.qty = effQty;
  row.revenueCents = effRevenue;
  row.variableCostCents = lockedTrusted ? Math.round(effQty * Number(snap.unitCostCents)) : null;
  row.preSubsidyProfitCents = row.variableCostCents === null ? null : effRevenue - row.variableCostCents - setup;

  if (effRevenue <= 0 || effQty <= 0) {
    row.eligible = false;
    row.reason = 'NO_REVENUE';
    row.reasonLabel = BATCH_ECONOMICS_REASON_LABEL.NO_REVENUE;
    row.subsidyCents = 0;
    row.rawSubsidyNeedCents = 0;
    row.capped = false;
    row.guaranteedBreakEven = false;
    row.netProfitCents = row.preSubsidyProfitCents;
    row.uncoveredLossCents = row.netProfitCents === null ? 0 : Math.max(0, -row.netProfitCents);
    return row;
  }

  const pre = row.preSubsidyProfitCents;
  if (snap.reason === 'ELIGIBLE' && snap.eligible === true && lockedTrusted && !row.evidenceRevoked) {
    // 锁定资格保留；退款只可能扩大亏损需求，补贴取「原锁定额 / 重算应补 / 封顶」三者最小 —— 绝不因退款增加
    const need = pre === null ? 0 : Math.max(0, -pre);
    const subsidy = Math.min(lockedSubsidy, need, cap);
    row.subsidyCents = subsidy;
    row.rawSubsidyNeedCents = need;
    row.capped = need > cap;
    row.eligible = true;
    row.reason = 'ELIGIBLE';
    row.reasonLabel = BATCH_ECONOMICS_REASON_LABEL.ELIGIBLE;
    row.netProfitCents = pre === null ? null : pre + subsidy;
    row.guaranteedBreakEven = pre !== null && pre < 0 && row.netProfitCents !== null && row.netProfitCents >= 0;
    row.uncoveredLossCents = row.netProfitCents === null ? 0 : Math.max(0, -row.netProfitCents);
  } else {
    // 原本就不合格（超额度/成本不可信等）：补贴恒为 0，只更新有效收入/数量与净结果展示
    row.subsidyCents = 0;
    row.eligible = false;
    row.netProfitCents = pre === null ? null : pre;
    row.uncoveredLossCents = row.netProfitCents === null ? 0 : Math.max(0, -row.netProfitCents);
  }
  return row;
}
const BATCH_EVIDENCE_REJECT_LABEL = BATCH_ECONOMICS_REASON_LABEL.COST_REJECTED;

/**
 * 平台核验通过后一次性补算（纯函数）：仅用于完工快照因「pending 证据、无目录/参考成本」而锁定为
 * COST_UNVERIFIED 的批次；用快照锁定的数量 / 收入 / 固定费 / 封顶 + 已核验单位成本重算一次。
 * 调用方负责保证只调用一次（快照 supplementedAt / 证据已核验即不再进入）。
 */
export function supplementSnapshotWithVerifiedCost(snapshot, verifiedUnitCostCents, options = {}) {
  const snap = snapshot && typeof snapshot === 'object' ? snapshot : null;
  if (!snap) return null;
  const unitCost = positiveOrNull(verifiedUnitCostCents);
  if (unitCost === null) return null;
  const opts = options && typeof options === 'object' ? options : {};
  const policy = SMALL_BATCH_POLICY;
  const quotaLimit = positiveOr(opts.annualGuaranteedBatches, policy.annualGuaranteedBatches);
  const annualIndex = Math.max(0, Math.trunc(Number(opts.annualIndex) || 0));
  const qty = Math.max(0, Math.round(Number(snap.qty) || 0));
  const revenue = Math.max(0, Math.round(Number(snap.revenueCents) || 0));
  const setup = Math.max(0, Math.round(Number(snap.setupFeeCents) || 0));
  const cap = Math.max(0, Math.round(Number(snap.capCents) || 0));
  const variable = Math.round(qty * unitCost);
  const pre = revenue - variable - setup;
  const need = Math.max(0, -pre);
  let reason = 'ELIGIBLE';
  if (!(annualIndex >= 1 && annualIndex <= quotaLimit)) reason = 'OUT_OF_QUOTA';
  else if (!(qty > 0)) reason = 'QTY_INVALID';
  else if (!(revenue > 0)) reason = 'NO_REVENUE';
  const eligible = reason === 'ELIGIBLE';
  const subsidy = eligible ? Math.min(need, cap) : 0;
  const net = pre + subsidy;
  const at = Number(opts.at) || Date.now();
  return {
    ...snap,
    unitCostCents: unitCost,
    reportedCostCents: null,
    costSource: 'verified-evidence',
    costTrusted: true,
    costMissing: false,
    costUntrusted: false,
    evidenceMissing: false,
    displayCostSource: 'verified-evidence',
    displayUnitCostCents: unitCost,
    costEvidenceStatus: 'verified',
    variableCostCents: variable,
    preSubsidyProfitCents: pre,
    rawSubsidyNeedCents: need,
    subsidyCents: subsidy,
    capped: eligible && need > cap,
    netProfitCents: net,
    eligible,
    reason,
    reasonLabel: BATCH_ECONOMICS_REASON_LABEL[reason] || reason,
    guaranteedBreakEven: eligible && pre < 0 && net >= 0,
    uncoveredLossCents: Math.max(0, -net),
    annualIndex: eligible ? annualIndex : 0,
    supplementedAt: at,
    supplementedBy: String(opts.by || ''),
    supplement: {
      kind: 'verified-cost-once',
      fromReason: snap.reason,
      fromSubsidyCents: snap.subsidyCents || 0,
      toSubsidyCents: subsidy,
      verifiedUnitCostCents: unitCost,
      annualIndex: eligible ? annualIndex : 0,
      at,
      by: String(opts.by || ''),
    },
  };
}

/**
 * 同商品同规格、completedAt 相差不超过 splitWindowDays 的多个候选批 → 仅平台疑似拆批标记（纯函数，返回新数组）
 * R2：已校准商品只看「低于校准基线」的批次（watch/suspicious）；未校准商品仍可检测同规格短窗多批（仅观察，不降 cap）。
 */
export function markSplitSuspects(rows, windowDays = SMALL_BATCH_POLICY.splitWindowDays) {
  const list = (Array.isArray(rows) ? rows : []).map((row) => ({ ...row }));
  const windowMs = Math.max(1, Number(windowDays) || SMALL_BATCH_POLICY.splitWindowDays) * 86400000;
  const splitCandidate = (row) => {
    if (!row || row.status !== 'done' || !(Number(row.qty) > 0) || row.costTrusted !== true || !(Number(row.revenueCents) > 0) || !(Number(row.completedAt) > 0)) return false;
    if (row.baselineCalibrated === true) return row.belowIndustryBaseline === true;
    return true; // 未校准：无可比基线，但同规格短窗多批仍可作拆批观察（不降 cap）
  };
  for (const row of list) {
    const baseFlags = (Array.isArray(row.flags) ? row.flags : []).filter((f) => f !== ECONOMICS_PLATFORM_FLAGS.suspectedSplit);
    if (!splitCandidate(row)) {
      row.suspectedSplit = false;
      row.splitSuspect = false;
      row.relatedLowBatchIds = [];
      row.flags = baseFlags;
      continue;
    }
    const related = list.filter((other) => other !== row && splitCandidate(other) && String(other.productId) === String(row.productId) && String(other.specId) === String(row.specId) && Math.abs(Number(other.completedAt) - Number(row.completedAt)) <= windowMs);
    const suspected = related.length >= 1;
    row.suspectedSplit = suspected;
    row.splitSuspect = suspected;
    row.relatedLowBatchIds = suspected ? related.map((other) => String(other.batchId)) : [];
    row.flags = suspected ? [...baseFlags, ECONOMICS_PLATFORM_FLAGS.suspectedSplit] : baseFlags;
  }
  return list;
}

/** 给单个待冻结批次判断是否已落入疑似拆批窗口（用现有批次 + 本批） */
export function evaluateSplitSuspectForBatch(batch, existingBatches, ctx = {}) {
  const self = computeBatchEconomics(batch, ctx);
  const others = (Array.isArray(existingBatches) ? existingBatches : []).filter((b) => b && b.batchId !== batch.batchId && b.status === 'done');
  const rows = [self, ...others.map((b) => {
    if (hasLockedSnapshot(b)) return economicsFromSnapshot(b, ctx);
    return computeBatchEconomics(b, { ...ctx, year: yearOfShanghai(batchCompletedTime(b) || Number(batch.completedAt) || Date.now()), annualIndex: 0 });
  })];
  // 标记时只关心低批的 product/spec/completedAt/costTrusted/revenue/qty，不需要彼此的年度名额
  const marked = markSplitSuspects(rows);
  const mine = marked[0];
  return { suspectedSplit: mine.suspectedSplit === true, relatedLowBatchIds: mine.relatedLowBatchIds || [] };
}

/**
 * 年度保底汇总（纯函数；只统计目标自然年 status==='done' 的批次）
 * - 已锁定（v2 snapshot）的批次用锁定口径（economicsFromSnapshot，只受退款向下调整）；
 * - 未锁定的 done 批次实时核算（用于单元测试 / 迁移前预览），按 completedAt 升序编号；
 * - 自动对明细行标记 SUSPECTED_SPLIT（仅平台字段）；
 * - usedQuota = 最终仍 eligible 的批次数（全额退款后失效的批次不占额度；OUT_OF_QUOTA 不占）。
 */
export function summarizeAnnualGuarantee(batches, ctx = {}) {
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  const policy = SMALL_BATCH_POLICY;
  const year = Number.isFinite(Number(c.year)) ? Math.trunc(Number(c.year)) : yearOfShanghai(c.now || Date.now());
  const quota = policy.annualGuaranteedBatches;
  const all = Array.isArray(batches) ? batches.filter((b) => b && typeof b === 'object') : [];
  const doneInYear = all
    .filter((b) => b.status === 'done' && (batchCompletedTime(b) > 0 ? yearOfShanghai(batchCompletedTime(b)) : year) === year)
    .map((b) => ({ batch: b, time: batchCompletedTime(b), id: String(b.batchId || '') }))
    .sort((a, b) => (a.time - b.time) || a.id.localeCompare(b.id));

  const structuralReasons = new Set(['NOT_DONE', 'QTY_INVALID', 'COST_MISSING', 'COST_EVIDENCE_REQUIRED', 'COST_UNVERIFIED', 'COST_REJECTED', 'COST_RESTRICTED', 'NO_REVENUE', 'OUT_OF_YEAR']);
  let qualifyingUsed = 0;
  const details = [];
  doneInYear.forEach((entry, ordinal) => {
    if (hasLockedSnapshot(entry.batch)) {
      const row = economicsFromSnapshot(entry.batch, { ...c, year });
      row.doneOrdinal = ordinal + 1;
      if (Number(row.annualIndex) >= 1 && row.annualIndex <= quota) qualifyingUsed = Math.max(qualifyingUsed, Number(row.annualIndex) || 0);
      details.push(row);
      return;
    }
    const prelim = computeBatchEconomics(entry.batch, { ...c, year, annualIndex: 1 });
    let index = 0;
    if (!structuralReasons.has(prelim.reason)) {
      qualifyingUsed += 1;
      index = qualifyingUsed;
    }
    const eco = computeBatchEconomics(entry.batch, { ...c, year, annualIndex: index });
    eco.doneOrdinal = ordinal + 1;
    details.push(eco);
  });
  const marked = markSplitSuspects(details);

  const eligible = marked.filter((d) => d.eligible);
  const sum = (arr, fn) => arr.reduce((s, x) => s + (Number.isFinite(Number(fn(x))) ? Number(fn(x)) : 0), 0);
  const finite = (v) => typeof v === 'number' && Number.isFinite(v);
  const outOfQuotaCount = marked.filter((d) => d.reason === 'OUT_OF_QUOTA').length;
  const costMissingCount = marked.filter((d) => d.costMissing === true).length;
  const costUntrustedCount = marked.filter((d) => d.reason === 'COST_UNVERIFIED' || d.reason === 'COST_REJECTED' || d.reason === 'COST_RESTRICTED' || d.reason === 'COST_EVIDENCE_REQUIRED').length;
  const noRevenueCount = marked.filter((d) => d.reason === 'NO_REVENUE').length;
  return {
    policy,
    year,
    quota,
    doneBatchCount: marked.length,
    eligibleCount: eligible.length,
    usedQuota: eligible.length,
    remainingQuota: Math.max(0, quota - eligible.length),
    totalSubsidyCents: sum(eligible, (d) => d.subsidyCents),
    totalNetProfitCents: sum(marked.filter((d) => finite(d.netProfitCents)), (d) => d.netProfitCents),
    totalEligibleNetProfitCents: sum(eligible, (d) => d.netProfitCents),
    totalPreSubsidyProfitCents: sum(marked.filter((d) => finite(d.preSubsidyProfitCents)), (d) => d.preSubsidyProfitCents),
    totalRevenueCents: sum(marked, (d) => d.revenueCents),
    totalVariableCostCents: sum(marked.filter((d) => finite(d.variableCostCents)), (d) => d.variableCostCents),
    totalSetupFeeCents: sum(marked, (d) => d.setupFeeCents),
    guaranteedBreakEvenCount: eligible.filter((d) => d.guaranteedBreakEven).length,
    cappedCount: eligible.filter((d) => d.capped).length,
    uncoveredLossCents: sum(marked, (d) => d.uncoveredLossCents),
    costMissingCount,
    costUntrustedCount,
    noRevenueCount,
    scaleBatchCount: 0, // v2 取消规模批悬崖：保留字段以兼容旧页面读取
    outOfQuotaCount,
    lowBatchCount: marked.filter((d) => d.baselineCalibrated === true && d.belowIndustryBaseline === true).length,
    watchBatchCount: marked.filter((d) => d.lowBatchLevel === 'watch').length,
    suspiciousLowBatchCount: marked.filter((d) => d.lowBatchLevel === 'suspicious').length,
    uncalibratedBatchCount: marked.filter((d) => d.baselineCalibrated === false).length,
    suspectedSplitCount: marked.filter((d) => d.suspectedSplit === true).length,
    refundAdjustedCount: marked.filter((d) => d.refundAdjusted === true).length,
    batches: marked,
    demoNotice: '小批保底为本地演示记账（不真实打款/补贴）：固定换线费默认 ¥60/批，自然年前 13 个合格完工批受保；无凭证不补——仅平台已核验（verified）的批次成本可补，目录/参考成本只作展示与指标；已校准且低于基线的低批单批封顶 ¥60，正常批 ¥120；取消 / 未完工 / 无收入 / 未核验或驳回凭证不补、不占额度；待核验凭证完工先锁定快照，平台核验通过后按快照一次性补算。',
  };
}

export default {
  SMALL_BATCH_POLICY,
  ECONOMICS_PLATFORM_FLAGS,
  COST_EVIDENCE_TYPES,
  COST_EVIDENCE_TYPE_LABEL,
  COST_EVIDENCE_STATUS_LABEL,
  BATCH_ECONOMICS_REASON_LABEL,
  computeBatchEconomics,
  economicsOfBatch,
  economicsFromSnapshot,
  hasLockedSnapshot,
  supplementSnapshotWithVerifiedCost,
  markSplitSuspects,
  evaluateSplitSuspectForBatch,
  resolveTrustedCost,
  resolveBaseline,
  isSourceRefunded,
  sourceOrderKey,
  summarizeAnnualGuarantee,
  yearOfShanghai,
};
