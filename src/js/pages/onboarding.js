/**
 * 页面 · 首登资料完善引导 page-onboarding（#/onboarding?step=1..4）
 * 文件：src/js/pages/onboarding.js
 *
 * 四步（R3 / 01 §3.4）：① 昵称（必填，唯一性冲突内联提示）② 密码（必填，强度条 + 二次确认）
 *   ③ 邮箱（可跳过，说明用途）④ 密码提醒（可跳过，二选一：自定义提醒语 10–50 字 / 密保问题 + 答案）
 * 完成页展示账号摘要（昵称 / 手机号 / 邮箱 / 密码提醒 / 完善度 4/4），支持 pendingRedirect 回跳。
 * 步骤与 URL 同步（RUL-04），可后退、可跳过，跳过的项在「个人中心 → 账号安全」可补。
 */

import {
  MESSAGES,
  ONBOARDING_STEPS,
  ONBOARDING_TOTAL_STEPS,
  SECURITY_QUESTIONS,
} from '../core/constants.js';
import { maskPhone, maskEmail, validateNickname, validatePassword, validateConfirmPassword, validateEmail, validatePasswordHintText, validateSecurityQuestion, validateSecurityAnswer, sanitizeRedirect } from '../core/validators.js';
import { h, qs, qsa, on, clear, cls } from '../core/dom.js';
import api from '../api/mock-api.js';
import { renderField, setFieldError, getFieldValue, focusField, renderPasswordStrength, updatePasswordStrength } from '../components/field.js';
import toast from '../components/toast.js';
import modal from '../components/modal.js';

const STEP_COUNT = ONBOARDING_TOTAL_STEPS;

function stepMeta(step) {
  return ONBOARDING_STEPS.find((item) => item.step === step) || ONBOARDING_STEPS[0];
}

/** 步骤指示器（第 n / 4 步 · 名称 + 4 段进度） */
export function renderStepper(current) {
  return h(
    'div',
    { class: 'stepper', 'data-role': 'onboarding-stepper' },
    h(
      'div',
      { class: 'stepper__labels' },
      ONBOARDING_STEPS.map((item) =>
        h('span', { class: cls('stepper__label', item.step === current && 'is-current', item.step < current && 'is-done') }, String(item.step) + ' ' + item.name),
      ),
    ),
    h(
      'div',
      { class: 'stepper__bar', role: 'progressbar', 'aria-valuemin': '1', 'aria-valuemax': String(STEP_COUNT), 'aria-valuenow': String(current), 'aria-label': '资料完善进度' },
      ONBOARDING_STEPS.map((item) =>
        h('span', { class: cls('stepper__seg', item.step < current && 'is-done', item.step === current && 'is-current') }),
      ),
    ),
    h('p', { class: 'stepper__text', 'data-role': 'stepper-text' }, MESSAGES.onboarding.stepLabel.replace('{n}', String(current)).replace('{name}', stepMeta(current).name)),
  );
}

export function render(params = {}) {
  const query = params.query || {};
  const step = Math.min(STEP_COUNT, Math.max(1, Math.trunc(Number(query.step) || 1)));

  const nicknameField = renderField({
    name: 'nickname',
    label: '昵称',
    value: '',
    placeholder: '2–16 个字符，支持中文、字母、数字、下划线',
    help: MESSAGES.nickname.help,
    maxlength: 16,
    autocomplete: 'nickname',
    required: true,
  });

  const passwordField = renderField({
    name: 'password',
    label: '登录密码',
    type: 'password',
    placeholder: '8–20 位，含大小写字母与数字',
    help: MESSAGES.password.help,
    autocomplete: 'new-password',
    maxlength: 20,
    required: true,
  });
  const confirmField = renderField({
    name: 'confirmPassword',
    label: '确认密码',
    type: 'password',
    placeholder: '再次输入密码',
    autocomplete: 'new-password',
    maxlength: 20,
    required: true,
  });

  const emailField = renderField({
    name: 'email',
    label: '邮箱',
    type: 'email',
    placeholder: 'name@example.com',
    help: MESSAGES.email.help,
    autocomplete: 'email',
    inputmode: 'email',
    maxlength: 64,
  });

  const hintTextField = renderField({
    name: 'passwordHintText',
    label: '自定义提醒语',
    type: 'textarea',
    placeholder: '10–50 个字，例如：我常用的是生日加名字首字母',
    help: MESSAGES.hint.help,
    maxlength: 50,
    rows: 3,
  });
  const questionField = renderField({
    name: 'securityQuestion',
    label: '密保问题',
    type: 'select',
    placeholder: '请选择密保问题',
    options: SECURITY_QUESTIONS.map((question) => ({ value: question, label: question })),
    help: MESSAGES.security.answerOnlyYou,
  });
  const answerField = renderField({
    name: 'securityAnswer',
    label: '密保答案',
    type: 'text',
    placeholder: '2–20 个字符，仅你本人知道',
    maxlength: 20,
    autocomplete: 'off',
  });

  const panes = h(
    'div',
    { class: 'onboarding__panes', 'data-role': 'onboarding-panes' },
    h(
      'section',
      { class: 'step-pane', dataset: { step: '1' }, hidden: step !== 1 },
      h('h2', { class: 'step-pane__title' }, '先起个昵称'),
      h('p', { class: 'step-pane__sub' }, '昵称会显示在个人中心与订单页，之后可随时修改。'),
      nicknameField,
    ),
    h(
      'section',
      { class: 'step-pane', dataset: { step: '2' }, hidden: step !== 2 },
      h('h2', { class: 'step-pane__title' }, '设置登录密码'),
      h('p', { class: 'step-pane__sub' }, '设置后可用「手机号 + 密码」登录，也可以继续用验证码登录。'),
      passwordField,
      renderPasswordStrength(),
      confirmField,
    ),
    h(
      'section',
      { class: 'step-pane', dataset: { step: '3' }, hidden: step !== 3 },
      h('h2', { class: 'step-pane__title' }, '绑定邮箱'),
      h(
        'p',
        { class: 'step-pane__sub' },
        '邮箱用于找回密码与订单通知；',
        h('strong', null, '本步可以跳过'),
        '，之后可在「账号安全」中绑定。',
      ),
      emailField,
    ),
    h(
      'section',
      { class: 'step-pane', dataset: { step: '4' }, hidden: step !== 4 },
      h('h2', { class: 'step-pane__title' }, '设置密码提醒'),
      h('p', { class: 'step-pane__sub' }, '忘记密码时，这段提醒会显示给你本人；本步可以跳过。'),
      h(
        'div',
        { class: 'radio-group', role: 'radiogroup', 'aria-label': MESSAGES.remindType.required },
        h(
          'label',
          { class: 'radio-card is-selected' },
          h('input', { type: 'radio', name: 'remindType', value: 'text', checked: true, 'data-control': 'remindType' }),
          h('span', { class: 'radio-card__label' }, MESSAGES.remindType.text),
          h('span', { class: 'radio-card__desc' }, '10–50 个字的提醒语，不要直接写密码'),
        ),
        h(
          'label',
          { class: 'radio-card' },
          h('input', { type: 'radio', name: 'remindType', value: 'question', 'data-control': 'remindType' }),
          h('span', { class: 'radio-card__label' }, MESSAGES.remindType.question),
          h('span', { class: 'radio-card__desc' }, '选择一个问题并填写只有你知道的答案'),
        ),
      ),
      hintTextField,
      h('div', { 'data-role': 'question-group', hidden: true }, questionField, answerField),
    ),
    h(
      'section',
      { class: 'step-pane step-pane--done', dataset: { step: 'done' }, hidden: true },
      h('h2', { class: 'step-pane__title' }, MESSAGES.onboarding.doneTitle),
      h('p', { class: 'step-pane__sub' }, MESSAGES.onboarding.doneDesc),
      h('dl', { class: 'summary-list', 'data-role': 'account-summary' }),
      h(
        'div',
        { class: 'notice notice--brand' },
        h('span', null, MESSAGES.onboarding.completeBadge),
        h('span', null, '　'),
        h('button', { type: 'button', class: 'link', 'data-action': 'go-security' }, '去账号安全补充信息'),
      ),
    ),
  );

  const actions = h(
    'div',
    { class: 'step-actions', 'data-role': 'onboarding-actions' },
    h(
      'div',
      { class: 'step-actions__right' },
      h('button', { type: 'button', class: 'btn btn--md btn--ghost', 'data-action': 'prev' }, MESSAGES.onboarding.prev),
      h('button', { type: 'button', class: 'btn btn--md btn--secondary', 'data-action': 'skip' }, MESSAGES.onboarding.skip),
      h('button', { type: 'button', class: 'btn btn--md btn--primary', 'data-action': 'next' }, MESSAGES.onboarding.next),
    ),
  );

  return h(
    'div',
    { class: 'page__content onboarding', dataset: { step: String(step) } },
    h('h1', { class: 'page__title' }, MESSAGES.onboarding.title),
    h(
      'div',
      { class: 'notice notice--brand', 'data-role': 'onboarding-banner' },
      h('span', null, MESSAGES.onboarding.banner),
      h('button', { type: 'button', class: 'link', 'data-action': 'switch-account' }, MESSAGES.profile.switchAccount),
    ),
    renderStepper(step),
    panes,
    actions,
  );
}

export function mount(el, params = {}, ctx = {}) {
  const navigate = ctx.navigate || (() => {});
  const router = ctx.router;
  const store = ctx.store;
  const offs = [];
  let disposed = false;
  let step = Math.min(STEP_COUNT, Math.max(1, Math.trunc(Number((params.query || {}).step) || 1)));
  let done = false;
  let user = (store && store.getState().user) || null;

  const paneOf = (value) => qs('[data-step="' + value + '"]', el);
  const setBusy = (busy) => {
    for (const button of qsa('[data-action="next"], [data-action="skip"], [data-action="prev"]', el)) {
      button.classList.toggle('is-loading', Boolean(busy) && button.dataset.action === 'next');
      button.disabled = Boolean(busy);
    }
  };

  const showStep = (target, options = {}) => {
    step = Math.min(STEP_COUNT, Math.max(1, target));
    done = false;
    for (const pane of qsa('.step-pane', el)) pane.hidden = Number(pane.dataset.step) !== step;
    const stepper = qs('[data-role="onboarding-stepper"]', el);
    if (stepper) stepper.replaceWith(renderStepper(step));
    el.dataset.step = String(step);
    const prev = qs('[data-action="prev"]', el);
    if (prev) prev.disabled = step <= 1;
    const skip = qs('[data-action="skip"]', el);
    const meta = stepMeta(step);
    if (skip) {
      skip.hidden = meta.required;
      skip.textContent = MESSAGES.onboarding.skip;
    }
    const next = qs('[data-action="next"]', el);
    if (next) next.textContent = step >= STEP_COUNT ? '完成' : MESSAGES.onboarding.next;
    const search = new URLSearchParams({ step: String(step) });
    const hash = '#/onboarding?' + search.toString();
    if (typeof window !== 'undefined' && window.history && window.history.replaceState) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search + hash);
    }
    if (options.focus !== false) {
      const first = paneOf(step) ? qs('input, textarea, select', paneOf(step)) : null;
      if (first) first.focus();
    }
  };

  const showDone = () => {
    done = true;
    for (const pane of qsa('.step-pane', el)) pane.hidden = pane.dataset.step !== 'done';
    const list = qs('[data-role="account-summary"]', el);
    if (list) {
      clear(list);
      const hint = user && user.passwordHint ? user.passwordHint : null;
      const rows = [
        ['昵称', (user && user.nickname) || '未设置'],
        ['手机号', maskPhone((user && user.phone) || '')],
        ['邮箱', user && user.email ? maskEmail(user.email) : '未绑定（可在账号安全中补充）'],
        [
          '密码提醒',
          hint ? (hint.type === 'question' ? hint.question : hint.text) : '未设置（可在账号安全中补充）',
        ],
        ['资料完善度', ((user && user.completeness && user.completeness.completed) || 0) + ' / ' + STEP_COUNT],
      ];
      for (const [label, value] of rows) {
        list.appendChild(h('div', { class: 'summary-list__row' }, h('dt', null, label), h('dd', null, String(value))));
      }
    }
    const stepper = qs('[data-role="onboarding-stepper"]', el);
    if (stepper) stepper.replaceWith(renderStepper(STEP_COUNT));
    const prev = qs('[data-action="prev"]', el);
    if (prev) prev.hidden = true;
    const skip = qs('[data-action="skip"]', el);
    if (skip) skip.hidden = true;
    const next = qs('[data-action="next"]', el);
    if (next) next.textContent = MESSAGES.onboarding.enterHome;
    if (typeof window !== 'undefined' && window.history && window.history.replaceState) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search + '#/onboarding');
    }
  };

  const refreshUser = async () => {
    const profile = await api.getProfile();
    if (disposed) return null;
    if (profile.ok) {
      user = profile.data.user;
      if (store) store.setUser(user);
    }
    return user;
  };

  /** 回跳：优先 pendingRedirect（登录前想去的地方），其次首页 */
  const finishAndGo = () => {
    const target = api.getPendingRedirect();
    api.clearPendingRedirect();
    const safe = sanitizeRedirect(target, '#/');
    navigate(safe, { replace: true });
  };

  /* ------------------------------ 分步提交 ------------------------------ */

  const submitNickname = async () => {
    const field = qs('[data-field="nickname"]', el);
    const value = String(getFieldValue(field) || '').trim();
    const check = validateNickname(value);
    if (!check.ok) {
      setFieldError(field, check.message);
      focusField(field);
      return false;
    }
    if (!api.checkNicknameAvailable(value)) {
      setFieldError(field, MESSAGES.nickname.taken);
      focusField(field);
      return false;
    }
    const result = await api.updateProfile({ nickname: value });
    if (disposed) return false;
    if (!result.ok) {
      setFieldError(field, result.error.message);
      focusField(field);
      return false;
    }
    setFieldError(field, '');
    user = result.data.user;
    if (store) store.setUser(user);
    return true;
  };

  const submitPassword = async () => {
    const field = qs('[data-field="password"]', el);
    const confirm = qs('[data-field="confirmPassword"]', el);
    const value = String(getFieldValue(field) || '');
    const check = validatePassword(value);
    if (!check.ok) {
      setFieldError(field, check.message);
      focusField(field);
      return false;
    }
    const confirmCheck = validateConfirmPassword(value, String(getFieldValue(confirm) || ''));
    if (!confirmCheck.ok) {
      setFieldError(confirm, confirmCheck.message);
      focusField(confirm);
      return false;
    }
    const result = await api.updateProfile({ password: value, confirmPassword: String(getFieldValue(confirm) || '') });
    if (disposed) return false;
    if (!result.ok) {
      const target = result.error.field === 'confirmPassword' ? confirm : field;
      setFieldError(target, result.error.message);
      focusField(target);
      return false;
    }
    setFieldError(field, '');
    setFieldError(confirm, '');
    user = result.data.user;
    if (store) store.setUser(user);
    return true;
  };

  const submitEmail = async () => {
    const field = qs('[data-field="email"]', el);
    const value = String(getFieldValue(field) || '').trim();
    if (!value) return true; // 允许留空跳过
    const check = validateEmail(value, { required: true });
    if (!check.ok) {
      setFieldError(field, check.message);
      focusField(field);
      return false;
    }
    const result = await api.updateProfile({ email: value });
    if (disposed) return false;
    if (!result.ok) {
      setFieldError(field, result.error.message);
      focusField(field);
      return false;
    }
    setFieldError(field, '');
    user = result.data.user;
    if (store) store.setUser(user);
    return true;
  };

  const currentRemindType = () => {
    const checked = qsa('input[name="remindType"]', el).find((input) => input.checked);
    return checked ? checked.value : 'text';
  };

  const submitHint = async () => {
    const type = currentRemindType();
    if (type === 'text') {
      const field = qs('[data-field="passwordHintText"]', el);
      const value = String(getFieldValue(field) || '').trim();
      if (!value) return true; // 留空视为跳过
      const check = validatePasswordHintText(value);
      if (!check.ok) {
        setFieldError(field, check.message);
        focusField(field);
        return false;
      }
      const result = await api.updateProfile({ passwordHint: { type: 'text', hintText: value } });
      if (disposed) return false;
      if (!result.ok) {
        setFieldError(field, result.error.message);
        return false;
      }
      user = result.data.user;
      if (store) store.setUser(user);
      return true;
    }
    const questionField = qs('[data-field="securityQuestion"]', el);
    const answerField = qs('[data-field="securityAnswer"]', el);
    const question = String(getFieldValue(questionField) || '');
    const answer = String(getFieldValue(answerField) || '').trim();
    if (!question && !answer) return true; // 整组留空视为跳过
    const questionCheck = validateSecurityQuestion(question);
    if (!questionCheck.ok) {
      setFieldError(questionField, questionCheck.message);
      focusField(questionField);
      return false;
    }
    const answerCheck = validateSecurityAnswer(answer);
    if (!answerCheck.ok) {
      setFieldError(answerField, answerCheck.message);
      focusField(answerField);
      return false;
    }
    const result = await api.updateProfile({ passwordHint: { type: 'question', question, answer } });
    if (disposed) return false;
    if (!result.ok) {
      setFieldError(answerField, result.error.message);
      return false;
    }
    user = result.data.user;
    if (store) store.setUser(user);
    return true;
  };

  const submitStep = async (target) => {
    if (target === 1) return submitNickname();
    if (target === 2) return submitPassword();
    if (target === 3) return submitEmail();
    return submitHint();
  };

  /* ------------------------------ 交互绑定 ------------------------------ */

  offs.push(
    on(el, 'click', async (event) => {
      const target = event.target;
      if (!target.closest) return;
      if (done) {
        if (target.closest('[data-action="next"]')) finishAndGo();
        if (target.closest('[data-action="go-security"]')) navigate('#/settings/security');
        return;
      }
      if (target.closest('[data-action="prev"]')) {
        if (step > 1) showStep(step - 1);
        return;
      }
      if (target.closest('[data-action="skip"]')) {
        if (step < STEP_COUNT) showStep(step + 1);
        else await complete();
        return;
      }
      if (target.closest('[data-action="switch-account"]')) {
        const confirmed = await modal.confirm({ title: MESSAGES.onboarding.switchConfirm, confirmText: MESSAGES.profile.logout, cancelText: MESSAGES.common.cancel });
        if (confirmed) {
          if (store) await store.logout();
          navigate('#/login', { replace: true });
        }
        return;
      }
      if (target.closest('[data-action="next"]')) {
        setBusy(true);
        const okStep = await submitStep(step);
        setBusy(false);
        if (disposed || !okStep) return;
        if (step < STEP_COUNT) {
          showStep(step + 1);
          return;
        }
        await complete();
      }
    }),
  );

  async function complete() {
    setBusy(true);
    const result = await api.completeOnboarding();
    setBusy(false);
    if (disposed) return;
    if (!result.ok) {
      toast.error(result.error.message);
      return;
    }
    user = result.data.user;
    if (store) store.setUser(user);
    await refreshUser();
    toast.success(MESSAGES.onboarding.done);
    showDone();
  }

  // 密码强度条 + 二次确认实时反馈
  const passwordField = qs('[data-field="password"]', el);
  const strength = qs('[data-role="password-strength"]', el);
  if (passwordField && strength) {
    offs.push(
      on(qs('[data-control]', passwordField), 'input', (event) => {
        updatePasswordStrength(strength, event.target.value);
        setFieldError(passwordField, '');
      }),
    );
  }
  const confirmField = qs('[data-field="confirmPassword"]', el);
  if (confirmField && passwordField) {
    offs.push(
      on(qs('[data-control]', confirmField), 'input', () => {
        const value = String(getFieldValue(passwordField) || '');
        const again = String(getFieldValue(confirmField) || '');
        setFieldError(confirmField, again && value !== again ? MESSAGES.confirmPassword.mismatch : '');
      }),
    );
    offs.push(
      on(qs('[data-control]', confirmField), 'blur', () => {
        const value = String(getFieldValue(passwordField) || '');
        const again = String(getFieldValue(confirmField) || '');
        if (!again) return;
        const check = validateConfirmPassword(value, again);
        setFieldError(confirmField, check.ok ? '' : check.message);
      }),
    );
  }
  // 昵称实时 + 失焦校验
  const nicknameField = qs('[data-field="nickname"]', el);
  if (nicknameField) {
    offs.push(
      on(qs('[data-control]', nicknameField), 'input', () => setFieldError(nicknameField, '')),
    );
    offs.push(
      on(qs('[data-control]', nicknameField), 'blur', (event) => {
        const value = String(event.target.value || '').trim();
        if (!value) return;
        const check = validateNickname(value);
        if (!check.ok) {
          setFieldError(nicknameField, check.message);
          return;
        }
        setFieldError(nicknameField, api.checkNicknameAvailable(value) ? '' : MESSAGES.nickname.taken);
      }),
    );
  }

  // 邮箱失焦校验
  const emailField = qs('[data-field="email"]', el);
  if (emailField) {
    offs.push(
      on(qs('[data-control]', emailField), 'blur', (event) => {
        const value = String(event.target.value || '').trim();
        if (!value) return;
        const check = validateEmail(value, { required: true });
        setFieldError(emailField, check.ok ? '' : check.message);
      }),
    );
  }

  // 提醒方式切换（radio）
  offs.push(
    on(el, 'change', (event) => {
      if (!event.target.matches || !event.target.matches('input[name="remindType"]')) return;
      const type = event.target.value;
      const textField = qs('[data-field="passwordHintText"]', el);
      const group = qs('[data-role="question-group"]', el);
      if (textField) textField.hidden = type !== 'text';
      if (group) group.hidden = type !== 'question';
      for (const card of qsa('.radio-card', el)) {
        const input = qs('input', card);
        card.classList.toggle('is-selected', Boolean(input && input.checked));
      }
    }),
  );

  /* ------------------------------ 初始化 ------------------------------ */

  (async () => {
    await refreshUser();
    if (disposed || !user) return;
    const nicknameInput = qs('[data-field="nickname"] [data-control]', el);
    if (nicknameInput && user.nickname) nicknameInput.value = user.nickname;
    const emailInput = qs('[data-field="email"] [data-control]', el);
    if (emailInput && user.email) emailInput.value = user.email;
    if (user.completeness && user.completeness.isComplete && !done) {
      const banner = qs('[data-role="onboarding-banner"]', el);
      if (banner) banner.hidden = true;
      showDone();
    }
  })();

  showStep(step, { focus: false });
  const prevButton = qs('[data-action="prev"]', el);
  if (prevButton) prevButton.disabled = step <= 1;
  const skipButton = qs('[data-action="skip"]', el);
  if (skipButton) skipButton.hidden = stepMeta(step).required;

  return () => {
    disposed = true;
    for (const off of offs) if (typeof off === 'function') off();
  };
}

export default { render, mount };
