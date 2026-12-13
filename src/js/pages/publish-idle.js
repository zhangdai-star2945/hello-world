/**
 * 页面 · 网页端 C 端「发布闲置」 page-publish-idle（#/publish-idle，需登录）
 * ------------------------------------------------------------------
 * 这是主端唯一缺的 C 端核心功能：个人卖家把闲置挂到商城（单规格 / 无批次 / 在售 ≤5 件）。
 *
 * 区块：① 商品图片（1–5 张，本地压缩后存 dataURL）② 闲置信息（标题 / 分类 / 单位 / 售价 /
 *       当初购买价 / 使用时长 / 成色与描述）③ 折旧建议价小字 ④ 发布条（在售状态 + 发布 / 取消）
 *
 * 三条硬约束（与 B 端 pages/products-admin.js 刻意区分）：
 *   · 单规格：不出现多规格编辑器
 *   · 无批次、无合格证明、无检测机构：那是 B 端批次的事
 *   · 图片只存本浏览器（演示环境无后端），因此有单张 150KB / 合计 2MB 两道配额闸门
 *
 * 契约：render(params, ctx) → HTMLElement；mount(el, params, ctx) → cleanup
 * 事件：一律在页面根委托一次（on(page, …) + closest('[data-action="…"]')），不逐个绑。
 * 数据：不直接写存储，一切经 api/idle-api.js（唯一写入口仍在 mock-api）。
 */

import { MESSAGES } from '../core/constants.js';
import { h, qs, clear, on } from '../core/dom.js';
import idleApi from '../api/idle-api.js';
import toast from '../components/toast.js';
import modal from '../components/modal.js';
import { createImageGrid, renderImageSection } from '../components/idle-image-grid.js';
import { createDurationPicker, renderDurationField } from '../components/idle-duration.js';
import {
  IDLE_LIMITS,
  IDLE_UNITS,
  centsToYuan,
  depreciationPriceOf,
  validateIdleDraft,
  yuanToCents,
} from '../core/idle-listing.js';

const T = MESSAGES.idle;

/** 校验失败时把焦点送回对应控件（field 名与 core/idle-listing.js 的校验输出一一对应） */
const FIELD_SELECTORS = {
  images: '[data-action="add-image"]',
  title: '[data-field="title"]',
  categoryId: '[data-field="category"]',
  unit: '[data-field="unit"]',
  priceCents: '[data-field="price"]',
  purchasePriceCents: '[data-field="purchase"]',
  usedDays: '[data-role="duration-chips"]',
  condition: '[data-field="condition"]',
  onSale: '[data-role="on-sale-status"]',
};

/* ------------------------------------------------------------------ *
 * 一、骨架
 * ------------------------------------------------------------------ */

export function render() {
  return h(
    'div',
    { class: 'page__content publish-idle-page', 'data-role': 'publish-idle-page' },
    h('h1', { class: 'page__title' }, T.title),
    h('p', { class: 'idle-lead' }, T.lead),

    renderImageSection(),

    h(
      'section',
      { class: 'card idle-card', 'data-role': 'idle-form', 'aria-label': T.basicsTitle },
      h('div', { class: 'section__head' }, h('h2', { class: 'section__title' }, T.basicsTitle)),
      h(
        'div',
        { class: 'idle-grid' },
        h(
          'label',
          { class: 'field idle-grid__full' },
          h('span', { class: 'field__label' }, T.titleLabel + ' · ' + T.titleMax),
          h('input', {
            class: 'input',
            type: 'text',
            maxlength: String(IDLE_LIMITS.TITLE_MAX),
            'data-field': 'title',
            placeholder: T.titlePlaceholder,
            autocomplete: 'off',
          }),
          h('span', { class: 'idle-counter', 'data-role': 'title-count' }, '0 / ' + IDLE_LIMITS.TITLE_MAX),
        ),
        h(
          'label',
          { class: 'field' },
          h('span', { class: 'field__label' }, T.category),
          h(
            'select',
            { class: 'input', 'data-field': 'category', 'data-role': 'category-select' },
            h('option', { value: '' }, T.categoryPlaceholder),
          ),
        ),
        h(
          'label',
          { class: 'field' },
          h('span', { class: 'field__label' }, T.unit),
          h(
            'select',
            { class: 'input', 'data-field': 'unit' },
            h('option', { value: '' }, T.unitPlaceholder),
            IDLE_UNITS.map((unit) => h('option', { value: unit }, unit)),
          ),
        ),
        h(
          'label',
          { class: 'field' },
          h('span', { class: 'field__label' }, T.price),
          h('input', {
            class: 'input',
            type: 'number',
            min: '0.01',
            step: '0.01',
            inputmode: 'decimal',
            'data-field': 'price',
            placeholder: T.pricePlaceholder,
          }),
          h(
            'span',
            { class: 'idle-dep', 'data-role': 'dep-box' },
            h('span', { class: 'idle-dep__hint', 'data-role': 'dep-hint', hidden: true }),
            h('span', { class: 'idle-dep__manual', 'data-role': 'price-manual', hidden: true }, T.depManual),
          ),
        ),
        h(
          'label',
          { class: 'field' },
          h('span', { class: 'field__label' }, T.purchase + ' · ' + T.optional),
          h('input', {
            class: 'input',
            type: 'number',
            min: '0.01',
            step: '0.01',
            inputmode: 'decimal',
            'data-field': 'purchase',
            placeholder: T.purchasePlaceholder,
          }),
          h('span', { class: 'idle-hint' }, T.purchaseHint),
        ),
      ),

      renderDurationField(),

      h(
        'label',
        { class: 'field idle-grid__full' },
        h('span', { class: 'field__label' }, T.condition + ' · ' + T.optional),
        h('textarea', {
          class: 'input idle-textarea',
          rows: '3',
          maxlength: String(IDLE_LIMITS.CONDITION_MAX),
          'data-field': 'condition',
          placeholder: T.conditionPlaceholder,
        }),
        h('span', { class: 'idle-counter', 'data-role': 'condition-count' }, '0 / ' + IDLE_LIMITS.CONDITION_MAX),
      ),
    ),

    h(
      'div',
      { class: 'idle-actions' },
      h(
        'p',
        { class: 'idle-status', 'data-role': 'on-sale-status' },
        T.onSaleStatus.replace('{n}', '—').replace('{max}', String(IDLE_LIMITS.MAX_ON_SALE)),
      ),
      h(
        'div',
        { class: 'idle-actions__buttons' },
        h('a', { class: 'btn btn--md btn--secondary', href: '#/profile' }, T.cancel),
        h('button', { type: 'button', class: 'btn btn--md btn--primary', 'data-action': 'submit-idle' }, T.submit),
      ),
    ),
  );
}

/* ------------------------------------------------------------------ *
 * 二、页面逻辑
 * ------------------------------------------------------------------ */

export function mount(el, params = {}, ctx = {}) {
  const apiRef = ctx.idleApi || idleApi;
  const navigate = typeof ctx.navigate === 'function' ? ctx.navigate : () => {};
  const page = qs('.publish-idle-page', el) || el;
  const offs = [];
  let disposed = false;
  let busy = false;

  const state = {
    /** 用户手动改过售价：true 时不再被折旧估算覆盖（再改购买价/时长会解除） */
    manualPrice: false,
    applyingPrice: false,
    onSaleCount: 0,
  };

  const pick = (role) => qs('[data-role="' + role + '"]', page);
  const field = (name) => qs('[data-field="' + name + '"]', page);
  const valueOf = (name) => {
    const node = field(name);
    return node ? String(node.value === undefined || node.value === null ? '' : node.value).trim() : '';
  };

  const grid = createImageGrid(page);
  const duration = createDurationPicker(page, { onChange: () => refreshDepreciation({ resetManual: true }) });

  /* ---------------- 折旧自动定价 ---------------- */

  const applyPrice = (cents) => {
    const input = field('price');
    if (!input) return;
    state.applyingPrice = true;
    input.value = centsToYuan(cents);
    state.applyingPrice = false;
  };

  /**
   * 折旧估算（核心交互规则）
   *   · 购买价与使用时长**都有效**时才自动填「售价」，并在售价下方给出说明文案
   *   · 用户手动改过售价 → 标记「已手动修改」，不再自动覆盖
   *   · 再改购买价 / 使用时长 → 重新开启自动填充（本次策略，见回执）
   *   · 清空购买价或时长 → 停止自动计算（已填的售价保持不动，不反向清空）
   * @param {{ resetManual?:boolean }} [options]
   */
  const refreshDepreciation = (options = {}) => {
    if (options.resetManual) state.manualPrice = false;
    const hint = pick('dep-hint');
    const manual = pick('price-manual');
    const purchase = yuanToCents(valueOf('purchase'));
    const current = duration.value();
    const hasInputs = purchase !== null && purchase > 0 && current.usedDays !== null;
    if (!hasInputs) {
      if (hint) {
        hint.hidden = true;
        hint.textContent = '';
      }
      if (manual) manual.hidden = true;
      return null;
    }
    const estimate = depreciationPriceOf({
      purchasePriceCents: purchase,
      usedDays: current.usedDays,
      categoryId: valueOf('category'),
    });
    if (!estimate.ok) {
      if (hint) {
        hint.hidden = true;
        hint.textContent = '';
      }
      return null;
    }
    if (hint) {
      hint.hidden = false;
      hint.textContent = T.depHint.replace('{text}', estimate.text);
    }
    if (manual) manual.hidden = !state.manualPrice;
    if (!state.manualPrice) applyPrice(estimate.suggestCents);
    return estimate;
  };

  /* ---------------- 表单读取 ---------------- */

  /** 「元」文本 → 分；非法文本返回 -1（交给校验报错，不能静默当"没填"） */
  const centsField = (name) => {
    const raw = valueOf(name);
    if (!raw) return '';
    const cents = yuanToCents(raw);
    return cents === null ? -1 : cents;
  };

  const readDraft = () => {
    const price = centsField('price');
    const purchase = centsField('purchase');
    const used = duration.value();
    return {
      images: grid.images(),
      title: valueOf('title'),
      categoryId: valueOf('category'),
      unit: valueOf('unit'),
      priceCents: price === '' || price < 0 ? 0 : price,
      purchasePriceCents: purchase === '' || purchase < 0 ? (purchase === -1 ? -1 : null) : purchase,
      usedDays: used.usedDays,
      usedLabel: used.usedLabel,
      condition: valueOf('condition'),
    };
  };

  /* ---------------- 状态条 / 计数 ---------------- */

  const paintOnSale = () => {
    const node = pick('on-sale-status');
    if (!node) return;
    const full = state.onSaleCount >= IDLE_LIMITS.MAX_ON_SALE;
    node.textContent = full
      ? T.onSaleFull.replace('{max}', String(IDLE_LIMITS.MAX_ON_SALE))
      : T.onSaleStatus.replace('{n}', String(state.onSaleCount)).replace('{max}', String(IDLE_LIMITS.MAX_ON_SALE));
    node.classList.toggle('idle-status--full', full);
  };

  const paintCounters = () => {
    const title = pick('title-count');
    if (title) title.textContent = valueOf('title').length + ' / ' + IDLE_LIMITS.TITLE_MAX;
    const condition = pick('condition-count');
    if (condition) condition.textContent = valueOf('condition').length + ' / ' + IDLE_LIMITS.CONDITION_MAX;
  };

  /* ---------------- 发布 ---------------- */

  const focusField = (name) => {
    const target = qs(FIELD_SELECTORS[name] || '[data-field="title"]', page);
    if (!target || typeof target.focus !== 'function') return;
    try {
      target.focus();
    } catch (error) {
      /* 忽略：无头环境可能不支持 focus */
    }
    if (typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'center' });
  };

  const setBusy = (value) => {
    const button = qs('[data-action="submit-idle"]', page);
    if (!button) return;
    button.disabled = value;
    button.classList.toggle('is-loading', value);
    button.textContent = value ? T.submitting : T.submit;
    button.setAttribute('aria-busy', value ? 'true' : 'false');
  };

  const submit = async () => {
    if (busy || disposed) return null;
    const draft = readDraft();
    // 页面即时校验（与 api 层同一份口径：在售上限 → 图片 → 标题 → 分类/单位 → 价格 → 时长）
    const invalid = validateIdleDraft(draft, { onSaleCount: state.onSaleCount });
    if (invalid) {
      toast.error(invalid.message);
      focusField(invalid.field);
      return { ok: false, field: invalid.field };
    }
    busy = true;
    setBusy(true);
    const result = await apiRef.publishIdle(draft);
    if (disposed) return result;
    busy = false;
    setBusy(false);
    if (!result.ok) {
      toast.error(result.error.message);
      if (result.error.field) focusField(result.error.field);
      if (result.error.code === 'IDLE_ON_SALE_LIMIT') loadContext();
      return result;
    }
    const product = result.data && result.data.product;
    state.onSaleCount = (result.data && Number(result.data.onSaleCount)) || state.onSaleCount + 1;
    paintOnSale();
    toast.success(T.published);
    if (product && product.id) navigate('#/product/' + encodeURIComponent(product.id));
    return result;
  };

  /* ---------------- 数据加载 ---------------- */

  const paintCategories = (categories) => {
    const select = pick('category-select');
    if (!select) return;
    clear(select);
    select.appendChild(h('option', { value: '' }, T.categoryPlaceholder));
    for (const category of categories || []) {
      select.appendChild(h('option', { value: category.id }, category.name));
    }
  };

  const loadContext = async () => {
    const result = await apiRef.getPublishContext();
    if (disposed) return;
    if (!result.ok) {
      toast.error(result.error.message);
      return;
    }
    paintCategories(result.data.categories);
    state.onSaleCount = Number(result.data.onSaleCount) || 0;
    paintOnSale();
  };

  /* ---------------- 事件（全部在页面根委托） ---------------- */

  offs.push(
    on(page, 'click', (event) => {
      const target = event.target;
      if (!target || !target.closest) return undefined;

      if (target.closest('[data-action="add-image"]')) {
        grid.openPicker();
        return undefined;
      }

      const remove = target.closest('[data-action="remove-image"]');
      if (remove) {
        grid.remove(Number(remove.dataset.index));
        return undefined;
      }

      const preview = target.closest('[data-action="preview-image"]');
      if (preview) {
        grid.preview(Number(preview.dataset.index));
        return undefined;
      }

      const chip = target.closest('[data-action="pick-duration"]');
      if (chip) {
        duration.pickKey(chip.dataset.key);
        return undefined;
      }

      if (target.closest('[data-action="submit-idle"]')) {
        submit();
        return undefined;
      }

      return undefined;
    }),
  );

  offs.push(
    on(page, 'change', (event) => {
      const target = event.target;
      if (!target || !target.closest) return undefined;

      if (target.matches('[data-role="image-input"]')) {
        const input = target;
        // 清空选择放在 finally 语义里：允许再次选同一张图（否则 change 不触发）
        grid.addFiles(input.files).then(() => {
          if (input) input.value = '';
        });
        return undefined;
      }

      if (target.matches('[data-field="category"]')) {
        // 分类改变会换折旧年限：只刷新说明文案；未手动改价时才重算售价
        refreshDepreciation({ resetManual: state.manualPrice === false });
        return undefined;
      }

      if (target.matches('[data-field="purchase"]')) {
        refreshDepreciation({ resetManual: true });
        return undefined;
      }

      if (target.matches('[data-field="used-amount"], [data-field="used-unit"]')) {
        duration.refreshCustom();
        return undefined;
      }

      return undefined;
    }),
  );

  offs.push(
    on(page, 'input', (event) => {
      const target = event.target;
      if (!target || !target.closest) return undefined;

      if (target.matches('[data-field="title"], [data-field="condition"]')) {
        paintCounters();
        return undefined;
      }

      // 手动改售价 → 标记「已手动修改」，此后不再自动覆盖（程序写入不触发 input，不会被误判）
      if (target.matches('[data-field="price"]') && !state.applyingPrice) {
        state.manualPrice = true;
        const manual = pick('price-manual');
        if (manual) manual.hidden = false;
        return undefined;
      }

      // 购买价：输入过程中不打断（change 时才重算），避免边打边跳价
      return undefined;
    }),
  );

  grid.paint();
  duration.paint();
  paintCounters();
  paintOnSale();
  loadContext();

  return () => {
    disposed = true;
    for (const off of offs) if (typeof off === 'function') off();
    grid.dispose();
    modal.close();
  };
}

export default { render, mount };
