/**
 * 需求悬赏单 · 合规审核台（挂在 B 端「商品管理」页，demo：生产经理兼任平台审核）
 * ------------------------------------------------------------------
 * 平台权力边界（用户裁定）：**只审合法性**。
 *   系统自动检查（类目 / 违禁词 / 执行标准号 / 批次货号 / 证明完整性 / 证明有效期）——机器能判的机器判
 *   人工只审两件事：①执行标准号是否适用该品类 ②证明是否对应本商品
 * 通过 → 商品 status='listed' 上架；不通过 → 打回（企业共 3 次提交机会，第 3 次仍不过 → rejected 作废）。
 *
 * 演示环境不新建 admin 登录账号：审核由生产经理（factory）兼任，页面上必须标注。
 */

import { h, qs, clear } from '../core/dom.js';
import bountyProductApi from '../api/bounty-product-api.js';
import toast from './toast.js';
import emptyState from './empty-state.js';
import { formatCents } from '../core/money.js';
import { DEMO_REVIEWER_NOTE } from '../core/demand-bounty.js';

export function render() {
  return h(
    'section',
    { class: 'card demand-compliance', 'data-role': 'demand-compliance' },
    h(
      'div',
      { class: 'section__head' },
      h('h2', { class: 'section__title' }, '需求商品 · 合规审核'),
      h('span', { class: 'demand-compliance__count', 'data-role': 'compliance-count' }, '—'),
    ),
    h('p', { class: 'demand-compliance__note', 'data-role': 'reviewer-note' }, DEMO_REVIEWER_NOTE),
    h('p', { class: 'demand-page__hint' },
      '平台只审合法性：类目 / 违禁词 / 证明完整性由系统自动判，人工只核两条 —— 执行标准号是否适用该品类、证明是否对应本商品。'),
    h('div', { class: 'demand-compliance__list', 'data-role': 'compliance-list' },
      h('div', { class: 'skeleton skeleton--row' })),
  );
}

function autoCheckList(auto) {
  const items = (auto && auto.items) || [];
  return h('ul', { class: 'demand-review__items', 'data-role': 'compliance-auto' },
    ...items.map((item) => h('li', { class: 'demand-review__item', dataset: { ok: item.ok ? '1' : '0' } },
      h('span', { class: 'demand-review__mark' }, item.ok ? '✓' : '✗'),
      h('span', { class: 'demand-review__label' }, item.label),
      h('span', { class: 'demand-review__detail' }, item.detail))));
}

function reviewCard(product) {
  return h(
    'article',
    { class: 'demand-review', 'data-role': 'compliance-item', dataset: { product: product.productId } },
    h('div', { class: 'demand-card__head' },
      h('h3', { class: 'demand-review__title' }, product.title),
      h('span', { class: 'tag tag--warning', 'data-role': 'compliance-status' }, product.statusLabel || product.status)),
    h('p', { class: 'demand-card__meta' },
      '商品 ' + product.productId + ' · 悬赏单 ' + product.demandId + (product.demandTitle ? ' · ' + product.demandTitle : '')),
    h('p', { class: 'demand-card__meta' }, '提交机会：已用 ' + product.certAttempts + '/' + product.certAttemptsMax),
    h('p', { class: 'demand-card__nums' }, formatCents(product.priceCents) + ' / 件 · 批次货号 ' + ((product.lot && product.lot.lotNo) || '—')),
    h('p', { class: 'demand-card__meta' },
      '执行标准号：' + (product.standardCode || '—')
      + ' · 检测机构：' + ((product.cert && product.cert.issuer) || '—')),
    h('p', { class: 'demand-card__meta' },
      '证明编号：' + ((product.cert && product.cert.certNo) || '—')
      + ' · 有效期至：' + ((product.cert && product.cert.validUntilLabel) || '—')
      + (product.cert && product.cert.expired ? '（已过期）' : '')),
    autoCheckList(product.autoCheck),
    h('div', { class: 'demand-review__manual' },
      h('p', { class: 'demand-review__subtitle' }, '人工核验（两件事）'),
      h('label', { class: 'demand-review__check' },
        h('input', { type: 'checkbox', 'data-field': 'manual-standard', 'data-product': product.productId }),
        h('span', null, '执行标准号适用该品类')),
      h('label', { class: 'demand-review__check' },
        h('input', { type: 'checkbox', 'data-field': 'manual-cert', 'data-product': product.productId }),
        h('span', null, '证明对应本商品（品名 / 规格一致）'))),
    h('label', { class: 'field' },
      h('span', { class: 'field__label' }, '打回理由（不通过时必填，≥2 字）'),
      h('input', {
        class: 'input',
        type: 'text',
        maxlength: '80',
        'data-field': 'review-note',
        'data-product': product.productId,
        placeholder: '例如 执行标准号与品类不符 / 证明品名不是本商品',
      })),
    h('div', { class: 'demand-card__actions' },
      h('button', {
        type: 'button',
        class: 'btn btn--sm btn--primary',
        'data-action': 'review-pass',
        'data-product': product.productId,
        disabled: product.autoCheck && product.autoCheck.ok ? null : 'disabled',
      }, '审核通过并上架'),
      h('button', {
        type: 'button',
        class: 'btn btn--sm btn--secondary',
        'data-action': 'review-reject',
        'data-product': product.productId,
      }, '不通过（打回）')),
  );
}

/**
 * 挂载审核台：自己管加载与事件（页面只负责给一个容器）。
 * @param {HTMLElement} host [data-role="demand-compliance"] 内的列表容器或其父节点
 * @returns {Function} cleanup
 */
export function mount(host, options = {}) {
  let disposed = false;
  const root = host && host.matches && host.matches('[data-role="demand-compliance"]')
    ? host
    : (host && qs('[data-role="demand-compliance"]', host)) || host;
  if (!root) return () => {};
  const apiRef = options.api || bountyProductApi;
  const list = qs('[data-role="compliance-list"]', root);
  const count = qs('[data-role="compliance-count"]', root);

  const paint = (data) => {
    if (!list) return;
    clear(list);
    const pending = Array.isArray(data.pending) ? data.pending : [];
    if (count) count.textContent = pending.length ? pending.length + ' 件待审' : '无待审';
    if (!pending.length) {
      list.appendChild(emptyState.render({ icon: '✅', title: '暂无待审的需求商品', desc: '企业生成商品后，会在这里等待合规审核。' }));
      return;
    }
    pending.forEach((product) => list.appendChild(reviewCard(product)));
  };

  const load = async () => {
    const result = await apiRef.listComplianceQueue();
    if (disposed) return;
    if (!result.ok) {
      if (list) {
        clear(list);
        list.appendChild(emptyState.render({ icon: '🔒', title: '无权查看审核台', desc: result.error.message }));
      }
      return;
    }
    paint(result.data);
  };

  const onClick = async (event) => {
    const pass = event.target.closest('[data-action="review-pass"]');
    const reject = event.target.closest('[data-action="review-reject"]');
    if (!pass && !reject) return;
    const id = (pass || reject).dataset.product;
    const card = (pass || reject).closest('[data-role="compliance-item"]');
    const check = (field) => {
      const node = card ? qs('[data-field="' + field + '"]', card) : null;
      return Boolean(node && node.checked);
    };
    const noteNode = card ? qs('[data-field="review-note"]', card) : null;
    const payload = pass
      ? {
        action: 'pass',
        manual: { standardApplicable: check('manual-standard'), certMatchesProduct: check('manual-cert') },
      }
      : { action: 'reject', note: noteNode ? String(noteNode.value || '') : '' };
    const result = await apiRef.reviewDemandProduct(id, payload);
    if (disposed) return;
    if (!result.ok) return toast.error(result.error.message);
    if (result.data.action === 'pass') {
      toast.success('审核通过：商品已上架（库存按成交数量）');
    } else if (result.data.final) {
      toast.show('第 3 次提交仍不合法，商品已作废（悬赏单已关闭）', { type: 'warn' });
    } else {
      toast.show('已打回，企业还可修改 ' + result.data.attemptsLeft + ' 次', { type: 'info' });
    }
    return load();
  };

  root.addEventListener('click', onClick);
  load();
  return () => {
    disposed = true;
    root.removeEventListener('click', onClick);
  };
}

export default { render, mount };
