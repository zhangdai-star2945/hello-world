/**
 * 组件 · 订单状态标签（CR-02 / docs/08 §4.2 #11）
 * 契约：render(props) -> HTMLElement；mount(el, props) -> cleanup
 * 钩子：data-role="order-status"（沿用既有钩子）+ data-status + data-tone
 * 无障碍：颜色 + 中文标签同时存在（禁止只靠颜色），不可聚焦。
 */

import { ORDER_STATUS_LABEL, ORDER_STATUS_TONE } from '../core/constants.js';
import { h } from '../core/dom.js';

/** 状态 → 语义色（沿用 ORDER_STATUS_TONE，未知状态回落 muted） */
export function toneOf(status) {
  return ORDER_STATUS_TONE[status] || 'muted';
}

/** 状态 → 中文标签（label 优先，其次查表） */
export function labelOf(status, label) {
  if (label) return String(label);
  return ORDER_STATUS_LABEL[status] || String(status || '');
}

/**
 * @param {{ status?: string, label?: string, className?: string }} props
 */
export function render(props = {}) {
  const { status = '', label = '', className = '' } = props;
  const tone = toneOf(status);
  return h(
    'span',
    {
      class: ('tag tag--' + tone + ' order-status-tag ' + className).trim(),
      'data-role': 'order-status',
      dataset: { status: String(status), tone },
    },
    labelOf(status, label),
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

export default { render, toneOf, labelOf, mount };
