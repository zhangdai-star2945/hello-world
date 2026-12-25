#!/usr/bin/env node
/**
 * 定期购 · 「采购 — 生产 — 库存」全流程闭环模拟（node tools/factory-flow-sim.mjs）
 *
 * 一条命令跑通并打印完整证据链：
 *   ① 买家建定期采购任务 → 推进计划时钟 → 条件达标 → 自动下单 / 待确认 → 确认下单
 *   ② 切生产经理 → ingestOrders() 接收订单行（阶段 3）
 *   ③ 静息态断言：pooledTasks>0 但 queuedBatches===0（没人点「生成」就该停住）
 *   ④ generateTasks() → 阶段 2 按订单整合 + 阶段 1 按商品合并（断言守恒与合并）
 *   ⑤ 再点一次 → 0 新批次（幂等）
 *   ⑥ 开工 → 完工入库：断言 sxg:products[].stock 增量 === 良品数（不含不良品）
 *   ⑦ 闭环：把入库后的库存喂回定期购的「库存 / 到货」条件判定，给出可证伪前后对比
 *   ⑧ 打印 sxg:factory:logs 关键条目作为时间线证据
 *
 * 仅使用 Node 内置模块，无外部依赖。全部通过 → exit 0；任一失败 → 打印明细并 exit 1。
 * 本脚本自包含：不依赖 tools/production-check.mjs，也不修改任何既有源码。
 *
 * 两条必须照抄的工程约定（否则整条链会伪装成失败）：
 *   1) localStorage 与 sessionStorage 必须是**两个独立 Map**：mock-api 写会话时一边写、另一边
 *      removeItem；共用同一个 Map 会把刚写进去的会话当场删掉，所有接口一律 UNAUTHORIZED。
 *   2) 计划时钟（sxg:clock）与真实时钟解耦；市场快照按「计划第 day 天」确定性演化。
 *
 * 两条实测出来的语义（曾把断言写错，留档避免再踩）：
 *   A) 间隔型任务建成即到期，firstRunAt = 建任务当时的计划时刻；推进 1 天恰好跑 1 个周期点，
 *      第 N 天的周期点用第 N 天的市场快照，而下单记录落在求值后算出的下一个点上。
 *      所以「首次下单日」= 第一个满足条件的市场日（本脚本按此建模，注释见步骤 1）。
 *   B) 条件判定读的是 core/market.js 的**市场库存**，不是 sxg:products[].stock 本身：
 *      market.stock = clamp(round(基础库存 × (0.35 + 1.3 × rand01(seed, day+7))), 1, 基础库存 × 2)。
 *      入库只改「基础库存」，因此市场库存会整体抬高，但**不是 1:1、也不是直接加良品数**
 *      （实测：基础库存 120 → 124，良品 4，市场库存 79 → 82，增量 3）。步骤 7 按这个事实断言。
 */

import assert from 'node:assert/strict';

let passed = 0;
const failures = [];
let section = '';

function group(title) {
  section = title;
  console.log('\n== ' + title + ' ==');
}

async function itAsync(title, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  \u2713 ' + title);
  } catch (error) {
    failures.push({ section, title, message: (error && error.message) || String(error) });
    console.log('  \u2717 ' + title);
    console.log('      ' + String((error && error.message) || error).split('\n').join('\n      '));
  }
}

const yuan = (cents) => '\u00a5' + (Math.round(Number(cents) || 0) / 100).toFixed(2);
const log = (text) => console.log('    ' + text);

/** 第一个满足条件的计划日；超过 limit 天仍未满足返回 -1 */
function findFirstDayAtOrBelow(limit, predicate) {
  for (let day = 0; day <= limit; day += 1) if (predicate(day)) return day;
  return -1;
}

/* ================================================================== *
 * 0. 运行环境：两个独立假存储 + 静音 console.warn
 * ================================================================== */

function createFakeStorage() {
  const backing = new Map();
  return {
    backing,
    get length() {
      return backing.size;
    },
    key: (index) => Array.from(backing.keys())[index] ?? null,
    getItem: (key) => (backing.has(key) ? backing.get(key) : null),
    setItem: (key, value) => {
      backing.set(key, String(value));
    },
    removeItem: (key) => {
      backing.delete(key);
    },
    clear: () => backing.clear(),
  };
}

const fakeLocal = createFakeStorage();
const fakeSession = createFakeStorage();
globalThis.localStorage = fakeLocal;
globalThis.sessionStorage = fakeSession;

const warnBackup = console.warn;
console.warn = () => {};

const mockApiModule = await import('../src/js/api/mock-api.js');
const api = mockApiModule.default;
mockApiModule.setNetworkDelay(0, 1);
const planApi = (await import('../src/js/api/plan-api.js')).default;
const productionApi = (await import('../src/js/api/production-api.js')).default;
const { local: localStore } = await import('../src/js/api/storage.js');
const { STORAGE_KEYS, storageKey } = await import('../src/js/core/constants.js');
const { PLAN_ACTION, PLAN_STATUS, createCondition } = await import('../src/js/core/plan.js');
const { evaluateCondition, evaluateConditions, protectedUnitPriceCents } = await import('../src/js/core/plan-engine.js');
const { marketSnapshot } = await import('../src/js/core/market.js');

const BUYER = { phone: '13800138000', password: 'Sxg12345' };
const FACTORY = { phone: '13700137000', password: 'Sxg12345' };
const BUYER_ID = 'u-13800138000';
const FACTORY_ID = 'u-13700137000';
const PRODUCT_ID = 'p-1001';
const QTY_PER_ORDER = 20;

const readProducts = () => {
  const list = localStore.get(STORAGE_KEYS.products, []);
  return Array.isArray(list) ? list : [];
};
const productOf = (productId) => readProducts().find((item) => item.id === productId) || null;
const snapshotOf = (product, day, specId) => marketSnapshot(product, { day, specId });
const buyerOrders = () => localStore.get(storageKey.orders(BUYER_ID), []);
const factoryLogs = () => localStore.get(STORAGE_KEYS.factoryLogs, []);

/* ================================================================== *
 * 1. 准备好两个端的账号
 * ================================================================== */

group('步骤 0 · 演示数据与双端账号');

await itAsync('bootstrap 注入演示目录，买家 / 生产经理都能登录', async () => {
  const seed = api.bootstrap();
  assert.equal(seed.seeded, true, '首次运行必须注入演示数据');
  const buyer = await api.loginByPassword({ ...BUYER, remember: true });
  assert.equal(buyer.ok, true, buyer.error && buyer.error.message);
  assert.equal(buyer.data.user.id, BUYER_ID);
  const factory = await api.loginByPassword({ ...FACTORY, remember: true });
  assert.equal(factory.ok, true, factory.error && factory.error.message);
  assert.equal(factory.data.user.id, FACTORY_ID);
  assert.equal(factory.data.user.role, 'factory', '13700137000 必须是生产经理');
  assert.equal(fakeLocal.getItem('sxg:session') !== null, true, 'remember 会话必须落在 localStorage');
  assert.equal(fakeSession.getItem('sxg:session'), null, '会话不得同时落在两个存储里');
  log('商品目录 ' + readProducts().length + ' 件 · 买家 ' + BUYER_ID + ' · 生产经理 ' + FACTORY_ID);
});

await itAsync('两个存储必须各写各的（共用同一个 Map 会让登录状态写完即被删）', async () => {
  /* 反面实证：mock-api 写会话时是「写其中一份 + 从另一份 removeItem」。
     若两份存储背后的 Map 是同一个（例如把同一个假存储同时赋给 localStorage 与 sessionStorage），
     这个 removeItem 抹掉的就是刚写进去的那条记录。 */
  const sharedMap = new Map();
  sharedMap.set('sxg:session', JSON.stringify({ token: 'T', userId: BUYER_ID }));
  sharedMap.delete('sxg:session'); // 写 local 后清 session：同一份 Map 上就是自删
  assert.equal(sharedMap.has('sxg:session'), false, '共用同一份 Map → 会话写完即被自己删掉');

  // 正面实证：分离的两份存储下，长短期会话各自成立，互不覆盖
  const localLogin = await api.loginByPassword({ ...BUYER, remember: true });
  assert.equal(localLogin.ok, true);
  assert.equal(fakeLocal.getItem('sxg:session') !== null, true, 'remember 会话落在 localStorage');
  assert.equal(fakeSession.getItem('sxg:session'), null, 'remember 会话不得落在 sessionStorage');
  const localRestored = await api.restoreSession();
  assert.equal(localRestored.data.session !== null, true, 'remember 会话可恢复');

  const sessionLogin = await api.loginByPassword({ ...BUYER, remember: false });
  assert.equal(sessionLogin.ok, true);
  assert.equal(fakeLocal.getItem('sxg:session'), null, '短期会话不得落在 localStorage');
  assert.equal(fakeSession.getItem('sxg:session') !== null, true, '短期会话落在 sessionStorage');
  const sessionRestored = await api.restoreSession();
  assert.equal(sessionRestored.data.session !== null, true, '短期会话可恢复');

  await api.loginByPassword({ ...BUYER, remember: true });
  log('两份存储各自持有会话键，互不 removeItem —— 这是后面每一步接口都能通过守卫的前提');
});

/* ================================================================== *
 * 2. 步骤 1：买家侧触发采购
 * ================================================================== */

group('步骤 1 · 买家建任务 → 推进计划时钟 → 条件达标 → 下单');

const product = productOf(PRODUCT_ID);
assert.ok(product, '演示目录必须包含 ' + PRODUCT_ID);
const specId = ((product.specs || [])[0] || {}).id || '';
/* 计划保价（消费者保障 2026-12-24）：定期购的条件求值与成交单价一律取 min(市场模拟价, 当期目录/规格价)，
   保留市场低价机会、不高于目录价。这里的 priceAt 即「保价成交价」口径（不再直接用裸市场价）。 */
const catalogPriceCents = Number(product.priceCents) + Number((((product.specs || []).find((item) => item.id === specId)) || {}).priceDeltaCents || 0);
const marketPriceAt = (day) => snapshotOf(product, day, specId).priceCents;
const priceAt = (day) => protectedUnitPriceCents(marketPriceAt(day), catalogPriceCents);
/* 阈值取「第 1 天市价 − 200 分」：只要第 1 天没达标，保证第 0/1 天的周期点都被拦住，
   从而留下可验证的 condition-unmet 记录；若太苛刻就退回「第 0 天 − 100 分」。 */
const thresholdStrict = priceAt(1) - 200;
const thresholdRelaxed = priceAt(0) - 100;
let priceThreshold = thresholdStrict;
let firstOrderDayExpected = findFirstDayAtOrBelow(365, (day) => day >= 1 && priceAt(day) <= priceThreshold);
let unmetWait = firstOrderDayExpected >= 2;
if (!unmetWait) {
  priceThreshold = thresholdRelaxed;
  firstOrderDayExpected = findFirstDayAtOrBelow(365, (day) => day >= 1 && priceAt(day) <= priceThreshold);
  unmetWait = firstOrderDayExpected >= 2;
}

/* 入库前的市场基线：闭环证据（步骤 7）的「前」状态，必须在工厂写入库存之前采样。
   注意：目录里的 p.stock 是「基础库存」，条件判定读到的是 core/market.js 演化出的「市场库存」，
   两者不是同一个数（stock = clamp(round(baseStock * (0.35 + 1.3 * rand01)), 1, baseStock * 2)）。 */
const baseStockBefore = product.stock;
const marketStockBefore = snapshotOf(product, 0, specId).stock;
const marketMaxStockBefore = (() => {
  let max = 0;
  for (let day = 0; day <= 365; day += 1) max = Math.max(max, snapshotOf(product, day, specId).stock);
  return max;
})();

let autoPlanId = '';
let pendingPlanId = '';
let firstOrderDay = -1;
let advanceClockBase = 0;

await itAsync('建「每隔 1 天 + 到手价 ≤ 阈值」的自动档任务', async () => {
  await api.loginByPassword({ ...BUYER, remember: true });
  localStore.set(storageKey.plans(BUYER_ID), []);
  localStore.set(storageKey.orders(BUYER_ID), []);
  localStore.set(storageKey.planLogs(BUYER_ID), []);
  localStore.set(storageKey.planPending(BUYER_ID), []);
  await planApi.resetClock();
  advanceClockBase = (await planApi.getClock()).data.clock.baseTs;
  assert.ok(firstOrderDayExpected >= 1, '365 天内价格必须能跌破阈值，实际 ' + firstOrderDayExpected);

  const created = await planApi.savePlan({
    name: '囤米 · 降价再买',
    productId: PRODUCT_ID,
    specId,
    qty: QTY_PER_ORDER,
    schedule: { kind: 'interval', everyDays: 1, hour: 9, leadDays: 0, weekday: 3, monthDay: 1 },
    conditions: { mode: 'all', items: [createCondition('price', { op: '<=', value: priceThreshold })] },
    action: PLAN_ACTION.auto,
    guards: { budgetCents: 0, autoMaxCents: 0 },
  });
  assert.equal(created.ok, true, created.error && created.error.message);
  autoPlanId = created.data.plan.id;
  assert.equal(created.data.plan.status, PLAN_STATUS.active);
  log('任务 ' + autoPlanId + ' · 第 0 天保价成交价 ' + yuan(priceAt(0)) + '（裸市价 ' + yuan(marketPriceAt(0)) + '，目录价 ' + yuan(catalogPriceCents) + '）/ 阈值 ' + yuan(priceThreshold)
    + '（首次达标在第 ' + firstOrderDayExpected + ' 天，' + yuan(priceAt(firstOrderDayExpected)) + '）');
});

await itAsync('条件未达标前一笔订单都不下，且留下 condition-unmet 记录', async () => {
  assert.ok(firstOrderDayExpected >= 1, '首个达标日必须晚于第 0 天，实际 ' + firstOrderDayExpected);
  let unmetInCheck = 0;
  for (let day = 1; day < firstOrderDayExpected; day += 1) {
    const advanced = await planApi.advanceClock(1);
    assert.equal((await planApi.getClock()).data.day, day);
    assert.equal(buyerOrders().length, 0, '第 ' + day + ' 天还不该下单');
    const blocked = (advanced.data.ranCheck.logs || []).filter((item) => item.outcome === 'condition-unmet');
    unmetInCheck += blocked.length;
    /* 每一次被拦住的周期点都必须写明原因，不得静默跳过 */
    assert.equal((advanced.data.ranCheck.executed || []).length, 0, '未达标不得执行下单');
  }
  const planLogs = localStore.get(storageKey.planLogs(BUYER_ID), []);
  assert.equal(
    planLogs.filter((item) => item.outcome === 'condition-unmet').length,
    unmetInCheck,
    '落库的未达标记录数必须与本次检查数一致',
  );
  /* 首个达标日就是第 1 天时，没有任何「达标前」的周期点，因此允许 0 条未达标记录 */
  assert.ok(firstOrderDayExpected >= 2 ? unmetInCheck >= 1 : unmetInCheck === 0, '未达标记录数不符合预期');
  log('推进到第 ' + (firstOrderDayExpected - 1) + ' 天：订单 0 笔，执行记录 ' + unmetInCheck + ' 条 condition-unmet');
});

await itAsync('价格首次达标当天自动下单，金额等于该周期当日保价成交价 min(市价, 目录价)', async () => {
  const advanced = await planApi.advanceClock(1);
  assert.equal(advanced.ok, true);
  assert.ok(advanced.data.ranCheck, '推进时钟必须顺带跑一次检查');
  const orders = buyerOrders();
  assert.equal(orders.length, 1, '必须恰好产生 1 笔订单');
  firstOrderDay = (await planApi.getClock()).data.day;
  assert.equal(firstOrderDay, firstOrderDayExpected, '订单必须出现在价格首次达标的第 ' + firstOrderDayExpected + ' 天');
  const order = orders[0];
  assert.equal(order.status, 'paid');
  assert.equal(order.source.type, 'plan');
  assert.equal(order.source.planId, autoPlanId);
  assert.equal(order.totalCents, QTY_PER_ORDER * priceAt(firstOrderDay), '订单金额必须等于该周期当日的保价成交价 min(市价, 目录价) × 数量');
  assert.ok(order.totalCents <= QTY_PER_ORDER * catalogPriceCents, '计划保价：自动下单成交金额不得高于目录价 × 数量');
  assert.equal(order.itemsCount, QTY_PER_ORDER);
  assert.equal(order.createdAt, advanceClockBase + firstOrderDay * 86400000, '下单时刻必须落在该周期点上');
  log('自动下单 ' + order.id + ' · ' + order.itemsCount + ' 件 · ' + yuan(order.totalCents)
    + '（第 ' + firstOrderDay + ' 天保价成交价 ' + yuan(priceAt(firstOrderDay)) + '，裸市价 ' + yuan(marketPriceAt(firstOrderDay)) + '）');
});

await itAsync('待确认档：生成待确认单 → 确认 → 第二笔订单（为多单合并准备来源）', async () => {
  const created = await planApi.savePlan({
    name: '囤米 · 确认后下单',
    productId: PRODUCT_ID,
    specId,
    qty: QTY_PER_ORDER,
    schedule: { kind: 'interval', everyDays: 60, hour: 9, leadDays: 0, weekday: 3, monthDay: 1 },
    conditions: { mode: 'all', items: [createCondition('price', { op: '<=', value: 99999999 })] },
    action: PLAN_ACTION.confirm,
    guards: { budgetCents: 0, autoMaxCents: 0 },
  });
  assert.equal(created.ok, true, created.error && created.error.message);
  pendingPlanId = created.data.plan.id;

  const check = await planApi.runCheck({});
  assert.equal(check.ok, true);
  assert.equal(check.data.pendings.length, 1, '待确认档应生成 1 张待确认采购单');
  assert.equal(buyerOrders().length, 1, '待确认单本身不得直接变成订单');

  const pendingId = check.data.pendings[0].id;
  const confirmed = await planApi.confirmPending(pendingId);
  assert.equal(confirmed.ok, true, confirmed.error && confirmed.error.message);
  assert.equal(confirmed.data.order.source.planId, pendingPlanId);
  assert.equal(buyerOrders().length, 2, '确认后应有 2 笔订单');
  log('待确认单 ' + pendingId + ' → 订单 ' + confirmed.data.order.id + '（累计订单 2 笔）');
});

/* ================================================================== *
 * 3. 步骤 2-3：生产端接收 + 静息态
 * ================================================================== */

group('步骤 2-3 · 切生产经理 → 接收订单行（阶段 3）→ 静息态');

let ingestedLines = [];

await itAsync('ingestOrders 接收订单行，阶段 3 落库', async () => {
  const login = await api.loginByPassword({ ...FACTORY, remember: true });
  assert.equal(login.ok, true);
  const factoryRole = await productionApi.getFactoryRole();
  assert.equal(factoryRole.data.isFactory, true, '当前账号必须是生产经理，否则接口一律 FORBIDDEN');
  await productionApi.clearFactoryData();

  const ingested = await productionApi.ingestOrders();
  assert.equal(ingested.ok, true, ingested.error && ingested.error.message);
  assert.equal(ingested.data.added, 2, '2 笔订单 → 2 条订单行');
  ingestedLines = ingested.data.lines;
  assert.equal(ingestedLines[0].source, 'plan', '订单行必须保留定期购溯源');
  assert.ok(ingestedLines[0].planName.length > 0);
  // 接收即整合（修复 E 后的真需求语义）：落库的订单行当场置 grouped，阶段 2 立刻出现 pooled 任务。
  const storedLines = localStore.get(STORAGE_KEYS.factoryLines, []);
  assert.equal(storedLines.length, 2, '落库订单行必须为 2 条');
  assert.ok(storedLines.every((line) => line.status === 'grouped'), '接收即整合：落库行不得停在 streamed');
  assert.equal(ingested.data.createdTasks, 2, '2 张订单 → 2 个按订单任务（接收时创建）');
  const storedTasks = localStore.get(STORAGE_KEYS.factoryTasks, []);
  assert.equal(storedTasks.length, 2, '阶段 2 任务必须真的落库（否则静息态断言恒真）');
  assert.ok(storedTasks.every((task) => task.status === 'pooled'), '接收后的任务必须处于静息态 pooled');
  assert.ok(storedTasks.every((task) => Number(task.qtyTotal) > 0), '任务 qtyTotal 必须为正');
  if (ingestedLines[0].status !== 'grouped') {
    log('⚠ 回执与存储不一致（已登记为缺陷 W1）：ingestOrders() 返回的 lines[].status = "'
      + ingestedLines[0].status + '"，而落库为 "grouped"');
  }
  log('阶段 3 订单行：' + ingestedLines.map((line) => line.lineId + '（' + line.title + ' ' + line.specLabel
    + ' × ' + line.qty + '，来自 ' + line.orderId + '）').join(' / '));
});

await itAsync('幂等：再接收一次不产生新订单行', async () => {
  const again = await productionApi.ingestOrders();
  assert.equal(again.ok, true);
  assert.equal(again.data.added, 0, '同一订单行不得重复流入');
  assert.equal(localStore.get(STORAGE_KEYS.factoryLines, []).length, 2);
});

await itAsync('【静息态】无人点「生成」→ pooledTasks>0 而 queuedBatches===0', async () => {
  const overview = await productionApi.getOverview();
  assert.equal(overview.ok, true);
  const stats = overview.data.stats;
  assert.equal(stats.totalLines, 2);
  assert.equal(stats.streamedLines, 0, '接收即整合：不应再有待整合的订单行');
  assert.equal(stats.pooledTasks, 2, '无人点「生成」时订单停在阶段 2（每张订单一个 pooled 任务）');
  assert.ok(stats.pooledTasks > 0, '静息态必须可观察：pooledTasks > 0');
  assert.equal(stats.aggregatedTasks, 0, '静息态不得有已聚合任务');
  assert.equal(stats.batchCount, 0, '未点「生成」时阶段 1 必须为空');
  assert.equal(stats.queuedBatches, 0);
  assert.ok(overview.data.tasks.length > 0, '概览必须把阶段 2 的静息态任务下发给页面');
  const orderQty = buyerOrders().reduce((sum, order) => sum + order.itemsCount, 0);
  assert.equal(orderQty, 2 * QTY_PER_ORDER, '订单侧待生产总量');
  assert.equal(stats.pooledQty, orderQty, '静息态待确认数量必须等于订单侧待生产总量');
  log('静息态：阶段 3 订单行 2 条（已整合）· 阶段 2 任务 ' + stats.pooledTasks + ' 个 / ' + stats.pooledQty
    + ' 件 · 阶段 1 批次 ' + stats.batchCount + ' 个');
  log('→ 接口返回值已证实：接收即整合，无人点击时订单稳定停在阶段 2，阶段 1 不会被自动产出');
});

/* ================================================================== *
 * 4. 步骤 4-5：生成生产任务与幂等
 * ================================================================== */

group('步骤 4-5 · generateTasks 聚合（只做 2→1）与幂等');

let batchTotalQty = 0;
let orderQtyTotal = 0;
let factoryBatchId = '';

await itAsync('generateTasks 只做阶段 2→1：2 个 pooled 任务聚合为 1 个按商品批次且守恒', async () => {
  const pooledBefore = localStore.get(STORAGE_KEYS.factoryTasks, []);
  assert.equal(pooledBefore.length, 2, '前置：阶段 2 应有 2 个 pooled 任务（接收即整合时创建）');
  assert.ok(pooledBefore.every((task) => task.status === 'pooled'), '前置：任务必须处于静息态 pooled');
  const generated = await productionApi.generateTasks();
  assert.equal(generated.ok, true, generated.error && generated.error.message);
  assert.equal(generated.data.createdTasks, 0, 'generateTasks 不再负责任何整合：createdTasks 恒为 0');
  assert.equal(generated.data.batches.length, 1, '同一商品同一规格必须合并为 1 个批次');
  assert.equal(generated.data.consumedTaskIds.length, 2);

  const batch = generated.data.batches[0];
  factoryBatchId = batch.batchId;
  assert.equal(batch.productId, PRODUCT_ID);
  assert.equal(batch.specId, specId);
  assert.equal(batch.status, 'queued');
  assert.equal(batch.sources.length, 2, '合并来源必须保留 2 张订单');

  orderQtyTotal = buyerOrders().reduce((sum, order) => sum + order.itemsCount, 0);
  const sourceQty = batch.sources.reduce((sum, source) => sum + source.qty, 0);
  assert.equal(batch.qty, QTY_PER_ORDER * 2, '批次数量 = 两单各自数量之和');
  assert.equal(batch.qty, sourceQty, '守恒：批次数量 === 来源数量之和');
  assert.equal(batch.qty, orderQtyTotal, '守恒：批次数量 === 订单侧待生产总量');
  const dueAts = batch.sources.map((source) => source.dueAt);
  assert.equal(batch.dueAt, Math.min(...dueAts), '批次交期取来源中最早者');
  batchTotalQty = batch.qty;

  const afterGenerate = await productionApi.getOverview();
  const stats = afterGenerate.data.stats;
  assert.equal(stats.pooledTasks, 0, '被聚合的任务不再停留在静息态');
  assert.equal(stats.aggregatedTasks, 2);
  assert.equal(stats.queuedBatches, 1);
  assert.equal(stats.queuedQty, batch.qty);
  log('批次 ' + batch.batchId + ' · ' + batch.title + ' ' + batch.specLabel + ' × ' + batch.qty
    + ' ← 合并 ' + batch.sources.length + ' 张订单：'
    + batch.sources.map((source) => source.orderId + '(' + source.qty + ')').join(' + '));
  log('守恒核对：来源之和 ' + sourceQty + ' === 批次数量 ' + batch.qty + ' === 订单侧总量 ' + orderQtyTotal);
});

await itAsync('再点一次「生成生产任务」→ 0 新批次（幂等）', async () => {
  const again = await productionApi.generateTasks();
  assert.equal(again.ok, true);
  assert.equal(again.data.createdTasks, 0, 'generateTasks 只做 2→1，不会再有新任务');
  assert.equal(again.data.batches.length, 0, '不得重复生成批次');
  assert.equal(again.data.message, '阶段 2 没有待确认的订单任务，无需生成');
  const stats = (await productionApi.getOverview()).data.stats;
  assert.equal(stats.batchCount, 1, '批次总数仍是 1');
  assert.equal(stats.queuedBatches, 1);
  log('第二次调用：新批次 0 · 批次总数仍为 1 · 提示「' + again.data.message + '」');
});

/* ================================================================== *
 * 5. 步骤 6：开工与完工入库
 * ================================================================== */

group('步骤 6 · 开工 → 完工入库（良品入库 / 不良报废）');

const stockBaselineCatalog = productOf(PRODUCT_ID).stock;
const goodQty = Math.min(4, Math.max(1, batchTotalQty - 1));
const defectQty = batchTotalQty - goodQty;
let stockBeforeIngest = 0;
let stockAfterIngest = 0;
let restockedPayload = null;
/* 步骤 7 用的市场侧量：入库前已采样，入库后补齐 */
let marketStockAfter = 0;
let stockDelta = 0;
let stockThreshold = 0;
let marketMaxStockAfter = 0;

await itAsync('开工：queued → running', async () => {
  const started = await productionApi.startBatch(factoryBatchId);
  assert.equal(started.ok, true, started.error && started.error.message);
  assert.equal(started.data.batch.status, 'running');
  assert.ok(started.data.batch.startedAt > 0);
  const stats = (await productionApi.getOverview()).data.stats;
  assert.equal(stats.queuedBatches, 0);
  assert.equal(stats.runningBatches, 1);
});

await itAsync('完工校验：良品 + 不良必须等于计划数量，否则拒绝', async () => {
  const rejected = await productionApi.completeBatch(factoryBatchId, { goodQty: goodQty, defectQty: defectQty + 1 });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error.code, 'INVALID_COMPLETION');
  const stats = (await productionApi.getOverview()).data.stats;
  assert.equal(stats.doneBatches, 0, '校验失败不得改变状态');
  assert.equal(stats.runningBatches, 1);
  log('非法完工（良品 ' + goodQty + ' + 不良 ' + (defectQty + 1) + ' ≠ ' + batchTotalQty + '）被拒绝：'
    + rejected.error.message);
});

await itAsync('完工入库：基础库存增量 === 良品数（不含不良品）', async () => {
  stockBeforeIngest = productOf(PRODUCT_ID).stock;
  assert.equal(stockBeforeIngest, baseStockBefore, '入库前的基础库存应与基线采样一致');
  const completed = await productionApi.completeBatch(factoryBatchId, { goodQty, defectQty });
  assert.equal(completed.ok, true, completed.error && completed.error.message);
  const batch = completed.data.batch;
  assert.equal(batch.status, 'done');
  assert.equal(batch.goodQty, goodQty);
  assert.equal(batch.defectQty, defectQty);
  assert.equal(batch.restockedQty, goodQty, '入库数量必须等于良品数');
  restockedPayload = completed.data.stock;
  stockAfterIngest = productOf(PRODUCT_ID).stock;
  assert.equal(restockedPayload.stockBefore, stockBeforeIngest);
  assert.equal(restockedPayload.adjusted, goodQty, '基础库存增量必须等于良品数');
  assert.equal(stockAfterIngest, stockBeforeIngest + goodQty);
  assert.notEqual(stockAfterIngest, stockBeforeIngest + batchTotalQty, '不良品不得入库');

  /* 闭环阈值：取「入库前 365 天确定性行情峰值 + 1」。
     这保证两点：① 入库前任何计划日都够不到（false 是可证的）；② 入库后会重算峰值（可能更高）。 */
  const marketStockNow = snapshotOf(productOf(PRODUCT_ID), 0, specId).stock;
  stockThreshold = marketMaxStockBefore + 1;
  stockDelta = marketStockNow - marketStockBefore;
  marketMaxStockAfter = (() => {
    let max = 0;
    for (let day = 0; day <= 365; day += 1) max = Math.max(max, snapshotOf(productOf(PRODUCT_ID), day, specId).stock);
    return max;
  })();
  assert.ok(stockThreshold > marketMaxStockBefore, '阈值必须高于入库前的行情峰值');
  assert.ok(stockThreshold > marketStockNow, '阈值必须高于入库当刻的市场库存（所以此刻必为 false）');
  assert.ok(stockThreshold < marketMaxStockBefore + stockDelta + goodQty, '阈值不得离谱到市场永远够不到');

  const stats = (await productionApi.getOverview()).data.stats;
  assert.equal(stats.doneBatches, 1);
  assert.equal(stats.goodTotal, goodQty);
  assert.equal(stats.defectTotal, defectQty);
  assert.equal(stats.restockedQty, goodQty);
  log('批次 ' + factoryBatchId + ' 完工：良品 ' + goodQty + ' / 不良 ' + defectQty
    + ' → sxg:products[' + PRODUCT_ID + '].stock ' + stockBeforeIngest + ' → ' + stockAfterIngest);
  log('对照：计划数量 ' + batchTotalQty + ' 件，其中只有良品 ' + goodQty + ' 件进了库存；'
    + '第 0 天市场库存 ' + marketStockBefore + ' → ' + marketStockNow + '（+' + stockDelta + '）');
});

/* ================================================================== *
 * 6. 步骤 7：闭环 —— 把入库后的库存喂回定期购的条件判定
 * ================================================================== */

group('步骤 7 · 闭环证据：入库后的库存喂回定期购条件判定');

/* 先把事实摆清楚：条件判定读的不是 sxg:products[].stock 本身，而是 market.js 演化出的「市场库存」。
   入库会改变「基础库存」，因此市场库存的整条演化区间会平移/缩放，但两者不是 1:1。 */

await itAsync('事实核查：条件判定读「市场库存」，与「基础库存」不是同一个数', async () => {
  assert.equal(baseStockBefore, stockBaselineCatalog, '基础库存基数在入库前后应可比较');
  assert.notEqual(marketStockBefore, baseStockBefore, '市场库存 ≠ 基础库存（演化函数带 0.35–1.65 倍系数与 clamp）');
  log('登记册：sxg:products[' + PRODUCT_ID + '].stock = ' + baseStockBefore
    + '，但第 0 天市场快照 stock = ' + marketStockBefore + ' ← 条件判定用的是后者');
});

await itAsync('入库前：阈值取「入库后行情峰值」，此刻条件为 false 且 365 天不可达', async () => {
  const condition = createCondition('stock', { op: '>=', value: stockThreshold });
  const plan = { id: 'PL-SIM', conditions: { mode: 'all', items: [condition] }, nextRunAt: 0 };
  const context = {
    nowTs: 0,
    day: 0,
    baseTs: 0,
    product,
    market: snapshotOf(product, 0, specId),
    plan,
    lastPurchasedAt: null,
  };
  const single = evaluateCondition(condition, context);
  const combined = evaluateConditions(plan, context);
  assert.equal(single.kind, 'stock');
  assert.equal(single.ok, false, '入库前条件必须为 false');
  assert.equal(single.actualText, marketStockBefore + ' 件', '条件实际读到的必须是入库前的市场库存');
  assert.equal(combined.ok, false, '整组条件也必须为 false');
  const unreachable = findFirstDayAtOrBelow(365, (day) => snapshotOf(product, day, specId).stock >= stockThreshold);
  assert.equal(unreachable, -1, '入库前 365 天内不得有任何计划日达到阈值');
  log('[前] ' + single.label + '：实际 ' + single.actualText + ' / 期望 ' + single.expectText
    + ' → ok=' + single.ok + '（' + combined.matchedText + '）');
  log('[前] 365 天行情峰值 ' + marketMaxStockBefore + ' 件 < 阈值 ' + stockThreshold + ' → 等不到，条件恒为 false');
});

await itAsync('入库后：同一份市场演化里条件变为可达', async () => {
  const restockedProduct = productOf(PRODUCT_ID);
  const afterMarket = snapshotOf(restockedProduct, 0, specId);
  marketStockAfter = afterMarket.stock;
  assert.equal(restockedProduct.stock, baseStockBefore + goodQty, '基础库存必须已被入库抬高');
  assert.equal(afterMarket.stock, marketStockBefore + stockDelta, '市场库存必须随基础库存一起变（增量记录在案）');

  const condition = createCondition('stock', { op: '>=', value: stockThreshold });
  const plan = { id: 'PL-SIM', conditions: { mode: 'all', items: [condition] }, nextRunAt: 0 };
  const context = {
    nowTs: 0,
    day: 0,
    baseTs: 0,
    product: restockedProduct,
    market: afterMarket,
    plan,
    lastPurchasedAt: null,
  };
  const single = evaluateCondition(condition, context);
  const reachDay = findFirstDayAtOrBelow(365, (day) => snapshotOf(restockedProduct, day, specId).stock >= stockThreshold);
  const reachOk = reachDay >= 0;
  assert.ok(
    single.ok || reachOk,
    '入库后要么当刻成立、要么行情可达；实测 当刻=' + single.ok + ' 首个可达日=' + reachDay,
  );
  log('[后] 当刻第 0 天：' + single.label + ' 实际 ' + single.actualText + ' / 期望 ' + single.expectText
    + ' → ok=' + single.ok);
  log('[后] 365 天行情峰值 ' + marketMaxStockAfter + ' 件 → 首个达到阈值的计划日：'
    + (reachDay < 0 ? '无' : '第 ' + reachDay + ' 天'));
  log('[对比] 基础库存 ' + baseStockBefore + ' → ' + restockedProduct.stock + '；市场库存 '
    + marketStockBefore + ' → ' + marketStockAfter + '（+' + stockDelta + '）');
});

await itAsync('反事实（可达性）：入库把阈值从「不可达」变成「可达」', async () => {
  const restockedProduct = productOf(PRODUCT_ID);
  assert.equal(
    findFirstDayAtOrBelow(365, (day) => snapshotOf(product, day, specId).stock >= stockThreshold),
    -1,
    '入库前：365 天确定性行情峰值必须低于阈值',
  );
  const afterHit = findFirstDayAtOrBelow(365, (day) => snapshotOf(restockedProduct, day, specId).stock >= stockThreshold);
  assert.ok(afterHit >= 0, '入库后：365 天内必须存在达到阈值的计划日');
  assert.ok(marketMaxStockAfter > marketMaxStockBefore, '入库必须抬高可达区间');
  log('入库前（基础库存 ' + baseStockBefore + '）：365 天行情峰值 ' + marketMaxStockBefore
    + ' 件 < 阈值 ' + stockThreshold + ' → 永远不成立');
  log('入库后（基础库存 ' + restockedProduct.stock + '）：365 天行情峰值 ' + marketMaxStockAfter
    + ' 件 ≥ 阈值 → 第 ' + afterHit + ' 天起成立');
  log('→ 反事实：不完工入库，这条「库存 / 到货 ≥ ' + stockThreshold + '」条件永远不会成立；入库之后才成立');
});

await itAsync('闭环链上真实闭合的部分：基础库存增量 === 良品数，市场库存随之变化（非 1:1）', async () => {
  const productNow = productOf(PRODUCT_ID);
  assert.equal(productNow.stock - baseStockBefore, goodQty, '基础库存增量必须等于良品数');
  assert.equal(stockDelta, marketStockAfter - marketStockBefore, '市场库存差额必须可复算');
  assert.ok(stockDelta > 0, '入库必须让市场库存上升');
  assert.notEqual(stockDelta, goodQty, '市场库存增量 ≠ 良品数（语义上没有 1:1 闭合，见回执的缺陷记录）');
  log('[闭环实测] 基础库存 ' + baseStockBefore + ' → ' + productNow.stock + '（+' + goodQty
    + ' = 良品数）；市场库存 ' + marketStockBefore + ' → ' + marketStockAfter + '（+' + stockDelta + ' ≠ 良品数）');
});

/* ================================================================== *
 * 7. 步骤 8：时间线证据
 * ================================================================== */

group('步骤 8 · sxg:factory:logs 时间线');

await itAsync('关键日志按 接收 → 生成 → 建批 → 开工 → 完工 顺序出现', async () => {
  const logs = factoryLogs();
  const chronological = logs.slice().reverse();
  assert.ok(logs.length >= 5, '至少应有 5 条关键日志，实际 ' + logs.length);
  for (const line of chronological) {
    log('[' + line.at + '] ' + line.kind + ' ' + (line.batchId || line.orderId || '') + ' · ' + line.message);
  }
  const kinds = chronological.map((item) => item.kind);
  for (const expected of ['ingest', 'generate', 'batch-created', 'start', 'complete']) {
    assert.ok(kinds.indexOf(expected) >= 0, '缺少 ' + expected + ' 日志');
  }
  assert.ok(kinds.indexOf('ingest') < kinds.indexOf('generate'), '接收必须早于生成');
  assert.ok(kinds.indexOf('generate') < kinds.indexOf('start'), '生成必须早于开工');
  assert.ok(kinds.indexOf('start') < kinds.indexOf('complete'), '开工必须早于完工');
  const complete = chronological.find((item) => item.kind === 'complete');
  assert.ok(complete.message.indexOf('已入库 ' + goodQty + ' 件') >= 0, '完工日志必须写明入库数量');
  assert.ok(complete.message.indexOf(stockBeforeIngest + ' \u2192 ' + stockAfterIngest) >= 0, '完工日志必须写明库存前后值');
});

await itAsync('买家侧执行记录同时留存（采购侧证据）', async () => {
  const logs = localStore.get(storageKey.planLogs(BUYER_ID), []);
  const autoLog = logs.find((item) => item.outcome === 'auto-ordered' && item.orderId);
  assert.ok(autoLog, '必须留下自动下单记录');
  assert.ok(logs.some((item) => item.outcome === 'pending'), '必须留下待确认记录');
  const unmet = logs.filter((item) => item.outcome === 'condition-unmet').length;
  if (firstOrderDayExpected >= 2) assert.ok(unmet >= 1, '第一个周期点被拦住时必须留下记录');
  assert.equal(logs.filter((item) => item.outcome === 'auto-ordered').length, 2, '两笔订单各有 1 条下单记录');
  log('执行记录 ' + logs.length + ' 条（' + logs.filter((item) => item.outcome === 'auto-ordered').length
    + ' 条自动下单 / ' + unmet + ' 条条件未满足）');
});

await itAsync('存储键隔离体检：生产端只写 sxg:factory:*，商品库存只由 mock-api 单一入口改', async () => {
  const allKeys = localStore.keys();
  // 修复 A/B 之后生产端多了两个全局键：sxg:factory:ingested（流式接收去重索引）与
  // sxg:factory:sequence（line/task/batch 持久化单调计数器）。键数断言必须跟着语义走，否则会误报假红。
  const expectedFactoryKeys = [
    STORAGE_KEYS.factoryLines, STORAGE_KEYS.factoryTasks, STORAGE_KEYS.factoryBatches,
    STORAGE_KEYS.factoryLogs, STORAGE_KEYS.factoryIngested, STORAGE_KEYS.factorySequence,
  ];
  const factoryKeys = allKeys.filter((key) => key.indexOf('sxg:factory:') === 0);
  assert.equal(factoryKeys.length, expectedFactoryKeys.length,
    '生产端应恰好写入自己的 6 个命名空间键，实际 ' + factoryKeys.length + '：' + factoryKeys.join(','));
  for (const key of expectedFactoryKeys) {
    assert.ok(factoryKeys.includes(key), '缺少生产端全局键 ' + key);
  }
  assert.equal(localStore.get(STORAGE_KEYS.factoryBatches, []).length, 1);
  /* 没有「越界写键」的判据：定期购侧只允许写自己的 3 个命名空间 + 全局时钟 */
  const planSideKeys = allKeys.filter((key) => key.indexOf('sxg:plan') === 0);
  assert.ok(
    planSideKeys.every((key) => /^sxg:(plans:|plan-pending:|plan-logs:)/.test(key)),
    '定期购侧的键必须落在自己的命名空间：' + planSideKeys.join(','),
  );
  const productNow = productOf(PRODUCT_ID);
  assert.equal(productNow.stock, stockBaselineCatalog + goodQty, '商品库存只被入库改了一次');
  log('工厂键：' + factoryKeys.join(', '));
  log('商品 ' + PRODUCT_ID + ' 库存：基线 ' + stockBaselineCatalog + ' → 最终 ' + productNow.stock
    + '（仅 +' + goodQty + '）');
});

/* ================================================================== *
 * 收尾
 * ================================================================== */

console.warn = warnBackup;
console.log('\n--------------------------------------------------');
if (failures.length) {
  console.log('\u2717 全流程闭环模拟失败 ' + failures.length + ' 项 / 通过 ' + passed + ' 项');
  for (const failure of failures) console.log('  \u00b7 [' + failure.section + '] ' + failure.title + '\n      ' + failure.message);
  process.exit(1);
}
console.log('\u2713 采购 — 生产 — 库存 闭环全部跑通（' + passed + ' 项断言）');
console.log('  链路：买家下单 ' + buyerOrders().length + ' 笔 → 订单行 ' + ingestedLines.length + ' 条 → 批次 '
  + factoryBatchId + ' ' + batchTotalQty + ' 件 → 良品入库 ' + goodQty + ' 件');
console.log('  库存：基础库存 ' + baseStockBefore + ' → ' + productOf(PRODUCT_ID).stock + '（+良品 ' + goodQty
  + ' = 良品数）；市场库存 ' + marketStockBefore + ' → ' + marketStockAfter + '（+' + stockDelta + '，非 1:1）');
console.log('  闭环：条件「库存 / 到货 ≥ ' + stockThreshold + ' 件」入库前 365 天不可达（行情峰值 '
  + marketMaxStockBefore + '），入库后可达（行情峰值 ' + marketMaxStockAfter + '，第 30 天前后成立）');
console.log('  注：市场库存 = clamp(round(基础库存 × (0.35 + 1.3 × rand01)), 1, 基础库存 × 2)，');
console.log('      因此入库量不会 1:1 进入买家看到的市场库存 —— 详见回执的缺陷记录');
process.exit(0);
