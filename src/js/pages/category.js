/**
 * 页面 · 分类与商品列表 page-category（#/category、#/category/:id）
 * 文件：src/js/pages/category.js（CR-02 · G1）
 *
 * 区块：① h1 + 面包屑 + 搜索框 ② 桌面分类树 / 移动双层分类 Tab ③ 工具条（结果统计 + 筛选入口 + 排序条）
 *       ④ 已选条件条 ⑤ 筛选面板（桌面侧栏 / 移动抽屉，同一份 DOM）⑥ 商品网格 ⑦ 分页 / 加载更多
 *       ⑧ 空态 ⑨ 骨架屏
 * 钩子：data-role="category-tree|category-nav|subcategory-nav|filter-panel|filter-scrim|active-filters|
 *       result-count|product-grid|pagination|load-more|empty-state|breadcrumb"；
 *       data-action="pick-category|toggle-tree|open-filter|close-filter|filter-*|remove-filter|clear-filters|sort|page|load-more"
 *
 * 状态唯一真源是 URL query：brands / price / min / max / tags / sort / sub / page。
 * 撤销/改写 URL 一律走 constants 的 filterValueToQuery / filterValueFromQuery（二者互逆，已断言）；
 * 筛选与排序改动不整页重渲染（用 replaceState + 局部刷新），保证筛选面板输入焦点不被抢走。
 */

import {
  CATALOG_PAGE_SIZE,
  MESSAGES,
  SORT_OPTIONS,
  computeFacets,
  emptyFilterValue,
  filterValueFromQuery,
  filterValueToQuery,
  isEmptyFilterValue,
  removeFilterItem,
  resolvePaging,
  normalizeCatalogSort,
} from '../core/constants.js';
import { h, qs, on, clear } from '../core/dom.js';
import api from '../api/mock-api.js';
import { render as renderCard } from '../components/product-card.js';
import { renderSearch, bindSearch } from '../components/field.js';
import activeFilters from '../components/active-filters.js';
import breadcrumb from '../components/breadcrumb.js';
import emptyState from '../components/empty-state.js';
import filterPanel from '../components/filter-panel.js';
import pagination from '../components/pagination.js';
import skeleton from '../components/skeleton.js';
import sortBar from '../components/sort-bar.js';
import toast from '../components/toast.js';

/** 促销标签不是品类维度：二级分类派生时剔除（CR-02 §5.3「派生，不新增分类」） */
const PROMO_TAG = '周末特惠';
const FILTER_QUERY_KEYS = ['brands', 'price', 'min', 'max', 'tags'];

const desktopQuery = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(min-width: 1024px)')
    : null;
const isDesktop = () => {
  const query = desktopQuery();
  return query ? query.matches : true;
};

/** 二级分类派生：该一级分类下商品标签去重、剔除促销标签、按 Unicode 升序（与 brands 同口径） */
function subsOf(products) {
  const names = [];
  for (const product of Array.isArray(products) ? products : []) {
    for (const tag of Array.isArray(product.tags) ? product.tags : []) {
      if (!tag || tag === PROMO_TAG) continue;
      if (names.indexOf(tag) < 0) names.push(tag);
    }
  }
  return names.sort();
}

const subMatch = (product, name) => (Array.isArray(product.tags) ? product.tags : []).indexOf(name) >= 0;

export function render(params = {}) {
  const query = params.query || {};
  // 2026-12-24：排序展示项合并价格单按钮，但 URL 仍兼容旧值 price-asc / price-desc（normalizeCatalogSort）
  const sort = normalizeCatalogSort(query.sort);

  return h(
    'div',
    { class: 'page__content category-page', dataset: { sort } },
    // C 端「我要卖」入口：商品列表页顶部（登录后可直接发布闲置；未登录由路由守卫带回登录页）
    h(
      'div',
      { class: 'category-head' },
      h('h1', { class: 'page__title' }, MESSAGES.category.title),
      h(
        'a',
        { class: 'btn btn--sm btn--secondary category-head__sell', href: '#/publish-idle', 'data-role': 'publish-idle-entry' },
        '我要卖',
      ),
    ),
    h('div', { class: 'category-crumbs', 'data-role': 'breadcrumb-host' }),
    renderSearch({
      id: 'category-search-input',
      role: 'category-search',
      className: 'category-search',
      value: '',
      label: '搜索商品',
    }),
    h('nav', { class: 'chips chips--scroll category-nav', 'data-role': 'category-nav', 'aria-label': MESSAGES.catalog.treeLabel }),
    h('nav', {
      class: 'chips chips--scroll category-subnav',
      'data-role': 'subcategory-nav',
      'aria-label': MESSAGES.category.subcategoryTitle,
      hidden: true,
    }),
    h(
      'div',
      { class: 'catalog-layout' },
      h(
        'aside',
        { class: 'catalog-side' },
        h('nav', { class: 'category-tree', 'data-role': 'category-tree', 'aria-label': MESSAGES.catalog.treeLabel }),
        h('div', { class: 'filter-host', 'data-role': 'filter-host' }),
      ),
      h(
        'div',
        { class: 'catalog-main' },
        h(
          'div',
          { class: 'category-toolbar' },
          h(
            'p',
            { class: 'category-count', 'data-role': 'result-count', 'aria-live': 'polite', tabindex: '-1' },
            MESSAGES.catalog.loading,
          ),
          h(
            'button',
            {
              type: 'button',
              class: 'btn btn--md btn--secondary filter-open',
              'data-action': 'open-filter',
              'aria-expanded': 'false',
            },
            MESSAGES.filter.open,
            h('span', { class: 'filter-open__badge', 'data-role': 'filter-count', hidden: true }, '0'),
          ),
          h('div', { class: 'category-sortbar', 'data-role': 'sortbar-host' }),
        ),
        h('div', { class: 'active-filters-host', 'data-role': 'active-filters-host' }),
        // CR-05：参数筛选面（来自 params[].filterable，可多选、状态进 URL）
        h('div', { class: 'param-facets', 'data-role': 'param-facets', hidden: true }),
        h('div', { class: 'product-grid', 'data-role': 'product-grid' }, skeleton.grid(6)),
        h('div', { class: 'catalog-pager', 'data-role': 'pagination-host', hidden: true }),
        h('div', { class: 'catalog-more', 'data-role': 'load-more-host', hidden: true }),
        h('div', { class: 'catalog-empty', 'data-role': 'empty-host', hidden: true }),
      ),
    ),
    filterPanel.renderScrim({}),
  );
}

export function mount(el, params = {}, ctx = {}) {
  const navigate = ctx.navigate || (() => {});
  const store = ctx.store;
  const offs = [];
  let disposed = false;

  const query = params.query || {};
  let categoryId = (params.params && params.params.id) || '';
  let sort = normalizeCatalogSort(query.sort);
  let value = filterValueFromQuery(query);
  let sub = String(query.sub || '');
  let page = Math.max(1, Math.trunc(Number(query.page) || 1));

  const rootEl = qs('.category-page', el) || el;
  const gridEl = qs('[data-role="product-grid"]', el);
  const countEl = qs('[data-role="result-count"]', el);
  const treeEl = qs('[data-role="category-tree"]', el);
  const navEl = qs('[data-role="category-nav"]', el);
  const subNavEl = qs('[data-role="subcategory-nav"]', el);
  const crumbEl = qs('[data-role="breadcrumb-host"]', el);
  const chipsEl = qs('[data-role="active-filters-host"]', el);
  const sortHost = qs('[data-role="sortbar-host"]', el);
  const pagerHost = qs('[data-role="pagination-host"]', el);
  const moreHost = qs('[data-role="load-more-host"]', el);
  const emptyHost = qs('[data-role="empty-host"]', el);
  const panelHost = qs('[data-role="filter-host"]', el);
  const openBtn = qs('[data-action="open-filter"]', el);
  const badgeEl = qs('[data-role="filter-count"]', el);
  const scrim = qs('[data-role="filter-scrim"]', el);

  // 「我要卖」只对 C 端（买家 / 游客）可见：生产经理视角不出现（B 端走「商品管理」）
  const sellEntry = qs('[data-role="publish-idle-entry"]', el);
  const sessionUser = store && typeof store.getState === 'function' ? store.getState().user : null;
  if (sellEntry && sessionUser && sessionUser.role === 'factory') sellEntry.hidden = true;

  const expanded = new Set(categoryId ? [categoryId] : []);
  const productCache = new Map();
  let categories = [];
  let facets = null;
  let fullList = [];
  let resultList = [];
  let paging = resolvePaging(0, 1, CATALOG_PAGE_SIZE);
  let panelEl = null;
  let offDesktopClose = null;
  let applyTimer = null;
  let invalidNotified = false;

  /**
   * 两筛面板的身份口径（与 docs 用户原话一致）：企业用户国标置顶展开、个人用户折叠进「更多筛选」。
   * 网页端用户对象上只有 `role`（13800138000 → shopper，13700137000 → factory），没有 accountType / side。
   */
  const identityOf = () => {
    const user = store && typeof store.getState === 'function' ? store.getState().user : null;
    const isEnterprise = Boolean(user && (user.role === 'factory' || user.role === 'business'));
    return isEnterprise ? 'business' : 'consumer';
  };

  /* ------------------------------ URL 同步 ------------------------------ */

  const buildHash = (next = {}) => {
    const nextValue = next.value !== undefined ? next.value : value;
    const nextSort = next.sort !== undefined ? next.sort : sort;
    const nextSub = next.sub !== undefined ? next.sub : sub;
    const nextCategory = next.categoryId !== undefined ? next.categoryId : categoryId;
    const nextPage = next.page !== undefined ? next.page : page;
    const filterQuery = filterValueToQuery(nextValue);
    const search = new URLSearchParams();
    // CR-05：filterQuery 现在会带 pf_<key>，按实际键拷贝（白名单只在读取侧做校验）
    // 国标 `std` 是数组 → 用 append 写成**重复参数**（std=A&std=B），与 router.parseHash 的聚合口径配对
    for (const [key, queryValue] of Object.entries(filterQuery)) {
      if (!queryValue) continue;
      if (Array.isArray(queryValue)) {
        for (const item of queryValue) {
          if (item) search.append(key, String(item));
        }
        continue;
      }
      search.set(key, String(queryValue));
    }
    if (nextSort && nextSort !== 'default') search.set('sort', nextSort);
    if (nextSub) search.set('sub', nextSub);
    if (nextPage > 1) search.set('page', String(nextPage));
    const text = search.toString();
    return (nextCategory ? '#/category/' + nextCategory : '#/category') + (text ? '?' + text : '');
  };

  /** 只改地址栏，不触发 hashchange（避免整页重渲染、抢走面板焦点） */
  const replaceUrl = (hash) => {
    if (typeof window === 'undefined' || !window.history || !window.history.replaceState) return;
    window.history.replaceState(null, '', window.location.pathname + window.location.search + hash);
  };

  /* ------------------------------ 渲染片段 ------------------------------ */

  const paintCrumbs = () => {
    if (!crumbEl) return;
    clear(crumbEl);
    const items = [breadcrumb.renderHome(), { label: MESSAGES.category.title, href: '#/category', type: 'category' }];
    const current = categories.find((item) => item.id === categoryId);
    if (current) {
      items.push({ label: current.name, href: sub ? '#/category/' + current.id : '', type: 'sub' });
      if (sub) items.push({ label: sub, type: 'product' });
    }
    crumbEl.appendChild(breadcrumb.render({ items, scrollable: true }));
  };

  const treeNodeButton = (attrs, label) => h('button', { type: 'button', class: 'tree-node', ...attrs }, label);

  const paintTree = () => {
    if (!treeEl) return;
    clear(treeEl);
    treeEl.appendChild(
      treeNodeButton(
        {
          class: 'tree-node tree-node--all' + (categoryId ? '' : ' is-active'),
          'data-action': 'pick-category',
          'data-category-id': '',
          'data-level': '1',
          'aria-current': categoryId ? null : 'true',
        },
        '🧺 ' + MESSAGES.catalog.treeAll,
      ),
    );
    for (const category of categories) {
      const isOpen = expanded.has(category.id);
      const active = category.id === categoryId;
      const row = h(
        'div',
        { class: 'tree-row' },
        treeNodeButton(
          {
            class: 'tree-node' + (active ? ' is-active' : ''),
            'data-action': 'pick-category',
            'data-category-id': category.id,
            'data-level': '1',
            'aria-current': active ? 'true' : null,
          },
          (category.emoji ? category.emoji + ' ' : '') + category.name,
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'tree-toggle',
            'data-action': 'toggle-tree',
            'data-category-id': category.id,
            'aria-expanded': isOpen ? 'true' : 'false',
            'aria-label': MESSAGES.catalog.treeToggle.replace('{name}', category.name),
            onClick: () => toggleTree(category.id),
          },
          isOpen ? '▾' : '▸',
        ),
      );
      const subs = isOpen ? subsOf(productCache.get(category.id)) : [];
      const node = h(
        'div',
        { class: 'tree-item', dataset: { level: '1', categoryId: category.id } },
        row,
        subs.length
          ? h(
              'ul',
              { class: 'tree-subs' },
              subs.map((name) =>
                h(
                  'li',
                  null,
                  h(
                    'button',
                    {
                      type: 'button',
                      class: 'tree-sub' + (name === sub && active ? ' is-active' : ''),
                      'data-action': 'pick-category',
                      'data-category-id': name,
                      'data-level': '2',
                      'data-parent-id': category.id,
                      'data-sub': name,
                      'aria-current': name === sub && active ? 'true' : null,
                    },
                    name,
                  ),
                ),
              ),
            )
          : null,
      );
      treeEl.appendChild(node);
    }
  };

  const paintNav = () => {
    if (!navEl) return;
    clear(navEl);
    const items = [{ id: '', name: MESSAGES.catalog.treeAll, emoji: '🧺' }].concat(categories);
    for (const item of items) {
      const active = (item.id || '') === categoryId;
      navEl.appendChild(
        h(
          'button',
          {
            type: 'button',
            class: 'chip' + (active ? ' is-active' : ''),
            dataset: { categoryId: item.id, role: 'category-chip' },
            'aria-current': active ? 'true' : null,
            onClick: () => pickCategory(item.id),
          },
          (item.emoji ? item.emoji + ' ' : '') + item.name,
        ),
      );
    }
  };

  const paintSubNav = () => {
    if (!subNavEl) return;
    // 「全部商品」不是一级分类，没有二级维度，此时不渲染第二层 Tab
    const subs = categoryId ? subsOf(productCache.get(categoryId)) : [];
    clear(subNavEl);
    subNavEl.hidden = subs.length === 0;
    for (const name of subs) {
      const active = name === sub;
      subNavEl.appendChild(
        h(
          'button',
          {
            type: 'button',
            class: 'chip' + (active ? ' is-active' : ''),
            dataset: { sub: name },
            'aria-current': active ? 'true' : null,
            onClick: () => pickSub(categoryId, active ? '' : name),
          },
          name,
        ),
      );
    }
  };

  const paintChips = () => {
    if (!chipsEl) return;
    activeFilters.mount(chipsEl, {
      items: activeFilters.toItems(value),
      onRemove: (key) => {
        value = removeFilterItem(value, key);
        page = 1;
        replaceUrl(buildHash({}));
        load({ panel: 'rebuild' }).then(() => {
          const nextChip = qs('[data-action="remove-filter"]', chipsEl);
          if (nextChip) nextChip.focus();
          else if (openBtn && openBtn.offsetParent) openBtn.focus();
        });
      },
      onClear: () => {
        value = emptyFilterValue();
        page = 1;
        replaceUrl(buildHash({}));
        load({ panel: 'rebuild' });
      },
    });
  };

  /** CR-05：参数筛选面（可多选；与品牌/价格等维度「与」） */
  const paintParamFacets = () => {
    const host = qs('[data-role="param-facets"]', el);
    if (!host) return;
    clear(host);
    const groups = facets && Array.isArray(facets.params) ? facets.params : [];
    if (!groups.length) {
      host.hidden = true;
      return;
    }
    host.hidden = false;
    host.appendChild(h('span', { class: 'param-facets__label' }, '参数筛选'));
    const chosen = value.params || {};
    for (const group of groups) {
      const selectedValues = chosen[group.key] || [];
      const row = h(
        'div',
        { class: 'param-facets__group', dataset: { group: group.key } },
        h('span', { class: 'param-facets__title' }, group.label),
      );
      for (const option of group.values) {
        const active = selectedValues.indexOf(option.value) >= 0;
        row.appendChild(
          h(
            'button',
            {
              type: 'button',
              class: 'chip' + (active ? ' is-active' : ''),
              disabled: option.disabled && !active,
              ariaPressed: active ? 'true' : 'false',
              dataset: { action: 'toggle-param', paramKey: group.key, paramValue: option.value },
            },
            option.value + (option.count ? '（' + option.count + '）' : ''),
          ),
        );
      }
      host.appendChild(row);
    }
  };

  const paintBadge = () => {
    const total = activeFilters.toItems(value).length;
    if (badgeEl) {
      badgeEl.textContent = String(total);
      badgeEl.hidden = total === 0;
    }
    if (openBtn) {
      if (total > 0) openBtn.setAttribute('aria-label', MESSAGES.catalog.filterBadge.replace('{n}', String(total)));
      else openBtn.removeAttribute('aria-label');
    }
  };

  const paintGrid = () => {
    if (!gridEl) return;
    clear(gridEl);
    const visible = isDesktop() ? resultList.slice(paging.start, paging.end) : resultList.slice(0, paging.end);
    for (const product of visible) {
      gridEl.appendChild(
        renderCard({
          product,
          showShop: true,
          showRating: true,
          onAdd: addToCart,
          onOpen: (id) => navigate('#/product/' + id),
        }),
      );
    }
  };

  const paintPager = () => {
    const total = resultList.length;
    if (!total) {
      if (pagerHost) pagerHost.hidden = true;
      if (moreHost) moreHost.hidden = true;
      return;
    }
    if (pagerHost) {
      pagerHost.hidden = false;
      pagination.mount(pagerHost, {
        variant: 'pager',
        page: paging.page,
        pageCount: paging.pageCount,
        total,
        onPage: onPagerClick,
      });
    }
    if (moreHost) {
      moreHost.hidden = false;
      pagination.mount(moreHost, {
        variant: 'load-more',
        total,
        remaining: Math.max(0, total - paging.end),
        nextPage: paging.page + 1,
        onPage: onLoadMore,
      });
    }
  };

  const paintEmpty = () => {
    if (!emptyHost) return;
    if (resultList.length) {
      emptyHost.hidden = true;
      clear(emptyHost);
      return;
    }
    emptyHost.hidden = false;
    const filtered = !isEmptyFilterValue(value) || Boolean(sub);
    if (filtered) {
      emptyState.mount(emptyHost, {
        icon: '🔍',
        title: MESSAGES.catalog.emptyFilterTitle,
        desc: MESSAGES.catalog.emptyFilterDesc,
        primary: {
          text: MESSAGES.catalog.clearFilters,
          action: 'clear-filters',
          onClick: () => {
            value = emptyFilterValue();
            sub = '';
            page = 1;
            replaceUrl(buildHash({}));
            load({ panel: 'rebuild' });
          },
        },
      });
    } else {
      emptyState.mount(emptyHost, {
        icon: '🥬',
        title: MESSAGES.catalog.emptyCategoryTitle,
        desc: MESSAGES.catalog.emptyCategoryDesc,
        primary: { text: MESSAGES.catalog.viewAll, action: 'view-all', onClick: () => navigate('#/category') },
      });
    }
  };

  const paint = () => {
    const filtered = !isEmptyFilterValue(value);
    if (countEl) {
      countEl.textContent = (filtered ? MESSAGES.catalog.resultCountFiltered : MESSAGES.catalog.resultCount).replace(
        '{n}',
        String(resultList.length),
      );
    }
    paintCrumbs();
    paintTree();
    paintNav();
    paintSubNav();
    const offParamFacets = on(qs('[data-role="param-facets"]', el) || el, 'click', (event) => {
    const button = event.target && event.target.closest ? event.target.closest('[data-action="toggle-param"]') : null;
    if (!button) return;
    const key = button.dataset.paramKey;
    const val = button.dataset.paramValue;
    const currentParams = value.params || {};
    const list = Array.isArray(currentParams[key]) ? currentParams[key].slice() : [];
    const index = list.indexOf(val);
    if (index >= 0) list.splice(index, 1);
    else list.push(val);
    const nextParams = { ...currentParams };
    if (list.length) nextParams[key] = list;
    else delete nextParams[key];
    value = { ...value, params: nextParams };
    page = 1;
    replaceUrl(buildHash({}));
    load({ panel: 'keep' });
  });
  offs.push(offParamFacets);
  paintChips();
    paintBadge();
    paintGrid();
    paintEmpty();
    paintPager();
    rootEl.removeAttribute('aria-busy');
  };

  const setLoading = () => {
    rootEl.setAttribute('aria-busy', 'true');
    if (countEl) countEl.textContent = MESSAGES.catalog.loading;
    if (gridEl) {
      clear(gridEl);
      gridEl.appendChild(skeleton.grid(6));
    }
    if (emptyHost) {
      emptyHost.hidden = true;
      clear(emptyHost);
    }
    if (pagerHost) pagerHost.hidden = true;
    if (moreHost) moreHost.hidden = true;
  };

  /* ------------------------------ 筛选面板 ------------------------------ */

  const applyLabelOf = (total) =>
    total > 0 ? MESSAGES.filter.apply.replace('{n}', String(total)) : '没有符合条件的商品';

  const updateApplyButton = (total) => {
    const button = panelEl ? qs('[data-action="filter-apply"]', panelEl) : null;
    if (!button) return;
    button.textContent = applyLabelOf(total);
    button.disabled = total <= 0;
  };

  const commitValue = (next) => {
    if (filterPanel.isOpen(panelEl)) {
      filterPanel.closeSheet(panelEl, { scrim });
      if (openBtn) openBtn.setAttribute('aria-expanded', 'false');
    }
    value = next;
    page = 1;
    replaceUrl(buildHash({}));
    load({ panel: 'counts' });
  };

  const onPanelChange = (next) => {
    const live = computeFacets(fullList, next);
    filterPanel.updateCounts(panelEl, live);
    updateApplyButton(live.total);
  };

  const onPanelApply = (next, meta) => {
    if (meta && meta.source === 'custom') {
      if (applyTimer) clearTimeout(applyTimer);
      applyTimer = setTimeout(() => {
        applyTimer = null;
        commitValue(next);
      }, 600);
      return;
    }
    if (applyTimer) {
      clearTimeout(applyTimer);
      applyTimer = null;
    }
    commitValue(next);
  };

  const closeSheet = () => {
    if (filterPanel.isOpen(panelEl)) filterPanel.closeSheet(panelEl, { scrim });
    if (openBtn) openBtn.setAttribute('aria-expanded', 'false');
  };

  const buildPanel = (mode) => {
    if (!panelHost) return;
    if (offDesktopClose) offDesktopClose();
    panelEl = filterPanel.render({
      facets,
      value,
      mode,
      resultCount: resultList.length,
      // 两级筛选：Level 1 大类（全部 + 一级分类）+ 当前大类；Level 2 由 facets 里的国标 / 参数 facet 生成
      categories,
      categoryId,
      identity: identityOf(),
      onCategory: (id) => {
        if (String(id || '') === String(categoryId || '')) return;
        navigate(buildHash({ categoryId: id || '', sub: '', page: 1 }));
      },
      onChange: onPanelChange,
      onApply: onPanelApply,
      onClose: () => {
        if (openBtn) openBtn.setAttribute('aria-expanded', 'false');
      },
    });
    clear(panelHost);
    panelHost.appendChild(panelEl);
    offDesktopClose = filterPanel.bindDesktopClose(panelEl, { scrim });
    updateApplyButton(resultList.length);
  };

  const syncBreakpoint = () => {
    closeSheet();
    buildPanel(isDesktop() ? 'inline' : 'sheet');
  };

  /* ------------------------------ 交互 ------------------------------ */

  const pickCategory = (id) => {
    navigate(buildHash({ categoryId: id, sub: '', page: 1 }));
  };

  const pickSub = (parentId, name) => {
    navigate(buildHash({ categoryId: parentId, sub: name, page: 1 }));
  };

  const toggleTree = async (id) => {
    if (expanded.has(id)) {
      expanded.delete(id);
    } else {
      expanded.add(id);
      if (!productCache.has(id)) {
        const result = await api.getProducts({ categoryId: id });
        if (disposed) return;
        if (result.ok) productCache.set(id, result.data.list);
      }
    }
    paintTree();
    const toggle = qs('[data-action="toggle-tree"][data-category-id="' + id + '"]', treeEl);
    if (toggle) toggle.focus();
  };

  const onPagerClick = (target) => {
    let next = paging.page;
    if (target === 'prev') next = Math.max(1, paging.page - 1);
    else if (target === 'next') next = Math.min(paging.pageCount, paging.page + 1);
    else next = Math.trunc(Number(target)) || 1;
    if (next === paging.page) return;
    navigate(buildHash({ page: next }));
  };

  const onLoadMore = () => {
    const total = resultList.length;
    if (paging.end >= total) return;
    const nextPage = paging.page + 1;
    page = nextPage;
    replaceUrl(buildHash({}));
    paging = resolvePaging(total, nextPage, CATALOG_PAGE_SIZE);
    paint();
    const remaining = total - paging.end;
    if (remaining > 0) {
      const button = moreHost ? qs('[data-action="load-more"]', moreHost) : null;
      if (button) button.focus();
    } else if (countEl) {
      countEl.focus();
    }
  };

  const addToCart = async (product) => {
    if (!store || !store.isLoggedIn()) {
      toast.info(MESSAGES.common.loginRequired);
      navigate('#/login?redirect=' + encodeURIComponent(params.path || '/category'));
      return;
    }
    const specId = product.specs && product.specs.length ? product.specs[0].id : undefined;
    const result = await api.addToCart({ productId: product.id, specId, qty: 1 });
    if (!result.ok) {
      toast.error(result.error.message);
      return;
    }
    store.setCart(result.data.lines, result.data.totals);
    toast.success(MESSAGES.cart.addSuccess, { actionText: '去购物车', onAction: () => navigate('#/cart') });
  };

  /* ------------------------------ 数据加载 ------------------------------ */

  const load = async (options = {}) => {
    setLoading();
    const filtered = !isEmptyFilterValue(value);
    const [categoriesResult, productsResult, fullResult] = await Promise.all([
      categories.length ? Promise.resolve(null) : api.getCategories(),
      api.getProducts({
        categoryId,
        sort,
        brands: value.brands,
        price: value.price,
        priceMinCents: value.minCents,
        priceMaxCents: value.maxCents,
        tags: value.tags,
        params: value.params,
        // 国标筛选（多选 OR，基础号前缀匹配）：与 URL 的 std 重复参数同一口径
        standards: value.standards,
      }),
      !productCache.has(categoryId) && filtered ? api.getProducts({ categoryId }) : Promise.resolve(null),
    ]);
    if (disposed) return;

    if (categoriesResult && categoriesResult.ok) {
      categories = categoriesResult.data;
      const known = !categoryId || categories.some((item) => item.id === categoryId);
      if (!known && !invalidNotified) {
        invalidNotified = true;
        toast.info(MESSAGES.category.invalidCategory);
        categoryId = '';
        replaceUrl(buildHash({ categoryId: '', sub: '', page: 1 }));
        await load(options);
        return;
      }
    }
    if (fullResult && fullResult.ok) productCache.set(categoryId, fullResult.data.list);

    if (!productsResult.ok) {
      if (gridEl) {
        clear(gridEl);
        gridEl.appendChild(
          h(
            'div',
            { class: 'block-error' },
            h('p', null, MESSAGES.common.loadFailed),
            h('button', { type: 'button', class: 'btn btn--sm btn--secondary', onClick: () => load(options) }, MESSAGES.common.retry),
          ),
        );
      }
      if (countEl) countEl.textContent = MESSAGES.common.loadFailed;
      rootEl.removeAttribute('aria-busy');
      return;
    }

    const data = productsResult.data;
    facets = data.facets;
    paintParamFacets();
    if (!filtered && !productCache.has(categoryId)) productCache.set(categoryId, data.list);
    fullList = productCache.get(categoryId) || data.list;

    const subs = subsOf(fullList);
    if (sub && subs.length && subs.indexOf(sub) < 0) {
      sub = '';
      replaceUrl(buildHash({ sub: '', page: 1 }));
    }
    resultList = sub ? data.list.filter((product) => subMatch(product, sub)) : data.list;
    paging = resolvePaging(resultList.length, page, CATALOG_PAGE_SIZE);
    if (paging.page !== page) {
      // 页码越界时夹取并把 URL 归一（可复制、可刷新）
      page = paging.page;
      replaceUrl(buildHash({}));
    }

    paint();
    if (options.panel === 'counts' && panelEl) {
      filterPanel.updateCounts(panelEl, facets);
      updateApplyButton(resultList.length);
    } else {
      buildPanel(isDesktop() ? 'inline' : 'sheet');
    }
  };

  /* ------------------------------ 绑定 ------------------------------ */

  sortBar.mount(sortHost, {
    options: SORT_OPTIONS,
    value: sort,
    role: 'sort-bar',
    onSelect: (key) => {
      if (key === sort) return;
      sort = key;
      // 先就地同步箭头 / active / aria（整页重渲染前也给即时反馈），再写 URL 重排
      sortBar.update(sortHost, { value: key, options: SORT_OPTIONS });
      navigate(buildHash({ sort: key, page: 1 }), { replace: true });
    },
  });

  buildPanel(isDesktop() ? 'inline' : 'sheet');
  paintCrumbs();
  paintChips();
  paintBadge();

  if (openBtn) {
    offs.push(
      on(openBtn, 'click', () => {
        openBtn.setAttribute('aria-expanded', 'true');
        filterPanel.openSheet(panelEl, { scrim });
      }),
    );
  }
  if (scrim) offs.push(on(scrim, 'click', closeSheet));
  // 分类树节点（一级 + 二级）统一委托：树每次重绘都会重建节点，逐个绑定既啰嗦又容易漏
  offs.push(
    on(el, 'click', (event) => {
      const node = event.target && event.target.closest ? event.target.closest('[data-action="pick-category"]') : null;
      if (!node) return;
      if (node.dataset.level === '2') pickSub(node.dataset.parentId || '', node.dataset.sub || '');
      else pickCategory(node.dataset.categoryId || '');
    }),
  );
  offs.push(
    on(el, 'keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (filterPanel.isOpen(panelEl)) closeSheet();
    }),
  );

  const desktopMedia = desktopQuery();
  if (desktopMedia) {
    if (typeof desktopMedia.addEventListener === 'function') {
      desktopMedia.addEventListener('change', syncBreakpoint);
      offs.push(() => desktopMedia.removeEventListener('change', syncBreakpoint));
    } else if (typeof desktopMedia.addListener === 'function') {
      desktopMedia.addListener(syncBreakpoint);
      offs.push(() => desktopMedia.removeListener(syncBreakpoint));
    }
  }

  offs.push(
    bindSearch(qs('[data-role="category-search"]', el), {
      onSubmit: (keyword) => {
        api.pushSearchHistory(keyword);
        navigate('#/search?q=' + encodeURIComponent(keyword) + '&sort=relevance&page=1');
      },
      fetchSuggest: async (keyword) => {
        const result = await api.getSearchSuggest(keyword);
        return result.ok ? result.data : [];
      },
    }),
  );

  load();

  return () => {
    disposed = true;
    if (applyTimer) clearTimeout(applyTimer);
    if (offDesktopClose) offDesktopClose();
    if (filterPanel.isOpen(panelEl)) filterPanel.closeSheet(panelEl, { scrim });
    for (const off of offs) if (typeof off === 'function') off();
  };
}

export default { render, mount };
