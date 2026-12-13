/**
 * 组件 · Toast（顶部居中，3 秒自动消失，同时最多 1 条——新的覆盖旧的）
 * 容器 #toast-root 由 index.html 提供，跨页面不重建。文案与用法见 01 §5.4。
 */

import { LIMITS } from '../core/constants.js';
import { h, qs, clear } from '../core/dom.js';

let rootEl = null;
let timer = null;
let currentEl = null;

const ICONS = { success: '✅', info: 'ℹ️', error: '⚠️' };

export function mount(root) {
  rootEl = typeof root === 'string' ? qs(root) : root;
  return rootEl;
}

function ensureRoot() {
  if (rootEl && rootEl.isConnected !== false) return rootEl;
  rootEl = qs('#toast-root') || qs('[data-role="toast-root"]');
  return rootEl;
}

/**
 * @param {string} message 中文文案
 * @param {{ type?:'success'|'info'|'error', duration?:number, actionText?:string, onAction?:Function }} [options]
 */
export function show(message, options = {}) {
  const { type = 'info', duration = LIMITS.TOAST_MS, actionText, onAction } = options;
  const container = ensureRoot();
  if (!container || !message) return null;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  clear(container);
  const el = h(
    'div',
    {
      class: 'toast toast--' + type,
      'data-role': 'toast',
      role: type === 'error' ? 'alert' : 'status',
      'aria-live': type === 'error' ? 'assertive' : 'polite',
    },
    h('span', { class: 'toast__icon', 'aria-hidden': 'true' }, ICONS[type] || ICONS.info),
    h('span', { class: 'toast__text' }, message),
    actionText
      ? h(
          'button',
          {
            type: 'button',
            class: 'toast__action',
            onClick: () => {
              hide();
              if (typeof onAction === 'function') onAction();
            },
          },
          actionText,
        )
      : null,
  );
  container.appendChild(el);
  currentEl = el;
  const safeDuration = Math.min(LIMITS.TOAST_MAX_MS, Math.max(LIMITS.TOAST_MIN_MS, duration));
  timer = setTimeout(hide, safeDuration);
  return el;
}

export function hide() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  const container = ensureRoot();
  if (container) {
    if (currentEl) currentEl.classList.add('is-leaving');
    setTimeout(() => clear(container), 140);
  }
  currentEl = null;
}

export const toast = {
  mount,
  show,
  hide,
  success: (message, options) => show(message, { ...options, type: 'success' }),
  info: (message, options) => show(message, { ...options, type: 'info' }),
  error: (message, options) => show(message, { ...options, type: 'error' }),
};

export default toast;
