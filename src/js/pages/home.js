/**
 * 页面 · 首页 page-home（#/）—— 商品浏览型首页（2026-12-24 用户新要求，覆盖旧 CR-01「极简搜索首页」口径）
 * 文件：src/js/pages/home.js
 *
 * 用户新要求（本轮）：首页必须优化为可逛可买的购物首页 —— 保留品牌 / 搜索框 / 热词 / 历史 / 双榜但降为次级；
 *   主区为「分类导航 + 排序条（价格合并单按钮）+ 筛选入口（复用 filter-panel 国标二级抽屉）+ 已选 chips + 商品网格」。
 *   首页免登录可浏览；加购 / 定期等交易动作仍由登录拦截（跳登录并带回跳地址）。
 * 首屏：桌面 1280×800 4 列紧凑卡（实测 ≥3 张完整可见）；移动 390×844 单列横向紧凑卡（实测 ≥3 张完整可见）。
 * 状态真源：URL query（cat / sort / brands / price / min / max / tags / std / pf_*）—— 与分类页 / 搜索结果页筛选口径一致，
 *   首页筛选抽屉直接复用 components/filter-panel.js（含国标二级界面），不维护第二套筛选逻辑。
 * 钩子：data-role="home-browse|home-categories|home-product-grid|home-result-count|home-sortbar-host|home-active-filters|
 *       home-filter-host|home-empty|home-more|home-discover|hot-keywords|search-history|rank-search|rank-deal"；
 *       data-action="pick-home-category|open-home-filter|home-load-more|clear-home-filters|use-keyword|clear-history|rank-window|retry-rank"。
 */

import {
  FALLBACK_HOT_KEYWORDS,
  MESSAGES,
  RANKING_KIND_LABELS,
  RANKING_LIMIT,
  RANKING_WINDOW_LABELS,
  RANKING_WINDOW_OPTIONS,
  RANKING_WINDOWS,
  SORT_OPTIONS,
  computeFacets,
  emptyFilterValue,
  filterValueFromQuery,
  filterValueToQuery,
  isEmptyFilterValue,
  normalizeCatalogSort,
  removeFilterItem,
  sortProductsBy,
} from '../core/constants.js';
import { formatCents } from '../core/money.js';
import { h, qs, qsa, on, clear, cls } from '../core/dom.js';
import api from '../api/mock-api.js';
import { renderSearch, bindSearch } from '../components/field.js';
import modal from '../components/modal.js';
import toast from '../components/toast.js';
import sortBar from '../components/sort-bar.js';
import filterPanel from '../components/filter-panel.js';
import activeFilters from '../components/active-filters.js';
import { render as renderCard, renderSkeleton as renderCardSkeleton } from '../components/product-card.js';

const SKELETON_ROWS = 5;
/** 首页每次展示 / 加载更多的商品数（首批 12 件，满足「首页至少展示 8–12 个商品」） */
const HOME_PAGE_SIZE = 12;
const HOME_SKELETON_CARDS = 8;

function chip(text) {
  return h(
    'button',
    {
      type: 'button',
      class: 'chip',
      dataset: { action: 'use-keyword', keyword: text },
      'aria-label': '搜索 ' + text,
    },
    text,
  );
}

/** 榜单卡片：标题 + 日/周切换（role=tab）+ 列表（加载中显示 5 行骨架） */
function renderRankBlock(kind) {
  const title = RANKING_KIND_LABELS[kind];
  const listId = 'rank-list-' + kind;
  const block = 'rank-' + kind;
  return h(
    'section',
    { class: 'rank-block', 'data-role': block, dataset: { kind }, 'aria-labelledby': 'rank-title-' + kind },
    h(
      'div',
      { class: 'rank-block__head' },
      h('h2', { class: 'section__title', id: 'rank-title-' + kind }, title),
      h(
        'div',
        { class: 'rank-switch', role: 'tablist', 'aria-label': title + '统计窗口' },
        RANKING_WINDOW_OPTIONS.map((option) =>
          h(
            'button',
            {
              type: 'button',
              role: 'tab',
              class: cls('rank-switch__item', option.key === RANKING_WINDOWS.day && 'is-active'),
              dataset: { action: 'rank-window', kind, window: option.key },
              'aria-selected': String(option.key === RANKING_WINDOWS.day),
              'aria-controls': listId,
              tabindex: option.key === RANKING_WINDOWS.day ? '0' : '-1',
            },
            option.label,
          ),
        ),
      ),
    ),
    h('p', { class: 'rank-block__note', 'data-role': 'rank-note', hidden: true }),
    h(
      'ol',
      { class: 'rank-list', id: listId, 'data-role': 'rank-list' },
      Array.from({ length: SKELETON_ROWS }, () =>
        h('li', { class: 'rank-row rank-row--skeleton skeleton skeleton--line', 'aria-hidden': 'true' }),
      ),
    ),
  );
}

export function render(params = {}) {
  const query = params.query || {};
  const sort = normalizeCatalogSort(query.sort);
  const categoryId = String(query.cat || '');
  const searchForm = renderSearch({ id: 'home-search-input', role: 'home-search', size: 'lg', label: '搜索商品' });
  return h(
    'div',
    { class: 'page__content home', dataset: { mode: 'browse', sort, category: categoryId } },
    /* 1 · 紧凑品牌 + 搜索区（桌面搜索框仍水平居中） */
    h(
      'section',
      { class: 'home-hero', 'data-role': 'home-hero' },
      h(
        'div',
        { class: 'home-hero__brandbar' },
        h('h1', { class: 'home-brand', 'data-role': 'home-brand' }, MESSAGES.home.brandLine),
        h('p', { class: 'home-hero__tagline' }, '正品好物 · 卖点有凭证 · 定期更省心'),
      ),
      searchForm,
    ),
    /* 2 · 商品浏览主区：分类 → 排序 / 筛选 → 已选 chips → 商品网格 */
    h(
      'section',
      { class: 'home-browse', 'data-role': 'home-browse', 'aria-labelledby': 'home-browse-title' },
      h(
        'nav',
        { class: 'home-cats', 'data-role': 'home-categories', 'aria-label': '商品分类' },
        h(
          'div',
          { class: 'home-cats__head' },
          h('h2', { class: 'home-section-title', id: 'home-browse-title' }, '逛分类 · 挑好物'),
          h(
            'a',
            { class: 'home-cats__all', href: '#/category', 'data-action': 'go-category-page', 'data-role': 'home-go-categories' },
            '全部分类页 ›',
          ),
        ),
        h(
          'div',
          { class: 'home-cats__scroll', 'data-role': 'home-category-pills' },
          h(
            'button',
            {
              type: 'button',
              class: 'chip home-cat is-active',
              dataset: { action: 'pick-home-category', categoryId: '' },
              'aria-pressed': 'true',
            },
            '🧺 全部',
          ),
        ),
        // F-04：移动端分类轨道可横滑时的明示提示（仅 <1024 显示；渐隐遮罩见 pages-home.css）
        h('p', { class: 'home-cats__hint', 'data-role': 'home-cats-hint' }, '左右滑动查看全部分类'),
      ),
      h(
        'div',
        { class: 'home-toolbar' },
        h(
          'div',
          { class: 'home-toolbar__meta' },
          h('h2', { class: 'home-toolbar__title' }, '精选好物'),
          h('span', { class: 'home-toolbar__count', 'data-role': 'home-result-count', 'aria-live': 'polite' }, '加载中…'),
        ),
        h(
          'div',
          { class: 'home-toolbar__controls' },
          h('div', { class: 'home-sortbar', 'data-role': 'home-sortbar-host' }),
          h(
            'button',
            {
              type: 'button',
              class: 'home-filter-btn',
              'data-action': 'open-home-filter',
              'aria-expanded': 'false',
              'aria-controls': 'home-filter-host',
            },
            h('span', { class: 'home-filter-btn__icon', 'aria-hidden': 'true' }, '⚙'),
            h('span', null, '筛选'),
            h('span', { class: 'home-filter-btn__badge', 'data-role': 'home-filter-count', hidden: true }, '0'),
          ),
        ),
      ),
      h('div', { class: 'home-active-filters', 'data-role': 'home-active-filters' }),
      h(
        'div',
        { class: 'home-grid', 'data-role': 'home-product-grid', 'aria-live': 'polite' },
        Array.from({ length: HOME_SKELETON_CARDS }, () => renderCardSkeleton()),
      ),
      h('div', { class: 'home-empty', 'data-role': 'home-empty', hidden: true }),
      h('div', { class: 'home-more', 'data-role': 'home-more', hidden: true }),
    ),
    /* 3 · 次级区：热词 / 搜索历史 + 最近高频搜索榜 / 成交榜（保留旧钩子与交互） */
    h(
      'section',
      { class: 'home-discover', 'data-role': 'home-discover', 'aria-label': '搜索发现与榜单' },
      h(
        'div',
        { class: 'home-assist', 'data-role': 'search-assist' },
        h(
          'div',
          { class: 'chip-row', 'data-role': 'hot-keywords' },
          h('span', { class: 'chip-row__label' }, MESSAGES.search.hotPrefix),
          h('div', { class: 'chip-row__scroll' }, FALLBACK_HOT_KEYWORDS.slice(0, 6).map((keyword) => chip(keyword))),
        ),
        h(
          'div',
          { class: 'chip-row', 'data-role': 'search-history', hidden: true },
          h('span', { class: 'chip-row__label' }, MESSAGES.search.historyPrefix),
          h('div', { class: 'chip-row__scroll', 'data-role': 'history-chips' }),
          h('button', { type: 'button', class: 'link chip-row__clear', 'data-action': 'clear-history' }, MESSAGES.search.clearHistory),
        ),
      ),
      h('div', { class: 'rank-grid' }, renderRankBlock('search'), renderRankBlock('deal')),
    ),
    /* 4 · 首页筛选抽屉（共用 filter-panel 的 sheet 形态，DOM 常驻、按需展开） */
    h('div', { class: 'home-filter-host', 'data-role': 'home-filter-host' }),
    filterPanel.renderScrim({}),
  );
}

export function mount(el, params = {}, ctx = {}) {
  const navigate = ctx.navigate || (() => {});
  const store = ctx.store || null;
  const offs = [];
  const windows = { search: RANKING_WINDOWS.day, deal: RANKING_WINDOWS.day };
  let disposed = false;

  const query = params.query || {};
  let categories = [];
  let categoryId = String(query.cat || '');
  let sort = normalizeCatalogSort(query.sort);
  let value = filterValueFromQuery(query);
  let visibleCount = HOME_PAGE_SIZE;
  let allFiltered = [];
  let scopeProducts = [];
  let facets = null;
  let panelEl = null;
  let offDesktopClose = null;
  let loadSeq = 0;
  let activeFilterSig = '';

  const rootEl = qs('.home', el) || el;
  const gridEl = qs('[data-role="home-product-grid"]', el);
  const countEl = qs('[data-role="home-result-count"]', el);
  const pillsEl = qs('[data-role="home-category-pills"]', el);
  const sortHost = qs('[data-role="home-sortbar-host"]', el);
  const filtersHost = qs('[data-role="home-active-filters"]', el);
  const emptyEl = qs('[data-role="home-empty"]', el);
  const moreEl = qs('[data-role="home-more"]', el);
  const filterHost = qs('[data-role="home-filter-host"]', el);
  const openFilterBtn = qs('[data-action="open-home-filter"]', el);
  const filterBadge = qs('[data-role="home-filter-count"]', el);
  const scrim = qs('[data-role="filter-scrim"]', el);

  /* ----------------------------- 搜索 ----------------------------- */

  const submitSearch = (keyword) => {
    api.pushSearchHistory(keyword);
    navigate('#/search?q=' + encodeURIComponent(keyword) + '&sort=relevance&page=1');
  };

  offs.push(
    bindSearch(qs('[data-role="home-search"]', el), {
      onSubmit: submitSearch,
      fetchSuggest: async (keyword) => {
        const result = await api.getSearchSuggest(keyword);
        return result.ok ? result.data : [];
      },
    }),
  );

  /* ------------------------- 次级区：热词 / 历史 ------------------------- */

  const renderHot = (rows) => {
    const box = qs('[data-role="hot-keywords"] .chip-row__scroll', el);
    if (!box) return;
    clear(box);
    for (const row of rows.slice(0, 6)) box.appendChild(chip(row.keyword));
  };

  const renderHistory = (rows) => {
    const row = qs('[data-role="search-history"]', el);
    const box = qs('[data-role="history-chips"]', el);
    if (!row || !box) return;
    clear(box);
    const list = Array.isArray(rows) ? rows : [];
    row.hidden = list.length === 0;
    for (const item of list) box.appendChild(chip(item.k));
  };

  /* ---------------------------- 榜单 ---------------------------- */

  const metricTextOf = (kind, row) => {
    if (row.isFallback) return MESSAGES.search.metricSales.replace('{n}', String(row.metric));
    const template = kind === 'search' ? MESSAGES.search.metricSearch : MESSAGES.search.metricDeal;
    return template.replace('{n}', String(row.metric));
  };

  const blockOf = (kind) => qs('[data-role="rank-' + kind + '"]', el);

  const renderRows = (kind, rows, fallback, reason) => {
    const block = blockOf(kind);
    if (!block) return;
    const list = qs('[data-role="rank-list"]', block);
    const note = qs('[data-role="rank-note"]', block);
    if (note) {
      note.hidden = !fallback;
      note.textContent = fallback ? reason || MESSAGES.search.rankEmpty.replace('{win}', RANKING_WINDOW_LABELS[windows[kind]]) : '';
    }
    if (!list) return;
    clear(list);
    if (!rows.length) {
      list.appendChild(
        h(
          'li',
          { class: 'rank-list__empty', 'data-role': 'rank-empty' },
          h('p', null, MESSAGES.ranking.empty),
          h('a', { class: 'btn btn--sm btn--secondary', href: '#/category' }, MESSAGES.common.goShopping),
        ),
      );
      return;
    }
    rows.slice(0, RANKING_LIMIT).forEach((row) => {
      const product = row.product || {};
      list.appendChild(
        h(
          'li',
          { class: 'rank-row', dataset: { rank: String(row.rank), productId: row.productId }, 'data-role': 'rank-item' },
          h(
            'a',
            {
              class: 'rank-row__link',
              href: '#/product/' + row.productId,
              onClick: (event) => {
                event.preventDefault();
                navigate('#/product/' + row.productId);
              },
            },
            h(
              'span',
              {
                class: cls(
                  'rank-badge',
                  row.rank === 1 && 'rank-badge--gold',
                  row.rank === 2 && 'rank-badge--silver',
                  row.rank === 3 && 'rank-badge--bronze',
                ),
                'aria-hidden': 'true',
              },
              String(row.rank),
            ),
            h('span', { class: 'rank-row__thumb', 'aria-hidden': 'true' }, product.emoji || '🛍️'),
            h(
              'span',
              { class: 'rank-row__info' },
              h('span', { class: 'rank-row__title' }, product.title || ''),
              h('span', { class: 'rank-row__price price' }, formatCents(product.priceCents || 0)),
            ),
            h('span', { class: 'rank-row__metric', 'data-role': 'rank-metric' }, metricTextOf(kind, row)),
          ),
        ),
      );
    });
  };

  const renderSkeleton = (kind, count) => {
    const block = blockOf(kind);
    const list = block ? qs('[data-role="rank-list"]', block) : null;
    if (!list) return;
    clear(list);
    for (let i = 0; i < count; i += 1) {
      list.appendChild(h('li', { class: 'rank-row rank-row--skeleton skeleton skeleton--line', 'aria-hidden': 'true' }));
    }
  };

  const loadRank = async (kind, windowKey, options = {}) => {
    if (!options.silentSkeleton) renderSkeleton(kind, 3);
    const result = await api.getRanking(kind, windowKey, RANKING_LIMIT);
    if (disposed) return;
    const block = blockOf(kind);
    if (!result.ok) {
      const list = block ? qs('[data-role="rank-list"]', block) : null;
      if (list) {
        clear(list);
        list.appendChild(
          h(
            'li',
            { class: 'rank-list__error', 'data-role': 'rank-error' },
            h('p', null, MESSAGES.ranking.loadFailed),
            h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'retry-rank', dataset: { kind } }, MESSAGES.common.retry),
          ),
        );
      }
      return;
    }
    renderRows(kind, result.data.list, result.data.fallback, result.data.reason);
  };

  const setWindow = (kind, windowKey) => {
    windows[kind] = windowKey;
    for (const node of qsa('[data-action="rank-window"][data-kind="' + kind + '"]', el)) {
      const active = node.dataset.window === windowKey;
      node.classList.toggle('is-active', active);
      node.setAttribute('aria-selected', String(active));
      node.setAttribute('tabindex', active ? '0' : '-1');
    }
    return loadRank(kind, windowKey);
  };

  /* ------------------------- 首页 URL / 筛选状态 ------------------------- */

  const identityOf = () => {
    const user = store && typeof store.getState === 'function' ? store.getState().user : null;
    return user && (user.role === 'factory' || user.role === 'business') ? 'business' : 'consumer';
  };

  const buildHash = (next = {}) => {
    const nextValue = next.value !== undefined ? next.value : value;
    const nextSort = next.sort !== undefined ? next.sort : sort;
    const nextCategory = next.categoryId !== undefined ? next.categoryId : categoryId;
    const filterQuery = filterValueToQuery(nextValue);
    const search = new URLSearchParams();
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
    if (nextCategory) search.set('cat', nextCategory);
    const text = search.toString();
    return '#/' + (text ? '?' + text : '');
  };

  const replaceUrl = (hash) => {
    if (typeof window === 'undefined' || !window.history || !window.history.replaceState) return;
    window.history.replaceState(null, '', window.location.pathname + window.location.search + hash);
  };

  const syncRootDataset = () => {
    if (rootEl && rootEl.dataset) {
      rootEl.dataset.sort = sort;
      rootEl.dataset.category = categoryId;
    }
  };

  /* ----------------------------- 分类 / 筛选 / 排序渲染 ----------------------------- */

  const paintCategories = () => {
    if (!pillsEl) return;
    clear(pillsEl);
    // F-04：<1024 时横向轨道只能露出约 3 个 pill —— 把新增两类（家用电器 / 工业设备）排到「全部」之后优先露出，
    // 其余 7 个真实分类保持原顺序随横滑可达；桌面端仍按后端 order 自然排序（全部 + 9 类同排）。
    const narrow = typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth < 1024;
    const newIds = ['cat-appliance', 'cat-industrial-equipment'];
    const ordered = narrow
      ? categories.filter((item) => newIds.indexOf(item.id) >= 0).concat(categories.filter((item) => newIds.indexOf(item.id) < 0))
      : categories;
    const items = [{ id: '', name: '全部', emoji: '🧺' }].concat(ordered);
    for (const item of items) {
      const id = item.id || '';
      const active = id === categoryId;
      pillsEl.appendChild(
        h(
          'button',
          {
            type: 'button',
            class: 'chip home-cat' + (active ? ' is-active' : ''),
            dataset: { action: 'pick-home-category', categoryId: id },
            'aria-pressed': active ? 'true' : 'false',
            'aria-current': active ? 'true' : null,
          },
          (item.emoji ? item.emoji + ' ' : '') + item.name,
        ),
      );
    }
    const hint = qs('[data-role="home-cats-hint"]', el);
    if (hint) hint.textContent = '左右滑动查看全部 ' + categories.length + ' 类';
  };

  const paintBadge = () => {
    const total = activeFilters.toItems(value).length;
    if (filterBadge) {
      filterBadge.textContent = String(total);
      filterBadge.hidden = total === 0;
    }
    if (openFilterBtn) {
      openFilterBtn.classList.toggle('has-filters', total > 0);
      if (total > 0) openFilterBtn.setAttribute('aria-label', MESSAGES.catalog.filterBadge.replace('{n}', String(total)));
      else openFilterBtn.removeAttribute('aria-label');
    }
  };

  const paintActiveFilters = () => {
    if (!filtersHost) return;
    const items = activeFilters.toItems(value);
    // 无已选条件时整块隐藏（否则 flex gap 仍会占位，挤压移动端首屏）
    filtersHost.hidden = items.length === 0;
    // F-08：已选 chips 只在集合真正变化时重建 —— 异步加载回来若集合未变则不动 DOM，
    // 避免用户极快连点下一枚 chip 时按钮在 mousedown / mouseup 之间被替换而丢点击。
    const sig = JSON.stringify(items.map((item) => [item.key, item.label]));
    if (sig === activeFilterSig) return;
    activeFilterSig = sig;
    activeFilters.mount(filtersHost, {
      items,
      onRemove: (key) => {
        value = removeFilterItem(value, key);
        visibleCount = HOME_PAGE_SIZE;
        replaceUrl(buildHash({}));
        // 乐观同步更新 chips / 徽标（不等待 200–600ms 网络延迟），第二次连点落在稳定的新 DOM 上
        paintActiveFilters();
        paintBadge();
        loadProducts({ panel: 'rebuild' });
      },
      onClear: () => {
        value = emptyFilterValue();
        visibleCount = HOME_PAGE_SIZE;
        replaceUrl(buildHash({}));
        paintActiveFilters();
        paintBadge();
        loadProducts({ panel: 'rebuild' });
      },
    });
  };

  const paintGrid = () => {
    if (!gridEl) return;
    clear(gridEl);
    const list = allFiltered.slice(0, visibleCount);
    for (const product of list) {
      gridEl.appendChild(
        renderCard({
          product,
          variant: 'home',
          onAdd: addToCart,
          onPlan: addToPlan,
          onOpen: (id) => navigate('#/product/' + id),
        }),
      );
    }
    const hasFilter = !isEmptyFilterValue(value);
    if (countEl) {
      countEl.textContent = hasFilter || categoryId ? '找到 ' + allFiltered.length + ' 件' : '共 ' + allFiltered.length + ' 件';
    }
    if (emptyEl) {
      clear(emptyEl);
      if (!allFiltered.length) {
        emptyEl.hidden = false;
        emptyEl.appendChild(h('p', { class: 'home-empty__icon', 'aria-hidden': 'true' }, '🔍'));
        emptyEl.appendChild(
          h('p', { class: 'home-empty__title' }, hasFilter ? MESSAGES.catalog.emptyFilterTitle : MESSAGES.catalog.emptyCategoryTitle),
        );
        emptyEl.appendChild(
          h('p', { class: 'home-empty__desc' }, hasFilter ? '可以移除部分筛选条件，或查看全部商品。' : MESSAGES.catalog.emptyCategoryDesc),
        );
        emptyEl.appendChild(
          hasFilter
            ? h('button', { type: 'button', class: 'btn btn--md btn--primary', 'data-action': 'clear-home-filters' }, MESSAGES.catalog.clearFilters)
            : h('button', { type: 'button', class: 'btn btn--md btn--primary', 'data-action': 'pick-home-category', dataset: { categoryId: '' } }, MESSAGES.catalog.viewAll),
        );
      } else {
        emptyEl.hidden = true;
      }
    }
    if (moreEl) {
      clear(moreEl);
      const remain = Math.max(0, allFiltered.length - list.length);
      if (remain > 0) {
        moreEl.hidden = false;
        moreEl.appendChild(
          h(
            'button',
            { type: 'button', class: 'btn btn--md btn--secondary home-more__btn', 'data-action': 'home-load-more' },
            '加载更多（还有 ' + remain + ' 件）',
          ),
        );
      } else {
        moreEl.hidden = true;
      }
    }
  };

  const renderLoadError = () => {
    if (gridEl) {
      clear(gridEl);
      gridEl.appendChild(
        h(
          'div',
          { class: 'home-error', 'data-role': 'home-error' },
          h('p', null, MESSAGES.common.loadFailed),
          h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'retry-home-products' }, MESSAGES.common.retry),
        ),
      );
    }
    if (countEl) countEl.textContent = MESSAGES.common.loadFailed;
    if (rootEl) rootEl.removeAttribute('aria-busy');
  };

  const setGridLoading = () => {
    if (rootEl) rootEl.setAttribute('aria-busy', 'true');
    if (gridEl) {
      clear(gridEl);
      for (let i = 0; i < HOME_SKELETON_CARDS; i += 1) gridEl.appendChild(renderCardSkeleton());
    }
    if (countEl) countEl.textContent = '加载中…';
    if (emptyEl) emptyEl.hidden = true;
    if (moreEl) moreEl.hidden = true;
  };

  /* ----------------------------- 筛选抽屉（复用 filter-panel） ----------------------------- */

  const updateApplyButton = (total) => {
    if (!panelEl) return;
    const button = qs('[data-action="filter-apply"]', panelEl);
    if (!button) return;
    button.textContent = total > 0 ? MESSAGES.filter.apply.replace('{n}', String(total)) : '没有符合条件的商品';
    button.disabled = total <= 0;
  };

  const onPanelChange = (next) => {
    if (!panelEl) return;
    const live = computeFacets(scopeProducts, next);
    filterPanel.updateCounts(panelEl, live);
    updateApplyButton(live.total);
  };

  const closePanel = () => {
    if (filterPanel.isOpen(panelEl)) filterPanel.closeSheet(panelEl, { scrim, trigger: openFilterBtn });
    if (openFilterBtn) openFilterBtn.setAttribute('aria-expanded', 'false');
  };

  const buildPanel = () => {
    if (!filterHost) return;
    if (offDesktopClose) {
      offDesktopClose();
      offDesktopClose = null;
    }
    const wasOpen = filterPanel.isOpen(panelEl);
    panelEl = filterPanel.render({
      facets,
      value,
      mode: 'sheet',
      resultCount: allFiltered.length,
      categories,
      categoryId,
      identity: identityOf(),
      // 首页抽屉：全部商品也可筛国标 / 参数，且国标置顶展示一级标准族（不一次平铺全部国标号）
      showAllFacets: true,
      standardsFirst: true,
      onCategory: (id) => pickCategory(id),
      onChange: onPanelChange,
      onApply: (next) => commitValue(next),
      onClose: () => {
        if (openFilterBtn) openFilterBtn.setAttribute('aria-expanded', 'false');
      },
    });
    clear(filterHost);
    filterHost.appendChild(panelEl);
    offDesktopClose = filterPanel.bindDesktopClose(panelEl, { scrim, trigger: openFilterBtn });
    updateApplyButton(allFiltered.length);
    if (wasOpen) filterPanel.openSheet(panelEl, { scrim, trigger: openFilterBtn });
  };

  const openPanel = () => {
    if (!panelEl) return;
    filterPanel.openSheet(panelEl, { scrim, trigger: openFilterBtn });
    if (openFilterBtn) openFilterBtn.setAttribute('aria-expanded', 'true');
  };

  const commitValue = (next) => {
    closePanel();
    value = next;
    visibleCount = HOME_PAGE_SIZE;
    replaceUrl(buildHash({}));
    loadProducts({ panel: 'rebuild' });
  };

  /* ----------------------------- 数据加载 ----------------------------- */

  const loadProducts = async (options = {}) => {
    const seq = ++loadSeq;
    setGridLoading();
    const [categoriesResult, productsResult, scopeResult] = await Promise.all([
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
        standards: value.standards,
      }),
      api.getProducts({ categoryId }),
    ]);
    if (disposed || seq !== loadSeq) return;

    if (categoriesResult && categoriesResult.ok) {
      categories = Array.isArray(categoriesResult.data) ? categoriesResult.data : [];
      if (categoryId && !categories.some((item) => item.id === categoryId)) {
        toast.info(MESSAGES.category.invalidCategory);
        categoryId = '';
        value = emptyFilterValue();
        replaceUrl(buildHash({}));
        loadProducts(options);
        return;
      }
      paintCategories();
    }
    if (!productsResult || !productsResult.ok) {
      renderLoadError();
      return;
    }
    const data = productsResult.data;
    facets = data.facets;
    scopeProducts = scopeResult && scopeResult.ok ? scopeResult.data.list : data.list;
    allFiltered = data.list.slice();
    sort = normalizeCatalogSort(data.sort);
    syncRootDataset();
    sortBar.update(sortHost, { value: sort, options: SORT_OPTIONS });
    paintGrid();
    paintActiveFilters();
    paintBadge();
    if (options.panel === 'rebuild' || !panelEl) buildPanel();
    else if (options.panel === 'counts' && panelEl) {
      filterPanel.updateCounts(panelEl, facets);
      updateApplyButton(allFiltered.length);
    }
    if (rootEl) rootEl.removeAttribute('aria-busy');
  };

  /* ----------------------------- 交互动作 ----------------------------- */

  const pickCategory = (id) => {
    const next = String(id || '');
    if (next && !categories.some((item) => item.id === next)) return;
    closePanel();
    if (next === categoryId && isEmptyFilterValue(value)) return;
    categoryId = next;
    // 切换分类清空筛选（避免跨类目国标 / 品牌造成空结果），保留当前排序
    value = emptyFilterValue();
    visibleCount = HOME_PAGE_SIZE;
    syncRootDataset();
    paintCategories();
    replaceUrl(buildHash({}));
    loadProducts({ panel: 'rebuild' });
  };

  const applySort = (key) => {
    if (!key || key === sort) return;
    sort = normalizeCatalogSort(key);
    visibleCount = HOME_PAGE_SIZE;
    allFiltered = sortProductsBy(allFiltered, sort);
    syncRootDataset();
    sortBar.update(sortHost, { value: sort, options: SORT_OPTIONS });
    replaceUrl(buildHash({}));
    paintGrid();
  };

  const clearHomeFilters = () => {
    value = emptyFilterValue();
    visibleCount = HOME_PAGE_SIZE;
    replaceUrl(buildHash({}));
    loadProducts({ panel: 'rebuild' });
  };

  const requireLogin = (redirectHash) => {
    if (store && typeof store.isLoggedIn === 'function' && store.isLoggedIn()) return true;
    toast.info(MESSAGES.common.loginRequired);
    navigate('#/login?redirect=' + encodeURIComponent(redirectHash));
    return false;
  };

  const addToCart = async (product) => {
    if (!product) return;
    if (!requireLogin(buildHash({}))) return;
    const specId = product.specs && product.specs.length ? product.specs[0].id : undefined;
    let result;
    try {
      result = await api.addToCart({ productId: product.id, specId, qty: 1 });
    } catch (error) {
      toast.error(MESSAGES.common.loadFailed);
      return;
    }
    if (disposed) return;
    if (!result || !result.ok) {
      toast.error(result && result.error ? result.error.message : MESSAGES.common.loadFailed);
      return;
    }
    if (store && typeof store.setCart === 'function') store.setCart(result.data.lines, result.data.totals);
    toast.success(MESSAGES.cart.addSuccess, { actionText: '去购物车', onAction: () => navigate('#/cart') });
  };

  const addToPlan = (product) => {
    if (!product) return;
    const target = '#/plans/edit?productId=' + encodeURIComponent(product.id);
    if (!requireLogin(target)) return;
    navigate(target);
  };

  /* --------------------------- 事件绑定 --------------------------- */

  offs.push(
    on(el, 'click', async (event) => {
      const target = event.target;
      if (!target.closest) return;
      const categoryButton = target.closest('[data-action="pick-home-category"]');
      if (categoryButton) {
        pickCategory(categoryButton.dataset.categoryId || '');
        return;
      }
      const keywordButton = target.closest('[data-action="use-keyword"]');
      if (keywordButton) {
        const input = qs('[data-field="searchKeyword"]', el);
        if (input) input.value = keywordButton.dataset.keyword;
        submitSearch(keywordButton.dataset.keyword);
        return;
      }
      if (target.closest('[data-action="clear-history"]')) {
        const confirmed = await modal.confirm({
          title: MESSAGES.search.clearHistoryConfirm,
          confirmText: MESSAGES.search.clearHistory,
          cancelText: MESSAGES.common.cancel,
        });
        if (confirmed) {
          api.clearSearchHistory();
          renderHistory([]);
          toast.success(MESSAGES.search.historyCleared);
        }
        return;
      }
      const windowButton = target.closest('[data-action="rank-window"]');
      if (windowButton) {
        setWindow(windowButton.dataset.kind, windowButton.dataset.window);
        return;
      }
      const retry = target.closest('[data-action="retry-rank"]');
      if (retry) {
        loadRank(retry.dataset.kind, windows[retry.dataset.kind]);
        return;
      }
      if (target.closest('[data-action="open-home-filter"]')) {
        openPanel();
        return;
      }
      if (target.closest('[data-action="clear-home-filters"]')) {
        clearHomeFilters();
        return;
      }
      if (target.closest('[data-action="home-load-more"]')) {
        visibleCount += HOME_PAGE_SIZE;
        paintGrid();
        return;
      }
      if (target.closest('[data-action="retry-home-products"]')) {
        loadProducts({ panel: 'rebuild' });
      }
    }),
  );

  if (scrim) {
    offs.push(
      on(scrim, 'click', () => {
        filterPanel.closeSheet(panelEl, { scrim, trigger: openFilterBtn });
        if (openFilterBtn) openFilterBtn.setAttribute('aria-expanded', 'false');
      }),
    );
  }
  offs.push(
    on(el, 'keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (filterPanel.isOpen(panelEl)) {
        filterPanel.closeSheet(panelEl, { scrim, trigger: openFilterBtn });
        if (openFilterBtn) openFilterBtn.setAttribute('aria-expanded', 'false');
      }
    }),
  );

  // 榜单窗口按钮的 ← / → 键盘切换（01b §7.6.2）
  for (const kind of ['search', 'deal']) {
    const windowScope = qs('[data-role="rank-' + kind + '"]', el) || el;
    const firstWindowBtn = qs('[data-action="rank-window"]', windowScope);
    const tablist = firstWindowBtn ? firstWindowBtn.parentElement : null;
    if (!tablist) continue;
    offs.push(
      on(tablist, 'keydown', (event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        const keys = RANKING_WINDOW_OPTIONS.map((option) => option.key);
        const current = keys.indexOf(windows[kind]);
        const next = event.key === 'ArrowRight' ? (current + 1) % keys.length : (current - 1 + keys.length) % keys.length;
        setWindow(kind, keys[next]);
        const button = qs('[data-window="' + keys[next] + '"]', qs('[data-role="rank-' + kind + '"]', el));
        if (button) button.focus();
      }),
    );
  }

  /* ---------------------------- 初始化 ---------------------------- */

  paintCategories();
  paintActiveFilters();
  paintBadge();
  sortBar.mount(sortHost, {
    options: SORT_OPTIONS,
    value: sort,
    onSelect: (key) => applySort(key),
  });

  renderHistory(api.getSearchHistory());
  loadProducts();
  loadRank('search', windows.search);
  loadRank('deal', windows.deal);

  (async () => {
    const result = await api.getHotKeywords(6);
    if (disposed || !result || !result.ok) return;
    renderHot(result.data);
  })();

  return () => {
    disposed = true;
    closePanel();
    if (offDesktopClose) offDesktopClose();
    for (const off of offs) if (typeof off === 'function') off();
  };
}

export default { render, mount };
