#!/usr/bin/env node
/**
 * 渠道中心子页签拆分 · 真实 Chrome 走查（headless + CDP，独立端口 + 全新 profile）
 * 用法：node tools/web-channel-split-cua.mjs [--port 5217] [--cdp 9427] [--out <dir>]
 * 覆盖：
 *  1) 桌面 1280×800 / 移动 390×844：三视角（商家/成员/平台）全部有权限子页签逐一深链进入 + 刷新，量测 scrollHeight/横向溢出/ARIA tab/仅当前页渲染；
 *  2) 旧入口 #/channel、旧 query（view/merchant/member/operator）与旧页签别名兼容；未知页签提示；无权限页签不渲染、不请求对应数据；
 *  3) 点击切换页签即时更新内容与 URL（replaceState）、刷新后保留；键盘 Arrow/Home/End；移动端页签横向滚动且当前页签滚入可见区；
 *  4) 核心功能真点：成员申请/拒绝、新建等级、保存价格规则、保存结算配置、CSV 导出、商品税配保存/清除、成员下单/支付、商家确认/批量结算/退款冲正、平台审计筛选/启停渠道；
 *  5) 每个子页桌面+移动截图（≥8 张，实际 24 张全页 + 交互后若干）与证据 JSON 写入 --out。
 * 说明：不接真实支付/收款/开票；所有金额与操作均为页面原有演示逻辑；测试用新 profile，不污染用户浏览器数据。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const arg = (name, fallback) => { const i = process.argv.indexOf('--' + name); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
const PORT = Number(arg('port', '5217'));
const CDP = Number(arg('cdp', '9427'));
const OUT = path.resolve(arg('out', 'C:/shuangxiugou/.dsh/artifacts/dingqigou-20261224-web-channel-split'));
const SHOTS = path.join(OUT, 'screenshots');
fs.mkdirSync(SHOTS, { recursive: true });
const PROFILE = path.join(OUT, '.chrome-profile-' + Date.now());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHROME = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].filter(Boolean).find((p) => fs.existsSync(p));
let srv = null; let chrome = null; let ws = null; let seq = 0; const pendingRpc = new Map();
const results = []; let pass = 0; let fail = 0;
const evidence = { startedAt: new Date().toISOString(), port: PORT, cdp: CDP, desktop: {}, mobile: {}, interactions: [], screenshots: [], checks: results, baseline: null, heights: {} };
function check(name, cond, detail = '') {
  const ok = Boolean(cond);
  if (ok) { pass += 1; console.log('✓ ' + name); } else { fail += 1; console.log('✗ ' + name + (detail ? '  → ' + String(detail).slice(0, 600) : '')); }
  results.push({ name, ok, detail: ok ? '' : String(detail).slice(0, 900) });
  return ok;
}
const VIEW_TABS = { merchant: ['overview', 'members', 'pricing', 'rebates', 'finance', 'tax'], member: ['overview', 'members', 'pricing', 'rebates'], platform: ['overview', 'admin'] };
const TAB_LABELS = { overview: '概览', members: '成员与邀请', pricing: '价格与等级', rebates: '返点与订单', finance: '财务与结算', tax: '税务配置', admin: '平台管理' };
const CONTENT = {
  'merchant:overview': { sel: ['[data-role="channel-summary-cards"]', '[data-role="channel-overview-shortcuts"]'], text: ['经营汇总指标', '快捷入口', '待审核'] },
  'merchant:members': { sel: ['[data-role="channel-pending-row"]', '[data-role="channel-member-row"]', '[data-role="channel-referral-row"]', '[data-role="apply-subjectId"]', '[data-role="member-level-select"]'], text: ['待审核申请', '成员与权限', '推荐关系', '推荐变更申请', '模拟新申请'] },
  'merchant:pricing': { sel: ['[data-role="channel-level-row"]', '[data-role="channel-price-rule-row"]', '[data-role="level-name"]', '[data-role="price-rule-yuan"]', '[data-role="channel-level-edit"]'], text: ['等级', '价格规则', '新建等级'] },
  'merchant:rebates': { sel: ['[data-role="channel-rebate-rule-row"]', '[data-role="rebate-rule-bp"]', '[data-role="settle-batch-id"]'], text: ['返点规则', '返点流水', '渠道采购单与退款', '暂无返点流水', '暂无渠道采购单'] },
  'merchant:finance': { sel: ['[data-role="settle-cfg-cycle"]', '[data-role="channel-tax-orders-table"]', '[data-action="channel-export-csv"][data-kind="rebates"]', '[data-action="channel-export-csv"][data-kind="tax"]', '[data-action="channel-export-csv"][data-kind="audit"]'], text: ['结算配置与批次', '订单税务快照', '财务导出', '审计流水', '暂无结算批次'] },
  'merchant:tax': { sel: ['[data-role="cfg-basis"]', '[data-role="taxcfg-product"]', '[data-role="channel-tax-effective-row"]', '[data-role="channel-tax-configs-table"]', '[data-role="channel-tax-effective"]'], text: ['税务配置', '演示商品目录', '商品级税配覆盖'] },
  'member:overview': { sel: ['[data-role="channel-member-identity"]', '[data-role="channel-own-performance"]'], text: ['渠道身份卡', '我的采购业绩', '暂无本人订单记录'] },
  'member:members': { sel: ['[data-role="channel-direct-referral"]', '[data-role="channel-performance-summary"]'], text: ['推荐关系与变更申请', '我直接推荐的成员'] },
  'member:pricing': { sel: ['[data-role="channel-catalog-row"]', '[data-role="channel-price-value"]', '[data-role="member-order-product"]', '[data-action="channel-create-order"]'], text: ['可采购商品与我的渠道价', '创建渠道采购单'] },
  'member:rebates': { sel: ['[data-role="channel-rebate-summary"]', '[data-action="channel-member-export-rebates"]'], text: ['我的返点明细与冲正', '我的渠道采购单', '暂无渠道采购单'] },
  'platform:overview': { sel: ['[data-role="platform-summary-cards"]', '[data-role="platform-isolation-ok"]'], text: ['平台总览', '隔离检查', '异常订单（0）', '异常返点（0）'] },
  'platform:admin': { sel: ['[data-role="platform-merchant-row"]', '[data-role="platform-audit-merchant"]', '[data-action="platform-filter-audit"]', '[data-role="platform-audit-action"]'], text: ['商家列表', '平台审计日志', '全部动作', '清空筛选'] },
};
const hashFor = (view, tab) => '#/channel?view=' + view + (view === 'member' ? '&merchant=m-demo-a&member=u-alice' : '') + '&tab=' + tab;

async function main() {
  if (!CHROME) throw new Error('未找到 Chrome/Edge');
  const occupied = await fetch('http://127.0.0.1:' + PORT + '/').then(() => true).catch(() => false);
  if (occupied) throw new Error('端口 ' + PORT + ' 已被占用，请换 --port');
  srv = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore', windowsHide: true });
  const base = 'http://127.0.0.1:' + PORT;
  let up = false;
  for (let i = 0; i < 80 && !up; i += 1) { await sleep(200); try { up = (await fetch(base + '/')).ok; } catch (error) { /* retry */ } }
  if (!up) throw new Error('server not ready on ' + PORT);
  for (const rel of ['src/js/pages/channel.js', 'src/js/pages/channel-tabs.js', 'src/js/pages/channel-rebates.js', 'src/js/pages/channel-overview.js', 'src/styles/pages-demands.css']) {
    const served = await (await fetch(base + '/' + rel)).text();
    check('新鲜度：端口 ' + PORT + ' 返回的 ' + rel + ' 与磁盘一致', served === fs.readFileSync(path.join(ROOT, rel), 'utf8'));
  }
  try { evidence.baseline = JSON.parse(fs.readFileSync(path.join(OUT, 'evidence', 'baseline-original.json'), 'utf8')); } catch (error) { evidence.baseline = null; }

  fs.rmSync(PROFILE, { recursive: true, force: true });
  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--user-data-dir=' + PROFILE, '--remote-debugging-port=' + CDP, '--window-size=1280,900', 'about:blank'], { stdio: 'ignore', windowsHide: true });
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
      if (msg.method === 'Runtime.exceptionThrown') exceptions.push((msg.params.exceptionDetails.text || 'exception') + ' ' + ((msg.params.exceptionDetails.exception || {}).description || ''));
      else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') consoleErrors.push(msg.params.args.map((a) => a.value || a.description || '').join(' '));
    } catch (error) { /* ignore */ }
  };
  const send = (method, params = {}, sessionId) => { const id = ++seq; const payload = { id, method, params }; if (sessionId) payload.sessionId = sessionId; return new Promise((resolve, reject) => { pendingRpc.set(id, { resolve, reject }); ws.send(JSON.stringify(payload)); }); };
  const target = await send('Target.createTarget', { url: 'about:blank' });
  const sid = (await send('Target.attachToTarget', { targetId: target.targetId, flatten: true })).sessionId;
  await send('Page.enable', {}, sid); await send('Runtime.enable', {}, sid);
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true }, sid);
    if (r.exceptionDetails) throw new Error('evaluate: ' + JSON.stringify(r.exceptionDetails.exception || r.exceptionDetails).slice(0, 900));
    return r.result ? r.result.value : undefined;
  };
  const shot = async (name) => {
    const png = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sid);
    const file = path.join(SHOTS, name); fs.writeFileSync(file, Buffer.from(png.data, 'base64'));
    evidence.screenshots.push({ file: 'screenshots/' + name, bytes: fs.statSync(file).size });
    return file;
  };
  const reload = async () => { const hash = await ev('location.hash'); await nav(hash); };
  let navSeq = 0;
  const waitReady = async (token) => {
    for (let i = 0; i < 90; i += 1) {
      let state = null;
      try { state = await ev(`(function(){ const m=document.querySelector('[data-role="channel-main"]'); return { ready: document.readyState, search: location.search, has: !!(m && m.children.length && !m.querySelector('.skeleton')), page: !!document.querySelector('[data-role="channel-page"]') }; })()`); } catch (error) { state = null; }
      if (state && state.ready === 'complete' && state.search === '?r=' + token && state.has && state.page) break;
      await sleep(150);
    }
    await sleep(320);
  };
  const nav = async (hash) => { const token = String(Date.now()) + '-' + (++navSeq); await send('Page.navigate', { url: base + '/?r=' + token + hash }, sid); await waitReady(token); };
  const waitUntil = async (expr, timeout = 4000) => { const start = Date.now(); while (Date.now() - start < timeout) { if (await ev(expr)) return true; await sleep(110); } return false; };
  const waitToast = async (patternSource, timeout = 4500) => { const start = Date.now(); let seen = ''; while (Date.now() - start < timeout) { const last = await ev(`(function(){ const el=document.querySelector('[data-role="toast"]'); return el?el.innerText.replace(/\\s+/g,' ').trim():''; })()`); if (last) { seen = last; if (new RegExp(patternSource).test(last)) return last; } await sleep(90); } return seen; };
  const click = async (selector) => { const ok = await ev(`(function(){ const el=document.querySelector(${JSON.stringify(selector)}); if(!el) return false; el.click(); return true; })()`); await sleep(260); return Boolean(ok); };
  const setVal = async (selector, value) => { const ok = await ev(`(function(){ const el=document.querySelector(${JSON.stringify(selector)}); if(!el) return false; el.value=${JSON.stringify(String(value))}; el.dispatchEvent(new Event('change',{bubbles:true})); return true; })()`); await sleep(220); return Boolean(ok); };
  const setChecked = async (selector, value) => { const ok = await ev(`(function(){ const el=document.querySelector(${JSON.stringify(selector)}); if(!el) return false; el.checked=${value ? 'true' : 'false'}; el.dispatchEvent(new Event('change',{bubbles:true})); return true; })()`); await sleep(120); return Boolean(ok); };
  const measure = () => ev(`(function () {
    const de = document.documentElement, body = document.body;
    const main = document.querySelector('[data-role="channel-main"]');
    const tabsHost = document.querySelector('[data-role="channel-tabs"]');
    const tabs = Array.from(document.querySelectorAll('[data-role="channel-tab"]'));
    const active = tabs.filter((b) => b.getAttribute('aria-selected') === 'true');
    const cards = main ? Array.from(main.querySelectorAll('.channel-card')) : [];
    const headings = cards.map((c) => { const t = c.querySelector('.section__title'); return t ? t.innerText.trim() : ''; });
    const tabviews = main ? Array.from(main.querySelectorAll('[data-tabview]')).map((e) => e.dataset.tabview) : [];
    const wrappers = main ? Array.from(main.querySelectorAll('.channel-table-wrap')) : [];
    const badWraps = wrappers.filter((w) => { const r = w.getBoundingClientRect(); return r.right > innerWidth + 1 || r.left < -1; }).length;
    let activeVisible = null;
    if (active[0] && tabsHost) { const a = active[0].getBoundingClientRect(), h = tabsHost.getBoundingClientRect(); activeVisible = a.left >= h.left - 1 && a.right <= h.right + 1; }
    const mainText = main ? main.innerText : '';
    return {
      hash: location.hash, docScrollHeight: Math.round(de.scrollHeight), bodyScrollHeight: Math.round(body.scrollHeight),
      innerWidth, docScrollWidth: Math.round(de.scrollWidth), horizontalOverflow: de.scrollWidth > innerWidth + 1 || body.scrollWidth > innerWidth + 1,
      mainHeight: main ? Math.round(main.getBoundingClientRect().height) : 0, mainScrollHeight: main ? Math.round(main.scrollHeight) : 0,
      cardCount: cards.length, cardTitles: headings, tabviews,
      tabs: tabs.map((b) => ({ id: b.dataset.tab, label: b.innerText.trim(), selected: b.getAttribute('aria-selected'), role: b.getAttribute('role'), tabindex: b.getAttribute('tabindex'), height: Math.round(b.getBoundingClientRect().height), width: Math.round(b.getBoundingClientRect().width) })),
      activeTab: active[0] ? active[0].dataset.tab : '', activeLabel: active[0] ? active[0].innerText.trim() : '', activeCount: active.length,
      tabsHost: tabsHost ? { scrollWidth: Math.round(tabsHost.scrollWidth), clientWidth: Math.round(tabsHost.clientWidth), scrollLeft: Math.round(tabsHost.scrollLeft), scrollable: tabsHost.scrollWidth > tabsHost.clientWidth + 1, role: tabsHost.getAttribute('role'), ariaLabel: tabsHost.getAttribute('aria-label') } : null,
      viewButtons: Array.from(document.querySelectorAll('[data-action="channel-view"]')).map((b) => ({ view: b.dataset.view, role: false, pressed: b.getAttribute('aria-pressed'), height: Math.round(b.getBoundingClientRect().height), width: Math.round(b.getBoundingClientRect().width), visible: b.getBoundingClientRect().width > 0 && b.getBoundingClientRect().height > 0 })),
      summaryHeights: Array.from(document.querySelectorAll('[data-role="channel-main"] details > summary')).map((s) => Math.round(s.getBoundingClientRect().height)),
      activeVisible, wrappersOverflowing: wrappers.filter((w) => w.scrollWidth > w.clientWidth + 1).length, badWraps,
      hasError: /页面异常|加载失败/.test(mainText), errorText: /页面异常|加载失败/.test(mainText) ? mainText.slice(0, 260) : '',
      textLength: mainText.length,
      counts: { buttons: main ? main.querySelectorAll('button').length : 0, inputs: main ? main.querySelectorAll('input,select,textarea').length : 0, tables: main ? main.querySelectorAll('table').length : 0 },
    };
  })()`);
  const loginAndReset = async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }, sid);
    await send('Page.navigate', { url: base + '/#/login' }, sid);
    for (let i = 0; i < 70; i += 1) { await sleep(150); try { if (await ev('document.readyState') === 'complete') break; } catch (error) { /* retry */ } }
    await sleep(750);
    const seeded = await ev(`(async () => { const mock = (await import('/src/js/api/mock-api.js')).default; mock.bootstrap(); const r = await mock.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: true }); localStorage.removeItem('sxg:channel:state'); return { ok: r.ok, error: r.error ? r.error.message : '', session: !!localStorage.getItem('sxg:session') }; })()`);
    check('前置：种子账号登录成功 + 清空渠道演示状态（得到干净种子）', seeded.ok === true && seeded.session === true, JSON.stringify(seeded));
  };
  const contentCheck = async (label, view, tab) => {
    const spec = CONTENT[view + ':' + tab];
    const missing = [];
    for (const sel of spec.sel) { if (!(await ev(`!!document.querySelector(${JSON.stringify(sel)})`))) missing.push(sel); }
    const text = await ev(`(document.querySelector('[data-role="channel-main"]')||{innerText:''}).innerText`);
    for (const t of spec.text) { if (!text.includes(t)) missing.push('text:' + t); }
    check(label + ' 关键内容块齐全（表单/表格/操作入口）', missing.length === 0, '缺失: ' + missing.join(', '));
  };

  /* ================= Phase A · 桌面 1280×800：深链 + 刷新 + 逐页量测/截图 ================= */
  await loginAndReset();
  for (const view of Object.keys(VIEW_TABS)) {
    evidence.desktop[view] = {};
    for (const tab of VIEW_TABS[view]) {
      const label = view + '/' + tab;
      await nav(hashFor(view, tab));
      const m = await measure();
      evidence.desktop[view][tab] = m;
      await shot(`split-${view}-${tab}-desktop.png`);
      check(`桌面 ${label}：深链进入且仅当前页签选中（aria-selected）`, m.activeTab === tab && m.activeCount === 1 && m.activeLabel === TAB_LABELS[tab], JSON.stringify({ activeTab: m.activeTab, activeCount: m.activeCount, activeLabel: m.activeLabel }));
      check(`桌面 ${label}：页签列表仅显示当前视角有权限的页签`, JSON.stringify(m.tabs.map((t) => t.id)) === JSON.stringify(VIEW_TABS[view]) && m.tabs.every((t) => t.label === TAB_LABELS[t.id] && t.role === 'tab'), JSON.stringify(m.tabs));
      check(`桌面 ${label}：仅渲染当前页签内容（单一 tabview，无页面异常）`, m.tabviews.length === 1 && m.tabviews[0] === tab && !m.hasError, JSON.stringify({ tabviews: m.tabviews, error: m.errorText }));
      check(`桌面 ${label}：无横向溢出（scrollWidth ≤ innerWidth+1）`, !m.horizontalOverflow, `docW=${m.docScrollWidth} innerW=${m.innerWidth}`);
      check(`桌面 ${label}：URL 保留 view/tab 深链参数`, m.hash.includes('view=' + view) && m.hash.includes('tab=' + tab), m.hash);
      const base = `桌面 ${label}：`;
      const spec = CONTENT[view + ':' + tab]; let miss = 0;
      for (const sel of spec.sel) { if (!(await ev(`!!document.querySelector(${JSON.stringify(sel)})`))) { miss += 1; check(base + '入口存在 ' + sel, false); } }
      const textNow = await ev(`(document.querySelector('[data-role="channel-main"]')||{innerText:''}).innerText`);
      for (const t of spec.text) { if (!textNow.includes(t)) { miss += 1; check(base + '文案存在「' + t + '」', false); } }
      check(`桌面 ${label}：关键内容块齐全（表单/表格/操作入口 ${spec.sel.length + spec.text.length} 项）`, miss === 0, '缺失 ' + miss + ' 项');
    }
  }
  check('桌面平台 admin 初始无审计数据时给出明确空态（非异常）', (await (async () => { await nav(hashFor('platform', 'admin')); return ev(`(function(){ const t=(document.querySelector('[data-role="channel-main"]')||{innerText:''}).innerText; return !/页面异常|加载失败/.test(t) && t.includes('暂无审计记录'); })()`); })()) === true);

  /* ---- 旧入口 / 旧 query / 别名 / 无权限 / 未知页签 ---- */
  await nav('#/channel');
  let m = await measure();
  check('旧入口 #/channel 可正常进入：默认商家概览', m.activeTab === 'overview' && m.activeCount === 1 && m.tabs.length === 6 && !m.hasError, JSON.stringify({ hash: m.hash, active: m.activeTab }));
  check('旧入口进入后 URL 自动规范为可刷新深链', /^#\/channel\?view=merchant&tab=overview$/.test(m.hash), m.hash);
  await nav('#/channel?view=merchant&tab=review');
  m = await measure();
  check('旧页签别名 review → 成员与邀请（members）', m.activeTab === 'members' && m.hash.includes('tab=members') && !m.hasError, JSON.stringify({ hash: m.hash, active: m.activeTab }));
  await nav('#/channel?view=merchant&tab=levels');
  m = await measure();
  check('旧页签别名 levels → 价格与等级（pricing）', m.activeTab === 'pricing' && m.hash.includes('tab=pricing') && !m.hasError, JSON.stringify({ hash: m.hash, active: m.activeTab }));
  await nav('#/channel?view=member&merchant=m-demo-a&member=u-bob&tab=pricing');
  m = await measure();
  const memberSelVal = await ev(`(document.querySelector('[data-role="channel-member-select"]')||{}).value || ''`);
  check('旧 query（view=member&merchant&member&tab）兼容：成员 Bob 渠道价页', m.activeTab === 'pricing' && memberSelVal === 'u-bob' && m.hash.includes('member=u-bob') && m.hash.includes('tab=pricing') && !m.hasError, JSON.stringify({ hash: m.hash, memberSelVal, active: m.activeTab }));
  await nav('#/channel?view=merchant&tab=admin');
  m = await measure();
  check('商家视角直改 URL tab=admin：只显示无权限提示，不渲染平台数据', m.activeTab === '' && m.activeCount === 0 && (await ev(`!!document.querySelector('[data-role="channel-tab-denied"]')`)) && !(await ev(`!!document.querySelector('[data-role="platform-merchant-row"]')`)) && m.tabviews[0] === 'denied', JSON.stringify({ tabviews: m.tabviews, active: m.activeTab }));
  check('商家视角页签栏不出现「平台管理」', !m.tabs.some((t) => t.id === 'admin') && m.tabs.length === 6);
  await click('[data-role="channel-tab-denied"] [data-action="channel-tab"][data-tab="overview"]');
  m = await measure();
  check('无权限提示页「返回概览」可回到概览并恢复 URL', m.activeTab === 'overview' && m.hash.includes('tab=overview') && !m.hasError, m.hash);
  await nav('#/channel?view=member&tab=finance');
  m = await measure();
  check('成员视角 tab=finance：无权限提示且不加载结算配置', m.activeCount === 0 && m.tabs.length === 4 && (await ev(`!!document.querySelector('[data-role="channel-tab-denied"]')`)) && !(await ev(`!!document.querySelector('[data-role="settle-cfg-cycle"]')`)) && m.tabviews[0] === 'denied');
  await nav('#/channel?view=platform&tab=members');
  m = await measure();
  check('平台视角 tab=members：无权限提示且不加载成员/价格数据', m.activeCount === 0 && m.tabs.length === 2 && (await ev(`!!document.querySelector('[data-role="channel-tab-denied"]')`)) && !(await ev(`!!document.querySelector('[data-role="channel-member-row"]')`)) && m.tabviews[0] === 'denied');
  await nav('#/channel?view=merchant&tab=not-a-tab');
  m = await measure();
  check('未知页签：给出提示并回退概览（不白屏/不异常）', m.activeTab === 'overview' && (await ev(`!!document.querySelector('[data-role="channel-tab-notice"]')`)) && m.hash.includes('tab=overview') && !m.hasError, JSON.stringify({ hash: m.hash, active: m.activeTab }));

  /* ---- 点击切换即时更新 + URL 保留 + 刷新还原 + 键盘 ---- */
  await nav('#/channel');
  const clickTrace = [];
  for (const tab of ['members', 'pricing', 'rebates', 'finance', 'tax', 'overview']) {
    const ok = await click(`[data-role="channel-tab"][data-tab="${tab}"]`);
    const cur = await measure();
    clickTrace.push({ tab, ok, hash: cur.hash, active: cur.activeTab, tabviews: cur.tabviews });
    check(`点击页签「${TAB_LABELS[tab]}」：即时切换内容并保留 URL tab=${tab}`, ok && cur.activeTab === tab && cur.hash.includes('tab=' + tab) && cur.tabviews[0] === tab && !cur.hasError, JSON.stringify(clickTrace[clickTrace.length - 1]));
  }
  evidence.clickTrace = clickTrace;
  await click('[data-role="channel-tab"][data-tab="tax"]');
  await reload();
  m = await measure();
  check('刷新当前深链后仍停留在「税务配置」页签（URL 保留）', m.activeTab === 'tax' && m.tabviews[0] === 'tax' && m.hash.includes('tab=tax') && !m.hasError, JSON.stringify({ hash: m.hash, active: m.activeTab }));
  await nav('#/channel?view=member&merchant=m-demo-a&member=u-alice&tab=rebates');
  await reload();
  m = await measure();
  check('成员深链（含 merchant/member/tab）刷新后原样还原', m.activeTab === 'rebates' && m.hash.includes('view=member') && m.hash.includes('member=u-alice') && m.hash.includes('tab=rebates') && m.tabviews[0] === 'rebates' && !m.hasError, m.hash);
  // 键盘：ArrowRight / End / Home 在页签间移动并即时激活
  await nav('#/channel');
  await ev(`(function(){ const b=document.querySelector('[data-role="channel-tab"][data-tab="overview"]'); if(b) b.focus(); b.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true})); })()`); await sleep(250);
  let kb = await measure();
  check('键盘 ArrowRight：概览 → 成员与邀请 并激活', kb.activeTab === 'members' && kb.hash.includes('tab=members'), JSON.stringify({ active: kb.activeTab, hash: kb.hash }));
  await ev(`(function(){ const b=document.querySelector('[data-role="channel-tab"][data-tab="members"]'); if(b) b.focus(); b.dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true,cancelable:true})); })()`); await sleep(250);
  kb = await measure();
  check('键盘 End：跳到当前视角最后一个页签（税务配置）', kb.activeTab === 'tax' && kb.hash.includes('tab=tax') && kb.tabs[kb.tabs.length - 1].tabindex === '0', JSON.stringify({ active: kb.activeTab, hash: kb.hash }));
  await ev(`(function(){ const b=document.querySelector('[data-role="channel-tab"][data-tab="tax"]'); if(b) b.focus(); b.dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true,cancelable:true})); })()`); await sleep(250);
  kb = await measure();
  check('键盘 Home：回到概览', kb.activeTab === 'overview' && kb.hash.includes('tab=overview'), JSON.stringify({ active: kb.activeTab, hash: kb.hash }));

  /* ================= Phase A2 · 移动 390×844：全部子页量测/截图/横向滚动 ================= */
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sid);
  await sleep(350);
  for (const view of Object.keys(VIEW_TABS)) {
    evidence.mobile[view] = {};
    for (const tab of VIEW_TABS[view]) {
      const label = view + '/' + tab;
      await nav(hashFor(view, tab));
      const mm = await measure();
      evidence.mobile[view][tab] = mm;
      await shot(`split-${view}-${tab}-mobile.png`);
      check(`移动 ${label}：深链进入且仅当前页签选中`, mm.activeTab === tab && mm.activeCount === 1 && mm.activeLabel === TAB_LABELS[tab], JSON.stringify({ activeTab: mm.activeTab, activeCount: mm.activeCount }));
      check(`移动 ${label}：无横向溢出（页面不撑破）`, !mm.horizontalOverflow, `docW=${mm.docScrollWidth} innerW=${mm.innerWidth}`);
      check(`移动 ${label}：仅渲染当前页签内容、无异常`, mm.tabviews.length === 1 && mm.tabviews[0] === tab && !mm.hasError, JSON.stringify({ tabviews: mm.tabviews, error: mm.errorText, tabs: mm.tabs }));
      check(`移动 ${label}：当前页签完整可见（tabs 容器内）`, mm.activeVisible === true, JSON.stringify({ activeVisible: mm.activeVisible, host: mm.tabsHost }));
      check(`移动 ${label}：页签触控高度 ≥ 44px（F-05）`, mm.tabs.every((t) => t.height >= 44), JSON.stringify(mm.tabs.map((t) => [t.id, t.height])));
      check(`移动 ${label}：角色切换按钮（商家/成员/平台）触控高度 ≥ 44px（F-05）`, mm.viewButtons.length === 3 && mm.viewButtons.every((b) => b.visible && b.height >= 44 && b.width > 0), JSON.stringify(mm.viewButtons));
      check(`移动 ${label}：表格滚动容器不超出视口（badWraps=0）`, mm.badWraps === 0, 'badWraps=' + mm.badWraps);
    }
  }
  const mMerchant = evidence.mobile.merchant;
  check('移动商家视角：6 个页签横向可滚动（scrollWidth > clientWidth）且容器为 tablist', mMerchant.overview.tabsHost.scrollable === true && mMerchant.overview.tabsHost.role === 'tablist', JSON.stringify(mMerchant.overview.tabsHost));
  check('移动商家「税务配置」：最后一个页签激活后 tabs 已自动横向滚动到可见区（scrollLeft > 0）', mMerchant.tax.tabsHost.scrollLeft > 0 && mMerchant.tax.activeVisible === true, JSON.stringify(mMerchant.tax.tabsHost));
  check('移动商家「价格与等级」：宽表格在滚动容器内横向滚动（wrapper 溢出但不撑破页面）', mMerchant.pricing.wrappersOverflowing >= 1 && !mMerchant.pricing.horizontalOverflow, JSON.stringify({ wr: mMerchant.pricing.wrappersOverflowing, overflow: mMerchant.pricing.horizontalOverflow }));
  check('移动商家「成员与邀请」：可折叠 details 摘要触控高度 ≥ 44px（F-05 触控可达）', mMerchant.members.summaryHeights.length >= 5 && mMerchant.members.summaryHeights.every((h) => h >= 44), JSON.stringify(mMerchant.members.summaryHeights));
  check('移动成员/平台视角：页签数分别为 4 / 2，且无横向溢出', evidence.mobile.member.overview.tabs.length === 4 && evidence.mobile.platform.overview.tabs.length === 2 && !evidence.mobile.member.overview.horizontalOverflow && !evidence.mobile.platform.overview.horizontalOverflow);
  check('移动端「成员中心-概览」关键卡片/表格可读（无异常、有内容）', !evidence.mobile.member.overview.hasError && evidence.mobile.member.overview.cardCount >= 2);
  // 移动端真点切换：从概览依次点到最后「税务配置」，确认内容与 URL 同步、active 滚入可见
  await nav('#/channel');
  for (const tab of ['members', 'pricing', 'rebates', 'finance', 'tax']) { await click(`[data-role="channel-tab"][data-tab="${tab}"]`); await sleep(160); }
  m = await measure();
  check('移动端真点切换至「税务配置」：内容/URL/可见性同步', m.activeTab === 'tax' && m.tabviews[0] === 'tax' && m.hash.includes('tab=tax') && m.activeVisible === true && m.tabsHost.scrollLeft > 0, JSON.stringify({ active: m.activeTab, hash: m.hash, activeVisible: m.activeVisible, scrollLeft: m.tabsHost.scrollLeft }));
  await shot('split-merchant-tax-mobile-scrolled.png');

  /* ================= Phase B · 桌面核心功能真点（数据隔离与操作回归） ================= */
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }, sid);
  await sleep(300);
  const step = async (name, fn) => { try { const r = await fn(); evidence.interactions.push({ name, ok: Boolean(r && r.ok !== false), detail: r && r.detail ? r.detail : '' }); return r; } catch (e) { evidence.interactions.push({ name, ok: false, detail: String(e && e.message || e) }); check('交互「' + name + '」未抛异常', false, String(e && e.message || e)); return { ok: false }; } };
  let state = {};

  await step('商家概览快捷入口 → 成员与邀请', async () => {
    await nav('#/channel');
    const clicked = await click('[data-role="channel-overview-shortcuts"] [data-action="channel-tab"][data-tab="members"]');
    const cur = await measure();
    const ok = clicked && cur.activeTab === 'members' && cur.hash.includes('tab=members') && cur.tabviews[0] === 'members';
    check('概览「快捷入口」点击成员与邀请 → 切换页签并同步 URL', ok, JSON.stringify({ active: cur.activeTab, hash: cur.hash }));
    return { ok };
  });

  await step('成员申请提交 + 拒绝（members）', async () => {
    await nav('#/channel?view=merchant&tab=members');
    const before = await ev(`document.querySelectorAll('[data-role="channel-pending-row"]').length`);
    await ev(`(function(){ const a=document.querySelector('[data-role="channel-apply-details"]'); if(a) a.open=true; const b=document.querySelector('[data-role="channel-member-more"][data-member="u-bob"]'); if(b) b.open=true; return true; })()`);
    await sleep(220);
    const moreVisible = await ev(`(function(){ const el=document.querySelector('[data-role="special-price-yuan"][data-member="u-bob"]'); if(!el) return false; const r=el.getBoundingClientRect(); return r.width>0 && r.height>0; })()`);
    check('成员与邀请：高级「更多设置」details 可展开，成员特殊价/返点控件真实可见', moreVisible === true);
    const applyVisible = await ev(`(function(){ const el=document.querySelector('[data-role="apply-subjectId"]'); if(!el) return false; const r=el.getBoundingClientRect(); return r.width>0 && r.height>0; })()`);
    check('成员与邀请：「模拟新申请」details 可展开，申请表单真实可见', applyVisible === true);
    await setVal('[data-role="apply-subjectId"]', 'u-grace');
    await setVal('[data-role="apply-name"]', 'Grace 冒烟');
    await click('[data-action="channel-apply"]');
    const toast1 = await waitToast('成员申请已提交');
    const afterApply = await waitUntil(`document.querySelectorAll('[data-role="channel-pending-row"]').length === ${before + 1}`, 3000);
    const newMember = await ev(`(function(){ const rows=Array.from(document.querySelectorAll('[data-role="channel-pending-row"]')); const r=rows.find((x)=>x.innerText.includes('Grace 冒烟')); return r?r.dataset.member:''; })()`);
    if (newMember) {
      await setVal(`[data-role="reject-reason"][data-member="${newMember}"]`, '冒烟测试拒绝');
      await click(`[data-action="channel-reject"][data-member="${newMember}"]`);
    }
    const toast2 = await waitToast('已拒绝申请');
    const afterReject = await waitUntil(`document.querySelectorAll('[data-role="channel-pending-row"]').length === ${before}`, 3000);
    const ok = moreVisible && applyVisible && /成员申请已提交/.test(toast1) && afterApply && Boolean(newMember) && /已拒绝申请/.test(toast2) && afterReject;
    check('成员与邀请：模拟新申请提交成功（待审 +1）→ 拒绝成功（待审恢复）', ok, JSON.stringify({ before, newMember, toast1, toast2 }));
    return { ok, detail: (newMember || '') + ' ' + toast1 + ' / ' + toast2 };
  });

  await step('价格与等级：新建等级 + 保存价格规则', async () => {
    await nav('#/channel?view=merchant&tab=pricing');
    const levelsBefore = await ev(`document.querySelectorAll('[data-role="channel-level-row"]').length`);
    const rulesBefore = await ev(`document.querySelectorAll('[data-role="channel-price-rule-row"]').length`);
    await setVal('[data-role="level-name"]', '冒烟等级');
    await setVal('[data-role="level-code"]', 'SMOKE');
    await setVal('[data-role="level-rebate-bp"]', '150');
    await setVal('[data-role="level-prices"]', 'p-a1=9.90');
    await click('[data-action="channel-create-level"]');
    const toast1 = await waitToast('已新建等级：冒烟等级');
    const levelsOk = await waitUntil(`document.querySelectorAll('[data-role="channel-level-row"]').length === ${levelsBefore + 1} && document.querySelector('[data-role="channel-main"]').innerText.includes('冒烟等级')`, 3000);
    // 新建等级会同时生成对应等级价规则（8→9），再新增个人特殊价规则（9→10）；按实际行数计数，避免把两步增量混为一步
    const rulesAfterLevel = await ev(`document.querySelectorAll('[data-role="channel-price-rule-row"]').length`);
    await setVal('[data-role="price-rule-product"]', 'p-a3');
    await setVal('[data-role="price-rule-member"]', 'u-bob');
    await setVal('[data-role="price-rule-yuan"]', '18.50');
    await click('[data-action="channel-set-price-rule"]');
    const toast2 = await waitToast('价格规则已保存');
    const rulesOk = await waitUntil(`document.querySelectorAll('[data-role="channel-price-rule-row"]').length === ${rulesAfterLevel + 1}`, 3000);
    const ok = /已新建等级：冒烟等级/.test(toast1) && levelsOk && rulesAfterLevel === rulesBefore + 1 && /价格规则已保存/.test(toast2) && rulesOk;
    check('价格与等级：新建等级（2→3，含等级价规则 8→9）+ 保存个人特殊价格规则（u-bob/p-a3=18.50 元，9→10）真跑成功', ok, JSON.stringify({ levelsBefore, rulesBefore, rulesAfterLevel, toast1, toast2 }));
    await shot('split-merchant-pricing-after-create-desktop.png');
    return { ok, detail: toast1 + ' / ' + toast2 };
  });

  await step('成员下单（u-bob）+ 成员页演示支付', async () => {
    await nav('#/channel?view=member&merchant=m-demo-a&member=u-bob&tab=pricing');
    await setVal('[data-role="member-order-qty"]', '1');
    await click('[data-action="channel-create-order"]');
    const toast1 = await waitToast('已创建渠道采购单（待支付）');
    await click('[data-role="channel-tab"][data-tab="rebates"]');
    const exists = await waitUntil(`!!document.querySelector('[data-role="channel-member-order"][data-status="pending-payment"]')`, 3000);
    state.orderId = await ev(`(function(){ const el=document.querySelector('[data-role="channel-member-order"][data-status="pending-payment"]'); return el?el.dataset.order:''; })()`);
    let toast2 = '';
    if (state.orderId) {
      await click(`[data-role="channel-member-order"][data-order="${state.orderId}"] [data-action="channel-pay-order"]`);
      toast2 = await waitToast('演示支付成功');
      await waitUntil(`!!document.querySelector('[data-role="channel-member-order"][data-order="${state.orderId}"][data-status="paid"]')`, 3000);
    }
    const paid = await ev(`!!document.querySelector('[data-role="channel-member-order"][data-order="${state.orderId}"][data-status="paid"]')`);
    const ok = /已创建渠道采购单/.test(toast1) && exists && paid && /演示支付成功/.test(toast2);
    check('成员下单：创建渠道采购单（u-bob）→ 演示支付成功（订单转 paid）', ok, JSON.stringify({ orderId: state.orderId, toast1, toast2 }));
    return { ok, detail: (state.orderId || '') + ' ' + toast1 + ' / ' + toast2 };
  });

  await step('成员 u-alice 查看我的返点（一级）', async () => {
    await setVal('[data-role="channel-member-select"]', 'u-alice');
    const got = await waitUntil(`document.querySelectorAll('[data-role="channel-my-rebate-row"][data-type="referral-l1"]').length >= 1`, 3500);
    const mm = await measure();
    const ok = got && mm.activeTab === 'rebates' && mm.hash.includes('member=u-alice') && !mm.hasError;
    check('成员 u-alice：我的返点明细出现 u-bob 订单生成的 referral-l1 流水', ok, JSON.stringify({ active: mm.activeTab, hash: mm.hash, rows: await ev(`document.querySelectorAll('[data-role="channel-my-rebate-row"]').length`) }));
    await shot('split-member-rebates-populated-desktop.png');
    return { ok };
  });

  await step('商家返点：确认 → 批量结算 → 全额退款冲正 → 退款记录', async () => {
    await nav('#/channel?view=merchant&tab=rebates');
    const hasRebate = await waitUntil(`!!document.querySelector('[data-role="channel-rebate-row"][data-type="referral-l1"][data-status="pending-confirm"]')`, 3000);
    let toastConfirm = ''; let toastSettle = ''; let toastRefund = '';
    if (hasRebate) {
      await click('[data-role="channel-rebate-row"][data-type="referral-l1"][data-status="pending-confirm"] [data-action="channel-confirm-rebate"]');
      toastConfirm = await waitToast('返点已确认');
      await waitUntil(`!!document.querySelector('[data-role="channel-rebate-row"][data-type="referral-l1"][data-status="pending-settle"]')`, 3000);
      await setVal('[data-role="settle-batch-id"]', 'SMOKE-BATCH-1');
      await click('[data-action="channel-settle-all"]');
      toastSettle = await waitToast('批量结算');
      await waitUntil(`!!document.querySelector('[data-role="channel-rebate-row"][data-type="referral-l1"][data-status="settled"]')`, 3000);
    }
    const oid = await ev(`(function(){ const el=document.querySelector('[data-role="channel-order-row"][data-status="paid"]'); return el?el.dataset.order:''; })()`);
    state.merchantOrderId = oid;
    if (oid) {
      await setVal(`[data-refund-type="${oid}"]`, 'full');
      await setVal(`[data-refund-id="${oid}"]`, 'RF-SMOKE-1');
      await click(`[data-action="channel-refund"][data-order="${oid}"]`);
      toastRefund = await waitToast('退款已完成');
      await waitUntil(`!!document.querySelector('[data-role="channel-order-row"][data-order="${oid}"][data-status="refunded"]')`, 3500);
    }
    const refunded = oid ? await ev(`!!document.querySelector('[data-role="channel-order-row"][data-order="${oid}"][data-status="refunded"]')`) : false;
    const refundRow = await ev(`!!document.querySelector('[data-role="channel-refund-row"]')`);
    const reversalOk = await waitUntil(`!!document.querySelector('[data-role="channel-rebate-row"][data-type="reversal"]')`, 3000);
    const mm = await measure();
    const mainText = await ev(`(document.querySelector('[data-role="channel-main"]')||{innerText:''}).innerText`);
    const ok = hasRebate && /返点已确认/.test(toastConfirm) && /批量结算/.test(toastSettle) && refunded && refundRow && reversalOk && /已结算追偿/.test(mainText) && !mm.hasError;
    check('商家返点与订单：确认返点 → 批量结算（SMOKE-BATCH-1）→ 全额退款 → 负向冲正/追偿/退款记录全部成功', ok, JSON.stringify({ hasRebate, toastConfirm, toastSettle, toastRefund, oid, refunded, refundRow, reversalOk }));
    await shot('split-merchant-rebates-populated-desktop.png');
    return { ok, detail: [toastConfirm, toastSettle, toastRefund].join(' / ') };
  });

  await step('财务与结算：保存结算配置 + 批次对账 + CSV 导出', async () => {
    await nav('#/channel?view=merchant&tab=finance');
    await setVal('[data-role="settle-cfg-cycle"]', 'monthly');
    await setVal('[data-role="settle-cfg-method"]', 'offline-bank');
    await setVal('[data-role="settle-cfg-notes"]', '冒烟测试结算');
    await setChecked('[data-role="settle-cfg-allow"]', true);
    await click('[data-action="channel-configure-settlement"]');
    const toast1 = await waitToast('结算配置已保存');
    const cfgOk = await ev(`(function(){ return document.querySelector('[data-role="settle-cfg-cycle"]').value==='monthly' && document.querySelector('[data-role="settle-cfg-notes"]').value==='冒烟测试结算'; })()`);
    const batchOk = await waitUntil(`!!document.querySelector('[data-role="channel-settlement-batch-row"][data-batch="SMOKE-BATCH-1"]')`, 3000);
    const auditCount = await ev(`document.querySelectorAll('[data-role="channel-audit-row"]').length`);
    await click('[data-action="channel-export-csv"][data-kind="rebates"]');
    const toast2 = await waitToast('已生成');
    const taxToast = await (async () => { await click('[data-action="channel-export-csv"][data-kind="tax"]'); return waitToast('已生成'); })();
    const ok = /结算配置已保存/.test(toast1) && cfgOk && batchOk && auditCount > 0 && /已生成/.test(toast2) && /已生成/.test(taxToast);
    check('财务与结算：保存结算配置（月度/线下银行）+ 批次对账可查 + 审计流水写入 + 返点/税务 CSV 导出触发下载', ok, JSON.stringify({ toast1, cfgOk, batchOk, auditCount, toast2, taxToast }));
    await shot('split-merchant-finance-populated-desktop.png');
    return { ok, detail: toast1 + ' / ' + toast2 };
  });

  await step('税务配置：保存商品级税配覆盖 → 生效解析 → 清除回退', async () => {
    await nav('#/channel?view=merchant&tab=tax');
    await setVal('[data-role="taxcfg-product"]', 'p-a1');
    await setVal('[data-role="taxcfg-basis"]', 'tax-excluded');
    await setVal('[data-role="taxcfg-nominal"]', '900');
    await setVal('[data-role="taxcfg-actual"]', '600');
    await setVal('[data-role="taxcfg-conversion"]', '600');
    await click('[data-action="channel-set-tax-config"]');
    const toast1 = await waitToast('商品税配已保存');
    const applied = await waitUntil(`(function(){ const r=document.querySelector('[data-role="channel-tax-effective-row"][data-product="p-a1"]'); const b=r?r.querySelector('[data-role="tax-effective-basis"]'):null; return r && b && r.innerText.includes('商品税配覆盖'); })()`, 3500);
    const cfgRows = await ev(`document.querySelectorAll('[data-role="channel-tax-config-row"]').length`);
    await click('[data-action="channel-clear-tax-config"]');
    const toast2 = await waitToast('已清除 p-a1');
    const reverted = await waitUntil(`(function(){ const r=document.querySelector('[data-role="channel-tax-effective-row"][data-product="p-a1"]'); return r && !r.innerText.includes('商品税配覆盖'); })()`, 3500);
    const ok = /商品税配已保存/.test(toast1) && applied && cfgRows >= 1 && /已清除 p-a1/.test(toast2) && reverted;
    check('税务配置：商品税配覆盖保存 → resolveProductTax 生效来源变更 → 清除后回退（历史记录保留）', ok, JSON.stringify({ toast1, applied, cfgRows, toast2, reverted }));
    return { ok, detail: toast1 + ' / ' + toast2 };
  });

  await step('平台后台：审计筛选 + 启停渠道（写平台审计并恢复）', async () => {
    await nav('#/channel?view=platform&tab=admin');
    const totalBefore = await ev(`document.querySelectorAll('[data-role="platform-audit-row"]').length`);
    const action = await ev(`(function(){ const r=document.querySelector('[data-role="platform-audit-row"]'); return r?r.dataset.action:''; })()`);
    await setVal('[data-role="platform-audit-action"]', action);
    await click('[data-action="platform-filter-audit"]');
    const toast1 = await waitToast('已应用审计筛选条件');
    const filtered = await waitUntil(`(function(){ const rows=Array.from(document.querySelectorAll('[data-role="platform-audit-row"]')); return rows.length>0 && rows.every(r=>r.dataset.action===${JSON.stringify(action)}); })()`, 3000);
    const filterCount = await ev(`document.querySelectorAll('[data-role="platform-audit-row"]').length`);
    await click('[data-action="platform-clear-audit"]');
    const toast2 = await waitToast('已清空审计筛选');
    const restored = await waitUntil(`document.querySelectorAll('[data-role="platform-audit-row"]').length === ${totalBefore}`, 3000);
    await click('[data-role="platform-merchant-row"][data-merchant="m-demo-a"] [data-action="platform-toggle-channel"]');
    const toast3 = await waitToast('已停用 m-demo-a');
    const off = await waitUntil(`!!document.querySelector('[data-role="platform-merchant-row"][data-merchant="m-demo-a"][data-enabled="0"]')`, 3000);
    await click('[data-role="platform-merchant-row"][data-merchant="m-demo-a"] [data-action="platform-toggle-channel"]');
    const toast4 = await waitToast('已启用 m-demo-a');
    const on = await waitUntil(`!!document.querySelector('[data-role="platform-merchant-row"][data-merchant="m-demo-a"][data-enabled="1"]')`, 3000);
    const hasDisabledAudit = await waitUntil(`document.querySelector('[data-role="channel-main"]').innerText.includes('platform.channel.disabled') && document.querySelector('[data-role="channel-main"]').innerText.includes('platform.channel.enabled')`, 3000);
    const ok = totalBefore > 0 && filtered && filterCount > 0 && restored && /已停用 m-demo-a/.test(toast3) && off && /已启用 m-demo-a/.test(toast4) && on && hasDisabledAudit;
    check('平台管理：全量审计有数据 → 按动作筛选命中 → 清空恢复 → 停用/启用商家渠道（幂等恢复并写平台审计）', ok, JSON.stringify({ totalBefore, action, filterCount, toast1, toast2, toast3, toast4, off, on, hasDisabledAudit }));
    await shot('split-platform-admin-audit-desktop.png');
    return { ok, detail: [toast1, toast2, toast3, toast4].join(' / ') };
  });

  await step('视角切换按钮：保留有权限页签 / 无权页签回落概览 / URL 同步', async () => {
    await nav('#/channel?view=merchant&tab=tax');
    await click('[data-action="channel-view"][data-view="member"]');
    let mm = await measure();
    const toMember = mm.activeTab === 'overview' && mm.hash.includes('view=member') && mm.hash.includes('tab=overview') && mm.tabs.length === 4;
    await click('[data-action="channel-view"][data-view="merchant"]');
    await click('[data-role="channel-tab"][data-tab="pricing"]');
    await click('[data-action="channel-view"][data-view="member"]');
    mm = await measure();
    const keepPricing = mm.activeTab === 'pricing' && mm.hash.includes('view=member') && mm.hash.includes('tab=pricing');
    await click('[data-action="channel-view"][data-view="platform"]');
    mm = await measure();
    const toPlatform = mm.activeTab === 'overview' && mm.hash.includes('view=platform') && mm.hash.includes('tab=overview') && mm.tabs.length === 2;
    await click('[data-action="channel-view"][data-view="merchant"]');
    mm = await measure();
    const backMerchant = mm.activeTab === 'overview' && mm.hash.includes('view=merchant') && mm.hash.includes('tab=overview') && mm.tabs.length === 6;
    check('视角切换：商家税务→成员回落概览；成员保留有权限的 pricing；成员→平台回落概览；平台→商家回落概览，URL 同步', toMember && keepPricing && toPlatform && backMerchant, JSON.stringify({ toMember, keepPricing, toPlatform, backMerchant, hash: mm.hash }));
    return { ok: toMember && keepPricing && toPlatform && backMerchant };
  });

  await step('F-01 配合：Toast 不拦截渠道角色切换按钮（真实鼠标事件点击）', async () => {
    const probeHit = async () => ev(`(function(){
      const toast=document.querySelector('[data-role="toast"]'); const root=document.querySelector('[data-role="toast-root"]');
      const btn=Array.from(document.querySelectorAll('[data-action="channel-view"]')).find((b)=>b.dataset.view==='member');
      if(!toast||!root||!btn) return null;
      const r=btn.getBoundingClientRect(); const tr=toast.getBoundingClientRect();
      const cx=Math.round(r.x+r.width/2), cy=Math.round(r.y+r.height/2);
      const top=document.elementFromPoint(cx,cy);
      return { cx, cy, btnH:Math.round(r.height), toastRect:{x:Math.round(tr.x),y:Math.round(tr.y),w:Math.round(tr.width),h:Math.round(tr.height)}, rootPE:getComputedStyle(root).pointerEvents, toastPE:getComputedStyle(toast).pointerEvents, overlaps: cx>=tr.left&&cx<=tr.right&&cy>=tr.top&&cy<=tr.bottom, topTag: top?top.tagName:'', topView: top&&top.dataset?top.dataset.view:'', topClass: top?String(top.className||'').slice(0,60):'' };
    })()`);
    const realClick = async (x, y) => { await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, sid); await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, sid); await sleep(450); };
    // 桌面 1280：右上 Toast 与 hero 角色按钮确实重叠——必须穿透到按钮并成功切换视角
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }, sid); await sleep(280);
    await nav('#/channel?view=merchant&tab=finance');
    await setVal('[data-role="settle-cfg-notes"]', 'Toast 不拦截验证（桌面）');
    await click('[data-action="channel-configure-settlement"]');
    const toastD = await waitUntil(`!!document.querySelector('[data-role="toast"]')`, 2500);
    await sleep(100);
    const hitD = await probeHit();
    let afterD = null;
    if (hitD) { await realClick(hitD.cx, hitD.cy); afterD = await ev(`(function(){ return { hash: location.hash, activeView: Array.from(document.querySelectorAll('[data-action="channel-view"]')).find((b)=>b.className.includes('btn--primary'))?.dataset.view||'', toastVisible: !!document.querySelector('[data-role="toast"]') }; })()`); }
    const okD = toastD && hitD && hitD.overlaps === true && hitD.rootPE === 'none' && hitD.toastPE === 'none' && hitD.topTag === 'BUTTON' && hitD.topView === 'member' && afterD && afterD.activeView === 'member' && afterD.hash.includes('view=member') && afterD.toastVisible === true;
    check('F-01（桌面 1280×800）：成功 Toast 与「成员中心」按钮重叠时 pointer-events=none，elementFromPoint 命中按钮；真实 CDP 鼠标点击后切到成员视角且 Toast 仍显示', okD, JSON.stringify({ hitD, afterD }));
    await shot('split-toast-not-blocking-header-desktop.png');
    // 移动 390：Toast 在顶部居中、角色按钮在其下方；真实坐标点击同样验证不被任何浮层吞掉
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sid); await sleep(320);
    await nav('#/channel?view=merchant&tab=finance');
    await setVal('[data-role="settle-cfg-notes"]', 'Toast 不拦截验证（移动）');
    await click('[data-action="channel-configure-settlement"]');
    const toastM = await waitUntil(`!!document.querySelector('[data-role="toast"]')`, 2500);
    await sleep(100);
    const hitM = await probeHit();
    let afterM = null;
    if (hitM) { await realClick(hitM.cx, hitM.cy); afterM = await ev(`(function(){ return { hash: location.hash, activeView: Array.from(document.querySelectorAll('[data-action="channel-view"]')).find((b)=>b.className.includes('btn--primary'))?.dataset.view||'', toastVisible: !!document.querySelector('[data-role="toast"]') }; })()`); }
    const okM = toastM && hitM && hitM.btnH >= 44 && hitM.rootPE === 'none' && hitM.toastPE === 'none' && hitM.topTag === 'BUTTON' && hitM.topView === 'member' && afterM && afterM.activeView === 'member' && afterM.hash.includes('view=member');
    check('F-01/ F-05（移动 390×844）：角色按钮高度 ≥44px；Toast 可见时按钮 elementFromPoint 命中自身，真实鼠标点击成功切到成员视角', okM, JSON.stringify({ hitM, afterM }));
    await shot('split-toast-not-blocking-header-mobile.png');
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }, sid); await sleep(260);
    return { ok: Boolean(okD && okM), detail: JSON.stringify({ desktop: { overlaps: hitD && hitD.overlaps, toastPE: hitD && hitD.toastPE, topView: hitD && hitD.topView, afterView: afterD && afterD.activeView }, mobile: { btnH: hitM && hitM.btnH, topView: hitM && hitM.topView, afterView: afterM && afterM.activeView } }) };
  });

  await step('全链路后回归：成员 u-alice 返点出现负向冲正（追偿）', async () => {
    await nav('#/channel?view=member&merchant=m-demo-a&member=u-alice&tab=rebates');
    const got = await waitUntil(`!!document.querySelector('[data-role="channel-my-rebate-row"][data-type="reversal"]')`, 3000);
    const text = await ev(`(document.querySelector('[data-role="channel-main"]')||{innerText:''}).innerText`);
    const ok = got && /已结算追偿应收/.test(text) && !(await measure()).hasError;
    check('退款冲正后成员侧：u-alice 我的返点明细出现 reversal 负向冲正与追偿说明', ok);
    return { ok };
  });

  await step('重置演示数据：回到商家概览种子状态并同步 URL', async () => {
    await click('[data-action="channel-reset-demo"]');
    const toastText = await waitToast('演示数据已重置为种子状态');
    const resetOk = await waitUntil(`!!document.querySelector('[data-role="channel-overview-shortcuts"]')`, 3000);
    const mm = await measure();
    const ok = /演示数据已重置为种子状态/.test(toastText) && resetOk && mm.activeTab === 'overview' && mm.hash === '#/channel?view=merchant&tab=overview' && mm.tabs.length === 6 && !mm.hasError;
    check('重置演示数据：写回种子 + 视角回商家 + 页签回概览 + URL 规范（#/channel?view=merchant&tab=overview）', ok, JSON.stringify({ toastText, hash: mm.hash, active: mm.activeTab }));
    return { ok, detail: toastText };
  });

  evidence.finishedAt = new Date().toISOString();
  evidence.exceptions = exceptions; evidence.consoleErrors = consoleErrors;
  check('运行期无未捕获 JS 异常', exceptions.length === 0, JSON.stringify(exceptions.slice(0, 3)));
  check('运行期无 console.error', consoleErrors.length === 0, JSON.stringify(consoleErrors.slice(0, 3)));
  check('截图数量 ≥ 8（桌面+移动逐页 + 交互后）', evidence.screenshots.length >= 8, 'count=' + evidence.screenshots.length);

  /* ---- 高度汇总与目标判定 ---- */
  const d = evidence.desktop; const mb = evidence.mobile;
  const flat = (obj) => Object.entries(obj).map(([view, tabs]) => ({ view, ...Object.fromEntries(Object.entries(tabs).map(([tab, mm]) => [tab, mm.docScrollHeight])) }));
  const h = { desktop: flat(d), mobile: flat(mb), baselineHeights: {} };
  evidence.heights = h;
  const maxDesktopMerchant = Math.max(...Object.values(d.merchant).map((x) => x.docScrollHeight));
  const maxDesktopMember = Math.max(...Object.values(d.member).map((x) => x.docScrollHeight));
  const maxDesktopPlatform = Math.max(...Object.values(d.platform).map((x) => x.docScrollHeight));
  const maxMobileMerchant = Math.max(...Object.values(mb.merchant).map((x) => x.docScrollHeight));
  const maxMobileMember = Math.max(...Object.values(mb.member).map((x) => x.docScrollHeight));
  const maxMobilePlatform = Math.max(...Object.values(mb.platform).map((x) => x.docScrollHeight));
  h.summary = { maxDesktopMerchant, maxDesktopMember, maxDesktopPlatform, maxMobileMerchant, maxMobileMember, maxMobilePlatform };
  const b = evidence.baseline;
  if (b) {
    const oldMerchantDesktop = ['initial', 'members', 'levels', 'referrals', 'rebates', 'tax'].map((k) => (b.desktop.merchant[k] && b.desktop.merchant[k].docScrollHeight) || 0).filter(Boolean);
    const oldMerchantMobile = ['initial', 'members', 'levels', 'referrals', 'rebates', 'tax'].map((k) => (b.mobile.merchant[k] && b.mobile.merchant[k].docScrollHeight) || 0).filter(Boolean);
    const worst = { desktop: { merchantMaxOldTab: Math.max(...oldMerchantDesktop), merchantDefault: oldMerchantDesktop[0], memberSingle: b.desktop.member.docScrollHeight, platformSingle: b.desktop.platform.docScrollHeight }, mobile: { merchantMaxOldTab: Math.max(...oldMerchantMobile), merchantDefault: oldMerchantMobile[0], memberSingle: b.mobile.member.docScrollHeight, platformSingle: b.mobile.platform.docScrollHeight } };
    h.baselineHeights = worst;
    check('桌面：成员视角最重子页 ≤ 原单页 60%（拆分显著缩短）', maxDesktopMember <= Math.round(worst.desktop.memberSingle * 0.6), `${maxDesktopMember} vs 60% of ${worst.desktop.memberSingle} = ${Math.round(worst.desktop.memberSingle * 0.6)}`);
    const maxMainDesktopPlatform = Math.max(...Object.values(d.platform).map((x) => x.mainHeight));
    const oldMainDesktopPlatform = b.desktop.platform.mainHeight || 0;
    check('桌面：平台视角最重子页内容区 ≤ 原主内容区 60%，整页 ≤ 原页 75% 且 ≤1200px（固定页头/页脚/身份条 ~516px 不随拆分减少）', oldMainDesktopPlatform > 0 && maxMainDesktopPlatform <= Math.round(oldMainDesktopPlatform * 0.6) && maxDesktopPlatform <= Math.round(worst.desktop.platformSingle * 0.75) && maxDesktopPlatform <= 1200, `main ${maxMainDesktopPlatform} vs 60% of ${oldMainDesktopPlatform}=${Math.round(oldMainDesktopPlatform * 0.6)}; doc ${maxDesktopPlatform} vs 75% of ${worst.desktop.platformSingle}=${Math.round(worst.desktop.platformSingle * 0.75)}`);
    check('桌面：商家最重子页 ≤ 2200px 且显著短于原商家最重页签（税务 2791）', maxDesktopMerchant <= 2200 && maxDesktopMerchant <= Math.round(worst.desktop.merchantMaxOldTab * 0.8), `${maxDesktopMerchant} vs old max ${worst.desktop.merchantMaxOldTab}, target ≤ min(2200, ${Math.round(worst.desktop.merchantMaxOldTab * 0.8)})`);
    check('移动：成员视角最重子页 ≤ 原单页 60%', maxMobileMember <= Math.round(worst.mobile.memberSingle * 0.6), `${maxMobileMember} vs 60% of ${worst.mobile.memberSingle} = ${Math.round(worst.mobile.memberSingle * 0.6)}`);
    const maxMainMobilePlatform = Math.max(...Object.values(mb.platform).map((x) => x.mainHeight));
    const oldMainMobilePlatform = b.mobile.platform.mainHeight || 0;
    check('移动：平台视角最重子页内容区 ≤ 原主内容区 60%，整页 ≤ 原页 70% 且 ≤2000px', oldMainMobilePlatform > 0 && maxMainMobilePlatform <= Math.round(oldMainMobilePlatform * 0.6) && maxMobilePlatform <= Math.round(worst.mobile.platformSingle * 0.7) && maxMobilePlatform <= 2000, `main ${maxMainMobilePlatform} vs 60% of ${oldMainMobilePlatform}=${Math.round(oldMainMobilePlatform * 0.6)}; doc ${maxMobilePlatform} vs 70% of ${worst.mobile.platformSingle}=${Math.round(worst.mobile.platformSingle * 0.7)}`);
    check('移动：商家最重子页 ≤ 原商家最重页签 60%（税务 5114）', maxMobileMerchant <= Math.round(worst.mobile.merchantMaxOldTab * 0.6), `${maxMobileMerchant} vs 60% of ${worst.mobile.merchantMaxOldTab} = ${Math.round(worst.mobile.merchantMaxOldTab * 0.6)}`);
  }
  fs.writeFileSync(path.join(OUT, 'evidence', 'chrome-split-evidence.json'), JSON.stringify(evidence, null, 2));
  console.log('\n===== SUMMARY =====');
  console.log(JSON.stringify({ pass, fail, heights: h.summary, screenshots: evidence.screenshots.length, interactions: evidence.interactions.map((x) => ({ name: x.name, ok: x.ok })), exceptions: exceptions.length, consoleErrors: consoleErrors.length }, null, 2));
  if (fail > 0) process.exitCode = 1;
}

try { await main(); } catch (error) {
  console.error('CUA ERROR:', error && error.stack || error);
  try { fs.writeFileSync(path.join(OUT, 'evidence', 'chrome-split-evidence.json'), JSON.stringify({ ...evidence, fatal: String(error && error.message || error) }, null, 2)); } catch (e) { /* ignore */ }
  process.exitCode = 1;
} finally {
  try { if (ws) ws.close(); } catch (error) { /* ignore */ }
  try { if (chrome) chrome.kill(); } catch (error) { /* ignore */ }
  try { if (srv) srv.kill(); } catch (error) { /* ignore */ }
  await sleep(450);
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (error) { /* ignore */ }
}
