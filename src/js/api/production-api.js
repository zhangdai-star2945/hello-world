/**
 * 定期购 · 生产端数据服务（api 层，唯一写库入口）
 * 与 mock-api 同一契约：所有方法返回 { ok, data, error } 信封，失败 resolve、不 throw。
 * 分工：core/production.js 管模型 / 状态机 / 聚合算法，本模块只负责「读写存储 + 执行副作用」。
 * 口径来源：docs/10-factory-design.md §7
 *
 * 存储是**全局**的（不按账号隔离）：生产端是工厂视角，要看到所有账号的订单。
 */

import { MESSAGES, STORAGE_KEYS } from '../core/constants.js';
import api, { __seed } from './mock-api.js';
import planApi from './plan-api.js';
import { local } from './storage.js';
import { safetyLineOf, suggestReplenishment, replenishText } from '../core/linkage.js';
// 制度 B：小批保底计划 v2（纯函数经济核算；完工锁定 economicsSnapshot / 退款按来源剔除 / 行业基线仅平台）
import {
  SMALL_BATCH_POLICY,
  computeBatchEconomics,
  summarizeAnnualGuarantee,
  yearOfShanghai,
  economicsFromSnapshot,
  hasLockedSnapshot,
  evaluateSplitSuspectForBatch,
  sourceOrderKey,
} from '../core/production-economics.js';
import { activeRestrictedMerchantIds, COST_RISK_STORAGE_KEY } from '../core/cost-intelligence.js';
// CR-05：完工入库即生成「销售批次」——上架状态推导的唯一口径在 core/domain.js
import { withBatchListing } from '../core/domain.js';
// P0 地基：需求历史旁路记录（过期任务量 / 售罄时长）
import demandApi from './demand-api.js';
import {
  BATCH_STATUS,
  LINE_STATUS,
  LINE_STATUS_LABEL,
  PRODUCTION_LIMITS,
  TASK_STATUS,
  USER_ROLE,
  batchIdOf,
  batchStatusLabel,
  canTransitionBatch,
  createLine,
  lineIdOf,
  linesToOrderTasks,
  orderTaskKey,
  orderTasksToBatches,
  parseCount,
  reportSummary,
  taskIdOf,
  taskStatusLabel,
  userLabel,
  validateBatch,
  validateCompletion,
  validateReport,
} from '../core/production.js';

const ok = (data) => ({ ok: true, data, error: null });
const fail = (code, message, extra) => ({ ok: false, data: null, error: { code, message, ...(extra || {}) } });

const MESSAGES_FACTORY = {
  loginRequired: MESSAGES.common.loginRequired,
  forbidden: '该功能仅生产经理可用',
  batchNotFound: '生产批次不存在或已被删除',
  taskNotFound: '生产任务不存在',
  nothingToGenerate: '阶段 2 没有待确认的订单任务，无需生成',
  productNotFound: MESSAGES.product.notFound,
};

/* ================================================================== *
 * 一、基础读写（全局键）
 * ================================================================== */

async function requireUser() {
  const restored = await api.restoreSession();
  const data = restored && restored.ok ? restored.data : null;
  if (!data || !data.session || !data.user) return { user: null, error: fail('UNAUTHORIZED', MESSAGES_FACTORY.loginRequired) };
  return { user: data.user, error: null };
}

/** 生产经理守卫：非该角色一律 FORBIDDEN（页面与守卫都依赖它） */
async function requireFactory() {
  const guard = await requireUser();
  if (guard.error) return guard;
  if ((guard.user.role || USER_ROLE.shopper) !== USER_ROLE.factory) {
    return { user: guard.user, error: fail('FORBIDDEN', MESSAGES_FACTORY.forbidden) };
  }
  return guard;
}

const readArray = (key) => {
  const raw = local.get(key, []);
  return Array.isArray(raw) ? raw : [];
};
const writeArray = (key, list) => local.set(key, list);

const readLines = () => readArray(STORAGE_KEYS.factoryLines);
const readTasks = () => readArray(STORAGE_KEYS.factoryTasks);
const readBatches = () => readArray(STORAGE_KEYS.factoryBatches);

/* ------------------------------------------------------------------ *
 * 去重索引与持久化计数器（修复 A / B）
 * ------------------------------------------------------------------ */

/** 读取流式接收去重索引（独立于被 MAX_LINES 截断的主表） */
const readIngested = () => readArray(STORAGE_KEYS.factoryIngested).filter((key) => typeof key === 'string' && key);
/** 追加去重键：只保留最近 MAX_INGESTED 条（超限丢弃最旧，与被淘汰的订单行窗口同步） */
const writeIngested = (list) => writeArray(STORAGE_KEYS.factoryIngested, list.slice(-PRODUCTION_LIMITS.MAX_INGESTED));

const seqInt = (value) => (Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0);
const readSequence = () => {
  const raw = local.get(STORAGE_KEYS.factorySequence, null);
  const source = raw && typeof raw === 'object' ? raw : {};
  return { line: seqInt(source.line), task: seqInt(source.task), batch: seqInt(source.batch) };
};
const writeSequence = (sequence) => local.set(STORAGE_KEYS.factorySequence, sequence);

/**
 * 修复 B：id 序号必须单调，不能用车行表长度（表被 MAX_LINES 截断后计数会回退 → id 复用）。
 * base 再与当前表长取大，防止计数器键被清掉后与现存 id 撞号。
 */
const nextSeq = (sequence, key, listLength) => Math.max(seqInt(sequence[key]), listLength) + 1;

/** 下单人展示标签（修复 D）：昵称 + 掩码手机号；查不到用户时回落到 userId */
function userLabels() {
  const map = new Map();
  for (const user of readArray(STORAGE_KEYS.users)) {
    if (!user || !user.id) continue;
    const label = userLabel(user);
    if (label) map.set(String(user.id), label);
  }
  return map;
}
const labelOf = (map, userId) => map.get(String(userId || '')) || '';

function appendLogs(entries) {
  if (!entries || !entries.length) return [];
  const logs = readArray(STORAGE_KEYS.factoryLogs);
  const created = entries.map((entry, index) => ({
    id: 'FL' + String(entry.at || 0) + '-' + index + '-' + Math.random().toString(36).slice(2, 6),
    at: entry.at,
    kind: entry.kind,
    orderId: entry.orderId || '',
    taskId: entry.taskId || '',
    batchId: entry.batchId || '',
    message: entry.message,
  }));
  writeArray(STORAGE_KEYS.factoryLogs, [...created.reverse(), ...logs].slice(0, 200));
  return created;
}

/** 读取所有账号的订单（工厂全局视角） */
function readAllOrders() {
  const out = [];
  for (const key of local.keys()) {
    if (!key.startsWith(STORAGE_KEYS.ordersPrefix)) continue;
    const userId = key.slice(STORAGE_KEYS.ordersPrefix.length);
    const orders = local.get(key, []);
    if (!Array.isArray(orders)) continue;
    for (const order of orders) {
      if (!order || !order.id) continue;
      out.push({ userId, order });
    }
  }
  out.sort((a, b) => (Number(a.order.createdAt) || 0) - (Number(b.order.createdAt) || 0));
  return out;
}

const nowTs = () => Date.now();

/* ------------------------------------------------------------------ *
 * 计划时钟（只读 sxg:clock；**写入一律经 plan-api.js**，它是该键的唯一所有者）
 * ------------------------------------------------------------------ */

/**
 * 计划时钟（**只读**；时钟由 plan-api.js 拥有 —— 键已改为按账号 `sxg:clock:<userId>`，
 * 生产端一律经 planApi 读，不再自己碰任何时钟键）
 * ------------------------------------------------------------------ */

/** 计划时钟的逻辑时刻：报工/完工的 at 与计划时钟同一条时间线（拿不到时钟时回落真实时间） */
async function clockTimestamp() {
  const result = await planApi.getClock();
  if (result && result.ok && result.data && Number.isFinite(Number(result.data.nowTs))) {
    return Number(result.data.nowTs);
  }
  return nowTs();
}

/**
 * 概览用的时钟快照（**多账号形态**）：各账号的「第 N 天」可能不同，
 * 所以不只给一个 day —— 同时给 dayMin / dayMax / uniform / accountCount / perAccount，
 * 页面据此决定显示「第 N 天 · 日期」还是「第 0–30 天」+ 逐账号明细。
 *
 * `scope` 标明主显示口径：`withPlans` = 以「有定期购任务的账号」为准（用户 2026-10-11 裁定，
 * 避免把永远停在第 0 天、没有任务的账号算进来让范围永远从 0 开始）；
 * 一个任务都没有时退化为 `selfOnly`，页面会标注「本账号」以免误导。
 * 账号标签（昵称/掩码手机号）沿用既有口径：**只在展示层拼装，不落库**。
 */
async function clockSnapshot() {
  const result = await planApi.getClock();
  if (!result || !result.ok) {
    return {
      clock: null, day: 0, dayMin: 0, dayMax: 0, uniform: true, scope: 'selfOnly',
      accountCount: 0, perAccount: [], ownLabel: '', dateText: '—', available: false,
    };
  }
  const data = result.data || {};
  const labelMap = userLabels();
  const perAccount = (Array.isArray(data.perAccount) ? data.perAccount : []).map((item) => {
    const userId = String(item.userId || '');
    return { userId, day: Number(item.day) || 0, label: labelOf(labelMap, userId) || userId };
  });
  const ownUserId = data.own && data.own.userId ? String(data.own.userId) : '';
  return {
    clock: data.clock || null,
    day: Number(data.day) || 0,
    dayMin: Number(data.dayMin) || 0,
    dayMax: Number(data.dayMax) || 0,
    uniform: data.uniform !== false,
    scope: data.scope === 'withPlans' ? 'withPlans' : 'selfOnly',
    accountCount: Number(data.accountCount) || 0,
    perAccount,
    own: { userId: ownUserId, day: data.own ? Number(data.own.day) || 0 : 0, label: labelOf(labelMap, ownUserId) || ownUserId },
    dateText: data.rangeDateText || data.dateText || '',
    available: true,
  };
}

/** 批次的报工进度（展示层派生，不落库）：让页面不必自己算 remaining */
function withProgress(batch) {
  const summary = reportSummary(batch);
  return {
    ...batch,
    reports: Array.isArray(batch.reports) ? batch.reports : [],
    ...summary,
  };
}

/* ------------------------------------------------------------------ *
 * 制度 B（小批保底计划）：从已读 batches/catalog/订单行派生 economics
 * - 只读派生，不改旧字段语义，不写回旧批次（除 completeBatch 新增 economicsSnapshot）；
 * - 成本口径：目录商品 costCents（若有）或同商品同规格的销售批次成本（产品批次成本，只读 sxg:sale:batches）；
 *   两者都缺 → 缺成本，不填 0、不发补贴；旧数据缺成本按规格显示提示，不自动补。
 * - 收入口径：优先批次 sources[].lineTotalCents；旧生产批次 sources 只有 orderId/qty 时，
 *   只读匹配 factoryLines（同订单+商品+规格）的 lineTotalCents/unitPriceCents×qty 派生收入（不写入旧批次）。
 * ------------------------------------------------------------------ */
const readSaleBatches = () => readArray(STORAGE_KEYS.saleBatches);
function positiveCost(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}
function completedTimeOf(batch) {
  for (const key of ['completedAt', 'updatedAt', 'createdAt']) {
    const n = Number(batch && batch[key]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}
/**
 * 成本档案（只读）：目录/商品自身成本 → costByProductId；同商品同规格的销售批次成本 → referenceCostByKey（参考成本，可信）。
 * v2 起不再把参考成本写进 batch.costCents 冒充「批次自报成本」。
 */
function costProfileForBatches(products) {
  const costByProductId = {};
  for (const p of (Array.isArray(products) ? products : [])) {
    if (!p || !p.id) continue;
    const c = positiveCost(p.costCents) ?? positiveCost(p.unitCostCents) ?? positiveCost(p.production && p.production.costCents) ?? positiveCost(p.production && p.production.unitCostCents);
    if (c !== null) costByProductId[String(p.id)] = c;
  }
  const referenceCostByKey = {};
  const sales = readSaleBatches().slice().sort((a, b) => ((Number(a.completedAt) || Number(a.createdAt) || 0) - (Number(b.completedAt) || Number(b.createdAt) || 0)) || String(a.batchId || '').localeCompare(String(b.batchId || '')));
  for (const sb of sales) {
    if (!sb || !sb.productId || !sb.specId) continue;
    const c = positiveCost(sb.costCents);
    if (c !== null) referenceCostByKey[String(sb.productId) + '#' + String(sb.specId)] = c;
  }
  return { costByProductId, referenceCostByKey };
}

/* ------------------------------------------------------------------ *
 * 订单退款 / 取消状态（只读 sxg:orders:<userId>，不改售后模块任何文件）
 * 退款判定口径：
 *   · 订单主状态 status === 'refunded' / 'canceled' / 'cancelled'，或 refundedAt / canceledAt > 0；
 *   · 订单售后记录（order.afterSales[]，兼容 after-sales / order-after-sale 等字段名，以及只读的
 *     独立索引键 sxg:order-after-sale）中任一记录 status === 'refunded' 或 refundedAt > 0；
 *   · 售后记录若带 items / lineIds / sourceLineIds / productId 等行级范围字段，则只剔除对应订单行（向前兼容）；
 *   · 订单行自身带 refunded:true / afterSaleStatus:'refunded' / lineStatus:'refunded' 也视为已退款行。
 * 精确定位键：userId + '|' + orderId（orderTaskKey），绝不按裸 orderId 跨账号误删。
 * ------------------------------------------------------------------ */
const AFTER_SALE_RECORD_FIELDS = ['afterSales', 'after-sales', 'after_sales', 'afterSale', 'after-sale', 'after_sale', 'orderAfterSale', 'order-after-sale', 'order_after_sale', 'aftersales'];
function afterSaleRecordsOf(order) {
  const records = [];
  if (!order || typeof order !== 'object') return records;
  for (const field of AFTER_SALE_RECORD_FIELDS) {
    const value = order[field];
    if (Array.isArray(value)) {
      for (const item of value) if (item && typeof item === 'object') records.push(item);
    } else if (value && typeof value === 'object') {
      if (Array.isArray(value.records)) for (const item of value.records) if (item && typeof item === 'object') records.push(item);
      else records.push(value);
    }
  }
  return records;
}
const isRefundedAfterSaleRecord = (record) => {
  if (!record || typeof record !== 'object') return false;
  const status = String(record.status || '').toLowerCase();
  return status === 'refunded' || status === 'refund' || Number(record.refundedAt) > 0;
};
/** 订单级退款/取消状态（纯函数，导出供测试与平台监督复用） */
export function refundStateOfOrder(order) {
  const empty = { excluded: false, refunded: false, canceled: false, wholeOrder: false, scopes: [] };
  if (!order || typeof order !== 'object') return empty;
  const status = String(order.status || '').toLowerCase();
  const statusRefunded = status === 'refunded' || status === 'refund' || Number(order.refundedAt) > 0;
  const canceled = status === 'canceled' || status === 'cancelled' || Number(order.canceledAt) > 0;
  const refundedRecords = afterSaleRecordsOf(order).filter(isRefundedAfterSaleRecord);
  const scopes = [];
  let wholeAfterSale = false;
  for (const record of refundedRecords) {
    const scope = { lineIds: new Set(), sourceLineIds: new Set(), pairs: new Set() };
    let hasScope = false;
    const addItem = (item) => {
      if (!item) return;
      if (typeof item === 'string') { scope.lineIds.add(item); scope.sourceLineIds.add(item); hasScope = true; return; }
      if (typeof item !== 'object') return;
      for (const k of ['lineId', 'sourceLineId']) if (item[k]) { scope.lineIds.add(String(item[k])); scope.sourceLineIds.add(String(item[k])); hasScope = true; }
      if (item.productId) { scope.pairs.add(String(item.productId) + '#' + String(item.specId || '')); hasScope = true; }
    };
    for (const k of ['items', 'lines', 'orderItems', 'lineIds', 'sourceLineIds', 'itemKeys', 'itemIds']) {
      if (Array.isArray(record[k])) { for (const item of record[k]) addItem(item); }
    }
    if (record.item) addItem(record.item);
    if (record.productId) { scope.pairs.add(String(record.productId) + '#' + String(record.specId || '')); hasScope = true; }
    if (record.lineId || record.sourceLineId) addItem({ lineId: record.lineId, sourceLineId: record.sourceLineId });
    if (hasScope) scopes.push(scope); else wholeAfterSale = true;
  }
  const wholeOrder = statusRefunded || canceled || wholeAfterSale;
  return { excluded: wholeOrder || scopes.length > 0, refunded: statusRefunded || refundedRecords.length > 0, canceled, wholeOrder, scopes };
}
/** 某订单行是否应被生产端剔除（整单退款/取消，或行级退款命中） */
export function isOrderLineExcluded(order, item) {
  const state = refundStateOfOrder(order);
  if (state.wholeOrder) return true;
  if (item && typeof item === 'object') {
    if (item.refunded === true || item.canceled === true || Number(item.refundedAt) > 0) return true;
    const lineStatus = String(item.afterSaleStatus || item.lineStatus || '').toLowerCase();
    if (lineStatus === 'refunded' || lineStatus === 'canceled' || lineStatus === 'cancelled') return true;
  }
  if (!state.scopes.length || !item || typeof item !== 'object') return false;
  const ids = [item.lineId, item.sourceLineId].filter(Boolean).map(String);
  const pair = item.productId ? String(item.productId) + '#' + String(item.specId || '') : '';
  return state.scopes.some((scope) => ids.some((id) => scope.lineIds.has(id) || scope.sourceLineIds.has(id)) || (pair && scope.pairs.has(pair)));
}
/** 读取全部订单的退款上下文（只读；不改任何存储） */
function readOrderRefundContext() {
  const refundedOrderKeys = new Set();
  const refundedLineKeys = new Set();
  const orderByKey = new Map();
  for (const { userId, order } of readAllOrders()) {
    const key = orderTaskKey(userId, order.id);
    orderByKey.set(key, { userId, order });
    const state = refundStateOfOrder(order);
    if (state.wholeOrder) { refundedOrderKeys.add(key); continue; }
    if (!state.scopes.length) continue;
    for (const item of Array.isArray(order.items) ? order.items : []) {
      if (!isOrderLineExcluded(order, item)) continue;
      for (const id of [item.lineId, item.sourceLineId].filter(Boolean)) refundedLineKeys.add(key + '|' + String(id));
    }
  }
  // 只读兼容：若售后侧把退款记录镜像到独立键 sxg:order-after-sale（数组 / {records:[]} / 映射），一并纳入判定
  try {
    const raw = local.get('sxg:order-after-sale', null);
    if (raw) {
      const list = Array.isArray(raw) ? raw : (Array.isArray(raw.records) ? raw.records : Object.values(raw).filter((v) => v && typeof v === 'object'));
      for (const record of list) {
        if (!record || typeof record !== 'object') continue;
        const status = String(record.status || '').toLowerCase();
        if (!(status === 'refunded' || status === 'refund' || status === 'canceled' || status === 'cancelled' || Number(record.refundedAt) > 0 || Number(record.canceledAt) > 0)) continue;
        const uid = record.userId || record.ownerUserId || record.buyerUserId || '';
        const oid = record.orderId || record.id || '';
        if (uid && oid) refundedOrderKeys.add(orderTaskKey(uid, oid));
      }
    }
  } catch (error) { /* 兼容读取失败不影响主判定 */ }
  return { refundedOrderKeys, refundedLineKeys, orderByKey };
}
/** 生产端来源是否已被退款（整单 + 行级） */
function sourceRefundedIn(source, batch, refundCtx) {
  if (!source || typeof source !== 'object') return false;
  if (source.refunded === true || source.canceled === true) return true;
  const key = source.orderKey || sourceOrderKey(source);
  if (refundCtx.refundedOrderKeys.has(key)) return true;
  const lineId = source.lineId ? String(source.lineId) : '';
  const sourceLineId = source.sourceLineId ? String(source.sourceLineId) : '';
  if ((lineId && refundCtx.refundedLineKeys.has(key + '|' + lineId)) || (sourceLineId && refundCtx.refundedLineKeys.has(key + '|' + sourceLineId))) return true;
  const entry = refundCtx.orderByKey.get(key);
  if (!entry) return false;
  return isOrderLineExcluded(entry.order, { lineId, sourceLineId, productId: batch.productId, specId: batch.specId });
}
/** 退款清理（纯整理）：已退款订单行移出流水；未完工任务裁剪/取消；待排产/生产中批次裁剪来源并重算数量（清空则取消）；已完工批次只读不动 */
function cleanupRefundedFactoryData(refundCtx) {
  const lines = readLines();
  const tasks = readTasks();
  const batches = readBatches();
  const at = nowTs();
  const linesById = new Map(lines.map((line) => [line.lineId, line]));
  const lineRefunded = (line) => {
    if (!line || typeof line !== 'object') return false;
    const key = orderTaskKey(line.userId, line.orderId);
    if (refundCtx.refundedOrderKeys.has(key)) return true;
    for (const id of [line.lineId, line.sourceLineId].filter(Boolean)) if (refundCtx.refundedLineKeys.has(key + '|' + String(id))) return true;
    const entry = refundCtx.orderByKey.get(key);
    if (!entry) return false;
    return isOrderLineExcluded(entry.order, { lineId: line.lineId, sourceLineId: line.sourceLineId, productId: line.productId, specId: line.specId });
  };
  const itemRefunded = (task, item) => {
    const key = task.orderKey || orderTaskKey(task.userId, task.orderId);
    if (refundCtx.refundedOrderKeys.has(key)) return true;
    const line = item && item.lineId ? linesById.get(item.lineId) : null;
    if (line) return lineRefunded(line);
    const entry = refundCtx.orderByKey.get(key);
    if (entry) return isOrderLineExcluded(entry.order, { lineId: item && item.lineId, sourceLineId: item && item.sourceLineId, productId: item && item.productId, specId: item && item.specId });
    return false;
  };
  let changed = false;
  const nextLines = lines.filter((line) => { if (lineRefunded(line)) { changed = true; return false; } return true; });
  const nextTasks = tasks.map((task) => {
    if (!task || task.status !== TASK_STATUS.pooled) return task;
    const items = Array.isArray(task.items) ? task.items : [];
    const kept = items.filter((item) => !itemRefunded(task, item));
    if (kept.length === items.length) return task;
    changed = true;
    if (!kept.length) return { ...task, items: [], qtyTotal: 0, status: TASK_STATUS.canceled, canceledAt: at, cancelReason: 'REFUNDED_OR_CANCELED', updatedAt: at };
    return { ...task, items: kept, qtyTotal: kept.reduce((sum, item) => sum + (Number(item.qty) || 0), 0), refundPrunedAt: at };
  });
  const nextBatches = batches.map((batch) => {
    if (!batch || (batch.status !== BATCH_STATUS.queued && batch.status !== BATCH_STATUS.running)) return batch;
    const sources = Array.isArray(batch.sources) ? batch.sources : [];
    const kept = sources.filter((source) => !sourceRefundedIn(source, batch, refundCtx));
    if (kept.length === sources.length) return batch;
    changed = true;
    const qty = kept.reduce((sum, source) => sum + Math.max(0, Number(source && source.qty) || 0), 0);
    if (!kept.length || qty <= 0) {
      return { ...batch, status: BATCH_STATUS.canceled, qty: 0, sources: [], canceledAt: at, cancelReason: 'REFUNDED_OR_CANCELED', updatedAt: at };
    }
    return { ...batch, sources: kept, qty, refundPrunedAt: at, updatedAt: at };
  });
  return { changed, lines: nextLines, tasks: nextTasks, batches: nextBatches };
}
function applyRefundCleanup(refundCtx) {
  const result = cleanupRefundedFactoryData(refundCtx);
  if (result.changed) {
    writeArray(STORAGE_KEYS.factoryLines, result.lines);
    writeArray(STORAGE_KEYS.factoryTasks, result.tasks);
    writeArray(STORAGE_KEYS.factoryBatches, result.batches);
  }
  return result;
}

function economicsBaseCtx(profile, products, refundCtx, now) {
  const categoryByProductId = {};
  for (const p of (Array.isArray(products) ? products : [])) if (p && p.id) categoryByProductId[String(p.id)] = String(p.categoryId || '');
  // R3：当前处于「自报成本暂停用于保底」限制期的商家（到期自动恢复；只影响尚未锁定的实时核算/迁移，已锁定快照不追溯改动）
  let restrictedMerchants = [];
  try { restrictedMerchants = activeRestrictedMerchantIds(local.get(COST_RISK_STORAGE_KEY, null), now || nowTs()); } catch (error) { restrictedMerchants = []; }
  return {
    now,
    costByProductId: profile.costByProductId,
    referenceCostByKey: profile.referenceCostByKey,
    categoryByProductId,
    refundedOrderKeys: refundCtx.refundedOrderKeys,
    refundedLineKeys: refundCtx.refundedLineKeys,
    restrictedMerchants,
  };
}
/**
 * 只读补齐（不写库）：旧批次来源缺 lineTotalCents 时，按复合键（userId|orderId）+ 商品 + 规格匹配订单行派生；
 * 行级退款来源打上 refunded 标记供实时核算剔除。
 */
function enrichBatchForEconomics(batch, profile, lines, refundCtx) {
  let next = batch;
  const sources = Array.isArray(batch.sources) ? batch.sources : [];
  if (sources.length && Array.isArray(lines) && lines.length) {
    let srcChanged = false;
    const nextSources = sources.map((source) => {
      if (!source || typeof source !== 'object') return source;
      const hasLineTotal = source.lineTotalCents !== null && source.lineTotalCents !== undefined && source.lineTotalCents !== '' && Number.isFinite(Number(source.lineTotalCents));
      const hasUnit = source.unitPriceCents !== null && source.unitPriceCents !== undefined && source.unitPriceCents !== '' && Number.isFinite(Number(source.unitPriceCents));
      if (hasLineTotal || hasUnit) return source;
      const srcKey = source.orderKey || sourceOrderKey(source);
      const exact = lines.filter((line) => line && line.productId === batch.productId && line.specId === batch.specId && orderTaskKey(line.userId, line.orderId) === srcKey
        && ((source.lineId && line.lineId === source.lineId) || (source.sourceLineId && line.sourceLineId === source.sourceLineId)));
      const matched = exact.length ? exact : lines.filter((line) => line && line.productId === batch.productId && line.specId === batch.specId
        && orderTaskKey(line.userId, line.orderId) === srcKey);
      if (!matched.length) return source;
      let total = 0;
      for (const line of matched) {
        const lt = Number(line.lineTotalCents);
        if (Number.isFinite(lt) && lt >= 0) total += Math.round(lt);
        else total += Math.round((Number(line.unitPriceCents) || 0) * (Number(line.qty) || 0));
      }
      if (!(total > 0)) return source;
      srcChanged = true;
      return { ...source, lineTotalCents: total };
    });
    if (srcChanged) next = { ...next, sources: nextSources };
  }
  // 行级退款：仅给来源副本加 refunded 标记（不落库）；整单退款由 refundedOrderKeys 命中
  const srcList = Array.isArray(next.sources) ? next.sources : [];
  let flagChanged = false;
  const flagged = srcList.map((source) => {
    if (!source || typeof source !== 'object' || source.refunded === true) return source;
    if (sourceRefundedIn(source, batch, refundCtx)) { flagChanged = true; return { ...source, refunded: true }; }
    return source;
  });
  if (flagChanged) next = { ...next, sources: flagged };
  return next;
}
/**
 * 结算锁定：为所有 done 且尚无 v2 快照的批次冻结写入 economicsSnapshot（确定性）。
 *   · 已有 v2 快照：原样保留（不可变；后续成本编辑不重算）；
 *   · 无快照旧批：首次读取时按当时档案（成本/证据/目录/参考成本/基线）与退款状态一次性计算并冻结（snapshotSource='migration'）；
 *   · 完工时调用（completingBatchId）：本批 snapshotSource='completion'；年度序号由同自然年 done 批次按 completedAt 升序确定；
 *   · 不修改入参数组/对象（返回新数组）。
 */
function ensureEconomicsSnapshots(batches, products, lines, refundCtx, now, options = {}) {
  const profile = costProfileForBatches(products);
  const baseCtx = economicsBaseCtx(profile, products, refundCtx, now);
  const list = (Array.isArray(batches) ? batches : []).map((b) => (b && typeof b === 'object' ? { ...b } : b));
  const doneEntries = [];
  list.forEach((b, i) => { if (b && b.status === BATCH_STATUS.done) doneEntries.push({ b, i }); });
  if (!doneEntries.length) return { batches: list, changed: false, frozenIds: [], ctx: baseCtx, profile };
  const ordered = doneEntries.slice().sort((x, y) => (completedTimeOf(x.b) - completedTimeOf(y.b)) || String(x.b.batchId || '').localeCompare(String(y.b.batchId || '')));
  const structural = new Set(['NOT_DONE', 'QTY_INVALID', 'COST_MISSING', 'COST_EVIDENCE_REQUIRED', 'COST_UNVERIFIED', 'COST_REJECTED', 'COST_RESTRICTED', 'NO_REVENUE', 'OUT_OF_YEAR']);
  const usedByYear = new Map();
  for (const { b } of ordered) {
    if (!hasLockedSnapshot(b)) continue;
    const y = Number(b.economicsSnapshot.year) || yearOfShanghai(completedTimeOf(b) || now);
    const ai = Number(b.economicsSnapshot.annualIndex) || 0;
    if (ai >= 1 && ai <= SMALL_BATCH_POLICY.annualGuaranteedBatches) usedByYear.set(y, Math.max(usedByYear.get(y) || 0, ai));
  }
  const frozenIds = [];
  for (const entry of ordered) {
    const b = entry.b;
    if (hasLockedSnapshot(b)) continue;
    const enriched = enrichBatchForEconomics(b, profile, lines, refundCtx);
    const time = completedTimeOf(b) || now;
    const y = yearOfShanghai(time);
    const ctxY = { ...baseCtx, now, year: y };
    const prelim = computeBatchEconomics(enriched, { ...ctxY, annualIndex: 1 });
    let index = 0;
    let used = usedByYear.get(y) || 0;
    if (!structural.has(prelim.reason)) { used += 1; index = used; usedByYear.set(y, used); }
    const row = computeBatchEconomics(enriched, { ...ctxY, annualIndex: index });
    // 疑似拆批仅平台可见：与数据库中其他已完成批次（含新完工批）按同商品同规格 7 天窗口比较
    const others = list.filter((other) => other && other.batchId !== b.batchId && other.status === BATCH_STATUS.done);
    try {
      const split = evaluateSplitSuspectForBatch(enriched, others, { ...ctxY, year: y });
      if (split.suspectedSplit) {
        row.suspectedSplit = true;
        row.splitSuspect = true;
        row.relatedLowBatchIds = split.relatedLowBatchIds;
        row.flags = Array.from(new Set([...(row.flags || []), 'SUSPECTED_SPLIT']));
      }
    } catch (error) { /* 平台标记失败不影响结算 */ }
    const asCompletion = Boolean(options.completingBatchId && options.completingBatchId === b.batchId);
    const stamp = Number(options.now) || now;
    const snapshot = {
      ...row,
      computedAt: stamp,
      lockedAt: stamp,
      snapshotSource: asCompletion ? 'completion' : 'migration',
      ...(asCompletion ? {} : { migratedFrom: b.economicsSnapshot && b.economicsSnapshot.policyVersion ? String(b.economicsSnapshot.policyVersion) : 'no-snapshot' }),
    };
    list[entry.i] = { ...b, economicsSnapshot: snapshot };
    frozenIds.push(b.batchId);
  }
  return { batches: list, changed: frozenIds.length > 0, frozenIds, ctx: baseCtx, profile };
}

/** 汇总派生：返回当前自然年 overview economics 与每个批次的明细映射（含非当年/非完整批次）；顺带冻结缺失快照 */
function buildEconomicsView(batches, products, lines, now, refundCtx) {
  const ensured = ensureEconomicsSnapshots(batches, products, lines, refundCtx, now);
  const frozen = ensured.batches;
  const ctx = { ...ensured.ctx, now };
  const currentYear = yearOfShanghai(now);
  const current = summarizeAnnualGuarantee(frozen, { ...ctx, year: currentYear });
  const detailById = new Map();
  for (const row of current.batches) detailById.set(row.batchId, row);
  // 历史年度已完工批次也按其完工年度给出各自年度明细（跨年独立；不影响当前年汇总）
  const doneYears = new Set(frozen.filter((b) => b.status === BATCH_STATUS.done).map((b) => {
    const t = completedTimeOf(b);
    return t > 0 ? yearOfShanghai(t) : currentYear;
  }));
  for (const y of doneYears) {
    if (y === currentYear) continue;
    for (const row of summarizeAnnualGuarantee(frozen, { ...ctx, year: y }).batches) detailById.set(row.batchId, row);
  }
  for (const b of frozen) {
    if (detailById.has(b.batchId)) continue;
    const t = completedTimeOf(b);
    const enriched = enrichBatchForEconomics(b, ensured.profile, lines, refundCtx);
    detailById.set(b.batchId, computeBatchEconomics(enriched, { ...ctx, year: t > 0 ? yearOfShanghai(t) : currentYear, annualIndex: 0 }));
  }
  return { currentYear, overview: { policy: SMALL_BATCH_POLICY, ...current, batches: current.batches }, detailById, batches: frozen, changed: ensured.changed, frozenIds: ensured.frozenIds };
}

/* ------------------------------------------------------------------ *
 * 商家可见性净化：行业基线 / 可疑 / 拆批 / 封顶档位 / 估算等平台字段一律不下发商家接口
 * （仅 api/cost-audit-api.js 平台监督队列返回完整字段）
 * ------------------------------------------------------------------ */
const MERCHANT_STRIP_FIELDS = [
  'batchBaselineQty', 'baselineIndustryId', 'baselineIndustryName', 'baselineUnit', 'baselineSource', 'baselineMapped',
  'belowIndustryBaseline', 'lowBatch', 'lowBatchSuspect', 'suspectedSplit', 'splitSuspect', 'relatedLowBatchIds', 'flags',
  'capCents', 'appliedCapCents', 'normalCapCents', 'lowCapCents', 'perBatchGuaranteeCapCents', 'baselineDataset',
  'costEvidenceStatus', 'costEvidenceType', 'costEvidenceRefNo', 'catalogCostCents', 'referenceCostCents', 'sourceBreakdown',
  'shadowCostCents', 'shadow', 'deviationBp', 'costIntelligence',
  'baselineCalibrated', 'batchBaselineUnit', 'industryMedianBatchQty', 'industryMedianUnit', 'baselineConversionFactor',
  'baselineConfidence', 'baselineCalibrationNote', 'lowBatchRatio', 'lowBatchLevel', 'lowBatchWatch', 'lowBatchSuspicious',
  'costEvidenceRawStatus', 'costEvidenceMerchantId', 'merchantRestrictedAtEval', 'evidenceRevoked', 'revokedSubsidyCents',
  'evidenceMissing', 'displayCostSource', 'displayUnitCostCents', 'lowBatchWatchCount', 'suspiciousLowBatchCount', 'uncalibratedBatchCount',
];
// V2-R5：按关键词再兜底剥离任何平台风控/分级/估算字段（watch / suspicious / split / baseline / shadow / risk / tier 等，大小写不敏感）
const MERCHANT_STRIP_PATTERN = /watch|suspicious|split|baseline|belowIndustry|shadow|suspicion|lowBatch|costRisk|displayCost|evidenceMissing|riskTier/i;
export function sanitizeEconomicsForMerchant(row) {
  if (!row || typeof row !== 'object') return row;
  const out = {};
  for (const key of Object.keys(row)) {
    if (MERCHANT_STRIP_FIELDS.indexOf(key) >= 0 || MERCHANT_STRIP_PATTERN.test(key)) continue;
    out[key] = row[key];
  }
  return out;
}
const MERCHANT_POLICY_FIELDS = { version: 1, annualGuaranteedBatches: 1, setupFeeCents: 1, perBatchGuaranteeCapCents: 1 };
export function sanitizeEconomicsSummaryForMerchant(summary) {
  if (!summary || typeof summary !== 'object') return summary;
  const out = {};
  for (const key of Object.keys(summary)) {
    if (['lowBatchCount', 'lowBatchWatchCount', 'suspiciousLowBatchCount', 'uncalibratedBatchCount', 'suspectedSplitCount', 'scaleBatchCount', 'batches'].indexOf(key) >= 0 || MERCHANT_STRIP_PATTERN.test(key)) continue;
    if (key === 'policy' && summary.policy && typeof summary.policy === 'object') {
      const policy = {};
      for (const pk of Object.keys(summary.policy)) if (MERCHANT_POLICY_FIELDS[pk]) policy[pk] = summary.policy[pk];
      out.policy = policy;
      continue;
    }
    if (key === 'demoNotice') {
      out.demoNotice = '小批保底为本地演示记账（不真实打款/补贴）：固定换线费默认 ¥60/批，自然年前 13 个合格完工批受保；单批补贴封顶按平台当期保底规则执行；仅平台已核验的批次成本可补，未提交凭证 / 待核验 / 已驳回 / 受限不补、不占额度；待核验批次完工先锁定快照，平台核验通过后按锁定快照一次性补算；已完工批次按锁定快照结算。';
      continue;
    }
    out[key] = summary[key];
  }
  return out;
}
/** 商家接口的批次视图：去掉 postCompletionEdits，快照/经济行做平台字段净化 */
export function sanitizeBatchForMerchant(batch, econRow) {
  if (!batch || typeof batch !== 'object') return batch;
  const { postCompletionEdits, ...rest } = batch;
  const row = econRow || (rest.economicsSnapshot ? economicsFromSnapshot(rest) : null);
  if (rest.economicsSnapshot) rest.economicsSnapshot = sanitizeEconomicsForMerchant(row || rest.economicsSnapshot);
  // R3：自动核对明细（checks/codes/估算交叉结论）仅平台可见；商家只看到凭证状态与拒绝原因
  if (rest.costEvidence && typeof rest.costEvidence === 'object') {
    const { autoCheck, ...evRest } = rest.costEvidence;
    rest.costEvidence = evRest;
  }
  return rest;
}

/**
 * 冻结所有已完工旧批次的快照（供 product-admin-api / cost-audit-api 在写入前先锁定历史口径）。
 * 返回 { ok, data:{ frozen, total } , error }；不需要 factory 守卫（调用方已守卫）。
 */
export async function freezeLegacySnapshots() {
  const at = nowTs();
  const batches = readBatches();
  if (!batches.some((b) => b && b.status === BATCH_STATUS.done && !hasLockedSnapshot(b))) return ok({ frozen: 0, changed: false });
  let products = [];
  try {
    const catalogResult = await api.getProducts();
    products = catalogResult && catalogResult.ok && catalogResult.data && Array.isArray(catalogResult.data.list) ? catalogResult.data.list : [];
  } catch (error) { products = []; }
  const refundCtx = readOrderRefundContext();
  const ensured = ensureEconomicsSnapshots(batches, products, readLines(), refundCtx, at);
  if (ensured.changed) writeArray(STORAGE_KEYS.factoryBatches, ensured.batches);
  return ok({ frozen: ensured.frozenIds.length, changed: ensured.changed, frozenIds: ensured.frozenIds });
}

/* ================================================================== *
 * 二、阶段 3：流式接收订单行
 * ================================================================== */

/**
 * 把尚未流入生产端的订单行写入阶段 3，并**立即整合为阶段 2 的按订单任务**（静息态）。
 * 幂等：去重依据是独立索引 sxg:factory:ingested（不依赖会被 MAX_LINES 截断的行表）。
 * @returns {{ ok:true, data:{ added:number, lines:Array, createdTasks:number, tasks:Array } }}
 */
export async function ingestOrders() {
  const guard = await requireFactory();
  if (guard.error) return guard.error;

  const at = nowTs();
  const refundCtx = readOrderRefundContext();
  const rawLines = readLines();
  const cleanup = applyRefundCleanup(refundCtx);
  const lines = cleanup.lines;
  const tasks = cleanup.tasks;
  const ingestedRaw = readIngested();
  // 修复 B1：去重键升级为 userId|orderId|sourceLineId；旧版 orderId|sourceLineId 键按现存订单行归属迁移一次
  const ingestedIndex = normalizeIngestedIndex(ingestedRaw, rawLines);
  const seen = ingestedIndex.seen;
  const ingestedKeys = ingestedIndex.keys;
  const sequence = readSequence();
  let lineSeq = nextSeq(sequence, 'line', lines.length);
  let taskSeq = nextSeq(sequence, 'task', tasks.length);
  const added = [];
  const addedKeys = [];

  for (const { userId, order } of readAllOrders()) {
    const items = Array.isArray(order.items) ? order.items : [];
    for (const item of items) {
      // 退款/取消订单行不得进入生产任务/批次（整单退款/取消，或行级退款命中）
      if (isOrderLineExcluded(order, item)) continue;
      const sourceLineId = String(item.lineId || item.productId + ':' + item.specId);
      const dedupeKey = ingestDedupeKey(userId, order.id, sourceLineId);
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      addedKeys.push(dedupeKey);
      const source = {
        orderId: order.id,
        orderAt: Number(order.createdAt) || 0,
        userId,
        source: order.source && order.source.type === 'plan' ? 'plan' : 'manual',
        planName: (order.source && order.source.planName) || '',
        productId: item.productId,
        specId: item.specId,
        title: item.title,
        emoji: item.emoji,
        specLabel: item.specLabel,
        qty: item.qty,
        unitPriceCents: item.priceCents,
        lineTotalCents: item.lineTotalCents,
        receivedAt: at,
      };
      const line = createLine(source, { lineId: lineIdOf(at, lineSeq), sourceLineId });
      lineSeq += 1;
      added.push(line);
    }
  }

  // 阶段 3 → 阶段 2：接收即整合（用户口径：无人工作时，订单停在阶段 2 = pooled）
  // 注意：下单人标签（修复 D）只在 getOverview 的展示层拼装，**不落库**，
  // 免得明文/掩码手机号散落到生产端的全局键里。
  const grouped = linesToOrderTasks(added);
  const consumed = new Set(grouped.consumedLineIds);
  const createdTasks = grouped.tasks.map((task) => {
    const withId = { ...task, taskId: taskIdOf(at, taskSeq), createdAt: at };
    taskSeq += 1;
    return withId;
  });

  if (ingestedIndex.migrated > 0) writeIngested(ingestedKeys);
  if (!added.length) return ok({ added: 0, lines: [], createdTasks: 0, tasks: [] });

  const nextLines = [...lines, ...added.map((line) => (consumed.has(line.lineId)
    ? { ...line, status: LINE_STATUS.grouped }
    : line))].slice(-PRODUCTION_LIMITS.MAX_LINES);
  writeArray(STORAGE_KEYS.factoryLines, nextLines);
  writeArray(STORAGE_KEYS.factoryTasks, [...tasks, ...createdTasks].slice(-PRODUCTION_LIMITS.MAX_TASKS));
  writeIngested([...ingestedKeys, ...addedKeys]);
  // 计数器最后写：即使中途某个键写失败，也只会导致下一次 id 序号前进（永不复用），不会回退撞号
  writeSequence({ ...sequence, line: lineSeq, task: taskSeq });
  appendLogs([{
    at,
    kind: 'ingest',
    message: '接收订单行 ' + added.length + ' 条（来自 ' + new Set(added.map((line) => orderTaskKey(line.userId, line.orderId))).size
      + ' 张订单），整合为 ' + createdTasks.length + ' 个按订单任务（阶段 2）',
  }]);
  return ok({ added: added.length, lines: added, createdTasks: createdTasks.length, tasks: createdTasks });
}

/** 生产端接收去重键：账号 + 订单 + 来源行（修复 B1：跨账号同日同号不再互相挤掉） */
export function ingestDedupeKey(userId, orderId, sourceLineId) {
  return String(userId || '') + '|' + String(orderId || '') + '|' + String(sourceLineId || '');
}
/**
 * 去重索引兼容迁移：新键含两个 '|'（userId|orderId|sourceLineId），旧键只有一个 '|'（orderId|sourceLineId）。
 * 旧键按现存订单行的 userId 归属展开成新键；找不到归属的旧键丢弃（对应订单行已不在窗口内，避免重复回流）。
 */
function normalizeIngestedIndex(ingested, lines) {
  const legacyOwners = new Map();
  for (const line of (Array.isArray(lines) ? lines : [])) {
    if (!line || !line.orderId || !line.sourceLineId) continue;
    const legacy = String(line.orderId) + '|' + String(line.sourceLineId);
    if (!legacyOwners.has(legacy)) legacyOwners.set(legacy, new Set());
    legacyOwners.get(legacy).add(String(line.userId || ''));
  }
  const keys = [];
  const seen = new Set();
  let migrated = 0;
  let droppedLegacy = 0;
  for (const key of (Array.isArray(ingested) ? ingested : [])) {
    if (typeof key !== 'string' || !key) continue;
    if (key.split('|').length >= 3) {
      if (!seen.has(key)) { seen.add(key); keys.push(key); }
      continue;
    }
    const owners = legacyOwners.get(key);
    if (owners && owners.size) {
      for (const userId of owners) {
        const nextKey = userId + '|' + key;
        if (!seen.has(nextKey)) { seen.add(nextKey); keys.push(nextKey); }
      }
      migrated += 1;
    } else {
      droppedLegacy += 1;
    }
  }
  return { keys, seen, migrated, droppedLegacy };
}

/* ================================================================== *
 * 三、概览
 * ================================================================== */

function buildStats(lines, tasks, batches, now) {
  const pooledTasks = tasks.filter((task) => task.status === TASK_STATUS.pooled);
  const queued = batches.filter((batch) => batch.status === BATCH_STATUS.queued);
  const running = batches.filter((batch) => batch.status === BATCH_STATUS.running);
  const done = batches.filter((batch) => batch.status === BATCH_STATUS.done);
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);
  const doneToday = done.filter((batch) => (Number(batch.completedAt) || 0) >= todayStart.getTime());
  const sum = (list, pick) => list.reduce((total, item) => total + (Number(pick(item)) || 0), 0);
  return {
    streamedLines: lines.filter((line) => line.status === LINE_STATUS.streamed).length,
    totalLines: lines.length,
    pooledTasks: pooledTasks.length,
    pooledQty: sum(pooledTasks, (task) => task.qtyTotal),
    aggregatedTasks: tasks.filter((task) => task.status === TASK_STATUS.aggregated).length,
    queuedBatches: queued.length,
    queuedQty: sum(queued, (batch) => batch.qty),
    runningBatches: running.length,
    runningQty: sum(running, (batch) => batch.qty),
    doneBatches: done.length,
    doneQty: sum(done, (batch) => batch.qty),
    canceledBatches: batches.filter((batch) => batch.status === BATCH_STATUS.canceled).length,
    doneToday: doneToday.length,
    goodTotal: sum(done, (batch) => batch.goodQty),
    defectTotal: sum(done, (batch) => batch.defectQty),
    restockedQty: sum(done, (batch) => batch.restockedQty),
    batchCount: batches.length,
  };
}

/* ================================================================== *
 * 三之二、库存联动建议（方案 A，口径来源 docs/13-inventory-linkage.md）
 * ================================================================== */

/**
 * 商品**基线**库存表：取目录种子常量 __seed.SEED_PRODUCTS 的 stock。
 * 这是常量快照，不随 sxg:products 的当前库存变化 —— 完工入库改的是后者，
 * 所以它正好是「不随当前库存跳动的稳定基线」（S 由它派生，「低于安全线」才可达）。
 */
function seedStockMap() {
  const map = new Map();
  const seeds = (__seed && __seed.SEED_PRODUCTS) || [];
  for (const product of seeds) {
    if (!product || !product.id) continue;
    map.set(String(product.id), Math.max(0, Math.round(Number(product.stock) || 0)));
  }
  return map;
}

/** 展示顺序：欠账最狠的排前面 */
const LINKAGE_STATE_ORDER = { below: 0, stockUp: 1, replenish: 2, enough: 3 };

/**
 * 库存联动汇总（只读，不写任何存储）：
 *   WIP = Σ queued/running 批次 qty；D = Σ **未过期** pooled 任务明细 qty（受 MAX_TASKS 窗口约束）；
 *   S = safetyLineOf(商品, 种子库存)；A = 当前库存 + WIP；R = max(0, D + S − A)。
 */
function buildLinkage(products, tasks, batches, now) {
  const seed = seedStockMap();
  const rows = new Map();
  for (const product of products) {
    if (!product || !product.id) continue;
    const id = String(product.id);
    rows.set(id, {
      productId: id,
      title: String(product.title || id),
      emoji: product.emoji || '🛍️',
      stock: Math.max(0, Math.round(Number(product.stock) || 0)),
      seedStock: seed.has(id) ? seed.get(id) : 0,
      wip: 0,
      demand: 0,
    });
  }

  // 需求 D：pooled（待确认）且未过期（dueAt >= now）；过期任务只统计条数、不计入需求
  let expiredPooledTasks = 0;
  const expiredTaskList = [];
  for (const task of tasks.slice(-PRODUCTION_LIMITS.MAX_TASKS)) {
    if (!task || task.status !== TASK_STATUS.pooled) continue;
    if ((Number(task.dueAt) || 0) < now) {
      expiredPooledTasks += 1;
      expiredTaskList.push(task);
      continue;
    }
    for (const item of Array.isArray(task.items) ? task.items : []) {
      const row = rows.get(String(item && item.productId));
      if (!row) continue;
      row.demand += Math.max(0, Math.round(Number(item && item.qty) || 0));
    }
  }

  // 在制 WIP：待排产 queued + 生产中 running
  for (const batch of batches) {
    if (!batch) continue;
    if (batch.status !== BATCH_STATUS.queued && batch.status !== BATCH_STATUS.running) continue;
    const row = rows.get(String(batch.productId));
    if (!row) continue;
    row.wip += Math.max(0, Math.round(Number(batch.qty) || 0));
  }

  const items = [];
  const totals = {
    products: 0, stock: 0, wip: 0, demand: 0, safety: 0, suggest: 0,
    belowSafety: 0, pureStock: 0, replenish: 0, enough: 0, expiredPooledTasks,
  };
  for (const row of rows.values()) {
    const result = suggestReplenishment({
      stock: row.stock,
      wip: row.wip,
      demand: row.demand,
      safety: safetyLineOf({ id: row.productId }, row.seedStock),
    });
    items.push({
      productId: row.productId,
      title: row.title,
      emoji: row.emoji,
      seedStock: row.seedStock,
      stock: result.stock,
      wip: result.wip,
      demand: result.demand,
      safety: result.safety,
      available: result.available,
      target: result.target,
      suggest: result.suggest,
      state: result.state,
      label: result.label,
      alert: result.alert,
      text: replenishText(result),
    });
    totals.products += 1;
    totals.stock += result.stock;
    totals.wip += result.wip;
    totals.demand += result.demand;
    totals.safety += result.safety;
    totals.suggest += result.suggest;
    if (result.state === 'below') totals.belowSafety += 1;
    else if (result.state === 'stockUp') totals.pureStock += 1;
    else if (result.state === 'replenish') totals.replenish += 1;
    else totals.enough += 1;
  }

  items.sort((a, b) => {
    const byState = (LINKAGE_STATE_ORDER[a.state] ?? 9) - (LINKAGE_STATE_ORDER[b.state] ?? 9);
    if (byState !== 0) return byState;
    if (b.suggest !== a.suggest) return b.suggest - a.suggest;
    return a.productId.localeCompare(b.productId);
  });

  totals.needAction = totals.belowSafety + totals.pureStock + totals.replenish;
  // P0：pooled 任务过期量记进需求历史（修 V1「需求凭空蒸发造成断崖」）—— 旁路，失败不影响统计
  demandApi.recordExpiredPooled(expiredTaskList, now);
  return { items, totals, at: now };
}

/** 页面主加载：一次返回三段数据 + 统计 + 最近日志 + 下单人标签 + 库存联动建议 */
export async function getOverview() {
  const guard = await requireFactory();
  if (guard.error) return guard.error;
  const now = nowTs();
  // 退款来源清理（读取时）：旧流水/未完工任务/未完工批次先按当前订单状态剔除退款来源并落盘
  const refundCtx = readOrderRefundContext();
  const cleanup = applyRefundCleanup(refundCtx);
  const lines = cleanup.lines;
  const tasks = cleanup.tasks;
  let batches = cleanup.batches;
  // 修复 D：下单人标签（昵称 + 掩码手机号）只在展示层拼装，**不落库**，避免明文手机号散落到全局键
  const labelMap = userLabels();
  const withLabel = (record) => {
    const label = labelOf(labelMap, record.userId);
    return label ? { ...record, userName: label } : { ...record };
  };
  // 库存联动（方案 A）：只读扩字段，不改既有语义。商品当前库存经 mock-api 读取，
  // 生产端不直接碰商品存储键（tools/production-check.mjs 的静态守卫）。
  const catalog = await api.getProducts();
  const products = catalog && catalog.ok && catalog.data && Array.isArray(catalog.data.list)
    ? catalog.data.list
    : [];
  const clock = await clockSnapshot();
  // 制度 B：小批保底计划 v2 —— 首次读取为旧 done 批冻结快照；派生口径按退款剔除
  const economicsView = buildEconomicsView(batches, products, lines, now, refundCtx);
  batches = economicsView.batches;
  if (economicsView.changed) writeArray(STORAGE_KEYS.factoryBatches, batches);
  return ok({
    stats: buildStats(lines, tasks, batches, now),
    linkage: buildLinkage(products, tasks, batches, now),
    economics: sanitizeEconomicsSummaryForMerchant(economicsView.overview),
    // 计划时钟：只读（时钟键已按账号隔离，写入一律经 plan-api）；给的是**多账号形态**
    clock: {
      ...clock.clock,
      day: clock.day,
      dayMin: clock.dayMin,
      dayMax: clock.dayMax,
      uniform: clock.uniform,
      scope: clock.scope,
      accountCount: clock.accountCount,
      perAccount: clock.perAccount,
      own: clock.own,
      dateText: clock.dateText,
    },
    clockDay: clock.day,
    clockDayMin: clock.dayMin,
    clockDayMax: clock.dayMax,
    clockUniform: clock.uniform,
    clockScope: clock.scope,
    clockAccountCount: clock.accountCount,
    clockPerAccount: clock.perAccount,
    clockOwn: clock.own,
    clockText: clock.dateText,
    lines: lines
      .slice()
      .sort((a, b) => (Number(b.receivedAt) || 0) - (Number(a.receivedAt) || 0))
      .slice(0, 60)
      .map(withLabel),
    tasks: tasks
      .filter((task) => task.status === TASK_STATUS.pooled || task.status === TASK_STATUS.aggregated)
      .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))
      .map(withLabel),
    batches: batches
      .slice()
      .sort((a, b) => {
        const order = { running: 0, queued: 1, done: 2, canceled: 3 };
        const diff = (order[a.status] ?? 9) - (order[b.status] ?? 9);
        return diff !== 0 ? diff : (Number(a.dueAt) || 0) - (Number(b.dueAt) || 0);
      })
      .map((batch) => {
        const row = economicsView.detailById.get(batch.batchId) || null;
        const view = {
          ...withProgress(batch),
          // 仅数量提示（供商家页显示「已记录 N 次成本档案更正」）；详细 postCompletionEdits 只在平台监督队列
          postCompletionEditCount: Array.isArray(batch.postCompletionEdits) ? batch.postCompletionEdits.length : 0,
          economics: sanitizeEconomicsForMerchant(row),
          sources: (batch.sources || []).map((source) => {
            const label = labelOf(labelMap, source.sourceUserId || source.userId);
            return label ? { ...source, userName: label } : { ...source };
          }),
        };
        return sanitizeBatchForMerchant(view, row);
      }),
    logs: readArray(STORAGE_KEYS.factoryLogs).slice(0, 30),
    now,
    role: guard.user.role || USER_ROLE.shopper,
  });
}

/* ================================================================== *
 * 四、阶段 2 → 阶段 1：生成生产任务
 * ================================================================== */

/**
 * ★「生成生产任务」：把阶段 2 的 pooled 任务聚合为阶段 1 的商品批次（**只做 2 → 1**）
 * 阶段 3 → 2 的整合已在 ingestOrders() 接收时完成，本函数不再负责任何整合。
 * 原子性（修复 C）：先构造并全量校验所有批次，任一校验失败 → 不写任何存储，直接返回错误。
 * 幂等：已 aggregated 的任务不参与；没有可聚合内容时返回 nothingToGenerate。
 */
export async function generateTasks() {
  const guard = await requireFactory();
  if (guard.error) return guard.error;
  const at = nowTs();

  // 退款来源清理：pooled 任务裁剪/取消、未完工批次重算数量，再聚合（后续 generate 不再含退款行）
  const refundCtx = readOrderRefundContext();
  const cleanup = applyRefundCleanup(refundCtx);
  const tasks = cleanup.tasks;
  const aggregated = orderTasksToBatches(tasks);
  if (!aggregated.batches.length) {
    return ok({ createdTasks: 0, batches: [], consumedTaskIds: [], message: MESSAGES_FACTORY.nothingToGenerate });
  }

  // 1) 阶段 2 → 阶段 1：先构造 + 全量校验，期间不落库
  const batches = readBatches();
  const sequence = readSequence();
  const userSeq = seqInt(sequence.batch);
  let batchSeq = nextSeq(sequence, 'batch', batches.length);
  const created = [];
  const consumed = [];
  for (const batch of aggregated.batches) {
    const withId = { ...batch, batchId: batchIdOf(at, batchSeq), createdAt: at, updatedAt: at };
    const error = validateBatch(withId);
    if (error) return fail('INVALID_BATCH', error.message, { field: error.field });
    batchSeq += 1;
    created.push(withId);
    consumed.push(...(withId.sources || []).map((source) => source.taskId));
  }

  // 2) 全部校验通过：一次性落库（批次 + 任务状态 + 日志），计数器最后写
  const consumedSet = new Set(consumed);
  const nextTasks = tasks.map((task) => (consumedSet.has(task.taskId) && task.status === TASK_STATUS.pooled
    ? { ...task, status: TASK_STATUS.aggregated, aggregatedAt: at }
    : task));
  writeArray(STORAGE_KEYS.factoryBatches, [...batches, ...created].slice(-PRODUCTION_LIMITS.MAX_BATCHES));
  writeArray(STORAGE_KEYS.factoryTasks, nextTasks.slice(-PRODUCTION_LIMITS.MAX_TASKS));
  writeSequence({ ...sequence, batch: Math.max(userSeq, batchSeq - 1) });
  appendLogs([
    {
      at, kind: 'generate',
      message: '生成生产任务：把阶段 2 的 ' + created.length + ' 组待确认任务聚合为 ' + created.length + ' 个生产批次',
    },
    ...created.map((batch) => ({
      at, kind: 'batch-created', batchId: batch.batchId,
      message: '批次 ' + batch.batchId + ' · ' + batch.title + ' ' + batch.specLabel + ' × ' + batch.qty
        + '（合并 ' + batch.sources.length + ' 张订单）',
    })),
  ]);

  return ok({ createdTasks: 0, batches: created, consumedTaskIds: aggregated.consumedTaskIds });
}

/* ================================================================== *
 * 五、阶段 1：批次流转与完工入库
 * ================================================================== */

function findBatch(batchId) {
  const batches = readBatches();
  const index = batches.findIndex((batch) => batch.batchId === batchId);
  return { batches, index, batch: index >= 0 ? batches[index] : null };
}

/** 开工：queued → running */
export async function startBatch(batchId) {
  const guard = await requireFactory();
  if (guard.error) return guard.error;
  const { batches, index, batch } = findBatch(batchId);
  if (!batch) return fail('BATCH_NOT_FOUND', MESSAGES_FACTORY.batchNotFound);
  if (!canTransitionBatch(batch.status, BATCH_STATUS.running)) {
    return fail('INVALID_TRANSITION', '「' + batchStatusLabel(batch.status) + '」不能开工');
  }
  const at = nowTs();
  const updated = { ...batch, status: BATCH_STATUS.running, startedAt: at, updatedAt: at };
  batches[index] = updated;
  writeArray(STORAGE_KEYS.factoryBatches, batches);
  // P0：旁路同步上架状态（新批次进入销售域后，售罄起点才能被观测到）
  try { demandApi.syncStockout({ at }); } catch (error) { /* 旁路，忽略 */ }
  appendLogs([{ at, kind: 'start', batchId, message: '批次 ' + batchId + ' 已开工' }]);
  return ok({ batch: updated });
}

/**
 * 完工：running → done，并把**良品数**入库回写商品库存（闭环）
 * 库存写入经 mock-api 的单一入口，生产端不直接改商品数据。
 *
 * 两条路径：
 *   ① 一次性完工（**行为与本次改动前完全一致**，tools/production-check.mjs 的 40 项断言依赖它）：
 *      没有报工流水时，入参 goodQty / defectQty 就是全量，`goodQty + defectQty === qty` 才通过。
 *   ② 分批结批：入参是「本批剩余量」，与报工流水的累计值相加后必须等于计划数量。
 *      **入库发生在这一步**：累计良品一次性入库（报工阶段只存草稿，所以取消批次无需回滚库存）。
 * 两种情况下都等价于 `goodQty + defectQty === qty`，因为上一步已确保累计 + 剩余 = 计划数量。
 */
export async function completeBatch(batchId, payload = {}) {
  const guard = await requireFactory();
  if (guard.error) return guard.error;
  // 完工前先按当前订单/售后状态清理退款来源（未完工批次裁剪来源并重算数量；清空则自动取消）
  const refundCtx = readOrderRefundContext();
  applyRefundCleanup(refundCtx);
  const { batches, index, batch } = findBatch(batchId);
  if (!batch) return fail('BATCH_NOT_FOUND', MESSAGES_FACTORY.batchNotFound);
  if (batch.status === BATCH_STATUS.canceled && batch.cancelReason === 'REFUNDED_OR_CANCELED') {
    return fail('BATCH_REFUNDED_CANCELED', '批次的来源订单已全部退款/取消，批次已自动取消，不能完工');
  }
  if (!canTransitionBatch(batch.status, BATCH_STATUS.done)) {
    return fail('INVALID_TRANSITION', '「' + batchStatusLabel(batch.status) + '」不能完工（需先开工）');
  }
  const progress = reportSummary(batch);
  const goodQty = parseCount(payload.goodQty);
  const defectQty = parseCount(payload.defectQty);
  const finalGood = goodQty + progress.reportedGood;
  const finalDefect = defectQty + progress.reportedDefect;
  const error = validateCompletion(batch, finalGood, finalDefect);
  if (error) return fail('INVALID_COMPLETION', error.message, { field: error.field });

  // 入库：只入良品，经 mock-api 的单一入口 adjustProductStock 回写商品库存
  // （生产端不得直接写商品数据，静态守卫 tools/production-check.mjs 会检查这一点）
  const restocked = await api.adjustProductStock(batch.productId, finalGood);
  if (!restocked.ok) return restocked;

  const at = nowTs();
  // CR-05：完工入库即生成销售批次 —— sellableQty = 本次入库良品数（派生，不可手改），
  // 并按「有货号 + 证明齐全 + 未过期」推导 listing（缺则 pending-cert）。
  // 一次性完工与分批结批都走这里，所以两条路径共用同一套派生（docs/15 §四）。
  let updated = withBatchListing({
    ...batch,
    status: BATCH_STATUS.done,
    completedAt: at,
    updatedAt: at,
    goodQty: finalGood,
    defectQty: finalDefect,
    restockedQty: finalGood,
  }, at);
  batches[index] = updated;
  // 制度 B v2：完工即锁定 economicsSnapshot（不可变结算口径）。
  // 成本只取当时可信来源（已核验证据 / 目录 / 同规格参考）；pending 自报成本不可用于保底。
  let catalogProducts = [];
  try {
    const catalogResult = await api.getProducts();
    catalogProducts = catalogResult && catalogResult.ok && catalogResult.data && Array.isArray(catalogResult.data.list) ? catalogResult.data.list : [];
  } catch (error) { catalogProducts = []; }
  const ensured = ensureEconomicsSnapshots(batches, catalogProducts, readLines(), refundCtx, at, { completingBatchId: updated.batchId });
  batches.splice(0, batches.length, ...ensured.batches);
  updated = batches[index] || updated;
  writeArray(STORAGE_KEYS.factoryBatches, batches);
  appendLogs([{
    at, kind: 'complete', batchId,
    message: '批次 ' + batchId + ' 完工：良品 ' + finalGood + ' / 不良 ' + finalDefect
      + (progress.count ? '（含 ' + progress.count + ' 次报工累计）' : '')
      + '，已入库 ' + finalGood + ' 件（库存 ' + restocked.data.stockBefore + ' → ' + restocked.data.stockAfter + '）',
  }]);
  // 制度C：完工入库后把来源订单标记为「工厂已完工，等待商家发货」（可选调用；任何失败都不影响完工入库结果）
  try {
    // 来源同时带 orderId 与属主 userId/sourceUserId：订单号只在单账号内唯一，按属主精确定位避免同日同号串单
    const readyTargets = [];
    const seenReady = new Set();
    for (const source of Array.isArray(updated.sources) ? updated.sources : []) {
      if (!source || !source.orderId) continue;
      const ownerUserId = String(source.sourceUserId || source.userId || '');
      const key = String(source.orderId) + '|' + ownerUserId;
      if (seenReady.has(key)) continue;
      seenReady.add(key);
      readyTargets.push({ orderId: source.orderId, ownerUserId });
    }
    for (const target of readyTargets) {
      try {
        await api.markOrderProductionReady?.(target.orderId, { batchId: updated.batchId, at, ownerUserId: target.ownerUserId });
      } catch (error) {
        /* 旁路：单笔订单通知失败忽略，不影响其他订单与完工结果 */
      }
    }
  } catch (error) {
    /* 旁路：标记失败忽略，不阻断完工入库 */
  }
  // 商家接口：平台字段（基线/拆批标记/封顶档位/完工后改动记录）不下发，仅平台监督队列可见
  return ok({ batch: sanitizeBatchForMerchant(updated), stock: restocked.data });
}

/** 入参是否为非法数值（非整数或负数）——分批报工据此区分「非法数量」与「超报」两种错误码 */
const numericInputInvalid = (good, defect) =>
  !Number.isInteger(good) || good < 0 || !Number.isInteger(defect) || defect < 0;

/**
 * 分批报工：把一次产出作为**草稿**追加到 batch.reports，**不入库、不结批**。
 * 批次保持 running；只有良品 + 不良品累计 === 计划数量 时，页面才把按钮换成「确认完工入库」。
 * 校验禁止超报：本次（良品 + 不良）必须 ≤ 剩余量。
 */
export async function reportBatch(batchId, payload = {}) {
  const guard = await requireFactory();
  if (guard.error) return guard.error;
  const { batches, index, batch } = findBatch(batchId);
  if (!batch) return fail('BATCH_NOT_FOUND', MESSAGES_FACTORY.batchNotFound);
  if (batch.status !== BATCH_STATUS.running) {
    return fail('INVALID_TRANSITION', '「' + batchStatusLabel(batch.status) + '」不能报工（正在生产的批次才能报工）');
  }
  const goodQty = parseCount(payload.goodQty);
  const defectQty = parseCount(payload.defectQty);
  const error = validateReport(batch, goodQty, defectQty);
  if (error) {
    return fail(
      numericInputInvalid(goodQty, defectQty) ? 'INVALID_COMPLETION' : 'INVALID_REPORT',
      error.message,
      { field: error.field },
    );
  }

  const at = await clockTimestamp();
  const reports = Array.isArray(batch.reports) ? batch.reports : [];
  const record = {
    seq: reports.length ? Math.max(...reports.map((item) => Number(item && item.seq) || 0)) + 1 : 1,
    at,
    goodQty,
    defectQty,
    note: String(payload.note || '').slice(0, 120),
  };
  const updated = { ...batch, reports: [...reports, record].slice(-PRODUCTION_LIMITS.MAX_BATCH_REPORTS), updatedAt: at };
  batches[index] = updated;
  writeArray(STORAGE_KEYS.factoryBatches, batches);
  const progress = reportSummary(updated);
  appendLogs([{
    at, kind: 'report', batchId,
    message: '批次 ' + batchId + ' 第 ' + record.seq + ' 次报工：良品 ' + goodQty + ' / 不良 ' + defectQty
      + '，累计 ' + progress.reportedTotal + '/' + batch.qty + '，还差 ' + progress.remaining + ' 件（草稿，未入库）',
  }]);
  return ok({ batch: withProgress(updated), report: record, progress });
}

/** 撤销**最后一次**报工（仅限还没结批的批次）；报工是草稿，所以不涉及库存 */
export async function undoBatchReport(batchId) {
  const guard = await requireFactory();
  if (guard.error) return guard.error;
  const { batches, index, batch } = findBatch(batchId);
  if (!batch) return fail('BATCH_NOT_FOUND', MESSAGES_FACTORY.batchNotFound);
  if (batch.status !== BATCH_STATUS.running) {
    return fail('INVALID_TRANSITION', '「' + batchStatusLabel(batch.status) + '」不能撤销报工（正在生产的批次才能撤销）');
  }
  const reports = Array.isArray(batch.reports) ? batch.reports : [];
  if (!reports.length) return fail('NOTHING_TO_UNDO', '这个批次还没有报工记录');
  const removed = reports[reports.length - 1];
  const at = await clockTimestamp();
  const updated = { ...batch, reports: reports.slice(0, -1), updatedAt: at };
  batches[index] = updated;
  writeArray(STORAGE_KEYS.factoryBatches, batches);
  const progress = reportSummary(updated);
  appendLogs([{
    at, kind: 'report-undo', batchId,
    message: '批次 ' + batchId + ' 撤销第 ' + (Number(removed.seq) || reports.length) + ' 次报工（良品 '
      + (Number(removed.goodQty) || 0) + ' / 不良 ' + (Number(removed.defectQty) || 0) + '），累计 '
      + progress.reportedTotal + '/' + batch.qty + '，还差 ' + progress.remaining + ' 件',
  }]);
  return ok({ batch: withProgress(updated), removed, progress });
}

/** 取消：queued / running → canceled */
export async function cancelBatch(batchId) {
  const guard = await requireFactory();
  if (guard.error) return guard.error;
  const { batches, index, batch } = findBatch(batchId);
  if (!batch) return fail('BATCH_NOT_FOUND', MESSAGES_FACTORY.batchNotFound);
  if (!canTransitionBatch(batch.status, BATCH_STATUS.canceled)) {
    return fail('INVALID_TRANSITION', '「' + batchStatusLabel(batch.status) + '」不能取消');
  }
  const at = nowTs();
  const updated = { ...batch, status: BATCH_STATUS.canceled, updatedAt: at };
  batches[index] = updated;
  writeArray(STORAGE_KEYS.factoryBatches, batches);
  appendLogs([{ at, kind: 'cancel', batchId, message: '批次 ' + batchId + ' 已取消' }]);
  return ok({ batch: updated });
}

/** 来源订单溯源 */
export async function getBatchSources(batchId) {
  const guard = await requireFactory();
  if (guard.error) return guard.error;
  const { batch } = findBatch(batchId);
  if (!batch) return fail('BATCH_NOT_FOUND', MESSAGES_FACTORY.batchNotFound);
  return ok({ sources: batch.sources || [] });
}

/* ================================================================== *
 * 六、角色与重置
 * ================================================================== */

/** 生产经理角色开关（个人中心一键切换） */
export async function setFactoryRole(on) {
  const guard = await requireUser();
  if (guard.error) return guard.error;
  const role = on === true ? USER_ROLE.factory : USER_ROLE.shopper;
  const result = await api.setUserRole(role);
  if (!result.ok) return result;
  return ok({ role, user: result.data.user });
}

/** 当前是否生产经理（页面与导航据此决定入口可见性） */
export async function getFactoryRole() {
  const guard = await requireUser();
  if (guard.error) return ok({ role: USER_ROLE.shopper, isFactory: false });
  const role = guard.user.role || USER_ROLE.shopper;
  return ok({ role, isFactory: role === USER_ROLE.factory });
}

/** 清空生产端数据（演示重置；不动订单与商品库存） */
export async function clearFactoryData() {
  const guard = await requireFactory();
  if (guard.error) return guard.error;
  writeArray(STORAGE_KEYS.factoryLines, []);
  writeArray(STORAGE_KEYS.factoryTasks, []);
  writeArray(STORAGE_KEYS.factoryBatches, []);
  writeArray(STORAGE_KEYS.factoryLogs, []);
  // 修复 A / B：去重索引与 id 计数器同为生产端状态，重置时必须一起清掉
  writeArray(STORAGE_KEYS.factoryIngested, []);
  writeSequence({ line: 0, task: 0, batch: 0 });
  return ok({ cleared: true });
}

/* ================================================================== *
 * 五点五、排产快照导出（只读，生产经理守卫；脱敏后交页面下载）
 * ================================================================== */

/** 快照脱敏：字符串里的 11 位手机号 → 138****8000（含 u-138... / sourceLineId；前后非数字边界，不误伤时间戳/订单号） */
const MASK_PHONE_RE = /(^|[^0-9])(1[3-9][0-9]{9})(?![0-9])/g;
export const maskPhonesInText = (text) => String(text).replace(MASK_PHONE_RE, (all, prefix, phone) => prefix + phone.slice(0, 3) + '****' + phone.slice(7));
export const maskPhonesDeep = (value) => {
  if (typeof value === 'string') return maskPhonesInText(value);
  if (Array.isArray(value)) return value.map(maskPhonesDeep);
  if (value && typeof value === 'object') {
    const out = {};
    Object.keys(value).forEach((key) => { out[key] = maskPhonesDeep(value[key]); });
    return out;
  }
  return value;
};

/** 本地时间戳（用于文件名，不是 UTC）：YYYYMMDD-HHmmss */
export function localStampOf(date) {
  const d = date instanceof Date ? date : new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return String(d.getFullYear()) + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
}

/**
 * 导出排产快照（只读）：先 requireFactory()（未登录 UNAUTHORIZED / 非生产经理 FORBIDDEN）；
 * 经存储门面 local.get 读四类全局键 → 递归脱敏 → 返回快照与本地时间文件名。
 * @returns {Promise<{ok:true,data:{snapshot:object,filename:string}}|{ok:false,error:object}>}
 */
export async function exportSnapshot() {
  const guard = await requireFactory();
  if (guard.error) return guard.error;
  const readStore = (key) => {
    const value = local.get(key, []);
    return Array.isArray(value) ? value : [];
  };
  const exportedAt = new Date();
  // 导出同样按商家可见口径净化：不含 postCompletionEdits 与基线/拆批/封顶档位等平台字段
  const refundCtx = readOrderRefundContext();
  const exportedBatches = readStore(STORAGE_KEYS.factoryBatches).map((batch) => sanitizeBatchForMerchant(batch, batch && batch.economicsSnapshot ? economicsFromSnapshot(batch, refundCtx) : null));
  const snapshot = maskPhonesDeep({
    type: 'sxg-factory-snapshot',
    version: 1,
    exportedAt: exportedAt.toISOString(),
    lines: readStore(STORAGE_KEYS.factoryLines),
    tasks: readStore(STORAGE_KEYS.factoryTasks),
    batches: exportedBatches,
    logs: readStore(STORAGE_KEYS.factoryLogs),
  });
  return ok({ snapshot, filename: 'factory-snapshot-' + localStampOf(exportedAt) + '.json' });
}

/** 阶段 3 / 2 的状态标签（页面复用） */
export const productionLabels = {
  batch: batchStatusLabel,
  task: taskStatusLabel,
  line: (status) => LINE_STATUS_LABEL[status] || '未知状态',
};

export const productionApi = {
  ingestOrders,
  getOverview,
  generateTasks,
  startBatch,
  completeBatch,
  reportBatch,
  undoBatchReport,
  cancelBatch,
  getBatchSources,
  setFactoryRole,
  getFactoryRole,
  clearFactoryData,
  exportSnapshot,
};

export default productionApi;
