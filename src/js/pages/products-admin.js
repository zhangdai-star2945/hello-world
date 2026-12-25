/**
 * 定期购 · CR-05 B 端「商品管理」页面（#/products-admin）
 * ------------------------------------------------------------------
 * 只对生产经理可见（路由 requiresRole='factory'）。两个分区 + 置顶待办：
 *   ① 待办：缺货号/缺证明的批次、已售罄需新批次的商品（docs/15 §四）
 *   ② 商品资料：结构化规格参数（分组可增删行）+ 国家标准 + 质量标准 + 行业标准
 *   ③ 批次与证明：批次货号 / 合格证明（只录结构化信息 + 文件名）/ 上架状态 / 上架
 *
 * 契约：render(params, ctx) 纯函数 → HTMLElement；mount(el, params, ctx) → cleanup
 * 事件一律在页面根委托一次（closest('[data-action]')），与既有页面保持一致。
 * 本页不写任何存储：一切经 api/product-admin-api.js。
 */

import { h, qs, clear, on, cls } from '../core/dom.js';
import productAdminApi from '../api/product-admin-api.js';
import toast from '../components/toast.js';
import emptyState from '../components/empty-state.js';
import institutionPicker from '../components/institution-picker.js';
import demandCompliance from '../components/demand-compliance.js';
import { formatCertDate, listingStatusLabel } from '../core/domain.js';
import { BATCH_STATUS } from '../core/production.js';
import { LISTING_STATUS, LISTING_STATUS_TONE, MESSAGES } from '../core/constants.js';
import { COST_EVIDENCE_TYPES, COST_EVIDENCE_TYPE_LABEL } from '../core/production-economics.js';
import listingImageUpload from '../components/listing-image-upload.js';
import { taxIncludedLabel, taxIncludedTone } from '../core/listing-media.js';
import { formatCents } from '../core/money.js';

const T = MESSAGES.productsAdmin;
const TONE = (status) => LISTING_STATUS_TONE[status] || 'muted';
/* ------------------------------------------------------------------ *
 * 一、骨架（只出架子，数据由 mount 填）
 * ------------------------------------------------------------------ */

export function render() {
  return h(
    'div',
    { class: 'page__content products-admin-page', 'data-role': 'products-admin-page' },
    h('h1', { class: 'page__title' }, T.title),
    h('p', { class: 'admin-lead' }, T.lead),
    h('p', { class: 'admin-hint', 'data-role': 'cost-supervision-entry' },
      '成本凭证提交后由平台核验；已完工批次的补贴口径在完工时锁定，之后修改成本仅作档案更正。',
      h('a', { class: 'admin-link', href: '#/cost-supervision' }, '平台成本监督（演示入口）')),
    h('div', { class: 'admin-cost-risk', 'data-role': 'cost-risk-banner', hidden: true, role: 'status', style: 'border:1px solid #d97706;background:#fffbeb;color:#7c2d12;border-radius:10px;padding:10px 14px;margin:10px 0;font-weight:600;line-height:1.6;' }),

    // ① 待办（置顶）
    h(
      'section',
      { class: 'card admin-todo', 'data-role': 'admin-todos', 'aria-label': T.todoTitle },
      h(
        'div',
        { class: 'section__head' },
        h('h2', { class: 'section__title' }, T.todoTitle),
        h('span', { class: 'admin-todo__count', 'data-role': 'todo-count' }, '—'),
      ),
      h('div', { class: 'admin-todo__list', 'data-role': 'todo-list' }, h('div', { class: 'skeleton skeleton--row' })),
    ),

    // ② 商品资料
    h(
      'section',
      { class: 'card admin-profile', 'data-role': 'admin-profile', 'aria-label': T.sectionProfile },
      h(
        'div',
        { class: 'section__head' },
        h('h2', { class: 'section__title' }, T.sectionProfile),
        h(
          'button',
          { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'save-profile' },
          T.saveProfile,
        ),
      ),
      h(
        'label',
        { class: 'field admin-pick' },
        h('span', { class: 'field__label' }, T.pickProduct),
        h('select', { class: 'input', 'data-role': 'product-select', 'data-action': 'pick-product' }, h('option', null, '加载中…')),
      ),
      // 企业商品展示资料：售价后含税选择框 + 本地图片上传/预览/删除（发布入口在需求成交后的商品表单，这里可编辑回显）
      h(
        'section',
        { class: 'admin-listing-media', 'data-role': 'admin-listing-media' },
        h(
          'div',
          { class: 'section__head' },
          h('h3', { class: 'section__title' }, '售价与展示（含税声明 / 商品图片）'),
          h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'save-admin-media' }, '保存含税与图片'),
        ),
        h(
          'div',
          { class: 'admin-listing-media__price', 'data-role': 'admin-price-row' },
          h('span', null, '售价：', h('span', { class: 'price', 'data-role': 'admin-price' }, '—')),
          h(
            'label',
            { class: 'tax-toggle tax-toggle--inline', 'data-role': 'admin-tax-toggle' },
            h('input', { type: 'checkbox', 'data-field': 'admin-tax-included', 'data-role': 'admin-tax-included' }),
            h('span', null, '含税'),
          ),
          h('span', { class: 'tax-tag tax-tag--unmarked', 'data-role': 'admin-tax-current' }, '未标注'),
          h('span', { class: 'tax-inline-hint' }, '紧邻售价：仅企业声明与展示，不改变售价数值、不重算税费；旧商品保存前为「未标注」'),
        ),
        h(
          'div',
          { class: 'field listing-media-field' },
          h('span', { class: 'field__label' }, '商品图片（选填，最多 6 张，JPG/PNG/WEBP，单张自动压缩 ≤500KB；仅本机保存、不上传云端）'),
          listingImageUpload.render({ name: 'admin' }),
        ),
        h('p', { class: 'tax-inline-hint', 'data-role': 'admin-media-hint' }, ''),
        h('div', { class: 'admin-product-list', 'data-role': 'admin-product-list' }, h('p', { class: 'admin-hint' }, '加载中…')),
      ),
      h('p', { class: 'admin-hint', 'data-role': 'params-fallback', hidden: true },
        '这个商品还没有结构化参数，当前商详回退为默认 7 行；在下面添加参数后保存即可切换为分组展示。'),
      h('div', { class: 'admin-params', 'data-role': 'param-rows' }),
      h(
        'div',
        { class: 'admin-params__foot' },
        h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'add-param' }, T.addParam),
      ),
      h(
        'div',
        { class: 'admin-standards' },
        h(
          'label',
          { class: 'field' },
          h('span', { class: 'field__label' }, T.standardsNational),
          h('input', { class: 'input', type: 'text', 'data-field': 'standard-national', placeholder: '例如 GB/T 19266-2008' }),
        ),
        h(
          'label',
          { class: 'field' },
          h('span', { class: 'field__label' }, T.standardsQuality),
          h('input', { class: 'input', type: 'text', 'data-field': 'standard-quality', placeholder: '例如 一级（GB/T 19266）' }),
        ),
        h(
          'label',
          { class: 'field' },
          h('span', { class: 'field__label' }, T.standardsExtra),
          h('input', { class: 'input', type: 'text', 'data-field': 'standard-extra', placeholder: '例如 GB 2760 / GB 2762' }),
        ),
      ),
      h('p', { class: 'admin-hint', 'data-role': 'standards-hint' }, '国家标准可留空：留空时商详展示「暂无强制国标」。'),

      // P4：生产参数（用于把需求预测换算成生产建议量）
      h(
        'section',
        { class: 'admin-production', 'data-role': 'admin-production' },
        h(
          'div',
          { class: 'section__head' },
          h('h3', { class: 'section__title' }, '生产参数'),
          h(
            'button',
            { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'save-production' },
            '保存生产参数',
          ),
        ),
        h(
          'div',
          { class: 'admin-production__grid' },
          h(
            'label',
            { class: 'field' },
            h('span', { class: 'field__label' }, '良品率（%）'),
            h('input', { class: 'input', type: 'number', min: '1', max: '100', step: '0.1', 'data-field': 'yield-rate', placeholder: '例如 95' }),
          ),
          h(
            'label',
            { class: 'field' },
            h('span', { class: 'field__label' }, '最小批量（件）'),
            h('input', { class: 'input', type: 'number', min: '1', step: '1', 'data-field': 'min-batch', placeholder: '例如 50' }),
          ),
          h(
            'label',
            { class: 'field' },
            h('span', { class: 'field__label' }, '周期产能上限（件，留空=不限）'),
            h('input', { class: 'input', type: 'number', min: '1', step: '1', 'data-field': 'capacity-cap', placeholder: '例如 500' }),
          ),
          h(
            'label',
            { class: 'field' },
            h('span', { class: 'field__label' }, '生产提前期（天，留空=未填）'),
            h('input', { class: 'input', type: 'number', min: '0', step: '1', 'data-field': 'lead-time', placeholder: '例如 7' }),
          ),
        ),
        h('p', { class: 'admin-hint', 'data-role': 'production-hint' }, '未填时按保守默认（良品率 100%、最小批量 1、产能不限）。'),
      ),
    ),

    // ③ 批次与证明
    h(
      'section',
      { class: 'card admin-batches', 'data-role': 'admin-batches', 'aria-label': T.sectionBatches },
      h(
        'div',
        { class: 'section__head' },
        h('h2', { class: 'section__title' }, T.sectionBatches),
        h('span', { class: 'admin-batches__summary', 'data-role': 'batch-summary' }, '—'),
      ),
      h('div', { class: 'admin-batch-list', 'data-role': 'batch-list' }, h('div', { class: 'skeleton skeleton--row' })),
    ),

    // ④ D3 需求商品 · 合规审核（演示环境由生产经理兼任平台审核）
    demandCompliance.render(),
  );
}

/* ------------------------------------------------------------------ *
 * 二、局部节点
 * ------------------------------------------------------------------ */

/** 一条参数行（group / label / value / filterable + 删除） */
function paramRowNode(row) {
  const item = row || { group: '基础参数', label: '', value: '', filterable: false };
  return h(
    'div',
    { class: 'admin-param-row', 'data-role': 'param-row' },
    h('input', { class: 'input', type: 'text', 'data-field': 'param-group', value: item.group || '', placeholder: T.paramGroup, 'aria-label': T.paramGroup }),
    h('input', { class: 'input', type: 'text', 'data-field': 'param-label', value: item.label || '', placeholder: T.paramLabel, 'aria-label': T.paramLabel }),
    h('input', { class: 'input', type: 'text', 'data-field': 'param-value', value: item.value || '', placeholder: T.paramValue, 'aria-label': T.paramValue }),
    h(
      'label',
      { class: 'admin-param-row__flag' },
      h('input', { type: 'checkbox', 'data-field': 'param-filterable', checked: item.filterable === true }),
      h('span', null, T.paramFilterable),
    ),
    h(
      'button',
      { type: 'button', class: 'btn btn--sm btn--ghost', 'data-action': 'remove-param', 'aria-label': T.removeParam },
      '×',
    ),
  );
}

/** 待办条目 */
function todoNode(task) {
  if (task.kind === 'product') {
    return h(
      'div',
      { class: 'admin-todo__item admin-todo__item--soldout', dataset: { kind: 'product', product: task.productId, spec: task.specId } },
      h('span', { class: cls('tag', 'tag--muted') }, '已售罄'),
      h(
        'div',
        { class: 'admin-todo__body' },
        h('p', { class: 'admin-todo__title' }, task.title + (task.specLabel ? ' · ' + task.specLabel : '')),
        h('p', { class: 'admin-todo__text' }, task.text),
      ),
    );
  }
  return h(
    'div',
    { class: 'admin-todo__item', dataset: { kind: 'batch', batch: task.batchId } },
    h('span', { class: cls('tag', 'tag--' + TONE(task.listing)) }, listingStatusLabel(task.listing)),
    h(
      'div',
      { class: 'admin-todo__body' },
      h('p', { class: 'admin-todo__title' }, task.title + ' · ' + task.batchId + (task.specLabel ? ' · ' + task.specLabel : '')),
      h('p', { class: 'admin-todo__text' }, task.text + '（' + (task.missing || []).join('；') + '）'),
    ),
    h(
      'button',
      { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'goto-batch', 'data-id': task.batchId },
      '去处理',
    ),
  );
}

/** 合格证明摘要 */
function certSummary(cert) {
  if (!cert) {
    return h('p', { class: 'admin-cert__empty', 'data-role': 'cert-empty' }, T.certMissing);
  }
  return h(
    'div',
    { class: 'admin-cert__summary', 'data-role': 'cert-summary' },
    h('p', null, '证明 ' + cert.certNo + ' · ' + cert.issuer),
    h('p', null, '结论 ' + cert.conclusion + ' · ' + T.certValidUntilShort.replace('{date}', formatCertDate(cert.validUntil))),
    h('p', { class: 'admin-cert__file' }, '附件：' + cert.fileName),
    cert.expired ? h('p', { class: 'admin-cert__expired' }, '⚠ 证明已过期，需更换后才能上架') : null,
  );
}

/** 证明录入表单（details 折叠，避免批次卡过长） */
function certFormNode(batch) {
  const cert = batch.cert || {};
  const dateValue = (ms) => (ms ? formatCertDate(ms) : '');
  return h(
    'details',
    { class: 'admin-cert', 'data-role': 'cert-form', 'data-batch-id': batch.batchId },
    h('summary', null, batch.cert ? '编辑合格证明' : '录入合格证明'),
    h(
      'div',
      { class: 'admin-cert__grid' },
      h('label', { class: 'field' }, h('span', { class: 'field__label' }, T.certNo),
        h('input', { class: 'input', type: 'text', 'data-field': 'cert-no', value: cert.certNo || '' })),
      // 检测机构：可搜索下拉（名单见 data/institutions.js）。落库仍是 cert.issuer 纯字符串
      institutionPicker.render({ value: cert.issuer || '', label: T.certIssuer }),
      h('label', { class: 'field' }, h('span', { class: 'field__label' }, T.certIssuedAt),
        h('input', { class: 'input', type: 'date', 'data-field': 'cert-issued', value: dateValue(cert.issuedAt) })),
      h('label', { class: 'field' }, h('span', { class: 'field__label' }, T.certValidUntil),
        h('input', { class: 'input', type: 'date', 'data-field': 'cert-valid', value: dateValue(cert.validUntil) })),
      h('label', { class: 'field' }, h('span', { class: 'field__label' }, T.certConclusion),
        h('input', { class: 'input', type: 'text', 'data-field': 'cert-conclusion', value: cert.conclusion || '' })),
      h('label', { class: 'field admin-cert__file-field' }, h('span', { class: 'field__label' }, T.certFileName),
        h('input', { class: 'input', type: 'text', 'data-field': 'cert-file', value: cert.fileName || '', placeholder: '批次合格证明-xxx.pdf' })),
    ),
    h(
      'div',
      { class: 'admin-cert__foot' },
      h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'save-cert', 'data-id': batch.batchId }, T.saveCert),
    ),
  );
}

/** 成本凭证录入区（类型 / 凭证号必填 / 备注 / 附件文件名）+ 状态展示 + 已完工锁定说明 */
function costEditorNode(batch, done, canceled) {
  if (canceled) return null;
  const ev = batch.costEvidence && typeof batch.costEvidence === 'object' ? batch.costEvidence : null;
  const statusText = ev
    ? '凭证状态：' + (ev.statusLabel || '待核验')
      + (ev.status === 'verified' ? ' · 已核验通过，可作为保底成本依据'
        : ev.status === 'auto_passed' ? ' · 自动核对全部通过（待平台人工确认；确认前不用于保底，确认通过后按完工锁定快照一次性补算）'
          : ev.status === 'rejected' ? ' · 驳回原因：' + (ev.rejectReason || '—') + '（不发放补贴，可重新提交凭证）'
            : ' · 待平台人工核验；核验通过前不作为保底依据')
    : '尚未提交成本凭证：未核验的自报成本不参与保底。';
  const dateValue = ev && ev.invoiceDate ? (ev.invoiceDateText || '') : '';
  return h(
    'div',
    { class: 'admin-batch__cost', 'data-role': 'cost-editor' },
    h(
      'div',
      { class: 'admin-cost__grid' },
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, done ? '批次成本（元）· 已完工锁定' : '批次成本（元）'),
        h('input', {
          class: 'input',
          type: 'number',
          min: '0.01',
          step: '0.01',
          'data-field': 'cost-yuan',
          value: Number(batch.costCents) > 0 ? (Number(batch.costCents) / 100).toFixed(2) : '',
          placeholder: '例如 12.50',
        })),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '成本凭证类型（必选）'),
        h('select', { class: 'input', 'data-field': 'cost-evidence-type' },
          h('option', { value: '' }, '请选择凭证类型'),
          ...COST_EVIDENCE_TYPES.map((type) => h('option', { value: type, selected: Boolean(ev && ev.type === type) }, COST_EVIDENCE_TYPE_LABEL[type] + '（' + type + '）')))),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '凭证号（必填）'),
        h('input', { class: 'input', type: 'text', 'data-field': 'cost-evidence-ref', value: ev ? ev.referenceNo || '' : '', placeholder: '例如 发票号 INV-2026-001 / 报工单号 WO-0921', maxlength: '80' })),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '发票号（采购发票必填；平台内不可重复）'),
        h('input', { class: 'input', type: 'text', 'data-field': 'cost-evidence-invoice-no', value: ev ? ev.invoiceNo || '' : '', placeholder: '例如 038002100111 / 采购发票号', maxlength: '80' })),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '开票方 / 出具方（必填，不得与商户同名）'),
        h('input', { class: 'input', type: 'text', 'data-field': 'cost-evidence-issuer', value: ev ? ev.issuerName || '' : '', placeholder: '例如 五常市金稻米业有限公司', maxlength: '80' })),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '票据日期（必填，不得晚于完工日）'),
        h('input', { class: 'input', type: 'date', 'data-field': 'cost-evidence-date', value: dateValue })),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '凭证金额（元，必填；应≈数量×成本）'),
        h('input', { class: 'input', type: 'number', min: '0.01', step: '0.01', 'data-field': 'cost-evidence-amount', value: ev && ev.amountCents ? (Number(ev.amountCents) / 100).toFixed(2) : '', placeholder: '例如 520.00' })),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '凭证数量（必填）'),
        h('input', { class: 'input', type: 'number', min: '0.001', step: 'any', 'data-field': 'cost-evidence-qty', value: ev && ev.quantity !== null && ev.quantity !== undefined ? String(ev.quantity) : '', placeholder: '例如 8' })),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '凭证单位（必填，如 件 / kg / 罐 / 盒 / 只）'),
        h('input', { class: 'input', type: 'text', 'data-field': 'cost-evidence-unit', value: ev ? ev.unit || '' : '', placeholder: '例如 件 / kg / 罐', maxlength: '12' })),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '凭证备注（可选）'),
        h('input', { class: 'input', type: 'text', 'data-field': 'cost-evidence-note', value: ev ? ev.note || '' : '', placeholder: '例如 12 月原料采购含税价', maxlength: '200' })),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '附件文件名（可选，只登记名称）'),
        h('input', { class: 'input', type: 'text', 'data-field': 'cost-evidence-file', value: ev ? ev.fileName || '' : '', placeholder: '例如 采购发票-20261224.pdf', maxlength: '120' })),
    ),
    h('p', { class: 'admin-hint', 'data-role': 'cost-evidence-status', 'data-status': ev ? ev.status : 'none' }, statusText),
    done
      ? h('p', { class: 'admin-hint admin-cost__lock', 'data-role': 'cost-lock-notice' }, '已完工成本锁定，仅档案更正，不重算已锁定补贴。' + (batch.postCompletionEditCount ? '（已记录 ' + batch.postCompletionEditCount + ' 次成本档案更正）' : ''))
      : h('p', { class: 'admin-hint' }, '录入成本必须同时选择凭证类型并填写凭证号、开票方、日期、金额、数量、单位；提交后系统自动核对（金额偏差≤±10%、数量单位换算、日期、票号唯一、开票方、成本偏差），全部通过→自动核对通过（待平台人工确认）；否则进入待平台人工核验或自动驳回。仅平台已核验（人工确认通过）的批次成本可补：待核验/已驳回/仅自动通过未确认前不计保底；已完工批次完工时先锁定收入/数量/固定费/封顶档与凭证状态，平台确认通过后按完工锁定快照一次性补算。'),
    done
      ? h('p', { class: 'admin-hint' }, '修改成本或凭证后点击上方「保存货号与成本档案」：只更新档案并重新进入待核验，不改变已锁定的补贴与净结果。')
      : h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'save-cost', 'data-id': batch.batchId }, '保存成本与凭证'),
  );
}

/** 一个批次的卡片 */
function batchNode(batch) {
  const done = batch.status === BATCH_STATUS.done;
  const canceled = batch.status === BATCH_STATUS.canceled;
  const soldOut = batch.listing === LISTING_STATUS.soldOut;
  return h(
    'article',
    { class: cls('admin-batch', 'admin-batch--' + (batch.listing || 'not-ready')), dataset: { id: batch.batchId, listing: batch.listing || 'not-ready', status: batch.status || '' } },
    h(
      'div',
      { class: 'admin-batch__head' },
      h('span', { class: 'admin-batch__emoji', 'aria-hidden': 'true' }, batch.emoji || '🛍️'),
      h(
        'div',
        { class: 'admin-batch__ident' },
        h('p', { class: 'admin-batch__title' }, batch.title + (batch.specLabel ? ' · ' + batch.specLabel : '')),
        h('p', { class: 'admin-batch__id' }, batch.batchId + (done ? '' : ' · ' + (batch.status === BATCH_STATUS.canceled ? '已取消' : '生产未完工'))),
      ),
      h('span', { class: cls('tag', 'tag--' + TONE(batch.listing)) }, batch.listingLabel || listingStatusLabel(batch.listing)),
    ),
    h(
      'p',
      { class: 'admin-batch__facts' },
      T.sellableQty + ' ' + batch.sellableQty + ' 件 · ' + T.soldQty + ' ' + batch.soldQty + ' 件'
      + (done ? '' : ' · 尚未完工入库'),
    ),
    // 货号（仅已完工入库批次可录入 / 保存；同时保存成本档案）
    done
      ? h(
        'div',
        { class: 'admin-batch__lot' },
        h('label', { class: 'field' }, h('span', { class: 'field__label' }, T.lotNo),
          h('input', { class: 'input', type: 'text', 'data-field': 'lot-no', value: batch.lotNo || '', placeholder: T.lotNoPlaceholder })),
        h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'save-lot', 'data-id': batch.batchId }, '保存货号与成本档案'),
      )
      : null,
    // 生产成本与凭证（未完工批次也可先提交凭证，平台核验通过后完工即按可信成本核算）
    costEditorNode(batch, done, canceled),
    // 证明
    certSummary(batch.cert),
    done ? certFormNode(batch) : null,
    // 动作
    h(
      'div',
      { class: 'admin-batch__actions' },
      done
        ? h(
          'button',
          {
            type: 'button',
            class: cls('btn btn--sm', soldOut ? 'btn--secondary' : 'btn--primary'),
            'data-action': 'publish-batch',
            'data-id': batch.batchId,
            disabled: soldOut || batch.listing === LISTING_STATUS.onSale,
          },
          batch.listing === LISTING_STATUS.onSale ? '已上架' : (soldOut ? T.soldOutHint : T.publish),
        )
        : null,
      // 演示用：第二步的「下单扣批次」会走同一个 API，这里先给出售罄闭环的入口
      batch.listing === LISTING_STATUS.onSale
        ? h('button', { type: 'button', class: 'btn btn--sm btn--ghost', 'data-action': 'demo-sale', 'data-id': batch.batchId }, '模拟售出 1 件')
        : null,
    ),
  );
}

/* ------------------------------------------------------------------ *
 * 三、页面逻辑
 * ------------------------------------------------------------------ */

/** R3：从批次卡读取结构化成本凭证并做前端必填校验 */
function readStructuredEvidence(inputs) {
  const val = (key) => (inputs[key] && inputs[key].value !== undefined ? String(inputs[key].value).trim() : '');
  const evType = inputs.evidenceType ? inputs.evidenceType.value : '';
  const evRef = val('evidenceRef');
  if (!evType || !evRef) return { error: '录入 / 修改成本必须选择凭证类型并填写凭证号；未提交凭证不能保存成本' };
  const invoiceNo = val('evidenceInvoiceNo');
  if (evType === 'purchase-invoice' && !invoiceNo) return { error: '采购发票必须填写发票号（平台内唯一，不可重复使用）' };
  if (invoiceNo.length > 80) return { error: '发票号不能超过 80 个字符' };
  const issuerName = val('evidenceIssuer');
  if (!issuerName) return { error: '请填写开票方 / 出具方名称（不得与商户同名）' };
  const invoiceDate = val('evidenceDate');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(invoiceDate)) return { error: '请填写票据日期（不得晚于完工日）' };
  const amountRaw = val('evidenceAmount');
  const amountNum = Number(amountRaw);
  if (!amountRaw || !Number.isFinite(amountNum) || amountNum <= 0 || Math.abs(Math.round(amountNum * 100) - amountNum * 100) > 1e-6) return { error: '请填写有效的凭证金额（元，大于 0，最多两位小数）' };
  const qtyRaw = val('evidenceQty');
  const qtyNum = Number(qtyRaw);
  if (!qtyRaw || !Number.isFinite(qtyNum) || qtyNum <= 0) return { error: '请填写凭证数量（大于 0）' };
  const unit = val('evidenceUnit');
  if (!unit) return { error: '请填写凭证单位（如 件 / kg / 罐 / 盒 / 只）' };
  return { costEvidence: { type: evType, referenceNo: evRef, invoiceNo, issuerName, invoiceDate, amountCents: Math.round(amountNum * 100), quantity: qtyNum, unit, note: val('evidenceNote'), fileName: val('evidenceFile') } };
}
function toastAfterCostSave(result, fallbackText) {
  const ev = result && result.data ? result.data.costEvidence : null;
  const auto = result && result.data ? result.data.autoCheck : null;
  const lock = result && result.data && result.data.costLockNotice ? '；' + result.data.costLockNotice : '';
  if (ev && ev.status === 'rejected') { toast.error('自动核对未通过，凭证已驳回且不计入保底：' + (ev.rejectReason || '').replace(/^自动核对拒绝：/, '')); return; }
  if (auto && auto.verdict === 'needs_manual') { toast.info('已保存；成本凭证待平台人工核验（核验通过前不用于保底）' + lock); return; }
  if (auto && auto.verdict === 'auto_passed') { toast.success('自动核对全部通过（待平台人工确认；确认前不用于保底，确认通过后按完工快照一次性补算）' + lock); return; }
  toast.success((fallbackText || '已保存') + lock);
}

export function mount(el, params = {}, ctx = {}) {
  const apiRef = ctx.productAdminApi || productAdminApi;
  const page = qs('.products-admin-page', el) || el;
  const offs = [];
  let disposed = false;
  let state = { products: [], tasks: { pendingCert: [], soldOut: [], total: 0 }, selectedId: '', costRisk: null };
  let mediaProductId = '';

  const pick = (role) => qs('[data-role="' + role + '"]', page);
  // 商品展示资料图片上传（与发布商品 / 产品计划上架共用同一组件：6 张上限、≤500KB/张、JPG/PNG/WEBP）
  const mediaUpload = listingImageUpload.mount(qs('[data-role="listing-image-upload"][data-upload="admin"]', page), { initial: [] });
  const selectedProduct = () => state.products.find((item) => item.productId === state.selectedId) || state.products[0] || null;
  const findBatchInState = (batchId) => {
    for (const product of state.products) {
      for (const group of product.groups || []) {
        const hit = (group.batches || []).find((batch) => batch.batchId === batchId);
        if (hit) return hit;
      }
    }
    return null;
  };

  const showEmpty = (host, icon, title, desc) => {
    if (!host) return;
    clear(host);
    host.appendChild(emptyState.render({ icon, title, desc }));
  };

  /** 选品下拉 */
  const paintPicker = () => {
    const select = pick('product-select');
    if (!select) return;
    clear(select);
    for (const product of state.products) {
      select.appendChild(h('option', { value: product.productId, selected: product.productId === state.selectedId },
        product.title + '（' + product.productId + '）'));
    }
  };

  /** 参数编辑区 */
  const paintParams = () => {
    const host = pick('param-rows');
    const product = selectedProduct();
    if (!host || !product) return;
    clear(host);
    const rows = product.params && product.params.length
      ? product.params
      : [{ group: '基础参数', label: '', value: '', filterable: false }];
    for (const row of rows) host.appendChild(paramRowNode(row));
    const fallbackHint = pick('params-fallback');
    if (fallbackHint) fallbackHint.hidden = !product.paramsFallback;
    const national = qs('[data-field="standard-national"]', page);
    const quality = qs('[data-field="standard-quality"]', page);
    const extra = qs('[data-field="standard-extra"]', page);
    if (national) national.value = product.standards ? product.standards.national || '' : '';
    if (quality) quality.value = product.standards ? product.standards.quality || '' : '';
    if (extra) extra.value = product.standards ? product.standards.extra || '' : '';
    // P4：生产参数回填（百分比展示，存 0–1）
    const production = product.production || {};
    const yieldInput = qs('[data-field="yield-rate"]', page);
    const minBatchInput = qs('[data-field="min-batch"]', page);
    const capInput = qs('[data-field="capacity-cap"]', page);
    const leadInput = qs('[data-field="lead-time"]', page);
    if (yieldInput) yieldInput.value = Number.isFinite(Number(production.yieldRate)) ? String(Math.round(Number(production.yieldRate) * 1000) / 10) : '';
    if (minBatchInput) minBatchInput.value = Number.isFinite(Number(production.minBatchQty)) ? String(Number(production.minBatchQty)) : '';
    if (capInput) capInput.value = production.capacityCapPerPeriod === null || production.capacityCapPerPeriod === undefined ? '' : String(production.capacityCapPerPeriod);
    if (leadInput) leadInput.value = production.leadTimeDays === null || production.leadTimeDays === undefined ? '' : String(production.leadTimeDays);
    const productionHint = pick('production-hint');
    if (productionHint) {
      productionHint.textContent = product.productionDefaulted
        ? '当前按保守默认：良品率 100%、最小批量 1、产能不限（填写后生效）'
        : '良品率 ' + Math.round(Number(production.yieldRate || 1) * 1000) / 10 + '% · 最小批量 ' + Number(production.minBatchQty || 1) + ' 件'
          + (production.capacityCapPerPeriod ? ' · 产能上限 ' + production.capacityCapPerPeriod + ' 件/期' : ' · 产能不限')
          + (production.leadTimeDays ? ' · 提前期 ' + production.leadTimeDays + ' 天' : '');
    }
    const hint = pick('standards-hint');
    if (hint) {
      hint.textContent = product.standardsNationalEmpty
        ? '国家标准当前为空：商详会展示「暂无强制国标」。'
        : '国家标准：' + product.standards.national;
    }
  };

  /** 批次列表 */
  const paintBatches = () => {
    const host = pick('batch-list');
    const product = selectedProduct();
    if (!host) return;
    clear(host);
    if (!product) {
      showEmpty(host, '🛍️', T.noProducts, '先运行一次应用（会自动种子化目录）再回来。');
      return;
    }
    const groups = (product.groups || []).filter((group) => group.batches.length);
    if (!groups.length) {
      showEmpty(host, '🏭', T.noBatches, '生产端完工入库后，这里会出现可上架的销售批次。');
      return;
    }
    for (const group of groups) {
      host.appendChild(
        h('p', { class: 'admin-batch__group' },
          (group.specLabel || '默认规格')
          + ' · 在售 ' + group.summary.onSale
          + ' / 待上架 ' + group.summary.pendingCert
          + ' / 已售罄 ' + group.summary.soldOut),
      );
      for (const batch of group.batches) host.appendChild(batchNode(batch));
    }
    const summary = pick('batch-summary');
    if (summary) {
      const total = (product.summary && product.summary.sellableQty) || 0;
      const sold = (product.summary && product.summary.soldQty) || 0;
      summary.textContent = '可售 ' + total + ' 件 · 已售 ' + sold + ' 件';
    }
  };

  /** 待办 */
  const paintTodos = () => {
    const host = pick('todo-list');
    const count = pick('todo-count');
    const tasks = state.tasks || { pendingCert: [], soldOut: [], total: 0 };
    if (count) count.textContent = tasks.total ? String(tasks.total) + ' 项' : '0 项';
    if (!host) return;
    clear(host);
    if (!tasks.total) {
      showEmpty(host, '✅', '暂无待办', T.todoEmpty);
      return;
    }
    for (const task of tasks.pendingCert) host.appendChild(todoNode(task));
    for (const task of tasks.soldOut) host.appendChild(todoNode(task));
  };

  const paintAll = () => {
    paintPicker();
    paintParams();
    paintBatches();
    paintTodos();
    paintCostRisk();
    paintMediaEditor();
    paintMediaList();
  };

  /** 当前选中商品的含税声明 + 图片回填（旧商品缺 taxIncluded → 未标注、不勾选） */
  const paintMediaEditor = () => {
    const product = selectedProduct();
    const priceEl = pick('admin-price');
    if (priceEl) priceEl.textContent = product ? formatCents(product.priceCents) + ' / 件' : '—';
    const taxBox = pick('admin-tax-included');
    if (taxBox) taxBox.checked = Boolean(product && product.taxIncluded === true);
    const cur = pick('admin-tax-current');
    if (cur) {
      const tax = product ? product.taxIncluded : null;
      cur.textContent = taxIncludedLabel(tax);
      cur.className = 'tax-tag tax-tag--' + taxIncludedTone(tax);
      cur.dataset.tax = tax === true ? 'included' : tax === false ? 'excluded' : 'unmarked';
    }
    if (mediaUpload) {
      if (product && product.productId !== mediaProductId) {
        mediaProductId = product.productId;
        mediaUpload.setImages(Array.isArray(product.images) ? product.images : []);
      } else if (!product && mediaProductId) {
        mediaProductId = '';
        mediaUpload.clear();
      }
    }
    const hint = pick('admin-media-hint');
    if (hint) {
      hint.textContent = product
        ? (typeof product.taxIncluded !== 'boolean'
            ? '该商品为旧数据，尚未标注含税状态（显示「未标注」）；勾选/取消后点「保存含税与图片」即写入 含税/不含税 声明。'
            : '当前：' + taxIncludedLabel(product.taxIncluded) + ' · 已保存图片 ' + ((product.images || []).length) + ' 张（第一张作为缩略图 / 商详主图）')
        : '';
    }
  };

  /** B 端商品列表：缩略图 + 售价 + 含税/不含税/未标注标签 */
  const paintMediaList = () => {
    const host = pick('admin-product-list');
    if (!host) return;
    clear(host);
    for (const product of state.products) {
      const tax = product.taxIncluded;
      const images = Array.isArray(product.images) ? product.images : [];
      const thumb = images.length
        ? h('img', { src: images[0], alt: product.title + ' 缩略图', loading: 'lazy' })
        : (product.emoji || '🛍️');
      host.appendChild(h(
        'button',
        {
          type: 'button',
          class: 'admin-product-row',
          'data-role': 'admin-product-row',
          'data-action': 'admin-pick-media',
          dataset: { productId: product.productId, tax: tax === true ? 'included' : tax === false ? 'excluded' : 'unmarked', images: String(images.length) },
          style: 'text-align:left;cursor:pointer;width:100%;',
        },
        h('span', { class: 'admin-product-row__thumb', 'data-role': 'admin-product-thumb' }, thumb),
        h('span', { class: 'admin-product-row__main' },
          h('span', { class: 'admin-product-row__title' }, product.title),
          h('span', { class: 'admin-product-row__meta' },
            h('span', { class: 'admin-product-row__price' }, formatCents(product.priceCents)),
            h('span', { class: 'tax-tag tax-tag--' + taxIncludedTone(tax), 'data-role': 'admin-product-tax-tag' }, taxIncludedLabel(tax)),
            h('span', null, '图片 ' + images.length + ' 张'))),
      ));
    }
  };

  /** R3 重复失信限制提示（商家可见自身限制：原因与解除日期；不展示任何平台观察字段） */
  const paintCostRisk = () => {
    const banner = pick('cost-risk-banner');
    if (!banner) return;
    const risk = state.costRisk;
    if (!risk || (!risk.restricted && !risk.notice)) {
      banner.hidden = true;
      banner.textContent = '';
      page.removeAttribute('data-cost-restricted');
      return;
    }
    banner.hidden = false;
    banner.textContent = risk.notice;
    if (risk.restricted) page.setAttribute('data-cost-restricted', '1');
    else page.removeAttribute('data-cost-restricted');
  };

  const load = async () => {
    const result = await apiRef.listProductsForAdmin();
    if (disposed) return;
    if (!result.ok) {
      if (result.error.code === 'FORBIDDEN') {
        toast.error(result.error.message);
        return;
      }
      toast.error(result.error.message);
      return;
    }
    state.products = result.data.products || [];
    state.tasks = result.data.tasks || state.tasks;
    state.costRisk = result.data.costRisk || null;
    const keep = state.products.some((item) => item.productId === state.selectedId);
    if (!keep) {
      const withTasks = state.products.find((item) => item.summary && (item.summary.pendingCert || item.summary.soldOut || item.summary.onSale));
      state.selectedId = (withTasks || state.products[0] || {}).productId || '';
    }
    paintAll();
  };

  /** 从 DOM 读参数行（含编辑中、尚未保存的行） */
  const readParamRows = () => {
    const rows = [];
    for (const node of Array.from(page.querySelectorAll('[data-role="param-row"]'))) {
      const get = (field) => node.querySelector('[data-field="' + field + '"]');
      const flag = node.querySelector('[data-field="param-filterable"]');
      const row = {
        group: get('param-group') ? get('param-group').value : '',
        label: get('param-label') ? get('param-label').value : '',
        value: get('param-value') ? get('param-value').value : '',
      };
      if (flag && flag.checked) row.filterable = true;
      if (row.group || row.label || row.value) rows.push(row);
    }
    return rows;
  };

  const readBatchCard = (batchId) => {
    // 必须限定在批次列表内：待办区的「去处理」按钮也带 data-id，会先被命中
    const list = pick('batch-list');
    const card = list ? qs('[data-id="' + batchId + '"]', list) : null;
    if (!card) return null;
    const get = (field) => card.querySelector('[data-field="' + field + '"]');
    return {
      card,
      get,
      lotInput: get('lot-no'),
      costInput: get('cost-yuan'),
      evidenceType: get('cost-evidence-type'),
      evidenceRef: get('cost-evidence-ref'),
      evidenceInvoiceNo: get('cost-evidence-invoice-no'),
      evidenceIssuer: get('cost-evidence-issuer'),
      evidenceDate: get('cost-evidence-date'),
      evidenceAmount: get('cost-evidence-amount'),
      evidenceQty: get('cost-evidence-qty'),
      evidenceUnit: get('cost-evidence-unit'),
      evidenceNote: get('cost-evidence-note'),
      evidenceFile: get('cost-evidence-file'),
      certNo: get('cert-no'),
      certIssuer: get('cert-issuer'),
      issuerPicker: card.querySelector('[data-role="institution-picker"]'),
      certIssued: get('cert-issued'),
      certValid: get('cert-valid'),
      certConclusion: get('cert-conclusion'),
      certFile: get('cert-file'),
    };
  };

  offs.push(
    on(page, 'change', (event) => {
      const target = event.target;
      if (!target || !target.closest) return undefined;
      if (target.matches('[data-role="product-select"]')) {
        state.selectedId = target.value;
        paintParams();
        paintBatches();
        paintMediaEditor();
      }
      return undefined;
    }),
  );

  /** 检测机构：输入即过滤（回到搜索态、重画面板） */
  offs.push(
    on(page, 'input', (event) => {
      const target = event.target;
      if (!target || !target.matches || !target.matches('[data-field="cert-issuer"]')) return undefined;
      const host = target.closest('[data-role="institution-picker"]');
      if (host) institutionPicker.handleInput(host);
      return undefined;
    }),
  );

  /** 检测机构：↑↓ 移动高亮 / Enter 选中 / Esc 关闭 */
  offs.push(
    on(page, 'keydown', (event) => {
      const target = event.target;
      if (!target || !target.matches || !target.matches('[data-field="cert-issuer"]')) return undefined;
      const host = target.closest('[data-role="institution-picker"]');
      if (host) institutionPicker.handleKeydown(host, event);
      return undefined;
    }),
  );

  offs.push(
    on(page, 'click', async (event) => {
      const target = event.target;
      if (!target || !target.closest) return undefined;

      // —— 检测机构可搜索下拉 ——
      // 点面板内部：选中 / 其他 / 清除 / 展开；点面板外部：收起所有展开的面板
      const pickerHost = target.closest('[data-role="institution-picker"]');
      if (pickerHost) {
        const pickBtn = target.closest('[data-action="inst-pick"]');
        if (pickBtn) {
          institutionPicker.selectInstitution(pickerHost, pickBtn.dataset.name || '');
          return undefined;
        }
        if (target.closest('[data-action="inst-pick-custom"]')) {
          institutionPicker.selectCustom(pickerHost);
          return undefined;
        }
        if (target.closest('[data-action="inst-clear"]')) {
          institutionPicker.clearPicker(pickerHost);
          return undefined;
        }
        if (target.closest('[data-field="cert-issuer"]') && !institutionPicker.isOpen(pickerHost)) {
          institutionPicker.openPanel(pickerHost);
          institutionPicker.paintPanel(pickerHost);
        }
      } else {
        institutionPicker.closeAll(page);
      }

      // 选品（点击 label 里的 select 不冒泡到 click 分支，这里只处理 select 上的显式点击）
      const adminPickMedia = target.closest('[data-action="admin-pick-media"]');
      if (adminPickMedia) {
        const productId = adminPickMedia.dataset.productId || '';
        if (productId && state.products.some((item) => item.productId === productId)) {
          state.selectedId = productId;
          paintPicker();
          paintParams();
          paintBatches();
          paintMediaEditor();
        }
        return undefined;
      }

      if (target.closest('[data-action="save-admin-media"]')) {
        const product = selectedProduct();
        if (!product) return undefined;
        if (typeof apiRef.saveProductListingMedia !== 'function') { toast.error('保存接口不可用'); return undefined; }
        const taxBox = pick('admin-tax-included');
        const result = await apiRef.saveProductListingMedia(product.productId, {
          taxIncluded: Boolean(taxBox && taxBox.checked),
          images: mediaUpload ? mediaUpload.images() : [],
        });
        if (disposed) return undefined;
        if (!result.ok) {
          toast.error(result.error.message);
          const hint = pick('admin-media-hint');
          if (hint) hint.textContent = '保存失败：' + result.error.message;
          return undefined;
        }
        toast.success('已保存：' + result.data.taxIncludedLabel + ' · 图片 ' + result.data.images.length + ' 张（演示，仅本机）');
        return load();
      }

      if (target.closest('[data-action="add-param"]')) {
        const host = pick('param-rows');
        if (host) host.appendChild(paramRowNode({ group: '规格参数', label: '', value: '', filterable: false }));
        return undefined;
      }

      if (target.closest('[data-action="remove-param"]')) {
        const row = target.closest('[data-role="param-row"]');
        if (row && row.parentNode) row.parentNode.removeChild(row);
        return undefined;
      }

      if (target.closest('[data-action="save-production"]')) {
        const product = selectedProduct();
        if (!product) return undefined;
        const yieldInput = qs('[data-field="yield-rate"]', page);
        const minBatchInput = qs('[data-field="min-batch"]', page);
        const capInput = qs('[data-field="capacity-cap"]', page);
        const leadInput = qs('[data-field="lead-time"]', page);
        const yieldPct = yieldInput && yieldInput.value !== '' ? Number(yieldInput.value) : null;
        const capRaw = capInput && capInput.value !== '' ? Number(capInput.value) : null;
        const leadRaw = leadInput && leadInput.value !== '' ? Number(leadInput.value) : null;
        const result = await apiRef.saveProductionProfile(product.productId, {
          yieldRate: yieldPct === null ? null : Math.round(yieldPct * 10) / 1000,
          minBatchQty: minBatchInput && minBatchInput.value !== '' ? Number(minBatchInput.value) : null,
          capacityCapPerPeriod: capRaw,
          leadTimeDays: leadRaw,
        });
        if (disposed) return undefined;
        if (!result.ok) return toast.error(result.error.message);
        toast.success('生产参数已保存');
        return load();
      }

      if (target.closest('[data-action="save-profile"]')) {
        const product = selectedProduct();
        if (!product) return undefined;
        const national = qs('[data-field="standard-national"]', page);
        const quality = qs('[data-field="standard-quality"]', page);
        const extra = qs('[data-field="standard-extra"]', page);
        const result = await apiRef.saveProductProfile(product.productId, {
          params: readParamRows(),
          standards: {
            national: national ? national.value : '',
            quality: quality ? quality.value : '',
            extra: extra ? extra.value : '',
          },
        });
        if (disposed) return undefined;
        if (!result.ok) return toast.error(result.error.message);
        toast.success(T.savedProfile);
        return load();
      }

      const lotBtn = target.closest('[data-action="save-lot"]');
      if (lotBtn) {
        const batchId = lotBtn.dataset.id;
        const inputs = readBatchCard(batchId);
        if (!inputs) return undefined;
        const batch = findBatchInState(batchId);
        const payload = { lotNo: inputs.lotInput ? inputs.lotInput.value : '' };
        const costVal = inputs.costInput ? String(inputs.costInput.value).trim() : '';
        const evType = inputs.evidenceType ? inputs.evidenceType.value : '';
        const evRef = inputs.evidenceRef ? String(inputs.evidenceRef.value || '').trim() : '';
        const evNote = inputs.evidenceNote ? String(inputs.evidenceNote.value || '').trim() : '';
        const evFile = inputs.evidenceFile ? String(inputs.evidenceFile.value || '').trim() : '';
        const evExtra = [inputs.evidenceInvoiceNo, inputs.evidenceIssuer, inputs.evidenceDate, inputs.evidenceAmount, inputs.evidenceQty, inputs.evidenceUnit].some((node) => node && String(node.value || '').trim() !== '');
        const oldCost = batch && Number(batch.costCents) > 0 ? (Number(batch.costCents) / 100).toFixed(2) : '';
        const oldEv = batch && batch.costEvidence ? batch.costEvidence : null;
        const evidenceTouched = Boolean(evType || evRef || evNote || evFile || evExtra);
        const costChanged = costVal !== oldCost;
        // 只有成本或凭证发生改动时才走成本链路（必须带凭证）；只改货号不提交 costYuan，避免被要求补凭证
        if (costChanged || evidenceTouched) {
          if (!costVal) return toast.error('请填写批次成本（大于 0，最多两位小数）');
          const evRead = readStructuredEvidence(inputs);
          if (evRead.error) return toast.error(evRead.error);
          payload.costYuan = costVal;
          payload.costEvidence = evRead.costEvidence;
        }
        const result = await apiRef.saveBatchLot(batchId, payload);
        if (disposed) return undefined;
        if (!result.ok) return toast.error(result.error.message);
        if (payload.costYuan) toastAfterCostSave(result, T.savedLot);
        else toast.success(T.savedLot);
        return load();
      }

      const costBtn = target.closest('[data-action="save-cost"]');
      if (costBtn) {
        const batchId = costBtn.dataset.id;
        const inputs = readBatchCard(batchId);
        if (!inputs) return undefined;
        const costVal = inputs.costInput ? String(inputs.costInput.value).trim() : '';
        const evType = inputs.evidenceType ? inputs.evidenceType.value : '';
        const evRef = inputs.evidenceRef ? String(inputs.evidenceRef.value || '').trim() : '';
        if (!costVal) return toast.error('请填写批次成本（大于 0，最多两位小数）');
        const evRead2 = readStructuredEvidence(inputs);
        if (evRead2.error) return toast.error(evRead2.error);
        const result = await apiRef.saveBatchCost(batchId, {
          costYuan: costVal,
          costEvidence: evRead2.costEvidence,
        });
        if (disposed) return undefined;
        if (!result.ok) return toast.error(result.error.message);
        toastAfterCostSave(result, '成本凭证已保存');
        return load();
      }

      const certBtn = target.closest('[data-action="save-cert"]');
      if (certBtn) {
        const batchId = certBtn.dataset.id;
        const inputs = readBatchCard(batchId);
        if (!inputs) return undefined;
        const result = await apiRef.saveBatchCert(batchId, {
          certNo: inputs.certNo ? inputs.certNo.value : '',
          issuer: inputs.issuerPicker ? institutionPicker.readIssuer(inputs.issuerPicker) : (inputs.certIssuer ? inputs.certIssuer.value : ''),
          issuedAt: inputs.certIssued ? inputs.certIssued.value : '',
          validUntil: inputs.certValid ? inputs.certValid.value : '',
          conclusion: inputs.certConclusion ? inputs.certConclusion.value : '',
          fileName: inputs.certFile ? inputs.certFile.value : '',
        });
        if (disposed) return undefined;
        if (!result.ok) return toast.error(result.error.message);
        toast.success(result.data && result.data.expired
          ? '证明已存档，但已过期，补有效证明后才能上架'
          : T.savedCert);
        return load();
      }

      const publishBtn = target.closest('[data-action="publish-batch"]');
      if (publishBtn) {
        const result = await apiRef.publishBatch(publishBtn.dataset.id);
        if (disposed) return undefined;
        if (!result.ok) return toast.error(result.error.message);
        toast.success(T.published);
        return load();
      }

      const saleBtn = target.closest('[data-action="demo-sale"]');
      if (saleBtn) {
        const result = await apiRef.recordBatchSale(saleBtn.dataset.id, 1);
        if (disposed) return undefined;
        if (!result.ok) return toast.error(result.error.message);
        toast.success(T.saleRecorded.replace('{n}', '1'));
        return load();
      }

      const gotoBatch = target.closest('[data-action="goto-batch"]');
      if (gotoBatch) {
        const card = qs('[data-id="' + gotoBatch.dataset.id + '"]', page);
        if (card) {
          if (card.scrollIntoView) card.scrollIntoView({ block: 'center' });
          const details = qs('[data-role="cert-form"]', card);
          if (details) details.open = true;
        }
        return undefined;
      }

      return undefined;
    }),
  );

  load();

  // D3 需求商品合规审核台：自己管加载与事件（本页只给容器），卸载时一并清理
  const stopCompliance = demandCompliance.mount(page);

  return () => {
    disposed = true;
    if (mediaUpload) mediaUpload.dispose();
    for (const off of offs) if (typeof off === 'function') off();
    if (typeof stopCompliance === 'function') stopCompliance();
  };
}

export default { render, mount };
