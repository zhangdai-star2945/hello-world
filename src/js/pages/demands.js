/**
 * 需求广场（task-75 Q3-B/Q14-A）：同一广场混合展示个人需求 + 企业采购，用徽标区分；
 * 顶部筛选：全部 / 企业采购 / 个人需求（hash query: #/demands?type=all|enterprise|personal）；
 * 企业卡片更正式（企业名/已认证标记/执行标准/硬性参数摘要/报价截止/交期）；个人卡片简洁。
 */
import { h, qs, qsa, clear } from '../core/dom.js';
import bountyApi from '../api/bounty-api.js';
import emptyState from '../components/empty-state.js';
import toast from '../components/toast.js';
import identityBanner from '../components/identity-banner.js';
import { formatCents } from '../core/money.js';

export const formatDate = (ts) => {
  const value = Number(ts);
  if (!Number.isFinite(value) || value <= 0) return '不限';
  const date = new Date(value);
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
};

export function demandCard(item) {
  const isEnterprise = item.demandType === 'enterprise';
  const summary = item.enterpriseSummary;
  const card = h(
    'article',
    { class: 'demand-card' + (isEnterprise ? ' demand-card--enterprise' : ' demand-card--personal'), 'data-role': 'demand-card', dataset: { id: item.id, status: item.displayStatus, demandType: isEnterprise ? 'enterprise' : 'personal' } },
    h('div', { class: 'demand-card__head' },
      h('h3', { class: 'demand-card__title' }, item.title),
      h('div', { class: 'demand-card__badges' },
        h('span', { class: 'tag tag--' + (isEnterprise ? 'info' : 'muted'), 'data-role': 'demand-type-badge' }, isEnterprise ? '企业采购' : '个人需求'),
        h('span', { class: 'tag tag--' + (item.expired ? 'muted' : 'info'), 'data-role': 'demand-status' }, item.displayStatusLabel))),
    isEnterprise && summary
      ? h('div', { class: 'demand-card__formal', 'data-role': 'enterprise-card-summary' },
        h('p', { class: 'demand-card__meta', 'data-role': 'enterprise-card-buyer' }, '采购企业：' + (summary.enterpriseName || item.requesterName || '—') + ' ' + (item.enterpriseCertified ? '（已认证企业 · 演示）' : '')),
        h('p', { class: 'demand-card__meta', 'data-role': 'enterprise-card-standard' }, '执行标准：' + (summary.standardLabel || '—') + ' ' + (summary.standardNo || '—') + ' ｜ 硬性参数 ' + summary.hardParamCount + ' 项：' + (summary.hardParamsSummary || '—')),
        h('p', { class: 'demand-card__meta', 'data-role': 'enterprise-card-terms' }, '报价截止：' + (summary.quoteDeadline ? formatDate(summary.quoteDeadline) : '—') + ' ｜ 期望交期：' + (summary.expectedDate || '—') + (summary.packaging ? ' ｜ 包装：' + summary.packaging : '')))
      : null,
    h('p', { class: 'demand-card__meta' }, (item.categoryName || item.categoryId) + (isEnterprise ? ' · 企业采购' : ' · ' + (item.region || '不限地区'))),
    h('p', { class: 'demand-card__nums' },
      '需求 ' + item.targetQty + ' ' + item.targetUnit + ' · ' + (isEnterprise ? '预算 ' : '期望单价 ') + formatCents(item.targetPriceCents) + ' / ' + item.targetUnit),
    isEnterprise ? null : h('p', { class: 'demand-card__meta' }, '期望交付 ' + formatDate(item.deliveryDeadline) + (item.region ? ' · ' + item.region : '')),
    h('p', { class: 'demand-card__meta', 'data-role': 'demand-claim-count' },
      (item.claimCountLabel || '暂无企业认领') + (item.myClaimStatusLabel ? ' · 我的协商：' + item.myClaimStatusLabel : '')),
    h('div', { class: 'demand-card__actions' },
      h('a', { class: 'link', href: '#/demand/' + encodeURIComponent(item.id) }, '查看详情 ›'),
      item.canClaim ? h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'claim', 'data-id': item.id, 'data-demand-type': isEnterprise ? 'enterprise' : 'personal' }, isEnterprise ? '认领并响应报价' : '认领') : null),
  );
  return card;
}

export function render() {
  return h(
    'div',
    { class: 'page__content demand-page' },
    identityBanner.render(),
    h('section', { class: 'card' },
      h('div', { class: 'section__head' },
        h('h1', { class: 'section__title' }, '需求广场'),
        h('a', { class: 'btn btn--sm btn--primary', href: '#/demand-new', 'data-role': 'plaza-publish-link' }, '发布需求')),
      h('p', { class: 'demand-page__hint' }, '需求广场混合展示「企业采购」与「个人需求」，用徽标区分；企业采购以正式采购文件展示主体/执行标准/关键质量参数/检测/交付/商务/附件。所有已认证企业供货方（企业身份 + 供货资质）可认领并响应；个人身份不可认领。'),
      h('div', { class: 'demand-filters', 'data-role': 'demand-filters' },
        h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-role': 'demand-filter', 'data-type': 'all' }, '全部', h('span', { 'data-role': 'filter-count', 'data-count': 'all' }, '')),
        h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-role': 'demand-filter', 'data-type': 'enterprise' }, '企业采购', h('span', { 'data-role': 'filter-count', 'data-count': 'enterprise' }, '')),
        h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-role': 'demand-filter', 'data-type': 'personal' }, '个人需求', h('span', { 'data-role': 'filter-count', 'data-count': 'personal' }, ''))),
      h('div', { class: 'demand-list', 'data-role': 'demand-list' }, h('div', { class: 'skeleton skeleton--row' }))),
  );
}

export function mount(el, params = {}) {
  let disposed = false;
  const host = qs('[data-role="demand-list"]', el);
  const query = (params && params.query) || {};
  let activeType = ['enterprise', 'personal'].indexOf(query.type) >= 0 ? query.type : 'all';

  const paintFilters = (counts) => {
    qsa('[data-role="demand-filter"]', el).forEach((btn) => {
      const type = btn.dataset.type;
      const on = type === activeType;
      btn.className = 'btn btn--sm ' + (on ? 'btn--primary' : 'btn--secondary');
      const span = qs('[data-role="filter-count"]', btn);
      if (span && counts && counts[type] !== undefined) span.textContent = ' ' + counts[type];
    });
  };
  const load = async () => {
    const result = await bountyApi.listBounties({ type: activeType });
    if (disposed || !host) return;
    clear(host);
    if (!result.ok) {
      host.appendChild(emptyState.render({ icon: '📭', title: '加载失败', desc: result.error.message }));
      return;
    }
    paintFilters(result.data.counts);
    if (!result.data.list.length) {
      const label = activeType === 'enterprise' ? '企业采购' : (activeType === 'personal' ? '个人需求' : '');
      host.appendChild(emptyState.render({ icon: '📭', title: '还没有' + label + '需求', desc: '点右上角「发布需求」按当前身份发布：个人身份发个人需求、企业认证身份发企业采购需求。' }));
      return;
    }
    result.data.list.forEach((item) => host.appendChild(demandCard(item)));
  };

  const onFilterClick = (event) => {
    const btn = event.target && event.target.closest ? event.target.closest('[data-role="demand-filter"]') : null;
    if (!btn) return;
    activeType = ['enterprise', 'personal'].indexOf(btn.dataset.type) >= 0 ? btn.dataset.type : 'all';
    const nextHash = '#/demands' + (activeType === 'all' ? '' : '?type=' + activeType);
    try { window.history.replaceState(null, '', nextHash); } catch (e) { /* ignore */ }
    load();
  };
  const onClick = async (event) => {
    const button = event.target && event.target.closest ? event.target.closest('[data-action="claim"]') : null;
    if (!button) return;
    if (button.dataset.demandType === 'enterprise') {
      // 企业需求需逐项质量响应+报价+交期：到详情页填写完整响应表单（不在广场直接认领）
      window.location.hash = '#/demand/' + encodeURIComponent(button.dataset.id);
      return;
    }
    button.disabled = true;
    const result = await bountyApi.claimBounty(button.dataset.id);
    if (disposed) return;
    button.disabled = false;
    if (!result.ok) { toast.error(result.error.message); return; }
    toast.success('认领成功（企业需求请到详情页逐项响应；个人需求可提交报价方案）');
    window.location.hash = '#/demand/' + encodeURIComponent(button.dataset.id);
  };
  el.addEventListener('click', onFilterClick);
  el.addEventListener('click', onClick);
  const identityOff = identityBanner.mount(el, { onChanged: () => load() });
  load();
  return () => {
    disposed = true;
    if (typeof identityOff === 'function') identityOff();
    el.removeEventListener('click', onFilterClick);
    el.removeEventListener('click', onClick);
  };
}

export default { render, mount };
