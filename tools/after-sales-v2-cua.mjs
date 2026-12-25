#!/usr/bin/env node
/**
 * 激励纠偏 §1.1 / §1.2 / §0 B3 · 真实 Chrome 端到端走查（零依赖：Node 内置 + Headless Chrome + CDP）
 * 运行：node tools/after-sales-v2-cua.mjs [--port 5196] [--cdp 9596] [--out <dir>]
 * 默认输出：<工作区>/.dsh/artifacts/dingqigou-20261224-aftersales-v2
 *
 * 真实 UI 主线：
 *   A. 买家 A（真实 UI）：购物车下单 → 订单页服务保障条 / 申请次数 / 发货 SLA → 申请退款弹窗显示第 1/3 次
 *      → 工厂空备注拒绝被拦 → 填原因拒绝（服务分 100，1 位不同买家）
 *   B. 买家 A 重申第 2、3 次 → 工厂每次拒绝 → 买家订单卡显示已用 3/3、已达上限、申请按钮消失；第 4 次 API 拒绝 AFTER_SALE_APPLY_LIMIT
 *   C. 辅助买家 B（应用 API 真实下单+申请）与 C（测试注入 pending 单）→ 工厂履约台逐个拒绝
 *      → 空备注拦截 → B 拒绝后 100 分 2 位 → C 拒绝后 3 位不同买家：90 分 + 弹窗「商家服务分提醒」→ 确认关闭 → 刷新不再弹
 *   D. 买家 A 新单申请退款 → 回拨 requestedAt 超 24h → 重新打开订单页自动扫描：自动同意退款、已退款、平台自动处理标记、
 *      买家收到自动退款通知；商品总库存/可售量/批次 soldQty 恢复一致（B3）
 *   E. 注入辅助买家 D/E/F 三个超时场景（pending 仅退款 >24h、pending 退货退款 >24h、returning >48h）
 *      → 工厂打开履约台自动处理（自动退款 / 自动同意退货退款 / 自动确认退款）+ 新 adverse 使不同买家 3→6：80 分 + 第二次弹窗 → 确认关闭
 *   F. 买家订单页服务保障条展示服务分 80；桌面 1280 / 移动 390 无横向溢出；真实走查 0 未捕获异常 / 0 console.error。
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
const PORT = Number(argOf('port', 5196));
const CDP_PORT = Number(argOf('cdp', 9596));
const OUT_DIR = path.resolve(argOf('out', path.join(ROOT, '../../../.dsh/artifacts/dingqigou-20261224-aftersales-v2')));
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);
const BASE = 'http://127.0.0.1:' + PORT + '/';
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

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
  results.push({ name, ok: pass, detail: String(detail === undefined ? '' : detail).slice(0, 600) });
  console.log((pass ? '  ✓ ' : '  ✗ ') + name + (detail !== '' && detail !== undefined ? '   [' + String(detail).slice(0, 280) + ']' : ''));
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
    params = { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: Math.ceil(cs.width), height: Math.min(Math.ceil(cs.height), 6500), scale: 1 } };
  }
  const r = await cdp.send('Page.captureScreenshot', params, sid);
  writeFileSync(path.join(OUT_DIR, name), Buffer.from(r.data, 'base64'));
  screenshots.push(name);
}
async function overflow() {
  return js('return { scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth };');
}
const cardSel = (orderId) => '[data-role="order-card"][data-order-id="' + orderId + '"]';
const asSel = (afterSaleId, status) => '[data-role="after-sale-card"][data-after-sale-id="' + afterSaleId + '"]' + (status ? '[data-status="' + status + '"]' : '');
const modalWarning = '[data-role="merchant-warning-modal"]';

async function loginAs(phone) {
  const ok = await js('const api = (await import("/src/js/api/mock-api.js")).default; await api.logout(); const r = await api.loginByPassword({ phone: ' + JSON.stringify(phone) + ', password: "Sxg12345", remember: true }); return r.ok === true;');
  if (!ok) throw new Error('login failed ' + phone);
  return ok;
}
async function stockSnapshot() {
  return JSON.parse(await js('const products = JSON.parse(localStorage.getItem("sxg:products") || "[]"); const p = products.find((x) => x.id === "p-1012"); const batches = JSON.parse(localStorage.getItem("sxg:sale:batches") || "[]"); const b = batches.find((x) => x.batchId === "SB-p-1012-s-150"); return JSON.stringify({ stock: Number(p.stock) || 0, sold: Number(b.soldQty) || 0, sellable: Number(b.sellableQty) || 0, listing: b.listing, remaining: Math.max(0, (Number(b.sellableQty) || 0) - (Number(b.soldQty) || 0)) });'));
}
async function productAvailable() {
  return Number(await js('const m = await import("/src/js/api/mock-api.js"); const r = await m.default.getProducts({}); const p = r.data.list.find((x) => x.id === "p-1012"); return p ? Number(p.stockAvailable) : -1;'));
}
async function rawOrder(orderId, owner = 'u-13800138000') {
  return JSON.parse(await js('const list = JSON.parse(localStorage.getItem(' + JSON.stringify('sxg:orders:' + owner) + ') || "[]"); return JSON.stringify(list.find((o) => o.id === ' + JSON.stringify(orderId) + ') || null);'));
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
  await sleep(700);
  const afterIds = await js('return JSON.parse(localStorage.getItem("sxg:orders:u-13800138000") || "[]").map((o) => o.id);');
  const newId = afterIds.find((id) => !before.includes(id));
  if (!newId) throw new Error('new order id not found');
  await waitUntil(async () => exists(cardSel(newId)), 'order card ' + newId);
  return newId;
}
async function buyerApply(orderId, reason, expectedUsageText) {
  await waitUntil(async () => exists(cardSel(orderId) + ' [data-action="apply-after-sale"]'), 'apply button on ' + orderId);
  await clickSel(cardSel(orderId) + ' [data-action="apply-after-sale"]');
  await waitUntil(async () => exists('[data-role="after-sale-reason"]'), 'apply modal');
  const body = await txt('[data-role="modal-body"]');
  if (expectedUsageText) check('申请弹窗显示次数：' + expectedUsageText, body.includes(expectedUsageText), body.replace(/\s+/g, ' ').slice(0, 120));
  await setVal('[data-role="after-sale-reason"]', reason);
  await clickSel('[data-action="modal-confirm"]');
  await waitToast('售后申请已提交');
  await waitGone('[data-role="modal"]');
  await waitUntil(async () => (await txt(cardSel(orderId) + ' [data-role="after-sale-badge"]')).includes('售后处理中：待商家处理'), 'pending badge on ' + orderId);
  return ev('document.querySelector(' + JSON.stringify(cardSel(orderId) + ' [data-role="after-sale-panel"]') + ').dataset.afterSaleId');
}
async function factoryReject(afterSaleId, noteOrEmpty, expectToast) {
  await waitUntil(async () => exists(asSel(afterSaleId, 'pending')), 'pending AS card ' + afterSaleId);
  if (noteOrEmpty) await setVal(asSel(afterSaleId, 'pending') + ' [data-role="after-sale-note"]', noteOrEmpty);
  await clickSel(asSel(afterSaleId, 'pending') + ' [data-action="reject-after-sale"]');
  await waitToast(expectToast);
}
async function seedPendingBuyerViaApi(phone, reason) {
  await loginAs(phone);
  const res = JSON.parse(await js('const api = (await import("/src/js/api/mock-api.js")).default; const ord = await api.createOrderFromPlan({ items: [{ productId: "p-1012", specId: "s-150", qty: 1, unitPriceCents: 1990 }], at: Date.now() }); if (!ord.ok) return JSON.stringify({ ok: false, step: "order", err: ord.error }); const ap = await api.applyAfterSale({ orderId: ord.data.order.id, type: "refund", reason: ' + JSON.stringify(reason) + ' }); return JSON.stringify({ ok: ap.ok, orderId: ord.data.order.id, afterSaleId: ap.data && ap.data.afterSale.id, err: ap.error || ord.error });'));
  if (!res.ok) throw new Error('seedPendingBuyerViaApi failed ' + JSON.stringify(res));
  return res;
}
async function injectTimeoutOrder(opts) {
  // opts: {uid, orderId, asId, type, status:'pending'|'returning', orderStatus:'paid'|'shipped', requestedAt, returnedAt, reason}
  const rec = {
    id: opts.asId, type: opts.type, reason: opts.reason, amountCents: 1990, status: opts.status,
    requestedAt: opts.requestedAt, decidedAt: opts.status === 'returning' ? opts.requestedAt + HOUR : 0,
    decidedBy: opts.status === 'returning' ? 'merchant' : '', decisionNote: opts.status === 'returning' ? '同意退货' : '',
    returnCarrier: opts.status === 'returning' ? '中通快递' : '', returnTrackingNo: opts.status === 'returning' ? 'ZTV2-' + opts.asId : '',
    returnedAt: opts.returnedAt || 0, receivedAt: 0, refundedAt: 0, cancelledAt: 0,
    events: opts.status === 'returning'
      ? [
          { at: opts.requestedAt, actor: 'buyer', type: 'applied', message: '买家申请「退货退款」：' + opts.reason },
          { at: opts.requestedAt + HOUR, actor: 'merchant', type: 'approved', message: '商家同意退货退款，等待买家寄回商品' },
          { at: opts.returnedAt, actor: 'buyer', type: 'returned', message: '买家已寄回商品：中通快递 ZTV2-' + opts.asId },
        ]
      : [{ at: opts.requestedAt, actor: 'buyer', type: 'applied', message: '买家申请「' + (opts.type === 'refund' ? '仅退款' : '退货退款') + '」：' + opts.reason }],
    stockRestored: false,
  };
  const order = {
    id: opts.orderId, userId: opts.uid, status: opts.orderStatus, statusLabel: opts.orderStatus === 'shipped' ? '配送中' : '待发货', shopId: 'shop-test', shopName: '测试店',
    items: [{ lineId: opts.uid + ':p-1012:s-150', productId: 'p-1012', specId: 's-150', title: '厨房垃圾袋 加厚 150 只', specLabel: '150 只', emoji: '🗑️', shopId: 'shop-test', shopName: '测试店', qty: 1, priceCents: 1990, lineTotalCents: 1990 }],
    itemsCount: 1, totalCents: 1990, discountCents: 0, deliveryText: '测试配送',
    receiver: { name: '测试收货人', phone: '13800138000', address: '上海市浦东新区测试路 1 号' },
    createdAt: opts.requestedAt, paidAt: opts.requestedAt, afterSales: [rec],
    fulfillment: { status: opts.orderStatus === 'shipped' ? 'shipped' : 'unshipped', productionReady: false, readyAt: 0, readyBatchId: '', shippedAt: opts.orderStatus === 'shipped' ? opts.requestedAt + 2 * HOUR : 0, carrier: opts.orderStatus === 'shipped' ? '圆通速递' : '', trackingNo: opts.orderStatus === 'shipped' ? 'YT-V2-' + opts.asId : '', completedAt: 0, events: [] },
  };
  const r = await js('localStorage.setItem(' + JSON.stringify('sxg:orders:' + opts.uid) + ', JSON.stringify(' + JSON.stringify([order]) + ')); return "ok";');
  if (r !== 'ok') throw new Error('inject order failed');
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
  const profileDir = path.join(OUT_DIR, 'chrome-profile-after-sales-v2-' + Date.now());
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

  await nav('#/', 700);
  await ev('localStorage.clear(); sessionStorage.clear();');
  await nav('#/', 900);
  await waitUntil(async () => exists('[data-role="app-header"]'), 'app boot');

  /* ══════════ A. 买家 A：下单 / 服务保障 / 第 1 次申请 / 空备注拦截 / 拒绝 ══════════ */
  section('A. 申请上限 + 拒绝 adverse：买家 A 真实下单、第 1 次申请与首次拒绝');
  await loginAs('13800138000');
  await nav('#/', 800);
  const a1 = await placeOrderViaUI(2);
  await waitUntil(async () => exists(cardSel(a1)), 'A1 card');
  const serviceText0 = await txt('[data-role="orders-service"]');
  check('A1 买家订单页「平台服务保障」条：说明仅退款无 7 天限制 / 24h 自动同意 / 48h 自动确认 / 3 次上限 / 服务分 100', serviceText0.includes('平台服务保障') && serviceText0.includes('不受 7 天限制') && serviceText0.includes('超过 24 小时未处理售后') && serviceText0.includes('超过 48 小时商家未确认收货') && serviceText0.includes('最多申请 3 次') && (await txt('[data-role="merchant-service-score"]')).includes('100 / 100'), serviceText0.replace(/\s+/g, ' ').slice(0, 150));
  const a1Quota0 = await txt(cardSel(a1) + ' [data-role="after-sale-quota"]');
  check('A2 订单卡显示售后次数：已用 0 / 3 · 剩余 3 次；发货 SLA 倒计时提示存在', a1Quota0.includes('已用 0 / 3') && a1Quota0.includes('剩余 3 次') && (await txt(cardSel(a1) + ' [data-role="ship-sla"]')).includes('发货时效') && (await txt(cardSel(a1) + ' [data-role="ship-sla"]')).includes('超过 48 小时未发货'), a1Quota0);
  await shot('v2-01-buyer-paid-service-quota.png');
  await clickSel(cardSel(a1) + ' [data-action="apply-after-sale"]');
  await waitUntil(async () => exists('[data-role="after-sale-quota-hint"]'), 'apply modal quota hint');
  const quotaHint1 = await txt('[data-role="after-sale-quota-hint"]');
  check('A3 申请退款弹窗显示次数：本次为第 1 / 3 次（提交后剩余 2 次）+ 平台保障说明', quotaHint1.includes('第 1 / 3 次') && quotaHint1.includes('提交后剩余 2 次') && (await txt('[data-role="modal-body"]')).includes('超过 24 小时未处理将自动同意'));
  await shot('v2-02-apply-modal-quota.png', false);
  await setVal('[data-role="after-sale-reason"]', '第 1 次申请退款：不想要了');
  await clickSel('[data-action="modal-confirm"]');
  await waitToast('售后申请已提交');
  await waitGone('[data-role="modal"]');
  await waitUntil(async () => (await txt(cardSel(a1) + ' [data-role="after-sale-badge"]')).includes('售后处理中：待商家处理'), 'A1 pending');
  const a1PendingText = await txt(cardSel(a1));
  check('A4 提交后：徽标待商家处理 + SLA 提示「超过 24 小时未处理平台将自动同意」+ 次数变为已用 1 / 3 · 剩余 2 次', a1PendingText.includes('已等待') && a1PendingText.includes('超过 24 小时未处理平台将自动同意') && a1PendingText.includes('已用 1 / 3') && a1PendingText.includes('剩余 2 次'));
  const asA1 = await ev('document.querySelector(' + JSON.stringify(cardSel(a1) + ' [data-role="after-sale-panel"]') + ').dataset.afterSaleId');
  check('A5 生成售后单号 AS…（第 1 次）', /^AS\d{16}$/.test(asA1), asA1);

  await loginAs('13700137000');
  await nav('#/fulfillment', 1000);
  await waitUntil(async () => exists(asSel(asA1, 'pending')), 'factory pending card A1');
  check('A6 工厂履约台显示商家平台服务分 100（优秀）、规则「每累计 3 位不同用户扣 10 分」，无提醒弹窗', (await txt('[data-role="reputation-score"]')).trim() === '100' && (await txt('[data-role="fulfillment-reputation"]')).includes('每累计 3 位不同用户扣 10 分') && (await txt('[data-role="fulfillment-reputation"]')).includes('初始分') && !(await exists(modalWarning)));
  const asA1Text = await txt(asSel(asA1, 'pending'));
  check('A7 工厂售后卡：SLA 倒计时（待商家处理 / 24 小时 / 剩余）、该订单售后次数已用 1 / 3 次、剩余 2 次、同意退款 / 拒绝申请按钮', asA1Text.includes('SLA：待商家处理已等待') && asA1Text.includes('/ 24 小时') && asA1Text.includes('剩余') && asA1Text.includes('超过 24 小时未处理平台将自动同意') && asA1Text.includes('已用 1 / 3 次') && asA1Text.includes('剩余 2 次') && (await exists(asSel(asA1, 'pending') + ' [data-action="approve-after-sale"]')) && (await exists(asSel(asA1, 'pending') + ' [data-action="reject-after-sale"]')));
  await shot('v2-03-factory-reputation-100-sla.png');
  await clickSel(asSel(asA1, 'pending') + ' [data-action="reject-after-sale"]');
  await waitToast('拒绝售后必须填写原因（至少 2 个字）');
  check('A8 空备注拒绝被拦截：toast 可见、卡片仍 pending、未产生 adverse（分数仍 100、0 位）', (await exists(asSel(asA1, 'pending'))) && (await txt('[data-role="toast"]')).includes('至少 2 个字') && (await txt('[data-role="reputation-score"]')).trim() === '100' && (await txt('[data-role="reputation-buyers"]')).includes('0 位'));
  // 空备注被拦截后重新填原因并拒绝
  await setVal(asSel(asA1, 'pending') + ' [data-role="after-sale-note"]', '第 1 次拒绝：商品已备货，暂不支持无理由退款');
  await clickSel(asSel(asA1, 'pending') + ' [data-action="reject-after-sale"]');
  await waitToast('已拒绝售后申请');
  await waitUntil(async () => exists(asSel(asA1, 'rejected')), 'A1 rejected');
  check('A9 填写原因后拒绝成功：卡片变商家已拒绝 + 拒绝原因；服务分仍 100（1 位不同买家未到阈值）、无弹窗', (await txt(asSel(asA1, 'rejected'))).includes('第 1 次拒绝：商品已备货') && (await txt('[data-role="reputation-score"]')).trim() === '100' && (await txt('[data-role="reputation-buyers"]')).includes('1 位') && !(await exists(modalWarning)));
  const repA = JSON.parse(await js('const m = await import("/src/js/api/mock-api.js"); const r = await m.default.getMerchantReputation({ scan: false }); return JSON.stringify({ score: r.data.reputation.serviceScore, buyers: r.data.reputation.distinctBuyersCount, events: r.data.reputation.adverseEvents.length, warning: r.data.reputation.pendingWarning });'));
  check('A10 拒绝计入 adverse（API 核对：1 条 after-sale-rejected，1 位不同买家，100 分，无 pendingWarning）', repA.score === 100 && repA.buyers === 1 && repA.events === 1 && repA.warning === null, JSON.stringify(repA));
  await shot('v2-04-factory-rejected-A1.png', false);

  /* ══════════ B. 买家 A 重申第 2、3 次 → 工厂拒绝 → 上限 3 次 → 第 4 次 API 拒 ══════════ */
  section('B. 3 次申请上限：第 2、3 次重申 → 拒绝 → 已用 3/3 → 第 4 次 AFTER_SALE_APPLY_LIMIT');
  await loginAs('13800138000');
  await nav('#/orders', 900);
  await waitUntil(async () => exists(cardSel(a1)), 'A1 card after reject');
  check('B1 买家看到拒绝原因 + 重新出现申请入口 + 次数已用 1 / 3 · 剩余 2 次', (await txt(cardSel(a1))).includes('售后被拒：第 1 次拒绝：商品已备货') && (await exists(cardSel(a1) + ' [data-action="apply-after-sale"]')) && (await txt(cardSel(a1) + ' [data-role="after-sale-quota"]')).includes('已用 1 / 3'));
  const asA2 = await buyerApply(a1, '第 2 次申请退款', '第 2 / 3 次');
  check('B2 第 2 次申请成功：新售后单与第 1 次不同；次数已用 2 / 3 · 剩余 1 次', asA2 !== asA1 && /^AS\d{16}$/.test(asA2) && (await txt(cardSel(a1) + ' [data-role="after-sale-quota"]')).includes('已用 2 / 3') && (await txt(cardSel(a1) + ' [data-role="after-sale-quota"]')).includes('剩余 1 次'), asA1 + ' → ' + asA2);
  await loginAs('13700137000');
  await nav('#/fulfillment', 900);
  await factoryReject(asA2, '第 2 次拒绝：仍不符合退款条件', '已拒绝售后申请');
  await waitUntil(async () => exists(asSel(asA2, 'rejected')), 'A2 rejected');
  check('B3 第 2 次拒绝成功：仍 1 位不同买家、100 分、无新扣分/弹窗（同一买家去重）', (await txt('[data-role="reputation-buyers"]')).includes('1 位') && (await txt('[data-role="reputation-score"]')).trim() === '100' && !(await exists(modalWarning)));
  await loginAs('13800138000');
  await nav('#/orders', 900);
  await waitUntil(async () => exists(cardSel(a1)), 'A1 card after 2nd reject');
  const asA3 = await buyerApply(a1, '第 3 次申请退款', '第 3 / 3 次');
  check('B4 第 3 次申请成功：已用 3 / 3 · 剩余 0 次 · 已达上限；仍为 pending 可撤销', asA3 !== asA2 && (await txt(cardSel(a1) + ' [data-role="after-sale-quota"]')).includes('已用 3 / 3') && (await txt(cardSel(a1) + ' [data-role="after-sale-quota"]')).includes('已达上限') && (await txt(cardSel(a1) + ' [data-role="after-sale-badge"]')).includes('售后处理中：待商家处理'));
  await loginAs('13700137000');
  await nav('#/fulfillment', 900);
  await factoryReject(asA3, '第 3 次拒绝：已达申请上限仍不符合', '已拒绝售后申请');
  await waitUntil(async () => exists(asSel(asA3, 'rejected')), 'A3 rejected');
  await loginAs('13800138000');
  await nav('#/orders', 900);
  await waitUntil(async () => exists(cardSel(a1)), 'A1 card final');
  const a1FinalText = await txt(cardSel(a1));
  check('B5 拒绝后买家订单卡：售后被拒 + 提示已达上限 3 次 + 次数已用 3 / 3 · 剩余 0 次（已达上限）', a1FinalText.includes('第 3 次拒绝') && a1FinalText.includes('售后申请已达上限 3 次') && a1FinalText.includes('已用 3 / 3') && a1FinalText.includes('剩余 0 次') && a1FinalText.includes('已达上限'));
  check('B6 达到上限后「申请退款」按钮消失；旧 3 条记录未删除（面板仍可展开查看）', (await countSel(cardSel(a1) + ' [data-action="apply-after-sale"]')) === 0 && (await exists(cardSel(a1) + ' [data-action="toggle-after-sale"]')) && (await ev('JSON.parse(localStorage.getItem("sxg:orders:u-13800138000")).find((o) => o.id === ' + JSON.stringify(a1) + ').afterSales.length')) === 3);
  const fourth = JSON.parse(await js('const api = (await import("/src/js/api/mock-api.js")).default; const r = await api.applyAfterSale({ orderId: ' + JSON.stringify(a1) + ', type: "refund", reason: "第 4 次尝试" }); return JSON.stringify({ ok: r.ok, code: r.error && r.error.code, message: r.error && r.error.message });'));
  check('B7 第 4 次申请被拒：AFTER_SALE_APPLY_LIMIT + 中文提示含「上限（3 次）」；存储仍保留 3 条记录', fourth.ok === false && fourth.code === 'AFTER_SALE_APPLY_LIMIT' && fourth.message.includes('上限（3 次）') && (await ev('JSON.parse(localStorage.getItem("sxg:orders:u-13800138000")).find((o) => o.id === ' + JSON.stringify(a1) + ').afterSales.length')) === 3, JSON.stringify(fourth));
  await shot('v2-05-buyer-limit-reached.png');
  const repAfterA = JSON.parse(await js('const m = await import("/src/js/api/mock-api.js"); const r = await m.default.getMerchantReputation({ scan: false }); return JSON.stringify({ score: r.data.reputation.serviceScore, buyers: r.data.reputation.distinctBuyersCount, events: r.data.reputation.adverseEvents.length, rejected: r.data.reputation.adverseEvents.filter((e) => e.type === "after-sale-rejected").length });'));
  check('B8 同买家 A 被拒 3 次：adverse 事件 3 条但不同买家仅 1 位 → 服务分仍 100（去重口径）', repAfterA.score === 100 && repAfterA.buyers === 1 && repAfterA.events === 3 && repAfterA.rejected === 3, JSON.stringify(repAfterA));

  /* ══════════ C. 不同买家 B / C 被拒：3 位不同用户 → 90 分 + 弹窗提醒 → 确认关闭 ══════════ */
  section('C. 商家拒绝累计 3 位不同用户：100→90 分 + 弹窗提醒 + 角色通知 + 确认关闭');
  const seededB = await seedPendingBuyerViaApi('13900139000', 'B 的退款申请（API 准备）');
  check('C1 辅助买家 B（13900139000）通过应用 API 真实下单并提交仅退款申请', seededB.ok === true && seededB.orderId && seededB.afterSaleId, JSON.stringify(seededB));
  const asB = seededB.afterSaleId;
  const nowC = Date.now();
  const uidC = 'u-15200000003';
  const asC = 'AS-V2C' + nowC;
  const orderC = {
    id: 'SO-V2-C1', userId: uidC, status: 'paid', statusLabel: '待发货', shopId: 'shop-test', shopName: '测试店',
    items: [{ lineId: uidC + ':p-1012:s-150', productId: 'p-1012', specId: 's-150', title: '厨房垃圾袋 加厚 150 只', specLabel: '150 只', emoji: '🗑️', shopId: 'shop-test', shopName: '测试店', qty: 1, priceCents: 1990, lineTotalCents: 1990 }],
    itemsCount: 1, totalCents: 1990, discountCents: 0, deliveryText: '测试配送', receiver: { name: '测试收货人', phone: '13800138000', address: '上海市浦东新区测试路 1 号' }, createdAt: nowC, paidAt: nowC,
    fulfillment: { status: 'unshipped', productionReady: false, readyAt: 0, readyBatchId: '', shippedAt: 0, carrier: '', trackingNo: '', completedAt: 0, events: [] },
    afterSales: [{ id: asC, type: 'refund', reason: 'C 的退款申请（测试准备）', amountCents: 1990, status: 'pending', requestedAt: nowC, decidedAt: 0, decidedBy: '', decisionNote: '', returnCarrier: '', returnTrackingNo: '', returnedAt: 0, receivedAt: 0, refundedAt: 0, cancelledAt: 0, events: [{ at: nowC, actor: 'buyer', type: 'applied', message: '买家申请「仅退款」：C 的退款申请（测试准备）' }], stockRestored: false }],
  };
  await js('localStorage.setItem("sxg:orders:' + uidC + '", JSON.stringify(' + JSON.stringify([orderC]) + ')); return "ok";');
  await loginAs('13700137000');
  await nav('#/fulfillment', 1000);
  await waitUntil(async () => exists(asSel(asB, 'pending')) && exists(asSel(asC, 'pending')), 'factory pending B & C');
  check('C2 工厂履约台可见 B、C 两个辅助买家的 pending 售后卡；当前服务分仍 100 / 1 位不同买家', (await txt('[data-role="reputation-score"]')).trim() === '100' && (await txt('[data-role="reputation-buyers"]')).includes('1 位'));
  await factoryReject(asB, 'B 的拒绝原因：商品已拆封影响二次销售', '已拒绝售后申请');
  await waitUntil(async () => exists(asSel(asB, 'rejected')), 'B rejected');
  check('C3 拒绝第 2 位不同买家 B：服务分仍 100（未到 3 人）、不同买家 2 位、无提醒弹窗', (await txt('[data-role="reputation-score"]')).trim() === '100' && (await txt('[data-role="reputation-buyers"]')).includes('2 位') && !(await exists(modalWarning)));
  await factoryReject(asC, 'C 的拒绝原因：超出售后保障范围', '已拒绝售后申请');
  await waitUntil(async () => exists(asSel(asC, 'rejected')), 'C rejected');
  await waitUntil(async () => exists(modalWarning), 'merchant warning modal after 3rd buyer', 8000);
  const warnText1 = await txt('[data-role="modal"]');
  check('C4 拒绝第 3 位不同买家 C → 100→90 分，自动弹出「商家服务分提醒」：3 位不同用户 / 降低 10 分 / 当前 90 分 / 规范操作', (await txt('.modal__title')).includes('商家服务分提醒') && warnText1.includes('3 位不同用户') && warnText1.includes('降低 10 分') && warnText1.includes('当前 90 分') && warnText1.includes('规范操作') && (await txt('[data-role="reputation-score"]')).trim() === '90', warnText1.replace(/\s+/g, ' ').slice(0, 160));
  await shot('v2-06-factory-warning-modal-90.png', false);
  const rep90 = JSON.parse(await js('const m = await import("/src/js/api/mock-api.js"); const r = await m.default.getMerchantReputation({ scan: false }); const notifs = JSON.parse(localStorage.getItem("sxg:notifications") || "[]"); return JSON.stringify({ score: r.data.reputation.serviceScore, buyers: r.data.reputation.distinctBuyersCount, deducted: r.data.reputation.totalDeducted, pending: r.data.reputation.pendingWarning && r.data.reputation.pendingWarning.id, roleNotice: notifs.some((n) => n.to === "role:factory" && n.type === "merchant-reputation-warning" && n.body.includes("3 位不同用户")), buyerFeedbacks: ["u-13800138000", "u-13900139000", "u-15200000003"].every((uid) => notifs.some((n) => n.to === uid && n.type === "merchant-service-feedback" && n.body.includes("90 分"))) });'));
  check('C5 扣分落库可审计：90 分 / 3 位不同买家 / 扣 10 分 / pendingWarning；推送角色通知「商家服务分已降低」；3 位买家各收到平台反馈', rep90.score === 90 && rep90.buyers === 3 && rep90.deducted === 10 && Boolean(rep90.pending) && rep90.roleNotice === true && rep90.buyerFeedbacks === true, JSON.stringify(rep90));
  await clickSel('[data-action="modal-confirm"]');
  await waitToast('已确认服务分提醒');
  await waitGone(modalWarning);
  await waitUntil(async () => (await txt('[data-role="reputation-buyers"]')).includes('3 位'), 'reputation panel refreshed');
  const repAck = JSON.parse(await js('const m = await import("/src/js/api/mock-api.js"); const r = await m.default.getMerchantReputation({ scan: false }); return JSON.stringify({ pending: r.data.reputation.pendingWarning, score: r.data.reputation.serviceScore, acked: r.data.reputation.warnings.every((w) => w.acknowledged === true) });'));
  check('C6 点击「我已知悉，将规范操作」→ 提醒已确认关闭（pendingWarning=null），分数仍 90；服务分卡显示 90 与扣分原因', repAck.pending === null && repAck.score === 90 && repAck.acked === true && (await txt('[data-role="fulfillment-reputation"]')).includes('累计 3 位不同用户') && (await txt('[data-role="reputation-score"]')).trim() === '90');
  await shot('v2-07-factory-reputation-90-acked.png');
  await clickSel('[data-action="fulfillment-refresh"]');
  await waitToast('已刷新履约数据');
  await sleep(500);
  check('C7 已确认后刷新页面不再弹窗（提醒不重复打扰）；分数仍 90', !(await exists(modalWarning)) && (await txt('[data-role="reputation-score"]')).trim() === '90');

  /* ══════════ D. 自动 SLA 超时 + 批次库存一致（买家 A 新单 → 申请 → 回拨 25h → 打开订单页自动退款） ══════════ */
  section('D. SLA 超时自动同意（pending>24h 仅退款自动完成）+ 买家自动处理状态 + 批次库存一致（B3）');
  await loginAs('13800138000');
  await nav('#/', 800);
  const baseStock = await stockSnapshot();
  const availBeforeA2 = await productAvailable();
  const a2 = await placeOrderViaUI(2);
  await waitUntil(async () => exists(cardSel(a2)), 'A2 card');
  const afterOrderStock = await stockSnapshot();
  const availAfterOrder = await productAvailable();
  check('D1 买家 A 新单（qty 2）下单成功：批次 soldQty +2、stockAvailable -2、商品 stock 不变（记录基线供退款核对）', afterOrderStock.sold === baseStock.sold + 2 && availAfterOrder === availBeforeA2 - 2 && afterOrderStock.stock === baseStock.stock, JSON.stringify({ baseStock, availBeforeA2, afterOrderStock, availAfterOrder }));
  const asA2b = await buyerApply(a2, '商家一直不处理，等待超时', '第 1 / 3 次');
  check('D2 新订单申请退款成功（pending）：显示已等待 + 24 小时自动同意提示 + 次数 1/3', (await txt(cardSel(a2))).includes('超过 24 小时未处理平台将自动同意') && (await txt(cardSel(a2) + ' [data-role="after-sale-quota"]')).includes('已用 1 / 3'));
  // 回拨 requestedAt 至 25 小时前（模拟商家拖延超时）；随后整页重新打开订单页会触发自动 SLA 扫描
  const backdated = await js('const list = JSON.parse(localStorage.getItem("sxg:orders:u-13800138000") || "[]"); const o = list.find((x) => x.id === ' + JSON.stringify(a2) + '); const r = o.afterSales.find((x) => x.id === ' + JSON.stringify(asA2b) + '); r.requestedAt = Date.now() - 25 * 3600 * 1000; localStorage.setItem("sxg:orders:u-13800138000", JSON.stringify(list)); return JSON.stringify({ requestedAt: r.requestedAt });');
  await nav('#/orders', 1300);
  await waitUntil(async () => exists(cardSel(a2) + '[data-status="refunded"]'), 'A2 auto refunded after reopen orders page', 12000);
  const a2After = await txt(cardSel(a2));
  check('D3 商家待处理超过 24h：重新打开订单页即自动同意退款 → 主状态已退款、徽标已退款、提示「平台自动处理…系统已自动退款并回补库存」', (await txt(cardSel(a2) + ' [data-role="order-status"]')).trim() === '已退款' && (await txt(cardSel(a2) + ' [data-role="after-sale-badge"]')).trim() === '已退款' && a2After.includes('平台自动处理：商家超时未处理') && a2After.includes('系统已自动退款并回补库存'), a2After.replace(/\s+/g, ' ').slice(60, 200));
  await clickSel(cardSel(a2) + ' [data-action="toggle-after-sale"]');
  await waitUntil(async () => exists(cardSel(a2) + ' [data-role="after-sale-panel"]:not([hidden])'), 'A2 panel expanded');
  const a2Panel = await txt(cardSel(a2) + ' [data-role="after-sale-panel"]');
  check('D4 售后面板：平台自动处理标签 + 状态已退款 + 时间线含「商家超过 24 小时未处理，系统自动同意退款，退款已完成（演示）」', a2Panel.includes('平台自动处理') && a2Panel.includes('已退款') && a2Panel.includes('超过 24 小时未处理，系统自动同意退款') && (await exists(cardSel(a2) + ' [data-role="after-sale-auto-tag"]')) && (await txt(cardSel(a2) + ' [data-role="after-sale-quota"]')).includes('已用 1 / 3'));
  const noticeA2 = await txt('[data-role="orders-notifications"]');
  check('D5 买家通知条出现「商家超时未处理，平台已自动同意退款（演示）」未读通知', noticeA2.includes('商家超时未处理，平台已自动同意退款') && noticeA2.includes('自动同意并完成退款'));
  check('D6 买家订单页服务保障条显示当前商家服务分 90 / 100（上一阶段 3 人扣分结果）', (await txt('[data-role="merchant-service-score"]')).includes('90 / 100'));
  await shot('v2-08-buyer-auto-refund.png');
  // B3 库存核对：商品 stock、stockAvailable、批次 soldQty / sellable / 剩余 / listing / stockRestoreInfo
  const afterRefundStock = await stockSnapshot();
  const availAfterRefund = await productAvailable();
  const a2Record = await rawOrder(a2).then((o) => o.afterSales.find((r) => r.id === asA2b));
  check('D7 自动退款后 B3 库存三口径一致：商品 stock +2、stockAvailable 回到下单前、批次 soldQty 回到下单前且 on-sale、剩余恢复', afterRefundStock.stock === baseStock.stock + 2 && availAfterRefund === availBeforeA2 && afterRefundStock.sold === baseStock.sold && afterRefundStock.listing === 'on-sale' && afterRefundStock.remaining === baseStock.remaining && afterRefundStock.sellable === baseStock.sellable, JSON.stringify({ baseStock, afterRefundStock, availBeforeA2, availAfterRefund }));
  check('D8 售后单幂等标记与审计：stockRestored=true；stockRestoreInfo.batches[0] sale 批次 soldBefore=下单后 soldQty / soldAfter=基线 / listingAfter=on-sale / approximated=false；R5：dealEventsRolledBack/salesRolledBack=true 且成交事件已移除（removedQty=2）', a2Record.stockRestored === true && a2Record.stockRestoreInfo && a2Record.stockRestoreInfo.batches.length === 1 && a2Record.stockRestoreInfo.batches[0].source === 'sale' && a2Record.stockRestoreInfo.batches[0].batchId === 'SB-p-1012-s-150' && a2Record.stockRestoreInfo.batches[0].soldBefore === afterOrderStock.sold && a2Record.stockRestoreInfo.batches[0].soldAfter === baseStock.sold && a2Record.stockRestoreInfo.batches[0].listingAfter === 'on-sale' && a2Record.stockRestoreInfo.batches[0].approximated === false && a2Record.stockRestoreInfo.dealEventsRolledBack === true && a2Record.stockRestoreInfo.salesRolledBack === true && a2Record.stockRestoreInfo.dealRollback && a2Record.stockRestoreInfo.dealRollback.rolledBack === true && a2Record.stockRestoreInfo.dealRollback.removedQty === 2 && a2Record.dealEventsRolledBack === true && a2Record.salesRolledBack === true);
  const repAfterA2Auto = JSON.parse(await js('const m = await import("/src/js/api/mock-api.js"); const r = await m.default.getMerchantReputation({ scan: false }); return JSON.stringify({ score: r.data.reputation.serviceScore, buyers: r.data.reputation.distinctBuyersCount, warnings: r.data.reputation.warnings.length, timeoutEvents: r.data.reputation.adverseEvents.filter((e) => e.type === "after-sale-timeout" && e.orderId === ' + JSON.stringify(a2) + ').length });'));
  check('D9 买家 A 已在前 3 位不同用户中：自动退款的超时 adverse 记录但不新增不同买家、不再扣分/不弹窗（仍 90 分 / 3 位 / 1 条已确认提醒）', repAfterA2Auto.score === 90 && repAfterA2Auto.buyers === 3 && repAfterA2Auto.warnings === 1 && repAfterA2Auto.timeoutEvents === 1, JSON.stringify(repAfterA2Auto));

  /* ══════════ E. 3 个新买家 D/E/F 超时自动处理 → 不同买家 3→6：80 分 + 第二次弹窗 ══════════ */
  section('E. SLA 自动处理（仅退款自动完成 / 退货退款自动同意 / returning 自动确认退款）+ 新增 3 位不同用户 → 80 分 + 第二次弹窗');
  const nowE = Date.now();
  await injectTimeoutOrder({ uid: 'u-15200000004', orderId: 'SO-V2-D1', asId: 'AS-V2D1', type: 'refund', status: 'pending', orderStatus: 'paid', requestedAt: nowE - 25 * HOUR, reason: 'D 的仅退款超时测试（注入辅助买家）' });
  await injectTimeoutOrder({ uid: 'u-15200000005', orderId: 'SO-V2-E1', asId: 'AS-V2E1', type: 'return-refund', status: 'pending', orderStatus: 'paid', requestedAt: nowE - 25 * HOUR, reason: 'E 的退货退款超时测试（注入辅助买家）' });
  await injectTimeoutOrder({ uid: 'u-15200000006', orderId: 'SO-V2-F1', asId: 'AS-V2F1', type: 'return-refund', status: 'returning', orderStatus: 'shipped', requestedAt: nowE - 27 * HOUR, returnedAt: nowE - 49 * HOUR, reason: 'F 的退货待确认超时测试（注入辅助买家）' });
  await loginAs('13700137000');
  await nav('#/fulfillment', 1500);
  await waitUntil(async () => exists(modalWarning), 'second merchant warning modal (6 buyers)', 10000);
  const warnText2 = await txt('[data-role="modal"]');
  check('E1 三个新买家超时被自动处理并记 adverse：不同买家 3→6 → 服务分 90→80，自动弹出第二次「商家服务分提醒」（6 位 / -10 / 当前 80）', warnText2.includes('6 位不同用户') && warnText2.includes('降低 10 分') && warnText2.includes('当前 80 分') && (await txt('[data-role="reputation-score"]')).trim() === '80' && (await txt('[data-role="reputation-buyers"]')).includes('6 位'), warnText2.replace(/\s+/g, ' ').slice(0, 160));
  await shot('v2-09-factory-warning-modal-80.png', false);
  await clickSel('[data-action="modal-confirm"]');
  await waitToast('已确认服务分提醒');
  await waitGone(modalWarning);
  await waitUntil(async () => (await txt('[data-role="reputation-buyers"]')).includes('6 位'), 'reputation panel 6 buyers');
  const repPanelText = (await txt('[data-role="fulfillment-reputation"]')).replace(/\s+/g, ' ');
  check('E2 第二次提醒确认关闭：分数 80 / 良好 展示；扣分原因含「累计 6 位不同用户」；不再弹窗', (await txt('[data-role="reputation-score"]')).trim() === '80' && repPanelText.includes('累计 6 位不同用户') && repPanelText.includes('/ 100 · 良好') && repPanelText.includes('80') && !(await exists(modalWarning)), repPanelText.slice(0, 140));
  await shot('v2-10-factory-reputation-80.png');
  await waitUntil(async () => exists(asSel('AS-V2D1', 'refunded')) && exists(asSel('AS-V2E1', 'approved')) && exists(asSel('AS-V2F1', 'refunded')), 'D/E/F auto processed cards');
  const dCard = await txt(asSel('AS-V2D1', 'refunded'));
  const eCard = await txt(asSel('AS-V2E1', 'approved'));
  const fCard = await txt(asSel('AS-V2F1', 'refunded'));
  check('E3 D（pending 仅退款 >24h）自动同意退款：卡片已退款 + 平台自动处理标签 + 库存已回补', dCard.includes('退款已完成（演示）') && dCard.includes('平台自动处理') && dCard.includes('库存已回补') && dCard.includes('系统自动同意退款'));
  check('E4 E（pending 退货退款 >24h）自动同意退货退款：卡片待买家退货 +「平台已自动同意退货退款（商家超过 24 小时未处理），等待买家寄回商品」+ 平台自动处理标签；无确认退款按钮', eCard.includes('待买家退货') && eCard.includes('平台已自动同意退货退款（商家超过 24 小时未处理），等待买家寄回商品') && eCard.includes('平台自动处理') && (await countSel(asSel('AS-V2E1', 'approved') + ' [data-action="confirm-return-refund"]')) === 0);
  check('E5 F（returning >48h）自动确认收货并退款：卡片已退款 + 平台自动处理（商家超时未处理 / 未确认）+ 库存已回补 + 时间线含系统自动确认', fCard.includes('平台自动处理（商家超时未处理 / 未确认）') && fCard.includes('库存已回补') && fCard.includes('系统自动确认并退款') && fCard.includes('商家超过 48 小时未确认收货'));
  const defState = JSON.parse(await js('const read = (uid, id) => JSON.parse(localStorage.getItem("sxg:orders:" + uid) || "[]").find((o) => o.id === id); const d = read("u-15200000004", "SO-V2-D1"); const e = read("u-15200000005", "SO-V2-E1"); const f = read("u-15200000006", "SO-V2-F1"); const notifs = JSON.parse(localStorage.getItem("sxg:notifications") || "[]"); return JSON.stringify({ d: { status: d.status, as: d.afterSales[0].status, by: d.afterSales[0].decidedBy, stock: d.afterSales[0].stockRestored, actor: d.afterSales[0].events.at(-1).actor, msg: d.afterSales[0].events.at(-1).message }, e: { status: e.status, as: e.afterSales[0].status, by: e.afterSales[0].decidedBy, stock: e.afterSales[0].stockRestored, msg: e.afterSales[0].events.at(-1).message }, f: { status: f.status, as: f.afterSales[0].status, by: f.afterSales[0].decidedBy, stock: f.afterSales[0].stockRestored, msg: f.afterSales[0].events.at(-1).message }, buyerNotifs: ["u-15200000004", "u-15200000005", "u-15200000006"].map((uid) => notifs.some((n) => n.to === uid && (n.type === "after-sale-auto-approved" || n.type === "after-sale-auto-refunded") && n.body.includes("自动") && n.body.includes(uid === "u-15200000004" || uid === "u-15200000006" ? "不真实扣款" : "填写退货物流"))), feedback: ["u-15200000004", "u-15200000005", "u-15200000006"].every((uid) => notifs.some((n) => n.to === uid && n.type === "merchant-service-feedback" && n.body.includes("80 分"))), roleAutoNotices: notifs.filter((n) => n.to === "role:factory" && (n.type === "after-sale-auto-approved" || n.type === "after-sale-auto-refunded")).length, roleWarnings: notifs.filter((n) => n.to === "role:factory" && n.type === "merchant-reputation-warning").length });'));
  check('E6 D/E/F 存储状态准确：D refunded/system/stockRestored；E 主状态 paid/additional approved/system/未回补库存；F refunded/system/stockRestored', defState.d.status === 'refunded' && defState.d.as === 'refunded' && defState.d.by === 'system' && defState.d.stock === true && defState.d.actor === 'system' && defState.e.status === 'paid' && defState.e.as === 'approved' && defState.e.by === 'system' && defState.e.stock === false && defState.f.status === 'refunded' && defState.f.as === 'refunded' && defState.f.by === 'system' && defState.f.stock === true, JSON.stringify(defState).slice(0, 260));
  check('E7 自动处理通知齐备：D/E/F 买家各收到自动处理通知 + 平台反馈（80 分）；工厂收到自动处理提醒 ≥3 条、扣分警告 2 条', defState.buyerNotifs.every(Boolean) && defState.feedback === true && defState.roleAutoNotices >= 3 && defState.roleWarnings === 2, JSON.stringify({ buyerNotifs: defState.buyerNotifs, feedback: defState.feedback, roleAutoNotices: defState.roleAutoNotices, roleWarnings: defState.roleWarnings }));
  const rep80 = JSON.parse(await js('const m = await import("/src/js/api/mock-api.js"); const r = await m.default.getMerchantReputation({ scan: false }); return JSON.stringify({ score: r.data.reputation.serviceScore, buyers: r.data.reputation.distinctBuyersCount, deducted: r.data.reputation.totalDeducted, deductions: r.data.reputation.deductions.length, pending: r.data.reputation.pendingWarning, reasons: r.data.reputation.deductions.map((d) => d.reason) });'));
  check('E8 服务分审计最终态：80 分 / 6 位不同买家 / 总扣 20 分 / 2 条扣分审计 / pendingWarning 已清空；原因文案 3 位与 6 位', rep80.score === 80 && rep80.buyers === 6 && rep80.deducted === 20 && rep80.deductions === 2 && rep80.pending === null && rep80.reasons.some((r) => r.includes('3 位不同用户')) && rep80.reasons.some((r) => r.includes('6 位不同用户')), JSON.stringify(rep80));

  /* ══════════ F. 买家侧服务分 & 移动端 ══════════ */
  section('F. 买家订单页服务保障（服务分 80）+ 移动 390 无溢出');
  await loginAs('13800138000');
  await nav('#/orders', 1000);
  await waitUntil(async () => exists(cardSel(a2)), 'buyer orders after auto refund');
  const service80 = await txt('[data-role="orders-service"]');
  check('F1 买家订单页服务保障条显示商家服务分 80 / 100 · 良好，且仍说明 SLA 自动处理与 3 次上限', (await txt('[data-role="merchant-service-score"]')).includes('80 / 100') && service80.includes('良好') && service80.includes('最多申请 3 次') && service80.includes('不受 7 天限制'), (await txt('[data-role="merchant-service-score"]')));
  const ovOrders = await overflow();
  check('F2 买家订单页桌面 1280 无横向溢出；已退款 A2 卡片 / 上限 A1 卡片共存渲染', ovOrders.scrollWidth <= ovOrders.innerWidth + 1 && (await countSel('.order-card')) >= 2, JSON.stringify(ovOrders));
  await shot('v2-11-buyer-service-score-80.png');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sid);
  await nav('#/orders', 1000);
  await waitUntil(async () => (await countSel('.order-card')) >= 2, 'mobile buyer orders');
  const ovOrdersM = await overflow();
  check('F3 移动端 390 买家订单页：服务保障条 / 申请次数渲染、无横向溢出', ovOrdersM.scrollWidth <= ovOrdersM.innerWidth + 1 && (await txt('[data-role="merchant-service-score"]')).includes('80 / 100') && (await exists(cardSel(a1) + ' [data-role="after-sale-quota"]')), JSON.stringify(ovOrdersM));
  await shot('v2-12-buyer-orders-mobile-390.png');
  await loginAs('13700137000');
  await nav('#/fulfillment', 1200);
  await waitUntil(async () => exists('[data-role="reputation-score"]') && !(await exists(modalWarning)), 'mobile factory fulfillment');
  const ovFulfillM = await overflow();
  check('F4 移动端 390 工厂履约台：服务分卡 80 渲染、售后卡与 SLA 渲染、无横向溢出、不重复弹窗', ovFulfillM.scrollWidth <= ovFulfillM.innerWidth + 1 && (await txt('[data-role="reputation-score"]')).trim() === '80' && (await countSel('[data-role="after-sale-card"]')) >= 4 && !(await exists(modalWarning)), JSON.stringify(ovFulfillM));
  await shot('v2-13-factory-fulfillment-mobile-390.png', false);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1100, deviceScaleFactor: 1, mobile: false }, sid);

  /* ══════════ 异常统计 ══════════ */
  section('真实走查异常统计');
  check('X1 真实走查未出现未捕获异常（Runtime.exceptionThrown = 0）', cdp.exceptions.length === 0, JSON.stringify(cdp.exceptions));
  check('X2 真实走查无 console.error', cdp.consoleErrors.length === 0, JSON.stringify(cdp.consoleErrors));
  const failedResults = results.filter((r) => !r.ok);
  check('X3 走查断言全部通过（失败=' + failedResults.length + '）', failedResults.length === 0, failedResults.map((r) => r.name).join('；'));

  const summary = {
    startedAt, finishedAt: new Date().toISOString(), base: BASE, chrome: version.Browser,
    total: results.length, passed: results.filter((r) => r.ok).length, failed: failedResults.length,
    exceptions: cdp.exceptions, consoleErrors: cdp.consoleErrors, screenshots,
    orders: { buyerA_order1: a1, buyerA_order2: a2, buyerB_order: seededB.orderId, afterSales: { asA1, asA2, asA3, asA2b, asB, asC } },
    results,
  };
  writeFileSync(path.join(OUT_DIR, 'after-sales-v2-walkthrough-result.json'), JSON.stringify(summary, null, 2), 'utf8');
  console.log('\n════════════════════════════════════════════════════════════');
  console.log('真实 Chrome 走查 v2：通过 ' + summary.passed + ' / ' + summary.total + '，失败 ' + summary.failed + '，未捕获异常 ' + cdp.exceptions.length + '，console.error ' + cdp.consoleErrors.length + '，截图 ' + screenshots.length + ' 张');
  console.log('结果 JSON：' + path.join(OUT_DIR, 'after-sales-v2-walkthrough-result.json'));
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
      writeFileSync(path.join(OUT_DIR, 'after-sales-v2-walkthrough-failure.json'), JSON.stringify({ error: String((error && error.stack) || error), results, dump, exceptions: cdp.exceptions, consoleErrors: cdp.consoleErrors, screenshots }, null, 2), 'utf8');
    }
  } catch (inner) { /* 忽略诊断失败 */ }
  process.exitCode = 1;
} finally {
  try { if (chromeProc) chromeProc.kill(); } catch (error) { /* 忽略 */ }
  try { if (serverProc) serverProc.kill(); } catch (error) { /* 忽略 */ }
}
