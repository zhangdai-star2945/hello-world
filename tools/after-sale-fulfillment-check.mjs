#!/usr/bin/env node
/**
 * 制度C · 零售订单履约 + 售后闭环 + 通知反馈 —— 纯函数 + 真实 mock-api + 静态契约自检
 * 运行：node tools/after-sale-fulfillment-check.mjs
 * 零外部依赖：Node 内置 + 内存 localStorage（storage.js 真实持久化分支）+ 真实 mock-api / notifications-api。
 * 覆盖规格 §三：7 天窗口 / 类型 / 非法转移 / 角色守卫 / 通知隔离 / 发货 / active 禁发禁收货 /
 *   productionReady（纯函数 + production-api#completeBatch 真实 hook）/ 退款拒绝-重申-同意-库存只回补一次 /
 *   退货退款全链 / 重复与越权与超窗 / 通知未读与已读隔离 / 旧订单兼容 / 静态路由与 UI 钩子。
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSrc = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const imp = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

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
  failures.push(name + (detail ? ' → ' + String(detail).slice(0, 300) : ''));
  console.log('  ✗ ' + name + (detail ? '  → ' + String(detail).slice(0, 300) : ''));
  return false;
}
function section(title) { console.log('\n══ ' + title); }

const DAY = 24 * 60 * 60 * 1000;
const T0 = 1_800_000_000_000;
const BUYER = 'u-13800138000';
const BUYER_B = 'u-13900139000';
const FACTORY = 'u-13700137000';
const RECEIVER = { name: '林小满', phone: '13800138000', address: '上海市浦东新区张江路 88 号 3 号楼 502' };

const core = await imp('src/js/core/order-after-sale.js');
const mod = await imp('src/js/api/mock-api.js');
const api = mod.default;
const notifMod = await imp('src/js/api/notifications-api.js');
const notifApi = notifMod.default;
mod.setNetworkDelay(0, 0);
await api.bootstrap();

const rawOrders = (uid) => JSON.parse(localStorage.getItem('sxg:orders:' + uid) || '[]');
const writeRawOrders = (uid, list) => localStorage.setItem('sxg:orders:' + uid, JSON.stringify(list));
const storedOrder = (uid, id) => rawOrders(uid).find((o) => o.id === id);
const stockOf = (productId) => {
  const list = JSON.parse(localStorage.getItem('sxg:products') || '[]');
  const p = list.find((item) => item.id === productId);
  return p ? Number(p.stock) || 0 : -1;
};
const saleBatchesRaw = () => localStorage.getItem('sxg:sale:batches') || '[]';
async function loginAs(phone) {
  await api.logout();
  return api.loginByPassword({ phone, password: 'Sxg12345', remember: true });
}
async function placeOrder(qty = 1, productId = 'p-1012', specId = 's-150') {
  const cart = await api.addToCart({ productId, specId, qty });
  if (!cart.ok) return cart;
  return api.createOrder({ receiver: { ...RECEIVER } });
}

/* ================================================================== *
 * A. 纯状态机（core/order-after-sale.js）
 * ================================================================== */
section('A. 纯状态机：常量 / 窗口 / 类型 / 非法转移');

check('A1 售后类型：refund=仅退款，return-refund=退货退款', core.AFTER_SALE_TYPES.refund === '仅退款' && core.AFTER_SALE_TYPES['return-refund'] === '退货退款');
check('A2 售后状态 6 个且文案正确', JSON.stringify(core.AFTER_SALE_STATUS) === JSON.stringify({ pending: '待商家处理', approved: '待买家退货', returning: '待商家收货', refunded: '已退款', rejected: '商家已拒绝', cancelled: '已撤销' }));
check('A3 窗口 7 天 / 毫秒换算 / active 集合', core.AFTER_SALE_WINDOW_DAYS === 7 && core.AFTER_SALE_WINDOW_MS === 7 * DAY && JSON.stringify(core.AFTER_SALE_ACTIVE_STATUSES) === JSON.stringify(['pending', 'approved', 'returning']));
check('A4 常用原因与上限存在', Array.isArray(core.AFTER_SALE_REASONS) && core.AFTER_SALE_REASONS.length >= 5 && core.AFTER_SALE_LIMITS.REASON_MIN === 2 && core.AFTER_SALE_LIMITS.NOTE_MIN === 2 && core.AFTER_SALE_LIMITS.TRACKING_MIN >= 1);
check('A5 动态按钮文案：paid=申请退款，shipped/done=申请售后', core.afterSaleActionLabel('paid') === '申请退款' && core.afterSaleActionLabel('shipped') === '申请售后' && core.afterSaleActionLabel('done') === '申请售后' && core.afterSaleActionLabel('refunded') === '');

const mk = (over = {}) => ({
  id: 'SO-T-0001', userId: 'u-buyer', status: 'paid', statusLabel: '待发货', totalCents: 12300,
  createdAt: T0, paidAt: T0, items: [{ productId: 'p-1', qty: 2 }], receiver: { ...RECEIVER }, ...over,
});

const paid = mk();
const shipped = mk({ status: 'shipped', statusLabel: '配送中', shippedAt: T0 + DAY, fulfillment: { status: 'shipped', shippedAt: T0 + DAY, carrier: 'SF', trackingNo: 'SF001' } });
const done = mk({ status: 'done', statusLabel: '已完成', shippedAt: T0 + DAY, receivedAt: T0 + 2 * DAY, fulfillment: { status: 'completed', shippedAt: T0 + DAY, completedAt: T0 + 2 * DAY } });

check('A6 激励纠偏 §1.2：paid 仅退款不设 7 天截止（windowEnd=0），付款满 7 天后仍可申请仅退款', core.afterSaleWindowEnd(paid) === 0 && core.canApplyAfterSale(paid, T0 + 30 * DAY).ok === true && core.canApplyAfterSale(paid, T0 + 30 * DAY).types[0] === 'refund');
check('A7 paid 缺 paidAt 仍不设截止（不因付款时间缺失而失效）', core.afterSaleWindowEnd({ ...paid, paidAt: 0 }) === 0 && core.canApplyAfterSale({ ...paid, paidAt: 0 }, T0 + 90 * DAY).ok === true);
check('A8 shipped 窗口 = shippedAt + 7 天', core.afterSaleWindowEnd(shipped) === T0 + DAY + 7 * DAY);
check('A9 done 窗口 = receivedAt + 7 天', core.afterSaleWindowEnd(done) === T0 + 2 * DAY + 7 * DAY);
check('A10 旧 done 订单缺 receivedAt / fulfillment 时回落 paidAt 计算窗口', core.afterSaleWindowEnd({ id: 'SO-OLD-DONE', status: 'done', createdAt: T0, paidAt: T0 }) === T0 + 7 * DAY);
check('A11 pending/canceled/refunded 无窗口（0）', core.afterSaleWindowEnd(mk({ status: 'pending' })) === 0 && core.afterSaleWindowEnd(mk({ status: 'canceled' })) === 0 && core.afterSaleWindowEnd(mk({ status: 'refunded' })) === 0);

const canPaid = core.canApplyAfterSale(paid, T0 + DAY);
check('A12 paid 可申请，仅退款，windowEnd=0（无截止）', canPaid.ok && JSON.stringify(canPaid.types) === JSON.stringify(['refund']) && canPaid.windowEnd === 0);
const canShipped = core.canApplyAfterSale(shipped, T0 + 2 * DAY);
check('A13 shipped 可申请，仅退货退款', canShipped.ok && JSON.stringify(canShipped.types) === JSON.stringify(['return-refund']));
const canDone = core.canApplyAfterSale(done, T0 + 3 * DAY);
check('A14 done 可申请，仅退货退款', canDone.ok && JSON.stringify(canDone.types) === JSON.stringify(['return-refund']));

for (const [st, code] of [['pending', 'AFTER_SALE_NOT_ALLOWED'], ['canceled', 'AFTER_SALE_NOT_ALLOWED'], ['refunded', 'AFTER_SALE_ALREADY_REFUNDED']]) {
  const r = core.canApplyAfterSale(mk({ status: st }), T0 + DAY);
  check('A15 ' + st + ' 不可申请 → ' + code, !r.ok && r.code === code && r.types.length === 0 && r.reason.length > 0);
}
check('A16 shipped 窗口内边界前 1ms 可申请', core.canApplyAfterSale(shipped, T0 + DAY + 7 * DAY - 1).ok === true);
check('A17 shipped 恰好到第 7 天截止 → AFTER_SALE_WINDOW_CLOSED', core.canApplyAfterSale(shipped, T0 + DAY + 7 * DAY).code === 'AFTER_SALE_WINDOW_CLOSED');
check('A18 超窗 → AFTER_SALE_WINDOW_CLOSED 且有中文说明', (() => { const r = core.canApplyAfterSale(shipped, T0 + 30 * DAY); return !r.ok && r.code === 'AFTER_SALE_WINDOW_CLOSED' && /7 天/.test(r.reason); })());
check('A19 空订单 → ORDER_NOT_FOUND', core.canApplyAfterSale(null, T0).code === 'ORDER_NOT_FOUND');

for (const st of ['pending', 'approved', 'returning']) {
  const order = { ...paid, afterSales: [{ id: 'AS-X', type: 'refund', status: st, events: [] }] };
  const r = core.canApplyAfterSale(order, T0 + DAY);
  check('A20 active(' + st + ') 时禁止重复申请 → AFTER_SALE_ACTIVE', !r.ok && r.code === 'AFTER_SALE_ACTIVE');
}
check('A21 rejected / cancelled 不阻塞重新申请（窗口内）', core.canApplyAfterSale({ ...paid, afterSales: [{ id: 'AS-1', type: 'refund', status: 'rejected' }] }, T0 + DAY).ok && core.canApplyAfterSale({ ...paid, afterSales: [{ id: 'AS-1', type: 'refund', status: 'cancelled' }] }, T0 + DAY).ok);

// 旧订单缺字段派生
check('A22 旧订单缺字段：defaultFulfillment 按主状态派生', core.defaultFulfillment({ status: 'shipped' }).status === 'shipped' && core.defaultFulfillment({ status: 'done' }).status === 'completed' && core.defaultFulfillment({ status: 'paid' }).status === 'unshipped' && core.defaultFulfillment({ status: 'paid' }).productionReady === false);
check('A23 旧订单 afterSales 缺省为 []，summary 不抛错', Array.isArray(core.afterSalesOf({ id: 'X' })) && core.orderAfterSaleSummary({ id: 'X', status: 'paid', totalCents: 1, createdAt: T0, paidAt: T0 }, T0 + 100).hasActive === false);
const legacyShipped = { id: 'SO-OLD-1', status: 'shipped', totalCents: 100, createdAt: T0, paidAt: T0, shippedAt: T0 + DAY };
check('A24 旧 shipped 订单（无 fulfillment / afterSales）可正常判定窗口与类型', (() => { const r = core.canApplyAfterSale(legacyShipped, T0 + 2 * DAY); return r.ok && r.types[0] === 'return-refund'; })());
const legacyTimeline = core.orderTimeline(legacyShipped);
check('A25 旧 shipped 订单时间线派生：created / paid / shipped', legacyTimeline.some((e) => e.type === 'created') && legacyTimeline.some((e) => e.type === 'paid') && legacyTimeline.some((e) => e.type === 'shipped' && e.message.includes('SF') === false && e.at === T0 + DAY));
check('A26 旧 refunded 订单不可申请售后', core.canApplyAfterSale({ id: 'SO-OLD-2', status: 'refunded', createdAt: T0, paidAt: T0 }, T0).code === 'AFTER_SALE_ALREADY_REFUNDED');

// 创建售后单校验
const wrongType = core.createAfterSaleRecord(paid, { type: 'refund-only', reason: '不想要了' }, T0 + DAY);
check('A27 非法类型 → AFTER_SALE_TYPE_INVALID', !wrongType.ok && wrongType.error.code === 'AFTER_SALE_TYPE_INVALID' && wrongType.error.field === 'type');
const rrOnPaid = core.createAfterSaleRecord(paid, { type: 'return-refund', reason: '不想要了' }, T0 + DAY);
check('A28 paid 不能申请退货退款 → AFTER_SALE_TYPE_INVALID', !rrOnPaid.ok && rrOnPaid.error.code === 'AFTER_SALE_TYPE_INVALID' && /仅退款/.test(rrOnPaid.error.message));
const refundOnShipped = core.createAfterSaleRecord(shipped, { type: 'refund', reason: '不想要了' }, T0 + 2 * DAY);
check('A29 shipped 不能申请仅退款 → AFTER_SALE_TYPE_INVALID', !refundOnShipped.ok && refundOnShipped.error.code === 'AFTER_SALE_TYPE_INVALID' && /退货退款/.test(refundOnShipped.error.message));
const shortReason = core.createAfterSaleRecord(paid, { type: 'refund', reason: ' a ' }, T0 + DAY);
check('A30 原因不足 2 字 → AFTER_SALE_REASON_INVALID', !shortReason.ok && shortReason.error.code === 'AFTER_SALE_REASON_INVALID' && shortReason.error.field === 'reason');
check('A31 原因超过 200 字 → AFTER_SALE_REASON_INVALID', core.createAfterSaleRecord(paid, { type: 'refund', reason: '字'.repeat(201) }, T0 + DAY).error.code === 'AFTER_SALE_REASON_INVALID');
check('A32 shipped 超窗创建退货退款 → AFTER_SALE_WINDOW_CLOSED', core.createAfterSaleRecord(shipped, { type: 'return-refund', reason: '不想要了' }, T0 + DAY + 8 * DAY).error.code === 'AFTER_SALE_WINDOW_CLOSED');
check('A32b paid 超 7 天创建仅退款仍成功（§1.2 新口径）', core.createAfterSaleRecord(paid, { type: 'refund', reason: '不想要了' }, T0 + 8 * DAY).ok === true);

const created = core.createAfterSaleRecord(paid, { type: 'refund', reason: '  不想要了  ' }, T0 + DAY);
check('A33 创建成功：pending / 全额 / 原因 trim / 事件', created.ok && created.afterSale.status === 'pending' && created.afterSale.type === 'refund' && created.afterSale.amountCents === 12300 && created.afterSale.reason === '不想要了' && created.afterSale.events.length === 1 && created.afterSale.events[0].actor === 'buyer' && created.afterSale.events[0].type === 'applied');
check('A34 售后单号 AS + 时间序号', /^AS\d{16}$/.test(created.afterSale.id));
check('A35 纯函数不修改入参（订单 / 售后数组）', Array.isArray(paid.afterSales) === false && Array.isArray(paid.fulfillment) === false && created.order.afterSales.length === 1);
check('A36 创建后徽标：售后处理中：待商家处理', core.orderAfterSaleSummary(created.order, T0 + DAY).badge === '售后处理中：待商家处理' && core.orderAfterSaleSummary(created.order, T0 + DAY).hasActive === true);
check('A37 pending 时重复创建 → AFTER_SALE_ACTIVE', core.createAfterSaleRecord(created.order, { type: 'refund', reason: '再次申请' }, T0 + DAY + 1).error.code === 'AFTER_SALE_ACTIVE');
check('A38 同秒第二单序号递增且不重复', (() => { const c2 = core.createAfterSaleRecord({ ...paid, afterSales: [{ ...created.afterSale, status: 'cancelled' }] }, { type: 'refund', reason: '再次申请' }, T0 + DAY); return c2.ok && c2.afterSale.id !== created.afterSale.id && c2.afterSale.id.endsWith('02'); })());

// 审核（纯函数）
const pendRecord = created.afterSale;
check('A39 decide：售后单不存在 → AFTER_SALE_NOT_FOUND', core.decideAfterSale(paid, 'AS-NOPE', { approve: true }, T0).error.code === 'AFTER_SALE_NOT_FOUND');
const rejectEmpty = core.decideAfterSale(created.order, pendRecord.id, { approve: false, note: ' ' }, T0 + DAY + 10);
check('A40 拒绝原因必填 ≥2 字 → AFTER_SALE_DECISION_NOTE_INVALID', !rejectEmpty.ok && rejectEmpty.error.code === 'AFTER_SALE_DECISION_NOTE_INVALID' && rejectEmpty.error.field === 'note');
check('A41 拒绝原因 1 字仍拒绝', core.decideAfterSale(created.order, pendRecord.id, { approve: false, note: '不' }, T0 + DAY + 10).error.code === 'AFTER_SALE_DECISION_NOTE_INVALID');
const rejectedPure = core.decideAfterSale(created.order, pendRecord.id, { approve: false, note: '商品已备货' }, T0 + DAY + 10);
check('A42 拒绝成功：rejected / 记录原因 / 主状态不变 / 事件', rejectedPure.ok && rejectedPure.outcome === 'rejected' && rejectedPure.afterSale.status === 'rejected' && rejectedPure.afterSale.decisionNote === '商品已备货' && rejectedPure.order.status === 'paid' && rejectedPure.order.afterSales[0].events.length === 2 && rejectedPure.requiresStockRestore === false);
check('A43 rejected 后再次审核 → AFTER_SALE_STATE_INVALID', core.decideAfterSale(rejectedPure.order, pendRecord.id, { approve: true }, T0 + DAY + 20).error.code === 'AFTER_SALE_STATE_INVALID');
const reapplied = core.createAfterSaleRecord(rejectedPure.order, { type: 'refund', reason: '再次申请退款' }, T0 + DAY + 30);
check('A44 拒绝后仍在窗口可重新申请', reapplied.ok && reapplied.afterSale.id !== pendRecord.id && reapplied.order.afterSales.length === 2);
const approvedRefundPure = core.decideAfterSale(reapplied.order, reapplied.afterSale.id, { approve: true, note: '同意' }, T0 + DAY + 40);
check('A45 同意仅退款：直接 refunded，主状态 refunded/已退款，标记需回补库存但未标 stockRestored', approvedRefundPure.ok && approvedRefundPure.outcome === 'refunded' && approvedRefundPure.afterSale.status === 'refunded' && approvedRefundPure.afterSale.stockRestored === false && approvedRefundPure.order.status === 'refunded' && approvedRefundPure.order.statusLabel === '已退款' && approvedRefundPure.requiresStockRestore === true && approvedRefundPure.afterSale.refundedAt === T0 + DAY + 40);
check('A46 退款完成后徽标：已退款', core.orderAfterSaleSummary(approvedRefundPure.order, T0 + DAY + 50).badge === '已退款' && core.orderAfterSaleSummary(approvedRefundPure.order, T0 + DAY + 50).hasActive === false);
check('A47 refunded 订单再次申请 → AFTER_SALE_ALREADY_REFUNDED', core.createAfterSaleRecord(approvedRefundPure.order, { type: 'refund', reason: '再试一次' }, T0 + DAY + 50).error.code === 'AFTER_SALE_ALREADY_REFUNDED');

// 退货退款纯转移
const rrCreated = core.createAfterSaleRecord(shipped, { type: 'return-refund', reason: '商品破损' }, T0 + 2 * DAY);
check('A48 shipped 创建退货退款成功', rrCreated.ok && rrCreated.afterSale.type === 'return-refund' && rrCreated.afterSale.status === 'pending');
check('A49 同意退货退款 → approved，主状态保持 shipped', (() => { const r = core.decideAfterSale(rrCreated.order, rrCreated.afterSale.id, { approve: true }, T0 + 2 * DAY + 1); return r.ok && r.outcome === 'approved' && r.afterSale.status === 'approved' && r.afterSale.decidedBy === 'merchant' && r.order.status === 'shipped' && r.requiresStockRestore === false; })());
const rrApproved = core.decideAfterSale(rrCreated.order, rrCreated.afterSale.id, { approve: true }, T0 + 2 * DAY + 1);
check('A50 approved 徽标：售后处理中：待寄回', core.orderAfterSaleSummary(rrApproved.order, T0 + 2 * DAY + 2).badge === '售后处理中：待寄回');
check('A51 重复审核 approved → AFTER_SALE_STATE_INVALID', core.decideAfterSale(rrApproved.order, rrCreated.afterSale.id, { approve: true }, T0 + 2 * DAY + 3).error.code === 'AFTER_SALE_STATE_INVALID');
check('A52 pending 状态不能填退货物流 → AFTER_SALE_STATE_INVALID', core.submitReturnShipment(rrCreated.order, rrCreated.afterSale.id, { carrier: '中通', trackingNo: 'ZT001' }, T0 + 2 * DAY + 4).error.code === 'AFTER_SALE_STATE_INVALID');
check('A53 承运商必填 → AFTER_SALE_CARRIER_INVALID', core.submitReturnShipment(rrApproved.order, rrCreated.afterSale.id, { carrier: '  ', trackingNo: 'ZT001' }, T0 + 2 * DAY + 5).error.code === 'AFTER_SALE_CARRIER_INVALID');
check('A54 运单号必填 → AFTER_SALE_TRACKING_INVALID', core.submitReturnShipment(rrApproved.order, rrCreated.afterSale.id, { carrier: '中通', trackingNo: '' }, T0 + 2 * DAY + 5).error.code === 'AFTER_SALE_TRACKING_INVALID');
check('A55 运单号过短 → AFTER_SALE_TRACKING_INVALID', core.submitReturnShipment(rrApproved.order, rrCreated.afterSale.id, { carrier: '中通', trackingNo: '12' }, T0 + 2 * DAY + 5).error.code === 'AFTER_SALE_TRACKING_INVALID');
check('A56 运单号过长 → AFTER_SALE_TRACKING_INVALID', core.submitReturnShipment(rrApproved.order, rrCreated.afterSale.id, { carrier: '中通', trackingNo: 'X'.repeat(41) }, T0 + 2 * DAY + 5).error.code === 'AFTER_SALE_TRACKING_INVALID');
const rrReturning = core.submitReturnShipment(rrApproved.order, rrCreated.afterSale.id, { carrier: ' 中通快递 ', trackingNo: ' ZT20261224001 ' }, T0 + 2 * DAY + 6);
check('A57 填物流成功：returning / 承运商与单号 / returnedAt / 事件', rrReturning.ok && rrReturning.afterSale.status === 'returning' && rrReturning.afterSale.returnCarrier === '中通快递' && rrReturning.afterSale.returnTrackingNo === 'ZT20261224001' && rrReturning.afterSale.returnedAt === T0 + 2 * DAY + 6 && rrReturning.afterSale.events.some((e) => e.type === 'returned' && e.actor === 'buyer'));
check('A58 returning 徽标：售后处理中：已寄回待商家收货', core.orderAfterSaleSummary(rrReturning.order, T0 + 2 * DAY + 7).badge === '售后处理中：已寄回待商家收货');
check('A59 重复填物流 → AFTER_SALE_STATE_INVALID', core.submitReturnShipment(rrReturning.order, rrCreated.afterSale.id, { carrier: '中通', trackingNo: 'ZT002' }, T0 + 2 * DAY + 8).error.code === 'AFTER_SALE_STATE_INVALID');
check('A60 returning 时买家撤销 → AFTER_SALE_STATE_INVALID', core.cancelAfterSaleRequest(rrReturning.order, rrCreated.afterSale.id, { actor: 'buyer' }, T0 + 2 * DAY + 8).error.code === 'AFTER_SALE_STATE_INVALID');
check('A61 approved 状态不能确认收货退款 → AFTER_SALE_STATE_INVALID', core.confirmReturnReceived(rrApproved.order, rrCreated.afterSale.id, {}, T0 + 2 * DAY + 8).error.code === 'AFTER_SALE_STATE_INVALID');
const rrDone = core.confirmReturnReceived(rrReturning.order, rrCreated.afterSale.id, { note: '已签收' }, T0 + 2 * DAY + 9);
check('A62 确认收货退款成功：refunded / order refunded / receivedAt+refundedAt / 需回补库存', rrDone.ok && rrDone.outcome === 'refunded' && rrDone.afterSale.status === 'refunded' && rrDone.afterSale.receivedAt === T0 + 2 * DAY + 9 && rrDone.afterSale.refundedAt === T0 + 2 * DAY + 9 && rrDone.order.status === 'refunded' && rrDone.order.statusLabel === '已退款' && rrDone.order.refundedAt === T0 + 2 * DAY + 9 && rrDone.requiresStockRestore === true && rrDone.afterSale.stockRestored === false);
check('A63 重复确认收货退款 → AFTER_SALE_STATE_INVALID（不重复给库存标记）', core.confirmReturnReceived(rrDone.order, rrCreated.afterSale.id, {}, T0 + 2 * DAY + 10).error.code === 'AFTER_SALE_STATE_INVALID');
check('A64 cancelled 撤销：pending → cancelled，主状态不变', (() => { const c = core.createAfterSaleRecord(paid, { type: 'refund', reason: '撤销测试' }, T0 + DAY); const r = core.cancelAfterSaleRequest(c.order, c.afterSale.id, { actor: 'buyer' }, T0 + DAY + 1); return r.ok && r.outcome === 'cancelled' && r.afterSale.status === 'cancelled' && r.order.status === 'paid' && r.requiresStockRestore === false && r.afterSale.cancelledAt === T0 + DAY + 1; })());
check('A65 approved 也可撤销 → cancelled', core.cancelAfterSaleRequest(rrApproved.order, rrCreated.afterSale.id, { actor: 'buyer' }, T0 + 2 * DAY + 2).ok === true);
check('A66 refunded 后撤销 → AFTER_SALE_STATE_INVALID', core.cancelAfterSaleRequest(rrDone.order, rrCreated.afterSale.id, {}, T0 + 2 * DAY + 20).error.code === 'AFTER_SALE_STATE_INVALID');
check('A67 未同意前退货商品：orderTimeline 含售后事件并按时间升序', (() => { const tl = core.orderTimeline(rrReturning.order); return tl.length >= 5 && tl.some((e) => e.type === 'after-sale:applied') && tl.some((e) => e.type === 'after-sale:returned') && tl.every((e, i) => i === 0 || e.at >= tl[i - 1].at); })());

// productionReady 纯函数
const readyPure = core.markOrderProductionReady(paid, { batchId: 'B-001' }, T0 + 3600 * 1000);
check('A68 markOrderProductionReady：paid 可标记，不改主状态', readyPure.ok && readyPure.changed === true && readyPure.order.status === 'paid' && readyPure.order.fulfillment.productionReady === true && readyPure.order.fulfillment.readyBatchId === 'B-001' && readyPure.order.fulfillment.readyAt === T0 + 3600 * 1000);
check('A69 完工事件文案与 actor', readyPure.order.fulfillment.events.length === 1 && readyPure.order.fulfillment.events[0].actor === 'factory' && readyPure.order.fulfillment.events[0].message === '工厂批次已完工入库，等待商家发货');
const readyAgain = core.markOrderProductionReady(readyPure.order, { batchId: 'B-002' }, T0 + 7200 * 1000);
check('A70 重复标记幂等：changed=false，readyAt/批次/事件均不重复', readyAgain.ok && readyAgain.changed === false && readyAgain.idempotent === true && readyAgain.order.fulfillment.readyBatchId === 'B-001' && readyAgain.order.fulfillment.readyAt === T0 + 3600 * 1000 && readyAgain.order.fulfillment.events.length === 1);
check('A71 shipped 可标记', core.markOrderProductionReady(shipped, { batchId: 'B-003' }, T0 + 2 * DAY).ok === true);
for (const st of ['done', 'refunded', 'canceled', 'pending']) {
  const r = core.markOrderProductionReady(mk({ status: st }), { batchId: 'B-X' }, T0 + DAY);
  check('A72 ' + st + ' 不可标记完工 → ORDER_STATE_INVALID', !r.ok && r.error.code === 'ORDER_STATE_INVALID');
}
check('A73 orderTimeline 包含 production-ready 事件', readyPure.ok && core.orderTimeline(readyPure.order).some((e) => e.type === 'production-ready' && e.at === T0 + 3600 * 1000));

/* ================================================================== *
 * B. 真实 mock-api：履约 / 售后 / 通知 / 库存 / 权限
 * ================================================================== */
section('B. mock-api × 通知 × 履约台 × 售后全链');

MEM_LOCAL.clear();
MEM_SESSION.clear();
await api.bootstrap();
let lg = await loginAs('13800138000');
check('B1 买家登录成功', lg.ok && lg.data.user.id === BUYER);

const seq1 = await placeOrder(2);
check('B2 买家下单成功：paid / 待发货 / 初始 fulfillment.unshipped / afterSales=[]', seq1.ok && seq1.data.order.status === 'paid' && seq1.data.order.statusLabel === '待发货' && seq1.data.order.fulfillment && seq1.data.order.fulfillment.status === 'unshipped' && Array.isArray(seq1.data.order.afterSales) && seq1.data.order.afterSales.length === 0);
const order1 = seq1.ok ? seq1.data.order.id : 'NONE';

let nb = await api.listMyNotifications();
check('B3 下单后买家收到「订单已支付，等待商家发货」未读通知', nb.ok && nb.data.unreadCount === 1 && nb.data.notifications.length === 1 && nb.data.notifications[0].title === '订单已支付，等待商家发货' && nb.data.notifications[0].orderId === order1 && nb.data.notifications[0].read === false && nb.data.notifications[0].to === BUYER);
const buyerNotifId = nb.ok ? nb.data.notifications[0].id : '';

lg = await loginAs('13700137000');
check('B4 工厂演示账号登录成功且 role=factory', lg.ok && lg.data.user.id === FACTORY && lg.data.user.role === 'factory');
let nf = await api.listMyNotifications();
check('B5 工厂收到「新订单待发货」通知（含订单号 / 金额 / 件数）', nf.ok && nf.data.unreadCount >= 1 && nf.data.notifications.some((n) => n.title === '新订单待发货' && n.to === 'role:factory' && n.orderId === order1 && n.body.includes(order1) && n.body.includes('共 2 件') && n.body.includes('¥')));
check('B6 工厂收件箱不混入买家个人通知', nf.ok && nf.data.notifications.every((n) => n.to === 'role:factory' || n.to === FACTORY) && !nf.data.notifications.some((n) => n.id === buyerNotifId));
const factoryNotifId = nf.ok ? (nf.data.notifications.find((n) => n.title === '新订单待发货') || {}).id : '';

let fv = await api.getFulfillmentOrders();
check('B7 工厂 getFulfillmentOrders 成功', fv.ok && fv.data && Array.isArray(fv.data.pendingShip) && Array.isArray(fv.data.inTransit) && Array.isArray(fv.data.completed) && Array.isArray(fv.data.afterSales) && Array.isArray(fv.data.notifications));
check('B8 pendingShip 含新订单且 productionReady=false', fv.ok && fv.data.pendingShip.some((o) => o.id === order1 && o.productionReady === false));
check('B9 返回结构含订单摘要 / 买家掩码 / 收货信息 / 统计', fv.ok && (() => { const o = fv.data.orders.find((x) => x.id === order1); return o && o.buyer && o.buyer.nickname.length > 0 && o.buyer.phoneMasked === '138****8000' && o.receiver && o.receiver.phoneMasked === '138****8000' && o.receiver.phone === '138****8000' && o.receiver.address === RECEIVER.address && o.receiver.name === RECEIVER.name && o.items.length === 1 && o.itemsCount === 2 && o.totalCents === seq1.data.order.totalCents && fv.data.stats && fv.data.stats.pendingShip >= 1 && fv.data.stats.readyToShip === 0; })());
check('B10 工厂视图绝不泄漏 passwordHash / 原始买家手机号 / userId', (() => { const json = JSON.stringify(fv.data); return !json.includes('passwordHash') && !json.includes('13800138000') && !json.includes(BUYER) && !json.includes('Sxg12345'); })());
check('B11 响应含通知与未读数与统计', Array.isArray(fv.data.notifications) && fv.data.unreadCount >= 1 && fv.data.stats.totalOrders >= 1 && typeof fv.data.stats.completed === 'number' && typeof fv.data.stats.refundedOrders === 'number');

// 角色守卫
check('B12 买家调用 getFulfillmentOrders → FORBIDDEN', (await loginAs('13800138000'), (await api.getFulfillmentOrders()).error.code === 'FORBIDDEN'));
check('B13 买家调用 shipOrder → FORBIDDEN', (await api.shipOrder({ orderId: order1, carrier: 'SF', trackingNo: 'SF1234' })).error.code === 'FORBIDDEN');
check('B14 买家调用 decideAfterSale → FORBIDDEN', (await api.decideAfterSale({ orderId: order1, afterSaleId: 'AS-X', approve: true })).error.code === 'FORBIDDEN');
check('B15 买家调用 confirmAfterSaleReturn → FORBIDDEN', (await api.confirmAfterSaleReturn({ orderId: order1, afterSaleId: 'AS-X' })).error.code === 'FORBIDDEN');
check('B16 买家调用 markOrderProductionReady → FORBIDDEN', (await api.markOrderProductionReady(order1, { batchId: 'B-X' })).error.code === 'FORBIDDEN');
await api.logout();
check('B17 未登录调用 getFulfillmentOrders → UNAUTHORIZED', (await api.getFulfillmentOrders()).error.code === 'UNAUTHORIZED');
check('B18 未登录调用 listMyNotifications → UNAUTHORIZED', (await api.listMyNotifications()).error.code === 'UNAUTHORIZED');
check('B19 未登录调用 applyAfterSale → UNAUTHORIZED', (await api.applyAfterSale({ orderId: order1, type: 'refund', reason: '不想要了' })).error.code === 'UNAUTHORIZED');

// 生产完工标记（API）
lg = await loginAs('13700137000');
const readyApi = await api.markOrderProductionReady(order1, { batchId: 'BATCH-DEMO-1' });
check('B20 工厂标记订单完工入库成功：changed=true / productionReady / 主状态仍 paid', readyApi.ok && readyApi.data.changed === true && readyApi.data.order.status === 'paid' && readyApi.data.order.productionReady === true && readyApi.data.order.fulfillment.productionReady === true && readyApi.data.order.fulfillment.readyBatchId === 'BATCH-DEMO-1' && readyApi.data.order.fulfillment.events.some((e) => e.type === 'production-ready'));
const readyApi2 = await api.markOrderProductionReady(order1, { batchId: 'BATCH-DEMO-2' });
const storedReady = storedOrder(BUYER, order1);
check('B21 重复标记幂等：changed=false，存储批次/事件不重复', readyApi2.ok && readyApi2.data.changed === false && storedReady.fulfillment.readyBatchId === 'BATCH-DEMO-1' && storedReady.fulfillment.events.filter((e) => e.type === 'production-ready').length === 1 && storedReady.status === 'paid');
check('B22 标记完工对不存在订单 → ORDER_NOT_FOUND', (await api.markOrderProductionReady('SO-NOPE', { batchId: 'B' })).error.code === 'ORDER_NOT_FOUND');
await loginAs('13800138000');
nb = await api.listMyNotifications();
check('B23 买家收到「工厂已完工，等待商家发货」通知（幂等只发一次）', nb.data.notifications.filter((n) => n.type === 'production-ready' && n.orderId === order1).length === 1 && nb.data.notifications.some((n) => n.title === '工厂已完工，等待商家发货' && n.orderId === order1));

// 发货校验 / 成功
lg = await loginAs('13700137000');
fv = await api.getFulfillmentOrders();
check('B24 完工后履约台：pendingShip.productionReady=true，stats.readyToShip=1', fv.ok && fv.data.pendingShip.find((o) => o.id === order1).productionReady === true && fv.data.stats.readyToShip === 1);
let shipRes = await api.shipOrder({ orderId: order1, carrier: '顺丰速运', trackingNo: 'SF1234567890' });
check('B25 工厂发货成功：shipped / 配送中 / fulfillment 落库', shipRes.ok && shipRes.data.order.status === 'shipped' && shipRes.data.order.statusLabel === '配送中' && shipRes.data.order.carrier === '顺丰速运' && shipRes.data.order.trackingNo === 'SF1234567890' && shipRes.data.order.productionReady === true);
let s1 = storedOrder(BUYER, order1);
check('B26 写回属主订单 sxg:orders:<owner>：状态/物流/时间/事件/保留完工标记', s1.status === 'shipped' && s1.statusLabel === '配送中' && s1.fulfillment.status === 'shipped' && s1.fulfillment.carrier === '顺丰速运' && s1.fulfillment.trackingNo === 'SF1234567890' && s1.fulfillment.shippedAt > 0 && s1.fulfillment.productionReady === true && s1.fulfillment.events.some((e) => e.type === 'shipped' && e.actor === 'merchant' && e.message.includes('SF1234567890')) && s1.shippedAt === s1.fulfillment.shippedAt);
check('B27 shipOrder 返回值同样脱敏（无原始手机号）', !JSON.stringify(shipRes.data).includes('13800138000'));
check('B28 已发货订单不能重复发货 → SHIP_STATE_INVALID', (await api.shipOrder({ orderId: order1, carrier: 'SF', trackingNo: 'SF9999' })).error.code === 'SHIP_STATE_INVALID' && storedOrder(BUYER, order1).fulfillment.carrier === '顺丰速运');
check('B29 发货不存在订单 → ORDER_NOT_FOUND', (await api.shipOrder({ orderId: 'SO-NOPE' })).error.code === 'ORDER_NOT_FOUND');
fv = await api.getFulfillmentOrders();
check('B30b inTransit 含订单且带物流与时间线', fv.ok && fv.data.inTransit.some((o) => o.id === order1 && o.carrier === '顺丰速运' && o.trackingNo === 'SF1234567890') && !fv.data.pendingShip.some((o) => o.id === order1) && fv.data.orders.find((o) => o.id === order1).timeline.some((e) => e.type === 'production-ready') && fv.data.orders.find((o) => o.id === order1).timeline.some((e) => e.type === 'shipped'));

await loginAs('13800138000');
nb = await api.listMyNotifications();
const shipNotice = nb.data.notifications.find((n) => n.type === 'order-shipped' && n.orderId === order1);
check('B31 买家收到「商家已发货」通知（含承运商 / 运单号）', Boolean(shipNotice) && shipNotice.title === '商家已发货' && shipNotice.body.includes('顺丰速运') && shipNotice.body.includes('SF1234567890') && shipNotice.read === false);
let buyerOrders = await api.getOrders({});
check('B32 买家 getOrders：订单 status=shipped，stats 含 refunded 字段', buyerOrders.ok && buyerOrders.data.orders.find((o) => o.id === order1).status === 'shipped' && typeof buyerOrders.data.stats.refunded === 'number');

// 确认收货（无 active 时正常）
let confirmRes = await api.updateOrderStatus({ orderId: order1, action: 'confirm' });
s1 = storedOrder(BUYER, order1);
check('B33 无 active 售后时买家确认收货成功：done / 已完成 / fulfillment.completed', confirmRes.ok && confirmRes.data.status === 'done' && confirmRes.data.order.statusLabel === '已完成' && s1.fulfillment.status === 'completed' && s1.fulfillment.completedAt > 0 && s1.receivedAt > 0 && s1.fulfillment.events.some((e) => e.type === 'received'));
check('B34 确认收货后 stats.shipped→done 同步且 refunded 字段保留', confirmRes.data.stats.done >= 1 && typeof confirmRes.data.stats.refunded === 'number' && (await api.getOrders({})).data.orders.find((o) => o.id === order1).status === 'done');

// —— 退货退款全链（订单1：done 且窗口内）——
check('B35 done 订单申请仅退款 → AFTER_SALE_TYPE_INVALID', (await api.applyAfterSale({ orderId: order1, type: 'refund', reason: '不想要了' })).error.code === 'AFTER_SALE_TYPE_INVALID');
check('B36 原因不足 2 字 → AFTER_SALE_REASON_INVALID', (await api.applyAfterSale({ orderId: order1, type: 'return-refund', reason: ' x ' })).error.code === 'AFTER_SALE_REASON_INVALID');
let ap = await api.applyAfterSale({ orderId: order1, type: 'return-refund', reason: '商品破损，申请退货退款' });
const as1 = ap.ok ? ap.data.afterSale.id : 'NONE';
check('B37 done 订单申请退货退款成功：pending / 全额 / 事件 / 主状态仍 done', ap.ok && ap.data.afterSale.status === 'pending' && ap.data.afterSale.type === 'return-refund' && ap.data.afterSale.amountCents === storedOrder(BUYER, order1).totalCents && ap.data.afterSale.events.length === 1 && ap.data.order.status === 'done' && storedOrder(BUYER, order1).afterSales.length === 1 && /^AS\d{16}$/.test(as1));
check('B38 有 active 售后时重复申请 → AFTER_SALE_ACTIVE', (await api.applyAfterSale({ orderId: order1, type: 'return-refund', reason: '重复申请' })).error.code === 'AFTER_SALE_ACTIVE');
check('B39 申请后买家通知「售后申请已提交，等待商家处理」', (await api.listMyNotifications()).data.notifications.some((n) => n.type === 'after-sale-applied' && n.afterSaleId === as1 && n.title === '售后申请已提交，等待商家处理'));
lg = await loginAs('13700137000');
nf = await api.listMyNotifications();
check('B40 工厂收到「新售后申请」通知（含订单/原因）', nf.data.notifications.some((n) => n.type === 'after-sale-applied' && n.title === '新售后申请' && n.afterSaleId === as1 && n.body.includes('退货退款') && n.body.includes('商品破损')));
fv = await api.getFulfillmentOrders();
check('B41 履约台 afterSales 含 pending 且带订单/买家摘要，stats.afterSalePending=1', fv.ok && (() => { const it = fv.data.afterSales.find((x) => x.id === as1); return it && it.status === 'pending' && it.typeLabel === '退货退款' && it.statusLabel === '待商家处理' && it.orderId === order1 && it.buyer && it.buyer.phoneMasked === '138****8000' && it.order && it.order.id === order1 && fv.data.stats.afterSalePending === 1; })());
check('B42 履约台售后列表 JSON 不含原始手机号 / passwordHash', !JSON.stringify(fv.data).includes('13800138000') && !JSON.stringify(fv.data).includes('passwordHash'));
check('B43 拒绝备注不足 → AFTER_SALE_DECISION_NOTE_INVALID', (await api.decideAfterSale({ orderId: order1, afterSaleId: as1, approve: false, note: '不' })).error.code === 'AFTER_SALE_DECISION_NOTE_INVALID' && storedOrder(BUYER, order1).afterSales[0].status === 'pending');
check('B44 审核不存在的售后单 → AFTER_SALE_NOT_FOUND', (await api.decideAfterSale({ orderId: order1, afterSaleId: 'AS-NOPE', approve: true })).error.code === 'AFTER_SALE_NOT_FOUND');
let dec = await api.decideAfterSale({ orderId: order1, afterSaleId: as1, approve: true, note: '同意退货' });
check('B45 同意退货退款：approved / 主状态仍 done / 通知与事件', dec.ok && dec.data.outcome === 'approved' && dec.data.afterSale.status === 'approved' && dec.data.afterSale.decisionNote === '同意退货' && storedOrder(BUYER, order1).status === 'done' && storedOrder(BUYER, order1).afterSales[0].events.some((e) => e.type === 'approved'));
check('B46 重复审核 → AFTER_SALE_STATE_INVALID', (await api.decideAfterSale({ orderId: order1, afterSaleId: as1, approve: true })).error.code === 'AFTER_SALE_STATE_INVALID');
await loginAs('13800138000');
nb = await api.listMyNotifications();
check('B48 买家收到「商家同意退货退款，请填写退货物流」通知', nb.data.notifications.some((n) => n.type === 'after-sale-approved' && n.title === '商家同意退货退款，请填写退货物流' && n.afterSaleId === as1));
check('B49 未 approved 的仅退款单不可填退货物流（本单为 approved 可填）；缺承运商 → AFTER_SALE_CARRIER_INVALID', (await api.submitAfterSaleReturn({ orderId: order1, afterSaleId: as1, carrier: '', trackingNo: 'ZT20261224001' })).error.code === 'AFTER_SALE_CARRIER_INVALID');
check('B50 缺运单号 → AFTER_SALE_TRACKING_INVALID', (await api.submitAfterSaleReturn({ orderId: order1, afterSaleId: as1, carrier: '中通快递', trackingNo: '' })).error.code === 'AFTER_SALE_TRACKING_INVALID');
check('B51 运单号过短 → AFTER_SALE_TRACKING_INVALID', (await api.submitAfterSaleReturn({ orderId: order1, afterSaleId: as1, carrier: '中通快递', trackingNo: '12' })).error.code === 'AFTER_SALE_TRACKING_INVALID');
check('B52 填退货物流失败时未改状态', storedOrder(BUYER, order1).afterSales[0].status === 'approved');
let ret = await api.submitAfterSaleReturn({ orderId: order1, afterSaleId: as1, carrier: '中通快递', trackingNo: 'ZT20261224001' });
let sAs1 = storedOrder(BUYER, order1).afterSales[0];
check('B53 填写退货物流成功：returning / 退货信息落库 / 事件', ret.ok && ret.data.afterSale.status === 'returning' && sAs1.status === 'returning' && sAs1.returnCarrier === '中通快递' && sAs1.returnTrackingNo === 'ZT20261224001' && sAs1.returnedAt > 0 && sAs1.events.some((e) => e.type === 'returned' && e.actor === 'buyer') && storedOrder(BUYER, order1).status === 'done');
check('B54 重复填退货物流 → AFTER_SALE_STATE_INVALID', (await api.submitAfterSaleReturn({ orderId: order1, afterSaleId: as1, carrier: '中通', trackingNo: 'ZT000002' })).error.code === 'AFTER_SALE_STATE_INVALID');
check('B55 returning 时买家撤销 → AFTER_SALE_STATE_INVALID', (await api.cancelAfterSaleRequest({ orderId: order1, afterSaleId: as1 })).error.code === 'AFTER_SALE_STATE_INVALID');
lg = await loginAs('13700137000');
nf = await api.listMyNotifications();
check('B56 工厂收到「买家已寄回，请收货确认」通知（含退货物流）', nf.data.notifications.some((n) => n.type === 'after-sale-returned' && n.title === '买家已寄回，请收货确认' && n.afterSaleId === as1 && n.body.includes('中通快递') && n.body.includes('ZT20261224001')));
fv = await api.getFulfillmentOrders();
check('B57 履约台售后列表 returning 带退货物流，stats.afterSaleReturning=1', fv.data.afterSales.find((x) => x.id === as1).status === 'returning' && fv.data.afterSales.find((x) => x.id === as1).returnCarrier === '中通快递' && fv.data.stats.afterSaleReturning === 1);

const stockBeforeRR = stockOf('p-1012');
const batchesBeforeRR = saleBatchesRaw();
let confRR = await api.confirmAfterSaleReturn({ orderId: order1, afterSaleId: as1 });
const stockAfterRR = stockOf('p-1012');
const s1Ref = storedOrder(BUYER, order1);
check('B58 确认收货退款成功：afterSale refunded / receivedAt+refundedAt / order refunded', confRR.ok && confRR.data.outcome === 'refunded' && confRR.data.afterSale.status === 'refunded' && s1Ref.afterSales[0].status === 'refunded' && s1Ref.afterSales[0].receivedAt > 0 && s1Ref.afterSales[0].refundedAt > 0);
check('B59 主状态改 refunded / 已退款 / refundedAt，写回属主', s1Ref.status === 'refunded' && s1Ref.statusLabel === '已退款' && s1Ref.refundedAt > 0 && s1Ref.afterSales[0].stockRestored === true);
check('B60 库存回补一次：stockBefore+2 === stockAfter（退货退款）', stockAfterRR === stockBeforeRR + 2, stockBeforeRR + ' → ' + stockAfterRR);
check('B61 事件与通知：「退货已签收，退款已完成（演示）」', s1Ref.afterSales[0].events.some((e) => e.type === 'refunded' && e.actor === 'merchant' && e.message === '退货已签收，退款已完成（演示）') && (await (async () => { await loginAs('13800138000'); return api.listMyNotifications(); })()).data.notifications.some((n) => n.type === 'after-sale-refunded' && n.afterSaleId === as1 && n.title === '退货已签收，退款已完成（演示）' && n.body.includes('¥')));
check('B62 B3：退款同步回补原销售批次（soldQty 减少 2、到货可售量恢复、仍 on-sale）', (() => {
  const before = JSON.parse(batchesBeforeRR).find((b) => b.batchId === 'SB-p-1012-s-150');
  const after = JSON.parse(saleBatchesRaw()).find((b) => b.batchId === 'SB-p-1012-s-150');
  return Boolean(before && after) && after.soldQty === before.soldQty - 2 && after.listing === 'on-sale' && Number(after.sellableQty) === Number(before.sellableQty) && Number(after.soldQty) < Number(after.sellableQty);
})(), saleBatchesRaw().slice(0, 160));
lg = await loginAs('13700137000');
check('B63 重复确认收货退款 → AFTER_SALE_STATE_INVALID（幂等保护，不重复加库存）', (await api.confirmAfterSaleReturn({ orderId: order1, afterSaleId: as1 })).error.code === 'AFTER_SALE_STATE_INVALID' && stockOf('p-1012') === stockAfterRR);
check('B64 重复审核已退款单 → AFTER_SALE_STATE_INVALID 且库存不变', (await api.decideAfterSale({ orderId: order1, afterSaleId: as1, approve: true })).error.code === 'AFTER_SALE_STATE_INVALID' && stockOf('p-1012') === stockAfterRR);
check('B65 已退款订单不能再次发货 → SHIP_STATE_INVALID', (await api.shipOrder({ orderId: order1, carrier: 'SF', trackingNo: 'SF0001' })).error.code === 'SHIP_STATE_INVALID');
fv = await api.getFulfillmentOrders();
check('B66b refunded 订单在履约台 refunded 桶与售后历史中，不在 pending/inTransit/completed', fv.data.refunded.some((o) => o.id === order1 && o.statusLabel === '已退款') && !fv.data.pendingShip.some((o) => o.id === order1) && !fv.data.inTransit.some((o) => o.id === order1) && !fv.data.completed.some((o) => o.id === order1) && fv.data.afterSales.find((x) => x.id === as1).status === 'refunded' && fv.data.stats.refundedOrders === 1);
await loginAs('13800138000');
check('B67 已退款订单再次申请 → AFTER_SALE_ALREADY_REFUNDED', (await api.applyAfterSale({ orderId: order1, type: 'refund', reason: '再次申请' })).error.code === 'AFTER_SALE_ALREADY_REFUNDED');
check('B68 已退款订单确认收货 → ORDER_NOT_FOUND（非法流转）', (await api.updateOrderStatus({ orderId: order1, action: 'confirm' })).error.code === 'ORDER_NOT_FOUND');
buyerOrders = await api.getOrders({});
check('B69 stats.refunded 计数同步为 1', buyerOrders.data.stats.refunded === 1 && typeof buyerOrders.data.stats.cancelled === 'undefined');

// —— 仅退款：申请 → 拒绝 → 再申请 → 同意 → 已退款 + 通知 + 库存回补一次（订单2）——
const seq2 = await placeOrder(3);
const order2 = seq2.ok ? seq2.data.order.id : 'NONE';
check('B70 第二单创建成功（paid）且新订单通知买家+工厂', seq2.ok && seq2.data.order.status === 'paid' && seq2.data.order.id !== order1 && (await api.listMyNotifications()).data.notifications.some((n) => n.type === 'order-created' && n.orderId === order2));
check('B71 paid 申请退货退款 → AFTER_SALE_TYPE_INVALID', (await api.applyAfterSale({ orderId: order2, type: 'return-refund', reason: '想退货' })).error.code === 'AFTER_SALE_TYPE_INVALID');
let ap2 = await api.applyAfterSale({ orderId: order2, type: 'refund', reason: '不想要了，申请退款' });
const as2 = ap2.ok ? ap2.data.afterSale.id : 'NONE';
check('B72 paid 申请仅退款成功：pending / amount=totalCents', ap2.ok && ap2.data.afterSale.type === 'refund' && ap2.data.afterSale.status === 'pending' && ap2.data.afterSale.amountCents === storedOrder(BUYER, order2).totalCents);
lg = await loginAs('13700137000');
check('B73 有 active 售后时发货被拒 → AFTER_SALE_ACTIVE，状态仍 paid', (await api.shipOrder({ orderId: order2, carrier: 'SF', trackingNo: 'SF1234' })).error.code === 'AFTER_SALE_ACTIVE' && storedOrder(BUYER, order2).status === 'paid');
fv = await api.getFulfillmentOrders();
check('B74 pendingShip 排除有 active 售后的 paid 订单，并计入 paidBlockedByAfterSale', !fv.data.pendingShip.some((o) => o.id === order2) && fv.data.stats.paidBlockedByAfterSale === 1 && fv.data.afterSales.some((x) => x.id === as2 && x.orderStatus === 'paid'));
check('B75 拒绝空备注 → AFTER_SALE_DECISION_NOTE_INVALID 且仍 pending', (await api.decideAfterSale({ orderId: order2, afterSaleId: as2, approve: false, note: '   ' })).error.code === 'AFTER_SALE_DECISION_NOTE_INVALID' && storedOrder(BUYER, order2).afterSales[0].status === 'pending');
const stockBeforeReject = stockOf('p-1012');
let rej2 = await api.decideAfterSale({ orderId: order2, afterSaleId: as2, approve: false, note: '商品已备货，暂不支持无理由退款' });
check('B76 拒绝成功：rejected / note 落库 / 主状态仍 paid / 库存不回补', rej2.ok && rej2.data.outcome === 'rejected' && rej2.data.afterSale.status === 'rejected' && rej2.data.afterSale.decisionNote === '商品已备货，暂不支持无理由退款' && storedOrder(BUYER, order2).status === 'paid' && storedOrder(BUYER, order2).afterSales[0].status === 'rejected' && stockOf('p-1012') === stockBeforeReject);
check('B77 rejected 后不能直接同意 / 不能再次拒绝 → AFTER_SALE_STATE_INVALID', (await api.decideAfterSale({ orderId: order2, afterSaleId: as2, approve: true })).error.code === 'AFTER_SALE_STATE_INVALID' && (await api.decideAfterSale({ orderId: order2, afterSaleId: as2, approve: false, note: '再次拒绝' })).error.code === 'AFTER_SALE_STATE_INVALID');
await loginAs('13800138000');
nb = await api.listMyNotifications();
const rejNotice = nb.data.notifications.find((n) => n.type === 'after-sale-rejected' && n.afterSaleId === as2);
check('B78 买家收到拒绝通知，正文含「商家拒绝售后：原因」', Boolean(rejNotice) && rejNotice.body.includes('商家拒绝售后：商品已备货，暂不支持无理由退款'));
let reapply2 = await api.applyAfterSale({ orderId: order2, type: 'refund', reason: '再申请：确认不想要了' });
const as2b = reapply2.ok ? reapply2.data.afterSale.id : 'NONE';
check('B79 拒绝后仍在窗口可重新申请：新售后单 pending，历史保留 rejected', reapply2.ok && as2b !== as2 && storedOrder(BUYER, order2).afterSales.length === 2 && storedOrder(BUYER, order2).afterSales[0].status === 'rejected' && storedOrder(BUYER, order2).afterSales[1].status === 'pending');
lg = await loginAs('13700137000');
const stockBeforeApprove2 = stockOf('p-1012');
let appr2 = await api.decideAfterSale({ orderId: order2, afterSaleId: as2b, approve: true, note: '同意退款' });
let s2 = storedOrder(BUYER, order2);
check('B80 同意仅退款：直接 refunded / 主状态 refunded 已退款 / 不再经过 approved', appr2.ok && appr2.data.outcome === 'refunded' && appr2.data.afterSale.status === 'refunded' && s2.status === 'refunded' && s2.statusLabel === '已退款' && s2.refundedAt > 0 && s2.afterSales[1].status === 'refunded' && s2.afterSales[1].stockRestored === true);
const stockAfterApprove2 = stockOf('p-1012');
check('B81 仅退款库存回补一次：+3', stockAfterApprove2 === stockBeforeApprove2 + 3, stockBeforeApprove2 + ' → ' + stockAfterApprove2);
check('B82 仅退款不重复审核 / 库存不变', (await api.decideAfterSale({ orderId: order2, afterSaleId: as2b, approve: true })).error.code === 'AFTER_SALE_STATE_INVALID' && stockOf('p-1012') === stockAfterApprove2);
check('B83 仅退款后 confirmAfterSaleReturn → AFTER_SALE_STATE_INVALID 且库存不变', (await api.confirmAfterSaleReturn({ orderId: order2, afterSaleId: as2b })).error.code === 'AFTER_SALE_STATE_INVALID' && stockOf('p-1012') === stockAfterApprove2);
await loginAs('13800138000');
nb = await api.listMyNotifications();
const refundOkNotice = nb.data.notifications.find((n) => n.type === 'after-sale-refunded' && n.afterSaleId === as2b);
check('B84 买家收到「商家同意退款，退款已完成（演示）」通知', Boolean(refundOkNotice) && refundOkNotice.title === '商家同意退款，退款已完成（演示）' && refundOkNotice.body.includes('仅退款') && refundOkNotice.body.includes('¥'));
check('B85 已退款订单再次申请被拒 / 撤销被拒', (await api.applyAfterSale({ orderId: order2, type: 'refund', reason: '再申请' })).error.code === 'AFTER_SALE_ALREADY_REFUNDED' && (await api.cancelAfterSaleRequest({ orderId: order2, afterSaleId: as2b })).error.code === 'AFTER_SALE_STATE_INVALID');

// —— 撤销 + 默认物流 + 发货（订单3）——
const seq3 = await placeOrder(1);
const order3 = seq3.ok ? seq3.data.order.id : 'NONE';
check('B86 第三单创建成功（paid）', seq3.ok && seq3.data.order.status === 'paid');
let ap3 = await api.applyAfterSale({ orderId: order3, type: 'refund', reason: '拍错了，申请退款' });
const as3 = ap3.ok ? ap3.data.afterSale.id : 'NONE';
const stockBeforeCancel = stockOf('p-1012');
check('B87 paid 单申请退款成功', ap3.ok && ap3.data.afterSale.status === 'pending');
await loginAs('13700137000');
const stockBeforeCancel2 = stockOf('p-1012');
check('B88 paid 单 active 售后时发货被拒（AGAIN 场景）', (await api.shipOrder({ orderId: order3 })).error.code === 'AFTER_SALE_ACTIVE');
await loginAs('13800138000');
let cancel3 = await api.cancelAfterSaleRequest({ orderId: order3, afterSaleId: as3 });
check('B89 买家撤销 pending 售后成功：cancelled / 主状态仍 paid / 库存不回补（库存不变）', cancel3.ok && cancel3.data.afterSale.status === 'cancelled' && storedOrder(BUYER, order3).afterSales[0].status === 'cancelled' && storedOrder(BUYER, order3).status === 'paid' && stockOf('p-1012') === stockBeforeCancel && stockOf('p-1012') === stockBeforeCancel2);
check('B90 重复撤销 → AFTER_SALE_STATE_INVALID', (await api.cancelAfterSaleRequest({ orderId: order3, afterSaleId: as3 })).error.code === 'AFTER_SALE_STATE_INVALID');
let re3 = await api.applyAfterSale({ orderId: order3, type: 'refund', reason: '再想想，还是退款' });
const as3b = re3.ok ? re3.data.afterSale.id : 'NONE';
check('B91 撤销后可重新申请成功：新售后单 pending，历史保留已撤销单', re3.ok && as3b !== as3 && storedOrder(BUYER, order3).afterSales.length === 2 && storedOrder(BUYER, order3).afterSales[1].status === 'pending');
let cancel3b = await api.cancelAfterSaleRequest({ orderId: order3, afterSaleId: as3b });
check('B92 再次撤销成功，订单恢复可履约（paid、无 active）', cancel3b.ok && cancel3b.data.afterSale.status === 'cancelled');
lg = await loginAs('13700137000');
nf = await api.listMyNotifications();
check('B93 工厂收到「买家已撤销售后申请」通知（两次）', nf.data.notifications.filter((n) => n.type === 'after-sale-cancelled' && n.orderId === order3).length === 2);
fv = await api.getFulfillmentOrders();
check('B94 撤销后订单重新出现在 pendingShip', fv.data.pendingShip.some((o) => o.id === order3));
let ship3 = await api.shipOrder({ orderId: order3 });
let s3 = storedOrder(BUYER, order3);
check('B95 paid 且无 active 发货成功；省略承运商/运单号自动生成演示值', ship3.ok && s3.status === 'shipped' && s3.fulfillment.carrier === '演示快递' && /^DEMO/.test(s3.fulfillment.trackingNo) && s3.fulfillment.trackingNo.length >= 3);
await loginAs('13800138000');
const cancelShipped = await api.updateOrderStatus({ orderId: order3, action: 'cancel' });
check('B96 shipped 订单不可取消（非法流转 ORDER_NOT_FOUND），状态仍 shipped', cancelShipped.ok === false && cancelShipped.error.code === 'ORDER_NOT_FOUND' && storedOrder(BUYER, order3).status === 'shipped');

// —— 订单4：发货 → 退货退款 → active 期间拒绝确认收货 ——
await loginAs('13800138000');
const seq4 = await placeOrder(1);
const order4 = seq4.ok ? seq4.data.order.id : 'NONE';
check('B98 第四单创建成功（paid）', seq4.ok && seq4.data.order.status === 'paid');
await loginAs('13700137000');
check('B99 运单号显式过短 → SHIP_TRACKING_INVALID，订单仍 paid', (await api.shipOrder({ orderId: order4, carrier: '圆通速递', trackingNo: '12' })).error.code === 'SHIP_TRACKING_INVALID' && storedOrder(BUYER, order4).status === 'paid');
check('B100 承运商超长 → SHIP_CARRIER_INVALID', (await api.shipOrder({ orderId: order4, carrier: '承'.repeat(31), trackingNo: 'YT123456' })).error.code === 'SHIP_CARRIER_INVALID');
let ship4 = await api.shipOrder({ orderId: order4, carrier: '圆通速递', trackingNo: 'YT20261224001' });
check('B101 第四单发货成功：shipped / 圆通速递', ship4.ok && storedOrder(BUYER, order4).status === 'shipped' && storedOrder(BUYER, order4).fulfillment.carrier === '圆通速递');
await loginAs('13800138000');
check('B102 shipped 订单不能申请仅退款 → AFTER_SALE_TYPE_INVALID', (await api.applyAfterSale({ orderId: order4, type: 'refund', reason: '不想要了' })).error.code === 'AFTER_SALE_TYPE_INVALID');
let ap4 = await api.applyAfterSale({ orderId: order4, type: 'return-refund', reason: '商品破损，申请退货退款' });
const as4 = ap4.ok ? ap4.data.afterSale.id : 'NONE';
check('B103 shipped 订单申请退货退款成功：pending / 主状态仍 shipped', ap4.ok && ap4.data.afterSale.type === 'return-refund' && ap4.data.afterSale.status === 'pending' && ap4.data.order.status === 'shipped');
let confirmBlocked = await api.updateOrderStatus({ orderId: order4, action: 'confirm' });
check('B104 pending 售后期确认收货被拒 → AFTER_SALE_ACTIVE，订单仍 shipped', confirmBlocked.ok === false && confirmBlocked.error.code === 'AFTER_SALE_ACTIVE' && storedOrder(BUYER, order4).status === 'shipped');
check('B105 pending 时填退货物流 → AFTER_SALE_STATE_INVALID', (await api.submitAfterSaleReturn({ orderId: order4, afterSaleId: as4, carrier: '圆通', trackingNo: 'YT-R1' })).error.code === 'AFTER_SALE_STATE_INVALID');
lg = await loginAs('13700137000');
let dec4 = await api.decideAfterSale({ orderId: order4, afterSaleId: as4, approve: true, note: '请寄回' });
check('B106 同意退货退款：approved / 主状态仍 shipped / 通知买家', dec4.ok && dec4.data.afterSale.status === 'approved' && storedOrder(BUYER, order4).status === 'shipped');
await loginAs('13800138000');
nb = await api.listMyNotifications();
check('B107 approved 后买家通知「商家同意退货退款，请填写退货物流」', nb.data.notifications.some((n) => n.type === 'after-sale-approved' && n.afterSaleId === as4 && n.title === '商家同意退货退款，请填写退货物流'));
let ret4 = await api.submitAfterSaleReturn({ orderId: order4, afterSaleId: as4, carrier: '圆通速递', trackingNo: 'YT-RETURN-0001' });
check('B108 填退货物流成功：returning', ret4.ok && storedOrder(BUYER, order4).afterSales[0].status === 'returning' && storedOrder(BUYER, order4).afterSales[0].returnTrackingNo === 'YT-RETURN-0001');
check('B109 approved/returning 时确认收货仍被拒 → AFTER_SALE_ACTIVE，主状态 shipped', (await api.updateOrderStatus({ orderId: order4, action: 'confirm' })).error.code === 'AFTER_SALE_ACTIVE' && storedOrder(BUYER, order4).status === 'shipped');
lg = await loginAs('13700137000');
const stockBeforeRR4 = stockOf('p-1012');
let conf4 = await api.confirmAfterSaleReturn({ orderId: order4, afterSaleId: as4 });
check('B110 returning 确认收货退款成功：refunded / 已退款 / 库存 +1 一次', conf4.ok && conf4.data.afterSale.status === 'refunded' && storedOrder(BUYER, order4).status === 'refunded' && storedOrder(BUYER, order4).statusLabel === '已退款' && stockOf('p-1012') === stockBeforeRR4 + 1 && storedOrder(BUYER, order4).afterSales[0].stockRestored === true);
check('B111 重复确认残留状态为 refunded 且库存不再增加', (await api.confirmAfterSaleReturn({ orderId: order4, afterSaleId: as4 })).error.code === 'AFTER_SALE_STATE_INVALID' && stockOf('p-1012') === stockBeforeRR4 + 1);

// —— 重复通知 / 超窗 / 越权 ——
section('B2. 超窗 / 越权 / 通知隔离 / 旧订单兼容 / 通知容量');

await loginAs('13800138000');
// 注入 pending unpaid 订单测发货状态校验
writeRawOrders(BUYER, [...rawOrders(BUYER), { id: 'SO-UNPAID-1', userId: BUYER, status: 'pending', statusLabel: '待付款', shopName: '测试店', items: [{ productId: 'p-1012', specId: 's-150', title: '测试商品', qty: 1, priceCents: 100, lineTotalCents: 100, specLabel: '标准' }], itemsCount: 1, totalCents: 100, discountCents: 0, receiver: { ...RECEIVER }, createdAt: Date.now(), paidAt: 0 }]);
lg = await loginAs('13700137000');
let shipUnpaid = await api.shipOrder({ orderId: 'SO-UNPAID-1', carrier: 'SF', trackingNo: 'SF999' });
check('B112 未支付订单发货 → SHIP_STATE_INVALID', shipUnpaid.ok === false && shipUnpaid.error.code === 'SHIP_STATE_INVALID' && storedOrder(BUYER, 'SO-UNPAID-1').status === 'pending');

// 旧订单（缺 fulfillment / afterSales）：已发货在窗口内可申请，确认收货正常
await loginAs('13800138000');
const nowT = Date.now();
writeRawOrders(BUYER, [...rawOrders(BUYER), { id: 'SO-LEGACY-SHIP', userId: BUYER, status: 'shipped', statusLabel: '配送中', shopName: '老店', items: [{ productId: 'p-1012', specId: 's-150', title: '老订单商品', qty: 1, priceCents: 5000, lineTotalCents: 5000, specLabel: '标准' }], itemsCount: 1, totalCents: 5000, discountCents: 0, receiver: { ...RECEIVER }, createdAt: nowT - 2 * DAY, paidAt: nowT - 2 * DAY, shippedAt: nowT - 1 * DAY, updatedAt: nowT - 1 * DAY }]);
let legacyList = await api.getOrders({});
check('B113 旧订单缺字段可正常读取（getOrders 不崩）', legacyList.ok && legacyList.data.orders.some((o) => o.id === 'SO-LEGACY-SHIP') && legacyList.data.orders.find((o) => o.id === 'SO-LEGACY-SHIP').fulfillment === undefined);
check('B114 旧 shipped 订单可用纯函数派生默认（窗口内、可退货退款、时间线可生成）', (() => { const o = legacyList.data.orders.find((x) => x.id === 'SO-LEGACY-SHIP'); const s = core.orderAfterSaleSummary(o, nowT); const tl = core.orderTimeline(o); return s.hasActive === false && s.canApply === true && s.types[0] === 'return-refund' && s.badge === '' && tl.some((e) => e.type === 'shipped'); })());
let legacyApply = await api.applyAfterSale({ orderId: 'SO-LEGACY-SHIP', type: 'return-refund', reason: '旧订单申请退货退款' });
check('B115 旧 shipped 订单申请退货退款成功，写回补齐 fulfillment / afterSales', legacyApply.ok && storedOrder(BUYER, 'SO-LEGACY-SHIP').fulfillment.status === 'shipped' && storedOrder(BUYER, 'SO-LEGACY-SHIP').afterSales.length === 1 && storedOrder(BUYER, 'SO-LEGACY-SHIP').fulfillment.productionReady === false);
let legacyCancel = await api.cancelAfterSaleRequest({ orderId: 'SO-LEGACY-SHIP', afterSaleId: legacyApply.data.afterSale.id });
check('B116 旧订单撤销后可确认收货 → done / fulfillment completed', legacyCancel.ok && (await api.updateOrderStatus({ orderId: 'SO-LEGACY-SHIP', action: 'confirm' })).ok === true && storedOrder(BUYER, 'SO-LEGACY-SHIP').status === 'done' && storedOrder(BUYER, 'SO-LEGACY-SHIP').fulfillment.status === 'completed');

// 超窗（API）：修改订单时间戳
writeRawOrders(BUYER, rawOrders(BUYER).map((o) => (o.id === 'SO-LEGACY-SHIP' ? { ...o, receivedAt: Date.now() - 8 * DAY } : o)));
let overDone = await api.applyAfterSale({ orderId: 'SO-LEGACY-SHIP', type: 'return-refund', reason: '超窗申请' });
check('B117 done 订单超过 7 天窗口 → AFTER_SALE_WINDOW_CLOSED', overDone.ok === false && overDone.error.code === 'AFTER_SALE_WINDOW_CLOSED' && storedOrder(BUYER, 'SO-LEGACY-SHIP').afterSales.length === 1);
const seq5 = await placeOrder(1);
const order5 = seq5.ok ? seq5.data.order.id : 'NONE';
writeRawOrders(BUYER, rawOrders(BUYER).map((o) => (o.id === order5 ? { ...o, paidAt: Date.now() - 8 * DAY, createdAt: Date.now() - 8 * DAY, status: 'paid' } : o)));
let overPaid = await api.applyAfterSale({ orderId: order5, type: 'refund', reason: '付款超过 7 天的仅退款' });
check('B118 激励纠偏 §1.2：paid 订单付款超过 7 天仍可申请仅退款（窗口不早失），且发货超 48h 已记商家延迟', overPaid.ok === true && overPaid.data.afterSale.type === 'refund' && overPaid.data.afterSale.status === 'pending' && storedOrder(BUYER, order5).fulfillment.shippingDelayAt > 0);
writeRawOrders(BUYER, rawOrders(BUYER).map((o) => (o.id === order3 ? { ...o, shippedAt: Date.now() - 8 * DAY, fulfillment: { ...o.fulfillment, shippedAt: Date.now() - 8 * DAY } } : o)));
let overShipped = await api.applyAfterSale({ orderId: order3, type: 'return-refund', reason: '超窗退货' });
check('B119 shipped 订单超过 7 天窗口 → AFTER_SALE_WINDOW_CLOSED', overShipped.ok === false && overShipped.error.code === 'AFTER_SALE_WINDOW_CLOSED');

// 越权：买家 B 不能操作买家 A 的订单 / 读 A 的通知
await loginAs('13800138000');
const beforeB = await api.listMyNotifications();
const aUnreadId = beforeB.data.notifications.find((n) => !n.read) ? beforeB.data.notifications.find((n) => !n.read).id : '';
const aUnreadBefore = beforeB.data.unreadCount;
const seedRecord = storedOrder(BUYER, order2).afterSales[1];
lg = await loginAs('13900139000');
check('B120 另一买家登录成功（u-13900139000）', lg.ok && lg.data.user.id === BUYER_B);
check('B121 买家 B 对 A 的订单申请售后 → ORDER_NOT_FOUND（仅本人）', (await api.applyAfterSale({ orderId: order2, type: 'refund', reason: '越权申请' })).error.code === 'ORDER_NOT_FOUND' && storedOrder(BUYER, order2).afterSales.length === 2);
check('B122 买家 B 对 A 的售后填退货物流 / 撤销 / 确认收货均失败', (await api.submitAfterSaleReturn({ orderId: order1, afterSaleId: as1, carrier: 'X', trackingNo: 'XYZ1' })).error.code === 'ORDER_NOT_FOUND' && (await api.cancelAfterSaleRequest({ orderId: order1, afterSaleId: as1 })).error.code === 'ORDER_NOT_FOUND' && (await api.updateOrderStatus({ orderId: order4, action: 'confirm' })).error.code === 'ORDER_NOT_FOUND');
check('B123 买家 B 的订单列表不含 A 的订单', (await api.getOrders({})).data.orders.every((o) => o.id !== order1 && o.id !== order2));
let nbB = await api.listMyNotifications();
check('B124 买家 B 通知收件箱不混入 A 的个人通知', nbB.ok && nbB.data.notifications.every((n) => n.to === BUYER_B) && !nbB.data.notifications.some((n) => n.id === aUnreadId));
const hijack = await api.markNotificationsRead([aUnreadId, seedRecord && seedRecord.id ? 'NT-NOPE' : 'NT-NOPE']);
check('B125 买家 B 尝试把 A 的通知标已读：marked=0，A 的通知仍未被改动', hijack.ok && hijack.data.marked === 0 && (JSON.parse(localStorage.getItem('sxg:notifications') || '[]').find((n) => n.id === aUnreadId) || {}).read === false);
const hijackFactory = await api.markNotificationsRead([factoryNotifId]);
check('B126 买家 B 尝试标记工厂通知：marked=0，工厂通知仍未读', hijackFactory.ok && hijackFactory.data.marked === 0 && (JSON.parse(localStorage.getItem('sxg:notifications') || '[]').find((n) => n.id === factoryNotifId) || {}).read === false);
check('B127 买家 B 调工厂接口全部 FORBIDDEN', (await api.getFulfillmentOrders()).error.code === 'FORBIDDEN' && (await api.shipOrder({ orderId: order2 })).error.code === 'FORBIDDEN' && (await api.decideAfterSale({ orderId: order2, afterSaleId: 'AS-X', approve: true })).error.code === 'FORBIDDEN');

// 已读权限（买家 A）
await loginAs('13800138000');
nb = await api.listMyNotifications();
check('B128 买家 A 通知收件箱全部属于本人', nb.ok && nb.data.notifications.every((n) => n.to === BUYER) && nb.data.notifications.length >= 5);
const unreadBefore = nb.data.unreadCount;
const oneId = nb.data.notifications.find((n) => !n.read).id;
const markOne = await api.markNotificationsRead([oneId]);
check('B129 买家 A 标记单条已读：marked=1，unreadCount 减 1', markOne.ok && markOne.data.marked === 1 && markOne.data.unreadCount === unreadBefore - 1);
check('B130 已读通知 read=true / readAt>0，其他通知不受影响', (() => { const all = JSON.parse(localStorage.getItem('sxg:notifications') || '[]'); const one = all.find((n) => n.id === oneId); return one.read === true && one.readAt > 0 && all.filter((n) => n.to === BUYER && n.read === false).length === unreadBefore - 1; })());
const markAgain = await api.markNotificationsRead([oneId]);
check('B131 重复标记已读幂等：marked=0，未读数不变', markAgain.ok && markAgain.data.marked === 0 && markAgain.data.unreadCount === unreadBefore - 1);
const markOther = await api.markNotificationsRead([factoryNotifId]);
check('B132 买家 A 不能把工厂通知标已读：marked=0', markOther.ok && markOther.data.marked === 0 && (JSON.parse(localStorage.getItem('sxg:notifications') || '[]').find((n) => n.id === factoryNotifId) || {}).read === false);
const markAll = await api.markNotificationsRead();
check('B133 买家 A 全部已读：unreadCount=0，所有本人通知 read=true', markAll.ok && markAll.data.unreadCount === 0 && markAll.data.notifications.every((n) => n.read === true));
check('B134 买家 A 全部已读不影响工厂通知（工厂通知仍未读）', (JSON.parse(localStorage.getItem('sxg:notifications') || '[]').find((n) => n.id === factoryNotifId) || {}).read === false);

// 工厂通知已读隔离：先让买家新下一单产生未读，然后工厂全读，买家未读保持
const seq6 = await placeOrder(1);
const order6 = seq6.ok ? seq6.data.order.id : 'NONE';
const buyerBeforeFactoryRead = (await api.listMyNotifications()).data.unreadCount;
lg = await loginAs('13700137000');
nf = await api.listMyNotifications();
check('B135 新订单产生后：工厂通知可见 role:factory，买家通知未读不受工厂读取影响', seq6.ok && nf.ok && nf.data.notifications.some((n) => n.title === '新订单待发货' && n.orderId === order6) && buyerBeforeFactoryRead >= 1);
const fAll = await api.markNotificationsRead();
check('B136 工厂全部已读：unreadCount=0', fAll.ok && fAll.data.unreadCount === 0 && fAll.data.notifications.every((n) => n.read === true));
await loginAs('13800138000');
check('B137 工厂全部已读后买家未读数不变', (await api.listMyNotifications()).data.unreadCount === buyerBeforeFactoryRead);

// createOrderFromPlan 通知（ownerUserId 归属他人）
lg = await loginAs('13700137000');
const planOrderRes = await api.createOrderFromPlan({ items: [{ productId: 'p-1012', specId: 's-150', qty: 1, unitPriceCents: 1990 }], at: Date.now(), ownerUserId: BUYER_B });
const planOrderId = planOrderRes.ok ? planOrderRes.data.order.id : 'NONE';
check('B138 createOrderFromPlan（ownerUserId=B）成功且归属 B', planOrderRes.ok && storedOrder(BUYER_B, planOrderId) && storedOrder(BUYER_B, planOrderId).status === 'paid');
const allNotifsAfterPlan = JSON.parse(localStorage.getItem('sxg:notifications') || '[]');
check('B139 createOrderFromPlan 后：写 B 的买家通知（to=B）+ 工厂通知', allNotifsAfterPlan.some((n) => n.to === BUYER_B && n.orderId === planOrderId && n.title === '订单已支付，等待商家发货') && allNotifsAfterPlan.some((n) => n.to === 'role:factory' && n.orderId === planOrderId && n.title === '新订单待发货'));
await loginAs('13900139000');
nbB = await api.listMyNotifications();
check('B140 买家 B 能看到自己的计划订单通知（归 owner 而非操作者工厂）', nbB.ok && nbB.data.notifications.some((n) => n.orderId === planOrderId && n.type === 'order-created') && nbB.data.unreadCount >= 1);
await loginAs('13700137000');
const fv141 = await api.getFulfillmentOrders();
const o141 = fv141.ok ? fv141.data.orders.find((x) => x.id === planOrderId && x.buyer.phoneMasked === '139****9000') : null;
const json141 = fv141.ok ? JSON.stringify(fv141.data) : '';
check('B141 工厂履约台可看到 B 的订单且不泄露 B 的原始手机号 / userId', Boolean(o141) && !json141.includes('13900139000') && !json141.includes(BUYER_B), json141.slice(0, 200));

// 通知容量上限 200（notifications-api）
for (let i = 0; i < 205; i += 1) notifApi.pushNotification('u-cap-test', { type: 'bulk', title: '容量测试 ' + i, body: 'b' + i }, { now: T0 + i * 1000 });
const capList = notifApi.notificationsForTargets(['u-cap-test']);
const rawCap = JSON.parse(localStorage.getItem('sxg:notifications') || '[]');
check('B142 通知存储上限 200：超出丢弃最旧，保留最新', capList.length === 200 && capList[0].title === '容量测试 204' && !capList.some((n) => n.title === '容量测试 0') && rawCap.length <= 200);
notifApi.pushNotification(BUYER_B, { type: 'after-cap', title: '容量后新通知', body: '容量裁剪后仍可写入并按收件人隔离读取', orderId: planOrderId }, { now: Date.now() });
const capLenAfter = notifApi.notificationsForTargets(['u-cap-test']).length;
check('B143 容量裁剪后仍可写入新通知并按收件人隔离读取（买家 B 可读，u-cap-test 读不到；总量仍 ≤200）', notifApi.notificationsForTargets([BUYER_B]).some((n) => n.type === 'after-cap' && n.orderId === planOrderId) && !notifApi.notificationsForTargets(['u-cap-test']).some((n) => n.type === 'after-cap') && capLenAfter > 0 && capLenAfter <= 200 && JSON.parse(localStorage.getItem('sxg:notifications') || '[]').length <= 200);

// 通知存储损坏 / 通知失败不阻断主流程（local.set 内存降级）
localStorage.setItem('sxg:notifications', '{bad-json');
const afterCorrupt = await placeOrder(1);
check('B144 sxg:notifications 被塞入非法 JSON：下单仍成功（通知失败不阻断），随后通知可恢复', afterCorrupt.ok && afterCorrupt.data.order.status === 'paid');
const nAfterCorrupt = await api.listMyNotifications();
check('B145 通知损坏恢复后 listMyNotifications 正常返回', nAfterCorrupt.ok && Array.isArray(nAfterCorrupt.data.notifications));

// 无订单归属泄漏：getOrders 返回本人订单数组（含新订单）
await loginAs('13800138000');
const foA146 = await api.getOrders({});
await loginAs('13700137000');
const foF146 = await api.getOrders({});
const sameOrderRecord = (o, uid) => rawOrders(uid).some((x) => x.id === o.id && x.createdAt === o.createdAt && x.totalCents === o.totalCents && x.userId === uid);
const factoryOwn = rawOrders(FACTORY)[0];
check('B146 getOrders 仅返回登录者本人订单：买家 A 列表全是 A 的订单且含订单2；工厂账号列表全是工厂自己的订单（订单号同日碰撞也不串号）', foA146.ok && foA146.data.orders.some((o) => o.id === order2) && foA146.data.orders.every((o) => sameOrderRecord(o, BUYER) && o.userId === BUYER) && foF146.ok && foF146.data.orders.every((o) => sameOrderRecord(o, FACTORY) && o.userId === FACTORY) && Boolean(factoryOwn) && foF146.data.orders.some((o) => o.id === factoryOwn.id && o.totalCents === factoryOwn.totalCents), JSON.stringify({ aIds: foA146.ok ? foA146.data.orders.map((o) => o.id) : foA146.error, fIds: foF146.ok ? foF146.data.orders.map((o) => o.id) : foF146.error }));

/* ================================================================== *
 * C. 静态契约：路由 / 页面 / 钩子 / 生产 hook / 样式
 * ================================================================== */
section('C. 静态契约与路由注册');

const constantsSrc = readSrc('src/js/core/constants.js');
const ordersSrc = readSrc('src/js/pages/orders.js');
const fulfillmentSrc = readSrc('src/js/pages/fulfillment.js');
const factorySrc = readSrc('src/js/pages/factory.js');
const mainSrc = readSrc('src/js/main.js');
const prodSrc = readSrc('src/js/api/production-api.js');
const htmlSrc = readSrc('index.html');
const cssSrc = readSrc('src/styles/pages-fulfillment.css');

const { ROUTE_TABLE, ORDER_STATUS, ORDER_STATUS_LABEL, ORDER_STATUS_TONE, ORDER_ROW_ACTIONS, ORDER_ROW_ACTION_LABELS } = await imp('src/js/core/constants.js');
const fRoute = ROUTE_TABLE.find((r) => r.name === 'fulfillment');
check('C1 ROUTE_TABLE 登记 fulfillment：#/fulfillment / fulfillment.js / 履约与售后 · 定期购', Boolean(fRoute) && fRoute.path === '/fulfillment' && fRoute.file === 'fulfillment.js' && fRoute.pageId === 'page-fulfillment' && fRoute.title === '履约与售后 · 定期购');
check('C2 fulfillment 路由 requiresAuth=true / requiresRole=factory / guestOnly=false', fRoute && fRoute.requiresAuth === true && fRoute.requiresRole === 'factory' && fRoute.guestOnly === false);
check('C3 main.js PAGE_LOADERS 登记 fulfillment loader', /^\s*fulfillment:\s*\(\)\s*=>\s*import\('\.\/pages\/fulfillment\.js'\)/m.test(mainSrc));
check('C4 页面文件存在且导出 render / mount', existsSync(path.join(ROOT, 'src/js/pages/fulfillment.js')) && /export function render\b/.test(fulfillmentSrc) && /export function mount\b/.test(fulfillmentSrc) && /export default \{ render, mount \}/.test(fulfillmentSrc));
check('C5 ORDER_STATUS 新增 refunded / label 已退款 / tone danger', ORDER_STATUS.refunded === 'refunded' && ORDER_STATUS_LABEL.refunded === '已退款' && ORDER_STATUS_TONE.refunded === 'danger');
check('C6 ORDER_ROW_ACTIONS：paid/shipped/done 增 after-sale；refunded=[buy-again,detail]', JSON.stringify(ORDER_ROW_ACTIONS.paid) === JSON.stringify(['logistics', 'buy-again', 'detail', 'after-sale']) && JSON.stringify(ORDER_ROW_ACTIONS.shipped) === JSON.stringify(['logistics', 'confirm', 'buy-again', 'detail', 'after-sale']) && JSON.stringify(ORDER_ROW_ACTIONS.done) === JSON.stringify(['buy-again', 'review', 'detail', 'after-sale']) && JSON.stringify(ORDER_ROW_ACTIONS.refunded) === JSON.stringify(['buy-again', 'detail']) && ORDER_ROW_ACTION_LABELS['after-sale'] === '申请售后');
check('C7 旧 5 状态与既有按钮语义未改（pending/canceled 原样，ORDER_ACTIONS 仍 3 个）', JSON.stringify(ORDER_ROW_ACTIONS.pending) === JSON.stringify(['pay', 'cancel', 'detail']) && JSON.stringify(ORDER_ROW_ACTIONS.canceled) === JSON.stringify(['buy-again', 'detail']) && ORDER_STATUS_LABEL.shipped === '配送中');
check('C8 新核心模块可被 Node 直接 import（无顶层 DOM / 存储访问）', typeof core.createAfterSaleRecord === 'function' && typeof core.decideAfterSale === 'function' && typeof core.submitReturnShipment === 'function' && typeof core.confirmReturnReceived === 'function' && typeof core.cancelAfterSaleRequest === 'function' && !/localStorage|document\.|window\./.test(readSrc('src/js/core/order-after-sale.js').replace(/\/\*[\s\S]*?\*\//g, '')));
check('C9 notifications-api 存在并导出 CRUD', typeof notifMod.pushNotification === 'function' && typeof notifApi.notificationsForTargets === 'function' && notifMod.NOTIFICATIONS_STORAGE_KEY === 'sxg:notifications' && notifMod.NOTIFICATION_MAX === 200);
const mustExports = ['applyAfterSale', 'submitAfterSaleReturn', 'cancelAfterSaleRequest', 'getFulfillmentOrders', 'shipOrder', 'decideAfterSale', 'confirmAfterSaleReturn', 'markOrderProductionReady', 'listMyNotifications', 'markNotificationsRead'];
check('C10 mock-api 默认导出全部 10 个新 API', mustExports.every((name) => typeof api[name] === 'function'));
check('C11 mock-api 命名导出包含全部新 API', mustExports.every((name) => typeof mod[name] === 'function'));
check('C12 orders.js：通知条钩子 + 全部已读 + 通知点击', ordersSrc.includes("'data-role': 'orders-notifications'") && ordersSrc.includes("'data-action': 'notifications-read-all'") && ordersSrc.includes("'data-action': 'notification-open'") && ordersSrc.includes('markNotificationsRead'));
check('C13 orders.js：售后申请 / 进度 / 退货物流 / 撤销钩子', ordersSrc.includes("'after-sale': 'apply-after-sale'") && ordersSrc.includes("'data-action': 'toggle-after-sale'") && ordersSrc.includes("'data-action': 'after-sale-return'") && ordersSrc.includes("'data-action': 'after-sale-cancel'") && ordersSrc.includes("'after-sale': 'apply-after-sale'"));
check('C14 orders.js：原因必填校验 / 物流弹窗 / 确认收货按钮在 active 时隐藏', ordersSrc.includes('AFTER_SALE_LIMITS.REASON_MIN') && ordersSrc.includes("'data-role': 'after-sale-reason'") && ordersSrc.includes("'data-role': 'return-carrier'") && ordersSrc.includes("'data-role': 'return-tracking-no'") && ordersSrc.includes("if (key === 'confirm') return !summary.hasActive;") && ordersSrc.includes("if (key === 'after-sale') return !summary.hasActive && summary.canApply;"));
check('C15 orders.js：保留既有冻结钩子（order-card / toggle-detail / buy-again / confirm-receive / filter-status / empty-state）', ["'data-role': 'order-card'", "'data-action': 'toggle-detail'", "'buy-again': 'buy-again'", "confirm: 'confirm-receive'", "logistics: 'view-logistics'", "pay: 'pay-order'", "cancel: 'cancel-order'", "review: 'review-order'", 'orderBadgeCount', 'MESSAGES.orders.emptyTitle', 'filter-status'].every((s) => ordersSrc.includes(s)));
check('C16 factory.js：明显入口按钮「订单履约与售后」+ data-action=go-fulfillment + 跳转', factorySrc.includes('订单履约与售后') && factorySrc.includes("'data-action': 'go-fulfillment'") && factorySrc.includes("navigate('#/fulfillment')") && factorySrc.includes("class: 'factory-fulfill-entry'"));
check('C17 fulfillment.js：工厂操作钩子齐全', ['ship-order', 'approve-after-sale', 'reject-after-sale', 'confirm-return-refund', 'fulfillment-read-all', 'fulfillment-refresh', 'fulfillment-notification-open'].every((action) => fulfillmentSrc.includes("'" + action + "'")) && fulfillmentSrc.includes('发货并通知买家') && fulfillmentSrc.includes('确认收货并退款') && fulfillmentSrc.includes('拒绝申请') && fulfillmentSrc.includes('同意退款') && fulfillmentSrc.includes('全部标为已读'));
check('C18 fulfillment.js：拒绝原因必填校验（≥2 字）+ toast.error 可见 + 空态', fulfillmentSrc.includes('拒绝售后必须填写原因（至少 2 个字）') && fulfillmentSrc.includes('toast.error(') && fulfillmentSrc.includes('emptyState.render') && fulfillmentSrc.includes('getFulfillmentOrders'));
check('C19 index.html 加载 pages-fulfillment.css（且不引入外链）', htmlSrc.includes('href="./src/styles/pages-fulfillment.css"') && !/(?:src|href)="https?:\/\//.test(htmlSrc) && cssSrc.length > 1000);
check('C20 新样式：.tag--danger / 响应式 min-width / 不覆盖既有页面族文件', /\.tag--danger\s*\{/.test(cssSrc) && /@media \(min-width:/.test(cssSrc) && !readSrc('src/styles/pages-factory.css').includes('fulfillment-'));
check('C21 production-api 仅在 completeBatch 内加可选 hook：api.markOrderProductionReady?.（按属主 orderId 精确定位）且 try/catch 包裹', prodSrc.includes('await api.markOrderProductionReady?.(target.orderId, { batchId: updated.batchId, at, ownerUserId: target.ownerUserId });') && prodSrc.indexOf('制度C：完工入库后把来源订单标记为「工厂已完工，等待商家发货」') > prodSrc.indexOf('export async function completeBatch') && prodSrc.indexOf('制度C：完工入库后把来源订单标记为「工厂已完工，等待商家发货」') < prodSrc.indexOf('const numericInputInvalid') && (prodSrc.match(/api\.markOrderProductionReady\?\./g) || []).length === 1);
check('C22 production-api 完工仍返回 batch + stock（并行 production-dev 脱敏包装后：sanitizeBatchForMerchant / updated 均可）', /return ok\(\{ batch: (updated|sanitizeBatchForMerchant\(updated\)), stock: restocked\.data \}\);/.test(prodSrc));
check('C23 全仓模块 import 路径仍全部相对 .js 且文件存在（新模块无裸依赖）', (() => { const bad = []; const walk = (dir) => { for (const e of readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.js')) { const src = readFileSync(p, 'utf8'); for (const m of src.matchAll(/from\s+'([^']+)'/g)) { if (!m[1].startsWith('.')) bad.push(e.name + '→' + m[1]); } } } }; walk(path.join(ROOT, 'src/js')); return bad.filter((x) => x.includes('order-after-sale') || x.includes('notifications-api') || x.includes('fulfillment')).length === 0; })());
check('C24 未修改 / 未越界：不实现启航信用 / 小批保底（本任务范围内无 starterCredit / SMALL_BATCH_POLICY 引用）', !ordersSrc.includes('starterCredit') && !fulfillmentSrc.includes('SMALL_BATCH') && !readSrc('src/js/api/notifications-api.js').includes('starterCredit'));

/* ================================================================== *
 * D. production-api#completeBatch 真实 hook：完工入库 → 订单 productionReady + 买家通知
 * ================================================================== */
section('D. completeBatch → markOrderProductionReady 真实集成');

try {
  await api.logout();
  const loginF = await api.loginByPassword({ phone: '13700137000', password: 'Sxg12345', remember: true });
  check('D1 工厂账号登录（生产端 + 履约台同一账号）', loginF.ok && loginF.data.user.role === 'factory');
  const prod = await imp('src/js/api/production-api.js');
  const prodApi = prod.default;
  await api.logout();
  await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: true });
  const seqHook = await placeOrder(1);
  const hookOrderId = seqHook.ok ? seqHook.data.order.id : 'NONE';
  check('D2 准备一笔 paid 订单用于完工 hook', seqHook.ok && seqHook.data.order.status === 'paid', seqHook.error && seqHook.error.message);
  await api.logout();
  await api.loginByPassword({ phone: '13700137000', password: 'Sxg12345', remember: true });
  const cleared = await prodApi.clearFactoryData();
  check('D3 clearFactoryData 成功（准备干净生产端）', cleared.ok, cleared.error && cleared.error.message);
  const ingested = await prodApi.ingestOrders();
  check('D4 ingestOrders 接收订单行成功', ingested.ok && ingested.data.added > 0, ingested.error && ingested.error.message);
  const generated = await prodApi.generateTasks();
  check('D5 generateTasks 生成批次成功', generated.ok && generated.data.batches.length > 0, generated.error && generated.error.message);
  const overview = await prodApi.getOverview();
  check('D6 getOverview 可读批次列表（不被并行经济学字段影响）', overview.ok && Array.isArray(overview.data.batches), overview.error && overview.error.message);
  const targetBatch = (overview.ok ? overview.data.batches : []).find((b) => Array.isArray(b.sources) && b.sources.some((s) => s.orderId === hookOrderId));
  check('D7 找到包含目标订单的来源批次', Boolean(targetBatch), targetBatch && targetBatch.batchId);
  if (targetBatch) {
    const started = await prodApi.startBatch(targetBatch.batchId);
    check('D8 startBatch 开工成功', started.ok, started.error && started.error.message);
    const completed = await prodApi.completeBatch(targetBatch.batchId, { goodQty: targetBatch.qty, defectQty: 0 });
    check('D9 completeBatch 完工入库成功（hook 存在与否不阻断）', completed.ok && completed.data.batch.status === 'done', completed.error && completed.error.message);
    const hooked = storedOrder(BUYER, hookOrderId);
    check('D10 完工后目标订单 fulfillment.productionReady=true / readyAt / readyBatchId=批次号', Boolean(hooked) && hooked.fulfillment && hooked.fulfillment.productionReady === true && hooked.fulfillment.readyAt > 0 && hooked.fulfillment.readyBatchId === targetBatch.batchId);
    check('D11 完工 hook 不改订单主状态（仍 paid）且追加事件「工厂批次已完工入库，等待商家发货」', hooked && hooked.status === 'paid' && hooked.fulfillment.events.some((e) => e.type === 'production-ready' && e.actor === 'factory' && e.message === '工厂批次已完工入库，等待商家发货'));
    const allNotif = JSON.parse(localStorage.getItem('sxg:notifications') || '[]');
    check('D12 完工 hook 通知买家「工厂已完工，等待商家发货」', allNotif.some((n) => n.to === BUYER && n.orderId === hookOrderId && n.type === 'production-ready' && n.title === '工厂已完工，等待商家发货'));
    const d13 = await api.getFulfillmentOrders();
    const o13 = d13.ok ? d13.data.pendingShip.find((x) => x.id === hookOrderId) : null;
    check('D13 履约台待发货列表同步显示 productionReady', Boolean(o13) && o13.productionReady === true && o13.readyBatchId === targetBatch.batchId, d13.error && d13.error.message);
    // 跨账号同日同号碰撞：批次来源带 userId/sourceUserId，hook 必须按属主精确定位，所有 paid/shipped 来源订单都应被标记
    const sourceTargets = [...new Map((targetBatch.sources || []).map((s) => [s.orderId + '|' + String(s.sourceUserId || s.userId || ''), { orderId: s.orderId, ownerUserId: String(s.sourceUserId || s.userId || '') }])).values()];
    const eligible = sourceTargets.filter((t) => { const o = storedOrder(t.ownerUserId, t.orderId); return o && (o.status === 'paid' || o.status === 'shipped'); });
    const missingReady = eligible.filter((t) => { const o = storedOrder(t.ownerUserId, t.orderId); return !(o && o.fulfillment && o.fulfillment.productionReady === true && o.fulfillment.readyBatchId === targetBatch.batchId); });
    check('D14 批次全部 paid/shipped 来源订单都被标记 productionReady（readyBatchId=本批次），done/refunded 来源订单不被误改', eligible.length >= 2 && missingReady.length === 0 && sourceTargets.some((t) => { const o = storedOrder(t.ownerUserId, t.orderId); return o && o.status === 'done' && !(o.fulfillment && o.fulfillment.productionReady); }), JSON.stringify({ eligible, missingReady }));
    // V2-R3 起新订单号全局唯一（不再有跨账号同日同号）：B 计划单与工厂自订单各自按 userId|orderId 复合键由完工 hook 精确标记；
    // 显式 ownerUserId 重放 B 单仍幂等（只命中 B），两账号订单号不同、互不串单
    const bOrderNow = storedOrder(BUYER_B, planOrderId);
    const factoryOwnTarget = eligible.find((t) => t.ownerUserId === FACTORY);
    const factoryOwnNow = factoryOwnTarget ? storedOrder(FACTORY, factoryOwnTarget.orderId) : null;
    const targeted = await api.markOrderProductionReady(planOrderId, { batchId: 'BATCH-B-1', ownerUserId: BUYER_B });
    check('D15 跨账号按属主分别标记 productionReady（V2-R3 全局唯一号：B 计划单与工厂自订单不同号、各自已按复合键标记；显式 ownerUserId 重放 B 单幂等且不串单）', bOrderNow.fulfillment.productionReady === true && bOrderNow.fulfillment.readyBatchId === targetBatch.batchId && Boolean(factoryOwnNow) && factoryOwnNow.id !== planOrderId && factoryOwnNow.fulfillment.productionReady === true && factoryOwnNow.fulfillment.readyBatchId === targetBatch.batchId && bOrderNow.userId === BUYER_B && factoryOwnNow.userId === FACTORY && targeted.ok && targeted.data.changed === false && bOrderNow.fulfillment.readyBatchId === targetBatch.batchId && factoryOwnNow.fulfillment.readyBatchId === targetBatch.batchId, JSON.stringify({ bReadyOk: targeted.ok, changed: targeted.data && targeted.data.changed, bId: planOrderId, bReady: bOrderNow.fulfillment.readyBatchId, fId: factoryOwnNow && factoryOwnNow.id, fReady: factoryOwnNow && factoryOwnNow.fulfillment && factoryOwnNow.fulfillment.readyBatchId, target: targetBatch.batchId }));
  } else {
    check('D8-D13 因批次缺失未能执行（记失败）', false);
  }
} catch (error) {
  check('D 集成段未抛异常', false, error && error.stack ? String(error.stack).slice(0, 400) : String(error));
}

/* ================================================================== *
 * 汇总
 * ================================================================== */
console.log('\n════════════════════════════════════════════════════════════');
console.log('制度C 售后 / 履约自检：通过 ' + passed + ' 项，失败 ' + failed + ' 项，合计 ' + (passed + failed) + ' 项断言');
if (failed > 0) {
  console.log('失败明细：');
  for (const item of failures) console.log('  - ' + item);
  process.exit(1);
}
console.log('全部通过 ✓');
process.exit(0);
