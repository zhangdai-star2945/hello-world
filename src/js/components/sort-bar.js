/**
 * 组件 · 排序条（CR-02 / docs/08 §4.2 #7；2026-12-24 价格合并单按钮切换）
 * 契约：render(props) -> HTMLElement；mount(el, props) -> cleanup；update(el, props) 即时同步 active / 箭头 / aria
 *
 * 钩子（沿用既有 data-role="sort-bar" + data-action="sort" + data-sort，attack.mjs 等旧脚本依赖）：
 *   · 普通项：data-sort = 内部值（default / sales / new / relevance），与旧版完全一致；
 *   · 价格项：只有 **一个** 按钮（data-sort-key="price" 稳定标识），data-price-state="none|asc|desc"；
 *     data-sort 兼容旧选择器：中性态与升序为 price-asc，降序为 price-desc（同一时刻只存在一个价格按钮）。
 *   · 箭头 [data-role="sort-arrow"]：中性 ↕ / 升序 ↑ / 降序 ↓；状态通过 aria-pressed + 可读 aria-label 表达
 *     （F-06 修复：普通 <button> 不再使用仅适用于 columnheader/rowheader 的 aria-sort）。
 *
 * 状态机：点击价格项 —— 当前不是价格排序或已降序 → price-asc；已升序 → price-desc；
 *   切换到其他排序时价格项清空箭头（none），内部值域仍为 price-asc / price-desc（URL 兼容）。
 */

import { MESSAGES, PRICE_SORT_ARROWS, nextPriceSort, priceSortState, sortOptionKeyOf } from '../core/constants.js';
import { h } from '../core/dom.js';

/** 点击某展示项后的下一个内部排序值（纯函数，供 sort-bar 与单测复用） */
export function nextValueOf(currentValue, option) {
  if (option && option.priceToggle) return nextPriceSort(currentValue);
  return option && option.key ? option.key : currentValue;
}

function priceAriaLabel(label, state) {
  const name = label || '价格';
  if (state === 'asc') return name + '排序：升序，点击切换为降序';
  if (state === 'desc') return name + '排序：降序，点击切换为升序';
  return name + '排序：未启用，点击按价格升序';
}

function setState(root, value, options) {
  if (!root) return;
  const buttons = Array.from(root.querySelectorAll('[data-action="sort"]'));
  for (const button of buttons) {
    if (button.getAttribute('data-sort-key') === 'price') {
      const state = priceSortState(value);
      const active = state !== 'none';
      const label = button.getAttribute('data-label') || '价格';
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
      button.setAttribute('data-price-state', state);
      button.setAttribute('data-sort', state === 'desc' ? 'price-desc' : 'price-asc');
      // F-06：aria-sort 只适用于 columnheader/rowheader；按钮用 aria-pressed + aria-label 表达升/降序
      button.removeAttribute('aria-sort');
      button.setAttribute('aria-label', priceAriaLabel(label, state));
      const arrow = button.querySelector('[data-role="sort-arrow"]');
      if (arrow) arrow.textContent = ' ' + PRICE_SORT_ARROWS[state];
    } else {
      const active = button.getAttribute('data-sort') === value;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
      button.removeAttribute('aria-sort');
    }
  }
  root.setAttribute('data-value', String(value || ''));
  if (Array.isArray(options)) root.setAttribute('data-active-option', sortOptionKeyOf(value, options, ''));
}

/**
 * @param {{
 *   options?: Array<{key:string,label:string,priceToggle?:boolean}>, value?: string, label?: string,
 *   onSelect?: ((nextKey:string, option:object)=>void)|null, id?: string, role?: string
 * }} props
 */
export function render(props = {}) {
  const { options = [], value = '', label = '', onSelect = null, id = '', role = 'sort-bar' } = props;
  const list = (Array.isArray(options) ? options : []).filter((option) => option && option.key);
  // 闭包里的「当前值」从已挂载 DOM 的 data-value 读取（update() 就地更新后，再次点击不会用到旧的初始值）
  let root = null;
  const currentValue = () => (root && root.getAttribute('data-value')) || value;
  const items = list.map((option) => {
    if (option.priceToggle) {
      const state = priceSortState(value);
      const active = state !== 'none';
      const text = option.label || '价格';
      return h(
        'button',
        {
          type: 'button',
          class: 'sortbar__item sortbar__item--price' + (active ? ' is-active' : ''),
          'data-action': 'sort',
          'data-sort': state === 'desc' ? 'price-desc' : 'price-asc',
          'data-sort-key': 'price',
          'data-price-state': state,
          'data-label': text,
          'aria-pressed': active ? 'true' : 'false',
          'aria-label': priceAriaLabel(text, state),
          onClick: () => {
            if (typeof onSelect === 'function') onSelect(nextPriceSort(currentValue()), option);
          },
        },
        h('span', { class: 'sortbar__text' }, text),
        h('span', { class: 'sortbar__arrow', 'data-role': 'sort-arrow', 'aria-hidden': 'true' }, ' ' + PRICE_SORT_ARROWS[state]),
      );
    }
    const active = option.key === value;
    return h(
      'button',
      {
        type: 'button',
        class: 'sortbar__item' + (active ? ' is-active' : ''),
        'data-action': 'sort',
        'data-sort': option.key,
        'aria-pressed': active ? 'true' : 'false',
        onClick: () => {
          if (typeof onSelect === 'function') onSelect(option.key, option);
        },
      },
      option.label,
    );
  });

  root = h(
    'div',
    {
      class: 'sortbar',
      'data-role': role,
      role: 'group',
      'aria-label': MESSAGES.sort.groupLabel,
      id: id || null,
    },
    label ? h('span', { class: 'sortbar__label' }, label) : null,
    items,
  );
  setState(root, value, list);
  return root;
}

/** 就地更新 active / 箭头 / aria（不重建 DOM，不抢焦点） */
export function update(el, props = {}) {
  if (!el) return el;
  const root =
    el.getAttribute && el.getAttribute('data-role') === (props.role || 'sort-bar')
      ? el
      : typeof el.querySelector === 'function'
        ? el.querySelector('[data-role="' + (props.role || 'sort-bar') + '"]')
        : null;
  if (!root) return el;
  if (props.value !== undefined) setState(root, props.value, props.options);
  return el;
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

export default { render, mount, update, nextValueOf };
