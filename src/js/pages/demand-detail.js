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

import { h, qs, qsa, clear } from '../core/dom.js';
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
import identityApi from '../api/identity-api.js';
import {
  CERT_OPTIONS, HARDNESS, INVOICE_TYPES, PARAM_DIRECTIONS, SETTLEMENT_METHODS, STANDARD_TYPES, TAX_RATES, TEST_METHODS,
  labelOf, normalizeEnterpriseDemand,
} from '../utils/enterprise-demand.js';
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

/** 时间戳/日期 → 本地可读文本（企业采购文件展示用） */
function fmtTs(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return '—';
  const d = new Date(n);
  const p = (x) => String(x).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
function directionText(p) {
  const dir = labelOf(PARAM_DIRECTIONS, p.direction);
  return p.direction === 'range' ? (p.min + '~' + p.max) : String(p.threshold === null || p.threshold === undefined ? '—' : p.threshold);
}
const fmtSize = (size) => { const n = Number(size) || 0; return n < 1024 ? n + ' B' : (n < 1024 * 1024 ? (Math.round(n / 1024 * 10) / 10) + ' KB' : (Math.round(n / (1024 * 1024) * 10) / 10) + ' MB'); };

/** 企业专业采购文件视图（A–F + 参数表 + 附件本地下载/预览） */
function renderEnterpriseDoc(item) {
  const edm = normalizeEnterpriseDemand(item.enterpriseDemand || {});
  const b = edm.buyer; const q = edm.quality; const ins = edm.inspection; const del = edm.delivery; const com = edm.commercial;
  const kv = (label, value) => h('p', { class: 'demand-card__meta' }, label + '：' + (value === null || value === undefined || value === '' ? '—' : value));
  const buyerSec = h('section', { class: 'ent-doc-section', 'data-role': 'ent-doc-buyer' },
    h('h3', { class: 'demand-review__subtitle' }, 'A 采购主体与合规'),
    kv('采购企业', b.enterpriseName + (item.enterpriseCertified !== false ? '（已认证企业 · 演示）' : '')),
    kv('统一社会信用代码', b.creditCode), kv('采购联系人', b.contactName + ' · ' + b.contactPhone), kv('收货地区/地址', b.region || del.region),
    kv('发票类型', b.invoiceType), kv('税率', b.taxRate === '其他' ? '其他（' + (b.taxRateNote || '未说明') + '）' : b.taxRate),
    b.taxNo ? kv('开票税号', b.taxNo) : null, b.bankInfo ? kv('开户信息', b.bankInfo) : null);
  const paramRows = (q.parameters || []).map((p, index) => h('tr', { 'data-role': 'ent-param-row', 'data-param-index': String(index), 'data-hardness': p.hardness || '' },
    h('td', null, p.name || '—'), h('td', null, labelOf(PARAM_DIRECTIONS, p.direction) || '—'), h('td', null, directionText(p)), h('td', null, p.unit || '—'), h('td', null, p.method || '—'),
    h('td', null, h('span', { class: 'tag tag--' + (p.hardness === 'hard' ? 'warning' : 'muted'), 'data-role': 'ent-param-hardness' }, labelOf(HARDNESS, p.hardness) || '—'))));
  const qualitySec = h('section', { class: 'ent-doc-section', 'data-role': 'ent-doc-quality' },
    h('h3', { class: 'demand-review__subtitle' }, 'B 物料与质量标准'),
    kv('物料牌号/型号/等级', [q.gradeNo, q.modelNo, q.materialLevel].filter(Boolean).join(' / ') || '—'),
    h('p', { class: 'demand-card__meta', 'data-role': 'ent-doc-standard' }, '执行标准：' + labelOf(STANDARD_TYPES, q.standardType) + ' ' + (q.standardNo || '—')),
    q.acceptanceNote ? kv('验收依据/封样要求', q.acceptanceNote) : null,
    h('div', { class: 'ent-table-wrap' }, h('table', { class: 'ent-param-table', 'data-role': 'ent-param-table' },
      h('thead', null, h('tr', null, h('th', null, '参数名'), h('th', null, '判定'), h('th', null, '阈值'), h('th', null, '单位'), h('th', null, '检测方法'), h('th', null, '硬性/参考'))), h('tbody', null, ...paramRows))),
    q.appearanceNote ? kv('外观/补充说明', q.appearanceNote) : null);
  const inspectionSec = h('section', { class: 'ent-doc-section', 'data-role': 'ent-doc-inspection' },
    h('h3', { class: 'demand-review__subtitle' }, 'C 检测与认证'),
    kv('检测报告/验收方式', (ins.methods || []).map((m) => labelOf(TEST_METHODS, m) + (m === 'other' && ins.otherNote ? '（' + ins.otherNote + '）' : '')).join('、') || '—'),
    ins.testItemsNote ? kv('检测项目/频次要求', ins.testItemsNote) : null,
    kv('体系/行业认证要求', (ins.certifications || []).length ? ins.certifications.map((c) => labelOf(CERT_OPTIONS, c)).join('、') : '未要求'),
    ins.certNote ? kv('认证/检测说明', ins.certNote) : null,
    h('p', { class: 'demand-page__hint' }, '说明：以上为采购方填写的检测/认证要求，不代表供应商已取得检测报告或证书；真实证书/检测须在履约时核验。'));
  const deliverySec = h('section', { class: 'ent-doc-section', 'data-role': 'ent-doc-delivery' },
    h('h3', { class: 'demand-review__subtitle' }, 'D 交付与包装'),
    kv('期望交期', del.expectedDate), kv('交付地区', del.region || b.region), kv('包装规格', del.packaging),
    del.firstOrderQty !== null ? kv('首单数量', del.firstOrderQty + ' ' + item.targetUnit) : null,
    del.monthlyQty !== null ? kv('月需求量', del.monthlyQty + ' ' + item.targetUnit) : null, del.yearlyQty !== null ? kv('年需求量', del.yearlyQty + ' ' + item.targetUnit) : null,
    del.batchPlan ? kv('分批交付计划', del.batchPlan) : null, del.transportNote ? kv('运输/温控要求', del.transportNote) : null, del.capacityNote ? kv('产能/供应稳定性说明', del.capacityNote) : null);
  const commercialSec = h('section', { class: 'ent-doc-section', 'data-role': 'ent-doc-commercial' },
    h('h3', { class: 'demand-review__subtitle' }, 'E 商务与结算'),
    kv('预算（元/' + item.targetUnit + '）', formatCents(item.targetPriceCents) + ' · ' + (com.priceTaxIncluded === true ? '含税' : com.priceTaxIncluded === false ? '不含税' : '未填口径')),
    kv('发票类型', com.invoiceType || b.invoiceType), kv('税率', com.taxRate || b.taxRate),
    kv('结算方式', labelOf(SETTLEMENT_METHODS, com.settlementMethod) + (com.settlementNote ? '（' + com.settlementNote + '）' : '')),
    kv('报价截止时间', fmtTs(com.quoteDeadline)), com.quoteValidDays !== null ? kv('报价有效期', com.quoteValidDays + ' 天') : null,
    com.warranty ? kv('质保期', com.warranty) : null, com.qualityBreachNote ? kv('质量违约/退换货要求', com.qualityBreachNote) : null,
    com.sampleNote ? kv('样品/封样要求', com.sampleNote) : null, com.longTermDays !== null ? kv('长期协议期限', com.longTermDays + ' 天（演示，成交生成治理元数据）') : null,
    com.auditEsgNote ? kv('验厂/保密/ESG 要求', com.auditEsgNote) : null);
  const attRows = (edm.attachments || []).map((a) => h('div', { class: 'ent-attach-row', 'data-role': 'ent-attachment', 'data-file-name': a.name },
    h('span', { class: 'tag tag--info' }, (a.name || '').split('.').pop().toUpperCase()),
    h('span', { class: 'ent-attach-name' }, a.name), h('span', { class: 'demand-card__meta' }, fmtSize(a.size) + (a.note ? ' · ' + a.note : '')),
    a.dataUrl ? h('a', { class: 'btn btn--sm btn--secondary', href: a.dataUrl, download: a.name, 'data-action': 'download-attachment' }, '本地下载') : null,
    a.dataUrl ? h('a', { class: 'btn btn--sm btn--ghost', href: a.dataUrl, target: '_blank', rel: 'noopener', 'data-action': 'preview-attachment' }, '本地预览/打开') : null));
  const attachmentSec = h('section', { class: 'ent-doc-section', 'data-role': 'ent-doc-attachments' },
    h('h3', { class: 'demand-review__subtitle' }, 'F 技术附件（本地演示，≤3×1MB，不上传后端）'),
    attRows.length ? h('div', { class: 'ent-attachments' }, ...attRows) : h('p', { class: 'demand-page__hint', 'data-role': 'ent-no-attachments' }, '采购方未上传技术附件。'),
    edm.attachmentNotes ? h('p', { class: 'demand-card__meta', 'data-role': 'ent-attachment-notes' }, '附件说明：' + edm.attachmentNotes) : null);
  return h('div', { class: 'ent-doc', 'data-role': 'enterprise-demand-doc' }, buyerSec, qualitySec, inspectionSec, deliverySec, commercialSec, attachmentSec);
}

/** 企业需求认领/再次响应表单：逐项硬性参数（达标/偏离+说明）+ 报价 + 交期 + 备注 */
function renderEnterpriseResponseForm(item, options = {}) {
  const mode = options.mode === 'propose' ? 'propose' : 'claim';
  const edm = normalizeEnterpriseDemand(item.enterpriseDemand || {});
  const prev = mode === 'propose' && item.myClaim ? ((item.myClaim.proposals || [])[(item.myClaim.proposals || []).length - 1] || null) : null;
  const prevResp = prev && Array.isArray(prev.qualityResponses) ? prev.qualityResponses : [];
  const params = edm.quality.parameters || [];
  const rows = [];
  params.forEach((p, index) => {
    if (p.hardness !== 'hard') return;
    const old = prevResp.find((r) => Number(r.paramIndex) === index) || null;
    rows.push(h('div', { class: 'ent-response-row', 'data-param-index': String(index), 'data-role': 'ent-response-row' },
      h('div', { class: 'ent-response-row__spec' }, h('strong', null, p.name), ' ｜ ' + labelOf(PARAM_DIRECTIONS, p.direction) + ' ' + directionText(p) + ' ' + p.unit + (p.method ? ' ｜ 方法：' + p.method : '') + ' ｜ 硬性'),
      h('select', { class: 'input', 'data-response-status': String(index) }, h('option', { value: '', selected: !old ? 'selected' : null }, '请选择响应（必填）'), h('option', { value: 'meet', selected: old && old.status === 'meet' ? 'selected' : null }, '达标'), h('option', { value: 'deviate', selected: old && old.status === 'deviate' ? 'selected' : null }, '偏离')),
      h('input', { class: 'input', type: 'text', 'data-response-note': String(index), maxlength: '100', placeholder: '偏离说明/替代值/原因（偏离必填，≤100 字/项；达标可留空）', value: old && old.note ? old.note : '' })));
  });
  const cls = classifyCategory(item.categoryId);
  const form = h('div', { class: 'demand-proposal-form ent-response-form', 'data-role': 'enterprise-response-form', 'data-mode': mode },
    h('h4', { class: 'demand-review__subtitle' }, mode === 'claim' ? '企业认领响应（逐项硬性参数 + 报价 + 交期）' : '再次提交企业响应方案'),
    h('p', { class: 'demand-page__hint' }, '仅已认证且具备供货资质的企业可提交；对下列每条硬性参数响应「达标 / 偏离」，偏离必须说明替代值/原因（≤100 字/项）；报价为元/' + item.targetUnit + '，交期 1–365 天。参考参数无需响应。'),
    ...rows,
    h('div', { class: 'demand-form__row' },
      h('label', { class: 'field' }, h('span', { class: 'field__label' }, '报价（元 / ' + item.targetUnit + '，' + (edm.commercial.priceTaxIncluded === true ? '含税' : edm.commercial.priceTaxIncluded === false ? '不含税' : '口径以需求方设置') + '）*'), h('input', { class: 'input', type: 'number', min: '0.01', step: '0.01', 'data-field': 'ent-claim-price', placeholder: '例如 28.00' })),
      h('label', { class: 'field' }, h('span', { class: 'field__label' }, '交期（天，1–365）*'), h('input', { class: 'input', type: 'number', min: '1', max: '365', step: '1', 'data-field': 'ent-claim-days', placeholder: '例如 10' }))),
    h('div', { class: 'demand-form__row' },
      h('label', { class: 'field' }, h('span', { class: 'field__label' }, '质保/备注/方案说明（选填，≤100 字）'), h('input', { class: 'input', type: 'text', maxlength: '100', 'data-field': 'ent-claim-note', placeholder: '质保、包装、供货方案等简述' })),
      h('label', { class: 'field' }, h('span', { class: 'field__label' }, '质保期（选填，≤30 字）'), h('input', { class: 'input', type: 'text', maxlength: '30', 'data-field': 'ent-claim-warranty', placeholder: '例如 12 个月' }))),
    cls.essential ? h('label', { class: 'field' }, h('span', { class: 'field__label' }, '成本单价（元 / ' + item.targetUnit + '）· 必需品公开成本必填（治理规则）'), h('input', { class: 'input', type: 'number', min: '0', step: '0.01', 'data-field': 'ent-claim-cost', placeholder: '生活必需品需公开成本单价' })) : null,
    h('div', { class: 'demand-form__actions' },
      h('button', { type: 'button', class: 'btn btn--md btn--primary', 'data-action': mode === 'claim' ? 'enterprise-claim' : 'enterprise-propose' }, mode === 'claim' ? '认领并提交响应报价' : '提交响应方案')));
  return form;
}

function readEnterpriseResponsePayload(form, item) {
  const responses = [];
  qsa('[data-response-status]', form).forEach((sel) => {
    const idx = Number(sel.dataset.responseStatus);
    const note = qs('[data-response-note="' + idx + '"]', form);
    responses.push({ paramIndex: idx, status: sel.value, note: note ? String(note.value || '').trim() : '' });
  });
  const payload = { qualityResponses: responses, priceCents: yuanToCents(valueOf(form, 'ent-claim-price')), qty: item.targetQty, deliveryDays: Number(valueOf(form, 'ent-claim-days')), note: valueOf(form, 'ent-claim-note'), warranty: valueOf(form, 'ent-claim-warranty') };
  const cost = valueOf(form, 'ent-claim-cost');
  if (cost !== '') payload.costCents = yuanToCents(cost);
  return payload;
}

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
    body.appendChild(h('span', { class: 'tag tag--' + (item.demandType === 'enterprise' ? 'info' : 'muted'), 'data-role': 'demand-type-badge' }, item.demandType === 'enterprise' ? '企业采购' : '个人需求'));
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
    if (item.demandType === 'enterprise' && item.enterpriseDemand) body.appendChild(renderEnterpriseDoc(item));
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
    if (item.canClaim && item.demandType !== 'enterprise') {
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
    if (item.demandType === 'enterprise') {
      if (item.subject !== SUBJECTS.supply) {
        bidsBody.appendChild(proposals.renderObserver({ subject: item.subject, claimCount: item.claimCount }));
        bidsBody.appendChild(h('p', { class: 'demand-page__hint', 'data-role': 'ent-claim-role-hint' }, '企业采购需求仅已认证、具备供货资质的企业供货方可认领并逐项响应硬性质量参数。当前身份不可认领；个人身份不可认领，请切换为已认证企业供货方。'));
        return;
      }
      if (item.myClaim) bidsBody.appendChild(proposals.renderMyClaim({ demand: item, claim: item.myClaim, canPropose: false }));
      if (item.certCheck && item.certCheck.ok === false) {
        bidsBody.appendChild(h('p', { class: 'demand-card__nudge', 'data-role': 'ent-cert-missing' },
          '⚠ 需求方要求认证：' + item.certCheck.required.map((c) => labelOf(CERT_OPTIONS, c)).join('、') + '；当前企业档案未具备：' + item.certCheck.missing.map((c) => labelOf(CERT_OPTIONS, c)).join('、') + '（演示按企业认证档案声明校验，提交将被拒绝）'));
      }
      if (!item.myClaim && item.canClaim) bidsBody.appendChild(renderEnterpriseResponseForm(item, { mode: 'claim' }));
      else if (item.myClaim && item.canPropose) bidsBody.appendChild(renderEnterpriseResponseForm(item, { mode: 'propose' }));
      else if (item.myClaim && item.myClaim.status === 'active' && !item.canPropose) {
        bidsBody.appendChild(h('p', { class: 'demand-page__hint', 'data-role': 'ent-response-blocked' }, '已有待处理方案或提案/拒绝机会已用完，暂不能提交新响应；可等待需求方处理。'));
      }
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
    const entResponseBtn = target.closest('[data-action="enterprise-claim"], [data-action="enterprise-propose"]');
    if (entResponseBtn) {
      const form = entResponseBtn.closest('[data-role="enterprise-response-form"]');
      if (!form) return;
      const payload = readEnterpriseResponsePayload(form, state.demand);
      if (!Number.isFinite(payload.priceCents) || payload.priceCents <= 0) { toast.error('请填写正确的报价（元/单位，最多两位小数）'); return; }
      const isClaim = entResponseBtn.dataset.action === 'enterprise-claim';
      const result = isClaim ? await bountyApi.claimBounty(id, payload) : await bountyApi.submitProposal(id, payload);
      if (disposed) return;
      if (!result.ok) { toast.error(result.error.message); return; }
      toast.success(isClaim ? '已认领并提交响应报价，等待需求方处理' : '响应方案已提交，等待需求方处理');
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
