/**
 * 需求悬赏单 · D3 商品与合规审核面板（纯渲染，事件由页面委托）
 * ------------------------------------------------------------------
 * 三块内容按状态自动切换：
 *   ① agreed + 中标企业 → 「填写商品并生成」（标题 / 分类 / 售价 / 执行标准号 / 批次 / 合格证明）
 *   ② 已生成商品 → 商品状态摘要 + 系统自动检查结果 + 审核留痕（3 次提交机会）
 *   ③ pending-cert + 中标企业 → 「修改证明并重新提交」（打回后改，共 3 次机会）
 *
 * 检测机构必须用「可搜索下拉」组件（components/institution-picker.js，47 家名单）。
 * 顶层不访问 window / document（经 core/dom.js 创建节点）。
 */

import { h } from '../core/dom.js';
import { formatCents } from '../core/money.js';
import { formatCertDate } from '../core/domain.js';
import institutionPicker from './institution-picker.js';
import listingImageUpload from './listing-image-upload.js';
import { DEMAND_LIMITS, DEMAND_PRODUCT_STATUS } from '../core/demand-bounty.js';
import { taxIncludedLabel } from '../core/listing-media.js';

const DATE_OF = (ms) => {
  const value = Number(ms);
  if (!Number.isFinite(value) || value <= 0) return '';
  const d = new Date(value);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
};

/** 表单字段集合（生成商品 / 重新提交证明复用同一套） */
function formFields({ product, categories, mode }) {
  const cert = (product && product.cert) || {};
  const lot = (product && product.lot) || {};
  const categoryId = product ? product.categoryId : '';
  const select = h('select', { class: 'input', 'data-field': 'p-category' },
    h('option', { value: '' }, '请选择分类'),
    ...(Array.isArray(categories) ? categories : []).map((item) => h('option', {
      value: item.id,
      selected: item.id === categoryId ? 'selected' : null,
    }, item.name)));
  return [
    h('label', { class: 'field' },
      h('span', { class: 'field__label' }, '商品标题'),
      h('input', {
        class: 'input',
        type: 'text',
        'data-field': 'p-title',
        maxlength: String(DEMAND_LIMITS.productTitleMax),
        value: product ? product.title : '',
        placeholder: '例如 五常大米 稻花香2号 5kg',
      })),
    h('label', { class: 'field' },
      h('span', { class: 'field__label' }, '商品分类'),
      select),
    h('div', { class: 'demand-form__row' },
      h('div', { class: 'field' },
        h('span', { class: 'field__label' }, '售价（元 / 单位）'),
        h('div', { class: 'price-tax-row' },
          h('input', {
            class: 'input',
            type: 'number',
            min: '0.01',
            step: '0.01',
            'data-field': 'p-price',
            value: product ? String((Number(product.priceCents) || 0) / 100) : '',
            placeholder: '例如 36.80',
          }),
          // 含税选择框紧邻售价：仅企业声明与展示，不改变价格数值、不重算税费；新建默认不含税（不勾选）
          h('label', { class: 'tax-toggle tax-toggle--inline', 'data-role': 'tax-toggle' },
            h('input', { type: 'checkbox', 'data-field': 'p-tax', 'data-role': 'tax-included-checkbox', checked: product && product.taxIncluded === true ? true : null }),
            h('span', null, '含税'))),
        h('span', { class: 'tax-inline-hint' }, '含税仅为商家声明与展示，不改变售价、不重算税费；新建默认不含税（旧商品未标注）。')),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '执行标准号'),
        h('input', {
          class: 'input',
          type: 'text',
          'data-field': 'p-standard',
          maxlength: String(DEMAND_LIMITS.standardCodeMax),
          value: product ? product.standardCode || '' : '',
          placeholder: '例如 GB/T 1354',
        }))),
    h('div', { class: 'field listing-media-field' },
      h('span', { class: 'field__label' }, '商品图片（选填，最多 6 张；仅本机保存，不上传云端）'),
      listingImageUpload.render({ name: 'product' })),
    h('label', { class: 'field' },
      h('span', { class: 'field__label' }, '批次货号'),
      h('input', {
        class: 'input',
        type: 'text',
        'data-field': 'p-lot',
        maxlength: '32',
        value: lot.lotNo || '',
        placeholder: '例如 20261213-A1',
      })),
    h('div', { class: 'demand-form__row' },
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '生产日期'),
        h('input', { class: 'input', type: 'date', 'data-field': 'p-produced', value: DATE_OF(lot.producedAt) })),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '证明签发日期'),
        h('input', { class: 'input', type: 'date', 'data-field': 'p-issued', value: DATE_OF(cert.issuedAt) }))),
    h('div', { class: 'demand-form__row' },
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '证明有效期至'),
        h('input', { class: 'input', type: 'date', 'data-field': 'p-valid', value: DATE_OF(cert.validUntil) })),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '证明编号'),
        h('input', {
          class: 'input',
          type: 'text',
          'data-field': 'p-cert-no',
          maxlength: '40',
          value: cert.certNo || '',
          placeholder: '例如 WJ20261213001',
        }))),
    // 检测机构：必须用可搜索下拉（47 家名单 + 「其他」手填）
    institutionPicker.render({ value: cert.issuer || '', label: '检测机构' }),
    h('div', { class: 'demand-form__row' },
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '证明文件名'),
        h('input', {
          class: 'input',
          type: 'text',
          'data-field': 'p-file',
          maxlength: '120',
          value: cert.fileName || '',
          placeholder: '例如 检验报告.pdf',
        })),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '检测结论'),
        h('input', {
          class: 'input',
          type: 'text',
          'data-field': 'p-conclusion',
          maxlength: '20',
          value: cert.conclusion || '合格',
          placeholder: '合格',
        }))),
    h('p', { class: 'demand-page__hint' },
      mode === 'resubmit'
        ? '修改后重新提交会占用一次提交机会（共 ' + DEMAND_LIMITS.certAttemptsMax + ' 次，含首次提交）。'
        : '提交后商品进入「待合规审核」，审核通过才会上架可售；证明只保存结构化信息与文件名，不上传文件内容。'),
  ];
}

function formShell({ product, categories, mode, action, submitText, extraFields }) {
  return h(
    'div',
    { class: 'demand-product-form', 'data-role': 'demand-product-form', dataset: { mode } },
    h('h3', { class: 'section__title' }, mode === 'resubmit' ? '修改合格证明并重新提交' : '填写商品信息（成交后生成商品）'),
    ...formFields({ product, categories, mode }),
    ...(Array.isArray(extraFields) ? extraFields : []),
    h('div', { class: 'demand-form__actions' },
      h('button', { type: 'button', class: 'btn btn--md btn--primary', 'data-action': action }, submitText)),
  );
}

/** 审核留痕时间线 */
function reviewHistoryNode(product) {
  const history = Array.isArray(product.reviewHistory) ? product.reviewHistory : [];
  if (!history.length) return null;
  return h(
    'div',
    { class: 'demand-review__history' },
    h('h4', { class: 'demand-review__subtitle' }, '审核 / 提交记录'),
    h('ul', { class: 'demand-timeline', 'data-role': 'review-history' },
      ...history.slice().reverse().map((entry) => h('li', { class: 'demand-timeline__item' },
        h('span', { class: 'demand-timeline__time' }, formatCertDate(entry.at)),
        h('span', null,
          (entry.action === 'passed' ? '✓ 审核通过'
            : entry.action === 'rejected' ? '✗ 审核打回'
              : '↑ 提交证明') + (entry.note ? '：' + entry.note : ''))))),
  );
}

/** 系统自动检查结果 */
function autoCheckNode(product) {
  const auto = product.autoCheck || { ok: false, items: [] };
  return h(
    'div',
    { class: 'demand-review__auto', 'data-role': 'compliance-auto' },
    h('h4', { class: 'demand-review__subtitle' }, '系统自动检查（机器能判的机器判）'),
    h('ul', { class: 'demand-review__items' },
      ...(auto.items || []).map((item) => h('li', { class: 'demand-review__item', dataset: { ok: item.ok ? '1' : '0' } },
        h('span', { class: 'demand-review__mark' }, item.ok ? '✓' : '✗'),
        h('span', { class: 'demand-review__label' }, item.label),
        h('span', { class: 'demand-review__detail' }, item.detail)))),
    h('p', { class: 'demand-page__hint' }, '人工只审两件事：①执行标准号是否适用该品类 ②证明是否对应本商品。平台只审合法性，不审价格 / 数量 / 交期。'),
  );
}

/**
 * 渲染商品面板。
 * @param {{demand:object, product:object|null, acceptedProposal:object|null, categories:Array,
 *          canGenerate:boolean, canResubmit:boolean, isRequester:boolean, isWinningSupplier:boolean,
 *          isReviewer:boolean, reviewerNote?:string}} input
 * @returns {HTMLElement|null}
 */
export function render(input = {}) {
  const demand = input.demand || {};
  const product = input.product || null;
  const categories = Array.isArray(input.categories) ? input.categories : [];

  // ① 还没生成：只有中标企业能填表；其他人给状态说明
  if (!product) {
    if (!input.canGenerate) {
      if (demand.status !== 'agreed') return null;
      return h('p', { class: 'demand-page__hint', 'data-role': 'product-waiting' },
        demand.status === 'agreed' && !input.isWinningSupplier
          ? '悬赏单已达成，等待中标企业填写商品信息并生成商品。'
          : '商品尚未生成。');
    }
    const accepted = input.acceptedProposal;
    const extra = [];
    if (accepted && accepted.proposal) {
      extra.push(h('p', { class: 'demand-card__meta' },
        '成交内容：' + formatCents(accepted.proposal.priceCents) + ' / ' + demand.targetUnit
        + ' × ' + accepted.proposal.qty + ' · 交付 ' + accepted.proposal.deliveryDays + ' 天'));
    }
    return formShell({
      product: null,
      categories,
      mode: 'generate',
      action: 'generate-product',
      submitText: '生成商品（进入待合规审核）',
      extraFields: extra,
    });
  }

  // ② 已生成：状态摘要 + 自动检查 + 留痕
  const node = h('div', { class: 'demand-product-panel', 'data-role': 'demand-product-panel', dataset: { status: product.status } },
    h('div', { class: 'demand-card__head' },
      h('h3', { class: 'section__title' }, '需求商品 · ' + product.title),
      h('span', { class: 'tag tag--' + (product.status === DEMAND_PRODUCT_STATUS.listed ? 'success' : product.status === DEMAND_PRODUCT_STATUS.rejected ? 'danger' : 'warning'), 'data-role': 'product-status' },
        product.statusLabel || product.status)),
    h('p', { class: 'demand-card__nums' }, formatCents(product.priceCents) + ' / 件 · 可售库存 ' + product.stock,
      ' ',
      h('span', {
        class: 'tax-tag tax-tag--' + (product.taxIncluded === true ? 'included' : product.taxIncluded === false ? 'excluded' : 'unmarked'),
        'data-role': 'product-tax-tag',
      }, taxIncludedLabel(product.taxIncluded))),
    (Array.isArray(product.images) && product.images.length)
      ? h('div', { class: 'pl-card-media', 'data-role': 'product-images' },
          ...product.images.map((src, index) => h('img', { class: 'pl-card-thumb', src, alt: product.title + ' 商品图片 ' + (index + 1), loading: 'lazy' })))
      : null,
    h('p', { class: 'demand-card__meta' },
      '批次货号 ' + ((product.lot && product.lot.lotNo) || '—')
      + ' · 生产日期 ' + formatCertDate(product.lot && product.lot.producedAt)
      + ' · 执行标准 ' + (product.standardCode || '—')),
    h('p', { class: 'demand-card__meta' },
      '合格证明：' + (product.cert
        ? ((product.cert.issuer || '—') + ' · 编号 ' + (product.cert.certNo || '—')
          + ' · 有效期至 ' + product.cert.validUntilLabel + (product.cert.expired ? '（已过期）' : ''))
        : '未上传')),
    h('p', { class: 'demand-card__meta' },
      '提交机会：已用 ' + product.certAttempts + '/' + product.certAttemptsMax
      + (product.lastReason ? ' · 最近打回理由：' + product.lastReason : '')),
    autoCheckNode(product),
    reviewHistoryNode(product),
  );

  if (product.status === DEMAND_PRODUCT_STATUS.listed) {
    node.appendChild(h('div', { class: 'demand-card__actions' },
      h('a', { class: 'btn btn--sm btn--primary', href: '#/product/' + encodeURIComponent(product.productId) }, '查看已上架商品 ›')));
  }
  if (product.status === DEMAND_PRODUCT_STATUS.rejected) {
    node.appendChild(h('p', { class: 'demand-page__hint' }, '该商品 ' + DEMAND_LIMITS.certAttemptsMax + ' 次提交仍未通过合规审核，已作废；悬赏单同时关闭。'));
  }

  // ③ 待审核 + 中标企业 → 重新提交证明（打回后改，共 3 次机会）
  if (input.canResubmit) {
    node.appendChild(formShell({
      product,
      categories,
      mode: 'resubmit',
      action: 'resubmit-cert',
      submitText: '重新提交证明（第 ' + (product.certAttempts + 1) + '/' + product.certAttemptsMax + ' 次）',
    }));
  } else if (input.isWinningSupplier && product.status === DEMAND_PRODUCT_STATUS.pendingCert) {
    node.appendChild(h('p', { class: 'demand-page__hint', 'data-role': 'attempts-used' },
      '3 次提交机会已用完，等待平台给出最终结论。'));
  } else if (input.isReviewer && product.status === DEMAND_PRODUCT_STATUS.pendingCert) {
    node.appendChild(h('p', { class: 'demand-page__hint', 'data-role': 'reviewer-entry' },
      (input.reviewerNote || '演示环境：审核由生产经理兼任') + ' · 到「商品管理 › 合规审核」处理这件商品。'));
  }
  return node;
}

export default { render };
