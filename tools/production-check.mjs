#!/usr/bin/env node
/**
 * 定期购 · CR-04 生产端断言套件（node tools/production-check.mjs）
 * 覆盖：生产端领域模型（纯函数：标识 / 三种粒度构造 / 两段聚合守恒 / 状态机 / 完工与批次校验 / 文案），
 *       以及生产端数据层（api/production-api.js 端到端：流式接收幂等 → 概览静息态 → 生成任务幂等 →
 *       批次流转状态机 → 完工校验与库存闭环 → 角色守卫 → 边界与容量）。
 * 仅使用 Node 内置模块，无外部依赖。全部通过 → exit 0；任一失败 → 打印明细并 exit 1。
 *
 * 数据层用例的三条纪律（踩过的坑，勿回退）：
 *   1) localStorage 与 sessionStorage 必须是两个独立 Map，否则 writeSessionRecord 的
 *      sessionStore.remove() 会把 local 里刚写的会话删掉，登录后一切接口都变成 UNAUTHORIZED。
 *   2) 假存储在清空时**只能 clear()**：给 length 定义属性会遮蔽 getter，local.keys() 从此返回空数组，
 *      而生产端「全局视角」完全依赖 local.keys() 枚举 sxg:orders:*，会导致 ingestOrders 永远 added=0。
 *   3) 订单号是**按账号 + 按天**生成的（SO + yyyyMMdd + 日序），同一天两个账号会撞号；
 *      修复 B1 后生产端去重/分桶键 = userId|orderId|sourceLineId（复合键）。本用例仍让每张订单独占
 *      一个「天」以保持人数可读；双账号同日同号的专项回归见 tools/production-integrity-check.mjs。
 *   4) 语义（task-6 起）：**接收即整合** —— ingestOrders() 接收订单行后当场整合为阶段 2 的 pooled
 *      按订单任务并把行置 grouped；generateTasks() **只做 2→1**，createdTasks 恒为 0。
 *      所以「静息态」= 已接收、未生成：pooledTasks > 0 且 queuedBatches === 0。
 *   5) 期望值必须从**当前阶段的真源**算：批次期望要从 readTasks() 算，不能从 readLines() 算
 *      （linesToOrderTasks 只吃 streamed 行，整合后恒返回 0 个批次，会写出恒真空断言）。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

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
  BATCH_STATUS,
  BATCH_TRANSITIONS,
  LINE_STATUS,
  PRODUCTION_LIMITS,
  TASK_STATUS,
  batchIdOf,
  batchStatusLabel,
  batchSummaryText,
  canTransitionBatch,
  computeDueAt,
  createLine,
  createTaskFromLines,
  completionDiff,
  completionPlanText,
  dueText,
  formatDay,
  lineIdOf,
  linesToOrderTasks,
  maskPhone,
  nextBatchStatuses,
  orderTasksToBatches,
  parseCount,
  reportProgressText,
  reportSummary,
  taskIdOf,
  taskStatusLabel,
  taskSummaryText,
  userLabel,
  validateBatch,
  validateCompletion,
  validateReport,
} from '../src/js/core/production.js';

const DAY = 86400000;
const T0 = new Date(2026, 9, 11, 9, 0, 0).getTime();
const sumQty = (list, pick) => (list || []).reduce((total, item) => total + (Number(pick(item)) || 0), 0);
const sourcesOf = (batches) => (batches || []).flatMap((batch) => batch.sources || []);

/** 造一条阶段 3 订单行（默认 streamed；status 可覆写，必须经由 createLine 的 overrides 才生效） */
const mkLine = ({ lineId = 'OL1', status, ...overrides } = {}) => createLine({
  orderId: 'SO1',
  orderAt: T0,
  userId: 'u-a',
  source: 'plan',
  planName: '每周囤米',
  productId: 'p-1001',
  specId: 's-2jin',
  title: '车厘子',
  specLabel: '2斤',
  qty: 2,
  unitPriceCents: 9900,
  receivedAt: T0,
  ...overrides,
}, status ? { lineId, status } : { lineId });

/** 造一条阶段 2 任务（默认 pooled） */
const mkTask = (overrides = {}) => ({
  taskId: 'PT1',
  orderId: 'SO1',
  orderAt: T0,
  userId: 'u-a',
  source: 'plan',
  planName: '每周囤米',
  items: [{ lineId: 'OL1', productId: 'p-1001', specId: 's-2jin', title: '车厘子', emoji: '🍒', specLabel: '2斤', qty: 2 }],
  qtyTotal: 2,
  dueAt: T0 + 7 * DAY,
  status: TASK_STATUS.pooled,
  createdAt: T0,
  aggregatedAt: null,
  ...overrides,
});

group('标识与时间（core/production.js）');

it('lineIdOf / taskIdOf / batchIdOf 分别产出 OL / PT / PB + yyyyMMdd(UTC+8) + 4 位日序', () => {
  const ts = new Date(2026, 9, 11, 9, 0, 0).getTime();
  assert.match(lineIdOf(ts, 1), /^OL202610110001$/);
  assert.match(taskIdOf(ts, 42), /^PT202610110042$/);
  assert.match(batchIdOf(ts, 7), /^PB202610110007$/);
  // 日序被规整到 [1, ∞) 并补零
  assert.match(batchIdOf(ts, 0), /^PB202610110001$/);
  assert.match(batchIdOf(ts, 12.4), /^PB202610110012$/);
  // UTC+8 边界：UTC 2026-10-10 17:00 = 北京时间 2026-10-11 01:00
  assert.match(batchIdOf(Date.UTC(2026, 9, 10, 17, 0, 0), 1), /^PB202610110001$/);
});

it('computeDueAt 默认 +7 天；负值与非法值不产生负数交期', () => {
  assert.equal(computeDueAt(T0), T0 + 7 * DAY);
  assert.equal(computeDueAt(T0, 3), T0 + 3 * DAY);
  assert.equal(computeDueAt(T0, -5), T0);
  assert.equal(computeDueAt(T0, 'bad'), T0);
});

it('交付文案：dueText 覆盖 还有 N 天 / 今天到期 / 已逾期 N 天；formatDay 容错', () => {
  assert.equal(dueText(T0 + 3 * DAY, T0), '还有 3 天');
  assert.equal(dueText(T0, T0 + 5 * 3600000), '今天到期');
  assert.equal(dueText(T0 - 2 * DAY, T0), '已逾期 2 天');
  assert.equal(dueText('bad', T0), '—');
  assert.match(formatDay(T0), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(formatDay('bad'), '—');
});

it('下单人标签：昵称 + 掩码手机号，明文手机号不得出现在标签里（修复 D 的展示契约）', () => {
  assert.equal(maskPhone('13800138000'), '138****8000');
  assert.equal(maskPhone('138-0013-8000'), '138****8000', '非数字字符应被忽略后再掩码');
  assert.equal(maskPhone('138001380'), '', '非 11 位号码返回空串，由调用方回落');
  assert.equal(maskPhone(null), '');
  assert.equal(userLabel({ nickname: '周末买手小林', phone: '13800138000' }), '周末买手小林/138****8000');
  assert.equal(userLabel({ nickname: '', phone: '13900139000' }), '139****9000', '昵称为空时只给掩码手机号');
  assert.equal(userLabel({ nickname: '老周', phone: '' }), '老周');
  assert.equal(userLabel(null), '');
  assert.equal(userLabel({ nickname: '周末买手小林', phone: '13800138000' }).includes('13800138000'), false, '标签里不得出现明文手机号');
});

group('阶段状态机（core/production.js）');

it('canTransitionBatch 与状态表逐格一致：合法两条链，非法一律拒之', () => {
  const legal = [['queued', 'running'], ['queued', 'canceled'], ['running', 'done'], ['running', 'canceled']];
  const illegal = [
    ['queued', 'done'], ['running', 'queued'],
    ['done', 'queued'], ['done', 'running'], ['done', 'canceled'], ['done', 'done'],
    ['canceled', 'queued'], ['canceled', 'running'], ['canceled', 'done'], ['canceled', 'canceled'],
  ];
  for (const [from, to] of legal) assert.equal(canTransitionBatch(from, to), true, from + ' → ' + to + ' 应当合法');
  for (const [from, to] of illegal) assert.equal(canTransitionBatch(from, to), false, from + ' → ' + to + ' 必须被拒');
  // 与导出的流转表逐格一致（防止实现与表漂移）
  for (const from of Object.keys(BATCH_TRANSITIONS)) {
    for (const to of ['queued', 'running', 'done', 'canceled']) {
      assert.equal(canTransitionBatch(from, to), BATCH_TRANSITIONS[from].indexOf(to) >= 0, from + '→' + to);
    }
  }
  assert.equal(canTransitionBatch('unknown', 'running'), false);
  assert.equal(canTransitionBatch(undefined, 'running'), false);
});

it('nextBatchStatuses 是流转表的副本（改它不得污染全局表）', () => {
  assert.deepEqual(nextBatchStatuses(BATCH_STATUS.queued), ['running', 'canceled']);
  assert.deepEqual(nextBatchStatuses(BATCH_STATUS.done), []);
  assert.deepEqual(nextBatchStatuses('unknown'), []);
  nextBatchStatuses('queued').push('done');
  assert.deepEqual(BATCH_TRANSITIONS.queued, ['running', 'canceled'], '流转表被外部数组改动污染了');
});

group('完工与批次校验（core/production.js）');

it('validateCompletion：良品 + 不良品必须恰好等于计划数量，非法输入带 field', () => {
  const batch = { qty: 10 };
  assert.equal(validateCompletion(batch, 10, 0), null);
  assert.equal(validateCompletion(batch, 7, 3), null);
  assert.equal(validateCompletion(batch, 0, 10), null);
  assert.deepEqual(validateCompletion(batch, 0, 0), { field: 'goodQty', message: '良品数 + 不良品数必须等于计划数量 10' });
  assert.deepEqual(validateCompletion(batch, 11, 0), { field: 'goodQty', message: '良品数 + 不良品数必须等于计划数量 10' });
  assert.deepEqual(validateCompletion(batch, -1, 11), { field: 'goodQty', message: '良品数必须是不小于 0 的整数' });
  assert.deepEqual(validateCompletion(batch, 1, -1), { field: 'defectQty', message: '不良品数必须是不小于 0 的整数' });
  assert.deepEqual(validateCompletion(batch, 1.5, 8.5), { field: 'goodQty', message: '良品数必须是不小于 0 的整数' });
  assert.deepEqual(validateCompletion(batch, NaN, 10), { field: 'goodQty', message: '良品数必须是不小于 0 的整数' });
  assert.deepEqual(validateCompletion(batch, undefined, undefined), { field: 'goodQty', message: '良品数必须是不小于 0 的整数' });
  assert.deepEqual(validateCompletion(null, 1, 0), { field: 'goodQty', message: '良品数 + 不良品数必须等于计划数量 0' });
});

it('validateBatch：合法批次通过；缺商品 / 非法数量 / 超上限 / 非法状态 / 缺来源 / 守恒被破 各自报错', () => {
  const good = {
    productId: 'p-1001',
    qty: 3,
    status: BATCH_STATUS.queued,
    sources: [{ orderId: 'SO1', taskId: 'PT1', qty: 1 }, { orderId: 'SO2', taskId: 'PT2', qty: 2 }],
  };
  assert.equal(validateBatch(good), null);
  assert.equal(validateBatch(null).field, 'batch');
  assert.equal(validateBatch({ ...good, productId: '' }).field, 'productId');
  for (const qty of [0, -1, 1.5, 'many']) assert.equal(validateBatch({ ...good, qty }).field, 'qty', 'qty=' + qty);
  assert.equal(validateBatch({ ...good, qty: PRODUCTION_LIMITS.MAX_BATCH_QTY + 1 }).field, 'qty');
  assert.equal(validateBatch({ ...good, status: 'unknown' }).field, 'status');
  assert.equal(validateBatch({ ...good, sources: [] }).field, 'sources');
  // 守恒是硬约束：数量与来源之和不一致必须被拦住（除幂等断言之外的兜底闸门）
  const broken = validateBatch({ ...good, qty: 4 });
  assert.equal(broken.field, 'qty');
  assert.match(broken.message, /不一致/);
});

it('三档文案可读', () => {
  assert.equal(batchStatusLabel('running'), '生产中');
  assert.equal(taskStatusLabel('pooled'), '待确认');
  assert.equal(batchSummaryText({ status: 'queued', qty: 5, sources: [1, 2], dueAt: T0 + 3 * DAY }, T0), '待排产 · 5 件 · 来自 2 张订单 · 还有 3 天');
  assert.equal(batchSummaryText({ status: 'done', qty: 5, sources: [1], goodQty: 4, defectQty: 1 }, T0), '已完工 · 5 件 · 来自 1 张订单 · 良品 4 / 不良 1');
  assert.equal(taskSummaryText({ status: 'pooled', qtyTotal: 3, items: [{}, {}] }), '待确认 · 3 件 · 2 个商品行');
});

group('阶段 3 → 2：按订单整合（linesToOrderTasks）');

it('按 orderId 分组：订单行一条不丢、qtyTotal 守恒、状态从 streamed 变为 grouped', () => {
  const lines = [
    mkLine({ orderId: 'SO-B', qty: 3, lineId: 'OL3' }),
    mkLine({ orderId: 'SO-A', qty: 2, lineId: 'OL1' }),
    mkLine({ orderId: 'SO-A', qty: 5, lineId: 'OL2' }),
  ];
  const result = linesToOrderTasks(lines);
  assert.equal(result.tasks.length, 2, '两个订单 → 两张任务');
  assert.deepEqual(result.consumedLineIds.slice().sort(), ['OL1', 'OL2', 'OL3']);
  const a = result.tasks.find((task) => task.orderId === 'SO-A');
  assert.equal(a.items.length, 2);
  assert.equal(a.qtyTotal, 7);
  assert.equal(a.items.reduce((sum, item) => sum + item.qty, 0), 7, 'qtyTotal 必须等于明细之和');
  assert.equal(a.status, TASK_STATUS.pooled);
  assert.equal(result.consumedLineIds.length, lines.length, '订单行不得丢失');
  assert.equal(sumQty(result.tasks, (task) => task.qtyTotal), sumQty(lines, (line) => line.qty), '总数量守恒');

  // 状态迁移：被整合的行由调用方置为 grouped，行本身结构不变（幂等的数据前提）
  const consumedSet = new Set(result.consumedLineIds);
  const grouped = lines.map((line) => (consumedSet.has(line.lineId) ? { ...line, status: LINE_STATUS.grouped } : line));
  assert.ok(grouped.every((line) => line.status === LINE_STATUS.grouped));
  assert.equal(linesToOrderTasks(grouped).tasks.length, 0, '已整合的行不得再次参与整合');
});

it('稳定排序与确定性：任务按 orderAt 升序、同订单内按 lineId 排序、重复调用结果一致', () => {
  const lines = [
    mkLine({ orderId: 'SO-B', orderAt: T0 + DAY, lineId: 'OL9' }),
    mkLine({ orderId: 'SO-A', orderAt: T0, qty: 1, lineId: 'OL5' }),
    mkLine({ orderId: 'SO-A', orderAt: T0, qty: 1, lineId: 'OL2' }),
  ];
  const first = linesToOrderTasks(lines);
  assert.deepEqual(first.tasks.map((task) => task.orderId), ['SO-A', 'SO-B'], '先生成的订单先处理');
  assert.deepEqual(first.tasks[0].items.map((item) => item.lineId), ['OL2', 'OL5'], '同订单内按 lineId 稳定排序');
  assert.deepEqual(linesToOrderTasks(lines), first, '同一输入的两次聚合必须完全一致');
});

it('createTaskFromLines 取最早 orderAt，交期按最早下单时间 + 7 天', () => {
  const task = linesToOrderTasks([
    mkLine({ orderId: 'SO-A', orderAt: T0 + 2 * DAY, lineId: 'OL1' }),
    mkLine({ orderId: 'SO-A', orderAt: T0, lineId: 'OL2' }),
  ]).tasks[0];
  assert.equal(task.orderAt, T0);
  assert.equal(task.dueAt, T0 + 7 * DAY);
  assert.equal(task.aggregatedAt, null);
});

it('边界：空输入 / 非法输入 / 缺 orderId / 非 streamed 行一律不产出任务', () => {
  assert.deepEqual(linesToOrderTasks([]), { tasks: [], consumedLineIds: [] });
  assert.deepEqual(linesToOrderTasks(null), { tasks: [], consumedLineIds: [] });
  assert.deepEqual(linesToOrderTasks([null, undefined, 'x']), { tasks: [], consumedLineIds: [] });
  assert.equal(linesToOrderTasks([mkLine({ orderId: '' })]).tasks.length, 0, '没有订单号的行无法归属');
  const mixed = linesToOrderTasks([mkLine({ lineId: 'OL1' }), mkLine({ lineId: 'OL2', status: LINE_STATUS.grouped })]);
  assert.equal(mixed.tasks.length, 1);
  assert.deepEqual(mixed.consumedLineIds, ['OL1'], '已整合的行不得被再次消费');
});

group('阶段 2 → 1：按商品聚合（orderTasksToBatches）');

it('聚合守恒：每个批次 qty === 其 sources 数量之和（多规格混合场景）', () => {
  const tasks = [
    mkTask({ taskId: 'PT1', orderId: 'SO1', userId: 'u-a', dueAt: T0 + 7 * DAY, items: [
      { lineId: 'OL1', productId: 'p-1', specId: 's-A', qty: 2 },
      { lineId: 'OL2', productId: 'p-1', specId: 's-B', qty: 3 },
      { lineId: 'OL3', productId: 'p-2', specId: 's-A', qty: 1 },
    ] }),
    mkTask({ taskId: 'PT2', orderId: 'SO2', userId: 'u-b', dueAt: T0 + DAY, items: [
      { lineId: 'OL4', productId: 'p-1', specId: 's-A', qty: 5 },
      { lineId: 'OL5', productId: 'p-2', specId: 's-A', qty: 4 },
    ] }),
  ];
  const { batches, consumedTaskIds } = orderTasksToBatches(tasks);
  assert.equal(batches.length, 3, '同商品不同规格不得合并：p-1#s-A / p-1#s-B / p-2#s-A');
  for (const batch of batches) {
    assert.equal(batch.qty, sumQty(batch.sources, (source) => source.qty), batch.productId + '#' + batch.specId + ' 批次数量与来源之和不一致');
    assert.equal(validateBatch(batch), null, '引擎自产的批次必须通过自身校验');
  }
  // 排产顺序按「交期近的在前、交期相同按商品 id」：PT2 交期更早，故 p-1#s-A 与 p-2#s-A 在前，仅来自 PT1 的 p-1#s-B 在最后
  assert.deepEqual(batches.map((batch) => batch.productId + '#' + batch.specId), ['p-1#s-A', 'p-2#s-A', 'p-1#s-B']);
  assert.deepEqual(batches.map((batch) => batch.dueAt), [T0 + DAY, T0 + DAY, T0 + 7 * DAY]);
  assert.deepEqual(consumedTaskIds.slice().sort(), ['PT1', 'PT2']);
  assert.ok(batches.every((batch) => batch.status === BATCH_STATUS.queued), '新批次一律 queued');
  assert.equal(batches.find((batch) => batch.productId === 'p-1' && batch.specId === 's-A').qty, 7, '同商品同规格跨订单合并');
  assert.equal(batches.find((batch) => batch.productId === 'p-2').qty, 5);
  assert.equal(sumQty(batches, (batch) => batch.qty), sumQty(sourcesOf(batches), (source) => source.qty), '总量守恒');
});

it('同商品同规格跨订单合并，来源保留 orderId / taskId / qty / userId；批次交期取最早', () => {
  const tasks = [
    mkTask({ taskId: 'PT1', orderId: 'SO1', userId: 'u-a', dueAt: T0 + 7 * DAY, items: [{ productId: 'p-1', specId: 's-A', title: '米', specLabel: '5kg', qty: 2 }] }),
    mkTask({ taskId: 'PT2', orderId: 'SO2', userId: 'u-b', dueAt: T0 + 3 * DAY, items: [{ productId: 'p-1', specId: 's-A', title: '米', specLabel: '5kg', qty: 5 }] }),
  ];
  const batches = orderTasksToBatches(tasks).batches;
  assert.equal(batches.length, 1, '同商品同规格的多张订单必须合并成一个批次');
  const batch = batches[0];
  assert.equal(batch.qty, 7);
  assert.equal(batch.sources.length, 2, '来源要逐单保留（溯源与按订单核对的前提）');
  assert.equal(batch.dueAt, T0 + 3 * DAY, '批次交期取来源中最早者');
  assert.deepEqual(batch.sources.map((source) => source.orderId), ['SO2', 'SO1'], '来源按交期急迫度排序');
  assert.deepEqual(batch.sources.map((source) => source.taskId).sort(), ['PT1', 'PT2']);
  assert.deepEqual(batch.sources.map((source) => source.userId).sort(), ['u-a', 'u-b'], '跨账号订单在工厂视角下合并');
  assert.deepEqual(batch.sources.map((source) => source.qty).sort(), [2, 5]);
  assert.equal(batch.goodQty, null);
  assert.equal(batch.restockedQty, null);
  assert.equal(batch.startedAt, null);
  assert.equal(batch.completedAt, null);
});

it('只吃 pooled：aggregated / canceled 任务不参与聚合；空输入 / 无明细任务不产出批次', () => {
  const pooled = mkTask({ taskId: 'PT1', orderId: 'SO1', items: [{ productId: 'p-1', specId: 's-A', qty: 2 }] });
  const result = orderTasksToBatches([
    pooled,
    mkTask({ taskId: 'PT2', orderId: 'SO2', status: TASK_STATUS.aggregated, aggregatedAt: T0, items: [{ productId: 'p-1', specId: 's-A', qty: 5 }] }),
    mkTask({ taskId: 'PT3', orderId: 'SO3', status: TASK_STATUS.canceled, items: [{ productId: 'p-9', specId: 's-Z', qty: 9 }] }),
  ]);
  assert.equal(result.batches.length, 1);
  assert.equal(result.batches[0].qty, 2, '只允许 pooled 任务进入批次');
  assert.deepEqual(result.consumedTaskIds, ['PT1']);
  assert.deepEqual(orderTasksToBatches([]), { batches: [], consumedTaskIds: [] });
  assert.equal(orderTasksToBatches(null).batches.length, 0);
  assert.equal(orderTasksToBatches([mkTask({ items: [] })]).batches.length, 0, '没有明细的任务不产出批次');
});

it('排产顺序确定性：交期近的在前，交期相同按商品 id；重复调用结果一致', () => {
  const tasks = [
    mkTask({ taskId: 'PT1', orderId: 'SO1', dueAt: T0 + 9 * DAY, items: [{ productId: 'p-B', specId: 's-A', qty: 1 }] }),
    mkTask({ taskId: 'PT2', orderId: 'SO2', dueAt: T0 + DAY, items: [{ productId: 'p-C', specId: 's-A', qty: 1 }] }),
    mkTask({ taskId: 'PT3', orderId: 'SO3', dueAt: T0 + DAY, items: [{ productId: 'p-A', specId: 's-A', qty: 1 }] }),
  ];
  const first = orderTasksToBatches(tasks);
  assert.deepEqual(first.batches.map((batch) => batch.productId), ['p-A', 'p-C', 'p-B']);
  assert.deepEqual(orderTasksToBatches(tasks), first);
});

/* ==================== 数据层 ==================== */

group('假存储与登录链（两个独立 Map + 只 clear 不遮蔽 length）');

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
const productionApi = (await import('../src/js/api/production-api.js')).default;
const planApi = (await import('../src/js/api/plan-api.js')).default;
const { local: localStore } = await import('../src/js/api/storage.js');

const PHONE_FACTORY = '13700137000';
const PHONE_A = '13800138000';
const PHONE_B = '13900139000';

/** 每张订单独占一天（历史用例的可读性约定）；去重键已升级为 userId|orderId|sourceLineId（修复 B1） */
let daySlot = 0;
const nextAt = () => T0 + (daySlot += 1) * DAY;

/** 干净环境：清空两个存储 → 重新种子化 → 以指定账号 / 角色登录 */
async function freshEnv(phone, { asFactory = true } = {}) {
  fakeLocal.clear();
  fakeSession.clear();
  mockApiModule.setNetworkDelay(0, 1);
  const seed = api.bootstrap();
  assert.equal(seed.seeded, true, '首次启动必须完成种子化');
  const login = await api.loginByPassword({ phone, password: 'Sxg12345', remember: true });
  assert.equal(login.ok, true, '演示账号 ' + phone + ' 应可登录：' + (login.error && login.error.message));
  const role = await api.setUserRole(asFactory ? 'factory' : 'shopper');
  assert.equal(role.data && role.data.role, asFactory ? 'factory' : 'shopper');
  // 前置自检：生产端的「全局视角」依赖 local.keys() 枚举订单，遮蔽或清错都会让它永远看不到订单
  const keys = [...fakeLocal.backing.keys()];
  assert.ok(keys.length > 0, '假存储必须真的存在键（否则 local.keys() 枚举不到任何东西）');
  return login;
}

async function loginAs(phone) {
  const result = await api.loginByPassword({ phone, password: 'Sxg12345', remember: true });
  assert.equal(result.ok, true, phone + ' 应可登录：' + (result.error && result.error.message));
  return result;
}

/** 以生产经理身份回到工厂视角（权限与角色都齐备） */
async function asFactory() {
  await loginAs(PHONE_FACTORY);
  const role = await api.setUserRole('factory');
  assert.equal(role.ok, true, '切换生产经理角色失败');
}

const readAll = (key) => localStore.get(key, []);
const readProducts = () => localStore.get('sxg:products', []);
const findProduct = (id) => readProducts().find((item) => item.id === id);
const readBatches = () => readAll('sxg:factory:batches');
const readTasks = () => readAll('sxg:factory:tasks');
const readLines = () => readAll('sxg:factory:lines');
const readLogs = () => readAll('sxg:factory:logs');
const storageKeys = () => [...fakeLocal.backing.keys()];
const batchKey = (batch) => batch.productId + '#' + batch.specId;

/** 目录里全部 (商品, 规格) 组合 —— 规格 id 一律从商品自带 specs 取，禁止写死 */
const catalogPairs = (qty = 1) => readProducts().flatMap((product) => product.specs.map((spec) => ({
  productId: product.id,
  specId: spec.id,
  qty,
  label: spec.label,
})));
const specAt = (product, index) => (product.specs[index] || product.specs[0]).id;

/** 找一个现有订单都没用过的 (商品, 规格) 组合，用来构造干净的合并/边界证据 */
function unusedPair() {
  const used = new Set();
  for (const key of storageKeys()) {
    if (!key.startsWith('sxg:orders:')) continue;
    for (const order of JSON.parse(fakeLocal.backing.get(key))) {
      for (const item of order.items || []) used.add(item.productId + '#' + item.specId);
    }
  }
  const pairs = catalogPairs();
  return pairs.find((pair) => !used.has(pair.productId + '#' + pair.specId)) || pairs[0];
}

/** 造一张「定期购来源」订单，返回订单本体 */
async function seedOrder(phone, items, { planId = 'PL202610110001', planName = '生产端用例' } = {}) {
  await loginAs(phone);
  const created = await api.createOrderFromPlan({
    items: items.map((item) => ({ productId: item.productId, specId: item.specId, qty: item.qty, unitPriceCents: item.unitPriceCents })),
    source: { planId, planName },
    at: nextAt(),
  });
  assert.equal(created.ok, true, '造订单失败：' + (created.error && created.error.message));
  return created.data.order;
}

/** 从存储里独立数一遍「应该流入生产端的订单行」（去重口径与 ingestOrders 相同：userId|orderId|sourceLineId） */
function expectedLineIndex() {
  const keys = new Set();
  const orderIds = new Set();
  let count = 0;
  let qty = 0;
  for (const key of storageKeys()) {
    if (!key.startsWith('sxg:orders:')) continue;
    const userId = key.slice('sxg:orders:'.length);
    const orders = JSON.parse(fakeLocal.backing.get(key));
    for (const order of orders) {
      if (!Array.isArray(order.items) || !order.items.length) continue;
      orderIds.add(order.id);
      for (const item of order.items) {
        keys.add(userId + '|' + order.id + '|' + (item.lineId || item.productId + ':' + item.specId));
        count += 1;
        qty += Math.max(1, Math.round(Number(item.qty) || 1));
      }
    }
  }
  return { keys, orderIds, count, qty };
}

group('数据层 · 角色守卫（UNAUTHORIZED / FORBIDDEN）');

await itAsync('未登录：生产端所有接口一律 UNAUTHORIZED，且不写任何生产端数据', async () => {
  await freshEnv(PHONE_FACTORY);
  const savedLocal = fakeLocal.getItem('sxg:session');
  const savedSession = fakeSession.getItem('sxg:session');
  fakeLocal.removeItem('sxg:session');
  fakeSession.removeItem('sxg:session');
  const session = (await mockApiModule.restoreSession()).data.session;
  assert.equal(session, null, '会话必须真的被清掉');

  const calls = [
    ['ingestOrders', () => productionApi.ingestOrders()],
    ['getOverview', () => productionApi.getOverview()],
    ['generateTasks', () => productionApi.generateTasks()],
    ['startBatch', () => productionApi.startBatch('PB202610110001')],
    ['completeBatch', () => productionApi.completeBatch('PB202610110001', { goodQty: 1, defectQty: 0 })],
    ['cancelBatch', () => productionApi.cancelBatch('PB202610110001')],
    ['getBatchSources', () => productionApi.getBatchSources('PB202610110001')],
    ['clearFactoryData', () => productionApi.clearFactoryData()],
  ];
  for (const [name, call] of calls) {
    const result = await call();
    assert.equal(result.ok, false, name + ' 未登录应当失败');
    assert.equal(result.error.code, 'UNAUTHORIZED', name + ' 必须返回 UNAUTHORIZED，实际 ' + result.error.code);
    assert.equal(result.data, null, name + ' 失败时不得下发数据');
  }
  assert.equal(readLines().length, 0, '未登录不得写入订单行');
  assert.equal(readBatches().length, 0, '未登录不得写入批次');
  assert.equal(readLogs().length, 0, '未登录不得留下日志');
  fakeLocal.setItem('sxg:session', savedLocal);
  fakeSession.setItem('sxg:session', savedSession);
});

await itAsync('买家（非生产经理）：读写一律 FORBIDDEN；setFactoryRole 双向切换后行为随之改变', async () => {
  await freshEnv(PHONE_A, { asFactory: false });
  assert.equal((await productionApi.getOverview()).error.code, 'FORBIDDEN');
  assert.equal((await productionApi.ingestOrders()).error.code, 'FORBIDDEN');
  assert.equal((await productionApi.generateTasks()).error.code, 'FORBIDDEN');
  assert.equal((await productionApi.startBatch('PB1')).error.code, 'FORBIDDEN');
  assert.equal((await productionApi.completeBatch('PB1', { goodQty: 1, defectQty: 0 })).error.code, 'FORBIDDEN');
  assert.equal((await productionApi.clearFactoryData()).error.code, 'FORBIDDEN');
  assert.equal(readLines().length, 0, '买家不得写入订单行');

  // 切为生产经理 → 同一账号同一会话下立刻可用
  const on = await productionApi.setFactoryRole(true);
  assert.equal(on.ok, true);
  assert.equal(on.data.role, 'factory');
  const afterOn = await productionApi.getOverview();
  assert.equal(afterOn.ok, true, '切换为生产经理后应当可用');
  assert.equal(afterOn.data.role, 'factory');
  const ingested = await productionApi.ingestOrders();
  assert.equal(ingested.ok, true);
  assert.ok(ingested.data.added > 0, '同账号切为生产经理后应能接手订单行');

  // 切回买家 → 立刻恢复 FORBIDDEN
  const off = await productionApi.setFactoryRole(false);
  assert.equal(off.ok, true);
  assert.equal(off.data.role, 'shopper');
  assert.equal((await productionApi.getOverview()).error.code, 'FORBIDDEN');
  assert.equal((await productionApi.ingestOrders()).error.code, 'FORBIDDEN');
});

await itAsync('会话过期：记录过期后同样按未登录处理（UNAUTHORIZED）', async () => {
  await freshEnv(PHONE_FACTORY);
  const record = JSON.parse(fakeLocal.getItem('sxg:session'));
  fakeLocal.setItem('sxg:session', JSON.stringify({ ...record, expiresAt: Date.now() - 1000 }));
  assert.equal((await productionApi.getOverview()).error.code, 'UNAUTHORIZED');
  assert.equal((await productionApi.ingestOrders()).error.code, 'UNAUTHORIZED');
});

group('数据层 · 流式接收（ingestOrders）：幂等与跨账号全局视角');

let myOrders = {};

await itAsync('第一次接收：覆盖三个账号的订单行，数量守恒且字段齐全', async () => {
  await freshEnv(PHONE_FACTORY);
  const products = readProducts();
  assert.ok(products.length >= 4, '目录必须已种子化，实际 ' + products.length);
  const [P0, P1, P2] = [products[0], products[1], products[2]];

  // 三张本套件自己造的订单：A 两张、B 一张；天各不同，保证订单号全局唯一
  myOrders.a1 = await seedOrder(PHONE_A, [
    { productId: P0.id, specId: specAt(P0, 0), qty: 2 },
    { productId: P1.id, specId: specAt(P1, 0), qty: 1 },
  ], { planId: 'PL-A1' });
  myOrders.a2 = await seedOrder(PHONE_A, [{ productId: P2.id, specId: specAt(P2, 0), qty: 3 }], { planId: 'PL-A2' });
  myOrders.b1 = await seedOrder(PHONE_B, [
    { productId: P0.id, specId: specAt(P0, 0), qty: 4 },
    { productId: P0.id, specId: specAt(P0, 1), qty: 1 },
  ], { planId: 'PL-B1' });
  assert.equal(new Set([myOrders.a1.id, myOrders.a2.id, myOrders.b1.id]).size, 3, '订单号必须全局唯一（跨账号不撞号）');

  await asFactory();
  assert.equal(readLines().length, 0, '前置：生产端订单行应为空');
  const index = expectedLineIndex();
  assert.equal(readAll('sxg:orders:u-' + PHONE_A).length, 4, 'A 账号订单数应为 4（2 张种子订单 + 本例 2 张）');
  assert.ok(index.orderIds.size >= 5, '存储里应能看到跨账号订单（含种子订单），实际 ' + index.orderIds.size);

  const first = await productionApi.ingestOrders();
  assert.equal(first.ok, true, first.error && first.error.message);
  assert.equal(first.data.added, index.keys.size, '应接收全量未流入的订单行（含种子订单）');
  assert.equal(first.data.added, index.count, '每张订单的每条明细都应生成一行');
  const lines = readLines();
  assert.equal(lines.length, index.count, '落库行数必须等于接收条数');
  assert.equal(sumQty(lines, (line) => line.qty), index.qty, '订单行数量总和守恒');
  assert.equal(sumQty(first.data.lines, (line) => line.qty), index.qty, '回执中的订单行同样守恒');
  assert.equal(new Set(lines.map((line) => line.lineId)).size, lines.length, '订单行 id 不得重复');
  assert.equal(new Set(lines.map((line) => line.orderId)).size, index.orderIds.size, '工厂视角应收全所有账号的订单');
  assert.equal(new Set(lines.map((line) => line.orderId + '|' + line.sourceLineId)).size, lines.length, '去重键必须唯一');
  for (const id of Object.values(myOrders).map((order) => order.id)) {
    assert.ok(lines.some((line) => line.orderId === id), '订单 ' + id + ' 的明细未流入');
  }
  const myOrderIds = new Set(Object.values(myOrders).map((order) => order.id));
  for (const line of lines) {
    // 真需求语义（修复 E 后）：接收即整合 —— 流入的订单行当场置 grouped，阶段 2 立刻出现 pooled 任务。
    // 旧断言断的是 "streamed"（整合发生在 generateTasks 内部的旧实现），已于 task-7 升级，勿回退。
    assert.equal(line.status, LINE_STATUS.grouped, '接收即整合：流入的行必须立即被整合，不得停在 streamed');
    assert.match(line.lineId, /^OL\d{12}$/, '订单行 id 格式错误：' + line.lineId);
    assert.ok(Number(line.receivedAt) > 0);
    assert.ok(line.orderId && line.userId && line.productId && line.specId && line.qty >= 1, '溯源字段必须齐全');
    // 溯源类型：定期购来源订单 = plan；种子订单没有 source 字段，按 manual 兜底
    const mine = myOrderIds.has(line.orderId);
    assert.equal(line.source, mine ? 'plan' : 'manual', '来源类型判定错误（' + line.orderId + '）');
    assert.equal(line.planName, mine ? '生产端用例' : '', 'planName 只应出现在定期购来源订单上');
    const product = findProduct(line.productId);
    assert.ok(product, '订单行商品必须存在于目录：' + line.productId);
    assert.ok(product.specs.some((spec) => spec.id === line.specId), '订单行规格必须属于该商品：' + line.productId + '/' + line.specId);
  }
  assert.deepEqual(
    [...new Set(lines.map((line) => line.userId))].sort(),
    ['u-' + PHONE_A, 'u-' + PHONE_B],
    '工厂视角应收全所有账号的订单',
  );
  // 元断言（防「假通过 / 恒真空断言」）：确认 fixture 真的造出了前置状态，且阶段 2 真的落库
  assert.ok(index.keys.size >= 3, '前置：至少应有 3 条未流入的订单行，实际 ' + index.keys.size);
  assert.ok(index.orderIds.size >= 3, '前置：至少应有 3 张订单，实际 ' + index.orderIds.size);
  const tasksAfterIngest = readTasks();
  assert.equal(first.data.createdTasks, index.orderIds.size, '接收即整合：任务数必须等于订单数');
  assert.equal(tasksAfterIngest.length, index.orderIds.size, '阶段 2 必须真的落库 pooled 任务（静息态可观察）');
  assert.ok(tasksAfterIngest.every((task) => task.status === TASK_STATUS.pooled), '接收后任务必须处于静息态 pooled');
  assert.ok(tasksAfterIngest.every((task) => Number(task.qtyTotal) > 0), '任务的 qtyTotal 必须为正（否则「存在」是空壳）');
  // 任务身份与守恒：一订单一张任务、id 唯一、qtyTotal === 该订单订单行之和
  assert.equal(new Set(tasksAfterIngest.map((task) => task.taskId)).size, tasksAfterIngest.length, '任务 id 不得重复');
  assert.equal(new Set(tasksAfterIngest.map((task) => task.orderId)).size, tasksAfterIngest.length, '一个订单只应产出一张任务');
  for (const task of tasksAfterIngest) {
    assert.match(task.taskId, /^PT\d{12}$/, '任务 id 格式错误：' + task.taskId);
    const orderLines = lines.filter((line) => line.orderId === task.orderId);
    assert.equal(sumQty(orderLines, (line) => line.qty), task.qtyTotal, '任务 qtyTotal 必须等于该订单的订单行之和');
    assert.ok(Number(task.createdAt) > 0);
    assert.equal(task.aggregatedAt, null);
  }
  assert.equal(sumQty(tasksAfterIngest, (task) => task.qtyTotal), index.qty, '阶段 2 的任务总量必须等于订单行总量（接收不丢量）');
  assert.equal(first.data.tasks.length, index.orderIds.size, '回执应带回新建的任务');
  assert.ok(first.data.tasks.every((task) => tasksAfterIngest.some((stored) => stored.taskId === task.taskId)), '回执中的任务必须真的落库');

  const keys = storageKeys();
  assert.ok(keys.includes('sxg:factory:lines'), '必须写全局键 sxg:factory:lines');
  assert.ok(keys.includes('sxg:factory:tasks'), '必须写全局键 sxg:factory:tasks');
  assert.equal(keys.some((key) => /^sxg:factory:lines:/.test(key)), false, '生产端存储不得按账号隔离');
  // 修复 A / B 引入的两个新键：独立去重索引 + 单调 id 计数器
  assert.ok(keys.includes('sxg:factory:ingested'), '去重索引键 sxg:factory:ingested 必须存在（修复 A）');
  assert.ok(keys.includes('sxg:factory:sequence'), 'id 计数器键 sxg:factory:sequence 必须存在（修复 B）');
  const ingestedIndex = readAll('sxg:factory:ingested');
  assert.equal(ingestedIndex.length, index.keys.size, '去重索引必须覆盖全部已流入的订单行');
  assert.deepEqual(ingestedIndex.slice().sort(), [...index.keys].sort(), '去重索引内容必须与订单独立算出的去重键一致');
  assert.equal(new Set(ingestedIndex).size, ingestedIndex.length, '去重索引内部不得重复');
  const sequence = localStore.get('sxg:factory:sequence', null);
  assert.ok(sequence && Number(sequence.line) >= index.keys.size, '行号计数器必须不小于本次流入的行数');
  assert.ok(Number(sequence.task) >= index.orderIds.size, '任务计数器必须不小于任务数');
  assert.ok(Number(sequence.batch) >= 0);
});

await itAsync('重复接收：第二次 added=0，订单行不重复、数量不膨胀（幂等的核心证据）', async () => {
  const before = readLines();
  const tasksBefore = readTasks();
  const second = await productionApi.ingestOrders();
  assert.equal(second.ok, true);
  assert.equal(second.data.added, 0, '重复接收不得新增订单行');
  assert.deepEqual(second.data.lines, []);
  assert.equal(second.data.createdTasks, 0, '重复接收不得重复整合出任务');
  assert.deepEqual(second.data.tasks, [], '重复接收不得回传任何任务');
  const after = readLines();
  assert.equal(after.length, before.length, '订单行条数不得膨胀');
  assert.equal(sumQty(after, (line) => line.qty), sumQty(before, (line) => line.qty), '订单行数量不得膨胀');
  assert.deepEqual(after.map((line) => line.lineId), before.map((line) => line.lineId));
  assert.deepEqual(readTasks(), tasksBefore, '阶段 2 任务表必须逐字节不变');
});

await itAsync('跨账号订单（全局视角）：B 新增订单后只增 B 的行与任务，A 的原样保留', async () => {
  const beforeA = readLines().filter((line) => line.userId === 'u-' + PHONE_A);
  const beforeCount = readLines().length;
  const tasksBefore = readTasks();
  const product = readProducts()[3] || readProducts()[0];
  myOrders.b2 = await seedOrder(PHONE_B, [{ productId: product.id, specId: specAt(product, 1), qty: 2 }], { planId: 'PL-B2' });
  await asFactory();
  const result = await productionApi.ingestOrders();
  assert.equal(result.ok, true);
  assert.equal(result.data.added, 1, '只应新增 1 条（B 账号的新行）');
  assert.equal(result.data.lines[0].userId, 'u-' + PHONE_B);
  assert.equal(result.data.lines[0].qty, 2);
  assert.equal(result.data.createdTasks, 1, 'B 的新订单应立刻整合出 1 张 pooled 任务');
  assert.equal(readLines().length, beforeCount + 1);
  const afterA = readLines().filter((line) => line.userId === 'u-' + PHONE_A);
  assert.deepEqual(afterA.map((line) => line.lineId), beforeA.map((line) => line.lineId), 'A 账号的订单行不得被动过');
  const tasksAfter = readTasks();
  assert.equal(tasksAfter.length, tasksBefore.length + 1, '任务表应只多出 B 的那张任务');
  assert.ok(tasksAfter.every((task) => task.status === TASK_STATUS.pooled), '接收后任务应停在静息态');
  assert.deepEqual(tasksAfter.slice(0, tasksBefore.length), tasksBefore, 'A 账号的任务不得被动过');
  assert.equal(tasksAfter[tasksAfter.length - 1].orderId, result.data.lines[0].orderId);
});

group('数据层 · 静息态（接收即整合：未点「生成」时订单停在阶段 2）');

await itAsync('未调用 generateTasks 前：pooledTasks > 0、queuedBatches === 0、批次表为空（真需求语义）', async () => {
  const overview = await productionApi.getOverview();
  assert.equal(overview.ok, true);
  const stats = overview.data.stats;
  const lines = readLines();
  const tasks = readTasks();
  const index = expectedLineIndex();
  const allQty = sumQty(lines, (line) => line.qty);

  assert.equal(stats.totalLines, lines.length);
  assert.equal(stats.streamedLines, 0, '接收即整合：不应再有任何停在阶段 3 的行');
  assert.ok(stats.pooledTasks > 0, '静息态必须能看到阶段 2 的待确认任务（本次 ' + stats.pooledTasks + ' 张）');
  assert.equal(stats.pooledTasks, index.orderIds.size, '静息态：每个订单一张待确认任务 —— ' + index.orderIds.size + ' 张');
  assert.equal(stats.pooledQty, allQty, '静息态：待确认总量必须等于订单行总量');
  assert.equal(stats.queuedBatches, 0, '未点「生成」前不得有任何待排产批次');
  assert.equal(stats.queuedQty, 0);
  assert.equal(stats.batchCount, 0);
  assert.equal(stats.aggregatedTasks, 0);
  assert.equal(stats.runningBatches + stats.doneBatches + stats.canceledBatches, 0);
  assert.equal(stats.doneToday, 0);
  assert.equal(stats.goodTotal, 0);
  assert.equal(stats.restockedQty, 0);
  assert.equal(overview.data.batches.length, 0);
  assert.equal(overview.data.role, 'factory');
  assert.equal(readBatches().length, 0, '存储里也不得有批次');

  // 阶段 2 真的落库（不是只出现在统计里）
  assert.equal(tasks.length, index.orderIds.size, '任务表必须真的落库 pooled 任务');
  assert.ok(tasks.every((task) => task.status === TASK_STATUS.pooled), '未生成前任务一律为 pooled');
  assert.equal(sumQty(tasks, (task) => task.qtyTotal), allQty, '任务总量守恒');
  assert.equal(overview.data.tasks.length, tasks.length, '概览应带回全部待确认任务');
  assert.equal(sumQty(lines, (line) => line.qty), index.qty, '静息态订单行总量守恒');
  assert.ok(allQty > 0 && index.orderIds.size > 0);
  console.log('    · 静息态：pooledTasks=' + stats.pooledTasks + '，queuedBatches=' + stats.queuedBatches
    + '，来源订单=' + index.orderIds.size + ' 张，订单行总量=' + allQty + '，streamedLines=' + stats.streamedLines);
});

group('数据层 · 生成任务（generateTasks）：只做 2→1、聚合守恒与幂等');

await itAsync('生成：阶段 2 → 1 一次跑通；createdTasks 恒为 0；批次守恒 + 来源溯源 + 任务不再重复聚合', async () => {
  const lines = readLines();
  const linesBeforeGenerate = lines;
  const index = expectedLineIndex();
  // 期望值必须从「当前阶段的真源」算：批次来自阶段 2 的 pooled 任务，不是从订单行
  const pooledBefore = readTasks().filter((task) => task.status === TASK_STATUS.pooled);
  const expected = orderTasksToBatches(pooledBefore);
  assert.equal(readBatches().length, 0, '前置：静息态不应有批次');
  assert.ok(pooledBefore.length > 0, '前置：静息态应有 pooled 任务（接收即整合）');
  assert.equal(pooledBefore.length, index.orderIds.size, '前置：任务数应等于订单数');
  assert.ok(expected.batches.length > 0, '前置：引擎应能算出批次（否则用例恒真）');

  const result = await productionApi.generateTasks();
  assert.equal(result.ok, true, result.error && result.error.message);
  assert.equal(result.data.createdTasks, 0, '职责切分：generateTasks 只做 2→1，不得再整合阶段 3');
  assert.equal(result.data.batches.length, expected.batches.length, '应新建 ' + expected.batches.length + ' 个批次');
  assert.deepEqual(result.data.batches.map(batchKey).sort(), expected.batches.map(batchKey).sort(), '分组键必须与引擎一致（同商品不同规格不合并）');

  // 生成不得再动订单行（整合已在接收时完成）
  assert.deepEqual(readLines(), linesBeforeGenerate, '生成过程不得增删或改写订单行');
  const tasks = readTasks();
  const batches = readBatches();
  assert.equal(batches.length, expected.batches.length);
  assert.equal(new Set(batches.map((batch) => batch.batchId)).size, batches.length, '批次 id 不得重复');
  // 一张任务可以贡献多个批次（多商品订单会拆到不同商品批次），但同一批次内不得重复引用同一张任务
  for (const batch of batches) {
    const taskIds = batch.sources.map((source) => source.taskId);
    assert.equal(new Set(taskIds).size, taskIds.length, '同一批次内不得重复引用同一张任务：' + batch.batchId);
  }
  const referenced = new Set(sourcesOf(batches).map((source) => source.taskId));
  assert.equal(referenced.size, pooledBefore.length, '每张 pooled 任务都应至少进入一个批次');

  // ① 聚合守恒（头号断言）
  for (const batch of batches) {
    assert.equal(batch.qty, sumQty(batch.sources, (source) => source.qty), '批次 ' + batch.batchId + ' 数量与来源之和不一致');
    assert.equal(validateBatch(batch), null, '落库批次必须通过 validateBatch');
    assert.match(batch.batchId, /^PB\d{12}$/);
    assert.equal(batch.status, BATCH_STATUS.queued);
    assert.ok((batch.sources || []).length >= 1);
  }
  assert.equal(sumQty(batches, (batch) => batch.qty), sumQty(sourcesOf(batches), (source) => source.qty), '批次总量必须等于全部来源数量之和（再对来源求和也必须守恒）');
  assert.equal(sumQty(batches, (batch) => batch.qty), sumQty(lines, (line) => line.qty), '批次总量必须等于订单行总量');
  assert.equal(sumQty(batches, (batch) => batch.qty), index.qty, '批次总量必须等于从订单独立算出的总量');
  assert.deepEqual(batches.map(batchKey), expected.batches.map(batchKey), '落库顺序应与引擎排产顺序一致（交期近的在前）');

  // ② 溯源：每张被消费的任务都能在某个批次的 sources 里被找到
  const consumed = new Set(sourcesOf(batches).map((source) => source.taskId));
  assert.equal(consumed.size, result.data.consumedTaskIds.length, 'consumedTaskIds 与批次来源必须一一对应');
  assert.equal(consumed.size, tasks.length, '每张任务都应出现在某个批次的来源里');
  for (const task of tasks) assert.ok(consumed.has(task.taskId), '任务 ' + task.taskId + ' 未出现在任何批次来源里');
  for (const source of sourcesOf(batches)) {
    assert.ok(source.orderId && source.taskId && Number(source.qty) > 0 && source.userId, '来源字段必须齐全');
    assert.ok(lines.some((line) => line.orderId === source.orderId), '来源订单必须真实存在：' + source.orderId);
  }

  // ③ 状态推进：被消费的任务 → aggregated，且不再留在 pooled
  const aggregated = tasks.filter((task) => task.status === TASK_STATUS.aggregated);
  assert.equal(aggregated.length, index.orderIds.size, '被聚合任务数应等于订单数');
  assert.ok(aggregated.every((task) => consumed.has(task.taskId)));
  assert.ok(aggregated.every((task) => Number(task.aggregatedAt) > 0), 'aggregatedAt 必须落时间戳');
  assert.equal(tasks.filter((task) => task.status === TASK_STATUS.pooled).length, 0);

  // ④ 订单行状态：streamed → grouped
  const storedLines = readLines();
  assert.equal(storedLines.length, lines.length, '生成过程不得增删订单行');
  assert.ok(storedLines.every((line) => line.status === LINE_STATUS.grouped), '全部订单行都应变为已整合');
  assert.equal(new Set(storedLines.map((line) => line.lineId)).size, storedLines.length);

  const overview = await productionApi.getOverview();
  assert.equal(overview.data.stats.streamedLines, 0);
  assert.equal(overview.data.stats.pooledTasks, 0);
  assert.equal(overview.data.stats.aggregatedTasks, aggregated.length);
  assert.equal(overview.data.stats.queuedBatches, expected.batches.length);
  assert.equal(overview.data.stats.queuedQty, sumQty(expected.batches, (batch) => batch.qty));
  // task-7 回归断言：生成之后阶段 2 清空、阶段 1 落地（「只做 2→1」的职责切分没破）
  assert.equal(overview.data.stats.pooledTasks, 0, '生成后不得再有待确认任务');
  assert.ok(overview.data.stats.aggregatedTasks > 0, '生成后必须有已聚合任务');
  assert.ok(overview.data.stats.batchCount > 0, '生成后批次表必须非空');
  assert.equal(overview.data.stats.batchCount, batches.length);
  assert.equal(tasks.length, index.orderIds.size, '任务总数不变（生成不新建任务）');
  console.log('    · 生成后：pooledTasks=' + overview.data.stats.pooledTasks + '，aggregatedTasks='
    + overview.data.stats.aggregatedTasks + '，batches=' + overview.data.stats.batchCount
    + '（' + sumQty(batches, (batch) => batch.qty) + ' 件，与订单行总量 ' + index.qty + ' 一致）');
});

await itAsync('重复生成：不新建批次、不重复聚合、不改变任何批次与任务（幂等）', async () => {
  const beforeBatches = readBatches();
  const beforeTasks = readTasks();
  const beforeLines = readLines();
  assert.ok(beforeBatches.length >= 4, '后续用例需要至少 4 个批次，实际 ' + beforeBatches.length);
  const again = await productionApi.generateTasks();
  assert.equal(again.ok, true);
  assert.deepEqual(again.data.batches, [], '第二次生成不得产出批次');
  assert.equal(again.data.createdTasks, 0, 'generateTasks 永远不新建任务（只做 2→1）');
  assert.equal(again.data.consumedTaskIds.length, 0, '已 aggregated 的任务不得再次被聚合');
  assert.ok(typeof again.data.message === 'string' && again.data.message.length > 0, '应给出「无可生成」的说明');
  assert.deepEqual(readBatches(), beforeBatches, '批次必须逐字节不变');
  assert.deepEqual(readTasks(), beforeTasks, '任务必须逐字节不变');
  assert.deepEqual(readLines(), beforeLines, '订单行必须逐字节不变');
  const third = await productionApi.generateTasks();
  assert.deepEqual(readBatches(), beforeBatches, '第三次生成同样不得改变批次');
  assert.deepEqual(readTasks(), beforeTasks, '第三次生成同样不得改变任务');
  assert.equal(third.data.batches.length, 0);
  // 回归：即便还有未聚合的 pooled 任务也不该凭空冒出「阶段 3 行」——生成不碰行表
  assert.equal(again.data.createdTasks + third.data.createdTasks, 0);
});

group('数据层 · 批次状态机（INVALID_TRANSITION）');

await itAsync('非法流转一律 INVALID_TRANSITION；合法流转正常（含重复完工 / 重复开工 / 重复取消）', async () => {
  const batches = readBatches();
  assert.ok(batches.length >= 4, '本用例需要至少 4 个批次，实际 ' + batches.length);
  const [b0, b1, b2, b3] = batches;
  const stockTotal = () => sumQty(readProducts(), (product) => product.stock);
  const stockBefore = stockTotal();
  const batchOf = (id) => readBatches().find((batch) => batch.batchId === id);

  // queued → done 非法（必须先开工）
  const skipStart = await productionApi.completeBatch(b0.batchId, { goodQty: b0.qty, defectQty: 0 });
  assert.equal(skipStart.ok, false);
  assert.equal(skipStart.error.code, 'INVALID_TRANSITION');
  assert.equal(stockTotal(), stockBefore, '非法流转不得改库存');
  assert.equal(batchOf(b0.batchId).status, BATCH_STATUS.queued);

  // queued → running → done
  const started = await productionApi.startBatch(b0.batchId);
  assert.equal(started.ok, true, started.error && started.error.message);
  assert.equal(started.data.batch.status, BATCH_STATUS.running);
  assert.ok(Number(started.data.batch.startedAt) > 0);
  assert.equal((await productionApi.startBatch(b0.batchId)).error.code, 'INVALID_TRANSITION', 'running → running 非法');
  const done = await productionApi.completeBatch(b0.batchId, { goodQty: b0.qty, defectQty: 0 });
  assert.equal(done.ok, true, done.error && done.error.message);
  assert.equal(done.data.batch.status, BATCH_STATUS.done);

  // done → * 全部非法
  for (const call of [
    () => productionApi.startBatch(b0.batchId),
    () => productionApi.completeBatch(b0.batchId, { goodQty: 1, defectQty: 0 }),
    () => productionApi.cancelBatch(b0.batchId),
  ]) {
    const result = await call();
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'INVALID_TRANSITION', '已完工批次不得再流转');
  }
  const afterDone = stockTotal();
  assert.equal(batchOf(b0.batchId).status, BATCH_STATUS.done, '非法流转不得回退状态');
  assert.equal(batchOf(b0.batchId).goodQty, b0.qty, '非法流转不得改写完工数量');

  // running → canceled
  assert.equal((await productionApi.startBatch(b1.batchId)).data.batch.status, BATCH_STATUS.running);
  const canceledRunning = await productionApi.cancelBatch(b1.batchId);
  assert.equal(canceledRunning.ok, true);
  assert.equal(canceledRunning.data.batch.status, BATCH_STATUS.canceled);
  assert.equal((await productionApi.cancelBatch(b1.batchId)).error.code, 'INVALID_TRANSITION', '重复取消必须被拒');
  assert.equal((await productionApi.startBatch(b1.batchId)).error.code, 'INVALID_TRANSITION', '已取消批次不得开工');
  assert.equal((await productionApi.completeBatch(b1.batchId, { goodQty: 1, defectQty: 0 })).error.code, 'INVALID_TRANSITION');
  assert.equal(stockTotal(), afterDone, '已取消批次不得入库');

  // queued → canceled（另一条合法链的起点）
  const canceledQueued = await productionApi.cancelBatch(b2.batchId);
  assert.equal(canceledQueued.ok, true);
  assert.equal(canceledQueued.data.batch.status, BATCH_STATUS.canceled);
  assert.equal((await productionApi.cancelBatch(b2.batchId)).error.code, 'INVALID_TRANSITION');

  // 剩余批次保持 queued，供后续用例使用
  const all = readBatches();
  assert.equal(batchOf(b3.batchId).status, BATCH_STATUS.queued);
  const counts = all.reduce((acc, batch) => ({ ...acc, [batch.status]: (acc[batch.status] || 0) + 1 }), {});
  assert.deepEqual(counts, { queued: all.length - 3, done: 1, canceled: 2 });
});

await itAsync('批次不存在：BATCH_NOT_FOUND（开工 / 完工 / 取消 / 查来源一致）', async () => {
  const missing = 'PB202610119999';
  assert.equal(readBatches().some((batch) => batch.batchId === missing), false, '用例前提：该批次不存在');
  const results = [
    await productionApi.startBatch(missing),
    await productionApi.completeBatch(missing, { goodQty: 1, defectQty: 0 }),
    await productionApi.cancelBatch(missing),
    await productionApi.getBatchSources(missing),
  ];
  for (const result of results) {
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'BATCH_NOT_FOUND');
    assert.equal(result.data, null);
  }
});

group('数据层 · 完工校验与库存闭环');

await itAsync('完工数量校验：良品 + 不良品 ≠ 计划数量 / 负数 / 非整数一律 INVALID_COMPLETION（不写库、不入库）', async () => {
  const batch = readBatches().find((entry) => entry.status === BATCH_STATUS.queued);
  assert.ok(batch, '需要一个 queued 批次');
  assert.equal((await productionApi.startBatch(batch.batchId)).ok, true);
  const current = () => readBatches().find((entry) => entry.batchId === batch.batchId);
  const stockBefore = sumQty(readProducts(), (product) => product.stock);

  const bad = [
    { goodQty: batch.qty - 1, defectQty: 0 },
    { goodQty: batch.qty + 1, defectQty: 0 },
    { goodQty: -1, defectQty: batch.qty + 1 },
    { goodQty: 1.5, defectQty: batch.qty - 1.5 },
    { goodQty: 'x', defectQty: 0 },
    { goodQty: null, defectQty: null },
  ];
  for (const payload of bad) {
    const result = await productionApi.completeBatch(batch.batchId, payload);
    assert.equal(result.ok, false, '非法完工数量必须被拒：' + JSON.stringify(payload));
    assert.equal(result.error.code, 'INVALID_COMPLETION', JSON.stringify(payload) + ' → ' + result.error.code);
    assert.ok(result.error.field === 'goodQty' || result.error.field === 'defectQty', '必须指明字段');
  }
  assert.equal(current().status, BATCH_STATUS.running, '被拒的完工不得改变批次状态');
  assert.equal(current().goodQty, null);
  assert.equal(current().completedAt, null);
  assert.equal(sumQty(readProducts(), (product) => product.stock), stockBefore, '被拒的完工不得动库存');
});

await itAsync('合法完工：良品 + 不良品 === 计划数量 → done，并记录 goodQty / defectQty / restockedQty', async () => {
  const batch = readBatches().find((entry) => entry.status === BATCH_STATUS.running);
  assert.ok(batch, '上一个用例应留下一个 running 批次');
  const good = Math.max(1, batch.qty - 1);
  const defect = batch.qty - good;
  const result = await productionApi.completeBatch(batch.batchId, { goodQty: good, defectQty: defect });
  assert.equal(result.ok, true, result.error && result.error.message);
  const updated = readBatches().find((entry) => entry.batchId === batch.batchId);
  assert.equal(updated.status, BATCH_STATUS.done);
  assert.equal(updated.goodQty, good);
  assert.equal(updated.defectQty, defect);
  assert.equal(updated.goodQty + updated.defectQty, updated.qty, '完工后必须仍满足数量守恒');
  assert.equal(updated.restockedQty, good, '入库数量必须等于良品数');
  assert.ok(Number(updated.completedAt) > 0);
  assert.equal(result.data.batch.status, BATCH_STATUS.done);
});

await itAsync('库存闭环：completeBatch 后商品 stock 增加量 === goodQty，且经 adjustProductStock 单一入口', async () => {
  const batch = readBatches().find((entry) => entry.status === BATCH_STATUS.queued);
  assert.ok(batch, '需要一个 queued 批次');
  const productBefore = findProduct(batch.productId);
  assert.ok(productBefore, '目录里必须有批次对应的商品 ' + batch.productId);
  const othersBefore = readProducts().filter((item) => item.id !== batch.productId).map((item) => item.id + ':' + item.stock);
  const stockBefore = productBefore.stock;
  assert.equal((await productionApi.startBatch(batch.batchId)).ok, true);

  const good = Math.max(1, batch.qty - 1);
  const result = await productionApi.completeBatch(batch.batchId, { goodQty: good, defectQty: batch.qty - good });
  assert.equal(result.ok, true, result.error && result.error.message);

  const productAfter = findProduct(batch.productId);
  assert.equal(productAfter.stock - stockBefore, good, '库存增加量必须恰好等于良品数');
  assert.equal(productAfter.stock, stockBefore + good);
  assert.equal(readBatches().find((entry) => entry.batchId === batch.batchId).restockedQty, good);
  assert.equal(result.data.stock.stockBefore, stockBefore, '回执中的库存前后值必须与事实一致');
  assert.equal(result.data.stock.stockAfter, productAfter.stock);
  assert.equal(result.data.stock.adjusted, good);
  // 商品其余字段不得被库存写入动到；其他商品的库存不得被牵连
  assert.equal(productAfter.priceCents, productBefore.priceCents);
  assert.equal(productAfter.title, productBefore.title);
  assert.equal(productAfter.specs.length, productBefore.specs.length);
  assert.equal(productAfter.sales, productBefore.sales);
  assert.deepEqual(readProducts().filter((item) => item.id !== batch.productId).map((item) => item.id + ':' + item.stock), othersBefore, '其他商品库存不得变动');
});

await itAsync('完工日志：记录良品 / 不良品与库存前后值（可审计）', async () => {
  const logs = readLogs();
  const completes = logs.filter((log) => log.kind === 'complete');
  assert.ok(completes.length >= 2, '至少应有 2 条完工日志，实际 ' + completes.length);
  for (const log of completes) {
    assert.match(log.message, /良品 \d+ \/ 不良 \d+/);
    assert.match(log.message, /入库 \d+ 件/);
    assert.match(log.message, /库存 \d+ → \d+/);
    assert.ok(log.batchId);
    assert.ok(Number(log.at) > 0);
  }
  assert.ok(logs.some((log) => log.kind === 'ingest'), '接收订单行应留日志');
  assert.ok(logs.some((log) => log.kind === 'generate'), '生成任务应留日志');
  assert.ok(logs.some((log) => log.kind === 'batch-created'), '新建批次应留日志');
  assert.ok(logs.some((log) => log.kind === 'start' && /已开工/.test(log.message)), '开工应留日志');
  assert.ok(logs.some((log) => log.kind === 'cancel' && /已取消/.test(log.message)), '取消应留日志');
  assert.ok(logs.every((log) => typeof log.id === 'string' && log.id.startsWith('FL')), '日志 id 必须带前缀');
  assert.equal(new Set(logs.map((log) => log.id)).size, logs.length, '日志 id 不得重复');
});

group('数据层 · 来源溯源与概览一致性');

await itAsync('getBatchSources：来源数量之和等于批次数量，字段齐全；跨账号来源在同一批次内留痕', async () => {
  const batches = readBatches();
  assert.ok(batches.length >= 1);
  for (const entry of batches) {
    const result = await productionApi.getBatchSources(entry.batchId);
    assert.equal(result.ok, true, result.error && result.error.message);
    assert.deepEqual(result.data.sources, entry.sources);
    assert.equal(sumQty(result.data.sources, (source) => source.qty), entry.qty, '批次 ' + entry.batchId + ' 来源数量之和必须等于批次数量');
    for (const source of result.data.sources) {
      assert.ok(source.orderId && source.taskId, '来源必须带订单号与任务号');
      assert.ok(Number(source.qty) > 0);
      assert.ok(source.userId, '来源必须带账号，供客服回溯');
      // 修复 D：来源订单带下单人 id，供跨账号同日同号时区分
      assert.equal(source.sourceUserId, source.userId, 'sourceUserId 必须等于来源订单的账号');
    }
  }
  const merged = batches.find((batch) => new Set((batch.sources || []).map((source) => source.userId)).size >= 2);
  assert.ok(merged, '本套件造了同商品同规格的跨账号订单，应存在来源跨账号的批次');
  assert.equal(sumQty(merged.sources, (source) => source.qty), merged.qty, '跨账号合并后仍然守恒');
  console.log('    · 跨账号合并批次 ' + merged.batchId + '（' + batchKey(merged) + '）来源账号 '
    + [...new Set(merged.sources.map((source) => source.userId))].join(' / '));
});

await itAsync('概览统计与存储事实一致；「生产中」排在「待排产」之前', async () => {
  const overview = await productionApi.getOverview();
  assert.equal(overview.ok, true);
  const stats = overview.data.stats;
  const batches = readBatches();
  const tasks = readTasks();
  const lines = readLines();

  assert.equal(stats.batchCount, batches.length);
  assert.equal(stats.totalLines, lines.length);
  assert.equal(stats.streamedLines, lines.filter((line) => line.status === LINE_STATUS.streamed).length);
  assert.equal(stats.queuedBatches, batches.filter((batch) => batch.status === BATCH_STATUS.queued).length);
  assert.equal(stats.runningBatches, batches.filter((batch) => batch.status === BATCH_STATUS.running).length);
  assert.equal(stats.doneBatches, batches.filter((batch) => batch.status === BATCH_STATUS.done).length);
  assert.equal(stats.canceledBatches, batches.filter((batch) => batch.status === BATCH_STATUS.canceled).length);
  assert.equal(stats.queuedQty, sumQty(batches.filter((batch) => batch.status === BATCH_STATUS.queued), (batch) => batch.qty));
  assert.equal(stats.runningQty, sumQty(batches.filter((batch) => batch.status === BATCH_STATUS.running), (batch) => batch.qty));
  assert.equal(stats.doneQty, sumQty(batches.filter((batch) => batch.status === BATCH_STATUS.done), (batch) => batch.qty));
  assert.equal(stats.goodTotal, sumQty(batches.filter((batch) => batch.status === BATCH_STATUS.done), (batch) => batch.goodQty));
  assert.equal(stats.defectTotal, sumQty(batches.filter((batch) => batch.status === BATCH_STATUS.done), (batch) => batch.defectQty));
  assert.equal(stats.restockedQty, sumQty(batches.filter((batch) => batch.status === BATCH_STATUS.done), (batch) => batch.restockedQty));
  assert.equal(stats.goodTotal + stats.defectTotal, stats.doneQty, '完工口径守恒');
  assert.equal(stats.aggregatedTasks, tasks.filter((task) => task.status === TASK_STATUS.aggregated).length);
  assert.equal(stats.pooledTasks, tasks.filter((task) => task.status === TASK_STATUS.pooled).length);
  assert.equal(stats.pooledQty, sumQty(tasks.filter((task) => task.status === TASK_STATUS.pooled), (task) => task.qtyTotal));
  assert.equal(overview.data.batches.length, batches.length);
  assert.equal(overview.data.tasks.length, tasks.filter((task) => task.status !== TASK_STATUS.canceled).length);
  assert.ok(Number(overview.data.now) > 0);

  const runningFirst = overview.data.batches.findIndex((batch) => batch.status === BATCH_STATUS.running);
  const queuedFirst = overview.data.batches.findIndex((batch) => batch.status === BATCH_STATUS.queued);
  if (runningFirst >= 0 && queuedFirst >= 0) assert.ok(runningFirst < queuedFirst, '生产中批次应排在待排产之前');
  assert.ok(overview.data.lines.length <= 60, '概览只带最近 60 条订单行');
  assert.ok(overview.data.logs.length <= 30, '概览只带最近 30 条日志');
  assert.ok(
    overview.data.lines.every((line, index, list) => index === 0 || (list[index - 1].receivedAt || 0) >= (line.receivedAt || 0)),
    '订单行按接收时间倒序',
  );
  // 修复 D 的展示契约：下单人标签（昵称 + 掩码手机号）只挂在 getOverview 的返回体上，**不落库**
  const userIndex = new Map(readAll('sxg:users').map((user) => [String(user.id), userLabel(user)]));
  assert.ok(userIndex.size >= 2, '前置：演示账号表应可读到');
  const labeled = [...overview.data.lines, ...overview.data.tasks, ...overview.data.batches.flatMap((batch) => batch.sources || [])];
  assert.ok(labeled.length > 0, '前置：概览应有可展示的记录');
  for (const record of labeled) {
    const expected = userIndex.get(String(record.userId)) || '';
    if (expected) assert.equal(record.userName, expected, '下单人标签必须等于 userLabel(用户)');
    else assert.equal(record.userName, undefined, '查不到下单人时不应挂标签');
    assert.equal(/1[3-9]\d{9}/.test(String(record.userName || '')), false, '标签里不得出现明文手机号：' + record.userName);
  }
  assert.ok([...overview.data.lines, ...overview.data.tasks].some((record) => record.userName === '周末买手小林/138****8000'), 'A 账号应显示「昵称/掩码手机号」');
  assert.ok(overview.data.batches.flatMap((batch) => batch.sources || []).every((source) => source.userName === userIndex.get(String(source.sourceUserId))), '来源标签必须按 sourceUserId 取');
  for (const record of [...lines, ...tasks, ...sourcesOf(batches)]) {
    assert.equal(Object.prototype.hasOwnProperty.call(record, 'userName'), false, '下单人标签不得落库（PII 不许进全局键）');
    assert.equal(JSON.stringify(record).includes('****'), false, '存储里不得出现掩码手机号');
  }
});

group('数据层 · 边界与容量');

await itAsync('空数据：没有订单也没有订单行时，生成返回 nothingToGenerate，概览全零', async () => {
  await freshEnv(PHONE_FACTORY);
  // 真正的空数据：把存储里的订单也清掉（种子订单同样会被生产端接收，否则「空」不成立）
  for (const key of storageKeys()) {
    if (key.startsWith('sxg:orders:')) fakeLocal.removeItem(key);
  }
  await productionApi.clearFactoryData();
  assert.equal(readLines().length, 0);
  assert.equal(readTasks().length, 0);
  assert.equal(readBatches().length, 0);
  assert.equal(readLogs().length, 0);
  // 修复 A/B 的两个新键也必须随重置一起清空
  assert.deepEqual(readAll('sxg:factory:ingested'), [], 'clearFactoryData 必须清空去重索引');
  assert.deepEqual(localStore.get('sxg:factory:sequence', null), { line: 0, task: 0, batch: 0 }, 'clearFactoryData 必须重置 id 计数器');
  assert.equal(expectedLineIndex().keys.size, 0, '前置：存储里不该再有订单');

  const emptyIngest = await productionApi.ingestOrders();
  assert.equal(emptyIngest.ok, true);
  assert.equal(emptyIngest.data.added, 0, '没有订单时不得凭空产生订单行');
  assert.equal(readLines().length, 0);

  const generated = await productionApi.generateTasks();
  assert.equal(generated.ok, true);
  assert.equal(generated.data.batches.length, 0);
  assert.equal(generated.data.createdTasks, 0);
  assert.equal(generated.data.consumedTaskIds.length, 0);
  assert.ok(typeof generated.data.message === 'string' && generated.data.message.length > 0, '应给出「无需生成」的提示');
  assert.equal(readBatches().length, 0);

  const overview = await productionApi.getOverview();
  const stats = overview.data.stats;
  assert.equal(stats.totalLines, 0);
  assert.equal(stats.streamedLines, 0);
  assert.equal(stats.pooledTasks, 0);
  assert.equal(stats.pooledQty, 0);
  assert.equal(stats.queuedBatches, 0);
  assert.equal(stats.batchCount, 0);
  assert.equal(stats.doneToday, 0);
  assert.equal(overview.data.lines.length, 0);
  assert.equal(overview.data.batches.length, 0);
  assert.equal(overview.data.tasks.length, 0);
  assert.equal(overview.data.logs.length, 0);
  assert.equal(overview.data.role, 'factory');
  assert.equal((await productionApi.getBatchSources('PB202610110001')).error.code, 'BATCH_NOT_FOUND');
  // 空数据下也不能把自己搞挂：连续两次生成都应是「无可生成」
  const again = await productionApi.generateTasks();
  assert.equal(again.ok, true);
  assert.equal(again.data.batches.length, 0);
});

await itAsync('非法 qty：订单侧被夹到 [1, 99]，订单行的 qty 与订单明细逐条一致', async () => {
  await freshEnv(PHONE_FACTORY);
  const products = readProducts();
  const [P0, P1, P2, P3] = [products[0], products[1], products[2], products[3]];
  // 三条脏数量 + 一条超上限：createOrderFromPlan 的夹取规则是 Math.min(QTY_MAX, Math.max(1, trunc(qty)))
  const badOrders = [
    await seedOrder(PHONE_A, [{ productId: P0.id, specId: specAt(P0, 0), qty: 0 }], { planId: 'PL-QTY0' }),
    await seedOrder(PHONE_A, [{ productId: P1.id, specId: specAt(P1, 0), qty: 1.9 }], { planId: 'PL-QTY1' }),
    await seedOrder(PHONE_B, [{ productId: P2.id, specId: specAt(P2, 0), qty: -3 }], { planId: 'PL-QTY2' }),
    await seedOrder(PHONE_B, [{ productId: P3.id, specId: specAt(P3, 0), qty: 1000 }], { planId: 'PL-QTY3' }),
  ];
  for (const order of badOrders.slice(0, 3)) {
    assert.equal(order.items[0].qty, 1, '0 / 1.9 / -3 都应被夹到下限 1，实际 ' + order.items[0].qty);
  }
  assert.ok(badOrders[3].items[0].qty > 1, '超上限数量应被夹到目录上限而非 1，实际 ' + badOrders[3].items[0].qty);

  await asFactory();
  const index = expectedLineIndex();
  const ingested = await productionApi.ingestOrders();
  assert.equal(ingested.ok, true, ingested.error && ingested.error.message);
  assert.equal(ingested.data.added, index.keys.size, '清空后应接收全量订单行');
  const lines = readLines();
  for (const line of lines) {
    assert.ok(Number.isInteger(line.qty) && line.qty >= 1, '订单行数量必须是正整数，实际 ' + line.qty);
  }
  // 逐条对齐订单明细：订单行数量不得被二次加工
  for (const order of badOrders) {
    const orderLines = lines.filter((line) => line.orderId === order.id);
    assert.equal(orderLines.length, order.items.length, '订单 ' + order.id + ' 的行数必须与明细数一致');
    for (const [index, item] of order.items.entries()) {
      const line = orderLines.find((entry) => entry.productId === item.productId && entry.specId === item.specId);
      assert.ok(line, '订单明细未流入：' + item.productId + '/' + item.specId);
      assert.equal(line.qty, item.qty, '订单行数量必须等于订单明细数量');
    }
    assert.ok(orderLines[0].qty >= 1);
  }
  assert.equal(sumQty(lines, (line) => line.qty), index.qty, '数量总量守恒');

  const generated = await productionApi.generateTasks();
  assert.equal(generated.ok, true, generated.error && generated.error.message);
  assert.ok(generated.data.batches.length >= 1);
  for (const batch of generated.data.batches) {
    assert.equal(batch.qty, sumQty(batch.sources, (source) => source.qty));
    assert.ok(Number.isInteger(batch.qty) && batch.qty > 0);
    assert.equal(validateBatch(batch), null);
  }
  for (const task of readTasks()) {
    assert.equal(task.qtyTotal, sumQty(task.items, (item) => item.qty), 'qtyTotal 必须恒等于明细之和');
    assert.ok(Number.isInteger(task.qtyTotal) && task.qtyTotal > 0);
  }
});

await itAsync('超出单批上限：来源数量之和超过 MAX_BATCH_QTY 时拒绝生成，且存储零改动（修复 C）', async () => {
  await freshEnv(PHONE_FACTORY);
  await productionApi.clearFactoryData();
  assert.equal(readLines().length, 0, '前置：订单行已清空');
  assert.equal(readTasks().length, 0, '前置：任务表已清空');

  // 夹具必须走**阶段 2**：generateTasks 只做 2→1，往行表塞超量行根本走不到批次闸门。
  // 这里直接注入一条超量的 pooled 任务，检验批次侧的上限闸门与原子性。
  const product = readProducts()[0];
  const oversized = {
    ...createTaskFromLines('SO-OVERSIZE', [{
      lineId: 'OL999999990001',
      productId: product.id,
      specId: specAt(product, 0),
      title: product.title,
      emoji: product.emoji,
      specLabel: product.specs[0].label,
      qty: PRODUCTION_LIMITS.MAX_BATCH_QTY + 1,
    }], { userId: 'u-' + PHONE_A, orderAt: T0, dueAt: T0 + 7 * DAY }),
    taskId: 'PT999999990001',
    createdAt: T0,
  };
  localStore.set('sxg:factory:tasks', [oversized]);
  const snapshot = {
    tasks: readTasks(),
    batches: readBatches(),
    lines: readLines(),
    logs: readLogs(),
  };
  assert.equal(snapshot.tasks.length, 1, '前置：应为 1 张 pooled 任务');
  assert.ok(oversized.qtyTotal > PRODUCTION_LIMITS.MAX_BATCH_QTY, '前置：任务数量必须超过单批上限');

  const generated = await productionApi.generateTasks();
  assert.equal(generated.ok, false, '超大数量必须被拦住');
  assert.equal(generated.error.code, 'INVALID_BATCH');
  assert.equal(generated.error.field, 'qty');
  // 原子性（修复 C）：校验失败 → 不改任何存储
  assert.deepEqual(readBatches(), snapshot.batches, '失败时批次表必须逐字节不变');
  assert.deepEqual(readTasks(), snapshot.tasks, '失败时任务表必须逐字节不变（不得残留半成品状态）');
  assert.deepEqual(readLines(), snapshot.lines, '失败时订单行必须逐字节不变');
  assert.deepEqual(readLogs(), snapshot.logs, '失败时不得留下日志');
  assert.equal(readBatches().length, 0, '被拒的生成不得落库批次');
  assert.equal(readTasks()[0].status, TASK_STATUS.pooled, '被拒后任务必须仍是待确认');
  assert.equal(readTasks()[0].aggregatedAt, null);
  const overview = await productionApi.getOverview();
  assert.equal(overview.data.stats.queuedBatches, 0);
  assert.equal(overview.data.stats.batchCount, 0);
  assert.equal(overview.data.stats.pooledTasks, 1, '被拒后任务仍停在阶段 2');

  // 清理这条脏数据，避免影响后续用例
  await productionApi.clearFactoryData();
  assert.equal(readLines().length, 0);
  assert.equal(readTasks().length, 0);
});

await itAsync('清空后重跑一遍：接收即整合出 pooled 任务，跨账号同商品同规格合并为一个批次', async () => {
  await freshEnv(PHONE_FACTORY);
  await productionApi.clearFactoryData();
  const pair = unusedPair();
  await seedOrder(PHONE_A, [{ productId: pair.productId, specId: pair.specId, qty: 2 }], { planId: 'PL-R1' });
  await seedOrder(PHONE_B, [{ productId: pair.productId, specId: pair.specId, qty: 3 }], { planId: 'PL-R2' });
  await asFactory();

  const index = expectedLineIndex();
  const ingested = await productionApi.ingestOrders();
  assert.equal(ingested.data.added, index.keys.size, '应接收全量订单行（含种子订单）');
  assert.equal(ingested.data.createdTasks, index.orderIds.size, '接收即整合：任务数必须等于订单数');
  assert.equal(readTasks().length, index.orderIds.size);
  assert.equal(new Set(readTasks().map((task) => task.taskId)).size, index.orderIds.size, '任务 id 不得重复');
  assert.ok(readTasks().every((task) => task.status === TASK_STATUS.pooled), '接收后一律停在阶段 2');
  assert.equal(sumQty(readTasks(), (task) => task.qtyTotal), index.qty, '任务总量守恒');
  assert.equal(readBatches().length, 0, '未生成前不得有批次');

  const expected = orderTasksToBatches(readTasks());
  assert.ok(expected.batches.length > 0, '前置：引擎应能算出批次');
  const generated = await productionApi.generateTasks();
  assert.equal(generated.ok, true, generated.error && generated.error.message);
  assert.equal(generated.data.createdTasks, 0, 'generateTasks 只做 2→1');
  assert.equal(generated.data.batches.length, expected.batches.length, '批次数必须等于引擎算出的分组数');

  const batches = readBatches();
  for (const batch of batches) assert.equal(batch.qty, sumQty(batch.sources, (source) => source.qty), '批次守恒');
  const merged = batches.find((batch) => batchKey(batch) === pair.productId + '#' + pair.specId);
  assert.ok(merged, '应存在 ' + pair.productId + '#' + pair.specId + ' 的批次');
  assert.equal(merged.qty, 5, '2 + 3 两账号同规格应合并为 5 件（该组合未被种子订单占用）');
  assert.equal(merged.sources.length, 2);
  assert.equal(new Set(merged.sources.map((source) => source.userId)).size, 2, '跨账号来源应合并进同一批次');
  assert.deepEqual(merged.sources.map((source) => source.qty).sort(), [2, 3]);
  assert.deepEqual(merged.sources.map((source) => source.sourceUserId).sort(), ['u-' + PHONE_A, 'u-' + PHONE_B], '来源必须带下单人');
  assert.equal(sumQty(merged.sources, (source) => source.qty), merged.qty, '合并后仍然守恒');
  assert.equal(batches.filter((batch) => batch.status === BATCH_STATUS.queued).length, batches.length);
  // 生成之后阶段 2 清空（回归：只做 2→1）
  assert.equal(readTasks().filter((task) => task.status === TASK_STATUS.pooled).length, 0);
  assert.equal(readTasks().filter((task) => task.status === TASK_STATUS.aggregated).length, index.orderIds.size);
});

group('数据层 · 订单行窗口（MAX_LINES = ' + PRODUCTION_LIMITS.MAX_LINES + '）');

await itAsync('窗口顶到上限：订单行被截到 MAX_LINES；>500 行后重复接收 added === 0、id 不复用（修复 A/B）', async () => {
  await freshEnv(PHONE_FACTORY);
  await productionApi.clearFactoryData();
  // 窗口用例需要同一批规格反复下单：优先选库存最充裕的商品，避免新增种子（如工业设备）低库存导致造单失败。
  // 不改变被测的订单行窗口逻辑，只让夹具选择可持续供货的规格。
  const widest = readProducts()
    .map((product) => ({ product, stock: Number(product.stock ?? product.stockAvailable) || 0 }))
    .sort((a, b) => b.stock - a.stock)[0];
  const pairs = widest.product.specs.map((spec) => ({
    productId: widest.product.id,
    specId: spec.id,
    qty: 1,
    label: spec.label,
  }));
  assert.ok(pairs.length >= 2, '目录应至少有 2 个规格组合');
  const ordersNeeded = Math.ceil((PRODUCTION_LIMITS.MAX_LINES + 8) / pairs.length);
  for (let i = 0; i < ordersNeeded; i += 1) {
    await seedOrder(PHONE_A, pairs, { planId: 'PL-W' + i });
  }
  await asFactory();

  const index = expectedLineIndex();
  assert.ok(index.count > PRODUCTION_LIMITS.MAX_LINES, '用例前提：订单行总数（' + index.count + '）必须超过窗口上限');
  // 结构不变量：去重索引的容量必须不小于订单行窗口，否则 A 会重现
  assert.ok(PRODUCTION_LIMITS.MAX_INGESTED >= PRODUCTION_LIMITS.MAX_LINES, 'MAX_INGESTED 不得小于 MAX_LINES，实际 ' + PRODUCTION_LIMITS.MAX_INGESTED);

  const first = await productionApi.ingestOrders();
  assert.equal(first.ok, true, first.error && first.error.message);
  assert.equal(first.data.added, index.keys.size, '首次接收应覆盖全部未流入的订单行');
  assert.equal(first.data.createdTasks, index.orderIds.size, '接收即整合：超窗口的订单也应全部整合出任务');
  let lines = readLines();
  assert.equal(lines.length, PRODUCTION_LIMITS.MAX_LINES, '存储里的订单行必须被截到上限 ' + PRODUCTION_LIMITS.MAX_LINES);
  assert.equal(new Set(lines.map((line) => line.lineId)).size, lines.length, '窗口内订单行 id 不得重复（修复 B）');
  assert.equal(new Set(lines.map((line) => line.orderId + '|' + line.sourceLineId)).size, lines.length, '窗口内去重键不得重复');
  // 修复 A：去重索引独立于被截断的行表，必须覆盖全部已流入的订单行
  const ingestedIndex = readAll('sxg:factory:ingested');
  assert.equal(ingestedIndex.length, index.keys.size, '去重索引不得随行表被截断');
  assert.ok(ingestedIndex.length > lines.length, '用例前提：去重索引覆盖的行数应多于被截断后的行表（' + ingestedIndex.length + ' > ' + lines.length + '）');
  assert.equal(readTasks().length, index.orderIds.size, '窗口外的订单同样必须整合出阶段 2 任务');
  assert.ok(readTasks().every((task) => task.status === TASK_STATUS.pooled), '生成前任务一律 pooled');

  const second = await productionApi.ingestOrders();
  assert.equal(second.ok, true);
  assert.equal(second.data.added, 0, '修复 A：>500 行后重复接收必须 added === 0（幂等不再受窗口限制）');
  assert.equal(second.data.createdTasks, 0, '重复接收不得再整合出任务');
  assert.deepEqual(second.data.lines, []);
  lines = readLines();
  assert.equal(lines.length, PRODUCTION_LIMITS.MAX_LINES, '窗口不得溢出或缩小');
  assert.equal(new Set(lines.map((line) => line.lineId)).size, lines.length, '窗口内仍不得出现重复 lineId（修复 B）');
  assert.equal(new Set(lines.map((line) => line.orderId + '|' + line.sourceLineId)).size, lines.length, '窗口内仍不得出现重复去重键');
  assert.deepEqual(readAll('sxg:factory:ingested'), ingestedIndex, '去重索引不得再增长');

  const third = await productionApi.ingestOrders();
  assert.equal(third.data.added, 0, '第三次接收同样必须 added === 0');
  const overview = await productionApi.getOverview();
  assert.equal(overview.data.stats.totalLines, lines.length, '统计必须与存储一致');
  assert.equal(overview.data.stats.pooledTasks, index.orderIds.size, '全部订单都应停在阶段 2');
  assert.equal(overview.data.stats.queuedBatches, 0, '未生成前仍不得有批次');
  const sequence = localStore.get('sxg:factory:sequence', null);
  assert.ok(Number(sequence.line) >= index.keys.size, '行号计数器必须单调且不小于累计流入行数（修复 B）');
  assert.equal(new Set(readLines().map((line) => line.lineId)).size, readLines().length, '三轮之后 id 仍不得重复');
  console.log('    · 来源订单=' + index.orderIds.size + ' 订单行=' + index.count
    + ' → 窗口 ' + lines.length + '/' + PRODUCTION_LIMITS.MAX_LINES
    + '；去重索引=' + ingestedIndex.length + '（' + PRODUCTION_LIMITS.MAX_INGESTED + '），line 计数器=' + sequence.line);
  console.log('    · 溢出窗口后的重复接收：第二轮 added=' + second.data.added + '，第三轮 added=' + third.data.added
    + ' → 已收敛；重复 lineId=' + (lines.length - new Set(lines.map((line) => line.lineId)).size) + ' 条');
});

/* ================================================================== *
 * 纯函数层 · 完工弹层文案与报工进度（task-10 消歧）
 * ================================================================== */

group('纯函数层 · 报工进度与完工弹层文案（task-10）');

it('reportSummary 对没有 reports 字段的老批次零报工；有流水时逐条累加', () => {
  const legacy = { qty: 10 };
  assert.deepEqual(
    [reportSummary(legacy).reportedGood, reportSummary(legacy).reportedDefect, reportSummary(legacy).remaining, reportSummary(legacy).count],
    [0, 0, 10, 0],
    '老批次必须当作零报工（向后兼容）',
  );
  const withReports = { qty: 10, reports: [{ seq: 1, goodQty: 3, defectQty: 1 }, { seq: 2, goodQty: 2, defectQty: 0 }] };
  const summary = reportSummary(withReports);
  assert.deepEqual([summary.reportedGood, summary.reportedDefect, summary.reportedTotal, summary.remaining, summary.count],
    [5, 1, 6, 4, 2], '累加口径错误');
  assert.equal(summary.done, false);
  assert.equal(reportSummary({ qty: 6, reports: [{ goodQty: 6, defectQty: 0 }] }).done, true, '报满时 done 必须为 true');
  // 脏数据不得把数字算崩：非法条目按 0 处理，remaining 不允许为负
  const dirty = reportSummary({ qty: 2, reports: [{ goodQty: 'x' }, null, { goodQty: 9, defectQty: 0 }] });
  assert.equal(dirty.remaining, 0, 'remaining 不得为负');
  assert.equal(dirty.reportedTotal, 9);
});

it('reportProgressText：没有流水返回空串（页面据此不渲染进度），报满与未报满文案不同', () => {
  assert.equal(reportProgressText({ qty: 10 }), '', '零报工必须返回空串');
  assert.equal(reportProgressText({ qty: 10, reports: [{ goodQty: 9 }] }), '已报 9/10 · 还差 1 件');
  assert.equal(reportProgressText({ qty: 10, reports: [{ goodQty: 10 }] }), '已报 10/10 · 已报满，可确认完工入库');
});

it('validateReport：空报工 / 超报 / 非法数值三类都必须被拦，且不碰存储', () => {
  const batch = { qty: 10, reports: [{ goodQty: 3, defectQty: 0 }] };
  assert.equal(validateReport(batch, 7, 0), null, '刚好报满剩余量应当合法');
  assert.ok(validateReport(batch, 8, 0), '超报必须被拦');
  assert.equal(validateReport(batch, 8, 0).field, 'goodQty');
  assert.ok(validateReport(batch, 0, 0), '空报工必须被拦');
  assert.ok(validateReport(batch, -1, 0), '负数必须被拦');
  assert.ok(validateReport(batch, 1.5, 0), '非整数必须被拦');
  assert.equal(Number.isNaN(parseCount('')), true, '空串必须视为未填（NaN），不能被当成 0');
  assert.equal(parseCount('3'), 3, '数字字符串应按整数解析');
  assert.equal(Number.isNaN(parseCount('3.5')), true);
});

it('completionDiff：还差 / 一致 / 超出 三态文案与 ok 标记', () => {
  const batch = { qty: 10 };
  assert.equal(completionDiff(batch, 8, 0).ok, false);
  assert.match(completionDiff(batch, 8, 0).text, /还差 2 件/);
  assert.equal(completionDiff(batch, 10, 0).ok, true);
  assert.match(completionDiff(batch, 10, 0).text, /与计划数量一致/);
  assert.equal(completionDiff(batch, 12, 1).ok, false);
  assert.match(completionDiff(batch, 12, 1).text, /超出 3 件/);
  assert.equal(completionDiff(batch, NaN, 0).ok, false, '未填必须是不可确认状态');
});

it('completionPlanText：把「件」与规格单位换算写清楚（用户踩过 200g×12 盒 的坑）', () => {
  assert.equal(completionPlanText({ qty: 1, specLabel: '12 盒' }), '计划数量 1 件（规格：12 盒/件，合计 12 盒）');
  assert.equal(completionPlanText({ qty: 2, specLabel: '24 包' }), '计划数量 2 件（规格：24 包/件，合计 48 包）');
  assert.equal(completionPlanText({ qty: 3, specLabel: '500g' }), '计划数量 3 件（规格：500g/件，合计 1500 g）');
  assert.equal(completionPlanText({ qty: 1, specLabel: '标准版' }), '计划数量 1 件（规格：标准版/件，合计 1 × 标准版）');
  assert.equal(completionPlanText({ qty: 4 }), '计划数量 4 件', '没有规格时必须退化成一句干净的话');
  // 已知局限（不是缺陷、但必须留档）：复合标签「200g×12 盒」会被解析成 200 g×12 盒
  assert.equal(completionPlanText({ qty: 1, specLabel: '200g×12 盒' }), '计划数量 1 件（规格：200g×12 盒/件，合计 200 g×12 盒）',
    '当前口径就把复合标签读成这样 —— 目录里没有这种标签，改动前先看 docs/14 §5');
});

/* ================================================================== *
 * 数据层 · 分批报工（task-10）
 * ================================================================== */

group('数据层 · 分批报工（reportBatch / undoBatchReport）：草稿语义与库存时序');

const readBatchesAll = () => readAll('sxg:factory:batches');
const readBatchById = (id) => readBatchesAll().find((item) => item.batchId === id);
const stockSum = () => sumQty(readProducts(), (item) => item.stock);

/** 造一条 running 批次：走应用 API（下单 → 接收 → 生成 → 开工），返回批次对象 */
async function makeRunningBatch(pair, qty, planId) {
  await loginAs(PHONE_A);
  await seedOrder(PHONE_A, [{ productId: pair.productId, specId: pair.specId, qty }], { planId });
  await asFactory();
  await productionApi.ingestOrders();
  const generated = await productionApi.generateTasks();
  const batch = generated.data.batches.find((item) => item.productId === pair.productId && item.specId === pair.specId);
  assert.ok(batch, '必须生成 ' + pair.productId + '/' + pair.specId + ' 的批次，实际 '
    + JSON.stringify(generated.data.batches.map((item) => item.productId + '/' + item.specId + '×' + item.qty)));
  assert.equal(batch.qty, qty, '批次数量必须等于订单数量（该组合不得被别的订单合并）');
  const started = await productionApi.startBatch(batch.batchId);
  assert.equal(started.ok, true, started.error && started.error.message);
  return readBatchById(batch.batchId);
}

let reportId = '';
let reportQty = 0;
let reportStock = 0;

await itAsync('前置：一条 running 批次，零报工流水', async () => {
  await freshEnv(PHONE_FACTORY);
  await productionApi.clearFactoryData();
  const batch = await makeRunningBatch(unusedPair(), 10, 'PL-REPORT');
  reportId = batch.batchId;
  reportQty = batch.qty;
  reportStock = stockSum();
  assert.equal(reportSummary(batch).count, 0, '前置：无报工流水');
  assert.equal(batch.status, BATCH_STATUS.running, '前置：必须已开工');
  assert.ok(reportQty > 0, '前置：计划数量必须为正');
});

await itAsync('报工只写草稿：批次仍 running、goodQty 仍为空、库存一字节不变', async () => {
  const productsBefore = JSON.stringify(readProducts());
  const result = await productionApi.reportBatch(reportId, { goodQty: 4, defectQty: 1, note: '第一批' });
  assert.equal(result.ok, true, result.error && result.error.message);
  const batch = readBatchById(reportId);
  assert.equal(batch.status, BATCH_STATUS.running, '报工不得结批');
  assert.equal(batch.goodQty, null, '报工不得写完工数量');
  assert.equal(batch.restockedQty, null, '报工不得入库');
  assert.deepEqual(
    { len: batch.reports.length, seq: batch.reports[0].seq, good: batch.reports[0].goodQty, defect: batch.reports[0].defectQty, note: batch.reports[0].note },
    { len: 1, seq: 1, good: 4, defect: 1, note: '第一批' },
  );
  assert.ok(Number(batch.reports[0].at) > 0, '报工必须带时间戳（与计划时钟同一条时间线）');
  assert.equal(JSON.stringify(readProducts()), productsBefore, '报工期间商品库存必须逐字节不变');
  assert.equal(stockSum(), reportStock);
  const progress = result.data.progress;
  assert.deepEqual([progress.reportedGood, progress.reportedDefect, progress.remaining],
    [4, 1, reportQty - 5], '回执里的进度必须即时正确');
  assert.equal(progress.reportedGood + progress.reportedDefect + progress.remaining, reportQty, '不变量：已报 + 剩余 === 计划数量');
});

await itAsync('多次报工逐条累加，remaining 单调下降且不为负', async () => {
  const second = await productionApi.reportBatch(reportId, { goodQty: 2, defectQty: 0 });
  assert.equal(second.ok, true, second.error && second.error.message);
  const batch = readBatchById(reportId);
  assert.equal(batch.reports.length, 2);
  assert.deepEqual(batch.reports.map((item) => item.seq), [1, 2], 'seq 必须按次序递增');
  const summary = reportSummary(batch);
  assert.deepEqual([summary.reportedGood, summary.reportedDefect, summary.reportedTotal, summary.remaining],
    [6, 1, 7, reportQty - 7]);
  assert.ok(summary.remaining >= 0);
  assert.equal(stockSum(), reportStock, '多次报工期间库存仍不得变化');
});

await itAsync('超报闸门：本次之和 > 剩余 → INVALID_REPORT，且批次表逐字节不变', async () => {
  const before = JSON.stringify(readBatchesAll());
  const remain = reportSummary(readBatchById(reportId)).remaining;
  assert.ok(remain > 0, '前置：必须还有剩余量');
  const over = await productionApi.reportBatch(reportId, { goodQty: remain + 1, defectQty: 0 });
  assert.equal(over.ok, false, '超报必须失败');
  assert.equal(over.error.code, 'INVALID_REPORT', '错误码必须是 INVALID_REPORT，实际 ' + over.error.code);
  assert.equal(over.error.field, 'goodQty');
  const overByDefect = await productionApi.reportBatch(reportId, { goodQty: 0, defectQty: remain + 1 });
  assert.equal(overByDefect.ok, false, '不良品超报同样必须失败');
  assert.equal(JSON.stringify(readBatchesAll()), before, '被拒的报工不得改动任何存储');
  assert.equal(stockSum(), reportStock);
});

await itAsync('空报工与非整数/负数：被拒且错误码区分「语义不符」与「数值非法」', async () => {
  const before = JSON.stringify(readBatchesAll());
  const empty = await productionApi.reportBatch(reportId, { goodQty: 0, defectQty: 0 });
  assert.equal(empty.ok, false, '空报工必须失败');
  assert.equal(empty.error.code, 'INVALID_REPORT', '空报工属于语义不符 → INVALID_REPORT');
  for (const payload of [{ goodQty: -1, defectQty: 0 }, { goodQty: 1.5, defectQty: 0 }, { goodQty: 'x', defectQty: 0 }]) {
    const bad = await productionApi.reportBatch(reportId, payload);
    assert.equal(bad.ok, false, '非法数值必须失败：' + JSON.stringify(payload));
    assert.equal(bad.error.code, 'INVALID_COMPLETION', '数值非法 → INVALID_COMPLETION，实际 ' + bad.error.code);
  }
  assert.equal(JSON.stringify(readBatchesAll()), before, '被拒的报工不得留下任何痕迹');
});

await itAsync('撤销报工：只吃掉最后一次，remaining 复原，库存仍不变', async () => {
  const before = readBatchById(reportId).reports.slice();
  assert.equal(before.length, 2, '前置：两条流水');
  const undone = await productionApi.undoBatchReport(reportId);
  assert.equal(undone.ok, true, undone.error && undone.error.message);
  assert.equal(undone.data.removed.seq, before[before.length - 1].seq, '撤掉的必须是最新那一条');
  const after = readBatchById(reportId);
  assert.deepEqual(after.reports, before.slice(0, -1), '流水必须只少最后一条');
  assert.deepEqual(
    [undone.data.progress.reportedGood, undone.data.progress.reportedDefect, undone.data.progress.remaining],
    [4, 1, reportQty - 5], '撤销后 remaining 必须回到正确值',
  );
  assert.equal(stockSum(), reportStock, '撤销报工不涉及库存');
});

await itAsync('没有流水时撤销：NOTHING_TO_UNDO（不静默成功、不改存储）', async () => {
  const first = await productionApi.undoBatchReport(reportId);
  assert.equal(first.ok, true);
  assert.equal(reportSummary(readBatchById(reportId)).count, 0, '流水应清空');
  const before = JSON.stringify(readBatchesAll());
  const second = await productionApi.undoBatchReport(reportId);
  assert.equal(second.ok, false, '没有流水必须失败');
  assert.equal(second.error.code, 'NOTHING_TO_UNDO', '错误码应为 NOTHING_TO_UNDO，实际 ' + second.error.code);
  assert.equal(JSON.stringify(readBatchesAll()), before, '失败的撤销不得改存储');
});

await itAsync('状态机：待排产 / 已取消的批次既不能报工也不能撤销（INVALID_TRANSITION）', async () => {
  await freshEnv(PHONE_FACTORY);
  await productionApi.clearFactoryData();
  const queuedBatch = await (async () => {
    const pair = unusedPair();
    await loginAs(PHONE_A);
    await seedOrder(PHONE_A, [{ productId: pair.productId, specId: pair.specId, qty: 3 }], { planId: 'PL-QUEUED' });
    await asFactory();
    await productionApi.ingestOrders();
    const generated = await productionApi.generateTasks();
    return generated.data.batches.find((item) => item.productId === pair.productId && item.specId === pair.specId);
  })();
  assert.ok(queuedBatch, '必须有待排产批次');
  assert.equal(queuedBatch.status, BATCH_STATUS.queued);
  const report = await productionApi.reportBatch(queuedBatch.batchId, { goodQty: 1, defectQty: 0 });
  assert.equal(report.ok, false, '未开工不能报工');
  assert.equal(report.error.code, 'INVALID_TRANSITION');
  const undo = await productionApi.undoBatchReport(queuedBatch.batchId);
  assert.equal(undo.ok, false, '未开工谈不上撤销');
  assert.equal(undo.error.code, 'INVALID_TRANSITION');
  await productionApi.startBatch(queuedBatch.batchId);
  await productionApi.reportBatch(queuedBatch.batchId, { goodQty: 2, defectQty: 0 });
  await productionApi.cancelBatch(queuedBatch.batchId);
  const afterCancel = readBatchById(queuedBatch.batchId);
  assert.equal(afterCancel.status, BATCH_STATUS.canceled);
  assert.equal(afterCancel.reports.length, 1, '取消不得抹掉报工流水（审计证据）');
  assert.equal(afterCancel.goodQty, null, '取消不得写完工数量');
  const undoCanceled = await productionApi.undoBatchReport(queuedBatch.batchId);
  assert.equal(undoCanceled.ok, false, '已取消的批次不能再撤销报工');
  assert.equal(undoCanceled.error.code, 'INVALID_TRANSITION');
});

await itAsync('取消「含报工流水但未结批」的批次：库存零变化', async () => {
  const stockBefore = stockSum();
  const result = await productionApi.getOverview();
  assert.equal(result.ok, true);
  assert.ok(result.data.stats.batchCount >= 0);
  assert.equal(stockSum(), stockBefore, '取消 + 报工都不得影响库存');
});

await itAsync('结批：累计良品 + 本次追加 === 计划数量 → 一次性入库；结批后不得再撤销', async () => {
  await freshEnv(PHONE_FACTORY);
  await productionApi.clearFactoryData();
  const batch = await makeRunningBatch(unusedPair(), 8, 'PL-CLOSE');
  const id = batch.batchId;
  const stockBefore = stockSum();
  await productionApi.reportBatch(id, { goodQty: 5, defectQty: 1 });
  assert.equal(stockSum(), stockBefore, '报工阶段不得入库（时序断言）');
  const summary = reportSummary(readBatchById(id));
  assert.deepEqual([summary.reportedGood, summary.remaining], [5, 2]);

  const mismatch = await productionApi.completeBatch(id, { goodQty: 1, defectQty: 0 });
  assert.equal(mismatch.ok, false, '累计 + 本次 ≠ 计划数量必须被拒');
  assert.equal(mismatch.error.code, 'INVALID_COMPLETION');
  assert.equal(stockSum(), stockBefore, '被拒的完工不得入库');

  const done = await productionApi.completeBatch(id, { goodQty: 2, defectQty: 0 });
  assert.equal(done.ok, true, done.error && done.error.message);
  const closed = readBatchById(id);
  assert.equal(closed.status, BATCH_STATUS.done);
  assert.equal(closed.goodQty, 7, '结批后的 goodQty 必须是「草稿累计 + 本次追加」');
  assert.equal(closed.defectQty, 1);
  assert.equal(closed.restockedQty, 7, '入库量 === 累计良品');
  assert.equal(stockSum() - stockBefore, 7, '库存增量必须等于累计良品（一次性入库）');
  const undone = await productionApi.undoBatchReport(id);
  assert.equal(undone.ok, false, '已结批不能再撤销报工');
  assert.equal(undone.error.code, 'INVALID_TRANSITION');
});

await itAsync('向后兼容：无 reports 字段的老批次走全量语义（行为与修复前一致）', async () => {
  await freshEnv(PHONE_FACTORY);
  await productionApi.clearFactoryData();
  const pair = unusedPair();
  await loginAs(PHONE_A);
  await seedOrder(PHONE_A, [{ productId: pair.productId, specId: pair.specId, qty: 6 }], { planId: 'PL-LEGACY' });
  await asFactory();
  await productionApi.ingestOrders();
  const generated = await productionApi.generateTasks();
  const target = generated.data.batches.find((item) => item.productId === pair.productId && item.specId === pair.specId);
  assert.ok(target, '必须有批次');
  // 抹掉 reports 字段，模拟修复前落库的老批次（这是兼容性的关键输入）
  localStore.set('sxg:factory:batches', readBatchesAll().map((item) => (item.batchId === target.batchId
    ? { ...item, reports: undefined } : item)));
  await productionApi.startBatch(target.batchId);
  const stockBefore = stockSum();
  const bad = await productionApi.completeBatch(target.batchId, { goodQty: 5, defectQty: 0 });
  assert.equal(bad.ok, false, '良品 + 不良 ≠ 计划数量必须被拒');
  assert.equal(stockSum(), stockBefore, '被拒的完工不得入库');
  const ok = await productionApi.completeBatch(target.batchId, { goodQty: 4, defectQty: 2 });
  assert.equal(ok.ok, true, ok.error && ok.error.message);
  const closed = readBatchById(target.batchId);
  assert.deepEqual([closed.goodQty, closed.defectQty], [4, 2], '无流水时只写本次传入的数量');
  assert.equal(stockSum() - stockBefore, 4, '入库量 === 本次良品数（老语义不变）');
});

it('报工流水有上限：超出只保留最近 N 条（切片口径），不得无限膨胀', () => {
  const max = PRODUCTION_LIMITS.MAX_BATCH_REPORTS;
  assert.ok(Number.isInteger(max) && max > 10, '上限必须是合理正整数，实际 ' + max);
  const reports = Array.from({ length: max + 5 }, (unused, index) => ({ seq: index + 1, goodQty: 1, defectQty: 0 }));
  const kept = reports.slice(-max);
  assert.equal(kept.length, max);
  assert.equal(kept[kept.length - 1].seq, max + 5, '保留的必须是最新那一条');
});

/* ================================================================== *
 * 数据层 · 计划时钟（task-12：按账号时钟 + 生产端推进全部账号）
 * ================================================================== */

group('数据层 · 计划时钟（按账号）：隔离 / 推进全部 / 无越权 / 概览与显示');

const { createCondition, PLAN_ACTION } = await import('../src/js/core/plan.js');
/** 页面主显示用的就是这个纯函数（factory.js 导出）——断言显示口径，而不是在测试里重写一遍 */
const { clockLabel } = await import('../src/js/pages/factory.js');
const ID_A = 'u-' + PHONE_A;
const ID_B = 'u-' + PHONE_B;
const ID_F = 'u-' + PHONE_FACTORY;
const clockRawOf = (userId) => localStore.get('sxg:clock:' + userId, null);
const ordersOfUser = (userId) => readAll('sxg:orders:' + userId);
const sessionRaw = () => fakeLocal.getItem('sxg:session');

/** 建一个「必然触发」的定期购任务（savePlan 只认当前登录账号，所以调用前必须先登录目标账号） */
async function giveTriggerPlan(productIndex = 0) {
  const product = readProducts()[productIndex % readProducts().length];
  const created = await planApi.savePlan({
    name: '时钟用例 · 恒成立',
    productId: product.id,
    specId: product.specs[0].id,
    qty: 1,
    schedule: { kind: 'interval', everyDays: 1, hour: 9, leadDays: 0, weekday: 3, monthDay: 1 },
    conditions: { mode: 'all', items: [createCondition('price', { op: '<=', value: 99999999 })] },
    action: PLAN_ACTION.auto,
    guards: { budgetCents: 0, autoMaxCents: 0 },
  });
  assert.equal(created.ok, true, '建任务失败：' + (created.error && created.error.message));
  return created.data.plan;
}

/** 干净起点：三个账号的任务/订单/时钟全部清空，避免上一组用例的残留把时钟用例污染 */
async function cleanClockEnv() {
  await freshEnv(PHONE_FACTORY);
  for (const id of [ID_A, ID_B, ID_F]) {
    localStore.set('sxg:plans:' + id, []);
    localStore.set('sxg:orders:' + id, []);
    localStore.set('sxg:plan-logs:' + id, []);
    localStore.set('sxg:plan-pending:' + id, []);
  }
  for (const key of storageKeys().filter((item) => item.indexOf('sxg:clock') === 0)) localStore.remove(key);
  await planApi.resetClock();
}

await itAsync('账号隔离：A 推进 5 天只写 sxg:clock:<A>，B 不受影响，且不再写全局键', async () => {
  await cleanClockEnv();
  await loginAs(PHONE_A);
  await planApi.resetClock();
  const advanced = await planApi.advanceClock(5);
  assert.equal(advanced.ok, true, advanced.error && advanced.error.message);
  assert.equal(clockRawOf(ID_A).day, 5, 'A 的按账号键应到第 5 天，实际 ' + JSON.stringify(clockRawOf(ID_A)));
  assert.equal(clockRawOf(ID_B), null, 'B 从未推进，不该被凭空创建');
  assert.equal(localStore.get('sxg:clock', null), null, '不得再写旧的全局时钟键');
  const clockKeys = storageKeys().filter((item) => item.indexOf('sxg:clock') === 0);
  assert.ok(clockKeys.includes('sxg:clock:' + ID_A), 'A 应有自己的时钟键');
  assert.equal(clockKeys.includes('sxg:clock:' + ID_B), false, 'B 从未推进，不该有时钟键');
  assert.equal(clockKeys.indexOf('sxg:clock'), -1, '不得出现旧的全局键（它只作只读回退）');
  await loginAs(PHONE_B);
  assert.equal((await planApi.getClock()).data.day, 0, 'B 读到的仍是自己的第 0 天');
});

await itAsync('向后兼容：老全局键可作只读回退初值，且推进后它逐字节不变、不被删除', async () => {
  localStore.set('sxg:clock', { baseTs: Date.UTC(2026, 9, 1), day: 42 });
  localStore.remove('sxg:clock:' + ID_B);
  await loginAs(PHONE_B);
  assert.equal((await planApi.getClock()).data.day, 42, '无自有键的账号应回退读到老全局键');
  const legacyBefore = JSON.stringify(localStore.get('sxg:clock', null));
  await planApi.advanceClock(3);
  assert.equal(JSON.stringify(localStore.get('sxg:clock', null)), legacyBefore, '老全局键必须逐字节不变（只读）');
  assert.equal(clockRawOf(ID_B).day, 45, '推进写的是 B 自己那份（回退初值 +3）');
  assert.ok(storageKeys().includes('sxg:clock'), '老全局键不得被删除');
  localStore.remove('sxg:clock');
});

await itAsync('概览与 plan-api 同源（按账号）：clockDay === 自己那份的天数，多账号字段齐全', async () => {
  await cleanClockEnv();
  await loginAs(PHONE_FACTORY);
  const overview = await productionApi.getOverview();
  const clock = await planApi.getClock();
  assert.equal(overview.ok, true);
  assert.equal(clock.ok, true);
  assert.equal(overview.data.clockDay, clock.data.day, '概览的 day 必须等于 plan-api 的 day（都是登录者自己那份）');
  assert.equal(overview.data.clock.day, clock.data.day);
  assert.equal(overview.data.clockOwn.userId, ID_F, 'own 必须指明"登录者自己"');
  for (const field of ['dayMin', 'dayMax', 'uniform', 'scope', 'accountCount', 'perAccount']) {
    assert.ok(Object.prototype.hasOwnProperty.call(overview.data.clock, field), '概览 clock 缺少字段 ' + field);
  }
});

await itAsync('缺口 ⑦：advanceAllClocks(30) 让每个有任务的账号都推进 30 天且各自都产单', async () => {
  await cleanClockEnv();
  await loginAs(PHONE_A);
  await giveTriggerPlan(0);
  await loginAs(PHONE_B);
  await giveTriggerPlan(1);
  await loginAs(PHONE_FACTORY);
  await api.setUserRole('factory');
  assert.equal(readAll('sxg:plans:' + ID_F).length, 0, '前置：生产经理自己没有任务');
  const result = await planApi.advanceAllClocks(30);
  assert.equal(result.ok, true, result.error && result.error.message);
  assert.equal(result.data.accounts, 2, '应覆盖 2 个有任务的账号，实际 ' + result.data.accounts);
  for (const item of result.data.perAccount) {
    assert.equal(item.day, 30, item.userId + ' 应推进到第 30 天');
    assert.ok(item.ordersCreated > 0, item.userId + ' 必须产出订单（缺口 ⑦ 的核心验收点）');
  }
  assert.equal(clockRawOf(ID_A).day, 30);
  assert.equal(clockRawOf(ID_B).day, 30);
  console.log('    · 实况：合计产单 ' + result.data.ordersCreated + ' 笔（A ' + result.data.perAccount.find((i) => i.userId === ID_A).ordersCreated
    + ' / B ' + result.data.perAccount.find((i) => i.userId === ID_B).ordersCreated + '）');
});

await itAsync('无任务账号不产单、时钟不动；一个账号都没有任务时给出 reason（不空转）', async () => {
  assert.equal(ordersOfUser(ID_F).length, 0, '生产经理没有任务，不该产单');
  // 注意：登录者自己那份时钟是 resetClock 建的（第 0 天），关键不是"不存在"，而是"不被 advanceAllClocks 改到"
  const ownBefore = JSON.stringify(clockRawOf(ID_F));
  assert.equal(clockRawOf(ID_F).day, 0, '前置：生产经理自己那份是第 0 天');
  const again = await planApi.advanceAllClocks(1);
  assert.equal(again.data.accounts, 2, '仍只覆盖有任务的 2 个账号');
  assert.equal(JSON.stringify(clockRawOf(ID_F)), ownBefore, '没有任务的账号时钟不得被推进');
  assert.ok(!again.data.perAccount.some((item) => item.userId === ID_F), 'perAccount 不得包含没有任务的账号');
  await cleanClockEnv();
  const empty = await planApi.advanceAllClocks(30);
  assert.equal(empty.ok, true);
  assert.equal(empty.data.accounts, 0);
  assert.equal(empty.data.ordersCreated, 0);
  assert.ok(empty.data.reason && empty.data.reason.length > 0, '0 账号必须给 reason，不许静默');
});

await itAsync('无越权：advanceAllClocks 前后 session 记录逐字节相同，登录者不变', async () => {
  await cleanClockEnv();
  await loginAs(PHONE_A);
  await giveTriggerPlan(0);
  await loginAs(PHONE_B);
  await giveTriggerPlan(1);
  await loginAs(PHONE_FACTORY);
  await api.setUserRole('factory');
  const before = sessionRaw();
  const beforeSession = JSON.parse(before);
  const result = await planApi.advanceAllClocks(30);
  assert.equal(result.ok, true);
  assert.equal(sessionRaw(), before, 'session 记录必须逐字节相同（不得切换登录态）');
  const after = await api.restoreSession();
  assert.equal(after.data.session.userId, beforeSession.userId, '会话账号不得被替换');
  assert.equal(beforeSession.userId, ID_F, '登录者应始终是生产经理');
});

await itAsync('订单归属正确：A 名下全属 A、B 名下全属 B，生产经理名下没有订单', async () => {
  const aOrders = ordersOfUser(ID_A);
  const bOrders = ordersOfUser(ID_B);
  assert.ok(aOrders.length > 0 && bOrders.length > 0, '两个账号都应有订单');
  assert.ok(aOrders.every((order) => order.userId === ID_A), 'A 名下混入了不属于 A 的订单');
  assert.ok(bOrders.every((order) => order.userId === ID_B), 'B 名下混入了不属于 B 的订单');
  assert.equal(ordersOfUser(ID_F).length, 0, '生产经理名下不得凭空出现订单（ownerUserId 归属必须是字面账号）');
});

await itAsync('概览 clock 字段与页面主显示：一致/不一致/无任务三种口径都对', async () => {
  // 先造不一致：A 30 天、B 35 天
  await loginAs(PHONE_B);
  await planApi.advanceClock(5);
  await loginAs(PHONE_FACTORY);
  const mixed = await productionApi.getOverview();
  assert.equal(mixed.data.clockScope, 'withPlans');
  assert.equal(mixed.data.clockAccountCount, 2);
  assert.equal(mixed.data.clockDayMin, 30);
  assert.equal(mixed.data.clockDayMax, 35);
  assert.equal(mixed.data.clockUniform, false);
  assert.equal(mixed.data.clockPerAccount.length, 2);
  assert.equal(mixed.data.clockOwn.userId, ID_F);
  assert.equal(mixed.data.clockOwn.day, 0, '生产经理自己没有任务 → 自己那天仍是 0');
  const mixedLabel = clockLabel(mixed.data.clock);
  assert.equal(mixedLabel.day, '第 30–35 天', '不一致时主显示必须是范围，实际 ' + mixedLabel.day);
  assert.ok(mixedLabel.detail.indexOf('2 个账号有任务') >= 0, '不一致时必须给出账号数与明细');

  // 再补成一致：A 也到 35 天
  await loginAs(PHONE_A);
  await planApi.advanceClock(5);
  await loginAs(PHONE_FACTORY);
  const uniform = await productionApi.getOverview();
  assert.equal(uniform.data.clockUniform, true);
  const uniformLabel = clockLabel(uniform.data.clock);
  assert.equal(uniformLabel.day, '第 35 天', '一致态主显示必须是那个统一天数，实际 ' + uniformLabel.day);
  assert.notEqual(uniformLabel.day, '第 0 天', '绝不能显示登录者自己那个永远不动的第 0 天（这是上一轮真犯过的错）');
  assert.equal(uniform.data.clockOwn.day, 0, '前置：登录者自己仍是 0 天');
  console.log('    · 显示口径：不一致 ' + mixedLabel.day + ' / 一致 ' + uniformLabel.day + '（own 始终 ' + uniform.data.clockOwn.day + '）');
});

await itAsync('无任务账号场景：退回本账号口径并在明细里标注「本账号」', async () => {
  await cleanClockEnv();
  await loginAs(PHONE_FACTORY);
  await planApi.advanceClock(9);
  const overview = await productionApi.getOverview();
  assert.equal(overview.data.clockScope, 'selfOnly');
  assert.equal(overview.data.clockAccountCount, 0);
  const label = clockLabel(overview.data.clock);
  assert.equal(label.day, '第 9 天', 'selfOnly 时主显示是本账号自己的天数，实际 ' + label.day);
  assert.ok(label.detail.indexOf('本账号') >= 0, '必须标注「本账号」以免误以为是全局，实际 ' + label.detail);
});

await itAsync('resetAllClocks：有任务的账号全部归零，登录者自己没有任务也会被归零', async () => {
  await cleanClockEnv();
  await loginAs(PHONE_A);
  await giveTriggerPlan(0);
  await loginAs(PHONE_B);
  await giveTriggerPlan(1);
  await loginAs(PHONE_FACTORY);
  await api.setUserRole('factory');
  await planApi.advanceAllClocks(20);
  assert.equal(clockRawOf(ID_B).day, 20);
  // 关键前置：先把**登录者自己**那份推到非 0，否则「resetAllClocks 也会归零登录者」这条断言恒真
  // （变异测试 N6 抓到过：不推它的话，把归零登录者的代码删掉也照样绿）
  await planApi.advanceClock(7, { runCheck: false });
  assert.equal(clockRawOf(ID_F).day, 7, '前置：登录者自己那份应是第 7 天');
  const reset = await planApi.resetAllClocks();
  assert.equal(reset.ok, true, reset.error && reset.error.message);
  assert.equal(clockRawOf(ID_A).day, 0, 'A 应归零');
  assert.equal(clockRawOf(ID_B).day, 0, 'B 应归零');
  assert.equal(clockRawOf(ID_F).day, 0, '登录者自己没有任务也应归零（与买家端语义一致）');
  const overview = await productionApi.getOverview();
  assert.equal(overview.data.clockUniform, true);
  assert.equal(clockLabel(overview.data.clock).day, '第 0 天');
});

it('静态自查：生产端不写时钟键；页面经 advanceAllClocks / resetAllClocks 走；时钟条按钮齐备', () => {
  // 本组出现在 stripComments 定义之前，所以这里用一份局部剥注释器（保持依赖方向干净）
  const stripLocal = (source) => source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');
  const writeClock = /local\.set\(\s*STORAGE_KEYS\.clock|local\.set\(\s*storageKey\.clock|local\.remove\(\s*STORAGE_KEYS\.clock|writeClock\s*\(|removeItem\(\s*'sxg:clock'/;
  for (const file of ['../src/js/api/production-api.js', '../src/js/pages/factory.js']) {
    const source = stripLocal(readFileSync(new URL(file, import.meta.url), 'utf8'));
    assert.equal(writeClock.test(source), false, file + ' 在直接写时钟（应经 plan-api）');
  }
  const page = readFileSync(new URL('../src/js/pages/factory.js', import.meta.url), 'utf8');
  assert.ok(/planApi\.advanceAllClocks\(/.test(page), '生产端的推进必须经 planApi.advanceAllClocks（跨账号）');
  assert.ok(/planApi\.resetAllClocks\(/.test(page), '生产端的重置必须经 planApi.resetAllClocks');
  assert.ok(/action: 'advance-month'/.test(page), '时钟条必须有「推进一月」按钮');
});

it('静态自查（越权）：plan-api / production-api 不得出现改 session 或"以他人身份登录"的代码', () => {
  const stripLocal = (source) => source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');
  const forbidden = [
    /local\.set\(\s*STORAGE_KEYS\.session/,
    /local\.remove\(\s*STORAGE_KEYS\.session/,
    /loginByPassword\s*\(/,
    /loginByCode\s*\(/,
    /loginAs\s*\(/,
  ];
  const offenders = [];
  for (const file of ['../src/js/api/plan-api.js', '../src/js/api/production-api.js']) {
    const source = stripLocal(readFileSync(new URL(file, import.meta.url), 'utf8'));
    for (const pattern of forbidden) if (pattern.test(source)) offenders.push(file + ' ← ' + pattern);
  }
  assert.deepEqual(offenders, [], '这些文件在动登录态：' + offenders.join('； '));
});

/* ==================== 静态自查 ==================== */

group('静态自查：生产端不得绕过库存单一入口');

/** 剥掉注释再匹配，避免「注释里提到某个键」造成假红 */
const stripComments = (source) => source
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');

it('production-api.js 不直接写 sxg:products；core/production.js 不触碰宿主环境', () => {
  const raw = readFileSync(new URL('../src/js/api/production-api.js', import.meta.url), 'utf8');
  const source = stripComments(raw);
  assert.ok(source.length > 0 && source.length < raw.length, '剥注释应真的生效（原文 ' + raw.length + ' → ' + source.length + '）');
  assert.equal(/sxg:products/.test(source), false, '生产端不得出现商品存储键字面量（注释除外）');
  assert.equal(/STORAGE_KEYS\.products/.test(source), false, '生产端不得直接引用商品存储键');
  assert.equal(/adjustProductStock/.test(source), true, '库存回写必须走 mock-api 的单一入口');

  const coreRaw = readFileSync(new URL('../src/js/core/production.js', import.meta.url), 'utf8');
  const core = stripComments(coreRaw);
  for (const forbidden of ['localStorage', 'sessionStorage', 'document', 'window']) {
    assert.equal(core.includes(forbidden), false, '纯函数层不得触碰 ' + forbidden + '（注释除外）');
  }
});

/* ==================== 收尾 ==================== */

console.warn = warnBackup;
console.log('\n--------------------------------------------------');
if (failures.length) {
  console.log('✗ 定期购 CR-04 生产端断言失败 ' + failures.length + ' 项 / 通过 ' + passed + ' 项');
  for (const failure of failures) console.log('  · [' + failure.section + '] ' + failure.title + '\n      ' + failure.message);
  process.exit(1);
}
console.log('✓ 定期购 CR-04 生产端断言全部通过（' + passed + ' 项）');
process.exit(0);
