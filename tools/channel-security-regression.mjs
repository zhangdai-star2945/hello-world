#!/usr/bin/env node
/**
 * 渠道权限 / 推荐防环 / 注册会话一致性 · 安全回归（真实长测修复批次 2026-12-24）
 * 覆盖：
 *  - P1：全部商家管理写 API 仅商家管理员（成员/操作员/平台/其他商家/省略 actor 全部 CHANNEL_FORBIDDEN）；成员合法自购/取消/支付/本人全额退款/推荐变更申请仍可用；确认返点、单笔/批量结算仅管理员；退款按最小权限（管理员全/部分，成员/操作员仅本人全额）。
 *  - P2：bindReferral / rebindReferral / requestReferralChange / reviewReferralRequest approve 推荐图 DFS 防环（直接自荐 REFERRAL_SELF；二环/三环/审批时成环 REFERRAL_CYCLE；终止关系不计入；既有合法改绑仍通过）。
 *  - P7：注册后未记住会话（sessionStorage）立即读取身份/提交企业认证成功；记住我（localStorage）与不记住我都会话都可用。
 * 说明：P5 清单按钮真实浏览器用例见 tools/templates-apply-regression.mjs（本脚本末尾含对应源码接线静态断言）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
function fakeStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear(), key: (i) => Array.from(m.keys())[i] ?? null, get length() { return m.size; } };
}
globalThis.localStorage = fakeStorage(); globalThis.sessionStorage = fakeStorage();
const mockMod = await import('../src/js/api/mock-api.js'); const mock = mockMod.default; mockMod.setNetworkDelay(0, 1);
const api = (await import('../src/js/api/channel-api.js')).default;
const identity = await import('../src/js/api/identity-api.js');

let pass = 0; let fail = 0; const failures = [];
function check(name, cond, detail = '') { if (cond) { pass += 1; } else { fail += 1; failures.push({ name, detail: String(detail).slice(0, 800) }); console.log('✗ ' + name + (detail ? ' → ' + String(detail).slice(0, 500) : '')); } }
function section(title) { console.log('\n— ' + title); }
const reset = () => { localStorage.clear(); sessionStorage.clear(); return api.resetChannelDemo(); };
const snapshot = () => JSON.stringify(api.getChannelStateSnapshot().data);
const A = 'm-demo-a'; const B = 'm-demo-b'; const P = { role: 'platform', userId: 'u-platform-admin' };
const clone = (v) => JSON.parse(JSON.stringify(v));
const expectForbidden = (r) => Boolean(r && r.ok === false && r.error && r.error.code === 'CHANNEL_FORBIDDEN');

/* ============================================================ P1：管理员写 API 权限矩阵 ============================================================ */
section('P1.1 普通成员 / 操作员 / 平台 / 其他商家 / 省略 actor 调用全部商家管理写 API → CHANNEL_FORBIDDEN 且零落库');
reset();
let base = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-bob' });
check('前置：合法成员 Bob 创建自己的待支付渠道单成功', base.ok && base.data.order.status === 'pending-payment');
let paidBase = api.payOrder(base.data.order.id, { paymentRef: 'SEC-BASE-1', actor: 'u-bob' });
const rbId = paidBase.ok && paidBase.data.rebates[0] ? paidBase.data.rebates[0].id : '';
check('前置：Bob 支付后生成 1 条待确认返点（rb-1）', paidBase.ok && paidBase.data.rebates.length === 1 && Boolean(rbId));
const beforeAttack = snapshot();
const adminOnlyCalls = [
  ['configureMerchant', (actor) => api.configureMerchant(A, { name: '越权改名', defaultRebateRateBp: 9000, actor })],
  ['setChannelEnabled', (actor) => api.setChannelEnabled(A, false, actor)],
  ['configureSettlement', (actor) => api.configureSettlement(A, { cycle: 'weekly', actor })],
  ['createLevel', (actor) => api.createLevel(A, { name: '越权等级', code: 'HACK', rebateRateBp: 9000, actor })],
  ['editLevel', (actor) => api.editLevel(A, 'lv-a-silver', { name: '越权改等级', actor })],
  ['setLevelStatus', (actor) => api.setLevelStatus(A, 'lv-a-silver', 'disabled', actor)],
  ['assignMemberLevel', (actor) => api.assignMemberLevel(A, 'u-bob', 'lv-a-gold', actor)],
  ['setPriceRule', (actor) => api.setPriceRule({ merchantId: A, productId: 'p-a1', priceCents: 1, actor })],
  ['setRebateRule', (actor) => api.setRebateRule({ merchantId: A, memberId: 'u-alice', rebateRateBp: 9000, actor })],
  ['reviewApplication', (actor) => api.reviewApplication(A, 'u-dave', { approve: true, actor })],
  ['setMemberStatus', (actor) => api.setMemberStatus(A, 'u-bob', 'paused', { actor, reason: '越权暂停' })],
  ['updateMemberPermissions', (actor) => api.updateMemberPermissions(A, 'u-bob', { referralPermission: true, actor })],
  ['setMemberSpecialPrice', (actor) => api.setMemberSpecialPrice(A, 'u-bob', 'p-a3', 1, actor)],
  ['setMemberSpecialRebateRate', (actor) => api.setMemberSpecialRebateRate(A, 'u-bob', 9000, actor)],
  ['bindReferral', (actor) => api.bindReferral(A, 'u-alice', 'u-bob', { actor, reason: '越权绑定' })],
  ['terminateReferral', (actor) => api.terminateReferral(A, 'ref-a-alice-bob', { actor, reason: '越权解除' })],
  ['rebindReferral', (actor) => api.rebindReferral(A, 'u-bob', 'u-carol', { actor, reason: '越权改绑' })],
  ['reviewReferralRequest', (actor) => api.reviewReferralRequest(A, 'rrq-none', { approve: true, actor })],
  ['grantOperator', (actor) => api.grantOperator(A, 'u-carol', 'u-evil', ['purchase'], actor)],
  ['revokeOperator', (actor) => api.revokeOperator(A, 'u-op1', actor)],
  ['setProductTaxConfig', (actor) => api.setProductTaxConfig(A, { productId: 'p-a1', taxBasis: 'tax-excluded', nominalRateBp: 900, actor })],
  ['clearProductTaxConfig', (actor) => api.clearProductTaxConfig(A, 'p-a1', { actor })],
  ['confirmRebate', (actor) => api.confirmRebate(rbId, { actor })],
  ['settleRebate', (actor) => api.settleRebate(rbId, { batchId: 'HACK-1', actor })],
  ['settleRebates', (actor) => api.settleRebates(A, null, { batchId: 'HACK-1', actor })],
];
const badActors = [
  ['普通成员 u-alice(string)', 'u-alice'],
  ['普通成员 u-bob(string)', 'u-bob'],
  ['企业成员 u-carol(string)', 'u-carol'],
  ['成员对象 {role:member}', { role: 'member', merchantId: A, memberId: 'u-alice' }],
  ['操作员 u-op1', 'u-op1'],
  ['操作员 u-op2', 'u-op2'],
  ['操作员 u-op3', 'u-op3'],
  ['平台对象 P', P],
  ['平台字符串', 'u-platform-admin'],
  ['其他商家 B', B],
  ['其他商家对象', { role: 'merchant', merchantId: B }],
  ['省略 actor undefined', undefined],
  ['空字符串 actor', ''],
];
const leaks = [];
for (const [label, actor] of badActors) {
  for (const [name, call] of adminOnlyCalls) {
    try {
      const r = call(actor);
      if (!expectForbidden(r)) leaks.push(label + '/' + name + ':' + (r && r.ok ? 'OK' : (r && r.error ? r.error.code : 'bad')));
    } catch (e) { leaks.push(label + '/' + name + ':THROW ' + e.message); }
  }
}
check('权限矩阵：' + adminOnlyCalls.length + ' 个商家管理/结算写 API × ' + badActors.length + ' 类非管理员 actor 全部 CHANNEL_FORBIDDEN（共 ' + (adminOnlyCalls.length * badActors.length) + ' 次调用零放行）', leaks.length === 0, JSON.stringify(leaks.slice(0, 8)));
check('越权尝试后渠道状态（成员/等级/规则/推荐/订单/返点/审计/结算批次）与尝试前逐字节一致，零落库', snapshot() === beforeAttack);

section('P1.2 商家管理员正向权限保留：字符串 merchantId 与 {role:"merchant", merchantId} 均可管理；成员自授/自提返点不再生效');
reset();
let mbOrder = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-bob' });
let mbPay = api.payOrder(mbOrder.data.order.id, { paymentRef: 'SEC-ROLE-1', actor: 'u-bob' });
const attackGrant = api.setRebateRule({ merchantId: A, memberId: 'u-alice', rebateRateBp: 9000, actor: 'u-alice' });
check('复现原 P1 攻击：u-alice 调用 setRebateRule 自授 9000bp → CHANNEL_FORBIDDEN，原特殊返点仍 500bp', expectForbidden(attackGrant) && api.resolveRebateRate(A, 'u-alice').data.rateBp === 500);
const objAdmin = { role: 'merchant', merchantId: A };
let okAdminObj = api.setRebateRule({ merchantId: A, memberId: 'u-alice', rebateRateBp: 600, actor: objAdmin });
check('管理员对象 {role:"merchant",merchantId=A} 配置 Alice 特殊返点 600bp → 成功，新支付按 600bp 计（不含税 973 → 58 分）', okAdminObj.ok && api.resolveRebateRate(A, 'u-alice').data.rateBp === 600);
let ordAfterObj = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-bob' });
let payAfterObj = api.payOrder(ordAfterObj.data.order.id, { paymentRef: 'SEC-ROLE-2', actor: 'u-bob' });
check('管理员对象配置生效后的新单返点 rate=600bp/amount=58 分（不是 9000bp）', payAfterObj.ok && payAfterObj.data.rebates.length === 1 && payAfterObj.data.rebates[0].rateBp === 600 && payAfterObj.data.rebates[0].amountCents === 58, payAfterObj.ok ? JSON.stringify(payAfterObj.data.rebates) : payAfterObj.error);
check('管理员字符串 A：setChannelEnabled(false,true)、configureSettlement 成功；成员 u-alice 调用均被拒', api.setChannelEnabled(A, false, A).ok && api.setChannelEnabled(A, true, A).ok && api.configureSettlement(A, { cycle: 'monthly', method: 'offline-cash', notes: '管理员回归', actor: A }).ok && expectForbidden(api.setChannelEnabled(A, false, 'u-alice')) && expectForbidden(api.configureSettlement(A, { cycle: 'weekly', actor: 'u-alice' })));
check('管理员字符串 A：setPriceRule / createLevel / editLevel / assignMemberLevel 正向可用；成员调用均被拒', (() => { const lv = api.createLevel(A, { name: '回归等级', code: 'SEC-REG', rebateRateBp: 280, purchasePriceRules: { 'p-a1': 1080 }, actor: A }); const ed = lv.ok ? api.editLevel(A, lv.data.level.id, { name: '回归等级改', actor: A }) : lv; const asg = lv.ok ? api.assignMemberLevel(A, 'u-bob', lv.data.level.id, A) : lv; const pr = api.setPriceRule({ merchantId: A, productId: 'p-a3', memberId: 'u-bob', priceCents: 1888, actor: A }); return lv.ok && ed.ok && asg.ok && pr.ok; })());
check('管理员字符串 A：setMemberStatus / updateMemberPermissions / setMemberSpecialPrice / setMemberSpecialRebateRate / grantOperator / revokeOperator 正向可用', (() => { const a = api.setMemberStatus(A, 'u-bob', 'paused', { actor: A, reason: '回归暂停' }); const b = api.setMemberStatus(A, 'u-bob', 'active', { actor: A }); const c = api.updateMemberPermissions(A, 'u-bob', { referralPermission: true, actor: A }); const d = api.setMemberSpecialPrice(A, 'u-bob', 'p-a3', 1700, A); const e = api.setMemberSpecialRebateRate(A, 'u-bob', 350, A); const f = api.grantOperator(A, 'u-carol', 'u-op-sec', ['purchase'], A); const g = f.ok ? api.revokeOperator(A, f.data.operator.id, A) : f; return a.ok && b.ok && c.ok && d.ok && e.ok && f.ok && g.ok && g.data.operator.status === 'revoked'; })());
check('管理员字符串 A：bindReferral / terminateReferral / rebindReferral 正向可用（合法非环）', (() => { const unbind = api.terminateReferral(A, 'ref-a-alice-bob', { actor: A, reason: '回归解除' }); const bind = api.bindReferral(A, 'u-bob', 'u-carol', { actor: A, reason: '回归合法绑定' }); const rebind = api.rebindReferral(A, 'u-bob', 'u-alice', { actor: A, reason: '回归合法改绑' }); return unbind.ok && bind.ok && rebuildOk(rebind); function rebuildOk(r) { return r.ok && r.data.referral.referrerMemberId === 'u-alice'; } })());

section('P1.3 返点确认 / 结算仅管理员；退款最小权限：管理员全/部分，成员本人或授权采购操作员仅本人全额');
reset();
let o1 = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-bob' });
let p1 = api.payOrder(o1.data.order.id, { paymentRef: 'SEC-RB-1', actor: 'u-bob' });
const rb1 = p1.data.rebates[0].id;
check('成员 Bob 对本人返点调用 confirmRebate/settleRebate → CHANNEL_FORBIDDEN，返点仍 pending-confirm', expectForbidden(api.confirmRebate(rb1, { actor: 'u-bob' })) && expectForbidden(api.settleRebate(rb1, { batchId: 'HACK-M', actor: 'u-bob' })) && api.getMerchantDashboard(A, A).data.rebates.find((r) => r.id === rb1).status === 'pending-confirm');
check('管理员对象 {role:"merchant",merchantId=A} confirmRebate → pending-settle；成员 Alice 再结算仍被拒', api.confirmRebate(rb1, { actor: objAdmin }).ok && expectForbidden(api.settleRebate(rb1, { batchId: 'HACK-M2', actor: 'u-alice' })));
const admSettle = api.settleRebate(rb1, { batchId: 'SEC-BATCH-1', actor: objAdmin });
check('管理员对象 settleRebate → settled，生成批次 SEC-BATCH-1（count=1/total=49 分）；成员 settleRebates → CHANNEL_FORBIDDEN', admSettle.ok && admSettle.data.rebate.status === 'settled' && admSettle.data.batch.count === 1 && admSettle.data.batch.totalCents === 49 && expectForbidden(api.settleRebates(A, null, { batchId: 'HACK-M3', actor: 'u-alice' })));
const settledRb = api.getMerchantDashboard(A, A).data.rebates.find((r) => r.id === rb1);
check('越权结算尝试不改变已结算状态/不新增批次（仅 1 个 SEC-BATCH-1）', settledRb.status === 'settled' && settledRb.settlementBatchId === 'SEC-BATCH-1' && api.getMerchantDashboard(A, A).data.settlementBatches.length === 1);

reset();
const mkPaid = (memberId, actor, operatorUserId, ref) => { const r = api.createChannelOrder({ merchantId: A, memberId, ...(operatorUserId ? { operatorUserId } : {}), items: [{ productId: 'p-a1', qty: 1 }], actor }); if (!r.ok) return r; return api.payOrder(r.data.order.id, { paymentRef: ref, actor: actor === memberId ? memberId : actor }); };
const bobPaidA = mkPaid('u-bob', 'u-bob', null, 'SEC-RF-B1');
const bobPaidB = mkPaid('u-bob', 'u-bob', null, 'SEC-RF-B2');
const carolPaid = mkPaid('u-carol', 'u-op1', 'u-op1', 'SEC-RF-C1');
check('前置：Bob 两笔已支付单、Carol（操作员 u-op1）一笔已支付单', bobPaidA.ok && bobPaidB.ok && carolPaid.ok, JSON.stringify([bobPaidA.error, bobPaidB.error, carolPaid.error]));
check('退款权限：其他成员 u-alice 对 Bob 订单全额退款 / 管理员 B 对 A 订单退款 / 平台 P 退款 → 全部 CHANNEL_FORBIDDEN', expectForbidden(api.refundOrder(bobPaidA.data.order.id, { refundId: 'RF-X-1', type: 'full', reason: '越权', actor: 'u-alice' })) && expectForbidden(api.refundOrder(bobPaidA.data.order.id, { refundId: 'RF-X-2', type: 'full', reason: '越权', actor: B })) && expectForbidden(api.refundOrder(bobPaidA.data.order.id, { refundId: 'RF-X-3', type: 'full', reason: '越权', actor: P })));
check('退款最小权限：成员 Bob 对本人订单发起部分退款 → CHANNEL_FORBIDDEN（部分退款仅商家管理员）', expectForbidden(api.refundOrder(bobPaidA.data.order.id, { refundId: 'RF-B-PART', type: 'partial', lines: [{ lineId: 'L1', qty: 1 }], reason: '本人部分', actor: 'u-bob' })) && api.getChannelStateSnapshot().data.orders.find((o) => o.id === bobPaidA.data.order.id).status === 'paid');
const selfFull = api.refundOrder(bobPaidA.data.order.id, { refundId: 'RF-B-FULL', type: 'full', reason: '成员侧本人全额退款', actor: 'u-bob' });
check('成员 Bob 对本人订单全额退款 → 成功 refunded，并生成返点冲正（负向 -49 分）', selfFull.ok && selfFull.data.orderStatus === 'refunded' && selfFull.data.reversals.length === 1 && selfFull.data.reversals[0].amountCents === -49, JSON.stringify(selfFull.error || {}));
check('操作员 u-op3（仅 referral 无 purchase/非归属）对 Bob 订单全额退款 → CHANNEL_FORBIDDEN；Bob 对 Carol 订单退款 → CHANNEL_FORBIDDEN', expectForbidden(api.refundOrder(bobPaidB.data.order.id, { refundId: 'RF-OP3-B', type: 'full', reason: '越权', actor: 'u-op3' })) && expectForbidden(api.refundOrder(carolPaid.data.order.id, { refundId: 'RF-BOB-C', type: 'full', reason: '越权', actor: 'u-bob' })));
const opFull = api.refundOrder(carolPaid.data.order.id, { refundId: 'RF-OP1-C', type: 'full', reason: '企业采购操作员本人企业全额', actor: 'u-op1' });
check('Carol 的已授权采购操作员 u-op1 对 Carol 订单全额退款 → 成功 refunded（保留成员中心全额退款合法路径）', opFull.ok && opFull.data.orderStatus === 'refunded');
const adminPartial = api.refundOrder(bobPaidB.data.order.id, { refundId: 'RF-ADMIN-PART', type: 'partial', lines: [{ lineId: 'L1', grossCents: 500 }], reason: '管理员部分退款', actor: A });
check('商家管理员 A 对 Bob 另一笔订单部分退款 → 成功 partially-refunded（管理员全/部分退款契约保留）', adminPartial.ok && adminPartial.data.orderStatus === 'partially-refunded');

section('P1.4 成员 / 操作员自身合法操作保留：createChannelOrder / payOrder / cancelOrder / requestReferralChange / getMemberDashboard');
reset();
const ownPend = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-bob' });
const ownCancel = ownPend.ok ? api.cancelOrder(ownPend.data.order.id, { actor: 'u-bob', reason: '本人取消未支付单' }) : ownPend;
const ownPend2 = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-bob' });
const ownPay = ownPend2.ok ? api.payOrder(ownPend2.data.order.id, { paymentRef: 'SEC-OWN-PAY', actor: 'u-bob' }) : ownPend2;
const ownMd = api.getMemberDashboard(A, 'u-bob');
const ownReq = api.requestReferralChange({ merchantId: A, memberId: 'u-bob', requestedReferrerMemberId: 'u-carol', reason: '成员本人申请变更', actor: 'u-bob' });
check('成员 Bob 创建自己订单/取消未支付单/再下单支付/查看自身 dashboard/提交推荐变更申请（合法非环）→ 全部保留可用', ownPend.ok && ownCancel.ok && ownCancel.data.order.status === 'cancelled' && ownPay.ok && ownPay.data.order.status === 'paid' && ownMd.ok && ownReq.ok && ownReq.data.request.status === 'pending');
const carolOpOrder = api.createChannelOrder({ merchantId: A, memberId: 'u-carol', operatorUserId: 'u-op1', items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-op1' });
check('企业授权采购操作员 u-op1 为 Carol 创建订单 → 成功（合法操作员路径保留）', carolOpOrder.ok);
check('操作员 u-op3（仅 referral）为 Carol 采购 → CHANNEL_OPERATOR_FORBIDDEN（既有最小权限保持）', api.createChannelOrder({ merchantId: A, memberId: 'u-carol', operatorUserId: 'u-op3', items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-op3' }).error.code === 'CHANNEL_OPERATOR_FORBIDDEN');
check('成员调用 getMerchantDashboard 只读查询仍可用（既有 MVP 读契约不变）', api.getMerchantDashboard(A, 'u-alice').ok && api.getMerchantDashboard(B, 'u-alice').ok && api.getMerchantDashboard(A, B).error.code === 'CHANNEL_FORBIDDEN');
const bobTarget = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-bob' });
check('成员订单归属最小权限：u-alice 代 Bob 创建采购单 → CHANNEL_FORBIDDEN；u-alice / u-op1 代付或代取消 Bob 待支付单 → CHANNEL_FORBIDDEN 且订单仍 pending-payment', expectForbidden(api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-alice' })) && expectForbidden(api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-op1' })) && expectForbidden(api.payOrder(bobTarget.data.order.id, { paymentRef: 'HACK-ALICE-PAY', actor: 'u-alice' })) && expectForbidden(api.cancelOrder(bobTarget.data.order.id, { actor: 'u-alice', reason: '越权取消' })) && expectForbidden(api.payOrder(bobTarget.data.order.id, { paymentRef: 'HACK-OP1-PAY', actor: 'u-op1' })) && api.getChannelStateSnapshot().data.orders.find((o) => o.id === bobTarget.data.order.id).status === 'pending-payment');
check('缺省 actor 创建/支付/取消订单均 CHANNEL_FORBIDDEN（不能靠省略身份绕过）；管理员 A 可代付本商家订单（既有管理契约保留）', expectForbidden(api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }] })) && expectForbidden(api.payOrder(bobTarget.data.order.id, { paymentRef: 'NO-ACTOR' })) && expectForbidden(api.cancelOrder(bobTarget.data.order.id, { reason: '无身份' })) && api.payOrder(bobTarget.data.order.id, { paymentRef: 'ADMIN-PAY-OWN', actor: A }).ok);

/* ============================================================ P2：推荐图防环 ============================================================ */
section('P2.1 直接自荐（REFERRAL_SELF）与二环互推（REFERRAL_CYCLE）');
reset();
let bSelf = api.bindReferral(A, 'u-bob', 'u-bob', { actor: A, reason: '自荐控制组' });
check('控制组：直接绑定 u-bob 推荐自己 → REFERRAL_SELF', !bSelf.ok && bSelf.error.code === 'REFERRAL_SELF');
let permBob = api.updateMemberPermissions(A, 'u-bob', { referralPermission: true, actor: A });
const beforeCycle = snapshot();
const refCountBefore = api.getChannelStateSnapshot().data.referrals.length;
let bMutual = api.bindReferral(A, 'u-alice', 'u-bob', { actor: A, reason: '二环互推探针' });
check('启用 Bob 推荐权限后 bindReferral 让 Bob 推荐 Alice（原 Alice→Bob active）→ REFERRAL_CYCLE；不落库、无新关系/无新审计', permBob.ok && !bMutual.ok && bMutual.error.code === 'REFERRAL_CYCLE' && snapshot() === beforeCycle && api.getChannelStateSnapshot().data.referrals.length === refCountBefore);
let rbMutual = api.rebindReferral(A, 'u-alice', 'u-bob', { actor: A, reason: '二环改绑探针' });
check('rebindReferral 让 Bob 改绑为 Alice 的推荐人（方向相反）→ REFERRAL_CYCLE，原 Bob→Alice 关系仍 active', !rbMutual.ok && rbMutual.error.code === 'REFERRAL_CYCLE' && api.getChannelStateSnapshot().data.referrals.find((r) => r.id === 'ref-a-alice-bob').status === 'active');
let reqMutual = api.requestReferralChange({ merchantId: A, memberId: 'u-alice', requestedReferrerMemberId: 'u-bob', reason: '申请互推', actor: 'u-alice' });
check('成员 Alice 提交“改由 Bob 推荐”申请 → 提交时即被 REFERRAL_CYCLE 拦截，不生成 pending 申请', !reqMutual.ok && reqMutual.error.code === 'REFERRAL_CYCLE' && api.getMerchantDashboard(A, A).data.referralRequests.length === 0);

section('P2.2 三环（间接互推）与审核通过前复验（审批时成环仍拒绝且申请保持 pending）');
reset();
api.updateMemberPermissions(A, 'u-bob', { referralPermission: true, actor: A });
let chain1 = api.bindReferral(A, 'u-alice', 'u-carol', { actor: A, reason: '构造链：Alice→Carol' });
let chain12 = chain1.ok ? api.bindReferral(A, 'u-bob', 'u-alice', { actor: A, reason: '幂等：Bob→Alice 已有' }) : chain1;
let chain3 = api.bindReferral(A, 'u-carol', 'u-bob', { actor: A, reason: '三环探针' });
check('三环：先建立有效链 Bob→Alice（种子）与 Alice→Carol（合法直绑），再让 Carol→Bob → REFERRAL_CYCLE；Carol 仍无推荐人', chain1.ok && chain12.ok && !chain3.ok && chain3.error.code === 'REFERRAL_CYCLE' && api.getChannelStateSnapshot().data.referrals.filter((r) => r.referredMemberId === 'u-carol' && r.status === 'active').length === 0);
reset();
const reqCarol = api.requestReferralChange({ merchantId: A, memberId: 'u-alice', requestedReferrerMemberId: 'u-carol', reason: '合法申请：Alice 改由 Carol 推荐', actor: 'u-alice' });
const reqId = reqCarol.ok ? reqCarol.data.request.id : '';
const manualBind = api.bindReferral(A, 'u-carol', 'u-alice', { actor: A, reason: '审批前商家手动把 Carol 绑定到 Alice' });
const reqCarolPendingBefore = JSON.stringify(api.getMerchantDashboard(A, A).data.referralRequests.find((r) => r.id === reqId));
const approveCycle = reqId ? api.reviewReferralRequest(A, reqId, { approve: true, actor: A, reason: '审批时成环探针' }) : reqCarol;
check('审批前图已变化：Alice 待审申请(改由 Carol 推荐) + 商家先手动绑定 Carol 被 Alice 推荐 → review approve 以最新图 DFS 返回 REFERRAL_CYCLE，不半改绑', reqCarol.ok && manualBind.ok && !approveCycle.ok && approveCycle.error.code === 'REFERRAL_CYCLE' && api.getChannelStateSnapshot().data.referrals.filter((r) => r.referredMemberId === 'u-alice' && r.status === 'active').length === 0);
check('审批被环检测拦截后：rrq 申请保持 pending 原样（未被误标 approved/rejected），无 referralChange.approve 审计，Bob→Alice 原关系仍 active', JSON.stringify(api.getMerchantDashboard(A, A).data.referralRequests.find((r) => r.id === reqId)) === reqCarolPendingBefore && !api.getMerchantDashboard(A, A).data.audit.some((x) => x.action === 'referralChange.approve') && api.getChannelStateSnapshot().data.referrals.find((r) => r.id === 'ref-a-alice-bob').status === 'active');
reset();
const reqBobCarol = api.requestReferralChange({ merchantId: A, memberId: 'u-bob', requestedReferrerMemberId: 'u-carol', reason: '既有合法改绑：Bob 改由 Carol 推荐', actor: 'u-bob' });
const apprBobCarol = reqBobCarol.ok ? api.reviewReferralRequest(A, reqBobCarol.data.request.id, { approve: true, actor: A, reason: '同意改绑 Carol' }) : reqBobCarol;
check('既有合法改绑仍可用：Bob 申请改由 Carol 推荐（无环）→ 管理员通过 approved，active Carol→Bob，旧 Alice→Bob terminated', apprBobCarol.ok && apprBobCarol.data.approved === true && apprBobCarol.data.referral.referrerMemberId === 'u-carol' && apprBobCarol.data.referral.referredMemberId === 'u-bob' && apprBobCarol.data.terminated.length === 1 && api.getChannelStateSnapshot().data.referrals.find((r) => r.id === 'ref-a-alice-bob').status === 'terminated');
reset();
const revOld = api.terminateReferral(A, 'ref-a-alice-bob', { actor: A, reason: '先解除历史关系' });
api.updateMemberPermissions(A, 'u-bob', { referralPermission: true, actor: A });
const bindTerminated = api.bindReferral(A, 'u-alice', 'u-bob', { actor: A, reason: '终止关系不计入成环：合法新绑定' });
check('仅 active 关系参与成环：先终止旧 Bob→Alice，再合法绑定 Bob 推荐 Alice（Alice 无其他推荐人）→ 成功（终止关系不阻断合法新关系）', revOld.ok && bindTerminated.ok && bindTerminated.data.referral.referrerMemberId === 'u-bob' && bindTerminated.data.referral.referredMemberId === 'u-alice');

/* ============================================================ P7：注册会话（sessionStorage）与企业认证 ============================================================ */
section('P7.1 注册未勾选记住我（sessionStorage）后立即认证可用；记住我/不记住我都会话均可用');
reset(); await mock.bootstrap();
const phone = '13800138022';
const sms = await mock.sendSmsCode({ phone, scene: 'register' });
const reg = sms.ok ? await mock.register({ phone, agreeTerms: true, code: sms.data.devCode }) : sms;
check('前置：新号注册成功且会话 remember=false 写入 sessionStorage（localStorage 无 sxg:session）', reg.ok && reg.data.session && reg.data.session.remember === false && Boolean(sessionStorage.getItem('sxg:session')) && !localStorage.getItem('sxg:session'));
const idViaSession = identity.getIdentity();
check('刚注册（只存在 sessionStorage 会话）读取身份 → ok，user.id=u-13800138022（不再误报请先登录）', idViaSession.ok && idViaSession.data.user.id === 'u-13800138022', JSON.stringify(idViaSession.error));
const baseCert = { enterpriseName: '苏州安全回归测试有限公司', creditCode: '91320500DEMO00022X', licenseNote: '营业执照副本说明（演示）', contactName: '回归测试', contactPhone: phone, invoiceType: '增值税专用发票', taxRate: '13%', region: '江苏省苏州市工业园区' };
const certViaSession = identity.submitEnterpriseCertification(baseCert);
check('未重新登录、未勾记住我状态直接提交企业认证 → 成功，企业档案 certified=true、统一信用代码/联系人持久化', certViaSession.ok && certViaSession.data.certified === true && identity.getIdentity().ok && identity.effectiveEnterpriseProfile('u-13800138022') && identity.effectiveEnterpriseProfile('u-13800138022').creditCode === baseCert.creditCode && identity.effectiveEnterpriseProfile('u-13800138022').enterpriseName === baseCert.enterpriseName, JSON.stringify(certViaSession.error || {}));
check('认证后显式切换企业身份 → enterprise 成功（sessionStorage 会话同样可切换）', identity.switchIdentity('enterprise').ok && identity.getIdentity().data.identity === 'enterprise');
await mock.logout();
const loginShort = await mock.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: false });
const idShort = identity.getIdentity();
check('不记住我登录（remember=false → sessionStorage）后身份模块可用：getIdentity 成功、可读取权限字段，localStorage 无会话、sessionStorage 有会话', loginShort.ok && loginShort.data.session.remember === false && idShort.ok && idShort.data.user.id === 'u-13800138000' && typeof idShort.data.permissions === 'object' && !localStorage.getItem('sxg:session') && Boolean(sessionStorage.getItem('sxg:session')), JSON.stringify(idShort.error || {}));
check('sessionStorage 会话同样可提交企业认证（小林原为个人身份）→ 成功', identity.submitEnterpriseCertification({ ...baseCert, contactPhone: '13800138000' }).ok && identity.effectiveEnterpriseProfile('u-13800138000').creditCode === baseCert.creditCode);
await mock.logout();
const loginRemember = await mock.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: true });
const idRemember = identity.getIdentity();
check('记住我登录（remember=true → localStorage）后身份模块可用：getIdentity 成功、sessionStorage 无会话、localStorage 有会话', loginRemember.ok && loginRemember.data.session.remember === true && idRemember.ok && idRemember.data.user.id === 'u-13800138000' && Boolean(localStorage.getItem('sxg:session')) && !sessionStorage.getItem('sxg:session'), JSON.stringify(idRemember.error || {}));
check('记住我模式下认证/切换/退出仍正常：submit 企业认证 ok → switchIdentity(enterprise) ok → logout 后 getIdentity UNAUTHORIZED', identity.submitEnterpriseCertification({ ...baseCert, contactPhone: '13800138000' }).ok && identity.switchIdentity('enterprise').ok && await mock.logout().then(() => identity.getIdentity().ok === false && identity.getIdentity().error.code === 'UNAUTHORIZED'));
// 过期会话不被身份模块接受（防御性校验，与 mock-api 的 TTL 口径一致）
sessionStorage.setItem('sxg:session', JSON.stringify({ token: 'expired-token', userId: 'u-13800138000', remember: false, issuedAt: Date.now() - 7200000, expiresAt: Date.now() - 60000 }));
check('过期 sessionStorage 会话不被身份模块接受：getIdentity → UNAUTHORIZED', identity.getIdentity().ok === false && identity.getIdentity().error.code === 'UNAUTHORIZED');
sessionStorage.removeItem('sxg:session');

/* ============================================================ P5：清单按钮源码接线（真实浏览器见 tools/templates-apply-regression.mjs） ============================================================ */
section('P5. 清单「加入购物车」前端接线静态回归（真实浏览器点击用例在独立脚本内）');
const templatesSrc = fs.readFileSync(path.join(ROOT, 'src/js/pages/templates.js'), 'utf8');
check('P5 源码：showApplyReport 对 rows 做 Array.isArray 防御，不再对 undefined 调用 .filter', /const showApplyReport = \(rows[^)]*\) => \{\s*if \(!Array\.isArray\(rows\)\) return;/.test(templatesSrc));
const applyBlock = templatesSrc.slice(templatesSrc.indexOf("if (apply) {"), templatesSrc.indexOf("if (toPlan) {"));
check('P5 源码：apply 分支按 template-api 的 {added,failed,summary} 传 failed（带 message 的行）给 showApplyReport，成功 toast 用 added 数量后 load() 刷新', applyBlock.includes('Array.isArray(result.data.failed)') && applyBlock.includes('showApplyReport(Array.isArray(result.data.failed)') && applyBlock.includes("toast.success('已加入购物车 '") && applyBlock.includes('return load();'));

console.log('\n===== channel-security-regression 汇总 =====');
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
if (fail) { console.log('失败清单：'); failures.forEach((f) => console.log(' - ' + f.name + (f.detail ? ' → ' + f.detail : ''))); process.exit(1); }
