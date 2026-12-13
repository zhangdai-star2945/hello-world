/**
 * 组件 · SKU 规格选择器（CR-02 / docs/08 §4.2 #2）
 * 契约：render(props) -> HTMLElement；mount(el, props) -> cleanup
 * 钩子：data-role="sku-group" + data-group-id（role="radiogroup" aria-label="{组名}"）；
 *       data-role="sku-option" + data-action="pick-sku" + data-group-id + data-option-id（role="radio" aria-checked）；
 *       data-role="sku-delta"（价格增量文案）；缺货项 disabled + aria-disabled + 「缺货」角标。
 */

import { MESSAGES } from '../core/constants.js';
import { formatCents } from '../core/money.js';
import { h, on } from '../core/dom.js';

/** 每组是否都选中了合法项——纯函数，node 可断言 */
export function isAllSelected(groups, selected) {
  const list = Array.isArray(groups) ? groups : [];
  const chosen = selected && typeof selected === 'object' ? selected : {};
  if (!list.length) return false;
  return list.every((group) => {
    const options = Array.isArray(group.options) ? group.options : [];
    if (!options.length) return true;
    return options.some((option) => option.id === chosen[group.id]);
  });
}

function deltaText(deltaCents) {
  const cents = Number(deltaCents) || 0;
  if (!cents) return '';
  return (cents > 0 ? '+' : '-') + formatCents(Math.abs(cents));
}

function optionNode(group, option, selectedId, disabled) {
  const soldOut = Number(option.stock) === 0;
  const isSelected = option.id === selectedId;
  const delta = deltaText(option.priceDeltaCents);
  return h(
    'button',
    {
      type: 'button',
      class: 'sku-option' + (isSelected ? ' is-selected' : ''),
      role: 'radio',
      'data-role': 'sku-option',
      'data-action': 'pick-sku',
      'data-group-id': group.id,
      'data-option-id': option.id,
      'aria-checked': isSelected ? 'true' : 'false',
      'aria-disabled': soldOut ? 'true' : null,
      disabled: disabled === true || soldOut,
    },
    h('span', { class: 'sku-option__label' }, option.label),
    delta ? h('span', { class: 'sku-option__delta', 'data-role': 'sku-delta' }, delta) : null,
    soldOut ? h('span', { class: 'sku-option__badge' }, MESSAGES.product.skuOutOfStock) : null,
  );
}

function build(props) {
  const { groups = [], selected = {}, onChange = null, disabled = false } = props;
  const list = Array.isArray(groups) ? groups : [];
  const chosen = selected && typeof selected === 'object' ? selected : {};
  const offs = [];

  const pick = (group, option) => {
    if (disabled === true || Number(option.stock) === 0) return;
    const next = { ...chosen, [group.id]: option.id };
    Object.assign(chosen, next);
    root.querySelectorAll('[data-group-id="' + group.id + '"][data-option-id]').forEach((node) => {
      const active = node.getAttribute('data-option-id') === option.id;
      node.setAttribute('aria-checked', active ? 'true' : 'false');
      node.classList.toggle('is-selected', active);
    });
    if (typeof onChange === 'function') onChange(next, { groupId: group.id, optionId: option.id });
  };

  const groupNodes = list.map((group) => {
    const options = Array.isArray(group.options) ? group.options : [];
    const fallback = options.find((option) => Number(option.stock) !== 0) || options[0];
    const selectedId = chosen[group.id] !== undefined ? chosen[group.id] : fallback ? fallback.id : '';
    if (chosen[group.id] === undefined && selectedId) chosen[group.id] = selectedId;
    const optionsWrap = h(
      'div',
      { class: 'sku-group__options' },
      options.map((option) => optionNode(group, option, selectedId, disabled)),
    );
    const groupNode = h(
      'div',
      {
        class: 'sku-group',
        'data-role': 'sku-group',
        'data-group-id': group.id,
        role: 'radiogroup',
        'aria-label': group.label || MESSAGES.product.specTitle,
      },
      h('span', { class: 'sku-group__title', 'data-role': 'sku-group-title' }, group.label || MESSAGES.product.specTitle),
      optionsWrap,
    );
    // ← / → 在组内移动并选中（跳过缺货项），Home / End 到首尾（§8.1）
    offs.push(
      on(optionsWrap, 'keydown', (event) => {
        if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].indexOf(event.key) < 0) return;
        const nodes = Array.from(optionsWrap.querySelectorAll('[data-option-id]')).filter((node) => !node.disabled);
        if (!nodes.length) return;
        event.preventDefault();
        const active = nodes.findIndex((node) => node.getAttribute('data-option-id') === chosen[group.id]);
        let nextIndex = active < 0 ? 0 : active;
        if (event.key === 'ArrowLeft') nextIndex = active <= 0 ? nodes.length - 1 : active - 1;
        else if (event.key === 'ArrowRight') nextIndex = active >= nodes.length - 1 ? 0 : active + 1;
        else if (event.key === 'Home') nextIndex = 0;
        else if (event.key === 'End') nextIndex = nodes.length - 1;
        const target = nodes[nextIndex];
        target.focus();
        const option = options.find((item) => item.id === target.getAttribute('data-option-id'));
        if (option) pick(group, option);
      }),
    );
    return groupNode;
  });

  const root = h(
    'div',
    {
      class: 'sku-selector',
      'data-role': 'sku-selector',
      'aria-disabled': disabled === true ? 'true' : null,
      onClick: (event) => {
        const node = event.target && event.target.closest ? event.target.closest('[data-action="pick-sku"]') : null;
        if (!node || node.disabled) return;
        const group = list.find((item) => item.id === node.getAttribute('data-group-id'));
        const option = group ? (group.options || []).find((item) => item.id === node.getAttribute('data-option-id')) : null;
        if (group && option) pick(group, option);
      },
    },
    groupNodes,
  );

  return { el: root, off: () => offs.forEach((fn) => fn()) };
}

/**
 * @param {{
 *   groups?: Array<{id:string,label:string,options:Array<{id:string,label:string,priceDeltaCents:number,stock:number}>}>,
 *   selected?: object, onChange?: Function|null, disabled?: boolean
 * }} props
 */
export function render(props = {}) {
  return build(props).el;
}

/** 外部设选中态（不触发 onChange） */
export function setSelected(el, selected) {
  const chosen = selected && typeof selected === 'object' ? selected : {};
  if (!el) return chosen;
  el.querySelectorAll('[data-role="sku-group"]').forEach((groupNode) => {
    const groupId = groupNode.getAttribute('data-group-id');
    groupNode.querySelectorAll('[data-option-id]').forEach((node) => {
      const active = node.getAttribute('data-option-id') === chosen[groupId];
      node.setAttribute('aria-checked', active ? 'true' : 'false');
      node.classList.toggle('is-selected', active);
    });
  });
  return chosen;
}

/** 读取当前选中态 { groupId: optionId } */
export function readSelection(el) {
  const out = {};
  if (!el) return out;
  el.querySelectorAll('[data-role="sku-group"]').forEach((groupNode) => {
    const groupId = groupNode.getAttribute('data-group-id');
    const active = groupNode.querySelector('[data-option-id][aria-checked="true"]');
    if (active) out[groupId] = active.getAttribute('data-option-id');
  });
  return out;
}

/**
 * 按最新库存刷新可选择性（切换 SKU 后价格 / 库存联动的库存一侧）
 * @param {HTMLElement} el 选择器根节点
 * @param {Record<string, number>|Record<string, Record<string, number>>} stockByOption 形如 { 's-white': 0 } 或 { 'g-color': { 's-white': 0 } }
 */
export function syncStock(el, stockByOption) {
  const source = stockByOption && typeof stockByOption === 'object' ? stockByOption : {};
  if (!el) return;
  el.querySelectorAll('[data-role="sku-group"]').forEach((groupNode) => {
    const groupId = groupNode.getAttribute('data-group-id');
    const scoped = source[groupId] && typeof source[groupId] === 'object' ? source[groupId] : source;
    groupNode.querySelectorAll('[data-option-id]').forEach((node) => {
      const optionId = node.getAttribute('data-option-id');
      if (!Object.prototype.hasOwnProperty.call(scoped, optionId)) return;
      const soldOut = Number(scoped[optionId]) === 0;
      node.disabled = soldOut;
      if (soldOut) node.setAttribute('aria-disabled', 'true');
      else node.removeAttribute('aria-disabled');
      const badge = node.querySelector('.sku-option__badge');
      if (soldOut && !badge) node.appendChild(h('span', { class: 'sku-option__badge' }, MESSAGES.product.skuOutOfStock));
      if (!soldOut && badge) badge.remove();
    });
  });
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

export default { render, setSelected, readSelection, syncStock, isAllSelected, mount };
