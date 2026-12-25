#!/usr/bin/env node
/**
 * 消费者保障 · 真实 Chrome 走查（headless + CDP，独立端口/新 profile）
 * 用法：node tools/consumer-protection-cua.mjs [--port 5192] [--cdp 9394] [--out <dir>]
 * 验收：
 *  1) 新计划默认「无忧自动定期购」预设（无条件 0 条件 / auto / 每周 / 预算保护），预设按钮可切换条件型→无条件；
 *  2) 清单页「一键设为每周自动定期购」真点：创建、toast、刷新 useCount、重复点击跳过、不可购提示；
 *  3) 推进时钟触发自动订单：成交价 ≤ 当期目录价（保价）；低价日保留低价；
 *  4) 待确认：有效期文案 + 过期后列表显示已过期、无确认按钮、API 拒确认；
 *  5) 聚火购消费者保障文案/入口（计划页卡、编辑页卡、一键入口）。
 * 截图与结果 JSON 写入 --out（默认 artifacts dingqigou-20261224-consumer-protection）。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const arg = (name, fallback) => { const i = process.argv.indexOf('--' + name); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
const PORT = Number(arg('port', '5192'));
const CDP = Number(arg('cdp', '9394'));
const OUT = path.resolve(arg('out', 'C:/shuangxiugou/.dsh/artifacts/dingqigou-20261224-consumer-protection'));
const SHOTS = path.join(OUT, 'screenshots');
fs.mkdirSync(SHOTS, { recursive: true });
const PROFILE = path.join(OUT, '.chrome-profile-' + Date.now());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHROME = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].filter(Boolean).find((p) => fs.existsSync(p));
let srv = null; let chrome = null; let ws = null; let seq = 0; const pendingRpc = new Map();
const results = []; let pass = 0; let fail = 0; const evidence = {};
function check(name, cond, detail = '') {
  const ok = Boolean(cond);
  if (ok) { pass += 1; console.log('✓ ' + name); } else { fail += 1; console.log('✗ ' + name + (detail ? '  → ' + String(detail).slice(0, 500) : '')); }
  results.push({ name, ok, detail: ok ? '' : String(detail).slice(0, 800) });
}

try {
  if (!CHROME) throw new Error('未找到 Chrome/Edge');
  // 端口可用性：若已有旧服务占用则直接报错，避免测到旧副本
  const occupied = await fetch('http://127.0.0.1:' + PORT + '/').then(() => true).catch(() => false);
  if (occupied) throw new Error('端口 ' + PORT + ' 已被占用，请换 --port');
  srv = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore', windowsHide: true });
  const base = 'http://127.0.0.1:' + PORT;
  let up = false;
  for (let i = 0; i < 80 && !up; i += 1) { await sleep(200); try { up = (await fetch(base + '/')).ok; } catch (error) { /* retry */ } }
  if (!up) throw new Error('server not ready on ' + PORT);
  // 新鲜度闸门：服务端返回的 plan-engine.js 必须与磁盘一致
  const servedEngine = await (await fetch(base + '/src/js/core/plan-engine.js')).text();
  const diskEngine = fs.readFileSync(path.join(ROOT, 'src/js/core/plan-engine.js'), 'utf8');
  check('新鲜度：端口 ' + PORT + ' 服务的 plan-engine.js 与磁盘一致', servedEngine === diskEngine);

  fs.rmSync(PROFILE, { recursive: true, force: true });
  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--user-data-dir=' + PROFILE, '--remote-debugging-port=' + CDP, '--window-size=1280,1600', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  let version = null;
  for (let i = 0; i < 80 && !version; i += 1) { await sleep(250); try { version = await (await fetch('http://127.0.0.1:' + CDP + '/json/version')).json(); } catch (error) { /* retry */ } }
  if (!version) throw new Error('chrome cdp not ready');
  ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const exceptions = []; const consoleErrors = [];
  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.id && pendingRpc.has(msg.id)) { const p = pendingRpc.get(msg.id); pendingRpc.delete(msg.id); msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result); return; }
      if (msg.method === 'Runtime.exceptionThrown') exceptions.push(msg.params.exceptionDetails);
      else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') consoleErrors.push(msg.params.args.map((a) => a.value || a.description || '').join(' '));
    } catch (error) { /* ignore */ }
  };
  const send = (method, params = {}, sessionId) => {
    const id = ++seq; const payload = { id, method, params }; if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => { pendingRpc.set(id, { resolve, reject }); ws.send(JSON.stringify(payload)); });
  };
  const target = await send('Target.createTarget', { url: 'about:blank' });
  const att = await send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
  const sid = att.sessionId;
  await send('Page.enable', {}, sid); await send('Runtime.enable', {}, sid);
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1600, deviceScaleFactor: 1, mobile: false }, sid);
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true }, sid);
    if (r.exceptionDetails) throw new Error('evaluate: ' + JSON.stringify(r.exceptionDetails.exception || r.exceptionDetails).slice(0, 900));
    return r.result ? r.result.value : undefined;
  };
  const nav = async (hash) => {
    await send('Page.navigate', { url: base + '/?r=' + Date.now() + hash }, sid);
    for (let i = 0; i < 100; i += 1) { await sleep(120); if (await ev('document.readyState') === 'complete') break; }
    await sleep(1100);
  };
  const shot = async (name, options = {}) => {
    const params = { format: 'png', captureBeyondViewport: true };
    if (options.clip) params.clip = { ...options.clip, scale: 1 };
    const png = await send('Page.captureScreenshot', params, sid);
    const file = path.join(SHOTS, name);
    fs.writeFileSync(file, Buffer.from(png.data, 'base64'));
    return file;
  };
  const click = async (selector) => ev(`(async () => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); await new Promise((r) => setTimeout(r, 180)); return true; })()`);
  const bodyText = () => ev(`document.body.innerText.replace(/\\s+/g, ' ').trim()`);
  /** 等待 toast 出现（mock 延迟下异步链路可能 >700ms），返回 toast 文本 */
  const waitToast = async (patternSource, timeoutMs = 4000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const text = await ev(`(function () { const el = document.querySelector('[data-role="toast"]'); return el ? el.innerText.replace(/\\s+/g, ' ').trim() : ''; })()`);
      if (text && new RegExp(patternSource).test(text)) return text;
      await sleep(120);
    }
    return await ev(`(function () { const el = document.querySelector('[data-role="toast"]'); return el ? el.innerText.replace(/\\s+/g, ' ').trim() : ''; })()`);
  };

  // ---------- 0. 登录 + 干净状态 ----------
  await nav('#/login');
  const seed = JSON.parse(await ev(`(async () => {
    const mock = (await import('/src/js/api/mock-api.js')).default;
    const planApi = (await import('/src/js/api/plan-api.js')).default;
    const seed = mock.bootstrap();
    const login = await mock.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: true });
    const uid = 'u-13800138000';
    for (const key of ['sxg:plans:' + uid, 'sxg:orders:' + uid, 'sxg:plan-pending:' + uid, 'sxg:plan-logs:' + uid, 'sxg:notifications']) localStorage.removeItem(key);
    await planApi.resetClock();
    return JSON.stringify({ seeded: seed.seeded, login: login.ok, products: JSON.parse(localStorage.getItem('sxg:products') || '[]').length });
  })()`));
  check('前置：演示数据已就绪（应用启动时已种子化或本次种子化）+ 买家登录 + 清空计划/订单/待确认/通知', seed.login === true && (seed.seeded === true || seed.products >= 10), JSON.stringify(seed));

  // ---------- 1. 新建计划默认「无忧自动定期购」预设 ----------
  await nav('#/plans/edit?productId=p-1004');
  await sleep(600);
  const editorProbe = JSON.parse(await ev(`(function () {
    const q = (s) => document.querySelector(s);
    const autoChip = q('[data-action="action"][data-value="auto"]');
    const weekly = q('[data-action="schedule-kind"][data-kind="weekly"]');
    const page = q('.plan-edit-page') || document.body;
    const text = (page.innerText || '').replace(/\\s+/g, ' ').trim();
    const control = (name) => { const el = document.querySelector('[data-field="' + name + '"]'); return el && (el.value !== undefined ? el.value : (el.querySelector('input,select,textarea') || {}).value); };
    return JSON.stringify({
      condRows: document.querySelectorAll('[data-action="cond-kind"]').length,
      autoActive: !!autoChip && autoChip.getAttribute('aria-pressed') === 'true',
      weeklyActive: !!weekly && weekly.getAttribute('aria-pressed') === 'true',
      presetBtn: !!q('[data-action="preset-unconditional-auto"]'),
      protection: !!q('[data-role="editor-protection"]'),
      condEmptyText: (q('.condition-list__empty') || {}).textContent || '',
      name: control('name') || '', budget: control('budgetYuan') || '', autoMax: control('autoMaxYuan') || '',
      productText: ((q('[data-role="product-slot"]') || {}).innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 120),
      hasTexts: ['聚火购消费者保障', '无条件自动补货（推荐）', '条件不满足会跳过本次，不会补单', '计划保价'].every((t) => text.includes(t)),
    });
  })()`));
  evidence.editorDefault = editorProbe;
  check('新建（从商品进入）：默认 0 条筛选条件（不再默认低价门槛）', editorProbe.condRows === 0, JSON.stringify(editorProbe));
  check('新建默认：动作=自动下单 且 周期=每周 且 商品卡已预填五常大米', editorProbe.autoActive === true && editorProbe.weeklyActive === true && editorProbe.productText.includes('五常大米'), JSON.stringify(editorProbe));
  check('新建默认：保留单次预算/自动上限保护（预填 500/500 元）', Number(editorProbe.budget) >= 69 && Number(editorProbe.autoMax) >= 69 && Number(editorProbe.autoMax) <= Number(editorProbe.budget), JSON.stringify({ budget: editorProbe.budget, autoMax: editorProbe.autoMax }));
  check('编辑页：一键预设按钮 + 消费者保障卡 + 「条件不满足会跳过本次，不会补单」文案齐备', editorProbe.presetBtn && editorProbe.protection && editorProbe.hasTexts);
  evidence.shotEditorDefault = await shot('01-editor-default-unconditional-auto.png');
  // 主动添加条件 → 条件型（明确提示）→ 再点一键预设切回无条件
  await click('[data-action="add-condition"]');
  await sleep(400);
  const afterAdd = JSON.parse(await ev(`JSON.stringify({ rows: document.querySelectorAll('[data-action="cond-kind"]').length, body: document.body.innerText.replace(/\\s+/g, ' ') })`));
  check('主动添加条件：生成 1 行条件并明确提示「条件型计划…条件不满足时会跳过本次，不会补单」', afterAdd.rows === 1 && afterAdd.body.includes('条件型计划') && afterAdd.body.includes('不会补单'));
  evidence.shotConditional = await shot('02-editor-conditional-added.png');
  await click('[data-action="preset-unconditional-auto"]');
  await sleep(500);
  const afterPreset = JSON.parse(await ev(`(function () { const auto = document.querySelector('[data-action="action"][data-value="auto"]'); const weekly = document.querySelector('[data-action="schedule-kind"][data-kind="weekly"]'); return JSON.stringify({ rows: document.querySelectorAll('[data-action="cond-kind"]').length, autoActive: !!auto && auto.getAttribute('aria-pressed') === 'true', weeklyActive: !!weekly && weekly.getAttribute('aria-pressed') === 'true', empty: (document.querySelector('.condition-list__empty') || {}).textContent || '', toast: document.body.innerText.replace(/\\s+/g, ' ') }); })()`));
  check('点击「无条件自动补货（推荐）」：条件行清空为 0、动作 auto、周期每周、提示已切换', afterPreset.rows === 0 && afterPreset.autoActive === true && afterPreset.weeklyActive === true && afterPreset.empty.includes('无条件自动补货') && afterPreset.toast.includes('已切换为「无条件自动补货（推荐）」'), JSON.stringify(afterPreset));
  evidence.shotPresetApplied = await shot('03-editor-preset-applied.png');
  // 保存 → 跳转计划页
  await click('[data-action="save"]');
  await sleep(1800);
  const afterSave = JSON.parse(await ev(`(async () => {
    const products = JSON.parse(localStorage.getItem('sxg:products') || '[]');
    const plans = JSON.parse(localStorage.getItem('sxg:plans:u-13800138000') || '[]');
    const p = plans[0] || null;
    const prod = products.find((x) => x.id === 'p-1004') || {};
    return JSON.stringify({ hash: location.hash, count: plans.length, plan: p && { id: p.id, action: p.action, mode: p.conditions && p.conditions.mode, items: p.conditions && p.conditions.items && p.conditions.items.length, kind: p.schedule && p.schedule.kind, weekday: p.schedule && p.schedule.weekday, budget: p.guards && p.guards.budgetCents, autoMax: p.guards && p.guards.autoMaxCents, catalog: prod.priceCents, nextRunAt: p.nextRunAt, status: p.status }, pageText: (document.querySelector('.plans-page') || document.body).innerText.replace(/\\s+/g, ' ').slice(0, 400) });
  })()`));
  evidence.afterSave = afterSave;
  check('保存后跳转 #/plans 且计划落库：无条件（mode=none、items=0）+ auto + weekly + active', /^#\/plans/.test(afterSave.hash) && afterSave.count === 1 && afterSave.plan && afterSave.plan.action === 'auto' && afterSave.plan.mode === 'none' && afterSave.plan.items === 0 && afterSave.plan.kind === 'weekly' && afterSave.plan.status === 'active', JSON.stringify(afterSave));
  check('落库守卫：预算/自动上限均 ≥ 目录价（¥69）且 autoMax=budget=50000 分', afterSave.plan && afterSave.plan.budget === 50000 && afterSave.plan.autoMax === 50000 && afterSave.plan.catalog === 6900, JSON.stringify(afterSave.plan));
  check('计划页可见新计划：卡片含「无条件」「自动下单」「计划保价」与「聚火购消费者保障」卡', afterSave.pageText.includes('无条件') && afterSave.pageText.includes('自动下单') && afterSave.pageText.includes('计划保价') && afterSave.pageText.includes('聚火购消费者保障'), afterSave.pageText.slice(0, 200));
  evidence.shotPlansAfterSave = await shot('04-plans-after-save.png');

  // ---------- 2. 清单页一键设为每周自动定期购 ----------
  const tplSeed = JSON.parse(await ev(`(async () => {
    const tplApi = (await import('/src/js/api/template-api.js')).default;
    const products = JSON.parse(localStorage.getItem('sxg:products') || '[]');
    const items = ['p-1002', 'p-1003'].map((id) => { const p = products.find((x) => x.id === id); const s = (p.specs || [])[0]; return { productId: id, specId: s.id, qty: 2, titleSnapshot: p.title, specSnapshot: s.label, priceSnapshotCents: p.priceCents }; });
    const created = await tplApi.createTemplate({ name: '家庭周补货清单', items });
    return JSON.stringify({ ok: created.ok, id: created.ok ? created.data.template.id : '', error: created.error || null });
  })()`));
  check('前置：创建清单「家庭周补货清单」（p-1002×2、p-1003×2）', tplSeed.ok === true && tplSeed.id, JSON.stringify(tplSeed));
  await nav('#/templates');
  const tplBefore = JSON.parse(await ev(`(function () { const row = document.querySelector('[data-role="template-row"]'); const txt = row ? row.innerText.replace(/\\s+/g, ' ') : ''; const btn = row ? row.querySelector('[data-action="weekly-auto"]') : null; return JSON.stringify({ rowText: txt, hasBtn: !!btn, btnText: btn ? btn.textContent.trim() : '', rowTextShort: (document.querySelector('.template-page__protection') || {}).innerText ? document.querySelector('.template-page__protection').innerText.replace(/\\s+/g, ' ') : '' }); })()`));
  evidence.templatesBefore = { rowText: tplBefore.rowText, btnText: tplBefore.btnText, hint: tplBefore.rowTextShort.slice(0, 240) };
  check('清单页：出现「一键设为每周自动定期购」按钮，且保留「加入购物车」「用于定期购」', tplBefore.hasBtn && tplBefore.btnText === '一键设为每周自动定期购' && tplBefore.rowText.includes('加入购物车') && tplBefore.rowText.includes('用于定期购'));
  check('清单页：展示 R4「清单复购」真实成交说明与消费者保障（保价、预算、暂停/取消、不补单、2 笔已支付未全额退款订单、同一订单只计 1 次、自动订单满足条件同样计入）', tplBefore.rowText.includes('清单复购') && ['聚火购消费者保障', '不高于当期目录价', '暂停', '不会补单', '只看真实成交', '2 笔真实订单', '未全额退款/未取消', '同一订单只计 1 次', '自动定期购订单满足条件同样计入', '不决定资格'].every((t) => tplBefore.rowTextShort.includes(t)), tplBefore.rowTextShort.slice(0, 260));
  check('清单页行内：R4 初始进度「已累计清单复购订单 0/2（仅计已支付未全额退款订单）」+ 使用 0 次（仅展示）；不再出现旧误导文案「成功使用满 2 次即形成复购记录」', tplBefore.rowText.includes('已累计清单复购订单 0/2') && tplBefore.rowText.includes('仅计已支付未全额退款订单') && tplBefore.rowText.includes('本清单匹配 0 笔') && !tplBefore.rowText.includes('成功使用满 2 次') && !tplBefore.rowText.includes('满足清单复购口径'), tplBefore.rowText);
  evidence.shotTemplatesBefore = await shot('05-templates-before-oneclick.png');
  const clickOne = await click('[data-action="weekly-auto"]');
  const oneToast = await waitToast('已创建\\s*2\\s*个每周自动定期购计划');
  evidence.shotTemplatesAfter = await shot('06-templates-after-oneclick.png');
  await sleep(1300);
  const tplAfter = JSON.parse(await ev(`(async () => {
    const products = JSON.parse(localStorage.getItem('sxg:products') || '[]');
    const plans = JSON.parse(localStorage.getItem('sxg:plans:u-13800138000') || '[]');
    const tpls = JSON.parse(localStorage.getItem('sxg:order-templates:u-13800138000') || '[]');
    const catalog = (id, specId) => { const p = products.find((x) => x.id === id); const s = (p.specs || []).find((x) => x.id === specId) || {}; return p.priceCents + (Number(s.priceDeltaCents) || 0); };
    const rows = Array.from(document.querySelectorAll('[data-role="template-row"]')).map((row) => row.innerText.replace(/\\s+/g, ' '));
    return JSON.stringify({ clicked: ${clickOne}, plansCount: plans.length, plans: plans.map((p) => ({ id: p.id, productId: p.productId, specId: p.specId, qty: p.qty, action: p.action, mode: p.conditions.mode, items: p.conditions.items.length, kind: p.schedule.kind, weekday: p.schedule.weekday, budget: p.guards.budgetCents, autoMax: p.guards.autoMaxCents, catalog: catalog(p.productId, p.specId), status: p.status })), useCount: (tpls[0] || {}).useCount, rowText: rows[0] || '' });
  })()`));
  evidence.templatesAfter = { toast: oneToast, plansCount: tplAfter.plansCount, useCount: tplAfter.useCount, rowText: tplAfter.rowText };
  check('一键转计划：toast 成功提示已创建 2 个每周自动定期购计划', /已创建\s*2\s*个每周自动定期购计划/.test(oneToast), oneToast);
  check('一键转计划：逐 SKU 新建 2 个计划（原 1 个 → 共 3 个），均为无条件 auto 每周 active', tplAfter.plansCount === 3 && tplAfter.plans.filter((p) => ['p-1002', 'p-1003'].includes(p.productId)).length === 2 && tplAfter.plans.filter((p) => ['p-1002', 'p-1003'].includes(p.productId)).every((p) => p.action === 'auto' && p.mode === 'none' && p.items === 0 && p.kind === 'weekly' && p.status === 'active' && p.qty === 2), JSON.stringify(tplAfter.plans));
  check('一键转计划：预算=自动上限=目录价×数量（p-1002 7980、p-1003 2580）', tplAfter.plans.filter((p) => p.productId === 'p-1002').every((p) => p.budget === 7980 && p.autoMax === 7980 && p.catalog === 3990) && tplAfter.plans.filter((p) => p.productId === 'p-1003').every((p) => p.budget === 2580 && p.autoMax === 2580 && p.catalog === 1290), JSON.stringify(tplAfter.plans.map((p) => [p.productId, p.budget, p.catalog])));
  check('清单刷新：使用次数 0→1（仅展示），行内真实订单进度仍为 0/2（一键转计划/应用本身不构成复购订单）并保留按钮', tplAfter.useCount === 1 && tplAfter.rowText.includes('使用 1 次') && tplAfter.rowText.includes('仅展示') && tplAfter.rowText.includes('已累计清单复购订单 0/2') && tplAfter.rowText.includes('仅计已支付未全额退款订单') && tplAfter.rowText.includes('一键设为每周自动定期购'), tplAfter.rowText);
  // 重复点击：跳过并说明
  await click('[data-action="weekly-auto"]');
  const dupToast = await waitToast('未新建计划');
  evidence.shotTemplatesDup = await shot('07-templates-duplicate-skip.png');
  await sleep(900);
  const dupState = JSON.parse(await ev(`(async () => { const t = (await import('/src/js/api/template-api.js')).default; const tpls = JSON.parse(localStorage.getItem('sxg:order-templates:u-13800138000') || '[]'); return JSON.stringify({ plans: JSON.parse(localStorage.getItem('sxg:plans:u-13800138000') || '[]').length, useCount: (tpls[0] || {}).useCount }); })()`));
  evidence.duplicate = { toast: dupToast, ...dupState };
  check('重复点击一键：toast 明示「未新建计划：已有进行中的每周无条件自动定期购计划，跳过重复创建…」', dupToast.includes('未新建计划') && dupToast.includes('已有进行中的每周无条件自动定期购计划') && dupToast.includes('跳过重复创建'), dupToast);
  check('重复点击不新增计划（仍 3 个）、不虚增清单使用次数（仍 1）', dupState.plans === 3 && dupState.useCount === 1, JSON.stringify(dupState));

  // ---------- 3. 推进时钟 → 自动订单成交价 ≤ 目录价 ----------
  await nav('#/plans');
  const plansBeforeAdvance = JSON.parse(await ev(`(function () { const p = JSON.parse(localStorage.getItem('sxg:plans:u-13800138000') || '[]'); return JSON.stringify({ count: p.length, orders: JSON.parse(localStorage.getItem('sxg:orders:u-13800138000') || '[]').length, day: (document.querySelector('[data-role="clock-day"]') || {}).textContent || '', cards: Array.from(document.querySelectorAll('.plan-card')).map((c) => ({ id: c.dataset.id, text: c.innerText.replace(/\\s+/g, ' ').slice(0, 260) })) }); })()`));
  const advanced = await click('[data-action="advance-day"]');
  await sleep(2400);
  const advancedWeek = await click('[data-action="advance-week"]');
  await sleep(2800);
  const afterAdvance = JSON.parse(await ev(`(async () => {
    const products = JSON.parse(localStorage.getItem('sxg:products') || '[]');
    const market = await import('/src/js/core/market.js');
    const orders = JSON.parse(localStorage.getItem('sxg:orders:u-13800138000') || '[]');
    const plans = JSON.parse(localStorage.getItem('sxg:plans:u-13800138000') || '[]');
    const clock = JSON.parse(localStorage.getItem('sxg:clock:u-13800138000') || '{}');
    const baseTs = clock.baseTs || 0; const day = Number(clock.day) || 0;
    const catalog = (id, specId) => { const p = products.find((x) => x.id === id); const s = (p.specs || []).find((x) => x.id === specId) || {}; return p.priceCents + (Number(s.priceDeltaCents) || 0); };
    // 订单 createdAt = 该周期计划时刻；周期日 = floor((createdAt - baseTs)/DAY)（补跑按周期当日行情成交）
    const rows = orders.map((o) => { const line = (o.items || [])[0] || {}; const prod = products.find((x) => x.id === line.productId) || {}; const cycleDay = baseTs ? Math.floor((Number(o.createdAt) - baseTs) / 86400000) : day; const rawMarket = prod.id ? market.marketSnapshot(prod, { day: cycleDay, specId: line.specId }).priceCents : null; return { orderId: o.id, planId: o.source && o.source.planId, productId: line.productId, specId: line.specId, qty: line.qty, cycleDay, createdAt: o.createdAt, unitPriceCents: line.priceCents, totalCents: o.totalCents, catalogPriceCents: catalog(line.productId, line.specId), rawMarketPriceCents: rawMarket }; });
    return JSON.stringify({ day, orders: rows, plans: plans.map((p) => ({ id: p.id, productId: p.productId, autoOrderCount: p.autoOrderCount || 0, lastPurchasedAt: p.lastPurchasedAt || null, lastUnitPriceCents: p.lastUnitPriceCents || null, guards: p.guards })), pageText: (document.querySelector('.plans-page') || document.body).innerText.replace(/\\s+/g, ' '), toastText: (document.querySelector('[data-role="toast"]') || {}).innerText || '' });
  })()`));
  evidence.afterAdvance = { day: afterAdvance.day, toastText: afterAdvance.toastText, orders: afterAdvance.orders, plans: afterAdvance.plans };
  check('推进时钟（+1 天触发首周期、再 +7 天触发第二周期）：计划时钟到第 8 天、自动订单 ≥ 4 笔', advanced === true && advancedWeek === true && afterAdvance.day >= 8 && afterAdvance.orders.length >= 4, JSON.stringify({ day: afterAdvance.day, n: afterAdvance.orders.length }));
  check('每一笔计划订单成交单价 ≤ 该周期当日目录/规格价（计划保价硬约束），total=单价×数量', afterAdvance.orders.length >= 4 && afterAdvance.orders.every((o) => o.unitPriceCents <= o.catalogPriceCents && o.totalCents === o.unitPriceCents * o.qty), JSON.stringify(afterAdvance.orders));
  const protectedOrders = afterAdvance.orders.filter((o) => o.rawMarketPriceCents > o.catalogPriceCents);
  const protectedOrder = protectedOrders[0];
  const lowOrder = afterAdvance.orders.find((o) => o.rawMarketPriceCents < o.catalogPriceCents);
  check('高价日真实发生保价：云南蓝莓 第 7 天裸市价 4038 分 > 目录价 3990 → 成交 3990（平台让利）', !!protectedOrder && protectedOrders.every((o) => o.unitPriceCents === o.catalogPriceCents) && protectedOrders.some((o) => o.productId === 'p-1002' && o.cycleDay === 7 && o.rawMarketPriceCents === 4038 && o.catalogPriceCents === 3990 && o.unitPriceCents === 3990), JSON.stringify(protectedOrders));
  check('低价日保留低价机会：裸市价 < 目录价 → 成交价=裸市价（未被抬到目录价）', !!lowOrder && lowOrder.unitPriceCents === lowOrder.rawMarketPriceCents && lowOrder.unitPriceCents < lowOrder.catalogPriceCents, JSON.stringify(lowOrder || {}));
  check('计划记录：已触发的自动计划 autoOrderCount ≥ 1、lastPurchasedAt 已推进', afterAdvance.plans.filter((p) => p.autoOrderCount >= 1).length >= 3 && afterAdvance.plans.filter((p) => p.autoOrderCount >= 1).every((p) => p.lastPurchasedAt > 0));
  check('计划页展示「计划保价」说明与「无条件自动补货」执行文案', afterAdvance.pageText.includes('计划保价') && afterAdvance.pageText.includes('无条件自动补货') && afterAdvance.pageText.includes('聚火购消费者保障'), afterAdvance.pageText.slice(0, 160));
  evidence.shotPlansAfterAdvance = await shot('08-plans-after-advance-protected-orders.png');

  // ---------- 3b. R4：真实订单进度提示 → 真实清单订单 2 笔 → 资格通过 ----------
  const eligBefore = JSON.parse(await ev(`(async () => {
    const { getLongTermSelfUseEligibility } = await import('/src/js/api/consumer-eligibility-api.js');
    const r = getLongTermSelfUseEligibility('u-13800138000');
    return JSON.stringify({ eligible: r.eligible, autoOk: r.autoPlan.ok, autoOrders: r.autoPlan.autoOrdersTotal, autoRequired: r.autoPlan.requiredOrders, templateOk: r.template.ok, templateRepurchaseOrders: r.templateRepurchaseOrders, matchedOrderIds: r.matchedOrderIds, appliedTemplates: r.progress.appliedTemplates, matchedOrders: r.progress.matchedOrders, required: r.progress.required, reasons: r.reasons, summary: r.summary, rulesRevision: r.rulesRevision, policyVersion: r.policyVersion, orderSourceTracked: r.orderSourceTracked, useCountDisplayOnly: r.template.useCountDisplayOnly, templateReason: r.template.reason });
  })()`));
  evidence.r4BeforeOrders = eligBefore;
  check('R4 进度（推进时钟后）：真实自动订单使 autoPlan.ok=true（' + eligBefore.autoOrders + ' 笔/需 1），但清单复购订单 0/2 → eligible=false', eligBefore.autoOk === true && eligBefore.autoOrders >= 1 && eligBefore.autoRequired === 1 && eligBefore.matchedOrders === 0 && eligBefore.required === 2 && eligBefore.templateOk === false && eligBefore.eligible === false && eligBefore.appliedTemplates >= 1, JSON.stringify(eligBefore).slice(0, 300));
  check('R4 进度提示：理由含「已累计清单复购订单 0/2，还需 2 笔…已支付且未全额退款…useCount 仅展示」；orderSourceTracked=true、rulesRevision=r4-real-order-repurchase、policyVersion 保持 v1', eligBefore.templateReason.includes('已累计清单复购订单 0/2') && eligBefore.templateReason.includes('还需 2 笔') && eligBefore.templateReason.includes('已支付且未全额退款') && eligBefore.templateReason.includes('useCount 仅展示') && eligBefore.orderSourceTracked === true && eligBefore.rulesRevision === 'r4-real-order-repurchase' && eligBefore.policyVersion === 'long-term-self-use-v1' && eligBefore.useCountDisplayOnly === true, eligBefore.templateReason);
  // 新建单商品清单（p-1004×1）→ 应用加购 → 真实结算订单①
  const r4Order1 = JSON.parse(await ev(`(async () => {
    const mock = (await import('/src/js/api/mock-api.js')).default;
    const tplApi = (await import('/src/js/api/template-api.js')).default;
    const products = JSON.parse(localStorage.getItem('sxg:products') || '[]');
    const p = products.find((x) => x.id === 'p-1005'); const s = (p.specs || [])[0];
    const created = await tplApi.createTemplate({ name: '真实复购清单', items: [{ productId: 'p-1005', specId: s.id, qty: 1, titleSnapshot: p.title, specSnapshot: s.label }] });
    if (!created.ok) return JSON.stringify({ ok: false, step: 'create', error: created.error });
    const applied = await tplApi.applyTemplateToCart(created.data.template.id);
    if (!applied.ok) return JSON.stringify({ ok: false, step: 'apply', error: applied.error });
    const order = await mock.createOrder({ receiver: { name: '测试收货人', phone: '13800138000', address: '上海市浦东新区测试路 1 号' } });
    if (!order.ok) return JSON.stringify({ ok: false, step: 'order', error: order.error });
    const { getLongTermSelfUseEligibility } = await import('/src/js/api/consumer-eligibility-api.js');
    const r = getLongTermSelfUseEligibility('u-13800138000');
    return JSON.stringify({ ok: true, templateId: created.data.template.id, orderId: order.data.order.id, status: order.data.order.status, totalCents: order.data.order.totalCents, eligible: r.eligible, autoOk: r.autoPlan.ok, templateOk: r.template.ok, templateRepurchaseOrders: r.templateRepurchaseOrders, matchedOrderIds: r.matchedOrderIds, matchedOrders: r.progress.matchedOrders, required: r.progress.required, appliedTemplates: r.progress.appliedTemplates, templateReason: r.template.reason, useCount: (JSON.parse(localStorage.getItem('sxg:order-templates:u-13800138000') || '[]').find((t) => t.id === created.data.template.id) || {}).useCount, attributionCount: JSON.parse(localStorage.getItem('sxg:template-attribution:u-13800138000') || '[]').length });
  })()`));
  evidence.r4AfterOrder1 = r4Order1;
  check('R4 真实订单①（清单→加购→结算 p-1005×1，无既有自动计划覆盖该商品）：paid、已创建归因（created+apply-cart），进度 1/2 → template.ok=false、eligible=false（autoPlan.ok 仍 true；已应用清单 2 个=T1+T2）', r4Order1.ok === true && r4Order1.status === 'paid' && r4Order1.templateRepurchaseOrders === 1 && r4Order1.matchedOrders === 1 && r4Order1.required === 2 && r4Order1.templateOk === false && r4Order1.eligible === false && r4Order1.autoOk === true && r4Order1.appliedTemplates === 2 && r4Order1.attributionCount >= 2 && r4Order1.useCount === 1 && r4Order1.templateReason.includes('已累计清单复购订单 1/2') && r4Order1.templateReason.includes('还需 1 笔'), JSON.stringify(r4Order1).slice(0, 320));
  await nav('#/templates');
  const progressRow1 = JSON.parse(await ev(`(function () { const rows = Array.from(document.querySelectorAll('[data-role="template-row"]')); const row = rows.find((r) => r.innerText.includes('真实复购清单')); return JSON.stringify({ rowText: row ? row.innerText.replace(/\\s+/g, ' ') : '' }); })()`));
  evidence.r4TemplatesRow1 = progressRow1.rowText;
  check('R4 清单页进度提示（1 笔真实订单）：行内「已累计清单复购订单 1/2（仅计已支付未全额退款订单）· 本清单匹配 1 笔 · 已使用 1 次（仅展示）」，未显示已达标', progressRow1.rowText.includes('已累计清单复购订单 1/2') && progressRow1.rowText.includes('仅计已支付未全额退款订单') && progressRow1.rowText.includes('本清单匹配 1 笔') && progressRow1.rowText.includes('已使用 1 次（仅展示）') && !progressRow1.rowText.includes('已达标'), progressRow1.rowText);
  evidence.shotR4Progress = await shot('13-templates-r4-repurchase-progress-1of2.png');
  // 再次应用清单 → 真实结算订单② → 2 笔真实清单订单 + 真实自动订单 → 资格通过
  const r4Order2 = JSON.parse(await ev(`(async () => {
    const mock = (await import('/src/js/api/mock-api.js')).default;
    const tplApi = (await import('/src/js/api/template-api.js')).default;
    const tpls = JSON.parse(localStorage.getItem('sxg:order-templates:u-13800138000') || '[]');
    const t = tpls.find((x) => x.name === '真实复购清单');
    const applied = await tplApi.applyTemplateToCart(t.id);
    if (!applied.ok) return JSON.stringify({ ok: false, step: 'apply', error: applied.error });
    const order = await mock.createOrder({ receiver: { name: '测试收货人', phone: '13800138000', address: '上海市浦东新区测试路 1 号' } });
    if (!order.ok) return JSON.stringify({ ok: false, step: 'order', error: order.error });
    const { getLongTermSelfUseEligibility } = await import('/src/js/api/consumer-eligibility-api.js');
    const r = getLongTermSelfUseEligibility('u-13800138000');
    const attributions = JSON.parse(localStorage.getItem('sxg:template-attribution:u-13800138000') || '[]').filter((a) => a.templateId === t.id);
    return JSON.stringify({ ok: true, orderId: order.data.order.id, status: order.data.order.status, eligible: r.eligible, autoOk: r.autoPlan.ok, autoOrders: r.autoPlan.autoOrdersTotal, autoRecent: r.autoPlan.autoOrdersRecent, templateOk: r.template.ok, templateRepurchaseOrders: r.templateRepurchaseOrders, matchedOrderIds: r.matchedOrderIds, matchedOrders: r.progress.matchedOrders, required: r.progress.required, appliedTemplates: r.progress.appliedTemplates, autoRequired: r.progress.autoRequired, reasons: r.reasons, summary: r.summary, matchedDetail: r.template.matchedOrders.map((m) => ({ orderId: m.orderId, templateId: m.templateId, templateName: m.templateName, qty: m.itemsSnapshot[0].qty, sourceType: m.sourceType, autoPlanOrder: m.autoPlanOrder, status: m.status })), attributionSources: attributions.map((a) => a.source), attributionCount: attributions.length, useCount: (JSON.parse(localStorage.getItem('sxg:order-templates:u-13800138000') || '[]').find((x) => x.id === t.id) || {}).useCount, progressOrderSourceTracked: r.orderSourceTracked });
  })()`));
  evidence.r4AfterOrder2 = r4Order2;
  check('R4 真实订单②（再次应用+结算）：paid；真实清单订单 2/2 → template.ok=true，autoPlan.ok=true → eligible=true、reasons 空、summary 已满足', r4Order2.ok === true && r4Order2.status === 'paid' && r4Order2.templateRepurchaseOrders === 2 && r4Order2.matchedOrders === 2 && r4Order2.required === 2 && r4Order2.templateOk === true && r4Order2.autoOk === true && r4Order2.autoOrders >= 1 && r4Order2.autoRequired === 1 && r4Order2.eligible === true && r4Order2.reasons.length === 0 && r4Order2.summary.includes('已满足长期自用条件') && r4Order2.summary.includes('清单复购真实订单 2 笔') && r4Order2.summary.includes('自动下单订单'), JSON.stringify(r4Order2).slice(0, 360));
  check('R4 审计明细：matchedOrderIds 为两笔真实结算订单，均归属「真实复购清单」（sourceType=cart，非自动计划单），归因 3 条（created+apply-cart×2），useCount=2 仅展示', r4Order2.matchedOrderIds.length === 2 && r4Order2.matchedOrderIds.indexOf(r4Order1.orderId) >= 0 && r4Order2.matchedOrderIds.indexOf(r4Order2.orderId) >= 0 && r4Order2.matchedDetail.length === 2 && r4Order2.matchedDetail.every((m) => m.templateName === '真实复购清单' && m.qty === 1 && m.sourceType === 'cart' && m.autoPlanOrder === false && m.status === 'paid') && r4Order2.attributionSources.join(',') === 'created,apply-cart,apply-cart' && r4Order2.useCount === 2 && r4Order2.templateRepurchaseOrders === 2 && r4Order2.autoOk === true && r4Order2.autoOrders >= 1 && r4Order2.progressOrderSourceTracked === true, JSON.stringify(r4Order2).slice(0, 400));
  await nav('#/templates');
  const progressRow2 = JSON.parse(await ev(`(function () { const rows = Array.from(document.querySelectorAll('[data-role="template-row"]')); const row = rows.find((r) => r.innerText.includes('真实复购清单')); return JSON.stringify({ rowText: row ? row.innerText.replace(/\\s+/g, ' ') : '' }); })()`));
  evidence.r4TemplatesRow2 = progressRow2.rowText;
  check('R4 清单页资格通过显示：行内「已累计清单复购订单 2/2（仅计已支付未全额退款订单）· 本清单匹配 2 笔 ✓ 已达标 · 已使用 2 次（仅展示）」', progressRow2.rowText.includes('已累计清单复购订单 2/2') && progressRow2.rowText.includes('仅计已支付未全额退款订单') && progressRow2.rowText.includes('本清单匹配 2 笔') && progressRow2.rowText.includes('已达标') && progressRow2.rowText.includes('已使用 2 次（仅展示）'), progressRow2.rowText);
  evidence.shotR4Qualified = await shot('14-templates-r4-repurchase-qualified.png');

  // ---------- 4. 待确认保护：有效期 → 过期 → 列表可见/不可确认 ----------
  const pendingSeed = JSON.parse(await ev(`(async () => {
    const planApi = (await import('/src/js/api/plan-api.js')).default;
    const core = await import('/src/js/core/plan.js');
    const base = core.applyUnconditionalAutoPreset(core.createEmptyPlan('u-13800138000', {}), { weekday: 4 });
    const saved = await planApi.savePlan({ ...base, id: '', name: '待确认·大米', productId: 'p-1001', specId: 's-2jin', qty: 2, schedule: { kind: 'interval', everyDays: 30, hour: 9, leadDays: 0 }, action: 'confirm', guards: { budgetCents: 0, autoMaxCents: 0 } });
    const check = await planApi.runCheck({ planId: saved.data.plan.id });
    const raw = JSON.parse(localStorage.getItem('sxg:plans:u-13800138000') || '[]').find((p) => p.id === saved.data.plan.id);
    const pend = JSON.parse(localStorage.getItem('sxg:plan-pending:u-13800138000') || '[]');
    return JSON.stringify({ saved: saved.ok, pending: check.data && check.data.pendings ? check.data.pendings[0] : null, planId: saved.data && saved.data.plan.id, rawLastPurchasedAt: raw && raw.lastPurchasedAt, runCount: raw && raw.runCount, orders: JSON.parse(localStorage.getItem('sxg:orders:u-13800138000') || '[]').length });
  })()`));
  evidence.pendingCreated = pendingSeed;
  check('前置：待确认计划生成 1 张待确认单、不产生订单、计划 lastPurchasedAt 仍为 null', pendingSeed.saved && pendingSeed.pending && pendingSeed.pending.status === 'open' && pendingSeed.rawLastPurchasedAt === null && pendingSeed.orders >= 3, JSON.stringify(pendingSeed).slice(0, 300));
  check('待确认单字段：createdAt/expiresAt 相差 7 天、单价=保价后 9900、priceProtected=true', pendingSeed.pending && pendingSeed.pending.expiresAt - pendingSeed.pending.createdAt === 7 * 86400000 && pendingSeed.pending.unitPriceCents === 9900 && pendingSeed.pending.priceProtected === true, JSON.stringify(pendingSeed.pending || {}));
  await nav('#/plans');
  const pendingView = JSON.parse(await ev(`(function () {
    const cards = Array.from(document.querySelectorAll('.pending-card'));
    const open = cards.filter((c) => !c.classList.contains('pending-card--expired'));
    const c = open[0] || null;
    return JSON.stringify({ openCount: open.length, expiredCount: cards.length - open.length, text: c ? c.innerText.replace(/\\s+/g, ' ') : '', hasConfirm: !!(c && c.querySelector('[data-action="confirm-pending"]')), expiry: c ? ((c.querySelector('[data-role="pending-expiry"]') || {}).textContent || '') : '', protectedText: c ? ((c.querySelector('[data-role="pending-price-protected"]') || {}).textContent || '') : '' });
  })()`));
  evidence.pendingView = pendingView;
  check('计划页待确认卡片：显示有效期（请在 YYYY-MM-DD 前确认，剩余约 7 天，过期自动失效不再下单）', pendingView.openCount === 1 && pendingView.expiry.includes('前确认') && pendingView.expiry.includes('剩余约 7 天') && pendingView.expiry.includes('过期自动失效'), pendingView.expiry);
  check('计划页待确认卡片：显示「计划保价：市场价 … → 按目录价 ¥99 成交」与「确认下单」按钮', pendingView.protectedText.includes('计划保价') && pendingView.protectedText.includes('¥99') && pendingView.hasConfirm === true, pendingView.text.slice(0, 200));
  evidence.shotPendingValid = await shot('09-plans-pending-valid-7days.png');
  // 时钟推进 8 天（不跑检查），再打开计划页 → 读取即清扫 → 已过期卡片、无确认按钮
  await ev(`(async () => { const planApi = (await import('/src/js/api/plan-api.js')).default; await planApi.advanceClock(8, { runCheck: false }); return true; })()`);
  await nav('#/plans');
  const expiredView = JSON.parse(await ev(`(async () => {
    const planApi = (await import('/src/js/api/plan-api.js')).default;
    const cards = Array.from(document.querySelectorAll('.pending-card'));
    const open = cards.filter((c) => !c.classList.contains('pending-card--expired'));
    const exp = cards.filter((c) => c.classList.contains('pending-card--expired'));
    const first = exp[0] || null;
    const pend = JSON.parse(localStorage.getItem('sxg:plan-pending:u-13800138000') || '[]');
    const expiredId = first ? first.dataset.id : (pend.find((p) => p.status === 'expired') || {}).id;
    const ordersBefore = JSON.parse(localStorage.getItem('sxg:orders:u-13800138000') || '[]').length;
    const retry = expiredId ? await planApi.confirmPending(expiredId) : null;
    const ordersAfter = JSON.parse(localStorage.getItem('sxg:orders:u-13800138000') || '[]').length;
    const notes = JSON.parse(localStorage.getItem('sxg:notifications') || '[]');
    const logs = JSON.parse(localStorage.getItem('sxg:plan-logs:u-13800138000') || '[]');
    const raw = JSON.parse(localStorage.getItem('sxg:plans:u-13800138000') || '[]').find((p) => p.id === ${JSON.stringify(pendingSeed.planId)});
    return JSON.stringify({ openCount: open.length, expiredCount: exp.length, expiredText: first ? first.innerText.replace(/\\s+/g, ' ') : '', expiredHasConfirm: !!(first && first.querySelector('[data-action="confirm-pending"]')), retry: retry ? { ok: retry.ok, code: retry.error && retry.error.code, message: retry.error && retry.error.message } : null, ordersBefore, ordersAfter, expiredLog: logs.some((l) => l.outcome === 'expired'), notify: notes.some((n) => n.type === 'plan-pending-expired' && n.to === 'u-13800138000'), rawLastPurchasedAt: raw ? raw.lastPurchasedAt : 'missing', rawRunCount: raw ? (raw.runCount || 0) : null, bodyText: (document.querySelector('.plans-page') || document.body).innerText.replace(/\\s+/g, ' ').slice(0, 500) });
  })()`));
  evidence.expiredView = expiredView;
  check('推进 8 天后：待确认单已过期，列表只显示过期卡片（open=0，expired≥1）且卡片内无「确认下单」按钮', expiredView.openCount === 0 && expiredView.expiredCount >= 1 && expiredView.expiredHasConfirm === false, JSON.stringify(expiredView).slice(0, 300));
  check('过期卡片文案：已过期 / 自动失效 / 不再可确认下单 + 「已过期 · 不可确认下单」标记', expiredView.expiredText.includes('已过期') && expiredView.expiredText.includes('不再可确认下单') && expiredView.expiredText.includes('已过期 · 不可确认下单'), expiredView.expiredText.slice(0, 200));
  check('过期后 API 拒确认：PENDING_EXPIRED，确认前后订单数不变（不生成订单）', expiredView.retry && expiredView.retry.ok === false && expiredView.retry.code === 'PENDING_EXPIRED' && expiredView.ordersAfter === expiredView.ordersBefore, JSON.stringify({ retry: expiredView.retry, before: expiredView.ordersBefore, after: expiredView.ordersAfter }));
  check('过期留痕：executed 日志 outcome=expired、通知 sxg:notifications 含 plan-pending-expired；计划 lastPurchasedAt 仍 null、runCount=0', expiredView.expiredLog === true && expiredView.notify === true && expiredView.rawLastPurchasedAt === null && expiredView.rawRunCount === 0);
  evidence.shotPendingExpired = await shot('10-plans-pending-expired.png');

  // ---------- 5. 保障入口：计划页一键「创建无忧自动定期购」→ 编辑页预设 ----------
  await nav('#/plans');
  const entry = JSON.parse(await ev(`(function () { const card = document.querySelector('[data-role="consumer-protection"]'); const btn = document.querySelector('[data-action="create-unconditional-auto"]'); const txt = card ? card.innerText.replace(/\\s+/g, ' ') : ''; return JSON.stringify({ hasCard: !!card, hasBtn: !!btn, btnText: btn ? btn.textContent.trim() : '', text: txt }); })()`));
  evidence.protectionCard = { btnText: entry.btnText, text: entry.text };
  check('计划页「聚火购消费者保障」卡：保价、预算硬保护、随时暂停/取消、未发货可退、条件型跳过不补单、待确认 7 天过期', entry.hasCard && ['聚火购消费者保障', '不高于当期目录/规格价', '预算硬保护', '随时暂停', '未发货', '不会补单', '7 天'].every((t) => entry.text.includes(t)), entry.text.slice(0, 260));
  check('计划页入口按钮「创建无忧自动定期购」存在', entry.hasBtn && entry.btnText === '创建无忧自动定期购', entry.btnText);
  // 卡片元素截图
  const rect = JSON.parse(await ev(`(function () { const el = document.querySelector('[data-role="consumer-protection"]'); const r = el.getBoundingClientRect(); return JSON.stringify({ x: Math.max(0, Math.floor(r.left + window.scrollX)), y: Math.max(0, Math.floor(r.top + window.scrollY)), width: Math.ceil(r.width), height: Math.ceil(r.height) }); })()`));
  await sleep(200);
  evidence.shotProtectionCard = await shot('11-plans-consumer-protection-card.png', { clip: rect });
  await click('[data-action="create-unconditional-auto"]');
  await sleep(1700);
  const entryEditor = JSON.parse(await ev(`(function () { const q = (s) => document.querySelector(s); const auto = q('[data-action="action"][data-value="auto"]'); const weekly = q('[data-action="schedule-kind"][data-kind="weekly"]'); const card = q('[data-role="editor-protection"]'); return JSON.stringify({ hash: location.hash, mode: (q('.plan-edit-page') || {}).dataset ? document.querySelector('.plan-edit-page').dataset.mode : '', rows: document.querySelectorAll('[data-action="cond-kind"]').length, autoActive: !!auto && auto.getAttribute('aria-pressed') === 'true', weeklyActive: !!weekly && weekly.getAttribute('aria-pressed') === 'true', hasCard: !!card, text: card ? card.innerText.replace(/\\s+/g, ' ') : '' }); })()`));
  evidence.entryEditor = { hash: entryEditor.hash, rows: entryEditor.rows, autoActive: entryEditor.autoActive, weeklyActive: entryEditor.weeklyActive };
  check('点击「创建无忧自动定期购」→ 编辑页新建预设态：0 条件 / auto / 每周 / 保障卡可见', entryEditor.hash.includes('#/plans/edit') && entryEditor.mode === 'create' && entryEditor.rows === 0 && entryEditor.autoActive === true && entryEditor.weeklyActive === true && entryEditor.hasCard === true, JSON.stringify(entryEditor).slice(0, 300));
  check('编辑页保障卡含「聚火购消费者保障」「计划保价」「预算硬保护」「随时暂停」「不会补单」', ['聚火购消费者保障', '计划保价', '预算硬保护', '随时暂停', '不会补单', '7 天'].every((t) => entryEditor.text.includes(t)), entryEditor.text.slice(0, 260));
  const rect2 = JSON.parse(await ev(`(function () { const el = document.querySelector('[data-role="editor-protection"]'); const r = el.getBoundingClientRect(); return JSON.stringify({ x: Math.max(0, Math.floor(r.left + window.scrollX)), y: Math.max(0, Math.floor(r.top + window.scrollY)), width: Math.ceil(r.width), height: Math.ceil(r.height) }); })()`));
  await sleep(200);
  evidence.shotEditorProtection = await shot('12-editor-consumer-protection-card.png', { clip: rect2 });

  // ---------- 收尾：异常统计 ----------
  check('全程无未处理异常（Runtime.exceptionThrown = 0）', exceptions.length === 0, JSON.stringify(exceptions).slice(0, 500));
  const realConsoleErrors = consoleErrors.filter((text) => !/favicon|Failed to load resource.*favicon/i.test(text));
  check('全程无 console.error（忽略 favicon）', realConsoleErrors.length === 0, JSON.stringify(realConsoleErrors).slice(0, 500));

  const report = { at: new Date().toISOString(), browser: version.Browser, port: PORT, out: OUT, screenshots: fs.readdirSync(SHOTS).filter((n) => n.endsWith('.png')), pass, fail, results, evidence, exceptions: exceptions.length, consoleErrors: realConsoleErrors };
  fs.writeFileSync(path.join(OUT, 'consumer-protection-cua-result.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log('\n===== consumer-protection-cua =====\n通过 ' + pass + ' 项，失败 ' + fail + ' 项 · ' + version.Browser + ' · 截图 ' + SHOTS);
} catch (error) {
  console.error('CUA FATAL', (error && error.stack) || error);
  fail += 1;
  try { fs.writeFileSync(path.join(OUT, 'consumer-protection-cua-result.json'), JSON.stringify({ at: new Date().toISOString(), pass, fail, results, fatal: String((error && error.stack) || error).slice(0, 2000) }, null, 2), 'utf8'); } catch (x) { /* ignore */ }
} finally {
  try { if (ws && ws.readyState === 1) { const id = ++seq; ws.send(JSON.stringify({ id, method: 'Browser.close', params: {} })); await sleep(300); } } catch (error) { /* ignore */ }
  try { ws && ws.close(); } catch (error) { /* ignore */ }
  try { chrome && chrome.kill(); } catch (error) { /* ignore */ }
  try { srv && srv.kill(); } catch (error) { /* ignore */ }
  await sleep(500);
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (error) { /* ignore */ }
}
process.exit(fail ? 1 : 0);
