/**
 * 页面 · 购物车 page-cart（#/cart，需登录）
 * 文件：src/js/pages/cart.js｜归属：CR-02 子代理 H（交易与会员）
 *
 * 结构（docs/08 §3.4）：① 标题 + 编辑 ② 店铺分组（组头含店铺内全选）
 *   ③ 商品行（勾选 / 图 / 标题 / 规格 / 单价 / 数量步进器 / 小计 / 删除）
 *   ④ 失效商品区（classifyCartLines 派生，不可勾选，可一键清空）
 *   ⑤ 吸底结算栏（<1024）与结算摘要卡（≥1024，两份 UI 靠媒体查询互斥）⑥ 空态 / 全失效空态 ⑦ 结算 Modal
 *
 * 冻结钩子（不得改名或删除）：[data-action="checkout"]、.cart-line、[data-role="empty-state"]、
 *   「购物车还是空的」、[data-action="toggle-all"|"toggle-line"|"remove-line"|"qty-minus"|"qty-plus"]、
 *   [data-control="quantity"]、[data-role="payment-notice"]、[data-role="total-amount"] 等
 * RUL-20：数量控件一律使用 F 的 .qty-stepper（pages.css 的 .stepper 是引导页步骤条，同名会错位）。
 * 金额：一律整数分，只走 calcCartTotals / calcLineTotalCents 与 formatCents。
 */

import {
  DEFAULT_RECEIVER,
  DELIVERY,
  LIMITS,
  MESSAGES,
  PAYMENT_NOTICE,
  classifyCartLines,
} from '../core/constants.js';
import { deliveryPromiseText } from '../core/domain.js';
import { calcCartTotals, calcLineTotalCents, formatCents } from '../core/money.js';
import { validateReceiverAddress, validateReceiverName, validateReceiverPhone } from '../core/validators.js';
import { h, qs, qsa, on, clear } from '../core/dom.js';
import api from '../api/mock-api.js';
import templateApi from '../api/template-api.js';
import addressApi from '../api/address-api.js';
import paymentApi from '../api/payment-api.js';
import toast from '../components/toast.js';
import modal from '../components/modal.js';
import { renderField, setFieldError, getFieldValue, focusField } from '../components/field.js';
import emptyState from '../components/empty-state.js';
import qtyStepper from '../components/qty-stepper.js';
import shopGroup from '../components/shop-group.js';
import skeleton from '../components/skeleton.js';

/** 「去结算({n})」→ ['去结算(', ')']：文案真源仍取自 MESSAGES，页面只补一个数字节点 */
function splitCountLabel(template) {
  const parts = String(template).split('{n}');
  return [parts[0] || '', parts.length > 1 ? parts.slice(1).join('{n}') : ''];
}

const CHECKOUT_PARTS = splitCountLabel(MESSAGES.cart.checkoutCount);
const DELETE_PARTS = splitCountLabel(MESSAGES.cart.deleteSelected);

/** 商品行（有效行）：勾选 / 图 / 标题 / 规格 / 单价 / 数量步进器 / 小计 / 删除 */
function renderLineNode(line, stockMax, onQtyChange) {
  return h(
    'article',
    {
      class: 'cart-line' + (line.selected === true ? ' is-selected' : ''),
      'data-role': 'cart-line',
      dataset: { lineId: line.lineId, productId: line.productId },
    },
    h(
      'label',
      { class: 'cart-line__check' },
      h('input', { type: 'checkbox', class: 'checkbox__input', checked: line.selected === true, 'data-action': 'toggle-line', 'aria-label': '选择 ' + line.title }),
      h('span', { class: 'checkbox__box', 'aria-hidden': 'true' }, '✓'),
    ),
    h(
      'a',
      { class: 'cart-line__thumb', href: '#/product/' + line.productId, tabindex: '-1', 'aria-label': '查看 ' + line.title + ' 详情' },
      line.emoji || '🛍️',
    ),
    h(
      'div',
      { class: 'cart-line__info' },
      h('h3', { class: 'cart-line__title' }, h('a', { class: 'cart-line__title-link', href: '#/product/' + line.productId }, line.title)),
      h('p', { class: 'cart-line__spec' }, MESSAGES.review.specPrefix + (line.specLabel || '')),
    ),
    h('p', { class: 'cart-line__price' }, h('span', { class: 'price price--current' }, formatCents(line.priceCents))),
    h(
      'div',
      { class: 'cart-line__qty' },
      qtyStepper.render({ value: line.qty, min: 1, max: stockMax, size: 'sm', onChange: onQtyChange }),
    ),
    h('p', { class: 'cart-line__subtotal', 'data-role': 'line-subtotal' }, MESSAGES.cart.lineSubtotal + ' ' + formatCents(calcLineTotalCents(line))),
    h('button', { type: 'button', class: 'cart-line__action', 'data-action': 'remove-line' }, MESSAGES.cart.delete),
  );
}

function renderInvalidNode(line) {
  return h(
    'article',
    {
      class: 'invalid-line',
      'data-role': 'invalid-line',
      dataset: { lineId: line.lineId, productId: line.productId, reason: line.reason, reasonLabel: line.reasonLabel },
    },
    h('span', { class: 'invalid-line__thumb', 'aria-hidden': 'true' }, line.emoji || '🛍️'),
    h(
      'div',
      { class: 'invalid-line__info' },
      h('h3', { class: 'invalid-line__title' }, line.title),
      h(
        'p',
        { class: 'invalid-line__meta' },
        h('span', { class: 'invalid-line__spec' }, MESSAGES.review.specPrefix + (line.specLabel || '')),
        h('span', { class: 'invalid-line__reason', 'data-role': 'reason-label' }, line.reasonLabel || ''),
      ),
    ),
    h('button', { type: 'button', class: 'invalid-line__action', 'data-action': 'remove-line' }, MESSAGES.cart.delete),
  );
}

export function render() {
  return h(
    'div',
    { class: 'page__content cart-page' },
    h(
      'div',
      { class: 'page__head' },
      h('h1', { class: 'page__title' }, MESSAGES.cart.title),
      h('button', { type: 'button', class: 'link', 'data-action': 'toggle-edit' }, MESSAGES.cart.edit),
    ),
    h(
      'div',
      { class: 'cart-layout' },
      h('div', { class: 'cart-lines', 'data-role': 'cart-lines' }, skeleton.rows(3, 'cart-line', 'cart-skeleton')),
      h(
        'aside',
        { class: 'cart-summary card', 'data-role': 'cart-summary', hidden: true },
        h('h2', { class: 'cart-summary__title' }, MESSAGES.cart.summaryTitle),
        h('p', { class: 'cart-summary__row' }, h('span', null, '已选商品'), h('span', { 'data-role': 'summary-count' }, '0 件')),
        h('p', { class: 'cart-summary__row' }, h('span', null, MESSAGES.cart.goodsAmount), h('span', { 'data-role': 'total-amount' }, formatCents(0))),
        h('p', { class: 'cart-summary__row' }, h('span', null, MESSAGES.cart.discountLabel), h('span', { 'data-role': 'discount-amount' }, formatCents(0))),
        h('p', { class: 'cart-summary__row' }, h('span', null, MESSAGES.cart.shipping), h('span', null, DELIVERY.FREE_TEXT)),
        h('p', { class: 'cart-summary__row cart-summary__row--total' }, h('span', null, MESSAGES.cart.payable), h('span', { class: 'price price--lg', 'data-role': 'payable-amount' }, formatCents(0))),
        h(
          'button',
          { type: 'button', class: 'btn btn--lg btn--primary btn--block', 'data-action': 'checkout' },
          h('span', { class: 'btn__label' }, CHECKOUT_PARTS[0], h('span', { 'data-role': 'checkout-count' }, '0'), CHECKOUT_PARTS[1]),
        ),
        h(
          'button',
          { type: 'button', class: 'btn btn--lg btn--danger btn--block', 'data-action': 'remove-selected', hidden: true },
          h('span', { class: 'btn__label' }, DELETE_PARTS[0], h('span', { 'data-role': 'remove-selected-count' }, '0'), DELETE_PARTS[1]),
        ),
        h('p', { class: 'cart-summary__note', 'data-role': 'delivery-text' }, ''),
      ),
    ),
    h(
      'div',
      { class: 'cart-checkout-bar', 'data-role': 'checkout-bar', hidden: true },
      h(
        'label',
        { class: 'checkbox cart-checkout-bar__all' },
        h('input', { type: 'checkbox', class: 'checkbox__input', 'data-action': 'toggle-all', 'aria-label': MESSAGES.cart.selectAll }),
        h('span', { class: 'checkbox__box', 'aria-hidden': 'true' }, '✓'),
        h('span', { class: 'checkbox__text' }, MESSAGES.cart.selectAll),
      ),
      h(
        'div',
        { class: 'cart-checkout-bar__amount' },
        h(
          'span',
          { class: 'cart-checkout-bar__line' },
          h('span', { class: 'cart-checkout-bar__selected', 'data-role': 'selected-count' }, MESSAGES.cart.selectedCount.replace('{n}', '0')),
          h('span', { 'data-role': 'bar-total' }, MESSAGES.cart.totalLabel + ' ' + formatCents(0)),
        ),
        h('small', { 'data-role': 'bar-discount' }, MESSAGES.cart.discountLabel + ' ' + formatCents(0)),
      ),
      h(
        'div',
        { class: 'cart-checkout-bar__actions' },
        h(
          'button',
          { type: 'button', class: 'btn btn--md btn--primary', 'data-action': 'checkout' },
          h('span', { class: 'btn__label' }, CHECKOUT_PARTS[0], h('span', { 'data-role': 'checkout-count' }, '0'), CHECKOUT_PARTS[1]),
        ),
        h(
          'button',
          { type: 'button', class: 'btn btn--md btn--danger', 'data-action': 'remove-selected', hidden: true },
          h('span', { class: 'btn__label' }, DELETE_PARTS[0], h('span', { 'data-role': 'remove-selected-count' }, '0'), DELETE_PARTS[1]),
        ),
      ),
    ),
    h('div', { class: 'cart-empty-slot', 'data-role': 'cart-empty-slot' }),
  );
}

export function mount(el, params = {}, ctx = {}) {
  const navigate = ctx.navigate || (() => {});
  const store = ctx.store;
  const offs = [];
  const page = qs('.cart-page', el) || el;
  const container = qs('[data-role="cart-lines"]', page);
  const emptySlot = qs('[data-role="cart-empty-slot"]', page);

  let lines = [];
  let totals = calcCartTotals([]);
  let groups = [];
  let products = new Map();
  let renderedKey = null;
  let editing = false;
  let disposed = false;

  const setText = (selector, text) => {
    const node = qs(selector, page);
    if (node) node.textContent = text;
  };

  /** 商品库存上限：数量控件上限 = min(99, 库存) */
  const stockMaxOf = (productId) => {
    const product = products.get(productId);
    const stock = product && Number.isFinite(Number(product.stock)) ? Math.trunc(Number(product.stock)) : LIMITS.QTY_MAX;
    return Math.max(1, Math.min(LIMITS.QTY_MAX, stock));
  };

  /* ---------------------------- 渲染 ---------------------------- */

  const renderEmptySlot = () => {
    if (!emptySlot) return;
    clear(emptySlot);
    if (!lines.length) {
      emptySlot.appendChild(
        emptyState.render({
          icon: '🛒',
          title: MESSAGES.cart.emptyTitle,
          desc: MESSAGES.cart.emptyDesc,
          primary: { text: MESSAGES.common.goShopping, action: 'go-home' },
        }),
      );
      return;
    }
    if (!groups.length) {
      emptySlot.appendChild(
        emptyState.render({
          icon: '🛒',
          title: MESSAGES.cart.emptyAllInvalidTitle,
          desc: MESSAGES.cart.emptyAllInvalidDesc,
          primary: { text: MESSAGES.cart.clearInvalid, action: 'clear-invalid' },
          secondary: { text: MESSAGES.common.goShopping, action: 'go-home' },
        }),
      );
    }
  };

  const buildInvalidSection = () => {
    const invalid = classifyCartLines(lines, products).invalid;
    const section = h(
      'section',
      { class: 'invalid-lines', 'data-role': 'invalid-lines' },
      h(
        'div',
        { class: 'invalid-lines__head' },
        h('h2', { class: 'invalid-lines__title' }, MESSAGES.cart.invalidTitle.replace('{n}', String(invalid.length))),
        h('button', { type: 'button', class: 'link', 'data-action': 'clear-invalid' }, MESSAGES.cart.clearInvalid),
      ),
    );
    for (const line of invalid) section.appendChild(renderInvalidNode(line));
    return section;
  };

  /** 重建结构（店铺分组 + 失效区 + 空态）；只在「行的集合」发生变化时调用 */
  const renderStructure = () => {
    if (!container) return;
    clear(container);
    groups = shopGroup.groupByShop(classifyCartLines(lines, products).valid);
    for (const group of groups) {
      container.appendChild(
        shopGroup.renderSection({
          shopId: group.shopId,
          shopName: group.shopName || MESSAGES.common.empty,
          count: group.count,
          checked: group.allSelected,
          indeterminate: group.someSelected,
          onToggle: (checked) => setGroupSelected(group, checked),
          children: group.lines.map((line) =>
            renderLineNode(line, stockMaxOf(line.productId), (value, meta) => changeQty(line.lineId, value, meta)),
          ),
        }),
      );
    }
    const invalidCount = classifyCartLines(lines, products).invalidCount;
    if (invalidCount > 0) container.appendChild(buildInvalidSection());
    renderEmptySlot();
    renderedKey = lines.map((line) => line.lineId).join('|');
  };

  /** 刷新所有派生数字与勾选态（不重建 DOM，避免打断数量输入框的焦点） */
  const paint = () => {
    const count = totals.itemCount;
    for (const node of qsa('[data-role="selected-count"]', page)) node.textContent = MESSAGES.cart.selectedCount.replace('{n}', String(count));
    for (const node of qsa('[data-role="checkout-count"]', page)) node.textContent = String(count);
    for (const node of qsa('[data-role="remove-selected-count"]', page)) node.textContent = String(count);
    setText('[data-role="summary-count"]', count + ' 件');
    setText('[data-role="total-amount"]', formatCents(totals.goodsCents));
    setText('[data-role="discount-amount"]', formatCents(totals.discountCents));
    setText('[data-role="payable-amount"]', formatCents(totals.payableCents));
    setText('[data-role="bar-total"]', MESSAGES.cart.totalLabel + ' ' + formatCents(totals.payableCents));
    setText('[data-role="bar-discount"]', MESSAGES.cart.discountLabel + ' ' + formatCents(totals.discountCents));
    setText('[data-role="delivery-text"]', deliveryPromiseText(Date.now()));

    for (const node of qsa('[data-role="cart-line"]', page)) {
      const line = lines.find((item) => item.lineId === node.dataset.lineId);
      if (!line) continue;
      node.classList.toggle('is-selected', line.selected === true);
      const box = qs('[data-action="toggle-line"]', node);
      if (box) box.checked = line.selected === true;
      const subtotal = qs('[data-role="line-subtotal"]', node);
      if (subtotal) subtotal.textContent = MESSAGES.cart.lineSubtotal + ' ' + formatCents(calcLineTotalCents(line));
      const stepper = qs('[data-role="qty-stepper"]', node);
      if (stepper) qtyStepper.setValue(stepper, line.qty);
    }

    const valid = classifyCartLines(lines, products).valid;
    qsa('[data-role="shop-group"]', page).forEach((section, index) => {
      const group = groups[index];
      if (!group) return;
      const box = qs('[data-action="toggle-shop"]', section);
      if (!box) return;
      box.checked = group.allSelected;
      box.indeterminate = group.someSelected;
    });

    const all = qs('[data-action="toggle-all"]', page);
    if (all) all.checked = valid.length > 0 && valid.every((line) => line.selected === true);

    const visible = valid.length > 0;
    const summary = qs('[data-role="cart-summary"]', page);
    const bar = qs('[data-role="checkout-bar"]', page);
    if (summary) summary.hidden = !visible;
    if (bar) bar.hidden = !visible;
    for (const button of qsa('[data-action="checkout"]', page)) button.disabled = !totals.hasSelection;
    for (const button of qsa('[data-action="remove-selected"]', page)) button.disabled = count === 0;
  };

  const renderAll = () => {
    renderStructure();
    paint();
  };

  const syncFrom = (data, options = {}) => {
    lines = Array.isArray(data.lines) ? data.lines : [];
    totals = data.totals || calcCartTotals(lines);
    if (store) store.setCart(lines, totals);
    const key = lines.map((line) => line.lineId).join('|');
    if (options.rebuild === true || key !== renderedKey) renderStructure();
    paint();
  };

  /* ---------------------------- 交互 ---------------------------- */

  const setGroupSelected = async (group, checked) => {
    let result = null;
    for (const line of group.lines) {
      result = await api.updateCartLine({ lineId: line.lineId, selected: checked });
      if (!result.ok) return toast.error(result.error.message);
    }
    if (result && result.ok) syncFrom(result.data);
    return undefined;
  };

  const changeQty = async (lineId, value, meta = {}) => {
    const reason = meta.reason || 'step';
    const result = await api.updateCartLine({ lineId, qty: value });
    if (!result.ok) {
      toast.info(result.error.message);
      return;
    }
    syncFrom(result.data);
    if (reason === 'limit') toast.info(MESSAGES.quantity.limit);
    else if (reason === 'blur-invalid') toast.info(MESSAGES.quantity.invalid);
    else if (reason === 'blur-over') toast.info(MESSAGES.quantity.stock.replace('{n}', String(meta.max)));
  };

  const removeLine = (line) => {
    modal.confirm({
      title: MESSAGES.cart.removeTitle,
      content: MESSAGES.cart.removeConfirm.replace('{title}', line.title),
      confirmText: MESSAGES.cart.delete,
      danger: true,
      onConfirm: async () => {
        const result = await api.removeCartLine(line.lineId);
        if (!result.ok) return toast.error(result.error.message);
        syncFrom(result.data, { rebuild: true });
        toast.success(MESSAGES.cart.removed);
        return true;
      },
    });
  };

  const clearInvalid = async () => {
    const invalid = classifyCartLines(lines, products).invalid;
    if (!invalid.length) return;
    let result = null;
    for (const line of invalid) {
      result = await api.removeCartLine(line.lineId);
      if (!result.ok) return toast.error(result.error.message);
    }
    if (result && result.ok) {
      syncFrom(result.data, { rebuild: true });
      toast.success(MESSAGES.cart.removed);
    }
    return undefined;
  };

  const removeSelected = () => {
    const selected = lines.filter((line) => line.selected === true);
    if (!selected.length) return;
    modal.confirm({
      title: MESSAGES.cart.removeTitle,
      content: MESSAGES.cart.removeConfirm.replace('{title}', selected.length + ' 件商品'),
      confirmText: MESSAGES.cart.delete,
      danger: true,
      onConfirm: async () => {
        let result = null;
        for (const line of selected) {
          result = await api.removeCartLine(line.lineId);
          if (!result.ok) return toast.error(result.error.message);
        }
        if (result && result.ok) {
          syncFrom(result.data, { rebuild: true });
          toast.success(MESSAGES.cart.removed);
        }
        return true;
      },
    });
  };

  const toggleEdit = (force) => {
    editing = typeof force === 'boolean' ? force : !editing;
    page.classList.toggle('is-editing', editing);
    const button = qs('[data-action="toggle-edit"]', page);
    if (button) button.textContent = editing ? MESSAGES.cart.editDone : MESSAGES.cart.edit;
    for (const node of qsa('[data-action="checkout"]', page)) node.hidden = editing;
    for (const node of qsa('[data-action="remove-selected"]', page)) node.hidden = !editing;
    paint();
  };

  const checkout = async () => {
    if (!totals.hasSelection) return;
    // QA-05：优先回填本账号已保存的收货信息；无保存时退回当前登录用户信息，最后才用演示默认值
    const savedRes = await api.getReceiver().catch(() => null);
    const saved = savedRes && savedRes.ok ? (savedRes.data && savedRes.data.receiver) : null;
    const sessRes = await api.getSession().catch(() => null);
    const me = sessRes && sessRes.ok ? (sessRes.data && sessRes.data.user) : null;
    const fallback = me && me.phone && me.phone !== DEFAULT_RECEIVER.phone
      ? { name: me.nickname || '', phone: me.phone, address: '' }
      : { ...DEFAULT_RECEIVER };
    // 地址簿：有地址 → 默认地址预选；无地址 → 提示先添加（仍允许手填，兼容老流程）
    const addressList = await addressApi.listAddresses().catch(() => null);
    const bookDefault = addressList && addressList.ok ? addressList.data.defaultAddress : null;
    const hasBook = Boolean(addressList && addressList.ok && addressList.data.list.length);
    const receiver = bookDefault
      ? { name: bookDefault.name, phone: bookDefault.phone, address: bookDefault.address }
      : (saved || fallback);
    const nameField = renderField({ name: 'receiverName', label: '收货人', value: receiver.name, autocomplete: 'name', maxlength: 12, required: true });
    const phoneField = renderField({ name: 'receiverPhone', label: '收货手机号', type: 'tel', value: receiver.phone, inputmode: 'numeric', autocomplete: 'tel', maxlength: 11, required: true });
    const addressField = renderField({ name: 'receiverAddress', label: '详细地址', type: 'textarea', value: receiver.address, maxlength: 60, required: true });
    const content = h(
      'div',
      { class: 'checkout-modal' },
      h('div', { class: 'checkout-modal__address', 'data-role': 'checkout-address' },
        hasBook
          ? h('span', null, '收货地址：' + (bookDefault ? bookDefault.name + ' ' + bookDefault.phone + ' · ' + bookDefault.address : '请选择'))
          : h('span', { class: 'notice notice--warning' }, '请先添加收货地址'),
        h('a', { class: 'link', href: '#/addresses' }, hasBook ? '切换/管理 ›' : '＋新增地址')),
      h('ul', { class: 'checkout-modal__items' }, totals.selectedLines.slice(0, 3).map((line) => h('li', null, line.title + ' × ' + line.qty + ' · ' + formatCents(calcLineTotalCents(line))))),
      h('p', { class: 'checkout-modal__row' }, h('span', null, MESSAGES.cart.goodsAmount), h('span', null, formatCents(totals.goodsCents))),
      h('p', { class: 'checkout-modal__row' }, h('span', null, MESSAGES.cart.discountLabel), h('span', null, formatCents(totals.discountCents))),
      h('p', { class: 'checkout-modal__row' }, h('span', null, MESSAGES.cart.shipping), h('span', null, DELIVERY.FREE_TEXT)),
      h('p', { class: 'checkout-modal__row checkout-modal__row--total' }, h('span', null, MESSAGES.cart.payable), h('span', { class: 'price' }, formatCents(totals.payableCents))),
      nameField,
      phoneField,
      addressField,
      h('p', { class: 'notice notice--warning', 'data-role': 'payment-notice' }, PAYMENT_NOTICE),
      // 「保存为清单」：次级按钮（不是提交），点它弹独立命名框，绝不会顺带下单
      h(
        'div',
        { class: 'checkout-modal__save' },
        h('button', { type: 'button', class: 'btn btn--secondary', 'data-action': 'save-template' }, '保存为清单'),
        h('p', { class: 'checkout-modal__hint' }, '把这次勾选的商品存成清单，下次一键加入；清单只记商品和数量，下单按当时价格。'),
      ),
    );
    // 「保存为清单」：独立命名弹窗，**不影响**本次结算（次级按钮 + 单独确认框，防误触）
    const onSaveTemplate = async () => {
      const nameField = h('input', { class: 'input', type: 'text', maxlength: '20', placeholder: '例如 日用品组合' });
      const confirmed = await modal.confirm({
        title: '保存为清单',
        content: nameField,
        confirmText: '保存',
        cancelText: '取消',
      });
      if (disposed || !confirmed) return;
      const result = await templateApi.saveTemplateFromCart({ name: nameField.value });
      if (disposed) return;
      if (!result.ok) return toast.error(result.error.message);
      return toast.success('已保存清单「' + result.data.template.name + '」');
    };
    content.addEventListener('click', (event) => {
      if (!event.target.closest('[data-action="save-template"]')) return;
      event.preventDefault();
      event.stopPropagation();
      onSaveTemplate();
    });

    modal.open({
      title: MESSAGES.cart.checkoutTitle,
      size: 'lg',
      content,
      confirmText: MESSAGES.cart.submitOrder,
      onConfirm: async (dialog) => {
        const nameCheck = validateReceiverName(getFieldValue(nameField));
        const phoneCheck = validateReceiverPhone(getFieldValue(phoneField));
        const addressCheck = validateReceiverAddress(getFieldValue(addressField));
        setFieldError(nameField, nameCheck.ok ? '' : nameCheck.message);
        setFieldError(phoneField, phoneCheck.ok ? '' : phoneCheck.message);
        setFieldError(addressField, addressCheck.ok ? '' : addressCheck.message);
        if (!nameCheck.ok) return focusField(nameField), false;
        if (!phoneCheck.ok) return focusField(phoneField), false;
        if (!addressCheck.ok) return focusField(addressField), false;
        // 支付选择（演示）：校验通过后只生成支付草稿并进入支付方式选择页；此时不建单、不扣库存、不动购物车
        const receiver = { name: getFieldValue(nameField), phone: getFieldValue(phoneField), address: getFieldValue(addressField) };
        const userId = (me && me.id) || (store && store.getState().user && store.getState().user.id) || '';
        const draftResult = paymentApi.createDraft({
          userId,
          receiver,
          lines: totals.selectedLines,
          totals,
          products,
        });
        if (!draftResult.ok) {
          dialog.setError(draftResult.error.message);
          return false;
        }
        toast.info('请选择支付方式并确认（演示：不真实扣款）');
        navigate('#/pay/' + encodeURIComponent(draftResult.draft.id));
        return true;
      },
    });
  };

  const load = async () => {
    const [cartResult, productResult] = await Promise.all([api.getCart(), api.getProducts({})]);
    if (disposed) return;
    if (productResult && productResult.ok) {
      products = new Map(productResult.data.list.map((product) => [product.id, product]));
    }
    if (!cartResult.ok) {
      toast.error(cartResult.error.message);
      if (container) {
        clear(container);
        container.appendChild(
          h(
            'div',
            { class: 'block-error' },
            h('p', null, MESSAGES.common.loadFailed),
            h('button', { type: 'button', class: 'btn btn--sm btn--secondary', onClick: () => load() }, MESSAGES.common.retry),
          ),
        );
      }
      return;
    }
    lines = cartResult.data.lines;
    totals = cartResult.data.totals || calcCartTotals(lines);
    if (store) store.setCart(lines, totals);
    renderAll();
  };

  offs.push(
    on(page, 'click', (event) => {
      const target = event.target;
      if (!target.closest) return undefined;
      // CA-5 修复：编辑分支必须先于「行查找」判定，编辑按钮不在购物车行内也能命中
      if (target.closest('[data-action="toggle-edit"]')) return toggleEdit();
      if (target.closest('[data-action="go-home"]')) return navigate('#/');
      if (target.closest('[data-action="checkout"]')) return checkout();
      if (target.closest('[data-action="clear-invalid"]')) return clearInvalid();
      if (target.closest('[data-action="remove-selected"]')) return removeSelected();
      const lineEl = target.closest('[data-role="cart-line"], [data-role="invalid-line"]');
      if (!lineEl) return undefined;
      const line = lines.find((item) => item.lineId === lineEl.dataset.lineId);
      if (!line) return undefined;
      if (target.closest('[data-action="remove-line"]')) return removeLine(line);
      return undefined;
    }),
  );

  offs.push(
    on(page, 'change', async (event) => {
      const target = event.target;
      if (!target || !target.matches) return;
      if (target.matches('[data-action="toggle-all"]')) {
        const all = qs('[data-action="toggle-all"]', page);
        const result = await api.setAllCartSelected(Boolean(all && all.checked));
        if (result.ok) syncFrom(result.data);
        return;
      }
      const lineEl = target.closest('[data-role="cart-line"], [data-role="invalid-line"]');
      if (!lineEl) return;
      if (target.matches('[data-action="toggle-line"]')) {
        const result = await api.updateCartLine({ lineId: lineEl.dataset.lineId, selected: target.checked === true });
        if (result.ok) syncFrom(result.data);
      }
    }),
  );

  load();

  return () => {
    disposed = true;
    for (const off of offs) if (typeof off === 'function') off();
  };
}

export default { render, mount };
