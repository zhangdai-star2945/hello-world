/**
 * 组件 · 分页器（CR-02 / docs/08 §4.2 #8）
 * 契约：render(props) -> HTMLElement；mount(el, props) -> cleanup
 * 变体：variant='pager'（桌面页码）/ 'load-more'（移动加载更多，搜索结果页复用同一组件）
 * 钩子：data-role="pagination" / data-action="page" + data-page；data-role="load-more" + data-action="load-more"
 */

import { MESSAGES } from '../core/constants.js';
import { h } from '../core/dom.js';

/** 要显示的页码数组（含省略号规则）——纯函数，node 可断言 */
export function pageWindow(page, pageCount) {
  const total = Math.max(1, Math.trunc(Number(pageCount) || 1));
  const current = Math.min(total, Math.max(1, Math.trunc(Number(page) || 1)));
  if (total <= 7) {
    const all = [];
    for (let index = 1; index <= total; index += 1) all.push(index);
    return all;
  }
  const out = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  if (start > 2) out.push('…');
  for (let index = start; index <= end; index += 1) out.push(index);
  if (end < total - 1) out.push('…');
  out.push(total);
  return out;
}

function pageButton(label, page, current, disabled, onPage, extra = {}) {
  return h(
    'button',
    {
      type: 'button',
      class: 'pagination__btn',
      'data-action': 'page',
      'data-page': String(page),
      'aria-label': MESSAGES.pagination.page.replace('{n}', page),
      'aria-current': current ? 'page' : null,
      disabled: disabled === true,
      onClick: () => {
        if (typeof onPage === 'function') onPage(page);
      },
      ...extra,
    },
    label,
  );
}

function renderPager(props) {
  const { page = 1, pageCount = 1, onPage = null, total = 0 } = props;
  const count = Math.max(1, Math.trunc(Number(pageCount) || 1));
  const current = Math.min(count, Math.max(1, Math.trunc(Number(page) || 1)));
  const nav = h('nav', { class: 'pagination', 'data-role': 'pagination', 'aria-label': MESSAGES.pagination.label });
  nav.appendChild(pageButton(MESSAGES.pagination.prev, 'prev', false, current <= 1, onPage));
  for (const entry of pageWindow(current, count)) {
    if (entry === '…') {
      nav.appendChild(h('span', { class: 'pagination__gap', 'aria-hidden': 'true' }, MESSAGES.pagination.gap));
      continue;
    }
    nav.appendChild(pageButton(String(entry), entry, entry === current, entry === current, onPage));
  }
  nav.appendChild(pageButton(MESSAGES.pagination.next, 'next', false, current >= count, onPage));
  nav.dataset.total = String(Math.max(0, Math.trunc(Number(total) || 0)));
  return nav;
}

function renderLoadMore(props) {
  const { total = 0, remaining = 0, loading = false, onPage = null, nextPage = 0 } = props;
  const root = h('div', { class: 'load-more', 'data-role': 'load-more' });
  const left = Math.max(0, Math.trunc(Number(remaining) || 0));
  if (left <= 0) {
    root.appendChild(h('p', { class: 'load-more__done', 'data-role': 'load-more-done' }, MESSAGES.pagination.allLoaded.replace('{n}', Math.max(0, Math.trunc(Number(total) || 0)))));
    return root;
  }
  root.appendChild(
    h(
      'button',
      {
        type: 'button',
        class: 'btn btn--md btn--secondary btn--block',
        'data-action': 'load-more',
        'aria-busy': loading ? 'true' : 'false',
        disabled: loading === true,
        onClick: () => {
          if (typeof onPage === 'function') onPage(nextPage || undefined);
        },
      },
      loading ? MESSAGES.pagination.loading : MESSAGES.pagination.loadMore.replace('{n}', left),
    ),
  );
  return root;
}

/**
 * @param {{
 *   variant?: 'pager'|'load-more', page?: number, pageCount?: number, total?: number,
 *   remaining?: number, nextPage?: number, loading?: boolean, onPage?: Function|null
 * }} props
 */
export function render(props = {}) {
  const variant = props.variant === 'load-more' ? 'load-more' : 'pager';
  return variant === 'load-more' ? renderLoadMore(props) : renderPager(props);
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

export default { render, pageWindow, mount };
