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
import { DEMAND_UNITS } from '../core/demand-constants.js';
import demandDraftsApi from '../api/demand-drafts-api.js';

const yuanToCentsStrict = (text) => {
  const raw = String(text === undefined || text === null ? '' : text).trim();
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(raw);
  if (!m) return NaN;
  return Number(m[1]) * 100 + Number(((m[2] || '') + '00').slice(0, 2));
};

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
    h(
      'section',
      { class: 'card', 'data-role': 'my-drafts-card' },
      h('div', { class: 'section__head' },
        h('h2', { class: 'section__title' }, '待发布需求草稿'),
        h('span', { class: 'tag tag--info', 'data-role': 'draft-count' }, '0 条')),
      h('p', { class: 'demand-page__hint' }, 'AI 定期购未匹配商品时，可先存为待发布需求草稿（不会公开展示、不会自动发布）；在这里可编辑标题/数量/预算等，确认后再发布或删除。'),
      h('div', { class: 'demand-list', 'data-role': 'draft-list', 'aria-live': 'polite' }),
    ),
  );
}

export function mount(el) {
  let disposed = false;
  const host = qs('[data-role="my-demand-list"]', el);
  const draftHost = qs('[data-role="draft-list"]', el);
  const draftCount = qs('[data-role="draft-count"]', el);
  let editingId = '';

  const paintDrafts = (list) => {
    if (!draftHost) return;
    clear(draftHost);
    if (draftCount) draftCount.textContent = list.length + ' 条';
    if (!list.length) {
      draftHost.appendChild(h('p', { class: 'demand-page__hint', 'data-role': 'draft-empty' }, '暂无待发布草稿。'));
      return;
    }
    list.forEach((d) => {
      const editing = editingId === d.id;
      const card = h('article', { class: 'demand-card draft-card', 'data-role': 'draft-card', 'data-draft-id': d.id });
      if (editing) {
        card.appendChild(h('div', { class: 'section__head' }, h('h3', { class: 'demand-card__title' }, '编辑草稿 ' + d.id), h('span', { class: 'tag tag--warning' }, '未发布')));
        card.appendChild(h('div', { class: 'pi-grid' },
          h('label', { class: 'field' }, h('span', { class: 'field__label' }, '标题（2–40 字）'), h('input', { class: 'input', type: 'text', 'data-draft-field': 'title', maxlength: '40', value: d.title })),
          h('label', { class: 'field' }, h('span', { class: 'field__label' }, '描述（选填）'), h('input', { class: 'input', type: 'text', 'data-draft-field': 'description', maxlength: '500', value: d.description || '' })),
          h('label', { class: 'field' }, h('span', { class: 'field__label' }, '数量'), h('input', { class: 'input', type: 'number', min: '1', step: '1', 'data-draft-field': 'targetQty', value: String(d.targetQty) })),
          h('label', { class: 'field' }, h('span', { class: 'field__label' }, '单位'), h('select', { class: 'input', 'data-draft-field': 'targetUnit' }, ...DEMAND_UNITS.map((u) => h('option', { value: u, selected: u === d.targetUnit }, u)))),
          h('label', { class: 'field' }, h('span', { class: 'field__label' }, '预算 / 期望单价（元）'), h('input', { class: 'input', type: 'number', min: '0.01', step: '0.01', 'data-draft-field': 'budget', value: (Number(d.targetPriceCents) / 100).toFixed(2) })),
          h('label', { class: 'field' }, h('span', { class: 'field__label' }, '地区（选填）'), h('input', { class: 'input', type: 'text', 'data-draft-field': 'region', maxlength: '20', value: d.region || '' }))));
        card.appendChild(h('p', { class: 'demand-card__meta' }, '分类：' + (d.categoryName || d.categoryId) + '（沿用草稿分类）'));
        card.appendChild(h('div', { class: 'demand-card__actions' },
          h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'draft-save', 'data-id': d.id }, '保存草稿'),
          h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'draft-cancel', 'data-id': d.id }, '取消编辑')));
      } else {
        card.appendChild(h('div', { class: 'demand-card__head' },
          h('h3', { class: 'demand-card__title', 'data-role': 'draft-title' }, d.title),
          h('span', { class: 'tag tag--warning', 'data-role': 'draft-status' }, '待发布草稿')));
        card.appendChild(h('p', { class: 'demand-card__nums' }, '需求 ' + d.targetQty + ' ' + d.targetUnit + ' · 预算 ' + formatCents(d.targetPriceCents)));
        card.appendChild(h('p', { class: 'demand-card__meta' }, '分类：' + (d.categoryName || d.categoryId) + (d.region ? ' · 地区：' + d.region : '') + ' · 保存于 ' + formatDate(d.updatedAt || d.createdAt)));
        card.appendChild(h('div', { class: 'demand-card__actions' },
          h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'draft-edit', 'data-id': d.id }, '编辑'),
          h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'draft-publish', 'data-id': d.id }, '发布需求'),
          h('button', { type: 'button', class: 'btn btn--sm btn--ghost text-danger', 'data-action': 'draft-delete', 'data-id': d.id }, '删除')));
      }
      draftHost.appendChild(card);
    });
  };
  const loadDrafts = async () => {
    const res = demandDraftsApi.listDemandDrafts();
    if (disposed || !draftHost) return;
    if (!res.ok) { clear(draftHost); draftHost.appendChild(h('p', { class: 'demand-page__hint' }, res.error.message)); return; }
    paintDrafts(res.data.list);
  };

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
    const target = event.target;
    const editBtn = target.closest('[data-action="draft-edit"]');
    if (editBtn) { editingId = editBtn.dataset.id; await loadDrafts(); return; }
    if (target.closest('[data-action="draft-cancel"]')) { editingId = ''; await loadDrafts(); return; }
    const saveBtn = target.closest('[data-action="draft-save"]');
    if (saveBtn) {
      const card = saveBtn.closest('[data-role="draft-card"]');
      const valueOf = (name) => { const n = card ? qs('[data-draft-field="' + name + '"]', card) : null; return n ? n.value : ''; };
      const budgetCents = yuanToCentsStrict(valueOf('budget'));
      if (!Number.isFinite(budgetCents)) { toast.error('预算格式不正确（最多两位小数）'); return; }
      const res = demandDraftsApi.updateDemandDraft(saveBtn.dataset.id, {
        title: valueOf('title'), description: valueOf('description'), targetQty: Number(valueOf('targetQty')),
        targetUnit: valueOf('targetUnit'), targetPriceCents: budgetCents, region: valueOf('region'),
      });
      if (disposed) return;
      if (!res.ok) { toast.error(res.error.message); return; }
      toast.success('草稿已保存');
      editingId = '';
      await loadDrafts();
      return;
    }
    const pubBtn = target.closest('[data-action="draft-publish"]');
    if (pubBtn) {
      const res = await demandDraftsApi.publishDemandDraft(pubBtn.dataset.id);
      if (disposed) return;
      if (!res.ok) { toast.error(res.error.message); return; }
      toast.success('草稿已发布为公开采购需求');
      editingId = '';
      await loadDrafts();
      await load();
      return;
    }
    const delBtn = target.closest('[data-action="draft-delete"]');
    if (delBtn) {
      const confirmed = await modal.confirm({ title: '确认删除这条待发布草稿？', confirmText: '删除草稿', cancelText: '保留' });
      if (disposed || !confirmed) return;
      const res = demandDraftsApi.deleteDemandDraft(delBtn.dataset.id);
      if (disposed) return;
      if (!res.ok) { toast.error(res.error.message); return; }
      toast.success('草稿已删除');
      if (editingId === delBtn.dataset.id) editingId = '';
      await loadDrafts();
      return;
    }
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
  loadDrafts();
  return () => {
    disposed = true;
    el.removeEventListener('click', onClick);
  };
}

export default { render, mount };
