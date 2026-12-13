/**
 * 发布需求（D1）：C 端购物者 / B 端采购侧
 * 路由 #/demand-new
 */
import { h, qs } from '../core/dom.js';
import api from '../api/mock-api.js';
import bountyApi from '../api/bounty-api.js';
import toast from '../components/toast.js';
import { router } from '../router.js';
import { DEMAND_UNITS, DEMAND_LIMITS } from '../core/demand-bounty.js';

const yuanToCents = (text) => {
  const raw = String(text || '').trim();
  if (!raw) return NaN;
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) return NaN;
  return Math.round(Number(raw) * 100);
};

export function render(params = {}) {
  return h(
    'div',
    { class: 'page__content demand-form-page' },
    h(
      'section',
      { class: 'card' },
      h('div', { class: 'section__head' }, h('h1', { class: 'section__title' }, '发布需求')),
      h('p', { class: 'demand-page__hint' }, '需求会公开在「需求广场」，所有供货企业都能看到并认领。'),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '需求标题'),
        h('input', { class: 'input', type: 'text', 'data-field': 'title', maxlength: String(DEMAND_LIMITS.titleMax), placeholder: '例如 五常大米 稻花香2号 500 斤' })),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '详细描述（选填）'),
        h('textarea', { class: 'input', 'data-field': 'description', rows: '3', maxlength: String(DEMAND_LIMITS.descMax), placeholder: '规格、品质、包装要求等' })),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '分类'),
        h('select', { class: 'input', 'data-field': 'category' }, h('option', { value: '' }, '请选择分类'))),
      h('div', { class: 'demand-form__row' },
        h('label', { class: 'field' },
          h('span', { class: 'field__label' }, '需求数量'),
          h('input', { class: 'input', type: 'number', min: '1', step: '1', 'data-field': 'qty', placeholder: '500' })),
        h('label', { class: 'field' },
          h('span', { class: 'field__label' }, '单位'),
          h('select', { class: 'input', 'data-field': 'unit' }, ...DEMAND_UNITS.map((unit) => h('option', { value: unit }, unit))))) ,
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '期望单价（元 / 单位）'),
        h('input', { class: 'input', type: 'number', min: '0.01', step: '0.01', 'data-field': 'price', placeholder: '例如 6.80' })),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '期望交付日期（选填）'),
        h('input', { class: 'input', type: 'date', 'data-field': 'deadline' })),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '期望地区（选填）'),
        h('input', { class: 'input', type: 'text', 'data-field': 'region', maxlength: '20', placeholder: '例如 上海市' })),
      h('div', { class: 'demand-form__actions' },
        h('button', { type: 'button', class: 'btn btn--lg btn--primary', 'data-action': 'publish' }, '发布需求'),
        h('a', { class: 'btn btn--lg btn--secondary', href: '#/demands' }, '返回广场')),
    ),
  );
}

export function mount(el, params, ctx) {
  let disposed = false;
  const navigate = (ctx && ctx.navigate) || ((hash) => router.navigate(hash));
  const pick = (field) => qs('[data-field="' + field + '"]', el);

  api.getCategories().then((result) => {
    if (disposed || !result.ok) return;
    const select = pick('category');
    if (!select) return;
    // 注意：getCategories() 的 data **本身就是数组**（{ok:true, data:[...]}），没有 .list；
    // 这里同时兼容两种返回形状，避免再踩「解构错层」的坑。
    const list = Array.isArray(result.data) ? result.data : ((result.data && result.data.list) || []);
    list.forEach((item) => {
      select.appendChild(h('option', { value: item.id }, item.name));
    });
  });

  const onSubmit = async () => {
    const deadlineText = pick('deadline') ? pick('deadline').value : '';
    const payload = {
      title: pick('title') ? pick('title').value : '',
      description: pick('description') ? pick('description').value : '',
      categoryId: pick('category') ? pick('category').value : '',
      targetQty: pick('qty') ? Number(pick('qty').value) : 0,
      targetUnit: pick('unit') ? pick('unit').value : '',
      targetPriceCents: yuanToCents(pick('price') ? pick('price').value : ''),
      deliveryDeadline: deadlineText ? new Date(deadlineText + 'T23:59:59').getTime() : null,
      region: pick('region') ? pick('region').value : '',
    };
    const result = await bountyApi.publishBounty(payload);
    if (disposed) return;
    if (!result.ok) {
      toast.error(result.error.message);
      return;
    }
    toast.success('已发布，正在广场公开展示');
    navigate('#/demand/' + encodeURIComponent(result.data.demand.id));
  };

  const onClick = (event) => {
    if (event.target.closest('[data-action="publish"]')) onSubmit();
  };
  el.addEventListener('click', onClick);
  return () => {
    disposed = true;
    el.removeEventListener('click', onClick);
  };
}

export default { render, mount };
