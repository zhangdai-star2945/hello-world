/**
 * 组件 · 已选条件条（CR-02 / docs/08 §4.2 #5）
 * 契约：render(props) -> HTMLElement；mount(el, props) -> cleanup
 * 钩子：data-role="active-filters"（无筛选时整块 hidden）；chip 按钮 data-action="remove-filter" + data-filter-key；
 *       清空 data-action="clear-filters"。整个 chip 就是按钮（命中区 44×44），× 只是装饰性字形。
 */

import { MESSAGES, toFilterItems } from '../core/constants.js';
import { h, on } from '../core/dom.js';

/** 筛选值 → chip 数组 [{key,label}]（纯函数，委托 constants.toFilterItems，全站唯一口径） */
export function toItems(value) {
  return toFilterItems(value);
}

function build(props) {
  const { items = [], onRemove = null, onClear = null, hidden = null } = props;
  const list = (Array.isArray(items) ? items : []).filter((item) => item && item.key);
  const isHidden = hidden === null ? list.length === 0 : hidden === true;
  const offs = [];

  const root = h('div', {
    class: 'active-filters',
    'data-role': 'active-filters',
    role: 'group',
    'aria-label': MESSAGES.filter.activeLabel,
    hidden: isHidden,
  });

  const ul = h('ul', { class: 'active-filters__list' });
  list.forEach((item) => {
    ul.appendChild(
      h(
        'li',
        null,
        h(
          'button',
          {
            type: 'button',
            class: 'chip chip--removable',
            'data-action': 'remove-filter',
            'data-filter-key': item.key,
            'aria-label': MESSAGES.filter.removeChip.replace('{label}', item.label),
            onClick: () => {
              if (typeof onRemove === 'function') onRemove(item.key, item);
            },
          },
          item.label,
          h('span', { class: 'chip__close', 'aria-hidden': 'true' }, '×'),
        ),
      ),
    );
  });
  root.appendChild(ul);
  if (list.length) {
    root.appendChild(
      h(
        'button',
        {
          type: 'button',
          class: 'active-filters__clear',
          'data-action': 'clear-filters',
          onClick: () => {
            if (typeof onClear === 'function') onClear();
          },
        },
        MESSAGES.filter.clearAll,
      ),
    );
  }

  return { el: root, off: () => offs.forEach((fn) => fn()) };
}

/**
 * @param {{ items?: Array<{key:string,label:string}>, onRemove?: Function|null, onClear?: Function|null, hidden?: boolean|null }} props
 */
export function render(props = {}) {
  return build(props).el;
}

export function mount(el, props = {}) {
  const { el: node, off } = build(props);
  if (!el) return () => {};
  el.textContent = '';
  el.appendChild(node);
  return () => {
    off();
    if (node.parentNode === el) el.removeChild(node);
  };
}

export default { render, toItems, mount };
