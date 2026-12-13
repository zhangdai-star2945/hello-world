/**
 * 组件 · 空态（CR-02 / docs/08 §4.2 #9）
 * 契约：render(props) -> HTMLElement；mount(el, props) -> cleanup
 * 钩子：data-role="empty-state"（沿用既有钩子）+ 按钮 data-role="empty-action" + data-action
 * 结构沿用既有 .empty-state / .empty-state__icon / __title / __desc（components.css 既有规则）。
 */

import { h } from '../core/dom.js';

/**
 * @param {{
 *   icon?: string, title?: string, desc?: string, hidden?: boolean,
 *   primary?: { text:string, action?:string, onClick?:Function }|null,
 *   secondary?: { text:string, action?:string, onClick?:Function }|null,
 *   titleId?: string
 * }} props
 */
export function render(props = {}) {
  const { icon = '🔍', title = '', desc = '', hidden = false, primary = null, secondary = null, titleId = '' } = props;
  const buttons = [];
  if (primary && primary.text) {
    buttons.push(
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn--md btn--primary',
          'data-role': 'empty-action',
          'data-action': primary.action || 'empty-primary',
          hidden: primary.hidden === true,
          onClick: (event) => {
            if (typeof primary.onClick === 'function') primary.onClick(event);
          },
        },
        primary.text,
      ),
    );
  }
  if (secondary && secondary.text) {
    buttons.push(
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn--md btn--secondary',
          'data-role': 'empty-action',
          'data-action': secondary.action || 'empty-secondary',
          onClick: (event) => {
            if (typeof secondary.onClick === 'function') secondary.onClick(event);
          },
        },
        secondary.text,
      ),
    );
  }
  return h(
    'div',
    { class: 'empty-state', 'data-role': 'empty-state', hidden: hidden === true },
    h('p', { class: 'empty-state__icon', 'aria-hidden': 'true' }, icon),
    h('h2', { class: 'empty-state__title', id: titleId || null, tabindex: '-1' }, title),
    desc ? h('p', { class: 'empty-state__desc' }, desc) : null,
    buttons.length ? h('div', { class: 'empty-state__actions' }, buttons) : null,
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
