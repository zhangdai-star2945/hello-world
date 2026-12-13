/**
 * 页面 · 登录 page-login（#/login?tab=code|password&phone=&redirect=）
 * 文件：src/js/pages/login.js（RUL-03：验证码登录 / 密码登录由本文件双 Tab 承载，不拆文件）
 *
 * 覆盖 R2（验证码链路 + 60s 倒计时 + 开发模式提示）、R8（双通道登录 / 记住我 / 错误次数与锁定）。
 * 表单三重校验：输入实时 → 失焦 → 提交；错误内联 + aria-live="polite"。
 * 未注册号码：内联报错并携带手机号跳 #/register?phone=；密码连续错误 5 次锁定并给「改用验证码登录」出口。
 */

import { CODE_STATUS } from '../core/domain.js';
import { APP_NAME, APP_TAGLINE, MESSAGES } from '../core/constants.js';
import { normalizePhone, validatePhone, validateSmsCode, validateOldPassword } from '../core/validators.js';
import { h, qs, qsa, on, cls } from '../core/dom.js';
import api from '../api/mock-api.js';
import { renderField, setFieldError, getFieldValue, focusField, renderFormError, renderPasswordToggle, bindCodeButton } from '../components/field.js';
import toast from '../components/toast.js';

const CODE_SCENE = 'login';

function panelOf(el, key) {
  return qs('[data-panel="' + key + '"]', el);
}

function fieldOf(scope, name) {
  return qs('[data-field="' + name + '"]', scope);
}

function brandBlock() {
  return h(
    'section',
    { class: 'auth-brand' },
    h('p', { class: 'auth-brand__logo', 'aria-hidden': 'true' }, '🛍️'),
    h('h1', { class: 'auth-brand__title' }, APP_NAME),
    h('p', { class: 'auth-brand__sub' }, APP_TAGLINE),
    h(
      'ul',
      { class: 'auth-brand__points' },
      h('li', null, '周末集中购'),
      h('li', null, '周五下单周末达'),
      h('li', null, '周六周日限时特惠'),
    ),
  );
}

export function render(params = {}) {
  const query = params.query || {};
  const activeTab = query.tab === 'password' ? 'password' : 'code';
  const phone = normalizePhone(query.phone || '');

  const tabs = h(
    'div',
    { class: 'tabs', role: 'tablist', 'aria-label': '登录方式' },
    [
      { key: 'code', label: MESSAGES.login.tabCode },
      { key: 'password', label: MESSAGES.login.tabPassword },
    ].map((channel) =>
      h(
        'button',
        {
          type: 'button',
          class: cls('tabs__item', activeTab === channel.key && 'is-active'),
          role: 'tab',
          id: 'tab-' + channel.key,
          'aria-selected': String(activeTab === channel.key),
          'aria-controls': 'panel-' + channel.key,
          tabindex: activeTab === channel.key ? '0' : '-1',
          dataset: { action: 'switch-tab', tab: channel.key },
        },
        channel.label,
      ),
    ),
  );

  const codePanel = h(
    'div',
    {
      class: cls('tabs__panel', activeTab === 'code' && 'is-active'),
      id: 'panel-code',
      role: 'tabpanel',
      'aria-labelledby': 'tab-code',
      dataset: { panel: 'code' },
      hidden: activeTab !== 'code',
    },
    renderField({
      name: 'phone',
      label: '手机号',
      type: 'tel',
      value: phone,
      placeholder: '请输入 11 位手机号',
      prefix: '+86',
      autocomplete: 'tel',
      inputmode: 'numeric',
      maxlength: 11,
      enterkeyhint: 'next',
      required: true,
    }),
    renderField({
      name: 'smsCode',
      label: '短信验证码',
      type: 'text',
      placeholder: '6 位数字',
      autocomplete: 'one-time-code',
      inputmode: 'numeric',
      maxlength: 6,
      enterkeyhint: 'done',
      required: true,
      suffix: h('button', { type: 'button', class: 'field__inline-btn', 'data-action': 'send-code' }, MESSAGES.code.getCode),
    }),
    h('p', { class: 'dev-tip', 'data-role': 'dev-code-tip', hidden: true, 'aria-live': 'polite' }),
    h(
      'p',
      { class: 'field__action', 'data-role': 'to-register-hint', hidden: true },
      h('button', { type: 'button', class: 'link', 'data-action': 'to-register-with-phone' }, MESSAGES.login.registerBtn),
    ),
    // QA-10 修复：验证码通道同样提供「记住我」（此前仅密码通道有，且代码硬编码 remember:true，用户无法选择短会话）
    h(
      'div',
      { class: 'field field--checkbox', dataset: { field: 'rememberMeCode' } },
      h(
        'label',
        { class: 'checkbox', for: 'login-remember-code' },
        h('input', { id: 'login-remember-code', class: 'checkbox__input', type: 'checkbox', checked: true, 'data-control': 'rememberMe' }),
        h('span', { class: 'checkbox__box', 'aria-hidden': 'true' }, '✓'),
        h('span', { class: 'checkbox__text' }, MESSAGES.password.rememberMe),
      ),
    ),
  );

  const passwordInput = h('input', {
    id: 'login-password',
    class: 'input',
    type: 'password',
    autocomplete: 'current-password',
    enterkeyhint: 'go',
    'data-control': 'password',
    'aria-describedby': 'err-password',
  });

  const passwordPanel = h(
    'div',
    {
      class: cls('tabs__panel', activeTab === 'password' && 'is-active'),
      id: 'panel-password',
      role: 'tabpanel',
      'aria-labelledby': 'tab-password',
      dataset: { panel: 'password' },
      hidden: activeTab !== 'password',
    },
    renderField({
      name: 'phone',
      label: '手机号',
      type: 'tel',
      value: phone,
      placeholder: '请输入 11 位手机号',
      prefix: '+86',
      autocomplete: 'tel',
      inputmode: 'numeric',
      maxlength: 11,
      required: true,
      id: 'login-phone-password',
    }),
    h(
      'div',
      { class: 'field', dataset: { field: 'password' } },
      h('label', { class: 'field__label', for: 'login-password' }, '密码'),
      h('div', { class: 'field__control' }, passwordInput, renderPasswordToggle(() => passwordInput)),
      h('p', { class: 'field__error', id: 'err-password', 'data-error-for': 'password', 'aria-live': 'polite' }, ''),
    ),
    h(
      'div',
      { class: 'field field--checkbox', dataset: { field: 'rememberMe' } },
      h(
        'label',
        { class: 'checkbox', for: 'login-remember' },
        h('input', { id: 'login-remember', class: 'checkbox__input', type: 'checkbox', checked: true, 'data-control': 'rememberMe' }),
        h('span', { class: 'checkbox__box', 'aria-hidden': 'true' }, '✓'),
        h('span', { class: 'checkbox__text' }, MESSAGES.password.rememberMe),
      ),
    ),
    h(
      'div',
      { class: 'notice notice--warning', 'data-role': 'lock-notice', hidden: true },
      h('span', null, MESSAGES.password.locked),
      h('button', { type: 'button', class: 'link', 'data-action': 'switch-to-code' }, MESSAGES.password.switchToCode),
    ),
  );

  const formError = renderFormError('');

  const card = h(
    'div',
    { class: 'card card--form auth-card' },
    tabs,
    h(
      'form',
      { class: 'form', 'data-role': 'login-form', novalidate: true, onSubmit: (event) => event.preventDefault() },
      h('p', { class: 'field__action', 'data-role': 'forgot-link' }, h('button', { type: 'button', class: 'link', 'data-action': 'forgot' }, MESSAGES.login.forgot)),
      codePanel,
      passwordPanel,
      formError,
      h('button', { type: 'submit', class: 'btn btn--lg btn--primary btn--block', 'data-action': 'submit' }, MESSAGES.login.submit),
    ),
    h(
      'div',
      { class: 'auth-foot' },
      h('p', { class: 'auth-foot__notice' }, MESSAGES.terms.loginNotice),
      h('button', { type: 'button', class: 'link', 'data-action': 'to-register' }, MESSAGES.login.toRegister),
    ),
  );

  return h('div', { class: 'page__content auth-page' }, h('div', { class: 'auth-layout' }, brandBlock(), card));
}

export function mount(el, params = {}, ctx = {}) {
  const navigate = ctx.navigate || (() => {});
  const router = ctx.router;
  const store = ctx.store;
  const offs = [];
  let disposed = false;
  let locked = false;

  const query = params.query || {};
  const redirect = query.redirect || '';
  const submitButton = qs('[data-action="submit"]', el);

  const activePanel = () => {
    const node = qsa('[data-panel]', el).find((panel) => !panel.hidden);
    return node || panelOf(el, 'code');
  };
  const activeTab = () => activePanel().dataset.panel;

  const phoneInputOf = (scope) => {
    const field = fieldOf(scope, 'phone');
    return field ? qs('[data-control]', field) : null;
  };
  const currentPhone = () => normalizePhone((phoneInputOf(activePanel()) || {}).value || '');

  const setFormError = (message) => {
    const node = qs('[data-role="form-error"]', el);
    if (!node) return;
    node.classList.toggle('is-visible', Boolean(message));
    const text = qs('.form-error__text', node);
    if (text) text.textContent = message || '';
  };

  const setLoading = (loading) => {
    if (!submitButton) return;
    submitButton.classList.toggle('is-loading', loading);
    submitButton.setAttribute('aria-busy', String(loading));
    submitButton.disabled = loading;
  };

  /* ------------------------- Tab 切换（保留手机号） ------------------------- */

  const switchTab = (key, options = {}) => {
    const phone = currentPhone();
    for (const tab of qsa('[data-action="switch-tab"]', el)) {
      const active = tab.dataset.tab === key;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    for (const panel of qsa('[data-panel]', el)) {
      const active = panel.dataset.panel === key;
      panel.classList.toggle('is-active', active);
      panel.hidden = !active;
    }
    for (const input of qsa('[data-field="phone"] [data-control]', el)) {
      if (phone && input.value !== phone) input.value = phone;
    }
    setFormError('');
    const search = new URLSearchParams({ tab: key });
    if (phone) search.set('phone', phone);
    if (redirect) search.set('redirect', redirect);
    const hash = '#/login?' + search.toString();
    if (typeof window !== 'undefined' && window.history && window.history.replaceState) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search + hash);
    }
    if (options.focus !== false) {
      const input = phoneInputOf(panelOf(el, key));
      if (input) input.focus();
    }
  };

  offs.push(
    on(el, 'click', (event) => {
      const tab = event.target.closest && event.target.closest('[data-action="switch-tab"]');
      if (tab) switchTab(tab.dataset.tab);
    }),
  );

  // Tab 键盘可达：← / → 在两个页签间切换
  const tablist = qs('.tabs', el);
  if (tablist) {
    offs.push(
      on(tablist, 'keydown', (event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        const keys = ['code', 'password'];
        const current = keys.indexOf(activeTab());
        const next = event.key === 'ArrowRight' ? (current + 1) % keys.length : (current - 1 + keys.length) % keys.length;
        switchTab(keys[next]);
        const button = qs('[data-action="switch-tab"][data-tab="' + keys[next] + '"]', el);
        if (button) button.focus();
      }),
    );
  }

  /* --------------------------- 手机号输入过滤 --------------------------- */

  for (const input of qsa('[data-field="phone"] [data-control]', el)) {
    offs.push(
      on(input, 'input', () => {
        const cleaned = normalizePhone(input.value);
        if (cleaned !== input.value) input.value = cleaned;
        setFieldError(input.closest('[data-field="phone"]'), '');
        const hint = qs('[data-role="to-register-hint"]', el);
        if (hint) hint.hidden = true;
        for (const other of qsa('[data-field="phone"] [data-control]', el)) {
          if (other !== input) other.value = input.value;
        }
      }),
    );
    offs.push(
      on(input, 'blur', () => {
        const value = normalizePhone(input.value);
        if (!value) return;
        const result = validatePhone(value);
        setFieldError(input.closest('[data-field="phone"]'), result.ok ? '' : result.message);
      }),
    );
  }

  const codeInput = () => {
    const field = fieldOf(panelOf(el, 'code'), 'smsCode');
    return field ? qs('[data-control]', field) : null;
  };

  const smsField = fieldOf(panelOf(el, 'code'), 'smsCode');
  if (smsField) {
    offs.push(
      on(qs('[data-control]', smsField), 'input', (event) => {
        event.target.value = String(event.target.value || '').replace(/\D/g, '').slice(0, 6);
        setFieldError(smsField, '');
      }),
    );
  }

  /* ---------------------------- 发送验证码 ---------------------------- */

  const tipEl = qs('[data-role="dev-code-tip"]', el);
  const codeButton = bindCodeButton({
    button: qs('[data-action="send-code"]', el),
    tipEl,
    request: async () => {
      const phone = currentPhone();
      const phoneCheck = validatePhone(phone);
      if (!phoneCheck.ok) {
        setFieldError(fieldOf(panelOf(el, 'code'), 'phone'), phoneCheck.message);
        focusField(fieldOf(panelOf(el, 'code'), 'phone'));
        return { ok: false, error: phoneCheck };
      }
      setFieldError(fieldOf(panelOf(el, 'code'), 'phone'), '');
      return api.sendSmsCode({ phone, scene: CODE_SCENE });
    },
    onError: (error) => {
      const message = (error && error.message) || MESSAGES.common.networkError;
      if (error && (error.code === 'PHONE_NOT_REGISTERED')) {
        setFieldError(fieldOf(panelOf(el, 'code'), 'phone'), message);
        const hint = qs('[data-role="to-register-hint"]', el);
        if (hint) hint.hidden = false;
        return;
      }
      if (error && error.code === 'CODE_RATE_LIMITED') {
        toast.info(message);
        return;
      }
      setFieldError(fieldOf(panelOf(el, 'code'), 'smsCode'), message);
    },
    onSent: () => {
      toast.success(MESSAGES.code.sent);
      const input = codeInput();
      if (input) input.focus();
    },
  });
  offs.push(() => codeButton.stop());
  offs.push(
    on(qs('[data-action="send-code"]', el), 'click', () => {
      codeButton.trigger();
    }),
  );

  /* ------------------------------ 提交登录 ------------------------------ */

  const finishLogin = (data) => {
    if (store) store.setSession(data.session, data.user);
    toast.success(MESSAGES.login.success);
    if (data.needOnboarding) {
      // 首登必须先完善资料：把目标地址暂存，引导完成后再回跳
      api.setPendingRedirect(redirect);
      navigate('#/onboarding', { replace: true });
      return;
    }
    if (router && typeof router.redirectBack === 'function') router.redirectBack(redirect, '#/');
    else navigate(redirect || '#/', { replace: true });
  };

  const submitCode = async () => {
    const panel = panelOf(el, 'code');
    const phoneField = fieldOf(panel, 'phone');
    const phone = normalizePhone(getFieldValue(phoneField));
    const phoneCheck = validatePhone(phone);
    if (!phoneCheck.ok) {
      setFieldError(phoneField, phoneCheck.message);
      focusField(phoneField);
      return;
    }
    const code = String(getFieldValue(smsField) || '').trim();
    const codeCheck = validateSmsCode(code);
    if (!codeCheck.ok) {
      setFieldError(smsField, codeCheck.message);
      focusField(smsField);
      return;
    }
    setLoading(true);
    // QA-10：尊重用户在验证码通道勾选的「记住我」（默认勾选）
    const rememberNode = qs('[data-control="rememberMe"]', panel);
    const remember = rememberNode ? Boolean(rememberNode.checked) : true;
    const result = await api.loginByCode({ phone, code, remember });
    setLoading(false);
    if (disposed) return;
    if (result.ok) {
      finishLogin(result.data);
      return;
    }
    const error = result.error || {};
    if (error.code === 'PHONE_NOT_REGISTERED') {
      setFieldError(phoneField, error.message);
      const hint = qs('[data-role="to-register-hint"]', el);
      if (hint) hint.hidden = false;
      focusField(phoneField);
      return;
    }
    if (error.code === 'CODE_INVALIDATED' || error.code === 'CODE_EXPIRED' || error.code === 'CODE_NOT_SENT') {
      setFieldError(smsField, error.message);
      codeButton.setTip('');
      focusField(smsField);
      return;
    }
    setFieldError(smsField, error.message);
    focusField(smsField);
  };

  const submitPassword = async () => {
    const panel = panelOf(el, 'password');
    const phoneField = fieldOf(panel, 'phone');
    const phone = normalizePhone(getFieldValue(phoneField));
    const phoneCheck = validatePhone(phone);
    if (!phoneCheck.ok) {
      setFieldError(phoneField, phoneCheck.message);
      focusField(phoneField);
      return;
    }
    const passwordField = fieldOf(panel, 'password');
    const password = String(getFieldValue(passwordField) || '');
    const passwordCheck = validateOldPassword(password);
    if (!passwordCheck.ok) {
      setFieldError(passwordField, passwordCheck.message);
      focusField(passwordField);
      return;
    }
    const remember = getFieldValue(fieldOf(panel, 'rememberMe')) === true;
    setLoading(true);
    const result = await api.loginByPassword({ phone, password, remember });
    setLoading(false);
    if (disposed) return;
    if (result.ok) {
      locked = false;
      const lockNotice = qs('[data-role="lock-notice"]', el);
      if (lockNotice) lockNotice.hidden = true;
      finishLogin(result.data);
      return;
    }
    const error = result.error || {};
    if (error.code === 'ACCOUNT_LOCKED') {
      locked = true;
      setFieldError(passwordField, '');
      const lockNotice = qs('[data-role="lock-notice"]', el);
      if (lockNotice) lockNotice.hidden = false;
      setFormError(error.message);
      return;
    }
    if (error.code === 'PHONE_NOT_REGISTERED') {
      setFieldError(phoneField, error.message);
      const hint = qs('[data-role="to-register-hint"]', panel);
      if (hint) hint.hidden = false;
      focusField(phoneField);
      return;
    }
    setFieldError(passwordField, error.message);
    focusField(passwordField);
  };

  const form = qs('[data-role="login-form"]', el);
  offs.push(
    on(form, 'submit', (event) => {
      event.preventDefault();
      setFormError('');
      if (activeTab() === 'password') submitPassword();
      else submitCode();
    }),
  );

  /* ------------------------------ 其他入口 ------------------------------ */

  offs.push(
    on(el, 'click', (event) => {
      const target = event.target;
      if (!target.closest) return;
      if (target.closest('[data-action="switch-to-code"]')) {
        switchTab('code');
        toast.info(MESSAGES.password.switchToCode);
        return;
      }
      const phone = currentPhone();
      if (target.closest('[data-action="to-register-with-phone"]') || target.closest('[data-action="to-register"]')) {
        navigate(phone ? '#/register?phone=' + phone : '#/register');
        return;
      }
      if (target.closest('[data-action="forgot"]')) {
        navigate(phone ? '#/forgot?phone=' + phone : '#/forgot');
      }
    }),
  );

  // 刷新后恢复倒计时与开发模式验证码提示（R2：60s 连续、不重置也不卡死）
  const restoreCodeState = async () => {
    const phone = currentPhone();
    if (!phone) return;
    const state = await api.getSmsCodeState({ phone, scene: CODE_SCENE });
    if (disposed || !state.ok) return;
    const data = state.data || {};
    if (data.remainingSeconds > 0) codeButton.begin(data.remainingSeconds);
    if (data.devCode && data.status === CODE_STATUS.active) codeButton.setTip(MESSAGES.code.devTip.replace('{code}', data.devCode));
  };

  for (const input of qsa('[data-field="phone"] [data-control]', el)) {
    offs.push(
      on(input, 'blur', () => {
        restoreCodeState();
      }),
    );
  }
  restoreCodeState();

  if (locked) setFormError(MESSAGES.password.locked);

  return () => {
    disposed = true;
    for (const off of offs) if (typeof off === 'function') off();
  };
}

export default { render, mount };
