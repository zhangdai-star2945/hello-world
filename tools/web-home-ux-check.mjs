#!/usr/bin/env node
/**
 * web-home-ux-check.mjs —— 2026-12-24 网页首页/商品卡/分类/排序/国标二级/导航购物车 专项断言（零依赖，Node 运行）
 *
 * 覆盖 ≥80 断言：
 *   A. 数据层：9 分类（旧 7 + 家用电器/工业设备）、32 商品（旧 26 + 新增 6）、字段齐全、卖点+证据字段、批次守恒、加购/商详/搜索；
 *   B. 排序：SORT_OPTIONS / SEARCH_SORTS 合并价格单按钮、内部键 price-asc / price-desc 兼容、状态机 asc→desc→asc、
 *      sort-bar 渲染 + 就地 update 的箭头 / active / aria-pressed / aria-label / data-sort 即时同步（F-06：普通 button 不用 aria-sort）；
 *   C. 商品卡：默认形态兼容（无证据块）、含税/不含税/缺字段不显示、首页形态（封面/卖点/证据 SVG data URI/含税/右侧竖排双按钮）、
 *      定期/加购事件与防冒泡、点击标题/封面跳转、售罄/未发售禁用态；
 *   D. 首页 render 结构：紧凑 hero（品牌 + 搜索）→ home-browse（分类 / 排序 / 筛选 / 网格）→ home-discover（热词/历史/双榜）；
 *   E. 国标二级：标准族映射与分组（空组隐藏）、OR 过滤与 URL 回放、filter-panel 默认只渲染一级分组、进入二级 / 多选 / 跨族保留 /
 *      已选 N / 移除 chip / 全部清除 / 返回一级 / 导出 readValue 与 resetPanel；
 *   F. Header：需求广场同级链接与高亮、购物车靠右（桌面最后 / 移动动作区最后）+ 角标 + update + 点击导航、移动端菜单含需求广场。
 *
 * 说明：DOM 渲染类断言使用测试内置的轻量 DOM 垫片（只实现组件实际用到的 API / 选择器子集）；
 *       真实 Chrome 的布局、点击、截图与首屏卡片数实测见 tools/web-home-ux-chrome.mjs 与 artifacts 下 JSON / screenshots。
 * 用法：node tools/web-home-ux-check.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/* ============================ 轻量 DOM 垫片（Node 渲染断言用） ============================ */

class MiniEvent {
  constructor(type, opts = {}) {
    this.type = type;
    this.bubbles = opts.bubbles !== false;
    this.target = null;
    this.currentTarget = null;
    this.defaultPrevented = false;
    this.cancelBubble = false;
    this._stopNow = false;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.cancelBubble = true; }
  stopImmediatePropagation() { this.cancelBubble = true; this._stopNow = true; }
}
const camelToKebab = (s) => String(s).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
const kebabToCamel = (s) => String(s).replace(/-([a-z])/g, (_, c) => c.toUpperCase());

function splitTopLevel(text, sep) {
  const out = [];
  let buf = '';
  let depth = 0;
  let quote = '';
  for (const ch of String(text)) {
    if (quote) {
      buf += ch;
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; buf += ch; continue; }
    if (ch === '[' || ch === '(') depth += 1;
    if (ch === ']' || ch === ')') depth = Math.max(0, depth - 1);
    if (ch === sep && depth === 0) { out.push(buf.trim()); buf = ''; continue; }
    buf += ch;
  }
  if (buf.trim()) out.push(buf.trim());
  return out.filter(Boolean);
}

function splitCompounds(selector) {
  const out = [];
  let buf = '';
  let depth = 0;
  let quote = '';
  for (const ch of String(selector).trim()) {
    if (quote) { buf += ch; if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") { quote = ch; buf += ch; continue; }
    if (ch === '[' || ch === '(') depth += 1;
    if (ch === ']' || ch === ')') depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) && depth === 0) { if (buf) { out.push(buf); buf = ''; } continue; }
    buf += ch;
  }
  if (buf) out.push(buf);
  return out;
}

function matchesCompound(el, compound) {
  if (!el || el.nodeType !== 1) return false;
  let rest = String(compound).trim();
  if (!rest) return false;
  const tagMatch = rest.match(/^[a-zA-Z][\w-]*/);
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toLowerCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  while (rest.length) {
    if (rest[0] === '.') {
      const m = rest.match(/^\.([\w-]+)/);
      if (!m || !el.classList.contains(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '#') {
      const m = rest.match(/^#([\w-]+)/);
      if (!m || el.getAttribute('id') !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '[') {
      const end = rest.indexOf(']');
      if (end < 0) return false;
      const inner = rest.slice(1, end);
      const m = inner.match(/^([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?$/);
      if (!m) return false;
      const name = m[1];
      const expected = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4];
      if (expected === undefined) {
        if (!el.hasAttribute(name)) return false;
      } else if (el.getAttribute(name) !== expected) {
        return false;
      }
      rest = rest.slice(end + 1);
    } else if (rest.startsWith(':checked')) {
      if (!el.checked) return false;
      rest = rest.slice(':checked'.length);
    } else if (rest.startsWith(':disabled')) {
      if (!el.disabled) return false;
      rest = rest.slice(':disabled'.length);
    } else {
      return false;
    }
  }
  return true;
}

function matchesSelector(el, selector) {
  for (const group of splitTopLevel(selector, ',')) {
    const parts = splitCompounds(group);
    if (!parts.length) continue;
    if (!matchesCompound(el, parts[parts.length - 1])) continue;
    let cursor = el.parentNode;
    let ok = true;
    for (let i = parts.length - 2; i >= 0; i -= 1) {
      while (cursor && cursor.nodeType === 1 && !matchesCompound(cursor, parts[i])) cursor = cursor.parentNode;
      if (!cursor || cursor.nodeType !== 1) { ok = false; break; }
      cursor = cursor.parentNode;
    }
    if (ok) return true;
  }
  return false;
}

class MiniText {
  constructor(text, doc) {
    this.nodeType = 3;
    this.nodeName = '#text';
    this.ownerDocument = doc;
    this.parentNode = null;
    this._text = String(text);
  }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); }
}

class MiniEl {
  constructor(tag, doc) {
    this.nodeType = 1;
    this.nodeName = String(tag).toUpperCase();
    this.tagName = String(tag).toLowerCase();
    this.ownerDocument = doc;
    this.attributes = new Map();
    this.children = [];
    this.parentNode = null;
    this._listeners = new Map();
    this.style = {};
    this.checked = false;
    this.value = '';
    this._classList = {
      add: (...names) => {
        const set = new Set(String(this.getAttribute('class') || '').split(/\s+/).filter(Boolean));
        names.forEach((n) => { if (n) set.add(n); });
        this.setAttribute('class', Array.from(set).join(' '));
      },
      remove: (...names) => {
        const set = new Set(String(this.getAttribute('class') || '').split(/\s+/).filter(Boolean));
        names.forEach((n) => set.delete(n));
        this.setAttribute('class', Array.from(set).join(' '));
      },
      toggle: (name, force) => {
        const has = this.classList.contains(name);
        const next = force === undefined ? !has : Boolean(force);
        if (next) this.classList.add(name);
        else this.classList.remove(name);
        return next;
      },
      contains: (name) => String(this.getAttribute('class') || '').split(/\s+/).includes(name),
    };
    this.dataset = new Proxy(
      {},
      {
        get: (_, prop) => {
          const value = this.getAttribute('data-' + camelToKebab(String(prop)));
          return value === null ? undefined : value;
        },
        set: (_, prop, value) => {
          this.setAttribute('data-' + camelToKebab(String(prop)), value === undefined || value === null ? '' : String(value));
          return true;
        },
        deleteProperty: (_, prop) => { this.removeAttribute('data-' + camelToKebab(String(prop))); return true; },
      },
    );
  }
  get classList() { return this._classList; }
  get className() { return String(this.getAttribute('class') || ''); }
  set className(v) { this.setAttribute('class', String(v)); }
  get id() { return String(this.getAttribute('id') || ''); }
  set id(v) { this.setAttribute('id', String(v)); }
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(v) { if (v) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(v) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
  get type() { return String(this.getAttribute('type') || ''); }
  get href() { return String(this.getAttribute('href') || ''); }
  get childNodes() { return this.children; }
  get firstChild() { return this.children[0] || null; }
  get parentElement() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null; }
  get textContent() { return this.children.map((c) => c.textContent).join(''); }
  set textContent(v) {
    this.children.forEach((c) => { c.parentNode = null; });
    this.children = [];
    if (v !== undefined && v !== null && String(v) !== '') this.appendChild(new MiniText(String(v), this.ownerDocument));
  }
  setAttribute(name, value) {
    const key = String(name);
    const text = value === undefined || value === null ? '' : String(value);
    this.attributes.set(key, text);
    if (key === 'value') this.value = text;
    if (key === 'checked') this.checked = true;
  }
  getAttribute(name) {
    const key = String(name);
    return this.attributes.has(key) ? this.attributes.get(key) : null;
  }
  hasAttribute(name) { return this.attributes.has(String(name)); }
  removeAttribute(name) {
    const key = String(name);
    this.attributes.delete(key);
    if (key === 'checked') this.checked = false;
  }
  appendChild(node) {
    if (node.parentNode && node.parentNode.removeChild) node.parentNode.removeChild(node);
    node.parentNode = this;
    this.children.push(node);
    return node;
  }
  removeChild(node) {
    const i = this.children.indexOf(node);
    if (i >= 0) {
      this.children.splice(i, 1);
      node.parentNode = null;
    }
    return node;
  }
  insertBefore(node, ref) {
    if (node.parentNode && node.parentNode.removeChild) node.parentNode.removeChild(node);
    const i = ref ? this.children.indexOf(ref) : -1;
    node.parentNode = this;
    if (i < 0) this.children.push(node);
    else this.children.splice(i, 0, node);
    return node;
  }
  replaceWith(node) {
    if (!this.parentNode) return;
    const parent = this.parentNode;
    parent.insertBefore(node, this);
    parent.removeChild(this);
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  contains(node) {
    let cursor = node;
    while (cursor) { if (cursor === this) return true; cursor = cursor.parentNode; }
    return false;
  }
  descendants(includeSelf) {
    const out = [];
    const walk = (el) => {
      for (const child of el.children) {
        if (child.nodeType === 1) { out.push(child); walk(child); }
      }
    };
    if (includeSelf) out.push(this);
    walk(this);
    return out;
  }
  matches(selector) { return matchesSelector(this, selector); }
  closest(selector) {
    let cursor = this;
    while (cursor && cursor.nodeType === 1) {
      if (matchesSelector(cursor, selector)) return cursor;
      cursor = cursor.parentNode;
    }
    return null;
  }
  querySelectorAll(selector) {
    const all = this.descendants(false);
    return all.filter((el) => matchesSelector(el, selector));
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const list = this._listeners.get(type);
    if (!list) return;
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  }
  dispatchEvent(ev) {
    if (!ev.target) ev.target = this;
    let node = this;
    while (node) {
      ev.currentTarget = node;
      const list = node._listeners && node._listeners.get ? node._listeners.get(ev.type) : null;
      if (list) {
        for (const fn of list.slice()) {
          fn.call(node, ev);
          if (ev._stopNow) break;
        }
      }
      if (!ev.bubbles || ev.cancelBubble) break;
      node = node.parentNode;
    }
    return !ev.defaultPrevented;
  }
  click() {
    if (this.tagName === 'input' && this.type === 'checkbox') {
      if (this.disabled) return;
      this.checked = !this.checked;
      this.dispatchEvent(new MiniEvent('click', { bubbles: true }));
      this.dispatchEvent(new MiniEvent('change', { bubbles: true }));
      return;
    }
    return this.dispatchEvent(new MiniEvent('click', { bubbles: true }));
  }
  focus() {}
  blur() {}
}

class MiniDocument {
  constructor() {
    this._listeners = new Map();
    this.body = new MiniEl('body', this);
    this.documentElement = new MiniEl('html', this);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag) { return new MiniEl(tag, this); }
  createTextNode(text) { return new MiniText(text, this); }
  createDocumentFragment() { return new MiniEl('fragment', this); }
  querySelector(selector) { return this.body.querySelector(selector); }
  querySelectorAll(selector) { return this.body.querySelectorAll(selector); }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const list = this._listeners.get(type);
    if (!list) return;
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  }
  dispatchEvent(ev) {
    const list = this._listeners.get(ev.type);
    if (list) for (const fn of list.slice()) fn.call(this, ev);
    return !ev.defaultPrevented;
  }
}

const doc = new MiniDocument();
globalThis.document = doc;

/* ============================ 存储垫片 + 模块加载 ============================ */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const makeStore = (map) => ({
  getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
  setItem: (k, v) => { map.set(String(k), String(v)); },
  removeItem: (k) => { map.delete(String(k)); },
  clear: () => { map.clear(); },
  key: (i) => Array.from(map.keys())[i] ?? null,
  get length() { return map.size; },
});
globalThis.localStorage = makeStore(new Map());
globalThis.sessionStorage = makeStore(new Map());

const C = await imp('src/js/core/constants.js');
const api = await imp('src/js/api/mock-api.js');
const sortBar = await imp('src/js/components/sort-bar.js');
const productCard = await imp('src/js/components/product-card.js');
const filterPanel = await imp('src/js/components/filter-panel.js');
const header = await imp('src/js/components/header.js');
const home = await imp('src/js/pages/home.js');
api.setNetworkDelay(0, 0);

let passed = 0;
let assertCount = 0;
const failures = [];
// 统计实际执行的 assert 断言调用数（每个用例内可含多条 assert；验收口径：≥80 断言）
for (const method of ['ok', 'equal', 'deepEqual', 'notEqual', 'match', 'throws']) {
  const original = assert[method];
  if (typeof original !== 'function') continue;
  assert[method] = (...args) => {
    assertCount += 1;
    return original.apply(assert, args);
  };
}
let section = '';
const group = (name) => { section = name; console.log('\n── ' + name + ' ' + '─'.repeat(Math.max(0, 56 - name.length))); };
const it = (title, fn) => {
  try {
    fn();
    passed += 1;
    console.log('  ✓ ' + title);
  } catch (error) {
    failures.push({ section, title, message: error && error.message ? error.message : String(error) });
    console.log('  ✗ ' + title);
    console.log('      ' + String(error && error.message ? error.message : error).split('\n').join('\n      ').slice(0, 600));
  }
};
const itAsync = async (title, fn) => {
  try {
    await fn();
    passed += 1;
    console.log('  ✓ ' + title);
  } catch (error) {
    failures.push({ section, title, message: error && error.message ? error.message : String(error) });
    console.log('  ✗ ' + title);
    console.log('      ' + String(error && error.message ? error.message : error).split('\n').join('\n      ').slice(0, 600));
  }
};
const q = (root, sel) => root.querySelector(sel);
const qa = (root, sel) => root.querySelectorAll(sel);
const byAttr = (root, sel, attr, value) => qa(root, sel).find((n) => n.getAttribute(attr) === value) || null;

/* ============================ A. 数据层 ============================ */

const boot = api.bootstrap();
const seed = api.__seed;
let allProducts = [];

group('A. 分类新增 / 种子商品 / 卖点证据字段');
await itAsync('bootstrap 种子化：catalog=32、9 分类、旧 26 条全部保留', async () => {
  assert.equal(boot.seeded, true);
  assert.equal(boot.catalog, 32);
  const cats = (await api.getCategories()).data;
  assert.equal(cats.length, 9);
  const all = (await api.getProducts({})).data.list;
  assert.equal(all.length, 32);
  const ids = all.map((p) => p.id);
  for (const id of ['p-1001', 'p-1013', 'p-3001', 'p-3008', 'p-4001', 'p-4002', 'p-4003', 'p-4101', 'p-4102', 'p-4103']) {
    assert.ok(ids.includes(id), '缺少种子 ' + id);
  }
  assert.equal(new Set(ids).size, 32);
});
it('旧 7 分类 id / 名称 / order 保持不变，新增家用电器(order 8) 与工业设备(order 9)', () => {
  const cats = seed.SEED_CATEGORIES;
  assert.deepEqual(cats.slice(0, 7).map((c) => c.id), ['cat-fresh', 'cat-staple', 'cat-snack', 'cat-home', 'cat-digital', 'cat-sport', 'cat-industrial']);
  assert.deepEqual(cats.slice(0, 7).map((c) => c.order), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(cats[7].id, 'cat-appliance');
  assert.equal(cats[7].name, '家用电器');
  assert.equal(cats[7].order, 8);
  assert.equal(cats[8].id, 'cat-industrial-equipment');
  assert.equal(cats[8].name, '工业设备');
  assert.equal(cats[8].order, 9);
  assert.ok(cats[7].emoji && cats[7].desc && cats[8].emoji && cats[8].desc);
});
it('shopOfCategory 映射覆盖全部 9 分类，新增两类归属既有店铺实体（SHOPS 仍 4 个）', () => {
  assert.equal(C.SHOPS.length, 4);
  assert.equal(C.shopOfCategory('cat-appliance').id, 'shop-digital');
  assert.equal(C.shopOfCategory('cat-industrial-equipment').id, 'shop-market');
  assert.equal(C.shopOfCategory('cat-industrial').id, 'shop-market');
  for (const cat of seed.SEED_CATEGORIES) {
    assert.equal(Object.prototype.hasOwnProperty.call(C.SHOP_BY_CATEGORY, cat.id), true, cat.id);
    const shop = C.shopOfCategory(cat.id);
    assert.ok(shop && shop.id && shop.name && shop.desc);
  }
  assert.equal(C.shopOfCategory('cat-unknown').name, '囤货超市');
});
await itAsync('家用电器 3 件（p-4001…p-4003）/ 工业设备 3 件（p-4101…p-4103），工业品 cat-industrial 仍 8 件', async () => {
  const home1 = await api.getProducts({ categoryId: 'cat-appliance' });
  const home2 = await api.getProducts({ categoryId: 'cat-industrial-equipment' });
  const old = await api.getProducts({ categoryId: 'cat-industrial' });
  assert.deepEqual(home1.data.list.map((p) => p.id).sort(), ['p-4001', 'p-4002', 'p-4003']);
  assert.deepEqual(home2.data.list.map((p) => p.id).sort(), ['p-4101', 'p-4102', 'p-4103']);
  assert.equal(old.data.total, 8);
  allProducts = (await api.getProducts({})).data.list;
});
it('新增 6 商品字段齐全：价格整数分 / 划线价更高 / 3 档规格首项 delta=0 / 库存单位 / 5 句描述 / 国标三段', () => {
  for (const id of ['p-4001', 'p-4002', 'p-4003', 'p-4101', 'p-4102', 'p-4103']) {
    const p = allProducts.find((x) => x.id === id);
    assert.ok(p, id);
    assert.ok(p.title && p.subtitle && p.brand && p.unit && p.emoji);
    assert.ok(Number.isInteger(p.priceCents) && Number.isInteger(p.originPriceCents) && p.originPriceCents > p.priceCents, id + ' 价格');
    assert.ok(p.sales > 0 && p.stock > 0 && p.rating >= 90 && p.rating <= 100);
    assert.equal(p.dealId, null);
    assert.ok(Array.isArray(p.specs) && p.specs.length === 3 && p.specs[0].priceDeltaCents === 0, id + ' 规格');
    assert.equal(p.specLabel, '规格');
    assert.ok(Array.isArray(p.desc) && p.desc.length === 5 && p.desc.every((s) => s.length >= 14 && s.endsWith('。')), id + ' 描述');
    assert.ok(p.standards && p.standards.national && p.standards.quality && p.standards.extra, id + ' 国标');
    assert.ok(Array.isArray(p.params) && p.params.length >= 9 && p.params.every((r) => r.label && r.value));
    assert.ok(new Set(p.params.map((r) => r.group)).size === 4, id + ' 四分组参数');
    assert.equal(p.taxIncluded, true, id + ' 含税字段');
    assert.equal(typeof p.shopName, 'string');
    assert.ok(Array.isArray(p.keywords) && p.keywords.length >= 2 && p.keywords.length <= 8);
  }
});
it('卖点 + 证据结构：≥12 个商品带证据，类型仅 cert/report/test，label/code/issuer 可读；p-1005 花生油有压榨工艺认证 + 质检报告', () => {
  const withEvidence = allProducts.filter((p) => Array.isArray(p.sellingPoints) && p.sellingPoints.some((sp) => sp.evidence && sp.evidence.label));
  assert.ok(withEvidence.length >= 12, '带证据商品数=' + withEvidence.length);
  for (const p of withEvidence) {
    for (const sp of p.sellingPoints) {
      assert.ok(sp.text && sp.text.length >= 4, p.id + ' 卖点文本');
      const ev = sp.evidence;
      assert.ok(['cert', 'report', 'test'].includes(ev.type), p.id + ' 证据类型=' + ev.type);
      assert.ok(ev.label && ev.issuer && ev.issuedAt, p.id + ' 证据字段');
      assert.ok(typeof ev.code === 'string' && ev.code.length >= 5, p.id + ' 证据编号');
    }
  }
  const oil = allProducts.find((p) => p.id === 'p-1005');
  assert.ok(oil.sellingPoints[0].text.includes('物理压榨'));
  assert.equal(oil.sellingPoints[0].evidence.type, 'cert');
  assert.equal(oil.sellingPoints[0].evidence.label, '压榨工艺认证');
  assert.equal(oil.sellingPoints[0].evidence.code, 'ZY-2026-0117');
  assert.equal(oil.sellingPoints[1].evidence.type, 'report');
  assert.equal(oil.sellingPoints[1].evidence.label, '质检报告');
  assert.equal(oil.sellingPoints[1].evidence.code, 'QJ-2026-0452');
  const cherries = allProducts.find((p) => p.id === 'p-1001');
  assert.ok(cherries.sellingPoints.some((s) => s.text.includes('冷链')));
  const yogurt = allProducts.find((p) => p.id === 'p-1007');
  assert.ok(yogurt.sellingPoints.some((s) => s.text.includes('高蛋白')));
  const lamp = allProducts.find((p) => p.id === 'p-1017');
  assert.ok(lamp.sellingPoints.some((s) => s.evidence.label.includes('照度')));
  const steel = allProducts.find((p) => p.id === 'p-3001');
  assert.ok(steel.sellingPoints.some((s) => s.evidence.label.includes('力学性能')));
});
await itAsync('商详 / 加购 / 搜索 / 批次：p-4001 可开详情、登录后可加购、搜「空调」命中、批次合计=库存', async () => {
  const det = await api.getProduct('p-4001');
  assert.equal(det.ok, true);
  assert.equal(det.data.product.id, 'p-4001');
  assert.equal(det.data.skuGroups[0].options.length, 3);
  assert.ok(det.data.params.length >= 9);
  assert.ok((await api.searchProducts('空调')).data.items.some((i) => i.product.id === 'p-4001'));
  const batches = JSON.parse(localStorage.getItem('sxg:sale:batches') || '[]');
  assert.equal(batches.length, 78);
  for (const p of allProducts.filter((x) => /^p-4[01]/.test(x.id))) {
    const own = batches.filter((b) => b.productId === p.id);
    assert.equal(own.length, 3);
    assert.equal(own.reduce((s, b) => s + b.sellableQty, 0), p.stock, p.id + ' 批次守恒');
  }
  await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: true });
  const add = await api.addToCart({ productId: 'p-4001', specId: 's-1p5', qty: 1 });
  assert.equal(add.ok, true, JSON.stringify(add.error || {}));
  assert.equal(add.data.lines[0].productId, 'p-4001');
  assert.equal(add.data.lines[0].priceCents, 269900);
  await api.logout();
});
await itAsync('排序真值：price-asc 首件 p-1003 ¥12.90；price-desc 首件 p-4102 ¥26800；new 首件 p-4103', async () => {
  const asc = (await api.getProducts({ sort: 'price-asc' })).data.list;
  const desc = (await api.getProducts({ sort: 'price-desc' })).data.list;
  const newest = (await api.getProducts({ sort: 'new' })).data.list;
  assert.equal(asc[0].id, 'p-1003');
  assert.equal(asc[0].priceCents, 1290);
  assert.equal(desc[0].id, 'p-4102');
  assert.equal(desc[0].priceCents, 2680000);
  assert.equal(newest[0].id, 'p-4103');
  assert.ok(desc.every((p, i) => i === 0 || desc[i - 1].priceCents >= p.priceCents));
});

/* ============================ B. 排序合并单按钮 ============================ */

group('B. 价格排序合并单按钮：常量 / 状态机 / sort-bar 即时同步');
it('SORT_OPTIONS 4 项（default/sales/price[priceToggle]/new），旧 display 双价格项已合并', () => {
  assert.deepEqual(C.SORT_OPTIONS.map((o) => o.key), ['default', 'sales', 'price', 'new']);
  assert.equal(C.SORT_OPTIONS[2].priceToggle, true);
  assert.equal(C.SORT_OPTIONS[2].label, '价格');
  assert.deepEqual(C.SORT_LABELS, { default: '综合', sales: '销量', price: '价格', new: '新品' });
  assert.equal(C.SORT_OPTIONS.some((o) => o.key === 'price-asc' || o.key === 'price-desc'), false);
});
it('SEARCH_SORTS 3 项（relevance/price[priceToggle]/sales）', () => {
  assert.deepEqual(C.SEARCH_SORTS.map((o) => o.key), ['relevance', 'price', 'sales']);
  assert.equal(C.SEARCH_SORTS[1].priceToggle, true);
  assert.deepEqual(C.SEARCH_SORT_KEYS, ['relevance', 'price-asc', 'price-desc', 'sales']);
  assert.deepEqual(C.CATALOG_SORT_KEYS, ['default', 'sales', 'price-asc', 'price-desc', 'new']);
});
it('内部键兼容：isSortKey(price-asc/price-desc)=true、price 展示键非法、normalizeCatalogSort / normalizeSearchSort', () => {
  assert.equal(C.isSortKey('price-asc'), true);
  assert.equal(C.isSortKey('price-desc'), true);
  assert.equal(C.isSortKey('new'), true);
  assert.equal(C.isSortKey('price'), false);
  assert.equal(C.isSortKey('乱写'), false);
  assert.equal(C.normalizeCatalogSort('price-desc'), 'price-desc');
  assert.equal(C.normalizeCatalogSort('price-asc'), 'price-asc');
  assert.equal(C.normalizeCatalogSort('乱写'), 'default');
  assert.equal(C.normalizeSearchSort('price-desc'), 'price-desc');
  assert.equal(C.normalizeSearchSort('乱写'), 'relevance');
});
it('状态机：none→asc→desc→asc 循环；其他排序为 none；sortOptionKeyOf / sortArrowOf / nextPriceSort', () => {
  assert.equal(C.priceSortState('price-asc'), 'asc');
  assert.equal(C.priceSortState('price-desc'), 'desc');
  assert.equal(C.priceSortState('sales'), 'none');
  assert.equal(C.priceSortState('default'), 'none');
  assert.equal(C.nextPriceSort('default'), 'price-asc');
  assert.equal(C.nextPriceSort('sales'), 'price-asc');
  assert.equal(C.nextPriceSort('price-asc'), 'price-desc');
  assert.equal(C.nextPriceSort('price-desc'), 'price-asc');
  assert.equal(C.sortOptionKeyOf('price-asc', C.SORT_OPTIONS), 'price');
  assert.equal(C.sortOptionKeyOf('price-desc', C.SEARCH_SORTS, 'relevance'), 'price');
  assert.equal(C.sortOptionKeyOf('relevance', C.SEARCH_SORTS, 'relevance'), 'relevance');
  assert.equal(C.sortOptionKeyOf('乱写', C.SORT_OPTIONS), 'default');
  const priceOpt = C.SORT_OPTIONS[2];
  assert.equal(C.sortArrowOf(priceOpt, 'default'), '↕');
  assert.equal(C.sortArrowOf(priceOpt, 'price-asc'), '↑');
  assert.equal(C.sortArrowOf(priceOpt, 'price-desc'), '↓');
  assert.equal(C.sortArrowOf(C.SORT_OPTIONS[1], 'sales'), '');
});
it('sort-bar.render：4 个排序按钮 + 仅 1 个价格按钮；初始箭头 ↕、无 aria-sort、非 active；data-sort 兼容值 price-asc', () => {
  const selected = [];
  const node = sortBar.render({ options: C.SORT_OPTIONS, value: 'default', onSelect: (k) => selected.push(k) });
  const buttons = qa(node, '[data-action="sort"]');
  assert.equal(buttons.length, 4);
  assert.equal(qa(node, '[data-sort-key="price"]').length, 1);
  const price = q(node, '[data-sort-key="price"]');
  assert.equal(price.getAttribute('data-price-state'), 'none');
  assert.equal(price.getAttribute('data-sort'), 'price-asc');
  assert.equal(price.getAttribute('aria-pressed'), 'false');
  assert.equal(price.getAttribute('aria-sort'), null);
  assert.equal(price.classList.contains('is-active'), false);
  assert.equal(q(price, '[data-role="sort-arrow"]').textContent.trim(), '↕');
  assert.equal(price.textContent.replace(/\s+/g, ' ').trim(), '价格 ↕');
  assert.equal(q(node, '[data-sort="default"]').getAttribute('aria-pressed'), 'true');
  assert.equal(q(node, '[data-sort="price-desc"]'), null, '不再有独立的「价格 ↓」第二按钮');
  price.click();
  assert.deepEqual(selected, ['price-asc']);
});
it('sort-bar.update 即时同步：asc ↑ active aria-pressed=true aria-label 升序（无 aria-sort）→ desc ↓ → sales 清除为 ↕', () => {
  const selected = [];
  const node = sortBar.render({ options: C.SORT_OPTIONS, value: 'default', onSelect: (k) => selected.push(k) });
  const price = q(node, '[data-sort-key="price"]');
  sortBar.update(node, { value: 'price-asc', options: C.SORT_OPTIONS });
  assert.equal(node.getAttribute('data-value'), 'price-asc');
  assert.equal(price.getAttribute('data-price-state'), 'asc');
  assert.equal(price.getAttribute('data-sort'), 'price-asc');
  assert.equal(price.getAttribute('aria-sort'), null, 'F-06：普通 button 不得使用 aria-sort');
  assert.equal(price.getAttribute('aria-pressed'), 'true');
  assert.ok(price.getAttribute('aria-label').includes('升序') && price.getAttribute('aria-label').includes('点击切换为降序'));
  assert.equal(price.classList.contains('is-active'), true);
  assert.equal(q(price, '[data-role="sort-arrow"]').textContent.trim(), '↑');
  assert.equal(price.textContent.replace(/\s+/g, ' ').trim(), '价格 ↑');
  price.click();
  assert.deepEqual(selected, ['price-desc'], '已升序再点 → 下一次应为降序（闭包读取最新 data-value，不用旧的初始值）');
  sortBar.update(node, { value: 'price-desc', options: C.SORT_OPTIONS });
  assert.equal(price.getAttribute('data-price-state'), 'desc');
  assert.equal(price.getAttribute('data-sort'), 'price-desc');
  assert.equal(price.getAttribute('aria-sort'), null, 'F-06：普通 button 不得使用 aria-sort');
  assert.equal(price.getAttribute('aria-pressed'), 'true');
  assert.ok(price.getAttribute('aria-label').includes('降序') && price.getAttribute('aria-label').includes('点击切换为升序'));
  assert.equal(q(price, '[data-role="sort-arrow"]').textContent.trim(), '↓');
  price.click();
  assert.deepEqual(selected, ['price-desc', 'price-asc'], '已降序再点 → 升序');
  sortBar.update(node, { value: 'sales', options: C.SORT_OPTIONS });
  assert.equal(price.getAttribute('data-price-state'), 'none');
  assert.equal(price.getAttribute('data-sort'), 'price-asc');
  assert.equal(price.getAttribute('aria-sort'), null);
  assert.equal(price.getAttribute('aria-pressed'), 'false');
  assert.equal(price.classList.contains('is-active'), false);
  assert.equal(q(price, '[data-role="sort-arrow"]').textContent.trim(), '↕');
  assert.equal(q(node, '[data-sort="sales"]').classList.contains('is-active'), true);
  assert.equal(q(node, '[data-sort="sales"]').getAttribute('aria-pressed'), 'true');
});
it('搜索排序条：3 个按钮 + 1 个价格按钮；value=price-desc 初始即 ↓ / active / aria-label 降序（无 aria-sort）', () => {
  const node = sortBar.render({ options: C.SEARCH_SORTS, value: 'price-desc', label: '排序：' });
  assert.equal(qa(node, '[data-action="sort"]').length, 3);
  assert.equal(qa(node, '[data-sort-key="price"]').length, 1);
  const price = q(node, '[data-sort-key="price"]');
  assert.equal(price.getAttribute('data-price-state'), 'desc');
  assert.equal(price.getAttribute('aria-sort'), null);
  assert.equal(price.getAttribute('aria-pressed'), 'true');
  assert.ok(price.getAttribute('aria-label').includes('降序'));
  assert.equal(q(price, '[data-role="sort-arrow"]').textContent.trim(), '↓');
  assert.equal(q(node, '[data-sort="relevance"]').getAttribute('data-sort'), 'relevance');
});
it('sortProductsBy：price-asc / price-desc 单调、sales 降序、default 保持促销优先、非法回落 default', () => {
  const asc = C.sortProductsBy(allProducts, 'price-asc');
  const desc = C.sortProductsBy(allProducts, 'price-desc');
  assert.ok(asc.every((p, i) => i === 0 || asc[i - 1].priceCents <= p.priceCents));
  assert.ok(desc.every((p, i) => i === 0 || desc[i - 1].priceCents >= p.priceCents));
  assert.notEqual(asc[0].id, desc[0].id);
  const sales = C.sortProductsBy(allProducts, 'sales');
  assert.ok(sales.every((p, i) => i === 0 || sales[i - 1].sales >= p.sales));
  const fallback = C.sortProductsBy(allProducts, '乱写');
  const legacy = allProducts.slice().sort((a, b) => (a.dealId ? 0 : 1) - (b.dealId ? 0 : 1) || b.sales - a.sales);
  assert.deepEqual(fallback.map((p) => p.id), legacy.map((p) => p.id));
});

/* ============================ C. 商品卡 ============================ */

group('C. 商品卡：默认兼容 / 含税标签 / 首页形态（证据徽章 + 竖排双按钮）/ 事件与状态');
const sampleProduct = {
  id: 'p-demo', title: '演示商品 压榨花生油 5L', subtitle: '物理压榨，浓香不掺兑', priceCents: 11900, originPriceCents: 14900,
  sales: 1877, stock: 10, emoji: '🫒', categoryId: 'cat-staple', taxIncluded: true,
  sellingPoints: [
    { text: '物理压榨 · 一级压榨花生油', evidence: { type: 'cert', label: '压榨工艺认证', code: 'ZY-2026-0117', issuer: '山东省粮油行业协会（演示）', issuedAt: '2026-03-18' } },
    { text: '浓香不掺兑 · 无溶剂残留', evidence: { type: 'report', label: '质检报告', code: 'QJ-2026-0452', issuer: '省粮油质量检验检测中心（演示）', issuedAt: '2026-04-02' } },
  ],
};
it('旧调用默认形态兼容：无 product-card--home、无证据块（showEvidence 缺省 false）、无 taxIncluded 时不显示含税标签', () => {
  const legacy = productCard.render({ product: { ...sampleProduct, taxIncluded: undefined } });
  assert.equal(legacy.tagName, 'article');
  assert.equal(legacy.dataset.role, 'product-card');
  assert.equal(legacy.dataset.productId, 'p-demo');
  assert.equal(legacy.classList.contains('product-card'), true);
  assert.equal(legacy.classList.contains('product-card--home'), false);
  assert.ok(q(legacy, '.product-card__add[data-action="add-to-cart"]'));
  assert.ok(q(legacy, '[data-role="price-current"]'));
  assert.equal(q(legacy, '[data-role="evidence-list"]'), null, '默认卡不渲染卖点证据，保持分类页紧凑');
  assert.equal(q(legacy, '[data-role="tax-tag"]'), null, '缺 taxIncluded 不显示、不误称不含税');
  assert.equal(q(legacy, '[data-action="add-to-plan"]'), null);
});
it('含税标签兼容：taxIncluded=true → 含税；false → 不含税；默认卡与首页卡均生效', () => {
  assert.equal(productCard.taxLabelOf({ taxIncluded: true }), '含税');
  assert.equal(productCard.taxLabelOf({ taxIncluded: false }), '不含税');
  assert.equal(productCard.taxLabelOf({}), '');
  assert.equal(productCard.taxLabelOf(null), '');
  const incl = productCard.render({ product: sampleProduct });
  const tax1 = q(incl, '[data-role="tax-tag"]');
  assert.equal(tax1.textContent, '含税');
  assert.equal(tax1.getAttribute('data-tax-included'), 'true');
  assert.equal(tax1.classList.contains('product-card__tax--incl'), true);
  const excl = productCard.render({ product: { ...sampleProduct, taxIncluded: false } });
  const tax2 = q(excl, '[data-role="tax-tag"]');
  assert.equal(tax2.textContent, '不含税');
  assert.equal(tax2.getAttribute('data-tax-included'), 'false');
  assert.equal(tax2.classList.contains('product-card__tax--excl'), true);
  const homeCard = productCard.render({ product: { ...sampleProduct, taxIncluded: false }, variant: 'home' });
  assert.equal(q(homeCard, '[data-role="tax-tag"]').textContent, '不含税');
});
it('证据缩略图：内联 SVG data URI（cert/report/test 三色不同、含 <svg、缺省回落 report、无外链）', () => {
  const cert = productCard.evidenceThumbUri('cert');
  const report = productCard.evidenceThumbUri('report');
  const test = productCard.evidenceThumbUri('test');
  for (const uri of [cert, report, test]) {
    assert.ok(uri.startsWith('data:image/svg+xml,'));
    assert.ok(decodeURIComponent(uri.slice('data:image/svg+xml,'.length)).includes('<svg'));
    assert.equal(/https?:\/\//.test(decodeURIComponent(uri.slice('data:image/svg+xml,'.length)).replace(/http:\/\/www\.w3\.org\/2000\/svg/g, '')), false, '不得依赖外网资源');
  }
  assert.notEqual(cert, report);
  assert.notEqual(report, test);
  assert.equal(productCard.evidenceThumbUri('unknown'), report);
});
it('首页形态结构：product-card--home + 分类 data-category + 封面区 emoji/证物印章 + 卖点 + 2 个证据徽章（可读 label/code）', () => {
  const card = productCard.render({ product: sampleProduct, variant: 'home' });
  assert.equal(card.classList.contains('product-card--home'), true);
  assert.equal(card.getAttribute('data-variant'), 'home');
  assert.equal(card.getAttribute('data-category'), 'cat-staple');
  assert.equal(card.getAttribute('data-sold-out'), null);
  assert.ok(q(card, '.product-card__media-link'));
  assert.equal(q(card, '.product-card__media .product-card__emoji').textContent, '🫒');
  assert.ok(q(card, '[data-role="evidence-seal"]'));
  assert.equal(q(card, '[data-role="evidence-seal"]').textContent.replace(/\s+/g, ''), '凭证2');
  assert.equal(q(card, '[data-role="selling-point"]').textContent, '物理压榨 · 一级压榨花生油');
  assert.equal(q(card, '[data-role="selling-extra"]'), null, '首页卡只显示主卖点行（第二卖点信息由证据徽章承载）');
  const chips = qa(card, '[data-role="evidence-chip"]');
  assert.equal(chips.length, 2);
  assert.equal(chips[0].getAttribute('data-evidence-type'), 'cert');
  assert.equal(chips[0].getAttribute('data-evidence-code'), 'ZY-2026-0117');
  assert.equal(q(chips[0], '.evidence-chip__label').textContent, '压榨工艺认证');
  assert.equal(q(chips[0], '.evidence-chip__code').textContent, 'ZY-2026-0117');
  assert.ok(q(chips[0], '.evidence-chip__thumb').getAttribute('src').startsWith('data:image/svg+xml'));
  assert.ok(chips[0].getAttribute('title').includes('山东省粮油行业协会（演示）'));
  assert.equal(chips[1].getAttribute('data-evidence-type'), 'report');
  assert.equal(q(chips[1], '.evidence-chip__label').textContent, '质检报告');
  assert.equal(q(card, '[data-role="tax-tag"]').textContent, '含税');
  assert.equal(q(card, '[data-role="price-current"]').textContent, '¥119.00');
});
it('F-03 证据徽章可聚焦可点击：原生 button + popover 详情（证据名 / 机构 / 日期 / 编号 / 演示口径），Esc 与再点关闭', () => {
  const card = productCard.render({ product: sampleProduct, variant: 'home' });
  const chip = q(card, '[data-role="evidence-chip"]');
  assert.equal(chip.tagName, 'button', '证据徽章必须是原生 button 才能聚焦/点击/键盘操作');
  assert.equal(chip.getAttribute('type'), 'button');
  assert.equal(chip.getAttribute('aria-haspopup'), 'dialog');
  assert.equal(chip.getAttribute('aria-expanded'), 'false');
  assert.ok(chip.getAttribute('aria-label').includes('点击查看证据详情'));
  assert.ok(chip.getAttribute('aria-label').includes('签发 2026-03-18'));
  const popId = chip.getAttribute('popovertarget');
  assert.ok(popId && popId.startsWith('evidence-pop-'));
  assert.equal(chip.getAttribute('aria-controls'), popId);
  const pop = q(card, '#' + popId);
  assert.ok(pop, 'popover 详情节点存在');
  assert.equal(pop.getAttribute('data-role'), 'evidence-pop');
  assert.equal(pop.getAttribute('popover'), 'manual', '手动 popover：自管开关，保证「再点关闭」与 Esc / 点外关闭');
  assert.equal(pop.getAttribute('role'), 'dialog');
  const text = pop.textContent.replace(/\s+/g, ' ');
  for (const needle of ['压榨工艺认证', '演示凭证', '编号', 'ZY-2026-0117', '山东省粮油行业协会（演示）', '签发 2026-03-18', '物理压榨', '演示口径', '不代表真实认证或检测结果']) {
    assert.ok(text.includes(needle), 'popover 缺少可读信息：' + needle);
  }
  assert.ok(q(pop, '[data-action="close-evidence"]'), '关闭按钮存在');
  // MiniDOM 无 Popover API → 走 data-fallback-open 兜底：点开 → 再点关闭；Esc 关闭；不冒泡到卡片外层
  let bubbled = 0;
  const wrap = doc.createElement('div');
  wrap.addEventListener('click', () => { bubbled += 1; });
  wrap.appendChild(card);
  chip.click();
  assert.equal(chip.getAttribute('aria-expanded'), 'true');
  assert.equal(pop.getAttribute('data-fallback-open'), 'true');
  assert.equal(bubbled, 0, '点击证据徽章不冒泡触发卡片外层');
  chip.click();
  assert.equal(chip.getAttribute('aria-expanded'), 'false');
  assert.equal(pop.hasAttribute('data-fallback-open'), false, '再点一次关闭');
  chip.click();
  assert.equal(pop.getAttribute('data-fallback-open'), 'true');
  chip.dispatchEvent(Object.assign(new MiniEvent('keydown', { bubbles: true }), { key: 'Escape' }));
  assert.equal(pop.hasAttribute('data-fallback-open'), false, 'Esc 关闭证据详情');
  assert.equal(chip.getAttribute('aria-expanded'), 'false');
  const card2 = productCard.render({ product: sampleProduct, variant: 'home' });
  const chip2 = q(card2, '[data-role="evidence-chip"]');
  assert.notEqual(chip2.getAttribute('povertarget') || chip2.getAttribute('popovertarget'), popId, '每个证据徽章 popover id 唯一');
  const oil = productCard.render({ product: allProducts.find((p) => p.id === 'p-1005'), variant: 'home' });
  const oilPopText = qa(oil, '[data-role="evidence-pop"]').map((n) => n.textContent.replace(/\s+/g, ' ')).join(' | ');
  for (const needle of ['压榨工艺认证', 'ZY-2026-0117', '山东省粮油行业协会（演示）', '2026-03-18', '质检报告', 'QJ-2026-0452', '省粮油质量检验检测中心（演示）', '2026-04-02', '演示口径']) {
    assert.ok(oilPopText.includes(needle), '花生油证据 popover 缺少：' + needle);
  }
});
it('F-01 纯提示 Toast 穿透指针：.toast pointer-events:none，仅 .toast__action 可点（responsive 无覆盖）', () => {
  const comp = readFileSync(path.join(ROOT, 'src/styles/components.css'), 'utf8');
  const resp = readFileSync(path.join(ROOT, 'src/styles/responsive.css'), 'utf8');
  const toastBlock = (comp.match(/\.toast\s*\{[^}]*\}/) || [''])[0];
  const actionBlock = (comp.match(/\.toast__action\s*\{[^}]*\}/) || [''])[0];
  assert.ok(toastBlock.includes('pointer-events: none'), '.toast 必须 pointer-events:none');
  assert.equal(/\.toast\s*\{[^}]*pointer-events:\s*auto/.test(comp), false, '.toast 不得恢复 pointer-events:auto');
  assert.ok(actionBlock.includes('pointer-events: auto'), '.toast__action 保持可点');
  assert.ok(actionBlock.includes('min-height: var(--tap-min)'), 'Toast 操作按钮触控高度 ≥44px');
  assert.equal(/\.toast[^{]*\{[^}]*pointer-events:\s*auto/.test(resp), false, 'responsive.css 不得把 toast 改回 auto');
});
it('F-05 触控尺寸：证据徽章 / 筛选「全部」/ 已选国标 chip / 证据关闭按钮 真实高度 ≥44px（CSS 检查）', () => {
  const homeCss = readFileSync(path.join(ROOT, 'src/styles/pages-home.css'), 'utf8');
  const compCss = readFileSync(path.join(ROOT, 'src/styles/components.css'), 'utf8');
  const evidenceBlock = (homeCss.match(/\.evidence-chip\s*\{[^}]*\}/) || [''])[0];
  assert.ok(evidenceBlock.includes('min-height: var(--tap-min)'), '.evidence-chip ≥44px');
  const popClose = (homeCss.match(/\.evidence-pop__close\s*\{[^}]*\}/) || [''])[0];
  assert.ok(popClose.includes('width: 44px') && popClose.includes('height: 44px'), '证据详情关闭按钮 44×44');
  const allBlock = (compCss.match(/\.std-filter__all\s*\{[^}]*\}/) || [''])[0];
  assert.ok(allBlock.includes('min-height: var(--tap-min)'), '国标「全部」chip ≥44px');
  const selectedBlock = (compCss.match(/\.std-selected__chip\s*\{[^}]*\}/) || [''])[0];
  assert.ok(selectedBlock.includes('min-height: var(--tap-min)'), '已选国标 chip ≥44px');
});
it('F-04 移动分类可发现性：首页含横滑提示节点，新分类在窄屏排在「全部」之后（源码顺序策略）', () => {
  const hint = q(home.render({ query: {} }), '[data-role="home-cats-hint"]');
  assert.ok(hint, '分类导航含滑动提示');
  assert.ok(hint.textContent.includes('左右滑动'));
  const homeSrc = readFileSync(path.join(ROOT, 'src/js/pages/home.js'), 'utf8');
  assert.ok(homeSrc.includes("const newIds = ['cat-appliance', 'cat-industrial-equipment']"), '窄屏优先展示新增两类');
  const homeCss = readFileSync(path.join(ROOT, 'src/styles/pages-home.css'), 'utf8');
  assert.ok(homeCss.includes('mask-image: linear-gradient(to right'), '横滑轨道右缘渐隐提示');
});
it('首页形态操作区：右侧竖排两按钮「定期」(add-to-plan) 在上、「加购」(add-to-cart) 在下；保留旧钩子类', () => {
  const card = productCard.render({ product: sampleProduct, variant: 'home' });
  const actions = q(card, '[data-role="card-actions"]');
  assert.ok(actions);
  const kids = actions.children.filter((n) => n.nodeType === 1);
  assert.deepEqual(kids.map((n) => n.getAttribute('data-action')), ['add-to-plan', 'add-to-cart']);
  assert.deepEqual(kids.map((n) => n.textContent.trim()), ['定期', '加购']);
  assert.equal(kids[0].getAttribute('data-role'), 'card-plan');
  assert.equal(kids[1].getAttribute('data-role'), 'card-add');
  assert.equal(kids[1].classList.contains('product-card__action--add'), true);
  assert.ok(kids[1].getAttribute('aria-label').includes('加入购物车'));
  assert.ok(kids[0].getAttribute('aria-label').includes('定期采购'));
  assert.equal(card.getAttribute('data-sold-out'), null);
  assert.equal(q(card, '.product-card__add'), null, '首页形态改用竖排文字按钮而非旧悬浮圆钮');
});
it('首页形态：无卖点无证据时回落副标题、不渲染空证据区；含税缺字段不渲染', () => {
  const plain = { id: 'p-plain', title: '普通商品', subtitle: '平平无奇的副标题', priceCents: 1990, originPriceCents: 2990, sales: 5, stock: 3, emoji: '📦', categoryId: 'cat-home', specs: [{ id: 's1', label: '默认', priceDeltaCents: 0 }] };
  const card = productCard.render({ product: plain, variant: 'home' });
  assert.equal(q(card, '[data-role="selling-point"]').textContent, '平平无奇的副标题');
  assert.equal(q(card, '[data-role="evidence-list"]'), null);
  assert.equal(q(card, '[data-role="evidence-seal"]'), null);
  assert.equal(q(card, '[data-role="tax-tag"]'), null);
  assert.equal(q(card, '[data-role="price-current"]').textContent, '¥19.90');
  const cover = productCard.render({ product: { ...plain, images: ['data:image/png;base64,AAAA'] }, variant: 'home' });
  assert.ok(q(cover, '.product-card__cover'));
  assert.equal(q(cover, '.product-card__cover').getAttribute('src'), 'data:image/png;base64,AAAA');
  assert.equal(q(cover, '.product-card__emoji'), null);
});
it('事件：定期 / 加购回调收到 product 且 preventDefault + stopPropagation（不触发卡片跳转、不冒泡到外层）', () => {
  const calls = [];
  const wrapper = doc.createElement('div');
  wrapper.addEventListener('click', () => calls.push('wrapper'));
  const card = productCard.render({
    product: sampleProduct, variant: 'home',
    onAdd: (p, ev) => calls.push('add:' + p.id + ':' + ev.defaultPrevented),
    onPlan: (p, ev) => calls.push('plan:' + p.id + ':' + ev.defaultPrevented),
    onOpen: (id) => calls.push('open:' + id),
  });
  wrapper.appendChild(card);
  q(card, '[data-role="card-add"]').click();
  q(card, '[data-role="card-plan"]').click();
  assert.deepEqual(calls, ['add:p-demo:true', 'plan:p-demo:true'], '按钮回调执行、默认行为已阻止；stopPropagation 使 wrapper 未收到冒泡；未触发 onOpen');
  q(card, '.product-card__title-link').click();
  assert.deepEqual(calls.slice(2), ['open:p-demo', 'wrapper']);
  q(card, '.product-card__media-link').click();
  assert.equal(calls[calls.length - 2], 'open:p-demo', '点击封面同样走 onOpen');
  const plain = productCard.render({ product: sampleProduct, variant: 'home' });
  assert.equal(q(plain, '.product-card__title-link').click(), true, '未传 onOpen 时不拦截默认链接跳转');
});
it('售罄 / 未发售状态：加购按钮 disabled + 文案切换 + 点击不触发 onAdd；sale.mode=sold-out 与 stock=0 均识别', () => {
  let added = 0;
  let planned = 0;
  const h0 = productCard.render({ product: { ...sampleProduct, stock: 0 }, variant: 'home', onAdd: () => { added += 1; }, onPlan: () => { planned += 1; } });
  assert.equal(h0.getAttribute('data-sold-out'), 'true');
  const add0 = q(h0, '[data-role="card-add"]');
  assert.equal(add0.disabled, true);
  assert.equal(add0.textContent.trim(), '已售罄');
  assert.equal(add0.getAttribute('aria-disabled'), 'true');
  assert.equal(q(h0, '[data-role="card-plan"]').disabled, true);
  assert.equal(q(h0, '[data-role="card-state"]').textContent, '已售罄');
  add0.click();
  q(h0, '[data-role="card-plan"]').click();
  assert.equal(added + planned, 0, '禁用态不触发回调');
  const h1 = productCard.render({ product: { ...sampleProduct, stock: 5, sale: { mode: 'sold-out', remaining: 0, hasBatches: true } }, variant: 'home', onAdd: () => { added += 1; } });
  assert.equal(h1.getAttribute('data-sold-out'), 'true');
  const h2 = productCard.render({ product: { ...sampleProduct, onSale: false }, variant: 'home' });
  assert.equal(h2.getAttribute('data-coming-soon'), 'true');
  assert.equal(q(h2, '[data-role="card-add"]').textContent.trim(), '未发售');
  assert.equal(q(h2, '[data-role="card-add"]').disabled, true);
  const h3 = productCard.render({ product: { ...sampleProduct, listing: 'on-sale', sale: { mode: 'batch', remaining: 10, hasBatches: true } }, variant: 'home' });
  assert.equal(h3.getAttribute('data-sold-out'), null);
  assert.equal(q(h3, '[data-role="card-add"]').disabled, false);
  const legacyOut = productCard.render({ product: { ...sampleProduct, stock: 0 } });
  assert.equal(q(legacyOut, '[data-action="add-to-cart"]').disabled, true);
});
it('空商品 / 骨架卡：无 product → product-card--empty；renderSkeleton 带 skeleton 类', () => {
  assert.equal(productCard.render({}).classList.contains('product-card--empty'), true);
  const sk = productCard.renderSkeleton();
  assert.equal(sk.classList.contains('product-card--skeleton'), true);
  assert.ok(qa(sk, '.skeleton').length >= 3);
});

/* ============================ D. 首页 render 结构 ============================ */

group('D. 首页 render 结构（商品浏览主区 + 次级发现区）');
const homeNode = home.render({ query: {} });
it('首页根：.home[data-mode="browse"]（不再使用旧的 search-engine 极简模式）', () => {
  assert.equal(homeNode.classList.contains('home'), true);
  assert.equal(homeNode.dataset.mode, 'browse');
  assert.equal(homeNode.dataset.sort, 'default');
  assert.equal(homeNode.querySelectorAll('[data-role="home-browse"]').length, 1);
});
it('紧凑 hero：品牌 h1 + 首页搜索框（home-search）保留在最上方', () => {
  const hero = q(homeNode, '[data-role="home-hero"]');
  assert.ok(hero);
  assert.ok(q(hero, '[data-role="home-brand"]'));
  assert.ok(q(hero, 'h1.home-brand'));
  const form = q(hero, '[data-role="home-search"]');
  assert.ok(form);
  assert.ok(q(form, 'input[data-field="searchKeyword"]'));
  assert.equal(hero.children.map((c) => c.nodeType === 1 && c.className).join('|').includes('home-hero__brandbar'), true);
  assert.equal(q(hero, '[data-role="hot-keywords"]'), null, '热词已下移到次级发现区，不占首屏');
  assert.equal(q(hero, '[data-role="rank-search"]'), null, '榜单已下移为次级');
});
it('主区顺序：分类导航 → 工具条（排序条 + 筛选入口）→ 已选 chips → 商品网格', () => {
  const browse = q(homeNode, '[data-role="home-browse"]');
  assert.ok(browse);
  const roles = browse.children.filter((n) => n.nodeType === 1).map((n) => n.getAttribute('data-role') || n.getAttribute('class'));
  const iCats = roles.findIndex((x) => x === 'home-categories');
  const iActive = roles.findIndex((x) => x === 'home-active-filters');
  const iGrid = roles.findIndex((x) => x === 'home-product-grid');
  assert.ok(iCats >= 0 && iActive > iCats && iGrid > iActive, JSON.stringify(roles));
  const toolbar = q(browse, '.home-toolbar');
  assert.ok(toolbar);
  assert.ok(q(browse, '[data-role="home-categories"]'));
  assert.ok(q(browse, '[data-role="home-category-pills"]'));
  assert.ok(q(browse, '[data-role="home-sortbar-host"]'));
  assert.ok(q(browse, '[data-action="open-home-filter"]'));
  assert.ok(q(browse, '[data-role="home-product-grid"]'));
  assert.ok(q(browse, '[data-role="home-active-filters"]'));
  assert.ok(q(browse, '[data-role="home-empty"]'));
  assert.ok(q(browse, '[data-role="home-more"]'));
  assert.equal(toolbar.contains(q(browse, '[data-role="home-sortbar-host"]')), true, '排序条挂载点位于工具条内');
  const toolbarPos = browse.children.indexOf(toolbar);
  assert.ok(toolbarPos < browse.children.indexOf(q(browse, '[data-role="home-product-grid"]')));
});
it('分类导航初始含「全部」chip 与 data-action=pick-home-category；含去分类页链接', () => {
  const pills = q(homeNode, '[data-role="home-category-pills"]');
  const all = byAttr(pills, 'button', 'data-action', 'pick-home-category');
  assert.ok(all);
  assert.equal(all.getAttribute('data-category-id'), '');
  assert.equal(all.classList.contains('is-active'), true);
  assert.ok(all.textContent.includes('全部'));
  const link = q(homeNode, '[data-role="home-go-categories"]');
  assert.ok(link);
  assert.equal(link.getAttribute('href'), '#/category');
});
it('商品网格初始渲染 8 个骨架卡（加载态），不是空白或 0 商品区', () => {
  const grid = q(homeNode, '[data-role="home-product-grid"]');
  assert.equal(grid.children.length, 8);
  assert.ok(grid.children.every((n) => n.classList.contains('product-card--skeleton')));
});
it('次级发现区：热词 / 历史 / 搜索榜 / 成交榜全部保留，且位于商品浏览主区之后', () => {
  const discover = q(homeNode, '[data-role="home-discover"]');
  assert.ok(discover);
  assert.ok(q(discover, '[data-role="hot-keywords"]'));
  assert.ok(q(discover, '[data-role="search-history"]'));
  assert.ok(q(discover, '[data-role="rank-search"]'));
  assert.ok(q(discover, '[data-role="rank-deal"]'));
  const kids = homeNode.children.filter((n) => n.nodeType === 1);
  const iHero = kids.findIndex((n) => n.getAttribute('data-role') === 'home-hero');
  const iBrowse = kids.findIndex((n) => n.getAttribute('data-role') === 'home-browse');
  const iDiscover = kids.findIndex((n) => n.getAttribute('data-role') === 'home-discover');
  assert.ok(iHero === 0 && iBrowse === 1 && iDiscover === 2, [iHero, iBrowse, iDiscover].join(','));
  assert.ok(q(discover, '[data-role="hot-keywords"] .chip-row__scroll').children.length >= 6, '热词 chips 保留');
});
it('筛选抽屉宿主与遮罩常驻 DOM（共用 filter-panel 的 sheet 形态），关闭态默认无 filter-panel', () => {
  assert.ok(q(homeNode, '[data-role="home-filter-host"]'));
  assert.ok(q(homeNode, '[data-role="filter-scrim"]'));
  assert.equal(q(homeNode, '[data-role="filter-panel"]'), null, '面板由 mount 按数据构建');
});
it('首页 render 读取 URL query：sort=price-desc / cat=cat-appliance 写入根 dataset；非法 sort 回落 default', () => {
  const n1 = home.render({ query: { sort: 'price-desc', cat: 'cat-appliance' } });
  assert.equal(n1.dataset.sort, 'price-desc');
  assert.equal(n1.dataset.category, 'cat-appliance');
  const n2 = home.render({ query: { sort: '乱写' } });
  assert.equal(n2.dataset.sort, 'default');
  assert.equal(q(n2, '.home-toolbar__count').textContent, '加载中…');
});

/* ============================ E. 国标二级界面 ============================ */

group('E. 国标二级界面：标准族映射 / 分组 / 过滤 OR / 面板交互 / 已选 chips');
it('标准族映射稳定可解释：GB→gb、GB/T→gb-t、GB/Z→gb-z、SB/T·QB/T·NY/T·JB/T·HJ→industry、其他→other', () => {
  assert.deepEqual(filterPanel.STANDARD_FAMILIES.map((f) => f.id), ['gb', 'gb-t', 'gb-z', 'industry', 'other']);
  assert.equal(filterPanel.standardFamilyOf('GB 21455-2019'), 'gb');
  assert.equal(filterPanel.standardFamilyOf('GB 2762'), 'gb');
  assert.equal(filterPanel.standardFamilyOf('GB/T 20808'), 'gb-t');
  assert.equal(filterPanel.standardFamilyOf('GB/T 19266（含 2008 / 2024 版）'), 'gb-t');
  assert.equal(filterPanel.standardFamilyOf('gb/t 9473-2017'), 'gb-t');
  assert.equal(filterPanel.standardFamilyOf('GB/Z 123-2020'), 'gb-z');
  assert.equal(filterPanel.standardFamilyOf('SB/T 10379'), 'industry');
  assert.equal(filterPanel.standardFamilyOf('QB/T 1000'), 'industry');
  assert.equal(filterPanel.standardFamilyOf('NY/T 123'), 'industry');
  assert.equal(filterPanel.standardFamilyOf('JB/T 6430-2014'), 'industry');
  assert.equal(filterPanel.standardFamilyOf('HJ 123'), 'industry');
  assert.equal(filterPanel.standardFamilyOf('ISO 9001'), 'other');
  assert.equal(filterPanel.standardFamilyOf(''), 'other');
  assert.equal(filterPanel.standardFamilyOf(null), 'other');
});
it('groupStandards：只输出非空组、顺序 gb→gb-t→gb-z→industry→other、组内保持原顺序、支持字符串与对象项', () => {
  const groups = filterPanel.groupStandards(['GB/T 20808', 'GB 21455-2019', 'JB/T 6430-2014', 'GB 2762', { value: 'GB/Z 1', label: 'GB/Z 1' }, 'ISO 1']);
  assert.deepEqual(groups.map((g) => g.id), ['gb', 'gb-t', 'gb-z', 'industry', 'other']);
  assert.deepEqual(groups[0].values.map((v) => v.value), ['GB 21455-2019', 'GB 2762'], '组内保持输入顺序');
  assert.deepEqual(groups[1].values.map((v) => v.value), ['GB/T 20808']);
  assert.equal(groups[2].values[0].value, 'GB/Z 1');
  assert.deepEqual(groups[3].values.map((v) => v.value), ['JB/T 6430-2014']);
  assert.deepEqual(groups[4].values.map((v) => v.value), ['ISO 1']);
  const onlyGbt = filterPanel.groupStandards(['GB/T 19266', 'GB/T 20808']);
  assert.deepEqual(onlyGbt.map((g) => g.id), ['gb-t'], '空组不显示');
  assert.ok(onlyGbt[0].label.includes('GB/T'));
  assert.deepEqual(filterPanel.groupStandards([]), []);
});
await itAsync('真实 facet 分组：全部 32 商品的标准号全部归入 3 个非空族（gb / gb-t / industry），页面默认不出现 38 个国标 checkbox', async () => {
  const base = await api.getProducts({});
  const facets = base.data.facets;
  const standards = facets.standards.values;
  assert.ok(standards.length >= 30, '国标 facet 数=' + standards.length);
  const groups = filterPanel.groupStandards(standards);
  assert.deepEqual(groups.map((g) => g.id), ['gb', 'gb-t', 'industry']);
  assert.equal(groups.reduce((sum, g) => sum + g.values.length, 0), standards.length);
  assert.ok(groups.every((g) => g.values.length > 0));
  const appliance = await api.getProducts({ categoryId: 'cat-appliance' });
  const appGroups = filterPanel.groupStandards(appliance.data.facets.standards.values);
  assert.ok(appGroups.length >= 1 && appGroups.every((g) => g.values.length > 0));
  const appValues = appGroups.flatMap((g) => g.values.map((v) => v.value));
  assert.ok(appValues.includes('GB 21455-2019') && appValues.includes('GB 4706.1-2005') && appValues.includes('GB/T 9061-2006') === false);
  assert.deepEqual(appGroups.map((g) => g.id), ['gb'], '家用电器三件套的标准均为 GB 强制标准 → 只显示 gb 组');
});
it('原国标 OR 筛选不变：单选 GB/T 20808 → p-1010；单选 GB 21455-2019 → p-4001；两选 OR → 2 件', () => {
  const one = C.filterProducts(allProducts, { standards: ['GB/T 20808'] });
  assert.deepEqual(one.map((p) => p.id), ['p-1010']);
  const two = C.filterProducts(allProducts, { standards: ['GB 21455-2019'] });
  assert.deepEqual(two.map((p) => p.id), ['p-4001']);
  const both = C.filterProducts(allProducts, { standards: ['GB/T 20808', 'GB 21455-2019'] });
  assert.deepEqual(both.map((p) => p.id).sort(), ['p-1010', 'p-4001']);
  assert.equal(C.filterProducts(allProducts, { standards: ['GB 99999'] }).length, 0);
});
it('URL 回放：std 数组 ↔ filterValueToQuery / filterValueFromQuery 往返一致，normalizeStandardNumber 规范化', () => {
  const value = C.normalizeFilterValue({ standards: ['GB/T 20808', 'GB 21455-2019'] });
  const query = C.filterValueToQuery(value);
  assert.deepEqual(query.std, ['GB/T 20808', 'GB 21455-2019']);
  assert.deepEqual(C.filterValueFromQuery(query), value);
  assert.deepEqual(C.filterValueFromQuery({ std: 'gb/t 20808' }).standards, ['GB/T 20808']);
  assert.deepEqual(C.filterValueToQuery(C.emptyFilterValue()), {});
});
it('composeFacetSections：默认 consumer 需先选大类；首页参数 alwaysLevel2 + standardsFirst → Level 2 可见且国标置顶', async () => {
  const { computeFacets } = await import(pathToFileURL(path.join(ROOT, 'src/js/core/constants.js')).href);
  void computeFacets;
  const facets = (await api.getProducts({})).data.facets;
  const plain = filterPanel.composeFacetSections(facets, { identity: 'consumer', categoryId: '' });
  assert.equal(plain.level2Visible, false);
  const business = filterPanel.composeFacetSections(facets, { identity: 'business', categoryId: 'cat-staple' });
  assert.equal(business.level2Visible, true);
  assert.equal(business.primary[0].kind, 'standards', '企业身份国标置顶（沿用原行为）');
  const homeMode = filterPanel.composeFacetSections(facets, { identity: 'consumer', categoryId: '', alwaysLevel2: true, standardsFirst: true });
  assert.equal(homeMode.level2Visible, true, '首页全部商品也可展开二级 facet');
  assert.equal(homeMode.primary[0].kind, 'standards', '首页筛选抽屉国标置顶');
  assert.equal(homeMode.identity, 'consumer', '仅影响编排，不篡改真实身份');
});
it('filter-panel 渲染（首页同款 sheet）：默认只显示一级标准族，不渲染任何二级国标 checkbox；已选 0 / 全部', async () => {
  const facets = (await api.getProducts({})).data.facets;
  const events = [];
  const panel = filterPanel.render({
    facets, value: {}, mode: 'sheet', resultCount: 32, categories: seed.SEED_CATEGORIES, categoryId: '', identity: 'consumer',
    showAllFacets: true, standardsFirst: true, onChange: (v, meta) => events.push({ v, meta }), onApply: () => {},
  });
  doc.body.appendChild(panel);
  const std = q(panel, '[data-role="standard-filter"]');
  assert.ok(q(panel, '[data-facet-group="standard"]'));
  assert.ok(std);
  assert.equal(std.getAttribute('data-level'), 'root');
  const groups = qa(std, '[data-action="std-open"]');
  assert.deepEqual(groups.map((g) => g.getAttribute('data-std-family')), ['gb', 'gb-t', 'industry']);
  assert.ok(groups.every((g) => g.getAttribute('aria-expanded') === 'false'));
  assert.equal(qa(std, 'input[data-action="filter-standard"]').length, 0, '默认不平铺任何二级国标号');
  assert.equal(q(std, '[data-role="std-selected-count"]').textContent, '已选 0');
  assert.equal(q(std, '[data-action="std-clear"]').textContent, '全部');
  assert.equal(q(std, '[data-action="std-clear"]').classList.contains('is-active'), true);
  assert.equal(q(panel, '[data-role="filter-apply"]').hasAttribute('hidden'), false, 'sheet 形态显示应用按钮');
  panel.remove();
});
it('二级交互：点 GB/T 族 → 只渲染该族 chips → 选 GB/T 20808 → 已选 1 + chip → 返回一级保留 → 再选 GB 21455-2019 → 已选 2', async () => {
  const facets = (await api.getProducts({})).data.facets;
  const events = [];
  const panel = filterPanel.render({
    facets, value: {}, mode: 'sheet', resultCount: 32, categories: seed.SEED_CATEGORIES, categoryId: '', identity: 'consumer',
    showAllFacets: true, standardsFirst: true, onChange: (v, meta) => events.push({ v, meta }), onApply: () => {},
  });
  doc.body.appendChild(panel);
  const std = q(panel, '[data-role="standard-filter"]');
  // 进入 GB/T 推荐标准
  byAttr(std, '[data-action="std-open"]', 'data-std-family', 'gb-t').click();
  assert.equal(std.getAttribute('data-level'), 'family');
  assert.equal(q(std, '[data-role="std-groups"]').hidden, true);
  assert.equal(q(std, '[data-role="std-family"]').hidden, false);
  assert.equal(q(std, '[data-role="std-family-title"]').textContent, 'GB/T 推荐标准');
  assert.equal(q(std, '[data-role="std-family-meta"]').textContent, '本组已选 0 / 22 项');
  const gbtInputs = qa(std, 'input[data-action="filter-standard"]');
  assert.equal(gbtInputs.length, 22, '只渲染当前族；总国标 38 个不平铺');
  assert.ok(gbtInputs.every((i) => i.getAttribute('data-standard').startsWith('GB/T ')));
  assert.ok(q(std, '[data-action="std-back"]'));
  // 勾选 GB/T 20808
  const i1 = byAttr(std, 'input[data-action="filter-standard"]', 'data-standard', 'GB/T 20808');
  assert.ok(i1);
  i1.click();
  assert.equal(events.length, 1, '一次勾选只 emit 一次');
  assert.deepEqual(events[0].v.standards, ['GB/T 20808']);
  assert.equal(events[0].meta.source, 'standard');
  assert.equal(events[0].meta.mode, 'sheet');
  assert.equal(q(std, '[data-role="std-selected-count"]').textContent, '已选 1');
  assert.equal(q(std, '[data-role="std-family-meta"]').textContent, '本组已选 1 / 22 项');
  let chips = qa(std, '[data-role="std-selected"] [data-action="std-remove"]');
  assert.equal(chips.length, 1);
  assert.equal(chips[0].getAttribute('data-standard'), 'GB/T 20808');
  assert.equal(i1.closest('.std-option').classList.contains('is-selected'), true);
  // 返回一级：已选保留
  q(std, '[data-action="std-back"]').click();
  assert.equal(std.getAttribute('data-level'), 'root');
  assert.equal(q(std, '[data-role="std-groups"]').hidden, false);
  assert.equal(q(std, '[data-role="std-family"]').hidden, true);
  assert.equal(qa(std, 'input[data-action="filter-standard"]').length, 0, '返回一级后移除二级 checkbox DOM');
  assert.equal(q(std, '[data-role="std-selected-count"]').textContent, '已选 1');
  const gbtBtn = byAttr(std, '[data-action="std-open"]', 'data-std-family', 'gb-t');
  assert.equal(gbtBtn.classList.contains('has-selected'), true);
  assert.ok(gbtBtn.textContent.includes('已选 1'));
  assert.equal(gbtBtn.querySelector('[data-role="std-group-meta"]').textContent, '22 项 · 已选 1');
  // 进入 GB 强制族，再选 GB 21455-2019
  byAttr(std, '[data-action="std-open"]', 'data-std-family', 'gb').click();
  const gbInputs = qa(std, 'input[data-action="filter-standard"]');
  assert.equal(gbInputs.length, 15);
  assert.ok(gbInputs.every((i) => /^GB /.test(i.getAttribute('data-standard'))));
  const i2 = byAttr(std, 'input[data-action="filter-standard"]', 'data-standard', 'GB 21455-2019');
  assert.ok(i2);
  i2.click();
  assert.equal(events.length, 2);
  assert.deepEqual(events[1].v.standards, ['GB/T 20808', 'GB 21455-2019'], '跨族保留已选');
  assert.equal(q(std, '[data-role="std-selected-count"]').textContent, '已选 2');
  assert.equal(q(std, '[data-role="std-family-meta"]').textContent, '本组已选 1 / 15 项');
  chips = qa(std, '[data-role="std-selected"] [data-action="std-remove"]');
  assert.deepEqual(chips.map((c) => c.getAttribute('data-standard')), ['GB/T 20808', 'GB 21455-2019']);
  // 导出 readValue 与面板草稿一致
  assert.deepEqual(filterPanel.readValue(panel).standards, ['GB/T 20808', 'GB 21455-2019']);
  // 点顶部已选 chip 移除另一族的 GB/T 20808（当前展开 GB 族）：草稿同步、GB 21455-2019 保持勾选
  chips[0].click();
  assert.equal(events.length, 3);
  assert.deepEqual(events[2].v.standards, ['GB 21455-2019']);
  assert.equal(q(std, '[data-role="std-selected-count"]').textContent, '已选 1');
  assert.equal(qa(std, '[data-role="std-selected"] [data-action="std-remove"]').length, 1);
  assert.equal(byAttr(std, 'input[data-action="filter-standard"]', 'data-standard', 'GB 21455-2019').checked, true);
  assert.deepEqual(filterPanel.readValue(panel).standards, ['GB 21455-2019']);
  panel.remove();
});
it('二级交互：移除另一族已选项后再进入该族为未勾选；「全部」清除所有已选并恢复已选 0；resetPanel 同步清空', async () => {
  const facets = (await api.getProducts({})).data.facets;
  const events = [];
  const panel = filterPanel.render({
    facets, value: { standards: ['GB/T 20808'] }, mode: 'sheet', resultCount: 32, categories: seed.SEED_CATEGORIES, categoryId: '', identity: 'consumer',
    showAllFacets: true, standardsFirst: true, onChange: (v, meta) => events.push({ v, meta }), onApply: () => {},
  });
  doc.body.appendChild(panel);
  const std = q(panel, '[data-role="standard-filter"]');
  // 初始回放：URL 带 GB/T 20808 → 已选 1，gbt 组标记已选；但默认仍是 root 不平铺
  assert.equal(q(std, '[data-role="std-selected-count"]').textContent, '已选 1');
  assert.equal(qa(std, 'input[data-action="filter-standard"]').length, 0);
  assert.equal(byAttr(std, '[data-action="std-open"]', 'data-std-family', 'gb-t').classList.contains('has-selected'), true);
  // 进入 GB 族并选 GB 21455-2019 → 已选 2
  byAttr(std, '[data-action="std-open"]', 'data-std-family', 'gb').click();
  byAttr(std, 'input[data-action="filter-standard"]', 'data-standard', 'GB 21455-2019').click();
  assert.equal(q(std, '[data-role="std-selected-count"]').textContent, '已选 2');
  // 移除未展开族的 GB/T 20808 chip
  byAttr(std, '[data-role="std-selected"] [data-action="std-remove"]', 'data-standard', 'GB/T 20808').click();
  assert.deepEqual(events[events.length - 1].v.standards, ['GB 21455-2019']);
  assert.equal(q(std, '[data-role="std-selected-count"]').textContent, '已选 1');
  // 切到 GB/T 族：GB/T 20808 应为未勾选
  q(std, '[data-action="std-back"]').click();
  byAttr(std, '[data-action="std-open"]', 'data-std-family', 'gb-t').click();
  const gbt20808 = byAttr(std, 'input[data-action="filter-standard"]', 'data-standard', 'GB/T 20808');
  assert.equal(gbt20808.checked, false);
  assert.equal(gbt20808.closest('.std-option').classList.contains('is-selected'), false);
  // 再选一次 → 已选 2
  gbt20808.click();
  assert.deepEqual(events[events.length - 1].v.standards.slice().sort(), ['GB 21455-2019', 'GB/T 20808']);
  assert.equal(q(std, '[data-role="std-selected-count"]').textContent, '已选 2');
  // 点「全部」清除
  q(std, '[data-action="std-clear"]').click();
  assert.deepEqual(events[events.length - 1].v.standards, undefined);
  assert.equal(q(std, '[data-role="std-selected-count"]').textContent, '已选 0');
  assert.equal(qa(std, '[data-role="std-selected"] [data-action="std-remove"]').length, 0);
  assert.equal(q(std, '[data-action="std-clear"]').classList.contains('is-active'), true);
  assert.ok(qa(std, 'input[data-action="filter-standard"]').every((i) => i.checked === false));
  // 再选一项后用 resetPanel 清空
  gbt20808.click();
  assert.equal(q(std, '[data-role="std-selected-count"]').textContent, '已选 1');
  filterPanel.resetPanel(panel);
  assert.equal(q(std, '[data-role="std-selected-count"]').textContent, '已选 0');
  assert.equal(qa(std, '[data-role="std-selected"] [data-action="std-remove"]').length, 0);
  assert.deepEqual(filterPanel.readValue(panel).standards, undefined);
  panel.remove();
});
it('updateCounts：按最新 facets 刷新已渲染的二级国标命中数并同步禁用态', async () => {
  const facets = (await api.getProducts({})).data.facets;
  const panel = filterPanel.render({
    facets, value: {}, mode: 'sheet', resultCount: 32, categories: seed.SEED_CATEGORIES, categoryId: '', identity: 'consumer',
    showAllFacets: true, standardsFirst: true, onChange: () => {}, onApply: () => {},
  });
  doc.body.appendChild(panel);
  const std = q(panel, '[data-role="standard-filter"]');
  byAttr(std, '[data-action="std-open"]', 'data-std-family', 'gb-t').click();
  const holder = byAttr(std, 'input[data-action="filter-standard"]', 'data-standard', 'GB/T 20808').closest('label');
  const countNode = q(holder, '[data-role="facet-count"]');
  assert.equal(countNode.textContent, '1');
  filterPanel.updateCounts(panel, { total: 1, standards: { values: [{ value: 'GB/T 20808', count: 0, disabled: true }] } });
  assert.equal(countNode.textContent, '0');
  const input = q(holder, 'input');
  assert.equal(input.disabled, true);
  assert.equal(input.getAttribute('aria-disabled'), 'true');
  panel.remove();
});
it('筛选面板其他 facet 保持正常：参数/品牌/价格/服务仍渲染并可用（首页抽屉不破坏原有筛选）', async () => {
  const facets = (await api.getProducts({})).data.facets;
  const events = [];
  const panel = filterPanel.render({
    facets, value: {}, mode: 'sheet', resultCount: 32, categories: seed.SEED_CATEGORIES, categoryId: '', identity: 'consumer',
    showAllFacets: true, standardsFirst: true, onChange: (v, meta) => events.push({ v, meta }), onApply: () => {},
  });
  doc.body.appendChild(panel);
  assert.ok(qa(panel, '[data-action="filter-brand"]').length >= 5, '品牌 facet 存在');
  assert.ok(qa(panel, '[data-action="filter-price"]').length >= 4, '价格档位存在');
  assert.ok(qa(panel, '[data-action="filter-tag"]').length === 3, '服务标签 3 项');
  const brand = qa(panel, '[data-action="filter-brand"]').find((i) => i.getAttribute('data-brand') === '凉夏');
  assert.ok(brand);
  brand.click();
  assert.deepEqual(events[events.length - 1].v.brands, ['凉夏']);
  const allPrice = q(panel, '[data-action="filter-price"][data-price="all"]');
  assert.equal(allPrice.checked, true);
  qa(panel, '[data-action="filter-price"]').find((i) => i.getAttribute('data-price') === '20000-').click();
  assert.equal(events[events.length - 1].v.price, '20000-');
  const tag = byAttr(panel, '[data-action="filter-tag"]', 'data-filter-tag', 'inStock');
  tag.click();
  assert.deepEqual(events[events.length - 1].v.tags, ['inStock']);
  assert.deepEqual(filterPanel.readValue(panel).brands, ['凉夏']);
  assert.equal(filterPanel.readValue(panel).price, '20000-');
  panel.remove();
});

/* ============================ F. Header 需求广场 + 购物车靠右 ============================ */

group('F. Header：需求广场同级入口 + 购物车靠右 + 移动端菜单');
it('桌面主导航：首页 / 分类 / 需求广场 / 我的订单 / 定期购同级（.app-header__link + data-nav）；需求广场 href=#/demands', () => {
  const node = header.render({ current: 'home', cartBadge: '2' });
  assert.equal(node.getAttribute('data-role'), 'app-header');
  const links = qa(node, '.app-header__nav .app-header__link');
  const navs = links.map((l) => l.dataset.nav);
  assert.ok(navs.indexOf('home') >= 0 && navs.indexOf('category') >= 0 && navs.indexOf('demands') >= 0 && navs.indexOf('orders') >= 0 && navs.indexOf('plans') >= 0, navs.join(','));
  assert.ok(navs.indexOf('demands') === navs.indexOf('category') + 1, '需求广场紧随分类之后，与首页/分类同级');
  const demands = byAttr(node, '.app-header__link', 'data-nav', 'demands');
  assert.equal(demands.getAttribute('href'), '#/demands');
  assert.ok(demands.textContent.includes('需求广场'));
  assert.equal(navs.includes('factory'), false, '非生产经理不显示生产端');
  const factoryNode = header.render({ current: 'factory', isFactory: true });
  assert.deepEqual(qa(factoryNode, '.app-header__nav .app-header__link').map((l) => l.dataset.nav), ['home', 'category', 'demands', 'orders', 'plans', 'factory', 'productsAdmin']);
});
it('当前路由高亮：home → 首页 is-active；demands / demandDetail / demandNew / myDemands → 需求广场 is-active + aria-current=page', () => {
  const homeNode = header.render({ current: 'home' });
  assert.equal(byAttr(homeNode, '.app-header__link', 'data-nav', 'home').classList.contains('is-active'), true);
  assert.equal(byAttr(homeNode, '.app-header__link', 'data-nav', 'home').getAttribute('aria-current'), 'page');
  assert.equal(byAttr(homeNode, '.app-header__link', 'data-nav', 'demands').classList.contains('is-active'), false);
  for (const current of ['demands', 'demandDetail', 'demandNew', 'myDemands']) {
    const n = header.render({ current });
    const d = byAttr(n, '.app-header__link', 'data-nav', 'demands');
    assert.equal(d.classList.contains('is-active'), true, current);
    assert.equal(d.getAttribute('aria-current'), 'page', current);
    assert.equal(byAttr(n, '.app-header__link', 'data-nav', 'home').classList.contains('is-active'), false, current);
  }
});
it('购物车入口放 header 右侧：桌面为 .app-header__nav 最后一个节点；移动端为 header-actions 最后一个按钮；均带角标/钩子', () => {
  const node = header.render({ current: 'home', cartBadge: '5' });
  const desktopNav = q(node, '.app-header__nav');
  const lastDesktop = desktopNav.children[desktopNav.children.length - 1];
  assert.equal(lastDesktop.id || lastDesktop.className, 'app-header__right');
  const desktopCart = lastDesktop.children[lastDesktop.children.length - 1];
  assert.equal(desktopCart.getAttribute('data-role'), 'header-cart');
  assert.equal(desktopCart.getAttribute('data-action'), 'to-cart');
  assert.equal(desktopCart.getAttribute('href'), '#/cart');
  assert.equal(desktopCart.dataset.role, 'header-cart');
  assert.ok(desktopCart.classList.contains('app-header__cart--desktop'));
  const bar = q(node, '.app-header__bar');
  const actions = q(bar, '[data-role="header-actions"]');
  const lastMobile = actions.children[actions.children.length - 1];
  assert.equal(lastMobile.getAttribute('data-role'), 'header-cart');
  assert.equal(lastMobile.getAttribute('data-action'), 'to-cart');
  assert.ok(lastMobile.classList.contains('app-header__cart--bar'));
  assert.equal(qa(node, '[data-role="header-cart"]').length, 2, '移动端 + 桌面端各一个购物车入口');
  assert.equal(desktopCart.querySelector('[data-role="cart-badge"]').textContent, '5');
  assert.equal(lastMobile.querySelector('[data-role="cart-badge"]').textContent, '5');
  assert.equal(desktopCart.querySelector('[data-role="cart-badge"]').hidden, false);
});
it('购物车角标为空时隐藏；登录/头像 / 菜单 / 定期入口保留且 .app-header__actions 最后是购物车', () => {
  const guest = header.render({ current: 'home', cartBadge: '' });
  assert.equal(q(guest, '.app-header__cart--desktop [data-role="cart-badge"]').hidden, true);
  assert.equal(q(guest, '.app-header__cart--bar [data-role="cart-badge"]').hidden, true);
  const actions = q(guest, '[data-role="header-actions"]');
  const actionNames = actions.children.map((n) => n.getAttribute('data-action') || n.getAttribute('data-role'));
  assert.ok(actionNames.includes('toggle-mobile-nav'));
  assert.ok(actionNames.includes('to-plans'));
  assert.ok(actionNames.includes('to-login'));
  assert.equal(actionNames[actionNames.length - 1], 'to-cart');
  const logged = header.render({ current: 'home', user: { nickname: '小林' }, cartBadge: '1', planBadge: 2 });
  assert.ok(q(logged, '.app-header__bar [data-action="to-profile"]'));
  assert.equal(q(logged, '.app-header__bar [data-role="plan-badge"]').textContent, '2');
  assert.equal(q(logged, '.app-header__account .app-header__avatar-btn').getAttribute('data-action'), 'account-menu');
});
it('移动端主导航菜单（data-role=mobile-nav）默认 hidden，含同源链接（需求广场等），当前项高亮', () => {
  const node = header.render({ current: 'demands', cartBadge: '1' });
  const mobileNav = q(node, '[data-role="mobile-nav"]');
  assert.ok(mobileNav);
  assert.equal(mobileNav.hidden, true);
  const mlinks = qa(mobileNav, '.app-header__mobile-link');
  assert.deepEqual(mlinks.map((l) => l.dataset.nav), ['home', 'category', 'demands', 'orders', 'plans']);
  const d = byAttr(mobileNav, '.app-header__mobile-link', 'data-nav', 'demands');
  assert.equal(d.getAttribute('href'), '#/demands');
  assert.equal(d.classList.contains('is-active'), true);
  assert.equal(d.getAttribute('aria-current'), 'page');
  const toggle = q(node, '[data-action="toggle-mobile-nav"]');
  assert.ok(toggle);
  assert.equal(toggle.getAttribute('aria-controls'), mobileNav.getAttribute('id'));
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(mobileNav.getAttribute('aria-label'), '移动端主导航');
});
it('点击导航：桌面「需求广场」/ 购物车 / 移动菜单链接都走 onNavigate（preventDefault）；菜单点击后自动收起', () => {
  const visited = [];
  const node = header.render({ current: 'home', cartBadge: '1', onNavigate: (h) => visited.push(h) });
  doc.body.appendChild(node);
  const stopAccount = header.bindAccountMenu(node);
  byAttr(node, '.app-header__nav .app-header__link', 'data-nav', 'demands').click();
  assert.deepEqual(visited, ['#/demands']);
  const cart = q(node, '.app-header__cart--desktop');
  cart.click();
  assert.deepEqual(visited, ['#/demands', '#/cart']);
  const toggle = q(node, '[data-action="toggle-mobile-nav"]');
  const mnav = q(node, '[data-role="mobile-nav"]');
  toggle.click();
  assert.equal(mnav.hidden, false, '点击菜单按钮展开移动端主导航');
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(toggle.getAttribute('aria-label'), '收起主导航菜单');
  byAttr(mnav, '.app-header__mobile-link', 'data-nav', 'demands').click();
  assert.deepEqual(visited, ['#/demands', '#/cart', '#/demands']);
  assert.equal(mnav.hidden, true, '点移动菜单链接后自动收起');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  stopAccount();
  node.remove();
});
it('header.update 局部更新：切换当前项高亮（含 demands 别名）、购物车角标文字与 aria-label 同步、不改 DOM 引用', () => {
  const node = header.render({ current: 'home', cartBadge: '' });
  const cartEl = q(node, '.app-header__cart--desktop');
  header.update(node, { current: 'demandDetail', cartBadge: '9', title: '需求详情 · 定期购' });
  assert.equal(node.getAttribute('data-current'), 'demandDetail');
  assert.equal(byAttr(node, '.app-header__nav .app-header__link', 'data-nav', 'demands').classList.contains('is-active'), true);
  assert.equal(byAttr(node, '.app-header__nav .app-header__link', 'data-nav', 'demands').getAttribute('aria-current'), 'page');
  assert.equal(byAttr(node, '.app-header__nav .app-header__link', 'data-nav', 'home').classList.contains('is-active'), false);
  assert.equal(byAttr(node, '.app-header__nav .app-header__link', 'data-nav', 'home').hasAttribute('aria-current'), false);
  assert.equal(q(node, '.app-header__cart--desktop'), cartEl, '购物车节点未被重建');
  assert.equal(cartEl.querySelector('[data-role="cart-badge"]').textContent, '9');
  assert.equal(cartEl.querySelector('[data-role="cart-badge"]').hidden, false);
  assert.equal(cartEl.getAttribute('aria-label'), '购物车，9 件商品');
  assert.equal(q(node, '[data-role="page-title"]').textContent, '需求详情 · 定期购');
  header.update(node, { cartBadge: '' });
  assert.equal(cartEl.querySelector('[data-role="cart-badge"]').hidden, true);
  assert.equal(cartEl.getAttribute('aria-label'), '购物车');
  header.update(node, { current: 'home' });
  assert.equal(byAttr(node, '.app-header__nav .app-header__link', 'data-nav', 'home').classList.contains('is-active'), true);
  assert.equal(byAttr(node, '.app-header__nav .app-header__link', 'data-nav', 'demands').classList.contains('is-active'), false);
});

/* ============================ 汇总 ============================ */

console.log('\n' + '═'.repeat(64));
if (!failures.length) {
  console.log('全部通过：' + passed + ' 项用例 / ' + assertCount + ' 个 assert 断言，0 失败');
  console.log('═'.repeat(64));
  process.exit(0);
} else {
  console.log('失败 ' + failures.length + ' 项 / 共 ' + (passed + failures.length) + ' 项用例（已执行 ' + assertCount + ' 个 assert 断言）：');
  for (const f of failures) console.log('  [' + f.section + '] ' + f.title + '\n      ' + f.message.split('\n').join('\n      '));
  console.log('═'.repeat(64));
  process.exit(1);
}
