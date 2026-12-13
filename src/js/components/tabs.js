/**
 * 组件 · Tabs（CR-02 / docs/08 §4.2 #13）
 * 契约：render(props) -> HTMLElement；mount(el, props) -> cleanup
 * 通用：详情页四栏（action='switch-detail-tab'、keyName='tab'）与订单页六栏（action='filter-status'、keyName='status'）
 * 共用同一实现；键盘 ← / → 移动并激活，Home / End 到首尾（§8.1）。
 * 钩子：data-role="{role}" + role="tablist"；按钮 role="tab" + data-action + data-{keyName} + aria-selected。
 */

import { h, on } from '../core/dom.js';

function keyAttrOf(keyName) {
  return 'data-' + String(keyName || 'tab');
}

function build(props) {
  const {
    items = [],
    value = '',
    scrollable = true,
    onSelect = null,
    action = 'switch-detail-tab',
    keyName = 'tab',
    role = 'detail-tabs',
    ariaLabel = '',
    panelIdPrefix = '',
  } = props;
  const list = (Array.isArray(items) ? items : []).filter((item) => item && item.key);
  const offs = [];
  const buttons = [];

  const activate = (key, focus) => {
    buttons.forEach((button) => {
      const active = button.dataset[keyName] === key;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
      button.tabIndex = active ? 0 : -1;
      if (active && focus) button.focus();
    });
    if (typeof onSelect === 'function') onSelect(key);
  };

  const root = h('div', {
    class: 'tabs' + (scrollable ? ' tabs--scroll' : ''),
    'data-role': role,
    role: 'tablist',
    'aria-label': ariaLabel || null,
  });

  list.forEach((item) => {
    const active = item.key === value;
    const attrs = {
      type: 'button',
      class: 'tabs__item' + (active ? ' is-active' : ''),
      role: 'tab',
      'data-action': action,
      'aria-selected': active ? 'true' : 'false',
      tabindex: active ? '0' : '-1',
      onClick: () => activate(item.key, false),
    };
    if (keyName) attrs[keyAttrOf(keyName)] = item.key;
    if (panelIdPrefix) {
      attrs.id = panelIdPrefix + '-tab-' + item.key;
      attrs['aria-controls'] = panelIdPrefix + '-panel-' + item.key;
    }
    const button = h('button', attrs, item.label, item.count === undefined || item.count === null ? null : h('span', { class: 'tabs__count' }, '(' + item.count + ')'));
    buttons.push(button);
    root.appendChild(button);
  });

  offs.push(
    on(root, 'keydown', (event) => {
      const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
      if (keys.indexOf(event.key) < 0) return;
      const nodes = Array.from(root.querySelectorAll('[role="tab"]'));
      if (!nodes.length) return;
      event.preventDefault();
      const index = nodes.indexOf(event.target);
      let next = index < 0 ? 0 : index;
      if (event.key === 'ArrowLeft') next = index <= 0 ? nodes.length - 1 : index - 1;
      else if (event.key === 'ArrowRight') next = index >= nodes.length - 1 ? 0 : index + 1;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = nodes.length - 1;
      const target = nodes[next];
      activate(target.dataset[keyName], true);
    }),
  );

  return { el: root, off: () => offs.forEach((fn) => fn()) };
}

/**
 * @param {{
 *   items?: Array<{key:string,label:string,count?:number}>, value?: string, scrollable?: boolean,
 *   onSelect?: Function|null, action?: string, keyName?: string, role?: string,
 *   ariaLabel?: string, panelIdPrefix?: string
 * }} props
 */
export function render(props = {}) {
  return build(props).el;
}

/** 外部切换激活项（不触发 onSelect） */
export function setActive(el, key) {
  if (!el) return null;
  el.querySelectorAll('[role="tab"]').forEach((button) => {
    const active = button.getAttribute('data-tab') === key || button.getAttribute('data-status') === key;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-selected', active ? 'true' : 'false');
    button.tabIndex = active ? 0 : -1;
  });
  return key;
}

/** 读取当前激活项 key */
export function readActive(el) {
  if (!el) return '';
  const active = el.querySelector('[role="tab"][aria-selected="true"]');
  if (!active) return '';
  return active.getAttribute('data-tab') || active.getAttribute('data-status') || '';
}

/** 供页面把面板与 tab 关联（返回解绑函数） */
export function bindKeyboard(el) {
  if (!el) return () => {};
  const handler = (event) => {
    const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (keys.indexOf(event.key) < 0) return;
    const nodes = Array.from(el.querySelectorAll('[role="tab"]'));
    if (!nodes.length) return;
    event.preventDefault();
    const index = nodes.indexOf(event.target);
    let next = index < 0 ? 0 : index;
    if (event.key === 'ArrowLeft') next = index <= 0 ? nodes.length - 1 : index - 1;
    else if (event.key === 'ArrowRight') next = index >= nodes.length - 1 ? 0 : index + 1;
    else if (event.key === 'Home') next = 0;
    else next = nodes.length - 1;
    nodes[next].focus();
    nodes[next].click();
  };
  return on(el, 'keydown', handler);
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

export default { render, setActive, readActive, bindKeyboard, mount };
