/**
 * 组件 · 店铺分组头 / 分组容器（CR-02 / docs/08 §4.2 #12）
 * 契约：render(props) -> HTMLElement（组头）；renderSection(props) -> <section data-role="shop-group">（组头 + 组内行）；
 *       groupByShop(lines) 为纯函数（node 可断言）；mount(el, props) -> cleanup
 * 钩子：data-role="shop-group" + data-shop-id + data-shop-name；组头 data-role="shop-head"；
 *       组内全选 data-action="toggle-shop"；计数 data-role="shop-count"。
 */

import { MESSAGES } from '../core/constants.js';
import { h, on } from '../core/dom.js';

/**
 * 按店铺分组（保持购物车行原顺序；无店铺快照的行归入 shopId='' 的兜底组）
 * @param {Array<object>} lines 购物车行 / 订单行
 * @returns {Array<{shopId:string,shopName:string,lines:Array<object>,count:number,selectedCount:number,allSelected:boolean,someSelected:boolean}>}
 */
export function groupByShop(lines) {
  const list = Array.isArray(lines) ? lines : [];
  const groups = [];
  const index = new Map();
  for (const line of list) {
    if (!line || typeof line !== 'object') continue;
    const shopId = line.shopId ? String(line.shopId) : '';
    const shopName = line.shopName ? String(line.shopName) : '';
    const key = shopId || shopName || '__unknown__';
    let group = index.get(key);
    if (!group) {
      group = { shopId, shopName, key, lines: [], count: 0, selectedCount: 0, allSelected: false, someSelected: false };
      index.set(key, group);
      groups.push(group);
    }
    group.lines.push(line);
    group.count += Number(line.qty) > 0 ? Math.trunc(Number(line.qty)) : 1;
    if (line.selected === true) group.selectedCount += 1;
  }
  for (const group of groups) {
    const total = group.lines.length;
    group.allSelected = total > 0 && group.selectedCount === total;
    group.someSelected = group.selectedCount > 0 && group.selectedCount < total;
  }
  return groups;
}

function checkboxNode(props, action, checked, indeterminate) {
  const input = h('input', {
    type: 'checkbox',
    class: 'checkbox__input',
    'data-action': action,
    'aria-label': props.ariaLabel || '',
    checked: checked === true,
  });
  if (indeterminate) input.indeterminate = true;
  return input;
}

/**
 * 组头（可勾选 / 只读）
 * @param {{ shopId?:string, shopName?:string, count?:number, checked?:boolean, indeterminate?:boolean,
 *           readonly?:boolean, onToggle?:Function|null, ariaLabel?:string }} props
 */
export function render(props = {}) {
  const { shopName = '', count = 0, checked = false, indeterminate = false, readonly = false, onToggle = null } = props;
  const countText = MESSAGES.shop.count.replace('{n}', Math.max(0, Math.trunc(Number(count) || 0)));
  const head = h('div', { class: 'shop-group__head', 'data-role': 'shop-head' });
  if (!readonly) {
    const input = checkboxNode(
      { ariaLabel: MESSAGES.shop.selectAll.replace('{name}', shopName) },
      'toggle-shop',
      checked,
      indeterminate,
    );
    head.appendChild(
      h(
        'label',
        { class: 'checkbox shop-group__check' },
        input,
        h('span', { class: 'checkbox__box', 'aria-hidden': 'true' }, '✓'),
      ),
    );
    if (typeof onToggle === 'function') {
      input.addEventListener('change', () => onToggle(input.checked));
    }
  }
  head.appendChild(h('span', { class: 'shop-group__name' }, shopName || MESSAGES.common.empty));
  head.appendChild(h('span', { class: 'shop-group__sep', 'aria-hidden': 'true' }, '·'));
  head.appendChild(h('span', { class: 'shop-group__count', 'data-role': 'shop-count' }, countText));
  return head;
}

/** 完整分组容器：<section data-role="shop-group"> + 组头 + 组内行 */
export function renderSection(props = {}) {
  const { shopId = '', shopName = '', count = 0, checked = false, indeterminate = false, readonly = false, onToggle = null, children = [] } = props;
  return h(
    'section',
    { class: 'shop-group', 'data-role': 'shop-group', dataset: { shopId, shopName } },
    render({ shopName, count, checked, indeterminate, readonly, onToggle }),
    h('div', { class: 'shop-group__body' }, children),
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

export default { render, renderSection, groupByShop, mount };
