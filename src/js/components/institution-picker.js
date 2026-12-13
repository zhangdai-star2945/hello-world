/**
 * 定期购 · 「检测机构」可搜索下拉（B 端批次合格证明录入用）
 * ------------------------------------------------------------------
 * 数据源：src/js/data/institutions.js（47 家 / 6 分组，来自 docs/35-testing-institutions.md）
 *
 * 设计要点：
 *   · 输入框本身就是搜索框：打前几个字即过滤（对 name 与 short 都匹配，忽略大小写与空格）
 *   · 下拉最多 8 家；命中更多时提示「输入更多关键字缩小范围」
 *   · 「其他」常驻面板底部；**无匹配时排第一位**
 *   · 选「其他」→ 展开手动输入框（必填、≤40 字，与 core/domain.js MAX_ISSUER_LEN 一致）
 *   · 落库字段仍是 cert.issuer 的**纯字符串**（机构全称 / 手写名称），不改既有数据格式
 *   · 既有 issuer：是名单内机构 → 回显成「已选」并高亮；不是（老数据 / 手写名）→ 原样回显，保存时原样写回
 *
 * 本组件只提供纯函数 + DOM 小工具；事件一律由页面 on(page, ...) 委托后转发（见 products-admin.js）。
 * 约束：顶层不得访问 window / document（仅函数体内经 core/dom.js 取 document）。
 */

import { h, qs, clear } from '../core/dom.js';
import { INSTITUTION_GROUPS, INSTITUTIONS, INSTITUTION_NAMES, CUSTOM_INSTITUTION } from '../data/institutions.js';

/** 下拉一次最多展示的家数 */
export const MAX_VISIBLE = 8;
/** 手动输入框长度上限（与 core/domain.js PRODUCT_ADMIN_LIMITS.MAX_ISSUER_LEN 一致） */
export const CUSTOM_MAX_LEN = 40;

/** 机构全称 → 分组名（面板按 group 分组展示用） */
const GROUP_OF = new Map();
for (const entry of INSTITUTION_GROUPS) {
  for (const item of entry.items) GROUP_OF.set(item.name, entry.group);
}

const KNOWN = new Set(INSTITUTION_NAMES);
let UID = 0;

/** 归一化：去掉所有空白 + 小写（「CVC 威凯」→「cvc威凯」） */
function norm(value) {
  return String(value === null || value === undefined ? '' : value).replace(/\s+/g, '').toLowerCase();
}

/**
 * 关键字过滤：name 与 short 都参与匹配，忽略大小写与空格。
 * @returns {Array<{name,short,region,scope}>} 按名单原顺序（分组顺序即优先级）
 */
export function matchInstitutions(keyword) {
  const key = norm(keyword);
  if (!key) return INSTITUTIONS.slice();
  return INSTITUTIONS.filter((item) => norm(item.name).includes(key) || norm(item.short).includes(key));
}

/** 初值解析：名单内 → selected（回显 + 高亮）；其余（含老数据手写名）→ text（原样保留） */
function initialState(value) {
  const text = String(value === null || value === undefined ? '' : value).trim();
  if (!text) return { mode: 'idle', value: '', selected: '' };
  if (KNOWN.has(text)) return { mode: 'selected', value: text, selected: text };
  return { mode: 'text', value: text, selected: '' };
}

/* ------------------------------------------------------------------ *
 * 一、节点
 * ------------------------------------------------------------------ */

function optionNode(item, index) {
  const short = String(item.short || '').trim();
  return h(
    'button',
    {
      type: 'button',
      class: 'inst-picker__opt',
      role: 'option',
      'aria-selected': 'false',
      'data-action': 'inst-pick',
      'data-nav': '1',
      'data-inst-row': '1',
      'data-name': item.name,
      'data-index': String(index),
      title: item.name + (item.region ? ' · ' + item.region : ''),
    },
    h('span', { class: 'inst-picker__opt-name' }, item.name),
    short && short !== item.name ? h('span', { class: 'inst-picker__opt-short' }, short) : null,
  );
}

/** 「其他」行：无匹配时它就是第一条可选，故键盘零位移也能 Enter 选中 */
function customOptionNode() {
  return h(
    'button',
    {
      type: 'button',
      class: 'inst-picker__opt inst-picker__opt--custom',
      role: 'option',
      'aria-selected': 'false',
      'data-action': 'inst-pick-custom',
      'data-nav': '1',
      'data-custom-row': '1',
    },
    h('span', { class: 'inst-picker__opt-name' }, CUSTOM_INSTITUTION + '（手动填写机构全称）'),
  );
}

/**
 * 渲染一个检测机构选择器。
 * @param {{ value?: string, id?: string, label?: string }} options value = 既有 cert.issuer
 * @returns {HTMLElement} 外层 .field.inst-picker（可直接放进 .admin-cert__grid）
 */
export function render(options = {}) {
  const state = initialState(options.value);
  const uid = 'inst-' + ++UID;
  const label = options.label || '检测机构';
  const inputId = uid + '-input';

  const panel = h('div', {
    class: 'inst-picker__panel',
    'data-role': 'inst-panel',
    role: 'listbox',
    id: uid + '-list',
    'aria-label': label + '候选列表',
    hidden: true,
  });

  const customWrap = h(
    'div',
    { class: 'inst-picker__custom', 'data-role': 'inst-custom-wrap', hidden: true },
    h('input', {
      class: 'input',
      type: 'text',
      'data-field': 'cert-issuer-custom',
      maxlength: String(CUSTOM_MAX_LEN),
      placeholder: '请填写机构全称（必填，≤' + CUSTOM_MAX_LEN + ' 字）',
      'aria-label': '手动填写检测机构全称',
      required: true,
    }),
    h('p', { class: 'inst-picker__hint' }, '「' + CUSTOM_INSTITUTION + '」用于名单外的机构，请填写证书上的完整名称。'),
  );

  const clearBtn = h(
    'button',
    {
      type: 'button',
      class: 'inst-picker__clear',
      'data-action': 'inst-clear',
      'aria-label': '清除已选的检测机构，重新选择',
      // 已有值（含老数据的手写名）都能一键清除重选
      hidden: !state.value,
    },
    '×',
  );

  const root = h(
    'div',
    {
      class: 'field inst-picker',
      'data-role': 'institution-picker',
      'data-mode': state.mode,
      'data-selected': state.selected,
      'data-highlight': '-1',
      'data-uid': uid,
    },
    h('span', { class: 'field__label' }, label),
    h(
      'div',
      { class: 'inst-picker__box' },
      h('input', {
        class: 'input inst-picker__input',
        id: inputId,
        type: 'text',
        value: state.value,
        placeholder: '输入机构关键字，如「食品」「质检院」',
        autocomplete: 'off',
        role: 'combobox',
        'aria-autocomplete': 'list',
        'aria-expanded': 'false',
        'aria-controls': uid + '-list',
        'data-field': 'cert-issuer',
      }),
      clearBtn,
    ),
    panel,
    customWrap,
  );
  return root;
}

/* ------------------------------------------------------------------ *
 * 二、面板绘制
 * ------------------------------------------------------------------ */

function parts(root) {
  return {
    root,
    input: qs('[data-field="cert-issuer"]', root),
    panel: qs('[data-role="inst-panel"]', root),
    customWrap: qs('[data-role="inst-custom-wrap"]', root),
    customInput: qs('[data-field="cert-issuer-custom"]', root),
    clearBtn: qs('[data-action="inst-clear"]', root),
  };
}

function navRows(root) {
  const { panel } = parts(root);
  return panel ? Array.prototype.slice.call(panel.querySelectorAll('[data-nav]')) : [];
}

/** 高亮第 idx 条（-1 = 无高亮）；scroll=true 时把高亮行滚进面板可视区 */
function applyHighlight(root, idx, scroll) {
  const rows = navRows(root);
  const { input } = parts(root);
  root.dataset.highlight = String(idx);
  rows.forEach((row, at) => {
    const on = at === idx;
    row.classList.toggle('is-active', on);
    row.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  if (!input) return;
  const active = idx >= 0 ? rows[idx] : null;
  if (active) input.setAttribute('aria-activedescendant', active.id || '');
  else input.removeAttribute('aria-activedescendant');
  if (scroll && active && typeof active.scrollIntoView === 'function') {
    active.scrollIntoView({ block: 'nearest' });
  }
}

/** 重画面板：无匹配时「其他」排第一；有匹配时按分组展示（≤8 家）+ 底部「其他」 */
export function paintPanel(root) {
  const { panel, input } = parts(root);
  if (!panel || !input) return;
  const matched = matchInstitutions(input.value);
  const visible = matched.slice(0, MAX_VISIBLE);
  const uid = root.dataset.uid || 'inst';
  clear(panel);

  if (!visible.length) {
    const onlyCustom = customOptionNode();
    onlyCustom.id = uid + '-o0';
    panel.appendChild(onlyCustom);
    panel.appendChild(
      h('p', { class: 'inst-picker__empty', 'data-role': 'inst-empty' }, '名单里没有匹配的机构。可直接在输入框手写名称，或选「' + CUSTOM_INSTITUTION + '」手动填写。'),
    );
    applyHighlight(root, 0);
    return;
  }

  let currentGroup = '';
  visible.forEach((item, at) => {
    const group = GROUP_OF.get(item.name) || '其他机构';
    if (group !== currentGroup) {
      currentGroup = group;
      panel.appendChild(h('p', { class: 'inst-picker__group', 'aria-hidden': 'true' }, group));
    }
    const node = optionNode(item, at);
    node.id = uid + '-o' + at;
    panel.appendChild(node);
  });

  if (matched.length > MAX_VISIBLE) {
    panel.appendChild(h('p', { class: 'inst-picker__more', 'data-role': 'inst-more' }, '输入更多关键字缩小范围'));
  }

  const customRow = customOptionNode();
  customRow.id = uid + '-o' + visible.length;
  panel.appendChild(customRow);

  // 已选机构若在当前可见集合里 → 直接高亮到它（编辑既有批次时的「回显并高亮」）
  const selectedName = root.dataset.selected || '';
  const rows = navRows(root);
  const at = selectedName ? rows.findIndex((row) => row.dataset.name === selectedName) : -1;
  applyHighlight(root, at >= 0 ? at : 0);
}

export function openPanel(root) {
  const { panel, input } = parts(root);
  if (!panel || !input) return;
  panel.hidden = false;
  input.setAttribute('aria-expanded', 'true');
}

export function closePanel(root) {
  const { panel, input } = parts(root);
  if (!panel || !input) return;
  panel.hidden = true;
  input.setAttribute('aria-expanded', 'false');
  input.removeAttribute('aria-activedescendant');
  applyHighlight(root, -1);
}

/** 关闭 root 作用域内所有展开的面板（点击面板外部时调用） */
export function closeAll(root) {
  if (!root) return;
  const all = [].concat(
    Array.prototype.slice.call(root.querySelectorAll('[data-role="institution-picker"]')),
    root.matches && root.matches('[data-role="institution-picker"]') ? [root] : [],
  );
  for (const picker of all) {
    const { panel } = parts(picker);
    if (panel && !panel.hidden) closePanel(picker);
  }
}

export function isOpen(root) {
  const { panel } = parts(root);
  return Boolean(panel) && !panel.hidden;
}

/* ------------------------------------------------------------------ *
 * 三、选中 / 清除 / 读取
 * ------------------------------------------------------------------ */

function setClearVisible(root, visible) {
  const { clearBtn } = parts(root);
  if (clearBtn) clearBtn.hidden = !visible;
}

/** 选名单内机构：收起下拉，输入框显示全称（落库就是这个全称） */
export function selectInstitution(root, name) {
  const { input, customWrap, customInput } = parts(root);
  const picked = String(name || '');
  if (!input || !KNOWN.has(picked)) return;
  input.value = picked;
  input.readOnly = false;
  root.dataset.mode = 'selected';
  root.dataset.selected = picked;
  if (customInput) customInput.value = '';
  if (customWrap) customWrap.hidden = true;
  setClearVisible(root, true);
  closePanel(root);
}

/** 选「其他」：输入框固定显示「其他」，展开手动输入框并聚焦 */
export function selectCustom(root) {
  const { input, customWrap, customInput } = parts(root);
  if (!input) return;
  input.value = CUSTOM_INSTITUTION;
  input.readOnly = true;
  root.dataset.mode = 'custom';
  root.dataset.selected = '';
  if (customWrap) customWrap.hidden = false;
  if (customInput) {
    customInput.value = '';
    if (typeof customInput.focus === 'function') customInput.focus();
  }
  setClearVisible(root, true);
  closePanel(root);
}

/** 清除重选：回到空搜索态并重新展开下拉 */
export function clearPicker(root) {
  const { input, customWrap, customInput } = parts(root);
  if (!input) return;
  input.readOnly = false;
  input.value = '';
  root.dataset.mode = 'idle';
  root.dataset.selected = '';
  if (customInput) customInput.value = '';
  if (customWrap) customWrap.hidden = true;
  setClearVisible(root, false);
  if (typeof input.focus === 'function') input.focus();
  openPanel(root);
  paintPanel(root);
}

/**
 * 读出生效的 cert.issuer：custom 态取手动输入框，其余取输入框本身。
 * 老数据（名单外字符串）原样返回 → 不改既有数据格式。
 * @returns {string}
 */
export function readIssuer(node) {
  if (!node) return '';
  const root = node.matches && node.matches('[data-role="institution-picker"]')
    ? node
    : qs('[data-role="institution-picker"]', node);
  if (!root) {
    const plain = node.matches && node.matches('[data-field="cert-issuer"]')
      ? node
      : qs('[data-field="cert-issuer"]', node);
    return plain ? String(plain.value || '').trim() : '';
  }
  const { input, customInput } = parts(root);
  if (root.dataset.mode === 'custom') {
    return customInput ? String(customInput.value || '').trim() : '';
  }
  return input ? String(input.value || '').trim() : '';
}

/* ------------------------------------------------------------------ *
 * 四、键盘 / 输入转发
 * ------------------------------------------------------------------ */

/** 高亮上下移动（首尾环绕） */
export function moveHighlight(root, delta) {
  const rows = navRows(root);
  if (!rows.length) return;
  const current = Number(root.dataset.highlight);
  const base = Number.isFinite(current) && current >= 0 && current < rows.length ? current : 0;
  const next = ((base + delta) % rows.length + rows.length) % rows.length;
  applyHighlight(root, next, true);
}

/** 当前高亮行 */
export function activeNavRow(root) {
  const rows = navRows(root);
  const idx = Number(root.dataset.highlight);
  return Number.isFinite(idx) && idx >= 0 && idx < rows.length ? rows[idx] : null;
}

/** 提交一行（Enter / 点击共用）：custom 行 → 其他，其余 → 该机构全称 */
export function commitRow(root, row) {
  if (!row) return;
  if (row.dataset.customRow === '1') {
    selectCustom(root);
    return;
  }
  selectInstitution(root, row.dataset.name || '');
}

/**
 * 键盘处理（由页面在 page 上委托 keydown 后调用）。
 * @returns {boolean} 是否已消费该按键
 */
export function handleKeydown(root, event) {
  if (!root || !event) return false;
  const open = isOpen(root);
  const key = event.key;
  if (key === 'ArrowDown') {
    event.preventDefault();
    if (!open) {
      openPanel(root);
      paintPanel(root);
    } else {
      moveHighlight(root, 1);
    }
    return true;
  }
  if (key === 'ArrowUp') {
    event.preventDefault();
    if (!open) {
      openPanel(root);
      paintPanel(root);
    } else {
      moveHighlight(root, -1);
    }
    return true;
  }
  if (key === 'Enter') {
    if (!open) return false;
    const row = activeNavRow(root);
    if (!row) return false;
    event.preventDefault();
    commitRow(root, row);
    return true;
  }
  if (key === 'Escape') {
    if (!open) return false;
    event.preventDefault();
    closePanel(root);
    return true;
  }
  if (key === 'Tab') {
    if (open) closePanel(root);
    return false;
  }
  return false;
}

/** 输入处理：回到「搜索态」并重画 */
export function handleInput(root) {
  if (!root) return;
  if (root.dataset.mode !== 'text') {
    root.dataset.mode = 'text';
    root.dataset.selected = '';
    setClearVisible(root, true);
  }
  openPanel(root);
  paintPanel(root);
}

export default {
  MAX_VISIBLE,
  CUSTOM_MAX_LEN,
  matchInstitutions,
  render,
  paintPanel,
  openPanel,
  closePanel,
  closeAll,
  isOpen,
  selectInstitution,
  selectCustom,
  clearPicker,
  readIssuer,
  moveHighlight,
  activeNavRow,
  commitRow,
  handleKeydown,
  handleInput,
};
