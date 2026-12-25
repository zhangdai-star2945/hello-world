#!/usr/bin/env node
/**
 * e2e-render.mjs —— 零依赖端到端渲染验证器（Headless Chrome + CDP）
 *
 * 用途：在真实浏览器中渲染「定期购」的各路由，采集
 *   1) 页面是否真的渲染出内容（非白屏）
 *   2) 是否存在横向溢出（R12 硬性要求）
 *   3) 是否出现 undefined / NaN / [object Object] / TODO 等脏文本
 *   4) 断点下的关键布局特征（底部 TabBar vs 顶部导航）
 *   5) 截图（移动端 390 / 桌面端 1280）供人工看图复核
 *
 * 用法：
 *   node tools/e2e-render.mjs                       # 自动探测端口与 Chrome
 *   node tools/e2e-render.mjs --port 5173 --out .qa
 *
 * 退出码：0 = 全部场景通过；1 = 有场景失败；2 = 环境不可用（无 Chrome / 服务未起）
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const argOf = (name, fallback) => {
  // 同时支持 `--name value` 与 `--name=value`（后者手打更省事，也便于脚本传参）
  const eq = argv.find((item) => item.indexOf('--' + name + '=') === 0);
  if (eq) return eq.slice(('--' + name + '=').length) || fallback;
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const PORT = Number(argOf('port', 5173));
const OUT_DIR = path.resolve(argOf('out', '.qa'));
/** 工程根（tools/ 的上一级）—— 用于「服务端代码 vs 磁盘代码」新鲜度对拍 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CDP_PORT = Number(argOf('cdp', 9333));
const SETTLE_MS = Number(argOf('settle', 700));

/* ------------------------------------------------------------------ *
 * CR-03 定期购：场景准备脚本与页面级断言
 * ------------------------------------------------------------------ */

const LOGIN = { phone: '13800138000', password: 'Sxg12345' };
/** CR-04：生产经理演示账号（唯一能进 #/factory 的角色） */
const FACTORY_LOGIN = { phone: '13700137000', password: 'Sxg12345' };

/**
 * CR-04 生产端场景准备：
 *   seed=true  → 先用买家下单（模拟定期购自动下单），再切生产经理并接收订单 + 生成批次
 *   最后统一切到 hashTo
 */
function FACTORY_SETUP(options = {}) {
  const hashTo = options.hashTo || '#/factory';
  const seed = options.seed !== false;
  return `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const mock = (await import('/src/js/api/mock-api.js')).default;
  const prod = (await import('/src/js/api/production-api.js')).default;
  const out = { lines: 0, batches: 0, mergeSources: 0, seedOrders: 0, saleReset: 0 };
  await prod.clearFactoryData().catch(() => {});

  // ⚠ 自给自足（不依赖前序场景留下的状态）
  // 历史事故：某个场景把 p-1004 的批次买光后，createOrderFromPlan 会**转成预定**（依然返回 ok:true），
  // 于是 ingestOrders 拿到 0 行 → 生产端渲染成空态，看起来像"生产端坏了"，实际是测试间的状态耦合。
  for (const key of Object.keys(localStorage)) {
    if (key.indexOf('sxg:orders:') === 0) localStorage.removeItem(key);
  }
  try {
    const saleBatches = JSON.parse(localStorage.getItem('sxg:sale:batches') || '[]');
    if (Array.isArray(saleBatches) && saleBatches.length) {
      for (const batch of saleBatches) {
        if (Number(batch.soldQty || 0) !== 0) out.saleReset += 1;
        batch.soldQty = 0;
        batch.listing = 'on-sale';
      }
      localStorage.setItem('sxg:sale:batches', JSON.stringify(saleBatches));
    }
  } catch (error) { out.saleResetError = String(error && error.message); }

  ${seed ? `
  // ① 用买家身份下一张订单（等价于定期购自动下单）
  localStorage.removeItem('sxg:session');
  sessionStorage.removeItem('sxg:session');
  await mock.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: true });
  const products = JSON.parse(localStorage.getItem('sxg:products') || '[]');
  const product = products.find((p) => p.id === 'p-1004') || products[0];
  const specId = (product.specs && product.specs[0] && product.specs[0].id) || '';
  const orderA = await mock.createOrderFromPlan({ items: [{ productId: product.id, specId, qty: 2, unitPriceCents: 6500 }], source: { planId: 'PL-DEMO-1', planName: '五常大米 · 到价再囤' }, at: Date.now() });
  const orderB = await mock.createOrderFromPlan({ items: [{ productId: product.id, specId, qty: 3, unitPriceCents: 6400 }], source: { planId: 'PL-DEMO-2', planName: '五常大米 · 每三天补' }, at: Date.now() });
  out.seedOrders = (orderA && orderA.ok ? 1 : 0) + (orderB && orderB.ok ? 1 : 0);
  out.seedOrderError = [orderA, orderB].filter((r) => r && !r.ok).map((r) => r.error && r.error.code).join(',');
  localStorage.removeItem('sxg:session');
  sessionStorage.removeItem('sxg:session');

  // ② 切生产经理：接收 → 生成批次
  await mock.loginByPassword({ phone: '13700137000', password: 'Sxg12345', remember: true });
  const ing = await prod.ingestOrders();
  out.lines = ing.ok ? ing.data.added : -1;
  const gen = await prod.generateTasks();
  out.batches = gen.ok ? gen.data.batches.length : -1;
  out.mergeSources = gen.ok ? gen.data.batches.reduce((max, b) => Math.max(max, (b.sources || []).length), 0) : -1;
  out.ingestTwice = (await prod.ingestOrders()).ok ? (await prod.ingestOrders()).data.added : -1;
  ` : `
  await mock.loginByPassword({ phone: '13700137000', password: 'Sxg12345', remember: true });
  await prod.ingestOrders();
  `}

  location.hash = ${JSON.stringify(hashTo)};
  await sleep(1000);

  // 种子自检：造不出订单行就**直接失败**并报出根因（否则页面渲染成空态会被下一条"页面断言"兜住，
  // 看起来像生产端坏了，实际是种子没造出数据 / 被前序场景污染）。
  if (${seed ? 'true' : 'false'} && out.lines <= 0) {
    throw new Error('FACTORY_SETUP 种子无效：lines=' + out.lines + ' batches=' + out.batches
      + ' seedOrders=' + out.seedOrders + ' seedOrderError=' + (out.seedOrderError || '')
      + ' saleReset=' + out.saleReset + '（多半是 createOrderFromPlan 被转成了预定 → 没有订单行）');
  }
  return JSON.stringify(out);
})()`;
}

/** 生产端页面级断言：三段结构齐备 + 数据非空 */
function FACTORY_ASSERT(kind) {
  return `(function () {
  const q = (s) => document.querySelector(s);
  const count = (sel) => Array.from(document.querySelectorAll(sel)).reduce((sum, n) => sum + n.children.length, 0);
  const stats = {};
  for (const node of document.querySelectorAll('[data-stat]')) {
    const value = node.querySelector('.factory-stat__value');
    stats[node.getAttribute('data-stat')] = value ? value.textContent.trim() : '';
  }
  const stages = Array.from(document.querySelectorAll('.factory-stage')).map((n) => n.getAttribute('data-stage') + '=' + (n.querySelector('.factory-stage__value') || {}).textContent);
  const lines = document.querySelectorAll('.factory-line').length;
  const tasks = document.querySelectorAll('.factory-task').length;
  const batches = document.querySelectorAll('.factory-batch').length;
  const genBtn = q('[data-action="generate-tasks"]');
  const ingestBtn = q('[data-action="ingest-orders"]');
  const text = (q('.factory-page') || document.body).innerText.replace(/\\s+/g, ' ').trim();
  const ok = !!q('[data-role="factory-page"]') && stages.length === 3 && !!genBtn && !!ingestBtn &&
    (${kind === 'seeded' ? 'lines > 0 && batches > 0 && Number(stats.queued.split(" ")[0]) > 0' : 'true'});
  return JSON.stringify({ ok, kind: ${JSON.stringify(kind)}, lines, tasks, batches, stages, stats,
    actions: Array.from(document.querySelectorAll('.factory-page [data-action]')).map((n) => n.getAttribute('data-action')).filter((v, i, a) => a.indexOf(v) === i),
    textHead: text.slice(0, 160) });
})()`;
}

/**
 * CR-05 B 端「商品管理」场景准备：
 *   清空生产端 → 用买家下一张订单 → 切生产经理接收/生成/开工/完工
 *   → 得到一条 `pending-cert` 批次（缺货号 + 缺证明）→ 切到 #/products-admin
 */
function ADMIN_SETUP(options = {}) {
  const hashTo = options.hashTo || '#/products-admin';
  return `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const mock = (await import('/src/js/api/mock-api.js')).default;
  const prod = (await import('/src/js/api/production-api.js')).default;
  const out = { batches: 0, batchId: '', qty: 0, listing: '' };
  await prod.clearFactoryData().catch(() => {});
  localStorage.removeItem('sxg:session');
  sessionStorage.removeItem('sxg:session');
  await mock.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: true });
  const products = JSON.parse(localStorage.getItem('sxg:products') || '[]');
  const product = products[0];
  const spec = (product.specs && product.specs[0]) || {};
  await mock.createOrderFromPlan({
    items: [{ productId: product.id, specId: spec.id, qty: 10 }],
    source: { planId: 'PL-ADMIN-DEMO', planName: '商品管理演示' },
    at: Date.now(),
  });
  localStorage.removeItem('sxg:session');
  sessionStorage.removeItem('sxg:session');
  await mock.loginByPassword({ phone: '13700137000', password: 'Sxg12345', remember: true });
  await mock.setUserRole('factory');
  await prod.ingestOrders();
  const gen = await prod.generateTasks();
  const batch = gen.ok ? (gen.data.batches.find((b) => b.productId === product.id) || gen.data.batches[0]) : null;
  if (batch) {
    await prod.startBatch(batch.batchId);
    const good = Math.max(1, batch.qty - 3);
    await prod.completeBatch(batch.batchId, { goodQty: good, defectQty: batch.qty - good });
    out.batches = 1;
    out.batchId = batch.batchId;
    out.qty = batch.qty;
    const stored = (JSON.parse(localStorage.getItem('sxg:factory:batches') || '[]')).find((b) => b.batchId === batch.batchId) || {};
    out.listing = stored.listing || '';
  }
  location.hash = ${JSON.stringify(hashTo)};
  await sleep(1400);
  return JSON.stringify(out);
})()`;
}

/** B 端「商品管理」页面级断言：三分区 + 分组参数行 + 批次卡 + 待办 */
function ADMIN_ASSERT(kind) {
  return `(function () {
  const q = (s) => document.querySelector(s);
  const rows = Array.from(document.querySelectorAll('[data-role="param-rows"] .admin-param-row'));
  const groups = new Set(rows.map((row) => {
    const input = row.querySelector('[data-field="param-group"]');
    return input ? String(input.value || '').trim() : '';
  }).filter(Boolean));
  const cards = Array.from(document.querySelectorAll('.admin-batch'));
  const todoItems = Array.from(document.querySelectorAll('[data-role="todo-list"] .admin-todo__item'));
  const text = (q('.products-admin-page') || document.body).innerText.replace(/\\s+/g, ' ').trim();
  const card = cards[0] || null;
  const ok = !!q('[data-role="products-admin-page"]') &&
    !!q('[data-role="admin-todos"]') && !!q('[data-role="admin-profile"]') && !!q('[data-role="admin-batches"]') &&
    rows.length >= 9 && groups.size >= 2 &&
    !!q('[data-field="lot-no"]') && !!q('[data-action="publish-batch"]') &&
    (${kind === 'seeded' ? 'cards.length >= 1 && todoItems.length >= 1' : 'true'});
  return JSON.stringify({ ok, kind: ${JSON.stringify(kind)}, rows: rows.length, groups: [...groups],
    cards: cards.length, todoItems: todoItems.length,
    cardListing: card ? card.getAttribute('data-listing') : null,
    hasCertEntry: !!q('[data-action="save-cert"]'), hasLotSave: !!q('[data-action="save-lot"]'),
    textHead: text.slice(0, 200) });
})()`;
}

/**
 * 买家侧（CR-05 第二步）——把某个规格的种子批次**买光**，让商详主按钮进入「预定」态。
 * 走真实链路：addToCart → createOrder（收货人必须显式传，createOrder 不吃"记住的收货人"）。
 */
const PREORDER_SETUP = `(async () => {
  const mock = (await import('/src/js/api/mock-api.js')).default;
  const batches = JSON.parse(localStorage.getItem('sxg:sale:batches') || '[]');
  const target = batches.find((b) => b.listing === 'on-sale' && Number(b.sellableQty) - Number(b.soldQty || 0) > 0);
  if (!target) return JSON.stringify({ ok: false, reason: '没有在售批次' });
  const remain = Number(target.sellableQty) - Number(target.soldQty || 0);
  const add = await mock.addToCart({ productId: target.productId, specId: target.specId, qty: remain });
  if (!add.ok) return JSON.stringify({ ok: false, reason: 'addToCart:' + (add.error && add.error.code) });
  const order = await mock.createOrder({ receiver: { name: '测试收货人', phone: '13800138000', address: '上海市浦东新区测试路 1 号' } });
  if (!order.ok) return JSON.stringify({ ok: false, reason: 'createOrder:' + (order.error && order.error.code) });
  const after = JSON.parse(localStorage.getItem('sxg:sale:batches') || '[]').find((b) => b.batchId === target.batchId) || {};
  // 买光后切到商详（场景的 hash 是 '#/'，必须由 preScript 自己导航到目标商品页）
  location.hash = '#/product/' + target.productId;
  await new Promise((r) => setTimeout(r, 1400));
  return JSON.stringify({ ok: true, productId: target.productId, specId: target.specId, qty: remain, soldQty: after.soldQty, listing: after.listing });
})()`;

const PRODUCT_PARAMS_ASSERT = `(function () {
  const q = (s) => document.querySelector(s);
  const groups = Array.from(document.querySelectorAll('[data-role="spec-group"]'));
  const titles = groups.map((node) => node.textContent.replace(/\\s+/g, ' ').trim().slice(0, 12));
  const expected = ['基础参数', '规格参数', '执行标准', '质量与证明'];
  const ordered = expected.every((name, index) => titles[index] && titles[index].indexOf(name) === 0);
  const cert = q('[data-role="spec-cert"]');
  const certText = cert ? cert.textContent.replace(/\\s+/g, ' ').trim() : '';
  const ok = groups.length === expected.length && ordered &&
    /批次货号/.test(certText) && /证明编号/.test(certText) && /发证机构/.test(certText) &&
    /有效期至/.test(certText) && /\\.pdf/.test(certText) && /合格/.test(certText);
  return JSON.stringify({ ok, groups: groups.length, titles, certText: certText.slice(0, 220) });
})()`;

const SOLD_OUT_PREORDER_ASSERT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = { steps: [] };
  const button = document.querySelector('[data-action="buy-now"]');
  out.hasButton = !!button;
  out.mode = button ? button.dataset.mode : null;
  out.text = button ? button.textContent.trim() : null;
  out.hint = (document.querySelector('[data-role="sale-hint"]') || {}).textContent
    ? document.querySelector('[data-role="sale-hint"]').textContent.replace(/\\s+/g, ' ').trim().slice(0, 120) : '';
  if (button) { button.click(); await sleep(800); }
  const form = document.querySelector('[data-role="preorder-form"]');
  out.hasForm = !!form;
  if (form) {
    const qty = document.querySelector('[data-role="preorder-qty"]');
    if (qty) { qty.value = '1'; qty.dispatchEvent(new Event('input', { bubbles: true })); }
    const confirm = document.querySelector('[data-action="modal-confirm"]');
    out.hasConfirm = !!confirm;
    if (confirm) { confirm.click(); await sleep(1200); }
  }
  const list = JSON.parse(localStorage.getItem('sxg:preorders:u-13800138000') || '[]');
  out.preorders = list.length;
  out.queued = list.filter((item) => item.status === 'queued').length;
  out.ok = out.hasButton && out.mode === 'preorder' && out.hasForm && out.hasConfirm && out.queued >= 1;
  return JSON.stringify(out);
})()`;

const CATEGORY_FACET_ASSERT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};
  const box = document.querySelector('[data-role="param-facets"]');
  out.hasFacets = !!box && box.hidden !== true;
  out.chips = box ? box.querySelectorAll('[data-action="toggle-param"]').length : 0;
  const countOf = () => ((document.querySelector('[data-role="result-count"]') || {}).textContent || '').replace(/\\s+/g, ' ').trim();
  out.countBefore = countOf();
  out.hashBefore = location.hash;
  const chip = box ? box.querySelector('[data-action="toggle-param"]') : null;
  out.chipKey = chip ? chip.dataset.paramKey : null;
  out.chipValue = chip ? chip.dataset.paramValue : null;
  if (chip) { chip.click(); await sleep(900); }
  out.hashAfter = location.hash;
  out.countAfter = countOf();
  out.urlReplay = location.hash.indexOf('pf_') >= 0;
  out.ok = out.hasFacets && out.chips > 0 && !!chip && out.urlReplay && out.hashAfter !== out.hashBefore;
  return JSON.stringify(out);
})()`;


const ADMIN_PUBLISH_FLOW = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const set = (sel, value) => {
    const n = document.querySelector(sel);
    if (!n) return false;
    n.value = value;
    n.dispatchEvent(new Event('input', { bubbles: true }));
    n.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  };
  const click = (sel) => { const n = document.querySelector(sel); if (!n) return false; n.click(); return true; };
  const listingOf = () => { const c = document.querySelector('.admin-batch'); return c ? c.getAttribute('data-listing') : null; };
  const out = { steps: [] };
  out.hasCard = !!document.querySelector('.admin-batch');
  out.before = listingOf();
  out.lotSet = set('[data-field="lot-no"]', 'LOT-E2E-001');
  out.lotSave = click('[data-action="save-lot"]');
  await sleep(1000);
  out.afterLot = listingOf();
  out.certSet = set('[data-field="cert-no"]', 'Q-E2E-001')
    && set('[data-field="cert-issuer"]', '湖北省粮油食品质量监督检测中心')
    && set('[data-field="cert-issued"]', '2026-01-01')
    && set('[data-field="cert-valid"]', '2099-01-01')
    && set('[data-field="cert-conclusion"]', '合格')
    && set('[data-field="cert-file"]', '批次合格证明-LOT-E2E-001.pdf');
  out.certSave = click('[data-action="save-cert"]');
  await sleep(1000);
  out.afterCert = listingOf();
  out.publish = click('[data-action="publish-batch"]');
  await sleep(1400);
  const card = document.querySelector('.admin-batch');
  out.finalListing = card ? card.getAttribute('data-listing') : null;
  out.cardText = card ? card.textContent.replace(/\\s+/g, ' ').trim().slice(0, 200) : '';
  out.todoItems = document.querySelectorAll('[data-role="todo-list"] .admin-todo__item').length;
  // 按卡片上的 data-id 精确取那一条批次（批次表里可能还有别的批次，取 [0] 会读错）
  const batchId = card ? card.getAttribute('data-id') : '';
  const stored = (JSON.parse(localStorage.getItem('sxg:factory:batches') || '[]'))
    .find((b) => b && b.batchId === batchId) || {};
  out.batchId = batchId;
  out.storedListing = stored.listing || null;
  out.storedLotNo = stored.lotNo || null;
  out.storedCertNo = (stored.cert && stored.cert.certNo) || null;
  return JSON.stringify({ ok: out.finalListing === 'on-sale' && out.storedListing === 'on-sale'
    && out.storedLotNo === 'LOT-E2E-001' && out.storedCertNo === 'Q-E2E-001', ...out });
})()`;


function planSetup(options = {}) {
  const hashTo = options.hashTo || '#/plans';
  const advanceDays = Number(options.advanceDays || 0);
  const seedPlans = options.seedPlans !== false;
  const isoDay = (() => {
    const day = new Date().getDay();
    return day === 0 ? 7 : day;
  })();
  return `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const planApi = (await import('/src/js/api/plan-api.js')).default;
  const products = JSON.parse(localStorage.getItem('sxg:products') || '[]');
  const specOf = (id) => (((products.find((p) => p.id === id) || {}).specs || [{}])[0] || {}).id || '';
  const nameOf = (id) => String((products.find((p) => p.id === id) || {}).title || id).slice(0, 6);
  const market = (await import('/src/js/core/market.js'));
  const result = { seeded: 0, advanced: 0, orders: 0, pending: 0, logs: 0 };
  await planApi.resetClock();
  ${seedPlans
    ? `
  const p1004 = products.find((p) => p.id === 'p-1004') || { priceCents: 6900, originPriceCents: 8900, id: 'p-1004' };
  const p1001 = products.find((p) => p.id === 'p-1001') || { priceCents: 9900, originPriceCents: 15800, id: 'p-1001' };
  const today = market.marketSnapshot(p1004, { day: 0, specId: specOf('p-1004') }).priceCents;
  const c1 = await planApi.savePlan({
    name: nameOf('p-1004') + ' · 到价再囤', productId: 'p-1004', specId: specOf('p-1004'), qty: 2,
    schedule: { kind: 'interval', everyDays: 3, hour: 9, leadDays: 0, weekday: ${isoDay}, monthDay: 1 },
    conditions: { mode: 'all', items: [{ kind: 'price', op: '<=', value: Math.max(100, today) }] },
    action: 'confirm', guards: { budgetCents: 50000, autoMaxCents: 20000 },
  });
  const c2 = await planApi.savePlan({
    name: nameOf('p-1001') + ' · 每两天补', productId: 'p-1001', specId: specOf('p-1001'), qty: 1,
    schedule: { kind: 'interval', everyDays: 2, hour: 9, leadDays: 0, weekday: ${isoDay}, monthDay: 1 },
    conditions: { mode: 'all', items: [{ kind: 'stock', op: 'in_stock' }] },
    action: 'auto', guards: { budgetCents: 0, autoMaxCents: 0 },
  });
  result.seeded = [c1, c2].filter((r) => r.ok).length;
  const c3 = await planApi.savePlan({
    name: nameOf('p-1001') + ' · 每月囤', productId: 'p-1001', specId: specOf('p-1001'), qty: 5,
    schedule: { kind: 'monthly', monthDay: 20, hour: 9, leadDays: 3, weekday: ${isoDay}, everyDays: 7 },
    conditions: { mode: 'all', items: [{ kind: 'rating', op: '>=', value: 95 }, { kind: 'sinceLastPurchase', op: '>=', value: 25 }] },
    action: 'confirm', guards: { budgetCents: 30000, autoMaxCents: 10000 },
  });
  if (c3.ok) { result.seeded += 1; await planApi.setPlanStatus(c3.data.plan.id, 'paused'); }
  `
    : ''}
  ${advanceDays > 0 ? `const adv = await planApi.advanceClock(${advanceDays}); result.advanced = ${advanceDays}; result.orders = adv.data.ranCheck ? adv.data.ranCheck.executed.length : 0; result.pending = adv.data.ranCheck ? adv.data.ranCheck.pendings.length : 0;` : ''}
  const overview = await planApi.getOverview();
  result.plans = overview.data.plans.length;
  result.pendingOpen = overview.data.stats.pendingCount;
  result.logs = overview.data.logs.length;
  location.hash = ${JSON.stringify(hashTo)};
  await sleep(900);
  return JSON.stringify(result);
})()`;
}

/** plans.js 页面级断言：结构存在 + 数据非空（seeded 档） */
function PLAN_ASSERT(kind) {
  return `(function () {
  const count = (sel) => Array.from(document.querySelectorAll(sel)).reduce((sum, n) => sum + n.children.length, 0);
  const cards = document.querySelectorAll('.plan-card');
  const cal = document.querySelectorAll('.plans-cal__day');
  const stats = {};
  for (const node of document.querySelectorAll('[data-stat]')) {
    const value = node.querySelector('.plans-stat__value');
    stats[node.getAttribute('data-stat')] = value ? value.textContent.trim() : '';
  }
  const pending = count('[data-role="pending-list"]');
  const logs = count('[data-role="log-list"]');
  const page = document.querySelector('.plans-page') || document.body;
  const text = (page.innerText || '').replace(/\\s+/g, ' ').trim();
  const hasCalendar = !!document.querySelector('[data-role="calendar"]');
  const expectedCards = ${kind === 'seeded' ? 3 : 0};
  const ok = cards.length >= expectedCards && cal.length >= 28 && hasCalendar &&
    (${kind === 'seeded' ? 'Number(stats.pending) >= 1 && logs > 0 && Number(stats.active) >= 1' : 'true'});
  return JSON.stringify({
    ok, kind: ${JSON.stringify(kind)}, cards: cards.length, calendarDays: cal.length, pending, logs, stats,
    actions: Array.from(document.querySelectorAll('.plans-page [data-action]')).map((n) => n.getAttribute('data-action')).filter((v, i, a) => a.indexOf(v) === i),
    textHead: text.slice(0, 160),
  });
})()`;
}

/** 真交互断言：页面按钮 → plan-api → 落库 */
const PLAN_INTERACTION_ASSERT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key) || JSON.stringify(fallback)); } catch { return fallback; } };
  const out = { steps: [] };
  const ordersBefore = read('sxg:orders:u-13800138000', []).length;
  const openBefore = read('sxg:plan-pending:u-13800138000', []).filter((p) => p.status === 'open').length;

  const confirmBtn = document.querySelector('[data-action="confirm-pending"]');
  out.steps.push('confirmBtn=' + !!confirmBtn);
  if (confirmBtn) {
    confirmBtn.click();
    await sleep(1600);
  }
  const ordersAfter = read('sxg:orders:u-13800138000', []);
  const openAfter = read('sxg:plan-pending:u-13800138000', []).filter((p) => p.status === 'open').length;
  out.ordersDelta = ordersAfter.length - ordersBefore;
  out.openBefore = openBefore;
  out.openAfter = openAfter;
  out.planOrder = ordersAfter.filter((o) => o.source && o.source.type === 'plan').length;

  const dayBtn = document.querySelector('[data-action="advance-day"]');
  /**
   * 时钟已按账号隔离（task-12）：主键是 sxg:clock:<userId>，旧的全局 sxg:clock 只作只读回退。
   * 这里必须读【当前登录账号】那一份 —— 旧的读法（直接读全局键）改键后会永远得到 undefined，
   * 断言随之静默失效（本轮实测：它会让这条场景假红）。注意：本段位于模板字符串内部，注释里不要出现反引号。
   */
  const clockDayOf = (userId) => {
    const own = read('sxg:clock:' + userId, null);
    if (own && typeof own.day === 'number') return own.day;
    const legacy = read('sxg:clock', null);
    return legacy && typeof legacy.day === 'number' ? legacy.day : 0;
  };
  const dayBefore = clockDayOf('u-13800138000');
  out.steps.push('advanceBtn=' + !!dayBtn);
  if (dayBtn) {
    dayBtn.click();
    await sleep(1800);
  }
  const dayAfter = clockDayOf('u-13800138000');
  out.dayBefore = dayBefore;
  out.dayAfter = dayAfter;
  // 页面上的天数必须跟着更新（证明渲染与落库一致）
  const clockText = (document.querySelector('[data-role="clock-day"], .plans-hero') || {}).textContent || '';
  out.clockText = clockText.replace(/\\s+/g, ' ').trim().slice(0, 60);
  out.ok = !!confirmBtn && !!dayBtn && out.ordersDelta >= 1 && out.openAfter === openBefore - 1 &&
    out.planOrder >= 1 && dayAfter === dayBefore + 1 && out.clockText.includes(String(dayAfter));
  return JSON.stringify(out);
})()`;


/**
 * 个人中心「退出登录」真交互断言
 * 背景：用户报「按钮能点但没反应」。根因是 modal.confirm 覆盖了调用方的 onConfirm，
 * 业务回调从未执行 —— 所以必须**真点一次**才算证明修好了，只断言按钮存在毫无意义。
 */
const LOGOUT_ASSERT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};
  const btn = document.querySelector('[data-action="logout"]');
  out.hasButton = !!btn;
  if (!btn) return JSON.stringify({ ok: false, reason: '找不到退出登录按钮', ...out });
  btn.click();
  await sleep(400);
  const confirmBtn = document.querySelector('[data-action="modal-confirm"]');
  out.modalOpened = !!confirmBtn;
  if (!confirmBtn) return JSON.stringify({ ok: false, reason: '确认弹层没有出现', ...out });
  confirmBtn.click();
  await sleep(2200);
  out.hash = location.hash;
  out.hasSession = (() => { try { return !!(localStorage.getItem('sxg:session') || sessionStorage.getItem('sxg:session')); } catch { return null; } })();
  out.mustReLogin = !!document.querySelector('[data-action="send-code"], [data-role="login-form"], form');
  out.ok = out.modalOpened && out.hash.indexOf('#/login') === 0 && out.hasSession === false;
  return JSON.stringify(out);
})()`;

/** 购物车删除回归：往车里加一件商品并跳到购物车 */
const CART_SETUP = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const mock = (await import('/src/js/api/mock-api.js')).default;
  const products = JSON.parse(localStorage.getItem('sxg:products') || '[]');
  const product = products.find((p) => p.id === 'p-1004') || products[0];
  const specId = (product.specs && product.specs[0] && product.specs[0].id) || '';
  const added = await mock.addToCart({ productId: product.id, specId, qty: 2 });
  location.hash = '#/cart';
  await sleep(1200);
  return JSON.stringify({ added: !!(added && added.ok), hash: location.hash });
})()`;

/**
 * 购物车删除单行真交互断言
 * 同一个 modal.confirm 坑：删除也把业务写在 onConfirm 里 —— 修复前同样是「点了没反应」。
 */
const CART_DELETE_ASSERT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};
  out.linesBefore = document.querySelectorAll('.cart-line').length;
  const btn = document.querySelector('[data-action="remove-line"]');
  out.hasButton = !!btn;
  if (!btn) return JSON.stringify({ ok: false, reason: '购物车里找不到删除按钮', ...out });
  btn.click();
  await sleep(400);
  const confirmBtn = document.querySelector('[data-action="modal-confirm"]');
  out.modalOpened = !!confirmBtn;
  if (!confirmBtn) return JSON.stringify({ ok: false, reason: '确认弹层没有出现', ...out });
  confirmBtn.click();
  await sleep(1800);
  out.linesAfter = document.querySelectorAll('.cart-line').length;
  out.ok = out.modalOpened && out.linesAfter < out.linesBefore;
  return JSON.stringify(out);
})()`;

/** plan-editor.js 页面级断言：条件构建器与表单齐备 */const PLAN_EDIT_ASSERT = `(function () {
  const q = (s) => document.querySelector(s);
  const kinds = Array.from(document.querySelectorAll('[data-action="cond-kind"]'));
  const addBtn = q('[data-action="add-condition"]');
  const save = q('[data-action="save"]');
  const mode = q('[data-action="cond-mode"]');
  const action = q('[data-action="action"]');
  const presetBtn = q('[data-action="preset-unconditional-auto"]');
  const protection = q('[data-role="editor-protection"]');
  const autoChip = q('[data-action="action"][data-value="auto"]');
  const page = q('.plan-edit-page') || document.body;
  const text = (page.innerText || '').replace(/\\s+/g, ' ').trim();
  // 带 ?productId= 预填的场景：消费者保障新口径 = 默认「无忧自动定期购」预设（无条件 0 条条件 + 动作 auto + 预算保护），
  // 不再默认低价门槛；同时必须渲染出消费者保障卡与一键预设入口。
  const prefilled = /productId=/.test(location.hash);
  const condRowsOnSeeded = prefilled ? kinds.length === 0 : true;
  const defaultPresetOk = prefilled ? (!!autoChip && autoChip.getAttribute('aria-pressed') === 'true' && kinds.length === 0) : true;
  return JSON.stringify({
    ok: !!addBtn && !!save && !!mode && !!action && !!q('[data-role="condition-list"]') && condRowsOnSeeded && defaultPresetOk && !!presetBtn && !!protection,
    condRows: kinds.length,
    autoActive: !!autoChip && autoChip.getAttribute('aria-pressed') === 'true',
    presetBtn: !!presetBtn,
    protection: !!protection,
    actions: Array.from(document.querySelectorAll('.plan-edit-page [data-action]')).map((n) => n.getAttribute('data-action')).filter((v, i, a) => a.indexOf(v) === i),
    textHead: text.slice(0, 160),
  });
})()`;

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);

/* ================================================================== *
 * D1 需求悬赏单场景助手
 * 数据一律走应用 API（bounty-api / mock-api），不直接改存储 —— 否则测不到真实链路。
 * ================================================================== */

/** 用应用 API 造一条「待认领」需求（买家身份发布），再按 as 切到目标身份并导航 */
function DEMAND_SEED(options = {}) {
  const who = options.as || 'factory';
  const title = options.title || 'E2E 悬赏 · 五常大米 500 斤';
  const hashTo = options.hashTo || '#/demands';
  return `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const mock = (await import('/src/js/api/mock-api.js')).default;
  const bounty = (await import('/src/js/api/bounty-api.js')).default;
  const out = { published: false, id: '', title: ${JSON.stringify(title)} };
  localStorage.removeItem('sxg:session');
  sessionStorage.removeItem('sxg:session');
  await mock.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: true });
  const cats = await mock.getCategories();
  // getCategories 返回 { ok, data: [分类...] }（data 本身就是数组，不是 {list}）
  const categoryId = (cats.ok && Array.isArray(cats.data) && cats.data[0] && cats.data[0].id) || '';
  const created = await bounty.publishBounty({
    title: ${JSON.stringify(title)},
    description: 'E2E 造的悬赏单（走应用 API，不直接改存储）',
    categoryId,
    targetQty: 500,
    targetUnit: '斤',
    targetPriceCents: 680,
    region: '上海市',
  });
  out.published = !!created.ok;
  out.id = created.ok ? created.data.demand.id : '';
  if (!created.ok) out.error = created.error && created.error.message;
  if (${JSON.stringify(who)} === 'factory') {
    await mock.loginByPassword({ phone: '13700137000', password: 'Sxg12345', remember: true });
    await mock.setUserRole('factory');
  } else if (${JSON.stringify(who)} === 'guest') {
    localStorage.removeItem('sxg:session');
    sessionStorage.removeItem('sxg:session');
  }
  location.hash = ${JSON.stringify(hashTo)};
  await sleep(1500);
  return JSON.stringify(out);
})()`;
}

/** 广场（未登录）：卡片 ≥1、有「待认领」状态标签、没有认领按钮 */
const DEMANDS_PLAZA_ASSERT = `(function () {
  const cards = Array.from(document.querySelectorAll('[data-role="demand-card"]'));
  const tags = cards.map((card) => {
    const node = card.querySelector('[data-role="demand-status"]');
    return node ? node.textContent.trim() : '';
  });
  const claimButtons = document.querySelectorAll('[data-action="claim"]').length;
  const listText = (document.querySelector('[data-role="demand-list"]') || document.body).textContent.replace(/\\s+/g, ' ').trim();
  const loggedOut = !localStorage.getItem('sxg:session');
  return JSON.stringify({
    ok: cards.length >= 1 && tags.indexOf('待认领') >= 0 && claimButtons === 0 && loggedOut,
    cards: cards.length, tags, claimButtons, loggedOut, text: listText.slice(0, 160),
  });
})()`;

/** 发布：填表 → 真点「发布需求」→ 跳详情 → 广场出现 */
const DEMAND_PUBLISH_ASSERT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const set = (sel, value) => {
    const node = document.querySelector(sel);
    if (!node) return false;
    node.value = value;
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  };
  await sleep(700); // 等分类下拉异步填充
  const categorySelect = document.querySelector('[data-field="category"]');
  const categoryValue = categorySelect && categorySelect.options.length > 1 ? categorySelect.options[1].value : '';
  const title = 'E2E 发布链路 · 大米 ' + String(Date.now()).slice(-5);
  const filled = set('[data-field="title"]', title)
    && set('[data-field="description"]', 'E2E：真实填表后点发布')
    && set('[data-field="category"]', categoryValue)
    && set('[data-field="qty"]', '100')
    && set('[data-field="unit"]', '斤')
    && set('[data-field="price"]', '6.80')
    && set('[data-field="region"]', '上海市');
  const button = document.querySelector('[data-action="publish"]');
  if (button) button.click();
  await sleep(1800);
  const hash = location.hash;
  const stored = JSON.parse(localStorage.getItem('sxg:demands') || '[]');
  const mine = stored.find((item) => item && item.title === title) || null;
  const titleNode = document.querySelector('[data-role="demand-title"]');
  const detailShown = !!titleNode && (titleNode.textContent || '').trim() === title;
  location.hash = '#/demands';
  await sleep(1600);
  const inPlaza = Array.from(document.querySelectorAll('[data-role="demand-card"]'))
    .some((card) => (card.textContent || '').includes(title));
  const reason = (categorySelect && categorySelect.options.length <= 1)
    ? '分类下拉是空的（页面 bug：demand-new.js:69 用了 result.data.list，而 getCategories 返回的 data 本身就是数组）'
    : !filled ? '表单没填全'
    : (!/^#\\/demand\\/DM/.test(hash) ? '发布后没跳到详情：' + hash
      : (!mine ? '存储里没有这条需求'
        : (!detailShown ? '详情页没渲染标题'
          : (!inPlaza ? '广场里找不到这条需求' : ''))));
  return JSON.stringify({ ok: !reason, filled, hash, id: mine && mine.id, detailShown, inPlaza, title, reason });
})()`;

/** 认领：factory 真点「认领」→ **跳转到需求详情页**，详情页状态为「已认领」 */
const DEMAND_CLAIM_ASSERT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const title = 'E2E 悬赏 · 五常大米 500 斤';
  const findCard = () => Array.from(document.querySelectorAll('[data-role="demand-card"]'))
    .find((card) => (card.textContent || '').includes(title)) || null;
  await sleep(500);
  const card = findCard();
  const before = card ? ((card.querySelector('[data-role="demand-status"]') || {}).textContent || '').trim() : null;
  const demandId = card ? card.getAttribute('data-id') : '';
  const button = card ? card.querySelector('[data-action="claim"]') : null;
  if (!button) {
    return JSON.stringify({ ok: false, before, reason: '广场里没有「认领」按钮（card=' + !!card + ' 状态=' + before + '）' });
  }
  button.click();
  await sleep(2000);
  const hash = location.hash;
  const expectedHash = '#/demand/' + encodeURIComponent(demandId);
  // 认领后的可读反馈：必须落到详情页（广场里已认领的单不再展示，停在广场等于没反馈）
  const statusNode = document.querySelector('[data-role="demand-status"]');
  const detailStatus = statusNode ? (statusNode.textContent || '').trim() : '';
  const detailTitle = (document.querySelector('[data-role="demand-title"]') || {}).textContent || '';
  const stored = JSON.parse(localStorage.getItem('sxg:demands') || '[]')
    .find((item) => item && (item.title || '') === title) || null;
  const users = JSON.parse(localStorage.getItem('sxg:users') || '[]');
  const factoryUser = users.find((user) => user && String(user.phone) === '13700137000') || null;
  const expectedSupplierId = factoryUser ? factoryUser.id : 'u-13700137000';
  // D2 起认领记录是 demand.claims[]（支持多家竞争）；D1 的单条 demand.claim 兼容读取
  const claims = !stored ? [] : (Array.isArray(stored.claims) ? stored.claims : (stored.claim ? [stored.claim] : []));
  const supplierId = claims.length ? claims[claims.length - 1].supplierId : null;
  const supplierIds = claims.map((item) => item && item.supplierId);
  const reason = hash.indexOf('#/demand/') !== 0 ? '认领后没有跳到详情页：' + hash
    : (hash !== expectedHash ? '跳到了别的需求：' + hash + '（应为 ' + expectedHash + '）'
      : (detailStatus !== '已认领' ? '详情页状态不是「已认领」：' + detailStatus
        : ((detailTitle || '').trim() !== title ? '详情页标题不对：' + detailTitle
          : (!stored || stored.status !== 'claimed' ? '存储里状态没变'
            : (supplierIds.indexOf(expectedSupplierId) < 0 ? '认领人不是生产经理（实际 ' + JSON.stringify(supplierIds) + '，期望含 ' + expectedSupplierId + '）' : '')))));
  return JSON.stringify({
    ok: before === '待认领' && !reason, before, hash, expectedHash, detailStatus, demandId,
    storedStatus: stored && stored.status,
    supplierId, supplierIds, expectedSupplierId, claims: claims.length, reason,
  });
})()`;

const DEMAND_CANCEL_ASSERT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const title = 'E2E 悬赏 · 五常大米 500 斤';
  const findCard = () => Array.from(document.querySelectorAll('[data-role="demand-card"]'))
    .find((card) => (card.textContent || '').includes(title)) || null;
  await sleep(500);
  const card = findCard();
  const before = card ? ((card.querySelector('[data-role="demand-status"]') || {}).textContent || '').trim() : null;
  const button = card ? card.querySelector('[data-action="cancel"]') : null;
  if (!button) {
    return JSON.stringify({ ok: false, before, reason: '「我的需求」里没有取消按钮（card=' + !!card + ' 状态=' + before + '）' });
  }
  button.click();
  await sleep(700);
  const confirm = document.querySelector('[data-action="modal-confirm"]');
  const modalShown = !!confirm;
  if (confirm) confirm.click();
  await sleep(1600);
  const after = findCard();
  const afterStatus = after ? ((after.querySelector('[data-role="demand-status"]') || {}).textContent || '').trim() : null;
  const stored = JSON.parse(localStorage.getItem('sxg:demands') || '[]')
    .find((item) => item && (item.title || '') === title) || null;
  const reason = !modalShown ? '点取消后没有弹确认框'
    : (afterStatus !== '已取消' ? '状态没变：' + afterStatus
      : (!stored || stored.status !== 'canceled' ? '存储里状态没变' : ''));
  return JSON.stringify({ ok: !reason, before, modalShown, after: afterStatus, storedStatus: stored && stored.status, reason });
})()`;


/* ================================================================== *
 * K-03 页面组：我的清单 / 收货地址 / 发布闲置
 * 数据一律走应用 API（template-api / address-api），不直接改存储。
 * ================================================================== */

const K03 = {
  templateName: 'E2E 每周囤货清单',
  addrA: { name: '张三', phone: '13800138000', address: '上海市浦东新区张江路 100 号', tag: '家' },
  addrB: { name: '李四', phone: '13900139000', address: '上海市徐汇区漕溪路 200 号', tag: '公司' },
};

/** 造 1 条清单（走 template-api），再导航 */
function TEMPLATE_SEED(hashTo = '#/templates') {
  return `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const mock = (await import('/src/js/api/mock-api.js')).default;
  const tpl = (await import('/src/js/api/template-api.js')).default;
  localStorage.removeItem('sxg:session');
  sessionStorage.removeItem('sxg:session');
  await mock.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: true });
  const products = JSON.parse(localStorage.getItem('sxg:products') || '[]');
  const product = products.find((p) => p.id === 'p-1004') || products[0];
  const spec = (product.specs && product.specs[0]) || {};
  const out = { created: false, id: '', rows: -1 };
  const existing = await tpl.listTemplates();
  out.rows = existing.ok ? existing.data.list.length : -1;
  if (existing.ok && !existing.data.list.length) {
    const created = await tpl.createTemplate({
      name: ${JSON.stringify(K03.templateName)},
      items: [{ productId: product.id, specId: spec.id || '', qty: 2, titleSnapshot: product.title, specSnapshot: spec.label || '', priceSnapshotCents: product.priceCents }],
    });
    out.created = !!created.ok;
    out.id = created.ok ? created.data.template.id : '';
    if (!created.ok) out.error = created.error && created.error.message;
  } else if (existing.ok && existing.data.list[0]) {
    out.id = existing.data.list[0].id;
  }
  location.hash = ${JSON.stringify(hashTo)};
  await sleep(1400);
  return JSON.stringify(out);
})()`;
}

/** 造 2 条地址（走 address-api）；第一条自动成为默认 */
function ADDRESS_SEED(hashTo = '#/addresses') {
  return `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const mock = (await import('/src/js/api/mock-api.js')).default;
  const addr = (await import('/src/js/api/address-api.js')).default;
  localStorage.removeItem('sxg:session');
  sessionStorage.removeItem('sxg:session');
  await mock.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: true });
  const out = { created: 0, rows: [] };
  const existing = await addr.listAddresses();
  if (!existing.ok || !existing.data.list.length) {
    const a = await addr.createAddress(${JSON.stringify(K03.addrA)});
    if (a.ok) out.created += 1;
    const b = await addr.createAddress(${JSON.stringify(K03.addrB)});
    if (b.ok) out.created += 1;
  }
  const list = await addr.listAddresses();
  out.rows = list.ok ? list.data.list.map((item) => ({ id: item.id, name: item.name, isDefault: item.isDefault })) : [];
  location.hash = ${JSON.stringify(hashTo)};
  await sleep(1400);
  return JSON.stringify(out);
})()`;
}

/** 我的清单：先验空态引导，再用 API 建一条 → 卡片（名称 + 商品数） */
const TEMPLATES_LIST_ASSERT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const host = () => document.querySelector('[data-role="template-list"]');
  const rowsOf = () => Array.from(document.querySelectorAll('[data-role="template-row"]'));
  await sleep(300);
  const emptyText = (host() || document.body).textContent.replace(/\\s+/g, ' ').trim();
  const emptyShown = rowsOf().length === 0 && emptyText.indexOf('还没有保存过清单') >= 0;

  const tpl = (await import('/src/js/api/template-api.js')).default;
  const products = JSON.parse(localStorage.getItem('sxg:products') || '[]');
  const product = products.find((p) => p.id === 'p-1004') || products[0];
  const spec = (product.specs && product.specs[0]) || {};
  const created = await tpl.createTemplate({
    name: ${JSON.stringify(K03.templateName)},
    items: [{ productId: product.id, specId: spec.id || '', qty: 2, titleSnapshot: product.title, specSnapshot: spec.label || '', priceSnapshotCents: product.priceCents }],
  });
  location.hash = '#/';
  await sleep(700);
  location.hash = '#/templates';
  await sleep(1500);

  const rows = rowsOf();
  const nameNode = rows[0] ? rows[0].querySelector('[data-role="template-name"]') : null;
  const name = nameNode ? nameNode.textContent.trim() : '';
  const rowText = rows[0] ? rows[0].textContent.replace(/\\s+/g, ' ').trim() : '';
  const ok = emptyShown && created.ok && rows.length >= 1 && name === ${JSON.stringify(K03.templateName)} && /1 种商品/.test(rowText);
  const reason = !emptyShown ? '空态引导没出现'
    : (!created.ok ? '建清单失败：' + (created.error && created.error.message)
      : (rows.length ? (name !== ${JSON.stringify(K03.templateName)} ? '名称不对：' + name
        : (/1 种商品/.test(rowText) ? '' : '商品数没显示')) : '建完清单后列表仍是空的'));
  return JSON.stringify({ ok, emptyShown, createdOk: !!created.ok, rows: rows.length, name, rowText: rowText.slice(0, 160), reason });
})()`;

/** 用于定期购：真点 → URL 变 #/plans/edit?template=<id>，且表单被预填 */
const TEMPLATE_USE_PLAN_ASSERT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const row = document.querySelector('[data-role="template-row"]');
  const button = row ? row.querySelector('[data-action="to-plan"]') : null;
  if (!button) return JSON.stringify({ ok: false, reason: '清单卡片上没有「用于定期购」按钮' });
  const templateId = button.getAttribute('data-id') || '';
  button.click();
  await sleep(2200);
  const hash = location.hash;
  const expected = '#/plans/edit?template=' + encodeURIComponent(templateId);
  const productSlot = document.querySelector('[data-role="product-slot"]');
  const productText = productSlot ? productSlot.textContent.replace(/\\s+/g, ' ').trim() : '';
  const qtyInput = document.querySelector('[data-role="qty-slot"] input');
  const qty = qtyInput ? String(qtyInput.value) : '';
  const reason = hash.indexOf('#/plans/edit') !== 0 ? '没有跳到定期购编辑页：' + hash
    : (hash !== expected ? 'URL 少了 template 参数：' + hash + '（应为 ' + expected + '）'
      : (!productText ? '商品没有被预填（product-slot 为空）'
        : (qty !== '2' ? '数量没有按清单预填（期望 2，实际 ' + qty + '）' : '')));
  return JSON.stringify({ ok: !reason, hash, expected, productText: productText.slice(0, 120), qty, reason });
})()`;

/** 收货地址：列表渲染 + 默认徽标唯一 */
const ADDRESSES_LIST_ASSERT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  await sleep(300);
  const rows = Array.from(document.querySelectorAll('[data-role="address-row"]'));
  const badges = Array.from(document.querySelectorAll('[data-role="address-default"]'));
  const names = rows.map((row) => ((row.querySelector('[data-role="address-name"]') || {}).textContent || '').trim());
  const badgeRows = rows.filter((row) => !!row.querySelector('[data-role="address-default"]'))
    .map((row) => ((row.querySelector('[data-role="address-name"]') || {}).textContent || '').trim());
  const ok = rows.length >= 2 && badges.length === 1 && badgeRows.length === 1 && badgeRows[0] === ${JSON.stringify(K03.addrA.name)};
  const reason = rows.length < 2 ? '地址不足 2 条：' + rows.length
    : (badges.length !== 1 ? '默认徽标数量不是 1：' + badges.length
      : (badgeRows[0] !== ${JSON.stringify(K03.addrA.name)} ? '默认地址不对：' + badgeRows[0] : ''));
  return JSON.stringify({ ok, rows: rows.length, names, badges: badges.length, badgeRows, reason });
})()`;

/** 设为默认：点第二条的「设为默认」→ 原默认消失、新默认出现（唯一性） */
const ADDRESSES_SET_DEFAULT_ASSERT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const findRow = (name) => Array.from(document.querySelectorAll('[data-role="address-row"]'))
    .find((row) => (((row.querySelector('[data-role="address-name"]') || {}).textContent) || '').trim() === name) || null;
  await sleep(300);
  const target = findRow(${JSON.stringify(K03.addrB.name)});
  const button = target ? target.querySelector('[data-action="set-default"]') : null;
  if (!button) return JSON.stringify({ ok: false, reason: '第二条地址上没有「设为默认」按钮' });
  const beforeDefault = Array.from(document.querySelectorAll('[data-role="address-default"]')).length;
  button.click();
  await sleep(1600);
  const badges = Array.from(document.querySelectorAll('[data-role="address-default"]'));
  const badgeRows = Array.from(document.querySelectorAll('[data-role="address-row"]'))
    .filter((row) => !!row.querySelector('[data-role="address-default"]'))
    .map((row) => (((row.querySelector('[data-role="address-name"]') || {}).textContent) || '').trim());
  const stored = JSON.parse(localStorage.getItem('sxg:addresses:u-13800138000') || '[]');
  const defaults = stored.filter((item) => item && item.isDefault);
  const ok = beforeDefault === 1 && badges.length === 1 && badgeRows[0] === ${JSON.stringify(K03.addrB.name)}
    && defaults.length === 1 && defaults[0].name === ${JSON.stringify(K03.addrB.name)};
  const reason = badges.length !== 1 ? '默认徽标数量不对：' + badges.length
    : (badgeRows[0] !== ${JSON.stringify(K03.addrB.name)} ? '新默认没生效，仍是：' + badgeRows[0]
      : (defaults.length !== 1 ? '存储里默认不唯一：' + defaults.length : ''));
  return JSON.stringify({ ok, beforeDefault, badges: badges.length, badgeRows, storedDefaults: defaults.map((item) => item.name), reason });
})()`;

/** 删除默认地址：确认后剩下的第一条自动成为默认 */
const ADDRESSES_DELETE_DEFAULT_ASSERT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const findRow = (name) => Array.from(document.querySelectorAll('[data-role="address-row"]'))
    .find((row) => (((row.querySelector('[data-role="address-name"]') || {}).textContent) || '').trim() === name) || null;
  await sleep(300);
  const target = findRow(${JSON.stringify(K03.addrA.name)});
  const button = target ? target.querySelector('[data-action="delete"]') : null;
  if (!button) return JSON.stringify({ ok: false, reason: '默认地址行上没有「删除」按钮' });
  const rowsBefore = document.querySelectorAll('[data-role="address-row"]').length;
  button.click();
  await sleep(700);
  const confirm = document.querySelector('[data-action="modal-confirm"]');
  const modalShown = !!confirm;
  if (confirm) confirm.click();
  await sleep(1700);
  const rows = Array.from(document.querySelectorAll('[data-role="address-row"]'));
  const names = rows.map((row) => (((row.querySelector('[data-role="address-name"]') || {}).textContent) || '').trim());
  const badgeRows = rows.filter((row) => !!row.querySelector('[data-role="address-default"]'))
    .map((row) => (((row.querySelector('[data-role="address-name"]') || {}).textContent) || '').trim());
  const stored = JSON.parse(localStorage.getItem('sxg:addresses:u-13800138000') || '[]');
  const defaults = stored.filter((item) => item && item.isDefault);
  const ok = modalShown && rowsBefore === 2 && rows.length === 1 && names[0] === ${JSON.stringify(K03.addrB.name)}
    && badgeRows.length === 1 && badgeRows[0] === ${JSON.stringify(K03.addrB.name)}
    && defaults.length === 1 && defaults[0].name === ${JSON.stringify(K03.addrB.name)};
  const reason = !modalShown ? '点删除后没有确认弹层'
    : (rows.length !== 1 ? '删除后剩余行数不对：' + rows.length
      : (badgeRows.length !== 1 ? '剩余地址没有自动成为默认（徽标数 ' + badgeRows.length + '）'
        : (badgeRows[0] !== ${JSON.stringify(K03.addrB.name)} ? '自动设默认的不是剩下的那条：' + badgeRows[0] : '')));
  return JSON.stringify({ ok, modalShown, rowsBefore, rows: rows.length, names, badgeRows, storedDefaults: defaults.map((item) => item.name), reason });
})()`;

/** 发布闲置：区块齐全（图片/标题/售价/10 档时长/在售 N/5）+ 空表单点发布必须报校验错 */
const PUBLISH_IDLE_ASSERT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  await sleep(500);
  const page = document.querySelector('[data-role="publish-idle-page"]');
  const form = document.querySelector('[data-role="idle-form"]');
  const imageArea = document.querySelector('[data-action="add-image"]');
  const title = document.querySelector('[data-field="title"]');
  const price = document.querySelector('[data-field="price"]');
  const chips = Array.from(document.querySelectorAll('[data-role="duration-chips"] [data-action="pick-duration"]'));
  const onSaleNode = document.querySelector('[data-role="on-sale-status"]');
  const onSaleText = onSaleNode ? onSaleNode.textContent.replace(/\\s+/g, ' ').trim() : '';
  const onSaleOk = onSaleText.indexOf('在售') >= 0 && /\\/\\s*5/.test(onSaleText);

  const submit = document.querySelector('[data-action="submit-idle"]');
  const productsBefore = (JSON.parse(localStorage.getItem('sxg:products') || '[]')).length;
  if (submit) submit.click();
  await sleep(900);
  const toasts = Array.from(document.querySelectorAll('[data-role="toast"]'));
  const errorToast = toasts.find((node) => /toast--(error|warn)/.test(node.className || ''));
  const toastText = errorToast ? errorToast.textContent.replace(/\\s+/g, ' ').trim() : '';
  const productsAfter = (JSON.parse(localStorage.getItem('sxg:products') || '[]')).length;
  const stayedOnPage = location.hash.indexOf('#/publish-idle') === 0;

  const checks = {
    page: !!page, form: !!form, imageArea: !!imageArea, title: !!title, price: !!price,
    chips: chips.length === 10, onSale: onSaleOk, submit: !!submit,
    // 断**具体文案**：空表单的第一个错误就是「至少上传 1 张商品图片」。
    // 只断「有错误」会被任何别的失败蒙混过去（本轮红→绿验证就踩到过）。
    validation: !!errorToast && toastText.indexOf('至少上传 1 张商品图片') >= 0,
    noPublish: productsAfter === productsBefore && stayedOnPage,
  };
  const bad = Object.keys(checks).filter((key) => !checks[key]);
  return JSON.stringify({
    ok: bad.length === 0, checks, chips: chips.length, onSaleText,
    toastText: toastText.slice(0, 120), productsBefore, productsAfter, hash: location.hash,
    reason: bad.length ? '未通过：' + bad.join(',') : '',
  });
})()`;

/**
 * 个人中心「客服与帮助」弹窗（网页端唯一客服/反馈入口；本仓库没有独立 #/feedback 页）。
 * 断的是**具体文案与交互**而不是「弹窗存在」：
 *   入口文案= MESSAGES.profile.toolSupport、标题同源、正文以前缀比对、
 *   hideCancel 时不得有取消按钮、确认按钮文案= MESSAGES.common.ok，
 *   且三种关闭路径（确认 / Esc / 遮罩）都要真的关掉，开关弹窗不得写 localStorage。
 */
const SUPPORT_MODAL_ASSERT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (node) => (node ? (node.textContent || '').replace(/\\s+/g, ' ').trim() : '');
  const q = (sel) => document.querySelector(sel);
  const { MESSAGES } = await import('/src/js/core/constants.js');
  const expectTitle = MESSAGES.profile.toolSupport;
  const expectOk = MESSAGES.common.ok;
  const expectBodyHead = MESSAGES.profile.supportBody.slice(0, 8);
  // P2 加固：key→value 快照（排序 JSON）。只比 key 名集合时，「改写已有键的值」抓不到。
  const storageSnapshot = () => JSON.stringify(
    Object.keys(localStorage).sort().map((key) => [key, localStorage.getItem(key)]),
  );
  await sleep(400);

  const snapshotBefore = storageSnapshot();
  const grid = q('[data-role="tool-grid"]');
  const supportBtn = q('[data-role="tool-grid"] button[data-tool="support"]');
  const labelText = norm(supportBtn);

  const openModal = async () => {
    const btn = q('[data-role="tool-grid"] button[data-tool="support"]');
    if (btn) btn.click();
    await sleep(250);
    const dialog = q('[data-role="modal"]');
    return {
      dialog,
      overlay: q('[data-role="modal-overlay"]'),
      title: norm(dialog && dialog.querySelector('.modal__title')),
      body: norm(dialog && dialog.querySelector('[data-role="modal-body"]')),
      cancel: !!(dialog && dialog.querySelector('[data-action="modal-cancel"]')),
      confirmText: norm(dialog && dialog.querySelector('[data-action="modal-confirm"]')),
    };
  };

  // ① 打开 → 结构 / 文案
  const first = await openModal();
  const opened = !!first.dialog && !!first.overlay;

  // ② 确认按钮关闭
  const confirmBtn = first.dialog && first.dialog.querySelector('[data-action="modal-confirm"]');
  if (confirmBtn) confirmBtn.click();
  await sleep(250);
  const closedByConfirm = !q('[data-role="modal"]');

  // ③ Esc 关闭
  const second = await openModal();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await sleep(250);
  const closedByEsc = !q('[data-role="modal"]');

  // ④ 点遮罩关闭
  const third = await openModal();
  const overlay = q('[data-role="modal-overlay"]');
  if (overlay) overlay.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await sleep(250);
  const closedByOverlay = !q('[data-role="modal"]');

  const checks = {
    entry: !!grid && !!supportBtn && labelText === expectTitle,
    opened,
    title: first.title === expectTitle,
    body: expectBodyHead.length > 0 && first.body.indexOf(expectBodyHead) >= 0,
    noCancel: !first.cancel,
    confirmLabel: first.confirmText === expectOk,
    closedByConfirm,
    closedByEsc,
    closedByOverlay,
    reopened: !!second.dialog && !!third.dialog,
    noStorageWrite: snapshotBefore === storageSnapshot(),
  };
  const bad = Object.keys(checks).filter((key) => !checks[key]);
  return JSON.stringify({
    ok: bad.length === 0, checks, labelText, title: first.title, confirmText: first.confirmText,
    bodyHead: first.body.slice(0, 40), reason: bad.length ? '未通过：' + bad.join(',') : '',
  });
})()`;

/**
 * 未登录守卫矩阵（coverage-audit G3）：PROTECTED_ROUTES 13 条里挑 11 条逐条真跑。
 * （factory / productsAdmin 已由角色守卫场景覆盖，不在本矩阵内。）
 * 断言的是**具体回跳地址**而不是「跳到了登录页」：
 *   #/<path> → #/login?redirect=<encodeURIComponent(path)>，且解码后 === 原 path。
 * 另断言：① /login、/register 不被注入 redirect；② 接收端对 /login /register /onboarding
 * 一律回退 #/（01 §5.5-10），安全路径 /cart 原样保留；③ 登录页真的渲染出表单。
 */
const GUARD_MATRIX_ASSERT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const paths = ['/cart','/orders','/profile','/settings/security','/plans','/plans/edit','/templates','/addresses','/publish-idle','/my-demands','/demand-new'];
  const rows = [];
  for (const p of paths) {
    location.hash = '#' + p;
    await sleep(500);
    const hash = location.hash;
    const m = /^#\\/login\\?redirect=([^&]+)/.exec(hash);
    const decoded = m ? decodeURIComponent(m[1]) : '';
    rows.push({ path: p, hash, decoded, ok: !!m && decoded === p });
  }
  const guest = {};
  for (const p of ['/login', '/register']) {
    location.hash = '#' + p;
    await sleep(500);
    guest[p] = location.hash;
  }
  location.hash = '#/onboarding';
  await sleep(500);
  const onboardingHash = location.hash;
  const mOnboarding = /^#\\/login\\?redirect=([^&]+)/.exec(onboardingHash);
  const onboardingDecoded = mOnboarding ? decodeURIComponent(mOnboarding[1]) : '';
  const loginPageRendered = !!document.querySelector('[data-role="login-form"]')
    && !!document.querySelector('[data-action="submit"]')
    && !!document.querySelector('[data-field="phone"]');

  const { sanitizeRedirect } = await import('/src/js/core/validators.js');
  const blocked = {
    login: sanitizeRedirect('/login', '#/'),
    register: sanitizeRedirect('/register', '#/'),
    onboarding: sanitizeRedirect('/onboarding', '#/'),
    safe: sanitizeRedirect('/cart', '#/'),
  };
  const onboardingReturnSafe = !mOnboarding || sanitizeRedirect(onboardingDecoded, '#/') === '#/';

  const checks = {};
  rows.forEach((row) => { checks['guard:' + row.path] = row.ok; });
  checks['login-page-no-redirect'] = !/[?&]redirect=/.test(guest['/login']);
  checks['register-page-no-redirect'] = !/[?&]redirect=/.test(guest['/register']);
  checks['login-page-rendered'] = loginPageRendered;
  checks['blacklist-sanitized'] = blocked.login === '#/' && blocked.register === '#/' && blocked.onboarding === '#/';
  // sanitizeRedirect 的返回带 '#' 前缀（validators.js:326）——这里断的是完整返回值。
  checks['safe-redirect-kept'] = blocked.safe === '#/cart';
  checks['onboarding-return-safe'] = onboardingReturnSafe;

  const bad = Object.keys(checks).filter((key) => !checks[key]);
  location.hash = '#/login';
  await sleep(400);
  return JSON.stringify({
    ok: bad.length === 0, checks, failed: bad, rows,
    guestHashLogin: guest['/login'], guestHashRegister: guest['/register'],
    onboardingHash, onboardingDecoded, blocked,
    reason: bad.length ? '未通过：' + bad.join(',') : '',
  });
})()`;

/**
 * G1 · 数据备份导出 / 导入 roundtrip（settings/security 的 data-backup-card）。
 * 走 API 级 roundtrip（exportBundle → previewImport → commitImport 重复导入，added=0 不触发 900ms reload），
 * 再断 UI 接线（卡片 / 导出导入按钮 / 隐藏 file input / 状态行）；
 * 畸形 JSON、版本过高、app 不匹配三轮 preview 都必须「拒绝且存储零变化」。
 */
const BACKUP_ROUNDTRIP_ASSERT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const port = (await import('/src/js/api/data-port-api.js')).default;
  const { PORT_SECTIONS, PORT_ERROR } = await import('/src/js/core/data-port.js');
  const snapshot = () => JSON.stringify({
    local: Object.keys(localStorage).sort().map((k) => [k, localStorage.getItem(k)]),
    session: Object.keys(sessionStorage).sort().map((k) => [k, sessionStorage.getItem(k)]),
  });
  const orderKey = 'sxg:orders:u-13800138000';
  await sleep(300);

  const exp = await port.exportBundle();
  const exported = !!(exp && exp.ok);
  const data = exported ? exp.data : null;
  const text = data ? data.text : '';
  const bundle = data ? data.bundle : null;
  const counts = data ? data.counts : {};
  const sections = bundle ? (bundle.sections || {}) : {};
  const total = PORT_SECTIONS.reduce((sum, key) => sum + Number(counts[key] || 0), 0);

  // 本地独有记录：导入是「只增不删」，它必须活下来
  const localOnly = { id: 'qa-g1-local-only', status: 'done', totalCents: 100, lines: [], createdAt: 1 };
  let localOnlyOk = false;
  try {
    const rows = JSON.parse(localStorage.getItem(orderKey) || '[]');
    rows.push(localOnly);
    localStorage.setItem(orderKey, JSON.stringify(rows));
  } catch (error) { /* 仅测试用，忽略 */ }

  const preview = exported ? await port.previewImport(text) : null;
  const commit = exported ? await port.commitImport(text) : null;
  try {
    const rows = JSON.parse(localStorage.getItem(orderKey) || '[]');
    localOnlyOk = rows.some((row) => row && row.id === 'qa-g1-local-only');
  } catch (error) { localOnlyOk = false; }

  const meta = await port.getPortMeta();
  const metaOk = !!(meta && meta.ok && Number(meta.data.lastExportAt) === Number(bundle && bundle.exportedAt));

  // —— 拒绝路径：畸形 / 版本过高 / app 不匹配，全部不得写库 ——
  const snapBefore = snapshot();
  const bad = exported ? await port.previewImport('{oops') : null;
  const raw = exported ? JSON.parse(text) : {};
  const tooHigh = exported ? await port.previewImport(JSON.stringify({ ...raw, version: 999 })) : null;
  const wrongApp = exported ? await port.previewImport(JSON.stringify({ ...raw, app: 'other-app' })) : null;
  const noStorageWrite = snapshot() === snapBefore;

  const ui = {
    card: !!document.querySelector('[data-role="data-backup"]'),
    exportBtn: !!document.querySelector('[data-action="data-export"]'),
    importBtn: !!document.querySelector('[data-action="data-import"]'),
    fileInput: !!document.querySelector('input[type="file"][data-role="data-import-file"]'),
    status: ((document.querySelector('[data-role="data-backup-status"]') || {}).textContent || '').replace(/\\s+/g, ' ').trim(),
  };

  const checks = {
    exportOk: exported,
    filename: exported && /^定期购备份-\\d{8}-\\d{4}\\.json$/.test(String(data.filename || '')),
    bundleShape: !!bundle
      && Object.keys(bundle).sort().join(',') === ['app', 'exportedAt', 'sections', 'userId', 'version'].join(',')
      && bundle.version === 1 && bundle.app === 'shuangxiugou'
      && bundle.userId === 'u-13800138000' && Number(bundle.exportedAt) > 0
      && Object.keys(sections).length === 7 && PORT_SECTIONS.every((key) => Array.isArray(sections[key])),
    countsMatch: PORT_SECTIONS.every((key) => Number(counts[key]) === (Array.isArray(sections[key]) ? sections[key].length : -1)),
    whitelistFiltered: (sections.products || []).every((p) => p && p.sellerType === 'consumer' && p.sellerId === 'u-13800138000')
      && (sections.demands || []).every((d) => d && d.requesterId === 'u-13800138000'),
    metaExport: metaOk,
    previewDup: !!(preview && preview.ok && Number(preview.data.stats.added) === 0 && Number(preview.data.stats.skipped) === total),
    commitDup: !!(commit && commit.ok && Number(commit.data.stats.added) === 0 && Number(commit.data.writtenSections) === 0),
    keepsLocalOnly: localOnlyOk,
    malformed: !!(bad && bad.ok === false && bad.error.code === PORT_ERROR.parse),
    versionTooHigh: !!(tooHigh && tooHigh.ok === false && tooHigh.error.code === PORT_ERROR.versionHigh),
    appMismatch: !!(wrongApp && wrongApp.ok === false && wrongApp.error.code === PORT_ERROR.appMismatch),
    noStorageWriteAfterRejects: noStorageWrite,
    uiWiring: ui.card && ui.exportBtn && ui.importBtn && ui.fileInput && /从未导出|上次导出/.test(ui.status),
  };
  const badKeys = Object.keys(checks).filter((key) => !checks[key]);
  return JSON.stringify({
    ok: badKeys.length === 0, checks, failed: badKeys,
    filename: exported ? data.filename : '', counts, total,
    previewStats: preview && preview.ok ? preview.data.stats : null,
    commitStats: commit && commit.ok ? { stats: commit.data.stats, writtenSections: commit.data.writtenSections } : null,
    rejectCodes: [bad && bad.error && bad.error.code, tooHigh && tooHigh.error && tooHigh.error.code, wrongApp && wrongApp.error && wrongApp.error.code],
    ui, reason: badKeys.length ? '未通过：' + badKeys.join(',') : '',
  });
})()`;

/**
 * G2 · 个人中心「清空演示数据」（入口在「关于」弹窗的**取消按钮**上）。
 * 取消路径：存储逐字节不变、hash 仍 #/profile、弹窗关闭；
 * 确认路径：所有 sxg: 键清空（非 sxg: 键保留）、session 为 null、hash 变 #/login、
 * 且不立即重播种（sxg:products / sxg:meta 仍缺席）。取证放 preScript（场景结束落在登录页）。
 */
const CLEAR_DEMO_SETUP = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const q = (sel) => document.querySelector(sel);
  const norm = (n) => (n ? (n.textContent || '').replace(/\\s+/g, ' ').trim() : '');
  const snapshot = () => JSON.stringify({
    local: Object.keys(localStorage).sort().map((k) => [k, localStorage.getItem(k)]),
    session: Object.keys(sessionStorage).sort().map((k) => [k, sessionStorage.getItem(k)]),
  });
  const waitFor = async (fn, timeout) => {
    const t0 = Date.now();
    while (Date.now() - t0 < (timeout || 1500)) { const v = fn(); if (v) return v; await sleep(50); }
    return null;
  };
  const sxgCount = (store) => Object.keys(store).filter((k) => k.indexOf('sxg:') === 0).length;
  const out = {};
  localStorage.setItem('qa:g2-keep', 'keep-value');
  out.before = { hasSession: !!localStorage.getItem('sxg:session'), hash: location.hash };

  // 1) 关于弹窗
  const aboutBtn = q('[data-action="tool"][data-tool="about"]');
  out.aboutBtn = !!aboutBtn;
  if (aboutBtn) aboutBtn.click();
  const about = await waitFor(() => {
    const d = q('[data-role="modal"]');
    return d && norm(d.querySelector('.modal__title')) === '关于定期购' ? d : null;
  });
  out.aboutOpened = !!about;
  const cancelBtn = about ? about.querySelector('[data-action="modal-cancel"]') : null;
  const okBtn = about ? about.querySelector('[data-action="modal-confirm"]') : null;
  out.aboutCancelText = norm(cancelBtn);
  out.aboutConfirmText = norm(okBtn);
  const versionNode = about ? about.querySelector('[data-role="build-version"]') : null;
  // 2026-12-13 修复后：缓存命中时打开即真值；若 fetch 晚于打开，document 全量回填会更新该节点
  await waitFor(() => versionNode && versionNode.textContent.indexOf('正在读取') < 0, 2000);
  out.buildVersion = norm(versionNode);

  // 2) 取消按钮 → danger 二次确认（先走取消路径）
  const snapBefore = snapshot();
  const hashBefore = location.hash;
  if (cancelBtn) cancelBtn.click();
  const danger = await waitFor(() => {
    const d = q('[data-role="modal"]');
    return d && d.querySelector('.btn--danger') ? d : null;
  });
  out.dangerOpened = !!danger;
  out.dangerTitle = danger ? norm(danger.querySelector('.modal__title')) : '';
  out.dangerBody = danger ? norm(danger.querySelector('[data-role="modal-body"]')) : '';
  const dangerConfirm = danger ? danger.querySelector('[data-action="modal-confirm"]') : null;
  out.dangerConfirmClass = dangerConfirm ? String(dangerConfirm.className) : '';
  const dangerCancel = danger ? danger.querySelector('[data-action="modal-cancel"]') : null;
  if (dangerCancel) dangerCancel.click();
  await sleep(350);
  out.cancelPath = {
    snapshotSame: snapshot() === snapBefore,
    hashStill: location.hash === hashBefore && location.hash === '#/profile',
    modalGone: !q('[data-role="modal"]'),
  };

  // 3) 重开 → 确认清空
  const about2 = q('[data-action="tool"][data-tool="about"]');
  if (about2) about2.click();
  const aboutAgain = await waitFor(() => {
    const d = q('[data-role="modal"]');
    return d && norm(d.querySelector('.modal__title')) === '关于定期购' ? d : null;
  });
  const cancel2 = aboutAgain ? aboutAgain.querySelector('[data-action="modal-cancel"]') : null;
  if (cancel2) cancel2.click();
  const danger2 = await waitFor(() => {
    const d = q('[data-role="modal"]');
    return d && d.querySelector('.btn--danger') ? d : null;
  });
  const confirm2 = danger2 ? danger2.querySelector('[data-action="modal-confirm"]') : null;
  if (confirm2) confirm2.click();
  await waitFor(() => location.hash === '#/login', 2000);
  await sleep(500);
  out.confirmPath = {
    hash: location.hash,
    localSxgKeys: sxgCount(localStorage),
    sessionSxgKeys: sxgCount(sessionStorage),
    sessionValue: localStorage.getItem('sxg:session'),
    productsAfterClear: localStorage.getItem('sxg:products'),
    metaAfterClear: localStorage.getItem('sxg:meta'),
    keepProbe: localStorage.getItem('qa:g2-keep'),
    loginForm: !!q('[data-role="login-form"]'),
    modalGone: !q('[data-role="modal"]'),
  };
  window.__G2 = out;
  return JSON.stringify({ ok: true, aboutOpened: out.aboutOpened, dangerOpened: out.dangerOpened, cancelPath: out.cancelPath, confirmPath: out.confirmPath });
})()`;

const CLEAR_DEMO_ASSERT = `(function () {
  const g = window.__G2 || {};
  const cp = g.confirmPath || {};
  const checks = {
    aboutOpened: !!g.aboutBtn && !!g.aboutOpened,
    aboutCopy: g.aboutCancelText === '清空演示数据' && g.aboutConfirmText === '知道了',
    // 构建版本：真实文案（产品名 + 版本 + 数据模型），不得停在占位符
    buildVersion: !!g.buildVersion && g.buildVersion.indexOf('正在读取构建信息…') < 0
      && g.buildVersion.indexOf('定期购') >= 0 && g.buildVersion.indexOf('1.1.0') >= 0
      && /· 数据模型 v\\d+/.test(g.buildVersion),
    dangerDialog: !!g.dangerOpened && g.dangerTitle === '清空演示数据'
      && String(g.dangerBody || '').indexOf('不可恢复') >= 0
      && /btn--danger/.test(String(g.dangerConfirmClass || '')),
    cancelPath: !!(g.cancelPath && g.cancelPath.snapshotSame && g.cancelPath.hashStill && g.cancelPath.modalGone),
    localSxgCleared: cp.localSxgKeys === 0,
    sessionSxgCleared: cp.sessionSxgKeys === 0,
    sessionNull: cp.sessionValue === null,
    redirectedToLogin: cp.hash === '#/login' && cp.loginForm === true && cp.modalGone === true,
    noImmediateReseed: cp.productsAfterClear === null && cp.metaAfterClear === null,
    nonSxgKept: cp.keepProbe === 'keep-value',
  };
  const bad = Object.keys(checks).filter((key) => !checks[key]);
  return JSON.stringify({
    ok: bad.length === 0, checks, failed: bad, aboutCancelText: g.aboutCancelText,
    buildVersion: g.buildVersion, dangerTitle: g.dangerTitle, cancelPath: g.cancelPath,
    confirmPath: cp, reason: bad.length ? '未通过：' + bad.join(',') : '',
  });
})()`;

const SCENARIOS = [
  { name: 'home-mobile',     hash: '#/',                      width: 390,  height: 1600, mobile: true,  expectText: ['搜索'] },
  { name: 'home-desktop',    hash: '#/',                      width: 1280, height: 1400, mobile: false, expectText: ['搜索'], centeredSearch: true },
  { name: 'search-desktop',  hash: '#/search?q=%E8%80%B3%E6%9C%BA', width: 1280, height: 1200, mobile: false, expectText: ['搜索'] },
  { name: 'login-mobile',    hash: '#/login',                 width: 390,  height: 1400, mobile: true,  expectText: ['登录'] },
  { name: 'register-mobile', hash: '#/register',              width: 390,  height: 1400, mobile: true,  expectText: ['注册'] },
  { name: 'onboarding-mobile', hash: '#/onboarding',          width: 390,  height: 1600, mobile: true,  expectText: [] },
  // 注意：这两个场景原先未登录，被守卫重定向到 #/login，导致 cart-mobile.png 与 profile-mobile.png
  // 拍到的是同一张登录页（子代理 E 用 sha256 比对发现）。{ 未登录守卫 } 本身已由 attack.mjs / probe 覆盖，
  // 这里改为真实登录态，才能拿到移动端购物车与个人中心的真实渲染证据。
  { name: 'cart-mobile',     hash: '#/cart',                  width: 390,  height: 1400, mobile: true,  expectText: [], login: { phone: '13800138000', password: 'Sxg12345' } },
  { name: 'profile-mobile',  hash: '#/profile',               width: 390,  height: 1400, mobile: true,  expectText: [], login: { phone: '13800138000', password: 'Sxg12345' } },
  { name: 'security-desktop', hash: '#/settings/security',    width: 1280, height: 1400, mobile: false, expectText: [] },
  { name: 'narrow-360',      hash: '#/',                      width: 360,  height: 1400, mobile: true,  expectText: ['搜索'] },
  // —— 已登录场景（用应用自身的 loginByPassword 建立会话，非伪造） ——
  { name: 'onboarding-forced', hash: '#/',                     width: 390,  height: 1600, mobile: true,  expectText: ['昵称'], login: { phone: '13900139000', password: 'Sxg12345' } },
  { name: 'profile-auth',    hash: '#/profile',               width: 390,  height: 1600, mobile: true,  expectText: [], login: { phone: '13800138000', password: 'Sxg12345' } },
  { name: 'cart-auth',       hash: '#/cart',                  width: 390,  height: 1400, mobile: true,  expectText: [], login: { phone: '13800138000', password: 'Sxg12345' } },
  { name: 'orders-auth',     hash: '#/orders',                width: 390,  height: 1400, mobile: true,  expectText: [], login: { phone: '13800138000', password: 'Sxg12345' } },
  { name: 'security-auth',   hash: '#/settings/security',     width: 1280, height: 1600, mobile: false, expectText: [], login: { phone: '13800138000', password: 'Sxg12345' } },
  // —— 展示页（分类 / 商品详情 / 购物车）桌面与移动双端 ——
  { name: 'category-desktop', hash: '#/category',              width: 1280, height: 1800, mobile: false, expectText: [] },
  { name: 'category-mobile',  hash: '#/category',              width: 390,  height: 1800, mobile: true,  expectText: [] },
  { name: 'product-desktop',  hash: '#/product/p-1013',        width: 1280, height: 2000, mobile: false, expectText: [] },
  { name: 'product-mobile',   hash: '#/product/p-1013',        width: 390,  height: 2000, mobile: true,  expectText: [] },
  { name: 'cart-desktop',     hash: '#/cart',                  width: 1280, height: 1400, mobile: false, expectText: [], login: { phone: '13800138000', password: 'Sxg12345' } },
  { name: 'orders-desktop',   hash: '#/orders',                width: 1280, height: 1400, mobile: false, expectText: [], login: { phone: '13800138000', password: 'Sxg12345' } },
  { name: 'profile-desktop',  hash: '#/profile',               width: 1280, height: 1400, mobile: false, expectText: [], login: { phone: '13800138000', password: 'Sxg12345' } },
  // 诊断场景：提交错误验证码，观察内联错误节点（复现质检 4.4/4.5/4.7）
  { name: 'login-wrongcode', hash: '#/login?phone=13900139000', width: 390, height: 1400, mobile: true, expectText: [], preScript: "(async () => { const m = await import('/src/js/api/mock-api.js'); const q = (s, r) => (r || document).querySelector(s); const panel = q('[data-panel=\"code\"]'); const send = await m.sendSmsCode({ phone: '13900139000', scene: 'login' }); const input = q('[data-field=\"smsCode\"] [data-control]', panel); input.value = '000000'; input.dispatchEvent(new Event('input', { bubbles: true })); const direct = await m.loginByCode({ phone: '13900139000', code: '000000', remember: true }); q('[data-role=\"login-form\"] [data-action=\"submit\"]').click(); await new Promise((r) => setTimeout(r, 1500)); return JSON.stringify({ apiOk: direct.ok, apiErrCode: (direct.error && direct.error.code) || null, apiErrMsg: (direct.error && direct.error.message) || null, errs: Array.from(document.querySelectorAll('[data-error-for]')).map((n) => n.getAttribute('data-error-for') + '=' + JSON.stringify(n.textContent)), hasError: Array.from(document.querySelectorAll('.has-error')).map((n) => n.getAttribute('data-field')), controls: Array.from(document.querySelectorAll('[data-panel=\"code\"] [data-control]')).map((n) => n.getAttribute('data-control')), sendOk: !!(send && send.ok), hash: location.hash }); })()" },
  // —— CR-03 定期购：先在建好的数据上跳到目标页（preScript 最后切 hash，确保页面拿到已落库的数据） ——
  { name: 'plans-empty-desktop', hash: '#/', width: 1280, height: 1400, mobile: false, expectText: ['定期购'], login: LOGIN, preScript: planSetup({ hashTo: '#/plans' }), assertScript: PLAN_ASSERT('empty') },
  { name: 'plans-seeded-desktop', hash: '#/', width: 1280, height: 1700, mobile: false, expectText: ['定期购'], login: LOGIN, preScript: planSetup({ hashTo: '#/plans', advanceDays: 6 }), assertScript: PLAN_ASSERT('seeded') },
  { name: 'plans-seeded-mobile', hash: '#/', width: 390, height: 1900, mobile: true, expectText: ['定期购'], login: LOGIN, preScript: planSetup({ hashTo: '#/plans', advanceDays: 6 }), assertScript: PLAN_ASSERT('seeded') },
  { name: 'plan-edit-desktop', hash: '#/', width: 1280, height: 1900, mobile: false, expectText: ['条件'], login: LOGIN, preScript: planSetup({ hashTo: '#/plans/edit', seedPlans: false }), assertScript: PLAN_EDIT_ASSERT },
  { name: 'plan-edit-mobile', hash: '#/', width: 390, height: 2100, mobile: true, expectText: ['条件'], login: LOGIN, preScript: planSetup({ hashTo: '#/plans/edit', seedPlans: false }), assertScript: PLAN_EDIT_ASSERT },
  { name: 'plan-edit-prefilled', hash: '#/', width: 1280, height: 2000, mobile: false, expectText: ['条件'], login: LOGIN, preScript: planSetup({ hashTo: '#/plans/edit?productId=p-1004', seedPlans: false }), assertScript: PLAN_EDIT_ASSERT },
  { name: 'product-plan-entry', hash: '#/', width: 1280, height: 2000, mobile: false, expectText: ['加入定期采购'], login: LOGIN, preScript: planSetup({ hashTo: '#/product/p-1004', seedPlans: false }), assertScript: "(function(){ var b=document.querySelector('[data-action=\"plan-this\"]'); var nav=document.querySelector('[data-nav=\"plans\"]'); return JSON.stringify({ ok: !!b && !b.disabled && !!nav, button: b?b.textContent:'', nav: nav?nav.textContent:'' }); })()" },
  { name: 'profile-plan-card', hash: '#/', width: 1280, height: 1600, mobile: false, expectText: ['我的定期采购'], login: LOGIN, preScript: planSetup({ hashTo: '#/profile', advanceDays: 6 }), assertScript: "(function(){ var card=document.querySelector('.profile-plans'); var a=document.querySelector('[data-role=\"plan-active\"]'); var p=document.querySelector('[data-role=\"plan-pending\"]'); var m=document.querySelector('[data-role=\"plan-month\"]'); return JSON.stringify({ ok: !!card && !!a && a.textContent!=='—' && !!p && !!m, active: a?a.textContent:'', pending: p?p.textContent:'', month: m?m.textContent:'' }); })()" },
  // 真交互：点「确认下单」必须真的生成订单；点「推进一天」必须真的推进计划时钟
  { name: 'plans-interaction', hash: '#/', width: 1280, height: 1600, mobile: false, expectText: ['定期购'], login: LOGIN, preScript: planSetup({ hashTo: '#/plans', advanceDays: 6 }), assertScript: PLAN_INTERACTION_ASSERT },
  // —— CR-04 生产端（仅生产经理可见） ——
  { name: 'factory-empty-desktop', hash: '#/', width: 1280, height: 1500, mobile: false, expectText: ['生产端'], login: FACTORY_LOGIN, preScript: FACTORY_SETUP({ hashTo: '#/factory', seed: false }), assertScript: FACTORY_ASSERT('empty') },
  { name: 'factory-seeded-desktop', hash: '#/', width: 1280, height: 2000, mobile: false, expectText: ['生产端'], login: FACTORY_LOGIN, preScript: FACTORY_SETUP({ hashTo: '#/factory', seed: true }), assertScript: FACTORY_ASSERT('seeded') },
  { name: 'factory-seeded-mobile', hash: '#/', width: 390, height: 2200, mobile: true, expectText: ['生产端'], login: FACTORY_LOGIN, preScript: FACTORY_SETUP({ hashTo: '#/factory', seed: true }), assertScript: FACTORY_ASSERT('seeded') },
  // 买家访问生产端必须被守卫踢回首页
  { name: 'factory-guard-buyer', hash: '#/factory', width: 1280, height: 1000, mobile: false, expectText: [], login: LOGIN, assertScript: "(function(){ return JSON.stringify({ ok: location.hash !== '#/factory', hash: location.hash, text: (document.body.innerText||'').replace(/\\s+/g,' ').slice(0,80) }); })()" },
  // —— 回归：个人中心「退出登录」必须真的登出（用户报过：按钮能点但没反应）——
  { name: 'logout-buyer', hash: '#/profile', width: 1280, height: 1000, mobile: false, expectText: [], login: LOGIN, assertScript: LOGOUT_ASSERT },
  { name: 'logout-factory', hash: '#/profile', width: 1280, height: 1000, mobile: false, expectText: [], login: FACTORY_LOGIN, assertScript: LOGOUT_ASSERT },
  // —— 回归：购物车删除同样走 modal.confirm（与被修的同一个坑）——
  { name: 'cart-remove-line', hash: '#/', width: 1280, height: 1200, mobile: false, expectText: [], login: LOGIN, preScript: CART_SETUP, assertScript: CART_DELETE_ASSERT },
  // —— CR-05 B 端商品管理（永久场景；此前只有实现方的临时副本，仓内套件零覆盖）——
  { name: 'products-admin-desktop', hash: '#/', width: 1280, height: 2200, mobile: false, expectText: ['商品管理'], login: FACTORY_LOGIN, preScript: ADMIN_SETUP(), assertScript: ADMIN_ASSERT('seeded') },
  { name: 'products-admin-mobile', hash: '#/', width: 390, height: 2400, mobile: true, expectText: ['商品管理'], login: FACTORY_LOGIN, preScript: ADMIN_SETUP(), assertScript: ADMIN_ASSERT('seeded') },
  // 买家访问商品管理必须被 requiresRole 守卫拦回首页
  { name: 'products-admin-guard-buyer', hash: '#/products-admin', width: 1280, height: 1000, mobile: false, expectText: [], login: LOGIN, assertScript: "(function(){ return JSON.stringify({ ok: location.hash !== '#/products-admin', hash: location.hash, text: (document.body.innerText||'').replace(/\\s+/g,' ').slice(0,80) }); })()" },
  // 主流程真点：录货号 → 录证明 → 上架 → 徽标变「在售」
  { name: 'products-admin-publish-flow', hash: '#/', width: 1280, height: 2400, mobile: false, expectText: ['商品管理'], login: FACTORY_LOGIN, preScript: ADMIN_SETUP(), assertScript: ADMIN_PUBLISH_FLOW },
  // —— CR-05 买家侧（第二步）：分组参数/证明摘要、售罄转预定、参数 facets ——
  { name: 'product-params-grouped', hash: '#/product/p-1004', width: 1280, height: 2200, mobile: false, expectText: ['规格参数'], login: LOGIN, assertScript: PRODUCT_PARAMS_ASSERT },
  { name: 'product-soldout-preorder', hash: '#/', width: 1280, height: 2200, mobile: false, expectText: [], login: LOGIN, preScript: PREORDER_SETUP, assertScript: SOLD_OUT_PREORDER_ASSERT },
  { name: 'category-facet', hash: '#/category', width: 1280, height: 1800, mobile: false, expectText: ['分类'], login: LOGIN, assertScript: CATEGORY_FACET_ASSERT },
  // —— D1 需求悬赏单（4 条永久场景；「未登录也能看广场」是本轮硬要求）——
  { name: 'demands-plaza', hash: '#/', width: 1280, height: 1600, mobile: false, expectText: ['需求广场'], login: LOGIN, expectSession: false, preScript: DEMAND_SEED({ as: 'guest', hashTo: '#/demands' }), assertScript: DEMANDS_PLAZA_ASSERT },
  { name: 'demand-publish', hash: '#/demand-new', width: 1280, height: 1800, mobile: false, expectText: ['发布需求'], login: LOGIN, assertScript: DEMAND_PUBLISH_ASSERT },
  { name: 'demand-claim', hash: '#/', width: 1280, height: 1600, mobile: false, expectText: ['需求广场'], login: FACTORY_LOGIN, preScript: DEMAND_SEED({ as: 'factory', hashTo: '#/demands' }), assertScript: DEMAND_CLAIM_ASSERT },
  { name: 'demand-cancel', hash: '#/', width: 1280, height: 1600, mobile: false, expectText: ['我的需求'], login: LOGIN, preScript: DEMAND_SEED({ as: 'buyer', hashTo: '#/my-demands' }), assertScript: DEMAND_CANCEL_ASSERT },
  // —— K-03 页面组：我的清单 / 收货地址 / 发布闲置 ——
  { name: 'templates-list', hash: '#/templates', width: 1280, height: 1600, mobile: false, expectText: ['我的清单'], login: LOGIN, assertScript: TEMPLATES_LIST_ASSERT },
  { name: 'template-use-plan', hash: '#/', width: 1280, height: 1800, mobile: false, expectText: ['清单'], login: LOGIN, preScript: TEMPLATE_SEED(), assertScript: TEMPLATE_USE_PLAN_ASSERT },
  { name: 'addresses-list', hash: '#/', width: 1280, height: 1600, mobile: false, expectText: ['收货地址'], login: LOGIN, preScript: ADDRESS_SEED(), assertScript: ADDRESSES_LIST_ASSERT },
  { name: 'addresses-set-default', hash: '#/', width: 1280, height: 1600, mobile: false, expectText: ['收货地址'], login: LOGIN, preScript: ADDRESS_SEED(), assertScript: ADDRESSES_SET_DEFAULT_ASSERT },
  { name: 'addresses-delete-default', hash: '#/', width: 1280, height: 1600, mobile: false, expectText: ['收货地址'], login: LOGIN, preScript: ADDRESS_SEED(), assertScript: ADDRESSES_DELETE_DEFAULT_ASSERT },
  { name: 'publish-idle-render', hash: '#/publish-idle', width: 1280, height: 1800, mobile: false, expectText: ['发布闲置'], login: LOGIN, assertScript: PUBLISH_IDLE_ASSERT },
  // 网页端没有 #/feedback 页面（详见 .dsh/artifacts/dingqigou-20261213/e2e-report.md）；
  // 「客服与帮助」是现有唯一客服/反馈入口，先覆盖它的入口/文案/三种关闭路径。
  { name: 'profile-support-modal', hash: '#/profile', width: 1280, height: 1400, mobile: false, expectText: ['个人中心'], login: LOGIN, assertScript: SUPPORT_MODAL_ASSERT },
  // 未登录守卫矩阵：preScript 先清会话，再在场景内循环 14 个 hash（11 受保护 + 2 入口页 + onboarding）
  { name: 'guard-matrix-logged-out', hash: '#/', width: 1280, height: 1400, mobile: false, expectText: ['登录'], expectSession: false,
    preScript: `(async () => {
      localStorage.removeItem('sxg:session');
      sessionStorage.removeItem('sxg:session');
      location.hash = '#/login';
      await new Promise((r) => setTimeout(r, 500));
      return JSON.stringify({ cleared: !localStorage.getItem('sxg:session'), hash: location.hash });
    })()`,
    assertScript: GUARD_MATRIX_ASSERT },
  // —— G1/G2 高风险覆盖：数据备份导出/导入 roundtrip；清空演示数据（取消/确认两条路径）——
  { name: 'settings-data-backup-roundtrip', hash: '#/settings/security', width: 1280, height: 1600, mobile: false,
    expectText: ['账号安全'], login: LOGIN, assertScript: BACKUP_ROUNDTRIP_ASSERT },
  // G2 的预期结果就是落到 #/login；expectLoginRedirect 只跳过该场景的会话/守卫两项硬检查
  { name: 'profile-clear-demo-data', hash: '#/profile', width: 1280, height: 1400, mobile: false,
    expectText: [], login: LOGIN, expectSession: false, expectLoginRedirect: true,
    preScript: CLEAR_DEMO_SETUP, assertScript: CLEAR_DEMO_ASSERT },
];

/* 只跑指定场景（调试 / 定点回归）：--only=demands-plaza,demand-claim
 * 未匹配直接退出 2，避免"什么都没跑却报全绿"。 */
const ONLY = String(argOf('only', '')).split(',').map((name) => name.trim()).filter(Boolean);
if (ONLY.length) {
  const missing = ONLY.filter((name) => !SCENARIOS.some((scenario) => scenario.name === name));
  if (missing.length) {
    console.error('✗ --only 指定的场景不存在：' + missing.join(','));
    process.exit(2);
  }
  const picked = SCENARIOS.filter((scenario) => ONLY.indexOf(scenario.name) >= 0);
  SCENARIOS.length = 0;
  SCENARIOS.push(...picked);
  console.log('（--only 生效：' + SCENARIOS.length + ' 个场景）');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 服务探活：直接发一次 HTTP GET。
 *
 * 修复记录（2026-10-11）：原先用「能不能 bind 目标端口」来推断服务在不在，这在服务器绑
 * `0.0.0.0` 时会**误判成"无服务"**（Windows 下二次 bind 127.0.0.1 仍可能成功），
 * 于是本地明明起着服务却拒绝跑场景。HTTP 探针才是真正要验证的事实。
 */
function serviceAlive(port) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/', method: 'GET', timeout: 3000 }, (res) => {
      res.resume();
      resolve(true);
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
    req.end();
  });
}

function httpJson(url, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try { resolve(JSON.parse(data || '{}')); } catch (e) { reject(new Error('bad json from ' + url + ': ' + data.slice(0, 200))); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function waitSeeded(cdp, sid, tries = 40) {
  const expr = "(() => { try { const u = JSON.parse(localStorage.getItem('sxg:users') || '[]'); return Array.isArray(u) && u.length > 0; } catch { return false; } })()";
  for (let i = 0; i < tries; i++) {
    try {
      const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true }, sid);
      if (r?.result?.value === true) return true;
    } catch {}
    await sleep(250);
  }
  return false;
}

async function waitComplete(cdp, sid, tries = 50) {
  for (let i = 0; i < tries; i++) {
    await sleep(200);
    try {
      const r = await cdp.send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true }, sid);
      if (r?.result?.value === 'complete') return true;
    } catch {}
  }
  return false;
}

/**
 * 等 SPA 真正启动完成：boot 占位符消失、#view 有页面内容、且**骨架屏已被数据替换**。
 * 为什么需要它：document.readyState=complete 只代表文档加载完，应用是**异步播种 + 异步取数**的；
 * 固定 settle 700ms 在个别场景不够，会拍到 boot 屏或骨架屏
 * —— 实测 orders-auth 拍到 boot 屏、factory-seeded-desktop 拍到骨架屏（stats 全是「—」），都是假红。
 */
async function waitBooted(cdp, sid, tries = 80) {
  const expr = "(() => { const boot = document.querySelector('#boot-placeholder, .boot');"
    + " const view = document.getElementById('view');"
    + " const skeletons = document.querySelectorAll('.skeleton').length;"
    + " return !boot && !!view && view.children.length > 0"
    + " && view.getAttribute('aria-busy') !== 'true' && skeletons === 0; })()";
  for (let i = 0; i < tries; i++) {
    try {
      const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true }, sid);
      if (r?.result?.value === true) return true;
    } catch {}
    await sleep(150);
  }
  return false;
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.consoleErrors = [];
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
        return;
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params?.exceptionDetails;
        this.consoleErrors.push('EXCEPTION: ' + (d?.exception?.description || d?.text || 'unknown'));
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        this.consoleErrors.push('CONSOLE: ' + (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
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

const PROBE = `(() => {
  const de = document.documentElement;
  const body = document.body || { innerText: '' };
  const text = (body.innerText || '').replace(/\\s+/g, ' ').trim();
  const app = document.getElementById('app');
  const dirty = ['undefined', 'NaN', '[object Object]', 'TODO', 'FIXME', '待补', '敬请期待', 'lorem']
    .filter((s) => text.includes(s));
  const visible = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.display !== 'none' && st.visibility !== 'hidden';
  };
  const bottomNav = Array.from(document.querySelectorAll('nav, footer, div'))
    .some((el) => {
      const st = getComputedStyle(el);
      if (st.position !== 'fixed' && st.position !== 'sticky') return false;
      const r = el.getBoundingClientRect();
      return r.height > 30 && r.height < 120 && r.bottom > window.innerHeight - 12 && r.width > window.innerWidth * 0.8;
    });
  return {
    url: location.href,
    title: document.title,
    hash: location.hash,
    readyState: document.readyState,
    hasSession: (() => { try { return !!localStorage.getItem('sxg:session'); } catch { return false; } })(),
    sessionUser: (() => {
      try {
        const raw = JSON.parse(localStorage.getItem('sxg:session') || 'null');
        const u = raw && (raw.user || raw);
        return u ? String(u.phone || u.userId || u.id || '') : '';
      } catch { return 'PARSE_ERR'; }
    })(),
    userCount: (() => { try { const a = JSON.parse(localStorage.getItem('sxg:users') || '[]'); return Array.isArray(a) ? a.length : -1; } catch { return -1; } })(),
    appHtmlLen: app ? app.innerHTML.length : -1,
    textLen: text.length,
    textHead: text.slice(0, 300),
    innerWidth: window.innerWidth,
    scrollWidth: de.scrollWidth,
    overflowPx: de.scrollWidth - window.innerWidth,
    docHeight: de.scrollHeight,
    dirty,
    bottomNav,
    h1: (document.querySelector('h1')?.textContent || '').trim().slice(0, 80),
    inputCount: document.querySelectorAll('input').length,
    buttonCount: document.querySelectorAll('button').length,
    links: document.querySelectorAll('a').length,
    hasTopHeader: visible('header'),
    errorText: /加载失败|出错了|Error:/i.test(text),
  };
})()`;

const OUTLINE = `(() => {
  const out = [];
  const push = (el, depth) => {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || r.width < 6 || r.height < 6) return;
    const txt = (el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 70);
    const cls = (typeof el.className === 'string' ? el.className : '').split(/\\s+/).filter(Boolean).slice(0, 2).join('.');
    out.push({
      d: depth,
      tag: el.tagName.toLowerCase(),
      cls,
      role: el.getAttribute('role') || '',
      ph: el.getAttribute('placeholder') || '',
      x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
      t: txt,
    });
  };
  const walk = (el, depth) => {
    if (depth > 5 || out.length > 400) return;
    for (const child of el.children) {
      const before = out.length;
      push(child, depth);
      if (out.length > before) walk(child, depth + 1);
    }
  };
  walk(document.body, 0);
  let search = null;
  let bestArea = 0;
  for (const el of document.querySelectorAll('input, textarea')) {
    const st = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (st.display === 'none' || st.visibility === 'hidden' || r.width < 20 || r.height < 10) continue;
    const area = r.width * r.height;
    if (area > bestArea) { bestArea = area; search = el; }
  }
  const sr = search ? search.getBoundingClientRect() : null;
  const bars = Array.from(document.querySelectorAll('*')).filter((el) => {
    const st = getComputedStyle(el);
    return (st.position === 'fixed' || st.position === 'sticky') && el.getBoundingClientRect().height > 30;
  }).map((el) => {
    const r = el.getBoundingClientRect();
    return { tag: el.tagName.toLowerCase(), atTop: r.top < 12, atBottom: r.bottom > window.innerHeight - 12, y: Math.round(r.y), h: Math.round(r.h || r.height) };
  });
  const boxOf = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
      centeredOffset: Math.round(Math.abs((r.x + r.width / 2) - window.innerWidth / 2)) };
  };
  const mainEl = document.querySelector('main');
  let mainSearch = null, mainBest = 0;
  if (mainEl) {
    for (const el of mainEl.querySelectorAll('input, textarea')) {
      const st = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (st.display === 'none' || st.visibility === 'hidden' || r.width < 20 || r.height < 10) continue;
      if (r.width * r.height > mainBest) { mainBest = r.width * r.height; mainSearch = el; }
    }
  }
  const headerEl = document.querySelector('header');
  let headerOverflow = null;
  if (headerEl) {
    const hr = headerEl.getBoundingClientRect();
    let worst = 0, worstEl = '';
    for (const el of headerEl.querySelectorAll('*')) {
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      const over = Math.max(hr.top - r.top, r.bottom - hr.bottom);
      if (over > worst) { worst = Math.round(over); worstEl = el.tagName.toLowerCase() + '.' + (typeof el.className === 'string' ? (el.className.split(' ')[0] || '') : ''); }
    }
    headerOverflow = { headerHeight: Math.round(hr.height), worstOverflowPx: worst, element: worstEl };
  }
  return {
    outline: out,
    searchBox: boxOf(search),
    mainSearchBox: boxOf(mainSearch),
    headerOverflow: headerOverflow,
    fixedBars: bars,
  };
})()`;

async function main() {
  const chrome = CHROME_CANDIDATES.find((p) => existsSync(p));
  if (!chrome) { console.error('✗ 未找到 Chrome/Edge，可用 CHROME_PATH 指定'); process.exitCode = 2; return; }
  if (!(await serviceAlive(PORT))) { console.error('✗ 端口 ' + PORT + ' 无服务，请先运行 node server.mjs'); process.exitCode = 2; return; }
  /**
   * 新鲜度闸门（anti-stale-artifact-verified 的同族）：
   * 端口上"有服务"不等于"服务的是这份代码" —— 旧副本（另一个目录起的服务）会让 e2e
   * 全部绿着，却测的是上一次的实现。这里把服务端返回的 constants.js 与磁盘上的对拍，
   * 不一致就直接拒绝跑，而不是给出一份对不上号的绿报告。
   */
  const freshProbe = await new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: '/src/js/core/constants.js', timeout: 5000 }, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve(body));
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
  if (freshProbe === null) {
    console.error('✗ 无法读取服务端的 src/js/core/constants.js（服务根目录不对？）');
    process.exitCode = 2;
    return;
  }
  const diskConstants = readFileSync(path.join(ROOT, 'src', 'js', 'core', 'constants.js'), 'utf8');
  if (freshProbe !== diskConstants) {
    console.error('✗ 服务端代码与磁盘不一致：端口 ' + PORT + ' 上的服务不是这份工程树。');
    console.error('  e2e 会测到旧副本（"全绿"但结论作废）。请用本目录起服务：PORT=<port> node server.mjs');
    process.exitCode = 2;
    return;
  }

  mkdirSync(OUT_DIR, { recursive: true });
  const base = 'http://127.0.0.1:' + PORT + '/';
  const profileDir = path.join(OUT_DIR, 'chrome-profile-' + CDP_PORT);

  console.log('▸ 浏览器：' + chrome);
  console.log('▸ 目标：' + base);

  const proc = spawn(chrome, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--hide-scrollbars', '--disable-extensions', '--mute-audio',
    '--remote-debugging-port=' + CDP_PORT,
    '--user-data-dir=' + profileDir,
    'about:blank',
  ], { stdio: 'ignore' });

  let version = null;
  for (let i = 0; i < 60; i++) {
    try { version = await httpJson('http://127.0.0.1:' + CDP_PORT + '/json/version'); break; } catch { await sleep(250); }
  }
  if (!version?.webSocketDebuggerUrl) { try { proc.kill(); } catch {} console.error('✗ 无法连接浏览器调试端口 ' + CDP_PORT + '（可能被其它实例占用，用 --cdp 换端口）'); process.exitCode = 2; return; }
  console.log('▸ ' + version.Browser);

  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  const cdp = new CDP(ws);

  const results = [];
  const functional = {};
  let failures = 0;

  for (const sc of SCENARIOS) {
    const t = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const att = await cdp.send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
    const sid = att.sessionId;
    cdp.consoleErrors = [];
    let seedInfo = null;
    try {
      await cdp.send('Page.enable', {}, sid);
      await cdp.send('Runtime.enable', {}, sid);
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: sc.width, height: sc.height, deviceScaleFactor: 1, mobile: !!sc.mobile,
      }, sid);
      // —— 状态隔离：清空 localStorage → 重新加载（应用会重新种子化商品与演示账号） ——
      // 注意：只改 hash 在 SPA 中不会重新加载文档，必须用唯一 query 强制整页重载
      const bustUrl = (hash) => base + '?r=' + Date.now() + '-' + Math.random().toString(36).slice(2) + hash;
      await cdp.send('Page.navigate', { url: bustUrl('#/') }, sid);
      await waitComplete(cdp, sid);
      await cdp.send('Runtime.evaluate', { expression: 'localStorage.clear()' }, sid);
      await cdp.send('Page.navigate', { url: bustUrl('#/') }, sid);
      await waitComplete(cdp, sid);
      await waitSeeded(cdp, sid);

      // —— 可选：用应用自身的登录函数建立会话（真实链路，非伪造 session 对象） ——
      if (sc.login) {
        const expr = "import('/src/js/api/mock-api.js').then(m => m.loginByPassword(" +
          JSON.stringify(sc.login) + ")).then(r => JSON.stringify({ ok: !!(r && r.ok), error: (r && r.error) || null }))" +
          ".catch(e => 'ERR:' + e.message)";
        const lr = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sid);
        seedInfo = String(lr?.result?.value);
      }

      await cdp.send('Page.navigate', { url: bustUrl(sc.hash) }, sid);
      await waitComplete(cdp, sid);
      await waitBooted(cdp, sid);
      await sleep(SETTLE_MS);

      let preInfo = null;
      if (sc.preScript) {
        const pr = await cdp.send('Runtime.evaluate', { expression: sc.preScript, awaitPromise: true, returnByValue: true }, sid);
        preInfo = String(pr?.result?.value);
        console.log('  · preScript[' + sc.name + '] → ' + preInfo);
      }
      let probe = null;
      const ev = await cdp.send('Runtime.evaluate', { expression: PROBE, returnByValue: true }, sid);
      probe = ev?.result?.value || null;

      const ov = await cdp.send('Runtime.evaluate', { expression: OUTLINE, returnByValue: true }, sid);
      const layout = ov?.result?.value || { outline: [], searchBox: null, fixedBars: [] };
      writeFileSync(
        path.join(OUT_DIR, 'outline-' + sc.name + '.txt'),
        '== ' + sc.name + ' (' + sc.width + 'px ' + (sc.mobile ? 'mobile' : 'desktop') + ') ' + sc.hash + ' ==\n' +
        'searchBox: ' + JSON.stringify(layout.searchBox) + '\n' +
        'fixedBars: ' + JSON.stringify(layout.fixedBars) + '\n\n' +
        layout.outline.map((o) => '  '.repeat(o.d) + o.tag + (o.cls ? '.' + o.cls : '') +
          (o.ph ? ' ph="' + o.ph + '"' : '') +
          ' [' + o.x + ',' + o.y + ' ' + o.w + 'x' + o.h + ']' + (o.t ? ' | ' + o.t : '')).join('\n')
      );

      const checks = [];
      const add = (ok, label, detail) => checks.push({ ok, label, detail });

      add(!!probe, '页面可求值', probe ? 'ok' : 'Runtime.evaluate 无返回值');
      if (probe) {
        add(probe.appHtmlLen > 200, '应用已渲染（#app 非空）', 'appHtmlLen=' + probe.appHtmlLen);
        add(probe.textLen > 20, '存在可见文本', 'textLen=' + probe.textLen);
        add(probe.overflowPx <= 1, '无横向溢出 (R12)', 'overflowPx=' + probe.overflowPx + ' scrollWidth=' + probe.scrollWidth + ' innerWidth=' + probe.innerWidth);
        add(probe.dirty.length === 0, '无脏文本', probe.dirty.join(',') || 'clean');
        add(!probe.errorText, '无错误页文案', probe.errorText ? '命中错误文案' : 'clean');
        for (const kw of sc.expectText) add(probe.textHead.includes(kw) || probe.textLen > 200, '期望关键词「' + kw + '」', probe.textHead.slice(0, 80));
      }
      add(cdp.consoleErrors.length === 0, '无控制台错误', cdp.consoleErrors.slice(0, 3).join(' | ') || 'clean');

      if (probe) {
        if (sc.mobile) add(probe.bottomNav, '移动端存在底部固定导航', 'bottomNav=' + probe.bottomNav);
        else add(!probe.bottomNav, '桌面端不出现底部 TabBar', 'bottomNav=' + probe.bottomNav);
        add(layout.fixedBars.filter((b) => b.atTop).length <= 1, '顶部固定条 ≤1', JSON.stringify(layout.fixedBars));
        const hero = layout.mainSearchBox || layout.searchBox;
        if (sc.centeredSearch) {
          add(!!hero && hero.centeredOffset <= 40, '首页搜索框为视觉中心（居中）',
            hero ? 'offset=' + hero.centeredOffset + 'px w=' + hero.w + ' h=' + hero.h : 'no input in main');
        }
        if (layout.headerOverflow) {
          add(layout.headerOverflow.worstOverflowPx <= 4, '顶栏内容未撑破顶栏高度',
            'headerH=' + layout.headerOverflow.headerHeight + ' worstOverflow=' + layout.headerOverflow.worstOverflowPx + 'px @ ' + layout.headerOverflow.element);
        }
        if (layout.searchBox) {
          add(layout.searchBox.h >= 36, '搜索/输入框高度 ≥36px', 'h=' + layout.searchBox.h);
        }
      }

      // —— 页面级功能断言（CR-03 定期购：结构 + 数据非空） ——
      if (sc.assertScript) {
        const ar = await cdp.send('Runtime.evaluate', { expression: sc.assertScript, awaitPromise: true, returnByValue: true }, sid);
        const text = String(ar?.result?.value);
        functional[sc.name] = text;
        console.log('  · assert[' + sc.name + '] → ' + text.slice(0, 500));
        let parsed = null;
        try { parsed = JSON.parse(text); } catch { /* 保持为文本 */ }
      // 断言明细落盘留全一点（默认 300 会把守卫矩阵的 rows/逐路径结果截掉，审计时看不到具体回跳地址）
      add(!!parsed && parsed.ok === true, '页面级功能断言（结构 + 数据）', text.slice(0, 3000));
      }

      // —— 功能级断言：直接在浏览器里调用应用自身的搜索/榜单 API（CR-01 验收点） ——
      if (sc.name === 'home-mobile') {
        const FQ = (q) => "import('/src/js/api/mock-api.js').then(m => m.searchProducts(" + JSON.stringify(q) +
          ")).then(r => { const d = r.data || {}; const items = d.items || []; return JSON.stringify({ ok: !!r.ok, n: items.length, total: d.total, relaxed: d.relaxed, fallbackN: (d.fallback || []).length, top: items.slice(0, 3).map(i => (i.product || {}).name || i.name) }); }).catch(e => 'ERR:' + e.message)";
        const FR = (kind, win) => "import('/src/js/api/mock-api.js').then(m => m.getRanking(" + JSON.stringify(kind) + ", " + JSON.stringify(win) +
          ", 5)).then(r => { const d = r.data || {}; const arr = Array.isArray(d) ? d : (d.list || d.items || d.ranking || d.rows || []); return JSON.stringify({ ok: !!r.ok, keys: Object.keys(d), n: arr.length, top: arr.slice(0, 5).map(i => (i.product || {}).name || i.name || i.productId) }); }).catch(e => 'ERR:' + e.message)";
        const evalJson = async (expr) => {
          const rr = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sid);
          return String(rr?.result?.value);
        };
        functional['CR01-2 搜「耳机」'] = await evalJson(FQ('耳机'));
        functional['CR01-3 错别字「耳击」'] = await evalJson(FQ('耳击'));
        functional['CR01-4 乱码 zzzzqqqq'] = await evalJson(FQ('zzzzqqqq'));
        functional['CR01-5 搜索榜 日榜'] = await evalJson(FR('search', 'day'));
        functional['CR01-5 搜索榜 周榜'] = await evalJson(FR('search', 'week'));
        for (const [k, v] of Object.entries(functional)) console.log('  · ' + k + ' → ' + String(v).slice(0, 400));
      }

      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sid);
      if (shot?.data) writeFileSync(path.join(OUT_DIR, sc.name + '.png'), Buffer.from(shot.data, 'base64'));

      const failed = checks.filter((c) => !c.ok);
      if (failed.length) failures++;
      if (sc.login) {
        add(seedInfo && seedInfo.includes('"ok":true'), '已登录（应用真实登录链路）', String(seedInfo));
        if (probe) {
          // 游客场景（如需求广场）显式声明 expectSession:false —— 它本来就不该有会话，
          // 通用检查不能拿"必须有会话"去要求它（否则场景意图与检查互相打架）。
          // expectLoginRedirect：场景的**预期结果**就是「落到登录页」（如清空演示数据后跳 #/login）。
          // 只对该场景跳过「会话已持久化 / 未被守卫踢回登录页」两项硬检查；其他场景口径不变。
          if (sc.expectSession !== false && sc.expectLoginRedirect !== true) {
            add(probe.hasSession, '会话已持久化到 localStorage', 'hasSession=' + probe.hasSession + ' user=' + probe.sessionUser + ' users=' + probe.userCount);
          }
          if (sc.expectLoginRedirect !== true) {
            add(!/^#\/login/.test(probe.hash), '未被守卫踢回登录页', 'hash=' + probe.hash + ' textLen=' + probe.textLen);
          }
        }
      }
      results.push({ name: sc.name, width: sc.width, mobile: !!sc.mobile, hash: sc.hash, login: sc.login || null, seedInfo, probe, checks, failed: failed.length });
      console.log((failed.length ? '✗ ' : '✓ ') + sc.name.padEnd(20) + ' ' + String(sc.width).padStart(4) + 'px  ' +
        (probe ? ('overflow=' + probe.overflowPx + 'px  text=' + probe.textLen + '  h1=' + JSON.stringify(probe.h1) + '  bottomNav=' + probe.bottomNav) : 'NO PROBE') +
        (failed.length ? '  ⚠ ' + failed.map((f) => f.label).join('; ') : ''));
    } finally {
      try { await cdp.send('Target.closeTarget', { targetId: t.targetId }); } catch {}
    }
  }

  writeFileSync(path.join(OUT_DIR, 'e2e-report.json'), JSON.stringify({ base, browser: version.Browser, functional, results }, null, 2));
  try { ws.close(); } catch {}
  try { proc.kill(); } catch {}
  await sleep(300);

  console.log('\n报告：' + path.join(OUT_DIR, 'e2e-report.json') + '   截图：' + OUT_DIR);
  console.log(failures ? ('✗ ' + failures + '/' + SCENARIOS.length + ' 个场景存在问题') : ('✓ 全部 ' + SCENARIOS.length + ' 个场景通过'));
  process.exitCode = failures ? 1 : 0;
}

main().catch((e) => { console.error('✗ 验证器异常：' + (e && e.stack || e)); process.exitCode = 2; });
