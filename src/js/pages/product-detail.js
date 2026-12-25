/**
 * 页面 · 商品详情 page-product（#/product/:id）
 * 文件：src/js/pages/product-detail.js（CR-02 · G2）
 *
 * 区块：① h1（sr-only 兜底，页面唯一 h1）+ 面包屑 ② 图集（主图 + 缩略图 + 移动页码点）
 *       ③ 右栏信息链（价格块 / 标题 / 副标题 / 评分与评价数 / SKU 多组规格 / 数量 / 服务承诺 / 操作按钮）
 *       ④ 下部四 Tab（商品详情 / 规格参数 / 售后服务 / 用户评价，可键盘切换并写 URL tab）
 *       ⑤ 猜你喜欢 ⑥ 移动端吸底操作栏
 * 钩子：data-role="breadcrumb|gallery|gallery-track|gallery-slide|gallery-thumb|gallery-dots|price-block|
 *       price-current|price-origin|price-discount|deal-countdown|rating-summary|stock-hint|sku-group|sku-option|
 *       qty-stepper|service-list|detail-tabs|tab-panel|spec-table|rating-bars|review-list|related-grid|
 *       product-action-bar|cart-badge"；data-action="pick-image|pick-sku|qty-minus|qty-plus|add-to-cart|buy-now|
 *       switch-detail-tab|goto-reviews|contact-service|go-cart"
 *
 * 数量控件一律使用 .qty-stepper（RUL-20；.stepper 是引导页步骤条，同名冲突是 CR-02 PD-4 的根因）。
 * 规格切换不写 URL（保护被 .qa/probe.mjs 断言的 #/product/{id}）；只有 tab 写 URL。
 */

import {
  AFTER_SALE_ITEMS,
  BUTTON_MODE,
  MESSAGES,
  PREORDER_LIMITS,
  PRODUCT_SERVICES,
  formatCount,
  resolveSkuSelection,
} from '../core/constants.js';
import { PLAN_STATUS } from '../core/plan.js';
import { SALE_MODE, formatCountdown } from '../core/domain.js';
import { formatCents, discountRateText } from '../core/money.js';
import { h, qs, qsa, on, clear, svgIcon } from '../core/dom.js';
import api from '../api/mock-api.js';
import planApi from '../api/plan-api.js';
import * as planListingApi from '../api/plan-listing-api.js';
import { mountPlanListingProduct } from '../features/plan-listing-product.js';
import { render as renderCard } from '../components/product-card.js';
import breadcrumb from '../components/breadcrumb.js';
import qtyStepper from '../components/qty-stepper.js';
import rating from '../components/rating.js';
import reviewList from '../components/review-list.js';
import skeleton from '../components/skeleton.js';
import skuSelector from '../components/sku-selector.js';
import specTable from '../components/spec-table.js';
import tabs from '../components/tabs.js';
import toast from '../components/toast.js';

/** 图集 4 张幻灯片（商品图为 Emoji，角度标签区分） */
const SLIDES = [
  { key: 'front', label: '正面' },
  { key: 'side', label: '侧面' },
  { key: 'detail', label: '细节' },
  { key: 'pack', label: '包装' },
];
const TAB_KEYS = ['detail', 'params', 'service', 'reviews'];
const PROMO_TAG = '周末特惠';

const SERVICE_ICONS = {
  truck: 'M3 16V6h11v10M14 10h4l3 3v3h-7M6.5 19a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Zm10 0a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z',
  refresh: 'M20 12a8 8 0 1 1-2.34-5.66M20 4v4h-4',
  shield: 'M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6l7-3ZM9 12l2 2 4-4',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-13h.01M11 11h1v6h1',
};

function renderErrorState(message) {
  return h(
    'div',
    { class: 'page__content empty-state', 'data-role': 'product-error' },
    h('p', { class: 'empty-state__icon', 'aria-hidden': 'true' }, '🔍'),
    h('h1', { class: 'empty-state__title' }, message || MESSAGES.product.notFound),
    h('button', { type: 'button', class: 'btn btn--md btn--primary', 'data-action': 'go-home' }, MESSAGES.product.backHome),
  );
}

export function render(params = {}) {
  const productId = (params.params && params.params.id) || '';
  if (!productId) return renderErrorState(MESSAGES.product.notFound);

  const query = params.query || {};
  const activeTab = TAB_KEYS.indexOf(query.tab) >= 0 ? query.tab : 'detail';
  const panelIdPrefix = 'pd-' + productId;

  const slideNodes = SLIDES.map((slide, index) =>
    h(
      'div',
      { class: 'gallery__slide', 'data-role': 'gallery-slide', dataset: { index: String(index) } },
      h('span', { class: 'gallery__emoji', 'data-role': 'gallery-emoji' }, '🛍️'),
      h('span', { class: 'gallery__angle', 'aria-hidden': 'true' }, slide.label),
    ),
  );

  const thumbNodes = SLIDES.map((slide, index) =>
    h(
      'button',
      {
        type: 'button',
        class: 'gallery__thumb' + (index === 0 ? ' is-active' : ''),
        'data-role': 'gallery-thumb',
        'data-action': 'pick-image',
        dataset: { index: String(index) },
        'aria-pressed': index === 0 ? 'true' : 'false',
        'aria-label': MESSAGES.product.thumbLabel.replace('{n}', String(index + 1)),
      },
      h('span', { class: 'gallery__thumb-emoji', 'aria-hidden': 'true' }, '🛍️'),
    ),
  );

  const panel = (key, children) =>
    h(
      'div',
      {
        class: 'tab-panel',
        'data-role': 'tab-panel',
        'data-panel': key,
        role: 'tabpanel',
        id: panelIdPrefix + '-panel-' + key,
        'aria-labelledby': panelIdPrefix + '-tab-' + key,
        tabindex: '0',
        hidden: key !== activeTab,
      },
      children,
    );

  return h(
    'div',
    { class: 'page__content product-detail', dataset: { productId, tab: activeTab } },
    h('h1', { class: 'sr-only', 'data-role': 'product-title-fallback' }, MESSAGES.common.loading),
    h('div', { class: 'product-detail__crumbs', 'data-role': 'breadcrumb-host' }),
    h(
      'div',
      { class: 'product-detail__main' },
      h(
        'div',
        { class: 'product-detail__gallery-col' },
        h(
          'div',
          {
            class: 'gallery',
            'data-role': 'gallery',
            dataset: { index: '0' },
            role: 'group',
            'aria-label': MESSAGES.product.galleryLabel,
            tabindex: '0',
          },
          h('div', { class: 'gallery__track', 'data-role': 'gallery-track' }, slideNodes),
        ),
        h(
          'div',
          { class: 'gallery__dots', 'data-role': 'gallery-dots', 'aria-hidden': 'true' },
          SLIDES.map((slide, index) => h('span', { class: 'gallery__dot' + (index === 0 ? ' is-active' : ''), dataset: { index: String(index) } })),
        ),
        h('div', { class: 'gallery__thumbs', 'data-role': 'gallery-thumbs' }, thumbNodes),
      ),
      h(
        'div',
        { class: 'product-detail__info' },
        h(
          'div',
          { class: 'price-block', 'data-role': 'price-block' },
          h('span', { class: 'price price--current price--lg', 'data-role': 'price-current' }, MESSAGES.common.loading),
          h('span', { class: 'price price--origin', 'data-role': 'price-origin' }, ''),
          h('span', { class: 'tag tag--discount', 'data-role': 'price-discount', hidden: true }, ''),
          // 含税声明（企业发布商品）：仅展示商家声明，不改变价格/不重算税费；旧商品缺字段默认隐藏，企业商品未标注时显示「含税未标注」
          h('span', { class: 'tag price-tax-tag', 'data-role': 'price-tax', hidden: true }, ''),
        ),
        // 生产成本：仅在当前在售批次（或商品级兜底）有值时展示；无值什么都不显示
        h('p', { class: 'product-detail__cost', 'data-role': 'product-cost', hidden: true }, ''),
        h('p', { class: 'deal-countdown', 'data-role': 'deal-countdown', hidden: true, 'aria-live': 'off' }, ''),
        h('h2', { class: 'product-detail__title', 'data-role': 'product-title' }, ''),
        h('p', { class: 'product-detail__subtitle', 'data-role': 'product-subtitle' }, ''),
        h('p', { class: 'product-detail__tags', 'data-role': 'product-tags' }, ''),
        h('div', { class: 'product-detail__rating', 'data-role': 'rating-host' }),
        h('div', { class: 'product-detail__sku', 'data-role': 'sku-host' }),
        h(
          'div',
          { class: 'qty-row' },
          h('h3', { class: 'qty-row__title' }, MESSAGES.product.quantity),
          h('div', { class: 'qty-row__control', 'data-role': 'qty-host' }),
        ),
      ),
      h(
        'ul',
        { class: 'service-list', 'data-role': 'service-list' },
        PRODUCT_SERVICES.map((service) =>
          h(
            'li',
            { class: 'service-item', dataset: { serviceKey: service.key } },
            h('span', { class: 'service-item__icon' }, svgIcon(SERVICE_ICONS[service.icon] || SERVICE_ICONS.info, { size: 18 })),
            h(
              'span',
              { class: 'service-item__body' },
              h('span', { class: 'service-item__title' }, service.title),
              h('span', { class: 'service-item__desc' }, service.desc),
            ),
          ),
        ),
      ),
      h(
        'div',
        { class: 'product-detail__actions' },
        h(
          'button',
          { type: 'button', class: 'btn btn--lg btn--secondary', 'data-action': 'add-to-cart', disabled: true, 'aria-disabled': 'true' },
          MESSAGES.product.addToCart,
        ),
        h(
          'button',
          { type: 'button', class: 'btn btn--lg btn--primary', 'data-action': 'buy-now', disabled: true, 'aria-disabled': 'true' },
          MESSAGES.product.buyNow,
        ),
      ),
      // CR-05：无在售批次时的说明（「本批次已售罄 · 可预定下一次到货」），有在售批次时隐藏
      h('p', { class: 'product-detail__sale-hint', 'data-role': 'sale-hint', hidden: true }, ''),
    ),
    h(
      'section',
      { class: 'detail-section' },
      h('div', { class: 'detail-tabs-host', 'data-role': 'detail-tabs-host' }),
      panel('detail', h('div', { class: 'product-desc', 'data-role': 'product-desc' }, h('p', null, MESSAGES.common.loading))),
      panel('params', h('div', { 'data-role': 'spec-host' }, skeleton.rows(1, 'detail'))),
      panel(
        'service',
        h(
          'ul',
          { class: 'after-sale-list', 'data-role': 'after-sale-list' },
          AFTER_SALE_ITEMS.map((item) =>
            h(
              'li',
              { class: 'after-sale-item', dataset: { serviceKey: item.key } },
              h('h3', { class: 'after-sale-item__title' }, item.title),
              h('p', { class: 'after-sale-item__text' }, item.text),
            ),
          ),
        ),
      ),
      panel('reviews', h('div', { 'data-role': 'reviews-host' }, skeleton.rows(3, 'review'))),
    ),
    h(
      'section',
      { class: 'section related-section' },
      h('h2', { class: 'section__title' }, MESSAGES.product.recommend),
      h('p', { class: 'section__sub' }, MESSAGES.product.recommendSub),
      h('div', { class: 'related-grid', 'data-role': 'related-grid' }, skeleton.grid(4)),
    ),
    h(
      'div',
      { class: 'product-action-bar', 'data-role': 'product-action-bar' },
      h(
        'button',
        { type: 'button', class: 'product-action-bar__item', 'data-action': 'contact-service' },
        h('span', { class: 'product-action-bar__icon', 'aria-hidden': 'true' }, '💬'),
        h('span', { class: 'product-action-bar__label' }, MESSAGES.product.actionContact),
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'product-action-bar__item',
          'data-action': 'go-cart',
          'aria-label': MESSAGES.product.cartBadge.replace('{n}', '0'),
        },
        h('span', { class: 'product-action-bar__icon', 'aria-hidden': 'true' }, '🛒'),
        h('span', { class: 'product-action-bar__label' }, MESSAGES.product.actionCart),
        h('span', { class: 'product-action-bar__badge', 'data-role': 'cart-badge', hidden: true }, ''),
      ),
      h(
        'button',
        { type: 'button', class: 'product-action-bar__item', 'data-action': 'go-plans', title: '定期采购任务' },
        h('span', { class: 'product-action-bar__icon', 'aria-hidden': 'true' }, '📅'),
        h('span', { class: 'product-action-bar__label' }, '定期购'),
      ),
      h(
        'button',
        { type: 'button', class: 'btn btn--md btn--secondary product-action-bar__btn', 'data-action': 'add-to-cart', disabled: true, 'aria-disabled': 'true' },
        MESSAGES.product.addToCart,
      ),
      h(
        'button',
        { type: 'button', class: 'btn btn--md btn--primary product-action-bar__btn', 'data-action': 'buy-now', disabled: true, 'aria-disabled': 'true' },
        MESSAGES.product.buyNow,
      ),
      // CR-03 定期购：为当前商品一键创建定期采购任务
      h(
        'button',
        { type: 'button', class: 'btn btn--md btn--ghost product-action-bar__btn product-action-bar__btn--plan', 'data-action': 'plan-this', disabled: true, 'aria-disabled': 'true' },
        '加入定期采购',
      ),
    ),
  );
}

export function mount(el, params = {}, ctx = {}) {
  // 计划上架商品（新建或已有商品转计划上架）：渲染「未发售/计划上架」专用视图，不进入正常加购流程
  const plannedId = (params && params.params && params.params.id) || (params && params.id) || '';
  if (plannedId && planListingApi.getListingByProduct(plannedId)) {
    return mountPlanListingProduct(el, plannedId, ctx);
  }
  const navigate = ctx.navigate || (() => {});
  const store = ctx.store;
  const modal = ctx.modal;
  const offs = [];
  let disposed = false;
  let product = null;
  let detail = null;
  let groups = [];
  let selected = {};
  let skuState = null;
  let qtyValue = 1;
  let qtyCleanup = null;
  let galleryIndex = 0;
  let galleryScrollLock = 0;
  let timer = null;
  let cartOff = null;

  const rootEl = qs('.product-detail', el) || el;
  const galleryEl = qs('[data-role="gallery"]', el);
  const trackEl = qs('[data-role="gallery-track"]', el);
  const dotsEl = qs('[data-role="gallery-dots"]', el);
  const crumbEl = qs('[data-role="breadcrumb-host"]', el);
  const ratingHost = qs('[data-role="rating-host"]', el);
  const skuHost = qs('[data-role="sku-host"]', el);
  const qtyHost = qs('[data-role="qty-host"]', el);
  const descEl = qs('[data-role="product-desc"]', el);
  const specHost = qs('[data-role="spec-host"]', el);
  const reviewsHost = qs('[data-role="reviews-host"]', el);
  const relatedEl = qs('[data-role="related-grid"]', el);
  const tabsHost = qs('[data-role="detail-tabs-host"]', el);
  const countdownEl = qs('[data-role="deal-countdown"]', el);
  const panelIdPrefix = 'pd-' + ((params.params && params.params.id) || '');

  const prefersReducedMotion = () =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false;

  const stockOf = () => (skuState ? skuState.stock : 0);
  const maxQty = () => Math.max(1, Math.min(99, stockOf() || 0) || 1);

  /* ------------------------------ 图集 ------------------------------ */

  const setGalleryIndex = (index, scroll) => {
    galleryIndex = Math.max(0, Math.min(SLIDES.length - 1, Math.trunc(Number(index) || 0)));
    if (galleryEl) galleryEl.dataset.index = String(galleryIndex);
    if (trackEl) {
      const left = galleryIndex * trackEl.clientWidth;
      if (scroll === false) {
        trackEl.scrollLeft = left;
      } else {
        // 程序化滚动期间抑制 scroll 监听：平滑滚动途中会先报出 scrollLeft≈0 的中间态，
        // 若据此回写索引会把滚动打回第 1 张（点缩略图 / ←→ 键都会失效）
        galleryScrollLock = Date.now() + 600;
        if (typeof trackEl.scrollTo === 'function') {
          trackEl.scrollTo({ left, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
        } else trackEl.scrollLeft = left;
      }
    }
    for (const thumb of qsa('[data-role="gallery-thumb"]', el)) {
      const active = Number(thumb.dataset.index) === galleryIndex;
      thumb.classList.toggle('is-active', active);
      thumb.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (dotsEl) {
      for (const dot of qsa('.gallery__dot', dotsEl)) {
        dot.classList.toggle('is-active', Number(dot.dataset.index) === galleryIndex);
      }
    }
  };

  /* ------------------------------ 价格 / 库存 / 数量 ------------------------------ */

  const paintCartBadge = () => {
    const badge = qs('[data-role="cart-badge"]', el);
    if (!badge) return;
    const count = store ? store.cartItemCount() : 0;
    badge.textContent = count > 0 ? String(count) : '';
    badge.hidden = count <= 0;
    const button = qs('[data-action="go-cart"]', el);
    if (button) button.setAttribute('aria-label', MESSAGES.product.cartBadge.replace('{n}', String(count)));
  };

  const mountQty = () => {
    if (!qtyHost) return;
    if (qtyCleanup) {
      qtyCleanup();
      qtyCleanup = null;
    }
    qtyCleanup = qtyStepper.mount(qtyHost, {
      value: qtyValue,
      min: 1,
      max: maxQty(),
      size: 'md',
      name: 'quantity',
      disabled: Boolean(skuState && skuState.soldOut),
      onChange: (value, info) => {
        qtyValue = value;
        if (info.reason === 'limit') toast.info(MESSAGES.quantity.limit);
        else if (info.reason === 'blur-over') toast.info(MESSAGES.quantity.stock.replace('{n}', String(info.max)));
        else if (info.reason === 'blur-invalid') toast.error(MESSAGES.quantity.invalid);
      },
    });
  };

  const paintPrice = () => {
    const current = qs('[data-role="price-current"]', el);
    const origin = qs('[data-role="price-origin"]', el);
    const discount = qs('[data-role="price-discount"]', el);
    if (current) current.textContent = formatCents(skuState.priceCents);
    if (origin) origin.textContent = skuState.originPriceCents > skuState.priceCents ? formatCents(skuState.originPriceCents) : '';
    if (discount) {
      const label = discountRateText(skuState.originPriceCents, skuState.priceCents);
      discount.textContent = label;
      discount.hidden = !label;
    }
  };

  /** 当前选中规格的可售信息（来自 API 的 sale.perSpec；没有则 null） */
  const currentSpecSale = () => {
    if (!product || !product.sale || !Array.isArray(product.sale.perSpec)) return null;
    const specId = currentSpecId();
    return product.sale.perSpec.find((entry) => (entry.specId || '') === (specId || ''))
      || product.sale.perSpec[0]
      || null;
  };

  const currentSpecId = () => {
    if (!product) return '';
    const firstGroup = groups.length ? groups[0] : null;
    const chosen = firstGroup && selected ? selected[firstGroup.id] : '';
    return chosen || (product.specs && product.specs[0] ? product.specs[0].id : '');
  };

  /** 主按钮状态：有在售批次 → 立即购买；无 → 预定（用户原话「将立即购买按钮改为预定」） */
  const needsPreorder = () => {
    const specSale = currentSpecSale();
    if (!specSale) return Boolean(skuState && skuState.soldOut);
    if (specSale.mode === SALE_MODE.legacy) return false;
    return specSale.mode !== SALE_MODE.batch || Number(specSale.remaining) <= 0;
  };

  const paintAvailability = () => {
    const soldOut = Boolean(skuState && skuState.soldOut);
    const preorder = needsPreorder();
    for (const button of qsa('[data-action="add-to-cart"], [data-action="buy-now"]', el)) {
      if (button.dataset.action === 'buy-now') {
        // 预定态：按钮可用、文案变「预定」，点击走预定弹层而不是下单
        button.disabled = false;
        button.setAttribute('aria-disabled', 'false');
        button.dataset.mode = preorder ? BUTTON_MODE.preorder : BUTTON_MODE.buy;
        button.textContent = preorder ? MESSAGES.preorder.title : MESSAGES.product.buyNow;
        continue;
      }
      button.disabled = soldOut || preorder;
      button.setAttribute('aria-disabled', soldOut || preorder ? 'true' : 'false');
      button.textContent = soldOut || preorder ? MESSAGES.product.soldOut : MESSAGES.product.addToCart;
    }
    // 售罄/无在售批次的说明文案（用户要求页面写清）
    const hint = qs('[data-role="sale-hint"]', el);
    if (hint) {
      const specSale = currentSpecSale();
      hint.textContent = preorder
        ? (specSale && specSale.mode === SALE_MODE.soldOut ? MESSAGES.preorder.soldOutHint : MESSAGES.preorder.noBatchHint)
        : '';
      hint.hidden = !preorder;
    }
    // CR-03：定期采购允许「缺货等到货」，所以不随售罄禁用
    for (const button of qsa('[data-action="plan-this"]', el)) {
      button.disabled = false;
      button.setAttribute('aria-disabled', 'false');
    }
  };

  /**
   * 参数表 +「质量与证明」的整体渲染（唯一入口）
   * 为什么整体渲染：证明是**规格级**数据（每个规格对应一个在售批次），
   * 拆开单独刷新区块容易漏（CR05-CERT-STALE-01 就是切规格后没重绘）。
   * 同时把「售罄时不得沿用上一批次货号」的口径收在这里（CR05-PREORDER-LOT-01）：
   * 只有 mode===`batch` 且真有 batch 时才显示货号/证明。
   */
  // 挂载级缓存：load() 里填充，renderSpecAndCert 在切规格时复用（避免跨作用域引用）
  let categoriesCache = [];
  let paramsCache = [];

  const renderSpecAndCert = () => {
    if (!specHost || !product) return;
    const category = categoriesCache.find((item) => item.id === product.categoryId);
    const rows = Array.isArray(paramsCache) && paramsCache.length
      ? paramsCache
      : specTable.buildRows(product, category ? category.name : '');
    const specSale = currentSpecSale();
    const isBatch = Boolean(specSale && specSale.mode === SALE_MODE.batch && specSale.batchId);
    const certBlock = isBatch && specSale.cert
      ? { ...specSale.cert, lotNo: specSale.lotNo || specSale.cert.lotNo || '' }
      : { soldOut: Boolean(specSale && specSale.mode === SALE_MODE.soldOut) };
    specTable.mount(specHost, { rows, cert: certBlock, showCert: Boolean(specSale) });
    paintCost(specSale);
  };

  /**
   * 生产成本（售价下方小字）
   * 口径：取**当前在售批次**的成本（企业上传该批次规格时同时上传）；批次无值则退回商品级；都无 → 隐藏。
   * 无值时**什么都不显示**（不写"未提供"，避免暗示该商品不透明）。
   */
  const paintCost = (specSale) => {
    const node = qs('[data-role="product-cost"]', el);
    if (!node) return;
    const fromBatch = specSale && Number(specSale.costCents);
    const fromProduct = Number(product && product.costCents);
    const cents = Number.isFinite(fromBatch) && fromBatch > 0
      ? fromBatch
      : (Number.isFinite(fromProduct) && fromProduct > 0 ? fromProduct : null);
    if (!cents) {
      node.hidden = true;
      node.textContent = '';
      return;
    }
    node.hidden = false;
    node.textContent = '生产成本 ' + formatCents(cents);
  };

  const paintRating = () => {
    if (!ratingHost) return;
    clear(ratingHost);
    ratingHost.appendChild(
      rating.renderSummary({
        score: product.ratingScore,
        count: product.reviewCount,
        sales: product.sales,
        stock: skuState.stock,
        onGoto: () => switchTab('reviews', true),
      }),
    );
  };

  const refreshSku = () => {
    if (!product) return;
    skuState = resolveSkuSelection(product, selected, groups);
    // CR-05：可售量以「该规格的在售批次剩余」为准（有批次时覆盖 SKU 库存，避免「显示有货但买不了」）。
    // 一条批次都没有的商品保持老行为（SALE_MODE.legacy，直接用 product/SKU 库存）。
    const specSale = currentSpecSale();
    if (specSale && specSale.mode !== SALE_MODE.legacy) {
      skuState = {
        ...skuState,
        stock: Math.max(0, Number(specSale.remaining) || 0),
        soldOut: (Number(specSale.remaining) || 0) <= 0,
      };
    } else if (specSale && specSale.mode === SALE_MODE.legacy) {
      // 老数据：库存口径不变（resolveSkuSelection 已给出 SKU 库存）
    }
    const limit = maxQty();
    if (qtyValue > limit) {
      qtyValue = limit;
      if (!skuState.soldOut) toast.info(MESSAGES.quantity.stock.replace('{n}', String(limit)));
    }
    paintPrice();
    paintRating();
    // CR05-CERT-STALE-01：切规格必须整体重绘参数表 +「质量与证明」，否则会显示上一个规格的批次
    renderSpecAndCert();
    mountQty();
    paintAvailability();
  };

  /* ------------------------------ Tab ------------------------------ */

  const panelOf = (key) => qs('[data-role="tab-panel"][data-panel="' + key + '"]', el);

  const applyTab = (key) => {
    for (const panel of qsa('[data-role="tab-panel"]', el)) {
      panel.hidden = panel.dataset.panel !== key;
    }
    if (rootEl) rootEl.dataset.tab = key;
  };

  const switchTab = (key, focusPanel) => {
    if (TAB_KEYS.indexOf(key) < 0) return;
    applyTab(key);
    tabs.setActive(tabsHost ? qs('[data-role="detail-tabs"]', el) : null, key);
    const params_ = new URLSearchParams();
    if (key !== 'detail') params_.set('tab', key);
    const search = params_.toString();
    const hash = '#/product/' + ((params.params && params.params.id) || '') + (search ? '?' + search : '');
    if (typeof window !== 'undefined' && window.history && window.history.replaceState) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search + hash);
    }
    if (focusPanel) {
      const panel = panelOf(key);
      const heading = panel ? panel.querySelector('h3, h2') : null;
      if (heading) heading.focus();
    }
  };

  /* ------------------------------ 加购 / 购买 ------------------------------ */

  const redirectToLogin = () =>
    navigate('#/login?redirect=' + encodeURIComponent(params.path || '/product/' + ((params.params && params.params.id) || '')));

  /**
   * CR-05：预定弹层（本轮只排队、不履约；结构含 planId 供第三步联动）
   * 数量上限提示：本轮无在售批次，可售上限取预订单上限（到货后按排队顺序履约、按上架时价成交）
   */
  const openPreorder = async () => {
    if (!product) return;
    if (!store || !store.isLoggedIn()) {
      toast.info(MESSAGES.common.loginRequired);
      redirectToLogin();
      return;
    }
    const specId = currentSpecId();
    const specSale = currentSpecSale();
    const specLabel = (product.specs.find((spec) => spec.id === specId) || {}).label || '';
    const overview = planApi.getOverview ? await planApi.getOverview() : null;
    const plans = overview && overview.ok && Array.isArray(overview.data.plans) ? overview.data.plans : [];

    const qtyInput = h('input', {
      class: 'input',
      type: 'number',
      min: '1',
      max: String(PREORDER_LIMITS.MAX_QTY),
      value: String(Math.max(1, Math.min(qtyValue || 1, PREORDER_LIMITS.MAX_QTY))),
      'data-role': 'preorder-qty',
    });
    const planSelect = h(
      'select',
      { class: 'input', 'data-role': 'preorder-plan' },
      h('option', { value: '' }, MESSAGES.preorder.planNone),
      ...plans.map((plan) => h('option', { value: plan.id }, plan.name + (plan.status === PLAN_STATUS.paused ? '（已暂停）' : ''))),
    );
    const content_ = h(
      'div',
      { class: 'preorder-form', 'data-role': 'preorder-form' },
      h('p', { class: 'preorder-form__title' }, product.title + (specLabel ? ' · ' + specLabel : '')),
      h('p', { class: 'preorder-form__desc' }, MESSAGES.preorder.desc),
      h(
        'p',
        { class: 'preorder-form__hint' },
        specSale && specSale.mode === SALE_MODE.soldOut
          ? '本批次已售罄（批次 ' + (specSale.lotNo || '—') + ' 已售完）'
          : '当前无在售批次',
      ),
      h('label', { class: 'field' }, h('span', { class: 'field__label' }, MESSAGES.preorder.qty), qtyInput),
      plans.length
        ? h(
            'label',
            { class: 'field' },
            h('span', { class: 'field__label' }, MESSAGES.preorder.plan),
            planSelect,
            h('span', { class: 'field__help' }, MESSAGES.preorder.planHint),
          )
        : null,
    );

    if (!modal || typeof modal.open !== 'function') {
      toast.info(MESSAGES.preorder.title);
      return;
    }
    modal.open({
      title: MESSAGES.preorder.title,
      content: content_,
      confirmText: MESSAGES.preorder.submit,
      cancelText: MESSAGES.common.cancel,
      onConfirm: async (dialog) => {
        const qty = Number(qtyInput.value);
        if (!Number.isInteger(qty) || qty < 1 || qty > PREORDER_LIMITS.MAX_QTY) {
          if (dialog && dialog.setError) dialog.setError('预定数量需为 1–' + PREORDER_LIMITS.MAX_QTY + ' 的整数');
          return;
        }
        const result = await api.createPreorder({
          productId: product.id,
          specId,
          qty,
          planId: planSelect.value || '',
        });
        if (!result.ok) {
          if (dialog && dialog.setError) dialog.setError(result.error.message);
          else toast.error(result.error.message);
          return;
        }
        if (dialog && dialog.close) dialog.close();
        toast.success(MESSAGES.preorder.submitted.replace('{qty}', String(qty)));
      },
    });
  };

  const addToCart = async () => {
    if (!product) return null;
    if (!store || !store.isLoggedIn()) {
      toast.info(MESSAGES.common.loginRequired);
      redirectToLogin();
      return null;
    }
    const specId = (groups.length && selected[groups[0].id]) || (product.specs[0] && product.specs[0].id);
    const result = await api.addToCart({ productId: product.id, specId, qty: qtyValue });
    if (!result.ok) {
      toast.error(result.error.message);
      return null;
    }
    store.setCart(result.data.lines, result.data.totals);
    paintCartBadge();
    return { data: result.data, specId };
  };

  const openSupport = () => {
    const content_ = h(
      'div',
      { class: 'support-body' },
      h('p', null, '演示环境不接入真实客服；如需帮助请查看《用户服务协议》与页面底部的说明。'),
    );
    if (modal && typeof modal.open === 'function') {
      modal.open({ title: MESSAGES.product.supportTitle, content: content_, confirmText: MESSAGES.common.ok, hideCancel: true });
    } else {
      toast.info(MESSAGES.product.supportTitle);
    }
  };

  /* ------------------------------ 数据加载 ------------------------------ */

  /**
   * C 端闲置实拍图：商品带 `images`（本浏览器里的 dataURL 数组）时，用第一张替换 emoji 占位图。
   * 其余商品没有该字段 → 行为完全不变（仍是 emoji 占位），零回归风险。
   */
  function paintIdleImages(item) {
    const images = Array.isArray(item && item.images) ? item.images.filter(Boolean) : [];
    if (!images.length) return;
    if (typeof document === 'undefined') return;
    const photo = document.createElement('img');
    photo.className = 'gallery__photo';
    photo.src = images[0];
    photo.alt = String(item.title || '商品图片');
    for (const node of qsa('[data-role="gallery-emoji"], .gallery__thumb-emoji', el)) {
      node.classList.add('is-photo');
      node.textContent = '';
      node.appendChild(photo.cloneNode(true));
    }
  }

  const renderRelated = (list) => {
    if (!relatedEl) return;
    clear(relatedEl);
    for (const item of list) {
      relatedEl.appendChild(
        renderCard({
          product: item,
          showAdd: false,
          showShop: true,
          showRating: true,
          onOpen: (id) => navigate('#/product/' + id),
        }),
      );
    }
  };

  const load = async () => {
    const productId = params.params && params.params.id;
    if (rootEl) rootEl.setAttribute('aria-busy', 'true');
    const [result, categoriesResult] = await Promise.all([api.getProduct(productId), api.getCategories()]);
    if (disposed) return;
    if (!result.ok) {
      clear(el);
      el.appendChild(renderErrorState(result.error && result.error.message));
      const document_ = typeof document !== 'undefined' ? document : null;
      if (document_) document_.title = MESSAGES.product.notFound + ' · 定期购';
      return;
    }

    detail = result.data;
    product = detail.product;
    groups = Array.isArray(detail.skuGroups) && detail.skuGroups.length ? detail.skuGroups : [];
    selected = {};
    skuState = resolveSkuSelection(product, selected, groups);
    qtyValue = 1;

    const document_ = typeof document !== 'undefined' ? document : null;
    if (document_) {
      document_.title = product.title + ' · 定期购';
      const headerTitle = document_.querySelector('[data-role="page-title"]');
      if (headerTitle) headerTitle.textContent = product.title;
    }

    const h1 = qs('[data-role="product-title-fallback"]', el);
    if (h1) h1.textContent = product.title;
    for (const emoji of qsa('[data-role="gallery-emoji"], .gallery__thumb-emoji', el)) emoji.textContent = product.emoji;
    paintIdleImages(product);
    setGalleryIndex(0, false);

    const title = qs('[data-role="product-title"]', el);
    if (title) title.textContent = product.title;
    const subtitle = qs('[data-role="product-subtitle"]', el);
    if (subtitle) subtitle.textContent = product.subtitle || '';
    const tags = qs('[data-role="product-tags"]', el);
    if (tags) tags.textContent = (product.tags || []).join(' · ');
    const taxTag = qs('[data-role="price-tax"]', el);
    if (taxTag) {
      if (typeof product.taxIncluded === 'boolean') {
        taxTag.hidden = false;
        taxTag.textContent = product.taxIncluded ? '含税' : '不含税';
        taxTag.className = 'tag price-tax-tag ' + (product.taxIncluded ? 'tag--success' : 'tag--muted') + ' tax-tag--' + (product.taxIncluded ? 'included' : 'excluded');
        taxTag.dataset.tax = product.taxIncluded ? 'included' : 'excluded';
      } else if (product.origin === 'demand' || product.sellerType === 'enterprise') {
        taxTag.hidden = false;
        taxTag.textContent = '含税未标注';
        taxTag.className = 'tag price-tax-tag tag--warning tax-tag--unmarked';
        taxTag.dataset.tax = 'unmarked';
      } else {
        taxTag.hidden = true;
        taxTag.textContent = '';
        delete taxTag.dataset.tax;
      }
    }

    // 面包屑：首页 › 一级分类 › 二级分类 › 商品标题（末项不可点）
    if (crumbEl) {
      clear(crumbEl);
      const categories = categoriesResult && categoriesResult.ok ? categoriesResult.data : [];
      const category = categories.find((item) => item.id === product.categoryId);
      const subName = (product.tags || []).filter((tag) => tag !== PROMO_TAG).sort()[0] || '';
      const items = [breadcrumb.renderHome()];
      if (category) {
        items.push({ label: category.name, href: '#/category/' + category.id, type: 'category' });
        if (subName) {
          items.push({ label: subName, href: '#/category/' + category.id + '?sub=' + encodeURIComponent(subName), type: 'sub' });
        }
      }
      items.push({ label: product.title, type: 'product' });
      crumbEl.appendChild(breadcrumb.render({ items, scrollable: true }));
    }

    if (skuHost) {
      clear(skuHost);
      skuSelector.mount(skuHost, {
        groups,
        selected,
        onChange: (next) => {
          selected = { ...next };
          refreshSku();
        },
      });
    }
    // 先填挂载级缓存（renderSpecAndCert 依赖），再触发首次渲染
    categoriesCache = categoriesResult && categoriesResult.ok ? categoriesResult.data : [];
    paramsCache = detail && Array.isArray(detail.params) ? detail.params : [];
    refreshSku();

    if (descEl) {
      clear(descEl);
      for (const paragraph of product.desc || []) descEl.appendChild(h('p', null, paragraph));
    }
    if (specHost) {
      clear(specHost);
      const categories = categoriesResult && categoriesResult.ok ? categoriesResult.data : [];
      const category = categories.find((item) => item.id === product.categoryId);
      const rows = detail.params && detail.params.length ? detail.params : specTable.buildRows(product, category ? category.name : '');
      // CR-05：分组渲染 + 「质量与证明」区块（显示**当前选中规格的在售批次**，售罄后自动变文案）
      const specSale = currentSpecSale();
      const certBlock = specSale && specSale.mode === SALE_MODE.batch && specSale.cert
        ? { ...specSale.cert, expired: specSale.cert.expired }
        : { soldOut: Boolean(specSale && specSale.mode === SALE_MODE.soldOut) };
      specTable.mount(specHost, { rows, cert: certBlock, showCert: Boolean(specSale) });
    }
    if (reviewsHost) {
      clear(reviewsHost);
      reviewList.mount(reviewsHost, {
        reviews: detail.reviews,
        score: product.ratingScore,
        total: product.reviewCount,
        distribution: detail.distribution,
      });
    }

    if (tabsHost) {
      clear(tabsHost);
      tabs.mount(tabsHost, {
        items: [
          { key: 'detail', label: MESSAGES.product.tabDetail },
          { key: 'params', label: MESSAGES.product.tabParams },
          { key: 'service', label: MESSAGES.product.tabService },
          { key: 'reviews', label: MESSAGES.product.tabReviews, count: formatCount(product.reviewCount) },
        ],
        value: TAB_KEYS.indexOf((params.query || {}).tab) >= 0 ? params.query.tab : 'detail',
        scrollable: true,
        panelIdPrefix,
        onSelect: (key) => switchTab(key, false),
      });
    }
    applyTab(TAB_KEYS.indexOf((params.query || {}).tab) >= 0 ? params.query.tab : 'detail');

    const related = Array.isArray(detail.related) ? detail.related.slice() : [];
    if (related.length >= 4) {
      renderRelated(related);
    } else {
      const fallback = await api.getProducts({ sort: 'sales' });
      if (disposed) return;
      const extra = fallback.ok ? fallback.data.list.filter((item) => item.id !== product.id) : [];
      const merged = related.concat(extra.filter((item) => related.every((entry) => entry.id !== item.id)));
      renderRelated(merged.slice(0, 4));
    }

    if (countdownEl) {
      const deal = api.getDeals().find((item) => item.id === product.dealId);
      if (deal) {
        countdownEl.hidden = false;
        const tick = () => {
          const remaining = deal.countdownTarget - Date.now();
          countdownEl.textContent = MESSAGES.product.dealLeft + formatCountdown(Math.max(0, remaining));
          if (remaining <= 0) {
            countdownEl.hidden = true;
            if (timer) clearInterval(timer);
          }
        };
        tick();
        timer = setInterval(tick, 1000);
      } else {
        countdownEl.hidden = true;
      }
    }

    paintCartBadge();
    rootEl.removeAttribute('aria-busy');
  };

  /* ------------------------------ 绑定 ------------------------------ */

  if (galleryEl) {
    offs.push(
      on(galleryEl, 'keydown', (event) => {
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          setGalleryIndex(galleryIndex - 1);
        } else if (event.key === 'ArrowRight') {
          event.preventDefault();
          setGalleryIndex(galleryIndex + 1);
        }
      }),
    );
  }
  if (trackEl) {
    offs.push(
      on(trackEl, 'scroll', () => {
        if (!trackEl.clientWidth || Date.now() < galleryScrollLock) return;
        const index = Math.round(trackEl.scrollLeft / trackEl.clientWidth);
        if (index !== galleryIndex) setGalleryIndex(index, false);
      }),
    );
  }

  offs.push(
    on(el, 'click', async (event) => {
      const target = event.target;
      if (!target.closest) return;
      const thumb = target.closest('[data-action="pick-image"]');
      if (thumb) {
        setGalleryIndex(Number(thumb.dataset.index));
        return;
      }
      if (target.closest('[data-action="add-to-cart"]')) {
        const data = await addToCart();
        if (data) toast.success(MESSAGES.cart.addSuccess, { actionText: '去购物车', onAction: () => navigate('#/cart') });
        return;
      }
      if (target.closest('[data-action="buy-now"]')) {
        const button = target.closest('[data-action="buy-now"]');
        // CR-05：无在售批次 → 「预定」弹层（本轮不履约，只排队）
        if (button && button.dataset.mode === BUTTON_MODE.preorder) {
          openPreorder();
          return;
        }
        const data = await addToCart();
        if (data && store) {
          await api.setAllCartSelected(false);
          const lineId = store.getState().user.id + ':' + product.id + ':' + data.specId;
          const updated = await api.updateCartLine({ lineId, selected: true });
          if (updated.ok) store.setCart(updated.data.lines, updated.data.totals);
          navigate('#/cart');
        }
        return;
      }
      if (target.closest('[data-action="contact-service"]')) {
        openSupport();
        return;
      }
      if (target.closest('[data-action="go-cart"]')) {
        navigate('#/cart');
        return;
      }
      // CR-03 定期购：把当前商品直接变成一个定期采购任务（默认参数取自 recommendDraft）
      if (target.closest('[data-action="plan-this"]')) {
        if (!store || !store.getState().session) {
          toast.info(MESSAGES.common.loginRequired);
          navigate('#/login?redirect=' + encodeURIComponent('#/product/' + product.id));
          return;
        }
        const planApiRef = ctx.planApi || (await import('../api/plan-api.js')).default;
        // 注意：skuGroups 的选项 id 与 product.specs 的规格 id 不是同一套命名空间，
        // 定期购的规格只认 product.specs，这里取默认规格（编辑器里可再改）。
        const planSpecId = (product.specs[0] && product.specs[0].id) || '';
        const draft = planApiRef.recommendDraft(product.id, { specId: planSpecId });
        navigate('#/plans/edit' + (draft ? '?productId=' + encodeURIComponent(product.id) + '&specId=' + encodeURIComponent(planSpecId) : ''));
        return;
      }
      if (target.closest('[data-action="go-plans"]')) {
        navigate('#/plans');
        return;
      }
      if (target.closest('[data-action="go-home"]')) navigate('#/');
    }),
  );

  if (store && typeof store.select === 'function') {
    const off = store.select((state) => state.cartCount, () => paintCartBadge(), { immediate: false });
    cartOff = off;
    offs.push(off);
  }

  load();

  return () => {
    disposed = true;
    if (timer) clearInterval(timer);
    if (qtyCleanup) qtyCleanup();
    if (cartOff) cartOff();
    for (const off of offs) if (typeof off === 'function') off();
  };
}

export default { render, mount };
