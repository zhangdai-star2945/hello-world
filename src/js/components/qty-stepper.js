/**
 * 组件 · 数量步进器（CR-02 / docs/08 §4.2 #3；RUL-20 裁定：类名 .qty-stepper）
 * 契约：render(props) -> HTMLElement；mount(el, props) -> cleanup
 * 类名 **绝不使用 .stepper**（pages.css:128 的引导页步骤条与之同名冲突，CR-02 PD-4 根因）。
 * 钩子：data-role="qty-stepper" + data-field；按钮 data-action="qty-minus" / "qty-plus"（沿用既有钩子）；
 *       输入框 data-control="{name}"（沿用既有钩子）。容器带 data-min / data-max 便于外部夹取。
 * 边界（§8.1 / A14）：到达上下限时按钮置 **原生 disabled**；输入非法值失焦回弹到 min。
 * 组件本身不弹 Toast：错误交给 onChange(value, { reason }) 的调用方决定文案。
 */

import { LIMITS, MESSAGES } from '../core/constants.js';
import { h, on } from '../core/dom.js';

/** 夹取到 [min, max]（整数）——纯函数，node 可断言 */
export function clamp(value, min = LIMITS.QTY_MIN, max = LIMITS.QTY_MAX) {
  const rawMin = Number(min);
  const rawMax = Number(max);
  const lo = Number.isFinite(rawMin) ? Math.trunc(rawMin) : LIMITS.QTY_MIN;
  const hi = Number.isFinite(rawMax) ? Math.trunc(rawMax) : LIMITS.QTY_MAX;
  const top = Math.max(lo, hi);
  const num = Number(value);
  if (!Number.isFinite(num)) return lo;
  return Math.min(top, Math.max(lo, Math.trunc(num)));
}

function boundsOf(el) {
  const root = el && el.closest ? el.closest('[data-role="qty-stepper"]') : null;
  if (!root) return null;
  return { root, min: Number(root.dataset.min), max: Number(root.dataset.max) };
}

function build(props) {
  const {
    value = 1,
    min = LIMITS.QTY_MIN,
    max = LIMITS.QTY_MAX,
    size = 'md',
    name = 'quantity',
    disabled = false,
    onChange = null,
    ariaLabel = MESSAGES.product.quantity,
  } = props;
  const lo = Math.max(0, Math.trunc(Number(min) || 0));
  const hi = Math.max(lo, Math.trunc(Number.isFinite(Number(max)) ? Number(max) : LIMITS.QTY_MAX));
  const offs = [];
  const off = (target, type, handler) => offs.push(on(target, type, handler));

  const input = h('input', {
    class: 'qty-stepper__value',
    type: 'text',
    inputmode: 'numeric',
    pattern: '[0-9]*',
    autocomplete: 'off',
    value: String(clamp(value, lo, hi)),
    'data-control': name,
    'aria-label': ariaLabel,
    disabled: disabled === true,
  });

  const paint = () => {
    const current = clamp(input.value, lo, hi);
    input.value = String(current);
    minus.disabled = disabled === true || current <= lo;
    plus.disabled = disabled === true || current >= hi;
    return current;
  };

  const emit = (next, reason) => {
    const current = clamp(next, lo, hi);
    input.value = String(current);
    paint();
    if (typeof onChange === 'function') onChange(current, { reason, min: lo, max: hi });
    return current;
  };

  const minus = h(
    'button',
    {
      type: 'button',
      class: 'qty-stepper__btn',
      'data-action': 'qty-minus',
      'aria-label': '减少数量',
      disabled: disabled === true || clamp(value, lo, hi) <= lo,
      onClick: () => emit(Number(input.value) - 1, 'step'),
    },
    '−',
  );

  const plus = h(
    'button',
    {
      type: 'button',
      class: 'qty-stepper__btn',
      'data-action': 'qty-plus',
      'aria-label': '增加数量',
      disabled: disabled === true || clamp(value, lo, hi) >= hi,
      onClick: () => {
        const next = clamp(Number(input.value) + 1, lo, hi);
        emit(next, next >= hi ? 'limit' : 'step');
      },
    },
    '+',
  );

  // 输入过程只允许数字（不阻断中文输入法的组合态，非法值统一在失焦时回弹）
  off(input, 'input', () => {
    input.value = String(input.value).replace(/[^\d]/g, '').slice(0, 3);
  });
  off(input, 'blur', () => {
    const raw = String(input.value).trim();
    if (!/^\d+$/.test(raw)) {
      emit(lo, 'blur-invalid');
      return;
    }
    const num = Number(raw);
    if (num < lo) {
      emit(lo, 'blur-invalid');
      return;
    }
    if (num > hi) {
      emit(hi, 'blur-over');
      return;
    }
    emit(num, 'blur');
  });

  const root = h(
    'div',
    {
      class: 'qty-stepper qty-stepper--' + size,
      'data-role': 'qty-stepper',
      dataset: { field: name, min: String(lo), max: String(hi) },
      'aria-disabled': disabled === true ? 'true' : null,
    },
    minus,
    input,
    plus,
  );

  return { el: root, off: () => offs.forEach((fn) => fn()) };
}

/** @param {{ value?:number, min?:number, max?:number, size?:'sm'|'md', name?:string, disabled?:boolean, onChange?:Function|null }} props */
export function render(props = {}) {
  return build(props).el;
}

/** 外部设值（会同步按钮禁用态，不触发 onChange） */
export function setValue(el, value) {
  const found = boundsOf(el);
  if (!found) return null;
  const input = found.root.querySelector('[data-control]');
  const minus = found.root.querySelector('[data-action="qty-minus"]');
  const plus = found.root.querySelector('[data-action="qty-plus"]');
  if (!input) return null;
  const current = clamp(value, found.min, found.max);
  input.value = String(current);
  const disabled = found.root.getAttribute('aria-disabled') === 'true';
  if (minus) minus.disabled = disabled || current <= found.min;
  if (plus) plus.disabled = disabled || current >= found.max;
  return current;
}

/** 读取当前值（越界值返回夹取后的结果） */
export function readValue(el) {
  const found = boundsOf(el);
  if (!found) return null;
  const input = found.root.querySelector('[data-control]');
  if (!input) return null;
  return clamp(input.value, found.min, found.max);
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

export default { render, setValue, readValue, clamp, mount };
