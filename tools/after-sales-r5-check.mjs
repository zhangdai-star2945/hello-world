#!/usr/bin/env node
/**
 * 激励纠偏第二轮 R5(2)(3)(4) · 售后台账自检（真实 mock-api + 真实定时器/可注入 now + 静态契约）
 * 运行：node tools/after-sales-r5-check.mjs
 * 覆盖：
 *   A 下单计入销量（sales/soldCount +qty、order.salesCounted）+ 真实成交事件
 *   B 手动仅退款：成交事件移除 + 审计、榜单不再计、商品销量/批次/库存恢复、重复审核/扫描不二次扣
 *   C 整单多事件回滚、销量下限 0、rolledBack:true 标记不进榜（读取过滤）
 *   D SLA 自动退款 / 退货退款自动同意不回滚→自动确认回滚 / 手动确认退货退款 / 旧订单未计销量不误扣 / 旧 v2 记录补做副作用且不二次回补库存 / 旧字段 guard
 *   E 旧多批库存回补：精确 allocation、旧批近似（restoreApprox:true）、同规格 FIFO 近似兜底、无法匹配→stockRestoreNeedsManual、无批次引用但存在批次→人工核对
 *   F SLA watcher：立即扫描 + 定时 tick 自动同意/退款/扣分（now 注入）、幂等、防重复注册、visibilitychange / pageshow、stop、异常不崩、真实短间隔定时器、main.js 接线
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const readSrc = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class MemStorage {
  constructor() { this.m = new Map(); }
  get length() { return this.m.size; }
  key(i) { const ks = Array.from(this.m.keys()); return ks[i] === undefined ? null : ks[i]; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(String(k), String(v)); }
  removeItem(k) { this.m.delete(k); }
  clear() { this.m.clear(); }
}
const MEM_LOCAL = new MemStorage();
const MEM_SESSION = new MemStorage();
globalThis.localStorage = MEM_LOCAL;
globalThis.sessionStorage = MEM_SESSION;

let passed = 0;
let failed = 0;
const failures = [];
function check(name, cond, detail = '') {
  if (cond) { passed += 1; return true; }
  failed += 1;
  failures.push(name + (detail ? ' → ' + String(detail).slice(0, 420) : ''));
  console.log('  ✗ ' + name + (detail ? '  → ' + String(detail).slice(0, 420) : ''));
  return false;
}
function section(title) { console.log('\n══ ' + title); }

const HOUR = 3600 * 1000;
const BUYER = 'u-13800138000';
const BUYER_B = 'u-13900139000';
const FACTORY = 'u-13700137000';
const RECEIVER = { name: '林小满', phone: '13800138000', address: '上海市浦东新区张江路 88 号 3 号楼 502' };
const SALE_KEY = 'sxg:sale:batches';
const DEAL_KEY = 'sxg:events:deal';
const AUDIT_KEY = 'sxg:events:deal:rollbacks';

const core = await imp('src/js/core/order-after-sale.js');
const mod = await imp('src/js/api/mock-api.js');
const api = mod.default;
const watcher = await imp('src/js/api/sla-watch.js');
mod.setNetworkDelay(0, 0);
await api.bootstrap();

const rawOrders = (uid) => JSON.parse(localStorage.getItem('sxg:orders:' + uid) || '[]');
const writeRawOrders = (uid, list) => localStorage.setItem('sxg:orders:' + uid, JSON.stringify(list));
const storedOrder = (uid, id) => rawOrders(uid).find((o) => o.id === id);
function mutateStoredOrder(uid, id, fn) {
  const list = rawOrders(uid);
  const idx = list.findIndex((o) => o.id === id);
  if (idx < 0) return null;
  const next = fn(JSON.parse(JSON.stringify(list[idx])));
  list[idx] = next;
  writeRawOrders(uid, list);
  return next;
}
const rawProducts = () => JSON.parse(localStorage.getItem('sxg:products') || '[]');
const writeProducts = (list) => localStorage.setItem('sxg:products', JSON.stringify(list));
const productOf = (id) => rawProducts().find((p) => p.id === id);
const mutateProduct = (id, patch) => {
  const list = rawProducts();
  const idx = list.findIndex((p) => p.id === id);
  if (idx < 0) return null;
  list[idx] = { ...list[idx], ...patch };
  writeProducts(list);
  return list[idx];
};
const rawBatches = (key) => JSON.parse(localStorage.getItem(key) || '[]');
const writeBatches = (key, list) => localStorage.setItem(key, JSON.stringify(list));
const rawDeals = () => JSON.parse(localStorage.getItem(DEAL_KEY) || '[]');
const rawDealAudits = () => JSON.parse(localStorage.getItem(AUDIT_KEY) || '[]');
const rawReputation = () => JSON.parse(localStorage.getItem('sxg:merchant:reputation') || 'null');
const stockOf = (id) => { const p = productOf(id); return p ? Number(p.stock) || 0 : -1; };
const metricOfRank = (res, productId) => {
  const rows = res && res.ok && res.data ? res.data.rows || [] : [];
  const row = rows.find((r) => r.productId === productId);
  return row && row.isFallback !== true ? Number(row.metric) || 0 : 0;
};
const rankRowOf = (res, productId) => {
  const rows = res && res.ok && res.data ? res.data.rows || [] : [];
  return rows.find((r) => r.productId === productId) || null;
};

async function fresh() {
  watcher.stopSlaWatch();
  MEM_LOCAL.clear();
  MEM_SESSION.clear();
  await api.bootstrap();
}
async function loginAs(phone) {
  await api.logout();
  return api.loginByPassword({ phone, password: 'Sxg12345', remember: true });
}
async function placeOrder(qty = 1, productId = 'p-1012', specId = 's-150') {
  const cart = await api.addToCart({ productId, specId, qty });
  if (!cart.ok) return cart;
  return api.createOrder({ receiver: { ...RECEIVER } });
}
function itemOf(over = {}) {
  return {
    lineId: BUYER + ':p-1012:s-150', productId: 'p-1012', specId: 's-150', title: '厨房垃圾袋 加厚 150 只', specLabel: '150 只', emoji: '🗑️',
    shopId: 'shop-test', shopName: '测试店', qty: 1, priceCents: 1990, lineTotalCents: 1990, ...over,
  };
}
function pendingRecord(id, over = {}) {
  const t = Date.now();
  return {
    id, type: 'refund', reason: 'R5 测试售后', amountCents: 1990, status: 'pending', requestedAt: t, decidedAt: 0, decidedBy: '', decisionNote: '',
    returnCarrier: '', returnTrackingNo: '', returnedAt: 0, receivedAt: 0, refundedAt: 0, cancelledAt: 0,
    events: [{ at: t, actor: 'buyer', type: 'applied', message: '买家申请「仅退款」：R5 测试售后' }], stockRestored: false, ...over,
  };
}
function makeOrder(id, over = {}) {
  const t = Date.now();
  return {
    id, userId: BUYER, status: 'paid', statusLabel: '待发货', shopId: 'shop-test', shopName: '测试店',
    items: [itemOf()], itemsCount: 1, totalCents: 1990, discountCents: 0, deliveryText: '测试配送',
    receiver: { ...RECEIVER }, createdAt: t, paidAt: t,
    fulfillment: { status: 'unshipped', productionReady: false, readyAt: 0, readyBatchId: '', shippedAt: 0, carrier: '', trackingNo: '', completedAt: 0, events: [] },
    afterSales: [], ...over,
  };
}
function injectOrder(order, owner = BUYER) {
  writeRawOrders(owner, [order, ...rawOrders(owner)]);
  return order;
}
function pushDeal(event) {
  const list = rawDeals();
  list.push({ id: 'de-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7), productId: 'p-1012', qty: 1, unitPriceCents: 1990, orderId: '', at: Date.now(), ...event });
  localStorage.setItem(DEAL_KEY, JSON.stringify(list));
}
/** 真实下单 → 立即退款的公共准备：返回 { order, orderId, salesBefore, batchSeedBefore } */
async function makeRefundableOrder(qty = 1) {
  const before = productOf('p-1012');
  const orderRes = await placeOrder(qty);
  if (!orderRes.ok) throw new Error('placeOrder failed: ' + JSON.stringify(orderRes.error));
  const order = orderRes.data.order;
  return { orderId: order.id, order, salesBefore: Math.max(0, Number(before.sales) || 0), soldCountBefore: Number.isFinite(Number(before.soldCount)) ? Number(before.soldCount) : Math.max(0, Number(before.sales) || 0) };
}

/* ══════════════════════════════════════════════════════════════════════ */
section('A. 下单计入销量 sales/soldCount + 成交事件生成（R5(3) 基线）');
await fresh();
await loginAs('13800138000');
const pA0 = productOf('p-1012');
const stockA0 = stockOf('p-1012');
const dealsA0 = rawDeals();
const rankA0 = await api.getRanking('deal', 'day', 50);
const metricA0 = metricOfRank(rankA0, 'p-1012');
const oA = await placeOrder(2);
const orderA = storedOrder(BUYER, oA.ok ? oA.data.order.id : 'NONE');
const pA1 = productOf('p-1012');
const dealsA1 = rawDeals();
const orderDealsA = dealsA1.filter((e) => e.orderId === orderA.id);
const rankA1 = await api.getRanking('deal', 'day', 50);
check('A1 下单成功：order.salesCounted=true；商品 soldCount 初始回落 sales 并 +2、sales +2（同步）', oA.ok && orderA && orderA.salesCounted === true && pA1.sales === pA0.sales + 2 && pA1.soldCount === pA0.sales + 2 && Number.isFinite(Number(pA1.soldCount)), JSON.stringify({ salesBefore: pA0.sales, salesAfter: pA1.sales, soldCount: pA1.soldCount }));
check('A2 成交事件新增 1 条（orderId=本单、ownerUserId=买家、qty=2、单价=1990、at=下单时间），原始事件总数 +1', dealsA1.length === dealsA0.length + 1 && orderDealsA.length === 1 && orderDealsA[0].qty === 2 && orderDealsA[0].unitPriceCents === 1990 && orderDealsA[0].productId === 'p-1012' && orderDealsA[0].ownerUserId === BUYER);
const evA = await api.getDealEvents({ window: 'all' });
check('A3 getDealEvents 返回本单事件（可查询）', evA.ok && evA.data.some((e) => e.orderId === orderA.id && e.qty === 2));
check('A4 成交日榜聚合包含本单：p-1012 metric = 下单前 + 2；榜单非兜底', rankA1.ok && rankA1.data.fallback === false && metricOfRank(rankA1, 'p-1012') === metricA0 + 2, JSON.stringify({ before: metricA0, after: metricOfRank(rankA1, 'p-1012'), fallback: rankA1.data && rankA1.data.fallback }));

/* ══════════════════════════════════════════════════════════════════════ */
section('B. 手动仅退款：成交事件/榜单/销量/批次库存全部回滚 + 幂等（R5(3)）');
const batchA0 = rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-p-1012-s-150');
const apA = await loginAs('13800138000').then(() => api.applyAfterSale({ orderId: orderA.id, type: 'refund', reason: 'R5 手动退款回滚测试' }));
check('B0 买家提交仅退款申请成功（pending）', apA.ok && apA.data.afterSale.status === 'pending');
await loginAs('13700137000');
const decA = await api.decideAfterSale({ orderId: orderA.id, afterSaleId: apA.data.afterSale.id, approve: true });
const recA = storedOrder(BUYER, orderA.id).afterSales[0];
const pA2 = productOf('p-1012');
const dealsA2 = rawDeals();
const auditsA2 = rawDealAudits();
const rankA2 = await api.getRanking('deal', 'day', 50);
const evA2 = await api.getDealEvents({ window: 'all' });
const batchA2 = rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-p-1012-s-150');
check('B1 同意退款成功：订单 refunded/已退款；restock 返回 dealEventsRolledBack/salesRolledBack 为 true', decA.ok && storedOrder(BUYER, orderA.id).status === 'refunded' && decA.data.restock && decA.data.restock.restored === true && decA.data.restock.dealEventsRolledBack === true && decA.data.restock.salesRolledBack === true);
check('B2 售后记录落库：stockRestored/dealEventsRolledBack/salesRolledBack 均 true；restoreApprox=false/stockRestoreNeedsManual=false；batchRestoreStatus=exact', recA.stockRestored === true && recA.dealEventsRolledBack === true && recA.salesRolledBack === true && recA.restoreApprox === false && recA.stockRestoreNeedsManual === false && recA.stockRestoreInfo.restoreApprox === false && recA.stockRestoreInfo.stockRestoreNeedsManual === false && recA.stockRestoreInfo.batchRestoreStatus === 'exact' && recA.stockRestoreInfo.batches[0].basis === 'exact-allocation');
check('B3 成交事件物理移除：sxg:events:deal 不再含本单且总数回到下单前；getDealEvents 默认与 includeRolledBack 均查不到本单', !dealsA2.some((e) => e.orderId === orderA.id) && dealsA2.length === dealsA0.length && !evA2.data.some((e) => e.orderId === orderA.id));
const auditA = auditsA2.find((a) => a.orderId === orderA.id);
check('B4 回滚审计留痕：sxg:events:deal:rollbacks 含 orderId/afterSaleId/removedCount=1/removedQty=2/removedEvents 明细/auditId=drb-…；stockRestoreInfo.dealRollback 同步', Boolean(auditA) && auditA.afterSaleId === apA.data.afterSale.id && auditA.removedCount === 1 && auditA.removedQty === 2 && auditA.removedEvents.length === 1 && auditA.removedEvents[0].productId === 'p-1012' && auditA.removedEvents[0].qty === 2 && auditA.removedEvents[0].unitPriceCents === 1990 && /^drb-/.test(auditA.id) && recA.stockRestoreInfo.dealRollback.removed === 1 && recA.stockRestoreInfo.dealRollback.removedQty === 2 && recA.stockRestoreInfo.dealRollback.auditId === auditA.id && recA.stockRestoreInfo.dealAuditKey === AUDIT_KEY, JSON.stringify(auditA || null).slice(0, 200));
check('B5 榜单回滚：p-1012 日榜 metric 回到下单前（本单 +2 已不计）；榜单仍非兜底', rankA2.ok && rankA2.data.fallback === false && metricOfRank(rankA2, 'p-1012') === metricA0 && (metricA0 > 0 || rankRowOf(rankA2, 'p-1012') === null), JSON.stringify({ base: metricA0, afterRefund: metricOfRank(rankA2, 'p-1012'), fallback: rankA2.data && rankA2.data.fallback }));
check('B6 商品销量回滚：sales 回到下单前、soldCount 同步回到基线（初始回落 sales）；不低 0；salesRollback 明细 before/after 正确', pA2.sales === pA0.sales && pA2.soldCount === pA0.sales && recA.stockRestoreInfo.salesRollback.rolledBack === true && recA.stockRestoreInfo.salesRollback.items[0].productId === 'p-1012' && recA.stockRestoreInfo.salesRollback.items[0].qty === 2 && recA.stockRestoreInfo.salesRollback.items[0].salesBefore === pA0.sales + 2 && recA.stockRestoreInfo.salesRollback.items[0].salesAfter === pA0.sales && recA.stockRestoreInfo.salesRollback.items[0].soldBefore === pA0.sales + 2 && recA.stockRestoreInfo.salesRollback.items[0].soldAfter === pA0.sales, JSON.stringify({ before: pA0.sales, afterSales: pA2.sales, soldCount: pA2.soldCount }));
check('B7 批次库存与商品总库存同步恢复（B3 不回归）：批次 soldQty 回 0、on-sale；商品 stock = 下单前 +2；库存回补审计仍记录 sale 批次', batchA2.soldQty === 0 && batchA2.listing === 'on-sale' && stockOf('p-1012') === stockA0 + 2 && recA.stockRestoreInfo.restored[0].productId === 'p-1012' && recA.stockRestoreInfo.restored[0].qty === 2 && recA.stockRestoreInfo.restored[0].stockBefore === stockA0 && recA.stockRestoreInfo.restored[0].stockAfter === stockA0 + 2 && recA.stockRestoreInfo.batches[0].soldBefore === 2 && recA.stockRestoreInfo.batches[0].soldAfter === 0, JSON.stringify({ stock: stockOf('p-1012'), base: stockA0, batchSold: batchA2.soldQty }));
let afterRepeatSales = pA2.sales;
let afterRepeatDeals = rawDeals().length;
let afterRepeatAudit = rawDealAudits().length;
let afterRepeatStock = stockOf('p-1012');
const repDecA = await api.decideAfterSale({ orderId: orderA.id, afterSaleId: apA.data.afterSale.id, approve: true });
const repConA = await api.confirmAfterSaleReturn({ orderId: orderA.id, afterSaleId: apA.data.afterSale.id });
const repScanA = await api.runAfterSaleSlaScan({});
const pA3 = productOf('p-1012');
check('B8 重复同意/重复确认均被状态机拒绝；重复扫描 sideEffectsSettled=0 且不二次回滚销量/事件/库存', repDecA.ok === false && repConA.ok === false && repScanA.ok && repScanA.data.sideEffectsSettled === 0 && pA3.sales === afterRepeatSales && pA3.soldCount === afterRepeatSales && rawDeals().length === afterRepeatDeals && rawDealAudits().length === afterRepeatAudit && stockOf('p-1012') === afterRepeatStock);

/* ══════════════════════════════════════════════════════════════════════ */
section('C. 整单多事件回滚、销量下限 0、rolledBack:true 标记事件不进榜');
await fresh();
await loginAs('13800138000');
const pC0 = productOf('p-1012');
await api.addToCart({ productId: 'p-1012', specId: 's-150', qty: 1 });
await api.addToCart({ productId: 'p-1012', specId: 's-300', qty: 2 });
const oC = await api.createOrder({ receiver: { ...RECEIVER } });
const orderC = storedOrder(BUYER, oC.ok ? oC.data.order.id : 'NONE');
const pC1 = productOf('p-1012');
const dealsCOrder = rawDeals().filter((e) => e.orderId === orderC.id);
check('C1 多规格整单（p-1012 × s-150 1 件 + s-300 2 件）：销量聚合 +3；生成 2 条成交事件（qty 合计 3）', oC.ok && orderC.items.length === 2 && pC1.sales === pC0.sales + 3 && dealsCOrder.length === 2 && dealsCOrder.reduce((sum, e) => sum + e.qty, 0) === 3, JSON.stringify({ before: pC0.sales, after: pC1.sales, deals: dealsCOrder.map((e) => ({ p: e.productId, q: e.qty })) }));
const apC = await api.applyAfterSale({ orderId: orderC.id, type: 'refund', reason: 'R5 整单多事件回滚测试' });
await loginAs('13700137000');
const decC = await api.decideAfterSale({ orderId: orderC.id, afterSaleId: apC.data.afterSale.id, approve: true });
const recC = storedOrder(BUYER, orderC.id).afterSales[0];
const pC2 = productOf('p-1012');
const auditC = rawDealAudits().find((a) => a.orderId === orderC.id);
check('C2 退款按整单处理：2 条成交事件全部移除（removedCount=2/removedQty=3/removedEvents 2 条）；审计 1 条；销量 -3', decC.ok && !rawDeals().some((e) => e.orderId === orderC.id) && auditC && auditC.removedCount === 2 && auditC.removedQty === 3 && auditC.removedEvents.length === 2 && auditC.removedEvents.reduce((sum, e) => sum + e.qty, 0) === 3 && pC2.sales === pC0.sales && pC2.soldCount === pC0.sales && recC.stockRestoreInfo.dealRollback.removed === 2 && recC.stockRestoreInfo.dealRollback.removedQty === 3, JSON.stringify({ audit: auditC, sales: pC2.sales }));

// 销量下限 0
await fresh();
await loginAs('13800138000');
const pD0 = productOf('p-1012');
const oD = await placeOrder(3);
const orderD = storedOrder(BUYER, oD.ok ? oD.data.order.id : 'NONE');
const pD1 = productOf('p-1012');
check('C3 下限测试前置：下单 3 件 → sales/soldCount 各 +3', oD.ok && pD1.sales === pD0.sales + 3 && pD1.soldCount === pD0.sales + 3);
// 人为把商品计数压到 1，再退款 3 件 → 不低于 0
mutateProduct('p-1012', { sales: 1, soldCount: 1 });
const apD = await api.applyAfterSale({ orderId: orderD.id, type: 'refund', reason: 'R5 下限 0 测试' });
await loginAs('13700137000');
const decD = await api.decideAfterSale({ orderId: orderD.id, afterSaleId: apD.data.afterSale.id, approve: true });
const pD2 = productOf('p-1012');
const recD = storedOrder(BUYER, orderD.id).afterSales[0];
check('C4 销量回滚 clamp 到 0：sales=0 / soldCount=0（不出现负数）；salesRollback.clamped=true；退款仍完成', decD.ok && pD2.sales === 0 && pD2.soldCount === 0 && recD.stockRestoreInfo.salesRollback.items[0].clamped === true && recD.stockRestoreInfo.salesRollback.items[0].salesBefore === 1 && recD.stockRestoreInfo.salesRollback.items[0].salesAfter === 0 && storedOrder(BUYER, orderD.id).status === 'refunded', JSON.stringify({ sales: pD2.sales, soldCount: pD2.soldCount }));

// rolledBack:true 标记事件不进榜 / 不被 getDealEvents 返回
const rankFilterBefore = await api.getRanking('deal', 'day', 50);
const metricFilterBefore = metricOfRank(rankFilterBefore, 'p-1012');
const markedDeal = { id: 'de-marked-1', productId: 'p-1012', qty: 50, unitPriceCents: 1990, orderId: 'SO-MARKED', at: Date.now(), rolledBack: true };
localStorage.setItem(DEAL_KEY, JSON.stringify([...rawDeals(), markedDeal]));
const rankFilterAfter = await api.getRanking('deal', 'day', 50);
const evFilter = await api.getDealEvents({ window: 'all' });
const rawEvWithMarked = JSON.parse(localStorage.getItem(DEAL_KEY) || '[]');
check('C5 rolledBack:true 的标记事件留在存储但不进榜：日榜 p-1012 metric 不变（不被 +50）；getDealEvents 默认不返回；includeRolledBack:true 可审计读取', rawEvWithMarked.some((e) => e.id === 'de-marked-1' && e.rolledBack === true) && metricOfRank(rankFilterAfter, 'p-1012') === metricFilterBefore && !evFilter.data.some((e) => e.id === 'de-marked-1') && (await api.getDealEvents({ window: 'all', includeRolledBack: true })).data.some((e) => e.id === 'de-marked-1'), JSON.stringify({ before: metricFilterBefore, after: metricOfRank(rankFilterAfter, 'p-1012') }));
// 跨账号同日同号订单（既有订单号按账号内序号）：新成交事件带 ownerUserId，回滚不误删其他账号同号订单事件
await fresh();
await loginAs('13800138000');
const cX = await makeRefundableOrder(1);
const cXDealsBefore = rawDeals().filter((e) => e.orderId === cX.orderId);
pushDeal({ id: 'de-foreign-owner', orderId: cX.orderId, ownerUserId: BUYER_B, productId: 'p-1001', qty: 7, unitPriceCents: 6900, at: Date.now() + 1 });
const apX = await api.applyAfterSale({ orderId: cX.orderId, type: 'refund', reason: 'R5 跨账号同号订单不误删' });
await loginAs('13700137000');
const decX = await api.decideAfterSale({ orderId: cX.orderId, afterSaleId: apX.data.afterSale.id, approve: true });
const dealsX = rawDeals();
const auditX = rawDealAudits().find((a) => a.orderId === cX.orderId);
check('C6 新成交事件带 ownerUserId=买家；同 orderId 但 ownerUserId=另一买家的成交事件在本次退款回滚中被保留（不误删）', cXDealsBefore.length === 1 && cXDealsBefore[0].ownerUserId === BUYER && decX.ok && !dealsX.some((e) => e.orderId === cX.orderId && e.ownerUserId === BUYER) && dealsX.some((e) => e.id === 'de-foreign-owner' && e.ownerUserId === BUYER_B && e.qty === 7) && auditX && auditX.ownerUserId === BUYER && auditX.removedCount === 1 && auditX.removedEvents.length === 1 && auditX.removedEvents[0].productId === 'p-1012' && productOf('p-1012').sales === cX.salesBefore, JSON.stringify({ before: cXDealsBefore.length, foreignKept: dealsX.some((e) => e.id === 'de-foreign-owner'), audit: auditX ? auditX.removedCount : null }));

/* ══════════════════════════════════════════════════════════════════════ */
section('D. 其他退款路径：SLA 自动 / 自动退货确认 / 手动确认 / 旧订单 / 旧 v2 记录修复');
// D1 SLA 自动同意仅退款
await fresh();
await loginAs('13800138000');
const d1 = await makeRefundableOrder(1);
const apD1 = await api.applyAfterSale({ orderId: d1.orderId, type: 'refund', reason: 'R5 SLA 自动退款回滚' });
const tD1 = Date.now();
mutateStoredOrder(BUYER, d1.orderId, (o) => { o.afterSales[0].requestedAt = tD1 - 25 * HOUR; o.paidAt = tD1 - 25 * HOUR - HOUR; o.createdAt = o.paidAt; return o; });
const scanD1 = await api.runAfterSaleSlaScan({ now: tD1 });
const orderD1 = storedOrder(BUYER, d1.orderId);
const recD1 = orderD1.afterSales[0];
const pD1After = productOf('p-1012');
check('D1 SLA pending>24h 自动同意退款：退款完成并自动回滚成交事件 + 销量（sales 回基线、soldCount 回基线、无本单交易事件）', scanD1.ok && scanD1.data.autoApprovedRefund === 1 && orderD1.status === 'refunded' && recD1.decidedBy === 'system' && recD1.dealEventsRolledBack === true && recD1.salesRolledBack === true && pD1After.sales === d1.salesBefore && pD1After.soldCount === d1.salesBefore && !rawDeals().some((e) => e.orderId === d1.orderId) && rawDealAudits().some((a) => a.orderId === d1.orderId && a.removedQty === 1), JSON.stringify({ status: orderD1.status, sales: pD1After.sales, base: d1.salesBefore }));
const scanD1b = await api.runAfterSaleSlaScan({ now: tD1 + 10 * HOUR });
check('D2 重复 SLA 扫描不二次回滚：sideEffectsSettled=0、销量/事件/审计数不变、批次 soldQty 不回退到负', scanD1b.ok && scanD1b.data.sideEffectsSettled === 0 && productOf('p-1012').sales === d1.salesBefore && rawDealAudits().filter((a) => a.orderId === d1.orderId).length === 1 && rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-p-1012-s-150').soldQty === 0 && apD1.ok);

// D3 退货退款：pending 超时自动同意（不退款/不回滚）→ returning 超时自动确认退款（回滚一次）
await fresh();
await loginAs('13800138000');
const d3 = await makeRefundableOrder(1);
mutateStoredOrder(BUYER, d3.orderId, (o) => { o.status = 'shipped'; o.statusLabel = '配送中'; o.shippedAt = Date.now(); o.fulfillment.status = 'shipped'; return o; });
const apD3 = await api.applyAfterSale({ orderId: d3.orderId, type: 'return-refund', reason: 'R5 退货退款自动确认回滚' });
const tD3 = Date.now();
mutateStoredOrder(BUYER, d3.orderId, (o) => { o.afterSales[0].requestedAt = tD3 - 25 * HOUR; o.paidAt = tD3 - 30 * HOUR; o.createdAt = o.paidAt; return o; });
const scanD3a = await api.runAfterSaleSlaScan({ now: tD3 });
let orderD3 = storedOrder(BUYER, d3.orderId);
check('D3 退货退款 pending 超 24h：自动同意转待寄回（approved，不退款）→ 此时不回滚销量/成交事件（sales 仍 +1、event 仍在、stockRestored=false）', apD3.ok && apD3.data.afterSale.type === 'return-refund' && scanD3a.ok && scanD3a.data.autoApprovedReturn === 1 && orderD3.status === 'shipped' && orderD3.afterSales[0].status === 'approved' && orderD3.afterSales[0].decidedBy === 'system' && orderD3.afterSales[0].stockRestored !== true && productOf('p-1012').sales === d3.salesBefore + 1 && rawDeals().some((e) => e.orderId === d3.orderId) && !rawDealAudits().some((a) => a.orderId === d3.orderId), JSON.stringify({ status: orderD3.status, as: orderD3.afterSales[0].status, sales: productOf('p-1012').sales }));
mutateStoredOrder(BUYER, d3.orderId, (o) => { const r = o.afterSales[0]; r.status = 'returning'; r.returnCarrier = '中通快递'; r.returnTrackingNo = 'ZTR5D3'; r.returnedAt = tD3 - 49 * HOUR; return o; });
const scanD3b = await api.runAfterSaleSlaScan({ now: tD3 });
orderD3 = storedOrder(BUYER, d3.orderId);
check('D4 买家寄回后超 48h：自动确认并退款 → 成交事件移除 + 销量回基线 + 审计 1 条 + 标记齐备', scanD3b.ok && scanD3b.data.autoRefundedReturn === 1 && orderD3.status === 'refunded' && orderD3.afterSales[0].status === 'refunded' && orderD3.afterSales[0].decidedBy === 'system' && orderD3.afterSales[0].dealEventsRolledBack === true && orderD3.afterSales[0].salesRolledBack === true && productOf('p-1012').sales === d3.salesBefore && productOf('p-1012').soldCount === d3.salesBefore && !rawDeals().some((e) => e.orderId === d3.orderId) && rawDealAudits().filter((a) => a.orderId === d3.orderId && a.removedQty === 1).length === 1, JSON.stringify({ status: orderD3.status, sales: productOf('p-1012').sales }));
const scanD3c = await api.runAfterSaleSlaScan({ now: tD3 + 5 * HOUR });
check('D5 再次扫描不二次退款/不二次回滚（仍 refunded、销售额/审计 1 条不变、sideEffectsSettled=0）', scanD3c.ok && scanD3c.data.autoRefundedReturn === 0 && scanD3c.data.sideEffectsSettled === 0 && storedOrder(BUYER, d3.orderId).status === 'refunded' && rawDealAudits().filter((a) => a.orderId === d3.orderId).length === 1 && productOf('p-1012').sales === d3.salesBefore);

// D6 手动确认收货退款（returning → 工厂 confirm）
await fresh();
await loginAs('13800138000');
const d6 = await makeRefundableOrder(1);
mutateStoredOrder(BUYER, d6.orderId, (o) => { o.status = 'shipped'; o.statusLabel = '配送中'; o.shippedAt = Date.now(); o.fulfillment.status = 'shipped'; return o; });
const apD6 = await api.applyAfterSale({ orderId: d6.orderId, type: 'return-refund', reason: 'R5 手动确认退货退款' });
await loginAs('13700137000');
// 先由工厂同意退货，再由买家寄回
const decD6 = await api.decideAfterSale({ orderId: d6.orderId, afterSaleId: apD6.data.afterSale.id, approve: true });
await loginAs('13800138000');
const retD6 = await api.submitAfterSaleReturn({ orderId: d6.orderId, afterSaleId: apD6.data.afterSale.id, carrier: '中通快递', trackingNo: 'ZTR5D6' });
await loginAs('13700137000');
const confD6 = await api.confirmAfterSaleReturn({ orderId: d6.orderId, afterSaleId: apD6.data.afterSale.id });
const orderD6 = storedOrder(BUYER, d6.orderId);
const pD6 = productOf('p-1012');
check('D6 退货退款手动确认（同意→寄回→确认收货退款）：成交事件移除 + 销量回滚 + 审计；restock 返回标记 true', decD6.ok && retD6.ok && confD6.ok && orderD6.status === 'refunded' && orderD6.afterSales[0].dealEventsRolledBack === true && orderD6.afterSales[0].salesRolledBack === true && confD6.data.restock.dealEventsRolledBack === true && confD6.data.restock.salesRolledBack === true && pD6.sales === d6.salesBefore && pD6.soldCount === d6.salesBefore && !rawDeals().some((e) => e.orderId === d6.orderId) && rawDealAudits().some((a) => a.orderId === d6.orderId && a.removedQty === 1), JSON.stringify({ dec: decD6.ok, ret: retD6.ok, conf: confD6.ok, status: orderD6.status }));
const confD6b = await api.confirmAfterSaleReturn({ orderId: d6.orderId, afterSaleId: apD6.data.afterSale.id });
check('D7 重复手动确认被拒（AFTER_SALE_STATE_INVALID），销量/审计不再变化', confD6b.ok === false && productOf('p-1012').sales === d6.salesBefore && rawDealAudits().filter((a) => a.orderId === d6.orderId).length === 1);

// D8 旧订单（创建时未计入销量）：退款不误扣 sales，但成交事件照常回滚
await fresh();
const pLegacyBefore = productOf('p-1012');
injectOrder(makeOrder('SO-R5-LEGACY', { afterSales: [pendingRecord('AS-R5-LEGACY')] }));
pushDeal({ id: 'de-r5-legacy', orderId: 'SO-R5-LEGACY', productId: 'p-1012', qty: 1, unitPriceCents: 1990, at: Date.now() });
await loginAs('13700137000');
const decLegacy = await api.decideAfterSale({ orderId: 'SO-R5-LEGACY', afterSaleId: 'AS-R5-LEGACY', approve: true });
const recLegacy = storedOrder(BUYER, 'SO-R5-LEGACY').afterSales[0];
const pLegacyAfter = productOf('p-1012');
check('D8 旧订单（无 salesCounted）退款：不无依据扣减商品销量（sales/soldCount 不变）；salesRolledBack=true 且 skipped 原因=order-not-sales-counted；成交事件仍被移除并审计', decLegacy.ok && pLegacyAfter.sales === pLegacyBefore.sales && (pLegacyAfter.soldCount ?? pLegacyBefore.sales) === (pLegacyBefore.soldCount ?? pLegacyBefore.sales) && recLegacy.salesRolledBack === true && recLegacy.stockRestoreInfo.salesRollback.skipped === true && recLegacy.stockRestoreInfo.salesRollback.reason === 'order-not-sales-counted' && recLegacy.dealEventsRolledBack === true && !rawDeals().some((e) => e.orderId === 'SO-R5-LEGACY') && rawDealAudits().some((a) => a.orderId === 'SO-R5-LEGACY' && a.removedQty === 1), JSON.stringify({ sales: pLegacyAfter.sales, base: pLegacyBefore.sales }));

// D9 旧 v2 已退款记录（stockRestored=true、stockRestoreInfo.dealEventsRolledBack=false、缺 R5 标记）→ 扫描补做副作用且不二次回补库存
await fresh();
await loginAs('13800138000');
const d9 = await makeRefundableOrder(1);
const stockBeforeD9 = productOf('p-1012').stock;
const seedBatchBaseSold = rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-p-1012-s-150').soldQty;
// 真实退款一次拿到当时 v2 风格的状态，再回退成「v2 已完成但无 R5 标记」的旧记录
const apD9 = await api.applyAfterSale({ orderId: d9.orderId, type: 'refund', reason: 'R5 旧 v2 记录修复测试' });
const legacySim = mutateStoredOrder(BUYER, d9.orderId, (o) => {
  const now = Date.now();
  o.status = 'refunded'; o.statusLabel = '已退款'; o.refundedAt = now;
  o.afterSales[0] = {
    ...o.afterSales[0], status: 'refunded', decidedAt: now, decidedBy: 'merchant', receivedAt: now, refundedAt: now,
    stockRestored: true, stockRestoredAt: now,
    stockRestoreInfo: { at: now, restored: [{ productId: 'p-1012', qty: 1, stockBefore: stockBeforeD9, stockAfter: stockBeforeD9 + 1 }], skipped: [], batches: [{ source: 'sale', batchId: 'SB-p-1012-s-150', qty: 1, approximated: false }], skippedBatches: [], approximated: false, dealEventsRolledBack: false },
  };
  delete o.afterSales[0].dealEventsRolledBack;
  delete o.afterSales[0].salesRolledBack;
  delete o.afterSales[0].restoreApprox;
  delete o.afterSales[0].stockRestoreNeedsManual;
  return o;
});
// 模拟 v2 的库存副作用已完成：商品 stock +1、批次 soldQty -1；但成交事件与销量尚未回滚
mutateProduct('p-1012', { stock: stockBeforeD9 + 1 });
writeBatches(SALE_KEY, rawBatches(SALE_KEY).map((b) => (b.batchId === 'SB-p-1012-s-150' ? { ...b, soldQty: seedBatchBaseSold - 1 } : b)));
const salesBeforeReconcile = productOf('p-1012').sales;
const stockBeforeReconcile = productOf('p-1012').stock;
const batchSoldBeforeReconcile = rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-p-1012-s-150').soldQty;
check('D9 前置：旧 v2 记录 stockRestored=true 但 R5 标记缺失（info.dealEventsRolledBack=false）；此时 event 仍在、销量仍为下单后值', legacySim.afterSales[0].stockRestored === true && legacySim.afterSales[0].stockRestoreInfo.dealEventsRolledBack === false && !('salesRolledBack' in legacySim.afterSales[0]) && rawDeals().some((e) => e.orderId === d9.orderId) && salesBeforeReconcile === d9.salesBefore + 1 && apD9.ok);
const scanD9 = await api.runAfterSaleSlaScan({ now: Date.now() });
const recD9 = storedOrder(BUYER, d9.orderId).afterSales[0];
check('D10 扫描幂等补做：sideEffectsSettled=1；成交事件移除+审计、sales 回基线；商品 stock 与批次 soldQty 保持原值（绝不二次回补库存）；记录标记 true', scanD9.ok && scanD9.data.sideEffectsSettled === 1 && scanD9.data.changes.some((c) => c.orderId === d9.orderId && c.action === 'legacy-side-effects-settled') && !rawDeals().some((e) => e.orderId === d9.orderId) && rawDealAudits().some((a) => a.orderId === d9.orderId && a.removedQty === 1) && productOf('p-1012').sales === d9.salesBefore && productOf('p-1012').soldCount === d9.salesBefore && productOf('p-1012').stock === stockBeforeReconcile && rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-p-1012-s-150').soldQty === batchSoldBeforeReconcile && recD9.stockRestored === true && recD9.dealEventsRolledBack === true && recD9.salesRolledBack === true && recD9.stockRestoreInfo.dealEventsRolledBack === true && recD9.stockRestoreInfo.salesRolledBack === true && recD9.stockRestoreInfo.batches.length === 1, JSON.stringify({ settled: scanD9.data.sideEffectsSettled, sales: productOf('p-1012').sales, base: d9.salesBefore, stock: productOf('p-1012').stock, batch: rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-p-1012-s-150').soldQty }));
const scanD9b = await api.runAfterSaleSlaScan({ now: Date.now() + 1000 });
// 旧字段 guard：人为追加一条本单 event，flags 已为 true → 不应被再次移除
pushDeal({ id: 'de-r5-guard', orderId: d9.orderId, productId: 'p-1012', qty: 1, unitPriceCents: 1990, at: Date.now() });
const scanD9c = await api.runAfterSaleSlaScan({ now: Date.now() + 2000 });
check('D11 二次扫描不重复：sideEffectsSettled=0、销量/库存/审计不变；已置 guard=true 的记录即便出现同 orderId 新事件也不重复回滚（防二次扣）', scanD9b.ok && scanD9b.data.sideEffectsSettled === 0 && scanD9c.ok && scanD9c.data.sideEffectsSettled === 0 && productOf('p-1012').sales === d9.salesBefore && rawDealAudits().filter((a) => a.orderId === d9.orderId).length === 1 && rawDeals().some((e) => e.id === 'de-r5-guard') && productOf('p-1012').stock === stockBeforeReconcile && rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-p-1012-s-150').soldQty === batchSoldBeforeReconcile);
localStorage.setItem(DEAL_KEY, JSON.stringify(rawDeals().filter((e) => e.id !== 'de-r5-guard')));
const normFlags = core.normalizeAfterSale({ id: 'AS-N', dealEventsRolledBack: true, salesRolledBack: true, restoreApprox: true, stockRestoreNeedsManual: true, stockRestored: true });
check('D12 旧字段兼容归一：normalizeAfterSale 保留 dealEventsRolledBack / salesRolledBack / restoreApprox / stockRestoreNeedsManual', normFlags.dealEventsRolledBack === true && normFlags.salesRolledBack === true && normFlags.restoreApprox === true && normFlags.stockRestoreNeedsManual === true && core.normalizeAfterSale({ id: 'AS-OLD' }).dealEventsRolledBack === false && core.normalizeAfterSale({ id: 'AS-OLD' }).salesRolledBack === false);

/* ══════════════════════════════════════════════════════════════════════ */
section('E. 旧多批库存回补（R5(4)）：精确 / 旧批近似 / 同规格 FIFO 兜底 / 需人工核对');
async function approveInjected(order) {
  injectOrder(order);
  await loginAs('13700137000');
  return api.decideAfterSale({ orderId: order.id, afterSaleId: order.afterSales[0].id, approve: true });
}
const templateBatch = () => rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-p-1012-s-150');
const mkBatch = (batchId, soldQty, completedAt, sellableQty = 5) => ({ ...templateBatch(), batchId, lotNo: batchId + '-LOT', soldQty, sellableQty, qty: sellableQty, goodQty: sellableQty, restockedQty: sellableQty, completedAt, createdAt: completedAt, listing: 'on-sale' });

// E1 精确（新订单有 batchAllocations）——已在 B2 验证标记；这里用旧单批精确（batchIds 单批）
await fresh();
writeBatches(SALE_KEY, [mkBatch('SB-R5-SINGLE', 3, Date.parse('2026-03-01T00:00:00Z'), 3), ...rawBatches(SALE_KEY).filter((b) => b.batchId !== 'SB-p-1012-s-150')]);
const pE1Before = stockOf('p-1012');
const decE1 = await approveInjected(makeOrder('SO-R5-E1', { items: [itemOf({ qty: 2, batchIds: ['SB-R5-SINGLE'] })], itemsCount: 2, totalCents: 3980, afterSales: [pendingRecord('AS-R5-E1')] }));
const recE1 = storedOrder(BUYER, 'SO-R5-E1').afterSales[0];
const bE1 = rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-R5-SINGLE');
check('E1 旧订单单批（无 allocations、batchIds 一个）：精确回补 soldQty 3→1、商品 stock +2；restoreApprox=false、stockRestoreNeedsManual=false、batchRestoreStatus=exact、basis=legacy-single-batch', decE1.ok && bE1.soldQty === 1 && stockOf('p-1012') === pE1Before + 2 && recE1.restoreApprox === false && recE1.stockRestoreNeedsManual === false && recE1.stockRestoreInfo.restoreApprox === false && recE1.stockRestoreInfo.batchRestoreStatus === 'exact' && recE1.stockRestoreInfo.batches.length === 1 && recE1.stockRestoreInfo.batches[0].qty === 2 && recE1.stockRestoreInfo.batches[0].approximated === false && recE1.stockRestoreInfo.batches[0].basis === 'legacy-single-batch' && recE1.stockRestoreInfo.manualReasons.length === 0, JSON.stringify({ sold: bE1.soldQty, info: recE1.stockRestoreInfo && { approx: recE1.stockRestoreInfo.restoreApprox, manual: recE1.stockRestoreInfo.stockRestoreNeedsManual, status: recE1.stockRestoreInfo.batchRestoreStatus } }));

// E2 旧多批（两批 sold 足够）→ 近似回补标记 restoreApprox:true
await fresh();
const tplE2 = templateBatch();
writeBatches(SALE_KEY, [mkBatch('SB-R5-FB-A', 1, Date.parse('2026-01-01T00:00:00Z')), mkBatch('SB-R5-FB-B', 3, Date.parse('2026-02-01T00:00:00Z')), ...rawBatches(SALE_KEY).filter((b) => b.batchId !== 'SB-p-1012-s-150')]);
const decE2 = await approveInjected(makeOrder('SO-R5-E2', { items: [itemOf({ qty: 3, batchIds: ['SB-R5-FB-A', 'SB-R5-FB-B'] })], itemsCount: 3, totalCents: 5970, afterSales: [pendingRecord('AS-R5-E2')] }));
const recE2 = storedOrder(BUYER, 'SO-R5-E2').afterSales[0];
const infoE2 = recE2.stockRestoreInfo;
const bE2A = rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-R5-FB-A');
const bE2B = rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-R5-FB-B');
check('E2 旧多批（batchIds A/B，当前 sold 1/3，退 3 件）：按 FIFO 近似回补 A:1、B:2（soldAfter 0/1）；两批标注 approximated/restoreApprox/basis=legacy-batchIds-fifo-approx', decE2.ok && bE2A.soldQty === 0 && bE2B.soldQty === 1 && infoE2.batches.length === 2 && infoE2.batches[0].batchId === 'SB-R5-FB-A' && infoE2.batches[0].qty === 1 && infoE2.batches[1].batchId === 'SB-R5-FB-B' && infoE2.batches[1].qty === 2 && infoE2.batches.every((b) => b.approximated === true && b.restoreApprox === true && b.basis === 'legacy-batchIds-fifo-approx'), JSON.stringify(infoE2.batches.map((b) => ({ id: b.batchId, q: b.qty, a: b.approximated, basis: b.basis }))));
check('E3 近似标记与审计：记录 restoreApprox=true、info.restoreApprox=true、info.approximated=true、batchRestoreStatus=approx；无人工项（stockRestoreNeedsManual=false、manualReasons=[]）', recE2.restoreApprox === true && infoE2.restoreApprox === true && infoE2.approximated === true && recE2.stockRestoreNeedsManual === false && infoE2.stockRestoreNeedsManual === false && infoE2.batchRestoreStatus === 'approx' && Array.isArray(infoE2.manualReasons) && infoE2.manualReasons.length === 0 && recE2.dealEventsRolledBack === true && recE2.salesRolledBack === true);

// E4 旧多批：一个 batchId 已不存在 → 同规格可用批次 FIFO 兜底，同时标人工核对
await fresh();
writeBatches(SALE_KEY, [mkBatch('SB-R5-X', 2, Date.parse('2026-01-05T00:00:00Z')), mkBatch('SB-R5-Y', 2, Date.parse('2026-02-05T00:00:00Z')), ...rawBatches(SALE_KEY).filter((b) => b.batchId !== 'SB-p-1012-s-150')]);
const decE4 = await approveInjected(makeOrder('SO-R5-E4', { items: [itemOf({ qty: 3, batchIds: ['SB-R5-UNKNOWN', 'SB-R5-Y'] })], itemsCount: 3, totalCents: 5970, afterSales: [pendingRecord('AS-R5-E4')] }));
const recE4 = storedOrder(BUYER, 'SO-R5-E4').afterSales[0];
const infoE4 = recE4.stockRestoreInfo;
const bE4X = rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-R5-X');
const bE4Y = rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-R5-Y');
const e4Fallback = infoE4.batches.find((b) => b.batchId === 'SB-R5-X');
const e4Direct = infoE4.batches.find((b) => b.batchId === 'SB-R5-Y');
check('E4 旧多批含未知批次：先按 batchIds 回补 Y:2，再用同商品同规格可用批次按 FIFO 兜底 X:1（X sold 2→1、Y 1→? 2→0）', decE4.ok && e4Direct && e4Direct.qty === 2 && e4Direct.basis === 'legacy-batchIds-fifo-approx' && e4Fallback && e4Fallback.qty === 1 && e4Fallback.basis === 'legacy-spec-fifo-fallback-approx' && e4Fallback.approximated === true && bE4X.soldQty === 1 && bE4Y.soldQty === 0, JSON.stringify(infoE4.batches.map((b) => ({ id: b.batchId, q: b.qty, basis: b.basis }))));
check('E5 含未知旧批：restoreApprox=true 且 stockRestoreNeedsManual=true（不静默）；manualReasons 含 legacy-batch-not-found:SB-R5-UNKNOWN；batchRestoreStatus=manual；总回补量仍为 3（无 shortfall 原因）', recE4.restoreApprox === true && recE4.stockRestoreNeedsManual === true && infoE4.restoreApprox === true && infoE4.stockRestoreNeedsManual === true && infoE4.batchRestoreStatus === 'manual' && infoE4.manualReasons.some((r) => r === 'legacy-batch-not-found:SB-R5-UNKNOWN') && !infoE4.manualReasons.some((r) => r.startsWith('batch-restore-shortfall')) && infoE4.batches.reduce((sum, b) => sum + b.qty, 0) === 3, JSON.stringify(infoE4.manualReasons));

// E6 旧多批无法匹配（无任何同规格可用批次）→ stockRestoreNeedsManual=true，不静默错；不擅自动其它规格批次
await fresh();
const decE6 = await approveInjected(makeOrder('SO-R5-E6', { items: [itemOf({ qty: 3, batchIds: ['SB-R5-GONE-1', 'SB-R5-GONE-2'] })], itemsCount: 3, totalCents: 5970, afterSales: [pendingRecord('AS-R5-E6')] }));
const recE6 = storedOrder(BUYER, 'SO-R5-E6').afterSales[0];
const infoE6 = recE6.stockRestoreInfo;
const totalSoldP1012 = rawBatches(SALE_KEY).filter((b) => b.productId === 'p-1012').reduce((sum, b) => sum + Number(b.soldQty || 0), 0);
check('E6 旧多批无法匹配任何可用批次：不擅动其它规格/其它批次（p-1012 全部批次 soldQty 仍 0）；stockRestoreNeedsManual=true、restoreApprox=true、batchRestoreStatus=manual、人工原因含 legacy-batch-qty-unmatched + legacy-batch-not-found；商品总库存仍 +3', decE6.ok && recE6.restoreApprox === true && recE6.stockRestoreNeedsManual === true && infoE6.restoreApprox === true && infoE6.stockRestoreNeedsManual === true && infoE6.batchRestoreStatus === 'manual' && infoE6.batches.length === 0 && infoE6.manualReasons.some((r) => r.startsWith('legacy-batch-qty-unmatched:p-1012:s-150')) && infoE6.manualReasons.includes('legacy-batch-not-found:SB-R5-GONE-1') && infoE6.manualReasons.includes('legacy-batch-not-found:SB-R5-GONE-2') && totalSoldP1012 === 0 && stockOf('p-1012') === 603, JSON.stringify({ reasons: infoE6.manualReasons, sold: totalSoldP1012, stock: stockOf('p-1012'), batches: infoE6.batches.length }));

// E7 新订单 allocations 缺失批次 + 数量不一致 → 人工核对（restoreApprox=false）
await fresh();
const decE7 = await approveInjected(makeOrder('SO-R5-E7', { items: [itemOf({ qty: 3, batchAllocations: [{ batchId: 'SB-R5-MISSING', qty: 1 }] })], itemsCount: 3, totalCents: 5970, afterSales: [pendingRecord('AS-R5-E7')] }));
const recE7 = storedOrder(BUYER, 'SO-R5-E7').afterSales[0];
const infoE7 = recE7.stockRestoreInfo;
check('E7 新订单 batchAllocations 指向不存在批次且合计≠数量：restoreApprox=false、stockRestoreNeedsManual=true、batchRestoreStatus=manual；manualReasons 含 allocation-batch-not-found 与 allocation-qty-mismatch；不擅动批次、商品总库存 +3', decE7.ok && recE7.restoreApprox === false && recE7.stockRestoreNeedsManual === true && infoE7.restoreApprox === false && infoE7.batchRestoreStatus === 'manual' && infoE7.batches.length === 0 && infoE7.manualReasons.includes('allocation-batch-not-found:SB-R5-MISSING') && infoE7.manualReasons.some((r) => r.startsWith('allocation-qty-mismatch:p-1012:expected=3:allocated=1')) && stockOf('p-1012') === 603 && rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-p-1012-s-150').soldQty === 0, JSON.stringify(infoE7.manualReasons));

// E8 无任何批次引用的老订单，但同规格当前有批次记录 → 不能可靠归因 → stockRestoreNeedsManual=true，不去猜批次
await fresh();
const decE8 = await approveInjected(makeOrder('SO-R5-E8', { items: [itemOf({ qty: 1 })], itemsCount: 1, totalCents: 1990, afterSales: [pendingRecord('AS-R5-E8')] }));
const recE8 = storedOrder(BUYER, 'SO-R5-E8').afterSales[0];
const infoE8 = recE8.stockRestoreInfo;
check('E8 老订单无 batchIds 且当前存在同规格批次：restoreApprox=false、stockRestoreNeedsManual=true、batchRestoreStatus=manual、manualReasons 含 missing-batch-reference-with-active-batches:p-1012:s-150；商品 stock +1、批次 soldQty 不动', decE8.ok && recE8.restoreApprox === false && recE8.stockRestoreNeedsManual === true && infoE8.stockRestoreNeedsManual === true && infoE8.batchRestoreStatus === 'manual' && infoE8.batches.length === 0 && infoE8.manualReasons.includes('missing-batch-reference-with-active-batches:p-1012:s-150') && stockOf('p-1012') === 601 && rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-p-1012-s-150').soldQty === 0);
// E9 无批次引用且该规格无任何批次记录（不可归因/不适用批次）→ 不标人工、不标近似
const decE9 = await approveInjected(makeOrder('SO-R5-E9', { items: [itemOf({ specId: 's-999', qty: 1 })], itemsCount: 1, totalCents: 1990, afterSales: [pendingRecord('AS-R5-E9')] }));
const recE9 = storedOrder(BUYER, 'SO-R5-E9').afterSales[0];
check('E9 老订单无批次引用且该规格无批次记录：restoreApprox=false、stockRestoreNeedsManual=false、batchRestoreStatus=not-applicable-legacy；商品总库存 +1（按商品聚合）', decE9.ok && recE9.restoreApprox === false && recE9.stockRestoreNeedsManual === false && recE9.stockRestoreInfo.batchRestoreStatus === 'not-applicable-legacy' && recE9.stockRestoreInfo.manualReasons.length === 0 && stockOf('p-1012') === 602, JSON.stringify({ status: recE9.stockRestoreInfo.batchRestoreStatus, reasons: recE9.stockRestoreInfo.manualReasons }));

/* ══════════════════════════════════════════════════════════════════════ */
section('F. SLA watcher：立即/定时 tick（now 注入）自动同意退款与扣分、幂等、防重复、visibility/pageshow、stop、异常不崩、真实短间隔、main 接线');
await fresh();
await loginAs('13800138000');
const FIXED = Date.now() + 5000;
const f1 = await makeRefundableOrder(1);
const apF1 = await api.applyAfterSale({ orderId: f1.orderId, type: 'refund', reason: 'R5 watcher 定时自动退款' });
mutateStoredOrder(BUYER, f1.orderId, (o) => { o.afterSales[0].requestedAt = FIXED - 25 * HOUR; o.paidAt = FIXED - 26 * HOUR; o.createdAt = o.paidAt; return o; });
// 另两位不同买家（测试注入的辅助 pending 单）在「初始扫描之后」注入，只会在下一次定时 tick 被自动处理 → 3 位不同用户扣分
const otherBuyers = [
  { uid: 'u-15200000021', orderId: 'SO-R5-W-B', asId: 'AS-R5-W-B' },
  { uid: 'u-15200000022', orderId: 'SO-R5-W-C', asId: 'AS-R5-W-C' },
];
const makeFakeTimers = () => ({
  nextId: 1, intervals: new Map(), cleared: [],
  setInterval(fn, ms) { const id = this.nextId++; this.intervals.set(id, { fn, ms }); return id; },
  clearInterval(id) { this.cleared.push(id); this.intervals.delete(id); },
});
const makeFakeDoc = () => ({
  visibilityState: 'hidden', listeners: new Map(),
  addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(fn); },
  removeEventListener(type, fn) { if (this.listeners.has(type)) this.listeners.get(type).delete(fn); },
  fire(type) { for (const fn of [...(this.listeners.get(type) || [])]) fn({ type }); },
  count(type) { return (this.listeners.get(type) || new Set()).size; },
});
const makeFakeWin = () => ({
  listeners: new Map(),
  addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(fn); },
  removeEventListener(type, fn) { if (this.listeners.has(type)) this.listeners.get(type).delete(fn); },
  fire(type) { for (const fn of [...(this.listeners.get(type) || [])]) fn({ type }); },
  count(type) { return (this.listeners.get(type) || new Set()).size; },
});
const t1 = makeFakeTimers();
const doc1 = makeFakeDoc();
const win1 = makeFakeWin();
watcher.stopSlaWatch();
const h1 = watcher.startSlaWatch({ intervalMs: 50, now: () => FIXED, timers: t1, document: doc1, window: win1 });
check('F1 startSlaWatch：注册 1 个 setInterval（intervalMs=50）、visibilitychange 与 pageshow/online 监听各 1；句柄 isRunning=true、getSlaWatch 返回同句柄', h1.intervalMs === 50 && t1.intervals.size === 1 && t1.intervals.get(h1.timerId).ms === 50 && doc1.count('visibilitychange') === 1 && win1.count('pageshow') === 1 && win1.count('online') === 1 && h1.isRunning() === true && watcher.getSlaWatch() === h1);
await h1.whenIdle();
const recF1 = storedOrder(BUYER, f1.orderId).afterSales[0];
check('F2 启动立即扫描（initial）：真实 mock-api 自动同意退款——订单 refunded/系统决定/库存已回补/成交事件与销量已回滚；runs=1、lastTrigger=initial、errors=0', h1.runs === 1 && h1.lastTrigger === 'initial' && h1.errors === 0 && h1.lastResult && h1.lastResult.ok && h1.lastResult.data.autoApprovedRefund === 1 && storedOrder(BUYER, f1.orderId).status === 'refunded' && recF1.decidedBy === 'system' && recF1.stockRestored === true && recF1.dealEventsRolledBack === true && recF1.salesRolledBack === true && productOf('p-1012').sales === f1.salesBefore && !rawDeals().some((e) => e.orderId === f1.orderId), JSON.stringify({ runs: h1.runs, trigger: h1.lastTrigger, sales: productOf('p-1012').sales, base: f1.salesBefore }));
const repF2 = rawReputation();
check('F3 立即扫描只处理已到期单 A：当前服务分仍 100、不同买家 1、无提醒（随后才注入 B/C 两张到期 pending 单）', storedOrder(BUYER, f1.orderId).status === 'refunded' && repF2.serviceScore === 100 && (repF2.adverseBuyers || []).length === 1 && repF2.warnings.length === 0, JSON.stringify({ score: repF2.serviceScore, buyers: (repF2.adverseBuyers || []).length }));
for (const b of otherBuyers) {
  injectOrder(makeOrder(b.orderId, { userId: b.uid, paidAt: FIXED - 1800000, createdAt: FIXED - 1800000, statusLabel: '待发货', afterSales: [pendingRecord(b.asId, { requestedAt: FIXED - 25 * HOUR })] }), b.uid);
}
check('F3b 注入后 B/C 仍为 pending（尚未有任何扫描触发；只能等 interval 回调）', storedOrder(otherBuyers[0].uid, 'SO-R5-W-B').afterSales[0].status === 'pending' && storedOrder(otherBuyers[1].uid, 'SO-R5-W-C').afterSales[0].status === 'pending' && h1.runs === 1);
// 手动触发定时回调（模拟 interval 到点）
t1.intervals.get(h1.timerId).fn();
await h1.whenIdle();
const repF4 = rawReputation();
check('F4 定时回调（interval tick）确实触发扫描：runs=2、lastTrigger=interval；B/C 两位买家被自动同意退款（autoApprovedRefund=2）；3 位不同用户 → 服务分 90、产生 1 条扣分与 1 条提醒', h1.runs === 2 && h1.lastTrigger === 'interval' && h1.lastResult.data.autoApprovedRefund === 2 && storedOrder(otherBuyers[0].uid, 'SO-R5-W-B').status === 'refunded' && storedOrder(otherBuyers[1].uid, 'SO-R5-W-C').status === 'refunded' && repF4.serviceScore === 90 && (repF4.adverseBuyers || []).length === 3 && repF4.deductions.length === 1 && repF4.warnings.length === 1 && repF4.warnings.filter((w) => w.acknowledged === false).length === 1, JSON.stringify({ runs: h1.runs, trigger: h1.lastTrigger, score: repF4.serviceScore, buyers: (repF4.adverseBuyers || []).length, warnings: repF4.warnings.length }));
const salesF4 = productOf('p-1012').sales;
const auditsF4 = rawDealAudits().length;
const stockF4 = stockOf('p-1012');
t1.intervals.get(h1.timerId).fn();
await h1.whenIdle();
check('F5 再次定时 tick 幂等：runs=3、autoApprovedRefund=0、sideEffectsSettled=0；销量/成交审计/库存/服务分不变', h1.runs === 3 && h1.lastTrigger === 'interval' && h1.lastResult.data.autoApprovedRefund === 0 && h1.lastResult.data.sideEffectsSettled === 0 && productOf('p-1012').sales === salesF4 && rawDealAudits().length === auditsF4 && stockOf('p-1012') === stockF4 && rawReputation().serviceScore === 90);
// 防重复注册
const h1b = watcher.startSlaWatch({ intervalMs: 9999, now: () => FIXED, timers: t1, document: doc1, window: win1 });
check('F6 防重复注册：运行中再次 startSlaWatch 返回同一句柄，不新增定时器/监听器；传入新 intervalMs 被忽略', h1b === h1 && t1.intervals.size === 1 && t1.intervals.get(h1.timerId).ms === 50 && doc1.count('visibilitychange') === 1 && win1.count('pageshow') === 1);
// visibilitychange：hidden 不扫；visible 才扫
injectOrder(makeOrder('SO-R5-W-D', { userId: 'u-15200000023', paidAt: FIXED - 1800000, createdAt: FIXED - 1800000, afterSales: [pendingRecord('AS-R5-W-D', { requestedAt: FIXED - 25 * HOUR })] }), 'u-15200000023');
doc1.visibilityState = 'hidden';
doc1.fire('visibilitychange');
await sleep(15);
const hiddenPending = storedOrder('u-15200000023', 'SO-R5-W-D').afterSales[0].status === 'pending';
const runsHidden = h1.runs;
doc1.visibilityState = 'visible';
doc1.fire('visibilitychange');
await sleep(20);
await h1.whenIdle();
check('F7 visibilitychange：hidden 时不扫描（D 仍 pending、runs 不变）；变为 visible 时补扫（runs=4、lastTrigger=visibility、D 自动退款）', hiddenPending && runsHidden === 3 && h1.runs === 4 && h1.lastTrigger === 'visibility' && storedOrder('u-15200000023', 'SO-R5-W-D').status === 'refunded', JSON.stringify({ hiddenPending, runsHidden, runs: h1.runs, trigger: h1.lastTrigger }));
// pageshow
injectOrder(makeOrder('SO-R5-W-E', { userId: 'u-15200000024', paidAt: FIXED - 1800000, createdAt: FIXED - 1800000, afterSales: [pendingRecord('AS-R5-W-E', { requestedAt: FIXED - 25 * HOUR })] }), 'u-15200000024');
win1.fire('pageshow');
await sleep(20);
await h1.whenIdle();
check('F8 window.pageshow 恢复时补扫：runs=5、lastTrigger=pageshow、E 自动退款', h1.runs === 5 && h1.lastTrigger === 'pageshow' && storedOrder('u-15200000024', 'SO-R5-W-E').status === 'refunded');
// stop
const stopped = h1.stop();
const runsAfterStop = h1.runs;
const tickAfterStop = await h1.tick();
check('F9 stop()：清除定时器（intervals=0、cleared 含旧 id）并移除 visibilitychange/pageshow/online 监听；isRunning=false、getSlaWatch=null；之后 tick 不执行（runs 不变）、重复 stop 返回 false', stopped === true && t1.intervals.size === 0 && t1.cleared.includes(1) && doc1.count('visibilitychange') === 0 && win1.count('pageshow') === 0 && win1.count('online') === 0 && h1.isRunning() === false && watcher.getSlaWatch() === null && tickAfterStop === null && h1.runs === runsAfterStop && h1.stop() === false, JSON.stringify({ cleared: t1.cleared, timer: h1.timerId, vis: doc1.count('visibilitychange') }));
// 错误不崩：扫描抛错被吞掉并计数
const t2 = makeFakeTimers();
let badCalls = 0;
const badApi = { runAfterSaleSlaScan: async () => { badCalls += 1; throw new Error('simulated-scan-boom'); } };
const hBad = watcher.startSlaWatch({ intervalMs: 10, now: FIXED, timers: t2, document: null, window: null, api: badApi });
await hBad.whenIdle();
t2.intervals.get(hBad.timerId).fn();
await hBad.whenIdle();
check('F10 扫描抛错不崩：同步/异步异常被捕获并计数（errors=2、runs=0、lastError.message=simulated-scan-boom），未产生未处理 Promise 拒绝；可继续 tick', badCalls === 2 && hBad.errors === 2 && hBad.runs === 0 && hBad.lastError && hBad.lastError.message === 'simulated-scan-boom' && hBad.isRunning() === true, JSON.stringify({ calls: badCalls, errors: hBad.errors }));
hBad.stop();
const t2b = makeFakeTimers();
const hBad2 = watcher.startSlaWatch({ intervalMs: 10, timers: t2b, document: null, window: null, api: { runAfterSaleSlaScan: async () => ({ ok: false, error: { code: 'X', message: 'scan returned failure' } }) } });
await hBad2.whenIdle();
check('F11 扫描返回 ok:false 也计入 errors（不崩、不抛）', hBad2.errors === 1 && hBad2.runs === 1 && hBad2.lastError && hBad2.lastError.message === 'scan returned failure', JSON.stringify({ errors: hBad2.errors, runs: hBad2.runs, lastError: hBad2.lastError }));
hBad2.stop();
// 真实 setInterval 短间隔：启动之后才到期/变旧的 pending 单由真实定时器自动处理（无任何手动扫描/接口调用）
const realSeed = await makeRefundableOrder(1);
await loginAs('13800138000');
const apReal = await api.applyAfterSale({ orderId: realSeed.orderId, type: 'refund', reason: 'R5 watcher 真实短间隔' });
// 注意：此时买家已登录；makeRefundableOrder 创建于 factory 登录态？上一步 hBad2 不影响登录；为稳妥直接在上面重下单前买家已登录（F 段开头是买家登录，工厂操作没有切换登录）
const realHandle = watcher.startSlaWatch({ intervalMs: 25, now: FIXED });
await realHandle.whenIdle();
const runsAfterImmediate = realHandle.runs;
// 启动后才把申请改为超时（模拟时间流逝）
mutateStoredOrder(BUYER, realSeed.orderId, (o) => { o.afterSales[0].requestedAt = FIXED - 25 * HOUR; o.paidAt = FIXED - 26 * HOUR; o.createdAt = o.paidAt; return o; });
let realDone = false;
for (let i = 0; i < 50; i += 1) {
  await sleep(15);
  if (storedOrder(BUYER, realSeed.orderId).status === 'refunded') { realDone = true; break; }
}
realHandle.stop();
check('F12 真实 setInterval（25ms）定时器：启动立即扫一次后新到期的申请无人调用接口，由真实定时回调自动退款（runs 增加、lastTrigger=interval、退款/回滚一致、errors=0）', apReal.ok && realDone && realHandle.runs >= runsAfterImmediate + 1 && realHandle.lastTrigger === 'interval' && realHandle.errors === 0 && storedOrder(BUYER, realSeed.orderId).afterSales[0].decidedBy === 'system' && storedOrder(BUYER, realSeed.orderId).afterSales[0].dealEventsRolledBack === true && productOf('p-1012').sales === realSeed.salesBefore && !rawDeals().some((e) => e.orderId === realSeed.orderId), JSON.stringify({ done: realDone, runs: realHandle.runs, immediateRuns: runsAfterImmediate, trigger: realHandle.lastTrigger, status: storedOrder(BUYER, realSeed.orderId).status }));

// 静态接线
const mainSrc = readSrc('src/js/main.js');
const watchSrc = readSrc('src/js/api/sla-watch.js');
check('F13 main.js 接线：import startSlaWatch，boot 内 startSlaWatch({ intervalMs: 60000 })；保留 runPlanTick 与其他启动逻辑；store.select(session) 回调调用 scanNow(\'session\')', mainSrc.includes("import { startSlaWatch } from './api/sla-watch.js'") && mainSrc.includes('slaWatchHandle = startSlaWatch({ intervalMs: 60000 })') && mainSrc.includes('void runPlanTick();') && mainSrc.includes("slaWatchHandle?.scanNow?.('session')") && /store\.select\(\(state\) => state\.session[\s\S]{0,700}scanNow/.test(mainSrc) && mainSrc.includes('SLA watcher 启动失败'));
check('F14 sla-watch.js 契约：导出 startSlaWatch/stopSlaWatch，默认 60000，立即+setInterval、visibilitychange、pageshow、online、防重复注册（isRunning）、异常 try/catch', watchSrc.includes('export function startSlaWatch') && watchSrc.includes('export function stopSlaWatch') && watchSrc.includes('SLA_WATCH_DEFAULT_INTERVAL_MS = 60000') && watchSrc.includes("scanNow('initial')") && watchSrc.includes("scanNow('interval')") && watchSrc.includes('visibilitychange') && watchSrc.includes('pageshow') && watchSrc.includes("'online'") && watchSrc.includes('if (activeHandle && activeHandle.isRunning()) return activeHandle') && watchSrc.includes('catch (error)') && watchSrc.includes('runAfterSaleSlaScan'));
const coreNormSrc = readSrc('src/js/core/order-after-sale.js');
check('F15 core/order-after-sale.js 归一保留 R5 新字段；fulfillment.js 展示退款后成交/销量回滚与人工/近似批次提示', coreNormSrc.includes('dealEventsRolledBack: r.dealEventsRolledBack === true') && coreNormSrc.includes('salesRolledBack: r.salesRolledBack === true') && coreNormSrc.includes('restoreApprox: r.restoreApprox === true') && coreNormSrc.includes('stockRestoreNeedsManual: r.stockRestoreNeedsManual === true') && readSrc('src/js/pages/fulfillment.js').includes('成交/销量已回滚') && readSrc('src/js/pages/fulfillment.js').includes('批次回补需人工核对') && readSrc('src/js/pages/fulfillment.js').includes('旧多批订单：批次回补为近似口径'));

/* ══════════════════════════════════════════════════════════════════════ */
section('G. V2-R3 订单号全局唯一：SO+北京时间日期+日序；扫描全部账号 sxg:orders:* + 种子；同账号旧序/幂等 token 保留');
await fresh();
const domainMod = await imp('src/js/core/domain.js');
const dayPrefix = domainMod.buildOrderId(Date.now(), 1).slice(0, 10);
await loginAs('13800138000');
const gA1 = await placeOrder(1);
const gA1Id = gA1.ok ? gA1.data.order.id : 'NONE';
check('G1 买家 A 当日首单仍沿用同账号旧序：SOYYYYMMDD0001（4 位日序，格式 SO+8 位日期+4 位数字）', gA1.ok && gA1Id === dayPrefix + '0001' && new RegExp('^' + dayPrefix + '\\d{4}$').test(gA1Id), gA1Id);
await loginAs('13900139000');
const gB1 = await placeOrder(1);
const gB1Id = gB1.ok ? gB1.data.order.id : 'NONE';
check('G2 买家 B 当日首单不再与 A 撞号：全局日序取 0002（旧实现为各自 0001）', gB1.ok && gB1Id === dayPrefix + '0002' && gB1Id !== gA1Id && storedOrder(BUYER_B, gB1Id) && storedOrder(BUYER_B, gB1Id).userId === BUYER_B, gA1Id + ' / ' + gB1Id);
await loginAs('13700137000');
const gPlan = await api.createOrderFromPlan({ items: [{ productId: 'p-1012', specId: 's-150', qty: 1, unitPriceCents: 1990 }], at: Date.now(), ownerUserId: BUYER_B });
const gPlanId = gPlan.ok ? gPlan.data.order.id : 'NONE';
check('G3 计划/续购 createOrderFromPlan（ownerUserId=B）也走全局日序：取 0003、归属 B；B 当日已有两笔不同号订单', gPlan.ok && gPlanId === dayPrefix + '0003' && storedOrder(BUYER_B, gPlanId) && storedOrder(BUYER_B, gPlanId).userId === BUYER_B && rawOrders(BUYER_B).filter((o) => String(o.id).startsWith(dayPrefix)).length === 2, gPlanId);
await loginAs('13800138000');
const gA2 = await placeOrder(1);
const gA2Id = gA2.ok ? gA2.data.order.id : 'NONE';
check('G4 同账号再下一单正常递增：A 第二单取 0004；四单号互不相同、全部匹配 SO+日期+4 位日序', gA2.ok && gA2Id === dayPrefix + '0004' && new Set([gA1Id, gB1Id, gPlanId, gA2Id]).size === 4 && [gA1Id, gB1Id, gPlanId, gA2Id].every((id) => new RegExp('^' + dayPrefix + '\\d{4}$').test(id)), [gA1Id, gB1Id, gPlanId, gA2Id].join(','));
const gLegacyOwner = 'u-15200000031';
const gLegacySeed = [makeOrder(dayPrefix + '0001', { userId: gLegacyOwner }), makeOrder(dayPrefix + '0009', { userId: gLegacyOwner })];
writeRawOrders(gLegacyOwner, gLegacySeed);
const gLegacyBefore = JSON.stringify(rawOrders(gLegacyOwner));
const gA3 = await placeOrder(1);
const gA3Id = gA3.ok ? gA3.data.order.id : 'NONE';
check('G5 扫描全部本地账号历史（含旧同号历史）：注入 legacy 账号同日 0001/0009 后，新单取全局最大 0009+1=0010（非按 A 自身 0004+1，也非按数量计数）；历史订单号原样保留不迁移', gA3.ok && gA3Id === dayPrefix + '0010' && rawOrders(gLegacyOwner).length === 2 && rawOrders(gLegacyOwner)[0].id === dayPrefix + '0001' && rawOrders(gLegacyOwner)[1].id === dayPrefix + '0009' && JSON.stringify(rawOrders(gLegacyOwner)) === gLegacyBefore, gA3Id + ' / legacy=' + rawOrders(gLegacyOwner).map((o) => o.id).join(','));
writeRawOrders('u-15200000032', [makeOrder(dayPrefix + '9999', { userId: 'u-15200000032' })]);
const gA4 = await placeOrder(1);
const gA4Id = gA4.ok ? gA4.data.order.id : 'NONE';
check('G6 >9999 自动扩位：存在同日 9999 后新单为 SO+日期+10000（5 位日序，仍 SO+日期+数字格式，不与 9999/既有单碰撞）', gA4.ok && gA4Id === dayPrefix + '10000' && new RegExp('^SO\\d{8}\\d{5}$').test(gA4Id) && gA4Id !== dayPrefix + '9999' && gA4Id !== gA3Id, gA4Id);
// format + clientToken 幂等保留
await fresh();
await loginAs('13800138000');
await api.addToCart({ productId: 'p-1012', specId: 's-150', qty: 1 });
const gCountBefore = rawOrders(BUYER).length;
const gToken = 'r5-v2r3-idem-' + Date.now();
const gI1 = await api.createOrder({ receiver: { ...RECEIVER }, clientToken: gToken });
const gI2 = await api.createOrder({ receiver: { ...RECEIVER }, clientToken: gToken });
const gNewOrders = rawOrders(BUYER).filter((o) => o.clientToken === gToken);
check('G7 格式与 clientToken 幂等保留：同 token 重复提交返回同一新订单（第二次 idempotent=true）、仅新增 1 笔订单、订单号仍为全局格式 '+dayPrefix+'0001', gI1.ok && gI2.ok && gI1.data.order.id === gI2.data.order.id && gI2.data.idempotent === true && gI1.data.order.id === dayPrefix + '0001' && gNewOrders.length === 1 && rawOrders(BUYER).length === gCountBefore + 1 && gNewOrders[0].clientToken === gToken, JSON.stringify({ id: gI1.ok ? gI1.data.order.id : gI1.error, secondIdempotent: gI2.ok ? gI2.data.idempotent : gI2.error }));

/* ══════════════════════════════════════════════════════════════════════ */
section('H. V2-R4 getRefundRollbackSummary 只读汇总：退款前后 deal 榜/销量/库存/批次/汇总一致、幂等、旧 v2 待回滚量化');
await fresh();
const hBase = await api.getRefundRollbackSummary({});
check('H1 初始无退款：汇总全 0（refundOrders/refundRecords/dealEvents/sales/stock/pendingRollback/orders/byUser 均空），API 返回 ok', hBase.ok && hBase.data.refundOrders === 0 && hBase.data.refundRecords === 0 && hBase.data.dealEvents.expectedOrders === 0 && hBase.data.dealEvents.rolledBackOrders === 0 && hBase.data.sales.rolledBackOrders === 0 && hBase.data.stock.stockRestoredCount === 0 && hBase.data.pendingRollback.orders === 0 && hBase.data.orders.length === 0 && hBase.data.byUser.length === 0 && hBase.data.scope.userId === null);
await loginAs('13800138000');
const hProdBefore = productOf('p-1012');
const hStockBefore = stockOf('p-1012');
const hRankBefore = await api.getRanking('deal', 'day', 50);
const hMetricBefore = metricOfRank(hRankBefore, 'p-1012');
const hDealsBefore = rawDeals().length;
const hOrderRes = await placeOrder(2);
const hOrderId = hOrderRes.ok ? hOrderRes.data.order.id : 'NONE';
const hAp = await api.applyAfterSale({ orderId: hOrderId, type: 'refund', reason: 'V2-R4 汇总端到端测试' });
const hPreRefundSum = (await api.getRefundRollbackSummary({ userId: BUYER })).data;
check('H2 仅 pending 申请、退款未完成时不计入退款汇总（refundOrders=0/pendingRollback=0）；汇总按 userId 过滤生效', hAp.ok && hPreRefundSum.refundOrders === 0 && hPreRefundSum.pendingRollback.orders === 0 && hPreRefundSum.scope.userId === BUYER);
await loginAs('13700137000');
const hDec = await api.decideAfterSale({ orderId: hOrderId, afterSaleId: hAp.data.afterSale.id, approve: true });
const hProdAfter = productOf('p-1012');
const hBatchAfter = rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-p-1012-s-150');
const hRankAfter = await api.getRanking('deal', 'day', 50);
const hAvailAfter = (await api.getProducts({})).data.list.find((p) => p.id === 'p-1012').stockAvailable;
const hSum = (await api.getRefundRollbackSummary({})).data;
check('H3 端到端一致性：真实下单 qty2 后退款——成交日榜 metric 回基线、sales/soldCount 回基线、商品 stock +2 / stockAvailable 回基线、批次 soldQty 回 0 且 on-sale、成交事件移除', hDec.ok && storedOrder(BUYER, hOrderId).status === 'refunded' && metricOfRank(hRankAfter, 'p-1012') === hMetricBefore && hProdAfter.sales === hProdBefore.sales && hProdAfter.soldCount === hProdBefore.sales && hProdAfter.stock === hStockBefore + 2 && hAvailAfter === hProdBefore.stock && hBatchAfter.soldQty === 0 && hBatchAfter.listing === 'on-sale' && rawDeals().length === hDealsBefore && !rawDeals().some((e) => e.orderId === hOrderId), JSON.stringify({ metricBefore: hMetricBefore, metricAfter: metricOfRank(hRankAfter, 'p-1012'), sales: hProdAfter.sales, baseSales: hProdBefore.sales, stock: hProdAfter.stock, baseStock: hStockBefore, avail: hAvailAfter, batchSold: hBatchAfter.soldQty }));
check('H4 汇总与实物一致：refundOrders=1/refundRecords=1；deal expected=1/rolledBackOrders=1/missingOrders=0/rolledBackEvents=1/rolledBackQty=2/missingActiveEvents=0/expectedEvents=1；sales rolledBackOrders=1/missingOrders=0/rolledBackQty=2/skippedNotCounted=0；stock stockRestoredCount=1/stockRestoredOrders=1/restoreApproxCount=0/needsManualCount=0；pendingRollback 全 0；平铺别名同步', hSum.refundOrders === 1 && hSum.refundRecords === 1 && hSum.dealEvents.expectedOrders === 1 && hSum.dealEvents.rolledBackOrders === 1 && hSum.dealEvents.missingOrders === 0 && hSum.dealEvents.rolledBackEvents === 1 && hSum.dealEvents.rolledBackQty === 2 && hSum.dealEvents.missingActiveEvents === 0 && hSum.dealEvents.expectedEvents === 1 && hSum.sales.expectedOrders === 1 && hSum.sales.rolledBackOrders === 1 && hSum.sales.missingOrders === 0 && hSum.sales.rolledBackQty === 2 && hSum.sales.skippedNotCountedOrders === 0 && hSum.sales.clampedItems === 0 && hSum.stock.stockRestoredCount === 1 && hSum.stock.stockRestoredOrders === 1 && hSum.stock.restoreApproxCount === 0 && hSum.stock.needsManualCount === 0 && hSum.pendingRollback.orders === 0 && hSum.pendingRollback.records === 0 && hSum.pendingRollback.legacyLazyOrders === 0 && hSum.pendingRollback.list.length === 0 && hSum.stockRestoredCount === 1 && hSum.restoreApproxCount === 0 && hSum.needsManualCount === 0 && hSum.salesRolledBackOrders === 1 && hSum.dealEventsRolledBackOrders === 1 && hSum.pendingLegacyOrders === 0 && hSum.pendingRollbackOrders === 0, JSON.stringify({ deal: hSum.dealEvents, sales: hSum.sales, stock: hSum.stock, pending: hSum.pendingRollback }));
const hDetail = hSum.orders.find((o) => o.orderId === hOrderId && o.userId === BUYER);
check('H5 按订单/用户明细：订单行含归属/状态/各 guard/回滚事件数与数量/销量回滚数量/afterSales 明细；byUser 聚合；userId 过滤（本账号 1 笔、另一买家 0 笔）', Boolean(hDetail) && hDetail.status === 'refunded' && hDetail.salesCounted === true && hDetail.refundedRecords === 1 && hDetail.dealEventsRolledBack === true && hDetail.salesRolledBack === true && hDetail.stockRestored === true && hDetail.restoreApprox === false && hDetail.stockRestoreNeedsManual === false && hDetail.pendingRollback === false && hDetail.pendingLegacy === false && hDetail.rolledBackDealEvents === 1 && hDetail.rolledBackDealQty === 2 && hDetail.missingActiveEvents === 0 && hDetail.missingActiveQty === 0 && hDetail.salesRollbackQty === 2 && hDetail.salesSkippedNotCounted === false && hDetail.afterSales.length === 1 && hDetail.afterSales[0].afterSaleId === hAp.data.afterSale.id && hDetail.afterSales[0].removedDealEvents === 1 && hDetail.afterSales[0].removedDealQty === 2 && hDetail.afterSales[0].salesRollbackQty === 2 && hDetail.afterSales[0].pendingDealRollback === false && hDetail.afterSales[0].pendingSalesRollback === false && hSum.byUser.length === 1 && hSum.byUser[0].userId === BUYER && hSum.byUser[0].refundOrders === 1 && hSum.byUser[0].dealRolledBackOrders === 1 && hSum.byUser[0].rolledBackSalesQty === 2 && hSum.byUser[0].stockRestoredCount === 1 && (await api.getRefundRollbackSummary({ userId: BUYER })).data.refundOrders === 1 && (await api.getRefundRollbackSummary({ userId: BUYER_B })).data.refundOrders === 0, JSON.stringify(hDetail || null).slice(0, 280));
const stableSummary = (s) => { const { generatedAt, ...rest } = s; return JSON.stringify(rest); };
const hSumBeforeRepeat = (await api.getRefundRollbackSummary({})).data;
const hAuditCountBefore = rawDealAudits().length;
const hRepeatDec = await api.decideAfterSale({ orderId: hOrderId, afterSaleId: hAp.data.afterSale.id, approve: true });
const hRepeatCon = await api.confirmAfterSaleReturn({ orderId: hOrderId, afterSaleId: hAp.data.afterSale.id });
const hScan1 = await api.runAfterSaleSlaScan({});
const hSumAfterRepeat = (await api.getRefundRollbackSummary({})).data;
check('H6 重复确认不重复回滚：重复同意/确认被状态机拒绝；重复扫描 sideEffectsSettled=0；汇总（除 generatedAt）与商品销量/库存、成交事件、审计条数完全不变', hRepeatDec.ok === false && hRepeatCon.ok === false && hScan1.ok && hScan1.data.sideEffectsSettled === 0 && stableSummary(hSumBeforeRepeat) === stableSummary(hSumAfterRepeat) && productOf('p-1012').sales === hProdBefore.sales && productOf('p-1012').stock === hStockBefore + 2 && rawDeals().length === hDealsBefore && rawDealAudits().filter((a) => a.orderId === hOrderId).length === 1 && rawDealAudits().length === hAuditCountBefore, JSON.stringify({ repeatDec: hRepeatDec.ok, repeatCon: hRepeatCon.ok, settled: hScan1.data.sideEffectsSettled, stable: stableSummary(hSumBeforeRepeat) === stableSummary(hSumAfterRepeat) }));
// 追加：旧多批近似（restoreApprox）+ 需人工核对（needsManual）+ 未计销量订单（skippedNotCounted）
const hTpl = templateBatch();
const hMkBatch = (batchId, soldQty, completedAt, sellableQty = 5) => ({ ...hTpl, batchId, lotNo: batchId + '-LOT', soldQty, sellableQty, qty: sellableQty, goodQty: sellableQty, restockedQty: sellableQty, completedAt, createdAt: completedAt, listing: 'on-sale' });
writeBatches(SALE_KEY, [hMkBatch('SB-R5-FB-A', 1, Date.parse('2026-01-01T00:00:00Z')), hMkBatch('SB-R5-FB-B', 2, Date.parse('2026-02-01T00:00:00Z')), ...rawBatches(SALE_KEY).filter((b) => b.batchId !== 'SB-p-1012-s-150')]);
const hOwnerApprox = 'u-15200000041';
injectOrder(makeOrder('SO-R5-SUM-APPROX', { userId: hOwnerApprox, items: [itemOf({ qty: 2, batchIds: ['SB-R5-FB-A', 'SB-R5-FB-B'] })], itemsCount: 2, totalCents: 3980, afterSales: [pendingRecord('AS-R5-SUM-APPROX')] }), hOwnerApprox);
await loginAs('13700137000');
const hDecApprox = await api.decideAfterSale({ orderId: 'SO-R5-SUM-APPROX', afterSaleId: 'AS-R5-SUM-APPROX', approve: true });
const hOwnerManual = 'u-15200000042';
injectOrder(makeOrder('SO-R5-SUM-MANUAL', { userId: hOwnerManual, afterSales: [pendingRecord('AS-R5-SUM-MANUAL')] }), hOwnerManual);
const hDecManual = await api.decideAfterSale({ orderId: 'SO-R5-SUM-MANUAL', afterSaleId: 'AS-R5-SUM-MANUAL', approve: true });
const hSumMore = (await api.getRefundRollbackSummary({})).data;
const hApproxRow = hSumMore.orders.find((o) => o.orderId === 'SO-R5-SUM-APPROX');
const hManualRow = hSumMore.orders.find((o) => o.orderId === 'SO-R5-SUM-MANUAL');
check('H7 汇总量化 restoreApprox / needsManual / skippedNotCounted：退款订单 3、记录 3；stockRestoredCount=3；restoreApproxCount=1（近似旧多批）、needsManualCount=1（无批次引用需人工）；sales skippedNotCountedOrders=2（未计销量注入单不扣销量但已置回滚 guard）；成交已回滚订单 3、缺失 0', hDecApprox.ok && hDecManual.ok && hSumMore.refundOrders === 3 && hSumMore.refundRecords === 3 && hSumMore.dealEvents.expectedOrders === 3 && hSumMore.dealEvents.rolledBackOrders === 3 && hSumMore.dealEvents.missingOrders === 0 && hSumMore.dealEvents.rolledBackEvents === 1 && hSumMore.dealEvents.rolledBackQty === 2 && hSumMore.dealEvents.missingActiveEvents === 0 && hSumMore.dealEvents.expectedEvents === 1 && hSumMore.sales.expectedOrders === 3 && hSumMore.sales.rolledBackOrders === 3 && hSumMore.sales.missingOrders === 0 && hSumMore.sales.skippedNotCountedOrders === 2 && hSumMore.sales.rolledBackQty === 2 && hSumMore.stock.stockRestoredCount === 3 && hSumMore.stock.restoreApproxCount === 1 && hSumMore.stock.needsManualCount === 1 && hSumMore.restoreApproxCount === 1 && hSumMore.needsManualCount === 1 && hSumMore.stockRestoredCount === 3 && hSumMore.pendingRollback.orders === 0 && hSumMore.byUser.length === 3 && hSumMore.byUser.find((u) => u.userId === hOwnerApprox).restoreApproxCount === 1 && hSumMore.byUser.find((u) => u.userId === hOwnerManual).needsManualCount === 1, JSON.stringify({ deal: hSumMore.dealEvents, sales: hSumMore.sales, stock: hSumMore.stock, users: hSumMore.byUser.map((u) => ({ id: u.userId, r: u.refundOrders, approx: u.restoreApproxCount, manual: u.needsManualCount, skip: u.skippedNotCountedOrders })) }));
check('H8 明细逐单标记：近似单 restoreApprox=true/stockRestoreNeedsManual=false/approximated=true/rolledBackDealEvents=0；人工单 restoreApprox=false/stockRestoreNeedsManual=true；两者 salesRolledBack=true 且 salesSkippedNotCounted=true、salesRollbackQty=0', Boolean(hApproxRow) && hApproxRow.restoreApprox === true && hApproxRow.stockRestoreNeedsManual === false && hApproxRow.restoreApprox === true && hApproxRow.afterSales[0].approximated === true && hApproxRow.salesRolledBack === true && hApproxRow.salesSkippedNotCounted === true && hApproxRow.salesRollbackQty === 0 && hApproxRow.rolledBackDealEvents === 0 && hApproxRow.dealEventsRolledBack === true && Boolean(hManualRow) && hManualRow.restoreApprox === false && hManualRow.stockRestoreNeedsManual === true && hManualRow.afterSales[0].stockRestoreNeedsManual === true && hManualRow.salesRolledBack === true && hManualRow.salesSkippedNotCounted === true && hManualRow.salesRollbackQty === 0 && hManualRow.dealEventsRolledBack === true, JSON.stringify({ approx: hApproxRow && { approx: hApproxRow.restoreApprox, manual: hApproxRow.stockRestoreNeedsManual, skip: hApproxRow.salesSkippedNotCounted }, manual: hManualRow && { approx: hManualRow.restoreApprox, manual: hManualRow.stockRestoreNeedsManual, skip: hManualRow.salesSkippedNotCounted } }));

// 旧 v2 惰性待回滚：只读汇总能报告，扫描后归零且不二次回补库存
await fresh();
await loginAs('13800138000');
const hBaseStock = stockOf('p-1012');
const hP = await makeRefundableOrder(1);
const hApP = await api.applyAfterSale({ orderId: hP.orderId, type: 'refund', reason: 'V2-R4 旧 v2 待回滚汇总' });
const hTLegacy = Date.now();
mutateStoredOrder(BUYER, hP.orderId, (o) => {
  o.status = 'refunded'; o.statusLabel = '已退款'; o.refundedAt = hTLegacy;
  o.afterSales[0] = {
    ...o.afterSales[0], status: 'refunded', decidedAt: hTLegacy, decidedBy: 'merchant', receivedAt: hTLegacy, refundedAt: hTLegacy,
    stockRestored: true, stockRestoredAt: hTLegacy,
    stockRestoreInfo: { at: hTLegacy, restored: [{ productId: 'p-1012', qty: 1, stockBefore: hBaseStock, stockAfter: hBaseStock + 1 }], skipped: [], batches: [{ source: 'sale', batchId: 'SB-p-1012-s-150', qty: 1, approximated: false }], skippedBatches: [], approximated: false, dealEventsRolledBack: false },
  };
  delete o.afterSales[0].dealEventsRolledBack;
  delete o.afterSales[0].salesRolledBack;
  delete o.afterSales[0].restoreApprox;
  delete o.afterSales[0].stockRestoreNeedsManual;
  return o;
});
mutateProduct('p-1012', { stock: hBaseStock + 1 });
writeBatches(SALE_KEY, rawBatches(SALE_KEY).map((b) => (b.batchId === 'SB-p-1012-s-150' ? { ...b, soldQty: 0 } : b)));
const hStorageSnap = () => JSON.stringify({ orders: rawOrders(BUYER), deals: rawDeals(), audits: rawDealAudits(), products: rawProducts(), batches: rawBatches(SALE_KEY) });
const hSnapBeforeSummary = hStorageSnap();
const hLegacySum = (await api.getRefundRollbackSummary({})).data;
const hSnapAfterSummary = hStorageSnap();
const hPendingItem = hLegacySum.pendingRollback.list[0] || {};
check('H9 待回滚（旧 v2 惰性）只读量化：refundOrders=1；deal rolledBackOrders=0/missingOrders=1/rolledBackEvents=0/missingActiveEvents=1/missingActiveQty=1/expectedEvents=1；sales rolledBackOrders=0/missingOrders=1/rolledBackQty=0；stockRestoredCount=1；pendingRollback orders=1/records=1/legacyLazyOrders=1/legacyLazyRecords=1，list 指明 orderId/afterSaleId/legacyLazy/missing 两项；调用前后存储逐字节不变（未触发扫描或写入）', hApP.ok && hLegacySum.refundOrders === 1 && hLegacySum.refundRecords === 1 && hLegacySum.dealEvents.expectedOrders === 1 && hLegacySum.dealEvents.rolledBackOrders === 0 && hLegacySum.dealEvents.missingOrders === 1 && hLegacySum.dealEvents.rolledBackEvents === 0 && hLegacySum.dealEvents.missingActiveEvents === 1 && hLegacySum.dealEvents.missingActiveQty === 1 && hLegacySum.dealEvents.expectedEvents === 1 && hLegacySum.sales.expectedOrders === 1 && hLegacySum.sales.rolledBackOrders === 0 && hLegacySum.sales.missingOrders === 1 && hLegacySum.sales.rolledBackQty === 0 && hLegacySum.stockRestoredCount === 1 && hLegacySum.pendingRollback.orders === 1 && hLegacySum.pendingRollback.records === 1 && hLegacySum.pendingRollback.legacyLazyOrders === 1 && hLegacySum.pendingRollback.legacyLazyRecords === 1 && hPendingItem.orderId === hP.orderId && hPendingItem.afterSaleId === hApP.data.afterSale.id && hPendingItem.legacyLazy === true && hPendingItem.pendingDealRollback === true && hPendingItem.pendingSalesRollback === true && hPendingItem.missing.includes('dealEventsRolledBack') && hPendingItem.missing.includes('salesRolledBack') && hLegacySum.pendingLegacyOrders === 1 && hLegacySum.pendingRollbackOrders === 1 && hLegacySum.sales.skippedNotCountedOrders === 0 && hSnapBeforeSummary === hSnapAfterSummary, JSON.stringify({ pending: hLegacySum.pendingRollback, storageSame: hSnapBeforeSummary === hSnapAfterSummary, deal: hLegacySum.dealEvents, sales: hLegacySum.sales }));
const hScanLegacy = await api.runAfterSaleSlaScan({ now: Date.now() });
const hAfterLegacy = (await api.getRefundRollbackSummary({})).data;
check('H10 旧 v2 惰性扫描修复后汇总归零待回滚：sideEffectsSettled=1；deal rolledBackOrders=1/rolledBackEvents=1/rolledBackQty=1/missingOrders=0/missingActiveEvents=0/expectedEvents=1；sales rolledBackOrders=1/missingOrders=0/rolledBackQty=1；pendingRollback 全 0；销量回基线，stock 与批次 soldQty 保持原值（未二次回补库存）', hScanLegacy.ok && hScanLegacy.data.sideEffectsSettled === 1 && hAfterLegacy.dealEvents.rolledBackOrders === 1 && hAfterLegacy.dealEvents.missingOrders === 0 && hAfterLegacy.dealEvents.rolledBackEvents === 1 && hAfterLegacy.dealEvents.rolledBackQty === 1 && hAfterLegacy.dealEvents.missingActiveEvents === 0 && hAfterLegacy.dealEvents.expectedEvents === 1 && hAfterLegacy.sales.rolledBackOrders === 1 && hAfterLegacy.sales.missingOrders === 0 && hAfterLegacy.sales.rolledBackQty === 1 && hAfterLegacy.stockRestoredCount === 1 && hAfterLegacy.pendingRollback.orders === 0 && hAfterLegacy.pendingRollback.records === 0 && hAfterLegacy.pendingRollback.legacyLazyOrders === 0 && hAfterLegacy.pendingRollback.legacyLazyRecords === 0 && hAfterLegacy.pendingRollback.list.length === 0 && hAfterLegacy.pendingLegacyOrders === 0 && hAfterLegacy.pendingRollbackOrders === 0 && productOf('p-1012').sales === hP.salesBefore && productOf('p-1012').soldCount === hP.salesBefore && productOf('p-1012').stock === hBaseStock + 1 && rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-p-1012-s-150').soldQty === 0, JSON.stringify({ settled: hScanLegacy.data.sideEffectsSettled, after: { deal: hAfterLegacy.dealEvents, sales: hAfterLegacy.sales, pending: hAfterLegacy.pendingRollback.orders }, sales: productOf('p-1012').sales, base: hP.salesBefore, stock: productOf('p-1012').stock }));
const hAfterLegacy2 = (await api.getRefundRollbackSummary({})).data;
const hScanLegacy2 = await api.runAfterSaleSlaScan({ now: Date.now() + 1000 });
check('H11 修复后再扫描/再汇总幂等：sideEffectsSettled=0、汇总（除 generatedAt）不变、销量/库存/审计不再变化', hScanLegacy2.ok && hScanLegacy2.data.sideEffectsSettled === 0 && stableSummary(hAfterLegacy) === stableSummary(hAfterLegacy2) && productOf('p-1012').sales === hP.salesBefore && productOf('p-1012').stock === hBaseStock + 1 && rawDealAudits().filter((a) => a.orderId === hP.orderId).length === 1 && hStorageSnap() === hStorageSnap());

watcher.stopSlaWatch();
console.log('\n════════════════════════════════════════════════════════════');
if (failed) {
  console.log('售后台账 R5 自检：通过 ' + passed + ' 项，失败 ' + failed + ' 项，合计 ' + (passed + failed) + ' 项断言');
  console.log('失败明细：');
  for (const f of failures) console.log('  - ' + f);
  process.exitCode = 1;
} else {
  console.log('售后台账 R5 自检：通过 ' + passed + ' 项，失败 0 项，合计 ' + passed + ' 项断言');
  console.log('全部通过 ✓');
  process.exitCode = 0;
}
