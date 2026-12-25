/**
 * 页面 · 定期采购任务编辑器 page-plan-edit（#/plans/edit，需登录）
 * 文件：src/js/pages/plan-editor.js｜归属：CR-03 子代理（定期购页面族）
 * 路由：新建 #/plans/edit（可带 ?productId=&specId= 预填）｜编辑 #/plans/edit?id=PL...
 *
 * 结构（docs/09-plan-design.md §4.4 冻结 DOM 契约）：
 *   ① 商品选择（已选商品卡 / [data-action="pick-product"] → [data-role="product-picker"] 浮层）
 *   ② 计划表单（name / qty / 周期类型 [data-action="schedule-kind"] / 各类型参数 / note）
 *   ③ 条件构建器（[data-role="condition-list"]、.condition-row[data-index]、cond-kind / cond-op /
 *      cond-value / remove-condition / add-condition / cond-mode）
 *   ④ 动作与预算（[data-action="action"][data-value=auto|confirm] / budgetCents / autoMaxCents）
 *   ⑤ 试算 [data-action="simulate"] → [data-role="simulate-result"]
 *   ⑥ [data-action="save"] / [data-action="cancel"]
 *
 * 硬要求：草稿放 mount 闭包；改动只重渲染受影响的小区域（商品卡 / 周期参数 / 条件列表 / 试算结果），
 *   绝不整页重建 —— 条件行替换后会显式把焦点还给同一控件。
 * 金额口径：界面按「元」输入，内部一律按「分」存储（price 阈值、预算上限、自动上限）。
 */

import { CONDITION_MODE } from '../core/constants.js';
import { cls, clear, h, on, qs, qsa } from '../core/dom.js';
import { formatCents } from '../core/money.js';
import {
  CONDITION_KIND_ORDER,
  CONDITION_KINDS,
  CONDITION_OPS,
  CONDITION_UNITS,
  CONSUMER_PROTECTION_GUARANTEES,
  PLAN_LIMITS,
  SCHEDULE_KINDS,
  WEEKDAY_LABELS,
  applyUnconditionalAutoPreset,
  buildPriceGuarantee,
  conditionText,
  createCondition,
  createEmptyPlan,
  isoWeekday,
  scheduleText,
  validatePlan,
} from '../core/plan.js';
import planApi from '../api/plan-api.js';
import templateApi from '../api/template-api.js';
import field from '../components/field.js';
import toast from '../components/toast.js';
import emptyState from '../components/empty-state.js';

/** 决策动作 → 中文结论（试算结果区） */
const VERDICT_TEXT = { auto: '满足条件后将自动下单', confirm: '满足条件后将生成待确认采购单', skip: '本次不执行' };
const SKIP_TEXT = {
  'condition-unmet': '条件未满足',
  paused: '任务已暂停',
  'out-of-stock': '商品缺货',
  'budget-exceeded': '超过单次预算上限',
};

const yuanToCents = (text) => {
  const num = Number(String(text === null || text === undefined ? '' : text).replace(/[^\d.-]/g, ''));
  return Number.isFinite(num) ? Math.round(num * 100) : 0;
};
const centsToYuan = (cents) => (Math.round(Number(cents) || 0) / 100).toFixed(2);
/** 条件阈值：price 按元展示，其余按原值 */
const conditionDisplayValue = (condition) => (condition.kind === 'price' ? centsToYuan(condition.value) : String(Number(condition.value) || 0));

/* ------------------------------------------------------------------ *
 * 一、render（纯函数：静态骨架 + 空槽，不发请求）
 * ------------------------------------------------------------------ */

export function render(params = {}) {
  const isEdit = Boolean((params.query || {}).id);
  return h(
    'div',
    { class: 'page__content plan-edit-page', dataset: { role: 'plan-edit', mode: isEdit ? 'edit' : 'create' } },
    h('h1', { class: 'page__title' }, isEdit ? '编辑定期采购任务' : '新建定期采购任务'),
    h('p', { class: 'plan-edit__intro' }, '选好商品与周期即可创建：默认「无忧自动定期购」（无条件每周自动补货）；也可主动添加条件做条件型计划——条件不满足会跳过，不会补单。'),

    // ⓪ 无忧自动定期购预设 + 聚火购消费者保障
    h(
      'section',
      { class: 'card plan-edit__section plan-edit__preset', 'data-role': 'editor-protection', 'aria-label': '聚火购消费者保障与无忧自动定期购预设' },
      h(
        'div',
        { class: 'section__head' },
        h('h2', { class: 'section__title' }, '聚火购消费者保障 · 无忧自动定期购（推荐）'),
        h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'preset-unconditional-auto' }, '无条件自动补货（推荐）'),
      ),
      h('p', { class: 'plan-edit__hint' },
        '一键预设：清除价格 / 库存 / 评分等所有筛选条件，动作=自动下单，周期=每周，保留单次预算与自动下单上限硬保护。保存后到点即自动补货，可随时在定期购页暂停或取消。'),
      h('p', { class: 'plan-edit__hint', 'data-role': 'editor-price-guarantee-policy' },
        '显式保价字段：保存后计划对象带 priceGuarantee = { policy: "catalog-cap-v1", maxUnitPriceCents: 当期目录/规格价, appliesTo: ["auto","confirm"], active: true, source: "consumer-protection" }；计划列表显示「保价：≤目录价」徽标。auto 自动下单与 confirm 待确认均享保价（成交单价取市场价与目录价的较低者，市场低价日不抬价）。'),
      h('ul', { class: 'consumer-protection__list' }, CONSUMER_PROTECTION_GUARANTEES.map((text) => h('li', { class: 'consumer-protection__item' }, text))),
    ),

    // ① 商品
    h(
      'section',
      { class: 'card plan-edit__section', 'aria-label': '选择商品' },
      h('h2', { class: 'section__title' }, '① 选择商品'),
      h('div', { class: 'plan-edit__product', 'data-role': 'product-slot' }),
      h('p', { class: 'field__error', 'data-error-for': 'productId', 'aria-live': 'polite' }),
    ),

    // ② 计划表单
    h(
      'section',
      { class: 'card plan-edit__section', 'aria-label': '采购计划' },
      h('h2', { class: 'section__title' }, '② 采购计划'),
      h('div', { class: 'plan-edit__field', 'data-role': 'name-slot' }),
      h('div', { class: 'plan-edit__field', 'data-role': 'qty-slot' }),
      h('p', { class: 'plan-edit__label' }, '采购周期'),
      h('div', { class: 'plan-edit__kinds', 'data-role': 'schedule-kinds' }),
      h('div', { class: 'plan-edit__params', 'data-role': 'schedule-params' }),
      h('p', { class: 'plan-edit__preview', 'data-role': 'schedule-preview' }),
      h('p', { class: 'field__error', 'data-error-for': 'schedule', 'aria-live': 'polite' }),
      h('div', { class: 'plan-edit__field', 'data-role': 'note-slot' }),
    ),

    // ③ 条件构建器
    h(
      'section',
      { class: 'card plan-edit__section', 'aria-label': '触发条件' },
      h(
        'div',
        { class: 'section__head' },
        h('h2', { class: 'section__title' }, '③ 触发条件'),
        h('div', { class: 'condition-mode', 'data-role': 'cond-mode' }),
      ),
      h('p', { class: 'plan-edit__hint' }, '一条条件都不加 = 无条件按周期直接采购（不做判断）。添加价格/库存等条件后为「条件型计划」：条件不满足会跳过本次，不会补单。最多 6 条。'),
      h('ul', { class: 'condition-list', 'data-role': 'condition-list' }),
      h(
        'div',
        { class: 'condition-foot' },
        h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'add-condition' }, '添加条件'),
        h('span', { class: 'condition-foot__count', 'data-role': 'cond-count' }, ''),
      ),
      h('p', { class: 'field__error', 'data-error-for': 'conditions', 'aria-live': 'polite' }),
    ),

    // ④ 动作与预算
    h(
      'section',
      { class: 'card plan-edit__section', 'aria-label': '触发后的动作与预算' },
      h('h2', { class: 'section__title' }, '④ 触发后的动作与预算'),
      h('div', { class: 'plan-edit__actions', 'data-role': 'action-slot' }),
      h('p', { class: 'field__error', 'data-error-for': 'action', 'aria-live': 'polite' }),
      h('div', { class: 'plan-edit__grid' },
        h('div', { class: 'plan-edit__field', 'data-role': 'budget-slot' }),
        h('div', { class: 'plan-edit__field', 'data-role': 'auto-max-slot' }),
      ),
      h('p', { class: 'plan-edit__hint' }, '说明：单次金额超过「单次预算上限」时，本次直接跳过；超过「自动下单金额上限」时，自动下单会自动降级为待确认采购单。填 0 表示不限。'),
    ),

    // ⑤ 试算
    h(
      'section',
      { class: 'card plan-edit__section', 'aria-label': '试算' },
      h('h2', { class: 'section__title' }, '⑤ 试算一次'),
      h('p', { class: 'plan-edit__hint', 'data-role': 'sim-clock' }, '试算使用当前计划时钟的行情，不会真的下单。'),
      h(
        'div',
        { class: 'plan-edit__actions' },
        h('button', { type: 'button', class: 'btn btn--md btn--secondary', 'data-action': 'simulate' }, '试算当前行情'),
      ),
      h('div', { class: 'plan-sim', 'data-role': 'simulate-result' }),
    ),

    // ⑥ 底部操作
    h(
      'div',
      { class: 'plan-edit__foot' },
      h('button', { type: 'button', class: 'btn btn--lg btn--primary', 'data-action': 'save' }, '保存任务'),
      h('button', { type: 'button', class: 'btn btn--lg btn--secondary', 'data-action': 'cancel' }, '取消'),
    ),

    // 商品选择浮层（页面内浮层，不用全局 Modal，避免与路由卸载竞争）
    h(
      'div',
      { class: 'plan-picker', 'data-role': 'product-picker', hidden: true },
      h('button', { type: 'button', class: 'plan-picker__backdrop', 'data-action': 'close-picker', 'aria-label': '关闭商品选择' }),
      h(
        'div',
        { class: 'plan-picker__panel', role: 'dialog', 'aria-label': '选择商品' },
        h(
          'header',
          { class: 'plan-picker__head' },
          h('h3', { class: 'plan-picker__title' }, '选择商品'),
          h('button', { type: 'button', class: 'plan-picker__close', 'data-action': 'close-picker', 'aria-label': '关闭' }, '✕'),
        ),
        h(
          'div',
          { class: 'plan-picker__search' },
          h('input', {
            type: 'search',
            class: 'input',
            'data-action': 'picker-keyword',
            placeholder: '输入商品名称，例如「抽纸」「洗衣液」',
            'aria-label': '商品关键词',
          }),
        ),
        h('p', { class: 'plan-picker__hint', 'data-role': 'picker-hint' }, '输入关键词开始搜索。'),
        h('ul', { class: 'plan-picker__list', 'data-role': 'picker-list' }),
      ),
    ),
  );
}

/* ------------------------------------------------------------------ *
 * 二、mount
 * ------------------------------------------------------------------ */

export function mount(el, params = {}, ctx = {}) {
  const navigate = ctx.navigate || (() => {});
  const api = ctx.api;
  const store = ctx.store;
  const page = qs('.plan-edit-page', el) || el;
  const isEdit = Boolean((params.query || {}).id);
  const planId = isEdit ? String(params.query.id) : '';
  const user = (store && store.getState && store.getState().user) || null;
  const userId = (user && user.id) || '';

  const offs = [];
  let disposed = false;
  let saving = false;
  let searchTimer = null;
  let searchToken = 0;

  /** 草稿：唯一状态源，改动后只重渲染受影响的小区域。新建默认 = 「无忧自动定期购」预设（无条件 + 每周 + 自动 + 预算保护） */
  let draft = applyUnconditionalAutoPreset(createEmptyPlan(userId, {}), { weekday: isoWeekday(Date.now()) });
  let product = null;
  let pickerItems = [];

  const slots = {
    product: qs('[data-role="product-slot"]', page),
    name: qs('[data-role="name-slot"]', page),
    qty: qs('[data-role="qty-slot"]', page),
    kinds: qs('[data-role="schedule-kinds"]', page),
    params: qs('[data-role="schedule-params"]', page),
    schedulePreview: qs('[data-role="schedule-preview"]', page),
    note: qs('[data-role="note-slot"]', page),
    condList: qs('[data-role="condition-list"]', page),
    condMode: qs('[data-role="cond-mode"]', page),
    condCount: qs('[data-role="cond-count"]', page),
    action: qs('[data-role="action-slot"]', page),
    budget: qs('[data-role="budget-slot"]', page),
    autoMax: qs('[data-role="auto-max-slot"]', page),
    sim: qs('[data-role="simulate-result"]', page),
    simClock: qs('[data-role="sim-clock"]', page),
    picker: qs('[data-role="product-picker"]', page),
    pickerList: qs('[data-role="picker-list"]', page),
    pickerHint: qs('[data-role="picker-hint"]', page),
  };

  /* ---------------------------- 错误定位 ---------------------------- */

  const plainErrorNode = (key) => qs('[data-error-for="' + key + '"]', page);

  const setPlainError = (key, message) => {
    const node = plainErrorNode(key);
    if (!node) return;
    node.textContent = message || '';
    node.classList.toggle('is-visible', Boolean(message));
  };

  const clearErrors = () => {
    for (const name of ['name', 'qty', 'note', 'budgetYuan', 'autoMaxYuan']) {
      const node = qs('[data-field="' + name + '"]', page);
      if (node) field.clearFieldError(node);
    }
    for (const key of ['productId', 'schedule', 'conditions', 'action']) setPlainError(key, '');
  };

  /** validatePlan 的 field → 界面上真正的那块错误位（field.renderField 产物走 setFieldError，其余走独立错误节点） */
  const FIELD_NODE_MAP = {
    name: 'field:name',
    qty: 'field:qty',
    note: 'field:note',
    'guards.budgetCents': 'field:budgetYuan',
    'guards.autoMaxCents': 'field:autoMaxYuan',
    productId: 'plain:productId',
    specId: 'plain:productId',
    conditions: 'plain:conditions',
    action: 'plain:action',
    plan: 'plain:productId',
  };

  const showErrorOf = (fieldKey, message) => {
    const key = String(fieldKey || '');
    const mapped = FIELD_NODE_MAP[key] || (key.indexOf('schedule') === 0 ? 'plain:schedule' : '');
    if (!mapped) {
      // 未知字段：仍然给一个可见落点，避免「toast 一闪而过、看不出哪里错了」
      setPlainError('conditions', message);
      return plainErrorNode('conditions');
    }
    const [kind, name] = mapped.split(':');
    if (kind === 'field') {
      const node = qs('[data-field="' + name + '"]', page);
      if (node) {
        field.setFieldError(node, message);
        return node;
      }
    }
    setPlainError(name, message);
    return plainErrorNode(name);
  };

  /* ---------------------------- ① 商品 ---------------------------- */

  const renderProductCard = (focusSpec) => {
    if (!slots.product) return;
    clear(slots.product);
    if (!draft.productId) {
      slots.product.appendChild(
        emptyState.render({
          icon: '🛒',
          title: '还没有选择商品',
          desc: '先选定要定期采购的商品，周期与条件才有意义。',
          primary: { text: '选择商品', action: 'pick-product' },
        }),
      );
      return;
    }
    const specs = (product && product.specs) || [];
    const spec = specs.find((item) => item.id === draft.specId) || specs[0] || null;
    const delta = spec ? Number(spec.priceDeltaCents) || 0 : 0;
    const listCents = product ? (Number(product.priceCents) || 0) + delta : null;
    // V2-R6：显式保价字段随商品/规格（当期目录价）实时派生，供保存/试算/页面展示
    const guarantee = buildPriceGuarantee({ action: draft.action }, listCents);
    draft.priceGuarantee = guarantee;
    const guaranteeMax = guarantee.maxUnitPriceCents === null ? '' : String(guarantee.maxUnitPriceCents);
    const title = (product && product.title) || (draft.product && draft.product.title) || '已选商品';
    const emoji = (product && product.emoji) || (draft.product && draft.product.emoji) || '🛍️';
    slots.product.appendChild(
      h(
        'div',
        { class: 'plan-product' },
        h('span', { class: 'plan-product__thumb', 'aria-hidden': 'true' }, emoji),
        h(
          'div',
          { class: 'plan-product__ident' },
          h('h3', { class: 'plan-product__title' }, title),
          h('p', { class: 'plan-product__spec' }, '规格：' + ((spec && spec.label) || '默认规格')),
          listCents === null
            ? null
            : h('p', { class: 'plan-product__price' }, '目录价 ' + formatCents(listCents) + '（实际到手价随计划时钟波动）'),
          h('p', { class: 'plan-product__guarantee', 'data-role': 'editor-price-guarantee', 'data-policy': guarantee.policy, 'data-max-unit-cents': guaranteeMax, 'data-active': guarantee.active ? 'true' : 'false' },
            (listCents === null ? '保价：≤目录价（目录价不可得时按市场价）' : '保价：≤目录价 ' + formatCents(listCents)) + ' · auto / confirm 均适用 · 市场更低价照常享受'),
        ),
        specs.length > 1
          ? h(
              'label',
              { class: 'plan-product__spec-select' },
              h('span', { class: 'plan-param__label' }, '采购规格'),
              h(
                'select',
                { class: 'input input--select', 'data-action': 'pick-spec' },
                specs.map((item) =>
                  h(
                    'option',
                    { value: item.id, selected: item.id === draft.specId ? true : null },
                    (item.label || '默认规格') + (Number(item.priceDeltaCents) ? '（' + (Number(item.priceDeltaCents) > 0 ? '+' : '') + centsToYuan(item.priceDeltaCents) + ' 元）' : ''),
                  ),
                ),
              ),
            )
          : null,
        h('div', { class: 'plan-product__actions' }, h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'pick-product' }, '更换商品')),
      ),
    );
    // 局部重渲染后把焦点还给规格选择（避免操作完焦点掉到 body）
    if (focusSpec) {
      const select = qs('[data-action="pick-spec"]', slots.product);
      if (select && typeof select.focus === 'function') select.focus();
    }
  };

  const openPicker = () => {
    if (!slots.picker) return;
    slots.picker.hidden = false;
    page.classList.add('is-picking');
    const input = qs('[data-action="picker-keyword"]', slots.picker);
    if (input) input.focus();
  };

  const closePicker = () => {
    if (!slots.picker) return;
    slots.picker.hidden = true;
    page.classList.remove('is-picking');
    const input = qs('[data-action="picker-keyword"]', slots.picker);
    if (input) input.value = '';
    if (slots.pickerHint) slots.pickerHint.textContent = '输入关键词开始搜索。';
    clear(slots.pickerList);
    pickerItems = [];
  };

  const renderPickerList = (list) => {
    if (!slots.pickerList) return;
    clear(slots.pickerList);
    if (!list.length) return;
    for (const entry of list) {
      const item = entry.product || entry;
      const specs = Array.isArray(item.specs) ? item.specs : [];
      const firstSpecId = (specs[0] && specs[0].id) || item.specId || '';
      slots.pickerList.appendChild(
        h(
          'li',
          { class: 'plan-picker__item', dataset: { id: item.id } },
          h('span', { class: 'plan-picker__thumb', 'aria-hidden': 'true' }, item.emoji || '🛍️'),
          h(
            'span',
            { class: 'plan-picker__info' },
            h('span', { class: 'plan-picker__name' }, item.title),
            h('span', { class: 'plan-picker__sub' }, (item.specLabel || '默认规格') + ' · ' + formatCents(item.priceCents)),
          ),
          specs.length > 1
            ? h(
                'select',
                { class: 'input input--select plan-picker__spec', 'aria-label': '选择规格' },
                specs.map((spec) => h('option', { value: spec.id, selected: spec.id === firstSpecId ? true : null }, spec.label)),
              )
            : null,
          h(
            'button',
            { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'choose-product', 'data-id': item.id, 'data-spec': firstSpecId },
            '选它',
          ),
        ),
      );
    }
  };

  const searchProducts = async (keyword) => {
    const text = String(keyword || '').trim();
    const token = (searchToken += 1);
    if (!text) {
      pickerItems = [];
      if (slots.pickerHint) slots.pickerHint.textContent = '输入关键词开始搜索。';
      renderPickerList([]);
      return;
    }
    if (!api || typeof api.searchProducts !== 'function') {
      if (slots.pickerHint) slots.pickerHint.textContent = '搜索服务不可用，请稍后重试。';
      return;
    }
    if (slots.pickerHint) slots.pickerHint.textContent = '搜索中…';
    const result = await api.searchProducts(text, { page: 1, pageSize: 8 });
    if (disposed || token !== searchToken) return;
    if (!result.ok) {
      if (slots.pickerHint) slots.pickerHint.textContent = result.error.message;
      renderPickerList([]);
      return;
    }
    const list = (result.data && result.data.list) || [];
    pickerItems = list;
    if (slots.pickerHint) slots.pickerHint.textContent = list.length ? '共 ' + result.data.total + ' 个结果，选一个商品' : '没有找到相关商品，换个关键词试试。';
    renderPickerList(list);
  };

  const scheduleSearch = (keyword) => {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => searchProducts(keyword), 280);
  };

  const loadProduct = async (productId, specId) => {
    if (!productId) {
      product = null;
      renderProductCard();
      return;
    }
    if (product && product.id === productId) {
      if (specId) draft.specId = specId;
      renderProductCard();
      return;
    }
    if (!api || typeof api.getProduct !== 'function') {
      renderProductCard();
      return;
    }
    const result = await api.getProduct(productId);
    if (disposed) return;
    if (!result.ok) {
      product = null;
      renderProductCard();
      return;
    }
    product = result.data.product;
    const specs = (product && product.specs) || [];
    if (specId && specs.some((item) => item.id === specId)) draft.specId = specId;
    else if (!draft.specId && specs.length) draft.specId = specs[0].id;
    renderProductCard();
  };

  const chooseProduct = async (button) => {
    const row = button.closest('.plan-picker__item');
    const select = row ? qs('.plan-picker__spec', row) : null;
    const productId = button.dataset.id;
    const specId = (select && select.value) || button.dataset.spec || '';
    draft.productId = productId;
    draft.specId = specId;
    // 名称为空时给一个可用的默认名（2–20 字，符合 validatePlan）
    if (!String(draft.name || '').trim()) {
      const entry = pickerItems.map((item) => item.product || item).find((item) => item.id === productId);
      draft.name = String((entry && entry.title) || '常购商品').slice(0, 8) + ' · 定期采购';
      const control = field.getControl(qs('[data-field="name"]', page));
      if (control) control.value = draft.name;
    }
    setPlainError('productId', '');
    closePicker();
    await loadProduct(productId, specId);
    toast.success('已选择商品');
  };

  const changeSpec = (specId) => {
    draft.specId = specId;
    renderProductCard(true);
  };

  /* ---------------------------- ② 计划表单 ---------------------------- */

  const renderFields = () => {
    clear(slots.name);
    slots.name.appendChild(
      field.renderField({
        name: 'name',
        label: '任务名称',
        value: draft.name,
        required: true,
        maxlength: PLAN_LIMITS.NAME_MAX,
        placeholder: '例如：每周囤抽纸',
        help: PLAN_LIMITS.NAME_MIN + '–' + PLAN_LIMITS.NAME_MAX + ' 个字',
      }),
    );
    clear(slots.qty);
    slots.qty.appendChild(
      field.renderField({
        name: 'qty',
        label: '每次采购数量',
        type: 'number',
        value: String(draft.qty),
        required: true,
        inputmode: 'numeric',
        help: PLAN_LIMITS.QTY_MIN + '–' + PLAN_LIMITS.QTY_MAX + ' 件',
      }),
    );
    clear(slots.note);
    slots.note.appendChild(
      field.renderField({
        name: 'note',
        label: '备注（选填）',
        type: 'textarea',
        value: draft.note,
        maxlength: PLAN_LIMITS.NOTE_MAX,
        help: '最多 ' + PLAN_LIMITS.NOTE_MAX + ' 个字，只给自己看',
      }),
    );
    clear(slots.budget);
    slots.budget.appendChild(
      field.renderField({
        name: 'budgetYuan',
        label: '单次预算上限（元）',
        type: 'number',
        inputmode: 'decimal',
        value: centsToYuan(draft.guards.budgetCents),
        help: '超过它，本次直接跳过；0 = 不限',
      }),
    );
    clear(slots.autoMax);
    slots.autoMax.appendChild(
      field.renderField({
        name: 'autoMaxYuan',
        label: '自动下单金额上限（元）',
        type: 'number',
        inputmode: 'decimal',
        value: centsToYuan(draft.guards.autoMaxCents),
        help: '超过它会降级为待确认采购单；0 = 不限',
      }),
    );
  };

  const renderScheduleKinds = () => {
    if (!slots.kinds) return;
    clear(slots.kinds);
    for (const [kind, label] of Object.entries(SCHEDULE_KINDS)) {
      slots.kinds.appendChild(
        h(
          'button',
          {
            type: 'button',
            class: cls('chip', 'plan-edit__kind', draft.schedule.kind === kind && 'is-active'),
            dataset: { action: 'schedule-kind', kind },
            'aria-pressed': draft.schedule.kind === kind ? 'true' : 'false',
          },
          label,
        ),
      );
    }
  };

  const paramCell = (label, control) => h('label', { class: 'plan-param' }, h('span', { class: 'plan-param__label' }, label), control);

  const numberControl = (paramName, value, min, max, unit, step) =>
    h(
      'span',
      { class: 'plan-param__control' },
      h('input', {
        type: 'number',
        class: 'input plan-param__input',
        dataset: { action: 'schedule-field', field: paramName },
        min: String(min),
        max: String(max),
        step: step || '1',
        inputmode: 'numeric',
        value: String(value),
      }),
      h('span', { class: 'plan-param__unit' }, unit),
    );

  const renderScheduleParams = () => {
    if (!slots.params) return;
    clear(slots.params);
    const schedule = draft.schedule;
    if (schedule.kind === 'weekly') {
      slots.params.appendChild(
        paramCell(
          '星期几',
          h(
            'span',
            { class: 'plan-param__control' },
            h(
              'select',
              { class: 'input input--select plan-param__input', dataset: { action: 'schedule-field', field: 'weekday' } },
              WEEKDAY_LABELS.map((label, index) =>
                h('option', { value: String(index + 1), selected: Number(schedule.weekday) === index + 1 ? true : null }, label),
              ),
            ),
          ),
        ),
      );
    } else if (schedule.kind === 'monthly') {
      slots.params.appendChild(paramCell('每月几号', numberControl('monthDay', schedule.monthDay, 1, 28, '号')));
    } else if (schedule.kind === 'interval') {
      slots.params.appendChild(paramCell('间隔天数', numberControl('everyDays', schedule.everyDays, 1, 365, '天')));
    } else {
      slots.params.appendChild(paramCell('距今天', numberControl('offsetDays', schedule.offsetDays || 0, 0, 365, '天')));
    }
    slots.params.appendChild(paramCell('计划时刻', numberControl('hour', schedule.hour, 0, 23, '点')));
    slots.params.appendChild(paramCell('提前检查天数', numberControl('leadDays', schedule.leadDays, 0, PLAN_LIMITS.LEAD_DAYS_MAX, '天')));
    if (slots.schedulePreview) slots.schedulePreview.textContent = '当前周期：' + scheduleText(draft);
  };

  const setScheduleKind = (kind) => {
    if (!SCHEDULE_KINDS[kind] || draft.schedule.kind === kind) return;
    draft.schedule.kind = kind;
    for (const button of qsa('[data-action="schedule-kind"]', page)) {
      const active = button.dataset.kind === kind;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    renderScheduleParams();
  };

  const changeScheduleField = (name, value) => {
    const numeric = Math.round(Number(value) || 0);
    if (name === 'offsetDays') {
      draft.schedule.offsetDays = Math.max(0, numeric);
      draft.schedule.atDay = draft.schedule.offsetDays;
    } else if (name === 'weekday' || name === 'monthDay' || name === 'everyDays' || name === 'hour' || name === 'leadDays') {
      draft.schedule[name] = numeric;
    } else {
      return;
    }
    if (slots.schedulePreview) slots.schedulePreview.textContent = '当前周期：' + scheduleText(draft);
  };

  /* ---------------------------- ③ 条件构建器 ---------------------------- */

  const buildConditionRow = (condition, index) => {
    const ops = CONDITION_OPS[condition.kind] || [];
    const needsValue = condition.op !== 'in_stock';
    return h(
      'li',
      { class: 'condition-row', dataset: { index: String(index), kind: condition.kind } },
      h(
        'label',
        { class: 'condition-row__cell' },
        h('span', { class: 'condition-row__label' }, '参数'),
        h(
          'select',
          { class: 'input input--select', dataset: { action: 'cond-kind', index: String(index) } },
          CONDITION_KIND_ORDER.map((kind) => h('option', { value: kind, selected: kind === condition.kind ? true : null }, CONDITION_KINDS[kind])),
        ),
      ),
      h(
        'label',
        { class: 'condition-row__cell' },
        h('span', { class: 'condition-row__label' }, '运算符'),
        h(
          'select',
          { class: 'input input--select', dataset: { action: 'cond-op', index: String(index) } },
          ops.map((op) => h('option', { value: op.value, selected: op.value === condition.op ? true : null }, op.label)),
        ),
      ),
      h(
        'label',
        { class: 'condition-row__cell condition-row__cell--value', hidden: needsValue ? null : true },
        h('span', { class: 'condition-row__label' }, '阈值'),
        h(
          'span',
          { class: 'condition-row__control' },
          h('input', {
            type: 'number',
            class: 'input condition-row__input',
            dataset: { action: 'cond-value', index: String(index) },
            step: condition.kind === 'price' ? '0.01' : '1',
            min: '0',
            inputmode: 'decimal',
            value: conditionDisplayValue(condition),
          }),
          h('span', { class: 'condition-row__unit' }, CONDITION_UNITS[condition.kind] || ''),
        ),
      ),
      h('button', { type: 'button', class: 'btn btn--sm btn--ghost text-danger condition-row__remove', dataset: { action: 'remove-condition', index: String(index) } }, '删除'),
      h('p', { class: 'condition-row__preview' }, conditionText(condition)),
    );
  };

  const renderConditionList = () => {
    if (!slots.condList) return;
    clear(slots.condList);
    const items = draft.conditions.items;
    if (!items.length) {
      slots.condList.appendChild(h('li', { class: 'condition-list__empty' }, '暂无条件：无条件自动补货——到点后直接采购（不再筛选价格/库存，不会跳过）。'));
    } else {
      items.forEach((condition, index) => slots.condList.appendChild(buildConditionRow(condition, index)));
    }
    if (slots.condCount) slots.condCount.textContent = items.length + ' / ' + PLAN_LIMITS.MAX_CONDITIONS + ' 条';
    const addButton = qs('[data-action="add-condition"]', page);
    if (addButton) {
      const full = items.length >= PLAN_LIMITS.MAX_CONDITIONS;
      addButton.disabled = full;
      addButton.setAttribute('aria-disabled', full ? 'true' : 'false');
      addButton.title = full ? '最多 ' + PLAN_LIMITS.MAX_CONDITIONS + ' 个条件' : '';
    }
  };

  /** 条件行局部替换：换完把焦点还给同一控件（绝不整页重建，避免输入框失焦） */
  const replaceConditionRow = (index, focusAction) => {
    const row = qs('.condition-row[data-index="' + index + '"]', slots.condList);
    if (!row) return;
    const next = buildConditionRow(draft.conditions.items[index], index);
    row.replaceWith(next);
    const focusTarget = qs('[data-action="' + (focusAction || 'cond-kind') + '"][data-index="' + index + '"]', next);
    if (focusTarget && typeof focusTarget.focus === 'function') focusTarget.focus();
  };

  const changeConditionKind = (index, kind) => {
    const condition = draft.conditions.items[index];
    if (!condition || !CONDITION_KINDS[kind]) return;
    const ops = CONDITION_OPS[kind] || [];
    condition.kind = kind;
    condition.op = ops[0] ? ops[0].value : '>=';
    condition.value = kind === 'price' ? 9900 : kind === 'rating' ? 95 : kind === 'reviewCount' ? 500 : kind === 'sinceLastPurchase' ? 20 : kind === 'leadDays' ? 3 : 10;
    replaceConditionRow(index, 'cond-kind');
  };

  const changeConditionOp = (index, op) => {
    const condition = draft.conditions.items[index];
    if (!condition) return;
    const ops = CONDITION_OPS[condition.kind] || [];
    if (!ops.some((item) => item.value === op)) return;
    condition.op = op;
    replaceConditionRow(index, 'cond-op');
  };

  const changeConditionValue = (index, raw, input) => {
    const condition = draft.conditions.items[index];
    if (!condition) return;
    condition.value = condition.kind === 'price' ? yuanToCents(raw) : Math.max(0, Math.round(Number(raw) || 0));
    if (input) {
      const row = input.closest('.condition-row');
      const preview = row ? qs('.condition-row__preview', row) : null;
      if (preview) preview.textContent = conditionText(condition);
    }
  };

  const addCondition = () => {
    if (draft.conditions.items.length >= PLAN_LIMITS.MAX_CONDITIONS) {
      toast.info('最多只能设置 ' + PLAN_LIMITS.MAX_CONDITIONS + ' 个条件');
      return;
    }
    // 从「无条件」切回条件型：条件不满足会跳过本次，不会补单
    if (draft.conditions.mode === 'none') draft.conditions.mode = 'all';
    draft.conditions.items.push(createCondition('price'));
    renderConditionMode();
    renderConditionList();
    toast.info('已添加条件：条件型计划在条件不满足时会跳过本次，不会补单');
    const index = draft.conditions.items.length - 1;
    const select = qs('[data-action="cond-kind"][data-index="' + index + '"]', slots.condList);
    if (select) select.focus();
  };

  const removeCondition = (index) => {
    if (!Number.isInteger(index) || index < 0 || index >= draft.conditions.items.length) return;
    draft.conditions.items.splice(index, 1);
    renderConditionList();
    const addButton = qs('[data-action="add-condition"]', page);
    if (addButton) addButton.focus();
  };

  const renderConditionMode = () => {
    if (!slots.condMode) return;
    clear(slots.condMode);
    for (const [mode, label] of [['none', '无条件（不筛选）'], ['all', '全部满足'], ['any', '任一满足']]) {
      slots.condMode.appendChild(
        h(
          'button',
          {
            type: 'button',
            class: cls('chip', draft.conditions.mode === mode && 'is-active'),
            dataset: { action: 'cond-mode', mode },
            'aria-pressed': draft.conditions.mode === mode ? 'true' : 'false',
          },
          label,
        ),
      );
    }
  };

  const setConditionMode = (mode) => {
    if (mode !== 'none' && mode !== 'all' && mode !== CONDITION_MODE.any) return;
    if (mode === 'none') {
      // 无条件（不筛选）：清空全部筛选条件
      draft.conditions = { mode: 'none', items: [] };
      renderConditionMode();
      renderConditionList();
      return;
    }
    draft.conditions.mode = mode;
    renderConditionMode();
  };

  /** 一键预设「无条件自动补货（推荐）」：清除所有筛选条件、动作 auto、周期每周、保留预算/自动上限保护 */
  const applyPreset = () => {
    const next = applyUnconditionalAutoPreset(draft, {});
    draft.schedule = next.schedule;
    draft.conditions = next.conditions;
    draft.action = next.action;
    draft.guards = next.guards;
    renderFields();
    renderScheduleKinds();
    renderScheduleParams();
    renderConditionMode();
    renderConditionList();
    renderActionChips();
    toast.success('已切换为「无条件自动补货（推荐）」：每周自动下单，不再筛选价格/库存，保留预算与自动上限保护');
  };

  /* ---------------------------- ④ 动作与预算 ---------------------------- */

  const renderActionChips = () => {
    if (!slots.action) return;
    clear(slots.action);
    for (const [value, label] of [['auto', '自动下单'], ['confirm', '生成待确认采购单']]) {
      slots.action.appendChild(
        h(
          'button',
          {
            type: 'button',
            class: cls('chip', draft.action === value && 'is-active'),
            dataset: { action: 'action', value },
            'aria-pressed': draft.action === value ? 'true' : 'false',
          },
          label,
        ),
      );
    }
  };

  const setAction = (value) => {
    if (value !== 'auto' && value !== 'confirm') return;
    draft.action = value;
    draft.priceGuarantee = buildPriceGuarantee({ action: value }, draft.priceGuarantee && typeof draft.priceGuarantee === 'object' ? draft.priceGuarantee.maxUnitPriceCents : null);
    renderActionChips();
  };

  const changeControl = (name, value) => {
    if (name === 'name') draft.name = value;
    else if (name === 'qty') draft.qty = value;
    else if (name === 'note') draft.note = value;
    else if (name === 'budgetYuan') draft.guards.budgetCents = yuanToCents(value);
    else if (name === 'autoMaxYuan') draft.guards.autoMaxCents = yuanToCents(value);
  };

  /* ---------------------------- ⑤ 试算 ---------------------------- */

  const renderSimConditions = (results) => {
    const list = h('ul', { class: 'plan-sim__conds' });
    if (!results || !results.length) {
      list.appendChild(h('li', { class: 'plans-cond' }, h('span', { class: 'plans-cond__label' }, '未设置条件'), h('span', { class: 'plans-cond__actual' }, '到点直接采购')));
      return list;
    }
    for (const item of results) {
      list.appendChild(
        h(
          'li',
          { class: cls('plans-cond', item.ok ? 'is-ok' : 'is-fail'), dataset: { ok: item.ok ? 'true' : 'false' } },
          h('span', { class: 'plans-cond__mark', 'aria-hidden': 'true' }, item.ok ? '✓' : '✗'),
          h('span', { class: 'plans-cond__label' }, item.label),
          h('span', { class: 'plans-cond__actual' }, item.actualText),
          h('span', { class: 'plans-cond__expect' }, item.expectText ? '期望 ' + item.expectText : ''),
        ),
      );
    }
    return list;
  };

  const renderSimResult = (data) => {
    if (!slots.sim) return;
    clear(slots.sim);
    const decision = data.decision || {};
    const market = data.market || {};
    const clock = data.clock || {};
    slots.sim.appendChild(
      h(
        'div',
        { class: 'plan-sim__head' },
        h('span', { class: 'plan-sim__day' }, '第 ' + (clock.day || 0) + ' 天' + (clock.dateText ? '（' + clock.dateText + '）' : '')),
        h('span', { class: 'plan-sim__market' }, '到手价 ' + formatCents(market.priceCents || 0)
          + (market.priceProtected ? '（计划保价：市场价 ' + formatCents(market.marketPriceCents || 0) + '，按目录价成交）' : '（计划保价：不高于目录价）')
          + ' · ' + (market.inStock ? '库存 ' + market.stock + ' 件' : '缺货')),
      ),
    );
    slots.sim.appendChild(
      h(
        'p',
        { class: cls('plan-sim__verdict', 'is-' + (decision.action || 'skip')) },
        VERDICT_TEXT[decision.action] || '本次不执行',
        decision.action === 'skip' && SKIP_TEXT[decision.skipReason] ? '（' + SKIP_TEXT[decision.skipReason] + '）' : '',
      ),
    );
    slots.sim.appendChild(h('p', { class: 'plan-sim__message' }, decision.message || ''));
    slots.sim.appendChild(
      h('p', { class: 'plan-sim__amount' }, '预估金额 ' + formatCents(decision.totalCents || 0) + '（单价 ' + formatCents(decision.unitPriceCents || 0) + ' × ' + (decision.qty || 0) + ' 件）'),
    );
    slots.sim.appendChild(renderSimConditions(decision.results));
    slots.sim.appendChild(h('p', { class: 'plan-sim__note' }, '这是「第 ' + (clock.day || 0) + ' 天」的行情试算，只做判断，不会下单、也不写执行记录。'));
  };

  const simulate = async () => {
    if (!draft.productId) {
      showErrorOf('productId', '请先选择要定期采购的商品');
      toast.error('请先选择商品，再试算');
      return undefined;
    }
    page.setAttribute('aria-busy', 'true');
    const result = await planApi.simulate(buildDraft());
    page.setAttribute('aria-busy', 'false');
    if (disposed) return undefined;
    if (!result.ok) {
      toast.error(result.error.message);
      return undefined;
    }
    setPlainError('productId', '');
    renderSimResult(result.data);
    return undefined;
  };

  /* ---------------------------- 保存 / 校验 ---------------------------- */

  const buildDraft = () => ({
    ...draft,
    id: planId,
    userId: draft.userId || userId,
    name: String(draft.name || '').trim(),
    note: String(draft.note || '').trim(),
    qty: Number(draft.qty),
  });

  const save = async () => {
    if (saving) return undefined;
    clearErrors();
    const candidate = buildDraft();
    const localError = validatePlan(candidate);
    if (localError) {
      const node = showErrorOf(localError.field, localError.message);
      if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'center', behavior: 'smooth' });
      toast.error(localError.message);
      return undefined;
    }
    saving = true;
    const result = await planApi.savePlan(candidate);
    saving = false;
    if (disposed) return undefined;
    if (!result.ok) {
      const again = validatePlan(candidate);
      showErrorOf(again ? again.field : '', result.error.message);
      toast.error(result.error.message);
      return undefined;
    }
    toast.success(isEdit ? '任务已保存' : '任务已创建');
    navigate('#/plans');
    return undefined;
  };

  /* ---------------------------- 事件（页面根委托） ---------------------------- */

  offs.push(
    on(page, 'click', async (event) => {
      const target = event.target;
      if (!target || !target.closest) return undefined;
      if (target.closest('[data-action="cancel"]')) return navigate('#/plans');
      if (target.closest('[data-action="save"]')) return save();
      if (target.closest('[data-action="simulate"]')) return simulate();
      if (target.closest('[data-action="preset-unconditional-auto"]')) return applyPreset();
      if (target.closest('[data-action="pick-product"]')) return openPicker();
      if (target.closest('[data-action="close-picker"]')) return closePicker();

      const kindButton = target.closest('[data-action="schedule-kind"]');
      if (kindButton) return setScheduleKind(kindButton.dataset.kind);
      const modeButton = target.closest('[data-action="cond-mode"]');
      if (modeButton) return setConditionMode(modeButton.dataset.mode);
      const actionButton = target.closest('[data-action="action"]');
      if (actionButton) return setAction(actionButton.dataset.value);
      if (target.closest('[data-action="add-condition"]')) return addCondition();

      const removeButton = target.closest('[data-action="remove-condition"]');
      if (removeButton) return removeCondition(Number(removeButton.dataset.index));

      const chooseButton = target.closest('[data-action="choose-product"]');
      if (chooseButton) return chooseProduct(chooseButton);
      return undefined;
    }),
  );

  offs.push(
    on(page, 'input', (event) => {
      const target = event.target;
      if (!target || !target.matches) return undefined;
      if (target.matches('[data-action="picker-keyword"]')) {
        scheduleSearch(target.value);
        return undefined;
      }
      if (target.matches('[data-action="cond-value"]')) {
        changeConditionValue(Number(target.dataset.index), target.value, target);
        return undefined;
      }
      if (target.dataset && target.dataset.control) changeControl(target.dataset.control, target.value);
      return undefined;
    }),
  );

  offs.push(
    on(page, 'change', (event) => {
      const target = event.target;
      if (!target || !target.matches) return undefined;
      if (target.matches('[data-action="cond-kind"]')) return changeConditionKind(Number(target.dataset.index), target.value);
      if (target.matches('[data-action="cond-op"]')) return changeConditionOp(Number(target.dataset.index), target.value);
      if (target.matches('[data-action="schedule-field"]')) return changeScheduleField(target.dataset.field, target.value);
      if (target.matches('[data-action="pick-spec"]')) return changeSpec(target.value);
      if (target.dataset && target.dataset.control) changeControl(target.dataset.control, target.value);
      return undefined;
    }),
  );

  offs.push(
    on(document, 'keydown', (event) => {
      if (event.key === 'Escape' && slots.picker && !slots.picker.hidden) {
        event.preventDefault();
        closePicker();
      }
    }),
  );

  /* ---------------------------- 初始化 ---------------------------- */

  const loadClock = async () => {
    const result = await planApi.getClock();
    if (disposed || !result.ok || !slots.simClock) return;
    const data = result.data;
    slots.simClock.textContent = '试算使用「第 ' + (data.day || 0) + ' 天 · ' + (data.dateText || '') + '」的计划时钟行情，不会真的下单。';
  };

  const loadPlan = async () => {
    const result = await planApi.getPlan(planId);
    if (disposed) return;
    if (!result.ok) {
      toast.error(result.error.message);
      navigate('#/plans');
      return;
    }
    const raw = result.data.raw || result.data.plan;
    draft = createEmptyPlan(userId, { ...raw, id: planId, status: raw.status || 'active' });
    draft.action = raw.action === 'auto' ? 'auto' : 'confirm';
    const rawMode = raw.conditions && raw.conditions.mode;
    draft.conditions = rawMode === 'none'
      ? { mode: 'none', items: [] }
      : { mode: rawMode === CONDITION_MODE.any ? CONDITION_MODE.any : CONDITION_MODE.all, items: ((raw.conditions && raw.conditions.items) || []).slice() };
    // 「指定日期」型任务用 offsetDays（plan-api.firstRunAt 读的就是它）
    draft.schedule.offsetDays = Math.max(0, Math.round(Number((raw.schedule && raw.schedule.offsetDays) || 0)) || 0);
    renderFields();
    renderScheduleKinds();
    renderScheduleParams();
    renderConditionMode();
    renderConditionList();
    renderActionChips();
    renderProductCard();
    await loadProduct(draft.productId, draft.specId);
  };

  const initNew = async () => {
    // 「从清单导入」：?template=<id> → 取第一件可用商品预填（计划本身是单商品，其余项提示另建）
    const presetTemplateId = (params.query || {}).template;
    if (presetTemplateId) {
      const applied = await templateApi.useTemplateForPlan(presetTemplateId);
      if (disposed) return;
      if (!applied.ok) {
        toast.error(applied.error.message);
      } else if (applied.data.items.length) {
        const first = applied.data.items[0];
        const recommendation = planApi.recommendDraft(first.productId, { specId: first.specId });
        if (recommendation) {
          draft = createEmptyPlan(userId, { ...recommendation, id: '' });
          draft.qty = first.qty;
          draft.conditions = { mode: recommendation.conditions.mode, items: recommendation.conditions.items.map((item) => ({ ...item })) };
          // 清单数量可能 >1：预算/自动上限补足到「目录价 × 清单数量」，保价范围内自动下单不被误降级
          const unit = Number(recommendation.product && recommendation.product.catalogPriceCents) || 0;
          const guardCents = Math.min(PLAN_LIMITS.BUDGET_MAX_CENTS, Math.max(draft.guards.budgetCents, unit * first.qty));
          draft.guards = { budgetCents: guardCents, autoMaxCents: guardCents };
        }
        const rest = applied.data.items.length - 1;
        if (rest > 0) toast.info('已填入第 1 项，清单里还有 ' + rest + ' 项（计划一次只能买一种商品，可另建任务）');
      }
    }
    // 从商品详情页「加入定期采购」带过来的预填（?productId=&specId=）
    const presetProductId = (params.query || {}).productId;
    if (presetProductId) {
      const recommendation = planApi.recommendDraft(presetProductId, { specId: (params.query || {}).specId });
      if (recommendation) {
        draft = createEmptyPlan(userId, { ...recommendation, id: '' });
        draft.conditions = { mode: recommendation.conditions.mode, items: recommendation.conditions.items.map((item) => ({ ...item })) };
      }
    }
    renderFields();
    renderScheduleKinds();
    renderScheduleParams();
    renderConditionMode();
    renderConditionList();
    renderActionChips();
    renderProductCard();
    if (draft.productId) await loadProduct(draft.productId, draft.specId);
  };

  if (isEdit) loadPlan();
  else initNew();
  loadClock();

  return () => {
    disposed = true;
    if (searchTimer) clearTimeout(searchTimer);
    for (const off of offs) if (typeof off === 'function') off();
  };
}

export default { render, mount };
