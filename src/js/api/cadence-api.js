/**
 * 运筹节拍 · 影子计划 API 适配器（只读业务状态；唯一写入 sxg:cadence:last 存档）
 * ------------------------------------------------------------------
 * - 输入：只读 localStorage（支持注入 fake storage 供 Node 测试）里的商品目录、真实订单、
 *   定期购计划、清单、企业需求；解析失败只告警，不清理、不改写任何业务键。
 * - 供给参数：容量 / 最小批量 / 良率全部是显式演示假设，不冒充真实产能；行业基线仅用于观察指标。
 * - 输出：getCadencePreview → { ok, plan, inputSummary, dataSources, assumptions, warnings }。
 * - saveCadenceSnapshot 仅写 sxg:cadence:last；绝不创建订单、批次、扣款或修改 plans/orders/production。
 */

import {
  ALGORITHM, ENGINE_VERSION, DAY_MS, planCadence, stableHash,
} from '../core/cadence-engine.js';
import { baselineForProduct } from '../core/industry-batch-baselines.js';

export const CADENCE_SNAPSHOT_KEY = 'sxg:cadence:last';
export const CADENCE_APPROVALS_KEY = 'sxg:cadence:approvals';
export const APPROVAL_SUBMIT_NOTE = '建议不代表已排产';
export const APPROVAL_EXECUTION_NOTICE = '已批准建议 · 仍需生产端人工排产，不自动执行（不创建订单/批次/扣款/改计划）';
export const CADENCE_PLATFORM_DEMO_ACTOR = Object.freeze({ role: 'platform', id: 'platform-demo', name: '平台演示审核' });

export const CADENCE_DEFAULTS = Object.freeze({
  horizonSlots: 8, slotDays: 1, capacityPerSlot: 32, carryoverMax: 3,
  categorySlots: 4, quotaRule: 'equal', maxBatchLookahead: 6, freezeSlots: 0,
});

/** 演示预测只覆盖零售目录里的代表商品（基础单位为「件」），不把工业品 kg/桶 混入同一平滑算术口径 */
const DEMO_PRODUCT_IDS = ['p-1001', 'p-1004', 'p-1005', 'p-1007', 'p-1010', 'p-1011'];

/** 显式按品类的演示安全最小批量（默认值，不是行业基线、不是 MOQ 结论） */
export const DEMO_MIN_BATCH_BY_CATEGORY = Object.freeze({
  'cat-fresh': 5, 'cat-staple': 10, 'cat-snack': 6, 'cat-home': 10,
  'cat-digital': 5, 'cat-sport': 5, 'cat-industrial': 10,
});

/** 仅当目录完全不可读时用于保持看板可用的内置演示目录（不写回存储） */
const FALLBACK_CATALOG = [
  { id: 'p-1001', title: '智利车厘子 3J级 顺丰冷链', categoryId: 'cat-fresh', priceCents: 9900, specs: [{ id: 's-2jin', label: '2斤装', priceDeltaCents: 0 }] },
  { id: 'p-1004', title: '五常大米 稻花香2号 当季新米', categoryId: 'cat-staple', priceCents: 6900, specs: [{ id: 's-5kg', label: '5kg', priceDeltaCents: 0 }] },
  { id: 'p-1005', title: '压榨一级花生油 5L', categoryId: 'cat-staple', priceCents: 11900, specs: [{ id: 's-5l', label: '5L', priceDeltaCents: 0 }] },
  { id: 'p-1007', title: '希腊风味酸奶 200g×12 盒', categoryId: 'cat-snack', priceCents: 4590, specs: [{ id: 's-12', label: '12 盒', priceDeltaCents: 0 }] },
  { id: 'p-1010', title: '原木抽纸 3 层 100 抽 24 包', categoryId: 'cat-home', priceCents: 3990, specs: [{ id: 's-24', label: '24 包', priceDeltaCents: 0 }] },
  { id: 'p-1011', title: '洗衣凝珠 8g×52 颗', categoryId: 'cat-home', priceCents: 4990, specs: [{ id: 's-52', label: '52 颗', priceDeltaCents: 0 }] },
];

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const toInt = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
};
const clampInt = (value, min, max, fallback) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
};
const ok = (data) => ({ ok: true, data, error: null });
const fail = (code, message, extra = {}) => ({ ok: false, data: null, error: { code, message, ...extra } });
const shortBuyer = (raw) => 'buyer-' + stableHash(String(raw || 'local'));

function resolveLocalStorage(options = {}) {
  // 显式传入 storage（含 null，用于测试不可用存储）优先于环境探测
  if (options && Object.prototype.hasOwnProperty.call(options, 'storage')) return options.storage || null;
  try {
    if (typeof localStorage !== 'undefined' && localStorage) return localStorage;
  } catch (error) { /* 隐私模式 / 禁用存储 */ }
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) return globalThis.localStorage;
  } catch (error) { /* ignore */ }
  return null;
}

function resolveSessionStorage(options = {}) {
  if (options && options.sessionStorage) return options.sessionStorage;
  try {
    if (typeof sessionStorage !== 'undefined' && sessionStorage) return sessionStorage;
  } catch (error) { /* ignore */ }
  return null;
}

function listKeys(storage) {
  const keys = [];
  if (!storage) return keys;
  try {
    const len = Number(storage.length);
    if (Number.isFinite(len) && len >= 0) {
      for (let i = 0; i < len; i += 1) {
        const key = storage.key(i);
        if (typeof key === 'string') keys.push(key);
      }
    }
  } catch (error) { /* ignore */ }
  return keys;
}

/** 安全读取原始 JSON：只读、不删除、不修复写回；坏数据进入告警列表 */
function readJsonKey(storage, key, fallback, ctx) {
  if (!storage) return fallback;
  let raw = null;
  try {
    raw = storage.getItem(key);
  } catch (error) {
    ctx.warnings.push({ code: 'STORAGE_READ_FAILED', refId: key, message: '读取本地键失败（已跳过）：' + key, severity: 'warning' });
    return fallback;
  }
  if (raw === null || raw === undefined) return fallback;
  try {
    return JSON.parse(raw);
  } catch (error) {
    ctx.corruptKeys.push(key);
    ctx.warnings.push({ code: 'CORRUPT_JSON', refId: key, message: '本地键 ' + key + ' 不是合法 JSON，已跳过且未改动原数据', severity: 'warning' });
    return fallback;
  }
}

function parseNow(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.trunc(value);
  if (typeof value === 'string' && value.trim()) {
    const ts = Date.parse(value);
    if (Number.isFinite(ts) && ts > 0) return Math.trunc(ts);
  }
  return Date.now();
}

function loadCatalog(storage, ctx) {
  const raw = readJsonKey(storage, 'sxg:products', null, ctx);
  let products = Array.isArray(raw) ? raw.filter((p) => isObject(p) && p.id && Array.isArray(p.specs) && p.specs.length) : [];
  let source = 'sxg:products';
  if (!products.length) {
    products = FALLBACK_CATALOG.map((p) => ({ ...p, specs: p.specs.map((s) => ({ ...s })) }));
    source = 'builtin-demo-fallback';
    ctx.warnings.push({
      code: 'CATALOG_FALLBACK', refId: 'sxg:products',
      message: '商品目录为空或不可读，演示预测改用内置演示目录（只读、未写回存储）', severity: 'info',
    });
  }
  const byId = new Map(products.map((p) => [String(p.id), p]));
  return { products, byId, source };
}

function unitOfProduct(product) {
  if (!product) return '件';
  const unit = String(product.unit || product.baseUnit || '').trim();
  return unit || '件';
}

function specOf(product, specId) {
  if (!product || !Array.isArray(product.specs)) return null;
  const wanted = String(specId ?? '').trim();
  if (wanted) return product.specs.find((s) => s && String(s.id) === wanted) || null;
  return product.specs[0] || null;
}

function isHardOrder(order) {
  if (!isObject(order)) return false;
  if (!['paid', 'shipped', 'done'].includes(String(order.status || ''))) return false;
  if (order.refunded === true || order.refundStatus === 'refunded' || Number(order.refundedAt) > 0) return false;
  if (order.afterSale && typeof order.afterSale === 'object' && ['refunded', 'completed', 'done'].includes(String(order.afterSale.status || ''))) return false;
  return true;
}

function collectOrders(storage, catalog, ctx) {
  const keys = listKeys(storage).filter((k) => k.startsWith('sxg:orders:')).sort();
  const lines = [];
  let ordersIncluded = 0;
  let ordersExcluded = 0;
  let badKeys = 0;
  for (const key of keys) {
    const owner = key.slice('sxg:orders:'.length) || 'unknown';
    const arr = readJsonKey(storage, key, null, ctx);
    if (arr === null) continue;
    if (!Array.isArray(arr)) {
      badKeys += 1;
      ctx.warnings.push({ code: 'ORDERS_NOT_ARRAY', refId: key, message: '订单键 ' + key + ' 结构不是数组，已跳过', severity: 'warning' });
      continue;
    }
    arr.forEach((order, oi) => {
      if (!isObject(order)) { ordersExcluded += 1; return; }
      if (!isHardOrder(order)) { ordersExcluded += 1; return; }
      ordersIncluded += 1;
      const items = Array.isArray(order.items) ? order.items : [];
      items.forEach((item, li) => {
        if (!isObject(item)) return;
        const qty = toInt(item.qty, 0);
        const productId = String(item.productId || '').trim();
        if (!productId || qty <= 0) return;
        const product = catalog.byId.get(productId) || null;
        const rawSpecId = String(item.specId ?? '').trim();
        const spec = product ? specOf(product, rawSpecId) : null;
        const specId = spec ? String(spec.id) : rawSpecId;
        lines.push({
          sourceKey: key, owner, orderId: String(order.id || ('idx-' + oi)), lineIndex: li,
          productId, specId, qty, unit: unitOfProduct(product),
          unitPriceCents: Number.isFinite(Number(item.priceCents)) ? Number(item.priceCents) : null,
          planId: isObject(order.source) && order.source.planId ? String(order.source.planId) : null,
          orderStatus: String(order.status),
        });
      });
    });
  }
  return { keys, lines, ordersIncluded, ordersExcluded, badKeys };
}

function collectPlans(storage, catalog, ctx, horizon, periodSlots) {
  const keys = listKeys(storage).filter((k) => k.startsWith('sxg:plans:')).sort();
  const lines = [];
  let plansTotal = 0;
  let plansActive = 0;
  let plansIncluded = 0;
  for (const key of keys) {
    const owner = key.slice('sxg:plans:'.length) || 'unknown';
    const arr = readJsonKey(storage, key, null, ctx);
    if (arr === null) continue;
    if (!Array.isArray(arr)) {
      ctx.warnings.push({ code: 'PLANS_NOT_ARRAY', refId: key, message: '计划键 ' + key + ' 结构不是数组，已跳过', severity: 'warning' });
      continue;
    }
    arr.forEach((plan) => {
      if (!isObject(plan)) return;
      plansTotal += 1;
      if (String(plan.status || '') !== 'active') return;
      plansActive += 1;
      const action = String(plan.action || '');
      const conditions = isObject(plan.conditions) ? plan.conditions : {};
      const unconditional = conditions.mode === 'none' || !Array.isArray(conditions.items) || conditions.items.length === 0;
      if (action !== 'auto' || !unconditional) return;
      const productId = String(plan.productId || '').trim();
      const product = catalog.byId.get(productId) || null;
      const spec = product ? specOf(product, plan.specId) : null;
      const qty = toInt(plan.qty, 0);
      if (!product || !spec || qty <= 0) return;
      plansIncluded += 1;
      lines.push({
        owner, planId: String(plan.id || ('plan-' + plansIncluded)), productId, specId: String(spec.id),
        qty, unit: unitOfProduct(product), dueSlot: Math.min(horizon - 1, Math.max(0, periodSlots - 1)),
      });
    });
  }
  return { keys, lines, plansTotal, plansActive, plansIncluded };
}

function collectTemplates(storage, catalog, ctx, horizon, periodSlots) {
  const keys = listKeys(storage).filter((k) => k.startsWith('sxg:order-templates:')).sort();
  const lines = [];
  let templatesIncluded = 0;
  let templatesSkippedByLimit = 0;
  const MAX_TEMPLATE_TEMPLATES = 12;
  const MAX_TEMPLATE_LINES = 30;
  for (const key of keys) {
    const owner = key.slice('sxg:order-templates:'.length) || 'unknown';
    const arr = readJsonKey(storage, key, null, ctx);
    if (arr === null) continue;
    if (!Array.isArray(arr)) continue;
    for (const tpl of arr) {
      if (!isObject(tpl) || !Array.isArray(tpl.items) || !tpl.items.length) continue;
      if (templatesIncluded >= MAX_TEMPLATE_TEMPLATES) { templatesSkippedByLimit += 1; continue; }
      let hasLine = false;
      tpl.items.forEach((item) => {
        if (!isObject(item)) return;
        const productId = String(item.productId || '').trim();
        const product = catalog.byId.get(productId) || null;
        const spec = product ? specOf(product, item.specId) : null;
        const qty = toInt(item.qty, 0);
        if (!product || !spec || qty <= 0) return;
        if (lines.length >= MAX_TEMPLATE_LINES) { templatesSkippedByLimit += 1; return; }
        hasLine = true;
        lines.push({
          owner, templateId: String(tpl.id || ('tpl-' + templatesIncluded)), productId, specId: String(spec.id),
          qty, unit: unitOfProduct(product), dueSlot: Math.min(horizon - 1, Math.max(0, periodSlots - 1)),
        });
      });
      if (hasLine) templatesIncluded += 1;
    }
  }
  if (templatesSkippedByLimit > 0) {
    ctx.warnings.push({
      code: 'TEMPLATE_FORECAST_LIMIT', refId: 'sxg:order-templates:',
      message: '清单复购预测超过演示行数上限（' + MAX_TEMPLATE_TEMPLATES + ' 个清单 / ' + MAX_TEMPLATE_LINES + ' 行），超出部分未纳入，未静默改写任何清单', severity: 'warning',
    });
  }
  return { keys, lines, templatesIncluded, templatesSkippedByLimit };
}

function collectEnterpriseDemands(storage, catalog, ctx, nowMs, horizon, slotDays, periodSlots) {
  const raw = readJsonKey(storage, 'sxg:demands', null, ctx);
  const list = Array.isArray(raw) ? raw : [];
  if (raw !== null && !Array.isArray(raw)) {
    ctx.warnings.push({ code: 'DEMANDS_NOT_ARRAY', refId: 'sxg:demands', message: '企业需求存储不是数组，已跳过', severity: 'warning' });
  }
  const lines = [];
  let skippedStatus = 0;
  let skippedMapping = 0;
  for (const demand of list) {
    if (!isObject(demand)) continue;
    if (demand.demandType !== 'enterprise') { skippedStatus += 1; continue; }
    const status = String(demand.status || '');
    if (!['agreed', 'listed'].includes(status)) { skippedStatus += 1; continue; }
    const qty = toInt(demand.targetQty ?? (isObject(demand.enterpriseDemand) && isObject(demand.enterpriseDemand.delivery) ? demand.enterpriseDemand.delivery.firstOrderQty : 0), 0);
    const targetUnit = String(demand.targetUnit || '').trim();
    if (!qty || qty <= 0 || !targetUnit) { skippedMapping += 1; continue; }
    let product = null;
    let spec = null;
    if (demand.productId) {
      product = catalog.byId.get(String(demand.productId)) || null;
      spec = product ? specOf(product, demand.specId) : null;
      if (spec && unitOfProduct(product) !== targetUnit) { product = null; spec = null; }
    }
    if (!product) {
      const categoryId = String(demand.categoryId || '');
      for (const p of catalog.products) {
        if (String(p.categoryId || '') !== categoryId) continue;
        if (unitOfProduct(p) !== targetUnit) continue;
        const s = specOf(p, '');
        if (s) { product = p; spec = s; break; }
      }
    }
    if (!product || !spec) { skippedMapping += 1; continue; }
    let dueSlot = Math.min(horizon - 1, Math.max(0, periodSlots - 1));
    const expected = isObject(demand.enterpriseDemand) && isObject(demand.enterpriseDemand.delivery) ? demand.enterpriseDemand.delivery.expectedDate : null;
    let dueMs = Number.isFinite(Number(demand.deliveryDeadline)) && Number(demand.deliveryDeadline) > 0 ? Number(demand.deliveryDeadline) : null;
    if (dueMs === null && expected) {
      const s = /^\d{4}-\d{2}-\d{2}$/.test(String(expected)) ? String(expected) + 'T23:59:59+08:00' : String(expected);
      const parsed = Date.parse(s);
      if (Number.isFinite(parsed)) dueMs = parsed;
    }
    if (dueMs !== null) {
      const rawSlot = Math.floor((dueMs - nowMs) / (slotDays * DAY_MS));
      dueSlot = Math.max(0, Math.min(horizon - 1, rawSlot));
    }
    const requester = demand.requesterId || demand.userId || (isObject(demand.enterpriseDemand) && isObject(demand.enterpriseDemand.buyer) ? demand.enterpriseDemand.buyer.enterpriseName : '') || demand.id;
    lines.push({
      demandId: 'enterprise:' + String(demand.id || ('D' + lines.length)),
      sourceRef: String(demand.id || ''), buyerKey: 'enterprise-' + stableHash(String(requester || 'anonymous')),
      productId: String(product.id), specId: String(spec.id), qty, unit: targetUnit, dueSlot,
    });
  }
  return { key: 'sxg:demands', total: list.length, lines, skippedStatus, skippedMapping };
}

function resolveOptions(options = {}) {
  const overrides = isObject(options.overrides) ? options.overrides : {};
  const nowMs = parseNow(options.now ?? overrides.now);
  let horizonSlots = clampInt(overrides.horizonSlots ?? options.horizonSlots, 1, 52, CADENCE_DEFAULTS.horizonSlots);
  let slotDays = Number(overrides.slotDays ?? options.slotDays ?? CADENCE_DEFAULTS.slotDays);
  if (!Number.isFinite(slotDays) || slotDays <= 0) slotDays = CADENCE_DEFAULTS.slotDays;
  slotDays = Math.min(366, Math.max(0.25, slotDays));
  const capacityPerSlot = clampInt(overrides.capacityPerSlot ?? options.capacityPerSlot, 1, 500, CADENCE_DEFAULTS.capacityPerSlot);
  const carryoverMax = clampInt(overrides.carryoverMax ?? options.carryoverMax, 0, 3, CADENCE_DEFAULTS.carryoverMax);
  const categorySlots = clampInt(overrides.categorySlots ?? options.categorySlots, 1, 12, CADENCE_DEFAULTS.categorySlots);
  const requestedRule = String(overrides.quotaRule ?? options.quotaRule ?? CADENCE_DEFAULTS.quotaRule);
  const quotaRule = requestedRule === 'weighted' ? 'weighted' : 'equal';
  const includeDemoForecasts = !(overrides.includeDemoForecasts === false || options.includeDemoForecasts === false);
  return {
    nowMs, horizonSlots, slotDays, capacityPerSlot, carryoverMax, categorySlots, quotaRule, includeDemoForecasts,
    allowCarryover: overrides.allowCarryover !== false && options.allowCarryover !== false,
    maxBatchLookahead: clampInt(overrides.maxBatchLookahead ?? options.maxBatchLookahead, 0, 6, CADENCE_DEFAULTS.maxBatchLookahead),
    freezeSlots: clampInt(overrides.freezeSlots ?? options.freezeSlots, 0, horizonSlots, CADENCE_DEFAULTS.freezeSlots),
    channelWeights: isObject(overrides.channelWeights) ? overrides.channelWeights : (isObject(options.channelWeights) ? options.channelWeights : null),
  };
}

/**
 * 只读构造 CadenceQuota 输入；返回对象同时含 input 字段与摘要元数据。
 * 不写任何 localStorage 键。
 */
export function buildCadenceInput(options = {}) {
  const opts = resolveOptions(options);
  const storage = resolveLocalStorage(options);
  const ctx = { warnings: [], corruptKeys: [] };
  const T = opts.horizonSlots;
  const P = Math.max(1, Math.min(opts.categorySlots, T));
  if (opts.categorySlots !== P) {
    ctx.warnings.push({ code: 'CATEGORY_SLOTS_CLAMPED', refId: 'categorySlots', message: '品类周期槽数超过 horizon，已按 horizon=' + T + ' 处理', severity: 'info' });
  }
  const catalog = loadCatalog(storage, ctx);
  const orders = collectOrders(storage, catalog, ctx);
  const plans = collectPlans(storage, catalog, ctx, T, P);
  const templates = collectTemplates(storage, catalog, ctx, T, P);
  const enterprise = collectEnterpriseDemands(storage, catalog, ctx, opts.nowMs, T, opts.slotDays, P);

  /* 当前用户仅作审计元数据（本看板允许聚合全部本地用户键，--只读--） */
  let currentUserId = '';
  try {
    const ls = storage;
    const ss = resolveSessionStorage(options);
    const localSession = ls ? readJsonKey(ls, 'sxg:session', null, { warnings: [], corruptKeys: [] }) : null;
    const sessionSession = ss ? readJsonKey(ss, 'sxg:session', null, { warnings: [], corruptKeys: [] }) : null;
    const session = isObject(localSession) ? localSession : (isObject(sessionSession) ? sessionSession : null);
    currentUserId = session ? String(session.userId || session.uid || '') : '';
  } catch (error) { currentUserId = ''; }

  /* 选择演示 SKU（只选基础单位为「件」的零售代表；固定目录缺失时退回可用「件」商品） */
  const demoCatalog = [];
  if (opts.includeDemoForecasts) {
    for (const id of DEMO_PRODUCT_IDS) {
      const product = catalog.byId.get(id);
      if (product && unitOfProduct(product) === '件' && specOf(product, '')) demoCatalog.push({ product, spec: specOf(product, '') });
    }
    if (!demoCatalog.length) {
      for (const p of catalog.products) {
        if (unitOfProduct(p) !== '件') continue;
        const s = specOf(p, '');
        if (s) demoCatalog.push({ product: p, spec: s });
        if (demoCatalog.length >= 6) break;
      }
    }
  }

  /* 所有输入需求的 SKU 键（保留未知 SKU 需求，让引擎显式落 backlog） */
  const skuMap = new Map();
  const addSku = (product, spec) => {
    if (!product || !spec) return null;
    const productId = String(product.id);
    const specId = String(spec.id);
    const key = productId + '::' + specId;
    if (!skuMap.has(key)) {
      const baseUnit = unitOfProduct(product);
      const categoryId = String(product.categoryId || 'cat-default');
      const b = baselineForProduct(productId, { categoryId, specId });
      const calibrated = b && b.calibrated === true && Number.isFinite(Number(b.baselineBatchQty)) && Number(b.baselineBatchQty) > 0 && String(b.orderUnit || '件') === baseUnit;
      skuMap.set(key, {
        productId, specId, productTitle: String(product.title || productId), specLabel: String(spec.label || specId),
        categoryId, baseUnit,
        capacityBySlot: new Array(T).fill(opts.capacityPerSlot),
        minBatchQty: DEMO_MIN_BATCH_BY_CATEGORY[categoryId] ?? 10,
        yieldRate: 1, onHandQty: 0, safetyStockQty: 0,
        industryBaseline: {
          calibrated,
          baselineBatchQty: calibrated ? Number(b.baselineBatchQty) : null,
          unit: calibrated ? String(b.orderUnit || baseUnit) : String((b && b.medianUnit) || ''),
          sourceUnit: b ? String(b.medianUnit || '') : '', industryName: b ? String(b.industryName || '') : '',
          confidence: b ? String(b.confidence || 'low') : 'low', calibratedRaw: b ? b.calibrated === true : false,
          orderUnit: b ? String(b.orderUnit || '件') : '件',
        },
        _demo: false,
      });
    }
    return key;
  };
  const demoKeys = [];
  for (const { product, spec } of demoCatalog) {
    const key = addSku(product, spec);
    if (key) { demoKeys.push(key); if (skuMap.has(key)) skuMap.get(key)._demo = true; }
  }
  /* 真实订单：尽量解析规格，保留缺失目录需求的原始标识让引擎报 unknown-sku */
  for (const line of orders.lines) {
    const product = catalog.byId.get(line.productId);
    const spec = product ? specOf(product, line.specId) : null;
    if (spec) addSku(product, spec);
  }
  for (const line of plans.lines) {
    const product = catalog.byId.get(line.productId);
    const spec = product ? specOf(product, line.specId) : null;
    if (spec) addSku(product, spec);
  }
  for (const line of templates.lines) {
    const product = catalog.byId.get(line.productId);
    const spec = product ? specOf(product, line.specId) : null;
    if (spec) addSku(product, spec);
  }
  for (const line of enterprise.lines) {
    const product = catalog.byId.get(line.productId);
    const spec = product ? specOf(product, line.specId) : null;
    if (spec) addSku(product, spec);
  }

  const skuLabels = {};
  const skus = [];
  for (const [key, rec] of skuMap.entries()) {
    skuLabels[key] = { productTitle: rec.productTitle, specLabel: rec.specLabel, productId: rec.productId, specId: rec.specId, categoryId: rec.categoryId, unit: rec.baseUnit };
    skus.push({
      productId: rec.productId, specId: rec.specId, categoryId: rec.categoryId, baseUnit: rec.baseUnit,
      capacityBySlot: rec.capacityBySlot.slice(), minBatchQty: rec.minBatchQty, yieldRate: rec.yieldRate,
      onHandQty: rec.onHandQty, safetyStockQty: rec.safetyStockQty, industryBaseline: rec.industryBaseline,
    });
  }
  skus.sort((a, b) => (a.productId + '::' + a.specId).localeCompare(b.productId + '::' + b.specId));

  const categories = [];
  const categorySeen = new Map();
  for (const sku of skus) {
    if (!categorySeen.has(sku.categoryId)) {
      categorySeen.set(sku.categoryId, { categoryId: sku.categoryId, periodSlots: P, carryoverMax: opts.carryoverMax, channels: ['retail', 'enterprise'] });
    }
  }
  for (const cat of categorySeen.values()) categories.push(cat);

  const channelWeights = opts.quotaRule === 'weighted'
    ? (opts.channelWeights || { retail: 2, enterprise: 1 })
    : (opts.channelWeights || {});
  const policy = {
    quotaRule: opts.quotaRule, channelWeights,
    maxBatchLookahead: opts.maxBatchLookahead, freezeSlots: opts.freezeSlots,
    allowCarryover: opts.allowCarryover, carryoverMax: opts.carryoverMax,
  };

  const demands = [];
  /* 真实订单行 → 硬承诺 */
  for (const line of orders.lines) {
    const product = catalog.byId.get(line.productId);
    const spec = product ? specOf(product, line.specId) : null;
    const unit = spec ? unitOfProduct(product) : line.unit;
    demands.push({
      demandId: 'order:' + stableHash(line.sourceKey + '|' + line.orderId + '|' + line.lineIndex + '|' + line.productId + '|' + line.specId),
      source: 'order', sourceRef: line.orderId, buyerKey: shortBuyer(line.owner),
      channel: 'retail', productId: line.productId, specId: spec ? String(spec.id) : line.specId,
      qty: line.qty, unit, earliestSlot: 0, dueSlot: 0, toleranceSlots: 0, allowShift: false,
      committed: true, tier: 'committed', priority: 100,
      unitPriceCents: line.unitPriceCents === null ? undefined : line.unitPriceCents,
      planId: line.planId || undefined,
    });
  }
  /* active 无条件 auto 计划 → 下一周期预计量（软预测） */
  for (const line of plans.lines) {
    demands.push({
      demandId: 'plan:' + stableHash(line.owner + '|' + line.planId + '|' + line.productId + '|' + line.specId),
      source: 'plan-forecast', sourceRef: line.planId, buyerKey: shortBuyer(line.owner), channel: 'retail',
      productId: line.productId, specId: line.specId, qty: line.qty, unit: line.unit,
      earliestSlot: 0, dueSlot: line.dueSlot, toleranceSlots: 0, allowShift: true,
      committed: false, tier: 'forecast', priority: 30, planId: line.planId,
    });
  }
  /* 清单复购预测（软预测） */
  templates.lines.forEach((line, idx) => {
    demands.push({
      demandId: 'template:' + stableHash(line.owner + '|' + line.templateId + '|' + idx + '|' + line.productId + '|' + line.specId),
      source: 'template-forecast', sourceRef: line.templateId, buyerKey: shortBuyer(line.owner), channel: 'retail',
      productId: line.productId, specId: line.specId, qty: line.qty, unit: line.unit,
      earliestSlot: 0, dueSlot: line.dueSlot, toleranceSlots: 0, allowShift: true,
      committed: false, tier: 'forecast', priority: 25,
    });
  });
  /* 企业 agreed / listed 需求 → 软预测（仅当可映射到目录规格且单位一致） */
  for (const line of enterprise.lines) {
    demands.push({
      demandId: line.demandId, source: 'enterprise-demand', sourceRef: line.sourceRef, buyerKey: line.buyerKey,
      channel: 'enterprise', productId: line.productId, specId: line.specId, qty: line.qty, unit: line.unit,
      earliestSlot: 0, dueSlot: line.dueSlot, toleranceSlots: 1, allowShift: true,
      committed: false, tier: 'enterprise', priority: 40,
    });
  }
  /* 演示预测：每 SKU × 配额周期 × 渠道一条软预测；窗口=该周期全部槽，可同周期内平准/合批 */
  if (opts.includeDemoForecasts) {
    for (const key of demoKeys) {
      const rec = skuMap.get(key);
      if (!rec) continue;
      const periodCount = Math.ceil(T / P);
      for (let p = 0; p < periodCount; p += 1) {
        const start = p * P;
        const end = Math.min((p + 1) * P, T) - 1;
        const slotCount = end - start + 1;
        const qtyPerChannel = Math.max(1, 15 * slotCount);
        for (const [channel, buyerKey, priority] of [['retail', 'demo-retail-buyers', 20], ['enterprise', 'demo-enterprise-buyers', 10]]) {
          demands.push({
            demandId: 'demo:' + rec.productId + ':' + rec.specId + ':p' + (p + 1) + ':' + channel,
            source: 'demo-forecast', sourceRef: 'cadence-demo-v1', buyerKey, channel,
            productId: rec.productId, specId: rec.specId, qty: qtyPerChannel, unit: rec.baseUnit,
            earliestSlot: start, dueSlot: end, toleranceSlots: 0, allowShift: true,
            committed: false, tier: 'forecast', priority,
          });
        }
      }
    }
  }

  const assumptions = [
    '影子模式：仅生成排产 / 释放建议，不自动改订单、不扣款、不修改定期购计划 / 生产批次 / 库存；唯一写操作是用户主动锁定后的 sxg:cadence:last 存档。',
    '容量为演示假设：每个 SKU 每槽默认 ' + opts.capacityPerSlot + ' 个基本单位（页面可调），由显式演示常量给出，不代表真实产能、工位日历或换线能力。',
    '最小批量为按品类的显式演示安全默认（生鲜 5 / 米面粮油 10 / 零食乳饮 6 / 家清 10 / 数码 5 / 运动 5 / 工业 10），不是行业基线或真实 MOQ；未映射品类默认 10。',
    '良品率按 1.0 演示（未建模损耗）；在库与安全库存均按 0 演示；周期额度默认每 ' + P + ' 槽一期、等额分给零售与企业渠道，未用基础配额最多向后续 3 个周期摊分。',
    '真实订单按已支付 / 已发货 / 已完成且未退款订单行计为硬承诺；active 无条件 auto 计划与清单只计为软预测；企业 agreed/listed 仅当可匹配目录规格且单位一致时以软预测纳入。',
    '无真实数据时由演示目录生成 source=demo-forecast 的软预测，不混为真实订单；行业基线仅在 calibrated=true 且单位一致时用于观测 belowBaselineRatio，不进入最小批量 / 产能约束。',
  ];

  const inputSummary = {
    algorithm: ALGORITHM, engineVersion: ENGINE_VERSION, mode: 'shadow',
    asOf: new Date(opts.nowMs).toISOString(), horizonSlots: T, slotDays: opts.slotDays,
    periodSlots: P, capacitySource: 'demo-assumption', capacityPerSlot: opts.capacityPerSlot,
    carryoverMax: opts.carryoverMax, quotaRule: opts.quotaRule, freezeSlots: opts.freezeSlots,
    maxBatchLookahead: opts.maxBatchLookahead,
    categoryCount: categories.length, skuCount: skus.length, demandCount: demands.length,
    realOrderDemandCount: orders.lines.length,
    planForecastCount: plans.lines.length,
    templateForecastCount: templates.lines.length,
    enterpriseForecastCount: enterprise.lines.length,
    demoForecastCount: demands.filter((d) => d.source === 'demo-forecast').length,
    realDemandCount: demands.filter((d) => d.source !== 'demo-forecast').length,
    committedDemandCount: demands.filter((d) => d.committed).length,
    softDemandCount: demands.filter((d) => !d.committed).length,
    flexibleSoftCount: demands.filter((d) => !d.committed && (d.allowShift === true || Number(d.toleranceSlots) > 0)).length,
    skuLabels,
    demandCounts: {
      total: demands.length,
      realOrders: orders.lines.length,
      planForecasts: plans.lines.length,
      templateForecasts: templates.lines.length,
      enterpriseForecasts: enterprise.lines.length,
      demoForecasts: demands.filter((d) => d.source === 'demo-forecast').length,
      committed: demands.filter((d) => d.committed).length,
      soft: demands.filter((d) => !d.committed).length,
    },
  };

  const dataSources = {
    scope: 'all-local-users-readonly',
    currentUserId: currentUserId || null,
    storageAvailable: Boolean(storage),
    orders: {
      prefix: 'sxg:orders:', keys: orders.keys, keysCount: orders.keys.length,
      ordersIncluded: orders.ordersIncluded, ordersExcluded: orders.ordersExcluded,
      orderedLinesIncluded: orders.lines.length, keysMalformed: orders.badKeys,
      rule: 'status ∈ paid/shipped/done 且未退款 → 硬承诺；其余订单排除',
    },
    plans: {
      prefix: 'sxg:plans:', keys: plans.keys, keysCount: plans.keys.length,
      plansTotal: plans.plansTotal, plansActive: plans.plansActive, plansIncluded: plans.plansIncluded,
      forecasts: plans.lines.length, rule: '仅 active + 无条件(conditions.mode=none/空) + action=auto → 下一周期预计量软预测',
    },
    templates: {
      prefix: 'sxg:order-templates:', keys: templates.keys, keysCount: templates.keys.length,
      templatesIncluded: templates.templatesIncluded, forecasts: templates.lines.length, skippedByLimit: templates.templatesSkippedByLimit,
      rule: '已保存清单条目 → 复购软预测（演示上限 12 清单 / 30 行）',
    },
    enterpriseDemands: {
      key: 'sxg:demands', total: enterprise.total, included: enterprise.lines.length,
      skippedStatus: enterprise.skippedStatus, skippedMapping: enterprise.skippedMapping,
      rule: 'demandType=enterprise 且 status ∈ agreed/listed；可映射同品类同单位目录规格 → 软预测；其余跳过并说明',
    },
    catalog: {
      source: catalog.source, productCount: catalog.products.length, skuCount: skus.length,
      demoProductIds: demoCatalog.map((x) => String(x.product.id)), demoForecastEnabled: opts.includeDemoForecasts,
      rule: '只读 sxg:products；为空/坏 JSON 时用内置演示目录兜底，不回写',
    },
    baselines: {
      module: 'core/industry-batch-baselines.js', calibratedSkus: skus.filter((s) => s.industryBaseline && s.industryBaseline.calibrated === true).length,
      uncalibratedSkus: skus.filter((s) => !s.industryBaseline || s.industryBaseline.calibrated !== true).length,
      usage: '仅观察指标 belowBaselineRatio；未校准不罚、不当 MOQ',
    },
    corruptKeys: ctx.corruptKeys.slice(),
  };

  const input = {
    asOf: opts.nowMs, horizon: T, slotDays: opts.slotDays, capacitySource: 'demo-assumption',
    categories: categories.map((c) => ({ ...c, channels: c.channels.slice() })),
    skus, demands, policy, assumptions,
  };
  return {
    ok: true,
    ...input,
    input,
    inputSummary,
    dataSources,
    assumptions: assumptions.slice(),
    warnings: ctx.warnings.slice(),
  };
}

/** 只读生成预览：不写存储 */
export function getCadencePreview(options = {}) {
  const built = buildCadenceInput(options);
  if (!built.ok) return { ok: false, error: built.error || { code: 'BUILD_FAILED', message: '构造输入失败' }, warnings: built.warnings || [] };
  const plan = planCadence(built.input);
  if (!plan.ok) return { ok: false, error: plan.error, warnings: built.warnings, plan };
  return {
    ok: true,
    plan,
    input: built.input,
    inputSummary: built.inputSummary,
    dataSources: built.dataSources,
    assumptions: built.assumptions,
    warnings: built.warnings,
  };
}

/** 只读读取上次锁定存档（无则 data:null） */
export function getCadenceSnapshot(options = {}) {
  const storage = resolveLocalStorage(options);
  if (!storage) return fail('STORAGE_UNAVAILABLE', '本地存储不可用，无法读取锁定记录');
  let rawText = null;
  try { rawText = storage.getItem(CADENCE_SNAPSHOT_KEY); } catch (error) {
    return fail('READ_FAILED', '读取锁定记录失败');
  }
  if (rawText === null || rawText === undefined) return ok(null);
  try {
    const parsed = JSON.parse(rawText);
    if (!isObject(parsed) || !parsed.snapshotId) return fail('BAD_SNAPSHOT', '锁定记录格式不完整');
    return ok(parsed);
  } catch (error) {
    return fail('BAD_SNAPSHOT', '锁定记录不是合法 JSON（未改动原存档）');
  }
}

/**
 * 锁定本版建议（仅记录，不下单、不扣款、不修改业务数据）。
 * 唯一写入键：sxg:cadence:last；同参数、同 now 重复调用幂等（不重复写）。
 */
export function saveCadenceSnapshot(options = {}) {
  const storage = resolveLocalStorage(options);
  if (!storage) return fail('STORAGE_UNAVAILABLE', '本地存储不可用，无法记录本版建议');
  let preview = null;
  if (isObject(options.preview) && options.preview.ok && options.preview.plan) {
    preview = options.preview;
  } else if (isObject(options.plan) && options.plan.cadencePlan && options.plan.ok !== false) {
    preview = {
      ok: true, plan: options.plan,
      inputSummary: options.inputSummary || {},
      dataSources: options.dataSources || {},
      assumptions: Array.isArray(options.assumptions) ? options.assumptions : (options.plan.cadencePlan.assumptions || []),
      warnings: Array.isArray(options.warnings) ? options.warnings : [],
    };
  } else {
    preview = getCadencePreview(options);
    if (!preview.ok) return preview;
  }
  const plan = preview.plan;
  const nowCandidate = options.now ?? options.savedAt ?? plan.cadencePlan.asOfMs;
  let savedAt = Number(nowCandidate);
  if (!Number.isFinite(savedAt)) savedAt = Date.parse(String(nowCandidate || ''));
  if (!Number.isFinite(savedAt) || savedAt <= 0) savedAt = Date.now();
  savedAt = Math.trunc(savedAt);
  const snapshotId = 'snap-' + stableHash(plan.cadencePlan.planId + ':' + savedAt);
  const existing = readJsonKey(storage, CADENCE_SNAPSHOT_KEY, null, { warnings: [], corruptKeys: [] });
  if (isObject(existing) && existing.snapshotId === snapshotId) {
    return ok({
      snapshotId, planId: plan.cadencePlan.planId, savedAt, savedAtIso: new Date(savedAt).toISOString(),
      key: CADENCE_SNAPSHOT_KEY, idempotent: true,
      note: '同一版建议已记录（幂等，未重复写入；仅记录，不下单、不扣款、不改订单）',
    });
  }
  const snapshot = {
    schemaVersion: 1, kind: 'cadence-shadow-snapshot', snapshotId,
    savedAt, savedAtIso: new Date(savedAt).toISOString(),
    planId: plan.cadencePlan.planId, algorithm: ALGORITHM, engineVersion: ENGINE_VERSION, mode: 'shadow',
    asOf: plan.cadencePlan.asOf, capacitySource: plan.cadencePlan.capacitySource,
    horizonSlots: Array.isArray(plan.cycleSlots) ? plan.cycleSlots.length : 0,
    policy: plan.cadencePlan.policy, assumptions: preview.assumptions || [],
    inputSummary: preview.inputSummary || {}, dataSources: preview.dataSources || {}, warnings: preview.warnings || [],
    note: '仅记录本版排程建议，不下单、不扣款、不改订单/计划/库存/生产批次',
    plan,
  };
  try {
    storage.setItem(CADENCE_SNAPSHOT_KEY, JSON.stringify(snapshot));
  } catch (error) {
    return fail('SAVE_FAILED', '记录本版建议失败（本地存储不可写或配额不足），未影响任何业务数据');
  }
  return ok({
    snapshotId, planId: plan.cadencePlan.planId, savedAt, savedAtIso: new Date(savedAt).toISOString(),
    key: CADENCE_SNAPSHOT_KEY, idempotent: false,
    note: '已记录本版建议（仅存档，不下单、不扣款、不改订单/计划/库存）',
  });
}

/* ================================================================== *
 * V2-R6 · 生产审批门（只记录审批建议，不自动改订单/批次/扣款/计划）
 * 唯一写入键：sxg:cadence:approvals（仍属 sxg:cadence:* 存档域）
 * ================================================================== */

function approvalNow(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.trunc(value);
  if (typeof value === 'string' && value.trim()) {
    const ts = Date.parse(value);
    if (Number.isFinite(ts) && ts > 0) return Math.trunc(ts);
  }
  return Date.now();
}

function actorSummary(actor, fallback) {
  if (typeof actor === 'string' && actor.trim()) {
    const role = actor.trim().toLowerCase();
    return { role, id: role, name: role };
  }
  if (isObject(actor)) {
    const role = String(actor.role || actor.type || '').trim().toLowerCase();
    const id = String(actor.id || actor.actorId || actor.userId || '').trim();
    const name = String(actor.name || actor.displayName || actor.nickname || '').trim();
    if (role || id || name) return { role: role || 'unknown', id: id || role || 'unknown', name: name || id || role || 'unknown' };
  }
  return fallback ? { ...fallback } : null;
}

/** 仅平台演示审核 actor 可审：{role:'platform'} / role demo-admin / 带 demo:true 的 admin；供方、商家、工厂、普通用户均拒绝 */
export function isCadencePlatformDemoActor(actor) {
  const summary = actorSummary(actor, null);
  if (!summary) return false;
  const role = summary.role;
  if (['platform', 'platform-demo', 'platform_demo', 'demo-platform', 'demo-admin', 'demo_admin'].includes(role)) return true;
  if (role === 'admin' && isObject(actor) && (actor.demo === true || actor.demoAdmin === true || String(summary.id).toLowerCase().includes('demo'))) return true;
  return false;
}

function readApprovalsState(storage) {
  let raw;
  try {
    raw = storage.getItem(CADENCE_APPROVALS_KEY);
  } catch (error) {
    return { ok: false, error: { code: 'READ_FAILED', message: '读取生产审批记录失败' } };
  }
  if (raw === null || raw === undefined) return { ok: true, list: [] };
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { ok: false, error: { code: 'APPROVALS_CORRUPT', message: '生产审批记录不是数组（未改动原数据）' } };
    return { ok: true, list: parsed.filter((x) => isObject(x)) };
  } catch (error) {
    return { ok: false, error: { code: 'APPROVALS_CORRUPT', message: '生产审批记录不是合法 JSON（未改动原数据）' } };
  }
}

function writeApprovalsState(storage, list) {
  try {
    storage.setItem(CADENCE_APPROVALS_KEY, JSON.stringify(list));
  } catch (error) {
    return { ok: false, error: { code: 'SAVE_FAILED', message: '写入生产审批记录失败（本地存储不可写或配额不足），未影响任何业务数据' } };
  }
  return { ok: true };
}

function snapshotReleaseItem(r) {
  const item = {
    releaseId: String(r.releaseId),
    productId: String(r.productId),
    specId: String(r.specId ?? ''),
    slotId: String(r.slotId),
    slotIndex: Number.isInteger(r.slotIndex) ? r.slotIndex : null,
    qty: Math.trunc(Number(r.qty)),
    unit: String(r.unit ?? ''),
    origin: 'cadence-engine',
    status: 'planned',
    batchCount: Number.isFinite(Number(r.batchCount)) ? Math.trunc(Number(r.batchCount)) : 1,
    mergedSlots: Array.isArray(r.mergedSlots) ? r.mergedSlots.map((x) => Number(x)) : [],
    reasons: Array.isArray(r.reasons) ? r.reasons.map((x) => String(x)) : [],
    sourceDemandIds: Array.isArray(r.sourceDemandIds) ? r.sourceDemandIds.map((x) => String(x)) : [],
  };
  if (r.categoryId !== undefined) item.categoryId = String(r.categoryId);
  if (Number.isFinite(Number(r.inputQty))) item.inputQty = Number(r.inputQty);
  if (Number.isFinite(Number(r.sourceDemandCount))) item.sourceDemandCount = Number(r.sourceDemandCount);
  if (Number.isFinite(Number(r.minBatchQty))) item.minBatchQty = Number(r.minBatchQty);
  if (Number.isFinite(Number(r.yieldRate))) item.yieldRate = Number(r.yieldRate);
  return item;
}

function buildHandoff(approval, items) {
  const lines = items.map((i) => ({
    releaseId: i.releaseId, productId: i.productId, specId: i.specId, slotId: i.slotId, slotIndex: i.slotIndex,
    qty: i.qty, unit: i.unit, origin: 'cadence-engine',
  }));
  const bySku = new Map();
  for (const line of lines) {
    const key = line.productId + '::' + line.specId;
    if (!bySku.has(key)) bySku.set(key, { productId: line.productId, specId: line.specId, unit: line.unit, totalQty: 0, slots: [] });
    const row = bySku.get(key);
    row.totalQty += line.qty;
    row.slots.push({ slotId: line.slotId, slotIndex: line.slotIndex, qty: line.qty, origin: 'cadence-engine' });
  }
  return {
    kind: 'cadence-production-handoff-summary',
    approvalId: approval.id, planId: approval.planId, version: approval.version,
    mode: 'shadow', origin: 'cadence-engine', autoExecute: false, requiresManualProductionScheduling: true,
    notice: APPROVAL_EXECUTION_NOTICE,
    generatedAt: approval.reviewedAt || approval.submittedAt || null,
    lines,
    summary: Array.from(bySku.values()).map((row) => ({ ...row, slots: row.slots.slice() })),
    totalQty: lines.reduce((acc, line) => acc + line.qty, 0),
    itemCount: lines.length,
  };
}

function resolveApprovalPlanForSubmit(storage, options) {
  if (isObject(options.input)) {
    const recomputed = planCadence(options.input);
    if (!recomputed.ok) return { ok: false, error: { code: 'INVALID_INPUT', message: '提交的需求快照无法生成影子计划：' + (recomputed.error && recomputed.error.message) } };
    return { ok: true, plan: recomputed, source: 'input-recomputed' };
  }
  if (isObject(options.plan) && isObject(options.plan.cadencePlan) && Array.isArray(options.plan.releaseOrders)) {
    return { ok: true, plan: options.plan, source: 'provided-plan' };
  }
  const snapshot = readJsonKey(storage, CADENCE_SNAPSHOT_KEY, null, { warnings: [], corruptKeys: [] });
  if (isObject(snapshot) && isObject(snapshot.plan) && Array.isArray(snapshot.plan.releaseOrders)) {
    return { ok: true, plan: snapshot.plan, source: 'locked-snapshot' };
  }
  const preview = getCadencePreview({ ...options });
  if (preview.ok) return { ok: true, plan: preview.plan, source: 'recomputed-preview' };
  return { ok: false, error: preview.error || { code: 'NO_SHADOW_PLAN', message: '没有可提交的当前影子计划' } };
}

/**
 * 提交当前 shadow 计划的 planned releaseOrders 进入生产审批（仅记录，不排产）。
 * - 快照 items 只从影子计划 allowed fields 拷贝；不接受调用方自带 items / 审批状态。
 * - releaseIds 可选；必须全部存在于当前计划的 planned 释放建议中，否则拒绝（防止审批快照含已删除/篡改发布单）。
 * - 幂等：同 planId + version + releaseIds 集合生成同一审批 id，重复提交返回已有记录，不重复写、不重置已审结果。
 */
export function submitCadenceReleaseForApproval(options = {}) {
  const storage = resolveLocalStorage(options);
  if (!storage) return fail('STORAGE_UNAVAILABLE', '本地存储不可用，无法提交生产审批（演示）');
  const resolved = resolveApprovalPlanForSubmit(storage, options);
  if (!resolved.ok) return fail(resolved.error.code || 'NO_SHADOW_PLAN', resolved.error.message || '没有可提交的影子计划');
  const plan = resolved.plan;
  const cp = plan.cadencePlan || {};
  const planId = String(options.planId !== undefined ? options.planId : (cp.planId || '')).trim();
  if (!planId || planId !== String(cp.planId || '')) {
    return fail('PLAN_MISMATCH', '提交的 planId 与当前影子计划不一致，拒绝审批快照（防止旧版/篡改建议进入审批）');
  }
  const candidateVersions = [cp.version, cp.policyVersion].filter(Boolean).map(String);
  const version = String(options.version !== undefined ? options.version : (cp.version || '')).trim();
  if (!version || !candidateVersions.includes(version)) {
    return fail('VERSION_MISMATCH', '提交的 version 与当前影子计划版本不一致：允许 ' + candidateVersions.join(' / '));
  }
  const eligible = (Array.isArray(plan.releaseOrders) ? plan.releaseOrders : []).filter((r) => isObject(r) && r.status === 'planned' && Number(r.qty) > 0 && Number.isInteger(Number(r.qty)));
  const allInPlan = new Map((Array.isArray(plan.releaseOrders) ? plan.releaseOrders : []).filter(isObject).map((r) => [String(r.releaseId), r]));
  const eligibleMap = new Map(eligible.map((r) => [String(r.releaseId), r]));
  let selectedIds;
  if (options.releaseIds !== undefined) {
    if (!Array.isArray(options.releaseIds) || options.releaseIds.length === 0) {
      return fail('RELEASE_IDS_INVALID', 'releaseIds 必须是非空数组（省略时提交当前计划的全部 planned 释放建议）');
    }
    const wanted = [];
    for (const rawId of options.releaseIds) {
      const rid = String(rawId === undefined || rawId === null ? '' : rawId).trim();
      if (!rid || wanted.includes(rid)) continue;
      if (!eligibleMap.has(rid)) {
        if (allInPlan.has(rid)) return fail('RELEASE_NOT_ELIGIBLE', '释放建议 ' + rid + ' 当前不是 planned 状态，不能进入审批快照');
        return fail('RELEASE_NOT_FOUND', '释放建议 ' + rid + ' 不在当前影子计划中（可能已删除/变更/篡改），已拒绝提交');
      }
      wanted.push(rid);
    }
    if (!wanted.length) return fail('RELEASE_IDS_INVALID', 'releaseIds 未包含任何有效的 planned 释放建议');
    // 固定为影子计划顺序，避免调用方顺序影响快照；按集合做幂等
    selectedIds = eligible.map((r) => String(r.releaseId)).filter((rid) => wanted.includes(rid));
  } else {
    selectedIds = eligible.map((r) => String(r.releaseId));
    if (!selectedIds.length) return fail('NO_RELEASABLE_ORDERS', '当前影子计划没有 planned 释放建议可提交审批');
  }
  const selectedSet = new Set(selectedIds);
  const items = eligible.filter((r) => selectedSet.has(String(r.releaseId))).map(snapshotReleaseItem);
  if (!items.length) return fail('NO_RELEASABLE_ORDERS', '当前影子计划没有可提交的释放建议');
  const id = 'AP-' + stableHash(planId + '|' + version + '|' + selectedIds.slice().sort().join(','));
  const state = readApprovalsState(storage);
  if (!state.ok) return fail(state.error.code, state.error.message);
  const existing = state.list.find((a) => a.id === id);
  if (existing) {
    return ok({ approval: existing, idempotent: true, handoff: existing.handoff || null, notice: '该版建议已在审批记录中（幂等，不重复提交、不重置审核状态）' });
  }
  const submittedAt = approvalNow(options.now);
  const submitActor = actorSummary(options.actor, { role: 'planner-demo', id: 'cadence-shadow-page', name: '影子计划提交人（演示）' });
  const approval = {
    id, planId: cp.planId, version, policyVersion: cp.policyVersion || null,
    releaseIds: selectedIds, items,
    status: 'pending', submittedAt, submittedAtIso: new Date(submittedAt).toISOString(),
    mode: 'shadow', note: APPROVAL_SUBMIT_NOTE,
    submittedBy: submitActor,
    reviewedAt: null, reviewedAtIso: null, reviewedBy: null, decisionNote: '', reason: '',
    executionNotice: null, handoff: null,
    audit: [{ at: submittedAt, actor: submitActor, action: 'submitted', note: APPROVAL_SUBMIT_NOTE, mode: 'shadow' }],
  };
  const write = writeApprovalsState(storage, [approval, ...state.list]);
  if (!write.ok) return fail(write.error.code, write.error.message);
  return ok({ approval, idempotent: false, handoff: null, notice: '已提交生产审批（演示）：仅记录，建议不代表已排产' });
}

/** 列出审批记录（最新提交在前；只读） */
export function getCadenceApprovals(options = {}) {
  const storage = resolveLocalStorage(options);
  if (!storage) return fail('STORAGE_UNAVAILABLE', '本地存储不可用，无法读取生产审批记录');
  const state = readApprovalsState(storage);
  if (!state.ok) return fail(state.error.code, state.error.message);
  const list = state.list.slice().sort((a, b) => (Number(b.submittedAt) || 0) - (Number(a.submittedAt) || 0) || (String(a.id) < String(b.id) ? -1 : 1));
  return ok({ list, approvals: list, total: list.length });
}

/**
 * 平台演示审核：仅 platform / demo-admin actor 可调用；pending → approved/rejected。
 * 审批只记录建议快照与 handoff 摘要，不创建订单/批次/扣款、不改计划或生产数据。
 */
export function decideCadenceApproval(id, options = {}) {
  const storage = resolveLocalStorage(options);
  if (!storage) return fail('STORAGE_UNAVAILABLE', '本地存储不可用，无法审核生产审批');
  if (!isCadencePlatformDemoActor(options.actor)) {
    return fail('FORBIDDEN_PLATFORM_ONLY', '仅平台演示审核账号可审核（role: platform 或明确 demo admin）；供方 / 商家 / 工厂 / 普通用户不可审核');
  }
  if (typeof options.approve !== 'boolean') return fail('INVALID_DECISION', 'approve 必须为 true（通过）或 false（驳回）');
  const state = readApprovalsState(storage);
  if (!state.ok) return fail(state.error.code, state.error.message);
  const approvalId = String(id === undefined || id === null ? '' : id).trim();
  const index = state.list.findIndex((a) => String(a.id) === approvalId);
  if (index < 0) return fail('APPROVAL_NOT_FOUND', '生产审批记录不存在：' + approvalId);
  const existing = state.list[index];
  const nextStatus = options.approve ? 'approved' : 'rejected';
  if (['approved', 'rejected', 'revoked'].includes(existing.status)) {
    if (existing.status === nextStatus) {
      return ok({ approval: existing, idempotent: true, handoff: existing.handoff || null, notice: '重复审核：该审批已是 ' + existing.status + '，未重复写入审计' });
    }
    return fail('APPROVAL_ALREADY_DECIDED', '该审批已处于终态（' + existing.status + '），不能改为 ' + nextStatus);
  }
  if (existing.status !== 'pending') return fail('APPROVAL_INVALID_STATE', '审批状态异常：' + existing.status);
  const note = String(options.note === undefined || options.note === null ? '' : options.note).trim();
  if (!options.approve && !note) return fail('REJECT_REASON_REQUIRED', '驳回必须填写原因（note / reason）');
  if (note.length > 1000) return fail('NOTE_TOO_LONG', '审核意见最长 1000 字');
  const reviewedAt = approvalNow(options.now);
  const actor = actorSummary(options.actor, { role: 'platform', id: 'platform-demo', name: '平台演示审核' });
  const decisionNote = options.approve ? (note || '平台演示审核通过（仅记录）') : note;
  const updated = {
    ...existing,
    status: nextStatus,
    reviewedAt, reviewedAtIso: new Date(reviewedAt).toISOString(), reviewedBy: actor,
    decisionNote, reason: options.approve ? '' : note,
    executionNotice: options.approve ? APPROVAL_EXECUTION_NOTICE : null,
    handoff: null,
    audit: [
      ...(Array.isArray(existing.audit) ? existing.audit : []),
      { at: reviewedAt, actor, action: nextStatus, note: decisionNote, mode: 'shadow' },
    ],
  };
  if (options.approve) updated.handoff = buildHandoff(updated, Array.isArray(existing.items) ? existing.items : []);
  const nextList = state.list.slice();
  nextList[index] = updated;
  const write = writeApprovalsState(storage, nextList);
  if (!write.ok) return fail(write.error.code, write.error.message);
  return ok({
    approval: updated, idempotent: false, handoff: updated.handoff,
    notice: options.approve ? APPROVAL_EXECUTION_NOTICE : '已驳回该审批建议（仅记录，未改动任何业务数据）',
  });
}

/** 可选：撤销已批准建议（仅平台演示；仍只记录，不执行任何回滚业务） */
export function revokeCadenceApproval(id, options = {}) {
  const storage = resolveLocalStorage(options);
  if (!storage) return fail('STORAGE_UNAVAILABLE', '本地存储不可用，无法撤销批准');
  if (!isCadencePlatformDemoActor(options.actor)) {
    return fail('FORBIDDEN_PLATFORM_ONLY', '仅平台演示审核账号可撤销批准');
  }
  const state = readApprovalsState(storage);
  if (!state.ok) return fail(state.error.code, state.error.message);
  const approvalId = String(id === undefined || id === null ? '' : id).trim();
  const index = state.list.findIndex((a) => String(a.id) === approvalId);
  if (index < 0) return fail('APPROVAL_NOT_FOUND', '生产审批记录不存在：' + approvalId);
  const existing = state.list[index];
  if (existing.status === 'revoked') {
    return ok({ approval: existing, idempotent: true, handoff: null, notice: '该审批已撤销（幂等，未重复写入审计）' });
  }
  if (existing.status !== 'approved') return fail('APPROVAL_NOT_APPROVED', '仅已批准（approved）的建议可撤销，当前状态：' + existing.status);
  const revokedAt = approvalNow(options.now);
  const note = String(options.note === undefined || options.note === null || !String(options.note).trim() ? '平台演示撤销批准（仅记录）' : options.note).trim();
  const actor = actorSummary(options.actor, { role: 'platform', id: 'platform-demo', name: '平台演示审核' });
  const updated = {
    ...existing, status: 'revoked', handoff: null, executionNotice: null,
    revokedAt, revokedAtIso: new Date(revokedAt).toISOString(), revokedBy: actor, revokeNote: note,
    audit: [
      ...(Array.isArray(existing.audit) ? existing.audit : []),
      { at: revokedAt, actor, action: 'revoked', note, mode: 'shadow' },
    ],
  };
  const nextList = state.list.slice();
  nextList[index] = updated;
  const write = writeApprovalsState(storage, nextList);
  if (!write.ok) return fail(write.error.code, write.error.message);
  return ok({ approval: updated, idempotent: false, handoff: null, notice: '已撤销批准（仅记录，未改动任何业务数据）' });
}

export default {
  CADENCE_SNAPSHOT_KEY, CADENCE_APPROVALS_KEY, APPROVAL_SUBMIT_NOTE, APPROVAL_EXECUTION_NOTICE, CADENCE_PLATFORM_DEMO_ACTOR,
  CADENCE_DEFAULTS, DEMO_MIN_BATCH_BY_CATEGORY,
  buildCadenceInput, getCadencePreview, saveCadenceSnapshot, getCadenceSnapshot,
  isCadencePlatformDemoActor, submitCadenceReleaseForApproval, getCadenceApprovals, decideCadenceApproval, revokeCadenceApproval,
};
