#!/usr/bin/env node
/**
 * 激励纠偏第二轮 R5(2)(3)(4) · 真实 Chrome 端到端走查（零依赖：Node 内置 + Headless Chrome + CDP）
 * 运行：node tools/after-sales-r5-cua.mjs [--port 5198] [--cdp 9598] [--out <dir>]
 * 默认输出：<工作区>/.dsh/artifacts/dingqigou-20261224-aftersales-v2
 *
 * 真实 UI 主线（全新 profile）：
 *   A. 买家 A 首页成交日榜 / 商品详情销量基线（p-1012：榜单 2 件、已售 4106）
 *   B. 真实购物车下单 qty2 → 首页成交榜 p-1012 2→4 件（截图）、商品详情已售 4106→4108（截图）；
 *      order.salesCounted=true、soldCount/sales 同步 +2、成交事件新增 1 条 qty2
 *   C. 买家订单页申请仅退款 → 工厂履约台真实点击「同意退款」→ 卡片已退款 + 成交/销量已回滚：
 *      商品详情已售回到 4106（截图）、首页成交榜回到 2 件（截图）、成交事件移除 + 审计、批次/库存恢复
 *   D. 买家 A 新单 qty1 申请退款 → 页面内启动短间隔 SLA watcher（stopSlaWatch 后 startSlaWatch interval 120ms，注入 now）→
 *      启动立即扫描后回拨 requestedAt 超 24h → 不做任何刷新/接口调用，等待真实定时回调自动同意退款；
 *      校验 runs 增加、lastTrigger=interval、退款/库存/成交/销量回滚一致，刷新订单页展示平台自动处理（截图）
 *   E. 移动 390 订单页/买家卡片无横向溢出；0 未捕获异常 / 0 console.error。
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
const PORT = Number(argOf('port', 5198));
const CDP_PORT = Number(argOf('cdp', 9598));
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
    try { const r = await cdp.send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true }, sid); if (r && r.result && r.result.value === 'complete') return true; } catch (error) { /* ignore */ }
  }
  return false;
}
async function ev(expression, awaitPromise = false) {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true }, sid);
  if (r && r.exceptionDetails) throw new Error('page eval exception: ' + String((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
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
async function waitGone(sel, timeout = 10000) {
  await waitUntil(async () => !(await exists(sel)), 'gone ' + sel, timeout);
}
async function scrollToSel(sel) {
  const r = await js('const el = document.querySelector(' + JSON.stringify(sel) + '); if (!el) return "NOELEM"; el.scrollIntoView({ block: "center", inline: "nearest" }); return "ok";');
  if (r !== 'ok') throw new Error('scrollTo failed ' + sel + ' → ' + r);
  await sleep(250);
}
async function shot(name, full = false) {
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
const rankMetricSel = (pid) => '[data-role="rank-deal"] [data-product-id="' + pid + '"] [data-role="rank-metric"]';

async function loginAs(phone) {
  const ok = await js('const api = (await import("/src/js/api/mock-api.js")).default; await api.logout(); const r = await api.loginByPassword({ phone: ' + JSON.stringify(phone) + ', password: "Sxg12345", remember: true }); return r.ok === true;');
  if (!ok) throw new Error('login failed ' + phone);
  return ok;
}
async function productInfo() {
  return JSON.parse(await js('const p = JSON.parse(localStorage.getItem("sxg:products") || "[]").find((x) => x.id === "p-1012"); const b = JSON.parse(localStorage.getItem("sxg:sale:batches") || "[]").find((x) => x.batchId === "SB-p-1012-s-150"); const events = JSON.parse(localStorage.getItem("sxg:events:deal") || "[]"); const audits = JSON.parse(localStorage.getItem("sxg:events:deal:rollbacks") || "[]"); const resp = await (await import("/src/js/api/mock-api.js")).default.getProducts({}); const row = resp.ok ? resp.data.list.find((x) => x.id === "p-1012") : null; return JSON.stringify({ sales: p ? Number(p.sales) || 0 : -1, soldCount: p && Number.isFinite(Number(p.soldCount)) ? Number(p.soldCount) : null, stock: p ? Number(p.stock) || 0 : -1, stockAvailable: row ? Number(row.stockAvailable) : -1, batchSold: b ? Number(b.soldQty) || 0 : -1, batchListing: b ? b.listing : "", dealCount: events.length, deals: events, audits });'));
}
async function rankInfo() {
  return JSON.parse(await js('const api = (await import("/src/js/api/mock-api.js")).default; const r = await api.getRanking("deal", "day", 50); const rows = r.ok ? r.data.rows || [] : []; const row = rows.find((x) => x.productId === "p-1012") || null; return JSON.stringify({ ok: r.ok, fallback: r.ok ? r.data.fallback === true : null, metric: row && row.isFallback !== true ? Number(row.metric) || 0 : 0, isFallbackRow: row ? row.isFallback === true : null, rank: row ? row.rank : null, total: rows.length });'));
}
async function rawOrder(orderId) {
  return JSON.parse(await js('const list = JSON.parse(localStorage.getItem("sxg:orders:u-13800138000") || "[]"); return JSON.stringify(list.find((o) => o.id === ' + JSON.stringify(orderId) + ') || null);'));
}
async function waitHomeRank() {
  await waitUntil(async () => (await exists('[data-role="rank-deal"]')) && ((await countSel('[data-role="rank-deal"] [data-role="rank-item"]')) > 0 || (await exists('[data-role="rank-deal"] [data-role="rank-empty"]'))), 'home deal ranking loaded', 12000);
  await sleep(300);
}
async function domRankMetric(pid) {
  return js('const el = document.querySelector(' + JSON.stringify(rankMetricSel(pid)) + '); const row = document.querySelector("[data-role=\\"rank-deal\\"] [data-product-id=\\"" + ' + JSON.stringify(pid) + ' + "\\"]"); return JSON.stringify({ present: Boolean(el), metric: el ? String(el.innerText || el.textContent || "").trim() : "", rowText: row ? String(row.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 160) : "" });');
}
async function domSalesNumber() {
  const text = await txt('[data-role="rating-summary"] [data-role="sales"]');
  return { text, num: Number(String(text).replace(/[^0-9]/g, '')) };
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
async function buyerApplyRefund(orderId, reason) {
  await waitUntil(async () => exists(cardSel(orderId) + ' [data-action="apply-after-sale"]'), 'apply button on ' + orderId);
  await clickSel(cardSel(orderId) + ' [data-action="apply-after-sale"]');
  await waitUntil(async () => exists('[data-role="after-sale-reason"]'), 'apply modal');
  await setVal('[data-role="after-sale-reason"]', reason);
  await clickSel('[data-action="modal-confirm"]');
  await waitToast('售后申请已提交');
  await waitGone('[data-role="modal"]');
  await waitUntil(async () => (await txt(cardSel(orderId) + ' [data-role="after-sale-badge"]')).includes('售后处理中：待商家处理'), 'pending badge on ' + orderId);
  return ev('document.querySelector(' + JSON.stringify(cardSel(orderId) + ' [data-role="after-sale-panel"]') + ').dataset.afterSaleId');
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
  const profileDir = path.join(OUT_DIR, 'chrome-profile-after-sales-r5-' + Date.now());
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
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false }, sid);

  await nav('#/', 700);
  await ev('localStorage.clear(); sessionStorage.clear();');
  await nav('#/', 900);
  await waitUntil(async () => exists('[data-role="app-header"]'), 'app boot');
  await loginAs('13800138000');

  /* ══════════ A. 基线：成交日榜 / 商品详情销量 ══════════ */
  section('A. 基线：首页成交日榜与商品详情销量（种子：p-1012 榜单 2 件 / 已售 4106）');
  await nav('#/', 900);
  await waitHomeRank();
  const baseProd = await productInfo();
  const baseRank = await rankInfo();
  const baseDomRank = JSON.parse(await domRankMetric('p-1012'));
  await scrollToSel('[data-role="rank-deal"]');
  await shot('r5-00-home-deal-ranking-before.png', false);
  await nav('#/product/p-1012', 900);
  await waitUntil(async () => exists('[data-role="rating-summary"] [data-role="sales"]'), 'product detail sales');
  const baseDomSales = await domSalesNumber();
  await scrollToSel('[data-role="rating-summary"]');
  await shot('r5-00-product-sales-before.png', false);
  check('A1 基线：商品 p-1012 sales=4106、无 soldCount 字段；商品详情页「已售」显示 4106；成交日榜非兜底、p-1012 metric=2 且在 TOP10（DOM 显示「成交 2 件」）', baseProd.sales === 4106 && baseProd.soldCount === null && baseProd.batchSold === 0 && baseDomSales.num === 4106 && baseRank.ok && baseRank.fallback === false && baseRank.metric === 2 && baseDomRank.present === true && baseDomRank.metric === '成交 2 件', JSON.stringify({ apiSales: baseProd.sales, domSales: baseDomSales.text, rank: baseRank.metric, domRank: baseDomRank.metric }));

  /* ══════════ B. 真实下单 → 榜单/销量 +2 ══════════ */
  section('B. 买家 A 真实下单 qty2 → 成交榜 2→4 件、商品详情已售 4106→4108、soldCount/sales 同步');
  const order1 = await placeOrderViaUI(2);
  const afterOrderProd = await productInfo();
  const afterOrderOrder = await rawOrder(order1);
  const afterOrderDeals = afterOrderProd.deals.filter((e) => e.orderId === order1);
  const afterOrderRank = await rankInfo();
  check('B1 下单 qty2：order.salesCounted=true；商品 sales 4106→4108、soldCount 初始回落 sales 并同步为 4108；批次 soldQty 0→2', afterOrderOrder && afterOrderOrder.salesCounted === true && afterOrderProd.sales === 4108 && afterOrderProd.soldCount === 4108 && afterOrderProd.batchSold === 2, JSON.stringify({ sales: afterOrderProd.sales, soldCount: afterOrderProd.soldCount, batchSold: afterOrderProd.batchSold }));
  check('B2 成交事件新增 1 条（orderId=本单、qty=2）；成交日榜 p-1012 metric 2→4', afterOrderDeals.length === 1 && afterOrderDeals[0].qty === 2 && afterOrderDeals[0].unitPriceCents === 1990 && afterOrderRank.ok && afterOrderRank.fallback === false && afterOrderRank.metric === 4, JSON.stringify({ deals: afterOrderDeals.length, metric: afterOrderRank.metric }));
  await nav('#/', 800);
  await waitHomeRank();
  const domRankAfterOrder = JSON.parse(await domRankMetric('p-1012'));
  check('B3 首页成交日榜 DOM 更新：p-1012 显示「成交 4 件」且仍在榜', domRankAfterOrder.present === true && domRankAfterOrder.metric === '成交 4 件' && domRankAfterOrder.rowText.includes('厨房垃圾袋'), JSON.stringify(domRankAfterOrder));
  await scrollToSel('[data-role="rank-deal"]');
  await shot('r5-01-home-deal-ranking-after-order.png', false);
  await nav('#/product/p-1012', 900);
  await waitUntil(async () => exists('[data-role="rating-summary"] [data-role="sales"]'), 'product detail sales after order');
  const domSalesAfterOrder = await domSalesNumber();
  check('B4 商品详情页「已售」实时显示 4,108（formatCount 千分位）', domSalesAfterOrder.num === 4108 && domSalesAfterOrder.text === '已售 4,108', domSalesAfterOrder.text);
  await scrollToSel('[data-role="rating-summary"]');
  await shot('r5-02-product-sales-after-order.png', false);

  /* ══════════ C. 买家申请 → 工厂同意退款 → 榜单/销量/事件回滚 ══════════ */
  section('C. 手动仅退款：买家申请 → 工厂「同意退款」→ 榜单恢复 2 件、已售恢复 4106、事件移除 + 审计、库存批次恢复');
  await nav('#/orders', 900);
  const as1 = await buyerApplyRefund(order1, 'R5 走查：退款后榜单与销量回滚');
  check('C1 买家订单页申请退款成功：pending 徽标 + 售后单号生成', /^AS\d{16}$/.test(as1), as1);
  await loginAs('13700137000');
  await nav('#/fulfillment', 1000);
  await waitUntil(async () => exists(asSel(as1, 'pending')), 'factory pending AS card');
  const asPendingText = await txt(asSel(as1, 'pending'));
  check('C2 工厂售后卡 pending：买家掩码手机号 / 商品 150 只 ×2 / 原因 / 同意退款 + 拒绝申请按钮', asPendingText.includes('138****8000') && asPendingText.includes('× 2') && asPendingText.includes('R5 走查：退款后榜单与销量回滚') && (await exists(asSel(as1, 'pending') + ' [data-action="approve-after-sale"]')) && (await exists(asSel(as1, 'pending') + ' [data-action="reject-after-sale"]')));
  await clickSel(asSel(as1, 'pending') + ' [data-action="approve-after-sale"]');
  await waitToast('已同意退款');
  await waitUntil(async () => exists(asSel(as1, 'refunded')), 'refunded AS card');
  const asRefundedText = await txt(asSel(as1, 'refunded'));
  const refundProd = await productInfo();
  const rec1 = (await rawOrder(order1)).afterSales.find((r) => r.id === as1);
  const audit1 = refundProd.audits.find((a) => a.orderId === order1);
  check('C3 工厂同意退款成功：卡片已退款，提示「退款已完成（演示）· 库存已回补 · 成交/销量已回滚」', asRefundedText.includes('已退款') && asRefundedText.includes('退款已完成（演示）') && asRefundedText.includes('库存已回补') && asRefundedText.includes('成交/销量已回滚'), asRefundedText.replace(/\s+/g, ' ').slice(0, 140));
  await scrollToSel(asSel(as1, 'refunded'));
  await shot('r5-03-factory-refund-approved-rollback.png', false);
  check('C4 退款副作用全部回滚：sales/soldCount 4108→4106；批次 soldQty 2→0、on-sale；商品 stock 600→602、stockAvailable 恢复 600；成交事件不含本单且总数回到基线 dealCount', refundProd.sales === 4106 && refundProd.soldCount === 4106 && refundProd.batchSold === 0 && refundProd.batchListing === 'on-sale' && refundProd.stock === baseProd.stock + 2 && refundProd.stockAvailable === baseProd.stockAvailable && refundProd.dealCount === baseProd.dealCount && !refundProd.deals.some((e) => e.orderId === order1), JSON.stringify({ sales: refundProd.sales, soldCount: refundProd.soldCount, batchSold: refundProd.batchSold, stock: refundProd.stock, baseStock: baseProd.stock, available: refundProd.stockAvailable, baseAvailable: baseProd.stockAvailable, dealCount: refundProd.dealCount, baseDeals: baseProd.dealCount }));
  check('C5 回滚审计 + 记录标记：afterSale.dealEventsRolledBack/salesRolledBack/stockRestored=true；restoreApprox=false、batchRestoreStatus=exact；审计 removedQty=2/removedCount=1/afterSaleId；dealRollback/salesRollback 明细落库', rec1 && rec1.dealEventsRolledBack === true && rec1.salesRolledBack === true && rec1.stockRestored === true && rec1.restoreApprox === false && rec1.stockRestoreNeedsManual === false && rec1.stockRestoreInfo.batchRestoreStatus === 'exact' && audit1 && audit1.afterSaleId === as1 && audit1.removedCount === 1 && audit1.removedQty === 2 && audit1.removedEvents.length === 1 && rec1.stockRestoreInfo.dealRollback.rolledBack === true && rec1.stockRestoreInfo.salesRollback.rolledBack === true && rec1.stockRestoreInfo.salesRollback.items[0].qty === 2 && rec1.stockRestoreInfo.salesRollback.items[0].salesAfter === 4106, JSON.stringify(audit1 || null).slice(0, 180));
  await loginAs('13800138000');
  await nav('#/', 900);
  await waitHomeRank();
  const afterRefundRank = await rankInfo();
  const domRankAfterRefund = JSON.parse(await domRankMetric('p-1012'));
  check('C6 首页成交日榜恢复：API metric 4→2（本单 +2 不再计入，榜单仍非兜底）；DOM 恢复「成交 2 件」', afterRefundRank.ok && afterRefundRank.fallback === false && afterRefundRank.metric === 2 && domRankAfterRefund.present === true && domRankAfterRefund.metric === '成交 2 件', JSON.stringify({ api: afterRefundRank.metric, dom: domRankAfterRefund.metric, row: domRankAfterRefund.rowText }));
  await scrollToSel('[data-role="rank-deal"]');
  await shot('r5-04-home-deal-ranking-after-refund.png', false);
  await nav('#/product/p-1012', 900);
  await waitUntil(async () => exists('[data-role="rating-summary"] [data-role="sales"]'), 'product detail sales after refund');
  const domSalesAfterRefund = await domSalesNumber();
  check('C7 商品详情页「已售」恢复 4,106（soldCount/sales 回滚后列表同步）', domSalesAfterRefund.num === 4106 && domSalesAfterRefund.text === '已售 4,106', domSalesAfterRefund.text);
  await scrollToSel('[data-role="rating-summary"]');
  await shot('r5-05-product-sales-after-refund.png', false);
  await nav('#/orders', 900);
  await waitUntil(async () => exists(cardSel(order1)), 'buyer order1 card after refund');
  const card1Text = await txt(cardSel(order1));
  check('C8 买家订单卡：主状态已退款 + 提示已退款（演示）+ 无申请按钮', card1Text.includes('已退款') && card1Text.includes('已退款（演示）') && (await countSel(cardSel(order1) + ' [data-action="apply-after-sale"]')) === 0, card1Text.replace(/\s+/g, ' ').slice(0, 120));
  await scrollToSel(cardSel(order1));
  await shot('r5-06-buyer-order-refunded.png', false);

  /* ══════════ D. 短间隔 SLA watcher：真实定时器自动退款 + 回滚 ══════════ */
  section('D. SLA watcher 真实定时器：短 interval(400ms) + 注入 now，启动后回拨超 24h，无刷新/无手动扫描自动退款并回滚');
  await nav('#/', 800);
  const stockBeforeD = await productInfo();
  const order2 = await placeOrderViaUI(1);
  const afterOrder2Prod = await productInfo();
  const order2Raw = await rawOrder(order2);
  check('D1 新单 qty1：sales 4106→4107、soldCount=4107、批次 sold 0→1、成交事件新增 1 条', afterOrder2Prod.sales === 4107 && afterOrder2Prod.soldCount === 4107 && afterOrder2Prod.batchSold === 1 && afterOrder2Prod.deals.filter((e) => e.orderId === order2).length === 1 && order2Raw.salesCounted === true, JSON.stringify({ sales: afterOrder2Prod.sales, sold: afterOrder2Prod.soldCount, batch: afterOrder2Prod.batchSold }));
  const as2 = await buyerApplyRefund(order2, 'R5 走查：SLA 定时器自动退款');
  const fixedNow = Date.now();
  // 启动并等待「立即扫描」的 Promise 完成（此时申请 requestedAt 仍是刚才，不超时；interval=400ms 尚未到点 → lastTrigger=initial/runs=1）
  const watcherStart = JSON.parse(await js('const m = await import("/src/js/api/sla-watch.js"); m.stopSlaWatch(); const h = m.startSlaWatch({ intervalMs: 400, now: ' + fixedNow + ' }); window.__r5watch = h; await h.whenIdle(); return JSON.stringify({ intervalMs: h.intervalMs, timerId: h.timerId, runs: h.runs, lastTrigger: h.lastTrigger, errors: h.errors, isRunning: h.isRunning() });'));
  const afterInitial = { runs: watcherStart.runs, lastTrigger: watcherStart.lastTrigger, errors: watcherStart.errors };
  const order2StillPending = (await rawOrder(order2)).afterSales.find((r) => r.id === as2).status;
  check('D2 页面内重启短间隔 watcher：intervalMs=400、isRunning=true；启动立即扫描完成 runs=1、lastTrigger=initial、errors=0；此时订单仍 pending（未超时）', watcherStart.intervalMs === 400 && watcherStart.isRunning === true && afterInitial.runs === 1 && afterInitial.lastTrigger === 'initial' && afterInitial.errors === 0 && order2StillPending === 'pending', JSON.stringify({ start: watcherStart, afterInitial, order2StillPending }));
  // 启动后把申请时间回拨到 25h 前（模拟等待超时）；此后不做任何接口调用/刷新，只等待真实定时器
  await js('const list = JSON.parse(localStorage.getItem("sxg:orders:u-13800138000") || "[]"); const o = list.find((x) => x.id === ' + JSON.stringify(order2) + '); const r = o.afterSales.find((x) => x.id === ' + JSON.stringify(as2) + '); r.requestedAt = ' + fixedNow + ' - 25 * 3600 * 1000; localStorage.setItem("sxg:orders:u-13800138000", JSON.stringify(list)); return "ok";');
  let order2Done = false;
  let watcherAfter = null;
  for (let i = 0; i < 40; i += 1) {
    await sleep(110);
    const snap = JSON.parse(await js('const o = JSON.parse(localStorage.getItem("sxg:orders:u-13800138000") || "[]").find((x) => x.id === ' + JSON.stringify(order2) + '); const w = window.__r5watch; return JSON.stringify({ status: o ? o.status : "", runs: w.runs, lastTrigger: w.lastTrigger, errors: w.errors, scanning: w.scanning });'));
    if (snap.status === 'refunded') { order2Done = true; watcherAfter = snap; break; }
  }
  if (!order2Done) watcherAfter = JSON.parse(await js('const w = window.__r5watch; const o = JSON.parse(localStorage.getItem("sxg:orders:u-13800138000") || "[]").find((x) => x.id === ' + JSON.stringify(order2) + '); return JSON.stringify({ status: o ? o.status : "", runs: w.runs, lastTrigger: w.lastTrigger, errors: w.errors, scanning: w.scanning });'));
  check('D3 真实定时器自动处理：未刷新/未调用任何接口，订单由 interval 回调自动变 refunded；runs 增加、lastTrigger=interval、errors=0', order2Done === true && watcherAfter && watcherAfter.status === 'refunded' && watcherAfter.runs >= afterInitial.runs + 1 && watcherAfter.lastTrigger === 'interval' && watcherAfter.errors === 0, JSON.stringify({ done: order2Done, watcher: watcherAfter, initialRuns: afterInitial.runs }));
  // 停止测试 watcher（避免继续刷），再核对数据
  await js('window.__r5watch.stop(); return "ok";');
  const afterAuto = await rawOrder(order2);
  const autoRec = afterAuto.afterSales.find((r) => r.id === as2);
  const autoProd = await productInfo();
  const autoAudit = autoProd.audits.find((a) => a.orderId === order2);
  check('D4 定时自动退款的记录：status=refunded、decidedBy=system、stockRestored/dealEventsRolledBack/salesRolledBack=true；事件含「超过 24 小时未处理，系统自动同意退款」', afterAuto.status === 'refunded' && autoRec.status === 'refunded' && autoRec.decidedBy === 'system' && autoRec.stockRestored === true && autoRec.dealEventsRolledBack === true && autoRec.salesRolledBack === true && autoRec.events.some((e) => e.message.includes('超过 24 小时未处理，系统自动同意退款')), JSON.stringify({ decidedBy: autoRec.decidedBy, flags: [autoRec.stockRestored, autoRec.dealEventsRolledBack, autoRec.salesRolledBack] }));
  check('D5 定时自动退款后回滚一致：sales/soldCount 4107→4106；批次 sold 1→0、on-sale；商品 stock=602+1=603、stockAvailable 回 600；成交事件移除 + 审计 removedQty=1；stop 后监听已移除', autoProd.sales === 4106 && autoProd.soldCount === 4106 && autoProd.batchSold === 0 && autoProd.batchListing === 'on-sale' && autoProd.stock === stockBeforeD.stock + 1 && autoProd.stock === 603 && autoProd.stockAvailable === stockBeforeD.stockAvailable && autoProd.stockAvailable === 600 && !autoProd.deals.some((e) => e.orderId === order2) && autoAudit && autoAudit.removedQty === 1 && autoAudit.removedCount === 1 && autoRec.stockRestoreInfo.dealRollback.rolledBack === true && autoRec.stockRestoreInfo.salesRollback.rolledBack === true, JSON.stringify({ sales: autoProd.sales, soldCount: autoProd.soldCount, batchSold: autoProd.batchSold, stock: autoProd.stock, available: autoProd.stockAvailable, dealCount: autoProd.dealCount, audit: autoAudit ? { qty: autoAudit.removedQty } : null }));
  await nav('#/orders', 1200);
  await waitUntil(async () => exists(cardSel(order2) + '[data-status="refunded"]'), 'order2 auto refunded card after reload');
  const card2Text = await txt(cardSel(order2));
  check('D6 重新打开订单页：订单 2 主状态已退款、徽标已退款、提示平台自动处理（商家超时未处理）+ 通知条出现自动退款通知', (await txt(cardSel(order2) + ' [data-role="order-status"]')).trim() === '已退款' && card2Text.includes('已退款') && card2Text.includes('平台自动处理') && (await txt('[data-role="orders-notifications"]')).includes('商家超时未处理，平台已自动同意退款'), card2Text.replace(/\s+/g, ' ').slice(0, 150));
  await scrollToSel(cardSel(order2));
  await shot('r5-07-buyer-auto-refund-timer.png', false);
  // 自动退款后首页榜单 / 商品销量最终核对
  await nav('#/', 900);
  await waitHomeRank();
  const finalRank = await rankInfo();
  const finalDomRank = JSON.parse(await domRankMetric('p-1012'));
  check('D7 最终首页成交榜：p-1012 仍为「成交 2 件」（两笔走查订单均不计入净成交）；榜单非兜底', finalRank.ok && finalRank.fallback === false && finalRank.metric === 2 && finalDomRank.present === true && finalDomRank.metric === '成交 2 件', JSON.stringify({ api: finalRank.metric, dom: finalDomRank.metric }));
  await scrollToSel('[data-role="rank-deal"]');
  await shot('r5-08-home-deal-ranking-final.png', false);
  await nav('#/product/p-1012', 900);
  await waitUntil(async () => exists('[data-role="rating-summary"] [data-role="sales"]'), 'final product sales');
  const finalSales = await domSalesNumber();
  check('D8 最终商品详情「已售」= 4,106（两笔退款均回滚，销量净额与基线一致）', finalSales.num === 4106 && finalSales.text === '已售 4,106', finalSales.text);

  /* ══════════ E. 移动端无溢出 + 异常统计 ══════════ */
  section('E. 移动端 390 无横向溢出 + 真实走查异常统计');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sid);
  await nav('#/orders', 1000);
  await waitUntil(async () => (await countSel('.order-card')) >= 2, 'mobile buyer orders');
  const ovM = await overflow();
  check('E1 移动端 390 买家订单页：已退款 / 自动退款卡片渲染（含回滚提示），无横向溢出', ovM.scrollWidth <= ovM.innerWidth + 1 && (await txt(cardSel(order2))).includes('已退款'), JSON.stringify(ovM));
  await shot('r5-09-buyer-orders-mobile-390.png', true);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false }, sid);
  check('X1 真实走查未出现未捕获异常（Runtime.exceptionThrown = 0）', cdp.exceptions.length === 0, JSON.stringify(cdp.exceptions));
  check('X2 真实走查无 console.error', cdp.consoleErrors.length === 0, JSON.stringify(cdp.consoleErrors));
  const failedResults = results.filter((r) => !r.ok);
  check('X3 走查断言全部通过（失败=' + failedResults.length + '）', failedResults.length === 0, failedResults.map((r) => r.name).join('；'));

  const summary = {
    startedAt, finishedAt: new Date().toISOString(), base: BASE, chrome: version.Browser,
    total: results.length, passed: results.filter((r) => r.ok).length, failed: failedResults.length,
    exceptions: cdp.exceptions, consoleErrors: cdp.consoleErrors, screenshots,
    orders: { manualRefundOrder: order1, slaAutoRefundOrder: order2, afterSales: { as1, as2 } },
    results,
  };
  writeFileSync(path.join(OUT_DIR, 'after-sales-r5-walkthrough-result.json'), JSON.stringify(summary, null, 2), 'utf8');
  console.log('\n════════════════════════════════════════════════════════════');
  console.log('真实 Chrome 走查 R5：通过 ' + summary.passed + ' / ' + summary.total + '，失败 ' + summary.failed + '，未捕获异常 ' + cdp.exceptions.length + '，console.error ' + cdp.consoleErrors.length + '，截图 ' + screenshots.length + ' 张');
  console.log('结果 JSON：' + path.join(OUT_DIR, 'after-sales-r5-walkthrough-result.json'));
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
      await shot('99-r5-walkthrough-failure.png', true);
      const dump = await js('return { hash: location.hash, title: document.title, toast: (document.querySelector("[data-role=\\"toast\\"]") || {}).innerText || "", modal: (document.querySelector("[data-role=\\"modal\\"]") || {}).innerText || "", h1: (document.querySelector("h1") || {}).innerText || "" };');
      console.error('失败现场：' + JSON.stringify(dump).slice(0, 1200));
      writeFileSync(path.join(OUT_DIR, 'after-sales-r5-walkthrough-failure.json'), JSON.stringify({ error: String((error && error.stack) || error), results, dump, exceptions: cdp.exceptions, consoleErrors: cdp.consoleErrors, screenshots }, null, 2), 'utf8');
    }
  } catch (inner) { /* ignore */ }
  process.exitCode = 1;
} finally {
  try { if (chromeProc) chromeProc.kill(); } catch (error) { /* ignore */ }
  try { if (serverProc) serverProc.kill(); } catch (error) { /* ignore */ }
}
