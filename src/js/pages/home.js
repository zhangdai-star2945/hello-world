/**
 * 页面 · 首页 page-home（#/）—— 搜索引擎模式（CR-01 §三 + docs/01b-cr01-search-design.md §3）
 * 文件：src/js/pages/home.js
 *
 * 自上而下：极简顶栏（全局壳）→ 一行品牌语 → 视觉中心搜索框 → 热门词 chips → 历史词 chips
 *          → 最近高频搜索榜（日榜/周榜）→ 最近高频成交榜（日榜/周榜）
 * 首页禁止清单（出现任一即 CR01-1 不达标）：Banner / 轮播、秒杀或促销倒计时、分类宫格、
 *   周末特惠专区、服务承诺条、自动播放动画、≥64px 的图片型媒体块。
 * 首页无需登录即可浏览与搜索；加购 / 结算才触发登录。
 */

import {
  FALLBACK_HOT_KEYWORDS,
  MESSAGES,
  RANKING_KIND_LABELS,
  RANKING_LIMIT,
  RANKING_WINDOW_LABELS,
  RANKING_WINDOW_OPTIONS,
  RANKING_WINDOWS,
} from '../core/constants.js';
import { formatCents } from '../core/money.js';
import { h, qs, qsa, on, clear, cls } from '../core/dom.js';
import api from '../api/mock-api.js';
import { renderSearch, bindSearch } from '../components/field.js';
import modal from '../components/modal.js';
import toast from '../components/toast.js';

const SKELETON_ROWS = 5;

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

function renderHero(searchForm) {
  return h(
    'section',
    { class: 'home-hero' },
    h('h1', { class: 'home-brand', 'data-role': 'home-brand' }, MESSAGES.home.brandLine),
    searchForm,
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

export function render() {
  const searchForm = renderSearch({ id: 'home-search-input', role: 'home-search', size: 'lg', label: '搜索商品' });
  return h(
    'div',
    { class: 'page__content home', dataset: { mode: 'search-engine' } },
    renderHero(searchForm),
    h('div', { class: 'rank-grid' }, renderRankBlock('search'), renderRankBlock('deal')),
  );
}

export function mount(el, params = {}, ctx = {}) {
  const navigate = ctx.navigate || (() => {});
  const offs = [];
  const windows = { search: RANKING_WINDOWS.day, deal: RANKING_WINDOWS.day };
  let disposed = false;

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

  /* --------------------------- chips 区 --------------------------- */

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

  /* --------------------------- 事件绑定 --------------------------- */

  offs.push(
    on(el, 'click', async (event) => {
      const target = event.target;
      if (!target.closest) return;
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
      if (retry) loadRank(retry.dataset.kind, windows[retry.dataset.kind]);
    }),
  );

  // 榜单窗口按钮的 ← / → 键盘切换（01b §7.6.2）
  for (const kind of ['search', 'deal']) {
    // QA-07 修复：原实现只取到第一个窗口按钮，导致 ← / → 仅「日榜」生效；改为绑定到按钮容器做事件委托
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

  renderHistory(api.getSearchHistory());
  loadRank('search', windows.search);
  loadRank('deal', windows.deal);

  (async () => {
    const result = await api.getHotKeywords(6);
    if (disposed || !result.ok) return;
    renderHot(result.data);
  })();

  return () => {
    disposed = true;
    for (const off of offs) if (typeof off === 'function') off();
  };
}

export default { render, mount };
