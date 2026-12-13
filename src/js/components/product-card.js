/**
 * 组件 · 商品卡（分类页 / 详情页推荐位复用）
 * 契约：render(props) -> HTMLElement
 *
 * CR-02 §3.1.3 / §3.3.3 增量（**只增不改**：老调用不传新 props 时 DOM 与既有实现一致）：
 *   showShop   → 增加 [data-role="card-shop"]（店铺名，价格行下方，单行省略）
 *   showRating → 增加 [data-role="card-rating"]（★ 4.9 分 · 1,369 条评价，位于 meta 行）
 * 加购按钮保持原地不动（页面通过 pages-catalog.css 把它改为卡片底部操作位，
 * 见 CR-02 CT-6：原悬浮圆钮压住折扣标签与标签文本）。
 */

import { MESSAGES, formatCount, ratingScoreOf, reviewCountOf } from '../core/constants.js';
import { formatCents, discountRateText } from '../core/money.js';
import { h, on } from '../core/dom.js';

/**
 * @param {{
 *   product: object, onAdd?: (product:object, event:Event)=>void, onOpen?: (productId:string)=>void,
 *   showAdd?: boolean, compact?: boolean, showShop?: boolean, showRating?: boolean
 * }} props
 */
export function render(props = {}) {
  const {
    product,
    onAdd,
    onOpen,
    showAdd = true,
    compact = false,
    showShop = false,
    showRating = false,
  } = props;
  if (!product) return h('div', { class: 'product-card product-card--empty' });

  const isDeal = Boolean(product.dealId);
  const discount = discountRateText(product.originPriceCents, product.priceCents);
  const shopName = product.shopName ? String(product.shopName) : '';
  const score = product.ratingScore === undefined ? ratingScoreOf(product) : product.ratingScore;
  const reviewCount = product.reviewCount === undefined ? reviewCountOf(product) : product.reviewCount;
  const ratingText = MESSAGES.rating.summary
    .replace('{score}', String(score))
    .replace('{count}', formatCount(reviewCount));

  const card = h(
    'article',
    {
      class: 'product-card' + (compact ? ' product-card--compact' : ''),
      dataset: { productId: product.id, role: 'product-card' },
      'data-deal': isDeal ? product.dealId : '',
    },
    h(
      'a',
      {
        class: 'product-card__link',
        href: '#/product/' + product.id,
        'aria-label': product.title,
        onClick: (event) => {
          if (typeof onOpen === 'function' && !event.defaultPrevented) {
            event.preventDefault();
            onOpen(product.id);
          }
        },
      },
      h(
        'div',
        { class: 'product-card__media', 'aria-hidden': 'true' },
        h('span', { class: 'product-card__emoji' }, product.emoji || '🛍️'),
        isDeal ? h('span', { class: 'tag tag--deal product-card__corner' }, MESSAGES.home.deals) : null,
      ),
      h(
        'div',
        { class: 'product-card__body' },
        h('h3', { class: 'product-card__title' }, product.title),
        product.subtitle ? h('p', { class: 'product-card__subtitle' }, product.subtitle) : null,
        h(
          'p',
          { class: 'product-card__price' },
          h('span', { class: 'price price--current', 'data-role': 'price-current' }, formatCents(product.priceCents)),
          product.originPriceCents > product.priceCents
            ? h('span', { class: 'price price--origin' }, formatCents(product.originPriceCents))
            : null,
          discount ? h('span', { class: 'tag tag--discount' }, discount) : null,
        ),
        showShop && shopName ? h('p', { class: 'product-card__shop', 'data-role': 'card-shop' }, shopName) : null,
        h(
          'p',
          { class: 'product-card__meta' },
          h('span', { 'data-role': 'sales' }, '已售 ' + product.sales),
          showRating
            ? h('span', { class: 'product-card__rating', 'data-role': 'card-rating' }, '★ ' + ratingText)
            : null,
          product.tags && product.tags.length ? h('span', { class: 'product-card__tags' }, product.tags.join(' · ')) : null,
        ),
      ),
    ),
    showAdd
      ? h(
          'button',
          {
            type: 'button',
            class: 'product-card__add',
            'data-action': 'add-to-cart',
            'aria-label': '将「' + product.title + '」加入购物车',
            onClick: (event) => {
              event.preventDefault();
              event.stopPropagation();
              if (typeof onAdd === 'function') onAdd(product, event);
            },
          },
          '🛒',
        )
      : null,
  );

  return card;
}

/** 骨架卡（加载态） */
export function renderSkeleton() {
  return h(
    'div',
    { class: 'product-card product-card--skeleton', 'aria-hidden': 'true' },
    h('div', { class: 'skeleton skeleton--square' }),
    h('div', { class: 'skeleton skeleton--line' }),
    h('div', { class: 'skeleton skeleton--line skeleton--short' }),
    h('div', { class: 'skeleton skeleton--line skeleton--price' }),
  );
}

/** 商品网格 */
export function renderGrid(products, options = {}) {
  const { onAdd, onOpen, skeletonCount = 0 } = options;
  const items = skeletonCount
    ? Array.from({ length: skeletonCount }, () => renderSkeleton())
    : (products || []).map((product) => render({ product, onAdd, onOpen }));
  return h('div', { class: 'product-grid', 'data-role': options.role || 'product-grid' }, items);
}

export default { render, renderSkeleton, renderGrid };
