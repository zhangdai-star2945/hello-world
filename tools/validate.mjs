#!/usr/bin/env node
/**
 * 定期购 · 零依赖断言套件（node tools/validate.mjs）
 * 覆盖：R2 验证码规则、R4 昵称、R5 密码、R6 邮箱、R7 密码提醒、RUL-05 金额（整数分）、
 *       RUL-06 首登守卫口径、RUL-07 回跳白名单、路由表与页面文件一致性。
 * 仅使用 Node 内置模块（node:assert/strict、node:fs、node:url），无任何外部依赖。
 * 全部通过 → process.exit(0)；任一失败 → 打印明细并 process.exit(1)。
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, relative, resolve as pathResolve } from 'node:path';

import {
  AFTER_SALE_ITEMS,
  CART_INVALID_REASONS,
  CATALOG_PAGE_SIZE,
  CODE_RULES,
  ERROR_CODES,
  FILTER_TAGS,
  LOCK_RULES,
  MESSAGES,
  ORDER_ACTIONS,
  ORDER_FILTERS,
  ORDER_ROW_ACTIONS,
  ORDER_SHORTCUTS,
  PRICE_RANGES,
  PRODUCT_SERVICES,
  PRODUCT_SERVICE_KEYS,
  RANK_LIMIT,
  RANK_WINDOW_LABELS,
  ROUTE_TABLE,
  SCHEMA_VERSION,
  SEARCH_LIMITS,
  SECURITY_QUESTIONS,
  SEED_LISTED_BASE,
  SHOPS,
  SHOP_BY_CATEGORY,
  SORT_LABELS,
  SORT_OPTIONS,
  STORAGE_KEYS,
  buildDistribution,
  buildProductParams,
  canApplyOrderAction,
  classifyCartLines,
  computeFacets,
  emptyFilterValue,
  filterProducts,
  filterValueFromQuery,
  filterValueToQuery,
  formatCount,
  isSortKey,
  listedAtOf,
  matchFilterTag,
  memberLevelOf,
  normalizeFilterValue,
  orderBadgeCount,
  ratingScoreOf,
  removeFilterItem,
  resolvePaging,
  resolveSkuSelection,
  reviewCountOf,
  shopOfCategory,
  skuGroupsOf,
  skuStockOf,
  sortProductsBy,
  toFilterItems,
  storageKey,
} from '../src/js/core/constants.js';
import { toItems as cr02ActiveFilterItems } from '../src/js/components/active-filters.js';
import { flattenFacets as cr02FlattenFacets } from '../src/js/components/filter-panel.js';
import { pageWindow as cr02PageWindow } from '../src/js/components/pagination.js';
import { clamp as cr02ClampQty } from '../src/js/components/qty-stepper.js';
import { starsOf as cr02StarsOf } from '../src/js/components/rating.js';
import { buildDistribution as cr02ReviewDistribution } from '../src/js/components/review-list.js';
import { isAllSelected as cr02IsAllSelected } from '../src/js/components/sku-selector.js';
import { groupByShop as cr02GroupByShop } from '../src/js/components/shop-group.js';
import { buildRows as cr02BuildRows } from '../src/js/components/spec-table.js';
import { labelOf as cr02StatusLabel, toneOf as cr02StatusTone } from '../src/js/components/order-status-tag.js';
import {
  formatMessage,
  isSafeRedirect,
  isValidEmail,
  maskEmail,
  maskPhone,
  normalizePhone,
  normalizeSmsCode,
  sanitizeRedirect,
  validateAgreeTerms,
  validateConfirmPassword,
  validateDeleteConfirmWord,
  validateEmail,
  validateNickname,
  validatePassword,
  validatePasswordHintText,
  validatePasswordReminder,
  validatePhone,
  validateQuantity,
  validateReceiverAddress,
  validateSecurityAnswer,
  validateSecurityQuestion,
  validateSmsCode,
} from '../src/js/core/validators.js';
import { hashPassword, randomCode, randomToken, scorePassword, simpleHash, verifyPassword } from '../src/js/core/security.js';
import {
  CODE_STATUS,
  buildOrderId,
  codeButtonText,
  codeStatus,
  createCodeState,
  createUser,
  deliveryPromiseText,
  formatCountdown,
  nextOnboardingStep,
  profileCompleteness,
  reduceCode,
  reduceUser,
  resendRemainingSeconds,
  userStage,
  weekendTheme,
} from '../src/js/core/domain.js';
import { calcCartTotals, calcLineTotalCents, formatCents, sumCents } from '../src/js/core/money.js';
import {
  buildSuggestions,
  diceCoefficient,
  editDistance,
  highlightRanges,
  levenshtein,
  normalizeChars,
  normalizeQuery,
  normalizeText,
  scoreProduct,
  searchCatalog,
  searchProducts,
  simThreshold,
  similarity,
  tokenize,
  windowSimilarity,
} from '../src/js/core/search.js';
import { fallbackRankList, rankByDeal, rankBySearch, topKeywords, windowRange } from '../src/js/core/ranking.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

let passed = 0;
const failures = [];
let section = '';

function group(name) {
  section = name;
  console.log('\n── ' + name + ' ' + '─'.repeat(Math.max(0, 58 - name.length)));
}

function it(title, fn) {
  try {
    fn();
    passed += 1;
    console.log('  ✓ ' + title);
  } catch (error) {
    failures.push({ section, title, message: error && error.message ? error.message : String(error) });
    console.log('  ✗ ' + title);
    console.log('      ' + String(error && error.message ? error.message : error).split('\n').join('\n      '));
  }
}

const okResult = (result) => assert.equal(result.ok, true, '期望校验通过，实际失败：' + result.code + ' ' + result.message);
const failResult = (result, code) => {
  assert.equal(result.ok, false, '期望校验失败，实际通过');
  assert.equal(result.code, code, '错误码不匹配：期望 ' + code + '，实际 ' + result.code);
  assert.ok(result.message && result.message.length > 0, '错误文案不得为空');
};

/* ============================ R1 / R2：手机号与验证码 ============================ */

group('R1 手机号（1[3-9]\d{9}）');
it('合法号码通过', () => {
  okResult(validatePhone('13800138000'));
  okResult(validatePhone('19912345678'));
  okResult(validatePhone('  13712345678  '));
});
it('空值 → 请输入手机号', () => {
  failResult(validatePhone(''), ERROR_CODES.PHONE_REQUIRED);
  assert.equal(validatePhone('').message, '请输入手机号');
});
it('非法号码 → 格式文案', () => {
  for (const bad of ['12345678901', '1371234567', '137123456789', 'abcdefghijk', '23712345678']) {
    failResult(validatePhone(bad), ERROR_CODES.PHONE_INVALID);
    assert.equal(validatePhone(bad).message, '手机号格式不正确，请输入 11 位大陆手机号');
  }
});
it('输入过滤：剔除非数字并截断 11 位', () => {
  assert.equal(normalizePhone('138-0013-8000abc'), '13800138000');
  assert.equal(normalizePhone('138001380001234'), '13800138000');
});

group('R2 验证码格式与生命周期（60s 节流 / 300s 过期 / 5 次作废 / 10 次每日上限）');
it('格式：6 位数字，允许前导 0', () => {
  okResult(validateSmsCode('012345'));
  failResult(validateSmsCode(''), ERROR_CODES.CODE_REQUIRED);
  failResult(validateSmsCode('12345'), ERROR_CODES.CODE_INVALID_FORMAT);
  assert.equal(normalizeSmsCode('12a3-456789'), '123456');
  assert.equal(randomCode().length, CODE_RULES.LENGTH);
  assert.match(randomCode(6), /^\d{6}$/);
});
it('发送成功 → active，且 ttl 为 300s', () => {
  const t0 = 1_700_000_000_000;
  const sent = reduceCode(createCodeState({ scene: 'login', phone: '13800138000' }), { type: 'SEND', code: '246810', now: t0 }, t0);
  assert.equal(sent.result.ok, true);
  assert.equal(sent.state.status, CODE_STATUS.active);
  assert.equal(sent.state.expiresAt - sent.state.sentAt, 300 * 1000);
  assert.equal(sent.effects[0].type, 'CODE_SENT');
  assert.equal(sent.effects[0].payload.devCode, '246810');
});
it('60s 内二次发送被拒，文案含剩余秒数', () => {
  const t0 = 1_700_000_000_000;
  let s = reduceCode(createCodeState({ scene: 'login', phone: '13800138000' }), { type: 'SEND', code: '246810', now: t0 }, t0).state;
  const again = reduceCode(s, { type: 'SEND', code: '111111', now: t0 + 20_000 }, t0 + 20_000);
  assert.equal(again.result.ok, false);
  assert.equal(again.result.code, ERROR_CODES.CODE_RATE_LIMITED);
  assert.equal(again.result.message, '操作过于频繁，请 40s 后再试');
  assert.equal(resendRemainingSeconds(s, t0 + 20_000), 40);
  const after60 = reduceCode(s, { type: 'SEND', code: '111111', now: t0 + 60_000 }, t0 + 60_000);
  assert.equal(after60.result.ok, true);
  assert.equal(after60.state.attempts, 0, '重新获取后错误计数归零');
});
it('倒计时按钮文案三态', () => {
  const t0 = 1_700_000_000_000;
  const idle = createCodeState({ scene: 'login', phone: '13800138000' });
  assert.equal(codeButtonText(idle, t0), '获取验证码');
  const active = reduceCode(idle, { type: 'SEND', code: '246810', now: t0 }, t0).state;
  assert.equal(codeButtonText(active, t0 + 1000), '59s 后重发');
  assert.equal(codeButtonText(active, t0 + 61_000), '重新获取');
});
it('300s 后过期 → CODE_EXPIRED', () => {
  const t0 = 1_700_000_000_000;
  const s = reduceCode(createCodeState({ scene: 'forgot', phone: '13800138000' }), { type: 'SEND', code: '246810', now: t0 }, t0).state;
  const late = reduceCode(s, { type: 'VERIFY', code: '246810', now: t0 + 300_001 }, t0 + 300_001);
  assert.equal(late.result.ok, false);
  assert.equal(late.result.code, ERROR_CODES.CODE_EXPIRED);
  assert.equal(codeStatus(s, t0 + 300_001), CODE_STATUS.expired);
});
it('连续 5 次错误作废，前 4 次带剩余次数', () => {
  const t0 = 1_700_000_000_000;
  let state = reduceCode(createCodeState({ scene: 'login', phone: '13800138000' }), { type: 'SEND', code: '246810', now: t0 }, t0).state;
  const messages = [];
  for (let i = 0; i < 5; i += 1) {
    const step = reduceCode(state, { type: 'VERIFY', code: '000000', now: t0 + 1000 + i }, t0 + 1000 + i);
    state = step.state;
    messages.push(step.result.code);
  }
  assert.deepEqual(messages, ['CODE_WRONG', 'CODE_WRONG', 'CODE_WRONG', 'CODE_WRONG', 'CODE_INVALIDATED']);
  const wrong = reduceCode(
    reduceCode(createCodeState({ scene: 'login', phone: '13800138000' }), { type: 'SEND', code: '246810', now: t0 }, t0).state,
    { type: 'VERIFY', code: '000000', now: t0 + 1 },
    t0 + 1,
  );
  assert.equal(wrong.result.message, '验证码错误，还可尝试 4 次');
});
it('作废后即使输入正确码也拒绝', () => {
  const t0 = 1_700_000_000_000;
  const invalidated = createCodeState({ scene: 'login', phone: '13800138000', code: '246810', status: CODE_STATUS.invalidated, sentAt: t0, expiresAt: t0 + 300_000, attempts: 5 });
  const res = reduceCode(invalidated, { type: 'VERIFY', code: '246810', now: t0 + 1000 }, t0 + 1000);
  assert.equal(res.result.code, ERROR_CODES.CODE_INVALIDATED);
  assert.equal(res.result.message, '验证码已失效，请重新获取');
});
it('验证码一次性：成功后同码不可复用', () => {
  const t0 = 1_700_000_000_000;
  const s = reduceCode(createCodeState({ scene: 'login', phone: '13800138000' }), { type: 'SEND', code: '246810', now: t0 }, t0).state;
  const used = reduceCode(s, { type: 'VERIFY', code: '246810', now: t0 + 1000 }, t0 + 1000);
  assert.equal(used.result.ok, true);
  assert.equal(used.state.status, CODE_STATUS.used);
  const reuse = reduceCode(used.state, { type: 'VERIFY', code: '246810', now: t0 + 2000 }, t0 + 2000);
  assert.equal(reuse.result.code, ERROR_CODES.CODE_INVALIDATED);
});
it('四场景互相独立（不同存储键）', () => {
  assert.equal(storageKey.code('login', '13800138000'), 'sxg:code:login:13800138000');
  assert.equal(storageKey.code('forgot', '13800138000'), 'sxg:code:forgot:13800138000');
  assert.notEqual(storageKey.code('login', '13800138000'), storageKey.code('forgot', '13800138000'));
  assert.equal(STORAGE_KEYS.session, 'sxg:session');
});
it('每日上限 10 次', () => {
  const t0 = 1_700_000_000_000;
  let state = createCodeState({ scene: 'login', phone: '13800138000' });
  for (let i = 0; i < 10; i += 1) {
    const now = t0 + i * 61_000;
    const step = reduceCode(state, { type: 'SEND', code: '246810', now }, now);
    assert.equal(step.result.ok, true, '第 ' + (i + 1) + ' 次发送应成功');
    state = step.state;
  }
  const overflow = reduceCode(state, { type: 'SEND', code: '246810', now: t0 + 11 * 61_000 }, t0 + 11 * 61_000);
  assert.equal(overflow.result.code, ERROR_CODES.CODE_DAILY_LIMIT);
  assert.equal(overflow.result.message, '今日验证码发送次数已达上限，请明天再试');
});

/* ============================ R4 昵称 ============================ */

group('R4 昵称（2–16 字符 / 中文字母数字下划线 / 拒绝纯下划线）');
it('合法昵称通过', () => {
  okResult(validateNickname('周末买手小林'));
  okResult(validateNickname('周末买手_小林'));
  okResult(validateNickname('ab'));
  okResult(validateNickname('A_1'));
  okResult(validateNickname(' 周末买手小林 '));
});
it('空 / 1 字 / 17 字 / 非法字符被拒', () => {
  failResult(validateNickname(''), ERROR_CODES.NICKNAME_REQUIRED);
  failResult(validateNickname('林'), ERROR_CODES.NICKNAME_INVALID);
  assert.equal(validateNickname('林').message, '昵称需 2–16 个字符，仅支持中文、字母、数字和下划线');
  failResult(validateNickname('一二三四五六七八九十一二三四五六七'), ERROR_CODES.NICKNAME_INVALID);
  failResult(validateNickname('小林@'), ERROR_CODES.NICKNAME_INVALID);
  failResult(validateNickname('😀😀'), ERROR_CODES.NICKNAME_INVALID);
  failResult(validateNickname('   '), ERROR_CODES.NICKNAME_REQUIRED);
});
it('纯下划线单独文案', () => {
  failResult(validateNickname('___'), ERROR_CODES.NICKNAME_INVALID);
  assert.equal(validateNickname('___').message, '昵称不能全部为下划线');
});

/* ============================ R5 密码 ============================ */

group('R5 密码（8–20 位含大小写+数字 / 弱口令 / 强度分级）');
it('合法密码通过，边界 8 与 20 位', () => {
  okResult(validatePassword('Sxg12345'));
  okResult(validatePassword('Abcd1234'));
  okResult(validatePassword('Xk7#pQm2Lw9z'));
  okResult(validatePassword('Abcdefg1'));
  okResult(validatePassword('Abcdefghij1234567890'));
});
it('长度边界 7 / 21 位被拒', () => {
  failResult(validatePassword('Abc1234'), ERROR_CODES.PASSWORD_LENGTH);
  assert.equal(validatePassword('Abc1234').message, '密码需 8–20 位');
  failResult(validatePassword('Abcdefghij12345678901'), ERROR_CODES.PASSWORD_LENGTH);
});
it('缺大写 / 缺小写 / 缺数字被拒', () => {
  failResult(validatePassword('abcd1234'), ERROR_CODES.PASSWORD_CHARSET);
  failResult(validatePassword('ABCD1234'), ERROR_CODES.PASSWORD_CHARSET);
  failResult(validatePassword('Abcdefgh'), ERROR_CODES.PASSWORD_CHARSET);
  assert.equal(validatePassword('abcd1234').message, '密码需同时包含大写字母、小写字母和数字');
});
it('空格与中文被拒', () => {
  failResult(validatePassword('Abc 1234'), ERROR_CODES.PASSWORD_ILLEGAL_CHAR);
  failResult(validatePassword('Abc12345中文'), ERROR_CODES.PASSWORD_ILLEGAL_CHAR);
  assert.equal(validatePassword('Abc 1234').message, '密码不能包含空格或中文字符');
});
it('弱口令黑名单（8 条）命中 → 过于简单', () => {
  for (const weak of ['12345678', '123456789', 'password', 'password1', 'qwerty123', 'abc12345', 'a1234567', '1qaz2wsx']) {
    const result = validatePassword(weak);
    failResult(result, result.code);
    assert.ok(
      [ERROR_CODES.PASSWORD_CHARSET, ERROR_CODES.PASSWORD_TOO_SIMPLE].includes(result.code),
      weak + ' 应被拒绝，实际 ' + result.code,
    );
  }
  assert.equal(scorePassword('password1').level, 'weak');
});
it('强度分级：abc12345 → 弱；Abcd1234 → 中；Xk7#pQm2Lw9z → 强', () => {
  assert.equal(scorePassword('abc12345').level, 'weak');
  assert.equal(scorePassword('abc12345').label, '弱');
  const medium = scorePassword('Abcd1234');
  assert.equal(medium.level, 'medium');
  assert.equal(medium.label, '中');
  const strong = scorePassword('Xk7#pQm2Lw9z');
  assert.equal(strong.level, 'strong');
  assert.equal(strong.label, '强');
  assert.equal(strong.segments, 3);
});
it('加分项：长度 ≥12 / 特殊字符 / 长度 ≥16 / 无连续 3 位', () => {
  assert.equal(scorePassword('Abcd1234').extra, 0, '123 属连续 3 位，无加分项');
  assert.ok(scorePassword('Abcdefgh1234').extras.includes('length12'));
  assert.ok(scorePassword('Abcd1234!').extras.includes('special'));
  assert.ok(!scorePassword('Abc123xyz').extras.includes('noSequential'));
  assert.ok(scorePassword('Xk7#pQm2Lw9z').extra >= 2);
});
it('确认密码：空 / 不一致 / 大小写敏感', () => {
  okResult(validateConfirmPassword('Sxg12345', 'Sxg12345'));
  failResult(validateConfirmPassword('Sxg12345', ''), ERROR_CODES.CONFIRM_REQUIRED);
  failResult(validateConfirmPassword('Sxg12345', 'sxg12345'), ERROR_CODES.CONFIRM_MISMATCH);
  assert.equal(validateConfirmPassword('Sxg12345', 'sxg12345').message, '两次输入的密码不一致');
});
it('哈希：同输入同输出、可校验、明文不落盘', () => {
  assert.equal(simpleHash('Sxg12345'), simpleHash('Sxg12345'));
  assert.notEqual(simpleHash('Sxg12345'), simpleHash('Sxg12346'));
  const stored = hashPassword('Sxg12345', 'a1b2c3d4');
  assert.equal(stored, 'sxh1$a1b2c3d4$' + simpleHash('a1b2c3d4:Sxg12345'));
  assert.equal(verifyPassword('Sxg12345', stored), true);
  assert.equal(verifyPassword('Sxg12346', stored), false);
  assert.ok(!stored.includes('Sxg12345'), '哈希串不得包含明文');
  assert.match(randomToken(), /^[0-9a-f]{32}$/);
});

/* ============================ R6 邮箱 ============================ */

group('R6 邮箱（标准格式 / ≤64 / 无连续点 / 域名连字符）');
it('合法邮箱通过；可跳过时空值通过', () => {
  okResult(validateEmail('xiaoman@example.com'));
  okResult(validateEmail('a.b+c%d@sub.example.co'));
  okResult(validateEmail(''));
  okResult(validateEmail('', { required: false }));
});
it('边界非法：a@b、a@@b.com、连续点、超长、连字符域名', () => {
  failResult(validateEmail('a@b'), ERROR_CODES.EMAIL_INVALID);
  failResult(validateEmail('a@@b.com'), ERROR_CODES.EMAIL_INVALID);
  failResult(validateEmail('a..b@qq.com'), ERROR_CODES.EMAIL_INVALID);
  // 注：01 §4 只约束「域名不以连字符开头/结尾」，本地部分（-abc@qq.com）不在规则内
  failResult(validateEmail('abc@-qq.com'), ERROR_CODES.EMAIL_INVALID);
  failResult(validateEmail('abc@qq-.com'), ERROR_CODES.EMAIL_INVALID);
  const long = 'a'.repeat(60) + '@qq.com';
  failResult(validateEmail(long), ERROR_CODES.EMAIL_TOO_LONG);
  assert.equal(validateEmail(long).message, '邮箱长度不能超过 64 个字符');
  assert.equal(isValidEmail('a@b'), false);
});
it('脱敏：手机号 138****8000，邮箱 x***@example.com', () => {
  assert.equal(maskPhone('13800138000'), '138****8000');
  assert.equal(maskEmail('xiaoman@example.com'), 'x***@example.com');
  assert.equal(maskEmail('a@qq.com'), 'a***@qq.com');
  assert.equal(maskEmail(''), '');
  assert.equal(maskPhone('13900139000'), '139****9000');
});

/* ============================ R7 密码提醒 ============================ */

group('R7 密码提醒（提醒语 10–50 / 密保问题 + 答案）');
it('提醒语：空 / 长度 / 纯数字', () => {
  okResult(validatePasswordHintText('我常用的是生日加名字首字母'));
  okResult(validatePasswordHintText('一二三四五六七八九十'));
  failResult(validatePasswordHintText(''), ERROR_CODES.HINT_REQUIRED);
  failResult(validatePasswordHintText('太短了'), ERROR_CODES.HINT_LENGTH);
  failResult(validatePasswordHintText('啊'.repeat(51)), ERROR_CODES.HINT_LENGTH);
  failResult(validatePasswordHintText('1234567890'), ERROR_CODES.HINT_ALL_DIGITS);
});
it('密保问题必须为 5 个预设值之一', () => {
  for (const question of SECURITY_QUESTIONS) okResult(validateSecurityQuestion(question));
  failResult(validateSecurityQuestion(''), ERROR_CODES.QUESTION_REQUIRED);
  failResult(validateSecurityQuestion('我自己编的问题？'), ERROR_CODES.QUESTION_REQUIRED);
  assert.equal(SECURITY_QUESTIONS.length, 5);
});
it('密保答案：2–20 字符，仅中文/字母/数字', () => {
  okResult(validateSecurityAnswer('实验一小'));
  okResult(validateSecurityAnswer('ab'));
  failResult(validateSecurityAnswer(''), ERROR_CODES.ANSWER_REQUIRED);
  failResult(validateSecurityAnswer('a'), ERROR_CODES.ANSWER_INVALID);
  failResult(validateSecurityAnswer('答案@'), ERROR_CODES.ANSWER_INVALID);
  failResult(validateSecurityAnswer('啊'.repeat(21)), ERROR_CODES.ANSWER_INVALID);
});
it('二选一整体校验', () => {
  okResult(validatePasswordReminder({ type: 'text', hintText: '我常用的是生日加名字首字母' }));
  okResult(validatePasswordReminder({ type: 'question', question: SECURITY_QUESTIONS[0], answer: '实验一小' }));
  failResult(validatePasswordReminder({}), ERROR_CODES.REMIND_TYPE_REQUIRED);
  failResult(validatePasswordReminder({ type: 'text', hintText: '' }), ERROR_CODES.HINT_REQUIRED);
  failResult(validatePasswordReminder({ type: 'question', question: '', answer: '实验一小' }), ERROR_CODES.QUESTION_REQUIRED);
});

/* ============================ 其他字段 ============================ */

group('R1/R2/R10 其他字段校验');
it('协议勾选必须为 true', () => {
  okResult(validateAgreeTerms(true));
  failResult(validateAgreeTerms(false), ERROR_CODES.TERMS_REQUIRED);
  assert.equal(validateAgreeTerms(false).message, '请先阅读并同意《用户服务协议》和《隐私政策》');
});
it('注销确认词必须严格等于「注销」', () => {
  okResult(validateDeleteConfirmWord('注销'));
  okResult(validateDeleteConfirmWord('  注销  '));
  failResult(validateDeleteConfirmWord(''), ERROR_CODES.CONFIRM_WORD_REQUIRED);
  failResult(validateDeleteConfirmWord('取消'), ERROR_CODES.CONFIRM_WORD_MISMATCH);
});
it('收货信息字段', () => {
  okResult(validateReceiverAddress('上海市浦东新区张江路 88 号 3 号楼 502'));
  failResult(validateReceiverAddress('太短'), ERROR_CODES.RECEIVER_ADDRESS_INVALID);
});
it('数量 1–99 与库存上限', () => {
  okResult(validateQuantity(1));
  okResult(validateQuantity(99));
  failResult(validateQuantity(0), ERROR_CODES.QTY_INVALID);
  failResult(validateQuantity(100), ERROR_CODES.QTY_INVALID);
  failResult(validateQuantity(1.5), ERROR_CODES.QTY_INVALID);
  failResult(validateQuantity('abc'), ERROR_CODES.QTY_INVALID);
  const stock = validateQuantity(5, { stock: 3 });
  failResult(stock, ERROR_CODES.QTY_STOCK);
  assert.equal(stock.message, '库存不足，仅剩 3 件');
});
it('文案模板替换', () => {
  assert.equal(formatMessage(MESSAGES.code.wrong, { n: 3 }), '验证码错误，还可尝试 3 次');
  assert.equal(formatMessage('无占位符', { n: 1 }), '无占位符');
});

/* ============================ RUL-05 金额 ============================ */

group('RUL-05 金额（整数分，禁止浮点误差）');
it('formatCents 千分位 + 两位小数', () => {
  assert.equal(formatCents(0), '¥0.00');
  assert.equal(formatCents(5), '¥0.05');
  assert.equal(formatCents(129900), '¥1,299.00');
  assert.equal(formatCents(123456789), '¥1,234,567.89');
  assert.equal(formatCents(9900), '¥99.00');
});
it('calcLineTotalCents / sumCents', () => {
  assert.equal(calcLineTotalCents({ priceCents: 9900, qty: 3 }), 29700);
  assert.equal(sumCents([{ priceCents: 9900, qty: 3 }, { priceCents: 1290, qty: 7 }]), 38730);
  assert.equal(sumCents([100, 200, 300]), 600);
  assert.equal(sumCents([]), 0);
  assert.equal(sumCents(null), 0);
});
it('验收清单 #20：整数分复算 ¥447.00（文档写 ¥445.20，见 02 号文档调整点）', () => {
  const lines = [
    { productId: 'p-1001', priceCents: 9900, originPriceCents: 15800, qty: 3, selected: true },
    { productId: 'p-1003', priceCents: 1290, originPriceCents: 1980, qty: 7, selected: true },
    { productId: 'p-1012', priceCents: 1990, originPriceCents: 2990, qty: 3, selected: true },
  ];
  const totals = calcCartTotals(lines);
  assert.equal(totals.goodsCents, 44700, '9900×3 + 1290×7 + 1990×3 = 44700 分');
  assert.equal(formatCents(totals.payableCents), '¥447.00');
  assert.equal(totals.itemCount, 13);
  assert.equal(totals.shippingCents, 0);
  assert.equal(totals.discountCents, (15800 - 9900) * 3 + (1980 - 1290) * 7 + (2990 - 1990) * 3);
  lines[1].selected = false;
  const after = calcCartTotals(lines);
  assert.equal(formatCents(after.payableCents), '¥356.70');
  assert.equal(after.itemCount, 6);
});
it('浮点陷阱：0.1 + 0.2 类误差在分运算下不复现', () => {
  const lines = [
    { priceCents: 10, qty: 1, selected: true },
    { priceCents: 20, qty: 1, selected: true },
  ];
  assert.equal(calcCartTotals(lines).payableCents, 30);
  assert.equal(formatCents(calcCartTotals(lines).payableCents), '¥0.30');
  assert.equal(Number.isInteger(calcCartTotals(lines).payableCents), true);
});
it('calcCartTotals 默认只统计已勾选行', () => {
  const lines = [
    { priceCents: 1000, originPriceCents: 1500, qty: 2, selected: true },
    { priceCents: 2000, originPriceCents: 2000, qty: 1, selected: false },
  ];
  assert.equal(calcCartTotals(lines).payableCents, 2000);
  assert.equal(calcCartTotals(lines, { onlySelected: false }).payableCents, 4000);
  assert.equal(calcCartTotals([]).hasSelection, false);
});

/* ============================ RUL-07 回跳白名单 ============================ */

group('RUL-07 redirect 回跳白名单');
it('合法站内路径通过', () => {
  for (const good of ['/cart', '/orders?status=paid', '/product/p-1001', '/category?q=%E8%BD%A6%E5%8E%98%E5%AD%90', '/', '/settings/security']) {
    assert.equal(isSafeRedirect(good), true, good + ' 应为合法');
    assert.equal(sanitizeRedirect(good), '#' + good);
  }
});
it('站外 / 协议相对 / 黑名单路径一律回退 #/', () => {
  for (const bad of ['https://evil.com', '//evil.com', '/\\evil.com', 'javascript:alert(1)', '/login', '/login?tab=code', '/register', '/onboarding', '/onboarding?step=2', 'cart', '']) {
    assert.equal(isSafeRedirect(bad), false, String(bad) + ' 应为非法');
    assert.equal(sanitizeRedirect(bad), '#/', String(bad) + ' 应回退 #/');
  }
});
it('超长 redirect（>200）回退，支持 fallback 覆盖', () => {
  assert.equal(isSafeRedirect('/cart?' + 'a'.repeat(200)), false);
  assert.equal(sanitizeRedirect('//evil.com', '#/orders'), '#/orders');
});

/* ============================ RUL-06 用户状态机与守卫口径 ============================ */

group('RUL-06 用户生命周期状态机');
it('注册 → 资料未完成 → 引导页', () => {
  const step = reduceUser(null, { type: 'REGISTER', phone: '13712345678', now: 1_700_000_000_000 });
  assert.equal(step.user.profileCompleted, false);
  assert.equal(step.stage, 'pending-profile');
  assert.equal(step.effects.some((e) => e.type === 'NAVIGATE' && e.payload.hash === '#/onboarding'), true);
  assert.equal(step.effects.some((e) => e.type === 'SESSION_CREATE'), true);
});
it('完善昵称 + 密码后 profileCompleted = true', () => {
  let user = createUser({ id: 'u-1', phone: '13712345678' });
  user = reduceUser(user, { type: 'UPDATE_PROFILE', patch: { nickname: '周末买手小林' }, now: 1 }).user;
  assert.equal(user.profileCompleted, false, '仅昵称不足以完成');
  user = reduceUser(user, { type: 'UPDATE_PROFILE', patch: { passwordHash: 'sxh1$a$b' }, now: 2 }).user;
  assert.equal(user.profileCompleted, true);
  assert.equal(userStage(user), 'active');
  assert.equal(nextOnboardingStep(user), 3, '邮箱未绑定 → 定位步骤 3');
});
it('资料完善度 4 项与缺失项', () => {
  const user = createUser({ nickname: '小林', passwordHash: 'sxh1$a$b', email: '', passwordHint: null });
  const info = profileCompleteness(user);
  assert.equal(info.completed, 2);
  assert.equal(info.total, 4);
  assert.deepEqual(info.missing.map((m) => m.key), ['email', 'passwordHint']);
  assert.equal(info.nextStep, 3);
  const full = profileCompleteness(
    createUser({ nickname: '小林', passwordHash: 'sxh1$a$b', email: 'a@qq.com', passwordHint: { type: 'text', text: '我常用的是生日加名字首字母' } }),
  );
  assert.equal(full.completed, 4);
  assert.equal(full.isComplete, true);
  assert.equal(full.nextStep, 'done');
});
it('验证码登录：资料未完成 → 跳引导；已完成 → 跳首页', () => {
  const pending = createUser({ id: 'u-1', phone: '13900139000' });
  const a = reduceUser(pending, { type: 'LOGIN_BY_CODE', now: 10 });
  assert.equal(a.effects.find((e) => e.type === 'NAVIGATE').payload.hash, '#/onboarding');
  const active = createUser({ id: 'u-2', phone: '13800138000', nickname: '小林', passwordHash: 'sxh1$a$b' });
  const b = reduceUser(active, { type: 'LOGIN_BY_CODE', now: 10 });
  assert.equal(b.effects.find((e) => e.type === 'NAVIGATE').payload.hash, '#/');
});
it('R8 密码连续 5 次错误 → 锁定 15 分钟，且第 5 次文案为锁定文案', () => {
  let user = createUser({ id: 'u-2', phone: '13800138000', nickname: '小林', passwordHash: 'sxh1$a$b' });
  const now = 1_700_000_000_000;
  const codes = [];
  for (let i = 0; i < 5; i += 1) {
    const step = reduceUser(user, { type: 'PASSWORD_FAILED', now });
    user = step.user;
    codes.push(step.result.code);
  }
  assert.deepEqual(codes, ['PASSWORD_WRONG', 'PASSWORD_WRONG', 'PASSWORD_WRONG', 'PASSWORD_WRONG', 'ACCOUNT_LOCKED']);
  assert.equal(user.lockedUntil, now + LOCK_RULES.LOCK_MS);
  const lockedLogin = reduceUser(user, { type: 'LOGIN_BY_PASSWORD', now: now + 1000 });
  assert.equal(lockedLogin.result.code, 'ACCOUNT_LOCKED');
  assert.equal(lockedLogin.result.message, '密码错误次数过多，请 15 分钟后再试，或改用验证码登录');
  const codeLogin = reduceUser(user, { type: 'LOGIN_BY_CODE', now: now + 1000 });
  assert.equal(codeLogin.result.ok, true, '锁定期间验证码通道必须可用');
  const after15 = reduceUser(user, { type: 'LOGIN_BY_PASSWORD', now: now + LOCK_RULES.LOCK_MS + 1 });
  assert.equal(after15.result.ok, true, '15 分钟后解锁');
});
it('找回密码：新旧相同被拒；注销产生清理副作用', () => {
  const user = createUser({ id: 'u-2', phone: '13800138000', nickname: '小林', passwordHash: 'sxh1$a$b' });
  assert.equal(reduceUser(user, { type: 'RESET_PASSWORD', passwordHash: 'sxh1$a$b' }).result.code, 'PASSWORD_SAME_AS_OLD');
  assert.equal(reduceUser(user, { type: 'RESET_PASSWORD', passwordHash: 'sxh1$c$d' }).result.ok, true);
  const removed = reduceUser(user, { type: 'DELETE_ACCOUNT' });
  assert.equal(removed.user, null);
  assert.deepEqual(removed.effects.map((e) => e.type), ['USER_REMOVED', 'CART_CLEAR', 'ORDERS_CLEAR', 'SESSION_CLEAR', 'NAVIGATE', 'TOAST']);
});
it('退出登录清会话并回登录页', () => {
  const user = createUser({ id: 'u-2', phone: '13800138000', nickname: '小林', passwordHash: 'sxh1$a$b' });
  const out = reduceUser(user, { type: 'LOGOUT' });
  assert.equal(out.user, null);
  assert.equal(out.effects.find((e) => e.type === 'NAVIGATE').payload.hash, '#/login');
});

/* ============================ 双休日历与订单 ============================ */

group('双休日历 / 配送承诺 / 订单号');
it('首页主题按星期切换（2024-05-13 周一 → 05-19 周日）', () => {
  const at = (y, m, d, h = 10) => new Date(y, m - 1, d, h, 0, 0).getTime();
  assert.equal(weekendTheme(at(2024, 5, 13)).key, 'plan');
  assert.equal(weekendTheme(at(2024, 5, 13)).headline, '周末特惠还有 5 天，先把清单列起来');
  assert.equal(weekendTheme(at(2024, 5, 14)).headline, '周末特惠还有 4 天，先把清单列起来');
  assert.equal(weekendTheme(at(2024, 5, 17)).key, 'order');
  assert.equal(weekendTheme(at(2024, 5, 17)).headline, '今天下单，本周末送达');
  assert.equal(weekendTheme(at(2024, 5, 18)).key, 'sat');
  assert.equal(weekendTheme(at(2024, 5, 18)).title, '周六 · 生鲜日');
  assert.equal(weekendTheme(at(2024, 5, 19)).key, 'sun');
  assert.equal(weekendTheme(at(2024, 5, 19)).title, '周日 · 囤货日');
});
it('倒计时格式 HH:MM:SS 且小时可超 24', () => {
  assert.equal(formatCountdown(0), '00:00:00');
  assert.equal(formatCountdown(1000), '00:00:01');
  assert.equal(formatCountdown(3661 * 1000), '01:01:01');
  assert.equal(formatCountdown(124 * 3600 * 1000 + 31 * 60 * 1000 + 8000), '124:31:08');
  assert.equal(formatCountdown(-5), '00:00:00');
});
it('配送承诺：周五/周六/周日 20 点前后', () => {
  const at = (y, m, d, h) => new Date(y, m - 1, d, h, 0, 0).getTime();
  assert.equal(deliveryPromiseText(at(2024, 5, 17, 12)), '本周六 09:00–18:00 送达');
  assert.equal(deliveryPromiseText(at(2024, 5, 18, 12)), '本周日 09:00–18:00 送达');
  assert.equal(deliveryPromiseText(at(2024, 5, 19, 19)), '本周日 09:00–18:00 送达');
  assert.equal(deliveryPromiseText(at(2024, 5, 19, 21)), '下周六 09:00–18:00 送达');
});
it('订单号：SO + yyyyMMdd + 4 位序列，以 UTC+8 计算', () => {
  const ts = Date.UTC(2024, 4, 18, 2, 12);
  assert.equal(buildOrderId(ts, 1), 'SO202405180001');
  assert.equal(buildOrderId(ts, 2), 'SO202405180002');
  assert.equal(buildOrderId(Date.UTC(2024, 4, 18, 15, 30), 1), 'SO202405180001', '15:30Z = 当日 23:30（UTC+8）');
  assert.equal(buildOrderId(Date.UTC(2024, 4, 18, 16, 30), 1), 'SO202405190001', '16:30Z = 次日 00:30（UTC+8）');
});

/* ============================ 路由表与页面文件一致性 ============================ */

group('路由表 ↔ 页面文件一致性（RUL-01 / RUL-04）');
it('路由表是唯一的页面注册机制：name/path/pageId 唯一，且每条路由都有可加载的 loader', () => {
  // ⚠ 这里**不再断言"共有 N 条路由"**。路由数量是会增长的实现细节（16 → 17 → 21 已改过两次，
  //   每次都被迫回来改 validate，说明断言锁错了对象）。真正的契约是：
  //   ① 有且只有一张路由表；② 每条路由都能被 PAGE_LOADERS 加载到；③ 表与 loader 严格一一对应。
  const names = ROUTE_TABLE.map((r) => r.name);
  const paths = ROUTE_TABLE.map((r) => r.path);
  const pageIds = ROUTE_TABLE.map((r) => r.pageId);
  for (const [label, list] of [['name', names], ['path', paths], ['pageId', pageIds]]) {
    const dup = list.filter((value, index) => list.indexOf(value) !== index);
    assert.deepEqual(dup, [], '路由 ' + label + ' 必须唯一，重复项：' + dup.join(','));
  }
  // 只保留下界（CR-05 时的 17 条），防止"路由表被删空也能过"
  assert.ok(ROUTE_TABLE.length >= 17, '路由数不应少于 17 条，实际 ' + ROUTE_TABLE.length);

  const mainSource = readFileSync(join(ROOT, 'src', 'js', 'main.js'), 'utf8');
  const loaderMap = new Map([...mainSource.matchAll(/^\s*(\w+):\s*\(\)\s*=>\s*import\('\.\/pages\/([\w-]+\.js)'\)/gm)]
    .map((match) => [match[1], 'pages/' + match[2]]));
  assert.ok(loaderMap.size >= 17, 'PAGE_LOADERS 解析失败（只解析出 ' + loaderMap.size + ' 条），本条断言将失去意义');

  const missing = ROUTE_TABLE.filter((route) => !loaderMap.has(route.name)).map((route) => route.name);
  assert.deepEqual(missing, [], '这些路由在 PAGE_LOADERS 里没有 loader（页面永远停在启动态）：' + missing.join(','));
  const mismatch = ROUTE_TABLE
    .filter((route) => loaderMap.get(route.name) !== 'pages/' + route.file)
    .map((route) => route.name + ' loader=' + loaderMap.get(route.name) + ' 路由表=pages/' + route.file);
  assert.deepEqual(mismatch, [], 'loader 与路由表指向不一致：' + mismatch.join('； '));
  const routeNames = new Set(names);
  const orphans = [...loaderMap.keys()].filter((name) => !routeNames.has(name));
  assert.deepEqual(orphans, [], 'PAGE_LOADERS 里有孤儿入口（写了却没人能到达）：' + orphans.join(','));

  const admin = ROUTE_TABLE.find((r) => r.name === 'productsAdmin');
  assert.ok(admin, 'CR-05：路由表缺少 productsAdmin');
  assert.equal(admin.path, '/products-admin');
  assert.equal(admin.file, 'products-admin.js');
  assert.equal(admin.requiresAuth, true, 'CR-05：商品管理页必须要求登录');
  assert.equal(admin.requiresRole, 'factory', 'CR-05：商品管理页仅生产经理可进');
  assert.equal(/EXTRA_ROUTES/.test(mainSource), false, '不得再存在第二套路由注册机制（EXTRA_ROUTES）');
  assert.ok(ROUTE_TABLE.some((r) => r.name === 'search' && r.path === '/search' && r.file === 'search.js'));
  assert.equal(ROUTE_TABLE.find((r) => r.name === 'search').requiresAuth, false, 'CR-01：搜索页无需登录');
  // CR-03 定期购：两段路径 /plans/edit 与 /plans 必须都能独立匹配，且都要求登录
  const plans = ROUTE_TABLE.find((r) => r.name === 'plans');
  const planEdit = ROUTE_TABLE.find((r) => r.name === 'planEdit');
  assert.equal(plans.path, '/plans');
  assert.equal(plans.file, 'plans.js');
  assert.equal(planEdit.path, '/plans/edit');
  assert.equal(planEdit.file, 'plan-editor.js');
  assert.equal(plans.requiresAuth, true);
  assert.equal(planEdit.requiresAuth, true);
});
it('D1 需求悬赏单：4 条路由已登记，且"广场公开 / 发布与我的需求需登录"分工正确', () => {
  const expected = [
    { name: 'demands', path: '/demands', file: 'demands.js', pageId: 'page-demands', requiresAuth: false },
    { name: 'demandNew', path: '/demand-new', file: 'demand-new.js', pageId: 'page-demand-new', requiresAuth: true },
    { name: 'demandDetail', path: '/demand/:id', file: 'demand-detail.js', pageId: 'page-demand-detail', requiresAuth: false },
    { name: 'myDemands', path: '/my-demands', file: 'my-demands.js', pageId: 'page-my-demands', requiresAuth: true },
  ];
  for (const spec of expected) {
    const route = ROUTE_TABLE.find((item) => item.name === spec.name);
    assert.ok(route, 'D1 路由缺失：' + spec.name);
    assert.equal(route.path, spec.path, spec.name + ' 的 path 不对');
    assert.equal(route.file, spec.file, spec.name + ' 的页面文件不对');
    assert.equal(route.pageId, spec.pageId, spec.name + ' 的 pageId 不对');
    assert.equal(Boolean(route.requiresAuth), spec.requiresAuth, spec.name + ' 的登录要求不对');
  }
  // 详情页带参数段：必须真的是 /demand/:id（不是 /demand/:demandId 之类，路由只有一套参数写法）
  assert.match(ROUTE_TABLE.find((item) => item.name === 'demandDetail').path, /^\/demand\/:[A-Za-z]+$/);
});

it('每个路由的页面文件真实存在', () => {
  for (const route of ROUTE_TABLE) {
    const file = join(ROOT, 'src', 'js', 'pages', route.file);
    assert.ok(existsSync(file), '缺少页面文件：src/js/pages/' + route.file);
  }
});
it('#/forgot 对应 forgot-password.js（不得新建 forgot.js）', () => {
  const forgot = ROUTE_TABLE.find((r) => r.name === 'forgot');
  assert.equal(forgot.file, 'forgot-password.js');
  assert.ok(existsSync(join(ROOT, 'src', 'js', 'pages', 'forgot-password.js')));
});
it('受保护路由与守卫豁免路由符合 RUL-06（用集合包含判断，不锁死全集）', () => {
  // 同样不再 deepEqual 全等：每加一个需要登录的页就要回来改一次全等清单，是在锁实现细节。
  const protectedSet = new Set(ROUTE_TABLE.filter((r) => r.requiresAuth).map((r) => r.name));
  const mustBeProtected = [
    'cart', 'orders', 'plans', 'planEdit', 'factory', 'productsAdmin',
    'profile', 'security', 'onboarding',
    // D1 需求悬赏单：发布 / 我的需求必须登录；广场与详情是公开的
    'demandNew', 'myDemands',
    // 运筹节拍影子计划看板（只读预览 + 仅存档锁定）
    'cadence',
  ];
  for (const name of mustBeProtected) {
    assert.ok(protectedSet.has(name), '这些页面必须要求登录，但 ' + name + ' 没有 requiresAuth');
  }
  const mustBePublic = ['home', 'category', 'search', 'product', 'demands', 'demandDetail', 'login', 'register', 'forgot', 'notFound'];
  for (const name of mustBePublic) {
    const route = ROUTE_TABLE.find((item) => item.name === name);
    assert.ok(route, '路由表缺少公开页 ' + name);
    assert.equal(route.requiresAuth, false, name + ' 不应要求登录（公开页）');
  }
  // requiresRole 目前只用于"生产经理"这一类角色
  const roleRoutes = ROUTE_TABLE.filter((r) => r.requiresRole);
  assert.ok(roleRoutes.every((r) => r.requiresRole === 'factory'), 'requiresRole 只允许 factory');
  for (const name of ['factory', 'productsAdmin']) {
    assert.ok(roleRoutes.some((r) => r.name === name), 'requiresRole 路由必须包含 ' + name);
  }
  // 角色守卫必须同时要求登录（否则未登录会被当成角色不符）
  assert.ok(roleRoutes.every((r) => r.requiresAuth === true), 'requiresRole 的路由必须同时 requiresAuth');
});
it('运筹节拍影子计划路由 #/cadence 登记为需登录页面', () => {
  const route = ROUTE_TABLE.find((r) => r.name === 'cadence');
  assert.ok(route, 'ROUTE_TABLE 缺少 cadence 路由');
  assert.equal(route.path, '/cadence');
  assert.equal(route.file, 'cadence.js');
  assert.equal(route.pageId, 'page-cadence');
  assert.equal(route.title, '运筹节拍 · 影子计划');
  assert.equal(route.requiresAuth, true);
});
it('core / api 模块在 Node 中可 import（无顶层 window/document 访问）', () => {
  for (const name of ['constants', 'validators', 'security', 'domain', 'money', 'dom', 'search', 'ranking']) {
    assert.ok(existsSync(join(ROOT, 'src', 'js', 'core', name + '.js')), '缺少 core/' + name + '.js');
  }
  assert.ok(existsSync(join(ROOT, 'src', 'js', 'api', 'storage.js')));
  assert.ok(existsSync(join(ROOT, 'src', 'js', 'api', 'mock-api.js')));
});

/* ==================== mock-api 端到端（Node 直接 import 假后端） ==================== */

group('mock-api 端到端（Node 环境 + 存储降级）');

const warnBackup = console.warn;
console.warn = () => {};

// 注入可控的假 localStorage / sessionStorage，用于验证「非法 JSON 降级」路径
function createFakeStorage() {
  const backing = new Map();
  return {
    backing,
    get length() {
      return backing.size;
    },
    key: (index) => Array.from(backing.keys())[index] ?? null,
    getItem: (key) => (backing.has(key) ? backing.get(key) : null),
    setItem: (key, value) => {
      backing.set(key, String(value));
    },
    removeItem: (key) => {
      backing.delete(key);
    },
    clear: () => backing.clear(),
  };
}

const fakeLocal = createFakeStorage();
const fakeSession = createFakeStorage();
globalThis.localStorage = fakeLocal;
globalThis.sessionStorage = fakeSession;

const { local: localStore } = await import('../src/js/api/storage.js');
const mockApiModule = await import('../src/js/api/mock-api.js');
const api = mockApiModule.default;
mockApiModule.setNetworkDelay(0, 1); // 测试期取消 200–600ms 网络延迟

async function itAsync(title, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  ✓ ' + title);
  } catch (error) {
    failures.push({ section, title, message: error && error.message ? error.message : String(error) });
    console.log('  ✗ ' + title);
    console.log('      ' + String(error && error.message ? error.message : error).split('\n').join('\n      '));
  }
}

let demoSession = null;

await itAsync('RUL-08 + CR-01 首次运行自动种子化：9 分类 / 32 商品 / 3 演示账号 / 2 条示例订单 / 14 天事件', async () => {
  const seed = api.bootstrap();
  assert.equal(seed.seeded, true);
  assert.equal(seed.catalog, 32, '01 §6.7 的 12 条 + CR-01 追加的 6 条 + task-81 工业品案例 8 条 + 2026-12-24 新增两类 6 条');
  assert.ok(seed.events.searchEvents > 0 && seed.events.dealEvents > 0, 'CR-01 §五：首次运行注入搜索 / 成交事件');
  const categories = await api.getCategories();
  assert.equal(categories.ok, true);
  assert.equal(categories.data.length, 9, '旧 7 类 + 家用电器 + 工业设备（order 8 / 9）');
  const products = await api.getProducts({});
  assert.equal(products.data.list.length, 32, '旧 26 条 + 新增两类 6 条，旧商品全部保留');
  assert.ok(products.data.list.every((product) => product.brand && Array.isArray(product.keywords) && product.keywords.length), 'CR-01 召回字段已补全');
  const users = localStore.get('sxg:users', []);
  assert.equal(users.length, 3, '2 个买家演示账号 + 1 个生产经理演示账号（CR-04）');
  const demo = users.find((user) => user.phone === '13800138000');
  assert.equal(demo.profileCompleted, true);
  assert.equal(demo.nickname, '周末买手小林');
  assert.ok(demo.passwordHash.startsWith('sxh1$'));
  assert.ok(!JSON.stringify(demo).includes('Sxg12345'), '明文密码不得落盘');
  const pending = users.find((user) => user.phone === '13900139000');
  assert.equal(pending.profileCompleted, false);
  const orders = localStore.get('sxg:orders:u-13800138000', []);
  assert.equal(orders.length, 2);
  assert.deepEqual(orders.map((order) => order.id).sort(), ['SO202405180001', 'SO202405190002']);
  assert.equal(orders.find((order) => order.id === 'SO202405190002').totalCents, 14490);
  assert.equal(orders.find((order) => order.id === 'SO202405180001').totalCents, 14880);
});

await itAsync('R8 密码登录成功 → 会话写入 localStorage（记住我）', async () => {
  const result = await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: true });
  assert.equal(result.ok, true);
  assert.equal(result.data.needOnboarding, false);
  assert.equal(result.data.session.remember, true);
  assert.equal(result.data.session.expiresAt - result.data.session.issuedAt, 30 * 24 * 3600 * 1000);
  assert.ok(fakeLocal.getItem('sxg:session'), '记住我应写入 localStorage');
  assert.equal(fakeSession.getItem('sxg:session'), null);
  demoSession = result.data.session;
  const profile = await api.getProfile();
  assert.equal(profile.data.user.nickname, '周末买手小林');
  assert.equal(profile.data.user.passwordHint.type, 'text');
  assert.equal(profile.data.user.passwordHint.text, '我常用的是生日加名字首字母');
});

await itAsync('初始演示账号的手机号 13900139000 未完成资料 → 登录后需引导', async () => {
  const sent = await api.sendSmsCode({ phone: '13900139000', scene: 'login' });
  assert.equal(sent.ok, true);
  const result = await api.loginByCode({ phone: '13900139000', code: sent.data.devCode, remember: false });
  assert.equal(result.ok, true);
  assert.equal(result.data.needOnboarding, true);
  assert.equal(fakeSession.getItem('sxg:session') !== null, true, '未勾选记住我应写入 sessionStorage');
});

await itAsync('R1/R2 未注册号码发登录码 → PHONE_NOT_REGISTERED；已注册号码注册 → PHONE_EXISTS', async () => {
  const notRegistered = await api.sendSmsCode({ phone: '13712345678', scene: 'login' });
  assert.equal(notRegistered.ok, false);
  assert.equal(notRegistered.error.code, 'PHONE_NOT_REGISTERED');
  assert.equal(notRegistered.error.message, '该手机号尚未注册，请先注册');
  const exists = await api.sendSmsCode({ phone: '13800138000', scene: 'register' });
  assert.equal(exists.ok, false);
  assert.equal(exists.error.code, 'PHONE_EXISTS');
  assert.equal(exists.error.message, '该手机号已注册，请直接登录');
});

await itAsync('R1/R3 注册 → 自动建会话（profileCompleted=false）→ 完善资料 → 解除强制引导', async () => {
  const sent = await api.sendSmsCode({ phone: '13712345678', scene: 'register' });
  assert.equal(sent.ok, true);
  assert.match(sent.data.devCode, /^\d{6}$/);
  const badTerms = await api.register({ phone: '13712345678', code: sent.data.devCode, agreeTerms: false });
  assert.equal(badTerms.ok, false);
  assert.equal(badTerms.error.code, 'TERMS_REQUIRED');
  const registered = await api.register({ phone: '13712345678', code: sent.data.devCode, agreeTerms: true });
  assert.equal(registered.ok, true);
  assert.equal(registered.data.needOnboarding, true);
  assert.equal(registered.data.user.profileCompleted, false);

  const nickname = await api.updateProfile({ nickname: '周末买手小林' });
  assert.equal(nickname.ok, false);
  assert.equal(nickname.error.code, 'NICKNAME_TAKEN', '昵称唯一性大小写不敏感');
  const okNickname = await api.updateProfile({ nickname: '囤货达人5678' });
  assert.equal(okNickname.ok, true);
  assert.equal(okNickname.data.user.profileCompleted, false, '仅昵称不足以完成引导');
  const okPassword = await api.updateProfile({ password: 'Abcd1234', confirmPassword: 'Abcd1234' });
  assert.equal(okPassword.ok, true);
  assert.equal(okPassword.data.user.profileCompleted, true);
  const email = await api.updateProfile({ email: 'newbie@example.com' });
  assert.equal(email.ok, true);
  assert.equal(email.data.user.completeness.completed, 3);
  const done = await api.completeOnboarding();
  assert.equal(done.ok, true);
  assert.equal(done.data.user.profileCompleted, true);
});

// 模拟「60s 节流窗口已过」：清掉该场景的验证码状态，使重新获取生效
const resetThrottle = (scene, phone) => localStore.remove('sxg:code:' + scene + ':' + phone);

await itAsync('R9 找回密码三步：验证码 → 新密码 → 返回该账号的密码提醒', async () => {
  const sent = await api.sendSmsCode({ phone: '13800138000', scene: 'forgot' });
  assert.equal(sent.ok, true);
  const same = await api.resetPassword({ phone: '13800138000', code: sent.data.devCode, newPassword: 'Sxg12345' });
  assert.equal(same.ok, false);
  assert.equal(same.error.code, 'PASSWORD_SAME_AS_OLD');
  resetThrottle('forgot', '13800138000');
  const sentAgain = await api.sendSmsCode({ phone: '13800138000', scene: 'forgot' });
  assert.equal(sentAgain.ok, true);
  const weak = await api.resetPassword({ phone: '13800138000', code: sentAgain.data.devCode, newPassword: 'abcd1234' });
  assert.equal(weak.ok, false);
  assert.equal(weak.error.code, 'PASSWORD_CHARSET');
  resetThrottle('forgot', '13800138000');
  const sentThird = await api.sendSmsCode({ phone: '13800138000', scene: 'forgot' });
  assert.equal(sentThird.ok, true);
  const reset = await api.resetPassword({ phone: '13800138000', code: sentThird.data.devCode, newPassword: 'Newpass123' });
  assert.equal(reset.ok, true);
  assert.equal(reset.data.passwordHint.type, 'text');
  assert.equal(reset.data.passwordHint.text, '我常用的是生日加名字首字母');
  const login = await api.loginByPassword({ phone: '13800138000', password: 'Newpass123' });
  assert.equal(login.ok, true);
  const oldPassword = await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345' });
  assert.equal(oldPassword.ok, false);
  assert.equal(oldPassword.error.code, 'PASSWORD_WRONG');
});

await itAsync('R8 密码连续错误 5 次 → 锁定 15 分钟，验证码通道不受影响', async () => {
  let last = null;
  for (let i = 0; i < 5; i += 1) last = await api.loginByPassword({ phone: '13800138000', password: 'Wrong1234' });
  assert.equal(last.ok, false);
  assert.equal(last.error.code, 'ACCOUNT_LOCKED');
  assert.equal(last.error.message, '密码错误次数过多，请 15 分钟后再试，或改用验证码登录');
  const locked = await api.loginByPassword({ phone: '13800138000', password: 'Newpass123' });
  assert.equal(locked.error.code, 'ACCOUNT_LOCKED', '锁定状态刷新后仍然生效');
  const sent = await api.sendSmsCode({ phone: '13800138000', scene: 'login' });
  assert.equal(sent.ok, true);
  const byCode = await api.loginByCode({ phone: '13800138000', code: sent.data.devCode });
  assert.equal(byCode.ok, true, '锁定期间必须仍可用验证码登录');
  const afterUnlock = await api.loginByPassword({ phone: '13800138000', password: 'Newpass123' });
  assert.equal(afterUnlock.ok, true, '验证码登录成功后应重置密码错误计数');
});

await itAsync('R11 购物车整数分合计 + 提交订单（paid）并清空已结算行', async () => {
  await api.clearCart();
  await api.addToCart({ productId: 'p-1001', specId: 's-2jin', qty: 3 });
  await api.addToCart({ productId: 'p-1003', specId: 's-500g', qty: 7 });
  const cart = await api.addToCart({ productId: 'p-1012', specId: 's-150', qty: 3 });
  assert.equal(cart.ok, true);
  assert.equal(cart.data.totals.goodsCents, 44700);
  assert.equal(formatCents(cart.data.totals.payableCents), '¥447.00');
  assert.equal(cart.data.totals.shippingCents, 0);
  assert.equal(cart.data.lines.length, 3);

  const badReceiver = await api.createOrder({ receiver: { name: '林', phone: '13800138000', address: '上海市浦东新区张江路 88 号' } });
  assert.equal(badReceiver.ok, false);
  assert.equal(badReceiver.error.field, 'receiverName');

  const ordered = await api.createOrder({ receiver: { name: '林小满', phone: '13800138000', address: '上海市浦东新区张江路 88 号 3 号楼 502' } });
  assert.equal(ordered.ok, true);
  assert.equal(ordered.data.order.status, 'paid');
  assert.equal(ordered.data.order.statusLabel, '待发货');
  assert.equal(ordered.data.order.totalCents, 44700);
  assert.equal(ordered.data.order.itemsCount, 13);
  assert.match(ordered.data.order.id, /^SO\d{12}$/);
  assert.equal(ordered.data.lines.length, 0, '已结算行应从购物车移除');

  const orders = await api.getOrders({ status: 'paid' });
  assert.equal(orders.data.orders.length, 1);
  assert.equal(orders.data.stats.all, 3);

  const again = await api.buyAgain('SO202405190002');
  assert.equal(again.ok, true);
  assert.equal(again.data.added, 2);
});

/* ---------------------- CR-01：检索（R15）与榜单（R16/R17） ---------------------- */

group('CR-01 R15 文本模糊检索（归一化 / 分词 / 打分 / 排序 / 高亮）');

it('归一化：全角转半角、大小写、去标点、压缩空白', () => {
  assert.equal(normalizeQuery('  ＷＩＲＥＬＥＳＳ   耳机！！ '), 'wireless 耳机');
  assert.equal(normalizeQuery('无线耳机，蓝牙'), '无线耳机 蓝牙');
  assert.equal(normalizeQuery('   '), '');
});

it('分词：中文 2-gram 滑窗 + 英文数字切分', () => {
  const tokens = tokenize('无线耳机');
  assert.ok(tokens.includes('无线'));
  assert.ok(tokens.includes('线耳'));
  assert.ok(tokens.includes('耳机'));
  assert.ok(tokens.includes('无线耳机'));
  const mixed = tokenize('蓝牙earbuds 2024');
  assert.ok(mixed.includes('蓝牙'));
  assert.ok(mixed.includes('earbuds'));
  assert.ok(mixed.includes('2024'));
});

it('打分表：完全相等 100 / name 包含 90 / keywords 精确 80 / 品牌分类 60 / 描述 30', () => {
  const product = { title: '无线蓝牙耳机 主动降噪', brand: '声动', categoryId: 'cat-digital', tags: ['周末达'], keywords: ['耳机', '无线耳机'], subtitle: '通勤降噪，续航 32 小时', desc: ['双馈主动降噪'] };
  const categoryNames = { 'cat-digital': '数码家电' };
  assert.equal(scoreProduct(product, tokenize('无线蓝牙耳机 主动降噪'), { query: '无线蓝牙耳机 主动降噪', categoryNames }).score, 100);
  assert.equal(scoreProduct(product, tokenize('蓝牙耳机'), { query: '蓝牙耳机', categoryNames }).score, 90);
  // RUL-09：keywords/tags 与查询串「完全相等」记 100；「包含」才记 80（B 原断言写反，已按裁决修正）
  assert.equal(scoreProduct(product, tokenize('无线耳机'), { query: '无线耳机', categoryNames }).score, 100, 'keywords 完全相等 → 100');
  const partialKeyword = { title: '主动降噪耳罩 X1', keywords: ['无线耳机'], tags: [] };
  assert.equal(scoreProduct(partialKeyword, tokenize('耳机'), { query: '耳机' }).score, 80, 'keywords 包含查询串 → 80');
  assert.equal(scoreProduct(product, tokenize('声动'), { query: '声动', categoryNames }).score, 60);
  assert.equal(scoreProduct(product, tokenize('数码'), { query: '数码', categoryNames }).score, 60);
  assert.equal(scoreProduct(product, tokenize('通勤'), { query: '通勤', categoryNames }).score, 30);
});

it('编辑距离与相似度：错别字「耳击」仍可召回（50–70 兜底）', () => {
  assert.equal(editDistance('耳机', '耳击'), 1);
  assert.equal(similarity('耳机', '耳击'), 0.5);
  const product = { title: '无线蓝牙耳机 主动降噪', keywords: ['耳机'], tags: [] };
  const fuzzy = scoreProduct(product, tokenize('耳击'), { query: '耳击' });
  assert.ok(fuzzy.score >= 50 && fuzzy.score <= 70, '模糊匹配分值应落在 50–70，实际 ' + fuzzy.score);
});

it('排序：匹配分降序 → 销量降序 → 价格升序（稳定）', () => {
  const products = [
    { id: 'a', title: '耳机 A', keywords: ['耳机'], sales: 10, priceCents: 9900 },
    { id: 'b', title: '耳机 B', keywords: ['耳机'], sales: 90, priceCents: 19900 },
    { id: 'c', title: '耳机 C', keywords: ['耳机'], sales: 90, priceCents: 8900 },
  ];
  const result = searchProducts(products, '耳机');
  assert.equal(result.total, 3);
  assert.deepEqual(result.items.map((item) => item.product.id), ['c', 'b', 'a'], '同分时按销量降序、价格升序');
  const byPrice = searchProducts(products, '耳机', { sort: 'price-asc' });
  assert.deepEqual(byPrice.items.map((item) => item.product.priceCents), [8900, 9900, 19900]);
  assert.ok(typeof result.tookMs === 'number');
});

it('高亮区间：命中词返回 [start,end)，相邻区间自动合并', () => {
  // 「蓝牙」与「耳机」相邻 → 合并为一个区间，渲染时用单个 <mark> 包裹
  const merged = highlightRanges('无线蓝牙耳机 主动降噪', ['耳机', '蓝牙']);
  assert.equal(merged.length, 1);
  assert.equal('无线蓝牙耳机 主动降噪'.slice(merged[0][0], merged[0][1]), '蓝牙耳机');
  // 01b §5.8 合并规则为 start <= end + 1（间隔 1 个字符仍合并）；间隔 ≥ 2 字符才是两个独立区间
  const adjacent = highlightRanges('无线耳机 蓝牙版', ['耳机', '蓝牙']);
  assert.equal(adjacent.length, 1, '间隔 1 个字符按 01b §5.8 合并');
  const separate = highlightRanges('无线耳机 旗舰 蓝牙版', ['耳机', '蓝牙']);
  assert.equal(separate.length, 2);
  assert.equal('无线耳机 旗舰 蓝牙版'.slice(separate[0][0], separate[0][1]), '耳机');
  assert.equal('无线耳机 旗舰 蓝牙版'.slice(separate[1][0], separate[1][1]), '蓝牙');
  // 01b §9.2 口径：返回值同时提供 .ranges / .text
  assert.deepEqual(highlightRanges('无线蓝牙耳机 半入耳式', '耳机').ranges, [[4, 6]]);
  assert.equal(highlightRanges('无线蓝牙耳机 半入耳式', '耳机').text, '无线蓝牙耳机 半入耳式');
  assert.deepEqual(highlightRanges('无线耳机', []), []);
});

group('CR-01 R16/R17 榜单聚合（窗口 / 名次 / 事件驱动）');

it('窗口区间：日榜 = 最近 24h，周榜 = 最近 7 天', () => {
  const now = 1_700_000_000_000;
  assert.equal(windowRange('day', now).from, now - 24 * 3600 * 1000);
  assert.equal(windowRange('week', now).from, now - 7 * 24 * 3600 * 1000);
  assert.equal(windowRange('week', now).label, '周榜');
  assert.equal(windowRange('unknown', now).key, 'day', '非法窗口回退日榜');
});

it('榜单由事件聚合派生：名次、指标、并列规则正确', () => {
  const now = 1_700_000_000_000;
  const products = [
    { id: 'p-a', title: '商品 A', sales: 10, priceCents: 1000 },
    { id: 'p-b', title: '商品 B', sales: 99, priceCents: 2000 },
    { id: 'p-c', title: '商品 C', sales: 5, priceCents: 500 },
  ];
  const events = [
    { id: '1', productId: 'p-a', qty: 2, at: now - 1000 },
    { id: '2', productId: 'p-a', qty: 3, at: now - 2000 },
    { id: '3', productId: 'p-b', qty: 4, at: now - 3000 },
    { id: '4', productId: 'p-c', qty: 1, at: now - 6 * 24 * 3600 * 1000 },
  ];
  const day = rankByDeal(events, products, 'day', 10, { now });
  assert.deepEqual(day.map((row) => row.productId), ['p-a', 'p-b'], '日榜只统计最近 24h：p-c 不计入');
  assert.equal(day[0].metric, 5, 'p-a 在 24h 内共 2 + 3 = 5 件');
  assert.equal(day[0].rank, 1);
  assert.equal(day[0].metricLabel, '5 件');
  const week = rankByDeal(events, products, 'week', 10, { now });
  assert.equal(week.length, 3, '周榜含 6 天前的 p-c');
  assert.equal(week[0].productId, 'p-a', '周榜按 7 天累计：p-a 共 5 件');
  assert.equal(week[2].productId, 'p-c');

  const searchRows = rankBySearch(
    [
      { id: 's1', keyword: '耳机', productId: 'p-a', at: now - 100 },
      { id: 's2', keyword: '耳机', productId: 'p-a', at: now - 200 },
      { id: 's3', keyword: '商品 B', productId: null, at: now - 300 },
    ],
    products,
    'day',
    10,
    { now },
  );
  assert.equal(searchRows[0].productId, 'p-a');
  assert.equal(searchRows[0].metric, 2);
  assert.equal(searchRows[0].metricLabel, '2 次');
});

it('热门搜索词按次数降序，可取 Top-N', () => {
  const now = 1_700_000_000_000;
  const events = [
    { keyword: '耳机', at: now - 1000 },
    { keyword: '耳机', at: now - 2000 },
    { keyword: '保温杯', at: now - 3000 },
    { keyword: '过期词', at: now - 30 * 24 * 3600 * 1000 },
  ];
  const hot = topKeywords(events, 'week', 8, { now });
  assert.deepEqual(hot.map((item) => item.keyword), ['耳机', '保温杯']);
  assert.equal(hot[0].count, 2);
});

await itAsync('CR01-2 搜「耳机」→ 召回耳机类商品且榜首为无线蓝牙耳机', async () => {
  const result = await api.searchProducts('耳机');
  assert.equal(result.ok, true);
  assert.ok(result.data.total >= 1, '「耳机」必须召回商品');
  assert.equal(result.data.items[0].product.id, 'p-1013', '01b §5.9 示例 1：榜首为无线蓝牙耳机');
  assert.deepEqual(result.data.items.slice(0, 2).map((item) => item.product.id), ['p-1013', 'p-1014'], '前两条为耳机类商品，按销量降序');
  assert.equal(result.data.items[0].score, 100, '01b §5.9 示例 1：score = 100');
  const sorted = result.data.items.map((item) => item.score);
  assert.deepEqual(sorted, sorted.slice().sort((a, b) => b - a), '结果按匹配度降序');
  assert.ok(result.data.items[0].highlights.length > 0, '命中词应返回高亮区间');
});

await itAsync('CR01-3 错别字「耳击」仍能召回耳机类商品（相似度兜底）', async () => {
  const result = await api.searchProducts('耳击');
  assert.equal(result.ok, true);
  assert.ok(result.data.total >= 1, '错别字必须能召回');
  assert.ok(result.data.items.some((item) => item.product.id === 'p-1013'), '错别字必须能召回 p-1013');
  assert.equal(result.data.items[0].score, 50, '01b §5.9 示例 2：模糊兜底 50 分');
});

await itAsync('CR01-4 乱码「zzzzqqqq」→ 空结果但有相近商品兜底，不得空白', async () => {
  const result = await api.searchProducts('zzzzqqqq');
  assert.equal(result.ok, true);
  assert.equal(result.data.total, 0);
  assert.equal(result.data.isEmpty, true);
  assert.ok(result.data.fallback.length > 0, '空结果必须给出相近商品兜底');
  const suggestions = await api.getSearchSuggestions();
  assert.ok(suggestions.data.hot.length > 0, '空结果必须给出热门词兜底');
});

await itAsync('CR01-5 日榜与周榜内容不同且均非空（搜索榜 + 成交榜）', async () => {
  const daySearch = await api.getRanking('search', 'day', 10);
  const weekSearch = await api.getRanking('search', 'week', 10);
  assert.ok(daySearch.data.rows.length > 0 && weekSearch.data.rows.length > 0);
  assert.notEqual(daySearch.data.rows[0].productId, weekSearch.data.rows[0].productId, '日榜榜首与周榜榜首必须不同');
  assert.equal(daySearch.data.rows[0].rank, 1);
  assert.deepEqual(daySearch.data.rows.map((row) => row.rank), daySearch.data.rows.map((_, index) => index + 1), '名次连续');
  const dayDeal = await api.getRanking('deal', 'day', 10);
  const weekDeal = await api.getRanking('deal', 'week', 10);
  assert.ok(dayDeal.data.rows.length > 0 && weekDeal.data.rows.length > 0);
  assert.notEqual(dayDeal.data.rows[0].productId, weekDeal.data.rows[0].productId);
  assert.ok(daySearch.data.rows.length <= 10 && weekSearch.data.rows.length <= 10, 'Top10 上限');
});

await itAsync('CR01-7 榜单由事件聚合：写入搜索事件后计数递增（非硬编码）', async () => {
  const before = await api.getRanking('search', 'day', 10);
  const beforeRow = before.data.rows.find((row) => row.productId === 'p-1016');
  const beforeMetric = beforeRow ? beforeRow.metric : 0;
  // 事件必须落在「最近 24h」窗口内：(now − 24h, now]
  const t0 = Date.now() - 10 * 60 * 1000;
  for (let i = 0; i < 3; i += 1) {
    await api.recordSearchEvent({ keyword: '跑步鞋', productId: 'p-1016', resultCount: 1, at: t0 + i * 5000 });
  }
  const after = await api.getRanking('search', 'day', 10);
  const afterRow = after.data.rows.find((row) => row.productId === 'p-1016');
  assert.equal(afterRow.metric, beforeMetric + 3, '搜索事件必须实时反映到榜单');
  // RUL-14：同一归一化关键词 3 秒内只记一次
  await api.recordSearchEvent({ keyword: '跑步鞋', productId: 'p-1016', resultCount: 1, at: t0 + 3500 });
  const deduped = await api.getRanking('search', 'day', 10);
  assert.equal(
    deduped.data.rows.find((row) => row.productId === 'p-1016').metric,
    beforeMetric + 3,
    '3 秒内重复搜索不得重复计数',
  );
  // 搜索历史：本机维度、按归一化词去重并置顶（01b §4.4）
  api.pushSearchHistory('跑步鞋');
  api.pushSearchHistory('耳机');
  api.pushSearchHistory('跑步鞋');
  const history = api.getSearchHistory();
  assert.deepEqual(history.map((item) => item.k), ['跑步鞋', '耳机'], '重复搜索只保留一条并置顶');
  for (let i = 0; i < 12; i += 1) api.pushSearchHistory('关键词' + i);
  assert.equal(api.getSearchHistory().length, 10, '搜索历史最多 10 条');
  assert.deepEqual(api.clearSearchHistory(), []);
  assert.deepEqual(api.getSearchHistory(), []);
});

await itAsync('成交事件：提交订单自动写入 dealEvents 并影响成交榜', async () => {
  const before = await api.getRanking('deal', 'day', 50);
  const beforeRow = before.data.rows.find((row) => row.productId === 'p-1002');
  const beforeMetric = beforeRow ? beforeRow.metric : 0;
  await api.addToCart({ productId: 'p-1002', specId: 's-4box', qty: 2 });
  const ordered = await api.createOrder({ receiver: { name: '林小满', phone: '13800138000', address: '上海市浦东新区张江路 88 号 3 号楼 502' } });
  assert.equal(ordered.ok, true);
  const after = await api.getRanking('deal', 'day', 50);
  const afterRow = after.data.rows.find((row) => row.productId === 'p-1002');
  assert.ok(afterRow, '下单后该商品必须出现在成交榜数据中');
  assert.equal(afterRow.metric, beforeMetric + 2, '下单必须写入成交事件');
});

/* ==================== CR-01 种子数据 ↔ 01b §8.4 断言 ==================== */

group('CR-01 种子数据（01b §8.2 / §8.3 / §8.4）');

// 固定 seedBase，保证榜单断言可精确复现（滚动窗口是 now 的纯函数）
const seedBase = Math.floor(1_700_000_000_000 / 60000) * 60000;
const seedPack = mockApiModule.__seed;
const seedProducts = seedPack.SEARCHABLE_PRODUCTS;
const seedBuilt = seedPack.buildSeedEvents(seedBase, seedProducts, {});

it('8.2 商品扩容：32 条商品 / 9 个分类，且检索字段完整', () => {
  assert.equal(seedProducts.length, 32, 'RUL-11：12 条既有 + 6 条 CR-01 + 8 条 task-81 工业品案例 + 6 条 2026-12-24 新增两类');
  assert.equal(seedPack.SEED_CATEGORIES.length, 9, '旧 7 类保留 + 家用电器（order 8）+ 工业设备（order 9）');
  const ids = seedProducts.map((product) => product.id);
  for (const id of ['p-1013', 'p-1014', 'p-1015', 'p-1016', 'p-1017', 'p-1018']) {
    assert.ok(ids.includes(id), '01b §8.2 新增商品 ' + id + ' 必须存在');
  }
  for (const id of ['p-3001', 'p-3002', 'p-3003', 'p-3004', 'p-3005', 'p-3006', 'p-3007', 'p-3008']) {
    assert.ok(ids.includes(id), 'task-81 工业品案例 ' + id + ' 必须存在');
  }
  for (const id of ['p-4001', 'p-4002', 'p-4003', 'p-4101', 'p-4102', 'p-4103']) {
    assert.ok(ids.includes(id), '2026-12-24 新增两类种子 ' + id + ' 必须存在');
  }
  const newCats = seedPack.SEED_CATEGORIES.filter((category) => ['cat-appliance', 'cat-industrial-equipment'].includes(category.id));
  assert.deepEqual(newCats.map((category) => [category.id, category.name, category.order]), [
    ['cat-appliance', '家用电器', 8],
    ['cat-industrial-equipment', '工业设备', 9],
  ]);
  for (const product of seedProducts) {
    assert.ok(Array.isArray(product.keywords) && product.keywords.length >= 2 && product.keywords.length <= 8, product.id + ' keywords 数量 2–8');
    assert.equal(typeof product.brand, 'string', product.id + ' 必须有 brand 字段');
    assert.ok(product.specs[0].priceDeltaCents === 0, product.id + ' 首项规格加价必须为 0');
  }
});

it('8.3 事件种子：分布条数与时间范围确定', () => {
  assert.equal(seedBuilt.searchEvents.length, 181, '搜索事件合计 181 条（01b §8.3）');
  const all = seedBuilt.searchEvents.concat(seedBuilt.dealEvents);
  assert.ok(all.every((event) => event.seed === true), '种子事件必须带 seed 标记');
  assert.ok(all.every((event) => event.at <= seedBase && event.at >= seedBase - 336 * 3600 * 1000), '种子事件必须落在近 14 天内');
  assert.ok(seedBuilt.dealEvents.every((event) => event.unitPriceCents === seedProducts.find((p) => p.id === event.productId).priceCents), '成交单价必须是商品价格快照');
});

it('8.4-1/2/3 搜索榜：日榜与周榜非空且榜首不同（p-1015 / p-1013）', () => {
  const day = rankBySearch(seedBuilt.searchEvents, 'day', seedBase, seedProducts, 10);
  const week = rankBySearch(seedBuilt.searchEvents, 'week', seedBase, seedProducts, 10);
  assert.ok(day.length > 0 && week.length > 0);
  assert.equal(day[0].productId, 'p-1015');
  assert.equal(day[0].metric, 12);
  assert.equal(week[0].productId, 'p-1013');
  assert.equal(week[0].metric, 20);
  assert.notEqual(day[0].productId, week[0].productId);
});

it('8.4-4/5 成交榜：日榜 p-1010 = 18 件、周榜 p-1004 = 26 件', () => {
  const day = rankByDeal(seedBuilt.dealEvents, 'day', seedBase, seedProducts, 10);
  const week = rankByDeal(seedBuilt.dealEvents, 'week', seedBase, seedProducts, 10);
  assert.equal(day[0].productId, 'p-1010');
  assert.equal(day[0].metric, 18);
  assert.equal(week[0].productId, 'p-1004');
  assert.equal(week[0].metric, 26);
});

it('8.4-7 名次为 1..n 连续整数，长度取 min(10, 有事件的商品数)', () => {
  const day = rankBySearch(seedBuilt.searchEvents, 'day', seedBase, seedProducts, 10);
  assert.deepEqual(day.map((row) => row.rank), day.map((_, index) => index + 1));
  assert.ok(day.length <= 10);
  const dealWeek = rankByDeal(seedBuilt.dealEvents, 'week', seedBase, seedProducts, 10);
  assert.deepEqual(dealWeek.map((row) => row.rank), dealWeek.map((_, index) => index + 1));
});

it('8.4-8 确定性：同一输入连续两次检索 / 聚合结果深度相等', () => {
  const first = searchCatalog(seedProducts, '耳机', { categoryNames: { 'cat-digital': '数码家电' } });
  const second = searchCatalog(seedProducts, '耳机', { categoryNames: { 'cat-digital': '数码家电' } });
  assert.deepEqual(first.list.map((item) => [item.product.id, item.score]), second.list.map((item) => [item.product.id, item.score]));
  assert.deepEqual(
    rankBySearch(seedBuilt.searchEvents, 'week', seedBase, seedProducts, 10),
    rankBySearch(seedBuilt.searchEvents, 'week', seedBase, seedProducts, 10),
  );
});

it('7.5 空榜兜底：全量销量榜且 isFallback = true', () => {
  const rows = fallbackRankList(seedProducts, 10);
  assert.equal(rows.length, 10);
  assert.ok(rows.every((row) => row.isFallback === true));
  assert.deepEqual(rows.map((row) => row.metric), rows.map((row) => row.metric).slice().sort((a, b) => b - a), '按销量降序');
});

/* ==================== CR-01 §11 检索检查项（Node 可断言部分） ==================== */

group('CR-01 §11 检索检查项');

it('§11-7 打分档位：耳机 100 / 耳击 50 / 无线耳机 base 58', () => {
  const ctxOf = (query) => ({ normalized: query, tokens: tokenize(query), categoryNames: { 'cat-digital': '数码家电' } });
  const p1013 = seedProducts.find((p) => p.id === 'p-1013');
  assert.equal(scoreProduct(p1013, ctxOf('耳机')).score, 100);
  assert.equal(scoreProduct(p1013, ctxOf('耳击')).score, 50);
  const onlyKeyword = { id: 'x', title: '无线蓝牙耳机 X', keywords: ['蓝牙耳机'], tags: [] };
  assert.equal(scoreProduct(onlyKeyword, ctxOf('无线耳机')).base, 58, '分词档 r = 2 / 4 → 58');
});

it('§11-8 相似度函数边界', () => {
  assert.equal(levenshtein('耳击', '耳机'), 1);
  assert.equal(similarity('耳击', '耳机'), 0.5);
  assert.equal(windowSimilarity('耳击', '无线蓝牙耳机 半入耳式'), 0.5);
  assert.equal(diceCoefficient('abc', 'abc'), 1);
  assert.equal(similarity('', ''), 0);
  assert.equal(simThreshold('耳机'), 0.5);
  assert.equal(simThreshold('无线耳机'), 0.6);
});

it('§11-9 归一化与高亮索引（下标可直接切原文）', () => {
  assert.equal(normalizeText(' 无线 耳机！ '), '无线 耳机');
  assert.equal(normalizeText('IPHONE13'), 'iphone13');
  assert.equal(normalizeChars('ＡB！c').length, 4);
  const ranges = highlightRanges('无线蓝牙耳机 半入耳式', '耳机');
  assert.equal('无线蓝牙耳机 半入耳式'.slice(ranges[0][0], ranges[0][1]), '耳机');
});

it('§4.3 联想建议：最多 6 条、startsWith 优先、按归一化词去重', () => {
  const rows = buildSuggestions(seedProducts, '耳', { categoryNames: { 'cat-digital': '数码家电' } });
  assert.ok(rows.length > 0 && rows.length <= 6);
  assert.ok(rows.every((row) => row.word.includes('耳')));
  const keys = rows.map((row) => normalizeText(row.word));
  assert.equal(new Set(keys).size, keys.length, '不得出现重复词');
  assert.equal(buildSuggestions(seedProducts, '', {}).length, 0, '空输入不返回建议');
});

/* ==================== CR-01 mock-api 行为（分页 / 排序 / 事件落库） ==================== */

group('CR-01 mock-api：分页、排序与事件落库（RUL-14）');

await itAsync('空关键词 → SEARCH_QUERY_REQUIRED，且不写入检索事件', async () => {
  const before = await api.getSearchEvents({ window: 'all' });
  const result = await api.searchProducts('   ');
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'SEARCH_QUERY_REQUIRED');
  const after = await api.getSearchEvents({ window: 'all' });
  assert.equal(after.data.length, before.data.length, '校验不通过不得落库');
});

await itAsync('超长关键词 → SEARCH_QUERY_TOO_LONG', async () => {
  const result = await api.searchProducts('a'.repeat(21));
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'SEARCH_QUERY_TOO_LONG');
});

await itAsync('分页：每页 12 条、hasMore 与 remaining 正确、翻页不重复计数', async () => {
  await api.searchProducts('p', { sort: 'relevance', page: 1 });
  const page1 = await api.searchProducts('p', { sort: 'relevance', page: 1 });
  assert.equal(page1.ok, true);
  assert.equal(page1.data.pageSize, 12, '每页 12 条（01b §5.7）');
  assert.equal(page1.data.page, 1);
  const events1 = (await api.getSearchEvents({ window: 'all' })).data.length;
  const page2 = await api.searchProducts('p', { sort: 'relevance', page: 2 });
  assert.equal(page2.data.page, 2);
  const events2 = (await api.getSearchEvents({ window: 'all' })).data.length;
  assert.equal(events2, events1, 'page > 1 不得落检索事件');
});

await itAsync('切换排序不改变命中集合、不重复落库', async () => {
  const relevance = await api.searchProducts('耳机', { sort: 'relevance', page: 1 });
  const before = (await api.getSearchEvents({ window: 'all' })).data.length;
  const byPrice = await api.searchProducts('耳机', { sort: 'price-asc', page: 1 });
  assert.equal(byPrice.data.total, relevance.data.total, '同一命中集合');
  assert.deepEqual(
    byPrice.data.list.map((item) => item.product.priceCents),
    byPrice.data.list.map((item) => item.product.priceCents).slice().sort((a, b) => a - b),
    '价格升序',
  );
  assert.equal((await api.getSearchEvents({ window: 'all' })).data.length, before, 'price-asc 不落库');
});

await itAsync('非法 sort 回退 relevance；loading 状态字段齐全（01b §6.1）', async () => {
  const result = await api.searchProducts('耳机', { sort: '不存在的排序' });
  assert.equal(result.ok, true);
  assert.equal(result.data.sort, 'relevance');
  assert.equal(typeof result.data.elapsedMs, 'number');
  assert.equal(typeof result.data.hasMore, 'boolean');
  assert.equal(typeof result.data.truncated, 'boolean');
});

await itAsync('无结果兜底：relaxed / fallback 绝不空白（CR01-4）', async () => {
  const result = await api.searchProducts('zzzzqqqq');
  assert.equal(result.data.total, 0);
  assert.ok(result.data.fallback.length > 0, '必须给出相近商品或本周热销兜底');
  assert.ok(['related', 'hot', 'none'].includes(result.data.fallbackKind));
});

/* ==================== 账号链路补充断言 ==================== */

group('账号链路补充（R2 / R3 / R7 / R9 / R10）');

await itAsync('未完善资料的用户 completeOnboarding 被拒（RUL-06 前置条件）', async () => {
  const sent = await api.sendSmsCode({ phone: '13612345678', scene: 'register' });
  assert.equal(sent.ok, true);
  const registered = await api.register({ phone: '13612345678', code: sent.data.devCode, agreeTerms: true });
  assert.equal(registered.ok, true);
  const tooEarly = await api.completeOnboarding();
  assert.equal(tooEarly.ok, false, '未设置昵称与密码不得完成引导');
  const nickname = await api.updateProfile({ nickname: '临时用户8888' });
  assert.equal(nickname.ok, true);
  const password = await api.updateProfile({ password: 'Zxcv1234', confirmPassword: 'Zxcv1234' });
  assert.equal(password.ok, true);
  const done = await api.completeOnboarding();
  assert.equal(done.ok, true);
  assert.equal(done.data.user.profileCompleted, true);
  const again = await api.completeOnboarding();
  assert.equal(again.ok, true, '重复调用保持幂等');
});

await itAsync('密码提醒二选一：自定义提醒语 / 密保问题 + 答案（R7）', async () => {
  const text = await api.setPasswordReminder({ type: 'text', hintText: '我常用的是生日加名字首字母' });
  assert.equal(text.ok, true);
  assert.equal(text.data.user.passwordHint.type, 'text');
  const badText = await api.setPasswordReminder({ type: 'text', hintText: '太短' });
  assert.equal(badText.ok, false);
  assert.equal(badText.error.code, 'HINT_LENGTH');
  const question = await api.setPasswordReminder({ type: 'question', question: SECURITY_QUESTIONS[0], answer: '实验一小' });
  assert.equal(question.ok, true);
  assert.equal(question.data.user.passwordHint.type, 'question');
  assert.equal(question.data.user.passwordHint.hasAnswer, true, '公开视图只暴露 hasAnswer，不下发答案');
  assert.ok(!JSON.stringify(question.data.user).includes('实验一小'), '密保答案不得出现在公开视图');
});

await itAsync('改密码必须校验旧密码（R10）', async () => {
  const wrong = await api.changePassword({ oldPassword: 'Wrong1234', newPassword: 'Qwer1234', confirmPassword: 'Qwer1234' });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.error.code, 'OLD_PASSWORD_WRONG');
  const right = await api.changePassword({ oldPassword: 'Zxcv1234', newPassword: 'Qwer1234', confirmPassword: 'Qwer1234' });
  assert.equal(right.ok, true);
  const login = await api.loginByPassword({ phone: '13612345678', password: 'Qwer1234' });
  assert.equal(login.ok, true, '新密码可登录');
});

await itAsync('换绑邮箱需要短信验证码（scene=bind），且邮箱唯一（R6）', async () => {
  const missing = await api.bindEmail({ email: 'bind@example.com', code: '000000' });
  assert.equal(missing.ok, false);
  assert.equal(missing.error.field, 'smsCode');
  const sent = await api.sendSmsCode({ phone: '13612345678', scene: 'bind' });
  assert.equal(sent.ok, true);
  const bound = await api.bindEmail({ email: 'bind@example.com', code: sent.data.devCode });
  assert.equal(bound.ok, true);
  assert.equal(maskEmail(bound.data.user.email), 'b***@example.com');
});

await itAsync('pendingRedirect：写入 / 读取 / 清理（登录后回跳 + 引导完成后回跳）', async () => {
  api.clearPendingRedirect();
  assert.equal(api.getPendingRedirect(), '');
  api.setPendingRedirect('/cart');
  assert.equal(api.getPendingRedirect(), '/cart');
  api.clearPendingRedirect();
  assert.equal(api.getPendingRedirect(), '');
  assert.equal(sanitizeRedirect('/cart', '#/'), '#/cart');
});

await itAsync('注销账号：清空会话与购物车 / 订单数据（R10）', async () => {
  await api.addToCart({ productId: 'p-1010', specId: 's-24', qty: 1 });
  const before = await api.getCart();
  assert.equal(before.data.lines.length, 1);
  const wordWrong = await api.deleteAccount({ confirmWord: '删除', acknowledged: true });
  assert.equal(wordWrong.ok, false);
  assert.equal(wordWrong.error.code, 'CONFIRM_WORD_MISMATCH');
  const done = await api.deleteAccount({ confirmWord: '注销', acknowledged: true });
  assert.equal(done.ok, true);
  const cart = localStore.get('sxg:cart:u-13612345678', []);
  assert.deepEqual(cart, [], '购物车数据一并清除');
  assert.equal(localStore.get('sxg:orders:u-13612345678', null), null, '订单数据一并清除');
  const session = await api.getSession();
  assert.equal(session.data.session, null);
});

await itAsync('清空演示数据：三个 CR-01 新键一并清空', async () => {
  api.pushSearchHistory('耳机');
  assert.ok(api.getSearchHistory().length > 0);
  api.clearDemoData();
  assert.deepEqual(localStore.get('sxg:search-history', []), []);
  assert.deepEqual(localStore.get('sxg:events:search', []), []);
  assert.deepEqual(localStore.get('sxg:events:deal', []), []);
  // 清空后必须能重新种子化（否则用户「清空演示数据」后会看到空应用）
  const reseeded = api.bootstrap();
  assert.equal(reseeded.seeded, true);
  assert.equal(reseeded.catalog, 32);
  assert.ok(reseeded.events.searchEvents > 0 && reseeded.events.dealEvents > 0);
});

/* ==================== CR-02：常量、派生规则与纯函数（E §4 / §5 / §7） ==================== */

group('CR-02 常量与派生规则（SORT / 订单 / 店铺 / 服务 / 价格档）');

it('CR-02-1 SCHEMA_VERSION 由 2 升到 3（docs/08 §5.1 第 3 条）', () => {
  assert.equal(SCHEMA_VERSION, 3, '不升版本号，老用户的 sxg:products 会缺新派生字段');
});

it('CR-02-2 SORT_OPTIONS 合并价格单按钮为 4 项（综合/销量/价格/新品），旧内部键 price-asc / price-desc 保持兼容', () => {
  assert.deepEqual(SORT_OPTIONS.map((option) => option.key), ['default', 'sales', 'price', 'new']);
  assert.deepEqual(SORT_OPTIONS[0], { key: 'default', label: '综合' });
  assert.deepEqual(SORT_OPTIONS[1], { key: 'sales', label: '销量' });
  assert.deepEqual(SORT_OPTIONS[2], { key: 'price', label: '价格', priceToggle: true });
  assert.deepEqual(SORT_OPTIONS[3], { key: 'new', label: '新品' });
  assert.deepEqual(SORT_LABELS, { default: '综合', sales: '销量', price: '价格', new: '新品' });
  assert.equal(isSortKey('new'), true);
  assert.equal(isSortKey('price-asc'), true, '旧 URL / 内部键 price-asc 仍合法');
  assert.equal(isSortKey('price-desc'), true, '旧 URL / 内部键 price-desc 仍合法');
  assert.equal(isSortKey('price'), false, '展示项 key「price」只用于 UI 切换，不是内部排序值');
  assert.equal(isSortKey('不存在的排序'), false);
});

it('CR-02-3 ORDER_FILTERS 扩为 6 项：新增「已取消」并保留「配送中」（RUL-21）', () => {
  assert.deepEqual(ORDER_FILTERS.map((filter) => filter.key), ['all', 'pending', 'paid', 'shipped', 'done', 'canceled']);
  assert.deepEqual(ORDER_FILTERS.map((filter) => filter.label), ['全部', '待付款', '待发货', '配送中', '已完成', '已取消']);
  assert.ok(ORDER_FILTERS.some((filter) => filter.label === '配送中'), '既有断言依赖「配送中」，不得改为「待收货」');
  assert.ok(!ORDER_FILTERS.some((filter) => filter.label === '待收货'));
});

it('CR-02-4 店铺派生：9 分类 → 4 演示店铺，不新增实体（新增两类有归属）', () => {
  assert.equal(SHOPS.length, 4);
  assert.deepEqual(SHOPS.map((shop) => shop.id), ['shop-fresh', 'shop-market', 'shop-clean', 'shop-digital']);
  assert.deepEqual(SHOP_BY_CATEGORY, {
    'cat-fresh': 'shop-fresh',
    'cat-staple': 'shop-market',
    'cat-snack': 'shop-market',
    'cat-home': 'shop-clean',
  'cat-digital': 'shop-digital',
  'cat-sport': 'shop-digital',
  'cat-industrial': 'shop-market',
  'cat-appliance': 'shop-digital',
  'cat-industrial-equipment': 'shop-market',
  });
  assert.equal(Object.keys(SHOP_BY_CATEGORY).length, 9, '9 个分类必须全部有归属');
  assert.deepEqual(shopOfCategory('cat-fresh'), { id: 'shop-fresh', name: '周末鲜生', desc: '生鲜果蔬 · 冷链直发' });
  assert.equal(shopOfCategory('cat-digital').name, '数码运动旗舰店');
  assert.equal(shopOfCategory('cat-appliance').id, 'shop-digital', '家用电器归数码运动旗舰店（店铺实体不新增）');
  assert.equal(shopOfCategory('cat-industrial-equipment').id, 'shop-market', '工业设备沿用工业品所在店铺');
  assert.equal(shopOfCategory('cat-unknown').name, '囤货超市', '未知分类必须回落而不是 undefined');
});

it('CR-02-5 服务承诺 4 条（delivery / return / genuine / demo）+ 售后服务 4 条', () => {
  assert.deepEqual(PRODUCT_SERVICE_KEYS, ['delivery', 'return', 'genuine', 'demo']);
  assert.equal(PRODUCT_SERVICES.length, 4);
  assert.equal(PRODUCT_SERVICES[0].title, '周末达');
  assert.ok(PRODUCT_SERVICES[0].desc.includes('09:00–18:00'));
  assert.equal(PRODUCT_SERVICES[2].desc, '假一赔十');
  assert.equal(AFTER_SALE_ITEMS.length, 4);
  assert.ok(AFTER_SALE_ITEMS.every((item) => item.title && item.text));
});

it('CR-02-6 价格档位 4 档、单位分、区间左闭右开（A4 口径）', () => {
  assert.deepEqual(PRICE_RANGES.map((range) => range.key), ['0-5000', '5000-10000', '10000-20000', '20000-']);
  assert.deepEqual(PRICE_RANGES.map((range) => range.label), ['50 元以下', '50–100 元', '100–200 元', '200 元以上']);
  const tier = PRICE_RANGES.find((range) => range.key === '10000-20000');
  assert.deepEqual([tier.minCents, tier.maxCents], [10000, 20000]);
  assert.equal(PRICE_RANGES[3].maxCents, null, '最高档无上限');
});

it('CR-02-7 服务标签 3 项与命中口径（deal 9 件 / weekend 6 件 / inStock 32 件）', () => {
  assert.deepEqual(FILTER_TAGS.map((tag) => tag.key), ['deal', 'weekend', 'inStock']);
  const seedProducts = mockApiModule.__seed.SEARCHABLE_PRODUCTS;
  assert.equal(seedProducts.length, 32);
  assert.equal(seedProducts.filter((product) => matchFilterTag(product, 'deal')).length, 9);
  assert.equal(seedProducts.filter((product) => matchFilterTag(product, 'weekend')).length, 6);
  assert.equal(seedProducts.filter((product) => matchFilterTag(product, 'inStock')).length, 32);
});

it('CR-02-8 派生规则：ratingScore = round(好评率/2)/10、reviewCount = max(12, round(销量×0.42))', () => {
  assert.equal(ratingScoreOf({ rating: 97 }), 4.9);
  assert.equal(ratingScoreOf({ rating: 99 }), 5);
  assert.equal(ratingScoreOf({ rating: 92 }), 4.6);
  assert.equal(ratingScoreOf({}), 0);
  assert.equal(reviewCountOf({ sales: 3260 }), 1369);
  assert.equal(reviewCountOf({ sales: 10 }), 12, '下限 12 条');
  assert.equal(reviewCountOf({}), 12);
  const scores = mockApiModule.__seed.SEARCHABLE_PRODUCTS.map((product) => product.ratingScore);
  assert.ok(scores.every((score) => score >= 0 && score <= 5 && Math.round(score * 10) === score * 10), '评分必须是 0–5 的 1 位小数');
});

it('CR-02-9 上架时间：SEED_LISTED_BASE + index×36h，严格递增', () => {
  assert.equal(SEED_LISTED_BASE, 1714521600000);
  assert.equal(listedAtOf(0), SEED_LISTED_BASE);
  assert.equal(listedAtOf(1) - listedAtOf(0), 36 * 3600 * 1000);
  const list = mockApiModule.__seed.SEARCHABLE_PRODUCTS;
  assert.equal(list.length, 32);
  assert.deepEqual(list.map((product) => product.listedAt), list.map((_, index) => listedAtOf(index)));
  assert.equal(new Set(list.map((product) => product.listedAt)).size, 32, '上架时间必须唯一，保证「新品」排序稳定');
});

it('CR-02-10 SKU 分组：单组来自 specs；仅数码家电追加「颜色」第二组且不改价', () => {
  const fresh = mockApiModule.__seed.SEARCHABLE_PRODUCTS.find((product) => product.id === 'p-1001');
  const digital = mockApiModule.__seed.SEARCHABLE_PRODUCTS.find((product) => product.id === 'p-1013');
  assert.equal(skuGroupsOf(fresh).length, 1);
  assert.equal(skuGroupsOf(fresh)[0].id, 'g-1');
  assert.deepEqual(skuGroupsOf(fresh)[0].options.map((option) => option.id), ['s-2jin', 's-5jin']);
  const groups = skuGroupsOf(digital);
  assert.equal(groups.length, 2);
  assert.equal(groups[1].id, 'g-color');
  assert.equal(groups[1].label, '颜色');
  assert.equal(groups[1].priceAffects, false, '第二组不改价、不参与 lineId');
  assert.deepEqual(groups[1].options.map((option) => option.id), ['s-black', 's-white']);
  assert.equal(groups[1].options[1].stock, 0, '月光白固定缺货（演示禁用态）');
  assert.equal(skuStockOf(digital, 's-white'), 0);
  assert.equal(skuStockOf(digital, 's-std'), 200);
});

it('CR-02-11 SKU 选中态联动：p-1013 降噪版 → 现价 ¥279.00、库存与已售罄判定同步', () => {
  const product = mockApiModule.__seed.SEARCHABLE_PRODUCTS.find((item) => item.id === 'p-1013');
  const base = resolveSkuSelection(product, { 'g-1': 's-std', 'g-color': 's-black' });
  assert.equal(base.priceCents, 19900);
  assert.equal(base.stock, 200);
  assert.equal(base.soldOut, false);
  const pro = resolveSkuSelection(product, { 'g-1': 's-pro', 'g-color': 's-black' });
  assert.equal(pro.deltaCents, 8000);
  assert.equal(pro.priceCents, 27900, 'A12：现价 = ¥199.00 + ¥80.00');
  assert.equal(pro.originPriceCents, 37900, '原价同步变化');
  const out = resolveSkuSelection(product, { 'g-1': 's-std', 'g-color': 's-white' });
  assert.equal(out.stock, 0);
  assert.equal(out.soldOut, true);
});

it('CR-02-12 参数表回退口径：**没有自定义 params 的老商品** 派生为那 7 行', () => {
  // 7 行是「老商品没有自定义参数」时的 fallback 规格，**不是所有商品的上限**（CR-05 已解除该冻结）。
  // 有结构化 params 的商品走数据本身（见 CR-02-37 / CR-02-38）。
  const product = mockApiModule.__seed.SEARCHABLE_PRODUCTS.find((item) => item.id === 'p-1013');
  assert.equal(Array.isArray(product.params) && product.params.some((row) => row && row.group), false,
    '前置：本用例必须用「没有分组自定义参数」的商品来验回退');
  const rows = buildProductParams(product, '数码家电');
  assert.deepEqual(rows.map((row) => row.label), ['品牌', '分类', '规格', '库存', '已售', '好评率', '关键字']);
  assert.equal(rows[0].value, '声阔');
  assert.equal(rows[1].value, '数码家电');
  assert.equal(rows[2].value, '标准版 / 降噪版');
  assert.equal(rows[3].value, '200 件');
  assert.equal(rows[5].value, '97%');
  assert.equal(rows[6].value, product.keywords.join('、'));
  // 反证：CR-05 的代表商品确实有自定义参数（否则「解除上限」这件事无从验证）
  const profiles = mockApiModule.__seed.CR05_PROFILES || {};
  const ids = Object.keys(profiles);
  assert.ok(ids.length >= 6, 'CR-05 至少应有 6 个代表商品带自定义参数，实际 ' + ids.length);
  for (const id of ids) {
    assert.ok(Array.isArray(profiles[id].params) && profiles[id].params.length >= 9,
      id + ' 的自定义参数应 ≥9 行（用户要求「丰富」），实际 ' + (profiles[id].params || []).length);
  }
});

it('CR-02-13 formatCount 千分位（用于「3,260 条评价」）', () => {
  assert.equal(formatCount(3260), '3,260');
  assert.equal(formatCount(999), '999');
  assert.equal(formatCount(1234567), '1,234,567');
  assert.equal(formatCount('abc'), '0');
});

group('CR-02 筛选 / 排序 / 分页（纯函数，Node 可断言）');

it('CR-02-14 normalizeFilterValue：元 → 分、非法值剔除、min > max 自动交换', () => {
  assert.deepEqual(normalizeFilterValue({ brands: '声阔,希诺', price: '不存在的档位', tags: ['deal', '乱写'] }), {
    brands: ['声阔', '希诺'],
    price: '',
    minCents: null,
    maxCents: null,
    tags: ['deal'],
  });
  const yuan = normalizeFilterValue({ min: 100, max: 200 });
  assert.deepEqual([yuan.minCents, yuan.maxCents], [10000, 20000]);
  const swapped = normalizeFilterValue({ min: 300, max: 100 });
  assert.deepEqual([swapped.minCents, swapped.maxCents], [10000, 30000]);
  assert.deepEqual(emptyFilterValue(), { brands: [], price: '', minCents: null, maxCents: null, tags: [] });
});

it('CR-02-15 filterProducts：品牌「或」、服务标签「与」、空条件直通', () => {
  const list = mockApiModule.__seed.SEARCHABLE_PRODUCTS;
  assert.equal(filterProducts(list, emptyFilterValue()).length, 32);
  assert.equal(filterProducts(list, { brands: ['声阔'] }).length, 2);
  assert.equal(filterProducts(list, { brands: ['声阔', '希诺'] }).length, 3);
  assert.equal(filterProducts(list, { price: '10000-20000' }).length, 5);
  assert.equal(filterProducts(list, { brands: ['声阔'], price: '10000-20000' }).length, 1);
  assert.equal(filterProducts(list, { brands: ['声阔'], price: '0-5000' }).length, 0, 'A9：可造出无结果组合');
  assert.equal(
    filterProducts(list, { tags: ['deal', 'weekend'] }).length,
    3,
    '标签之间是「与」：周末特惠 ∩ 周末达 = p-1001 / p-1003 / p-1007',
  );
  assert.equal(filterProducts(list, { tags: ['deal'] }).length, 9);
  assert.equal(filterProducts(list, { minCents: 10000, maxCents: 20000 }).length, 5, '自定义区间为闭区间');
});

it('CR-02-16 computeFacets：命中数 = 除该维度自身外其余条件全部生效（A4 口径）', () => {
  const list = mockApiModule.__seed.SEARCHABLE_PRODUCTS;
  const base = computeFacets(list, emptyFilterValue());
  assert.equal(base.brands.find((item) => item.value === '声阔').count, 2);
  assert.equal(base.prices.find((item) => item.key === '10000-20000').count, 5);
  assert.equal(base.tags.find((item) => item.key === 'deal').count, 9);
  assert.equal(base.total, 32);
  const withBrand = computeFacets(list, { brands: ['声阔'] });
  assert.equal(withBrand.prices.find((item) => item.key === '10000-20000').count, 1, 'A4：勾选声阔后该档位命中数必须为 1');
  assert.equal(withBrand.prices.find((item) => item.key === '0-5000').count, 0);
  assert.equal(withBrand.prices.find((item) => item.key === '0-5000').disabled, true, '命中 0 的选项必须禁用');
  assert.equal(withBrand.brands.find((item) => item.value === '声阔').count, 2, '品牌维度不含自身条件约束');
  assert.equal(withBrand.total, 2);
});

it('CR-02-17 已选条件 chip：翻译、移除、URL 往返（min / max 为整数元）', () => {
  const value = { brands: ['声阔'], price: '', min: 100, max: 200, tags: ['deal'] };
  const items = toFilterItems(value);
  assert.deepEqual(items.map((item) => item.key), ['brand:声阔', 'price-custom', 'tag:deal']);
  assert.equal(items[0].label, '品牌：声阔');
  assert.equal(items[1].label, '价格：100–200 元');
  assert.equal(items[2].label, '周末特惠');
  const preset = toFilterItems({ price: '10000-20000' });
  assert.deepEqual(preset.map((item) => item.key), ['price']);
  assert.equal(preset[0].label, '价格：100–200 元');
  const removed = removeFilterItem(value, 'brand:声阔');
  assert.deepEqual(removed.brands, []);
  assert.deepEqual(removed.tags, ['deal'], '移除一个条件不影响其他条件');
  const query = filterValueToQuery(value);
  assert.deepEqual(query, { brands: '声阔', min: '100', max: '200', tags: 'deal' });
  assert.deepEqual(filterValueToQuery(filterValueFromQuery(query)), query, 'URL ↔ 筛选值互逆');
  assert.deepEqual(filterValueFromQuery({}), emptyFilterValue());
});

it('CR-02-18 sortProductsBy：价格升 / 降单调、新品按 listedAt 降序、default 与旧口径一致', () => {
  const list = mockApiModule.__seed.SEARCHABLE_PRODUCTS;
  const asc = sortProductsBy(list, 'price-asc').map((product) => product.priceCents);
  const desc = sortProductsBy(list, 'price-desc').map((product) => product.priceCents);
  assert.deepEqual(asc, asc.slice().sort((a, b) => a - b));
  assert.deepEqual(desc, desc.slice().sort((a, b) => b - a));
  const newest = sortProductsBy(list, 'new');
  assert.deepEqual(newest.map((product) => product.listedAt), newest.map((product) => product.listedAt).slice().sort((a, b) => b - a));
  assert.equal(newest[0].id, 'p-4103', '下标最大的商品最新（新增两类种子追加在种子末尾）');
  const fallback = sortProductsBy(list, '乱写');
  const legacy = list.slice().sort((a, b) => (a.dealId ? 0 : 1) - (b.dealId ? 0 : 1) || b.sales - a.sales);
  assert.deepEqual(fallback.map((product) => product.id), legacy.map((product) => product.id), '非法排序回落 default，口径与旧实现一致');
});

it('CR-02-19 resolvePaging：夹取越界页码、pageCount 与切片区间正确', () => {
  assert.equal(CATALOG_PAGE_SIZE, 12);
  const paging = resolvePaging(18, 2, 12);
  assert.deepEqual([paging.page, paging.pageSize, paging.pageCount, paging.start, paging.end], [2, 12, 2, 12, 24]);
  assert.equal(resolvePaging(18, 9, 12).page, 2, '越界页码夹到最后一页');
  assert.equal(resolvePaging(18, 0, 12).page, 1);
  assert.equal(resolvePaging(0, 1, 12).pageCount, 1, '空结果也至少 1 页，避免出现 0 页');
  assert.equal(resolvePaging(18, 1, 999).pageSize, 60, 'pageSize 有上限');
});

group('CR-02 交易与会员侧派生（§5.3）');

it('CR-02-20 classifyCartLines：delisted / out-of-stock / spec-missing 三种失效原因', () => {
  const index = new Map(mockApiModule.__seed.SEARCHABLE_PRODUCTS.map((product) => [product.id, product]));
  const lines = [
    { lineId: 'a', productId: 'p-1013', specId: 's-std', qty: 1 },
    { lineId: 'b', productId: 'p-9999', specId: 's-std', qty: 1 },
    { lineId: 'c', productId: 'p-1001', specId: 's-not-exist', qty: 1 },
  ];
  const zero = new Map(index);
  zero.set('p-1002', { ...index.get('p-1002'), stock: 0 });
  lines.push({ lineId: 'd', productId: 'p-1002', specId: 's-4box', qty: 1 });
  const result = classifyCartLines(lines, zero);
  assert.equal(result.validCount, 1);
  assert.equal(result.invalidCount, 3);
  assert.deepEqual(result.invalid.map((line) => line.reason), ['delisted', 'spec-missing', 'out-of-stock']);
  assert.deepEqual(result.invalid.map((line) => line.reasonLabel), ['已下架', '规格已变更', '已售罄']);
  assert.deepEqual(CART_INVALID_REASONS, { delisted: '已下架', 'out-of-stock': '已售罄', 'spec-missing': '规格已变更' });
});

it('CR-02-21 订单角标与四宫格（RUL-21：第 4 格「已完成」，不做「待评价」）', () => {
  assert.deepEqual(ORDER_SHORTCUTS.map((item) => item.key), ['pending', 'paid', 'shipped', 'done']);
  assert.deepEqual(ORDER_SHORTCUTS.map((item) => item.label), ['待付款', '待发货', '配送中', '已完成']);
  assert.equal(orderBadgeCount({ shipped: 1 }, 'shipped'), 1);
  assert.equal(orderBadgeCount({ shipped: 0 }, 'shipped'), 0);
  assert.equal(orderBadgeCount(null, 'shipped'), 0);
  assert.equal(orderBadgeCount({ shipped: -3 }, 'shipped'), 0);
});

it('CR-02-22 会员等级派生：0–1 → Lv.1；2–4 → Lv.2；5–9 → Lv.3；≥10 → Lv.4', () => {
  assert.equal(memberLevelOf(0).level, 1);
  assert.equal(memberLevelOf(1).level, 1);
  assert.equal(memberLevelOf(2).level, 2);
  assert.equal(memberLevelOf(4).level, 2);
  assert.equal(memberLevelOf(5).level, 3);
  assert.equal(memberLevelOf(9).level, 3);
  assert.equal(memberLevelOf(10).level, 4);
  assert.equal(memberLevelOf(120).level, 4);
  assert.deepEqual(memberLevelOf(2), { level: 2, title: '周末买手', orderCount: 2 });
});

it('CR-02-23 订单流转矩阵：pay / cancel 仅 pending，confirm 仅 shipped（RUL-22）', () => {
  assert.deepEqual(Object.keys(ORDER_ACTIONS), ['pay', 'cancel', 'confirm']);
  assert.deepEqual(ORDER_ACTIONS.pay.from, ['pending']);
  assert.equal(ORDER_ACTIONS.pay.to, 'paid');
  assert.equal(ORDER_ACTIONS.cancel.to, 'canceled');
  assert.deepEqual(ORDER_ACTIONS.confirm.from, ['shipped']);
  assert.equal(ORDER_ACTIONS.confirm.to, 'done');
  assert.equal(canApplyOrderAction('pending', 'pay'), true);
  assert.equal(canApplyOrderAction('shipped', 'pay'), false);
  assert.equal(canApplyOrderAction('shipped', 'confirm'), true);
  assert.equal(canApplyOrderAction('done', 'confirm'), false);
  assert.equal(canApplyOrderAction('pending', '乱写'), false);
  assert.deepEqual(ORDER_ROW_ACTIONS.pending, ['pay', 'cancel', 'detail']);
  // 制度C：paid / shipped / done 增加售后入口，新增已退款 refunded 行操作（2026-12-24 按真实新值更新）
  assert.deepEqual(ORDER_ROW_ACTIONS.paid, ['logistics', 'buy-again', 'detail', 'after-sale']);
  assert.deepEqual(ORDER_ROW_ACTIONS.shipped, ['logistics', 'confirm', 'buy-again', 'detail', 'after-sale']);
  assert.deepEqual(ORDER_ROW_ACTIONS.done, ['buy-again', 'review', 'detail', 'after-sale']);
  assert.deepEqual(ORDER_ROW_ACTIONS.refunded, ['buy-again', 'detail']);
});

group('CR-02 共享组件纯函数（docs/09 组件契约）');

it('CR-02-24 starsOf：四舍五入到 0.5，长度等于 max', () => {
  assert.deepEqual(cr02StarsOf(4.9, 5), ['full', 'full', 'full', 'full', 'full']);
  assert.deepEqual(cr02StarsOf(4.2, 5), ['full', 'full', 'full', 'full', 'empty']);
  assert.deepEqual(cr02StarsOf(3.6, 5), ['full', 'full', 'full', 'half', 'empty'], '3.6 → 四舍五入到 3.5 → 半星');
  assert.deepEqual(cr02StarsOf(3.75, 5), ['full', 'full', 'full', 'full', 'empty'], '3.75 → 四舍五入到 4.0');
  assert.deepEqual(cr02StarsOf(0, 5), ['empty', 'empty', 'empty', 'empty', 'empty']);
  assert.equal(cr02StarsOf(4.9, 5).length, 5);
});

it('CR-02-25 pagination.pageWindow：≤7 页全列，>7 页带省略号', () => {
  assert.deepEqual(cr02PageWindow(1, 2), [1, 2]);
  assert.deepEqual(cr02PageWindow(1, 7), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(cr02PageWindow(1, 10), [1, 2, '…', 10]);
  assert.deepEqual(cr02PageWindow(5, 10), [1, '…', 4, 5, 6, '…', 10]);
  assert.deepEqual(cr02PageWindow(10, 10), [1, '…', 9, 10]);
  assert.deepEqual(cr02PageWindow(99, 1), [1], '越界页码夹取');
});

it('CR-02-26 qty-stepper.clamp：整数夹取，非法输入回落 min', () => {
  assert.equal(cr02ClampQty(5, 1, 99), 5);
  assert.equal(cr02ClampQty(0, 1, 99), 1);
  assert.equal(cr02ClampQty(999, 1, 99), 99);
  assert.equal(cr02ClampQty('abc', 1, 99), 1);
  assert.equal(cr02ClampQty(2.7, 1, 99), 2);
  assert.equal(cr02ClampQty(-3, 1, 99), 1);
  assert.equal(cr02ClampQty(5, 1, 3), 3, '库存上限低于 min 时以 min 为准');
});

it('CR-02-27 sku-selector.isAllSelected：每组都有合法选中项才算选全', () => {
  const groups = [
    { id: 'g-1', options: [{ id: 'a' }, { id: 'b' }] },
    { id: 'g-color', options: [{ id: 's-black' }, { id: 's-white' }] },
  ];
  assert.equal(cr02IsAllSelected(groups, { 'g-1': 'a', 'g-color': 's-black' }), true);
  assert.equal(cr02IsAllSelected(groups, { 'g-1': 'a' }), false);
  assert.equal(cr02IsAllSelected(groups, { 'g-1': '不存在', 'g-color': 's-black' }), false);
  assert.equal(cr02IsAllSelected([], {}), false);
});

it('CR-02-28 spec-table.buildRows 与派生口径一致：回退态 7 行、结构化态按数据（**不设上限**）', () => {
  const names = Object.fromEntries(mockApiModule.__seed.SEED_CATEGORIES.map((category) => [category.id, category.name]));
  const mismatched = [];
  for (const product of mockApiModule.__seed.SEARCHABLE_PRODUCTS) {
    const derived = buildProductParams(product, names[product.categoryId]);
    const fromComponent = cr02BuildRows(product, names[product.categoryId]);
    if (JSON.stringify(derived) !== JSON.stringify(fromComponent)) mismatched.push(product.id);
  }
  assert.deepEqual(mismatched, [], 'api / 组件不得出现两份参数表口径');
  assert.equal(cr02BuildRows(mockApiModule.__seed.SEARCHABLE_PRODUCTS[0], '生鲜果蔬').length, 7,
    '没有自定义参数的商品仍应回退 7 行');
  // 结构化态（CR-05）：组件必须原样采用数据里的行，**行数由数据决定、不设上限**
  const profiles = mockApiModule.__seed.CR05_PROFILES || {};
  const structuredMismatched = [];
  for (const [id, profile] of Object.entries(profiles)) {
    const base = mockApiModule.__seed.SEARCHABLE_PRODUCTS.find((item) => item.id === id);
    const overlay = { ...base, params: profile.params };
    const rows = cr02BuildRows(overlay, names[base.categoryId]);
    if (rows.length !== profile.params.length) structuredMismatched.push(id + '：' + rows.length + '≠' + profile.params.length);
    if (rows.length < 9) structuredMismatched.push(id + '：结构化参数不足 9 行（' + rows.length + '）');
  }
  assert.deepEqual(structuredMismatched, [], '结构化参数应原样输出且 ≥9 行');
});

it('CR-02-29 shop-group.groupByShop：保持首次出现顺序、统计件数与组内勾选态', () => {
  const lines = [
    { lineId: '1', shopId: 'shop-digital', shopName: '数码运动旗舰店', qty: 2, selected: true },
    { lineId: '2', shopId: 'shop-fresh', shopName: '周末鲜生', qty: 1, selected: false },
    { lineId: '3', shopId: 'shop-digital', shopName: '数码运动旗舰店', qty: 3, selected: false },
  ];
  const groups = cr02GroupByShop(lines);
  assert.deepEqual(groups.map((group) => group.shopId), ['shop-digital', 'shop-fresh']);
  assert.equal(groups[0].lines.length, 2);
  assert.equal(groups[0].count, 5, '组内件数按 qty 累加');
  assert.equal(groups[0].someSelected, true, '半选态');
  assert.equal(groups[0].allSelected, false);
  assert.equal(groups[1].someSelected, false);
  const allSelected = cr02GroupByShop([{ lineId: '1', shopId: 's', qty: 1, selected: true }]);
  assert.equal(allSelected[0].allSelected, true);
  assert.deepEqual(cr02GroupByShop([]), []);
});

it('CR-02-30 filter-panel.flattenFacets / active-filters.toItems 与 constants 同源', () => {
  const flat = cr02FlattenFacets({ brands: [{ value: '声阔', count: 2, disabled: false }], prices: [{ key: '10000-20000', count: 1, disabled: false }], tags: [{ key: 'deal', count: 9, disabled: false }] });
  assert.deepEqual(flat, {
    'brand:声阔': { count: 2, disabled: false },
    'price:10000-20000': { count: 1, disabled: false },
    'tag:deal': { count: 9, disabled: false },
  });
  assert.deepEqual(cr02FlattenFacets(null), {});
  assert.deepEqual(cr02ActiveFilterItems({ brands: ['声阔'] }), toFilterItems({ brands: ['声阔'] }));
});

it('CR-02-31 review-list.buildDistribution：5 档之和恒为 100，与 constants 同源', () => {
  const reviews = [{ stars: 5 }, { stars: 5 }, { stars: 5 }, { stars: 4 }, { stars: 4 }, { stars: 3 }];
  const rows = buildDistribution(reviews, 100);
  assert.deepEqual(rows.map((row) => row.star), [5, 4, 3, 2, 1]);
  assert.equal(rows.reduce((sum, row) => sum + row.percent, 0), 100);
  assert.deepEqual(rows, cr02ReviewDistribution(reviews, 100), '组件与 constants 必须是同一实现');
  assert.deepEqual(buildDistribution([], 0).map((row) => row.percent), [0, 0, 0, 0, 0]);
  assert.equal(buildDistribution([{ stars: 5 }], 1).reduce((sum, row) => sum + row.percent, 0), 100);
});

it('CR-02-32 order-status-tag：toneOf / labelOf 与既有枚举一致（含「配送中」）', () => {
  assert.equal(cr02StatusLabel('shipped'), '配送中');
  assert.equal(cr02StatusLabel('canceled'), '已取消');
  assert.equal(cr02StatusLabel('pending', '自定义'), '自定义');
  assert.equal(cr02StatusTone('shipped'), 'accent');
  assert.equal(cr02StatusTone('done'), 'success');
  assert.equal(cr02StatusTone('乱写'), 'muted');
});

/* ==================== CR-02：mock-api 端到端（派生字段 / 分页 / 筛选 / 状态流转） ==================== */

group('CR-02 mock-api：派生字段、分页、筛选与订单流转');

await itAsync('CR-02-33 硬约束：getProducts({}) 仍返回全部 32 条，分页只在显式传 page / pageSize 时生效', async () => {
  const all = await api.getProducts({});
  assert.equal(all.ok, true);
  assert.equal(all.data.list.length, 32, 'H1：不传分页参数必须仍返回全部 32 条（旧 26 + 新增两类 6）');
  assert.equal(all.data.total, 32);
  assert.equal(all.data.paginated, false);
  assert.equal(all.data.pageCount, 1);
  const sorted = await api.getProducts({ sort: 'price-desc' });
  assert.equal(sorted.data.list.length, 32, '只传排序也不得切片');
  const filtered = await api.getProducts({ brands: ['声阔'] });
  assert.equal(filtered.data.list.length, 2, '只传筛选也不得切片');
  const categories = await api.getCategories();
  assert.equal(categories.data.length, 9, 'H1：共 9 个分类（旧 7 + 家用电器 + 工业设备）');
});

await itAsync('CR-02-34 分页：page/pageSize 生效、各页无交集、页数正确', async () => {
  const page1 = await api.getProducts({ page: 1, pageSize: 9 });
  const page2 = await api.getProducts({ page: 2, pageSize: 9 });
  const page3 = await api.getProducts({ page: 3, pageSize: 9 });
  const page4 = await api.getProducts({ page: 4, pageSize: 9 });
  assert.equal(page1.data.list.length, 9);
  assert.equal(page2.data.list.length, 9);
  assert.equal(page3.data.list.length, 9);
  assert.equal(page1.data.pageCount, 4);
  assert.equal(page2.data.paginated, true);
  const ids1 = page1.data.list.map((product) => product.id);
  const ids2 = page2.data.list.map((product) => product.id);
  const ids3 = page3.data.list.map((product) => product.id);
  const ids4 = page4.data.list.map((product) => product.id);
  assert.equal(ids1.filter((id) => ids2.includes(id)).length, 0, 'A7：两页商品集合不得重叠');
  assert.equal(ids4.length, 5, '32 条按 pageSize=9 分页：第四页 5 条');
  assert.equal(new Set(ids1.concat(ids2, ids3, ids4)).size, 32);
  const overflow = await api.getProducts({ page: 9, pageSize: 9 });
  assert.equal(overflow.data.page, 4, '越界页码夹到最后一页且不返回空页');
  assert.equal(overflow.data.list.length, 5);
});

await itAsync('CR-02-35 筛选：品牌 / 价格 / 标签与 facets 命中数一致（A3 / A4 / A9）', async () => {
  const brand = await api.getProducts({ brands: ['声阔'] });
  assert.equal(brand.data.total, 2);
  assert.deepEqual(brand.data.list.map((product) => product.id).sort(), ['p-1013', 'p-1014']);
  assert.equal(brand.data.facets.prices.find((item) => item.key === '10000-20000').count, 1, 'A4 命中数口径');
  const combo = await api.getProducts({ brands: ['声阔'], price: '10000-20000' });
  assert.equal(combo.data.total, 1);
  assert.equal(combo.data.list[0].id, 'p-1013');
  const empty = await api.getProducts({ brands: ['声阔'], price: '0-5000' });
  assert.equal(empty.ok, true, 'A9：无结果也必须返回 ok:true 让页面渲染空态');
  assert.equal(empty.data.total, 0);
  assert.deepEqual(empty.data.list, []);
  const tags = await api.getProducts({ tags: ['deal'] });
  assert.equal(tags.data.total, 9);
  const custom = await api.getProducts({ priceMin: 100, priceMax: 200 });
  assert.equal(custom.data.applied.minCents, 10000, 'priceMin / priceMax 按「元」入参并换算为分');
  assert.equal(custom.data.total, 5);
});

await itAsync('CR-02-36 排序：price-asc / price-desc / new 与 URL 口径一致', async () => {
  const asc = await api.getProducts({ sort: 'price-asc' });
  const prices = asc.data.list.map((product) => product.priceCents);
  assert.deepEqual(prices, prices.slice().sort((a, b) => a - b));
  const newest = await api.getProducts({ sort: 'new' });
  assert.equal(newest.data.list[0].id, 'p-4103', '新增两类种子追加在末尾，p-4103 上架时间最新');
  assert.equal(newest.data.sort, 'new');
  const fallback = await api.getProducts({ sort: '乱写' });
  assert.equal(fallback.data.sort, '乱写', 'sort 字段沿用旧行为：原样回显入参');
});

await itAsync('CR-02-37 派生字段齐全：32 条商品都有评分 / 评价数 / 店铺 / 上架时间 / 多组 SKU / 参数表 / 服务承诺', async () => {
  const all = await api.getProducts({});
  const missing = [];
  const badParams = [];
  let structured = 0;
  for (const product of all.data.list) {
    const params = Array.isArray(product.params) ? product.params : [];
    const okShape =
      typeof product.ratingScore === 'number' &&
      typeof product.reviewCount === 'number' &&
      typeof product.shopId === 'string' &&
      typeof product.shopName === 'string' &&
      typeof product.listedAt === 'number' &&
      Array.isArray(product.skuGroups) &&
      product.skuGroups.length >= 1 &&
      Array.isArray(product.params) &&
      params.length >= 7 &&
      Array.isArray(product.services) &&
      product.services.length === 4;
    if (!okShape) missing.push(product.id);
    // CR-05：参数行数**由数据决定** —— 结构化商品（有 group）≥9 行，回退态老商品恰为 7 行
    const grouped = params.some((row) => row && row.group);
    if (grouped) {
      structured += 1;
      if (params.length < 9) badParams.push(product.id + '：结构化参数只有 ' + params.length + ' 行');
      const groups = new Set(params.map((row) => row.group));
      if (groups.size < 2) badParams.push(product.id + '：分组不足 2 组');
      if (!params.some((row) => row.filterable === true)) badParams.push(product.id + '：没有任何 filterable 字段');
    } else if (params.length !== 7) {
      badParams.push(product.id + '：回退态应为 7 行，实际 ' + params.length);
    }
  }
  assert.deepEqual(missing, []);
  assert.deepEqual(badParams, [], '参数表口径不符：' + badParams.join('； '));
  assert.ok(structured >= 6, 'CR-05：至少 6 个代表商品应有结构化自定义参数，实际 ' + structured);
  const stored = localStore.get('sxg:products', []);
  assert.equal(stored.length, 32, 'H1：本地库商品数 32（旧 18 + task-81 工业品 8 + 2026-12-24 新增两类 6）');
  assert.ok(stored.every((product) => product.shopName && Array.isArray(product.params)), '派生字段已随目录写回 sxg:products');
});

await itAsync('CR-02-38 getProduct 追加字段（RUL-22）：reviews / params / skuGroups / distribution，且不落库', async () => {
  const detail = await api.getProduct('p-1013');
  assert.equal(detail.ok, true);
  assert.deepEqual(Object.keys(detail.data).sort(), ['deliveryText', 'distribution', 'params', 'product', 'related', 'reviews', 'services', 'skuGroups']);
  assert.equal(detail.data.product.id, 'p-1013');
  assert.equal(detail.data.reviews.length, 6, '每条商品 ≥3 条评价（§5.2.1 生成 6 条）');
  // CR-05：p-1013 有结构化自定义参数 → 行数由数据决定（≥9），且必须带分组；不再钉死 7 行
  assert.ok(detail.data.params.length >= 9, 'p-1013 应带结构化参数（≥9 行），实际 ' + detail.data.params.length);
  assert.ok(detail.data.params.some((row) => row && row.group), '结构化参数必须带分组信息');
  // 回退态：没有自定义参数的老商品仍是那 7 行（向后兼容）
  const legacyDetail = await api.getProduct('p-1002');
  assert.equal(legacyDetail.ok, true);
  assert.equal(legacyDetail.data.params.length, 7, '没有自定义参数的老商品必须回退 7 行');
  assert.equal(legacyDetail.data.params.some((row) => row && row.group), false, '回退态不应有分组字段');
  assert.equal(detail.data.skuGroups.length, 2);
  assert.equal(detail.data.distribution.reduce((sum, row) => sum + row.percent, 0), 100);
  const first = detail.data.reviews[0];
  assert.ok(first.id.startsWith('rv-p-1013-'));
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(first.date), '评价日期为 yyyy-MM-dd');
  assert.ok(first.stars >= 1 && first.stars <= 5);
  assert.ok(first.content.length >= 12 && first.content.length <= 40, '评价正文 12–40 字');
  assert.ok(detail.data.reviews.every((review) => review.nickname.includes('*')), '昵称必须脱敏');
  assert.ok(!/\d{11}/.test(JSON.stringify(detail.data.reviews)), '评价里不得出现完整手机号');
  const again = await api.getProduct('p-1013');
  assert.deepEqual(again.data.reviews, detail.data.reviews, '评价派生必须确定性');
  assert.equal(JSON.stringify(localStore.get('sxg:products', [])).includes('rv-p-1013'), false, '评价不写入 sxg:products');
  const alias = await api.getProductDetail('p-1013');
  assert.deepEqual(alias.data, detail.data, 'getProductDetail 与 getProduct 同构');
  const missing = await api.getProduct('p-9999');
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, 'PRODUCT_NOT_FOUND');
});

await itAsync('CR-02-39 购物车 / 订单店铺快照：加购带 shopId，下单带 shopName 与店铺数', async () => {
  const login = await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: true });
  assert.equal(login.ok, true);
  await api.clearCart();
  const added = await api.addToCart({ productId: 'p-1013', specId: 's-std', qty: 2 });
  assert.equal(added.ok, true);
  const line = added.data.lines[0];
  assert.equal(line.shopId, 'shop-digital');
  assert.equal(line.shopName, '数码运动旗舰店');
  assert.equal(line.brand, '声阔');
  await api.addToCart({ productId: 'p-1010', specId: 's-24', qty: 1 });
  const cart = await api.getCart();
  assert.deepEqual(cart.data.lines.map((item) => item.shopName), ['洁净生活馆', '数码运动旗舰店'], '新加购的行 unshift 到最前（沿用既有行为）');
  const groups = cr02GroupByShop(cart.data.lines);
  assert.equal(groups.length, 2);
  assert.equal(groups.reduce((sum, group) => sum + group.lines.length, 0), cart.data.lines.length, 'A19：组内行数之和 = 购物车行数');
  const created = await api.createOrder({ receiver: { name: '林小满', phone: '13800138000', address: '上海市浦东新区张江路 88 号 3 号楼 502' } });
  assert.equal(created.ok, true);
  assert.equal(created.data.order.shopName, '洁净生活馆', '店铺名取 items[0]（购物车新行在最前）');
  assert.deepEqual(created.data.order.items.map((item) => item.shopName), ['洁净生活馆', '数码运动旗舰店']);
  assert.equal(created.data.order.shopCount, 2);
  assert.equal(created.data.order.totalCents, 2 * 19900 + 3990);
  assert.equal(created.data.order.items.reduce((sum, item) => sum + item.priceCents * item.qty, 0), created.data.order.totalCents, '金额整数分自洽');
});

await itAsync('CR-02-40 updateOrderStatus：确认收货真实写回本地库并刷新角标（A23）', async () => {
  const before = await api.getOrders({});
  const shipped = before.data.orders.find((order) => order.status === 'shipped');
  assert.ok(shipped, '示例订单里必须有一条「配送中」');
  assert.equal(before.data.stats.shipped, 1);
  const result = await api.updateOrderStatus({ orderId: shipped.id, action: 'confirm' });
  assert.equal(result.ok, true);
  assert.equal(result.data.status, 'done');
  assert.equal(result.data.order.statusLabel, '已完成');
  assert.equal(result.data.toast, '已确认收货');
  assert.equal(result.data.stats.shipped, 0);
  assert.equal(result.data.stats.done, before.data.stats.done + 1);
  const stored = localStore.get(storageKey.orders('u-13800138000'), []);
  const persisted = stored.find((order) => order.id === shipped.id);
  assert.equal(persisted.status, 'done', '状态必须真实写回 sxg:orders:{userId}');
  assert.ok(persisted.receivedAt > 0);
  const after = await api.getOrders({});
  assert.equal(after.data.stats.shipped, 0);
  assert.equal(after.data.stats.done, before.data.stats.done + 1);
  assert.equal(after.data.orders.filter((order) => order.status === 'done').length, after.data.stats.done, 'A22：角标数与列表条数一致');
});

await itAsync('CR-02-41 updateOrderStatus：非法流转 / 订单不存在 → ORDER_NOT_FOUND；未登录 → UNAUTHORIZED', async () => {
  const orders = await api.getOrders({});
  const done = orders.data.orders.find((order) => order.status === 'done');
  const shippedAgain = await api.updateOrderStatus({ orderId: done.id, action: 'confirm' });
  assert.equal(shippedAgain.ok, false);
  assert.equal(shippedAgain.error.code, 'ORDER_NOT_FOUND', 'E §5.5 指定非法流转的错误码');
  assert.equal(shippedAgain.error.message, '当前订单状态不支持该操作');
  assert.deepEqual(shippedAgain.error.data, { status: 'done', action: 'confirm' });
  const notFound = await api.updateOrderStatus({ orderId: 'SO-NOT-EXIST', action: 'pay' });
  assert.equal(notFound.ok, false);
  assert.equal(notFound.error.code, 'ORDER_NOT_FOUND');
  const badAction = await api.updateOrderStatus({ orderId: done.id, action: '乱写' });
  assert.equal(badAction.ok, false);
  assert.equal(badAction.error.code, 'ORDER_NOT_FOUND');
  const before = localStore.get(storageKey.orders('u-13800138000'), []).find((order) => order.id === done.id);
  assert.equal(before.status, 'done', '非法调用不得改动任何订单');
  await api.logout();
  const unauthorized = await api.updateOrderStatus({ orderId: done.id, action: 'pay' });
  assert.equal(unauthorized.ok, false);
  assert.equal(unauthorized.error.code, 'UNAUTHORIZED');
});

await itAsync('CR-02-42 updateOrderStatus：付款与取消（pending → paid / canceled）', async () => {
  const login = await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: true });
  assert.equal(login.ok, true);
  const orders = localStore.get(storageKey.orders('u-13800138000'), []);
  const now = Date.now();
  const pendingOrder = {
    id: 'SO-CR02-PENDING',
    userId: 'u-13800138000',
    status: 'pending',
    statusLabel: '待付款',
    shopId: 'shop-digital',
    shopName: '数码运动旗舰店',
    items: [{ productId: 'p-1013', specId: 's-std', title: '无线蓝牙耳机 半入耳式', qty: 1, priceCents: 19900, originPriceCents: 29900 }],
    itemsCount: 1,
    totalCents: 19900,
    discountCents: 10000,
    createdAt: now,
  };
  localStore.set(storageKey.orders('u-13800138000'), [pendingOrder, ...orders]);
  const statsBefore = await api.getOrders({}); // 注入后、流转前的角标基线
  const paid = await api.updateOrderStatus({ orderId: 'SO-CR02-PENDING', action: 'pay' });
  assert.equal(paid.ok, true);
  assert.equal(paid.data.status, 'paid');
  assert.equal(paid.data.order.paidAt > 0, true);
  assert.equal(statsBefore.data.stats.pending, 1, '注入的待付款订单已入库');
  assert.equal(paid.data.stats.pending, 0, '付款后待付款角标清零');
  assert.equal(paid.data.stats.paid, statsBefore.data.stats.paid + 1);
  const cancelPaid = await api.updateOrderStatus({ orderId: 'SO-CR02-PENDING', action: 'cancel' });
  assert.equal(cancelPaid.ok, false, 'paid 状态不得取消');
  assert.equal(cancelPaid.error.code, 'ORDER_NOT_FOUND');
  localStore.set(storageKey.orders('u-13800138000'), [pendingOrder, ...orders]);
  const canceled = await api.updateOrderStatus({ orderId: 'SO-CR02-PENDING', action: 'cancel' });
  assert.equal(canceled.ok, true);
  assert.equal(canceled.data.status, 'canceled');
  assert.equal(canceled.data.order.statusLabel, '已取消');
  assert.equal(canceled.data.toast, '订单已取消');
  const list = await api.getOrders({ status: 'canceled' });
  assert.equal(list.data.orders.length, 1);
  assert.equal(list.data.stats.canceled, 1);
  localStore.set(storageKey.orders('u-13800138000'), orders);
});

await itAsync('CR-02-43 分面与筛选结果自洽：任一档位命中数与实际筛选条数一致', async () => {
  const base = await api.getProducts({});
  for (const price of base.data.facets.prices) {
    const filtered = await api.getProducts({ price: price.key });
    assert.equal(filtered.data.total, price.count, '价格档 ' + price.key + ' 的命中数与筛选结果必须一致');
  }
  for (const brand of base.data.facets.brands) {
    const filtered = await api.getProducts({ brands: [brand.value] });
    assert.equal(filtered.data.total, brand.count, '品牌 ' + brand.value + ' 的命中数一致');
  }
  const scoped = await api.getProducts({ categoryId: 'cat-digital' });
  assert.equal(scoped.data.total, 5, 'cat-digital 有 5 件商品（p-1016 属 cat-sport）');
  assert.equal(scoped.data.facets.total, 5, 'facets 必须在分类范围内计算');
});

await itAsync('CR-02-44 skuStock 派生函数与商品库存一致（p-1013 / p-1014）', async () => {
  assert.equal(mockApiModule.skuStock('p-1013', 's-std'), 200);
  assert.equal(mockApiModule.skuStock('p-1013', 's-white'), 0);
  assert.equal(mockApiModule.skuStock('p-9999', 's-std'), 0);
  const detail = await api.getProduct('p-1014');
  const colorGroup = detail.data.skuGroups.find((group) => group.id === 'g-color');
  assert.equal(colorGroup.options.find((option) => option.id === 's-white').stock, 0);
  assert.equal(detail.data.product.shopName, '数码运动旗舰店');
});

await itAsync('CR-02-45 展示页文案：新增中文文案齐全且不含占位符', async () => {
  const keys = [
    MESSAGES.catalog.resultCountFiltered,
    MESSAGES.catalog.emptyFilterTitle,
    MESSAGES.catalog.clearFilters,
    MESSAGES.filter.apply,
    MESSAGES.filter.removeChip,
    MESSAGES.rating.summary,
    MESSAGES.review.empty,
    MESSAGES.params.caption,
    MESSAGES.pagination.loadMore,
    MESSAGES.pagination.allLoaded,
    MESSAGES.shop.selectAll,
    MESSAGES.orders.actionInvalid,
    MESSAGES.profile.memberLevel,
    MESSAGES.product.skuOutOfStock,
    MESSAGES.cart.invalidTitle,
  ];
  for (const text of keys) {
    assert.equal(typeof text, 'string');
    assert.ok(text.length > 0, '文案不得为空');
    assert.ok(!/[A-Za-z]{3,}/.test(text.replace(/{[^}]*}/g, '')), '不得出现英文占位：' + text);
  }
  assert.equal(MESSAGES.catalog.emptyFilterTitle, '没有符合当前筛选条件的商品');
  assert.equal(MESSAGES.catalog.clearFilters, '清空筛选条件');
  assert.equal(MESSAGES.filter.reset, '重置');
  assert.equal(MESSAGES.pagination.allLoaded, '已显示全部 {n} 件商品');
  assert.equal(MESSAGES.shop.selectAll, '选择 {name} 的全部商品');
  assert.equal(MESSAGES.orders.actionInvalid, '当前订单状态不支持该操作');
  assert.equal(MESSAGES.profile.memberLevel, '周末买手 Lv.{n} · 累计 {m} 单');
});

/* ==================== 模块健康检查 ==================== */

group('模块健康检查（语法 / import 路径 / 零依赖 / 禁用词）');

const SRC_DIR = join(ROOT, 'src', 'js');

function walkJs(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkJs(full));
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

const jsFiles = walkJs(SRC_DIR);

await itAsync('全部 ' + jsFiles.length + ' 个模块可被解析（无语法错误）', async () => {
  const broken = [];
  for (const file of jsFiles) {
    try {
      await import(pathToFileURL(file).href);
    } catch (error) {
      if (error instanceof SyntaxError) broken.push(relative(ROOT, file) + ' → ' + error.message);
    }
  }
  assert.deepEqual(broken, [], '存在语法错误的模块：' + broken.join('; '));
});

it('import 路径：全部相对导入以 .js 结尾且文件存在，无裸模块 / CDN 依赖', () => {
  const problems = [];
  for (const file of jsFiles) {
    const source = readFileSync(file, 'utf8');
    const specifiers = [];
    const staticRe = /(?:^|\n)\s*(?:import|export)\s[^;]*?from\s+['"]([^'"]+)['"]/g;
    const dynamicRe = /import\(\s*['"]([^'"]+)['"]\s*\)/g;
    let match;
    while ((match = staticRe.exec(source))) specifiers.push(match[1]);
    while ((match = dynamicRe.exec(source))) specifiers.push(match[1]);
    for (const specifier of specifiers) {
      if (specifier.startsWith('node:')) continue;
      if (!specifier.startsWith('.')) {
        problems.push(relative(ROOT, file) + ' 使用了非相对导入：' + specifier);
        continue;
      }
      if (!specifier.endsWith('.js')) {
        problems.push(relative(ROOT, file) + ' 的相对导入缺少 .js 后缀：' + specifier);
        continue;
      }
      if (!existsSync(pathResolve(dirname(file), specifier))) {
        problems.push(relative(ROOT, file) + ' 的导入目标不存在：' + specifier);
      }
    }
  }
  assert.deepEqual(problems, []);
});

it('index.html 不引入任何外部资源（离线可跑）', () => {
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  assert.ok(!/<script[^>]+src=["']https?:/i.test(html), '不得引用外部脚本');
  assert.ok(!/<link[^>]+href=["']https?:/i.test(html), '不得引用外部样式 / 字体');
  assert.ok(html.includes('<html lang="zh-CN">'));
  assert.ok(html.includes('viewport-fit=cover'));
  assert.ok(html.includes('跳到主要内容'), '必须有跳过导航链接');
});

it('全仓无 TODO / FIXME / 待补 / 敬请期待 / lorem 占位', () => {
  const hits = [];
  const scan = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        scan(full);
        continue;
      }
      if (!/\.(js|mjs|css|html|json)$/.test(entry.name)) continue;
      const text = readFileSync(full, 'utf8');
      for (const word of ['TODO', 'FIXME', '待补', '敬请期待', 'lorem']) {
        if (text.includes(word)) hits.push(relative(ROOT, full) + ' 命中「' + word + '」');
      }
    }
  };
  scan(join(ROOT, 'src'));
  assert.deepEqual(hits, []);
});

it('CR-01 断言固化：检索与榜单常量与 01b §9.4 一致', () => {
  assert.equal(SEARCH_LIMITS.MAX_RESULTS, 100);
  assert.equal(SEARCH_LIMITS.PAGE_SIZE, 12);
  assert.equal(SEARCH_LIMITS.SUGGEST_MAX, 6);
  assert.equal(SEARCH_LIMITS.HISTORY_MAX, 10);
  assert.equal(SEARCH_LIMITS.RANK_LIMIT, 10);
  assert.equal(STORAGE_KEYS.searchEvents, 'sxg:events:search');
  assert.equal(STORAGE_KEYS.dealEvents, 'sxg:events:deal');
  assert.equal(STORAGE_KEYS.searchHistory, 'sxg:search-history');
  assert.equal(RANK_LIMIT, 10);
  assert.deepEqual(RANK_WINDOW_LABELS, { day: '日榜', week: '周榜' });
});

await itAsync('存储被塞入非法 JSON → 清理该键并降级，不抛异常', async () => {
  fakeLocal.setItem('sxg:ui', '{ 这不是合法 JSON');
  const value = localStore.get('sxg:ui', { fallback: true });
  assert.deepEqual(value, { fallback: true });
  assert.equal(localStore.degraded, true);
  assert.equal(fakeLocal.getItem('sxg:ui'), null, '非法内容应被清理');
  assert.equal(localStore.get('sxg:meta', null).schemaVersion, SCHEMA_VERSION, '其他键不受影响');
  localStore.set('sxg:ui', { lastRoute: '#/' });
  assert.deepEqual(localStore.get('sxg:ui', null), { lastRoute: '#/' });
});

await itAsync('存储不可用（无 localStorage）时自动降级为内存，功能不中断', async () => {
  const memoryStore = localStore.useMemoryOnly();
  memoryStore.set('probe', { ok: 1 });
  assert.deepEqual(memoryStore.get('probe', null), { ok: 1 });
  assert.equal(memoryStore.persistent, false);
  assert.deepEqual(memoryStore.get('nothing', 'fallback'), 'fallback');
});

/* ============ QA-CR02-01 回归：版本升级不得清空真实用户（质检员 I 发现） ============ */

await itAsync('QA-CR02-01 回归：SCHEMA_VERSION 升级只补演示账号，绝不覆盖真实用户', async () => {
  const mockMod = await import('../src/js/api/mock-api.js');
  const realUser = {
    id: 'u-13700001111', phone: '13700001111', nickname: '真实用户', email: '',
    passwordHash: 'h', salt: 's', profileCompleted: true, createdAt: 1, lastLoginAt: 1, loginCount: 1,
  };
  const cartLine = { productId: 'p-1013', qty: 1, specId: 'std', selected: true };
  localStore.set(STORAGE_KEYS.users, [realUser]);
  localStore.set(storageKey.cart('u-13700001111'), [cartLine]);
  localStore.set(STORAGE_KEYS.meta, { schemaVersion: 2, seededAt: 1, appVersion: 'v1.0.0' });

  mockMod.bootstrap();

  const users = localStore.get(STORAGE_KEYS.users, []);
  assert.ok(
    users.some((u) => u && u.phone === '13700001111'),
    '真实注册用户必须被保留（修复前 writeDemoAccounts() 会整表覆盖，只留两个演示账号）',
  );
  assert.ok(users.some((u) => u && u.phone === '13800138000'), '演示账号 13800138000 必须被补齐');
  assert.ok(users.some((u) => u && u.phone === '13900139000'), '演示账号 13900139000 必须被补齐');
  assert.ok(users.some((u) => u && u.phone === '13700137000'), '生产经理演示账号 13700137000 必须被补齐（CR-04）');
  assert.equal(users.length, 4, '应为 1 个真实用户 + 3 个演示账号');
  assert.equal(localStore.get(STORAGE_KEYS.meta, {}).schemaVersion, SCHEMA_VERSION, 'meta 应升级到当前版本');
  assert.deepEqual(
    localStore.get(storageKey.cart('u-13700001111'), null),
    [cartLine],
    '真实用户的购物车不得因升级变成孤儿数据',
  );
});

console.warn = warnBackup;

/* ============================ 汇总 ============================ */

console.log('\n' + '═'.repeat(64));
if (failures.length === 0) {
  console.log('全部通过：' + passed + ' 项断言，0 失败');
  console.log('═'.repeat(64));
  process.exit(0);
} else {
  console.log('失败 ' + failures.length + ' 项 / 共 ' + (passed + failures.length) + ' 项：');
  for (const failure of failures) {
    console.log('  [' + failure.section + '] ' + failure.title);
    console.log('      ' + failure.message);
  }
  console.log('═'.repeat(64));
  process.exit(1);
}
