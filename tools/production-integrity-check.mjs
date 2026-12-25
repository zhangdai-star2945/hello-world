#!/usr/bin/env node
/**
 * 生产真实性 & 成本核验专项回归（2026-12-24 激励纠偏 · production-dev）
 * 覆盖（≥100 断言）：
 *   A 行业基线读取与集成（真实调研 JSON → core/industry-batch-baselines.js）
 *   B B1 跨账号同日同号订单不串单（纯函数 + 真实 API 全链）
 *   C 成本凭证录入校验（type 枚举 / 凭证号必填 / status 强制 pending / 文件名与备注限制）
 *   D 核验队列：通过 / 驳回 / pending 不补 / 通过后按锁定快照一次性补算（不可二次）/ 有目录或参考成本兜底时不重算 / 完工前核验
 *   E 隐形实际成本估算（纯函数四情形 + 平台队列可见、商家不可见）
 *   F 退款订单行过滤：不进新任务/批次、旧批来源清理、全额退款取消、完工快照按退款向下调整、复合键精确
 *   G 完工后改成本仅档案：不改已锁定补贴/净结果、记 postCompletionEdits、平台可见
 *   H 平台权限隔离 / 商家接口净化 / 页面静态守卫 / 路由注册
 * 全部本地演示口径（不真实打款）。仅 Node 内置模块 + 项目源码；全部通过 exit 0。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKSPACE = path.resolve(ROOT, '..', '..', '..');
function fakeStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear(), key: (i) => Array.from(m.keys())[i] ?? null, get length() { return m.size; } };
}
globalThis.localStorage = fakeStorage();
globalThis.sessionStorage = fakeStorage();

const mockMod = await import('../src/js/api/mock-api.js');
const api = mockMod.default;
mockMod.setNetworkDelay(0, 1);
const productionApi = (await import('../src/js/api/production-api.js')).default;
const productionMod = await import('../src/js/api/production-api.js');
const adminMod = await import('../src/js/api/product-admin-api.js');
const adminApi = adminMod.default;
const auditMod = await import('../src/js/api/cost-audit-api.js');
const econ = await import('../src/js/core/production-economics.js');
const intel = await import('../src/js/core/cost-intelligence.js');
const baselines = await import('../src/js/core/industry-batch-baselines.js');
const prodCore = await import('../src/js/core/production.js');
const constants = await import('../src/js/core/constants.js');

let pass = 0; let fail = 0; const failures = [];
function check(name, cond, detail = '') {
  if (cond) { pass += 1; return; }
  fail += 1; failures.push({ name, detail: String(detail).slice(0, 900) });
  console.log('✗ ' + name + (detail ? ' → ' + String(detail).slice(0, 500) : ''));
}
function section(t) { console.log('\n— ' + t); }
const DAY = 86400000;
const AT0 = Date.UTC(2026, 11, 24, 4, 0, 0); // 2026-12-24 12:00 +08
const clone = (v) => JSON.parse(JSON.stringify(v));
const ls = (key) => JSON.parse(localStorage.getItem(key) || 'null');
const readBatches = () => JSON.parse(localStorage.getItem('sxg:factory:batches') || '[]');
const storedBatch = (id) => readBatches().find((b) => b.batchId === id) || null;
const readTasks = () => JSON.parse(localStorage.getItem('sxg:factory:tasks') || '[]');
const readLines = () => JSON.parse(localStorage.getItem('sxg:factory:lines') || '[]');
const readIngested = () => JSON.parse(localStorage.getItem('sxg:factory:ingested') || '[]');

async function login(phone) {
  try { await api.logout(); } catch (e) { /* ignore */ }
  localStorage.removeItem('sxg:session'); sessionStorage.clear();
  const r = await api.loginByPassword({ phone, password: 'Sxg12345', remember: true });
  if (!r.ok) throw new Error('login failed ' + phone + ' ' + JSON.stringify(r.error));
  return r;
}
const BUYER_A = '13800138000'; const BUYER_B = '13900139000'; const FACTORY = '13700137000'; const U_A = 'u-' + BUYER_A; const U_B = 'u-' + BUYER_B;
function clearBuyerOrders() { localStorage.removeItem('sxg:orders:' + U_A); localStorage.removeItem('sxg:orders:' + U_B); }
async function fresh() {
  localStorage.clear(); sessionStorage.clear(); mockMod.setNetworkDelay(0, 1);
  api.bootstrap();
  await login(FACTORY); await productionApi.setFactoryRole(true);
  clearBuyerOrders();
}
async function buyerOrder(phone, items, at) {
  await login(phone);
  const r = await api.createOrderFromPlan({ items, source: { planId: 'PL-INTEG', planName: '完整性专项' }, at });
  if (!r.ok) throw new Error('createOrderFromPlan failed: ' + JSON.stringify(r.error));
  return r.data.order;
}
async function asFactory() { await login(FACTORY); await productionApi.setFactoryRole(true); }
function mutateOrder(userId, orderId, fn) {
  const key = 'sxg:orders:' + userId;
  const arr = JSON.parse(localStorage.getItem(key) || '[]');
  const idx = arr.findIndex((o) => o.id === orderId);
  if (idx < 0) throw new Error('order not found ' + userId + '/' + orderId);
  arr[idx] = fn({ ...arr[idx] });
  localStorage.setItem(key, JSON.stringify(arr));
}
const markRefunded = (userId, orderId) => mutateOrder(userId, orderId, (o) => ({ ...o, status: 'refunded', statusLabel: '已退款', refundedAt: Date.now(), afterSales: [...(o.afterSales || []), { id: 'AS-' + orderId, type: 'refund', status: 'refunded', refundedAt: Date.now(), amountCents: o.totalCents || 0, stockRestored: true }] }));
const markCanceled = (userId, orderId) => mutateOrder(userId, orderId, (o) => ({ ...o, status: 'canceled', canceledAt: Date.now() }));
const markAfterSaleRefunded = (userId, orderId) => mutateOrder(userId, orderId, (o) => ({ ...o, afterSales: [{ id: 'AS-ONLY-' + orderId, type: 'refund', status: 'refunded', refundedAt: Date.now(), amountCents: o.totalCents || 0, stockRestored: true }] }));
const PLATFORM = { role: 'platform', userId: 'u-platform-admin', name: '平台管理员（演示）', demo: true };

/* ============================================================ A. 行业基线 ============================================================ */
section('A. 行业基线模块：真实读取行业调研 JSON 并集成');
{
  const jsonPath = path.join(WORKSPACE, '.dsh', 'artifacts', 'dingqigou-20261224-industry-benchmark', 'industry-batch-baselines.json');
  check('行业调研 JSON 实际存在（industry-research 产出）', fs.existsSync(jsonPath));
  const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  check('模块元数据来源 = JSON：generatedAt/methodologyVersion/accessedAt 一致', baselines.INDUSTRY_BASELINE_META.generatedAt === raw.generatedAt && baselines.INDUSTRY_BASELINE_META.methodologyVersion === String(raw.methodologyVersion) && baselines.INDUSTRY_BASELINE_META.accessedAt === raw.accessedAt, JSON.stringify([baselines.INDUSTRY_BASELINE_META.generatedAt, raw.generatedAt]));
  check('行业数量 20 与 JSON 完全一致；每个行业 medianBatchQty 逐项相等（未编造/未改数）', baselines.INDUSTRY_BATCH_BASELINES.length === raw.industries.length && raw.industries.every((it) => baselines.INDUSTRIES_BY_ID[it.id] && baselines.INDUSTRIES_BY_ID[it.id].medianBatchQty === Math.round(Number(it.medianBatchQty))));
  check('商品映射 26/26 全覆盖；原始调研值不改数：每商品 medianBatchQty/medianUnit 与 JSON 中位一致、researchBaselineBatchQty 保留 JSON 原值', Object.keys(raw.products).length === 26 && Object.keys(baselines.PRODUCT_INDUSTRY_MAP).length === 26 && Object.entries(raw.products).every(([pid, it]) => { const m = baselines.PRODUCT_INDUSTRY_MAP[pid]; const ind = raw.industries.find((x) => x.id === it.industryId); return m && m.industryId === it.industryId && m.medianBatchQty === Math.round(Number(ind.medianBatchQty)) && m.medianUnit === ind.unit && m.researchBaselineBatchQty === Math.round(Number(it.baselineBatchQty)); }));
  check('R2 每商品校准字段齐全：industryId/medianBatchQty/medianUnit/orderUnit/conversionFactor/calibrated/calibrationNote/confidence/baselineBatchQty；17 已校准 / 9 未校准', Object.values(baselines.PRODUCT_INDUSTRY_MAP).every((p) => p.industryId && p.medianBatchQty > 0 && p.medianUnit && p.orderUnit === '件' && typeof p.calibrated === 'boolean' && typeof p.calibrationNote === 'string' && p.calibrationNote.length > 0 && p.confidence && (p.calibrated ? p.conversionFactor > 0 && p.baselineBatchQty === Math.max(1, Math.round(p.medianBatchQty / p.conversionFactor)) : p.conversionFactor === null && p.baselineBatchQty === null)) && Object.values(baselines.PRODUCT_INDUSTRY_MAP).filter((p) => p.calibrated).length === 17 && Object.values(baselines.PRODUCT_INDUSTRY_MAP).filter((p) => !p.calibrated).length === 9);
  check('每个行业保留 sources（title/url/accessedAt/value/unit/includedInMedian）与 notes/representativeValueRange', baselines.INDUSTRY_BATCH_BASELINES.every((it) => Array.isArray(it.sources) && it.sources.length > 0 && it.sources.every((s) => s.title && s.url && s.accessedAt && s.value !== undefined && s.unit && typeof s.includedInMedian === 'boolean') && typeof it.notes === 'string' && it.notes.length > 0));
  check('公开代理数据局限保留：META.limitations 非空且包含「代理」「单位」说明', Array.isArray(baselines.INDUSTRY_BASELINE_META.limitations) && baselines.INDUSTRY_BASELINE_META.limitations.length >= 5 && baselines.INDUSTRY_BASELINE_META.limitations.join('').includes('代理') && baselines.INDUSTRY_BASELINE_META.limitations.join('').includes('单位'));
  check('R2 代表映射：p-3006→solder-paste 原始 275 kg/批 × 规格 500g/罐(0.5kg/件) → 550 件；p-1016→footwear 750 双→750 件（1双=1件）；p-1015→vacuum-flasks 38334 只→38334 件；p-1011 洗衣凝珠 210000 颗 ÷52颗/件→4038 件', (() => { const a = baselines.baselineForProduct('p-3006', { specId: 's-t4-500' }); const b = baselines.baselineForProduct('p-1016', { specId: 's-40' }); const c = baselines.baselineForProduct('p-1015', { specId: 's-500' }); const d = baselines.baselineForProduct('p-1011', { specId: 's-52' }); return a.industryId === 'solder-paste' && a.calibrated === true && a.baselineBatchQty === 550 && a.conversionFactor === 0.5 && b.baselineBatchQty === 750 && b.conversionFactor === 1 && c.baselineBatchQty === 38334 && d.baselineBatchQty === 4038 && d.conversionFactor === 52; })());
  check('R2 保守无臆造：p-3003（发酵液 L/批 vs 成品 200L/桶）不校准；p-1005（kg vs L 需密度）不校准；p-1002/1006/1008/1010（规格未标净重）不校准；p-3001/3002 不校准；calibrationNote 均说明原因', ['p-3003', 'p-1005', 'p-1002', 'p-1006', 'p-1008', 'p-1010', 'p-3001', 'p-3002'].every((pid) => { const m = baselines.PRODUCT_INDUSTRY_MAP[pid]; return m.calibrated === false && m.baselineBatchQty === null && m.conversionFactor === null && m.confidence === 'low' && m.calibrationNote.length > 10 && /待运营校准|不臆造|保守/.test(m.calibrationNote); }) && /密度/.test(baselines.PRODUCT_INDUSTRY_MAP['p-1005'].calibrationNote) && /发酵液/.test(baselines.PRODUCT_INDUSTRY_MAP['p-3003'].calibrationNote));
  check('R2 规格级校准：p-3006 s-t4-500 0.5kg/罐→550 件、s-t4-1kg 1kg/罐→275 件；p-1004 s-5kg→40000 件、s-10kg→20000 件；p-3005 s-m10-500 500只/箱→86 件（100只/盒→432 件）', baselines.baselineForProduct('p-3006', { specId: 's-t4-1kg' }).baselineBatchQty === 275 && baselines.baselineForProduct('p-1004', { specId: 's-5kg' }).baselineBatchQty === 40000 && baselines.baselineForProduct('p-1004', { specId: 's-10kg' }).baselineBatchQty === 20000 && baselines.baselineForProduct('p-3005', { specId: 's-m10-500' }).baselineBatchQty === 86 && baselines.baselineForProduct('p-3005', { specId: 's-m10-100' }).baselineBatchQty === 432);
  check('R2 证据数量换算包：specPackFor(p-3006,s-t4-500) = 0.5kg/罐；specPackFor(p-1002,s-4box) = 4盒/件；未校准商品也可用其规格包装做凭证数量换算（与基线校准独立）', (() => { const a = baselines.specPackFor('p-3006', 's-t4-500'); const b = baselines.specPackFor('p-1002', 's-4box'); return a && a.orderUnitSize === 0.5 && a.orderUnitBase === 'kg' && a.calibrated === true && b && b.orderUnitSize === 4 && b.orderUnitBase === '盒' && b.calibrated === false; })());
  const cat = baselines.baselineForProduct('p-new-unknown', { categoryId: 'cat-fresh' });
  check('无商品映射按类目兜底：未知商品 + cat-fresh → fresh-produce 原始中位 50400 / 但无规格换算 → calibrated=false / baselineBatchQty=null / flags=[BASELINE_UNCALIBRATED]（不降 cap）', cat.industryId === 'fresh-produce' && cat.medianBatchQty === 50400 && cat.calibrated === false && cat.baselineBatchQty === null && cat.conversionFactor === null && cat.flags.includes('BASELINE_UNCALIBRATED') && cat.source === 'category' && cat.mapped === true);
  const def = baselines.baselineForProduct('p-new-unknown', {});
  check('无映射且无类目 → 默认兜底 = 全部调研行业中位数的中位数（8500，由数据派生；source=default）；无规格依据 → 未校准/不降 cap', def.medianBatchQty === 8500 && def.calibrated === false && def.baselineBatchQty === null && def.flags.includes('BASELINE_UNCALIBRATED') && def.source === 'default' && def.mapped === false && def.industryId === 'default-fallback');
  check('情景覆盖 override 生效（仅测试/试算用）：baselineForProduct("p-x",{override:10}) → 10/source=override', baselines.baselineForProduct('p-x', { override: 10 }).baselineBatchQty === 10 && baselines.baselineForProduct('p-x', { override: 10 }).source === 'override');
  check('v3 + 真实校准基线（ctx 仅目录/参考成本不再作为可补基数，直算未核验）：p-3006 s-t4-500 基线 550 件；qty 274（49.8% → suspicious）cap 6000；qty 275（50% → watch 观察标签）cap 统一 6000；qty 550（normal）cap 12000；三批均未核验 → reason=COST_EVIDENCE_REQUIRED/补贴 0/costTrusted=false', (() => { const ctx = { year: 2026, costByProductId: { 'p-3006': 10200 } }; const mkB = (qty) => ({ batchId: 'BL' + qty, productId: 'p-3006', specId: 's-t4-500', status: 'done', qty, sources: [{ orderId: 'O', userId: 'u', qty, lineTotalCents: qty * 10000 }], completedAt: AT0 }); const a = econ.computeBatchEconomics(mkB(274), ctx); const b = econ.computeBatchEconomics(mkB(275), ctx); const c = econ.computeBatchEconomics(mkB(550), ctx); return a.batchBaselineQty === 550 && a.lowBatchLevel === 'suspicious' && a.capCents === 6000 && b.lowBatchLevel === 'watch' && b.capCents === 6000 && c.lowBatchLevel === 'normal' && c.capCents === 12000 && c.belowIndustryBaseline === false && [a, b, c].every((r) => r.costTrusted === false && r.reason === 'COST_EVIDENCE_REQUIRED' && r.subsidyCents === 0); })());
}

/* ============================================================ B. B1 跨账号同号 ============================================================ */
section('B1. 跨账号同日同号订单：纯函数分桶 + 真实 API 全链');
{
  check('orderTaskKey(userId, orderId) = userId|orderId', prodCore.orderTaskKey('u-a', 'SO202612240001') === 'u-a|SO202612240001' && prodCore.orderTaskKey('', 'SO1') === '|SO1');
  const lines = [
    prodCore.createLine({ orderId: 'SO202612240001', orderAt: AT0, userId: U_A, productId: 'p-1002', specId: 's-4box', qty: 3, unitPriceCents: 1200, lineTotalCents: 3600 }, { lineId: 'OL1', sourceLineId: 'p-1002:s-4box' }),
    prodCore.createLine({ orderId: 'SO202612240001', orderAt: AT0, userId: U_B, productId: 'p-1002', specId: 's-4box', qty: 2, unitPriceCents: 1200, lineTotalCents: 2400 }, { lineId: 'OL2', sourceLineId: 'p-1002:s-4box' }),
  ];
  const { tasks, consumedLineIds } = prodCore.linesToOrderTasks(lines);
  check('linesToOrderTasks：两个账号同 orderId 分成 2 个任务（不再合并为 1 个）', tasks.length === 2 && consumedLineIds.length === 2);
  check('任务各自归属：userId 分别 u-a / u-b；orderKey 不同；orderId 字段保留原订单号给 UI', tasks.every((t) => t.orderId === 'SO202612240001') && new Set(tasks.map((t) => t.userId)).size === 2 && new Set(tasks.map((t) => t.orderKey)).size === 2 && tasks.find((t) => t.userId === U_A).orderKey === U_A + '|SO202612240001' && tasks.find((t) => t.userId === U_B).qtyTotal === 2 && tasks.find((t) => t.userId === U_A).qtyTotal === 3);
  check('任务明细保留 sourceLineId / lineId，供退款按行精确定位', tasks.every((t) => t.items.length === 1 && t.items[0].lineId && t.items[0].sourceLineId === 'p-1002:s-4box'));
  const again = prodCore.linesToOrderTasks(lines.slice().reverse());
  check('分桶确定性：输入顺序打乱后按 orderKey 稳定排序，结果一致', JSON.stringify(again.tasks.map((t) => [t.orderKey, t.qtyTotal])) === JSON.stringify(tasks.map((t) => [t.orderKey, t.qtyTotal])));
  const { batches } = prodCore.orderTasksToBatches(tasks.map((t, i) => ({ ...t, taskId: 'PT' + (i + 1) })));
  check('orderTasksToBatches：同商品同规格仍按生产口径合并为 1 批，sources=2 且带复合 orderKey/userId', batches.length === 1 && batches[0].qty === 5 && batches[0].sources.length === 2 && new Set(batches[0].sources.map((s) => s.orderKey)).size === 2 && batches[0].sources.every((s) => s.orderId === 'SO202612240001' && s.userId && s.sourceUserId === s.userId));
  const explicit = prodCore.createTaskFromLines('SO-X', [lines[0]], { taskId: 'PT-X' });
  check('createTaskFromLines 可指定 overrides，orderKey 随 userId 生成', explicit.taskId === 'PT-X' && explicit.orderKey === U_A + '|SO-X');
}
let b1Batch = null; let b1OrderId = '';
{
  await fresh();
  const oa = await buyerOrder(BUYER_A, [{ productId: 'p-1002', specId: 's-4box', qty: 3, unitPriceCents: 1200 }], AT0);
  const ob = await buyerOrder(BUYER_B, [{ productId: 'p-1002', specId: 's-4box', qty: 2, unitPriceCents: 1200 }], AT0);
  b1OrderId = oa.id;
  check('v3 订单号已全局唯一（他方 V2-R3 修复）：两账号同日首单 SO202612240001 vs SO202612240002，仍按 userId|orderId 复合键归属', oa.id === 'SO202612240001' && ob.id === 'SO202612240002' && oa.id !== ob.id, oa.id + ' vs ' + ob.id);
  await asFactory();
  const ing = await productionApi.ingestOrders();
  check('ingestOrders：接收 2 条订单行（旧键 orderId|sourceLineId 会挤掉第二条）', ing.ok && ing.data.added === 2 && ing.data.lines.length === 2, JSON.stringify(ing.error || (ing.data && ing.data.added)));
  check('ingestOrders：创建 2 个按订单任务，分属 u-138 / u-139，各自 orderId 正确但 taskId 不同', ing.ok && ing.data.createdTasks === 2 && (() => { const ts = readTasks(); return ts.length === 2 && new Set(ts.map((t) => t.taskId)).size === 2 && new Set(ts.map((t) => t.userId)).size === 2 && ts.find((t) => t.userId === U_A).orderId === oa.id && ts.find((t) => t.userId === U_B).orderId === ob.id && ts.find((t) => t.userId === U_A).qtyTotal === 3 && ts.find((t) => t.userId === U_B).qtyTotal === 2; })());
  const ingested = readIngested();
  check('去重索引为复合键 userId|orderId|sourceLineId（sourceLineId 为订单行原始 lineId）：两条都在、互不挤占', ingested.includes(U_A + '|' + oa.id + '|' + U_A + ':p-1002:s-4box') && ingested.includes(U_B + '|' + ob.id + '|' + U_B + ':p-1002:s-4box') && ingested.length === 2 && ingested.every((k) => k.startsWith('u-') && k.split('|').length >= 3), JSON.stringify(ingested));
  const ingAgain = await productionApi.ingestOrders();
  check('再次 ingest 幂等：added=0 / createdTasks=0，任务仍为 2 个', ingAgain.ok && ingAgain.data.added === 0 && readTasks().length === 2);
  const gen = await productionApi.generateTasks();
  b1Batch = gen.ok ? gen.data.batches.find((b) => b.productId === 'p-1002' && b.specId === 's-4box') : null;
  check('generateTasks：两账号首单（不同订单号、同商品同规格）按生产口径合并为 1 批 qty=5、sources=2，来源 orderKey 区分账号', gen.ok && b1Batch && b1Batch.qty === 5 && b1Batch.sources.length === 2 && b1Batch.sources.some((s) => s.orderKey === U_A + '|' + oa.id && s.qty === 3) && b1Batch.sources.some((s) => s.orderKey === U_B + '|' + ob.id && s.qty === 2), JSON.stringify(gen.error || (b1Batch && b1Batch.sources)));
  await productionApi.startBatch(b1Batch.batchId);
  const b1Ev = await adminApi.saveBatchCost(b1Batch.batchId, { costYuan: '27.90', costEvidence: { type: 'purchase-invoice', referenceNo: 'INV-B1-A', invoiceNo: 'INV-B1-A', issuerName: '五常市金稻米业有限公司', invoiceDate: '2026-12-23', amountCents: 13950, quantity: 5, unit: '件', note: 'B1 v3 已核验批次成本（=旧参考 2790）' } });
  const b1EvOk = await auditMod.verifyBatchCostEvidence(b1Batch.batchId, { approve: true, note: 'B1 测试预核验', actor: PLATFORM });
  check('B1 v3 前置：提交 27.90 元/件结构化凭证 → 自动核对通过 → 平台人工确认 verified（5 件 × 27.90 = 139.50 元；仅 verified 可补）', b1Ev.ok && b1EvOk.ok && storedBatch(b1Batch.batchId).costEvidence.status === 'verified', JSON.stringify(b1Ev.error || b1EvOk.error || (b1Ev.data && b1Ev.data.autoCheck)));
  const comp = await productionApi.completeBatch(b1Batch.batchId, { goodQty: 5, defectQty: 0 });
  const snap = comp.ok ? storedBatch(b1Batch.batchId).economicsSnapshot : null;
  check('completeBatch：收入=3600+2400=6000（两账号收入都归集，不串单/不漏收），sourceBreakdown 2 条各归其主', comp.ok && snap && snap.revenueCents === 6000 && snap.sourceBreakdown.length === 2 && snap.sourceBreakdown.find((s) => s.orderKey === U_A + '|' + oa.id).revenueCents === 3600 && snap.sourceBreakdown.find((s) => s.orderKey === U_B + '|' + ob.id).revenueCents === 2400 && snap.sourceBreakdown.find((s) => s.orderKey === U_B + '|' + ob.id).qty === 2, JSON.stringify(comp.error || (snap && snap.sourceBreakdown)));
  check('不误判 NO_REVENUE：reason=ELIGIBLE/eligible=true/unitCost=2790（平台已核验批次成本 verified-evidence）/pre=−13950；p-1002 未校准 → 正常 cap 12000，subsidy=12000/net=−1950/capped=true', snap && snap.reason === 'ELIGIBLE' && snap.eligible === true && snap.unitCostCents === 2790 && snap.costSource === 'verified-evidence' && snap.costEvidenceStatus === 'verified' && snap.preSubsidyProfitCents === -13950 && snap.subsidyCents === 12000 && snap.netProfitCents === -1950 && snap.capped === true && snap.baselineCalibrated === false && snap.flags.includes('BASELINE_UNCALIBRATED'));
  const ovB1 = await productionApi.getOverview();
  const b1Tasks = ovB1.ok ? ovB1.data.tasks : [];
  check('getOverview.tasks：两账号各自的任务分列（2 张）、userId 各自正确、taskId 不同且 orderKey=userId|orderId 各自归属', ovB1.ok && b1Tasks.length === 2 && b1Tasks.some((t) => t.userId === U_A && t.qtyTotal === 3) && b1Tasks.some((t) => t.userId === U_B && t.qtyTotal === 2) && new Set(b1Tasks.map((t) => t.taskId)).size === 2 && b1Tasks.every((t) => t.orderKey === t.userId + '|' + t.orderId) && b1Tasks.find((t) => t.userId === U_A).orderId === oa.id && b1Tasks.find((t) => t.userId === U_B).orderId === ob.id);
  // 不同商品：同号订单绝不互相顶替
  const oc = await buyerOrder(BUYER_A, [{ productId: 'p-1003', specId: 's-500g', qty: 1, unitPriceCents: 1000 }], AT0 + DAY);
  const od = await buyerOrder(BUYER_B, [{ productId: 'p-1003', specId: 's-1kg', qty: 2, unitPriceCents: 1000 }], AT0 + DAY);
  check('v3 前置：两账号次日首单订单号仍全局唯一（SO202612250001 vs SO202612250002）且商品规格不同', oc.id !== od.id && oc.id === 'SO202612250001' && od.id === 'SO202612250002', oc.id + ' vs ' + od.id);
  await asFactory();
  const ing2 = await productionApi.ingestOrders(); const gen2 = await productionApi.generateTasks();
  const bc = gen2.ok ? gen2.data.batches.find((b) => b.productId === 'p-1003' && b.specId === 's-500g') : null;
  const bd = gen2.ok ? gen2.data.batches.find((b) => b.productId === 'p-1003' && b.specId === 's-1kg') : null;
  check('不同规格订单：各成一批、各归属一个账号、数量 1 与 2 不串', ing2.ok && ing2.data.added === 2 && gen2.ok && bc && bd && bc.qty === 1 && bd.qty === 2 && bc.sources.length === 1 && bd.sources.length === 1 && bc.sources[0].userId === U_A && bd.sources[0].userId === U_B && bc.sources[0].orderId === oc.id && bd.sources[0].orderId === od.id && bc.sources[0].orderId !== bd.sources[0].orderId);
  await productionApi.startBatch(bc.batchId); await productionApi.startBatch(bd.batchId);
  const bcEv = await adminApi.saveBatchCost(bc.batchId, { costYuan: '7.70', costEvidence: { type: 'purchase-invoice', referenceNo: 'INV-B1-C', invoiceNo: 'INV-B1-C', issuerName: '昆明包装材料有限公司', invoiceDate: '2026-12-23', amountCents: 770, quantity: 1, unit: '件', note: 'v3 已核验 7.70' } }); const bcOk = await auditMod.verifyBatchCostEvidence(bc.batchId, { approve: true, note: '预核验', actor: PLATFORM });
  const bdEv = await adminApi.saveBatchCost(bd.batchId, { costYuan: '8.40', costEvidence: { type: 'purchase-invoice', referenceNo: 'INV-B1-D', invoiceNo: 'INV-B1-D', issuerName: '昆明包装材料有限公司', invoiceDate: '2026-12-23', amountCents: 1680, quantity: 2, unit: '件', note: 'v3 已核验 8.40' } }); const bdOk = await auditMod.verifyBatchCostEvidence(bd.batchId, { approve: true, note: '预核验', actor: PLATFORM });
  check('B1 v3 前置：s-500g（7.70 元/件）与 s-1kg（8.40 元/件）两批各自提交结构化凭证并人工核验 verified', bcEv.ok && bcOk.ok && bdEv.ok && bdOk.ok && storedBatch(bc.batchId).costEvidence.status === 'verified' && storedBatch(bd.batchId).costEvidence.status === 'verified', JSON.stringify([bcEv.error, bcOk.error, bdEv.error, bdOk.error]));
  const cc = await productionApi.completeBatch(bc.batchId, { goodQty: 1, defectQty: 0 });
  const cd = await productionApi.completeBatch(bd.batchId, { goodQty: 2, defectQty: 0 });
  const sc = cc.ok ? storedBatch(bc.batchId).economicsSnapshot : null; const sd = cd.ok ? storedBatch(bd.batchId).economicsSnapshot : null;
  check('两批各自收入正确且均非 NO_REVENUE：p-1003 s-500g rev=1000（A）、s-1kg rev=2000（B）', sc && sd && sc.revenueCents === 1000 && sd.revenueCents === 2000 && sc.reason === 'ELIGIBLE' && sd.reason === 'ELIGIBLE' && sc.eligible && sd.eligible);
}

/* ============================================================ C. 成本凭证录入校验 ============================================================ */
section('C. R3 成本凭证 costEvidence 校验：类型 / 凭证号 / 结构化字段（发票号/开票方/日期/金额/数量/单位）/ 状态强制 pending');
const EVF = (over = {}) => ({ type: 'purchase-invoice', referenceNo: 'INV-2026-001', invoiceNo: 'INV-2026-001', issuerName: '五常市金稻米业有限公司', invoiceDate: '2026-12-20', amountCents: 52000, quantity: 8, unit: '件', note: '采购入账', fileName: 'fapiao.pdf', ...over });
{
  const at = 1700000000000;
  check('缺凭证对象 → 报错', Boolean(adminMod.normalizeCostEvidence(null, { at, by: 'u-f' }).error) && Boolean(adminMod.normalizeCostEvidence(undefined, { at, by: 'u-f' }).error));
  check('凭证类型不在 6 种枚举内 → 报错（字段 costEvidence.type）', (() => { const r = adminMod.normalizeCostEvidence(EVF({ type: 'self-declared' }), { at, by: 'u-f' }); return r.error && r.field === 'costEvidence.type'; })());
  check('凭证号缺失 / 空串 / 纯空白 → 报错（referenceNo 必填，字段 costEvidence.referenceNo）', ['', '   ', undefined].every((ref) => { const r = adminMod.normalizeCostEvidence(EVF({ referenceNo: ref }), { at, by: 'u-f' }); return r.error && r.field === 'costEvidence.referenceNo'; }));
  check('凭证号 >80 字 / 备注 >200 字 → 报错', Boolean(adminMod.normalizeCostEvidence(EVF({ referenceNo: 'x'.repeat(81) }), { at, by: 'u-f' }).error) && Boolean(adminMod.normalizeCostEvidence(EVF({ note: 'n'.repeat(201) }), { at, by: 'u-f' }).error));
  check('附件文件名不接受 data URI / base64（只登记文件名）', Boolean(adminMod.normalizeCostEvidence(EVF({ fileName: 'data:application/pdf;base64,AAAA' }), { at, by: 'u-f' }).error));
  check('附件路径被归一为 basename（C:\\docs\\发票.pdf → 发票.pdf）', (() => { const r = adminMod.normalizeCostEvidence(EVF({ fileName: 'C:\\docs\\发票.pdf' }), { at, by: 'u-f' }); return r.evidence && r.evidence.fileName === '发票.pdf'; })());
  const okEv = adminMod.normalizeCostEvidence(EVF({ referenceNo: '  INV-2026-001  ', invoiceNo: '  FP-2026-001  ', issuerName: '  五常市金稻米业有限公司 ', note: ' 采购入账 ', status: 'verified', verifiedBy: 'hacker', verifiedAt: 123 }), { at, by: 'u-13700137000', submittedByName: '生产经理老周', merchantId: 'u-13700137000', merchantName: '生产经理老周' });
  check('合法结构化凭证归一：referenceNo/invoiceNo/issuerName(trim)/invoiceDate(ms)/amountCents/quantity/unit/note/fileName + submittedAt/By/merchantId/merchantName；status 强制 pending（忽略商家自带的 verified/verifiedBy）', okEv.evidence && okEv.evidence.type === 'purchase-invoice' && okEv.evidence.referenceNo === 'INV-2026-001' && okEv.evidence.invoiceNo === 'FP-2026-001' && okEv.evidence.issuerName === '五常市金稻米业有限公司' && okEv.evidence.invoiceDate === Date.UTC(2026, 11, 20) - 8 * 3600000 && okEv.evidence.amountCents === 52000 && okEv.evidence.quantity === 8 && okEv.evidence.unit === '件' && okEv.evidence.note === '采购入账' && okEv.evidence.fileName === 'fapiao.pdf' && okEv.evidence.submittedAt === at && okEv.evidence.submittedBy === 'u-13700137000' && okEv.evidence.merchantId === 'u-13700137000' && okEv.evidence.merchantName === '生产经理老周' && okEv.evidence.status === 'pending' && okEv.evidence.verifiedBy === undefined && okEv.evidence.verifiedAt === undefined, JSON.stringify(okEv));
  check('R3 必填校验：采购发票缺发票号 / 缺开票方 / 缺日期或日期非法 / 金额≤0 / 数量≤0 / 单位缺失 → 各自报错并带字段路径', (() => { const noInv = adminMod.normalizeCostEvidence(EVF({ invoiceNo: '' }), { at, by: 'u' }); const noIssuer = adminMod.normalizeCostEvidence(EVF({ issuerName: '  ' }), { at, by: 'u' }); const badDate = adminMod.normalizeCostEvidence(EVF({ invoiceDate: '2026-13-40' }), { at, by: 'u' }); const noDate = adminMod.normalizeCostEvidence(EVF({ invoiceDate: '' }), { at, by: 'u' }); const zeroAmt = adminMod.normalizeCostEvidence(EVF({ amountCents: 0 }), { at, by: 'u' }); const zeroQty = adminMod.normalizeCostEvidence(EVF({ quantity: 0 }), { at, by: 'u' }); const noUnit = adminMod.normalizeCostEvidence(EVF({ unit: ' ' }), { at, by: 'u' }); return noInv.error && noInv.field === 'costEvidence.invoiceNo' && noIssuer.error && noIssuer.field === 'costEvidence.issuerName' && badDate.error && badDate.field === 'costEvidence.invoiceDate' && noDate.error && noDate.field === 'costEvidence.invoiceDate' && zeroAmt.error && zeroAmt.field === 'costEvidence.amountCents' && zeroQty.error && zeroQty.field === 'costEvidence.quantity' && noUnit.error && noUnit.field === 'costEvidence.unit'; })());
  check('非发票类（production-record/payroll/utility/other）必须填对应凭证字段（凭证号/出具方/日期/金额/数量/单位），invoiceNo 可空；6 种类型均可接受', econ.COST_EVIDENCE_TYPES.every((type) => { const r = adminMod.normalizeCostEvidence(EVF({ type, invoiceNo: type === 'purchase-invoice' ? 'FP-' + type : '', referenceNo: 'REF-' + type }), { at, by: 'u-f' }); return Boolean(r.evidence) && r.evidence.status === 'pending' && r.evidence.invoiceNo === (type === 'purchase-invoice' ? 'FP-' + type : ''); }));
  check('evidenceSummary：输出状态标签/类型中文名/结构化字段；不含估算或平台字段/自动核对代码', (() => { const s = adminMod.evidenceSummary(okEv.evidence); return s.status === 'pending' && s.statusLabel === '待核验' && s.typeLabel === '采购发票' && s.referenceNo === 'INV-2026-001' && s.invoiceNo === 'FP-2026-001' && s.amountCents === 52000 && s.quantity === 8 && s.unit === '件' && s.invoiceDateText === '2026-12-20' && !('shadowCostCents' in s) && !('flags' in s) && !('autoCheckCodes' in s); })());
}

/* ============================================================ D. 核验队列 / 一次性补算 ============================================================ */
let dBatch1 = null; let dBatch2 = null; let dBatch3 = null; let dBatch4 = null; let d1SnapAfterSupplement = null;
{
  await fresh();
  // D1：pending → 完工锁定 COST_UNVERIFIED → 平台通过 → 一次性补算 ¥60
  const oa = await buyerOrder(BUYER_A, [{ productId: 'p-1004', specId: 's-5kg', qty: 8, unitPriceCents: 5000 }], AT0);
  await asFactory(); await productionApi.ingestOrders(); const gen = await productionApi.generateTasks();
  dBatch1 = gen.data.batches[0];
  check('D1 前置：p-1004 s-5kg 批次 qty=8/收入 40000（该规格无目录/参考成本，需成本凭证）', dBatch1 && dBatch1.productId === 'p-1004' && dBatch1.qty === 8 && dBatch1.sources.length === 1, JSON.stringify(gen.data.batches.map((b) => [b.batchId, b.qty])));
  await productionApi.startBatch(dBatch1.batchId);
  const c0 = await adminApi.saveBatchCost(dBatch1.batchId, { costYuan: '65.00' });
  check('D1 未填凭证保存成本 → 拒绝 COST_EVIDENCE_REQUIRED，批次无成本无凭证', c0.ok === false && c0.error.code === 'COST_EVIDENCE_REQUIRED' && storedBatch(dBatch1.batchId).costCents === undefined && !storedBatch(dBatch1.batchId).costEvidence);
  const c1 = await adminApi.saveBatchCost(dBatch1.batchId, { costYuan: '65.00', costEvidence: { type: 'purchase-invoice', referenceNo: '' } });
  check('D1 凭证号为空 → 拒绝 COST_EVIDENCE_REQUIRED', c1.ok === false && c1.error.code === 'COST_EVIDENCE_REQUIRED' && /referenceNo/.test(c1.error.message));
  const c2 = await adminApi.saveBatchCost(dBatch1.batchId, { costYuan: '65.00', costEvidence: { type: 'purchase-invoice', referenceNo: 'INV-100', invoiceNo: 'INV-100', issuerName: '五常市金稻米业有限公司', invoiceDate: '2026-12-23', amountCents: 52000, quantity: 8, unit: '件', note: '采购发票', fileName: '采购发票-100.pdf' } });
  check('D1 填入成本 65.00 + 结构化采购发票（INV-100/开票方/日期/金额 520 元/数量 8 件）→ 保存成功，自动核对：字段/金额/数量/日期/票号/开票方均过，但 p-1004 无目录/参考成本且无已核验同行 → SHADOW_UNAVAILABLE → needs_manual → status=pending；成本 6500 分入库', c2.ok === true && storedBatch(dBatch1.batchId).costCents === 6500 && storedBatch(dBatch1.batchId).costEvidence.status === 'pending' && storedBatch(dBatch1.batchId).costEvidence.referenceNo === 'INV-100' && storedBatch(dBatch1.batchId).costEvidence.autoCheck.verdict === 'needs_manual' && storedBatch(dBatch1.batchId).costEvidence.autoCheck.codes.includes('SHADOW_UNAVAILABLE') && storedBatch(dBatch1.batchId).costEvidence.autoCheck.checks.amount.status === 'pass' && storedBatch(dBatch1.batchId).costEvidence.autoCheck.checks.quantity.status === 'pass' && storedBatch(dBatch1.batchId).costEvidence.autoCheck.checks.date.status === 'pass' && storedBatch(dBatch1.batchId).costEvidence.autoCheck.checks.invoiceUnique.status === 'pass' && storedBatch(dBatch1.batchId).costEvidence.autoCheck.checks.issuer.status === 'pass' && c2.data.costLocked === false, JSON.stringify(c2.error || (storedBatch(dBatch1.batchId).costEvidence && storedBatch(dBatch1.batchId).costEvidence.autoCheck)));
  const comp = await productionApi.completeBatch(dBatch1.batchId, { goodQty: 8, defectQty: 0 });
  let snap = comp.ok ? storedBatch(dBatch1.batchId).economicsSnapshot : null;
  check('D1 待核验时完工：锁定快照 reason=COST_UNVERIFIED/eligible=false/costTrusted=false/subsidy=0/net=null/annualIndex=0（未核验不补、不占额度）', comp.ok && snap && snap.reason === 'COST_UNVERIFIED' && snap.eligible === false && snap.costTrusted === false && snap.subsidyCents === 0 && snap.netProfitCents === null && snap.annualIndex === 0 && snap.uncoveredLossCents === 0);
  check('D1 快照记录当时证据状态/编号：costEvidenceStatus=pending/costEvidenceRefNo=INV-100/reportedCostCents=6500/costSource=unverified/unitCostCents=null', snap && snap.costEvidenceStatus === 'pending' && snap.costEvidenceRefNo === 'INV-100' && snap.reportedCostCents === 6500 && snap.costSource === 'unverified' && snap.unitCostCents === null && snap.costEvidenceType === 'purchase-invoice');
  check('D1 快照含 R2 校准基线/封顶/标记（仅平台字段）：p-1004 s-5kg 原始 200000 kg/日 ÷ 5kg/件 = 校准基线 40000 件；qty 8 比值 0.0002 → suspicious；belowIndustryBaseline=true、lowBatchLevel=suspicious、flags=[LOW_BATCH_SUSPECT]、capCents=6000', snap && snap.baselineCalibrated === true && snap.batchBaselineQty === 40000 && snap.industryMedianBatchQty === 200000 && /kg/.test(snap.industryMedianUnit) && snap.baselineConversionFactor === 5 && snap.baselineConfidence === 'high' && snap.lowBatchRatio === 0.0002 && snap.lowBatchLevel === 'suspicious' && snap.belowIndustryBaseline === true && snap.flags.includes('LOW_BATCH_SUSPECT') && snap.capCents === 6000 && snap.lowBatch === true);
  const ovPending = await productionApi.getOverview();
  check('D1 待核验期间商家概览：usedQuota=0/remaining=13/totalSubsidy=0/costUntrustedCount=1；批次 economics 标 COST_UNVERIFIED（供应商可见无平台字段）', ovPending.ok && ovPending.data.economics.usedQuota === 0 && ovPending.data.economics.remainingQuota === 13 && ovPending.data.economics.totalSubsidyCents === 0 && ovPending.data.economics.costUntrustedCount === 1 && ovPending.data.batches[0].economics.reason === 'COST_UNVERIFIED' && !/belowIndustryBaseline|batchBaselineQty|LOW_BATCH_SUSPECT|flags|capCents|shadowCostCents|postCompletionEdits/.test(JSON.stringify(ovPending.data.batches[0].economics)), JSON.stringify(ovPending.data && ovPending.data.economics));
  // 平台队列权限
  const qFactory = await auditMod.getCostSupervisionQueue();
  check('D1 已登录生产经理但不带平台 actor 调用监督队列 → FORBIDDEN（商家不可读）', qFactory.ok === false && qFactory.error.code === 'FORBIDDEN');
  const qShopperActor = await auditMod.getCostSupervisionQueue({ role: 'shopper' });
  check('D1 actor {role:"shopper"} → FORBIDDEN', qShopperActor.ok === false && qShopperActor.error.code === 'FORBIDDEN');
  const q = await auditMod.getCostSupervisionQueue(PLATFORM);
  check('D1 平台 actor {role:"platform"} 可读队列：demo=true/permission=platform-demo/actor=u-platform-admin', q.ok === true && q.data.demo === true && q.data.permission === 'platform-demo' && q.data.actor.role === 'platform' && q.data.policy.version === smVersion());
  const pendingItem = q.ok ? q.data.evidenceQueue.pending.find((i) => i.batchId === dBatch1.batchId) : null;
  check('D1 队列待核验含本批：reportedCostCents=6500/采购发票 INV-100/结构化字段（发票号/开票方/日期/金额 52000/数量 8 件）/autoCheck=needs_manual+[SHADOW_UNAVAILABLE] 且 checks 明细可见/canVerify=true', pendingItem && pendingItem.reportedCostCents === 6500 && pendingItem.evidence.type === 'purchase-invoice' && pendingItem.evidence.referenceNo === 'INV-100' && pendingItem.evidence.invoiceNo === 'INV-100' && pendingItem.evidence.issuerName === '五常市金稻米业有限公司' && pendingItem.evidence.invoiceDateText === '2026-12-23' && pendingItem.evidence.amountCents === 52000 && pendingItem.evidence.quantity === 8 && pendingItem.evidence.unit === '件' && pendingItem.evidence.note === '采购发票' && pendingItem.evidence.fileName === '采购发票-100.pdf' && pendingItem.evidence.autoCheck && pendingItem.evidence.autoCheck.verdict === 'needs_manual' && pendingItem.evidence.autoCheck.codes.includes('SHADOW_UNAVAILABLE') && pendingItem.evidence.autoCheck.checks.amount.status === 'pass' && pendingItem.canVerify === true && pendingItem.evidence.status === 'pending', JSON.stringify(pendingItem && pendingItem.evidence && pendingItem.evidence.autoCheck));
  check('D1 队列待核验快照摘要：reason=COST_UNVERIFIED/subsidy=0/economics.eligible=false；summary.pendingEvidenceCount=1', pendingItem && pendingItem.snapshot.reason === 'COST_UNVERIFIED' && pendingItem.snapshot.subsidyCents === 0 && pendingItem.economics.eligible === false && q.data.summary.pendingEvidenceCount === 1 && q.data.summary.usedQuota === 0);
  const badVerify = await auditMod.verifyBatchCostEvidence(dBatch1.batchId, { approve: true, note: 'x', actor: { role: 'factory' } });
  check('D1 商家 actor 尝试核验 → FORBIDDEN，凭证仍 pending、快照未补算', badVerify.ok === false && badVerify.error.code === 'FORBIDDEN' && storedBatch(dBatch1.batchId).costEvidence.status === 'pending' && !storedBatch(dBatch1.batchId).economicsSnapshot.supplementedAt);
  const badVerify2 = await auditMod.verifyBatchCostEvidence(dBatch1.batchId, { approve: 'yes', note: 'x', actor: PLATFORM });
  check('D1 approve 非布尔值 → INVALID_PARAMS（严格校验）', badVerify2.ok === false && badVerify2.error.code === 'INVALID_PARAMS');
  const snapBeforeApprove = JSON.stringify(storedBatch(dBatch1.batchId).economicsSnapshot);
  const vr = await auditMod.verifyBatchCostEvidence(dBatch1.batchId, { approve: true, note: '发票与金额一致', actor: PLATFORM });
  d1SnapAfterSupplement = storedBatch(dBatch1.batchId).economicsSnapshot;
  check('D1 平台核验通过：ok/approved=true/actor=u-platform-admin/notice 标明一次性补算', vr.ok === true && vr.data.approved === true && vr.data.actor === 'u-platform-admin' && /一次性补算/.test(vr.data.notice), JSON.stringify(vr.error));
  check('D1 核验通过按快照一次性补算：supplement.toSubsidyCents=6000/fromReason=COST_UNVERIFIED/fromSubsidy=0/annualIndex=1/once=true', vr.ok && vr.data.supplement && vr.data.supplement.toSubsidyCents === 6000 && vr.data.supplement.fromReason === 'COST_UNVERIFIED' && vr.data.supplement.fromSubsidyCents === 0 && vr.data.supplement.annualIndex === 1 && vr.data.supplement.once === true, JSON.stringify(vr.ok && vr.data.supplement));
  check('D1 补算后快照：verified-evidence 6500/var=52000/pre=−18000/subsidy=6000/net=−12000/eligible=true/ELIGIBLE/capped=true/uncovered=12000/supplementedAt>0', d1SnapAfterSupplement && d1SnapAfterSupplement.costSource === 'verified-evidence' && d1SnapAfterSupplement.unitCostCents === 6500 && d1SnapAfterSupplement.costTrusted === true && d1SnapAfterSupplement.variableCostCents === 52000 && d1SnapAfterSupplement.preSubsidyProfitCents === -18000 && d1SnapAfterSupplement.subsidyCents === 6000 && d1SnapAfterSupplement.netProfitCents === -12000 && d1SnapAfterSupplement.eligible === true && d1SnapAfterSupplement.reason === 'ELIGIBLE' && d1SnapAfterSupplement.capped === true && d1SnapAfterSupplement.uncoveredLossCents === 12000 && d1SnapAfterSupplement.annualIndex === 1 && Number(d1SnapAfterSupplement.supplementedAt) > 0);
  check('D1 补算留痕：supplement.kind=verified-cost-once/verifiedUnitCostCents=6500/fromSubsidy 0→6000；原 computedAt 不变（补算时间为 supplementedAt）', d1SnapAfterSupplement.supplement.kind === 'verified-cost-once' && d1SnapAfterSupplement.supplement.verifiedUnitCostCents === 6500 && d1SnapAfterSupplement.supplement.fromSubsidyCents === 0 && d1SnapAfterSupplement.supplement.toSubsidyCents === 6000 && d1SnapAfterSupplement.computedAt === JSON.parse(snapBeforeApprove).computedAt);
  check('D1 凭证字段已落库：status=verified/verifiedBy=u-platform-admin/verifiedAt>0/rejectReason 空', (() => { const ev = storedBatch(dBatch1.batchId).costEvidence; return ev.status === 'verified' && ev.verifiedBy === 'u-platform-admin' && Number(ev.verifiedAt) > 0 && !ev.rejectReason; })());
  const vrAgain = await auditMod.verifyBatchCostEvidence(dBatch1.batchId, { approve: true, note: '重复点击', actor: PLATFORM });
  check('D1 二次核验 → COST_EVIDENCE_ALREADY_DECIDED（不可反复补算）；记录该错误原文', vrAgain.ok === false && vrAgain.error.code === 'COST_EVIDENCE_ALREADY_DECIDED' && /不会重复补算/.test(vrAgain.error.message));
  check('D1 二次核验后快照/补贴不变：supplementedAt 与 subsidy=6000 完全一致', JSON.stringify(storedBatch(dBatch1.batchId).economicsSnapshot) === JSON.stringify(d1SnapAfterSupplement) && storedBatch(dBatch1.batchId).economicsSnapshot.subsidyCents === 6000);
  const ovAfter = await productionApi.getOverview();
  check('D1 核验通过后商家概览：usedQuota=1/totalSubsidy=6000/totalNetProfit=−12000/costUntrustedCount=0/guaranteedBreakEvenCount=0/cappedCount=1', ovAfter.ok && ovAfter.data.economics.usedQuota === 1 && ovAfter.data.economics.totalSubsidyCents === 6000 && ovAfter.data.economics.totalNetProfitCents === -12000 && ovAfter.data.economics.costUntrustedCount === 0 && ovAfter.data.economics.cappedCount === 1 && ovAfter.data.economics.uncoveredLossCents === 12000, JSON.stringify(ovAfter.data && ovAfter.data.economics));
  const q2 = await auditMod.getCostSupervisionQueue(PLATFORM);
  check('D1 核验后队列：pending=0/verified=1，已核验项含快照摘要 supplementedAt 与 subsidy=6000；审计流水含 evidence-verified', q2.ok && q2.data.summary.pendingEvidenceCount === 0 && q2.data.summary.verifiedEvidenceCount === 1 && q2.data.evidenceQueue.verified.some((i) => i.batchId === dBatch1.batchId && i.snapshot && i.snapshot.supplementedAt && i.snapshot.subsidyCents === 6000) && q2.data.auditLog.some((e) => e.kind === 'evidence-verified' && e.batchId === dBatch1.batchId && e.actor === 'u-platform-admin' && e.supplement && e.supplement.toSubsidyCents === 6000));
  // D2：pending → 完工 → 平台驳回 → 不补并标原因
  const saleBatches = JSON.parse(localStorage.getItem('sxg:sale:batches') || '[]');
  const noRefTarget = saleBatches.find((sb) => !(Number(sb.costCents) > 0) && !(sb.productId === 'p-1004' && sb.specId === 's-5kg') && sb.productId && sb.specId);
  await buyerOrder(BUYER_A, [{ productId: noRefTarget.productId, specId: noRefTarget.specId, qty: 4, unitPriceCents: 1500 }], AT0 + DAY);
  await asFactory(); await productionApi.ingestOrders(); const gen2 = await productionApi.generateTasks();
  dBatch2 = gen2.data.batches.find((b) => b.productId === noRefTarget.productId && b.specId === noRefTarget.specId);
  await productionApi.startBatch(dBatch2.batchId);
  const d2Save = await adminApi.saveBatchCost(dBatch2.batchId, { costYuan: '999.00', costEvidence: { type: 'utility', referenceNo: 'UT-9', issuerName: '国网黑龙江电力有限公司', invoiceDate: '2026-12-23', amountCents: 399600, quantity: 4, unit: '件', note: '虚高报价测试' } });
  const d2Comp = await productionApi.completeBatch(dBatch2.batchId, { goodQty: 4, defectQty: 0 });
  let d2Snap = storedBatch(dBatch2.batchId).economicsSnapshot;
  check('D2 高报成本 999.00（自动核对：金额 3996 元=4×999 一致、数量 4 件一致、日期/票号/开票方通过；该规格无目录/参考成本、无已核验同行/同类成本比 → SHADOW_UNAVAILABLE → needs_manual（无商户过错代码，不记自动失信））→ 待核验 pending 时完工：未核验不补，锁定 COST_UNVERIFIED/subsidy=0', d2Save.ok && d2Comp.ok && d2Save.data.costEvidence.status === 'pending' && d2Save.data.autoCheck.verdict === 'needs_manual' && d2Comp.ok && d2Snap.reason === 'COST_UNVERIFIED' && d2Snap.subsidyCents === 0 && d2Snap.costTrusted === false && d2Snap.annualIndex === 0 && d2Snap.costEvidenceRefNo === 'UT-9' && storedBatch(dBatch2.batchId).costEvidence.status === 'pending', JSON.stringify(d2Save.error || (d2Save.data && d2Save.data.autoCheck)));
  const d2Reject = await auditMod.verifyBatchCostEvidence(dBatch2.batchId, { approve: false, note: '单据与报工记录不符', actor: PLATFORM });
  d2Snap = storedBatch(dBatch2.batchId).economicsSnapshot;
  check('D2 平台驳回：ok/approved=false/supplement=null/subsidyCents=0/reason=COST_UNVERIFIED；notice 标明不发放保底', d2Reject.ok === true && d2Reject.data.approved === false && d2Reject.data.supplement === null && d2Reject.data.subsidyCents === 0 && d2Reject.data.notice.includes('不发放保底'), JSON.stringify(d2Reject.error || (d2Reject.data && d2Reject.data.notice)));
  check('R3 人工驳回记失信：risk.annualStrikeCount=1 / 同一凭证尝试（自动核对失败+人工驳回）只计 1 次 / 未达 2 次暂不限制；审计含 cost-risk-strike', d2Reject.ok && d2Reject.data.risk && d2Reject.data.risk.annualStrikeCount === 1 && d2Reject.data.risk.restricted === false && auditMod.readCostRiskState().merchants['u-13700137000'].records.filter((r) => r.batchId === dBatch2.batchId).length === 1 && JSON.parse(localStorage.getItem('sxg:factory:costAudit') || '[]').some((e) => e.kind === 'cost-risk-strike' && e.batchId === dBatch2.batchId));
  check('D2 驳回后凭证：status=rejected/rejectReason=单据与报工记录不符/verifiedBy=u-platform-admin；快照未补算（无 supplementedAt、subsidy 仍 0、reason 仍 COST_UNVERIFIED）', (() => { const ev = storedBatch(dBatch2.batchId).costEvidence; return ev.status === 'rejected' && ev.rejectReason === '单据与报工记录不符' && ev.verifiedBy === 'u-platform-admin' && Number(ev.verifiedAt) > 0 && !d2Snap.supplementedAt && d2Snap.subsidyCents === 0 && d2Snap.reason === 'COST_UNVERIFIED'; })());
  const d2Again = await auditMod.verifyBatchCostEvidence(dBatch2.batchId, { approve: true, note: '想翻案', actor: PLATFORM });
  check('D2 驳回后不可再改判通过（COST_EVIDENCE_ALREADY_DECIDED），补贴仍 0、无补算', d2Again.ok === false && d2Again.error.code === 'COST_EVIDENCE_ALREADY_DECIDED' && storedBatch(dBatch2.batchId).economicsSnapshot.subsidyCents === 0 && !storedBatch(dBatch2.batchId).economicsSnapshot.supplementedAt);
  const q3 = await auditMod.getCostSupervisionQueue(PLATFORM);
  const s2 = q3.ok ? q3.data.settlements.find((x) => x.batchId === dBatch2.batchId) : null;
  const rejItem = q3.ok ? q3.data.evidenceQueue.rejected.find((i) => i.batchId === dBatch2.batchId) : null;
  check('D2 队列：已驳回列表含本批（reason 原因/status=rejected/currentEvidenceStatus=rejected）；结算一览派生 reason=COST_REJECTED、subsidy=0、eligible=false', rejItem && rejItem.evidence.rejectReason === '单据与报工记录不符' && s2 && s2.reason === 'COST_REJECTED' && s2.subsidyCents === 0 && s2.eligible === false && s2.currentEvidenceStatus === 'rejected' && s2.currentEvidenceRefNo === 'UT-9' && s2.reasonLabel.includes('驳回'));
  const ovReject = await productionApi.getOverview();
  const d2View = ovReject.ok ? ovReject.data.batches.find((b) => b.batchId === dBatch2.batchId) : null;
  check('D2 商家概览：本批 economics.reason=COST_REJECTED/subsidy=0/costTrusted=false/net=null（商家可见驳回原因，但不占额度）；usedQuota 仍 1/totalSubsidy 仍 6000', ovReject.ok && d2View && d2View.economics.reason === 'COST_REJECTED' && d2View.economics.subsidyCents === 0 && d2View.economics.costTrusted === false && d2View.economics.netProfitCents === null && ovReject.data.economics.usedQuota === 1 && ovReject.data.economics.totalSubsidyCents === 6000 && ovReject.data.economics.costUntrustedCount === 1);

  // D3：pending + 参考成本兜底 → 完工已按可信参考成本锁定；核验通过只改凭证状态，不补算不改快照
  await buyerOrder(BUYER_A, [{ productId: 'p-1002', specId: 's-4box', qty: 2, unitPriceCents: 1000 }], AT0 + 2 * DAY);
  await asFactory(); await productionApi.ingestOrders(); const gen3 = await productionApi.generateTasks();
  dBatch3 = gen3.data.batches[0];
  await productionApi.startBatch(dBatch3.batchId);
  const d3Save = await adminApi.saveBatchCost(dBatch3.batchId, { costYuan: '28.00', costEvidence: { type: 'production-record', referenceNo: 'WO-300', issuerName: '云南蓝莓种植合作社', invoiceDate: '2026-12-22', amountCents: 5600, quantity: 2, unit: '桶', note: '报工单（单位桶待人工核对）' } });
  const d3Comp = await productionApi.completeBatch(dBatch3.batchId, { goodQty: 2, defectQty: 0 });
  const d3SnapBefore = JSON.stringify(storedBatch(dBatch3.batchId).economicsSnapshot);
  const d3Snap = storedBatch(dBatch3.batchId).economicsSnapshot;
  check('v3 D3 待核验不补：自报 28.00 凭证数量单位「桶」与该商品规格无可证换算 → needs_manual(UNIT_UNCONVERTIBLE，非商户过错不记失信) → pending；完工时快照 COST_UNVERIFIED、补贴暂 0（不采用自报、也不再以参考成本 2790 兜底补；仅 displayCostSource=reference/displayUnitCostCents=2790 作平台展示指标）', d3Save.ok && d3Save.data.costEvidence.status === 'pending' && d3Save.data.autoCheck.codes.includes('EVIDENCE_UNIT_UNCONVERTIBLE') && d3Save.data.autoCheck.strikeWorthy === false && d3Comp.ok && d3Snap.costSource === 'unverified' && d3Snap.costTrusted === false && d3Snap.unitCostCents === null && d3Snap.preSubsidyProfitCents === null && d3Snap.subsidyCents === 0 && d3Snap.reportedCostCents === 2800 && d3Snap.costEvidenceStatus === 'pending' && d3Snap.costEvidenceRefNo === 'WO-300' && d3Snap.reason === 'COST_UNVERIFIED' && d3Snap.displayCostSource === 'reference' && d3Snap.displayUnitCostCents === 2790, JSON.stringify(d3Save.error || (d3Snap && [d3Snap.reason, d3Snap.costSource, d3Snap.displayCostSource, d3Snap.displayUnitCostCents])));
  check('v3 D3 完工锁定待核验快照：rev=2000/subsidy=0/eligible=false/reason=COST_UNVERIFIED/annualIndex=0/net=null（不编造净结果、不占额度）；基线字段 uncalibrated/BASELINE_UNCALIBRATED/capCents=12000 已按完工时档位锁定', d3Snap.revenueCents === 2000 && d3Snap.variableCostCents === null && d3Snap.preSubsidyProfitCents === null && d3Snap.subsidyCents === 0 && d3Snap.netProfitCents === null && d3Snap.capped === false && d3Snap.eligible === false && d3Snap.reason === 'COST_UNVERIFIED' && d3Snap.annualIndex === 0 && d3Snap.baselineCalibrated === false && d3Snap.batchBaselineQty === null && d3Snap.lowBatchLevel === 'uncalibrated' && d3Snap.belowIndustryBaseline === false && d3Snap.capCents === 12000 && d3Snap.flags.includes('BASELINE_UNCALIBRATED'), JSON.stringify([d3Snap.annualIndex, d3Snap.subsidyCents, d3Snap.capCents]));
  const d3Verify = await auditMod.verifyBatchCostEvidence(dBatch3.batchId, { approve: true, note: '报工单核对无误', actor: PLATFORM });
  const d3Sup = d3Verify.ok ? d3Verify.data.supplement : null; const d3After = storedBatch(dBatch3.batchId).economicsSnapshot;
  check('v3 D3 平台人工核验通过（pending→verified，用核验通过的批次成本 2800，按完工快照 cap 12000 一次性补算）：supplement 非空/once/verifiedUnitCost=2800/fromReason=COST_UNVERIFIED/toSubsidy=9600/annualIndex=2；补算后快照 verified-evidence/var=5600/pre=−9600/net=0/eligible/verified', d3Verify.ok === true && d3Sup && d3Sup.once === true && d3Sup.verifiedUnitCostCents === 2800 && d3Sup.fromReason === 'COST_UNVERIFIED' && d3Sup.toSubsidyCents === 9600 && d3Sup.annualIndex === 2 && d3After.costSource === 'verified-evidence' && d3After.unitCostCents === 2800 && d3After.variableCostCents === 5600 && d3After.preSubsidyProfitCents === -9600 && d3After.subsidyCents === 9600 && d3After.netProfitCents === 0 && d3After.eligible === true && d3After.annualIndex === 2 && d3After.costEvidenceStatus === 'verified' && Boolean(d3After.supplementedAt) && d3After.reason === 'ELIGIBLE' && d3Verify.data.subsidyCents === 9600, JSON.stringify(d3Verify.error || (d3After && [d3After.costSource, d3After.unitCostCents, d3After.subsidyCents, d3After.annualIndex])));
  const d3Again = await auditMod.verifyBatchCostEvidence(dBatch3.batchId, { approve: true, note: '重复核验应幂等', actor: PLATFORM });
  check('v3 D3 重复核验幂等：凭证已 verified → COST_EVIDENCE_ALREADY_DECIDED；快照（含补贴 9600/supplementedAt）逐字节不变，不会二次补算', d3Again.ok === false && d3Again.error.code === 'COST_EVIDENCE_ALREADY_DECIDED' && JSON.stringify(storedBatch(dBatch3.batchId).economicsSnapshot) === JSON.stringify(d3After));

  // D4：未完工前先核验通过 → 完工直接采用已核验证据成本（不再补算），占年度第 3 个名额
  await buyerOrder(BUYER_A, [{ productId: 'p-1004', specId: 's-5kg', qty: 6, unitPriceCents: 5000 }], AT0 + 3 * DAY);
  await asFactory(); await productionApi.ingestOrders(); const gen4 = await productionApi.generateTasks();
  dBatch4 = gen4.data.batches[0];
  await productionApi.startBatch(dBatch4.batchId);
  const d4Save = await adminApi.saveBatchCost(dBatch4.batchId, { costYuan: '60.00', costEvidence: { type: 'third-party-audit', referenceNo: 'AUD-400', invoiceNo: 'AUD-400', issuerName: '天职国际会计师事务所', invoiceDate: '2026-12-23', amountCents: 36000, quantity: 6, unit: '件', note: '第三方审计报告' } });
  const d4Verify = await auditMod.verifyBatchCostEvidence(dBatch4.batchId, { approve: true, note: '审计报告通过', actor: PLATFORM });
  check('D4 自动核对全部通过：金额 360 元=6×60、数量 6 件一致、日期/票号唯一/开票方非商户；自报 6000 vs 可信估算 6500（同商品已核验成本/类目比）ratio 0.923 正常 → auto_passed（status=auto_passed 即按可信证据）；平台人工确认通过 → verified，不触发补算（supplement=null），仍 running 无快照', d4Save.ok && d4Save.data.costEvidence.status === 'auto_passed' && d4Save.data.autoCheck.verdict === 'auto_passed' && d4Save.data.autoCheck.codes.length === 0 && storedBatch(dBatch4.batchId).costEvidence.autoCheck.checks.costDeviation.status === 'pass' && d4Verify.ok && d4Verify.data.supplement === null && d4Verify.data.batchStatus === 'running' && !storedBatch(dBatch4.batchId).economicsSnapshot && storedBatch(dBatch4.batchId).costEvidence.status === 'verified', JSON.stringify(d4Save.error || (d4Save.data && d4Save.data.autoCheck)));
  const d4Comp = await productionApi.completeBatch(dBatch4.batchId, { goodQty: 6, defectQty: 0 });
  const d4Snap = storedBatch(dBatch4.batchId).economicsSnapshot;
  check('D4 完工直接采用已核验证据成本 6000：costSource=verified-evidence/costEvidenceStatus=verified/unitCost=6000/rev=30000/var=36000/pre=−12000', d4Comp.ok && d4Snap.costSource === 'verified-evidence' && d4Snap.costEvidenceStatus === 'verified' && d4Snap.costEvidenceRefNo === 'AUD-400' && d4Snap.unitCostCents === 6000 && d4Snap.revenueCents === 30000 && d4Snap.variableCostCents === 36000 && d4Snap.preSubsidyProfitCents === -12000, JSON.stringify(d4Snap && [d4Snap.costSource, d4Snap.unitCostCents, d4Snap.preSubsidyProfitCents]));
  check('D4 直接按已核验成本结算：subsidy=6000/net=−6000/capped=true/eligible=true/annualIndex=3（排在 D1、D3 之后）/无 supplement 标记', d4Snap.subsidyCents === 6000 && d4Snap.netProfitCents === -6000 && d4Snap.capped === true && d4Snap.eligible === true && d4Snap.annualIndex === 3 && !d4Snap.supplementedAt && d4Snap.snapshotSource === 'completion');
  const ov4 = await productionApi.getOverview();
  check('v3 D1–D4 汇总：done=4/eligible=3/used=3/remaining=10/totalSubsidy=6000(D1)+9600(D3 补算)+6000(D4)=21600/costUntrustedCount=1（D2 驳回）', ov4.ok && ov4.data.economics.doneBatchCount === 4 && ov4.data.economics.eligibleCount === 3 && ov4.data.economics.usedQuota === 3 && ov4.data.economics.remainingQuota === 10 && ov4.data.economics.totalSubsidyCents === 21600 && ov4.data.economics.costUntrustedCount === 1, JSON.stringify(ov4.data && ov4.data.economics));
  check('D1–D4 汇总净结果：totalNetProfit=−12000(D1)+null(D2)+0(D3)−6000(D4)=−18000；uncoveredLoss=18000；cappedCount=2（D1/D4）；guaranteedBreakEvenCount=1（D3）', ov4.ok && ov4.data.economics.totalNetProfitCents === -18000 && ov4.data.economics.totalEligibleNetProfitCents === -18000 && ov4.data.economics.uncoveredLossCents === 18000 && ov4.data.economics.cappedCount === 2 && ov4.data.economics.guaranteedBreakEvenCount === 1, JSON.stringify(ov4.data && ov4.data.economics));

  // —— G（在 D 数据上继续）：完工后改成本只作档案，不改已锁定补贴/净结果 ——
  section('G. 完工后改成本：仅档案更正，不重算已锁定补贴（平台可见 postCompletionEdits）');
  const d1Before = JSON.stringify(storedBatch(dBatch1.batchId).economicsSnapshot);
  const g1 = await adminApi.saveBatchCost(dBatch1.batchId, { costYuan: '68.00', costEvidence: { type: 'third-party-audit', referenceNo: 'AUD-G1', invoiceNo: 'AUD-G1', issuerName: '天职国际会计师事务所', invoiceDate: '2026-12-23', amountCents: 54400, quantity: 8, unit: '件', note: '完工后补充审计成本档案' } });
  let d1Stored = storedBatch(dBatch1.batchId);
  check('D1 完工后把成本 65.00→68.00（带结构化第三方审计凭证）：保存成功；自报 68.00 vs 可信估算 62.50（ratio 1.088 正常）→ 自动核对全部通过 auto_passed（平台仍可复核）；costLocked=true、notice=已完工成本锁定，仅档案更正，不重算已锁定补贴', g1.ok === true && d1Stored.costCents === 6800 && d1Stored.costEvidence.status === 'auto_passed' && d1Stored.costEvidence.autoCheck.verdict === 'auto_passed' && d1Stored.costEvidence.referenceNo === 'AUD-G1' && g1.data.costLocked === true && g1.data.costLockNotice === '已完工成本锁定，仅档案更正，不重算已锁定补贴', JSON.stringify(g1.error || (g1.data && g1.data.autoCheck)));
  check('已锁定快照逐字节不变：仍 unitCost=6500/var=52000/pre=−18000/subsidy=6000/net=−12000；补贴没有因自报成本变高而增加', JSON.stringify(d1Stored.economicsSnapshot) === d1Before && d1Stored.economicsSnapshot.unitCostCents === 6500 && d1Stored.economicsSnapshot.subsidyCents === 6000 && d1Stored.economicsSnapshot.netProfitCents === -12000);
  check('postCompletionEdits 增记 1 条：oldCostCents=6500/newCostCents=6800/deltaCents=300/evidence ref=AUD-G1（autoCheck=auto_passed）/effect=archive-only/subsidyEffect=none/snapshotLockedSubsidyCents=6000', Array.isArray(d1Stored.postCompletionEdits) && d1Stored.postCompletionEdits.length === 1 && d1Stored.postCompletionEdits[0].oldCostCents === 6500 && d1Stored.postCompletionEdits[0].newCostCents === 6800 && d1Stored.postCompletionEdits[0].deltaCents === 300 && d1Stored.postCompletionEdits[0].evidence.referenceNo === 'AUD-G1' && d1Stored.postCompletionEdits[0].evidence.autoCheck && d1Stored.postCompletionEdits[0].evidence.autoCheck.verdict === 'auto_passed' && d1Stored.postCompletionEdits[0].effect === 'archive-only' && d1Stored.postCompletionEdits[0].subsidyEffect === 'none' && d1Stored.postCompletionEdits[0].snapshotLockedSubsidyCents === 6000 && d1Stored.postCompletionEdits[0].notice.includes('不重算已锁定补贴'));
  const gNoEv = await adminApi.saveBatchCost(dBatch1.batchId, { costYuan: '120.00' });
  check('再次完工后改成本 120.00 不带证据 → 拒绝 COST_EVIDENCE_REQUIRED；成本仍 68.00、档案仍 1 条、快照不变', gNoEv.ok === false && gNoEv.error.code === 'COST_EVIDENCE_REQUIRED' && storedBatch(dBatch1.batchId).costCents === 6800 && storedBatch(dBatch1.batchId).postCompletionEdits.length === 1 && JSON.stringify(storedBatch(dBatch1.batchId).economicsSnapshot) === d1Before);
  const gApprove = await auditMod.verifyBatchCostEvidence(dBatch1.batchId, { approve: true, note: '补充凭证核验通过', actor: PLATFORM });
  d1Stored = storedBatch(dBatch1.batchId);
  check('平台对 auto_passed 新凭证人工确认通过：只把新凭证标 verified，不触发补算（supplement=null），快照逐字节不变、补贴仍 6000', gApprove.ok === true && gApprove.data.supplement === null && d1Stored.costEvidence.status === 'verified' && JSON.stringify(d1Stored.economicsSnapshot) === d1Before && d1Stored.economicsSnapshot.subsidyCents === 6000);
  const ovG = await productionApi.getOverview();
  const b1G = ovG.ok ? ovG.data.batches.find((b) => b.batchId === dBatch1.batchId) : null;
  check('商家概览：D1 仍按锁定快照 subsidy=6000/net=−12000/unitCost=6500；总额 totalSubsidy 仍 21600；不泄露 postCompletionEdits 数组', ovG.ok && b1G && b1G.economics.subsidyCents === 6000 && b1G.economics.unitCostCents === 6500 && b1G.economics.netProfitCents === -12000 && ovG.data.economics.totalSubsidyCents === 21600 && !('postCompletionEdits' in b1G) && b1G.postCompletionEditCount === 1);
  const qG = await auditMod.getCostSupervisionQueue(PLATFORM);
  const qgEdit = qG.ok ? qG.data.postCompletionEdits.find((e) => e.batchId === dBatch1.batchId) : null;
  check('平台监督队列 postCompletionEdits：old=6500/new=6800/by=u-13700137000/evidence AUD-G1（当前 verified，autoCheck=auto_passed）/notice 含「不重算已锁定补贴」/snapshotLockedSubsidyCents=6000', qG.ok && qgEdit && qgEdit.oldCostCents === 6500 && qgEdit.newCostCents === 6800 && qgEdit.by === 'u-13700137000' && qgEdit.evidence && qgEdit.evidence.referenceNo === 'AUD-G1' && qgEdit.evidence.autoCheck && qgEdit.evidence.autoCheck.verdict === 'auto_passed' && qgEdit.currentEvidenceStatus === 'verified' && qgEdit.notice.includes('不重算已锁定补贴') && qgEdit.snapshotLockedSubsidyCents === 6000);
  check('平台监督队列 settlement（D1）：lockedSubsidyCents=6000/subsidyCents=6000/supplementedAt>0/postCompletionEditCount=1/costSource=verified-evidence', (() => { const s = qG.ok ? qG.data.settlements.find((x) => x.batchId === dBatch1.batchId) : null; return s && s.lockedSubsidyCents === 6000 && s.subsidyCents === 6000 && s.supplementedAt > 0 && s.postCompletionEditCount === 1 && s.costSource === 'verified-evidence' && s.snapshotPolicyVersion === econ.SMALL_BATCH_POLICY.version; })());

  // —— E（在 D/G 数据上继续）：隐形估算：平台队列可见 + 商家不可见；纯函数另测 ——
  section('E. 隐形实际成本估算：纯函数四情形 + 平台队列可见 / 商家不可见');
  check('阈值常量：overRatio=1.30 / underRatio=0.70 / overBp=3000 / underBp=-3000；标志常量 COST_OVERESTIMATED / COST_UNDERESTIMATED', intel.COST_INTELLIGENCE_THRESHOLDS.overRatio === 1.3 && intel.COST_INTELLIGENCE_THRESHOLDS.underRatio === 0.7 && intel.COST_INTELLIGENCE_THRESHOLDS.overBp === 3000 && intel.COST_INTELLIGENCE_THRESHOLDS.underBp === -3000 && intel.COST_INTELLIGENCE_FLAGS.overestimated === 'COST_OVERESTIMATED' && intel.COST_INTELLIGENCE_FLAGS.underestimated === 'COST_UNDERESTIMATED');
  const noSig = intel.estimateShadowCost({ reportedCostCents: 5000 });
  check('缺信号：shadowCostCents=null/deviationBp=null/ratio=null/suspicious=false/flags=[]（宁缺勿编）', noSig.shadowCostCents === null && noSig.deviationBp === null && noSig.ratio === null && noSig.suspicious === false && noSig.flags.length === 0);
  const normal = intel.estimateShadowCost({ catalogCostCents: 1000, reportedCostCents: 1000 });
  check('正常：目录成本 1000、自报 1000 → shadow=1000/ratio=1/deviationBp=0/suspicious=false/flags=[]', normal.shadowCostCents === 1000 && normal.ratio === 1 && normal.deviationBp === 0 && normal.suspicious === false && normal.flags.length === 0 && normal.signals.catalogCostCents === 1000);
  const over = intel.estimateShadowCost({ catalogCostCents: 1000, reportedCostCents: 1301 });
  check('虚高：自报 1301 / shadow 1000 → ratio=1.301 > 1.30 → suspicion=true/flags=[COST_OVERESTIMATED]/deviationBp=+3010', over.shadowCostCents === 1000 && over.ratio === 1.301 && over.deviationBp === 3010 && over.suspicious === true && over.flags.length === 1 && over.flags[0] === 'COST_OVERESTIMATED');
  const edgeOver = intel.estimateShadowCost({ catalogCostCents: 1000, reportedCostCents: 1300 });
  check('阈值边界：自报恰 1300（=1.30×）不算虚高（严格 >1.30）：deviationBp=3000/suspicious=false', edgeOver.suspicious === false && edgeOver.deviationBp === 3000 && edgeOver.flags.length === 0);
  const under = intel.estimateShadowCost({ catalogCostCents: 1000, reportedCostCents: 699 });
  check('虚低：自报 699 / shadow 1000 → ratio=0.699 < 0.70 → suspicious=true/flags=[COST_UNDERESTIMATED]/deviationBp=−3010', under.shadowCostCents === 1000 && under.ratio === 0.699 && under.deviationBp === -3010 && under.suspicious === true && under.flags[0] === 'COST_UNDERESTIMATED');
  const edgeUnder = intel.estimateShadowCost({ catalogCostCents: 1000, reportedCostCents: 700 });
  check('阈值边界：自报恰 700（=0.70×）不算虚低：deviationBp=−3000/suspicious=false', edgeUnder.suspicious === false && edgeUnder.deviationBp === -3000 && edgeUnder.flags.length === 0);
  const peers = intel.estimateShadowCost({ verifiedPeerCosts: [800, 1000, 1200, 100000], reportedCostCents: 1500 });
  check('同商品已核验成本稳健中位数：peer=[800,1000,1200,100000] → median=1100（离群值不被拉偏）→ shadow=1100；自报 1500 → ratio≈1.3636 虚高', peers.shadowCostCents === 1100 && peers.signals.peerMedianCostCents === 1100 && peers.suspicious === true && peers.flags[0] === 'COST_OVERESTIMATED' && peers.ratio === 1.3636 && peers.deviationBp === 3636);
  const catOnly = intel.estimateShadowCost({ priceCents: 5000, categoryCostRatios: [0.5, 0.6, 0.7], reportedCostCents: 3000 });
  check('类目成本比信号：售价 5000 × 中位成本比 0.6 → 3000；自报 3000 → shadow=3000/ratio=1/suspicious=false', catOnly.shadowCostCents === 3000 && catOnly.signals.categoryRatioMedian === 0.6 && catOnly.signals.categoryDerivedCostCents === 3000 && catOnly.ratio === 1 && catOnly.suspicious === false);
  const multi = intel.estimateShadowCost({ priceCents: 5000, catalogCostCents: 1000, verifiedPeerCosts: [900, 1100], categoryCostRatios: [0.5, 0.6], reportedCostCents: 1350 });
  check('多信号稳健中位数：目录 1000 / 同商品中位 1000 / 类目折算 5000×0.55=2750 → 三信号中位 1000；自报 1350 → 虚高（1.35）', multi.shadowCostCents === 1000 && multi.signals.signalValues.length === 3 && multi.signals.signalValues.join(',') === '1000,1000,2750' && multi.suspicious === true && multi.flags[0] === 'COST_OVERESTIMATED');
  const noReported = intel.estimateShadowCost({ catalogCostCents: 1000 });
  check('有信号但无自报成本：shadow=1000，但不判定可疑（deviationBp=null/suspicious=false/flags=[]）', noReported.shadowCostCents === 1000 && noReported.deviationBp === null && noReported.suspicious === false && noReported.flags.length === 0);
  const dirty = intel.estimateShadowCost({ catalogCostCents: -5, verifiedPeerCosts: [0, null, 'abc', -2], priceCents: 0, categoryCostRatios: [0, -1], reportedCostCents: NaN, product: { id: 'p' } });
  check('非法/非正信号一律忽略：负数/0/NaN/非数字不进中位数；全部非法 → shadow=null', dirty.shadowCostCents === null && dirty.suspicious === false && intel.estimateShadowCost(null).shadowCostCents === null);
  const robust = intel.medianOf([1, 2, 3, 1000]) === 2.5 && intel.medianOf([]) === null && intel.medianOf([5]) === 5;
  check('medianOf：偶数取中间两数均值（[1,2,3,1000]→2.5）/空→null/单值→5', robust);
  // API：平台队列对超价/超低价自报给出估算与偏差；商家接口完全不可见
  await fresh();
  const saleList = JSON.parse(localStorage.getItem('sxg:sale:batches') || '[]');
  const posTargets = saleList.filter((sb) => Number(sb.costCents) > 0 && sb.productId && sb.specId && sb.productId !== 'p-1004' && sb.productId !== 'p-1002' && sb.productId !== 'p-1003');
  const productsList = JSON.parse(localStorage.getItem('sxg:products') || '[]');
  const catOf = (pid) => (productsList.find((p) => p.id === pid) || {}).categoryId || '';
  const plainCats = new Set(['cat-staple', 'cat-fresh']); // D 段已核验批次所在类目（会通过类目成本比信号影响 shadow）
  const plainTargets = posTargets.filter((sb) => !plainCats.has(catOf(sb.productId)));
  const overTarget = plainTargets[0] || posTargets[0];
  const underTarget = plainTargets.find((sb) => sb.productId !== overTarget.productId) || posTargets.find((sb) => sb.productId !== overTarget.productId) || posTargets[1];
  const priceOf = (pid) => (productsList.find((p) => p.id === pid) || {}).priceCents || 2000;
  const overOrder = await buyerOrder(BUYER_A, [{ productId: overTarget.productId, specId: overTarget.specId, qty: 2, unitPriceCents: priceOf(overTarget.productId) }], AT0 + 4 * DAY);
  const underOrder = await buyerOrder(BUYER_A, [{ productId: underTarget.productId, specId: underTarget.specId, qty: 2, unitPriceCents: priceOf(underTarget.productId) }], AT0 + 5 * DAY);
  await asFactory(); await productionApi.ingestOrders(); const genE = await productionApi.generateTasks();
  const eOverBatch = genE.ok ? genE.data.batches.find((b) => b.productId === overTarget.productId && b.specId === overTarget.specId) : null;
  const eUnderBatch = genE.ok ? genE.data.batches.find((b) => b.productId === underTarget.productId && b.specId === underTarget.specId) : null;
  const overReported = Math.round(Number(overTarget.costCents) * 2);
  const underReported = Math.max(1, Math.round(Number(underTarget.costCents) * 0.3));
  const eSaveOver = await adminApi.saveBatchCost(eOverBatch.batchId, { costCents: overReported, costEvidence: { type: 'purchase-invoice', referenceNo: 'OVER-1', invoiceNo: 'OVER-1', issuerName: '某原料供应商有限公司', invoiceDate: '2026-12-23', amountCents: overReported * 2, quantity: 2, unit: '件', note: '高报测试' } });
  const eSaveUnder = await adminApi.saveBatchCost(eUnderBatch.batchId, { costCents: underReported, costEvidence: { type: 'other', referenceNo: 'UNDER-1', issuerName: '某加工服务部', invoiceDate: '2026-12-23', amountCents: underReported * 2, quantity: 2, unit: '件', note: '低报测试' } });
  check('E 前置：两张未完工批次成本凭证已提交（高报 = 参考成本×2；低报 = 参考成本×0.3）；自动核对均因成本偏差 >30% 标可疑（COST_OVERESTIMATED / COST_UNDERESTIMATED）→ needs_manual/pending 并各记 1 次失信；第 2 次触发 30 天自报成本限制', eSaveOver.ok && eSaveUnder.ok && storedBatch(eOverBatch.batchId).costCents === overReported && storedBatch(eUnderBatch.batchId).costCents === underReported && storedBatch(eOverBatch.batchId).costEvidence.status === 'pending' && storedBatch(eOverBatch.batchId).costEvidence.autoCheck.verdict === 'needs_manual' && storedBatch(eOverBatch.batchId).costEvidence.autoCheck.codes.includes('COST_OVERESTIMATED') && storedBatch(eUnderBatch.batchId).costEvidence.status === 'pending' && storedBatch(eUnderBatch.batchId).costEvidence.autoCheck.codes.includes('COST_UNDERESTIMATED') && eSaveUnder.data.costRisk && eSaveUnder.data.costRisk.restricted === true && eSaveUnder.data.costRisk.annualStrikeCount === 2 && eSaveUnder.data.costRisk.triggeredRestriction === true, JSON.stringify([eSaveOver.error, eSaveUnder.error, eSaveOver.data && eSaveOver.data.autoCheck, eSaveUnder.data && eSaveUnder.data.autoCheck, eSaveUnder.data && eSaveUnder.data.costRisk]));
  const qE = await auditMod.getCostSupervisionQueue(PLATFORM);
  const susOver = qE.ok ? qE.data.suspiciousCosts.find((s) => s.batchId === eOverBatch.batchId) : null;
  const susUnder = qE.ok ? qE.data.suspiciousCosts.find((s) => s.batchId === eUnderBatch.batchId) : null;
  check('E 平台队列（虚高）：自报=参考×2 → shadowCostCents=参考成本、deviationBp=10000、flags=[COST_OVERESTIMATED]、suspicious=true、evidenceStatus=pending', susOver && susOver.shadowCostCents === Number(overTarget.costCents) && susOver.reportedCostCents === overReported && susOver.deviationBp === 10000 && susOver.flags.includes('COST_OVERESTIMATED') && susOver.suspicious === true && susOver.evidenceStatus === 'pending' && susOver.evidenceRefNo === 'OVER-1', JSON.stringify(susOver && [susOver.shadowCostCents, susOver.reportedCostCents, susOver.deviationBp, susOver.flags]));
  check('E 平台队列（虚低）：自报=参考×0.3 → shadowCostCents=参考成本、deviationBp≈−7000、flags=[COST_UNDERESTIMATED]、suspicious=true', susUnder && susUnder.shadowCostCents === Number(underTarget.costCents) && susUnder.reportedCostCents === underReported && susUnder.deviationBp === Math.round((underReported / Number(underTarget.costCents) - 1) * 10000) && susUnder.deviationBp < -3000 && susUnder.flags.includes('COST_UNDERESTIMATED') && susUnder.suspicious === true, JSON.stringify(susUnder && [susUnder.shadowCostCents, susUnder.reportedCostCents, susUnder.deviationBp, susUnder.flags]));
  check('E 平台队列 summary：overestimatedCount≥1/underestimatedCount≥1/suspiciousCostCount≥2；阈值与标志文案随队列下发', qE.ok && qE.data.summary.overestimatedCount >= 1 && qE.data.summary.underestimatedCount >= 1 && qE.data.summary.suspiciousCostCount >= 2 && qE.data.shadowThresholds.overRatio === 1.3 && qE.data.shadowThresholds.flags.COST_OVERESTIMATED.includes('虚高'));
  check('E 队列同时含成本凭证待核验项（OVER-1/UNDER-1）且 not verified', qE.ok && qE.data.evidenceQueue.pending.some((i) => i.batchId === eOverBatch.batchId) && qE.data.evidenceQueue.pending.some((i) => i.batchId === eUnderBatch.batchId));
  const ovE = await productionApi.getOverview();
  const genMerchant = await adminApi.listProductsForAdmin();
  const merchantDump = JSON.stringify([ovE.ok && ovE.data, genMerchant.ok && genMerchant.data]);
  check('E 商家接口不可见：getOverview + listProductsForAdmin 的 JSON 不含 shadowCostCents/deviationBp/COST_OVERESTIMATED/COST_UNDERESTIMATED/suspiciousCosts/flags/estimates', !/shadowCostCents|deviationBp|COST_OVERESTIMATED|COST_UNDERESTIMATED|suspiciousCosts|"flags"|costIntelligence|估算|可疑|基线/.test(merchantDump));
  const qMerchantShape = ovE.ok ? ovE.data.batches.find((b) => b.batchId === eOverBatch.batchId) : null;
  check('E 商家批次视图：可显示证据状态（待核验）与成本，但不返回估算/平台字段', qMerchantShape && qMerchantShape.costEvidence && qMerchantShape.costEvidence.status === 'pending' && qMerchantShape.costCents === overReported && qMerchantShape.economics.reason === 'NOT_DONE' && !('shadowCostCents' in qMerchantShape.economics) && !('flags' in qMerchantShape.economics) && !('belowIndustryBaseline' in qMerchantShape.economics) && !('deviationBp' in qMerchantShape.economics));
}

function smVersion() { return econ.SMALL_BATCH_POLICY.version; }

/* ============================================================ F. 退款订单行过滤 ============================================================ */
section('F. 退款/取消订单行：不进新任务/批次、旧批来源清理、未完工清空取消');
{
  await fresh();
  // 四张订单：A 取消 / B 整单退款 / C 主状态仍 paid 但售后单已退款 / D 售后被拒（有效）
  const oA = await buyerOrder(BUYER_A, [{ productId: 'p-1002', specId: 's-4box', qty: 1, unitPriceCents: 1000 }], AT0);
  const oB = await buyerOrder(BUYER_A, [{ productId: 'p-1003', specId: 's-500g', qty: 1, unitPriceCents: 1000 }], AT0 + DAY);
  const oC = await buyerOrder(BUYER_A, [{ productId: 'p-1007', specId: 's-12', qty: 1, unitPriceCents: 1000 }], AT0 + 2 * DAY);
  const oD = await buyerOrder(BUYER_A, [{ productId: 'p-1010', specId: 's-24', qty: 1, unitPriceCents: 1000 }], AT0 + 3 * DAY);
  markCanceled(U_A, oA.id);
  markRefunded(U_A, oB.id);
  markAfterSaleRefunded(U_A, oC.id);
  mutateOrder(U_A, oD.id, (o) => ({ ...o, status: 'done', afterSales: [{ id: 'AS-REJ', type: 'return-refund', status: 'rejected', refundedAt: 0, amountCents: 1000 }] }));
  const readOrder = (userId, orderId) => JSON.parse(localStorage.getItem('sxg:orders:' + userId) || '[]').find((o) => o.id === orderId);
  const sA = productionMod.refundStateOfOrder(readOrder(U_A, oA.id)); const sB = productionMod.refundStateOfOrder(readOrder(U_A, oB.id)); const sC = productionMod.refundStateOfOrder(readOrder(U_A, oC.id)); const sD = productionMod.refundStateOfOrder(readOrder(U_A, oD.id));
  check('F 前置：四张订单中 A=canceled（excluded/canceled）、B=status refunded（excluded/refunded）、C=paid+afterSales[refunded]（excluded/refunded）、D=done+afterSales[rejected]（有效）', sA.excluded && sA.canceled && sB.excluded && sB.refunded && sC.excluded && sC.refunded && !sD.excluded && !sD.refunded, JSON.stringify([sA.excluded, sB.excluded, sC.excluded, sD.excluded]));
  await asFactory();
  const ing = await productionApi.ingestOrders();
  check('ingestOrders 跳过退款/取消行：只接收 D 的 1 条订单行（A/B/C 均不进入生产）', ing.ok && ing.data.added === 1 && ing.data.lines.length === 1 && ing.data.lines[0].productId === 'p-1010' && ing.data.createdTasks === 1, JSON.stringify(ing.error || (ing.data && ing.data.added)));
  check('生成的 pooled 任务只属于 D（orderId=' + oD.id + '），A/B/C 订单号不在任务/行表中', readTasks().length === 1 && readTasks()[0].orderId === oD.id && readLines().length === 1 && !readLines().some((l) => [oA.id, oB.id, oC.id].includes(l.orderId)));
  check('去重索引不记录被跳过的退款订单（不占索引）', readIngested().length === 1 && readIngested()[0].startsWith(U_A + '|' + oD.id + '|'));
  const gen = await productionApi.generateTasks();
  const fBatch = gen.ok ? gen.data.batches[0] : null;
  check('generate 批次只含有效订单 D：qty=1/sources=1/rev 待完工验证（不含任何退款行）', gen.ok && gen.data.batches.length === 1 && fBatch && fBatch.qty === 1 && fBatch.sources.length === 1 && fBatch.sources[0].orderId === oD.id && fBatch.productId === 'p-1010');
  await productionApi.startBatch(fBatch.batchId);
  const compF = await productionApi.completeBatch(fBatch.batchId, { goodQty: 1, defectQty: 0 });
  const snapF = compF.ok ? storedBatch(fBatch.batchId).economicsSnapshot : null;
  check('完工快照收入只来自有效订单 D（1000 分，非 0/不误判 NO_REVENUE；该规格无参考成本 → COST_EVIDENCE_REQUIRED（v3 无凭证不补）而非无收入）：sourceBreakdown 仅 1 条 orderKey=u|' + oD.id, snapF && snapF.revenueCents === 1000 && snapF.sourceBreakdown.length === 1 && snapF.sourceBreakdown[0].orderKey === U_A + '|' + oD.id && snapF.reason !== 'NO_REVENUE' && snapF.reason === 'COST_EVIDENCE_REQUIRED' && snapF.costMissing === true, JSON.stringify(snapF && [snapF.revenueCents, snapF.reason, snapF.sourceBreakdown]));
  // 再验证：已退款 C 的订单不会在下次 ingest 复活
  const ing2 = await productionApi.ingestOrders();
  check('退款订单 C 不会被后续 ingest 重新接收（仍 added=0）', ing2.ok && ing2.data.added === 0 && readTasks().length === 1);
}
{
  // F2：旧批来源清理：未完工批次裁剪来源/重算数量；pooled 任务裁剪/取消；全退款批次自动取消
  await fresh();
  const r1 = await buyerOrder(BUYER_A, [{ productId: 'p-1002', specId: 's-4box', qty: 3, unitPriceCents: 1000 }], AT0);
  const r2 = await buyerOrder(BUYER_A, [{ productId: 'p-1002', specId: 's-4box', qty: 2, unitPriceCents: 1000 }], AT0 + DAY);
  await asFactory(); await productionApi.ingestOrders(); const gen = await productionApi.generateTasks();
  const gBatch = gen.ok ? gen.data.batches.find((b) => b.productId === 'p-1002') : null;
  check('F2 前置：两张有效订单合并为批次 qty=5/sources=2', gBatch && gBatch.qty === 5 && gBatch.sources.length === 2);
  markRefunded(U_A, r1.id);
  await productionApi.generateTasks(); // 清理入口之一：generateTasks 聚合前清理
  let storedG = storedBatch(gBatch.batchId);
  check('旧 queued 批来源订单 r1 退款后：generateTasks 清理 → 来源裁剪为 1 条（仅 r2）、qty 重算 5→2、refundPrunedAt 记录', storedG && storedG.status === 'queued' && storedG.sources.length === 1 && storedG.sources[0].orderId === r2.id && storedG.qty === 2 && Number(storedG.refundPrunedAt) > 0 && storedG.qty === storedG.sources.reduce((s, x) => s + x.qty, 0), JSON.stringify(storedG && [storedG.sources, storedG.qty]));
  // pooled 任务：r3 接收后未生成就退款
  const r3 = await buyerOrder(BUYER_A, [{ productId: 'p-1003', specId: 's-500g', qty: 4, unitPriceCents: 1000 }], AT0 + 2 * DAY);
  await asFactory(); const ing3 = await productionApi.ingestOrders();
  const taskR3 = readTasks().find((t) => t.orderId === r3.id);
  check('F2 前置：r3 已接收为 pooled 任务（qtyTotal=4）且行表存在其订单行', ing3.ok && ing3.data.added === 1 && taskR3 && taskR3.status === 'pooled' && taskR3.qtyTotal === 4 && readLines().some((l) => l.orderId === r3.id));
  markRefunded(U_A, r3.id);
  const ing3b = await productionApi.ingestOrders();
  const taskR3After = readTasks().find((t) => t.taskId === taskR3.taskId);
  check('pooled 任务来源订单 r3 退款后：ingest 清理 → 任务取消（status=canceled/items=[]/qtyTotal=0/cancelReason=REFUNDED_OR_CANCELED）', ing3b.ok && ing3b.data.added === 0 && taskR3After && taskR3After.status === 'canceled' && taskR3After.items.length === 0 && taskR3After.qtyTotal === 0 && taskR3After.cancelReason === 'REFUNDED_OR_CANCELED');
  check('r3 的订单行被移出生产流水（readLines 无 r3 行），且不会被重新接收', !readLines().some((l) => l.orderId === r3.id) && readIngested().some((k) => k.startsWith(U_A + '|' + r3.id + '|')));
  const genAfterR3 = await productionApi.generateTasks();
  check('被取消的 r3 任务不参与聚合：generateTasks 不产生含 r3 的批次（batches=[] / nothingToGenerate）', genAfterR3.ok && genAfterR3.data.batches.length === 0);
  // 全部来源退款 → 批次取消，不能完工
  const r4 = await buyerOrder(BUYER_A, [{ productId: 'p-1004', specId: 's-5kg', qty: 2, unitPriceCents: 5000 }], AT0 + 3 * DAY);
  await asFactory(); await productionApi.ingestOrders(); const gen4 = await productionApi.generateTasks();
  const b4 = gen4.ok ? gen4.data.batches.find((b) => b.productId === 'p-1004') : null;
  await productionApi.startBatch(b4.batchId);
  markRefunded(U_A, r4.id);
  const ov4 = await productionApi.getOverview();
  const b4After = storedBatch(b4.batchId);
  check('running 批次的全部来源 r4 退款后：getOverview 清理 → 批次自动取消（status=canceled/qty=0/sources=[]/cancelReason=REFUNDED_OR_CANCELED），不再出现在生产中', ov4.ok && b4After.status === 'canceled' && b4After.qty === 0 && b4After.sources.length === 0 && b4After.cancelReason === 'REFUNDED_OR_CANCELED' && b4After.refundPrunedAt === undefined);
  const comp4 = await productionApi.completeBatch(b4.batchId, { goodQty: 2, defectQty: 0 });
  check('已因退款自动取消的批次调用 completeBatch → 拒绝 BATCH_REFUNDED_CANCELED（不能完工入库/拿补贴）', comp4.ok === false && comp4.error.code === 'BATCH_REFUNDED_CANCELED');
  // 部分退款后仍可正常完工：gBatch 剩余 r2 qty=2
  await productionApi.startBatch(gBatch.batchId);
  const compG = await productionApi.completeBatch(gBatch.batchId, { goodQty: 2, defectQty: 0 });
  const snapG = compG.ok ? storedBatch(gBatch.batchId).economicsSnapshot : null;
  check('部分退款后批次按裁剪后的 qty=2 完工：快照 rev=2000（仅 r2）/qty=2/sourceBreakdown 1 条 orderKey=u|' + r2.id + '/reason=COST_EVIDENCE_REQUIRED（无凭证不补，收入仍按退款后 2000 计）', compG.ok && snapG && snapG.qty === 2 && snapG.revenueCents === 2000 && snapG.sourceBreakdown.length === 1 && snapG.sourceBreakdown[0].orderKey === U_A + '|' + r2.id && snapG.reason === 'COST_EVIDENCE_REQUIRED', JSON.stringify(compG.error || (snapG && [snapG.qty, snapG.revenueCents, snapG.reason, snapG.sourceBreakdown])));
}
{
  // F3：已完工批次快照后发生退款 → economics 剔除退款收入/数量，补贴不高于原锁定额、不因退款增加
  await fresh();
  const m1 = await buyerOrder(BUYER_A, [{ productId: 'p-1002', specId: 's-4box', qty: 2, unitPriceCents: 1000 }], AT0);
  const m2 = await buyerOrder(BUYER_A, [{ productId: 'p-1002', specId: 's-4box', qty: 3, unitPriceCents: 1000 }], AT0 + DAY);
  await asFactory(); await productionApi.ingestOrders(); const gen = await productionApi.generateTasks();
  const b = gen.data.batches.find((x) => x.productId === 'p-1002');
  await productionApi.startBatch(b.batchId);
  const f3Ev = await adminApi.saveBatchCost(b.batchId, { costYuan: '27.90', costEvidence: { type: 'purchase-invoice', referenceNo: 'INV-F3-A', invoiceNo: 'INV-F3-A', issuerName: '五常市金稻米业有限公司', invoiceDate: '2026-12-23', amountCents: 13950, quantity: 5, unit: '件', note: 'F3 退款测试：v3 已核验批次成本 27.90 元/件' } }); const f3Ok = await auditMod.verifyBatchCostEvidence(b.batchId, { approve: true, note: '预核验', actor: PLATFORM }); if (!(f3Ev.ok && f3Ok.ok)) console.log('F3 seed failed', JSON.stringify([f3Ev.error, f3Ok.error]));
  await productionApi.completeBatch(b.batchId, { goodQty: 5, defectQty: 0 });
  const snap0 = storedBatch(b.batchId).economicsSnapshot;
  check('F3 完工快照：qty=5/rev=5000/参考成本 2790/var=13950/pre=−14950；p-1002 未校准 → 正常 cap 12000 → subsidy=12000/net=−2950/eligible/annualIndex=1/sourceBreakdown 2 条/uncalibrated', snap0.qty === 5 && snap0.revenueCents === 5000 && snap0.unitCostCents === 2790 && snap0.variableCostCents === 13950 && snap0.preSubsidyProfitCents === -14950 && snap0.subsidyCents === 12000 && snap0.netProfitCents === -2950 && snap0.eligible === true && snap0.annualIndex === 1 && snap0.sourceBreakdown.length === 2 && snap0.refundAdjusted === false && snap0.baselineCalibrated === false && snap0.capCents === 12000);
  const snap0Text = JSON.stringify(snap0);
  markRefunded(U_A, m1.id); // 退 2 件 / ¥2000
  const ov1 = await productionApi.getOverview();
  const row1 = ov1.ok ? ov1.data.batches.find((x) => x.batchId === b.batchId) : null;
  check('快照后订单 m1 退款：商家 economics 剔除退款行 → revenue=3000/qty=3/refundedRevenueCents=2000/refundedQty=2/refundAdjusted=true', ov1.ok && row1 && row1.economics.revenueCents === 3000 && row1.economics.qty === 3 && row1.economics.refundedRevenueCents === 2000 && row1.economics.refundedQty === 2 && row1.economics.refundAdjusted === true, JSON.stringify(row1 && row1.economics && [row1.economics.revenueCents, row1.economics.qty, row1.economics.refundAdjusted]));
  check('退款后补贴不高于原锁定额、不因退款增加：pre=3000−3×2790−6000=−11370；subsidy=min(原锁定 12000, 需求 11370, 封顶 12000)=11370（较原锁定额下降）；net=0；lockedSubsidyCents=12000', row1 && row1.economics.preSubsidyProfitCents === -11370 && row1.economics.subsidyCents === 11370 && row1.economics.netProfitCents === 0 && row1.economics.lockedSubsidyCents === 12000 && row1.economics.subsidyCents <= 12000);
  check('退款不改变已锁定存储快照：stored economicsSnapshot 仍 qty=5/rev=5000/subsidy=12000/net=−2950（逐字节不变）', JSON.stringify(storedBatch(b.batchId).economicsSnapshot) === snap0Text);
  check('商家概览汇总：totalSubsidy=11370（未超过原锁定 12000、不因退款增加）/totalRevenue=3000（退款收入剔除）/refundAdjustedCount=1/usedQuota=1', ov1.ok && ov1.data.economics.totalSubsidyCents === 11370 && ov1.data.economics.totalRevenueCents === 3000 && ov1.data.economics.refundAdjustedCount === 1 && ov1.data.economics.usedQuota === 1 && ov1.data.economics.remainingQuota === 12);
  markRefunded(U_A, m2.id); // 全部退完
  const ov2 = await productionApi.getOverview();
  const row2 = ov2.ok ? ov2.data.batches.find((x) => x.batchId === b.batchId) : null;
  check('剩余订单 m2 也退款（全额退款）：派生 economics revenue=0/qty=0/eligible=false/reason=NO_REVENUE/subsidy=0/net=−6000（自担固定费）/refundedRevenueCents=5000', ov2.ok && row2 && row2.economics.revenueCents === 0 && row2.economics.qty === 0 && row2.economics.eligible === false && row2.economics.reason === 'NO_REVENUE' && row2.economics.subsidyCents === 0 && row2.economics.netProfitCents === -6000 && row2.economics.refundedRevenueCents === 5000 && row2.economics.refundedQty === 5);
  check('全额退款后不补且不占额度：商家汇总 usedQuota=0/remaining=13/totalSubsidy=0/totalRevenue=0；已完工批次数仍 1', ov2.ok && ov2.data.economics.usedQuota === 0 && ov2.data.economics.remainingQuota === 13 && ov2.data.economics.totalSubsidyCents === 0 && ov2.data.economics.doneBatchCount === 1 && ov2.data.economics.totalRevenueCents === 0);
  check('已完工批次的历史来源记录不被物理裁剪（sources 仍 2 条供审计）；存储快照仍不可变（subsidy=12000）', storedBatch(b.batchId).sources.length === 2 && JSON.stringify(storedBatch(b.batchId).economicsSnapshot) === snap0Text);
  const qF = await auditMod.getCostSupervisionQueue(PLATFORM);
  const sF = qF.ok ? qF.data.settlements.find((x) => x.batchId === b.batchId) : null;
  check('平台结算一览反映退款调整：refundAdjusted=true/refundedRevenueCents=5000/revenueCents=0/subsidyCents=0/lockedSubsidyCents=12000/reason=NO_REVENUE', qF.ok && sF && sF.refundAdjusted === true && sF.refundedRevenueCents === 5000 && sF.revenueCents === 0 && sF.subsidyCents === 0 && sF.lockedSubsidyCents === 12000 && sF.reason === 'NO_REVENUE', JSON.stringify(sF && [sF.refundAdjusted, sF.revenueCents, sF.subsidyCents, sF.reason]));
}
{
  // F4：复合键精确：两个账号同号订单同批，只退其中一个账号的订单，只剔除该账号收入
  await fresh();
  const fa = await buyerOrder(BUYER_A, [{ productId: 'p-1002', specId: 's-4box', qty: 2, unitPriceCents: 1000 }], AT0);
  const fb = await buyerOrder(BUYER_B, [{ productId: 'p-1002', specId: 's-4box', qty: 3, unitPriceCents: 1000 }], AT0);
  await asFactory(); await productionApi.ingestOrders(); const gen = await productionApi.generateTasks();
  const b = gen.data.batches.find((x) => x.productId === 'p-1002');
  await productionApi.startBatch(b.batchId);
  const f4Ev = await adminApi.saveBatchCost(b.batchId, { costYuan: '27.90', costEvidence: { type: 'purchase-invoice', referenceNo: 'INV-F4-A', invoiceNo: 'INV-F4-A', issuerName: '五常市金稻米业有限公司', invoiceDate: '2026-12-23', amountCents: 13950, quantity: 5, unit: '件', note: 'F4 退款测试：v3 已核验批次成本 27.90 元/件' } }); const f4Ok = await auditMod.verifyBatchCostEvidence(b.batchId, { approve: true, note: '预核验', actor: PLATFORM }); if (!(f4Ev.ok && f4Ok.ok)) console.log('F4 seed failed', JSON.stringify([f4Ev.error, f4Ok.error]));
  await productionApi.completeBatch(b.batchId, { goodQty: 5, defectQty: 0 });
  const snap = storedBatch(b.batchId).economicsSnapshot;
  check('F4 前置（v3 订单号已全局唯一）：两账号同商品同规格订单合并批 qty=5/rev=5000，sourceBreakdown 两条各归属其账号/订单号（fa.id≠fb.id）', fa.id !== fb.id && snap.qty === 5 && snap.revenueCents === 5000 && snap.sourceBreakdown.length === 2 && new Set(snap.sourceBreakdown.map((x) => x.orderKey)).size === 2 && snap.sourceBreakdown.every((x) => (x.userId === U_A && x.orderId === fa.id) || (x.userId === U_B && x.orderId === fb.id)));
  markRefunded(U_A, fa.id);
  const ov = await productionApi.getOverview();
  const row = ov.ok ? ov.data.batches.find((x) => x.batchId === b.batchId) : null;
  check('只退 u-138 的同号订单：仅剔除其 2 件/¥2000，u-139 的 3 件/¥3000 保留（复合键精确定位，不误伤另一账号）', ov.ok && row && row.economics.revenueCents === 3000 && row.economics.qty === 3 && row.economics.refundedRevenueCents === 2000 && row.economics.refundedQty === 2 && row.economics.refundedOrderKeys.length === 1 && row.economics.refundedOrderKeys[0] === U_A + '|' + fa.id, JSON.stringify(row && row.economics && [row.economics.revenueCents, row.economics.qty, row.economics.refundedOrderKeys]));
  check('F4 退款后补贴不高于原锁定额：pre=3000−3×2790−6000=−11370 → subsidy=min(原锁定 12000, 11370)=11370 / net=0 / lockedSubsidyCents=12000（不因退款增加）', row && row.economics.preSubsidyProfitCents === -11370 && row.economics.subsidyCents === 11370 && row.economics.netProfitCents === 0 && row.economics.lockedSubsidyCents === 12000 && row.economics.subsidyCents <= 12000);
  check('另一账号订单 u-139 仍有效：订单存储中其 status 非 refunded；派生 sourceBreakdown 未包含 u-139 退款', (() => { const orders = JSON.parse(localStorage.getItem('sxg:orders:' + U_B) || '[]'); const o = orders.find((x) => x.id === fb.id); return o && o.status !== 'refunded' && !(row.economics.refundedOrderKeys || []).includes(U_B + '|' + fb.id); })());
  // 行级退款兼容：把售后记录挂到 u-139 订单的 items[0].lineId 上（仅该行），验证整单未退时只剔对应行
  const ordersB = JSON.parse(localStorage.getItem('sxg:orders:' + U_B) || '[]');
  const obNow = ordersB.find((x) => x.id === fb.id);
  check('F4 前置：u-139 订单行带 lineId（供行级退款范围字段使用）', Boolean(obNow && obNow.items && obNow.items[0] && obNow.items[0].lineId));
  mutateOrder(U_B, fb.id, (o) => ({ ...o, afterSales: [{ id: 'AS-LINE', type: 'return-refund', status: 'refunded', refundedAt: Date.now(), amountCents: 3000, items: [{ lineId: o.items[0].lineId }] }] }));
  const stB = productionMod.refundStateOfOrder(JSON.parse(localStorage.getItem('sxg:orders:' + U_B)).find((x) => x.id === fb.id));
  check('行级退款兼容（新 order-after-sale 字段形态）：主状态非 refunded，但售后记录带 items[].lineId → scopes 命中该行、非整单排除', stB.excluded === true && stB.wholeOrder === false && stB.scopes.length === 1);
  const ovLine = await productionApi.getOverview();
  const rowLine = ovLine.ok ? ovLine.data.batches.find((x) => x.batchId === b.batchId) : null;
  check('行级退款命中 u-139 唯一订单行后：派生 economics revenue=0/qty=0/reason=NO_REVENUE/subsidy=0（只剔该行，不误删其他行）', ovLine.ok && rowLine && rowLine.economics.revenueCents === 0 && rowLine.economics.qty === 0 && rowLine.economics.reason === 'NO_REVENUE' && rowLine.economics.subsidyCents === 0);
}

/* ============================================================ H. 权限 / UI 静态 / 商家不可见 ============================================================ */
section('H. 平台权限隔离 / 商家页面净化 / 路由与核验 UI 静态守卫');
{
  check('isPlatformActor 正例：{role:"platform"} / {role:"platform",userId} / "u-platform-admin" / "platform" / {userId:"u-platform-admin"} 全部 true', auditMod.isPlatformActor({ role: 'platform' }) && auditMod.isPlatformActor({ role: 'platform', userId: 'u-admin' }) && auditMod.isPlatformActor('u-platform-admin') && auditMod.isPlatformActor('platform') && auditMod.isPlatformActor({ userId: 'u-platform-admin' }));
  check('isPlatformActor 反例：undefined/null/"" / {role:"factory"} / {role:"shopper"} / 普通 userId / {role:"factory",userId:"u-platform-admin"} 全部 false', !auditMod.isPlatformActor(undefined) && !auditMod.isPlatformActor(null) && !auditMod.isPlatformActor('') && !auditMod.isPlatformActor({ role: 'factory' }) && !auditMod.isPlatformActor({ role: 'shopper' }) && !auditMod.isPlatformActor('u-13800138000') && !auditMod.isPlatformActor({ role: 'factory', userId: 'u-platform-admin' }));
  const qNoActorFactory = await auditMod.getCostSupervisionQueue();
  check('已登录生产经理会话、不带平台 actor 读取队列 → FORBIDDEN（商家不可读）', qNoActorFactory.ok === false && qNoActorFactory.error.code === 'FORBIDDEN');
  const qStr = await auditMod.getCostSupervisionQueue('u-platform-admin');
  check('平台演示字符串身份 "u-platform-admin" 可读队列（demo=true）', qStr.ok === true && qStr.data.demo === true && qStr.data.actor.userId === 'u-platform-admin');
  const logBad = await auditMod.getCostAuditLog();
  check('审计流水接口同样拒绝非平台身份（FORBIDDEN）', logBad.ok === false && logBad.error.code === 'FORBIDDEN');
  const verifyBad = await auditMod.verifyBatchCostEvidence('ANY', { approve: true, actor: { role: 'factory' } });
  check('核验写接口拒绝商家 actor（FORBIDDEN，优先于批次查找）', verifyBad.ok === false && verifyBad.error.code === 'FORBIDDEN');
  await fresh();
  const qLoggedOut = await auditMod.getCostSupervisionQueue();
  check('未登录且无平台 actor → FORBIDDEN', qLoggedOut.ok === false && qLoggedOut.error.code === 'FORBIDDEN');

  const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const factorySrc = readSrc('src/js/pages/factory.js');
  const adminSrc = readSrc('src/js/pages/products-admin.js');
  const supervisionSrc = readSrc('src/js/pages/cost-supervision.js');
  const prodApiSrc = readSrc('src/js/api/production-api.js');
  const adminApiSrc = readSrc('src/js/api/product-admin-api.js');
  const auditApiSrc = readSrc('src/js/api/cost-audit-api.js');
  check('商家页面零泄露字样：pages/factory.js 不含「可疑 / 基线 / 估算 / 规模批 / 行业」', !/可疑|基线|估算|规模批|行业/.test(factorySrc));
  check('商家页面零泄露字样：pages/products-admin.js 不含「可疑 / 基线 / 估算 / 影子 / shadowCost」', !/可疑|基线|估算|影子|shadowCost|belowIndustryBaseline|SUSPECTED_SPLIT|LOW_BATCH_SUSPECT/.test(adminSrc));
  check('factory.js 展示证据状态与锁定说明文案：含「成本凭证待平台核验」「已完工成本锁定」「不重算已锁定补贴」「核验通过后按完工锁定快照一次性补算」', /成本凭证待平台核验/.test(factorySrc) && /已完工成本锁定/.test(factorySrc) && /不重算已锁定补贴/.test(factorySrc) && /通过后按完工锁定快照一次性补算/.test(factorySrc));
  check('factory.js 规则说明已更新为新口径：不再出现「≤50 件」「>50 件」「单批补贴封顶 ¥120」等旧悬崖/固定封顶文案', !/≤50|>50|规模批|封顶 ¥120/.test(factorySrc));
  check('products-admin.js 提供成本证据 UI：凭证类型下拉 6 类、凭证号/备注/附件文件名输入、data-action="save-cost"、待核验/已核验/已驳回状态与「已完工成本锁定，仅档案更正，不重算已锁定补贴」', /data-field': 'cost-evidence-type'/.test(adminSrc) && /data-field': 'cost-evidence-ref'/.test(adminSrc) && /data-field': 'cost-evidence-note'/.test(adminSrc) && /data-field': 'cost-evidence-file'/.test(adminSrc) && /data-action': 'save-cost'/.test(adminSrc) && /凭证状态：/.test(adminSrc) && /已完工成本锁定，仅档案更正，不重算已锁定补贴/.test(adminSrc) && /COST_EVIDENCE_TYPES\.map/.test(adminSrc));
  check('R3 products-admin.js 结构化凭证前端校验：未选类型/未填凭证号、采购发票缺发票号、缺开票方/日期/金额/数量/单位均在提交前 toast.error 拦截；只改货号不携带 costYuan', /录入 \/ 修改成本必须选择凭证类型并填写凭证号/.test(adminSrc) && /采购发票必须填写发票号/.test(adminSrc) && /请填写开票方 \/ 出具方名称/.test(adminSrc) && /请填写票据日期/.test(adminSrc) && /请填写有效的凭证金额/.test(adminSrc) && /请填写凭证数量/.test(adminSrc) && /请填写凭证单位/.test(adminSrc) && /if \(costChanged \|\| evidenceTouched\)/.test(adminSrc) && /costChanged \|\| evidenceTouched/.test(adminSrc) && /payload\.costYuan = costVal/.test(adminSrc));
  check('product-admin-api.js：导出 saveBatchCost / normalizeCostEvidence / evidenceSummary；saveBatchCost 与 saveBatchLot 在成本缺凭证时返回 COST_EVIDENCE_REQUIRED', /export async function saveBatchCost/.test(adminApiSrc) && /export function normalizeCostEvidence/.test(adminApiSrc) && /export function evidenceSummary/.test(adminApiSrc) && /COST_EVIDENCE_REQUIRED/.test(adminApiSrc) && /postCompletionEdits/.test(adminApiSrc) && /freezeLegacySnapshots/.test(adminApiSrc));
  check('product-admin-api.js 商家视图不含平台字段：batchView 白名单不含 economicsSnapshot/postCompletionEdits/基线/suspicious/shadow', !/batchBaselineQty|belowIndustryBaseline|suspectedSplit|shadowCostCents|COST_OVERESTIMATED/.test(adminApiSrc) && /costLockNotice/.test(adminApiSrc) && /costEvidenceStatusLabel/.test(adminApiSrc));
  check('production-api.js：商家净化函数存在并剥离平台字段（MERCHANT_STRIP_FIELDS 含 baseline/flags/capCents/sourceBreakdown/shadow）', /sanitizeEconomicsForMerchant/.test(prodApiSrc) && /sanitizeEconomicsSummaryForMerchant/.test(prodApiSrc) && /sanitizeBatchForMerchant/.test(prodApiSrc) && /postCompletionEdits/.test(prodApiSrc) && /'batchBaselineQty'/.test(prodApiSrc) && /'belowIndustryBaseline'/.test(prodApiSrc) && /'suspectedSplit'/.test(prodApiSrc) && /'shadowCostCents'/.test(prodApiSrc));
  check('production-api.js：含 B1 复合去重键（ingestDedupeKey/orderTaskKey）与退款来源只读解析（refundStateOfOrder/isOrderLineExcluded/order-after-sale 兼容）', /ingestDedupeKey/.test(prodApiSrc) && /refundStateOfOrder/.test(prodApiSrc) && /isOrderLineExcluded/.test(prodApiSrc) && /order-after-sale/.test(prodApiSrc) && /orderTaskKey/.test(prodApiSrc));
  check('审计 API 仅通过平台身份返回平台字段：cost-audit-api.js 含 getCostSupervisionQueue / verifyBatchCostEvidence / FORBIDDEN / suspiciousCosts / shadowCostCents / postCompletionEdits / 一次性补算 / COST_EVIDENCE_ALREADY_DECIDED', ['getCostSupervisionQueue', 'verifyBatchCostEvidence', 'FORBIDDEN', 'suspiciousCosts', 'shadowCostCents', 'postCompletionEdits', 'supplementSnapshotWithVerifiedCost', 'COST_EVIDENCE_ALREADY_DECIDED', '已核验通过，并按完工快照一次性补算'].every((token) => auditApiSrc.includes(token)));
  check('核验页面 cost-supervision.js：显著演示标注、待核验通过/驳回按钮、已核验/已驳回/可疑/基线/拆批/完工后改动区块、真实调用 verify+toast+刷新', ['平台成本监督 · 演示', '演示平台身份', "data-action': 'approve-evidence'", "data-action': 'reject-evidence'", 'verifyBatchCostEvidence', 'toast.success', 'toast.error', 'await load()', 'suspicious-cost-item', 'baseline-batch-item', 'split-suspect-item', 'post-completion-edit-item'].every((token) => supervisionSrc.includes(token)));
  const route = constants.ROUTE_TABLE.find((r) => r.name === 'costSupervision');
  check('路由注册：ROUTE_TABLE 含 costSupervision → path /cost-supervision / file cost-supervision.js / title 平台成本监督 · 演示 / requiresAuth=true / requiresRole=factory', route && route.path === '/cost-supervision' && route.file === 'cost-supervision.js' && route.pageId === 'page-cost-supervision' && route.title === '平台成本监督 · 演示' && route.requiresAuth === true && route.requiresRole === 'factory');
  check('路由注册保留既有页面：ROUTE_TABLE 仍含 factory / productsAdmin / fulfillment（未被覆盖）', ['factory', 'productsAdmin', 'fulfillment'].every((name) => constants.ROUTE_TABLE.some((r) => r.name === name)) && constants.PROTECTED_ROUTES.includes('costSupervision') && constants.PROTECTED_ROUTES.includes('fulfillment') && constants.ROUTE_NAMES.costSupervision === 'costSupervision');
  const mainSrc = readSrc('src/js/main.js');
  check('main.js：PAGE_LOADERS 追加 costSupervision → import("./pages/cost-supervision.js")，并保留 factory/productsAdmin/fulfillment loaders', /costSupervision:\s*\(\)\s*=>\s*import\('\.\/pages\/cost-supervision\.js'\)/.test(mainSrc) && ['factory', 'productsAdmin', 'fulfillment'].every((name) => new RegExp(name + ":\\s*\\(\\)\\s*=>\\s*import\\(").test(mainSrc)));
}

console.log('\n===== production-integrity-check 汇总 =====');
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
if (fail) { console.log('失败清单：'); failures.forEach((f) => console.log(' - ' + f.name + (f.detail ? ' → ' + f.detail : ''))); process.exit(1); }
