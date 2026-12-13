/**
 * 需求广场（D1）：公开抢单列表
 * 路由 #/demands —— 所有人可见（含未登录），只展示「待认领 / 已过期」
 */
import { h, qs, clear } from '../core/dom.js';
import bountyApi from '../api/bounty-api.js';
import emptyState from '../components/empty-state.js';
import toast from '../components/toast.js';
import { formatCents } from '../core/money.js';

export const formatDate = (ts) => {
  const value = Number(ts);
  if (!Number.isFinite(value) || value <= 0) return '不限';
  const date = new Date(value);
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
};

export function demandCard(item) {
  return h(
    'article',
    { class: 'demand-card', 'data-role': 'demand-card', dataset: { id: item.id, status: item.displayStatus } },
    h(
      'div',
      { class: 'demand-card__head' },
      h('h3', { class: 'demand-card__title' }, item.title),
      h('span', { class: 'tag tag--' + (item.expired ? 'muted' : 'info'), 'data-role': 'demand-status' }, item.displayStatusLabel),
    ),
    h('p', { class: 'demand-card__meta' }, item.categoryName || item.categoryId),
    h(
      'p',
      { class: 'demand-card__nums' },
      '需求 ' + item.targetQty + ' ' + item.targetUnit + ' · 期望单价 ' + formatCents(item.targetPriceCents) + ' / ' + item.targetUnit,
    ),
    h('p', { class: 'demand-card__meta' }, '交付期 ' + formatDate(item.deliveryDeadline) + (item.region ? ' · ' + item.region : '')),
    h('p', { class: 'demand-card__meta', 'data-role': 'demand-claim-count' },
      (item.claimCountLabel || '暂无企业认领') + (item.myClaimStatusLabel ? ' · 我的协商：' + item.myClaimStatusLabel : '')),
    h(
      'div',
      { class: 'demand-card__actions' },
      h('a', { class: 'link', href: '#/demand/' + encodeURIComponent(item.id) }, '查看详情 ›'),
      item.canClaim
        ? h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'claim', 'data-id': item.id }, '认领')
        : null,
    ),
  );
}

export function render(params = {}) {
  return h(
    'div',
    { class: 'page__content demand-page' },
    h(
      'section',
      { class: 'card' },
      h(
        'div',
        { class: 'section__head' },
        h('h1', { class: 'section__title' }, '需求广场'),
        h('a', { class: 'btn btn--sm btn--primary', href: '#/demand-new' }, '发布需求'),
      ),
      h(
        'p',
        { class: 'demand-page__hint' },
        '所有供货企业都能看到这里的公开需求，可以直接认领；被认领后其他企业仍可继续认领并投标，由需求方择优接受。',
      ),
      h('div', { class: 'demand-list', 'data-role': 'demand-list' }, h('div', { class: 'skeleton skeleton--row' })),
    ),
  );
}

export function mount(el) {
  let disposed = false;
  const host = qs('[data-role="demand-list"]', el);

  const load = async () => {
    const result = await bountyApi.listBounties();
    if (disposed || !host) return;
    clear(host);
    if (!result.ok) {
      host.appendChild(emptyState.render({ icon: '📭', title: '加载失败', desc: result.error.message }));
      return;
    }
    if (!result.data.list.length) {
      host.appendChild(emptyState.render({ icon: '📭', title: '还没有待认领的需求', desc: '点右上角「发布需求」发出第一条悬赏单。' }));
      return;
    }
    result.data.list.forEach((item) => host.appendChild(demandCard(item)));
  };

  const onClick = async (event) => {
    const button = event.target.closest('[data-action="claim"]');
    if (!button) return;
    button.disabled = true;
    const result = await bountyApi.claimBounty(button.dataset.id);
    if (disposed) return;
    button.disabled = false;
    if (!result.ok) {
      toast.error(result.error.message);
      return;
    }
    // 认领后广场只保留 open（公开抢单语义），所以必须**跳到详情页**让用户看到「已认领」与认领方信息
    toast.success('认领成功');
    window.location.hash = '#/demand/' + encodeURIComponent(button.dataset.id);
  };
  el.addEventListener('click', onClick);
  load();

  return () => {
    disposed = true;
    el.removeEventListener('click', onClick);
  };
}

export default { render, mount };
