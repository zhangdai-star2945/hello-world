#!/usr/bin/env node
/**
 * 制度 B · 小批保底计划 v2（网页端）回归（2026-12-24 激励纠偏）
 * 覆盖：SMALL_BATCH_POLICY v2 常量；成本可信解析（已核验证据 / 目录 / 同规格参考 / 未核验 / 驳回）；
 *       单批 economics（盈利/亏损/阶梯封顶 ¥120 vs ¥60/缺成本/未核验/无收入/退款来源剔除/无 >50 悬崖/跨年/序号边界）；
 *       summarizeAnnualGuarantee（13/14 批、取消不占、不可信成本不占、跨年重置、上海时区、并列稳定排序、疑似拆批标记）；
 *       锁定快照 economicsFromSnapshot（无退款逐字段一致 / 退款补贴只降不升 / 全额退款 NO_REVENUE）；一次性补算纯函数；
 *       production-api getOverview.economics（商家可见口径净化）/ completeBatch 锁定快照 / 旧批首次读取冻结迁移 / 完工后改成本不改补贴。
 * 全部为本地演示口径，不真实打款/补贴。双账号撞号、成本凭证核验 UI 等专项见 tools/production-integrity-check.mjs。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function fakeStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear(), key: (i) => Array.from(m.keys())[i] ?? null, get length() { return m.size; } };
}
globalThis.localStorage = fakeStorage(); globalThis.sessionStorage = fakeStorage();
const econ = await import('../src/js/core/production-economics.js');
const {
  SMALL_BATCH_POLICY: POLICY, computeBatchEconomics: rawCalc, economicsFromSnapshot, hasLockedSnapshot,
  supplementSnapshotWithVerifiedCost, markSplitSuspects, resolveTrustedCost, summarizeAnnualGuarantee: rawSummarize, yearOfShanghai,
} = econ;
const baselineMod = await import('../src/js/core/industry-batch-baselines.js');
const mockMod = await import('../src/js/api/mock-api.js'); const api = mockMod.default; mockMod.setNetworkDelay(0, 1);
const productionApi = (await import('../src/js/api/production-api.js')).default;
const adminApi = (await import('../src/js/api/product-admin-api.js')).default;
const costAuditApi = await import('../src/js/api/cost-audit-api.js');
let pass = 0; let fail = 0; const failures = [];
function check(name, cond, detail = '') { if (cond) { pass += 1; return; } fail += 1; failures.push({ name, detail: String(detail).slice(0, 700) }); console.log('✗ ' + name + (detail ? ' → ' + String(detail).slice(0, 420) : '')); }
function section(t) { console.log('\n— ' + t); }
const clone = (v) => JSON.parse(JSON.stringify(v));
const T = (y, m, d, h = 12) => Date.UTC(y, m - 1, d, h - 8, 0, 0); // Asia/Shanghai 当地 h:00
let seq = 0;
function mk(over = {}) {
  seq += 1;
  return { batchId: 'B' + String(seq).padStart(2, '0'), productId: 'p-x', specId: 's-1', title: '测试批次', status: 'done', qty: 10, sources: [{ orderId: 'O' + seq, userId: 'u-a', qty: 10, lineTotalCents: 10000 }], completedAt: T(2026, 1, 10 + (seq % 18), 10), createdAt: T(2026, 1, 1), updatedAt: T(2026, 1, 10 + (seq % 18), 10), ...over };
}
const CTX = { year: 2026, costByProductId: { 'p-x': 1000 }, now: T(2026, 12, 24) };
/**
 * v3 测试适配：v3 仅「平台已核验（verified）」的批次成本可补；旧纯函数用例多数用目录成本（ctx.costByProductId）
 * 代表「已核验的批次单位成本」。这里对未显式给出 costCents/costEvidence 的测试批次，把 ctx.costByProductId
 * 作为已核验的批次自报成本注入（costEvidence.status='verified'）→ 原有数值断言继续有效；显式给出
 * costCents/costEvidence 的用例（未核验/驳回/缺失/目录兜底等）不注入，按 v3 新口径验证。
 */
function injectVerified(batch, ctx = {}) {
  const b = batch && typeof batch === 'object' ? batch : {};
  const hasExplicit = Object.prototype.hasOwnProperty.call(b, 'costCents') || Object.prototype.hasOwnProperty.call(b, 'costEvidence');
  const ctxCost = ctx && ctx.costByProductId ? Number(ctx.costByProductId[b.productId]) : NaN;
  if (!hasExplicit && Number.isFinite(ctxCost) && ctxCost > 0) {
    return { ...b, costCents: ctxCost, costEvidence: { type: 'purchase-invoice', referenceNo: 'VERIFIED-' + (b.batchId || 'B'), status: 'verified', merchantId: 'u-a' } };
  }
  return b;
}
function calc(batch, ctx = {}) { return rawCalc(injectVerified(batch, ctx), ctx); }
function summarize(batches, ctx = {}) { return rawSummarize((Array.isArray(batches) ? batches : []).map((x) => injectVerified(x, ctx)), ctx); }
/** 情景覆盖：把 p-x 的基线设为 10 → qty 10 为「正常批」（封顶 ¥120）；不覆盖时 p-x 未映射走默认兜底 baseline 8500 → qty 10 为「低批」（封顶 ¥60） */
const NORMAL = { ...CTX, baselineByProductId: { 'p-x': 10 } };
const P3006 = { year: 2026, costByProductId: { 'p-3006': 10200 }, now: T(2026, 12, 24) }; // 真实映射：p-3006 基线 275

/* ============================================================ 1. 政策常量 ============================================================ */
section('1. 政策常量与导出（v2）');
check('SMALL_BATCH_POLICY.version=small-batch-guarantee-v3', POLICY.version === 'small-batch-guarantee-v3');
check('政策常量：annualGuaranteedBatches=13 / setupFeeCents=6000 / perBatchGuaranteeCapCents=12000 / lowBatchGuaranteeCapCents=6000', POLICY.annualGuaranteedBatches === 13 && POLICY.setupFeeCents === 6000 && POLICY.perBatchGuaranteeCapCents === 12000 && POLICY.lowBatchGuaranteeCapCents === 6000);
check('v2 取消 >50 悬崖：smallBatchMaxQty 未定义；splitWindowDays=7 / splitMinLowBatches=2', POLICY.smallBatchMaxQty === undefined && POLICY.splitWindowDays === 7 && POLICY.splitMinLowBatches === 2);
check('导出 computeBatchEconomics / economicsFromSnapshot / supplementSnapshotWithVerifiedCost / markSplitSuspects / summarizeAnnualGuarantee / yearOfShanghai 均为函数', [calc, economicsFromSnapshot, supplementSnapshotWithVerifiedCost, markSplitSuspects, summarize, yearOfShanghai].every((f) => typeof f === 'function'));
check('平台标记常量：LOW_BATCH_SUSPECT / SUSPECTED_SPLIT', econ.ECONOMICS_PLATFORM_FLAGS.lowBatch === 'LOW_BATCH_SUSPECT' && econ.ECONOMICS_PLATFORM_FLAGS.suspectedSplit === 'SUSPECTED_SPLIT');
check('证据类型 6 种 & 状态文案：pending 待核验 / verified 已核验 / rejected 已驳回', econ.COST_EVIDENCE_TYPES.length === 6 && econ.COST_EVIDENCE_STATUS_LABEL.pending === '待核验' && econ.COST_EVIDENCE_STATUS_LABEL.verified === '已核验' && econ.COST_EVIDENCE_STATUS_LABEL.rejected === '已驳回');
check('R2 基线校准：p-3006 映射 solder-paste / 原始中位 275 kg/批 / 规格 500g/罐 → 每件 0.5kg → 校准基线 550 件（calibrated=true/confidence=high）', (() => { const r = baselineMod.baselineForProduct('p-3006', { specId: 's-t4-500' }); return r.baselineBatchQty === 550 && r.medianBatchQty === 275 && r.conversionFactor === 0.5 && r.calibrated === true && r.confidence === 'high' && r.industryId === 'solder-paste' && /kg/.test(r.medianUnit); })());
check('R2 未校准：p-1002（规格仅写 4/8 盒装，无净重）→ calibrated=false / baselineBatchQty=null / conversionFactor=null / medianBatchQty=50400 保留 / flags=[BASELINE_UNCALIBRATED]', (() => { const r = baselineMod.baselineForProduct('p-1002', { specId: 's-4box' }); return r.calibrated === false && r.baselineBatchQty === null && r.conversionFactor === null && r.medianBatchQty === 50400 && r.flags.includes('BASELINE_UNCALIBRATED') && r.confidence === 'low'; })());
check('R2 校准字段齐全：每商品均含 industryId/medianBatchQty/medianUnit/orderUnit/conversionFactor/calibrated/calibrationNote/confidence/baselineBatchQty', Object.values(baselineMod.PRODUCT_INDUSTRY_MAP).every((p) => p.industryId && p.medianBatchQty > 0 && p.medianUnit && p.orderUnit === '件' && (p.conversionFactor === null || p.conversionFactor > 0) && typeof p.calibrated === 'boolean' && typeof p.calibrationNote === 'string' && p.calibrationNote.length > 0 && p.confidence && (p.calibrated ? p.baselineBatchQty > 0 : p.baselineBatchQty === null)));
check('行业基线模块保留来源与生成日期：20 行业中位/26 商品映射/每行业含 sources.url', baselineMod.INDUSTRY_BATCH_BASELINES.length === 20 && Object.keys(baselineMod.PRODUCT_INDUSTRY_MAP).length === 26 && baselineMod.INDUSTRY_BASELINE_META.generatedAt.startsWith('2026-12-24') && baselineMod.INDUSTRY_BATCH_BASELINES.every((i) => i.sources.length > 0 && i.sources.every((s) => s.url && s.title)));

/* ============================================================ 2. 单批经济核算 ============================================================ */
section('2. 单批经济核算：成本可信 / 阶梯封顶 / 正常盈利 / 亏损补足 / 缺成本');
let b = calc(mk({ sources: [{ orderId: 'O1', userId: 'u-a', qty: 10, lineTotalCents: 10000 }] }), CTX);
check('低批（qty 10 < 默认兜底 8500）用目录成本 1000：rev=10000/variable=10000/setup=6000/pre=−6000', b.revenueCents === 10000 && b.unitCostCents === 1000 && b.variableCostCents === 10000 && b.setupFeeCents === 6000 && b.preSubsidyProfitCents === -6000);
check('低批：eligible=true/reason=ELIGIBLE/subsidy=6000/net=0/guaranteedBreakEven=true/capped=false/uncoveredLoss=0/annualIndex=1', b.eligible === true && b.reason === 'ELIGIBLE' && b.subsidyCents === 6000 && b.netProfitCents === 0 && b.guaranteedBreakEven === true && b.capped === false && b.uncoveredLossCents === 0 && b.annualIndex === 1);
check('R2 未校准（p-x 无映射/无规格换算）：baselineCalibrated=false/batchBaselineQty=null/lowBatchLevel=uncalibrated/belowIndustryBaseline=false/flags=[BASELINE_UNCALIBRATED]/capCents=12000（不降 cap）', b.baselineCalibrated === false && b.batchBaselineQty === null && b.lowBatchLevel === 'uncalibrated' && b.belowIndustryBaseline === false && b.lowBatch === false && b.flags.length === 1 && b.flags[0] === 'BASELINE_UNCALIBRATED' && b.capCents === 12000 && b.lowCapCents === 6000 && b.normalCapCents === 12000 && b.industryMedianBatchQty === 8500);
check('v3 已核验批次成本来源：costSource=verified-evidence/costTrusted=true/costMissing=false/policyVersion=v3/demo=true', b.costSource === 'verified-evidence' && b.costTrusted === true && b.costMissing === false && b.policyVersion === POLICY.version && b.demo === true);
let normalLoss = calc(mk({ sources: [{ orderId: 'O2', userId: 'u-a', qty: 10, lineTotalCents: 10000 }] }), NORMAL);
check('正常批（qty 10 ≥ 情景基线 10）：belowIndustryBaseline=false/flags 不含 LOW/capCents=12000；亏损 6000 补 6000', normalLoss.belowIndustryBaseline === false && !normalLoss.flags.includes('LOW_BATCH_SUSPECT') && normalLoss.capCents === 12000 && normalLoss.subsidyCents === 6000 && normalLoss.netProfitCents === 0);
let profit = calc(mk({ sources: [{ orderId: 'O3', userId: 'u-a', qty: 10, lineTotalCents: 20000 }] }), CTX);
check('盈利批：pre=20000−10000−6000=4000/subsidy=0/net=4000/eligible=true/guaranteedBreakEven=false/capped=false', profit.preSubsidyProfitCents === 4000 && profit.subsidyCents === 0 && profit.netProfitCents === 4000 && profit.eligible === true && profit.guaranteedBreakEven === false && profit.capped === false && profit.uncoveredLossCents === 0);
let exactCap = calc(mk({ sources: [{ orderId: 'O4', userId: 'u-a', qty: 10, lineTotalCents: 10000 }] }), { ...NORMAL, costByProductId: { 'p-x': 1600 } });
check('正常批亏损恰 ¥120（pre=−12000）：subsidy=12000/net=0/capped=false/guaranteedBreakEven=true/uncovered=0', exactCap.preSubsidyProfitCents === -12000 && exactCap.subsidyCents === 12000 && exactCap.netProfitCents === 0 && exactCap.capped === false && exactCap.guaranteedBreakEven === true && exactCap.uncoveredLossCents === 0);
let overCap = calc(mk({ sources: [{ orderId: 'O5', userId: 'u-a', qty: 10, lineTotalCents: 10000 }] }), { ...NORMAL, costByProductId: { 'p-x': 1900 } });
check('正常批亏损超过封顶（pre=−15000）：subsidy=12000/net=−3000/capped=true/guaranteedBreakEven=false/uncoveredLoss=3000', overCap.preSubsidyProfitCents === -15000 && overCap.subsidyCents === 12000 && overCap.netProfitCents === -3000 && overCap.capped === true && overCap.guaranteedBreakEven === false && overCap.uncoveredLossCents === 3000);
let uncalOverCap = calc(mk({ sources: [{ orderId: 'O6', userId: 'u-a', qty: 10, lineTotalCents: 10000 }] }), { ...CTX, costByProductId: { 'p-x': 1900 } });
check('未校准亏损超过封顶（pre=−15000）：按正常 cap 12000 → subsidy=12000/net=−3000/capped=true/uncoveredLoss=3000（未校准不罚）', uncalOverCap.preSubsidyProfitCents === -15000 && uncalOverCap.subsidyCents === 12000 && uncalOverCap.netProfitCents === -3000 && uncalOverCap.capped === true && uncalOverCap.uncoveredLossCents === 3000 && uncalOverCap.capCents === 12000);
let watchCase = calc(mk({ sources: [{ orderId: 'O6w', userId: 'u-a', qty: 10, lineTotalCents: 10000 }] }), { ...CTX, baselineByProductId: { 'p-x': 15 }, costByProductId: { 'p-x': 1900 } });
check('R2 已校准 watch（qty 10 / 基线 15 = 66.7%，<基线且≥50%）：below=true/lowBatchLevel=watch/flags=[LOW_BATCH_WATCH]/v3 低批 cap 统一 ¥60（capCents=6000，仅观察标签 watch）→ pre=−15000 补 6000/net=−9000/capped=true', watchCase.baselineCalibrated === true && watchCase.batchBaselineQty === 15 && watchCase.lowBatchRatio === 0.6667 && watchCase.belowIndustryBaseline === true && watchCase.lowBatchLevel === 'watch' && watchCase.lowBatchWatch === true && watchCase.lowBatchSuspicious === false && watchCase.flags.includes('LOW_BATCH_WATCH') && !watchCase.flags.includes('LOW_BATCH_SUSPECT') && watchCase.capCents === 6000 && watchCase.subsidyCents === 6000 && watchCase.netProfitCents === -9000 && watchCase.capped === true && watchCase.uncoveredLossCents === 9000);
let suspiciousCase = calc(mk({ sources: [{ orderId: 'O6s', userId: 'u-a', qty: 10, lineTotalCents: 10000 }] }), { ...CTX, baselineByProductId: { 'p-x': 21 }, costByProductId: { 'p-x': 1900 } });
check('R2 已校准 suspicious（qty 10 / 基线 21 = 47.6% <50%）：below=true/lowBatchLevel=suspicious/flags=[LOW_BATCH_SUSPECT]/cap 降为 ¥60 → pre=−15000 仅补 6000/net=−9000/uncovered 9000', suspiciousCase.baselineCalibrated === true && suspiciousCase.lowBatchRatio === 0.4762 && suspiciousCase.lowBatchLevel === 'suspicious' && suspiciousCase.lowBatchSuspicious === true && suspiciousCase.flags.includes('LOW_BATCH_SUSPECT') && suspiciousCase.capCents === 6000 && suspiciousCase.subsidyCents === 6000 && suspiciousCase.netProfitCents === -9000 && suspiciousCase.capped === true && suspiciousCase.uncoveredLossCents === 9000);
check('R2 边界：qty=50% 基线恰为 watch（21×0.5=10.5→ qty 10 <50% suspicious；qty 11/22=0.5 → watch；v3 watch 低批 cap 同为 ¥60）', (() => { const r = calc(mk({ qty: 11, sources: [{ orderId: 'O6b', userId: 'u-a', qty: 11, lineTotalCents: 11000 }] }), { ...CTX, baselineByProductId: { 'p-x': 22 } }); return r.lowBatchLevel === 'watch' && r.capCents === 6000 && r.subsidyCents === 6000; })() && (() => { const r = calc(mk({ qty: 10, sources: [{ orderId: 'O6c', userId: 'u-a', qty: 10, lineTotalCents: 10000 }] }), { ...CTX, baselineByProductId: { 'p-x': 21 } }); return r.lowBatchLevel === 'suspicious' && r.capCents === 6000; })());
let feeOverride = calc(mk({ setupFeeCents: 9000, sources: [{ orderId: 'O7', userId: 'u-a', qty: 10, lineTotalCents: 10000 }] }), NORMAL);
check('batch.setupFeeCents=9000 覆盖默认：setup=9000/pre=−9000/subsidy=9000/net=0', feeOverride.setupFeeCents === 9000 && feeOverride.preSubsidyProfitCents === -9000 && feeOverride.subsidyCents === 9000 && feeOverride.netProfitCents === 0);
let feeZero = calc(mk({ setupFeeCents: 0 }), CTX);
let feeNeg = calc(mk({ setupFeeCents: -100 }), CTX);
check('batch.setupFeeCents=0 或负数不生效：回退默认 6000', feeZero.setupFeeCents === 6000 && feeNeg.setupFeeCents === 6000);

section('2b. 成本可信：未核验自报不可用 / 目录与参考兜底 / 已核验证据优先 / 驳回不补');
let unverifiedNoFallback = calc(mk({ costCents: 500, sources: [{ orderId: 'U1', userId: 'u-a', qty: 10, lineTotalCents: 10000 }] }), { year: 2026, costByProductId: {} });
check('v3 无凭证自报成本（costCents 500 但无 costEvidence）：costTrusted=false/costSource=missing/reason=COST_EVIDENCE_REQUIRED/eligible=false/subsidy=0/displayCostSource=reported-unverified', unverifiedNoFallback.costTrusted === false && unverifiedNoFallback.costSource === 'missing' && unverifiedNoFallback.reason === 'COST_EVIDENCE_REQUIRED' && unverifiedNoFallback.eligible === false && unverifiedNoFallback.subsidyCents === 0 && unverifiedNoFallback.displayCostSource === 'reported-unverified');
check('未核验自报：不编造净结果（unitCost/variable/pre/net=null）、不占额度（annualIndex=0 由 summarize 决定）、reportedCostCents=500 留档', unverifiedNoFallback.unitCostCents === null && unverifiedNoFallback.variableCostCents === null && unverifiedNoFallback.preSubsidyProfitCents === null && unverifiedNoFallback.netProfitCents === null && unverifiedNoFallback.uncoveredLossCents === 0 && unverifiedNoFallback.reportedCostCents === 500);
let unverifiedWithCatalog = calc(mk({ costCents: 500, costEvidence: { type: 'purchase-invoice', referenceNo: 'INV-1', status: 'pending' }, sources: [{ orderId: 'U2', userId: 'u-a', qty: 10, lineTotalCents: 10000 }] }), CTX);
check('v3 pending 自报 500 不采用、且目录成本 1000 不再作为可补基数：costSource=unverified/costTrusted=false/unitCost=null/reason=COST_UNVERIFIED/subsidy=0/pre=null；仅展示 displayCostSource=catalog/displayUnitCostCents=1000', unverifiedWithCatalog.unitCostCents === null && unverifiedWithCatalog.costSource === 'unverified' && unverifiedWithCatalog.costTrusted === false && unverifiedWithCatalog.reason === 'COST_UNVERIFIED' && unverifiedWithCatalog.subsidyCents === 0 && unverifiedWithCatalog.preSubsidyProfitCents === null && unverifiedWithCatalog.costEvidenceStatus === 'pending' && unverifiedWithCatalog.reportedCostCents === 500 && unverifiedWithCatalog.displayCostSource === 'catalog' && unverifiedWithCatalog.displayUnitCostCents === 1000);
let rejectedNoFallback = calc(mk({ costCents: 500, costEvidence: { type: 'payroll', referenceNo: 'PAY-1', status: 'rejected', rejectReason: '无凭证' }, sources: [{ orderId: 'U3', userId: 'u-a', qty: 10, lineTotalCents: 10000 }] }), { year: 2026, costByProductId: {} });
check('已驳回证据 + 无兜底：reason=COST_REJECTED/eligible=false/subsidy=0/costSource=rejected', rejectedNoFallback.reason === 'COST_REJECTED' && rejectedNoFallback.eligible === false && rejectedNoFallback.subsidyCents === 0 && rejectedNoFallback.costSource === 'rejected' && rejectedNoFallback.reasonLabel.includes('驳回'));
let verified = calc(mk({ costCents: 500, costEvidence: { type: 'purchase-invoice', referenceNo: 'INV-2', status: 'verified' }, sources: [{ orderId: 'U4', userId: 'u-a', qty: 10, lineTotalCents: 10000 }] }), CTX);
check('已核验证据 500 优先于目录成本 1000：costSource=verified-evidence/unitCost=500/variable=5000/pre=−1000/subsidy=1000/net=0', verified.unitCostCents === 500 && verified.costSource === 'verified-evidence' && verified.costTrusted === true && verified.variableCostCents === 5000 && verified.preSubsidyProfitCents === -1000 && verified.subsidyCents === 1000 && verified.netProfitCents === 0 && verified.costEvidenceRefNo === 'INV-2');
let refCost = calc(mk({ sources: [{ orderId: 'U5', userId: 'u-a', qty: 10, lineTotalCents: 10000 }] }), { year: 2026, costByProductId: {}, referenceCostByKey: { 'p-x#s-1': 800 } });
check('v3 无凭证仅同规格参考成本 800：不再 trusted/不可补 —— costSource=missing/costTrusted=false/reason=COST_EVIDENCE_REQUIRED/unitCost=null/subsidy=0；仅展示 displayCostSource=reference/displayUnitCostCents=800', refCost.unitCostCents === null && refCost.costSource === 'missing' && refCost.costTrusted === false && refCost.reason === 'COST_EVIDENCE_REQUIRED' && refCost.subsidyCents === 0 && refCost.variableCostCents === null && refCost.preSubsidyProfitCents === null && refCost.displayCostSource === 'reference' && refCost.displayUnitCostCents === 800);
check('v3 resolveTrustedCost 纯函数：仅 verified+自报 → verified-evidence；pending+目录 → unverified(display catalog)；无凭证+参考 → missing(display reference)；全缺 → missing；auto_passed 不算已核验', resolveTrustedCost({ productId: 'p-z', costCents: 700, costEvidence: { status: 'verified' } }, {}).costSource === 'verified-evidence' && (() => { const r = resolveTrustedCost({ productId: 'p-z', costCents: 700, costEvidence: { status: 'pending' } }, { costByProductId: { 'p-z': 900 } }); return r.costSource === 'unverified' && r.costTrusted === false && r.unitCostCents === null && r.displayCostSource === 'catalog' && r.displayUnitCostCents === 900; })() && (() => { const r = resolveTrustedCost({ productId: 'p-z', specId: 's' }, { referenceCostByKey: { 'p-z#s': 650 } }); return r.costSource === 'missing' && r.costTrusted === false && r.displayCostSource === 'reference' && r.displayUnitCostCents === 650; })() && resolveTrustedCost({ productId: 'p-z' }, {}).costSource === 'missing' && (() => { const r = resolveTrustedCost({ productId: 'p-z', costCents: 700, costEvidence: { status: 'auto_passed' } }, {}); return r.costSource === 'unverified' && r.costTrusted === false && r.unitCostCents === null; })());
let missing = calc(mk({ sources: [{ orderId: 'O9', userId: 'u-a', qty: 10, lineTotalCents: 10000 }] }), { year: 2026, costByProductId: {} });
check('v3 无凭证无成本：costMissing=true/costSource=missing/reason=COST_EVIDENCE_REQUIRED/eligible=false/subsidy=0；variable/pre/net=null 不编造', missing.costMissing === true && missing.costSource === 'missing' && missing.reason === 'COST_EVIDENCE_REQUIRED' && missing.eligible === false && missing.subsidyCents === 0 && missing.variableCostCents === null && missing.preSubsidyProfitCents === null && missing.netProfitCents === null && missing.uncoveredLossCents === 0);
check('成本为 0 / null / NaN 均视为缺失；目录成本 0 也不视作可用', calc(mk({ costCents: 0 }), { year: 2026, costByProductId: { 'p-x': 0 } }).costMissing === true && calc(mk({ costCents: null }), { year: 2026, costByProductId: { 'p-x': null } }).costSource === 'missing' && calc(mk(), { year: 2026, costByProductId: { 'p-x': NaN } }).costMissing === true);

section('2c. 行业基线阶梯封顶 & 取消 >50 悬崖（真实映射 p-3006 基线 275）');
const p3006 = (qty, over = {}) => mk({ batchId: 'P3006-' + qty, productId: 'p-3006', specId: 's-t4-500', qty, sources: [{ orderId: 'R' + qty, userId: 'u-a', qty, lineTotalCents: qty * 10000 }], ...over });
let low274 = calc(p3006(274), P3006);
let normal275 = calc(p3006(275), P3006);
check('p-3006 真实校准基线 550 件（s-t4-500：275 kg/批 ÷ 0.5 kg/罐）：qty 274 比值 0.4982 <50% → suspicious / below=true / capCents=6000 / LOW_BATCH_SUSPECT；校准依据/置信随行', low274.batchBaselineQty === 550 && low274.industryMedianBatchQty === 275 && low274.baselineConversionFactor === 0.5 && low274.baselineConfidence === 'high' && low274.baselineSource === 'product-map' && low274.lowBatchRatio === 0.4982 && low274.lowBatchLevel === 'suspicious' && low274.belowIndustryBaseline === true && low274.capCents === 6000 && low274.flags.includes('LOW_BATCH_SUSPECT'));
check('p-3006 suspicious 档 qty 274 亏损 60,800：补贴封顶 ¥60 → subsidy=6000/net=−54800/capped=true', low274.preSubsidyProfitCents === 274 * 10000 - 274 * 10200 - 6000 && low274.preSubsidyProfitCents === -60800 && low274.subsidyCents === 6000 && low274.netProfitCents === -54800 && low274.capped === true);
check('p-3006 qty 275 = 校准基线 50%（watch 下边界）→ below=true/lowBatchLevel=watch/LOW_BATCH_WATCH 观察标签；v3 低批 cap 统一 ¥60（capCents=6000）→ 亏损 61,000 补贴封顶 ¥60 → subsidy=6000/net=−55000/uncovered=55000', normal275.batchBaselineQty === 550 && normal275.lowBatchRatio === 0.5 && normal275.belowIndustryBaseline === true && normal275.lowBatchLevel === 'watch' && normal275.flags.includes('LOW_BATCH_WATCH') && !normal275.flags.includes('LOW_BATCH_SUSPECT') && normal275.capCents === 6000 && normal275.preSubsidyProfitCents === -61000 && normal275.subsidyCents === 6000 && normal275.netProfitCents === -55000 && normal275.uncoveredLossCents === 55000 && normal275.capped === true);
let normalAt550 = calc(p3006(550), P3006);
check('p-3006 qty 550 = 校准基线 → 正常批 normal/below=false/flags=[]/cap 12000；qty 600 同样 normal（无 >50 悬崖）', normalAt550.lowBatchLevel === 'normal' && normalAt550.belowIndustryBaseline === false && normalAt550.flags.length === 0 && normalAt550.capCents === 12000 && calc(p3006(600), P3006).lowBatchLevel === 'normal');
let big300 = calc(p3006(300), P3006);
check('无 >50 悬崖：qty 300（>50；校准基线 550 → watch 档）eligible=true/reason=ELIGIBLE/capCents=6000/subsidy=6000/net=−60000/uncovered=60000/LOW_BATCH_WATCH 观察标签（v3 低批 cap ¥60；旧制 SCALE_BATCH 不再出现）', big300.eligible === true && big300.reason === 'ELIGIBLE' && big300.lowBatchLevel === 'watch' && big300.capCents === 6000 && big300.subsidyCents === 6000 && big300.netProfitCents === -60000 && big300.uncoveredLossCents === 60000 && big300.flags.includes('LOW_BATCH_WATCH') && big300.flags.includes('LOW_BATCH_SUSPECT') === false);
let big51 = calc(mk({ qty: 51, sources: [{ orderId: 'B51', userId: 'u-a', qty: 51, lineTotalCents: 51000 }], costCents: 1200, costEvidence: { status: 'verified', type: 'payroll', referenceNo: 'P-51' } }), NORMAL);
check('qty 51 在正常基线（情景 10）下 eligible=true 且按亏损补足（pre=51000−61200−6000=−16200→subsidy=12000/capped）', big51.eligible === true && big51.reason === 'ELIGIBLE' && big51.preSubsidyProfitCents === -16200 && big51.subsidyCents === 12000 && big51.capped === true);
check('正常盈利的规模批（qty 60）也占年度合格批（eligible=true/subsidy=0）—— 无规模批排除口径', (() => { const r = calc(mk({ qty: 60, sources: [{ orderId: 'S60', userId: 'u-a', qty: 60, lineTotalCents: 600000 }] }), NORMAL); return r.eligible === true && r.subsidyCents === 0 && r.reason === 'ELIGIBLE'; })());

/* ============================================================ 3. 来源/退款/年度序号 ============================================================ */
section('3. 来源收入兜底 / 无收入 / 无效数量 / 非 done / 退款来源剔除 / 序号与年度');
let fallback = calc(mk({ sources: [{ orderId: 'A', userId: 'u-a', qty: 3, unitPriceCents: 2000 }, { orderId: 'B', userId: 'u-a', qty: 2, unitPriceCents: 1000 }] }), CTX);
check('来源缺 lineTotalCents：按 qty×unitPriceCents 兜底 → 3×2000+2×1000=8000；missingRevenueSources=0', fallback.revenueCents === 8000 && fallback.missingRevenueSources === 0);
let mixedRev = calc(mk({ sources: [{ qty: 5, unitPriceCents: 1000 }, { qty: 5, lineTotalCents: 7000, unitPriceCents: 1 }, { qty: 2 }] }), CTX);
check('混合来源：lineTotal 优先/缺失按单价×数量/完全缺价计 missingRevenueSources', mixedRev.revenueCents === 5000 + 7000 && mixedRev.missingRevenueSources === 1);
let noRev = calc(mk({ sources: [] }), CTX);
check('无来源/无收入：revenue=0/eligible=false/reason=NO_REVENUE/subsidy=0/pre=−16000/net=−16000/uncoveredLoss=16000', noRev.revenueCents === 0 && noRev.eligible === false && noRev.reason === 'NO_REVENUE' && noRev.subsidyCents === 0 && noRev.preSubsidyProfitCents === -16000 && noRev.netProfitCents === -16000 && noRev.uncoveredLossCents === 16000);
let zeroRev = calc(mk({ sources: [{ qty: 10, lineTotalCents: 0, unitPriceCents: 0 }] }), CTX);
check('来源收入明确为 0 → 仍不合资格 NO_REVENUE（抗刷：无收入不补）', zeroRev.revenueCents === 0 && zeroRev.eligible === false && zeroRev.reason === 'NO_REVENUE');
check('qty=0 / 负数 / 非整数 → QTY_INVALID、eligible=false、subsidy=0', [0, -1, 1.5].every((q) => { const r = calc(mk({ qty: q }), CTX); return r.eligible === false && r.reason === 'QTY_INVALID' && r.subsidyCents === 0; }));
for (const st of ['queued', 'running', 'canceled']) {
  const r = calc(mk({ status: st }), NORMAL);
  check('非 done（' + st + '）：eligible=false/reason=NOT_DONE/subsidy=0/uncoveredLoss=0（不占额度、不计已实现亏损）', r.eligible === false && r.reason === 'NOT_DONE' && r.subsidyCents === 0 && r.uncoveredLossCents === 0);
}
check('priorDoneCount=12 → annualIndex=13 且 eligible=true；subsidy=6000', (() => { const r = calc(mk(), { ...NORMAL, priorDoneCount: 12 }); return r.annualIndex === 13 && r.eligible === true && r.subsidyCents === 6000; })());
check('priorDoneCount=13 → annualIndex=14：eligible=false/reason=OUT_OF_QUOTA/subsidy=0/net=−6000/uncovered=6000', (() => { const r = calc(mk(), { ...NORMAL, priorDoneCount: 13 }); return r.annualIndex === 14 && r.eligible === false && r.reason === 'OUT_OF_QUOTA' && r.subsidyCents === 0 && r.netProfitCents === -6000 && r.uncoveredLossCents === 6000; })());
check('显式 annualIndex=0（不占名额的无效批次）→ 合格结构批次 reason=OUT_OF_QUOTA；annualIndex 原样 0', (() => { const r = calc(mk(), { ...NORMAL, annualIndex: 0 }); return r.annualIndex === 0 && r.eligible === false && r.reason === 'OUT_OF_QUOTA'; })());
check('ctx.year=2027 但批次 completedAt 在 2026 → OUT_OF_YEAR，不合资格', (() => { const r = calc(mk({ completedAt: T(2026, 6, 1) }), { ...NORMAL, year: 2027 }); return r.year === 2027 && r.batchYear === 2026 && r.eligible === false && r.reason === 'OUT_OF_YEAR'; })());
check('无 completedAt/updatedAt/createdAt 时用 ctx.year 归年（不误判 1970）：eligible=true/year=2026', (() => { const r = calc(mk({ completedAt: null, updatedAt: null, createdAt: null }), NORMAL); return r.year === 2026 && r.batchYear === 2026 && r.eligible === true; })());
check('Asia/Shanghai 年边界：2026-12-31T16:00:00Z == 2027-01-01 00:00 +08 → batchYear=2027；15:59:59.999Z 仍 2026', yearOfShanghai(Date.UTC(2026, 11, 31, 16, 0, 0)) === 2027 && yearOfShanghai(Date.UTC(2026, 11, 31, 15, 59, 59, 999)) === 2026);
check('economicsOfBatch 与 computeBatchEconomics（注入已核验成本后）结果一致（语义别名）', (() => { const same = injectVerified(mk({ batchId: 'ALIAS' }), CTX); return JSON.stringify(econ.economicsOfBatch(same, CTX)) === JSON.stringify(rawCalc(same, CTX)); })());
check('纯函数不修改输入 batch/ctx（深比较不变）', (() => { const input = mk(); const ctx = clone(CTX); const beforeB = JSON.stringify(input); const beforeC = JSON.stringify(ctx); calc(input, ctx); return JSON.stringify(input) === beforeB && JSON.stringify(ctx) === beforeC; })());

section('3b. 退款订单行剔除（整单复合键 / 行级 / 全额退款）');
let refundBatch = mk({ qty: 10, sources: [{ orderId: 'O-A', userId: 'u-a', qty: 4, lineTotalCents: 4000 }, { orderId: 'O-B', userId: 'u-b', qty: 6, lineTotalCents: 6000 }] });
let refundedCalc = calc(refundBatch, { ...NORMAL, refundedOrderKeys: ['u-b|O-B'] });
check('整单退款（u-b|O-B）剔除来源 6 件/¥6000：qty=4/revenue=4000/refundedQty=6/refundedRevenueCents=6000', refundedCalc.qty === 4 && refundedCalc.revenueCents === 4000 && refundedCalc.refundedQty === 6 && refundedCalc.refundedRevenueCents === 6000);
check('退款后成本按有效数量 4 件核算：variable=4000/pre=−6000；qty 4 < 基线 10 → 低批 cap 6000/subsidy=6000/net=0', refundedCalc.variableCostCents === 4000 && refundedCalc.preSubsidyProfitCents === -6000 && refundedCalc.belowIndustryBaseline === true && refundedCalc.capCents === 6000 && refundedCalc.subsidyCents === 6000 && refundedCalc.netProfitCents === 0);
let refundedSameIdOtherUser = calc(refundBatch, { ...NORMAL, refundedOrderKeys: ['u-c|O-B'] });
check('复合键精确：仅退款 u-c|O-B 不影响 u-b 的订单（revenue 仍 10000、qty 10）', refundedSameIdOtherUser.revenueCents === 10000 && refundedSameIdOtherUser.qty === 10 && refundedSameIdOtherUser.refundedQty === 0);
let allRefunded = calc(refundBatch, { ...NORMAL, refundedOrderKeys: ['u-a|O-A', 'u-b|O-B'] });
check('来源全部退款：qty=0/revenue=0/eligible=false/reason=NO_REVENUE/subsidy=0（不补、不占额度）', allRefunded.qty === 0 && allRefunded.revenueCents === 0 && allRefunded.eligible === false && allRefunded.reason === 'NO_REVENUE' && allRefunded.subsidyCents === 0);
let lineBatch = mk({ qty: 10, sources: [{ orderId: 'O-L', userId: 'u-a', lineId: 'L1', sourceLineId: 'SL1', qty: 4, lineTotalCents: 5000 }, { orderId: 'O-L', userId: 'u-a', lineId: 'L2', sourceLineId: 'SL2', qty: 6, lineTotalCents: 7000 }] });
let lineRefunded = calc(lineBatch, { ...NORMAL, refundedLineKeys: ['u-a|O-L|L1'] });
check('行级退款（兼容 lineId / sourceLineId）：只剔除 L1 → qty=6/revenue=7000/refundedQty=4/refundedRevenue=5000', lineRefunded.qty === 6 && lineRefunded.revenueCents === 7000 && lineRefunded.refundedQty === 4 && lineRefunded.refundedRevenueCents === 5000);

section('3c. 锁定快照派生（economicsFromSnapshot）：不改锁定额、退款只降不升');
let lockedSource = mk({ batchId: 'LOCK-1', qty: 10, sources: [{ orderId: 'X1', userId: 'u-a', qty: 4, lineTotalCents: 6000 }, { orderId: 'X2', userId: 'u-b', qty: 6, lineTotalCents: 14000 }], completedAt: T(2026, 3, 1) });
let lockedSnap = calc(lockedSource, { ...NORMAL, costByProductId: { 'p-x': 1900 } });
check('锁定前：正常批 rev=20000/var=19000/setup=6000/pre=−5000→subsidy=5000/net=0', lockedSnap.preSubsidyProfitCents === -5000 && lockedSnap.subsidyCents === 5000 && lockedSnap.netProfitCents === 0);
const lockedBatch = { ...lockedSource, economicsSnapshot: clone(lockedSnap) };
check('无退款派生与快照逐字段一致（JSON 相等）；hasLockedSnapshot=true', JSON.stringify(economicsFromSnapshot(lockedBatch, NORMAL)) === JSON.stringify(lockedSnap) && econ.hasLockedSnapshot(lockedBatch) === true);
const snapBefore = JSON.stringify(lockedBatch.economicsSnapshot);
const refundedLockedBatch = { ...lockedBatch, costCents: 99999 };
let afterRefund = economicsFromSnapshot(refundedLockedBatch, { ...NORMAL, refundedOrderKeys: ['u-a|X1'] });
check('快照后部分退款（u-a|X1 退 ¥6000 / 4 件）：有效 revenue=14000/qty=6；refundAdjusted=true/lockedSubsidyCents=5000', afterRefund.refundAdjusted === true && afterRefund.revenueCents === 14000 && afterRefund.qty === 6 && afterRefund.refundedRevenueCents === 6000 && afterRefund.refundedQty === 4 && afterRefund.lockedSubsidyCents === 5000);
check('退款不增加补贴：新 pre=14000−6×1900−6000=−3400 → need=3400 < 原锁定 5000 → subsidy=min(5000,3400)=3400/net=0（只降不升）', afterRefund.preSubsidyProfitCents === 14000 - 6 * 1900 - 6000 && afterRefund.preSubsidyProfitCents === -3400 && afterRefund.subsidyCents === 3400 && afterRefund.netProfitCents === 0);
let afterBigRefund = economicsFromSnapshot(lockedBatch, { ...NORMAL, refundedOrderKeys: ['u-b|X2'] });
check('退款 ¥14000 使亏损扩大到超过原锁定额：pre=6000−4×1900−6000=−7600/need=7600 → subsidy 仍 = 原锁定 5000（不因退款增加）/net=−2600/capped=false（仍按快照锁定封顶 12000）', afterBigRefund.preSubsidyProfitCents === -7600 && afterBigRefund.subsidyCents === 5000 && afterBigRefund.netProfitCents === -2600 && afterBigRefund.capped === false && afterBigRefund.capCents === 12000);
let afterFullRefund = economicsFromSnapshot(lockedBatch, { ...NORMAL, refundedOrderKeys: ['u-a|X1', 'u-b|X2'] });
check('全额退款：eligible=false/reason=NO_REVENUE/subsidy=0/有效数量 0/收入 0/net=−6000（自担固定费）/uncovered=6000（不补、不占额度）', afterFullRefund.eligible === false && afterFullRefund.reason === 'NO_REVENUE' && afterFullRefund.subsidyCents === 0 && afterFullRefund.qty === 0 && afterFullRefund.revenueCents === 0 && afterFullRefund.netProfitCents === -6000 && afterFullRefund.uncoveredLossCents === 6000 && afterFullRefund.refundedRevenueCents === 20000);
check('快照对象本身不可变：派生前后 batch.economicsSnapshot JSON 完全一致（成本改成 99999 也无效）', JSON.stringify(lockedBatch.economicsSnapshot) === snapBefore && lockedBatch.economicsSnapshot.subsidyCents === 5000 && JSON.stringify(refundedLockedBatch.economicsSnapshot) === snapBefore);
let profitLocked = calc(mk({ batchId: 'LOCK-2', costCents: 500, costEvidence: { status: 'verified', type: 'payroll', referenceNo: 'W1' }, sources: [{ orderId: 'Y1', userId: 'u-a', qty: 10, lineTotalCents: 20000 }] }), NORMAL);
let profitRefund = economicsFromSnapshot({ ...mk({ batchId: 'LOCK-2' }), economicsSnapshot: clone(profitLocked) }, { ...NORMAL, refundedOrderKeys: ['u-a|Y1'] });
check('原本盈利（锁定补贴 0）的批次退款后仍不补贴：subsidy=0（不因退款变成可拿补贴）', profitLocked.subsidyCents === 0 && profitLocked.eligible === true && profitRefund.subsidyCents === 0 && profitRefund.netProfitCents !== 0);

section('3d. 一次性补算纯函数 supplementSnapshotWithVerifiedCost');
let pendingSnap = calc(mk({ batchId: 'SUP-1', qty: 10, costCents: 1000, costEvidence: { type: 'purchase-invoice', referenceNo: 'INV-S1', status: 'pending' }, sources: [{ orderId: 'S1', userId: 'u-a', qty: 10, lineTotalCents: 10000 }] }), { year: 2026, costByProductId: {}, baselineByProductId: { 'p-x': 10 }, annualIndex: 0 });
check('补算前：pending 证据且无目录/参考成本 → reason=COST_UNVERIFIED/subsidy=0/annualIndex=0（不占额度）', pendingSnap.reason === 'COST_UNVERIFIED' && pendingSnap.costEvidenceStatus === 'pending' && pendingSnap.subsidyCents === 0 && pendingSnap.annualIndex === 0);
const pendingBefore = JSON.stringify(pendingSnap);
let sup = supplementSnapshotWithVerifiedCost(pendingSnap, 1000, { annualIndex: 1, at: T(2026, 5, 1), by: 'u-platform-admin' });
check('核验通过一次性补算：unitCost=1000/costSource=verified-evidence/costTrusted=true/pre=−6000/subsidy=6000/net=0/eligible=true/annualIndex=1', sup.unitCostCents === 1000 && sup.costSource === 'verified-evidence' && sup.costTrusted === true && sup.preSubsidyProfitCents === -6000 && sup.subsidyCents === 6000 && sup.netProfitCents === 0 && sup.eligible === true && sup.reason === 'ELIGIBLE' && sup.annualIndex === 1);
check('补算记录 supplement（fromReason=COST_UNVERIFIED/fromSubsidyCents=0/toSubsidyCents=6000/kind=verified-cost-once）+ supplementedAt/By', sup.supplement && sup.supplement.fromReason === 'COST_UNVERIFIED' && sup.supplement.fromSubsidyCents === 0 && sup.supplement.toSubsidyCents === 6000 && sup.supplement.kind === 'verified-cost-once' && sup.supplementedAt === T(2026, 5, 1) && sup.supplementedBy === 'u-platform-admin');
check('补算纯函数不修改原快照；原 pending 快照仍为 COST_UNVERIFIED/0', JSON.stringify(pendingSnap) === pendingBefore && pendingSnap.subsidyCents === 0 && pendingSnap.reason === 'COST_UNVERIFIED');
let supOut = supplementSnapshotWithVerifiedCost(pendingSnap, 1000, { annualIndex: 14, at: T(2026, 5, 2), by: 'u-platform-admin' });
check('补算遇年度额度已满（annualIndex=14）：OUT_OF_QUOTA/eligible=false/subsidy=0/net=−6000（不超发）', supOut.reason === 'OUT_OF_QUOTA' && supOut.eligible === false && supOut.subsidyCents === 0 && supOut.netProfitCents === -6000 && supOut.annualIndex === 0);
check('补算遇无有效收入快照（revenue=0）：NO_REVENUE/subsidy=0', (() => { const r = supplementSnapshotWithVerifiedCost({ ...pendingSnap, revenueCents: 0 }, 1000, { annualIndex: 1, at: 1, by: 'p' }); return r.reason === 'NO_REVENUE' && r.subsidyCents === 0 && r.eligible === false; })());
check('补算入参无效成本（≤0/非数字）返回 null', supplementSnapshotWithVerifiedCost(pendingSnap, 0, { annualIndex: 1 }) === null && supplementSnapshotWithVerifiedCost(pendingSnap, 'abc', { annualIndex: 1 }) === null);

section('3e. 疑似拆批 markSplitSuspects（仅平台标记）');
const lowRow = (id, day, over = {}) => ({ batchId: id, productId: 'p-3006', specId: 's-t4-500', status: 'done', qty: 100, baselineCalibrated: true, belowIndustryBaseline: true, costTrusted: true, revenueCents: 1000000, completedAt: T(2026, 6, day), flags: ['LOW_BATCH_SUSPECT'], ...over });
let marked = markSplitSuspects([lowRow('L1', 1), lowRow('L2', 4), lowRow('N1', 5, { belowIndustryBaseline: false, qty: 300, flags: [] }), lowRow('L3', 20), lowRow('L4', 30, { specId: 'other-spec' })]);
let byId = Object.fromEntries(marked.map((r) => [r.batchId, r]));
check('同商品同规格 7 天内两个低批（6/1 与 6/4）→ 均 suspectedSplit=true/SUSPECTED_SPLIT/LOW_BATCH_SUSPECT 并存/related 指向对方', byId.L1.suspectedSplit === true && byId.L2.suspectedSplit === true && byId.L1.flags.includes('SUSPECTED_SPLIT') && byId.L1.flags.includes('LOW_BATCH_SUSPECT') && byId.L2.relatedLowBatchIds.includes('L1') && byId.L1.relatedLowBatchIds.includes('L2'));
check('正常批（N1）与相隔 >7 天的低批（L3）标 false、不带 SUSPECTED_SPLIT；不同规格 L4 不配对', byId.N1.suspectedSplit === false && !byId.N1.flags.includes('SUSPECTED_SPLIT') && byId.L3.suspectedSplit === false && !byId.L3.flags.includes('SUSPECTED_SPLIT') && byId.L4.suspectedSplit === false);
check('markSplitSuspects 为纯函数：不改原行；恰好 7 天边界算同窗口（6/1 与 6/8）', (() => { const rows = [lowRow('A', 1), lowRow('B', 8)]; const before = JSON.stringify(rows); const out = markSplitSuspects(rows); return JSON.stringify(rows) === before && out[0].suspectedSplit === true && out[1].suspectedSplit === true; })());
check('R2 未校准商品也可做拆批观察：同规格 7 天内两批（baselineCalibrated=false/below=false）→ 均标 SUSPECTED_SPLIT，不涉及 cap 降档', (() => { const out = markSplitSuspects([{ batchId: 'U1', productId: 'p-1005', specId: 's-5l', status: 'done', qty: 5, baselineCalibrated: false, belowIndustryBaseline: false, costTrusted: true, revenueCents: 5000, completedAt: T(2026, 6, 1), flags: ['BASELINE_UNCALIBRATED'] }, { batchId: 'U2', productId: 'p-1005', specId: 's-5l', status: 'done', qty: 5, baselineCalibrated: false, belowIndustryBaseline: false, costTrusted: true, revenueCents: 5000, completedAt: T(2026, 6, 3), flags: ['BASELINE_UNCALIBRATED'] }]); return out.every((r) => r.suspectedSplit === true && r.flags.includes('SUSPECTED_SPLIT') && r.flags.includes('BASELINE_UNCALIBRATED')); })());

/* ============================================================ 4. 年度汇总 ============================================================ */
section('4. 年度汇总：13 批额度 / 第 14 批 / 取消不占 / 不可信成本不占 / 跨年 / 疑似拆批');
let seq14 = Array.from({ length: 14 }, (_, i) => mk({ batchId: 'Q' + String(i + 1).padStart(2, '0'), completedAt: T(2026, 2, i + 1, 10) }));
let s14 = summarize(seq14, NORMAL);
check('14 个合格正常批：quota=13/eligibleCount=13/usedQuota=13/remainingQuota=0/outOfQuotaCount=1/doneBatchCount=14', s14.year === 2026 && s14.quota === 13 && s14.eligibleCount === 13 && s14.usedQuota === 13 && s14.remainingQuota === 0 && s14.outOfQuotaCount === 1 && s14.doneBatchCount === 14);
check('14 批明细 annualIndex=1..14；第 14 个 ineligible/reason=OUT_OF_QUOTA/subsidy=0', s14.batches.length === 14 && s14.batches.every((x, i) => x.annualIndex === i + 1 && (i < 13 ? x.eligible === true && x.subsidyCents === 6000 : x.eligible === false && x.reason === 'OUT_OF_QUOTA' && x.subsidyCents === 0)));
check('14 批合计：totalSubsidy=78000 分（13×¥60）；totalNetProfit=−6000（第14批自担亏损）；totalEligibleNetProfit=0；guaranteedBreakEvenCount=13；uncoveredLoss=6000', s14.totalSubsidyCents === 78000 && s14.totalNetProfitCents === -6000 && s14.totalEligibleNetProfitCents === 0 && s14.guaranteedBreakEvenCount === 13 && s14.uncoveredLossCents === 6000 && s14.cappedCount === 0);
check('汇总含 policy/quota/demoNotice；totalRevenue=140000；totalVariableCost=140000；totalSetupFee=84000；lowBatchCount=0/scaleBatchCount=0', s14.policy.version === POLICY.version && /不真实打款/.test(s14.demoNotice) && s14.totalRevenueCents === 140000 && s14.totalVariableCostCents === 140000 && s14.totalSetupFeeCents === 84000 && s14.lowBatchCount === 0 && s14.scaleBatchCount === 0);
let mixed = [
  ...Array.from({ length: 10 }, (_, i) => mk({ batchId: 'D' + i, completedAt: T(2026, 3, i + 1) })),
  mk({ batchId: 'CANCEL', status: 'canceled', completedAt: T(2026, 3, 15) }),
  mk({ batchId: 'QUEUE', status: 'queued', completedAt: null, updatedAt: T(2026, 3, 16) }),
  mk({ batchId: 'RUN', status: 'running', completedAt: null, updatedAt: T(2026, 3, 17) }),
];
let sMix = summarize(mixed, NORMAL);
check('10 done + canceled/queued/running：doneBatchCount=10/eligible=10/used=10/remaining=3；非 done 不进明细不占额度', sMix.doneBatchCount === 10 && sMix.eligibleCount === 10 && sMix.usedQuota === 10 && sMix.remainingQuota === 3 && sMix.batches.length === 10 && sMix.batches.every((x) => x.status === 'done'));
check('汇总合计仅计 done：totalSubsidy=60000；running/canceled 的高额亏损不进入 totalNetProfit/uncovered', sMix.totalSubsidyCents === 60000 && sMix.totalNetProfitCents === 0 && sMix.uncoveredLossCents === 0);
// 无 >50 悬崖：大单 300 件同样合格并占名额（不再被排除）
let bigPlus13 = [p3006(300, { batchId: 'BIG300', completedAt: T(2026, 4, 1, 8) }), ...Array.from({ length: 13 }, (_, i) => mk({ batchId: 'S' + String(i + 1).padStart(2, '0'), completedAt: T(2026, 4, i + 2, 8) }))];
let sBig = summarize(bigPlus13, { ...NORMAL, costByProductId: { ...NORMAL.costByProductId, 'p-3006': 10200 } });
let bigRow = sBig.batches.find((x) => x.batchId === 'BIG300');
check('大单 300 件 + 13 个正常批（同成本参数）：大单（watch 低批 cap ¥60）eligible=true/annualIndex=1/subsidy=6000；占额度后最后一个正常批 OUT_OF_QUOTA', bigRow.eligible === true && bigRow.annualIndex === 1 && bigRow.subsidyCents === 6000 && bigRow.capCents === 6000 && sBig.outOfQuotaCount === 1 && sBig.batches.find((x) => x.batchId === 'S13').reason === 'OUT_OF_QUOTA');
check('大单不再被排除：doneBatchCount=14/eligibleCount=13/usedQuota=13/remaining=0；totalSubsidy=6000+12×6000=78000；scaleBatchCount=0', sBig.doneBatchCount === 14 && sBig.eligibleCount === 13 && sBig.usedQuota === 13 && sBig.remainingQuota === 0 && sBig.totalSubsidyCents === 78000 && sBig.scaleBatchCount === 0);
check('大单与超出额度批次的亏损如实进合计：totalNetProfit = −60000 + 0×12 + (−6000) = −66000；uncoveredLoss = 60000 + 6000 = 66000', sBig.totalNetProfitCents === -66000 && sBig.uncoveredLossCents === 66000 && sBig.cappedCount === 1);
// 拆单不再多赚：2 个低批各封顶 ¥60 占 2 个额度 vs 合并正常批封顶 ¥120 占 1 个额度
let lowSplitPair = [p3006(150, { batchId: 'LOW-A', completedAt: T(2026, 5, 1, 9) }), p3006(150, { batchId: 'LOW-B', completedAt: T(2026, 5, 2, 9) })];
let sLowPair = summarize(lowSplitPair, P3006);
let mergedNormal = [p3006(600, { batchId: 'MERGED-600', completedAt: T(2026, 5, 1, 9) })];
let sMerged = summarize(mergedNormal, P3006);
check('拆 2×150 低批（各 <275）：pre=−36000 → 各 subsidy=6000（封顶 ¥60）→ 合计 12000；usedQuota=2；两行均 LOW_BATCH_SUSPECT+SUSPECTED_SPLIT', sLowPair.totalSubsidyCents === 12000 && sLowPair.usedQuota === 2 && sLowPair.batches.every((x) => x.preSubsidyProfitCents === -36000 && x.subsidyCents === 6000 && x.flags.includes('LOW_BATCH_SUSPECT') && x.flags.includes('SUSPECTED_SPLIT')) && sLowPair.suspectedSplitCount === 2);
check('合并为 600 件正常批（≥校准基线 550 → normal）：pre=−126000 → subsidy=12000（封顶 ¥120）/usedQuota=1/无 LOW/SPLIT 标记/flags=[]', sMerged.batches[0].lowBatchLevel === 'normal' && sMerged.batches[0].belowIndustryBaseline === false && sMerged.batches[0].subsidyCents === 12000 && sMerged.usedQuota === 1 && sMerged.batches[0].flags.length === 0 && sMerged.suspectedSplitCount === 0 && sMerged.batches[0].preSubsidyProfitCents === -126000);
check('拆单不再多赚（suspicious 档）：拆两低批补贴合计 12000 ≤ 合并正常批 12000，且多耗 1 个年度额度（旧 v1 两批可拿 24000）', sLowPair.totalSubsidyCents <= sMerged.totalSubsidyCents && sLowPair.usedQuota === 2 && sMerged.usedQuota === 1);
check('v3 堵 watch 拆单：2 个 watch 批（各 300 件 = 基线 54.5%，各 cap ¥60 → subsidy 6000）合计 12000 = 合并正常批 12000 且多耗 1 个额度（usedQuota=2）；仅平台 SUSPECTED_SPLIT 观察、不阻断', (() => { const r = summarize([p3006(300, { batchId: 'W-A', completedAt: T(2026, 5, 1, 9) }), p3006(300, { batchId: 'W-B', completedAt: T(2026, 5, 2, 9) })], P3006); return r.batches.every((x) => x.lowBatchLevel === 'watch' && x.capCents === 6000 && x.suspectedSplit === true && x.subsidyCents === 6000) && r.usedQuota === 2 && r.totalSubsidyCents === 12000 && r.totalSubsidyCents <= 12000; })());
check('相隔超过 7 天的两个低批：仍是 LOW_BATCH_SUSPECT 但不再标 SUSPECTED_SPLIT（suspectedSplitCount=0）', (() => { const r = summarize([p3006(100, { batchId: 'FAR-A', completedAt: T(2026, 5, 1, 9) }), p3006(100, { batchId: 'FAR-B', completedAt: T(2026, 5, 12, 9) })], P3006); return r.batches.every((x) => x.flags.includes('LOW_BATCH_SUSPECT') && !x.flags.includes('SUSPECTED_SPLIT')) && r.suspectedSplitCount === 0; })());
let cross = [
  ...Array.from({ length: 13 }, (_, i) => mk({ batchId: 'Y26-' + String(i + 1).padStart(2, '0'), completedAt: T(2026, 5, i + 1) })),
  mk({ batchId: 'Y27-A', completedAt: T(2027, 1, 2) }),
  mk({ batchId: 'Y27-B', completedAt: T(2027, 1, 3) }),
];
let s26 = summarize(cross, { ...NORMAL, year: 2026 }); let s27 = summarize(cross, { ...NORMAL, year: 2027 });
check('跨年独立：2026 汇总 13 个全 eligible/remaining=0/明细仅 2026 的 13 批', s26.eligibleCount === 13 && s26.remainingQuota === 0 && s26.outOfQuotaCount === 0 && s26.batches.length === 13 && s26.batches.every((x) => x.year === 2026));
check('2027 自然年重新 13 批额度：2 批 eligible/used=2/remaining=11/annualIndex=1,2/totalSubsidy=12000', s27.eligibleCount === 2 && s27.usedQuota === 2 && s27.remainingQuota === 11 && s27.batches.length === 2 && s27.batches[0].annualIndex === 1 && s27.batches[1].annualIndex === 2 && s27.totalSubsidyCents === 12000);
check('时区归年：completedAt=2026-12-31T16:00Z 的批次归 2027（不计入 2026）', (() => { const tz = [mk({ batchId: 'TZ', completedAt: Date.UTC(2026, 11, 31, 16, 0, 0) })]; return summarize(tz, { ...NORMAL, year: 2026 }).doneBatchCount === 0 && summarize(tz, { ...NORMAL, year: 2027 }).doneBatchCount === 1; })());
// 不可信成本 / 缺成本 / 无收入 不占额度
let invalidMix = [
  mk({ batchId: 'NOCOST', productId: 'p-no-cost', completedAt: T(2026, 6, 1), sources: [{ qty: 10, lineTotalCents: 10000 }] }),
  mk({ batchId: 'UNVERIFIED', completedAt: T(2026, 6, 2), costCents: 500, costEvidence: { type: 'other', referenceNo: 'X-1', status: 'pending' }, productId: 'p-no-cost', sources: [{ qty: 10, lineTotalCents: 10000 }] }),
  mk({ batchId: 'NOREV', completedAt: T(2026, 6, 3), sources: [] }),
  ...Array.from({ length: 13 }, (_, i) => mk({ batchId: 'G' + String(i + 1).padStart(2, '0'), completedAt: T(2026, 6, i + 4) })),
];
let sInvalid = summarize(invalidMix, NORMAL);
let noCostRow = sInvalid.batches.find((x) => x.batchId === 'NOCOST');
let unverifiedRow = sInvalid.batches.find((x) => x.batchId === 'UNVERIFIED');
let noRevRow = sInvalid.batches.find((x) => x.batchId === 'NOREV');
check('缺成本 + 未核验成本 + 无收入 + 13 个合格批：doneBatchCount=16/eligible=13/used=13/remaining=0；无效批不占额度', sInvalid.doneBatchCount === 16 && sInvalid.eligibleCount === 13 && sInvalid.usedQuota === 13 && sInvalid.remainingQuota === 0 && noCostRow.annualIndex === 0 && unverifiedRow.annualIndex === 0 && noRevRow.annualIndex === 0);
check('无凭证无成本明细：costMissing=true/reason=COST_EVIDENCE_REQUIRED/subsidy=0/net=null/eligible=false', noCostRow.costMissing === true && noCostRow.reason === 'COST_EVIDENCE_REQUIRED' && noCostRow.subsidyCents === 0 && noCostRow.netProfitCents === null && noCostRow.eligible === false);
check('未核验自报成本明细：reason=COST_UNVERIFIED/costTrusted=false/subsidy=0/net=null/eligible=false；costUntrustedCount=2（未提交凭证 COST_EVIDENCE_REQUIRED + 待核验 COST_UNVERIFIED 各 1）', unverifiedRow.reason === 'COST_UNVERIFIED' && unverifiedRow.costTrusted === false && unverifiedRow.subsidyCents === 0 && unverifiedRow.netProfitCents === null && unverifiedRow.eligible === false && sInvalid.costUntrustedCount === 2);
check('无收入明细：reason=NO_REVENUE/subsidy=0/annualIndex=0；13 个合格批仍 annualIndex 1..13 全部合格', noRevRow.eligible === false && noRevRow.reason === 'NO_REVENUE' && noRevRow.subsidyCents === 0 && noRevRow.annualIndex === 0 && sInvalid.noRevenueCount === 1 && sInvalid.batches.filter((x) => x.batchId.startsWith('G')).every((x, i) => x.annualIndex === i + 1 && x.eligible === true));
check('无效批次不计入补贴/不编造净利：totalSubsidy=78000；totalNetProfit=−16000（仅无收入批次有成本可核算，未核验为 null 不计）', sInvalid.totalSubsidyCents === 78000 && sInvalid.totalNetProfitCents === -16000 && sInvalid.totalEligibleNetProfitCents === 0 && sInvalid.totalVariableCostCents === 13 * 10000 + 10000);
let mixKinds = [
  mk({ batchId: 'K-PROFIT', completedAt: T(2026, 7, 1), sources: [{ orderId: 'KP', userId: 'u-a', qty: 10, lineTotalCents: 20000 }] }),
  mk({ batchId: 'K-LOSS', completedAt: T(2026, 7, 2), sources: [{ orderId: 'KL', userId: 'u-a', qty: 10, lineTotalCents: 10000 }] }),
  mk({ batchId: 'K-CAP', completedAt: T(2026, 7, 3), costCents: 1900, costEvidence: { type: 'utility', referenceNo: 'UT-1', status: 'verified' }, sources: [{ orderId: 'KC', userId: 'u-a', qty: 10, lineTotalCents: 10000 }] }),
];
let sKinds = summarize(mixKinds, NORMAL);
check('混合盈利/小亏/超封顶（正常批）：totalSubsidy=6000+12000=18000；totalNetProfit=4000+0−3000=1000；guaranteedBreakEvenCount=1；cappedCount=1；uncoveredLoss=3000', sKinds.totalSubsidyCents === 18000 && sKinds.totalNetProfitCents === 1000 && sKinds.totalEligibleNetProfitCents === 1000 && sKinds.guaranteedBreakEvenCount === 1 && sKinds.cappedCount === 1 && sKinds.uncoveredLossCents === 3000, JSON.stringify(sKinds.batches.map((x) => [x.batchId, x.subsidyCents, x.netProfitCents, x.reason])));
check('盈利批次 detail.guaranteedBreakEven=false（无补贴）；小亏=true；超封顶（已核验成本 1900 优先于目录 1000）capped=true/net=−3000', sKinds.batches.find((x) => x.batchId === 'K-PROFIT').guaranteedBreakEven === false && sKinds.batches.find((x) => x.batchId === 'K-LOSS').guaranteedBreakEven === true && sKinds.batches.find((x) => x.batchId === 'K-CAP').unitCostCents === 1900 && sKinds.batches.find((x) => x.batchId === 'K-CAP').capped === true && sKinds.batches.find((x) => x.batchId === 'K-CAP').netProfitCents === -3000);
let tie = [mk({ batchId: 'Z', completedAt: T(2026, 8, 1, 9) }), mk({ batchId: 'A', completedAt: T(2026, 8, 1, 9) })];
let sTie = summarize(tie, NORMAL);
check('completedAt 并列按 batchId 升序稳定编号：A=1、Z=2', sTie.batches[0].batchId === 'A' && sTie.batches[0].annualIndex === 1 && sTie.batches[1].batchId === 'Z' && sTie.batches[1].annualIndex === 2);
let fallbackTime = summarize([mk({ batchId: 'UPD', completedAt: null, updatedAt: T(2026, 9, 1) })], NORMAL);
check('completedAt 缺失回退 updatedAt 归年并计入：2026 doneBatchCount=1/eligible=true', fallbackTime.doneBatchCount === 1 && fallbackTime.eligibleCount === 1 && fallbackTime.batches[0].batchId === 'UPD');
let emptySum = summarize([], NORMAL);
check('空数组汇总：done=0/eligible=0/used=0/remaining=13/totalSubsidy=0/totalNetProfit=0/batches=[]', emptySum.doneBatchCount === 0 && emptySum.eligibleCount === 0 && emptySum.usedQuota === 0 && emptySum.remainingQuota === 13 && emptySum.totalSubsidyCents === 0 && emptySum.totalNetProfitCents === 0 && emptySum.batches.length === 0);
check('summarize 不修改输入批次数组/对象（深比较不变）', (() => { const arr = [mk(), mk({ status: 'canceled' })]; const before = JSON.stringify(arr); summarize(arr, NORMAL); return JSON.stringify(arr) === before; })());

/* ============================================================ 5. production-api 集成 ============================================================ */
section('5. production-api：商家净化口径 / completeBatch 锁定快照 / 旧批首次读取冻结迁移 / 完工后改成本不改补贴');
async function login(phone) { try { await api.logout(); } catch (e) { /* ignore */ } localStorage.removeItem('sxg:session'); sessionStorage.clear(); const r = await api.loginByPassword({ phone, password: 'Sxg12345', remember: true }); if (!r.ok) throw new Error('login failed ' + phone + ' ' + JSON.stringify(r.error)); return r; }
localStorage.clear(); sessionStorage.clear(); mockMod.setNetworkDelay(0, 1); api.bootstrap();
const readStoredBatches = () => JSON.parse(localStorage.getItem('sxg:factory:batches') || '[]');
const storedBatch = (id) => readStoredBatches().find((x) => x.batchId === id) || null;
await login('13700137000');
const initOverview = await productionApi.getOverview();
const initEco = initOverview.ok ? initOverview.data.economics : null;
check('初始 getOverview：economics.policy.version=v2/quota=13/done=0/eligible=0/remaining=13/totalSubsidy=0；旧字段 stats/linkage/clock/batches 保留', initOverview.ok && initEco && initEco.policy.version === POLICY.version && initEco.quota === 13 && initEco.doneBatchCount === 0 && initEco.usedQuota === 0 && initEco.remainingQuota === 13 && initEco.totalSubsidyCents === 0 && typeof initOverview.data.stats === 'object' && typeof initOverview.data.linkage === 'object' && typeof initOverview.data.clock === 'object' && Array.isArray(initOverview.data.batches));
check('getOverview.economics.year=当前上海自然年（' + yearOfShanghai(Date.now()) + '）', initEco && initEco.year === yearOfShanghai(Date.now()));
check('商家口径净化：getOverview.economics 不带 batches/lowBatchCount/suspectedSplitCount，policy 仅商家 4 字段（version/annualGuaranteedBatches/setupFeeCents/perBatchGuaranteeCapCents）', !('batches' in initEco) && !('lowBatchCount' in initEco) && !('suspectedSplitCount' in initEco) && Object.keys(initEco.policy).sort().join(',') === 'annualGuaranteedBatches,perBatchGuaranteeCapCents,setupFeeCents,version');
check('商家口径净化：economics 文本不含「基线/baseline/可疑/拆批/suspected/估算/shadow」等平台字段', (() => { const text = JSON.stringify(initOverview.data.economics); return !/baseline|belowIndustry|suspect|LOW_BATCH|SUSPECTED_SPLIT|shadow|估算|基线|可疑|拆批/i.test(text); })());
const orderAt = Date.now();
await login('13800138000');
const o1 = await api.createOrderFromPlan({ items: [{ productId: 'p-1002', specId: 's-4box', qty: 2, unitPriceCents: 1000 }], source: { planId: 'PL-ECON-1', planName: '小批保底集成1' }, at: orderAt });
const o2 = await api.createOrderFromPlan({ items: [{ productId: 'p-1002', specId: 's-4box', qty: 2, unitPriceCents: 1000 }], source: { planId: 'PL-ECON-2', planName: '小批保底集成2' }, at: orderAt + 1 });
check('前置：买家创建 2 张真实定期购订单（同商品 p-1002 s-4box，各 2 件 × ¥10）', o1.ok && o2.ok && o1.data.order && o2.data.order && o1.data.order.id !== o2.data.order.id, JSON.stringify([o1.error, o2.error]));
await login('13700137000');
const origReady = api.markOrderProductionReady; const readyCalls = []; let readyStubbed = false;
try { if (typeof origReady === 'function') { api.markOrderProductionReady = async (orderId, meta) => { readyCalls.push({ orderId, meta }); return { ok: true }; }; readyStubbed = api.markOrderProductionReady !== origReady; } } catch (e) { readyStubbed = false; }
const ing1 = await productionApi.ingestOrders(); const gen1 = await productionApi.generateTasks();
const batch1 = gen1.ok && gen1.data.batches ? gen1.data.batches.find((x) => x.productId === 'p-1002' && x.specId === 's-4box') : null;
check('真实流：ingest 接收新订单行 → generate 按同商品同规格合并为 1 批（qty=4、sources=2、来源带 userId/orderKey）', ing1.ok && ing1.data.added >= 2 && gen1.ok && batch1 && batch1.qty === 4 && batch1.sources.length === 2 && batch1.sources.every((s) => s.userId && s.orderKey === s.userId + '|' + s.orderId), JSON.stringify([ing1.error, gen1.error, batch1 && batch1.qty]));
await productionApi.startBatch(batch1.batchId);
const seedA = await adminApi.saveBatchCost(batch1.batchId, { costYuan: '27.90', costEvidence: { type: 'purchase-invoice', referenceNo: 'INV-ECON-A', invoiceNo: 'INV-ECON-A', issuerName: '五常市金稻米业有限公司', invoiceDate: '2026-12-23', amountCents: 11160, quantity: 4, unit: '件', note: 'v3 已核验批次成本（与旧参考成本同值，用于验证锁定/退款/改成本不改补贴链路）' } });
const seedAVerify = await costAuditApi.verifyBatchCostEvidence(batch1.batchId, { approve: true, note: '测试预核验：仅 verified 批次成本可补', actor: { role: 'platform', userId: 'u-platform-admin' } });
check('v3 前置：batch1 提交结构化成本凭证 27.90 元/件（=旧参考成本 2790 分）→ auto_passed → 平台人工确认 verified（v3 仅 verified 可补）', seedA.ok && seedAVerify.ok && JSON.parse(localStorage.getItem('sxg:factory:batches')).find((b) => b.batchId === batch1.batchId).costEvidence.status === 'verified', JSON.stringify(seedA.error || seedAVerify.error));
const comp1 = await productionApi.completeBatch(batch1.batchId, { goodQty: 4, defectQty: 0 });
const snap1Stored = comp1.ok ? (storedBatch(batch1.batchId) || {}).economicsSnapshot : null;
const respSnap1 = comp1.ok && comp1.data.batch ? comp1.data.batch.economicsSnapshot : null;
check('completeBatch 写入锁定 economicsSnapshot（v3 前置已提交并人工核验批次成本 27.90 元/件 = 2790，costSource=verified-evidence）：rev=4000/unitCost=2790/var=11160/setup=6000/pre=−13160', comp1.ok && snap1Stored && snap1Stored.revenueCents === 4000 && snap1Stored.unitCostCents === 2790 && snap1Stored.costSource === 'verified-evidence' && snap1Stored.costEvidenceStatus === 'verified' && snap1Stored.costTrusted === true && snap1Stored.variableCostCents === 11160 && snap1Stored.setupFeeCents === 6000 && snap1Stored.preSubsidyProfitCents === -13160, JSON.stringify(snap1Stored));
check('R2 p-1002 未校准（无确证规格换算）→ 不降 cap（12000）：pre=−13160 补 12000/net=−1160/capped=true/eligible=true/annualIndex=1/uncoveredLoss=1160', snap1Stored && snap1Stored.subsidyCents === 12000 && snap1Stored.netProfitCents === -1160 && snap1Stored.capped === true && snap1Stored.eligible === true && snap1Stored.annualIndex === 1 && snap1Stored.uncoveredLossCents === 1160 && snap1Stored.capCents === 12000);
check('锁定快照含 R2 平台字段（仅存储/平台队列）：baselineCalibrated=false/batchBaselineQty=null/lowBatchLevel=uncalibrated/belowIndustryBaseline=false/flags=[BASELINE_UNCALIBRATED]/industryMedianBatchQty=50400/industryMedianUnit 含 kg/costSource=verified-evidence/costEvidenceStatus=verified/computedAt/policyVersion=v3', snap1Stored && snap1Stored.baselineCalibrated === false && snap1Stored.batchBaselineQty === null && snap1Stored.baselineConversionFactor === null && snap1Stored.lowBatchLevel === 'uncalibrated' && snap1Stored.belowIndustryBaseline === false && snap1Stored.flags.length === 1 && snap1Stored.flags[0] === 'BASELINE_UNCALIBRATED' && snap1Stored.industryMedianBatchQty === 50400 && /kg/.test(snap1Stored.industryMedianUnit) && snap1Stored.costEvidenceStatus === 'verified' && snap1Stored.costSource === 'verified-evidence' && snap1Stored.policyVersion === POLICY.version && Number(snap1Stored.computedAt) > 0 && snap1Stored.snapshotSource === 'completion');
check('completeBatch 返回给商家的批次已净化：快照不含 batchBaselineQty/baselineCalibrated/lowBatchLevel/flags/capCents/sourceBreakdown/industryMedianUnit；不含 postCompletionEdits', respSnap1 && !('batchBaselineQty' in respSnap1) && !('baselineCalibrated' in respSnap1) && !('lowBatchLevel' in respSnap1) && !('belowIndustryBaseline' in respSnap1) && !('flags' in respSnap1) && !('capCents' in respSnap1) && !('lowCapCents' in respSnap1) && !('sourceBreakdown' in respSnap1) && !('industryMedianUnit' in respSnap1) && !('postCompletionEdits' in comp1.data.batch) && respSnap1.subsidyCents === 12000);
if (readyStubbed) check('完工通知（若 markOrderProductionReady 定义）：2 个 distinct source orderId 各调用一次，携带 batchId/at', readyCalls.length === 2 && new Set(readyCalls.map((x) => x.orderId)).size === 2 && readyCalls.every((x) => x.meta && x.meta.batchId === batch1.batchId && typeof x.meta.at === 'number'));
// 第二张不同成本批次：p-1003 s-500g 参考成本 770，收入 1000 → pre=-5770（低批 cap 6000）→ subsidy=5770 → net 0
await login('13800138000');
const o3 = await api.createOrderFromPlan({ items: [{ productId: 'p-1003', specId: 's-500g', qty: 1, unitPriceCents: 1000 }], source: { planId: 'PL-ECON-3', planName: '小批保底集成3' }, at: orderAt + 2 });
await login('13700137000');
await productionApi.ingestOrders(); const gen2 = await productionApi.generateTasks();
const batch2 = gen2.ok && gen2.data.batches ? gen2.data.batches.find((x) => x.productId === 'p-1003' && x.specId === 's-500g') : null;
await productionApi.startBatch(batch2.batchId);
const seedB = await adminApi.saveBatchCost(batch2.batchId, { costYuan: '7.70', costEvidence: { type: 'purchase-invoice', referenceNo: 'INV-ECON-B', invoiceNo: 'INV-ECON-B', issuerName: '昆明包装材料有限公司', invoiceDate: '2026-12-23', amountCents: 770, quantity: 1, unit: '件', note: 'v3 已核验批次成本（=旧参考成本 770 分）' } });
const seedBVerify = await costAuditApi.verifyBatchCostEvidence(batch2.batchId, { approve: true, note: '测试预核验', actor: { role: 'platform', userId: 'u-platform-admin' } });
check('v3 前置：batch2 提交凭证 7.70 元/件（=旧参考成本 770 分）→ auto_passed → 平台人工确认 verified', seedB.ok && seedBVerify.ok && JSON.parse(localStorage.getItem('sxg:factory:batches')).find((b) => b.batchId === batch2.batchId).costEvidence.status === 'verified', JSON.stringify(seedB.error || seedBVerify.error));
const comp2 = await productionApi.completeBatch(batch2.batchId, { goodQty: batch2.qty, defectQty: 0 });
const snap2Stored = storedBatch(batch2.batchId) ? storedBatch(batch2.batchId).economicsSnapshot : null;
check('第二张不同成本小批完工：p-1003 s-500g 已核验批次成本 770/收入 1000（v3 前置提交并人工确认） → pre=−5770/subsidy=5770/net=0/guaranteedBreakEven=true/annualIndex=2/capped=false', o3.ok && snap2Stored && snap2Stored.unitCostCents === 770 && snap2Stored.costSource === 'verified-evidence' && snap2Stored.costEvidenceStatus === 'verified' && snap2Stored.preSubsidyProfitCents === -5770 && snap2Stored.subsidyCents === 5770 && snap2Stored.netProfitCents === 0 && snap2Stored.guaranteedBreakEven === true && snap2Stored.annualIndex === 2 && snap2Stored.capped === false, JSON.stringify(snap2Stored && [snap2Stored.unitCostCents, snap2Stored.preSubsidyProfitCents, snap2Stored.subsidyCents, snap2Stored.annualIndex]));
const ov = await productionApi.getOverview();
const eo = ov.ok ? ov.data.economics : null;
check('getOverview.economics 商家汇总：doneBatchCount=2/eligibleCount=2/usedQuota=2/remainingQuota=11/totalSubsidy=17770（12000+5770）/totalNetProfit=−1160/cappedCount=1/guaranteedBreakEvenCount=1/uncoveredLoss=1160', eo && eo.doneBatchCount === 2 && eo.eligibleCount === 2 && eo.usedQuota === 2 && eo.remainingQuota === 11 && eo.totalSubsidyCents === 17770 && eo.totalNetProfitCents === -1160 && eo.cappedCount === 1 && eo.guaranteedBreakEvenCount === 1 && eo.uncoveredLossCents === 1160, JSON.stringify(eo));
  check('getOverview.batches 每批 economics 已净化且与 economicsSnapshot 一致；旧 withProgress 字段 reports/remaining 保留；不含 R2 平台字段（baselineCalibrated/lowBatchLevel/BASELINE_UNCALIBRATED 等）', (() => { const b1 = ov.data.batches.find((x) => x.batchId === batch1.batchId); const b2 = ov.data.batches.find((x) => x.batchId === batch2.batchId); const text = JSON.stringify([b1.economics, b2.economics]); return b1 && b2 && JSON.stringify(b1.economics) === JSON.stringify(b1.economicsSnapshot) && JSON.stringify(b2.economics) === JSON.stringify(b2.economicsSnapshot) && Array.isArray(b1.reports) && typeof b1.remaining === 'number' && !/baselineCalibrated|belowIndustryBaseline|batchBaselineQty|lowBatchLevel|LOW_BATCH|BASELINE_UNCALIBRATED|SUSPECTED_SPLIT|capCents|sourceBreakdown|industryMedian/i.test(text) && !('postCompletionEdits' in b1) && b1.economics.subsidyCents === 12000 && b2.economics.lowBatchLevel === undefined; })());
if (readyStubbed) check('三张源订单累计通知 3 次，无重复（每 distinct source orderId 一次）', readyCalls.length === 3 && new Set(readyCalls.map((x) => x.orderId)).size === 3);
{ try { api.markOrderProductionReady = origReady; } catch (e) { /* ignore */ } }

section('5b. 完工后改成本：仅档案更正，不重算已锁定补贴；凭证必填；旧批首次读取冻结迁移');
const snap1BeforeEdit = JSON.stringify(storedBatch(batch1.batchId).economicsSnapshot);
const noEvidence = await adminApi.saveBatchLot(batch1.batchId, { lotNo: 'LOT-ECON-1', costYuan: '55.00' });
check('已完工批改成本未带证据 → 拒绝（COST_EVIDENCE_REQUIRED），成本/快照/货号均未变', noEvidence.ok === false && noEvidence.error.code === 'COST_EVIDENCE_REQUIRED' && storedBatch(batch1.batchId).costCents !== 5500 && JSON.stringify(storedBatch(batch1.batchId).economicsSnapshot) === snap1BeforeEdit && !storedBatch(batch1.batchId).lotNo);
const onlyLot = await adminApi.saveBatchLot(batch1.batchId, { lotNo: 'LOT-ECON-1' });
check('只保存货号（不提交成本字段）不需要证据：成功且成本/快照不变', onlyLot.ok === true && storedBatch(batch1.batchId).lotNo === 'LOT-ECON-1' && JSON.stringify(storedBatch(batch1.batchId).economicsSnapshot) === snap1BeforeEdit);
const badEvidence = await adminApi.saveBatchLot(batch1.batchId, { lotNo: 'LOT-ECON-1', costYuan: '55.00', costEvidence: { type: 'purchase-invoice', referenceNo: '   ' } });
check('凭证号只有空白 → 拒绝（COST_EVIDENCE_REQUIRED）', badEvidence.ok === false && badEvidence.error.code === 'COST_EVIDENCE_REQUIRED' && /referenceNo/.test(badEvidence.error.message));
const editRes = await adminApi.saveBatchLot(batch1.batchId, { lotNo: 'LOT-ECON-1', costYuan: '55.00', costEvidence: { type: 'purchase-invoice', referenceNo: 'INV-ECON-1', invoiceNo: 'INV-ECON-1', issuerName: '五常市金稻米业有限公司', invoiceDate: '2026-12-23', amountCents: 22000, quantity: 4, unit: '件', note: '完工后补录' } });
const storedAfterEdit = storedBatch(batch1.batchId);
check('完工后带结构化证据改成本 27.90→55.00：保存成功；自报高于同规格参考成本 1.97 倍 → 自动核对 needs_manual（COST_OVERESTIMATED）→ costEvidence=pending；提示「已完工成本锁定，仅档案更正，不重算已锁定补贴」', editRes.ok === true && storedAfterEdit.costCents === 5500 && storedAfterEdit.costEvidence.status === 'pending' && storedAfterEdit.costEvidence.referenceNo === 'INV-ECON-1' && storedAfterEdit.costEvidence.autoCheck.verdict === 'needs_manual' && storedAfterEdit.costEvidence.autoCheck.codes.includes('COST_OVERESTIMATED') && editRes.data.costLocked === true && editRes.data.costLockNotice.includes('不重算已锁定补贴'), JSON.stringify(editRes.error || (storedAfterEdit.costEvidence && storedAfterEdit.costEvidence.autoCheck)));
check('已锁定 economicsSnapshot 逐字节不变（仍 verified-evidence 2790 / subsidy 12000 / net −1160），postCompletionEdits 记录 1 条（旧成本 2790 → 新 5500 + 证据）', JSON.stringify(storedAfterEdit.economicsSnapshot) === snap1BeforeEdit && storedAfterEdit.economicsSnapshot.unitCostCents === 2790 && storedAfterEdit.economicsSnapshot.subsidyCents === 12000 && storedAfterEdit.economicsSnapshot.netProfitCents === -1160 && Array.isArray(storedAfterEdit.postCompletionEdits) && storedAfterEdit.postCompletionEdits.length === 1 && storedAfterEdit.postCompletionEdits[0].oldCostCents === 2790 && storedAfterEdit.postCompletionEdits[0].newCostCents === 5500 && storedAfterEdit.postCompletionEdits[0].evidence.referenceNo === 'INV-ECON-1' && storedAfterEdit.postCompletionEdits[0].effect === 'archive-only');
const ovAfterEdit = await productionApi.getOverview();
const b1AfterEdit = ovAfterEdit.ok ? ovAfterEdit.data.batches.find((x) => x.batchId === batch1.batchId) : null;
check('改成本后 getOverview：该批 economics 仍按锁定快照（subsidy=12000/net=−1160/unitCost=2790）；商家接口不含 postCompletionEdits，且不泄露自动核对代码/估算字样', ovAfterEdit.ok && b1AfterEdit && b1AfterEdit.economics.subsidyCents === 12000 && b1AfterEdit.economics.netProfitCents === -1160 && b1AfterEdit.economics.unitCostCents === 2790 && !('postCompletionEdits' in b1AfterEdit) && ovAfterEdit.data.economics.totalSubsidyCents === 17770 && !/autoCheck|COST_OVERESTIMATED|估算|shadowCost/i.test(JSON.stringify(b1AfterEdit)));
const queueAfterEdit = await costAuditApi.getCostSupervisionQueue({ role: 'platform' });
const qEdit = queueAfterEdit.ok ? queueAfterEdit.data.postCompletionEdits.find((e) => e.batchId === batch1.batchId) : null;
check('平台监督队列可见 postCompletionEdits：oldCostCents=2790（此前为已核验批次成本 27.90 元）/newCostCents=5500/evidence ref INV-ECON-1/notice 不重算补贴/snapshotLockedSubsidyCents=12000', queueAfterEdit.ok && qEdit && qEdit.oldCostCents === 2790 && qEdit.newCostCents === 5500 && qEdit.evidence.referenceNo === 'INV-ECON-1' && qEdit.notice.includes('不重算已锁定补贴') && qEdit.snapshotLockedSubsidyCents === 12000 && qEdit.effect === 'archive-only');
// 旧数据缺成本：注入历史 done 批次（p-1004 s-5kg 种子同规格参考成本 null；自报 800 无凭证）
const legacyBatch = { batchId: 'PB-LEGACY-NOCOST', productId: 'p-1004', specId: 's-5kg', title: '旧数据缺成本批次', emoji: '🌾', specLabel: '5kg', qty: 2, costCents: 800, sources: [{ orderId: 'OLD-1', taskId: 'T-OLD', qty: 2, userId: 'u-legacy', unitPriceCents: 1000, lineTotalCents: 2000 }], dueAt: Date.now(), status: 'done', startedAt: Date.now() - 1000, completedAt: Date.now() + 1000, goodQty: 2, defectQty: 0, restockedQty: 2, reports: [], createdAt: Date.now() - 5000, updatedAt: Date.now() };
const seedBatches = readStoredBatches(); seedBatches.push(legacyBatch); localStorage.setItem('sxg:factory:batches', JSON.stringify(seedBatches));
const ovLegacy = await productionApi.getOverview();
const legacyEco = ovLegacy.ok && ovLegacy.data.economics ? ovLegacy.data.economics.batches : null;
const legacyStored = storedBatch('PB-LEGACY-NOCOST');
const legacySnap = legacyStored ? legacyStored.economicsSnapshot : null;
check('旧 done 批无快照首次读取 → 冻结迁移（snapshotSource=migration/policyVersion=v2/computedAt 写入存储）', legacySnap && legacySnap.snapshotSource === 'migration' && legacySnap.policyVersion === POLICY.version && Number(legacySnap.computedAt) > 0 && legacySnap.migratedFrom === 'no-snapshot');
check('旧批自报成本 800 无凭证且无目录/参考成本 → 锁定 COST_EVIDENCE_REQUIRED（v3 无凭证不补）：costTrusted=false/subsidy=0/net=null/annualIndex=0（不编造、不占额度）', legacySnap && legacySnap.reason === 'COST_EVIDENCE_REQUIRED' && legacySnap.costTrusted === false && legacySnap.subsidyCents === 0 && legacySnap.netProfitCents === null && legacySnap.annualIndex === 0 && legacySnap.reportedCostCents === 800 && legacySnap.costSource === 'missing' && legacySnap.evidenceMissing === true);
check('旧批迁移后不占额度：getOverview.economics usedQuota=2/remaining=11/costUntrustedCount=1/doneBatchCount=3', ovLegacy.ok && ovLegacy.data.economics.usedQuota === 2 && ovLegacy.data.economics.remainingQuota === 11 && ovLegacy.data.economics.costUntrustedCount === 1 && ovLegacy.data.economics.doneBatchCount === 3, JSON.stringify(ovLegacy.error || (ovLegacy.data && ovLegacy.data.economics && { used: ovLegacy.data.economics.usedQuota, costUntrustedCount: ovLegacy.data.economics.costUntrustedCount })));
check('旧批迁移后商家批次视图：economics 已净化、costMissing=false/costUntrusted=true、text 无平台字段；sources lineTotal 保留', (() => { const view = ovLegacy.data.batches.find((x) => x.batchId === 'PB-LEGACY-NOCOST'); const text = JSON.stringify(view.economics); return view && view.economics && view.economics.costTrusted === false && view.economics.reason === 'COST_EVIDENCE_REQUIRED' && !/belowIndustryBaseline|batchBaselineQty|LOW_BATCH|sourceBreakdown/.test(text) && view.sources.length === 1 && view.sources[0].lineTotalCents === 2000; })());
// 模拟后续改成本/篡改档案：快照不得随新成本变化
const tampered = readStoredBatches(); { const t = tampered.find((x) => x.batchId === 'PB-LEGACY-NOCOST'); t.costCents = 6500; t.costEvidence = { type: 'purchase-invoice', referenceNo: 'LATE-1', submittedAt: Date.now(), submittedBy: 'factory', status: 'pending' }; } localStorage.setItem('sxg:factory:batches', JSON.stringify(tampered));
const ovLegacy2 = await productionApi.getOverview();
const legacyStored2 = storedBatch('PB-LEGACY-NOCOST');
check('冻结后即使档案成本改成 6500 / 新凭证：快照逐字节不变（仍 reported 800/COST_UNVERIFIED/subsidy 0），不因每读一次随新成本变', JSON.stringify(legacyStored2.economicsSnapshot) === JSON.stringify(legacySnap) && ovLegacy2.ok);
check('getOverview 旧字段语义不变：stats.batchCount 与实际批次总数一致、stats.doneBatches=3、batches/logs 数组存在、无原始 postCompletionEdits 外泄', (() => { const total = readStoredBatches().length; const text = JSON.stringify(ovLegacy2.data.batches); return ovLegacy2.ok && ovLegacy2.data.stats.batchCount === total && ovLegacy2.data.stats.doneBatches === 3 && Array.isArray(ovLegacy2.data.batches) && Array.isArray(ovLegacy2.data.logs) && !/postCompletionEdits|batchBaselineQty|belowIndustryBaseline|LOW_BATCH_SUSPECT|SUSPECTED_SPLIT/.test(text); })());
check('production-api 源码含 economics/快照锁定/平台字段净化接线且不触碰 sxg:products 字面量（静态守卫）', (() => { const src = fs.readFileSync(path.join(ROOT, 'src/js/api/production-api.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 '); return /buildEconomicsView/.test(src) && /ensureEconomicsSnapshots/.test(src) && /economicsSnapshot/.test(src) && /economicsFromSnapshot/.test(src) && /sanitizeEconomicsForMerchant/.test(src) && /economics: sanitizeEconomicsForMerchant/.test(src) && !/sxg:products/.test(src) && !/STORAGE_KEYS\.products/.test(src) && /markOrderProductionReady/.test(src); })());

console.log('\n===== production-economics-check 汇总 =====');
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
if (fail) { console.log('失败清单：'); failures.forEach((f) => console.log(' - ' + f.name + (f.detail ? ' → ' + f.detail : ''))); process.exit(1); }
