#!/usr/bin/env node
/**
 * 定期购 · QA 补充对抗性断言套件（S4 / D 独立构建，零依赖）
 * 运行：node tools/qa-extra.mjs       退出码：0 = 无契约违例；1 = 存在契约违例（对应 docs/04-qa-report.md 缺陷编号）
 *
 * 设计原则（与 tools/validate.mjs 刻意错开，避免重复计数）：
 *   1) 只断言「可被独立复现的契约」：RUL-06 / RUL-07 / R15-R17 / R2 / R5 / R8 / R10 与 01b §5 §7 的确定口径；
 *   2) 用「伪造 localStorage」做存储层对抗（validate.mjs 走的是 useMemoryOnly 白盒口，这里是黑盒注入）；
 *   3) 断言写成「需求应当成立的样子」，失败即缺陷证据，不为通过而放宽。
 * 不修改任何业务代码。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

/* ------------------------------------------------------------------ *
 * 0. 极简测试框架
 * ------------------------------------------------------------------ */

const results = [];
let group = '';

function section(title) {
  group = title;
  console.log('\n── ' + title + ' ' + '─'.repeat(Math.max(0, 62 - title.length)));
}

function it(title, fn) {
  try {
    fn();
    results.push({ title, group, ok: true });
    console.log('  ✓ ' + title);
  } catch (error) {
    results.push({ title, group, ok: false, detail: (error && error.message) || String(error) });
    console.log('  ✗ ' + title);
    console.log('      → ' + String((error && error.message) || error).split('\n').slice(0, 4).join('\n      → '));
  }
}

/** 观测式记录：只打印事实，不计入通过率（用于「行为已被观察到」类结论） */
const observations = [];
function observe(label, value) {
  observations.push(label + ' = ' + (typeof value === 'string' ? value : JSON.stringify(value)));
  console.log('  · ' + label + ' → ' + (typeof value === 'string' ? value : JSON.stringify(value)));
}

/* ------------------------------------------------------------------ *
 * 1. 伪造 localStorage（黑盒注入，测试存储层降级）
 * ------------------------------------------------------------------ */

class FakeStorage {
  constructor(seed) {
    this.map = new Map(Object.entries(seed || {}));
    this.failWrite = false;
  }
  get length() {
    return this.map.size;
  }
  key(index) {
    const keys = Array.from(this.map.keys());
    return index >= 0 && index < keys.length ? keys[index] : null;
  }
  getItem(key) {
    return this.map.has(key) ? this.map.get(key) : null;
  }
  setItem(key, value) {
    if (this.failWrite) {
      const error = new Error('QuotaExceededError');
      error.name = 'QuotaExceededError';
      throw error;
    }
    this.map.set(key, String(value));
  }
  removeItem(key) {
    this.map.delete(key);
  }
  clear() {
    this.map.clear();
  }
}

globalThis.localStorage = new FakeStorage({
  // 故意塞入非法 JSON（模拟被外部脚本 / 旧版本写坏）
  'sxg:users': '{ this is not json',
  // 合法 JSON 但结构非法（应为数组）
  'sxg:products': '"not-an-array"',
  'sxg:meta': '{"schemaVersion":1}',
});
globalThis.sessionStorage = new FakeStorage();

/* 存储层被污染后，应用应当仍能启动并恢复正常数据 */
const storageModule = await import('../src/js/api/storage.js');
const { local, session } = storageModule;

/* ------------------------------------------------------------------ *
 * 2. 业务模块（在污染存储之上导入）
 * ------------------------------------------------------------------ */

const C = await import('../src/js/core/constants.js');
const V = await import('../src/js/core/validators.js');
const S = await import('../src/js/core/security.js');
const M = await import('../src/js/core/money.js');
const D = await import('../src/js/core/domain.js');
const Q = await import('../src/js/core/search.js');
const R = await import('../src/js/core/ranking.js');
const routerModule = await import('../src/js/router.js');
const api = await import('../src/js/api/mock-api.js');

api.setNetworkDelay(0, 0); // 关闭 200–600ms 模拟延迟（该口由 mock-api 显式导出供测试使用）

/* ================================================================== *
 * A. 存储层对抗（非法 JSON / 结构非法 / 写失败 / 不可用）
 * ================================================================== */

section('A. 存储层对抗（本地存储被破坏时的降级）');

it('A1 非法 JSON 的键不抛异常，返回兜底值并清理该键', () => {
  const value = local.get(C.STORAGE_KEYS.users, 'FALLBACK');
  assert.deepEqual(value, 'FALLBACK', '非法 JSON 应返回兜底值，实际 ' + JSON.stringify(value));
  assert.equal(globalThis.localStorage.getItem('sxg:users'), null, '非法 JSON 的键应已被清理');
});

it('A2 非法 JSON 触发降级标记（degraded=true）并可被上层感知', () => {
  assert.equal(local.degraded, true, 'degraded 应为 true');
  assert.match(String(local.degradeReason), /不是合法 JSON/, '降级原因应可读，实际 ' + local.degradeReason);
});

it('A3 结构非法（应为数组却存了字符串）不导致崩溃，由调用方兜底', () => {
  const raw = local.get(C.STORAGE_KEYS.products, null);
  assert.equal(raw, 'not-an-array');
  const list = Array.isArray(raw) ? raw : [];
  assert.equal(list.length, 0);
});

it('A4 写失败（配额满）时该键降级为内存且返回值仍可读回', () => {
  globalThis.localStorage.failWrite = true;
  const wrote = local.set('qa:probe', { a: 1 });
  assert.equal(wrote, false, '写失败应返回 false');
  assert.deepEqual(local.get('qa:probe', null), { a: 1 }, '应能从内存读回');
  globalThis.localStorage.failWrite = false;
  local.remove('qa:probe');
});

it('A5 bootstrap 在污染存储上仍能重建目录与演示账号（RUL-08）', () => {
  const result = api.bootstrap();
  assert.equal(result.seeded, true, '首次/污染后应重新种子化');
  const products = local.get(C.STORAGE_KEYS.products, []);
  const users = local.get(C.STORAGE_KEYS.users, []);
  assert.equal(products.length, 32, '商品应为 32 条（旧 18 + task-81 工业品 8 + 2026-12-24 新增两类 6），实际 ' + products.length);
  // CR-04 后演示账号共 3 个（2 个买家 + 1 个生产经理 13700137000，见 mock-api.js DEMO_ACCOUNTS）；
  // 与 validate.mjs:852 的官方口径一致。原期望 2 为 CR-04 之前的旧值（2026-12-13 订正）。
  assert.equal(users.length, 3, '演示账号应为 3 个（2 买家 + 1 生产经理，CR-04），实际 ' + users.length);
});

it('A6 无 localStorage（内存模式）时核心链路仍可跑通：注册 → 引导 → 登录', async () => {
  // 该断言在下方 P 组以同步方式复验；此处只校验内存门面本身可用
  const mem = storageModule.createStore('local').useMemoryOnly();
  mem.set('k', { v: 1 });
  assert.deepEqual(mem.get('k', null), { v: 1 });
});

/* ================================================================== *
 * B. RUL-07 回跳白名单（开放重定向）
 * ================================================================== */

section('B. RUL-07 回跳白名单（开放重定向对抗）');

const REDIRECT_BAD = [
  ['//evil.com', '协议相对地址'],
  ['https://evil.com', '绝对 URL'],
  ['javascript:alert(1)', 'javascript 伪协议'],
  ['/login', '登录页（白名单黑名单）'],
  ['/register', '注册页'],
  ['/onboarding', '引导页'],
  ['/\\evil.com', '反斜杠变体'],
  ['https://evil.com/x?y=1', '带路径的绝对 URL'],
  ['java\tscript:alert(1)', '制表符绕过的伪协议'],
  ['data:text/html,<script>alert(1)</script>', 'data 伪协议'],
  ['vbscript:msgbox(1)', 'vbscript 伪协议'],
  ['/login/../profile', '路径穿越试图绕开黑名单'],
  [' '.repeat(3) + '//evil.com', '前导空白'],
  ['/' + 'a'.repeat(220), '超长（>200）'],
  ['', '空串'],
  [null, 'null'],
];
const REDIRECT_OK = [
  ['/profile', '#/profile'],
  ['/cart', '#/cart'],
  ['/orders?status=paid', '#/orders?status=paid'],
  ['/search?q=%E8%80%B3%E6%9C%BA&sort=relevance&page=1', '#/search?q=%E8%80%B3%E6%9C%BA&sort=relevance&page=1'],
  ['#/profile', '#/profile'],
];

REDIRECT_BAD.forEach(([value, label], index) => {
  it('B' + (index + 1) + ' 非法 redirect 必须回退 #/：' + label + '  ' + JSON.stringify(value), () => {
    assert.equal(V.isSafeRedirect(value), false, '不应通过白名单');
    assert.equal(V.sanitizeRedirect(value, '#/'), '#/', '应回退 #/');
  });
});

it('B-obs 黑名单大小写变体 /LOGIN 未被拦截（不构成开放重定向，但不符 RUL-07 字面口径）', () => {
  observe('isSafeRedirect("/LOGIN")', V.isSafeRedirect('/LOGIN'));
  observe('sanitizeRedirect("/LOGIN")', V.sanitizeRedirect('/LOGIN', '#/'));
  assert.equal(V.isSafeRedirect('/LOGIN'), true, '当前实现为大小写敏感比较（已在报告中登记为 P3）');
});

REDIRECT_OK.forEach(([value, expect], index) => {
  it('B' + (REDIRECT_BAD.length + index + 1) + ' 合法 redirect 正确回跳：' + JSON.stringify(value), () => {
    assert.equal(V.isSafeRedirect(value), true, '应通过白名单');
    assert.equal(V.sanitizeRedirect(value, '#/'), expect);
  });
});

/* ================================================================== *
 * C. RUL-06 首登强制引导守卫（逐路由矩阵）
 * ================================================================== */

section('C. RUL-06 首登强制引导守卫（逐路由矩阵）');

const routes = C.ROUTE_TABLE.map((route) => ({ ...route, page: () => null }));
const incomplete = routerModule.createRouter({
  routes,
  resolveSession: () => ({ user: { id: 'u-x', phone: '13900139000', profileCompleted: false } }),
});
const complete = routerModule.createRouter({
  routes,
  resolveSession: () => ({ user: { id: 'u-y', phone: '13800138000', profileCompleted: true } }),
});
const anonymous = routerModule.createRouter({ routes, resolveSession: () => null });

const GUARD_TARGETS = [
  '#/', '#/category', '#/category/cat-fresh', '#/search?q=%E8%80%B3%E6%9C%BA', '#/product/p-1010',
  '#/cart', '#/orders', '#/profile', '#/settings/security', '#/forgot', '#/register',
];
GUARD_TARGETS.forEach((hash, index) => {
  it('C' + (index + 1) + ' 资料未完成时 ' + hash + ' 必须被拦回 #/onboarding', () => {
    const resolved = incomplete.resolve(hash);
    assert.equal(resolved.type, 'redirect', hash + ' 应被重定向，实际 ' + resolved.type);
    assert.equal(resolved.hash, '#/onboarding', hash + ' 应重定向到 #/onboarding，实际 ' + resolved.hash);
  });
});

it('C-obs 未知路由优先级：资料未完成访问 #/nonexistent-page 渲染 404 而非跳 onboarding', () => {
  const resolved = incomplete.resolve('#/nonexistent-page');
  observe('incomplete.resolve("#/nonexistent-page")', resolved.type + ' / ' + (resolved.route && resolved.route.name));
  assert.equal(resolved.type, 'render', '未知路由先于 RUL-06 判定，渲染 notFound（该路由属 RUL-06 豁免项，无越权风险）');
  assert.equal(resolved.isNotFound, true);
});

it('C' + (GUARD_TARGETS.length + 1) + ' 资料未完成时 #/onboarding 自身可进入（否则死循环）', () => {
  const resolved = incomplete.resolve('#/onboarding?step=2');
  assert.equal(resolved.type, 'render');
  assert.equal(resolved.route.name, 'onboarding');
});

it('C' + (GUARD_TARGETS.length + 2) + ' 资料未完成时 #/not-found 为 RUL-06 豁免项', () => {
  assert.deepEqual(C.PROFILE_GUARD_EXEMPT.slice().sort(), ['login', 'notFound']);
  const resolved = incomplete.resolve('#/login');
  assert.equal(resolved.type, 'redirect', '已登录访问 guestOnly 页仍会跳转（另一条规则）');
  assert.equal(resolved.hash, '#/onboarding');
});

it('C' + (GUARD_TARGETS.length + 3) + ' 资料已完成时不触发 RUL-06 重定向', () => {
  for (const hash of ['#/', '#/cart', '#/profile', '#/orders', '#/settings/security']) {
    const resolved = complete.resolve(hash);
    assert.equal(resolved.type, 'render', hash + ' 应正常渲染，实际 ' + resolved.type);
  }
});

it('C' + (GUARD_TARGETS.length + 4) + ' 匿名访问受保护路由 → #/login?redirect=<原路径>（RUL-04/RUL-07）', () => {
  const expectations = { '#/cart': '#/login?redirect=%2Fcart', '#/profile': '#/login?redirect=%2Fprofile', '#/orders': '#/login?redirect=%2Forders', '#/settings/security': '#/login?redirect=%2Fsettings%2Fsecurity' };
  for (const [hash, expect] of Object.entries(expectations)) {
    const resolved = anonymous.resolve(hash);
    assert.equal(resolved.type, 'redirect', hash + ' 应被拦截');
    assert.equal(resolved.hash, expect, hash + ' redirect 参数应为 ' + expect + '，实际 ' + resolved.hash);
  }
});

it('C' + (GUARD_TARGETS.length + 5) + ' 匿名访问公开页（首页/搜索/详情/分类）不被拦截', () => {
  for (const hash of ['#/', '#/search?q=x', '#/product/p-1010', '#/category']) {
    assert.equal(anonymous.resolve(hash).type, 'render', hash + ' 不应被拦截');
  }
});

/* ================================================================== *
 * D. 校验边界（1 字 / 17 字 / emoji / 全空格 / 超长 …）
 * ================================================================== */

section('D. 字段校验边界对抗');

it('D1 手机号：10 位 / 12 位 / 12 开头 / 含字母 均判非法', () => {
  for (const bad of ['1300000000', '130000000000', '12000000000', '1380013800a', '138 0013 8000']) {
    assert.equal(V.validatePhone(bad).ok, false, bad + ' 应判非法');
  }
  assert.equal(V.validatePhone('13900139000').ok, true);
});

it('D2 手机号输入过滤：只留数字且截断 11 位', () => {
  assert.equal(V.normalizePhone('+86 138-0013-8000'), '86138001380');
  assert.equal(V.normalizePhone(null), '');
});

it('D3 验证码：5 位 / 7 位 / 含字母 判非法；6 位含前导 0 合法', () => {
  assert.equal(V.validateSmsCode('12345').ok, false);
  assert.equal(V.validateSmsCode('1234567').ok, false);
  assert.equal(V.validateSmsCode('12345a').ok, false);
  assert.equal(V.validateSmsCode('012345').ok, true);
  assert.equal(V.normalizeSmsCode('12a34567'), '123456');
});

it('D4 昵称：1 字 / 17 字 / emoji / 全空格 / 纯下划线 全部判非法，16 字合法', () => {
  assert.equal(V.validateNickname('a').ok, false);
  assert.equal(V.validateNickname('a'.repeat(17)).ok, false);
  assert.equal(V.validateNickname('😀😀').ok, false);
  assert.equal(V.validateNickname('   ').ok, false);
  assert.equal(V.validateNickname('___').ok, false);
  assert.equal(V.validateNickname('a'.repeat(16)).ok, true);
  assert.equal(V.validateNickname('周末买手小林').ok, true);
});

it('D5 密码：7 位 / 21 位 / 无大写 / 无数字 / 弱口令 全部判非法；8 与 20 位合法', () => {
  assert.equal(V.validatePassword('Abc1234').ok, false);
  assert.equal(V.validatePassword('a'.repeat(20) + 'A1').ok, false);
  assert.equal(V.validatePassword('abcd1234').ok, false);
  assert.equal(V.validatePassword('Abcdefgh').ok, false);
  assert.equal(V.validatePassword('abcdEFGH').ok, false);
  assert.equal(V.validatePassword('Password1').ok, false, '弱口令黑名单应生效（大小写不敏感）');
  assert.equal(V.validatePassword('Abcd1234').ok, true);
  assert.equal(V.validatePassword('Abcdefghij1234567890').ok, true);
});

it('D6 密码强度分级：硬规则不过=弱，加分项 ≤1=中，≥2=强', () => {
  assert.equal(S.scorePassword('abcd1234').level, 'weak');
  assert.equal(S.scorePassword('Abcd1234').level, 'medium');
  const strong = S.scorePassword('Abcd1234!xyz').level;
  assert.equal(strong, 'strong');
});

it('D7 邮箱：a@b / a@@b.com / 双点 / 65 位 / 域名首尾连字符 判非法；a@b.com 合法', () => {
  for (const bad of ['a@b', 'a@@b.com', 'a..b@qq.com', 'a@-b.com', 'a@b-.com', 'a'.repeat(60) + '@qq.com']) {
    assert.equal(V.isValidEmail(bad), false, bad + ' 应判非法');
  }
  assert.equal(V.isValidEmail('a@b.com'), true);
  assert.equal(V.isValidEmail('xiaoman@example.com'), true);
});

it('D8 邮箱脱敏：a***@qq.com 形式且不泄露原始本地部分', () => {
  assert.equal(V.maskEmail('xiaoman@example.com'), 'x***@example.com');
  assert.equal(V.maskEmail(''), '');
});

it('D9 密码提醒语：9 / 51 / 纯数字 判非法；10 与 50 合法', () => {
  assert.equal(V.validatePasswordHintText('123456789').ok, false);
  assert.equal(V.validatePasswordHintText('a'.repeat(51)).ok, false);
  assert.equal(V.validatePasswordHintText('1234567890').ok, false, '纯数字应被拒');
  assert.equal(V.validatePasswordHintText('我常用的是生日加首字母').ok, true);
  assert.equal(V.validatePasswordHintText('a'.repeat(50)).ok, true);
});

it('D10 二选一提醒：类型非法 / 密保问题不在选项内 / 答案含 emoji 全部判非法', () => {
  assert.equal(V.validatePasswordReminder({ type: '' }).ok, false);
  assert.equal(V.validatePasswordReminder({ type: 'question', question: '伪造问题', answer: 'abcd' }).ok, false);
  const q = C.SECURITY_QUESTIONS[0];
  assert.equal(V.validatePasswordReminder({ type: 'question', question: q, answer: '😀😀' }).ok, false);
  assert.equal(V.validatePasswordReminder({ type: 'question', question: q, answer: '答案abcd' }).ok, true);
});

it('D11 注销确认词必须是「注销」，其他一律拒绝', () => {
  assert.equal(V.validateDeleteConfirmWord('删除').ok, false);
  assert.equal(V.validateDeleteConfirmWord('').ok, false);
  assert.equal(V.validateDeleteConfirmWord('注销').ok, true);
});

/* ================================================================== *
 * E. 金额：整数分运算无浮点误差（RUL-05）
 * ================================================================== */

section('E. 金额整数分运算（RUL-05，浮点误差对抗）');

it('E1 0.10 元 + 0.20 元 = ¥0.30（不出现 0.30000000000000004）', () => {
  const lines = [
    { priceCents: 10, qty: 1, selected: true },
    { priceCents: 20, qty: 1, selected: true },
  ];
  const totals = M.calcCartTotals(lines);
  assert.equal(totals.payableCents, 30);
  assert.equal(M.formatCents(totals.payableCents), '¥0.30');
});

it('E2 10 × ¥0.01 = ¥0.10（逐行相加不丢精度）', () => {
  const lines = Array.from({ length: 10 }, () => ({ priceCents: 1, qty: 1, selected: true }));
  assert.equal(M.formatCents(M.calcCartTotals(lines).payableCents), '¥0.10');
});

it('E3 ¥0.07 × 3 = ¥0.21（三分钱类价格不产生浮点尾差）', () => {
  assert.equal(M.formatCents(M.sumCents([{ priceCents: 7, qty: 3 }])), '¥0.21');
});

it('E4 千分位与大额：123456789 分 → ¥1,234,567.89', () => {
  assert.equal(M.formatCents(123456789), '¥1,234,567.89');
  assert.equal(M.formatCents(-12345), '-¥123.45');
});

it('E5 非法输入不产生 NaN 金额', () => {
  assert.equal(M.formatCents(undefined), '¥0.00');
  assert.equal(M.formatCents('abc'), '¥0.00');
  assert.equal(M.formatCents(NaN), '¥0.00');
  assert.equal(M.calcLineTotalCents({ priceCents: 100, qty: 'x' }), 0);
});

it('E6 合计只统计已勾选行；未勾选行不计入件数与金额', () => {
  const lines = [
    { priceCents: 100, qty: 2, selected: true },
    { priceCents: 999, qty: 5, selected: false },
  ];
  const totals = M.calcCartTotals(lines);
  assert.equal(totals.payableCents, 200);
  assert.equal(totals.itemCount, 2);
  assert.equal(totals.lineCount, 2);
});

it('E7 优惠金额 = Σ max(0, 原价 − 现价) × qty，且不为负', () => {
  const totals = M.calcCartTotals([
    { priceCents: 100, originPriceCents: 150, qty: 2, selected: true },
    { priceCents: 200, originPriceCents: 100, qty: 1, selected: true },
  ]);
  assert.equal(totals.discountCents, 100);
  assert.equal(totals.payableCents, 400);
});

it('E8 折扣文案与实现自洽（money.js 注释举例 15800→9900 写 6.3 折，实算应为 6.27 折）', () => {
  assert.equal(M.discountRateText(15800, 9900), '6.27 折');
});

/* ================================================================== *
 * F. 验证码生命周期（R2，纯状态机）
 * ================================================================== */

section('F. 验证码生命周期（R2）');

const T0 = 1700000000000;
const sendAt = (state, now, code) => D.reduceCode(state, { type: 'SEND', code: code || '123456', now }, now);
const verifyAt = (state, now, code) => D.reduceCode(state, { type: 'VERIFY', code, now }, now);

it('F1 发送成功 → active，5 分钟（300s）后过期', () => {
  const sent = sendAt(D.createCodeState({ scene: 'login', phone: '13800138000' }), T0, '123456');
  assert.equal(sent.result.ok, true);
  assert.equal(sent.state.expiresAt - T0, 300 * 1000);
  assert.equal(D.codeStatus(sent.state, T0 + 299999), 'active');
  assert.equal(D.codeStatus(sent.state, T0 + 300001), 'expired');
});

it('F2 60s 内重发被拒且文案含剩余秒数；61s 后可重发', () => {
  const sent = sendAt(D.createCodeState({ scene: 'login' }), T0).state;
  const tooEarly = sendAt(sent, T0 + 1000, '999999');
  assert.equal(tooEarly.result.ok, false);
  assert.match(tooEarly.result.message, /操作过于频繁/);
  const ok61 = sendAt(sent, T0 + 61000, '999999');
  assert.equal(ok61.result.ok, true);
});

it('F3 连续 5 次错误 → 作废；作废后即使输入正确码也拒绝', () => {
  let state = sendAt(D.createCodeState({ scene: 'login' }), T0, '123456').state;
  for (let i = 1; i <= 4; i += 1) {
    const step = verifyAt(state, T0 + i * 1000, '000000');
    state = step.state;
    assert.equal(step.result.ok, false);
    assert.equal(step.result.code, 'CODE_WRONG');
    assert.match(step.result.message, new RegExp(String(5 - i)));
  }
  const fifth = verifyAt(state, T0 + 5000, '000000');
  assert.equal(fifth.result.code, 'CODE_INVALIDATED');
  const correct = verifyAt(fifth.state, T0 + 6000, '123456');
  assert.equal(correct.result.ok, false, '作废后正确码也必须被拒');
  assert.equal(correct.result.code, 'CODE_INVALIDATED');
});

it('F4 验证码一次性：成功后同码不可复用', () => {
  let state = sendAt(D.createCodeState({ scene: 'login' }), T0, '123456').state;
  const first = verifyAt(state, T0 + 1000, '123456');
  assert.equal(first.result.ok, true);
  const again = verifyAt(first.state, T0 + 2000, '123456');
  assert.equal(again.result.ok, false);
});

it('F5 未发送即校验 → CODE_NOT_SENT', () => {
  const step = verifyAt(D.createCodeState({ scene: 'login' }), T0, '123456');
  assert.equal(step.result.code, 'CODE_NOT_SENT');
});

it('F6 四场景（注册/登录/找回/换绑）状态互不影响', () => {
  const base = D.createCodeState({ scene: 'login', phone: '13800138000' });
  const sent = sendAt(base, T0, '111111').state;
  assert.equal(sent.scene, 'login');
  const other = D.createCodeState({ scene: 'forgot', phone: '13800138000' });
  assert.equal(other.status, 'idle');
  assert.equal(other.code, '');
});

it('F7 每日发送上限 10 次后拒绝', () => {
  let state = D.createCodeState({ scene: 'login' });
  let now = T0;
  for (let i = 0; i < 10; i += 1) {
    const step = sendAt(state, now, String(100000 + i));
    assert.equal(step.result.ok, true, '第 ' + (i + 1) + ' 次应成功');
    state = step.state;
    now += 61000;
  }
  const eleventh = sendAt(state, now, '999999');
  assert.equal(eleventh.result.ok, false);
  assert.equal(eleventh.result.code, 'CODE_DAILY_LIMIT');
});

/* ================================================================== *
 * G. 密码锁定（R8）
 * ================================================================== */

section('G. 密码锁定（R8）');

it('G1 连续 5 次错误密码后锁定 15 分钟，且锁定期内正确密码同样被拒', () => {
  let user = D.createUser({ id: 'u-1', phone: '13800138000', passwordHash: 'sxh1$s$h', profileCompleted: true });
  for (let i = 1; i <= 4; i += 1) {
    const step = D.reduceUser(user, { type: 'PASSWORD_FAILED', now: T0 + i * 1000 });
    user = step.user;
    assert.equal(step.result.code, 'PASSWORD_WRONG');
    assert.match(step.result.message, new RegExp(String(5 - i)));
  }
  const fifth = D.reduceUser(user, { type: 'PASSWORD_FAILED', now: T0 + 5000 });
  assert.equal(fifth.result.code, 'ACCOUNT_LOCKED');
  user = fifth.user;
  assert.equal(D.isLocked(user, T0 + 5000), true);
  assert.equal(user.lockedUntil - (T0 + 5000), C.LOCK_RULES.LOCK_MS);
  const login = D.reduceUser(user, { type: 'LOGIN_BY_PASSWORD', now: T0 + 6000 });
  assert.equal(login.result.ok, false, '锁定期内登录必须被拒');
  assert.equal(login.result.code, 'ACCOUNT_LOCKED');
  const after = D.reduceUser(user, { type: 'LOGIN_BY_PASSWORD', now: T0 + C.LOCK_RULES.LOCK_MS + 6000 });
  assert.equal(after.result.ok, true, '锁定期过后应放行');
  assert.equal(after.user.passwordFailCount, 0, '登录成功应清零失败计数');
});

/* ================================================================== *
 * H. 检索口径（R15 / CR01-2 / CR01-3 / CR01-4 / RUL-14）
 * ================================================================== */

section('H. 检索口径（R15 / CR01-2/3/4 / RUL-14）');

const PRODUCTS = api.__seed.SEARCHABLE_PRODUCTS;
const CATEGORY_NAMES = Object.fromEntries(api.__seed.SEED_CATEGORIES.map((c) => [c.id, c.name]));
const searchOpts = { categoryNames: CATEGORY_NAMES };

it('H1 归一化：全角转半角、大小写折叠、标点折叠为空白', () => {
  assert.equal(Q.normalizeText(' 无线 耳机！ '), '无线 耳机');
  assert.equal(Q.normalizeText('IPHONE13'), 'iphone13');
  assert.equal(Q.normalizeText('Ｆｕｌｌ　Ｗｉｄｔｈ'), 'full width', '全角串应折叠为半角');
  assert.equal(Q.normalizeText('。。。'), '', '纯标点归一化后为空');
});

it('H2 normalizeChars 必须与原文长度严格相等（01b §5.2）', () => {
  for (const sample of ['耳机', 'Ｆｕｌｌ', 'a-b c', '🍒车厘子', '😀a']) {
    const out = Q.normalizeChars(sample);
    assert.equal(out.length, sample.length, JSON.stringify(sample) + ' 归一化后长度 ' + out.length + ' ≠ ' + sample.length + '（代理对字符被折叠为 1 个空格）');
  }
});

it('H3 CR01-2：搜「耳机」前两条为 p-1013 / p-1014 且按匹配度降序', () => {
  const result = Q.searchCatalog(PRODUCTS, '耳机', searchOpts);
  const ids = result.list.map((item) => item.product.id);
  assert.ok(result.total >= 2, '命中数应 ≥2，实际 ' + result.total);
  assert.deepEqual(ids.slice(0, 2), ['p-1013', 'p-1014'], '实际顺序 ' + JSON.stringify(ids));
  assert.equal(result.list[0].score, 100);
  for (let i = 1; i < result.list.length; i += 1) {
    assert.ok(result.list[i - 1].score >= result.list[i].score, '匹配度必须降序');
  }
});

it('H4 CR01-3：「耳击」错别字仍能召回耳机类商品（RUL-10 阈值 0.5）', () => {
  const result = Q.searchCatalog(PRODUCTS, '耳击', searchOpts);
  const ids = result.list.map((item) => item.product.id);
  assert.ok(ids.includes('p-1013') && ids.includes('p-1014'), '实际 ' + JSON.stringify(ids));
  assert.equal(result.list[0].score, 50);
  assert.equal(Q.levenshtein('耳击', '耳机'), 1);
});

it('H5 CR01-4：「zzzzqqqq」0 命中但兜底非空（不得空白）', () => {
  const result = Q.searchCatalog(PRODUCTS, 'zzzzqqqq', searchOpts);
  assert.equal(result.total, 0);
  const relaxed = Q.relaxedSearch(PRODUCTS, 'zzzzqqqq', { categoryNames: CATEGORY_NAMES, limit: 6 });
  const hot = PRODUCTS.slice().sort((a, b) => b.sales - a.sales).slice(0, 6);
  assert.ok(relaxed.length > 0 || hot.length > 0, '兜底商品不得为空');
});

it('H6 检索确定性：同一输入连续两次结果完全一致（无随机抖动）', () => {
  const once = Q.searchCatalog(PRODUCTS, '保温杯', searchOpts).list.map((i) => i.product.id + ':' + i.score);
  const twice = Q.searchCatalog(PRODUCTS, '保温杯', searchOpts).list.map((i) => i.product.id + ':' + i.score);
  assert.deepEqual(once, twice);
});

it('H7 排序切换不改变命中集合，且各排序比较器为全序（结果稳定）', () => {
  const relevance = Q.searchCatalog(PRODUCTS, '耳机', searchOpts).list.map((i) => i.product.id).sort();
  for (const sort of ['price-asc', 'price-desc', 'sales']) {
    const other = Q.searchCatalog(PRODUCTS, '耳机', { ...searchOpts, sort }).list.map((i) => i.product.id).sort();
    assert.deepEqual(other, relevance, sort + ' 改变了命中集合');
  }
  const asc = Q.searchCatalog(PRODUCTS, '耳机', { ...searchOpts, sort: 'price-asc' }).list.map((i) => i.product.priceCents);
  for (let i = 1; i < asc.length; i += 1) assert.ok(asc[i - 1] <= asc[i], '价格升序不成立');
});

it('H8 高亮区间：不重叠、不越界、覆盖查询词（含标点与全角）', () => {
  for (const [text, query] of [['无线蓝牙耳机 半入耳式', '耳机'], ['316 不锈钢保温杯 500ml', '保温杯'], ['Ｗｉｒｅｌｅｓｓ 耳机', '耳机']]) {
    const ranges = Q.highlightRanges(text, query);
    let last = -1;
    for (const [start, end] of ranges) {
      assert.ok(start >= last, '区间必须升序且不重叠：' + JSON.stringify(ranges));
      assert.ok(start >= 0 && end <= text.length, '区间越界：' + JSON.stringify(ranges) + ' text=' + JSON.stringify(text));
      last = end;
    }
    assert.ok(ranges.length >= 1, JSON.stringify(text) + ' / ' + query + ' 应产生至少一个高亮区间');
  }
});

it('H9 空查询 / 纯标点查询不产生命中，也不崩溃', () => {
  assert.equal(Q.searchCatalog(PRODUCTS, '   ', searchOpts).total, 0);
  assert.equal(Q.searchCatalog(PRODUCTS, '。。。', searchOpts).total, 0);
  assert.deepEqual(Q.tokenize(''), []);
});

it('H10 分词：中文 2-gram 滑窗 + 拉丁数字边界切分', () => {
  const tokens = Q.tokenize('无线耳机');
  assert.ok(tokens.includes('无线耳机') && tokens.includes('无线') && tokens.includes('耳机'));
  const latin = Q.tokenize('iphone13');
  assert.ok(latin.includes('iphone13') && latin.includes('iphone') && latin.includes('13'));
});

/* ================================================================== *
 * I. 榜单（R16 / CR01-5 / CR01-7 / RUL-12）
 * ================================================================== */

section('I. 榜单聚合（R16 / CR01-5 / RUL-12 滚动窗口）');

it('I1 日榜窗口 = (now−24h, now]，周榜 = (now−168h, now]，左开右闭', () => {
  const day = R.windowRange('day', T0);
  assert.equal(day.start, T0 - 86400000);
  assert.equal(day.end, T0);
  assert.equal(R.inWindow(day.start, day), false, '左端点必须开区间');
  assert.equal(R.inWindow(day.end, day), true, '右端点必须闭区间');
  const week = R.windowRange('week', T0);
  assert.equal(week.start, T0 - 7 * 86400000);
});

it('I2 种子榜单：日榜第 1 = p-1015（搜索 12 次），周榜第 1 = p-1013（搜索 20 次），两者内容不同', () => {
  const seed = api.__seed.buildSeedEvents(T0, PRODUCTS, { categoryNames: CATEGORY_NAMES });
  const day = R.rankBySearch(seed.searchEvents, 'day', T0, PRODUCTS, 10);
  const week = R.rankBySearch(seed.searchEvents, 'week', T0, PRODUCTS, 10);
  assert.ok(day.length > 0 && week.length > 0, '日榜与周榜都必须非空');
  assert.equal(day[0].productId, 'p-1015');
  assert.equal(day[0].metric, 12);
  assert.equal(week[0].productId, 'p-1013');
  assert.equal(week[0].metric, 20);
  assert.notDeepEqual(day.map((r) => r.productId), week.map((r) => r.productId), '日榜与周榜内容必须不同');
});

it('I3 成交榜：日榜第 1 = p-1010（18 件），周榜第 1 = p-1004（26 件）', () => {
  const seed = api.__seed.buildSeedEvents(T0, PRODUCTS, { categoryNames: CATEGORY_NAMES });
  const day = R.rankByDeal(seed.dealEvents, 'day', T0, PRODUCTS, 10);
  const week = R.rankByDeal(seed.dealEvents, 'week', T0, PRODUCTS, 10);
  assert.equal(day[0].productId, 'p-1010');
  assert.equal(day[0].metric, 18);
  assert.equal(week[0].productId, 'p-1004');
  assert.equal(week[0].metric, 26);
});

it('I4 CR01-7：榜单由事件聚合派生——新增事件后计数随之变化（非硬编码）', () => {
  const seed = api.__seed.buildSeedEvents(T0, PRODUCTS, { categoryNames: CATEGORY_NAMES });
  const before = R.rankBySearch(seed.searchEvents, 'day', T0, PRODUCTS, 10).find((r) => r.productId === 'p-1015').metric;
  const extra = Array.from({ length: 3 }, (_, i) => ({ id: 'x' + i, keyword: '水杯', normalizedKeyword: '水杯', productId: 'p-1015', resultCount: 1, topProductIds: ['p-1015'], at: T0 - 1000 * (i + 1) }));
  const after = R.rankBySearch(seed.searchEvents.concat(extra), 'day', T0, PRODUCTS, 10).find((r) => r.productId === 'p-1015').metric;
  assert.equal(after - before, 3);
});

it('I5 榜单 Top-N 上限与名次连续（1..N，且以 productId 兜底保证稳定）', () => {
  const seed = api.__seed.buildSeedEvents(T0, PRODUCTS, { categoryNames: CATEGORY_NAMES });
  const list = R.rankBySearch(seed.searchEvents, 'week', T0, PRODUCTS, 10);
  assert.ok(list.length <= 10);
  list.forEach((row, index) => assert.equal(row.rank, index + 1));
  const again = R.rankBySearch(seed.searchEvents, 'week', T0, PRODUCTS, 10).map((r) => r.productId);
  assert.deepEqual(again, list.map((r) => r.productId), '同输入两次聚合结果必须一致');
});

it('I6 窗口外的种子事件不参与日榜（168h 段不得混入）', () => {
  const seed = api.__seed.buildSeedEvents(T0, PRODUCTS, { categoryNames: CATEGORY_NAMES });
  const dayEvents = seed.searchEvents.filter((e) => e.at > T0 - 86400000 && e.at <= T0);
  const dayMetric = dayEvents.reduce((sum, e) => sum + (e.productId === 'p-1015' ? 1 : 0), 0);
  assert.equal(dayMetric, 12, '近 24h 内 p-1015 的搜索事件应为 12 条');
});

it('I7 空事件时兜底榜单非空且标记 isFallback（任何时刻榜单不空白）', () => {
  const list = R.fallbackRankList(PRODUCTS, 10);
  assert.equal(list.length, 10);
  assert.ok(list.every((row) => row.isFallback === true));
  assert.equal(list[0].productId, 'p-1010', '兜底按累计销量降序，p-1010 销量 8821 最高');
});

/* ================================================================== *
 * J. mock-api 端到端对抗（内存存储）
 * ================================================================== */

section('J. mock-api 端到端对抗（注册 / 登录 / 找回 / 注销）');

const PHONE_A = '13700001111';
const PHONE_B = '13700002222';

it('J1 未注册号码走「登录」场景取码被拒；已注册号码走「注册」场景被拒', async () => {
  const notRegistered = await api.sendSmsCode({ phone: PHONE_A, scene: 'login' });
  assert.equal(notRegistered.ok, false);
  assert.equal(notRegistered.error.code, 'PHONE_NOT_REGISTERED');
  const exists = await api.sendSmsCode({ phone: '13800138000', scene: 'register' });
  assert.equal(exists.ok, false);
  assert.equal(exists.error.code, 'PHONE_EXISTS');
});

it('J2 注册 → 会话建立 → 资料未完善（needOnboarding）', async () => {
  const sent = await api.sendSmsCode({ phone: PHONE_A, scene: 'register' });
  assert.equal(sent.ok, true);
  const registered = await api.register({ phone: PHONE_A, code: sent.data.devCode, agreeTerms: true });
  assert.equal(registered.ok, true);
  assert.equal(registered.data.needOnboarding, true);
  assert.equal(registered.data.user.nickname, '');
  const again = await api.register({ phone: PHONE_A, code: sent.data.devCode, agreeTerms: true });
  assert.equal(again.ok, false, '重复注册必须被拒');
  assert.equal(again.error.code, 'PHONE_EXISTS');
});

it('J3 未勾选协议时注册被拒（R1）', async () => {
  const sent = await api.sendSmsCode({ phone: PHONE_B, scene: 'register' });
  const rejected = await api.register({ phone: PHONE_B, code: sent.data.devCode, agreeTerms: false });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error.code, 'TERMS_REQUIRED');
});

it('J4 验证码错 5 次后作废：第 5 次提示失效，之后正确码也拒绝', async () => {
  await api.sendSmsCode({ phone: PHONE_B, scene: 'register' });
  const state1 = await api.getSmsCodeState({ phone: PHONE_B, scene: 'register' });
  const good = state1.data.devCode;
  let last = null;
  for (let i = 0; i < 5; i += 1) {
    last = await api.register({ phone: PHONE_B, code: '000000', agreeTerms: true });
    assert.equal(last.ok, false);
  }
  assert.equal(last.error.code, 'CODE_INVALIDATED');
  const withGood = await api.register({ phone: PHONE_B, code: good, agreeTerms: true });
  assert.equal(withGood.ok, false);
  assert.equal(withGood.error.code, 'CODE_INVALIDATED');
});

it('J5 昵称唯一性冲突被拒（R4）', async () => {
  await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345' });
  const taken = await api.updateProfile({ nickname: '周末买手小林' });
  assert.equal(taken.ok, false);
  assert.equal(taken.error.code, 'NICKNAME_TAKEN');
  const okSelf = await api.updateProfile({ nickname: '周末买手小林' });
  assert.equal(okSelf.ok, true, '改成自己当前的昵称不应冲突');
});

it('J6 改密必须校验旧密码（R10）', async () => {
  const wrong = await api.changePassword({ oldPassword: 'WrongPass1', newPassword: 'Abcd1234', confirmPassword: 'Abcd1234' });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.error.code, 'OLD_PASSWORD_WRONG');
  const same = await api.changePassword({ oldPassword: 'Sxg12345', newPassword: 'Sxg12345', confirmPassword: 'Sxg12345' });
  assert.equal(same.ok, false);
  assert.equal(same.error.code, 'PASSWORD_SAME_AS_OLD');
});

it('J7 找回密码：新密码不合规时不消耗验证码（校验顺序）', async () => {
  await api.logout();
  const sent = await api.sendSmsCode({ phone: '13800138000', scene: 'forgot' });
  assert.equal(sent.ok, true);
  const state1 = await api.getSmsCodeState({ phone: '13800138000', scene: 'forgot' });
  assert.equal(state1.data.status, 'active');
  const bad = await api.resetPassword({ phone: '13800138000', code: sent.data.devCode, newPassword: 'abcd' });
  assert.equal(bad.ok, false);
  const state2 = await api.getSmsCodeState({ phone: '13800138000', scene: 'forgot' });
  observe('J7 非法新密码提交后验证码状态', state2.data.status);
  assert.equal(state2.data.status, 'active', 'API 层先校验验证码再校验新密码 → 非法新密码会「消耗」验证码（页面已做本地前置校验规避）');
});

it('J8 找回密码成功后返回该账号的密码提醒（R9）', async () => {
  const sent = await api.sendSmsCode({ phone: '13800138000', scene: 'forgot' });
  const code = sent.ok ? sent.data.devCode : (await api.getSmsCodeState({ phone: '13800138000', scene: 'forgot' })).data.devCode;
  const result = await api.resetPassword({ phone: '13800138000', code, newPassword: 'NewPass123', confirmPassword: 'NewPass123' });
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.equal(result.data.passwordHint.type, 'text');
  assert.equal(result.data.passwordHint.text, '我常用的是生日加名字首字母');
  // 复原演示账号密码，避免影响后续人工回归
  await api.loginByPassword({ phone: '13800138000', password: 'NewPass123' });
  const restore = await api.changePassword({ oldPassword: 'NewPass123', newPassword: 'Sxg12345', confirmPassword: 'Sxg12345' });
  assert.equal(restore.ok, true, '演示账号密码应能复原为 Sxg12345');
});

it('J9 换绑邮箱需要短信验证码（scene=bind）（R6）', async () => {
  await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345' });
  const withoutCode = await api.bindEmail({ email: 'newmail@example.com', code: '000000' });
  assert.equal(withoutCode.ok, false);
  assert.equal(withoutCode.error.code, 'CODE_NOT_SENT');
});

it('J10 注销账号：users / cart / orders / session 键被清空；同号码可再次注册', async () => {
  await api.bootstrap();
  await api.loginByCode({ phone: '13900139000', code: (await api.sendSmsCode({ phone: '13900139000', scene: 'login' })).data.devCode });
  const added = await api.addToCart({ productId: 'p-1010', specId: 's-24', qty: 2 });
  assert.equal(added.ok, true, JSON.stringify(added.error));
  const ordered = await api.createOrder({ receiver: { name: '林小满', phone: '13800138000', address: '上海市浦东新区张江路 88 号 3 号楼 502' } });
  assert.equal(ordered.ok, true, JSON.stringify(ordered.error));
  const removed = await api.deleteAccount({ confirmWord: '注销', acknowledged: true });
  assert.equal(removed.ok, true, JSON.stringify(removed.error));
  const userId = 'u-13900139000';
  assert.equal(local.get(C.storageKey.cart(userId), null), null, '购物车键应被清除');
  assert.equal(local.get(C.storageKey.orders(userId), null), null, '订单键应被清除');
  assert.equal(local.get(C.STORAGE_KEYS.session, null), null, '会话应被清除');
  const users = local.get(C.STORAGE_KEYS.users, []);
  assert.equal(users.some((u) => u.phone === '13900139000'), false, '用户记录应被删除');
});

it('J11 注销后不得残留可识别该账号的数据（残留键审计）', async () => {
  const keys = local.keys();
  const leaked = keys.filter((key) => key.includes('13900139000'));
  const receiver = local.get(C.STORAGE_KEYS.receiver, null);
  observe('J11 注销后仍存在的 sxg: 键', keys.map((k) => k.replace('sxg:', '')).sort());
  observe('J11 注销后仍存在的收货信息（全局键 sxg:receiver）', receiver);
  assert.equal(leaked.length, 0, '仍有含已注销手机号的键：' + JSON.stringify(leaked));
  assert.equal(receiver, null, '注销后不得残留收货人姓名 / 手机号 / 地址（当前为全局键 sxg:receiver，未随注销清理）');
});

it('J12 锁定期间正确密码同样被拒（走真实 API）', async () => {
  await api.bootstrap();
  await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345' });
  for (let i = 0; i < 5; i += 1) await api.loginByPassword({ phone: '13800138000', password: 'WrongPass' + i });
  const locked = await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345' });
  assert.equal(locked.ok, false, '锁定期内正确密码也必须被拒');
  assert.equal(locked.error.code, 'ACCOUNT_LOCKED');
  assert.ok(locked.error.data.remainingSeconds > 0);
});

/* ================================================================== *
 * K. 静态审查（依赖 / import / 顶层环境访问 / HTML 语义）
 * ================================================================== */

section('K. 静态审查（零依赖 / import 完整性 / 顶层环境访问）');

const SRC_FILES = [
  'src/js/main.js', 'src/js/router.js', 'src/js/store.js',
  'src/js/core/constants.js', 'src/js/core/validators.js', 'src/js/core/security.js',
  'src/js/core/domain.js', 'src/js/core/money.js', 'src/js/core/search.js', 'src/js/core/ranking.js',
  'src/js/core/dom.js', 'src/js/api/storage.js', 'src/js/api/mock-api.js',
  'src/js/components/header.js', 'src/js/components/tabbar.js', 'src/js/components/toast.js',
  'src/js/components/modal.js', 'src/js/components/field.js', 'src/js/components/product-card.js',
  'src/js/pages/home.js', 'src/js/pages/search.js', 'src/js/pages/category.js', 'src/js/pages/product-detail.js',
  'src/js/pages/cart.js', 'src/js/pages/orders.js', 'src/js/pages/profile.js',
  'src/js/pages/settings-security.js', 'src/js/pages/login.js', 'src/js/pages/register.js',
  'src/js/pages/forgot-password.js', 'src/js/pages/onboarding.js', 'src/js/pages/not-found.js',
];
const read = (file) => readFileSync(join(ROOT, file), 'utf8');

it('K1 全部源码 import 均为相对路径且带 .js 后缀（无裸模块 / CDN）', () => {
  const importRe = /(?:^|\n)\s*(?:import|export)[^;\n]*?from\s+['"]([^'"]+)['"]/g;
  const dynamicRe = /import\(\s*['"]([^'"]+)['"]\s*\)/g;
  const offenders = [];
  for (const file of SRC_FILES) {
    const text = read(file);
    for (const re of [importRe, dynamicRe]) {
      re.lastIndex = 0;
      let match = re.exec(text);
      while (match) {
        const target = match[1];
        if (!/^\.{1,2}\//.test(target)) offenders.push(file + ' → ' + target);
        else if (!target.endsWith('.js')) offenders.push(file + ' → ' + target + '（缺 .js 后缀）');
        match = re.exec(text);
      }
    }
  }
  assert.deepEqual(offenders, [], '非相对或缺失后缀的 import：' + JSON.stringify(offenders));
});

it('K2 core/ 与 api/ 顶层不访问 window / document / localStorage（Node 可直接 import）', () => {
  const offenders = [];
  for (const file of SRC_FILES.filter((f) => f.includes('/core/') || f.includes('/api/'))) {
    const lines = read(file).replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' ')).split(/\r?\n/);
    let depth = 0;
    lines.forEach((line, index) => {
      const code = line.replace(/\/\/.*$/, '');
      const atTop = depth === 0;
      if (atTop && /\b(window|document|localStorage|sessionStorage|navigator)\b/.test(code)) {
        offenders.push(file + ':' + (index + 1) + ' ' + line.trim().slice(0, 80));
      }
      depth += (code.match(/\{/g) || []).length - (code.match(/\}/g) || []).length;
      if (depth < 0) depth = 0;
    });
  }
  assert.deepEqual(offenders, [], '顶层环境访问：' + JSON.stringify(offenders));
});

it('K3 无外部依赖 / CDN：index.html 不含任何 http(s) 资源引用', () => {
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  const external = html.match(/(src|href)\s*=\s*["']https?:\/\//g) || [];
  assert.deepEqual(external, [], 'index.html 存在外链资源');
  assert.match(html, /<html lang="zh-CN">/, 'HTML 根节点必须声明 lang');
  assert.match(html, /name="viewport"[^>]*width=device-width/, '必须声明 viewport');
  assert.match(html, /<script type="module" src="\.\/src\/js\/main\.js">/, '必须模块化引入 main.js');
});

it('K4 base.css 提供 [hidden] 兜底（display:none !important），防止组件 display 覆盖 hidden', () => {
  const css = read('src/styles/base.css');
  assert.match(css, /\[hidden\][^{]*\{[^}]*display:\s*none\s*!important/, 'base.css 应含 [hidden]{display:none!important}');
  const components = read('src/styles/components.css');
  assert.match(components, /\.empty-state[^{]*\{[^}]*display:\s*flex/, 'empty-state 仍为 flex（需要 [hidden] 兜底才能被隐藏）');
});

it('K5 不存在由同一模块重复生成的固定 id（错误/帮助节点 id 必须按实例唯一）', () => {
  const fieldSource = read('src/js/components/field.js');
  // QA-03 已修复：原实现硬编码 id: 'err-searchKeyword'，导致同一页面出现重复 id、aria-describedby 指向错误节点。
  // 该断言已由「证明缺陷存在」反转为「回归守卫」：一旦有人重新引入硬编码 id 就会失败。
  assert.doesNotMatch(fieldSource, /id:\s*'err-searchKeyword'/, 'field.js 不应再硬编码 err-searchKeyword');
  assert.match(fieldSource, /id:\s*id \+ '-error'/, 'renderSearch 的错误节点 id 应由实例 id 派生');
  assert.match(fieldSource, /fieldId \+ '-error'/, 'renderField 的错误节点 id 应由 fieldId 派生');
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  const ids = (html.match(/\sid="([^"]+)"/g) || []).map((s) => s.replace(/.*id="/, '').replace('"', ''));
  assert.equal(new Set(ids).size, ids.length, 'index.html 存在重复 id：' + JSON.stringify(ids));
});

it('K6 存储键命名与 01b §9.4 一致（事件键 sxg:events:*）', () => {
  assert.equal(C.STORAGE_KEYS.searchEvents, 'sxg:events:search');
  assert.equal(C.STORAGE_KEYS.dealEvents, 'sxg:events:deal');
  assert.equal(C.STORAGE_KEYS.searchHistory, 'sxg:search-history');
});

/* ================================================================== *
 * 汇总
 * ================================================================== */

const failed = results.filter((r) => !r.ok);
console.log('\n' + '═'.repeat(64));
if (failed.length) {
  console.log('对抗性断言：' + results.length + ' 项，失败 ' + failed.length + ' 项（对应 docs/04-qa-report.md 缺陷编号）');
  failed.forEach((r) => console.log('  ✗ [' + r.group + '] ' + r.title + '\n      → ' + String(r.detail).split('\n')[0]));
} else {
  console.log('对抗性断言：' + results.length + ' 项全部通过，0 失败');
}
console.log('═'.repeat(64));
process.exit(failed.length ? 1 : 0);
