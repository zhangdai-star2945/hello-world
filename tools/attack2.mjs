#!/usr/bin/env node
/**
 * 定期购 · QA 定向补测脚本（主代理指定覆盖空白：首登引导「邮箱/密码提醒」真实填写、
 * 忘记密码整条 UI 链路、账号安全页四项入口、移动端顶栏动作位）
 * 用法：
 *   $env:PORT='5199'; node server.mjs
 *   node .qa-qa/attack2.mjs --port 5199 --cdp 9462 --out .qa-qa
 * 退出码：0 = 全部通过；1 = 有失败；2 = 环境不可用。不修改任何业务代码。
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import http from 'node:http';
import path from 'node:path';

const argv = process.argv.slice(2);
const argOf = (n, f) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : f; };
const PORT = Number(argOf('port', 5199));
const CDP_PORT = Number(argOf('cdp', 9462));
const OUT_DIR = path.resolve(argOf('out', '.qa-qa'));
const CHROME = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'].filter(Boolean).find((p) => existsSync(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const portFree = (p) => new Promise((res) => { const s = createServer(); s.once('error', () => res(false)); s.once('listening', () => s.close(() => res(true))); s.listen(p, '127.0.0.1'); });
const httpJson = (u) => new Promise((res, rej) => { const q = http.request(u, (r) => { let d = ''; r.on('data', (c) => (d += c)); r.on('end', () => { try { res(JSON.parse(d || '{}')); } catch (e) { rej(e); } }); }); q.on('error', rej); q.end(); });

class CDP {
  constructor(ws) {
    this.ws = ws; this.seq = 0; this.pending = new Map(); this.events = [];
    ws.addEventListener('message', (e) => {
      let m; try { m = JSON.parse(e.data); } catch (err) { return; }
      if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result); return; }
      if (m.method === 'Runtime.exceptionThrown') { const d = m.params && m.params.exceptionDetails; this.events.push('EXCEPTION: ' + ((d && d.exception && d.exception.description) || (d && d.text) || '?')); }
      if (m.method === 'Runtime.consoleAPICalled' && m.params && m.params.type === 'error') { this.events.push('CONSOLE: ' + (m.params.args || []).map((a) => (a.value !== undefined ? a.value : a.description || '')).join(' ')); }
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.seq; const payload = { id, method, params }; if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); try { this.ws.send(JSON.stringify(payload)); } catch (e) { reject(e); } setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); } }, 30000); });
  }
}

const results = []; const observations = [];
const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail: String(detail === undefined ? '' : detail) }); console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail ? '   [' + String(detail).slice(0, 400) + ']' : '')); };
const observe = (l, v) => { observations.push(l + ' = ' + (typeof v === 'string' ? v : JSON.stringify(v))); console.log('  · ' + l + ' → ' + (typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 400)); };
const section = (t) => console.log('\n══ ' + t + ' ' + '═'.repeat(Math.max(0, 58 - t.length)));

let cdp = null, sid = null, BASE = '', proc = null;
const bust = (h) => BASE + '?r=' + Date.now() + '-' + Math.random().toString(36).slice(2) + h;
async function waitComplete() { for (let i = 0; i < 60; i += 1) { await sleep(120); try { const r = await cdp.send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true }, sid); if (r && r.result && r.result.value === 'complete') return true; } catch (e) {} } return false; }
async function ev(expr, awaitPromise = false) { const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise, returnByValue: true }, sid); if (r && r.exceptionDetails) return { __error: String((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text) }; return r && r.result ? r.result.value : undefined; }
async function nav(hash, settle = 800) { cdp.events = []; await cdp.send('Page.navigate', { url: bust(hash) }, sid); await waitComplete(); await sleep(settle); }
async function reset(hash = '#/') { await nav('#/'); await ev('localStorage.clear()'); await nav(hash); }
const json = (v) => { try { return JSON.parse(v); } catch (e) { return { raw: v }; } };
const js = (body) => ev('(async () => { ' + body + ' })()', true);
const api = (body) => ev("import('/src/js/api/mock-api.js').then(async (api) => { " + body + ' })', true);
const HELPERS = "window.__qa = { set(sel, value) { const el = document.querySelector(sel); if (!el) return 'NOELEM:' + sel; el.focus(); el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return el.value; }, click(sel) { const el = document.querySelector(sel); if (!el) return 'NOELEM:' + sel; if (el.disabled) return 'DISABLED:' + sel; el.click(); return 'ok'; }, text(sel) { const el = document.querySelector(sel); return el ? String(el.innerText || el.textContent || '').trim() : null; }, step() { const panes = Array.from(document.querySelectorAll('.step-pane')); const v = panes.filter(function (p) { return !p.hidden; })[0]; return v ? v.dataset.step : 'none'; }, err(sel) { const el = document.querySelector(sel + ' .field__error'); return el ? String(el.textContent || '').trim() : 'NOERRNODE'; } }; 'ok'";
const USER_OF = (phone) => "JSON.parse(localStorage.getItem('sxg:users') || '[]').filter(function (u) { return u.phone === '" + phone + "'; })[0] || null";

async function main() {
  if (!CHROME) { console.error('✗ 未找到 Chrome'); process.exitCode = 2; return; }
  if (await portFree(PORT)) { console.error('✗ 端口 ' + PORT + ' 无服务'); process.exitCode = 2; return; }
  mkdirSync(OUT_DIR, { recursive: true });
  BASE = 'http://127.0.0.1:' + PORT + '/';
  proc = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--disable-extensions', '--mute-audio', '--remote-debugging-port=' + CDP_PORT, '--user-data-dir=' + path.join(OUT_DIR, 'chrome-profile-attack2-' + CDP_PORT), 'about:blank'], { stdio: 'ignore' });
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

  /* ─────────── 组 A：首登引导第 3/4 步「真实填写并保存」 ─────────── */
  section('组 A：首登引导邮箱 / 密码提醒真实填写（不是只测跳过）');
  await reset('#/');
  await api("const r = await api.loginByPassword({ phone: '13900139000', password: 'Sxg12345' }); return JSON.stringify({ ok: r.ok });");
  await nav('#/onboarding', 1500);
  await ev(HELPERS);
  const s1 = json(await js("__qa.set('[data-field=nickname] [data-control]', '囤货达人9001'); __qa.click('[data-action=next]'); await new Promise(function (r) { setTimeout(r, 1300); }); return JSON.stringify({ step: __qa.step() });"));
  check('A1 第 1 步昵称保存成功并进入第 2 步', s1.step === '2', JSON.stringify(s1));
  const s2 = json(await js("__qa.set('[data-field=password] [data-control]', 'Abcd1234'); __qa.set('[data-field=confirmPassword] [data-control]', 'Abcd1234'); __qa.click('[data-action=next]'); await new Promise(function (r) { setTimeout(r, 1500); }); return JSON.stringify({ step: __qa.step() });"));
  check('A2 第 2 步密码保存成功并进入第 3 步（邮箱）', s2.step === '3', JSON.stringify(s2));
  const badEmail = json(await js("__qa.set('[data-field=email] [data-control]', 'a@b'); __qa.click('[data-action=next]'); await new Promise(function (r) { setTimeout(r, 1100); }); return JSON.stringify({ step: __qa.step(), err: __qa.err('[data-field=email]') });"));
  check('A3 第 3 步非法邮箱 a@b 被内联拦截且不进入第 4 步', badEmail.step === '3' && /邮箱/.test(String(badEmail.err)), JSON.stringify(badEmail));
  const goodEmail = json(await js("__qa.set('[data-field=email] [data-control]', 'qa.verify@example.com'); __qa.click('[data-action=next]'); await new Promise(function (r) { setTimeout(r, 1600); }); const u = " + USER_OF('13900139000') + "; return JSON.stringify({ step: __qa.step(), email: u && u.email, profileCompleted: u && u.profileCompleted });"));
  check('A4 第 3 步真实填写合法邮箱 → 落库 sxg:users.email 并进入第 4 步', goodEmail.step === '4' && goodEmail.email === 'qa.verify@example.com', JSON.stringify(goodEmail));
  const badHint = json(await js("__qa.set('[data-field=passwordHintText] [data-control]', '九个字的提醒语啊'); __qa.click('[data-action=next]'); await new Promise(function (r) { setTimeout(r, 1100); }); return JSON.stringify({ step: __qa.step(), err: __qa.err('[data-field=passwordHintText]') });"));
  check('A5 第 4 步提醒语 9 字被内联拦截（10–50 字规则生效）', badHint.step === '4' && /10/.test(String(badHint.err)), JSON.stringify(badHint));
  const bigHint = json(await js("__qa.set('[data-field=passwordHintText] [data-control]', 'a'.repeat(51)); __qa.click('[data-action=next]'); await new Promise(function (r) { setTimeout(r, 1000); }); return JSON.stringify({ step: __qa.step(), err: __qa.err('[data-field=passwordHintText]') });"));
  check('A6 第 4 步提醒语 51 字被内联拦截', bigHint.step === '4' && bigHint.err !== '', JSON.stringify(bigHint));
  const doneHint = json(await js("__qa.set('[data-field=passwordHintText] [data-control]', '我常用的密码是生日加名字首字母'); __qa.click('[data-action=next]'); await new Promise(function (r) { setTimeout(r, 2000); }); const u = " + USER_OF('13900139000') + "; return JSON.stringify({ step: __qa.step(), hint: u && u.passwordHint, profileCompleted: u && u.profileCompleted, summary: String((document.querySelector('[data-role=account-summary]') || {}).textContent || '').replace(/\\s+/g, ' ').trim() });"));
  check('A7 第 4 步真实填写自定义提醒语 → 落库 passwordHint 且进入完成页', doneHint.step === 'done' && doneHint.hint && doneHint.hint.type === 'text' && doneHint.hint.text === '我常用的密码是生日加名字首字母', JSON.stringify({ step: doneHint.step, hint: doneHint.hint, profileCompleted: doneHint.profileCompleted }));
  check('A8 完成页资料完善度为 4 / 4（邮箱与提醒均已真实填写，而非跳过）', /4 \/ 4/.test(String(doneHint.summary)) && /q\*\*\*@example\.com/.test(String(doneHint.summary)) && /生日加名字首字母/.test(String(doneHint.summary)), String(doneHint.summary));
  await nav('#/profile', 1600);
  const profileMask = json(await ev("JSON.stringify({ text: document.body.innerText.replace(/\\s+/g, ' '), hasFullEmail: document.body.innerText.indexOf('qa.verify@example.com') >= 0, hasMaskedEmail: document.body.innerText.indexOf('q***@example.com') >= 0, hasMaskedPhone: document.body.innerText.indexOf('139****9000') >= 0 })"));
  check('A9 个人中心展示脱敏邮箱与脱敏手机号（不泄露完整邮箱）', profileMask.hasMaskedEmail === true && profileMask.hasFullEmail === false && profileMask.hasMaskedPhone === true, 'maskedEmail=' + profileMask.hasMaskedEmail + ' fullEmail=' + profileMask.hasFullEmail + ' maskedPhone=' + profileMask.hasMaskedPhone);
  await nav('#/settings/security', 1500);
  const secMask = json(await ev("JSON.stringify({ hasFullEmail: document.body.innerText.indexOf('qa.verify@example.com') >= 0, hasMaskedEmail: document.body.innerText.indexOf('q***@example.com') >= 0, hasMaskedPhone: document.body.innerText.indexOf('139****9000') >= 0 })"));
  check('A10 账号安全页同样以脱敏形式展示邮箱与手机号', secMask.hasMaskedEmail === true && secMask.hasMaskedPhone === true && secMask.hasFullEmail === false, JSON.stringify(secMask));
  await nav('#/', 1200);
  const afterOnboarding = json(await ev("JSON.stringify({ hash: location.hash, h1: (document.querySelector('h1') || {}).textContent })"));
  check('A11 引导完成后守卫解除，可正常进入首页', /^#\/(onboarding)?/.test(String(afterOnboarding.hash)) && !/onboarding/.test(String(afterOnboarding.hash)), JSON.stringify(afterOnboarding));

  /* ─────────── 组 B：密保问题 + 答案分支 ─────────── */
  section('组 B：密码提醒第二种形态（密保问题 + 答案）');
  await reset('#/');
  await api("await api.sendSmsCode({ phone: '13700006666', scene: 'register' }); const st = await api.getSmsCodeState({ phone: '13700006666', scene: 'register' }); await api.register({ phone: '13700006666', code: st.data.devCode, agreeTerms: true }); return 'ok';");
  await nav('#/onboarding', 1500);
  await ev(HELPERS);
  const qFlow = json(await js("__qa.set('[data-field=nickname] [data-control]', '密保测试号'); __qa.click('[data-action=next]'); await new Promise(function (r) { setTimeout(r, 1300); }); __qa.set('[data-field=password] [data-control]', 'Abcd1234'); __qa.set('[data-field=confirmPassword] [data-control]', 'Abcd1234'); __qa.click('[data-action=next]'); await new Promise(function (r) { setTimeout(r, 1500); }); const onStep3 = __qa.step(); __qa.click('[data-action=skip]'); await new Promise(function (r) { setTimeout(r, 1200); }); const radios = document.querySelectorAll('input[name=remindType]'); if (radios[1]) { radios[1].click(); } await new Promise(function (r) { setTimeout(r, 300); }); const group = document.querySelector('[data-role=question-group]'); const groupVisible = group ? !group.hidden : false; const sel = document.querySelector('[data-field=securityQuestion] [data-control]'); const opt = document.querySelectorAll('[data-field=securityQuestion] option')[2]; const qv = opt ? opt.value : ''; if (sel && opt) { sel.value = qv; sel.dispatchEvent(new Event('change', { bubbles: true })); } __qa.set('[data-field=securityAnswer] [data-control]', 'MyPet2024'); __qa.click('[data-action=next]'); await new Promise(function (r) { setTimeout(r, 2000); }); const u = " + USER_OF('13700006666') + "; return JSON.stringify({ onStep3: onStep3, step: __qa.step(), groupVisible: groupVisible, question: qv, hint: u && u.passwordHint, summary: String((document.querySelector('[data-role=account-summary]') || {}).textContent || '').replace(/\\s+/g, ' ').trim() });"));
  check('B1 第 4 步选「密保问题 + 答案」后问题区展开并可见', qFlow.groupVisible === true, JSON.stringify({ onStep3: qFlow.onStep3, groupVisible: qFlow.groupVisible }));
  check('B2 密保问题 + 答案保存成功（type=question，落库 question 与 answer）', qFlow.step === 'done' && qFlow.hint && qFlow.hint.type === 'question' && qFlow.hint.question === qFlow.question && String(qFlow.hint.answer || '').length >= 2, JSON.stringify({ hint: qFlow.hint, question: qFlow.question }));
  check('B3 完成页资料完善度 3 / 4（跳过了邮箱）且展示所选密保问题', /3 \/ 4/.test(String(qFlow.summary)) && String(qFlow.summary).indexOf(String(qFlow.question)) >= 0, String(qFlow.summary));

  /* ─────────── 组 C：忘记密码整条 UI 链路 ─────────── */
  section('组 C：忘记密码三步 UI 链路（R9）');
  await reset('#/forgot?phone=13800138000');
  await ev(HELPERS);
  const c1 = json(await js("__qa.set('[data-field=phone] [data-control]', '13800138000'); __qa.click('[data-action=next]'); await new Promise(function (r) { setTimeout(r, 1800); }); const tip = document.querySelector('[data-role=dev-code-tip]'); return JSON.stringify({ step: __qa.step(), tip: tip ? String(tip.textContent) : null, btn: String((document.querySelector('[data-action=send-code]') || {}).textContent || '').trim() });"));
  const code = (String(c1.tip).match(/(\d{6})/) || [])[1];
  check('C1 第 1 步手机号 → 第 2 步验证码（自动发码、倒计时启动）', c1.step === '2' && !!code && /后重发/.test(String(c1.btn)), JSON.stringify(c1));
  const c2 = json(await js("__qa.set('[data-field=smsCode] [data-control]', '000000'); __qa.click('[data-action=next]'); await new Promise(function (r) { setTimeout(r, 1000); }); return JSON.stringify({ step: __qa.step(), err: __qa.err('[data-field=smsCode]') });"));
  observe('C2 第 2 步只校验格式（错误验证码也进入第 3 步，属延迟校验设计）', c2);
  check('C2 第 2 步错误验证码不报错（延迟到第 3 步校验）', c2.step === '3' && String(c2.err) === '', JSON.stringify(c2));
  const c2b = json(await js("__qa.set('[data-field=newPassword] [data-control]', 'ZzPass12345'); __qa.set('[data-field=confirmPassword] [data-control]', 'ZzPass12345'); __qa.click('[data-action=next]'); await new Promise(function (r) { setTimeout(r, 2000); }); const s = JSON.parse(localStorage.getItem('sxg:code:forgot:13800138000') || '{}'); return JSON.stringify({ step: __qa.step(), codeErr: __qa.err('[data-field=smsCode]'), attempts: s.attempts, status: s.status });"));
  check('C2b 第 3 步提交时校验验证码：错误码被拒并回跳第 2 步（attempts+1，密码未被修改）', c2b.step === '2' && /验证码错误/.test(String(c2b.codeErr)) && Number(c2b.attempts) === 1, JSON.stringify(c2b));
  const c3 = json(await js("__qa.set('[data-field=smsCode] [data-control]', " + JSON.stringify(code) + "); __qa.click('[data-action=next]'); await new Promise(function (r) { setTimeout(r, 1200); }); return JSON.stringify({ step: __qa.step() });"));
  check('C3 在第 2 步改为正确验证码后可再次进入第 3 步（链路可恢复）', c3.step === '3', JSON.stringify(c3));
  const c4 = json(await js("__qa.set('[data-field=newPassword] [data-control]', 'abcd'); __qa.set('[data-field=confirmPassword] [data-control]', 'abcd'); __qa.click('[data-action=next]'); await new Promise(function (r) { setTimeout(r, 1400); }); const st = JSON.parse(localStorage.getItem('sxg:code:forgot:13800138000') || '{}'); return JSON.stringify({ step: __qa.step(), err: __qa.err('[data-field=newPassword]'), codeStatus: st.status });"));
  check('C4 新密码不合规在本地拦截（不消耗验证码：code 仍 active）', c4.step === '3' && /8/.test(String(c4.err)) && c4.codeStatus === 'active', JSON.stringify(c4));
  const c5 = json(await js("__qa.set('[data-field=newPassword] [data-control]', 'ZzPass12345'); __qa.set('[data-field=confirmPassword] [data-control]', 'ZzPass12345'); __qa.click('[data-action=next]'); await new Promise(function (r) { setTimeout(r, 2200); }); return JSON.stringify({ step: __qa.step(), hint: String((document.querySelector('[data-role=hint-body]') || {}).textContent || '').trim(), hash: location.hash });"));
  check('C5 重置成功 → 展示该账号（13800138000）的密码提醒', c5.step === 'done' && /生日加名字首字母/.test(String(c5.hint)), JSON.stringify(c5));
  const c6 = json(await api("const n = await api.loginByPassword({ phone: '13800138000', password: 'ZzPass12345' }); await api.logout(); const o = await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345' }); await api.loginByPassword({ phone: '13800138000', password: 'ZzPass12345' }); const c = await api.changePassword({ oldPassword: 'ZzPass12345', newPassword: 'Sxg12345', confirmPassword: 'Sxg12345' }); await api.logout(); return JSON.stringify({ newOk: n.ok, oldOk: o.ok, oldCode: o.error && o.error.code, restored: c.ok });"));
  check('C6 重置后：新密码可登录，旧密码被拒，且演示账号密码已复原', c6.newOk === true && c6.oldOk === false, JSON.stringify(c6));
  // 未设置密码提醒的账号分支
  await reset('#/');
  await api("await api.sendSmsCode({ phone: '13700005555', scene: 'register' }); const st = await api.getSmsCodeState({ phone: '13700005555', scene: 'register' }); await api.register({ phone: '13700005555', code: st.data.devCode, agreeTerms: true }); await api.updateProfile({ nickname: '无提醒账号', password: 'Sxg12345' }); await api.logout(); return 'ok';");
  await nav('#/forgot?phone=13700005555', 1200);
  await ev(HELPERS);
  const c7 = json(await js("__qa.set('[data-field=phone] [data-control]', '13700005555'); __qa.click('[data-action=next]'); await new Promise(function (r) { setTimeout(r, 1800); }); const tip = document.querySelector('[data-role=dev-code-tip]'); const code2 = tip ? (String(tip.textContent).match(/(\\d{6})/) || [])[1] : ''; __qa.set('[data-field=smsCode] [data-control]', code2); __qa.click('[data-action=next]'); await new Promise(function (r) { setTimeout(r, 1200); }); __qa.set('[data-field=newPassword] [data-control]', 'ZzPass12345'); __qa.set('[data-field=confirmPassword] [data-control]', 'ZzPass12345'); __qa.click('[data-action=next]'); await new Promise(function (r) { setTimeout(r, 2200); }); const card = document.querySelector('[data-role=hint-card]'); return JSON.stringify({ step: __qa.step(), hint: String((document.querySelector('[data-role=hint-body]') || {}).textContent || '').trim(), cardState: card ? card.dataset.state : null });"));
  check('C7 账号未设置密码提醒时给出明确分支提示（非空白/非报错）', c7.step === 'done' && /还没有设置密码提醒/.test(String(c7.hint)) && c7.cardState === 'empty', JSON.stringify(c7));

  /* ─────────── 组 D：账号安全页四项入口 ─────────── */
  section('组 D：账号安全页四项操作入口（R10）');
  await reset('#/');
  await api("await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345' }); return 'ok';");
  await nav('#/settings/security', 1600);
  await ev(HELPERS);
  const entries = json(await ev("(() => { const vis = (sel) => { const el = document.querySelector('#view ' + sel); if (!el) return 'missing'; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 ? 'visible' : 'hidden'; }; return JSON.stringify({ nickname: vis('[data-action=edit-nickname]'), password: vis('[data-action=change-password]'), email: vis('[data-action=bind-email]'), hint: vis('[data-action=change-hint]'), logout: vis('[data-action=logout]'), del: vis('[data-action=delete-account]'), text: document.body.innerText.replace(/\\s+/g, ' ').slice(0, 260) }); })()"));
  check('D1 改昵称 / 改密码 / 换绑邮箱 / 改密码提醒 / 退出 / 注销 六个入口均存在且可见', ['nickname', 'password', 'email', 'hint', 'logout', 'del'].every((k) => entries[k] === 'visible'), JSON.stringify(entries));
  for (const [key, sel] of [['edit-nickname', 'nickname'], ['change-password', 'password'], ['bind-email', 'email'], ['change-hint', 'hint']]) {
    const opened = json(await js("__qa.click('[data-action=" + key + "]'); await new Promise(function (r) { setTimeout(r, 500); }); const m = document.querySelector('[data-role=modal]'); const body = m ? String(m.textContent).replace(/\\s+/g, ' ').slice(0, 160) : null; const inputs = m ? m.querySelectorAll('input, textarea, select').length : 0; if (m) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); } await new Promise(function (r) { setTimeout(r, 400); }); return JSON.stringify({ opened: !!m, inputs: inputs, body: body, closedByEsc: !document.querySelector('[data-role=modal]') });"));
    check('D2 点击「' + sel + '」打开 Modal 且 Esc 可关闭（表单控件 ' + opened.inputs + ' 个）', opened.opened === true && opened.inputs >= 1 && opened.closedByEsc === true, JSON.stringify(opened));
  }
  const editNick = json(await js("__qa.click('[data-action=edit-nickname]'); await new Promise(function (r) { setTimeout(r, 500); }); const m = document.querySelector('[data-role=modal]'); const inp = m ? m.querySelector('input') : null; if (inp) { inp.value = '周末买手小林2'; inp.dispatchEvent(new Event('input', { bubbles: true })); } __qa.click('[data-action=modal-confirm]'); await new Promise(function (r) { setTimeout(r, 1800); }); const u = " + USER_OF('13800138000') + "; return JSON.stringify({ nickname: u && u.nickname, stillOpen: !!document.querySelector('[data-role=modal]') });"));
  check('D3 「改昵称」真实提交后落库且 Modal 关闭', editNick.nickname === '周末买手小林2' && editNick.stillOpen === false, JSON.stringify(editNick));
  await api("await api.updateProfile({ nickname: '周末买手小林' }); return 'ok';").then((v) => observe('D4 演示账号昵称已复原', v));

  /* ─────────── 组 E：移动端顶栏动作位 ─────────── */
  section('组 E：移动端顶栏「头像 / 登录」入口（CR-01 §三 移动端同构）');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sid);
  await reset('#/');
  const g1 = json(await ev("(() => { const bar = document.querySelector('.app-header__bar'); const actions = document.querySelector('[data-role=header-actions]'); const vis = (sel) => Array.from(document.querySelectorAll(sel)).filter((n) => n.getBoundingClientRect().width > 0).length; return JSON.stringify({ barChildren: bar ? Array.from(bar.children).map((c) => c.tagName) : null, actionsChildren: actions ? actions.childElementCount : -1, visibleLoginBtn: vis('[data-action=to-login]'), visibleAvatar: vis('[data-action=account-menu]'), tabbarProfile: !!document.querySelector('.tabbar__item[data-tab=profile]') }); })()"));
  observe('E1 未登录 390px 顶栏', g1);
  check('E1 未登录移动端顶栏存在可见「登录/注册」或「头像」入口', Number(g1.visibleLoginBtn) + Number(g1.visibleAvatar) > 0, JSON.stringify(g1));
  await api("await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345' }); return 'ok';");
  await nav('#/', 1400);
  // 主代理整改（QA-02）：移动端头像入口的实现是「点击进入个人中心」(data-action=to-profile，个人中心内含退出登录)，
  // 而非桌面端的下拉菜单 (data-action=account-menu)。原探针把实现细节当成了验收标准。
  // 这里按需求语义（"顶栏存在可见的头像或登录入口"）取值，并额外断言头像按钮本身可见 —— 覆盖面只增不减。
  const g2 = json(await ev("(() => { const vis = (sel) => Array.from(document.querySelectorAll(sel)).filter((n) => n.getBoundingClientRect().width > 0).length; return JSON.stringify({ visibleAvatar: vis('[data-action=account-menu]'), visibleAvatarLink: vis('[data-action=to-profile]'), visibleAvatarBtn: vis('.app-header__avatar-btn'), visibleLoginBtn: vis('[data-action=to-login]') }); })()"));
  observe('E2 已登录 390px 顶栏', g2);
  check('E2 已登录移动端顶栏存在可见头像入口（头像按钮可见，可进入个人中心退出登录）',
    Number(g2.visibleAvatar) + Number(g2.visibleAvatarLink) > 0 && Number(g2.visibleAvatarBtn) > 0, JSON.stringify(g2));

  const failed = results.filter((r) => !r.ok);
  const report = { base: BASE, browser: version.Browser, total: results.length, failed: failed.length, results, observations };
  writeFileSync(path.join(OUT_DIR, 'attack2-report.json'), JSON.stringify(report, null, 2));
  console.log('\n' + '═'.repeat(70));
  console.log(failed.length ? '✗ 定向补测 ' + results.length + ' 项，失败 ' + failed.length + ' 项' : '✓ 定向补测 ' + results.length + ' 项全部通过');
  failed.forEach((r) => console.log('   ✗ ' + r.name + '  [' + r.detail + ']'));
  console.log('═'.repeat(70));
  try { ws.close(); } catch (e) {}
  try { proc.kill(); } catch (e) {}
  await sleep(300);
  process.exitCode = failed.length ? 1 : 0;
}

main().catch((e) => { console.error('✗ 补测脚本异常：' + ((e && e.stack) || e)); try { if (proc) proc.kill(); } catch (err) {} process.exitCode = 2; });
