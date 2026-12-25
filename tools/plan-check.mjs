#!/usr/bin/env node
/**
 * 定期购 · CR-03 断言套件（node tools/plan-check.mjs）
 * 覆盖：计划模型（校验/归一/调度）、市场演化（确定性）、触发引擎（条件求值/决策优先级/补跑）、
 *       api 端到端（建任务 → 条件不满足 → 推进时钟把条件逼到 true → 自动下单 / 待确认 → 确认下单）。
 * 仅使用 Node 内置模块，无外部依赖。全部通过 → exit 0；任一失败 → 打印明细并 exit 1。
 */

import assert from 'node:assert/strict';

let passed = 0;
const failures = [];
let section = '';

function group(title) {
  section = title;
  console.log('\n== ' + title + ' ==');
}

function it(title, fn) {
  try {
    fn();
    passed += 1;
    console.log('  ✓ ' + title);
  } catch (error) {
    failures.push({ section, title, message: (error && error.message) || String(error) });
    console.log('  ✗ ' + title);
    console.log('      ' + String((error && error.message) || error).split('\n').join('\n      '));
  }
}

async function itAsync(title, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  ✓ ' + title);
  } catch (error) {
    failures.push({ section, title, message: (error && error.message) || String(error) });
    console.log('  ✗ ' + title);
    console.log('      ' + String((error && error.message) || error).split('\n').join('\n      '));
  }
}

/* ==================== 纯函数层 ==================== */

import {
  DAY_MS,
  PENDING_TTL_DAYS,
  PENDING_TTL_MS,
  PLAN_LIMITS,
  PLAN_STATUS,
  PLAN_ACTION,
  createEmptyPlan,
  createCondition,
  validatePlan,
  normalizePlan,
  planIdOf,
  pendingIdOf,
  computeNextRun,
  runWindow,
  isDue,
  conditionText,
  scheduleText,
} from '../src/js/core/plan.js';
import { hashCode, rand01, marketSnapshot, priceSeries, createClock, clockNow, clockDayOf } from '../src/js/core/market.js';
import { evaluateCondition, evaluateConditions, decide, planCycle, duePlans, protectedUnitPriceCents, isUnconditionalConditions } from '../src/js/core/plan-engine.js';

const SPEC = 's-2jin';
const PRODUCT = {
  id: 'p-1001',
  title: '有机东北大米 5kg',
  emoji: '🍚',
  categoryId: 'cat-food',
  priceCents: 9900,
  originPriceCents: 15800,
  stock: 120,
  sales: 2831,
  rating: 98,
  reviewCount: 1200,
  specLabel: '2斤',
  specs: [
    { id: 's-2jin', label: '2斤', priceDeltaCents: 0 },
    { id: 's-5jin', label: '5斤', priceDeltaCents: 13000 },
  ],
  shopId: 'shop-1',
  shopName: '山野农品旗舰店',
  brand: '山野',
};

group('计划模型（core/plan.js）');

it('createEmptyPlan 产出可校验的默认结构', () => {
  const plan = createEmptyPlan('u-1');
  assert.equal(plan.userId, 'u-1');
  assert.equal(plan.status, PLAN_STATUS.active);
  assert.equal(plan.conditions.mode, 'all');
  assert.deepEqual(plan.conditions.items, []);
  assert.equal(plan.schedule.kind, 'weekly');
});

it('validatePlan 拦住缺名称 / 缺商品 / 非法数量 / 非法周期', () => {
  const base = { ...createEmptyPlan('u-1'), name: '每周囤米', productId: 'p-1001', specId: SPEC, qty: 1 };
  assert.equal(validatePlan(base), null, '合法任务必须通过');
  assert.equal(validatePlan({ ...base, name: '米' }).field, 'name');
  assert.equal(validatePlan({ ...base, productId: '' }).field, 'productId');
  assert.equal(validatePlan({ ...base, qty: 0 }).field, 'qty');
  assert.equal(validatePlan({ ...base, qty: 1.5 }).field, 'qty');
  assert.equal(validatePlan({ ...base, schedule: { ...base.schedule, kind: 'weekly', weekday: 9 } }).field, 'schedule.weekday');
  assert.equal(validatePlan({ ...base, schedule: { ...base.schedule, kind: 'monthly', monthDay: 31 } }).field, 'schedule.monthDay');
  assert.equal(validatePlan({ ...base, schedule: { ...base.schedule, kind: 'interval', everyDays: 0 } }).field, 'schedule.everyDays');
  assert.equal(validatePlan({ ...base, schedule: { ...base.schedule, hour: 24 } }).field, 'schedule.hour');
  assert.equal(validatePlan({ ...base, schedule: { ...base.schedule, leadDays: 99 } }).field, 'schedule.leadDays');
  assert.equal(validatePlan({ ...base, conditions: { mode: 'all', items: [{ id: 'c', kind: 'price', op: '>=', value: 100 }] } }).field, 'conditions');
  assert.equal(
    validatePlan({ ...base, guards: { budgetCents: 1000, autoMaxCents: 2000 } }).field,
    'guards.autoMaxCents',
    '自动下单上限高于预算上限必须被拦住',
  );
});

it('normalizePlan 裁剪文本与数值，并规整条件项', () => {
  const dirty = {
    ...createEmptyPlan('u-1'),
    name: '  ' + '囤米'.repeat(20) + '  ',
    qty: 999,
    schedule: { kind: 'weekly', weekday: 0, monthDay: 99, everyDays: 0, hour: 99, leadDays: -3 },
    conditions: { mode: 'weird', items: [{ kind: 'price', op: '???', value: 9900.6 }] },
    guards: { budgetCents: -5, autoMaxCents: 1e12 },
  };
  const clean = normalizePlan(dirty);
  assert.equal(clean.name.length, PLAN_LIMITS.NAME_MAX, '超长名称必须被截断');
  assert.equal(clean.name.trim(), clean.name, '首尾空白必须被裁掉');
  assert.equal(clean.qty, PLAN_LIMITS.QTY_MAX);
  assert.equal(clean.schedule.weekday, 1);
  assert.equal(clean.schedule.monthDay, 28, '每月采购日上限 28（规避月末）');
  assert.equal(clean.schedule.everyDays, 1);
  assert.equal(clean.schedule.hour, 23);
  assert.equal(clean.schedule.leadDays, 0);
  assert.equal(clean.conditions.mode, 'all');
  assert.equal(clean.conditions.items[0].op, '<=');
  assert.equal(clean.conditions.items[0].value, 9901);
  assert.equal(clean.guards.budgetCents, 0);
  assert.equal(clean.guards.autoMaxCents, PLAN_LIMITS.BUDGET_MAX_CENTS);
});

it('id 生成符合 PLyyyyMMddNNNN / PDyyyyMMddNNNN', () => {
  const ts = new Date(2026, 9, 10, 12, 0, 0).getTime();
  assert.match(planIdOf(ts, 1), /^PL202610100001$/);
  assert.match(planIdOf(ts, 42), /^PL202610100042$/);
  assert.match(pendingIdOf(ts, 7), /^PD202610100007$/);
});

it('computeNextRun：weekly / monthly / interval / once', () => {
  const wed9 = { kind: 'weekly', weekday: 3, hour: 9, monthDay: 1, everyDays: 7, leadDays: 0 };
  // 2026-10-10 是周六
  const from = new Date(2026, 9, 10, 12, 0, 0).getTime();
  const next = computeNextRun({ schedule: wed9, lastRunAt: null }, from);
  const d = new Date(next);
  assert.equal(d.getDay(), 3, '必须落在周三');
  assert.equal(d.getHours(), 9);
  assert.ok(next > from);
  // 再往后一周
  const after = computeNextRun({ schedule: wed9, lastRunAt: next }, next);
  assert.equal(after - next, 7 * DAY_MS);

  const monthly = computeNextRun({ schedule: { kind: 'monthly', monthDay: 20, hour: 8 }, lastRunAt: null }, from);
  assert.equal(new Date(monthly).getDate(), 20);
  assert.ok(monthly > from);

  const interval = computeNextRun({ schedule: { kind: 'interval', everyDays: 3, hour: 9 }, lastRunAt: null }, from);
  assert.ok(interval > from && interval - from <= 4 * DAY_MS, '间隔型下一次必须落在 3 天内');

  assert.equal(computeNextRun({ schedule: { kind: 'once', hour: 9 }, lastRunAt: null }, from), Infinity);
});

it('runWindow 与 isDue 遵循 leadDays 与宽限期', () => {
  const plan = {
    ...createEmptyPlan('u-1'),
    status: PLAN_STATUS.active,
    nextRunAt: 10 * DAY_MS,
    schedule: { kind: 'weekly', weekday: 3, monthDay: 1, everyDays: 7, hour: 9, leadDays: 2 },
  };
  const window = runWindow(plan);
  assert.equal(window.start, 8 * DAY_MS);
  assert.equal(window.end, 10 * DAY_MS + PLAN_LIMITS.GRACE_DAYS * DAY_MS);
  assert.equal(isDue(plan, 8 * DAY_MS - 1), false);
  assert.equal(isDue(plan, 8 * DAY_MS), true);
  assert.equal(isDue(plan, 20 * DAY_MS), true, '过期也应视为待跑（交给补跑处理）');
  assert.equal(isDue({ ...plan, status: PLAN_STATUS.paused }, 20 * DAY_MS), false);
});

it('文案：条件与周期描述可读', () => {
  assert.equal(conditionText({ kind: 'price', op: '<=', value: 9900 }), '到手价 ≤ ¥99');
  assert.equal(conditionText({ kind: 'stock', op: 'in_stock' }), '库存 / 到货：有货即可');
  assert.equal(conditionText({ kind: 'rating', op: '>=', value: 95 }), '评分（好评率） ≥ 95%');
  assert.equal(conditionText({ kind: 'sinceLastPurchase', op: '>=', value: 20 }), '距上次采购满 20 天');
  assert.equal(
    scheduleText({ schedule: { kind: 'weekly', weekday: 3, monthDay: 1, everyDays: 7, hour: 9, leadDays: 2 } }),
    '每周三 09:00 · 提前 2 天检查',
  );
});

group('市场演化（core/market.js）—— 确定性是硬要求');

it('同一天同一商品两次求值完全相同（可重算、无状态）', () => {
  for (const day of [0, 1, 7, 33, 120]) {
    const a = marketSnapshot(PRODUCT, { day, specId: SPEC });
    const b = marketSnapshot(PRODUCT, { day, specId: SPEC });
    assert.deepEqual(a, b);
  }
});

it('不同天会变（否则条件永远无法被逼到 true）', () => {
  const prices = new Set();
  const stocks = new Set();
  for (let day = 0; day < 60; day += 1) {
    const snapshot = marketSnapshot(PRODUCT, { day, specId: SPEC });
    prices.add(snapshot.priceCents);
    stocks.add(snapshot.stock);
  }
  assert.ok(prices.size >= 20, '60 天内价格应有足够波动，实际 ' + prices.size);
  assert.ok(stocks.size >= 10, '60 天内库存应有足够波动，实际 ' + stocks.size);
  assert.ok([...stocks].some((value) => value === 0), '60 天内必须出现过缺货日（到货提醒场景）');
});

it('价格上下界受控：不低于目录价 55%，不高于划线价', () => {
  for (let day = 0; day < 200; day += 1) {
    const s = marketSnapshot(PRODUCT, { day, specId: SPEC });
    assert.ok(s.priceCents <= s.originPriceCents, '不得高于划线价');
    assert.ok(s.priceCents >= Math.floor(PRODUCT.priceCents * 0.55), '不得低于目录价 55%');
    assert.ok(s.inStock === (s.stock > 0));
  }
});

it('规格差价恰好等于规格差价（同商品不同规格的演化一致）', () => {
  for (const day of [0, 5, 40]) {
    const small = marketSnapshot(PRODUCT, { day, specId: 's-2jin' });
    const large = marketSnapshot(PRODUCT, { day, specId: 's-5jin' });
    assert.equal(large.priceCents - small.priceCents, 13000, 'day=' + day);
    assert.equal(large.originPriceCents - small.originPriceCents, 13000, 'day=' + day);
  }
});

it('评价数随计划时钟单调增长', () => {
  let previous = -1;
  for (let day = 0; day < 40; day += 1) {
    const value = marketSnapshot(PRODUCT, { day, specId: SPEC }).reviewCount;
    assert.ok(value > previous, 'day=' + day + ' 评价数应递增');
    previous = value;
  }
});

it('priceSeries 返回连续日序列；hashCode/rand01 稳定且落在 [0,1)', () => {
  const series = priceSeries(PRODUCT, { day: 20, days: 14, specId: SPEC });
  assert.equal(series.length, 14);
  assert.deepEqual(series.map((item) => item.day), Array.from({ length: 14 }, (_, index) => index + 7));
  assert.equal(hashCode('p-1001#s-2jin'), hashCode('p-1001#s-2jin'));
  for (let salt = 0; salt < 50; salt += 1) {
    const value = rand01(12345, salt);
    assert.ok(value >= 0 && value < 1);
  }
});

it('时钟：clockNow / clockDayOf 与 baseTs 一致', () => {
  const base = new Date(2026, 9, 10, 0, 0, 0, 0).getTime();
  const clock = createClock(base, 0);
  assert.equal(clockNow(clock), base);
  assert.equal(clockNow({ ...clock, day: 3 }), base + 3 * DAY_MS);
  assert.equal(clockDayOf(base + 3 * DAY_MS + 5000, base), 3);
});

group('触发引擎（core/plan-engine.js）');

const makeContext = (overrides = {}) => {
  const market = overrides.market || marketSnapshot(PRODUCT, { day: 0, specId: SPEC });
  const plan = overrides.plan || { ...createEmptyPlan('u-1'), id: 'PL1', name: '每周囤米', productId: PRODUCT.id, specId: SPEC, qty: 2 };
  return { nowTs: 0, day: 0, baseTs: 0, product: PRODUCT, market, plan, lastPurchasedAt: null, ...overrides };
};

it('六种条件都能正确求值', () => {
  const context = makeContext({
    market: { priceCents: 9900, stock: 8, inStock: true, rating: 98, reviewCount: 900 },
    lastPurchasedAt: -10 * DAY_MS,
    plan: { ...createEmptyPlan('u-1'), nextRunAt: 2 * DAY_MS },
    nowTs: 0,
  });
  assert.equal(evaluateCondition({ kind: 'price', op: '<=', value: 9900 }, context).ok, true);
  assert.equal(evaluateCondition({ kind: 'price', op: '<', value: 9900 }, context).ok, false);
  assert.equal(evaluateCondition({ kind: 'price', op: '<=', value: 9899 }, context).ok, false);
  assert.equal(evaluateCondition({ kind: 'stock', op: '>=', value: 8 }, context).ok, true);
  assert.equal(evaluateCondition({ kind: 'stock', op: '>=', value: 9 }, context).ok, false);
  assert.equal(evaluateCondition({ kind: 'stock', op: 'in_stock' }, context).ok, true);
  assert.equal(evaluateCondition({ kind: 'rating', op: '>=', value: 98 }, context).ok, true);
  assert.equal(evaluateCondition({ kind: 'reviewCount', op: '>=', value: 900 }, context).ok, true);
  assert.equal(evaluateCondition({ kind: 'reviewCount', op: '>=', value: 901 }, context).ok, false);
  assert.equal(evaluateCondition({ kind: 'sinceLastPurchase', op: '>=', value: 10 }, context).ok, true);
  assert.equal(evaluateCondition({ kind: 'sinceLastPurchase', op: '>=', value: 11 }, context).ok, false);
  assert.equal(evaluateCondition({ kind: 'leadDays', op: '<=', value: 2 }, context).ok, true);
  assert.equal(evaluateCondition({ kind: 'leadDays', op: '<=', value: 1 }, context).ok, false);
});

it('从未采购过时「距上次采购满 N 天」成立；缺货时 in_stock 不成立', () => {
  const context = makeContext({ market: { priceCents: 100, stock: 0, inStock: false, rating: 90, reviewCount: 10 } });
  assert.equal(evaluateCondition({ kind: 'sinceLastPurchase', op: '>=', value: 999 }, context).ok, true);
  assert.equal(evaluateCondition({ kind: 'stock', op: 'in_stock' }, context).ok, false);
});

it('all / any 组合与空条件', () => {
  const context = makeContext({ market: { priceCents: 5000, stock: 3, inStock: true, rating: 90, reviewCount: 10 } });
  const planAll = { conditions: { mode: 'all', items: [{ kind: 'price', op: '<=', value: 6000 }, { kind: 'stock', op: '>=', value: 5 }] } };
  const planAny = { conditions: { mode: 'any', items: [{ kind: 'price', op: '<=', value: 6000 }, { kind: 'stock', op: '>=', value: 5 }] } };
  assert.equal(evaluateConditions(planAll, context).ok, false);
  assert.equal(evaluateConditions(planAny, context).ok, true);
  assert.equal(evaluateConditions({ conditions: { mode: 'all', items: [] } }, context).ok, true, '无条件 = 成立');
});

it('决策优先级：暂停 → 缺货 → 条件不满足 → 超预算 → 自动 → 待确认', () => {
  const base = { ...createEmptyPlan('u-1'), id: 'PL1', name: 'x', qty: 2, action: PLAN_ACTION.auto, guards: { budgetCents: 50000, autoMaxCents: 20000 } };
  const inStock = { priceCents: 9000, stock: 10, inStock: true, rating: 98, reviewCount: 100 };
  const run = (plan, market, unit = 9000) => decide({ plan, context: makeContext({ plan, market }), unitPriceCents: unit });

  assert.equal(run({ ...base, status: PLAN_STATUS.paused }, inStock).skipReason, 'paused');
  assert.equal(run(base, { ...inStock, inStock: false, stock: 0 }).skipReason, 'out-of-stock');
  assert.equal(
    run({ ...base, conditions: { mode: 'all', items: [{ kind: 'price', op: '<=', value: 1000 }] } }, inStock).skipReason,
    'condition-unmet',
  );
  assert.equal(run({ ...base, guards: { budgetCents: 10000, autoMaxCents: 0 } }, inStock).skipReason, 'budget-exceeded');
  assert.equal(run(base, inStock).action, 'auto');
  assert.equal(run({ ...base, action: PLAN_ACTION.confirm }, inStock).action, 'confirm');
  assert.equal(run({ ...base, guards: { budgetCents: 50000, autoMaxCents: 10000 } }, inStock).action, 'confirm', '超自动上限降级为待确认');
});

it('planCycle 补跑：逐周期推进且用该周期当日的市场快照', () => {
  const plan = {
    ...createEmptyPlan('u-1'),
    id: 'PL2',
    name: '每周囤米',
    qty: 1,
    status: PLAN_STATUS.active,
    action: PLAN_ACTION.auto,
    guards: { budgetCents: 0, autoMaxCents: 0 },
    schedule: { kind: 'interval', everyDays: 7, hour: 9, leadDays: 0, weekday: 3, monthDay: 1 },
    nextRunAt: 0,
    lastRunAt: null,
    lastPurchasedAt: null,
  };
  const baseTs = 0;
  const seenDays = [];
  const cycle = planCycle(plan, {
    nowTs: 22 * DAY_MS,
    baseTs,
    product: PRODUCT,
    marketAt: (day) => {
      seenDays.push(day);
      return marketSnapshot(PRODUCT, { day, specId: SPEC });
    },
  });
  assert.equal(cycle.decisions.length, 4, '第 0/7/14/21 天四个周期点都应被补跑');
  assert.deepEqual(seenDays, [0, 7, 14, 21], '每个周期必须使用自己那天的快照');
  assert.ok(cycle.nextRunAt > 22 * DAY_MS, '补跑结束后下一次应落在未来');
  assert.equal(cycle.lastPurchasedAt, cycle.decisions[cycle.decisions.length - 1].nextRunAt);

  // 消费者保障：待确认（confirm）在用户确认前不推进 lastPurchasedAt（不视同已购），但仍推进周期
  const confirmPlan = { ...plan, action: PLAN_ACTION.confirm, guards: { budgetCents: 0, autoMaxCents: 0 } };
  const pendingCycle = planCycle(confirmPlan, {
    nowTs: 8 * DAY_MS,
    baseTs,
    product: PRODUCT,
    marketAt: (day) => marketSnapshot(PRODUCT, { day, specId: SPEC }),
  });
  assert.ok(pendingCycle.decisions.length >= 2, '待确认档同样逐周期评估');
  assert.ok(pendingCycle.decisions.every((item) => item.action === 'confirm'));
  assert.equal(pendingCycle.lastPurchasedAt, null, '待确认未确认前不得推进 lastPurchasedAt');
  assert.ok(pendingCycle.nextRunAt > 8 * DAY_MS, 'generate 待确认后仍应推进到下一周期');
});

it('duePlans 只挑出到点且未暂停的任务', () => {
  const active = { ...createEmptyPlan('u-1'), id: 'a', status: PLAN_STATUS.active, nextRunAt: 0, schedule: { kind: 'weekly', weekday: 3, monthDay: 1, everyDays: 7, hour: 9, leadDays: 0 } };
  const future = { ...active, id: 'b', nextRunAt: 30 * DAY_MS };
  const paused = { ...active, id: 'c', status: PLAN_STATUS.paused };
  const listed = duePlans([active, future, paused], 1000).map((plan) => plan.id);
  assert.deepEqual(listed, ['a']);
});

/* ==================== api 端到端 ==================== */

group('api 端到端（假 localStorage + 真实 mock-api 种子数据）');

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
const planApiModule = await import('../src/js/api/plan-api.js');
const planApi = planApiModule.default;
const { local: localStore } = await import('../src/js/api/storage.js');

await itAsync('登录演示账号并建表', async () => {
  const seed = api.bootstrap();
  assert.equal(seed.seeded, true);
  const login = await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: true });
  assert.equal(login.ok, true, '演示账号应可登录');
});

await itAsync('未登录时定期购接口一律返回 UNAUTHORIZED，且不写数据', async () => {
  const saved = fakeLocal.getItem('sxg:session');
  fakeLocal.removeItem('sxg:session');
  fakeSession.removeItem('sxg:session');
  const result = await planApi.getOverview();
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'UNAUTHORIZED');
  const created = await planApi.savePlan({ name: 'x', productId: 'p-1001', specId: SPEC, qty: 1 });
  assert.equal(created.ok, false);
  assert.equal(fakeLocal.getItem('sxg:plans:u-13800138000'), null, '未登录不得写入任务');
  fakeLocal.setItem('sxg:session', saved);
});

let createdPlanId = '';

await itAsync('新建任务：默认状态 active、写入 sxg:plans:{userId}、下一次执行时刻已算出', async () => {
  const result = await planApi.savePlan({
    name: '每周囤米',
    productId: 'p-1001',
    specId: 's-5jin',
    qty: 2,
    schedule: { kind: 'weekly', weekday: 3, monthDay: 1, everyDays: 7, hour: 9, leadDays: 2 },
    conditions: { mode: 'all', items: [createCondition('price', { op: '<=', value: 20000 })] },
    action: PLAN_ACTION.auto,
    guards: { budgetCents: 50000, autoMaxCents: 30000 },
  });
  assert.equal(result.ok, true, result.error && result.error.message);
  createdPlanId = result.data.plan.id;
  assert.match(createdPlanId, /^PL\d{12}$/);
  assert.equal(result.data.plan.status, PLAN_STATUS.active);
  assert.ok(result.data.plan.nextRunAt > 0);
  assert.equal(result.data.plan.specId, 's-5jin');
  const stored = localStore.get('sxg:plans:u-13800138000', []);
  assert.equal(stored.length, 1, '必须真的落库');
  assert.equal(stored[0].userId, 'u-13800138000');
});

await itAsync('非法任务被拦住且不落库（数量 0 / 名称过短 / 阈值非数）', async () => {
  const before = localStore.get('sxg:plans:u-13800138000', []).length;
  assert.equal((await planApi.savePlan({ name: '米', productId: 'p-1001', specId: SPEC, qty: 1 })).ok, false);
  assert.equal((await planApi.savePlan({ name: '每周囤米', productId: 'p-1001', specId: SPEC, qty: 0 })).ok, false);
  assert.equal((await planApi.savePlan({ name: '每周囤米', productId: '不存在的商品', specId: SPEC, qty: 1 })).ok, false);
  assert.equal(localStore.get('sxg:plans:u-13800138000', []).length, before, '非法请求不得改变任务数');
});

await itAsync('编辑任务会重算下一次执行时刻；暂停 / 恢复可用', async () => {
  const before = await planApi.getPlan(createdPlanId);
  const edited = await planApi.savePlan({ ...before.data.raw, name: '每周囤米 5kg', schedule: { ...before.data.raw.schedule, weekday: 5 } });
  assert.equal(edited.ok, true);
  assert.equal(new Date(edited.data.plan.nextRunAt).getDay(), 5, '改周期后必须重算到周五');
  const paused = await planApi.setPlanStatus(createdPlanId, PLAN_STATUS.paused);
  assert.equal(paused.data.plan.status, PLAN_STATUS.paused);
  const resumed = await planApi.setPlanStatus(createdPlanId, PLAN_STATUS.active);
  assert.equal(resumed.data.plan.status, PLAN_STATUS.active);
});

await itAsync('试算不落库、不产生订单', async () => {
  const ordersBefore = localStore.get('sxg:orders:u-13800138000', []).length;
  const draft = {
    productId: 'p-1001',
    specId: SPEC,
    qty: 2,
    name: '试算',
    schedule: { kind: 'interval', everyDays: 1, hour: 9, leadDays: 0, weekday: 3, monthDay: 1 },
    conditions: { mode: 'all', items: [{ kind: 'price', op: '<=', value: 1 }] },
    action: PLAN_ACTION.auto,
    guards: { budgetCents: 0, autoMaxCents: 0 },
  };
  const result = await planApi.simulate(draft);
  assert.equal(result.ok, true);
  assert.equal(result.data.decision.skipReason, 'condition-unmet');
  assert.equal(localStore.get('sxg:orders:u-13800138000', []).length, ordersBefore);
});

await itAsync('计划时钟：可推进、可重置，推进后立即检查', async () => {
  const reset = await planApi.resetClock();
  assert.equal(reset.data.clock.day, 0);
  const advanced = await planApi.advanceClock(3);
  assert.equal(advanced.data.clock.day, 3);
  assert.ok(advanced.data.ranCheck, '推进后必须跑一次检查');
  await planApi.resetClock();
});

await itAsync('【关键证据链】阈值闸门 假 → 真：条件不满足不下单，推进到价格达标当天自动下单', async () => {
  await planApi.resetClock();
  // 用真实商品目录里的一条商品，按本地 mock 目录取真实字段
  const product = localStore.get('sxg:products', []).find((item) => item.id === 'p-1004');
  assert.ok(product, '演示目录应包含 p-1004');
  const specId = (product.specs && product.specs[0] && product.specs[0].id) || '';
  // 计划保价口径：成交/条件求值单价 = min(市场模拟价, 当期目录/规格价)
  const catalogPrice = product.priceCents + (((product.specs || []).find((item) => item.id === specId) || {}).priceDeltaCents || 0);
  const priceAt = (day) => protectedUnitPriceCents(marketSnapshot(product, { day, specId }).priceCents, catalogPrice);
  const threshold = priceAt(0) - 100; // 比第 0 天低 1 元：第 0 天必定不满足

  // 先清空本账号的任务与订单，保证证据链干净
  localStore.set('sxg:plans:u-13800138000', []);
  localStore.set('sxg:orders:u-13800138000', []);
  localStore.set('sxg:plan-logs:u-13800138000', []);
  localStore.set('sxg:plan-pending:u-13800138000', []);

  const created = await planApi.savePlan({
    name: '降价再买 · 抽纸',
    productId: product.id,
    specId,
    qty: 1,
    schedule: { kind: 'interval', everyDays: 1, hour: 9, leadDays: 0, weekday: 3, monthDay: 1 },
    conditions: { mode: 'all', items: [{ kind: 'price', op: '<=', value: threshold }] },
    action: PLAN_ACTION.auto,
    guards: { budgetCents: 0, autoMaxCents: 0 },
  });
  assert.equal(created.ok, true, created.error && created.error.message);

  // 闸门为假：第 0 天检查一次，必须不产生订单
  const firstCheck = await planApi.runCheck({});
  assert.equal(firstCheck.ok, true);
  assert.equal(firstCheck.data.executed.length, 0, '条件不满足时不得下单');
  assert.ok(
    firstCheck.data.logs.some((log) => log.outcome === 'condition-unmet'),
    '必须留下「条件未满足」的记录，而不是静默跳过',
  );
  assert.equal(localStore.get('sxg:orders:u-13800138000', []).length, 0);

  // 找出价格首次跌破阈值的那一天
  let crossingDay = -1;
  for (let day = 1; day <= 60; day += 1) {
    if (priceAt(day) <= threshold) {
      crossingDay = day;
      break;
    }
  }
  assert.ok(crossingDay > 0, '60 天内价格必须能跌破阈值（否则闸门无法被逼到 true）');

  // 一天一天推进：达标之前必须一笔订单都没有
  let firstOrderDay = -1;
  for (let day = 0; day <= crossingDay; day += 1) {
    if (day > 0) await planApi.advanceClock(1);
    const orders = localStore.get('sxg:orders:u-13800138000', []);
    if (orders.length && firstOrderDay < 0) firstOrderDay = (await planApi.getClock()).data.day;
  }
  assert.equal(firstOrderDay, crossingDay, '订单必须恰好出现在价格首次达标的第 ' + crossingDay + ' 天');
  const orders = localStore.get('sxg:orders:u-13800138000', []);
  assert.equal(orders.length, 1);
  assert.equal(orders[0].status, 'paid');
  assert.equal(orders[0].source.type, 'plan');
  assert.equal(orders[0].source.planName, '降价再买 · 抽纸');
  assert.equal(orders[0].totalCents, priceAt(crossingDay), '订单金额必须等于该周期当日的保价成交价 min(市价, 目录价)');
  const logs = localStore.get('sxg:plan-logs:u-13800138000', []);
  assert.ok(logs.some((log) => log.outcome === 'auto-ordered' && log.orderId === orders[0].id), '必须留下自动下单记录');
});

await itAsync('待确认档：生成待确认采购单 → 确认后转订单 → 忽略后不再出现', async () => {
  await planApi.resetClock();
  localStore.set('sxg:plans:u-13800138000', []);
  localStore.set('sxg:orders:u-13800138000', []);
  localStore.set('sxg:plan-pending:u-13800138000', []);
  const created = await planApi.savePlan({
    name: '牛奶常购（待确认）',
    productId: 'p-1001',
    specId: 's-2jin',
    qty: 3,
    schedule: { kind: 'interval', everyDays: 30, hour: 9, leadDays: 0, weekday: 3, monthDay: 1 },
    conditions: { mode: 'all', items: [] },
    action: PLAN_ACTION.confirm,
    guards: { budgetCents: 0, autoMaxCents: 0 },
  });
  assert.equal(created.ok, true);
  const check = await planApi.runCheck({});
  assert.equal(check.data.pendings.length, 1, '无条件 + 待确认 → 应立即生成待确认采购单');
  const pendingId = check.data.pendings[0].id;
  assert.match(pendingId, /^PD\d{12}$/);
  assert.equal(localStore.get('sxg:orders:u-13800138000', []).length, 0, '待确认不得直接产生订单');
  // 消费者保障：未确认前不推进 lastPurchasedAt / runCount，不视同已购；待确认单带 7 天有效期
  const rawAfterPending = localStore.get('sxg:plans:u-13800138000', []).find((item) => item.id === created.data.plan.id);
  assert.equal(rawAfterPending.lastPurchasedAt, null, '生成待确认单不得推进 lastPurchasedAt（未确认不视同已购）');
  assert.equal(rawAfterPending.runCount || 0, 0, '待确认不得计入自动购买次数');
  const storedPending = localStore.get('sxg:plan-pending:u-13800138000', []).find((item) => item.id === pendingId);
  assert.equal(PENDING_TTL_DAYS, 7);
  assert.equal(PENDING_TTL_MS, 7 * DAY_MS);
  assert.ok(storedPending.createdAt > 0, '待确认单必须记录生成时刻 createdAt');
  assert.equal(storedPending.expiresAt, storedPending.createdAt + PENDING_TTL_MS, '待确认单必须带 7 天过期时刻');
  assert.equal(storedPending.unitPriceCents, Math.min(marketSnapshot(localStore.get('sxg:products', []).find((item) => item.id === 'p-1001'), { day: 0, specId: 's-2jin' }).priceCents, 9900), '待确认单单价同样受计划保价约束');

  const overview = await planApi.getOverview();
  assert.equal(overview.data.stats.pendingCount, 1);
  assert.equal(overview.data.pending.length, 1);

  const confirmed = await planApi.confirmPending(pendingId);
  assert.equal(confirmed.ok, true, confirmed.error && confirmed.error.message);
  assert.equal(confirmed.data.order.source.planId, created.data.plan.id);
  assert.equal(confirmed.data.order.itemsCount, 3);
  assert.equal(localStore.get('sxg:orders:u-13800138000', []).length, 1, '确认后必须生成订单');
  assert.equal((await planApi.getOverview()).data.stats.pendingCount, 0, '确认后该单不再待确认');
  const rawAfterConfirm = localStore.get('sxg:plans:u-13800138000', []).find((item) => item.id === created.data.plan.id);
  assert.equal(rawAfterConfirm.lastPurchasedAt, storedPending.at, '确认成功后才推进 lastPurchasedAt');
  assert.equal(rawAfterConfirm.runCount, 1, '确认成功后才计入购买次数');
  assert.equal(rawAfterConfirm.autoOrderCount || 0, 0, '确认待确认单不计入自动下单次数（资格口径）');

  // 忽略路径：下一个周期应再次生成待确认单
  const advanced = await planApi.advanceClock(30);
  assert.ok(advanced.data.ranCheck, '推进时钟必须顺带跑一次检查');
  assert.ok(advanced.data.ranCheck.pendings.length >= 1, '下一个周期应再次生成待确认单');
  const dismissed = await planApi.dismissPending(advanced.data.ranCheck.pendings[0].id);
  assert.equal(dismissed.ok, true);
  assert.equal((await planApi.getOverview()).data.pending.length, 0);
});

await itAsync('预算闸门：超预算不下单；自动上限内降级为待确认', async () => {
  await planApi.resetClock();
  localStore.set('sxg:plans:u-13800138000', []);
  localStore.set('sxg:orders:u-13800138000', []);
  localStore.set('sxg:plan-pending:u-13800138000', []);
  const common = {
    productId: 'p-1001',
    specId: 's-2jin',
    qty: 1,
    schedule: { kind: 'interval', everyDays: 30, hour: 9, leadDays: 0, weekday: 3, monthDay: 1 },
    conditions: { mode: 'all', items: [] },
  };
  assert.equal((await planApi.savePlan({ ...common, name: '超预算任务', action: PLAN_ACTION.auto, guards: { budgetCents: 1, autoMaxCents: 0 } })).ok, true);
  const over = await planApi.runCheck({});
  assert.equal(over.data.executed.length, 0, '超预算不得下单');
  assert.equal(localStore.get('sxg:orders:u-13800138000', []).length, 0);
  const logs = localStore.get('sxg:plan-logs:u-13800138000', []);
  assert.ok(logs.some((log) => log.message.includes('预算')), '必须写明因预算跳过');

  localStore.set('sxg:plans:u-13800138000', []);
  await planApi.savePlan({ ...common, name: '小额自动任务', action: PLAN_ACTION.auto, guards: { budgetCents: 0, autoMaxCents: 1 } });
  const downgraded = await planApi.runCheck({});
  assert.equal(downgraded.data.executed.length, 0);
  assert.equal(downgraded.data.pendings.length, 1, '超过自动上限应降级为待确认');
});

await itAsync('一次性任务（指定日期）：按 offsetDays 到期 → 执行一次 → 自动置 done，不再重复下单', async () => {
  await planApi.resetClock();
  localStore.set('sxg:plans:u-13800138000', []);
  localStore.set('sxg:orders:u-13800138000', []);
  localStore.set('sxg:plan-pending:u-13800138000', []);
  // 归一化必须保留 offsetDays（回归：曾经被白名单丢掉，导致「指定日期」退化成「今天」）
  assert.equal(normalizePlan({ ...createEmptyPlan('u-1'), schedule: { kind: 'once', offsetDays: 5, hour: 9 } }).schedule.offsetDays, 5);
  assert.equal(
    validatePlan({ ...createEmptyPlan('u-1'), name: '一次性任务', productId: 'p-1001', specId: SPEC, qty: 1, schedule: { kind: 'once', offsetDays: 400, hour: 9 } }).field,
    'schedule.offsetDays',
  );

  const created = await planApi.savePlan({
    name: '一次性 · 指定三天后',
    productId: 'p-1001',
    specId: 's-2jin',
    qty: 1,
    schedule: { kind: 'once', offsetDays: 3, hour: 0, leadDays: 0, weekday: 3, monthDay: 1, everyDays: 7 },
    conditions: { mode: 'all', items: [] },
    action: PLAN_ACTION.auto,
    guards: { budgetCents: 0, autoMaxCents: 0 },
  });
  assert.equal(created.ok, true, created.error && created.error.message);
  const clock = (await planApi.getClock()).data;
  assert.equal(created.data.plan.nextRunAt, clock.clock.baseTs + 3 * 86400000, '指定日期应落在第 3 天');

  // 第 2 天：还没到期，不得下单
  await planApi.advanceClock(2);
  assert.equal(localStore.get('sxg:orders:u-13800138000', []).length, 0, '未到期不得下单');

  // 第 3 天：到期执行
  const advance = await planApi.advanceClock(1);
  assert.ok(advance.data.ranCheck, '推进后必须跑检查');
  assert.equal(localStore.get('sxg:orders:u-13800138000', []).length, 1, '到期必须正好下一单');
  const after = await planApi.getPlan(created.data.plan.id);
  assert.equal(after.data.plan.status, 'done', '一次性任务执行后应自动完成');
  assert.equal(after.data.plan.nextRunAt, null, '完成后不得留下一次执行时刻');

  // 再推进 10 天：不得重复下单
  await planApi.advanceClock(10);
  assert.equal(localStore.get('sxg:orders:u-13800138000', []).length, 1, '一次性任务不得重复下单');
});

await itAsync('概览：统计与采购日历与任务一致', async () => {
  await planApi.resetClock();
  localStore.set('sxg:plans:u-13800138000', []);
  localStore.set('sxg:plan-pending:u-13800138000', []);
  await planApi.savePlan({
    name: '每周三囤纸',
    productId: 'p-1001',
    specId: 's-2jin',
    qty: 2,
    schedule: { kind: 'weekly', weekday: 3, hour: 9, leadDays: 1, monthDay: 1, everyDays: 7 },
    conditions: { mode: 'all', items: [] },
    action: PLAN_ACTION.confirm,
    guards: { budgetCents: 0, autoMaxCents: 0 },
  });
  const overview = await planApi.getOverview();
  assert.equal(overview.data.stats.activeCount, 1);
  assert.ok(overview.data.calendar.length >= 28 && overview.data.calendar.length <= 31, '日历必须覆盖当月每一天');
  assert.ok(overview.data.calendar.some((slot) => slot.items.length > 0), '当月必须至少有一个计划点');
  assert.ok(overview.data.stats.monthPlannedCount >= 1);
  assert.ok(overview.data.stats.monthPlannedCents > 0);
  assert.equal(overview.data.calendar.filter((slot) => slot.status === 'today').length, 1, '有且仅有一天是今天');
});

await itAsync('日历不会把计划点回推到任务创建之前（幽灵计划点回归）', async () => {
  await planApi.resetClock();
  localStore.set('sxg:plans:u-13800138000', []);
  const created = await planApi.savePlan({
    name: '间隔型回推测试',
    productId: 'p-1001',
    specId: 's-2jin',
    qty: 1,
    schedule: { kind: 'interval', everyDays: 2, hour: 9, leadDays: 0, weekday: 3, monthDay: 1 },
    conditions: { mode: 'all', items: [] },
    action: PLAN_ACTION.confirm,
    guards: { budgetCents: 0, autoMaxCents: 0 },
  });
  assert.equal(created.ok, true);
  const overview = await planApi.getOverview();
  const createdMidnight = new Date(created.data.plan.createdAt);
  createdMidnight.setHours(0, 0, 0, 0);
  const withItems = overview.data.calendar.filter((slot) => slot.items.length);
  assert.ok(withItems.length > 0, '本月应至少有一个计划点');
  assert.ok(
    withItems.every((slot) => slot.ts >= createdMidnight.getTime()),
    '出现早于任务创建日的计划点：' + withItems[0].dateText,
  );
  // 周任务同样不得回推：创建日之前的格子必须为空
  localStore.set('sxg:plans:u-13800138000', []);
  const weekly = await planApi.savePlan({
    name: '每周型回推测试',
    productId: 'p-1001',
    specId: 's-2jin',
    qty: 1,
    schedule: { kind: 'weekly', weekday: 3, hour: 9, leadDays: 2, monthDay: 1, everyDays: 7 },
    conditions: { mode: 'all', items: [] },
    action: PLAN_ACTION.confirm,
    guards: { budgetCents: 0, autoMaxCents: 0 },
  });
  const weeklyOverview = await planApi.getOverview();
  const weeklyFloor = new Date(weekly.data.plan.createdAt);
  weeklyFloor.setHours(0, 0, 0, 0);
  assert.ok(
    weeklyOverview.data.calendar.filter((slot) => slot.items.length).every((slot) => slot.ts >= weeklyFloor.getTime()),
    '周任务的计划点被回推到创建日之前',
  );
});

await itAsync('商品详情页入口：recommendDraft 默认「无忧自动定期购」（无条件 + 每周 auto + 预算保护），addFromProduct 直接建任务', async () => {
  const products = localStore.get('sxg:products', []);
  for (const product of products) {
    const draft = planApiModule.recommendDraft(product.id);
    assert.ok(draft, product.id + ' 应产出草案');
    // 新口径：不再默认低价门槛——无条件（无筛选）+ 自动下单 + 每周 + 保留预算/自动上限保护
    assert.equal(draft.conditions.items.length, 0, product.id + ' 默认推荐不得带价格/库存等筛选条件');
    assert.equal(isUnconditionalConditions(draft.conditions), true, product.id + ' 默认推荐必须是无条件计划');
    assert.equal(draft.action, PLAN_ACTION.auto, product.id + ' 默认推荐动作为自动下单');
    assert.equal(draft.schedule.kind, 'weekly', product.id + ' 默认推荐周期为每周');
    assert.ok(draft.guards.budgetCents > 0 && draft.guards.autoMaxCents > 0 && draft.guards.autoMaxCents <= draft.guards.budgetCents, product.id + ' 必须保留预算/自动上限保护');
    assert.ok(draft.guards.autoMaxCents >= draft.product.catalogPriceCents, product.id + ' 自动上限至少覆盖 1 件目录价，保证保价范围内的自动下单不被误降级');
  }

  localStore.set('sxg:plans:u-13800138000', []);
  const added = await planApi.addFromProduct({ productId: 'p-1004' });
  assert.equal(added.ok, true);
  assert.equal(localStore.get('sxg:plans:u-13800138000', []).length, 1);
  assert.equal(added.data.plan.productId, 'p-1004');
  const storedAdded = localStore.get('sxg:plans:u-13800138000', [])[0];
  assert.equal(storedAdded.action, PLAN_ACTION.auto, '从商品加入的默认计划必须是自动下单');
  assert.equal(storedAdded.conditions.mode, 'none', '默认计划条件模式为 none（无条件）');
  assert.deepEqual(storedAdded.conditions.items, [], '默认计划不得写入低价门槛条件');
  assert.equal(storedAdded.schedule.kind, 'weekly');
});

await itAsync('删除任务：任务与其待确认单一起清理', async () => {
  await planApi.resetClock();
  localStore.set('sxg:plans:u-13800138000', []);
  localStore.set('sxg:plan-pending:u-13800138000', []);
  const created = await planApi.savePlan({
    name: '临时任务',
    productId: 'p-1001',
    specId: 's-2jin',
    qty: 1,
    schedule: { kind: 'interval', everyDays: 30, hour: 9, leadDays: 0, weekday: 3, monthDay: 1 },
    conditions: { mode: 'all', items: [] },
    action: PLAN_ACTION.confirm,
    guards: { budgetCents: 0, autoMaxCents: 0 },
  });
  await planApi.runCheck({});
  assert.equal((await planApi.getOverview()).data.pending.length, 1);
  const removed = await planApi.deletePlan(created.data.plan.id);
  assert.equal(removed.ok, true);
  assert.equal(localStore.get('sxg:plans:u-13800138000', []).length, 0);
  assert.equal((await planApi.getOverview()).data.pending.length, 0, '删除任务必须连带清掉它的待确认单');
  assert.equal((await planApi.savePlan({ ...created.data.plan, id: 'PL000000000000' })).ok, false, '编辑不存在的任务必须失败');
});

await itAsync('planCount 角标：进行中与待确认数量正确；暂停后不计入', async () => {
  await planApi.resetClock();
  localStore.set('sxg:plans:u-13800138000', []);
  localStore.set('sxg:plan-pending:u-13800138000', []);
  const created = await planApi.savePlan({
    name: '角标任务',
    productId: 'p-1001',
    specId: 's-2jin',
    qty: 1,
    schedule: { kind: 'weekly', weekday: 3, hour: 9, leadDays: 0, monthDay: 1, everyDays: 7 },
    conditions: { mode: 'all', items: [] },
    action: PLAN_ACTION.confirm,
    guards: { budgetCents: 0, autoMaxCents: 0 },
  });
  const before = await planApi.planCount();
  assert.equal(before.data.activeCount, 1);
  await planApi.setPlanStatus(created.data.plan.id, PLAN_STATUS.paused);
  const after = await planApi.planCount();
  assert.equal(after.data.activeCount, 0);
});

await itAsync('计划时钟与真实时钟解耦：推进时钟不改变商品的目录价', async () => {
  await planApi.resetClock();
  const product = localStore.get('sxg:products', []).find((item) => item.id === 'p-1001');
  const priceBefore = product.priceCents;
  await planApi.advanceClock(30, { runCheck: false });
  const after = localStore.get('sxg:products', []).find((item) => item.id === 'p-1001');
  assert.equal(after.priceCents, priceBefore, '市场演化不得写回 sxg:products');
  // task-12：时钟改为**按账号**键 `sxg:clock:<userId>`；旧全局键 `sxg:clock` 只作只读回退、不再被写。
  // 这里同时断「API 视角」与「存储视角」，避免只看一层（旧断言只看全局键，改键后会静默读到 undefined）。
  const me = 'u-13800138000';
  assert.equal((await planApi.getClock()).data.day, 30, 'API 视角：当前账号应推进到第 30 天');
  const mine = localStore.get('sxg:clock:' + me, null);
  assert.ok(mine && mine.day === 30, '存储视角：必须写在按账号键 sxg:clock:' + me + ' 上，实际 ' + JSON.stringify(mine));
  assert.equal(localStore.get('sxg:clock', null), null, '不得再写旧的全局时钟键');
  await planApi.resetClock();
});

await itAsync('存储键隔离：定期购只写自己的命名空间', async () => {
  const keys = Object.keys(fakeLocal.backing).filter((key) => key.startsWith('sxg:plan'));
  assert.ok(keys.every((key) => /^sxg:(plans:|plan-pending:|plan-logs:)/.test(key)), '不得越界写键：' + keys.join(','));
  assert.ok(!keys.some((key) => key === 'sxg:plans' || key === 'sxg:plan-pending'), '必须按账号隔离');
});


/* ================================================================
 * 定期购 × 批次规则（CR03-BATCH-BYPASS-01 回归）
 * ----------------------------------------------------------------
 * 背景（真实事故）：定期购自动下单曾经**自己走一条没有批次规则的旁路** ——
 * 批次已售罄时照样成交。修好之后仍然"全套绿"，因为 plan-check 与 factory-flow-sim
 * 从来没有覆盖过「售罄时跑定期购」这个场景。这一组就是补这个盲区。
 * ================================================================ */

group('定期购 × 批次售罄（旗舰路径必须和购物车走同一套批次规则）');

const SALE_BATCH_KEY = 'sxg:sale:batches';
const FACTORY_BATCH_KEY = 'sxg:factory:batches';
const PLAN_OWNER = 'u-13800138000';
const PREORDER_KEY = 'sxg:preorders:' + PLAN_OWNER;
const ORDERS_KEY = 'sxg:orders:' + PLAN_OWNER;
const CART_KEY = 'sxg:cart:' + PLAN_OWNER;
const RECEIVER = { name: '测试收货人', phone: '13800138000', address: '上海市浦东新区测试路 1 号' };

const ALWAYS_TRUE = { mode: 'all', items: [{ kind: 'price', op: '<=', value: 999999999 }] };

/** 清掉本账号的任务/订单/记录/预定，避免别的用例的残留干扰 */
function resetPlanOwnerState() {
  localStore.set(ORDERS_KEY, []);
  localStore.set('sxg:plans:' + PLAN_OWNER, []);
  localStore.set('sxg:plan-logs:' + PLAN_OWNER, []);
  localStore.set('sxg:plan-pending:' + PLAN_OWNER, []);
  localStore.set(PREORDER_KEY, []);
  localStore.set(CART_KEY, []);
}

/** 真实链路把一个规格的批次买光（购物车 → 下单），返回 { ok, remain } */
async function sellOutSpec(productId, specId) {
  await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: true });
  localStore.set(CART_KEY, []);
  const batches = localStore.get(SALE_BATCH_KEY, []);
  const batch = batches.find((item) => item && item.productId === productId && (item.specId || '') === specId);
  if (!batch) return { ok: false, reason: '没有该规格的种子批次' };
  const remain = Math.max(0, Number(batch.sellableQty) - Number(batch.soldQty || 0));
  if (remain <= 0) return { ok: true, remain: 0 };
  // addToCart 有单次数量上限，按 50 件一批买光（每批都真的下成一单）
  let left = remain;
  while (left > 0) {
    const chunk = Math.min(left, 50);
    localStore.set(CART_KEY, []);
    const add = await api.addToCart({ productId, specId, qty: chunk });
    if (!add.ok) return { ok: false, reason: 'addToCart(' + chunk + '):' + (add.error && add.error.code) };
    const order = await api.createOrder({ receiver: RECEIVER });
    if (!order.ok) return { ok: false, reason: 'createOrder:' + (order.error && order.error.code) };
    left -= chunk;
  }
  return { ok: true, remain };
}

await itAsync('【盲区补测】批次售罄时跑定期购：不下单、soldQty 逐字节不变、转 1 条 queued 预订单、preordered 计数一致', async () => {
  const { saleStateOf } = await import('../src/js/core/domain.js');
  await planApi.resetClock();
  resetPlanOwnerState();

  // —— 前置（必须真的售罄，否则整条用例就是空断言）——
  const target = { productId: 'p-1002', specId: 's-4box' };
  const sold = await sellOutSpec(target.productId, target.specId);
  assert.equal(sold.ok, true, '前置：买光批次失败 ' + (sold.reason || sold.error));
  const batchesAfterSale = localStore.get(SALE_BATCH_KEY, []);
  const stateAfterSale = saleStateOf({
    productId: target.productId,
    specId: target.specId,
    stock: 0,
    batches: batchesAfterSale.concat(localStore.get(FACTORY_BATCH_KEY, [])),
  });
  assert.equal(stateAfterSale.mode, 'sold-out', '前置：该规格必须真的处于售罄态，实际 ' + stateAfterSale.mode);

  // —— 建一个"必定触发"的自动任务，并把时钟拨到执行日 ——
  const created = await planApi.savePlan({
    name: '售罄也要买 · 盲区用例',
    productId: target.productId,
    specId: target.specId,
    qty: 2,
    schedule: { kind: 'interval', everyDays: 1, hour: 9, leadDays: 0, weekday: 3, monthDay: 1 },
    conditions: ALWAYS_TRUE,
    action: PLAN_ACTION.auto,
    guards: { budgetCents: 99999000, autoMaxCents: 99999000 },
  });
  assert.equal(created.ok, true, created.error && created.error.message);
  const planId = created.data.plan.id;
  await planApi.advanceClock(1, { runCheck: false });

  const ordersBefore = JSON.stringify(localStore.get(ORDERS_KEY, []));
  const saleBatchesBefore = JSON.stringify(localStore.get(SALE_BATCH_KEY, []));
  const factoryBatchesBefore = JSON.stringify(localStore.get(FACTORY_BATCH_KEY, []));
  const preordersBefore = localStore.get(PREORDER_KEY, []).length;

  const check = await planApi.runCheck({ planId });
  assert.equal(check.ok, true, check.error && check.error.message);

  // ① 不产生订单
  assert.equal(check.data.executed.length, 0, '售罄时不得产生订单（executed 应为空）');
  assert.equal(JSON.stringify(localStore.get(ORDERS_KEY, [])), ordersBefore, '订单表必须逐字节不变');
  // ② 零写入：两个域的批次都不许动
  assert.equal(JSON.stringify(localStore.get(SALE_BATCH_KEY, [])), saleBatchesBefore, 'sale 域 soldQty 必须逐字节不变');
  assert.equal(JSON.stringify(localStore.get(FACTORY_BATCH_KEY, [])), factoryBatchesBefore, 'factory 域逐字节不变');
  // ③ 转成 1 条 queued 预订单，且 planId 指回该计划
  const preorders = localStore.get(PREORDER_KEY, []);
  const createdPreorders = preorders.length - preordersBefore;
  // 计划引擎可能补跑多个周期（catch-up），所以这里断言"条数 === preordered 计数"，而不是写死 1；
  // 关键是：**每一条都必须是 queued 且指回本计划**，且一单都没成交。
  assert.ok(createdPreorders >= 1, '售罄时必须生成预订单，实际 ' + createdPreorders);
  const preorder = preorders[0];
  assert.equal(preorder.status, 'queued', '预订单状态必须是 queued，实际 ' + preorder.status);
  assert.equal(preorder.planId, planId, '预订单必须指回该定期购计划，实际 ' + preorder.planId);
  assert.equal(preorder.productId, target.productId);
  assert.equal(preorder.qty, 2, '预订单数量必须等于本次计划要买的数量');
  // ④ preordered 计数 === 预订单条数
  assert.equal(check.data.preordered, createdPreorders, 'runCheck 的 preordered 计数必须等于本次生成的预订单条数');
  const queuedCount = preorders.filter((item) => item.status === 'queued').length;
  assert.equal(check.data.preordered, queuedCount, 'preordered 计数必须与 queued 预订单条数一致');
  for (const item of preorders) {
    assert.equal(item.status, 'queued', '每条预订单都必须是 queued');
    assert.equal(item.planId, planId, '每条预订单都必须指回本计划');
  }
  // 留痕：日志里必须有 preordered 记录（不能静默转预定）
  assert.ok(check.data.logs.some((log) => log.outcome === 'preordered'), '必须留下 preordered 的执行记录');
  assert.equal(localStore.get(ORDERS_KEY, []).length, JSON.parse(ordersBefore).length, '订单条数必须与检查前一致（买光批次产生的订单不算在本检查里）');
});

await itAsync('【对照】有货时定期购正常成交：订单落库、soldQty 增量 = 本单件数、订单行带 batchIds', async () => {
  const { saleStateOf } = await import('../src/js/core/domain.js');
  await planApi.resetClock();
  resetPlanOwnerState();

  const target = { productId: 'p-1003', specId: 's-500g' };
  const batches = localStore.get(SALE_BATCH_KEY, []);
  const batch = batches.find((item) => item && item.productId === target.productId && (item.specId || '') === target.specId);
  assert.ok(batch, '前置：需要该规格的种子批次');
  const state = saleStateOf({
    productId: target.productId,
    specId: target.specId,
    stock: 0,
    batches: batches.concat(localStore.get(FACTORY_BATCH_KEY, [])),
  });
  assert.equal(state.mode, 'batch', '前置：该规格必须有在售批次，实际 ' + state.mode);

  const created = await planApi.savePlan({
    name: '有货正常买 · 对照组',
    productId: target.productId,
    specId: target.specId,
    qty: 3,
    schedule: { kind: 'interval', everyDays: 1, hour: 9, leadDays: 0, weekday: 3, monthDay: 1 },
    conditions: ALWAYS_TRUE,
    action: PLAN_ACTION.auto,
    guards: { budgetCents: 99999000, autoMaxCents: 99999000 },
  });
  assert.equal(created.ok, true, created.error && created.error.message);
  const planId = created.data.plan.id;
  await planApi.advanceClock(1, { runCheck: false });

  const soldBefore = Number(localStore.get(SALE_BATCH_KEY, []).find((item) => item.batchId === batch.batchId).soldQty || 0);
  const preordersBefore = localStore.get(PREORDER_KEY, []).length;
  const check = await planApi.runCheck({ planId });
  assert.equal(check.ok, true);
  assert.ok(check.data.executed.length >= 1, '有货时必须成交，实际 ' + check.data.executed.length);
  assert.equal(check.data.preordered, 0, '有货时不得转预定');
  const cycles = check.data.executed.length;

  const soldAfter = Number(localStore.get(SALE_BATCH_KEY, []).find((item) => item.batchId === batch.batchId).soldQty || 0);
  assert.equal(soldAfter - soldBefore, 3 * cycles,
    'soldQty 增量必须等于「本单件数 × 成交笔数」（before=' + soldBefore + ' after=' + soldAfter + ' 笔数=' + cycles + '）');
  const orders = localStore.get(ORDERS_KEY, []);
  assert.equal(orders.length, cycles, '订单条数必须等于成交笔数');
  assert.ok(orders.every((order) => order.status === 'paid'), '订单都应是已支付态');
  for (const order of orders) {
    assert.equal(order.source.planId, planId);
    const line = order.items[0];
    assert.ok(Array.isArray(line.batchIds) && line.batchIds.length, '定期购订单行也必须带 batchIds（与购物车同口径）');
    assert.deepEqual(line.batchIds, [batch.batchId], '订单行 batchIds 必须指向被扣减的那条批次');
  }
  assert.equal(localStore.get(PREORDER_KEY, []).length, preordersBefore, '有货时不得多出预订单');
});

/* ==================== 收尾 ==================== */

console.warn = warnBackup;
console.log('\n--------------------------------------------------');
if (failures.length) {
  console.log('✗ 定期购 CR-03 断言失败 ' + failures.length + ' 项 / 通过 ' + passed + ' 项');
  for (const failure of failures) console.log('  · [' + failure.section + '] ' + failure.title + '\n      ' + failure.message);
  process.exit(1);
}
console.log('✓ 定期购 CR-03 断言全部通过（' + passed + ' 项）');
process.exit(0);
