/**
 * 定期购 · 安全与随机工具（纯 ESM；顶层不得访问 window / document / localStorage）
 * 口径来源：docs/01-product-design.md §5.1 验证码生成、§5.2 密码强度分级、§5.5 token
 */

import { CODE_RULES, MESSAGES } from './constants.js';
import { hasSpecial, isWeakPassword, validatePassword } from './validators.js';

/* ------------------------------ 随机数 ------------------------------ */

/** 优先使用平台 CSPRNG；不可用时退回 Math.random（仅用于演示环境） */
function randomInt(maxExclusive) {
  const globalCrypto = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (globalCrypto && typeof globalCrypto.getRandomValues === 'function' && maxExclusive > 0) {
    const buffer = new Uint32Array(1);
    globalCrypto.getRandomValues(buffer);
    return buffer[0] % maxExclusive;
  }
  return Math.floor(Math.random() * maxExclusive);
}

/** 6 位数字验证码，允许前导 0（01 §5.1 规则 1） */
export function randomCode(length = CODE_RULES.LENGTH) {
  let out = '';
  for (let i = 0; i < length; i += 1) out += String(randomInt(10));
  return out;
}

/** 32 位十六进制随机串，用于会话 token（01 §5.5） */
export function randomToken(bytes = 16) {
  let out = '';
  for (let i = 0; i < bytes; i += 1) out += randomInt(256).toString(16).padStart(2, '0');
  return out;
}

/** 密码盐（8 位十六进制） */
export function createSalt() {
  let out = '';
  for (let i = 0; i < 4; i += 1) out += randomInt(256).toString(16).padStart(2, '0');
  return out;
}

/* ------------------------------- 哈希 ------------------------------- */

/**
 * 简易哈希（非加密用途）：FNV-1a 32 位 + 长度混合，同输入必得同输出。
 * 仅用于演示环境的「明文不落盘」要求，不得作为真实安全手段。
 */
export function simpleHash(input) {
  const text = String(input === null || input === undefined ? '' : input);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = (Math.imul(h2 ^ code, 0x85ebca6b) >>> 0) + i;
  }
  const tail = ((h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0'));
  return tail + (text.length % 256).toString(16).padStart(2, '0');
}

/** 密码哈希：sxh1$salt$hash（存储结构见 docs/02-architecture.md 数据模型） */
export function hashPassword(password, salt = createSalt()) {
  return ['sxh1', salt, simpleHash(salt + ':' + String(password))].join('$');
}

export function verifyPassword(password, stored) {
  if (!stored || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 3) return false;
  const [, salt, digest] = parts;
  return simpleHash(salt + ':' + String(password)) === digest;
}

/* ---------------------------- 密码强度评分 ---------------------------- */

/**
 * 强度分级（01 §5.2）：
 *   硬规则未通过 → 弱
 *   硬规则通过且加分项 extra <= 1 → 中
 *   硬规则通过且加分项 extra >= 2 → 强
 * 加分项（各 1 分，满分 4）：长度 ≥12、含特殊字符、长度 ≥16、不含 3 位及以上顺序/重复字符
 */
export function passwordExtras(password) {
  const value = String(password === null || password === undefined ? '' : password);
  const extras = [];
  if (value.length >= 12) extras.push('length12');
  if (hasSpecial(value)) extras.push('special');
  if (value.length >= 16) extras.push('length16');
  if (!hasSequentialRun(value)) extras.push('noSequential');
  return extras;
}

/** 是否存在连续 3 位及以上的顺序（abc / 123 / 321）或重复（aaa / 111） */
export function hasSequentialRun(password) {
  const value = String(password === null || password === undefined ? '' : password);
  for (let i = 0; i + 2 < value.length; i += 1) {
    const a = value.charCodeAt(i);
    const b = value.charCodeAt(i + 1);
    const c = value.charCodeAt(i + 2);
    if (a === b && b === c) return true;
    if (b - a === 1 && c - b === 1) return true;
    if (a - b === 1 && b - c === 1) return true;
  }
  return false;
}

/**
 * @returns {{ level:'weak'|'medium'|'strong', label:string, help:string,
 *             extra:number, extras:string[], hardOk:boolean,
 *             segments:number, code:string, message:string }}
 */
export function scorePassword(password) {
  const hard = validatePassword(password);
  const extras = passwordExtras(password);
  const extra = extras.length;
  const strong = hard.ok && extra >= 2;
  const level = !hard.ok ? 'weak' : strong ? 'strong' : 'medium';
  const label = MESSAGES.password.strength[level];
  const help =
    level === 'weak'
      ? MESSAGES.password.strength.weakHelp
      : level === 'medium'
        ? MESSAGES.password.strength.mediumHelp
        : MESSAGES.password.strength.strongHelp;
  return {
    level,
    label,
    help,
    extra,
    extras,
    hardOk: hard.ok,
    segments: level === 'weak' ? 1 : level === 'medium' ? 2 : 3,
    code: hard.code,
    message: hard.ok ? '' : hard.message,
  };
}

export function isWeakByBlacklist(password) {
  return isWeakPassword(password);
}
