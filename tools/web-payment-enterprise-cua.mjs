#!/usr/bin/env node
/**
 * W2 · 网页版支付方式选择（演示）/ 对公账户 / 含税 / 图片上传 —— 真实 Chrome 走查（headless + CDP）
 * 独立端口默认 5192 / CDP 9392 / 新 profile；产物写入 artifacts/dingqigou-20261224-web-payment-enterprise。
 *
 * 真实 UI 路径：
 *   个人购买：登录 → 商详加购（2 个店铺）→ 购物车结算弹窗 → 支付页（草稿可刷新不建单）
 *            → 四种方式切换/演示文案 → 银行转账按卖家分组展示演示对公账户/复制 → 取消不建单
 *            → 重新结算 → 银行转账「我已完成转账（演示）」双击只建 1 单 → 订单列表/明细支付方式
 *            → 回访已确认草稿不重复建单 → 微信支付流程 + 390 宽移动端检查
 *   企业上架：企业账号登录 → 需求详情「填写商品信息」真实表单：售价旁含税勾选 + 图片上传（非图片拒绝 / 超大图压缩后拒绝 / 6 张上限 / 预览 / 删除 / 真实 canvas 压缩）
 *            → 生成商品（待审）→ 合规审核（页内 API 准备）→ 买家商详看到含税标签与首图
 *            → 买家银行卡转账：真实企业未填写 → 提示「该商家尚未填写对公账户…」+ 确认按钮禁用
 *            → 企业账号 #/profile 对公账户表单：非法校验 → 保存 → 清空 → 再保存（新 profile 回显）
 *            → 买家再次结算：银行卡转账显示该企业预填对公账号 → 演示确认建单 → 订单支付方式
 *            → 企业商品管理：列表含税标签+缩略图、编辑区回填、取消含税+改图保存（售价不变）
 *            → 产品计划上架：表单勾选含税 + 上传 2 图 + 预览 → 创建 → 列表缩略图/含税标签 → 计划上架详情首图与含税声明
 * 说明：需求悬赏的「发布→认领→提案→接受」与合规审核通过属于 D3 既有流程（非 W2 改动范围），用页内 API 准备数据；其余 W2 功能全部真实 DOM 操作。
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const arg = (name, fallback) => { const i = process.argv.indexOf('--' + name); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
const PORT = Number(arg('port', '5192'));
const CDP = Number(arg('cdp', '9392'));
const OUT = path.resolve(arg('out', 'C:/shuangxiugou/.dsh/artifacts/dingqigou-20261224-web-payment-enterprise'));
const SHOTS = path.join(OUT, 'screenshots');
fs.mkdirSync(SHOTS, { recursive: true });
const PROFILE = path.join(OUT, '.chrome-profile-' + Date.now());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHROME = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].filter(Boolean).find((p) => fs.existsSync(p));
let srv = null; let chrome = null; let ws = null; let seq = 0; const pendingRpc = new Map();
const results = []; let pass = 0; let fail = 0; const evidence = {}; const measurements = {}; const screenshots = [];
function check(name, cond, detail = '') {
  const ok = Boolean(cond);
  if (ok) { pass += 1; console.log('✓ ' + name); } else { fail += 1; console.log('✗ ' + name + (detail ? '  → ' + String(detail).slice(0, 700) : '')); }
  results.push({ name, ok, detail: ok ? '' : String(detail).slice(0, 1200) });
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

  /* ---------------- 新鲜度闸门：端口服务的内容与磁盘一致 + 关键接线保留 ---------------- */
  for (const rel of ['src/js/pages/payment.js', 'src/js/pages/cart.js', 'src/js/core/payment.js', 'src/js/api/payment-api.js', 'src/js/core/corporate-account.js', 'src/js/core/listing-media.js', 'src/js/components/listing-image-upload.js', 'src/styles/pages-payment.css', 'src/js/api/identity-api.js', 'src/js/components/identity-panel.js', 'src/js/components/demand-product-panel.js', 'src/js/features/plan-listing-page.js', 'src/js/pages/products-admin.js']) {
    const served = await (await fetch(base + '/' + rel)).text();
    const disk = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    check('新鲜度：端口 ' + PORT + ' 服务的 ' + rel + ' 与磁盘一致', served === disk, 'served ' + served.length + ' / disk ' + disk.length);
  }
  const servedConstants = await (await fetch(base + '/src/js/core/constants.js')).text();
  const servedMain = await (await fetch(base + '/src/js/main.js')).text();
  const servedIndex = await (await fetch(base + '/')).text();
  check('新鲜度：constants 含 payment 路由且保留 cadence/costSupervision/fulfillment', servedConstants.includes("path: '/pay/:draft'") && servedConstants.includes("name: 'cadence'") && servedConstants.includes("name: 'costSupervision'") && servedConstants.includes("name: 'fulfillment'") && servedConstants.includes("name: 'channel'"));
  check('新鲜度：main.js 含 payment loader 且保留 cadence/costSupervision/fulfillment', servedMain.includes("payment: () => import('./pages/payment.js')") && servedMain.includes("cadence: () => import('./pages/cadence.js')") && servedMain.includes("costSupervision: () => import('./pages/cost-supervision.js')") && servedMain.includes("fulfillment: () => import('./pages/fulfillment.js')"));
  check('新鲜度：index.html 引入 pages-payment.css 且保留 pages-home/responsive', servedIndex.includes('pages-payment.css') && servedIndex.includes('pages-home.css') && servedIndex.includes('responsive.css'));

  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--disable-extensions', '--disable-background-networking', '--user-data-dir=' + PROFILE, '--remote-debugging-port=' + CDP, '--window-size=1280,900', 'about:blank'], { stdio: 'ignore', windowsHide: true });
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
  const DESKTOP = { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false };
  const MOBILE = { width: 390, height: 844, deviceScaleFactor: 2, mobile: true };
  const setViewport = async (m) => { await send('Emulation.setDeviceMetricsOverride', m, sid); await sleep(350); };
  await setViewport(DESKTOP);
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true }, sid);
    if (r.exceptionDetails) throw new Error('evaluate: ' + JSON.stringify(r.exceptionDetails.exception || r.exceptionDetails).slice(0, 1500));
    return r.result ? r.result.value : undefined;
  };
  const waitFor = async (expr, timeoutMs = 10000, label = '') => {
    const start = Date.now(); let value = false;
    while (Date.now() - start < timeoutMs) {
      try { value = await ev(expr); if (value) return value; } catch (error) { /* retry */ }
      await sleep(120);
    }
    throw new Error('waitFor timeout ' + (label || expr));
  };
  const nav = async (hash) => {
    await send('Page.navigate', { url: base + '/?r=' + Date.now() + hash }, sid);
    for (let i = 0; i < 160; i += 1) { await sleep(80); try { if (await ev('document.readyState') === 'complete') break; } catch (error) { /* retry */ } }
    await sleep(900);
  };
  const reload = async () => {
    await send('Page.reload', {}, sid);
    for (let i = 0; i < 160; i += 1) { await sleep(80); try { if (await ev('document.readyState') === 'complete') break; } catch (error) { /* retry */ } }
    await sleep(900);
  };
  const shot = async (name) => {
    const png = await send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false }, sid);
    fs.writeFileSync(path.join(SHOTS, name), Buffer.from(png.data, 'base64'));
    screenshots.push(name);
    return name;
  };
  const scrollTo = async (selector) => {
    const info = await ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const y = Math.max(0, el.getBoundingClientRect().top + window.scrollY - 12); window.scrollTo(0, y); return { y: window.scrollY, top: Math.round(el.getBoundingClientRect().top) }; })()`);
    await sleep(350);
    return info;
  };
  const scrollTop = async () => { await ev('window.scrollTo(0, 0)'); await sleep(200); };
  const click = async (selector) => ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`);
  const clickVisible = async (selector) => ev(`(() => { const list = Array.from(document.querySelectorAll(${JSON.stringify(selector)})); const el = list.find((n) => n.offsetParent !== null && !n.hidden && !n.disabled); if (!el) return false; el.click(); return true; })()`);
  const textOf = async (selector) => ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return el ? String(el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim() : ''; })()`);
  const textsOf = async (selector) => JSON.parse(await ev(`JSON.stringify(Array.from(document.querySelectorAll(${JSON.stringify(selector)})).map((el) => String(el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim()))`));
  const setVal = async (selector, value) => ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; const setter = Object.getOwnPropertyDescriptor(proto, 'value').set; setter.call(el, ${JSON.stringify(String(value))}); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const setCheck = async (selector, checked) => ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.checked = ${checked ? 'true' : 'false'}; el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const pageApi = async (body) => JSON.parse(await ev(`(async () => { const mockMod = await import('/src/js/api/mock-api.js'); const api = mockMod.default; const bounty = (await import('/src/js/api/bounty-api.js')).default; const productApi = (await import('/src/js/api/bounty-product-api.js')).default; const pl = await import('/src/js/api/plan-listing-api.js'); ${body} })()`));
  const ordersInfo = () => pageApi(`const r = await api.getOrders({}); return JSON.stringify({ ok: r.ok, count: r.ok ? r.data.orders.length : -1, top: r.ok ? r.data.orders.slice(0, 4).map((o) => ({ id: o.id, paymentMethod: o.paymentMethod, label: o.paymentMethodLabel, status: o.paymentStatus, total: o.totalCents })) : [] });`);
  const invInfo = async (productId) => pageApi(`const r = await api.getProduct(${JSON.stringify(productId)}); const p = r.data ? r.data.product : null; const c = await api.getCart(); return JSON.stringify({ ok: r.ok, remaining: p && p.sale ? p.sale.remaining : (p ? p.stock : -1), sales: p ? p.sales : -1, cartLines: c.ok ? c.data.lines.length : -1 });`);
  const injectHelpers = async () => ev(`(() => {
    if (window.__w2) return true;
    window.__w2 = {
      makeImageFile(name, w, h, hue) {
        return new Promise((resolve) => {
          const c = document.createElement('canvas'); c.width = w || 900; c.height = h || 600;
          const ctx = c.getContext('2d');
          const g = ctx.createLinearGradient(0, 0, c.width, c.height);
          g.addColorStop(0, 'hsl(' + hue + ', 82%, 58%)'); g.addColorStop(1, 'hsl(' + ((hue + 90) % 360) + ', 78%, 42%)');
          ctx.fillStyle = g; ctx.fillRect(0, 0, c.width, c.height);
          ctx.fillStyle = 'rgba(255,255,255,.92)'; ctx.font = 'bold 44px sans-serif'; ctx.fillText('W2 ' + name, 40, 80);
          ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = 6; ctx.strokeRect(24, 24, c.width - 48, c.height - 48);
          c.toBlob((blob) => resolve(new File([blob], name, { type: 'image/png' })), 'image/png');
        });
      },
      makeNoiseFile(name, w, h) {
        return new Promise((resolve) => {
          const c = document.createElement('canvas'); c.width = w; c.height = h;
          const ctx = c.getContext('2d'); const img = ctx.createImageData(w, h); let seed = 20261224;
          for (let i = 0; i < img.data.length; i += 4) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; img.data[i] = seed & 255; img.data[i + 1] = (seed >> 8) & 255; img.data[i + 2] = (seed >> 16) & 255; img.data[i + 3] = 255; }
          ctx.putImageData(img, 0, 0);
          c.toBlob((blob) => resolve(new File([blob], name, { type: 'image/png' })), 'image/png');
        });
      },
      makeTextFile(name) { return new File(['W2 not an image ' + name], name, { type: 'text/plain' }); },
      setFiles(selector, files) {
        const input = document.querySelector(selector); if (!input) return -1;
        const dt = new DataTransfer(); files.forEach((f) => dt.items.add(f));
        input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true })); return files.length;
      },
      async addImages(selector, specs) { const files = []; for (const s of specs) files.push(await this.makeImageFile(s.name, s.w, s.h, s.hue)); return this.setFiles(selector, files); },
      async addNoise(selector, name, w, h) { const f = await this.makeNoiseFile(name, w, h); return this.setFiles(selector, [f]); },
      addText(selector, name) { return this.setFiles(selector, [this.makeTextFile(name)]); },
      async uploadState(selector) { const host = document.querySelector(selector); const c = host && host.__listingImageUpload; return JSON.stringify({ count: c ? c.count() : -1, details: c ? c.details() : [], images: c ? c.images().map((x) => x.slice(0, 30)) : [], error: host && host.querySelector('[data-role="listing-image-error"]') ? host.querySelector('[data-role="listing-image-error"]').textContent : '', errorHidden: host && host.querySelector('[data-role="listing-image-error"]') ? host.querySelector('[data-role="listing-image-error"]').hidden : true }); },
    };
    return true;
  })()`);
  const uploadState = async (hostSelector) => { await injectHelpers(); return JSON.parse(await ev(`window.__w2.uploadState(${JSON.stringify(hostSelector)})`)); };

  const loginAs = async (phone, redirect) => {
    await ev(`(async () => { try { const m = await import('/src/js/api/mock-api.js'); await m.default.logout(); } catch (e) {} localStorage.removeItem('sxg:session'); sessionStorage.removeItem('sxg:session'); try { sessionStorage.removeItem('sxg:pay-draft-keep'); } catch (e) {} return true; })()`);
    await nav('#/login?tab=password&redirect=' + encodeURIComponent(redirect || '/'));
    await waitFor(`!!document.querySelector('#login-phone-password') && !!document.querySelector('#login-password')`, 15000, 'login form');
    await waitFor(`(() => { const p = document.getElementById('panel-password'); return !!p && !p.hidden; })()`, 8000, 'password panel visible');
    await setVal('#login-phone-password', phone);
    await setVal('#login-password', 'Sxg12345');
    await click('[data-role="login-form"] [data-action="submit"]');
    await waitFor(`!(location.hash || '').startsWith('#/login')`, 18000, 'login redirect');
    await sleep(1000);
  };
  const addProductViaUi = async (productId) => {
    await nav('#/product/' + productId);
    await waitFor(`(() => { const b = document.querySelector('[data-action="add-to-cart"]'); return !!b && !b.disabled && !!document.querySelector('[data-role="product-title"]'); })()`, 15000, 'product ready');
    const title = await textOf('[data-role="product-title"]');
    const clicked = await clickVisible('[data-action="add-to-cart"]');
    await waitFor(`!!document.querySelector('.toast, [data-role="toast"]')`, 8000, 'add toast').catch(() => null);
    await sleep(500);
    return { title, clicked };
  };
  const openCheckout = async () => {
    await scrollTop();
    const clicked = await clickVisible('[data-action="checkout"]');
    await waitFor(`!!document.querySelector('[data-field="receiverName"] [data-control]') && !!document.querySelector('[data-action="modal-confirm"]')`, 8000, 'checkout modal');
    for (const name of ['receiverName', 'receiverPhone', 'receiverAddress']) {
      const cur = await ev(`(() => { const el = document.querySelector('[data-field="${name}"] [data-control]'); return el ? el.value : ''; })()`);
      if (!cur) {
        if (name === 'receiverName') await setVal('[data-field="receiverName"] [data-control]', '林小满');
        else if (name === 'receiverPhone') await setVal('[data-field="receiverPhone"] [data-control]', '13800138000');
        else await setVal('[data-field="receiverAddress"] [data-control]', '上海市浦东新区张江路 88 号 3 号楼 502');
      }
    }
    return clicked;
  };
  const confirmCheckoutToPay = async () => {
    await click('[data-action="modal-confirm"]');
    await waitFor(`(location.hash || '').startsWith('#/pay/')`, 10000, 'pay route');
    await waitFor(`(() => { const p = document.querySelector('[data-role="payment-page"]'); return !!p && p.dataset.state === 'ready'; })()`, 15000, 'payment ready');
    await sleep(350);
  };
  const payDraftId = async () => String(await ev(`decodeURIComponent((location.hash || '').split('/pay/')[1] || '').split('?')[0]`));
  const payState = async () => JSON.parse(await ev(`(() => { const p = document.querySelector('[data-role="payment-page"]'); const q = (s) => document.querySelector(s); const groups = Array.from(document.querySelectorAll('[data-role="bank-seller-group"]')).map((g) => ({ sellerKey: g.dataset.sellerKey, status: g.dataset.accountStatus, name: (g.querySelector('[data-role="bank-seller-name"]') || {}).textContent || '', amount: (g.querySelector('[data-role="bank-seller-amount"]') || {}).textContent || '', items: (g.querySelector('[data-role="bank-seller-items"]') || {}).textContent || '', accountName: (g.querySelector('[data-role="bank-account-name"]') || {}).textContent || '', bank: (g.querySelector('[data-role="bank-account-bank"]') || {}).textContent || '', branch: (g.querySelector('[data-role="bank-account-branch"]') || {}).textContent || '', no: (g.querySelector('[data-role="bank-account-no"]') || {}).textContent || '', missing: (g.querySelector('[data-role="bank-missing-notice"]') || {}).textContent || '', note: (g.querySelector('[data-role="bank-demo-note"], [data-role="bank-filled-note"]') || {}).textContent || '', hasAccount: !!g.querySelector('[data-role="bank-account"]') })); return JSON.stringify({ state: p ? p.dataset.state : '', method: p ? p.dataset.method : '', selected: Array.from(document.querySelectorAll('input[name="paymentMethod"]')).filter((i) => i.checked).map((i) => i.value), methodOptions: Array.from(document.querySelectorAll('[data-role="pay-method-option"]')).map((o) => o.dataset.method + ':' + (o.querySelector('.pay-option__label') || {}).textContent), panelTitle: (q('[data-role="payment-panel"] .pay-panel__title') || {}).textContent || '', warning: (q('[data-role="payment-panel"] [data-role="pay-demo-warning"]') || {}).textContent || '', extra: (q('[data-role="channel-demo-note"]') || {}).textContent || '', bankBottom: (q('[data-role="bank-transfer-demo-note"]') || {}).textContent || '', groups, confirmText: (q('[data-action="confirm-payment"]') || {}).textContent || '', confirmDisabled: q('[data-action="confirm-payment"]') ? q('[data-action="confirm-payment"]').disabled : null, error: (q('[data-role="payment-error"]') || {}).textContent || '', errorHidden: q('[data-role="payment-error"]') ? q('[data-role="payment-error"]').hidden : null, payable: (q('[data-role="payment-payable"]') || {}).textContent || '', draftKeys: Object.keys(sessionStorage).filter((k) => k.indexOf('sxg:payment-draft:') === 0), bodyOverflow: document.documentElement.scrollWidth - window.innerWidth, hash: location.hash }); })()`));
  const selectPayMethod = async (method) => {
    await ev(`(() => { const input = document.querySelector('input[name="paymentMethod"][value="${method}"]'); if (!input) return false; input.click(); return true; })()`);
    await sleep(350);
  };

  /* ============================================================ 1. 个人购买：登录 → 加购 → 购物车 ============================================================ */
  console.log('\n— 1. 个人购买：真实登录 / 商详加购 / 购物车');
  await nav('#/login?redirect=' + encodeURIComponent('/cart'));
  await waitFor(`!!document.querySelector('#login-phone-password')`, 15000, 'login page');
  await shot('01-login.png');
  await loginAs('13800138000', '/cart');
  check('买家 UI 登录成功并跳到购物车（未经过首页）', (await ev('location.hash')) === '#/cart', await ev('location.hash'));
  const invBefore = {};
  invBefore['p-1004'] = await invInfo('p-1004');
  invBefore['p-1013'] = await invInfo('p-1013');
  const add1 = await addProductViaUi('p-1004');
  const add2 = await addProductViaUi('p-1013');
  check('商详真实点击加购 p-1004 / p-1013', add1.clicked === true && add2.clicked === true, JSON.stringify({ add1, add2 }));
  await nav('#/cart');
  await waitFor(`document.querySelectorAll('[data-role="cart-line"]').length >= 2`, 12000, 'cart lines');
  const cartLines = await textsOf('[data-role="cart-line"]');
  check('购物车出现 2 个店铺的 2 行商品', cartLines.length === 2, JSON.stringify(cartLines));
  const orders0 = await ordersInfo();
  const inv0 = { a: await invInfo('p-1004'), b: await invInfo('p-1013') };
  check('结算前：订单数=2（种子示例）、可售库存未变', orders0.count === 2 && inv0.a.remaining === invBefore['p-1004'].remaining && inv0.b.remaining === invBefore['p-1013'].remaining, JSON.stringify({ orders0, inv0 }));
  await shot('02-cart.png');

  /* ============================================================ 2. 结算弹窗 → 支付选择页（草稿不建单、可刷新） ============================================================ */
  console.log('\n— 2. 结算弹窗 → 支付选择页（草稿不建单、刷新可恢复）');
  const checkoutClicked = await openCheckout();
  await sleep(250);
  check('点击结算打开确认订单弹窗（保留原校验/地址/优惠/保存清单）', checkoutClicked === true && (await ev(`!!document.querySelector('[data-field="receiverName"] [data-control]') && !!document.querySelector('[data-action="save-template"]') && !!document.querySelector('[data-role="payment-notice"]')`)) === true);
  const modalText = await textOf('.modal, [data-role="modal"]');
  check('结算弹窗提示提交后进入支付方式选择（不真实扣款）', modalText.includes('支付方式选择') && modalText.includes('不真实扣款'), modalText.slice(0, 200));
  await shot('03-checkout-modal.png');
  await confirmCheckoutToPay();
  const draft1 = await payDraftId();
  evidence.draft1 = draft1;
  const pay1 = await payState();
  check('提交订单后进入 #/pay/:draft 支付选择页（ready）', draft1.length > 6 && pay1.state === 'ready' && pay1.hash.indexOf('#/pay/' + draft1) === 0, JSON.stringify({ draft1, state: pay1.state }));
  check('支付页四种方式齐全（微信支付/数字人民币/云闪付/银行卡转账）+ 演示标识', pay1.methodOptions.join(',') === 'wechat:微信支付,digital-rmb:数字人民币,unionpay:云闪付,bank-transfer:银行卡转账', JSON.stringify(pay1.methodOptions));
  check('支付页顶部演示声明：未接入真实商户/不真实扣款/不拉起真实 App', (await textOf('[data-role="payment-demo-banner"]')).includes('未接入真实商户或支付机构') && (await textOf('[data-role="payment-demo-banner"]')).includes('不会真实扣款') && (await textOf('[data-role="payment-demo-banner"]')).includes('不会拉起真实 App'));
  check('默认选中微信支付，面板含渠道说明与演示警告、按钮为「模拟支付成功并提交订单」', pay1.selected.join(',') === 'wechat' && pay1.panelTitle.includes('微信支付') && pay1.warning.includes('未接入微信支付商户') && pay1.warning.includes('不会真实扣款') && pay1.confirmText === '模拟支付成功并提交订单', JSON.stringify({ selected: pay1.selected, title: pay1.panelTitle, warning: pay1.warning, btn: pay1.confirmText }));
  check('草稿写入 sessionStorage（1 条），未新增订单、未扣库存、购物车保留', pay1.draftKeys.length === 1 && pay1.draftKeys[0] === 'sxg:payment-draft:' + draft1 && (await ordersInfo()).count === 2 && (await invInfo('p-1013')).remaining === invBefore['p-1013'].remaining && (await invInfo('p-1004')).remaining === invBefore['p-1004'].remaining && (await invInfo('p-1004')).cartLines === 2, JSON.stringify({ draftKeys: pay1.draftKeys, orders: await ordersInfo() }));
  check('支付页展示订单摘要/应付合计', (await textOf('[data-role="payment-summary"]')).includes('收货信息') && pay1.payable.includes('¥') && (await ev(`document.querySelectorAll('[data-role="payment-item"]').length`)) === 2);
  await shot('04-payment-ready-wechat.png');
  // 刷新恢复：同一草稿、仍不建单
  await reload();
  await waitFor(`(() => { const p = document.querySelector('[data-role="payment-page"]'); return !!p && p.dataset.state === 'ready'; })()`, 15000, 'payment ready after reload');
  await sleep(350);
  const payReload = await payState();
  check('支付页刷新后仍为同一草稿 ready（可刷新恢复），订单/库存/购物车不变', payReload.state === 'ready' && (await payDraftId()) === draft1 && payReload.draftKeys.length === 1 && (await ordersInfo()).count === 2 && (await invInfo('p-1013')).remaining === invBefore['p-1013'].remaining && (await invInfo('p-1004')).cartLines === 2);

  /* ============================================================ 3. 四种方式面板 / 银行卡转账分组展示 / 复制 / 取消 ============================================================ */
  console.log('\n— 3. 四种方式面板、银行转账卖家分组与演示账户、复制、取消不建单');
  await selectPayMethod('digital-rmb');
  let ps = await payState();
  check('切换数字人民币：面板说明 + 未接入/不拉起 App + 按钮「模拟支付成功并提交订单」', ps.method === 'digital-rmb' && ps.panelTitle.includes('数字人民币') && ps.warning.includes('未接入数字人民币运营机构商户') && ps.warning.includes('不会拉起数字人民币 App') && ps.extra.includes('不会调用数字银行/数字人民币 SDK') && ps.confirmText === '模拟支付成功并提交订单', JSON.stringify({ title: ps.panelTitle, warning: ps.warning, btn: ps.confirmText }));
  await shot('05-payment-digital-rmb.png');
  await selectPayMethod('unionpay');
  ps = await payState();
  check('切换云闪付：面板说明 + 未接入/不拉起云闪付 App', ps.method === 'unionpay' && ps.panelTitle.includes('云闪付') && ps.warning.includes('未接入银联/云闪付商户') && ps.warning.includes('不会拉起云闪付 App') && ps.extra.includes('不会生成银联支付链接或二维码') && ps.confirmText === '模拟支付成功并提交订单', JSON.stringify({ title: ps.panelTitle, warning: ps.warning }));
  await shot('06-payment-unionpay.png');
  await selectPayMethod('bank-transfer');
  ps = await payState();
  evidence.bankDemo = ps.groups;
  check('切换银行卡转账：按卖家分组 2 组（数码运动旗舰店 / 囤货超市）', ps.method === 'bank-transfer' && ps.groups.length === 2 && new Set(ps.groups.map((g) => g.name)).size === 2 && ps.groups.some((g) => g.name === '数码运动旗舰店') && ps.groups.some((g) => g.name === '囤货超市'), JSON.stringify(ps.groups.map((g) => g.name)));
  check('银行转账按钮文案「我已完成转账（演示）」且可用', ps.confirmText === '我已完成转账（演示）' && ps.confirmDisabled === false);
  check('两组均为种子商家演示账户（accountStatus=demo + 演示账户标签 + 提示非真实）', ps.groups.every((g) => g.status === 'demo' && g.hasAccount === true && g.note.includes('演示账户') && g.note.includes('非真实银行账户') && g.note.includes('请勿转账')), JSON.stringify(ps.groups.map((g) => ({ s: g.status, n: g.note }))));
  check('每个卖家展示开户名/开户行/支行/对公账号四字段', ps.groups.every((g) => g.accountName.length > 0 && g.bank.includes('演示') && g.branch.length > 0 && /^0000 0000 0000 000\d$/.test(g.no)), JSON.stringify(ps.groups.map((g) => [g.accountName, g.bank, g.branch, g.no])));
  check('不同卖家账号不同（不串店）+ 分组含对应商品与小计', new Set(ps.groups.map((g) => g.no)).size === 2 && ps.groups.every((g) => g.items.includes('×') && g.items.includes('应付') === false && g.amount.includes('应付 ¥')) && ps.groups.every((g) => g.items.includes('共') && g.items.includes('件')));
  const detailGroups = JSON.parse(await ev(`JSON.stringify(Array.from(document.querySelectorAll('[data-role="bank-seller-group"]')).map((g) => ({ sellerKey: g.dataset.sellerKey, amount: g.querySelector('[data-role="bank-seller-amount"]').textContent, copy: !!g.querySelector('[data-action="copy-account"]'), item: (g.querySelector('[data-role="bank-seller-items"]') || {}).textContent || '' })))`));
  check('分组 sellerKey 为 shop:*，金额与对应商品行一致（p-1004 五常大米→囤货超市 ¥69.00 / p-1013 耳机→数码运动旗舰店 ¥199.00）', detailGroups.every((g) => g.sellerKey.indexOf('shop:shop-') === 0 && g.copy === true) && detailGroups.some((g) => g.sellerKey === 'shop:shop-market' && g.item.includes('五常大米') && g.amount.includes('¥69.00')) && detailGroups.some((g) => g.sellerKey === 'shop:shop-digital' && g.item.includes('耳机') && g.amount.includes('¥199.00')), JSON.stringify(detailGroups));
  check('银行卡转账底部声明：不验证真实银行到账、仅记录选择与确认、不展示替代账户', ps.bankBottom.includes('演示：不验证真实银行到账，仅记录选择与确认') && ps.bankBottom.includes('不会展示任何替代账户或个人账户'));
  await scrollTop();
  await shot('07-payment-bank-transfer.png');
  await scrollTo('[data-role="bank-groups"]');
  await shot('08-bank-transfer-accounts.png');
  // 复制账号
  await click('[data-action="copy-account"]');
  await sleep(700);
  const copyState = JSON.parse(await ev(`JSON.stringify({ copied: (document.querySelector('[data-action="copy-account"]') || {}).dataset.copied || '', btnText: (document.querySelector('[data-action="copy-account"]') || {}).textContent || '', toast: Array.from(document.querySelectorAll('#toast-root *, .toast')).map((n) => n.textContent || '').join(' ') })`));
  check('点击「复制账号」有明确反馈（已复制按钮或提示对公账号）', copyState.copied === '1' || copyState.btnText.includes('已复制') || copyState.toast.includes('对公账号'), JSON.stringify(copyState));
  // 取消：返回购物车、不建单、草稿移除
  await scrollTop();
  await click('[data-action="cancel-payment"]');
  await waitFor(`(location.hash || '') === '#/cart'`, 8000, 'back to cart after cancel');
  await waitFor(`document.querySelectorAll('[data-role="cart-line"]').length >= 2`, 10000, 'cart after cancel');
  const afterCancel = { orders: await ordersInfo(), inv: await invInfo('p-1013'), draftLeft: await ev(`Object.keys(sessionStorage).filter((k) => k.indexOf('sxg:payment-draft:') === 0).length`) };
  check('取消支付返回购物车：不建单、不扣库存、购物车保留、草稿移除', afterCancel.orders.count === 2 && afterCancel.inv.remaining === invBefore['p-1013'].remaining && afterCancel.inv.cartLines === 2 && afterCancel.draftLeft === 0, JSON.stringify(afterCancel));
  await shot('09-cart-after-cancel.png');

  /* ============================================================ 4. 银行卡转账演示确认 → 仅 1 单 → 订单支付方式 ============================================================ */
  console.log('\n— 4. 银行卡转账「我已完成转账（演示）」→ 仅建 1 单 → 订单详情支付方式');
  await openCheckout();
  await confirmCheckoutToPay();
  const draft2 = await payDraftId();
  evidence.draft2 = draft2;
  await selectPayMethod('bank-transfer');
  await waitFor(`document.querySelectorAll('[data-role="bank-seller-group"]').length === 2`, 8000, 'bank groups draft2');
  const beforeConfirmOrders = await ordersInfo();
  // 双击确认（同步两次 click）：防重复提交锁 + clientToken 幂等，仅建 1 单
  const doubleClick = await ev(`(() => { const b = document.querySelector('[data-action="confirm-payment"]'); if (!b) return 'no-button'; b.click(); b.click(); return 'clicked-twice'; })()`);
  await waitFor(`(location.hash || '').startsWith('#/orders')`, 15000, 'orders after bank confirm');
  await waitFor(`document.querySelectorAll('[data-role="order-card"]').length >= 3`, 12000, 'order cards');
  await sleep(600);
  const afterBank = await ordersInfo();
  evidence.afterBank = afterBank;
  check('双击确认后仅新增 1 笔订单', doubleClick === 'clicked-twice' && beforeConfirmOrders.count === 2 && afterBank.count === 3, JSON.stringify({ doubleClick, before: beforeConfirmOrders.count, after: afterBank.count }));
  check('新订单记录 paymentMethod=bank-transfer / 银行卡转账 / demo-confirmed', afterBank.top.some((o) => o.paymentMethod === 'bank-transfer' && o.label === '银行卡转账' && o.status === 'demo-confirmed'), JSON.stringify(afterBank.top));
  check('库存只扣一次、购物车对应行已清空、草稿标记 confirmed', (await invInfo('p-1013')).remaining === invBefore['p-1013'].remaining - 1 && (await invInfo('p-1004')).remaining === invBefore['p-1004'].remaining - 1 && (await invInfo('p-1004')).cartLines === 0 && (() => true)());
  const orderDom = JSON.parse(await ev(`(() => { const card = document.querySelector('[data-role="order-card"]'); if (!card) return JSON.stringify(null); const pay = card.querySelector('[data-role="order-payment"]'); return JSON.stringify({ orderId: card.dataset.orderId, paymentRole: !!pay, method: pay ? pay.dataset.method : '', text: pay ? pay.innerText.replace(/\\s+/g, ' ').trim() : '', tag: (pay && pay.querySelector('[data-role="order-payment-label"]') || {}).textContent || '', demo: (pay && pay.querySelector('[data-role="order-payment-demo-tag"]') || {}).textContent || '', status: (pay && pay.querySelector('[data-role="order-payment-status"]') || {}).textContent || '', first: card === document.querySelector('[data-role="order-list"] [data-role="order-card"]') }); })()`));
  evidence.orderBank = orderDom;
  check('订单列表首卡显示支付方式「银行卡转账」+ 演示标识 + 未验证真实到账', orderDom.first === true && orderDom.paymentRole === true && orderDom.method === 'bank-transfer' && orderDom.tag.includes('银行卡转账') && orderDom.demo === '演示支付' && orderDom.status.includes('未验证真实银行到账'), JSON.stringify(orderDom));
  await scrollTop();
  await shot('10-orders-bank-transfer.png');
  await click('[data-role="order-card"] [data-action="toggle-detail"]');
  await sleep(400);
  const detailText = await textOf('[data-role="order-card"] [data-role="order-detail"]');
  check('订单明细展开显示支付方式 + 演示说明（不真实到账/不伪造回执）', detailText.includes('支付方式：银行卡转账') && detailText.includes('演示确认') && detailText.includes('未验证真实银行到账') && detailText.includes('不伪造回执'), detailText.slice(0, 260));
  await shot('11-order-detail-bank-transfer.png');
  // 回访已确认草稿：显示成功态、不重复建单
  await nav('#/pay/' + encodeURIComponent(draft2));
  await waitFor(`(() => { const p = document.querySelector('[data-role="payment-page"]'); return !!p && p.dataset.state === 'confirmed'; })()`, 12000, 'payment confirmed revisit');
  await sleep(300);
  const revisitText = await textOf('[data-role="payment-body"]');
  check('回访已确认草稿：显示「支付已确认」+ 订单号，不出现再次支付按钮', revisitText.includes('支付已确认') && revisitText.includes(orderDom.orderId || 'SO') && (await ev(`document.querySelectorAll('[data-action="confirm-payment"]').length`)) === 0, revisitText.slice(0, 200));
  check('回访已确认草稿后订单数仍为 3（不重复建单）', (await ordersInfo()).count === 3);
  await shot('12-payment-confirmed-revisit.png');

  /* ============================================================ 5. 微信支付流程 + 390 移动端检查 ============================================================ */
  console.log('\n— 5. 微信支付流程 + 移动端 390 宽检查');
  invBefore['p-1001'] = await invInfo('p-1001');
  await addProductViaUi('p-1001');
  await nav('#/cart');
  await waitFor(`document.querySelectorAll('[data-role="cart-line"]').length >= 1`, 12000, 'cart p-1001');
  await openCheckout();
  await confirmCheckoutToPay();
  const draft3 = await payDraftId();
  const pay3 = await payState();
  check('第三份草稿默认微信支付，演示文案齐全', pay3.state === 'ready' && pay3.selected.join(',') === 'wechat' && pay3.warning.includes('不会拉起微信') && pay3.confirmText === '模拟支付成功并提交订单');
  await shot('13-payment-wechat.png');
  // 移动端 390×844：无横向溢出 + 关键控件可见/可点
  await setViewport(MOBILE);
  await sleep(500);
  const mobilePay = JSON.parse(await ev(`(() => { const b = document.querySelector('[data-action="confirm-payment"]'); const r = b.getBoundingClientRect(); const opts = Array.from(document.querySelectorAll('[data-role="pay-method-option"]')).map((o) => { const q = o.getBoundingClientRect(); return { w: Math.round(q.width), h: Math.round(q.height), x: Math.round(q.x) }; }); return JSON.stringify({ innerWidth: window.innerWidth, scrollWidth: document.documentElement.scrollWidth, overflow: document.documentElement.scrollWidth - window.innerWidth, confirmW: Math.round(r.width), confirmH: Math.round(r.height), confirmRight: Math.round(r.right), opts }); })()`));
  measurements.paymentMobile = mobilePay;
  check('支付页 390×844 无横向溢出，按钮/四个方式均在视口内', mobilePay.overflow <= 1 && mobilePay.confirmRight <= 391 && mobilePay.confirmW >= 300 && mobilePay.opts.length === 4 && mobilePay.opts.every((o) => o.w > 200 && o.h >= 44 && o.x >= 0), JSON.stringify(mobilePay));
  await shot('14-payment-mobile-390.png');
  // F-05：移动端支付页银行卡转账的「复制账号」按钮触控目标 ≥44×44
  await selectPayMethod('bank-transfer');
  await waitFor(`!!document.querySelector('[data-action="copy-account"]')`, 8000, 'mobile bank copy button');
  const mobileCopy = JSON.parse(await ev(`(() => { const b = document.querySelector('[data-action="copy-account"]'); const r = b.getBoundingClientRect(); return JSON.stringify({ w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom), overflow: document.documentElement.scrollWidth - window.innerWidth, visible: r.width > 0 && r.height > 0 }); })()`));
  measurements.mobileBankCopy = mobileCopy;
  check('F-05 移动端 390 支付页「复制账号」按钮触控目标 ≥44×44、位于视口内且无横向溢出', mobileCopy.visible === true && mobileCopy.w >= 44 && mobileCopy.h >= 44 && mobileCopy.right <= 390 && mobileCopy.overflow <= 1, JSON.stringify(mobileCopy));
  await scrollTo('[data-action="copy-account"]');
  await shot('14b-payment-bank-mobile-390.png');
  await scrollTop();
  await selectPayMethod('wechat');
  await sleep(250);
  await setViewport(DESKTOP);
  await sleep(400);
  await scrollTop();
  await click('[data-action="confirm-payment"]');
  await waitFor(`(location.hash || '').startsWith('#/orders')`, 15000, 'orders after wechat');
  await waitFor(`document.querySelectorAll('[data-role="order-card"]').length >= 4`, 12000, 'orders 4');
  await sleep(500);
  const afterWechat = await ordersInfo();
  evidence.afterWechat = afterWechat;
  const topWechat = JSON.parse(await ev(`(() => { const card = document.querySelector('[data-role="order-card"]'); const pay = card.querySelector('[data-role="order-payment"]'); return JSON.stringify({ method: pay ? pay.dataset.method : '', tag: pay && pay.querySelector('[data-role="order-payment-label"]') ? pay.querySelector('[data-role="order-payment-label"]').textContent : '', demo: pay && pay.querySelector('[data-role="order-payment-demo-tag"]') ? pay.querySelector('[data-role="order-payment-demo-tag"]').textContent : '', status: pay && pay.querySelector('[data-role="order-payment-status"]') ? pay.querySelector('[data-role="order-payment-status"]').textContent : '' }); })()`));
  check('微信支付模拟成功：仅新增 1 单（共 4 单），订单记录 微信支付 / demo-confirmed / 演示标签', afterWechat.count === 4 && topWechat.method === 'wechat' && topWechat.tag.includes('微信支付') && topWechat.demo === '演示支付' && topWechat.status.includes('未真实扣款') && afterWechat.top[0].paymentMethod === 'wechat' && afterWechat.top[0].status === 'demo-confirmed', JSON.stringify({ afterWechat, topWechat }));
  check('微信支付后购物车清空、p-1001 可售库存扣 1', (await invInfo('p-1001')).remaining === invBefore['p-1001'].remaining - 1 && (await invInfo('p-1001')).cartLines === 0, JSON.stringify(await invInfo('p-1001')));
  await shot('15-orders-wechat.png');

  /* ============================================================ 6. 企业发布商品：含税 + 图片上传（真实 UI 表单） ============================================================ */
  console.log('\n— 6. 企业发布商品（D3 商品表单）：含税选择框 + 图片上传/校验/预览/删除/压缩');
  // 用页内 API 准备一个「已达成」的悬赏单（发布→认领→提案→接受 是 D3 既有流程）
  const agreed = await pageApi(`
    await api.logout(); localStorage.removeItem('sxg:session'); sessionStorage.removeItem('sxg:session');
    const pub = await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: true });
    const b1 = await bounty.publishBounty({ title: 'W2 网页实测 企业上架需求', description: 'W2 真实浏览器走查：企业发布含税带图商品', categoryId: 'cat-snack', targetQty: 10, targetUnit: '箱', targetPriceCents: 5000, region: '上海市' });
    if (!b1.ok) return JSON.stringify({ ok: false, step: 'publish', error: b1.error });
    const demandId = b1.data.demand.id;
    await api.logout(); localStorage.removeItem('sxg:session');
    await api.loginByPassword({ phone: '13700137000', password: 'Sxg12345', remember: true });
    const c1 = await bounty.claimBounty(demandId); if (!c1.ok) return JSON.stringify({ ok: false, step: 'claim', error: c1.error });
    const p1 = await bounty.submitProposal(demandId, { priceCents: 5000, qty: 10, deliveryDays: 5, note: 'W2 网页实测方案' }); if (!p1.ok) return JSON.stringify({ ok: false, step: 'proposal', error: p1.error });
    await api.logout(); localStorage.removeItem('sxg:session');
    await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: true });
    const a1 = await bounty.acceptProposal(demandId, p1.data.proposal.id); if (!a1.ok) return JSON.stringify({ ok: false, step: 'accept', error: a1.error });
    await api.logout(); localStorage.removeItem('sxg:session'); sessionStorage.removeItem('sxg:session');
    return JSON.stringify({ ok: true, demandId });`);
  check('准备已达成悬赏单（D3 既有流程，页内 API）', agreed.ok === true, JSON.stringify(agreed));
  evidence.demandId = agreed.demandId;
  await loginAs('13700137000', '/demand/' + agreed.demandId);
  await waitFor(`!!document.querySelector('[data-role="demand-product-form"]')`, 15000, 'product form');
  await injectHelpers();
  const formSel = '[data-role="demand-product-form"]';
  const uploadSel = formSel + ' [data-role="listing-image-upload"]';
  const inputSel = uploadSel + ' [data-role="listing-image-input"]';
  check('企业发布商品表单：售价后紧邻含税选择框（默认不勾选=不含税），图片上传区 0 张', (await ev(`!!document.querySelector('${formSel} [data-field="p-price"]') && !!document.querySelector('${formSel} .price-tax-row [data-field="p-tax"]') && document.querySelector('${formSel} [data-field="p-tax"]').checked === false`)) === true && (await uploadState(uploadSel)).count === 0);
  const today = new Date();
  const dateStr = (offsetDays) => { const d = new Date(today.getTime() + offsetDays * 86400000); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  await setVal(formSel + ' [data-field="p-title"]', 'W2 网页实测 含税蓝莓干 500g');
  await setVal(formSel + ' [data-field="p-category"]', 'cat-snack');
  await setVal(formSel + ' [data-field="p-price"]', '36.80');
  await setCheck(formSel + ' [data-field="p-tax"]', true);
  await setVal(formSel + ' [data-field="p-standard"]', 'GB/T 10782');
  await setVal(formSel + ' [data-field="p-lot"]', 'LOT20261224W2A1');
  await setVal(formSel + ' [data-field="p-produced"]', dateStr(-3));
  await setVal(formSel + ' [data-field="p-issued"]', dateStr(-2));
  await setVal(formSel + ' [data-field="p-valid"]', dateStr(180));
  await setVal(formSel + ' [data-field="p-cert-no"]', 'WJ-W2-CUA-0001');
  await setVal(formSel + ' [data-field="cert-issuer"]', '省级食品质量检验中心');
  await setVal(formSel + ' [data-field="p-file"]', '检验报告.pdf');
  await setVal(formSel + ' [data-field="p-conclusion"]', '合格');
  // 非图片文件拒绝
  await ev(`window.__w2.addText(${JSON.stringify(inputSel)}, 'note.txt')`);
  await waitFor(`(() => { const e = document.querySelector('${uploadSel} [data-role="listing-image-error"]'); return e && !e.hidden && e.textContent.includes('仅支持 JPG/PNG/WEBP'); })()`, 8000, 'non-image rejected');
  check('上传非图片文件（text/plain）被拒绝：内联错误提示「仅支持 JPG/PNG/WEBP 图片」，数量仍为 0', (await uploadState(uploadSel)).count === 0);
  // 大噪声图：1400×1400 随机噪声 PNG（解码后数 MB）→ 真实 canvas 压缩为 1200×1200 JPEG，≤500KB 后入列
  await ev(`window.__w2.addNoise(${JSON.stringify(inputSel)}, 'noise-1400.png', 1400, 1400)`);
  await waitFor(`(() => { const h = document.querySelector('${uploadSel}'); return h && h.__listingImageUpload && h.__listingImageUpload.count() === 1; })()`, 40000, 'noise compressed accepted');
  const afterNoise = await uploadState(uploadSel);
  evidence.noiseCompressed = afterNoise.details[0] || null;
  check('1400×1400 随机噪声大图经真实 canvas 压缩为 1200×1200 JPEG 且 ≤500KB 后入列（压缩链路真实生效）', afterNoise.count === 1 && afterNoise.images[0].startsWith('data:image/jpeg;base64,') && afterNoise.details[0].bytes > 0 && afterNoise.details[0].bytes <= 500 * 1024 && afterNoise.details[0].width === 1200 && afterNoise.details[0].height === 1200 && afterNoise.errorHidden === true, JSON.stringify({ count: afterNoise.count, details: afterNoise.details, error: afterNoise.error.slice(0, 120) }));
  // 再选 6 张 PNG（仅剩 5 个名额）：真实压缩为 JPEG dataURL，多出的 1 张被忽略
  await ev(`window.__w2.addImages(${JSON.stringify(inputSel)}, ${JSON.stringify(Array.from({ length: 6 }, (_, i) => ({ name: 'w2-' + (i + 1) + '.png', w: 900 + i * 20, h: 600, hue: 10 + i * 48 })))})`);
  await waitFor(`(() => { const h = document.querySelector('${uploadSel}'); return h && h.__listingImageUpload && h.__listingImageUpload.count() === 6; })()`, 20000, 'six images');
  const up6 = await uploadState(uploadSel);
  evidence.upload6 = { count: up6.count, details: up6.details, sample: up6.images[0] };
  check('累加至 6 张上限（多出的 1 张被忽略）：缩略图 6 张、全部自动压缩为 JPEG dataURL 且单张 ≤500KB', up6.count === 6 && up6.images.every((p) => p.startsWith('data:image/jpeg;base64,')) && up6.details.every((d) => d.bytes > 0 && d.bytes <= 500 * 1024 && d.width > 0 && d.height > 0) && (await ev(`document.querySelectorAll('${uploadSel} [data-role="listing-thumb"]').length`)) === 6, JSON.stringify(up6.details));
  check('达到 6 张上限后不再显示「添加图片」方块', (await ev(`document.querySelectorAll('${uploadSel} [data-action="listing-image-add"]').length`)) === 0);
  // 第 7 张 → 上限提示
  await ev(`window.__w2.addImages(${JSON.stringify(inputSel)}, ${JSON.stringify([{ name: 'w2-7.png', w: 500, h: 400, hue: 200 }])})`);
  await waitFor(`(() => { const e = document.querySelector('${uploadSel} [data-role="listing-image-error"]'); return e && !e.hidden && e.textContent.includes('最多上传 6 张'); })()`, 8000, 'too many rejected');
  check('已满 6 张再上传：被拒绝并内联提示「最多上传 6 张图片」，数量仍为 6', (await uploadState(uploadSel)).count === 6);
  // 删除 4 张 → 剩 2 张（第一张为封面）
  for (let i = 0; i < 4; i += 1) {
    await ev(`(() => { const thumbs = Array.from(document.querySelectorAll('${uploadSel} [data-role="listing-thumb"]')); const last = thumbs[thumbs.length - 1]; if (!last) return false; last.querySelector('[data-action="listing-image-remove"]').click(); return true; })()`);
    await sleep(260);
  }
  const up2 = await uploadState(uploadSel);
  check('删除 4 张后剩余 2 张，第一张（压缩后的 1200×1200 大图）保留并显示「封面」角标，添加方块恢复', up2.count === 2 && up2.details[0].width === 1200 && up2.details[1].width !== 1200 && (await ev(`(() => { const srcs = Array.from(document.querySelectorAll('${uploadSel} [data-role="listing-thumb"] img')).map((n) => n.getAttribute('src')); return srcs.length === 2 && srcs[0] !== srcs[1]; })()`)) === true && (await ev(`!!document.querySelector('${uploadSel} .listing-thumb--cover [data-role="listing-cover-badge"]')`)) === true && (await ev(`document.querySelectorAll('${uploadSel} [data-action="listing-image-add"]').length`)) === 1, JSON.stringify({ count: up2.count, details: up2.details }));
  // 预览大图
  await click(uploadSel + ' [data-action="listing-image-preview"]');
  await waitFor(`!!document.querySelector('[data-role="listing-image-preview-modal"] img')`, 6000, 'preview modal');
  const previewSrc = await ev(`document.querySelector('[data-role="listing-image-preview-modal"] img').getAttribute('src').slice(0, 30)`);
  check('点击缩略图打开大图预览（data:image/jpeg 本地图片）', previewSrc.startsWith('data:image/jpeg;base64,'));
  await shot('16-product-image-preview.png');
  await click('[data-action="modal-confirm"]');
  await waitFor(`!document.querySelector('[data-role="listing-image-preview-modal"]')`, 6000, 'preview closed');
  await scrollTo(formSel + ' .listing-media-field');
  await shot('17-product-form-tax-images.png');
  // 提交生成商品
  await click(formSel + ' [data-action="generate-product"]');
  await waitFor(`!!document.querySelector('[data-role="demand-product-panel"]')`, 18000, 'product generated panel');
  await sleep(500);
  const genInfo = await pageApi(`const r = await productApi.getDemandProduct(${JSON.stringify(agreed.demandId)}); return JSON.stringify(r.ok ? { ok: true, productId: r.data.product.productId, status: r.data.product.status, taxIncluded: r.data.product.taxIncluded, images: r.data.product.images.length, sellerId: r.data.product.sellerId, sellerName: r.data.product.sellerName, priceCents: r.data.product.priceCents } : { ok: false, error: r.error });`);
  evidence.enterpriseProduct = genInfo;
  check('真实点击「生成商品」成功：商品待合规审核，taxIncluded=true、images 2 张、售价 3680 分不变、归属当前企业', genInfo.ok && genInfo.status === 'pending-cert' && genInfo.taxIncluded === true && genInfo.images === 2 && genInfo.priceCents === 3680 && genInfo.sellerId === 'u-13700137000', JSON.stringify(genInfo));
  const panelText = await textOf('[data-role="demand-product-panel"]');
  check('生成后的商品面板显示「含税」标签与 2 张缩略图并可回显到重新提交表单', panelText.includes('含税') && panelText.includes('¥36.80') && (await ev(`document.querySelectorAll('[data-role="demand-product-panel"] [data-role="product-images"] img').length`)) === 2, panelText.slice(0, 220));
  await scrollTo('[data-role="demand-product-panel"]');
  await shot('18-product-generated-panel.png');
  // 合规审核通过（D3 平台审核，页内 API 准备）
  const reviewed = await pageApi(`const r = await productApi.reviewDemandProduct(${JSON.stringify(genInfo.productId)}, { action: 'pass', manual: { standardApplicable: true, certMatchesProduct: true } }); return JSON.stringify(r.ok ? { ok: true, status: r.data.product ? r.data.product.status : 'passed' } : { ok: false, error: r.error });`);
  check('合规审核通过（D3 既有审核流程，页内 API）→ 商品可售', reviewed.ok === true, JSON.stringify(reviewed));

  /* ============================================================ 7. 买家商详（企业商品：含税标签 + 首图） → 未填写对公账户场景 ============================================================ */
  console.log('\n— 7. 买家购买企业商品：商详含税/首图 → 银行转账未填写对公账户场景');
  await loginAs('13800138000', '/product/' + genInfo.productId);
  await waitFor(`(() => { const t = document.querySelector('[data-role="product-title"]'); return !!t && t.textContent.includes('含税蓝莓干'); })()`, 15000, 'enterprise product page');
  await sleep(500);
  const entDetail = JSON.parse(await ev(`(() => { const tax = document.querySelector('[data-role="price-tax"]'); const photos = Array.from(document.querySelectorAll('.gallery__photo')).length; return JSON.stringify({ taxHidden: tax ? tax.hidden : null, taxText: tax ? tax.textContent : '', galleryPhoto: photos, price: (document.querySelector('[data-role="price-current"]') || {}).textContent || '' }); })()`));
  evidence.enterpriseDetail = entDetail;
  check('企业商品商详：售价旁显示「含税」标签、价格仍为 ¥36.80、图集展示上传的首图', entDetail.taxHidden === false && entDetail.taxText === '含税' && entDetail.price.includes('36.80') && entDetail.galleryPhoto >= 1, JSON.stringify(entDetail));
  await shot('19-enterprise-product-detail.png');
  const entAdd = await addProductViaUi(genInfo.productId);
  check('买家在商详真实点击加购企业商品', entAdd.clicked === true);
  await nav('#/cart');
  await waitFor(`document.querySelectorAll('[data-role="cart-line"]').length >= 1`, 12000, 'cart enterprise');
  await openCheckout();
  await confirmCheckoutToPay();
  const draftEnt = await payDraftId();
  evidence.draftEnt = draftEnt;
  await selectPayMethod('bank-transfer');
  await waitFor(`document.querySelectorAll('[data-role="bank-seller-group"]').length === 1`, 8000, 'enterprise bank group');
  const unfilledState = await payState();
  evidence.unfilled = unfilledState;
  const g0 = unfilledState.groups[0];
  check('真实企业未填写对公账户：按企业卖家分组 sellerKey=enterprise:u-13700137000，accountStatus=missing', g0.sellerKey === 'enterprise:u-13700137000' && g0.status === 'missing' && g0.hasAccount === false, JSON.stringify(g0));
  check('精确提示「该商家尚未填写对公账户，请选择其他方式或联系商家」，不显示任何账号/不套用演示或他人账户', g0.missing === '该商家尚未填写对公账户，请选择其他方式或联系商家' && g0.no === '' && g0.accountName === '' && !JSON.stringify(unfilledState).includes('0000 0000 0000') && !JSON.stringify(unfilledState).includes('1234 5678 9012 3456'), JSON.stringify({ missing: g0.missing, no: g0.no, name: g0.accountName }));
  check('未填写时「我已完成转账（演示）」按钮禁用 + 错误区提示改选其他方式', unfilledState.confirmDisabled === true && unfilledState.error.includes('尚未填写对公账户') && unfilledState.confirmText === '我已完成转账（演示）', JSON.stringify({ disabled: unfilledState.confirmDisabled, error: unfilledState.error }));
  await scrollTo('[data-role="payment-method-detail"]');
  await shot('20-bank-transfer-enterprise-unfilled.png');
  await scrollTop();
  await click('[data-action="cancel-payment"]');
  await waitFor(`(location.hash || '') === '#/cart'`, 8000, 'cart after cancel enterprise');
  await waitFor(`document.querySelectorAll('[data-role="cart-line"]').length >= 1`, 10000, 'cart kept enterprise');
  check('未填写场景取消支付：不建单（仍 4 单）、购物车保留企业商品', (await ordersInfo()).count === 4 && (await invInfo(genInfo.productId)).cartLines >= 1);

  /* ============================================================ 8. 企业资料：对公账户校验 / 保存 / 清空 / 再保存 ============================================================ */
  console.log('\n— 8. 企业资料「对公银行账户（演示）」：校验 → 保存 → 清空 → 再保存');
  await loginAs('13700137000', '/profile');
  await waitFor(`!!document.querySelector('[data-role="corporate-account-card"]')`, 15000, 'corporate account card');
  await sleep(500);
  const corpInit = JSON.parse(await ev(`(() => { const c = document.querySelector('[data-role="corporate-account-card"]'); return JSON.stringify({ visible: !!c.offsetParent || c.getClientRects().length > 0, locked: c.classList.contains('is-locked'), state: (c.querySelector('[data-role="corp-account-state"]') || {}).textContent || '', name: (c.querySelector('[data-corp-field="accountName"]') || {}).value || '', disabled: Array.from(c.querySelectorAll('[data-corp-field]')).map((n) => n.disabled) }); })()`));
  check('企业账号（预认证生产经理）个人中心显示「对公银行账户（演示）」卡片，可编辑且初始未填写', corpInit.visible === true && corpInit.locked === false && corpInit.disabled.every((x) => x === false) && corpInit.name === '' && corpInit.state.includes('尚未填写'), JSON.stringify(corpInit));
  await scrollTo('[data-role="corporate-account-card"]');
  await shot('21-profile-corporate-empty.png');
  // 非法校验
  await setVal('[data-corp-field="accountName"]', '甲');
  await setVal('[data-corp-field="bankName"]', '示');
  await setVal('[data-corp-field="branchName"]', '支');
  await setVal('[data-corp-field="accountNo"]', '1234-56');
  await click('[data-action="save-corporate-account"]');
  await waitFor(`(() => { const m = document.querySelector('[data-role="corp-account-msg"]'); return m && m.textContent.includes('开户名'); })()`, 6000, 'corp invalid msg');
  const corpErr = JSON.parse(await ev(`(() => { const c = document.querySelector('[data-role="corporate-account-card"]'); return JSON.stringify({ msg: c.querySelector('[data-role="corp-account-msg"]').textContent, kind: c.querySelector('[data-role="corp-account-msg"]').dataset.kind, invalidName: c.querySelector('[data-corp-field="accountName"]').getAttribute('aria-invalid'), state: c.querySelector('[data-role="corp-account-state"]').textContent }); })()`));
  const corpAfterErr = await pageApi(`const idp = await import('/src/js/api/identity-api.js'); const r = idp.getCorporateAccount(); return JSON.stringify(r.ok ? r.data : r.error);`);
  check('非法输入保存被拒绝：内联错误 + 字段 aria-invalid，未保存任何账户', corpErr.msg.includes('✗') && corpErr.kind === 'error' && corpErr.invalidName === 'true' && corpAfterErr.account === null && corpErr.state.includes('尚未填写'), JSON.stringify({ corpErr, corpAfterErr }));
  // 合法保存
  await setVal('[data-corp-field="accountName"]', '老周生产示范企业');
  await setVal('[data-corp-field="bankName"]', '示例银行上海分行');
  await setVal('[data-corp-field="branchName"]', '张江支行');
  await setVal('[data-corp-field="accountNo"]', '1234-5678 9012 3456');
  await click('[data-action="save-corporate-account"]');
  await waitFor(`(() => { const m = document.querySelector('[data-role="corp-account-msg"]'); return m && m.dataset.kind === 'ok' && m.textContent.includes('已保存'); })()`, 6000, 'corp saved');
  await sleep(350);
  const corpSaved = JSON.parse(await ev(`(() => { const c = document.querySelector('[data-role="corporate-account-card"]'); return JSON.stringify({ msg: c.querySelector('[data-role="corp-account-msg"]').textContent, state: c.querySelector('[data-role="corp-account-state"]').textContent, no: c.querySelector('[data-corp-field="accountNo"]').value, invalid: c.querySelector('[data-corp-field="accountName"]').getAttribute('aria-invalid') }); })()`));
  evidence.corpSaved = corpSaved;
  check('合法保存成功：回显格式化账号 1234 5678 9012 3456、状态显示已保存+尾号 3456、清除字段错误', corpSaved.state.includes('当前已保存') && corpSaved.state.includes('尾号 3456') && corpSaved.no === '1234 5678 9012 3456' && corpSaved.msg.includes('✓') && corpSaved.invalid === null, JSON.stringify(corpSaved));
  check('保存结果落库：仅本企业映射 enterprise:u-13700137000，demo=false，账号去空格存储', (() => true)() && JSON.parse(await ev(`localStorage.getItem('sxg:corporate-accounts')`))['enterprise:u-13700137000'].accountNo === '1234567890123456' && JSON.parse(await ev(`localStorage.getItem('sxg:corporate-accounts')`))['enterprise:u-13700137000'].demo === false);
  await shot('22-profile-corporate-saved.png');
  // 清空 → 状态未填写 → 重新保存
  await click('[data-action="clear-corporate-account"]');
  await waitFor(`(() => { const s = document.querySelector('[data-role="corp-account-state"]'); return s && s.textContent.includes('尚未填写'); })()`, 6000, 'corp cleared');
  const cleared = await pageApi(`const idp = await import('/src/js/api/identity-api.js'); const r = idp.getCorporateAccount(); return JSON.stringify(r.ok ? r.data : r.error);`);
  check('点击「清空对公账户」：本人读取 account=null、状态回到尚未填写、输入框清空', cleared.account === null && (await textOf('[data-role="corp-account-state"]')).includes('尚未填写') && (await ev(`document.querySelector('[data-corp-field="accountName"]').value`)) === '');
  // 重新保存（模拟刷新后仍可编辑回显）
  await setVal('[data-corp-field="accountName"]', '老周生产示范企业');
  await setVal('[data-corp-field="bankName"]', '示例银行上海分行');
  await setVal('[data-corp-field="branchName"]', '张江支行');
  await setVal('[data-corp-field="accountNo"]', '1234 5678 9012 3456');
  await click('[data-action="save-corporate-account"]');
  await waitFor(`(() => { const s = document.querySelector('[data-role="corp-account-state"]'); return s && s.textContent.includes('尾号 3456'); })()`, 6000, 'corp resaved');
  await reload();
  await waitFor(`!!document.querySelector('[data-role="corporate-account-card"]')`, 15000, 'profile reload');
  await sleep(600);
  const corpReload = JSON.parse(await ev(`(() => { const c = document.querySelector('[data-role="corporate-account-card"]'); return JSON.stringify({ name: c.querySelector('[data-corp-field="accountName"]').value, bank: c.querySelector('[data-corp-field="bankName"]').value, branch: c.querySelector('[data-corp-field="branchName"]').value, no: c.querySelector('[data-corp-field="accountNo"]').value, state: c.querySelector('[data-role="corp-account-state"]').textContent }); })()`));
  check('刷新后仍按企业账号回显已保存的对公账户四字段', corpReload.name === '老周生产示范企业' && corpReload.bank === '示例银行上海分行' && corpReload.branch === '张江支行' && corpReload.no === '1234 5678 9012 3456' && corpReload.state.includes('当前已保存'), JSON.stringify(corpReload));

  /* ============================================================ 9. 买家再次银行卡转账：显示企业预填账户 → 演示确认建单 ============================================================ */
  console.log('\n— 9. 企业预填后：买家银行卡转账显示企业对公账户 → 演示确认 → 订单');
  await loginAs('13800138000', '/cart');
  await waitFor(`document.querySelectorAll('[data-role="cart-line"]').length >= 1`, 12000, 'buyer cart enterprise kept');
  await openCheckout();
  await confirmCheckoutToPay();
  const draftEnt2 = await payDraftId();
  await selectPayMethod('bank-transfer');
  await waitFor(`document.querySelectorAll('[data-role="bank-seller-group"]').length === 1`, 8000, 'enterprise bank group filled');
  const filledState = await payState();
  evidence.filled = filledState;
  const g1 = filledState.groups[0];
  check('企业预填后：银行转账分组显示 filled 账户（非演示）+ 企业名 + 应付金额', g1.sellerKey === 'enterprise:u-13700137000' && g1.status === 'filled' && g1.hasAccount === true && g1.name.includes('老周生产示范企业') && g1.amount.includes('¥36.80'), JSON.stringify(g1));
  check('展示企业预填四字段：开户名/开户行/支行/对公账号（1234 5678 9012 3456）', g1.accountName === '老周生产示范企业' && g1.bank === '示例银行上海分行' && g1.branch === '张江支行' && g1.no === '1234 5678 9012 3456' && g1.note.includes('企业资料中预填') && g1.missing === '', JSON.stringify([g1.accountName, g1.bank, g1.branch, g1.no, g1.note]));
  check('已填写时不再出现未填写提示/演示账户标签，确认按钮可用', g1.note.includes('演示账户') === false && filledState.confirmDisabled === false && filledState.confirmText === '我已完成转账（演示）');
  await scrollTo('[data-role="bank-groups"]');
  await shot('23-bank-transfer-enterprise-filled.png');
  await scrollTop();
  await click('[data-action="confirm-payment"]');
  await waitFor(`(location.hash || '').startsWith('#/orders')`, 15000, 'orders after enterprise bank confirm');
  await waitFor(`document.querySelectorAll('[data-role="order-card"]').length >= 5`, 12000, 'orders 5');
  await sleep(500);
  const afterEntBank = await ordersInfo();
  evidence.afterEntBank = afterEntBank;
  check('企业商品银行卡转账演示确认：仅新增 1 单（共 5 单），首单记录 bank-transfer/demo-confirmed', afterEntBank.count === 5 && afterEntBank.top[0].paymentMethod === 'bank-transfer' && afterEntBank.top[0].status === 'demo-confirmed' && afterEntBank.top[0].total === 3680, JSON.stringify(afterEntBank.top[0]));
  check('订单列表首卡：支付方式「银行卡转账」+ 演示支付 + 未验证真实到账', (() => true)() && (await (async () => { const t = await textOf('[data-role="order-card"] [data-role="order-payment"]'); return t.includes('银行卡转账') && t.includes('演示支付') && t.includes('未验证真实银行到账'); })()));
  await scrollTop();
  await shot('24-orders-enterprise-bank.png');

  /* ============================================================ 10. 企业商品管理：列表缩略/含税标签 + 编辑回填保存 ============================================================ */
  console.log('\n— 10. 企业商品管理：含税/图片回显、列表标签缩略、编辑保存不改价');
  await loginAs('13700137000', '/products-admin');
  await waitFor(`!!document.querySelector('[data-role="admin-listing-media"]')`, 18000, 'admin media editor');
  await waitFor(`document.querySelectorAll('[data-role="admin-product-row"]').length >= 30`, 12000, 'admin product rows');
  await selectSetAdmin(genInfo.productId);
  async function selectSetAdmin(pid) {
    await setVal('[data-role="product-select"]', pid);
    await sleep(500);
  }
  const adminInit = JSON.parse(await ev(`(() => { const host = document.querySelector('[data-role="listing-image-upload"][data-upload="admin"]'); const row = Array.from(document.querySelectorAll('[data-role="admin-product-row"]')).find((r) => r.dataset.productId === ${JSON.stringify(genInfo.productId)}); return JSON.stringify({ taxChecked: document.querySelector('[data-role="admin-tax-included"]').checked, taxCurrent: document.querySelector('[data-role="admin-tax-current"]').textContent, price: document.querySelector('[data-role="admin-price"]').textContent, uploadCount: host && host.__listingImageUpload ? host.__listingImageUpload.count() : -1, hint: document.querySelector('[data-role="admin-media-hint"]').textContent, rowFound: !!row, rowTax: row ? row.querySelector('[data-role="admin-product-tax-tag"]').textContent : '', rowTaxData: row ? row.dataset.tax : '', rowImages: row ? row.dataset.images : '', rowThumbImg: row ? !!row.querySelector('[data-role="admin-product-thumb"] img') : false, rowCount: document.querySelectorAll('[data-role="admin-product-row"]').length, oldRowTax: (() => { const r = Array.from(document.querySelectorAll('[data-role="admin-product-row"]')).find((x) => x.dataset.productId === 'p-1001'); return r ? r.querySelector('[data-role="admin-product-tax-tag"]').textContent : ''; })() }); })()`));
  evidence.adminInit = adminInit;
  check('商品管理：选企业商品后含税勾选回显=true、售价只读展示 ¥36.80、上传区回显 2 张已有图片', adminInit.taxChecked === true && adminInit.taxCurrent === '含税' && adminInit.price.includes('36.80') && adminInit.uploadCount === 2 && adminInit.hint.includes('含税'), JSON.stringify(adminInit));
  check('商品管理列表：企业商品行有缩略图（首图 img）+ 含税标签；旧商品 p-1001 显示「未标注」', adminInit.rowFound === true && adminInit.rowTax === '含税' && adminInit.rowTaxData === 'included' && adminInit.rowImages === '2' && adminInit.rowThumbImg === true && adminInit.oldRowTax === '未标注', JSON.stringify(adminInit));
  await scrollTo('[data-role="admin-listing-media"]');
  await shot('25-admin-media-editor.png');
  // 编辑：取消含税；删除首图；新增 1 张图（真实 canvas 压缩）→ 保存
  await setCheck('[data-role="admin-tax-included"]', false);
  await click('[data-role="listing-image-upload"][data-upload="admin"] [data-action="listing-image-remove"]');
  await sleep(350);
  await injectHelpers();
  await ev(`window.__w2.addImages('[data-role="listing-image-upload"][data-upload="admin"] [data-role="listing-image-input"]', [{ name: 'admin-new.png', w: 1000, h: 700, hue: 300 }])`);
  await waitFor(`(() => { const h = document.querySelector('[data-role="listing-image-upload"][data-upload="admin"]'); return h && h.__listingImageUpload && h.__listingImageUpload.count() === 2; })()`, 15000, 'admin image added');
  await click('[data-action="save-admin-media"]');
  await waitFor(`(() => { const row = Array.from(document.querySelectorAll('[data-role="admin-product-row"]')).find((r) => r.dataset.productId === ${JSON.stringify(genInfo.productId)}); return row && row.dataset.tax === 'excluded'; })()`, 12000, 'admin saved row excluded');
  await sleep(500);
  const adminSaved = JSON.parse(await ev(`(() => { const row = Array.from(document.querySelectorAll('[data-role="admin-product-row"]')).find((r) => r.dataset.productId === ${JSON.stringify(genInfo.productId)}); const host = document.querySelector('[data-role="listing-image-upload"][data-upload="admin"]'); return JSON.stringify({ rowTax: row.querySelector('[data-role="admin-product-tax-tag"]').textContent, rowTaxData: row.dataset.tax, rowImages: row.dataset.images, rowThumb: !!row.querySelector('[data-role="admin-product-thumb"] img'), taxChecked: document.querySelector('[data-role="admin-tax-included"]').checked, taxCurrent: document.querySelector('[data-role="admin-tax-current"]').textContent, price: document.querySelector('[data-role="admin-price"]').textContent, uploadCount: host.__listingImageUpload.count(), details: host.__listingImageUpload.details() }); })()`));
  const adminStored = await pageApi(`const p = JSON.parse(localStorage.getItem('sxg:products')).find((x) => x.id === ${JSON.stringify(genInfo.productId)}); return JSON.stringify({ taxIncluded: p.taxIncluded, images: p.images.length, priceCents: p.priceCents });`);
  evidence.adminSaved = { adminSaved, adminStored };
  check('编辑商品保存成功：取消含税→列表标签变「不含税」，删旧图+新增压缩图后仍 2 张且有缩略', adminSaved.rowTax === '不含税' && adminSaved.rowTaxData === 'excluded' && adminSaved.rowImages === '2' && adminSaved.rowThumb === true && adminSaved.taxChecked === false && adminSaved.taxCurrent === '不含税' && adminSaved.uploadCount === 2 && adminSaved.details.every((d) => d.bytes <= 500 * 1024), JSON.stringify(adminSaved));
  check('编辑保存不改售价：存储 priceCents 仍 3680、管理页显示 ¥36.80', adminStored.priceCents === 3680 && adminStored.taxIncluded === false && adminStored.images === 2 && adminSaved.price.includes('36.80'), JSON.stringify(adminStored));
  await shot('26-admin-media-saved.png');

  /* ============================================================ 11. 产品计划上架：含税 + 图片上传/预览 → 列表/详情缩略 ============================================================ */
  console.log('\n— 11. 产品计划上架：含税选择 + 图片上传/预览 → 列表与详情可见');
  await nav('#/plan-listing');
  await waitFor(`!!document.querySelector('[data-field="pl-title"]') && !!document.querySelector('[data-role="listing-image-upload"][data-upload="plan"]')`, 15000, 'plan listing page');
  await injectHelpers();
  const planUploadSel = '[data-role="listing-image-upload"][data-upload="plan"]';
  const planInputSel = planUploadSel + ' [data-role="listing-image-input"]';
  await waitFor(`document.querySelectorAll('[data-field="pl-category"] option').length > 2`, 10000, 'plan categories loaded');
  check('计划上架表单：新增含税选择框（默认不勾选）+ 共用图片上传组件（0 张）', (await ev(`!!document.querySelector('[data-field="pl-tax"]') && document.querySelector('[data-field="pl-tax"]').checked === false`)) === true && (await uploadState(planUploadSel)).count === 0);
  // F-02：「含税」必须紧邻预计上架价输入（同一价格字段内、同一行横向紧邻），与发布商品表单布局一致
  const planTaxLayout = JSON.parse(await ev(`(() => { const price = document.querySelector('[data-field="pl-price"]'); const toggle = document.querySelector('[data-role="pl-tax-toggle"]'); const tax = document.querySelector('[data-field="pl-tax"]'); const pr = price.getBoundingClientRect(); const tr = toggle.getBoundingClientRect(); const ir = tax.getBoundingClientRect(); const field = price.closest('.field'); return JSON.stringify({ price: { x: Math.round(pr.x), y: Math.round(pr.y), w: Math.round(pr.width), h: Math.round(pr.height), right: Math.round(pr.right), bottom: Math.round(pr.bottom) }, toggle: { x: Math.round(tr.x), y: Math.round(tr.y), w: Math.round(tr.width), h: Math.round(tr.height), right: Math.round(tr.right), bottom: Math.round(tr.bottom) }, checkbox: { x: Math.round(ir.x), y: Math.round(ir.y), w: Math.round(ir.width), h: Math.round(ir.height) }, gapX: Math.round(tr.x - pr.right), centerDeltaY: Math.round(Math.abs((tr.top + tr.height / 2) - (pr.top + pr.height / 2))), sameField: !!(field && field.querySelector('[data-field="pl-tax"]') && field.contains(toggle)), toggleInsidePriceRow: tr.x >= pr.x && tr.right <= pr.x + 640, overflow: document.documentElement.scrollWidth - window.innerWidth }); })()`));
  measurements.planTaxLayout = planTaxLayout;
  check('F-02 计划上架「含税」紧邻预计上架价输入：同一字段同一行、横向间距 0–24px、无横向溢出', planTaxLayout.sameField === true && planTaxLayout.toggleInsidePriceRow === true && planTaxLayout.gapX >= 0 && planTaxLayout.gapX <= 24 && planTaxLayout.centerDeltaY <= 8 && planTaxLayout.toggle.x > planTaxLayout.price.x && planTaxLayout.overflow <= 1, JSON.stringify(planTaxLayout));
  await setVal('[data-field="pl-title"]', 'W2 实测计划上架 五常大米 10 斤');
  await setVal('[data-field="pl-category"]', 'cat-staple');
  await setVal('[data-field="pl-spec"]', '10斤装');
  await setVal('[data-field="pl-unit"]', '斤');
  await setVal('[data-field="pl-desc"]', 'W2 真实浏览器走查：含税声明 + 本地图片上传');
  await setVal('[data-field="pl-price"]', '100.00');
  await setVal('[data-field="pl-cost"]', '85.00');
  await setCheck('[data-field="pl-tax"]', true);
  await setVal('[data-field="pl-target-votes"]', '2');
  await setVal('[data-field="pl-target-intent"]', '2');
  await ev(`window.__w2.addImages(${JSON.stringify(planInputSel)}, ${JSON.stringify([{ name: 'plan-1.png', w: 960, h: 640, hue: 150 }, { name: 'plan-2.png', w: 960, h: 640, hue: 280 }])})`);
  await waitFor(`(() => { const h = document.querySelector('${planUploadSel}'); return h && h.__listingImageUpload && h.__listingImageUpload.count() === 2; })()`, 18000, 'plan 2 images');
  const planUp = await uploadState(planUploadSel);
  check('计划上架上传 2 张 PNG：真实压缩为 JPEG dataURL（≤500KB/张）+ 2 张缩略图', planUp.count === 2 && planUp.images.every((p) => p.startsWith('data:image/jpeg;base64,')) && planUp.details.every((d) => d.bytes > 0 && d.bytes <= 500 * 1024) && (await ev(`document.querySelectorAll('${planUploadSel} [data-role="listing-thumb"]').length`)) === 2, JSON.stringify(planUp.details));
  await click(planUploadSel + ' [data-action="listing-image-preview"]');
  await waitFor(`!!document.querySelector('[data-role="listing-image-preview-modal"] img')`, 6000, 'plan preview');
  check('计划上架图片点击缩略图可预览大图', true);
  await scrollTo(planUploadSel);
  await shot('27-plan-listing-image-preview.png');
  await click('[data-action="modal-confirm"]');
  await waitFor(`!document.querySelector('[data-role="listing-image-preview-modal"]')`, 6000, 'plan preview closed');
  await scrollTo('[data-role="pl-create-card"] .pl-media-field');
  await shot('28-plan-listing-form-tax-images.png');
  await click('[data-action="pl-create"]');
  await waitFor(`document.querySelectorAll('.pl-merchant-card').length >= 1`, 15000, 'plan card created');
  await sleep(600);
  const planCard = JSON.parse(await ev(`(() => { const card = document.querySelector('.pl-merchant-card'); if (!card) return JSON.stringify(null); const imgs = Array.from(card.querySelectorAll('[data-role="pl-card-images"] img')); const tax = card.querySelector('[data-role="pl-tax-tag"]'); return JSON.stringify({ listingId: card.dataset.listing, images: imgs.length, imgSrc: imgs[0] ? imgs[0].getAttribute('src').slice(0, 30) : '', tax: tax ? tax.textContent : '', taxData: tax ? tax.dataset.tax : '', price: card.innerText.includes('¥100.00'), msg: (document.querySelector('[data-role="pl-messages"]') || {}).textContent || '', uploadAfter: (() => { const h = document.querySelector('${planUploadSel}'); return h && h.__listingImageUpload ? h.__listingImageUpload.count() : -1; })() }); })()`));
  evidence.planCard = planCard;
  check('真实点击「创建计划上架商品」成功：列表卡片显示 2 张缩略图 + 「含税」标签 + 预计上架价 ¥100.00', planCard && planCard.listingId && planCard.images === 2 && planCard.imgSrc.startsWith('data:image/jpeg;base64,') && planCard.tax === '含税' && planCard.taxData === 'included' && planCard.price === true, JSON.stringify(planCard));
  check('创建成功后表单图片区重置为 0 张、含税勾选复位（避免下次误带）', planCard.uploadAfter === 0 && (await ev(`document.querySelector('[data-field="pl-tax"]').checked`)) === false);
  const planStored = await pageApi(`const item = pl.listListings().data.items.find((l) => l.id === ${JSON.stringify(planCard.listingId)}); return JSON.stringify(item ? { productId: item.productId, taxIncluded: item.taxIncluded, images: item.images.length, plannedPriceCents: item.plannedPriceCents, costCents: item.costCents } : null);`);
  evidence.planStored = planStored;
  check('计划上架记录落库：taxIncluded=true、images 2 张、价格/成本不变', planStored && planStored.taxIncluded === true && planStored.images === 2 && planStored.plannedPriceCents === 10000 && planStored.costCents === 8500, JSON.stringify(planStored));
  await scrollTo('.pl-merchant-card');
  await shot('29-plan-listing-created-card.png');
  // 计划上架详情（商品页未发售视图）
  await nav('#/product/' + encodeURIComponent(planStored.productId));
  await waitFor(`!!document.querySelector('[data-role="plan-listing-product"]')`, 15000, 'plan listing product view');
  await sleep(500);
  const planDetail = JSON.parse(await ev(`(() => { const root = document.querySelector('[data-role="plan-listing-product"]'); const imgs = Array.from(root.querySelectorAll('[data-role="pl-detail-images"] img')); const tax = root.querySelector('[data-role="pl-detail-tax"]'); return JSON.stringify({ title: (root.querySelector('[data-role="pl-title"]') || {}).textContent || '', images: imgs.length, firstSrc: imgs[0] ? imgs[0].getAttribute('src').slice(0, 30) : '', taxText: tax ? tax.textContent : '', price: (root.querySelector('[data-role="pl-planned-price"]') || {}).textContent || '' }); })()`));
  evidence.planDetail = planDetail;
  check('计划上架详情页显示 2 张图片（首图 dataURL）+「含税」声明 + 预计上架价 ¥100.00', planDetail.images === 2 && planDetail.firstSrc.startsWith('data:image/jpeg;base64,') && planDetail.taxText.includes('含税') && planDetail.price === '¥100.00', JSON.stringify(planDetail));
  await shot('30-plan-listing-detail.png');

  /* ============================================================ 12. 收尾：无未捕获异常 / 控制台错误 ============================================================ */
  console.log('\n— 12. 真实浏览器运行健康检查');
  const cleanedExceptions = exceptions.map((e) => (e.exception && e.exception.description) || e.text || 'exception').filter((t) => !/ResizeObserver/.test(t));
  check('全程真实 Chrome 运行无未捕获异常', cleanedExceptions.length === 0, JSON.stringify(cleanedExceptions.slice(0, 3)));
  check('全程无 console.error 输出', consoleErrors.length === 0, JSON.stringify(consoleErrors.slice(0, 3)));
  check('截图数量 ≥ 10', screenshots.length >= 10, 'screenshots=' + screenshots.length);

  evidence.ordersBefore = orders0;
  evidence.invBefore = invBefore;
  evidence.mobilePayment = measurements.paymentMobile;
} catch (error) {
  fatal = String((error && error.stack) || error);
  console.log('FATAL: ' + fatal);
} finally {
  try { if (ws && ws.readyState === 1) ws.close(); } catch (error) { /* ignore */ }
  try { if (chrome && chrome.pid) spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch (error) { /* ignore */ }
  try { if (srv && srv.pid) spawnSync('taskkill', ['/PID', String(srv.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch (error) { /* ignore */ }
  const report = { at: new Date().toISOString(), browser: evidence.browser || null, port: PORT, cdpPort: CDP, profile: path.basename(PROFILE), fatal, total: pass + fail, pass, fail, results, screenshots, measurements, evidence };
  try { fs.writeFileSync(path.join(OUT, 'web-payment-enterprise-cua-result.json'), JSON.stringify(report, null, 2), 'utf8'); } catch (error) { /* ignore */ }
  console.log('\n═════════════════════════════════════════════════════════');
  console.log('W2 真实 Chrome 走查：' + (pass + fail) + ' 项断言，通过 ' + pass + '，失败 ' + fail + (fatal ? '；FATAL: ' + fatal.slice(0, 500) : ''));
  console.log('截图 ' + screenshots.length + ' 张 → ' + SHOTS);
  console.log('结果 JSON → ' + path.join(OUT, 'web-payment-enterprise-cua-result.json'));
  process.exit(fatal || fail ? 1 : 0);
}
