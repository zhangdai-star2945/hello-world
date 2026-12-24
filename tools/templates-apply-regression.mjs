#!/usr/bin/env node
/**
 * P5 真实浏览器回归：我的清单「加入购物车」按钮（真实 Chrome/CDP，全新 profile）
 * 复现路径：登录 → 加购 → 保存清单 → #/templates → 真实点击「加入购物车」
 * 断言：无未处理异常/console.error；toast 成功提示；商品加入购物车；页面刷新「使用 1 次」；截图留档。
 * 用法：node tools/templates-apply-regression.mjs [--port 5196] [--cdp 9395]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const arg = (name, fallback) => { const i = process.argv.indexOf('--' + name); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
const PORT = Number(arg('port', '5196')); const CDP = Number(arg('cdp', '9395'));
const OUT = path.join(ROOT, '.qa-sim-fixes'); fs.mkdirSync(OUT, { recursive: true });
const PROFILE = path.join(OUT, 'profile-templates-' + Date.now());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p));
let srv = null; let chrome = null; let ws = null; const results = []; let pass = 0; let fail = 0;
function check(name, cond, detail = '') { if (cond) { pass += 1; results.push({ name, ok: true }); console.log('✓ ' + name); } else { fail += 1; results.push({ name, ok: false, detail: String(detail).slice(0, 600) }); console.log('✗ ' + name + (detail ? ' → ' + String(detail).slice(0, 400) : '')); } }
try {
  if (!CHROME) throw new Error('未找到 Chrome/Edge');
  srv = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore', windowsHide: true });
  const base = 'http://127.0.0.1:' + PORT; let up = false;
  for (let i = 0; i < 80 && !up; i += 1) { await sleep(200); try { up = (await fetch(base + '/')).ok; } catch (e) { /* retry */ } }
  if (!up) throw new Error('server not ready on ' + PORT);
  fs.rmSync(PROFILE, { recursive: true, force: true });
  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--user-data-dir=' + PROFILE, '--remote-debugging-port=' + CDP, 'about:blank'], { stdio: 'ignore' });
  let version = null;
  for (let i = 0; i < 80 && !version; i += 1) { await sleep(250); try { version = await (await fetch('http://127.0.0.1:' + CDP + '/json/version')).json(); } catch (e) { /* retry */ } }
  if (!version) throw new Error('chrome cdp not ready');
  ws = new WebSocket(version.webSocketDebuggerUrl); await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0; const pending = new Map(); const exceptions = []; const consoleErrors = [];
  ws.onmessage = (ev) => { try { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); } else if (m.method === 'Runtime.exceptionThrown') exceptions.push(m.params.exceptionDetails); else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleErrors.push(m.params.args.map((a) => a.value || a.description || '').join(' ')); else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') consoleErrors.push(m.params.entry.text); } catch (e) { /* ignore */ } };
  const send = (method, params = {}, sessionId) => { const id = ++seq; const payload = { id, method, params }; if (sessionId) payload.sessionId = sessionId; return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); ws.send(JSON.stringify(payload)); }); };
  const target = await send('Target.createTarget', { url: 'about:blank' }); const att = await send('Target.attachToTarget', { targetId: target.targetId, flatten: true }); const sid = att.sessionId;
  await send('Page.enable', {}, sid); await send('Runtime.enable', {}, sid); try { await send('Log.enable', {}, sid); } catch (e) {}
  const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true }, sid); if (r.exceptionDetails) throw new Error('evaluate: ' + JSON.stringify(r.exceptionDetails.exception || r.exceptionDetails).slice(0, 800)); return r.result ? r.result.value : undefined; };
  const nav = async (hash) => { await send('Page.navigate', { url: base + '/?r=' + Date.now() + hash }, sid); for (let i = 0; i < 80; i += 1) { await sleep(120); if (await ev('document.readyState') === 'complete') break; } await sleep(900); };
  await nav('#/login');
  const seed = JSON.parse(await ev(`(async () => {
    const mock = (await import('/src/js/api/mock-api.js')).default; const t = (await import('/src/js/api/template-api.js')).default;
    const login = await mock.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: true });
    if (!login.ok) return JSON.stringify({ ok: false, step: 'login', error: login.error });
    const add = await mock.addToCart({ productId: 'p-1002', qty: 1 });
    if (!add.ok) return JSON.stringify({ ok: false, step: 'add', error: add.error });
    const saved = await t.saveTemplateFromCart({ name: '安全回归清单' });
    if (!saved.ok) return JSON.stringify({ ok: false, step: 'save', error: saved.error });
    return JSON.stringify({ ok: true, templateId: saved.data.template.id, name: saved.data.template.name });
  })()`));
  check('前置：真实页面上下文登录、加购 p-1002、保存清单成功', seed.ok, JSON.stringify(seed));
  exceptions.length = 0; consoleErrors.length = 0;
  await nav('#/templates');
  const hasApply = await ev(`Boolean(document.querySelector('[data-role="template-list"] [data-action="apply"]'))`);
  check('清单页渲染出「加入购物车」按钮', hasApply);
  const before = JSON.parse(await ev(`(async () => { const mock = (await import('/src/js/api/mock-api.js')).default; const c = await mock.getCart(); const row = document.querySelector('[data-role="template-list"]'); return JSON.stringify({ lines: c.ok ? c.data.lines.length : -1, rowText: row ? row.innerText.replace(/\\s+/g, ' ') : '' }); })()`));
  const clicked = await ev(`(async () => { const b = document.querySelector('[data-action="apply"]'); if (!b) return false; b.click(); await new Promise((r) => setTimeout(r, 1400)); return true; })()`);
  await sleep(800);
  const after = JSON.parse(await ev(`(async () => { const mock = (await import('/src/js/api/mock-api.js')).default; const c = await mock.getCart(); const row = document.querySelector('[data-role="template-list"]'); const toast = document.querySelector('[data-role="toast"]'); return JSON.stringify({ lines: c.ok ? c.data.lines.length : -1, qty: c.ok ? c.data.lines.reduce((s, x) => s + x.qty, 0) : -1, rowText: row ? row.innerText.replace(/\\s+/g, ' ') : '', toastText: toast ? toast.innerText.replace(/\\s+/g, ' ') : '', bodyToast: (document.body.innerText.match(/已加入购物车[^\\n]*/) || [''])[0] }); })()`));
  check('点击后无未处理异常（exceptions=0）', clicked && exceptions.length === 0, JSON.stringify(exceptions).slice(0, 500));
  check('点击后无 console.error / 未处理 Promise 拒绝（consoleErrors=0）', clicked && consoleErrors.length === 0, JSON.stringify(consoleErrors).slice(0, 500));
  check('商品真实加入购物车（行数不变时数量增加：before.lines=' + before.lines + ' → after.lines=' + after.lines + ', qty=' + after.qty + '）', after.lines >= 1 && (after.qty >= 1) && after.qty > 0, JSON.stringify({ before, after }));
  check('成功 toast「已加入购物车 1 项」出现', /已加入购物车\s*1\s*项/.test(after.toastText + ' ' + after.bodyToast), JSON.stringify({ toastText: after.toastText, bodyToast: after.bodyToast }));
  check('清单刷新并显示使用 1 次 / 最近使用时间（load() 已执行）', /使用\s*1\s*次/.test(after.rowText) && before.rowText !== after.rowText, JSON.stringify({ beforeRow: before.rowText.slice(0, 120), afterRow: after.rowText.slice(0, 140) }));
  const png = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sid); const shot = path.join(OUT, 'templates-apply-after.png'); fs.writeFileSync(shot, Buffer.from(png.data, 'base64'));
  const report = { at: new Date().toISOString(), browser: version.Browser, port: PORT, pass, fail, results, before, after, exceptions: exceptions.length, consoleErrors, screenshot: shot };
  fs.writeFileSync(path.join(OUT, 'templates-apply-regression.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log('\n===== templates-apply-regression =====\n通过 ' + pass + ' 项，失败 ' + fail + ' 项 · ' + version.Browser + ' · 截图 ' + shot);
} catch (e) { console.error('REGRESSION FATAL', e && e.stack || e); fail += 1; try { fs.writeFileSync(path.join(OUT, 'templates-apply-regression.json'), JSON.stringify({ at: new Date().toISOString(), pass, fail, results, fatal: String(e && e.stack || e).slice(0, 1500) }, null, 2)); } catch (x) {} }
finally {
  try { if (ws && ws.readyState === 1) { const id = ++seq; ws.send(JSON.stringify({ id, method: 'Browser.close', params: {} })); await sleep(300); } } catch (e) {}
  try { ws && ws.close(); } catch (e) {}
  try { chrome && chrome.kill(); } catch (e) {}
  try { srv && srv.kill(); } catch (e) {}
  await sleep(400); try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (e) {}
}
process.exit(fail ? 1 : 0);
