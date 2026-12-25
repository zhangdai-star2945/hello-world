#!/usr/bin/env node
/**
 * 生产真实性 & 成本核验 · 真实 Chrome 端到端走查（R2 基线校准 / R3 结构化证据 + 自动核对 + 重复失信限制版）
 * 运行：node tools/production-integrity-cua.mjs [--port 5195] [--cdp 9595] [--out <dir>]
 *
 * 真实 UI 闭环（新 profile；仅登录 / 造订单 fixture 用应用自身 API，其余真实点击 / 输入）：
 *   ① 商家商品管理：为蓝莓批次录入结构化凭证（发票号/开票方/日期/金额/数量/单位）→ 自动核对全部通过 auto_passed；
 *   ② 为五常大米批次录入结构化凭证（无目录/参考成本且无同行信号 → SHADOW_UNAVAILABLE → 待平台人工核验）；
 *   ③ 平台成本监督页：看到自动核对通过 / 待人工核验 / 待运营校准 BASELINE_UNCALIBRATED / 低于校准基线分级；点人工确认与通过 → 已核验；
 *   ④ 生产端完工两批：蓝莓未校准不降 cap（补贴按正常封顶），五常大米已校准 suspicious（cap ¥60）；
 *   ⑤ 商家再提交自开票 → 自动核对硬拒绝记失信 1；再提交重复发票号 → 硬拒绝记失信 2 → 触发 30 天「自报批次成本暂停用于保底」；
 *   ⑥ 商品管理页显著显示限制通知（原因/解除日期），再次提交成本被 API 拦截并 toast 提示；平台监督页显示受限商家/记录/撤销按钮。
 * 商家页面（生产端 / 商品管理）全程不出现「可疑 / 基线 / 估算」字样。
 * 截图与结果 JSON 写入 --out（默认 .dsh/artifacts/dingqigou-20261224-production-integrity）。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const argOf = (name, fallback) => {
  const eq = argv.find((item) => item.indexOf('--' + name + '=') === 0);
  if (eq) return eq.slice(('--' + name + '=').length) || fallback;
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(argOf('port', 5210));
const CDP_PORT = Number(argOf('cdp', 9600));
const OUT_DIR = path.resolve(argOf('out', path.join(ROOT, '..', '..', '..', '.dsh', 'artifacts', 'dingqigou-20261224-production-integrity')));
const SHOT_DIR = path.join(OUT_DIR, 'screenshots');
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);
const BASE = 'http://127.0.0.1:' + PORT + '/';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const portFree = (port) => new Promise((resolve) => { const srv = createServer(); srv.once('error', () => resolve(false)); srv.on('listening', () => srv.close(() => resolve(true))); srv.listen(port, '127.0.0.1'); });
const httpText = (url) => new Promise((resolve, reject) => { const req = http.get(url, (res) => { let data = ''; res.on('data', (chunk) => (data += chunk)); res.on('end', () => resolve({ status: res.statusCode, body: data })); }); req.on('error', reject); req.setTimeout(1500, () => req.destroy(new Error('timeout'))); });
const httpJson = async (url) => JSON.parse((await httpText(url)).body || '{}');

class CDP {
  constructor(ws) {
    this.ws = ws; this.seq = 0; this.pending = new Map(); this.exceptions = []; this.consoleErrors = [];
    ws.addEventListener('message', (ev) => {
      let msg; try { msg = JSON.parse(ev.data); } catch (error) { return; }
      if (msg.id && this.pending.has(msg.id)) { const p = this.pending.get(msg.id); this.pending.delete(msg.id); if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error))); else p.resolve(msg.result); return; }
      if (msg.method === 'Runtime.exceptionThrown') { const d = msg.params && msg.params.exceptionDetails; this.exceptions.push(String((d && d.exception && d.exception.description) || (d && d.text) || 'unknown')); }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params && msg.params.type === 'error') this.consoleErrors.push((msg.params.args || []).map((arg) => (arg.value !== undefined ? arg.value : arg.description || '')).join(' '));
    });
  }
  send(method, params = {}, sessionId) { const id = ++this.seq; const payload = { id, method, params }; if (sessionId) payload.sessionId = sessionId; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); try { this.ws.send(JSON.stringify(payload)); } catch (error) { reject(error); } setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP timeout: ' + method)); } }, 30000); }); }
}
const results = []; const screenshots = [];
function check(name, ok, detail = '') { const pass = Boolean(ok); results.push({ name, ok: pass, detail: String(detail === undefined ? '' : detail).slice(0, 700) }); console.log((pass ? '  ✓ ' : '  ✗ ') + name + (detail !== '' && detail !== undefined ? '   [' + String(detail).slice(0, 240) + ']' : '')); return pass; }
function section(title) { console.log('\n══ ' + title + ' ' + '═'.repeat(Math.max(0, 50 - title.length))); }
let cdp = null; let sid = null; let serverProc = null; let chromeProc = null;
async function waitComplete(tries = 80) { for (let i = 0; i < tries; i += 1) { await sleep(100); try { const r = await cdp.send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true }, sid); if (r && r.result && r.result.value === 'complete') return true; } catch (error) { /* ignore */ } } return false; }
async function ev(expression, awaitPromise = false) { const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true }, sid); if (r && r.exceptionDetails) throw new Error('page eval exception: ' + String((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text)); return r && r.result ? r.result.value : undefined; }
const js = (body) => ev('(async () => { ' + body + ' })()', true);
async function nav(hash, settle = 750) { await cdp.send('Page.navigate', { url: BASE + '?t=' + Date.now() + '-' + Math.random().toString(36).slice(2) + hash }, sid); await waitComplete(); await sleep(settle); }
async function waitUntil(fn, desc, timeout = 12000) { const start = Date.now(); let lastError = null; while (Date.now() - start < timeout) { try { if (await fn()) return true; } catch (error) { lastError = error; } await sleep(120); } throw new Error('timeout waiting: ' + desc + (lastError ? ' (' + lastError.message + ')' : '')); }
const exists = (sel) => ev('!!document.querySelector(' + JSON.stringify(sel) + ')');
const txt = (sel) => ev('(() => { const el = document.querySelector(' + JSON.stringify(sel) + '); return el ? String(el.innerText || el.textContent || "") : ""; })()');
async function setVal(sel, value) { const r = await js('const el = document.querySelector(' + JSON.stringify(sel) + '); if (!el) return "NOELEM"; el.focus(); el.value = ' + JSON.stringify(value) + '; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return "ok";'); if (r !== 'ok') throw new Error('setVal failed ' + sel + ' → ' + r); }
async function clickSel(sel) { const r = await js('const el = document.querySelector(' + JSON.stringify(sel) + '); if (!el) return "NOELEM"; if (el.disabled) return "DISABLED"; el.click(); return "ok";'); if (r !== 'ok') throw new Error('click failed ' + sel + ' → ' + r); }
async function clickIn(cardSel, innerSel) { const sel = cardSel + ' ' + innerSel; await waitUntil(() => exists(sel), 'exists ' + sel, 8000); const r = await js('const root = document.querySelector(' + JSON.stringify(cardSel) + '); if (!root) return "NOROOT"; const el = root.querySelector(' + JSON.stringify(innerSel) + '); if (!el) return "NOELEM"; if (el.disabled) return "DISABLED"; el.click(); return "ok";'); if (r !== 'ok') throw new Error('clickIn failed ' + sel + ' → ' + r); }
async function setIn(cardSel, field, value) { const sel = cardSel + ' [data-field="' + field + '"]'; await waitUntil(() => exists(sel), 'exists ' + sel, 8000); await setVal(sel, value); }
async function waitToast(substr, timeout = 8000) { await waitUntil(async () => (await txt('#toast-root')).includes(substr), 'toast containing ' + substr, timeout); }
async function clearToast() { await js('const n = document.querySelector("#toast-root"); if (n) n.textContent = ""; return true;'); await sleep(120); }
async function shot(name) { const m = await cdp.send('Page.getLayoutMetrics', {}, sid); const cs = m.cssContentSize || m.contentSize; const r = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: Math.ceil(cs.width), height: Math.min(Math.ceil(cs.height), 9000), scale: 1 } }, sid); writeFileSync(path.join(SHOT_DIR, name), Buffer.from(r.data, 'base64')); screenshots.push(name); }
const pageText = () => ev('String(document.body.innerText || "")');
const FORBIDDEN_MERCHANT = /可疑|基线|估算/;
const AT = Date.UTC(2026, 11, 24, 4, 0, 0);

async function fillEvidence(card, { type, ref, invoiceNo, issuer, date, amount, qty, unit, note, file }) {
  await setIn(card, 'cost-yuan', '0');
  await setIn(card, 'cost-evidence-type', type);
  await setIn(card, 'cost-evidence-ref', ref);
  await setIn(card, 'cost-evidence-invoice-no', invoiceNo || '');
  await setIn(card, 'cost-evidence-issuer', issuer || '');
  await setIn(card, 'cost-evidence-date', date || '');
  await setIn(card, 'cost-evidence-amount', amount || '');
  await setIn(card, 'cost-evidence-qty', qty || '');
  await setIn(card, 'cost-evidence-unit', unit || '');
  await setIn(card, 'cost-evidence-note', note || '');
  await setIn(card, 'cost-evidence-file', file || '');
}

async function main() {
  const chrome = CHROME_CANDIDATES.find((candidate) => existsSync(candidate));
  if (!chrome) { console.error('✗ 未找到 Chrome / Edge，可设置 CHROME_PATH'); process.exitCode = 2; return; }
  mkdirSync(SHOT_DIR, { recursive: true });
  console.log('▸ 目标 ' + BASE + ' ｜输出 ' + OUT_DIR);
  if (await portFree(PORT)) {
    serverProc = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
    let up = false;
    for (let i = 0; i < 60; i += 1) { try { const r = await httpText(BASE); if (r.status === 200) { up = true; break; } } catch (error) { /* retry */ } await sleep(200); }
    if (!up) { console.error('✗ 静态服务器未能在端口 ' + PORT + ' 启动'); process.exitCode = 2; return; }
  } else console.log('▸ 端口 ' + PORT + ' 已有服务，直接复用');
  const profileDir = path.join(OUT_DIR, 'chrome-profile-r3-' + Date.now());
  chromeProc = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--disable-extensions', '--mute-audio', '--remote-debugging-port=' + CDP_PORT, '--user-data-dir=' + profileDir, 'about:blank'], { stdio: 'ignore' });
  let version = null;
  for (let i = 0; i < 80; i += 1) { try { version = await httpJson('http://127.0.0.1:' + CDP_PORT + '/json/version'); if (version && version.webSocketDebuggerUrl) break; } catch (error) { /* retry */ } await sleep(250); }
  if (!version || !version.webSocketDebuggerUrl) { console.error('✗ 无法连接 Chrome 调试端口 ' + CDP_PORT); process.exitCode = 2; return; }
  console.log('▸ ' + version.Browser + ' ｜新 profile ' + path.basename(profileDir));
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
  cdp = new CDP(ws);
  const target = await cdp.send('Target.createTarget', { url: 'about:blank' });
  sid = (await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: true })).sessionId;
  await cdp.send('Page.enable', {}, sid); await cdp.send('Runtime.enable', {}, sid);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1360, height: 1100, deviceScaleFactor: 1, mobile: false }, sid);

  section('0-1. 新 profile 启动 + fixture（买家 5 张订单：蓝莓 / 五常大米 / 小番茄 / 花生油 / 每日坚果（无证据完工样本））');
  await nav('#/', 800);
  await ev('localStorage.clear(); sessionStorage.clear();');
  await nav('#/', 1100);
  await waitUntil(() => exists('[data-role="app-header"]'), 'app boot');
  check('0-1 新 profile 应用启动成功（app-header 已挂载）', await exists('[data-role="app-header"]'));
  const fixture = await js(`
    const mock = await import('/src/js/api/mock-api.js'); const api = mock.default; mock.setNetworkDelay(0, 5);
    localStorage.removeItem('sxg:orders:u-13800138000'); localStorage.removeItem('sxg:orders:u-13900139000');
    await api.logout(); await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: true });
    const mk = async (productId, specId, qty, unitPriceCents, at) => { const r = await api.createOrderFromPlan({ items: [{ productId, specId, qty, unitPriceCents }], source: { planId: 'PL-R3-CUA', planName: 'R3走查' }, at }); return r.ok ? r.data.order.id : ''; };
    const o1 = await mk('p-1002', 's-4box', 2, 1000, ${AT});
    const o2 = await mk('p-1004', 's-5kg', 2, 5000, ${AT + 86400000});
    const o3 = await mk('p-1003', 's-500g', 2, 1000, ${AT + 2 * 86400000});
    const o4 = await mk('p-1005', 's-5l', 2, 5000, ${AT + 3 * 86400000});
    const o5 = await mk('p-1008', 's-30', 1, 2000, ${AT + 4 * 86400000});
    await api.logout(); await api.loginByPassword({ phone: '13700137000', password: 'Sxg12345', remember: true }); await api.setUserRole('factory');
    return { ok: Boolean(o1 && o2 && o3 && o4 && o5), o1, o2, o3, o4, o5 };
  `);
  check('0-2 五张订单创建成功（' + [fixture.o1, fixture.o2, fixture.o3, fixture.o4, fixture.o5].join(' / ') + '）', fixture.ok === true);

  section('1. 生产端 UI：接收 → 生成 4 个批次 → 开工蓝莓 / 五常大米');
  await nav('#/factory', 1000);
  await waitUntil(() => exists('[data-action="generate-tasks"]'), 'factory loaded');
  await waitUntil(async () => (await js('return JSON.parse(localStorage.getItem("sxg:factory:tasks") || "[]").length;')) === 5, '5 pooled tasks');
  await clearToast(); await clickSel('[data-action="generate-tasks"]'); await waitToast('已生成 5 个生产批次');
  await waitUntil(async () => (await js('return JSON.parse(localStorage.getItem("sxg:factory:batches") || "[]").length;')) === 5, '5 batches');
  const ids = await js('return Object.fromEntries(JSON.parse(localStorage.getItem("sxg:factory:batches") || "[]").map((b) => [b.productId, b.batchId]));');
  const cardOf = (pid) => '.factory-batch[data-id="' + ids[pid] + '"]';
  await waitUntil(() => exists(cardOf('p-1002')), 'blueberry card');
  await clickIn(cardOf('p-1002'), '[data-action="start-batch"]'); await waitToast('批次已开工');
  await clickIn(cardOf('p-1004'), '[data-action="start-batch"]');
  await waitUntil(async () => (await js('return JSON.parse(localStorage.getItem("sxg:factory:batches") || "[]").filter((b) => b.status === "running").length;')) === 2, '2 running');
  check('1-1 生成 4 批并开工蓝莓 ' + ids['p-1002'] + ' / 五常大米 ' + ids['p-1004'] + '（running）', Boolean(ids['p-1002'] && ids['p-1004'] && ids['p-1003'] && ids['p-1005']));

  section('2. 商品管理 UI：蓝莓结构化凭证 → 自动核对全部通过 auto_passed');
  await nav('#/products-admin', 1000);
  await waitUntil(() => exists('[data-role="product-select"] option[value="p-1002"]'), 'products-admin loaded');
  await setVal('[data-role="product-select"]', 'p-1002');
  const adminBerry = '.admin-batch[data-id="' + ids['p-1002'] + '"]';
  await waitUntil(() => exists(adminBerry + ' [data-action="save-cost"]'), 'berry editor');
  await setIn(adminBerry, 'cost-yuan', '27.00');
  await setIn(adminBerry, 'cost-evidence-type', 'purchase-invoice');
  await setIn(adminBerry, 'cost-evidence-ref', 'INV-CUA-R3-1');
  await setIn(adminBerry, 'cost-evidence-invoice-no', '');
  await clearToast(); await clickIn(adminBerry, '[data-action="save-cost"]');
  await waitToast('采购发票必须填写发票号');
  check('2-1 R3 前端必填校验：采购发票未填发票号 → 保存被拦截（toast 要求发票号），未写入成本', await js('const b = JSON.parse(localStorage.getItem("sxg:factory:batches") || "[]").find((x) => x.batchId === ' + JSON.stringify(ids['p-1002']) + '); return b.costCents === undefined && !b.costEvidence;'));
  await setIn(adminBerry, 'cost-evidence-invoice-no', 'FP-CUA-R3-1');
  await setIn(adminBerry, 'cost-evidence-issuer', '云南蓝莓种植合作社');
  await setIn(adminBerry, 'cost-evidence-date', '2026-12-23');
  await setIn(adminBerry, 'cost-evidence-amount', '54.00');
  await setIn(adminBerry, 'cost-evidence-qty', '2');
  await setIn(adminBerry, 'cost-evidence-unit', '件');
  await setIn(adminBerry, 'cost-evidence-note', '蓝莓包装材料采购');
  await setIn(adminBerry, 'cost-evidence-file', '蓝莓采购发票.pdf');
  await clearToast(); await clickIn(adminBerry, '[data-action="save-cost"]');
  await waitToast('自动核对全部通过');
  await sleep(600);
  const berryStored = await js('const b = JSON.parse(localStorage.getItem("sxg:factory:batches") || "[]").find((x) => x.batchId === ' + JSON.stringify(ids['p-1002']) + '); return { status: b.costEvidence.status, auto: b.costEvidence.autoCheck, ev: b.costEvidence };');
  check('2-2 采购发票（发票号 FP-CUA-R3-1/开票方 云南蓝莓种植合作社/日期 2026-12-23/金额 54.00 元=2×27.00/数量 2 件）→ 自动核对全部通过 auto_passed（7 项 checks 全 pass），凭证 status=auto_passed 即用于保底', berryStored.status === 'auto_passed' && berryStored.auto.verdict === 'auto_passed' && berryStored.auto.codes.length === 0 && berryStored.auto.checks.amount.status === 'pass' && berryStored.auto.checks.quantity.status === 'pass' && berryStored.auto.checks.date.status === 'pass' && berryStored.auto.checks.invoiceUnique.status === 'pass' && berryStored.auto.checks.issuer.status === 'pass' && berryStored.auto.checks.costDeviation.status === 'pass' && berryStored.ev.invoiceNo === 'FP-CUA-R3-1' && berryStored.ev.amountCents === 5400 && berryStored.ev.quantity === 2 && berryStored.ev.unit === '件', JSON.stringify(berryStored.auto));
  const berryStatusText = await txt(adminBerry + ' [data-role="cost-evidence-status"]');
  check('2-3 v3 商品管理卡片凭证状态显示「自动核对通过（待平台复核）· 待平台人工确认；确认前不用于保底，确认通过后按完工锁定快照一次性补算」', berryStatusText.includes('自动核对') && berryStatusText.includes('待平台人工确认') && berryStatusText.includes('确认前不用于保底') && berryStatusText.includes('一次性补算'), berryStatusText.slice(0, 130));
  await shot('r3-01-products-admin-auto-passed.png');

  section('3. 商品管理 UI：五常大米结构化凭证 → 缺可信估算信号 → 待平台人工核验 pending');
  await clearToast(); await setVal('[data-role="product-select"]', 'p-1004');
  const adminRice = '.admin-batch[data-id="' + ids['p-1004'] + '"]';
  await waitUntil(() => exists(adminRice + ' [data-action="save-cost"]'), 'rice editor');
  await fillEvidence(adminRice, { type: 'purchase-invoice', ref: 'INV-CUA-R3-2', invoiceNo: 'FP-CUA-R3-2', issuer: '五常市金稻米业有限公司', date: '2026-12-23', amount: '130.00', qty: '2', unit: '件', note: '大米采购发票（演示）', file: '大米采购发票.pdf' });
  await setIn(adminRice, 'cost-yuan', '65.00');
  await clearToast(); await clickIn(adminRice, '[data-action="save-cost"]');
  await waitToast('待平台人工核验');
  await sleep(600);
  const riceStored = await js('const b = JSON.parse(localStorage.getItem("sxg:factory:batches") || "[]").find((x) => x.batchId === ' + JSON.stringify(ids['p-1004']) + '); return { status: b.costEvidence.status, auto: b.costEvidence.autoCheck };');
  check('3-1 五常大米凭证结构化字段/金额/数量/日期/票号/开票方均通过，但无目录/参考成本且无同行信号 → SHADOW_UNAVAILABLE → needs_manual（strikeWorthy=false，不记失信）；status=pending 不计保底', riceStored.status === 'pending' && riceStored.auto.verdict === 'needs_manual' && riceStored.auto.codes.includes('SHADOW_UNAVAILABLE') && riceStored.auto.strikeWorthy === false && riceStored.auto.checks.amount.status === 'pass' && riceStored.auto.checks.quantity.status === 'pass' && riceStored.auto.checks.date.status === 'pass', JSON.stringify(riceStored.auto));
  const riceStatusText = await txt(adminRice + ' [data-role="cost-evidence-status"]');
  check('3-2 卡片显示「凭证状态：待核验 · 待平台人工核验；核验通过前不作为保底依据」', riceStatusText.includes('待核验') && riceStatusText.includes('待平台人工核验') && riceStatusText.includes('核验通过前不作为保底依据'), riceStatusText.slice(0, 100));
  await shot('r3-02-products-admin-pending-manual.png');

  section('4. 平台成本监督页：自动核对通过 / 待人工核验 / 待运营校准 / 校准分级 → 人工确认与通过');
  await nav('#/cost-supervision', 1200);
  await waitUntil(() => exists('[data-role="auto-passed-list"] [data-role="auto-passed-evidence-item"]'), 'auto passed list');
  const autoText = await txt('[data-role="auto-passed-list"]');
  check('4-1 平台页「自动核对通过」列表含蓝莓 FP-CUA-R3-1：展示结构化字段（发票号/开票方/日期/金额 ¥54.00/数量 2 件）与自动核对结论/代码（无异常代码）/7 项 checks 明细（✓ 金额一致/数量单位/日期/票号唯一/开票方/成本偏差）', autoText.includes('FP-CUA-R3-1') && autoText.includes('云南蓝莓种植合作社') && autoText.includes('¥54.00') && autoText.includes('数量：2 件') && autoText.includes('自动核对结论：自动核对通过') && autoText.includes('无异常代码') && autoText.includes('✓ 金额一致') && autoText.includes('✓ 数量/单位换算') && autoText.includes('✓ 成本偏差≤30%') && autoText.includes('人工确认通过'), autoText.replace(/\s+/g, ' ').slice(0, 180));
  const pendingText = await txt('[data-role="pending-list"]');
  check('4-2 平台页「待平台人工核验」列表含五常大米 FP-CUA-R3-2：自动核对结论 needs_manual + 代码 SHADOW_UNAVAILABLE + 摘要说明缺可信估算信号；通过/驳回按钮可用', pendingText.includes('FP-CUA-R3-2') && pendingText.includes('五常市金稻米业有限公司') && pendingText.includes('needs_manual') && pendingText.includes('SHADOW_UNAVAILABLE') && pendingText.includes('缺少可信估算信号') && pendingText.includes('通过') && pendingText.includes('驳回'), pendingText.replace(/\s+/g, ' ').slice(0, 200));
  const uncalText = await txt('[data-role="uncalibrated-list"]');
  check('4-3 平台页「待运营校准 BASELINE_UNCALIBRATED」列表含花生油（p-1005，未校准）：原始中位 10500 kg/日、无确证换算说明、不参与分级不降 cap（当前封顶 ¥120.00）', uncalText.includes('BASELINE_UNCALIBRATED') && uncalText.includes(ids['p-1005']) && uncalText.includes('花生油') && uncalText.includes('kg/日') && uncalText.includes('待运营校准') && uncalText.includes('不降 cap') && uncalText.includes('¥120.00'), uncalText.replace(/\s+/g, ' ').slice(0, 180));
  const baseText = await txt('[data-role="baseline-list"]');
  check('4-4 平台页「低于校准行业基线」：五常大米（校准基线 40000 件，suspicious <50% → LOW_BATCH_SUSPECT，cap ¥60.00）与小番茄（校准基线 100800 件，suspicious）；小番茄与五常大米不同规格不构成拆批', baseText.includes('LOW_BATCH_SUSPECT') && baseText.includes('suspicious') && baseText.includes('40000 件') && baseText.includes('¥60.00') && baseText.includes('五常大米') && baseText.includes(ids['p-1003']), baseText.replace(/\s+/g, ' ').slice(0, 200));
  const metaText = await txt('[data-role="baseline-meta"]');
  const supTextAll = await pageText();
  check('4-5 平台页公开代理数据/校准原则/局限说明可见：17/26 商品已校准、校准原则、watch/suspicious/未校准口径、「公开代理观察信号、非违规认定」、不臆造换算', metaText.includes('17/26') && metaText.includes('校准原则') && metaText.includes('watch') && metaText.includes('suspicious') && metaText.includes('BASELINE_UNCALIBRATED') && metaText.includes('公开代理观察信号') && metaText.includes('非违规认定') && supTextAll.includes('不臆造换算') && metaText.includes('公开代理数据局限'), metaText.replace(/\s+/g, ' ').slice(0, 200));
  await shot('r3-03-platform-supervision-r2r3-queue.png');
  // 人工确认 auto_passed 蓝莓
  const berryAutoSel = '[data-role="auto-passed-evidence-item"][data-batch-id="' + ids['p-1002'] + '"]';
  await clearToast(); await clickIn(berryAutoSel, '[data-action="approve-evidence"]');
  await waitToast('已核验通过');
  await sleep(900);
  const verifiedText = await txt('[data-role="verified-list"]');
  const pendingStill = await txt('[data-role="pending-list"]');
  const auditText = await txt('[data-role="audit-list"]');
  check('4-6 平台仅先人工确认蓝莓 auto_passed → 已核验列表出现 FP-CUA-R3-1；五常大米 pending 仍未核验（待完工后核验方可一次性补算）；审计含核验通过记录（u-platform-admin，蓝莓批次）', verifiedText.includes('FP-CUA-R3-1') && verifiedText.includes(ids['p-1002']) && !verifiedText.includes('FP-CUA-R3-2') && pendingStill.includes('FP-CUA-R3-2') && pendingStill.includes('SHADOW_UNAVAILABLE') && auditText.includes('核验通过') && auditText.includes(ids['p-1002']) && auditText.includes('u-platform-admin') && !auditText.includes(ids['p-1004']), auditText.replace(/\s+/g, ' ').slice(0, 180));
  await shot('r3-04-platform-supervision-after-manual-confirm-berry.png');

  section('5. 生产端完工三批：蓝莓（已核验）得 ¥94；五常大米（待核验）完工补贴暂 ¥0；坚果（无证据）完工补贴 ¥0');
  await nav('#/factory', 1000);
  await waitUntil(() => exists(cardOf('p-1008') + ' [data-action="start-batch"]'), 'nuts start');
  await clearToast(); await clickIn(cardOf('p-1008'), '[data-action="start-batch"]'); await waitToast('批次已开工'); await sleep(500);
  for (const pid of ['p-1002', 'p-1004', 'p-1008']) {
    await waitUntil(() => exists(cardOf(pid) + ' [data-action="complete-batch"]'), 'complete button ' + pid);
    await clearToast(); await clickIn(cardOf(pid), '[data-action="complete-batch"]');
    await waitUntil(() => exists('[data-role="modal"] [data-action="modal-confirm"]'), 'modal');
    await clickSel('[data-action="modal-confirm"]'); await waitToast('已完工入库'); await sleep(700);
  }
  const snaps = await js('const bs = JSON.parse(localStorage.getItem("sxg:factory:batches") || "[]"); return Object.fromEntries(bs.filter((b) => b.status === "done").map((b) => { const s = b.economicsSnapshot; return [b.productId, { reason: s.reason, costSource: s.costSource, unitCost: s.unitCostCents, subsidy: s.subsidyCents, pre: s.preSubsidyProfitCents, net: s.netProfitCents, cap: s.capCents, calibrated: s.baselineCalibrated, level: s.lowBatchLevel, flags: s.flags, evidenceStatus: s.costEvidenceStatus, annualIndex: s.annualIndex }]; }));');
  check('5-1 蓝莓批（p-1002 未校准，凭证经人工确认 verified）：采用已核验批次成本 2700、cap 12000（未校准不降）、flags=[BASELINE_UNCALIBRATED]、pre=−9400→subsidy=9400/net=0/eligible/annualIndex=1', snaps['p-1002'] && snaps['p-1002'].costSource === 'verified-evidence' && snaps['p-1002'].unitCost === 2700 && snaps['p-1002'].cap === 12000 && snaps['p-1002'].calibrated === false && snaps['p-1002'].flags.includes('BASELINE_UNCALIBRATED') && snaps['p-1002'].level === 'uncalibrated' && snaps['p-1002'].subsidy === 9400 && snaps['p-1002'].net === 0 && snaps['p-1002'].evidenceStatus === 'verified' && snaps['p-1002'].annualIndex === 1, JSON.stringify(snaps['p-1002']));
  check('v3 5-2 五常大米批（p-1004，待核验 pending）完工：不发放保底 → snapshot reason=COST_UNVERIFIED/costSource=unverified/costTrusted false/unitCost null/pre=null/net=null/subsidy=0/eligible=false/annualIndex=0；cap 6000 与 pending 凭证状态已按完工时锁定', snaps['p-1004'] && snaps['p-1004'].reason === 'COST_UNVERIFIED' && snaps['p-1004'].costSource === 'unverified' && snaps['p-1004'].unitCost === null && snaps['p-1004'].subsidy === 0 && snaps['p-1004'].pre === null && snaps['p-1004'].net === null && snaps['p-1004'].cap === 6000 && snaps['p-1004'].calibrated === true && snaps['p-1004'].level === 'suspicious' && snaps['p-1004'].evidenceStatus === 'pending' && snaps['p-1004'].annualIndex === 0, JSON.stringify(snaps['p-1004']));
  check('v3 5-2b 坚果批（p-1008，未提交任何成本凭证、无证据）：不发放保底 → snapshot reason=COST_EVIDENCE_REQUIRED/costSource=missing/unitCost null/pre=null/net=null/subsidy=0/eligible=false/annualIndex=0；未校准按正常 cap 12000/evidenceStatus=none', snaps['p-1008'] && snaps['p-1008'].reason === 'COST_EVIDENCE_REQUIRED' && snaps['p-1008'].costSource === 'missing' && snaps['p-1008'].unitCost === null && snaps['p-1008'].subsidy === 0 && snaps['p-1008'].pre === null && snaps['p-1008'].net === null && snaps['p-1008'].cap === 12000 && snaps['p-1008'].calibrated === false && snaps['p-1008'].evidenceStatus === 'none' && snaps['p-1008'].annualIndex === 0, JSON.stringify(snaps['p-1008']));
  const factoryText = await pageText();
  check('v3 5-3 生产端（商家页）不出现「可疑 / 基线 / 估算 / 规模批」；商家看到：蓝莓保底补贴 ¥94.00；未提交凭证批提示「未提交成本凭证：不发放保底补贴」；待核验批提示「核验通过前不发放保底；通过后按完工锁定快照一次性补算」', !FORBIDDEN_MERCHANT.test(factoryText) && !/规模批/.test(factoryText) && factoryText.includes('¥94.00') && factoryText.includes('未提交成本凭证：不发放保底补贴') && factoryText.includes('核验通过前不发放保底；通过后按完工锁定快照一次性补算'), (factoryText.match(/可疑|基线|估算|规模批/g) || []).join(','));
  check('v3 5-3b 三批完工瞬间保底补贴合计仅 ¥94.00（商家页不出现 ¥60.00 补贴：五常大米待核验暂 0、坚果无证据 0）', !/保底补贴 ¥60\.00/.test(factoryText) && factoryText.includes('保底补贴 ¥0.00'), (factoryText.match(/保底补贴 ¥[0-9.]+/g) || []).slice(0, 8).join(','));
  await shot('r3-05-factory-completed-pending-zero.png');

  section('5b. 平台对已完工 pending 核验通过 → 按完工锁定快照一次性补算（用核验通过的批次成本 6500，完工档 cap ¥60）');
  await nav('#/cost-supervision', 1200);
  const ricePendingSel2 = '[data-role="pending-evidence-item"][data-batch-id="' + ids['p-1004'] + '"]';
  await waitUntil(() => exists(ricePendingSel2), 'rice pending after completion');
  const ricePendingText2 = await txt(ricePendingSel2);
  check('5b-1 已完工待核验卡：显示待人工核验结论 needs_manual/SHADOW_UNAVAILABLE、经济行保底补贴 ¥0.00 暂不发放，平台通过/驳回按钮可用', ricePendingText2.includes('待人工核验') && ricePendingText2.includes('SHADOW_UNAVAILABLE') && ricePendingText2.includes('保底补贴 ¥0.00') && ricePendingText2.includes('已完工'), ricePendingText2.replace(/\s+/g, ' ').slice(0, 200));
  await js('const card = document.querySelector(' + JSON.stringify(ricePendingSel2) + '); const input = card.querySelector("[data-field=\\"decision-note\\"]"); input.value = "已完工后人工核验通过：发票与金额一致"; input.dispatchEvent(new Event("input", { bubbles: true })); return true;');
  await clearToast(); await clickIn(ricePendingSel2, '[data-action="approve-evidence"]');
  await waitToast('一次性补算'); await sleep(900);
  const afterSup = await js('const b = JSON.parse(localStorage.getItem("sxg:factory:batches") || "[]").find((x) => x.batchId === ' + JSON.stringify(ids['p-1004']) + '); const s = b.economicsSnapshot; return { supplementedAt: s.supplementedAt || 0, supplement: s.supplement || null, subsidy: s.subsidyCents, pre: s.preSubsidyProfitCents, net: s.netProfitCents, annualIndex: s.annualIndex, unitCost: s.unitCostCents, costSource: s.costSource, evidence: s.costEvidenceStatus, reason: s.reason, cap: s.capCents, variable: s.variableCostCents, revenue: s.revenueCents };');
  check('v3 5b-2 平台通过 pending → 按完工锁定快照一次性补算：supplementedAt>0 / supplement.kind=verified-cost-once / fromSubsidyCents=0 / toSubsidyCents=6000 / verifiedUnitCostCents=6500 / annualIndex=2；快照 costSource=verified-evidence/unitCost=6500/costEvidenceStatus=verified/var=13000/rev=10000/pre=−9000/subsidy=6000/net=−3000/eligible/capCents=6000（完工时档位不变）', afterSup.supplementedAt > 0 && afterSup.supplement && afterSup.supplement.kind === 'verified-cost-once' && afterSup.supplement.fromSubsidyCents === 0 && afterSup.supplement.toSubsidyCents === 6000 && afterSup.supplement.verifiedUnitCostCents === 6500 && afterSup.annualIndex === 2 && afterSup.costSource === 'verified-evidence' && afterSup.unitCost === 6500 && afterSup.evidence === 'verified' && afterSup.reason === 'ELIGIBLE' && afterSup.variable === 13000 && afterSup.revenue === 10000 && afterSup.pre === -9000 && afterSup.subsidy === 6000 && afterSup.net === -3000 && afterSup.cap === 6000, JSON.stringify(afterSup));
  const verifiedText2 = await txt('[data-role="verified-list"]');
  const auditText2 = await txt('[data-role="audit-list"]');
  check('5b-3 核验后五常大米进入已核验列表；审计流水含核验通过与按完工快照一次性补算 6000 分（60.00 元）记录', verifiedText2.includes('FP-CUA-R3-2') && verifiedText2.includes(ids['p-1004']) && auditText2.includes('核验通过') && auditText2.includes(ids['p-1004']) && auditText2.includes('一次性补算 ¥60.00（年度序号 2）'), auditText2.replace(/\s+/g, ' ').slice(0, 220));
  await shot('r3-05b-platform-supplement-once.png');
  await nav('#/factory', 1000);
  await waitUntil(async () => (await pageText()).includes('保底补贴 ¥60.00'), 'factory shows supplemented subsidy', 10000);
  const factoryAfter = await pageText();
  check('v3 5b-4 补算后生产端：蓝莓 ¥94.00、五常大米 ¥60.00；五常大米卡片显示 成本凭证已核验；无「可疑/基线/估算/规模批」', factoryAfter.includes('¥94.00') && factoryAfter.includes('保底补贴 ¥60.00') && factoryAfter.includes('成本凭证已核验') && !FORBIDDEN_MERCHANT.test(factoryAfter) && !/规模批/.test(factoryAfter), (factoryAfter.match(/保底补贴 ¥[0-9.]+/g) || []).slice(0, 8).join(','));
  await shot('r3-05c-factory-after-supplement.png');

  section('6. 商品管理 UI：自开票硬拒绝（失信 1）→ 重复发票号硬拒绝（失信 2 → 30 天限制）→ 限制横幅 + 再提交被拦截');
  await nav('#/products-admin', 1000);
  await waitUntil(() => exists('[data-role="product-select"] option[value="p-1003"]'), 'admin reloaded');
  await setVal('[data-role="product-select"]', 'p-1003');
  const adminTomato = '.admin-batch[data-id="' + ids['p-1003'] + '"]';
  await waitUntil(() => exists(adminTomato + ' [data-action="save-cost"]'), 'tomato editor');
  await fillEvidence(adminTomato, { type: 'purchase-invoice', ref: 'SELF-CUA-1', invoiceNo: 'SELF-CUA-1', issuer: '生产经理老周', date: '2026-12-23', amount: '15.40', qty: '2', unit: '件', note: '自开票测试' });
  await setIn(adminTomato, 'cost-yuan', '7.70');
  await clearToast(); await clickIn(adminTomato, '[data-action="save-cost"]');
  await waitToast('自动核对未通过');
  await sleep(700);
  const afterSelf = await js('const b = JSON.parse(localStorage.getItem("sxg:factory:batches") || "[]").find((x) => x.batchId === ' + JSON.stringify(ids['p-1003']) + '); return { ev: b.costEvidence, risk: JSON.parse(localStorage.getItem("sxg:cost:risk") || "null") };');
  const riskMerchant = afterSelf.risk && afterSelf.risk.merchants ? afterSelf.risk.merchants['u-13700137000'] : null;
  const tomatoRejectText = await txt(adminTomato + ' [data-role="cost-evidence-status"]');
  check('6-1 自开票（开票方=生产经理老周）：toast 显示自动核对未通过，凭证 status=rejected/rejectedBy=auto、rejectReason 含「自开票」；卡片显示已驳回与原因；失信 1 次（未限制）', afterSelf.ev.status === 'rejected' && afterSelf.ev.rejectedBy === 'auto' && afterSelf.ev.autoCheck.verdict === 'rejected' && afterSelf.ev.autoCheck.codes.includes('EVIDENCE_SELF_ISSUED') && tomatoRejectText.includes('已驳回') && tomatoRejectText.includes('自开票') && riskMerchant && riskMerchant.records.length === 1 && riskMerchant.records[0].kind === 'auto_fail' && !(riskMerchant.restrictedUntil > Date.now()), JSON.stringify({ ev: afterSelf.ev.autoCheck && afterSelf.ev.autoCheck.codes, recs: riskMerchant && riskMerchant.records.length }));
  await shot('r3-06-products-admin-auto-rejected-self-issued.png');
  // 第二笔：花生油批次提交重复发票号 FP-CUA-R3-1 → INVOICE_DUPLICATE 硬拒绝 → 第 2 次失信触发限制
  await clearToast(); await setVal('[data-role="product-select"]', 'p-1005');
  const adminOil = '.admin-batch[data-id="' + ids['p-1005'] + '"]';
  await waitUntil(() => exists(adminOil + ' [data-action="save-cost"]'), 'oil editor');
  await fillEvidence(adminOil, { type: 'purchase-invoice', ref: 'INV-DUP-CUA', invoiceNo: 'FP-CUA-R3-1', issuer: '某粮油供应商有限公司', date: '2026-12-23', amount: '100.00', qty: '2', unit: '件', note: '重复发票号测试' });
  await setIn(adminOil, 'cost-yuan', '50.00');
  await clearToast(); await clickIn(adminOil, '[data-action="save-cost"]');
  await waitToast('自动核对未通过');
  const dupToast = await txt('#toast-root');
  check('6-2b 商家可见 toast / 凭证驳回原因不含「可疑 / 基线 / 估算」等平台观察措辞（仅翻译硬拒绝规则）', !FORBIDDEN_MERCHANT.test(dupToast) && dupToast.includes('自动核对未通过') && dupToast.includes('重复票号'), dupToast.replace(/\s+/g, ' ').slice(0, 160));
  await sleep(1000);
  const afterDup = await js('const r = JSON.parse(localStorage.getItem("sxg:cost:risk") || "null"); const m = r && r.merchants ? r.merchants["u-13700137000"] : null; const b = JSON.parse(localStorage.getItem("sxg:factory:batches") || "[]").find((x) => x.batchId === ' + JSON.stringify(ids['p-1005']) + '); return { recs: m ? m.records.length : 0, until: m ? m.restrictedUntil : 0, codes: b.costEvidence.autoCheck.codes, restricted: m ? m.restrictedUntil > Date.now() : false };');
  check('6-2 重复发票号（FP-CUA-R3-1 已被蓝莓批次使用）：自动核对 rejected + INVOICE_DUPLICATE + strikeWorthy；第 2 次失信触发 30 天限制（restrictedUntil>now），records=2', afterDup.codes.includes('INVOICE_DUPLICATE') && afterDup.recs === 2 && afterDup.restricted === true && afterDup.until > Date.now() + 29 * 86400000, JSON.stringify(afterDup));
  const riskBanner = await ev('(() => { const n = document.querySelector("[data-role=\\"cost-risk-banner\\"]"); return n ? { hidden: n.hidden, text: String(n.innerText || n.textContent || ""), restricted: document.querySelector(".products-admin-page").getAttribute("data-cost-restricted") } : null; })()');
  check('6-3 商品管理页出现限制通知横幅（data-cost-restricted=1）：含「成本凭证受限」「暂停用于保底至 YYYY-MM-DD」「期间仅目录 / 同规格参考成本可用于保底，且不可提交新的成本凭证」', riskBanner && riskBanner.hidden === false && riskBanner.restricted === '1' && riskBanner.text.includes('成本凭证受限') && riskBanner.text.includes('自报批次成本暂停用于保底至') && /暂停用于保底至 \d{4}-\d{2}-\d{2}/.test(riskBanner.text) && riskBanner.text.includes('不可提交新的成本凭证') && riskBanner.text.includes('年') && riskBanner.text.includes('2 次'), riskBanner && riskBanner.text.slice(0, 160));
  await shot('r3-07-products-admin-cost-risk-banner.png');
  // 限制期内再次尝试提交成本（切回小番茄批次）
  await clearToast(); await setVal('[data-role="product-select"]', 'p-1003');
  await waitUntil(() => exists(adminTomato + ' [data-action="save-cost"]'), 'tomato editor again');
  await fillEvidence(adminTomato, { type: 'other', ref: 'TRY-RESTRICTED-1', invoiceNo: '', issuer: '某包装有限公司', date: '2026-12-23', amount: '16.00', qty: '2', unit: '件', note: '限制期内尝试提交' });
  await setIn(adminTomato, 'cost-yuan', '8.00');
  await clearToast(); await clickIn(adminTomato, '[data-action="save-cost"]');
  await waitToast('暂停用于保底至');
  const tryToast = await txt('#toast-root');
  const stillOld = await js('const b = JSON.parse(localStorage.getItem("sxg:factory:batches") || "[]").find((x) => x.batchId === ' + JSON.stringify(ids['p-1003']) + '); return { ref: b.costEvidence.referenceNo, cost: b.costCents, records: JSON.parse(localStorage.getItem("sxg:cost:risk") || "null").merchants["u-13700137000"].records.length };');
  check('6-4 限制期内再次提交成本被拦截：toast 含「暂停用于保底至 … 期间不可提交新的成本凭证，且仅平台已核验的批次成本可补」；批次成本/凭证保持上一次（SELF-CUA-1/770），失信仍 2 条不新增', tryToast.includes('暂停用于保底至') && tryToast.includes('不可提交新的成本凭证') && tryToast.includes('仅平台已核验的批次成本可补') && !tryToast.includes('参考成本可用于保底') && stillOld.ref === 'SELF-CUA-1' && stillOld.cost === 770 && stillOld.records === 2, tryToast.replace(/\s+/g, ' ').slice(0, 180));
  await shot('r3-08-products-admin-restricted-submit-blocked.png');
  const adminText = await pageText();
  check('6-5 商品管理页（商家页）全程不出现「可疑 / 基线 / 估算」字样（含限制横幅与驳回原因）', !FORBIDDEN_MERCHANT.test(adminText), (adminText.match(/可疑|基线|估算/g) || []).join(','));

  section('7. 平台监督页：受限商家 / 原因 / 解除日期 / 失信记录 / 撤销按钮');
  await nav('#/cost-supervision', 1200);
  await waitUntil(() => exists('[data-role="cost-risk-list"] [data-role="cost-risk-item"]'), 'cost risk visible');
  const riskText = await txt('[data-role="cost-risk-list"]');
  check('7-1 平台「商家成本失信限制」显示限制生效中：商家 u-13700137000（生产经理老周）/ 自然年有效失信 2/2 次 / 限制解除日期（30 天后）/ 原因 / 2 条失信记录（批次/凭证号/发票号/codes/reason）/ 「撤销该失信记录（误判）」按钮', riskText.includes('u-13700137000') && riskText.includes('生产经理老周') && riskText.includes('限制生效中') && riskText.includes('2 / 2 次') && riskText.includes('限制解除日期') && riskText.includes('暂停自报成本用于保底') && riskText.includes('SELF-CUA-1') && riskText.includes('INV-DUP-CUA') && riskText.includes('EVIDENCE_SELF_ISSUED') && riskText.includes('INVOICE_DUPLICATE') && riskText.includes('撤销该失信记录（误判）'), riskText.replace(/\s+/g, ' ').slice(0, 220));
  const settleText = await txt('[data-role="settlements-list"]');
  check('7-2 平台结算一览展示 R2/R3 字段：蓝莓未校准 BASELINE_UNCALIBRATED（不降 cap）/ 五常大米 suspicious（低批 cap ¥60）/ 自动核对结论与当前凭证已核验', settleText.includes('未校准 BASELINE_UNCALIBRATED') && settleText.includes('suspicious（低批 cap ¥60）') && settleText.includes('自动核对') && settleText.includes('已核验'), settleText.replace(/\s+/g, ' ').slice(0, 200));
  const overflow = await js('return { sw: document.documentElement.scrollWidth, iw: window.innerWidth };');
  check('7-3 监督页桌面无横向溢出', overflow.sw <= overflow.iw + 1, JSON.stringify(overflow));
  await shot('r3-09-platform-supervision-cost-risk-restricted.png');

  section('8. 收尾');
  check('8-1 全程无未处理页面异常（Runtime.exceptionThrown = 0）', cdp.exceptions.length === 0, cdp.exceptions.slice(0, 2).join(' | '));
  const realConsoleErrors = cdp.consoleErrors.filter((line) => !/favicon|Failed to load resource.*404/i.test(line));
  check('8-2 控制台无业务错误（忽略 favicon/静态 404）', realConsoleErrors.length === 0, realConsoleErrors.slice(0, 3).join(' | '));
  check('8-3 R3 截图齐全（11 张：r3-01/02/03/04/05/05b/05c/06/07/08/09）', screenshots.length >= 11, screenshots.join(', '));
  const failed = results.filter((r) => !r.ok);
  console.log('\n===== production-integrity-cua (R2/R3) 汇总 =====');
  console.log('通过 ' + (results.length - failed.length) + ' 项，失败 ' + failed.length + ' 项；截图 ' + screenshots.length + ' 张');
  writeFileSync(path.join(OUT_DIR, 'cua-r3-result.json'), JSON.stringify({ at: new Date().toISOString(), url: BASE, chrome: version.Browser, profile: path.basename(profileDir), passed: results.length - failed.length, failed: failed.length, results, screenshots }, null, 2), 'utf8');
  if (failed.length) process.exitCode = 1;
}

main().catch((error) => { console.error('✗ CUA 运行异常：', error && error.stack || error); process.exitCode = 1; }).finally(async () => {
  try { if (cdp && cdp.ws) cdp.ws.close(); } catch (e) { /* ignore */ }
  await sleep(200);
  try { if (chromeProc && !chromeProc.killed) chromeProc.kill(); } catch (e) { /* ignore */ }
  try { if (serverProc && !serverProc.killed) serverProc.kill(); } catch (e) { /* ignore */ }
});
