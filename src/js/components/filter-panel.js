/**
 * 组件 · 筛选面板（CR-02 / docs/08 §4.2 #4）
 * 契约：render(props) -> HTMLElement；mount(el, props) -> cleanup
 * 一份 DOM 两种形态：桌面 data-mode="inline"（侧栏静态块，即时生效）/ 移动 data-mode="sheet"（底部抽屉，草稿 + 确认）。
 * 形态由 JS 写 data-mode（CSS 无法判断），可见性由 CSS 媒体查询控制；窗口跨过 1024px 时用 bindDesktopClose 自动关闭。
 *
 * 两级结构（国标筛选 · 方案 A：复用本组件，不另建 facet-panel）：
 *   Level 1  大类 chip —— data-action="filter-category" + data-category-id（点击交给页面导航）
 *   Level 2  **仅当已选大类时渲染**（data-role="facet-groups"，未选时 DOM 里没有任何 [data-facet-group]）：
 *            分组顺序与「更多筛选」归属由 core/facet-standards.js 的 composeFacetPanel 决定：
 *            国标 → 参数（产地 / 质量等级 …）→ 品牌 → 价格 → 服务；
 *            企业身份（factory / business）国标 pinned 置顶展开，个人身份国标 collapsed 进「更多筛选」。
 *            每个 facet 的值超过 FACET_LIMITS.maxValuesPerFacet(12) → 折叠成「更多（n）」。
 *
 * 钩子：data-role="filter-panel" / data-state="open|closed"；品牌 data-action="filter-brand" + data-brand；
 *       价格 data-action="filter-price" + data-price；自定义 data-field="priceMin|priceMax"；
 *       服务 data-action="filter-tag" + data-filter-tag；命中数 data-role="facet-count" + data-facet；
 *       国标 data-action="filter-standard" + data-standard；参数 data-action="filter-param" + data-param-key/value（容器 data-param-group）；
 *       大类 data-action="filter-category"；「更多筛选」data-action="toggle-facet-more"；单 facet 值更多 data-action="toggle-facet-values"；
 *       底部 data-action="filter-reset" / data-action="filter-apply"；遮罩 data-role="filter-scrim"。
 */

import {
  FILTER_TAGS,
  MESSAGES,
  PRICE_RANGES,
  computeFacets,
  emptyFilterValue,
  normalizeFilterValue,
} from '../core/constants.js';
import { FACET_LIMITS, composeFacetPanel } from '../core/facet-standards.js';
import { h, on, clear, focusFirst } from '../core/dom.js';

let instanceSeq = 0;
let lockedOverflow = null;

/** 国标基础号（去掉 -YYYY）：`GB 2762-2022` → `GB 2762`（与 matchesStandardSelection 同口径） */
function standardBase(value) {
  return String(value === undefined || value === null ? '' : value).trim().replace(/-\d{4}$/, '');
}

/**
 * 国标二级界面 · 一级「标准族」分组（2026-12-24 用户要求：不要一次平铺全部国标号）
 * 纯按标准号前缀派生（稳定、可解释、新增商品自动归组；空组不显示）：
 *   GB 强制标准 / GB/T 推荐标准 / GB/Z 指导标准 / 行业标准（SB/T · QB/T · NY/T · JB/T · HJ）/ 其他标准
 */
export const STANDARD_FAMILIES = [
  { id: 'gb', label: 'GB 强制标准', hint: '强制性国家标准', pattern: /^GB / },
  { id: 'gb-t', label: 'GB/T 推荐标准', hint: '推荐性国家标准', pattern: /^GB\/T / },
  { id: 'gb-z', label: 'GB/Z 指导标准', hint: '国家标准化指导性技术文件', pattern: /^GB\/Z / },
  { id: 'industry', label: '行业标准', hint: 'SB/T · QB/T · NY/T · JB/T · HJ', pattern: /^(SB\/T|QB\/T|NY\/T|JB\/T|HJ) / },
  { id: 'other', label: '其他标准', hint: '其他标准号', pattern: /.*/ },
];

/** 单个国标号 → 标准族 id（大写归一后按前缀匹配；无法识别归 other） */
export function standardFamilyOf(value) {
  const text = String(value === undefined || value === null ? '' : value).trim().toUpperCase();
  for (const family of STANDARD_FAMILIES) {
    if (family.id !== 'other' && family.pattern.test(text)) return family.id;
  }
  return 'other';
}

/**
 * 国标 facet 值 → 一级分组（空组剔除；组内保持后端给出的顺序）
 * @param {Array<string|{value:string,label?:string,count?:number,disabled?:boolean}>} values
 * @returns {Array<{id:string,label:string,hint:string,values:Array<object>}>}
 */
export function groupStandards(values) {
  const buckets = new Map(STANDARD_FAMILIES.map((family) => [family.id, []]));
  for (const item of Array.isArray(values) ? values : []) {
    const raw = typeof item === 'string' ? item : item && (item.value || item.label);
    if (!raw) continue;
    const entry = typeof item === 'string' ? { value: String(raw), label: String(raw) } : { ...item };
    buckets.get(standardFamilyOf(entry.value || raw)).push(entry);
  }
  return STANDARD_FAMILIES.filter((family) => buckets.get(family.id).length > 0).map((family) => ({
    id: family.id,
    label: family.label,
    hint: family.hint,
    values: buckets.get(family.id),
  }));
}

/**
 * 分面命中数 → { 'brand:声阔': {count,disabled}, 'price:10000-20000': …, 'tag:deal': …, 'std:GB 2762': …, 'param:origin:广西南宁': … }
 * （纯函数；updateCounts 与 optionRow 共用这一份口径）
 */
export function flattenFacets(facets) {
  const out = {};
  const source = facets && typeof facets === 'object' ? facets : {};
  const push = (key, item) => {
    if (!item) return;
    out[key] = { count: Math.max(0, Math.trunc(Number(item.count) || 0)), disabled: item.disabled === true };
  };
  (Array.isArray(source.brands) ? source.brands : []).forEach((item) => push('brand:' + item.value, item));
  (Array.isArray(source.prices) ? source.prices : []).forEach((item) => push('price:' + item.key, item));
  (Array.isArray(source.tags) ? source.tags : []).forEach((item) => push('tag:' + item.key, item));
  const standards = source.standards && Array.isArray(source.standards.values) ? source.standards.values : [];
  standards.forEach((item) => push('std:' + item.value, item));
  (Array.isArray(source.params) ? source.params : []).forEach((group) => {
    if (!group || !group.key) return;
    (Array.isArray(group.values) ? group.values : []).forEach((option) => {
      if (!option) return;
      push('param:' + group.key + ':' + option.value, option);
    });
  });
  return out;
}

/**
 * 两级面板编排（纯函数，可被 node 断言）：
 *   · level1 大类由页面数据直接渲染，本函数只决定 level2；
 *   · 未选大类 → level2Visible=false（调用方不渲染任何分组）；
 *   · 动态 facet（国标 / 参数）顺序与折叠位次来自 composeFacetPanel，静态 facet（品牌 / 价格 / 服务）排在其后，
 *     再按 FACET_LIMITS.maxFacetsPerCategory 一次性切分为 primary / more。
 *
 * @param {object} facets computeFacets 的返回
 * @param {{ identity?:'consumer'|'business', categoryId?:string, limits?:object, alwaysLevel2?:boolean, standardsFirst?:boolean }} options
 *   alwaysLevel2 → 首页「全部商品」也要展示二级 facet（不要求先选大类）；
 *   standardsFirst → 首页筛选抽屉把国标置顶展开（不改变真实身份 identity 回传）。
 * @returns {{ level2Visible:boolean, identity:string, primary:Array<object>, more:Array<object>, limits:object }}
 */
export function composeFacetSections(facets, options = {}) {
  const limits = { ...FACET_LIMITS, ...(options.limits || {}) };
  const identity = options.identity === 'business' ? 'business' : 'consumer';
  const categorySelected = Boolean(options.categoryId);
  const source = facets && typeof facets === 'object' ? facets : {};
  const standards = source.standards && Array.isArray(source.standards.values) ? source.standards.values : [];
  // 「品牌」已有独立 facet（product.brand 口径更全、计数含无参数商品），参数里的 brand 分组不重复出现
  const paramGroups = (Array.isArray(source.params) ? source.params : []).filter((group) => group && group.key && group.key !== 'brand');
  const total = Math.max(1, Math.trunc(Number(source.total) || 0));
  const composed = composeFacetPanel({
    standardsFacet: standards,
    paramStats: paramGroups.map((group) => ({
      key: group.key,
      label: group.label || group.key,
      covered: total,
      total,
      distinct: (group.values || []).length,
      coverage: 1,
      values: group.values || [],
    })),
    identity: options.standardsFirst === true ? 'business' : identity,
    categorySelected,
    limits,
  });

  const sections = composed.facets.concat(composed.more).map((item) => {
    if (item.kind === 'standards') {
      return {
        kind: 'standards',
        id: 'standard',
        label: item.label || MESSAGES.filter.standard,
        values: standards,
        pinned: item.pinned === true,
        collapsed: item.collapsed === true,
      };
    }
    const key = String(item.key || '').replace(/^param:/, '');
    const group = paramGroups.find((entry) => entry.key === key) || null;
    return {
      kind: 'param',
      id: 'param:' + key,
      paramKey: key,
      label: item.label || key,
      // 用 facet 的**全量**值（composeFacetPanel 会截断到 12），值级折叠交给组件内的「更多（n）」
      values: (group && Array.isArray(group.values) ? group.values : []).slice(),
      pinned: false,
      collapsed: false,
    };
  });

  // 静态维度沿用现有渲染逻辑（品牌 / 价格 / 服务），排在动态 facet 之后
  for (const kind of ['brand', 'price', 'service']) sections.push({ kind, id: kind, label: '', values: [], pinned: false, collapsed: false });

  const primary = [];
  const more = [];
  for (const section of sections) {
    if (section.collapsed) {
      more.push(section);
    } else if (primary.length < limits.maxFacetsPerCategory) {
      primary.push(section);
    } else {
      more.push(section);
    }
  }
  return { level2Visible: categorySelected || options.alwaysLevel2 === true, identity, primary, more, limits };
}

/** 命中数文案（0 也照实显示，选中项不做禁用） */
export function countText(entry) {
  if (!entry) return '';
  return String(entry.count);
}

function lockScroll() {
  if (typeof document === 'undefined' || !document.body) return;
  if (lockedOverflow !== null) return;
  lockedOverflow = document.body.style.overflow || '';
  document.body.style.overflow = 'hidden';
}

function unlockScroll() {
  if (typeof document === 'undefined' || !document.body) return;
  if (lockedOverflow === null) return;
  document.body.style.overflow = lockedOverflow;
  lockedOverflow = null;
}

function scrimOf(el, options) {
  if (options && options.scrim) return options.scrim;
  if (el && el.parentNode && el.parentNode.querySelector) {
    const sibling = el.parentNode.querySelector('[data-role="filter-scrim"]');
    if (sibling) return sibling;
  }
  if (typeof document === 'undefined') return null;
  return document.querySelector('[data-role="filter-scrim"]');
}

function build(props) {
  const {
    facets = null,
    value = {},
    mode = 'inline',
    resultCount = 0,
    onApply = null,
    onChange = null,
    onReset = null,
    onClose = null,
    onCategory = null,
    categories = [],
    categoryId = '',
    identity = 'consumer',
    hidden = false,
    applyHidden = null,
    titleId = '',
    showAllFacets = false,
    standardsFirst = false,
  } = props;
  const current = normalizeFilterValue(value);
  const source = facets && typeof facets === 'object' ? facets : {};
  const flat = flattenFacets(source);
  const isSheet = mode === 'sheet';
  const currentCategory = String(categoryId || '');
  const selectedStandards = Array.isArray(current.standards) ? current.standards.slice() : [];
  // 国标草稿（当前面板的权威状态；二级界面只渲染当前标准族，未展开组的已选项据此保留）
  let chosenStandards = selectedStandards.slice();
  instanceSeq += 1;
  const seq = instanceSeq;
  const radioName = 'filter-price-' + seq;
  const headingId = titleId || 'filter-panel-title-' + seq;
  const offs = [];

  const readStandards = () => chosenStandards.slice();

  const readParams = () => {
    const out = {};
    for (const [key, values] of Object.entries(current.params || {})) out[key] = values.slice();
    for (const group of Array.from(root.querySelectorAll('[data-param-group]'))) {
      const key = group.getAttribute('data-param-group');
      const checked = Array.from(group.querySelectorAll('[data-action="filter-param"]'))
        .filter((input) => input.checked)
        .map((input) => input.getAttribute('data-param-value'));
      if (checked.length) out[key] = checked;
      else delete out[key];
    }
    return out;
  };

  const readValue = () => {
    const brands = Array.from(root.querySelectorAll('[data-action="filter-brand"]'))
      .filter((input) => input.checked)
      .map((input) => input.getAttribute('data-brand'));
    const priceInput = root.querySelector('[data-action="filter-price"]:checked');
    const priceKey = priceInput ? priceInput.getAttribute('data-price') : '';
    const minInput = root.querySelector('[data-field="priceMin"]');
    const maxInput = root.querySelector('[data-field="priceMax"]');
    const minRaw = minInput ? String(minInput.value).trim() : '';
    const maxRaw = maxInput ? String(maxInput.value).trim() : '';
    const tags = Array.from(root.querySelectorAll('[data-action="filter-tag"]'))
      .filter((input) => input.checked)
      .map((input) => input.getAttribute('data-filter-tag'));
    return normalizeFilterValue({
      brands,
      price: priceKey === 'all' ? '' : priceKey,
      min: /^\d+$/.test(minRaw) ? Number(minRaw) : null,
      max: /^\d+$/.test(maxRaw) ? Number(maxRaw) : null,
      tags,
      params: readParams(),
      standards: readStandards(),
    });
  };

  const emit = (kind) => {
    const next = readValue();
    const meta = { source: kind, mode: isSheet ? 'sheet' : 'inline' };
    if (typeof onChange === 'function') onChange(next, meta);
    if (kind === 'apply' || (!isSheet && typeof onApply === 'function')) {
      if (typeof onApply === 'function') onApply(next, meta);
    }
  };

  const optionRow = (inputAttrs, labelText, facetKey) => {
    const entry = flat[facetKey];
    const disabled = entry ? entry.disabled === true && !inputAttrs.checked : false;
    return h(
      'label',
      { class: 'checkbox filter-panel__option', dataset: { facet: facetKey } },
      h('input', { ...inputAttrs, class: 'checkbox__input', disabled }),
      h('span', { class: 'checkbox__box', 'aria-hidden': 'true' }, '✓'),
      h('span', null, labelText),
      h(
        'span',
        { class: 'filter-panel__count', 'data-role': 'facet-count', dataset: { facet: facetKey } },
        countText(entry),
      ),
    );
  };

  /** 值级折叠：一个 facet 的值超过 maxValuesPerFacet 时，多余的进「更多（n）」 */
  const capValues = (rows) => {
    const limit = Math.max(1, Math.trunc(Number(FACET_LIMITS.maxValuesPerFacet) || 12));
    if (!Array.isArray(rows) || rows.length <= limit) return rows;
    const moreLabel = MESSAGES.filter.moreValue.replace('{n}', String(rows.length - limit));
    return h(
      'div',
      { class: 'filter-panel__values', 'data-role': 'facet-values-wrap' },
      h('div', { class: 'filter-panel__values-list' }, rows.slice(0, limit)),
      h('div', { class: 'filter-panel__values-list', 'data-role': 'facet-values-more', hidden: true }, rows.slice(limit)),
      h(
        'button',
        {
          type: 'button',
          class: 'filter-panel__toggle',
          'data-action': 'toggle-facet-values',
          'data-more-label': moreLabel,
          'aria-expanded': 'false',
        },
        moreLabel,
      ),
    );
  };

  const facetGroup = (id, legendText, children) =>
    h(
      'fieldset',
      { class: 'filter-panel__group', 'data-facet-group': id },
      h('legend', { class: 'filter-panel__legend' }, legendText),
      children,
    );

  /* ------------------------------ Level 1 · 大类 ------------------------------ */

  const categoryItems = [{ id: '', name: MESSAGES.filter.all, emoji: '🧺' }].concat(
    (Array.isArray(categories) ? categories : []).filter((item) => item && item.id),
  );
  const categoryChips = categoryItems.map((item) => {
    const active = String(item.id || '') === currentCategory;
    return h(
      'button',
      {
        type: 'button',
        class: 'chip' + (active ? ' is-active' : ''),
        dataset: { categoryId: item.id || '' },
        'data-action': 'filter-category',
        'aria-pressed': active ? 'true' : 'false',
        onClick: () => {
          if (typeof onCategory === 'function') onCategory(item.id || '');
        },
      },
      (item.emoji ? item.emoji + ' ' : '') + (item.name || item.id),
    );
  });

  /* ------------------------------ Level 2 · 细分 facet ------------------------------ */

  const brandNodes = (Array.isArray(source.brands) ? source.brands : []).map((item) =>
    optionRow(
      { type: 'checkbox', 'data-action': 'filter-brand', 'data-brand': item.value, checked: current.brands.indexOf(item.value) >= 0 },
      item.label || item.value,
      'brand:' + item.value,
    ),
  );

  const priceNodes = [
    h(
      'label',
      { class: 'filter-panel__option', dataset: { facet: 'price:all' } },
      h('input', {
        type: 'radio',
        name: radioName,
        'data-action': 'filter-price',
        'data-price': 'all',
        checked: !current.price && current.minCents === null && current.maxCents === null,
      }),
      h('span', null, MESSAGES.filter.all),
      h('span', { class: 'filter-panel__count', 'data-role': 'facet-count', dataset: { facet: 'price:all' } }, String(Math.max(0, Math.trunc(Number(source.total) || 0)))),
    ),
  ];
  PRICE_RANGES.forEach((range) => {
    const entry = flat['price:' + range.key];
    const checked = current.price === range.key;
    priceNodes.push(
      h(
        'label',
        { class: 'filter-panel__option', dataset: { facet: 'price:' + range.key } },
        h('input', {
          type: 'radio',
          name: radioName,
          'data-action': 'filter-price',
          'data-price': range.key,
          checked,
          disabled: entry ? entry.disabled === true && !checked : false,
        }),
        h('span', null, range.label),
        h('span', { class: 'filter-panel__count', 'data-role': 'facet-count', dataset: { facet: 'price:' + range.key } }, countText(entry)),
      ),
    );
  });

  const customInputs = h(
    'div',
    { class: 'filter-panel__inputs' },
    h(
      'label',
      { class: 'field__control' },
      h('span', { class: 'sr-only' }, MESSAGES.filter.priceMin),
      h('input', {
        class: 'input',
        type: 'text',
        inputmode: 'numeric',
        placeholder: MESSAGES.filter.priceMinPlaceholder,
        'data-field': 'priceMin',
        value: current.minCents === null ? '' : String(Math.round(current.minCents / 100)),
      }),
    ),
    h('span', { 'aria-hidden': 'true' }, '—'),
    h(
      'label',
      { class: 'field__control' },
      h('span', { class: 'sr-only' }, MESSAGES.filter.priceMax),
      h('input', {
        class: 'input',
        type: 'text',
        inputmode: 'numeric',
        placeholder: MESSAGES.filter.priceMaxPlaceholder,
        'data-field': 'priceMax',
        value: current.maxCents === null ? '' : String(Math.round(current.maxCents / 100)),
      }),
    ),
  );

  const tagNodes = FILTER_TAGS.map((tag) =>
    optionRow(
      { type: 'checkbox', 'data-action': 'filter-tag', 'data-filter-tag': tag.key, checked: current.tags.indexOf(tag.key) >= 0 },
      tag.label,
      'tag:' + tag.key,
    ),
  );

  const staticGroups = {
    brand: facetGroup('brand', MESSAGES.filter.brand, capValues(brandNodes)),
    price: facetGroup(
      'price',
      MESSAGES.filter.price,
      [h('div', { class: 'filter-panel__range' }, priceNodes), customInputs],
    ),
    service: facetGroup('service', MESSAGES.filter.service, capValues(tagNodes)),
  };

  const sections = composeFacetSections(source, {
    identity,
    categoryId: currentCategory,
    alwaysLevel2: showAllFacets === true,
    standardsFirst: standardsFirst === true,
  });

  /* -------------------- 国标二级界面（一级标准族 → 二级具体标准号） -------------------- */
  let stdRoot = null;
  let stdValues = [];
  let activeStdFamily = '';
  let stdGroupsBox = null;
  let stdFamilyBox = null;
  let stdSelectedBox = null;

  const stdLabelOf = (standardValue) => {
    const found = stdValues.find((item) => item.value === standardValue);
    return found && found.label ? found.label : standardValue;
  };

  const normalizeChosen = (values) => {
    const out = [];
    for (const item of selectedStandards) {
      const match = values.find((option) => option.value === item || standardBase(option.value) === standardBase(item));
      const value = match ? match.value : item;
      if (value && out.indexOf(value) < 0) out.push(value);
    }
    return out;
  };

  const stdSelCountIn = (group) =>
    chosenStandards.filter((value) => group.values.some((item) => item.value === value || standardBase(item.value) === standardBase(value))).length;

  const setStdDomChecked = (value, checked) => {
    if (!stdRoot) return;
    for (const input of Array.from(stdRoot.querySelectorAll('input[data-action="filter-standard"]'))) {
      if (input.getAttribute('data-standard') !== value) continue;
      input.checked = checked;
      const label = input.closest('.std-option');
      if (label) label.classList.toggle('is-selected', checked);
    }
  };

  const paintStdSelected = () => {
    if (!stdSelectedBox) return;
    clear(stdSelectedBox);
    const n = chosenStandards.length;
    stdSelectedBox.appendChild(
      h('span', { class: 'std-filter__count', 'data-role': 'std-selected-count', 'aria-live': 'polite' }, '已选 ' + n),
    );
    stdSelectedBox.appendChild(
      h(
        'button',
        {
          type: 'button',
          class: 'std-filter__all' + (n === 0 ? ' is-active' : ''),
          'data-action': 'std-clear',
          'aria-pressed': n === 0 ? 'true' : 'false',
          title: '不限国标（清除已选国标）',
          onClick: () => clearStd(),
        },
        '全部',
      ),
    );
    for (const value of chosenStandards) {
      const label = stdLabelOf(value);
      stdSelectedBox.appendChild(
        h(
          'button',
          {
            type: 'button',
            class: 'std-selected__chip',
            'data-action': 'std-remove',
            'data-standard': value,
            'aria-label': '移除国标 ' + label,
            title: '移除 ' + value,
            onClick: (event) => {
              event.preventDefault();
              removeStd(value);
            },
          },
          h('span', { class: 'std-selected__name' }, label),
          h('span', { class: 'std-selected__x', 'aria-hidden': 'true' }, '×'),
        ),
      );
    }
  };

  const paintStdGroups = () => {
    if (!stdGroupsBox) return;
    clear(stdGroupsBox);
    for (const group of groupStandards(stdValues)) {
      const selected = stdSelCountIn(group);
      stdGroupsBox.appendChild(
        h(
          'button',
          {
            type: 'button',
            class: 'std-group' + (selected ? ' has-selected' : ''),
            'data-action': 'std-open',
            'data-std-family': group.id,
            'aria-haspopup': 'true',
            'aria-expanded': 'false',
            title: group.hint,
            onClick: () => openStdFamily(group.id),
          },
          h('span', { class: 'std-group__name' }, group.label),
          h('span', { class: 'std-group__meta', 'data-role': 'std-group-meta', 'data-count': String(group.values.length) }, group.values.length + ' 项' + (selected ? ' · 已选 ' + selected : '')),
          h('span', { class: 'std-group__chev', 'aria-hidden': 'true' }, '›'),
        ),
      );
    }
  };

  const updateStdFamilyMeta = () => {
    if (!stdFamilyBox || stdFamilyBox.hidden) return;
    const meta = stdFamilyBox.querySelector('[data-role="std-family-meta"]');
    const group = groupStandards(stdValues).find((entry) => entry.id === activeStdFamily);
    if (!meta || !group) return;
    meta.textContent = '本组已选 ' + stdSelCountIn(group) + ' / ' + group.values.length + ' 项';
  };

  const paintStdFamily = () => {
    if (!stdFamilyBox) return;
    clear(stdFamilyBox);
    const group = groupStandards(stdValues).find((entry) => entry.id === activeStdFamily) || null;
    if (!group) {
      activeStdFamily = '';
      stdFamilyBox.hidden = true;
      if (stdGroupsBox) stdGroupsBox.hidden = false;
      if (stdRoot) stdRoot.setAttribute('data-level', 'root');
      return;
    }
    stdFamilyBox.hidden = false;
    if (stdGroupsBox) stdGroupsBox.hidden = true;
    stdFamilyBox.appendChild(
      h(
        'div',
        { class: 'std-filter__family-head' },
        h('button', { type: 'button', class: 'std-filter__back', 'data-action': 'std-back', onClick: () => backStdFamilies() }, '‹ 返回一级'),
        h('span', { class: 'std-filter__family-title', 'data-role': 'std-family-title' }, group.label),
        h('span', { class: 'std-filter__family-meta', 'data-role': 'std-family-meta' }, ''),
      ),
    );
    const chips = group.values.map((item) => {
      const checked = chosenStandards.indexOf(item.value) >= 0;
      const entry = flat['std:' + item.value];
      const disabled = entry ? entry.disabled === true && !checked : false;
      return h(
        'label',
        {
          class: 'std-option' + (checked ? ' is-selected' : ''),
          dataset: { facet: 'std:' + item.value, standard: item.value },
          title: Array.isArray(item.versions) && item.versions.length > 1 ? item.versions.join(' / ') : null,
        },
        h('input', {
          type: 'checkbox',
          class: 'std-option__input sr-only',
          'data-action': 'filter-standard',
          'data-standard': item.value,
          checked: checked ? true : null,
          disabled: disabled ? true : null,
        }),
        h('span', { class: 'std-option__check', 'aria-hidden': 'true' }, '✓'),
        h('span', { class: 'std-option__name' }, item.label || item.value),
        h('span', { class: 'std-option__count', 'data-role': 'facet-count', dataset: { facet: 'std:' + item.value } }, countText(entry)),
      );
    });
    stdFamilyBox.appendChild(h('div', { class: 'std-filter__chips', 'data-role': 'std-chips' }, chips));
    updateStdFamilyMeta();
  };

  const openStdFamily = (id) => {
    activeStdFamily = id;
    if (stdRoot) stdRoot.setAttribute('data-level', 'family');
    paintStdGroups();
    paintStdFamily();
    const first = stdFamilyBox ? stdFamilyBox.querySelector('input[data-action="filter-standard"]') : null;
    if (first && typeof first.focus === 'function') {
      try {
        first.focus({ preventScroll: true });
      } catch (error) {
        try {
          first.focus();
        } catch (inner) {
          /* 无焦点环境（node 断言）忽略 */
        }
      }
    }
  };

  const backStdFamilies = () => {
    const previous = activeStdFamily;
    activeStdFamily = '';
    paintStdFamily();
    paintStdGroups();
    if (stdRoot) stdRoot.setAttribute('data-level', 'root');
    const button = stdGroupsBox
      ? Array.from(stdGroupsBox.querySelectorAll('[data-action="std-open"]')).find((node) => node.getAttribute('data-std-family') === previous)
      : null;
    if (button && typeof button.focus === 'function') {
      try {
        button.focus();
      } catch (error) {
        /* 忽略 */
      }
    }
  };

  const removeStd = (value) => {
    if (chosenStandards.indexOf(value) < 0) return;
    chosenStandards = chosenStandards.filter((item) => item !== value);
    setStdDomChecked(value, false);
    paintStdSelected();
    paintStdGroups();
    updateStdFamilyMeta();
    emit('standard');
  };

  const clearStd = () => {
    if (!chosenStandards.length) return;
    chosenStandards = [];
    if (stdRoot) {
      for (const input of Array.from(stdRoot.querySelectorAll('input[data-action="filter-standard"]'))) {
        input.checked = false;
        const label = input.closest('.std-option');
        if (label) label.classList.toggle('is-selected', false);
      }
    }
    paintStdSelected();
    paintStdGroups();
    updateStdFamilyMeta();
    emit('standard');
  };

  const buildStdWidget = () => {
    stdGroupsBox = h('div', { class: 'std-filter__groups', 'data-role': 'std-groups' });
    stdFamilyBox = h('div', { class: 'std-filter__family', 'data-role': 'std-family', hidden: true });
    stdSelectedBox = h('div', { class: 'std-filter__selected', 'data-role': 'std-selected' });
    stdRoot = h(
      'div',
      { class: 'std-filter', 'data-role': 'standard-filter', 'data-level': 'root' },
      stdSelectedBox,
      stdGroupsBox,
      stdFamilyBox,
    );
    paintStdSelected();
    paintStdGroups();
    // 二级 chips 勾选：先更新草稿与选中条（root 级 change 委托随后 emit('standard')，只触发一次）
    offs.push(
      on(stdRoot, 'change', (event) => {
        const input = event.target && event.target.closest ? event.target.closest('input[data-action="filter-standard"]') : null;
        if (!input) return;
        const value = input.getAttribute('data-standard');
        const checked = input.checked === true;
        if (checked) {
          if (chosenStandards.indexOf(value) < 0) chosenStandards.push(value);
        } else {
          chosenStandards = chosenStandards.filter((item) => item !== value);
        }
        const label = input.closest('.std-option');
        if (label) label.classList.toggle('is-selected', checked);
        paintStdSelected();
        paintStdGroups();
        updateStdFamilyMeta();
      }),
    );
    return stdRoot;
  };

  const sectionNode = (section) => {
    if (section.kind === 'standards') {
      stdValues = (Array.isArray(section.values) ? section.values : []).slice();
      if (!stdValues.length) return null;
      chosenStandards = normalizeChosen(stdValues);
      return facetGroup('standard', MESSAGES.filter.standard, buildStdWidget());
    }
    if (section.kind === 'param') {
      const rows = (Array.isArray(section.values) ? section.values : []).map((option) => {
        const chosen = (current.params && current.params[section.paramKey]) || [];
        return optionRow(
          {
            type: 'checkbox',
            'data-action': 'filter-param',
            'data-param-key': section.paramKey,
            'data-param-value': option.value,
            checked: chosen.indexOf(option.value) >= 0,
          },
          option.label || option.value,
          'param:' + section.paramKey + ':' + option.value,
        );
      });
      if (!rows.length) return null;
      return h(
        'fieldset',
        { class: 'filter-panel__group', 'data-facet-group': section.id, 'data-param-group': section.paramKey },
        h('legend', { class: 'filter-panel__legend' }, section.label),
        capValues(rows),
      );
    }
    return staticGroups[section.kind] || null;
  };

  const primaryGroups = sections.primary.map(sectionNode).filter(Boolean);
  const moreGroups = sections.more.map(sectionNode).filter(Boolean);
  // 未选大类 → Level 2 **一个分组都不渲染**（不是只把容器藏起来：DOM 里也不留 [data-facet-group]）
  const level2 = h(
    'div',
    { class: 'filter-panel__level', 'data-role': 'facet-groups', hidden: !sections.level2Visible },
    sections.level2Visible ? primaryGroups : [],
  );

  const moreLabel = MESSAGES.filter.moreCount.replace('{n}', String(moreGroups.length));
  const moreBox = h(
    'div',
    { class: 'filter-panel__more', 'data-role': 'facet-more', hidden: !sections.level2Visible || moreGroups.length === 0 },
    h(
      'button',
      {
        type: 'button',
        class: 'filter-panel__toggle filter-panel__toggle--more',
        'data-action': 'toggle-facet-more',
        'data-more-label': moreLabel,
        'aria-expanded': 'false',
      },
      moreLabel,
    ),
    h('div', { class: 'filter-panel__more-body', 'data-role': 'facet-more-body', hidden: true }, sections.level2Visible ? moreGroups : []),
  );

  const applyButton = h(
    'button',
    {
      type: 'button',
      class: 'btn btn--md btn--primary',
      'data-action': 'filter-apply',
      hidden: applyHidden === null ? !isSheet : applyHidden === true,
      onClick: () => emit('apply'),
    },
    MESSAGES.filter.apply.replace('{n}', Math.max(0, Math.trunc(Number(resultCount) || 0))),
  );

  const root = h(
    'section',
    {
      class: 'filter-panel',
      'data-role': 'filter-panel',
      dataset: { mode: isSheet ? 'sheet' : 'inline', identity: sections.identity, level: sections.level2Visible ? '2' : '1' },
      hidden: hidden === true,
      'aria-labelledby': headingId,
    },
    h(
      'div',
      { class: 'filter-panel__head' },
      h('h2', { class: 'filter-panel__title', id: headingId }, MESSAGES.filter.title),
      h(
        'button',
        {
          type: 'button',
          class: 'filter-panel__close',
          'data-action': 'close-filter',
          'aria-label': MESSAGES.filter.close,
          hidden: !isSheet,
          onClick: () => {
            closeSheet(root);
            if (typeof onClose === 'function') onClose();
          },
        },
        '×',
      ),
    ),
    h(
      'fieldset',
      { class: 'filter-panel__group', 'data-role': 'facet-categories-group' },
      h('legend', { class: 'filter-panel__legend' }, MESSAGES.filter.categoryLevel),
      h('div', { class: 'filter-panel__cats', 'data-role': 'facet-categories' }, categoryChips),
      h('p', { class: 'filter-panel__hint', 'data-role': 'facet-hint', hidden: sections.level2Visible }, MESSAGES.filter.categoryHint),
    ),
    level2,
    moreBox,
    h(
      'div',
      { class: 'filter-panel__foot' },
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn--md btn--secondary',
          'data-action': 'filter-reset',
          onClick: () => {
            resetPanel(root);
            if (typeof onReset === 'function') onReset(readValue(), { mode: isSheet ? 'sheet' : 'inline' });
            emit('reset');
          },
        },
        MESSAGES.filter.reset,
      ),
      applyButton,
    ),
  );

  // 面板内任何改动都上报（草稿态）；桌面端同时视为「即时生效」
  const onPanelChange = (event) => {
    const target = event.target;
    if (!target || !target.getAttribute) return;
    const action = target.getAttribute('data-action');
    if (action === 'filter-brand') emit('brand');
    else if (action === 'filter-price') emit('price');
    else if (action === 'filter-tag') emit('tag');
    else if (action === 'filter-standard') emit('standard');
    else if (action === 'filter-param') emit('param');
  };
  offs.push(on(root, 'change', onPanelChange));
  offs.push(
    on(root, 'input', (event) => {
      const target = event.target;
      if (target && target.getAttribute && (target.getAttribute('data-field') === 'priceMin' || target.getAttribute('data-field') === 'priceMax')) {
        emit('custom');
      }
    }),
  );
  // 「更多筛选」/ 单 facet 值级「更多」的展开收起（纯视图开关，不改变筛选值）
  offs.push(
    on(root, 'click', (event) => {
      const target = event.target;
      if (!target || !target.closest) return;
      const moreToggle = target.closest('[data-action="toggle-facet-more"]');
      if (moreToggle) {
        const body = root.querySelector('[data-role="facet-more-body"]');
        const open = !(body && body.hidden === false);
        if (body) body.hidden = !open;
        moreToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        moreToggle.textContent = open ? MESSAGES.filter.collapse : moreToggle.getAttribute('data-more-label') || moreLabel;
        return;
      }
      const valueToggle = target.closest('[data-action="toggle-facet-values"]');
      if (valueToggle) {
        const wrap = valueToggle.closest('[data-role="facet-values-wrap"]');
        const extra = wrap ? wrap.querySelector('[data-role="facet-values-more"]') : null;
        const open = !(extra && extra.hidden === false);
        if (extra) extra.hidden = !open;
        valueToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        valueToggle.textContent = open ? MESSAGES.filter.collapse : valueToggle.getAttribute('data-more-label') || '';
      }
    }),
  );

  return { el: root, off: () => offs.forEach((fn) => fn()) };
}

/** @param {object} props 见文件头注释与 docs/09 组件契约表 */
export function render(props = {}) {
  return build(props).el;
}

/** 读取面板内当前草稿（单位：内部统一为分；min / max 输入按「元」换算） */
export function readValue(el) {
  if (!el) return emptyFilterValue();
  const brands = Array.from(el.querySelectorAll('[data-action="filter-brand"]'))
    .filter((input) => input.checked)
    .map((input) => input.getAttribute('data-brand'));
  const priceInput = el.querySelector('[data-action="filter-price"]:checked');
  const priceKey = priceInput ? priceInput.getAttribute('data-price') : '';
  const minInput = el.querySelector('[data-field="priceMin"]');
  const maxInput = el.querySelector('[data-field="priceMax"]');
  const minRaw = minInput ? String(minInput.value).trim() : '';
  const maxRaw = maxInput ? String(maxInput.value).trim() : '';
  const tags = Array.from(el.querySelectorAll('[data-action="filter-tag"]'))
    .filter((input) => input.checked)
    .map((input) => input.getAttribute('data-filter-tag'));
  const params = {};
  Array.from(el.querySelectorAll('[data-param-group]')).forEach((group) => {
    const key = group.getAttribute('data-param-group');
    const checked = Array.from(group.querySelectorAll('[data-action="filter-param"]'))
      .filter((input) => input.checked)
      .map((input) => input.getAttribute('data-param-value'));
    if (checked.length) params[key] = checked;
  });
  // 国标二级：已选 chip 覆盖未展开的标准族；当前展开族的已选状态以渲染出的 checkbox 为准
  const standardInputs = Array.from(el.querySelectorAll('[data-action="filter-standard"]'));
  const renderedStandards = standardInputs.map((input) => input.getAttribute('data-standard'));
  const checkedStandards = standardInputs.filter((input) => input.checked).map((input) => input.getAttribute('data-standard'));
  const chipStandards = Array.from(el.querySelectorAll('[data-role="std-selected"] [data-action="std-remove"]'))
    .map((node) => node.getAttribute('data-standard'))
    .filter((value) => value && renderedStandards.indexOf(value) < 0);
  const standards = [];
  for (const value of chipStandards.concat(checkedStandards)) {
    if (value && standards.indexOf(value) < 0) standards.push(value);
  }
  return normalizeFilterValue({
    brands,
    price: priceKey === 'all' ? '' : priceKey,
    min: /^\d+$/.test(minRaw) ? Number(minRaw) : null,
    max: /^\d+$/.test(maxRaw) ? Number(maxRaw) : null,
    tags,
    params,
    standards,
  });
}

/** 确认草稿（返回草稿值；页面据此写 URL 并刷新网格） */
export function applyDraft(el) {
  const next = readValue(el);
  if (el) el.dataset.state = 'applied';
  return next;
}

/** 重置面板内的所有控件（不触发事件） */
export function resetPanel(el) {
  if (!el) return;
  el.querySelectorAll('[data-action="filter-brand"], [data-action="filter-tag"], [data-action="filter-standard"], [data-action="filter-param"]').forEach((input) => {
    input.checked = false;
  });
  const all = el.querySelector('[data-action="filter-price"][data-price="all"]');
  if (all) all.checked = true;
  el.querySelectorAll('[data-field="priceMin"], [data-field="priceMax"]').forEach((input) => {
    input.value = '';
  });
  // 国标二级界面：清空已选 chips / 选中态 / 分组已选徽标（与上方 uncheck 同步）
  const stdBox = el.querySelector('[data-role="std-selected"]');
  if (stdBox) {
    stdBox.querySelectorAll('[data-action="std-remove"]').forEach((node) => {
      if (node.parentNode) node.parentNode.removeChild(node);
    });
    const count = stdBox.querySelector('[data-role="std-selected-count"]');
    if (count) count.textContent = '已选 0';
    const allChip = stdBox.querySelector('[data-action="std-clear"]');
    if (allChip) {
      allChip.classList.add('is-active');
      allChip.setAttribute('aria-pressed', 'true');
    }
  }
  el.querySelectorAll('.std-option.is-selected').forEach((node) => node.classList.remove('is-selected'));
  el.querySelectorAll('[data-action="std-open"]').forEach((button) => {
    button.classList.remove('has-selected');
    const meta = button.querySelector('[data-role="std-group-meta"]');
    if (meta) {
      const total = meta.getAttribute('data-count');
      if (total) meta.textContent = total + ' 项';
    }
  });
  const familyMeta = el.querySelector('[data-role="std-family-meta"]');
  if (familyMeta && familyMeta.textContent) familyMeta.textContent = familyMeta.textContent.replace(/本组已选 \d+/, '本组已选 0');
}

/** 按最新分面刷新命中数与禁用态 */
export function updateCounts(el, facets) {
  if (!el) return;
  const flat = flattenFacets(facets);
  el.querySelectorAll('[data-role="facet-count"]').forEach((node) => {
    const key = node.getAttribute('data-facet');
    const entry = flat[key];
    if (!entry) {
      if (key === 'price:all') node.textContent = String(Math.max(0, Math.trunc(Number(facets && facets.total) || 0)));
      return;
    }
    node.textContent = countText(entry);
    const holder = node.closest('label') || node.closest('[data-facet]');
    const input = holder ? holder.querySelector('input') : null;
    if (input) {
      const disabled = entry.disabled === true && input.checked !== true;
      input.disabled = disabled;
      if (disabled) input.setAttribute('aria-disabled', 'true');
      else input.removeAttribute('aria-disabled');
    }
  });
}

/** 打开抽屉（仅移动端调用；桌面端面板恒为 inline） */
export function openSheet(el, options = {}) {
  if (!el) return;
  el.dataset.mode = 'sheet';
  el.dataset.state = 'open';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  const scrim = scrimOf(el, options);
  if (scrim) scrim.dataset.state = 'open';
  lockScroll();
  focusFirst(el);
}

/** 关闭抽屉并恢复 body 滚动；未传 scrim 时按页面内 [data-role="filter-scrim"] 查找 */
export function closeSheet(el, options = {}) {
  if (!el) return;
  el.removeAttribute('data-state');
  el.removeAttribute('role');
  el.removeAttribute('aria-modal');
  const scrim = scrimOf(el, options);
  if (scrim) scrim.removeAttribute('data-state');
  unlockScroll();
  const trigger = options.trigger || (typeof document !== 'undefined' ? document.querySelector('[data-action="open-filter"]') : null);
  if (trigger && typeof trigger.focus === 'function') trigger.focus();
}

export function isOpen(el) {
  return Boolean(el && el.dataset && el.dataset.state === 'open');
}

/** 窗口跨过 1024px 时自动关闭抽屉（§6.2 允许 JS 使用 matchMedia 的唯一场景） */
export function bindDesktopClose(el, options = {}) {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const query = window.matchMedia('(min-width: 1024px)');
  const handler = (event) => {
    if (event.matches) closeSheet(el, options);
  };
  if (typeof query.addEventListener === 'function') {
    query.addEventListener('change', handler);
    return () => query.removeEventListener('change', handler);
  }
  query.addListener(handler);
  return () => query.removeListener(handler);
}

/** 遮罩节点（与面板同级；桌面端由 CSS 隐藏） */
export function renderScrim(props = {}) {
  const { onClick = null, hidden = false } = props;
  return h('button', {
    type: 'button',
    class: 'filter-scrim',
    'data-role': 'filter-scrim',
    'aria-hidden': 'true',
    tabindex: '-1',
    hidden: hidden === true,
    onClick: (event) => {
      event.preventDefault();
      if (typeof onClick === 'function') onClick(event);
    },
  });
}

export { computeFacets };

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

export default { render, renderScrim, readValue, applyDraft, resetPanel, updateCounts, openSheet, closeSheet, isOpen, bindDesktopClose, flattenFacets, composeFacetSections, computeFacets, mount };
