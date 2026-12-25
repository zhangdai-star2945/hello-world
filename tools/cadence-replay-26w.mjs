#!/usr/bin/env node
/**
 * CadenceQuota v1 · 26 周离线回放（V2-R6）
 * ------------------------------------------------------------------
 * 数据说明：本地工作区没有可直接读取的 26 周真实需求历史快照（sxg:demand:history 只在浏览器运行时累积，
 * 未导出为仓库文件；种子目录也不含 26 周历史）。因此本脚本使用**明确标注的确定性 26 周合成历史**
 * （季节、促销峰值、企业大单、每周自动计划承诺、零售/企业软预测），不是线上实测，也不是 A/B 实验。
 *
 * 同一份需求 / 同一份容量 / 同一 4 周配额周期：
 *   A 基线：每周到达需求全部在该周首槽集中释放（不跨周平准、不做配额令牌/合批；不受周容量上限约束，仅作波形对照）
 *   B CadenceQuota v1：同一快照走真实 planCadence（令牌累计 floor、结转 ≤3 期、低负载选槽、有界合批）
 * 另在 JSON 中保留引擎内置「全塞第 1 槽」基线用于对齐看板指标。
 *
 * 用法：node tools/cadence-replay-26w.mjs [--out <dir>] [--quiet]
 * 导出：runReplay26w / buildReplay26wInput / writeReplayArtifacts / REPLAY_META（供自检复用）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const engine = await import(pathToFileURL(path.join(ROOT, 'src/js/core/cadence-engine.js')).href);
const { planCadence, ALGORITHM } = engine;

export const REPLAY_META = Object.freeze({
  id: 'cadence-replay-26w-v1',
  title: 'CadenceQuota v1 · 26 周离线回放',
  dataSource: 'deterministic-synthetic-26w-v1',
  isSynthetic: true,
  isRealAB: false,
  weeks: 26,
  slotDays: 7,
  periodSlots: 4,
  asOf: '2026-01-05T00:00:00.000Z',
  algorithm: ALGORITHM,
  caveat: '离线回放 / 确定性合成历史 + 演示容量假设：不是线上实测、不是 A/B 实验、不构成真实降本/提效/履约收益证据。',
});

const round = (value, digits = 6) => (value === null || value === undefined || !Number.isFinite(Number(value)) ? null : Math.round((Number(value) + Number.EPSILON) * 10 ** digits) / 10 ** digits);
const pctChange = (baseline, cadence) => {
  if (baseline === null || cadence === null || !(baseline > 0)) return null;
  return round(((baseline - cadence) / baseline) * 100, 2);
};
const sum = (arr) => arr.reduce((acc, x) => acc + Number(x || 0), 0);

const REPLAY_SKUS = [
  { key: 'rice', productId: 'p-replay-rice', specId: 's-5kg', categoryId: 'cat-staple', label: '五常大米（回放 SKU）', capacityPerSlot: 64, minBatchQty: 10, retailBase: 22, enterpriseBase: 12, autoPlanQty: 10, phase: 0 },
  { key: 'cherry', productId: 'p-replay-cherry', specId: 's-2jin', categoryId: 'cat-fresh', label: '车厘子（回放 SKU）', capacityPerSlot: 52, minBatchQty: 5, retailBase: 18, enterpriseBase: 10, autoPlanQty: 6, phase: 5 },
  { key: 'tissue', productId: 'p-replay-tissue', specId: 's-24', categoryId: 'cat-home', label: '原木抽纸（回放 SKU）', capacityPerSlot: 60, minBatchQty: 10, retailBase: 20, enterpriseBase: 12, autoPlanQty: 8, phase: 9 },
];
const RETAIL_PEAK_WEEKS = [5, 12, 19, 23];
const ENTERPRISE_PEAK_WEEKS = [8, 16, 22];
const ENTERPRISE_BIG_ORDERS = [
  ['rice', 16, 24], ['cherry', 7, 20], ['tissue', 21, 26], ['cherry', 18, 16], ['rice', 22, 18],
];
const RETAIL_SPOT_ORDERS = [
  ['rice', 5, 8], ['cherry', 12, 7], ['tissue', 19, 9], ['rice', 12, 6], ['tissue', 5, 6],
];

/** 纯函数：构造确定性 26 周合成需求快照（无随机数、无时间读取） */
export function buildReplay26wInput() {
  const T = REPLAY_META.weeks;
  const demands = [];
  const add = (demand, arrivalWeek, kind) => { demands.push({ ...demand, arrivalWeek, replayKind: kind }); };
  for (let w = 0; w < T; w += 1) {
    const season = 1 + 0.26 * Math.sin((2 * Math.PI * (w + 2)) / 26) + 0.10 * Math.sin((4 * Math.PI * (w + 1)) / 26);
    for (const s of REPLAY_SKUS) {
      const jitter = 1 + 0.06 * Math.sin((w + 1) * (s.phase + 3) * 1.7) + 0.04 * Math.cos((w + 2) * (s.phase + 2) * 0.9);
      // 每周自动计划承诺：固定周、硬承诺，不可被平准挪动
      add({
        demandId: 'auto:' + s.key + ':w' + (w + 1), source: 'auto-plan-commitment', sourceRef: 'AUTO-' + s.key + '-' + (w + 1),
        buyerKey: 'auto-plan-members', channel: 'retail', productId: s.productId, specId: s.specId, qty: s.autoPlanQty, unit: '件',
        earliestSlot: w, dueSlot: w, toleranceSlots: 0, allowShift: false, committed: true, tier: 'committed', priority: 100,
      }, w, 'auto-plan-commitment');
      // 零售软预测：季节 + 峰值；窗口 [w-1, w+1]，可让渡
      const peak = RETAIL_PEAK_WEEKS.includes(w) ? 1.45 : 1;
      const retailQty = Math.max(4, Math.round(s.retailBase * season * jitter * peak));
      add({
        demandId: 'fc-retail:' + s.key + ':w' + (w + 1), source: 'replay-retail-forecast', sourceRef: 'RET-' + s.key + '-' + (w + 1),
        buyerKey: 'retail-members', channel: 'retail', productId: s.productId, specId: s.specId, qty: retailQty, unit: '件',
        earliestSlot: Math.max(0, w - 1), dueSlot: Math.min(T - 1, w + 1), toleranceSlots: 0, allowShift: true,
        committed: false, tier: 'forecast', priority: 20,
      }, w, 'soft-retail-forecast');
      // 企业软预测：独立季节 + 峰值
      const entPeak = ENTERPRISE_PEAK_WEEKS.includes(w) ? 1.4 : 1;
      const entQty = Math.max(2, Math.round(s.enterpriseBase * (1 + 0.15 * Math.sin((2 * Math.PI * (w + 4)) / 26)) * jitter * entPeak));
      add({
        demandId: 'fc-ent:' + s.key + ':w' + (w + 1), source: 'replay-enterprise-forecast', sourceRef: 'ENTF-' + s.key + '-' + (w + 1),
        buyerKey: 'enterprise-bulk', channel: 'enterprise', productId: s.productId, specId: s.specId, qty: entQty, unit: '件',
        earliestSlot: Math.max(0, w - 1), dueSlot: Math.min(T - 1, w + 1), toleranceSlots: 0, allowShift: true,
        committed: false, tier: 'forecast', priority: 15,
      }, w, 'soft-enterprise-forecast');
    }
  }
  for (const [key, w, qty] of ENTERPRISE_BIG_ORDERS) {
    const s = REPLAY_SKUS.find((x) => x.key === key);
    add({
      demandId: 'ent-big:' + key + ':w' + (w + 1), source: 'enterprise-order', sourceRef: 'ENT-' + key + '-' + (w + 1),
      buyerKey: 'enterprise-bulk', channel: 'enterprise', productId: s.productId, specId: s.specId, qty, unit: '件',
      earliestSlot: w, dueSlot: w, toleranceSlots: 0, allowShift: false, committed: true, tier: 'committed', priority: 100,
    }, w, 'hard-enterprise-order');
  }
  for (const [key, w, qty] of RETAIL_SPOT_ORDERS) {
    const s = REPLAY_SKUS.find((x) => x.key === key);
    add({
      demandId: 'ret-hard:' + key + ':w' + (w + 1), source: 'order', sourceRef: 'ORD-' + key + '-' + (w + 1),
      buyerKey: 'retail-members', channel: 'retail', productId: s.productId, specId: s.specId, qty, unit: '件',
      earliestSlot: w, dueSlot: w, toleranceSlots: 0, allowShift: false, committed: true, tier: 'committed', priority: 100,
    }, w, 'hard-retail-order');
  }
  const categories = Array.from(new Set(REPLAY_SKUS.map((s) => s.categoryId))).map((categoryId) => ({
    categoryId, periodSlots: REPLAY_META.periodSlots, carryoverMax: 3, channels: ['retail', 'enterprise'],
  }));
  const skus = REPLAY_SKUS.map((s) => ({
    productId: s.productId, specId: s.specId, categoryId: s.categoryId, baseUnit: '件',
    capacityBySlot: new Array(T).fill(s.capacityPerSlot), minBatchQty: s.minBatchQty, yieldRate: 1, onHandQty: 0, safetyStockQty: 0,
  }));
  const input = {
    asOf: REPLAY_META.asOf, horizon: T, slotDays: REPLAY_META.slotDays, capacitySource: 'synthetic-replay-assumption',
    assumptions: [
      '26 周确定性合成历史（季节、促销峰值、企业大单、每周自动计划承诺、零售/企业软预测），不是真实历史或 A/B 样本。',
      '容量与最小批量为回放显式假设：大米 64/周、车厘子 52/周、抽纸 60/周（均为「件」），4 周一配额周期，权重零售:企业=2:1。',
      '自动计划承诺与企业大单/零售现货订单标记为硬承诺（earliest=due=到达周，不移动）；零售与企业软预测窗口为 [w-1,w+1]，目标 due=w+1，不延迟 due。',
    ],
    categories, skus, demands,
    policy: { quotaRule: 'weighted', channelWeights: { retail: 2, enterprise: 1 }, maxBatchLookahead: 6, freezeSlots: 0, allowCarryover: true, carryoverMax: 3 },
  };
  return { input, skus: REPLAY_SKUS, meta: { ...REPLAY_META, totalDemandQty: sum(demands.map((d) => d.qty)), hardDemandQty: sum(demands.filter((d) => d.committed).map((d) => d.qty)), softDemandQty: sum(demands.filter((d) => !d.committed).map((d) => d.qty)), demandCount: demands.length, hardDemandCount: demands.filter((d) => d.committed).length, softDemandCount: demands.filter((d) => !d.committed).length, skuCount: skus.length, categoryCount: categories.length, kinds: { retailPeakWeeks: RETAIL_PEAK_WEEKS.map((w) => w + 1), enterprisePeakWeeks: ENTERPRISE_PEAK_WEEKS.map((w) => w + 1), enterpriseBigOrders: ENTERPRISE_BIG_ORDERS.map(([k, w, q]) => ({ sku: k, week: w + 1, qty: q })), retailSpotOrders: RETAIL_SPOT_ORDERS.map(([k, w, q]) => ({ sku: k, week: w + 1, qty: q })) } } };
}

function weekStartIso(asOfMs, weekIndex) {
  return new Date(asOfMs + weekIndex * REPLAY_META.slotDays * 86400000).toISOString();
}

function baselineMetrics(input, capacityBySku) {
  const T = input.horizon;
  const demandByWeek = new Array(T).fill(0);
  const hardByWeek = new Array(T).fill(0);
  const softByWeek = new Array(T).fill(0);
  const skuByWeek = new Map();
  const buyerReq = new Map();
  let hardTotal = 0;
  for (const d of input.demands) {
    const arrival = Number.isInteger(d.arrivalWeek) ? d.arrivalWeek : Math.min(T - 1, Number.isInteger(d.dueSlot) ? d.dueSlot : 0);
    demandByWeek[arrival] += d.qty;
    if (d.committed) { hardByWeek[arrival] += d.qty; hardTotal += d.qty; } else softByWeek[arrival] += d.qty;
    if (!skuByWeek.has(d.productId)) skuByWeek.set(d.productId, new Array(T).fill(0));
    skuByWeek.get(d.productId)[arrival] += d.qty;
    buyerReq.set(d.buyerKey || d.channel, (buyerReq.get(d.buyerKey || d.channel) || 0) + d.qty);
  }
  const total = sum(demandByWeek);
  const mean = total / T;
  const variance = sum(demandByWeek.map((v) => (v - mean) ** 2)) / T;
  const cv = mean > 0 ? Math.sqrt(variance) / mean : null;
  const peakToMean = mean > 0 ? Math.max(...demandByWeek) / mean : null;
  const totalCapacity = sum(Array.from(skuByWeek.keys()).map((pid) => capacityBySku.get(pid) || 0));
  const caps = Array.from(skuByWeek.keys()).map((pid) => capacityBySku.get(pid) || 0);
  const capTotal = sum(caps);
  const utilizations = demandByWeek.map((q) => (capTotal > 0 ? q / capTotal : null));
  const maxUtil = utilizations.every((v) => v !== null) ? Math.max(...utilizations) : null;
  const overloadWeeks = utilizations.filter((v) => v !== null && v > 1 + 1e-9).length;
  const releases = input.demands.map((d) => ({ demandId: d.demandId, qty: d.qty, buyerKey: d.buyerKey || d.channel }));
  // 基线 = 到达周首槽整批释放，不合并；买家满足率均为 1
  const fairness = Array.from(buyerReq.values()).map((req) => 1);
  const sumX = sum(fairness);
  const sumSq = sum(fairness.map((x) => x * x));
  const jain = fairness.length >= 2 && sumSq > 0 ? round((sumX * sumX) / (fairness.length * sumSq)) : null;
  return {
    label: 'A 基线：每周到达需求于该周首槽集中释放（不跨周平准；不受周容量上限约束）',
    cv: round(cv), peakToMean: round(peakToMean), peakCapacityRatio: round(maxUtil), overloadWeeks,
    committedOnTimeFillRate: hardTotal > 0 ? 1 : null,
    committedBacklogQty: 0, backlogQty: 0, maxDelaySlots: 0, avgDelaySlots: 0, mergeRate: 0,
    jainFairness: jain, fairnessGroups: fairness.length, totalReleasedQty: total, releaseCount: releases.length,
    weeklySeries: demandByWeek.map((v) => round(v)), weeklyUtilization: utilizations.map((v) => round(v)),
    hardByWeek: hardByWeek.map((v) => round(v)), softByWeek: softByWeek.map((v) => round(v)),
  };
}

/** 纯函数：执行同一份快照的 A/B 离线回放，返回结构化结果（不读写文件） */
export function runReplay26w() {
  const { input, meta } = buildReplay26wInput();
  const T = input.horizon;
  const capacityBySku = new Map(input.skus.map((s) => [s.productId, s.capacityBySlot[0]]));
  const totalCapacity = sum(input.skus.map((s) => s.capacityBySlot[0]));
  const baseline = baselineMetrics(input, capacityBySku);
  const plan = planCadence(input);
  if (!plan.ok) throw new Error('CadenceQuota 回放失败：' + (plan.error && plan.error.message));

  const demandById = new Map(input.demands.map((d) => [d.demandId, d]));
  const hardDemands = input.demands.filter((d) => d.committed === true);
  const hardTotal = sum(hardDemands.map((d) => d.qty));
  const hardTrace = plan.trace.filter((t) => t.demandId && demandById.get(t.demandId) && demandById.get(t.demandId).committed);
  let hardOnTimeQty = 0;
  let hardMaxDelay = 0;
  let hardOutsideWindow = 0;
  for (const t of hardTrace) {
    const d = demandById.get(t.demandId);
    const due = Number.isInteger(d.dueSlot) ? d.dueSlot : T - 1;
    const earliest = Number.isInteger(d.earliestSlot) ? d.earliestSlot : 0;
    if (t.slotIndex <= due + 1e-9) hardOnTimeQty += t.qty;
    hardMaxDelay = Math.max(hardMaxDelay, Math.max(0, t.slotIndex - due));
    if (t.slotIndex < earliest || t.slotIndex > due) hardOutsideWindow += t.qty;
  }
  const committedBacklogQty = sum(plan.backlog.filter((b) => b.committed).map((b) => b.remainingQty));
  const hardFulfilledQty = sum(hardTrace.map((t) => t.qty));
  const hardOnTimeFillRate = hardTotal > 0 ? round(hardOnTimeQty / hardTotal) : null;
  const hardGuardPassed = hardFulfilledQty === hardTotal && hardOnTimeQty === hardTotal && committedBacklogQty === 0 && hardMaxDelay === 0 && hardOutsideWindow === 0;

  const baselineSeries = baseline.weeklySeries;
  const cadenceSeries = plan.metrics.series.slice();
  const weeks = [];
  for (let w = 0; w < T; w += 1) {
    const baselineQty = baselineSeries[w];
    const cadenceQty = cadenceSeries[w];
    const hardQty = sum(input.demands.filter((d) => d.committed && (Number.isInteger(d.arrivalWeek) ? d.arrivalWeek : d.dueSlot) === w).map((d) => d.qty));
    weeks.push({
      week: w + 1, startAt: weekStartIso(Date.parse(REPLAY_META.asOf), w),
      demandQty: baselineQty, hardDemandQty: round(hardQty), softDemandQty: round(baselineQty - hardQty),
      capacity: totalCapacity,
      baselineReleaseQty: baselineQty, baselineUtilization: totalCapacity > 0 ? round(baselineQty / totalCapacity) : null,
      baselineOverCapacity: baselineQty > totalCapacity + 1e-9,
      cadenceReleaseQty: cadenceQty, cadenceUtilization: totalCapacity > 0 ? round(cadenceQty / totalCapacity) : null,
      cadenceOverCapacity: cadenceQty > totalCapacity + 1e-9,
      cadenceCumulativeReleaseQty: round(sum(cadenceSeries.slice(0, w + 1))),
    });
  }
  const cadencePeakQty = cadenceSeries.length ? Math.max(...cadenceSeries) : 0;
  const cadenceMaxUtil = totalCapacity > 0 ? cadencePeakQty / totalCapacity : null;
  const cadenceOverloadWeeks = weeks.filter((w) => w.cadenceOverCapacity).length;

  const cadence = {
    label: 'B CadenceQuota v1（影子排程：配额令牌 + 结转≤3期 + 低负载选槽 + 有界合批）',
    cv: plan.metrics.periodCV, peakToMean: plan.metrics.peakToMean,
    peakCapacityRatio: round(cadenceMaxUtil), overloadWeeks: cadenceOverloadWeeks,
    committedOnTimeFillRate: hardOnTimeFillRate,
    committedBacklogQty, backlogQty: plan.metrics.backlogQty,
    maxDelaySlots: plan.metrics.maxDelaySlots, avgDelaySlots: plan.metrics.avgDelaySlots,
    mergeRate: plan.metrics.mergeRate, jainFairness: plan.metrics.jainFairness,
    fairnessGroups: plan.metrics.jainGroupCount || null,
    totalReleasedQty: plan.metrics.releaseQty, releaseCount: plan.metrics.releaseCount,
    weeklySeries: cadenceSeries.map((v) => round(v)),
    weeklyUtilization: cadenceSeries.map((v) => (totalCapacity > 0 ? round(v / totalCapacity) : null)),
    planId: plan.cadencePlan.planId, policyVersion: plan.cadencePlan.policyVersion,
    normalizedLoadPeak: plan.metrics.peakToCapacity,
    internalAllFirstSlotBaseline: {
      peakToMean: plan.metrics.baselinePeakToMean, periodCV: plan.metrics.baselinePeriodCV,
      peakToCapacityNormalized: plan.metrics.baselinePeakToCapacity,
    },
  };
  const alternativeBaselineAllFirstSlot = {
    label: '参考：把同一批需求全部塞入第 1 周首槽（全局首槽；引擎内置 baselineComparison 口径）',
    cv: 5, peakToMean: 26, peakQty: sum(input.demands.map((d) => d.qty)),
    peakCapacityRatio: round(totalCapacity > 0 ? sum(input.demands.map((d) => d.qty)) / totalCapacity : null),
  };
  const conservation = {
    demandTotalQty: sum(input.demands.map((d) => d.qty)),
    baselineReleasedQty: baseline.totalReleasedQty,
    cadenceReleasedQty: plan.metrics.releaseQty,
    cadenceBacklogQty: plan.metrics.backlogQty,
    conservationOk: sum(input.demands.map((d) => d.qty)) === baseline.totalReleasedQty && baseline.totalReleasedQty === plan.metrics.releaseQty + plan.metrics.backlogQty,
  };
  const result = {
    meta: {
      ...REPLAY_META,
      ...meta.kinds, // 仅结构化周次/大单说明，不含函数；保持 JSON 可序列化
      kinds: meta.kinds,
      demandCount: meta.demandCount, hardDemandCount: meta.hardDemandCount, softDemandCount: meta.softDemandCount,
      totalDemandQty: meta.totalDemandQty, hardDemandQty: meta.hardDemandQty, softDemandQty: meta.softDemandQty,
      skuCount: meta.skuCount, categoryCount: meta.categoryCount, weekCount: T, totalWeeklyCapacity: totalCapacity,
      periodSlots: REPLAY_META.periodSlots, slotDays: REPLAY_META.slotDays, horizonSlots: T,
      policy: input.policy, skus: input.skus.map((s) => ({ productId: s.productId, specId: s.specId, categoryId: s.categoryId, baseUnit: s.baseUnit, capacityPerSlot: s.capacityBySlot[0], minBatchQty: s.minBatchQty })),
      baselineDefinition: '每周到达需求全部在该周首槽集中释放（不跨周平准、不做配额令牌/合批；忽略周容量上限，仅作波形基线）',
      cadenceDefinition: '同一输入经 planCadence 计算的影子排程（加权配额+令牌 floor+结转≤3期+低负载选槽+有界合批）',
    },
    weeks,
    comparison: {
      baseline, cadence,
      delta: {
        cvDropPct: pctChange(baseline.cv, cadence.cv),
        peakToMeanDropPct: pctChange(baseline.peakToMean, cadence.peakToMean),
        peakCapacityRatioDropPct: pctChange(baseline.peakCapacityRatio, cadence.peakCapacityRatio),
        overloadWeeksReduced: baseline.overloadWeeks - cadence.overloadWeeks,
        hardOnTimeFillRateDeltaPts: hardOnTimeFillRate === null || baseline.committedOnTimeFillRate === null ? null : round((hardOnTimeFillRate - baseline.committedOnTimeFillRate) * 100, 2),
        backlogQtySame: baseline.backlogQty === cadence.backlogQty,
        mergeRateDelta: round((cadence.mergeRate || 0) - baseline.mergeRate, 4),
        jainFairnessDelta: round((cadence.jainFairness || 0) - baseline.jainFairness, 4),
      },
      alternativeBaselineAllFirstSlot,
    },
    hardCommitmentGuard: {
      committedTotalQty: hardTotal, committedFulfilledQty: hardFulfilledQty, committedOnTimeQty: hardOnTimeQty,
      committedOnTimeFillRate: hardOnTimeFillRate, committedBacklogQty, hardMaxDelaySlots: hardMaxDelay,
      committedAllocationsOutsideWindowQty: hardOutsideWindow,
      rule: '硬承诺必须在 [earliestSlot, dueSlot] 内满足；回放中 due=到达周，不延迟；trace 中按最终槽位核验',
      passed: hardGuardPassed,
    },
    conservation,
    enginePlan: {
      ok: plan.ok, cadencePlan: plan.cadencePlan,
      backlogRows: plan.backlog.length, releaseOrders: plan.releaseOrders.length,
      metrics: plan.metrics,
    },
    artifacts: { reportMd: 'cadence-replay-report.md', reportJson: 'cadence-replay-report.json' },
  };
  if (!hardGuardPassed) throw new Error('回放硬承诺护栏未通过：硬承诺被延迟或进入 backlog');
  if (!conservation.conservationOk) throw new Error('回放总量不守恒');
  return result;
}

const fmt = (v, d = 4) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? '—/不适用' : Number(v).toFixed(d));
const fmtPct = (v, d = 1) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? '—/不适用' : (Number(v) * 100).toFixed(d) + '%');

export function renderReplayMarkdown(result) {
  const m = result.meta;
  const a = result.comparison.baseline;
  const b = result.comparison.cadence;
  const d = result.comparison.delta;
  const lines = [];
  lines.push('# CadenceQuota v1 · 26 周离线回放报告（V2-R6）');
  lines.push('');
  lines.push('> **重要边界（先读）**：' + m.caveat);
  lines.push('> - 数据：`' + m.dataSource + '`（确定性合成 26 周历史，含季节、促销峰值、企业大单、每周自动计划承诺、零售/企业软预测）；本地工作区没有可读取的 26 周真实历史导出文件，`sxg:demand:history` 只在浏览器运行时累积。');
  lines.push('> - 这是**离线回放**，不是线上 A/B 实验，不能外推真实业务收益；容量与最小批量是显式回放假设。');
  lines.push('');
  lines.push('## 一、口径');
  lines.push('');
  lines.push('- 时间：`' + m.asOf + '` 起 26 周，每周 1 槽（slotDays=7），每 4 周一配额周期，加权渠道权重零售:企业=2:1，结转最多 3 期并摊到后续槽。');
  lines.push('- 同一需求 / 同一容量：3 个回放 SKU（均为「件」），周容量合计 **' + m.totalWeeklyCapacity + '**（' + m.skus.map((s) => s.productId + '=' + s.capacityPerSlot + '/周').join('、') + '）；最小批量 ' + m.skus.map((s) => s.productId + '=' + s.minBatchQty).join('、') + '。');
  lines.push('- 需求共 **' + m.demandCount + '** 条 / **' + m.totalDemandQty + '** 单位：硬承诺 **' + m.hardDemandCount + '** 条 / **' + m.hardDemandQty + '** 单位（每周自动计划承诺、企业大单、零售现货），软预测 **' + m.softDemandCount + '** 条 / **' + m.softDemandQty + '** 单位（窗口 `[w-1,w+1]`，`due=w+1`，可让渡；峰值周：零售 ' + m.kinds.retailPeakWeeks.join('、') + '，企业 ' + m.kinds.enterprisePeakWeeks.join('、') + '）。');
  lines.push('- **A 基线**：' + m.baselineDefinition + '。');
  lines.push('- **B CadenceQuota v1**：' + m.cadenceDefinition + '。');
  lines.push('');
  lines.push('## 二、汇总对照（同一需求 / 同一容量）');
  lines.push('');
  lines.push('| 指标 | A 基线（集中释放） | B CadenceQuota v1 | 差异 / 判定 |');
  lines.push('|---|---:|---:|---|');
  lines.push('| 周期 CV（σ_pop/μ，26 周释放序列） | ' + fmt(a.cv) + ' | ' + fmt(b.cv) + ' | 下降 **' + fmt(d.cvDropPct, 2) + '%**（越低越平稳） |');
  lines.push('| 峰均比 peak / mean | ' + fmt(a.peakToMean) + ' | ' + fmt(b.peakToMean) + ' | 下降 **' + fmt(d.peakToMeanDropPct, 2) + '%** |');
  lines.push('| 峰值周 / 总周容量 | ' + fmt(a.peakCapacityRatio) + ' | ' + fmt(b.peakCapacityRatio) + ' | 下降 ' + fmt(d.peakCapacityRatioDropPct, 2) + '%；超每周容量周数 ' + a.overloadWeeks + ' → ' + b.overloadWeeks + ' |');
  lines.push('| 硬承诺按时满足率（模拟计划口径） | ' + fmtPct(a.committedOnTimeFillRate) + ' | ' + fmtPct(b.committedOnTimeFillRate) + ' | 差 ' + fmt(d.hardOnTimeFillRateDeltaPts, 2) + ' 个百分点；**硬承诺护栏：' + (result.hardCommitmentGuard.passed ? '通过，未被延迟' : '未通过') + '** |');
  lines.push('| Hard backlog / 总 backlog（单位） | ' + a.committedBacklogQty + ' / ' + a.backlogQty + ' | ' + b.committedBacklogQty + ' / ' + b.backlogQty + ' | 不把缺口藏进 backlog；同批总量守恒 |');
  lines.push('| 最大延迟 / 平均延迟（槽） | ' + fmt(a.maxDelaySlots, 2) + ' / ' + fmt(a.avgDelaySlots, 3) + ' | ' + fmt(b.maxDelaySlots, 2) + ' / ' + fmt(b.avgDelaySlots, 3) + ' | 硬承诺延迟均为 0；软需求 `due=w+1` 内可提前/顺排，不超 due |');
  lines.push('| 合批率（按量，planned 释放） | ' + fmtPct(a.mergeRate) + ' | ' + fmtPct(b.mergeRate) + ' | 基线不跨需求合批；引擎按 sourceDemandIds≥2 合并 |');
  lines.push('| Jain 公平指数（买家组满足率） | ' + fmt(a.jainFairness, 3) + ' | ' + fmt(b.jainFairness, 3) + ' | 3 个买家组；两种方案该回放中均全部满足，未观察到公平性下降 |');
  lines.push('| 释放总量（守恒） | ' + a.totalReleasedQty + ' | ' + b.totalReleasedQty + ' | 与需求总量 ' + m.totalDemandQty + ' 一致：' + (result.conservation.conservationOk ? '是' : '否') + ' |');
  lines.push('| 释放建议行数 | ' + a.releaseCount + ' | ' + b.releaseCount + ' | 基线逐需求原样释放；引擎合并为更少建议行 |');
  lines.push('');
  lines.push('> 参考（更极端的全塞首槽对照）：把同一批需求总量全部塞入第 1 周首槽时，峰均比 = ' + result.comparison.alternativeBaselineAllFirstSlot.peakToMean + '、CV = ' + result.comparison.alternativeBaselineAllFirstSlot.cv + '、首周容量占比 = ' + fmt(result.comparison.alternativeBaselineAllFirstSlot.peakCapacityRatio) + '。引擎内置 `baselineComparison` 也输出同类全塞首槽峰均比 ' + fmt(b.internalAllFirstSlotBaseline.peakToMean, 2) + '；本报告主对照 A 采用更接近日常“每周到达整批释放”的集中释放口径。');
  lines.push('');
  lines.push('## 三、26 周逐周需求 / 释放 / 容量');
  lines.push('');
  lines.push('| 周 | 周日开始(UTC) | 需求(件) | 其中硬承诺 | 其中软预测 | 周容量 | A 集中释放 | A 利用率 | B 引擎释放 | B 利用率 |');
  lines.push('|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const w of result.weeks) {
    lines.push('| W' + w.week + ' | ' + w.startAt.slice(0, 10) + ' | ' + w.demandQty + ' | ' + w.hardDemandQty + ' | ' + w.softDemandQty + ' | ' + w.capacity + ' | ' + w.baselineReleaseQty + ' | ' + fmtPct(w.baselineUtilization) + (w.baselineOverCapacity ? ' ⚠超载' : '') + ' | ' + w.cadenceReleaseQty + ' | ' + fmtPct(w.cadenceUtilization) + ' |');
  }
  lines.push('');
  lines.push('## 四、硬承诺护栏、守恒与公平');
  lines.push('');
  lines.push('- 硬承诺：总量 **' + result.hardCommitmentGuard.committedTotalQty + '** 单位；按时且足量满足 **' + result.hardCommitmentGuard.committedOnTimeQty + '** 单位；硬承诺 backlog **' + result.hardCommitmentGuard.committedBacklogQty + '**；硬承诺最大延迟 **' + result.hardCommitmentGuard.hardMaxDelaySlots + '** 槽；越窗分配 **' + result.hardCommitmentGuard.committedAllocationsOutsideWindowQty + '** 单位；护栏判定：**' + (result.hardCommitmentGuard.passed ? 'PASS' : 'FAIL') + '**。');
  lines.push('- 守恒：需求总量 ' + result.conservation.demandTotalQty + ' = 基线释放 ' + result.conservation.baselineReleasedQty + ' = 引擎释放 ' + result.conservation.cadenceReleasedQty + ' + backlog ' + result.conservation.cadenceBacklogQty + '（' + (result.conservation.conservationOk ? '一致' : '不一致') + '）。');
  lines.push('- 买家组：auto-plan-members（自动计划承诺）、retail-members（零售软预测+现货）、enterprise-bulk（企业大单+软预测）。Jain：基线 ' + fmt(a.jainFairness, 3) + ' / 引擎 ' + fmt(b.jainFairness, 3) + '（3 组全部满足）。');
  lines.push('- 引擎计划：planId `' + b.planId + '`，policyVersion `' + b.policyVersion + '`；仅影子建议，不创建订单/批次/扣款。');
  lines.push('');
  lines.push('## 五、结论（仅限离线模型算术）');
  lines.push('');
  lines.push('1. 在**同一份合成需求与容量**下，把每周到达的整批需求改为 CadenceQuota v1 的受约节拍释放后，26 周峰值周总量 ' + Math.max(...a.weeklySeries) + ' → ' + Math.max(...b.weeklySeries) + ' 单位、峰均比 ' + fmt(a.peakToMean) + ' → ' + fmt(b.peakToMean) + '、CV ' + fmt(a.cv) + ' → ' + fmt(b.cv) + '；峰值 / 周容量 ' + fmt(a.peakCapacityRatio) + ' → ' + fmt(b.peakCapacityRatio) + '，超每周容量周数 ' + a.overloadWeeks + ' → ' + b.overloadWeeks + '。');
  lines.push('2. 平滑**没有牺牲硬承诺**：硬承诺 ' + result.hardCommitmentGuard.committedOnTimeQty + '/' + result.hardCommitmentGuard.committedTotalQty + ' 按时且足量，硬承诺 backlog 0、最大延迟 0；总量守恒，backlog 0；合批率 ' + fmtPct(b.mergeRate) + '，Jain 公平指数 ' + fmt(b.jainFairness, 3) + ' 不下降。');
  lines.push('3. 这只证明**该确定性合成场景下引擎的算术机制**（配额令牌 + 结转 + 低负载选槽 + 合批）能把集中释放波形摊平；不是线上业务结果。上线前仍需真实历史回放、真实产能/成本/交期数据校准和志愿试点 A/B。');
  lines.push('');
  lines.push('复现：`cd 产品\\定期购\\工程; node tools/cadence-replay-26w.mjs`（同输入结果完全一致）；结构化数据见 `cadence-replay-report.json`。');
  lines.push('');
  return lines.join('\n');
}

export function writeReplayArtifacts(outDir) {
  const result = runReplay26w();
  const dir = outDir ? path.resolve(outDir) : 'C:/shuangxiugou/.dsh/artifacts/dingqigou-20261224-cadence-engine';
  fs.mkdirSync(dir, { recursive: true });
  const md = renderReplayMarkdown(result);
  fs.writeFileSync(path.join(dir, 'cadence-replay-report.md'), md, 'utf8');
  fs.writeFileSync(path.join(dir, 'cadence-replay-report.json'), JSON.stringify(result, null, 2), 'utf8');
  return result;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const arg = (name, fallback) => { const i = process.argv.indexOf('--' + name); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
  const out = arg('out', 'C:/shuangxiugou/.dsh/artifacts/dingqigou-20261224-cadence-engine');
  const result = writeReplayArtifacts(out);
  if (!process.argv.includes('--quiet')) {
    const a = result.comparison.baseline;
    const b = result.comparison.cadence;
    console.log('26-week replay (synthetic offline, NOT real A/B) -> ' + out);
    console.log('baseline: CV=' + a.cv + ' peak/mean=' + a.peakToMean + ' peak/cap=' + a.peakCapacityRatio + ' overloadWeeks=' + a.overloadWeeks + ' hardOnTimeFill=' + a.committedOnTimeFillRate);
    console.log('cadence : CV=' + b.cv + ' peak/mean=' + b.peakToMean + ' peak/cap=' + b.peakCapacityRatio + ' overloadWeeks=' + b.overloadWeeks + ' hardOnTimeFill=' + b.committedOnTimeFillRate + ' backlog=' + b.backlogQty + ' mergeRate=' + b.mergeRate + ' jain=' + b.jainFairness);
    console.log('delta   : CV drop=' + result.comparison.delta.cvDropPct + '% peak/mean drop=' + result.comparison.delta.peakToMeanDropPct + '% hardGuard=' + (result.hardCommitmentGuard.passed ? 'PASS' : 'FAIL') + ' conservation=' + result.conservation.conservationOk);
  }
}
