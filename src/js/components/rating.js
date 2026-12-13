/**
 * 组件 · 星级评分（CR-02 / docs/08 §4.2 #1）
 * 契约：render(props) -> HTMLElement；mount(el, props) -> cleanup
 * 纯展示（不可聚焦）：role="img" + aria-label 承载语义，星形图标 aria-hidden。
 * 钩子：data-role="rating-stars" + data-value；评分行 data-role="rating-summary" + data-score + data-count。
 */

import { MESSAGES, formatCount, ratingScoreOf } from '../core/constants.js';
import { h, on } from '../core/dom.js';

const STAR_FULL = '★';
const STAR_EMPTY = '☆';

/** 四舍五入到 0.5，返回每颗星的状态（'full' | 'half' | 'empty'）——纯函数，node 可断言 */
export function starsOf(value, max = 5) {
  const total = Math.max(1, Math.trunc(Number(max) || 5));
  const raw = Number(value);
  const score = Number.isFinite(raw) ? Math.min(total, Math.max(0, raw)) : 0;
  const halves = Math.round(score * 2) / 2;
  const states = [];
  for (let index = 1; index <= total; index += 1) {
    if (halves >= index) states.push('full');
    else if (halves >= index - 0.5) states.push('half');
    else states.push('empty');
  }
  return states;
}

/** 保留 1 位小数（避免浮点噪声进 DOM 文本） */
export function roundScore(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(Math.min(5, Math.max(0, num)) * 10) / 10;
}

/**
 * @param {{ value?:number, max?:number, size?:'sm'|'md', showValue?:boolean, label?:string }} props
 */
export function render(props = {}) {
  const { value = 0, max = 5, size = 'sm', showValue = false, label = '' } = props;
  const score = roundScore(value);
  const states = starsOf(score, max);
  const ariaLabel = label || MESSAGES.rating.scoreLabel.replace('{score}', score).replace('{count}', 0);
  return h(
    'span',
    {
      class: 'rating rating--' + size,
      'data-role': 'rating-stars',
      'data-value': String(score),
      role: 'img',
      'aria-label': ariaLabel,
    },
    states.map((state) =>
      h('span', { class: 'rating__star is-' + state, 'aria-hidden': 'true' }, state === 'empty' ? STAR_EMPTY : STAR_FULL),
    ),
    showValue ? h('span', { class: 'rating__value', 'aria-hidden': 'true' }, MESSAGES.rating.scoreLabel.replace('{score}', score).replace('{count}', 0)) : null,
  );
}

/**
 * 详情页评分行：★ 4.9 分 · 1,369 条评价 · 已售 3260 · 库存 200 件
 * @param {{ score?:number, count?:number, sales?:number|null, stock?:number|null, onGoto?:Function|null }} props
 */
export function renderSummary(props = {}) {
  const { score = 0, count = 0, sales = null, stock = null, onGoto = null } = props;
  const safeScore = roundScore(score);
  const safeCount = Math.max(0, Math.trunc(Number(count) || 0));
  const summaryText = MESSAGES.rating.summary.replace('{score}', safeScore).replace('{count}', formatCount(safeCount));
  const children = [
    render({ value: safeScore, size: 'md', label: MESSAGES.rating.scoreLabel.replace('{score}', safeScore).replace('{count}', formatCount(safeCount)) }),
    h('span', { class: 'rating-summary__score' }, summaryText),
    sales === null ? null : h('span', { 'data-role': 'sales' }, MESSAGES.product.sold.replace('{n}', formatCount(sales))),
    stock === null ? null : h('span', { 'data-role': 'stock-hint' }, Number(stock) > 0 ? MESSAGES.product.stockLeft.replace('{n}', stock) : MESSAGES.product.soldOut),
  ];
  const attrs = {
    class: 'rating-summary' + (typeof onGoto === 'function' ? ' rating-summary--action' : ''),
    'data-role': 'rating-summary',
    'data-score': String(safeScore),
    'data-count': String(safeCount),
  };
  if (typeof onGoto !== 'function') return h('div', attrs, children);
  return h(
    'button',
    {
      ...attrs,
      type: 'button',
      'data-action': 'goto-reviews',
      'aria-label': MESSAGES.rating.gotoReviews,
      onClick: () => onGoto(safeScore, safeCount),
    },
    children,
  );
}

function build(props) {
  if (props && (props.count !== undefined || props.sales !== undefined || props.onGoto)) {
    return { el: renderSummary(props) };
  }
  return { el: render(props) };
}

/** 挂载到容器，返回清理函数 */
export function mount(el, props = {}) {
  const { el: node } = build(props);
  if (!el) return () => {};
  el.textContent = '';
  el.appendChild(node);
  return () => {
    if (node.parentNode === el) el.removeChild(node);
  };
}

/** 从商品直接渲染评分（商品 → 5 分制换算见 constants.ratingScoreOf） */
export function renderForProduct(product, options = {}) {
  return render({ value: ratingScoreOf(product), ...options });
}

export default { render, renderSummary, renderForProduct, starsOf, roundScore, mount };
