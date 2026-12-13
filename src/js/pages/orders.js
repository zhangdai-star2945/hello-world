/**
 * 页面 · 订单列表 page-orders（#/orders，需登录）
 * 文件：src/js/pages/orders.js｜归属：CR-02 子代理 H（交易与会员）｜query：status
 *
 * 结构（docs/08 §3.5）：① 标题 ② 状态分栏（6 项 + 数量角标，与 URL status 同步）
 *   ③ 订单卡（店铺名 / 订单号 / 下单时间 / 状态标签 / 商品行 / 金额 / 按状态出现的操作按钮）
 *   ④ 明细展开区 ⑤ 空态 ⑥ 骨架屏 ⑦ 物流 / 付款 / 取消 / 确认收货 Modal
 *
 * 冻结钩子（不得改名或删除）：.order-card、[data-role="order-card"]、[data-role="order-status"]、
 *   [data-action="filter-status"]、[data-action="toggle-detail"]、[data-action="buy-again"]、
 *   [data-role="empty-state"]、文案「配送中」「已完成」（.qa/probe.mjs 直接断言）
 * RUL-21：状态标签一律取 ORDER_STATUS_LABEL（含「配送中」），不得写成「待收货」。
 * RUL-22：状态流转只走 api.updateOrderStatus({ orderId, action })（action ∈ pay / cancel / confirm），
 *   角标一律用返回的 stats 刷新，不自己数。
 */

import {
  AFTER_SALE_NOTICE,
  MESSAGES,
  ORDER_FILTERS,
  ORDER_ROW_ACTION_LABELS,
  orderBadgeCount,
  orderRowActions,
} from '../core/constants.js';
import { calcLineTotalCents, formatCents } from '../core/money.js';
import { h, qs, qsa, on, clear } from '../core/dom.js';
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
};

const ACTION_HOOK = {
  pay: 'pay-order',
  cancel: 'cancel-order',
  logistics: 'view-logistics',
  confirm: 'confirm-receive',
  'buy-again': 'buy-again',
  review: 'review-order',
};

const pad2 = (value) => String(value).padStart(2, '0');

/** 下单 / 付款时间：yyyy-MM-dd HH:mm（E §3.5.6） */
function formatDateTime(timestamp) {
  const date = new Date(Number(timestamp) || Date.now());
  return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate()) + ' ' + pad2(date.getHours()) + ':' + pad2(date.getMinutes());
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

function renderOrderCard(order) {
  const items = Array.isArray(order.items) ? order.items : [];
  const itemCount = order.itemsCount || items.length;
  const actionKeys = orderRowActions(order.status).filter((key) => key !== 'detail');
  return h(
    'article',
    { class: 'order-card', 'data-role': 'order-card', dataset: { orderId: order.id, status: order.status } },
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
      orderStatusTag.render({ status: order.status, label: order.statusLabel }),
    ),
    h('p', { class: 'order-card__time' }, MESSAGES.orders.createdAt.replace('{time}', formatDateTime(order.createdAt))),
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
            },
            ORDER_ROW_ACTION_LABELS[key] || key,
          ),
        ),
      ),
      h('button', { type: 'button', class: 'link order-card__detail-btn', 'data-action': 'toggle-detail' }, MESSAGES.orders.detail),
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
    h('div', { class: 'orders-tabs', 'data-role': 'orders-tabs-slot' }),
    h('div', { class: 'order-list', 'data-role': 'order-list' }, skeleton.rows(2, 'order-card', 'order-skeleton')),
    h('div', { class: 'orders-empty-slot', 'data-role': 'orders-empty-slot' }),
  );
}

export function mount(el, params = {}, ctx = {}) {
  const navigate = ctx.navigate || (() => {});
  const store = ctx.store;
  const offs = [];
  const page = qs('.orders-page', el) || el;
  const tabsSlot = qs('[data-role="orders-tabs-slot"]', page);
  const listEl = qs('[data-role="order-list"]', page);
  const emptySlot = qs('[data-role="orders-empty-slot"]', page);

  let status = page.dataset.status || 'all';
  let orders = [];
  let stats = null;
  let flashId = '';
  let flashTimer = null;
  let disposed = false;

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

  const load = async () => {
    const result = await api.getOrders({ status });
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
  };

  const scheduleUnflash = () => {
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      for (const card of qsa('.order-card.is-flash', page)) card.classList.remove('is-flash');
    }, 2000);
  };

  const runAction = async (order, action) => {
    const result = await api.updateOrderStatus({ orderId: order.id, action });
    if (!result.ok) {
      toast.error(result.error.message);
      return false;
    }
    toast.success(result.data.toast);
    stats = result.data.stats; // 角标以服务端返回为准（RUL-22）
    flashId = result.data.order.id;
    renderTabs();
    await load();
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

  const viewLogistics = (order) =>
    modal.open({
      title: MESSAGES.orders.logisticsTitle,
      content: h(
        'div',
        { class: 'order-logistics' },
        h('p', null, MESSAGES.orders.logisticsDelivery.replace('{text}', order.deliveryText || '')),
        h('p', null, MESSAGES.orders.logisticsReceiver.replace('{name}', order.receiver.name).replace('{phone}', order.receiver.phone)),
        h('p', null, MESSAGES.orders.logisticsAddress.replace('{address}', order.receiver.address)),
        h('p', { class: 'notice notice--warning' }, MESSAGES.orders.logisticsNote),
      ),
      hideCancel: true,
      confirmText: MESSAGES.common.ok,
    });

  const buyAgain = async (order) => {
    const result = await api.buyAgain(order.id);
    if (!result.ok) return toast.error(result.error.message);
    if (store) store.setCart(result.data.lines, result.data.totals);
    toast.success(MESSAGES.orders.buyAgainDone.replace('{n}', String(result.data.added)));
    return navigate('#/cart');
  };

  offs.push(
    on(page, 'click', async (event) => {
      const target = event.target;
      if (!target.closest) return undefined;
      if (target.closest('[data-action="go-home"]')) return navigate('#/');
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
      if (target.closest('[data-action="pay-order"]')) return payOrder(order);
      if (target.closest('[data-action="cancel-order"]')) return cancelOrder(order);
      if (target.closest('[data-action="confirm-receive"]')) return confirmReceive(order);
      if (target.closest('[data-action="view-logistics"]')) return viewLogistics(order);
      if (target.closest('[data-action="buy-again"]')) return buyAgain(order);
      if (target.closest('[data-action="review-order"]')) {
        const first = (order.items || [])[0];
        return first ? navigate('#/product/' + first.productId + '?tab=reviews') : undefined;
      }
      return undefined;
    }),
  );

  renderTabs();
  load();

  return () => {
    disposed = true;
    if (flashTimer) clearTimeout(flashTimer);
    for (const off of offs) if (typeof off === 'function') off();
  };
}

export default { render, mount };
