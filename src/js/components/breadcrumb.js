/**
 * 组件 · 面包屑（CR-02 / docs/08 §4.2 #6）
 * 契约：render(props) -> HTMLElement；mount(el, props) -> cleanup
 * 钩子：data-role="breadcrumb"（<nav aria-label="面包屑">）+ 每项 data-crumb ∈ home/category/sub/product
 * 末项不可点：<span aria-current="page">（无 href，Tab 不聚焦）。
 */

import { MESSAGES } from '../core/constants.js';
import { h } from '../core/dom.js';

const CRUMB_TYPES = ['home', 'category', 'sub', 'product'];

function crumbTypeOf(item, index, total) {
  if (item && item.type && CRUMB_TYPES.indexOf(item.type) >= 0) return item.type;
  if (index === 0) return 'home';
  if (index === total - 1) return 'product';
  return index === 1 ? 'category' : 'sub';
}

/**
 * @param {{ items?: Array<{label:string, href?:string, type?:string}>, scrollable?: boolean }} props
 */
export function render(props = {}) {
  const { items = [], scrollable = false } = props;
  const list = (Array.isArray(items) ? items : []).filter((item) => item && item.label !== undefined && item.label !== null);
  const nav = h('nav', {
    class: 'breadcrumb' + (scrollable ? ' breadcrumb--scroll' : ''),
    'data-role': 'breadcrumb',
    'aria-label': MESSAGES.breadcrumb.label,
  });
  const ol = h('ol', { class: 'breadcrumb__list' });
  list.forEach((item, index) => {
    const isLast = index === list.length - 1;
    const label = String(item.label);
    const node = isLast || !item.href
      ? h('span', { class: 'breadcrumb__current', 'aria-current': 'page', title: label }, label)
      : h('a', { class: 'breadcrumb__link', href: item.href }, label);
    ol.appendChild(
      h(
        'li',
        { class: 'breadcrumb__item', dataset: { crumb: crumbTypeOf(item, index, list.length) } },
        index > 0 ? h('span', { class: 'breadcrumb__sep', 'aria-hidden': 'true' }, MESSAGES.breadcrumb.separator) : null,
        node,
      ),
    );
  });
  nav.appendChild(ol);
  return nav;
}

/** 首页 › … 的默认首项（页面可直接拼在 items 前面） */
export function renderHome() {
  return { label: MESSAGES.breadcrumb.home, href: '#/', type: 'home' };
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

export default { render, renderHome, mount };
