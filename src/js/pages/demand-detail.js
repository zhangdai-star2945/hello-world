/**
 * 需求详情（D2 协商 + D3 生成商品与合规审核）
 * 路由 #/demand/:id
 * ------------------------------------------------------------------
 * 按「角色 × 状态」显示操作区（矩阵见 docs/34 §五）：
 *   · 供货企业：认领 → 提交方案（最多 3 次）→ 中标后填写商品 / 打回后重提证明
 *   · 需求方：看所有企业提案（按价格/交付期排序）→ 接受 / 拒绝（各 3 次机会）→ 结束某家协商
 *   · 其他人：只读（认领家数 + 提示）
 * 事件一律在页面根委托一次；数据全部走 bounty-api / bounty-product-api。
 */

import { h, qs, clear } from '../core/dom.js';
import api from '../api/mock-api.js';
import bountyApi from '../api/bounty-api.js';
import bountyProductApi from '../api/bounty-product-api.js';
import emptyState from '../components/empty-state.js';
import toast from '../components/toast.js';
import modal from '../components/modal.js';
import institutionPicker from '../components/institution-picker.js';
import proposals from '../components/demand-proposals.js';
import productPanel from '../components/demand-product-panel.js';
import { formatCents } from '../core/money.js';
import { formatDate } from './demands.js';
import { classifyCategory, getDemandMeta, getReferencePrice } from '../api/governance-api.js';
import {
  CLAIM_STATUS_LABEL,
  DEMAND_LIMITS,
  DEMAND_STATUS,
  DEMO_REVIEWER_NOTE,
  SUBJECTS,
} from '../core/demand-bounty.js';

const ACTION_LABEL = {
  created: '发布需求悬赏单',
  claimed: '供货企业认领',
  proposed: '企业提交方案',
  'proposal-accepted': '需求方接受方案',
  'proposal-rejected': '需求方拒绝方案',
  'claim-closed': '需求方结束某家企业的协商',
  agreed: '双方敲定',
  'product-generated': '生成需求商品',
  'cert-resubmitted': '重新提交合格证明',
  'review-passed': '平台合规审核通过，商品上架',
  'review-rejected': '平台合规审核打回',
  'review-rejected-final': '平台合规审核最终不通过，商品作废',
  updated: '发起方修改需求',
  canceled: '发起方取消',
  expired: '超过有效期自动关闭',
};

const yuanToCents = (text) => {
  const raw = String(text || '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) return NaN;
  return Math.round(Number(raw) * 100);
};
const dateToTs = (text) => {
  const raw = String(text || '').trim();
  if (!raw) return 0;
  return new Date(raw + 'T00:00:00').getTime();
};
const valueOf = (root, field) => {
  const node = qs('[data-field="' + field + '"]', root);
  return node ? String(node.value || '') : '';
};

export function render() {
  return h(
    'div',
    { class: 'page__content demand-detail-page' },
    h(
      'section',
      { class: 'card', 'data-role': 'demand-detail' },
      h('div', { class: 'section__head' }, h('h1', { class: 'section__title' }, '需求详情')),
      h('div', { 'data-role': 'demand-body' }, h('div', { class: 'skeleton skeleton--row' })),
    ),
    h(
      'section',
      { class: 'card', 'data-role': 'demand-bids-card', hidden: true },
      h('div', { class: 'section__head' },
        h('h2', { class: 'section__title' }, '认领与提案'),
        h('span', { class: 'demand-card__meta', 'data-role': 'bids-count' }, '—')),
      h('div', { 'data-role': 'bids-body' }),
    ),
    h(
      'section',
      { class: 'card', 'data-role': 'demand-product-card', hidden: true },
      h('div', { class: 'section__head' },
        h('h2', { class: 'section__title' }, '商品与合规审核'),
        h('span', { class: 'demand-card__meta', 'data-role': 'reviewer-note' }, DEMO_REVIEWER_NOTE)),
      h('div', { 'data-role': 'product-body' }),
    ),
    h(
      'section',
      { class: 'card', 'data-role': 'demand-timeline-card', hidden: true },
      h('div', { class: 'section__head' }, h('h2', { class: 'section__title' }, '时间线')),
      h('div', { 'data-role': 'timeline-body' }),
    ),
  );
}

export function mount(el, params = {}) {
  let disposed = false;
  const body = qs('[data-role="demand-body"]', el);
  const bidsCard = qs('[data-role="demand-bids-card"]', el);
  const bidsBody = qs('[data-role="bids-body"]', el);
  const productCard = qs('[data-role="demand-product-card"]', el);
  const productBody = qs('[data-role="product-body"]', el);
  const timelineCard = qs('[data-role="demand-timeline-card"]', el);
  const timelineBody = qs('[data-role="timeline-body"]', el);
  const id = (params && params.id) || (params && params.params && params.params.id) || '';
  const state = { demand: null, product: null, productData: null, categories: [], expanded: false, editing: false };

  const loadCategories = async () => {
    const result = await api.getCategories();
    if (disposed || !result.ok) return;
    const list = Array.isArray(result.data) ? result.data : ((result.data && result.data.list) || []);
    state.categories = list;
  };

  const paintHeader = () => {
    const item = state.demand;
    clear(body);
    body.appendChild(h('h2', { class: 'demand-card__title', 'data-role': 'demand-title' }, item.title));
    body.appendChild(h('span', {
      class: 'tag tag--' + (item.expired ? 'muted' : item.status === DEMAND_STATUS.agreed || item.status === DEMAND_STATUS.listed ? 'success' : 'info'),
      'data-role': 'demand-status',
    }, item.displayStatusLabel));
    if (item.description) body.appendChild(h('p', { class: 'demand-card__meta' }, item.description));
    body.appendChild(h('p', { class: 'demand-card__nums' },
      '需求 ' + item.targetQty + ' ' + item.targetUnit + ' · 期望单价 ' + formatCents(item.targetPriceCents) + ' / ' + item.targetUnit));
    body.appendChild(h('p', { class: 'demand-card__meta' },
      '交付期 ' + formatDate(item.deliveryDeadline) + (item.region ? ' · ' + item.region : '')));
    body.appendChild(h('p', { class: 'demand-card__meta' },
      '分类：' + (item.categoryName || item.categoryId) + ' · 有效期至 ' + formatDate(item.expiresAt)
      + (item.requesterName ? ' · 发起方 ' + item.requesterName : '')));
    body.appendChild(governanceHint(item));
    body.appendChild(h('p', { class: 'demand-card__meta', 'data-role': 'demand-claim-summary' },
      item.claimCount ? '已有 ' + item.claimCount + ' 家企业认领 / 投标' : '还没有企业认领'));

    const accepted = item.acceptedProposal;
    if (accepted) {
      body.appendChild(h('p', { class: 'demand-card__win', 'data-role': 'accepted-proposal' },
        '已达成：' + (accepted.supplierName || accepted.supplierId)
        + ' · ' + formatCents(accepted.priceCents) + ' / ' + item.targetUnit
        + ' × ' + accepted.qty + ' · 交付 ' + accepted.deliveryDays + ' 天'));
    }

    const actions = h('div', { class: 'demand-card__actions' });
    if (item.canClaim) {
      actions.appendChild(h('button', { type: 'button', class: 'btn btn--primary', 'data-action': 'claim', 'data-id': item.id }, '认领这个需求'));
    }
    if (item.canCancel) {
      actions.appendChild(h('button', { type: 'button', class: 'btn btn--secondary', 'data-action': 'cancel', 'data-id': item.id }, '取消需求'));
    }
    if (item.myClaim) {
      actions.appendChild(h('span', { class: 'demand-card__meta', 'data-role': 'my-claim-badge' },
        '我的协商状态：' + (CLAIM_STATUS_LABEL[item.myClaim.status] || item.myClaim.status)));
    }
    if (actions.children.length) body.appendChild(actions);
  };

  /** 治理提示（参考价/费率/长期协议/价格标记；全部本地演示口径；参考价为 categoryId+unit 粗粒度） */
  function governanceHint(item) {
    const cls = classifyCategory(item.categoryId);
    const meta = getDemandMeta(item.id);
    const ref = getReferencePrice({ categoryId: item.categoryId, unit: item.targetUnit });
    const lines = [];
    lines.push(cls.essential
      ? '治理：必需品 · 0 服务费（供应商提案须公开成本单价：成本≤报价，毛利率≤15%；不设用户限购）'
      : '治理：非必需 · 服务费按单笔成交额阶梯（<¥2,000 0bp；¥2,000–1万 30bp；1万–5万 50bp；≥5万 20bp；单笔封顶¥500、企业年度封顶¥2万，演示）');
    if (meta && meta.longTerm) lines.push('长期协议：已勾选（30 天锁量锁价；非必需费率 20bp，必需品 0；演示协议，不构成真实合同）');
    if (ref) {
      lines.push('参考价：' + formatCents(ref.priceCents) + ' / ' + item.targetUnit + '（近 ' + ref.windowDays + ' 天同品类同单位最低成交价，样本 ' + ref.sampleCount + ' 笔；按 categoryId+unit 粗粒度，暂未细分 SKU）');
      if (item.targetPriceCents * 10000 > ref.priceCents * 10500) lines.push('⚠ 期望价高于参考价 5% 以上（highPrice 提示，不拒绝）');
      if (item.targetPriceCents * 10000 < ref.priceCents * 8000) lines.push('⚠ 期望价低于参考价 20% 以上（abnormalLow：相关提案将进入异常复核队列）');
    } else {
      lines.push('参考价：暂无近 30 天同品类同单位成交历史（冷启动，不做价格标记）');
    }
    return h('div', { class: 'demand-governance-hint', 'data-role': 'demand-governance-hint' }, ...lines.map((text) => h('p', { class: 'demand-card__meta gov-hint__line' }, text)));
  }

  /** 提案表单追加「成本单价」可选输入（必需品必填；非必需可留空，旧流程不受影响） */
  function decorateProposalForm(item) {
    const form = qs('[data-role="proposal-form"]', bidsBody);
    if (!form) return;
    const cls = classifyCategory(item.categoryId);
    const actions = qs('.demand-form__actions', form);
    const field = h('label', { class: 'field', 'data-role': 'governance-cost-field' },
      h('span', { class: 'field__label' }, '成本单价（元 / ' + item.targetUnit + '）' + (cls.essential ? ' · 必需品必填（公开成本）' : ' · 选填（演示）')),
      h('input', { class: 'input', type: 'number', min: '0', step: '0.01', 'data-field': 'proposal-cost', placeholder: cls.essential ? '生活必需品需公开成本单价，例如 3.00' : '非必需可留空' }),
      h('span', { class: 'demand-page__hint gov-cost-hint' }, cls.essential
        ? '治理规则：生活必需品需公开成本单价（必填）；报价不得低于成本，毛利率不得超过 15%（示例档，可配置）。'
        : '非必需品类不强制公开成本、不受毛利上限约束；成本仅作演示记录。'));
    if (actions && actions.parentNode) actions.parentNode.insertBefore(field, actions);
    else form.appendChild(field);
  }

  const paintBids = () => {
    const item = state.demand;
    if (!bidsCard || !bidsBody) return;
    clear(bidsBody);
    bidsCard.hidden = false;
    const countNode = qs('[data-role="bids-count"]', bidsCard);
    if (countNode) countNode.textContent = item.claimCount ? item.claimCount + ' 家' : '0 家';

    if (item.isRequester && state.editing) {
      bidsBody.appendChild(editForm(item));
      return;
    }
    if (item.isRequester) {
      bidsBody.appendChild(proposals.renderRequesterClaims({
        demand: item,
        claims: item.claims,
        visible: item.claimsVisible || DEMAND_LIMITS.claimsVisible,
        expanded: state.expanded,
        canUpdate: item.canUpdate,
      }));
      return;
    }
    if (item.subject === SUBJECTS.supply) {
      bidsBody.appendChild(proposals.renderMyClaim({
        demand: item,
        claim: item.myClaim,
        canPropose: item.canPropose,
      }));
      decorateProposalForm(item);
      return;
    }
    bidsBody.appendChild(proposals.renderObserver({ subject: item.subject, claimCount: item.claimCount }));
  };

  /** 0 投标空态里的「修改需求」表单 */
  function editForm(item) {
    return h(
      'div',
      { class: 'demand-edit-form', 'data-role': 'edit-form' },
      h('h3', { class: 'section__title' }, '修改需求'),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '期望单价（元 / ' + item.targetUnit + '）'),
        h('input', { class: 'input', type: 'number', min: '0.01', step: '0.01', 'data-field': 'edit-price', value: String((Number(item.targetPriceCents) || 0) / 100) })),
      h('div', { class: 'demand-form__row' },
        h('label', { class: 'field' },
          h('span', { class: 'field__label' }, '期望交付日期'),
          h('input', { class: 'input', type: 'date', 'data-field': 'edit-deadline', value: item.deliveryDeadline ? formatDate(item.deliveryDeadline) : '' })),
        h('label', { class: 'field' },
          h('span', { class: 'field__label' }, '延长挂单期（天）'),
          h('select', { class: 'input', 'data-field': 'edit-extend' },
            h('option', { value: '0' }, '不延长'),
            ...[7, 14, 30].map((days) => h('option', { value: String(days) }, '延长 ' + days + ' 天'))))),
      h('div', { class: 'demand-form__actions' },
        h('button', { type: 'button', class: 'btn btn--md btn--primary', 'data-action': 'save-demand' }, '保存修改'),
        h('button', { type: 'button', class: 'btn btn--md btn--secondary', 'data-action': 'cancel-edit' }, '取消')),
    );
  }

  const paintProduct = () => {
    if (!productCard || !productBody) return;
    clear(productBody);
    const item = state.demand;
    const data = state.productData;
    const node = productPanel.render({
      demand: item,
      product: data && data.product ? data.product : null,
      acceptedProposal: (data && data.acceptedProposal) || item.acceptedProposal || null,
      categories: state.categories,
      canGenerate: Boolean(data && data.canGenerate),
      canResubmit: Boolean(data && data.canResubmit),
      isRequester: Boolean(item.isRequester),
      isWinningSupplier: Boolean(data && data.isWinningSupplier),
      isReviewer: Boolean(data && data.isReviewer),
      reviewerNote: DEMO_REVIEWER_NOTE,
    });
    productCard.hidden = !node;
    if (node) productBody.appendChild(node);
  };

  const paintTimeline = () => {
    if (!timelineCard || !timelineBody) return;
    clear(timelineBody);
    const list = Array.isArray(state.demand.timeline) ? state.demand.timeline : [];
    if (!list.length) {
      timelineCard.hidden = true;
      return;
    }
    timelineCard.hidden = false;
    timelineBody.appendChild(h('ul', { class: 'demand-timeline', 'data-role': 'demand-timeline' },
      ...list.slice().reverse().map((entry) => h('li', { class: 'demand-timeline__item' },
        h('span', { class: 'demand-timeline__time' }, formatDate(entry.at)),
        h('span', null, ACTION_LABEL[entry.action] || entry.action)))));
  };

  const paint = () => {
    if (!state.demand) return;
    paintHeader();
    paintBids();
    paintProduct();
    paintTimeline();
  };

  const load = async () => {
    const result = await bountyApi.getBounty(id);
    if (disposed || !body) return;
    if (!result.ok) {
      clear(body);
      body.appendChild(emptyState.render({ icon: '📭', title: '需求不存在', desc: result.error.message }));
      return;
    }
    state.demand = result.data.demand;
    state.productData = null;
    const status = state.demand.status;
    const wantsProduct = [DEMAND_STATUS.agreed, DEMAND_STATUS.pendingCert, DEMAND_STATUS.listed, DEMAND_STATUS.rejected].indexOf(status) >= 0;
    if (wantsProduct && !state.categories.length) await loadCategories();
    if (wantsProduct) {
      const productResult = await bountyProductApi.getDemandProduct(id);
      if (disposed) return;
      if (productResult.ok) state.productData = productResult.data;
    }
    if (disposed) return;
    paint();
  };

  /* ---------------- 商品草稿读取（生成 / 重提共用） ---------------- */
  const readProductDraft = () => {
    const form = qs('[data-role="demand-product-form"]', el);
    if (!form) return null;
    const issuerNode = qs('[data-role="institution-picker"]', form);
    return {
      title: valueOf(form, 'p-title'),
      categoryId: valueOf(form, 'p-category'),
      priceCents: yuanToCents(valueOf(form, 'p-price')),
      standardCode: valueOf(form, 'p-standard'),
      lotNo: valueOf(form, 'p-lot'),
      producedAt: dateToTs(valueOf(form, 'p-produced')),
      cert: {
        certNo: valueOf(form, 'p-cert-no'),
        issuer: issuerNode ? institutionPicker.readIssuer(issuerNode) : '',
        issuedAt: dateToTs(valueOf(form, 'p-issued')),
        validUntil: dateToTs(valueOf(form, 'p-valid')),
        conclusion: valueOf(form, 'p-conclusion'),
        fileName: valueOf(form, 'p-file'),
        uploadedAt: Date.now(),
      },
    };
  };

  /* ---------------- 事件 ---------------- */
  const onClick = async (event) => {
    const target = event.target;
    const claimButton = target.closest('[data-action="claim"]');
    if (claimButton) {
      const result = await bountyApi.claimBounty(claimButton.dataset.id);
      if (disposed) return;
      if (!result.ok) return toast.error(result.error.message);
      toast.success('认领成功，可提交方案（多家竞争，需求方择优）');
      return load();
    }
    const cancelButton = target.closest('[data-action="cancel"]');
    if (cancelButton) {
      const confirmed = await modal.confirm({ title: '确认取消这条需求？', confirmText: '取消需求', cancelText: '再想想' });
      if (disposed || !confirmed) return;
      const result = await bountyApi.cancelBounty(cancelButton.dataset.id);
      if (disposed) return;
      if (!result.ok) return toast.error(result.error.message);
      toast.success('需求已取消');
      return load();
    }
    const submitProposal = target.closest('[data-action="submit-proposal"]');
    if (submitProposal) {
      const costRaw = valueOf(el, 'proposal-cost');
      const result = await bountyApi.submitProposal(id, {
        priceCents: yuanToCents(valueOf(el, 'proposal-price')),
        qty: Number(valueOf(el, 'proposal-qty')),
        deliveryDays: Number(valueOf(el, 'proposal-days')),
        note: valueOf(el, 'proposal-note'),
        costCents: costRaw === '' || costRaw === null || costRaw === undefined ? undefined : yuanToCents(costRaw),
      });
      if (disposed) return;
      if (!result.ok) return toast.error(result.error.message);
      toast.success('方案已提交，等待需求方处理（还可提交 ' + result.data.proposalLeft + ' 次）');
      return load();
    }
    const accept = target.closest('[data-action="accept"]');
    if (accept) {
      const confirmed = await modal.confirm({
        title: '接受该方案？其余企业会自动落选，悬赏单进入「已达成」',
        confirmText: '接受方案',
        cancelText: '再想想',
      });
      if (disposed || !confirmed) return;
      const result = await bountyApi.acceptProposal(id, accept.dataset.proposal);
      if (disposed) return;
      if (!result.ok) return toast.error(result.error.message);
      toast.success('已达成，接下来由中标企业生成商品');
      return load();
    }
    const reject = target.closest('[data-action="reject"]');
    if (reject) {
      const row = reject.closest('.demand-proposal');
      const noteNode = row ? qs('[data-field="reject-note"]', row) : null;
      const result = await bountyApi.rejectProposal(id, reject.dataset.proposal, noteNode ? noteNode.value : '');
      if (disposed) return;
      if (!result.ok) return toast.error(result.error.message);
      toast.success(result.data.claimClosed ? '已拒绝；该企业机会用尽，协商自动结束' : '已拒绝该方案，企业可重新提交');
      return load();
    }
    const closeClaim = target.closest('[data-action="close-claim"]');
    if (closeClaim) {
      const confirmed = await modal.confirm({
        title: '结束该企业的协商？该企业将落选，不能再提交方案',
        confirmText: '结束协商',
        cancelText: '再想想',
      });
      if (disposed || !confirmed) return;
      const result = await bountyApi.closeClaim(id, closeClaim.dataset.claim);
      if (disposed) return;
      if (!result.ok) return toast.error(result.error.message);
      toast.success('已结束该企业的协商');
      return load();
    }
    if (target.closest('[data-action="toggle-claims"]')) {
      state.expanded = !state.expanded;
      return paintBids();
    }
    if (target.closest('[data-action="edit-demand"]')) {
      state.editing = true;
      return paintBids();
    }
    if (target.closest('[data-action="cancel-edit"]')) {
      state.editing = false;
      return paintBids();
    }
    if (target.closest('[data-action="save-demand"]')) {
      const extendNode = qs('[data-field="edit-extend"]', el);
      const result = await bountyApi.updateBounty(id, {
        targetPriceCents: yuanToCents(valueOf(el, 'edit-price')),
        deliveryDeadline: dateToTs(valueOf(el, 'edit-deadline')) || null,
        extendDays: extendNode ? Number(extendNode.value) || 0 : 0,
      });
      if (disposed) return;
      if (!result.ok) return toast.error(result.error.message);
      toast.success('需求已修改');
      state.editing = false;
      return load();
    }
    const generate = target.closest('[data-action="generate-product"]');
    if (generate) {
      const draft = readProductDraft();
      if (!draft) return toast.error('表单未就绪');
      const result = await bountyProductApi.generateProduct(id, draft);
      if (disposed) return;
      if (!result.ok) return toast.error(result.error.message);
      toast.success('商品已生成，待平台合规审核（审核通过才上架可售）');
      return load();
    }
    const resubmit = target.closest('[data-action="resubmit-cert"]');
    if (resubmit) {
      const draft = readProductDraft();
      if (!draft) return toast.error('表单未就绪');
      const result = await bountyProductApi.resubmitCert(id, draft);
      if (disposed) return;
      if (!result.ok) return toast.error(result.error.message);
      toast.success('已重新提交（第 ' + result.data.attempt + ' 次），待平台复核');
      return load();
    }
    // —— 检测机构可搜索下拉：选中 / 选其他 / 清除 ——
    const pickerHost = target.closest('[data-role="institution-picker"]');
    if (pickerHost) {
      const pick = target.closest('[data-action="inst-pick"]');
      const pickCustom = target.closest('[data-action="inst-pick-custom"]');
      const clearButton = target.closest('[data-action="inst-clear"]');
      if (pick) return institutionPicker.selectInstitution(pickerHost, pick.dataset.name || '');
      if (pickCustom) return institutionPicker.selectCustom(pickerHost);
      if (clearButton) return institutionPicker.clearPicker(pickerHost);
    }
    return institutionPicker.closeAll(el);
  };

  const onInput = (event) => {
    const pickerInput = event.target.closest('[data-field="cert-issuer"]');
    if (!pickerInput) return;
    const root = pickerInput.closest('[data-role="institution-picker"]');
    if (root) institutionPicker.handleInput(root);
  };

  const onKeydown = (event) => {
    const root = event.target.closest('[data-role="institution-picker"]');
    if (!root) return;
    institutionPicker.handleKeydown(root, event);
  };

  el.addEventListener('click', onClick);
  el.addEventListener('input', onInput);
  el.addEventListener('keydown', onKeydown);
  load();
  return () => {
    disposed = true;
    el.removeEventListener('click', onClick);
    el.removeEventListener('input', onInput);
    el.removeEventListener('keydown', onKeydown);
  };
}

export default { render, mount };
