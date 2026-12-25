/**
 * 我的清单（订单清单/模板）
 * 路由 #/templates —— 列表：名称 / 商品数 / 最近使用 / 一键设为每周自动定期购 / 加入购物车 / 用于定期购 / 重命名 / 删除
 * 消费者保障（2026-12-24）：清单复购说明 + 一键转「无条件 + 自动下单 + 每周」定期购（保价、预算硬保护、可随时暂停/取消）
 */
import { h, qs, clear } from '../core/dom.js';
import templateApi from '../api/template-api.js';
import { getLongTermSelfUseEligibility } from '../api/consumer-eligibility-api.js';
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

function rowNode(template, eligibility) {
  const count = Array.isArray(template.items) ? template.items.length : 0;
  const useCount = Number(template.useCount) || 0;
  // R4：复购进度只看真实已支付未全额退款订单（helper 同步只读）；useCount 仅展示，不再决定资格
  const tpl = eligibility && eligibility.template ? eligibility.template : null;
  const matchedTotal = tpl ? Number(tpl.templateRepurchaseOrders) || 0 : 0;
  const required = tpl ? Number(tpl.requiredOrders) || 2 : 2;
  const ownMatched = tpl && Array.isArray(tpl.matchedOrders) ? tpl.matchedOrders.filter((item) => item.templateId === template.id).length : 0;
  return h(
    'article',
    { class: 'template-row', 'data-role': 'template-row', dataset: { id: template.id } },
    h('div', { class: 'template-row__head' },
      h('h3', { class: 'template-row__name', 'data-role': 'template-name' }, template.name),
      h('span', { class: 'template-row__meta' }, count + ' 种商品 · 使用 ' + useCount + ' 次')),
    h('p', { class: 'template-row__meta' }, '最近使用：' + formatDate(template.lastUsedAt)),
    h('p', { class: 'template-row__recur', 'data-role': 'template-recur' },
      '清单复购：已累计清单复购订单 ' + matchedTotal + '/' + required + '（仅计已支付未全额退款订单）'
        + ' · 本清单匹配 ' + ownMatched + ' 笔'
        + (tpl && tpl.ok ? (ownMatched > 0 ? ' ✓ 已达标' : ' · 整体已达标（本清单未贡献）') : '')
        + (useCount ? ' · 已使用 ' + useCount + ' 次（仅展示）' : '')),
    h('div', { class: 'template-row__actions' },
      h('button', { type: 'button', class: 'btn btn--sm btn--primary template-row__auto', 'data-action': 'weekly-auto', 'data-id': template.id }, '一键设为每周自动定期购'),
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
    h('section', { class: 'card template-page__protection', 'data-role': 'template-protection', 'aria-label': '清单复购与消费者保障' },
      h('h2', { class: 'section__title' }, '清单复购 · 聚火购消费者保障'),
      h('p', { class: 'template-page__hint' },
        '一键设为每周自动定期购：对清单内当前可购商品逐个创建「无条件自动补货、每周、自动下单」的定期购计划——清除价格/库存等筛选条件，不再等降价；预算与自动上限按当期目录价 × 数量设置，成交价不高于当期目录价（市场更低价照常享受）。'),
      h('p', { class: 'template-page__hint' },
        '已存在相同的每周无条件自动计划会跳过并说明，不会重复下单；创建后可在「定期购」随时暂停、启用或删除，订单未发货可申请售后退款。自定义了价格/库存等条件的计划，条件不满足会跳过，不会补单。'),
      h('p', { class: 'template-page__hint', 'data-role': 'template-recur-hint' },
        '「清单复购」只看真实成交：清单被应用（加入购物车 / 用于定期购 / 一键设为每周自动定期购成功）后，完成 2 笔真实订单且订单已支付、未全额退款/未取消，订单行覆盖该次清单快照的全部商品、规格与数量，才计入清单复购订单（可来自同一或不同清单；同一订单只计 1 次；退款/取消/待付款不计；自动定期购订单满足条件同样计入）。「使用 N 次」仅展示，不决定资格。长期自用资格（个人大额需求豁免）需同时满足：① 无条件自动定期购 + 至少 1 笔真实已支付未退款的自动订单；② 清单复购订单 ≥ 2 笔。清单按当时价结算，不锁定历史价格。'),
    ),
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
    let eligibility = null;
    try { eligibility = getLongTermSelfUseEligibility(''); } catch (error) { eligibility = null; }
    if (!cache.length) {
      host.appendChild(emptyState.render({ icon: '📋', title: '还没有保存过清单', desc: '在购物车勾选商品后点「保存为清单」。' }));
      return;
    }
    cache.forEach((template) => host.appendChild(rowNode(template, eligibility)));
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
    const weeklyAuto = event.target.closest('[data-action="weekly-auto"]');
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
    if (weeklyAuto) {
      // 一键转每周自动定期购：逐 SKU 创建无条件 auto 周计划；重复跳过并说明；全部不可购报错；成功刷新使用次数
      const result = await templateApi.createWeeklyAutoPlansFromTemplate(weeklyAuto.dataset.id);
      if (disposed) return undefined;
      if (!result.ok) {
        toast.error(result.error.message);
        return undefined;
      }
      if (result.data.createdCount > 0) toast.success(result.data.message || ('已创建 ' + result.data.createdCount + ' 个每周自动定期购计划'));
      else toast.info(result.data.message || '清单内商品均已有每周自动定期购计划，无需重复创建');
      await load();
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
