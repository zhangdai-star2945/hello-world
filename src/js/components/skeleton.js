/**
 * 组件 · 骨架屏（CR-02 / docs/08 §4.2 #10）
 * 契约：render(props) -> HTMLElement；mount(el, props) -> cleanup
 * 加载态专用：整块 aria-hidden="true"（无障碍播报由页面根的 aria-busy 承担）。
 * 变体：card-grid / row-card / order-card / cart-line / review / detail
 */

import { h } from '../core/dom.js';

const VARIANTS = ['card-grid', 'row-card', 'order-card', 'cart-line', 'review', 'detail'];

function block(className) {
  return h('div', { class: 'skeleton ' + className, 'aria-hidden': 'true' });
}

function cardSkeleton() {
  return h(
    'div',
    { class: 'product-card product-card--skeleton', 'aria-hidden': 'true' },
    h('div', { class: 'skeleton skeleton--square' }),
    h('div', { class: 'skeleton skeleton--line' }),
    h('div', { class: 'skeleton skeleton--line skeleton--short' }),
    h('div', { class: 'skeleton skeleton--line skeleton--price' }),
  );
}

function itemsOf(variant, count) {
  const total = Math.max(1, Math.trunc(Number(count) || 1));
  if (variant === 'card-grid') return Array.from({ length: total }, cardSkeleton);
  if (variant === 'row-card') return Array.from({ length: total }, () => block('skeleton--row'));
  if (variant === 'order-card') return Array.from({ length: total }, () => block('skeleton--card'));
  if (variant === 'cart-line') return Array.from({ length: total }, () => block('skeleton--cart-line'));
  if (variant === 'review') return Array.from({ length: total }, () => block('skeleton--review'));
  return Array.from({ length: total }, () => block('skeleton--detail'));
}

/**
 * @param {{ variant?: string, count?: number, role?: string }} props
 */
export function render(props = {}) {
  const { variant = 'card-grid', count = 3, role = 'grid-skeleton' } = props;
  const kind = VARIANTS.indexOf(variant) >= 0 ? variant : 'card-grid';
  const root = h('div', { class: 'skeleton-grid', dataset: { role }, 'aria-hidden': 'true' }, itemsOf(kind, count));
  return root;
}

/** 商品网格骨架（分类页 / 搜索页 / 推荐位） */
export function grid(count = 6, role = 'grid-skeleton') {
  return render({ variant: 'card-grid', count, role });
}

/** 纵向列表骨架（订单 / 购物车 / 评价） */
export function rows(count = 3, variant = 'order-card', role = 'list-skeleton') {
  return h('div', { class: 'skeleton-list', dataset: { role }, 'aria-hidden': 'true' }, itemsOf(variant, count));
}

export function mount(el, props = {}) {
  const node = render(props);
  if (!el) return () => {};
  el.textContent = '';
  el.appendChild(node);
  return () => {
    if (node.parentNode === el) el.removeChild(node);
  };
}

export default { render, grid, rows, mount };
