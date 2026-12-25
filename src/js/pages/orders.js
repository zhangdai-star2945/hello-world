/**
 * 页面 · 订单列表 page-orders（#/orders，需登录）
 * 文件：src/js/pages/orders.js｜归属：CR-02 子代理 H（交易与会员）｜query：status / focus
 *
 * 结构（docs/08 §3.5）：① 标题 ② 消息通知条（制度C：未读 / 全部已读 / 点击定位订单）
 *   ③ 状态分栏（6 项 + 数量角标，与 URL status 同步）
 *   ④ 订单卡（店铺名 / 订单号 / 下单时间 / 状态标签 + 售后徽标 / 商品行 / 金额 / 按状态出现的操作按钮 / 售后进度面板）
 *   ⑤ 明细展开区 ⑥ 空态 ⑦ 骨架屏 ⑧ 物流 / 付款 / 取消 / 确认收货 / 售后申请 / 退货物流 / 撤销售后 Modal
 *
 * 冻结钩子（不得改名或删除）：.order-card、[data-role="order-card"]、[data-role="order-status"]、
 *   [data-action="filter-status"]、[data-action="toggle-detail"]、[data-action="buy-again"]、
 *   [data-role="empty-state"]、文案「配送中」「已完成」（.qa/probe.mjs 直接断言）
 *   RUL-21：状态标签一律取 ORDER_STATUS_LABEL（含「配送中」），不得写成「待收货」。
 *   RUL-22：状态流转只走 api.updateOrderStatus({ orderId, action })（action ∈ pay / cancel / confirm），
 *     角标一律用返回的 stats 刷新，不自己数。
 * 制度C：售后申请 / 退货物流 / 撤销走 mock-api 的 applyAfterSale / submitAfterSaleReturn / cancelAfterSaleRequest；
 *   卡片徽标、按钮显隐与面板全部由纯函数 core/order-after-sale.js 派生（API 仍做严格校验）。
 */

import {
  AFTER_SALE_NOTICE,
  MESSAGES,
  ORDER_FILTERS,
  ORDER_ROW_ACTION_LABELS,
  orderBadgeCount,
  orderRowActions,
} from '../core/constants.js';
import {
  AFTER_SALE_LIMITS,
  AFTER_SALE_REASONS,
  AFTER_SALE_STATUS,
  AFTER_SALE_TYPES,
  afterSaleActionLabel,
  afterSaleApplyUsage,
  orderAfterSaleSummary,
} from '../core/order-after-sale.js';
import { calcLineTotalCents, formatCents } from '../core/money.js';
import { paymentViewOf } from '../core/payment.js';
import { h, qs, qsa, on, clear, append } from '../core/dom.js';
import api from '../api/mock-api.js';
import toast from '../components/toast.js';
import modal from '../components/modal.js';
import emptyState from '../components/empty-state.js';
import orderStatusTag from '../components/order-status-tag.js';
import skeleton from '../components/skeleton.js';
import tabs from '../components/tabs.js';

const ACTION_CLASS = {
  pay: 'btn btn--sm btn--primary',
  cancel: 'btn btn--sm btn--secondary',
  logistics: 'btn btn--sm btn--secondary',
  confirm: 'btn btn--sm btn--primary',
  'buy-again': 'btn btn--sm btn--secondary',
  review: 'btn btn--sm btn--secondary',
  'after-sale': 'btn btn--sm btn--secondary',
};

const ACTION_HOOK = {
  pay: 'pay-order',
  cancel: 'cancel-order',
  logistics: 'view-logistics',
  confirm: 'confirm-receive',
  'buy-again': 'buy-again',
  review: 'review-order',
  'after-sale': 'apply-after-sale',
};

const NOTICE_PREVIEW_LIMIT = 8;
const pad2 = (value) => String(value).padStart(2, '0');

/** 下单 / 付款时间：yyyy-MM-dd HH:mm（E §3.5.6） */
function formatDateTime(timestamp) {
  const date = new Date(Number(timestamp) || Date.now());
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

function normalizeStatus(value) {
  const key = String(value || '');
  return ORDER_FILTERS.some((filter) => filter.key === key) ? key : 'all';
}

function lineTotalOf(item) {
  return item && item.lineTotalCents ? item.lineTotalCents : calcLineTotalCents(item);
}

function renderOrderLine(item) {
  return h(
    'li',
    { class: 'order-line', 'data-role': 'order-line', dataset: { productId: item.productId } },
    h('span', { class: 'order-line__thumb', 'aria-hidden': 'true' }, item.emoji || '🛍️'),
    h(
      'div',
      { class: 'order-line__info' },
      h('h3', { class: 'order-line__title' }, item.title),
      h('p', { class: 'order-line__spec' }, MESSAGES.review.specPrefix + (item.specLabel || '')),
    ),
    h('span', { class: 'order-line__qty' }, '×' + item.qty),
    h('span', { class: 'order-line__price' }, formatCents(lineTotalOf(item))),
  );
}

/** 售后进度面板（展开后显示最新一条售后单的事实与事件时间线） */
function renderAfterSalePanel(order, summary) {
  const record = summary.latest;
  if (!record) return null;
  const typeLabel = AFTER_SALE_TYPES[record.type] || record.type;
  const statusLabel = AFTER_SALE_STATUS[record.status] || record.status;
  const events = Array.isArray(record.events) ? record.events : [];
  const autoProcessed = record.decidedBy === 'system';
  const sla = summary.sla || {};
  const pendingHours = Math.round(((sla.policy && sla.policy.PENDING_AUTO_APPROVE_MS) || 24 * 3600000) / 3600000);
  const returnHours = Math.round(((sla.policy && sla.policy.RETURN_AUTO_CONFIRM_MS) || 48 * 3600000) / 3600000);
  let slaText = '';
  if (record.status === 'pending') {
    slaText = '已提交申请，待商家处理（演示）· 已等待 ' + formatDurationMs(sla.pendingElapsedMs)
      + (sla.pendingOverdue ? '，已超过 ' + pendingHours + ' 小时未处理，平台将自动同意' : '；商家超过 ' + pendingHours + ' 小时未处理，平台将自动同意');
  } else if (record.status === 'returning') {
    slaText = '已寄回，待商家收货退款（演示）· 已等待 ' + formatDurationMs(sla.returnElapsedMs)
      + (sla.returnOverdue ? '，已超过 ' + returnHours + ' 小时未确认，平台将自动确认并退款' : '；商家超过 ' + returnHours + ' 小时未确认收货，平台将自动确认并退款');
  }
  return h(
    'div',
    {
      class: 'after-sale-panel',
      'data-role': 'after-sale-panel',
      'data-after-sale-id': record.id,
      'data-status': record.status,
      hidden: true,
    },
    h(
      'div',
      { class: 'after-sale-panel__head' },
      h('strong', null, '售后进度 · ' + typeLabel),
      h(
        'span',
        { class: 'after-sale-panel__tags' },
        autoProcessed ? h('span', { class: 'after-sale-panel__auto', 'data-role': 'after-sale-auto-tag' }, '平台自动处理') : null,
        h('span', { class: 'after-sale-panel__status after-sale-panel__status--' + record.status }, statusLabel),
      ),
    ),
    h('p', { class: 'after-sale-panel__meta' }, '售后单号 ' + record.id + ' · 申请时间 ' + formatDateTime(record.requestedAt) + ' · 该订单第 ' + summary.usedCount + ' / ' + summary.maxApplies + ' 次申请'),
    h('p', null, '售后原因：' + record.reason),
    h('p', null, '退款金额：' + formatCents(record.amountCents) + '（演示全额）'),
    record.decisionNote
      ? h('p', { class: 'after-sale-panel__note' }, (record.status === 'rejected' ? '拒绝原因：' : '商家备注：') + record.decisionNote)
      : null,
    record.returnCarrier || record.returnTrackingNo
      ? h('p', null, '退货物流：' + (record.returnCarrier || '—') + ' ' + (record.returnTrackingNo || ''))
      : null,
    slaText ? h('p', { class: 'after-sale-panel__hint', 'data-role': 'after-sale-sla' }, slaText) : null,
    record.status === 'approved' && record.type === 'return-refund'
      ? h(
          'p',
          { class: 'after-sale-panel__hint after-sale-panel__hint--action' },
          autoProcessed
            ? '平台自动处理：商家超过 ' + pendingHours + ' 小时未处理，系统已自动同意退货退款。请点击「填写退货物流」提交承运商与运单号'
            : '商家已同意退货退款，请点击「填写退货物流」提交承运商与运单号',
        )
      : null,
    record.status === 'refunded'
      ? h(
          'p',
          { class: 'after-sale-panel__hint' },
          autoProcessed
            ? '已退款（演示）：商家超时未处理，平台已自动完成退款与库存回补'
            : '已退款（演示环境不接入真实支付与退款）',
        )
      : null,
    events.length
      ? h(
          'ol',
          { class: 'after-sale-timeline', 'data-role': 'after-sale-timeline' },
          events.map((event) =>
            h(
              'li',
              { class: 'after-sale-timeline__item', 'data-event-type': event.type || 'event' },
              h('span', { class: 'after-sale-timeline__time' }, formatDateTime(event.at)),
              h('span', { class: 'after-sale-timeline__msg' }, event.message || ''),
            ),
          ),
        )
      : null,
  );
}

function renderOrderCard(order) {
  const items = Array.isArray(order.items) ? order.items : [];
  const itemCount = order.itemsCount || items.length;
  const summary = orderAfterSaleSummary(order);
  const latest = summary.latest;
  const active = summary.active;
  // 制度C：有 active 售后 → 不显示「确认收货」；不可申请（超窗 / 有 active / 已退款）→ 不显示售后申请按钮（API 仍严格校验）
  const actionKeys = orderRowActions(order.status).filter((key) => {
    if (key === 'detail') return false;
    if (key === 'after-sale') return !summary.hasActive && summary.canApply;
    if (key === 'confirm') return !summary.hasActive;
    return true;
  });
  const fulfillment = order.fulfillment && typeof order.fulfillment === 'object' ? order.fulfillment : {};
  const carrier = fulfillment.carrier || order.carrier || '';
  const trackingNo = fulfillment.trackingNo || order.trackingNo || '';
  const showReturnButton = Boolean(latest && latest.status === 'approved' && latest.type === 'return-refund');
  const showCancelButton = Boolean(latest && (latest.status === 'pending' || latest.status === 'approved'));
  // 激励纠偏 §1.1 / §1.2：申请次数（已用 / 剩余 / 上限）+ SLA 倒计时 / 超时状态
  const usage = afterSaleApplyUsage(order);
  const sla = summary.sla;
  const slaPolicy = sla.policy || {};
  const pendingHours = Math.round((slaPolicy.PENDING_AUTO_APPROVE_MS || 24 * 3600000) / 3600000);
  const returnHours = Math.round((slaPolicy.RETURN_AUTO_CONFIRM_MS || 48 * 3600000) / 3600000);
  const shipHours = Math.round((slaPolicy.SHIPPING_DELAY_MS || 48 * 3600000) / 3600000);
  const paidAt = Number(order.paidAt) || Number(order.createdAt) || 0;
  const shipElapsed = order.status === 'paid' && paidAt ? Math.max(0, (Number(sla.now) || Date.now()) - paidAt) : 0;
  const showQuota = ['paid', 'shipped', 'done', 'refunded'].includes(order.status) || usage.used > 0;
  const autoNote = latest && latest.decidedBy === 'system';
  const reapplyText = usage.limitReached
    ? '（售后申请已达上限 ' + usage.max + ' 次，不可再次申请）'
    : summary.canApply
      ? '（仍在售后期限内，可重新申请，剩余 ' + usage.remaining + ' 次）'
      : '';
  // 支付方式（演示）：四种演示方式/旧版下单显示标签 + 演示标识；历史订单/定期购订单无字段 → 不显示
  const pay = paymentViewOf(order);
  return h(
    'article',
    { class: 'order-card' + (summary.hasActive ? ' has-after-sale' : ''), 'data-role': 'order-card', dataset: { orderId: order.id, status: order.status, afterSaleStatus: latest ? latest.status : '' } },
    h(
      'header',
      { class: 'order-card__head' },
      h(
        'div',
        { class: 'order-card__shop' },
        h(
          'span',
          { class: 'order-card__shop-name', 'data-role': 'order-shop' },
          order.shopName || MESSAGES.common.empty,
          order.shopCount > 1 ? h('small', { class: 'order-card__shop-others' }, MESSAGES.orders.shopOthers.replace('{n}', String(order.shopCount))) : null,
        ),
        h('span', { class: 'order-card__id' }, MESSAGES.orders.orderNo + ' ' + order.id),
      ),
      h(
        'div',
        { class: 'order-card__status-wrap' },
        orderStatusTag.render({ status: order.status, label: order.statusLabel }),
        latest
          ? h(
              'span',
              {
                class: 'after-sale-badge after-sale-badge--' + latest.status,
                'data-role': 'after-sale-badge',
                dataset: { status: latest.status },
              },
              summary.badge,
            )
          : null,
      ),
    ),
    h('p', { class: 'order-card__time' }, MESSAGES.orders.createdAt.replace('{time}', formatDateTime(order.createdAt))),
    pay
      ? h(
          'p',
          { class: 'order-card__payment', 'data-role': 'order-payment', dataset: { method: pay.key, demo: '1', status: pay.status } },
          h('span', { class: 'tag tag--info', 'data-role': 'order-payment-label' }, '支付方式：' + pay.label),
          h('span', { class: 'tag tag--warning', 'data-role': 'order-payment-demo-tag' }, '演示支付'),
          h('span', { class: 'order-card__payment-demo', 'data-role': 'order-payment-status' }, pay.statusText),
        )
      : null,
    h(
      'ul',
      { class: 'order-card__lines' },
      items.slice(0, 2).map(renderOrderLine),
      items.length > 2 ? h('li', { class: 'order-card__more' }, '等' + MESSAGES.orders.itemsCount.replace('{n}', String(itemCount))) : null,
    ),
    h(
      'div',
      { class: 'order-card__amount', 'data-role': 'order-total' },
      h('span', null, MESSAGES.orders.itemsCount.replace('{n}', String(itemCount))),
      h('span', { class: 'order-card__sep', 'aria-hidden': 'true' }, '·'),
      h('span', { class: 'order-card__total' }, MESSAGES.orders.total + ' ' + formatCents(order.totalCents)),
      h('span', { class: 'order-card__sep', 'aria-hidden': 'true' }, '·'),
      h('small', null, MESSAGES.orders.discount + ' ' + formatCents(order.discountCents)),
    ),
    carrier || trackingNo
      ? h('p', { class: 'order-card__shipping', 'data-role': 'order-shipping' }, '物流：' + (carrier || '商家发货') + ' ' + (trackingNo || ''))
      : null,
    showQuota
      ? h(
          'p',
          {
            class: 'order-card__quota' + (usage.limitReached ? ' order-card__quota--limit' : ''),
            'data-role': 'after-sale-quota',
            'data-used': String(usage.used),
            'data-remaining': String(usage.remaining),
            'data-max': String(usage.max),
          },
          '售后申请次数：已用 ' + usage.used + ' / ' + usage.max + ' · 剩余 ' + usage.remaining + ' 次'
            + (usage.limitReached ? '（已达上限，不可再次申请）' : ''),
        )
      : null,
    order.status === 'paid' && !summary.hasActive
      ? h(
          'p',
          {
            class: 'order-card__ship-sla' + (sla.shipOverdue || sla.shippingDelayed ? ' is-overdue' : ''),
            'data-role': 'ship-sla',
            'data-overdue': sla.shipOverdue || sla.shippingDelayed ? '1' : '0',
          },
          sla.shipOverdue || sla.shippingDelayed
            ? '⚠ 商家发货已超时：已付款 ' + formatDurationMs(shipElapsed) + ' 仍未发货，平台已记录商家延迟并影响服务评分；您可随时申请仅退款。'
            : '发货时效：已付款 ' + formatDurationMs(shipElapsed) + '；超过 ' + shipHours + ' 小时未发货将记录商家延迟并影响服务评分。',
        )
      : null,
    active && active.status === 'pending'
      ? h(
          'p',
          { class: 'order-card__after-sale-hint', 'data-role': 'after-sale-hint' },
          '售后处理中：待商家处理，请耐心等待（已等待 ' + formatDurationMs(sla.pendingElapsedMs) + '；超过 ' + pendingHours + ' 小时未处理平台将自动同意）',
        )
      : null,
    active && active.status === 'approved' && autoNote
      ? h(
          'p',
          { class: 'order-card__after-sale-hint order-card__after-sale-hint--auto', 'data-role': 'after-sale-auto-note' },
          '平台自动处理：商家超过 ' + pendingHours + ' 小时未处理，系统已自动同意退货退款，请填写退货物流。',
        )
      : null,
    active && active.status === 'returning'
      ? h(
          'p',
          { class: 'order-card__after-sale-hint', 'data-role': 'after-sale-hint' },
          '售后处理中：已寄回，待商家收货退款（已等待 ' + formatDurationMs(sla.returnElapsedMs) + '；超过 ' + returnHours + ' 小时未确认平台将自动确认并退款）',
        )
      : null,
    latest && latest.status === 'refunded'
      ? h(
          'p',
          { class: 'order-card__after-sale-hint order-card__after-sale-hint--done', 'data-role': 'after-sale-hint' },
          '已退款（演示）：' + formatCents(latest.amountCents) + ' 已原路退回（演示环境不接入真实支付与退款）'
            + (autoNote ? ' · 平台自动处理：商家超时未处理/未确认，系统已自动退款并回补库存' : ''),
        )
      : null,
    latest && latest.status === 'rejected'
      ? h('p', { class: 'order-card__after-sale-hint order-card__after-sale-hint--rejected', 'data-role': 'after-sale-hint' }, '售后被拒：' + (latest.decisionNote || '商家已拒绝') + reapplyText)
      : null,
    renderAfterSalePanel(order, summary),
    h(
      'footer',
      { class: 'order-card__foot' },
      h(
        'div',
        { class: 'order-card__actions' },
        actionKeys.map((key) =>
          h(
            'button',
            {
              type: 'button',
              class: ACTION_CLASS[key] || 'btn btn--sm btn--secondary',
              'data-action': ACTION_HOOK[key] || key,
              ...(key === 'after-sale' ? { 'data-after-sale-entry': '1' } : {}),
            },
            key === 'after-sale' ? afterSaleActionLabel(order.status) : ORDER_ROW_ACTION_LABELS[key] || key,
          ),
        ),
        showReturnButton
          ? h(
              'button',
              { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'after-sale-return', 'data-after-sale-id': latest.id },
              '填写退货物流',
            )
          : null,
        showCancelButton
          ? h(
              'button',
              { type: 'button', class: 'btn btn--sm btn--ghost', 'data-action': 'after-sale-cancel', 'data-after-sale-id': latest.id },
              '撤销售后申请',
            )
          : null,
      ),
      h(
        'div',
        { class: 'order-card__links' },
        latest
          ? h(
              'button',
              { type: 'button', class: 'link order-card__after-sale-btn', 'data-action': 'toggle-after-sale', 'aria-expanded': 'false' },
              '查看售后进度',
            )
          : null,
        h('button', { type: 'button', class: 'link order-card__detail-btn', 'data-action': 'toggle-detail' }, MESSAGES.orders.detail),
      ),
    ),
    h(
      'div',
      { class: 'order-card__detail', 'data-role': 'order-detail', hidden: true },
      h(
        'ul',
        { class: 'order-card__detail-list' },
        items.map((item) =>
          h('li', null, (item.emoji || '') + ' ' + item.title + ' · ' + MESSAGES.review.specPrefix + (item.specLabel || '') + ' × ' + item.qty + ' · ' + formatCents(lineTotalOf(item))),
        ),
      ),
      h('p', null, '付款时间 ' + formatDateTime(order.paidAt || order.createdAt)),
      pay
        ? h('p', { 'data-role': 'order-payment-detail' }, '支付方式：' + pay.label + '（' + pay.statusText + '；演示环境不接入真实支付' + (pay.key === 'bank-transfer' ? '、不验证真实银行到账、不伪造回执' : '') + '）')
        : null,
      h('p', null, MESSAGES.orders.logisticsDelivery.replace('{text}', order.deliveryText || '')),
      h('p', null, MESSAGES.orders.logisticsReceiver.replace('{name}', order.receiver.name).replace('{phone}', order.receiver.phone)),
      h('p', null, MESSAGES.orders.logisticsAddress.replace('{address}', order.receiver.address)),
      h('p', { class: 'order-card__note' }, AFTER_SALE_NOTICE),
    ),
  );
}

export function render(params = {}) {
  const status = normalizeStatus((params.query || {}).status);
  return h(
    'div',
    { class: 'page__content orders-page', dataset: { status } },
    h('h1', { class: 'page__title' }, MESSAGES.orders.title),
    h('section', { class: 'orders-service', 'data-role': 'orders-service', 'aria-label': '平台服务保障' }),
    h('section', { class: 'orders-notifications', 'data-role': 'orders-notifications', 'aria-label': '消息通知', hidden: true }),
    h('div', { class: 'orders-tabs', 'data-role': 'orders-tabs-slot' }),
    h('div', { class: 'order-list', 'data-role': 'order-list' }, skeleton.rows(2, 'order-card', 'order-skeleton')),
    h('div', { class: 'orders-empty-slot', 'data-role': 'orders-empty-slot' }),
  );
}

export function mount(el, params = {}, ctx = {}) {
  const navigate = ctx.navigate || (() => {});
  const store = ctx.store;
  const apiRef = ctx.api || api;
  const offs = [];
  const page = qs('.orders-page', el) || el;
  const tabsSlot = qs('[data-role="orders-tabs-slot"]', page);
  const listEl = qs('[data-role="order-list"]', page);
  const emptySlot = qs('[data-role="orders-empty-slot"]', page);
  const notifEl = qs('[data-role="orders-notifications"]', page);
  const serviceEl = qs('[data-role="orders-service"]', page);

  let status = page.dataset.status || 'all';
  let orders = [];
  let stats = null;
  let flashId = '';
  let flashTimer = null;
  let disposed = false;
  let notifications = [];
  let unreadCount = 0;
  let serviceSummary = null;
  let focusId = String((params.query && params.query.focus) || '');

  const renderTabs = () => {
    if (!tabsSlot) return;
    const node = tabs.render({
      items: ORDER_FILTERS.map((filter) => {
        const count = orderBadgeCount(stats, filter.key);
        return { key: filter.key, label: filter.label, count: count > 0 ? count : null };
      }),
      value: status,
      action: 'filter-status',
      keyName: 'status',
      role: 'order-tabs',
      ariaLabel: '订单状态',
      onSelect: (key) => {
        if (key !== status) navigate('#/orders?status=' + key);
      },
    });
    // E §3.5.3：角标钩子 data-role="filter-badge"（计数为 0 时组件不渲染该节点 = 隐藏）
    for (const badge of qsa('.tabs__count', node)) badge.setAttribute('data-role', 'filter-badge');
    clear(tabsSlot);
    tabsSlot.appendChild(node);
  };

  const renderEmpty = () => {
    if (!emptySlot) return;
    clear(emptySlot);
    emptySlot.appendChild(
      emptyState.render({
        icon: '📦',
        title: MESSAGES.orders.emptyTitle,
        desc: MESSAGES.orders.emptyDesc,
        primary: { text: MESSAGES.common.goShopping, action: 'go-home' },
      }),
    );
  };

  const expandAfterSale = (card, force) => {
    const panel = qs('[data-role="after-sale-panel"]', card);
    if (!panel) return false;
    panel.hidden = typeof force === 'boolean' ? !force : !panel.hidden;
    const button = qs('[data-action="toggle-after-sale"]', card);
    if (button) {
      button.textContent = panel.hidden ? '查看售后进度' : '收起售后进度';
      button.setAttribute('aria-expanded', String(!panel.hidden));
    }
    return !panel.hidden;
  };

  const renderList = () => {
    if (!listEl) return;
    clear(listEl);
    if (!orders.length) {
      renderEmpty();
      return;
    }
    if (emptySlot) clear(emptySlot);
    for (const order of orders) {
      const card = renderOrderCard(order);
      if (order.id === flashId) card.classList.add('is-flash');
      listEl.appendChild(card);
    }
  };

  const scheduleUnflash = () => {
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      for (const card of qsa('.order-card.is-flash', page)) card.classList.remove('is-flash');
    }, 2000);
  };

  const focusCard = (orderId) => {
    if (!listEl || !orderId) return false;
    const card = qsa('[data-role="order-card"]', listEl).find((node) => node.dataset.orderId === orderId);
    if (!card) return false;
    flashId = orderId;
    card.classList.add('is-flash');
    expandAfterSale(card, true);
    try {
      card.scrollIntoView({ block: 'center', behavior: 'smooth' });
    } catch (error) {
      /* 忽略：部分环境不支持 scrollIntoView 选项 */
    }
    scheduleUnflash();
    return true;
  };

  const renderNotifications = () => {
    if (!notifEl) return;
    clear(notifEl);
    if (!notifications.length) {
      notifEl.hidden = true;
      return;
    }
    notifEl.hidden = false;
    const shown = notifications.slice(0, NOTICE_PREVIEW_LIMIT);
    append(
      notifEl,
      [
      h(
        'div',
        { class: 'orders-notifications__head' },
        h(
          'div',
          { class: 'orders-notifications__title' },
          h('span', { class: 'orders-notifications__label' }, '🔔 消息通知'),
          h(
            'span',
            {
              class: 'orders-notifications__unread' + (unreadCount > 0 ? ' has-unread' : ''),
              'data-role': 'notifications-unread',
              'data-unread-count': String(unreadCount),
            },
            unreadCount > 0 ? '未读 ' + unreadCount : '已全部已读',
          ),
        ),
        h(
          'button',
          { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'notifications-read-all', disabled: unreadCount === 0 },
          '全部已读',
        ),
      ),
      h(
        'ul',
        { class: 'orders-notifications__list', 'data-role': 'notifications-list' },
        shown.map((item) =>
          h(
            'li',
            { class: 'orders-notifications__row' },
            h(
              'button',
              {
                type: 'button',
                class: 'orders-notifications__item' + (item.read ? '' : ' is-unread'),
                'data-action': 'notification-open',
                'data-notification-id': item.id,
                'data-order-id': item.orderId || '',
                'data-read': item.read ? '1' : '0',
              },
              h('span', { class: 'orders-notifications__dot', 'aria-hidden': 'true' }),
              h(
                'span',
                { class: 'orders-notifications__content' },
                h('span', { class: 'orders-notifications__item-title' }, item.title),
                h('span', { class: 'orders-notifications__item-body' }, item.body),
              ),
              h('span', { class: 'orders-notifications__time' }, formatDateTime(item.createdAt)),
            ),
          ),
        ),
      ),
      notifications.length > shown.length
        ? h('p', { class: 'orders-notifications__more' }, '仅显示最近 ' + shown.length + ' 条，共 ' + notifications.length + ' 条通知')
        : null,
      ],
    );
  };

  const loadNotifications = async () => {
    try {
      const result = await apiRef.listMyNotifications();
      if (disposed) return;
      if (result && result.ok) {
        notifications = result.data.notifications || [];
        unreadCount = Number(result.data.unreadCount) || 0;
      }
      renderNotifications();
    } catch (error) {
      /* 通知是旁路：读取失败不影响订单列表 */
    }
  };

  /** 激励纠偏 §1.2：买家订单页的「平台服务保障」提示（SLA 自动处理 + 服务分说明；仅聚合分数） */
  const renderService = () => {
    if (!serviceEl) return;
    clear(serviceEl);
    const data = serviceSummary || {};
    const policy = data.policy || {};
    const slaH = policy.slaHours || { PENDING_AUTO_APPROVE: 24, RETURN_AUTO_CONFIRM: 48, SHIPPING_DELAY: 48 };
    const maxApplies = Number(policy.maxApplies) || 3;
    const score = Number.isFinite(Number(data.serviceScore)) ? Number(data.serviceScore) : null;
    const headNode = h(
        'div',
        { class: 'orders-service__head' },
        h('span', { class: 'orders-service__title' }, '🛡️ 平台服务保障'),
        score !== null
          ? h(
              'span',
              { class: 'orders-service__score', 'data-role': 'merchant-service-score', 'data-score': String(score) },
              '商家服务分 ' + score + ' / ' + (Number(data.initialScore) || 100) + ' · ' + (data.statusLabel || ''),
            )
          : null,
      );
    const listNode = h(
        'ul',
        { class: 'orders-service__list' },
        h('li', null, '已支付未发货：可随时申请仅退款，不受 7 天限制（直到发货或退款完成）。'),
        h('li', null, '商家超过 ' + slaH.PENDING_AUTO_APPROVE + ' 小时未处理售后：平台自动同意（仅退款自动完成；退货退款自动转待寄回）。'),
        h('li', null, '买家寄回后超过 ' + slaH.RETURN_AUTO_CONFIRM + ' 小时商家未确认收货：平台自动确认并退款。'),
        h('li', null, '每单售后最多申请 ' + maxApplies + ' 次；商家拒绝 / 超时（含发货超 ' + slaH.SHIPPING_DELAY + ' 小时）计入服务分，每 3 位不同用户扣 10 分（初始 100 分）。'),
      );
    serviceEl.appendChild(headNode);
    serviceEl.appendChild(listNode);
  };

  const loadServiceSummary = async () => {
    try {
      if (typeof apiRef.getMerchantServiceSummary !== 'function') return;
      const result = await apiRef.getMerchantServiceSummary();
      if (disposed) return;
      if (result && result.ok) serviceSummary = result.data;
      renderService();
    } catch (error) {
      /* 服务保障提示是旁路：读取失败不影响订单列表 */
    }
  };

  const load = async () => {
    const result = await apiRef.getOrders({ status });
    if (disposed) return;
    if (!result.ok) {
      if (listEl) {
        clear(listEl);
        listEl.appendChild(
          h(
            'div',
            { class: 'block-error', role: 'alert' },
            h('p', null, MESSAGES.orders.loadFailed),
            h('button', { type: 'button', class: 'btn btn--sm btn--secondary', onClick: () => load() }, MESSAGES.common.retry),
          ),
        );
      }
      return;
    }
    orders = result.data.orders;
    stats = result.data.stats;
    renderTabs();
    renderList();
    if (focusId && focusCard(focusId)) focusId = '';
  };

  const runAction = async (order, action) => {
    const result = await apiRef.updateOrderStatus({ orderId: order.id, action });
    if (!result.ok) {
      toast.error(result.error.message);
      return false;
    }
    toast.success(result.data.toast);
    stats = result.data.stats; // 角标以服务端返回为准（RUL-22）
    flashId = result.data.order.id;
    renderTabs();
    await load();
    await loadNotifications();
    scheduleUnflash();
    return true;
  };

  const payOrder = (order) =>
    modal.open({
      title: MESSAGES.orders.payTitle,
      content: h('div', null, h('p', null, MESSAGES.orders.payBody)),
      confirmText: MESSAGES.orders.payConfirm,
      cancelText: MESSAGES.common.cancel,
      onConfirm: () => runAction(order, 'pay'),
    });

  const cancelOrder = (order) =>
    modal.open({
      title: MESSAGES.orders.cancelTitle,
      content: h('p', null, MESSAGES.orders.cancelBody),
      confirmText: MESSAGES.orders.cancelConfirm,
      cancelText: MESSAGES.orders.cancelBack,
      danger: true,
      onConfirm: () => runAction(order, 'cancel'),
    });

  const confirmReceive = (order) =>
    modal.open({
      title: MESSAGES.orders.receiveTitle,
      content: h('p', null, MESSAGES.orders.receiveBody),
      confirmText: MESSAGES.orders.actionConfirm,
      cancelText: MESSAGES.common.cancel,
      onConfirm: () => runAction(order, 'confirm'),
    });

  const viewLogistics = (order) => {
    const fulfillment = order.fulfillment && typeof order.fulfillment === 'object' ? order.fulfillment : {};
    const carrier = fulfillment.carrier || order.carrier || '';
    const trackingNo = fulfillment.trackingNo || order.trackingNo || '';
    return modal.open({
      title: MESSAGES.orders.logisticsTitle,
      content: h(
        'div',
        { class: 'order-logistics' },
        carrier || trackingNo
          ? h('p', { 'data-role': 'logistics-shipping' }, '商家发货：' + (carrier || '—') + ' ' + (trackingNo || ''))
          : null,
        h('p', null, fulfillment.productionReady ? '工厂状态：工厂批次已完工入库' : '工厂状态：待生产完工 / 备货'),
        h('p', null, MESSAGES.orders.logisticsDelivery.replace('{text}', order.deliveryText || '')),
        h('p', null, MESSAGES.orders.logisticsReceiver.replace('{name}', order.receiver.name).replace('{phone}', order.receiver.phone)),
        h('p', null, MESSAGES.orders.logisticsAddress.replace('{address}', order.receiver.address)),
        h('p', { class: 'notice notice--warning' }, MESSAGES.orders.logisticsNote),
      ),
      hideCancel: true,
      confirmText: MESSAGES.common.ok,
    });
  };

  const buyAgain = async (order) => {
    const result = await apiRef.buyAgain(order.id);
    if (!result.ok) return toast.error(result.error.message);
    if (store) store.setCart(result.data.lines, result.data.totals);
    toast.success(MESSAGES.orders.buyAgainDone.replace('{n}', String(result.data.added)));
    return navigate('#/cart');
  };

  /* -------- 制度C：售后退款 / 退货物流 / 撤销 -------- */

  const openApplyModal = (order) => {
    const summary = orderAfterSaleSummary(order);
    if (!summary.canApply) {
      toast.error(summary.canApplyReason || '当前订单不可申请售后');
      return;
    }
    const type = summary.types[0];
    const typeLabel = AFTER_SALE_TYPES[type] || type;
    let busy = false;
    const reasonField = h('textarea', {
      class: 'input after-sale-form__textarea',
      rows: '3',
      maxlength: String(AFTER_SALE_LIMITS.REASON_MAX),
      'data-role': 'after-sale-reason',
      'data-field': 'after-sale-reason',
      placeholder: '请填写售后原因（至少 2 个字，最多 200 字）',
      'aria-label': '售后原因',
    });
    const chips = h(
      'div',
      { class: 'after-sale-form__chips' },
      AFTER_SALE_REASONS.map((reason) =>
        h(
          'button',
          {
            type: 'button',
            class: 'chip after-sale-form__chip',
            'data-action': 'pick-after-sale-reason',
            'data-reason': reason,
            onClick: () => {
              reasonField.value = reason;
              try {
                reasonField.focus();
              } catch (error) {
                /* 忽略 */
              }
            },
          },
          reason,
        ),
      ),
    );
    const usage = afterSaleApplyUsage(order);
    const content = h(
      'div',
      { class: 'after-sale-form', 'data-role': 'after-sale-form' },
      h('p', null, '订单号：' + order.id),
      h('p', { 'data-role': 'after-sale-type' }, '售后类型：' + typeLabel + '（由订单状态决定，不可更改）'),
      h('p', { 'data-role': 'after-sale-amount' }, '退款金额：' + formatCents(order.totalCents) + '（全额；演示环境不接入真实退款）'),
      h(
        'p',
        { 'data-role': 'after-sale-quota-hint' },
        '售后申请次数：本次为第 ' + (usage.used + 1) + ' / ' + usage.max + ' 次（每单最多 ' + usage.max + ' 次，提交后剩余 ' + Math.max(0, usage.remaining - 1) + ' 次）',
      ),
      h('p', { class: 'after-sale-form__help' }, '平台保障：商家超过 24 小时未处理将自动同意；退货寄回后超过 48 小时未确认将自动确认并退款；商家拒绝 / 超时计入服务分。'),
      h(
        'label',
        { class: 'after-sale-form__field' },
        h('span', { class: 'after-sale-form__label' }, '售后原因（必填）'),
        reasonField,
      ),
      h('p', { class: 'after-sale-form__help' }, '常用原因（点击可快速填入）：'),
      chips,
    );
    modal.open({
      title: type === 'refund' ? '申请退款' : '申请售后（退货退款）',
      content,
      confirmText: '提交申请',
      cancelText: MESSAGES.common.cancel,
      onConfirm: async (dialog) => {
        if (busy) return false;
        const reason = String(reasonField.value || '').trim();
        if (reason.length < AFTER_SALE_LIMITS.REASON_MIN) {
          const message = '请填写售后原因（至少 ' + AFTER_SALE_LIMITS.REASON_MIN + ' 个字）';
          dialog.setError(message);
          return false;
        }
        if (reason.length > AFTER_SALE_LIMITS.REASON_MAX) {
          const message = '售后原因不能超过 ' + AFTER_SALE_LIMITS.REASON_MAX + ' 个字';
          dialog.setError(message);
          return false;
        }
        busy = true;
        try {
          const result = await apiRef.applyAfterSale({ orderId: order.id, type, reason });
          if (!result.ok) {
            const message = (result.error && result.error.message) || '售后申请失败，请稍后重试';
            dialog.setError(message);
            toast.error(message);
            return false;
          }
          toast.success(result.data.message || '售后申请已提交，等待商家处理（演示）');
          return true;
        } finally {
          busy = false;
        }
      },
      onClose: () => {
        if (disposed) return;
        void load();
        void loadNotifications();
      },
    });
  };

  const openReturnModal = (order, afterSaleId) => {
    let busy = false;
    const carrierField = h('input', {
      class: 'input',
      type: 'text',
      maxlength: String(AFTER_SALE_LIMITS.CARRIER_MAX),
      'data-role': 'return-carrier',
      placeholder: '承运商，如 顺丰速运 / 中通快递',
      'aria-label': '退货承运商',
    });
    const trackingField = h('input', {
      class: 'input',
      type: 'text',
      maxlength: String(AFTER_SALE_LIMITS.TRACKING_MAX),
      'data-role': 'return-tracking-no',
      placeholder: '退货运单号（' + AFTER_SALE_LIMITS.TRACKING_MIN + '–' + AFTER_SALE_LIMITS.TRACKING_MAX + ' 位）',
      'aria-label': '退货运单号',
    });
    const content = h(
      'div',
      { class: 'after-sale-form', 'data-role': 'return-shipment-form' },
      h('p', null, '订单号：' + order.id + (afterSaleId ? ' · 售后单 ' + afterSaleId : '')),
      h('p', { class: 'notice notice--muted' }, '商家已同意退货退款，请填写寄回商品的物流信息（演示环境不接入真实物流）。'),
      h('label', { class: 'after-sale-form__field' }, h('span', { class: 'after-sale-form__label' }, '退货承运商（必填）'), carrierField),
      h('label', { class: 'after-sale-form__field' }, h('span', { class: 'after-sale-form__label' }, '退货运单号（必填）'), trackingField),
    );
    modal.open({
      title: '填写退货物流',
      content,
      confirmText: '提交退货物流',
      cancelText: MESSAGES.common.cancel,
      onConfirm: async (dialog) => {
        if (busy) return false;
        const carrier = String(carrierField.value || '').trim();
        const trackingNo = String(trackingField.value || '').trim();
        if (!carrier) {
          const message = '请填写退货承运商';
          dialog.setError(message);
          return false;
        }
        if (trackingNo.length < AFTER_SALE_LIMITS.TRACKING_MIN || trackingNo.length > AFTER_SALE_LIMITS.TRACKING_MAX) {
          const message = '退货运单号长度需为 ' + AFTER_SALE_LIMITS.TRACKING_MIN + '–' + AFTER_SALE_LIMITS.TRACKING_MAX + ' 位';
          dialog.setError(message);
          return false;
        }
        busy = true;
        try {
          const result = await apiRef.submitAfterSaleReturn({ orderId: order.id, afterSaleId, carrier, trackingNo });
          if (!result.ok) {
            const message = (result.error && result.error.message) || '填写退货物流失败，请稍后重试';
            dialog.setError(message);
            toast.error(message);
            return false;
          }
          toast.success(result.data.message || '退货物流已填写，等待商家收货退款');
          return true;
        } finally {
          busy = false;
        }
      },
      onClose: () => {
        if (disposed) return;
        void load();
        void loadNotifications();
      },
    });
  };

  const openCancelAfterSaleModal = (order, afterSaleId) =>
    modal.open({
      title: '撤销售后申请',
      content: h('p', null, '确定撤销这笔售后申请？撤销后如仍在售后期限内，可以重新申请。'),
      confirmText: '确认撤销',
      cancelText: '再想想',
      danger: true,
      onConfirm: async (dialog) => {
        const result = await apiRef.cancelAfterSaleRequest({ orderId: order.id, afterSaleId });
        if (!result.ok) {
          const message = (result.error && result.error.message) || '撤销售后失败';
          dialog.setError(message);
          toast.error(message);
          return false;
        }
        toast.success(result.data.message || '售后申请已撤销');
        return true;
      },
      onClose: () => {
        if (disposed) return;
        void load();
        void loadNotifications();
      },
    });

  const markAllNotificationsRead = async () => {
    const result = await apiRef.markNotificationsRead();
    if (!result.ok) {
      toast.error((result.error && result.error.message) || '标记已读失败');
      return;
    }
    await loadNotifications();
    toast.success('已全部标为已读');
  };

  const openNotification = async (notificationId, orderId) => {
    const item = notifications.find((entry) => entry.id === notificationId);
    if (item && !item.read) {
      const result = await apiRef.markNotificationsRead([notificationId]);
      if (!result.ok) toast.error((result.error && result.error.message) || '标记已读失败');
      await loadNotifications();
    }
    if (!orderId) return;
    if (focusCard(orderId)) return;
    navigate('#/orders?status=all&focus=' + encodeURIComponent(orderId));
  };

  offs.push(
    on(page, 'click', async (event) => {
      const target = event.target;
      if (!target.closest) return undefined;
      if (target.closest('[data-action="go-home"]')) return navigate('#/');
      if (target.closest('[data-action="notifications-read-all"]')) return markAllNotificationsRead();
      const noticeButton = target.closest('[data-action="notification-open"]');
      if (noticeButton) return openNotification(noticeButton.dataset.notificationId, noticeButton.dataset.orderId || '');
      const card = target.closest('[data-role="order-card"]');
      if (!card) return undefined;
      const order = orders.find((item) => item.id === card.dataset.orderId);
      if (!order) return undefined;
      if (target.closest('[data-action="toggle-detail"]')) {
        const detail = qs('[data-role="order-detail"]', card);
        const button = qs('[data-action="toggle-detail"]', card);
        if (!detail) return undefined;
        const willShow = detail.hidden;
        for (const other of qsa('[data-role="order-detail"]', page)) other.hidden = true;
        for (const other of qsa('[data-action="toggle-detail"]', page)) other.textContent = MESSAGES.orders.detail;
        detail.hidden = !willShow;
        if (button) button.textContent = willShow ? MESSAGES.orders.hideDetail : MESSAGES.orders.detail;
        return undefined;
      }
      if (target.closest('[data-action="toggle-after-sale"]')) {
        expandAfterSale(card);
        return undefined;
      }
      if (target.closest('[data-action="pay-order"]')) return payOrder(order);
      if (target.closest('[data-action="cancel-order"]')) return cancelOrder(order);
      if (target.closest('[data-action="confirm-receive"]')) return confirmReceive(order);
      if (target.closest('[data-action="view-logistics"]')) return viewLogistics(order);
      if (target.closest('[data-action="buy-again"]')) return buyAgain(order);
      if (target.closest('[data-action="apply-after-sale"]')) return openApplyModal(order);
      if (target.closest('[data-action="after-sale-return"]')) {
        const button = target.closest('[data-action="after-sale-return"]');
        return openReturnModal(order, button.dataset.afterSaleId || '');
      }
      if (target.closest('[data-action="after-sale-cancel"]')) {
        const button = target.closest('[data-action="after-sale-cancel"]');
        return openCancelAfterSaleModal(order, button.dataset.afterSaleId || '');
      }
      if (target.closest('[data-action="review-order"]')) {
        const first = (order.items || [])[0];
        return first ? navigate('#/product/' + first.productId + '?tab=reviews') : undefined;
      }
      return undefined;
    }),
  );

  renderTabs();
  renderService();
  load();
  loadNotifications();
  loadServiceSummary();

  return () => {
    disposed = true;
    if (flashTimer) clearTimeout(flashTimer);
    for (const off of offs) if (typeof off === 'function') off();
  };
}

export default { render, mount };
