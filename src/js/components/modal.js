/**
 * 组件 · Modal（桌面居中 480px / 移动端底部抽屉，Esc 关闭、焦点陷阱、焦点归还）
 * 容器 #modal-root 由 index.html 提供，跨页面不重建。
 */

import { MESSAGES } from '../core/constants.js';
import { h, qs, qsa, on, clear } from '../core/dom.js';

let rootEl = null;
let active = null;
let lastFocused = null;

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function mount(root) {
  rootEl = typeof root === 'string' ? qs(root) : root;
  return rootEl;
}

function ensureRoot() {
  if (rootEl && rootEl.isConnected !== false) return rootEl;
  rootEl = qs('#modal-root') || qs('[data-role="modal-root"]');
  return rootEl;
}

/**
 * 打开 Modal
 * @param {{
 *   title: string, content?: Node|string, confirmText?: string, cancelText?: string,
 *   danger?: boolean, size?: 'md'|'lg'|'drawer', bodyClass?: string,
 *   confirmDisabled?: boolean, hideCancel?: boolean,
 *   onConfirm?: Function, onCancel?: Function, onClose?: Function, closeOnOverlay?: boolean
 * }} options
 * @returns {{ close:Function, el:HTMLElement, body:HTMLElement, setError:Function, setLoading:Function, setConfirmDisabled:Function }}
 */
export function open(options = {}) {
  const {
    title,
    content = null,
    confirmText = MESSAGES.common.confirm,
    cancelText = MESSAGES.common.cancel,
    danger = false,
    size = 'md',
    hideCancel = false,
    confirmDisabled = false,
    onConfirm,
    onCancel,
    onClose,
    closeOnOverlay = true,
  } = options;

  const container = ensureRoot();
  if (!container) return null;
  close();
  lastFocused = typeof document !== 'undefined' ? document.activeElement : null;
  clear(container);

  const titleId = 'modal-title-' + Math.random().toString(16).slice(2, 8);
  const errorNode = h('p', { class: 'modal__error', 'data-role': 'modal-error', 'aria-live': 'polite' });

  const confirmBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn btn--lg ' + (danger ? 'btn--danger' : 'btn--primary'),
      'data-action': 'modal-confirm',
      disabled: confirmDisabled,
      onClick: async () => {
        if (typeof onConfirm !== 'function') {
          close();
          return;
        }
        const result = onConfirm(api);
        if (result && typeof result.then === 'function') {
          api.setLoading(true);
          try {
            const keep = await result;
            if (keep !== false) close();
          } finally {
            api.setLoading(false);
          }
          return;
        }
        // 同步返回值：仅当显式返回 false 时保持打开（modal.confirm 走这条路径，必须关闭对话框）
        if (result !== false) close();
      },
    },
    confirmText,
  );

  const cancelBtn = hideCancel
    ? null
    : h(
        'button',
        {
          type: 'button',
          class: 'btn btn--lg btn--secondary',
          'data-action': 'modal-cancel',
          onClick: () => {
            // 必须先关闭当前弹窗、再执行 onCancel：
            // onCancel 可能打开**下一个**弹窗（「关于」→「清空演示数据」二次确认），
            // 若先 onCancel 再 close()，会把刚打开的确认框一起关掉（2026-12-13 实证：按钮点了没反应）。
            close();
            if (typeof onCancel === 'function') onCancel();
          },
        },
        cancelText,
      );

  const dialog = h(
    'div',
    {
      class: 'modal modal--' + size + (danger ? ' modal--danger' : ''),
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': titleId,
      'data-role': 'modal',
    },
    h(
      'div',
      { class: 'modal__head' },
      h('h2', { class: 'modal__title', id: titleId }, title),
      h('button', { type: 'button', class: 'modal__close', 'aria-label': '关闭', 'data-action': 'modal-close', onClick: () => close() }, '✕'),
    ),
    h('div', { class: 'modal__body', 'data-role': 'modal-body' }, content),
    errorNode,
    h('div', { class: 'modal__foot' }, cancelBtn, confirmBtn),
  );

  const overlay = h(
    'div',
    {
      class: 'modal-overlay',
      'data-role': 'modal-overlay',
      onClick: (event) => {
        if (closeOnOverlay && event.target === overlay) close();
      },
    },
    dialog,
  );

  container.appendChild(overlay);

  const api = {
    el: dialog,
    body: qs('[data-role="modal-body"]', dialog),
    close,
    setError(message) {
      errorNode.textContent = message || '';
      errorNode.classList.toggle('is-visible', Boolean(message));
    },
    setLoading(loading) {
      confirmBtn.classList.toggle('is-loading', Boolean(loading));
      confirmBtn.setAttribute('aria-busy', String(Boolean(loading)));
      confirmBtn.disabled = Boolean(loading) || confirmBtn.dataset.forceDisabled === 'true';
      for (const node of qsa('input, select, textarea, button', dialog)) {
        if (node === confirmBtn || node.dataset.action === 'modal-close') continue;
        node.disabled = Boolean(loading);
      }
    },
    setConfirmDisabled(disabled) {
      confirmBtn.dataset.forceDisabled = String(Boolean(disabled));
      confirmBtn.disabled = Boolean(disabled);
    },
    confirmBtn,
    cancelBtn,
  };

  const offKey = on(document, 'keydown', (event) => {
    if (!active) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === 'Tab') {
      const focusable = qsa(FOCUSABLE, dialog).filter((node) => node.offsetParent !== null || node === document.activeElement);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  });

  active = { api, offKey, onClose, previouslyFocused: lastFocused };
  const initial = qs('[autofocus]', dialog) || confirmBtn;
  if (initial) initial.focus();
  return api;

  function close() {
    if (!active) return;
    const { offKey: off, onClose: notifyClose, previouslyFocused } = active;
    active = null;
    off();
    const root = ensureRoot();
    if (root) clear(root);
    if (typeof notifyClose === 'function') notifyClose();
    if (previouslyFocused && typeof previouslyFocused.focus === 'function' && previouslyFocused.isConnected !== false) {
      previouslyFocused.focus();
    }
  }
}

/**
 * 二次确认：resolve(true) 表示用户确认
 *
 * 修复记录（2026-10-11）：原实现 `open({ ...options, onConfirm })` 会**覆盖**调用方传入的
 * `onConfirm`，导致"把业务写在 onConfirm 里"的调用方（个人中心退出登录 / 清空演示数据、
 * 购物车删除单行 / 删除选中）表现为**按钮能点但没有任何反应**——Promise 被 resolve 却无人接收，
 * 业务回调从未执行。现在先把调用方回调跑完再 resolve：
 *   · 调用方回调返回 `false` → 弹窗保持打开（与 modal.open 的约定一致）
 *   · 其余返回值 → 关闭弹窗并 resolve(true)
 * 这个改动向后兼容：没有传 onConfirm 的调用方（await 布尔的用法）行为完全不变。
 */
export function confirm(options = {}) {
  const handler = typeof options.onConfirm === 'function' ? options.onConfirm : null;
  return new Promise((resolve) => {
    let decided = false;
    open({
      ...options,
      onConfirm: async (api) => {
        if (handler) {
          const keep = await handler(api);
          if (keep === false) return false;
        }
        decided = true;
        resolve(true);
        return true;
      },
      onClose: () => {
        if (!decided) resolve(false);
        if (typeof options.onClose === 'function') options.onClose();
      },
    });
  });
}

export function close() {
  if (active && active.api) active.api.close();
}

export function isOpen() {
  return Boolean(active);
}

export const modal = { mount, open, close, confirm, isOpen };
export default modal;
