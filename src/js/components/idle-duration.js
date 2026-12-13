/**
 * 组件 · 闲置「使用时长」选择器
 * ------------------------------------------------------------------
 * 10 个档位 chip（复用 core/depreciation.js 的 USED_DURATION_CHIPS，顺序即页面顺序），
 * **一次点击完成选择**；最后一个是「自定义」，展开「数字 + 天/周/月/年」并由 usedDaysOf 换算天数。
 *
 * 对外只暴露状态与动作，事件仍由页面根统一委托（data-action="pick-duration"）。
 */

import { MESSAGES } from '../core/constants.js';
import { h, qs } from '../core/dom.js';
import { USED_DURATION_CHIPS, USED_DURATION_UNITS, usedDaysOf } from '../core/depreciation.js';
import { durationOfChip } from '../core/idle-listing.js';

const T = MESSAGES.idle;

/** 时长区块骨架 */
export function renderDurationField() {
  return h(
    'div',
    { class: 'idle-duration', 'data-role': 'duration-field' },
    h('p', { class: 'field__label' }, T.duration + ' · ' + T.durationRequired),
    h(
      'div',
      { class: 'chips idle-chips', 'data-role': 'duration-chips', role: 'group', 'aria-label': T.duration },
      USED_DURATION_CHIPS.map((chip) =>
        h(
          'button',
          {
            type: 'button',
            class: 'chip',
            'data-action': 'pick-duration',
            'data-key': chip.key,
            'aria-pressed': 'false',
          },
          chip.label,
        ),
      ),
    ),
    h(
      'div',
      { class: 'idle-custom', 'data-role': 'duration-custom', hidden: true },
      h(
        'label',
        { class: 'field idle-custom__amount' },
        h('span', { class: 'field__label' }, T.durationAmount),
        h('input', {
          class: 'input',
          type: 'number',
          min: '1',
          step: '1',
          inputmode: 'numeric',
          'data-field': 'used-amount',
          placeholder: '例如 18',
        }),
      ),
      h(
        'label',
        { class: 'field idle-custom__unit' },
        h('span', { class: 'field__label' }, T.durationUnit),
        h(
          'select',
          { class: 'input', 'data-field': 'used-unit' },
          USED_DURATION_UNITS.map((unit) => h('option', { value: unit.key }, unit.label)),
        ),
      ),
    ),
  );
}

/**
 * 创建时长选择器
 * @param {HTMLElement} root 页面根
 * @param {{ onChange?: (value:{usedDays:number|null, usedLabel:string, key:string}) => void }} [options]
 */
export function createDurationPicker(root, options = {}) {
  const onChange = typeof options.onChange === 'function' ? options.onChange : () => {};
  const state = { key: '', usedDays: null, usedLabel: '' };

  const pick = (role) => qs('[data-role="' + role + '"]', root);
  const field = (name) => qs('[data-field="' + name + '"]', root);
  const valueOf = (name) => {
    const node = field(name);
    return node ? String(node.value === undefined || node.value === null ? '' : node.value).trim() : '';
  };

  /** 自定义档：数字 + 单位 → 天数（非法返回 null，不报错） */
  const readCustom = () => {
    const result = usedDaysOf({ amount: Number(valueOf('used-amount')), unit: valueOf('used-unit') || 'day' });
    return result.ok ? { usedDays: result.usedDays, usedLabel: result.usedLabel } : null;
  };

  const value = () => ({ key: state.key, usedDays: state.usedDays, usedLabel: state.usedLabel });

  const paint = () => {
    const host = pick('duration-chips');
    if (host) {
      for (const chip of host.querySelectorAll('[data-action="pick-duration"]')) {
        const active = chip.dataset.key === state.key;
        chip.classList.toggle('is-active', active);
        chip.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
    }
    const custom = pick('duration-custom');
    if (custom) custom.hidden = state.key !== 'custom';
  };

  const emit = () => {
    onChange(value());
    return value();
  };

  /** 点一个 chip：非自定义档位一次点击即完成；自定义档展开后等用户填数字 */
  const pickKey = (key) => {
    state.key = String(key || '');
    if (state.key === 'custom') {
      const custom = readCustom();
      state.usedDays = custom ? custom.usedDays : null;
      state.usedLabel = custom ? custom.usedLabel : '';
      paint();
      const amount = field('used-amount');
      if (amount && typeof amount.focus === 'function') amount.focus();
    } else {
      const picked = durationOfChip(state.key);
      state.usedDays = picked ? picked.usedDays : null;
      state.usedLabel = picked ? picked.usedLabel : '';
      paint();
    }
    return emit();
  };

  /** 自定义数字 / 单位变化时重算（非自定义档位不受影响） */
  const refreshCustom = () => {
    if (state.key !== 'custom') return value();
    const custom = readCustom();
    state.usedDays = custom ? custom.usedDays : null;
    state.usedLabel = custom ? custom.usedLabel : '';
    return emit();
  };

  return { paint, pickKey, refreshCustom, readCustom, value };
}

export default { renderDurationField, createDurationPicker };
