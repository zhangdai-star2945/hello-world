/**
 * 组件 · 移动端底部 TabBar（<1024px 显示，桌面端整体 display:none；切换只靠媒体查询）
 * 契约：render(props) -> HTMLElement；update(el, props) 局部更新（角标 / 当前项）
 */

import { TABBAR_ITEMS } from '../core/constants.js';
import { h, qs, qsa, on } from '../core/dom.js';

/**
 * @param {{ current?: string, cartBadge?: string, onNavigate?: (hash:string)=>void }} props
 */
export function render(props = {}) {
  const { current = 'home', cartBadge = '', onNavigate } = props;

  const items = TABBAR_ITEMS.map((item) => {
    const isActive = current === item.name;
    return h(
      'a',
      {
        class: 'tabbar__item' + (isActive ? ' is-active' : ''),
        href: item.hash,
        dataset: { tab: item.name },
        'aria-current': isActive ? 'page' : null,
        'aria-label': item.label,
        onClick: (event) => {
          if (typeof onNavigate === 'function') {
            event.preventDefault();
            onNavigate(item.hash);
          }
        },
      },
      h('span', { class: 'tabbar__icon', 'aria-hidden': 'true' }, item.icon),
      h('span', { class: 'tabbar__label' }, item.label),
      item.badge === 'cart'
        ? h(
            'span',
            {
              class: 'tabbar__badge' + (cartBadge ? '' : ' is-hidden'),
              'data-role': 'cart-badge',
              'aria-live': 'polite',
            },
            cartBadge,
          )
        : null,
    );
  });

  return h('nav', { class: 'tabbar', 'data-role': 'tabbar', 'aria-label': '底部导航' }, items);
}

export function update(el, props = {}) {
  if (!el) return el;
  if (props.current !== undefined) {
    for (const item of qsa('.tabbar__item', el)) {
      const active = item.dataset.tab === props.current;
      item.classList.toggle('is-active', active);
      if (active) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    }
  }
  if (props.cartBadge !== undefined) setCartBadge(el, props.cartBadge);
  return el;
}

export function setCartBadge(el, text) {
  const badge = qs('[data-role="cart-badge"]', el);
  if (!badge) return;
  badge.textContent = text || '';
  badge.classList.toggle('is-hidden', !text);
}

/** 键盘可达性：TabBar 内左右方向键在五项间移动焦点 */
export function bindKeyboard(el) {
  if (!el) return () => {};
  return on(el, 'keydown', (event) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    const items = qsa('.tabbar__item', el);
    const index = items.indexOf(document.activeElement);
    if (index < 0) return;
    event.preventDefault();
    const next = event.key === 'ArrowRight' ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
    items[next].focus();
  });
}

export default { render, update, setCartBadge, bindKeyboard };
