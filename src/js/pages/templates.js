/**
 * 我的清单（订单清单/模板）
 * 路由 #/templates —— 列表：名称 / 商品数 / 最近使用 / 加入购物车 / 用于定期购 / 重命名 / 删除
 */
import { h, qs, clear } from '../core/dom.js';
import templateApi from '../api/template-api.js';
import emptyState from '../components/empty-state.js';
import toast from '../components/toast.js';
import modal from '../components/modal.js';
import { formatCents } from '../core/money.js';

const formatDate = (ts) => {
  const value = Number(ts);
  if (!Number.isFinite(value) || value <= 0) return '从未使用';
  const date = new Date(value);
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
};

function rowNode(template) {
  const count = Array.isArray(template.items) ? template.items.length : 0;
  return h(
    'article',
    { class: 'template-row', 'data-role': 'template-row', dataset: { id: template.id } },
    h('div', { class: 'template-row__head' },
      h('h3', { class: 'template-row__name', 'data-role': 'template-name' }, template.name),
      h('span', { class: 'template-row__meta' }, count + ' 种商品 · 使用 ' + (Number(template.useCount) || 0) + ' 次')),
    h('p', { class: 'template-row__meta' }, '最近使用：' + formatDate(template.lastUsedAt)),
    h('div', { class: 'template-row__actions' },
      h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'apply', 'data-id': template.id }, '加入购物车'),
      h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'to-plan', 'data-id': template.id }, '用于定期购'),
      h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'rename', 'data-id': template.id }, '重命名'),
      h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'delete', 'data-id': template.id }, '删除')),
  );
}

export function render() {
  return h(
    'div',
    { class: 'page__content template-page' },
    h('section', { class: 'card' },
      h('div', { class: 'section__head' }, h('h1', { class: 'section__title' }, '我的清单')),
      h('p', { class: 'template-page__hint' },
        '清单只保存商品和数量，不保存价格；每次使用都按当时的实时价格结算，价格有变化会提示。'),
      h('div', { class: 'template-list', 'data-role': 'template-list' }, h('div', { class: 'skeleton skeleton--row' }))),
  );
}

export function mount(el, params, ctx) {
  let disposed = false;
  const host = qs('[data-role="template-list"]', el);
  const navigate = (ctx && ctx.navigate) || ((hash) => { window.location.hash = hash; });
  let cache = [];

  const load = async () => {
    const result = await templateApi.listTemplates();
    if (disposed || !host) return;
    clear(host);
    if (!result.ok) {
      host.appendChild(emptyState.render({ icon: '📋', title: '加载失败', desc: result.error.message }));
      return;
    }
    cache = result.data.list;
    if (!cache.length) {
      host.appendChild(emptyState.render({ icon: '📋', title: '还没有保存过清单', desc: '在购物车勾选商品后点「保存为清单」。' }));
      return;
    }
    cache.forEach((template) => host.appendChild(rowNode(template)));
  };

  const showApplyReport = (rows, summary) => {
    if (!Array.isArray(rows)) return;
    const notes = rows
      .filter((row) => row.message)
      .map((row) => (row.titleSnapshot || row.productId) + '：' + row.message);
    if (!notes.length) return;
    toast.info(notes.join('；'));
  };

  const onClick = async (event) => {
    const apply = event.target.closest('[data-action="apply"]');
    const toPlan = event.target.closest('[data-action="to-plan"]');
    const rename = event.target.closest('[data-action="rename"]');
    const remove = event.target.closest('[data-action="delete"]');

    if (apply) {
      const result = await templateApi.applyTemplateToCart(apply.dataset.id);
      if (disposed) return;
      if (!result.ok) return toast.error(result.error.message);
      const added = Array.isArray(result.data.added) ? result.data.added : [];
      // applyTemplateToCart 返回 { added, failed, summary }（没有 rows 字段）；失败/不可用行带 message，作为提示信息展示
      showApplyReport(Array.isArray(result.data.failed) ? result.data.failed : [], result.data.summary);
      toast.success('已加入购物车 ' + added.length + ' 项');
      return load();
    }
    if (toPlan) {
      const result = await templateApi.useTemplateForPlan(toPlan.dataset.id);
      if (disposed) return;
      if (!result.ok) return toast.error(result.error.message);
      showApplyReport(result.data.rows, result.data.summary);
      navigate('#/plans/edit?template=' + encodeURIComponent(toPlan.dataset.id));
      return undefined;
    }
    if (rename) {
      const current = cache.find((item) => item.id === rename.dataset.id);
      const field = h('input', { class: 'input', type: 'text', maxlength: '20', value: current ? current.name : '' });
      const confirmed = await modal.confirm({
        title: '重命名清单',
        content: field,
        confirmText: '保存',
        cancelText: '取消',
      });
      if (disposed || !confirmed) return;
      const result = await templateApi.renameTemplate(rename.dataset.id, field.value);
      if (disposed) return;
      if (!result.ok) return toast.error(result.error.message);
      toast.success('已重命名');
      return load();
    }
    if (remove) {
      const confirmed = await modal.confirm({ title: '删除这份清单？', confirmText: '删除', cancelText: '取消' });
      if (disposed || !confirmed) return;
      const result = await templateApi.deleteTemplate(remove.dataset.id);
      if (disposed) return;
      if (!result.ok) return toast.error(result.error.message);
      toast.success('已删除');
      return load();
    }
    return undefined;
  };

  el.addEventListener('click', onClick);
  load();
  return () => {
    disposed = true;
    el.removeEventListener('click', onClick);
  };
}

export default { render, mount };
