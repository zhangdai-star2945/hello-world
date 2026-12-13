/**
 * 页面 · 账号安全 page-security（#/settings/security）
 * 文件：src/js/pages/settings-security.js
 *
 * 覆盖 R10：改昵称、改密码（需旧密码）、换绑邮箱（短信验证码 + 倒计时）、
 *   修改密码提醒（二选一）、退出登录、注销账号（Modal 二次确认 + 输入确认词「注销」）。
 * 所有修改都走 mock-api，错误内联在对应字段上（aria-live="polite"）。
 */

import { MESSAGES, SECURITY_QUESTIONS } from '../core/constants.js';
import {
  maskEmail,
  maskPhone,
  validateNickname,
  validateOldPassword,
  validatePassword,
  validateConfirmPassword,
  validateEmail,
  validateSmsCode,
  validatePasswordHintText,
  validateSecurityQuestion,
  validateSecurityAnswer,
  validateDeleteConfirmWord,
} from '../core/validators.js';
import { h, qs, qsa, on, cls } from '../core/dom.js';
import api from '../api/mock-api.js';
import { renderField, setFieldError, getFieldValue, focusField, renderPasswordStrength, updatePasswordStrength, bindCodeButton } from '../components/field.js';
import dataBackupCard from '../components/data-backup-card.js';
import modal from '../components/modal.js';
import toast from '../components/toast.js';

const BIND_SCENE = 'bind';

function summaryRow(label, value, action) {
  return h(
    'div',
    { class: 'list__row' },
    h('span', { class: 'list__label' }, label),
    h('span', { class: 'list__value', 'data-role': 'value-' + label }, value),
    action || null,
  );
}

export function render() {
  return h(
    'div',
    { class: 'page__content security-page' },
    h('h1', { class: 'page__title' }, MESSAGES.securityPage.title),
    h(
      'section',
      { class: 'card' },
      h('h2', { class: 'section__title' }, MESSAGES.securityPage.groupAccount),
      h(
        'div',
        { class: 'list' },
        summaryRow(MESSAGES.securityPage.phone, '—', h('span', { class: 'tag tag--muted' }, MESSAGES.securityPage.phoneLocked)),
        summaryRow(
          MESSAGES.securityPage.nickname,
          '—',
          h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'edit-nickname' }, MESSAGES.securityPage.changeNickname),
        ),
        summaryRow(
          MESSAGES.securityPage.email,
          '—',
          h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'bind-email' }, MESSAGES.securityPage.rebindEmail),
        ),
      ),
    ),
    h(
      'section',
      { class: 'card' },
      h('h2', { class: 'section__title' }, MESSAGES.securityPage.groupSecurity),
      h(
        'div',
        { class: 'list' },
        summaryRow(
          MESSAGES.securityPage.password,
          '—',
          h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'change-password' }, MESSAGES.securityPage.changePassword),
        ),
        summaryRow(
          MESSAGES.securityPage.passwordHint,
          '—',
          h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'change-hint' }, MESSAGES.securityPage.changeHint),
        ),
      ),
    ),
    dataBackupCard.render(),
    h(
      'section',
      { class: 'danger-zone' },
      h('h2', { class: 'section__title' }, MESSAGES.securityPage.groupDanger),
      h(
        'div',
        { class: 'danger-zone__list' },
        h('button', { type: 'button', class: 'btn btn--md btn--secondary btn--block', 'data-action': 'logout' }, MESSAGES.profile.logout),
        h('button', { type: 'button', class: 'btn btn--md btn--danger btn--block', 'data-action': 'delete-account' }, MESSAGES.securityPage.deleteAccount),
      ),
    ),
    h('div', { 'data-role': 'security-forms' }),
  );
}

export function mount(el, params = {}, ctx = {}) {
  const navigate = ctx.navigate || (() => {});
  const store = ctx.store;
  const offs = [];
  let disposed = false;
  let user = (store && store.getState().user) || null;

  const setValue = (label, text) => {
    const node = qs('[data-role="value-' + label + '"]', el);
    if (node) node.textContent = text;
  };

  const paintUser = () => {
    if (!user) return;
    setValue(MESSAGES.securityPage.phone, maskPhone(user.phone || ''));
    setValue(MESSAGES.securityPage.nickname, user.nickname || '未设置');
    setValue(MESSAGES.securityPage.email, user.email ? maskEmail(user.email) : MESSAGES.securityPage.emailUnset);
    const hint = user.passwordHint;
    setValue(
      MESSAGES.securityPage.passwordHint,
      hint && (hint.text || hint.question) ? (hint.type === 'question' ? hint.question : hint.text) : MESSAGES.securityPage.hintUnset,
    );
    setValue(MESSAGES.securityPage.password, user.passwordUpdatedAt ? '已设置 · 最近修改 ' + new Date(user.passwordUpdatedAt).toLocaleDateString('zh-CN') : '未设置');
    const bindButton = qs('[data-action="bind-email"]', el);
    if (bindButton) bindButton.textContent = user.email ? MESSAGES.securityPage.rebindEmail : MESSAGES.securityPage.bindEmail;
  };

  const refreshUser = async () => {
    const profile = await api.getProfile();
    if (disposed) return null;
    if (!profile.ok) {
      if (profile.error.code === 'UNAUTHORIZED') navigate('#/login?redirect=' + encodeURIComponent('/settings/security'));
      return null;
    }
    user = profile.data.user;
    if (store) store.setUser(user);
    paintUser();
    return user;
  };

  /* ------------------------------ 改昵称 ------------------------------ */

  const openNickname = () => {
    const field = renderField({ name: 'nickname', label: '新昵称', value: (user && user.nickname) || '', help: MESSAGES.nickname.help, maxlength: 16, required: true });
    const instance = modal.open({
      title: MESSAGES.securityPage.changeNickname,
      content: h('div', { class: 'form' }, field),
      confirmText: MESSAGES.common.confirm,
      onConfirm: async () => {
        const value = String(getFieldValue(field) || '').trim();
        const check = validateNickname(value);
        if (!check.ok) {
          setFieldError(field, check.message);
          return false;
        }
        const result = await api.updateProfile({ nickname: value });
        if (!result.ok) {
          setFieldError(field, result.error.message);
          return false;
        }
        user = result.data.user;
        if (store) store.setUser(user);
        paintUser();
        toast.success(MESSAGES.common.saved);
        return true;
      },
    });
    if (instance) {
      const control = qs('[data-control]', instance.el);
      if (control) control.focus();
    }
  };

  /* ------------------------------ 改密码 ------------------------------ */

  const openPassword = () => {
    const oldField = renderField({ name: 'oldPassword', label: '当前密码', type: 'password', autocomplete: 'current-password', required: true });
    const newField = renderField({ name: 'newPassword', label: '新密码', type: 'password', autocomplete: 'new-password', maxlength: 20, help: MESSAGES.password.help, required: true });
    const strength = renderPasswordStrength();
    const confirmField = renderField({ name: 'confirmPassword', label: '确认新密码', type: 'password', autocomplete: 'new-password', maxlength: 20, required: true });
    const off = on(qs('[data-control]', newField), 'input', (event) => updatePasswordStrength(strength, event.target.value));
    const instance = modal.open({
      title: MESSAGES.securityPage.changePassword,
      content: h('div', { class: 'form' }, oldField, newField, strength, confirmField),
      confirmText: MESSAGES.common.confirm,
      onConfirm: async () => {
        const oldValue = String(getFieldValue(oldField) || '');
        const newValue = String(getFieldValue(newField) || '');
        const oldCheck = validateOldPassword(oldValue);
        if (!oldCheck.ok) {
          setFieldError(oldField, oldCheck.message);
          return false;
        }
        const newCheck = validatePassword(newValue);
        if (!newCheck.ok) {
          setFieldError(newField, newCheck.message);
          return false;
        }
        const confirmCheck = validateConfirmPassword(newValue, String(getFieldValue(confirmField) || ''));
        if (!confirmCheck.ok) {
          setFieldError(confirmField, confirmCheck.message);
          return false;
        }
        const result = await api.changePassword({ oldPassword: oldValue, newPassword: newValue, confirmPassword: String(getFieldValue(confirmField) || '') });
        if (!result.ok) {
          const target = result.error.field === 'oldPassword' ? oldField : result.error.field === 'confirmPassword' ? confirmField : newField;
          setFieldError(target, result.error.message);
          return false;
        }
        user = result.data.user;
        if (store) store.setUser(user);
        paintUser();
        toast.success(MESSAGES.password.updated);
        return true;
      },
      onClose: () => off(),
    });
    if (instance) {
      const control = qs('[data-control]', oldField);
      if (control) control.focus();
    }
  };

  /* ---------------------------- 换绑邮箱 ---------------------------- */

  const openEmail = () => {
    const emailField = renderField({ name: 'email', label: '新邮箱', type: 'email', inputmode: 'email', autocomplete: 'email', maxlength: 64, help: MESSAGES.email.help, required: true });
    const codeField = renderField({
      name: 'smsCode',
      label: '短信验证码',
      type: 'text',
      autocomplete: 'one-time-code',
      inputmode: 'numeric',
      maxlength: 6,
      required: true,
      suffix: h('button', { type: 'button', class: 'field__inline-btn', 'data-action': 'send-code' }, MESSAGES.code.getCode),
    });
    const tip = h('p', { class: 'dev-tip', 'data-role': 'dev-code-tip', hidden: true, 'aria-live': 'polite' });
    const instance = modal.open({
      title: user && user.email ? MESSAGES.securityPage.rebindEmail : MESSAGES.securityPage.bindEmail,
      content: h(
        'div',
        { class: 'form' },
        emailField,
        codeField,
        tip,
        h('p', { class: 'field__help' }, '验证码将发送到你的登录手机号 ' + maskPhone((user && user.phone) || '')),
      ),
      confirmText: MESSAGES.common.confirm,
      onConfirm: async () => {
        const email = String(getFieldValue(emailField) || '').trim();
        const emailCheck = validateEmail(email, { required: true });
        if (!emailCheck.ok) {
          setFieldError(emailField, emailCheck.message);
          return false;
        }
        const code = String(getFieldValue(codeField) || '').trim();
        const codeCheck = validateSmsCode(code);
        if (!codeCheck.ok) {
          setFieldError(codeField, codeCheck.message);
          return false;
        }
        const result = await api.bindEmail({ email, code });
        if (!result.ok) {
          const target = result.error.field === 'smsCode' ? codeField : emailField;
          setFieldError(target, result.error.message);
          return false;
        }
        user = result.data.user;
        if (store) store.setUser(user);
        paintUser();
        toast.success(MESSAGES.securityPage.emailUpdated);
        return true;
      },
    });
    if (!instance) return;
    const codeButton = bindCodeButton({
      button: qs('[data-action="send-code"]', instance.el),
      tipEl: tip,
      request: async () => {
        const email = String(getFieldValue(emailField) || '').trim();
        const emailCheck = validateEmail(email, { required: true });
        if (!emailCheck.ok) {
          setFieldError(emailField, emailCheck.message);
          return { ok: false, error: emailCheck };
        }
        return api.sendSmsCode({ phone: (user && user.phone) || '', scene: BIND_SCENE });
      },
      onError: (error) => setFieldError(codeField, (error && error.message) || MESSAGES.common.networkError),
      onSent: (data) => {
        toast.success(MESSAGES.code.sent);
        if (data && data.devCode) codeButton.setTip(MESSAGES.code.devTip.replace('{code}', data.devCode));
      },
    });
    offs.push(() => codeButton.stop());
    const button = qs('[data-action="send-code"]', instance.el);
    if (button) offs.push(on(button, 'click', () => codeButton.trigger()));
    const control = qs('[data-control]', emailField);
    if (control) control.focus();
  };

  /* -------------------------- 修改密码提醒 -------------------------- */

  const openHint = () => {
    const hint = (user && user.passwordHint) || null;
    const type = hint && hint.type === 'question' ? 'question' : 'text';
    const textField = renderField({
      name: 'passwordHintText',
      label: '自定义提醒语',
      type: 'textarea',
      value: hint && hint.type === 'text' ? hint.text : '',
      maxlength: 50,
      help: MESSAGES.hint.help,
      rows: 3,
    });
    textField.hidden = type !== 'text';
    const questionField = renderField({
      name: 'securityQuestion',
      label: '密保问题',
      type: 'select',
      value: hint && hint.type === 'question' ? hint.question : '',
      placeholder: '请选择密保问题',
      options: SECURITY_QUESTIONS.map((question) => ({ value: question, label: question })),
    });
    const answerField = renderField({ name: 'securityAnswer', label: '密保答案', type: 'text', maxlength: 20, placeholder: '2–20 个字符' });
    const group = h('div', { 'data-role': 'question-group', hidden: type !== 'question' }, questionField, answerField);
    const radios = h(
      'div',
      { class: 'radio-group', role: 'radiogroup', 'aria-label': MESSAGES.remindType.required },
      ['text', 'question'].map((value) =>
        h(
          'label',
          { class: cls('radio-card', value === type && 'is-selected') },
          h('input', { type: 'radio', name: 'remindTypeModal', value, checked: value === type }),
          h('span', { class: 'radio-card__label' }, value === 'text' ? MESSAGES.remindType.text : MESSAGES.remindType.question),
        ),
      ),
    );
    const off = on(radios, 'change', (event) => {
      const next = event.target.value;
      textField.hidden = next !== 'text';
      group.hidden = next !== 'question';
      for (const card of qsa('.radio-card', radios)) {
        const input = qs('input', card);
        card.classList.toggle('is-selected', Boolean(input && input.checked));
      }
    });
    const instance = modal.open({
      title: MESSAGES.securityPage.changeHint,
      content: h('div', { class: 'form' }, radios, textField, group),
      confirmText: MESSAGES.common.confirm,
      onConfirm: async () => {
        const checked = qsa('input[name="remindTypeModal"]', radios).find((input) => input.checked);
        const currentType = checked ? checked.value : 'text';
        let payload;
        if (currentType === 'text') {
          const value = String(getFieldValue(textField) || '').trim();
          const check = validatePasswordHintText(value);
          if (!check.ok) {
            setFieldError(textField, check.message);
            return false;
          }
          payload = { type: 'text', hintText: value };
        } else {
          const question = String(getFieldValue(questionField) || '');
          const answer = String(getFieldValue(answerField) || '').trim();
          const questionCheck = validateSecurityQuestion(question);
          if (!questionCheck.ok) {
            setFieldError(questionField, questionCheck.message);
            return false;
          }
          const answerCheck = validateSecurityAnswer(answer);
          if (!answerCheck.ok) {
            setFieldError(answerField, answerCheck.message);
            return false;
          }
          payload = { type: 'question', question, answer };
        }
        const result = await api.setPasswordReminder(payload);
        if (!result.ok) {
          setFieldError(currentType === 'text' ? textField : answerField, result.error.message);
          return false;
        }
        user = result.data.user;
        if (store) store.setUser(user);
        paintUser();
        toast.success(MESSAGES.common.saved);
        return true;
      },
      onClose: () => off(),
    });
  };

  /* ---------------------------- 退出 / 注销 ---------------------------- */

  const doLogout = async () => {
    const confirmed = await modal.confirm({ title: MESSAGES.profile.logoutConfirm, confirmText: MESSAGES.profile.logout, cancelText: MESSAGES.common.cancel });
    if (!confirmed) return;
    if (store) await store.logout();
    toast.success(MESSAGES.profile.logoutDone);
    navigate('#/login', { replace: true });
  };

  const openDelete = () => {
    const wordField = renderField({
      name: 'deleteConfirmWord',
      label: '确认词',
      placeholder: MESSAGES.deleteAccount.placeholder,
      autocomplete: 'off',
      required: true,
    });
    const ack = h(
      'label',
      { class: 'checkbox', for: 'delete-ack' },
      h('input', { id: 'delete-ack', class: 'checkbox__input', type: 'checkbox', 'data-control': 'ack' }),
      h('span', { class: 'checkbox__box', 'aria-hidden': 'true' }, '✓'),
      h('span', { class: 'checkbox__text' }, MESSAGES.deleteAccount.ack),
    );
    const instance = modal.open({
      title: MESSAGES.deleteAccount.title,
      danger: true,
      size: 'lg',
      content: h(
        'div',
        { class: 'form' },
        h('ul', { class: 'danger-zone__list' }, MESSAGES.deleteAccount.lines.map((line) => h('li', null, line))),
        wordField,
        h('div', { class: 'field field--checkbox' }, ack),
      ),
      confirmText: MESSAGES.securityPage.deleteAccount,
      onConfirm: async () => {
        const word = String(getFieldValue(wordField) || '').trim();
        const wordCheck = validateDeleteConfirmWord(word);
        if (!wordCheck.ok) {
          setFieldError(wordField, wordCheck.message);
          return false;
        }
        const ackInput = qs('[data-control="ack"]', instance.el);
        if (!ackInput || !ackInput.checked) {
          toast.error(MESSAGES.deleteAccount.ack);
          return false;
        }
        const result = await api.deleteAccount({ confirmWord: word, acknowledged: true });
        if (!result.ok) {
          setFieldError(wordField, result.error.message);
          return false;
        }
        if (store) store.clearSession();
        toast.success(MESSAGES.deleteAccount.done);
        navigate('#/login', { replace: true });
        return true;
      },
    });
    if (instance) {
      const control = qs('[data-control]', wordField);
      if (control) control.focus();
    }
  };

  offs.push(
    on(el, 'click', (event) => {
      const target = event.target;
      if (!target.closest) return;
      if (target.closest('[data-action="edit-nickname"]')) openNickname();
      else if (target.closest('[data-action="change-password"]')) openPassword();
      else if (target.closest('[data-action="bind-email"]')) openEmail();
      else if (target.closest('[data-action="change-hint"]')) openHint();
      else if (target.closest('[data-action="logout"]')) doLogout();
      else if (target.closest('[data-action="delete-account"]')) openDelete();
    }),
  );

  // 数据备份卡片（导出 / 导入）：只在本页挂载，事件绑定与清理都在组件内部
  const backupEl = qs('[data-role="data-backup"]', el);
  if (backupEl) offs.push(dataBackupCard.mount(backupEl));

  refreshUser();

  return () => {
    disposed = true;
    for (const off of offs) if (typeof off === 'function') off();
  };
}

export default { render, mount };
