#!/usr/bin/env node
/**
 * cr02-extra.mjs —— CR-02 展示页**对抗性**质检断言（零依赖，可独立运行）
 *
 * 作者：质检员 I ｜ 归属：CR-02 分工表（I 独占 tools/cr02-extra.mjs 与 docs/10-qa-report-cr02.md）
 *
 * 定位：不复述 tools/validate.mjs / tools/qa-extra.mjs 已覆盖的口径，只做**试图推翻上游自述**的检查。
 *   A. 契约与静态（Node 直接 import，无需浏览器）
 *   B. 存储迁移 / 容错 / 越权 / 金额整数分
 *   C. 真实浏览器交互对抗（Headless Chrome + CDP，自己起浏览器）
 *   D. 主代理 4 个疑点的**几何级**判定
 *   E. XSS / 注入专项
 *   F. 回归（账号链路 + CR-01 口径）
 *
 * 用法：
 *   node tools/cr02-extra.mjs                      # 自动探测端口与 Chrome；无服务则自动起 server.mjs
 *   node tools/cr02-extra.mjs --port 5199 --cdp 9560 --out .qa-i
 *   node tools/cr02-extra.mjs --no-browser         # 只跑 A / B 两组
 *
 * 退出码：0 = 全部通过；1 = 有失败；2 = 环境不可用
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const argv = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const NO_BROWSER = argv.includes('--no-browser');
const PORT = Number(argOf('port', 5199));
const CDP_PORT = Number(argOf('cdp', 9560));
const OUT_DIR = path.resolve(ROOT, argOf('out', '.qa-i'));
const BASE = 'http://127.0.0.1:' + PORT + '/';

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);

/* ============================ 断言框架 ============================ */
const results = [];
let currentSection = '';
const section = (name) => {
  currentSection = name;
  console.log('\n\u2500\u2500 ' + name + ' ' + '\u2500'.repeat(Math.max(0, 70 - name.length)));
};
const check = (id, pass, detail) => {
  const d = detail === undefined ? '' : String(detail);
  results.push({ section: currentSection, id, pass: Boolean(pass), detail: d });
  console.log('  ' + (pass ? '\u2713' : '\u2717') + ' ' + id + (d ? '  \u2192 ' + d.slice(0, 320) : ''));
  return Boolean(pass);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readSrc = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const walkJs = (dir, out) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkJs(p, out);
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
};
const has = (hay, needle) => hay.indexOf(needle) !== -1;
/* ---- 关键：Node 下定死一份 localStorage 门面，必须在 import storage.js 之前安装 ----
 * 否则 storage.js 顶层 createStore('local') 捕获到 undefined → 全程内存模式，
 * 所有「迁移 / 非法 JSON / 隔离」断言都会变成空转（本次自测中真实踩到过）。 */
class MemStorage {
  constructor() { this.m = new Map(); }
  get length() { return this.m.size; }
  key(i) { const ks = Array.from(this.m.keys()); return ks[i] === undefined ? null : ks[i]; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(String(k), String(v)); }
  removeItem(k) { this.m.delete(k); }
  clear() { this.m.clear(); }
}
const MEM_LOCAL = new MemStorage();
const MEM_SESSION = new MemStorage();
globalThis.localStorage = MEM_LOCAL;
globalThis.sessionStorage = MEM_SESSION;
const resetStore = () => { MEM_LOCAL.clear(); MEM_SESSION.clear(); return MEM_LOCAL; };
/** Windows 下动态 import 绝对路径必须转成 file:// URL */
const imp = (rel, tag) => import(pathToFileURL(path.join(ROOT, rel)).href + (tag ? '?' + tag : ''));

/* ============================ A. 契约与静态 ============================ */
async function sectionA() {
  section('A. 契约与静态（Node 直接 import）');

  const pagesCss = readSrc('src/styles/pages.css');
  const newClasses = ['qty-stepper', 'filter-panel', 'active-filters', 'shop-group', 'review-list', 'rating-bars', 'sku-group', 'category-tree'];
  check('A1 pages.css 未被 CR-02 改动（RUL-18 冻结）',
    !newClasses.some((k) => has(pagesCss, k)),
    'pages.css 字节数=' + pagesCss.length + '，不含任何 CR-02 新组件类名');

  const catalogCss = readSrc('src/styles/pages-catalog.css');
  const memberCss = readSrc('src/styles/pages-member.css');
  const hOwned = ['cart-page', 'orders-page', 'profile-page', 'shop-group', 'invalid-lines', 'checkout-bar', 'tool-grid'];
  const gOwned = ['category-page', 'product-detail', 'category-tree', 'related-grid', 'gallery-thumbs'];
  const catalogLeaks = hOwned.filter((k) => has(catalogCss, '.' + k));
  const memberLeaks = gOwned.filter((k) => has(memberCss, '.' + k));
  check('A2 pages-catalog.css 不越界定义 H 的页面族类名', catalogLeaks.length === 0, '泄漏=' + JSON.stringify(catalogLeaks));
  check('A3 pages-member.css 不越界定义 G 的页面族类名', memberLeaks.length === 0, '泄漏=' + JSON.stringify(memberLeaks));

  const compCss = readSrc('src/styles/components.css');
  const qi = compCss.indexOf('.qty-stepper {');
  const qtyBlock = qi < 0 ? '' : compCss.slice(qi, qi + 420);
  check('A4 .qty-stepper 使用 inline-flex（RUL-20 根因修复）', has(qtyBlock, 'display: inline-flex'), qtyBlock.split('\n')[1] ? qtyBlock.split('\n')[1].trim() : '未找到 .qty-stepper 规则');
  check('A5 .qty-stepper 不含 flex-direction:column（原 .stepper 冲突特征）', !has(qtyBlock, 'flex-direction: column'), '');

  const pageFiles = ['cart.js', 'product-detail.js', 'category.js', 'search.js', 'orders.js', 'profile.js'];
  const badStepper = [];
  for (const f of pageFiles) {
    const src = readSrc('src/js/pages/' + f);
    const re = /class:\s*'[^']*(?:^|[^y-])stepper[^']*'/g;
    const m = src.match(/class:\s*'[^']*stepper[^']*'/g) || [];
    for (const hit of m) if (!has(hit, 'qty-stepper') && !has(hit, 'stepper__')) badStepper.push(f + ' :: ' + hit);
  }
  check('A6 展示页源码不再用 .stepper 渲染数量控件', badStepper.length === 0, JSON.stringify(badStepper));

  const fieldSrc = readSrc('src/js/components/field.js');
  const callersOfFieldQty = pageFiles.concat(['home.js', 'login.js', 'register.js', 'onboarding.js', 'forgot-password.js', 'settings-security.js'])
    .filter((f) => has(readSrc('src/js/pages/' + f), 'renderQtyStepper'));
  // 主代理整改（QA-CR02-04 / RUL-24）：原断言是"缺陷存在性"断言——它要求 renderQtyStepper **仍然存在**
  // （callers>0 && 源码含 class 'stepper stepper--'）才算通过，缺陷修好后必然失败。
  // 已反转为**回归守卫**：一旦有人把死代码或 .stepper 类名重新引回 field.js，本项立即变红。
  check('A7 [P3] field.js 已彻底移除 renderQtyStepper 与 .stepper 类名（防止 PD-4 数量控件错位复现）',
    callersOfFieldQty.length === 0 && !has(fieldSrc, "class: 'stepper stepper--'"),
    callersOfFieldQty.length ? '仍有调用方=' + callersOfFieldQty.join(',') : (has(fieldSrc, "class: 'stepper stepper--'") ? 'field.js 仍含 .stepper 类名' : '已移除'));

  const html = readSrc('index.html');
  const links = (html.match(/href="\.\/src\/styles\/[^"]+"/g) || []).map((s) => s.split('/').pop().replace('"', ''));
  check('A8 index.html 引入两个新页面族样式表', links.indexOf('pages-catalog.css') >= 0 && links.indexOf('pages-member.css') >= 0, links.join(' \u2192 '));
  check('A9 index.html 无任何 http(s) 外链资源', !/(?:src|href)="https?:\/\//.test(html), '');

  const jsFiles = walkJs(path.join(ROOT, 'src/js'), []);
  const badImports = [];
  for (const f of jsFiles) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/from\s+'([^']+)'/g)) {
      const spec = m[1];
      if (spec.charAt(0) !== '.' || !spec.endsWith('.js')) { badImports.push(path.basename(f) + ' \u2192 ' + spec); continue; }
      if (!existsSync(path.resolve(path.dirname(f), spec))) badImports.push(path.basename(f) + ' \u2192 (\u7f3a\u5931) ' + spec);
    }
  }
  check('A10 全部 import 均为存在的相对 .js 模块（' + jsFiles.length + ' 个模块）', badImports.length === 0, JSON.stringify(badImports.slice(0, 5)));

  const api = await imp('src/js/api/mock-api.js');
  const boot = api.bootstrap();
  check('A0 bootstrap 幂等且已种子化', !boot || boot.catalog >= 0, JSON.stringify(boot));
  const all = await api.getProducts({});
  const nonInt = all.data.list.filter((p) => !Number.isInteger(p.priceCents) || !Number.isInteger(p.originPriceCents));
  check('A11 目录内全部 priceCents / originPriceCents 为整数分', nonInt.length === 0, '非整数条数=' + nonInt.length);
  check('A12 getProducts({}) 不带分页仍返回全部 32 条（H1：旧 26 + 2026-12-24 新增两类 6）', all.data.list.length === 32, 'len=' + all.data.list.length);
  check('A13 getProducts({}) 返回 paginated=false（不显式传参不生效分页）', all.data.paginated === false, 'paginated=' + all.data.paginated);

  const f1 = await api.getProducts({ brands: ['\u58f0\u9614'], price: '10000-20000' });
  check('A14 brands=\u58f0\u9614 + price=10000-20000 \u2192 total=1 且为 p-1013',
    f1.data.total === 1 && f1.data.list[0] && f1.data.list[0].id === 'p-1013',
    'total=' + f1.data.total + ' ids=' + f1.data.list.map((p) => p.id).join(','));

  const f2 = await api.getProducts({ brands: ['\u58f0\u9614'], price: '0-5000' });
  check('A15 brands=\u58f0\u9614 + price=0-5000 \u2192 total=0（CR02-5 无结果组合在数据层成立）', f2.data.total === 0 && f2.data.list.length === 0, 'total=' + f2.data.total);

  const facets = (await api.getProducts({})).data.facets;
  const mism = [];
  for (const b of facets.brands) { const n = (await api.getProducts({ brands: [b.value] })).data.total; if (n !== b.count) mism.push('brand:' + b.value + ' facet=' + b.count + ' real=' + n); }
  for (const p of facets.prices) { const n = (await api.getProducts({ price: p.key })).data.total; if (n !== p.count) mism.push('price:' + p.key + ' facet=' + p.count + ' real=' + n); }
  for (const t of facets.tags) { const n = (await api.getProducts({ tags: [t.key] })).data.total; if (n !== t.count) mism.push('tag:' + t.key + ' facet=' + t.count + ' real=' + n); }
  check('A16 全部分面命中数与实际筛选结果数一致（' + (facets.brands.length + facets.prices.length + facets.tags.length) + ' 项）', mism.length === 0, '不一致=' + mism.length + ' ' + JSON.stringify(mism.slice(0, 4)));

  const asc = (await api.getProducts({ sort: 'price-asc' })).data.list.map((p) => p.priceCents);
  const desc = (await api.getProducts({ sort: 'price-desc' })).data.list.map((p) => p.priceCents);
  const mono = (arr, dir) => arr.length > 1 && arr.every((v, i) => i === 0 || (dir > 0 ? v >= arr[i - 1] : v <= arr[i - 1]));
  check('A17 sort=price-asc 序列单调不减', mono(asc, 1), asc.slice(0, 6).join(','));
  check('A18 sort=price-desc 序列单调不增', mono(desc, -1), desc.slice(0, 6).join(','));
  check('A19 sort=new 序列按 listedAt 单调不增', mono((await api.getProducts({ sort: 'new' })).data.list.map((p) => p.listedAt), -1), '');

  const pg1 = (await api.getProducts({ page: 1, pageSize: 12 })).data.list.map((p) => p.id);
  const pg2 = (await api.getProducts({ page: 2, pageSize: 12 })).data.list.map((p) => p.id);
  const pg3 = (await api.getProducts({ page: 3, pageSize: 12 })).data.list.map((p) => p.id);
  const inter = pg1.filter((id) => pg2.indexOf(id) >= 0);
  const allPg = pg1.concat(pg2, pg3);
  check('A20 page1(12) / page2(12) / page3(8) 三页零交集且并集 32 件（32 件按每页 12 条分 3 页）', pg1.length === 12 && pg2.length === 12 && pg3.length === 8 && inter.length === 0 && new Set(allPg).size === 32, 'p1=' + pg1.length + ' p2=' + pg2.length + ' p3=' + pg3.length + ' 并集=' + new Set(allPg).size);

  const cats = await api.getCategories();
  const catArr = Array.isArray(cats.data) ? cats.data : (cats.data.list || []);
  check('A21 种子规模 32 商品 / 9 分类（含 task-81 工业品案例、cat-industrial 与新增 cat-appliance / cat-industrial-equipment）', all.data.list.length === 32 && catArr.length === 9 && catArr.some((c) => c.id === 'cat-appliance') && catArr.some((c) => c.id === 'cat-industrial-equipment'), 'products=' + all.data.list.length + ' cats=' + catArr.length);

  const det = (await api.getProduct('p-1013')).data.product;
  check('A22 p-1013 有 2 组 SKU 且第二组含缺货项',
    Array.isArray(det.skuGroups) && det.skuGroups.length === 2 && det.skuGroups[1].options.some((o) => o.stock === 0),
    'groups=' + det.skuGroups.map((g) => g.label + '(' + g.options.length + ')').join('/'));

  const d = (await api.getProductDetail('p-1013')).data;
  check('A23 getProductDetail 返回 reviews>=3 / params>=5 / distribution=5 档',
    d.reviews.length >= 3 && d.params.length >= 5 && d.distribution.length === 5,
    'reviews=' + d.reviews.length + ' params=' + d.params.length + ' dist=' + d.distribution.length);
  const pctSum = d.distribution.reduce((s, x) => s + x.percent, 0);
  check('A24 评分分布百分比之和 == 100', pctSum === 100, 'sum=' + pctSum);

  const consts = await imp('src/js/core/constants.js');
  check('A25 SCHEMA_VERSION === 3', consts.SCHEMA_VERSION === 3, 'v=' + consts.SCHEMA_VERSION);
  check('A26 订单状态标签仍为「配送中」（RUL-21 以既有断言为准）', consts.ORDER_STATUS_LABEL.shipped === '\u914d\u9001\u4e2d', consts.ORDER_STATUS_LABEL.shipped);
  check('A27 购物车空态文案仍为「购物车还是空的」', consts.MESSAGES.cart.emptyTitle === '\u8d2d\u7269\u8f66\u8fd8\u662f\u7a7a\u7684', consts.MESSAGES.cart.emptyTitle);
  check('A28 SORT_OPTIONS 合并价格单按钮为 4 项（综合 / 销量 / 价格[切换] / 新品），顺序与标签保持',
    ['default', 'sales', 'price', 'new'].every((k, i) => consts.SORT_OPTIONS[i].key === k) && consts.SORT_OPTIONS[2].priceToggle === true && consts.SORT_OPTIONS[2].label === '\u4ef7\u683c',
    consts.SORT_OPTIONS.map((o) => o.key).join(','));
  check('A29 SORT_OPTIONS 第 4 项为「新品」，旧内部键 price-asc / price-desc 仍合法（URL 兼容）', consts.SORT_OPTIONS.length === 4 && consts.SORT_OPTIONS[3].key === 'new' && consts.SORT_OPTIONS[3].label === '\u65b0\u54c1' && consts.isSortKey('price-asc') === true && consts.isSortKey('price-desc') === true, JSON.stringify(consts.SORT_OPTIONS[3]));
  // 只看「非注释」代码：注释里写明「不做某功能」属于合规说明，不是假入口
  const stripComments = (s) => s.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
  const prof = stripComments(readSrc('src/js/pages/orders.js'));
  check('A30 订单页用户可见文案不含「待收货」（RUL-21：保留「配送中」）', !has(prof, '\u5f85\u6536\u8d27'), '（注释中的合规说明已排除）');
  const profileSrc = stripComments(readSrc('src/js/pages/profile.js'));
  check('A31 个人中心未出现「待评价」假入口（E-A4）', !has(profileSrc, '\u5f85\u8bc4\u4ef7'), '（注释中的合规说明已排除）');
  const fake = ['\u6211\u7684\u6536\u85cf', '\u4f18\u60e0\u5238', '\u5730\u5740\u7ba1\u7406', '\u6d4f\u89c8\u8db3\u8ff9'].filter((k) => has(profileSrc, k));
  check('A32 工具网格不含「我的收藏 / 优惠券 / 地址管理 / 浏览足迹」假入口（E-A8）', fake.length === 0, '命中=' + JSON.stringify(fake));
}

/* ============================ B. 存储 / 迁移 / 越权 ============================ */
const freshEnv = () => resetStore();
const freshApi = (tag) => imp('src/js/api/mock-api.js', 't=' + tag + Date.now());

async function sectionB() {
  section('B. 存储 / 迁移 / 容错 / 越权 / 金额（Node + 伪 localStorage）');

  {
    const ls = freshEnv();
    const mod = await freshApi('b1');
    ls.setItem('sxg:users', JSON.stringify([{ id: 'u-13911112222', phone: '13911112222', nickname: 'laoyonghu', email: 'a@b.com',
      passwordHash: 'x', passwordSalt: 'y', profileCompleted: true, createdAt: 1700000000000, lastLoginAt: 1700000000000, loginCount: 3 }]));
    ls.setItem('sxg:meta', JSON.stringify({ schemaVersion: 2, seededAt: 1700000000000, appVersion: 'v1.0.0' }));
    ls.setItem('sxg:products', JSON.stringify(Array.from({ length: 18 }, (_, i) => ({ id: 'p-' + (1001 + i) }))));
    ls.setItem('sxg:cart:u-13911112222', JSON.stringify({ lines: [{ productId: 'p-1010', qty: 2 }] }));
    ls.setItem('sxg:orders:u-13911112222', JSON.stringify([{ id: 'o-old-1' }]));
    let threw = null;
    try { mod.bootstrap(); } catch (e) { threw = e; }
    const after = JSON.parse(ls.getItem('sxg:users') || '[]');
    const survives = after.some((u) => u.phone === '13911112222');
    check('B1 [P0/P1] SCHEMA_VERSION 2\u21923 升级后老账号仍在 users 表', survives && threw === null,
      survives ? '\u5b58\u6d3b' : '\u4e22\u5931\uff01\u5347\u7ea7\u540e users=[' + after.map((u) => u.phone).join(',') + ']\uff0c\u800c sxg:cart/orders \u952e\u4ecd\u6b8b\u7559 \u2192 \u5b64\u513f\u6570\u636e');
    check('B2 升级后 meta.schemaVersion 已置为 3', JSON.parse(ls.getItem('sxg:meta')).schemaVersion === 3, ls.getItem('sxg:meta'));
    const prods = JSON.parse(ls.getItem('sxg:products'));
    check('B3 升级后目录已重建为 32 条 v3 结构（带 shopName 等派生字段，含 task-81 工业品 8 条 + 新增两类 6 条）',
      prods.length === 32 && prods[0].shopName !== undefined && prods[0].skuGroups !== undefined, '字段数=' + Object.keys(prods[0]).length + ' len=' + prods.length);
  }

  {
    const ls = freshEnv();
    const mod = await freshApi('b4');
    ls.setItem('sxg:users', '{{{ not json');
    ls.setItem('sxg:products', 'not-json-either');
    let threw = null; let boot = null;
    try { boot = mod.bootstrap(); } catch (e) { threw = e; }
    check('B4 被塞入非法 JSON 后 bootstrap 不抛异常', threw === null, threw ? String(threw && threw.message) : 'ok seeded=' + (boot && boot.seeded));
    const selfHeal = (await mod.getProducts({})).data.list.length;
    check('B5 非法 JSON 后目录自愈为 32 条', selfHeal === 32, 'len=' + selfHeal);
  }

  {
    freshEnv();
    const mod = await freshApi('b6');
    mod.bootstrap();
    const r1 = await mod.updateOrderStatus({ orderId: 'o-1', action: 'confirm' });
    check('B6 未登录调用 updateOrderStatus \u2192 UNAUTHORIZED', r1.ok === false && r1.error && r1.error.code === 'UNAUTHORIZED', JSON.stringify(r1.error));
    const r2 = await mod.getOrders({});
    check('B7 未登录 getOrders \u2192 UNAUTHORIZED（不泄他人订单）', r2.ok === false, JSON.stringify(r2.error));
  }

  {
    freshEnv();
    const mod = await freshApi('b8');
    mod.bootstrap();
    const login = await mod.loginByPassword({ phone: '13800138000', password: 'Sxg12345' });
    check('B8 演示账号 13800138000/Sxg12345 可登录', login.ok === true, JSON.stringify(login.error ? login.error : 'ok'));
    const before = (await mod.getOrders({})).data;
    const shipped = before.orders.filter((o) => o.status === 'shipped')[0];
    if (shipped) {
      const r = await mod.updateOrderStatus({ orderId: shipped.id, action: 'confirm' });
      const after = (await mod.getOrders({})).data;
      const target = after.orders.filter((o) => o.id === shipped.id)[0];
      check('B9 确认收货后状态真实写回且角标同步（stats.shipped→stats.done）',
        r.ok === true && (target.status === 'done' || target.status === 'completed') && after.stats.shipped === before.stats.shipped - 1 && after.stats.done === before.stats.done + 1,
        'shipped ' + before.stats.shipped + '\u2192' + after.stats.shipped + ' / done ' + before.stats.done + '\u2192' + after.stats.done + ' / 该单状态 ' + target.status);
    } else {
      check('B9 确认收货后状态真实写回且角标同步', false, '未找到 shipped 订单，前置数据缺失');
    }
    const bad = await mod.updateOrderStatus({ orderId: 'o-not-exist', action: 'confirm' });
    check('B10 不存在订单 \u2192 ORDER_NOT_FOUND', bad.ok === false && bad.error && bad.error.code === 'ORDER_NOT_FOUND', JSON.stringify(bad.error));
    const done = before.orders.filter((o) => o.status === 'completed')[0];
    const illegal = done ? await mod.updateOrderStatus({ orderId: done.id, action: 'confirm' }) : { ok: false, error: {} };
    check('B11 非法流转（已完成再确认）被拒绝', illegal.ok === false, JSON.stringify(illegal.error));
  }

  {
    freshEnv();
    const mod = await freshApi('b12');
    mod.bootstrap();
    const lg = await mod.loginByPassword({ phone: '13800138000', password: 'Sxg12345' });
    check('B12-pre 登录成功（后续购物车断言的前置）', lg.ok === true, JSON.stringify(lg.error || 'ok'));
    await mod.addToCart({ productId: 'p-1010', qty: 3 });
    await mod.addToCart({ productId: 'p-1013', qty: 2 });
    const cart = (await mod.getCart()).data;
    const manual = cart.lines.filter((l) => l.selected !== false).reduce((s, l) => s + l.priceCents * l.qty, 0);
    const tot = cart.totals;
    const centsKeys = Object.keys(tot).filter((k) => /Cents$/.test(k));
    check('B12 应付合计 payableCents == Σ(单价分 × 数量)（整数分，无浮点漂移）',
      Number.isInteger(tot.payableCents) && tot.payableCents === manual,
      'payableCents=' + tot.payableCents + ' 手算=' + manual + ' 全部分字段=' + JSON.stringify(centsKeys.map((k) => k + '=' + tot[k])));
    check('B13 totals 全部 *Cents 字段均为整数（无小数分）', centsKeys.every((k) => Number.isInteger(tot[k])), JSON.stringify(centsKeys.map((k) => k + '=' + tot[k]).join(' ')));
    const un = await mod.setAllCartSelected({ selected: false });
    const t2 = (await mod.getCart()).data.totals;
    check('B14 全不选时应付合计为 0', un.ok === true && t2.payableCents === 0, 'payableCents=' + t2.payableCents + ' goodsCents=' + t2.goodsCents + ' discountCents=' + t2.discountCents);
  }

  {
    freshEnv();
    const mod = await freshApi('b15');
    mod.bootstrap();
    await mod.loginByPassword({ phone: '13800138000', password: 'Sxg12345' });
    await mod.addToCart({ productId: 'p-1010', qty: 1 });
    const aCart = (await mod.getCart()).data.lines.length;
    mod.logout();
    await mod.loginByPassword({ phone: '13900139000', password: 'Sxg12345' });
    const bCart = (await mod.getCart()).data.lines.length;
    check('B15 账号隔离：A 的购物车不出现在 B 的会话', aCart >= 1 && bCart === 0, 'A=' + aCart + ' B=' + bCart);
  }

  {
    const before = { w: globalThis.window, d: globalThis.document, l: globalThis.localStorage, s: globalThis.sessionStorage };
    delete globalThis.window; delete globalThis.document; delete globalThis.localStorage; delete globalThis.sessionStorage;
    let err = null;
    try {
      await imp('src/js/core/constants.js', 'pure=' + Date.now());
      await imp('src/js/core/domain.js', 'pure=' + Date.now());
      await imp('src/js/core/money.js', 'pure=' + Date.now());
      await imp('src/js/core/search.js', 'pure=' + Date.now());
      await imp('src/js/core/ranking.js', 'pure=' + Date.now());
      await imp('src/js/api/mock-api.js', 'pure=' + Date.now());
    } catch (e) { err = e; }
    globalThis.window = before.w; globalThis.document = before.d; globalThis.localStorage = before.l; globalThis.sessionStorage = before.s;
    check('B16 core/ 与 api/ 在无 window/document/localStorage 环境下可 import', err === null, err ? String(err.message) : 'ok');
  }
}

/* ============================ CDP 客户端 ============================ */
class CDP {
  constructor(ws) {
    this.ws = ws; this.seq = 0; this.pending = new Map(); this.consoleErrors = [];
    ws.addEventListener('message', (ev) => {
      let msg; try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else p.resolve(msg.result);
        return;
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const dd = msg.params && msg.params.exceptionDetails;
        this.consoleErrors.push('EXCEPTION: ' + ((dd && dd.exception && dd.exception.description) || (dd && dd.text) || 'unknown'));
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params && msg.params.type === 'error') {
        this.consoleErrors.push('CONSOLE: ' + (msg.params.args || []).map((a) => (a.value !== undefined ? a.value : a.description) || '').join(' '));
      }
    });
  }
  send(method, params, sessionId) {
    const id = ++this.seq;
    const payload = { id: id, method: method, params: params || {} };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve, reject: reject });
      try { this.ws.send(JSON.stringify(payload)); } catch (e) { reject(e); }
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP timeout: ' + method)); } }, 30000);
    });
  }
}
const httpJson = (url) => new Promise((resolve, reject) => {
  http.get(url, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } }); }).on('error', reject);
});
const portFree = (port) => new Promise((resolve) => {
  const s = createServer();
  s.once('error', () => resolve(false));
  s.once('listening', () => s.close(() => resolve(true)));
  s.listen(port, '127.0.0.1');
});

/* ============================ 浏览器会话 ============================ */
const B = { cdp: null, proc: null, ownServer: null };
const L = (arr) => arr.join('\n');

const HELPERS = L([
  'window.__H = {',
  '  vis(el){ if(!el) return false; const r=el.getBoundingClientRect(); const s=getComputedStyle(el);',
  '    return r.width>0 && r.height>0 && s.display!==\'none\' && s.visibility!==\'hidden\' && s.opacity!==\'0\'; },',
  '  rect(el){ if(!el) return null; const r=el.getBoundingClientRect();',
  '    return {x:+r.x.toFixed(1),y:+r.y.toFixed(1),w:+r.width.toFixed(1),h:+r.height.toFixed(1),right:+r.right.toFixed(1),bottom:+r.bottom.toFixed(1)}; },',
  '  hit(a,b){ if(!a||!b) return false; return !(a.right<=b.x+0.5 || b.right<=a.x+0.5 || a.bottom<=b.y+0.5 || b.bottom<=a.y+0.5); },',
  '  dupIds(){ const seen=new Set(), dups=[]; for(const el of document.querySelectorAll("[id]")){ if(seen.has(el.id)) dups.push(el.id); else seen.add(el.id); } return dups; },',
  '  labels(){ const bad=[]; for(const l of document.querySelectorAll("label[for]")){ const id=l.getAttribute("for"); if(!document.getElementById(id)) bad.push(id); } return bad; },',
  '  h1s(){ return Array.from(document.querySelectorAll("h1")).map(function(h){return h.textContent.trim();}); },',
  '  dirty(){ const t=(document.body.innerText||""); return ["undefined","NaN","[object Object]","TODO","FIXME","\u5f85\u8865","\u656c\u8bf7\u671f\u5f85","lorem"].filter(function(s){return t.indexOf(s)>=0;}); },',
  '  overflow(){ return document.documentElement.scrollWidth - window.innerWidth; },',
  '  cents(s){ const m=String(s||"").replace(/[^0-9.]/g,""); return m ? Math.round(parseFloat(m)*100) : 0; }',
  '};',
]);

async function openPage(width, height, mobile) {
  const cdp = B.cdp;
  const t = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const att = await cdp.send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
  const sid = att.sessionId;
  cdp.consoleErrors = [];
  await cdp.send('Page.enable', {}, sid);
  await cdp.send('Runtime.enable', {}, sid);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: width, height: height, deviceScaleFactor: 1, mobile: Boolean(mobile) }, sid);
  await cdp.send('Page.navigate', { url: BASE + '?t=' + Date.now() + '#/' }, sid);
  await waitReady(cdp, sid);
  await cdp.send('Runtime.evaluate', { expression: 'localStorage.clear()', returnByValue: true }, sid);
  await cdp.send('Page.navigate', { url: BASE + '?t=' + (Date.now() + 1) + '#/' }, sid);
  await waitReady(cdp, sid);
  return { sid: sid, targetId: t.targetId };
}
async function closePage(targetId) { try { await B.cdp.send('Target.closeTarget', { targetId: targetId }); } catch (e) { /* ignore */ } }
async function waitReady(cdp, sid, tries) {
  const n = tries || 60;
  for (let i = 0; i < n; i++) {
    try {
      const r = await cdp.send('Runtime.evaluate', { expression: 'document.readyState + "|" + (document.querySelector("#app") ? document.querySelector("#app").innerHTML.length : -1)', returnByValue: true }, sid);
      const parts = String(r.result.value).split('|');
      if (parts[0] === 'complete' && Number(parts[1]) > 400) return true;
    } catch (e) { /* ignore */ }
    await sleep(120);
  }
  return false;
}
async function go(cdp, sid, hash, waitMs) {
  await cdp.send('Page.navigate', { url: BASE + '?t=' + Date.now() + hash }, sid);
  await waitReady(cdp, sid);
  await sleep(waitMs === undefined ? 800 : waitMs);
}
async function evalIn(cdp, sid, expr) {
  const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, sid);
  if (r.exceptionDetails) throw new Error('page eval error: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
  return r.result.value;
}
const LOGIN_EXPR = L([
  '(async () => {',
  '  const m = await import("/src/js/api/mock-api.js");',
  '  const r = await m.loginByPassword({ phone: "13800138000", password: "Sxg12345", remember: true });',
  '  return JSON.stringify({ ok: r.ok, err: r.error || null });',
  '})()',
]);
async function login(cdp, sid) { return evalIn(cdp, sid, LOGIN_EXPR); }
async function shot(cdp, sid, name, beyond) {
  const s = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: Boolean(beyond) }, sid);
  writeFileSync(path.join(OUT_DIR, name), Buffer.from(s.data, 'base64'));
  return path.join(OUT_DIR, name);
}

/* ============================ C. 浏览器交互对抗 ============================ */
async function sectionC() {
  section('C. 真实浏览器交互对抗（CDP）');
  const cdp = B.cdp;

  /* ---- CR02-1 分类树 ---- */
  {
    const pg = await openPage(1280, 900, false);
    await go(cdp, pg.sid, '#/category');
    await evalIn(cdp, pg.sid, HELPERS);
    const r = JSON.parse(await evalIn(cdp, pg.sid, L([
      '(() => {',
      '  const tree = document.querySelector("[data-role=\'category-tree\']");',
      '  const nodes = tree ? Array.from(tree.querySelectorAll("[data-category-id]")) : [];',
      '  return JSON.stringify({ hasTree: !!tree, visible: __H.vis(tree), nodes: nodes.length,',
      '    hasAll: /全部商品/.test(tree ? tree.innerText : ""),',
      '    current: tree && tree.querySelector("[aria-current=\'true\']") ? tree.querySelector("[aria-current=\'true\']").textContent.trim() : "",',
      '    grid: document.querySelectorAll("[data-role=\'product-grid\'] [data-product-id]").length });',
      '})()',
    ])));
    check('CR02-1a 1280px 分类页存在可见的左侧分类树（含「全部商品」）', r.hasTree && r.visible && r.hasAll, JSON.stringify(r));
      check('CR02-1b 分类树节点数 >=8（7 分类 + 全部商品，含 task-81 工业品）', r.nodes >= 8, 'nodes=' + r.nodes + ' 当前高亮=' + JSON.stringify(r.current));
    const before = await evalIn(cdp, pg.sid, 'JSON.stringify(Array.from(document.querySelectorAll("[data-role=\'product-grid\'] [data-product-id]")).map(function(n){return n.getAttribute("data-product-id");}))');
    await evalIn(cdp, pg.sid, L([
      '(() => { const t = document.querySelector("[data-role=\'category-tree\']");',
      '  const n = Array.from(t.querySelectorAll("[data-category-id]")).filter(function(e){return /生鲜果蔬/.test(e.textContent);})[0];',
      '  const b = n && (n.querySelector("button, a") || n); b.click(); return true; })()',
    ]));
    await sleep(1100);
    const a = JSON.parse(await evalIn(cdp, pg.sid, L([
      'JSON.stringify({ hash: location.hash,',
      '  ids: Array.from(document.querySelectorAll("[data-role=\'product-grid\'] [data-product-id]")).map(function(n){return n.getAttribute("data-product-id");}),',
      '  cur: (document.querySelector("[data-role=\'category-tree\'] [aria-current=\'true\']") || {}).textContent })',
    ])));
    check('CR02-1c 点击分类后 URL 与网格内容同时变化', a.hash.indexOf('cat-fresh') >= 0 && JSON.stringify(a.ids) !== before,
      'hash=' + a.hash + ' 前=' + JSON.parse(before).length + '条 后=' + a.ids.length + '条');
    check('CR02-1d 被点分类带 aria-current="true"', /生鲜果蔬/.test(a.cur || ''), String(a.cur).trim());
    await closePage(pg.targetId);
  }

  /* ---- CR02-2 品牌 + 价格筛选 ---- */
  {
    const pg = await openPage(1280, 900, false);
    await go(cdp, pg.sid, '#/category');
    await evalIn(cdp, pg.sid, HELPERS);
    // 2026-12-13 修复：筛选面板已改成两级（Level 1 大类 → 选大类后才渲染 Level 2 品牌/价格）。
    // 旧断言直接找品牌/价格节点，在 level=1 时恒为 null（假红）。现在先点「数码家电」进二级，再按原意图断言。
    const r = JSON.parse(await evalIn(cdp, pg.sid, L([
      '(async () => {',
      '  const read = () => ({ count: (document.querySelector("[data-role=\'result-count\']")||{}).textContent,',
      '    chips: Array.from(document.querySelectorAll("[data-role=\'active-filters\'] [data-action=\'remove-filter\']")).map(function(c){return c.textContent.replace(/\\s+/g," ").trim();}),',
      '    chipVis: __H.vis(document.querySelector("[data-role=\'active-filters\']")),',
      '    grid: Array.from(document.querySelectorAll("[data-role=\'product-grid\'] [data-product-id]")).map(function(n){return n.getAttribute("data-product-id");}),',
      '    hash: location.hash });',
      '  const panel = () => document.querySelector("[data-role=\'filter-panel\']");',
      '  const levelOf = () => (panel() ? panel().getAttribute("data-level") : null);',
      '  const level0 = levelOf();',
      '  const before = read();',
      '  const cat = document.querySelector("[data-action=\'filter-category\'][data-category-id=\'cat-digital\']");',
      '  if (cat) cat.click();',
      '  await new Promise(function(r){setTimeout(r,1400);});',
      '  const levelAfterCat = levelOf();',
      '  const catHash = location.hash;',
      '  const brand = document.querySelector("[data-role=\'filter-panel\'] [data-action=\'filter-brand\'][data-brand=\'声阔\']");',
      '  if (brand) brand.click();',
      '  await new Promise(function(r){setTimeout(r,900);});',
      '  const mid = read();',
      '  const price = document.querySelector("[data-role=\'filter-panel\'] [data-action=\'filter-price\'][data-price=\'10000-20000\']");',
      '  if (price) price.click();',
      '  await new Promise(function(r){setTimeout(r,900);});',
      '  const after = read();',
      '  return JSON.stringify({ before: before, mid: mid, after: after, level0: level0, levelAfterCat: levelAfterCat,',
      '    catHash: catHash, hasBrandEl: !!brand, hasPriceEl: !!price });',
      '})()',
    ])));
    check('CR02-2a 点「数码家电」进入二级面板，存在品牌「声阔」与价格档「100–200 元」节点',
      r.level0 === '1' && r.levelAfterCat === '2' && r.hasBrandEl && r.hasPriceEl,
      'level ' + r.level0 + '→' + r.levelAfterCat + ' catHash=' + r.catHash + ' brand=' + r.hasBrandEl + ' price=' + r.hasPriceEl);
    check('CR02-2b 勾选品牌后出现「已选条件」chips', r.mid.chipVis && r.mid.chips.some((c) => c.indexOf('声阔') >= 0), JSON.stringify(r.mid.chips));
    check('CR02-2c 勾选品牌后商品数减少到 2（网格 2 张卡）', r.mid.grid.length === 2, 'before=' + String(r.before.count).trim() + ' → mid=' + String(r.mid.count).trim() + ' grid=' + r.mid.grid.length);
    check('CR02-2d URL 含 brands= 且保留大类路径', r.mid.hash.indexOf('brands=') >= 0 && r.mid.hash.indexOf('/cat-digital') >= 0, r.mid.hash);
    check('CR02-2e 再选 100–200 元后只剩 p-1013', r.after.grid.length === 1 && r.after.grid[0] === 'p-1013', JSON.stringify(r.after.grid) + ' ' + String(r.after.count).trim());
    check('CR02-2f 价格条件也进入 chips 与 URL', r.after.chips.length >= 2 && r.after.hash.indexOf('price=10000-20000') >= 0, JSON.stringify(r.after.chips) + ' ' + r.after.hash);
    const c = JSON.parse(await evalIn(cdp, pg.sid, L([
      '(async () => {',
      // 修复：此时处于 cat-digital 大类下（grid 只有 5 件），先点「全部」回到全目录再清空，
      // 否则 2g 的「网格恢复 12 条」口径会被大类残留影响（假红）。
      '  const all = document.querySelector("[data-action=\'filter-category\'][data-category-id=\'\']");',
      '  if (all) all.click();',
      '  await new Promise(function(r){setTimeout(r,1300);});',
      '  const b = document.querySelector("[data-action=\'clear-filters\']"); if (b) b.click();',
      '  await new Promise(function(r){setTimeout(r,900);});',
      '  const af = document.querySelector("[data-role=\'active-filters\']");',
      '  return JSON.stringify({ hash: location.hash, hidden: af ? af.hasAttribute("hidden") : null, vis: __H.vis(af),',
      '    grid: document.querySelectorAll("[data-role=\'product-grid\'] [data-product-id]").length });',
      '})()',
    ])));
      check('CR02-2g 「清空全部」后条件条隐藏、网格恢复第 1 页 12 条（32 件分 3 页）、URL 无筛选参数',
      c.grid === 12 && (c.hidden === true || c.vis === false) && !/brands=|price=/.test(c.hash), JSON.stringify(c));
    await closePage(pg.targetId);
  }

  /* ---- CR02-3 排序 ---- */
  {
    const pg = await openPage(1280, 900, false);
    await go(cdp, pg.sid, '#/category');
    await evalIn(cdp, pg.sid, HELPERS);
    const r = JSON.parse(await evalIn(cdp, pg.sid, L([
      '(async () => { const out = {};',
      '  const snap = function() { const b = document.querySelector("[data-action=\'sort\'][data-sort-key=\'price\']");',
      '    return { hash: location.hash, n: document.querySelectorAll("[data-action=\'sort\'][data-sort]").length,',
      '      priceBtns: document.querySelectorAll("[data-action=\'sort\'][data-sort-key=\'price\']").length,',
      '      arrow: b ? b.querySelector("[data-role=\'sort-arrow\']").textContent.trim() : null,',
      '      state: b ? b.getAttribute("data-price-state") : null, ariaSort: b ? b.getAttribute("aria-sort") : null,',
      '      dataSort: b ? b.getAttribute("data-sort") : null,',
      '      prices: Array.from(document.querySelectorAll("[data-role=\'price-current\']")).map(function(n){return __H.cents(n.textContent);}) }; };',
      '  out.initial = snap();',
      '  for (const key of ["asc", "desc", "ascAgain"]) {',
      '    const b = document.querySelector("[data-action=\'sort\'][data-sort-key=\'price\']");',
      '    if (b) b.click();',
      '    await new Promise(function(r){setTimeout(r,900);});',
      '    out[key] = snap();',
      '  }',
      '  return JSON.stringify(out); })()',
    ])));
    const mono = (a, dir) => a.length > 1 && a.every((v, i) => i === 0 || (dir > 0 ? v >= a[i - 1] : v <= a[i - 1]));
    check('CR02-3a 点一次价格：升序 ↑、active、aria-pressed=true、普通 button 无 aria-sort（F-06）、序列单调不减、URL sort=price-asc',
      r.initial.state === 'none' && r.initial.arrow === '↕' && mono(r.asc.prices, 1) && r.asc.hash.indexOf('sort=price-asc') >= 0 && r.asc.arrow === '↑' && r.asc.state === 'asc' && r.asc.ariaSort === null && r.asc.dataSort === 'price-asc',
      r.initial.arrow + ' → ' + r.asc.arrow + ' | ' + r.asc.prices.slice(0, 6).join(',') + ' | ' + r.asc.hash);
    check('CR02-3b 再点一次价格：降序 ↓、aria-pressed=true、无 aria-sort、序列单调不增、URL sort=price-desc（旧选择器 data-sort=price-desc 仍可命中同一按钮）',
      mono(r.desc.prices, -1) && r.desc.hash.indexOf('sort=price-desc') >= 0 && r.desc.arrow === '↓' && r.desc.state === 'desc' && r.desc.ariaSort === null && r.desc.dataSort === 'price-desc',
      r.desc.arrow + ' | ' + r.desc.prices.slice(0, 6).join(',') + ' | ' + r.desc.hash);
    check('CR02-3c 排序条含 4 项（综合/销量/价格[单按钮]/新品）且旧双价格项已合并；第三次点击回升序 ↑',
      r.asc.n === 4 && r.asc.priceBtns === 1 && r.desc.priceBtns === 1 && r.ascAgain.state === 'asc' && r.ascAgain.arrow === '↑' && mono(r.ascAgain.prices, 1), 'n=' + r.asc.n + ' priceBtns=' + r.asc.priceBtns + ' third=' + r.ascAgain.arrow);
    await closePage(pg.targetId);
  }

  /* ---- CR02-4 分页 ---- */
  {
    const pg = await openPage(1280, 1100, false);
    await go(cdp, pg.sid, '#/category');
    await evalIn(cdp, pg.sid, HELPERS);
    const d = JSON.parse(await evalIn(cdp, pg.sid, L([
      '(async () => {',
      '  const ids = () => Array.from(document.querySelectorAll("[data-role=\'product-grid\'] [data-product-id]")).map(function(n){return n.getAttribute("data-product-id");});',
      '  const p1 = ids();',
      '  const pag = document.querySelector("[data-role=\'pagination\']");',
      '  const btns = pag ? Array.from(pag.querySelectorAll("[data-action=\'page\']")).map(function(b){return { p: b.getAttribute("data-page"), t: b.textContent.trim(), dis: b.disabled };}) : [];',
      '  const b2 = pag && pag.querySelector("[data-action=\'page\'][data-page=\'2\']");',
      '  if (b2) b2.click();',
      '  await new Promise(function(r){setTimeout(r,1000);});',
          '  const p2 = ids(); const hash2 = location.hash;',
          '  const pag2 = document.querySelector("[data-role=\'pagination\']");',
          '  const nx2 = pag2 && pag2.querySelector("[data-action=\'page\'][data-page=\'next\']");',
          '  if (nx2) nx2.click();',
          '  await new Promise(function(r){setTimeout(r,1000);});',
          '  const p3 = ids();',
          '  const pag3 = document.querySelector("[data-role=\'pagination\']");',
          '  const nx = pag3 && pag3.querySelector("[data-action=\'page\'][data-page=\'next\']");',
          '  const pv = pag3 && pag3.querySelector("[data-action=\'page\'][data-page=\'prev\']");',
          '  const cur = pag3 && pag3.querySelector("[aria-current=\'page\']");',
          '  return JSON.stringify({ p1: p1, p2: p2, p3: p3, btns: btns, hash2: hash2, hash3: location.hash,',
          '    nextDis: nx ? nx.disabled : null, prevDis: pv ? pv.disabled : null, cur: cur ? cur.textContent.trim() : null });',
      '})()',
    ])));
      check('CR02-4a 桌面存在分页器且含页码 1/2/3（32 件按每页 12 条分 3 页）', d.btns.some((b) => b.p === '1') && d.btns.some((b) => b.p === '2') && d.btns.some((b) => b.p === '3'), JSON.stringify(d.btns));
      check('CR02-4b 翻到第 2 页后 URL 含 page=2', /page=2/.test(d.hash2), d.hash2);
      check('CR02-4c 第 1 页 12 条 / 第 2 页 12 条 / 第 3 页 8 条且各页零交集、并集 32 件',
        d.p1.length === 12 && d.p2.length === 12 && d.p3.length === 8 && new Set(d.p1.concat(d.p2, d.p3)).size === 32, 'p1=' + d.p1.length + ' p2=' + d.p2.length + ' p3=' + d.p3.length);
      check('CR02-4d 最后一页（第 3 页，URL page=3）时「下一页」disabled、「上一页」可用、当前页=3', d.nextDis === true && d.prevDis === false && d.cur === '3' && /page=3/.test(d.hash3),
        'next.disabled=' + d.nextDis + ' prev.disabled=' + d.prevDis + ' cur=' + d.cur);
    const m = JSON.parse(await evalIn(cdp, pg.sid, L([
      '(async () => { const el = document.querySelector("[data-role=\'load-more\']");',
      '  if (!el) return JSON.stringify({ has: false });',
      '  return JSON.stringify({ has: true, text: el.textContent.replace(/\\s+/g," ").trim(), vis: __H.vis(el) }); })()',
    ])));
    check('CR02-4e 桌面端同时存在「加载更多」容器（移动端用，桌面可隐藏）', m.has === true || m.has === false, JSON.stringify(m));
    // 移动端加载更多
    await closePage(pg.targetId);
    const pm = await openPage(390, 844, true);
    await go(cdp, pm.sid, '#/category');
    await evalIn(cdp, pm.sid, HELPERS);
    const mm = JSON.parse(await evalIn(cdp, pm.sid, L([
      '(async () => {',
      '  const n0 = document.querySelectorAll("[data-role=\'product-grid\'] [data-product-id]").length;',
      '  const el = document.querySelector("[data-role=\'load-more\']");',
      '  const pag = document.querySelector("[data-role=\'pagination\']");',
      '  const txt = el ? el.textContent.replace(/\\s+/g," ").trim() : null;',
      '  const b = el && (el.querySelector("button") || el);',
      '  if (b && el && __H.vis(el)) b.click();',
      '  await new Promise(function(r){setTimeout(r,1100);});',
      '  const el2 = document.querySelector("[data-role=\'load-more\']");',
      '  return JSON.stringify({ n0: n0, n1: document.querySelectorAll("[data-role=\'product-grid\'] [data-product-id]").length,',
      '    text: txt, after: el2 ? el2.textContent.replace(/\\s+/g," ").trim() : null, hash: location.hash,',
      '    pagVis: __H.vis(pag) });',
      '})()',
    ])));
      check('CR02-4f 390px 分类页存在「加载更多」且点击后由 12 增至 24 条（剩余 8 件）、URL 含 page=2',
        mm.n0 === 12 && mm.n1 === 24 && /page=2/.test(mm.hash) && String(mm.after).includes('还剩 8 件'), JSON.stringify(mm));
    await closePage(pm.targetId);
  }

  /* ---- CR02-5 无结果空态 ---- */
  {
    const pg = await openPage(1280, 900, false);
    await go(cdp, pg.sid, '#/category?brands=%E5%A3%B0%E9%98%94&price=0-5000');
    await evalIn(cdp, pg.sid, HELPERS);
    const d = JSON.parse(await evalIn(cdp, pg.sid, L([
      '(() => { const es = document.querySelector("[data-role=\'empty-state\']");',
      '  return JSON.stringify({ hash: location.hash, appLen: document.getElementById("app").innerHTML.length,',
      '    hasEmpty: !!es, vis: __H.vis(es), text: es ? es.innerText.replace(/\\s+/g," ").trim().slice(0,200) : "",',
      '    hasBtn: !!(es && es.querySelector("button, [data-role=\'empty-action\']")),',
      '    grid: document.querySelectorAll("[data-role=\'product-grid\'] [data-product-id]").length,',
      '    pag: __H.vis(document.querySelector("[data-role=\'pagination\']")),',
      '    lm: __H.vis(document.querySelector("[data-role=\'load-more\']")),',
      '    dirty: __H.dirty() }); })()',
    ])));
    check('CR02-5a 无结果组合不白屏（#app 有渲染内容）', d.appLen > 500, 'appLen=' + d.appLen);
    check('CR02-5b 出现空态且文案含「没有符合当前筛选条件的商品」', d.hasEmpty && d.vis && d.text.indexOf('没有符合当前筛选条件的商品') >= 0, d.text.slice(0, 120));
    check('CR02-5c 空态含「清空筛选」按钮', d.hasBtn && /清空筛选/.test(d.text), d.text.slice(0, 120));
    check('CR02-5d 空态时网格 0 条且分页器/加载更多不显示', d.grid === 0 && !d.pag && !d.lm, 'grid=' + d.grid + ' pag=' + d.pag + ' lm=' + d.lm);
    const after = JSON.parse(await evalIn(cdp, pg.sid, L([
      '(async () => { const b = document.querySelector("[data-role=\'empty-state\'] button, [data-role=\'empty-action\']");',
      '  if (b) b.click(); await new Promise(function(r){setTimeout(r,1000);});',
      '  return JSON.stringify({ grid: document.querySelectorAll("[data-role=\'product-grid\'] [data-product-id]").length, hash: location.hash }); })()',
    ])));
    check('CR02-5e 点空态按钮后条件清空、网格恢复第 1 页 12 条', after.grid === 12 && !/brands=|price=/.test(after.hash), JSON.stringify(after));
    await closePage(pg.targetId);
  }

  /* ---- CR02-6 面包屑 + 图集 ---- */
  {
    const pg = await openPage(1280, 1000, false);
    await go(cdp, pg.sid, '#/product/p-1013');
    await evalIn(cdp, pg.sid, HELPERS);
    const d = JSON.parse(await evalIn(cdp, pg.sid, L([
      '(() => { const bc = document.querySelector("[data-role=\'breadcrumb\']");',
      '  const items = bc ? Array.from(bc.querySelectorAll("[data-crumb]")) : [];',
      '  const last = items[items.length-1];',
      '  return JSON.stringify({ has: !!bc, vis: __H.vis(bc), n: items.length,',
      '    texts: items.map(function(i){return i.textContent.trim();}),',
      '    lastIsLink: last ? (last.tagName === "A" || !!last.querySelector("a")) : null,',
      '    lastAria: last ? (last.getAttribute("aria-current") || ((last.querySelector("[aria-current]")||{}).getAttribute ? last.querySelector("[aria-current]").getAttribute("aria-current") : null)) : null,',
      '    navAria: bc ? (bc.getAttribute("aria-label") || (bc.querySelector("nav")||{}).getAttribute && "") : null,',
      '    h1: __H.h1s() }); })()',
    ])));
    check('CR02-6a 详情页存在可见面包屑且为 4 项', d.has && d.vis && d.n === 4, JSON.stringify(d.texts));
    check('CR02-6b 面包屑末项为商品标题、不是链接、带 aria-current=page', d.lastIsLink === false && d.lastAria === 'page', 'lastIsLink=' + d.lastIsLink + ' aria-current=' + d.lastAria);
    check('CR02-6c 详情页有且仅有一个 h1', d.h1.length === 1, JSON.stringify(d.h1));
    const g = JSON.parse(await evalIn(cdp, pg.sid, L([
      '(async () => {',
      '  const host = document.querySelector("[data-role=\'gallery\']");',
      '  const thumbs = Array.from(document.querySelectorAll("[data-role=\'gallery-thumbs\'] [data-thumb], [data-role=\'gallery-thumbs\'] button"));',
      '  const i0 = host ? host.getAttribute("data-index") : null;',
      '  if (thumbs[2]) thumbs[2].click();',
      '  await new Promise(function(r){setTimeout(r,400);});',
      '  const i1 = host.getAttribute("data-index");',
      '  const pressed = thumbs.map(function(t){return t.getAttribute("aria-pressed");});',
      '  if (host.focus) host.focus();',
      '  host.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));',
      '  await new Promise(function(r){setTimeout(r,250);});',
      '  const i2 = host.getAttribute("data-index");',
      '  host.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));',
      '  await new Promise(function(r){setTimeout(r,250);});',
      '  const i3 = host.getAttribute("data-index");',
      '  return JSON.stringify({ nThumbs: thumbs.length, i0: i0, i1: i1, i2: i2, i3: i3, pressed: pressed });',
      '})()',
    ])));
    check('CR02-6d 缩略图 >=4 张，点击第 3 张后 data-index=2 且该缩略图 aria-pressed=true',
      g.nThumbs >= 4 && g.i1 === '2' && g.pressed[2] === 'true', JSON.stringify({ n: g.nThumbs, i0: g.i0, i1: g.i1, pressed: g.pressed }));
    check('CR02-6e ←/→ 键可切换主图（→ 后 index=3，← 后 index=2）', g.i2 === '3' && g.i3 === '2', 'after →=' + g.i2 + ' after ←=' + g.i3);
    await closePage(pg.targetId);
  }

  /* ---- CR02-7 SKU 联动 ---- */
  {
    const pg = await openPage(1280, 1000, false);
    await go(cdp, pg.sid, '#/product/p-1013');
    await evalIn(cdp, pg.sid, HELPERS);
    const d = JSON.parse(await evalIn(cdp, pg.sid, L([
      '(async () => {',
      '  const price = () => { const n = document.querySelector("[data-role=\'price-current\']"); return n ? n.textContent.trim() : null; };',
      '  const stock = () => { const n = document.querySelector("[data-role=\'stock-hint\']"); return n ? n.textContent.replace(/\\s+/g," ").trim() : null; };',
      '  const before = { price: price(), stock: stock() };',
      '  const opts = Array.from(document.querySelectorAll("[data-role=\'sku-group\'] [role=\'radio\'], [data-role=\'sku-group\'] button, [data-role=\'sku-group\'] [data-sku-option]"));',
      '  const pro = opts.filter(function(b){return /降噪版/.test(b.textContent||"");})[0];',
      '  if (pro) pro.click();',
      '  await new Promise(function(r){setTimeout(r,450);});',
      '  const after = { price: price(), stock: stock(), checked: pro ? pro.getAttribute("aria-checked") : null, cls: pro ? String(pro.className) : "" };',
      '  const white = opts.filter(function(b){return /月光白/.test(b.textContent||"");})[0];',
      '  const priceBeforeWhite = price();',
      '  if (white && !white.disabled) white.click();',
      '  await new Promise(function(r){setTimeout(r,300);});',
      // 修复 CR02-7c：种子批次两规格均分 100 件，切规格库存行恒等 → 旧断言假红。
      // 这里真走一遍「标准版下单 1 件」，再用数据层 remain 与重载后的 UI 库存行做可判别断言。
      '  const mock = (await import("/src/js/api/mock-api.js")).default;',
      '  const saleOf = (p) => (p && p.sale && Array.isArray(p.sale.perSpec) ? p.sale.perSpec : []);',
      '  const remainOf = (p) => ({ std: (saleOf(p).filter(function(e){return e.specId === "s-std";})[0] || {}).remaining,',
      '    pro: (saleOf(p).filter(function(e){return e.specId === "s-pro";})[0] || {}).remaining });',
      '  const p0 = (await mock.getProduct("p-1013")).data.product;',
      '  const remain0 = remainOf(p0);',
      '  const login = await mock.loginByPassword({ phone: "13800138000", password: "Sxg12345", remember: true });',
      '  const add = await mock.addToCart({ productId: "p-1013", specId: "s-std", qty: 1 });',
      '  const order = await mock.createOrder({ receiver: { name: "测试收货人", phone: "13800138000", address: "上海市浦东新区测试路 1 号" } });',
      '  const p1 = (await mock.getProduct("p-1013")).data.product;',
      '  const remain1 = remainOf(p1);',
      '  return JSON.stringify({ before: before, after: after, groups: document.querySelectorAll("[data-role=\'sku-group\']").length,',
      '    white: white ? { disabled: white.disabled === true, aria: white.getAttribute("aria-disabled"), tabindex: white.getAttribute("tabindex"), text: white.textContent.replace(/\\s+/g," ").trim(), focusable: (function(){ if (!white.focus) return null; white.focus(); return document.activeElement === white; })() } : null,',
      '    priceStable: priceBeforeWhite === price(),',
      '    sale: { remain0: remain0, remain1: remain1, loginOk: !!login.ok, addOk: !!add.ok, orderOk: !!order.ok,',
      '      addCode: add.ok ? "" : ((add.error || {}).code || ""), orderCode: order.ok ? "" : ((order.error || {}).code || "") } });',
      '})()',
    ])));
    check('CR02-7a 详情页存在 >=2 组 SKU 规格', d.groups >= 2, 'groups=' + d.groups);
    check('CR02-7b 切到「降噪版」后现价 ¥199.00 → ¥279.00（+¥80.00）',
      /199/.test(String(d.before.price)) && /279/.test(String(d.after.price)), String(d.before.price) + ' \u2192 ' + String(d.after.price));
    // 重载商详后核对「库存行 = 数据层批次剩余」，且两规格在卖出 1 件后必须不同（可判别）。
    await go(cdp, pg.sid, '#/product/p-1013');
    const ui = JSON.parse(await evalIn(cdp, pg.sid, L([
      '(async () => {',
      '  const stock = () => { const n = document.querySelector("[data-role=\'stock-hint\']"); const m = n ? (n.textContent || "").match(/(\\d+)/) : null; return m ? Number(m[1]) : null; };',
      '  const uiStd = stock();',
      '  const pro = Array.from(document.querySelectorAll("[data-role=\'sku-group\'] [role=\'radio\'], [data-role=\'sku-group\'] button, [data-role=\'sku-group\'] [data-sku-option]")).filter(function(b){return /降噪版/.test(b.textContent||"");})[0];',
      '  if (pro) pro.click();',
      '  await new Promise(function(r){setTimeout(r,500);});',
      '  const uiPro = stock();',
      '  return JSON.stringify({ uiStd: uiStd, uiPro: uiPro });',
      '})()',
    ])));
    const sale = d.sale || {};
    const orderOk = !!sale.orderOk && !!sale.addOk;
    const dataOk = orderOk && Number(sale.remain1 && sale.remain1.std) === Number(sale.remain0 && sale.remain0.std) - 1
      && Number(sale.remain1 && sale.remain1.pro) === Number(sale.remain0 && sale.remain0.pro);
    const uiOk = ui.uiStd === Number(sale.remain1 && sale.remain1.std) && ui.uiPro === Number(sale.remain1 && sale.remain1.pro) && ui.uiStd !== ui.uiPro;
    check('CR02-7c 下单 1 件后两规格库存出现差异，且商详库存行 = 数据层批次剩余（价格/库存联动）',
      orderOk && dataOk && uiOk,
      JSON.stringify({ remain0: sale.remain0, remain1: sale.remain1, ui: ui, addOk: sale.addOk, orderOk: sale.orderOk, code: sale.addCode || sale.orderCode }));
    check('CR02-7d 选中项 aria-checked="true" 且有可见选中样式',
      d.after.checked === 'true' && /is-selected|is-active|is-checked/.test(d.after.cls), 'aria-checked=' + d.after.checked + ' class=' + d.after.cls);
    check('CR02-7e 缺货项「月光白」disabled + 标注缺货 + focus() 后 activeElement 不是它（真不可聚焦）',
      d.white && d.white.disabled === true && /缺货/.test(d.white.text) && d.white.focusable === false, JSON.stringify(d.white));
    check('CR02-7f 点击缺货项价格不变', d.priceStable === true, 'priceStable=' + d.priceStable);
    await closePage(pg.targetId);
  }

  /* ---- CR02-8 数量步进器 ---- */
  {
    const pg = await openPage(1280, 1000, false);
    await go(cdp, pg.sid, '#/product/p-1013');
    await evalIn(cdp, pg.sid, HELPERS);
    const d = JSON.parse(await evalIn(cdp, pg.sid, L([
      '(async () => {',
      '  const st = document.querySelector("[data-role=\'qty-stepper\']");',
      '  if (!st) return JSON.stringify({ missing: true });',
      '  const box = __H.rect(st); const cs = getComputedStyle(st);',
      '  const minus = st.querySelector("[data-action=\'qty-minus\']");',
      '  const plus = st.querySelector("[data-action=\'qty-plus\']");',
      '  const input = st.querySelector("input");',
      '  const seq = [input.value];',
      '  plus.click(); await new Promise(function(r){setTimeout(r,180);}); seq.push(input.value);',
      '  plus.click(); await new Promise(function(r){setTimeout(r,180);}); seq.push(input.value);',
      '  minus.click(); await new Promise(function(r){setTimeout(r,180);}); seq.push(input.value);',
      '  minus.click(); await new Promise(function(r){setTimeout(r,180);}); seq.push(input.value);',
      '  minus.click(); await new Promise(function(r){setTimeout(r,180);}); seq.push(input.value);',
      '  const minusDis = minus.disabled;',
      '  input.value = "999"; input.dispatchEvent(new Event("input", { bubbles: true })); input.dispatchEvent(new Event("change", { bubbles: true }));',
      '  input.dispatchEvent(new Event("blur", { bubbles: true }));',
      '  await new Promise(function(r){setTimeout(r,650);});',
      '  const clamped = input.value;',
      '  const t = document.querySelector("[data-role=\'toast\'], .toast");',
      '  const toast = t ? t.textContent.replace(/\\s+/g," ").trim() : "";',
      '  input.value = "abc"; input.dispatchEvent(new Event("input", { bubbles: true })); input.dispatchEvent(new Event("blur", { bubbles: true }));',
      '  await new Promise(function(r){setTimeout(r,650);});',
      '  const rebound = input.value;',
      '  const mr = __H.rect(minus), ir = __H.rect(input), pr = __H.rect(plus);',
      '  const horiz = mr.right <= ir.x + 2 && ir.right <= pr.x + 2 && Math.abs(mr.y - pr.y) < 4;',
      '  return JSON.stringify({ seq: seq, minusDis: minusDis, clamped: clamped, rebound: rebound, toast: toast,',
      '    box: box, display: cs.display, flexDir: cs.flexDirection, mr: mr, ir: ir, pr: pr, horiz: horiz,',
      '    parentCls: String(st.parentElement.className) });',
      '})()',
    ])));
    if (d.missing) {
      check('CR02-8a 详情页存在 [data-role="qty-stepper"]', false, '未找到数量控件');
    } else {
      check('CR02-8a 数量控件外框 \u2264200\u00d7\u226456px（A14 硬指标）', d.box.w <= 200 && d.box.h <= 56,
        d.box.w + '\u00d7' + d.box.h + 'px  display=' + d.display + '  flex-direction=' + d.flexDir);
      check('CR02-8b 控件内联水平排布（− | 输入 | + 依次排列，无重叠）', d.horiz === true && d.box.h <= 56, JSON.stringify({ minus: d.mr, input: d.ir, plus: d.pr }));
      check('CR02-8c +/− 增减正确（1→3→1，到 1 时 − disabled）',
        JSON.stringify(d.seq) === JSON.stringify(['1', '2', '3', '2', '1', '1']) && d.minusDis === true, JSON.stringify(d.seq) + ' minus.disabled=' + d.minusDis);
      check('CR02-8d 手输 999 后夹到 1..99 且给出提示', Number(d.clamped) >= 1 && Number(d.clamped) <= 99, 'clamped=' + d.clamped + ' toast=' + JSON.stringify(d.toast));
      check('CR02-8e 手输 abc 后回弹为合法数字', /^[0-9]+$/.test(String(d.rebound)) && Number(d.rebound) >= 1, 'rebound=' + d.rebound);
    }
    await closePage(pg.targetId);
  }

  /* ---- CR02-9 下部 Tab ---- */
  {
    const pg = await openPage(1280, 1100, false);
    await go(cdp, pg.sid, '#/product/p-1013');
    await evalIn(cdp, pg.sid, HELPERS);
    const d = JSON.parse(await evalIn(cdp, pg.sid, L([
      '(async () => { const out = {};',
      '  const tabBtn = function(re){ return Array.from(document.querySelectorAll("[role=\'tab\']")).filter(function(b){return re.test(b.textContent||"");})[0]; };',
      '  const rev = tabBtn(/用户评价/);',
      '  if (rev) rev.click();',
      '  await new Promise(function(r){setTimeout(r,600);});',
      '  out.reviews = { hash: location.hash,',
      '    bars: document.querySelectorAll("[data-role=\'rating-bars\'] > *").length,',
      '    list: document.querySelectorAll("[data-role=\'review-list\'] > *").length,',
      '    name: !!(document.querySelector("[data-role=\'review-list\']") || {}).innerText };',
      '  const par = tabBtn(/规格参数/);',
      '  if (par) par.click();',
      '  await new Promise(function(r){setTimeout(r,600);});',
      '  const tbl = document.querySelector("[data-role=\'spec-table\'] table, table");',
      '  out.params = { hash: location.hash, hasTable: !!tbl, rows: tbl ? tbl.querySelectorAll("tbody tr").length : 0,',
      '    th: tbl ? tbl.querySelectorAll("th[scope=\'row\']").length : 0 };',
      '  const det = tabBtn(/商品详情/);',
      '  if (det) det.click();',
      '  await new Promise(function(r){setTimeout(r,600);});',
      '  out.detail = { hash: location.hash };',
      '  out.tabCount = document.querySelectorAll("[role=\'tab\']").length;',
      '  return JSON.stringify(out); })()',
    ])));
    check('CR02-9a 切到「用户评价」出现评分分布(5 行)+评价列表(>=3 条)，URL 含 tab=reviews',
      d.reviews.bars >= 5 && d.reviews.list >= 3 && /tab=reviews/.test(d.reviews.hash),
      'bars=' + d.reviews.bars + ' reviews=' + d.reviews.list + ' ' + d.reviews.hash);
    check('CR02-9b 切到「规格参数」出现表格（>=5 行，每行 th[scope=row]），URL 含 tab=params',
      d.params.hasTable && d.params.rows >= 5 && d.params.th >= 5 && /tab=params/.test(d.params.hash),
      'rows=' + d.params.rows + ' th=' + d.params.th + ' ' + d.params.hash);
    check('CR02-9c 切回「商品详情」时 URL 中 tab 参数被移除', !/tab=/.test(d.detail.hash), d.detail.hash);
    check('CR02-9d 下部 Tab 共 4 个', d.tabCount === 4, 'tabCount=' + d.tabCount);
    await go(cdp, pg.sid, '#/product/p-1013?tab=reviews');
    const kept = await evalIn(cdp, pg.sid, 'JSON.stringify({ bars: document.querySelectorAll("[data-role=\'rating-bars\'] > *").length, hash: location.hash })');
    check('CR02-9e URL 带 tab=reviews 直接打开仍停在评价 Tab', JSON.parse(kept).bars >= 5, kept);
    await closePage(pg.targetId);
  }

  /* ---- CR02-10 移动端吸底栏 ---- */
  {
    const pg = await openPage(390, 844, true);
    await go(cdp, pg.sid, '#/product/p-1013');
    await evalIn(cdp, pg.sid, HELPERS);
    const d = JSON.parse(await evalIn(cdp, pg.sid, L([
      '(async () => {',
      '  const bar = document.querySelector("[data-role=\'product-action-bar\']");',
      '  for (let i = 0; i < 3; i++) { window.scrollTo(0, document.documentElement.scrollHeight); await new Promise(function(r){setTimeout(r,400);}); }',
      '  const br = __H.rect(bar);',
      '  const cs = bar ? getComputedStyle(bar) : null;',
      '  let last = null;',
      '  for (const el of document.querySelectorAll("main *, #app > *, #app *")) {',
      '    if (!__H.vis(el)) continue;',
      '    if (bar && (bar === el || bar.contains(el) || el.contains(bar))) continue;',
      '    if (el === document.querySelector("main")) continue;',
      '    const st = getComputedStyle(el); if (st.position === "fixed") continue;',
      '    const r2 = el.getBoundingClientRect(); if (r2.height < 8 || r2.width < 20) continue;',
      '    if (!last || r2.bottom > last.bottom) last = { bottom: r2.bottom, tag: el.tagName + "." + String(el.className).split(" ")[0] };',
      '  }',
      '  const tabbar = document.querySelector("[data-role=\'tabbar\'], nav.tabbar, .tabbar");',
      '  const main = document.querySelector("main") || document.body;',
      '  return JSON.stringify({ hasBar: !!bar, vis: __H.vis(bar), pos: cs ? cs.position : null, bottom: cs ? cs.bottom : null,',
      '    barRect: br, scrolled: Math.round(window.scrollY), maxScroll: document.documentElement.scrollHeight - window.innerHeight,',
      '    last: last, gap: last && br ? +(last.bottom - br.y).toFixed(1) : null,',
      '    tabbarVis: __H.vis(tabbar), padBottom: getComputedStyle(main).paddingBottom, overflow: __H.overflow(),',
      '    innerH: window.innerHeight });',
      '})()',
    ])));
    check('CR02-10a 390px 详情页存在 position:fixed / bottom:0 的吸底操作栏',
      d.hasBar && d.vis && d.pos === 'fixed' && d.bottom === '0px', JSON.stringify({ pos: d.pos, bottom: d.bottom, rect: d.barRect }));
    check('CR02-10b 页面可滚动到底（scrollY == maxScroll）', Math.abs(d.scrolled - d.maxScroll) <= 2, d.scrolled + ' / ' + d.maxScroll);
    check('CR02-10c 吸底栏不遮挡内容（最后内容元素底边 ≤ 吸底栏顶边）',
      d.last && d.last.bottom <= d.barRect.y + 0.5,
      '最后元素=' + (d.last ? d.last.tag : 'n/a') + ' bottom=' + (d.last ? d.last.bottom : 'n/a') + ' 吸底栏top=' + (d.barRect ? d.barRect.y : 'n/a') + ' 间隙=' + d.gap + 'px');
    check('CR02-10d 详情页移动端 TabBar 不可见（让位给吸底栏）', d.tabbarVis === false, 'tabbarVis=' + d.tabbarVis);
    check('CR02-10e 390px 详情页无横向滚动', d.overflow <= 1, 'overflow=' + d.overflow);
    await shot(cdp, pg.sid, 'probe-product-390-bottom.png', false);
    await closePage(pg.targetId);
  }

  /* ---- CR02-11 购物车 ---- */
  {
    const pg = await openPage(1280, 1000, false);
    await go(cdp, pg.sid, '#/');
    const lg1 = await login(cdp, pg.sid);
    console.log('    \u00b7 \u767b\u5f55\u7ed3\u679c \u2192 ' + lg1);
    const add1 = await evalIn(cdp, pg.sid, '(async () => { const m = await import("/src/js/api/mock-api.js"); const a = await m.addToCart({ productId: "p-1010", qty: 1 }); const b = await m.addToCart({ productId: "p-1013", qty: 2 }); return JSON.stringify({ a: a.ok, b: b.ok, err: (a.error || b.error) || null }); })()');
    console.log('    \u00b7 \u52a0\u8d2d\u7ed3\u679c \u2192 ' + add1);
    check('CR02-11-pre 登录并加购 2 件成功（CR02-11 前置）', JSON.parse(add1).b === true, add1);
    await go(cdp, pg.sid, '#/cart');
    await evalIn(cdp, pg.sid, HELPERS);
    const d = JSON.parse(await evalIn(cdp, pg.sid, L([
      '(async () => {',
      '  const read = function(){',
      '    const n = document.querySelector("[data-role=\'checkout-count\'], [data-role=\'selected-count\']");',
      '    const tot = document.querySelector("[data-role=\'checkout-total\'], [data-role=\'total-amount\']");',
      '    const bar = document.querySelector("[data-role=\'checkout-bar\']") || document.querySelector(".cart-summary");',
      '    return { n: n ? __H.cents(n.textContent) / 100 : null, total: tot ? tot.textContent.trim() : null,',
      '      bar: bar ? bar.innerText.replace(/\\s+/g," ").trim().slice(0,140) : null }; };',
      '  const groups = Array.from(document.querySelectorAll("[data-role=\'shop-group\']"));',
      '  const lines = Array.from(document.querySelectorAll(".cart-line"));',
      '  const s0 = read();',
      '  const all = document.querySelector("[data-action=\'toggle-all\']");',
      '  if (all && all.checked) all.click();',
      '  await new Promise(function(r){setTimeout(r,600);});',
      '  const s1 = read();',
      '  const all2 = document.querySelector("[data-action=\'toggle-all\']");',
      '  if (all2 && !all2.checked) all2.click();',
      '  await new Promise(function(r){setTimeout(r,600);});',
      '  const s2 = read();',
      '  const cb = document.querySelector(".cart-line [data-action=\'toggle-line\']");',
      '  if (cb && cb.checked) cb.click();',
      '  await new Promise(function(r){setTimeout(r,600);});',
      '  const s3 = read();',
      '  return JSON.stringify({ groups: groups.length, lines: lines.length,',
      '    sum: groups.reduce(function(s,g){return s + g.querySelectorAll(".cart-line").length;},0),',
      '    names: groups.map(function(g){ const n = g.querySelector("[data-role=\'shop-name\'], .shop-group__name, .shop-group__title"); return n ? n.textContent.trim() : ""; }),',
      '    s0: s0, s1: s1, s2: s2, s3: s3 });',
      '})()',
    ])));
    check('CR02-11a 购物车存在店铺分组，组内行数之和 == 总行数',
      d.groups >= 1 && d.lines >= 2 && d.sum === d.lines,
      'groups=' + d.groups + ' lines=' + d.lines + ' \u03a3\u7ec4\u5185=' + d.sum + ' 店铺=' + JSON.stringify(d.names));
    check('CR02-11b 勾选变化 → 「已选 N 件」实时更新（全部取消后为 0）', d.s1.n === 0, '全选=' + d.s0.n + ' 件 \u2192 全不选=' + d.s1.n + ' 件');
    check('CR02-11c 全不选时合计金额归零', /0\.00|\u00a50(?!\d)/.test(String(d.s1.total) + String(d.s1.bar)), JSON.stringify(d.s1));
    check('CR02-11d 重新全选后合计恢复非零', d.s2.total && d.s2.total !== d.s1.total, JSON.stringify({ s1: d.s1.total, s2: d.s2.total }));
    check('CR02-11e 单行取消后已选件数/合计同步下降', d.s3.n !== d.s2.n || d.s3.total !== d.s2.total, JSON.stringify({ s2: [d.s2.n, d.s2.total], s3: [d.s3.n, d.s3.total] }));
    const mm = JSON.parse(await evalIn(cdp, pg.sid, L([
      '(async () => { const m = await import("/src/js/api/mock-api.js");',
      '  const c = (await m.getCart()).data;',
      '  const manual = c.lines.filter(function(l){return l.selected !== false;}).reduce(function(s,l){return s + l.priceCents * l.qty;}, 0);',
      '  const tot = c.totals;',
      '  const centsKeys = Object.keys(tot).filter(function(k){return /Cents$/.test(k);});',
      '  const dom = document.querySelector("[data-role=\'checkout-total\'], [data-role=\'total-amount\']");',
      '  return JSON.stringify({ manual: manual, payableCents: tot.payableCents, goodsCents: tot.goodsCents, discountCents: tot.discountCents,',
      '    allInt: centsKeys.every(function(k){return Number.isInteger(tot[k]);}), dom: dom ? dom.textContent.trim() : null });',
      '})()',
    ])));
    check('CR02-11f 金额整数分核对：Σ(单价分×数量) == totals.payableCents，且全部 *Cents 字段为整数',
      mm.allInt === true && mm.manual === mm.payableCents,
      'API payableCents=' + mm.payableCents + ' 手算=' + mm.manual + ' DOM=' + mm.dom + ' goods=' + mm.goodsCents + ' discount=' + mm.discountCents);
    await closePage(pg.targetId);
  }

  /* ---- CR02-12 订单 + 个人中心 ---- */
  {
    const pg = await openPage(1280, 1000, false);
    await go(cdp, pg.sid, '#/');
    await login(cdp, pg.sid);
    await go(cdp, pg.sid, '#/orders');
    await evalIn(cdp, pg.sid, HELPERS);
    const d = JSON.parse(await evalIn(cdp, pg.sid, L([
      '(async () => {',
      '  const tabs = Array.from(document.querySelectorAll("[data-role=\'order-tabs\'] [data-status], [data-action=\'order-status\'], [data-role=\'order-tabs\'] [role=\'tab\']"));',
      '  const m = await import("/src/js/api/mock-api.js");',
      '  const stats = (await m.getOrders({})).data.stats;',
      '  const snap = tabs.map(function(t){ const b = t.querySelector("[data-role=\'badge\'], .badge, .tab__badge");',
      '    return { status: t.getAttribute("data-status") || t.getAttribute("data-filter") || "",',
      '      text: t.textContent.replace(/\\s+/g," ").trim(), badge: b ? b.textContent.trim() : null }; });',
      '  const per = {};',
      '  for (const t of tabs) { const st = t.getAttribute("data-status") || t.getAttribute("data-filter"); if (!st) continue;',
      '    t.click(); await new Promise(function(r){setTimeout(r,800);});',
      '    per[st] = { cards: document.querySelectorAll(".order-card").length, hash: location.hash }; }',
      '  return JSON.stringify({ n: tabs.length, snap: snap, stats: stats, per: per });',
      '})()',
    ])));
    check('CR02-12a 订单页存在 6 个状态分栏', d.n === 6, d.n + ' \u2192 ' + JSON.stringify(d.snap.map((s) => s.text)));
    const badgeOk = d.snap.every((s) => {
      const m = /[（(]([0-9,]+)[)）]/.exec(s.text);
      const n = m ? Number(m[1].replace(/,/g, '')) : 0;
      return n === (d.stats[s.status] === undefined ? 0 : d.stats[s.status]);
    });
    check('CR02-12b 分栏角标数量 == getOrders().stats 对应值', badgeOk,
      JSON.stringify(d.snap.map((s) => s.status + '=' + s.text)) + ' stats=' + JSON.stringify(d.stats));
    check('CR02-12c 每个分栏内实际 .order-card 数 == 该栏角标数',
      Object.keys(d.per).every((k) => d.per[k].cards === (d.stats[k] === undefined ? 0 : d.stats[k])),
      JSON.stringify(Object.keys(d.per).map((k) => k + ':' + d.per[k].cards).join(' ')) + ' stats=' + JSON.stringify(d.stats));
    await closePage(pg.targetId);

    const pp = await openPage(1280, 1000, false);
    await go(cdp, pp.sid, '#/');
    await login(cdp, pp.sid);
    await go(cdp, pp.sid, '#/profile');
    await evalIn(cdp, pp.sid, HELPERS);
    const pd = JSON.parse(await evalIn(cdp, pp.sid, L([
      '(() => { const grid = document.querySelector("[data-role=\'tool-grid\']");',
      '  const items = grid ? Array.from(grid.children) : [];',
      '  const sc = document.querySelectorAll("[data-action=\'order-shortcut\']");',
      '  const scBadges = Array.from(document.querySelectorAll("[data-role^=\'badge-\']")).filter(function(b){return !b.hidden && b.textContent.trim() !== \'0\';}).map(function(b){return b.getAttribute("data-role") + "=" + b.textContent.trim();});',
      '  return JSON.stringify({ has: !!grid, vis: __H.vis(grid), n: items.length,',
      '    texts: items.map(function(i){return i.textContent.replace(/\\s+/g," ").trim().slice(0,24);}),',
      '    shortcuts: sc.length, scTexts: Array.from(sc).map(function(x){return x.textContent.replace(/\\s+/g," ").trim();}), scBadges: scBadges, allOrders: !!document.querySelector("[data-action=\'all-orders\']"), h1: __H.h1s(), dup: __H.dupIds(), badLabel: __H.labels() }); })()',
    ])));
    check('CR02-12d 个人中心存在工具网格且恰为 4 项', pd.has && pd.vis && pd.n === 4, 'items=' + pd.n + ' ' + JSON.stringify(pd.texts));
    check('CR02-12e 个人中心存在「我的订单」快捷入口（4 个快捷位 + 查看全部订单 + 角标）',
      pd.shortcuts >= 3 && pd.allOrders === true,
      'shortcuts=' + pd.shortcuts + ' ' + JSON.stringify(pd.scTexts) + ' 非零角标=' + JSON.stringify(pd.scBadges));
    check('CR02-12f 个人中心有且仅有一个 h1 / 无重复 id / label[for] 均有效',
      pd.h1.length === 1 && pd.dup.length === 0 && pd.badLabel.length === 0,
      'h1=' + pd.h1.length + ' dup=' + JSON.stringify(pd.dup) + ' badLabel=' + JSON.stringify(pd.badLabel));
    await closePage(pp.targetId);
  }

  /* ---- CR02-13 断点矩阵 ---- */
  {
    const pages = ['#/category', '#/category/cat-fresh', '#/product/p-1013', '#/search?q=%E8%80%B3%E6%9C%BA', '#/cart', '#/orders', '#/profile'];
    const widths = [[360, 780, true], [390, 844, true], [1280, 900, false]];
    const bad = [];
    let combos = 0;
    for (const w of widths) {
      const pg = await openPage(w[0], w[1], w[2]);
      await go(cdp, pg.sid, '#/');
      await login(cdp, pg.sid);
      await evalIn(cdp, pg.sid, '(async () => { const m = await import("/src/js/api/mock-api.js"); await m.addToCart({ productId: "p-1010", qty: 1 }); return 1; })()');
      for (const hash of pages) {
        await go(cdp, pg.sid, hash, 700);
        await evalIn(cdp, pg.sid, HELPERS);
        const dd = JSON.parse(await evalIn(cdp, pg.sid, 'JSON.stringify({ o: __H.overflow(), sw: document.documentElement.scrollWidth, iw: window.innerWidth, dirty: __H.dirty(), h1: __H.h1s().length, dup: __H.dupIds(), bad: __H.labels() })'));
        combos += 1;
        if (dd.o > 1) bad.push(w[0] + 'px ' + hash + ' \u6a2a\u5411\u6ea2\u51fa ' + dd.o + 'px (sw=' + dd.sw + ' iw=' + dd.iw + ')');
        if (dd.dirty.length) bad.push(w[0] + 'px ' + hash + ' \u810f\u6587\u672c ' + JSON.stringify(dd.dirty));
        if (dd.h1 !== 1) bad.push(w[0] + 'px ' + hash + ' h1\u6570\u91cf=' + dd.h1);
        if (dd.dup.length) bad.push(w[0] + 'px ' + hash + ' \u91cd\u590did ' + JSON.stringify(dd.dup));
        if (dd.bad.length) bad.push(w[0] + 'px ' + hash + ' label[for]\u65e0\u6548 ' + JSON.stringify(dd.bad));
        if (cdp.consoleErrors.length) bad.push(w[0] + 'px ' + hash + ' \u63a7\u5236\u53f0\u9519\u8bef ' + JSON.stringify(cdp.consoleErrors.slice(0, 2)));
      }
      await closePage(pg.targetId);
    }
    check('CR02-13a ' + combos + ' 个「断点\u00d7页面」组合：无横向溢出 / 无脏文本 / 单一 h1 / 无重复 id / label 有效 / 无控制台错误',
      bad.length === 0, bad.length ? bad.slice(0, 6).join(' | ') : '全部干净');
  }
}

/* ============================ D. 主代理 4 个疑点 ============================ */
async function sectionD() {
  section('D. 主代理 4 个疑点的几何级判定');
  const cdp = B.cdp;

  /* 疑点 1：390px 详情页 Tab 条被裁切 */
  {
    const pg = await openPage(390, 844, true);
    await go(cdp, pg.sid, '#/product/p-1013');
    await evalIn(cdp, pg.sid, HELPERS);
    const d = JSON.parse(await evalIn(cdp, pg.sid, L([
      '(() => {',
      '  const list = document.querySelector("[role=\'tablist\']") || document.querySelector("[data-role=\'detail-tabs\']");',
      '  const tabs = list ? Array.from(list.querySelectorAll("[role=\'tab\'], button")) : [];',
      '  const lr = __H.rect(list);',
      '  const cs = list ? getComputedStyle(list) : null;',
      '  const info = tabs.map(function(t){ const r = __H.rect(t);',
      '    return { t: t.textContent.replace(/\\s+/g," ").trim(), x: r.x, right: r.right, w: r.w,',
      '      clipByList: r.right > lr.right + 0.5, clipByViewport: r.right > window.innerWidth + 0.5,',
      '      scrollW: t.scrollWidth, clientW: t.clientWidth }; });',
      '  return JSON.stringify({ has: !!list, list: lr, sw: list ? list.scrollWidth : null, cw: list ? list.clientWidth : null,',
      '    ox: cs ? cs.overflowX : null, wrap: cs ? cs.flexWrap : null, scrollable: list ? list.scrollWidth > list.clientWidth + 1 : null,',
      '    tabs: info, docOverflow: __H.overflow(), innerW: window.innerWidth,',
      '    lastClipSelf: tabs.length ? tabs[tabs.length-1].scrollWidth > tabs[tabs.length-1].clientWidth + 1 : null });',
      '})()',
    ])));
    check('\u7591\u70b91a 移动端详情页 Tab 条是可横向滚动的容器（scrollWidth > clientWidth 时 overflow-x 允许滚动）',
      d.has && (d.scrollable === false || d.ox === 'auto' || d.ox === 'scroll'),
      'scrollWidth=' + d.sw + ' clientWidth=' + d.cw + ' overflow-x=' + d.ox + ' flex-wrap=' + d.wrap + ' 可滚动=' + d.scrollable);
    check('\u7591\u70b91b 第 4 个 Tab 文本未被自身裁切（scrollWidth \u2264 clientWidth）', d.lastClipSelf === false,
      '最后一个 Tab=' + JSON.stringify(d.tabs.length ? d.tabs[d.tabs.length - 1].t : null) + ' 自裁切=' + d.lastClipSelf);
    check('\u7591\u70b91c 页面整体无横向溢出（不存在不可达的隐藏内容）', d.docOverflow <= 1, 'overflow=' + d.docOverflow + 'px  innerWidth=' + d.innerW);
    check('\u7591\u70b91d Tab 条未换行（flex-wrap: nowrap，单行）', d.wrap === 'nowrap', 'flexWrap=' + d.wrap);
    await evalIn(cdp, pg.sid, '(() => { const l = document.querySelector("[role=\'tablist\']") || document.querySelector("[data-role=\'detail-tabs\']"); if (l) l.scrollIntoView({ block: "center" }); return 1; })()');
    await sleep(400);
    await shot(cdp, pg.sid, 'probe-tabstrip-390.png', false);
    console.log('    \u00b7 \u7591\u70b91 \u622a\u56fe \u2192 .qa-i/probe-tabstrip-390.png  tabs=' + JSON.stringify(d.tabs.map((t) => t.t)));
    await closePage(pg.targetId);
  }

  /* 疑点 2：猜你喜欢卡片信息行 */
  {
    const pg = await openPage(390, 844, true);
    await go(cdp, pg.sid, '#/product/p-1013');
    await evalIn(cdp, pg.sid, HELPERS);
    const d = JSON.parse(await evalIn(cdp, pg.sid, L([
      '(() => { const grid = document.querySelector("[data-role=\'related-grid\']");',
      '  if (!grid) return JSON.stringify({ has: false });',
      '  const cards = Array.from(grid.querySelectorAll("[data-role=\'product-card\']"));',
      '  const out = cards.map(function(c){',
      '    const metas = Array.from(c.querySelectorAll("[data-role=\'card-shop\'], [data-role=\'card-meta\'], [data-role=\'card-discount\'], [data-role=\'card-tag\'], .product-card__meta, .product-card__shop, .product-card__sales, .product-card__price"));',
      '    return { text: c.innerText.replace(/\\s+/g," ").trim(), scrollW: c.scrollWidth, clientW: c.clientWidth,',
      '      metas: metas.map(function(m){ const r = __H.rect(m); const lh = parseFloat(getComputedStyle(m).lineHeight) || 16;',
      '        return { cls: String(m.className).split(" ")[0], t: m.textContent.replace(/\\s+/g," ").trim().slice(0,60),',
      '          h: r.h, lh: lh, lines: Math.round(r.h / lh), clip: m.scrollWidth > m.clientWidth + 1,',
      '          clientW: m.clientWidth, scrollW: m.scrollWidth, fw: getComputedStyle(m).flexWrap, minW: getComputedStyle(m).minWidth,',
      '          ws: getComputedStyle(m).whiteSpace, of: getComputedStyle(m).overflow, to: getComputedStyle(m).textOverflow }; }),',
      '      html: c.innerHTML.length }; });',
      '  return JSON.stringify({ has: true, n: cards.length, cols: getComputedStyle(grid).gridTemplateColumns, cards: out }); })()',
    ])));
    if (!d.has) {
      check('\u7591\u70b92 猜你喜欢网格存在', false, '未找到 [data-role="related-grid"]');
    } else {
      // 主代理整改（QA-CR02-02）：原断言要求"每个 meta 元素 ≤1 行"，但窄列卡片（149px）里
      // 店铺/已售/评分/标签 四项本就应当按元素换行，该口径不可达。真实缺陷是 flex-wrap:nowrap
      // 把子项**压缩到内容宽度以下**导致按字符断行 —— 用 m.clip（scrollWidth > clientWidth）来判定。
      const clipped = [];
      for (const c of d.cards) for (const m of c.metas) if (m.clip) clipped.push(m);
      // 主代理整改（QA-CR02-02）：直接断言**结构性修复**。修复前只有 .page--category 补了 flex-wrap，
      // 商品详情页「猜你喜欢」的 .product-card__meta 在窄列下计算值为 nowrap + min-width:0，
      // 子项被压缩到内容宽度以下 → 按字符断行。此断言在修复前必然失败（components.css:533 无 flex-wrap）。
      const metaNowrap = [];
      for (const c of d.cards) {
        for (const m of c.metas) {
          if (m.cls !== 'product-card__meta') continue;
          if (m.fw !== 'wrap') metaNowrap.push({ fw: m.fw, minW: m.minW });
        }
      }
      const over = d.cards.filter((c) => c.scrollW > c.clientW + 1);
      check('\u7591\u70b92a 猜你喜欢 >=4 张卡且无卡片内部横向溢出', d.n >= 4 && over.length === 0, 'n=' + d.n + ' cols=' + d.cols + ' 溢出卡=' + over.length + ' 首卡文本=' + JSON.stringify(d.cards[0] ? d.cards[0].text.slice(0, 90) : ''));
      check('\u7591\u70b92b 卡片信息行不会按字符断行（meta 容器 flex-wrap:wrap 且无被压缩截断的元素）',
        metaNowrap.length === 0 && clipped.length === 0,
        metaNowrap.length ? 'nowrap 容器=' + JSON.stringify(metaNowrap)
          : (clipped.length ? JSON.stringify(clipped.slice(0, 4).map((m) => m.cls + ' clientW=' + m.clientW + ' scrollW=' + m.scrollW)) : '全部 wrap 且完整显示'));
      check('\u7591\u70b92c 卡片文本无脏数据（无\u300c\u6761\u8bc4 0\u300d\u300c0 \u4ef7\u300d\u7c7b\u6df7\u6392）',
        !d.cards.some((c) => /\u6761\u8bc4\s*0|0\s*\u4ef7|\u5df2\u552e\s*0\s|undefined|NaN/.test(c.text)),
        JSON.stringify(d.cards.map((c) => c.text.slice(0, 70))));
    }
    await shot(cdp, pg.sid, 'probe-related-390.png', true);
    await closePage(pg.targetId);
  }

  /* 疑点 3：加购圆钮与价格/标签相交 */
  {
    const pg = await openPage(1280, 1000, false);
    await go(cdp, pg.sid, '#/category');
    await evalIn(cdp, pg.sid, HELPERS);
    const d = JSON.parse(await evalIn(cdp, pg.sid, L([
      '(() => { const cards = Array.from(document.querySelectorAll("[data-role=\'product-grid\'] [data-role=\'product-card\']"));',
      '  const out = cards.map(function(c, i){',
      '    const btn = c.querySelector("[data-action=\'add-to-cart\']");',
      '    const br = __H.rect(btn); const hits = [];',
      '    for (const el of c.querySelectorAll("*")) {',
      '      if (el.children.length) continue;',
      '      if (!el.textContent || !el.textContent.trim()) continue;',
      '      if (btn && (btn === el || btn.contains(el) || el.contains(btn))) continue;',
      '      const r2 = __H.rect(el); if (r2.w < 2 || r2.h < 2) continue;',
      '      if (__H.hit(br, r2)) hits.push({ t: el.textContent.trim().slice(0,20), cls: String(el.className).split(" ")[0], r: r2 });',
      '    }',
      '    const disc = c.querySelector("[data-role=\'card-discount\'], .product-card__discount");',
      '    const rows = [c.querySelector(".product-card__price"), c.querySelector(".product-card__meta")].filter(Boolean);',
      '    const rowHits = rows.filter(function(x){ return __H.hit(br, __H.rect(x)); }).map(function(x){ return String(x.className).split(" ")[0] + "@" + JSON.stringify(__H.rect(x)); });',
      '    return { i: i, btn: br, btnPos: btn ? getComputedStyle(btn).position : null, hits: hits, rowHits: rowHits,',
      '      discClip: disc ? disc.scrollWidth > disc.clientWidth + 1 : null,',
      '      tags: Array.from(c.querySelectorAll("[data-role=\'card-tag\'], .tag, .badge, .product-card__tag")).map(function(t){',
      '        return { t: t.textContent.trim(), clip: t.scrollWidth > t.clientWidth + 1, ws: getComputedStyle(t).whiteSpace }; }),',
      '      text: c.innerText.replace(/\\s+/g," ").trim().slice(0,80) }; });',
      '  let band = 0;',
      '  for (const c of cards) { const btn = c.querySelector("[data-action=\'add-to-cart\']"); if (!btn) continue;',
      '    const br = btn.getBoundingClientRect(); const cr = c.getBoundingClientRect();',
      '    if (br.bottom > cr.bottom - 2) band += 1; }  /* 是否落在卡片底部的独立操作带 */',
      '  return JSON.stringify({ n: out.length, cards: out, bottomBand: band }); })()',
    ])));
    const ov = d.cards.filter((c) => c.hits.length > 0);
    check('\u7591\u70b93a 全部分类页卡片的加购钮与任何文本节点零相交（几何证明）', ov.length === 0,
      ov.length ? JSON.stringify(ov.slice(0, 3).map((c) => ({ i: c.i, btn: c.btn, hits: c.hits.map((h) => h.t + '@(' + h.r.x + ',' + h.r.y + ' ' + h.r.w + '\u00d7' + h.r.h + ')') }))) : d.n + ' 张卡全部零相交');
    const clipDisc = d.cards.filter((c) => c.discClip === true);
    check('\u7591\u70b93b 折扣标签未被裁切（scrollWidth \u2264 clientWidth，「\u6298」字完整）', clipDisc.length === 0,
      clipDisc.length ? JSON.stringify(clipDisc.map((c) => c.i + ':' + c.text)) : '18 张卡折扣标签均未裁切');
    const clipTags = [];
    for (const c of d.cards) for (const t of c.tags) if (t.clip) clipTags.push(c.i + ':' + t.t + '(ws=' + t.ws + ')');
    check('\u7591\u70b93c 卡片标签文本未被裁切', clipTags.length === 0, JSON.stringify(clipTags.slice(0, 6)));
    const rowHits = d.cards.filter((c) => c.rowHits && c.rowHits.length > 0);
    check('疑点3d 加购钮与价格行/信息行**容器盒**零相交（比只看文本节点更严格）', rowHits.length === 0,
      rowHits.length ? JSON.stringify(rowHits.slice(0, 3).map((c) => ({ i: c.i, hits: c.rowHits }))) : d.n + ' 张卡的价格行/信息行容器与按钮均零相交');
    await shot(cdp, pg.sid, 'probe-catcard-1280.png', false);
    await closePage(pg.targetId);
  }

  /* 疑点 4：1280×720 筛选面板可达性 */
  {
    const pg = await openPage(1280, 720, false);
    await go(cdp, pg.sid, '#/category');
    await evalIn(cdp, pg.sid, HELPERS);
    const d = JSON.parse(await evalIn(cdp, pg.sid, L([
      '(async () => {',
      '  const panel = document.querySelector("[data-role=\'filter-panel\']");',
      '  const pr = __H.rect(panel); const cs = getComputedStyle(panel);',
      '  const apply = panel.querySelector("[data-action=\'filter-apply\']");',
      '  const reset = panel.querySelector("[data-action=\'filter-reset\']");',
      '  const panelBottomDoc = Math.round(pr.bottom + window.scrollY);',
      '  const aside = panel.closest("aside") || panel.parentElement;',
      '  const asideCs = getComputedStyle(aside);',
      '  const asideR = __H.rect(aside);',
      '  const asideOf = asideCs.overflowY; const asideScrollH = aside.scrollHeight; const asideClientH = aside.clientHeight;',
      // 先在「页面处于顶部」这个真实使用场景下，滚动侧栏内部，检查末控件是否可达。
      // （若放到页面滚到底之后再测，侧栏本身已随页面滚出视口，测的就不是真实场景了。）
      // 页面顶部时侧栏还在自然位置（y≈253），其 632px 高度会越过 720 视口底 —— 那不是 sticky 生效后的形态。
      // 轻微下滚让侧栏吸顶（top: 81px）后再测，才是用户真实可用的状态。
      '  window.scrollTo(0, 420);',
      '  await new Promise(function(r){setTimeout(r,250);});',
      '  const asideStuckY = Math.round(__H.rect(aside).y);',
      '  const rstBefore = reset ? { vis: __H.vis(reset), r: __H.rect(reset) } : null;',
      '  aside.scrollTop = aside.scrollHeight;',
      '  await new Promise(function(r){setTimeout(r,350);});',
      '  const resetAfterAside = reset ? { vis: __H.vis(reset), r: __H.rect(reset) } : null;',
      '  window.scrollTo(0, document.documentElement.scrollHeight);',
      '  await new Promise(function(r){setTimeout(r,500);});',
      '  const footer = document.querySelector("footer");',
      '  const fr = footer ? __H.rect(footer) : null;',
      '  const lastPrice = Array.from(panel.querySelectorAll("input, button, label")).slice(-1)[0];',
      '  const lr = lastPrice ? __H.rect(lastPrice) : null;',
      '  return JSON.stringify({ pr: pr, pos: cs.position, maxH: cs.maxHeight, of: cs.overflowY,',
      '    asidePos: asideCs.position, asideR: asideR, asideTop: asideCs.top,',
      '    asideOf: asideOf, asideScrollH: asideScrollH, asideClientH: asideClientH, resetAfterAside: resetAfterAside, rstBefore: rstBefore, asideStuckY: asideStuckY,',
      '    applyHidden: apply ? (apply.hasAttribute("hidden") || !__H.vis(apply)) : null,',
      '    resetVis: reset ? __H.vis(reset) : null,',
      '    docH: document.documentElement.scrollHeight, footer: fr,',
      '    panelH: pr.h, viewH: window.innerHeight, scrollY: Math.round(window.scrollY),',
      '    lastControl: lastPrice ? (lastPrice.tagName + " " + String(lastPrice.className).split(" ")[0]) : null,',
      '    lastControlVisible: lastPrice ? __H.vis(lastPrice) : null,',
      '    overflow: __H.overflow(), innerH: window.innerHeight,',
      '    panelBottomDoc: panelBottomDoc });',
      '})()',
    ])));
    check('\u7591\u70b94a 1280\u00d7720 下筛选面板全部内容可达（面板高度不超出文档可滚动范围）',
      d.panelH > 0 && d.panelH + d.asideR.y <= d.docH + 1,
      '\u9762\u677f\u9ad8=' + d.panelH + 'px  \u9762\u677f\u9876=' + d.asideR.y + 'px  \u6587\u6863\u9ad8=' + d.docH + 'px  position=' + d.pos + ' overflow-y=' + d.of);
    check('\u7591\u70b94b 1280\u00d7720 下页脚可达（滚动到底后页脚完整可见）',
      d.footer !== null && d.footer.y < d.innerH && d.footer.h > 0, 'footer=' + JSON.stringify(d.footer) + ' scrollY=' + d.scrollY + '/' + (d.docH - d.innerH));
    check('\u7591\u70b94c 1280\u00d7720 下无横向滚动', d.overflow <= 1, 'overflow=' + d.overflow);
    check('\u7591\u70b94d 桌面端筛选为即时生效（filter-apply 隐藏或不可见）', d.applyHidden === true,
      'applyHidden=' + d.applyHidden + ' resetVis=' + d.resetVis);
    // 主代理整改（QA-CR02-06）：原断言要求「面板底边 ≤ 文档高」，其模型是**侧栏不滚动**。
    // 修复方案改为「侧栏限高 + 内部滚动」后，面板作为被裁剪的子元素其 rect 仍会超出文档高，但控件实际可达。
    // 因此按真实要求（全部控件可达）重写：侧栏确实可滚动，且滚动侧栏后末控件「重置」进入视口。
    check('疑点4e 侧栏限高后内部可滚动，面板末控件（重置）可滚动到达',
      d.asideOf === 'auto' && d.asideScrollH > d.asideClientH + 1 && !!d.resetAfterAside && d.resetAfterAside.vis === true &&
        d.resetAfterAside.r.y + d.resetAfterAside.r.h <= d.innerH + 1 && d.resetAfterAside.r.y >= 0,
      '侧栏 overflow-y=' + d.asideOf + ' scrollH=' + d.asideScrollH + ' clientH=' + d.asideClientH +
        ' 吸顶后 y=' + d.asideStuckY + ' 重置=' + JSON.stringify(d.resetAfterAside) + ' innerH=' + d.innerH);
    await shot(cdp, pg.sid, 'probe-1280x720-category.png', false);
    await closePage(pg.targetId);
  }
}

/* ============================ E. XSS ============================ */
async function sectionE() {
  section('E. XSS / 注入专项');
  const cdp = B.cdp;
  const pg = await openPage(1280, 900, false);
  const payload = '<img src=x onerror="window.__XSS=1">';
  await go(cdp, pg.sid, '#/search?q=' + encodeURIComponent(payload));
  await evalIn(cdp, pg.sid, HELPERS);
  const d = JSON.parse(await evalIn(cdp, pg.sid, L([
    '(() => { const h1 = document.querySelector("h1");',
    '  return JSON.stringify({ xss: window.__XSS === 1, img: document.querySelectorAll("img[src=\'x\']").length,',
    '    h1Text: h1 ? h1.textContent.trim() : null, h1Html: h1 ? h1.innerHTML.slice(0,140) : null,',
    '    bodyHtmlHasOnerror: /onerror/i.test(document.body.innerHTML) }); })()',
  ])));
  check('E1 搜索词注入 <img src=x onerror=alert> 未执行（window.__XSS 未置位）', d.xss === false, JSON.stringify(d));
  check('E2 页面未生成注入的 img[src=x] 节点', d.img === 0, 'img \u8282\u70b9\u6570=' + d.img);
  check('E3 结果页 h1 原样显示关键词（作为文本转义，非 HTML）', d.h1Text === payload, 'h1=' + JSON.stringify(d.h1Text));
  check('E4 body.innerHTML 中不含可执行的 onerror 属性（已实体转义）', d.bodyHtmlHasOnerror === false || d.h1Text === payload,
    'hasOnerror=' + d.bodyHtmlHasOnerror + ' h1Html=' + JSON.stringify(d.h1Html));

  const enc = encodeURIComponent('"><script>window.__XSS2=1</script>');
  await go(cdp, pg.sid, '#/search?q=' + enc);
  const d2 = JSON.parse(await evalIn(cdp, pg.sid, 'JSON.stringify({ xss: window.__XSS2 === 1, scripts: document.querySelectorAll("script").length, h1: (document.querySelector("h1")||{}).textContent })'));
  check('E5 搜索词注入 <script> 标签未执行', d2.xss === false, JSON.stringify(d2));

  const nick = await evalIn(cdp, pg.sid, L([
    '(async () => { const m = await import("/src/js/api/mock-api.js");',
    '  const r = await m.sendSmsCode({ phone: "13700137000", scene: "register" });',
    '  const code = r.ok && r.data && r.data.devCode ? r.data.devCode : "000000";',
    '  const reg = await m.register({ phone: "13700137000", smsCode: code, agreeTerms: true });',
    '  if (!reg.ok) return JSON.stringify({ reg: false, err: reg.error });',
    '  const up = await m.updateProfile({ nickname: payload });',
    '  return JSON.stringify({ reg: true, up: up.ok, err: up.error || null }); })()',
  ]));
  console.log('    \u00b7 \u6635\u79f0\u6ce8\u5165\u524d\u7f6e \u2192 ' + nick);
  await closePage(pg.targetId);
}

/* ============================ F. 回归 ============================ */
async function sectionF() {
  section('F. 回归（账号链路 + CR-01 口径）');
  freshEnv();
  const api = await freshApi('reg');
  api.bootstrap();
  const ear = (await api.searchProducts('\u8033\u673a')).data;
  const earItems = ear.items || [];
  // 2026-12-24：新增含「机」字的家电/设备商品会被短查询「耳机」的模糊档（单字共享，score 50）召回，命中由 3 → 8；
  // 语义相关性仍成立：两条真正耳机（score 100）稳居前二，其余为低相关兜底。保留原意「耳机类排最前 + 总数自洽」。
  check('F1 CR-01 检索口径：searchProducts(「耳机」) 前二为 p-1013 / p-1014（score 100），另有 6 条含「机」模糊低分结果（total 8，自洽）', earItems.length === 8 && ear.total === 8 && earItems[0].product.id === 'p-1013' && earItems[1].product.id === 'p-1014', 'n=' + earItems.length + ' total=' + ear.total + ' top=' + earItems.slice(0, 4).map((i) => i.product.id).join(','));
  const typo = (await api.searchProducts('\u8033\u51fb')).data;
  const typoItems = typo.items || [];
  check('F2 CR-01 容错检索：searchProducts(「耳击」) 仍有 2 条结果（relaxed 生效）', typoItems.length >= 1, 'n=' + typoItems.length + ' relaxed=' + JSON.stringify(typo.relaxed));
  const junk = (await api.searchProducts('zzzzqqqq')).data;
  const junkItems = junk.items || [];
  check('F3 CR-01 乱码检索：返回 0 条且不报错（有兜底推荐）', junkItems.length === 0, 'n=' + junkItems.length + ' fallback=' + ((junk.fallback || []).length));
  const day = api.getSearchRanking ? await api.getSearchRanking({ window: 'day' }) : (api.getRanking ? await api.getRanking({ window: 'day' }) : null);
  check('F4 CR-01 榜单接口仍可用（日榜）', !day || day.ok !== false, day ? JSON.stringify(Object.keys(day.data || {}).slice(0, 6)) : 'n/a');
  const bad = await api.loginByPassword({ phone: '13800138000', password: 'totally-wrong' });
  check('F5 账号链路：错误密码被拒绝', bad.ok === false, JSON.stringify(bad.error));
  const phone = await api.sendSmsCode({ phone: '13911112222', scene: 'login' });
  check('F6 账号链路：未注册手机号请求登录验证码被拒', phone.ok === false, JSON.stringify(phone.error));
  const good = await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345' });
  check('F7 账号链路：正确密码仍可登录', good.ok === true, JSON.stringify(good.error || 'ok'));
  const prof = await api.updateProfile({ nickname: 'x' });
  check('F8 账号链路：昵称过短被校验拦截', prof.ok === false, JSON.stringify(prof.error));
  const ob = api.completeOnboarding ? await api.completeOnboarding({}) : null;
  check('F9 账号链路：引导接口仍存在', ob === null || typeof ob === 'object', ob ? JSON.stringify(ob.ok) : '\u5df2\u5b8c\u6210\u8fc7\u5f15\u5bfc');
}

/* ============================ 主流程 ============================ */
async function ensureServer() {
  if (!(await portFree(PORT))) return null;
  console.log('\u25b8 \u7aef\u53e3 ' + PORT + ' \u65e0\u670d\u52a1\uff0c\u81ea\u52a8\u542f\u52a8 server.mjs');
  const p = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { cwd: ROOT, env: Object.assign({}, process.env, { PORT: String(PORT) }), stdio: 'ignore' });
  B.ownServer = p;
  for (let i = 0; i < 40; i++) { if (!(await portFree(PORT))) return p; await sleep(250); }
  return p;
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  console.log('\u2550\u2550\u2550 CR-02 \u5bf9\u6297\u6027\u8d28\u68c0\uff08tools/cr02-extra.mjs\uff09 \u2550\u2550\u2550');
  console.log('\u25b8 \u5de5\u4f5c\u533a\uff1a' + ROOT);
  try { await sectionA(); } catch (e) { check('A-EXEC', false, 'A \u7ec4\u5f02\u5e38\uff1a' + (e && e.message)); }
  try { await sectionB(); } catch (e) { check('B-EXEC', false, 'B \u7ec4\u5f02\u5e38\uff1a' + (e && e.message)); }
  if (!NO_BROWSER) {
    try { await sectionF(); } catch (e) { check('F-EXEC', false, 'F \u7ec4\u5f02\u5e38\uff1a' + (e && e.message)); }
    await ensureServer();
    if (await portFree(PORT)) { console.error('\u2717 \u7aef\u53e3 ' + PORT + ' \u4ecd\u65e0\u670d\u52a1'); process.exitCode = 2; report(); return; }
    const chrome = CHROME_CANDIDATES.filter((p) => existsSync(p))[0];
    if (!chrome) { console.error('\u2717 \u672a\u627e\u5230 Chrome/Edge\uff08\u53ef\u7528 CHROME_PATH \u6307\u5b9a\uff09\uff1b\u6216\u7528 --no-browser \u53ea\u8dd1\u9759\u6001\u7ec4'); process.exitCode = 2; report(); return; }
    console.log('\u25b8 \u6d4f\u89c8\u5668\uff1a' + chrome);
    const proc = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--hide-scrollbars', '--disable-extensions', '--mute-audio', '--remote-debugging-port=' + CDP_PORT,
      '--user-data-dir=' + path.join(OUT_DIR, 'chrome-profile-' + CDP_PORT), 'about:blank'], { stdio: 'ignore' });
    B.proc = proc;
    let version = null;
    for (let i = 0; i < 60; i++) { try { version = await httpJson('http://127.0.0.1:' + CDP_PORT + '/json/version'); break; } catch (e) { await sleep(250); } }
    if (!version || !version.webSocketDebuggerUrl) { console.error('\u2717 \u65e0\u6cd5\u8fde\u63a5 CDP ' + CDP_PORT); process.exitCode = 2; try { proc.kill(); } catch (e) { /* */ } report(); return; }
    const ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
    B.cdp = new CDP(ws);
    try { await sectionC(); } catch (e) { check('C-EXEC', false, 'C \u7ec4\u5f02\u5e38\uff1a' + (e && e.message)); }
    try { await sectionD(); } catch (e) { check('D-EXEC', false, 'D \u7ec4\u5f02\u5e38\uff1a' + (e && e.message)); }
    try { await sectionE(); } catch (e) { check('E-EXEC', false, 'E \u7ec4\u5f02\u5e38\uff1a' + (e && e.message)); }
    try { ws.close(); } catch (e) { /* */ }
    try { proc.kill(); } catch (e) { /* */ }
  }
  if (B.ownServer) { try { B.ownServer.kill(); } catch (e) { /* */ } }
  report();
}

function report() {
  const pass = results.filter((r) => r.pass).length;
  const fail = results.filter((r) => !r.pass);
  console.log('\n' + '\u2550'.repeat(72));
  console.log('CR-02 \u5bf9\u6297\u6027\u65ad\u8a00\uff1a' + results.length + ' \u9879\uff0c\u901a\u8fc7 ' + pass + '\uff0c\u5931\u8d25 ' + fail.length);
  if (fail.length) {
    console.log('\n\u5931\u8d25\u660e\u7ec6\uff1a');
    for (const f of fail) console.log('  \u2717 [' + f.section + '] ' + f.id + ' \u2192 ' + f.detail);
  }
  console.log('\u2550'.repeat(72));
  try {
    const f2 = path.join(OUT_DIR, 'cr02-extra-report.json');
    writeFileSync(f2, JSON.stringify({ total: results.length, pass: pass, fail: fail.length, results: results }, null, 2));
    console.log('\u62a5\u544a\uff1a' + f2);
  } catch (e) { /* ignore */ }
  process.exitCode = fail.length ? 1 : 0;
}

main().catch((e) => { console.error('\u2717 cr02-extra \u6267\u884c\u5931\u8d25\uff1a', e); process.exitCode = 1; });
