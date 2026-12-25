/**
 * 制度 C · 零售订单履约与售后 —— 纯状态机
 * 文件：src/js/core/order-after-sale.js｜零 DOM / 零存储 / 零 IO（Node 可直接 import）
 *
 * 口径（supplier-fairness-aftersales-design-v1.md §三）：
 *   · 仅退款（refund）：仅 paid（待发货）可申请，商家同意后直接退款完成（全额）。
 *   · 退货退款（return-refund）：仅 shipped（配送中）/ done（已完成）且 7 天窗口内可申请，
 *     商家同意 → 买家填写退货物流 → 商家确认收货并退款。
 *   · 任一 active（pending / approved / returning）售后存在时禁止重复申请、禁止发货、禁止确认收货。
 *   · 主状态 refunded 仅由退款完成（同意仅退款 / 确认收货退款）写入；拒绝 / 撤销不改主状态。
 *   · 旧订单缺 fulfillment / afterSales 字段：读取时派生默认值，不强制迁移。
 *   · 所有转移函数不修改入参，返回 { ok:true, order, afterSale, ... } 或 { ok:false, error:{code,message,field?} }。
 */

export const AFTER_SALE_TYPES = {
  refund: '仅退款',
  'return-refund': '退货退款',
};

export const AFTER_SALE_STATUS = {
  pending: '待商家处理',
  approved: '待买家退货',
  returning: '待商家收货',
  refunded: '已退款',
  rejected: '商家已拒绝',
  cancelled: '已撤销',
};

/** 徽标 / 进度用的短标签（与 AFTER_SALE_STATUS 同义，仅展示更紧凑） */
export const AFTER_SALE_PROGRESS = {
  pending: '待商家处理',
  approved: '待寄回',
  returning: '已寄回待商家收货',
  refunded: '已退款',
  rejected: '商家已拒绝',
  cancelled: '已撤销',
};

export const AFTER_SALE_ACTIVE_STATUSES = ['pending', 'approved', 'returning'];
export const AFTER_SALE_WINDOW_DAYS = 7;
export const AFTER_SALE_WINDOW_MS = AFTER_SALE_WINDOW_DAYS * 24 * 60 * 60 * 1000;
/** 激励纠偏 §1.1：同一订单生命周期售后申请总次数上限（含拒绝 / 撤销 / 已退款历史；不删除旧记录） */
export const AFTER_SALE_MAX_APPLIES = 3;
/** 激励纠偏 §1.2：SLA 时长（小时；可被 resolveSlaPolicy / runAfterSaleSlaScan 的 overrides 覆盖） */
export const AFTER_SALE_SLA_HOURS = Object.freeze({
  PENDING_AUTO_APPROVE: 24, // 商家待处理超过 24h → 自动同意
  RETURN_AUTO_CONFIRM: 48, // 买家已寄回、待商家确认收货超过 48h → 自动确认并退款
  SHIPPING_DELAY: 48, // 已支付未发货超过 48h → 记商家延迟 adverse + 通知买家
});
export const AFTER_SALE_SLA = Object.freeze({
  PENDING_AUTO_APPROVE_MS: AFTER_SALE_SLA_HOURS.PENDING_AUTO_APPROVE * 60 * 60 * 1000,
  RETURN_AUTO_CONFIRM_MS: AFTER_SALE_SLA_HOURS.RETURN_AUTO_CONFIRM * 60 * 60 * 1000,
  SHIPPING_DELAY_MS: AFTER_SALE_SLA_HOURS.SHIPPING_DELAY * 60 * 60 * 1000,
});
/** SLA 策略：默认常量 + 可选毫秒覆盖（测试 / 扫描注入 now 或自定义时长） */
export function resolveSlaPolicy(overrides = {}) {
  const o = overrides && typeof overrides === 'object' ? overrides : {};
  const pick = (key) => (Number.isFinite(Number(o[key])) && Number(o[key]) >= 0 ? Number(o[key]) : AFTER_SALE_SLA[key]);
  return {
    PENDING_AUTO_APPROVE_MS: pick('PENDING_AUTO_APPROVE_MS'),
    RETURN_AUTO_CONFIRM_MS: pick('RETURN_AUTO_CONFIRM_MS'),
    SHIPPING_DELAY_MS: pick('SHIPPING_DELAY_MS'),
  };
}

/** 常用售后原因（页面快捷填充；后端校验只要求 2–200 字） */
export const AFTER_SALE_REASONS = [
  '不想要了',
  '拍错了 / 重复下单',
  '地址 / 电话填写有误',
  '商品与描述不符',
  '商品破损 / 少件',
  '物流长时间未更新',
  '其他原因',
];

export const AFTER_SALE_LIMITS = {
  REASON_MIN: 2,
  REASON_MAX: 200,
  NOTE_MIN: 2,
  NOTE_MAX: 200,
  CARRIER_MAX: 30,
  TRACKING_MIN: 3,
  TRACKING_MAX: 40,
  NOTIFICATION_MAX: 200,
  RECENT_REFUNDED_MAX: 20,
};

/** 纯函数错误码（与 constants.js#ERROR_CODES 同名） */
export const AFTER_SALE_ERRORS = {
  ORDER_NOT_FOUND: 'ORDER_NOT_FOUND',
  AFTER_SALE_NOT_FOUND: 'AFTER_SALE_NOT_FOUND',
  AFTER_SALE_TYPE_INVALID: 'AFTER_SALE_TYPE_INVALID',
  AFTER_SALE_NOT_ALLOWED: 'AFTER_SALE_NOT_ALLOWED',
  AFTER_SALE_ALREADY_REFUNDED: 'AFTER_SALE_ALREADY_REFUNDED',
  AFTER_SALE_WINDOW_CLOSED: 'AFTER_SALE_WINDOW_CLOSED',
  AFTER_SALE_ACTIVE: 'AFTER_SALE_ACTIVE',
  AFTER_SALE_APPLY_LIMIT: 'AFTER_SALE_APPLY_LIMIT',
  AFTER_SALE_STATE_INVALID: 'AFTER_SALE_STATE_INVALID',
  AFTER_SALE_REASON_INVALID: 'AFTER_SALE_REASON_INVALID',
  AFTER_SALE_DECISION_NOTE_INVALID: 'AFTER_SALE_DECISION_NOTE_INVALID',
  AFTER_SALE_CARRIER_INVALID: 'AFTER_SALE_CARRIER_INVALID',
  AFTER_SALE_TRACKING_INVALID: 'AFTER_SALE_TRACKING_INVALID',
  ORDER_STATE_INVALID: 'ORDER_STATE_INVALID',
};

const textOf = (value) => String(value === null || value === undefined ? '' : value).trim();
const numOf = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

const failure = (code, message, field) => ({
  ok: false,
  error: { code, message, ...(field ? { field } : {}) },
});

/** 售后单缺省字段补齐（旧数据 / 手工构造记录） */
export function normalizeAfterSale(record) {
  const r = record && typeof record === 'object' ? record : {};
  const out = {
    id: String(r.id || ''),
    type: Object.prototype.hasOwnProperty.call(AFTER_SALE_TYPES, r.type) ? r.type : String(r.type || ''),
    reason: String(r.reason || ''),
    amountCents: Math.max(0, Math.round(numOf(r.amountCents))),
    status: String(r.status || 'pending'),
    requestedAt: numOf(r.requestedAt),
    decidedAt: numOf(r.decidedAt),
    decidedBy: String(r.decidedBy || ''),
    decisionNote: String(r.decisionNote || ''),
    returnCarrier: String(r.returnCarrier || ''),
    returnTrackingNo: String(r.returnTrackingNo || ''),
    returnedAt: numOf(r.returnedAt),
    receivedAt: numOf(r.receivedAt),
    refundedAt: numOf(r.refundedAt),
    cancelledAt: numOf(r.cancelledAt),
    events: Array.isArray(r.events)
      ? r.events.map((event) => ({
          at: numOf(event && event.at),
          actor: String((event && event.actor) || 'system'),
          type: String((event && event.type) || 'event'),
          message: String((event && event.message) || ''),
        }))
      : [],
    stockRestored: r.stockRestored === true,
    // R5 第二轮纠偏：退款副作用回滚标记（成交事件 / 销量）+ 旧多批近似回补审计标记（旧记录缺省 false）
    dealEventsRolledBack: r.dealEventsRolledBack === true,
    salesRolledBack: r.salesRolledBack === true,
    restoreApprox: r.restoreApprox === true,
    stockRestoreNeedsManual: r.stockRestoreNeedsManual === true,
  };
  if (r.stockRestoredAt) out.stockRestoredAt = r.stockRestoredAt;
  if (r.stockRestoreInfo && typeof r.stockRestoreInfo === 'object') out.stockRestoreInfo = r.stockRestoreInfo;
  return out;
}

/**
 * fulfillment 缺省派生：旧订单（无 fulfillment）按主状态推断
 * shipped → 'shipped'；done → 'completed'；其余 → 'unshipped'。
 */
export function defaultFulfillment(order) {
  const raw = order && order.fulfillment && typeof order.fulfillment === 'object' ? order.fulfillment : {};
  const orderStatus = order && order.status;
  const derived = orderStatus === 'shipped' ? 'shipped' : orderStatus === 'done' ? 'completed' : 'unshipped';
  const status = ['unshipped', 'shipped', 'completed'].includes(raw.status) ? raw.status : derived;
  return {
    status,
    productionReady: raw.productionReady === true,
    readyAt: numOf(raw.readyAt),
    readyBatchId: raw.readyBatchId ? String(raw.readyBatchId) : '',
    shippedAt: numOf(raw.shippedAt) || numOf(order && order.shippedAt),
    carrier: raw.carrier ? String(raw.carrier) : String((order && order.carrier) || ''),
    trackingNo: raw.trackingNo ? String(raw.trackingNo) : String((order && order.trackingNo) || ''),
    completedAt: numOf(raw.completedAt),
    // 激励纠偏 §1.2：发货超 48h 首次记商家延迟 adverse 的时间（只增字段；旧订单缺省 0）
    shippingDelayAt: numOf(raw.shippingDelayAt),
    events: Array.isArray(raw.events)
      ? raw.events
          .filter((event) => event && typeof event === 'object')
          .map((event) => ({
            at: numOf(event.at),
            actor: String(event.actor || 'system'),
            type: String(event.type || 'event'),
            ...(event.title ? { title: String(event.title) } : {}),
            message: String(event.message || ''),
            ...(event.batchId ? { batchId: String(event.batchId) } : {}),
          }))
      : [],
  };
}

/** 读出规范化后的售后列表（缺字段 → []） */
export function afterSalesOf(order) {
  const list = order && Array.isArray(order.afterSales) ? order.afterSales : [];
  return list.filter((item) => item && typeof item === 'object').map(normalizeAfterSale);
}

/** 写回前补齐字段（不改主状态、不丢已有字段；旧订单在此派生默认 fulfillment / afterSales） */
export function withAfterSaleDefaults(order) {
  if (!order || typeof order !== 'object') return order;
  return {
    ...order,
    fulfillment: defaultFulfillment(order),
    afterSales: afterSalesOf(order),
  };
}

function shippedTimeOf(order, fulfillment) {
  return (
    numOf(fulfillment && fulfillment.shippedAt) ||
    numOf(order && order.shippedAt) ||
    numOf(order && order.updatedAt) ||
    numOf(order && order.paidAt) ||
    numOf(order && order.createdAt) ||
    0
  );
}

function receivedTimeOf(order, fulfillment) {
  return (
    numOf(order && order.receivedAt) ||
    numOf(order && order.doneAt) ||
    numOf(fulfillment && fulfillment.completedAt) ||
    numOf(order && order.updatedAt) ||
    numOf(order && order.paidAt) ||
    numOf(order && order.createdAt) ||
    0
  );
}

/**
 * 售后申请窗口截止时间（毫秒时间戳；不适用返回 0）
 * 激励纠偏 §1.2：paid（已支付未发货）仅退款不设截止（付款满 7 天不失效，直到发货/退款 → 返回 0 表示无截止）；
 * shipped → shippedAt + 7 天；done → receivedAt/doneAt + 7 天。
 */
export function afterSaleWindowEnd(order) {
  if (!order || typeof order !== 'object') return 0;
  const status = String(order.status || '');
  if (status === 'paid') return 0; // 仅退款开放期：无 7 天截止
  if (status === 'shipped') {
    const f = defaultFulfillment(order);
    const base = shippedTimeOf(order, f);
    return base ? base + AFTER_SALE_WINDOW_MS : 0;
  }
  if (status === 'done') {
    const f = defaultFulfillment(order);
    const base = receivedTimeOf(order, f);
    return base ? base + AFTER_SALE_WINDOW_MS : 0;
  }
  return 0;
}

/** 是否为处理中的售后（pending / approved / returning） */
export function isAfterSaleActive(record) {
  return Boolean(record && AFTER_SALE_ACTIVE_STATUSES.includes(record.status));
}

/** 当前处理中的售后（取最新一条） */
export function activeAfterSale(order) {
  const list = afterSalesOf(order).filter(isAfterSaleActive);
  return list.length ? list[list.length - 1] : null;
}

/** 最新一条售后（不限状态） */
export function latestAfterSale(order) {
  const list = afterSalesOf(order);
  return list.length ? list[list.length - 1] : null;
}

/** 按 id 查找售后单（规范化副本） */
export function findAfterSale(order, afterSaleId) {
  const id = String(afterSaleId || '');
  return afterSalesOf(order).find((item) => item.id === id) || null;
}

/** paid → 申请退款；shipped/done → 申请售后 */
export function afterSaleActionLabel(status) {
  if (status === 'paid') return '申请退款';
  if (status === 'shipped' || status === 'done') return '申请售后';
  return '';
}

/** 售后申请次数用量（生命周期总次数；含 rejected / cancelled / refunded 等所有历史记录） */
export function afterSaleApplyUsage(order) {
  const used = afterSalesOf(order).length;
  const max = AFTER_SALE_MAX_APPLIES;
  return { used, max, remaining: Math.max(0, max - used), limitReached: used >= max };
}

/**
 * SLA 倒计时 / 超时状态（纯函数；now 可注入）
 * pending：待商家处理超过 24h → 自动同意；returning：待商家确认超过 48h → 自动确认并退款；
 * paid（未发货）：超过 48h → 记商家延迟 adverse + 通知买家。approved（待买家寄回）不计商家 SLA。
 */
export function afterSaleSlaState(order, now = Date.now(), slaOverrides = {}) {
  const at = numOf(now) || Date.now();
  const policy = resolveSlaPolicy(slaOverrides);
  const base = {
    now: at,
    policy,
    hasActive: false,
    activeId: '',
    status: '',
    shipDeadlineAt: 0,
    shipRemainingMs: 0,
    shipOverdue: false,
    shippingDelayed: false,
    shippingDelayAt: 0,
    pendingDeadlineAt: 0,
    pendingRemainingMs: 0,
    pendingElapsedMs: 0,
    pendingOverdue: false,
    returnDeadlineAt: 0,
    returnRemainingMs: 0,
    returnElapsedMs: 0,
    returnOverdue: false,
    autoApproveDueAt: 0,
    autoConfirmDueAt: 0,
  };
  if (!order || typeof order !== 'object') return base;
  const f = defaultFulfillment(order);
  if (order.status === 'paid') {
    const paidAt = numOf(order.paidAt) || numOf(order.createdAt);
    if (paidAt) {
      base.shipDeadlineAt = paidAt + policy.SHIPPING_DELAY_MS;
      base.shipRemainingMs = Math.max(0, base.shipDeadlineAt - at);
      base.shipOverdue = at > base.shipDeadlineAt;
    }
    base.shippingDelayAt = numOf(f.shippingDelayAt);
    base.shippingDelayed = base.shippingDelayAt > 0;
  }
  const active = activeAfterSale(order);
  if (active) {
    base.hasActive = true;
    base.activeId = active.id;
    base.status = active.status;
    if (active.status === 'pending') {
      const requestedAt = numOf(active.requestedAt);
      base.pendingDeadlineAt = requestedAt + policy.PENDING_AUTO_APPROVE_MS;
      base.pendingRemainingMs = Math.max(0, base.pendingDeadlineAt - at);
      base.pendingElapsedMs = Math.max(0, at - requestedAt);
      base.pendingOverdue = requestedAt > 0 && at > base.pendingDeadlineAt;
      base.autoApproveDueAt = base.pendingDeadlineAt;
    } else if (active.status === 'returning') {
      const returnedAt = numOf(active.returnedAt) || numOf(active.requestedAt);
      base.returnDeadlineAt = returnedAt + policy.RETURN_AUTO_CONFIRM_MS;
      base.returnRemainingMs = Math.max(0, base.returnDeadlineAt - at);
      base.returnElapsedMs = Math.max(0, at - returnedAt);
      base.returnOverdue = returnedAt > 0 && at > base.returnDeadlineAt;
      base.autoConfirmDueAt = base.returnDeadlineAt;
    }
  }
  return base;
}

/**
 * 是否可申请售后
 * @returns {{ ok:boolean, types:string[], reason:string, code:string|null, windowEnd:number }}
 */
export function canApplyAfterSale(order, now = Date.now()) {
  if (!order || typeof order !== 'object') {
    return { ok: false, types: [], reason: '订单不存在', code: AFTER_SALE_ERRORS.ORDER_NOT_FOUND, windowEnd: 0 };
  }
  const status = String(order.status || '');
  const types = status === 'paid' ? ['refund'] : status === 'shipped' || status === 'done' ? ['return-refund'] : [];
  const windowEnd = afterSaleWindowEnd(order);
  if (!types.length) {
    const refunded = status === 'refunded';
    return {
      ok: false,
      types: [],
      reason: refunded ? '订单已退款，不能再次申请售后' : '当前订单状态不支持申请售后',
      code: refunded ? AFTER_SALE_ERRORS.AFTER_SALE_ALREADY_REFUNDED : AFTER_SALE_ERRORS.AFTER_SALE_NOT_ALLOWED,
      windowEnd,
    };
  }
  if (activeAfterSale(order)) {
    return {
      ok: false,
      types: [],
      reason: '该订单已有售后正在处理中，请勿重复申请',
      code: AFTER_SALE_ERRORS.AFTER_SALE_ACTIVE,
      windowEnd,
    };
  }
  // 激励纠偏 §1.1：生命周期总申请次数上限 3（含 rejected/cancelled/refunded 历史；同一时刻仍只允许 1 个 active）
  const usage = afterSaleApplyUsage(order);
  if (usage.limitReached) {
    return {
      ok: false,
      types: [],
      reason: '该订单售后申请已达上限（' + usage.max + ' 次），无法再次申请',
      code: AFTER_SALE_ERRORS.AFTER_SALE_APPLY_LIMIT,
      windowEnd,
      usedCount: usage.used,
      remainingCount: 0,
    };
  }
  // 激励纠偏 §1.2：paid（未发货）仅退款不受 7 天限制；shipped / done 仍按 7 天窗口
  if (status !== 'paid' && !(Number(now) < windowEnd)) {
    return {
      ok: false,
      types: [],
      reason: '已超过 ' + AFTER_SALE_WINDOW_DAYS + ' 天售后申请期限，无法申请',
      code: AFTER_SALE_ERRORS.AFTER_SALE_WINDOW_CLOSED,
      windowEnd,
    };
  }
  return { ok: true, types, reason: '', code: null, windowEnd, usedCount: usage.used, remainingCount: usage.remaining };
}

/**
 * 售后摘要：最新 / active、是否有 active、是否在窗口、徽标文案
 * badge：有 active → 「售后处理中：待商家处理 / 待寄回 / 已寄回待商家收货」；否则最新终态 → 「已退款 / 商家已拒绝 / 已撤销」。
 */
export function orderAfterSaleSummary(order, now = Date.now()) {
  const list = afterSalesOf(order);
  const activeList = list.filter(isAfterSaleActive);
  const active = activeList.length ? activeList[activeList.length - 1] : null;
  const latest = list.length ? list[list.length - 1] : null;
  const can = canApplyAfterSale(order, now);
  const windowEnd = afterSaleWindowEnd(order);
  const status = latest ? latest.status : '';
  const progress = status ? AFTER_SALE_PROGRESS[status] || '' : '';
  const badge = active ? '售后处理中：' + (AFTER_SALE_PROGRESS[active.status] || '处理中') : progress;
  const orderStatus = order && order.status;
  const paidOpenEnded = orderStatus === 'paid';
  const inWindow = paidOpenEnded ? true : windowEnd > 0 && Number(now) < windowEnd && ['shipped', 'done'].includes(orderStatus);
  const usage = afterSaleApplyUsage(order);
  const sla = afterSaleSlaState(order, now);
  return {
    hasActive: Boolean(active),
    active,
    activeId: active ? active.id : '',
    latest,
    latestId: latest ? latest.id : '',
    status,
    progress,
    statusLabel: status ? AFTER_SALE_STATUS[status] || status : '',
    badge,
    windowEnd,
    paidOpenEnded,
    inWindow,
    canApply: can.ok,
    canApplyReason: can.reason,
    canApplyCode: can.code,
    types: can.types,
    activeCount: activeList.length,
    totalCount: list.length,
    usedCount: usage.used,
    maxApplies: usage.max,
    remainingCount: usage.remaining,
    applyLimitReached: usage.limitReached,
    latestAuto: Boolean(latest && latest.decidedBy === 'system'),
    sla,
  };
}

/** 售后单号：AS + yyyyMMddHHmmss + 2 位序号（同一订单同一秒内递增） */
export function buildAfterSaleId(order, now = Date.now()) {
  const d = new Date(Number(now) || Date.now());
  const pad2 = (v) => String(v).padStart(2, '0');
  const prefix =
    'AS' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
  let max = 0;
  for (const item of afterSalesOf(order)) {
    if (!String(item.id || '').startsWith(prefix)) continue;
    const seq = parseInt(String(item.id).slice(prefix.length), 10);
    if (Number.isFinite(seq)) max = Math.max(max, seq);
  }
  return prefix + String(max + 1).padStart(2, '0');
}

function replaceRecord(base, index, record) {
  const list = base.afterSales.slice();
  list[index] = record;
  return list;
}

/**
 * 买家申请售后（纯函数）：校验 → 生成 pending 记录并追加到订单
 * @param {object} order
 * @param {{ type?:string, reason?:string }} params
 */
export function createAfterSaleRecord(order, params = {}, now = Date.now()) {
  const at = numOf(now) || Date.now();
  const can = canApplyAfterSale(order, at);
  if (!can.ok) return failure(can.code, can.reason, 'orderId');
  const type = textOf(params.type);
  if (!Object.prototype.hasOwnProperty.call(AFTER_SALE_TYPES, type)) {
    return failure(AFTER_SALE_ERRORS.AFTER_SALE_TYPE_INVALID, '不支持的售后类型', 'type');
  }
  if (!can.types.includes(type)) {
    return failure(
      AFTER_SALE_ERRORS.AFTER_SALE_TYPE_INVALID,
      type === 'return-refund' ? '待发货订单仅支持「仅退款」，不支持退货退款' : '已发货 / 已完成订单仅支持「退货退款」',
      'type',
    );
  }
  const reason = textOf(params.reason);
  if (reason.length < AFTER_SALE_LIMITS.REASON_MIN) {
    return failure(AFTER_SALE_ERRORS.AFTER_SALE_REASON_INVALID, '请填写售后原因（至少 2 个字）', 'reason');
  }
  if (reason.length > AFTER_SALE_LIMITS.REASON_MAX) {
    return failure(AFTER_SALE_ERRORS.AFTER_SALE_REASON_INVALID, '售后原因不能超过 ' + AFTER_SALE_LIMITS.REASON_MAX + ' 个字', 'reason');
  }
  const base = withAfterSaleDefaults(order);
  const record = normalizeAfterSale({
    id: buildAfterSaleId(base, at),
    type,
    reason,
    amountCents: Math.max(0, Math.round(numOf(order.totalCents))),
    status: 'pending',
    requestedAt: at,
    decidedAt: 0,
    decidedBy: '',
    decisionNote: '',
    returnCarrier: '',
    returnTrackingNo: '',
    returnedAt: 0,
    receivedAt: 0,
    refundedAt: 0,
    cancelledAt: 0,
    events: [{ at, actor: 'buyer', type: 'applied', message: '买家申请「' + AFTER_SALE_TYPES[type] + '」：' + reason }],
    stockRestored: false,
  });
  const updated = {
    ...base,
    afterSales: [...base.afterSales, record],
    fulfillment: base.fulfillment,
    updatedAt: at,
  };
  return { ok: true, order: updated, afterSale: record };
}

/**
 * 工厂 / 商家审核售后（仅 pending 可处理）
 * approve=true：refund → 直接 refunded；return-refund → approved。
 * approve=false：rejected（note 必填 ≥2 字），主状态不变。
 * 纯函数只改订单 / 售后字段（含 refunded 时的 stockRestored=false）；库存回补由 API 层调用一次并写 stockRestored=true。
 */
export function decideAfterSale(order, afterSaleId, params = {}, now = Date.now()) {
  const at = numOf(now) || Date.now();
  if (!order || typeof order !== 'object') return failure(AFTER_SALE_ERRORS.ORDER_NOT_FOUND, '订单不存在', 'orderId');
  const base = withAfterSaleDefaults(order);
  const id = String(afterSaleId || '');
  const index = base.afterSales.findIndex((item) => item.id === id);
  if (index < 0) return failure(AFTER_SALE_ERRORS.AFTER_SALE_NOT_FOUND, '售后单不存在', 'afterSaleId');
  const current = base.afterSales[index];
  if (current.status !== 'pending') {
    return failure(
      AFTER_SALE_ERRORS.AFTER_SALE_STATE_INVALID,
      '仅「待商家处理」的售后申请可以审核（当前：' + (AFTER_SALE_STATUS[current.status] || current.status) + '）',
      'afterSaleId',
    );
  }
  // 激励纠偏 §1.2：系统 SLA 自动同意（auto=true）时 actor='system'，事件文案注明自动处理原因
  const auto = params.auto === true;
  const actor = auto ? 'system' : textOf(params.actor) || 'merchant';
  const note = textOf(params.note);
  if (params.approve) {
    if (note.length > AFTER_SALE_LIMITS.NOTE_MAX) {
      return failure(AFTER_SALE_ERRORS.AFTER_SALE_DECISION_NOTE_INVALID, '处理备注不能超过 ' + AFTER_SALE_LIMITS.NOTE_MAX + ' 个字', 'note');
    }
    if (current.type === 'refund') {
      const record = {
        ...current,
        status: 'refunded',
        decidedAt: at,
        decidedBy: actor,
        decisionNote: note,
        refundedAt: at,
        events: [
          ...current.events,
          {
            at,
            actor,
            type: 'refunded',
            message: auto ? '商家超过 24 小时未处理，系统自动同意退款，退款已完成（演示）' : '商家同意退款，退款已完成（演示）',
          },
        ],
      };
      return {
        ok: true,
        order: {
          ...base,
          status: 'refunded',
          statusLabel: '已退款',
          refundedAt: at,
          afterSales: replaceRecord(base, index, record),
          updatedAt: at,
        },
        afterSale: record,
        outcome: 'refunded',
        requiresStockRestore: true,
        auto,
      };
    }
    const record = {
      ...current,
      status: 'approved',
      decidedAt: at,
      decidedBy: actor,
      decisionNote: note,
      events: [
        ...current.events,
        {
          at,
          actor,
          type: 'approved',
          message: auto ? '商家超过 24 小时未处理，系统自动同意退货退款，等待买家寄回商品' : '商家同意退货退款，等待买家寄回商品',
        },
      ],
    };
    return {
      ok: true,
      order: { ...base, afterSales: replaceRecord(base, index, record), updatedAt: at },
      afterSale: record,
      outcome: 'approved',
      requiresStockRestore: false,
      auto,
    };
  }
  if (note.length < AFTER_SALE_LIMITS.NOTE_MIN) {
    return failure(AFTER_SALE_ERRORS.AFTER_SALE_DECISION_NOTE_INVALID, '拒绝售后必须填写原因（至少 2 个字）', 'note');
  }
  if (note.length > AFTER_SALE_LIMITS.NOTE_MAX) {
    return failure(AFTER_SALE_ERRORS.AFTER_SALE_DECISION_NOTE_INVALID, '拒绝原因不能超过 ' + AFTER_SALE_LIMITS.NOTE_MAX + ' 个字', 'note');
  }
  const record = {
    ...current,
    status: 'rejected',
    decidedAt: at,
    decidedBy: actor,
    decisionNote: note,
    events: [...current.events, { at, actor, type: 'rejected', message: '商家拒绝售后：' + note }],
  };
  return {
    ok: true,
    order: { ...base, afterSales: replaceRecord(base, index, record), updatedAt: at },
    afterSale: record,
    outcome: 'rejected',
    requiresStockRestore: false,
  };
}

/** 买家填写退货物流（仅 approved 的 return-refund → returning） */
export function submitReturnShipment(order, afterSaleId, params = {}, now = Date.now()) {
  const at = numOf(now) || Date.now();
  if (!order || typeof order !== 'object') return failure(AFTER_SALE_ERRORS.ORDER_NOT_FOUND, '订单不存在', 'orderId');
  const base = withAfterSaleDefaults(order);
  const id = String(afterSaleId || '');
  const index = base.afterSales.findIndex((item) => item.id === id);
  if (index < 0) return failure(AFTER_SALE_ERRORS.AFTER_SALE_NOT_FOUND, '售后单不存在', 'afterSaleId');
  const current = base.afterSales[index];
  if (current.status !== 'approved' || current.type !== 'return-refund') {
    return failure(
      AFTER_SALE_ERRORS.AFTER_SALE_STATE_INVALID,
      '仅「待买家退货」的退货退款售后单可以填写退货物流（当前：' + (AFTER_SALE_STATUS[current.status] || current.status) + '）',
      'afterSaleId',
    );
  }
  const carrier = textOf(params.carrier);
  const trackingNo = textOf(params.trackingNo);
  if (!carrier) return failure(AFTER_SALE_ERRORS.AFTER_SALE_CARRIER_INVALID, '请填写退货承运商', 'carrier');
  if (carrier.length > AFTER_SALE_LIMITS.CARRIER_MAX) {
    return failure(AFTER_SALE_ERRORS.AFTER_SALE_CARRIER_INVALID, '承运商不能超过 ' + AFTER_SALE_LIMITS.CARRIER_MAX + ' 个字', 'carrier');
  }
  if (!trackingNo) return failure(AFTER_SALE_ERRORS.AFTER_SALE_TRACKING_INVALID, '请填写退货运单号', 'trackingNo');
  if (trackingNo.length < AFTER_SALE_LIMITS.TRACKING_MIN || trackingNo.length > AFTER_SALE_LIMITS.TRACKING_MAX) {
    return failure(
      AFTER_SALE_ERRORS.AFTER_SALE_TRACKING_INVALID,
      '退货运单号长度需为 ' + AFTER_SALE_LIMITS.TRACKING_MIN + '–' + AFTER_SALE_LIMITS.TRACKING_MAX + ' 位',
      'trackingNo',
    );
  }
  const record = {
    ...current,
    status: 'returning',
    returnCarrier: carrier,
    returnTrackingNo: trackingNo,
    returnedAt: at,
    events: [...current.events, { at, actor: 'buyer', type: 'returned', message: '买家已寄回商品：' + carrier + ' ' + trackingNo }],
  };
  return {
    ok: true,
    order: { ...base, afterSales: replaceRecord(base, index, record), updatedAt: at },
    afterSale: record,
    outcome: 'returning',
    requiresStockRestore: false,
  };
}

/**
 * 工厂 / 商家确认收到退货并退款（仅 returning → refunded；主状态改 refunded）
 * 重复确认返回 AFTER_SALE_STATE_INVALID，不产生库存回补标记（API 层仍用 stockRestored 二次防重）。
 */
export function confirmReturnReceived(order, afterSaleId, params = {}, now = Date.now()) {
  const at = numOf(now) || Date.now();
  if (!order || typeof order !== 'object') return failure(AFTER_SALE_ERRORS.ORDER_NOT_FOUND, '订单不存在', 'orderId');
  const base = withAfterSaleDefaults(order);
  const id = String(afterSaleId || '');
  const index = base.afterSales.findIndex((item) => item.id === id);
  if (index < 0) return failure(AFTER_SALE_ERRORS.AFTER_SALE_NOT_FOUND, '售后单不存在', 'afterSaleId');
  const current = base.afterSales[index];
  if (current.status === 'refunded') {
    return failure(AFTER_SALE_ERRORS.AFTER_SALE_STATE_INVALID, '该售后单已完成退款，请勿重复确认', 'afterSaleId');
  }
  if (current.status !== 'returning') {
    return failure(
      AFTER_SALE_ERRORS.AFTER_SALE_STATE_INVALID,
      '仅「待商家收货」的售后单可以确认收货退款（当前：' + (AFTER_SALE_STATUS[current.status] || current.status) + '）',
      'afterSaleId',
    );
  }
  const note = textOf(params.note);
  if (note.length > AFTER_SALE_LIMITS.NOTE_MAX) {
    return failure(AFTER_SALE_ERRORS.AFTER_SALE_DECISION_NOTE_INVALID, '备注不能超过 ' + AFTER_SALE_LIMITS.NOTE_MAX + ' 个字', 'note');
  }
  // 激励纠偏 §1.2：系统 SLA 自动确认（auto=true）时 actor='system'
  const auto = params.auto === true;
  const actor = auto ? 'system' : textOf(params.actor) || 'merchant';
  const record = {
    ...current,
    status: 'refunded',
    receivedAt: at,
    refundedAt: at,
    decidedBy: actor,
    decisionNote: note || current.decisionNote,
    events: [
      ...current.events,
      {
        at,
        actor,
        type: 'refunded',
        message: auto ? '商家超过 48 小时未确认收货，系统自动确认并退款（演示）' : '退货已签收，退款已完成（演示）',
      },
    ],
  };
  return {
    ok: true,
    order: {
      ...base,
      status: 'refunded',
      statusLabel: '已退款',
      refundedAt: at,
      afterSales: replaceRecord(base, index, record),
      updatedAt: at,
    },
    afterSale: record,
    outcome: 'refunded',
    requiresStockRestore: true,
    auto,
  };
}

/** 撤销售后申请（仅 pending / approved → cancelled；主状态不变；已寄回 returning 不可撤销） */
export function cancelAfterSaleRequest(order, afterSaleId, params = {}, now = Date.now()) {
  const at = numOf(now) || Date.now();
  if (!order || typeof order !== 'object') return failure(AFTER_SALE_ERRORS.ORDER_NOT_FOUND, '订单不存在', 'orderId');
  const base = withAfterSaleDefaults(order);
  const id = String(afterSaleId || '');
  const index = base.afterSales.findIndex((item) => item.id === id);
  if (index < 0) return failure(AFTER_SALE_ERRORS.AFTER_SALE_NOT_FOUND, '售后单不存在', 'afterSaleId');
  const current = base.afterSales[index];
  if (current.status !== 'pending' && current.status !== 'approved') {
    return failure(
      AFTER_SALE_ERRORS.AFTER_SALE_STATE_INVALID,
      '仅「待商家处理」或「待买家退货」的售后申请可以撤销（当前：' + (AFTER_SALE_STATUS[current.status] || current.status) + '）',
      'afterSaleId',
    );
  }
  const actor = textOf(params.actor) || 'buyer';
  const record = {
    ...current,
    status: 'cancelled',
    cancelledAt: at,
    events: [
      ...current.events,
      { at, actor, type: 'cancelled', message: actor === 'merchant' || actor === 'factory' ? '商家已撤销售后申请' : '买家已撤销售后申请' },
    ],
  };
  return {
    ok: true,
    order: { ...base, afterSales: replaceRecord(base, index, record), updatedAt: at },
    afterSale: record,
    outcome: 'cancelled',
    requiresStockRestore: false,
  };
}

/**
 * 工厂批次完工入库 → 订单履约标记 productionReady（仅 paid / shipped；幂等；不改主状态）
 * 已标记时返回 changed:false（API 不重复发通知 / 不重复追加事件）。
 */
export function markOrderProductionReady(order, params = {}, now = Date.now()) {
  if (!order || typeof order !== 'object') return failure(AFTER_SALE_ERRORS.ORDER_NOT_FOUND, '订单不存在', 'orderId');
  if (order.status !== 'paid' && order.status !== 'shipped') {
    return failure(AFTER_SALE_ERRORS.ORDER_STATE_INVALID, '仅待发货或配送中的订单可以标记工厂完工', 'orderId');
  }
  const at = numOf(params.at) || numOf(now) || Date.now();
  const base = withAfterSaleDefaults(order);
  if (base.fulfillment.productionReady) {
    return { ok: true, order: base, changed: false, idempotent: true, afterSale: null, event: null };
  }
  const batchId = textOf(params.batchId);
  const event = {
    at,
    actor: 'factory',
    type: 'production-ready',
    title: '工厂完工入库',
    message: '工厂批次已完工入库，等待商家发货',
    ...(batchId ? { batchId } : {}),
  };
  const updated = {
    ...base,
    fulfillment: {
      ...base.fulfillment,
      productionReady: true,
      readyAt: at,
      readyBatchId: batchId,
      events: [...base.fulfillment.events, event],
    },
    updatedAt: at,
  };
  return { ok: true, order: updated, changed: true, idempotent: false, afterSale: null, event };
}

const TIMELINE_TITLES = {
  'production-ready': '工厂完工入库',
  shipped: '商家已发货',
  received: '买家已确认收货',
};

/**
 * 订单 / 履约 / 售后统一时间线（按时间升序；同刻保持写入顺序）
 * 旧订单缺事件字段时：由 fulfillment.productionReady / shippedAt / receivedAt / refundedAt 派生基础节点。
 */
export function orderTimeline(order) {
  if (!order || typeof order !== 'object') return [];
  const f = defaultFulfillment(order);
  const items = [];
  const push = (entry) => {
    if (!entry || !(Number(entry.at) > 0)) return;
    items.push({
      seq: items.length,
      at: numOf(entry.at),
      type: String(entry.type || 'event'),
      title: String(entry.title || ''),
      message: String(entry.message || ''),
      actor: String(entry.actor || 'system'),
      ...(entry.afterSaleId ? { afterSaleId: String(entry.afterSaleId) } : {}),
    });
  };
  push({ at: order.createdAt, type: 'created', title: '订单已创建', message: '订单号 ' + String(order.id || ''), actor: 'system' });
  push({ at: order.paidAt, type: 'paid', title: '订单已支付', message: '等待商家发货', actor: 'buyer' });
  let hasReady = false;
  let hasShipped = false;
  let hasReceived = false;
  for (const event of f.events) {
    if (event.type === 'production-ready') hasReady = true;
    if (event.type === 'shipped') hasShipped = true;
    if (event.type === 'received') hasReceived = true;
    push({
      at: event.at,
      type: event.type,
      title: event.title || TIMELINE_TITLES[event.type] || '订单进度',
      message: event.message,
      actor: event.actor,
    });
  }
  if (f.productionReady && f.readyAt && !hasReady) {
    push({ at: f.readyAt, type: 'production-ready', title: '工厂完工入库', message: '工厂批次已完工入库，等待商家发货', actor: 'factory' });
  }
  const wasShipped = ['shipped', 'done'].includes(order.status) || f.status === 'shipped' || f.status === 'completed' || order.receivedAt;
  const shippedAt = shippedTimeOf(order, f);
  if (wasShipped && shippedAt && !hasShipped) {
    push({
      at: shippedAt,
      type: 'shipped',
      title: '商家已发货',
      message: f.carrier || f.trackingNo ? (f.carrier || '商家发货') + (f.trackingNo ? '，运单号 ' + f.trackingNo : '') : '演示环境未记录承运商与运单号',
      actor: 'merchant',
    });
  }
  const receivedAt = numOf(order.receivedAt) || numOf(order.doneAt) || numOf(f.completedAt);
  if (receivedAt && !hasReceived) {
    push({ at: receivedAt, type: 'received', title: '买家已确认收货', message: '订单已完成', actor: 'buyer' });
  }
  if (order.status === 'refunded' || numOf(order.refundedAt) > 0) {
    push({ at: order.refundedAt, type: 'order-refunded', title: '订单已退款', message: '退款已完成（演示）', actor: 'system' });
  }
  for (const record of afterSalesOf(order)) {
    for (const event of record.events) {
      push({
        at: event.at,
        type: 'after-sale:' + event.type,
        title: '售后 · ' + (AFTER_SALE_TYPES[record.type] || record.type) + '（' + record.id + '）',
        message: event.message,
        actor: event.actor,
        afterSaleId: record.id,
      });
    }
  }
  items.sort((a, b) => a.at - b.at || a.seq - b.seq);
  return items.map(({ seq, ...rest }) => rest);
}

export default {
  AFTER_SALE_TYPES,
  AFTER_SALE_STATUS,
  AFTER_SALE_PROGRESS,
  AFTER_SALE_ACTIVE_STATUSES,
  AFTER_SALE_WINDOW_DAYS,
  AFTER_SALE_WINDOW_MS,
  AFTER_SALE_MAX_APPLIES,
  AFTER_SALE_SLA_HOURS,
  AFTER_SALE_SLA,
  resolveSlaPolicy,
  AFTER_SALE_REASONS,
  AFTER_SALE_LIMITS,
  AFTER_SALE_ERRORS,
  normalizeAfterSale,
  defaultFulfillment,
  afterSalesOf,
  withAfterSaleDefaults,
  afterSaleWindowEnd,
  isAfterSaleActive,
  activeAfterSale,
  latestAfterSale,
  findAfterSale,
  afterSaleActionLabel,
  afterSaleApplyUsage,
  afterSaleSlaState,
  canApplyAfterSale,
  orderAfterSaleSummary,
  buildAfterSaleId,
  createAfterSaleRecord,
  decideAfterSale,
  submitReturnShipment,
  confirmReturnReceived,
  cancelAfterSaleRequest,
  markOrderProductionReady,
  orderTimeline,
};
