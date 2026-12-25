/**
 * 页面 · 订单履约与售后（#/fulfillment，需登录且 role==='factory'，与生产端同一守卫）
 * 文件：src/js/pages/fulfillment.js｜制度C：新零售订单履约 + 售后闭环 + 通知反馈（工厂 / 商家侧）
 *
 * 结构：头部（返回生产端 / 刷新）→ 统计卡（待发货 / 完工待发 / 运输中 / 售后待处理 / 待商家收货 / 已完成·退款）
 *   → 通知区（未读 / 全部已读）→ 待发货列表（买家掩码 / 收货信息 / 商品 / 金额 / 完工标记 / 承运商 + 运单号 → 发货）
 *   → 运输中 / 已完成 / 已退款（物流单号 / 完工标记 / 时间线）→ 售后处理（同意 / 拒绝 / 确认收货并退款 / 历史）。
 * 数据：全部来自 api.getFulfillmentOrders()（已脱敏：不含 passwordHash、原始手机号、userId）。
 * 事件一律委托在页面根上；操作完成 toast + 重新拉取；错误可见（toast + 错误条）。
 */

import { ORDER_STATUS_LABEL } from '../core/constants.js';
import { AFTER_SALE_STATUS, AFTER_SALE_TYPES } from '../core/order-after-sale.js';
import { formatCents } from '../core/money.js';
import { h, qs, qsa, on, clear, append } from '../core/dom.js';
import api from '../api/mock-api.js';
import toast from '../components/toast.js';
import modal from '../components/modal.js';
import emptyState from '../components/empty-state.js';

const pad2 = (value) => String(value).padStart(2, '0');

function formatDateTime(timestamp) {
  const ts = Number(timestamp) || 0;
  if (!ts) return '—';
  const date = new Date(ts);
  return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate()) + ' ' + pad2(date.getHours()) + ':' + pad2(date.getMinutes());
}

/** 时长展示：58 分钟 / 2 小时 5 分钟 / 1 天 3 小时（SLA 倒计时用） */
function formatDurationMs(ms) {
  const totalMinutes = Math.max(0, Math.ceil((Number(ms) || 0) / 60000));
  if (totalMinutes < 60) return totalMinutes + ' 分钟';
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours < 24) return hours + ' 小时' + (minutes > 0 ? ' ' + minutes + ' 分钟' : '');
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return days + ' 天' + (rest > 0 ? ' ' + rest + ' 小时' : '');
}

const STAT_DEFS = [
  { key: 'pendingShip', label: '待发货', hint: '已支付且无处理中售后', value: (s) => s.pendingShip },
  { key: 'readyToShip', label: '完工待发', hint: '待发货中工厂已完工入库', value: (s) => s.readyToShip },
  { key: 'inTransit', label: '运输中', hint: '已发货，等待买家确认收货', value: (s) => s.inTransit },
  { key: 'afterSalePending', label: '售后待处理', hint: '待商家审核的售后申请', value: (s) => s.afterSalePending },
  { key: 'afterSaleReturning', label: '待商家收货', hint: '买家已寄回，待确认收货退款', value: (s) => s.afterSaleReturning },
  { key: 'completedOrRefunded', label: '已完成 / 退款', hint: '已完成订单数 / 已退款订单数', value: (s) => s.completed + ' / ' + s.refundedOrders },
];

const AFTER_SALE_TONE = { pending: 'warning', approved: 'info', returning: 'accent', refunded: 'success', rejected: 'muted', cancelled: 'muted' };

function tag(text, tone) {
  return h('span', { class: 'tag tag--' + (tone || 'muted') + ' fulfillment-tag' }, text);
}

function renderStatCards(stats) {
  return STAT_DEFS.map((def) =>
    h(
      'div',
      { class: 'fulfillment-stat', 'data-stat': def.key },
      h('span', { class: 'fulfillment-stat__label' }, def.label),
      h('span', { class: 'fulfillment-stat__value', 'data-role': 'stat-value' }, stats ? String(def.value(stats)) : '—'),
      h('span', { class: 'fulfillment-stat__hint' }, def.hint),
    ),
  );
}

function itemsNode(order) {
  const items = Array.isArray(order.items) ? order.items : [];
  return h(
    'ul',
    { class: 'fulfillment-items' },
    items.map((item) =>
      h(
        'li',
        { class: 'fulfillment-item' },
        h('span', { class: 'fulfillment-item__emoji', 'aria-hidden': 'true' }, item.emoji || '🛍️'),
        h('span', { class: 'fulfillment-item__title' }, item.title + (item.specLabel ? ' · ' + item.specLabel : '')),
        h('span', { class: 'fulfillment-item__qty' }, '× ' + item.qty),
        h('span', { class: 'fulfillment-item__price' }, formatCents(item.lineTotalCents)),
      ),
    ),
  );
}

function kv(key, value) {
  return h('p', { class: 'fulfillment-kv' }, h('span', { class: 'fulfillment-kv__k' }, key), h('span', { class: 'fulfillment-kv__v' }, value));
}

function buyerBlock(order) {
  return h(
    'div',
    { class: 'fulfillment-buyer' },
    kv('买家', order.buyer.nickname + ' · ' + (order.buyer.phoneMasked || '—')),
    kv('收货人', order.receiver.name + ' ' + (order.receiver.phoneMasked || '—')),
    kv('收货地址', order.receiver.address || '—'),
  );
}

function timelineNode(entries, role) {
  const list = Array.isArray(entries) ? entries : [];
  if (!list.length) return null;
  return h(
    'ol',
    { class: 'fulfillment-timeline', 'data-role': role || 'fulfillment-timeline' },
    list.map((entry) =>
      h(
        'li',
        { class: 'fulfillment-timeline__item', 'data-type': entry.type || 'event' },
        h('span', { class: 'fulfillment-timeline__time' }, formatDateTime(entry.at)),
        h(
          'span',
          { class: 'fulfillment-timeline__body' },
          h('strong', { class: 'fulfillment-timeline__title' }, entry.title || '进度'),
          entry.message ? h('span', { class: 'fulfillment-timeline__msg' }, entry.message) : null,
        ),
      ),
    ),
  );
}

function eventsTimeline(events) {
  const list = Array.isArray(events) ? events : [];
  if (!list.length) return null;
  return h(
    'ol',
    { class: 'fulfillment-timeline fulfillment-timeline--events', 'data-role': 'after-sale-timeline' },
    list.map((event) =>
      h(
        'li',
        { class: 'fulfillment-timeline__item', 'data-type': event.type || 'event' },
        h('span', { class: 'fulfillment-timeline__time' }, formatDateTime(event.at)),
        h('span', { class: 'fulfillment-timeline__body' }, h('span', { class: 'fulfillment-timeline__msg' }, event.message || '')),
      ),
    ),
  );
}

function pendingShipCard(order) {
  const hasActive = Boolean(order.activeAfterSale);
  // 激励纠偏 §1.1 / §1.2：售后申请次数 + 发货 SLA（48h 未发货记商家延迟并影响服务分）
  const sla = order.sla || {};
  const slaPolicy = sla.policy || {};
  const shipLimitMs = Number(slaPolicy.SHIPPING_DELAY_MS) || 48 * 3600000;
  const shipHours = Math.round(shipLimitMs / 3600000);
  const nowAt = Number(sla.now) || Date.now();
  const paidAt = Number(order.paidAt) || Number(order.createdAt) || 0;
  const shipElapsed = paidAt ? Math.max(0, nowAt - paidAt) : 0;
  const shipOverdue = Boolean(sla.shipOverdue) || Boolean(sla.shippingDelayed) || (paidAt > 0 && nowAt > paidAt + shipLimitMs);
  const shipRemaining = paidAt ? Math.max(0, paidAt + shipLimitMs - nowAt) : shipLimitMs;
  const usage = order.afterSaleUsage || { used: 0, max: 3, remaining: 3 };
  return h(
    'article',
    {
      class: 'fulfillment-card',
      'data-role': 'pending-ship-card',
      'data-order-id': order.id,
      'data-order-key': order.orderKey,
      'data-production-ready': order.productionReady ? '1' : '0',
    },
    h(
      'header',
      { class: 'fulfillment-card__head' },
      h(
        'div',
        { class: 'fulfillment-card__ident' },
        h('strong', { class: 'fulfillment-card__id' }, '订单 ' + order.id),
        h('span', { class: 'fulfillment-card__time' }, '下单 ' + formatDateTime(order.createdAt) + ' · 实付 ' + formatCents(order.totalCents)),
      ),
      h(
        'div',
        { class: 'fulfillment-card__tags' },
        tag(order.statusLabel || ORDER_STATUS_LABEL.paid || '待发货', 'info'),
        order.productionReady
          ? tag('工厂已完工入库', 'success')
          : tag('生产未就绪（可发货）', 'muted'),
      ),
    ),
    h(
      'div',
      { class: 'fulfillment-card__grid' },
      h(
        'div',
        { class: 'fulfillment-card__col' },
        buyerBlock(order),
        order.productionReady && order.readyBatchId ? kv('完工批次', order.readyBatchId) : null,
        order.productionReady && order.readyAt ? kv('完工时间', formatDateTime(order.readyAt)) : null,
      ),
      h(
        'div',
        { class: 'fulfillment-card__col' },
        itemsNode(order),
        h('p', { class: 'fulfillment-total' }, '共 ' + order.itemsCount + ' 件 · 实付 ', h('strong', null, formatCents(order.totalCents))),
      ),
    ),
    h(
      'p',
      { class: 'fulfillment-sla' + (shipOverdue ? ' is-overdue' : ''), 'data-role': 'ship-sla', 'data-overdue': shipOverdue ? '1' : '0' },
      shipOverdue
        ? '⚠ 发货超时：已付款 ' + formatDurationMs(shipElapsed) + ' 仍未发货（超过 ' + shipHours + ' 小时），已记录商家延迟并影响服务评分；买家可随时申请仅退款。'
        : '发货时效：已付款 ' + formatDurationMs(shipElapsed) + ' / ' + shipHours + ' 小时；剩余 ' + formatDurationMs(shipRemaining) + '（超时将记录商家延迟并影响服务评分）',
    ),
    h(
      'p',
      { class: 'fulfillment-quota', 'data-role': 'pending-after-sale-quota' },
      '该订单售后申请：已用 ' + usage.used + ' / ' + usage.max + ' 次（剩余 ' + usage.remaining + ' 次）',
    ),
    hasActive
      ? h('p', { class: 'notice notice--warning', 'data-role': 'ship-blocked-hint' }, '该订单有处理中的售后（' + order.activeAfterSale.statusLabel + '），请先处理售后后再发货。')
      : h(
          'div',
          { class: 'fulfillment-ship-form', 'data-role': 'ship-form' },
          h(
            'label',
            { class: 'fulfillment-field' },
            h('span', { class: 'fulfillment-field__label' }, '承运商'),
            h('input', {
              class: 'input',
              type: 'text',
              maxlength: '30',
              'data-field': 'carrier',
              placeholder: '如 顺丰速运 / 演示快递',
              'aria-label': '承运商（订单 ' + order.id + '）',
              autocomplete: 'off',
            }),
          ),
          h(
            'label',
            { class: 'fulfillment-field' },
            h('span', { class: 'fulfillment-field__label' }, '运单号'),
            h('input', {
              class: 'input',
              type: 'text',
              maxlength: '40',
              'data-field': 'trackingNo',
              placeholder: '如 SF1234567890（留空自动生成演示单号）',
              'aria-label': '运单号（订单 ' + order.id + '）',
              autocomplete: 'off',
            }),
          ),
          h('button', { type: 'button', class: 'btn btn--md btn--primary fulfillment-ship-btn', 'data-action': 'ship-order' }, '发货并通知买家'),
        ),
  );
}

function shippingCard(order) {
  const tone = order.status === 'refunded' ? 'danger' : order.status === 'done' ? 'success' : 'accent';
  const label = order.statusLabel || ORDER_STATUS_LABEL[order.status] || order.status;
  return h(
    'article',
    {
      class: 'fulfillment-card fulfillment-card--shipping',
      'data-role': 'shipping-card',
      'data-order-id': order.id,
      'data-status': order.status,
      'data-production-ready': order.productionReady ? '1' : '0',
    },
    h(
      'header',
      { class: 'fulfillment-card__head' },
      h(
        'div',
        { class: 'fulfillment-card__ident' },
        h('strong', { class: 'fulfillment-card__id' }, '订单 ' + order.id),
        h('span', { class: 'fulfillment-card__time' }, '下单 ' + formatDateTime(order.createdAt) + ' · 实付 ' + formatCents(order.totalCents)),
      ),
      h(
        'div',
        { class: 'fulfillment-card__tags' },
        tag(label, tone),
        order.productionReady ? tag('工厂已完工入库', 'success') : tag('生产未就绪', 'muted'),
        order.afterSaleBadge ? tag(order.afterSaleBadge, order.activeAfterSale ? 'warning' : 'muted') : null,
      ),
    ),
    h(
      'div',
      { class: 'fulfillment-card__grid' },
      h(
        'div',
        { class: 'fulfillment-card__col' },
        buyerBlock(order),
        kv('物流', order.carrier || order.trackingNo ? (order.carrier || '商家发货') + ' ' + (order.trackingNo || '') : '尚未发货'),
        order.shippedAt ? kv('发货时间', formatDateTime(order.shippedAt)) : null,
        order.receivedAt ? kv('确认收货', formatDateTime(order.receivedAt)) : kv('买家确认状态', order.status === 'done' ? '已确认收货' : order.status === 'refunded' ? '已退款（演示）' : '待买家确认收货'),
      ),
      h(
        'div',
        { class: 'fulfillment-card__col' },
        itemsNode(order),
        h('p', { class: 'fulfillment-total' }, '共 ' + order.itemsCount + ' 件 · 实付 ', h('strong', null, formatCents(order.totalCents))),
      ),
    ),
    h('p', { class: 'fulfillment-subhead' }, '订单时间线'),
    timelineNode(order.timeline, 'order-timeline'),
  );
}

function afterSaleCard(item) {
  const typeLabel = item.typeLabel || AFTER_SALE_TYPES[item.type] || item.type;
  const statusLabel = item.statusLabel || AFTER_SALE_STATUS[item.status] || item.status;
  const order = item.order || {};
  const auto = item.decidedBy === 'system';
  const orderSla = order.sla || {};
  const orderSlaPolicy = orderSla.policy || {};
  const pendingLimitMs = Number(orderSlaPolicy.PENDING_AUTO_APPROVE_MS) || 24 * 3600000;
  const returnLimitMs = Number(orderSlaPolicy.RETURN_AUTO_CONFIRM_MS) || 48 * 3600000;
  const pendingHours = Math.round(pendingLimitMs / 3600000);
  const returnHours = Math.round(returnLimitMs / 3600000);
  const nowAt = Number(orderSla.now) || Date.now();
  const orderUsage = order.afterSaleUsage
    || { used: Array.isArray(order.afterSales) ? order.afterSales.length : 0, max: Number(order.afterSaleMaxApplies) || 3, remaining: 0 };
  let slaNode = null;
  if (item.status === 'pending') {
    const requestedAt = Number(item.requestedAt) || nowAt;
    const elapsed = Math.max(0, nowAt - requestedAt);
    const overdue = nowAt > requestedAt + pendingLimitMs;
    slaNode = h(
      'p',
      { class: 'fulfillment-sla' + (overdue ? ' is-overdue' : ''), 'data-role': 'after-sale-sla', 'data-overdue': overdue ? '1' : '0' },
      overdue
        ? '⚠ SLA 已超时：待商家处理已等待 ' + formatDurationMs(elapsed) + '（超过 ' + pendingHours + ' 小时），平台将自动同意（仅退款自动退款；退货退款转待买家寄回）。'
        : 'SLA：待商家处理已等待 ' + formatDurationMs(elapsed) + ' / ' + pendingHours + ' 小时；剩余 ' + formatDurationMs(Math.max(0, requestedAt + pendingLimitMs - nowAt)) + '。超过 ' + pendingHours + ' 小时未处理平台将自动同意（仅退款自动退款；退货退款转待买家寄回）。',
    );
  } else if (item.status === 'returning') {
    const returnedAt = Number(item.returnedAt) || Number(item.requestedAt) || nowAt;
    const elapsed = Math.max(0, nowAt - returnedAt);
    const overdue = nowAt > returnedAt + returnLimitMs;
    slaNode = h(
      'p',
      { class: 'fulfillment-sla' + (overdue ? ' is-overdue' : ''), 'data-role': 'after-sale-sla', 'data-overdue': overdue ? '1' : '0' },
      overdue
        ? '⚠ SLA 已超时：待商家收货已等待 ' + formatDurationMs(elapsed) + '（超过 ' + returnHours + ' 小时），平台将自动确认收货并退款。'
        : 'SLA：待商家收货已等待 ' + formatDurationMs(elapsed) + ' / ' + returnHours + ' 小时；剩余 ' + formatDurationMs(Math.max(0, returnedAt + returnLimitMs - nowAt)) + '。超过 ' + returnHours + ' 小时未确认平台将自动确认收货并退款。',
    );
  } else if (item.status === 'approved') {
    slaNode = h(
      'p',
      { class: 'fulfillment-sla', 'data-role': 'after-sale-sla', 'data-overdue': '0' },
      auto
        ? '平台自动处理：商家超过 ' + pendingHours + ' 小时未处理，系统已自动同意退货退款；等待买家寄回（不计商家 SLA）。买家寄回后超过 ' + returnHours + ' 小时未确认，平台将自动确认并退款。'
        : '等待买家寄回（不计商家 SLA）。买家寄回后超过 ' + returnHours + ' 小时未确认收货，平台将自动确认并退款。',
    );
  }
  const noteText =
    item.status === 'rejected'
      ? '拒绝原因：' + (item.decisionNote || '—')
      : item.decisionNote
        ? '商家备注：' + item.decisionNote
        : '';
  let actionArea = null;
  if (item.status === 'pending') {
    actionArea = h(
      'div',
      { class: 'fulfillment-decision', 'data-role': 'after-sale-decision' },
      h(
        'label',
        { class: 'fulfillment-field fulfillment-field--wide' },
        h('span', { class: 'fulfillment-field__label' }, '处理备注 / 拒绝原因'),
        h('input', {
          class: 'input',
          type: 'text',
          maxlength: '200',
          'data-role': 'after-sale-note',
          'data-field': 'decision-note',
          placeholder: '同意可不填；拒绝必填（至少 2 个字）',
          'aria-label': '处理备注或拒绝原因（售后单 ' + item.id + '）',
          autocomplete: 'off',
        }),
      ),
      h(
        'div',
        { class: 'fulfillment-decision__actions' },
        h(
          'button',
          { type: 'button', class: 'btn btn--md btn--primary', 'data-action': 'approve-after-sale' },
          item.type === 'refund' ? '同意退款' : '同意退货退款',
        ),
        h('button', { type: 'button', class: 'btn btn--md btn--ghost fulfillment-reject-btn', 'data-action': 'reject-after-sale' }, '拒绝申请'),
      ),
    );
  } else if (item.status === 'approved') {
    actionArea = h(
      'p',
      { class: 'notice notice--muted fulfillment-after-sale-wait', 'data-role': 'after-sale-wait' },
      auto ? '平台已自动同意退货退款（商家超过 ' + pendingHours + ' 小时未处理），等待买家寄回商品' : '已同意退货退款，等待买家寄回商品',
    );
  } else if (item.status === 'returning') {
    actionArea = h(
      'div',
      { class: 'fulfillment-return', 'data-role': 'after-sale-returning' },
      h(
        'p',
        { class: 'fulfillment-return__info' },
        '买家已寄回：' + (item.returnCarrier || '—') + ' ' + (item.returnTrackingNo || '—') + ' · ' + formatDateTime(item.returnedAt),
      ),
      h('button', { type: 'button', class: 'btn btn--md btn--primary', 'data-action': 'confirm-return-refund' }, '确认收货并退款'),
    );
  } else if (item.status === 'refunded') {
    actionArea = h(
      'p',
      { class: 'notice notice--muted fulfillment-after-sale-done', 'data-role': 'after-sale-done' },
      (auto ? '退款已完成（演示）· 平台自动处理（商家超时未处理 / 未确认）' : '退款已完成（演示）')
        + (item.stockRestored ? ' · 库存已回补' : '')
        + (item.restoreApprox || (item.stockRestoreInfo && item.stockRestoreInfo.restoreApprox)
          ? ' · 旧多批订单：批次回补为近似口径' + ((item.stockRestoreNeedsManual || (item.stockRestoreInfo && item.stockRestoreInfo.stockRestoreNeedsManual)) ? '（含需人工核对项）' : '')
          : (item.stockRestoreNeedsManual || (item.stockRestoreInfo && item.stockRestoreInfo.stockRestoreNeedsManual)) ? ' · 批次回补需人工核对' : '')
        + (item.dealEventsRolledBack ? ' · 成交/销量已回滚' : ''),
      h('span', { 'data-role': 'after-sale-side-effect-flags', hidden: true }, JSON.stringify({
        stockRestored: item.stockRestored === true,
        dealEventsRolledBack: item.dealEventsRolledBack === true,
        salesRolledBack: item.salesRolledBack === true,
        restoreApprox: item.restoreApprox === true || Boolean(item.stockRestoreInfo && item.stockRestoreInfo.restoreApprox),
        stockRestoreNeedsManual: item.stockRestoreNeedsManual === true || Boolean(item.stockRestoreInfo && item.stockRestoreInfo.stockRestoreNeedsManual),
      })),
    );
  } else if (item.status === 'rejected') {
    actionArea = h('p', { class: 'notice notice--muted fulfillment-after-sale-history', 'data-role': 'after-sale-history' }, '商家已拒绝，主订单状态保持不变；买家仍在窗口内时可重新申请');
  }
  return h(
    'article',
    {
      class: 'fulfillment-card fulfillment-card--after-sale',
      'data-role': 'after-sale-card',
      'data-order-id': item.orderId,
      'data-order-key': item.orderKey || '',
      'data-after-sale-id': item.id,
      'data-status': item.status,
    },
    h(
      'header',
      { class: 'fulfillment-card__head' },
      h(
        'div',
        { class: 'fulfillment-card__ident' },
        h('strong', { class: 'fulfillment-card__id' }, '售后单 ' + item.id),
        h('span', { class: 'fulfillment-card__time' }, '申请 ' + formatDateTime(item.requestedAt) + ' · 订单 ' + item.orderId),
      ),
      h(
        'div',
        { class: 'fulfillment-card__tags' },
        tag(typeLabel, 'brand'),
        tag(statusLabel, AFTER_SALE_TONE[item.status] || 'muted'),
        auto ? tag('平台自动处理', 'info') : null,
      ),
    ),
    h(
      'div',
      { class: 'fulfillment-card__grid' },
      h(
        'div',
        { class: 'fulfillment-card__col' },
        buyerBlock({ buyer: item.buyer || { nickname: '—', phoneMasked: '' }, receiver: item.receiver || { name: '—', phoneMasked: '', address: '—' } }),
        kv('原订单状态', (item.orderStatusLabel || item.orderStatus || '—') + (item.orderStatus === 'paid' ? '（有处理中售后，暂不能发货）' : '')),
        kv('售后申请次数', '已用 ' + orderUsage.used + ' / ' + orderUsage.max + ' 次（剩余 ' + orderUsage.remaining + ' 次）'),
        kv('售后原因', item.reason || '—'),
        noteText ? kv(item.status === 'rejected' ? '拒绝原因' : '商家备注', item.decisionNote || '—') : null,
        item.returnCarrier || item.returnTrackingNo
          ? kv('退货物流', (item.returnCarrier || '—') + ' ' + (item.returnTrackingNo || '') + (item.returnedAt ? ' · ' + formatDateTime(item.returnedAt) : ''))
          : null,
      ),
      h(
        'div',
        { class: 'fulfillment-card__col' },
        itemsNode(order),
        h(
          'p',
          { class: 'fulfillment-total' },
          '订单金额 ' + formatCents(order.totalCents || 0) + ' · 本次退款（全额）',
          h('strong', null, ' ' + formatCents(item.amountCents || 0)),
        ),
      ),
    ),
    slaNode,
    h('p', { class: 'fulfillment-subhead' }, '售后进度时间线'),
    eventsTimeline(item.events),
    actionArea,
  );
}

export function render() {
  return h(
    'div',
    { class: 'page__content fulfillment-page', 'data-role': 'fulfillment-page' },
    h(
      'header',
      { class: 'fulfillment-head' },
      h(
        'div',
        { class: 'fulfillment-head__main' },
        h('h1', { class: 'page__title' }, '订单履约与售后'),
        h(
          'p',
          { class: 'fulfillment-lead' },
          '工厂 / 商家工作台：查看买家新订单与通知、发货、审核售后并退款。演示环境不接入真实物流与资金，退款 / 库存回补均为本地演示记账。',
        ),
      ),
      h(
        'div',
        { class: 'fulfillment-head__actions' },
        h('a', { class: 'btn btn--sm btn--secondary', href: '#/factory', 'data-action': 'back-factory' }, '← 返回生产端'),
        h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'fulfillment-refresh' }, '刷新'),
      ),
    ),
    h('div', { class: 'block-error fulfillment-error', 'data-role': 'fulfillment-error', role: 'alert', hidden: true }),
    h('section', { class: 'fulfillment-stats', 'data-role': 'fulfillment-stats', 'aria-label': '履约与售后统计' }, renderStatCards(null)),
    h(
      'section',
      { class: 'fulfillment-panel fulfillment-reputation', 'data-role': 'fulfillment-reputation', 'aria-label': '商家平台服务评分' },
      h('p', { class: 'fulfillment-loading' }, '正在加载商家服务评分…'),
    ),
    h('section', { class: 'fulfillment-panel fulfillment-notifications', 'data-role': 'fulfillment-notifications', 'aria-label': '消息通知' }),
    h(
      'section',
      { class: 'fulfillment-panel', 'aria-label': '待发货订单' },
      h(
        'div',
        { class: 'fulfillment-panel__head' },
        h('h2', { class: 'fulfillment-panel__title' }, '📦 待发货'),
        h('span', { class: 'fulfillment-panel__count', 'data-role': 'pending-count' }, '加载中…'),
      ),
      h('div', { class: 'fulfillment-list', 'data-role': 'pending-ship-list' }, h('p', { class: 'fulfillment-loading' }, '正在加载待发货订单…')),
    ),
    h(
      'section',
      { class: 'fulfillment-panel', 'aria-label': '运输中、已完成与已退款订单' },
      h(
        'div',
        { class: 'fulfillment-panel__head' },
        h('h2', { class: 'fulfillment-panel__title' }, '🚚 运输中 / 已完成 / 已退款'),
        h('span', { class: 'fulfillment-panel__count', 'data-role': 'shipping-count' }, '加载中…'),
      ),
      h('div', { class: 'fulfillment-list', 'data-role': 'shipping-list' }, h('p', { class: 'fulfillment-loading' }, '正在加载配送与完成记录…')),
    ),
    h(
      'section',
      { class: 'fulfillment-panel', 'aria-label': '售后处理' },
      h(
        'div',
        { class: 'fulfillment-panel__head' },
        h('h2', { class: 'fulfillment-panel__title' }, '🛠️ 售后处理'),
        h('span', { class: 'fulfillment-panel__count', 'data-role': 'after-sale-count' }, '加载中…'),
      ),
      h('div', { class: 'fulfillment-list', 'data-role': 'after-sale-list' }, h('p', { class: 'fulfillment-loading' }, '正在加载售后申请…')),
    ),
  );
}

export function mount(el, params = {}, ctx = {}) {
  const apiRef = ctx.api || api;
  const page = qs('.fulfillment-page', el) || el;
  const offs = [];
  let disposed = false;
  let busy = false;
  let data = null;
  let lastWarnedId = '';

  const part = (role) => qs('[data-role="' + role + '"]', page);

  const showLoadError = (message) => {
    const host = part('fulfillment-error');
    if (!host) return;
    clear(host);
    host.hidden = !message;
    if (!message) return;
    host.appendChild(h('span', null, message));
    host.appendChild(h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'fulfillment-refresh' }, '重试'));
  };

  const showEmpty = (host, icon, title, desc) => {
    clear(host);
    host.appendChild(emptyState.render({ icon, title, desc }));
  };

  const paintStats = (stats) => {
    const host = part('fulfillment-stats');
    if (!host) return;
    clear(host);
    for (const node of renderStatCards(stats)) host.appendChild(node);
  };

  const paintNotifications = () => {
    const host = part('fulfillment-notifications');
    if (!host) return;
    clear(host);
    const list = Array.isArray(data.notifications) ? data.notifications : [];
    const unread = Number(data.unreadCount) || 0;
    host.appendChild(
      h(
        'div',
        { class: 'fulfillment-notifications__head' },
        h(
          'div',
          { class: 'fulfillment-notifications__title' },
          h('h2', { class: 'fulfillment-panel__title' }, '🔔 消息通知'),
          h(
            'span',
            { class: 'fulfillment-notifications__unread' + (unread > 0 ? ' has-unread' : ''), 'data-role': 'fulfillment-unread', 'data-unread-count': String(unread) },
            unread > 0 ? '未读 ' + unread : '已全部已读',
          ),
        ),
        h(
          'button',
          { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'fulfillment-read-all', disabled: unread === 0 },
          '全部标为已读',
        ),
      ),
    );
    if (!list.length) {
      host.appendChild(h('p', { class: 'fulfillment-notifications__empty' }, '暂无通知。买家下单、申请售后、寄回商品后会在这里提醒你。'));
      return;
    }
    host.appendChild(
      h(
        'ul',
        { class: 'fulfillment-notifications__list', 'data-role': 'fulfillment-notification-list' },
        list.slice(0, 30).map((item) =>
          h(
            'li',
            { class: 'fulfillment-notifications__row' },
            h(
              'button',
              {
                type: 'button',
                class: 'fulfillment-notifications__item' + (item.read ? '' : ' is-unread'),
                'data-action': 'fulfillment-notification-open',
                'data-notification-id': item.id,
                'data-order-id': item.orderId || '',
                'data-read': item.read ? '1' : '0',
              },
              h('span', { class: 'fulfillment-notifications__dot', 'aria-hidden': 'true' }),
              h(
                'span',
                { class: 'fulfillment-notifications__content' },
                h('span', { class: 'fulfillment-notifications__item-title' }, item.title),
                h('span', { class: 'fulfillment-notifications__item-body' }, item.body),
              ),
              h('span', { class: 'fulfillment-notifications__time' }, formatDateTime(item.createdAt)),
            ),
          ),
        ),
      ),
    );
  };

  /** 激励纠偏 §1.2：商家平台服务分卡（分数 / 不同用户数 / 扣分原因 / 未确认提醒数） */
  const paintReputation = (repInput) => {
    const host = part('fulfillment-reputation');
    if (!host) return;
    clear(host);
    const rep = repInput && typeof repInput === 'object' ? repInput : {};
    const score = Number.isFinite(Number(rep.serviceScore)) ? Number(rep.serviceScore) : 100;
    const scoreTone = score >= 90 ? 'good' : score >= 75 ? 'warn' : 'danger';
    const deductions = Array.isArray(rep.deductions) ? rep.deductions : [];
    const policy = rep.policy || {};
    const slaH = policy.slaHours || policy.sla || { PENDING_AUTO_APPROVE: 24, RETURN_AUTO_CONFIRM: 48, SHIPPING_DELAY: 48 };
    append(
      host,
      [
      h(
        'div',
        { class: 'fulfillment-reputation__main' },
        h(
          'div',
          { class: 'fulfillment-reputation__score-box' },
          h('span', { class: 'fulfillment-reputation__score-label' }, '商家平台服务分'),
          h(
            'span',
            { class: 'fulfillment-reputation__score fulfillment-reputation__score--' + scoreTone, 'data-role': 'reputation-score', 'data-score': String(score) },
            String(score),
          ),
          h('span', { class: 'fulfillment-reputation__unit' }, '/ 100 · ' + (rep.statusLabel || '—')),
        ),
        h(
          'div',
          { class: 'fulfillment-reputation__facts' },
          kv('初始分', (Number(rep.initialScore) || 100) + ' 分'),
          kv('已累计不同用户', h('span', { 'data-role': 'reputation-buyers' }, String(Number(rep.distinctBuyersCount) || 0) + ' 位')),
          kv('已扣分', h('span', { 'data-role': 'reputation-deducted' }, String(Number(rep.totalDeducted) || 0) + ' 分（' + (Number(rep.deductionsCount) || 0) + ' 次）')),
          kv('未确认提醒', String(Number(rep.pendingWarningCount) || 0) + ' 条'),
        ),
      ),
      h(
        'p',
        { class: 'fulfillment-reputation__policy' },
        '评分规则：售后被商家拒绝，或商家拖延超时（发货超 ' + slaH.SHIPPING_DELAY + ' 小时未发 / 售后待处理超 ' + slaH.PENDING_AUTO_APPROVE
          + ' 小时 / 退货寄回后超 ' + slaH.RETURN_AUTO_CONFIRM + ' 小时未确认）都会记录；按买家去重（每位不同用户计 1 次），每累计 3 位不同用户扣 10 分（最低 0 分）；超时将由平台自动处理并通知双方。',
      ),
      h(
        'div',
        { class: 'fulfillment-reputation__reasons', 'data-role': 'reputation-reasons' },
        deductions.length
          ? deductions
              .slice()
              .reverse()
              .map((d) =>
                h(
                  'p',
                  { class: 'fulfillment-reputation__reason', 'data-reason-tier': String(d.tier) },
                  '· ' + formatDateTime(d.at) + '：' + (d.reason || '')
                    + (Array.isArray(d.buyerRefs) && d.buyerRefs.length ? '（涉及买家：' + d.buyerRefs.join('、') + '）' : ''),
                ),
              )
          : h('p', { class: 'fulfillment-reputation__reason fulfillment-reputation__reason--none' }, '暂无扣分记录，请继续保持规范履约与售后处理。'),
      ),
      ],
    );
  };

  /** 弹窗提醒：存在未确认的 pendingWarning 时，在加载 / 刷新时提醒商家规范操作；确认后 ack 掉，不再重复弹 */
  const warnReputation = (repInput) => {
    const rep = repInput && typeof repInput === 'object' ? repInput : {};
    const warning = rep.pendingWarning;
    if (!warning || !warning.id) {
      if (!warning) lastWarnedId = '';
      return;
    }
    if (warning.id === lastWarnedId) return;
    lastWarnedId = warning.id;
    const content = h(
      'div',
      { class: 'fulfillment-warning', 'data-role': 'merchant-warning-modal', 'data-warning-id': warning.id },
      h('p', { class: 'fulfillment-warning__message', 'data-role': 'merchant-warning-message' }, warning.message || ''),
      h(
        'p',
        null,
        '当前平台服务分：' + (rep.serviceScore === undefined ? '—' : rep.serviceScore) + ' / ' + (Number(rep.initialScore) || 100)
          + '（' + (rep.statusLabel || '—') + '）；已累计 ' + (Number(rep.distinctBuyersCount) || 0) + ' 位不同用户售后拒绝/超时。',
      ),
      h(
        'p',
        { class: 'notice notice--warning' },
        '请规范售后处理：待处理申请请尽快审核，买家寄回后请及时确认收货；超时将被平台自动同意 / 退款，并继续影响服务评分；发货超 48 小时同样记商家延迟。',
      ),
    );
    modal.open({
      title: '商家服务分提醒',
      content,
      confirmText: '我已知悉，将规范操作',
      hideCancel: true,
      onConfirm: async (dialog) => {
        try {
          if (typeof apiRef.acknowledgeMerchantWarning !== 'function') return true;
          const result = await apiRef.acknowledgeMerchantWarning(warning.id);
          if (!result || !result.ok) {
            const message = (result && result.error && result.error.message) || '确认提醒失败，请稍后重试';
            dialog.setError(message);
            toast.error(message);
            return false;
          }
          toast.success('已确认服务分提醒，将规范操作');
          await load();
          return true;
        } catch (error) {
          const message = '确认提醒失败：' + ((error && error.message) || '未知错误');
          dialog.setError(message);
          toast.error(message);
          return false;
        }
      },
    });
  };

  const paint = (next) => {
    data = next;
    paintStats(next.stats);
    paintNotifications();
    const pendingHost = part('pending-ship-list');
    const pending = Array.isArray(next.pendingShip) ? next.pendingShip : [];
    if (part('pending-count')) part('pending-count').textContent = '待发货 ' + pending.length + ' 单';
    if (pendingHost) {
      if (!pending.length) showEmpty(pendingHost, '📦', '暂无待发货订单', '买家下单后，新订单与未读通知会出现在这里。');
      else {
        clear(pendingHost);
        for (const order of pending) pendingHost.appendChild(pendingShipCard(order));
      }
    }
    const shippingHost = part('shipping-list');
    const shipping = [...(next.inTransit || []), ...(next.completed || []), ...(next.refunded || [])];
    if (part('shipping-count')) part('shipping-count').textContent = '运输中 ' + (next.inTransit || []).length + ' · 已完成 ' + (next.completed || []).length + ' · 已退款 ' + (next.refunded || []).length;
    if (shippingHost) {
      if (!shipping.length) showEmpty(shippingHost, '🚚', '暂无配送或完成记录', '发货后订单会进入「运输中」，买家确认收货后进入「已完成」。');
      else {
        clear(shippingHost);
        for (const order of shipping) shippingHost.appendChild(shippingCard(order));
      }
    }
    const afterSaleHost = part('after-sale-list');
    const afterSales = Array.isArray(next.afterSales) ? next.afterSales : [];
    if (part('after-sale-count')) {
      part('after-sale-count').textContent = '待处理 ' + ((next.stats && next.stats.afterSalePending) || 0) + ' · 待收货 ' + ((next.stats && next.stats.afterSaleReturning) || 0);
    }
    if (afterSaleHost) {
      if (!afterSales.length) showEmpty(afterSaleHost, '🛠️', '暂无售后申请', '买家提交仅退款或退货退款申请后，会在这里出现并等待处理。');
      else {
        clear(afterSaleHost);
        for (const item of afterSales) afterSaleHost.appendChild(afterSaleCard(item));
      }
    }
    paintReputation(next.reputation);
    warnReputation(next.reputation);
  };

  const load = async () => {
    try {
      const result = await apiRef.getFulfillmentOrders();
      if (disposed) return false;
      if (!result || !result.ok) {
        const message = (result && result.error && result.error.message) || '履约数据加载失败，请重试';
        showLoadError(message);
        toast.error(message);
        return false;
      }
      showLoadError('');
      paint(result.data);
      return true;
    } catch (error) {
      if (disposed) return false;
      const message = '履约数据加载失败：' + ((error && error.message) || '未知错误');
      showLoadError(message);
      toast.error(message);
      return false;
    }
  };

  const withBusy = async (button, fn) => {
    if (busy) return;
    busy = true;
    if (button) {
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
    }
    try {
      await fn();
    } catch (error) {
      toast.error('操作失败：' + ((error && error.message) || '未知错误'));
    } finally {
      busy = false;
      if (button && button.isConnected) {
        button.disabled = false;
        button.removeAttribute('aria-busy');
      }
    }
  };

  const scrollToOrder = (orderId) => {
    if (!orderId) return;
    const target = qsa('[data-order-id]', page).find((node) => node.dataset.orderId === orderId);
    if (!target) return;
    target.classList.add('is-flash');
    try {
      target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    } catch (error) {
      /* 忽略 */
    }
  };

  offs.push(
    on(page, 'click', async (event) => {
      const target = event.target;
      if (!target || !target.closest) return undefined;

      if (target.closest('[data-action="fulfillment-refresh"]')) {
        const button = target.closest('[data-action="fulfillment-refresh"]');
        return withBusy(button, async () => {
          lastWarnedId = '';
          const ok = await load();
          if (ok) toast.success('已刷新履约数据');
        });
      }

      if (target.closest('[data-action="fulfillment-read-all"]')) {
        const button = target.closest('[data-action="fulfillment-read-all"]');
        return withBusy(button, async () => {
          const result = await apiRef.markNotificationsRead();
          if (!result || !result.ok) {
            toast.error((result && result.error && result.error.message) || '标记已读失败');
            return;
          }
          await load();
          toast.success('已全部标为已读');
        });
      }

      const noticeButton = target.closest('[data-action="fulfillment-notification-open"]');
      if (noticeButton) {
        return withBusy(noticeButton, async () => {
          const notificationId = noticeButton.dataset.notificationId || '';
          const orderId = noticeButton.dataset.orderId || '';
          const item = data && Array.isArray(data.notifications) ? data.notifications.find((entry) => entry.id === notificationId) : null;
          if (item && !item.read) {
            const result = await apiRef.markNotificationsRead([notificationId]);
            if (!result || !result.ok) {
              toast.error((result && result.error && result.error.message) || '标记已读失败');
              return;
            }
            await load();
          }
          scrollToOrder(orderId);
        });
      }

      const shipButton = target.closest('[data-action="ship-order"]');
      if (shipButton) {
        const card = shipButton.closest('[data-role="pending-ship-card"]');
        if (!card) return undefined;
        return withBusy(shipButton, async () => {
          const orderId = card.dataset.orderId || '';
          const orderKey = card.dataset.orderKey || '';
          const carrierInput = qs('[data-field="carrier"]', card);
          const trackingInput = qs('[data-field="trackingNo"]', card);
          const result = await apiRef.shipOrder({
            orderId,
            orderKey,
            carrier: carrierInput ? carrierInput.value : '',
            trackingNo: trackingInput ? trackingInput.value : '',
          });
          if (!result || !result.ok) {
            toast.error((result && result.error && result.error.message) || '发货失败，请重试');
            return;
          }
          toast.success((result.data && result.data.message) || '已发货并通知买家');
          await load();
        });
      }

      const decideButton = target.closest('[data-action="approve-after-sale"]') || target.closest('[data-action="reject-after-sale"]');
      if (decideButton) {
        const card = decideButton.closest('[data-role="after-sale-card"]');
        if (!card) return undefined;
        const approve = decideButton.dataset.action === 'approve-after-sale';
        return withBusy(decideButton, async () => {
          const orderId = card.dataset.orderId || '';
          const orderKey = card.dataset.orderKey || '';
          const afterSaleId = card.dataset.afterSaleId || '';
          const noteInput = qs('[data-role="after-sale-note"]', card);
          const note = String((noteInput && noteInput.value) || '').trim();
          if (!approve && note.length < 2) {
            if (noteInput) {
              noteInput.classList.add('is-invalid');
              try {
                noteInput.focus();
              } catch (error) {
                /* 忽略 */
              }
            }
            toast.error('拒绝售后必须填写原因（至少 2 个字）');
            return;
          }
          const result = await apiRef.decideAfterSale({ orderId, orderKey, afterSaleId, approve, note });
          if (!result || !result.ok) {
            toast.error((result && result.error && result.error.message) || '处理售后失败，请重试');
            return;
          }
          toast.success((result.data && result.data.message) || (approve ? '已同意售后申请' : '已拒绝售后申请'));
          await load();
        });
      }

      const confirmReturnButton = target.closest('[data-action="confirm-return-refund"]');
      if (confirmReturnButton) {
        const card = confirmReturnButton.closest('[data-role="after-sale-card"]');
        if (!card) return undefined;
        return withBusy(confirmReturnButton, async () => {
          const result = await apiRef.confirmAfterSaleReturn({
            orderId: card.dataset.orderId || '',
            orderKey: card.dataset.orderKey || '',
            afterSaleId: card.dataset.afterSaleId || '',
          });
          if (!result || !result.ok) {
            toast.error((result && result.error && result.error.message) || '确认收货退款失败，请重试');
            return;
          }
          toast.success((result.data && result.data.message) || '已确认收货并退款（演示）');
          await load();
        });
      }

      return undefined;
    }),
  );

  void load();

  return () => {
    disposed = true;
    for (const off of offs) if (typeof off === 'function') off();
  };
}

export default { render, mount };
