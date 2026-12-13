/**
 * 我的需求（D2）：我发布的悬赏单（各状态）+ 认领 / 提案计数 + 0 投标提醒 + 取消入口
 * 路由 #/my-demands
 *
 * 「有 N 家企业提案」标记与「暂无企业响应」提示都来自 bounty-api.listMyBounties()，
 * 页面不自己算（费米估算：约 25–30% 的悬赏单 0 投标，挂单超 2/3 有效期仍无人响应要给醒目提示）。
 */
import { h, qs, clear } from '../core/dom.js';
import bountyApi from '../api/bounty-api.js';
import emptyState from '../components/empty-state.js';
import toast from '../components/toast.js';
import modal from '../components/modal.js';
import { formatCents } from '../core/money.js';
import { formatDate } from './demands.js';
import { DEMAND_STATUS } from '../core/demand-bounty.js';

const TONE_OF = (status) => {
  if (status === DEMAND_STATUS.listed) return 'success';
  if (status === DEMAND_STATUS.agreed || status === DEMAND_STATUS.pendingCert) return 'warning';
  if (status === DEMAND_STATUS.rejected || status === DEMAND_STATUS.canceled || status === DEMAND_STATUS.expired) return 'muted';
  return 'info';
};

export function render() {
  return h(
    'div',
    { class: 'page__content demand-page' },
    h(
      'section',
      { class: 'card' },
      h(
        'div',
        { class: 'section__head' },
        h('h1', { class: 'section__title' }, '我的需求'),
        h('a', { class: 'btn btn--sm btn--primary', href: '#/demand-new' }, '发布需求'),
      ),
      h('p', { class: 'demand-page__hint' }, '多条需求会同时挂单；多家企业可竞争投标，由你择优接受。'),
      h('div', { class: 'demand-list', 'data-role': 'my-demand-list' }, h('div', { class: 'skeleton skeleton--row' })),
    ),
  );
}

export function mount(el) {
  let disposed = false;
  const host = qs('[data-role="my-demand-list"]', el);

  const countText = (item) => {
    if (!item.claimCount) return '暂无企业认领';
    return item.claimCount + ' 家企业认领 · ' + item.proposalCount + ' 个方案'
      + (item.pendingCount ? '（' + item.pendingCount + ' 个待处理）' : '');
  };

  const load = async () => {
    const result = await bountyApi.listMyBounties();
    if (disposed || !host) return;
    clear(host);
    if (!result.ok) {
      host.appendChild(emptyState.render({ icon: '📭', title: '加载失败', desc: result.error.message }));
      return;
    }
    if (!result.data.list.length) {
      host.appendChild(emptyState.render({ icon: '📭', title: '你还没有发布过需求', desc: '发布后可以在这里查看状态、投标家数与取消。' }));
      return;
    }
    result.data.list.forEach((item) => {
      host.appendChild(
        h(
          'article',
          { class: 'demand-card', 'data-role': 'demand-card', dataset: { id: item.id, status: item.displayStatus } },
          h('div', { class: 'demand-card__head' },
            h('h3', { class: 'demand-card__title' }, item.title),
            h('span', { class: 'tag tag--' + TONE_OF(item.displayStatus), 'data-role': 'demand-status' }, item.displayStatusLabel)),
          h('p', { class: 'demand-card__nums' },
            '需求 ' + item.targetQty + ' ' + item.targetUnit + ' · 期望单价 ' + formatCents(item.targetPriceCents)),
          h('p', { class: 'demand-card__meta', 'data-role': 'demand-claims' },
            '发布 ' + formatDate(item.createdAt) + ' · 有效期至 ' + formatDate(item.expiresAt)),
          h('p', { class: 'demand-card__meta', 'data-role': 'demand-bids' }, countText(item)),
          item.needsNudge
            ? h('p', { class: 'demand-card__nudge', 'data-role': 'demand-nudge' },
              '⚠ 该需求暂无企业响应，建议调整：适当上调期望单价、延长挂单期，或检查品类与数量是否合理。')
            : null,
          h('div', { class: 'demand-card__actions' },
            h('a', { class: 'link', href: '#/demand/' + encodeURIComponent(item.id) }, '查看详情 ›'),
            item.claimCount
              ? h('a', { class: 'link', href: '#/demand/' + encodeURIComponent(item.id) }, '查看 ' + item.claimCount + ' 家企业方案 ›')
              : null,
            item.canCancel
              ? h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'cancel', 'data-id': item.id }, '取消需求')
              : null),
        ),
      );
    });
  };

  const onClick = async (event) => {
    const cancel = event.target.closest('[data-action="cancel"]');
    if (!cancel) return;
    const confirmed = await modal.confirm({ title: '确认取消这条需求？', confirmText: '取消需求', cancelText: '再想想' });
    if (disposed || !confirmed) return;
    const result = await bountyApi.cancelBounty(cancel.dataset.id);
    if (disposed) return;
    if (!result.ok) return toast.error(result.error.message);
    toast.success('需求已取消');
    return load();
  };

  el.addEventListener('click', onClick);
  load();
  return () => {
    disposed = true;
    el.removeEventListener('click', onClick);
  };
}

export default { render, mount };
