/**
 * 组件 · 表单字段（label + 控件 + 帮助文案 + 内联错误 + aria-live）
 * 统一结构（01 §2.4 / §3 账号链路五件套）：
 *   <div class="field" data-field="{name}">
 *     <label for="{id}">…</label>
 *     <div class="field__control">…</div>
 *     <p class="field__help" id="help-{name}">…</p>
 *     <p class="field__error" id="err-{name}" aria-live="polite">…</p>
 *   </div>
 */

import { h, qs, qsa, on, cls } from '../core/dom.js';
import { scorePassword } from '../core/security.js';
import { MESSAGES, SEARCH_LIMITS } from '../core/constants.js';
import { normalizeText } from '../core/search.js';

const nextId = (() => {
  let seq = 0;
  return (name) => {
    seq += 1;
    return 'f-' + String(name || 'field') + '-' + seq;
  };
})();

/**
 * 渲染单个字段
 * @param {{
 *   name: string, label?: string, type?: string, value?: string|boolean, placeholder?: string,
 *   help?: string, error?: string, required?: boolean, disabled?: boolean, readonly?: boolean,
 *   autocomplete?: string, inputmode?: string, maxlength?: number, pattern?: string, rows?: number,
 *   options?: Array<{value:string,label:string,disabled?:boolean}>, prefix?: string, suffix?: Node,
 *   tag?: boolean, hidden?: boolean, id?: string, className?: string, enterkeyhint?: string,
 *   onInput?: Function, onBlur?: Function, onChange?: Function, onEnter?: Function
 * }} spec
 * @returns {HTMLElement}
 */
export function renderField(spec = {}) {
  const {
    name,
    label = '',
    type = 'text',
    value = '',
    placeholder = '',
    help = '',
    error = '',
    required = false,
    disabled = false,
    readonly = false,
    autocomplete,
    inputmode,
    maxlength,
    pattern,
    rows = 3,
    options = [],
    prefix,
    suffix,
    hidden = false,
    id,
    className,
    enterkeyhint,
    onInput,
    onBlur,
    onChange,
    onEnter,
  } = spec;

  const fieldId = id || nextId(name);
  // QA-03 修复：错误/帮助节点的 id 必须按实例唯一（同一 name 可能同页渲染两次），否则 aria-describedby 指向错误节点
  const describedBy = [error ? fieldId + '-error' : '', help ? fieldId + '-help' : ''].filter(Boolean).join(' ');

  let control;
  if (type === 'textarea') {
    control = h('textarea', {
      id: fieldId,
      class: 'input input--textarea',
      rows,
      placeholder,
      maxlength,
      disabled,
      readonly,
      'data-control': name,
      'aria-describedby': describedBy || null,
      'aria-invalid': error ? 'true' : null,
      onInput: (e) => onInput && onInput(e.target.value, e),
      onBlur: (e) => onBlur && onBlur(e.target.value, e),
    });
    control.value = String(value || '');
  } else if (type === 'select') {
    control = h(
      'select',
      {
        id: fieldId,
        class: 'input input--select',
        disabled,
        'data-control': name,
        'aria-describedby': describedBy || null,
        'aria-invalid': error ? 'true' : null,
        onChange: (e) => onChange && onChange(e.target.value, e),
        onBlur: (e) => onBlur && onBlur(e.target.value, e),
      },
      h('option', { value: '' }, placeholder || '请选择'),
      options.map((option) => h('option', { value: option.value, disabled: option.disabled }, option.label)),
    );
    control.value = String(value || '');
  } else if (type === 'checkbox') {
    control = h('input', {
      id: fieldId,
      class: 'checkbox__input',
      type: 'checkbox',
      checked: value === true,
      disabled,
      'data-control': name,
      'aria-describedby': describedBy || null,
      onChange: (e) => onChange && onChange(e.target.checked, e),
      onBlur: (e) => onBlur && onBlur(e.target.checked, e),
    });
  } else if (type === 'radio') {
    control = h(
      'div',
      { class: 'radio-group', role: 'radiogroup', 'aria-describedby': describedBy || null },
      options.map((option) =>
        h(
          'label',
          { class: cls('radio-card', option.value === value && 'is-selected') },
          h('input', {
            type: 'radio',
            name: fieldId,
            value: option.value,
            checked: option.value === value,
            disabled: disabled || option.disabled,
            'data-control': name,
            onChange: () => onChange && onChange(option.value),
          }),
          h('span', { class: 'radio-card__label' }, option.label),
          option.desc ? h('span', { class: 'radio-card__desc' }, option.desc) : null,
        ),
      ),
    );
  } else {
    control = h('input', {
      id: fieldId,
      class: 'input',
      type,
      placeholder,
      maxlength,
      pattern,
      disabled,
      readonly,
      autocomplete,
      inputmode,
      enterkeyhint,
      'data-control': name,
      'aria-describedby': describedBy || null,
      'aria-invalid': error ? 'true' : null,
      onInput: (e) => onInput && onInput(e.target.value, e),
      onBlur: (e) => onBlur && onBlur(e.target.value, e),
      onChange: (e) => onChange && onChange(e.target.value, e),
      onKeydown: (e) => {
        if (e.key === 'Enter' && onEnter) {
          e.preventDefault();
          onEnter(e.target.value, e);
        }
      },
    });
    control.value = String(value === undefined || value === null ? '' : value);
  }

  const prefixNode = prefix ? h('span', { class: 'field__prefix', 'aria-hidden': 'true' }, prefix) : null;

  const controlWrap = h(
    'div',
    { class: cls('field__control', type === 'checkbox' && 'field__control--checkbox') },
    prefixNode,
    type === 'checkbox'
      ? h(
          'label',
          { class: 'checkbox', for: fieldId },
          control,
          h('span', { class: 'checkbox__box', 'aria-hidden': 'true' }, '✓'),
          spec.checkboxLabel ? h('span', { class: 'checkbox__text' }, spec.checkboxLabel) : null,
        )
      : control,
    suffix || null,
  );

  const fieldEl = h(
    'div',
    {
      class: cls('field', 'field--' + type, error && 'has-error', className),
      dataset: { field: name },
      hidden: hidden || null,
    },
    type === 'checkbox'
      ? null
      : h(
          'label',
          { class: 'field__label', for: fieldId },
          label || name,
          required ? h('span', { class: 'field__required', 'aria-hidden': 'true' }, '*') : null,
          spec.skippable ? h('span', { class: 'tag tag--muted' }, '可跳过') : null,
        ),
    controlWrap,
    help ? h('p', { class: 'field__help', id: fieldId + '-help' }, help) : null,
    h('p', {
      class: cls('field__error', error && 'is-visible'),
      id: fieldId + '-error',
      'data-error-for': name,
      'aria-live': 'polite',
    }, error || ''),
    spec.extra || null,
  );

  return fieldEl;
}

/** 设置字段错误（同时维护 aria-invalid / has-error） */
export function setFieldError(fieldEl, message) {
  if (!fieldEl) return;
  const node = qs('[data-error-for]', fieldEl) || qs('.field__error', fieldEl);
  const control = qs('[data-control]', fieldEl) || qs('input, select, textarea', fieldEl);
  if (node) {
    node.textContent = message || '';
    node.classList.toggle('is-visible', Boolean(message));
  }
  fieldEl.classList.toggle('has-error', Boolean(message));
  if (control) {
    if (message) control.setAttribute('aria-invalid', 'true');
    else control.removeAttribute('aria-invalid');
  }
}

export function clearFieldError(fieldEl) {
  setFieldError(fieldEl, '');
}

export function getControl(fieldEl) {
  if (!fieldEl) return null;
  return qs('[data-control]', fieldEl) || qs('input, select, textarea', fieldEl);
}

export function getFieldValue(fieldEl) {
  const control = getControl(fieldEl);
  if (!control) return '';
  if (control.type === 'checkbox') return control.checked;
  if (control.type === 'radio') {
    const checked = qsa('input[type="radio"]', fieldEl).find((node) => node.checked);
    return checked ? checked.value : '';
  }
  return control.value;
}

export function setFieldValue(fieldEl, value) {
  const control = getControl(fieldEl);
  if (!control) return;
  if (control.type === 'checkbox') control.checked = value === true;
  else control.value = value === undefined || value === null ? '' : String(value);
}

export function isFieldDisabled(fieldEl) {
  const control = getControl(fieldEl);
  return Boolean(control && control.disabled);
}

/** 焦点定位到字段并滚动到视口中央（提交校验失败时使用，01 §5.4） */
export function focusField(fieldEl) {
  const control = getControl(fieldEl);
  if (!control) return;
  if (typeof control.focus === 'function') control.focus();
  if (typeof control.scrollIntoView === 'function') {
    try {
      control.scrollIntoView({ block: 'center', behavior: 'smooth' });
    } catch (error) {
      control.scrollIntoView();
    }
  }
}

/** 表单级错误条（网络失败时使用：role="alert" + 重试按钮） */
export function renderFormError(message, onRetry) {
  return h(
    'div',
    { class: cls('form-error', message && 'is-visible'), 'data-role': 'form-error', role: 'alert' },
    h('span', { class: 'form-error__text' }, message || ''),
    onRetry
      ? h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'retry', onClick: () => onRetry() }, '重试')
      : null,
  );
}

/* ------------------------------------------------------------------ *
 * 共享搜索框（CR-01 01b §4）：首页 / 结果页 / 分类页 / 顶栏共用同一套实现
 *   renderSearch(spec)   → 返回 <form role="search"> 元素
 *   bindSearch(form, spec) → 绑定提交 / 联想 / 键盘导航，返回解绑函数
 * 全站只有这一份检索提交与联想实现（01b §9.6「不得两处各写一份」）。
 * ------------------------------------------------------------------ */

let searchSeq = 0;

/**
 * @param {{
 *   id?: string, value?: string, placeholder?: string, submitLabel?: string,
 *   label?: string, size?: 'md'|'lg', panelId?: string, className?: string,
 *   error?: string, role?: string
 * }} spec
 */
export function renderSearch(spec = {}) {
  searchSeq += 1;
  const id = spec.id || 'search-input-' + searchSeq;
  const panelId = spec.panelId || id + '-suggest';
  const size = spec.size === 'lg' ? 'lg' : 'md';

  const input = h('input', {
    id,
    class: 'input input--search',
    type: 'search',
    inputmode: 'search',
    autocomplete: 'off',
    enterkeyhint: 'search',
    maxlength: String(SEARCH_LIMITS.QUERY_MAX),
    placeholder: spec.placeholder || MESSAGES.search.placeholder,
    'data-field': 'searchKeyword',
    role: 'combobox',
    'aria-expanded': 'false',
    'aria-autocomplete': 'list',
    'aria-controls': panelId,
    'aria-describedby': id + '-error',
  });
  input.value = spec.value === undefined || spec.value === null ? '' : String(spec.value);

  const panel = h('ul', {
    class: 'suggest-panel',
    id: panelId,
    role: 'listbox',
    'data-role': 'suggest-panel',
    hidden: true,
  });

  return h(
    'form',
    {
      class: cls('search-form', 'search-form--' + size, spec.className),
      role: 'search',
      novalidate: true,
      'data-role': spec.role || 'search-form',
      onSubmit: (event) => event.preventDefault(),
    },
    h('label', { class: 'sr-only', for: id }, spec.label || '搜索商品'),
    h(
      'div',
      { class: 'search-form__box' },
      h('span', { class: 'search-form__icon', 'aria-hidden': 'true' }, '🔍'),
      input,
      h('button', { type: 'submit', class: 'btn btn--primary search-form__submit', 'data-action': 'search' }, spec.submitLabel || MESSAGES.search.button),
    ),
    panel,
    h(
      'p',
      {
        class: 'search-form__error',
        id: id + '-error',
        'data-error-for': 'searchKeyword',
        'aria-live': 'polite',
      },
      spec.error || '',
    ),
  );
}

/** 表单内联错误（空 / 非法关键词） */
export function setSearchError(form, message) {
  if (!form) return;
  const node = qs('[data-error-for="searchKeyword"]', form);
  if (node) node.textContent = message || '';
  form.classList.toggle('has-error', Boolean(message));
  const input = qs('[data-field="searchKeyword"]', form);
  if (input) {
    if (message) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }
}

/** 取当前输入值 */
export function getSearchValue(form) {
  const input = form ? qs('[data-field="searchKeyword"]', form) : null;
  return input ? String(input.value || '') : '';
}

/**
 * 绑定搜索行为（01b §4.2 提交校验 / §4.3 联想建议）
 * @param {HTMLFormElement} form renderSearch() 的返回值
 * @param {{
 *   onSubmit?: (keyword:string)=>void,
 *   fetchSuggest?: (keyword:string)=>Promise<Array<{word:string,count:number,type?:string}>>,
 *   onInput?: (value:string)=>void,
 *   focusOnMount?: boolean
 * }} spec
 * @returns {() => void} 解绑函数
 */
export function bindSearch(form, spec = {}) {
  if (!form) return () => {};
  const input = qs('[data-field="searchKeyword"]', form);
  const panel = qs('[data-role="suggest-panel"]', form);
  if (!input) return () => {};
  const offs = [];
  let options = [];
  let activeIndex = -1;
  let seq = 0;

  const closePanel = () => {
    if (!panel) return;
    panel.hidden = true;
    panel.textContent = '';
    options = [];
    activeIndex = -1;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  };

  const paintActive = () => {
    if (!panel) return;
    const items = qsa('[role="option"]', panel);
    items.forEach((item, index) => {
      const active = index === activeIndex;
      item.setAttribute('aria-selected', String(active));
      item.classList.toggle('is-active', active);
    });
    if (activeIndex >= 0 && items[activeIndex]) input.setAttribute('aria-activedescendant', items[activeIndex].id);
    else input.removeAttribute('aria-activedescendant');
  };

  /** 只渲染文本节点，禁止用 innerHTML 拼接用户输入（防 XSS） */
  const renderSuggest = (rows) => {
    if (!panel) return;
    panel.textContent = '';
    options = (rows || []).slice(0, SEARCH_LIMITS.SUGGEST_MAX);
    if (!options.length) {
      closePanel();
      return;
    }
    const normalizedQuery = normalizeText(input.value);
    options.forEach((row, index) => {
      const word = String(row.word || '');
      const normalizedWord = normalizeText(word);
      const hitIndex = normalizedQuery ? normalizedWord.indexOf(normalizedQuery) : -1;
      const label = h('span', { class: 'suggest-panel__word' });
      if (hitIndex >= 0) {
        label.appendChild(document.createTextNode(word.slice(0, hitIndex)));
        label.appendChild(h('strong', null, word.slice(hitIndex, hitIndex + normalizedQuery.length)));
        label.appendChild(document.createTextNode(word.slice(hitIndex + normalizedQuery.length)));
      } else {
        label.textContent = word;
      }
      panel.appendChild(
        h(
          'li',
          {
            class: 'suggest-panel__item',
            id: panel.id + '-opt-' + index,
            role: 'option',
            'aria-selected': 'false',
            dataset: { index: String(index), word },
            onClick: () => submit(word),
            onMouseenter: () => {
              activeIndex = index;
              paintActive();
            },
          },
          label,
          row.count ? h('span', { class: 'suggest-panel__count' }, MESSAGES.search.suggestCount.replace('{n}', String(row.count))) : null,
        ),
      );
    });
    panel.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    activeIndex = -1;
    paintActive();
  };

  const requestSuggest = async () => {
    if (typeof spec.fetchSuggest !== 'function') return;
    const keyword = String(input.value || '').trim();
    seq += 1;
    const current = seq;
    if (!normalizeText(keyword)) {
      closePanel();
      return;
    }
    let rows = [];
    try {
      rows = await spec.fetchSuggest(keyword);
    } catch (error) {
      rows = [];
    }
    if (current !== seq) return;
    renderSuggest(Array.isArray(rows) ? rows : []);
  };

  /** 提交前置校验（01b §4.2）：空值与纯标点都不发起检索、不写事件 */
  const submit = (rawKeyword) => {
    const keyword = String(rawKeyword === undefined || rawKeyword === null ? input.value : rawKeyword).trim();
    if (!keyword) {
      setSearchError(form, MESSAGES.search.emptyQuery);
      input.focus();
      return false;
    }
    if (!normalizeText(keyword)) {
      setSearchError(form, MESSAGES.search.invalidQuery);
      input.focus();
      return false;
    }
    setSearchError(form, '');
    input.value = keyword;
    closePanel();
    if (typeof spec.onSubmit === 'function') spec.onSubmit(keyword);
    return true;
  };

  offs.push(
    on(form, 'submit', (event) => {
      event.preventDefault();
      submit();
    }),
  );
  offs.push(
    on(input, 'input', () => {
      setSearchError(form, '');
      if (typeof spec.onInput === 'function') spec.onInput(input.value);
      requestSuggest();
    }),
  );
  offs.push(
    on(input, 'focus', () => {
      if (normalizeText(input.value)) requestSuggest();
    }),
  );
  offs.push(
    on(input, 'keydown', (event) => {
      if (event.key === 'ArrowDown' && options.length) {
        event.preventDefault();
        activeIndex = (activeIndex + 1) % options.length;
        paintActive();
        return;
      }
      if (event.key === 'ArrowUp' && options.length) {
        event.preventDefault();
        activeIndex = activeIndex <= 0 ? options.length - 1 : activeIndex - 1;
        paintActive();
        return;
      }
      if (event.key === 'Escape') {
        closePanel();
        return;
      }
      if (event.key === 'Enter' && activeIndex >= 0 && options[activeIndex]) {
        event.preventDefault();
        submit(options[activeIndex].word);
      }
    }),
  );
  offs.push(
    on(document, 'click', (event) => {
      if (!form.contains(event.target)) closePanel();
    }),
  );
  offs.push(
    on(input, 'blur', () => {
      setTimeout(() => {
        if (!form.contains(document.activeElement)) closePanel();
      }, 120);
    }),
  );

  if (spec.focusOnMount) input.focus();

  return () => {
    for (const off of offs) if (typeof off === 'function') off();
  };
}

/** 密码强度条（3 段，01 §5.2） */
export function renderPasswordStrength() {
  const bars = [1, 2, 3].map((index) => h('span', { class: 'strength__bar', dataset: { segment: String(index) } }));
  const label = h('span', { class: 'strength__label', 'data-role': 'strength-label' }, '');
  const help = h('p', { class: 'strength__help', 'data-role': 'strength-help', 'aria-live': 'polite' }, '');
  const el = h('div', { class: 'strength', 'data-role': 'password-strength', dataset: { level: 'none' } }, h('div', { class: 'strength__bars' }, bars), label, help);
  return el;
}

/** 更新强度条 */
export function updatePasswordStrength(el, password) {
  if (!el) return null;
  const result = password ? scorePassword(password) : { level: 'none', label: '', help: '', segments: 0 };
  el.setAttribute('data-level', result.level);
  for (const bar of qsa('.strength__bar', el)) {
    const index = Number(bar.dataset.segment);
    bar.classList.toggle('is-on', index <= (result.segments || 0));
  }
  const label = qs('[data-role="strength-label"]', el);
  const help = qs('[data-role="strength-help"]', el);
  if (label) label.textContent = result.label || '';
  if (help) help.textContent = result.help || '';
  return result;
}

/** 密码显示 / 隐藏切换按钮（44×44 触控区） */
export function renderPasswordToggle(getInput) {
  let shown = false;
  return h(
    'button',
    {
      type: 'button',
      class: 'field__toggle',
      'data-action': 'toggle-password',
      'aria-label': '显示密码',
      onClick: (event) => {
        shown = !shown;
        const input = typeof getInput === 'function' ? getInput() : getInput;
        if (input) input.type = shown ? 'text' : 'password';
        event.currentTarget.textContent = shown ? '隐藏' : '显示';
        event.currentTarget.setAttribute('aria-label', shown ? '隐藏密码' : '显示密码');
      },
    },
    '显示',
  );
}

/* ------------------------------------------------------------------ *
 * 短信验证码按钮控制器（01 §5.1 / R2）
 * 倒计时基于「发送成功时刻 + 60s」计算，页面刷新后用 api.getSmsCodeState() 的
 * remainingSeconds 恢复 → 倒计时连续，既不重置也不卡死。
 * ------------------------------------------------------------------ */

/**
 * @param {{
 *   button: HTMLButtonElement, tipEl?: HTMLElement,
 *   request: () => Promise<{ok:boolean,data?:object,error?:object}>,
 *   onSent?: (data:object)=>void, onError?: (error:object)=>void
 * }} spec
 */
export function bindCodeButton(spec = {}) {
  const { button, tipEl, request, onSent, onError } = spec;
  let timer = null;
  let endAt = 0;
  const defaultLabel = MESSAGES.code.getCode;

  const stop = () => {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  };

  const paint = () => {
    if (!button) return;
    const remain = Math.max(0, Math.ceil((endAt - Date.now()) / 1000));
    if (remain > 0) {
      button.textContent = MESSAGES.code.countdown.replace('{n}', String(remain));
      button.setAttribute('aria-disabled', 'true');
      button.classList.add('is-cooling');
      return;
    }
    button.textContent = defaultLabel;
    button.removeAttribute('aria-disabled');
    button.classList.remove('is-cooling');
    stop();
  };

  const begin = (seconds) => {
    const safe = Math.max(0, Math.ceil(Number(seconds) || 0));
    endAt = Date.now() + safe * 1000;
    stop();
    paint();
    if (safe > 0) timer = setInterval(paint, 500);
  };

  const setTip = (text) => {
    if (!tipEl) return;
    tipEl.textContent = text || '';
    tipEl.hidden = !text;
  };

  const trigger = async () => {
    if (!button || typeof request !== 'function') return null;
    if (timer) {
      const remain = Math.max(0, Math.ceil((endAt - Date.now()) / 1000));
      if (typeof onError === 'function') {
        onError({ code: 'CODE_RATE_LIMITED', message: MESSAGES.code.rateLimited.replace('{n}', String(remain)) });
      }
      return null;
    }
    button.disabled = true;
    button.classList.add('is-loading');
    let result = null;
    try {
      result = await request();
    } finally {
      button.disabled = false;
      button.classList.remove('is-loading');
    }
    if (!result) return null;
    if (!result.ok) {
      if (typeof onError === 'function') onError(result.error || {});
      return result;
    }
    const data = result.data || {};
    begin(Math.ceil((data.resendAfterMs || 60000) / 1000));
    if (data.devCode) setTip(MESSAGES.code.devTip.replace('{code}', data.devCode));
    if (typeof onSent === 'function') onSent(data);
    return result;
  };

  return { begin, stop, trigger, setTip, paint, isCooling: () => Boolean(timer), remaining: () => Math.max(0, Math.ceil((endAt - Date.now()) / 1000)) };
}

// QA-CR02-04 修复：原 renderQtyStepper 已无任何调用方（12 个页面文件均未引用），
// 但它仍 return class 'stepper stepper--md'，而 pages.css:128 的 .stepper 是引导页步骤条
// （flex-direction:column）—— 一旦有人再次引用，数量控件 644×150 错位的缺陷会立刻复现。
// 数量步进器现统一由 components/qty-stepper.js 提供（.qty-stepper），此处直接删除以免留雷。

export default {
  renderField,
  setFieldError,
  clearFieldError,
  getControl,
  getFieldValue,
  setFieldValue,
  focusField,
  renderFormError,
  renderSearch,
  bindSearch,
  bindCodeButton,
  setSearchError,
  getSearchValue,
  renderPasswordStrength,
  updatePasswordStrength,
  renderPasswordToggle,
};
