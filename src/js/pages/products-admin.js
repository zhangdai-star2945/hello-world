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

/** 一个批次的卡片 */
function batchNode(batch) {
  const done = batch.status === BATCH_STATUS.done;
  const soldOut = batch.listing === LISTING_STATUS.soldOut;
  return h(
    'article',
    { class: cls('admin-batch', 'admin-batch--' + (batch.listing || 'not-ready')), dataset: { id: batch.batchId, listing: batch.listing || 'not-ready' } },
    h(
      'div',
      { class: 'admin-batch__head' },
      h('span', { class: 'admin-batch__emoji', 'aria-hidden': 'true' }, batch.emoji || '🛍️'),
      h(
        'div',
        { class: 'admin-batch__ident' },
        h('p', { class: 'admin-batch__title' }, batch.title + (batch.specLabel ? ' · ' + batch.specLabel : '')),
        h('p', { class: 'admin-batch__id' }, batch.batchId),
      ),
      h('span', { class: cls('tag', 'tag--' + TONE(batch.listing)) }, batch.listingLabel || listingStatusLabel(batch.listing)),
    ),
    h(
      'p',
      { class: 'admin-batch__facts' },
      T.sellableQty + ' ' + batch.sellableQty + ' 件 · ' + T.soldQty + ' ' + batch.soldQty + ' 件'
      + (done ? '' : ' · 尚未完工入库'),
    ),
    // 货号
    h(
      'div',
      { class: 'admin-batch__lot' },
      h('label', { class: 'field' }, h('span', { class: 'field__label' }, T.lotNo),
        h('input', { class: 'input', type: 'text', 'data-field': 'lot-no', value: batch.lotNo || '', placeholder: T.lotNoPlaceholder })),
      h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'save-lot', 'data-id': batch.batchId }, T.saveLot),
    ),
    // 生产成本（随该批次上传；展示在商详售价下方，不填则不展示）
    h(
      'div',
      { class: 'admin-batch__cost' },
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '生产成本（元）'),
        h('input', {
          class: 'input',
          type: 'number',
          min: '0.01',
          step: '0.01',
          'data-field': 'cost-yuan',
          value: Number(batch.costCents) > 0 ? (Number(batch.costCents) / 100).toFixed(2) : '',
          placeholder: '例如 12.50',
        })),
      h('p', { class: 'admin-hint' }, '填写后将展示在商品详情页售价下方，用于向买家说明价格构成。不填则不展示。'),
    ),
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

export function mount(el, params = {}, ctx = {}) {
  const apiRef = ctx.productAdminApi || productAdminApi;
  const page = qs('.products-admin-page', el) || el;
  const offs = [];
  let disposed = false;
  let state = { products: [], tasks: { pendingCert: [], soldOut: [], total: 0 }, selectedId: '' };

  const pick = (role) => qs('[data-role="' + role + '"]', page);
  const selectedProduct = () => state.products.find((item) => item.productId === state.selectedId) || state.products[0] || null;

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
        const result = await apiRef.saveBatchLot(batchId, {
      lotNo: inputs && inputs.lotInput ? inputs.lotInput.value : '',
      // 成本以「元」提交，后端归一为整数分；留空 → null（商详不展示）
      costYuan: inputs && inputs.costInput ? inputs.costInput.value : '',
    });
        if (disposed) return undefined;
        if (!result.ok) return toast.error(result.error.message);
        toast.success(T.savedLot);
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
    for (const off of offs) if (typeof off === 'function') off();
    if (typeof stopCompliance === 'function') stopCompliance();
  };
}

export default { render, mount };
