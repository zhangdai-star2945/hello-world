/**
 * 需求悬赏单 · D2 认领 / 提案列表（纯渲染，事件由 demand-detail 页面委托）
 * ------------------------------------------------------------------
 * 需求方看到：**所有企业的提案**（按价格 → 交付期排序），每条待处理方案有「接受 / 拒绝」，
 *            并提供「结束该企业协商」（拒绝次数用完后置为落选）。UI 最多展示前 6 家
 *            （= 费米估算均值 + 1σ 向上取整），超出折叠成「还有 N 家」。
 * 供货企业看到：自己的 claim + 提案历史（含被拒原因位置）+ 提交方案表单。
 * 其他人看到：认领家数与提示。
 * 0 家企业认领时给出**可操作的空态**（费米估算：约 25–30% 悬赏单 0 投标）。
 */

import { h } from '../core/dom.js';
import { formatCents } from '../core/money.js';
import { formatCertDate } from '../core/domain.js';
import {
  CLAIM_STATUS,
  CLAIM_STATUS_LABEL,
  DEMAND_LIMITS,
  PROPOSAL_STATUS,
  PROPOSAL_STATUS_LABEL,
  SUBJECTS,
} from '../core/demand-bounty.js';

const TONE = {
  active: 'info',
  won: 'success',
  lost: 'muted',
  pending: 'info',
  accepted: 'success',
  rejected: 'danger',
};

function proposalRow(claim, proposal, options = {}) {
  const canDecide = options.canDecide && claim.status === CLAIM_STATUS.active && proposal.status === PROPOSAL_STATUS.pending;
  const reasonNode = proposal.reason
    ? h('p', { class: 'demand-proposal__reason', 'data-role': 'proposal-reason' }, '被拒原因：' + proposal.reason)
    : h('p', { class: 'demand-proposal__reason', 'data-role': 'proposal-reason' }, '被拒原因：（需求方未填写）');
  return h(
    'li',
    { class: 'demand-proposal', dataset: { id: proposal.id, status: proposal.status } },
    h('div', { class: 'demand-proposal__head' },
      h('span', { class: 'demand-proposal__price', 'data-role': 'proposal-price' }, formatCents(proposal.priceCents) + ' / 单位'),
      h('span', { class: 'tag tag--' + (TONE[proposal.status] || 'muted'), 'data-role': 'proposal-status' },
        proposal.statusLabel || PROPOSAL_STATUS_LABEL[proposal.status] || proposal.status)),
    h('p', { class: 'demand-proposal__meta' },
      '可供 ' + proposal.qty + ' · 交付 ' + proposal.deliveryDays + ' 天 · 提交于 ' + formatCertDate(proposal.at)),
    proposal.note ? h('p', { class: 'demand-proposal__note' }, '说明：' + proposal.note) : null,
    Array.isArray(proposal.qualityResponses) && proposal.qualityResponses.length
      ? h('div', { class: 'demand-proposal__quality', 'data-role': 'proposal-quality-responses' },
        ...proposal.qualityResponses.map((r) => h('p', { class: 'demand-card__meta', 'data-role': 'proposal-quality-item' },
          (r.name || '参数') + '：' + (r.status === 'meet' ? '达标' : (r.status === 'deviate' ? '偏离 — ' + (r.note || '') : '未响应')))))
      : null,
    (proposal.taxIncluded !== undefined && proposal.taxIncluded !== null) || proposal.warranty
      ? h('p', { class: 'demand-proposal__meta' }, (proposal.taxIncluded !== undefined && proposal.taxIncluded !== null ? '报价口径：' + (proposal.taxIncluded ? '含税' : '不含税') : '') + (proposal.warranty ? ' · 质保：' + proposal.warranty : ''))
      : null,
    proposal.status === PROPOSAL_STATUS.rejected ? reasonNode : null,
    canDecide
      ? h('div', { class: 'demand-proposal__actions' },
        h('button', {
          type: 'button',
          class: 'btn btn--sm btn--primary',
          'data-action': 'accept',
          'data-proposal': proposal.id,
          'data-claim': claim.id,
        }, '接受这个方案'),
        h('button', {
          type: 'button',
          class: 'btn btn--sm btn--secondary',
          'data-action': 'reject',
          'data-proposal': proposal.id,
          'data-claim': claim.id,
        }, '拒绝'),
        h('input', {
          class: 'input demand-proposal__reason-input',
          type: 'text',
          maxlength: '60',
          'data-field': 'reject-note',
          'data-claim': claim.id,
          placeholder: '拒绝原因（选填）',
        }))
      : null,
  );
}

/** 需求方视角：一家企业的 claim 卡 */
function claimCard(claim, index) {
  const quotaText = '提案 ' + claim.proposalsUsed + '/' + claim.proposalsMax + ' · 已拒绝 ' + claim.rejectionsUsed + '/' + claim.rejectionsMax;
  const canDecide = claim.status === CLAIM_STATUS.active;
  const pending = (claim.proposals || []).find((item) => item.status === PROPOSAL_STATUS.pending) || null;
  return h(
    'article',
    { class: 'demand-claim', 'data-role': 'demand-claim', dataset: { claim: claim.id, status: claim.status } },
    h('div', { class: 'demand-claim__head' },
      h('span', { class: 'demand-claim__supplier', 'data-role': 'claim-supplier' }, (index + 1) + '. ' + (claim.supplierName || claim.supplierId)),
      h('span', { class: 'tag tag--' + (TONE[claim.status] || 'muted'), 'data-role': 'claim-status' },
        claim.statusLabel || CLAIM_STATUS_LABEL[claim.status] || claim.status),
      h('span', { class: 'demand-claim__quota', 'data-role': 'claim-quota' }, quotaText)),
    h('p', { class: 'demand-card__meta' }, '认领于 ' + formatCertDate(claim.claimedAt)),
    (claim.proposals || []).length
      ? h('ul', { class: 'demand-proposal-list', 'data-role': 'proposal-list' },
        ...claim.proposals.map((proposal) => proposalRow(claim, proposal, { canDecide })))
      : h('p', { class: 'demand-card__meta' }, '该企业还没有提交方案。'),
    canDecide
      ? h('div', { class: 'demand-claim__actions' },
        pending && claim.rejectionsUsed >= claim.rejectionsMax
          ? h('span', { class: 'demand-claim__hint' }, '拒绝次数已用完：只能接受方案，或结束该企业协商。')
          : null,
        h('button', {
          type: 'button',
          class: 'btn btn--sm btn--secondary',
          'data-action': 'close-claim',
          'data-claim': claim.id,
        }, '结束该企业协商（落选）'))
      : null,
  );
}

/** 0 投标空态（含可操作建议 + 修改需求入口） */
function emptyBids(canUpdate) {
  return h(
    'div',
    { class: 'demand-empty-bids', 'data-role': 'empty-bids' },
    h('p', { class: 'demand-empty-bids__title' }, '还没有企业投标'),
    h('p', { class: 'demand-empty-bids__label' }, '可能原因：'),
    h('ul', { class: 'demand-empty-bids__list' },
      h('li', null, '期望单价偏低'),
      h('li', null, '交付期太紧'),
      h('li', null, '品类较冷门')),
    h('p', { class: 'demand-empty-bids__label' }, '建议：'),
    h('ul', { class: 'demand-empty-bids__list' },
      h('li', null, '① 适当上调期望单价'),
      h('li', null, '② 延长挂单期'),
      h('li', null, '③ 检查品类与数量是否合理')),
    canUpdate
      ? h('div', { class: 'demand-card__actions' },
        h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'edit-demand' }, '修改需求'))
      : null,
  );
}

/** 需求方视角：全部 claim（最多展示 6 家，超出折叠） */
export function renderRequesterClaims(input = {}) {
  const demand = input.demand || {};
  const claims = Array.isArray(input.claims) ? input.claims : [];
  const visible = Number(input.visible) || DEMAND_LIMITS.claimsVisible;
  const expanded = input.expanded === true;
  if (!claims.length) return emptyBids(input.canUpdate);

  const shown = expanded ? claims : claims.slice(0, visible);
  const rest = claims.length - shown.length;
  return h(
    'div',
    { class: 'demand-claims', 'data-role': 'demand-claims' },
    h('p', { class: 'demand-page__hint', 'data-role': 'claims-summary' },
      '共 ' + claims.length + ' 家企业认领 · 按方案价格 / 交付期排序'),
    ...shown.map((claim, index) => claimCard(claim, index)),
    rest > 0
      ? h('button', {
        type: 'button',
        class: 'btn btn--sm btn--secondary',
        'data-action': 'toggle-claims',
      }, '还有 ' + rest + ' 家（展开）')
      : null,
  );
}

/** 供货企业视角：我的 claim + 提案历史 + 提交方案表单 */
export function renderMyClaim(input = {}) {
  const demand = input.demand || {};
  const claim = input.claim || null;
  if (!claim) {
    return h('p', { class: 'demand-page__hint', 'data-role': 'not-claimed' },
      '你还没有认领这条需求。认领后才能提交方案（多家竞争，需求方择优）。');
  }
  const canPropose = input.canPropose === true;
  const quotaText = '已用提案 ' + claim.proposalsUsed + '/' + claim.proposalsMax + ' · 需求方已拒绝 ' + claim.rejectionsUsed + '/' + claim.rejectionsMax;
  const node = h(
    'article',
    { class: 'demand-claim demand-claim--mine', 'data-role': 'my-claim', dataset: { claim: claim.id, status: claim.status } },
    h('div', { class: 'demand-claim__head' },
      h('span', { class: 'demand-claim__supplier' }, '我的认领'),
      h('span', { class: 'tag tag--' + (TONE[claim.status] || 'muted'), 'data-role': 'my-claim-status' },
        claim.statusLabel || CLAIM_STATUS_LABEL[claim.status] || claim.status),
      h('span', { class: 'demand-claim__quota', 'data-role': 'my-claim-quota' }, quotaText)),
    (claim.proposals || []).length
      ? h('ul', { class: 'demand-proposal-list', 'data-role': 'my-proposal-list' },
        ...claim.proposals.map((proposal) => proposalRow(claim, proposal, { canDecide: false })))
      : h('p', { class: 'demand-card__meta' }, '你还没有提交方案。'),
    claim.status === CLAIM_STATUS.won
      ? h('p', { class: 'demand-page__hint', 'data-role': 'won-hint' }, '你已中标：需求方接受了你的方案，接下来请填写商品信息并上传合格证明。')
      : null,
    claim.status === CLAIM_STATUS.lost
      ? h('p', { class: 'demand-page__hint', 'data-role': 'lost-hint' }, '该需求已由其他企业中标 / 或需求方结束了你的协商，未中标。')
      : null,
  );

  if (canPropose) {
    node.appendChild(h(
      'div',
      { class: 'demand-proposal-form', 'data-role': 'proposal-form' },
      h('h4', { class: 'demand-review__subtitle' },
        '提交方案（还可提交 ' + Math.max(0, claim.proposalsMax - claim.proposalsUsed) + ' 次）'),
      h('div', { class: 'demand-form__row' },
        h('label', { class: 'field' },
          h('span', { class: 'field__label' }, '方案单价（元 / ' + (demand.targetUnit || '单位') + '）'),
          h('input', { class: 'input', type: 'number', min: '0.01', step: '0.01', 'data-field': 'proposal-price', placeholder: '例如 6.20' })),
        h('label', { class: 'field' },
          h('span', { class: 'field__label' }, '可供数量'),
          h('input', { class: 'input', type: 'number', min: '1', step: '1', 'data-field': 'proposal-qty', placeholder: String(demand.targetQty || '') }))),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '交付天数'),
        h('input', { class: 'input', type: 'number', min: '1', max: String(DEMAND_LIMITS.deliveryDaysMax), step: '1', 'data-field': 'proposal-days', placeholder: '例如 7' })),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '方案说明（选填，≤' + DEMAND_LIMITS.proposalNoteMax + ' 字）'),
        h('input', { class: 'input', type: 'text', maxlength: String(DEMAND_LIMITS.proposalNoteMax), 'data-field': 'proposal-note', placeholder: '例如 稻花香2号，真空包装' })),
      h('div', { class: 'demand-form__actions' },
        h('button', { type: 'button', class: 'btn btn--md btn--primary', 'data-action': 'submit-proposal' }, '提交方案')),
    ));
  } else if (claim.status === CLAIM_STATUS.active) {
    const reason = claim.proposalsUsed >= claim.proposalsMax
      ? '提案次数已用完（' + claim.proposalsMax + '/' + claim.proposalsMax + '），不能再提交'
      : ((claim.proposals || []).some((item) => item.status === PROPOSAL_STATUS.pending)
        ? '已有待处理的方案，请等待需求方处理'
        : '当前状态不可提交方案');
    node.appendChild(h('p', { class: 'demand-page__hint', 'data-role': 'proposal-blocked' }, reason));
  }
  return node;
}

/** 其他人（C 端 / 未登录）：只给认领家数与提示 */
export function renderObserver(input = {}) {
  const subject = String(input.subject || SUBJECTS.guest);
  const count = Number(input.claimCount) || 0;
  return h('div', { class: 'demand-observer', 'data-role': 'demand-observer' },
    h('p', { class: 'demand-page__hint' }, count ? '已有 ' + count + ' 家企业认领该需求。' : '还没有企业认领该需求。'),
    h('p', { class: 'demand-page__hint' },
      subject === SUBJECTS.guest
        ? '登录供货企业账号后可认领并提交方案。'
        : '只有供货企业可以认领并提交方案；需求方负责择优。'));
}

export default { renderRequesterClaims, renderMyClaim, renderObserver };
