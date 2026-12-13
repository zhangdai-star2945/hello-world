/**
 * 页面 · 注册 page-register（#/register?phone=）
 * 文件：src/js/pages/register.js
 *
 * 覆盖 R1（手机号注册 / 已注册拦截）、R2（验证码链路）、协议勾选（未勾选禁用提交并说明）。
 * 注册成功：写入会话（profileCompleted = false）→ 直接跳 #/onboarding（RUL-06 强制引导）。
 */

import { CODE_STATUS } from '../core/domain.js';
import { MESSAGES } from '../core/constants.js';
import { normalizePhone, validatePhone, validateSmsCode, validateAgreeTerms } from '../core/validators.js';
import { h, qs, qsa, on, cls } from '../core/dom.js';
import api from '../api/mock-api.js';
import { renderField, setFieldError, getFieldValue, focusField, renderFormError, bindCodeButton } from '../components/field.js';
import toast from '../components/toast.js';

const CODE_SCENE = 'register';

export function render(params = {}) {
  const query = params.query || {};
  const phone = normalizePhone(query.phone || '');

  const brandRow = h(
    'div',
    { class: 'auth-brand-row' },
    h('span', { class: 'auth-brand-row__logo', 'aria-hidden': 'true' }, '🛍️'),
    h('span', { class: 'auth-brand-row__name' }, '定期购'),
  );

  const back = h(
    'button',
    { type: 'button', class: 'page__back', 'data-action': 'back', 'aria-label': MESSAGES.common.back },
    '←',
  );

  const termsField = h(
    'div',
    { class: 'field field--checkbox', dataset: { field: 'agreeTerms' } },
    h(
      'label',
      { class: 'checkbox', for: 'register-terms' },
      h('input', { id: 'register-terms', class: 'checkbox__input', type: 'checkbox', 'data-control': 'agreeTerms' }),
      h('span', { class: 'checkbox__box', 'aria-hidden': 'true' }, '✓'),
      h(
        'span',
        { class: 'checkbox__text' },
        '我已阅读并同意',
        h('button', { type: 'button', class: 'link', 'data-action': 'open-terms' }, '《用户服务协议》'),
        '和',
        h('button', { type: 'button', class: 'link', 'data-action': 'open-privacy' }, '《隐私政策》'),
      ),
    ),
    h('p', { class: 'field__help', 'data-role': 'terms-help' }, '勾选后才能提交注册；协议为演示内容，不提供正式文本。'),
    h('p', { class: 'field__error', id: 'err-agreeTerms', 'data-error-for': 'agreeTerms', 'aria-live': 'polite' }, ''),
  );

  const card = h(
    'div',
    { class: 'card card--form auth-card' },
    h(
      'form',
      { class: 'form', 'data-role': 'register-form', novalidate: true, onSubmit: (event) => event.preventDefault() },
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
      }),
      renderField({
        name: 'smsCode',
        label: '短信验证码',
        type: 'text',
        placeholder: '6 位数字',
        autocomplete: 'one-time-code',
        inputmode: 'numeric',
        maxlength: 6,
        required: true,
        suffix: h('button', { type: 'button', class: 'field__inline-btn', 'data-action': 'send-code' }, MESSAGES.code.getCode),
      }),
      h('p', { class: 'dev-tip', 'data-role': 'dev-code-tip', hidden: true, 'aria-live': 'polite' }),
      h(
        'p',
        { class: 'field__action', 'data-role': 'to-login-hint', hidden: true },
        h('button', { type: 'button', class: 'link', 'data-action': 'to-login-with-phone' }, MESSAGES.login.toLoginAction),
      ),
      termsField,
      renderFormError(''),
      h('button', { type: 'submit', class: 'btn btn--lg btn--primary btn--block', 'data-action': 'submit', disabled: true }, MESSAGES.login.registerSubmit),
      h('p', { class: 'field__help', 'data-role': 'submit-help' }, '请先勾选协议，提交按钮才会启用。'),
    ),
    h('div', { class: 'auth-foot' }, h('button', { type: 'button', class: 'link', 'data-action': 'to-login' }, MESSAGES.login.toLogin)),
  );

  return h(
    'div',
    { class: 'page__content auth-page' },
    back,
    h(
      'div',
      { class: 'auth-layout auth-layout--single' },
      h(
        'section',
        { class: 'auth-head' },
        brandRow,
        h('h1', { class: 'auth-head__title' }, MESSAGES.login.registerTitle),
        h('p', { class: 'auth-head__sub' }, MESSAGES.login.registerSub),
      ),
      card,
    ),
  );
}

export function mount(el, params = {}, ctx = {}) {
  const navigate = ctx.navigate || (() => {});
  const store = ctx.store;
  const offs = [];
  let disposed = false;

  const form = qs('[data-role="register-form"]', el);
  const phoneField = qs('[data-field="phone"]', el);
  const codeField = qs('[data-field="smsCode"]', el);
  const phoneInput = qs('[data-control]', phoneField);
  const codeInput = qs('[data-control]', codeField);
  const termsField = qs('[data-field="agreeTerms"]', el);
  const termsInput = qs('[data-control]', termsField);
  const submitButton = qs('[data-action="submit"]', el);
  const submitHelp = qs('[data-role="submit-help"]', el);
  const tipEl = qs('[data-role="dev-code-tip"]', el);

  const currentPhone = () => normalizePhone(phoneInput ? phoneInput.value : '');

  const syncSubmitState = () => {
    const agreed = Boolean(termsInput && termsInput.checked);
    if (submitButton) submitButton.disabled = !agreed;
    if (submitHelp) submitHelp.hidden = agreed;
  };

  const setFormError = (message) => {
    const node = qs('[data-role="form-error"]', el);
    if (!node) return;
    node.classList.toggle('is-visible', Boolean(message));
    const text = qs('.form-error__text', node);
    if (text) text.textContent = message || '';
  };

  offs.push(
    on(phoneInput, 'input', () => {
      const cleaned = normalizePhone(phoneInput.value);
      if (cleaned !== phoneInput.value) phoneInput.value = cleaned;
      setFieldError(phoneField, '');
      const hint = qs('[data-role="to-login-hint"]', el);
      if (hint) hint.hidden = true;
    }),
  );
  offs.push(
    on(phoneInput, 'blur', () => {
      const value = normalizePhone(phoneInput.value);
      if (!value) return;
      const result = validatePhone(value);
      setFieldError(phoneField, result.ok ? '' : result.message);
      if (result.ok) restoreCodeState();
    }),
  );
  offs.push(
    on(codeInput, 'input', () => {
      codeInput.value = String(codeInput.value || '').replace(/\D/g, '').slice(0, 6);
      setFieldError(codeField, '');
    }),
  );
  offs.push(
    on(termsInput, 'change', () => {
      setFieldError(termsField, '');
      syncSubmitState();
    }),
  );
  syncSubmitState();

  /* ---------------------------- 发送验证码 ---------------------------- */

  const codeButton = bindCodeButton({
    button: qs('[data-action="send-code"]', el),
    tipEl,
    request: async () => {
      const phone = currentPhone();
      const phoneCheck = validatePhone(phone);
      if (!phoneCheck.ok) {
        setFieldError(phoneField, phoneCheck.message);
        focusField(phoneField);
        return { ok: false, error: phoneCheck };
      }
      setFieldError(phoneField, '');
      return api.sendSmsCode({ phone, scene: CODE_SCENE });
    },
    onError: (error) => {
      const message = (error && error.message) || MESSAGES.common.networkError;
      if (error && error.code === 'PHONE_EXISTS') {
        setFieldError(phoneField, message);
        const hint = qs('[data-role="to-login-hint"]', el);
        if (hint) hint.hidden = false;
        return;
      }
      if (error && error.code === 'CODE_RATE_LIMITED') {
        toast.info(message);
        return;
      }
      setFieldError(codeField, message);
    },
    onSent: () => {
      toast.success(MESSAGES.code.sent);
      if (codeInput) codeInput.focus();
    },
  });
  offs.push(() => codeButton.stop());
  offs.push(on(qs('[data-action="send-code"]', el), 'click', () => codeButton.trigger()));

  const restoreCodeState = async () => {
    const phone = currentPhone();
    if (!phone) return;
    const state = await api.getSmsCodeState({ phone, scene: CODE_SCENE });
    if (disposed || !state.ok) return;
    const data = state.data || {};
    if (data.remainingSeconds > 0) codeButton.begin(data.remainingSeconds);
    if (data.devCode && data.status === CODE_STATUS.active) codeButton.setTip(MESSAGES.code.devTip.replace('{code}', data.devCode));
  };

  /* ------------------------------ 提交注册 ------------------------------ */

  offs.push(
    on(form, 'submit', async (event) => {
      event.preventDefault();
      setFormError('');
      const phone = currentPhone();
      const phoneCheck = validatePhone(phone);
      if (!phoneCheck.ok) {
        setFieldError(phoneField, phoneCheck.message);
        focusField(phoneField);
        return;
      }
      const code = String(codeInput.value || '').trim();
      const codeCheck = validateSmsCode(code);
      if (!codeCheck.ok) {
        setFieldError(codeField, codeCheck.message);
        focusField(codeField);
        return;
      }
      const termsCheck = validateAgreeTerms(Boolean(termsInput.checked));
      if (!termsCheck.ok) {
        setFieldError(termsField, termsCheck.message);
        return;
      }
      submitButton.classList.add('is-loading');
      submitButton.setAttribute('aria-busy', 'true');
      submitButton.disabled = true;
      const result = await api.register({ phone, code, agreeTerms: true });
      submitButton.classList.remove('is-loading');
      submitButton.removeAttribute('aria-busy');
      syncSubmitState();
      if (disposed) return;
      if (!result.ok) {
        const error = result.error || {};
        if (error.code === 'PHONE_EXISTS') {
          setFieldError(phoneField, error.message);
          const hint = qs('[data-role="to-login-hint"]', el);
          if (hint) hint.hidden = false;
          focusField(phoneField);
          return;
        }
        if (error.field === 'smsCode') {
          setFieldError(codeField, error.message);
          focusField(codeField);
          return;
        }
        if (error.field === 'agreeTerms') {
          setFieldError(termsField, error.message);
          return;
        }
        setFormError(error.message || MESSAGES.common.networkError);
        return;
      }
      if (store) store.setSession(result.data.session, result.data.user);
      toast.success(MESSAGES.onboarding.registerToast);
      navigate('#/onboarding', { replace: true });
    }),
  );

  /* ------------------------------ 其他入口 ------------------------------ */

  offs.push(
    on(el, 'click', (event) => {
      const target = event.target;
      if (!target.closest) return;
      const phone = currentPhone();
      if (target.closest('[data-action="to-login"]') || target.closest('[data-action="to-login-with-phone"]')) {
        navigate(phone ? '#/login?phone=' + phone + '&tab=password' : '#/login');
        return;
      }
      if (target.closest('[data-action="back"]')) {
        navigate('#/login');
        return;
      }
      if (target.closest('[data-action="open-terms"]')) {
        navigate('#/not-found?doc=terms');
        return;
      }
      if (target.closest('[data-action="open-privacy"]')) {
        navigate('#/not-found?doc=privacy');
      }
    }),
  );

  restoreCodeState();

  return () => {
    disposed = true;
    for (const off of offs) if (typeof off === 'function') off();
  };
}

export default { render, mount };
