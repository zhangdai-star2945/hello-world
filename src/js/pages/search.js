/**
 * 页面 · 搜索结果页 page-search（#/search?q=&sort=&page=）—— CR-01 §四 / §六 + 01b §6
 * 文件：src/js/pages/search.js（公开路由，无需登录）
 *
 * 区块：① 搜索栏（sticky，预填 q）② 信息条「找到 N 件商品 · 用时 Xms」③ 排序条
 *       ④ 结果行卡（图 / 高亮标题 / 副标题 / 价格 / 匹配度 / 命中字段 / 加购）⑤ 按钮式分页
 *       ⑥ 无结果兜底（相近商品 → 本周热销 + 热门词 + 清空关键词）⑦ 桌面端左侧检索说明卡
 * 六态：默认 / 加载 / 空 / 错误（可重试）/ 成功 / 禁用（未输入关键词）。
 * 搜索事件落库由 mock-api 内部按 RUL-14 判定，页面不重复写入。
 */

import {
  FIELD_HIT_LABELS,
  MESSAGES,
  RANKING_LIMIT,
  SEARCH_LIMITS,
  SEARCH_SORTS,
  formatCount,
  ratingScoreOf,
  reviewCountOf,
  nextPriceSort,
  normalizeSearchSort,
  sortArrowOf,
  sortOptionKeyOf,
} from '../core/constants.js';
import { discountRateText, formatCents } from '../core/money.js';
import { paramFiltersFromQuery } from '../core/constants.js';
import { h, qs, qsa, on, clear, cls } from '../core/dom.js';
import api from '../api/mock-api.js';
import { renderSearch, bindSearch } from '../components/field.js';
import sortBar from '../components/sort-bar.js';
import toast from '../components/toast.js';

/** 内部排序值 → 展示文案（价格项带即时箭头 ↑ / ↓；其余用选项 label） */
function sortLabelOf(value) {
  const option = SEARCH_SORTS.find((item) => item.key === sortOptionKeyOf(value, SEARCH_SORTS, 'relevance')) || SEARCH_SORTS[0];
  const arrow = sortArrowOf(option, value);
  return option.label + (arrow ? ' ' + arrow : '');
}

/** 高亮标题：按区间切分原文，禁止 innerHTML 拼接用户输入 */
function renderTitle(title, ranges) {
  const node = h('span', { class: 'result-card__title' });
  const text = String(title || '');
  const list = Array.isArray(ranges) ? ranges : [];
  if (!list.length) {
    node.textContent = text;
    return node;
  }
  let cursor = 0;
  for (const [start, end] of list) {
    if (start > cursor) node.appendChild(document.createTextNode(text.slice(cursor, start)));
    node.appendChild(h('mark', { class: 'hl' }, text.slice(start, end)));
    cursor = end;
  }
  if (cursor < text.length) node.appendChild(document.createTextNode(text.slice(cursor)));
  return node;
}

function renderHitFields(matchedFields) {
  const labels = (matchedFields || []).map((field) => FIELD_HIT_LABELS[field]).filter(Boolean);
  if (!labels.length) return null;
  return h('span', { class: 'result-card__hits', 'data-role': 'hit-fields' }, MESSAGES.search.hitPrefix + labels.join(' / '));
}

function renderResultCard(item, handlers) {
  const product = item.product || {};
  const discount = discountRateText(product.originPriceCents || 0, product.priceCents || 0);
  const highScore = item.score >= 90;
  const ratingText = MESSAGES.rating.summary
    .replace('{score}', String(product.ratingScore === undefined ? ratingScoreOf(product) : product.ratingScore))
    .replace('{count}', formatCount(product.reviewCount === undefined ? reviewCountOf(product) : product.reviewCount));
  return h(
    'article',
    { class: 'result-card', dataset: { productId: product.id, score: String(item.score) }, 'data-role': 'result-card' },
    h(
      'a',
      {
        class: 'result-card__link',
        href: '#/product/' + product.id,
        onClick: (event) => {
          event.preventDefault();
          handlers.onOpen(product.id);
        },
      },
      h('span', { class: 'result-card__media', 'aria-hidden': 'true' }, h('span', { class: 'result-card__emoji' }, product.emoji || '🛍️')),
      h(
        'span',
        { class: 'result-card__body' },
        renderTitle(product.title, item.highlights),
        h('span', { class: 'result-card__subtitle' }, product.subtitle || ''),
        h(
          'span',
          { class: 'result-card__price' },
          h('span', { class: 'price price--current' }, formatCents(product.priceCents || 0)),
          product.originPriceCents > product.priceCents ? h('span', { class: 'price price--origin' }, formatCents(product.originPriceCents)) : null,
          discount ? h('span', { class: 'tag tag--discount' }, discount) : null,
        ),
        h(
          'span',
          { class: 'result-card__meta' },
          h('span', null, '已售 ' + (product.sales || 0)),
          h('span', { class: cls('result-card__score', highScore && 'is-high'), 'data-role': 'match-score' }, MESSAGES.search.matchRate.replace('{n}', String(item.score))),
          h('span', { class: 'result-card__rating', 'data-role': 'card-rating' }, '★ ' + ratingText),
          product.shopName ? h('span', { class: 'result-card__shop', 'data-role': 'card-shop' }, product.shopName) : null,
          ...(product.tags || []).slice(0, 2).map((tag) => h('span', { class: 'tag tag--brand' }, tag)),
        ),
        renderHitFields(item.matchedFields),
      ),
    ),
    h(
      'button',
      {
        type: 'button',
        class: 'btn btn--md btn--primary result-card__add',
        'data-action': 'add-to-cart',
        'aria-label': '将「' + (product.title || '') + '」加入购物车',
        onClick: () => handlers.onAdd(product),
      },
      '加入购物车',
    ),
  );
}

function renderSkeletons(count) {
  return Array.from({ length: count }, () =>
    h(
      'div',
      { class: 'result-card result-card--skeleton', 'aria-hidden': 'true' },
      h('div', { class: 'skeleton skeleton--square' }),
      h('div', { class: 'result-card__body' }, h('div', { class: 'skeleton skeleton--line' }), h('div', { class: 'skeleton skeleton--line skeleton--short' }), h('div', { class: 'skeleton skeleton--line skeleton--price' })),
    ),
  );
}

export function render(params = {}) {
  const query = params.query || {};
  const sort = normalizeSearchSort(query.sort);
  const keyword = String(query.q || '');
  const sortLabel = sortLabelOf(sort);

  const searchForm = renderSearch({ id: 'search-page-input', role: 'search-page-form', value: keyword, label: '搜索商品' });

  // 排序条与分类页共用同一组件（CR-02 §3.3 SR-2）；值域仍为 relevance|price-asc|price-desc|sales
  const sortBarNode = sortBar.render({ options: SEARCH_SORTS, value: sort, label: MESSAGES.sort.label, role: 'sort-bar' });

  const resultArea = h(
    'div',
    { class: 'search-results', 'data-role': 'result-area' },
    // CR-05：参数筛选面（可多选、状态进 URL：pf_<key>=v1,v2）
    h('div', { class: 'param-facets', 'data-role': 'param-facets', hidden: true }),
    h('div', { class: 'result-grid', 'data-role': 'result-grid' }, keyword ? renderSkeletons(6) : []),
    h('div', { class: 'search-more', 'data-role': 'search-more' }),
    h(
      'section',
      { class: 'empty-state', 'data-role': 'empty-state', hidden: true },
      h('p', { class: 'empty-state__icon', 'aria-hidden': 'true' }, '🔍'),
      h('h2', { class: 'empty-state__title', 'data-role': 'empty-title' }, MESSAGES.search.noResult.replace('{q}', keyword)),
      h('p', { class: 'empty-state__desc' }, MESSAGES.search.noResultSub),
      h('div', { class: 'chip-row', 'data-role': 'empty-hot' }, h('div', { class: 'chip-row__scroll' })),
      h(
        'button',
        { type: 'button', class: 'btn btn--md btn--secondary', 'data-action': 'reset-keyword' },
        MESSAGES.search.resetKeyword,
      ),
      h('h3', { class: 'section__title', 'data-role': 'related-title' }, MESSAGES.search.related),
      h('p', { class: 'section__sub', 'data-role': 'related-sub' }, MESSAGES.search.relatedSub),
      h('div', { class: 'result-grid result-grid--related', 'data-role': 'related-grid' }),
    ),
    h(
      'section',
      { class: 'empty-state', 'data-role': 'start-state', hidden: Boolean(keyword) },
      h('p', { class: 'empty-state__icon', 'aria-hidden': 'true' }, '🔎'),
      h('h2', { class: 'empty-state__title' }, MESSAGES.search.startHint),
      h('p', { class: 'empty-state__desc' }, MESSAGES.search.startHintSub),
      h('div', { class: 'chip-row', 'data-role': 'start-hot' }, h('div', { class: 'chip-row__scroll' })),
    ),
    h(
      'div',
      { class: 'block-error', 'data-role': 'result-error', hidden: true },
      h('p', null, MESSAGES.search.searchFailed),
      h('button', { type: 'button', class: 'btn btn--md btn--primary', 'data-action': 'retry-search' }, MESSAGES.common.retry),
    ),
  );

  const side = h(
    'aside',
    { class: 'search-side', 'data-role': 'search-side', hidden: !keyword },
    h('h2', { class: 'search-side__title' }, MESSAGES.search.resultTitle),
    h(
      'dl',
      { class: 'summary-list' },
      h('div', { class: 'summary-list__row' }, h('dt', null, '检索词'), h('dd', { 'data-role': 'side-query' }, keyword || '—')),
      h('div', { class: 'summary-list__row' }, h('dt', null, '命中'), h('dd', { 'data-role': 'side-total' }, '—')),
      h('div', { class: 'summary-list__row' }, h('dt', null, '用时'), h('dd', { 'data-role': 'side-elapsed' }, '—')),
      h('div', { class: 'summary-list__row' }, h('dt', null, '排序'), h('dd', { 'data-role': 'side-sort' }, sortLabel)),
    ),
    h('h3', { class: 'search-side__sub' }, MESSAGES.search.emptyHot),
    h('div', { class: 'chip-row' }, h('div', { class: 'chip-row__scroll', 'data-role': 'side-hot' })),
  );

  return h(
    'div',
    { class: 'page__content search-page', dataset: { sort, q: keyword } },
    h('h1', { class: 'page__title search-page__title', 'data-role': 'search-title' }, keyword ? keyword : MESSAGES.search.resultTitle),
    searchForm,
    h(
      'div',
      { class: 'search-bar' },
      h('p', { class: 'search-meta', 'data-role': 'result-meta', 'aria-live': 'polite' }, keyword ? MESSAGES.search.searching : ''),
      sortBarNode,
    ),
    h('div', { class: 'search-layout' }, side, resultArea),
  );
}

export function mount(el, params = {}, ctx = {}) {
  const navigate = ctx.navigate || (() => {});
  const store = ctx.store;
  const offs = [];
  let disposed = false;
  let state = {
    q: String((params.query || {}).q || '').trim(),
    sort: normalizeSearchSort((params.query || {}).sort),
    page: Math.max(1, Math.trunc(Number((params.query || {}).page) || 1)),
    params: paramFiltersFromQuery((params.query || {})),
    total: 0,
    paramFacets: [],
    list: [],
    pageSize: SEARCH_LIMITS.PAGE_SIZE,
  };

  const resultArea = qs('[data-role="result-area"]', el);
  const grid = qs('[data-role="result-grid"]', el);
  const moreBox = qs('[data-role="search-more"]', el);
  const metaNode = qs('[data-role="result-meta"]', el);
  const emptyState = qs('[data-role="empty-state"]', el);
  const startState = qs('[data-role="start-state"]', el);
  const errorBox = qs('[data-role="result-error"]', el);
  const form = qs('[data-role="search-page-form"]', el);

  /** URL 同步（不触发路由重渲染，保持滚动与焦点稳定） */
  const syncUrl = (next, mode) => {
    state = { ...state, ...next };
    const search = new URLSearchParams({ q: state.q, sort: state.sort, page: String(state.page) });
    for (const [key, values] of Object.entries(state.params || {})) {
      if (values && values.length) search.set('pf_' + key, values.join(','));
    }
    const hash = '#/search?' + search.toString();
    if (typeof window === 'undefined' || !window.history || !window.history.replaceState) return;
    if (mode === 'push') window.location.hash = hash;
    else window.history.replaceState(null, '', window.location.pathname + window.location.search + hash);
  };

  /** CR-05：参数筛选面（可多选，状态写 URL 的 pf_<key>） */
  const paintParamFacets = () => {
    const host = qs('[data-role="param-facets"]', el);
    if (!host) return;
    clear(host);
    const groups = Array.isArray(state.paramFacets) ? state.paramFacets : [];
    if (!groups.length) {
      host.hidden = true;
      return;
    }
    host.hidden = false;
    host.appendChild(h('span', { class: 'param-facets__label' }, '参数筛选'));
    for (const group of groups) {
      const selectedValues = (state.params && state.params[group.key]) || [];
      const row = h('div', { class: 'param-facets__group', dataset: { group: group.key } },
        h('span', { class: 'param-facets__title' }, group.label));
      for (const option of group.values) {
        const active = selectedValues.indexOf(option.value) >= 0;
        row.appendChild(h('button', {
          type: 'button',
          class: 'chip' + (active ? ' is-active' : ''),
          disabled: option.disabled && !active,
          ariaPressed: active ? 'true' : 'false',
          dataset: { action: 'toggle-param', paramKey: group.key, paramValue: option.value },
        }, option.value + (option.count ? '（' + option.count + '）' : '')));
      }
      host.appendChild(row);
    }
  };

  const applySortUI = () => {
    // 2026-12-24：排序条统一交给 sort-bar.update —— 价格单按钮的箭头 / active / aria-pressed / aria-label 即时同步
    sortBar.update(el, { value: state.sort, options: SEARCH_SORTS });
    const side = qs('[data-role="side-sort"]', el);
    if (side) side.textContent = sortLabelOf(state.sort);
  };

  const handlers = {
    onOpen: (productId) => navigate('#/product/' + productId),
    onAdd: async (product) => {
      if (!store || !store.isLoggedIn()) {
        toast.info(MESSAGES.common.loginRequired);
        const redirect = '#/search?q=' + encodeURIComponent(state.q) + '&sort=' + state.sort + '&page=' + state.page;
        navigate('#/login?redirect=' + encodeURIComponent(redirect));
        return;
      }
      const specId = product.specs && product.specs.length ? product.specs[0].id : undefined;
      const result = await api.addToCart({ productId: product.id, specId, qty: 1 });
      if (result.ok) state.paramFacets = Array.isArray(result.data.paramFacets) ? result.data.paramFacets : [];
  if (!result.ok) {
        toast.error(result.error.message);
        return;
      }
      store.setCart(result.data.lines, result.data.totals);
      toast.success(MESSAGES.cart.addSuccess, { actionText: '去购物车', onAction: () => navigate('#/cart') });
    },
  };

  const renderMore = (data) => {
    if (!moreBox) return;
    clear(moreBox);
    if (!data.total) return;
    if (data.hasMore) {
      moreBox.appendChild(
        h(
          'button',
          { type: 'button', class: 'btn btn--md btn--secondary btn--block', 'data-action': 'load-more' },
          MESSAGES.search.loadMore.replace('{n}', String(data.remaining)),
        ),
      );
    } else {
      moreBox.appendChild(h('p', { class: 'search-more__done' }, MESSAGES.search.allLoaded.replace('{total}', String(data.total))));
    }
  };

  const renderList = (data) => {
    if (!grid) return;
    clear(grid);
    for (const item of data.list) grid.appendChild(renderResultCard(item, handlers));
  };

  const renderEmpty = async (data) => {
    if (!emptyState) return;
    emptyState.hidden = false;
    const title = qs('[data-role="empty-title"]', emptyState);
    if (title) title.textContent = MESSAGES.search.noResult.replace('{q}', state.q);
    const relatedTitle = qs('[data-role="related-title"]', emptyState);
    const relatedSub = qs('[data-role="related-sub"]', emptyState);
    const relatedGrid = qs('[data-role="related-grid"]', emptyState);
    const related = Array.isArray(data.relaxed) ? data.relaxed : [];
    const fallbackProducts = data.fallback || [];
    if (relatedTitle) relatedTitle.textContent = related.length ? MESSAGES.search.related : MESSAGES.search.hotThisWeek;
    if (relatedSub) relatedSub.textContent = related.length ? MESSAGES.search.relatedSub : '这些是本周卖得最好的商品，先看看有没有合适的。';
    if (relatedGrid) {
      clear(relatedGrid);
      for (const product of fallbackProducts) {
        relatedGrid.appendChild(
          h(
            'a',
            {
              class: 'result-card result-card--mini',
              href: '#/product/' + product.id,
              onClick: (event) => {
                event.preventDefault();
                navigate('#/product/' + product.id);
              },
            },
            h('span', { class: 'result-card__media', 'aria-hidden': 'true' }, h('span', { class: 'result-card__emoji' }, product.emoji || '🛍️')),
            h(
              'span',
              { class: 'result-card__body' },
              h('span', { class: 'result-card__title' }, product.title),
              h('span', { class: 'result-card__price' }, h('span', { class: 'price price--current' }, formatCents(product.priceCents || 0))),
            ),
          ),
        );
      }
    }
    const hotBox = qs('[data-role="empty-hot"] .chip-row__scroll', emptyState);
    const hot = await api.getHotKeywords(6);
    if (hotBox && hot.ok) {
      clear(hotBox);
      for (const row of hot.data) {
        hotBox.appendChild(h('button', { type: 'button', class: 'chip', dataset: { action: 'use-keyword', keyword: row.keyword } }, row.keyword));
      }
    }
  };

  const loadSideHot = async () => {
    const box = qs('[data-role="side-hot"]', el);
    if (!box) return;
    const hot = await api.getHotKeywords(RANKING_LIMIT);
    if (disposed || !hot.ok) return;
    clear(box);
    for (const row of hot.data.slice(0, 6)) {
      box.appendChild(h('button', { type: 'button', class: 'chip', dataset: { action: 'use-keyword', keyword: row.keyword } }, row.keyword));
    }
  };

  /** 检索一次并渲染（01b §6.8 六态） */
  const load = async (options = {}) => {
    applySortUI();
    if (metaNode) metaNode.textContent = MESSAGES.search.searching;
    if (errorBox) errorBox.hidden = true;
    if (emptyState) emptyState.hidden = true;
    if (startState) startState.hidden = true;
    if (grid && !options.keepList) {
      clear(grid);
      for (const node of renderSkeletons(6)) grid.appendChild(node);
    }

    const result = await api.searchProducts(state.q, { sort: state.sort, page: state.page, pageSize: state.pageSize, params: state.params });
    if (disposed) return;

    if (!result.ok) {
      if (metaNode) metaNode.textContent = '';
      if (grid) clear(grid);
      if (moreBox) clear(moreBox);
      if (errorBox) errorBox.hidden = false;
      return;
    }

    const data = result.data;
    state.total = data.total;
    state.list = data.list;
    state.paramFacets = Array.isArray(data.paramFacets) ? data.paramFacets : [];
    if (data.page !== state.page) state.page = data.page;
    paintParamFacets();

    if (metaNode) {
      metaNode.textContent = data.total
        ? MESSAGES.search.resultMeta.replace('{total}', String(data.total)).replace('{elapsed}', String(data.elapsedMs)) +
          (data.truncated ? MESSAGES.search.truncated : '')
        : '';
    }
    const sideTotal = qs('[data-role="side-total"]', el);
    const sideElapsed = qs('[data-role="side-elapsed"]', el);
    const sideQuery = qs('[data-role="side-query"]', el);
    if (sideTotal) sideTotal.textContent = data.total + ' 件';
    if (sideElapsed) sideElapsed.textContent = data.elapsedMs + ' ms';
    if (sideQuery) sideQuery.textContent = state.q;

    if (data.total > 0) {
      renderList(data);
      renderMore(data);
      return;
    }
    if (grid) clear(grid);
    if (moreBox) clear(moreBox);
    await renderEmpty(data);
  };

  /* ------------------------------ 交互 ------------------------------ */

  offs.push(
    bindSearch(form, {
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

  offs.push(
    on(el, 'click', async (event) => {
      const target = event.target;
      if (!target.closest) return;
      // CR-05：参数筛选 chip 切换（多选，写进 URL 的 pf_<key>）
      const paramChip = target.closest('[data-action="toggle-param"]');
      if (paramChip) {
        const key = paramChip.dataset.paramKey;
        const val = paramChip.dataset.paramValue;
        const currentParams = state.params || {};
        const list = Array.isArray(currentParams[key]) ? currentParams[key].slice() : [];
        const index = list.indexOf(val);
        if (index >= 0) list.splice(index, 1);
        else list.push(val);
        const nextParams = { ...currentParams };
        if (list.length) nextParams[key] = list;
        else delete nextParams[key];
        syncUrl({ params: nextParams, page: 1 }, 'replace');
        await load();
        return;
      }
      const sortButton = target.closest('[data-action="sort"]');
      if (sortButton) {
        // 价格合并项：点一次升序，已升序再点降序，已降序再点升序（其余排序键保持原值）
        const nextSort =
          sortButton.getAttribute('data-sort-key') === 'price'
            ? nextPriceSort(state.sort)
            : sortButton.getAttribute('data-sort');
        if (nextSort === state.sort) return;
        syncUrl({ sort: nextSort, page: 1 }, 'replace');
        applySortUI();
        await load();
        return;
      }
      if (target.closest('[data-action="load-more"]')) {
        const button = target.closest('[data-action="load-more"]');
        button.setAttribute('aria-busy', 'true');
        button.disabled = true;
        syncUrl({ page: state.page + 1 }, 'replace');
        await load({ keepList: true });
        return;
      }
      if (target.closest('[data-action="retry-search"]')) {
        await load();
        return;
      }
      if (target.closest('[data-action="reset-keyword"]')) {
        const input = qs('[data-field="searchKeyword"]', el);
        if (input) {
          input.value = '';
          input.focus();
        }
        return;
      }
      const chipButton = target.closest('[data-action="use-keyword"]');
      if (chipButton) {
        api.pushSearchHistory(chipButton.dataset.keyword);
        navigate('#/search?q=' + encodeURIComponent(chipButton.dataset.keyword) + '&sort=relevance&page=1');
      }
    }),
  );

  /* ------------------------------ 启动 ------------------------------ */

  const startHot = qs('[data-role="start-hot"] .chip-row__scroll', el);
  if (startHot) {
    (async () => {
      const hot = await api.getHotKeywords(6);
      if (disposed || !hot.ok) return;
      clear(startHot);
      for (const row of hot.data) {
        startHot.appendChild(h('button', { type: 'button', class: 'chip', dataset: { action: 'use-keyword', keyword: row.keyword } }, row.keyword));
      }
    })();
  }
  loadSideHot();

  if (!state.q) {
    // 禁用态（01b §4.6）：未输入关键词 → 不检索、不显示空态文案
    if (metaNode) metaNode.textContent = '';
    if (grid) clear(grid);
    if (startState) startState.hidden = false;
    const side = qs('[data-role="search-side"]', el);
    if (side) side.hidden = true;
  } else {
    load();
  }

  return () => {
    disposed = true;
    for (const off of offs) if (typeof off === 'function') off();
  };
}

export default { render, mount };
