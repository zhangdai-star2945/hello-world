/**
 * 组件 · 排序条（CR-02 / docs/08 §4.2 #7）
 * 契约：render(props) -> HTMLElement；mount(el, props) -> cleanup
 * 钩子：data-role="sort-bar" + data-action="sort" + data-sort（**沿用既有钩子**，attack.mjs 依赖）
 * 视觉：复用 pages.css 既有 .sortbar / .sortbar__item / .is-active（CR-02 期间 pages.css 冻结，不改它）。
 * 值域由调用方决定：分类页 default|sales|price-asc|price-desc|new；结果页 relevance|price-asc|price-desc|sales。
 */

import { MESSAGES } from '../core/constants.js';
import { h } from '../core/dom.js';

/**
 * @param {{
 *   options?: Array<{key:string,label:string}>, value?: string, label?: string,
 *   onSelect?: Function|null, id?: string, role?: string
 * }} props
 */
export function render(props = {}) {
  const { options = [], value = '', label = '', onSelect = null, id = '', role = 'sort-bar' } = props;
  const list = (Array.isArray(options) ? options : []).filter((option) => option && option.key);
  return h(
    'div',
    {
      class: 'sortbar',
      'data-role': role,
      role: 'group',
      'aria-label': MESSAGES.sort.groupLabel,
      id: id || null,
    },
    label ? h('span', { class: 'sortbar__label' }, label) : null,
    list.map((option) =>
      h(
        'button',
        {
          type: 'button',
          class: 'sortbar__item' + (option.key === value ? ' is-active' : ''),
          'data-action': 'sort',
          'data-sort': option.key,
          'aria-pressed': option.key === value ? 'true' : 'false',
          onClick: () => {
            if (typeof onSelect === 'function') onSelect(option.key);
          },
        },
        option.label,
      ),
    ),
  );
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

export default { render, mount };
