/**
 * 需求履约闭环（R5）· 交付 → 验收 / 异议 → 平台裁定 / SLA 扫描
 * ------------------------------------------------------------------
 * agreed ─(bounty-product-api)─> pending-cert ─> listed
 * listed：生成 demand.fulfillment={status:'pending-delivery', listedAt, dueAt=+7天, events:[]}
 * pending-delivery ──供方 shipDemand──> delivered ──买方 confirmDemandAcceptance──> completed（finalizeDeal 转正）
 * delivered ──买方 raiseDemandDispute──> disputed ──平台 resolveDemandDispute──> buyer-win(refunded/台账作废) | supplier-win(completed)
 * pending-delivery 且超过 dueAt：SLA 记供方延迟违约；买方 cancelOverdueDemand 无责取消/台账作废/启航返还
 * delivered 超过 autoAcceptDays 买方未验收：runDemandSlaScan 自动验收通过（保护供方）
 * 全部本地演示：不真实退款/扣款/授信；通知写 notifications-api（买方 userId / 供方 userId / role:platform）。
 */
import {
  CLAIM_STATUS,
  DEMAND_FULFILLMENT_POLICY,
  DEMAND_STATUS,
  DEMAND_STATUS_LABEL,
  FULFILLMENT_STATUS,
  FULFILLMENT_STATUS_LABEL,
  isReviewer,
} from '../core/demand-bounty.js';
import { currentUser, nowTs, readDemands, viewOf, writeDemands } from './bounty-store.js';
import { pushNotification, ROLE_PLATFORM_TARGET } from './notifications-api.js';
import { finalizeDeal, getDemandDisputeQueue as getGovDemandDisputeQueue, getDemandIncidents as getGovDemandIncidents, getLedger, recordDemandIncident, voidDemandDeal } from './governance-api.js';

const ok = (data) => ({ ok: true, data, error: null });
const fail = (code, message, extra) => ({ ok: false, data: null, error: { code, message, ...(extra || {}) } });
const DAY_MS = 86400000;
const str = (v) => String(v === undefined || v === null ? '' : v).trim();
const intOf = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.trunc(n) : 0; };
const atOf = (options = {}) => {
  const raw = options.atMs !== undefined ? options.atMs : options.now;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : nowTs();
};
const dueMs = () => Math.max(1, Number(DEMAND_FULFILLMENT_POLICY.deliveryDueDays) || 7) * DAY_MS;
const autoMs = () => Math.max(1, Number(DEMAND_FULFILLMENT_POLICY.autoAcceptDays) || 7) * DAY_MS;

function readDemand(demandId) { return readDemands().find((item) => item && item.id === String(demandId || '')) || null; }
function saveDemand(next) {
  const list = readDemands();
  const index = list.findIndex((item) => item && item.id === next.id);
  if (index < 0) return false;
  const copy = list.slice(); copy[index] = next; writeDemands(copy); return true;
}
function winningClaimOf(demand) {
  const claims = Array.isArray(demand && demand.claims) ? demand.claims : [];
  return claims.find((c) => c && c.status === CLAIM_STATUS.won) || null;
}
function supplierIdOf(demand) {
  const claim = winningClaimOf(demand);
  if (claim) return str(claim.supplierId || claim.by || '');
  const accepted = demand && demand.acceptedProposalId ? null : null;
  return str(accepted || '');
}
function buyerIdOf(demand) { return str(demand && demand.requesterId || ''); }

/** 平台/治理角色：显式 platform 角色，或演示生产经理（role=factory）以 actor='platform' 代行平台审核 */
function isPlatformActor(user, demand, options = {}) {
  if (!user) return false;
  if (user.accountType === 'platform' || user.role === 'platform' || user.platformAdmin === true || user.governanceAdmin === true) return true;
  const act = str(options.actor).toLowerCase();
  const platformHint = ['platform', 'platform-admin', 'platform_admin', 'governance', 'governance-admin', 'governance_admin', '平台', '治理平台'].indexOf(act) >= 0;
  if (platformHint && isReviewer(user)) return true;
  if (isReviewer(user)) {
    const won = winningClaimOf(demand);
    const supplierId = won ? str(won.supplierId || won.by || '') : '';
    if (str(user.id) !== buyerIdOf(demand) && str(user.id) !== supplierId) return true;
  }
  return false;
}
function notifyOne(to, payload, now) {
  const target = str(to);
  if (!target) return null;
  const rec = pushNotification(target, payload, { now });
  return rec ? { id: rec.id, to: rec.to, type: rec.type, title: rec.title, body: rec.body, orderId: rec.orderId, createdAt: rec.createdAt } : null;
}
function notifyParties(demand, specs, now) {
  const out = [];
  const buyer = buyerIdOf(demand); const supplier = supplierIdOf(demand);
  if (specs.buyer) { const n = notifyOne(buyer, { ...specs.buyer, orderId: demand.id }, now); if (n) out.push(n); }
  if (specs.supplier) { const n = notifyOne(supplier, { ...specs.supplier, orderId: demand.id }, now); if (n) out.push(n); }
  if (specs.platform) { const n = notifyOne(ROLE_PLATFORM_TARGET, { ...specs.platform, orderId: demand.id }, now); if (n) out.push(n); }
  return out;
}

function freshFulfillment(now, actor = '') {
  return {
    status: FULFILLMENT_STATUS.pendingDelivery,
    listedAt: now,
    dueAt: now + dueMs(),
    deliveredAt: null,
    acceptedAt: null,
    autoAcceptAt: null,
    carrier: '',
    trackingNo: '',
    deliveryNote: '',
    events: [{ at: now, type: 'listed', actor: 'system', actorId: str(actor), message: '商品合规审核通过并上架，进入交付期：请在 ' + (Number(DEMAND_FULFILLMENT_POLICY.deliveryDueDays) || 7) + ' 天内交付' }],
    dispute: null,
    overdueRecorded: false,
    overdueRecordedAt: null,
    autoAcceptRecorded: false,
    autoAccepted: false,
  };
}

/** 规范化履约对象；旧 listed/agreed 等缺 fulfillment 时按旧口径安全补齐（listed 默认 pending-delivery，dueAt=旧 updatedAt+7天） */
function shapeFulfillment(demand, now) {
  let changed = false;
  let f = demand && demand.fulfillment && typeof demand.fulfillment === 'object' ? demand.fulfillment : null;
  if (!f) {
    if (!demand || [DEMAND_STATUS.listed, DEMAND_STATUS.completed, DEMAND_STATUS.disputed].indexOf(demand.status) < 0) return { fulfillment: null, changed: false };
    const listedAt = intOf(demand.listedAt) || intOf(demand.updatedAt) || intOf(demand.createdAt) || now;
    f = {
      status: demand.status === DEMAND_STATUS.completed ? FULFILLMENT_STATUS.completed : (demand.status === DEMAND_STATUS.disputed ? FULFILLMENT_STATUS.disputed : FULFILLMENT_STATUS.pendingDelivery),
      listedAt, dueAt: listedAt + dueMs(), deliveredAt: null, acceptedAt: demand.status === DEMAND_STATUS.completed ? (intOf(demand.acceptedAt) || now) : null, autoAcceptAt: null,
      carrier: '', trackingNo: '', deliveryNote: '', events: [{ at: now, type: 'legacy-migrated', actor: 'system', message: '旧记录缺少履约字段：按默认待交付生成履约记录' }],
      dispute: demand.status === DEMAND_STATUS.disputed ? { status: 'open', reason: '旧记录争议（待平台复核）', raisedBy: demand.requesterId || '', raisedAt: now, respondentId: supplierIdOf(demand), decision: null, note: '', resolvedAt: null, actor: '' } : null,
      overdueRecorded: false, overdueRecordedAt: null, autoAcceptRecorded: false, autoAccepted: false, legacyMigrated: true,
    };
    changed = true;
  } else {
    f = { ...f, events: Array.isArray(f.events) ? f.events.slice() : [], dispute: f.dispute && typeof f.dispute === 'object' ? { ...f.dispute } : null };
    if (['pending-delivery', 'delivered', 'completed', 'disputed', 'refunded', 'canceled-overdue'].indexOf(String(f.status || '')) < 0) { f.status = FULFILLMENT_STATUS.pendingDelivery; changed = true; }
    if (!(intOf(f.listedAt) > 0)) { f.listedAt = intOf(demand.updatedAt) || intOf(demand.createdAt) || now; changed = true; }
    if (!(intOf(f.dueAt) > 0)) { f.dueAt = intOf(f.listedAt) + dueMs(); changed = true; }
    if (f.deliveredAt === undefined) { f.deliveredAt = null; changed = true; }
    if (f.acceptedAt === undefined) { f.acceptedAt = null; changed = true; }
    if (f.autoAcceptAt === undefined) { f.autoAcceptAt = f.status === 'delivered' && f.deliveredAt ? intOf(f.deliveredAt) + autoMs() : null; changed = true; }
    if (f.carrier === undefined) f.carrier = '';
    if (f.trackingNo === undefined) f.trackingNo = '';
    if (f.deliveryNote === undefined) f.deliveryNote = '';
    if (f.overdueRecorded === undefined) f.overdueRecorded = false;
    if (f.autoAccepted === undefined) f.autoAccepted = false;
  }
  return { fulfillment: f, changed };
}

function progressStepsOf(demand, f) {
  const status = f ? f.status : '';
  const doneOrCurrent = (list) => status ? list.indexOf(status) >= 0 : false;
  const steps = [
    { key: 'agreed', label: '已达成', done: true, active: false },
    { key: 'pending-listing', label: '待上架/待上传证明', done: Boolean(f) || demand.status === DEMAND_STATUS.pendingCert || demand.status === DEMAND_STATUS.listed, active: !f && (demand.status === DEMAND_STATUS.agreed || demand.status === DEMAND_STATUS.pendingCert) },
    { key: 'listed', label: '已上架待交付', done: doneOrCurrent(['pending-delivery', 'delivered', 'completed', 'disputed', 'refunded', 'canceled-overdue']), active: status === 'pending-delivery' },
    { key: 'delivered', label: '已交付待验收', done: doneOrCurrent(['delivered', 'completed', 'disputed', 'refunded']), active: status === 'delivered' },
    { key: 'completed', label: status === 'disputed' ? '争议中' : (status === 'refunded' ? '争议退款' : (status === 'canceled-overdue' ? '超时取消' : '已完成/验收通过')), done: doneOrCurrent(['completed', 'refunded', 'canceled-overdue']), active: status === 'completed' || status === 'disputed' || status === 'refunded' || status === 'canceled-overdue' },
  ];
  return steps;
}
function stageOf(demand, f) {
  if (f) return f.status;
  if (demand.status === DEMAND_STATUS.agreed) return 'pending-listing';
  if (demand.status === DEMAND_STATUS.pendingCert) return 'pending-cert';
  return demand.status || '';
}
function stageLabelOf(demand, f) {
  if (f) return FULFILLMENT_STATUS_LABEL[f.status] || f.status;
  if (demand.status === DEMAND_STATUS.agreed) return '已达成 · 待供方生成商品/上传合规证明';
  if (demand.status === DEMAND_STATUS.pendingCert) return '待平台合规审核上架';
  return DEMAND_STATUS_LABEL[demand.status] || demand.status;
}

/** 创建交付件并通知双方（供 bounty-product-api 在审核通过 listed 后调用） */
export function onDemandListed(demandId, options = {}) {
  const demand = readDemand(demandId);
  if (!demand) return fail('DEMAND_NOT_FOUND', '需求不存在或已被删除');
  const now = atOf(options);
  // 若已存在 fulfillment 则幂等返回，不重复通知/刷新 dueAt
  if (demand.fulfillment && demand.fulfillment.status) {
    return ok({ demand: viewOf(demand, now), fulfillment: demand.fulfillment, already: true, notifications: [] });
  }
  const f = freshFulfillment(now, options.actor || '');
  const next = {
    ...demand, status: DEMAND_STATUS.listed, fulfillment: f, updatedAt: now,
    timeline: (demand.timeline || []).concat([{ at: now, by: str(options.actor) || 'system', action: 'fulfillment-created', note: '商品已上架，履约进入待交付（默认 ' + (Number(DEMAND_FULFILLMENT_POLICY.deliveryDueDays) || 7) + ' 天内交付）' }]),
  };
  saveDemand(next);
  const dueText = new Date(f.dueAt).toLocaleString('zh-CN');
  const notes = notifyParties(next, {
    buyer: { type: 'demand-listed', title: '供方商品已上架，进入交付期', body: '需求「' + next.title + '」对应商品已通过合规审核并上架，供方须在 ' + dueText + ' 前交付；逾期你可无责取消（演示）。' },
    supplier: { type: 'demand-listed-supplier', title: '商品审核通过已上架，请按时交付', body: '需求「' + next.title + '」商品已上架，请在 ' + dueText + ' 前填写承运商/单号标记交付；买方验收通过后服务费/成交额才转正（演示）。' },
    platform: { type: 'demand-listed-platform', title: '需求已上架进入交付 SLA', body: '需求「' + next.title + '」已上架，交付截止 ' + dueText + '；后续争议/SLA 记录在治理交付队列（演示）。' },
  }, now);
  return ok({ demand: viewOf(next, now), fulfillment: f, already: false, notifications: notes });
}

/** 读取履约状态与可执行动作（旧 listed 记录懒迁移为 pending-delivery） */
export function getDemandFulfillment(demandId, options = {}) {
  const demand = readDemand(demandId);
  if (!demand) return fail('DEMAND_NOT_FOUND', '需求不存在或已被删除');
  const now = atOf(options);
  const shaped = shapeFulfillment(demand, now);
  let next = demand;
  if (shaped.fulfillment && shaped.changed) { next = { ...demand, fulfillment: shaped.fulfillment }; saveDemand(next); }
  const f = shaped.fulfillment;
  const user = currentUser();
  const buyerId = buyerIdOf(next); const supplierId = supplierIdOf(next);
  const isBuyer = Boolean(user && str(user.id) === buyerId);
  const isSupplier = Boolean(user && supplierId && str(user.id) === supplierId);
  const isPlatform = isPlatformActor(user, next, options);
  const overdue = Boolean(f && f.status === 'pending-delivery' && intOf(f.dueAt) > 0 && now > intOf(f.dueAt));
  const canShip = Boolean(isSupplier && next.status === DEMAND_STATUS.listed && f && f.status === 'pending-delivery');
  const canAccept = Boolean(isBuyer && next.status === DEMAND_STATUS.listed && f && f.status === 'delivered');
  const canDispute = canAccept;
  const canCancelOverdue = Boolean(isBuyer && next.status === DEMAND_STATUS.listed && f && f.status === 'pending-delivery' && overdue);
  const canResolveDispute = Boolean(isPlatform && next.status === DEMAND_STATUS.disputed && f && f.dispute && f.dispute.status === 'open');
  const stage = stageOf(next, f);
  return ok({
    demandId: next.id, title: next.title || '', demandStatus: next.status, productId: next.productId || null,
    fulfillment: f, stage, stageLabel: stageLabelOf(next, f), stageLabelEn: stage,
    progressSteps: progressStepsOf(next, f), overdue,
    buyerId, supplierId, isBuyer, isSupplier, isPlatform,
    canShip, canAccept, canDispute, canCancelOverdue, canResolveDispute,
    actions: { ship: canShip, accept: canAccept, dispute: canDispute, cancelOverdue: canCancelOverdue, resolveDispute: canResolveDispute },
    acceptedProposal: { id: next.agreedProposalId || '', priceCents: acceptedPriceOf(next), qty: acceptedQtyOf(next) },
    now,
  });
}
function acceptedPriceOf(demand) {
  const id = str(demand && demand.agreedProposalId);
  for (const c of (Array.isArray(demand && demand.claims) ? demand.claims : [])) for (const p of (Array.isArray(c.proposals) ? c.proposals : [])) if (p && p.id === id) return intOf(p.priceCents);
  return 0;
}
function acceptedQtyOf(demand) {
  const id = str(demand && demand.agreedProposalId);
  for (const c of (Array.isArray(demand && demand.claims) ? demand.claims : [])) for (const p of (Array.isArray(c.proposals) ? c.proposals : [])) if (p && p.id === id) return intOf(p.qty);
  return Math.max(0, intOf(demand && demand.targetQty));
}

/** 记录供方超时未交付（幂等）：标记 fulfillment.overdueRecorded + incident/信用扣分；不发送通知由调用方按场景发 */
function markOverdue(demand, now) {
  const shaped = shapeFulfillment(demand, now);
  const f = shaped.fulfillment;
  if (!f || f.overdueRecorded) return { demand: shaped.changed ? { ...demand, fulfillment: f } : demand, created: false, incident: null, creditPenalty: 0 };
  const supplierId = supplierIdOf(demand); const buyerId = buyerIdOf(demand);
  const penalty = Math.max(0, Number(DEMAND_FULFILLMENT_POLICY.overdueSupplierCreditPenalty) || 10);
  const inc = recordDemandIncident({
    type: 'overdue-delivery', key: 'overdue-delivery|' + demand.id, demandId: demand.id, supplierId, merchantId: supplierId, buyerId,
    creditDelta: -penalty, eventType: 'overdueDelivery',
    note: '供方超过交付期限未交付（订单 ' + demand.id + '），记延迟违约，信用 -' + penalty + '（演示）', atMs: now,
  });
  const fnext = {
    ...f, overdueRecorded: true, overdueRecordedAt: now,
    events: f.events.concat([{ at: now, type: 'overdue', actor: 'system', actorId: 'system', message: '供方超过交付期限（' + new Date(f.dueAt).toLocaleString('zh-CN') + '）未交付：记延迟违约，信用 -' + penalty + '；买方可在超时后无责取消' }]),
  };
  const next = {
    ...demand, fulfillment: fnext, updatedAt: now,
    timeline: (demand.timeline || []).concat([{ at: now, by: 'system', action: 'demand-overdue', note: '供方超期未交付，记延迟违约（信用 -' + penalty + '）；买方可在超时后无责取消' }]),
  };
  return { demand: next, created: true, incident: inc.ok ? inc.data.incident : null, creditPenalty: penalty };
}

/** 供方标记交付：listed + pending-delivery → delivered */
export function shipDemand(demandId, payload = {}) {
  const user = currentUser();
  if (!user) return fail('DEMAND_LOGIN_REQUIRED', '请先登录');
  const demand = readDemand(demandId);
  if (!demand) return fail('DEMAND_NOT_FOUND', '需求不存在或已被删除');
  const now = atOf(payload);
  const supplierId = supplierIdOf(demand);
  if (!supplierId || str(user.id) !== supplierId) return fail('DEMAND_FORBIDDEN', '只有中标供方可以标记交付');
  const shaped = shapeFulfillment(demand, now);
  const f = shaped.fulfillment;
  if (demand.status !== DEMAND_STATUS.listed || !f || f.status !== FULFILLMENT_STATUS.pendingDelivery) {
    return fail('DEMAND_FULFILLMENT_STATE', '当前状态「' + stageLabelOf(demand, f) + '」不可标记交付（仅已上架且待交付的可操作）', { demandStatus: demand.status, fulfillmentStatus: f ? f.status : null });
  }
  const carrier = str(payload.carrier); const trackingNo = str(payload.trackingNo); const note = str(payload.note);
  const carrierMax = Number(DEMAND_FULFILLMENT_POLICY.carrierMax) || 30; const trackMax = Number(DEMAND_FULFILLMENT_POLICY.trackingNoMax) || 60; const noteMax = Number(DEMAND_FULFILLMENT_POLICY.noteMax) || 200;
  if (carrier.length < 2 || carrier.length > carrierMax) return fail('DEMAND_SHIP_INVALID', '请填写承运商（2–' + carrierMax + ' 字）', { field: 'carrier' });
  if (trackingNo.length < 2 || trackingNo.length > trackMax) return fail('DEMAND_SHIP_INVALID', '请填写物流单号（2–' + trackMax + ' 字）', { field: 'trackingNo' });
  if (note.length > noteMax) return fail('DEMAND_SHIP_INVALID', '交付备注不超过 ' + noteMax + ' 字', { field: 'note' });
  // SLA 懒触发：超过 dueAt 才标记交付的，先记逾期延迟（幂等）
  let base = { ...demand };
  let overdueIncident = null;
  if (intOf(f.dueAt) > 0 && now > intOf(f.dueAt) && !f.overdueRecorded) {
    const marked = markOverdue(base, now);
    base = marked.demand; overdueIncident = marked.incident;
  }
  const fcur = shapeFulfillment(base, now).fulfillment;
  const late = Boolean(intOf(fcur.dueAt) > 0 && now > intOf(fcur.dueAt));
  const fnext = {
    ...fcur, status: FULFILLMENT_STATUS.delivered, deliveredAt: now, autoAcceptAt: now + autoMs(), deliveredBy: str(user.id), late,
    carrier, trackingNo, deliveryNote: note,
    events: fcur.events.concat([{ at: now, type: 'shipped', actor: 'supplier', actorId: str(user.id), message: '供方标记已交付：承运商 ' + carrier + ' / 单号 ' + trackingNo + (late ? '（超过约定交付期，已记延迟）' : '') + (note ? '；备注：' + note : ''), meta: { carrier, trackingNo, note, late } }]),
  };
  const next = {
    ...base, fulfillment: fnext, updatedAt: now,
    timeline: (base.timeline || []).concat([{ at: now, by: str(user.id), action: 'demand-shipped', note: '供方已交付（' + carrier + ' / ' + trackingNo + '），待买方验收；' + (Number(DEMAND_FULFILLMENT_POLICY.autoAcceptDays) || 7) + ' 天内未验收将自动通过' }]),
  };
  saveDemand(next);
  const dueText = new Date(fnext.autoAcceptAt).toLocaleString('zh-CN');
  const notifications = notifyParties(next, {
    buyer: { type: 'demand-delivered', title: '供方已交付，请验收', body: '需求「' + next.title + '」已由供方交付（' + carrier + ' / ' + trackingNo + '），请于 ' + dueText + ' 前确认验收或提出异议；逾期未验收将自动验收通过（演示）。' },
    supplier: { type: 'demand-delivered-supplier', title: '已记录交付，等待买方验收', body: '需求「' + next.title + '」已标记交付；买方确认验收后服务费/GMV/成交量/价格历史才最终转正。' },
    platform: { type: 'demand-delivered-platform', title: '需求已交付待验收', body: '需求「' + next.title + '」供方已交付，验收截止 ' + dueText + (late ? '；本次交付超期，已触发延迟违约记录。' : '') },
  }, now);
  return ok({ demand: viewOf(next, now), fulfillment: fnext, late, overdueIncident, notifications, notification: notifications[0] || null });
}

/** 买方确认验收：delivered → completed，finalizeDeal 转正（只允许买方本人且 accepted===true） */
export function confirmDemandAcceptance(demandId, payload = {}) {
  const user = currentUser();
  if (!user) return fail('DEMAND_LOGIN_REQUIRED', '请先登录');
  const demand = readDemand(demandId);
  if (!demand) return fail('DEMAND_NOT_FOUND', '需求不存在或已被删除');
  const now = atOf(payload);
  if (str(user.id) !== buyerIdOf(demand)) return fail('DEMAND_FORBIDDEN', '只有采购方本人可以确认验收');
  if (payload.accepted !== true) return fail('DEMAND_ACCEPTANCE_REQUIRED', '验收需明确 accepted:true；如有异议请使用「提出异议」（raiseDemandDispute）');
  const shaped = shapeFulfillment(demand, now);
  const f = shaped.fulfillment;
  if (demand.status === DEMAND_STATUS.completed && f && f.status === FULFILLMENT_STATUS.completed) {
    return ok({ demand: viewOf(demand, now), fulfillment: f, idempotent: true, alreadyCompleted: true, notifications: [], alreadyFinalized: true });
  }
  if (demand.status !== DEMAND_STATUS.listed || !f || f.status !== FULFILLMENT_STATUS.delivered) {
    return fail('DEMAND_FULFILLMENT_STATE', '当前状态「' + stageLabelOf(demand, f) + '」不可确认验收（仅已交付待验收可操作）', { demandStatus: demand.status, fulfillmentStatus: f ? f.status : null });
  }
  const note = str(payload.note); const noteMax = Number(DEMAND_FULFILLMENT_POLICY.noteMax) || 200;
  if (note.length > noteMax) return fail('DEMAND_ACCEPTANCE_INVALID', '验收备注不超过 ' + noteMax + ' 字', { field: 'note' });
  const fnext = {
    ...f, status: FULFILLMENT_STATUS.completed, acceptedAt: now, autoAccepted: false, acceptanceNote: note,
    events: f.events.concat([{ at: now, type: 'accepted', actor: 'buyer', actorId: str(user.id), message: '买方确认验收通过' + (note ? '：' + note : '') }]),
  };
  let next = {
    ...demand, status: DEMAND_STATUS.completed, fulfillment: fnext, updatedAt: now, acceptedAt: now, completedAt: now,
    timeline: (demand.timeline || []).concat([{ at: now, by: str(user.id), action: 'demand-completed', note: '买方确认验收通过，成交最终生效：服务费/GMV/成交量/价格历史转正（演示）' }]),
  };
  const fin = finalizeDeal(next.id, { demand: next, atMs: now });
  if (!fin.ok) return fail(fin.error.code || 'DEMAND_FINALIZE_FAILED', '验收最终化失败：' + fin.error.message, fin.error);
  saveDemand(next);
  const notes = notifyParties(next, {
    buyer: { type: 'demand-completed-buyer', title: '验收通过，交易完成', body: '需求「' + next.title + '」已确认验收通过；成交/服务费/成交量/价格历史已转正（演示）。' },
    supplier: { type: 'demand-completed-supplier', title: '买方已验收通过，成交转正', body: '需求「' + next.title + '」买方验收通过，服务费/GMV/成交量/价格历史已最终化（演示）。' },
    platform: { type: 'demand-completed-platform', title: '需求履约完成（验收通过）', body: '需求「' + next.title + '」已 completed；台账/价格样本最终生效。' },
  }, now);
  return ok({ demand: viewOf(next, now), fulfillment: fnext, deal: fin.data ? fin.data.deal : null, finalize: fin.data, alreadyFinalized: Boolean(fin.data && fin.data.alreadyFinalized), notifications: notes, idempotent: false });
}

/** 买方在已交付后提出交付异议：listed + delivered → disputed（平台复核队列） */
export function raiseDemandDispute(demandId, payload = {}) {
  const user = currentUser();
  if (!user) return fail('DEMAND_LOGIN_REQUIRED', '请先登录');
  const demand = readDemand(demandId);
  if (!demand) return fail('DEMAND_NOT_FOUND', '需求不存在或已被删除');
  const now = atOf(payload);
  if (str(user.id) !== buyerIdOf(demand)) return fail('DEMAND_FORBIDDEN', '只有采购方本人可以对交付提出异议');
  const shaped = shapeFulfillment(demand, now);
  const f = shaped.fulfillment;
  if (demand.status === DEMAND_STATUS.disputed && f && f.status === FULFILLMENT_STATUS.disputed) {
    return ok({ demand: viewOf(demand, now), fulfillment: f, dispute: f.dispute, idempotent: true, alreadyDisputed: true, notifications: [] });
  }
  if (demand.status !== DEMAND_STATUS.listed || !f || f.status !== FULFILLMENT_STATUS.delivered) {
    return fail('DEMAND_FULFILLMENT_STATE', '当前状态「' + stageLabelOf(demand, f) + '」不可提出交付异议（仅已交付待验收可操作）', { demandStatus: demand.status, fulfillmentStatus: f ? f.status : null });
  }
  const reason = str(payload.reason); const reasonMax = Number(DEMAND_FULFILLMENT_POLICY.disputeReasonMax) || 300;
  if (reason.length < 2 || reason.length > reasonMax) return fail('DEMAND_DISPUTE_REASON_REQUIRED', '请说明异议原因（2–' + reasonMax + ' 字）', { field: 'reason' });
  const supplierId = supplierIdOf(demand);
  const dispute = { status: 'open', reason, raisedBy: str(user.id), raisedAt: now, respondentId: supplierId, decision: null, note: '', resolvedAt: null, actor: '' };
  const fnext = { ...f, status: FULFILLMENT_STATUS.disputed, dispute, events: f.events.concat([{ at: now, type: 'dispute-raised', actor: 'buyer', actorId: str(user.id), message: '买方提出交付异议：' + reason }]) };
  const next = {
    ...demand, status: DEMAND_STATUS.disputed, fulfillment: fnext, updatedAt: now,
    timeline: (demand.timeline || []).concat([{ at: now, by: str(user.id), action: 'demand-disputed', note: '买方提出交付异议：' + reason + '；进入平台复核，成交暂缓最终化' }]),
  };
  saveDemand(next);
  const inc = recordDemandIncident({ type: 'dispute-raised', key: 'dispute-raised|' + demand.id, demandId: demand.id, supplierId, buyerId: buyerIdOf(demand), creditDelta: 0, note: '买方提出交付异议：' + reason, atMs: now });
  const notes = notifyParties(next, {
    buyer: { type: 'demand-disputed-buyer', title: '异议已提交，等待平台复核', body: '需求「' + next.title + '」交付异议已登记（原因：' + reason + '）；平台复核期间成交不最终转正。' },
    supplier: { type: 'demand-disputed-supplier', title: '买方对交付提出异议，请等待平台复核', body: '需求「' + next.title + '」买方提出交付异议：' + reason + '；请配合平台复核，暂勿再操作。' },
    platform: { type: 'demand-dispute-queue', title: '新交付争议待处理', body: '需求「' + next.title + '」买方提出交付异议：' + reason + '；请在治理中心交付争议队列裁定 buyer-win / supplier-win。' },
  }, now);
  return ok({ demand: viewOf(next, now), fulfillment: fnext, dispute, incident: inc.ok ? inc.data.incident : null, notifications: notes, idempotent: false });
}

/** 平台/治理裁定争议：buyer-win → 撤单/台账作废/价格样本无效/供方违约-15/启航返还；supplier-win → completed 最终化 */
export function resolveDemandDispute(demandId, payload = {}) {
  const user = currentUser();
  if (!user) return fail('DEMAND_LOGIN_REQUIRED', '请先登录');
  const demand = readDemand(demandId);
  if (!demand) return fail('DEMAND_NOT_FOUND', '需求不存在或已被删除');
  const now = atOf(payload);
  if (!isPlatformActor(user, demand, payload)) return fail('DEMAND_FORBIDDEN', '仅平台/治理角色可处理交付争议（演示：生产经理可代平台审核，须明确 actor=platform；争议任一方不能自行裁定）');
  const shaped = shapeFulfillment(demand, now);
  const f = shaped.fulfillment;
  const decision = str(payload.decision);
  if (decision !== 'buyer-win' && decision !== 'supplier-win') return fail('DEMAND_DISPUTE_DECISION_INVALID', '裁定只能是 buyer-win 或 supplier-win', { field: 'decision' });
  if (f && f.dispute && f.dispute.status === 'resolved') {
    if (f.dispute.decision === decision) return ok({ demand: viewOf(demand, now), fulfillment: f, dispute: f.dispute, idempotent: true, alreadyResolved: true, notifications: [] });
    return fail('DEMAND_DISPUTE_CLOSED', '该交付争议已裁定为「' + f.dispute.decision + '」，不能重复改判', { decision: f.dispute.decision });
  }
  if (demand.status !== DEMAND_STATUS.disputed || !f || f.status !== FULFILLMENT_STATUS.disputed || !f.dispute || f.dispute.status !== 'open') {
    return fail('DEMAND_FULFILLMENT_STATE', '当前没有待处理的交付争议', { demandStatus: demand.status, fulfillmentStatus: f ? f.status : null });
  }
  const buyerId = buyerIdOf(demand); const supplierId = supplierIdOf(demand) || str(f.dispute.respondentId);
  const note = str(payload.note).slice(0, 300); const actor = str(payload.actor || 'platform');
  if (decision === 'buyer-win') {
    const voidRes = voidDemandDeal(demand.id, { reason: 'dispute-buyer-win', type: 'dispute-buyer-win', atMs: now, supplierId });
    const penalty = Math.max(0, Number(DEMAND_FULFILLMENT_POLICY.buyerWinSupplierCreditPenalty) || 15);
    const inc = recordDemandIncident({
      type: 'dispute-buyer-win', key: 'dispute-buyer-win|' + demand.id, demandId: demand.id, supplierId, merchantId: supplierId, buyerId,
      creditDelta: -penalty, eventType: 'demandDisputeBuyerWin',
      note: '平台裁定交付争议买方胜诉：供方违约，信用 -' + penalty + '；退款/台账/价格样本作废，启航次数返还（演示）', atMs: now,
    });
    const refundDemoCents = intOf(voidRes.ok && voidRes.data && voidRes.data.voidedDealIds && voidRes.data.voidedDealIds.length ? 0 : 0) || (acceptedPriceOf(demand) * acceptedQtyOf(demand));
    const dispute = { ...f.dispute, status: 'resolved', decision: 'buyer-win', note, resolvedAt: now, resolvedBy: str(user.id), actor };
    const fnext = {
      ...f, status: FULFILLMENT_STATUS.refunded, refundedAt: now, refundDemoCents, dispute,
      events: f.events.concat([{ at: now, type: 'dispute-resolved', actor: 'platform', actorId: str(user.id), message: '平台裁定：买方胜诉 —— 全额退款/台账作废（演示 ¥' + (refundDemoCents / 100).toFixed(2) + '）；供方违约记信用 -' + penalty + '，价格样本/协议无效，启航次数返还' + (note ? '；备注：' + note : '') }]),
    };
    const next = {
      ...demand, status: DEMAND_STATUS.canceled, fulfillment: fnext, updatedAt: now, canceledAt: now, refundedAt: now, cancelReason: 'dispute-buyer-win',
      timeline: (demand.timeline || []).concat([{ at: now, by: str(user.id), action: 'dispute-buyer-win', note: '平台裁定交付争议买方胜诉：退款/台账作废（演示），供方信用 -' + penalty + '，启航次数返还' + (note ? '；' + note : '') }]),
    };
    saveDemand(next);
    const notes = notifyParties(next, {
      buyer: { type: 'demand-dispute-buyer-win-buyer', title: '平台裁定：买方胜诉，退款/台账作废（演示）', body: '需求「' + next.title + '」交付争议裁定买方胜诉：全额退款演示记账 ¥' + (refundDemoCents / 100).toFixed(2) + '，服务费/GMV/成交量/价格样本作废（演示，不真实扣款）。' },
      supplier: { type: 'demand-dispute-buyer-win-supplier', title: '平台裁定：供方违约，信用扣分/启航返还（演示）', body: '需求「' + next.title + '」交付争议裁定买方胜诉：供方违约记信用 -' + penalty + '，台账/协议/价格样本作废，该需求启航信用次数已返还。' },
    }, now);
    return ok({ demand: viewOf(next, now), fulfillment: fnext, dispute, decision: 'buyer-win', creditPenalty: penalty, creditTargetId: supplierId, refundDemoCents, incident: inc.ok ? inc.data.incident : null, void: voidRes.ok ? voidRes.data : null, notifications: notes, idempotent: false });
  }
  // supplier-win：视为验收通过并最终化成交
  const dispute = { ...f.dispute, status: 'resolved', decision: 'supplier-win', note, resolvedAt: now, resolvedBy: str(user.id), actor };
  const fnext = {
    ...f, status: FULFILLMENT_STATUS.completed, acceptedAt: now, autoAccepted: false, acceptanceNote: '平台裁定供方胜诉，视为验收通过' + (note ? '：' + note : ''), dispute,
    events: f.events.concat([{ at: now, type: 'dispute-resolved', actor: 'platform', actorId: str(user.id), message: '平台裁定：供方胜诉，视为买方验收通过，成交最终化' + (note ? '；备注：' + note : '') }]),
  };
  const next = {
    ...demand, status: DEMAND_STATUS.completed, fulfillment: fnext, updatedAt: now, acceptedAt: now, completedAt: now,
    timeline: (demand.timeline || []).concat([{ at: now, by: str(user.id), action: 'dispute-supplier-win', note: '平台裁定交付争议供方胜诉：视为验收通过，服务费/GMV/成交量/价格历史转正（演示）' + (note ? '；' + note : '') }]),
  };
  const fin = finalizeDeal(next.id, { demand: next, atMs: now });
  if (!fin.ok) return fail(fin.error.code || 'DEMAND_FINALIZE_FAILED', '争议裁定最终化失败：' + fin.error.message, fin.error);
  saveDemand(next);
  const inc = recordDemandIncident({ type: 'dispute-supplier-win', key: 'dispute-supplier-win|' + demand.id, demandId: demand.id, supplierId, buyerId, creditDelta: 0, note: '平台裁定交付争议供方胜诉，成交完成' + (note ? '：' + note : ''), atMs: now });
  const notes = notifyParties(next, {
    buyer: { type: 'demand-dispute-supplier-win-buyer', title: '平台裁定：供方胜诉，视为验收通过', body: '需求「' + next.title + '」交付争议裁定供方胜诉；视为验收通过，交易完成（演示）。' },
    supplier: { type: 'demand-dispute-supplier-win-supplier', title: '平台裁定：供方胜诉，成交最终化', body: '需求「' + next.title + '」交付争议裁定供方胜诉；服务费/GMV/成交量/价格历史已转正（演示）。' },
  }, now);
  return ok({ demand: viewOf(next, now), fulfillment: fnext, dispute, decision: 'supplier-win', deal: fin.data ? fin.data.deal : null, finalize: fin.data, incident: inc.ok ? inc.data.incident : null, notifications: notes, idempotent: false });
}

/** 买方在供方超时未交付后无责取消：listed+pending-delivery 且 now>dueAt；不扣买方信用，台账/价格作废，启航返还，供方记延迟违约 */
export function cancelOverdueDemand(demandId, payload = {}) {
  const user = currentUser();
  if (!user) return fail('DEMAND_LOGIN_REQUIRED', '请先登录');
  const demand = readDemand(demandId);
  if (!demand) return fail('DEMAND_NOT_FOUND', '需求不存在或已被删除');
  const now = atOf(payload);
  const shaped = shapeFulfillment(demand, now);
  const f0 = shaped.fulfillment;
  if (demand.status === DEMAND_STATUS.canceled && f0 && f0.status === FULFILLMENT_STATUS.canceledOverdue) {
    return ok({ demand: viewOf(demand, now), fulfillment: f0, idempotent: true, alreadyCanceled: true, buyerNoFault: true, notifications: [] });
  }
  const buyerId = buyerIdOf(demand);
  const platformOk = isPlatformActor(user, demand, payload);
  if (str(user.id) !== buyerId && !platformOk) return fail('DEMAND_FORBIDDEN', '仅采购方本人或平台可按「供方超时未交付」取消');
  if (demand.status !== DEMAND_STATUS.listed || !f0 || f0.status !== FULFILLMENT_STATUS.pendingDelivery) {
    return fail('DEMAND_FULFILLMENT_STATE', '当前状态「' + stageLabelOf(demand, f0) + '」不可按超时未交付取消（仅已上架待交付且未交付可操作）', { demandStatus: demand.status, fulfillmentStatus: f0 ? f0.status : null });
  }
  if (!(intOf(f0.dueAt) > 0) || now <= intOf(f0.dueAt)) {
    return fail('DEMAND_NOT_OVERDUE', '尚未超过交付期限（' + new Date(intOf(f0.dueAt) || now).toLocaleString('zh-CN') + '），不能按超时未交付取消；可等待供方交付或与供方协商', { dueAt: intOf(f0.dueAt) || null, now });
  }
  const marked = markOverdue(demand, now);
  const base = marked.demand;
  const fcur = shapeFulfillment(base, now).fulfillment;
  const supplierId = supplierIdOf(demand);
  const voidRes = voidDemandDeal(demand.id, { reason: 'overdue-not-delivered', type: 'overdue-cancel', atMs: now, supplierId });
  const note = str(payload.note).slice(0, 300);
  const fnext = {
    ...fcur, status: FULFILLMENT_STATUS.canceledOverdue, canceledAt: now, canceledBy: str(user.id), cancelReason: '供方超时未交付，买方无责取消',
    events: fcur.events.concat([{ at: now, type: 'canceled-overdue', actor: platformOk && str(user.id) !== buyerId ? 'platform' : 'buyer', actorId: str(user.id), message: '供方超过交付期限未交付：买方无责取消，台账/价格样本作废（演示），启航次数返还；不扣买方信用' + (note ? '；备注：' + note : '') }]),
  };
  const next = {
    ...demand, status: DEMAND_STATUS.canceled, fulfillment: fnext, updatedAt: now, canceledAt: now, cancelReason: 'overdue-not-delivered', cancellationBuyerNoFault: true,
    timeline: (demand.timeline || []).concat([{ at: now, by: str(user.id), action: 'demand-canceled-overdue', note: '供方超时未交付，买方无责取消：台账/价格样本作废，启航次数返还，供方延迟违约记录（演示）' + (note ? '；' + note : '') }]),
  };
  saveDemand(next);
  const notes = notifyParties(next, {
    buyer: { type: 'demand-canceled-overdue-buyer', title: '供方超时未交付，已无责取消', body: '需求「' + next.title + '」供方超过交付期未交付；已按买方无责取消（不扣你的信用），台账/价格样本作废、启航次数返还（演示）。' },
    supplier: { type: 'demand-canceled-overdue-supplier', title: '供方超时未交付：买方无责取消并记延迟违约', body: '需求「' + next.title + '」超过交付期限未交付；买方无责取消，已记延迟违约/信用扣分，台账/价格样本作废，启航次数返还（演示）。' },
    platform: { type: 'demand-overdue-cancel', title: '需求超时未交付取消记录', body: '需求「' + next.title + '」供方超时未交付，买方无责取消；SLA 违约记录已入平台审计（演示）。' },
  }, now);
  return ok({ demand: viewOf(next, now), fulfillment: fnext, incident: marked.incident, creditPenalty: marked.creditPenalty, creditTargetId: supplierId, void: voidRes.ok ? voidRes.data : null, buyerNoFault: true, notifications: notes, idempotent: false });
}

/** SLA 扫描（幂等，now 可注入）：超时未交付记供方延迟违约并通知；已交付超 autoAcceptDays 自动验收完成并转正 */
export function runDemandSlaScan(options = {}) {
  const rawNow = options.now !== undefined ? options.now : options.atMs;
  const now = Number.isFinite(Number(rawNow)) && Number(rawNow) > 0 ? Number(rawNow) : nowTs();
  const list = readDemands();
  const overdue = []; const autoCompleted = []; const processed = [];
  for (const demand of list) {
    if (!demand) continue;
    const shaped = shapeFulfillment(demand, now);
    const f = shaped.fulfillment;
    if (f && shaped.changed) saveDemand({ ...demand, fulfillment: f });
    const current = f && shaped.changed ? { ...demand, fulfillment: f } : demand;
    if (current.status === DEMAND_STATUS.listed && f && f.status === FULFILLMENT_STATUS.pendingDelivery) {
      const dueAt = intOf(f.dueAt);
      if (dueAt > 0 && now > dueAt && !f.overdueRecorded) {
        const marked = markOverdue(current, now);
        if (marked.created) {
          saveDemand(marked.demand);
          const supplierId = supplierIdOf(marked.demand); const buyerId = buyerIdOf(marked.demand);
          const notes = notifyParties(marked.demand, {
            buyer: { type: 'demand-overdue-buyer', title: '供方超时未交付，你可无责取消', body: '需求「' + marked.demand.title + '」供方超过交付期限（' + new Date(dueAt).toLocaleString('zh-CN') + '）未交付；你可继续等待，或在需求详情点击「超时未交付·无责取消」（不扣你信用，演示）。' },
            supplier: { type: 'demand-overdue-supplier', title: '交付超期：已记延迟违约', body: '需求「' + marked.demand.title + '」已超过交付期限未交付；平台已记延迟违约，信用 -' + marked.creditPenalty + '（演示）；请尽快交付或与买方协商。' },
            platform: { type: 'demand-sla-overdue', title: 'SLA：需求供方超时未交付', body: '需求「' + marked.demand.title + '」交付截止 ' + new Date(dueAt).toLocaleString('zh-CN') + ' 已超时未交付；供方 ' + supplierId + ' 记延迟违约（信用 -' + marked.creditPenalty + '），买方 ' + buyerId + ' 可无责取消（演示）。' },
          }, now);
          overdue.push({ demandId: marked.demand.id, title: marked.demand.title || '', supplierId, buyerId, dueAt, now, creditPenalty: marked.creditPenalty, incidentId: marked.incident ? marked.incident.id : '', notifications: notes });
          processed.push({ demandId: marked.demand.id, action: 'overdue-delivery', at: now });
        }
      }
      continue;
    }
    if (current.status === DEMAND_STATUS.listed && f && f.status === FULFILLMENT_STATUS.delivered) {
      const autoAt = intOf(f.autoAcceptAt) > 0 ? intOf(f.autoAcceptAt) : (intOf(f.deliveredAt) + autoMs());
      if (autoAt > 0 && now >= autoAt && !f.autoAccepted) {
        const supplierId = supplierIdOf(current); const buyerId = buyerIdOf(current);
        const fnext = {
          ...f, status: FULFILLMENT_STATUS.completed, acceptedAt: now, autoAcceptAt: autoAt, autoAccepted: true, autoAcceptRecorded: true,
          acceptanceNote: '交付后超过 ' + (Number(DEMAND_FULFILLMENT_POLICY.autoAcceptDays) || 7) + ' 天买方未验收，系统自动验收通过（保护供方）',
          events: f.events.concat([{ at: now, type: 'auto-accepted', actor: 'system', actorId: 'system', message: '交付后超过 ' + (Number(DEMAND_FULFILLMENT_POLICY.autoAcceptDays) || 7) + ' 天买方未验收：系统自动验收通过，成交转正（保护供方）' }]),
        };
        const next = {
          ...current, status: DEMAND_STATUS.completed, fulfillment: fnext, updatedAt: now, acceptedAt: now, completedAt: now, autoAccepted: true,
          timeline: (current.timeline || []).concat([{ at: now, by: 'system', action: 'demand-auto-completed', note: '供方已按时交付、买方超 ' + (Number(DEMAND_FULFILLMENT_POLICY.autoAcceptDays) || 7) + ' 天未验收：系统自动验收通过，服务费/GMV/成交量/价格历史转正（演示）' }]),
        };
        const fin = finalizeDeal(next.id, { demand: next, atMs: now });
        if (!fin.ok) { processed.push({ demandId: next.id, action: 'auto-accept-failed', error: fin.error }); continue; }
        saveDemand(next);
        const inc = recordDemandIncident({ type: 'auto-accepted', key: 'auto-accepted|' + next.id, demandId: next.id, supplierId, merchantId: supplierId, buyerId, creditDelta: 0, note: '交付后超 ' + (Number(DEMAND_FULFILLMENT_POLICY.autoAcceptDays) || 7) + ' 天未验收，系统自动验收通过（保护供方）', atMs: now });
        const notes = notifyParties(next, {
          buyer: { type: 'demand-auto-accepted-buyer', title: '交付超期未验收，系统已自动验收通过', body: '需求「' + next.title + '」供方交付已超过 ' + (Number(DEMAND_FULFILLMENT_POLICY.autoAcceptDays) || 7) + ' 天，你未确认验收；系统已自动验收通过，成交最终生效（演示）。' },
          supplier: { type: 'demand-auto-accepted-supplier', title: '买方超期未验收，系统自动验收通过（保护供方）', body: '需求「' + next.title + '」交付后买方超过 ' + (Number(DEMAND_FULFILLMENT_POLICY.autoAcceptDays) || 7) + ' 天未验收；系统自动验收通过，服务费/GMV/成交量/价格历史已转正（演示）。' },
          platform: { type: 'demand-auto-accepted-platform', title: 'SLA 自动验收完成', body: '需求「' + next.title + '」交付后超期未验收，系统自动验收通过并完成成交最终化（演示）。' },
        }, now);
        autoCompleted.push({ demandId: next.id, title: next.title || '', supplierId, buyerId, deliveredAt: f.deliveredAt, autoAcceptAt: autoAt, now, deal: fin.data ? fin.data.deal : null, alreadyFinalized: Boolean(fin.data && fin.data.alreadyFinalized), incidentId: inc.ok && inc.data.incident ? inc.data.incident.id : '', notifications: notes });
        processed.push({ demandId: next.id, action: 'auto-accepted', at: now });
      }
    }
  }
  return ok({
    now, scanned: list.length,
    overdueCount: overdue.length, autoCompletedCount: autoCompleted.length,
    overdue, autoCompleted, overdueMarked: overdue, autoAccepted: autoCompleted, processed,
  });
}

/** 轻量本地 SLA 定时器（仅页面打开时运行；生产需服务端 cron/队列）。Lead 可在 main/app-shell 注册。 */
export function startDemandSlaWatch(options = {}) {
  const intervalMs = Math.max(50, Number(options.intervalMs) || Number(DEMAND_FULFILLMENT_POLICY.slaIntervalMs) || 60000);
  let stopped = false; let timer = null; let lastResult = null;
  const tick = () => {
    if (stopped) return null;
    try {
      lastResult = runDemandSlaScan({ now: typeof options.now === 'function' ? options.now() : Date.now() });
      if (typeof options.onScan === 'function') options.onScan(lastResult);
    } catch (error) { lastResult = null; }
    return lastResult;
  };
  const onVisible = () => { if (typeof document !== 'undefined' && document.visibilityState === 'visible') tick(); };
  tick();
  timer = setInterval(tick, intervalMs);
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') document.addEventListener('visibilitychange', onVisible);
  return { intervalMs, scanOnce: tick, getLastResult: () => lastResult, stop() { stopped = true; if (timer) clearInterval(timer); timer = null; if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') document.removeEventListener('visibilitychange', onVisible); } };
}

export function getDemandDisputeQueue(filter = {}) { return getGovDemandDisputeQueue(filter); }
export function getDemandIncidents(filter = {}) { return getGovDemandIncidents(filter); }
export const getDemandFulfillmentDisputeQueue = getDemandDisputeQueue;
export const getDemandFulfillmentIncidents = getDemandIncidents;

export const demandFulfillmentApi = {
  getDemandFulfillment, onDemandListed, shipDemand, confirmDemandAcceptance, raiseDemandDispute, resolveDemandDispute, cancelOverdueDemand, runDemandSlaScan, startDemandSlaWatch, getDemandDisputeQueue, getDemandIncidents,
};
export default demandFulfillmentApi;
