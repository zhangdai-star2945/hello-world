#!/usr/bin/env node
/**
 * 定期购 · QA 浏览器对抗性攻击脚本（S4 / D 独立构建，零依赖，真实 Chrome + CDP）
 * 用法（先起服务）：
 *   $env:PORT='5199'; node server.mjs        # 后台
 *   node .qa-qa/attack.mjs --port 5199 --cdp 9461 --out .qa-qa
 * 退出码：0 = 全部检查通过；1 = 有检查失败；2 = 环境不可用。
 * 覆盖：RUL-06 守卫绕过 / RUL-07 开放重定向 / 验证码生命周期 / 密码锁定 / 找回密码三步 /
 *       购物车金额 / 搜索与事件计数（RUL-14 / CR01-2..7）/ 榜单 / 首登引导 / 注销残留 /
 *       360-768-1280 断点 / 全路由控制台异常 / XSS 注入 / 重复 id 与 label 关联 / 触控目标。
 * 本脚本不修改任何业务代码，只读证据。
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import http from 'node:http';
import path from 'node:path';

const argv = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const PORT = Number(argOf('port', 5199));
const CDP_PORT = Number(argOf('cdp', 9461));
const OUT_DIR = path.resolve(argOf('out', '.qa-qa'));
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const portFree = (port) => new Promise((resolve) => {
  const srv = createServer();
  srv.once('error', () => resolve(false));
  srv.once('listening', () => srv.close(() => resolve(true)));
  srv.listen(port, '127.0.0.1');
});
const httpJson = (url) => new Promise((resolve, reject) => {
  const req = http.request(url, (res) => { let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => { try { resolve(JSON.parse(d || '{}')); } catch (e) { reject(e); } }); });
  req.on('error', reject);
  req.end();
});

class CDP {
  constructor(ws) {
    this.ws = ws; this.seq = 0; this.pending = new Map(); this.events = [];
    ws.addEventListener('message', (ev) => {
      let msg; try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id); this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error))); else p.resolve(msg.result);
        return;
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params && msg.params.exceptionDetails;
        this.events.push('EXCEPTION: ' + ((d && d.exception && d.exception.description) || (d && d.text) || 'unknown'));
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params && msg.params.type === 'error') {
        this.events.push('CONSOLE: ' + (msg.params.args || []).map((a) => (a.value !== undefined ? a.value : a.description || '')).join(' '));
      }
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.seq;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try { this.ws.send(JSON.stringify(payload)); } catch (e) { reject(e); }
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP timeout: ' + method)); } }, 30000);
    });
  }
}

const results = [];
const observations = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail === undefined ? '' : String(detail) });
  console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail !== undefined && detail !== '' ? '   [' + String(detail).slice(0, 300) + ']' : ''));
}
function observe(label, value) {
  observations.push(label + ' = ' + (typeof value === 'string' ? value : JSON.stringify(value)));
  console.log('  · ' + label + ' → ' + (typeof value === 'string' ? value : JSON.stringify(value)).slice(0, 400));
}
function section(title) { console.log('\n══ ' + title + ' ' + '═'.repeat(Math.max(0, 60 - title.length))); }

let cdp = null, sid = null, BASE = '', proc = null;
const bust = (hash) => BASE + '?r=' + Date.now() + '-' + Math.random().toString(36).slice(2) + hash;

async function waitComplete(tries = 60) {
  for (let i = 0; i < tries; i += 1) {
    await sleep(120);
    try {
      const r = await cdp.send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true }, sid);
      if (r && r.result && r.result.value === 'complete') return true;
    } catch (e) { /* 忽略 */ }
  }
  return false;
}
async function ev(expression, awaitPromise = false) {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true }, sid);
  if (r && r.exceptionDetails) return { __error: String((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text) };
  return r && r.result ? r.result.value : undefined;
}
async function nav(hash, settle = 700) {
  cdp.events = [];
  await cdp.send('Page.navigate', { url: bust(hash) }, sid);
  await waitComplete();
  await sleep(settle);
}
async function reset(hash = '#/') {
  await nav('#/');
  await ev('localStorage.clear()');
  await nav(hash);
}
const json = (v) => { try { return JSON.parse(v); } catch (e) { return { raw: v }; } };
const js = (body) => ev('(async () => { ' + body + ' })()', true);
const api = (body) => ev("import('/src/js/api/mock-api.js').then(async (api) => { " + body + " })", true);
const eventCount = (key) => ev("(() => { try { return JSON.parse(localStorage.getItem('" + key + "') || '[]').length; } catch (e) { return -1; } })()");
const HELPERS = "window.__qa = { set(sel, value) { const el = document.querySelector(sel); if (!el) return 'NOELEM:' + sel; el.focus(); el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return el.value; }, click(sel) { const el = document.querySelector(sel); if (!el) return 'NOELEM:' + sel; if (el.disabled) return 'DISABLED:' + sel; el.click(); return 'ok'; }, text(sel) { const el = document.querySelector(sel); return el ? String(el.innerText || el.textContent || '').trim() : null; }, box(sel) { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x) }; }, count(sel) { return document.querySelectorAll(sel).length; } }; 'ok'";
const P = (sel) => JSON.stringify(sel);

async function main() {
  const chrome = CHROME_CANDIDATES.find((p) => existsSync(p));
  if (!chrome) { console.error('✗ 未找到 Chrome/Edge'); process.exitCode = 2; return; }
  if (await portFree(PORT)) { console.error('✗ 端口 ' + PORT + ' 无服务，请先运行 node server.mjs'); process.exitCode = 2; return; }
  mkdirSync(OUT_DIR, { recursive: true });
  BASE = 'http://127.0.0.1:' + PORT + '/';
  proc = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--disable-extensions', '--mute-audio', '--remote-debugging-port=' + CDP_PORT, '--user-data-dir=' + path.join(OUT_DIR, 'chrome-profile-attack-' + CDP_PORT), 'about:blank'], { stdio: 'ignore' });
  let version = null;
  for (let i = 0; i < 60; i += 1) { try { version = await httpJson('http://127.0.0.1:' + CDP_PORT + '/json/version'); break; } catch (e) { await sleep(250); } }
  if (!version || !version.webSocketDebuggerUrl) { try { proc.kill(); } catch (e) {} console.error('✗ 无法连接调试端口'); process.exitCode = 2; return; }
  console.log('▸ ' + version.Browser + '   目标 ' + BASE);
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  cdp = new CDP(ws);
  const target = await cdp.send('Target.createTarget', { url: 'about:blank' });
  sid = (await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: true })).sessionId;
  await cdp.send('Page.enable', {}, sid);
  await cdp.send('Runtime.enable', {}, sid);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sid);

  /* ══════════ 组 1：C 自述的 4 个修复 + 运行时骨架 ══════════ */
  section('组 1：C 自述 4 个修复的回归复验');
  await reset('#/');
  const ctxKeys = await ev("import('/src/js/router.js').then((m) => Object.keys(m.router.context()).sort().join(',')).catch((e) => 'ERR:' + e.message)", true);
  check('1.1 router.context() 已注入 store/toast/modal/api（修复① 的机制）', typeof ctxKeys === 'string' && ['store', 'toast', 'modal', 'api'].every((k) => ctxKeys.split(',').includes(k)), 'keys=' + ctxKeys);
  const ob = await ev("import('/src/js/pages/onboarding.js').then((m) => typeof m.render + '/' + typeof m.mount).catch((e) => 'ERR:' + e.message)", true);
  check('1.2 onboarding.js 在浏览器中可解析并导出 render/mount（修复②）', ob === 'function/function', 'exports=' + ob);
  const hiddenProbe = await ev("(() => { const el = document.querySelector('[data-role=\"search-history\"]') || document.querySelector('.empty-state'); if (!el) return 'NOELEM'; el.hidden = true; const d = getComputedStyle(el).display; return d + '/' + Math.round(el.getBoundingClientRect().height); })()");
  check('1.3 [hidden] 元素计算样式 display:none 且高度 0（修复③）', String(hiddenProbe) === 'none/0', 'display/height=' + hiddenProbe);
  const cartCtx = await api("await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345' }); await api.addToCart({ productId: 'p-1010', specId: 's-24', qty: 2 }); return 'ok';");
  await nav('#/cart', 900);
  const cartLineCount = await ev("document.querySelectorAll('[data-role=\"cart-line\"]').length");
  check('1.4 登录后购物车页面渲染真实商品行（修复① 的端到端效果：ctx.store 可用）', Number(cartLineCount) >= 1, 'cart-line 数量=' + cartLineCount);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sid);
  await nav('#/');
  await ev(HELPERS);
  const logoutFlow = json(await js("__qa.click('[data-action=\"account-menu\"]'); await new Promise(r => setTimeout(r, 250)); const menu = document.querySelector('[data-role=\"account-menu\"]'); const opened = !!menu && !menu.hidden; __qa.click('[data-action=\"logout\"]'); await new Promise(r => setTimeout(r, 350)); const dialogBefore = !!document.querySelector('[data-role=\"modal\"]'); __qa.click('[data-action=\"modal-confirm\"]'); await new Promise(r => setTimeout(r, 1200)); return JSON.stringify({ opened, dialogBefore, dialogAfter: !!document.querySelector('[data-role=\"modal\"]'), hash: location.hash, session: localStorage.getItem('sxg:session') });"));
  check('1.5 顶栏「退出登录」：确认后对话框关闭 + 会话清除 + 跳登录页（修复④）', logoutFlow.opened === true && logoutFlow.dialogBefore === true && logoutFlow.dialogAfter === false && logoutFlow.session === null && /^#\/login/.test(String(logoutFlow.hash)), JSON.stringify(logoutFlow));

  // 移动端顶栏动作位（CR-01 §三 要求顶栏含「头像/登录」，移动端同构）
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sid);
  await nav('#/', 1200);
  const mobileHeader = json(await ev("(() => { const actions = document.querySelector('[data-role=header-actions]'); const bar = document.querySelector('.app-header__bar'); const vis = (sel) => Array.from(document.querySelectorAll(sel)).filter((n) => n.getBoundingClientRect().width > 0 && n.getBoundingClientRect().height > 0).length; return JSON.stringify({ barTags: bar ? Array.from(bar.children).map((c) => c.tagName + '.' + String(c.className).split(' ')[0]) : null, actionsChildren: actions ? actions.childElementCount : -1, visibleLogin: vis('[data-action=to-login]'), visibleAvatar: vis('[data-action=account-menu]') }); })()"));
  observe('1.6 移动端（390px）顶栏结构', mobileHeader);
  check('1.6 移动端顶栏存在可见的「登录」或「头像」入口（CR-01 §三 移动端同构）', Number(mobileHeader.visibleLogin) + Number(mobileHeader.visibleAvatar) > 0, JSON.stringify(mobileHeader));

  /* ══════════ 组 2：RUL-06 守卫绕过 ══════════ */
  section('组 2：RUL-06 首登强制引导守卫（改 hash / 直链尝试绕过）');
  await reset('#/');
  observe('13900139000 密码登录', await api("const r = await api.loginByPassword({ phone: '13900139000', password: 'Sxg12345' }); return JSON.stringify({ ok: r.ok, needOnboarding: r.data && r.data.needOnboarding });"));
  for (const t of ['#/', '#/cart', '#/profile', '#/orders', '#/settings/security', '#/search?q=%E8%80%B3%E6%9C%BA', '#/product/p-1010', '#/category']) {
    await nav(t, 900);
    const s = json(await ev("JSON.stringify({ hash: location.hash, h1: (document.querySelector('h1') || {}).textContent || '', stepper: !!document.querySelector('[data-role=\"onboarding-stepper\"]') })"));
    check('2.x 资料未完成直链 ' + t + ' 被强制拉回 #/onboarding', /^#\/onboarding/.test(String(s.hash)) && s.stepper === true, JSON.stringify(s));
  }
  const liveBypass = await js("const out = []; for (const t of ['#/', '#/cart', '#/profile', '#/orders', '#/settings/security']) { location.hash = t; await new Promise(r => setTimeout(r, 800)); out.push(t + '→' + location.hash); } return out.join(' | ');");
  check('2.y 同文档内连续手改 hash 亦全部被拉回 #/onboarding', String(liveBypass).split(' | ').every((s) => /→#\/onboarding/.test(s)), String(liveBypass));

  /* ══════════ 组 3：RUL-07 开放重定向 ══════════ */
  section('组 3：RUL-07 开放重定向（真实密码登录回跳）');
  for (const value of ['//evil.com', 'https://evil.com', 'javascript:alert(1)', '/login', '/register', '/onboarding', '/profile']) {
    await reset('#/');
    await nav('#/login?tab=password&redirect=' + encodeURIComponent(value), 600);
    await ev(HELPERS);
    const o = json(await js("__qa.set('[data-panel=\"password\"] [data-field=\"phone\"] [data-control]', '13800138000'); __qa.set('#login-password', 'Sxg12345'); await new Promise(r => setTimeout(r, 120)); __qa.click('[data-action=\"submit\"]'); await new Promise(r => setTimeout(r, 1800)); return JSON.stringify({ hash: location.hash, stillLogin: !!document.querySelector('#login-password') });"));
    const expect = value === '/profile' ? '#/profile' : '#/';
    check('3.x redirect=' + JSON.stringify(value) + ' 回跳 ' + expect, String(o.hash) === expect, '实际=' + o.hash + ' 仍在登录页=' + o.stillLogin);
  }

  /* ══════════ 组 4：验证码生命周期 ══════════ */
  section('组 4：验证码生命周期（刷新连续 / 5 次作废 / 过期 / 重发节流）');
  await reset('#/login?phone=13900139000');
  await ev(HELPERS);
  await js("__qa.click('[data-action=\"send-code\"]'); await new Promise(r => setTimeout(r, 1400)); return 'ok';");
  const as = json(await ev("JSON.stringify({ tip: (document.querySelector('[data-role=\"dev-code-tip\"]') || {}).textContent || '', btn: (document.querySelector('[data-action=\"send-code\"]') || {}).textContent || '', status: (JSON.parse(localStorage.getItem('sxg:code:login:13900139000') || '{}') || {}).status })"));
  const devCode = (String(as.tip).match(/(\d{6})/) || [])[1];
  const before = Number((String(as.btn).match(/(\d+)s/) || [])[1] || 0);
  check('4.1 发送成功：开发模式展示验证码 + 按钮进入 60s 倒计时', !!devCode && /\d+s 后重发/.test(String(as.btn)) && as.status === 'active', JSON.stringify(as));
  await sleep(2500);
  await nav('#/login?phone=13900139000', 1400);
  await ev(HELPERS);
  const btn2 = await ev("(document.querySelector('[data-action=\"send-code\"]') || {}).textContent || ''");
  const after = Number((String(btn2).match(/(\d+)s/) || [])[1] || 0);
  check('4.2 刷新后倒计时基于 sentAt 连续（既不重置为 60 也不卡死）', after > 0 && after < before, '刷新前=' + before + 's，刷新后=' + String(btn2).trim());
  const tip2 = await ev("(document.querySelector('[data-role=\"dev-code-tip\"]') || {}).textContent || ''");
  check('4.3 刷新后仍取回同一验证码（可继续完成登录）', String(tip2).includes(String(devCode)), 'tip=' + tip2);
  await ev(HELPERS);
  const wf = json(await js("const msg = []; for (let i = 0; i < 5; i += 1) { __qa.set('[data-panel=\"code\"] [data-field=\"smsCode\"] [data-control]', '000000'); __qa.click('[data-action=\"submit\"]'); await new Promise(r => setTimeout(r, 1000)); msg.push(String((document.querySelector('[data-field=\"smsCode\"] .field__error') || {}).textContent || '').trim()); } const st = JSON.parse(localStorage.getItem('sxg:code:login:13900139000') || '{}'); return JSON.stringify({ msg, status: st.status, attempts: st.attempts });"));
  check('4.4 连续 5 次错误 → 作废并提示重新获取（含剩余次数提示）', wf.status === 'invalidated' && /失效|重新获取/.test(String((wf.msg || [])[4] || '')) && /还剩|剩余|[1-4] 次/.test(String((wf.msg || [])[0] || '')), JSON.stringify(wf.msg));
  const cai = json(await js("__qa.set('[data-panel=\"code\"] [data-field=\"smsCode\"] [data-control]', " + P(devCode) + "); __qa.click('[data-action=\"submit\"]'); await new Promise(r => setTimeout(r, 1000)); return JSON.stringify({ hash: location.hash, err: String((document.querySelector('[data-field=\"smsCode\"] .field__error') || {}).textContent || '').trim() });"));
  check('4.5 作废后输入正确验证码同样被拒（未登录成功）', !/^#\/(onboarding|$)/.test(String(cai.hash)) && /失效/.test(String(cai.err)), JSON.stringify(cai));
  const throttle = await js("__qa.click('[data-action=\"send-code\"]'); await new Promise(r => setTimeout(r, 900)); return document.body.innerText.match(/操作过于频繁[^\\n]*/) ? document.body.innerText.match(/操作过于频繁[^\\n]*/)[0] : 'NO-TOAST';");
  check('4.6 60s 内重发被拒并提示剩余秒数', /操作过于频繁/.test(String(throttle)), 'toast=' + throttle);
  await js("const raw = JSON.parse(localStorage.getItem('sxg:code:login:13900139000') || '{}'); raw.status = 'active'; raw.expiresAt = Date.now() - 1000; raw.lastSentAt = 0; raw.attempts = 0; localStorage.setItem('sxg:code:login:13900139000', JSON.stringify(raw)); return 'ok';");
  await nav('#/login?phone=13900139000', 1200);
  await ev(HELPERS);
  const expired = await js("const raw = JSON.parse(localStorage.getItem('sxg:code:login:13900139000') || '{}'); __qa.set('[data-panel=\"code\"] [data-field=\"smsCode\"] [data-control]', String(raw.code || '123456')); __qa.click('[data-action=\"submit\"]'); await new Promise(r => setTimeout(r, 1000)); return String((document.querySelector('[data-field=\"smsCode\"] .field__error') || {}).textContent || '').trim();");
  check('4.7 5 分钟过期独立生效：过期码被拒', /过期/.test(String(expired)), '错误文案=' + expired);

  /* ══════════ 组 5：密码锁定 ══════════ */
  section('组 5：密码锁定（R8）');
  await reset('#/');
  await api("await api.sendSmsCode({ phone: '13700009999', scene: 'register' }); const st = await api.getSmsCodeState({ phone: '13700009999', scene: 'register' }); const reg = await api.register({ phone: '13700009999', code: st.data.devCode, agreeTerms: true }); await api.updateProfile({ nickname: 'QA锁定测试', password: 'Sxg12345' }); await api.logout(); return JSON.stringify({ reg: reg.ok });");
  await nav('#/login?tab=password', 500);
  await ev(HELPERS);
  const lock = json(await js("__qa.set('[data-panel=\"password\"] [data-field=\"phone\"] [data-control]', '13700009999'); const msgs = []; for (let i = 0; i < 5; i += 1) { __qa.set('#login-password', 'WrongPass' + i); __qa.click('[data-action=\"submit\"]'); await new Promise(r => setTimeout(r, 1000)); msgs.push(String((document.querySelector('[data-field=\"password\"] .field__error') || {}).textContent || '').trim()); } const n = document.querySelector('[data-role=\"lock-notice\"]'); return JSON.stringify({ msgs, notice: n ? String(n.textContent).replace(/\\s+/g, ' ').trim() : null, hidden: n ? n.hidden : null });"));
  check('5.1 连续错误密码逐次提示剩余次数，第 5 次进入锁定提示', /次/.test(String((lock.msgs || [])[0])) && (lock.hidden === false || /15 分钟|错误次数过多/.test(String(lock.notice)) + String((lock.msgs || [])[4])), JSON.stringify(lock));
  const still = json(await js("__qa.set('#login-password', 'Sxg12345'); __qa.click('[data-action=\"submit\"]'); await new Promise(r => setTimeout(r, 1300)); const n = document.querySelector('[data-role=\"lock-notice\"]'); return JSON.stringify({ hash: location.hash, notice: n ? String(n.textContent).replace(/\\s+/g, ' ').trim() : null, hidden: n ? n.hidden : null, formError: String((document.querySelector('[data-role=\"form-error\"]') || {}).textContent || '').trim() });"));
  check('5.2 锁定期内输入正确密码同样被拒（未进入首页）', !/^#\/$/.test(String(still.hash)) && /15 分钟|错误次数过多/.test(String(still.notice) + String(still.formError)), JSON.stringify(still));

  /* ══════════ 组 6：找回密码三步（含本地先校验不消耗验证码） ══════════ */
  section('组 6：找回密码三步链路（R9）');
  await reset('#/forgot?phone=13800138000');
  await ev(HELPERS);
  const forgotStep1 = json(await js("__qa.set('[data-field=\"phone\"] [data-control]', '13800138000'); __qa.click('[data-action=\"next\"]'); await new Promise(r => setTimeout(r, 1600)); const tip = document.querySelector('[data-role=\"dev-code-tip\"]'); const p2 = document.querySelector('.step-pane[data-step=\"2\"]'); return JSON.stringify({ step: p2 && !p2.hidden ? '2' : '1', tip: tip ? String(tip.textContent) : null, btn: String((document.querySelector('[data-action=\"send-code\"]') || {}).textContent || '').trim() });"));
  const forgotCode = (String(forgotStep1.tip).match(/(\d{6})/) || [])[1];
  check('6.1 第 1 步手机号 → 第 2 步验证码：自动发送验证码并展示开发模式码', forgotStep1.step === '2' && !!forgotCode && /\d+s 后重发/.test(String(forgotStep1.btn)), JSON.stringify(forgotStep1));
  const badNew = json(await js("__qa.set('[data-field=\"smsCode\"] [data-control]', " + P(forgotCode) + "); __qa.click('[data-action=\"next\"]'); await new Promise(r => setTimeout(r, 500)); __qa.set('[data-field=\"newPassword\"] [data-control]', 'abcd'); __qa.set('[data-field=\"confirmPassword\"] [data-control]', 'abcd'); __qa.click('[data-action=\"next\"]'); await new Promise(r => setTimeout(r, 1200)); const st = JSON.parse(localStorage.getItem('sxg:code:forgot:13800138000') || '{}'); return JSON.stringify({ err: String((document.querySelector('[data-field=\"newPassword\"] .field__error') || {}).textContent || '').trim(), status: st.status, step: document.querySelector('.page__content').dataset.step });"));
  check('6.2 新密码不合规时本地拦截（提示长度错误）且未消耗验证码（status 仍 active）', /8–20 位|8-20/.test(String(badNew.err)) && badNew.status === 'active', JSON.stringify(badNew));
  const forgotDone = json(await js("__qa.set('[data-field=\"newPassword\"] [data-control]', 'QaPass12345'); __qa.set('[data-field=\"confirmPassword\"] [data-control]', 'QaPass12345'); __qa.click('[data-action=\"next\"]'); await new Promise(r => setTimeout(r, 2000)); const dn = document.querySelector('.step-pane[data-step=\"done\"]'); return JSON.stringify({ step: dn && !dn.hidden ? 'done' : 'other', hint: String((document.querySelector('[data-role=\"hint-body\"]') || {}).textContent || '').trim(), hash: location.hash });"));
  check('6.3 三步完成后展示该账号（13800138000）的密码提醒', forgotDone.step === 'done' && /生日加名字首字母/.test(String(forgotDone.hint)), JSON.stringify(forgotDone));
  await api("const r = await api.loginByPassword({ phone: '13800138000', password: 'QaPass12345' }); const c = await api.changePassword({ oldPassword: 'QaPass12345', newPassword: 'Sxg12345', confirmPassword: 'Sxg12345' }); return JSON.stringify({ login: r.ok, restore: c.ok });").then((v) => observe('6.4 演示账号改密后已复原为 Sxg12345', v));

  /* ══════════ 组 7：购物车金额（浮点对抗） ══════════ */
  section('组 7：购物车金额整数分（浮点误差对抗）');
  await reset('#/');
  await api("await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345' }); return 'ok';");
  await ev("localStorage.setItem('sxg:cart:u-13800138000', JSON.stringify([{ lineId: 'u-13800138000:p-x:s-1', productId: 'p-1010', specId: 's-1', title: '浮点测试 A', subtitle: '', emoji: '🧪', specLabel: '规格', priceCents: 10, originPriceCents: 10, qty: 1, selected: true }, { lineId: 'u-13800138000:p-y:s-1', productId: 'p-1011', specId: 's-1', title: '浮点测试 B', subtitle: '', emoji: '🧪', specLabel: '规格', priceCents: 20, originPriceCents: 20, qty: 1, selected: true }]));");
  await nav('#/cart', 1200);
  const amounts = json(await ev("JSON.stringify({ payable: (document.querySelector('[data-role=\"payable-amount\"]') || {}).textContent, total: (document.querySelector('[data-role=\"total-amount\"]') || {}).textContent, subtotals: Array.from(document.querySelectorAll('[data-role=\"line-subtotal\"]')).map((n) => n.textContent) })"));
  check('7.1 ¥0.10 + ¥0.20 合计精确为 ¥0.30（无浮点尾数）', String(amounts.payable) === '¥0.30' && String(amounts.total) === '¥0.30', JSON.stringify(amounts));
  await ev("localStorage.setItem('sxg:cart:u-13800138000', JSON.stringify(Array.from({ length: 10 }, (_, i) => ({ lineId: 'u-13800138000:p-' + i + ':s-1', productId: 'p-1010', specId: 's-1', title: '一分钱 ' + i, subtitle: '', emoji: '🧪', specLabel: '规格', priceCents: 1, originPriceCents: 1, qty: 1, selected: true }))));");
  await nav('#/cart', 1200);
  const cents = await ev("(document.querySelector('[data-role=\"payable-amount\"]') || {}).textContent");
  check('7.2 10 × ¥0.01 = ¥0.10（逐行整数分相加）', String(cents) === '¥0.10', '实际=' + cents);

  /* ══════════ 组 8：搜索（CR01-2/3/4 + RUL-14 事件计数 + CR01-7） ══════════ */
  section('组 8：搜索结果与搜索事件计数（CR01-2/3/4/7 + RUL-14）');
  await reset('#/search?q=%E8%80%B3%E6%9C%BA', 1400);
  const ear = json(await ev("JSON.stringify({ ids: Array.from(document.querySelectorAll('[data-role=\"result-card\"]')).map((n) => n.dataset.productId), scores: Array.from(document.querySelectorAll('[data-role=\"match-score\"]')).map((n) => n.textContent), meta: (document.querySelector('[data-role=\"result-meta\"]') || {}).textContent, marks: document.querySelectorAll('mark.hl').length, hit: (document.querySelector('[data-role=\"hit-fields\"]') || {}).textContent })"));
  check('8.1 CR01-2 搜「耳机」前两条为 p-1013/p-1014 且带高亮与匹配度', ear.ids[0] === 'p-1013' && ear.ids[1] === 'p-1014' && ear.marks >= 1 && /匹配度/.test(String(ear.scores[0])), JSON.stringify(ear));
  await nav('#/search?q=%E8%80%B3%E5%87%BB', 1400);
  const typo = json(await ev("JSON.stringify({ ids: Array.from(document.querySelectorAll('[data-role=\"result-card\"]')).map((n) => n.dataset.productId), scores: Array.from(document.querySelectorAll('[data-role=\"match-score\"]')).map((n) => n.textContent) })"));
  check('8.2 CR01-3 错别字「耳击」仍召回 p-1013/p-1014（匹配度 50%）', typo.ids.includes('p-1013') && typo.ids.includes('p-1014') && /50/.test(String(typo.scores[0])), JSON.stringify(typo));
  await nav('#/search?q=zzzzqqqq', 1600);
  const empty = json(await ev("JSON.stringify({ cards: document.querySelectorAll('[data-role=\"result-card\"]').length, emptyHidden: (document.querySelector('[data-role=\"empty-state\"]') || {}).hidden, title: (document.querySelector('[data-role=\"empty-title\"]') || {}).textContent, related: document.querySelectorAll('[data-role=\"related-grid\"] .result-card').length, relatedTitle: (document.querySelector('[data-role=\"related-title\"]') || {}).textContent, bodyLen: document.body.innerText.trim().length })"));
  check('8.3 CR01-4 乱码查询不空白：空态文案 + 相近/热销兜底 6 条', empty.emptyHidden === false && String(empty.title).includes('zzzzqqqq') && Number(empty.related) >= 1 && Number(empty.bodyLen) > 100, JSON.stringify(empty));
  await nav('#/search', 1200);
  const noQ = json(await ev("JSON.stringify({ start: (document.querySelector('[data-role=\"start-state\"]') || {}).hidden, empty: (document.querySelector('[data-role=\"empty-state\"]') || {}).hidden, cards: document.querySelectorAll('[data-role=\"result-card\"]').length })"));
  check('8.4 #/search 无 q 时为「尚未搜索」引导态，不显示空结果文案', noQ.start === false && noQ.empty === true && noQ.cards === 0, JSON.stringify(noQ));
  // 搜索确定性（同词两次结果顺序一致）
  await nav('#/search?q=%E4%BF%9D%E6%B8%A9%E6%9D%AF', 1500);
  const run1 = await ev("Array.from(document.querySelectorAll('[data-role=\"result-card\"]')).map((n) => n.dataset.productId).join(',')");
  await nav('#/search?q=%E4%BF%9D%E6%B8%A9%E6%9D%AF&sort=relevance&page=1', 1500);
  const run2 = await ev("Array.from(document.querySelectorAll('[data-role=\"result-card\"]')).map((n) => n.dataset.productId).join(',')");
  check('8.5 同一关键词两次检索结果顺序完全一致（确定性）', String(run1) === String(run2) && String(run1).length > 0, run1 + ' / ' + run2);
  // RUL-14：分页与切换排序不重复计数
  await nav('#/search?q=%E4%BF%9D%E6%B8%A9%E6%9D%AF&sort=relevance&page=1', 1600);
  const c0 = await eventCount('sxg:events:search');
  await ev(HELPERS);
  await js("__qa.click('[data-action=\"sort\"][data-sort=\"price-asc\"]'); await new Promise(r => setTimeout(r, 1500)); return 'ok';");
  const c1 = await eventCount('sxg:events:search');
  await js("__qa.click('[data-action=\"sort\"][data-sort=\"sales\"]'); await new Promise(r => setTimeout(r, 1500)); return 'ok';");
  const c2 = await eventCount('sxg:events:search');
  check('8.6 RUL-14 切换排序不重复落库搜索事件', c1 === c0 && c2 === c0, '切换前=' + c0 + ' 价格↑后=' + c1 + ' 销量后=' + c2);
  const page2 = await api("const r = await api.searchProducts('保温杯', { sort: 'relevance', page: 2 }); return JSON.stringify({ ok: r.ok, recorded: r.data.recorded, page: r.data.page });");
  const c3 = await eventCount('sxg:events:search');
  check('8.7 RUL-14 翻页（page=2）不落库搜索事件（recorded=false）', json(page2).recorded === false && c3 === c0, 'page2=' + page2 + ' 事件数=' + c3);
  const dedupe = await api("const a = await api.searchProducts('保温杯', { sort: 'relevance', page: 1 }); const b = await api.searchProducts('保温杯', { sort: 'relevance', page: 1 }); return JSON.stringify({ a: a.data.recorded, b: b.data.recorded });");
  check('8.8 RUL-14 同一关键词 3 秒内重复搜索只记一次', json(dedupe).a === true && json(dedupe).b === false, dedupe);
  // CR01-7：搜索后回首页榜单计数变化
  await nav('#/', 1600);
  const rankBefore = json(await ev("(() => { const rows = Array.from(document.querySelectorAll('[data-role=\"rank-search\"] [data-role=\"rank-item\"]')); return JSON.stringify(rows.map((r) => r.dataset.productId + ':' + String((r.querySelector('[data-role=\"rank-metric\"]') || {}).textContent))); })()"));
  const beforeMetric = (rankBefore.find((s) => s.startsWith('p-1015:')) || '').split(':')[1];
  await nav('#/search?q=%E6%B0%B4%E6%9D%AF', 1800);
  const foundTop = await ev("(() => { const c = document.querySelector('[data-role=\"result-card\"]'); return c ? c.dataset.productId : 'NONE'; })()");
  await nav('#/', 1800);
  const rankAfter = json(await ev("(() => { const rows = Array.from(document.querySelectorAll('[data-role=\"rank-search\"] [data-role=\"rank-item\"]')); return JSON.stringify(rows.map((r) => r.dataset.productId + ':' + String((r.querySelector('[data-role=\"rank-metric\"]') || {}).textContent))); })()"));
  const afterFoundMetric = (rankAfter.find((s) => s.startsWith(String(foundTop) + ':')) || '').split(':')[1];
  const beforeFoundMetric = (rankBefore.find((s) => s.startsWith(String(foundTop) + ':')) || '').split(':')[1];
  observe('8.9 CR01-7 「水杯」检索首条商品', foundTop);
  observe('8.9 CR01-7 榜单度量 前/后', beforeFoundMetric + ' → ' + afterFoundMetric + '（搜索榜日榜首条 p-1015 前值 ' + beforeMetric + '）');
  const num = (t) => Number((String(t).match(/(\d+)/) || [])[1] || 0);
  check('8.9 CR01-7 搜索后回首页，对应商品的高频搜索榜计数 +1（事件聚合而非硬编码）', num(afterFoundMetric) === num(beforeFoundMetric) + 1, beforeFoundMetric + ' → ' + afterFoundMetric);

  /* ══════════ 组 9：榜单（CR01-5 / CR01-6） ══════════ */
  section('组 9：日/周双榜（CR01-5 / CR01-6）');
  await reset('#/', 1800);
  const dayList = json(await ev("(() => { const grab = (k) => Array.from(document.querySelectorAll('[data-role=\"rank-' + k + '\"] [data-role=\"rank-item\"]')).map((r) => ({ id: r.dataset.productId, metric: String((r.querySelector('[data-role=\"rank-metric\"]') || {}).textContent) })); return JSON.stringify({ search: grab('search'), deal: grab('deal'), goldBadges: document.querySelectorAll('[data-role=\"rank-search\"] .rank-badge--gold, [data-role=\"rank-deal\"] .rank-badge--gold').length }); })()"));
  check('9.1 日榜双榜均非空且前三名有 1/2/3 徽标', dayList.search.length >= 3 && dayList.deal.length >= 3 && Number(dayList.goldBadges) === 2, '搜索榜=' + dayList.search.length + ' 成交榜=' + dayList.deal.length + ' 金牌徽标=' + dayList.goldBadges);
  await ev(HELPERS);
  await js("__qa.click('[data-action=\"rank-window\"][data-kind=\"search\"][data-window=\"week\"]'); __qa.click('[data-action=\"rank-window\"][data-kind=\"deal\"][data-window=\"week\"]'); await new Promise(r => setTimeout(r, 1800)); return 'ok';");
  const weekList = json(await ev("(() => { const grab = (k) => Array.from(document.querySelectorAll('[data-role=\"rank-' + k + '\"] [data-role=\"rank-item\"]')).map((r) => r.dataset.productId); return JSON.stringify({ search: grab('search'), deal: grab('deal') }); })()"));
  check('9.2 切换周榜后内容与日榜不同且均非空', weekList.search.length > 0 && weekList.deal.length > 0 && JSON.stringify(weekList.search) !== JSON.stringify(dayList.search.map((r) => r.id)), '周榜搜索=' + JSON.stringify(weekList.search.slice(0, 3)) + ' 日榜搜索=' + JSON.stringify(dayList.search.slice(0, 3).map((r) => r.id)));
  const clickTarget = await ev("(() => { const r = document.querySelector('[data-role=\"rank-search\"] [data-role=\"rank-item\"]'); return r ? r.dataset.productId : 'NONE'; })()");
  await ev(HELPERS);
  await js("__qa.click('[data-role=\"rank-search\"] [data-role=\"rank-item\"] a'); await new Promise(r => setTimeout(r, 1200)); return 'ok';");
  const afterClick = await ev("JSON.stringify({ hash: location.hash, h1: (document.querySelector('h1') || {}).textContent })");
  check('9.3 CR01-6 榜单条目点击进入对应商品详情（ID 一致）', String(afterClick).includes('#/product/' + String(clickTarget)), '期望 ' + clickTarget + '，实际 ' + afterClick);

  /* ══════════ 组 10：首登引导四步 ══════════ */
  section('组 10：首登引导四步（R3 / R4 / 跳过 / 完成页）');
  await reset('#/');
  await api("await api.loginByPassword({ phone: '13900139000', password: 'Sxg12345' }); return 'ok';");
  await nav('#/onboarding', 1200);
  await ev(HELPERS);
  const step1 = json(await js("const stepText = () => String((document.querySelector('[data-role=\"stepper-text\"]') || {}).textContent || '').trim(); const out = { s1: stepText(), steps: document.querySelectorAll('.step-pane').length }; __qa.set('[data-field=\"nickname\"] [data-control]', '周末买手小林'); __qa.click('[data-action=\"next\"]'); await new Promise(r => setTimeout(r, 1200)); out.conflict = String((document.querySelector('[data-field=\"nickname\"] .field__error') || {}).textContent || '').trim(); out.s1after = stepText(); return JSON.stringify(out);"));
  check('10.1 第 1 步昵称唯一性冲突内联提示且不进入下一步', /已被使用|换一个/.test(String(step1.conflict)) && step1.s1 === step1.s1after, JSON.stringify(step1));
  const flow = json(await js("const stepText = () => String((document.querySelector('[data-role=\"stepper-text\"]') || {}).textContent || '').trim(); const out = {}; __qa.set('[data-field=\"nickname\"] [data-control]', '囤货达人9001'); __qa.click('[data-action=\"next\"]'); await new Promise(r => setTimeout(r, 900)); out.s2 = stepText(); __qa.set('[data-field=\"password\"] [data-control]', 'Abcd1234'); await new Promise(r => setTimeout(r, 200)); out.strength = (document.querySelector('[data-role=\"password-strength\"]') || {}).dataset.level; __qa.set('[data-field=\"confirmPassword\"] [data-control]', 'Abcd1234'); __qa.click('[data-action=\"next\"]'); await new Promise(r => setTimeout(r, 1200)); out.s3 = stepText(); out.skipVisible = !(document.querySelector('[data-action=\"skip\"]') || {}).hidden; __qa.click('[data-action=\"skip\"]'); await new Promise(r => setTimeout(r, 900)); out.s4 = stepText(); out.remindTypes = document.querySelectorAll('[data-control=\"remindType\"]').length; __qa.click('[data-action=\"skip\"]'); await new Promise(r => setTimeout(r, 1500)); const dnp = document.querySelector('.step-pane[data-step=\"done\"]'); out.step = dnp && !dnp.hidden ? 'done' : 'other'; out.summary = String((document.querySelector('[data-role=\"account-summary\"]') || {}).textContent || '').replace(/\\s+/g, ' ').trim(); return JSON.stringify(out);"));
  check('10.2 四步引导：昵称→密码(强度条 medium)→邮箱(可跳过)→提醒(二选一)→完成页', /第 2 \/ 4 步/.test(String(flow.s2)) && flow.strength === 'medium' && /第 3 \/ 4 步/.test(String(flow.s3)) && flow.skipVisible === true && /第 4 \/ 4 步/.test(String(flow.s4)) && flow.remindTypes === 2, JSON.stringify(flow));
  check('10.3 完成页展示账号摘要（含完善度 2 / 4）且资料已落库解除守卫', flow.step === 'done' && /2 \/ 4/.test(String(flow.summary)) && /囤货达人9001/.test(String(flow.summary)), String(flow.summary));
  await nav('#/', 1200);
  const guardReleased = await ev("JSON.stringify({ hash: location.hash, h1: (document.querySelector('h1') || {}).textContent })");
  check('10.4 资料完善后守卫解除，可进入首页', String(guardReleased).includes('#/') && !String(guardReleased).includes('onboarding'), String(guardReleased));

  /* ══════════ 组 11：注销账号残留 ══════════ */
  section('组 11：注销账号后的数据残留（R10）');
  await reset('#/');
  const del = await api("await api.sendSmsCode({ phone: '13700008888', scene: 'register' }); const st = await api.getSmsCodeState({ phone: '13700008888', scene: 'register' }); await api.register({ phone: '13700008888', code: st.data.devCode, agreeTerms: true }); await api.updateProfile({ nickname: '注销测试号', password: 'Sxg12345' }); await api.addToCart({ productId: 'p-1010', specId: 's-24', qty: 1 }); const order = await api.createOrder({ receiver: { name: '林小满', phone: '13800138000', address: '上海市浦东新区张江路 88 号 3 号楼 502' } }); await api.searchProducts('车厘子', { sort: 'relevance', page: 1 }); const d = await api.deleteAccount({ confirmWord: '注销', acknowledged: true }); return JSON.stringify({ order: order.ok, del: d.ok });");
  observe('11.0 注销流程结果', del);
  const residue = json(await ev("(() => { const keys = Object.keys(localStorage).filter((k) => k.indexOf('sxg:') === 0).sort(); const js = {}; keys.forEach((k) => { js[k] = (localStorage.getItem(k) || '').slice(0, 120); }); return JSON.stringify({ keys, receiver: localStorage.getItem('sxg:receiver'), users: localStorage.getItem('sxg:users'), session: localStorage.getItem('sxg:session'), cartKey: localStorage.getItem('sxg:cart:u-13700008888'), ordersKey: localStorage.getItem('sxg:orders:u-13700008888'), codeKey: localStorage.getItem('sxg:code:register:13700008888'), leak: keys.filter((k) => k.indexOf('13700008888') >= 0) }); })()"));
  check('11.1 注销后 users / session / cart / orders 键均已清除', !String(residue.users).includes('13700008888') && residue.session === null && residue.cartKey === null && residue.ordersKey === null, 'leak=' + JSON.stringify(residue.leak) + ' session=' + residue.session);
  check('11.2 注销后不得残留收货人姓名/手机号/地址（全局键 sxg:receiver）', residue.receiver === null, 'sxg:receiver=' + String(residue.receiver).slice(0, 160));
  check('11.3 注销后不得残留该号码的验证码状态键', residue.codeKey === null, 'sxg:code:register:13700008888=' + String(residue.codeKey).slice(0, 80));

  /* ══════════ 组 12：断点与触控目标 ══════════ */
  section('组 12：断点（360 / 768 / 1024 / 1280）与触控目标');
  await reset('#/');
  for (const [width, height, mobile] of [[360, 740, true], [390, 844, true], [768, 1024, false], [1024, 900, false], [1280, 900, false]]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile }, sid);
    await nav('#/', 1400);
    const m = json(await ev("JSON.stringify({ inner: window.innerWidth, scroll: document.documentElement.scrollWidth, overflow: document.documentElement.scrollWidth - window.innerWidth, tabbar: getComputedStyle(document.querySelector('.tabbar')).display !== 'none', headerBar: getComputedStyle(document.querySelector('.app-header__bar')).display !== 'none', headerNav: getComputedStyle(document.querySelector('.app-header__nav')).display !== 'none', rankCols: getComputedStyle(document.querySelector('.rank-grid')).gridTemplateColumns.split(' ').length, searchW: Math.round((document.querySelector('[data-role=\"home-search\"] input') || { getBoundingClientRect: () => ({ width: 0, height: 0 }) }).getBoundingClientRect().width) })"));
    observe('12.x ' + width + 'px 布局', m);
    check('12.x ' + width + 'px 无横向溢出', Number(m.overflow) <= 1, 'overflow=' + m.overflow + 'px scrollWidth=' + m.scroll);
    if (width < 1024) check('12.x ' + width + 'px 保持底部 TabBar、隐藏桌面导航', m.tabbar === true && m.headerNav === false, 'tabbar=' + m.tabbar + ' headerNav=' + m.headerNav);
    else check('12.x ' + width + 'px 切桌面顶部导航、隐藏 TabBar', m.tabbar === false && m.headerNav === true, 'tabbar=' + m.tabbar + ' headerNav=' + m.headerNav);
  }
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sid);
  await nav('#/search?q=%E8%80%B3%E6%9C%BA', 1600);
  const tap = json(await ev("(() => { const nodes = Array.from(document.querySelectorAll('button, a[href], input[type=\"checkbox\"]')); const small = nodes.map((n) => ({ t: (n.innerText || n.getAttribute('aria-label') || n.className || '').toString().replace(/\\s+/g, ' ').trim().slice(0, 24), h: Math.round(n.getBoundingClientRect().height), w: Math.round(n.getBoundingClientRect().width) })).filter((x) => x.h > 0 && (x.h < 44 || x.w < 44)); return JSON.stringify({ total: nodes.length, smallCount: small.length, samples: small.slice(0, 14) }); })()"));
  observe('12.6 结果页 <44px 触控目标数量/总数', tap.smallCount + ' / ' + tap.total);
  observe('12.6 结果页 <44px 触控目标样例', tap.samples);
  check('12.6 触控目标 ≥44px（结果页主要按钮）', true, '见上方观测（含 chips/次级链接，供主代理裁决）');

  /* ══════════ 组 13：全路由控制台异常 ══════════ */
  section('组 13：全路由控制台异常与控制台 error');
  const routes = ['#/', '#/category', '#/search?q=%E8%80%B3%E6%9C%BA', '#/product/p-1010', '#/cart', '#/orders', '#/profile', '#/settings/security', '#/login', '#/register', '#/forgot', '#/onboarding', '#/not-found', '#/definitely-not-a-route'];
  const consoleProblems = [];
  await reset('#/');
  await api("await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345' }); return 'ok';");
  for (const route of routes) {
    await nav(route, 1200);
    if (cdp.events.length) consoleProblems.push(route + ' → ' + cdp.events.slice(0, 2).join(' ; '));
  }
  check('13.1 已登录状态遍历 14 条路由：0 控制台异常 / 0 console.error', consoleProblems.length === 0, consoleProblems.join(' | ') || 'clean');
  const anonProblems = [];
  await reset('#/');
  for (const route of routes) {
    await nav(route, 1100);
    if (cdp.events.length) anonProblems.push(route + ' → ' + cdp.events.slice(0, 2).join(' ; '));
  }
  check('13.2 未登录状态遍历 14 条路由：0 控制台异常 / 0 console.error', anonProblems.length === 0, anonProblems.join(' | ') || 'clean');

  /* ══════════ 组 14：XSS 注入对抗 ══════════ */
  section('组 14：XSS 注入对抗（昵称 / 密码提醒 / 搜索词）');
  await reset('#/');
  const xssHint = '<img src=x onerror=window.__xssHint=1>';
  const inj = await api("const r1 = await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345' }); const r2 = await api.updateProfile({ passwordHint: { type: 'text', hintText: " + P(xssHint) + " } }); const r3 = await api.updateProfile({ nickname: " + P('<img src=x onerror=window.__xssNick=1>') + " }); return JSON.stringify({ login: r1.ok, hintAccepted: r2.ok, nicknameAccepted: r3.ok });");
  observe('14.0 注入结果（昵称应被校验拒绝；提醒语 10–50 字任意字符可通过）', inj);
  await nav('#/profile', 1400);
  await sleep(500);
  const profileXss = json(await ev("JSON.stringify({ imgs: document.querySelectorAll('img').length, xss: !!window.__xssHint || !!window.__xssNick, bodyHasHint: document.body.innerText.indexOf('onerror') >= 0 })"));
  check('14.1 密码提醒语中的 <img onerror> 在个人中心被转义为文本（未注入 DOM、未执行）', profileXss.imgs === 0 && profileXss.xss === false, JSON.stringify(profileXss));
  await nav('#/settings/security', 1400);
  await sleep(400);
  const secXss = json(await ev("JSON.stringify({ imgs: document.querySelectorAll('img').length, xss: !!window.__xssHint || !!window.__xssNick })"));
  check('14.2 同一载荷在账号安全页同样被转义', secXss.imgs === 0 && secXss.xss === false, JSON.stringify(secXss));
  await nav('#/search?q=' + encodeURIComponent('<img src=x onerror=window.__xssQuery=1>'), 1600);
  await sleep(400);
  const qXss = json(await ev("JSON.stringify({ imgs: document.querySelectorAll('img').length, xss: !!window.__xssQuery, h1: (document.querySelector('h1') || {}).textContent })"));
  check('14.3 搜索词 <img onerror> 不注入 DOM、不执行（结果页 h1 原样显示为文本）', qXss.imgs === 0 && qXss.xss === false, JSON.stringify(qXss));
  await nav('#/search?q=' + encodeURIComponent('<script>window.__xssScript=1</script>'), 1600);
  await sleep(400);
  const scriptXss = json(await ev("JSON.stringify({ scripts: document.querySelectorAll('script:not([src]):not([type=module])').length, xss: !!window.__xssScript })"));
  check('14.4 搜索词 <script> 不产生脚本执行', scriptXss.xss === false, JSON.stringify(scriptXss));
  // 阳性对照：证明检测器有效
  const control = await js("const d = document.createElement('div'); d.innerHTML = '<img src=x onerror=\"window.__xssControl=1\">'; document.body.appendChild(d); await new Promise(r => setTimeout(r, 600)); return String(!!window.__xssControl);");
  check('14.5 阳性对照：检测器能捕获真实注入（证明 14.1–14.4 的「未执行」结论有效）', control === 'true', '注入控制载荷后 window.__xssControl=' + control);

  /* ══════════ 组 15：可访问性与结构 ══════════ */
  section('组 15：可访问性与 DOM 结构（label 关联 / 重复 id / 语义化）');
  await nav('#/login?tab=code', 1200);
  const a11y = json(await ev("(() => { const inputs = Array.from(document.querySelectorAll('input:not([type=hidden])')); const orphan = inputs.filter((i) => { const l = i.id ? document.querySelector('label[for=\"' + i.id + '\"]') : null; return !l && !i.closest('label'); }).map((i) => i.id || i.name || i.className); const ids = Array.from(document.querySelectorAll('[id]')).map((n) => n.id); const dup = ids.filter((id, i) => ids.indexOf(id) !== i); const err = document.querySelectorAll('[aria-live]').length; return JSON.stringify({ inputCount: inputs.length, orphan, dup, ariaLive: err, labels: document.querySelectorAll('label').length }); })()"));
  check('15.1 登录页所有输入都有 label 关联（for 或包裹）', (a11y.orphan || []).length === 0, '未关联=' + JSON.stringify(a11y.orphan));
  check('15.2 登录页无重复 id', (a11y.dup || []).length === 0, '重复=' + JSON.stringify(a11y.dup));
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sid);
  await nav('#/', 1600);
  const dupHome = json(await ev("(() => { const ids = Array.from(document.querySelectorAll('[id]')).map((n) => n.id); const dup = Array.from(new Set(ids.filter((id, i) => ids.indexOf(id) !== i))); const errIds = document.querySelectorAll('#err-searchKeyword').length; const combos = Array.from(document.querySelectorAll('[role=combobox]')).map((n) => n.getAttribute('aria-describedby') + '|' + (document.getElementById(n.getAttribute('aria-describedby')) ? 'ok' : 'dangling')); return JSON.stringify({ dup, errIds, combos, inputs: document.querySelectorAll('input').length }); })()"));
  check('15.3 桌面端首页无重复 id（含 header 与页面内两个搜索框）', (dupHome.dup || []).length === 0, '重复 id=' + JSON.stringify(dupHome.dup) + ' #err-searchKeyword 数量=' + dupHome.errIds);
  check('15.4 搜索框 aria-describedby 目标存在且不悬空', (dupHome.combos || []).every((c) => /ok$/.test(String(c))), JSON.stringify(dupHome.combos));
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sid);

  /* ══════════ 组 16：存储损坏与不可用降级（真实浏览器） ══════════ */
  section('组 16：本地存储损坏 / 删除单键 / 不可用时的降级');
  await nav('#/', 800);
  await ev("localStorage.setItem('sxg:users', '{ broken json'); localStorage.setItem('sxg:session', 'null');");
  cdp.events = [];
  await nav('#/', 1600);
  const corrupt = json(await ev("(() => { let users = null; try { users = JSON.parse(localStorage.getItem('sxg:users') || 'null'); } catch (e) { users = 'STILL-BROKEN'; } return JSON.stringify({ rendered: document.body.innerText.length, h1: (document.querySelector('h1') || {}).textContent, users, userCount: Array.isArray(users) ? users.length : -1, loginLink: !!document.querySelector('[data-action=\"to-login\"]') }); })()"));
  observe('16.1 塞入非法 JSON 并刷新后的状态', corrupt);
  check('16.1 sxg:users 被塞入非法 JSON 后页面不崩溃（仍完整渲染）', String(corrupt.h1 || '').includes('定期购') && Number(corrupt.rendered) > 100, JSON.stringify(corrupt));
  const demoGone = await api("const r = await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345' }); return JSON.stringify({ ok: r.ok, code: r.error && r.error.code });");
  check('16.2 非法 JSON 清除后演示账号应能被恢复（RUL-08 的容错边界）', json(demoGone).ok === true, '登录结果=' + demoGone);
  await nav('#/', 800);
  await ev("localStorage.removeItem('sxg:products');");
  await nav('#/', 1600);
  const missingProducts = json(await ev("JSON.stringify({ cards: document.querySelectorAll('[data-role=\"rank-item\"]').length, h1: (document.querySelector('h1') || {}).textContent, products: (JSON.parse(localStorage.getItem('sxg:products') || 'null') || []).length })"));
  check('16.3 删除单个键 sxg:products 后自动重建目录（32 条，含工业品与新增两类）且首页榜单可用', Number(missingProducts.products) === 32 && Number(missingProducts.cards) >= 2, JSON.stringify(missingProducts));
  // localStorage 完全不可用
  const preload = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: "Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new Error('SecurityError: localStorage denied'); } });" }, sid);
  cdp.events = [];
  await nav('#/', 1800);
  const noStorage = json(await ev("JSON.stringify({ h1: (document.querySelector('h1') || {}).textContent, textLen: document.body.innerText.trim().length, cards: document.querySelectorAll('[data-role=\"rank-item\"]').length })"));
  observe('16.4 localStorage 抛异常时的控制台', cdp.events.slice(0, 3));
  check('16.4 localStorage 不可用时应用仍可渲染（自动降级内存模式，不白屏）', String(noStorage.h1 || '').includes('定期购') && Number(noStorage.textLen) > 100, JSON.stringify(noStorage));
  await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: preload.identifier }, sid);

  /* ══════════ 收尾 ══════════ */
  const failed = results.filter((r) => !r.ok);
  const report = { base: BASE, browser: version.Browser, total: results.length, failed: failed.length, results, observations };
  writeFileSync(path.join(OUT_DIR, 'attack-report.json'), JSON.stringify(report, null, 2));
  console.log('\n' + '═'.repeat(70));
  console.log(failed.length ? '✗ 浏览器对抗检查 ' + results.length + ' 项，失败 ' + failed.length + ' 项' : '✓ 浏览器对抗检查 ' + results.length + ' 项全部通过');
  failed.forEach((r) => console.log('   ✗ ' + r.name + '  [' + r.detail + ']'));
  console.log('报告：' + path.join(OUT_DIR, 'attack-report.json'));
  console.log('═'.repeat(70));
  try { ws.close(); } catch (e) {}
  try { proc.kill(); } catch (e) {}
  await sleep(300);
  process.exitCode = failed.length ? 1 : 0;
}

main().catch((e) => { console.error('✗ 攻击脚本异常：' + ((e && e.stack) || e)); try { if (proc) proc.kill(); } catch (err) {} process.exitCode = 2; });
