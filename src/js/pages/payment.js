/**
 * 页面 · 支付方式选择（演示）page-payment（#/pay/:draft，需登录）
 * ------------------------------------------------------------------
 * 流程：购物车结算弹窗校验通过 → 只写支付草稿（sessionStorage）→ 本页选择支付方式 → 用户点击演示确认
 *       → 才调用一次既有 createOrder（带 clientToken 幂等）→ 订单记录 paymentMethod / paymentMethodLabel / paymentStatus。
 *
 * 演示边界（用户裁决）：
 *   · 微信支付 / 数字人民币 / 云闪付：只展示渠道说明与「未接入真实商户、不真实扣款、不拉起 App」提示，
 *     点击「模拟支付成功并提交订单」仅落本地演示订单；不加载任何真实支付 SDK、不生成真实支付链接/二维码。
 *   · 银行卡转账：只读展示订单卖家（企业）预填的对公账户（按卖家分组）；种子商家展示明确标注的演示账户；
 *     真实企业未填写 → 「该商家尚未填写对公账户，请选择其他方式或联系商家」，不编造、不展示个人账户、不套用他人账户；
 *     点击「我已完成转账（演示）」才建单，不验证真实银行到账、不伪造回执。
 *   · 取消/返回购物车/超时失效：不创建订单、不扣库存；草稿仅在 sessionStorage，刷新不丢、不重复建单。
 *
 * 契约：render(params, ctx) → HTMLElement；mount(el, params, ctx) → cleanup
 */

import { h, qs, clear, on } from '../core/dom.js';
import { formatCents } from '../core/money.js';
import { formatAccountNo } from '../core/corporate-account.js';
import {
  PAYMENT_METHODS,
  PAYMENT_DRAFT_TTL_MS,
  cartSignatureOf,
  groupLinesBySeller,
  paymentMethodOf,
} from '../core/payment.js';
import api from '../api/mock-api.js';
import paymentApi from '../api/payment-api.js';
import identityApi from '../api/identity-api.js';
import toast from '../components/toast.js';

const CHANNEL_EXTRA = {
  wechat: '本演示不会生成真实支付二维码或预支付单，也不提供跳转微信 App 的按钮。',
  'digital-rmb': '本演示不会调用数字银行/数字人民币 SDK 或子钱包，也不提供跳转数字人民币 App 的按钮。',
  unionpay: '本演示不会生成银联支付链接或二维码，也不提供跳转云闪付 App 的按钮。',
};

export function render() {
  return h(
    'div',
    { class: 'page__content payment-page', 'data-role': 'payment-page', dataset: { state: 'loading', method: '' } },
    h(
      'div',
      { class: 'payment-head' },
      h('h1', { class: 'page__title' }, '确认支付（演示）'),
      h('span', { class: 'payment-demo-pill', 'data-role': 'payment-demo-pill' }, '演示环境 · 不真实扣款'),
    ),
    h(
      'p',
      { class: 'payment-lead', 'data-role': 'payment-demo-banner', role: 'note' },
      '演示环境：未接入真实商户或支付机构，不会真实扣款；四种方式均为演示，确认后仅在本机生成演示订单。微信 / 数字人民币 / 云闪付不会拉起真实 App，银行卡转账不验证真实银行到账。',
    ),
    h('div', { class: 'payment-body', 'data-role': 'payment-body' }, h('div', { class: 'skeleton skeleton--row' })),
  );
}

export function mount(el, params = {}, ctx = {}) {
  const page = qs('.payment-page', el) || el;
  const body = qs('[data-role="payment-body"]', page);
  const store = ctx.store;
  const navigate = ctx.navigate || ((hash) => { if (typeof location !== 'undefined') location.hash = hash; });
  const draftId = String((params.params && params.params.draft) || '');
  const offs = [];
  let disposed = false;
  let submitting = false;
  let draft = null;
  let groups = [];
  let selected = 'wechat';
  let confirmBtn = null;
  let cancelBtn = null;
  let detailHost = null;
  let errorEl = null;

  const setState = (state) => { page.dataset.state = state; };

  const showError = (message) => {
    if (!errorEl) return;
    const text = String(message || '');
    errorEl.hidden = !text;
    errorEl.textContent = text;
  };

  /* ---------------------------- 失效 / 已完成态 ---------------------------- */

  const paintNotice = (kind, title, desc, actions) => {
    setState(kind);
    if (!body) return;
    clear(body);
    body.appendChild(
      h(
        'div',
        { class: 'card payment-notice payment-notice--' + kind, 'data-role': kind === 'confirmed' ? 'payment-confirmed' : 'payment-invalid', role: 'status' },
        h('p', { class: 'payment-notice__icon', 'aria-hidden': 'true' }, kind === 'confirmed' ? '✅' : '🧾'),
        h('h2', { class: 'payment-notice__title' }, title),
        h('p', { class: 'payment-notice__desc' }, desc),
        h('div', { class: 'payment-notice__actions' }, ...actions),
      ),
    );
  };

  const goCart = () => navigate('#/cart');
  const goOrders = (orderId) => navigate('#/orders' + (orderId ? '?focus=' + encodeURIComponent(orderId) : ''));

  const paintInvalid = (status) => {
    if (status === 'expired') {
      paintNotice('invalid', '支付信息已过期', '支付草稿已超过 ' + Math.round(PAYMENT_DRAFT_TTL_MS / 60000) + ' 分钟有效期。未创建订单、未扣库存、未真实扣款；请返回购物车重新提交订单。', [
        h('button', { type: 'button', class: 'btn btn--md btn--primary', 'data-action': 'go-cart' }, '返回购物车'),
        h('button', { type: 'button', class: 'btn btn--md btn--secondary', 'data-action': 'go-orders' }, '查看我的订单'),
      ]);
      return;
    }
    paintNotice('invalid', '支付信息已失效', '支付草稿不存在、已取消或不属于当前账号。未创建订单、未扣库存；请返回购物车重新提交订单。', [
      h('button', { type: 'button', class: 'btn btn--md btn--primary', 'data-action': 'go-cart' }, '返回购物车'),
      h('button', { type: 'button', class: 'btn btn--md btn--secondary', 'data-action': 'go-orders' }, '查看我的订单'),
    ]);
  };

  const paintConfirmed = () => {
    const orderId = draft && draft.orderId ? draft.orderId : '';
    paintNotice('confirmed', '支付已确认（演示）', '该支付草稿已完成演示确认，订单 ' + (orderId || '—') + ' 已生成。刷新或重复进入不会重复建单、不会重复扣减库存；未发生真实扣款。', [
      h('button', { type: 'button', class: 'btn btn--md btn--primary', 'data-action': 'go-order', 'data-order': orderId }, '查看订单详情'),
      h('button', { type: 'button', class: 'btn btn--md btn--secondary', 'data-action': 'go-cart' }, '返回购物车'),
    ]);
  };

  /* ---------------------------- 银行转账分组 ---------------------------- */

  const resolveGroups = () => {
    const raw = groupLinesBySeller(draft.lines, null);
    return raw.map((group) => {
      let info = null;
      try {
        const res = identityApi.getSellerCheckout(group.sellerKey);
        info = res && res.ok ? res.data : null;
      } catch (error) { info = null; }
      const account = info && info.account ? info.account : null;
      const filled = Boolean(account && /^\d{8,32}$/.test(String(account.accountNo || '')));
      return {
        ...group,
        sellerName: (info && info.sellerName) || group.name || '商家',
        account: filled ? account : null,
        demo: Boolean(info && info.demo && filled),
        missing: !filled,
      };
    });
  };

  const bankGroupNode = (group) => {
    const filled = !group.missing && group.account;
    const rows = [
      ['开户名', 'bank-account-name', group.account ? group.account.accountName : ''],
      ['开户行', 'bank-account-bank', group.account ? group.account.bankName : ''],
      ['支行', 'bank-account-branch', group.account ? group.account.branchName : ''],
    ];
    return h(
      'article',
      {
        class: 'bank-group' + (filled ? '' : ' bank-group--missing'),
        'data-role': 'bank-seller-group',
        dataset: { sellerKey: group.sellerKey, accountStatus: filled ? (group.demo ? 'demo' : 'filled') : 'missing' },
      },
      h(
        'div',
        { class: 'bank-group__head' },
        h('h3', { class: 'bank-group__name', 'data-role': 'bank-seller-name' }, group.sellerName),
        h('span', { class: 'bank-group__amount', 'data-role': 'bank-seller-amount' }, '应付 ' + formatCents(group.subtotalCents)),
        filled && group.demo ? h('span', { class: 'tag tag--warning', 'data-role': 'bank-demo-tag' }, '演示账户') : null,
        filled && !group.demo ? h('span', { class: 'tag tag--info', 'data-role': 'bank-filled-tag' }, '企业预填对公账户') : null,
      ),
      h(
        'p',
        { class: 'bank-group__items', 'data-role': 'bank-seller-items' },
        group.lines.map((line) => line.title + ' × ' + line.qty + '（' + formatCents(line.priceCents * line.qty) + '）').join('；')
          + ' · 共 ' + group.itemCount + ' 件',
      ),
      filled
        ? h(
            'dl',
            { class: 'bank-account', 'data-role': 'bank-account' },
            ...rows.map(([label, role, value]) => h(
              'div',
              { class: 'bank-account__row' },
              h('dt', null, label),
              h('dd', { 'data-role': role }, value),
            )),
            h(
              'div',
              { class: 'bank-account__row bank-account__row--no' },
              h('dt', null, '对公账号'),
              h(
                'dd',
                { class: 'bank-account__no' },
                h('span', { 'data-role': 'bank-account-no' }, group.account.formattedAccountNo || formatAccountNo(group.account.accountNo)),
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'btn btn--sm btn--secondary bank-copy',
                    'data-action': 'copy-account',
                    'data-account': group.account.accountNo,
                    'aria-label': '复制 ' + group.sellerName + ' 的对公账号',
                  },
                  '复制账号',
                ),
              ),
            ),
          )
        : h('p', { class: 'bank-missing', 'data-role': 'bank-missing-notice', role: 'alert' }, '该商家尚未填写对公账户，请选择其他方式或联系商家'),
      filled
        ? h(
            'p',
            { class: 'bank-group__note', 'data-role': group.demo ? 'bank-demo-note' : 'bank-filled-note' },
            group.demo
              ? '演示账户：种子商家预置的演示对公账户，非真实银行账户，请勿转账。'
              : '由该企业在企业资料中预填（演示保存于本机）；请核对户名、开户行与账号后再转账。',
          )
        : null,
    );
  };

  /* ---------------------------- 支付方式面板 ---------------------------- */

  const methodPanelNode = (def) => {
    const parts = [
      h(
        'div',
        { class: 'pay-panel__channel' },
        h('h2', { class: 'pay-panel__title' }, def.icon + ' ' + def.channel),
        h('p', { class: 'pay-panel__desc' }, def.desc),
      ),
      h('p', { class: 'pay-demo-warning', 'data-role': 'pay-demo-warning', role: 'note' }, '⚠ ' + def.demoNotice),
    ];
    if (def.key !== 'bank-transfer') {
      parts.push(h('p', { class: 'pay-panel__extra', 'data-role': 'channel-demo-note' }, CHANNEL_EXTRA[def.key] || ''));
      parts.push(h(
        'ul',
        { class: 'pay-panel__steps', 'data-role': 'demo-pay-steps' },
        h('li', null, '点击下方「' + def.confirmText + '」表示你了解这是演示，不会发生真实支付；'),
        h('li', null, '系统仅调用一次本地下单接口生成演示订单，并在订单上记录所选方式与演示状态；'),
        h('li', null, '不会真实扣款、不会生成真实支付凭证或回执。'),
      ));
    } else {
      parts.push(h('div', { class: 'bank-groups', 'data-role': 'bank-groups' }, ...groups.map(bankGroupNode)));
      parts.push(h(
        'p',
        { class: 'bank-demo-bottom', 'data-role': 'bank-transfer-demo-note', role: 'note' },
        '演示：不验证真实银行到账，仅记录选择与确认。请勿向演示账户转账；真实企业未填写对公账户时不会展示任何替代账户或个人账户。',
      ));
    }
    return h('section', { class: 'pay-panel pay-panel--' + def.key, 'data-role': 'payment-panel', dataset: { method: def.key } }, ...parts);
  };

  const syncConfirmState = () => {
    if (!confirmBtn) return;
    const def = paymentMethodOf(selected);
    const missingBlocked = Boolean(def && def.key === 'bank-transfer' && groups.some((group) => group.missing));
    confirmBtn.disabled = submitting || missingBlocked;
    confirmBtn.textContent = submitting ? '处理中…（演示，请稍候）' : (def ? def.confirmText : '请先选择支付方式');
    confirmBtn.dataset.method = selected;
    confirmBtn.setAttribute('aria-busy', submitting ? 'true' : 'false');
    confirmBtn.classList.toggle('is-disabled-by-account', !submitting && missingBlocked);
    if (cancelBtn) cancelBtn.disabled = submitting;
  };

  const paintSelection = () => {
    const def = paymentMethodOf(selected);
    page.dataset.method = selected;
    for (const option of Array.from(page.querySelectorAll('[data-role="pay-method-option"]'))) {
      const active = option.dataset.method === selected;
      option.classList.toggle('is-selected', active);
      const input = option.querySelector('input[type="radio"]');
      if (input) input.checked = active;
    }
    if (detailHost) {
      clear(detailHost);
      if (def) detailHost.appendChild(methodPanelNode(def));
    }
    syncConfirmState();
    if (def && def.key === 'bank-transfer' && groups.some((group) => group.missing)) {
      showError('部分商家尚未填写对公账户，无法选择银行卡转账；请改选其他支付方式或联系商家。');
    } else {
      showError('');
    }
  };

  const selectMethod = (key) => {
    if (submitting) return;
    const def = paymentMethodOf(key);
    if (!def) return;
    selected = def.key;
    paintSelection();
  };

  /* ---------------------------- 演示确认 → 建单 ---------------------------- */

  const confirmPayment = async () => {
    if (submitting || disposed || !draft) return;
    const def = paymentMethodOf(selected);
    if (!def) { showError('请先选择支付方式'); return; }
    if (def.key === 'bank-transfer' && groups.some((group) => group.missing || !group.account)) {
      showError('该商家尚未填写对公账户，请选择其他方式或联系商家');
      return;
    }
    // 防重复提交锁：同步置位，第二次点击直接忽略
    submitting = true;
    showError('');
    syncConfirmState();
    try {
      // ① 购物车一致性：草稿生成后购物车被其它标签页修改/清空 → 不建单，回购物车重新确认
      const cartRes = await api.getCart();
      if (disposed) return;
      if (!cartRes.ok) {
        showError((cartRes.error && cartRes.error.message) || '购物车读取失败，请返回购物车重试');
        toast.error('购物车读取失败，未创建订单');
        return;
      }
      const currentSignature = cartSignatureOf(cartRes.data.totals.selectedLines);
      if (currentSignature !== draft.signature) {
        showError('购物车内容已变化（或已在别处结算），未创建订单；请返回购物车重新确认后下单。');
        toast.info('购物车已变化，请返回购物车重新结算');
        return;
      }
      // ② 仅调用一次既有 createOrder；clientToken 幂等 + 勾选行签名二次校验（API 侧也校验）
      const result = await api.createOrder({
        receiver: draft.receiver,
        paymentMethod: def.key,
        clientToken: draft.clientToken,
        expectedLineSignature: draft.signature,
      });
      if (disposed) return;
      if (!result.ok) {
        showError((result.error && result.error.message) || '订单提交失败，请重试');
        toast.error((result.error && result.error.message) || '订单提交失败，请重试');
        return;
      }
      const order = result.data.order;
      if (store) store.setCart(result.data.lines, result.data.totals);
      paymentApi.markConfirmed(draft.id, order.id, Date.now());
      draft = paymentApi.readDraft(draft.id) || { ...draft, status: 'confirmed', orderId: order.id };
      toast.success(def.key === 'bank-transfer'
        ? '已记录「我已完成转账（演示）」：订单已生成，未验证真实银行到账、未真实扣款'
        : '模拟支付成功（演示）：订单已生成，未发生真实扣款');
      navigate('#/orders?focus=' + encodeURIComponent(order.id));
    } catch (error) {
      if (!disposed) {
        const message = '下单失败：' + ((error && error.message) || '未知错误') + '；未发生真实扣款，请重试或返回购物车';
        showError(message);
        toast.error(message);
      }
    } finally {
      if (!disposed) {
        submitting = false;
        syncConfirmState();
      }
    }
  };

  const copyText = async (text) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (error) { /* 回退到 execCommand */ }
    try {
      const helper = document.createElement('textarea');
      helper.value = text;
      helper.setAttribute('readonly', '');
      helper.style.position = 'fixed';
      helper.style.top = '-1000px';
      helper.style.opacity = '0';
      document.body.appendChild(helper);
      helper.select();
      const done = typeof document.execCommand === 'function' && document.execCommand('copy');
      helper.remove();
      return Boolean(done);
    } catch (error) {
      return false;
    }
  };

  const cancelPayment = () => {
    if (submitting || disposed) return;
    if (draft && draft.id) paymentApi.discardDraft(draft.id);
    toast.info('已取消支付，未创建订单、未扣库存（演示）');
    goCart();
  };

  /* ---------------------------- 正常支付选择态 ---------------------------- */

  const paintReady = () => {
    setState('ready');
    if (!body) return;
    clear(body);
    const totals = draft.totals || {};
    const receiver = draft.receiver || {};
    const summary = h(
      'section',
      { class: 'card payment-summary', 'data-role': 'payment-summary', 'aria-label': '订单摘要' },
      h(
        'div',
        { class: 'section__head' },
        h('h2', { class: 'section__title' }, '订单摘要'),
        h('span', { class: 'payment-summary__count', 'data-role': 'payment-item-count' }, '共 ' + String(totals.itemCount || 0) + ' 件 · ' + String(draft.lines.length) + ' 种商品'),
      ),
      h(
        'p',
        { class: 'payment-receiver', 'data-role': 'payment-receiver' },
        h('span', { class: 'payment-receiver__label' }, '收货信息'),
        h('span', { class: 'payment-receiver__value' }, (receiver.name || '—') + ' · ' + (receiver.phone || '—') + ' · ' + (receiver.address || '—')),
      ),
      h(
        'ul',
        { class: 'payment-items', 'data-role': 'payment-items' },
        ...draft.lines.map((line) => h(
          'li',
          { class: 'payment-item', 'data-role': 'payment-item', dataset: { productId: line.productId, sellerKey: (line.seller && line.seller.key) || '' } },
          h('span', { class: 'payment-item__emoji', 'aria-hidden': 'true' }, line.emoji || '🛍️'),
          h('span', { class: 'payment-item__main' },
            h('span', { class: 'payment-item__title' }, line.title),
            h('span', { class: 'payment-item__spec' }, (line.specLabel || '默认规格') + ' × ' + line.qty)),
          h('span', { class: 'payment-item__subtotal' }, formatCents(line.priceCents * line.qty)),
        )),
      ),
      h(
        'div',
        { class: 'payment-totals' },
        h('p', { class: 'payment-totals__row' }, h('span', null, '商品总额'), h('span', { 'data-role': 'payment-goods' }, formatCents(totals.goodsCents || 0))),
        h('p', { class: 'payment-totals__row' }, h('span', null, '已优惠（较原价）'), h('span', { 'data-role': 'payment-discount' }, formatCents(totals.discountCents || 0))),
        h('p', { class: 'payment-totals__row' }, h('span', null, '运费'), h('span', null, '免运费')),
        h(
          'p',
          { class: 'payment-totals__row payment-totals__row--total' },
          h('span', null, '应付合计（演示）'),
          h('strong', { class: 'price price--lg', 'data-role': 'payment-payable' }, formatCents(totals.payableCents || 0)),
        ),
      ),
    );

    const methods = h(
      'fieldset',
      { class: 'card payment-methods', 'data-role': 'payment-methods' },
      h('legend', { class: 'section__title payment-methods__legend' }, '选择支付方式（演示）'),
      h('p', { class: 'payment-methods__hint' }, '四种方式均为演示确认：不会真实扣款、不会拉起任何第三方 App；银行卡转账仅展示订单卖家预填的对公账户。'),
      h(
        'div',
        { class: 'payment-methods__list', role: 'radiogroup', 'aria-label': '支付方式' },
        ...PAYMENT_METHODS.map((item) => h(
          'label',
          { class: 'pay-option', 'data-role': 'pay-method-option', dataset: { method: item.key } },
          h('input', {
            type: 'radio',
            class: 'pay-option__input',
            name: 'paymentMethod',
            value: item.key,
            'data-action': 'select-method',
            checked: item.key === selected ? true : null,
          }),
          h('span', { class: 'pay-option__icon', 'aria-hidden': 'true' }, item.icon),
          h('span', { class: 'pay-option__text' },
            h('span', { class: 'pay-option__label' }, item.label),
            h('span', { class: 'pay-option__desc' }, item.key === 'bank-transfer' ? '向订单卖家的对公银行账户转账（展示企业预填账户）' : item.desc)),
          h('span', { class: 'tag tag--warning pay-option__demo' }, '演示'),
        )),
      ),
    );

    detailHost = h('div', { class: 'payment-detail', 'data-role': 'payment-method-detail', 'aria-live': 'polite' });
    confirmBtn = h('button', { type: 'button', class: 'btn btn--lg btn--primary payment-confirm', 'data-action': 'confirm-payment', 'data-role': 'confirm-payment' }, '模拟支付成功并提交订单');
    cancelBtn = h('button', { type: 'button', class: 'btn btn--lg btn--secondary payment-cancel', 'data-action': 'cancel-payment', 'data-role': 'cancel-payment' }, '取消支付，返回购物车');
    errorEl = h('p', { class: 'payment-error', 'data-role': 'payment-error', role: 'alert', hidden: true });
    const actions = h(
      'div',
      { class: 'payment-actions', 'data-role': 'payment-actions' },
      errorEl,
      h('div', { class: 'payment-actions__buttons' }, confirmBtn, cancelBtn),
      h('p', { class: 'payment-actions__hint' }, '点击确认前不会创建订单、不会扣减库存；取消或返回购物车同样不建单。确认后订单状态为「待发货」（演示订单，未真实收款）。'),
    );

    body.appendChild(h('div', { class: 'payment-layout' }, h('div', { class: 'payment-layout__main' }, methods, detailHost), h('div', { class: 'payment-layout__side' }, summary)));
    body.appendChild(actions);
    paintSelection();
  };

  /* ---------------------------- 事件 ---------------------------- */

  offs.push(on(page, 'change', (event) => {
    const target = event.target;
    if (target && target.matches && target.matches('input[name="paymentMethod"]')) selectMethod(target.value);
  }));

  offs.push(on(page, 'click', async (event) => {
    const target = event.target;
    const btn = target && target.closest ? target.closest('[data-action]') : null;
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'confirm-payment') { event.preventDefault(); await confirmPayment(); return; }
    if (action === 'cancel-payment') { event.preventDefault(); cancelPayment(); return; }
    if (action === 'go-cart') { event.preventDefault(); goCart(); return; }
    if (action === 'go-orders') { event.preventDefault(); goOrders(''); return; }
    if (action === 'go-order') { event.preventDefault(); goOrders(btn.dataset.order || ''); return; }
    if (action === 'copy-account') {
      event.preventDefault();
      const account = String(btn.dataset.account || '');
      if (!/^\d{8,32}$/.test(account)) return;
      const done = await copyText(account);
      if (disposed) return;
      if (done) {
        btn.dataset.copied = '1';
        btn.textContent = '已复制';
        toast.success('对公账号已复制：' + formatAccountNo(account));
      } else {
        toast.info('浏览器未允许自动复制，请手动记录对公账号：' + formatAccountNo(account));
      }
    }
  }));

  /* ---------------------------- 加载 ---------------------------- */

  const load = async () => {
    let user = store ? store.getState().user : null;
    if (!user) {
      const sess = await api.getSession().catch(() => null);
      if (disposed) return;
      user = sess && sess.ok ? (sess.data && sess.data.user) : null;
    }
    const userId = user && user.id ? String(user.id) : '';
    const info = paymentApi.inspectDraft(draftId, userId, Date.now());
    if (disposed) return;
    draft = info.draft;
    if (info.status === 'confirmed') { paintConfirmed(); return; }
    if (info.status !== 'ready') { paintInvalid(info.status); return; }
    groups = resolveGroups();
    selected = 'wechat';
    paintReady();
  };

  void load();

  return () => {
    disposed = true;
    for (const off of offs) if (typeof off === 'function') off();
  };
}

export default { render, mount };
