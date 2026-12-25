#!/usr/bin/env node
/**
 * 制度C · 真实 Chrome 端到端走查（零依赖：Node 内置 + 真实 Headless Chrome + CDP）
 * 运行：node tools/after-sale-fulfillment-cua.mjs [--port 5188] [--cdp 9588] [--out <dir>]
 *
 * 三条真实 UI 闭环（买家 / 工厂均用应用自身接口建会话，其余全部通过真实点击 / 输入驱动页面）：
 *   ① 买家购物车结算下单 → 工厂履约台看到新订单 + 通知 → 标记生产完工（API，等价于批次完工 hook）→ 填物流发货
 *      → 买家收到「商家已发货」通知 / 订单配送中 → 确认收货 → 已完成；
 *   ② 买家 paid 订单申请退款（空原因校验）→ 工厂空备注拒绝被拦截 → 填原因拒绝 → 买家看到拒绝原因并再次申请
 *      → 工厂同意退款 → 已退款 + 通知 + 库存只回补一次（重复审核被拒且库存不变）；
 *   ③ 工厂发货 → 买家申请退货退款 → 工厂同意 → 买家填退货物流（期间确认收货被 API 拒绝 AFTER_SALE_ACTIVE）
 *      → 工厂确认收货并退款 → 已退款 + 通知 + 库存只回补一次（重复确认被拒且库存不变）。
 * 另：桌面 1280 / 移动 390 无横向溢出、通知全部已读、真实走查 0 未处理异常。
 * 截图与结果 JSON 写入 --out（默认 .dsh/artifacts/dingqigou-20261221/after-sales）。
 * 不修改业务代码、不重建 exe、不 push。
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
const PORT = Number(argOf('port', 5188));
const CDP_PORT = Number(argOf('cdp', 9588));
const OUT_DIR = path.resolve(argOf('out', path.join(ROOT, '../../../.dsh/artifacts/dingqigou-20261221/after-sales')));
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);
const BASE = 'http://127.0.0.1:' + PORT + '/';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const portFree = (port) => new Promise((resolve) => {
  const srv = createServer();
  srv.once('error', () => resolve(false));
  srv.once('listening', () => srv.close(() => resolve(true)));
  srv.listen(port, '127.0.0.1');
});
const httpText = (url) => new Promise((resolve, reject) => {
  const req = http.get(url, (res) => { let data = ''; res.on('data', (chunk) => (data += chunk)); res.on('end', () => resolve({ status: res.statusCode, body: data })); });
  req.on('error', reject);
  req.setTimeout(1500, () => { req.destroy(new Error('timeout')); });
});
const httpJson = async (url) => JSON.parse((await httpText(url)).body || '{}');

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.exceptions = [];
    this.consoleErrors = [];
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (error) { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const pending = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) pending.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else pending.resolve(msg.result);
        return;
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const details = msg.params && msg.params.exceptionDetails;
        this.exceptions.push(String((details && details.exception && details.exception.description) || (details && details.text) || 'unknown'));
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params && msg.params.type === 'error') {
        this.consoleErrors.push((msg.params.args || []).map((arg) => (arg.value !== undefined ? arg.value : arg.description || '')).join(' '));
      }
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.seq;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try { this.ws.send(JSON.stringify(payload)); } catch (error) { reject(error); }
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP timeout: ' + method)); }
      }, 30000);
    });
  }
}

const results = [];
const screenshots = [];
function check(name, ok, detail = '') {
  const pass = Boolean(ok);
  results.push({ name, ok: pass, detail: String(detail === undefined ? '' : detail).slice(0, 500) });
  console.log((pass ? '  ✓ ' : '  ✗ ') + name + (detail !== '' && detail !== undefined ? '   [' + String(detail).slice(0, 240) + ']' : ''));
  return pass;
}
function section(title) { console.log('\n══ ' + title + ' ' + '═'.repeat(Math.max(0, 50 - title.length))); }

let cdp = null;
let sid = null;
let serverProc = null;
let chromeProc = null;

async function waitComplete(tries = 80) {
  for (let i = 0; i < tries; i += 1) {
    await sleep(100);
    try {
      const r = await cdp.send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true }, sid);
      if (r && r.result && r.result.value === 'complete') return true;
    } catch (error) { /* 忽略 */ }
  }
  return false;
}
async function ev(expression, awaitPromise = false) {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true }, sid);
  if (r && r.exceptionDetails) {
    throw new Error('page eval exception: ' + String((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
  }
  return r && r.result ? r.result.value : undefined;
}
const js = (body) => ev('(async () => { ' + body + ' })()', true);
async function nav(hash, settle = 700) {
  await cdp.send('Page.navigate', { url: BASE + '?t=' + Date.now() + '-' + Math.random().toString(36).slice(2) + hash }, sid);
  await waitComplete();
  await sleep(settle);
}
async function waitUntil(fn, desc, timeout = 10000) {
  const start = Date.now();
  let lastError = null;
  while (Date.now() - start < timeout) {
    try { if (await fn()) return true; } catch (error) { lastError = error; }
    await sleep(110);
  }
  throw new Error('timeout waiting: ' + desc + (lastError ? ' (' + lastError.message + ')' : ''));
}
const exists = (sel) => ev('!!document.querySelector(' + JSON.stringify(sel) + ')');
const countSel = (sel) => ev('document.querySelectorAll(' + JSON.stringify(sel) + ').length');
const txt = (sel) => ev('(() => { const el = document.querySelector(' + JSON.stringify(sel) + '); return el ? String(el.innerText || el.textContent || "") : ""; })()');
async function setVal(sel, value) {
  const r = await js('const el = document.querySelector(' + JSON.stringify(sel) + '); if (!el) return "NOELEM"; el.focus(); el.value = ' + JSON.stringify(value) + '; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return "ok";');
  if (r !== 'ok') throw new Error('setVal failed ' + sel + ' → ' + r);
}
async function clickSel(sel) {
  const r = await js('const el = document.querySelector(' + JSON.stringify(sel) + '); if (!el) return "NOELEM"; if (el.disabled) return "DISABLED"; el.click(); return "ok";');
  if (r !== 'ok') throw new Error('click failed ' + sel + ' → ' + r);
}
async function waitToast(substr, timeout = 6000) {
  await waitUntil(async () => (await txt('[data-role="toast"]')).includes(substr), 'toast containing ' + substr, timeout);
}
async function waitText(sel, substr, timeout = 10000) {
  await waitUntil(async () => (await txt(sel)).includes(substr), sel + ' includes ' + substr, timeout);
}
async function waitGone(sel, timeout = 10000) {
  await waitUntil(async () => !(await exists(sel)), 'gone ' + sel, timeout);
}
async function shot(name, full = true) {
  let params = { format: 'png' };
  if (full) {
    const m = await cdp.send('Page.getLayoutMetrics', {}, sid);
    const cs = m.cssContentSize || m.contentSize;
    params = {
      format: 'png', captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: Math.ceil(cs.width), height: Math.min(Math.ceil(cs.height), 6500), scale: 1 },
    };
  }
  const r = await cdp.send('Page.captureScreenshot', params, sid);
  writeFileSync(path.join(OUT_DIR, name), Buffer.from(r.data, 'base64'));
  screenshots.push(name);
}
async function overflow() {
  return js('return { scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth, bodyWidth: document.body.scrollWidth };');
}
const cardSel = (orderId) => '[data-role="order-card"][data-order-id="' + orderId + '"]';
const asCardSel = (orderId, status) => '[data-role="after-sale-card"][data-order-id="' + orderId + '"]' + (status ? '[data-status="' + status + '"]' : '');
const pendingSel = (orderId) => '[data-role="pending-ship-card"][data-order-id="' + orderId + '"]';
const shippingSel = (orderId) => '[data-role="shipping-card"][data-order-id="' + orderId + '"]';

async function loginAs(phone) {
  const ok = await js('const api = (await import("/src/js/api/mock-api.js")).default; await api.logout(); const r = await api.loginByPassword({ phone: ' + JSON.stringify(phone) + ', password: "Sxg12345", remember: true }); return r.ok === true;');
  if (!ok) throw new Error('login failed ' + phone);
  return ok;
}
async function stockOf(productId) {
  return js('const list = JSON.parse(localStorage.getItem("sxg:products") || "[]"); const p = list.find((item) => item.id === ' + JSON.stringify(productId) + '); return p ? Number(p.stock) || 0 : -1;');
}
async function placeOrderViaUI(qty) {
  const before = await js('return JSON.parse(localStorage.getItem("sxg:orders:u-13800138000") || "[]").map((o) => o.id);');
  const addRes = JSON.parse(await js('const api = (await import("/src/js/api/mock-api.js")).default; const r = await api.addToCart({ productId: "p-1012", specId: "s-150", qty: ' + qty + ' }); return JSON.stringify(r.ok ? { ok: true } : { ok: false, err: r.error });'));
  if (!addRes.ok) throw new Error('addToCart failed ' + JSON.stringify(addRes));
  await nav('#/cart', 800);
  await waitUntil(async () => (await exists('[data-role="cart-summary"]:not([hidden]) [data-action="checkout"]:not([disabled])')) && (await countSel('.cart-line')) > 0, 'cart loaded and checkout enabled');
  await sleep(200);
  await clickSel('[data-role="cart-summary"] [data-action="checkout"]');
  await waitUntil(async () => exists('[data-role="modal"]'), 'checkout modal');
  await setVal('[data-field="receiverName"] [data-control]', '林小满');
  await setVal('[data-field="receiverPhone"] [data-control]', '13800138000');
  await setVal('[data-field="receiverAddress"] [data-control]', '上海市浦东新区张江路 88 号 3 号楼 502');
  await clickSel('[data-action="modal-confirm"]');
  // 现行结算流程：确认订单 → 支付选择/确认页（#/pay/:draft，草稿不建单）→ 点击「模拟支付成功并创建订单」→ 订单页
  await waitUntil(async () => String(await ev('location.hash')).startsWith('#/pay/') && (await countSel('[data-role="payment-page"][data-state="ready"]')) > 0, 'payment page ready', 15000);
  await sleep(350);
  await clickSel('[data-role="confirm-payment"]');
  await waitUntil(async () => String(await ev('location.hash')).startsWith('#/orders') && (await countSel('.order-card')) > 0, 'orders page after payment confirm', 15000);
  await sleep(600);
  const afterIds = await js('return JSON.parse(localStorage.getItem("sxg:orders:u-13800138000") || "[]").map((o) => o.id);');
  const newId = afterIds.find((id) => !before.includes(id));
  if (!newId) throw new Error('new order id not found');
  await waitUntil(async () => exists(cardSel(newId)), 'order card ' + newId);
  return newId;
}
async function cardStatus(orderId) {
  return ev('(() => { const c = document.querySelector(' + JSON.stringify(cardSel(orderId)) + '); return c ? c.dataset.status : ""; })()');
}

async function main() {
  const chrome = CHROME_CANDIDATES.find((candidate) => existsSync(candidate));
  if (!chrome) { console.error('✗ 未找到 Chrome / Edge，可设置 CHROME_PATH'); process.exitCode = 2; return; }
  mkdirSync(OUT_DIR, { recursive: true });
  const startedAt = new Date().toISOString();
  console.log('▸ 目标 ' + BASE + ' ｜输出 ' + OUT_DIR);
  if (await portFree(PORT)) {
    serverProc = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
    let up = false;
    for (let i = 0; i < 60; i += 1) {
      try { const r = await httpText(BASE); if (r.status === 200) { up = true; break; } } catch (error) { /* retry */ }
      await sleep(200);
    }
    if (!up) { console.error('✗ 静态服务器未能在端口 ' + PORT + ' 启动'); process.exitCode = 2; return; }
  } else {
    console.log('▸ 端口 ' + PORT + ' 已有服务，直接复用');
  }
  const profileDir = path.join(OUT_DIR, 'chrome-profile-after-sales-' + Date.now());
  chromeProc = spawn(chrome, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
    '--disable-extensions', '--mute-audio', '--remote-debugging-port=' + CDP_PORT, '--user-data-dir=' + profileDir, 'about:blank',
  ], { stdio: 'ignore' });
  let version = null;
  for (let i = 0; i < 80; i += 1) {
    try { version = await httpJson('http://127.0.0.1:' + CDP_PORT + '/json/version'); if (version && version.webSocketDebuggerUrl) break; } catch (error) { /* retry */ }
    await sleep(250);
  }
  if (!version || !version.webSocketDebuggerUrl) { console.error('✗ 无法连接 Chrome 调试端口 ' + CDP_PORT); process.exitCode = 2; return; }
  console.log('▸ ' + version.Browser);
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
  cdp = new CDP(ws);
  const target = await cdp.send('Target.createTarget', { url: 'about:blank' });
  sid = (await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: true })).sessionId;
  await cdp.send('Page.enable', {}, sid);
  await cdp.send('Runtime.enable', {}, sid);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1100, deviceScaleFactor: 1, mobile: false }, sid);

  // 清库 → 重新种子化（真实应用流程）
  await nav('#/', 700);
  await ev('localStorage.clear(); sessionStorage.clear();');
  await nav('#/', 900);
  await waitUntil(async () => (await countSel('.order-card, [data-role="order-card"]')) >= 0 && (await exists('[data-role="app-header"]')), 'app boot');

  /* ══════════ 闭环 ①：下单 → 履约台 → 完工标记 → 发货 → 通知 → 确认收货 ══════════ */
  section('闭环 ①：买家下单 → 工厂履约台 → 完工标记 → 发货 → 买家确认收货');
  await loginAs('13800138000');
  await nav('#/', 800);
  const orderId1 = await placeOrderViaUI(2);
  check('①-1 买家购物车结算真实下单成功（订单号 ' + orderId1 + '）', /^SO\d{12}$/.test(orderId1));
  await sleep(500);
  const b1Status = await cardStatus(orderId1);
  const b1Tag = await txt(cardSel(orderId1) + ' [data-role="order-status"]');
  check('①-2 买家订单卡：状态待发货、出现「申请退款」入口、无售后徽标', b1Status === 'paid' && b1Tag.trim() === '待发货' && (await txt(cardSel(orderId1) + ' [data-action="apply-after-sale"]')).includes('申请退款') && (await countSel(cardSel(orderId1) + ' [data-role="after-sale-badge"]')) === 0);
  const b1Notice = await txt('[data-role="orders-notifications"]');
  check('①-3 买家订单页顶部通知条：未读 + 「订单已支付，等待商家发货」+ 全部已读按钮', (await ev('document.querySelector(\'[data-role="orders-notifications"]\').hidden')) === false && b1Notice.includes('订单已支付，等待商家发货') && b1Notice.includes('未读') && (await exists('[data-action="notifications-read-all"]')), b1Notice.replace(/\s+/g, ' ').slice(0, 90));
  await shot('01-buyer-order-paid-notification.png');

  // 切工厂 → 履约台
  await loginAs('13700137000');
  await nav('#/fulfillment', 900);
  await waitUntil(async () => exists(pendingSel(orderId1)), 'factory pending card ' + orderId1);
  const f1Title = await txt('h1');
  check('①-4 工厂账号可访问 #/fulfillment（h1=订单履约与售后）', f1Title.trim() === '订单履约与售后');
  const f1Notice = await txt('[data-role="fulfillment-notifications"]');
  check('①-5 履约台通知区出现「新订单待发货」未读通知（含订单号 / 金额 / 件数）', f1Notice.includes('新订单待发货') && f1Notice.includes(orderId1) && f1Notice.includes('未读') && (await txt('[data-role="fulfillment-notifications"] [data-role="fulfillment-unread"]')).includes('未读'), f1Notice.replace(/\s+/g, ' ').slice(0, 100));
  const p1Text = await txt(pendingSel(orderId1));
  check('①-6 待发货卡片：买家掩码 / 收货信息 / 商品数量 / 金额 / 完工标记（生产未就绪）且不含原始手机号', p1Text.includes('138****8000') && p1Text.includes('林小满') && p1Text.includes('上海市浦东新区张江路 88 号 3 号楼 502') && p1Text.includes('× 2') && p1Text.includes('共 2 件') && p1Text.includes('¥') && p1Text.includes('生产未就绪') && !p1Text.includes('13800138000'));
  check('①-7 待发货统计卡与待发货列表一致，完工待发=0', Number((await txt('[data-stat="pendingShip"] [data-role="stat-value"]')).trim()) === (await countSel('[data-role="pending-ship-card"]')) && (await txt('[data-stat="readyToShip"] [data-role="stat-value"]')).trim() === '0');
  const ov1 = await overflow();
  check('①-8 履约台桌面 1280 无横向溢出', ov1.scrollWidth <= ov1.innerWidth + 1, JSON.stringify(ov1));
  await shot('02-factory-fulfillment-new-order.png');

  // 标记 productionReady（通过 API，等价于生产批次完工 hook）
  const readyRes = JSON.parse(await js('const api = (await import("/src/js/api/mock-api.js")).default; const r = await api.markOrderProductionReady(' + JSON.stringify(orderId1) + ', { batchId: "BATCH-DEMO-001" }); return JSON.stringify({ ok: r.ok, changed: r.data && r.data.changed, code: r.error && r.error.code });'));
  check('①-9 工厂调用 markOrderProductionReady 成功（changed=true）', readyRes.ok === true && readyRes.changed === true, JSON.stringify(readyRes));
  await clickSel('[data-action="fulfillment-refresh"]');
  await waitUntil(async () => exists(pendingSel(orderId1) + '[data-production-ready="1"]'), 'pending card productionReady=1');
  const p1Ready = await txt(pendingSel(orderId1));
  check('①-10 刷新后待发货卡片显示「工厂已完工入库」+ 批次号，统计「完工待发」=1', p1Ready.includes('工厂已完工入库') && p1Ready.includes('BATCH-DEMO-001') && (await txt('[data-stat="readyToShip"] [data-role="stat-value"]')).trim() === '1');
  await shot('03-factory-production-ready.png');

  // 填物流并点击发货
  await setVal(pendingSel(orderId1) + ' [data-field="carrier"]', '顺丰速运');
  await setVal(pendingSel(orderId1) + ' [data-field="trackingNo"]', 'SF20261224001');
  await clickSel(pendingSel(orderId1) + ' [data-action="ship-order"]');
  await waitToast('已发货并通知买家');
  await waitUntil(async () => exists(shippingSel(orderId1)) && !(await exists(pendingSel(orderId1))), 'order moved to shipping list');
  const shipText1 = await txt(shippingSel(orderId1));
  check('①-11 点击「发货并通知买家」→ toast 成功、进入运输中列表、物流单号落卡', shipText1.includes('顺丰速运') && shipText1.includes('SF20261224001') && shipText1.includes('配送中') && shipText1.includes('待买家确认收货'), shipText1.replace(/\s+/g, ' ').slice(0, 110));
  check('①-12 运输中卡片含订单时间线（下单 / 已支付 / 工厂完工入库 / 商家已发货）', shipText1.includes('订单已创建') && shipText1.includes('订单已支付') && shipText1.includes('工厂完工入库') && shipText1.includes('商家已发货'));
  await shot('04-factory-order-shipped.png');

  // 切买家 → 通知 / 配送中 → 确认收货
  await loginAs('13800138000');
  await nav('#/orders', 900);
  await waitUntil(async () => exists(cardSel(orderId1)), 'buyer card after ship');
  const b1Notice2 = await txt('[data-role="orders-notifications"]');
  const b1ShipUnread = await countSel('[data-action="notification-open"].is-unread');
  check('①-13 买家收到「商家已发货」未读通知（含承运商 / 运单号），当前页有未读高亮', b1Notice2.includes('商家已发货') && b1Notice2.includes('顺丰速运') && b1Notice2.includes('SF20261224001') && b1Notice2.includes('未读') && b1ShipUnread > 0, '未读条数=' + b1ShipUnread);
  check('①-14 买家订单卡：配送中 + 物流行 + 确认收货 / 申请售后 / 查看物流可见', (await cardStatus(orderId1)) === 'shipped' && (await txt(cardSel(orderId1) + ' [data-role="order-status"]')).trim() === '配送中' && (await txt(cardSel(orderId1) + ' [data-role="order-shipping"]')).includes('SF20261224001') && (await exists(cardSel(orderId1) + ' [data-action="confirm-receive"]')) && (await txt(cardSel(orderId1) + ' [data-action="apply-after-sale"]')).includes('申请售后') && (await exists(cardSel(orderId1) + ' [data-action="view-logistics"]')));
  await shot('05-buyer-shipped-notification.png');
  await clickSel(cardSel(orderId1) + ' [data-action="confirm-receive"]');
  await waitUntil(async () => exists('[data-role="modal"]'), 'receive modal');
  await clickSel('[data-action="modal-confirm"]');
  await waitUntil(async () => (await cardStatus(orderId1)) === 'done', 'order done');
  check('①-15 确认收货后订单变为已完成', (await txt(cardSel(orderId1) + ' [data-role="order-status"]')).trim() === '已完成');
  await shot('06-buyer-order-done.png');

  /* ══════════ 闭环 ②：仅退款 申请 → 拒绝 → 再申请 → 同意 → 已退款 + 库存一次 + 通知 ══════════ */
  section('闭环 ②：paid 仅退款（拒绝 → 再次申请 → 同意 → 已退款 / 通知 / 库存只回补一次）');
  const orderId2 = await placeOrderViaUI(3);
  check('②-1 第二单下单成功（' + orderId2 + '，paid）', (await cardStatus(orderId2)) === 'paid');
  await clickSel(cardSel(orderId2) + ' [data-action="apply-after-sale"]');
  await waitUntil(async () => exists('[data-role="modal"]'), 'apply modal');
  const modalTitle2 = await txt('.modal__title');
  const modalBody2 = await txt('[data-role="modal-body"]');
  check('②-2 申请退款弹窗：类型仅退款 / 全额（演示）/ 原因必填', modalTitle2.includes('申请退款') && modalBody2.includes('仅退款') && modalBody2.includes('全额') && modalBody2.includes('演示') && (await exists('[data-role="after-sale-reason"]')));
  await clickSel('[data-action="modal-confirm"]');
  await waitUntil(async () => exists('[data-role="modal-error"].is-visible'), 'empty reason modal error');
  const emptyErr = await txt('[data-role="modal-error"]');
  check('②-3 原因留空提交被拦截：弹窗错误可见且包含「至少 2 个字」，弹窗仍打开', emptyErr.includes('至少 2 个字') && (await exists('[data-role="modal"]')), emptyErr);
  await shot('07-buyer-refund-reason-required.png', false);
  await setVal('[data-role="after-sale-reason"]', '不想要了，申请退款演示');
  await clickSel('[data-action="modal-confirm"]');
  await waitToast('售后申请已提交');
  await waitGone('[data-role="modal"]');
  await waitUntil(async () => (await txt(cardSel(orderId2) + ' [data-role="after-sale-badge"]')).includes('售后处理中：待商家处理'), 'refund pending badge');
  const b2Pending = await txt(cardSel(orderId2));
  check('②-4 提交后订单卡：徽标「售后处理中：待商家处理」+ 提示待商家处理，且不再显示确认收货 / 申请退款', b2Pending.includes('售后处理中：待商家处理') && b2Pending.includes('待商家处理') && (await countSel(cardSel(orderId2) + ' [data-action="confirm-receive"]')) === 0 && (await countSel(cardSel(orderId2) + ' [data-action="apply-after-sale"]')) === 0);
  check('②-5 pending 时可撤销 + 可展开「查看售后进度」', (await exists(cardSel(orderId2) + ' [data-action="after-sale-cancel"]')) && (await exists(cardSel(orderId2) + ' [data-action="toggle-after-sale"]')));
  await clickSel(cardSel(orderId2) + ' [data-action="toggle-after-sale"]');
  await waitUntil(async () => exists(cardSel(orderId2) + ' [data-role="after-sale-panel"]:not([hidden])'), 'after-sale panel expanded');
  const b2Panel = await txt(cardSel(orderId2) + ' [data-role="after-sale-panel"]');
  check('②-6 展开售后进度：显示 type/状态/原因/时间线事件（买家申请）', b2Panel.includes('售后进度 · 仅退款') && b2Panel.includes('待商家处理') && b2Panel.includes('不想要了，申请退款演示') && b2Panel.includes('买家申请「仅退款」'));
  await shot('08-buyer-refund-pending.png');

  // 切工厂 → 拒绝（先空备注被拦）
  await loginAs('13700137000');
  await nav('#/fulfillment', 900);
  await waitUntil(async () => exists(asCardSel(orderId2, 'pending')), 'factory after-sale pending card');
  check('②-7 工厂履约台：售后处理出现 pending 卡片（仅退款 / 待商家处理）', (await txt(asCardSel(orderId2, 'pending') + ' .fulfillment-card__ident')).includes('售后单 AS') && (await txt(asCardSel(orderId2, 'pending') + ' .fulfillment-card__tags')).includes('仅退款') && (await txt(asCardSel(orderId2, 'pending') + ' .fulfillment-card__tags')).includes('待商家处理'));
  const f2Notice = await txt('[data-role="fulfillment-notifications"]');
  check('②-8 工厂收到「新售后申请」未读通知（含订单号 / 仅退款 / 原因）', f2Notice.includes('新售后申请') && f2Notice.includes(orderId2) && f2Notice.includes('仅退款') && f2Notice.includes('不想要了'), f2Notice.replace(/\s+/g, ' ').slice(0, 110));
  const f2Card = await txt(asCardSel(orderId2, 'pending'));
  check('②-9 pending 售后卡：买家掩码 / 收货信息 / 商品 / 金额 / 原因 / 时间线 / 同意退款+拒绝申请按钮', f2Card.includes('138****8000') && f2Card.includes('林小满') && f2Card.includes('¥') && f2Card.includes('仅退款') && f2Card.includes('待商家处理') && f2Card.includes('不想要了，申请退款演示') && f2Card.includes('买家申请') && (await exists(asCardSel(orderId2, 'pending') + ' [data-action="approve-after-sale"]')) && (await exists(asCardSel(orderId2, 'pending') + ' [data-action="reject-after-sale"]')));
  check('②-10 有 active 售后的 paid 订单不出现在待发货列表（不显示可发货按钮）', (await countSel(pendingSel(orderId2))) === 0 && (await countSel('[data-role="pending-ship-card"]')) === 0);
  check('②-11 统计：售后待处理=1，待发货=0', (await txt('[data-stat="afterSalePending"] [data-role="stat-value"]')).trim() === '1' && (await txt('[data-stat="pendingShip"] [data-role="stat-value"]')).trim() === '0');
  await shot('09-factory-after-sale-pending.png');
  await clickSel(asCardSel(orderId2, 'pending') + ' [data-action="reject-after-sale"]');
  await waitToast('拒绝售后必须填写原因（至少 2 个字）');
  check('②-12 拒绝时空备注被拦截：错误 toast 可见且卡片仍 pending', (await exists(asCardSel(orderId2, 'pending'))) && (await txt('[data-role="toast"]')).includes('至少 2 个字'));
  await shot('10-factory-reject-note-required.png', false);
  await setVal(asCardSel(orderId2, 'pending') + ' [data-role="after-sale-note"]', '商品已备货，暂不支持无理由退款');
  await clickSel(asCardSel(orderId2, 'pending') + ' [data-action="reject-after-sale"]');
  await waitToast('已拒绝售后申请');
  await waitUntil(async () => exists(asCardSel(orderId2, 'rejected')), 'after-sale rejected card');
  const f2Rejected = await txt(asCardSel(orderId2, 'rejected'));
  check('②-13 填写原因后拒绝成功：卡片进入已拒绝历史，显示拒绝原因与商家已拒绝', f2Rejected.includes('商家已拒绝') && f2Rejected.includes('拒绝原因') && f2Rejected.includes('商品已备货，暂不支持无理由退款') && f2Rejected.includes('商家拒绝售后：商品已备货'));
  check('②-14 拒绝后订单主状态仍 paid（不退款、不回补库存）', (await stockOf('p-1012')) >= 0 && (await js('const list = JSON.parse(localStorage.getItem("sxg:orders:u-13800138000") || "[]"); const o = list.find((x) => x.id === ' + JSON.stringify(orderId2) + '); return o.status === "paid" && o.afterSales[0].status === "rejected" && o.afterSales[0].stockRestored === false;')) === true);
  await shot('11-factory-after-sale-rejected.png');

  // 切买家：看到被拒原因 + 可重新申请
  await loginAs('13800138000');
  await nav('#/orders', 900);
  await waitUntil(async () => exists(cardSel(orderId2)), 'buyer card order2');
  const b2Rejected = await txt(cardSel(orderId2));
  check('②-15 买家订单卡：徽标「商家已拒绝」+ 拒绝原因提示 + 再次出现「申请退款」按钮', b2Rejected.includes('商家已拒绝') && b2Rejected.includes('商品已备货，暂不支持无理由退款') && (await txt(cardSel(orderId2) + ' [data-action="apply-after-sale"]')).includes('申请退款') && (await exists(cardSel(orderId2) + ' [data-action="toggle-after-sale"]')));
  await clickSel(cardSel(orderId2) + ' [data-action="toggle-after-sale"]');
  await waitUntil(async () => exists(cardSel(orderId2) + ' [data-role="after-sale-panel"]:not([hidden])'), 'rejected panel expanded');
  const b2RejPanel = await txt(cardSel(orderId2) + ' [data-role="after-sale-panel"]');
  check('②-16 售后进度面板：显示拒绝原因与完整时间线（申请 → 拒绝）', b2RejPanel.includes('拒绝原因：商品已备货，暂不支持无理由退款') && b2RejPanel.includes('商家拒绝售后：商品已备货，暂不支持无理由退款') && b2RejPanel.includes('买家申请「仅退款」'));
  await shot('12-buyer-rejected-can-reapply.png');
  const oldAsId = await ev('document.querySelector(' + JSON.stringify(cardSel(orderId2) + ' [data-role="after-sale-panel"]') + ').dataset.afterSaleId');
  // 再次申请
  await clickSel(cardSel(orderId2) + ' [data-action="apply-after-sale"]');
  await waitUntil(async () => exists('[data-role="modal"]'), 'reapply modal');
  await setVal('[data-role="after-sale-reason"]', '再申请：确认不想要了');
  await clickSel('[data-action="modal-confirm"]');
  await waitToast('售后申请已提交');
  await waitGone('[data-role="modal"]');
  await waitUntil(async () => (await txt(cardSel(orderId2) + ' [data-role="after-sale-badge"]')).includes('售后处理中：待商家处理') && (await ev('document.querySelector(' + JSON.stringify(cardSel(orderId2) + ' [data-role="after-sale-panel"]') + ').dataset.afterSaleId')) !== oldAsId, 'reapplied pending');
  const asId2 = await ev('document.querySelector(' + JSON.stringify(cardSel(orderId2) + ' [data-role="after-sale-panel"]') + ').dataset.afterSaleId');
  check('②-17 被拒后再次申请成功：新售后单号与旧单不同，徽标回到待商家处理', Boolean(asId2) && asId2 !== oldAsId && /^AS\d{16}$/.test(asId2), oldAsId + ' → ' + asId2);
  const stockBeforeRefund2 = await stockOf('p-1012');

  // 切工厂：同意退款
  await loginAs('13700137000');
  await nav('#/fulfillment', 900);
  await waitUntil(async () => exists(asCardSel(orderId2, 'pending')), 'factory second pending AS');
  await clickSel(asCardSel(orderId2, 'pending') + ' [data-action="approve-after-sale"]');
  await waitToast('已同意退款');
  await waitUntil(async () => exists(asCardSel(orderId2, 'refunded')), 'factory refunded card');
  const f2Refunded = await txt(asCardSel(orderId2, 'refunded'));
  check('②-18 工厂同意退款成功：售后进入已退款历史，显示「退款已完成（演示）· 库存已回补」', f2Refunded.includes('已退款') && f2Refunded.includes('退款已完成（演示）') && f2Refunded.includes('库存已回补') && f2Refunded.includes('商家同意退款，退款已完成（演示）'));
  const stockAfterRefund2 = await stockOf('p-1012');
  check('②-19 仅退款库存回补一次：stockBefore+3 === stockAfter', stockAfterRefund2 === stockBeforeRefund2 + 3, stockBeforeRefund2 + ' → ' + stockAfterRefund2);
  check('②-20 履约台统计：售后待处理=0，已完成 2 单（示例已完成单 + 闭环①完成单）/ 已退款 1 单', (await txt('[data-stat="afterSalePending"] [data-role="stat-value"]')).trim() === '0' && (await txt('[data-stat="completedOrRefunded"] [data-role="stat-value"]')).trim() === '2 / 1', await txt('[data-stat="completedOrRefunded"] [data-role="stat-value"]'));
  await shot('13-factory-refund-approved.png');
  // 重复审核 / 重复加库存防护（API 直调，模拟并发重放）
  const replay2 = JSON.parse(await js('const api = (await import("/src/js/api/mock-api.js")).default; const r = await api.decideAfterSale({ orderId: ' + JSON.stringify(orderId2) + ', afterSaleId: ' + JSON.stringify(asId2) + ', approve: true }); const stock = JSON.parse(localStorage.getItem("sxg:products") || "[]").find((p) => p.id === "p-1012").stock; return JSON.stringify({ ok: r.ok, code: r.error && r.error.code, stock });'));
  check('②-21 重复同意退款被拒（AFTER_SALE_STATE_INVALID），库存不变（不会重复加库存）', replay2.ok === false && replay2.code === 'AFTER_SALE_STATE_INVALID' && replay2.stock === stockAfterRefund2, JSON.stringify(replay2));

  // 切买家：已退款 + 通知 + 全部已读
  await loginAs('13800138000');
  await nav('#/orders', 900);
  await waitUntil(async () => exists(cardSel(orderId2)), 'buyer card refunded');
  const b2Refunded = await txt(cardSel(orderId2));
  check('②-22 买家订单卡：主状态「已退款」+ 售后徽标「已退款」+ 无确认收货 / 无再次申请 / 无撤销按钮', (await cardStatus(orderId2)) === 'refunded' && (await txt(cardSel(orderId2) + ' [data-role="order-status"]')).trim() === '已退款' && (await txt(cardSel(orderId2) + ' [data-role="after-sale-badge"]')).trim() === '已退款' && b2Refunded.includes('已退款（演示）') && (await countSel(cardSel(orderId2) + ' [data-action="confirm-receive"], ' + cardSel(orderId2) + ' [data-action="apply-after-sale"], ' + cardSel(orderId2) + ' [data-action="after-sale-cancel"]')) === 0);
  check('②-23 已退款订单保留「再次购买 / 查看明细 / 查看售后进度」', (await exists(cardSel(orderId2) + ' [data-action="buy-again"]')) && (await exists(cardSel(orderId2) + ' [data-action="toggle-detail"]')) && (await exists(cardSel(orderId2) + ' [data-action="toggle-after-sale"]')));
  const b2Notice = await txt('[data-role="orders-notifications"]');
  const b2NotifCheck = JSON.parse(await js('const api = (await import("/src/js/api/mock-api.js")).default; const r = await api.listMyNotifications(); const list = r.data.notifications.filter((n) => n.orderId === ' + JSON.stringify(orderId2) + '); return JSON.stringify({ unread: r.data.unreadCount, titles: list.map((n) => n.title), rejectedBody: (list.find((n) => n.type === "after-sale-rejected") || {}).body || "", refundBody: (list.find((n) => n.type === "after-sale-refunded") || {}).body || "" });'));
  check('②-24 买家通知：已收到拒绝通知（含原因）与「商家同意退款，退款已完成（演示）」通知，通知条展示已退款通知', b2NotifCheck.titles.includes('商家已拒绝售后') && b2NotifCheck.titles.includes('商家同意退款，退款已完成（演示）') && b2NotifCheck.rejectedBody.includes('商家拒绝售后：商品已备货') && b2NotifCheck.refundBody.includes('仅退款') && b2Notice.includes('退款已完成') && b2NotifCheck.unread > 0, JSON.stringify(b2NotifCheck).slice(0, 160));
  await shot('14-buyer-refunded-notification.png');
  // 全部已读（真实点击）
  await clickSel('[data-action="notifications-read-all"]');
  await waitToast('已全部标为已读');
  await waitUntil(async () => (await txt('[data-role="orders-notifications"]')).includes('已全部已读'), 'buyer all read');
  const b2ReadState = JSON.parse(await js('const api = (await import("/src/js/api/mock-api.js")).default; const r = await api.listMyNotifications(); return JSON.stringify({ unread: r.data.unreadCount, allRead: r.data.notifications.every((n) => n.read === true), count: r.data.notifications.length });'));
  check('②-25 点击「全部已读」：toast 成功、未读标签变为已全部已读、API unreadCount=0', b2ReadState.unread === 0 && b2ReadState.allRead === true && b2ReadState.count > 0, JSON.stringify(b2ReadState));
  await shot('15-buyer-notifications-all-read.png', false);

  /* ══════════ 闭环 ③：发货 → 退货退款 → 同意 → 填退货物流 → 确认收货退款 ══════════ */
  section('闭环 ③：shipped 退货退款（申请 → 同意 → 填退货物流 → 确认收货退款 → 已退款 / 库存一次 / 通知）');
  const orderId3 = await placeOrderViaUI(1);
  check('③-1 第三单下单成功（' + orderId3 + '，paid）', (await cardStatus(orderId3)) === 'paid');
  await loginAs('13700137000');
  await nav('#/fulfillment', 900);
  await waitUntil(async () => exists(pendingSel(orderId3)), 'factory pending order3');
  await setVal(pendingSel(orderId3) + ' [data-field="carrier"]', '圆通速递');
  await setVal(pendingSel(orderId3) + ' [data-field="trackingNo"]', 'YT20261224003');
  await clickSel(pendingSel(orderId3) + ' [data-action="ship-order"]');
  await waitToast('已发货并通知买家');
  await waitUntil(async () => exists(shippingSel(orderId3)), 'order3 shipped card');
  check('③-2 工厂发货第三单成功（圆通速递 / YT20261224003）', (await txt(shippingSel(orderId3))).includes('圆通速递') && (await txt(shippingSel(orderId3))).includes('YT20261224003'));

  // 买家：申请退货退款
  await loginAs('13800138000');
  await nav('#/orders', 900);
  await waitUntil(async () => (await cardStatus(orderId3)) === 'shipped', 'buyer card order3 shipped');
  check('③-3 买家订单卡：配送中 + 申请售后入口文案「申请售后」+ 确认收货可见 + 新到「商家已发货」通知', (await txt(cardSel(orderId3) + ' [data-role="order-status"]')).trim() === '配送中' && (await txt(cardSel(orderId3) + ' [data-action="apply-after-sale"]')).trim() === '申请售后' && (await exists(cardSel(orderId3) + ' [data-action="confirm-receive"]')) && (await txt('[data-role="orders-notifications"]')).includes('商家已发货'));
  await clickSel(cardSel(orderId3) + ' [data-action="apply-after-sale"]');
  await waitUntil(async () => exists('[data-role="modal"]'), 'return-refund modal');
  const modalTitle3 = await txt('.modal__title');
  const modalBody3 = await txt('[data-role="modal-body"]');
  check('③-4 已发货订单的售后弹窗：类型退货退款（不可改）/ 全额演示', modalTitle3.includes('申请售后（退货退款）') && modalBody3.includes('退货退款') && modalBody3.includes('由订单状态决定') && modalBody3.includes('全额'));
  await setVal('[data-role="after-sale-reason"]', '商品破损，申请退货退款');
  await clickSel('[data-action="modal-confirm"]');
  await waitToast('售后申请已提交');
  await waitGone('[data-role="modal"]');
  await waitUntil(async () => (await txt(cardSel(orderId3) + ' [data-role="after-sale-badge"]')).includes('售后处理中：待商家处理'), 'order3 pending after-sale');
  const asId3 = await ev('document.querySelector(' + JSON.stringify(cardSel(orderId3) + ' [data-role="after-sale-panel"]') + ').dataset.afterSaleId');
  check('③-5 退货退款申请提交成功：pending，生成售后单 ' + asId3, /^AS\d{16}$/.test(asId3 || ''));
  check('③-6 active 期间买家订单卡的「确认收货」按钮隐藏', (await countSel(cardSel(orderId3) + ' [data-action="confirm-receive"]')) === 0);
  await shot('16-buyer-return-refund-pending.png');

  // 工厂同意退货退款
  await loginAs('13700137000');
  await nav('#/fulfillment', 900);
  await waitUntil(async () => exists(asCardSel(orderId3, 'pending')), 'factory AS3 pending');
  await clickSel(asCardSel(orderId3, 'pending') + ' [data-action="approve-after-sale"]');
  await waitToast('已同意退货退款，等待买家寄回');
  await waitUntil(async () => exists(asCardSel(orderId3, 'approved')), 'factory AS3 approved');
  const f3Approved = await txt(asCardSel(orderId3, 'approved'));
  check('③-7 工厂同意退货退款：卡片变为待买家退货，显示「等待买家寄回商品」，不显示确认收货按钮', f3Approved.includes('待买家退货') && f3Approved.includes('等待买家寄回商品') && (await countSel(asCardSel(orderId3, 'approved') + ' [data-action="confirm-return-refund"]')) === 0);
  await shot('17-factory-return-approved.png');

  // 买家：待寄回 → 填写退货物流（校验）
  await loginAs('13800138000');
  await nav('#/orders', 900);
  await waitUntil(async () => (await txt(cardSel(orderId3) + ' [data-role="after-sale-badge"]')).includes('售后处理中：待寄回'), 'buyer badge approved');
  check('③-8 买家可见：徽标「售后处理中：待寄回」+「填写退货物流」按钮 + 撤销按钮，确认收货仍隐藏', (await exists(cardSel(orderId3) + ' [data-action="after-sale-return"]')) && (await exists(cardSel(orderId3) + ' [data-action="after-sale-cancel"]')) && (await countSel(cardSel(orderId3) + ' [data-action="confirm-receive"]')) === 0);
  const confirmBlocked = JSON.parse(await js('const api = (await import("/src/js/api/mock-api.js")).default; const r = await api.updateOrderStatus({ orderId: ' + JSON.stringify(orderId3) + ', action: "confirm" }); const o = JSON.parse(localStorage.getItem("sxg:orders:u-13800138000") || "[]").find((x) => x.id === ' + JSON.stringify(orderId3) + '); return JSON.stringify({ ok: r.ok, code: r.error && r.error.code, status: o.status });'));
  check('③-9 API 兜底：approved 售后期间确认收货被拒 AFTER_SALE_ACTIVE，主状态仍 shipped', confirmBlocked.ok === false && confirmBlocked.code === 'AFTER_SALE_ACTIVE' && confirmBlocked.status === 'shipped', JSON.stringify(confirmBlocked));
  await shot('18-buyer-return-approved.png');
  await clickSel(cardSel(orderId3) + ' [data-action="after-sale-return"]');
  await waitUntil(async () => exists('[data-role="return-shipment-form"]'), 'return shipment modal');
  await clickSel('[data-action="modal-confirm"]');
  await waitUntil(async () => exists('[data-role="modal-error"].is-visible'), 'return modal error');
  const retErr1 = await txt('[data-role="modal-error"]');
  check('③-10 退货物流弹窗：承运商为空提交被拦截（错误提示可见）', retErr1.includes('请填写退货承运商') && (await exists('[data-role="modal"]')), retErr1);
  await setVal('[data-role="return-carrier"]', '中通快递');
  await clickSel('[data-action="modal-confirm"]');
  await waitUntil(async () => (await txt('[data-role="modal-error"]')).includes('运单号'), 'tracking error');
  const retErr2 = await txt('[data-role="modal-error"]');
  check('③-11 退货运单号为空提交被拦截（错误提示可见）', retErr2.includes('退货运单号长度需为') && (await exists('[data-role="modal"]')), retErr2);
  await shot('19-buyer-return-shipment-validation.png', false);
  await setVal('[data-role="return-tracking-no"]', 'ZT20261224003');
  await clickSel('[data-action="modal-confirm"]');
  await waitToast('退货物流已填写');
  await waitGone('[data-role="modal"]');
  await waitUntil(async () => (await txt(cardSel(orderId3) + ' [data-role="after-sale-badge"]')).includes('售后处理中：已寄回待商家收货'), 'buyer badge returning');
  await clickSel(cardSel(orderId3) + ' [data-action="toggle-after-sale"]');
  await waitUntil(async () => exists(cardSel(orderId3) + ' [data-role="after-sale-panel"]:not([hidden])'), 'returning panel expanded');
  const b3Returning = await txt(cardSel(orderId3));
  check('③-12 填写退货物流成功：徽标「售后处理中：已寄回待商家收货」，显示退货物流，确认收货仍隐藏、撤销按钮消失', b3Returning.includes('已寄回，待商家收货退款') && b3Returning.includes('中通快递') && b3Returning.includes('ZT20261224003') && (await countSel(cardSel(orderId3) + ' [data-action="confirm-receive"], ' + cardSel(orderId3) + ' [data-action="after-sale-cancel"]')) === 0);
  await shot('20-buyer-return-shipped.png');

  // 工厂：待商家收货 → 确认收货并退款
  await loginAs('13700137000');
  await nav('#/fulfillment', 900);
  await waitUntil(async () => exists(asCardSel(orderId3, 'returning')), 'factory AS3 returning');
  const f3Returning = await txt(asCardSel(orderId3, 'returning'));
  check('③-13 工厂售后卡：待商家收货 + 显示买家退货物流（中通快递 / ZT20261224003）+「确认收货并退款」按钮', f3Returning.includes('待商家收货') && f3Returning.includes('中通快递') && f3Returning.includes('ZT20261224003') && f3Returning.includes('买家已寄回') && (await exists(asCardSel(orderId3, 'returning') + ' [data-action="confirm-return-refund"]')));
  check('③-14 统计：待商家收货=1', (await txt('[data-stat="afterSaleReturning"] [data-role="stat-value"]')).trim() === '1');
  await shot('21-factory-returning.png');
  const stockBeforeRefund3 = await stockOf('p-1012');
  await clickSel(asCardSel(orderId3, 'returning') + ' [data-action="confirm-return-refund"]');
  await waitToast('已确认收货并退款（演示）');
  await waitUntil(async () => exists(asCardSel(orderId3, 'refunded')), 'factory AS3 refunded');
  const stockAfterRefund3 = await stockOf('p-1012');
  check('③-15 工厂确认收货并退款：卡片已退款 + 库存回补一次（+1）', stockAfterRefund3 === stockBeforeRefund3 + 1 && (await txt(asCardSel(orderId3, 'refunded'))).includes('退款已完成（演示）'), stockBeforeRefund3 + ' → ' + stockAfterRefund3);
  const replay3 = JSON.parse(await js('const api = (await import("/src/js/api/mock-api.js")).default; const r = await api.confirmAfterSaleReturn({ orderId: ' + JSON.stringify(orderId3) + ', afterSaleId: ' + JSON.stringify(asId3) + ' }); const stock = JSON.parse(localStorage.getItem("sxg:products") || "[]").find((p) => p.id === "p-1012").stock; return JSON.stringify({ ok: r.ok, code: r.error && r.error.code, stock });'));
  check('③-16 重复确认收货退款被拒（AFTER_SALE_STATE_INVALID），库存不再增加', replay3.ok === false && replay3.code === 'AFTER_SALE_STATE_INVALID' && replay3.stock === stockAfterRefund3, JSON.stringify(replay3));
  await shot('22-factory-return-refunded.png');

  // 切买家：已退款 + 通知
  await loginAs('13800138000');
  await nav('#/orders', 900);
  await waitUntil(async () => (await cardStatus(orderId3)) === 'refunded', 'buyer card order3 refunded');
  const b3Refunded = await txt(cardSel(orderId3));
  check('③-17 买家订单卡：主状态已退款 + 徽标已退款 + 已退款提示，无确认收货 / 申请售后 / 撤销', (await txt(cardSel(orderId3) + ' [data-role="order-status"]')).trim() === '已退款' && (await txt(cardSel(orderId3) + ' [data-role="after-sale-badge"]')).trim() === '已退款' && b3Refunded.includes('已退款（演示）') && (await countSel(cardSel(orderId3) + ' [data-action="confirm-receive"], ' + cardSel(orderId3) + ' [data-action="apply-after-sale"], ' + cardSel(orderId3) + ' [data-action="after-sale-cancel"]')) === 0);
  const b3Notif = JSON.parse(await js('const api = (await import("/src/js/api/mock-api.js")).default; const r = await api.listMyNotifications(); const list = r.data.notifications.filter((n) => n.orderId === ' + JSON.stringify(orderId3) + '); return JSON.stringify({ titles: list.map((n) => n.title), refundBody: (list.find((n) => n.type === "after-sale-refunded") || {}).body || "", unread: r.data.unreadCount });'));
  check('③-18 买家收到「退货已签收，退款已完成（演示）」未读通知，通知条展示该消息', b3Notif.titles.includes('退货已签收，退款已完成（演示）') && b3Notif.refundBody.includes('退货已签收') && b3Notif.refundBody.includes('¥') && b3Notif.unread > 0 && (await txt('[data-role="orders-notifications"]')).includes('退货已签收，退款已完成（演示）'), JSON.stringify(b3Notif).slice(0, 160));
  const ovOrders = await overflow();
  check('③-19 买家订单页桌面 1280 无横向溢出', ovOrders.scrollWidth <= ovOrders.innerWidth + 1, JSON.stringify(ovOrders));
  await shot('23-buyer-return-refunded.png');

  /* ══════════ 移动端 390 检查 ══════════ */
  section('移动端 390×844：履约台 / 订单页可用且不横向溢出');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sid);
  await nav('#/orders', 900);
  await waitUntil(async () => (await countSel('.order-card')) >= 3, 'buyer orders mobile render');
  const ovOrdersM = await overflow();
  check('M1 买家订单页（390）渲染 3 张订单卡（待发货示例单 + 已完成 + 已退款）且无横向溢出', (await countSel('.order-card')) >= 3 && ovOrdersM.scrollWidth <= ovOrdersM.innerWidth + 1, JSON.stringify(ovOrdersM));
  const mNoticeVisible = await ev('(() => { const el = document.querySelector("[data-role=\\"orders-notifications\\"]"); if (!el) return 0; const r = el.getBoundingClientRect(); return r.width > 0 ? Math.round(r.width) : 0; })()');
  check('M2 移动端通知条宽度贴合视口（≤390）', mNoticeVisible > 200 && mNoticeVisible <= 390, '宽度=' + mNoticeVisible);
  await shot('24-buyer-orders-mobile-390.png');

  await loginAs('13700137000');
  await nav('#/fulfillment', 900);
  await waitUntil(async () => (await exists('[data-role="fulfillment-page"]')) && (await countSel('[data-role="fulfillment-error"]:not([hidden])')) === 0 && (await countSel('[data-stat="pendingShip"]')) === 1, 'factory fulfillment mobile render');
  const ovFulfillM = await overflow();
  check('M3 工厂履约台（390）统计卡 / 售后历史渲染成功且无横向溢出', (await countSel('[data-role="after-sale-card"]')) >= 2 && ovFulfillM.scrollWidth <= ovFulfillM.innerWidth + 1, JSON.stringify(ovFulfillM));
  await shot('25-factory-fulfillment-mobile-390.png');
  // 工厂页入口按钮可点击进入履约台（真实点击）
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1100, deviceScaleFactor: 1, mobile: false }, sid);
  await nav('#/factory', 900);
  await waitUntil(async () => exists('[data-action="go-fulfillment"]'), 'factory page entry');
  check('M4 生产端页面存在明显入口「订单履约与售后」', (await txt('[data-action="go-fulfillment"]')).includes('订单履约与售后'));
  await clickSel('[data-action="go-fulfillment"]');
  await waitUntil(async () => (await ev('location.hash')) === '#/fulfillment' && (await exists('[data-role="fulfillment-page"]')), 'navigate to fulfillment from factory');
  check('M5 点击生产端入口按钮真实跳转到 #/fulfillment', (await ev('location.hash')) === '#/fulfillment' && (await txt('h1')).trim() === '订单履约与售后');

  /* ══════════ 真实走查异常统计 ══════════ */
  section('真实走查异常统计');
  check('E1 真实走查未出现未捕获异常（Runtime.exceptionThrown = 0）', cdp.exceptions.length === 0, JSON.stringify(cdp.exceptions));
  check('E2 真实走查无 console.error', cdp.consoleErrors.length === 0, JSON.stringify(cdp.consoleErrors));
  const failedResults = results.filter((r) => !r.ok);
  check('S1 走查脚本断言全部通过（失败=' + failedResults.length + '）', failedResults.length === 0, failedResults.map((r) => r.name).join('；'));

  const summary = {
    startedAt,
    finishedAt: new Date().toISOString(),
    base: BASE,
    chrome: version.Browser,
    total: results.length,
    passed: results.filter((r) => r.ok).length,
    failed: failedResults.length,
    exceptions: cdp.exceptions,
    consoleErrors: cdp.consoleErrors,
    screenshots,
    orders: { order1: orderId1, order2: orderId2, order3: orderId3 },
    results,
  };
  writeFileSync(path.join(OUT_DIR, 'after-sales-walkthrough-result.json'), JSON.stringify(summary, null, 2), 'utf8');
  console.log('\n════════════════════════════════════════════════════════════');
  console.log('真实 Chrome 走查：通过 ' + summary.passed + ' / ' + summary.total + '，失败 ' + summary.failed + '，未捕获异常 ' + cdp.exceptions.length + '，截图 ' + screenshots.length + ' 张');
  console.log('结果 JSON：' + path.join(OUT_DIR, 'after-sales-walkthrough-result.json'));
  process.exitCode = summary.failed === 0 ? 0 : 1;
}

try {
  await main();
} catch (error) {
  console.error('\n✗ 走查中断：' + ((error && error.stack) || error));
  results.push({ name: '走查执行未中断', ok: false, detail: String((error && error.message) || error) });
  try {
    if (cdp && sid) {
      if (!existsSync(OUT_DIR)) mkdirSync(OUT_DIR, { recursive: true });
      await shot('99-walkthrough-failure.png', true);
      const dump = await js('return { hash: location.hash, title: document.title, toast: (document.querySelector("[data-role=\\"toast\\"]") || {}).innerText || "", modal: (document.querySelector("[data-role=\\"modal\\"]") || {}).innerText || "", h1: (document.querySelector("h1") || {}).innerText || "" };');
      console.error('失败现场：' + JSON.stringify(dump).slice(0, 1200));
      writeFileSync(path.join(OUT_DIR, 'after-sales-walkthrough-failure.json'), JSON.stringify({ error: String((error && error.stack) || error), results, dump, exceptions: cdp.exceptions, consoleErrors: cdp.consoleErrors, screenshots }, null, 2), 'utf8');
    }
  } catch (inner) { /* 忽略诊断失败 */ }
  process.exitCode = 1;
} finally {
  try { if (chromeProc) chromeProc.kill(); } catch (error) { /* 忽略 */ }
  try { if (serverProc) serverProc.kill(); } catch (error) { /* 忽略 */ }
}
