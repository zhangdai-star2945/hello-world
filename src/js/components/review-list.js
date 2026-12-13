/**
 * 组件 · 评价区（CR-02 / docs/08 §4.2 #14）
 * 契约：render(props) -> HTMLElement；mount(el, props) -> cleanup
 * 钩子：data-role="rating-bars"（每行 data-star + data-role="rating-bar"）；
 *       data-role="review-list" + data-role="review-item"（review-avatar / review-nick / review-stars / review-date / review-spec / review-text）
 */

import { MESSAGES, buildDistribution as buildDistributionPure, formatCount } from '../core/constants.js';
import { render as renderStars } from './rating.js';
import { h } from '../core/dom.js';

/** 评分分布（5 → 1 星，百分比之和恒为 100）——纯函数，node 可断言 */
export function buildDistribution(reviews, total) {
  return buildDistributionPure(reviews, total);
}

/**
 * 评分分布条形（role="img" + aria-label="5 星占 83%"；容器 aria-hidden 由行自身承载语义）
 * @param {{ distribution?: Array<{star:number,percent:number}>, total?: number }} props
 */
export function renderDistribution(props = {}) {
  const { distribution = [], total = 0 } = props;
  const rows = Array.isArray(distribution) && distribution.length ? distribution : buildDistributionPure([], 0);
  const wrap = h('div', { class: 'rating-bars', 'data-role': 'rating-bars', 'data-total': String(Math.max(0, Math.trunc(Number(total) || 0))) });
  rows.forEach((row) => {
    const star = Math.trunc(Number(row.star) || 0);
    const percent = Math.max(0, Math.min(100, Math.round(Number(row.percent) || 0)));
    wrap.appendChild(
      h(
        'div',
        {
          class: 'rating-bars__row',
          dataset: { star: String(star) },
          role: 'img',
          'aria-label': MESSAGES.rating.distributionLabel.replace('{star}', star).replace('{percent}', percent),
        },
        h('span', { class: 'rating-bars__label', 'aria-hidden': 'true' }, MESSAGES.rating.starsLabel.replace('{n}', star)),
        h(
          'span',
          { class: 'rating-bars__track', 'aria-hidden': 'true' },
          h('span', { class: 'rating-bars__fill', 'data-role': 'rating-bar', style: { width: percent + '%' } }),
        ),
        h('span', { class: 'rating-bars__percent', 'aria-hidden': 'true' }, percent + '%'),
      ),
    );
  });
  return wrap;
}

function reviewItem(review) {
  const stars = Math.max(1, Math.min(5, Math.trunc(Number(review.stars) || 5)));
  return h(
    'li',
    { class: 'review-item', 'data-role': 'review-item', dataset: { reviewId: review.id || '' } },
    h(
      'div',
      { class: 'review-item__head' },
      h('span', { class: 'review-item__avatar', 'data-role': 'review-avatar', 'aria-hidden': 'true' }, review.avatarText || ''),
      h('span', { class: 'review-item__nick', 'data-role': 'review-nick' }, review.nickname || ''),
      h('span', { 'data-role': 'review-stars' }, renderStars({ value: stars, size: 'sm' })),
      h('span', { class: 'review-item__date', 'data-role': 'review-date' }, review.date || ''),
    ),
    h('p', { class: 'review-item__spec', 'data-role': 'review-spec' }, MESSAGES.review.specPrefix + (review.specLabel || '')),
    h('p', { class: 'review-item__text', 'data-role': 'review-text' }, review.content || ''),
  );
}

/**
 * @param {{
 *   reviews?: Array<object>, score?: number, total?: number,
 *   distribution?: Array<{star:number,percent:number}>|null, withDistribution?: boolean
 * }} props
 */
export function render(props = {}) {
  const { reviews = [], score = 0, total = 0, distribution = null, withDistribution = true } = props;
  const list = Array.isArray(reviews) ? reviews : [];
  const wrap = h('div', { class: 'review-block', 'data-role': 'reviews' });
  if (withDistribution) {
    wrap.appendChild(renderDistribution({ distribution: distribution || buildDistributionPure(list, total), total }));
  }
  if (!list.length) {
    wrap.appendChild(h('p', { class: 'review-list__empty', 'data-role': 'review-empty' }, MESSAGES.review.empty));
    return wrap;
  }
  wrap.appendChild(h('ul', { class: 'review-list', 'data-role': 'review-list' }, list.map(reviewItem)));
  return wrap;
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

export default { render, renderDistribution, buildDistribution, mount };
