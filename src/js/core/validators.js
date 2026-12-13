/**
 * 定期购 · 校验规则（纯 ESM；顶层不得访问 window / document / localStorage）
 * 唯一口径：docs/01-product-design.md §4 字段字典 + §5.2 密码规则
 * 所有函数统一返回 { ok: boolean, code: string, message: string }
 *   - 校验通过：{ ok: true, code: '', message: '' }
 *   - 校验失败：{ ok: false, code: ERROR_CODES.*, message: '中文原文' }
 * 调用方（页面 / mock-api / tools/validate.mjs）不得改写文案，只能透传 message。
 */

import {
  ERROR_CODES,
  MESSAGES,
  CODE_RULES,
  LIMITS,
  SECURITY_QUESTIONS,
  REDIRECT_BLOCKLIST,
  REDIRECT_MAX_LENGTH,
  MASK,
} from './constants.js';

/* ------------------------------- 内部工具 ------------------------------- */

const OK = { ok: true, code: '', message: '' };

function fail(code, message) {
  return { ok: false, code, message };
}

const fill = (template, vars) =>
  String(template).replace(/\{(\w+)\}/g, (match, key) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : match,
  );

export { fill as formatMessage };

/** 统一 trim（密码字段不 trim，见 01 §4 规则说明） */
export function trimValue(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

/* ------------------------------- 手机号 ------------------------------- */

/** 输入实时过滤：只留数字并截断到 11 位 */
export function normalizePhone(input) {
  return String(input === null || input === undefined ? '' : input)
    .replace(/\D/g, '')
    .slice(0, 11);
}

/** 手机号格式（不含业务状态）：/^1[3-9]\d{9}$/ */
export function isValidPhoneFormat(value) {
  return /^1[3-9]\d{9}$/.test(trimValue(value));
}

export function validatePhone(value) {
  const phone = trimValue(value);
  if (!phone) return fail(ERROR_CODES.PHONE_REQUIRED, MESSAGES.phone.required);
  if (!isValidPhoneFormat(phone)) return fail(ERROR_CODES.PHONE_INVALID, MESSAGES.phone.invalid);
  return OK;
}

/** 场景化的注册状态错误（由 mock-api 返回后透传） */
export function phoneExistsResult() {
  return fail(ERROR_CODES.PHONE_EXISTS, MESSAGES.phone.exists);
}
export function phoneNotRegisteredResult() {
  return fail(ERROR_CODES.PHONE_NOT_REGISTERED, MESSAGES.phone.notRegistered);
}

/* ------------------------------- 验证码 ------------------------------- */

/** 输入实时过滤：只留数字并截断到 6 位 */
export function normalizeSmsCode(input) {
  return String(input === null || input === undefined ? '' : input)
    .replace(/\D/g, '')
    .slice(0, CODE_RULES.LENGTH);
}

export function isValidSmsCodeFormat(value) {
  return new RegExp('^\\d{' + CODE_RULES.LENGTH + '}$').test(trimValue(value));
}

export function validateSmsCode(value) {
  const code = trimValue(value);
  if (!code) return fail(ERROR_CODES.CODE_REQUIRED, MESSAGES.code.required);
  if (!isValidSmsCodeFormat(code)) return fail(ERROR_CODES.CODE_INVALID_FORMAT, MESSAGES.code.invalidFormat);
  return OK;
}

/* ------------------------------- 昵称 ------------------------------- */

export function isValidNickname(value) {
  const nickname = trimValue(value);
  if (!/^[\u4e00-\u9fa5A-Za-z0-9_]{2,16}$/.test(nickname)) return false;
  if (/^_+$/.test(nickname)) return false;
  return true;
}

export function validateNickname(value) {
  const nickname = trimValue(value);
  if (!nickname) return fail(ERROR_CODES.NICKNAME_REQUIRED, MESSAGES.nickname.required);
  if (/^_+$/.test(nickname)) return fail(ERROR_CODES.NICKNAME_INVALID, MESSAGES.nickname.underscoreOnly);
  if (!/^[\u4e00-\u9fa5A-Za-z0-9_]{2,16}$/.test(nickname)) {
    return fail(ERROR_CODES.NICKNAME_INVALID, MESSAGES.nickname.invalid);
  }
  return OK;
}

/* ------------------------------- 密码 ------------------------------- */

/** 弱口令黑名单（01 §5.2，比对时转小写完全匹配） */
export const WEAK_PASSWORDS = [
  '12345678',
  '123456789',
  'password',
  'password1',
  'qwerty123',
  'abc12345',
  'a1234567',
  '1qaz2wsx',
];

export const PASSWORD_ALLOWED_CHARS = /^[A-Za-z0-9!@#$%^&*()_+\-=.,?]+$/;

export function isWeakPassword(password) {
  return WEAK_PASSWORDS.includes(String(password).toLowerCase());
}

export function hasUppercase(value) {
  return /[A-Z]/.test(String(value));
}
export function hasLowercase(value) {
  return /[a-z]/.test(String(value));
}
export function hasDigit(value) {
  return /\d/.test(String(value));
}
export function hasSpecial(value) {
  return /[!@#$%^&*()_+\-=.,?]/.test(String(value));
}

/** 密码硬规则逐条判定（返回第一个命中的错误） */
export function validatePassword(value) {
  const password = value === null || value === undefined ? '' : String(value);
  if (!password) return fail(ERROR_CODES.PASSWORD_REQUIRED, MESSAGES.password.required);
  if (password.length < 8 || password.length > 20) {
    return fail(ERROR_CODES.PASSWORD_LENGTH, MESSAGES.password.length);
  }
  if (!PASSWORD_ALLOWED_CHARS.test(password)) {
    return fail(ERROR_CODES.PASSWORD_ILLEGAL_CHAR, MESSAGES.password.illegalChar);
  }
  if (!(hasUppercase(password) && hasLowercase(password) && hasDigit(password))) {
    return fail(ERROR_CODES.PASSWORD_CHARSET, MESSAGES.password.charset);
  }
  if (isWeakPassword(password)) {
    return fail(ERROR_CODES.PASSWORD_TOO_SIMPLE, MESSAGES.password.tooSimple);
  }
  return OK;
}

export function validateOldPassword(value) {
  const password = value === null || value === undefined ? '' : String(value);
  if (!password) return fail(ERROR_CODES.OLD_PASSWORD_REQUIRED, MESSAGES.oldPassword.required);
  return OK;
}

export function validateConfirmPassword(password, confirmPassword) {
  const confirm = confirmPassword === null || confirmPassword === undefined ? '' : String(confirmPassword);
  if (!confirm) return fail(ERROR_CODES.CONFIRM_REQUIRED, MESSAGES.confirmPassword.required);
  if (confirm !== String(password === null || password === undefined ? '' : password)) {
    return fail(ERROR_CODES.CONFIRM_MISMATCH, MESSAGES.confirmPassword.mismatch);
  }
  return OK;
}

/* ------------------------------- 邮箱 ------------------------------- */

export const EMAIL_MAX_LENGTH = 64;
export const EMAIL_PATTERN = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

export function isValidEmail(value) {
  const email = trimValue(value);
  if (!email || email.length > EMAIL_MAX_LENGTH) return false;
  if (!EMAIL_PATTERN.test(email)) return false;
  if (email.includes('..')) return false;
  const domain = email.slice(email.indexOf('@') + 1);
  if (domain.startsWith('-') || domain.endsWith('-')) return false;
  const labels = domain.split('.');
  if (labels.some((label) => label.startsWith('-') || label.endsWith('-'))) return false;
  return true;
}

/** required=false 时允许空值（邮箱为可跳过项） */
export function validateEmail(value, options = {}) {
  const { required = false } = options;
  const email = trimValue(value);
  if (!email) {
    if (required) return fail(ERROR_CODES.EMAIL_INVALID, MESSAGES.email.invalid);
    return OK;
  }
  if (email.length > EMAIL_MAX_LENGTH) return fail(ERROR_CODES.EMAIL_TOO_LONG, MESSAGES.email.tooLong);
  if (!isValidEmail(email)) return fail(ERROR_CODES.EMAIL_INVALID, MESSAGES.email.invalid);
  return OK;
}

/* ---------------------------- 密码提醒 / 密保 ---------------------------- */

export function validatePasswordHintText(value) {
  const text = trimValue(value);
  if (!text) return fail(ERROR_CODES.HINT_REQUIRED, MESSAGES.hint.required);
  if (text.length < 10 || text.length > 50) return fail(ERROR_CODES.HINT_LENGTH, MESSAGES.hint.length);
  if (/^\d+$/.test(text)) return fail(ERROR_CODES.HINT_ALL_DIGITS, MESSAGES.hint.allDigits);
  return OK;
}

export function validateSecurityQuestion(value) {
  const question = trimValue(value);
  if (!question) return fail(ERROR_CODES.QUESTION_REQUIRED, MESSAGES.security.questionRequired);
  if (!SECURITY_QUESTIONS.includes(question)) {
    return fail(ERROR_CODES.QUESTION_REQUIRED, MESSAGES.security.questionRequired);
  }
  return OK;
}

export function validateSecurityAnswer(value) {
  const answer = trimValue(value);
  if (!answer) return fail(ERROR_CODES.ANSWER_REQUIRED, MESSAGES.security.answerRequired);
  if (!/^[\u4e00-\u9fa5A-Za-z0-9]{2,20}$/.test(answer)) {
    return fail(ERROR_CODES.ANSWER_INVALID, MESSAGES.security.answerInvalid);
  }
  return OK;
}

/** 密码提醒二选一整体校验（引导步骤 4 / 账号安全 Modal 共用） */
export function validatePasswordReminder(input = {}) {
  const type = trimValue(input.type);
  if (type !== 'text' && type !== 'question') {
    return fail(ERROR_CODES.REMIND_TYPE_REQUIRED, MESSAGES.remindType.required);
  }
  if (type === 'text') return validatePasswordHintText(input.hintText);
  const question = validateSecurityQuestion(input.question);
  if (!question.ok) return question;
  return validateSecurityAnswer(input.answer);
}

/* ------------------------------- 其他字段 ------------------------------- */

export function validateAgreeTerms(value) {
  if (value === true) return OK;
  return fail(ERROR_CODES.TERMS_REQUIRED, MESSAGES.terms.required);
}

export function validateDeleteConfirmWord(value) {
  const word = trimValue(value);
  if (!word) return fail(ERROR_CODES.CONFIRM_WORD_REQUIRED, MESSAGES.deleteAccount.wordRequired);
  if (word !== '注销') return fail(ERROR_CODES.CONFIRM_WORD_MISMATCH, MESSAGES.deleteAccount.wordMismatch);
  return OK;
}

export function validateReceiverName(value) {
  const name = trimValue(value);
  if (!/^[\u4e00-\u9fa5A-Za-z ]{2,12}$/.test(name)) {
    return fail(ERROR_CODES.RECEIVER_NAME_INVALID, MESSAGES.receiver.nameInvalid);
  }
  return OK;
}

export function validateReceiverPhone(value) {
  if (!isValidPhoneFormat(value)) return fail(ERROR_CODES.RECEIVER_PHONE_INVALID, MESSAGES.receiver.phoneInvalid);
  return OK;
}

export function validateReceiverAddress(value) {
  const address = trimValue(value);
  if (address.length < 5 || address.length > 60) {
    return fail(ERROR_CODES.RECEIVER_ADDRESS_INVALID, MESSAGES.receiver.addressInvalid);
  }
  return OK;
}

export function validateSearchKeyword(value) {
  const keyword = trimValue(value).slice(0, LIMITS.SEARCH_MAX);
  if (!keyword) return OK;
  return { ok: true, code: '', message: '', value: keyword };
}

export function validateQuantity(value, options = {}) {
  const { max = LIMITS.QTY_MAX, stock = null } = options;
  const raw = typeof value === 'number' ? value : Number(trimValue(value));
  if (!Number.isInteger(raw) || raw < LIMITS.QTY_MIN || raw > LIMITS.QTY_MAX) {
    return fail(ERROR_CODES.QTY_INVALID, MESSAGES.quantity.invalid);
  }
  if (stock !== null && raw > stock) {
    return fail(ERROR_CODES.QTY_STOCK, fill(MESSAGES.quantity.stock, { n: stock }));
  }
  const upper = Math.min(max, LIMITS.QTY_MAX, stock === null ? LIMITS.QTY_MAX : stock);
  if (raw > upper) return fail(ERROR_CODES.QTY_INVALID, MESSAGES.quantity.limit);
  return OK;
}

/* --------------------------- 回跳白名单（RUL-07） --------------------------- */

/**
 * redirect 白名单校验：① 以 / 开头；② 不以 // 或 /\ 开头；
 * ③ 不以 /login、/register、/onboarding 开头；④ 长度 ≤ 200
 */
export function isSafeRedirect(raw) {
  if (raw === null || raw === undefined) return false;
  let value = String(raw).trim();
  if (!value) return false;
  if (value.length > REDIRECT_MAX_LENGTH) return false;
  // 允许调用方传入 '#/cart' 或 '/cart' 两种写法，统一成 '/cart' 判定
  if (value.startsWith('#')) value = value.slice(1);
  if (!value.startsWith('/')) return false;
  if (value.startsWith('//') || value.startsWith('/\\')) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) return false;
  const path = value.split('?')[0].split('#')[0];
  return !REDIRECT_BLOCKLIST.some((blocked) => path === blocked || path.startsWith(blocked + '/'));
}

/** 校验通过返回 '#{path}'，否则返回 fallback（默认 '#/'） */
export function sanitizeRedirect(raw, fallback = '#/') {
  if (!isSafeRedirect(raw)) return fallback;
  let value = String(raw).trim();
  if (!value.startsWith('#')) value = '#' + value;
  return value;
}

/* ------------------------------- 脱敏 ------------------------------- */

export function maskPhone(phone) {
  const value = normalizePhone(phone);
  if (value.length !== 11) return value;
  return value.slice(0, 3) + MASK.PHONE_STARS + value.slice(7);
}

export function maskEmail(email) {
  const value = trimValue(email);
  if (!value) return '';
  const at = value.indexOf('@');
  if (at <= 0) return value;
  const name = value.slice(0, at);
  const domain = value.slice(at);
  const head = name.slice(0, 1);
  return head + MASK.EMAIL_STARS + domain;
}
