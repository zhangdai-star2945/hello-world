/**
 * 页面 · 找回密码 page-forgot（#/forgot?step=1..3&phone=）
 * 文件：src/js/pages/forgot-password.js（路由 #/forgot，勿新建 forgot.js）
 *
 * 三步（R9 / 01 §3.3）：① 手机号 ② 验证码 ③ 新密码 → 成功后展示**该账号的密码提醒**（含未设置分支）。
 * ★ 关键：新密码的全部规则在本地先校验，通过后才提交 resetPassword，
 *   避免一次不合规的新密码就消耗掉一条验证码（验证码最多 5 次尝试后作废）。
 */

import { CODE_STATUS } from '../core/domain.js';
import { MESSAGES } from '../core/constants.js';
import { normalizePhone, validatePhone, validateSmsCode, validatePassword, validateConfirmPassword } from '../core/validators.js';
import { h, qs, qsa, on, clear, cls } from '../core/dom.js';
import api from '../api/mock-api.js';
import { renderField, setFieldError, getFieldValue, focusField, renderPasswordStrength, updatePasswordStrength, bindCodeButton } from '../components/field.js';
import toast from '../components/toast.js';

const CODE_SCENE = 'forgot';
const STEPS = [
  { step: 1, name: '手机号' },
  { step: 2, name: '验证码' },
  { step: 3, name: '新密码' },
];

function renderStepper(current) {
  return h(
    'div',
    { class: 'stepper', 'data-role': 'forgot-stepper' },
    h(
      'div',
      { class: 'stepper__labels' },
      STEPS.map((item) => h('span', { class: cls('stepper__label', item.step === current && 'is-current', item.step < current && 'is-done') }, String(item.step) + ' ' + item.name)),
    ),
    h(
      'div',
      { class: 'stepper__bar', role: 'progressbar', 'aria-valuemin': '1', 'aria-valuemax': '3', 'aria-valuenow': String(current), 'aria-label': '找回密码进度' },
      STEPS.map((item) => h('span', { class: cls('stepper__seg', item.step < current && 'is-done', item.step === current && 'is-current') })),
    ),
    h('p', { class: 'stepper__text', 'data-role': 'stepper-text' }, '第 ' + current + ' / 3 步 · ' + (STEPS[current - 1] || STEPS[0]).name),
  );
}

export function render(params = {}) {
  const query = params.query || {};
  const step = Math.min(3, Math.max(1, Math.trunc(Number(query.step) || 1)));
  const phone = normalizePhone(query.phone || '');

  const phoneField = renderField({
    name: 'phone',
    label: '手机号',
    type: 'tel',
    value: phone,
    placeholder: '请输入注册时的 11 位手机号',
    prefix: '+86',
    autocomplete: 'tel',
    inputmode: 'numeric',
    maxlength: 11,
    required: true,
  });

  const codeField = renderField({
    name: 'smsCode',
    label: '短信验证码',
    type: 'text',
    placeholder: '6 位数字',
    autocomplete: 'one-time-code',
    inputmode: 'numeric',
    maxlength: 6,
    required: true,
    suffix: h('button', { type: 'button', class: 'field__inline-btn', 'data-action': 'send-code' }, MESSAGES.code.resend),
  });

  const passwordField = renderField({
    name: 'newPassword',
    label: '新密码',
    type: 'password',
    placeholder: '8–20 位，含大小写字母与数字',
    autocomplete: 'new-password',
    maxlength: 20,
    required: true,
  });
  const confirmField = renderField({
    name: 'confirmPassword',
    label: '确认新密码',
    type: 'password',
    placeholder: '再次输入新密码',
    autocomplete: 'new-password',
    maxlength: 20,
    required: true,
  });

  const panes = h(
    'div',
    { class: 'onboarding__panes', 'data-role': 'forgot-panes' },
    h(
      'section',
      { class: 'step-pane', dataset: { step: '1' }, hidden: step !== 1 },
      h('h2', { class: 'step-pane__title' }, '确认你的手机号'),
      h('p', { class: 'step-pane__sub' }, '我们会向这个号码发送 6 位验证码，5 分钟内有效。'),
      phoneField,
    ),
    h(
      'section',
      { class: 'step-pane', dataset: { step: '2' }, hidden: step !== 2 },
      h('h2', { class: 'step-pane__title' }, '输入短信验证码'),
      h('p', { class: 'step-pane__sub' }, '没收到？可以点「重新获取」，同一号码 60 秒内只能发一次。'),
      codeField,
      h('p', { class: 'dev-tip', 'data-role': 'dev-code-tip', hidden: true, 'aria-live': 'polite' }),
    ),
    h(
      'section',
      { class: 'step-pane', dataset: { step: '3' }, hidden: step !== 3 },
      h('h2', { class: 'step-pane__title' }, '设置新密码'),
      h('p', { class: 'step-pane__sub' }, '新密码需 8–20 位，且同时包含大写字母、小写字母和数字。'),
      passwordField,
      renderPasswordStrength(),
      confirmField,
    ),
    h(
      'section',
      { class: 'step-pane step-pane--done', dataset: { step: 'done' }, hidden: true },
      h('h2', { class: 'step-pane__title' }, MESSAGES.forgot.resetTitle),
      h('p', { class: 'step-pane__sub' }, MESSAGES.password.resetDone),
      h(
        'div',
        { class: 'hint-card', 'data-role': 'hint-card' },
        h('h3', { class: 'hint-card__title' }, MESSAGES.forgot.hintCardTitle),
        h('p', { class: 'hint-card__body', 'data-role': 'hint-body' }, ''),
      ),
      h(
        'div',
        { class: 'notfound__actions' },
        h('button', { type: 'button', class: 'btn btn--md btn--primary', 'data-action': 'back-to-login' }, MESSAGES.forgot.backToLogin),
        h('a', { class: 'btn btn--md btn--secondary', href: '#/' }, MESSAGES.common.goHome),
      ),
    ),
  );

  const actions = h(
    'div',
    { class: 'step-actions', 'data-role': 'forgot-actions' },
    h(
      'div',
      { class: 'step-actions__right' },
      h('button', { type: 'button', class: 'btn btn--md btn--ghost', 'data-action': 'prev' }, MESSAGES.onboarding.prev),
      h('button', { type: 'button', class: 'btn btn--md btn--primary', 'data-action': 'next' }, MESSAGES.forgot.next),
    ),
  );

  return h(
    'div',
    { class: 'page__content onboarding forgot-page', dataset: { step: String(step) } },
    h('h1', { class: 'page__title' }, MESSAGES.forgot.title),
    h('p', { class: 'page__sub' }, '三步找回：手机号 → 验证码 → 新密码；重置成功后会显示你当初留下的密码提醒。'),
    renderStepper(step),
    panes,
    actions,
  );
}

export function mount(el, params = {}, ctx = {}) {
  const navigate = ctx.navigate || (() => {});
  const offs = [];
  let disposed = false;
  let step = Math.min(3, Math.max(1, Math.trunc(Number((params.query || {}).step) || 1)));
  let done = false;
  let phoneValue = normalizePhone((params.query || {}).phone || '');
  let codeValue = '';

  const paneOf = (value) => qs('[data-step="' + value + '"]', el);
  const phoneField = qs('[data-field="phone"]', el);
  const codeField = qs('[data-field="smsCode"]', el);
  const passwordField = qs('[data-field="newPassword"]', el);
  const confirmField = qs('[data-field="confirmPassword"]', el);
  const nextButton = qs('[data-action="next"]', el);
  const prevButton = qs('[data-action="prev"]', el);
  const tipEl = qs('[data-role="dev-code-tip"]', el);

  const showStep = (next) => {
    step = Math.min(3, Math.max(1, next));
    for (const pane of qsa('.step-pane', el)) pane.hidden = Number(pane.dataset.step) !== step;
    const stepper = qs('[data-role="forgot-stepper"]', el);
    if (stepper) stepper.replaceWith(renderStepper(step));
    el.dataset.step = String(step);
    if (prevButton) prevButton.hidden = step <= 1;
    if (nextButton) nextButton.textContent = step >= 3 ? '重置密码' : MESSAGES.forgot.next;
    if (typeof window !== 'undefined' && window.history && window.history.replaceState) {
      const search = new URLSearchParams({ step: String(step) });
      if (phoneValue) search.set('phone', phoneValue);
      window.history.replaceState(null, '', window.location.pathname + window.location.search + '#/forgot?' + search.toString());
    }
    const pane = paneOf(step);
    const first = pane ? qs('input, textarea', pane) : null;
    if (first) first.focus();
  };

  const showDone = (passwordHint) => {
    done = true;
    for (const pane of qsa('.step-pane', el)) pane.hidden = pane.dataset.step !== 'done';
    const stepper = qs('[data-role="forgot-stepper"]', el);
    if (stepper) stepper.replaceWith(renderStepper(3));
    const actions = qs('[data-role="forgot-actions"]', el);
    if (actions) actions.hidden = true;
    const body = qs('[data-role="hint-body"]', el);
    const card = qs('[data-role="hint-card"]', el);
    if (body) {
      clear(body);
      if (!passwordHint || (!passwordHint.text && !passwordHint.question)) {
        body.appendChild(h('span', null, MESSAGES.hint.empty));
        body.appendChild(h('span', { class: 'hint-card__note' }, MESSAGES.forgot.noHintDesc));
      } else if (passwordHint.type === 'question') {
        body.appendChild(h('span', { class: 'hint-card__quote' }, passwordHint.question));
        body.appendChild(h('span', { class: 'hint-card__note' }, MESSAGES.security.answerOnlyYou));
      } else {
        body.appendChild(h('span', { class: 'hint-card__quote' }, passwordHint.text));
      }
    }
    if (card) card.dataset.state = passwordHint && (passwordHint.text || passwordHint.question) ? 'ready' : 'empty';
    if (nextButton) nextButton.hidden = true;
    if (prevButton) prevButton.hidden = true;
  };

  /* ---------------------------- 发送验证码 ---------------------------- */

  const codeButton = bindCodeButton({
    button: qs('[data-action="send-code"]', el),
    tipEl,
    request: async () => {
      const phone = normalizePhone(getFieldValue(phoneField));
      const check = validatePhone(phone);
      if (!check.ok) {
        setFieldError(phoneField, check.message);
        return { ok: false, error: check };
      }
      phoneValue = phone;
      setFieldError(phoneField, '');
      return api.sendSmsCode({ phone, scene: CODE_SCENE });
    },
    onError: (error) => {
      const message = (error && error.message) || MESSAGES.common.networkError;
      if (error && error.code === 'CODE_RATE_LIMITED') {
        toast.info(message);
        return;
      }
      if (error && error.code === 'PHONE_NOT_REGISTERED') {
        setFieldError(phoneField, message);
        showStep(1);
        return;
      }
      setFieldError(codeField, message);
    },
    onSent: (data) => {
      toast.success(MESSAGES.code.sent);
      if (data && data.devCode) codeButton.setTip(MESSAGES.code.devTip.replace('{code}', data.devCode));
    },
  });
  offs.push(() => codeButton.stop());
  offs.push(on(qs('[data-action="send-code"]', el), 'click', () => codeButton.trigger()));

  /* ------------------------------ 交互 ------------------------------ */

  offs.push(
    on(phoneField, 'input', (event) => {
      const cleaned = normalizePhone(event.target.value);
      if (cleaned !== event.target.value) event.target.value = cleaned;
      setFieldError(phoneField, '');
    }),
  );
  if (codeField) {
    offs.push(
      on(qs('[data-control]', codeField), 'input', (event) => {
        event.target.value = String(event.target.value || '').replace(/\D/g, '').slice(0, 6);
        setFieldError(codeField, '');
      }),
    );
  }
  const strength = qs('[data-role="password-strength"]', el);
  if (passwordField && strength) {
    offs.push(
      on(qs('[data-control]', passwordField), 'input', (event) => {
        updatePasswordStrength(strength, event.target.value);
        setFieldError(passwordField, '');
      }),
    );
  }
  if (confirmField && passwordField) {
    offs.push(
      on(qs('[data-control]', confirmField), 'input', () => {
        const value = String(getFieldValue(passwordField) || '');
        const again = String(getFieldValue(confirmField) || '');
        setFieldError(confirmField, again && value !== again ? MESSAGES.confirmPassword.mismatch : '');
      }),
    );
  }

  const submitStep1 = () => {
    const phone = normalizePhone(getFieldValue(phoneField));
    const check = validatePhone(phone);
    if (!check.ok) {
      setFieldError(phoneField, check.message);
      focusField(phoneField);
      return false;
    }
    phoneValue = phone;
    return true;
  };

  const submitStep2 = () => {
    const code = String(getFieldValue(codeField) || '').trim();
    const check = validateSmsCode(code);
    if (!check.ok) {
      setFieldError(codeField, check.message);
      focusField(codeField);
      return false;
    }
    codeValue = code;
    return true;
  };

  /** 新密码：全部规则先在本地校验通过，才提交（避免消耗验证码） */
  const submitStep3 = async () => {
    const password = String(getFieldValue(passwordField) || '');
    const check = validatePassword(password);
    if (!check.ok) {
      setFieldError(passwordField, check.message);
      focusField(passwordField);
      return false;
    }
    const confirmCheck = validateConfirmPassword(password, String(getFieldValue(confirmField) || ''));
    if (!confirmCheck.ok) {
      setFieldError(confirmField, confirmCheck.message);
      focusField(confirmField);
      return false;
    }
    if (nextButton) {
      nextButton.classList.add('is-loading');
      nextButton.disabled = true;
    }
    const result = await api.resetPassword({ phone: phoneValue, code: codeValue, newPassword: password, confirmPassword: String(getFieldValue(confirmField) || '') });
    if (nextButton) {
      nextButton.classList.remove('is-loading');
      nextButton.disabled = false;
    }
    if (disposed) return false;
    if (result.ok) {
      toast.success(MESSAGES.password.resetDone);
      showDone(result.data.passwordHint);
      return true;
    }
    const error = result.error || {};
    if (error.field === 'smsCode') {
      setFieldError(codeField, error.message);
      showStep(2);
      return false;
    }
    if (error.field === 'newPassword') {
      setFieldError(passwordField, error.message);
      return false;
    }
    if (error.field === 'phone') {
      setFieldError(phoneField, error.message);
      showStep(1);
      return false;
    }
    if (error.field === 'confirmPassword') {
      setFieldError(confirmField, error.message);
      return false;
    }
    toast.error(error.message || MESSAGES.common.networkError);
    return false;
  };

  offs.push(
    on(el, 'click', async (event) => {
      const target = event.target;
      if (!target.closest) return;
      if (target.closest('[data-action="back-to-login"]')) {
        navigate(phoneValue ? '#/login?phone=' + phoneValue + '&tab=password' : '#/login');
        return;
      }
      if (done) return;
      if (target.closest('[data-action="prev"]')) {
        if (step > 1) showStep(step - 1);
        return;
      }
      if (target.closest('[data-action="next"]')) {
        if (step === 1) {
          if (!submitStep1()) return;
          showStep(2);
          codeButton.trigger();
          return;
        }
        if (step === 2) {
          if (!submitStep2()) return;
          showStep(3);
          return;
        }
        await submitStep3();
      }
    }),
  );

  // 刷新后恢复倒计时（以 sentAt 计算，连续不重置）
  (async () => {
    if (!phoneValue) return;
    const state = await api.getSmsCodeState({ phone: phoneValue, scene: CODE_SCENE });
    if (disposed || !state.ok) return;
    const data = state.data || {};
    if (data.remainingSeconds > 0) codeButton.begin(data.remainingSeconds);
    if (data.devCode && data.status === CODE_STATUS.active) codeButton.setTip(MESSAGES.code.devTip.replace('{code}', data.devCode));
  })();

  showStep(step);

  return () => {
    disposed = true;
    for (const off of offs) if (typeof off === 'function') off();
  };
}

export default { render, mount };
