#!/usr/bin/env node
/**
 * CadenceQuota v1 影子引擎 · 自检（≥100 断言，零外部依赖）
 * 运行：node tools/cadence-engine-check.mjs
 * 覆盖：输入校验 / 配额守恒 / 令牌 / 结转 / 硬承诺优先 / 软需求平准 / 合批 / 单位 / 预算 / 良率 /
 *       指标复算 / 平滑对照 / 确定性 / API 只读保证 / fake localStorage / 页面静态与路由。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const src = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const engine = await import(pathToFileURL(path.join(ROOT, 'src/js/core/cadence-engine.js')).href);
const api = await import(pathToFileURL(path.join(ROOT, 'src/js/api/cadence-api.js')).href);
const constants = await import(pathToFileURL(path.join(ROOT, 'src/js/core/constants.js')).href);
const { ALGORITHM, planCadence, validateCadenceInput, computeCadenceMetrics } = engine;

let passed = 0;
let failed = 0;
const failures = [];
const section = (name) => console.log('\n— ' + name + ' —');
function check(name, cond, detail = '') {
  if (cond) {
    passed += 1;
  } else {
    failed += 1;
    failures.push({ name, detail: String(detail).slice(0, 700) });
    console.log('✗ ' + name + (detail ? ' → ' + String(detail).slice(0, 500) : ''));
  }
  return Boolean(cond);
}
function eq(actual, expected, name) {
  return check(name, Object.is(actual, expected), 'actual=' + JSON.stringify(actual) + ' expected=' + JSON.stringify(expected));
}
function near(actual, expected, name, eps = 1e-5) {
  const ok = typeof actual === 'number' && Number.isFinite(actual) && Math.abs(actual - expected) <= eps;
  return check(name, ok, 'actual=' + actual + ' expected=' + expected + ' (±' + eps + ')');
}
const clone = (v) => JSON.parse(JSON.stringify(v));
const sum = (arr) => arr.reduce((a, b) => a + Number(b || 0), 0);

const ASOF = '2026-12-24T00:00:00.000Z';
const ASOF_MS = Date.parse(ASOF);

function sku(over = {}) {
  return {
    productId: 'p1', specId: 's1', categoryId: 'c1', baseUnit: '件',
    capacityPerSlot: 100, minBatchQty: 1, yieldRate: 1, onHandQty: 0, safetyStockQty: 0,
    ...over,
  };
}
function dem(over = {}) {
  return {
    demandId: 'd1', source: 'manual', sourceRef: 'ref1', buyerKey: 'b1', channel: 'retail',
    productId: 'p1', specId: 's1', qty: 10, unit: '件', dueSlot: 0, earliestSlot: 0,
    toleranceSlots: 0, committed: false, tier: 'normal', priority: 0,
    ...over,
  };
}
function inp(over = {}) {
  const T = over.horizon ?? 4;
  const cats = over.categories !== undefined ? over.categories : [{ categoryId: 'c1', periodSlots: T, carryoverMax: 3, channels: ['retail'] }];
  return {
    asOf: ASOF, horizon: T, slotDays: 1, capacitySource: 'test-assumption',
    categories: cats,
    skus: over.skus || [sku()],
    demands: over.demands || [],
    policy: { quotaRule: 'equal', maxBatchLookahead: 6, freezeSlots: 0, allowCarryover: true, carryoverMax: 3, ...(over.policy || {}) },
    ...(over.extra || {}),
  };
}
const planOf = (over) => planCadence(inp(over));
const findDemand = (d, id, source) => (d || []).find((x) => x.demandId === id && (!source || x.source === source));

class FakeStorage {
  constructor(seed = {}) {
    this.map = new Map();
    for (const [k, v] of Object.entries(seed)) this.map.set(k, typeof v === 'string' ? v : JSON.stringify(v));
    this.setCalls = [];
    this.removeCalls = [];
  }
  get length() { return this.map.size; }
  key(i) { return Array.from(this.map.keys())[i] ?? null; }
  getItem(k) { return this.map.has(String(k)) ? this.map.get(String(k)) : null; }
  setItem(k, v) { this.setCalls.push(String(k)); this.map.set(String(k), String(v)); }
  removeItem(k) { this.removeCalls.push(String(k)); this.map.delete(String(k)); }
  dump() { return Object.fromEntries(Array.from(this.map.entries()).sort((a, b) => (a[0] < b[0] ? -1 : 1))); }
}

/* ================================================================== *
 * 1. 导出、纯函数纪律、校验
 * ================================================================== */
section('1 导出 / 纯函数纪律 / 输入校验');
eq(ALGORITHM, 'CadenceQuota-v1', '导出 ALGORITHM = CadenceQuota-v1');
eq(typeof planCadence, 'function', '导出 planCadence 函数');
eq(typeof validateCadenceInput, 'function', '导出 validateCadenceInput 函数');
eq(typeof computeCadenceMetrics, 'function', '导出 computeCadenceMetrics 函数');
const engineSource = src('src/js/core/cadence-engine.js');
check('核心零依赖（无 import / require）', !/^\s*(import|const .*require\()/m.test(engineSource) && !/require\s*\(/.test(engineSource));
check('核心无当前时间 / 随机 / 浏览器存储标识', !/Date\.now|Math\.random|localStorage|sessionStorage|\bwindow\b|\bdocument\b/.test(engineSource));
check('核心无隐藏全局读取', !/globalThis\./.test(engineSource));

let v = validateCadenceInput(null);
eq(v.valid, false, 'null 输入校验不通过');
eq(v.errors[0].code, 'INPUT_REQUIRED', 'null 输入错误码 INPUT_REQUIRED');
v = validateCadenceInput(inp());
eq(v.valid, true, '最小合法输入校验通过');
eq(v.errors.length, 0, '最小合法输入无 errors');
const validInputSnapshot = JSON.stringify(inp());
planCadence(inp());
eq(JSON.stringify(inp()), validInputSnapshot, 'planCadence 不修改输入（可重放）');
v = validateCadenceInput(inp({ horizon: 0 }));
eq(v.valid, false, 'horizon=0 非法');
check('horizon=0 错误码 HORIZON_INVALID', v.errors.some((e) => e.code === 'HORIZON_INVALID'));
v = validateCadenceInput(inp({ horizon: 53 }));
eq(v.valid, false, 'horizon=53 超过上限');
check('horizon=53 错误码 HORIZON_TOO_LARGE', v.errors.some((e) => e.code === 'HORIZON_TOO_LARGE'));
v = validateCadenceInput(inp({ extra: { asOf: 'not-a-date' } }));
eq(v.valid, false, 'asOf 非法');
check('asOf 非法错误码 ASOF_INVALID', v.errors.some((e) => e.code === 'ASOF_INVALID'));
v = validateCadenceInput(inp({ extra: { slotDays: 0 } }));
eq(v.valid, false, 'slotDays=0 非法');
v = validateCadenceInput(inp({ policy: { quotaRule: 'foo' } }));
eq(v.valid, false, 'quotaRule 非法');
check('quotaRule 错误码 QUOTA_RULE_INVALID', v.errors.some((e) => e.code === 'QUOTA_RULE_INVALID'));
v = validateCadenceInput(inp({ skus: [sku({ baseUnit: '' })] }));
eq(v.valid, false, 'SKU 缺 baseUnit 校验不通过');
check('SKU 缺单位错误码 SKU_UNIT_REQUIRED', v.errors.some((e) => e.code === 'SKU_UNIT_REQUIRED'));
let bad = planCadence(inp({ skus: [sku({ baseUnit: '' })] }));
eq(bad.ok, false, 'SKU 缺单位时 planCadence.ok=false');
eq(bad.error.code, 'INVALID_INPUT', '无效输入返回 INVALID_INPUT');
check('无效计划不含释放建议', Array.isArray(bad.releaseOrders) && bad.releaseOrders.length === 0);
check('无效计划 metrics 全为不适用 / 0', bad.metrics.periodCV === null && bad.metrics.peakToMean === null && bad.metrics.committedFillRate === null && bad.metrics.backlogQty === 0);

v = validateCadenceInput(inp({ demands: [dem({ unit: '' })] }));
eq(v.valid, false, '需求缺 unit 校验不通过（不静默当同单位）');
check('需求缺 unit 错误码 DEMAND_UNIT_REQUIRED', v.errors.some((e) => e.code === 'DEMAND_UNIT_REQUIRED'));
for (const [label, qty] of [['0', 0], ['负数', -3], ['小数', 1.5], ['NaN', 'abc']]) {
  v = validateCadenceInput(inp({ demands: [dem({ qty })] }));
  check('需求 qty ' + label + ' 校验不通过', !v.valid && v.errors.some((e) => e.code === 'DEMAND_QTY_INVALID'), JSON.stringify(v.errors));
}
v = validateCadenceInput(inp({ demands: [dem({ demandId: '' })] }));
check('缺少 demandId 校验不通过', !v.valid && v.errors.some((e) => e.code === 'DEMAND_ID_REQUIRED'));
v = validateCadenceInput(inp({ demands: [dem()], skus: [sku(), sku({ specId: 's1' })] }));
check('重复 SKU 校验不通过', !v.valid && v.errors.some((e) => e.code === 'SKU_DUPLICATE'));
for (const rate of [0, -0.2, 1.2]) {
  v = validateCadenceInput(inp({ skus: [sku({ yieldRate: rate })] }));
  check('yieldRate=' + rate + ' 校验不通过', !v.valid && v.errors.some((e) => e.code === 'YIELD_RATE_INVALID'));
}
for (const mb of [0, -1]) {
  v = validateCadenceInput(inp({ skus: [sku({ minBatchQty: mb })] }));
  check('minBatchQty=' + mb + ' 校验不通过', !v.valid && v.errors.some((e) => e.code === 'MIN_BATCH_INVALID'));
}
v = validateCadenceInput(inp({ skus: [sku({ capacityPerSlot: -5 })] }));
check('负产能校验不通过', !v.valid && v.errors.some((e) => e.code === 'CAPACITY_INVALID'));
v = validateCadenceInput(inp({ skus: [sku({ capacityBySlot: [10, -2, 10, 10] })] }));
check('负 capacityBySlot 校验不通过', !v.valid && v.errors.some((e) => e.code === 'CAPACITY_INVALID'));
v = validateCadenceInput(inp({ categories: 'bad' }));
check('categories 非数组校验不通过', !v.valid && v.errors.some((e) => e.code === 'CATEGORIES_INVALID'));
v = validateCadenceInput(inp({ policy: { channelWeights: { retail: -1 } } }));
check('负渠道权重校验不通过', !v.valid && v.errors.some((e) => e.code === 'CHANNEL_WEIGHT_INVALID'));

const empty = planOf({ horizon: 4, demands: [] });
eq(empty.ok, true, '空需求合法且产出计划');
eq(empty.releaseOrders.length, 0, '空需求 releaseOrders 为空');
eq(empty.backlog.length, 0, '空需求 backlog 为空');
eq(empty.metrics.periodCV, null, '空需求 CV=null');
eq(empty.metrics.peakToMean, null, '空需求 peakToMean=null');
eq(empty.metrics.committedFillRate, null, '空需求硬承诺满足率=null');
eq(empty.metrics.mergeRate, null, '空需求合批率=null');
eq(empty.metrics.jainFairness, null, '空需求公平指数=null');
eq(empty.metrics.belowBaselineRatio, null, '空需求低于基线占比=null');
eq(empty.metrics.avgDelaySlots, null, '空需求平均延迟=null');
eq(empty.metrics.maxDelaySlots, null, '空需求最大延迟=null');
eq(empty.metrics.backlogQty, 0, '空需求 backlogQty=0');
eq(empty.metrics.baselineComparison.baseline.peakToMean, null, '空需求基线峰均比=null');

let p = planOf({ horizon: 1, demands: [dem({ unit: '箱', qty: 2, committed: true })] });
eq(p.ok, true, '单位不一致仍产出计划');
eq(p.releaseOrders.length, 0, '单位不一致无释放建议');
eq(p.backlog.length, 1, '单位不一致进入 backlog');
eq(p.backlog[0].reasonCode, 'unit-mismatch', '单位不一致 reason=unit-mismatch');
eq(p.backlog[0].remainingQty, 2, '单位不一致保留原数量');
eq(p.backlog[0].committed, true, '单位不一致硬承诺标记保留');
check('单位不一致 exceptions 含 UNIT_MISMATCH', p.exceptions.some((e) => e.code === 'UNIT_MISMATCH'));
eq(p.metrics.committedTotal, 0, '不可计量硬承诺不计入 committedTotal');
eq(p.metrics.unquantifiedCommittedCount, 1, '不可计量硬承诺单独计数');
eq(p.metrics.backlogQty, 2, '单位不一致计入 backlogQty');
p = planOf({ horizon: 1, skus: [sku({ unitConversions: { '箱': 12 } })], demands: [dem({ unit: '箱', qty: 2, committed: true })] });
eq(p.releaseOrders.length, 1, '显式换算后生成释放建议');
eq(p.releaseOrders[0].qty, 24, '2 箱 ×12 换算为 24 件');
eq(p.releaseOrders[0].unit, '件', '释放单位归一为 baseUnit');
eq(p.backlog.length, 0, '换算成功无 backlog');
check('换算产生 UNIT_CONVERTED 告警', p.exceptions.some((e) => e.code === 'UNIT_CONVERTED'));
eq(p.metrics.committedTotal, 24, '换算后承诺总量为基本单位 24');
p = planOf({ horizon: 1, skus: [sku({ unitConversions: { '箱': 0.5 } })], demands: [dem({ unit: '箱', qty: 3 })] });
eq(p.releaseOrders.length, 0, '换算非整数不静默取整');
eq(p.backlog[0].reasonCode, 'unit-mismatch', '换算非整数进入 unit-mismatch');
p = planOf({ horizon: 1, demands: [dem({ productId: 'missing', specId: 'x', qty: 7 })] });
eq(p.releaseOrders.length, 0, '未知 SKU 无释放');
eq(p.backlog[0].reasonCode, 'unknown-sku', '未知 SKU reason=unknown-sku');
eq(p.backlog[0].remainingQty, 7, '未知 SKU 保留数量');
check('未知 SKU exceptions 含 UNKNOWN_SKU', p.exceptions.some((e) => e.code === 'UNKNOWN_SKU'));

p = planOf({ horizon: 1, demands: [dem({ demandId: 'dup', version: 1, qty: 10 }), dem({ demandId: 'dup', version: 2, qty: 20 })] });
eq(p.releaseOrders.length, 1, '重复 demandId 去重为一个需求');
eq(p.releaseOrders[0].qty, 20, '重复 demandId 保留高版本数量');
check('去重产生 DUPLICATE_DEMAND_DEDUPED', p.exceptions.some((e) => e.code === 'DUPLICATE_DEMAND_DEDUPED'));
p = planOf({ horizon: 1, demands: [dem({ demandId: 'dup', qty: 10 }), dem({ demandId: 'dup', qty: 99 })] });
eq(p.releaseOrders[0].qty, 10, '同版本重复 demandId 保留首个，不双计');

v = validateCadenceInput(inp({ policy: { maxBatchLookahead: 99 } }));
eq(v.valid, true, 'lookahead 超限不致命，归一化');
check('lookahead 超限告警 LOOKAHEAD_CLAMPED', v.warnings.some((w) => w.code === 'LOOKAHEAD_CLAMPED'));
p = planOf({ policy: { maxBatchLookahead: 99 } });
eq(p.cadencePlan.policy.maxBatchLookahead, 6, 'lookahead 实际钳制为 6');
const fallbackCat = planCadence({ asOf: ASOF, horizon: 2, slotDays: 1, skus: [sku({ categoryId: 'cat-x', capacityPerSlot: 10 })], demands: [dem({ dueSlot: 0 })] });
eq(fallbackCat.ok, true, '缺 categories 时仍可计算（默认单周期）');
eq(fallbackCat.cycleSlots.length, 2, '缺省品类按 horizon 分槽');
check('缺省品类产生 DEFAULTED / DEFAULT_CATEGORY 告警', fallbackCat.exceptions.some((e) => e.code === 'DEFAULT_CATEGORY' || e.code === 'CATEGORY_DEFAULTED'));

/* ================================================================== *
 * 2. 配额整数守恒 / 等额 / 权重 / 令牌 / 结转
 * ================================================================== */
section('2 配额整数守恒 / 等额 / 权重 / 令牌 / 结转');
const capInput = (cap, T = 4, channels = ['retail', 'enterprise', 'group'], extra = {}) => inp({
  horizon: T,
  categories: [{ categoryId: 'c1', periodSlots: T, carryoverMax: 3, channels }],
  skus: [sku({ capacityPerSlot: cap })],
  demands: [],
  policy: extra.policy || {},
});
let qp = planCadence(capInput(10, 4));
eq(qp.ok, true, '配额样例计划成功');
eq(qp.quotas.length, 3, '3 个渠道 × 1 周期 = 3 行配额');
eq(sum(qp.quotas.map((q) => q.baseLimitQty)), 40, '等额三渠道配额总和 = 总净产能 40');
eq(qp.quotas.map((q) => q.baseLimitQty).join(','), '14,13,13', '等额 40/3 最大余数 → [14,13,13]');
for (const q of qp.quotas) {
  const expected = q.baseLimitQty;
  check(q.channel + ' 令牌累计 floor 守恒，槽合计=配额', sum(q.slotTokens.map((t) => t.baseQty)) === expected, 'sum=' + sum(q.slotTokens.map((t) => t.baseQty)) + ' expected=' + expected);
  check(q.channel + ' 令牌公式逐槽一致', q.slotTokens.every((t, j) => t.baseQty === Math.floor((expected * (j + 1)) / 4) - Math.floor((expected * j) / 4)));
  check(q.channel + ' limit=base+carryIn', q.limitQty === q.baseLimitQty + q.carryInQty);
  check(q.channel + ' basis 标记等额保底', q.basis && q.basis.rule === 'equal' && q.basis.guaranteeMin1 === false);
}
eq(qp.quotas.find((q) => q.channel === 'retail').slotTokens.map((t) => t.baseQty).join(','), '3,4,3,4', '14 的令牌序列 [3,4,3,4]');
eq(qp.quotas.find((q) => q.channel === 'enterprise').slotTokens.map((t) => t.baseQty).join(','), '3,3,3,4', '13 的令牌序列 [3,3,3,4]');

qp = planCadence(capInput(10, 4, ['retail', 'enterprise', 'group'], { policy: { quotaRule: 'weighted', channelWeights: { retail: 9, enterprise: 1, group: 0 } } }));
eq(sum(qp.quotas.map((q) => q.baseLimitQty)), 40, '加权配额总和仍=40');
eq(qp.quotas.map((q) => q.baseLimitQty).join(','), '35,4,1', '权重 9:1:0 保底 1 → [35,4,1]');
check('权重 0 的渠道仍保底 1', qp.quotas.find((q) => q.channel === 'group').baseLimitQty === 1);
check('被保底渠道标记 guaranteeMin1', qp.quotas.find((q) => q.channel === 'group').basis.guaranteeMin1 === true);
eq(qp.quotas.find((q) => q.channel === 'retail').basis.rule, 'weighted', '加权规则写入 basis');

qp = planCadence({
  asOf: ASOF, horizon: 1, slotDays: 1,
  categories: [{ categoryId: 'c1', periodSlots: 1, carryoverMax: 3, channels: ['retail', 'enterprise'] }],
  skus: [sku({ capacityPerSlot: 5 })],
  demands: [],
  policy: { quotaRule: 'weighted', channelWeights: { retail: 9, enterprise: 1 } },
});
eq(qp.quotas.map((q) => q.baseLimitQty).join(','), '4,1', '总配额 5、权重 9:1 时保底 1 且守恒 → [4,1]');
eq(sum(qp.quotas.map((q) => q.baseLimitQty)), 5, '保底调整后总和仍为 5');

qp = planCadence(capInput(10, 4, ['retail', 'enterprise'], { policy: { quotaRule: 'weighted' } }));
eq(qp.quotas.map((q) => q.baseLimitQty).join(','), '20,20', '加权未显式给权重 → 默认等权 [20,20]');
check('加权且默认权重非零 → 不触发零权重回退标记', qp.quotas.every((q) => q.basis.rule === 'weighted' && q.basis.fallbackEqual === false));
qp = planCadence({
  asOf: ASOF, horizon: 4, slotDays: 1,
  categories: [{ categoryId: 'c1', periodSlots: 4, carryoverMax: 3, channels: { retail: 0, enterprise: 0 } }],
  skus: [sku({ capacityPerSlot: 10 })], demands: [], policy: { quotaRule: 'weighted' },
});
check('渠道权重全为 0 → 回退等额并告警', qp.quotas.every((q) => q.basis.fallbackEqual === true) && qp.exceptions.some((e) => e.code === 'CHANNEL_WEIGHTS_ZERO_FALLBACK'));
eq(qp.quotas.map((q) => q.baseLimitQty).join(','), '20,20', '零权重回退等额 → [20,20]');

qp = planCadence({
  asOf: ASOF, horizon: 5, slotDays: 1,
  categories: [{ categoryId: 'c1', periodSlots: 5, carryoverMax: 3, channels: ['retail', 'enterprise'] }],
  skus: [sku({ capacityPerSlot: 7 })], demands: [], policy: { quotaRule: 'equal' },
});
eq(sum(qp.quotas.map((q) => q.baseLimitQty)), 35, '奇数总量 35 两渠道配额守恒');
eq(qp.quotas.map((q) => q.baseLimitQty).join(','), '18,17', '35/2 最大余数 → [18,17]');
eq(sum(qp.quotas[0].slotTokens.map((t) => t.baseQty)), 18, '18 的令牌跨 5 槽守恒');

qp = planCadence(capInput(10, 4, ['retail', 'enterprise'], { policy: { quotaRule: 'equal', channelWeights: { retail: 99, enterprise: 1 } } }));
eq(qp.quotas.map((q) => q.baseLimitQty).join(','), '20,20', 'equal 规则忽略权重 → [20,20]');

/* 结转：未用配额最多 3 期并摊到后续槽 */
const carryBase = (extraPolicy = {}, T = 8, P = 4, carryoverMax = 3) => inp({
  horizon: T,
  categories: [{ categoryId: 'c1', periodSlots: P, carryoverMax, channels: ['retail'] }],
  skus: [sku({ capacityPerSlot: 10 })],
  demands: [],
  policy: { allowCarryover: true, carryoverMax: 3, ...extraPolicy },
});
qp = planCadence(carryBase());
const q0 = qp.quotas.find((q) => q.periodIndex === 0);
const q1 = qp.quotas.find((q) => q.periodIndex === 1);
eq(q0.baseLimitQty, 40, 'P0 基础配额 40');
eq(q0.carryOutQty, 40, 'P0 无需求 → 未用基础配额 40 全部结转');
eq(q0.carryExpiredQty, 0, 'P0 结转未过期（还有后续周期）');
eq(q1.carryInQty, 40, 'P1 接收结转 40');
eq(q1.limitQty, 80, 'P1 限额 = 基础 40 + 结转 40');
eq(q1.slotTokens.map((t) => t.carryInQty).join(','), '10,10,10,10', '结转 40 摊到 P1 四个槽 → 每槽 10，不一次倒出');
eq(sum(q1.slotTokens.map((t) => t.allowedQty)), 80, 'P1 每槽允许令牌合计=限额 80');
check('P1 carrySources 指向 P0', q1.carrySources.length === 1 && q1.carrySources[0].sourcePeriodIndex === 0 && q1.carrySources[0].amount === 40);
eq(q1.slotTokens[0].baseQty + q1.slotTokens[0].carryInQty, 20, 'P1 首槽允许 = 基础 10 + 结转 10');

qp = planCadence(carryBase({}, 20, 2, 3));
eq(qp.quotas.length, 10, '20 槽/P2 → 10 个周期配额行');
const srcRow = qp.quotas[0];
eq(srcRow.baseLimitQty, 20, 'P0 基础配额 20');
eq(srcRow.carryOutQty, 20, 'P0 结转出 20');
const carryEdges = qp.quotas.flatMap((target) => target.carrySources.map((s) => ({ target, ...s })));
const fromP0 = carryEdges.filter((e) => e.sourceQuotaId === srcRow.quotaId);
eq(fromP0.reduce((a, e) => a + e.amount, 0), 20, 'P0 结转 20 全部分摊到后续周期，不重复不漏');
check('P0 结转只落入后续 3 个周期内（P1–P3）', fromP0.every((e) => e.target.periodIndex >= 1 && e.target.periodIndex <= 3));
check('P0 结转不进入第 4 个后续周期', qp.quotas.filter((q) => q.periodIndex >= 4).every((q) => q.carrySources.every((s) => s.sourcePeriodIndex !== 0)));
eq(fromP0.flatMap((e) => e.slotAdds.map((x) => x.amount)).join(','), '4,4,3,3,3,3', 'P0 结转 20 摊到后续 6 槽 → [4,4,3,3,3,3]');
check('P1 carrySources 记录来自 P0 的 8（槽 2,3 各 4）', qp.quotas[1].carrySources.some((s) => s.sourcePeriodIndex === 0 && s.amount === 8 && s.slotAdds.map((x) => x.amount).join(',') === '4,4'));
check('P4 不接收 P0，但接收 P1/P2/P3 的结转', qp.quotas[4].carrySources.every((s) => s.sourcePeriodIndex !== 0) && [1, 2, 3].every((p) => qp.quotas[4].carrySources.some((s) => s.sourcePeriodIndex === p)));
for (const row of qp.quotas) {
  const outgoing = carryEdges.filter((e) => e.sourceQuotaId === row.quotaId).reduce((a, e) => a + e.amount, 0);
  check(row.periodId + ' 结转出 = 后续实际摊入合计', outgoing === row.carryOutQty, 'out=' + row.carryOutQty + ' actual=' + outgoing);
  check(row.periodId + ' 每个来源期限 ≤3 期且不向过去结转', row.carrySources.every((s) => row.periodIndex - s.sourcePeriodIndex >= 1 && row.periodIndex - s.sourcePeriodIndex <= 3));
  check(row.periodId + ' carrySources.amount 与 slotAdds 合计一致', row.carrySources.every((s) => sum(s.slotAdds.map((x) => x.amount)) === s.amount));
}
eq(qp.quotas[1].basis.carryoverLimitPeriods, 3, '配额 basis 记录结转最多 3 期');

qp = planCadence(carryBase({}, 8, 4, 1));
eq(qp.quotas[1].carryInQty, 40, 'carryoverMax=1 时 P0 未用 40 全入 P1');
eq(qp.quotas[1].slotTokens.map((t) => t.carryInQty).join(','), '10,10,10,10', 'carryoverMax=1 仍摊到 P1 各槽');
qp = planCadence(carryBase({ allowCarryover: false }));
eq(qp.quotas.reduce((a, q) => a + q.carryInQty, 0), 0, 'allowCarryover=false 无任何结转入');
eq(qp.quotas[0].carryOutQty, 0, 'allowCarryover=false 无结转出');
eq(qp.quotas[0].carryExpiredQty, 40, '禁止结转时未用配额记过期');
qp = planCadence(carryBase({}, 8, 4, 0));
eq(qp.quotas[1].carryInQty, 0, 'carryoverMax=0 不结转');
qp = planCadence(carryBase({ carryoverMax: 9 }, 8, 4, 3));
check('policy carryoverMax>3 被钳制并告警', qp.ok && qp.exceptions.some((e) => e.code === 'CARRYOVER_CLAMPED'));
eq(qp.quotas[1].carryInQty, 40, 'carryoverMax 被钳制为 3 仍能结转 40');

/* 未用 = 基础配额 - 实际基础使用（硬承诺也消耗额度） */
qp = planCadence(inp({
  horizon: 8,
  categories: [{ categoryId: 'c1', periodSlots: 4, carryoverMax: 3, channels: ['retail'] }],
  skus: [sku({ capacityPerSlot: 10 })],
  demands: [dem({ demandId: 'h1', qty: 1, committed: true, dueSlot: 0, earliestSlot: 0 })],
}));
eq(qp.quotas[0].baseLimitQty, 40, '硬承诺场景 P0 基础配额 40');
eq(qp.quotas[0].reservedQty, 1, '硬承诺预留 1');
eq(qp.quotas[0].usedQty, 1, 'P0 已用 1');
eq(qp.quotas[0].carryOutQty, 39, 'P0 未用 39 结转');
eq(qp.quotas[1].carryInQty, 39, 'P1 结转入 39');
eq(qp.quotas[1].slotTokens.map((t) => t.carryInQty).join(','), '10,10,10,9', '结转 39 摊到 4 槽 → [10,10,10,9]');

/* 结转真正被后续需求使用（P1 零售需求用基础 + 结转令牌） */
const carryUse = planCadence(inp({
  horizon: 8,
  categories: [{ categoryId: 'c1', periodSlots: 4, carryoverMax: 3, channels: ['retail', 'enterprise'] }],
  skus: [sku({ capacityPerSlot: 10 })],
  demands: [dem({ demandId: 'use-carry', qty: 40, channel: 'retail', earliestSlot: 4, dueSlot: 7, toleranceSlots: 0, allowShift: false })],
  policy: { allowCarryover: true, carryoverMax: 3 },
}));
const retailP1 = carryUse.quotas.find((q) => q.periodIndex === 1 && q.channel === 'retail');
eq(carryUse.backlog.length, 0, '结转令牌可补足后续周期软需求 → 无 backlog');
eq(retailP1.baseLimitQty, 20, 'P1 零售基础配额 20');
eq(retailP1.carryInQty, 20, 'P1 零售接收 P0 未用 20');
eq(retailP1.carryUsedQty, 20, 'P1 实际使用结转令牌 20');
eq(retailP1.usedQty, 40, 'P1 零售实际分配 40');
eq(retailP1.overflowQty, 0, '使用结转后不超额');
eq(retailP1.slotTokens.map((t) => t.carryInQty).join(','), '5,5,5,5', '零售结转 20 摊到 4 槽每槽 5');
eq(carryUse.metrics.series.slice(4, 8).join(','), '10,10,10,10', 'P1 四槽达到容量 10 的好品释放');
check('pass2 分配 trace 规则为 soft-carryover', carryUse.trace.some((t) => t.rule === 'soft-carryover' && t.inputsUsed.carry === true));

/* 硬承诺优先于渠道配额令牌（可超额但显式记录） */
const hardOverQuota = planCadence(inp({
  horizon: 4,
  categories: [{ categoryId: 'c1', periodSlots: 4, carryoverMax: 0, channels: ['retail', 'enterprise'] }],
  skus: [sku({ capacityPerSlot: 10 })],
  demands: [
    dem({ demandId: 'hard-big', qty: 35, channel: 'retail', committed: true, earliestSlot: 0, dueSlot: 3 }),
    dem({ demandId: 'soft-ent', qty: 5, channel: 'enterprise', earliestSlot: 0, dueSlot: 3, toleranceSlots: 0, allowShift: false }),
  ],
  policy: { allowCarryover: false },
}));
const retailRow = hardOverQuota.quotas.find((q) => q.channel === 'retail');
const entRow = hardOverQuota.quotas.find((q) => q.channel === 'enterprise');
eq(retailRow.baseLimitQty, 20, '零售基础配额 20');
eq(retailRow.usedQty, 35, '硬承诺实际占用 35');
eq(retailRow.overflowQty, 15, '硬承诺超出零售配额 15 显式记录');
eq(retailRow.reservedQty, 35, '硬承诺预留=35');
eq(entRow.usedQty, 5, '软企业需求使用剩余容量 5');
eq(sum(hardOverQuota.releaseOrders.map((r) => r.qty)), 40, '总容量 40 全部由硬承诺+软需求占用');
check('硬承诺超配额产生 HARD_COMMITMENT_OVER_QUOTA 例外', hardOverQuota.exceptions.some((e) => e.code === 'HARD_COMMITMENT_OVER_QUOTA'));
eq(hardOverQuota.metrics.committedFillRate, 1, '硬承诺全部满足=1');
check('硬承诺令牌超节拍仍可分配（slot0 overPace）', retailRow.slotTokens[0].usedQty >= 10 && retailRow.slotTokens[0].overPaceQty >= 0);

/* ================================================================== *
 * 3. 硬承诺优先 / 软需求低负载 / 冻结 / 预算 / 产能 / 良率
 * ================================================================== */
section('3 硬承诺优先 / 软负载均衡 / 冻结 / 预算 / 产能 / 良率');
let r = planOf({
  horizon: 1, skus: [sku({ capacityPerSlot: 100 })],
  demands: [
    dem({ demandId: 'soft-high', qty: 60, priority: 999, committed: false }),
    dem({ demandId: 'hard-low', qty: 60, priority: 0, committed: true }),
  ],
});
eq(r.releaseOrders.length, 1, '硬+软同槽合并为一条释放建议');
eq(r.releaseOrders[0].qty, 100, '容量 100 全部占用（释放建议合并）');
const hardTrace = r.trace.find((t) => t.demandId === 'hard-low');
eq(hardTrace.qty, 60, '低优先级硬承诺仍先获得 60');
eq(r.metrics.committedFulfilled, 60, '硬承诺满足量 60');
eq(r.metrics.committedFillRate, 1, '硬承诺满足率 1（不被高优先软需求挤出）');
eq(r.backlog.length, 1, '仅软需求剩余进 backlog');
eq(r.backlog[0].demandId, 'soft-high', 'backlog 为软需求');
eq(r.backlog[0].remainingQty, 20, '软需求缺口 20');
eq(r.backlog[0].reasonCode, 'capacity', '容量不足 reason=capacity');
eq(r.backlog[0].committed, false, '软需求 backlog 非硬承诺');
eq(r.metrics.backlogQty, 20, 'backlogQty=20');
eq(r.trace.reduce((a, t) => a + t.qty, 0) + r.metrics.backlogQty, 120, '守恒：释放 100 + backlog 20 = 120');

r = planOf({
  horizon: 4, skus: [sku({ capacityPerSlot: 100 })],
  categories: [{ categoryId: 'c1', periodSlots: 4, carryoverMax: 3, channels: ['retail'] }],
  demands: [
    dem({ demandId: 's-a', qty: 30, dueSlot: 3, earliestSlot: 0, toleranceSlots: 0, allowShift: false }),
    dem({ demandId: 's-b', qty: 30, dueSlot: 3, earliestSlot: 0, toleranceSlots: 0, allowShift: false }),
    dem({ demandId: 's-c', qty: 30, dueSlot: 3, earliestSlot: 0, toleranceSlots: 0, allowShift: false }),
    dem({ demandId: 's-d', qty: 30, dueSlot: 3, earliestSlot: 0, toleranceSlots: 0, allowShift: false }),
  ],
});
eq(r.releaseOrders.length, 4, '四条 30 单位软需求各成一槽建议');
eq(r.releaseOrders.map((x) => x.qty).join(','), '30,30,30,30', '各槽释放量 30（负载均衡）');
eq(r.releaseOrders.map((x) => x.slotIndex).join(','), '0,1,2,3', '四条软需求被摊到 0,1,2,3 槽，避免挤在同槽');
eq(r.metrics.series.join(','), '30,30,30,30', '槽序列 [30,30,30,30]');
near(r.metrics.periodCV, 0, '完全均衡序列 CV=0');
near(r.metrics.peakToMean, 1, '完全均衡序列峰均比=1');
eq(r.metrics.backlogQty, 0, '软需求全部满足无 backlog');

r = planOf({
  horizon: 3, skus: [sku({ capacityPerSlot: 10 })],
  categories: [{ categoryId: 'c1', periodSlots: 3, carryoverMax: 3, channels: ['retail'] }],
  demands: [
    dem({ demandId: 'h0', qty: 10, committed: true, dueSlot: 0, earliestSlot: 0 }),
    dem({ demandId: 's1', qty: 10, dueSlot: 2, earliestSlot: 0, toleranceSlots: 0, allowShift: false }),
    dem({ demandId: 's2', qty: 10, dueSlot: 2, earliestSlot: 0, toleranceSlots: 0, allowShift: false }),
  ],
});
eq(r.trace.find((t) => t.demandId === 'h0').slotIndex, 0, '硬承诺固定在到期槽 0');
eq(r.trace.find((t) => t.demandId === 's1').slotIndex, 1, '软需求 s1 避开已占满的槽 0，选槽 1');
eq(r.trace.find((t) => t.demandId === 's2').slotIndex, 2, '软需求 s2 选剩余低负载槽 2');
eq(r.metrics.committedFillRate, 1, '硬承诺满足率=1');

r = planOf({
  horizon: 4, skus: [sku({ capacityPerSlot: 10 })],
  categories: [{ categoryId: 'c1', periodSlots: 4, carryoverMax: 3, channels: ['retail'] }],
  demands: [dem({ demandId: 'h-split', qty: 15, committed: true, earliestSlot: 0, dueSlot: 3 })],
});
eq(r.releaseOrders.length, 2, '硬承诺 15 跨两槽拆成 2 条释放建议');
eq(r.releaseOrders.map((x) => x.qty).join(','), '10,5', '硬承诺按最早可行槽 10+5 分配');
eq(r.releaseOrders.map((x) => x.slotIndex).join(','), '0,1', '硬承诺占用槽 0 与槽 1');
eq(r.backlog.length, 0, '窗口内可满足硬承诺无 backlog');
eq(r.metrics.avgDelaySlots, 0, '硬承诺未超 due 槽，平均延迟=0');
eq(r.metrics.maxDelaySlots, 0, '硬承诺未超 due 槽，最大延迟=0');

r = planOf({
  horizon: 4, skus: [sku({ capacityPerSlot: 10 })],
  categories: [{ categoryId: 'c1', periodSlots: 4, carryoverMax: 3, channels: ['retail'] }],
  demands: [dem({ demandId: 'h-late', qty: 10, committed: true, earliestSlot: 2, dueSlot: 2 })],
});
eq(r.releaseOrders.length, 1, '硬承诺仅 earliest=due=2 时生成 1 条');
eq(r.releaseOrders[0].slotIndex, 2, '硬承诺不提前到空槽 0，而放在 earliest=2');
eq(r.metrics.committedFillRate, 1, '硬承诺满足率=1');

r = planOf({
  horizon: 2, skus: [sku({ capacityPerSlot: 10 })],
  categories: [{ categoryId: 'c1', periodSlots: 2, carryoverMax: 3, channels: ['retail'] }],
  demands: [dem({ demandId: 'h-short', qty: 15, committed: true, earliestSlot: 0, dueSlot: 0 })],
});
eq(r.releaseOrders.length, 1, '硬承诺超窗口容量只释放 1 槽');
eq(r.releaseOrders[0].qty, 10, '硬承诺槽 0 释放 10');
eq(r.backlog.length, 1, '硬承诺超窗余量进入 backlog');
eq(r.backlog[0].committed, true, '硬承诺 backlog 标记 committed=true');
eq(r.backlog[0].reasonCode, 'capacity', '硬承诺超窗 reason=capacity');
eq(r.backlog[0].remainingQty, 5, '硬承诺 backlog 余量 5');
eq(r.backlog[0].earliestFeasibleSlot, 1, '硬承诺 backlog 最早可行槽=1');
eq(r.backlog[0].earliestFeasibleSlotId, 'slot-2', 'earliestFeasibleSlotId=slot-2');
near(r.metrics.committedFillRate, 10 / 15, '硬承诺满足率=10/15');
eq(r.metrics.backlogQty, 5, 'backlogQty=5');

r = planOf({
  horizon: 2, skus: [sku({ capacityPerSlot: 100 })],
  categories: [{ categoryId: 'c1', periodSlots: 2, carryoverMax: 3, channels: ['retail'] }],
  demands: [dem({ demandId: 's-fill', qty: 25, earliestSlot: 0, dueSlot: 1, toleranceSlots: 0, allowShift: false })],
});
eq(r.releaseOrders.length, 1, '容量紧张时单条软需求可跨槽部分满足');
eq(r.releaseOrders[0].qty, 25, '25 单位全部满足');
eq(r.metrics.backlogQty, 0, '无积压');
const partialOverload = planOf({
  horizon: 2, skus: [sku({ capacityPerSlot: 10 })],
  categories: [{ categoryId: 'c1', periodSlots: 2, carryoverMax: 3, channels: ['retail'] }],
  demands: [dem({ demandId: 's-over', qty: 25, earliestSlot: 0, dueSlot: 1, toleranceSlots: 0, allowShift: false })],
});
eq(partialOverload.releaseOrders.reduce((a, x) => a + x.qty, 0), 20, '容量上限 2×10=20 全部利用');
eq(partialOverload.backlog.length, 1, '超载部分进入 backlog');
eq(partialOverload.backlog[0].reasonCode, 'capacity', '超载 backlog reason=capacity');
eq(partialOverload.backlog[0].remainingQty, 5, '部分满足后缺口 5 不丢失');
eq(partialOverload.metrics.backlogQty, 5, '超载 backlogQty=5');
eq(partialOverload.metrics.committedFulfilled, 0, '无硬承诺时 committedFulfilled=0');
eq(partialOverload.metrics.committedFillRate, null, '无硬承诺时 hard fill rate=null（不报假 0/1）');

r = planOf({
  horizon: 3, skus: [sku({ capacityPerSlot: 10 })],
  categories: [{ categoryId: 'c1', periodSlots: 3, carryoverMax: 3, channels: ['retail'] }],
  demands: [
    dem({ demandId: 'h-frozen', qty: 10, committed: true, dueSlot: 0, earliestSlot: 0 }),
    dem({ demandId: 's-frozen', qty: 10, dueSlot: 1, earliestSlot: 0, toleranceSlots: 0, allowShift: false }),
    dem({ demandId: 's-open', qty: 10, dueSlot: 2, earliestSlot: 0, toleranceSlots: 0, allowShift: false }),
  ],
  policy: { freezeSlots: 2 },
});
eq(r.trace.find((t) => t.demandId === 'h-frozen').slotIndex, 0, '冻结窗口内硬承诺仍可占用槽 0');
eq(findDemand(r.backlog, 's-frozen').reasonCode, 'freeze', '窗口全在冻结区的软需求 → backlog freeze');
eq(findDemand(r.backlog, 's-frozen').remainingQty, 10, '冻结软需求数量 10 保留');
const sOpenTrace = r.trace.find((t) => t.demandId === 's-open');
check('冻结窗口外软需求可排入槽 ≥2', sOpenTrace && sOpenTrace.slotIndex >= 2, JSON.stringify(sOpenTrace));
check('冻结槽 state=locked 且 frozen=true', r.cycleSlots[0].state === 'locked' && r.cycleSlots[0].frozen === true && r.cycleSlots[2].state === 'open');

r = planOf({
  horizon: 2, skus: [sku({ capacityPerSlot: 10 })],
  demands: [dem({ demandId: 'bad-window', qty: 5, earliestSlot: 1, dueSlot: 0 })],
});
eq(r.backlog.length, 1, 'earliest>due 空窗口进入 backlog');
eq(r.backlog[0].reasonCode, 'no-feasible-slot', '空窗口 reason=no-feasible-slot');
eq(r.backlog[0].remainingQty, 5, '空窗口保留数量 5');

/* 预算护栏 */
r = planOf({ horizon: 1, demands: [dem({ demandId: 'budget-over', qty: 3, unitPriceCents: 100, maxBudgetCents: 250 })] });
eq(r.releaseOrders.length, 0, '总价 300 > 预算 250 不释放');
eq(r.backlog[0].reasonCode, 'budget', '预算超限 reason=budget');
eq(r.backlog[0].remainingQty, 3, '预算超限保留数量 3');
check('预算超限 exceptions 含 BUDGET_EXCEEDED', r.exceptions.some((e) => e.code === 'BUDGET_EXCEEDED'));
r = planOf({ horizon: 1, demands: [dem({ demandId: 'budget-fit', qty: 3, unitPriceCents: 100, maxBudgetCents: 300 })] });
eq(r.releaseOrders.length, 1, '总价 300 = 预算 300 可释放');
eq(r.backlog.length, 0, '预算边界不误拦');
r = planOf({ horizon: 1, demands: [dem({ demandId: 'budget-unit', qty: 3, unitPriceCents: 100, maxUnitPriceCents: 90 })] });
eq(r.backlog[0].reasonCode, 'budget', '单价超过 maxUnitPriceCents reason=budget');
r = planOf({ horizon: 1, demands: [dem({ demandId: 'budget-no-price', qty: 3, maxBudgetCents: 250 })] });
eq(r.releaseOrders.length, 1, '只给预算无单价时护栏跳过，不误阻断');
check('缺单价产生 PRICE_UNCONFIRMED 告警', r.exceptions.some((e) => e.code === 'PRICE_UNCONFIRMED'));
r = planOf({ horizon: 1, demands: [dem({ demandId: 'budget-scope', qty: 3, unitPriceCents: 100, maxBudgetCents: 300, budgetScope: 'unit' })] });
eq(r.releaseOrders.length, 1, 'budgetScope=unit 时只比较单价 100 ≤ 300 → 可释放');
r = planOf({ horizon: 1, demands: [dem({ demandId: 'budget-scope2', qty: 3, unitPriceCents: 301, maxBudgetCents: 300, budgetScope: 'unit' })] });
eq(r.backlog[0].reasonCode, 'budget', 'budgetScope=unit 时比较单价 301 > 300 → budget');

/* ATP / 在库 / 安全库存 */
r = planOf({ horizon: 3, skus: [sku({ capacityBySlot: [10, 10, 10], safetyStockQty: 2, onHandQty: 5 })], demands: [] });
eq(r.cycleSlots.map((s) => s.loads[0].capacity).join(','), '13,8,8', 'ATP：槽 0=10-2+5=13，后续=10-2=8');
eq(r.cycleSlots.map((s) => s.capacity).join(','), '13,8,8', '周期槽容量合计反映 ATP');
eq(r.cycleSlots[0].loads[0].utilization, 0, '空计划已分配 0、容量非 0 → 利用率=0（有定义）');
r = planOf({ horizon: 3, skus: [sku({ capacityBySlot: [100, 100, 100], onHandQty: 50, safetyStockQty: 10, availableBySlot: [5, 0, 7] })], demands: [] });
eq(r.cycleSlots.map((s) => s.loads[0].capacity).join(','), '5,0,7', '显式 availableBySlot 直接作为净可用，不再二次叠加');
r = planOf({ horizon: 2, skus: [sku({ capacityPerSlot: 0, onHandQty: 10, safetyStockQty: 0 })], demands: [dem({ qty: 4, earliestSlot: 0, dueSlot: 0 })] });
eq(r.cycleSlots.map((s) => s.loads[0].capacity).join(','), '10,0', '无产能仅在库：槽 0=10、槽 1=0');
eq(r.releaseOrders.length, 1, '仅有在库也能满足槽 0 的需求');

/* 良率：投入 = ceil(好品 / yieldRate)，损耗不算欠单 */
r = planOf({ horizon: 1, skus: [sku({ capacityPerSlot: 10, yieldRate: 0.8 })], demands: [dem({ qty: 8, unitPriceCents: 1 })] });
eq(r.releaseOrders.length, 1, 'yield 0.8 产能 10 可满足好品 8');
eq(r.releaseOrders[0].qty, 8, '输出好品数量 8（不把投入当产出）');
eq(r.releaseOrders[0].inputQty, 10, '投入=ceil(8/0.8)=10');
eq(r.backlog.length, 0, '良率场景无欠单');
r = planOf({ horizon: 1, skus: [sku({ capacityPerSlot: 10, yieldRate: 0.8 })], demands: [dem({ qty: 9, committed: true, dueSlot: 0 })] });
eq(r.releaseOrders[0].qty, 8, '好品 9 只能释放 8');
eq(r.releaseOrders[0].inputQty, 10, '释放 8 的投入仍是 10，不超产能');
eq(r.backlog.length, 1, '良率导致的不足进入 backlog');
eq(r.backlog[0].remainingQty, 1, '欠单 1 是好品缺口，不是良率损耗');
eq(r.backlog[0].reasonCode, 'capacity', '良率不足归类 capacity');
eq(r.metrics.committedFulfilled, 8, '硬承诺满足好品 8');
eq(r.metrics.committedTotal, 9, '硬承诺总好品需求 9');
near(r.metrics.committedFillRate, 8 / 9, '良率场景硬承诺满足率 8/9');
near(r.metrics.peakToCapacity, 1, '良率投入 10/容量 10 峰值产能比=1');
r = planOf({ horizon: 1, skus: [sku({ capacityPerSlot: 10, yieldRate: 0.8 })], demands: [dem({ qty: 7 })] });
eq(r.releaseOrders[0].qty, 7, '好品 7 释放 7');
eq(r.releaseOrders[0].inputQty, 9, '投入=ceil(7/0.8)=9');

/* 硬承诺预算仍显式受护栏（调用方给出时） */
r = planOf({ horizon: 1, demands: [dem({ demandId: 'h-budget', qty: 2, committed: true, unitPriceCents: 200, maxBudgetCents: 300 })] });
eq(r.backlog[0].reasonCode, 'budget', '显式预算护栏同样阻断硬承诺并标 committed');
eq(r.backlog[0].committed, true, '预算阻断的硬承诺仍标 committed');

/* ================================================================== *
 * 4. 最小批量 / 有界合批 / 硬承诺不越窗
 * ================================================================== */
section('4 最小批量 / 有界合批 / 硬承诺不越窗');
const batchBase = (demands, policy = {}, skuOver = {}) => ({
  horizon: 4,
  categories: [{ categoryId: 'c1', periodSlots: 4, carryoverMax: 0, channels: ['retail'] }],
  skus: [sku({ capacityPerSlot: 50, minBatchQty: 10, ...skuOver })],
  demands,
  policy: { allowCarryover: false, maxBatchLookahead: 6, ...policy },
});
r = planCadence(inp(batchBase([
  dem({ demandId: 'hard4', qty: 4, committed: true, earliestSlot: 0, dueSlot: 0 }),
  dem({ demandId: 'soft6', qty: 6, earliestSlot: 0, dueSlot: 1, toleranceSlots: 1, allowShift: true }),
])));
eq(r.ok, true, '硬 4 + 可让渡软 6 合批计划成功');
eq(r.releaseOrders.length, 1, '合批后只有 1 行释放建议');
eq(r.releaseOrders[0].qty, 10, '合批后达到最小批量 10');
eq(r.releaseOrders[0].slotIndex, 0, '合批落在硬承诺槽 0（软需求提前，延迟 0）');
eq(r.releaseOrders[0].productId, 'p1', 'releaseOrder 规格正确');
eq(r.releaseOrders[0].specId, 's1', 'releaseOrder specId 正确');
eq(r.releaseOrders[0].unit, '件', 'releaseOrder 单位 baseUnit');
eq(r.releaseOrders[0].origin, 'cadence-engine', "releaseOrder origin='cadence-engine'");
eq(r.releaseOrders[0].status, 'planned', 'releaseOrder status=planned');
eq(r.releaseOrders[0].minBatchQty, 10, 'releaseOrder minBatchQty=10');
eq(r.releaseOrders[0].sourceDemandIds.join(','), 'hard4,soft6', 'sourceDemandIds 包含两条来源');
eq(r.releaseOrders[0].batchCount, 2, '合批两条原始槽批次 batchCount=2');
eq(r.releaseOrders[0].mergedSlots.join(','), '0,1', 'mergedSlots=[0,1]');
check('planned 合批行 reasons 含 merged-adjacent-slots', r.releaseOrders[0].reasons.includes('merged-adjacent-slots'));
eq(r.backlog.length, 0, '合批后无 backlog');
eq(r.metrics.backlogQty, 0, '合批后 backlogQty=0');
eq(r.metrics.committedFulfilled, 4, '合批后硬承诺满足 4');
eq(r.metrics.committedFillRate, 1, '合批后硬承诺满足率=1');
near(r.metrics.mergeRate, 1, '合批率（按量）=10/10=1');
const soft6Trace = r.trace.find((t) => t.demandId === 'soft6');
eq(soft6Trace.rule, 'batch-merge', '被移动软需求 trace.rule=batch-merge');
eq(soft6Trace.originalSlotIndex, 1, '软需求原始分配槽=1');
eq(soft6Trace.slotIndex, 0, '软需求合批后槽=0');
eq(r.trace.find((t) => t.demandId === 'hard4').slotIndex, 0, '硬承诺槽位保持不变');

r = planCadence(inp(batchBase([
  dem({ demandId: 'hard4b', qty: 4, committed: true, earliestSlot: 1, dueSlot: 1 }),
  dem({ demandId: 'soft6b', qty: 6, earliestSlot: 0, dueSlot: 0, toleranceSlots: 1, allowShift: true }),
], { maxBatchLookahead: 1 })));
eq(r.releaseOrders.length, 1, '硬在槽1 + 软由槽0移入：仍可相邻合批');
eq(r.releaseOrders[0].slotIndex, 1, '合批落在硬承诺的槽 1（硬承诺不被移动到槽 0）');
eq(r.releaseOrders[0].qty, 10, '合批数量 10');
eq(r.releaseOrders[0].mergedSlots.join(','), '0,1', 'mergedSlots 记录 0 与 1');
eq(r.trace.find((t) => t.demandId === 'hard4b').slotIndex, 1, '硬承诺仍在原槽 1');
const s6b = r.trace.find((t) => t.demandId === 'soft6b');
eq(s6b.slotIndex, 1, '软需求被移到槽 1');
eq(s6b.originalSlotIndex, 0, '软需求原分配槽 0');
eq(r.metrics.avgDelaySlots, 0.6, '硬4延迟0 + 软6延迟1 → 加权平均 0.6 槽');
eq(r.metrics.maxDelaySlots, 1, '最大延迟 1 槽');
eq(r.metrics.committedFillRate, 1, '硬承诺仍全部满足');

r = planCadence(inp(batchBase([
  dem({ demandId: 'hb-low', qty: 4, committed: true, earliestSlot: 1, dueSlot: 1 }),
  dem({ demandId: 'sf-low', qty: 6, earliestSlot: 0, dueSlot: 0, toleranceSlots: 0, allowShift: false }),
])));
eq(r.releaseOrders.length, 1, '硬小批保留 + 固定软小批不移动 → 释放建议仅硬承诺小批');
eq(r.releaseOrders[0].slotIndex, 1, '硬承诺小批仍在槽 1（不越窗到槽 0）');
eq(r.releaseOrders[0].qty, 4, '硬承诺小批保留 qty=4');
eq(r.releaseOrders[0].status, 'planned', '硬承诺小批保留 planned');
check('硬承诺小批 reasons 含 committed-below-min-batch', r.releaseOrders[0].reasons.includes('committed-below-min-batch'));
eq(r.backlog.length, 1, '固定软小批进入 backlog');
eq(r.backlog[0].demandId, 'sf-low', 'backlog 为固定软需求');
eq(r.backlog[0].reasonCode, 'min-batch', '固定软小批 reason=min-batch');
eq(r.backlog[0].remainingQty, 6, '固定软小批剩余 6');
eq(r.metrics.committedFillRate, 1, '硬承诺小批仍计为已满足');
eq(r.metrics.backlogQty, 6, 'backlogQty=6');
check('产生 COMMITTED_BELOW_MIN_BATCH 与 MIN_BATCH_NOT_MET 例外', r.exceptions.some((e) => e.code === 'COMMITTED_BELOW_MIN_BATCH') && r.exceptions.some((e) => e.code === 'MIN_BATCH_NOT_MET'));

r = planCadence(inp(batchBase([dem({ demandId: 'hard-alone', qty: 5, committed: true, earliestSlot: 0, dueSlot: 0 })])));
eq(r.releaseOrders.length, 1, '单独硬承诺小批仍保留 releaseOrder');
eq(r.releaseOrders[0].qty, 5, '硬承诺小批数量 5');
eq(r.releaseOrders[0].status, 'planned', '硬承诺小批 status=planned');
eq(r.releaseOrders[0].reasons.join(','), 'committed-below-min-batch', '硬承诺小批原因明确');
eq(r.backlog.length, 0, '硬承诺小批不丢进 backlog');
eq(r.metrics.mergeRate, 0, '单来源释放 mergeRate=0（有定义）');
near(r.metrics.committedFillRate, 1, '硬承诺小批满足率=1');
check('硬承诺小批产生 COMMITTED_BELOW_MIN_BATCH 例外', r.exceptions.some((e) => e.code === 'COMMITTED_BELOW_MIN_BATCH'));

r = planCadence(inp(batchBase([dem({ demandId: 'soft-alone', qty: 5, earliestSlot: 0, dueSlot: 0 })])));
eq(r.releaseOrders.length, 0, '软小批不足最小批量且无法合批 → 不生成释放建议');
eq(r.backlog.length, 1, '软小批进入 backlog');
eq(r.backlog[0].reasonCode, 'min-batch', '软小批 backlog reason=min-batch');
eq(r.backlog[0].remainingQty, 5, '软小批 backlog 数量 5');
eq(r.metrics.releaseCount, 0, '无释放 releaseCount=0');
eq(r.metrics.mergeRate, null, '无释放 mergeRate=null');
eq(r.metrics.backlogQty, 5, 'backlogQty=5');
eq(r.metrics.periodCV, null, '无释放 CV=null');
check('软小批产生 MIN_BATCH_NOT_MET 例外', r.exceptions.some((e) => e.code === 'MIN_BATCH_NOT_MET'));

r = planCadence(inp(batchBase([
  dem({ demandId: 'flex-a', qty: 5, earliestSlot: 0, dueSlot: 0, toleranceSlots: 1, allowShift: true }),
  dem({ demandId: 'flex-b', qty: 5, earliestSlot: 0, dueSlot: 1, toleranceSlots: 1, allowShift: true }),
])));
eq(r.releaseOrders.length, 1, '两条可让渡软小批 5+5 合并为一个释放建议');
eq(r.releaseOrders[0].qty, 10, '合批数量达到最小批量 10');
eq(r.releaseOrders[0].slotIndex, 0, '两条软需求合批优先不产生延迟（都落槽 0）');
eq(r.releaseOrders[0].sourceDemandIds.length, 2, '合并来源两条需求');
eq(r.releaseOrders[0].mergedSlots.join(','), '0,1', 'mergedSlots=[0,1]');
eq(r.backlog.length, 0, '合并成功无 backlog');
near(r.metrics.mergeRate, 1, '两条软需求合批 mergeRate=1');
eq(r.metrics.avgDelaySlots, 0, '软需求合批到槽 0 相对 due 0/1 无延迟（提前不计）');

/* lookahead C 约束：C=0 不允许跨槽移动，C=1 允许相邻槽合并 */
const lookaheadDemands = [
  dem({ demandId: 'pin-low', qty: 5, earliestSlot: 0, dueSlot: 0, toleranceSlots: 0, allowShift: false }),
  dem({ demandId: 'flex-far', qty: 5, dueSlot: 3, toleranceSlots: 3, allowShift: true }),
];
r = planCadence(inp(batchBase(lookaheadDemands, { maxBatchLookahead: 0 })));
eq(r.releaseOrders.length, 0, 'C=0 时相邻小批不可移动合批');
eq(r.backlog.length, 2, 'C=0 两条小批均进 backlog(min-batch)');
check('C=0 两条 backlog reason 均为 min-batch', r.backlog.every((b) => b.reasonCode === 'min-batch'));
r = planCadence(inp(batchBase(lookaheadDemands, { maxBatchLookahead: 1 })));
eq(r.releaseOrders.length, 1, 'C=1 时允许相邻槽合批');
eq(r.releaseOrders[0].slotIndex, 0, '固定小批槽 0 吸纳邻槽软需求');
eq(r.releaseOrders[0].qty, 10, 'C=1 合批后数量 10');
eq(r.backlog.length, 0, 'C=1 合批后无 backlog');

/* 合批目标含延迟：可向前合并时不向后拖延 */
r = planCadence(inp(batchBase([
  dem({ demandId: 'obj-a', qty: 5, earliestSlot: 0, dueSlot: 0, toleranceSlots: 1, allowShift: true }),
  dem({ demandId: 'obj-b', qty: 5, earliestSlot: 0, dueSlot: 2, toleranceSlots: 1, allowShift: true }),
], { allowCarryover: false })));
eq(r.releaseOrders.length, 1, '目标场景两条软需求合并一条');
eq(r.releaseOrders[0].slotIndex, 0, '延迟槽数最小优先 → 合到较早槽 0');
eq(r.releaseOrders[0].qty, 10, '目标场景合并数量 10');

/* 同 SKU 不同规格不混批 */
r = planCadence(inp({
  horizon: 4,
  categories: [{ categoryId: 'c1', periodSlots: 4, carryoverMax: 0, channels: ['retail'] }],
  skus: [sku({ specId: 's1', capacityPerSlot: 50, minBatchQty: 10 }), sku({ specId: 's2', capacityPerSlot: 50, minBatchQty: 10 })],
  demands: [
    dem({ demandId: 'spec1', specId: 's1', qty: 5, earliestSlot: 0, dueSlot: 0, toleranceSlots: 1, allowShift: true }),
    dem({ demandId: 'spec2', specId: 's2', qty: 5, earliestSlot: 0, dueSlot: 0, toleranceSlots: 1, allowShift: true }),
  ],
  policy: { allowCarryover: false },
}));
eq(r.releaseOrders.length, 0, '不同规格的小批不合并');
eq(r.backlog.length, 2, '两个规格各自不足最小批量进 backlog');
eq(r.backlog.every((b) => b.reasonCode === 'min-batch'), true, '跨规格不合批均 reason=min-batch');

/* 合批移动不超目标槽容量 */
r = planCadence(inp({
  horizon: 4,
  categories: [{ categoryId: 'c1', periodSlots: 4, carryoverMax: 0, channels: ['retail'] }],
  skus: [sku({ capacityPerSlot: 10, minBatchQty: 10 })],
  demands: [
    dem({ demandId: 'cap-pin', qty: 5, earliestSlot: 0, dueSlot: 0, toleranceSlots: 0, allowShift: false }),
    dem({ demandId: 'cap-flex', qty: 5, earliestSlot: 0, dueSlot: 1, toleranceSlots: 1, allowShift: true }),
  ],
  policy: { allowCarryover: false },
}));
eq(r.releaseOrders.length, 1, '容量 10 的槽 0 接收 5 后合批至 10');
eq(r.releaseOrders[0].qty, 10, '合批恰好用满容量 10 不超载');
eq(r.metrics.peakToCapacity, 1, '合批后峰值产能比=1');
eq(r.metrics.backlogQty, 0, '合批后无 backlog');

/* 软固定小批（不可移动）与硬小批同在：硬保留、软 backlog；硬承诺永不越窗 */
r = planCadence(inp(batchBase([
  dem({ demandId: 'h-fix', qty: 3, committed: true, earliestSlot: 2, dueSlot: 2 }),
  dem({ demandId: 's-fix', qty: 4, earliestSlot: 2, dueSlot: 2, toleranceSlots: 0, allowShift: false }),
])));
eq(r.releaseOrders.length, 1, '硬 3 + 固定软 4 不足 10：仅保留硬承诺小批');
eq(r.releaseOrders[0].qty, 3, '硬承诺保留 3');
eq(r.releaseOrders[0].slotIndex, 2, '硬承诺仍在槽 2');
eq(r.backlog.length, 1, '固定软 4 回 backlog');
eq(r.backlog[0].reasonCode, 'min-batch', '固定软 4 backlog reason=min-batch');
eq(r.backlog[0].remainingQty, 4, '固定软 4 数量保留');
eq(r.metrics.committedFillRate, 1, '硬承诺满足率 1');

/* ================================================================== *
 * 5. 指标手算 / 对照 / 确定性
 * ================================================================== */
section('5 指标手算 / 平滑对照 / 确定性');
const metricInput = {
  asOf: ASOF, horizon: 4, slotDays: 1,
  categories: [{ categoryId: 'c1', periodSlots: 4, carryoverMax: 3, channels: ['retail'] }],
  skus: [sku({ capacityBySlot: [10, 10, 10, 10], industryBaseline: { calibrated: true, qty: 11, unit: '件' } })],
  demands: [
    dem({ demandId: 'd1', qty: 10, committed: true, buyerKey: 'A', dueSlot: 0 }),
    dem({ demandId: 'd2', qty: 5, committed: true, buyerKey: 'B', dueSlot: 2 }),
    dem({ demandId: 'd3', qty: 5, buyerKey: 'A', dueSlot: 1 }),
    dem({ demandId: 'd4', qty: 10, buyerKey: 'B', dueSlot: 3 }),
    dem({ demandId: 'd5', qty: 10, buyerKey: 'C', dueSlot: 3 }),
  ],
  policy: { quotaRule: 'equal', maxBatchLookahead: 6, freezeSlots: 0, allowCarryover: true, carryoverMax: 0 },
};
const loads = [0, 1, 2, 3].map(() => [{ productId: 'p1', specId: 's1', skuKey: 'p1::s1', unit: '件', capacity: 10, yieldRate: 1 }]);
const manualPlan = {
  cycleSlots: [0, 1, 2, 3].map((i) => ({ slotId: 'slot-' + (i + 1), index: i, capacity: 10, loads: loads[i], utilization: null })),
  releaseOrders: [
    { releaseId: 'r1', slotId: 'slot-1', slotIndex: 0, qty: 10, status: 'planned', sourceDemandIds: ['d1'], productId: 'p1', specId: 's1', unit: '件' },
    { releaseId: 'r2', slotId: 'slot-2', slotIndex: 1, qty: 10, status: 'planned', sourceDemandIds: ['d2', 'd3'], productId: 'p1', specId: 's1', unit: '件' },
    { releaseId: 'r3', slotId: 'slot-4', slotIndex: 3, qty: 10, status: 'planned', sourceDemandIds: ['d4'], productId: 'p1', specId: 's1', unit: '件' },
  ],
  backlog: [{ demandId: 'd5', remainingQty: 10, reasonCode: 'capacity', committed: false }],
  trace: [
    { demandId: 'd1', slotId: 'slot-1', slotIndex: 0, qty: 10, skuKey: 'p1::s1', productId: 'p1', specId: 's1', delaySlots: 0 },
    { demandId: 'd2', slotId: 'slot-2', slotIndex: 1, qty: 5, skuKey: 'p1::s1', productId: 'p1', specId: 's1', delaySlots: 0 },
    { demandId: 'd3', slotId: 'slot-2', slotIndex: 1, qty: 5, skuKey: 'p1::s1', productId: 'p1', specId: 's1', delaySlots: 0 },
    { demandId: 'd4', slotId: 'slot-4', slotIndex: 3, qty: 10, skuKey: 'p1::s1', productId: 'p1', specId: 's1', delaySlots: 0 },
  ],
};
const mm = computeCadenceMetrics(manualPlan, metricInput);
eq(mm.series.join(','), '10,10,0,10', '手算释放序列 [10,10,0,10]');
eq(mm.releaseQty, 30, '手算释放总量 30');
eq(mm.releaseCount, 3, '手算 planned 释放行数 3');
near(mm.periodCV, Math.sqrt(18.75) / 7.5, '手算周期 CV = sqrt(18.75)/7.5 ≈ 0.57735', 1e-5);
near(mm.peakToMean, 10 / 7.5, '手算峰均比 = 10/7.5 ≈ 1.33333', 1e-5);
near(mm.peakToCapacity, 1, '手算峰值产能比 = 10/10 = 1', 1e-5);
eq(mm.committedTotal, 15, '手算硬承诺总量 15');
eq(mm.committedFulfilled, 15, '手算硬承诺已满足 15');
near(mm.committedFillRate, 1, '手算硬承诺满足率 1');
eq(mm.backlogQty, 10, '手算 backlogQty=10');
eq(mm.avgDelaySlots, 0, '手算平均延迟 0');
eq(mm.maxDelaySlots, 0, '手算最大延迟 0');
near(mm.mergeRate, 10 / 30, '手算合批率 = 10/30', 1e-5);
eq(mm.mergedReleaseCount, 1, '手算合批行 1（r2）');
near(mm.belowBaselineRatio, 1, '手算校准基线低于占比 = 30/30 = 1（批量 10 < 基线 11）', 1e-5);
eq(mm.calibratedReleaseQty, 30, '手算参与校准基线的释放量 30');
eq(mm.jainGroupCount, 3, '手算公平指数买家组数 3（A/B/C）');
near(mm.jainFairness, 4 / 6, '手算 Jain = (1+1+0)^2/(3*(1+1+0)) = 0.666667', 1e-5);
near(mm.jainMinFill, 0, '手算最小买家满足率 0（C 未满足）', 1e-5);
near(mm.jainMaxFill, 1, '手算最大买家满足率 1（A/B 满足）', 1e-5);
near(mm.baselinePeakToMean, 4, '手算全塞首槽基线峰均比 = 4', 1e-5);
near(mm.baselinePeriodCV, Math.sqrt(3), '手算全塞首槽基线 CV = sqrt(3) ≈ 1.73205', 1e-5);
near(mm.baselinePeakToCapacity, 3, '手算全塞首槽基线峰值产能比 = 30/10 = 3', 1e-5);
check('手算 baselineComparison 结构给出平滑前后序列', mm.baselineComparison.baseline.series.join(',') === '30,0,0,0' && mm.baselineComparison.cadence.series.join(',') === '10,10,0,10');
near(mm.baselineComparison.improvement.peakToMeanDeltaPct, ((4 - 10 / 7.5) / 4) * 100, '手算峰均比改善百分比', 1e-4);

const uncal = computeCadenceMetrics(manualPlan, { ...metricInput, skus: [sku({ capacityBySlot: [10, 10, 10, 10], industryBaseline: { calibrated: false, medianBatchQty: 11, unit: '件' } })] });
eq(uncal.belowBaselineRatio, null, '未校准商品 belowBaselineRatio=null（不罚不计）');
eq(uncal.calibratedReleaseQty, 0, '未校准商品不进入校准释放量分母');

const oneBuyerInput = { ...metricInput, demands: metricInput.demands.map((d) => ({ ...d, buyerKey: 'A' })) };
const oneBuyer = computeCadenceMetrics(manualPlan, oneBuyerInput);
eq(oneBuyer.jainFairness, null, '只有一个买家组时 Jain=null（样本不足不计算）');

const delayInput = {
  asOf: ASOF, horizon: 4, slotDays: 1,
  categories: [{ categoryId: 'c1', periodSlots: 4, carryoverMax: 3, channels: ['retail'] }],
  skus: [sku({ capacityBySlot: [10, 10, 10, 10] })],
  demands: [dem({ demandId: 'dd1', qty: 10, dueSlot: 0 }), dem({ demandId: 'dd2', qty: 5, dueSlot: 1 })],
  policy: { quotaRule: 'equal' },
};
const delayPlan = {
  cycleSlots: [0, 1, 2, 3].map((i) => ({ slotId: 'slot-' + (i + 1), index: i, capacity: 10, loads: loads[i] })),
  releaseOrders: [
    { releaseId: 'x1', slotId: 'slot-3', slotIndex: 2, qty: 10, status: 'planned', sourceDemandIds: ['dd1'], productId: 'p1', specId: 's1', unit: '件' },
    { releaseId: 'x2', slotId: 'slot-2', slotIndex: 1, qty: 5, status: 'planned', sourceDemandIds: ['dd2'], productId: 'p1', specId: 's1', unit: '件' },
  ],
  backlog: [],
  trace: [
    { demandId: 'dd1', slotId: 'slot-3', slotIndex: 2, qty: 10, skuKey: 'p1::s1', productId: 'p1', specId: 's1' },
    { demandId: 'dd2', slotId: 'slot-2', slotIndex: 1, qty: 5, skuKey: 'p1::s1', productId: 'p1', specId: 's1' },
  ],
};
const dm = computeCadenceMetrics(delayPlan, delayInput);
near(dm.avgDelaySlots, (10 * 2 + 5 * 0) / 15, '手算加权平均延迟 = 20/15 ≈ 1.33333', 1e-5);
eq(dm.maxDelaySlots, 2, '手算最大延迟 2 槽');
eq(dm.peakToCapacity, 1, '手算峰值产能比 max(10/10)=1');

/* 真实引擎平滑算例：峰均比严格小于全塞首槽基线 */
const smoothInput = inp({
  horizon: 4,
  categories: [{ categoryId: 'c1', periodSlots: 4, carryoverMax: 0, channels: ['retail'] }],
  skus: [sku({ capacityPerSlot: 30, minBatchQty: 1 })],
  demands: [dem({ demandId: 'smooth', qty: 60, earliestSlot: 0, dueSlot: 3, toleranceSlots: 0, allowShift: true })],
  policy: { allowCarryover: false },
});
const smooth = planCadence(smoothInput);
eq(smooth.releaseOrders.length, 2, '平滑算例 60 单位按令牌分到 2 槽');
eq(smooth.metrics.series.join(','), '30,30,0,0', '平滑算例释放序列 [30,30,0,0]');
near(smooth.metrics.peakToMean, 2, '平滑后峰均比=2', 1e-5);
near(smooth.metrics.periodCV, 1, '平滑后 CV=1（序列 30,30,0,0；σ=15, μ=15）', 1e-5);
near(smooth.metrics.baselinePeakToMean, 4, '全塞首槽基线峰均比=4', 1e-5);
near(smooth.metrics.baselinePeriodCV, Math.sqrt(3), '全塞首槽基线 CV=sqrt(3)', 1e-5);
check('平滑后峰均比严格低于全塞首槽基线', smooth.metrics.peakToMean < smooth.metrics.baselinePeakToMean);
check('平滑后 CV 严格低于全塞首槽基线', smooth.metrics.periodCV < smooth.metrics.baselinePeriodCV);
near(smooth.metrics.peakToCapacity, 1, '平滑后峰值产能比=1', 1e-5);
near(smooth.metrics.baselinePeakToCapacity, 2, '全塞首槽基线峰值产能比=60/30=2', 1e-5);
eq(smooth.metrics.backlogQty, 0, '平滑算例无 backlog（未把缺口藏进 backlog）');
eq(smooth.metrics.releaseQty, 60, '平滑前后总量守恒 60');
eq(smooth.metrics.releaseQty, smooth.metrics.baselineComparison.baseline.peakQty, '平滑前后同批释放总量相等');

/* 确定性 / planId 稳定 */
const deterministicInput = inp(batchBase([
  dem({ demandId: 'det-h', qty: 4, committed: true, earliestSlot: 0, dueSlot: 0 }),
  dem({ demandId: 'det-s', qty: 6, earliestSlot: 0, dueSlot: 1, toleranceSlots: 1, allowShift: true }),
  dem({ demandId: 'det-t', qty: 12, channel: 'retail', dueSlot: 3, earliestSlot: 0, toleranceSlots: 1, allowShift: true }),
]));
const detA = planCadence(clone(deterministicInput));
const detB = planCadence(clone(deterministicInput));
check('同输入重复调用输出深度相等', JSON.stringify(detA) === JSON.stringify(detB));
eq(detA.cadencePlan.planId, detB.cadencePlan.planId, 'planId 稳定一致');
eq(detA.cadencePlan.algorithm, 'CadenceQuota-v1', 'plan.algorithm=CadenceQuota-v1');
eq(detA.cadencePlan.mode, 'shadow', 'plan.mode=shadow');
eq(detA.cadencePlan.capacitySource, 'test-assumption', 'plan.capacitySource 透传');
check('planId 以 cq1- 开头且长度固定', /^cq1-[0-9a-f]{8}$/.test(detA.cadencePlan.planId));
check('planId 随输入变化（不同容量）', planCadence(inp({ skus: [sku({ capacityPerSlot: 101 })] })).cadencePlan.planId !== planCadence(inp({ skus: [sku({ capacityPerSlot: 100 })] })).cadencePlan.planId);
check('policyVersion 随冻结策略变化', planCadence(inp({ policy: { freezeSlots: 1 } })).cadencePlan.policyVersion !== planCadence(inp({ policy: { freezeSlots: 0 } })).cadencePlan.policyVersion);
eq(detA.trace.length > 0, true, 'trace 含分配记录');
check('trace 每条包含 demandId/slotId/qty/rule/inputsUsed', detA.trace.every((t) => t.demandId && t.slotId && t.qty > 0 && t.rule && t.inputsUsed));

/* 综合守恒与输出结构 */
const mixed = planOf({
  horizon: 2, skus: [sku({ minBatchQty: 5, capacityPerSlot: 10 })],
  categories: [{ categoryId: 'c1', periodSlots: 2, carryoverMax: 0, channels: ['retail'] }],
  demands: [
    dem({ demandId: 'm-hard', qty: 9, committed: true, dueSlot: 1, earliestSlot: 0 }),
    dem({ demandId: 'm-soft', qty: 8, dueSlot: 1, earliestSlot: 0, toleranceSlots: 0, allowShift: false }),
    dem({ demandId: 'm-budget', qty: 4, unitPriceCents: 100, maxBudgetCents: 100, dueSlot: 0 }),
    dem({ demandId: 'm-unit', qty: 3, unit: '箱', dueSlot: 0 }),
    dem({ demandId: 'm-small', qty: 2, dueSlot: 0, toleranceSlots: 0, allowShift: false }),
  ],
  policy: { allowCarryover: false, maxBatchLookahead: 0 },
});
eq(mixed.ok, true, '混合场景计划成功');
const validDemandTotal = 9 + 8 + 4 + 2;
const plannedTotal = mixed.releaseOrders.reduce((a, x) => a + x.qty, 0);
eq(plannedTotal + mixed.metrics.backlogQty - findDemand(mixed.backlog, 'm-unit').remainingQty, validDemandTotal, '混合场景守恒：planned + backlogQty - 单位不匹配 = 有效同单位需求总量');
eq(findDemand(mixed.backlog, 'm-unit').reasonCode, 'unit-mismatch', '混合场景单位不一致入 backlog');
eq(findDemand(mixed.backlog, 'm-budget').reasonCode, 'budget', '混合场景预算超限入 backlog');
eq(findDemand(mixed.backlog, 'm-small').reasonCode, 'capacity', '混合场景 m-small 仅部分满足，余量 1 归因容量');
eq(findDemand(mixed.backlog, 'm-small').remainingQty, 1, '混合场景 m-small 释放 1、欠 1，不丢量');
check('混合场景容量缺口 reason=capacity 不丢量', mixed.backlog.some((b) => b.reasonCode === 'capacity' && b.remainingQty > 0));
check('混合场景 releaseOrders 全部有 origin=cadence-engine / status=planned', mixed.releaseOrders.every((x) => x.origin === 'cadence-engine' && x.status === 'planned' && Array.isArray(x.reasons)));
check('每行释放建议 qty 不超其槽容量', mixed.releaseOrders.every((x) => {
  const slot = mixed.cycleSlots[x.slotIndex];
  const load = slot && slot.loads && slot.loads[0];
  return load && x.inputQty <= load.capacity;
}));

/* ================================================================== *
 * 6. API：fake localStorage 空数据 / 真实数据 / 只读 / 存档 / 坏 JSON
 * ================================================================== */
section('6 API：fake localStorage / 只读 / 存档 / 坏 JSON');
const NOW = Date.parse('2026-12-24T02:00:00.000Z');
const emptyStore = new FakeStorage();
const emptyPreview = api.getCadencePreview({ storage: emptyStore, now: NOW });
eq(emptyPreview.ok, true, '空 storage：getCadencePreview.ok=true');
eq(emptyPreview.plan.ok, true, '空 storage：plan.ok=true');
eq(emptyPreview.plan.cycleSlots.length, 8, '空 storage：默认 8 槽演示计划');
eq(emptyPreview.inputSummary.horizonSlots, 8, 'inputSummary.horizonSlots=8');
eq(emptyPreview.inputSummary.skuCount, 6, '空 storage：内置演示目录 6 个 SKU');
eq(emptyPreview.inputSummary.demoForecastCount, 24, '空 storage：6 SKU × 2 周期 × 2 渠道 = 24 条演示预测');
eq(emptyPreview.inputSummary.realDemandCount, 0, '空 storage：真实派生需求=0');
eq(emptyPreview.inputSummary.demandCounts.realOrders, 0, '空 storage：真实订单行=0');
check('空 storage：演示需求 source=demo-forecast', api.buildCadenceInput({ storage: emptyStore, now: NOW }).demands.every((d) => d.source === 'demo-forecast'));
eq(emptyStore.map.size, 0, '预览不写入任何 localStorage 键（空 storage 仍为空）');
eq(emptyStore.setCalls.length, 0, '预览零 setItem 调用');
check('空 storage：dataSources.catalog.source=builtin-demo-fallback', emptyPreview.dataSources.catalog.source === 'builtin-demo-fallback');
check('空 storage：告警含 CATALOG_FALLBACK', emptyPreview.warnings.some((w) => w.code === 'CATALOG_FALLBACK'));
check('空 storage：假设列表标明演示容量与影子模式', emptyPreview.assumptions.some((a) => a.includes('演示假设')) && emptyPreview.assumptions.some((a) => a.includes('影子模式')));
eq(emptyPreview.inputSummary.capacitySource, 'demo-assumption', 'inputSummary.capacitySource=demo-assumption');
eq(emptyPreview.inputSummary.algorithm, 'CadenceQuota-v1', 'inputSummary.algorithm=CadenceQuota-v1');
check('空 storage：演示计划释放建议 >0 且 backlog=0', emptyPreview.plan.releaseOrders.length > 0 && emptyPreview.plan.backlog.length === 0, 'rel=' + emptyPreview.plan.releaseOrders.length + ' backlog=' + emptyPreview.plan.backlog.length);
check('空 storage：平滑后峰均比低于全塞首槽基线', emptyPreview.plan.metrics.peakToMean < emptyPreview.plan.metrics.baselinePeakToMean, JSON.stringify({ after: emptyPreview.plan.metrics.peakToMean, base: emptyPreview.plan.metrics.baselinePeakToMean }));
near(emptyPreview.plan.metrics.baselinePeakToMean, 8, '空 storage 演示：8 槽全塞首槽峰均比=8', 1e-5);
check('空 storage：演示合批率已定义（0..1）', emptyPreview.plan.metrics.mergeRate !== null && emptyPreview.plan.metrics.mergeRate >= 0 && emptyPreview.plan.metrics.mergeRate <= 1);
check('空 storage：公平指数有定义（0..1）', emptyPreview.plan.metrics.jainFairness !== null && emptyPreview.plan.metrics.jainFairness > 0 && emptyPreview.plan.metrics.jainFairness <= 1);
eq(emptyPreview.plan.metrics.belowBaselineRatio !== null, true, '空 storage：已校准商品存在 → belowBaselineRatio 有定义');
check('空 storage：dataSources.baselines 有校准与未校准计数', emptyPreview.dataSources.baselines.calibratedSkus > 0 && emptyPreview.dataSources.baselines.uncalibratedSkus >= 0);
eq(emptyPreview.inputSummary.skuLabels['p-1001::s-2jin'].productTitle.includes('车厘子'), true, 'skuLabels 提供商品标题');
check('所有 releaseOrder.origin=cadence-engine（API 演示）', emptyPreview.plan.releaseOrders.every((x) => x.origin === 'cadence-engine'));
eq(emptyPreview.plan.quotas.length, 6 * 2 * 2, '空 storage：6 SKU × 2 周期 × 2 渠道 = 24 行配额');
check('空 storage：所有配额令牌守恒', emptyPreview.plan.quotas.every((q) => sum(q.slotTokens.map((t) => t.baseQty)) === q.baseLimitQty));
check('空 storage：每槽释放量合计=cycleSlots.allocatedGood', emptyPreview.plan.cycleSlots.every((s) => sum(emptyPreview.plan.releaseOrders.filter((r) => r.slotIndex === s.index).map((r) => r.qty)) === s.allocatedGood));

const builtEmpty = api.buildCadenceInput({ storage: emptyStore, now: NOW, horizonSlots: 4, slotDays: 2, categorySlots: 2 });
eq(builtEmpty.ok, true, 'buildCadenceInput.ok=true');
eq(builtEmpty.asOf, NOW, 'buildCadenceInput.asOf 使用注入 now');
eq(builtEmpty.horizon, 4, 'buildCadenceInput.horizon 透传');
eq(builtEmpty.input.horizon, 4, 'buildCadenceInput.input.horizon');
eq(builtEmpty.slotDays, 2, 'buildCadenceInput.slotDays=2');
eq(builtEmpty.inputSummary.periodSlots, 2, 'categorySlots=2 → periodSlots=2');
eq(emptyStore.map.size, 0, 'buildCadenceInput 不写 storage');
const alt4 = api.getCadencePreview({ storage: emptyStore, now: NOW, horizonSlots: 4, slotDays: 2, overrides: { horizonSlots: 4, slotDays: 2, categorySlots: 2 } });
eq(alt4.plan.cycleSlots.length, 4, 'horizonSlots=4 生成 4 槽');
eq(alt4.plan.cycleSlots[0].endMs - alt4.plan.cycleSlots[0].startMs, 2 * 86400000, 'slotDays=2 → 每槽 2 天');
eq(alt4.plan.cadencePlan.horizon.slots, 4, 'cadencePlan.horizon.slots=4');
eq(alt4.plan.metrics.baselinePeakToMean, 4, '4 槽演示基线峰均比=4');
eq(alt4.plan.quotas.length, 6 * 2 * 2, '4 槽 / P2 → 2 周期 × 2 渠道 × 6 SKU 配额行');
eq(alt4.plan.releaseOrders.filter((r) => r.slotIndex >= 4).length, 0, '4 槽计划不出现越界槽释放');

const cap32 = api.getCadencePreview({ storage: emptyStore, now: NOW });
const cap16 = api.getCadencePreview({ storage: emptyStore, now: NOW, overrides: { capacityPerSlot: 16 } });
const cap64 = api.getCadencePreview({ storage: emptyStore, now: NOW, overrides: { capacityPerSlot: 64 } });
check('调低每槽演示容量 → backlog 增加且峰均比/CV 改变', cap16.ok && cap16.plan.metrics.backlogQty > cap32.plan.metrics.backlogQty && (cap16.plan.metrics.peakToMean !== cap32.plan.metrics.peakToMean || cap16.plan.metrics.periodCV !== cap32.plan.metrics.periodCV), JSON.stringify({ base: cap32.plan.metrics.peakToMean, low: cap16.plan.metrics.peakToMean, cvBase: cap32.plan.metrics.periodCV, cvLow: cap16.plan.metrics.periodCV, backlog: cap16.plan.metrics.backlogQty }));
check('调高每槽演示容量 → 系列/利用率改变', cap64.ok && cap64.plan.metrics.series.join(',') !== cap32.plan.metrics.series.join(',') && cap64.plan.metrics.avgSlotUtilization < cap32.plan.metrics.avgSlotUtilization);
const noCarry = api.getCadencePreview({ storage: emptyStore, now: NOW, overrides: { carryoverMax: 0, horizonSlots: 8 } });
check('carryoverMax=0 → 所有配额无结转出', noCarry.ok && noCarry.plan.quotas.every((q) => q.carryOutQty === 0));
check('carryoverMax=3 默认有结转入', cap32.plan.quotas.some((q) => q.carryInQty > 0));
const altPolicy = api.getCadencePreview({ storage: emptyStore, now: NOW, overrides: { quotaRule: 'weighted' } });
check('quotaRule=weighted 可用且计划成功', altPolicy.ok && altPolicy.plan.quotas.some((q) => q.basis.rule === 'weighted'));

const emptyNoDemo = api.getCadencePreview({ storage: new FakeStorage(), now: NOW, includeDemoForecasts: false });
eq(emptyNoDemo.ok, true, '关闭演示预测 + 空存储：仍可产出空计划');
eq(emptyNoDemo.plan.releaseOrders.length, 0, '空计划无释放建议');
eq(emptyNoDemo.plan.metrics.periodCV, null, '空计划 CV=null');
eq(emptyNoDemo.plan.metrics.peakToMean, null, '空计划峰均比=null');
eq(emptyNoDemo.inputSummary.demandCount, 0, '空计划 demandCount=0');
eq(emptyNoDemo.plan.backlog.length, 0, '空计划 backlog 为空');

/* 真实订单 / 计划 / 清单 / 企业需求 只读纳入 */
const realSeed = {
  'sxg:orders:u-alpha': [
    { id: 'O-PAID', status: 'paid', createdAt: NOW - 3600000, items: [{ productId: 'p-1004', specId: 's-5kg', qty: 3, priceCents: 6900 }] },
    { id: 'O-SHIPPED', status: 'shipped', items: [{ productId: 'p-1001', specId: 's-2jin', qty: 2, priceCents: 9900 }] },
    { id: 'O-CANCELED', status: 'canceled', items: [{ productId: 'p-1004', specId: 's-5kg', qty: 5, priceCents: 6900 }] },
    { id: 'O-REFUNDED', status: 'refunded', items: [{ productId: 'p-1004', specId: 's-5kg', qty: 4, priceCents: 6900 }] },
    { id: 'O-REFUNDED-FLAG', status: 'done', refundedAt: NOW - 1000, items: [{ productId: 'p-1004', specId: 's-5kg', qty: 6 }] },
    { id: 'O-PENDING', status: 'pending', items: [{ productId: 'p-1004', specId: 's-5kg', qty: 7 }] },
  ],
  'sxg:orders:u-beta': [
    { id: 'O-DONE', status: 'done', items: [{ productId: 'p-1007', specId: 's-12', qty: 1, priceCents: 4590 }] },
  ],
  'sxg:plans:u-alpha': [
    { id: 'PL-AUTO', status: 'active', action: 'auto', productId: 'p-1010', specId: 's-24', qty: 2, conditions: { mode: 'none', items: [] } },
    { id: 'PL-COND', status: 'active', action: 'auto', productId: 'p-1010', specId: 's-24', qty: 5, conditions: { mode: 'all', items: [{ kind: 'price', op: 'lte', value: 100 }] } },
    { id: 'PL-PAUSED', status: 'paused', action: 'auto', productId: 'p-1010', specId: 's-24', qty: 5, conditions: { mode: 'none', items: [] } },
    { id: 'PL-CONFIRM', status: 'active', action: 'confirm', productId: 'p-1010', specId: 's-24', qty: 3, conditions: { mode: 'none', items: [] } },
  ],
  'sxg:order-templates:u-alpha': [
    { id: 'TPL-1', name: '周末清单', items: [{ productId: 'p-1011', specId: 's-52', qty: 2 }, { productId: 'p-1005', specId: 's-5l', qty: 1 }] },
  ],
  'sxg:demands': [
    { id: 'D-ENT-OK', demandType: 'enterprise', status: 'listed', categoryId: 'cat-home', targetQty: 4, targetUnit: '件', requesterId: 'u-ent', createdAt: NOW - 5000 },
    { id: 'D-ENT-OPEN', demandType: 'enterprise', status: 'open', categoryId: 'cat-home', targetQty: 10, targetUnit: '件', requesterId: 'u-ent' },
    { id: 'D-PERSONAL', demandType: 'personal', status: 'agreed', categoryId: 'cat-home', targetQty: 10, targetUnit: '件', requesterId: 'u-p' },
    { id: 'D-ENT-KG', demandType: 'enterprise', status: 'agreed', categoryId: 'cat-home', targetQty: 10, targetUnit: 'kg', requesterId: 'u-ent' },
  ],
  'sxg:cadence:last': 'NOT-JSON-BUT-CADENCE-ONLY',
};
const realStore = new FakeStorage(realSeed);
const beforeDump = JSON.stringify(realStore.dump());
const builtReal = api.buildCadenceInput({ storage: realStore, now: NOW });
const realPrev = api.getCadencePreview({ storage: realStore, now: NOW });
const afterPreviewDump = JSON.stringify(realStore.dump());
eq(builtReal.ok, true, '真实数据：buildCadenceInput.ok=true');
eq(realPrev.ok, true, '真实数据：getCadencePreview.ok=true');
eq(realPrev.inputSummary.realOrderDemandCount, 3, '真实数据：纳入 3 条已付/已发货/已完成未退款订单行');
eq(realPrev.inputSummary.committedDemandCount >= 3, true, '真实数据：订单行至少 3 条硬承诺');
eq(realPrev.dataSources.orders.ordersIncluded, 3, '真实数据：ordersIncluded=3（跨所有本地用户键）');
eq(realPrev.dataSources.orders.ordersExcluded, 4, '真实数据：排除 canceled/refunded/refundedAt/pending 共 4 单');
eq(realPrev.inputSummary.planForecastCount, 1, '真实数据：仅 active 无条件 auto 计划 1 条软预测');
eq(realPrev.dataSources.plans.plansIncluded, 1, '真实数据：plansIncluded=1');
eq(realPrev.dataSources.plans.plansActive, 3, '真实数据：active 计划 3 个（含条件/confirm 未纳入）');
eq(realPrev.inputSummary.templateForecastCount, 2, '真实数据：清单条目生成 2 条复购软预测');
eq(realPrev.inputSummary.enterpriseForecastCount, 1, '真实数据：企业 agreed/listed 且单位可映射纳入 1 条');
eq(realPrev.dataSources.enterpriseDemands.skippedMapping, 1, '真实数据：企业需求单位 kg 不匹配跳过 1 条');
check('真实数据：企业非 agreed/listed 与个人需求被跳过', realPrev.dataSources.enterpriseDemands.skippedStatus >= 2);
const realBuiltDemands = builtReal.demands;
check('真实数据：订单需求 committed=true 且 source=order', realBuiltDemands.filter((d) => d.source === 'order').length === 3 && realBuiltDemands.filter((d) => d.source === 'order').every((d) => d.committed === true));
check('真实数据：计划/清单/企业需求 committed=false 且 source 标记正确', realBuiltDemands.some((d) => d.source === 'plan-forecast' && d.committed === false) && realBuiltDemands.some((d) => d.source === 'template-forecast' && d.committed === false) && realBuiltDemands.some((d) => d.source === 'enterprise-demand' && d.committed === false));
check('真实数据：所有本地用户订单合并（p-1007 来自 u-beta 被纳入）', realBuiltDemands.some((d) => d.source === 'order' && d.productId === 'p-1007') && realBuiltDemands.some((d) => d.source === 'order' && d.productId === 'p-1004'));
check('真实数据：已取消/退款/未付订单没有进入需求', !realBuiltDemands.some((d) => ['O-CANCELED', 'O-REFUNDED', 'O-PENDING'].includes(d.sourceRef)));
check('真实数据：预览后所有业务键原样不变（含原坏 cadence 存档）', beforeDump === afterPreviewDump, 'before/after differ');
eq(realStore.setCalls.length, 0, '真实数据预览零 setItem');
eq(realStore.removeCalls.length, 0, '真实数据预览零 removeItem');
check('真实数据：硬承诺 fulfill 率为有定义值（>0）', realPrev.plan.metrics.committedFillRate !== null && realPrev.plan.metrics.committedFillRate > 0, String(realPrev.plan.metrics.committedFillRate));
check('真实数据：硬承诺订单 p-1004 出现在 trace / 释放来源中', realPrev.plan.trace.some((t) => t.committed && t.productId === 'p-1004') || realPrev.plan.releaseOrders.some((r) => r.productId === 'p-1004'));
check('真实数据：软预测来源可追溯（trace 或 backlog 含 plan/template/enterprise/demo）', realPrev.plan.trace.some((t) => t.demandId.startsWith('plan:') || t.demandId.startsWith('template:') || t.demandId.startsWith('enterprise:')) || realPrev.plan.backlog.some((b) => b.demandId.startsWith('plan:') || b.demandId.startsWith('template:') || b.demandId.startsWith('enterprise:')));
check('真实数据：demandId 稳定且唯一', new Set(realBuiltDemands.map((d) => d.demandId)).size === realBuiltDemands.length);

/* saveCadenceSnapshot：只写 sxg:cadence:last、幂等、不碰业务键 */
const beforeSaveDump = realStore.dump();
const businessBefore = Object.fromEntries(Object.entries(beforeSaveDump).filter(([k]) => k !== 'sxg:cadence:last'));
const save1 = api.saveCadenceSnapshot({ storage: realStore, preview: realPrev, now: NOW });
check('saveCadenceSnapshot 返回 ok=true', save1.ok === true, JSON.stringify(save1.error));
eq(save1.data.key, 'sxg:cadence:last', '存档 key=sxg:cadence:last');
eq(save1.data.idempotent, false, '首次存档 idempotent=false');
eq(save1.data.planId, realPrev.plan.cadencePlan.planId, '存档返回 planId 与预览一致');
eq(realStore.setCalls.length, 1, '首次存档仅 1 次 setItem');
eq(realStore.setCalls[0], 'sxg:cadence:last', 'setItem 仅作用于 sxg:cadence:last');
eq(realStore.removeCalls.length, 0, '存档不调用 removeItem');
const afterSaveDump = realStore.dump();
for (const [k, v] of Object.entries(businessBefore)) {
  check('业务键未被 save 修改：' + k, afterSaveDump[k] === v);
}
check('存档后新增/变更键只有 sxg:cadence:last（键集合 = 原业务键 + 1）', Object.keys(afterSaveDump).length === Object.keys(beforeSaveDump).length && Object.keys(afterSaveDump).every((k) => k === 'sxg:cadence:last' || beforeSaveDump[k] === afterSaveDump[k]));
const savedRaw = realStore.getItem('sxg:cadence:last');
const savedObj = JSON.parse(savedRaw);
eq(savedObj.kind, 'cadence-shadow-snapshot', '存档 kind=cadence-shadow-snapshot');
eq(savedObj.algorithm, 'CadenceQuota-v1', '存档 algorithm=CadenceQuota-v1');
eq(savedObj.mode, 'shadow', '存档 mode=shadow');
eq(savedObj.planId, realPrev.plan.cadencePlan.planId, '存档.planId=预览 planId');
eq(savedObj.savedAt, NOW, '存档 savedAt=记录时间 now');
check('存档 note 明确不下单/不扣款/不改订单', /不下单/.test(savedObj.note) && /不扣款/.test(savedObj.note) && /不改订单/.test(savedObj.note));
eq(savedObj.plan.releaseOrders.length, realPrev.plan.releaseOrders.length, '存档包含完整建议 plan');
check('存档含 inputSummary/dataSources/assumptions', savedObj.inputSummary && savedObj.dataSources && Array.isArray(savedObj.assumptions));
const readBack = api.getCadenceSnapshot({ storage: realStore });
eq(readBack.ok, true, 'getCadenceSnapshot 读取成功');
eq(readBack.data.snapshotId, save1.data.snapshotId, '读回的 snapshotId 与保存一致');
const save2 = api.saveCadenceSnapshot({ storage: realStore, preview: realPrev, now: NOW });
eq(save2.ok, true, '同参数同 now 重复存档 ok');
eq(save2.data.idempotent, true, '同参数同 now 重复存档幂等（idempotent=true）');
eq(realStore.setCalls.length, 1, '幂等重复存档不再次 setItem');
eq(realStore.getItem('sxg:cadence:last'), savedRaw, '幂等重复存档不改动已存内容');
const save3 = api.saveCadenceSnapshot({ storage: realStore, preview: realPrev, now: NOW + 1000 });
eq(save3.ok, true, '不同时间再次锁定 ok');
eq(save3.data.idempotent, false, '不同时间再次锁定写入新存档');
eq(realStore.setCalls.length, 2, '新存档恰好第二次 setItem');
eq(realStore.setCalls.every((k) => k === 'sxg:cadence:last'), true, '所有 save 写入键都只是 sxg:cadence:last');
eq(JSON.parse(realStore.getItem('sxg:cadence:last')).savedAt, NOW + 1000, '新存档 savedAt 更新为 NOW+1000');
const businessAfterSave = Object.fromEntries(Object.entries(realStore.dump()).filter(([k]) => k !== 'sxg:cadence:last'));
check('多次存档后业务键集合与内容仍完全不变', JSON.stringify(businessAfterSave) === JSON.stringify(businessBefore));
const saveRecompute = api.saveCadenceSnapshot({ storage: emptyStore, now: NOW, horizonSlots: 4 });
eq(saveRecompute.ok, true, '未传 preview 时 save 自动重算并保存');
eq(emptyStore.setCalls.length, 1, '重算保存只写 1 个键');
eq(emptyStore.setCalls[0], 'sxg:cadence:last', '重算保存同样只写 sxg:cadence:last');
check('重算保存的存档 horizonSlots=4', JSON.parse(emptyStore.getItem('sxg:cadence:last')).horizonSlots === 4);
const unavailable = api.saveCadenceSnapshot({ storage: null, now: NOW, includeDemoForecasts: false });
eq(unavailable.ok, false, '无可用存储时 save 失败但不崩溃');
eq(unavailable.error.code, 'STORAGE_UNAVAILABLE', '无存储错误码 STORAGE_UNAVAILABLE');

/* 坏 JSON：不崩、不清理、只告警，演示仍可用 */
const badSeed = {
  'sxg:products': '<<<not-json-product>>>',
  'sxg:orders:u-bad': '{broken-orders',
  'sxg:orders:u-good': JSON.stringify([{ id: 'O-OK', status: 'paid', items: [{ productId: 'p-1004', specId: 's-5kg', qty: 2 }] }]),
  'sxg:plans:u-bad': '[broken-plans',
  'sxg:order-templates:u-bad': '{"broken":',
  'sxg:demands': 'not-json-demands',
  'sxg:orders:u-nonarray': JSON.stringify({ foo: 'bar' }),
};
const badStore = new FakeStorage(badSeed);
const badBefore = JSON.stringify(badStore.dump());
let badPrev = null;
let badThrew = false;
try { badPrev = api.getCadencePreview({ storage: badStore, now: NOW }); } catch (error) { badThrew = true; }
eq(badThrew, false, '坏 JSON 不抛异常');
eq(badPrev && badPrev.ok, true, '坏 JSON 下预览仍 ok=true（演示兜底）');
eq(JSON.stringify(badStore.dump()), badBefore, '坏 JSON 原样保留（未删除/未修复写回）');
eq(badStore.removeCalls.length, 0, '坏 JSON 场景零 removeItem');
eq(badStore.setCalls.length, 0, '坏 JSON 场景预览零 setItem');
check('坏 JSON 告警含 CORRUPT_JSON', badPrev.warnings.filter((w) => w.code === 'CORRUPT_JSON').length >= 5);
for (const key of ['sxg:products', 'sxg:orders:u-bad', 'sxg:plans:u-bad', 'sxg:order-templates:u-bad', 'sxg:demands']) {
  check('坏 JSON 键列入 corruptKeys：' + key, badPrev.dataSources.corruptKeys.includes(key));
}
eq(badPrev.dataSources.catalog.source, 'builtin-demo-fallback', '坏产品 JSON → 目录演示兜底');
eq(badPrev.inputSummary.realOrderDemandCount, 1, '坏订单键跳过，仍纳入另一个正常订单键（1 行）');
check('非数组订单键告警 ORDERS_NOT_ARRAY', badPrev.warnings.some((w) => w.code === 'ORDERS_NOT_ARRAY'));
const badUnavailable = api.getCadenceSnapshot({ storage: badStore });
eq(badUnavailable.ok, true, '坏存档单独读取 → 旧业务坏 JSON 不影响 cadence 读取');
eq(badUnavailable.data, null, '不存在 cadence 存档时返回 data:null');
const realBadCadenceStore = new FakeStorage({ 'sxg:cadence:last': '{bad' });
eq(api.getCadenceSnapshot({ storage: realBadCadenceStore }).ok, false, 'cadence 存档本身坏 JSON → getCadenceSnapshot 返回失败（不删原数据）');
eq(realBadCadenceStore.getItem('sxg:cadence:last'), '{bad', '坏 cadence 存档未被清理');
const saveOverBad = api.saveCadenceSnapshot({ storage: realBadCadenceStore, now: NOW, horizonSlots: 4 });
eq(saveOverBad.ok, true, '坏 cadence 存档可被新存档覆盖（仅 cadence 键）');
eq(realBadCadenceStore.setCalls.join(','), 'sxg:cadence:last', '覆盖坏 cadence 存档只写该键');

/* API 源码静态：只读业务，不引入 mock/plan/production 等写模块 */
const apiSource = src('src/js/api/cadence-api.js');
check('API 不导入 mock-api / plan-api / production-api 等业务写模块', !/from\s+['"][^'"]*(mock-api|plan-api|production-api|product-admin-api)/.test(apiSource));
eq((apiSource.match(/\.setItem\(/g) || []).length, 2, 'API 源码仅 2 处 setItem（锁定存档 + 审批记录）');
check('API setItem 只写 sxg:cadence:last / sxg:cadence:approvals', apiSource.includes('storage.setItem(CADENCE_SNAPSHOT_KEY') && apiSource.includes('storage.setItem(CADENCE_APPROVALS_KEY'));
eq((apiSource.match(/\.removeItem\(/g) || []).length, 0, 'API 源码无 removeItem');
eq((apiSource.match(/\.clear\(/g) || []).length, 0, 'API 源码无 storage.clear');
check('API 声明只读边界与唯一写入键', apiSource.includes("CADENCE_SNAPSHOT_KEY = 'sxg:cadence:last'") && apiSource.includes('唯一写入'));

/* ================================================================== *
 * 7. 页面静态 / 样式 / 路由
 * ================================================================== */
section('7 页面静态 / 样式 / 路由注册');
const pageSource = src('src/js/pages/cadence.js');
const cssSource = src('src/styles/pages-cadence.css');
const mainSource = src('src/js/main.js');
const constantsSource = src('src/js/core/constants.js');
const BANNER = '运筹节拍引擎 CadenceQuota v1 · 影子模式：仅生成排产/释放建议，不自动改订单、不扣款、不延迟已付款/已确认承诺；容量为演示假设';
check('页面含完整强制横幅文案', pageSource.includes(BANNER));
check('页面标题含「运筹节拍 · 影子计划」', pageSource.includes('运筹节拍 · 影子计划'));
eq((pageSource.match(/运筹节拍 · 影子计划/g) || []).length >= 2, true, '页面标题/eyebrow 使用运筹节拍 · 影子计划');
check('页面含刷新预览按钮', pageSource.includes('刷新预览') && pageSource.includes("'data-action': 'refresh'"));
check('页面含锁定按钮完整文案', pageSource.includes('锁定本版建议（仅记录，不下单）') && pageSource.includes("'data-action': 'lock'"));
check('页面含 4 个可调参数', ['horizonSlots', 'capacityPerSlot', 'carryoverMax', 'slotDays'].every((k) => pageSource.includes("'" + k + "'")));
check('页面槽数范围 4–12', pageSource.includes("get('horizonSlots', 4, 12, 8)") && pageSource.includes("'horizonSlots', 8, 4, 12, 1"));
check('页面含容量 / 结转 / 天数控件', pageSource.includes("get('capacityPerSlot', 8, 128, 32)") && pageSource.includes("get('carryoverMax', 0, 3, 3)") && pageSource.includes("get('slotDays', 1, 14, 1)"));
check('页面调用只读预览与存档 API', pageSource.includes('getCadencePreview(') && pageSource.includes('saveCadenceSnapshot('));
check('页面调用 getCadenceSnapshot 显示上次锁定', pageSource.includes('getCadenceSnapshot('));
check('页面含 toast 仅记录提示', pageSource.includes("toastApi.success('已锁定本版建议（仅记录，不下单、不扣款、不影响订单 / 计划 / 库存）')"));
check('页面无业务写 API 调用（不创建订单/计划/批次/扣款）', !/createOrder|savePlan|updateOrderStatus|createOrderFromPlan|applyAfterSale|createBatch|submitCost|updateProductProfile|createTemplate|publishBounty/.test(pageSource));
check('页面不直接访问 localStorage', !/localStorage/.test(pageSource));
check('页面不导入 mock-api / plan-api / production-api', !/mock-api|plan-api|production-api|product-admin-api/.test(pageSource));
check('页面 null 显示「—/不适用」', pageSource.includes("const NA = '—/不适用'") && pageSource.includes('fmtRatio') && pageSource.includes('fmtPct'));
check('页面包含指标卡：峰均比/CV/硬承诺/backlog/合批/公平/基线', ['峰均比（平滑前 → 平滑后）', '周期 CV（平滑后）', '硬承诺满足率（计划口径）', '积压 / 欠单', '合批率（按量）', '公平指数 · Jain', '批量低于校准基线占比'].every((t) => pageSource.includes(t)));
check('页面含周期槽表列与释放建议/backlog/exception 表', pageSource.includes('周期槽表') && pageSource.includes('释放建议（releaseOrders）') && pageSource.includes('积压 / 欠单（backlog）') && pageSource.includes('异常与告警（exceptions）'));
check('页面含 trace 展开与算法说明', pageSource.includes("'data-role': 'cadence-trace'") && pageSource.includes('决策追溯（trace）与算法说明'));
check('页面含配额明细 details', pageSource.includes("'data-role': 'cadence-quotas-details'") && pageSource.includes('周期配额与令牌（quotas）'));
check('页面含错误 / 空状态提示', pageSource.includes("'data-role': 'cadence-error'") && pageSource.includes('暂无释放建议') && pageSource.includes('无积压 / 欠单'));
check('页面注明不暗示真实产能/收益', pageSource.includes('不代表真实产能或真实业务收益') && pageSource.includes('不代表真实产能、履约或降本收益'));
check('页面使用 label for / role=note / aria-live 可访问性', pageSource.includes("'data-role': 'cadence-banner', role: 'note'") && pageSource.includes("role: 'status', 'aria-live': 'polite'") && pageSource.includes('for: id'));
check('页面返回清理函数解除事件监听', pageSource.includes('return () => {') && pageSource.includes("removeEventListener('click', onClick)") && pageSource.includes("removeEventListener('change', onChange)"));
check('页面动态注入页面样式表（不改 index.html）', pageSource.includes("document.createElement('link')") && pageSource.includes('pages-cadence.css'));
check('CSS 存在且仅作用于 .cadence-page', cssSource.includes('.cadence-page {') && cssSource.includes('overflow-x: hidden'));
check('CSS 含桌面/移动响应式断点', cssSource.includes('@media (max-width: 1024px)') && cssSource.includes('@media (max-width: 760px)') && cssSource.includes('@media (max-width: 520px)'));
check('CSS 横幅/指标/表格/滚动容器样式存在', cssSource.includes('.cadence-banner') && cssSource.includes('.cadence-metrics') && cssSource.includes('.cadence-table-wrap') && cssSource.includes('overflow-x: auto'));
check('CSS 防止长 ID 撑破布局', cssSource.includes('overflow-wrap: anywhere') && cssSource.includes('word-break: break-word'));
check('V2-R6 页面含生产审批门与提交按钮', pageSource.includes('生产审批门（演示）') && pageSource.includes('提交生产审批（演示）') && pageSource.includes("'data-action': 'submit-approval'") && pageSource.includes("'data-role': 'cadence-approval-gate'"));
check('V2-R6 页面含平台审核通过 / 驳回 / 撤销操作与审批列表', pageSource.includes('平台模拟审核通过') && pageSource.includes("'data-action': 'approve-approval'") && pageSource.includes("'data-action': 'reject-approval'") && pageSource.includes("'data-action': 'revoke-approval'") && pageSource.includes("'data-role': 'cadence-approvals'"));
check('V2-R6 页面明确已批准建议仍需人工排产、不自动执行', pageSource.includes('已批准建议 · 仍需生产端人工排产，不自动执行') && pageSource.includes('仍需生产端人工排产，不自动执行'));
check('V2-R6 页面调用审批 API 与平台演示 actor', ['submitCadenceReleaseForApproval(', 'decideCadenceApproval(', 'revokeCadenceApproval(', 'getCadenceApprovals(', 'CADENCE_PLATFORM_DEMO_ACTOR'].every((t) => pageSource.includes(t)));
check('V2-R6 页面仍无业务写 API / 不直接访问 localStorage', !/createOrder|savePlan|updateOrderStatus|createOrderFromPlan|applyAfterSale|createBatch|submitCost|updateProductProfile|createTemplate|publishBounty/.test(pageSource) && !/localStorage/.test(pageSource));
check('V2-R6 CSS 含审批门/审批卡片/状态样式与移动端规则', cssSource.includes('.cadence-approval-gate') && cssSource.includes('.cadence-approval__notice') && cssSource.includes('.cadence-approval__reject') && cssSource.includes('.cadence-reject-modal'));

const route = constants.ROUTE_TABLE.find((r) => r.name === 'cadence');
check('ROUTE_NAMES.cadence 已添加', constants.ROUTE_NAMES && constants.ROUTE_NAMES.cadence === 'cadence');
check('ROUTE_TABLE 含 cadence 路由', Boolean(route));
eq(route && route.path, '/cadence', 'cadence.path=/cadence');
eq(route && route.file, 'cadence.js', 'cadence.file=cadence.js');
eq(route && route.pageId, 'page-cadence', 'cadence.pageId=page-cadence');
eq(route && route.title, '运筹节拍 · 影子计划', 'cadence.title=运筹节拍 · 影子计划');
eq(route && route.requiresAuth, true, 'cadence.requiresAuth=true');
eq(route && route.guestOnly, false, 'cadence.guestOnly=false');
check('PROTECTED_ROUTES 含 cadence', constants.PROTECTED_ROUTES.includes('cadence'));
check('main.js PAGE_LOADERS 含 cadence loader', /cadence:\s*\(\)\s*=>\s*import\(['"]\.\/pages\/cadence\.js['"]\)/.test(mainSource));
check('路由表与 loader 无重名', new Set(constants.ROUTE_TABLE.map((x) => x.name)).size === constants.ROUTE_TABLE.length);
check('路由 path 无重复', new Set(constants.ROUTE_TABLE.map((x) => x.path)).size === constants.ROUTE_TABLE.length);
const loaderNames = Array.from(mainSource.matchAll(/^\s{2}([A-Za-z0-9_]+):\s*\(\)\s*=>\s*import\('\.\/pages\/([^']+)'\),/gm)).map((m) => ({ name: m[1], file: m[2] }));
check('main.js loader 解析成功且覆盖全部路由', loaderNames.length >= constants.ROUTE_TABLE.length && constants.ROUTE_TABLE.every((r) => loaderNames.some((l) => l.name === r.name && l.file === r.file)));
check('既有路由全部保留（fulfillment/costSupervision/plans/channel/templates/demands 等）', ['home', 'orders', 'plans', 'planEdit', 'factory', 'productsAdmin', 'fulfillment', 'costSupervision', 'demands', 'demandDetail', 'myDemands', 'templates', 'channel', 'publishIdle'].every((name) => constants.ROUTE_TABLE.some((r) => r.name === name) && loaderNames.some((l) => l.name === name)));
check('cadence 页面文件存在', fs.existsSync(path.join(ROOT, 'src/js/pages/cadence.js')));
check('cadence API 文件存在', fs.existsSync(path.join(ROOT, 'src/js/api/cadence-api.js')));
check('cadence 核心文件存在', fs.existsSync(path.join(ROOT, 'src/js/core/cadence-engine.js')));
check('cadence 样式文件存在', fs.existsSync(path.join(ROOT, 'src/styles/pages-cadence.css')));
check('constants.js 保留原有 costSupervision 等路由定义', /name: 'costSupervision'/.test(constantsSource) && /name: 'fulfillment'/.test(constantsSource) && /name: 'channel'/.test(constantsSource));

/* ================================================================== *
 * 8. V2-R6：26 周离线回放 + 生产审批门
 * ================================================================== */
section('8 V2-R6：26 周离线回放 + 生产审批门');
const replay = await import(pathToFileURL(path.join(ROOT, 'tools/cadence-replay-26w.mjs')).href);
const ART_DIR = 'C:/shuangxiugou/.dsh/artifacts/dingqigou-20261224-cadence-engine';
const replayResult = replay.runReplay26w();
const replayAgain = replay.runReplay26w();
check('26 周回放：同输入重复运行结果深度相等', JSON.stringify(replayResult) === JSON.stringify(replayAgain));
eq(replayResult.meta.weeks, 26, '26 周回放：周数=26');
eq(replayResult.meta.isSynthetic, true, '26 周回放：明确标注确定性合成历史');
eq(replayResult.meta.isRealAB, false, '26 周回放：明确不是真实 A/B');
check('26 周回放：meta.caveat 明确离线/非 A/B 边界', /离线回放/.test(replayResult.meta.caveat) && /不是.*A\/B/.test(replayResult.meta.caveat) && /合成/.test(replayResult.meta.caveat));
eq(replayResult.weeks.length, 26, '26 周回放：逐周表 26 行');
check('26 周回放：逐周表含需求/释放/容量/利用率/超载标记', replayResult.weeks.every((w, i) => w.week === i + 1 && w.demandQty >= 0 && w.hardDemandQty >= 0 && w.softDemandQty >= 0 && w.capacity > 0 && w.baselineReleaseQty >= 0 && w.cadenceReleaseQty >= 0 && w.cadenceUtilization !== null && typeof w.baselineOverCapacity === 'boolean' && typeof w.cadenceOverCapacity === 'boolean'));
const replayDemandSum = sum(replayResult.weeks.map((w) => w.demandQty));
eq(replayDemandSum, replayResult.meta.totalDemandQty, '26 周回放：逐周需求合计=meta 总需求');
eq(replayResult.meta.totalDemandQty, replayResult.meta.hardDemandQty + replayResult.meta.softDemandQty, '26 周回放：总需求=硬承诺+软预测');
check('26 周回放：合成场景含硬承诺、企业大单、自动计划承诺、季节/峰值与两类软预测', replayResult.meta.hardDemandCount > 0 && replayResult.meta.softDemandCount > 0 && replayResult.meta.kinds.enterpriseBigOrders.length >= 3 && replayResult.meta.kinds.retailPeakWeeks.length >= 3 && replayResult.meta.kinds.enterprisePeakWeeks.length >= 2);
const replayKinds = replay.buildReplay26wInput().input.demands.reduce((acc, d) => { acc[d.replayKind] = (acc[d.replayKind] || 0) + 1; return acc; }, {});
check('26 周回放：自动计划承诺/企业大单/零售现货/企业预测/零售预测五类需求均存在', replayKinds['auto-plan-commitment'] === 78 && replayKinds['hard-enterprise-order'] >= 3 && replayKinds['hard-retail-order'] >= 3 && replayKinds['soft-retail-forecast'] === 78 && replayKinds['soft-enterprise-forecast'] === 78, JSON.stringify(replayKinds));
check('26 周回放：总量守恒（需求=基线=引擎释放+backlog）', replayResult.conservation.conservationOk === true && replayResult.conservation.demandTotalQty === replayResult.conservation.baselineReleasedQty && replayResult.conservation.cadenceReleasedQty === replayDemandSum && replayResult.conservation.cadenceBacklogQty === 0);
check('26 周回放：硬承诺护栏 PASS（按时足量、无硬 backlog、无延迟/越窗）', replayResult.hardCommitmentGuard.passed === true && replayResult.hardCommitmentGuard.committedTotalQty > 0 && replayResult.hardCommitmentGuard.committedOnTimeQty === replayResult.hardCommitmentGuard.committedTotalQty && replayResult.hardCommitmentGuard.committedFulfilledQty === replayResult.hardCommitmentGuard.committedTotalQty && replayResult.hardCommitmentGuard.committedOnTimeFillRate === 1 && replayResult.hardCommitmentGuard.committedBacklogQty === 0 && replayResult.hardCommitmentGuard.hardMaxDelaySlots === 0 && replayResult.hardCommitmentGuard.committedAllocationsOutsideWindowQty === 0);
check('26 周回放：CV 相比基线改善', replayResult.comparison.baseline.cv > 0 && replayResult.comparison.cadence.cv !== null && replayResult.comparison.cadence.cv < replayResult.comparison.baseline.cv, JSON.stringify({ base: replayResult.comparison.baseline.cv, cadence: replayResult.comparison.cadence.cv }));
check('26 周回放：峰均比相比基线改善', replayResult.comparison.baseline.peakToMean > 0 && replayResult.comparison.cadence.peakToMean < replayResult.comparison.baseline.peakToMean, JSON.stringify({ base: replayResult.comparison.baseline.peakToMean, cadence: replayResult.comparison.cadence.peakToMean }));
check('26 周回放：峰值/周容量相比基线下降，超容量周数减少', replayResult.comparison.cadence.peakCapacityRatio < replayResult.comparison.baseline.peakCapacityRatio && replayResult.comparison.baseline.overloadWeeks >= 1 && replayResult.comparison.cadence.overloadWeeks === 0);
check('26 周回放：delta 数值与前后值一致', near(replayResult.comparison.delta.cvDropPct, ((replayResult.comparison.baseline.cv - replayResult.comparison.cadence.cv) / replayResult.comparison.baseline.cv) * 100, 'CV 下降百分比复算', 0.02) && near(replayResult.comparison.delta.peakToMeanDropPct, ((replayResult.comparison.baseline.peakToMean - replayResult.comparison.cadence.peakToMean) / replayResult.comparison.baseline.peakToMean) * 100, '峰均比下降百分比复算', 0.02) && replayResult.comparison.delta.overloadWeeksReduced === replayResult.comparison.baseline.overloadWeeks - replayResult.comparison.cadence.overloadWeeks);
eq(replayResult.comparison.cadence.committedOnTimeFillRate, 1, '26 周回放：引擎硬承诺按时满足率=100%');
eq(replayResult.comparison.cadence.backlogQty, 0, '26 周回放：引擎 backlog=0');
eq(replayResult.comparison.cadence.maxDelaySlots, 0, '26 周回放：引擎最大延迟=0 槽');
eq(replayResult.comparison.cadence.mergeRate, 1, '26 周回放：引擎释放建议合批率=100%（同 SKU×槽合并零售+企业来源）');
eq(replayResult.comparison.cadence.jainFairness, 1, '26 周回放：引擎 Jain 公平指数=1.000');
eq(replayResult.comparison.baseline.mergeRate, 0, '26 周回放：基线不跨需求合批 mergeRate=0');
eq(replayResult.comparison.baseline.jainFairness, 1, '26 周回放：基线 Jain=1');
check('26 周回放：基线独立手算 CV/峰均比与逐周序列一致', near(replayResult.comparison.baseline.cv, (() => { const arr = replayResult.comparison.baseline.weeklySeries; const mu = sum(arr) / arr.length; return Math.sqrt(sum(arr.map((x) => (x - mu) ** 2)) / arr.length) / mu; })(), 0.00001) && near(replayResult.comparison.baseline.peakToMean, Math.max(...replayResult.comparison.baseline.weeklySeries) / (sum(replayResult.comparison.baseline.weeklySeries) / 26), 0.00001));
check('26 周回放：引擎逐周释放序列与 planCadence 输出一致', JSON.stringify(replayResult.comparison.cadence.weeklySeries) === JSON.stringify(replayResult.enginePlan.metrics.series));
check('26 周回放：引擎逐周释放均不超周总容量，基线有超载周标记', replayResult.weeks.every((w) => w.cadenceReleaseQty <= w.capacity && !w.cadenceOverCapacity) && replayResult.weeks.filter((w) => w.baselineOverCapacity).length === replayResult.comparison.baseline.overloadWeeks && replayResult.comparison.cadence.overloadWeeks === 0);
eq(replayResult.comparison.cadence.releaseCount, replayResult.enginePlan.metrics.releaseCount, '26 周回放：释放建议行数与引擎 metrics 一致');
const replayWritten = replay.writeReplayArtifacts(ART_DIR);
const replayJsonPath = path.join(ART_DIR, 'cadence-replay-report.json');
const replayMdPath = path.join(ART_DIR, 'cadence-replay-report.md');
check('26 周回放：生成 cadence-replay-report.json / .md', fs.existsSync(replayJsonPath) && fs.existsSync(replayMdPath) && fs.statSync(replayMdPath).size > 1500);
const replayFileObj = JSON.parse(fs.readFileSync(replayJsonPath, 'utf8'));
check('26 周回放：报告 JSON 数字与本次运行一致', JSON.stringify(replayFileObj) === JSON.stringify(replayWritten) && replayFileObj.weeks.length === 26 && replayFileObj.comparison.cadence.cv === replayResult.comparison.cadence.cv && replayFileObj.comparison.baseline.peakToMean === replayResult.comparison.baseline.peakToMean && replayFileObj.hardCommitmentGuard.passed === true && replayFileObj.conservation.conservationOk === true);
const replayMd = fs.readFileSync(replayMdPath, 'utf8');
check('26 周回放：报告 Markdown 明确合成/离线/非 A/B 声明', replayMd.includes('确定性合成') && replayMd.includes('不是线上实测') && replayMd.includes('不是 A/B') && replayMd.includes('离线回放'));
check('26 周回放：报告数字与 JSON 一致（CV/峰均比/硬承诺/合批率）', replayMd.includes(replayResult.comparison.baseline.cv.toFixed(4)) && replayMd.includes(replayResult.comparison.cadence.cv.toFixed(4)) && replayMd.includes(replayResult.comparison.baseline.peakToMean.toFixed(4)) && replayMd.includes(replayResult.comparison.cadence.peakToMean.toFixed(4)) && replayMd.includes('100.0%') && replayMd.includes('PASS'));
check('26 周回放：报告含全部 26 周逐周行', [1, 2, 13, 26].every((wk) => replayMd.includes('| W' + wk + ' |')) && (replayMd.match(/\| W\d+ \|/g) || []).length === 26);

/* ---------------- 生产审批门 API（fake localStorage） ---------------- */
const approvalNow = Date.parse('2026-12-24T03:00:00.000Z');
const approvalBizSeed = {
  'sxg:users': JSON.stringify([{ id: 'u-1', role: 'shopper' }]),
  'sxg:orders:u-1': JSON.stringify([{ id: 'SO-1', status: 'paid', items: [{ productId: 'p-1004', specId: 's-5kg', qty: 1, priceCents: 6900 }] }]),
  'sxg:plans:u-1': JSON.stringify([{ id: 'PL-1', status: 'active', action: 'auto', productId: 'p-1001', specId: 's-2jin', qty: 1, conditions: { mode: 'none', items: [] } }]),
  'sxg:demands': JSON.stringify([{ id: 'D-1', demandType: 'enterprise', status: 'listed', categoryId: 'cat-home', targetQty: 2, targetUnit: '件', requesterId: 'u-ent' }]),
  'sxg:factory:batches': JSON.stringify([{ batchId: 'B-EXIST', productId: 'p-1004', qty: 9 }]),
};
const apprStore = new FakeStorage({ ...approvalBizSeed, 'sxg:products': '[]' });
const apprPreview = api.getCadencePreview({ storage: apprStore, now: approvalNow, horizonSlots: 4 });
const apprPlan = apprPreview.plan;
const apprCp = apprPlan.cadencePlan;
const apprPlannedIds = apprPlan.releaseOrders.filter((r) => r.status === 'planned').map((r) => r.releaseId);
const apprNonCadence = () => JSON.stringify(Object.fromEntries(Object.entries(apprStore.dump()).filter(([k]) => !k.startsWith('sxg:cadence:'))));
const apprBizBefore = apprNonCadence();
check('审批前置：预览含 input 快照且 planned 释放建议 >0', apprPreview.ok === true && Boolean(apprPreview.input) && apprPlannedIds.length > 0 && apprPlan.releaseOrders.length === apprPlannedIds.length, 'planned=' + apprPlannedIds.length);
eq(apprStore.setCalls.length, 0, '审批前置：预览不写存储');
let subAll = api.submitCadenceReleaseForApproval({ storage: apprStore, input: apprPreview.input, planId: apprCp.planId, version: apprCp.version, now: approvalNow + 1000, actor: { role: 'planner-demo', id: 'planner-1', name: '计划员' } });
check('提交审批（全部 planned）成功：pending / shadow / note / items 快照', subAll.ok === true && /^AP-[0-9a-f]{8}$/.test(subAll.data.approval.id) && subAll.data.approval.status === 'pending' && subAll.data.approval.mode === 'shadow' && subAll.data.approval.note === '建议不代表已排产' && subAll.data.approval.planId === apprCp.planId && subAll.data.approval.version === apprCp.version && subAll.data.approval.releaseIds.length === apprPlannedIds.length && subAll.data.approval.items.length === apprPlannedIds.length && subAll.data.approval.submittedAt === approvalNow + 1000, JSON.stringify(subAll.error || {}));
const apprAllId = subAll.data.approval.id;
check('审批 items 快照来自影子计划且字段白名单：origin=cadence-engine / planned / SKU / 槽 / 数量', subAll.data.approval.items.every((it) => it.origin === 'cadence-engine' && it.status === 'planned' && it.productId && it.specId && it.slotId && Number.isInteger(it.slotIndex) && it.qty > 0 && it.unit && Array.isArray(it.sourceDemandIds) && !Object.prototype.hasOwnProperty.call(it, 'items') && !Object.prototype.hasOwnProperty.call(it, 'statusCode')));
check('提交审批仅写 sxg:cadence:approvals 一次，业务 key 原样不变', apprStore.setCalls.length === 1 && apprStore.setCalls[0] === api.CADENCE_APPROVALS_KEY && apprNonCadence() === apprBizBefore);
let apprList = api.getCadenceApprovals({ storage: apprStore });
eq(apprList.ok && apprList.data.list.length, 1, 'getCadenceApprovals 读到 1 条审批');
eq(apprList.data.list[0].id, apprAllId, '审批列表最新记录 id 一致');
const subIdem = api.submitCadenceReleaseForApproval({ storage: apprStore, input: apprPreview.input, planId: apprCp.planId, version: apprCp.version, releaseIds: apprPlannedIds.slice().reverse(), now: approvalNow + 2000 });
check('重复提交审批幂等：同 id / idempotent=true / 不重复写 / 不改 submittedAt', subIdem.ok === true && subIdem.data.idempotent === true && subIdem.data.approval.id === apprAllId && subIdem.data.approval.submittedAt === approvalNow + 1000 && apprStore.setCalls.length === 1);
const apprSubsetIds = [apprPlannedIds[0], apprPlannedIds[2]];
let subSubset = api.submitCadenceReleaseForApproval({ storage: apprStore, input: apprPreview.input, planId: apprCp.planId, version: apprCp.version, releaseIds: apprSubsetIds, now: approvalNow + 3000 });
check('按 releaseIds 子集提交审批：生成不同 id、仅快照所选 planned 行', subSubset.ok === true && subSubset.data.idempotent === false && subSubset.data.approval.id !== apprAllId && subSubset.data.approval.items.length === 2 && subSubset.data.approval.releaseIds.join(',') === apprSubsetIds.join(',') && apprStore.setCalls.length === 2);
const apprSubsetId = subSubset.data.approval.id;
const callsBeforeBad = apprStore.setCalls.length;
let badSub = api.submitCadenceReleaseForApproval({ storage: apprStore, input: apprPreview.input, planId: apprCp.planId, version: apprCp.version, releaseIds: [apprPlannedIds[0], 'rel-deleted-fake'], now: approvalNow + 3500 });
check('提交包含已删除/伪造释放单 → 拒绝且不写审批', badSub.ok === false && badSub.error.code === 'RELEASE_NOT_FOUND' && apprStore.setCalls.length === callsBeforeBad);
badSub = api.submitCadenceReleaseForApproval({ storage: apprStore, input: apprPreview.input, planId: 'cq1-deadbeef', version: apprCp.version, now: approvalNow + 3600 });
check('提交 planId 不匹配 → PLAN_MISMATCH 拒绝', badSub.ok === false && badSub.error.code === 'PLAN_MISMATCH' && apprStore.setCalls.length === callsBeforeBad);
badSub = api.submitCadenceReleaseForApproval({ storage: apprStore, input: apprPreview.input, planId: apprCp.planId, version: 'v-tampered', now: approvalNow + 3700 });
check('提交 version 不匹配 → VERSION_MISMATCH 拒绝', badSub.ok === false && badSub.error.code === 'VERSION_MISMATCH' && apprStore.setCalls.length === callsBeforeBad);
badSub = api.submitCadenceReleaseForApproval({ storage: apprStore, input: apprPreview.input, planId: apprCp.planId, version: apprCp.version, releaseIds: [], now: approvalNow + 3800 });
check('空 releaseIds 提交被拒绝', badSub.ok === false && badSub.error.code === 'RELEASE_IDS_INVALID' && apprStore.setCalls.length === callsBeforeBad);
const tamperedPlan = clone(apprPlan);
const tamperedRow = tamperedPlan.releaseOrders.find((r) => r.releaseId === apprPlannedIds[0]);
const originalRow = apprPlan.releaseOrders.find((r) => r.releaseId === apprPlannedIds[0]);
tamperedRow.qty = 999999;
tamperedRow.origin = 'tampered-source';
tamperedRow.injected = '不应进入审批快照';
const subTamper = api.submitCadenceReleaseForApproval({ storage: apprStore, input: apprPreview.input, plan: tamperedPlan, planId: apprCp.planId, version: apprCp.version, releaseIds: [apprPlannedIds[0]], now: approvalNow + 3900 });
check('传入被篡改 plan 但带 input：用 input 重算权威计划，不复制篡改数量/字段', subTamper.ok === true && subTamper.data.approval.items.length === 1 && subTamper.data.approval.items[0].qty === originalRow.qty && subTamper.data.approval.items[0].origin === 'cadence-engine' && !Object.prototype.hasOwnProperty.call(subTamper.data.approval.items[0], 'injected'));
const apprTamperId = subTamper.data.approval.id;
const subPolicyVersion = api.submitCadenceReleaseForApproval({ storage: apprStore, input: apprPreview.input, planId: apprCp.planId, version: apprCp.policyVersion, now: approvalNow + 4000, releaseIds: [apprPlannedIds[1]] });
check('允许提交 policyVersion 作为 version，并生成新待审记录', subPolicyVersion.ok === true && subPolicyVersion.data.approval.version === apprCp.policyVersion && subPolicyVersion.data.approval.releaseIds.join(',') === apprPlannedIds[1]);

// 权限：仅平台演示 actor 可审；供方 / 工厂 / 普通 / 商家 / 无 demo 的 admin 均拒绝
for (const [label, actor] of [['供方', { role: 'supplier', id: 's1' }], ['工厂', { role: 'factory', id: 'f1' }], ['普通用户', { role: 'shopper', id: 'u1' }], ['商家', { role: 'merchant', id: 'm1' }], ['无', null], ['空对象', {}], ['普通admin', { role: 'admin', id: 'a1' }]]) {
  const beforeRaw = apprStore.getItem(api.CADENCE_APPROVALS_KEY);
  const refused = api.decideCadenceApproval(apprSubsetId, { storage: apprStore, approve: true, actor, note: '越权尝试' });
  check('审批权限：' + label + ' 不可审核（FORBIDDEN_PLATFORM_ONLY）且原记录不变', refused.ok === false && refused.error.code === 'FORBIDDEN_PLATFORM_ONLY' && apprStore.getItem(api.CADENCE_APPROVALS_KEY) === beforeRaw);
}
check('平台 actor 判定：role=platform / role=demo-admin / admin+demo 通过，供方/工厂/普通不通过', api.isCadencePlatformDemoActor({ role: 'platform' }) === true && api.isCadencePlatformDemoActor({ role: 'admin', demo: true }) === true && api.isCadencePlatformDemoActor({ role: 'demo-admin' }) === true && api.isCadencePlatformDemoActor({ role: 'supplier' }) === false && api.isCadencePlatformDemoActor({ role: 'factory' }) === false && api.isCadencePlatformDemoActor({ role: 'shopper' }) === false);
check('非法 approve 值被拒绝且不写', (() => { const before = apprStore.getItem(api.CADENCE_APPROVALS_KEY); const r = api.decideCadenceApproval(apprSubsetId, { storage: apprStore, approve: 'yes', actor: { role: 'platform' }, now: approvalNow + 4100 }); return r.ok === false && r.error.code === 'INVALID_DECISION' && apprStore.getItem(api.CADENCE_APPROVALS_KEY) === before; })());
check('驳回缺原因被拒绝（REJECT_REASON_REQUIRED）且仍 pending', (() => { const before = apprStore.getItem(api.CADENCE_APPROVALS_KEY); const r = api.decideCadenceApproval(apprSubsetId, { storage: apprStore, approve: false, note: '   ', actor: { role: 'platform' }, now: approvalNow + 4200 }); return r.ok === false && r.error.code === 'REJECT_REASON_REQUIRED' && apprStore.getItem(api.CADENCE_APPROVALS_KEY) === before; })());

// 驳回状态机 + 幂等 + 冲突拒绝
const rejected = api.decideCadenceApproval(apprSubsetId, { storage: apprStore, approve: false, note: '演示驳回：产能参数需生产端复核', actor: { role: 'platform', id: 'platform-demo', name: '平台演示审核' }, now: approvalNow + 5000 });
check('平台演示驳回：pending→rejected，写 reason / reviewedAt / 审计', rejected.ok === true && rejected.data.approval.status === 'rejected' && rejected.data.approval.reason === '演示驳回：产能参数需生产端复核' && rejected.data.approval.reviewedAt === approvalNow + 5000 && rejected.data.approval.reviewedBy.role === 'platform' && rejected.data.approval.decisionNote.includes('演示驳回') && rejected.data.handoff === null && rejected.data.approval.handoff === null && Array.isArray(rejected.data.approval.audit) && rejected.data.approval.audit.length === 2 && rejected.data.approval.audit[1].action === 'rejected');
const rejectedRaw = apprStore.getItem(api.CADENCE_APPROVALS_KEY);
const rejectAgain = api.decideCadenceApproval(apprSubsetId, { storage: apprStore, approve: false, note: '重复驳回不同文案', actor: { role: 'platform' }, now: approvalNow + 5500 });
check('重复驳回幂等：idempotent=true、不追加审计、不改 reviewedAt / 原始记录', rejectAgain.ok === true && rejectAgain.data.idempotent === true && rejectAgain.data.approval.audit.length === 2 && rejectAgain.data.approval.reviewedAt === approvalNow + 5000 && apprStore.getItem(api.CADENCE_APPROVALS_KEY) === rejectedRaw);
const rejectThenApprove = api.decideCadenceApproval(apprSubsetId, { storage: apprStore, approve: true, actor: { role: 'platform' }, now: approvalNow + 5600 });
check('终态冲突：rejected 不可改为 approved（APPROVAL_ALREADY_DECIDED）', rejectThenApprove.ok === false && rejectThenApprove.error.code === 'APPROVAL_ALREADY_DECIDED' && apprStore.getItem(api.CADENCE_APPROVALS_KEY) === rejectedRaw);

// 通过状态机（使用 demo admin 明确变体）+ handoff 摘要 + 幂等
const approved = api.decideCadenceApproval(apprAllId, { storage: apprStore, approve: true, note: '平台演示审核通过，转生产端人工排产评估', actor: { role: 'admin', demo: true, id: 'admin-demo', name: '演示管理员' }, now: approvalNow + 6000 });
const handoff = approved.data && approved.data.handoff;
check('平台演示通过：pending→approved，写 reviewedAt / reviewer / 审计', approved.ok === true && approved.data.approval.status === 'approved' && approved.data.approval.reviewedAt === approvalNow + 6000 && approved.data.approval.reviewedBy.role === 'admin' && approved.data.approval.reviewedBy.id === 'admin-demo' && approved.data.approval.audit.length === 2 && approved.data.approval.audit[1].action === 'approved' && approved.data.approval.reason === '' && approved.data.idempotent === false);
check('approve 返回 handoff 摘要：SKU / 槽 / 数量 / origin=cadence-engine', Boolean(handoff) && handoff.origin === 'cadence-engine' && handoff.mode === 'shadow' && handoff.autoExecute === false && handoff.requiresManualProductionScheduling === true && handoff.lines.length === apprPlannedIds.length && handoff.totalQty === sum(subAll.data.approval.items.map((it) => it.qty)) && handoff.lines.every((l) => l.productId && l.slotId && Number.isInteger(l.slotIndex) && l.qty > 0 && l.origin === 'cadence-engine') && Array.isArray(handoff.summary) && handoff.summary.length >= 1 && handoff.summary.every((s) => s.productId && s.specId && s.totalQty > 0 && Array.isArray(s.slots) && s.slots.every((slot) => slot.slotId && slot.qty > 0 && slot.origin === 'cadence-engine')));
check('已批准记录明确「仍需生产端人工排产，不自动执行」且 handoff 挂在审批记录', /已批准建议/.test(approved.data.approval.executionNotice) && /仍需生产端人工排产，不自动执行/.test(approved.data.approval.executionNotice) && /仍需生产端人工排产，不自动执行/.test(handoff.notice) && approved.data.approval.handoff && approved.data.approval.handoff.autoExecute === false && approved.data.approval.handoff.approvalId === apprAllId);
check('通过审批仅写 sxg:cadence:approvals 且业务 key 仍原样不变', apprStore.setCalls.every((k) => k === api.CADENCE_APPROVALS_KEY) && apprNonCadence() === apprBizBefore);
const approveRaw = apprStore.getItem(api.CADENCE_APPROVALS_KEY);
const approveAgain = api.decideCadenceApproval(apprAllId, { storage: apprStore, approve: true, note: '重复通过', actor: { role: 'platform' }, now: approvalNow + 6500 });
check('重复通过幂等：idempotent=true、不追加审计 / 不改 reviewedAt / 原记录不变', approveAgain.ok === true && approveAgain.data.idempotent === true && approveAgain.data.approval.audit.length === 2 && approveAgain.data.approval.reviewedAt === approvalNow + 6000 && approveAgain.data.handoff && approveAgain.data.handoff.totalQty === handoff.totalQty && apprStore.getItem(api.CADENCE_APPROVALS_KEY) === approveRaw);
const approveThenReject = api.decideCadenceApproval(apprAllId, { storage: apprStore, approve: false, note: '冲突驳回', actor: { role: 'platform' }, now: approvalNow + 6600 });
check('终态冲突：approved 不可改为 rejected（APPROVAL_ALREADY_DECIDED）', approveThenReject.ok === false && approveThenReject.error.code === 'APPROVAL_ALREADY_DECIDED' && apprStore.getItem(api.CADENCE_APPROVALS_KEY) === approveRaw);
check('通过后快照 items 不被审批过程改写（仍为原始数量/字段）', JSON.stringify(approveAgain.data.approval.items) === JSON.stringify(subAll.data.approval.items));
check('审批列表可读到持久化 approved 记录及 handoff 摘要', (() => { const ls = api.getCadenceApprovals({ storage: apprStore }).data.list; const hit = ls.find((a) => a.id === apprAllId); return Boolean(hit) && hit.status === 'approved' && hit.handoff && hit.handoff.autoExecute === false && hit.handoff.totalQty === handoff.totalQty; })());

// 撤销批准（可选）+ 非平台不可撤销 + 仅待/已批准状态语义
const revokeDenied = api.revokeCadenceApproval(apprAllId, { storage: apprStore, actor: { role: 'supplier' }, now: approvalNow + 7000 });
check('非平台撤销批准被拒绝且记录不变', revokeDenied.ok === false && revokeDenied.error.code === 'FORBIDDEN_PLATFORM_ONLY' && apprStore.getItem(api.CADENCE_APPROVALS_KEY) === approveRaw);
const revokePending = api.revokeCadenceApproval(apprTamperId, { storage: apprStore, actor: { role: 'platform' }, now: approvalNow + 7100 });
check('pending 记录不可撤销（APPROVAL_NOT_APPROVED）', revokePending.ok === false && revokePending.error.code === 'APPROVAL_NOT_APPROVED');
const revoked = api.revokeCadenceApproval(apprAllId, { storage: apprStore, actor: { role: 'platform', id: 'platform-demo' }, note: '演示撤销：待生产端重新评估', now: approvalNow + 7200 });
check('平台撤销已批准：status=revoked、handoff=null、审计追加 revoked', revoked.ok === true && revoked.data.approval.status === 'revoked' && revoked.data.approval.handoff === null && revoked.data.approval.revokedAt === approvalNow + 7200 && revoked.data.approval.audit.length === 3 && revoked.data.approval.audit[2].action === 'revoked' && revoked.data.handoff === null);
const revokeAgain = api.revokeCadenceApproval(apprAllId, { storage: apprStore, actor: { role: 'platform' }, now: approvalNow + 7300 });
check('重复撤销幂等且不再追加审计', revokeAgain.ok === true && revokeAgain.data.idempotent === true && revokeAgain.data.approval.audit.length === 3);
check('revoked 记录不可再审核通过/驳回', api.decideCadenceApproval(apprAllId, { storage: apprStore, approve: true, actor: { role: 'platform' }, now: approvalNow + 7400 }).ok === false && api.decideCadenceApproval(apprAllId, { storage: apprStore, approve: false, note: 'x', actor: { role: 'platform' }, now: approvalNow + 7450 }).ok === false);
check('审批列表持久化并可读到 pending/rejected/revoked（approved 已在上一步验证）', (() => { apprList = api.getCadenceApprovals({ storage: apprStore }); const st = apprList.data.list.map((a) => a.status); return apprList.ok && apprList.data.total >= 4 && st.includes('pending') && st.includes('rejected') && st.includes('revoked'); })());
check('审批操作全程未触碰任何非 cadence 本地键，全部 setItem 只在 sxg:cadence:approvals', apprNonCadence() === apprBizBefore && apprStore.setCalls.every((k) => k === api.CADENCE_APPROVALS_KEY) && apprStore.removeCalls.length === 0);
check('审批快照不受后续计划重算影响（已保存 items 不变）', (() => { const before = JSON.stringify(api.getCadenceApprovals({ storage: apprStore }).data.list.find((a) => a.id === apprTamperId).items); api.getCadencePreview({ storage: apprStore, now: approvalNow + 9000, horizonSlots: 8 }); const after = JSON.stringify(api.getCadenceApprovals({ storage: apprStore }).data.list.find((a) => a.id === apprTamperId).items); return before === after; })());
const corruptAppr = new FakeStorage({ 'sxg:cadence:approvals': '{broken', 'sxg:orders:u1': '[]' });
check('审批记录坏 JSON：只读返回 APPROVALS_CORRUPT 且不改写原数据', (() => { const g = api.getCadenceApprovals({ storage: corruptAppr }); const pv = api.getCadencePreview({ storage: corruptAppr, now: approvalNow }); const s = api.submitCadenceReleaseForApproval({ storage: corruptAppr, input: pv.input, planId: pv.plan.cadencePlan.planId, version: pv.plan.cadencePlan.version, now: approvalNow + 1000 }); return g.ok === false && g.error.code === 'APPROVALS_CORRUPT' && s.ok === false && s.error.code === 'APPROVALS_CORRUPT' && corruptAppr.getItem('sxg:cadence:approvals') === '{broken' && corruptAppr.setCalls.length === 0; })());

/* ================================================================== *
 * Summary
 * ================================================================== */
console.log('\n==================================================');
console.log('CadenceQuota v1 check: ' + passed + ' passed, ' + failed + ' failed, total ' + (passed + failed));
if (failed) {
  console.log('FAILURES:');
  for (const f of failures) console.log(' - ' + f.name + (f.detail ? ' → ' + f.detail : ''));
  process.exitCode = 1;
} else {
  console.log('ALL PASS');
}
