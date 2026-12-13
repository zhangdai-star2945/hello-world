/**
 * 页面 · 404 兜底 page-404（#/not-found 及任何未知 hash）
 * 文件：src/js/pages/not-found.js｜标题固定：页面不存在 · 定期购
 * query：doc=terms|privacy 时追加「该协议为演示内容，本次交付不提供正式文本。」
 */

import { MESSAGES } from '../core/constants.js';
import { h } from '../core/dom.js';

export function render(params = {}) {
  const doc = (params.query || {}).doc;
  return h(
    'div',
    { class: 'page__content notfound-page' },
    h('p', { class: 'notfound__icon', 'aria-hidden': 'true' }, '🧭'),
    h('h1', { class: 'notfound__title' }, MESSAGES.notFound.title),
    h('p', { class: 'notfound__desc' }, MESSAGES.notFound.desc),
    doc ? h('p', { class: 'notice notice--muted', 'data-role': 'agreement-notice' }, MESSAGES.terms.demoNotice) : null,
    h('p', { class: 'notfound__hash', 'data-role': 'requested-hash' }, (params.query || {}).from || ''),
    h(
      'div',
      { class: 'notfound__actions' },
      h('a', { class: 'btn btn--lg btn--primary', href: '#/', 'data-action': 'go-home' }, MESSAGES.common.goHome),
      h('a', { class: 'btn btn--lg btn--secondary', href: '#/category' }, MESSAGES.notFound.category),
    ),
  );
}

export function mount() {
  return () => {};
}

export default { render, mount };
