#!/usr/bin/env node
/**
 * 运筹节拍 · 影子计划看板 · 真实 Chrome 走查（headless + CDP，独立端口 5197 / CDP 9397，新 profile）
 * 用法：node tools/cadence-cua.mjs [--port 5197] [--cdp 9397] [--out <dir>]
 * 验收：真实登录种子账号 → #/cadence 渲染 → 空业务数据（演示预测）→ 槽/释放/配额/trace → 切参数重算
 *       （峰均比/CV/基线/backlog 变化）→ 刷新预览 → 锁定仅记录 toast 且只写 sxg:cadence:last →
 *       注入真实订单/计划/清单/企业需求后只读纳入且业务键不变 → 390 移动端无横向溢出。
 * 截图与结果 JSON 写入 --out（默认 artifacts dingqigou-20261224-cadence-engine）。
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const arg = (name, fallback) => { const i = process.argv.indexOf('--' + name); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
const PORT = Number(arg('port', '5197'));
const CDP = Number(arg('cdp', '9397'));
const OUT = path.resolve(arg('out', 'C:/shuangxiugou/.dsh/artifacts/dingqigou-20261224-cadence-engine'));
const SHOTS = path.join(OUT, 'screenshots');
fs.mkdirSync(SHOTS, { recursive: true });
const PROFILE = path.join(OUT, '.chrome-profile-' + Date.now());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHROME = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].filter(Boolean).find((p) => fs.existsSync(p));
let srv = null; let chrome = null; let ws = null; let seq = 0; const pendingRpc = new Map();
const results = []; let pass = 0; let fail = 0; const evidence = {}; const measurements = {}; const screenshots = [];
function check(name, cond, detail = '') {
  const ok = Boolean(cond);
  if (ok) { pass += 1; console.log('✓ ' + name); } else { fail += 1; console.log('✗ ' + name + (detail ? '  → ' + String(detail).slice(0, 600) : '')); }
  results.push({ name, ok, detail: ok ? '' : String(detail).slice(0, 1000) });
}
let fatal = null;

try {
  if (!CHROME) throw new Error('未找到 Chrome/Edge');
  const occupied = await fetch('http://127.0.0.1:' + PORT + '/').then(() => true).catch(() => false);
  if (occupied) throw new Error('端口 ' + PORT + ' 已被占用，请用 --port/--cdp 指定独立端口');
  srv = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore', windowsHide: true });
  const base = 'http://127.0.0.1:' + PORT;
  let up = false;
  for (let i = 0; i < 90 && !up; i += 1) { await sleep(200); try { up = (await fetch(base + '/')).ok; } catch (error) { /* retry */ } }
  if (!up) throw new Error('server not ready on ' + PORT);
  // 新鲜度闸门：实际服务的三个新模块与磁盘完全一致；服务端路由常量包含 cadence 且保留既有路由
  for (const rel of ['src/js/core/cadence-engine.js', 'src/js/api/cadence-api.js', 'src/js/pages/cadence.js', 'src/styles/pages-cadence.css']) {
    const served = await (await fetch(base + '/' + rel)).text();
    const disk = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    check('新鲜度：端口 ' + PORT + ' 服务的 ' + rel + ' 与磁盘一致', served === disk, 'served ' + served.length + ' / disk ' + disk.length);
  }
  const servedConstants = await (await fetch(base + '/src/js/core/constants.js')).text();
  const servedMain = await (await fetch(base + '/src/js/main.js')).text();
  check('服务端 constants 含 cadence 路由且保留既有路由', servedConstants.includes("name: 'cadence'") && servedConstants.includes("name: 'costSupervision'") && servedConstants.includes("name: 'fulfillment'") && servedConstants.includes("name: 'channel'"));
  check('服务端 main.js 含 cadence loader 且保留既有 loader', servedMain.includes("cadence: () => import('./pages/cadence.js')") && servedMain.includes("costSupervision: () => import('./pages/cost-supervision.js')") && servedMain.includes("fulfillment: () => import('./pages/fulfillment.js')"));

  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--disable-extensions', '--disable-background-networking', '--user-data-dir=' + PROFILE, '--remote-debugging-port=' + CDP, '--window-size=1280,1500', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  let version = null;
  for (let i = 0; i < 100 && !version; i += 1) { await sleep(250); try { version = await (await fetch('http://127.0.0.1:' + CDP + '/json/version')).json(); } catch (error) { /* retry */ } }
  if (!version) throw new Error('chrome cdp not ready on ' + CDP);
  evidence.browser = version.Browser;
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
  const desktopMetrics = { width: 1280, height: 1500, deviceScaleFactor: 1, mobile: false };
  await send('Emulation.setDeviceMetricsOverride', desktopMetrics, sid);
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true }, sid);
    if (r.exceptionDetails) throw new Error('evaluate: ' + JSON.stringify(r.exceptionDetails.exception || r.exceptionDetails).slice(0, 1200));
    return r.result ? r.result.value : undefined;
  };
  const waitFor = async (expr, timeoutMs = 8000, label = '') => {
    const start = Date.now(); let value = false;
    while (Date.now() - start < timeoutMs) {
      try { value = await ev(expr); if (value) return value; } catch (error) { /* retry */ }
      await sleep(120);
    }
    throw new Error('waitFor timeout ' + (label || expr));
  };
  const nav = async (hash) => {
    await send('Page.navigate', { url: base + '/?r=' + Date.now() + hash }, sid);
    for (let i = 0; i < 120; i += 1) { await sleep(100); if (await ev('document.readyState') === 'complete') break; }
    await sleep(750);
  };
  const shot = async (name) => {
    const png = await send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false }, sid);
    const file = path.join(SHOTS, name);
    fs.writeFileSync(file, Buffer.from(png.data, 'base64'));
    screenshots.push(name);
    return file;
  };
  const scrollToEl = async (selector) => {
    const info = await ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const y = Math.max(0, el.getBoundingClientRect().top + window.scrollY - 16); window.scrollTo(0, y); return { y: window.scrollY, top: el.getBoundingClientRect().top }; })()`);
    await sleep(280);
    return info;
  };
  const scrollTop = async () => { await ev('window.scrollTo(0, 0)'); await sleep(200); };
  const setParam = async (param, value) => {
    await ev(`(() => { const el = document.querySelector('[data-param="${param}"]'); if (!el) return false; el.value = ${JSON.stringify(String(value))}; el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await sleep(200);
  };
  const readState = async () => JSON.parse(await ev(`(() => {
    const root = document.querySelector('[data-role="cadence-page"]');
    const get = (k) => { const el = document.querySelector('[data-metric="' + k + '"]'); return el ? el.textContent.replace(/\\s+/g, ' ').trim() : null; };
    const chip = (role) => { const el = document.querySelector('[data-role="' + role + '"] .cadence-chip__value'); return el ? el.textContent.trim() : null; };
    const details = Array.from(document.querySelectorAll('.cadence-details')).map((d) => ({ role: d.getAttribute('data-role') || '', open: d.open }));
    const pageEl = document.querySelector('[data-role="cadence-page"]');
    return JSON.stringify({
      state: root ? root.dataset.state : null, planId: root ? root.dataset.planId : null,
      slotCount: root ? root.dataset.slotCount : null, releaseCount: root ? root.dataset.releaseCount : null,
      backlogCount: root ? root.dataset.backlogCount : null, capacityPerSlot: root ? root.dataset.capacityPerSlot : null,
      horizonSlots: root ? root.dataset.horizonSlots : null, lastSnapshotId: root ? root.dataset.lastSnapshotId || null : null,
      metrics: { peakToMean: get('peakToMean'), baselinePeakToMean: get('baselinePeakToMean'), periodCV: get('periodCV'), baselinePeriodCV: get('baselinePeriodCV'), committedFillRate: get('committedFillRate'), backlogQty: get('backlogQty'), mergeRate: get('mergeRate'), jainFairness: get('jainFairness'), belowBaselineRatio: get('belowBaselineRatio'), avgSlotUtilization: get('avgSlotUtilization'), avgDelaySlots: get('avgDelaySlots'), maxDelaySlots: get('maxDelaySlots'), releaseCount: get('releaseCount') },
      chips: { orders: chip('cadence-count-orders'), plans: chip('cadence-count-plans'), templates: chip('cadence-count-templates'), enterprise: chip('cadence-count-enterprise'), demo: chip('cadence-count-demo'), commit: chip('cadence-count-commit') },
      slotRows: document.querySelectorAll('[data-role="cadence-slot-row"]').length,
      releaseRows: document.querySelectorAll('[data-role="cadence-release-row"]').length,
      backlogRows: document.querySelectorAll('[data-role="cadence-backlog-row"]').length,
      exceptionRows: document.querySelectorAll('[data-role="cadence-exception-row"]').length,
      quotaRows: document.querySelectorAll('[data-role="cadence-quota-row"]').length,
      traceRows: document.querySelectorAll('[data-role="cadence-trace-row"]').length,
      innerWidth: window.innerWidth,
      docScrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      pageRectWidth: pageEl ? Math.round(pageEl.getBoundingClientRect().width * 100) / 100 : null,
      pageRectRight: pageEl ? Math.round(pageEl.getBoundingClientRect().right * 100) / 100 : null,
      details,
      statusText: (document.querySelector('[data-role="cadence-status"]') || {}).textContent || '',
      lastLockText: (document.querySelector('[data-role="cadence-last-lock"]') || {}).textContent || '',
      banner: (document.querySelector('[data-role="cadence-banner"]') || {}).textContent || '',
    });
  })()`));
  const textOf = (selector) => ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return el ? el.innerText.replace(/\\s+/g, ' ').trim() : ''; })()`);
  const waitToast = async (pattern, timeoutMs = 4000) => {
    const start = Date.now(); let text = '';
    while (Date.now() - start < timeoutMs) {
      text = await ev(`(() => { const el = document.querySelector('[data-role="toast"]'); return el ? el.innerText.replace(/\\s+/g, ' ').trim() : ''; })()`);
      if (text && new RegExp(pattern).test(text)) return text;
      await sleep(100);
    }
    return text;
  };

  /* ---------- 0. 种子化 + 登录 + 清空本测试 profile 的业务数据（空真实数据场景） ---------- */
  await nav('#/login');
  const setup = JSON.parse(await ev(`(async () => {
    const mock = (await import('/src/js/api/mock-api.js')).default;
    const seed = mock.bootstrap();
    const login = await mock.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: true });
    const removed = [];
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const k = localStorage.key(i);
      if (k && (k.startsWith('sxg:orders:') || k.startsWith('sxg:plans:') || k.startsWith('sxg:order-templates:') || k === 'sxg:demands' || k.startsWith('sxg:cadence:'))) { localStorage.removeItem(k); removed.push(k); }
    }
    return JSON.stringify({ seeded: Boolean(seed && seed.seeded), login: login.ok, products: (JSON.parse(localStorage.getItem('sxg:products') || '[]') || []).length, removed: removed.length, session: Boolean(localStorage.getItem('sxg:session')) });
  })()`));
  evidence.setup = setup;
  check('前置：种子目录就绪 + 种子买家登录 + 清空测试 profile 业务数据', setup.login === true && setup.products >= 20 && setup.session === true, JSON.stringify(setup));

  await nav('#/cadence');
  await waitFor(`(() => { const r = document.querySelector('[data-role="cadence-page"]'); return r && r.dataset.state === 'ready'; })()`, 10000, 'cadence page ready');
  await sleep(300);
  const initial = await readState();
  measurements.initial = initial;
  const initialText = await ev('document.body.innerText');
  evidence.banner = initial.banner;
  check('看板真实渲染：root.state=ready 且 hash 留在 #/cadence', initial.state === 'ready' && (await ev('location.hash')).includes('/cadence'), JSON.stringify({ state: initial.state, hash: await ev('location.hash') }));
  check('强制横幅文案完整可见', initial.banner.includes('运筹节拍引擎 CadenceQuota v1 · 影子模式：仅生成排产/释放建议，不自动改订单、不扣款、不延迟已付款/已确认承诺；容量为演示假设'));
  check('页面含标题/两个按钮/四个参数控件', initialText.includes('运筹节拍 · 影子计划') && initialText.includes('刷新预览') && initialText.includes('锁定本版建议（仅记录，不下单）') && (await ev(`document.querySelectorAll('[data-param]').length`)) === 4);
  check('空业务数据场景：真实订单/计划/清单/企业计数均为 0，演示预测=24', initial.chips.orders === '0' && initial.chips.plans === '0' && initial.chips.templates === '0' && initial.chips.enterprise === '0' && initial.chips.demo === '24', JSON.stringify(initial.chips));
  check('空业务数据场景：8 槽 / 48 条释放建议 / 0 条 backlog', initial.slotCount === '8' && initial.releaseCount === '48' && initial.backlogCount === '0' && initial.slotRows === 8 && initial.releaseRows === 48 && initial.backlogRows === 0, JSON.stringify({ slotCount: initial.slotCount, releaseCount: initial.releaseCount, backlogCount: initial.backlogCount, releaseRows: initial.releaseRows, backlogRows: initial.backlogRows }));
  check('初始指标：平滑前后峰均比 8.00 → 1.07，CV 2.646 → 0.067', initial.metrics.baselinePeakToMean === '8.00' && initial.metrics.peakToMean === '1.07' && initial.metrics.periodCV === '0.067' && initial.metrics.baselinePeriodCV === '2.646', JSON.stringify(initial.metrics));
  check('初始指标：硬承诺满足率无硬承诺显示「—/不适用」，不报假 0%', initial.metrics.committedFillRate === '—/不适用', initial.metrics.committedFillRate);
  check('初始指标：backlog=0、合批率=100.0%、公平=1.000、低于基线=100.0%', initial.metrics.backlogQty === '0' && initial.metrics.mergeRate === '100.0%' && initial.metrics.jainFairness === '1.000' && initial.metrics.belowBaselineRatio === '100.0%', JSON.stringify(initial.metrics));
  check('初始指标卡数字无 NaN/undefined/[object Object]', !/NaN|undefined|\[object Object\]/.test(JSON.stringify(initial.metrics)) && !/NaN|undefined|\[object Object\]/.test(JSON.stringify(initial.chips)));
  check('1280 宽度无横向页面溢出', initial.innerWidth === 1280 && initial.docScrollWidth <= initial.innerWidth + 1 && initial.pageRectRight <= initial.innerWidth + 1, JSON.stringify({ innerWidth: initial.innerWidth, docScrollWidth: initial.docScrollWidth, pageRight: initial.pageRectRight }));
  check('初始状态控件与数据集：horizonSlots=8 / capacityPerSlot=32', initial.horizonSlots === '8' && initial.capacityPerSlot === '32');
  check('初始 planId 稳定格式（cq1-xxxxxxxx）', /^cq1-[0-9a-f]{8}$/.test(initial.planId || ''), initial.planId);
  await scrollTop();
  await shot('01-board-empty-top-1280.png');

  /* ---------- 1. 周期槽 / 释放建议 / 配额 / trace 展开 ---------- */
  await scrollToEl('[data-role="cadence-slots"]');
  await shot('02-slots-1280.png');
  const slotTableText = await textOf('[data-role="cadence-slots"]');
  check('周期槽表包含 6 列表头与冻结/开放状态', ['槽', '时间区间', '容量（投入单位）', '已分配（投入）', '利用率', '状态'].every((t) => slotTableText.includes(t)) && slotTableText.includes('开放'), slotTableText.slice(0, 220));
  await scrollToEl('[data-role="cadence-releases"]');
  await shot('03-releases-1280.png');
  const releaseTableText = await textOf('[data-role="cadence-releases"]');
  check('释放建议表可见：商品规格/数量/来源/合批/建议释放/origin', releaseTableText.includes('建议释放') && releaseTableText.includes('origin：cadence-engine') && releaseTableText.includes('条来源') && releaseTableText.includes('合批'), releaseTableText.slice(0, 300));
  const backlogEmptyText = await textOf('[data-role="cadence-backlog"]');
  check('空 backlog 状态有明确中文提示', backlogEmptyText.includes('无积压 / 欠单'), backlogEmptyText.slice(0, 160));

  await ev(`(() => { document.querySelectorAll('.cadence-details').forEach((d) => { d.open = true; }); return true; })()`);
  await sleep(250);
  const expanded = await readState();
  measurements.expanded = { quotaRows: expanded.quotaRows, traceRows: expanded.traceRows, exceptionRows: expanded.exceptionRows };
  check('展开 details 后配额行=24、trace 行>0、异常/告警表有行或空状态', expanded.quotaRows === 24 && expanded.traceRows > 0 && expanded.details.every((d) => d.open), JSON.stringify({ quotaRows: expanded.quotaRows, traceRows: expanded.traceRows }));
  await scrollToEl('[data-role="cadence-quotas-details"]');
  await shot('04-quotas-1280.png');
  const quotasText = await textOf('[data-role="cadence-quotas-details"]');
  check('配额明细展示基础配额/结转入/结转出/每槽令牌与公式说明', ['基础配额', '结转入', '结转出', '每槽令牌', 'floor'].every((t) => quotasText.includes(t)), quotasText.slice(0, 240));
  await ev(`(() => { const q = document.querySelector('[data-role="cadence-quotas-details"]'); const t = document.querySelector('[data-role="cadence-trace"]'); if (q) q.open = false; if (t) t.open = true; return true; })()`);
  await sleep(200);
  await scrollToEl('[data-role="cadence-trace"]');
  await shot('05-trace-1280.png');
  const traceText = await textOf('[data-role="cadence-trace"]');
  check('trace 与算法说明可见：硬承诺优先/低负载/合批/良率/边界', ['硬承诺最早可行槽优先', '软需求低负载可行槽分配', '同 SKU 同配额周期有界合批', '良品率', '启发式非全局最优', '本版不执行下单或生产写入'].every((t) => traceText.includes(t)), traceText.slice(0, 280));

  /* ---------- 2. 调参重算：先 4 槽看基线变化，再 8 槽 + 每槽容量 16 看 backlog/峰均比/CV 变化 ---------- */
  await setParam('horizonSlots', 4);
  await waitFor(`(() => { const r = document.querySelector('[data-role="cadence-page"]'); return r && r.dataset.horizonSlots === '4' && r.dataset.state === 'ready'; })()`, 5000, 'horizon 4 recompute');
  const h4 = await readState();
  measurements.horizon4 = h4.metrics;
  check('切到 4 槽重算：槽数=4、释放行=24、基线峰均比变为 4.00', h4.slotCount === '4' && h4.slotRows === 4 && h4.releaseRows === 24 && h4.metrics.baselinePeakToMean === '4.00', JSON.stringify({ slotCount: h4.slotCount, releaseRows: h4.releaseRows, baseline: h4.metrics.baselinePeakToMean }));
  check('切槽数后 planId 变化且无横向溢出', h4.planId !== initial.planId && h4.docScrollWidth <= h4.innerWidth + 1, JSON.stringify({ before: initial.planId, after: h4.planId }));

  await setParam('horizonSlots', 8);
  await waitFor(`(() => { const r = document.querySelector('[data-role="cadence-page"]'); return r && r.dataset.horizonSlots === '8' && r.dataset.state === 'ready'; })()`, 5000, 'horizon 8 recompute');
  await setParam('capacityPerSlot', 16);
  await waitFor(`(() => { const r = document.querySelector('[data-role="cadence-page"]'); return r && r.dataset.capacityPerSlot === '16' && r.dataset.state === 'ready'; })()`, 5000, 'capacity 16 recompute');
  const low = await readState();
  measurements.lowCapacity = low;
  check('调低每槽容量到 16 重算：backlog 出现且行数与数据集一致', Number(low.backlogCount) > 0 && low.backlogRows === Number(low.backlogCount) && low.metrics.backlogQty !== '0' && low.metrics.backlogQty !== '—/不适用', JSON.stringify({ backlogCount: low.backlogCount, backlogRows: low.backlogRows, backlogQty: low.metrics.backlogQty }));
  check('调参后峰均比/CV 发生变化（1.07/0.067 → 1.00/0.000）', low.metrics.peakToMean !== initial.metrics.peakToMean && low.metrics.periodCV !== initial.metrics.periodCV, JSON.stringify({ before: { p2m: initial.metrics.peakToMean, cv: initial.metrics.periodCV }, after: { p2m: low.metrics.peakToMean, cv: low.metrics.periodCV } }));
  check('调参后 planId/状态同步更新且控件值回读正确', /^cq1-[0-9a-f]{8}$/.test(low.planId || '') && low.capacityPerSlot === '16' && low.statusText.includes('已计算'), JSON.stringify({ planId: low.planId, status: low.statusText }));
  check('调参后 1280 仍无横向溢出', low.innerWidth === 1280 && low.docScrollWidth <= low.innerWidth + 1);
  await scrollTop();
  await shot('06-low-capacity-top-1280.png');
  await scrollToEl('[data-role="cadence-backlog"]');
  await shot('07-low-capacity-backlog-1280.png');
  const lowBacklogText = await textOf('[data-role="cadence-backlog"]');
  check('backlog 表显示中文原因（渠道配额/产能等）与软需求标记', (lowBacklogText.includes('渠道配额') || lowBacklogText.includes('产能')) && lowBacklogText.includes('软需求'), lowBacklogText.slice(0, 260));
  const lowMetricText = await textOf('[data-role="cadence-metrics"]');
  check('低容量下主指标卡呈现 backlog 数值且硬承诺仍显示不适用', lowMetricText.includes(low.metrics.backlogQty) && lowMetricText.includes('—/不适用'), lowMetricText.slice(0, 220));

  /* ---------- 3. 「刷新预览」按钮 + 锁定仅记录（toast / 仅写 sxg:cadence:last） ---------- */
  await sleep(30);
  const beforeRefresh = await readState();
  await ev(`(() => { const b = document.querySelector('[data-action="refresh"]'); if (!b) return false; b.click(); return true; })()`);
  await sleep(300);
  const afterRefresh = await readState();
  check('点击「刷新预览」重新计算且生成新 planId', afterRefresh.state === 'ready' && afterRefresh.planId !== beforeRefresh.planId && afterRefresh.slotCount === '8' && afterRefresh.capacityPerSlot === '16', JSON.stringify({ before: beforeRefresh.planId, after: afterRefresh.planId }));
  await scrollTop();
  const nonCadenceBefore = await ev(`(() => { const o = {}; for (let i = 0; i < localStorage.length; i += 1) { const k = localStorage.key(i); if (k && !k.startsWith('sxg:cadence:')) o[k] = localStorage.getItem(k); } return JSON.stringify(o); })()`);
  await sleep(80);
  await ev(`(() => { const b = document.querySelector('[data-action="lock"]'); if (!b) return false; b.click(); return true; })()`);
  const toastText = await waitToast('已锁定本版建议', 4000);
  await shot('08-lock-toast-1280.png');
  evidence.toast = toastText;
  check('点击「锁定本版建议」出现仅记录 toast（不下单/不扣款/不影响订单）', toastText.includes('已锁定本版建议') && toastText.includes('仅记录') && toastText.includes('不下单') && toastText.includes('不影响订单'), toastText);
  const lockInfo = JSON.parse(await ev(`(() => {
    const root = document.querySelector('[data-role="cadence-page"]');
    const raw = localStorage.getItem('sxg:cadence:last');
    const parsed = raw ? JSON.parse(raw) : null;
    return JSON.stringify({ snapshotId: root ? root.dataset.lastSnapshotId || null : null, planId: root ? root.dataset.planId || null : null, savedAtIso: root ? root.dataset.lastSnapshotAt || null : null, rawPresent: Boolean(raw), size: raw ? raw.length : 0, snapshot: parsed ? { snapshotId: parsed.snapshotId, planId: parsed.planId, mode: parsed.mode, algorithm: parsed.algorithm, note: parsed.note, savedAt: parsed.savedAt, horizonSlots: parsed.horizonSlots, capacitySource: parsed.capacitySource, backlog: parsed.plan && parsed.plan.backlog ? parsed.plan.backlog.length : null, releases: parsed.plan && parsed.plan.releaseOrders ? parsed.plan.releaseOrders.length : null } : null, lastLockText: (document.querySelector('[data-role="cadence-last-lock"]') || {}).textContent || '' });
  })()`));
  measurements.lock = lockInfo;
  check('锁定存档写入 sxg:cadence:last 且 planId 等于当前预览', lockInfo.rawPresent && lockInfo.snapshot && lockInfo.snapshot.planId === afterRefresh.planId && lockInfo.snapshot.snapshotId === lockInfo.snapshotId, JSON.stringify(lockInfo.snapshot));
  check('存档为 shadow 快照且 note 明确不下单/不扣款/不改订单', lockInfo.snapshot.mode === 'shadow' && lockInfo.snapshot.algorithm === 'CadenceQuota-v1' && /不下单/.test(lockInfo.snapshot.note) && /不扣款/.test(lockInfo.snapshot.note) && /不改订单/.test(lockInfo.snapshot.note), lockInfo.snapshot.note);
  check('存档包含 plan（释放建议/backlog）与记录时间', lockInfo.snapshot.releases > 0 && lockInfo.snapshot.backlog > 0 && Number.isFinite(lockInfo.snapshot.savedAt), JSON.stringify(lockInfo.snapshot));
  check('页面 last-lock 文案显示仅本地存档、不影响订单', lockInfo.lastLockText.includes('上次锁定') && lockInfo.lastLockText.includes('仅本地存档') && lockInfo.lastLockText.includes('不影响订单'), lockInfo.lastLockText);
  const keysAfterLock = await ev(`(() => { const keys = []; for (let i = 0; i < localStorage.length; i += 1) { const k = localStorage.key(i); if (k) keys.push(k); } return JSON.stringify(keys.filter((k) => k.startsWith('sxg:cadence:'))); })()`);
  check('锁定后 cadence 命名空间仅存在 sxg:cadence:last', JSON.parse(keysAfterLock).join(',') === 'sxg:cadence:last', keysAfterLock);
  const nonCadenceAfter = await ev(`(() => { const o = {}; for (let i = 0; i < localStorage.length; i += 1) { const k = localStorage.key(i); if (k && !k.startsWith('sxg:cadence:')) o[k] = localStorage.getItem(k); } return JSON.stringify(o); })()`);
  check('锁定仅记录：所有非 cadence 本地键原样不变', nonCadenceBefore === nonCadenceAfter);
  // 等 toast 自动消失后，再截取真实数据场景，避免旧 toast 覆盖页头（toast 已在上一步截图存证）
  for (let i = 0; i < 45; i += 1) {
    if (!(await ev(`Boolean(document.querySelector('[data-role="toast"]'))`))) break;
    await sleep(100);
  }

  /* ---------- 4. 有真实数据场景：只读纳入真实订单/计划/清单/企业需求 ---------- */
  const seedReal = await ev(`(() => {
    const now = Date.now();
    const future = new Date(now + 5 * 86400000).toISOString().slice(0, 10);
    const ordersA = [
      { id: 'O-PAID-CUA', status: 'paid', createdAt: now - 3600000, items: [{ productId: 'p-1004', specId: 's-5kg', qty: 3, priceCents: 6900 }] },
      { id: 'O-SHIPPED-CUA', status: 'shipped', items: [{ productId: 'p-1001', specId: 's-2jin', qty: 2, priceCents: 9900 }] },
      { id: 'O-CANCELED-CUA', status: 'canceled', items: [{ productId: 'p-1004', specId: 's-5kg', qty: 5, priceCents: 6900 }] },
      { id: 'O-REFUNDED-CUA', status: 'refunded', items: [{ productId: 'p-1004', specId: 's-5kg', qty: 4, priceCents: 6900 }] },
      { id: 'O-PENDING-CUA', status: 'pending', items: [{ productId: 'p-1004', specId: 's-5kg', qty: 7, priceCents: 6900 }] },
    ];
    const ordersB = [{ id: 'O-DONE-CUA', status: 'done', items: [{ productId: 'p-1007', specId: 's-12', qty: 1, priceCents: 4590 }] }];
    const plansA = [
      { id: 'PL-AUTO-CUA', name: '每日坚果补货', status: 'active', action: 'auto', productId: 'p-1010', specId: 's-24', qty: 2, conditions: { mode: 'none', items: [] } },
      { id: 'PL-COND-CUA', name: '条件计划', status: 'active', action: 'auto', productId: 'p-1010', specId: 's-24', qty: 5, conditions: { mode: 'all', items: [{ kind: 'price', op: 'lte', value: 100 }] } },
      { id: 'PL-PAUSED-CUA', name: '暂停计划', status: 'paused', action: 'auto', productId: 'p-1010', specId: 's-24', qty: 5, conditions: { mode: 'none', items: [] } },
    ];
    const templatesA = [{ id: 'TPL-CUA', name: '周末清单', items: [{ productId: 'p-1011', specId: 's-52', qty: 2 }, { productId: 'p-1005', specId: 's-5l', qty: 1 }] }];
    const demands = [
      { id: 'D-ENT-OK-CUA', demandType: 'enterprise', status: 'listed', categoryId: 'cat-home', targetQty: 4, targetUnit: '件', requesterId: 'u-ent', createdAt: now - 5000, enterpriseDemand: { delivery: { expectedDate: future } } },
      { id: 'D-ENT-OPEN-CUA', demandType: 'enterprise', status: 'open', categoryId: 'cat-home', targetQty: 10, targetUnit: '件', requesterId: 'u-ent' },
      { id: 'D-PERSONAL-CUA', demandType: 'personal', status: 'agreed', categoryId: 'cat-home', targetQty: 9, targetUnit: '件', requesterId: 'u-p' },
      { id: 'D-ENT-KG-CUA', demandType: 'enterprise', status: 'agreed', categoryId: 'cat-home', targetQty: 8, targetUnit: 'kg', requesterId: 'u-ent' },
    ];
    localStorage.setItem('sxg:orders:u-alpha', JSON.stringify(ordersA));
    localStorage.setItem('sxg:orders:u-beta', JSON.stringify(ordersB));
    localStorage.setItem('sxg:plans:u-alpha', JSON.stringify(plansA));
    localStorage.setItem('sxg:order-templates:u-alpha', JSON.stringify(templatesA));
    localStorage.setItem('sxg:demands', JSON.stringify(demands));
    return JSON.stringify({ ordersA: ordersA.length, ordersB: ordersB.length, plans: plansA.length, templates: templatesA.length, demands: demands.length });
  })()`);
  evidence.realSeed = JSON.parse(seedReal);
  await setParam('horizonSlots', 8);
  await setParam('capacityPerSlot', 32);
  await waitFor(`(() => { const r = document.querySelector('[data-role="cadence-page"]'); return r && r.dataset.horizonSlots === '8' && r.dataset.capacityPerSlot === '32' && r.dataset.state === 'ready'; })()`, 5000, 'real data recompute');
  await sleep(250);
  const real = await readState();
  measurements.realData = real;
  check('真实数据场景：订单行=3、计划预测=1、清单预测=2、企业需求=1、演示=24', real.chips.orders === '3' && real.chips.plans === '1' && real.chips.templates === '2' && real.chips.enterprise === '1' && real.chips.demo === '24', JSON.stringify(real.chips));
  check('真实数据场景：硬承诺计数=3 且软需求随之增加', /^3 \/ \d+$/.test(real.chips.commit || '') && Number((real.chips.commit || '3 / 0').split('/')[1].trim()) >= 28, real.chips.commit);
  check('真实数据场景：硬承诺满足率有定义且 >0（不再不适用）', real.metrics.committedFillRate !== '—/不适用' && /^\d+(\.\d+)?%$/.test(real.metrics.committedFillRate || '') && parseFloat(real.metrics.committedFillRate) > 0, real.metrics.committedFillRate);
  check('真实数据场景：释放建议与来源 trace 已重算', real.releaseRows > 0 && real.traceRows > 0 && real.slotRows === 8, JSON.stringify({ releaseRows: real.releaseRows, traceRows: real.traceRows }));
  const realBody = await ev('document.body.innerText');
  check('真实数据场景：页面可见真实订单/软预测相关来源计数与硬承诺标记', realBody.includes('真实订单行') && (realBody.includes('硬承诺') || realBody.includes('已计划满足')), 'body snippet missing');
  await scrollTop();
  await shot('09-real-data-top-1280.png');
  await scrollToEl('[data-role="cadence-releases"]');
  await shot('10-real-data-releases-1280.png');
  await scrollToEl('[data-role="cadence-backlog"]');
  await shot('11-real-data-backlog-1280.png');
  const realBacklogText = await textOf('[data-role="cadence-backlog"]');
  check('真实数据场景：backlog/例外区正常渲染（有行或明确空态）', real.backlogRows > 0 || realBacklogText.includes('无积压 / 欠单'), realBacklogText.slice(0, 200));

  // 在真实数据场景再点「刷新预览」，证明只读预览不改任何本地键（包括业务键与已锁存档）
  const rawBeforePreview = await ev(`(() => { const o = {}; for (let i = 0; i < localStorage.length; i += 1) { const k = localStorage.key(i); if (k) o[k] = localStorage.getItem(k); } return JSON.stringify(o); })()`);
  await sleep(30);
  await ev(`(() => { const b = document.querySelector('[data-action="refresh"]'); if (!b) return false; b.click(); return true; })()`);
  await sleep(250);
  const rawAfterPreview = await ev(`(() => { const o = {}; for (let i = 0; i < localStorage.length; i += 1) { const k = localStorage.key(i); if (k) o[k] = localStorage.getItem(k); } return JSON.stringify(o); })()`);
  check('真实数据刷新预览后：全部 localStorage 键（业务 + 存档）原样不变', rawBeforePreview === rawAfterPreview);

  /* ---------- 5. 390 移动端响应式：无页面横向溢出、内部表可滚动 ---------- */
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, sid);
  await sleep(500);
  await scrollTop();
  const mobileTop = await readState();
  measurements.mobileTop = { innerWidth: mobileTop.innerWidth, docScrollWidth: mobileTop.docScrollWidth, pageRectWidth: mobileTop.pageRectWidth, pageRectRight: mobileTop.pageRectRight };
  check('390 移动端顶部：视口 390 且页面无横向溢出', mobileTop.innerWidth === 390 && mobileTop.docScrollWidth <= mobileTop.innerWidth + 1 && mobileTop.pageRectRight <= mobileTop.innerWidth + 1, JSON.stringify(measurements.mobileTop));
  const mobileLayout = JSON.parse(await ev(`(() => { const grid = document.querySelector('[data-role="cadence-controls"]'); const banner = document.querySelector('[data-role="cadence-banner"]'); const btn = document.querySelector('[data-action="refresh"]'); return JSON.stringify({ columns: grid ? getComputedStyle(grid).gridTemplateColumns : '', bannerWidth: banner ? Math.round(banner.getBoundingClientRect().width) : null, bannerRight: banner ? Math.round(banner.getBoundingClientRect().right) : null, btnWidth: btn ? Math.round(btn.getBoundingClientRect().width) : null, btnRight: btn ? Math.round(btn.getBoundingClientRect().right) : null }); })()`));
  evidence.mobileLayout = mobileLayout;
  check('390 移动端：参数区单列、横幅/按钮收在视口内', mobileLayout.columns && !mobileLayout.columns.includes(' ') && mobileLayout.bannerRight <= 391 && mobileLayout.btnRight <= 391, JSON.stringify(mobileLayout));
  await shot('12-mobile-real-top-390.png');
  await scrollToEl('[data-role="cadence-releases"]');
  await sleep(200);
  const mobileScrolled = await readState();
  const mobileTable = JSON.parse(await ev(`(() => { const wrap = document.querySelector('[data-role="cadence-releases"]'); return JSON.stringify({ clientWidth: wrap ? wrap.clientWidth : null, scrollWidth: wrap ? wrap.scrollWidth : null, overflowX: wrap ? getComputedStyle(wrap).overflowX : '' }); })()`));
  evidence.mobileTable = mobileTable;
  check('390 移动端滚动到释放建议：文档仍无横向溢出，表格在容器内滚动', mobileScrolled.docScrollWidth <= mobileScrolled.innerWidth + 1 && mobileScrolled.pageRectRight <= mobileScrolled.innerWidth + 1 && mobileTable.scrollWidth > mobileTable.clientWidth && mobileTable.overflowX === 'auto', JSON.stringify({ doc: mobileScrolled.docScrollWidth, inner: mobileScrolled.innerWidth, table: mobileTable }));
  await shot('13-mobile-real-releases-390.png');
  await scrollTop();
  const mobileBacklogText = await textOf('[data-role="cadence-page"]');
  check('390 移动端仍能读到指标与影子横幅（内容未裁切丢失）', mobileBacklogText.includes('峰均比（平滑前 → 平滑后）') && mobileBacklogText.includes('影子模式：仅生成排产/释放建议') && mobileBacklogText.includes('硬承诺满足率（计划口径）'));
  await shot('14-mobile-real-top2-390.png');

  /* ---------- 5b. V2-R6 生产审批门：提交 → 平台通过 → 再提交 → 平台驳回（仅记录） ---------- */
  await send('Emulation.setDeviceMetricsOverride', desktopMetrics, sid);
  await sleep(500);
  await scrollTop();
  const nonCadenceBeforeApproval = await ev(`(() => { const o = {}; for (let i = 0; i < localStorage.length; i += 1) { const k = localStorage.key(i); if (k && !k.startsWith('sxg:cadence:')) o[k] = localStorage.getItem(k); } return JSON.stringify(o); })()`);
  const cadenceLastBeforeApproval = await ev(`localStorage.getItem('sxg:cadence:last')`);
  await scrollToEl('[data-role="cadence-approval-gate"]');
  await sleep(250);
  const gateIntro = await textOf('[data-role="cadence-approval-gate"]');
  check('审批门渲染：说明仅记录、已批准仍需人工排产/不自动执行与空列表', gateIntro.includes('生产审批门（演示）') && gateIntro.includes('已批准建议 · 仍需生产端人工排产，不自动执行') && gateIntro.includes('暂无审批记录') && gateIntro.includes('sxg:cadence:approvals'), gateIntro.slice(0, 300));
  const submitBtnVisible = await ev(`(() => { const b = document.querySelector('[data-role="cadence-submit-approval"]'); if (!b) return false; const r = b.getBoundingClientRect(); return b.textContent.includes('提交生产审批（演示）') && r.width > 0 && r.height > 0; })()`);
  check('按钮「提交生产审批（演示）」存在且可见', submitBtnVisible === true);
  await ev(`(() => { const b = document.querySelector('[data-role="cadence-submit-approval"]'); b.click(); return true; })()`);
  const submitToast = await waitToast('提交生产审批', 4000);
  await sleep(220);
  await scrollToEl('[data-role="cadence-approval-gate"]');
  await shot('15-approval-pending-1280.png');
  const pendingSnapshot = JSON.parse(await ev(`(() => {
    const root = document.querySelector('[data-role="cadence-page"]');
    const raw = JSON.parse(localStorage.getItem('sxg:cadence:approvals') || '[]');
    const rows = Array.from(document.querySelectorAll('[data-role="cadence-approval-row"]')).map((r) => ({ id: r.dataset.approvalId, status: r.dataset.status, text: r.innerText.replace(/\\s+/g, ' ').trim().slice(0, 220) }));
    const a = raw[0] || null;
    return JSON.stringify({ count: raw.length, id: a && a.id, status: a && a.status, mode: a && a.mode, note: a && a.note, planId: a && a.planId, version: a && a.version, itemCount: a && a.items ? a.items.length : 0, allPlanned: a && a.items ? a.items.every((i) => i.origin === 'cadence-engine' && i.status === 'planned' && i.qty > 0) : false, rows, lastApprovalId: root.dataset.lastApprovalId || null, cadenceKeys: (() => { const ks = []; for (let i = 0; i < localStorage.length; i += 1) { const k = localStorage.key(i); if (k && k.startsWith('sxg:cadence:')) ks.push(k); } return ks.sort(); })() });
  })()`));
  measurements.approvalPending = { id: pendingSnapshot.id, status: pendingSnapshot.status, itemCount: pendingSnapshot.itemCount };
  check('提交生产审批（演示）：toast 明确仅记录/不代表已排产', submitToast.includes('已提交生产审批') && submitToast.includes('仅记录') && submitToast.includes('建议不代表已排产'), submitToast);
  check('审批记录落 sxg:cadence:approvals：pending / shadow / note / items 快照', pendingSnapshot.count === 1 && pendingSnapshot.status === 'pending' && pendingSnapshot.mode === 'shadow' && pendingSnapshot.note === '建议不代表已排产' && pendingSnapshot.itemCount === Number(afterRefresh.releaseCount) && pendingSnapshot.allPlanned === true, JSON.stringify(pendingSnapshot));
  check('审批列表 UI 显示待平台审核与平台模拟审核通过/驳回按钮', pendingSnapshot.rows.length === 1 && pendingSnapshot.rows[0].status === 'pending' && pendingSnapshot.rows[0].text.includes('待平台审核') && gateIntro.includes('平台模拟审核通过') === false);
  check('提交审批仅新增 sxg:cadence:approvals，业务键与已锁快照不变', pendingSnapshot.cadenceKeys.includes('sxg:cadence:last') && pendingSnapshot.cadenceKeys.includes('sxg:cadence:approvals') && (await ev(`(() => { const o = {}; for (let i = 0; i < localStorage.length; i += 1) { const k = localStorage.key(i); if (k && !k.startsWith('sxg:cadence:')) o[k] = localStorage.getItem(k); } return JSON.stringify(o); })()`)) === nonCadenceBeforeApproval && (await ev(`localStorage.getItem('sxg:cadence:last')`)) === cadenceLastBeforeApproval);
  const pendingId = pendingSnapshot.id;
  const apprRawBeforeUnauth = await ev(`localStorage.getItem('sxg:cadence:approvals')`);
  const unauthTry = JSON.parse(await ev(`(async () => { const api = await import('/src/js/api/cadence-api.js'); const r = api.decideCadenceApproval(${JSON.stringify(pendingId)}, { approve: true, actor: { role: 'supplier', id: 'supplier-demo' }, note: '供方越权尝试', now: Date.now() }); return JSON.stringify({ ok: r.ok, code: r.error && r.error.code, rawSame: localStorage.getItem('sxg:cadence:approvals') === ${JSON.stringify(apprRawBeforeUnauth)} }); })()`));
  check('真实 API 权限：供方 actor 无法审核，记录不变（FORBIDDEN_PLATFORM_ONLY）', unauthTry.ok === false && unauthTry.code === 'FORBIDDEN_PLATFORM_ONLY' && unauthTry.rawSame === true, JSON.stringify(unauthTry));
  const approveVisible = await ev(`(() => { const row = document.querySelector('[data-role="cadence-approval-row"][data-status="pending"]'); if (!row) return ''; return Array.from(row.querySelectorAll('[data-action]')).map((b) => b.textContent.trim()).join(' | '); })()`);
  check('待审卡片可见「平台模拟审核通过」「驳回」按钮', approveVisible.includes('平台模拟审核通过') && approveVisible.includes('驳回'), approveVisible);
  await ev(`(() => { const btn = document.querySelector('[data-role="cadence-approval-row"][data-status="pending"] [data-action="approve-approval"]'); if (!btn) return false; btn.click(); return true; })()`);
  const approveToast = await waitToast('已批准建议', 4000);
  await sleep(250);
  await scrollToEl('[data-role="cadence-approval-gate"]');
  await shot('16-approval-approved-1280.png');
  const approvedSnapshot = JSON.parse(await ev(`(() => {
    const raw = JSON.parse(localStorage.getItem('sxg:cadence:approvals') || '[]');
    const a = raw.find((x) => x.id === ${JSON.stringify(pendingId)});
    const row = document.querySelector('[data-role="cadence-approval-row"][data-approval-id=${JSON.stringify(pendingId)}]');
    const page = document.querySelector('[data-role="cadence-page"]');
    return JSON.stringify({ ok: Boolean(a), status: a && a.status, reviewedAt: a && a.reviewedAt, reviewerRole: a && a.reviewedBy && a.reviewedBy.role, audit: a && a.audit ? a.audit.length : 0, handoff: a && a.handoff ? { origin: a.handoff.origin, autoExecute: a.handoff.autoExecute, requiresManual: a.handoff.requiresManualProductionScheduling, itemCount: a.handoff.itemCount, totalQty: a.handoff.totalQty, lines: a.handoff.lines.length, notice: a.handoff.notice, firstLine: a.handoff.lines[0] } : null, rowText: row ? row.innerText.replace(/\\s+/g, ' ').trim() : '', lastApprovedId: page.dataset.lastApprovedId || null });
  })()`));
  measurements.approvalApproved = { status: approvedSnapshot.status, handoff: approvedSnapshot.handoff };
  check('平台模拟审核通过：toast 明确已批准但需人工排产、不自动执行', approveToast.includes('已批准建议') && approveToast.includes('仍需生产端人工排产，不自动执行'), approveToast);
  check('审批记录 pending→approved：reviewedAt/平台 role/审计 2 条', approvedSnapshot.ok && approvedSnapshot.status === 'approved' && Number.isFinite(approvedSnapshot.reviewedAt) && approvedSnapshot.reviewerRole === 'platform' && approvedSnapshot.audit === 2, JSON.stringify(approvedSnapshot).slice(0, 400));
  check('通过返回 handoff 摘要：SKU/槽/数量/origin=cadence-engine，autoExecute=false', approvedSnapshot.handoff && approvedSnapshot.handoff.origin === 'cadence-engine' && approvedSnapshot.handoff.autoExecute === false && approvedSnapshot.handoff.requiresManual === true && approvedSnapshot.handoff.itemCount === pendingSnapshot.itemCount && approvedSnapshot.handoff.lines === pendingSnapshot.itemCount && approvedSnapshot.handoff.totalQty > 0 && approvedSnapshot.handoff.firstLine.productId && Number.isInteger(approvedSnapshot.handoff.firstLine.slotIndex) && approvedSnapshot.handoff.firstLine.qty > 0 && approvedSnapshot.handoff.firstLine.origin === 'cadence-engine', JSON.stringify(approvedSnapshot.handoff));
  check('已批准卡片显示「已批准建议 · 仍需生产端人工排产，不自动执行」与 handoff 摘要', approvedSnapshot.rowText.includes('已批准建议 · 仍需生产端人工排产，不自动执行') && approvedSnapshot.rowText.includes('handoff 摘要') && approvedSnapshot.rowText.includes('origin=cadence-engine'), approvedSnapshot.rowText.slice(0, 300));
  check('通过审批后业务键与已锁快照不变，仅 sxg:cadence:* 记录变化', (await ev(`(() => { const o = {}; for (let i = 0; i < localStorage.length; i += 1) { const k = localStorage.key(i); if (k && !k.startsWith('sxg:cadence:')) o[k] = localStorage.getItem(k); } return JSON.stringify(o); })()`)) === nonCadenceBeforeApproval && (await ev(`localStorage.getItem('sxg:cadence:last')`)) === cadenceLastBeforeApproval);

  // 再刷新预览（新 planId）→ 提交第二条待审 → 驳回（modal 必填原因）
  await sleep(30);
  const planBeforeSecond = await readState();
  await ev(`(() => { document.querySelector('[data-action="refresh"]').click(); return true; })()`);
  await waitFor(`(() => { const r = document.querySelector('[data-role="cadence-page"]'); return r && r.dataset.state === 'ready' && r.dataset.planId !== ${JSON.stringify(planBeforeSecond.planId)}; })()`, 5000, 'refresh before second approval');
  await sleep(150);
  await scrollToEl('[data-role="cadence-approval-gate"]');
  await ev(`(() => { document.querySelector('[data-role="cadence-submit-approval"]').click(); return true; })()`);
  await waitFor(`(() => { const raw = JSON.parse(localStorage.getItem('sxg:cadence:approvals') || '[]'); return raw.length === 2 && raw.some((a) => a.status === 'pending'); })()`, 5000, 'second pending approval');
  await sleep(250);
  await waitToast('提交生产审批', 2500).catch(() => '');
  const pending2Id = await ev(`(() => { const raw = JSON.parse(localStorage.getItem('sxg:cadence:approvals') || '[]'); const p = raw.find((a) => a.status === 'pending'); return p ? p.id : null; })()`);
  check('第二次提交（新 planId）生成新的待审记录', Boolean(pending2Id) && pending2Id !== pendingId);
  await scrollToEl('[data-role="cadence-approval-gate"]');
  await ev(`(() => { const row = document.querySelector('[data-role="cadence-approval-row"][data-approval-id=${JSON.stringify(pending2Id)}]'); const btn = row ? row.querySelector('[data-action="reject-approval"]') : null; if (!btn) return false; btn.click(); return true; })()`);
  await waitFor(`Boolean(document.querySelector('[data-role="modal"]'))`, 3000, 'reject modal');
  await sleep(160);
  await ev(`(() => { const input = document.querySelector('[data-role="cadence-reject-reason"]'); if (!input) return false; input.focus(); input.value = '演示驳回：产能参数需生产端人工复核'; input.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await sleep(120);
  await shot('17-approval-reject-modal-1280.png');
  const modalText = await textOf('[data-role="modal"]');
  check('驳回弹出 modal：说明仅记录、含必填原因输入与确认/取消按钮', modalText.includes('驳回生产审批建议（仅记录）') && modalText.includes('不创建订单/批次') && modalText.includes('驳回原因') && modalText.includes('确认驳回') && modalText.includes('取消'), modalText.slice(0, 240));
  await ev(`(() => { const b = document.querySelector('[data-action="modal-confirm"]'); if (!b) return false; b.click(); return true; })()`);
  await waitFor(`(() => { const raw = JSON.parse(localStorage.getItem('sxg:cadence:approvals') || '[]'); const a = raw.find((x) => x.id === ${JSON.stringify(pending2Id)}); return a && a.status === 'rejected'; })()`, 5000, 'rejected persisted');
  await sleep(250);
  await scrollToEl('[data-role="cadence-approval-gate"]');
  await shot('18-approval-rejected-1280.png');
  const rejectedSnapshot = JSON.parse(await ev(`(() => {
    const raw = JSON.parse(localStorage.getItem('sxg:cadence:approvals') || '[]');
    const a = raw.find((x) => x.id === ${JSON.stringify(pending2Id)});
    const row = document.querySelector('[data-role="cadence-approval-row"][data-approval-id=${JSON.stringify(pending2Id)}]');
    const keys = []; for (let i = 0; i < localStorage.length; i += 1) { const k = localStorage.key(i); if (k && k.startsWith('sxg:cadence:')) keys.push(k); }
    return JSON.stringify({ status: a && a.status, reason: a && a.reason, audit: a && a.audit ? a.audit.length : 0, handoffNull: a ? a.handoff === null : false, reviewedAt: a && a.reviewedAt, rowText: row ? row.innerText.replace(/\\s+/g, ' ').trim() : '', cadenceKeys: keys.sort(), total: raw.length });
  })()`));
  measurements.approvalRejected = { status: rejectedSnapshot.status, reason: rejectedSnapshot.reason, total: rejectedSnapshot.total };
  check('平台驳回：pending→rejected，写 reason/reviewedAt/审计，handoff=null', rejectedSnapshot.status === 'rejected' && rejectedSnapshot.reason === '演示驳回：产能参数需生产端人工复核' && Number.isFinite(rejectedSnapshot.reviewedAt) && rejectedSnapshot.audit === 2 && rejectedSnapshot.handoffNull === true, JSON.stringify(rejectedSnapshot).slice(0, 350));
  check('驳回卡片显示已驳回与原因；两条审批记录并存', rejectedSnapshot.rowText.includes('已驳回') && rejectedSnapshot.rowText.includes('演示驳回：产能参数需生产端人工复核') && rejectedSnapshot.total === 2, rejectedSnapshot.rowText.slice(0, 240));
  check('审批全程仅 sxg:cadence:* 变化（last + approvals），业务键原样不变', rejectedSnapshot.cadenceKeys.join(',') === 'sxg:cadence:approvals,sxg:cadence:last' && (await ev(`(() => { const o = {}; for (let i = 0; i < localStorage.length; i += 1) { const k = localStorage.key(i); if (k && !k.startsWith('sxg:cadence:')) o[k] = localStorage.getItem(k); } return JSON.stringify(o); })()`)) === nonCadenceBeforeApproval);

  /* ---------- 6. 最终状态与清理检查 ---------- */
  check('全程真实 Chrome 运行无未捕获异常', exceptions.length === 0, JSON.stringify(exceptions.map((e) => (e.exception && e.exception.description) || e.text).slice(0, 3)));
  check('全程无 console.error', consoleErrors.length === 0, JSON.stringify(consoleErrors.slice(0, 4)));
  check('截图数量 ≥ 18 且全部为 PNG 文件', screenshots.length >= 18 && screenshots.every((n) => fs.existsSync(path.join(SHOTS, n)) && fs.statSync(path.join(SHOTS, n)).size > 10000), JSON.stringify(screenshots));
  evidence.exceptions = exceptions.length;
  evidence.consoleErrors = consoleErrors;
} catch (error) {
  fatal = String((error && error.stack) || error);
  fail += 1;
  console.error('FATAL: ' + fatal);
} finally {
  try { if (ws && ws.readyState === 1) { ws.close(); } } catch (error) { /* ignore */ }
  try { if (chrome && chrome.pid) spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch (error) { /* ignore */ }
  try { if (srv && srv.pid) spawnSync('taskkill', ['/PID', String(srv.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch (error) { /* ignore */ }
  await sleep(300);
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (error) { /* 可能仍被短暂占用；忽略 */ }
  const report = {
    at: new Date().toISOString(), browser: evidence.browser || null, port: PORT, cdpPort: CDP, profile: path.basename(PROFILE),
    pass, fail, fatal, total: pass + fail, screenshots, measurements, evidence, results,
    shotsDir: SHOTS,
  };
  fs.writeFileSync(path.join(OUT, 'cadence-cua-result.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log('\nCadence CUA: ' + pass + ' passed, ' + fail + ' failed; screenshots=' + screenshots.length + '; result=' + path.join(OUT, 'cadence-cua-result.json'));
  if (fail > 0 || fatal) process.exitCode = 1;
}
