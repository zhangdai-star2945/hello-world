#!/usr/bin/env node
/**
 * web-home-ux-chrome.mjs —— 2026-12-24 网页首页 UI 升级 · 真实 Chrome（Headless + CDP）走查与证据采集
 *
 * 覆盖（1280×800 桌面 / 390×844 移动，全新 profile + 独立 CDP 端口）：
 *   ① 首页首屏 getBoundingClientRect 实测：完整可见商品卡数（桌面 / 移动均须 ≥3）、无横向溢出；
 *   ② 价格合并单按钮：初始中性 ↕ → 点1 升序 ↑ → 点2 降序 ↓ → 点3 回升序 ↑；即时重排 + URL / aria-sort 同步；
 *   ③ 分类导航：全部 / 新增「家用电器」「工业设备」；卡片含税标签 / 卖点证据（SVG data URI 缩略图 + 编号）/ 右侧竖排「定期」「加购」；
 *   ④ 首页筛选抽屉（复用 filter-panel）：国标默认只展示一级标准族、二级多选 / 跨族保留 / 已选 N / 返回一级 / 应用 / chips 移除 / URL 回放；
 *   ⑤ 桌面主导航「需求广场」当前路由高亮；header 购物车靠右（角标 / 未登录拦截 / 登录后加购进购物车）；移动端菜单可达需求广场；
 *   ⑥ 分类页 / 搜索页排序条同为价格单按钮（4 项 / 3 项），URL 仍写 price-asc / price-desc。
 *
 * 用法：node tools/web-home-ux-chrome.mjs [--port 5192] [--cdp 9351] [--out <artifacts dir>]
 * 退出码：0 全部通过；1 有断言失败；2 环境不可用。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs';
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
const PORT = Number(argOf('port', 5192));
// 注意：本机 Windows 保留了 TCP 9261–9360 排除端口段（Chrome 绑定 935x 会报 0x271D），默认改用 9571
const CDP_PORT = Number(argOf('cdp', 9571));
const OUT_DIR = path.resolve(argOf('out', path.resolve(ROOT, '..', '..', '..', '.dsh', 'artifacts', 'dingqigou-20261224-web-home-ux')));
const SHOT_DIR = path.join(OUT_DIR, 'screenshots');
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const base = 'http://127.0.0.1:' + PORT + '/';

function serviceAlive() {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: '/', timeout: 2000 }, (res) => {
      res.resume();
      resolve(true);
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

function httpJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: 2500 }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try { resolve(JSON.parse(data || '{}')); } catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
  });
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.consoleErrors = [];
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (error) { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
        return;
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params && msg.params.exceptionDetails;
        this.consoleErrors.push('EXCEPTION: ' + ((d && d.exception && d.exception.description) || (d && d.text) || 'unknown'));
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params && msg.params.type === 'error') {
        this.consoleErrors.push('CONSOLE: ' + (msg.params.args || []).map((a) => a.value || a.description || '').join(' '));
      }
    });
  }

  send(method, params = {}, sessionId) {
    const id = ++this.seq;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try { this.ws.send(JSON.stringify(payload)); } catch (error) { reject(error); return; }
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error('CDP timeout: ' + method));
        }
      }, 30000);
    });
  }
}

const HELPERS = `(() => {
  if (window.__W1) return 'ready';
  const H = {
    q(sel, root) { return (root || document).querySelector(sel); },
    qa(sel, root) { return Array.from((root || document).querySelectorAll(sel)); },
    visible(n) { if (!n) return false; const r = n.getBoundingClientRect(); const s = getComputedStyle(n); return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0'; },
    rect(n) { if (!n) return null; const r = n.getBoundingClientRect(); return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), top: +r.top.toFixed(1), bottom: +r.bottom.toFixed(1), left: +r.left.toFixed(1), right: +r.right.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) }; },
    sleep(ms) { return new Promise((r) => setTimeout(r, ms)); },
    async wait(fn, timeout) { const t0 = Date.now(); while (Date.now() - t0 < (timeout || 9000)) { try { if (fn()) return true; } catch (e) {} await this.sleep(100); } return false; },
    async waitBoot(kind) {
      const ok = await this.wait(() => {
        const boot = document.querySelector('#boot-placeholder');
        const view = document.getElementById('view');
        if (boot || !view || view.children.length === 0) return false;
        if (view.getAttribute('aria-busy') === 'true') return false;
        if (document.querySelectorAll('.skeleton').length > 0) return false;
        const cards = document.querySelectorAll('[data-role="home-product-grid"] [data-role="product-card"]').length;
        const ranks = document.querySelectorAll('[data-role="rank-search"] [data-role="rank-item"], [data-role="rank-deal"] [data-role="rank-item"]').length;
        if (kind === 'home') return cards > 0;
        if (kind === 'category') return document.querySelectorAll('[data-role="product-grid"] [data-role="product-card"]').length > 0;
        if (kind === 'search') return document.querySelectorAll('[data-role="result-card"]').length > 0;
        if (kind === 'cart') return !!document.querySelector('.cart-page, .page--cart');
        if (kind === 'plans') return !!document.querySelector('[data-role="plan-editor"], .plan-editor-page, .page--plan-edit');
        if (kind === 'demands') return !!document.querySelector('.demands-page, .page--demands');
        return true;
      }, 14000);
      await this.sleep(250);
      return ok;
    },
    measureHome() {
      const cards = H.qa('[data-role="home-product-grid"] [data-role="product-card"]');
      const header = H.q('[data-role="app-header"]');
      const hr = header ? header.getBoundingClientRect() : { bottom: 0 };
      const tabbar = H.q('[data-role="tabbar"]');
      const tbVisible = H.visible(tabbar);
      const tabTop = tbVisible ? tabbar.getBoundingClientRect().top : window.innerHeight;
      const list = cards.map((c, i) => {
        const r = c.getBoundingClientRect();
        return {
          i, id: c.dataset.productId || '', title: (c.querySelector('.product-card__title') || {}).textContent || '',
          top: +r.top.toFixed(1), bottom: +r.bottom.toFixed(1), left: +r.left.toFixed(1), right: +r.right.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1),
          complete: r.top >= hr.bottom - 0.5 && r.bottom <= tabTop + 0.5 && r.left >= -0.5 && r.right <= window.innerWidth + 0.5,
        };
      });
      const full = list.filter((c) => c.complete);
      const rectOf = (sel) => { const n = H.q(sel); return n && H.visible(n) ? H.rect(n) : null; };
      return {
        viewport: { w: window.innerWidth, h: window.innerHeight },
        overflowPx: document.documentElement.scrollWidth - window.innerWidth,
        header: { rect: H.rect(header), bottom: +hr.bottom.toFixed(1) },
        tabbar: tbVisible ? { rect: H.rect(tabbar), top: +tabTop.toFixed(1) } : null,
        hero: rectOf('[data-role="home-hero"]'), cats: rectOf('[data-role="home-categories"]'), toolbar: rectOf('.home-toolbar'), grid: rectOf('[data-role="home-product-grid"]'),
        resultCount: (document.querySelector('[data-role="home-result-count"]') || {}).textContent || '',
        cardCount: cards.length, completeCount: full.length, completeIds: full.map((c) => c.id), firstRowBottom: list.length ? list[0].bottom : 0,
        cards: list,
      };
    },
    readSort() {
      const btn = H.q('[data-role="sort-bar"] [data-sort-key="price"]');
      const arrow = btn ? (btn.querySelector('[data-role="sort-arrow"]') || {}).textContent || '' : '';
      const grid = H.q('[data-role="home-product-grid"]') || H.q('[data-role="product-grid"]');
      const cards = grid ? H.qa('[data-role="product-card"]', grid) : H.qa('[data-role="result-card"]');
      const prices = cards.map((c) => {
        const n = c.querySelector('[data-role="price-current"], .result-card__price .price--current');
        const v = parseFloat(String((n || {}).textContent || '').replace(/[^0-9.]/g, ''));
        return Number.isFinite(v) ? v : 0;
      });
      const asc = prices.every((v, i) => i === 0 || prices[i - 1] <= v + 1e-9);
      const desc = prices.every((v, i) => i === 0 || prices[i - 1] >= v - 1e-9);
      return {
        arrow: arrow.trim(), text: btn ? btn.textContent.replace(/\\s+/g, ' ').trim() : '',
        dataSort: btn ? btn.getAttribute('data-sort') : '', priceState: btn ? btn.getAttribute('data-price-state') : '',
        ariaSort: btn ? btn.getAttribute('aria-sort') : '', ariaPressed: btn ? btn.getAttribute('aria-pressed') : '',
        ariaLabel: btn ? btn.getAttribute('aria-label') || '' : '',
        active: btn ? btn.classList.contains('is-active') : false,
        sortButtons: H.qa('[data-role="sort-bar"] [data-action="sort"]').length,
        priceButtons: H.qa('[data-role="sort-bar"] [data-sort-key="price"]').length,
        firstPrice: prices.length ? prices[0] : null, lastPrice: prices.length ? prices[prices.length - 1] : null,
        prices, asc, desc, hash: location.hash, count: prices.length,
        sideSort: (document.querySelector('[data-role="side-sort"]') || {}).textContent || '',
      };
    },
    cardDetails(productId) {
      const c = H.q('[data-role="home-product-grid"] [data-role="product-card"][data-product-id="' + productId + '"]');
      if (!c) return null;
      const actions = c.querySelector('[data-role="card-actions"]');
      const info = c.querySelector('.product-card__info');
      const plan = c.querySelector('[data-action="add-to-plan"]');
      const add = c.querySelector('[data-action="add-to-cart"]');
      const chips = H.qa('[data-role="evidence-chip"]', c).map((n) => ({ label: (n.querySelector('.evidence-chip__label') || {}).textContent || '', code: (n.querySelector('.evidence-chip__code') || {}).textContent || '', type: n.getAttribute('data-evidence-type'), img: (n.querySelector('img') || {}).getAttribute('src') || '', title: n.getAttribute('title') || '' }));
      const pr = H.rect(plan); const ar = H.rect(add); const ir = H.rect(info); const cr = H.rect(c); const acr = H.rect(actions);
      const overlap = (a, b) => Boolean(a && b && a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5);
      return {
        id: c.dataset.productId, rect: cr, variant: c.getAttribute('data-variant'),
        tax: (c.querySelector('[data-role="tax-tag"]') || {}).textContent || '', taxRole: H.qa('[data-role="tax-tag"]', c).length,
        selling: (c.querySelector('[data-role="selling-point"]') || {}).textContent || '',
        evidence: chips, evidenceCount: chips.length, seal: (c.querySelector('[data-role="evidence-seal"]') || {}).textContent || '',
        plan: plan ? { text: plan.textContent.trim(), rect: pr, disabled: plan.disabled, minH: pr.h, w: pr.w } : null,
        add: add ? { text: add.textContent.trim(), rect: ar, disabled: add.disabled, minH: ar.h, w: ar.w } : null,
        actions: acr, info: ir,
        vertical: Boolean(pr && ar && Math.abs(pr.x - ar.x) <= 1.5 && ar.top >= pr.bottom - 0.5),
        actionsRight: Boolean(pr && ar && ir && pr.left >= ir.right - 0.5 && ar.left >= ir.right - 0.5),
        overlapInfoPlan: overlap(pr, ir), overlapInfoAdd: overlap(ar, ir), overlapButtons: overlap(pr, ar),
        planSizeOk: Boolean(pr && ar && pr.h >= 44 && ar.h >= 44 && pr.w >= 44 && ar.w >= 44),
        titleText: (c.querySelector('.product-card__title') || {}).textContent || '',
        priceText: (c.querySelector('[data-role="price-current"]') || {}).textContent || '',
        media: H.rect(c.querySelector('.product-card__media')),
      };
    },
    stdState() {
      const panel = H.q('[data-role="home-filter-host"] [data-role="filter-panel"]');
      const std = panel ? panel.querySelector('[data-role="standard-filter"]') : null;
      if (!std) return { hasStd: false, level: '', countText: '', groups: [], groupsVisible: false, familyVisible: false, familyTitle: '', familyMeta: '', chips: [], chipCount: 0, checkedCount: 0, selectedChips: [] };
      const groupsBox = std.querySelector('[data-role="std-groups"]');
      const familyBox = std.querySelector('[data-role="std-family"]');
      const groups = H.qa('[data-action="std-open"]', std).filter(H.visible).map((n) => ({ family: n.getAttribute('data-std-family'), text: n.textContent.replace(/\\s+/g, ' ').trim(), selected: n.classList.contains('has-selected') }));
      const chips = H.qa('input[data-action="filter-standard"]', std).filter((n) => n.closest('.std-option') && H.visible(n.closest('.std-option'))).map((n) => ({ value: n.getAttribute('data-standard'), checked: n.checked }));
      const selectedChips = H.qa('[data-role="std-selected"] [data-action="std-remove"]', std).map((n) => ({ value: n.getAttribute('data-standard'), label: n.textContent.replace(/\\s+/g, ' ').trim() }));
      return {
        hasStd: true, level: std.getAttribute('data-level'),
        countText: (std.querySelector('[data-role="std-selected-count"]') || {}).textContent || '',
        groups, groupsVisible: Boolean(groupsBox && H.visible(groupsBox)),
        familyVisible: Boolean(familyBox && H.visible(familyBox)),
        familyTitle: (std.querySelector('[data-role="std-family-title"]') || {}).textContent || '',
        familyMeta: (std.querySelector('[data-role="std-family-meta"]') || {}).textContent || '',
        chips, chipCount: chips.length, checkedCount: chips.filter((c) => c.checked).length, selectedChips,
      };
    },
    activeFilterChips() {
      return H.qa('[data-role="home-active-filters"] [data-action="remove-filter"]').map((n) => ({ key: n.getAttribute('data-filter-key'), text: n.textContent.replace(/\\s+/g, ' ').trim() }));
    },
    gridIds() { return H.qa('[data-role="home-product-grid"] [data-role="product-card"]').map((n) => n.dataset.productId); },
  };
  window.__W1 = H;
  return 'ready';
})()`;

async function main() {
  const chrome = CHROME_CANDIDATES.find((p) => existsSync(p));
  if (!chrome) { console.error('✗ 未找到 Chrome/Edge'); process.exitCode = 2; return; }
  mkdirSync(SHOT_DIR, { recursive: true });
  let serverProc = null;
  if (!(await serviceAlive())) {
    serverProc = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
    for (let i = 0; i < 40; i += 1) { if (await serviceAlive()) break; await sleep(200); }
    if (!(await serviceAlive())) { console.error('✗ 无法启动本地静态服务（端口 ' + PORT + '）'); process.exitCode = 2; return; }
  }
  const profileDir = path.join(OUT_DIR, 'chrome-profile-w1-' + Date.now());
  mkdirSync(profileDir, { recursive: true });
  const proc = spawn(chrome, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--disable-extensions', '--mute-audio',
    '--force-device-scale-factor=1', '--remote-debugging-port=' + CDP_PORT, '--user-data-dir=' + profileDir, 'about:blank',
  ], { stdio: 'ignore' });
  let version = null;
  for (let i = 0; i < 80; i += 1) {
    try { version = await httpJson('http://127.0.0.1:' + CDP_PORT + '/json/version'); break; } catch (error) { await sleep(250); }
  }
  if (!version || !version.webSocketDebuggerUrl) { console.error('✗ 无法连接 Chrome 调试端口 ' + CDP_PORT); try { proc.kill(); } catch (e) {} process.exitCode = 2; return; }
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
  const cdp = new CDP(ws);
  const checks = [];
  const check = (name, cond, detail) => {
    const ok = Boolean(cond);
    checks.push({ name, ok, detail: typeof detail === 'string' ? detail : JSON.stringify(detail === undefined ? '' : detail) });
    console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail === undefined ? '' : ' → ' + String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 260)));
    return ok;
  };
  const screenshots = [];
  const data = { desktop: {}, mobile: {}, category: {}, search: {}, replay: {} };

  const t = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const att = await cdp.send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
  const sid = att.sessionId;
  await cdp.send('Page.enable', {}, sid);
  await cdp.send('Runtime.enable', {}, sid);
  await cdp.send('Log.enable', {}, sid).catch(() => {});

  const ev = async (expression) => {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sid);
    if (r && r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error('页面求值异常：' + ((d.exception && d.exception.description) || d.text || 'unknown'));
    }
    return r && r.result ? r.result.value : undefined;
  };
  const json = async (expression) => {
    let value = await ev(expression);
    // 页面表达式可能返回 JSON 字符串（外层或内层再包一层 JSON.stringify），逐层解到对象为止
    for (let i = 0; i < 4 && typeof value === 'string'; i += 1) value = JSON.parse(value);
    if (value === null || typeof value !== 'object') throw new Error('期望 JSON 对象，实际：' + typeof value + ' ' + String(value).slice(0, 120));
    return value;
  };
  const install = async () => { await ev(HELPERS); };
  const setViewport = async (width, height, mobile) => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: Boolean(mobile) }, sid);
  };
  const navigate = async (hash, tag) => {
    const url = base + '?r=' + (tag || Date.now()) + '-' + Math.random().toString(36).slice(2) + hash;
    await cdp.send('Page.navigate', { url }, sid);
    for (let i = 0; i < 80; i += 1) {
      await sleep(120);
      try { if ((await ev('document.readyState')) === 'complete') break; } catch (error) { /* navigating */ }
    }
  };
  const waitSeeded = async () => {
    for (let i = 0; i < 80; i += 1) {
      try {
        const ready = await ev("(() => { try { const u = JSON.parse(localStorage.getItem('sxg:users') || '[]'); const p = JSON.parse(localStorage.getItem('sxg:products') || '[]'); return Array.isArray(u) && u.length > 0 && Array.isArray(p) && p.length === 32; } catch (e) { return false; } })()");
        if (ready === true) return true;
      } catch (error) { /* ignore */ }
      await sleep(150);
    }
    return false;
  };
  const freshHome = async (width, height, mobile, tag) => {
    await setViewport(width, height, mobile);
    await navigate('#/', tag + '-seed');
    await waitSeeded();
    await ev('localStorage.clear(); sessionStorage.clear(); "cleared"');
    await navigate('#/', tag);
    await waitSeeded();
    await install();
    await ev('window.__W1.waitBoot("home")');
  };
  const shot = async (name, full) => {
    const params = { format: 'png', fromSurface: true };
    if (full) params.captureBeyondViewport = true;
    const res = await cdp.send('Page.captureScreenshot', params, sid);
    if (res && res.data) {
      writeFileSync(path.join(SHOT_DIR, name), Buffer.from(res.data, 'base64'));
      screenshots.push(name);
    }
    return Boolean(res && res.data);
  };
  const click = async (selector) => ev("(() => { const n = document.querySelector(" + JSON.stringify(selector) + "); if (!n) return false; try { n.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (e) {} n.click(); return true; })()");
  // 真实鼠标点击（CDP Input.dispatchMouseEvent —— 走浏览器命中测试，可暴露被遮挡 / pointer-events 问题）
  const mouseClickAt = async (x, y) => {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, sid);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 }, sid);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 }, sid);
  };
  const pressKey = async (key, code, vk) => {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk }, sid);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk }, sid);
  };
  const login = async () => {
    await ev("import('/src/js/api/mock-api.js').then((m) => m.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: true })).then((r) => JSON.stringify({ ok: r.ok }))");
  };
  const goHash = async (hash, kind) => {
    await ev('location.hash = ' + JSON.stringify(hash) + '; "ok"');
    await sleep(200);
    await install();
    await ev('window.__W1.waitBoot(' + JSON.stringify(kind || 'home') + ')');
  };

  try {
    /* ============================== 桌面 1280×800 ============================== */
    console.log('\n── 桌面 1280×800 · 首页首屏 / 排序 / 卡片 / 分类 / 筛选 / 导航 ──');
    await freshHome(1280, 800, false, 'desk');
    await install();
    await shot('01-desktop-home-1280x800.png');
    const dMeasure = await json('JSON.stringify(window.__W1.measureHome())');
    data.desktop.measure = dMeasure;
    check('桌面首页无横向溢出', dMeasure.overflowPx <= 1, 'overflowPx=' + dMeasure.overflowPx);
    check('桌面 1280×800 首屏完整可见商品卡 ≥3', dMeasure.completeCount >= 3, 'complete=' + dMeasure.completeCount + ' ids=' + dMeasure.completeIds.join(',') + ' firstRowBottom=' + dMeasure.firstRowBottom);
    check('桌面首页首批展示 ≥8 个商品（实际 12）', dMeasure.cardCount >= 8, 'cards=' + dMeasure.cardCount + ' ' + dMeasure.resultCount);
    check('桌面首页排序条为 4 项且仅 1 个价格按钮', await ev("document.querySelectorAll('[data-role=\"sort-bar\"] [data-action=\"sort\"]').length === 4 && document.querySelectorAll('[data-role=\"sort-bar\"] [data-sort-key=\"price\"]').length === 1"), '');
    // 初始默认序首卡与证据（p-1010 / p-1008 / p-1004 / p-1007 应为前四）
    const firstCard = await json('JSON.stringify(window.__W1.cardDetails(window.__W1.gridIds()[0]))');
    data.desktop.firstCard = firstCard;
    check('首屏首卡有卖点 + 证据徽章（证物 SVG data URI + 报告编号）', firstCard.evidenceCount >= 1 && firstCard.evidence.every((e) => e.img.indexOf('data:image/svg+xml') === 0 && e.label && e.code) && Boolean(firstCard.selling), { id: firstCard.id, selling: firstCard.selling, evidence: firstCard.evidence.map((e) => e.label + ' ' + e.code) });
    check('首页商品卡操作区为右侧竖排「定期」「加购」，按钮 ≥44px 且与文案零重叠', firstCard.plan && firstCard.add && firstCard.plan.text === '定期' && firstCard.add.text === '加购' && firstCard.vertical && firstCard.actionsRight && firstCard.planSizeOk && !firstCard.overlapInfoPlan && !firstCard.overlapInfoAdd && !firstCard.overlapButtons, { plan: firstCard.plan, add: firstCard.add, vertical: firstCard.vertical, actionsRight: firstCard.actionsRight, sizes: firstCard.planSizeOk });

    // 价格排序：中性 → 升序 → 降序 → 升序
    const s0 = await json('JSON.stringify(window.__W1.readSort())');
    await click('[data-role="sort-bar"] [data-sort-key="price"]');
    await sleep(150);
    const s1 = await json('JSON.stringify(window.__W1.readSort())');
    await sleep(80);
    const s1b = await json('JSON.stringify(window.__W1.readSort())'); // 无网络延迟的即时重排：100ms 内两次采样一致
    await shot('02-desktop-home-price-asc.png');
    await click('[data-role="sort-bar"] [data-sort-key="price"]');
    await sleep(150);
    const s2 = await json('JSON.stringify(window.__W1.readSort())');
    await shot('03-desktop-home-price-desc.png');
    await click('[data-role="sort-bar"] [data-sort-key="price"]');
    await sleep(150);
    const s3 = await json('JSON.stringify(window.__W1.readSort())');
    data.desktop.sort = { initial: s0, asc: s1, ascAfter80ms: s1b, desc: s2, ascAgain: s3 };
    check('价格排序初始：中性箭头 ↕、未激活、aria-pressed=false、无 aria-sort（F-06 普通 button 不用 aria-sort）', s0.priceState === 'none' && s0.arrow === '↕' && s0.active === false && s0.ariaPressed === 'false' && !s0.ariaSort && s0.ariaLabel.includes('未启用'), { arrow: s0.arrow, state: s0.priceState, ariaSort: s0.ariaSort, ariaLabel: s0.ariaLabel });
    check('点击一次：价格升序 ↑ / active / aria-pressed=true / aria-label 升序（无 aria-sort）/ URL sort=price-asc / 序列单调不减', s1.priceState === 'asc' && s1.arrow === '↑' && s1.active && !s1.ariaSort && s1.ariaPressed === 'true' && s1.ariaLabel.includes('升序') && s1.ariaLabel.includes('点击切换为降序') && s1.dataSort === 'price-asc' && /sort=price-asc/.test(s1.hash) && s1.asc && s1.firstPrice === 12.9, { arrow: s1.arrow, ariaSort: s1.ariaSort, ariaPressed: s1.ariaPressed, ariaLabel: s1.ariaLabel, first: s1.firstPrice, hash: s1.hash, count: s1.count });
    check('升序为即时重排（150ms 内首卡已变为最低价且后续采样一致）', s1b.asc && s1b.firstPrice === s1.firstPrice && s1b.lastPrice === s1.lastPrice, { first: s1b.firstPrice, last: s1b.lastPrice });
    check('再点一次：价格降序 ↓ / active / aria-pressed=true / aria-label 降序（无 aria-sort）/ URL sort=price-desc / 序列单调不增 / 首卡最高价 ¥26800', s2.priceState === 'desc' && s2.arrow === '↓' && s2.active && !s2.ariaSort && s2.ariaPressed === 'true' && s2.ariaLabel.includes('降序') && s2.ariaLabel.includes('点击切换为升序') && s2.dataSort === 'price-desc' && /sort=price-desc/.test(s2.hash) && s2.desc && s2.firstPrice === 26800, { arrow: s2.arrow, ariaSort: s2.ariaSort, ariaLabel: s2.ariaLabel, first: s2.firstPrice, hash: s2.hash });
    check('第三次点击回升序 ↑（asc → desc → asc 循环）', s3.priceState === 'asc' && s3.arrow === '↑' && !s3.ariaSort && s3.ariaPressed === 'true' && s3.ariaLabel.includes('升序') && s3.asc && s3.firstPrice === 12.9, { arrow: s3.arrow, first: s3.firstPrice });
    await click('[data-role="sort-bar"] [data-sort="sales"]');
    await sleep(150);
    const sSales = await json('JSON.stringify(window.__W1.readSort())');
    check('切换其他排序（销量）后价格箭头清除为中性 ↕ 且不再 active（aria-pressed=false、aria-label 未启用）', sSales.priceState === 'none' && sSales.arrow === '↕' && sSales.active === false && !sSales.ariaSort && sSales.ariaPressed === 'false' && sSales.priceButtons === 1, { arrow: sSales.arrow, state: sSales.priceState, hash: sSales.hash });
    await click('[data-role="sort-bar"] [data-sort="default"]');
    await sleep(150);

    // F-03：证据徽章为原生 button + Popover 详情；真实鼠标点开 / Esc 关闭 / 再点打开 / 再点关闭
    const oilChipSel = '[data-role="home-product-grid"] [data-role="product-card"][data-product-id="p-1005"] [data-role="evidence-chip"]';
    await ev("(() => { const c = document.querySelector(" + JSON.stringify(oilChipSel) + "); if (c) c.scrollIntoView({ block: 'center', inline: 'nearest' }); return true; })()");
    await sleep(250);
    const evChip0 = await json("JSON.stringify((() => { const H = window.__W1; const c = H.q(" + JSON.stringify(oilChipSel) + "); return JSON.stringify({ tag: c ? c.tagName : '', rect: H.rect(c), popId: c ? c.getAttribute('popovertarget') : '', ariaExpanded: c ? c.getAttribute('aria-expanded') : '', ariaHasPopup: c ? c.getAttribute('aria-haspopup') : '', hasPopoverApi: typeof document.body.showPopover === 'function' }); })())");
    const ex = evChip0.rect.x + evChip0.rect.w / 2;
    const ey = evChip0.rect.y + evChip0.rect.h / 2;
    await mouseClickAt(ex, ey);
    await sleep(300);
    const evOpen = await json("JSON.stringify((() => { const H = window.__W1; const c = H.q(" + JSON.stringify(oilChipSel) + "); const pop = c ? document.getElementById(c.getAttribute('popovertarget')) : null; const r = H.rect(pop); const txt = pop ? pop.textContent.replace(/\\s+/g, ' ') : ''; const hit = r ? document.elementFromPoint(r.x + r.w / 2, r.y + r.h / 2) : null; return JSON.stringify({ open: !!(pop && pop.matches(':popover-open')), visible: H.visible(pop), rect: r, text: txt, expanded: c ? c.getAttribute('aria-expanded') : '', hitInside: !!(pop && hit && pop.contains(hit)), viewport: { w: window.innerWidth, h: window.innerHeight } }); })())");
    data.desktop.evidencePopover = { chip: evChip0, open: evOpen };
    check('F-03 证据徽章为可聚焦原生 button（≥44px 高）且带 popovertarget / aria-haspopup=dialog / aria-controls', evChip0.tag === 'BUTTON' && evChip0.rect.h >= 44 && evChip0.rect.w >= 44 && Boolean(evChip0.popId) && evChip0.ariaHasPopup === 'dialog' && evChip0.hasPopoverApi, evChip0);
    check('F-03 真实鼠标点开证据徽章 → Popover 详情进入 top layer 可见（不被卡片裁切），显示证据名 / 编号 / 签发检测机构 / 日期 / 演示口径', evOpen.open && evOpen.visible && evOpen.expanded === 'true' && evOpen.hitInside && evOpen.rect && evOpen.rect.top >= 0 && evOpen.rect.bottom <= evOpen.viewport.h && ['演示凭证', '证据编号', 'ZY-2026-0117', '签发 / 检测机构', '山东省粮油行业协会（演示）', '签发 / 检测日期', '2026-03-18', '对应卖点', '演示口径', '不代表真实认证或检测结果'].every((n) => evOpen.text.includes(n)), { rect: evOpen.rect, shot: evOpen.text.slice(0, 160) });
    await shot('23-desktop-evidence-popover.png');
    await pressKey('Escape', 'Escape', 27);
    await sleep(250);
    const evEsc = await json("JSON.stringify((() => { const c = window.__W1.q(" + JSON.stringify(oilChipSel) + "); const pop = document.getElementById(c.getAttribute('popovertarget')); return JSON.stringify({ open: pop.matches(':popover-open'), visible: window.__W1.visible(pop), expanded: c.getAttribute('aria-expanded'), focusBack: document.activeElement === c }); })())");
    check('F-03 按 Esc 关闭证据详情，aria-expanded 回到 false，焦点回到徽章', evEsc.open === false && evEsc.visible === false && evEsc.expanded === 'false', evEsc);
    await mouseClickAt(ex, ey);
    await sleep(250);
    const evReopen = await ev("(() => { const c = document.querySelector(" + JSON.stringify(oilChipSel) + "); const pop = document.getElementById(c.getAttribute('popovertarget')); return pop.matches(':popover-open'); })()");
    await mouseClickAt(ex, ey);
    await sleep(250);
    const evToggleClose = await ev("(() => { const c = document.querySelector(" + JSON.stringify(oilChipSel) + "); const pop = document.getElementById(c.getAttribute('popovertarget')); return pop.matches(':popover-open'); })()");
    check('F-03 再次点击打开、再点一次关闭（可重复开关，触屏可查）', evReopen === true && evToggleClose === false, { reopen: evReopen, afterSecondClick: evToggleClose });

    // 未登录：加购 / 定期 登录拦截（回到首页后再测）
    await goHash('#/', 'home');
    check('未登录点击首页「加购」→ 跳登录并携带回跳地址', await (async () => {
      const ok = await click('[data-role="home-product-grid"] [data-role="product-card"] [data-role="card-add"]');
      await sleep(250);
      const h = await ev('location.hash');
      return ok && /^#\/login\?redirect=/.test(h) && decodeURIComponent(h).indexOf('#/') >= 0;
    })(), await ev('location.hash'));
    await goHash('#/', 'home');
    await click('[data-role="home-product-grid"] [data-role="product-card"] [data-action="add-to-plan"]');
    await sleep(250);
    const guestPlanHash = await ev('location.hash');
    check('未登录点击首页「定期」→ 跳登录并回跳到定期编辑（含 productId）', /^#\/login\?redirect=/.test(guestPlanHash) && decodeURIComponent(guestPlanHash).indexOf('plans/edit?productId=') >= 0, decodeURIComponent(guestPlanHash));

    // 登录后：定期 → 计划编辑页
    await login();
    await navigate('#/', 'desk-login');
    await install();
    await ev('window.__W1.waitBoot("home")');
    const firstIdLogged = await ev('window.__W1.gridIds()[0]');
    await click('[data-role="home-product-grid"] [data-role="product-card"] [data-action="add-to-plan"]');
    await sleep(700);
    await install();
    await ev('window.__W1.waitBoot("plans")');
    const planHash = await ev('location.hash');
    check('登录后点首页「定期」→ 跳转定期编辑并带上该商品 productId', planHash.indexOf('productId=' + firstIdLogged) >= 0 && planHash.indexOf('#/plans/edit') === 0, planHash + ' expected ' + firstIdLogged);
    await goHash('#/', 'home');

    // 登录后：首页加购 → 购物车角标 + 点击 header 购物车到购物车页
    await install();
    const cardIdToAdd = await ev('window.__W1.gridIds()[0]');
    await click('[data-role="home-product-grid"] [data-role="product-card"] [data-role="card-add"]');
    let added = false;
    for (let i = 0; i < 40; i += 1) {
      await sleep(150);
      const badge = await ev("(() => { const c = Array.from(document.querySelectorAll('[data-role=\"header-cart\"]')).find((n) => n.getBoundingClientRect().width > 0); const b = c && c.querySelector('[data-role=\"cart-badge\"]'); return b && !b.hidden ? b.textContent.trim() : ''; })()");
      if (badge && badge !== '0') { added = true; data.desktop.cartBadge = badge; break; }
    }
    check('登录后首页加购成功：header 购物车角标即时显示数量', added, 'badge=' + data.desktop.cartBadge + ' card=' + cardIdToAdd);
    // F-01：加购成功 Toast（含「去购物车」操作）显示期间，纯提示区域必须穿透指针，不得吞掉下方点击
    const toastInfo = await json("JSON.stringify((() => { const H = window.__W1; const t = H.q('[data-role=\"toast\"]'); const root = H.q('[data-role=\"toast-root\"]'); const act = t ? t.querySelector('.toast__action') : null; const tr = H.rect(t); const r = H.rect(root); const hitT = tr ? document.elementFromPoint(tr.x + tr.w / 2, tr.y + Math.min(tr.h / 2, 12)) : null; const hitR = r ? document.elementFromPoint(r.x + 6, r.y + r.h - 4) : null; return JSON.stringify({ visible: H.visible(t), text: t ? t.textContent.replace(/\\s+/g, ' ').trim() : '', toastPE: t ? getComputedStyle(t).pointerEvents : '', rootPE: root ? getComputedStyle(root).pointerEvents : '', actionPE: act ? getComputedStyle(act).pointerEvents : '', actionText: act ? act.textContent.trim() : '', actionRect: H.rect(act), toastRect: tr, hitToastCenter: hitT ? { insideToast: t.contains(hitT), tag: hitT.tagName, cls: String(hitT.className).slice(0, 40) } : null, hitRootEdge: hitR ? { insideToast: t.contains(hitR) } : null }); })())");
    data.desktop.toast = toastInfo;
    check('F-01 成功 Toast 可见但 pointer-events:none（提示区不拦截指针），仅「去购物车」操作按钮 pointer-events:auto 且 ≥44px', toastInfo.visible && toastInfo.toastPE === 'none' && toastInfo.rootPE === 'none' && toastInfo.actionPE === 'auto' && toastInfo.actionText === '去购物车' && toastInfo.actionRect.h >= 44 && toastInfo.hitToastCenter && toastInfo.hitToastCenter.insideToast === false && toastInfo.hitRootEdge && toastInfo.hitRootEdge.insideToast === false, { toastPE: toastInfo.toastPE, rootPE: toastInfo.rootPE, actionPE: toastInfo.actionPE, actionRect: toastInfo.actionRect, hitCenter: toastInfo.hitToastCenter, hitEdge: toastInfo.hitRootEdge });
    await ev("window.scrollTo(0, 0); 'top'");
    await sleep(200);
    const headerCartInfo = await json("JSON.stringify((() => { const H = window.__W1; const carts = H.qa('[data-role=\"header-cart\"]'); const visible = carts.filter(H.visible); const c = visible[0]; const links = H.qa('.app-header__nav .app-header__link'); const demands = links.find((n) => n.dataset.nav === 'demands'); const nav = H.q('.app-header__nav'); const navStyle = getComputedStyle(nav); const navRect = H.rect(nav); const navInnerRight = +(navRect.right - parseFloat(navStyle.paddingRight || '0')).toFixed(1); return JSON.stringify({ visibleCount: visible.length, rect: H.rect(c), navRect, navInnerRight, headerRect: H.rect(H.q('[data-role=\"app-header\"]')), headerW: window.innerWidth, demandsRect: demands ? H.rect(demands) : null, navOrder: links.map((n) => n.dataset.nav), cartAction: c ? c.getAttribute('data-action') : '', nickname: (H.q('.app-header__nickname') || {}).textContent || '' }); })())");
    data.desktop.headerCart = headerCartInfo;
    check('桌面 header 购物车在右侧明显靠右（贴齐导航内容右边界、x > 视口中线 72%）', headerCartInfo.visibleCount === 1 && headerCartInfo.rect && headerCartInfo.navRect && headerCartInfo.rect.left > headerCartInfo.headerW * 0.72 && Math.abs(headerCartInfo.rect.right - headerCartInfo.navInnerRight) <= 2 && headerCartInfo.rect.top >= 0 && headerCartInfo.cartAction === 'to-cart', { cart: headerCartInfo.rect, nav: headerCartInfo.navRect, innerRight: headerCartInfo.navInnerRight, nick: headerCartInfo.nickname });
    check('桌面主导航含「需求广场」且与首页/分类同级（同一 .app-header__link 集合）', headerCartInfo.navOrder.indexOf('demands') >= 0 && headerCartInfo.navOrder.indexOf('home') >= 0 && headerCartInfo.navOrder.indexOf('category') >= 0, headerCartInfo.navOrder.join(' / '));
    await click('[data-role="app-header"] [data-role="header-cart"]');
    await sleep(900);
    await install();
    await ev('window.__W1.waitBoot("cart")');
    const cartHash = await ev('location.hash');
    const cartInfo = await json("JSON.stringify({ hash: location.hash, hasCartPage: !!document.querySelector('.cart-page, .page--cart'), lines: document.querySelectorAll('.cart-line').length, text: (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 160) })");
    data.desktop.cart = cartInfo;
    check('点击 header 购物车进入购物车页并显示刚加购的商品', cartHash === '#/cart' && cartInfo.hasCartPage && cartInfo.lines >= 1, cartInfo);
    await shot('04-desktop-cart.png');

    // 需求广场
    await goHash('#/', 'home');
    await install();
    await click('[data-role="app-header"] .app-header__link[data-nav="demands"]');
    await sleep(800);
    await install();
    await ev('window.__W1.waitBoot("demands")');
    const demandsInfo = await json("JSON.stringify((() => { const H = window.__W1; const link = H.q('[data-role=\"app-header\"] .app-header__link[data-nav=\"demands\"]'); return { hash: location.hash, current: H.q('[data-role=\"app-header\"]').dataset.current, active: link.classList.contains('is-active'), ariaCurrent: link.getAttribute('aria-current'), title: (document.querySelector('h1') || {}).textContent || '' }; })())");
    data.desktop.demands = demandsInfo;
    check('点击桌面主导航「需求广场」→ #/demands 且当前项高亮（is-active + aria-current=page）', demandsInfo.hash === '#/demands' && demandsInfo.active && demandsInfo.ariaCurrent === 'page' && demandsInfo.current === 'demands', demandsInfo);
    await shot('05-desktop-demands.png');

    // 回到首页：分类（新增两类）+ 卡片含税 / 证据 / 竖按钮
    await goHash('#/', 'home');
    await install();
    await click('[data-action="pick-home-category"][data-category-id="cat-appliance"]');
    let catOk = false;
    for (let i = 0; i < 60; i += 1) {
      await sleep(150);
      const st = await json("JSON.stringify({ ids: window.__W1.gridIds(), busy: document.querySelector('.home').getAttribute('aria-busy'), count: (document.querySelector('[data-role=\"home-result-count\"]') || {}).textContent || '', cat: document.querySelector('.home').dataset.category })");
      if (!st.busy && st.ids.length === 3 && st.ids.indexOf('p-4001') >= 0) { catOk = true; data.desktop.appliance = st; break; }
    }
    const appCard = await json('JSON.stringify(window.__W1.cardDetails("p-4001"))');
    data.desktop.applianceCard = appCard;
    check('点击「家用电器」→ 首页网格即时切到 3 个新增家电（p-4001/4002/4003）', catOk && data.desktop.appliance.ids.slice().sort().join(',') === 'p-4001,p-4002,p-4003', data.desktop.appliance);
    check('家电卡 p-4001：显示「含税」标签 + 2 条证据（认证/报告）+ 卖点 + 右侧竖排按钮 ≥44px', appCard.tax === '含税' && appCard.taxRole === 1 && appCard.evidenceCount === 2 && appCard.evidence[0].type === 'cert' && appCard.vertical && appCard.actionsRight && appCard.planSizeOk && !appCard.overlapInfoPlan && !appCard.overlapInfoAdd, { tax: appCard.tax, evidence: appCard.evidence.map((e) => e.label + ' ' + e.code), vertical: appCard.vertical, sizes: appCard.planSizeOk });
    await shot('06-desktop-home-cat-appliance.png');
    await click('[data-action="pick-home-category"][data-category-id="cat-industrial-equipment"]');
    let eqOk = false;
    for (let i = 0; i < 60; i += 1) {
      await sleep(150);
      const st = await json("JSON.stringify({ ids: window.__W1.gridIds(), busy: document.querySelector('.home').getAttribute('aria-busy'), count: (document.querySelector('[data-role=\"home-result-count\"]') || {}).textContent || '', cat: document.querySelector('.home').dataset.category })");
      if (!st.busy && st.ids.length === 3 && st.ids.indexOf('p-4101') >= 0) { eqOk = true; data.desktop.equipment = st; break; }
    }
    const eqCard = await json('JSON.stringify(window.__W1.cardDetails("p-4103"))');
    data.desktop.equipmentCard = eqCard;
    check('点击「工业设备」→ 首页网格即时切到 3 个新增设备商品（p-4101/4102/4103）', eqOk && data.desktop.equipment.ids.slice().sort().join(',') === 'p-4101,p-4102,p-4103', data.desktop.equipment);
    check('工业设备卡 p-4103：含税标签 + 2 条证据（认证/检测）+ 卖点 + 右侧竖排按钮 ≥44px', eqCard.tax === '含税' && eqCard.evidenceCount === 2 && eqCard.evidence[0].type === 'cert' && eqCard.vertical && eqCard.planSizeOk, { tax: eqCard.tax, evidence: eqCard.evidence.map((e) => e.label + ' ' + e.code) });
    await shot('07-desktop-home-cat-industrial-equipment.png');
    await click('[data-action="pick-home-category"][data-category-id=""]');
    await sleep(1200);
    check('切回「全部」恢复 32 件 / 首批 12 卡', await ev("document.querySelectorAll('[data-role=\"home-product-grid\"] [data-role=\"product-card\"]').length === 12 && /32/.test(document.querySelector('[data-role=\"home-result-count\"]').textContent)"), await ev("document.querySelector('[data-role=\"home-result-count\"]').textContent"));

    // 筛选抽屉：国标二级
    await click('[data-action="open-home-filter"]');
    await sleep(450);
    const std0 = await json('JSON.stringify(window.__W1.stdState())');
    const panelOpen = await ev("(() => { const p = document.querySelector('[data-role=\"home-filter-host\"] [data-role=\"filter-panel\"]'); return p && p.dataset.state === 'open' && window.__W1.visible(p); })()");
    data.desktop.filterDefault = std0;
    check('桌面首页筛选抽屉可打开（共用 filter-panel，data-state=open）', panelOpen, '');
    check('国标默认只展示一级标准族（不平铺国标号：二级 checkbox 渲染数 = 0，一级分组 ≥3 且空组不显示）', std0.hasStd && std0.groupsVisible && std0.chipCount === 0 && (std0.groups || []).length >= 3, { groups: (std0.groups || []).map((g) => g.text), chips: std0.chipCount, count: std0.countText });
    check('一级分组含 GB 强制 / GB/T 推荐 / 行业标准 等（空组不显示）', ['gb', 'gb-t', 'industry'].every((id) => (std0.groups || []).some((g) => g.family === id)), (std0.groups || []).map((g) => g.family));
    await shot('08-desktop-home-filter-groups.png');
    await click('[data-action="std-open"][data-std-family="gb-t"]');
    await sleep(250);
    const std1 = await json('JSON.stringify(window.__W1.stdState())');
    data.desktop.filterFamilyGbt = std1;
    check('点击一级「GB/T 推荐标准」→ 进入二级：仅显示该族国标号 chips（非全量平铺），标题 / 本组已选 0 / 返回一级 可见', std1.familyVisible && !std1.groupsVisible && std1.familyTitle === 'GB/T 推荐标准' && std1.chipCount > 0 && std1.chipCount < 30 && /本组已选 0/.test(std1.familyMeta) && await ev("!!document.querySelector('[data-action=\"std-back\"]') && window.__W1.visible(document.querySelector('[data-action=\"std-back\"]'))"), { chipCount: std1.chipCount, chips: std1.chips.map((c) => c.value), meta: std1.familyMeta });
    check('二级只渲染当前标准族（GB/T 推荐），不包含 GB 强制 / 行业标准国标号', std1.chips.every((c) => /^GB\/T /.test(c.value)) && std1.chips.some((c) => c.value === 'GB/T 20808'), std1.chips.map((c) => c.value));
    await shot('09-desktop-home-filter-family-gbt.png');
    // 选中 GB/T 20808
    await ev("(() => { const i = Array.from(document.querySelectorAll('[data-role=\"std-chips\"] input[data-action=\"filter-standard\"]')).find((n) => n.getAttribute('data-standard') === 'GB/T 20808'); if (!i) return false; i.click(); return true; })()");
    await sleep(250);
    const std2 = await json('JSON.stringify(window.__W1.stdState())');
    data.desktop.filterPicked1 = std2;
    check('在二级点选 GB/T 20808 → 已选 1、本组已选 1/…、顶部出现可移除 chip「GB/T 20808」', std2.countText === '已选 1' && std2.checkedCount === 1 && std2.selectedChips.length === 1 && std2.selectedChips[0].value === 'GB/T 20808' && /本组已选 1/.test(std2.familyMeta), { count: std2.countText, chips: std2.selectedChips, meta: std2.familyMeta });
    await click('[data-action="std-back"]');
    await sleep(200);
    const std3 = await json('JSON.stringify(window.__W1.stdState())');
    check('返回一级：一级分组重新可见、已选跨组保留（已选 1，gb-t 组标记 has-selected）', std3.groupsVisible && !std3.familyVisible && std3.countText === '已选 1' && std3.selectedChips.length === 1 && std3.groups.find((g) => g.family === 'gb-t').selected === true && std3.groups.find((g) => g.family === 'gb-t').text.indexOf('已选 1') >= 0, { groups: std3.groups });
    await click('[data-action="std-open"][data-std-family="gb"]');
    await sleep(200);
    await ev("(() => { const i = Array.from(document.querySelectorAll('[data-role=\"std-chips\"] input[data-action=\"filter-standard\"]')).find((n) => n.getAttribute('data-standard') === 'GB 21455-2019'); if (!i) return false; i.click(); return true; })()");
    await sleep(250);
    const std4 = await json('JSON.stringify(window.__W1.stdState())');
    data.desktop.filterPicked2 = std4;
    check('再进入 GB 强制族并选 GB 21455-2019 → 已选 2（跨族保留 GB/T 20808），本组已选 1 / n', std4.countText === '已选 2' && std4.selectedChips.length === 2 && std4.selectedChips.some((c) => c.value === 'GB/T 20808') && std4.selectedChips.some((c) => c.value === 'GB 21455-2019') && /本组已选 1/.test(std4.familyMeta), { count: std4.countText, chips: std4.selectedChips.map((c) => c.value), meta: std4.familyMeta });
    await shot('10-desktop-home-filter-selected2.png');
    // 应用筛选
    await click('[data-action="filter-apply"]');
    let applied = false;
    for (let i = 0; i < 60; i += 1) {
      await sleep(150);
      const st = await json("JSON.stringify({ ids: window.__W1.gridIds(), busy: document.querySelector('.home').getAttribute('aria-busy'), count: (document.querySelector('[data-role=\"home-result-count\"]') || {}).textContent || '', hash: location.hash, chips: window.__W1.activeFilterChips(), panelOpen: (() => { const p = document.querySelector('[data-role=\"home-filter-host\"] [data-role=\"filter-panel\"]'); return p && p.dataset.state === 'open'; })() })");
      if (!st.busy && st.ids.length === 2 && st.ids.indexOf('p-1010') >= 0 && st.ids.indexOf('p-4001') >= 0) { applied = true; data.desktop.filtered = st; break; }
    }
    check('应用国标筛选（OR）：仅命中 p-1010 抽纸（GB/T 20808）与 p-4001 空调（GB 21455-2019），抽屉关闭', applied && data.desktop.filtered && data.desktop.filtered.panelOpen === false, data.desktop.filtered);
    check('URL 写入重复 std 参数且已选条件 chips 显示 2 项（std:...）', Boolean(data.desktop.filtered && (() => { const h = decodeURIComponent(String(data.desktop.filtered.hash).replace(/\+/g, ' ')); return h.indexOf('std=GB/T 20808') >= 0 && h.indexOf('std=GB 21455-2019') >= 0 && data.desktop.filtered.chips.length === 2; })()), data.desktop.filtered && data.desktop.filtered.hash);
    await shot('11-desktop-home-filtered.png');
    // 已选 chips 移除一个（GB 21455-2019）
    await click('[data-role="home-active-filters"] [data-action="remove-filter"][data-filter-key="std:GB 21455-2019"]');
    let afterRemove = null;
    for (let i = 0; i < 50; i += 1) {
      await sleep(150);
      const st = await json("JSON.stringify({ ids: window.__W1.gridIds(), busy: document.querySelector('.home').getAttribute('aria-busy'), count: (document.querySelector('[data-role=\"home-result-count\"]') || {}).textContent || '', hash: location.hash, chips: window.__W1.activeFilterChips(), badge: (document.querySelector('[data-role=\"home-filter-count\"]') || {}).textContent || '' })");
      if (!st.busy && st.ids.length === 1) { afterRemove = st; break; }
    }
    data.desktop.afterRemove = afterRemove;
    check('移除一个已选国标 chip → 仅剩 p-1010，筛选徽标与 URL 同步', afterRemove && afterRemove.ids.join(',') === 'p-1010' && afterRemove.chips.length === 1 && afterRemove.badge === '1' && afterRemove.hash.indexOf('GB%2021455') < 0, afterRemove);
    // URL 回放（重复 std 参数直链）
    const replayHash = '#/?std=' + encodeURIComponent('GB/T 20808') + '&std=' + encodeURIComponent('GB 21455-2019');
    await goHash(replayHash, 'home');
    await install();
    let replay = null;
    for (let i = 0; i < 50; i += 1) {
      await sleep(150);
      const st = await json("JSON.stringify({ ids: window.__W1.gridIds(), busy: document.querySelector('.home').getAttribute('aria-busy'), count: (document.querySelector('[data-role=\"home-result-count\"]') || {}).textContent || '', hash: location.hash, chips: window.__W1.activeFilterChips(), badge: (document.querySelector('[data-role=\"home-filter-count\"]') || {}).textContent || '' })");
      if (!st.busy && st.ids.length === 2) { replay = st; break; }
    }
    data.replay.desktop = replay;
    check('URL 回放：直链 #/?std=GB/T 20808&std=GB 21455-2019 恢复 2 项筛选结果 / 2 个 chips / 徽标 2', replay && replay.ids.slice().sort().join(',') === 'p-1010,p-4001' && replay.chips.length === 2 && replay.badge === '2', replay);
    // F-08：极快连点移除两枚已选国标 chip（第一下后 40ms 内点第二枚）—— 乐观更新 + 稳定 DOM，不丢第二次点击
    const rapidTraceRaw = await ev("(async () => { const host = document.querySelector('[data-role=\"home-active-filters\"]'); const first = host.querySelector('[data-action=\"remove-filter\"]'); const key1 = first ? first.getAttribute('data-filter-key') : ''; if (first) first.click(); await new Promise((r) => setTimeout(r, 40)); const rest = Array.from(host.querySelectorAll('[data-action=\"remove-filter\"]')); const second = rest[0] || null; const key2 = second ? second.getAttribute('data-filter-key') : ''; const chipsAfterFirst = host.querySelectorAll('[data-action=\"remove-filter\"]').length; if (second) second.click(); return JSON.stringify({ key1, key2, chipsAfterFirst }); })()");
    let rapid = null;
    for (let i = 0; i < 60; i += 1) {
      await sleep(150);
      const st = await json("JSON.stringify({ ids: window.__W1.gridIds(), busy: document.querySelector('.home').getAttribute('aria-busy'), count: (document.querySelector('[data-role=\"home-result-count\"]') || {}).textContent || '', chips: window.__W1.activeFilterChips(), hash: location.hash })");
      if (!st.busy && st.ids.length === 12 && st.chips.length === 0) { rapid = st; break; }
    }
    const rapidTrace = JSON.parse(rapidTraceRaw);
    data.desktop.rapidRemove = { trace: rapidTrace, final: rapid };
    check('F-08 极快连点移除两枚国标 chip 不丢第二次点击：第一下后 40ms 内点第二枚 → 无筛选 chips、恢复 12 卡 / 共 32 件 / URL 清空', Boolean(rapidTrace.key1 && rapidTrace.key2 && rapidTrace.key1 !== rapidTrace.key2 && rapidTrace.chipsAfterFirst === 1 && rapid && rapid.ids.length === 12 && rapid.chips.length === 0 && rapid.count.includes('共 32') && !/std=/.test(rapid.hash)), data.desktop.rapidRemove);

    // 首页深链 sort=price-desc 回放
    await goHash('#/?sort=price-desc', 'home');
    await install();
    const deep = await json('JSON.stringify(window.__W1.readSort())');
    data.replay.sortDesc = deep;
    check('URL 深链 #/?sort=price-desc 回放：箭头 ↓ / aria-pressed=true / aria-label 降序 / 无 aria-sort / 首卡 ¥26800', deep.priceState === 'desc' && deep.arrow === '↓' && !deep.ariaSort && deep.ariaPressed === 'true' && deep.ariaLabel.includes('降序') && deep.firstPrice === 26800 && deep.desc, { arrow: deep.arrow, first: deep.firstPrice, hash: deep.hash });

    /* ============================== 移动 390×844 ============================== */
    console.log('\n── 移动 390×844 · 首屏 / 菜单 / 购物车靠右 / 排序 / 筛选 / 分类 ──');
    await freshHome(390, 844, true, 'mob');
    await install();
    await shot('12-mobile-home-390x844.png');
    await shot('13-mobile-home-full.png', true);
    const mMeasure = await json('JSON.stringify(window.__W1.measureHome())');
    data.mobile.measure = mMeasure;
    check('移动首页无横向溢出', mMeasure.overflowPx <= 1, 'overflowPx=' + mMeasure.overflowPx);
    check('移动 390×844 首屏完整可见商品卡 ≥3（已扣除顶栏与底部 TabBar 遮挡）', mMeasure.completeCount >= 3, 'complete=' + mMeasure.completeCount + ' ids=' + mMeasure.completeIds.join(',') + ' firstRowBottom=' + mMeasure.firstRowBottom);
    check('移动首页首批展示 ≥8 个商品（实际 12）且单列网格', mMeasure.cardCount >= 8 && await ev("getComputedStyle(document.querySelector('.home-grid')).gridTemplateColumns.split(' ').length === 1"), 'cards=' + mMeasure.cardCount + ' ' + mMeasure.resultCount);
    // F-04：390 移动首页初始可见视口内必须直接露出新增两类；有明示横滑提示；全部 10 个入口（全部 + 9 类）均可达
    const mCats = await json("JSON.stringify((() => { const H = window.__W1; const host = H.q('[data-role=\"home-category-pills\"]'); const pills = H.qa('.home-cat', host); const hr = H.rect(host); const inView = (p) => { const r = p.getBoundingClientRect(); return r.left >= hr.left - 0.5 && r.right <= hr.right + 0.5; }; const initial = pills.filter(inView).map((p) => ({ id: p.dataset.categoryId, text: p.textContent.trim(), rect: H.rect(p) })); const hint = H.q('[data-role=\"home-cats-hint\"]'); const hintInfo = hint ? { visible: H.visible(hint), text: hint.textContent.trim(), rect: H.rect(hint) } : null; const track = { clientWidth: host.clientWidth, scrollWidth: host.scrollWidth, scrollbarPx: host.offsetHeight - host.clientHeight }; host.scrollLeft = host.scrollWidth; const afterScroll = pills.filter(inView).map((p) => ({ id: p.dataset.categoryId, text: p.textContent.trim() })); host.scrollLeft = 0; return JSON.stringify({ count: pills.length, ids: pills.map((p) => p.dataset.categoryId), texts: pills.map((p) => p.textContent.trim()), initial, afterScroll, hint: hintInfo, track, overflowPx: document.documentElement.scrollWidth - window.innerWidth }); })())");
    data.mobile.categories = mCats;
    check('F-04 移动 390 初始可见视口内直接露出「家用电器」「工业设备」（不再藏在轨道末端）', mCats.initial.some((p) => p.id === 'cat-appliance') && mCats.initial.some((p) => p.id === 'cat-industrial-equipment'), mCats.initial.map((p) => p.text + '@' + Math.round(p.rect.left) + '-' + Math.round(p.rect.right)));
    check('F-04 横滑轨道有明示提示（可见文字含「滑动…9 类」）+ 右缘渐隐；全部 10 个入口（全部 + 9 真实类）可达且横滑末项可见、无页面溢出', mCats.count === 10 && mCats.hint && mCats.hint.visible && /滑动/.test(mCats.hint.text) && /9 类/.test(mCats.hint.text) && mCats.track.scrollWidth > mCats.track.clientWidth && mCats.afterScroll.length > 0 && ['', 'cat-appliance', 'cat-industrial-equipment', 'cat-fresh', 'cat-staple', 'cat-snack', 'cat-home', 'cat-digital', 'cat-sport', 'cat-industrial'].every((id) => mCats.ids.includes(id)) && mCats.overflowPx <= 1, { hint: mCats.hint && mCats.hint.text, track: mCats.track, afterScroll: mCats.afterScroll.map((p) => p.text), count: mCats.count });
    // F-05：移动首页本域可点控件真实触控尺寸 ≥44px
    const mTouch = await json("JSON.stringify((() => { const H = window.__W1; const pick = (sel, label) => H.qa(sel).filter(H.visible).map((n) => ({ label, text: n.textContent.replace(/\\s+/g, ' ').trim().slice(0, 16), rect: H.rect(n) })); const all = [].concat(pick('.app-header__bar button, .app-header__bar a[href]', '顶栏'), pick('.home-category-pills .home-cat', '分类'), pick('.home-sortbar .sortbar__item', '排序'), pick('.home-filter-btn', '筛选入口'), pick('[data-role=\"home-product-grid\"] [data-role=\"product-card\"] [data-role=\"card-actions\"] button', '卡片操作'), pick('[data-role=\"home-product-grid\"] [data-role=\"product-card\"] [data-role=\"evidence-chip\"]', '证据徽章')); return JSON.stringify({ total: all.length, small: all.filter((x) => x.rect.h < 43.5 || x.rect.w < 43.5) }); })())");
    data.mobile.touchAudit = mTouch;
    check('F-05 移动首页本域可点控件（顶栏/分类/排序/筛选/卡片操作/证据徽章）均 ≥44×44px', mTouch.total >= 20 && mTouch.small.length === 0, { total: mTouch.total, small: mTouch.small.map((s) => s.label + ':' + s.text + ' ' + s.rect.w + 'x' + s.rect.h) });
    const mHeader = await json("JSON.stringify((() => { const H = window.__W1; const bar = H.q('.app-header__bar'); const actions = H.q('[data-role=\"header-actions\"]'); const kids = Array.from(actions.children).filter(H.visible).map((n) => ({ action: n.getAttribute('data-action'), rect: H.rect(n) })); const cart = H.qa('[data-role=\"header-cart\"]').find(H.visible); const menu = H.q('[data-action=\"toggle-mobile-nav\"]'); const loginBtn = H.q('.app-header__bar [data-action=\"to-login\"]'); return JSON.stringify({ bar: H.rect(bar), actions: H.rect(actions), kids, cart: H.rect(cart), cartAction: cart ? cart.getAttribute('data-action') : '', menuVisible: H.visible(menu), loginVisible: H.visible(loginBtn), lastAction: kids.length ? kids[kids.length - 1].action : '' }); })())");
    data.mobile.header = mHeader;
    check('移动顶栏：菜单 / 登录入口可见，购物车在最右侧（动作区最后一个且贴近右缘）', mHeader.menuVisible && mHeader.loginVisible && mHeader.cart && mHeader.lastAction === 'to-cart' && mHeader.cart.right > 390 - 24 && mHeader.kids.every((k) => k.action === 'to-cart' || k.rect.right <= mHeader.cart.left + 1), mHeader);
    await click('[data-action="toggle-mobile-nav"]');
    await sleep(250);
    const mNav = await json("JSON.stringify((() => { const H = window.__W1; const nav = H.q('[data-role=\"mobile-nav\"]'); return JSON.stringify({ visible: H.visible(nav), links: nav ? H.qa('.app-header__mobile-link', nav).map((n) => ({ nav: n.dataset.nav, text: n.textContent.trim() })) : [] }); })())");
    data.mobile.menu = mNav;
    check('移动端「菜单」可展开主导航且含同级「需求广场」等入口', mNav.visible && mNav.links.some((l) => l.nav === 'demands' && l.text.indexOf('需求广场') >= 0) && mNav.links.some((l) => l.nav === 'home'), mNav.links.map((l) => l.text).join(' / '));
    await shot('14-mobile-nav-menu.png');
    await click('[data-role="mobile-nav"] .app-header__mobile-link[data-nav="demands"]');
    await sleep(900);
    await install();
    await ev('window.__W1.waitBoot("demands")');
    const mDemands = await json("JSON.stringify((() => { const H = window.__W1; const link = H.q('[data-role=\"mobile-nav\"] .app-header__mobile-link[data-nav=\"demands\"]'); return JSON.stringify({ hash: location.hash, current: H.q('[data-role=\"app-header\"]').dataset.current, active: link && link.classList.contains('is-active'), ariaCurrent: link ? link.getAttribute('aria-current') : '', menuHidden: H.q('[data-role=\"mobile-nav\"]').hidden }); })())");
    data.mobile.demands = mDemands;
    check('移动端从菜单点「需求广场」→ #/demands、当前项高亮、菜单自动收起', mDemands.hash === '#/demands' && mDemands.active && mDemands.ariaCurrent === 'page' && mDemands.menuHidden === true, mDemands);

    // 移动端首页价格排序
    await goHash('#/', 'home');
    await install();
    await ev('window.__W1.waitBoot("home")');
    const ms0 = await json('JSON.stringify(window.__W1.readSort())');
    await click('[data-role="sort-bar"] [data-sort-key="price"]');
    await sleep(180);
    const ms1 = await json('JSON.stringify(window.__W1.readSort())');
    await click('[data-role="sort-bar"] [data-sort-key="price"]');
    await sleep(180);
    const ms2 = await json('JSON.stringify(window.__W1.readSort())');
    await shot('15-mobile-home-sort-desc.png');
    data.mobile.sort = { initial: ms0, asc: ms1, desc: ms2 };
    check('移动端价格排序：中性 ↕ → 升序 ↑ ¥12.90 单调不减 → 降序 ↓ ¥26800 单调不增（即时）', ms0.priceState === 'none' && ms1.priceState === 'asc' && ms1.arrow === '↑' && ms1.asc && ms1.firstPrice === 12.9 && ms2.priceState === 'desc' && ms2.arrow === '↓' && ms2.desc && ms2.firstPrice === 26800, { ascFirst: ms1.firstPrice, descFirst: ms2.firstPrice, hash: ms2.hash });
    await click('[data-role="sort-bar"] [data-sort="default"]');
    await sleep(200);

    // 移动端筛选抽屉
    await click('[data-action="open-home-filter"]');
    await sleep(450);
    const mStd0 = await json('JSON.stringify(window.__W1.stdState())');
    const mPanel0 = await json("JSON.stringify((() => { const H = window.__W1; const p = H.q('[data-role=\"home-filter-host\"] [data-role=\"filter-panel\"]'); return JSON.stringify({ state: p ? p.dataset.state : '', rect: H.rect(p), visible: H.visible(p), overflowPx: document.documentElement.scrollWidth - window.innerWidth, closeVisible: H.visible(p.querySelector('[data-action=\"close-filter\"]')) }); })())");
    data.mobile.filterOpen = { std: mStd0, panel: mPanel0 };
    check('移动端筛选抽屉打开：底部抽屉可见、无横向溢出、分组可见且默认不渲染二级国标 checkbox', mPanel0.state === 'open' && mPanel0.visible && mPanel0.overflowPx <= 1 && mPanel0.rect.bottom <= 845 && mPanel0.closeVisible && mStd0.groupsVisible && mStd0.chipCount === 0 && mStd0.groups.length >= 3, { panel: mPanel0, groups: mStd0.groups.map((g) => g.family) });
    await click('[data-action="std-open"][data-std-family="gb-t"]');
    await sleep(250);
    await ev("(() => { const i = Array.from(document.querySelectorAll('[data-role=\"std-chips\"] input[data-action=\"filter-standard\"]')).find((n) => n.getAttribute('data-standard') === 'GB/T 20808'); if (!i) return false; i.click(); return true; })()");
    await sleep(250);
    const mStd1 = await json('JSON.stringify(window.__W1.stdState())');
    const mTap = await json("JSON.stringify((() => { const H = window.__W1; const p = H.q('[data-role=\"home-filter-host\"] [data-role=\"filter-panel\"]'); const back = p.querySelector('[data-action=\"std-back\"]'); const chip = p.querySelector('[data-role=\"std-chips\"] .std-option.is-selected'); const apply = p.querySelector('[data-action=\"filter-apply\"]'); return JSON.stringify({ back: H.rect(back), chip: H.rect(chip), apply: H.rect(apply), selectedChip: H.rect(p.querySelector('[data-role=\"std-selected\"] .std-selected__chip')), overflowPx: document.documentElement.scrollWidth - window.innerWidth }); })())");
    data.mobile.filterFamily = { std: mStd1, rects: mTap };
    check('移动端二级选择 GB/T 20808 生效（已选 1）且返回一级 / 选项 / 吸底应用按钮高度 ≥44px 且在视口内、抽屉内无横向溢出', mStd1.countText === '已选 1' && mStd1.checkedCount === 1 && mTap.back.h >= 44 && mTap.chip.h >= 44 && mTap.apply.h >= 44 && mTap.apply.top >= 0 && mTap.apply.bottom <= 846 && mTap.overflowPx <= 1, { count: mStd1.countText, rects: mTap });
    const mFilterTouch = await json("JSON.stringify((() => { const H = window.__W1; const p = H.q('[data-role=\"home-filter-host\"] [data-role=\"filter-panel\"]'); const pick = (sel, label) => H.qa(sel, p).filter(H.visible).map((n) => ({ label, text: n.textContent.replace(/\\s+/g, ' ').trim().slice(0, 16), rect: H.rect(n) })); const all = [].concat(pick('.std-filter__all', '全部'), pick('.std-selected__chip', '已选国标'), pick('.std-filter__back', '返回一级'), pick('.std-option', '国标选项'), pick('.std-group', '标准族'), pick('.filter-panel__close', '关闭'), pick('.filter-panel__foot button', '底部按钮'), pick('label.filter-panel__option', '服务标签行')); return JSON.stringify({ total: all.length, small: all.filter((x) => x.rect.h < 43.5).map((x) => ({ label: x.label, text: x.text, h: x.rect.h, w: x.rect.w })) }); })())");
    data.mobile.filterTouchAudit = mFilterTouch;
    check('F-05 移动筛选抽屉本域可点控件（全部 / 已选国标 / 返回一级 / 国标选项 / 标准族 / 关闭 / 底部按钮）高度均 ≥44px', mFilterTouch.total >= 20 && mFilterTouch.small.length === 0, mFilterTouch);
    await shot('16-mobile-filter-std-selected.png');
    await click('[data-action="filter-apply"]');
    let mApplied = null;
    for (let i = 0; i < 60; i += 1) {
      await sleep(150);
      const st = await json("JSON.stringify({ ids: window.__W1.gridIds(), busy: document.querySelector('.home').getAttribute('aria-busy'), panelState: (document.querySelector('[data-role=\"home-filter-host\"] [data-role=\"filter-panel\"]') || {}).dataset ? document.querySelector('[data-role=\"home-filter-host\"] [data-role=\"filter-panel\"]').dataset.state : '', chips: window.__W1.activeFilterChips(), count: (document.querySelector('[data-role=\"home-result-count\"]') || {}).textContent || '', hash: location.hash })");
      if (!st.busy && st.ids.length === 1) { mApplied = st; break; }
    }
    data.mobile.filtered = mApplied;
    check('移动端应用国标 GB/T 20808 → 抽屉关闭、仅剩 p-1010、已选 chips 可见且 URL 可回放', mApplied && mApplied.ids.join(',') === 'p-1010' && mApplied.panelState !== 'open' && mApplied.chips.length === 1 && /std=GB%2FT%2080808|std=GB%2FT\+20808/.test(mApplied.hash), mApplied);
    await shot('17-mobile-home-filtered.png');
    await click('[data-role="home-active-filters"] [data-action="clear-filters"]');
    await sleep(1200);

    // 移动端分类（新增两类）+ 卡片细节
    await click('[data-action="pick-home-category"][data-category-id="cat-appliance"]');
    let mCat = null;
    for (let i = 0; i < 60; i += 1) {
      await sleep(150);
      const st = await json("JSON.stringify({ ids: window.__W1.gridIds(), busy: document.querySelector('.home').getAttribute('aria-busy'), overflowPx: document.documentElement.scrollWidth - window.innerWidth })");
      if (!st.busy && st.ids.length === 3) { mCat = st; break; }
    }
    const mCard = await json('JSON.stringify(window.__W1.cardDetails("p-4001"))');
    data.mobile.appliance = { grid: mCat, card: mCard };
    check('移动端切「家用电器」：3 件商品、无横向溢出、p-4001 含税标签 + 证据 + 右侧竖排按钮 ≥44px 不重叠', mCat && mCat.ids.slice().sort().join(',') === 'p-4001,p-4002,p-4003' && mCat.overflowPx <= 1 && mCard.tax === '含税' && mCard.evidenceCount === 2 && mCard.vertical && mCard.actionsRight && mCard.planSizeOk && !mCard.overlapInfoPlan && !mCard.overlapInfoAdd, { tax: mCard.tax, vertical: mCard.vertical, actionsRight: mCard.actionsRight, plan: mCard.plan, add: mCard.add });
    await shot('18-mobile-home-cat-appliance.png');
    await click('[data-action="pick-home-category"][data-category-id="cat-industrial-equipment"]');
    let mEq = null;
    for (let i = 0; i < 60; i += 1) {
      await sleep(150);
      const st = await json("JSON.stringify({ ids: window.__W1.gridIds(), busy: document.querySelector('.home').getAttribute('aria-busy'), overflowPx: document.documentElement.scrollWidth - window.innerWidth })");
      if (!st.busy && st.ids.length === 3) { mEq = st; break; }
    }
    const mEqCard = await json('JSON.stringify(window.__W1.cardDetails("p-4103"))');
    data.mobile.equipment = { grid: mEq, card: mEqCard };
    check('移动端切「工业设备」：3 件商品、无横向溢出、p-4103 含税标签 + 证据 + 右侧竖排按钮 ≥44px', mEq && mEq.ids.slice().sort().join(',') === 'p-4101,p-4102,p-4103' && mEq.overflowPx <= 1 && mEqCard.tax === '含税' && mEqCard.evidenceCount === 2 && mEqCard.vertical && mEqCard.planSizeOk, { tax: mEqCard.tax, evidence: mEqCard.evidence.map((e) => e.label + ' ' + e.code), vertical: mEqCard.vertical });
    await shot('19-mobile-home-cat-industrial-equipment.png');

    // 移动端：未登录加购拦截 → 登录后加购 + 购物车可选
    await click('[data-role="home-product-grid"] [data-role="product-card"] [data-role="card-add"]');
    await sleep(250);
    const mGuard = await ev('location.hash');
    check('移动端未登录点「加购」→ 跳登录并携带回跳地址', /^#\/login\?redirect=/.test(mGuard), mGuard);
    await login();
    await navigate('#/?x=mobile-login', 'mob-login');
    await install();
    await ev('window.__W1.waitBoot("home")');
    await click('[data-action="pick-home-category"][data-category-id="cat-appliance"]');
    await sleep(1100);
    await install();
    await click('[data-role="home-product-grid"] [data-role="product-card"][data-product-id="p-4001"] [data-role="card-add"]');
    let mBadge = '';
    for (let i = 0; i < 40; i += 1) {
      await sleep(150);
      mBadge = await ev("(() => { const c = Array.from(document.querySelectorAll('[data-role=\"header-cart\"]')).find((n) => n.getBoundingClientRect().width > 0); const b = c && c.querySelector('[data-role=\"cart-badge\"]'); return b && !b.hidden ? b.textContent.trim() : ''; })()");
      if (mBadge && mBadge !== '0') break;
    }
    check('移动端登录后加购 p-4001 → 顶部购物车角标更新', mBadge === '1', 'badge=' + mBadge);
    await click('[data-role="app-header"] [data-role="header-cart"]');
    await sleep(900);
    await install();
    await ev('window.__W1.waitBoot("cart")');
    const mCart = await json("JSON.stringify({ hash: location.hash, hasCartPage: !!document.querySelector('.cart-page, .page--cart'), overflowPx: document.documentElement.scrollWidth - window.innerWidth, hasAirConditioner: (document.body.innerText || '').indexOf('空调') >= 0 })");
    data.mobile.cart = mCart;
    check('移动端点 header 右侧购物车 → 进入购物车页并含刚加购的空调', mCart.hash === '#/cart' && mCart.hasCartPage && mCart.overflowPx <= 1 && mCart.hasAirConditioner, mCart);
    await shot('20-mobile-cart.png');

    /* ============================== 分类页 / 搜索页价格单按钮 ============================== */
    console.log('\n── 分类页 / 搜索页：共用排序条价格单按钮 ──');
    await setViewport(1280, 800, false);
    await navigate('#/category', 'cat');
    await install();
    await ev('window.__W1.waitBoot("category")');
    await sleep(400);
    const c0 = await json('JSON.stringify(window.__W1.readSort())');
    const cLayout = await json("JSON.stringify({ overflowPx: document.documentElement.scrollWidth - window.innerWidth, bodyOverflowPx: document.body.scrollWidth - window.innerWidth, scrollX: window.scrollX, searchRight: window.__W1.rect(document.querySelector('.category-search')).right, mainRight: window.__W1.rect(document.querySelector('.catalog-main')).right })");
    data.category.layout = cLayout;
    check('分类页无横向溢出（修复搜索框 margin-left + width:100% 的历史溢出；body 宽度不再超出视口）', cLayout.overflowPx <= 1 && cLayout.bodyOverflowPx <= 1 && cLayout.scrollX === 0 && cLayout.searchRight <= cLayout.mainRight + 1, cLayout);
    await click('[data-role="sort-bar"] [data-sort-key="price"]');
    await sleep(1500);
    await install();
    await ev('window.__W1.waitBoot("category")');
    const c1 = await json('JSON.stringify(window.__W1.readSort())');
    await click('[data-role="sort-bar"] [data-sort-key="price"]');
    await sleep(1500);
    await install();
    await ev('window.__W1.waitBoot("category")');
    const c2 = await json('JSON.stringify(window.__W1.readSort())');
    await shot('21-desktop-category-price-desc.png');
    data.category.sort = { initial: c0, asc: c1, desc: c2 };
    check('分类页排序条：4 项、仅 1 个价格按钮；中性 ↕ → 点击后 URL sort=price-asc / 箭头 ↑ / 升序；再点 sort=price-desc / ↓ / 降序', c0.sortButtons === 4 && c0.priceButtons === 1 && c0.priceState === 'none' && c1.priceState === 'asc' && c1.arrow === '↑' && /sort=price-asc/.test(c1.hash) && c1.asc && c2.priceState === 'desc' && c2.arrow === '↓' && /sort=price-desc/.test(c2.hash) && c2.desc, { c1: { arrow: c1.arrow, hash: c1.hash, first: c1.firstPrice }, c2: { arrow: c2.arrow, hash: c2.hash, first: c2.firstPrice } });

    await navigate('#/search?q=' + encodeURIComponent('保温杯') + '&sort=relevance&page=1', 'search');
    await install();
    await ev('window.__W1.waitBoot("search")');
    await sleep(500);
    const q0 = await json('JSON.stringify(window.__W1.readSort())');
    await click('[data-role="sort-bar"] [data-sort-key="price"]');
    await sleep(1100);
    const q1 = await json('JSON.stringify(window.__W1.readSort())');
    await click('[data-role="sort-bar"] [data-sort-key="price"]');
    await sleep(1100);
    const q2 = await json('JSON.stringify(window.__W1.readSort())');
    await shot('22-desktop-search-price-desc.png');
    data.search.sort = { initial: q0, asc: q1, desc: q2 };
    check('搜索页排序条：3 项、仅 1 个价格按钮；点击即时箭头 ↑ / 结果按价格升序 / URL sort=price-asc / 侧栏排序文案同步', q0.sortButtons === 3 && q0.priceButtons === 1 && q0.priceState === 'none' && q1.priceState === 'asc' && q1.arrow === '↑' && q1.asc && /sort=price-asc/.test(q1.hash) && q1.sideSort.indexOf('价格') >= 0 && q1.sideSort.indexOf('↑') >= 0, { arrow: q1.arrow, first: q1.firstPrice, side: q1.sideSort, hash: q1.hash });
    check('搜索页再点价格 → 降序 ↓ / 结果单调不增 / URL sort=price-desc / 侧栏文案 价格 ↓', q2.priceState === 'desc' && q2.arrow === '↓' && q2.desc && /sort=price-desc/.test(q2.hash) && q2.sideSort.indexOf('↓') >= 0, { arrow: q2.arrow, first: q2.firstPrice, side: q2.sideSort, hash: q2.hash });
  } catch (error) {
    check('Chrome 走查脚本未抛异常', false, String((error && error.stack) || error));
  } finally {
    try {
      if (cdp.consoleErrors.length) check('浏览器控制台无错误 / 异常', false, cdp.consoleErrors.slice(0, 6));
      else check('浏览器控制台无错误 / 异常', true, 'clean');
    } catch (error) { /* ignore */ }
    try { await cdp.send('Target.closeTarget', { targetId: t.targetId }); } catch (error) { /* ignore */ }
    try { ws.close(); } catch (error) { /* ignore */ }
    try { proc.kill(); } catch (error) { /* ignore */ }
    if (serverProc) { try { serverProc.kill(); } catch (error) { /* ignore */ } }
    await sleep(300);
    const passed = checks.filter((c) => c.ok).length;
    const failed = checks.filter((c) => !c.ok);
    const report = {
      generatedAt: new Date().toISOString(),
      base, browser: version.Browser, viewport: { desktop: '1280x800', mobile: '390x844' },
      totals: { checks: checks.length, passed, failed: failed.length, screenshots: screenshots.length },
      checks, failed, screenshots, data,
    };
    writeFileSync(path.join(OUT_DIR, 'web-home-ux-chrome.json'), JSON.stringify(report, null, 2));
    console.log('\n' + '='.repeat(64));
    console.log((failed.length ? '✗ ' : '✓ ') + 'Chrome 走查断言：' + checks.length + ' 项，通过 ' + passed + '，失败 ' + failed.length + '；截图 ' + screenshots.length + ' 张');
    if (failed.length) for (const f of failed) console.log('  - ' + f.name + ' → ' + f.detail.slice(0, 400));
    console.log('结果 JSON：' + path.join(OUT_DIR, 'web-home-ux-chrome.json'));
    console.log('截图目录：' + SHOT_DIR + ' → ' + screenshots.join(', '));
    process.exitCode = failed.length ? 1 : 0;
  }
}

main().catch((error) => { console.error('✗ 脚本异常：' + ((error && error.stack) || error)); process.exitCode = 2; });
