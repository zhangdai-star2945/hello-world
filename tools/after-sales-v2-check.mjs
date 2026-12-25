#!/usr/bin/env node
/**
 * 激励纠偏 §1.1 / §1.2 / §0 B3 · 售后台账 v2 自检（纯函数 + 真实 mock-api + 静态契约）
 * 运行：node tools/after-sales-v2-check.mjs
 * 覆盖：每单 3 次申请上限（第 4 次 AFTER_SALE_APPLY_LIMIT、旧记录保留、active 互斥）、
 *   商家服务分（拒绝/超时 adverse、按 buyerUserId 去重、3/6/9… 每档扣 10、pendingWarning、ack、角色通知、买家反馈、
 *   旧/损坏 state 归一、幂等）、SLA 自动处理（pending>24h 自动同意、仅退款自动退款、退货退款转 approved、
 *   returning>48h 自动确认退款、未超时不处理、发货>48h 延迟 adverse+通知、paid 仅退款不早失、自定义时长与 now 注入）、
 *   B3 库存回补（商品总库存 + 工厂/种子销售批次 soldQty/sellable/remaining/listing 售罄复活、多批精确分配、
 *   旧订单近似回补、重复确认/重复扫描幂等、成交流水不回滚）、角色守卫/越权/脱敏、旧订单兼容、静态 UI 钩子。
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const readSrc = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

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
  failures.push(name + (detail ? ' → ' + String(detail).slice(0, 360) : ''));
  console.log('  ✗ ' + name + (detail ? '  → ' + String(detail).slice(0, 360) : ''));
  return false;
}
function section(title) { console.log('\n══ ' + title); }

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const T0 = 1_800_000_000_000;
const BUYER = 'u-13800138000';
const BUYER_B = 'u-13900139000';
const FACTORY = 'u-13700137000';
const RECEIVER = { name: '林小满', phone: '13800138000', address: '上海市浦东新区张江路 88 号 3 号楼 502' };

const core = await imp('src/js/core/order-after-sale.js');
const repCore = await imp('src/js/core/merchant-reputation.js');
const mod = await imp('src/js/api/mock-api.js');
const api = mod.default;
mod.setNetworkDelay(0, 0);
await api.bootstrap();

const rawOrders = (uid) => JSON.parse(localStorage.getItem('sxg:orders:' + uid) || '[]');
const writeRawOrders = (uid, list) => localStorage.setItem('sxg:orders:' + uid, JSON.stringify(list));
const storedOrder = (uid, id) => rawOrders(uid).find((o) => o.id === id);
const rawNotifications = () => JSON.parse(localStorage.getItem('sxg:notifications') || '[]');
const rawReputation = () => JSON.parse(localStorage.getItem('sxg:merchant:reputation') || 'null');
const rawBatches = (key) => JSON.parse(localStorage.getItem(key) || '[]');
const writeBatches = (key, list) => localStorage.setItem(key, JSON.stringify(list));
const stockOf = (productId) => {
  const p = rawBatches('sxg:products').find((item) => item.id === productId);
  return p ? Number(p.stock) || 0 : -1;
};
async function fresh() {
  MEM_LOCAL.clear();
  MEM_SESSION.clear();
  await api.bootstrap();
}
async function loginAs(phone) {
  await api.logout();
  return api.loginByPassword({ phone, password: 'Sxg12345', remember: true });
}
async function placeOrder(qty = 1, productId = 'p-1012', specId = 's-150', receiver = RECEIVER) {
  const cart = await api.addToCart({ productId, specId, qty });
  if (!cart.ok) return cart;
  return api.createOrder({ receiver: { ...receiver } });
}
function nextSeq(owner, base) { return [...rawOrders(owner), ...base].length + 1; }
function injectOrder(ownerUserId, order) {
  writeRawOrders(ownerUserId, [order, ...rawOrders(ownerUserId)]);
  return order;
}
function makeOrder(ownerUserId, id, over = {}) {
  const t = Date.now();
  return {
    id, userId: ownerUserId, status: 'paid', statusLabel: '待发货', shopId: 'shop-test', shopName: '测试店',
    items: [{ lineId: ownerUserId + ':p-1012:s-150', productId: 'p-1012', specId: 's-150', title: '厨房垃圾袋 加厚 150 只', specLabel: '150 只', emoji: '🗑️', shopId: 'shop-test', shopName: '测试店', qty: 1, priceCents: 1990, lineTotalCents: 1990 }],
    itemsCount: 1, totalCents: 1990, discountCents: 0, deliveryText: '测试配送',
    receiver: { ...RECEIVER }, createdAt: t, paidAt: t,
    fulfillment: { status: 'unshipped', productionReady: false, readyAt: 0, readyBatchId: '', shippedAt: 0, carrier: '', trackingNo: '', completedAt: 0, events: [] },
    afterSales: [], ...over,
  };
}
function pendingRecord(id, over = {}) {
  const t = Date.now();
  return {
    id, type: 'refund', reason: '测试售后', amountCents: 1990, status: 'pending', requestedAt: t, decidedAt: 0, decidedBy: '', decisionNote: '',
    returnCarrier: '', returnTrackingNo: '', returnedAt: 0, receivedAt: 0, refundedAt: 0, cancelledAt: 0,
    events: [{ at: t, actor: 'buyer', type: 'applied', message: '买家申请「仅退款」：测试售后' }], stockRestored: false, ...over,
  };
}

/* ================================================================== *
 * A. 纯函数：申请上限 / paid 无截止 / SLA 状态 / 自动处理文案
 * ================================================================== */
section('A. 纯函数：§1.1 申请上限 + §1.2 SLA / paid 无截止');
check('A1 AFTER_SALE_MAX_APPLIES = 3', core.AFTER_SALE_MAX_APPLIES === 3);
check('A2 SLA 默认常量 24h / 48h / 48h', core.AFTER_SALE_SLA.PENDING_AUTO_APPROVE_MS === 24 * HOUR && core.AFTER_SALE_SLA.RETURN_AUTO_CONFIRM_MS === 48 * HOUR && core.AFTER_SALE_SLA.SHIPPING_DELAY_MS === 48 * HOUR && core.AFTER_SALE_SLA_HOURS.PENDING_AUTO_APPROVE === 24);
const slaOverride = core.resolveSlaPolicy({ PENDING_AUTO_APPROVE_MS: 1000, RETURN_AUTO_CONFIRM_MS: 2000 });
check('A3 resolveSlaPolicy 支持覆盖毫秒且未覆盖项回落默认', slaOverride.PENDING_AUTO_APPROVE_MS === 1000 && slaOverride.RETURN_AUTO_CONFIRM_MS === 2000 && slaOverride.SHIPPING_DELAY_MS === 48 * HOUR && core.resolveSlaPolicy({ PENDING_AUTO_APPROVE_MS: -1 }).PENDING_AUTO_APPROVE_MS === 24 * HOUR);
check('A4 AFTER_SALE_ERRORS 含 AFTER_SALE_APPLY_LIMIT', core.AFTER_SALE_ERRORS.AFTER_SALE_APPLY_LIMIT === 'AFTER_SALE_APPLY_LIMIT');

const mk = (over = {}) => ({ id: 'SO-V2-1', totalCents: 5000, createdAt: T0, paidAt: T0, items: [{ productId: 'p-1', qty: 1 }], receiver: { ...RECEIVER }, ...over });
const paid = mk({ status: 'paid', statusLabel: '待发货' });
const shipped = mk({ status: 'shipped', statusLabel: '配送中', shippedAt: T0 + DAY, fulfillment: { status: 'shipped', shippedAt: T0 + DAY, carrier: 'SF', trackingNo: 'SF001' } });
const done = mk({ status: 'done', statusLabel: '已完成', receivedAt: T0 + 2 * DAY, fulfillment: { status: 'completed', completedAt: T0 + 2 * DAY } });
const usageEmpty = core.afterSaleApplyUsage(paid);
check('A5 未申请：used 0 / remaining 3 / 未达上限', usageEmpty.used === 0 && usageEmpty.remaining === 3 && usageEmpty.limitReached === false && usageEmpty.max === 3);
const twoHistory = { ...paid, afterSales: [{ id: 'AS-1', type: 'refund', status: 'rejected', events: [] }, { id: 'AS-2', type: 'refund', status: 'cancelled', events: [] }] };
check('A6 已有 2 条历史（拒绝+撤销）：used 2 / remaining 1 / 仍可申请', core.afterSaleApplyUsage(twoHistory).used === 2 && core.afterSaleApplyUsage(twoHistory).remaining === 1 && core.canApplyAfterSale(twoHistory, T0 + 10 * DAY).ok === true);
const threeHistory = { ...paid, afterSales: [{ id: 'AS-1', type: 'refund', status: 'rejected', events: [] }, { id: 'AS-2', type: 'refund', status: 'cancelled', events: [] }, { id: 'AS-3', type: 'refund', status: 'refunded', events: [] }] };
const can4 = core.canApplyAfterSale(threeHistory, T0 + DAY);
check('A7 生命周期 3 条历史（含拒绝/撤销/已退款）：第 4 次 → AFTER_SALE_APPLY_LIMIT', can4.ok === false && can4.code === 'AFTER_SALE_APPLY_LIMIT' && can4.usedCount === 3 && can4.remainingCount === 0 && /上限（3 次）/.test(can4.reason));
check('A8 第 4 次 createAfterSaleRecord 被拒且旧记录保持 3 条', (() => { const r = core.createAfterSaleRecord(threeHistory, { type: 'refund', reason: '第四次申请' }, T0 + DAY); return !r.ok && r.error.code === 'AFTER_SALE_APPLY_LIMIT' && threeHistory.afterSales.length === 3; })());
check('A9 3 次上限也适用于 shipped/done 的退货退款', (() => { const o = { ...done, afterSales: [{ id: 'A', type: 'return-refund', status: 'rejected' }, { id: 'B', type: 'return-refund', status: 'rejected' }, { id: 'C', type: 'return-refund', status: 'cancelled' }] }; const r = core.canApplyAfterSale(o, T0 + 3 * DAY); return !r.ok && r.code === 'AFTER_SALE_APPLY_LIMIT'; })());
check('A10 active 与上限并存时优先返回 AFTER_SALE_ACTIVE（同一时刻仍只允许 1 个 active）', (() => { const o = { ...paid, afterSales: [{ id: '1', type: 'refund', status: 'rejected' }, { id: '2', type: 'refund', status: 'cancelled' }, { id: '3', type: 'refund', status: 'pending' }] }; return core.canApplyAfterSale(o, T0 + DAY).code === 'AFTER_SALE_ACTIVE'; })());
const summary2 = core.orderAfterSaleSummary(twoHistory, T0 + DAY);
check('A11 summary 暴露 usedCount / maxApplies / remainingCount / applyLimitReached', summary2.usedCount === 2 && summary2.maxApplies === 3 && summary2.remainingCount === 1 && summary2.applyLimitReached === false && core.orderAfterSaleSummary(threeHistory, T0 + DAY).applyLimitReached === true);

check('A12 §1.2 paid 仅退款不设截止：windowEnd=0、付款 60 天后仍可申请、inWindow=true', core.afterSaleWindowEnd(paid) === 0 && core.canApplyAfterSale(paid, T0 + 60 * DAY).ok === true && core.orderAfterSaleSummary(paid, T0 + 60 * DAY).inWindow === true && core.orderAfterSaleSummary(paid, T0 + 60 * DAY).paidOpenEnded === true);
check('A13 paid 付款 60 天后 createAfterSaleRecord 成功（仅退款）', core.createAfterSaleRecord(paid, { type: 'refund', reason: '付款很久没发货' }, T0 + 60 * DAY).ok === true);
check('A14 shipped 仍受 7 天窗口约束（第 7 天整关闭）', core.canApplyAfterSale(shipped, T0 + DAY + 7 * DAY - 1).ok === true && core.canApplyAfterSale(shipped, T0 + DAY + 7 * DAY).code === 'AFTER_SALE_WINDOW_CLOSED');
check('A15 done 仍受 7 天窗口约束', core.canApplyAfterSale(done, T0 + 2 * DAY + 7 * DAY + 1).code === 'AFTER_SALE_WINDOW_CLOSED');

const pendOrder = { ...paid, afterSales: [{ ...pendingRecord('AS-P1'), requestedAt: T0, status: 'pending' }] };
const slaPending0 = core.afterSaleSlaState(pendOrder, T0 + 23 * HOUR);
check('A16 pending SLA：23h 未超时，deadline=requestedAt+24h、剩余 1h', slaPending0.pendingDeadlineAt === T0 + 24 * HOUR && slaPending0.pendingOverdue === false && slaPending0.pendingRemainingMs === HOUR && slaPending0.pendingElapsedMs === 23 * HOUR);
const slaPendingBoundary = core.afterSaleSlaState(pendOrder, T0 + 24 * HOUR);
check('A17 pending SLA 恰好 24h 不算超时（严格 >）', slaPendingBoundary.pendingOverdue === false && slaPendingBoundary.pendingRemainingMs === 0);
const slaPendingOver = core.afterSaleSlaState(pendOrder, T0 + 24 * HOUR + 1);
check('A18 pending SLA 超过 24h 1ms → pendingOverdue=true，autoApproveDueAt 正确', slaPendingOver.pendingOverdue === true && slaPendingOver.autoApproveDueAt === T0 + 24 * HOUR);
const returningOrder = { ...shipped, afterSales: [{ ...pendingRecord('AS-R1'), type: 'return-refund', status: 'returning', requestedAt: T0 + HOUR, decidedAt: T0 + 2 * HOUR, returnedAt: T0 + 3 * HOUR }] };
check('A19 returning SLA：47h 未超时 / 48h 恰不算 / 48h+1ms 超时', core.afterSaleSlaState(returningOrder, T0 + 3 * HOUR + 47 * HOUR).returnOverdue === false && core.afterSaleSlaState(returningOrder, T0 + 3 * HOUR + 48 * HOUR).returnOverdue === false && core.afterSaleSlaState(returningOrder, T0 + 3 * HOUR + 48 * HOUR + 1).returnOverdue === true);
const approvedOrder = { ...shipped, afterSales: [{ ...pendingRecord('AS-A1'), type: 'return-refund', status: 'approved', requestedAt: T0, decidedAt: T0 + HOUR }] };
const slaApproved = core.afterSaleSlaState(approvedOrder, T0 + 100 * HOUR);
check('A20 approved（待买家寄回）不计商家 SLA：无 pending/return deadline', slaApproved.hasActive === true && slaApproved.status === 'approved' && slaApproved.pendingDeadlineAt === 0 && slaApproved.returnDeadlineAt === 0);
check('A21 paid 发货 SLA：47h 未超时 / 48h 整未超时 / 48h+1ms 超时', core.afterSaleSlaState(paid, T0 + 47 * HOUR).shipOverdue === false && core.afterSaleSlaState(paid, T0 + 48 * HOUR).shipOverdue === false && core.afterSaleSlaState(paid, T0 + 48 * HOUR + 1).shipOverdue === true);
const delayedOrder = { ...paid, fulfillment: { ...paid.fulfillment, status: 'unshipped', shippingDelayAt: T0 + 49 * HOUR } };
check('A22 shippingDelayAt 写入后 shippingDelayed=true（幂等标记）', core.afterSaleSlaState(delayedOrder, T0 + 50 * HOUR).shippingDelayed === true && core.afterSaleSlaState(delayedOrder, T0 + 50 * HOUR).shippingDelayAt === T0 + 49 * HOUR && core.defaultFulfillment(delayedOrder).shippingDelayAt === T0 + 49 * HOUR);
check('A23 自定义 SLA 覆盖生效（pending 1000ms）', core.afterSaleSlaState(pendOrder, T0 + 1001, { PENDING_AUTO_APPROVE_MS: 1000 }).pendingOverdue === true && core.afterSaleSlaState(pendOrder, T0 + 999, { PENDING_AUTO_APPROVE_MS: 1000 }).pendingOverdue === false);
check('A24 summary.sla 随摘要返回', core.orderAfterSaleSummary(pendOrder, T0 + 25 * HOUR).sla.pendingOverdue === true);

const autoRefund = core.decideAfterSale(pendOrder, 'AS-P1', { approve: true, auto: true, actor: 'system' }, T0 + 25 * HOUR);
check('A25 纯函数自动同意仅退款：actor=system、事件注明系统自动同意、decidedBy=system、outcome=refunded', autoRefund.ok && autoRefund.outcome === 'refunded' && autoRefund.auto === true && autoRefund.afterSale.decidedBy === 'system' && autoRefund.afterSale.events.at(-1).actor === 'system' && autoRefund.afterSale.events.at(-1).message.includes('系统自动同意退款') && autoRefund.order.status === 'refunded' && autoRefund.requiresStockRestore === true);
const autoReturn = core.decideAfterSale({ ...pendOrder, afterSales: [{ ...pendingRecord('AS-PR'), type: 'return-refund', requestedAt: T0 }] }, 'AS-PR', { approve: true, auto: true }, T0 + 25 * HOUR);
check('A26 纯函数自动同意退货退款：approved、actor=system、事件注明系统自动同意退货退款、主状态不变', autoReturn.ok && autoReturn.outcome === 'approved' && autoReturn.afterSale.status === 'approved' && autoReturn.afterSale.decidedBy === 'system' && autoReturn.afterSale.events.at(-1).actor === 'system' && autoReturn.afterSale.events.at(-1).message.includes('系统自动同意退货退款') && autoReturn.order.status === 'paid' && autoReturn.requiresStockRestore === false);
const autoConfirm = core.confirmReturnReceived(returningOrder, 'AS-R1', { auto: true, note: 'SLA auto' }, T0 + 3 * HOUR + 49 * HOUR);
check('A27 纯函数自动确认退货：refunded、actor=system、事件注明系统自动确认并退款', autoConfirm.ok && autoConfirm.outcome === 'refunded' && autoConfirm.afterSale.decidedBy === 'system' && autoConfirm.afterSale.events.at(-1).actor === 'system' && autoConfirm.afterSale.events.at(-1).message.includes('系统自动确认并退款') && autoConfirm.order.status === 'refunded');
check('A28 人工审核文案保持原样（不传 auto）', core.decideAfterSale(pendOrder, 'AS-P1', { approve: true, note: '' }, T0 + HOUR).afterSale.events.at(-1).message === '商家同意退款，退款已完成（演示）' && core.confirmReturnReceived(returningOrder, 'AS-R1', {}, T0 + 4 * HOUR).afterSale.events.at(-1).message === '退货已签收，退款已完成（演示）');
check('A29 summary.latestAuto 识别系统自动处理；时间线含 system 事件', core.orderAfterSaleSummary(autoRefund.order, T0 + 26 * HOUR).latestAuto === true && core.orderTimeline(autoRefund.order).some((e) => e.type === 'after-sale:refunded' && e.actor === 'system'));
check('A30 旧订单缺字段：summary 返回 usedCount 0 / maxApplies 3 / sla 无截止且不抛错', (() => { const s = core.orderAfterSaleSummary({ id: 'OLD', status: 'paid', totalCents: 100, createdAt: T0, paidAt: T0 }, T0 + 100 * DAY); return s.usedCount === 0 && s.maxApplies === 3 && s.remainingCount === 3 && s.applyLimitReached === false && s.sla.shipOverdue === true && s.sla.hasActive === false && s.inWindow === true; })());

/* ================================================================== *
 * B. 纯函数：商家服务分（core/merchant-reputation.js）
 * ================================================================== */
section('B. 纯函数：§1.2 商家平台服务分 / adverse 去重 / 扣分 / 提醒');
check('B1 存储键与初始分口径', repCore.REPUTATION_STORAGE_KEY === 'sxg:merchant:reputation' && repCore.INITIAL_SERVICE_SCORE === 100 && repCore.ADVERSE_BUYERS_PER_DEDUCTION === 3 && repCore.SCORE_PENALTY_PER_TIER === 10);
const rep0 = repCore.createReputationState(T0);
check('B2 初始 state：score=100、无事件/无买家/无扣分/无提醒', rep0.serviceScore === 100 && rep0.initialScore === 100 && rep0.adverseEvents.length === 0 && rep0.adverseBuyers.length === 0 && rep0.deductions.length === 0 && rep0.warnings.length === 0 && repCore.pendingWarningOf(rep0) === null);
check('B3 normalize(null / 乱值) 回落初始 state', repCore.normalizeReputationState(null, T0).serviceScore === 100 && repCore.normalizeReputationState('oops', T0).adverseEvents.length === 0 && repCore.normalizeReputationState({ adverseEvents: 'x', warnings: 3 }, T0).serviceScore === 100);
const scoreTable = [[0, 100], [2, 100], [3, 90], [5, 90], [6, 80], [8, 80], [9, 70], [30, 0], [31, 0], [33, 0]];
check('B4 computeServiceScore：每 3 位不同用户 -10（3→90 / 6→80 / 9→70 / 30→0 封底）', scoreTable.every(([n, s]) => repCore.computeServiceScore(n) === s), JSON.stringify(scoreTable.map(([n]) => repCore.computeServiceScore(n))));

let st = rep0;
const r1 = repCore.recordAdverse(st, { buyerUserId: 'u-buyer-1', type: 'after-sale-rejected', orderId: 'O1', afterSaleId: 'AS-1', at: T0 + 1, note: '拒绝' }, T0 + 1);
st = r1.state;
check('B5 第 1 位不同买家 adverse：记录事件/买家，不扣分、不生成提醒', r1.changed && r1.newBuyer && !r1.deductionTriggered && r1.warning === null && st.serviceScore === 100 && st.adverseBuyers.length === 1 && st.adverseEvents.length === 1 && st.adverseEvents[0].buyerUserId === 'u-buyer-1' && st.adverseEvents[0].type === 'after-sale-rejected' && st.adverseEvents[0].orderId === 'O1' && st.adverseEvents[0].afterSaleId === 'AS-1' && st.adverseEvents[0].at === T0 + 1);
const r2 = repCore.recordAdverse(st, { buyerUserId: 'u-buyer-2', type: 'after-sale-timeout', orderId: 'O2', afterSaleId: 'AS-2', at: T0 + 2 }, T0 + 2);
st = r2.state;
check('B6 第 2 位不同买家：仍 100 分、无扣分、无提醒', r2.changed && r2.newBuyer && !r2.deductionTriggered && st.serviceScore === 100 && st.adverseBuyers.length === 2 && st.deductions.length === 0 && st.warnings.length === 0);
const r3 = repCore.recordAdverse(st, { buyerUserId: 'u-buyer-3', type: 'shipping-delay', orderId: 'O3', afterSaleId: '', at: T0 + 3 }, T0 + 3);
st = r3.state;
check('B7 第 3 位不同买家 → 扣 10 分（100→90）+ deduction + warning', r3.changed && r3.newBuyer && r3.deductionTriggered && r3.deduction && r3.deduction.points === -10 && r3.deduction.scoreBefore === 100 && r3.deduction.scoreAfter === 90 && r3.deduction.distinctBuyers === 3 && st.serviceScore === 90 && st.deductions.length === 1 && st.warnings.length === 1);
check('B8 warning：未确认、message 含 3 位不同用户 / 降低 10 分 / 当前 90 分 / 规范操作', r3.warning && r3.warning.acknowledged === false && r3.warning.acknowledgedAt === 0 && r3.warning.message.includes('3 位不同用户') && r3.warning.message.includes('降低 10 分') && r3.warning.message.includes('当前 90 分') && r3.warning.message.includes('规范操作') && r3.warning.id && r3.warning.tier === 1);
check('B9 pendingWarningOf 返回该未确认提醒；newBuyers 为进入该档位的 3 位买家', repCore.pendingWarningOf(st).id === r3.warning.id && JSON.stringify(r3.newBuyers) === JSON.stringify(['u-buyer-1', 'u-buyer-2', 'u-buyer-3']) && st.deductions[0].newBuyerIds.length === 3);
const dup = repCore.recordAdverse(st, { buyerUserId: 'u-buyer-3', type: 'shipping-delay', orderId: 'O3', afterSaleId: '', at: T0 + 3 }, T0 + 3);
check('B10 相同事件重放幂等：changed=false / duplicate=true / 分数与提醒不变', dup.changed === false && dup.duplicate === true && dup.state.serviceScore === 90 && dup.state.adverseEvents.length === 3 && dup.state.warnings.length === 1 && dup.deductionTriggered === false);
const sameBuyer = repCore.recordAdverse(st, { buyerUserId: 'u-buyer-1', type: 'after-sale-timeout', orderId: 'O1B', afterSaleId: 'AS-1B', at: T0 + 4 }, T0 + 4);
st = sameBuyer.state;
check('B11 同一买家新增不同事件：事件留审计（4 条），不发新买家名额、不扣分、不新提醒', sameBuyer.changed === true && sameBuyer.newBuyer === false && !sameBuyer.deductionTriggered && sameBuyer.warning === null && st.adverseEvents.length === 4 && st.adverseBuyers.length === 3 && st.serviceScore === 90 && st.warnings.length === 1);
const r4 = repCore.recordAdverse(st, { buyerUserId: 'u-buyer-4', type: 'after-sale-rejected', orderId: 'O4', afterSaleId: 'AS-4', at: T0 + 5 }, T0 + 5); st = r4.state;
const r5 = repCore.recordAdverse(st, { buyerUserId: 'u-buyer-5', type: 'return-confirm-timeout', orderId: 'O5', afterSaleId: 'AS-5', at: T0 + 6 }, T0 + 6); st = r5.state;
check('B12 第 4、5 位不同买家：未到 6 人门槛，仍 90 分、无新扣分/提醒', r4.changed && !r4.deductionTriggered && r5.changed && !r5.deductionTriggered && st.serviceScore === 90 && st.adverseBuyers.length === 5 && st.deductions.length === 1 && st.warnings.length === 1);
const r6 = repCore.recordAdverse(st, { buyerUserId: 'u-buyer-6', type: 'after-sale-rejected', orderId: 'O6', afterSaleId: 'AS-6', at: T0 + 7 }, T0 + 7); st = r6.state;
check('B13 第 6 位不同买家 → 再扣 10（90→80），第 2 条提醒（6 位 / 80 分）', r6.changed && r6.deductionTriggered && r6.deduction.points === -10 && st.serviceScore === 80 && st.deductions.length === 2 && st.warnings.length === 2 && st.warnings[1].message.includes('6 位不同用户') && st.warnings[1].message.includes('当前 80 分') && JSON.stringify(r6.newBuyers) === JSON.stringify(['u-buyer-4', 'u-buyer-5', 'u-buyer-6']));
check('B14 pendingWarningsOf 返回 2 条未确认提醒（按时间升序），pendingWarningOf 取最新', repCore.pendingWarningsOf(st).length === 2 && repCore.pendingWarningOf(st).id === r6.warning.id && repCore.pendingWarningsOf(st)[0].tier === 1);
const ackOne = repCore.acknowledgeWarning(st, r3.warning.id, T0 + 8);
check('B15 acknowledgeWarning 指定第 1 条：只确认它，剩 1 条未确认', ackOne.acknowledged === 1 && repCore.pendingWarningsOf(ackOne.state).length === 1 && repCore.pendingWarningOf(ackOne.state).id === r6.warning.id && ackOne.state.warnings[0].acknowledged === true && ackOne.state.warnings[0].acknowledgedAt === T0 + 8 && ackOne.state.warnings[1].acknowledged === false);
const ackAll = repCore.acknowledgeWarning(ackOne.state, undefined, T0 + 9);
check('B16 acknowledgeWarning 省略 id：确认全部剩余，pending 0；重复确认幂等 0', ackAll.acknowledged === 1 && repCore.pendingWarningsOf(ackAll.state).length === 0 && repCore.pendingWarningOf(ackAll.state) === null && repCore.acknowledgeWarning(ackAll.state, undefined, T0 + 10).acknowledged === 0);
const ackOnlyOne = repCore.acknowledgeWarning(st, r6.warning.id, T0 + 11);
check('B17 指定确认最新一条：tier1 仍待确认，pendingWarning 回到旧的 tier1', ackOnlyOne.acknowledged === 1 && repCore.pendingWarningsOf(ackOnlyOne.state).length === 1 && repCore.pendingWarningOf(ackOnlyOne.state).id === r3.warning.id);

// 边界：9 位 → 70；30 位 → 0；33 位不再产生负分 / 新扣分
let big = repCore.createReputationState(0);
let bigEvents = 0; let bigWarnings = 0;
for (let i = 1; i <= 33; i += 1) {
  const rr = repCore.recordAdverse(big, { buyerUserId: 'u-x-' + i, type: 'after-sale-rejected', orderId: 'OX' + i, afterSaleId: 'ASX' + i, at: 100 + i }, 100 + i);
  big = rr.state;
  if (rr.changed) bigEvents += 1;
  if (rr.deductionTriggered) bigWarnings += 1;
  if (i === 9) check('B18 第 9 位不同买家 → 70 分', big.serviceScore === 70 && big.deductions.length === 3);
  if (i === 30) check('B19 第 30 位不同买家 → 0 分封底（10 档 ×10 分）', big.serviceScore === 0 && big.deductions.length === 10 && big.warnings.length === 10);
  if (i === 31) check('B20 第 31 位：分数仍 0，不再产生新扣分/提醒（封底）', big.serviceScore === 0 && big.deductions.length === 10 && big.warnings.length === 10 && rr.deductionTriggered === false);
}
check('B21 33 位不同买家：事件 33 条、买家 33 位、分数 0、有效扣分档 10', big.adverseEvents.length === 33 && big.adverseBuyers.length === 33 && big.serviceScore === 0 && big.deductions.length === 10 && bigEvents === 33 && bigWarnings === 10);
check('B22 同一售后单不同 adverse 类型是不同事件（key 含 type）', repCore.adverseEventKey('after-sale-rejected', 'O', 'AS') !== repCore.adverseEventKey('after-sale-timeout', 'O', 'AS') && repCore.adverseEventKey('shipping-delay', 'O', '') === 'shipping-delay|O|');
const legacyBuyers = repCore.normalizeReputationState({ adverseBuyers: ['u-a', 'u-b', 'u-c'], serviceScore: 100, updatedAt: T0 }, T0);
check('B23 旧/半成品 state 归一：按 3 位买家重算 90 分并补 1 条扣分审计，不伪造提醒', legacyBuyers.serviceScore === 90 && legacyBuyers.deductions.length === 1 && legacyBuyers.deductions[0].tier === 1 && legacyBuyers.adverseEvents.length === 0 && legacyBuyers.warnings.length === 0 && repCore.pendingWarningOf(legacyBuyers) === null);
check('B24 仅有旧 serviceScore 无事件无买家：保留原分数', repCore.normalizeReputationState({ serviceScore: 70 }, T0).serviceScore === 70);
check('B25 serviceStanding 摘要：分数 / 去重买家数 / 扣分次数 / 总扣分 / 等级', (() => { const s = repCore.serviceStanding(st); return s.serviceScore === 80 && s.initialScore === 100 && s.distinctBuyersCount === 6 && s.deductionsCount === 2 && s.totalDeducted === 20 && s.statusLabel === '良好' && s.pendingWarningCount === 2 && s.minScore === 0 && s.maxScore === 100; })());
check('B26 等级文案：100/90 优秀、80 良好、70 一般、50 需整改', repCore.serviceLevelLabel(100) === '优秀' && repCore.serviceLevelLabel(90) === '优秀' && repCore.serviceLevelLabel(80) === '良好' && repCore.serviceLevelLabel(70) === '一般' && repCore.serviceLevelLabel(50) === '需整改');

/* ================================================================== *
 * C. mock-api：申请上限 / 拒绝 adverse / 服务分预警 / 越权
 * ================================================================== */
section('C. mock-api：§1.1 3 次上限 + §1.2 拒绝 adverse / 3 人扣分 / 提醒 / 通知 / 角色守卫');
await fresh();
await loginAs('13800138000');
const oLimit = await placeOrder(1); const limitId = oLimit.ok ? oLimit.data.order.id : 'NONE';
check('C1 创建测试订单（买家 A）', oLimit.ok && oLimit.data.order.status === 'paid');
let limRes = await api.applyAfterSale({ orderId: limitId, type: 'refund', reason: '上限测试第1次' });
check('C2 第 1 次申请成功，quota used 1 / remaining 2', limRes.ok && limRes.data.quota.used === 1 && limRes.data.quota.remaining === 2 && limRes.data.quota.max === 3);
let idTmp = storedOrder(BUYER, limitId).afterSales[0].id;
check('C3 active 期间第 2 次申请被拒 AFTER_SALE_ACTIVE（不会消耗次数）', (await api.applyAfterSale({ orderId: limitId, type: 'refund', reason: 'active 重复申请' })).error.code === 'AFTER_SALE_ACTIVE' && storedOrder(BUYER, limitId).afterSales.length === 1);
await api.cancelAfterSaleRequest({ orderId: limitId, afterSaleId: idTmp });
limRes = await api.applyAfterSale({ orderId: limitId, type: 'refund', reason: '上限测试第2次' });
check('C4 撤销后可再次申请（第 2 次，记录保留不重置）', limRes.ok && limRes.data.quota.used === 2 && limRes.data.quota.remaining === 1 && storedOrder(BUYER, limitId).afterSales.length === 2 && storedOrder(BUYER, limitId).afterSales[0].status === 'cancelled');
await api.cancelAfterSaleRequest({ orderId: limitId, afterSaleId: storedOrder(BUYER, limitId).afterSales[1].id });
limRes = await api.applyAfterSale({ orderId: limitId, type: 'refund', reason: '上限测试第3次' });
check('C5 第 3 次申请成功：used 3 / remaining 0 / limitReached=true', limRes.ok && limRes.data.quota.used === 3 && limRes.data.quota.remaining === 0 && limRes.data.quota.limitReached === true && storedOrder(BUYER, limitId).afterSales.length === 3);
await api.cancelAfterSaleRequest({ orderId: limitId, afterSaleId: storedOrder(BUYER, limitId).afterSales[2].id });
const lim4 = await api.applyAfterSale({ orderId: limitId, type: 'refund', reason: '上限测试第4次' });
check('C6 API 第 4 次申请 → AFTER_SALE_APPLY_LIMIT（含中文 message / field）', lim4.ok === false && lim4.error.code === 'AFTER_SALE_APPLY_LIMIT' && /上限/.test(lim4.error.message) && lim4.error.field === 'orderId');
check('C7 第 4 次被拒后旧记录完整保留（3 条 cancelled，不删除/不覆盖）', storedOrder(BUYER, limitId).afterSales.length === 3 && storedOrder(BUYER, limitId).afterSales.every((r) => r.status === 'cancelled') && storedOrder(BUYER, limitId).status === 'paid');
const ordersLimit = await api.getOrders({});
const sumLimit = core.orderAfterSaleSummary(ordersLimit.data.orders.find((o) => o.id === limitId));
check('C8 getOrders 返回的最新售后记录可用于派生 used 3 / limitReached；仍可进入全部申请次数', sumLimit.usedCount === 3 && sumLimit.applyLimitReached === true && sumLimit.canApplyCode === 'AFTER_SALE_APPLY_LIMIT');
const svc0 = await api.getMerchantServiceSummary();
check('C9 买家可读服务分摘要（初始 100、上限 3、SLA 小时数，仅聚合无审计明细）', svc0.ok && svc0.data.serviceScore === 100 && svc0.data.policy.maxApplies === 3 && svc0.data.policy.slaHours.PENDING_AUTO_APPROVE === 24 && svc0.data.policy.slaHours.RETURN_AUTO_CONFIRM === 48 && !JSON.stringify(svc0.data).includes('buyerUserId') && !JSON.stringify(svc0.data).includes('afterSaleId'));

// 取消 / 同意 不计 adverse
await loginAs('13700137000');
let repNow = await api.getMerchantReputation({ scan: false });
check('C10 初始商家服务分 100 / 不同用户 0 / 无扣分 / 无提醒', repNow.ok && repNow.data.reputation.serviceScore === 100 && repNow.data.reputation.distinctBuyersCount === 0 && repNow.data.reputation.deductionsCount === 0 && repNow.data.reputation.pendingWarning === null && repNow.data.reputation.policy.slaHours.PENDING_AUTO_APPROVE === 24);
check('C11 买家取消 / active 重复 / 上限拒绝均未产生 adverse（撤销不计入）', rawReputation() === null || (rawReputation().adverseEvents || []).length === 0);

// 拒绝流程：买家 A、B、C（真实 A/B 账号 + 注入买家 C 的 pending 单）
await loginAs('13800138000');
const oA1 = await placeOrder(1); const oa1 = oA1.ok ? oA1.data.order.id : 'NONE';
const apA1 = await api.applyAfterSale({ orderId: oa1, type: 'refund', reason: 'A 第 1 次申请' }); const asA1 = apA1.data.afterSale.id;
await loginAs('13700137000');
const rejEmpty = await api.decideAfterSale({ orderId: oa1, afterSaleId: asA1, approve: false, note: '' });
check('C12 拒绝空原因被拒 → AFTER_SALE_DECISION_NOTE_INVALID，不产生 adverse', rejEmpty.ok === false && rejEmpty.error.code === 'AFTER_SALE_DECISION_NOTE_INVALID' && (rawReputation() === null || rawReputation().adverseEvents.length === 0));
const rejA1 = await api.decideAfterSale({ orderId: oa1, afterSaleId: asA1, approve: false, note: '商品已备货，暂不支持无理由退款' });
check('C13 商家拒绝 A 的售后：rejected；记录 adverse（after-sale-rejected / buyerUserId=A / orderId / afterSaleId）；第 1 人 100 分无提醒', rejA1.ok && rejA1.data.outcome === 'rejected' && rejA1.data.reputation.changed === true && rejA1.data.reputation.warningTriggered === false && rejA1.data.reputation.serviceScore === 100 && rawReputation().adverseEvents.length === 1 && rawReputation().adverseEvents[0].buyerUserId === BUYER && rawReputation().adverseEvents[0].type === 'after-sale-rejected' && rawReputation().adverseEvents[0].orderId === oa1 && rawReputation().adverseEvents[0].afterSaleId === asA1 && rawReputation().serviceScore === 100 && rawReputation().warnings.length === 0);
check('C14 拒绝后主状态仍 paid、库存未回补', storedOrder(BUYER, oa1).status === 'paid' && storedOrder(BUYER, oa1).afterSales[0].stockRestored === false);
// A 的第二次拒绝：不同订单，同买家 → 去重不新增名额
await loginAs('13800138000');
const oA2 = await placeOrder(1); const oa2 = oA2.ok ? oA2.data.order.id : 'NONE';
const apA2 = await api.applyAfterSale({ orderId: oa2, type: 'refund', reason: 'A 第 2 次申请' }); const asA2 = apA2.data.afterSale.id;
await loginAs('13700137000');
const rejA2 = await api.decideAfterSale({ orderId: oa2, afterSaleId: asA2, approve: false, note: '同样拒绝' });
check('C15 同一买家 A 再次被拒：事件追加（2 条）但不同买家仍 1 位、100 分、无提醒', rejA2.ok && rejA2.data.reputation.changed === true && rawReputation().adverseEvents.length === 2 && rawReputation().adverseBuyers.length === 1 && rawReputation().serviceScore === 100 && rawReputation().warnings.length === 0);
// 买家 B（演示账号 13900139000）真实下单 → 申请 → 拒绝
await loginAs('13900139000');
const oB = await placeOrder(1, 'p-1012', 's-150', { name: '测试收货人', phone: '13900139000', address: '上海市浦东新区测试路 2 号' });
const obId = oB.ok ? oB.data.order.id : 'NONE';
const apB = await api.applyAfterSale({ orderId: obId, type: 'refund', reason: 'B 的退款申请' });
const asB = apB.ok ? apB.data.afterSale.id : 'NONE';
check('C16 买家 B 可下单并申请售后（待处理）', oB.ok && apB.ok && storedOrder(BUYER_B, obId).afterSales[0].status === 'pending');
await loginAs('13700137000');
const rejB = await api.decideAfterSale({ orderId: obId, afterSaleId: asB, approve: false, note: 'B 单已发货准备中', ownerUserId: BUYER_B });
check('C17 拒绝 B：第 2 位不同买家，仍 100 分、无提醒、事件 3 条', rejB.ok && rawReputation().adverseBuyers.length === 2 && rawReputation().serviceScore === 100 && rawReputation().warnings.length === 0 && rawReputation().adverseEvents.length === 3);
// 买家 C 注入 pending 单 → 拒绝 → 第 3 位不同买家 → 扣 10 分 + 提醒 + 通知
const C_USER = 'u-15200000003';
injectOrder(C_USER, makeOrder(C_USER, 'SO-V2-C1', { shopName: '测试店', itemsCount: 1, afterSales: [pendingRecord('AS-V2-C1')] }));
const rejC = await api.decideAfterSale({ orderId: 'SO-V2-C1', afterSaleId: 'AS-V2-C1', approve: false, note: 'C 单拒绝测试', ownerUserId: C_USER });
check('C18 拒绝第 3 位不同买家 C：触发扣分 100→90、warningTriggered=true', rejC.ok && rejC.data.outcome === 'rejected' && rejC.data.reputation.warningTriggered === true && rejC.data.reputation.serviceScore === 90 && rawReputation().serviceScore === 90 && rawReputation().adverseBuyers.length === 3 && rawReputation().adverseEvents.length === 4);
check('C19 生成 pendingWarning（未确认）并写入审计：deductions 1 条、warning 文案 3 位用户 / -10 分 / 当前 90 分', (() => { const rr = rawReputation(); const w = rr.warnings[0]; return rr.warnings.length === 1 && w.acknowledged === false && w.points === -10 && w.distinctBuyers === 3 && w.scoreBefore === 100 && w.scoreAfter === 90 && w.message.includes('3 位不同用户') && w.message.includes('当前 90 分') && rr.deductions.length === 1 && rr.deductions[0].points === -10 && JSON.stringify(rr.deductions[0].newBuyerIds) === JSON.stringify([BUYER, BUYER_B, C_USER]); })());
const notifAfterC = rawNotifications();
check('C20 扣分触发角色通知：role:factory「商家服务分已降低」含 3 位不同用户 / 当前 90 分', notifAfterC.some((n) => n.to === 'role:factory' && n.type === 'merchant-reputation-warning' && n.title === '商家服务分已降低' && n.body.includes('3 位不同用户') && n.body.includes('90 分')));
check('C21 给相应买家平台反馈：A / B / C 各收到「平台服务保障反馈」通知（提到 90 分）', [BUYER, BUYER_B, C_USER].every((uid) => notifAfterC.some((n) => n.to === uid && n.type === 'merchant-service-feedback' && n.title === '平台服务保障反馈' && n.body.includes('90 分'))));
// 工厂读服务分：脱敏 + pendingWarning 可见
const repFactory = await api.getMerchantReputation({ scan: false });
const repJson = JSON.stringify(repFactory.data);
check('C22 工厂 getMerchantReputation：90 分 / 3 位 / 扣 10 / pendingWarning 可见 / buyerRef 掩码', repFactory.ok && repFactory.data.reputation.serviceScore === 90 && repFactory.data.reputation.distinctBuyersCount === 3 && repFactory.data.reputation.totalDeducted === 10 && repFactory.data.reputation.pendingWarning && repFactory.data.reputation.pendingWarning.id === rawReputation().warnings[0].id && repFactory.data.reputation.pendingWarning.acknowledged === false && repFactory.data.reputation.adverseEvents.every((e) => e.buyerRef && e.buyerRef.includes('****')));
check('C23 工厂服务分响应不泄漏原始 buyerUserId / 手机号 / passwordHash', !repJson.includes(BUYER) && !repJson.includes(BUYER_B) && !repJson.includes(C_USER) && !repJson.includes('13800138000') && !repJson.includes('15200000003') && !repJson.includes('passwordHash'));
await loginAs('13800138000');
const repBuyer = await api.getMerchantReputation({ scan: false });
const ackBuyer = await api.acknowledgeMerchantWarning(rawReputation().warnings[0].id);
check('C24 买家可只读 getMerchantReputation（脱敏），但确认提醒 → FORBIDDEN 且提醒仍未确认', repBuyer.ok && repBuyer.data.reputation.serviceScore === 90 && !JSON.stringify(repBuyer.data).includes(BUYER) && ackBuyer.ok === false && ackBuyer.error.code === 'FORBIDDEN' && rawReputation().warnings[0].acknowledged === false);
const svcBuyer = await api.getMerchantServiceSummary();
check('C25 买家服务分摘要显示 90 分 / 优秀 / 已扣 10 分', svcBuyer.ok && svcBuyer.data.serviceScore === 90 && svcBuyer.data.totalDeducted === 10 && svcBuyer.data.statusLabel === '优秀');
const notifBuyerA = await api.listMyNotifications();
check('C26 买家 A 订单页可读到被拒通知 + 平台服务保障反馈（不含原始 buyerUserId 字段）', notifBuyerA.ok && notifBuyerA.data.notifications.some((n) => n.type === 'after-sale-rejected' && n.orderId === oa1) && notifBuyerA.data.notifications.some((n) => n.type === 'merchant-service-feedback') && notifBuyerA.data.notifications.every((n) => n.to === BUYER));
await api.logout();
check('C27 未登录访问新 API：getMerchantReputation / acknowledgeMerchantWarning / getMerchantServiceSummary 全部 UNAUTHORIZED', (await api.getMerchantReputation({ scan: false })).error.code === 'UNAUTHORIZED' && (await api.acknowledgeMerchantWarning('x')).error.code === 'UNAUTHORIZED' && (await api.getMerchantServiceSummary()).error.code === 'UNAUTHORIZED');
// 工厂确认关闭提醒
await loginAs('13700137000');
const warnId1 = rawReputation().warnings[0].id;
const ackF = await api.acknowledgeMerchantWarning(warnId1);
check('C28 工厂确认关闭提醒：acknowledged=1，pendingWarning 清空，分数仍 90', ackF.ok && ackF.data.acknowledged === 1 && ackF.data.reputation.pendingWarning === null && ackF.data.reputation.pendingWarningCount === 0 && ackF.data.reputation.serviceScore === 90 && rawReputation().warnings[0].acknowledged === true);
const ackF2 = await api.acknowledgeMerchantWarning(warnId1);
check('C29 重复确认：acknowledged=0，状态幂等', ackF2.ok && ackF2.data.acknowledged === 0 && ackF2.data.reputation.pendingWarning === null);

// 第 4/5 位不扣分，第 6 位再扣 10 → 80，生成新 pendingWarning
for (const [idx, uid] of [[4, 'u-15200000004'], [5, 'u-15200000005']]) {
  injectOrder(uid, makeOrder(uid, 'SO-V2-C' + idx, { afterSales: [pendingRecord('AS-V2-C' + idx)] }));
}
for (const [idx, uid] of [[4, 'u-15200000004'], [5, 'u-15200000005'], [6, 'u-15200000006']]) {
  if (idx === 6) injectOrder(uid, makeOrder(uid, 'SO-V2-C6', { afterSales: [pendingRecord('AS-V2-C6')] }));
  const rr = await api.decideAfterSale({ orderId: 'SO-V2-C' + idx, afterSaleId: 'AS-V2-C' + idx, approve: false, note: '拒绝第 ' + idx + ' 位', ownerUserId: uid });
  if (idx === 4) check('C30 第 4 位不同买家拒绝：仍 90 分、无新提醒', rr.ok && rr.data.outcome === 'rejected' && rr.data.reputation.warningTriggered === false && rawReputation().serviceScore === 90 && rawReputation().adverseBuyers.length === 4 && rawReputation().warnings.length === 1);
  if (idx === 5) check('C31 第 5 位不同买家拒绝：仍 90 分、无新提醒', rr.ok && rr.data.outcome === 'rejected' && rr.data.reputation.warningTriggered === false && rawReputation().serviceScore === 90 && rawReputation().adverseBuyers.length === 5 && rawReputation().warnings.length === 1);
  if (idx === 6) check('C32 第 6 位不同买家拒绝：再扣 10 → 80 分，生成第 2 条 pendingWarning（6 位 / 80 分）', rr.ok && rr.data.reputation.warningTriggered === true && rr.data.reputation.serviceScore === 80 && rawReputation().serviceScore === 80 && rawReputation().adverseBuyers.length === 6 && rawReputation().deductions.length === 2 && rawReputation().warnings.length === 2 && rawReputation().warnings[1].acknowledged === false && rawReputation().warnings[1].message.includes('6 位不同用户') && rawReputation().warnings[1].message.includes('当前 80 分'));
}
const repAfter6 = await api.getMerchantReputation({ scan: false });
check('C33 第 2 条提醒可再次弹窗（pendingWarning = 第 2 条，id 不同），历史扣分原因 2 条', repAfter6.ok && repAfter6.data.reputation.pendingWarning && repAfter6.data.reputation.pendingWarning.id === rawReputation().warnings[1].id && repAfter6.data.reputation.pendingWarning.id !== warnId1 && repAfter6.data.reputation.deductions.length === 2 && repAfter6.data.reputation.deductions[1].points === -10 && repAfter6.data.reputation.deductions[1].scoreAfter === 80);
const notifAfter6 = rawNotifications();
check('C34 第 2 档买家 D/E/F 各收到一条平台反馈，工厂收到第二条扣分通知', ['u-15200000004', 'u-15200000005', 'u-15200000006'].every((uid) => notifAfter6.some((n) => n.to === uid && n.type === 'merchant-service-feedback' && n.body.includes('80 分'))) && notifAfter6.filter((n) => n.to === 'role:factory' && n.type === 'merchant-reputation-warning').length === 2);
await api.acknowledgeMerchantWarning();
check('C35 工厂确认全部提醒后 pendingWarning=null、pendingWarningCount=0，分数仍 80', rawReputation().warnings.every((w) => w.acknowledged === true) && (await api.getMerchantReputation({ scan: false })).data.reputation.pendingWarning === null);
// 工厂履约台返回 reputation 字段且脱敏
const fvRep = await api.getFulfillmentOrders();
check('C36 getFulfillmentOrders 携带 reputation（80 分）与 stats.serviceScore=80；JSON 无原始 buyerUserId/手机号/passwordHash', fvRep.ok && fvRep.data.reputation && fvRep.data.reputation.serviceScore === 80 && fvRep.data.stats.serviceScore === 80 && fvRep.data.reputation.pendingWarning === null && !JSON.stringify(fvRep.data).includes(BUYER) && !JSON.stringify(fvRep.data).includes('15200000003') && !JSON.stringify(fvRep.data).includes('13800138000') && !JSON.stringify(fvRep.data).includes('passwordHash'));
check('C37 工厂履约台售后卡数据含 afterSaleUsage 次数与 sla（供 UI 展示次数 / 倒计时）', (() => { const card = fvRep.data.afterSales.find((x) => x.orderId === oa1); return Boolean(card) && card.order && card.order.afterSaleUsedCount === 1 && card.order.afterSaleMaxApplies === 3 && card.order.sla && card.order.sla.policy && card.order.sla.policy.PENDING_AUTO_APPROVE_MS === 24 * HOUR; })());

/* ================================================================== *
 * D. SLA 自动处理（真实扫描 / 幂等 / 通知 / 库存 / 服务分）
 * ================================================================== */
section('D. §1.2 SLA 扫描：pending>24h 自动同意 / returning>48h 自动确认 / 发货>48h 延迟 / paid 无 7 天截止');
await fresh();
await loginAs('13800138000');
const oP1 = await placeOrder(2); const p1 = oP1.ok ? oP1.data.order.id : 'NONE';
const apP1 = await api.applyAfterSale({ orderId: p1, type: 'refund', reason: 'SLA 仅退款测试' });
const asP1 = apP1.ok ? apP1.data.afterSale.id : 'NONE';
const NOW = Date.now();
let oTmp = storedOrder(BUYER, p1); oTmp.afterSales[0].requestedAt = NOW - 23 * HOUR; writeRawOrders(BUYER, rawOrders(BUYER).map((o) => (o.id === p1 ? oTmp : o)));
const pStockBefore = stockOf('p-1012');
const scanEarly = await api.runAfterSaleSlaScan({ now: NOW });
check('D1 pending 23h（未超 24h）扫描：不自动处理、不记 adverse、订单仍 pending', scanEarly.ok && scanEarly.data.autoApprovedRefund === 0 && scanEarly.data.adverseRecorded === 0 && storedOrder(BUYER, p1).status === 'paid' && storedOrder(BUYER, p1).afterSales[0].status === 'pending' && rawReputation() === null);
// 23h59m 边界前（用 23.5h 安全值）+ 精确定界已由纯函数覆盖
oTmp = storedOrder(BUYER, p1); oTmp.afterSales[0].requestedAt = NOW - 24 * HOUR - 5000; writeRawOrders(BUYER, rawOrders(BUYER).map((o) => (o.id === p1 ? oTmp : o)));
const scanP1 = await api.runAfterSaleSlaScan({ now: NOW });
const p1Order = storedOrder(BUYER, p1);
const p1Record = p1Order.afterSales[0];
const availAfterP1 = (await api.getProducts({})).data.list.find((p) => p.id === 'p-1012').stockAvailable;
check('D2 pending 超过 24h 扫描：自动同意仅退款（autoApprovedRefund=1），订单 refunded/已退款、售后 refunded、decidedBy=system', scanP1.ok && scanP1.data.autoApprovedRefund === 1 && p1Order.status === 'refunded' && p1Order.statusLabel === '已退款' && p1Record.status === 'refunded' && p1Record.decidedBy === 'system' && p1Record.refundedAt === NOW && p1Order.refundedAt === NOW);
check('D3 自动处理写事件：actor=system / type=refunded / 文案含「系统自动同意退款」', p1Record.events.length === 2 && p1Record.events[1].actor === 'system' && p1Record.events[1].type === 'refunded' && p1Record.events[1].message.includes('系统自动同意退款') && p1Record.events[1].message.includes('超过 24 小时') && p1Record.events[1].at === NOW);
check('D4 自动退款回补库存一次：商品 stock +2、stockAvailable +2、批次 soldQty -2 且回补信息落库', stockOf('p-1012') === pStockBefore + 2 && availAfterP1 === 600 && p1Record.stockRestored === true && p1Record.stockRestoreInfo.batches.length === 1 && p1Record.stockRestoreInfo.batches[0].qty === 2 && p1Record.stockRestoreInfo.batches[0].source === 'sale');
const rrP1 = rawReputation();
check('D5 超时同时记商家 adverse（after-sale-timeout，buyer=A，orderId/afterSaleId），1 位不同买家 → 100 分不扣分', rrP1 && rrP1.adverseEvents.some((e) => e.type === 'after-sale-timeout' && e.buyerUserId === BUYER && e.orderId === p1 && e.afterSaleId === asP1) && rrP1.adverseBuyers.length === 1 && rrP1.serviceScore === 100 && rrP1.warnings.length === 0);
const notifP1 = rawNotifications();
check('D6 自动处理通知买家「商家超时未处理，平台已自动同意退款（演示）」+ 通知商家角色「售后超时已自动同意退款」', notifP1.some((n) => n.to === BUYER && n.type === 'after-sale-auto-approved' && n.title.includes('自动同意退款') && n.orderId === p1 && n.afterSaleId === asP1 && n.body.includes('系统已自动同意并完成退款')) && notifP1.some((n) => n.to === 'role:factory' && n.type === 'after-sale-auto-approved' && n.orderId === p1 && n.body.includes('平台已自动同意退款')));
check('D7 自动处理后履约台/订单页读取状态准确（refunded；不重复待处理）', (await (async () => { await loginAs('13700137000'); return api.getFulfillmentOrders(); })()).data.afterSales.find((x) => x.id === asP1).status === 'refunded');
const notifCountBeforeRescan = rawNotifications().length;
const scanAgainP1 = await api.runAfterSaleSlaScan({ now: NOW + 5 * HOUR });
check('D8 重复扫描幂等：不再退款、不二次加库存、不重复事件/adverse/通知', scanAgainP1.data.autoApprovedRefund === 0 && scanAgainP1.data.adverseRecorded === 0 && stockOf('p-1012') === pStockBefore + 2 && storedOrder(BUYER, p1).afterSales[0].events.length === 2 && rawReputation().adverseEvents.length === 1 && rawNotifications().length === notifCountBeforeRescan);

// pending 退货退款 >24h → 自动 approved（不退款/不回补库存）
await loginAs('13800138000');
const oP2 = await placeOrder(1); const p2 = oP2.ok ? oP2.data.order.id : 'NONE';
await api.logout(); await loginAs('13700137000');
const shipP2 = await api.shipOrder({ orderId: p2, carrier: '顺丰速运', trackingNo: 'SFV2P2001' });
check('D9 第二单（退货退款场景）发货成功', shipP2.ok && storedOrder(BUYER, p2).status === 'shipped');
await loginAs('13800138000');
const apP2 = await api.applyAfterSale({ orderId: p2, type: 'return-refund', reason: '退货退款 SLA 测试' });
const asP2 = apP2.ok ? apP2.data.afterSale.id : 'NONE';
const NOW2 = Date.now();
oTmp = storedOrder(BUYER, p2); oTmp.afterSales[0].requestedAt = NOW2 - 25 * HOUR; writeRawOrders(BUYER, rawOrders(BUYER).map((o) => (o.id === p2 ? oTmp : o)));
const stockBeforeP2 = stockOf('p-1012');
const scanP2 = await api.runAfterSaleSlaScan({ now: NOW2 });
const p2Order = storedOrder(BUYER, p2); const p2Record = p2Order.afterSales[0];
check('D10 pending 退货退款 >24h：自动同意 → approved / decidedBy=system，订单主状态仍 shipped（不退款）', scanP2.data.autoApprovedReturn === 1 && scanP2.data.autoApprovedRefund === 0 && p2Record.status === 'approved' && p2Record.decidedBy === 'system' && p2Order.status === 'shipped' && p2Record.stockRestored === false);
check('D11 自动同意退货退款：事件 actor=system / type=approved / 文案含系统自动同意退货退款 + 买家通知待寄回 + 商家通知', p2Record.events.at(-1).actor === 'system' && p2Record.events.at(-1).type === 'approved' && p2Record.events.at(-1).message.includes('系统自动同意退货退款') && rawNotifications().some((n) => n.to === BUYER && n.orderId === p2 && n.type === 'after-sale-auto-approved' && n.title.includes('自动同意退货退款') && n.body.includes('填写退货物流')) && rawNotifications().some((n) => n.to === 'role:factory' && n.orderId === p2 && n.type === 'after-sale-auto-approved' && n.body.includes('自动同意退货退款')));
check('D12 自动同意退货退款不回补库存（商品 stock 不变、批次不回滚）且记 adverse（after-sale-timeout）', stockOf('p-1012') === stockBeforeP2 && p2Record.stockRestored === false && rawReputation().adverseEvents.some((e) => e.type === 'after-sale-timeout' && e.orderId === p2 && e.afterSaleId === asP2) && rawReputation().adverseBuyers.length === 1);
// 买家填退货物流 → returning；未超 48h 不自动确认；超过 48h 自动确认并退款
const retP2 = await api.submitAfterSaleReturn({ orderId: p2, afterSaleId: asP2, carrier: '中通快递', trackingNo: 'ZTV2P2002' });
const NOW3 = Date.now();
oTmp = storedOrder(BUYER, p2); oTmp.afterSales[0].returnedAt = NOW3 - 47 * HOUR; writeRawOrders(BUYER, rawOrders(BUYER).map((o) => (o.id === p2 ? oTmp : o)));
const stockBeforeReturnAuto = stockOf('p-1012');
const scanR1 = await api.runAfterSaleSlaScan({ now: NOW3 });
check('D13 returning 47h（未超 48h）不自动确认：仍 returning、订单仍 shipped、无新 adverse', retP2.ok && scanR1.data.autoRefundedReturn === 0 && storedOrder(BUYER, p2).afterSales[0].status === 'returning' && storedOrder(BUYER, p2).status === 'shipped' && rawReputation().adverseEvents.length === 2);
oTmp = storedOrder(BUYER, p2); oTmp.afterSales[0].returnedAt = NOW3 - 48 * HOUR - 5000; writeRawOrders(BUYER, rawOrders(BUYER).map((o) => (o.id === p2 ? oTmp : o)));
const scanR2 = await api.runAfterSaleSlaScan({ now: NOW3 });
const p2Done = storedOrder(BUYER, p2); const p2RecDone = p2Done.afterSales[0];
check('D14 returning 超过 48h 扫描：自动确认收货并退款（autoRefundedReturn=1），订单/售后 refunded，decidedBy=system', scanR2.ok && scanR2.data.autoRefundedReturn === 1 && p2Done.status === 'refunded' && p2Done.statusLabel === '已退款' && p2RecDone.status === 'refunded' && p2RecDone.decidedBy === 'system' && p2RecDone.receivedAt === NOW3 && p2RecDone.refundedAt === NOW3);
check('D15 自动确认事件 actor=system / type=refunded / 文案含系统自动确认并退款；通知买家已自动确认收货并退款 + 商家', p2RecDone.events.at(-1).actor === 'system' && p2RecDone.events.at(-1).type === 'refunded' && p2RecDone.events.at(-1).message.includes('系统自动确认并退款') && p2RecDone.events.at(-1).message.includes('48 小时') && rawNotifications().some((n) => n.to === BUYER && n.orderId === p2 && n.type === 'after-sale-auto-refunded' && n.title.includes('自动确认收货并退款') && n.body.includes('自动确认')) && rawNotifications().some((n) => n.to === 'role:factory' && n.orderId === p2 && n.type === 'after-sale-auto-refunded'));
check('D16 自动确认退款回补库存一次：商品 stock +1、批次 soldQty -1、stockRestored=true；记 adverse return-confirm-timeout', stockOf('p-1012') === stockBeforeReturnAuto + 1 && p2RecDone.stockRestored === true && p2RecDone.stockRestoreInfo.batches[0].qty === 1 && rawReputation().adverseEvents.some((e) => e.type === 'return-confirm-timeout' && e.orderId === p2 && e.afterSaleId === asP2));
check('D17 同一买家 A 的多次超时（售后 pending 超 + returning 超 + 前述）按买家去重：不同买家仍 1 位、100 分、无提醒', rawReputation().adverseBuyers.length === 1 && rawReputation().adverseEvents.length === 3 && rawReputation().serviceScore === 100 && rawReputation().warnings.length === 0 && rawReputation().adverseEvents.filter((e) => e.orderId === p2).length === 2);
const scanR3 = await api.runAfterSaleSlaScan({ now: NOW3 + 10 * HOUR });
check('D18 returning 自动退款后重复扫描幂等：不二次退款 / 不加库存 / 不重复 adverse 或通知', scanR3.data.autoRefundedReturn === 0 && scanR3.data.autoApprovedReturn === 0 && scanR3.data.adverseRecorded === 0 && stockOf('p-1012') === stockBeforeReturnAuto + 1 && rawReputation().adverseEvents.length === 3);

// paid 超过 48h 未发货：发货延迟 adverse + 通知买家 + 仅退款窗口不早失（付款 30 天）
await fresh();
await loginAs('13800138000');
const oLate = await placeOrder(3); const lateId = oLate.ok ? oLate.data.order.id : 'NONE';
const realNow = Date.now();
oTmp = storedOrder(BUYER, lateId); oTmp.paidAt = realNow - 30 * DAY; oTmp.createdAt = realNow - 30 * DAY; writeRawOrders(BUYER, rawOrders(BUYER).map((o) => (o.id === lateId ? oTmp : o)));
// 不调用内部扫描，直接注入 now 扫描 48h+1ms 前先验证未超时
const scanLateEarly = await api.runAfterSaleSlaScan({ now: oTmp.paidAt + 47 * HOUR });
check('D19 paid 付款 47h 未发货：不记发货延迟 adverse、不通知', scanLateEarly.data.shippingDelayed === 0 && rawReputation() === null && !rawNotifications().some((n) => n.to === BUYER && n.type === 'shipping-delay'));
const scanLate = await api.runAfterSaleSlaScan({ now: oTmp.paidAt + 48 * HOUR + 1000 });
const lateOrder = storedOrder(BUYER, lateId);
check('D20 paid 付款超过 48h 未发货：记发货延迟 adverse（shipping-delay，buyer=A，orderId=lateId）+ fulfillment.shippingDelayAt', scanLate.data.shippingDelayed === 1 && lateOrder.fulfillment.shippingDelayAt === oTmp.paidAt + 48 * HOUR + 1000 && rawReputation().adverseEvents.some((e) => e.type === 'shipping-delay' && e.buyerUserId === BUYER && e.orderId === lateId && e.afterSaleId === '') && rawReputation().adverseEvents.length === 1);
check('D21 发货超时通知买家（说明可随时仅退款、超时未处理自动退款）+ 通知工厂角色', rawNotifications().some((n) => n.to === BUYER && n.type === 'shipping-delay' && n.title.includes('发货超时') && n.orderId === lateId && n.body.includes('不受 7 天限制') && n.body.includes('自动退款')) && rawNotifications().some((n) => n.to === 'role:factory' && n.type === 'shipping-delay' && n.orderId === lateId && n.body.includes('影响服务评分')));
check('D22 发货超时后订单仍 paid、不自动取消/不自动退款（等待买家申请）', lateOrder.status === 'paid' && lateOrder.afterSales.length === 0);
const notifLenLate = rawNotifications().length;
const scanLateAgain = await api.runAfterSaleSlaScan({ now: oTmp.paidAt + 60 * HOUR });
check('D23 重复扫描发货超时幂等：不再记 adverse / 不再通知', scanLateAgain.data.shippingDelayed === 0 && scanLateAgain.data.adverseRecorded === 0 && rawReputation().adverseEvents.length === 1 && rawNotifications().length === notifLenLate);
// 付款 30 天仍可申请仅退款（申请入口 API 内部会以真实 now 扫描；当前真实 now 比 paidAt+48h 大，shippingDelayAt 已写，不会重复 adverse）
const lateApply = await api.applyAfterSale({ orderId: lateId, type: 'refund', reason: '一个月没发货，申请仅退款' });
check('D24 paid 付款 30 天后仍可申请仅退款（不因 7 天失效）→ pending，主状态 paid', lateApply.ok && lateApply.data.afterSale.type === 'refund' && lateApply.data.afterSale.status === 'pending' && lateApply.data.afterSale.requestedAt > 0 && storedOrder(BUYER, lateId).status === 'paid');
// 该 pending 超 24h 由扫描自动退款（模拟 now = requestedAt + 24h + 1）
const lateAsId = lateApply.data.afterSale.id;
const lateReq = lateApply.data.afterSale.requestedAt;
const stockBeforeLate = stockOf('p-1012');
const scanLate2 = await api.runAfterSaleSlaScan({ now: lateReq + 24 * HOUR + 1 });
check('D25 发货超时的 paid 仅退款单超过 24h → 自动同意退款，订单 refunded；同一买家去重后 adverse 2 条但不同买家仍 1 位、100 分', scanLate2.data.autoApprovedRefund === 1 && storedOrder(BUYER, lateId).status === 'refunded' && storedOrder(BUYER, lateId).afterSales[0].status === 'refunded' && storedOrder(BUYER, lateId).afterSales[0].decidedBy === 'system' && stockOf('p-1012') === stockBeforeLate + 3 && rawReputation().adverseEvents.length === 2 && rawReputation().adverseBuyers.length === 1 && rawReputation().serviceScore === 100);
check('D26 发货超时 + 售后超时属于同一买家：不重复计不同用户名额、不扣分、不生成提醒', rawReputation().warnings.length === 0 && rawReputation().deductions.length === 0);

// 内部自动扫描：getOrders / listMyNotifications / getFulfillmentOrders 打开页面即触发
await fresh();
await loginAs('13800138000');
const oAuto = await placeOrder(1); const autoId = oAuto.ok ? oAuto.data.order.id : 'NONE';
const apAuto = await api.applyAfterSale({ orderId: autoId, type: 'refund', reason: '页面加载自动扫描测试' });
const asAuto = apAuto.data.afterSale.id;
oTmp = storedOrder(BUYER, autoId); oTmp.afterSales[0].requestedAt = Date.now() - 25 * HOUR; writeRawOrders(BUYER, rawOrders(BUYER).map((o) => (o.id === autoId ? oTmp : o)));
const ordersAfterAuto = await api.getOrders({});
check('D27 买家打开订单页（getOrders）即自动执行 SLA：pending 超 24h 自动退款，列表返回 refunded', ordersAfterAuto.ok && ordersAfterAuto.data.orders.find((o) => o.id === autoId).status === 'refunded' && ordersAfterAuto.data.stats.refunded === 1 && storedOrder(BUYER, autoId).afterSales[0].decidedBy === 'system');
check('D28 自动处理后买家通知可读：含「商家超时未处理，平台已自动同意退款（演示）」', (await api.listMyNotifications()).data.notifications.some((n) => n.type === 'after-sale-auto-approved' && n.orderId === autoId && n.title.includes('自动同意退款')));
// 工厂打开履约台触发扫描：注入 pending 超时订单，工厂 getFulfillmentOrders 自动处理并出现 adverse
const D_USER = 'u-15200000010';
injectOrder(D_USER, makeOrder(D_USER, 'SO-V2-D10', { afterSales: [pendingRecord('AS-V2-D10', { requestedAt: Date.now() - 25 * HOUR })] }));
await loginAs('13700137000');
const fvAuto = await api.getFulfillmentOrders();
check('D29 工厂打开履约台（getFulfillmentOrders）也自动执行 SLA：注入的 pending 超时被自动退款并记 adverse', fvAuto.ok && storedOrder(D_USER, 'SO-V2-D10').status === 'refunded' && storedOrder(D_USER, 'SO-V2-D10').afterSales[0].status === 'refunded' && storedOrder(D_USER, 'SO-V2-D10').afterSales[0].decidedBy === 'system' && rawReputation().adverseEvents.some((e) => e.buyerUserId === D_USER && e.type === 'after-sale-timeout') && rawReputation().adverseBuyers.length === 2 && rawReputation().serviceScore === 100);
// 自定义 SLA 毫秒覆盖（仅测试/扫描）
await loginAs('13800138000');
const oCustom = await placeOrder(1); const customId = oCustom.ok ? oCustom.data.order.id : 'NONE';
const apCustom = await api.applyAfterSale({ orderId: customId, type: 'refund', reason: '自定义 SLA 测试' });
const customReq = apCustom.data.afterSale.requestedAt;
const scanCustom = await api.runAfterSaleSlaScan({ now: customReq + 1500, sla: { PENDING_AUTO_APPROVE_MS: 1000, RETURN_AUTO_CONFIRM_MS: 1000, SHIPPING_DELAY_MS: 10 * DAY } });
check('D30 runAfterSaleSlaScan 支持 sla 毫秒覆盖：pending 仅过 1.5s 即按 1000ms 自动退款，且不误触发发货延迟', scanCustom.ok && scanCustom.data.policy.PENDING_AUTO_APPROVE_MS === 1000 && scanCustom.data.autoApprovedRefund === 1 && storedOrder(BUYER, customId).status === 'refunded' && scanCustom.data.shippingDelayed === 0);

/* ================================================================== *
 * E. B3 库存回补：批次可售量 / soldQty / listing 售罄复活 / 多批精确 / 旧订单 / 幂等
 * ================================================================== */
section('E. §0 B3 库存回补：商品总库存 + 销售批次可售量 / soldQty / listing / 幂等');
await fresh();
const SALE_KEY = 'sxg:sale:batches';
const FACTORY_KEY = 'sxg:factory:batches';
const seedSale = rawBatches(SALE_KEY);
const seedBatch = seedSale.find((b) => b.batchId === 'SB-p-1012-s-150');
check('E1 种子销售批次存在且含 sellable/sold/listing 字段', Boolean(seedBatch) && Number(seedBatch.sellableQty) > 0 && Number(seedBatch.soldQty) === 0 && seedBatch.listing === 'on-sale');
// 让种子批次只剩 1 件可售（soldQty = sellableQty - 1），下单 1 件后恰好售罄 → listing=sold-out
writeBatches(SALE_KEY, seedSale.map((b) => (b.batchId === 'SB-p-1012-s-150' ? { ...b, soldQty: Number(b.sellableQty) - 1, listing: 'on-sale' } : b)));
await loginAs('13800138000');
const beforeSoldOut = (await api.getProducts({})).data.list.find((p) => p.id === 'p-1012');
const batchBeforeSoldOut = rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-p-1012-s-150');
const stockBaseSoldOut = stockOf('p-1012');
const oSO = await placeOrder(1); const soId = oSO.ok ? oSO.data.order.id : 'NONE';
const afterOrderSO = (await api.getProducts({})).data.list.find((p) => p.id === 'p-1012');
const batchAfterOrderSO = rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-p-1012-s-150');
check('E2 下单 1 件后批次恰售罄：soldQty===sellableQty、listing=sold-out；stockAvailable 减 1、商品 stock 不变', oSO.ok && batchAfterOrderSO.soldQty === batchAfterOrderSO.sellableQty && batchAfterOrderSO.listing === 'sold-out' && afterOrderSO.stockAvailable === beforeSoldOut.stockAvailable - 1 && stockOf('p-1012') === stockBaseSoldOut);
check('E3 订单行保存精确批次分配 batchAllocations（batchId/qty）与 batchIds', (() => { const item = storedOrder(BUYER, soId).items[0]; return Array.isArray(item.batchAllocations) && item.batchAllocations.length === 1 && item.batchAllocations[0].batchId === 'SB-p-1012-s-150' && item.batchAllocations[0].qty === 1 && Array.isArray(item.batchIds) && item.batchIds[0] === 'SB-p-1012-s-150'; })());
const dealBefore = localStorage.getItem('sxg:events:deal') || '[]';
const apSO = await api.applyAfterSale({ orderId: soId, type: 'refund', reason: '售罄批次退款复活测试' });
await loginAs('13700137000');
const decSO = await api.decideAfterSale({ orderId: soId, afterSaleId: apSO.data.afterSale.id, approve: true });
const batchAfterRefundSO = rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-p-1012-s-150');
const afterRefundSO = (await api.getProducts({})).data.list.find((p) => p.id === 'p-1012');
const recSO = storedOrder(BUYER, soId).afterSales[0];
check('E4 退款完成：种子批次 soldQty 减 1、listing 由 sold-out 复活为 on-sale、可售量恢复', decSO.ok && batchAfterRefundSO.soldQty === batchBeforeSoldOut.soldQty && batchAfterRefundSO.listing === 'on-sale' && Number(batchAfterRefundSO.sellableQty) === Number(batchBeforeSoldOut.sellableQty) && Number(batchAfterRefundSO.soldQty) < Number(batchAfterRefundSO.sellableQty));
check('E5 商品总库存 stock +1、stockAvailable 回到下单前、商品 sale 模式恢复 batch 可售', stockOf('p-1012') === stockBaseSoldOut + 1 && afterRefundSO.stockAvailable === beforeSoldOut.stockAvailable && afterRefundSO.sale.mode === 'batch' && afterRefundSO.sale.perSpec.find((s) => s.specId === 's-150').remaining === 1);
check('E6 stockRestoreInfo 记录批次回补：source=sale / soldBefore→soldAfter / listingBefore=sold-out→listingAfter=on-sale / revived=true / approximated=false；R5 成交事件与销量回滚标记均落库', (() => { const info = recSO.stockRestoreInfo; const b = info.batches && info.batches[0]; return recSO.stockRestored === true && b && b.source === 'sale' && b.batchId === 'SB-p-1012-s-150' && b.soldBefore === batchAfterOrderSO.soldQty && b.soldAfter === batchBeforeSoldOut.soldQty && b.listingBefore === 'sold-out' && b.listingAfter === 'on-sale' && b.revived === true && b.approximated === false && b.remainingAfter === b.remainingBefore + 1 && info.dealEventsRolledBack === true && info.salesRolledBack === true && info.approximated === false && recSO.dealEventsRolledBack === true && recSO.salesRolledBack === true; })());
const dealBeforeArrSO = JSON.parse(dealBefore);
const dealAfterSO = JSON.parse(localStorage.getItem('sxg:events:deal') || '[]');
const dealAuditSO = JSON.parse(localStorage.getItem('sxg:events:deal:rollbacks') || '[]');
check('E7 R5(3)：退款完成后成交事件已移除（原含本单 event；现 sxg:events:deal 不含本单）+ 审计 sxg:events:deal:rollbacks 留痕（orderId / afterSaleId / removedQty=1）', dealBeforeArrSO.some((e) => e.orderId === soId) && !dealAfterSO.some((e) => e.orderId === soId) && dealAuditSO.some((a) => a.orderId === soId && a.afterSaleId === apSO.data.afterSale.id && a.removedQty === 1 && a.removedCount >= 1 && Array.isArray(a.removedEvents) && a.removedEvents.length >= 1));
// 重复确认 / 重复扫描幂等
const stockAfterSO = stockOf('p-1012');
const soldAfterSO = rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-p-1012-s-150').soldQty;
const repDec = await api.decideAfterSale({ orderId: soId, afterSaleId: apSO.data.afterSale.id, approve: true });
const repCon = await api.confirmAfterSaleReturn({ orderId: soId, afterSaleId: apSO.data.afterSale.id });
await api.runAfterSaleSlaScan({});
check('E8 重复确认 / 重复审核 / 重复扫描均不二次回补：stock 与批次 soldQty 不变', repDec.ok === false && repCon.ok === false && stockOf('p-1012') === stockAfterSO && rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-p-1012-s-150').soldQty === soldAfterSO && storedOrder(BUYER, soId).afterSales[0].stockRestoreInfo.batches.length === 1);

// 多批次精确回补（按 batchAllocations）
await fresh();
const baseSale = rawBatches(SALE_KEY);
const template = baseSale.find((b) => b.batchId === 'SB-p-1012-s-150');
const mkCopy = (batchId, soldQty, completedAt) => ({ ...template, batchId, lotNo: batchId + '-LOT', soldQty, completedAt, createdAt: completedAt, listing: 'on-sale', qty: 5, goodQty: 5, restockedQty: 5, sellableQty: 5 });
const multiA = mkCopy('SB-V2-MULTI-A', 4, Date.parse('2026-01-01T00:00:00Z'));
const multiB = mkCopy('SB-V2-MULTI-B', 0, Date.parse('2026-02-01T00:00:00Z'));
writeBatches(SALE_KEY, [multiA, multiB, ...baseSale.filter((b) => b.batchId !== 'SB-p-1012-s-150')]);
await loginAs('13800138000');
const pMultiBefore = (await api.getProducts({})).data.list.find((p) => p.id === 'p-1012');
const stockMultiBefore = stockOf('p-1012');
// 多批次跨批分配用 createOrderFromPlan（与 walkOrder 同一 applyBatchRulesForLines FIFO 分配；addToCart 当前按单批剩余限购）
const oMulti = await api.createOrderFromPlan({ items: [{ productId: 'p-1012', specId: 's-150', qty: 3, unitPriceCents: 1990 }], at: Date.now() });
const multiId = oMulti.ok ? oMulti.data.order.id : 'NONE';
const itemMulti = storedOrder(BUYER, multiId).items[0];
check('E9 多批次 FIFO 扣减：订单行 batchAllocations=[A:1, B:2]，A 售罄、B 剩余', oMulti.ok && JSON.stringify(itemMulti.batchAllocations) === JSON.stringify([{ batchId: 'SB-V2-MULTI-A', qty: 1 }, { batchId: 'SB-V2-MULTI-B', qty: 2 }]) && rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-V2-MULTI-A').listing === 'sold-out' && rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-V2-MULTI-B').soldQty === 2);
const apMulti = await api.applyAfterSale({ orderId: multiId, type: 'refund', reason: '多批次退款测试' });
await loginAs('13700137000');
const decMulti = await api.decideAfterSale({ orderId: multiId, afterSaleId: apMulti.data.afterSale.id, approve: true });
const batchA = rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-V2-MULTI-A');
const batchB = rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-V2-MULTI-B');
const pMultiAfter = (await api.getProducts({})).data.list.find((p) => p.id === 'p-1012');
const infoMulti = storedOrder(BUYER, multiId).afterSales[0].stockRestoreInfo;
check('E10 多批次退款按分配量精确回补：A sold 5→4（复活 on-sale）、B sold 2→0，均 approximated=false', decMulti.ok && batchA.soldQty === 4 && batchA.listing === 'on-sale' && batchB.soldQty === 0 && batchB.listing === 'on-sale' && infoMulti.batches.length === 2 && infoMulti.batches.every((b) => b.approximated === false) && infoMulti.batches.find((b) => b.batchId === 'SB-V2-MULTI-A').qty === 1 && infoMulti.batches.find((b) => b.batchId === 'SB-V2-MULTI-B').qty === 2);
check('E11 多批次退款后：商品 stock +3、stockAvailable 回到下单前', stockOf('p-1012') === stockMultiBefore + 3 && pMultiAfter.stockAvailable === pMultiBefore.stockAvailable);
// 工厂完工批次（sxg:factory:batches）回补
await fresh();
const fSeedRaw = rawBatches(FACTORY_KEY);
const fBase = { ...template, batchId: 'FB-V2-TEST-1', lotNo: 'FB-V2-LOT', productId: 'p-1012', specId: 's-150', status: 'done', goodQty: 6, restockedQty: 6, sellableQty: 6, soldQty: 5, listing: 'on-sale', completedAt: Date.parse('2026-03-01T00:00:00Z'), createdAt: Date.parse('2026-03-01T00:00:00Z') };
writeBatches(FACTORY_KEY, [...fSeedRaw.filter((b) => b.productId !== 'p-1012'), fBase]);
// 移除同规格种子销售批次，确保 FIFO 只用工厂批次
writeBatches(SALE_KEY, rawBatches(SALE_KEY).filter((b) => !(b.productId === 'p-1012' && b.specId === 's-150')));
await loginAs('13800138000');
const pFactoryBefore = (await api.getProducts({})).data.list.find((p) => p.id === 'p-1012');
const stockFactoryBefore = stockOf('p-1012');
const oF = await placeOrder(1); const fOrderId = oF.ok ? oF.data.order.id : 'NONE';
check('E12 工厂完工批次可被下单扣减：FB-V2-TEST-1 售罄（sold 6/6，listing sold-out）', oF.ok && rawBatches(FACTORY_KEY).find((b) => b.batchId === 'FB-V2-TEST-1').soldQty === 6 && rawBatches(FACTORY_KEY).find((b) => b.batchId === 'FB-V2-TEST-1').listing === 'sold-out');
const apF = await api.applyAfterSale({ orderId: fOrderId, type: 'refund', reason: '工厂批次退款' });
await loginAs('13700137000');
const decF = await api.decideAfterSale({ orderId: fOrderId, afterSaleId: apF.data.afterSale.id, approve: true });
const fBatchAfter = rawBatches(FACTORY_KEY).find((b) => b.batchId === 'FB-V2-TEST-1');
const pFactoryAfter = (await api.getProducts({})).data.list.find((p) => p.id === 'p-1012');
const infoF = storedOrder(BUYER, fOrderId).afterSales[0].stockRestoreInfo;
check('E13 工厂完工批次（sxg:factory:batches）退款回补：soldQty 6→5、listing sold-out→on-sale、source=factory、商品 stock +1、stockAvailable 恢复', decF.ok && fBatchAfter.soldQty === 5 && fBatchAfter.listing === 'on-sale' && infoF.batches[0].source === 'factory' && infoF.batches[0].batchId === 'FB-V2-TEST-1' && infoF.batches[0].listingAfter === 'on-sale' && infoF.batches[0].revived === true && stockOf('p-1012') === stockFactoryBefore + 1 && pFactoryAfter.stockAvailable === pFactoryBefore.stockAvailable);
check('E14 不污染另一存储：种子销售批次未被写入该工厂批次', !rawBatches(SALE_KEY).some((b) => b.batchId === 'FB-V2-TEST-1'));

// 旧订单兼容（无 batchAllocations，仅 batchIds）
await fresh();
const saleOld = rawBatches(SALE_KEY);
writeBatches(SALE_KEY, saleOld.map((b) => (b.batchId === 'SB-p-1012-s-150' ? { ...b, soldQty: 5, listing: 'on-sale' } : b)));
await loginAs('13800138000');
const oldBatchStockBefore = stockOf('p-1012');
injectOrder(BUYER, makeOrder(BUYER, 'SO-V2-OLD-BATCH', { items: [{ lineId: BUYER + ':p-1012:s-150', productId: 'p-1012', specId: 's-150', title: '旧订单商品', specLabel: '150 只', qty: 2, priceCents: 1990, lineTotalCents: 3980, batchIds: ['SB-p-1012-s-150'] }], itemsCount: 2, totalCents: 3980 }));
const apOld = await api.applyAfterSale({ orderId: 'SO-V2-OLD-BATCH', type: 'refund', reason: '旧订单无分配明细退款' });
await loginAs('13700137000');
const decOld = await api.decideAfterSale({ orderId: 'SO-V2-OLD-BATCH', afterSaleId: apOld.data.afterSale.id, approve: true });
const oldBatchAfter = rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-p-1012-s-150');
const infoOld = storedOrder(BUYER, 'SO-V2-OLD-BATCH').afterSales[0].stockRestoreInfo;
check('E15 旧订单仅 batchIds（单批）：退款回补 soldQty 5→3、商品 stock +2、批次记录 approximated=false', decOld.ok && oldBatchAfter.soldQty === 3 && stockOf('p-1012') === oldBatchStockBefore + 2 && infoOld.batches.length === 1 && infoOld.batches[0].qty === 2 && infoOld.batches[0].approximated === false && infoOld.batches[0].source === 'sale');
// 旧多批订单近似回补（仅 batchIds）
const multiFallbackA = mkCopy('SB-V2-FB-A', 1, Date.parse('2026-01-01T00:00:00Z'));
const multiFallbackB = mkCopy('SB-V2-FB-B', 3, Date.parse('2026-02-01T00:00:00Z'));
writeBatches(SALE_KEY, [multiFallbackA, multiFallbackB, ...rawBatches(SALE_KEY).filter((b) => b.batchId !== 'SB-p-1012-s-150')]);
injectOrder(BUYER, makeOrder(BUYER, 'SO-V2-OLD-MULTI', { items: [{ lineId: BUYER + ':p-1012:s-150', productId: 'p-1012', specId: 's-150', title: '旧多批订单', specLabel: '150 只', qty: 3, priceCents: 1990, lineTotalCents: 5970, batchIds: ['SB-V2-FB-A', 'SB-V2-FB-B'] }], itemsCount: 3, totalCents: 5970 }));
await loginAs('13800138000');
const apOldMulti = await api.applyAfterSale({ orderId: 'SO-V2-OLD-MULTI', type: 'refund', reason: '旧多批订单退款' });
await loginAs('13700137000');
const decOldMulti = await api.decideAfterSale({ orderId: 'SO-V2-OLD-MULTI', afterSaleId: apOldMulti.data.afterSale.id, approve: true });
const fbA = rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-V2-FB-A');
const fbB = rawBatches(SALE_KEY).find((b) => b.batchId === 'SB-V2-FB-B');
const infoOldMulti = storedOrder(BUYER, 'SO-V2-OLD-MULTI').afterSales[0].stockRestoreInfo;
check('E16 旧订单仅 batchIds（多批无分配量）：按 FIFO 顺序 + soldQty 上限近似回补（总减 3、approximated=true 并记录）', decOldMulti.ok && (1 - fbA.soldQty) + (3 - fbB.soldQty) === 3 && infoOldMulti.approximated === true && infoOldMulti.batches.length === 2 && infoOldMulti.batches.every((b) => b.approximated === true));
// 旧订单退款后批次结构/商品可售统计不崩
const prodsOld = await api.getProducts({});
check('E17 旧订单退款后商品目录 / 可售统计仍可正常读取（无异常、sale.perSpec 数值合法）', prodsOld.ok && prodsOld.data.list.find((p) => p.id === 'p-1012').sale.perSpec.every((s) => Number.isFinite(s.remaining) && s.remaining >= 0));
// 已删除商品：跳过商品库存回补并记录 skipped，不阻断退款
await loginAs('13800138000');
injectOrder(BUYER, makeOrder(BUYER, 'SO-V2-MISSING-PRODUCT', { items: [{ lineId: BUYER + ':p-deleted:s-1', productId: 'p-deleted-v2', specId: 's-1', title: '已删除商品', qty: 1, priceCents: 100, lineTotalCents: 100 }], itemsCount: 1, totalCents: 100 }));
const apMissing = await api.applyAfterSale({ orderId: 'SO-V2-MISSING-PRODUCT', type: 'refund', reason: '商品已删除退款' });
await loginAs('13700137000');
const decMissing = await api.decideAfterSale({ orderId: 'SO-V2-MISSING-PRODUCT', afterSaleId: apMissing.data.afterSale.id, approve: true });
check('E18 商品已删除时：退款仍完成（stockRestored=true），skipped 记录 product-not-found，不崩', decMissing.ok && storedOrder(BUYER, 'SO-V2-MISSING-PRODUCT').status === 'refunded' && storedOrder(BUYER, 'SO-V2-MISSING-PRODUCT').afterSales[0].stockRestored === true && storedOrder(BUYER, 'SO-V2-MISSING-PRODUCT').afterSales[0].stockRestoreInfo.skipped.some((s) => s.productId === 'p-deleted-v2' && s.reason === 'product-not-found'));

/* ================================================================== *
 * F. 旧订单 / 旧 state 兼容 + 角色守卫复核
 * ================================================================== */
section('F. 旧数据兼容与角色守卫复核');
await fresh();
await loginAs('13800138000');
const veryOld = makeOrder(BUYER, 'SO-V2-ANCIENT', { paidAt: Date.now() - 60 * DAY, createdAt: Date.now() - 60 * DAY, fulfillment: undefined, afterSales: undefined });
delete veryOld.fulfillment; delete veryOld.afterSales;
injectOrder(BUYER, veryOld);
const ordAncient = await api.getOrders({});
const ancientLoaded = ordAncient.ok ? ordAncient.data.orders.find((o) => o.id === 'SO-V2-ANCIENT') : null;
check('F1 旧 paid 订单缺 fulfillment/afterSales：getOrders 不崩、读取正常', Boolean(ancientLoaded) && ancientLoaded.status === 'paid');
const sumAncient = core.orderAfterSaleSummary(ancientLoaded, T0 + 100 * DAY);
check('F2 旧 paid 订单摘要：used 0 / remaining 3 / paid 无截止可申请 / 发货已超时', sumAncient.usedCount === 0 && sumAncient.remainingCount === 3 && sumAncient.canApply === true && sumAncient.inWindow === true && sumAncient.sla.shipOverdue === true);
const apAncient = await api.applyAfterSale({ orderId: 'SO-V2-ANCIENT', type: 'refund', reason: '很久以前的未发货订单退款' });
check('F3 旧 paid 订单（付款 60 天+）仍可申请仅退款成功；内部扫描补记发货延迟 adverse', apAncient.ok && apAncient.data.afterSale.status === 'pending' && storedOrder(BUYER, 'SO-V2-ANCIENT').fulfillment && storedOrder(BUYER, 'SO-V2-ANCIENT').fulfillment.shippingDelayAt > 0 && rawReputation() && rawReputation().adverseEvents.some((e) => e.type === 'shipping-delay' && e.orderId === 'SO-V2-ANCIENT'));
const legacyThree = { id: 'AS-L1', type: 'refund', status: 'rejected', reason: '旧记录' };
const legacyOrder = makeOrder(BUYER, 'SO-V2-LEGACY-3', { afterSales: [{ ...legacyThree, id: 'AS-L1', status: 'rejected' }, { ...legacyThree, id: 'AS-L2', status: 'cancelled' }, { ...legacyThree, id: 'AS-L3', status: 'rejected' }] });
injectOrder(BUYER, legacyOrder);
check('F4 旧订单已有 3 条极简售后记录（缺时间/事件等字段）：仍正确计入上限 → AFTER_SALE_APPLY_LIMIT', (await api.applyAfterSale({ orderId: 'SO-V2-LEGACY-3', type: 'refund', reason: '第四次旧单' })).error.code === 'AFTER_SALE_APPLY_LIMIT');
// 旧 reputation state 归一
localStorage.setItem('sxg:merchant:reputation', JSON.stringify({ adverseBuyers: ['u-old-a', 'u-old-b', 'u-old-c'], serviceScore: 100, updatedAt: Date.now() }));
await loginAs('13700137000');
const repLegacy = await api.getMerchantReputation({ scan: false });
check('F5 旧/缺字段 reputation state（只有 adverseBuyers + 旧分数）：归一为 90 分、1 次扣分，不崩溃', repLegacy.ok && repLegacy.data.reputation.serviceScore === 90 && repLegacy.data.reputation.distinctBuyersCount === 3 && repLegacy.data.reputation.deductionsCount === 1 && repLegacy.data.reputation.pendingWarning === null);
localStorage.setItem('sxg:merchant:reputation', '{bad-json');
const repCorrupt = await api.getMerchantReputation({ scan: false });
check('F6 reputation 存储被塞入非法 JSON：安全回落初始 100 分且读取成功', repCorrupt.ok && repCorrupt.data.reputation.serviceScore === 100);
await api.logout();
const scanAnon = await api.runAfterSaleSlaScan({});
check('F7 未登录系统任务 runAfterSaleSlaScan 可调用并返回 ok / at / 统计字段', scanAnon.ok === true && Number.isFinite(scanAnon.data.at) && typeof scanAnon.data.autoApprovedRefund === 'number' && typeof scanAnon.data.deductionsTriggered === 'number');
check('F8 未登录 getOrders / getFulfillmentOrders 仍 UNAUTHORIZED（旧守卫保持）', (await api.getOrders({})).error.code === 'UNAUTHORIZED' && (await api.getFulfillmentOrders()).error.code === 'UNAUTHORIZED');
await loginAs('13800138000');
check('F9 买家仍不能调工厂履约 / 审核 / 确认接口（FORBIDDEN）', (await api.getFulfillmentOrders()).error.code === 'FORBIDDEN' && (await api.decideAfterSale({ orderId: 'SO-V2-ANCIENT', afterSaleId: 'AS-X', approve: true })).error.code === 'FORBIDDEN' && (await api.acknowledgeMerchantWarning('W')).error.code === 'FORBIDDEN');

/* ================================================================== *
 * G. 静态契约 / UI 钩子
 * ================================================================== */
section('G. 静态契约与 UI 钩子（v2）');
const ordersSrc = readSrc('src/js/pages/orders.js');
const fulfillSrc = readSrc('src/js/pages/fulfillment.js');
const cssSrc = readSrc('src/styles/pages-fulfillment.css');
const constantsSrc = readSrc('src/js/core/constants.js');
const coreSrc = readSrc('src/js/core/order-after-sale.js');
const repSrc = readSrc('src/js/core/merchant-reputation.js');
const notifSrc = readSrc('src/js/api/notifications-api.js');
const mockSrc = readSrc('src/js/api/mock-api.js');
const { ERROR_CODES } = await imp('src/js/core/constants.js');
check('G1 constants.ERROR_CODES.AFTER_SALE_APPLY_LIMIT 存在；订单既有状态/actions 未被破坏', ERROR_CODES.AFTER_SALE_APPLY_LIMIT === 'AFTER_SALE_APPLY_LIMIT' && ERROR_CODES.AFTER_SALE_WINDOW_CLOSED === 'AFTER_SALE_WINDOW_CLOSED' && constantsSrc.includes("'after-sale': MESSAGES.orders.actionAfterSale"));
const mustExports = ['applyAfterSale', 'submitAfterSaleReturn', 'cancelAfterSaleRequest', 'getFulfillmentOrders', 'shipOrder', 'decideAfterSale', 'confirmAfterSaleReturn', 'markOrderProductionReady', 'listMyNotifications', 'markNotificationsRead', 'runAfterSaleSlaScan', 'getMerchantReputation', 'acknowledgeMerchantWarning', 'getMerchantServiceSummary'];
check('G2 mock-api 默认导出包含 v1 10 个 + v2 4 个 API（共 14 个）', mustExports.every((name) => typeof api[name] === 'function') && mustExports.length === 14);
check('G3 notifications-api.js 未被破坏（仍导出 pushNotification / 隔离已读 / 上限 200）', notifSrc.includes('export function pushNotification') && notifSrc.includes('markNotificationsReadForTargets') && notifSrc.includes('NOTIFICATION_MAX = 200'));
check('G4 纯函数模块：merchant-reputation.js 零 DOM/存储；order-after-sale.js 仍无 localStorage/document/window 实际访问', !/localStorage|document\.|window\./.test(repSrc.replace(/\/\*[\s\S]*?\*\//g, '')) && !/localStorage|document\.|window\./.test(coreSrc.replace(/\/\*[\s\S]*?\*\//g, '')));
check('G5 mock-api：restoreStockOnce 同步回补批次（deriveBatchListing / withBatchListing / LISTING_STATUS.soldOut→onSale 复活）+ R5 成交事件/销量回滚/旧多批审计标记', mockSrc.includes('deriveBatchListing(batch, now)') && mockSrc.includes("listing: LISTING_STATUS.onSale") && mockSrc.includes('stockRestoreInfo') && mockSrc.includes('rollbackDealEventsForOrder') && mockSrc.includes('rollbackProductSalesForOrder') && mockSrc.includes('applyProductSalesDelta') && mockSrc.includes('DEAL_ROLLBACK_STORAGE_KEY') && mockSrc.includes('restoreApprox = true') && mockSrc.includes('stockRestoreNeedsManual') && mockSrc.includes('batchAllocations = alloc.allocations.map'));
check('G6 mock-api：SLA 扫描、重入调用与自动 adverse 已接入（runAfterSaleSlaScanInternal 被 getOrders/getFulfillmentOrders/listMyNotifications 等调用）', mockSrc.includes('function runAfterSaleSlaScanInternal') && ['getOrders', 'getOrder', 'updateOrderStatus', 'applyAfterSale', 'submitAfterSaleReturn', 'cancelAfterSaleRequest', 'getFulfillmentOrders', 'shipOrder', 'decideAfterSale', 'confirmAfterSaleReturn', 'listMyNotifications'].every((fn) => new RegExp('export async function ' + fn + '[\\s\\S]{0,1200}runAfterSaleSlaScanInternal\\(nowTs\\(\\)\\)').test(mockSrc)));
check('G7 mock-api：拒绝分支记录 after-sale-rejected adverse；扫描记录 shipping-delay / after-sale-timeout / return-confirm-timeout', mockSrc.includes('ADVERSE_TYPES.AFTER_SALE_REJECTED') && mockSrc.includes('ADVERSE_TYPES.AFTER_SALE_TIMEOUT') && mockSrc.includes('ADVERSE_TYPES.RETURN_CONFIRM_TIMEOUT') && mockSrc.includes('ADVERSE_TYPES.SHIPPING_DELAY') && mockSrc.includes('recordMerchantAdverseInternal'));
check('G8 orders.js：服务保障条 / 申请次数展示与弹窗提示 / SLA 倒计时 / 自动处理标记 hooks', ordersSrc.includes("'data-role': 'orders-service'") && ordersSrc.includes("'data-role': 'after-sale-quota'") && ordersSrc.includes("'data-role': 'after-sale-quota-hint'") && ordersSrc.includes('getMerchantServiceSummary') && ordersSrc.includes("'data-role': 'ship-sla'") && ordersSrc.includes("'data-role': 'after-sale-sla'") && ordersSrc.includes("'data-role': 'after-sale-auto-tag'") && ordersSrc.includes('平台自动处理') && ordersSrc.includes('剩余 ') && ordersSrc.includes('已达上限'));
check('G9 orders.js：保留 v1 全部关键钩子（notifications-read-all / notification-open / apply-after-sale / after-sale-return / after-sale-cancel / confirm-receive / toggle-after-sale / after-sale-badge / after-sale-reason）', ['notifications-read-all', 'notification-open', 'apply-after-sale', 'after-sale-return', 'after-sale-cancel', 'confirm-receive', 'toggle-after-sale', 'after-sale-badge', 'after-sale-reason'].every((hook) => ordersSrc.includes(hook)));
check('G10 fulfillment.js：服务分卡 / 弹窗提醒 ack / SLA 倒计时 / 售后次数 / 平台自动处理标记 hooks', fulfillSrc.includes("'data-role': 'fulfillment-reputation'") && fulfillSrc.includes("'data-role': 'reputation-score'") && fulfillSrc.includes("'data-role': 'merchant-warning-modal'") && fulfillSrc.includes('商家服务分提醒') && fulfillSrc.includes('我已知悉，将规范操作') && fulfillSrc.includes('acknowledgeMerchantWarning') && fulfillSrc.includes("'data-role': 'ship-sla'") && fulfillSrc.includes("'data-role': 'after-sale-sla'") && fulfillSrc.includes("'data-role': 'pending-after-sale-quota'") && fulfillSrc.includes('售后申请次数') && fulfillSrc.includes('平台自动处理') && fulfillSrc.includes('lastWarnedId'));
check('G11 fulfillment.js：保留 v1 三闭环操作钩子与文案（ship-order / approve-after-sale / reject-after-sale / confirm-return-refund / fulfillment-read-all / refresh）', ['ship-order', 'approve-after-sale', 'reject-after-sale', 'confirm-return-refund', 'fulfillment-read-all', 'fulfillment-refresh', 'fulfillment-notification-open'].every((action) => fulfillSrc.includes("'" + action + "'")));
check('G12 CSS：新增服务保障 / 次数 / SLA / 服务分 / 弹窗提醒样式且含响应式断点', ['.orders-service', '.order-card__quota', '.order-card__ship-sla', '.fulfillment-sla', '.fulfillment-reputation', '.fulfillment-reputation__score', '.fulfillment-warning', '.after-sale-panel__auto'].every((cls) => cssSrc.includes(cls)) && cssSrc.includes('@media (min-width: 640px)'));
check('G13 v2 模块接线真实：mock-api 导入 merchant-reputation；orders.js 使用 afterSaleApplyUsage / AFTER_SALE_NOTICE；fulfillment.js 使用 AFTER_SALE_STATUS；均无第二套路由机制', mockSrc.includes("import * as reputation from '../core/merchant-reputation.js'") && ordersSrc.includes('afterSaleApplyUsage') && ordersSrc.includes('AFTER_SALE_NOTICE') && fulfillSrc.includes('AFTER_SALE_STATUS') && !ordersSrc.includes('EXTRA_ROUTES') && !fulfillSrc.includes('EXTRA_ROUTES'));

/* ================================================================== *
 * 汇总
 * ================================================================== */
console.log('\n════════════════════════════════════════════════════════════');
console.log('售后台账 v2 自检：通过 ' + passed + ' 项，失败 ' + failed + ' 项，合计 ' + (passed + failed) + ' 项断言');
if (failed > 0) {
  console.log('失败明细：');
  for (const item of failures) console.log('  - ' + item);
  process.exit(1);
}
console.log('全部通过 ✓');
process.exit(0);
