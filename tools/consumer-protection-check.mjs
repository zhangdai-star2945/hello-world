#!/usr/bin/env node
/**
 * 聚火购 · 消费者保障 / 长期自用资格 断言套件（node tools/consumer-protection-check.mjs）
 * 覆盖（2026-12-24 §1.3）：
 *   A 长期自用资格 helper（api/consumer-eligibility-api.js）：未达标 / 仅定期 / 仅清单 / 双达标 / 旧数据 / 窗口 / 只读；
 *   B 计划保价：min(市场价, 目录/规格价) 纯函数 + decide/planCycle + 真实 API 下单；
 *   C 待确认：7 天有效期、过期拒确认/清扫/通知/列表、旧 pending 兼容、未确认不推进 lastPurchasedAt、确认时再保价；
 *   D 默认预设与保存：无忧自动定期购（无条件 + 每周 + auto + 预算保护）、条件型计划仍可用、预设转换；
 *   E 清单复购一键转每周自动定期购：成功 / 重复跳过 / 全部不可购报错 / 混合 / 上限 / useCount 记录 / 端到端资格；
 *   F 保障文案与页面/事件接线静态检查。
 * 仅使用 Node 内置模块。全部通过 → exit 0；任一失败 → 打印明细并 exit 1。
 */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSrc = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

function createFakeStorage() {
  const backing = new Map();
  return {
    backing,
    get length() { return backing.size; },
    key: (index) => Array.from(backing.keys())[index] ?? null,
    getItem: (key) => (backing.has(key) ? backing.get(key) : null),
    setItem: (key, value) => { backing.set(key, String(value)); },
    removeItem: (key) => { backing.delete(key); },
    clear: () => { backing.clear(); },
  };
}
const fakeLocal = createFakeStorage();
globalThis.localStorage = fakeLocal;
globalThis.sessionStorage = createFakeStorage();
const warnBackup = console.warn;
console.warn = () => {};

const mockModule = await import('../src/js/api/mock-api.js');
const api = mockModule.default;
mockModule.setNetworkDelay(0, 1);
const planApiModule = await import('../src/js/api/plan-api.js');
const planApi = planApiModule.default;
const templateApiModule = await import('../src/js/api/template-api.js');
const templateApi = templateApiModule.default;
const eligibilityModule = await import('../src/js/api/consumer-eligibility-api.js');
const { getLongTermSelfUseEligibility, evaluateLongTermSelfUseEligibility, isAutoOrderLog, isConfirmOrderLog, isPaidUnrefundedOrder, normalizeTemplateAttribution, ELIGIBILITY_POLICY_VERSION, ELIGIBILITY_RULES_REVISION, AUTO_REQUIRED_ORDERS, TEMPLATE_REQUIRED_ORDERS, TEMPLATE_ATTRIBUTION_PREFIX } = eligibilityModule;
const { local: store } = await import('../src/js/api/storage.js');
const planCore = await import('../src/js/core/plan.js');
const engine = await import('../src/js/core/plan-engine.js');
const { marketSnapshot, clockNow } = await import('../src/js/core/market.js');
const {
  DAY_MS, PENDING_TTL_DAYS, PENDING_TTL_MS, PLAN_ACTION, PLAN_STATUS, PLAN_LIMITS,
  CONSUMER_PROTECTION_GUARANTEES, createEmptyPlan, createCondition, applyUnconditionalAutoPreset,
  createUnconditionalAutoPlan, normalizePlan, validatePlan, isoWeekday,
} = planCore;
const { decide, planCycle, protectedUnitPriceCents, applyPriceProtection, isUnconditionalConditions, evaluateConditions } = engine;

const USER = 'u-13800138000';
const P = (key) => store.get(key, null);
const setP = (key, value) => store.set(key, value);
const PLANS_KEY = 'sxg:plans:' + USER;
const ORDERS_KEY = 'sxg:orders:' + USER;
const PENDING_KEY = 'sxg:plan-pending:' + USER;
const LOGS_KEY = 'sxg:plan-logs:' + USER;
const TPL_KEY = 'sxg:order-templates:' + USER;
const ATTR_KEY = TEMPLATE_ATTRIBUTION_PREFIX + USER;
const NOTIFY_KEY = 'sxg:notifications';
const orders = () => P(ORDERS_KEY) || [];
const pendings = () => P(PENDING_KEY) || [];
const plans = () => P(PLANS_KEY) || [];
const logs = () => P(LOGS_KEY) || [];
const templates = () => P(TPL_KEY) || [];
const attributions = () => P(ATTR_KEY) || [];

let passed = 0;
let failed = 0;
const failures = [];
function group(title) { console.log('\n== ' + title + ' =='); }
function check(name, cond, detail = '') {
  if (cond) { passed += 1; console.log('  ✓ ' + name); return; }
  failed += 1; failures.push(name + (detail ? ' — ' + detail : ''));
  console.log('  ✗ ' + name + (detail ? '  → ' + String(detail).slice(0, 300) : ''));
}
const catalogOf = (productId, specId) => {
  const product = (P('sxg:products') || []).find((item) => item.id === productId);
  const spec = ((product.specs || []).find((item) => item.id === specId)) || (product.specs || [])[0] || {};
  return product.priceCents + (Number(spec.priceDeltaCents) || 0);
};
async function clearPlanState() {
  setP(PLANS_KEY, []); setP(ORDERS_KEY, []); setP(PENDING_KEY, []); setP(LOGS_KEY, []);
  fakeLocal.removeItem(NOTIFY_KEY);
  await planApi.resetClock();
}
function clearData(keys) { for (const key of keys) fakeLocal.removeItem(key); }

/* ================================================================== *
 * 准备：种子 + 买家登录
 * ================================================================== */
group('准备：真实 mock-api 种子 + 演示买家登录');
const seed = api.bootstrap();
const login = await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: true });
check('种子注入 + 买家登录成功', seed.seeded === true && login.ok === true);
const product1001 = (P('sxg:products') || []).find((item) => item.id === 'p-1001');
const CATALOG_1001 = catalogOf('p-1001', 's-2jin');
check('目录口径：p-1001 / s-2jin 目录价 = 9900 分', CATALOG_1001 === 9900);
check('p-1001 第 0 天裸市价高于目录价（保价场景真实存在）', marketSnapshot(product1001, { day: 0, specId: 's-2jin' }).priceCents > CATALOG_1001);
let LOW_DAY = -1; let HIGH_DAY = -1;
for (let day = 1; day <= 120 && (LOW_DAY < 0 || HIGH_DAY < 0); day += 1) {
  const snap = marketSnapshot(product1001, { day, specId: 's-2jin' });
  if (!snap.inStock) continue;
  if (LOW_DAY < 0 && snap.priceCents < CATALOG_1001) LOW_DAY = day;
  if (HIGH_DAY < 0 && snap.priceCents > CATALOG_1001) HIGH_DAY = day;
}
check('存在「市价低于目录价」与「市价高于目录价」且可购的周期日', LOW_DAY > 0 && HIGH_DAY > 0, 'low=' + LOW_DAY + ' high=' + HIGH_DAY);

/* ================================================================== *
 * A. 长期自用资格 helper（R4：真实已支付未退款订单归因；useCount 仅展示）
 * ================================================================== */
group('A. 资格函数 R4（纯快照 evaluateLongTermSelfUseEligibility：真实订单匹配 / 退款取消排除 / 归因快照校验）');
const NOW = new Date(2026, 11, 24, 12, 0, 0).getTime();
const DAY = DAY_MS;
const ACTIVE_PLAN = {
  id: 'PL1', name: '周补货', status: 'active', action: 'auto', productId: 'p-1001', specId: 's-2jin', qty: 1,
  schedule: { kind: 'weekly', weekday: 4, hour: 9, leadDays: 0 }, conditions: { mode: 'none', items: [] },
};
const mkOrder = (over = {}) => ({
  id: 'SO-A1', userId: 'u-x', status: 'paid', createdAt: NOW - 2 * DAY, totalCents: 9900,
  items: [{ productId: 'p-1001', specId: 's-2jin', qty: 1, priceCents: 9900 }],
  source: { type: 'cart' },
  ...over,
});
const AUTO_ORDER = mkOrder({ id: 'SO-A1', items: [{ productId: 'p-1001', specId: 's-2jin', qty: 1, priceCents: 9900 }], source: { type: 'plan', planId: 'PL1', planName: '周补货' } });
const AUTO_LOG = { at: NOW - 2 * DAY, planId: 'PL1', outcome: 'auto-ordered', orderId: 'SO-A1', message: '自动下单 SO-A1：x' };
const ATTR = { templateId: 'TP1', templateName: '家庭周清单', templateCreatedAt: NOW - 10 * DAY, appliedAt: NOW - 9 * DAY, itemsSnapshot: [{ productId: 'p-1001', specId: 's-2jin', qty: 2 }], source: 'apply-cart' };
const TPL_ORDER_1 = mkOrder({ id: 'SO-T1', status: 'paid', createdAt: NOW - 8 * DAY, totalCents: 19800, items: [{ productId: 'p-1001', specId: 's-2jin', qty: 2, priceCents: 9900 }], source: { type: 'cart' } });
const TPL_ORDER_2 = mkOrder({ id: 'SO-T2', status: 'shipped', createdAt: NOW - 5 * DAY, totalCents: 19800, items: [{ productId: 'p-1001', specId: 's-2jin', qty: 2, priceCents: 9900 }], source: { type: 'cart' } });
const TPL_USE = [{ id: 'TP1', name: '家庭周清单', useCount: 2, lastUsedAt: NOW - 5 * DAY }];
const evalSnap = (snap, opts = {}) => evaluateLongTermSelfUseEligibility(snap, { now: NOW, userId: 'u-x', ...opts });
{
  const r = evalSnap({});
  check('空数据：eligible=false / autoPlan.ok=false / template.ok=false', r.eligible === false && r.autoPlan.ok === false && r.template.ok === false);
  check('空数据：reasons 列出缺定期购与缺清单（2 条），两类进度均为 0', r.reasons.length === 2 && r.reasons.some((x) => x.includes('没有进行中的定期购计划')) && r.reasons.some((x) => x.includes('还没有保存过清单')) && r.autoPlan.progress.matchedOrders === 0 && r.autoPlan.progress.required === 1 && r.template.progress.matchedOrders === 0 && r.template.progress.required === 2 && r.template.reason.includes('2 笔真实订单'));
  check('返回契约：required{autoOrders:1,templateRepurchaseOrders:2} / rulesRevision / policyVersion(v1 兼容) / generatedAt=now / summary', r.required.autoOrders === 1 && r.required.templateRepurchaseOrders === 2 && r.rulesRevision === ELIGIBILITY_RULES_REVISION && r.rulesRevision === 'r4-real-order-repurchase' && r.policyVersion === ELIGIBILITY_POLICY_VERSION && r.policyVersion === 'long-term-self-use-v1' && r.generatedAt === NOW && typeof r.summary === 'string' && r.summary.includes('未满足'));
  check('返回契约：progress{appliedTemplates:0,matchedOrders:0,required:2,autoOrders:0,autoRequired:1} / templateRepurchaseOrders=0 / matchedOrderIds=[] / templateAttribution=[]', r.progress.appliedTemplates === 0 && r.progress.matchedOrders === 0 && r.progress.required === 2 && r.progress.autoOrders === 0 && r.progress.autoRequired === 1 && r.templateRepurchaseOrders === 0 && Array.isArray(r.matchedOrderIds) && r.matchedOrderIds.length === 0 && Array.isArray(r.templateAttribution) && r.templateAttribution.length === 0 && r.orderSourceTracked === true && r.template.orderSourceTracked === true);
  check('常量：AUTO_REQUIRED_ORDERS=1、TEMPLATE_REQUIRED_ORDERS=2、归因前缀 sxg:template-attribution:', AUTO_REQUIRED_ORDERS === 1 && TEMPLATE_REQUIRED_ORDERS === 2 && TEMPLATE_ATTRIBUTION_PREFIX === 'sxg:template-attribution:');
}
{
  // 仅自动定期购达标（真实已支付自动计划订单），无清单归因/真实清单订单
  const r = evalSnap({ plans: [ACTIVE_PLAN], logs: [AUTO_LOG], orders: [AUTO_ORDER] });
  check('仅定期购：真实已支付自动计划订单 → autoPlan.ok=true、autoOrdersTotal=1、matchedOrderIds=[SO-A1]', r.autoPlan.ok === true && r.autoPlan.autoOrdersTotal === 1 && r.autoPlan.requiredOrders === 1 && r.autoPlan.matchedOrderIds.indexOf('SO-A1') >= 0 && r.autoPlan.progress.matchedOrders === 1 && r.autoPlan.progress.required === 1);
  check('仅定期购：template.ok=false、templateRepurchaseOrders=0、eligible=false、reasons 只含清单项', r.template.ok === false && r.templateRepurchaseOrders === 0 && r.eligible === false && r.reasons.length === 1 && r.reasons[0].includes('清单'));
  check('仅定期购：autoplan 计划视图带 qualified 与 matchedOrderIds', r.autoPlan.activeUnconditionalAutoPlans.length === 1 && r.autoPlan.activeUnconditionalAutoPlans[0].qualified === true && r.autoPlan.activeUnconditionalAutoPlans[0].matchedOrderIds[0] === 'SO-A1');
  check('真实订单不需自动下单日志也可证明（旧数据兼容：无日志但订单 paid + source.planId 匹配）', evalSnap({ plans: [ACTIVE_PLAN], logs: [], orders: [AUTO_ORDER] }).autoPlan.ok === true);
  check('真实自动订单状态 shipped 也算', evalSnap({ plans: [ACTIVE_PLAN], orders: [{ ...AUTO_ORDER, status: 'shipped' }] }).autoPlan.ok === true);
  check('真实自动订单状态 done 也算', evalSnap({ plans: [ACTIVE_PLAN], orders: [{ ...AUTO_ORDER, status: 'done' }] }).autoPlan.ok === true);
}
{
  // 反代理：计数字段/日志/旧数据缺真实已支付订单一律不算
  const legacyFields = { ...ACTIVE_PLAN, autoOrderCount: 5, lastAutoOrderAt: NOW - DAY };
  const r = evalSnap({ plans: [legacyFields], logs: [AUTO_LOG], orders: [] });
  check('反代理：仅 plan.autoOrderCount=5 + 自动日志、无真实订单 → autoPlan.ok=false、autoOrdersTotal=0', r.autoPlan.ok === false && r.autoPlan.autoOrdersTotal === 0 && r.autoPlan.matchedOrderIds.length === 0);
  check('反代理：理由含 0/1 进度与「真实自动下单订单」说明', r.autoPlan.reason.includes('0/1') && r.autoPlan.reason.includes('真实自动下单订单') && r.autoPlan.reason.includes('待确认单'));
  const logOnly = evalSnap({ plans: [ACTIVE_PLAN], logs: [AUTO_LOG], orders: [] });
  check('反代理：只有日志没有订单 → autoPlan.ok=false', logOnly.autoPlan.ok === false);
  const missingStatus = evalSnap({ plans: [ACTIVE_PLAN], orders: [{ id: 'SO-OLD', source: { type: 'plan', planId: 'PL1' }, createdAt: NOW - DAY }] });
  check('旧数据兼容：订单缺 status（无法证明已支付）→ 不计（autoPlan.ok=false）', missingStatus.autoPlan.ok === false);
}
{
  // 自动订单的排除项：待确认确认单 / 状态非已支付 / 来源非自动计划
  const confirmViaPending = [{ id: 'PD1', planId: 'PL1', status: 'confirmed', orderId: 'SO-A1' }];
  check('排除待确认单确认成交：pending confirmed.orderId 命中 → autoPlan.ok=false', evalSnap({ plans: [ACTIVE_PLAN], orders: [AUTO_ORDER], pending: confirmViaPending }).autoPlan.ok === false);
  const confirmLog = { at: NOW - 2 * DAY, planId: 'PL1', outcome: 'auto-ordered', orderId: 'SO-A1', via: 'confirm', message: '自动下单 SO-A1：x' };
  check('排除确认日志（via=confirm，即使 pending 记录缺失）→ autoPlan.ok=false', evalSnap({ plans: [ACTIVE_PLAN], orders: [AUTO_ORDER], logs: [confirmLog] }).autoPlan.ok === false);
  const confirmLogMsg = { at: NOW - 2 * DAY, planId: 'PL1', outcome: 'auto-ordered', orderId: 'SO-A1', message: '已确认待确认采购单 PD1 → 订单 SO-A1' };
  check('排除确认日志（message 以「已确认待确认采购单」开头，旧日志无 via 字段）→ autoPlan.ok=false', evalSnap({ plans: [ACTIVE_PLAN], orders: [AUTO_ORDER], logs: [confirmLogMsg] }).autoPlan.ok === false);
  for (const status of ['pending', 'canceled', 'refunded', 'partially-refunded', '']) {
    check('自动计划订单 status=' + (status || '(空)') + ' → 不计入真实已支付', evalSnap({ plans: [ACTIVE_PLAN], orders: [{ ...AUTO_ORDER, status }] }).autoPlan.ok === false);
  }
  check('自动计划订单非计划来源（source.type=cart）→ autoPlan.ok=false', evalSnap({ plans: [ACTIVE_PLAN], orders: [{ ...AUTO_ORDER, source: { type: 'cart' } }] }).autoPlan.ok === false);
  check('自动计划订单 source.planId 指向其他计划 → 不归属该 active 计划 → autoPlan.ok=false', evalSnap({ plans: [ACTIVE_PLAN], orders: [{ ...AUTO_ORDER, source: { type: 'plan', planId: 'PL-OTHER' } }] }).autoPlan.ok === false);
  check('计划动作 confirm（待确认）即使有已支付计划订单也不计入 autoPlan.ok', evalSnap({ plans: [{ ...ACTIVE_PLAN, action: 'confirm' }], orders: [AUTO_ORDER] }).autoPlan.ok === false);
  check('条件型 auto 计划（含价格阈值）即使有已支付订单也不计入 autoPlan', (() => { const r = evalSnap({ plans: [{ ...ACTIVE_PLAN, conditions: { mode: 'all', items: [{ kind: 'price', op: '<=', value: 9900 }] } }], orders: [AUTO_ORDER] }); return r.autoPlan.ok === false && r.autoPlan.activeAutoPlanCount === 1 && r.autoPlan.activeUnconditionalAutoCount === 0; })());
  check('已暂停 / 已完成计划不计入 autoPlan', evalSnap({ plans: [{ ...ACTIVE_PLAN, status: 'paused' }], orders: [AUTO_ORDER] }).autoPlan.ok === false && evalSnap({ plans: [{ ...ACTIVE_PLAN, status: 'done' }], orders: [AUTO_ORDER] }).autoPlan.ok === false);
  check('计划 mode=all 且无任何条件项 → 视为无条件（旧数据兼容）', evalSnap({ plans: [{ ...ACTIVE_PLAN, conditions: { mode: 'all', items: [] } }], orders: [AUTO_ORDER] }).autoPlan.ok === true);
  check('计划 conditions 缺失 → 安全默认按无条件处理（仍需真实订单）', evalSnap({ plans: [{ id: 'PL1', status: 'active', action: 'auto' }], orders: [AUTO_ORDER] }).autoPlan.ok === true);
}
{
  // 自动订单退款/取消/其他用户
  const refundedMarks = [
    { refundedAt: NOW - DAY },
    { afterSales: [{ id: 'AS1', status: 'refunded', refundedAt: NOW - DAY }] },
    { fullyRefunded: true },
    { refunded: true },
    { refundStatus: 'refunded' },
    { refundedCents: 9900 },
    { refundedNetGrossCents: 9900 },
    { statusLabel: '已退款' },
  ];
  check('自动订单带任一全额退款标记（refundedAt/afterSales refunded/fullyRefunded/refunded/refundStatus/已退金额≥total/已退款标签）→ 均不计', refundedMarks.every((mark) => evalSnap({ plans: [ACTIVE_PLAN], orders: [{ ...AUTO_ORDER, ...mark }] }).autoPlan.ok === false));
  check('其他用户订单（order.userId ≠ 评估用户）即使 source.planId 匹配也不计', evalSnap({ plans: [ACTIVE_PLAN], orders: [{ ...AUTO_ORDER, userId: 'u-other' }] }).autoPlan.ok === false);
  check('其他用户订单（ownerUserId ≠ 评估用户）不计', evalSnap({ plans: [ACTIVE_PLAN], orders: [{ ...AUTO_ORDER, userId: undefined, ownerUserId: 'u-other' }] }).autoPlan.ok === false);
  check('订单 userId 与评估用户一致 → 计入', evalSnap({ plans: [ACTIVE_PLAN], orders: [{ ...AUTO_ORDER, userId: 'u-x' }] }).autoPlan.ok === true);
  const staleAuto = { ...AUTO_ORDER, createdAt: NOW - 40 * DAY };
  const r1 = evalSnap({ plans: [ACTIVE_PLAN], orders: [staleAuto] });
  check('近 30 天窗口（展示）：40 天前自动订单仍计入累计=1、recent=0', r1.autoPlan.ok === true && r1.autoPlan.autoOrdersTotal === 1 && r1.autoPlan.autoOrdersRecent === 0);
  const r2 = evalSnap({ plans: [ACTIVE_PLAN], orders: [staleAuto] }, { now: staleAuto.createdAt + 10 * DAY });
  check('近 30 天窗口（展示）：注入 now=订单后 10 天 → autoOrdersRecent=1', r2.autoPlan.autoOrdersRecent === 1);
}
{
  // 仅清单复购达标（真实清单订单 2 笔 + 归因快照），无定期购
  const r = evalSnap({ templates: TPL_USE, attributions: [ATTR], orders: [TPL_ORDER_1, TPL_ORDER_2] });
  check('仅清单：归因 + 2 笔真实订单覆盖快照 → template.ok=true、templateRepurchaseOrders=2、matchedOrderIds 两条', r.template.ok === true && r.template.templateRepurchaseOrders === 2 && r.template.matchedOrderIds.length === 2 && r.template.matchedOrderIds.indexOf('SO-T1') >= 0 && r.template.matchedOrderIds.indexOf('SO-T2') >= 0 && r.templateRepurchaseOrders === 2);
  check('仅清单：autoPlan.ok=false、eligible=false、reasons 只含定期购项', r.autoPlan.ok === false && r.eligible === false && r.reasons.length === 1 && r.reasons[0].includes('定期购'));
  check('仅清单：审计明细 matchedOrders 含模板/应用时刻/订单时刻/覆盖快照/来源', r.template.matchedOrders.length === 2 && r.template.matchedOrders.every((m) => m.templateId === 'TP1' && m.templateName === '家庭周清单' && m.appliedAt === ATTR.appliedAt && m.itemsSnapshot.length === 1 && m.itemsSnapshot[0].qty === 2 && m.sourceType === 'cart' && m.autoPlanOrder === false));
  check('仅清单：progress{appliedTemplates:1,matchedOrders:2,required:2,satisfied:true}；orderSourceTracked=true；matchBasis=order-lines-cover-snapshot；note 说明非 templateId 字段', r.progress.appliedTemplates === 1 && r.progress.matchedOrders === 2 && r.progress.required === 2 && r.progress.templateQualified === true && r.progress.autoQualified === false && r.template.progress.satisfied === true && r.template.orderSourceTracked === true && r.template.matchBasis === 'order-lines-cover-snapshot' && r.template.note.includes('未记录 templateId') && r.template.note.includes('订单行覆盖'));
  check('仅清单：templateAttribution 返回规范化记录（itemsSnapshot 原样保留）', r.templateAttribution.length === 1 && r.templateAttribution[0].valid === true && r.templateAttribution[0].templateId === 'TP1' && r.templateAttribution[0].itemsSnapshot[0].productId === 'p-1001' && r.templateAttribution[0].itemsSnapshot[0].specId === 's-2jin' && r.templateAttribution[0].itemsSnapshot[0].qty === 2);
}
{
  // 双达标（2 笔真实清单订单 + 1 笔真实自动订单 + active 无条件 auto 计划）
  const r = evalSnap({ plans: [ACTIVE_PLAN], logs: [AUTO_LOG], orders: [AUTO_ORDER, TPL_ORDER_1, TPL_ORDER_2], templates: TPL_USE, attributions: [ATTR] });
  check('双达标：eligible=true，reasons 为空，autoPlan.ok && template.ok', r.eligible === true && r.reasons.length === 0 && r.autoPlan.ok === true && r.template.ok === true);
  check('双达标：summary 含「已满足长期自用条件」、自动订单 1 笔、清单复购真实订单 2 笔', r.summary.includes('已满足长期自用条件') && r.summary.includes('自动下单订单 1 笔') && r.summary.includes('清单复购真实订单 2 笔'));
  check('双达标：顶层 templateRepurchaseOrders=2 / matchedOrderIds 2 条 / progress 同时反映两类进度', r.templateRepurchaseOrders === 2 && r.matchedOrderIds.length === 2 && r.progress.autoOrders === 1 && r.progress.autoRequired === 1 && r.progress.autoQualified === true && r.progress.matchedOrders === 2 && r.progress.required === 2 && r.progress.templateQualified === true);
}
{
  // 淘汰 useCount：仅使用次数/仅应用/仅 1 笔订单都不通过
  const rUse = evalSnap({ plans: [ACTIVE_PLAN], orders: [AUTO_ORDER], templates: [{ id: 'TP1', name: '刷次数清单', useCount: 99, lastUsedAt: NOW - DAY }] });
  check('仅有 useCount=99（无归因、无真实清单订单）：即使自动定期购达标，template.ok=false、eligible=false', rUse.template.ok === false && rUse.eligible === false && rUse.templateRepurchaseOrders === 0);
  check('useCount 仅展示：maxUseCount=99、useCountDisplayOnly=true、useCount{displayOnly:true,reachedTwice:true}、repeatTemplates 仅展示列表', rUse.template.maxUseCount === 99 && rUse.template.useCountDisplayOnly === true && rUse.template.useCount.displayOnly === true && rUse.template.useCount.reachedTwice === true && rUse.template.repeatTemplates.length === 1 && rUse.template.repeatTemplates[0].useCount === 99);
  check('useCount 不进理由：理由给出真实进度 0/2 并说明 useCount 仅展示', rUse.template.reason.includes('0/2') && rUse.template.reason.includes('useCount=99') && rUse.template.reason.includes('仅展示'));
  const rApplied = evalSnap({ plans: [ACTIVE_PLAN], orders: [AUTO_ORDER], templates: TPL_USE, attributions: [ATTR] });
  check('仅应用清单（有归因快照）未购买：template.ok=false、matchedOrders=0、appliedTemplates=1', rApplied.template.ok === false && rApplied.templateRepurchaseOrders === 0 && rApplied.progress.appliedTemplates === 1 && rApplied.progress.matchedOrders === 0);
  check('仅应用清单：理由给出 0/2 进度与「还需 2 笔」', rApplied.template.reason.includes('0/2') && rApplied.template.reason.includes('还需 2 笔') && rApplied.template.reason.includes('已支付且未全额退款'));
  const rOne = evalSnap({ plans: [ACTIVE_PLAN], orders: [AUTO_ORDER, TPL_ORDER_1], templates: TPL_USE, attributions: [ATTR] });
  check('仅 1 笔真实清单订单：templateRepurchaseOrders=1、template.ok=false、eligible=false（即使自动订单达标）', rOne.templateRepurchaseOrders === 1 && rOne.template.ok === false && rOne.eligible === false && rOne.matchedOrderIds.length === 1 && rOne.matchedOrderIds[0] === 'SO-T1');
  check('仅 1 笔真实清单订单：progress matchedOrders=1/2；理由含「1/2」与「还需 1 笔」', rOne.progress.matchedOrders === 1 && rOne.progress.required === 2 && rOne.template.reason.includes('1/2') && rOne.template.reason.includes('还需 1 笔') && rOne.template.progress.matchedOrders === 1 && rOne.template.progress.required === 2);
}
{
  // 时间锚点：订单必须 >= 应用时刻 / 模板创建时刻
  const beforeApply = { ...TPL_ORDER_1, id: 'SO-EARLY', createdAt: ATTR.appliedAt - 1 };
  const atApply = { ...TPL_ORDER_1, id: 'SO-AT', createdAt: ATTR.appliedAt };
  const rEarly = evalSnap({ templates: TPL_USE, attributions: [ATTR], orders: [beforeApply, TPL_ORDER_2] });
  check('时间锚点：订单 createdAt=appliedAt-1ms → 该单不计（剩 1 笔）→ template.ok=false', rEarly.template.ok === false && rEarly.templateRepurchaseOrders === 1 && rEarly.matchedOrderIds.indexOf('SO-EARLY') < 0 && rEarly.matchedOrderIds.indexOf('SO-T2') >= 0);
  const rAt = evalSnap({ templates: TPL_USE, attributions: [ATTR], orders: [atApply, TPL_ORDER_2] });
  check('时间锚点：订单 createdAt=appliedAt（恰好相等）→ 计入 → 2 笔达标', rAt.template.ok === true && rAt.templateRepurchaseOrders === 2 && rAt.matchedOrderIds.indexOf('SO-AT') >= 0);
  const attrLaterCreated = { ...ATTR, templateCreatedAt: NOW - 6 * DAY, appliedAt: NOW - 9 * DAY };
  const between = { ...TPL_ORDER_1, id: 'SO-BETWEEN', createdAt: NOW - 7 * DAY };
  const afterCreated = { ...TPL_ORDER_1, id: 'SO-AFTER', createdAt: NOW - 5 * DAY };
  const rBetween = evalSnap({ templates: TPL_USE, attributions: [attrLaterCreated], orders: [between, afterCreated] });
  check('时间锚点：order >= max(appliedAt, templateCreatedAt)；介于两者之间的订单不计，之后的计入', rBetween.templateRepurchaseOrders === 1 && rBetween.matchedOrderIds[0] === 'SO-AFTER');
  const twoApplies = [
    { ...ATTR, appliedAt: NOW - 9 * DAY, itemsSnapshot: [{ productId: 'p-1001', specId: 's-2jin', qty: 2 }] },
    { ...ATTR, appliedAt: NOW - 6 * DAY, itemsSnapshot: [{ productId: 'p-1001', specId: 's-2jin', qty: 2 }] },
  ];
  const rReapply = evalSnap({ templates: TPL_USE, attributions: twoApplies, orders: [TPL_ORDER_1, TPL_ORDER_2] });
  check('重复应用保留历史锚点：两次应用 + 两笔订单仍可分别匹配（2 笔达标）', rReapply.template.ok === true && rReapply.templateRepurchaseOrders === 2 && rReapply.templateAttribution.length === 2);
}
{
  // 数量/行覆盖规则
  const oneQty = { ...TPL_ORDER_1, id: 'SO-Q1', items: [{ productId: 'p-1001', specId: 's-2jin', qty: 1, priceCents: 9900 }] };
  const threeQty = { ...TPL_ORDER_2, id: 'SO-Q3', items: [{ productId: 'p-1001', specId: 's-2jin', qty: 3, priceCents: 9900 }] };
  check('数量覆盖：订单只买 1 件 < 快照 2 件 → 不覆盖', evalSnap({ templates: TPL_USE, attributions: [ATTR], orders: [oneQty, TPL_ORDER_2] }).templateRepurchaseOrders === 1);
  check('数量覆盖：订单买 3 件 ≥ 快照 2 件 → 覆盖（向下兼容多买）', evalSnap({ templates: TPL_USE, attributions: [ATTR], orders: [threeQty, TPL_ORDER_1] }).templateRepurchaseOrders === 2);
  const splitLines = { ...TPL_ORDER_1, id: 'SO-SPLIT', items: [{ productId: 'p-1001', specId: 's-2jin', qty: 1 }, { productId: 'p-1001', specId: 's-2jin', qty: 1 }] };
  check('数量覆盖：同一订单两行同商品同规格（1+1）合并 ≥ 快照 2 → 覆盖', evalSnap({ templates: TPL_USE, attributions: [ATTR], orders: [splitLines, TPL_ORDER_2] }).templateRepurchaseOrders === 2);
  const wrongSpec = { ...TPL_ORDER_1, id: 'SO-SPEC', items: [{ productId: 'p-1001', specId: 's-5jin', qty: 2 }] };
  check('规格覆盖：同商品不同规格（s-5jin）不能覆盖 s-2jin 快照 → 不计', evalSnap({ templates: TPL_USE, attributions: [ATTR], orders: [wrongSpec, TPL_ORDER_2] }).templateRepurchaseOrders === 1);
  const multiAttr = { ...ATTR, itemsSnapshot: [{ productId: 'p-1001', specId: 's-2jin', qty: 2 }, { productId: 'p-1003', specId: 's-500g', qty: 1 }] };
  const partial = { ...TPL_ORDER_1, id: 'SO-PART', items: [{ productId: 'p-1001', specId: 's-2jin', qty: 2 }] };
  const full = { ...TPL_ORDER_2, id: 'SO-FULL', items: [{ productId: 'p-1001', specId: 's-2jin', qty: 2 }, { productId: 'p-1003', specId: 's-500g', qty: 1 }, { productId: 'p-1002', specId: 's-4box', qty: 1 }] };
  check('多商品快照：订单只覆盖其中 1 个商品 → 不计；覆盖全部（且允许额外商品）→ 计入', evalSnap({ templates: TPL_USE, attributions: [multiAttr], orders: [partial, full] }).templateRepurchaseOrders === 1 && evalSnap({ templates: TPL_USE, attributions: [multiAttr], orders: [partial, full] }).matchedOrderIds[0] === 'SO-FULL');
  const dupIdOrders = [TPL_ORDER_1, { ...TPL_ORDER_1 }, { ...TPL_ORDER_1, status: 'done' }];
  check('同一订单 id 重复出现在订单表（或重复记录）→ 只计 1 次，不能凑成 2 笔', evalSnap({ templates: TPL_USE, attributions: [ATTR], orders: dupIdOrders }).templateRepurchaseOrders === 1 && evalSnap({ templates: TPL_USE, attributions: [ATTR], orders: dupIdOrders }).template.ok === false);
  const twoAttrs = [ATTR, { ...ATTR, templateId: 'TP2', templateName: '第二清单', appliedAt: NOW - 8 * DAY - 1 }];
  const rTwoAttrOneOrder = evalSnap({ templates: TPL_USE, attributions: twoAttrs, orders: [TPL_ORDER_1] });
  check('同一订单即使同时覆盖多条归因/多张清单 → 只计 1 笔、只归属一次', rTwoAttrOneOrder.templateRepurchaseOrders === 1 && rTwoAttrOneOrder.matchedOrderIds.length === 1 && rTwoAttrOneOrder.template.matchedOrders.length === 1);
  const attrT1 = { templateId: 'TP1', templateName: 'A清单', templateCreatedAt: NOW - 10 * DAY, appliedAt: NOW - 9 * DAY, itemsSnapshot: [{ productId: 'p-1001', specId: 's-2jin', qty: 2 }] };
  const attrT2 = { templateId: 'TP2', templateName: 'B清单', templateCreatedAt: NOW - 7 * DAY, appliedAt: NOW - 6 * DAY, itemsSnapshot: [{ productId: 'p-1003', specId: 's-500g', qty: 2 }] };
  const orderB = { ...TPL_ORDER_2, id: 'SO-B', createdAt: NOW - 4 * DAY, items: [{ productId: 'p-1003', specId: 's-500g', qty: 2 }] };
  const rDiffTpl = evalSnap({ templates: [{ id: 'TP1', useCount: 1 }, { id: 'TP2', useCount: 1 }], attributions: [attrT1, attrT2], orders: [TPL_ORDER_1, orderB] });
  check('可来自不同清单：A 清单一笔 + B 清单一笔 → 2 笔达标；matchedOrders 分属 TP1/TP2', rDiffTpl.template.ok === true && rDiffTpl.templateRepurchaseOrders === 2 && rDiffTpl.template.matchedOrders.map((m) => m.templateId).sort().join(',') === 'TP1,TP2' && rDiffTpl.progress.appliedTemplates === 2);
}
{
  // 退款 / 取消 / 待付款 / 部分退款行
  for (const status of ['pending', 'canceled', 'refunded', 'partially-refunded', 'on-hold']) {
    const bad = { ...TPL_ORDER_2, id: 'SO-BAD-' + status, status };
    const r = evalSnap({ templates: TPL_USE, attributions: [ATTR], orders: [TPL_ORDER_1, bad] });
    check('清单订单 status=' + status + ' → 不计入 → 只有 1 笔 → template.ok=false', r.templateRepurchaseOrders === 1 && r.template.ok === false);
  }
  check('清单订单 done 状态计入', evalSnap({ templates: TPL_USE, attributions: [ATTR], orders: [TPL_ORDER_1, { ...TPL_ORDER_2, status: 'done' }] }).template.ok === true);
  const refundMark = (mark) => ({ ...TPL_ORDER_2, id: 'SO-REF', ...mark });
  check('清单订单带退款标记（refundedAt/afterSales refunded/fullyRefunded/refundedCents≥total）→ 均不计', [{ refundedAt: NOW - DAY }, { afterSales: [{ status: 'refunded', refundedAt: NOW - DAY }] }, { fullyRefunded: true }, { refundedCents: 19800 }, { refundStatus: 'refunded' }].every((mark) => evalSnap({ templates: TPL_USE, attributions: [ATTR], orders: [TPL_ORDER_1, refundMark(mark)] }).templateRepurchaseOrders === 1));
  const lineRefunded = { ...TPL_ORDER_2, id: 'SO-LREF', items: [{ productId: 'p-1001', specId: 's-2jin', qty: 2, refundedQty: 1 }] };
  check('行级部分退款：订单 qty2 退 1 → 可计覆盖只剩 1 < 快照 2 → 不覆盖', evalSnap({ templates: TPL_USE, attributions: [ATTR], orders: [lineRefunded] }).templateRepurchaseOrders === 0);
  const lineRefundedAll = { ...TPL_ORDER_1, id: 'SO-LALL', items: [{ productId: 'p-1001', specId: 's-2jin', qty: 2, refunded: true }] };
  const lineRefundStatus = { ...TPL_ORDER_1, id: 'SO-LST', items: [{ productId: 'p-1001', specId: 's-2jin', qty: 2, status: 'refunded' }] };
  check('行级全额退款（refunded:true / line.status=refunded）→ 该行不计、不覆盖', evalSnap({ templates: TPL_USE, attributions: [ATTR], orders: [lineRefundedAll, TPL_ORDER_2] }).templateRepurchaseOrders === 1 && evalSnap({ templates: TPL_USE, attributions: [ATTR], orders: [lineRefundStatus, TPL_ORDER_2] }).templateRepurchaseOrders === 1);
  const partialOtherLine = { ...TPL_ORDER_2, id: 'SO-PARTLINE', items: [{ productId: 'p-1001', specId: 's-2jin', qty: 2, refundedQty: 0 }, { productId: 'p-1002', specId: 's-4box', qty: 1, refundedQty: 1 }] };
  check('部分行退款但覆盖快照的行未退 → 仍可计入', evalSnap({ templates: TPL_USE, attributions: [ATTR], orders: [TPL_ORDER_1, partialOtherLine] }).templateRepurchaseOrders === 2);
  check('其他用户清单订单（userId ≠ 评估用户）不覆盖、不计', evalSnap({ templates: TPL_USE, attributions: [ATTR], orders: [TPL_ORDER_1, { ...TPL_ORDER_2, userId: 'u-other' }] }).templateRepurchaseOrders === 1);
}
{
  // 直接函数 + 归因快照缺规格/不可购处理 + 旧数据
  check('isPaidUnrefundedOrder：paid/shipped/done=true；pending/canceled/refunded/partially-refunded/空=false', ['paid', 'shipped', 'done'].every((s) => isPaidUnrefundedOrder({ status: s }) === true) && ['pending', 'canceled', 'refunded', 'partially-refunded', ''].every((s) => isPaidUnrefundedOrder({ status: s }) === false) && isPaidUnrefundedOrder(null) === false);
  check('isPaidUnrefundedOrder：带 refundedAt / afterSales refunded / fullyRefunded / 已退金额≥total → false', isPaidUnrefundedOrder({ status: 'paid', refundedAt: 1 }) === false && isPaidUnrefundedOrder({ status: 'shipped', afterSales: [{ status: 'refunded', refundedAt: 1 }] }) === false && isPaidUnrefundedOrder({ status: 'done', fullyRefunded: true }) === false && isPaidUnrefundedOrder({ status: 'paid', totalCents: 100, refundedCents: 100 }) === false && isPaidUnrefundedOrder({ status: 'paid', totalCents: 100, refundedCents: 50 }) === true);
  check('isConfirmOrderLog / isAutoOrderLog：via=confirm 或「已确认待确认采购单」→确认日志；auto 日志 true、pending 日志 false', isConfirmOrderLog({ outcome: 'auto-ordered', orderId: 'SO1', via: 'confirm', message: '自动下单 SO1' }) === true && isConfirmOrderLog({ outcome: 'auto-ordered', orderId: 'SO1', message: '已确认待确认采购单 PD1 → 订单 SO1' }) === true && isConfirmOrderLog({ outcome: 'auto-ordered', orderId: 'SO1', message: '自动下单 SO1' }) === false && isAutoOrderLog({ outcome: 'auto-ordered', orderId: 'SO1', message: '自动下单 SO1' }) === true && isAutoOrderLog({ outcome: 'auto-ordered', orderId: 'SO1', via: 'confirm', message: '自动下单 SO1' }) === false && isAutoOrderLog({ outcome: 'pending', orderId: 'SO1' }) === false);
  const noSpec = [{ productId: 'p-1001', specId: '', qty: 2 }];
  const rNoSpec = evalSnap({ templates: TPL_USE, attributions: [{ ...ATTR, itemsSnapshot: noSpec }], orders: [TPL_ORDER_1, TPL_ORDER_2] });
  check('快照缺规格：归因标 valid=false 且理由「缺少规格 specId」→ 不匹配任何订单、appliedTemplates=0、template.ok=false', rNoSpec.templateAttribution[0].valid === false && rNoSpec.templateAttribution[0].reason.includes('缺少规格') && rNoSpec.templateRepurchaseOrders === 0 && rNoSpec.progress.appliedTemplates === 0 && rNoSpec.template.invalidAttributions.length === 1 && rNoSpec.template.ok === false);
  check('快照缺规格：理由提示「清单应用归因无效」并说明需真实订单', rNoSpec.template.reason.includes('归因无效') && rNoSpec.template.reason.includes('缺少规格') && rNoSpec.template.ok === false);
  const badSnapshots = [
    [{ productId: '', specId: 's-2jin', qty: 2 }],
    [{ productId: 'p-1001', specId: 's-2jin', qty: 0 }],
    [{ productId: 'p-1001', specId: 's-2jin', qty: 1.5 }],
    [{ productId: 'p-1001', specId: 's-2jin', qty: -2 }],
    [],
    ['bad'],
  ];
  check('快照校验：缺商品 / 数量 0 / 非整数 / 负数 / 空快照 / 非对象条目 → 均标 valid=false 且不匹配', badSnapshots.every((snapshot) => { const rr = evalSnap({ templates: TPL_USE, attributions: [{ ...ATTR, itemsSnapshot: snapshot }], orders: [TPL_ORDER_1, TPL_ORDER_2] }); return rr.templateRepurchaseOrders === 0 && rr.templateAttribution.length === 1 && rr.templateAttribution[0].valid === false && rr.template.ok === false; }));
  check('归因缺 appliedAt / 缺 templateId / 格式非法（null、字符串）→ valid=false 不计', [ { ...ATTR, appliedAt: undefined }, { ...ATTR, appliedAt: 0 }, { ...ATTR, templateId: '' }, null, 'bad' ].every((record) => { const rr = evalSnap({ templates: TPL_USE, attributions: [record], orders: [TPL_ORDER_1, TPL_ORDER_2] }); return rr.templateRepurchaseOrders === 0 && rr.templateAttribution[0].valid === false && rr.template.ok === false; }));
  const otherAttr = { ...ATTR, userId: 'u-other' };
  check('其他用户的归因记录（userId ≠ 评估用户）→ valid=false「其他用户」、不计', (() => { const rr = evalSnap({ templates: TPL_USE, attributions: [otherAttr], orders: [TPL_ORDER_1, TPL_ORDER_2] }); return rr.templateRepurchaseOrders === 0 && rr.templateAttribution[0].valid === false && rr.templateAttribution[0].reason.includes('其他用户'); })());
  const unavailableAttr = { ...ATTR, itemsSnapshot: [{ productId: 'p-1001', specId: 's-2jin', qty: 2 }, { productId: 'p-9999', specId: 's-x', qty: 1 }] };
  const rUnavail = evalSnap({ templates: TPL_USE, attributions: [unavailableAttr], orders: [TPL_ORDER_1, TPL_ORDER_2] });
  check('快照含已不存在/不可购商品（任何订单都无法覆盖）→ valid 但不匹配、0 笔、safe fail-closed', rUnavail.templateAttribution[0].valid === true && rUnavail.templateRepurchaseOrders === 0 && rUnavail.template.ok === false && rUnavail.template.reason.includes('0/2'));
  const rLegacy = evalSnap({ plans: [ACTIVE_PLAN], orders: [AUTO_ORDER, TPL_ORDER_1, TPL_ORDER_2], templates: [{ id: 'TP1', name: '老清单', useCount: 8 }] });
  check('旧用户只有 useCount 与真实订单、没有归因记录 → 清单复购不计（fail-closed，不事后补归因）', rLegacy.template.ok === false && rLegacy.templateRepurchaseOrders === 0 && rLegacy.eligible === false && rLegacy.progress.appliedTemplates === 0);
  check('归因去重合并：快照同商品同规格两行（1+1）合并为需 2 件；只买 1 件的订单不覆盖', (() => { const rr = evalSnap({ templates: TPL_USE, attributions: [{ ...ATTR, itemsSnapshot: [{ productId: 'p-1001', specId: 's-2jin', qty: 1 }, { productId: 'p-1001', specId: 's-2jin', qty: 1 }] }], orders: [{ ...TPL_ORDER_1, id: 'SO-ONE', items: [{ productId: 'p-1001', specId: 's-2jin', qty: 1 }] }, TPL_ORDER_2] }); return rr.templateRepurchaseOrders === 1 && rr.templateAttribution[0].itemsSnapshot.length === 1 && rr.templateAttribution[0].itemsSnapshot[0].qty === 2; })());
  check('订单缺 items / 空 items → 不覆盖任何快照（但若为真实自动订单仍可计自动资格）', (() => { const rr = evalSnap({ plans: [ACTIVE_PLAN], attributions: [ATTR], orders: [{ ...TPL_ORDER_1, items: undefined }, { ...TPL_ORDER_2, items: [] }, AUTO_ORDER] }); return rr.templateRepurchaseOrders === 0 && rr.autoPlan.ok === true; })());
  check('normalizeTemplateAttribution 导出：规范化快照并给 valid/reason', normalizeTemplateAttribution(ATTR, 0, 'u-x').valid === true && normalizeTemplateAttribution({ ...ATTR, itemsSnapshot: noSpec }, 0, 'u-x').valid === false && normalizeTemplateAttribution(null, 0, 'u-x').valid === false);
  check('脏数据安全默认：orders 含 null/数字/字符串、attributions 对象/字符串、plans 缺字段 → 不抛异常且 eligible=false', (() => { const rr = evaluateLongTermSelfUseEligibility({ plans: [null, 7, { status: 'active', action: 'auto' }], logs: 'x', orders: [null, 'bad', 5], pending: undefined, templates: null, attributions: 'nope' }, { now: NOW, userId: 'u-x' }); return rr.eligible === false && rr.autoPlan.ok === false && rr.template.ok === false; })());
}
{
  // 真实存储只读 + 空 userId
  clearData([PLANS_KEY, ORDERS_KEY, PENDING_KEY, LOGS_KEY, TPL_KEY, ATTR_KEY, NOTIFY_KEY]);
  const before = JSON.stringify(Array.from(fakeLocal.backing.entries()));
  const r = getLongTermSelfUseEligibility(USER, { now: NOW });
  const after = JSON.stringify(Array.from(fakeLocal.backing.entries()));
  check('getLongTermSelfUseEligibility 空账号：eligible=false，generatedAt=注入 now，rulesRevision 正确', r.eligible === false && r.generatedAt === NOW && r.userId === USER && r.rulesRevision === ELIGIBILITY_RULES_REVISION && r.templateRepurchaseOrders === 0);
  check('只读：资格函数调用前后 localStorage 逐字节不变（不写任何键）', before === after);
  const savedSession = fakeLocal.getItem('sxg:session');
  fakeLocal.removeItem('sxg:session');
  const rEmpty = getLongTermSelfUseEligibility('', { now: NOW });
  fakeLocal.setItem('sxg:session', savedSession);
  check('userId 为空且无会话 → eligible=false，reasons 含「缺少用户标识」', rEmpty.eligible === false && rEmpty.reasons.some((x) => x.includes('缺少用户标识')));
  const rFallback = getLongTermSelfUseEligibility('', { now: NOW });
  check('userId 为空但存在登录会话 → 回退当前会话 userId（不误报缺少标识）', rFallback.userId === USER && !rFallback.reasons.some((x) => x.includes('缺少用户标识')));
  // 真实存储：写入计划 + 真实已支付自动订单 + 归因 + 2 笔真实清单订单 + useCount=99（展示）
  const storedPlan = { ...ACTIVE_PLAN, autoOrderCount: 0 };
  const own = (order) => ({ ...order, userId: USER });
  setP(PLANS_KEY, [storedPlan]);
  setP(ORDERS_KEY, [own(AUTO_ORDER), own(TPL_ORDER_1), own(TPL_ORDER_2)]);
  setP(TPL_KEY, [{ id: 'TP1', name: '真实清单', useCount: 99, createdAt: ATTR.templateCreatedAt, items: [] }]);
  setP(ATTR_KEY, [ATTR]);
  const r2 = getLongTermSelfUseEligibility(USER, { now: NOW });
  check('真实存储：计划 + 真实订单 + 归因 → eligible=true，userId 正确，templateRepurchaseOrders=2', r2.eligible === true && r2.userId === USER && r2.template.templatesCount === 1 && r2.templateRepurchaseOrders === 2 && r2.autoPlan.activeUnconditionalAutoPlans[0].planId === 'PL1' && r2.matchedOrderIds.length === 2);
  // 移除真实清单订单（只留 useCount=99 + 归因）→ 立即失效
  setP(ORDERS_KEY, [own(AUTO_ORDER)]);
  const r3 = getLongTermSelfUseEligibility(USER, { now: NOW });
  check('真实存储：撤掉清单真实订单（useCount 仍 99）→ eligible=false，templateRepurchaseOrders=0，progress.matchedOrders=0/2', r3.eligible === false && r3.templateRepurchaseOrders === 0 && r3.template.maxUseCount === 99 && r3.progress.matchedOrders === 0 && r3.progress.required === 2 && r3.autoPlan.ok === true);
  clearData([PLANS_KEY, ORDERS_KEY, TPL_KEY, ATTR_KEY]);
}

/* ================================================================== *
 * B. 计划保价
 * ================================================================== */
group('B. 计划保价：min(市场模拟价, 当期目录/规格价)（纯函数 + 决策 + 真实下单）');
check('保价纯函数：市价 12000 > 目录 9900 → 9900', protectedUnitPriceCents(12000, 9900) === 9900);
check('保价纯函数：市价 8000 < 目录 9900 → 保留低价 8000', protectedUnitPriceCents(8000, 9900) === 8000);
check('保价纯函数：市价 = 目录 → 原价', protectedUnitPriceCents(9900, 9900) === 9900);
check('保价纯函数：目录不可得（null/undefined/NaN/负数）→ 回退原市价', protectedUnitPriceCents(5000, null) === 5000 && protectedUnitPriceCents(5000, undefined) === 5000 && protectedUnitPriceCents(5000, NaN) === 5000 && protectedUnitPriceCents(5000, -1) === 5000);
check('保价纯函数：不低于 0（负市价→0；目录 0 → 0）', protectedUnitPriceCents(-100, 9900) === 0 && protectedUnitPriceCents(12000, 0) === 0 && protectedUnitPriceCents('abc', 9900) === 0);
{
  const raw = { priceCents: 12000, listPriceCents: 9900, originPriceCents: 15800, stock: 10, inStock: true, specLabel: '2斤' };
  const eff = applyPriceProtection(raw, 9900);
  check('applyPriceProtection：高价被压到目录价，保留 marketPriceCents/priceProtected/priceDeltaCents', eff.priceCents === 9900 && eff.marketPriceCents === 12000 && eff.catalogPriceCents === 9900 && eff.priceProtected === true && eff.priceDeltaCents === 0 && raw.priceCents === 12000);
  const low = applyPriceProtection({ ...raw, priceCents: 8000 }, 9900);
  check('applyPriceProtection：低价照常保留且 priceProtected=false', low.priceCents === 8000 && low.priceProtected === false && low.priceDeltaCents === -1900);
  const noCatalog = applyPriceProtection({ ...raw, priceCents: 12000 }, null);
  check('applyPriceProtection：目录不可得 → 原价、priceProtected=false', noCatalog.priceCents === 12000 && noCatalog.priceProtected === false && noCatalog.catalogPriceCents === null);
}
check('isUnconditionalConditions：null / 空对象 / mode=none / 空 items → true', isUnconditionalConditions(null) === true && isUnconditionalConditions({}) === true && isUnconditionalConditions({ mode: 'none', items: [{ kind: 'price' }] }) === true && isUnconditionalConditions({ mode: 'all', items: [] }) === true);
check('isUnconditionalConditions：含 price / stock / rating 任一条件 → false', isUnconditionalConditions({ mode: 'all', items: [{ kind: 'price', op: '<=', value: 100 }] }) === false && isUnconditionalConditions({ mode: 'any', items: [{ kind: 'stock', op: 'in_stock' }] }) === false && isUnconditionalConditions({ mode: 'all', items: [{ kind: 'rating', op: '>=', value: 95 }] }) === false);
check('isUnconditionalConditions：items 里的非对象/无 kind 垃圾项不算有效筛选', isUnconditionalConditions({ mode: 'all', items: [null, 'x', {}, { kind: '' }] }) === true);
check('evaluateConditions：mode=none 即使有残留 items 也按无条件成立', evaluateConditions({ conditions: { mode: 'none', items: [{ kind: 'price', op: '<=', value: 1 }] } }, { market: { priceCents: 9999 } }).ok === true);
{
  const base = { ...createEmptyPlan('u-1'), id: 'PL1', name: '保价用例', qty: 2, action: PLAN_ACTION.auto, guards: { budgetCents: 50000, autoMaxCents: 50000 } };
  const marketHigh = { priceCents: 12000, stock: 10, inStock: true, rating: 98, reviewCount: 100 };
  const dHigh = decide({ plan: base, context: { market: marketHigh, nowTs: 0 }, unitPriceCents: 12000, catalogPriceCents: 9900 });
  check('decide：市价高于目录 → unitPriceCents=目录价 9900，total=19800，priceProtected=true', dHigh.unitPriceCents === 9900 && dHigh.totalCents === 19800 && dHigh.priceProtected === true && dHigh.marketPriceCents === 12000 && dHigh.action === 'auto');
  const dLow = decide({ plan: base, context: { market: { ...marketHigh, priceCents: 8000 } }, unitPriceCents: 8000, catalogPriceCents: 9900 });
  check('decide：市价低于目录 → unitPriceCents=市价 8000，total=16000，priceProtected=false', dLow.unitPriceCents === 8000 && dLow.totalCents === 16000 && dLow.priceProtected === false);
  const dOld = decide({ plan: base, context: { market: marketHigh }, unitPriceCents: 12000, catalogPriceCents: null });
  check('decide：目录不可得 → 回退原逻辑（12000×2）', dOld.unitPriceCents === 12000 && dOld.totalCents === 24000 && dOld.priceProtected === false);
  const withPrice = { ...base, conditions: { mode: 'all', items: [{ kind: 'price', op: '<=', value: 11000 }] } };
  const dCond = decide({ plan: withPrice, context: { market: marketHigh }, unitPriceCents: 12000, catalogPriceCents: 9900 });
  check('decide：价格条件按保价后的到手价求值（阈值 11000，市价 12000→保价 9900 成立）', dCond.action === 'auto' && dCond.matched === true && dCond.results[0].ok === true);
  const tight = { ...base, conditions: { mode: 'all', items: [{ kind: 'price', op: '<=', value: 9500 }] } };
  const dTight = decide({ plan: tight, context: { market: marketHigh }, unitPriceCents: 12000, catalogPriceCents: 9900 });
  check('decide：保价后 9900 仍高于阈值 9500 → 条件不满足跳过', dTight.action === 'skip' && dTight.skipReason === 'condition-unmet');
  const budgeted = { ...base, guards: { budgetCents: 19000, autoMaxCents: 19000 } };
  const dBudget = decide({ plan: budgeted, context: { market: marketHigh }, unitPriceCents: 12000, catalogPriceCents: 9900 });
  check('decide：保价不绕过预算硬保护（保价后 19800 > 预算 19000 → budget-exceeded）', dBudget.action === 'skip' && dBudget.skipReason === 'budget-exceeded');
  const autoCap = { ...base, guards: { budgetCents: 50000, autoMaxCents: 19000 } };
  const dCap = decide({ plan: autoCap, context: { market: marketHigh }, unitPriceCents: 12000, catalogPriceCents: 9900 });
  check('decide：保价后仍超过自动上限 → 降级为待确认（confirm），单价仍为保价 9900', dCap.action === 'confirm' && dCap.unitPriceCents === 9900 && dCap.totalCents === 19800);
}
{
  // planCycle：逐周期保价
  const plan = {
    ...createEmptyPlan('u-1'), id: 'PL2', name: '保价补跑', qty: 1, status: PLAN_STATUS.active, action: PLAN_ACTION.auto,
    guards: { budgetCents: 0, autoMaxCents: 0 }, schedule: { kind: 'interval', everyDays: 7, hour: 9, leadDays: 0, weekday: 3, monthDay: 1 },
    nextRunAt: 0, lastRunAt: null, lastPurchasedAt: null, conditions: { mode: 'none', items: [] },
  };
  const cycle = planCycle(plan, {
    nowTs: 30 * DAY_MS, baseTs: 0, product: product1001, catalogPriceCents: CATALOG_1001,
    marketAt: (day) => marketSnapshot(product1001, { day, specId: 's-2jin' }),
  });
  const allProtected = cycle.decisions.every((d) => d.unitPriceCents === protectedUnitPriceCents(marketSnapshot(product1001, { day: d.day, specId: 's-2jin' }).priceCents, CATALOG_1001));
  check('planCycle：每个补跑周期的成交单价都 ≤ 目录价且等于 min(市价, 目录价)', cycle.decisions.length >= 4 && allProtected && cycle.decisions.every((d) => d.totalCents === d.unitPriceCents * d.qty));
  const confirmCycle = planCycle({ ...plan, action: PLAN_ACTION.confirm }, { nowTs: 8 * DAY_MS, baseTs: 0, product: product1001, catalogPriceCents: CATALOG_1001, marketAt: (day) => marketSnapshot(product1001, { day, specId: 's-2jin' }) });
  check('planCycle：待确认档决策同样保价，且不推进 lastPurchasedAt', confirmCycle.decisions.every((d) => d.action === 'confirm' && d.unitPriceCents <= CATALOG_1001) && confirmCycle.lastPurchasedAt === null);
  const legacyCycle = planCycle(plan, { nowTs: 8 * DAY_MS, baseTs: 0, product: product1001, marketAt: (day) => marketSnapshot(product1001, { day, specId: 's-2jin' }) });
  check('planCycle：不传目录价（旧调用）→ 回退裸市价逻辑，仍能产出决策', legacyCycle.decisions.length >= 2);
}
{
  // 真实 API 下单：高价日按目录价成交
  await clearPlanState();
  const draft = { ...applyUnconditionalAutoPreset(createEmptyPlan(USER), { weekday: 4 }), name: '保价·高价日', productId: 'p-1001', specId: 's-2jin', qty: 1, schedule: { kind: 'once', offsetDays: HIGH_DAY, hour: 0, leadDays: 0 }, guards: { budgetCents: 50000, autoMaxCents: 50000 } };
  const saved = await planApi.savePlan(draft);
  check('高价日计划保存成功（once 指定日期，自动下单）', saved.ok === true && saved.data.plan.action === 'auto', saved.error && saved.error.message);
  await planApi.advanceClock(HIGH_DAY);
  const rawHigh = marketSnapshot(product1001, { day: HIGH_DAY, specId: 's-2jin' }).priceCents;
  check('前置：触发日裸市价确实高于目录价', rawHigh > CATALOG_1001);
  const o1 = orders();
  check('自动下单真实成交：订单 1 笔、状态 paid、商品 p-1001', o1.length === 1 && o1[0].status === 'paid' && o1[0].items[0].productId === 'p-1001');
  check('计划保价生效：订单行单价=目录价 9900（而非裸市价），totalCents=9900', o1.length === 1 && o1[0].items[0].priceCents === CATALOG_1001 && o1[0].totalCents === CATALOG_1001);
  check('订单金额 ≤ 裸市价（平台让利保价）', o1.length === 1 && o1[0].totalCents < rawHigh);
  const rawPlan = plans().find((p) => p.id === saved.data.plan.id);
  check('计划记录：lastUnitPriceCents=9900、autoOrderCount=1、lastAutoOrderAt=周期时刻、lastPurchasedAt 推进', rawPlan.lastUnitPriceCents === CATALOG_1001 && rawPlan.autoOrderCount === 1 && rawPlan.lastAutoOrderAt === rawPlan.lastPurchasedAt && rawPlan.lastPurchasedAt > 0);
  check('自动下单日志：outcome=auto-ordered、orderId 对应、via 非 confirm', logs().some((l) => l.outcome === 'auto-ordered' && l.orderId === o1[0].id && l.planId === saved.data.plan.id && l.via !== 'confirm'));
  // 一次性任务成交后已自动 done（不再 active），资格口径要求 active 计划；
  // 这里用纯快照把它视作 active，验证真实落库的保价订单 + 自动下单日志能被资格函数识别为 1 次成功自动下单。
  const eligActive = evaluateLongTermSelfUseEligibility({ plans: [{ ...rawPlan, status: 'active' }], logs: logs(), orders: o1, pending: pendings() }, { now: rawPlan.lastAutoOrderAt });
  check('保价自动订单 + 自动下单日志被资格函数识别为 1 次成功自动下单（active 计划：autoPlan.ok=true、recent=1）', eligActive.autoPlan.ok === true && eligActive.autoPlan.autoOrdersTotal === 1 && eligActive.autoPlan.autoOrdersRecent === 1);
  check('一次性任务 done 后不再计入 active 资格（getLongTermSelfUseEligibility：autoPlan.ok=false）', getLongTermSelfUseEligibility(USER).autoPlan.ok === false);
}
{
  // 真实 API 下单：低价日照常享受市场低价
  await clearPlanState();
  const draft = { ...applyUnconditionalAutoPreset(createEmptyPlan(USER), { weekday: 4 }), name: '保价·低价日', productId: 'p-1001', specId: 's-2jin', qty: 1, schedule: { kind: 'once', offsetDays: LOW_DAY, hour: 0, leadDays: 0 }, guards: { budgetCents: 50000, autoMaxCents: 50000 } };
  const saved = await planApi.savePlan(draft);
  await planApi.advanceClock(LOW_DAY);
  const rawLow = marketSnapshot(product1001, { day: LOW_DAY, specId: 's-2jin' }).priceCents;
  const o2 = orders();
  check('前置：触发日裸市价确实低于目录价', rawLow < CATALOG_1001 && saved.ok === true);
  check('计划保价保留低价：订单成交价=裸市价（低于目录价），total=裸市价', o2.length === 1 && o2[0].items[0].priceCents === rawLow && o2[0].totalCents === rawLow);
}

/* ================================================================== *
 * C. 待确认采购单：7 天有效期 / 未确认不视同已购 / 确认时保价 / 旧数据兼容
 * ================================================================== */
group('C. 待确认保护：pending 7 天有效期 + 过期拒确认/清扫/通知 + 未确认不推进 lastPurchasedAt + 确认再保价');
check('TTL 常量：PENDING_TTL_DAYS=7，PENDING_TTL_MS=7×DAY_MS，plan-api 导出同口径', PENDING_TTL_DAYS === 7 && PENDING_TTL_MS === 7 * DAY_MS && planApiModule.PENDING_TTL_MS === PENDING_TTL_MS);
const confirmDraft = () => ({
  ...applyUnconditionalAutoPreset(createEmptyPlan(USER), { weekday: 4 }),
  name: '待确认·牛奶', productId: 'p-1001', specId: 's-2jin', qty: 2,
  schedule: { kind: 'interval', everyDays: 30, hour: 9, leadDays: 0 },
  action: PLAN_ACTION.confirm, guards: { budgetCents: 0, autoMaxCents: 0 },
});
{
  await clearPlanState();
  const saved = await planApi.savePlan(confirmDraft());
  const check1 = await planApi.runCheck({});
  check('待确认档 runCheck：生成 1 张待确认单、0 笔订单', check1.ok === true && check1.data.pendings.length === 1 && orders().length === 0);
  const pd = check1.data.pendings[0];
  const clockNowTs = clockNow((await planApi.getClock()).data.clock);
  check('待确认单字段：status=open、createdAt=生成时刻、expiresAt=createdAt+7天', pd.status === 'open' && pd.createdAt === clockNowTs && pd.expiresAt === pd.createdAt + PENDING_TTL_MS);
  check('待确认单字段：保价单价 9900（市价 11264→目录价）、total 19800、priceProtected=true、catalogPriceCents=9900', pd.unitPriceCents === 9900 && pd.totalCents === 19800 && pd.priceProtected === true && pd.catalogPriceCents === 9900 && pd.marketPriceCents > 9900);
  let rawPlan = plans().find((p) => p.id === saved.data.plan.id);
  check('未确认：计划 lastPurchasedAt 保持 null、runCount=0、autoOrderCount=0、spentCents=0', rawPlan.lastPurchasedAt === null && (rawPlan.runCount || 0) === 0 && (rawPlan.autoOrderCount || 0) === 0 && (rawPlan.spentCents || 0) === 0);
  check('planCount 角标：待确认 1 张', (await planApi.planCount()).data.pendingCount === 1);
  const overview0 = await planApi.getOverview();
  check('getOverview：pending 含该单并带 pendingTtlDays=7、expiredPending 为空', overview0.data.pending.length === 1 && overview0.data.pending[0].id === pd.id && overview0.data.pendingTtlDays === 7 && overview0.data.expiredPending.length === 0);
  // 过期前 1ms 仍可确认
  const beforeExpiry = await planApi.confirmPending(pd.id, { now: pd.expiresAt - 1 });
  check('有效期边界：expiresAt-1ms 确认成功 → 生成订单', beforeExpiry.ok === true && orders().length === 1, beforeExpiry.error && beforeExpiry.error.message);
  check('确认成交：订单行单价=待确认单价 9900、total=19800（确认时再按目录价保价）', beforeExpiry.ok === true && orders()[0].items[0].priceCents === 9900 && orders()[0].totalCents === 19800 && beforeExpiry.data.totalCents === 19800);
  rawPlan = plans().find((p) => p.id === saved.data.plan.id);
  check('确认成功后才计已购：lastPurchasedAt=待确认周期时刻、runCount=1、spentCents=19800、lastUnitPriceCents=9900', rawPlan.lastPurchasedAt === pd.at && rawPlan.runCount === 1 && rawPlan.spentCents === 19800 && rawPlan.lastUnitPriceCents === 9900);
  check('确认待确认单不计入自动下单次数：autoOrderCount 仍为 0', (rawPlan.autoOrderCount || 0) === 0);
  const confirmLog = logs().find((l) => l.outcome === 'auto-ordered' && l.orderId === orders()[0].id);
  check('确认日志：via=confirm 且 isAutoOrderLog=false（资格函数不会误算自动下单）', confirmLog && confirmLog.via === 'confirm' && isAutoOrderLog(confirmLog) === false);
  const confirmedPending = pendings().find((p) => p.id === pd.id);
  check('确认后待确认单：status=confirmed、orderId 指向订单、confirmedAt 写入', confirmedPending.status === 'confirmed' && confirmedPending.orderId === orders()[0].id && confirmedPending.confirmedAt === pd.expiresAt - 1);
  const again = await planApi.confirmPending(pd.id);
  check('已确认的待确认单不可重复确认（PENDING_NOT_FOUND）', again.ok === false && again.error.code === 'PENDING_NOT_FOUND' && orders().length === 1);
}
{
  // 过期边界：now = expiresAt → 拒绝确认，标记 expired，写日志 + 通知
  await clearPlanState();
  const saved = await planApi.savePlan(confirmDraft());
  const check1 = await planApi.runCheck({});
  const pd = check1.data.pendings[0];
  const expiredAttempt = await planApi.confirmPending(pd.id, { now: pd.expiresAt });
  check('过期边界：now=expiresAt 确认被拒（PENDING_EXPIRED），不生成订单', expiredAttempt.ok === false && expiredAttempt.error.code === 'PENDING_EXPIRED' && orders().length === 0);
  check('过期错误文案：提示已过期/不再可确认下单', expiredAttempt.error.message.includes('已过期') && expiredAttempt.error.message.includes('不再可确认下单'));
  const stored = pendings().find((p) => p.id === pd.id);
  check('过期落库：status=expired、expiredAt=now、updatedAt=now', stored.status === 'expired' && stored.expiredAt === pd.expiresAt && stored.updatedAt === pd.expiresAt);
  const expLog = logs().find((l) => l.outcome === 'expired' && l.planId === saved.data.plan.id);
  check('过期执行日志：outcome=expired、写明待确认单 id 与「过期失效不再可确认下单」', !!expLog && expLog.message.includes(pd.id) && expLog.message.includes('过期失效') && expLog.message.includes('不再可确认下单'));
  const notes = P(NOTIFY_KEY) || [];
  check('过期通知买家：sxg:notifications 含 plan-pending-expired 通知（to=买家、含待确认单 id）', notes.some((n) => n.to === USER && n.type === 'plan-pending-expired' && n.title.includes('过期') && n.body.includes(pd.id)));
  const rawPlan = plans().find((p) => p.id === saved.data.plan.id);
  check('过期不视同已购：计划 lastPurchasedAt 仍 null、runCount=0、spentCents=0', rawPlan.lastPurchasedAt === null && (rawPlan.runCount || 0) === 0 && (rawPlan.spentCents || 0) === 0);
  const again = await planApi.confirmPending(pd.id, { now: pd.expiresAt + 5 * DAY_MS });
  check('已过期单再次确认：仍拒 PENDING_EXPIRED，订单仍 0', again.ok === false && again.error.code === 'PENDING_EXPIRED' && orders().length === 0);
  const dismiss = await planApi.dismissPending(pd.id);
  check('已过期单不可再 dismiss（PENDING_EXPIRED）', dismiss.ok === false && dismiss.error.code === 'PENDING_EXPIRED');
  const overview = await planApi.getOverview();
  check('列表可见：getOverview 的 pending 为空、expiredPending 含该过期单、stats.pendingCount=0', overview.ok === true && overview.data.pending.length === 0 && overview.data.expiredPending.some((p) => p.id === pd.id) && overview.data.stats.pendingCount === 0);
  check('planCount 角标：过期单不计入待确认数量（0）', (await planApi.planCount()).data.pendingCount === 0);
}
{
  // 旧 pending（无 createdAt/expiresAt）：按 at 判断；按确认时再保价
  await clearPlanState();
  const clock = (await planApi.getClock()).data;
  const nowTs = clock.nowTs;
  const saved = await planApi.savePlan(confirmDraft());
  const planId = saved.data.plan.id;
  const legacyBase = { planId, planName: '待确认·牛奶', productId: 'p-1001', specId: 's-2jin', title: '有机东北大米 5kg', emoji: '🍚', specLabel: '2斤', qty: 1, reason: '旧数据', matchedSummary: [], clockDay: 0, status: 'open' };
  setP(PENDING_KEY, [
    { ...legacyBase, id: 'PDLEGACY0001', at: nowTs - 8 * DAY_MS, unitPriceCents: 12000, totalCents: 12000 },
    { ...legacyBase, id: 'PDLEGACY0002', at: nowTs - 2 * DAY_MS, unitPriceCents: 12000, totalCents: 12000 },
    { ...legacyBase, id: 'PDLEGACY0003', at: nowTs - 1 * DAY_MS, qty: 2, totalCents: 16000, unitPriceCents: undefined },
  ]);
  check('旧 pending 过期判定：pendingExpiresAt 回退 at+7天；缺字段安全', planApiModule.pendingExpiresAt(pendings()[0]) === nowTs - 8 * DAY_MS + PENDING_TTL_MS && planApiModule.isPendingExpired(pendings()[0], nowTs) === true && planApiModule.isPendingExpired(pendings()[1], nowTs) === false);
  check('旧 pending：planCount 不计入已过期的那张（未过期 2 张）', (await planApi.planCount()).data.pendingCount === 2);
  const exp = await planApi.confirmPending('PDLEGACY0001');
  check('旧 pending 超过 7 天（按 at）→ 拒确认 PENDING_EXPIRED，并标记 expired', exp.ok === false && exp.error.code === 'PENDING_EXPIRED' && pendings().find((p) => p.id === 'PDLEGACY0001').status === 'expired' && orders().length === 0);
  const ok1 = await planApi.confirmPending('PDLEGACY0002');
  check('旧 pending 2 天前（无 createdAt/expiresAt）→ 可确认，且确认时按当前目录价 9900 保价（原单价 12000）', ok1.ok === true && orders().length === 1 && orders()[0].items[0].priceCents === 9900 && orders()[0].totalCents === 9900 && ok1.data.priceProtected === true);
  const ok2 = await planApi.confirmPending('PDLEGACY0003');
  check('旧 pending 缺 unitPriceCents（仅 totalCents/qty）→ 反推单价 8000，确认成交 total=16000（低于目录价不抬价）', ok2.ok === true && orders().length === 2 && orders()[0].items[0].priceCents === 8000 && orders()[0].totalCents === 16000);
  const ok3 = await planApi.dismissPending('PDLEGACY0002');
  check('旧 pending 已确认后再 dismiss → PENDING_NOT_FOUND', ok3.ok === false && ok3.error.code === 'PENDING_NOT_FOUND');
}
{
  // 推进时钟触发清扫：到期未确认 → 自动过期、通知、不再可确认；且 runCheck 不再因旧单重复生成
  await clearPlanState();
  const saved = await planApi.savePlan(confirmDraft());
  const check1 = await planApi.runCheck({});
  const pd = check1.data.pendings[0];
  await planApi.advanceClock(8, { runCheck: false });
  const countBeforeSweep = await planApi.planCount({});
  check('推进 8 天后：planCount 只读口径已不计过期单（pendingCount=0）', countBeforeSweep.data.pendingCount === 0);
  check('清扫前存储中仍为 open（只读 planCount 不写库）', pendings().find((p) => p.id === pd.id).status === 'open');
  const overview = await planApi.getOverview();
  check('getOverview 读取即清扫：pending 为空、expiredPending 含该单、stats.pendingCount=0', overview.data.pending.length === 0 && overview.data.expiredPending.some((p) => p.id === pd.id) && overview.data.stats.pendingCount === 0);
  check('清扫落库：status=expired、写 expired 日志、发过期通知', pendings().find((p) => p.id === pd.id).status === 'expired' && logs().some((l) => l.outcome === 'expired' && l.planId === saved.data.plan.id) && (P(NOTIFY_KEY) || []).some((n) => n.type === 'plan-pending-expired' && n.body.includes(pd.id)));
  const late = await planApi.confirmPending(pd.id);
  check('过期后（时钟已推进 8 天）确认被拒：PENDING_EXPIRED，订单 0', late.ok === false && late.error.code === 'PENDING_EXPIRED' && orders().length === 0);
  const check2 = await planApi.runCheck({});
  check('runCheck 同样清扫：已过期的单不再可确认、不会变成订单（executed=0）', check2.ok === true && check2.data.executed.length === 0 && orders().length === 0);
}

/* ================================================================== *
 * D. 默认「无忧自动定期购」预设与保存
 * ================================================================== */
group('D. 默认预设与保存：无条件 + 每周 + auto + 预算/自动上限保护；条件型计划仍可用');
{
  const empty = createEmptyPlan(USER);
  const preset = applyUnconditionalAutoPreset(empty);
  check('预设：清除全部筛选（mode=none、items=[]）+ 动作 auto + 周期 weekly', preset.conditions.mode === 'none' && preset.conditions.items.length === 0 && preset.action === PLAN_ACTION.auto && preset.schedule.kind === 'weekly');
  check('预设：默认预算/自动上限保护 50000/20000（autoMax ≤ budget）', preset.guards.budgetCents === 50000 && preset.guards.autoMaxCents === 20000);
  check('预设不修改入参（空计划仍为 confirm/all）', empty.action === PLAN_ACTION.confirm && empty.conditions.mode === 'all');
  const conditional = { ...empty, name: '降价再买', productId: 'p-1001', specId: 's-2jin', qty: 3, conditions: { mode: 'all', items: [createCondition('price', { op: '<=', value: 8800 }), createCondition('stock', { op: 'in_stock' })] }, action: PLAN_ACTION.confirm, guards: { budgetCents: 30000, autoMaxCents: 10000 }, schedule: { kind: 'monthly', weekday: 5, monthDay: 10, everyDays: 7, hour: 10, leadDays: 2 } };
  const converted = applyUnconditionalAutoPreset(conditional);
  check('预设转换条件型计划：条件清空为 none、动作改 auto、周期改每周（保留星期/时刻/提前天数）', converted.conditions.mode === 'none' && converted.conditions.items.length === 0 && converted.action === PLAN_ACTION.auto && converted.schedule.kind === 'weekly' && converted.schedule.weekday === 5 && converted.schedule.hour === 10 && converted.schedule.leadDays === 2);
  check('预设转换：保留用户已设的单次预算/自动上限保护（30000/10000）', converted.guards.budgetCents === 30000 && converted.guards.autoMaxCents === 10000);
  check('预设转换：不修改原计划（条件型仍保留 2 条条件）', conditional.conditions.items.length === 2 && conditional.action === PLAN_ACTION.confirm);
  const unlimited = applyUnconditionalAutoPreset({ ...conditional, guards: { budgetCents: 0, autoMaxCents: 0 } });
  check('预设转换：原计划预算/上限为 0（不限）→ 补默认保护 50000/20000', unlimited.guards.budgetCents === 50000 && unlimited.guards.autoMaxCents === 20000);
  const badGuards = applyUnconditionalAutoPreset({ ...conditional, guards: { budgetCents: 10000, autoMaxCents: 20000 } });
  check('预设转换：原守卫非法（autoMax>budget）→ 回退默认保护', badGuards.guards.budgetCents === 50000 && badGuards.guards.autoMaxCents === 20000);
  const fresh = createUnconditionalAutoPlan(USER, { name: '每周囤米', productId: 'p-1001', specId: 's-2jin', qty: 2 }, { weekday: 5 });
  check('createUnconditionalAutoPlan：直接产出可校验的预设草稿（weekday=5、validatePlan 通过）', validatePlan(fresh) === null && fresh.action === 'auto' && fresh.conditions.mode === 'none' && fresh.schedule.weekday === 5 && fresh.qty === 2);
  const normalized = normalizePlan({ ...fresh, conditions: { mode: 'none', items: [{ id: 'c1', kind: 'price', op: '<=', value: 5000 }] } });
  check('normalizePlan 保留 mode=none 并清空残留条件项', normalized.conditions.mode === 'none' && normalized.conditions.items.length === 0);
  const normalizedAll = normalizePlan({ ...fresh, conditions: { mode: 'all', items: [{ id: 'c1', kind: 'price', op: '<=', value: 5000 }] } });
  check('normalizePlan：普通条件型计划不受影响（mode=all、items 保留）', normalizedAll.conditions.mode === 'all' && normalizedAll.conditions.items.length === 1 && normalizedAll.conditions.items[0].kind === 'price');
}
{
  // 真实保存：recommendDraft / addFromProduct / 条件型 / 编辑保留
  await clearPlanState();
  const product1004 = (P('sxg:products') || []).find((item) => item.id === 'p-1004');
  const rec = planApiModule.recommendDraft('p-1004');
  check('recommendDraft：无条件（mode=none、0 条件项）+ auto + 每周 + 预算保护', rec && rec.conditions.mode === 'none' && rec.conditions.items.length === 0 && rec.action === 'auto' && rec.schedule.kind === 'weekly' && rec.guards.budgetCents > 0 && rec.guards.autoMaxCents > 0 && rec.guards.autoMaxCents <= rec.guards.budgetCents);
  check('recommendDraft：不再默认低价门槛（无 price 条件）；weekday=当天 ISO 星期、带保价后到手价', rec.conditions.items.every((c) => c.kind !== 'price') && rec.schedule.weekday === isoWeekday(Date.now()) && rec.product.priceCents <= rec.product.catalogPriceCents);
  const savedRec = await planApi.savePlan({ ...rec, id: '' });
  const storedRec = plans().find((p) => p.id === savedRec.data.plan.id);
  check('保存推荐预设：落库 action=auto、conditions.mode=none、items=[]、schedule.kind=weekly、status=active', savedRec.ok === true && storedRec.action === 'auto' && storedRec.conditions.mode === 'none' && storedRec.conditions.items.length === 0 && storedRec.schedule.kind === 'weekly' && storedRec.status === 'active');
  check('保存推荐预设：nextRunAt 在未来（首次不会立刻扣款）', storedRec.nextRunAt > clockNow((await planApi.getClock()).data.clock));
  const overviewSaved = await planApi.getOverview();
  check('保存后计划页可见：getOverview.plans 含该计划，文案为「无条件」+ 自动下单、评估成立', overviewSaved.data.plans.some((p) => p.id === storedRec.id && p.texts.conditions.includes('无条件') && p.action === 'auto' && p.evaluated.ok === true && p.texts.summary.includes('自动下单')));
  check('计划视图带保价信息：market.priceCents ≤ catalogPriceCents、含 marketPriceCents/priceProtected', overviewSaved.data.plans.some((p) => p.id === storedRec.id && p.market.priceCents <= p.market.catalogPriceCents && p.market.catalogPriceCents === catalogOf('p-1004', rec.specId) && typeof p.market.priceProtected === 'boolean'));
  // 编辑再保存保留 mode=none
  const raw = (await planApi.getPlan(storedRec.id)).data.raw;
  const edited = await planApi.savePlan({ ...raw, name: '五常大米 · 每周自动' });
  const storedEdited = plans().find((p) => p.id === storedRec.id);
  check('编辑无忧计划再保存：仍保留条件 mode=none/items=[]/action=auto', edited.ok === true && storedEdited.conditions.mode === 'none' && storedEdited.conditions.items.length === 0 && storedEdited.action === 'auto');
  // 带残留条件的 mode=none 保存：被规整清空
  const savedNoneDirty = await planApi.savePlan({ ...rec, id: '', name: '清空残留条件', conditions: { mode: 'none', items: [{ id: 'x', kind: 'price', op: '<=', value: 100 }] } });
  const storedNoneDirty = plans().find((p) => p.id === savedNoneDirty.data.plan.id);
  check('savePlan：mode=none 带残留条件 → 落库 items 清空（真正无条件）', savedNoneDirty.ok === true && storedNoneDirty.conditions.mode === 'none' && storedNoneDirty.conditions.items.length === 0);
  // addFromProduct：从商品详情的加入定期采购默认无条件 auto
  await clearPlanState();
  const added = await planApi.addFromProduct({ productId: 'p-1004', qty: 3 });
  const storedAdded = plans()[0];
  check('addFromProduct：默认创建无条件 auto 每周计划（不再默认低价门槛）', added.ok === true && storedAdded.action === 'auto' && storedAdded.conditions.mode === 'none' && storedAdded.conditions.items.length === 0 && storedAdded.schedule.kind === 'weekly' && storedAdded.qty === 3);
  check('addFromProduct：预算/自动上限 ≥ 目录价×3 且仍为有限硬上限（autoMax=budget ≤ BUDGET_MAX）', storedAdded.guards.budgetCents >= catalogOf('p-1004', storedAdded.specId) * 3 && storedAdded.guards.autoMaxCents === storedAdded.guards.budgetCents && storedAdded.guards.budgetCents <= PLAN_LIMITS.BUDGET_MAX_CENTS);
  // 昂贵商品：默认预算至少覆盖 1 件目录价
  const expensive = (P('sxg:products') || []).slice().sort((a, b) => (b.priceCents || 0) - (a.priceCents || 0))[0];
  const expensiveDraft = planApiModule.recommendDraft(expensive.id);
  check('recommendDraft 昂贵商品：自动上限至少覆盖 1 件目录价（不会被默认 200 元上限误降级）', !!expensiveDraft && expensiveDraft.guards.autoMaxCents >= expensiveDraft.product.catalogPriceCents && expensiveDraft.guards.budgetCents === expensiveDraft.guards.autoMaxCents);
  // 条件型计划仍可用
  await clearPlanState();
  const savedCond = await planApi.savePlan({
    name: '条件型·降价再买', productId: 'p-1001', specId: 's-2jin', qty: 1,
    schedule: { kind: 'interval', everyDays: 1, hour: 9, leadDays: 0 }, conditions: { mode: 'all', items: [createCondition('price', { op: '<=', value: 1 })] },
    action: PLAN_ACTION.auto, guards: { budgetCents: 50000, autoMaxCents: 50000 },
  });
  const storedCond = plans()[0];
  check('条件型计划仍可保存：mode=all、1 条价格条件、动作 auto 保留', savedCond.ok === true && storedCond.conditions.mode === 'all' && storedCond.conditions.items.length === 1 && storedCond.conditions.items[0].kind === 'price' && storedCond.action === 'auto');
  const condCheck = await planApi.runCheck({});
  check('条件型计划条件不满足：跳过不下单（executed=0、orders=0）并记录 condition-unmet', condCheck.ok === true && condCheck.data.executed.length === 0 && orders().length === 0 && logs().some((l) => l.outcome === 'condition-unmet'));
  const condElig = getLongTermSelfUseEligibility(USER);
  check('条件型计划不计入长期自用资格的无条件自动定期购', condElig.autoPlan.activeUnconditionalAutoCount === 0 && condElig.autoPlan.ok === false);
}

/* ================================================================== *
 * E. 清单复购一键转每周自动定期购
 * ================================================================== */
group('E. 清单一键设为每周自动定期购（成功 / 重复跳过 / 不可购报错 / 混合 / 上限 / R4 归因 / 真实清单订单端到端资格）');
clearData([TPL_KEY, ATTR_KEY]);
await clearPlanState();
const allProducts = P('sxg:products') || [];
const probeTpl = await templateApi.createTemplate({ name: '探测可购', items: allProducts.map((p) => ({ productId: p.id, specId: (p.specs && p.specs[0] && p.specs[0].id) || '', qty: 1 })) });
check('探测清单创建成功（≤50 种商品）', probeTpl.ok === true, probeTpl.error && probeTpl.error.message);
const probePreview = await templateApi.previewTemplate(probeTpl.data.template.id);
const availRows = probePreview.data.rows.filter((row) => row.addQty > 0);
check('演示目录存在可购商品行（≥4 个可用 SKU）', availRows.length >= 4, '可用 ' + availRows.length);
await templateApi.deleteTemplate(probeTpl.data.template.id);
// 测试夹具清理：探测用清单的归因记录不属于本组业务清单（删除清单本身不抹归因历史，此处仅清理探测残留）
setP(ATTR_KEY, attributions().filter((a) => a.templateId !== probeTpl.data.template.id));
const pickRows = availRows.slice(0, 3).map((row) => ({ productId: row.productId, specId: row.specId, qty: 2, titleSnapshot: row.titleSnapshot, priceSnapshotCents: row.currentUnitPriceCents }));
const tplCreated = await templateApi.createTemplate({ name: '周补货清单', items: pickRows });
const TPL_ID = tplCreated.data.template.id;
check('清单创建：useCount=0、含 3 个商品', tplCreated.ok === true && templates().find((t) => t.id === TPL_ID).useCount === 0 && templates().find((t) => t.id === TPL_ID).items.length === 3);
{
  const clock = (await planApi.getClock()).data;
  const nowTs = clockNow(clock.clock);
  const one = await templateApi.createWeeklyAutoPlansFromTemplate(TPL_ID);
  check('一键转计划成功：createdCount=3、created 3 个、skipped/failed 为空', one.ok === true && one.data.createdCount === 3 && one.data.created.length === 3 && one.data.skipped.length === 0 && one.data.failed.length === 0, JSON.stringify(one.error || (one.data && one.data.message)));
  const stored = plans();
  check('已落库 3 个新计划（status=active）', stored.length === 3 && stored.every((p) => p.status === 'active'));
  check('每个计划：无条件（mode=none、items=[]）+ 动作 auto + 周期 weekly', stored.every((p) => p.conditions.mode === 'none' && p.conditions.items.length === 0 && p.action === 'auto' && p.schedule.kind === 'weekly' && p.schedule.weekday === isoWeekday(nowTs)));
  check('每个计划：预算=自动上限=目录价×数量（硬保护且覆盖保价上限）', stored.every((p) => p.guards.budgetCents === catalogOf(p.productId, p.specId) * p.qty && p.guards.autoMaxCents === p.guards.budgetCents && p.qty === 2));
  check('每个计划：nextRunAt 为未来首次执行时刻，created 日志各 1 条', stored.every((p) => p.nextRunAt > nowTs) && logs().filter((l) => l.outcome === 'created' && l.message.includes('由清单一键创建每周自动定期购')).length === 3);
  check('清单一键转换记录一次使用：useCount=1', templates().find((t) => t.id === TPL_ID).useCount === 1);
  const overview = await planApi.getOverview();
  check('计划页可见：getOverview activeCount=3，plans 均含无条件/自动下单文案', overview.data.stats.activeCount === 3 && overview.data.plans.every((p) => p.texts.conditions.includes('无条件') && p.action === 'auto'));
  // 重复点击：跳过并说明，不新增、不虚增 useCount
  const again = await templateApi.createWeeklyAutoPlansFromTemplate(TPL_ID);
  check('重复一键：createdCount=0、skipped=3 且原因说明「已有进行中的每周无条件自动定期购计划」', again.ok === true && again.data.createdCount === 0 && again.data.skipped.length === 3 && again.data.skipped.every((s) => s.reason.includes('已有进行中的每周无条件自动定期购计划')));
  check('重复一键：计划仍 3 个、useCount 仍 1（不虚增复购次数）', plans().length === 3 && templates().find((t) => t.id === TPL_ID).useCount === 1);
  check('重复一键：message 明示未新建计划及原因', typeof again.data.message === 'string' && again.data.message.includes('未新建计划') && again.data.message.includes('跳过重复创建'));
  // 原功能保留：加入购物车 / 用于定期购仍记录 useCount
  const applied = await templateApi.applyTemplateToCart(TPL_ID);
  check('保留「加入购物车」：applyTemplateToCart 成功 added=3，useCount→2', applied.ok === true && applied.data.added.length === 3 && templates().find((t) => t.id === TPL_ID).useCount === 2);
  const usedForPlan = await templateApi.useTemplateForPlan(TPL_ID);
  check('保留「用于定期购」：useTemplateForPlan 返回 3 项可填条目，useCount→3', usedForPlan.ok === true && usedForPlan.data.items.length === 3 && templates().find((t) => t.id === TPL_ID).useCount === 3);
  // R4：创建/一键转计划/加入购物车/用于定期购 均写归因（sxg:template-attribution:<uid>）
  const attrsAfterUse = attributions().filter((a) => a.templateId === TPL_ID);
  check('R4 归因：创建×1 + 一键转计划×2（含重复点击也留应用锚点）+ 加入购物车×1 + 用于定期购×1 = 5 条（含 source/appliedAt/templateCreatedAt/itemsSnapshot）', attrsAfterUse.length === 5 && ['created', 'weekly-auto-plan', 'apply-cart', 'use-for-plan'].every((src) => attrsAfterUse.some((a) => a.source === src)) && attrsAfterUse.filter((a) => a.source === 'weekly-auto-plan').length === 2 && attrsAfterUse.every((a) => a.templateId === TPL_ID && a.templateCreatedAt > 0 && a.appliedAt > 0 && a.templateName === '周补货清单' && Array.isArray(a.itemsSnapshot) && a.itemsSnapshot.length === 3));
  check('R4 归因：应用类快照=3 个商品×qty2（productId/specId/qty 与清单一致）；归因记录本身不产生资格', ['weekly-auto-plan', 'apply-cart', 'use-for-plan'].every((src) => attrsAfterUse.filter((a) => a.source === src).every((rec) => rec.itemsSnapshot.length === 3 && rec.itemsSnapshot.every((it) => it.productId && it.specId && it.qty === 2))) && attributions().every((a) => Array.isArray(a.itemsSnapshot)));
  const elig = getLongTermSelfUseEligibility(USER);
  check('淘汰 useCount：已使用 3 次 + 4 条归因，但无真实已支付订单 → template.ok=false、templateRepurchaseOrders=0', elig.template.ok === false && elig.template.templateRepurchaseOrders === 0 && elig.template.maxUseCount === 3 && elig.template.useCountDisplayOnly === true && elig.template.useCount.reachedTwice === true && elig.progress.appliedTemplates === 1 && elig.progress.matchedOrders === 0 && elig.progress.required === 2 && elig.template.orderSourceTracked === true);
  check('仅应用未购买：理由给出 0/2 进度与「useCount 仅展示」；此时无自动订单 autoPlan.ok=false、eligible=false', elig.template.reason.includes('0/2') && elig.template.reason.includes('还需 2 笔') && elig.template.reason.includes('useCount') && elig.autoPlan.ok === false && elig.eligible === false && elig.autoPlan.reason.includes('0/1'));
  const adv = await planApi.advanceClock(8);
  const exec = adv.data.ranCheck ? adv.data.ranCheck.executed.length : 0;
  check('推进时钟 8 天：无条件自动计划真实触发自动下单（executed ≥ 1）', adv.ok === true && exec >= 1 && orders().length >= 1);
  const planOrders = orders().filter((o) => o.source && o.source.type === 'plan');
  check('自动订单成交价全部 ≤ 当期目录价（计划保价）', planOrders.length >= 1 && planOrders.every((o) => o.items.every((line) => line.priceCents <= catalogOf(line.productId, line.specId))));
  const eligAfter = getLongTermSelfUseEligibility(USER);
  check('真实自动订单使 autoPlan.ok=true：active 无条件 auto 计划 + 已支付未退款自动订单（autoOrdersTotal ≥ 1）', eligAfter.autoPlan.ok === true && eligAfter.autoPlan.autoOrdersTotal >= 1 && eligAfter.autoPlan.autoOrdersRecent >= 1 && eligAfter.autoPlan.activeUnconditionalAutoPlans.some((p) => p.qualified === true) && eligAfter.autoPlan.matchedOrderIds.length >= 1);
  check('清单复购订单仍不足：3 个 SKU 各自单独计划订单各只覆盖 1 个商品，不能覆盖 3 商品整单快照 → template.ok=false、matchedOrders=0、eligible=false', eligAfter.template.ok === false && eligAfter.templateRepurchaseOrders === 0 && eligAfter.eligible === false && eligAfter.autoPlan.ok === true);
  // 真实「清单 → 加入购物车 → 结算」复购：每笔真实已支付订单须覆盖整张清单快照（3 商品×2）
  const RECEIVER = { name: '测试收货人', phone: '13800138000', address: '上海市浦东新区测试路 1 号' };
  const cartOrder1 = await api.createOrder({ receiver: RECEIVER });
  check('真实清单订单①（购物车结算）：下单成功、status=paid、订单行覆盖 3 商品×2', cartOrder1.ok === true && cartOrder1.data.order.status === 'paid' && ['p-1001', 'p-1002', 'p-1003'].every((pid) => cartOrder1.data.order.items.some((line) => line.productId === pid && line.qty === 2)), JSON.stringify(cartOrder1.error || {}));
  const elig1 = getLongTermSelfUseEligibility(USER);
  check('仅 1 笔真实清单订单：templateRepurchaseOrders=1、template.ok=false、eligible=false、理由 1/2 还需 1 笔', elig1.template.ok === false && elig1.templateRepurchaseOrders === 1 && elig1.matchedOrderIds[0] === cartOrder1.data.order.id && elig1.progress.matchedOrders === 1 && elig1.progress.required === 2 && elig1.template.reason.includes('1/2') && elig1.template.reason.includes('还需 1 笔') && elig1.eligible === false && elig1.autoPlan.ok === true);
  const reapplied = await templateApi.applyTemplateToCart(TPL_ID);
  const cartOrder2 = await api.createOrder({ receiver: RECEIVER });
  check('再次应用清单加入购物车并结算：订单②成功、status=paid、useCount→4（仅展示）', reapplied.ok === true && reapplied.data.added.length === 3 && cartOrder2.ok === true && cartOrder2.data.order.status === 'paid' && templates().find((t) => t.id === TPL_ID).useCount === 4);
  const elig2 = getLongTermSelfUseEligibility(USER);
  check('端到端 R4 双达标：2 笔真实清单订单 + autoPlan 达标 → eligible=true，templateRepurchaseOrders=2、matchedOrderIds 为两笔结算订单', elig2.eligible === true && elig2.autoPlan.ok === true && elig2.template.ok === true && elig2.templateRepurchaseOrders === 2 && elig2.matchedOrderIds.length === 2 && elig2.matchedOrderIds.indexOf(cartOrder1.data.order.id) >= 0 && elig2.matchedOrderIds.indexOf(cartOrder2.data.order.id) >= 0 && elig2.progress.matchedOrders === 2 && elig2.progress.required === 2 && elig2.progress.appliedTemplates === 1);
  check('端到端 R4：summary 含已满足、自动订单数与清单复购 2 笔；matchedOrders 审计含模板/订单/快照', elig2.summary.includes('已满足长期自用条件') && elig2.summary.includes('清单复购真实订单 2 笔') && elig2.template.matchedOrders.length === 2 && elig2.template.matchedOrders.every((m) => m.templateId === TPL_ID && m.templateName === '周补货清单' && m.itemsSnapshot.length === 3 && m.autoPlanOrder === false));
  check('端到端 R4：真实存储归因累计 6 条（创建+一键×2+加购+用于定期购+再次加购），apply-cart 2 条且均带 appliedAt', attributions().filter((a) => a.templateId === TPL_ID).length === 6 && attributions().filter((a) => a.source === 'apply-cart').length === 2 && attributions().filter((a) => a.source === 'apply-cart').every((a) => a.appliedAt > 0));
}
{
  // 混合清单：可购 + 不可购（不存在的商品）→ 仅可购的创建，跳过项带原因
  await clearPlanState();
  const rowA = availRows[3];
  const mixedTpl = await templateApi.createTemplate({ name: '混合清单', items: [{ productId: rowA.productId, specId: rowA.specId, qty: 1, titleSnapshot: rowA.titleSnapshot }, { productId: 'p-ghost', specId: 's-x', qty: 1, titleSnapshot: '已下架幽灵商品' }] });
  const mixed = await templateApi.createWeeklyAutoPlansFromTemplate(mixedTpl.data.template.id);
  check('混合清单：仅对可购 SKU 创建计划（createdCount=1）', mixed.ok === true && mixed.data.createdCount === 1 && plans().length === 1 && plans()[0].productId === rowA.productId, JSON.stringify(mixed.error || (mixed.data && mixed.data.message)));
  check('混合清单：不可购商品进入 skipped 并说明「当前不可购买」', mixed.data.skipped.length === 1 && mixed.data.skipped[0].productId === 'p-ghost' && mixed.data.skipped[0].reason.includes('当前不可购买'));
  check('混合清单：message 同时展示已创建数量与跳过项', mixed.data.message.includes('已创建 1 个') && mixed.data.message.includes('跳过 1 项'));
  // 全部不可购：报错 TEMPLATE_EMPTY
  const ghostTpl = await templateApi.createTemplate({ name: '全不可购清单', items: [{ productId: 'p-ghost', specId: 's-x', qty: 1, titleSnapshot: '幽灵' }] });
  const ghostRun = await templateApi.createWeeklyAutoPlansFromTemplate(ghostTpl.data.template.id);
  check('全部不可购（商品不存在）：返回错误 TEMPLATE_EMPTY，文案提示均不可购买，计划不变', ghostRun.ok === false && ghostRun.error.code === 'TEMPLATE_EMPTY' && ghostRun.error.message.includes('均不可购买') && plans().length === 1);
  check('全部不可购：不记录清单使用（useCount 仍 0）', templates().find((t) => t.id === ghostTpl.data.template.id).useCount === 0);
  // 全部售罄：临时把某个可购 SKU 的销售批次卖光（soldQty=sellableQty）→ preview 判定已售罄 → 报错
  const rowB = availRows[4];
  const batchesBefore = JSON.stringify(P('sxg:sale:batches'));
  const soldOutBatches = (P('sxg:sale:batches') || []).map((b) => (b && b.productId === rowB.productId && (b.specId || '') === rowB.specId
    ? { ...b, soldQty: Math.max(Number(b.soldQty) || 0, Number(b.sellableQty) || 0) }
    : b));
  setP('sxg:sale:batches', soldOutBatches);
  const soldTpl = await templateApi.createTemplate({ name: '全售罄清单', items: [{ productId: rowB.productId, specId: rowB.specId, qty: 1, titleSnapshot: rowB.titleSnapshot }] });
  const soldPreview = await templateApi.previewTemplate(soldTpl.data.template.id);
  check('全售罄前置：previewTemplate 判定该 SKU 已售罄（addQty=0）', soldPreview.ok === true && soldPreview.data.rows[0].addQty === 0 && soldPreview.data.summary.allUnavailable === true && soldPreview.data.rows[0].status === 'sold-out');
  const soldRun = await templateApi.createWeeklyAutoPlansFromTemplate(soldTpl.data.template.id);
  check('全部售罄：返回 TEMPLATE_EMPTY 错误提示，不创建计划', soldRun.ok === false && soldRun.error.code === 'TEMPLATE_EMPTY' && soldRun.error.message.includes('均不可购买') && plans().length === 1);
  setP('sxg:sale:batches', JSON.parse(batchesBefore));
  // 已达到计划数量上限：剩余行跳过并说明
  await clearPlanState();
  const fillers = [];
  for (let i = 0; i < PLAN_LIMITS.MAX_PLANS - 1; i += 1) {
    fillers.push({ ...createEmptyPlan(USER), id: 'PLFILL' + String(i + 1).padStart(4, '0'), name: '占位' + i, productId: 'p-fill-' + i, specId: 's-fill', action: PLAN_ACTION.confirm, status: PLAN_STATUS.active });
  }
  setP(PLANS_KEY, fillers);
  const limitTpl = await templateApi.createTemplate({ name: '上限清单', items: [{ productId: availRows[3].productId, specId: availRows[3].specId, qty: 1 }, { productId: availRows[4].productId, specId: availRows[4].specId, qty: 1 }] });
  const limitRun = await templateApi.createWeeklyAutoPlansFromTemplate(limitTpl.data.template.id);
  check('计划数量上限（20）：仅创建 1 个，余下跳过并说明「已达最多 20 个计划上限」', limitRun.ok === true && limitRun.data.createdCount === 1 && plans().length === PLAN_LIMITS.MAX_PLANS && limitRun.data.skipped.some((s) => s.reason.includes('计划上限')), JSON.stringify(limitRun.error || (limitRun.data && { created: limitRun.data.createdCount, skipped: limitRun.data.skipped })));
  await clearPlanState();
}

/* ================================================================== *
 * F. 保障文案与接线静态检查
 * ================================================================== */
group('F. 消费者保障文案 / 预设入口 / 事件接线静态检查');
{
  const plansSrc = readSrc('src/js/pages/plans.js');
  const editorSrc = readSrc('src/js/pages/plan-editor.js');
  const templatesSrc = readSrc('src/js/pages/templates.js');
  const tplApiSrc = readSrc('src/js/api/template-api.js');
  const planApiSrc = readSrc('src/js/api/plan-api.js');
  const engineSrc = readSrc('src/js/core/plan-engine.js');
  const corePlanSrc = readSrc('src/js/core/plan.js');
  const eligSrc = readSrc('src/js/api/consumer-eligibility-api.js');
  const guarantees = CONSUMER_PROTECTION_GUARANTEES.join(' ');
  check('核心文案：保价（不高于当期目录/规格价）、预算硬保护、随时暂停/取消（未发货可退）、条件型跳过、待确认 7 天', guarantees.includes('不高于当期目录/规格价') && guarantees.includes('预算硬保护') && guarantees.includes('随时暂停') && guarantees.includes('未发货') && guarantees.includes('不满足时会跳过') && guarantees.includes('不会补单') && guarantees.includes('7 天'));
  check('plans.js：渲染「聚火购消费者保障」卡（data-role=consumer-protection）+ 保障清单 + 一键入口「创建无忧自动定期购」', plansSrc.includes('聚火购消费者保障') && plansSrc.includes("'data-role': 'consumer-protection'") && plansSrc.includes('CONSUMER_PROTECTION_GUARANTEES.map') && plansSrc.includes('创建无忧自动定期购') && plansSrc.includes("'data-action': 'create-unconditional-auto'"));
  check('plans.js：入口接线 → 点击 create-unconditional-auto 跳转编辑页预设', plansSrc.includes("if (target.closest('[data-action=\"create-unconditional-auto\"]')) return navigate('#/plans/edit?preset=unconditional-auto');"));
  check('plans.js：待确认卡片展示有效期/已过期标记（pending-expiry）且过期单不再有确认按钮', plansSrc.includes("'data-role': 'pending-expiry'") && plansSrc.includes('pending-card--expired') && plansSrc.includes('已过期 · 不可确认下单') && plansSrc.includes('expiredPending'));
  check('plans.js：计划卡展示计划保价说明（plan-price-protected）+ 条件型不补单提示', plansSrc.includes("'data-role': 'plan-price-protected'") && plansSrc.includes('计划保价') && plansSrc.includes('不会补单') && plansSrc.includes('expired: { label: \'待确认已过期\''));
  check('plan-editor.js：渲染「无条件自动补货（推荐）」预设按钮与消费者保障卡（editor-protection）', editorSrc.includes("'data-action': 'preset-unconditional-auto'") && editorSrc.includes('无条件自动补货（推荐）') && editorSrc.includes("'data-role': 'editor-protection'") && editorSrc.includes('聚火购消费者保障') && editorSrc.includes('CONSUMER_PROTECTION_GUARANTEES.map'));
  check('plan-editor.js：点击预设接线 → applyPreset（清除筛选、auto、每周、保留守卫、重渲染）', editorSrc.includes("if (target.closest('[data-action=\"preset-unconditional-auto\"]')) return applyPreset();") && editorSrc.includes('const applyPreset = () =>') && editorSrc.includes('applyUnconditionalAutoPreset(draft, {})') && editorSrc.includes('renderConditionList();') && editorSrc.includes('renderActionChips();'));
  check('plan-editor.js：新建草稿默认 = 无忧预设（applyUnconditionalAutoPreset(createEmptyPlan...)）', editorSrc.includes('let draft = applyUnconditionalAutoPreset(createEmptyPlan(userId, {}), { weekday: isoWeekday(Date.now()) });'));
  check('plan-editor.js：条件型提示「条件不满足会跳过本次，不会补单」；mode=none 保留', editorSrc.includes('条件不满足会跳过本次，不会补单') && editorSrc.includes("rawMode === 'none'") && editorSrc.includes("['none', '无条件（不筛选）']"));
  check('templates.js：明显按钮「一键设为每周自动定期购」（data-action=weekly-auto）+ R4 真实订单进度文案', templatesSrc.includes('一键设为每周自动定期购') && templatesSrc.includes("'data-action': 'weekly-auto'") && templatesSrc.includes('清单复购') && templatesSrc.includes('已累计清单复购订单 ') && templatesSrc.includes('仅计已支付未全额退款订单'));
  check('templates.js：淘汰 useCount 误导文案（不再写「成功使用满 2 次即形成复购记录 / 满足清单复购口径」），改为调用新 helper 展示真实复购进度', !templatesSrc.includes('满足清单复购口径') && !templatesSrc.includes('成功使用满 2 次即形成复购记录') && templatesSrc.includes("import { getLongTermSelfUseEligibility } from '../api/consumer-eligibility-api.js'") && templatesSrc.includes('getLongTermSelfUseEligibility(\'\')') && templatesSrc.includes('tpl.templateRepurchaseOrders') && templatesSrc.includes('已使用 ') && templatesSrc.includes('仅展示'));
  check('templates.js 说明：清单复购只看真实成交（2 笔已支付未全额退款、覆盖快照、同一订单只计 1 次、自动订单满足条件同样计入）', templatesSrc.includes('只看真实成交') && templatesSrc.includes('2 笔真实订单') && templatesSrc.includes('未全额退款/未取消') && templatesSrc.includes('同一订单只计 1 次') && templatesSrc.includes('自动定期购订单满足条件同样计入') && templatesSrc.includes('不决定资格'));
  check('templates.js：保留原「加入购物车」（apply）与「用于定期购」（to-plan）按钮', templatesSrc.includes("'data-action': 'apply'") && templatesSrc.includes("'data-action': 'to-plan'") && templatesSrc.includes('navigate(\'#/plans/edit?template=\''));
  check('templates.js：weekly-auto 事件接线 → createWeeklyAutoPlansFromTemplate → 成功 toast 数量/无新建 toast 原因 → load() 刷新', templatesSrc.includes("const weeklyAuto = event.target.closest('[data-action=\"weekly-auto\"]');") && templatesSrc.includes('const result = await templateApi.createWeeklyAutoPlansFromTemplate(weeklyAuto.dataset.id);') && templatesSrc.includes('toast.success(result.data.message') && templatesSrc.includes('else toast.info(result.data.message') && templatesSrc.includes('await load();'));
  check('template-api.js：导出 createWeeklyAutoPlansFromTemplate，内部调用 plan-api 批量 helper 且仅创建成功时 markUsed', tplApiSrc.includes('export async function createWeeklyAutoPlansFromTemplate(id)') && tplApiSrc.includes('planApi.createAutoPlansFromTemplateItems(') && tplApiSrc.includes('if (createdCount > 0) await markUsed(id);') && tplApiSrc.includes('createWeeklyAutoPlansFromTemplate,') && tplApiSrc.includes("from './plan-api.js'"));
  check('template-api.js：R4 归因写入接线（创建/加入购物车/用于定期购/一键转计划均 recordTemplateAttribution；source 四类齐备）', tplApiSrc.includes("import { TEMPLATE_ATTRIBUTION_PREFIX } from './consumer-eligibility-api.js'") && tplApiSrc.includes('export function recordTemplateAttribution') && tplApiSrc.includes("recordTemplateAttribution(userId, template, template.items, 'created', now)") && tplApiSrc.includes("'apply-cart'") && tplApiSrc.includes("'use-for-plan'") && tplApiSrc.includes("'weekly-auto-plan'") && tplApiSrc.includes('readTemplateAttributions') && tplApiSrc.includes('TEMPLATE_ATTRIBUTION_MAX'));
  check('plan-api.js：保价、过期清扫、通知、自动下单计数与确认 via 标记齐备', planApiSrc.includes('export function catalogPriceOf') && planApiSrc.includes('pendingExpiresAt') && planApiSrc.includes('expirePendingList') && planApiSrc.includes('sweepExpiredPending') && planApiSrc.includes('pushNotification') && planApiSrc.includes('PENDING_EXPIRED') && planApiSrc.includes('autoOrderCount') && planApiSrc.includes("via: 'confirm'") && planApiSrc.includes('export async function createAutoPlansFromTemplateItems'));
  check('plan-api.js：confirmPending 走保护价与过期检查、仅在确认成功后更新 lastPurchasedAt', planApiSrc.includes('sweepExpiredPending(userId, nowTs, clock.day);') && planApiSrc.includes('protectedUnitPriceCents(recordedUnit, catalogPrice)') && planApiSrc.includes('lastPurchasedAt: Number.isFinite(Number(record.at))') && planApiSrc.includes('priceProtectedAtConfirm'));
  check('plan-engine.js：保价/无条件判定导出，planCycle 只有 auto 才推进 lastPurchasedAt', engineSrc.includes('export function protectedUnitPriceCents') && engineSrc.includes('export function applyPriceProtection') && engineSrc.includes('export function isUnconditionalConditions') && engineSrc.includes("if (decision.action === 'auto')") && engineSrc.includes("} else if (decision.action === 'confirm') {"));
  check('core/plan.js：PENDING_TTL_DAYS=7 + 预设纯函数导出（applyUnconditionalAutoPreset/createUnconditionalAutoPlan/CONSUMER_PROTECTION_GUARANTEES）', corePlanSrc.includes('export const PENDING_TTL_DAYS = 7;') && corePlanSrc.includes('export function applyUnconditionalAutoPreset') && corePlanSrc.includes('export function createUnconditionalAutoPlan') && corePlanSrc.includes('export const CONSUMER_PROTECTION_GUARANTEES'));
  check('consumer-eligibility-api.js：R4 真实订单口径静态（orderSourceTracked:true、rulesRevision、isPaidUnrefundedOrder、归因快照校验、useCount 仅展示、无旧 useCount 资格判定）', typeof eligibilityModule.getLongTermSelfUseEligibility === 'function' && typeof eligibilityModule.default.getLongTermSelfUseEligibility === 'function' && typeof evaluateLongTermSelfUseEligibility === 'function' && typeof eligibilityModule.ELIGIBILITY_POLICY_VERSION === 'string' && eligSrc.includes('policyVersion: ELIGIBILITY_POLICY_VERSION') && eligSrc.includes('rulesRevision: ELIGIBILITY_RULES_REVISION') && eligSrc.includes('orderSourceTracked: true') && eligSrc.includes('export function isPaidUnrefundedOrder') && eligSrc.includes('export function normalizeTemplateAttribution') && eligSrc.includes('useCountDisplayOnly: true') && eligSrc.includes('templateRepurchaseOrders,') && eligSrc.includes('ELIGIBILITY_RULES_REVISION = \'r4-real-order-repurchase\'') && !eligSrc.includes('useCountQualified') && !eligSrc.includes('>= TEMPLATE_REQUIRED_USE_COUNT)') && eligSrc.includes('isConfirmOrderLog'));
  check('模块导入完整性：template-api / plan-api / plan-engine 新导出均可用', typeof templateApi.createWeeklyAutoPlansFromTemplate === 'function' && typeof templateApi.recordTemplateAttribution === 'function' && typeof templateApi.readTemplateAttributions === 'function' && typeof templateApi.TEMPLATE_ATTRIBUTION_PREFIX === 'string' && typeof planApi.createAutoPlansFromTemplateItems === 'function' && typeof planApi.catalogPriceOf === 'function' && typeof planApi.expirePendingList === 'function' && typeof planApi.isPendingExpired === 'function' && typeof planApi.pendingExpiresAt === 'function' && typeof planApiModule.PENDING_TTL_MS === 'number' && typeof eligibilityModule.isPaidUnrefundedOrder === 'function' && typeof eligibilityModule.isConfirmOrderLog === 'function');
}

/* ================================================================== *
 * G. R4 真实 API 端到端（新建清单 → 加购结算真实订单 → 退款 → 无条件 auto 真实订单）
 * ================================================================== */
group('G. R4 真实 API 端到端：真实清单订单 2 笔 + 无条件 auto 真实订单 → eligible；退款真实订单后立即失效');
{
  const RECEIVER_G = { name: '测试收货人', phone: '13800138000', address: '上海市浦东新区测试路 1 号' };
  fakeLocal.clear();
  api.bootstrap();
  await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: true });
  await planApi.resetClock();
  const gProduct = (P('sxg:products') || []).find((p) => p.id === 'p-1002');
  const gSpec = (gProduct.specs || [])[0].id;
  const gUnit = catalogOf('p-1002', gSpec);
  const gTpl = await templateApi.createTemplate({ name: '真实复购清单', items: [{ productId: 'p-1002', specId: gSpec, qty: 2, titleSnapshot: gProduct.title }] });
  const gTplId = gTpl.data.template.id;
  check('G 前置：创建真实清单即写 created 归因（appliedAt=模板创建时刻、快照含商品/规格/数量）', gTpl.ok === true && attributions().length === 1 && attributions()[0].templateId === gTplId && attributions()[0].source === 'created' && attributions()[0].itemsSnapshot[0].productId === 'p-1002' && attributions()[0].itemsSnapshot[0].specId === gSpec && attributions()[0].itemsSnapshot[0].qty === 2 && attributions()[0].templateCreatedAt === templates()[0].createdAt);
  let gElig = getLongTermSelfUseEligibility(USER);
  check('G 仅创建清单（useCount=0、无订单）：eligible=false、template.ok=false、appliedTemplates=1（创建即归因锚点）、matchedOrders=0', gElig.eligible === false && gElig.template.ok === false && gElig.progress.appliedTemplates === 1 && gElig.progress.matchedOrders === 0 && gElig.templateRepurchaseOrders === 0 && gElig.template.maxUseCount === 0 && gElig.autoPlan.ok === false);
  const gApply = await templateApi.applyTemplateToCart(gTplId);
  check('G 应用清单加入购物车：成功 added=1、useCount=1、新增 apply-cart 归因（快照 qty=2）', gApply.ok === true && gApply.data.added.length === 1 && templates().find((t) => t.id === gTplId).useCount === 1 && attributions().length === 2 && attributions()[1].source === 'apply-cart' && attributions()[1].itemsSnapshot[0].qty === 2 && attributions()[1].appliedAt >= attributions()[0].appliedAt);
  gElig = getLongTermSelfUseEligibility(USER);
  check('G 仅应用+加购未结算：useCount=1 且无真实订单 → template.ok=false、matchedOrders=0、eligible=false', gElig.eligible === false && gElig.template.ok === false && gElig.template.maxUseCount === 1 && gElig.progress.matchedOrders === 0 && gElig.templateRepurchaseOrders === 0);
  const gOrder1 = await api.createOrder({ receiver: RECEIVER_G });
  check('G 真实订单①（购物车结算 p-1002×2）：成功、status=paid、金额=目录价×2、订单行带商品/规格/数量', gOrder1.ok === true && gOrder1.data.order.status === 'paid' && gOrder1.data.order.totalCents === gUnit * 2 && gOrder1.data.order.items[0].productId === 'p-1002' && gOrder1.data.order.items[0].specId === gSpec && gOrder1.data.order.items[0].qty === 2, JSON.stringify(gOrder1.error || {}));
  gElig = getLongTermSelfUseEligibility(USER);
  check('G 1 笔真实清单订单：templateRepurchaseOrders=1、template.ok=false、eligible=false（autoPlan 也未达标：无计划 → 0 笔）', gElig.templateRepurchaseOrders === 1 && gElig.template.ok === false && gElig.eligible === false && gElig.autoPlan.ok === false && gElig.autoPlan.autoOrdersTotal === 0 && gElig.progress.matchedOrders === 1 && gElig.progress.required === 2 && gElig.template.reason.includes('1/2') && gElig.autoPlan.progress.matchedOrders === 0 && gElig.autoPlan.progress.required === 1);
  check('G 理由清晰：进度「已累计清单复购订单 1/2，还需 1 笔」+「没有进行中的定期购计划」+ summary 未满足', gElig.reasons.some((x) => x.includes('1/2') && x.includes('还需 1 笔')) && gElig.reasons.some((x) => x.includes('没有进行中的定期购计划')) && gElig.summary.includes('未满足长期自用条件') && gElig.matchedOrderIds.length === 1 && gElig.matchedOrderIds[0] === gOrder1.data.order.id);
  const gReapply = await templateApi.applyTemplateToCart(gTplId);
  const gOrder2 = await api.createOrder({ receiver: RECEIVER_G });
  check('G 再次应用清单并结算真实订单②：成功 paid、金额=目录价×2', gReapply.ok === true && gOrder2.ok === true && gOrder2.data.order.id !== gOrder1.data.order.id && gOrder2.data.order.status === 'paid' && gOrder2.data.order.totalCents === gUnit * 2);
  gElig = getLongTermSelfUseEligibility(USER);
  check('G 2 笔真实清单订单（useCount=2 仅展示）：template.ok=true、templateRepurchaseOrders=2、matchedOrderIds=[①,②]，但无自动订单 → autoPlan.ok=false、eligible=false', gElig.template.ok === true && gElig.template.templateRepurchaseOrders === 2 && gElig.templateRepurchaseOrders === 2 && gElig.matchedOrderIds.length === 2 && gElig.matchedOrderIds.indexOf(gOrder1.data.order.id) >= 0 && gElig.matchedOrderIds.indexOf(gOrder2.data.order.id) >= 0 && gElig.template.maxUseCount === 2 && gElig.autoPlan.ok === false && gElig.eligible === false && gElig.progress.appliedTemplates === 1 && gElig.progress.matchedOrders === 2);
  check('G 两笔均审计归属：matchedOrders 记录模板/应用时刻/订单 id/真实来源 cart/覆盖快照 qty2', gElig.template.matchedOrders.length === 2 && gElig.template.matchedOrders.every((m) => m.templateId === gTplId && m.templateName === '真实复购清单' && m.itemsSnapshot.length === 1 && m.itemsSnapshot[0].qty === 2 && m.sourceType === 'cart' && m.autoPlanOrder === false) && gElig.template.matchedOrders.map((m) => m.orderId).sort().join(',') === [gOrder1.data.order.id, gOrder2.data.order.id].sort().join(','));
  // 创建无条件 auto 每周计划（p-1003 不同商品，避免与清单快照重叠）并推进触发真实自动订单
  const gAuto = await planApi.savePlan({ ...applyUnconditionalAutoPreset(createEmptyPlan(USER), { weekday: isoWeekday(Date.now()) }), id: '', name: '周补小番茄', productId: 'p-1003', specId: 's-500g', qty: 1, guards: { budgetCents: 50000, autoMaxCents: 50000 } });
  const gAdv = await planApi.advanceClock(1);
  const gAutoOrders = orders().filter((o) => o.source && o.source.type === 'plan' && o.source.planId === gAuto.data.plan.id);
  gElig = getLongTermSelfUseEligibility(USER);
  check('G 真实自动订单：active 无条件 auto 计划 + 已支付自动订单 1 笔（source.planId 对应）→ autoPlan.ok=true、autoOrdersTotal=1、matchedOrderIds 指向真实订单', gAuto.ok === true && gAdv.ok === true && gAutoOrders.length === 1 && gAutoOrders[0].status === 'paid' && gElig.autoPlan.ok === true && gElig.autoPlan.autoOrdersTotal === 1 && gElig.autoPlan.matchedOrderIds.indexOf(gAutoOrders[0].id) >= 0 && gElig.autoPlan.activeUnconditionalAutoPlans.some((p) => p.planId === gAuto.data.plan.id && p.qualified === true));
  check('G 端到端通过：eligible=true、templateRepurchaseOrders=2、progress{appliedTemplates:1,matchedOrders:2,required:2,autoOrders:1,autoRequired:1}、summary 已满足、reasons 空', gElig.eligible === true && gElig.templateRepurchaseOrders === 2 && gElig.progress.appliedTemplates === 1 && gElig.progress.matchedOrders === 2 && gElig.progress.required === 2 && gElig.progress.autoOrders === 1 && gElig.progress.autoRequired === 1 && gElig.progress.autoQualified === true && gElig.progress.templateQualified === true && gElig.summary.includes('已满足长期自用条件') && gElig.reasons.length === 0);
  // 真实退款：订单② 仅退款 → 工厂同意 → status=refunded → 清单复购订单立即少 1 笔，资格动态失效
  const gAs = await api.applyAfterSale({ orderId: gOrder2.data.order.id, type: 'refund', reason: 'R4 测试：退款后不应计入复购' });
  check('G 退款前置：买家对订单②申请仅退款成功（afterSale 待处理）', gAs.ok === true && gAs.data.afterSale && gAs.data.order.status === 'paid', JSON.stringify(gAs.error || {}).slice(0, 200));
  await api.loginByPassword({ phone: '13700137000', password: 'Sxg12345', remember: true });
  const gDecide = await api.decideAfterSale({ orderId: gOrder2.data.order.id, afterSaleId: gAs.data.afterSale.id, approve: true, note: '同意退款' });
  await api.loginByPassword({ phone: '13800138000', password: 'Sxg12345', remember: true });
  const refundedOrder = orders().find((o) => o.id === gOrder2.data.order.id);
  check('G 工厂同意退款：订单② status=refunded、refundedAt>0、afterSales 含 refunded 记录（真实售后链路，非手改数据）', gDecide.ok === true && refundedOrder && refundedOrder.status === 'refunded' && refundedOrder.refundedAt > 0 && refundedOrder.afterSales.some((r) => r.status === 'refunded'), JSON.stringify(gDecide.error || {}).slice(0, 200));
  gElig = getLongTermSelfUseEligibility(USER);
  check('G 退款不计：templateRepurchaseOrders 2→1、matchedOrderIds 只剩订单①、template.ok=false、eligible=false；autoPlan.ok 仍 true', gElig.templateRepurchaseOrders === 1 && gElig.matchedOrderIds.length === 1 && gElig.matchedOrderIds[0] === gOrder1.data.order.id && gElig.template.ok === false && gElig.eligible === false && gElig.autoPlan.ok === true && gElig.template.reason.includes('1/2') && gElig.summary.includes('未满足长期自用条件'));
  check('G 退款后归因不被删除（仅展示/审计用，不决定资格）：sxg:template-attribution 仍保留 3 条（created+apply-cart×2）', attributions().length === 3 && attributions().every((a) => a.templateId === gTplId));
  // 旧用户模拟：仅把 useCount 改成 99、无归因/无真实订单 → 不合格（真实存储）
  const savedAttrs = attributions();
  clearData([ATTR_KEY, ORDERS_KEY, PLANS_KEY, LOGS_KEY, PENDING_KEY]);
  setP(TPL_KEY, [{ ...templates()[0], useCount: 99 }]);
  gElig = getLongTermSelfUseEligibility(USER);
  check('G 旧用户仅 useCount=99、无归因无真实订单 → eligible=false、templateRepurchaseOrders=0、appliedTemplates=0、理由 0/2 + 仅展示', gElig.eligible === false && gElig.templateRepurchaseOrders === 0 && gElig.progress.appliedTemplates === 0 && gElig.template.maxUseCount === 99 && gElig.template.reason.includes('0/2') && gElig.template.reason.includes('仅展示'));
  setP(ATTR_KEY, savedAttrs);
}

/* ================================================================== *
 * H. V2-R6 显式保价字段 priceGuarantee（计划对象 / API 读取与保存输出 / 旧数据派生 / 页面徽标）
 * ================================================================== */
group('H. V2-R6 显式保价字段 priceGuarantee（catalog-cap-v1：计划对象/API/旧数据派生/页面/confirm 同享）');
{
  const corePlan2 = planCore;
  const { buildPriceGuarantee, priceGuaranteeText, PRICE_GUARANTEE_POLICY, PRICE_GUARANTEE_LABEL, PRICE_GUARANTEE_APPLIES_TO, PRICE_GUARANTEE_SOURCE, PRICE_GUARANTEE_NOTE } = corePlan2;
  check('H 常量：policy=catalog-cap-v1 / label / appliesTo=[auto,confirm] / source=consumer-protection / note 含演示口径与 min(市场,目录)', PRICE_GUARANTEE_POLICY === 'catalog-cap-v1' && PRICE_GUARANTEE_LABEL === '自动定期购成交价不高于当期目录价' && PRICE_GUARANTEE_APPLIES_TO.join(',') === 'auto,confirm' && PRICE_GUARANTEE_SOURCE === 'consumer-protection' && PRICE_GUARANTEE_NOTE.includes('演示口径') && PRICE_GUARANTEE_NOTE.includes('min(市场价, 当期目录/规格价)') && PRICE_GUARANTEE_NOTE.includes('市场低价日照常取低'));
  const gAuto = buildPriceGuarantee({ action: 'auto' }, 9900);
  check('H 纯函数 auto：policy/label/maxUnitPriceCents=9900/appliesTo[auto,confirm]/active=true/pricingRule=min(market, catalog)/source/note 完整', gAuto.policy === 'catalog-cap-v1' && gAuto.label === '自动定期购成交价不高于当期目录价' && gAuto.maxUnitPriceCents === 9900 && Array.isArray(gAuto.appliesTo) && gAuto.appliesTo.join(',') === 'auto,confirm' && gAuto.active === true && gAuto.pricingRule === 'min(market, catalog)' && gAuto.source === 'consumer-protection' && typeof gAuto.note === 'string' && gAuto.note.includes('不高于目录价'));
  const gConfirm = buildPriceGuarantee({ action: 'confirm' }, 6900);
  check('H 纯函数 confirm：同样生效（active=true、appliesTo 含 confirm、上限=目录价 6900）——待确认采购单同享保价', gConfirm.active === true && gConfirm.appliesTo.indexOf('confirm') >= 0 && gConfirm.maxUnitPriceCents === 6900 && gConfirm.policy === 'catalog-cap-v1');
  check('H 上限边界：null/undefined/NaN/负数 → maxUnitPriceCents=null；0→0；小数四舍五入；action 非法 → active=false', buildPriceGuarantee({ action: 'auto' }, null).maxUnitPriceCents === null && buildPriceGuarantee({ action: 'auto' }, undefined).maxUnitPriceCents === null && buildPriceGuarantee({ action: 'auto' }, NaN).maxUnitPriceCents === null && buildPriceGuarantee({ action: 'auto' }, -1).maxUnitPriceCents === null && buildPriceGuarantee({ action: 'auto' }, 0).maxUnitPriceCents === 0 && buildPriceGuarantee({ action: 'auto' }, 9900.6).maxUnitPriceCents === 9901 && buildPriceGuarantee({ action: 'weird' }, 9900).active === false && buildPriceGuarantee(null, 9900).active === false);
  check('H 文案：priceGuaranteeText(6900)=「保价：≤目录价 ¥69」；目录不可得提示按市场价；非法入参安全默认', priceGuaranteeText(buildPriceGuarantee({ action: 'auto' }, 6900)) === '保价：≤目录价 ¥69' && priceGuaranteeText(buildPriceGuarantee({ action: 'auto' }, null)).includes('目录价不可得时按市场价') && priceGuaranteeText(null) === '保价：≤目录价');
  const emptyPlan = createEmptyPlan('u-1');
  check('H 计划构造：createEmptyPlan 自带显式 priceGuarantee（policy 正确、maxUnitPriceCents=null、active=true、appliesTo=[auto,confirm]）', emptyPlan.priceGuarantee && emptyPlan.priceGuarantee.policy === 'catalog-cap-v1' && emptyPlan.priceGuarantee.maxUnitPriceCents === null && emptyPlan.priceGuarantee.active === true && emptyPlan.priceGuarantee.appliesTo.join(',') === 'auto,confirm');
  const legacyDraft = { ...createEmptyPlan('u-1'), name: '旧草稿', productId: 'p-1004', specId: 's-5kg', qty: 1 };
  delete legacyDraft.priceGuarantee;
  const normLegacy = normalizePlan({ ...legacyDraft, priceGuarantee: undefined });
  check('H normalizePlan 旧草稿缺字段 → 派生显式 priceGuarantee（不报错、max=null、active=true）', normLegacy.priceGuarantee && normLegacy.priceGuarantee.policy === 'catalog-cap-v1' && normLegacy.priceGuarantee.maxUnitPriceCents === null && normLegacy.priceGuarantee.active === true);
  const normKeep = normalizePlan({ ...legacyDraft, action: 'auto', priceGuarantee: buildPriceGuarantee({ action: 'auto' }, 12345) });
  check('H normalizePlan 已有 priceGuarantee 上限值保留（不改写为 null）；结构仍规范化', normKeep.priceGuarantee.maxUnitPriceCents === 12345 && normKeep.priceGuarantee.policy === 'catalog-cap-v1' && normKeep.priceGuarantee.active === true);
}
{
  // 真实 API：推荐/保存/读取/列表输出显式字段；防篡改
  await clearPlanState();
  clearData([TPL_KEY, ATTR_KEY]);
  const product1004 = (P('sxg:products') || []).find((item) => item.id === 'p-1004');
  const cat1004 = catalogOf('p-1004', 's-5kg');
  const rec = planApiModule.recommendDraft('p-1004');
  check('H recommendDraft：返回显式 priceGuarantee（policy=catalog-cap-v1、maxUnitPriceCents=目录价 6900、appliesTo=[auto,confirm]、active=true、source=consumer-protection）', rec.priceGuarantee && rec.priceGuarantee.policy === 'catalog-cap-v1' && rec.priceGuarantee.maxUnitPriceCents === cat1004 && cat1004 === 6900 && rec.priceGuarantee.appliesTo.join(',') === 'auto,confirm' && rec.priceGuarantee.active === true && rec.priceGuarantee.source === 'consumer-protection');
  const forged = { policy: 'forged-policy', maxUnitPriceCents: 1, appliesTo: ['auto'], active: false, source: 'user' };
  const saved = await planApi.savePlan({ ...rec, id: '', priceGuarantee: forged });
  const stored = plans().find((p) => p.id === saved.data.plan.id);
  check('H savePlan 返回：data.plan.priceGuarantee 显式为服务端派生值（policy=catalog-cap-v1、上限=6900、active=true、appliesTo 含 auto/confirm）', saved.ok === true && saved.data.plan.priceGuarantee && saved.data.plan.priceGuarantee.policy === 'catalog-cap-v1' && saved.data.plan.priceGuarantee.maxUnitPriceCents === 6900 && saved.data.plan.priceGuarantee.active === true && saved.data.plan.priceGuarantee.appliesTo.join(',') === 'auto,confirm' && saved.data.plan.priceGuarantee.source === 'consumer-protection' && saved.data.plan.priceGuarantee.pricingRule === 'min(market, catalog)');
  check('H 防篡改：草稿伪造的 priceGuarantee 被忽略，落库记录 priceGuarantee 为派生值（policy/上限/active 均非伪造）', !!stored && stored.priceGuarantee && stored.priceGuarantee.policy === 'catalog-cap-v1' && stored.priceGuarantee.maxUnitPriceCents === 6900 && stored.priceGuarantee.active === true && stored.priceGuarantee.source === 'consumer-protection' && stored.priceGuarantee.policy !== 'forged-policy');
  const got = await planApi.getPlan(saved.data.plan.id);
  check('H getPlan 返回：data.plan.priceGuarantee 与 data.raw.priceGuarantee 均显式存在且一致（上限=6900）', got.ok === true && got.data.plan.priceGuarantee && got.data.raw.priceGuarantee && got.data.plan.priceGuarantee.policy === 'catalog-cap-v1' && got.data.raw.priceGuarantee.policy === 'catalog-cap-v1' && got.data.raw.priceGuarantee.maxUnitPriceCents === 6900 && got.data.plan.priceGuarantee.maxUnitPriceCents === 6900);
  check('H getPlan 文案：texts.priceGuarantee =「保价：≤目录价 ¥69」', got.data.plan.texts && got.data.plan.texts.priceGuarantee === '保价：≤目录价 ¥69');
  const overview = await planApi.getOverview();
  const ovPlan = overview.data.plans.find((p) => p.id === saved.data.plan.id);
  check('H getOverview 列表：每张计划带显式 priceGuarantee（policy=catalog-cap-v1、上限=6900、active=true）与 texts.priceGuarantee', !!ovPlan && ovPlan.priceGuarantee.policy === 'catalog-cap-v1' && ovPlan.priceGuarantee.maxUnitPriceCents === 6900 && ovPlan.priceGuarantee.active === true && ovPlan.texts.priceGuarantee === '保价：≤目录价 ¥69');
  // 商品改价 → 读取时上限随当期目录价刷新（存储旧值不锁死）
  const patchedProducts = (P('sxg:products') || []).map((p) => (p.id === 'p-1004' ? { ...p, priceCents: p.priceCents + 1000 } : p));
  setP('sxg:products', patchedProducts);
  const gotRepriced = await planApi.getPlan(saved.data.plan.id);
  check('H 当期目录价变化：读取动态刷新 maxUnitPriceCents=7900（即使存储中仍为 6900），策略字段保持', gotRepriced.data.plan.priceGuarantee.maxUnitPriceCents === 7900 && gotRepriced.data.raw.priceGuarantee.maxUnitPriceCents === 7900 && gotRepriced.data.plan.priceGuarantee.policy === 'catalog-cap-v1' && gotRepriced.data.plan.texts.priceGuarantee === '保价：≤目录价 ¥79');
  setP('sxg:products', (P('sxg:products') || []).map((p) => (p.id === 'p-1004' ? { ...p, priceCents: product1004.priceCents } : p)));
  // 商品下架/移除 → 上限 null、active 仍 true、不报错；文案提示按市场价
  setP('sxg:products', (P('sxg:products') || []).filter((p) => p.id !== 'p-1004'));
  const gotGone = await planApi.getPlan(saved.data.plan.id);
  check('H 目录价不可得（商品移除）：读取不报错，priceGuarantee.maxUnitPriceCents=null、active=true、texts 提示「目录价不可得时按市场价」', gotGone.ok === true && gotGone.data.plan.priceGuarantee.maxUnitPriceCents === null && gotGone.data.plan.priceGuarantee.active === true && gotGone.data.plan.priceGuarantee.policy === 'catalog-cap-v1' && gotGone.data.plan.texts.priceGuarantee.includes('目录价不可得时按市场价'));
  setP('sxg:products', patchedProducts.map((p) => (p.id === 'p-1004' ? { ...p, priceCents: product1004.priceCents } : p)));
  // addFromProduct / 一键转计划 的落库记录带显式字段
  await clearPlanState();
  const added = await planApi.addFromProduct({ productId: 'p-1004', qty: 1 });
  const addedStored = plans().find((p) => p.id === added.data.plan.id);
  check('H addFromProduct 落库：显式 priceGuarantee（上限=目录价 6900、auto 生效、appliesTo 含 confirm）', added.ok === true && addedStored.priceGuarantee && addedStored.priceGuarantee.policy === 'catalog-cap-v1' && addedStored.priceGuarantee.maxUnitPriceCents === 6900 && addedStored.priceGuarantee.active === true && addedStored.priceGuarantee.appliesTo.join(',') === 'auto,confirm');
  // 执行后写回记录仍带/刷新 priceGuarantee
  await planApi.advanceClock(9);
  const afterRun = plans().find((p) => p.id === added.data.plan.id);
  check('H 执行写回：计划记录保留/刷新显式 priceGuarantee（policy 正确、上限=当期目录价、active=true）', !!afterRun && afterRun.priceGuarantee && afterRun.priceGuarantee.policy === 'catalog-cap-v1' && afterRun.priceGuarantee.maxUnitPriceCents === 6900 && afterRun.priceGuarantee.active === true);
}
{
  // 旧计划缺字段：直接注入不含 priceGuarantee 的存储记录 → 读取派生、不写库、不报错；再次编辑保存后落库
  await clearPlanState();
  const oldPlan = { ...applyUnconditionalAutoPreset(createEmptyPlan(USER), { weekday: 4 }), id: 'PLOLDGUAR0001', name: '旧计划无保价字段', productId: 'p-1001', specId: 's-2jin', qty: 1, createdAt: 1700000000000, updatedAt: 1700000000000, nextRunAt: clockNow((await planApi.getClock()).data.clock) + 7 * DAY_MS, guards: { budgetCents: 50000, autoMaxCents: 50000 } };
  delete oldPlan.priceGuarantee;
  setP(PLANS_KEY, [oldPlan]);
  const storageBefore = JSON.stringify(plans());
  const oldGot = await planApi.getPlan('PLOLDGUAR0001');
  const oldOv = await planApi.getOverview();
  check('H 旧计划（存储无 priceGuarantee）：getPlan 动态派生显式字段（policy=catalog-cap-v1、上限=目录价 9900、active=true、appliesTo 含 confirm）且不报错', oldGot.ok === true && oldGot.data.plan.priceGuarantee && oldGot.data.plan.priceGuarantee.policy === 'catalog-cap-v1' && oldGot.data.plan.priceGuarantee.maxUnitPriceCents === 9900 && oldGot.data.plan.priceGuarantee.active === true && oldGot.data.plan.priceGuarantee.appliesTo.join(',') === 'auto,confirm' && oldGot.data.raw.priceGuarantee.maxUnitPriceCents === 9900);
  const oldOvPlan = oldOv.data.plans.find((p) => p.id === 'PLOLDGUAR0001');
  check('H 旧计划：getOverview 列表视图同样派生显式 priceGuarantee 与 texts.priceGuarantee=「保价：≤目录价 ¥99」', oldOvPlan && oldOvPlan.priceGuarantee.policy === 'catalog-cap-v1' && oldOvPlan.priceGuarantee.maxUnitPriceCents === 9900 && oldOvPlan.texts.priceGuarantee === '保价：≤目录价 ¥99');
  check('H 旧计划只读派生不写库：读取后存储记录仍原样（无 priceGuarantee 字段），不抛异常', JSON.stringify(plans()) === storageBefore && plans()[0].priceGuarantee === undefined);
  const oldEdited = await planApi.savePlan({ ...oldGot.data.raw, name: '旧计划编辑后' });
  const oldStored = plans().find((p) => p.id === 'PLOLDGUAR0001');
  check('H 旧计划再次保存：显式 priceGuarantee 落库（上限=9900、policy 正确、active=true）', oldEdited.ok === true && oldStored.priceGuarantee && oldStored.priceGuarantee.policy === 'catalog-cap-v1' && oldStored.priceGuarantee.maxUnitPriceCents === 9900 && oldStored.priceGuarantee.active === true);
}
{
  // confirm 待确认也享保价 + 显式字段；决策/待确认单/确认输出都带 priceGuarantee
  await clearPlanState();
  const savedConfirm = await planApi.savePlan({ ...applyUnconditionalAutoPreset(createEmptyPlan(USER), { weekday: 4 }), id: '', name: '待确认·显式保价', productId: 'p-1001', specId: 's-2jin', qty: 2, schedule: { kind: 'interval', everyDays: 30, hour: 9, leadDays: 0 }, action: PLAN_ACTION.confirm, guards: { budgetCents: 0, autoMaxCents: 0 } });
  const storedConfirm = plans().find((p) => p.id === savedConfirm.data.plan.id);
  check('H confirm 计划保存：priceGuarantee.active=true、appliesTo 含 confirm、上限=目录价 9900（待确认同享保价）', savedConfirm.ok === true && storedConfirm.action === 'confirm' && storedConfirm.priceGuarantee.active === true && storedConfirm.priceGuarantee.appliesTo.join(',') === 'auto,confirm' && storedConfirm.priceGuarantee.maxUnitPriceCents === 9900);
  const chk = await planApi.runCheck({});
  const pdH = chk.data.pendings[0];
  check('H 待确认单记录：显式 priceGuarantee（policy=catalog-cap-v1、上限=9900、active=true、appliesTo 含 confirm）且单价受保价 9900', !!pdH && pdH.priceGuarantee && pdH.priceGuarantee.policy === 'catalog-cap-v1' && pdH.priceGuarantee.maxUnitPriceCents === 9900 && pdH.priceGuarantee.active === true && pdH.priceGuarantee.appliesTo.indexOf('confirm') >= 0 && pdH.unitPriceCents === 9900);
  const confH = await planApi.confirmPending(pdH.id);
  check('H confirmPending 输出：ok.data.priceGuarantee 与 pending.priceGuarantee 显式存在（refresh 自当前目录价 9900、policy 正确）且成交 9900', confH.ok === true && confH.data.priceGuarantee && confH.data.priceGuarantee.policy === 'catalog-cap-v1' && confH.data.priceGuarantee.maxUnitPriceCents === 9900 && confH.data.priceGuarantee.active === true && confH.data.pending.priceGuarantee.maxUnitPriceCents === 9900 && orders()[0].items[0].priceCents === 9900);
}
{
  // 市场高价日：决策对象/模拟输出显式 priceGuarantee + 实付仍按目录价（auto 与 confirm 决策都带）
  await clearPlanState();
  await planApi.advanceClock(HIGH_DAY, { runCheck: false });
  const rawHigh = marketSnapshot(product1001, { day: HIGH_DAY, specId: 's-2jin' }).priceCents;
  check('H 前置：HIGH_DAY 裸市价高于目录价 9900', rawHigh > 9900);
  const draftH = { ...applyUnconditionalAutoPreset(createEmptyPlan(USER), { weekday: 4 }), productId: 'p-1001', specId: 's-2jin', qty: 1, guards: { budgetCents: 50000, autoMaxCents: 50000 } };
  const simAuto = await planApi.simulate(draftH);
  const dA = simAuto.data.decision;
  check('H simulate(auto) 高价日：decision.priceGuarantee 显式（policy=catalog-cap-v1、maxUnitPriceCents=9900、active=true、appliesTo 含 auto/confirm）', simAuto.ok === true && dA.priceGuarantee && dA.priceGuarantee.policy === 'catalog-cap-v1' && dA.priceGuarantee.maxUnitPriceCents === 9900 && dA.priceGuarantee.active === true && dA.priceGuarantee.appliesTo.join(',') === 'auto,confirm' && simAuto.data.priceGuarantee.maxUnitPriceCents === 9900);
  check('H simulate(auto) 高价日实际按目录：unitPriceCents=9900（< 裸市价）、priceProtected=true、marketPriceCents=裸市价、pricingRule=min(market, catalog)', dA.unitPriceCents === 9900 && dA.priceProtected === true && dA.marketPriceCents === rawHigh && dA.priceGuarantee.pricingRule === 'min(market, catalog)');
  const simConfirm = await planApi.simulate({ ...draftH, action: PLAN_ACTION.confirm });
  const dC = simConfirm.data.decision;
  check('H simulate(confirm) 高价日：待确认决策同样享保价 → action=confirm、unitPriceCents=9900、priceGuarantee.active=true、appliesTo 含 confirm', simConfirm.ok === true && dC.action === 'confirm' && dC.unitPriceCents === 9900 && dC.totalCents === 9900 && dC.priceGuarantee.active === true && dC.priceGuarantee.maxUnitPriceCents === 9900 && dC.priceGuarantee.appliesTo.indexOf('confirm') >= 0 && dC.priceProtected === true);
  const lowDraft = { ...draftH, conditions: { mode: 'none', items: [] } };
  const simLow = await planApi.simulate(lowDraft);
  check('H simulate 低价日（同一时刻不同商品无意义，这里用目录上限字段核验）：priceGuarantee.maxUnitPriceCents 始终=目录价 9900 且 unit ≤ 上限', simLow.ok === true && simLow.data.decision.priceGuarantee.maxUnitPriceCents === 9900 && simLow.data.decision.unitPriceCents <= 9900 && simLow.data.decision.totalCents === simLow.data.decision.unitPriceCents * 1);
  await planApi.resetClock();
  // 纯 planCycle 决策均带显式字段（auto 与 confirm）
  const cycPlan = { ...ACTIVE_PLAN, qty: 1, schedule: { kind: 'interval', everyDays: 7, hour: 9, leadDays: 0, weekday: 3, monthDay: 1 }, nextRunAt: 0, lastRunAt: null, lastPurchasedAt: null, guards: { budgetCents: 0, autoMaxCents: 0 } };
  const cycAuto = planCycle(cycPlan, { nowTs: 30 * DAY, baseTs: 0, product: product1001, catalogPriceCents: 9900, marketAt: (day) => marketSnapshot(product1001, { day, specId: 's-2jin' }) });
  check('H planCycle(auto)：每个决策 priceGuarantee 显式且与决策审计一致（policy=catalog-cap-v1、上限=9900、active=true）', cycAuto.decisions.length >= 4 && cycAuto.decisions.every((d) => d.priceGuarantee && d.priceGuarantee.policy === 'catalog-cap-v1' && d.priceGuarantee.maxUnitPriceCents === 9900 && d.priceGuarantee.active === true && d.priceGuarantee.appliesTo.join(',') === 'auto,confirm'));
  const cycConfirm = planCycle({ ...cycPlan, action: PLAN_ACTION.confirm }, { nowTs: 8 * DAY, baseTs: 0, product: product1001, catalogPriceCents: 9900, marketAt: (day) => marketSnapshot(product1001, { day, specId: 's-2jin' }) });
  check('H planCycle(confirm)：待确认决策 priceGuarantee.active=true、appliesTo 含 confirm、单价 ≤ 目录价 9900', cycConfirm.decisions.length >= 2 && cycConfirm.decisions.every((d) => d.action === 'confirm' && d.priceGuarantee.active === true && d.priceGuarantee.appliesTo.indexOf('confirm') >= 0 && d.unitPriceCents <= 9900 && d.priceGuarantee.maxUnitPriceCents === 9900));
}
{
  // 页面显示静态 + 模块导出
  const plansSrcH = readSrc('src/js/pages/plans.js');
  const editorSrcH = readSrc('src/js/pages/plan-editor.js');
  const planCoreSrcH = readSrc('src/js/core/plan.js');
  const planEngineSrcH = readSrc('src/js/core/plan-engine.js');
  const planApiSrcH = readSrc('src/js/api/plan-api.js');
  check('H plans.js 页面：计划卡渲染「保价：≤目录价」徽标（data-role=plan-price-guarantee、data-policy、data-max-unit-cents、data-active），消费 plan.priceGuarantee 与 priceGuaranteeText', plansSrcH.includes("'data-role': 'plan-price-guarantee'") && plansSrcH.includes("'data-policy': guarantee ? String(guarantee.policy || '') : ''") && plansSrcH.includes("'data-max-unit-cents': guaranteeMax") && plansSrcH.includes("'data-active':") && plansSrcH.includes('plan.priceGuarantee') && plansSrcH.includes('priceGuaranteeText(guarantee)') && plansSrcH.includes('保价：≤目录价'));
  check('H plans.js 保障卡：补充显式字段说明 priceGuarantee（policy catalog-cap-v1 / maxUnitPriceCents / appliesTo auto,confirm / auto 与 confirm 均享保价）', plansSrcH.includes("'data-role': 'price-guarantee-policy'") && plansSrcH.includes('priceGuarantee = { policy: "catalog-cap-v1"') && plansSrcH.includes('appliesTo: ["auto","confirm"]') && plansSrcH.includes('auto 自动下单与 confirm 待确认均享保价'));
  check('H plan-editor.js：商品卡渲染「保价：≤目录价」徽标（data-role=editor-price-guarantee、data-policy、data-max-unit-cents、data-active），随商品/规格目录价派生 draft.priceGuarantee', editorSrcH.includes("'data-role': 'editor-price-guarantee'") && editorSrcH.includes("'data-policy': guarantee.policy") && editorSrcH.includes("'data-max-unit-cents': guaranteeMax") && editorSrcH.includes('draft.priceGuarantee = guarantee') && editorSrcH.includes('buildPriceGuarantee({ action: draft.action }, listCents)') && editorSrcH.includes('保价：≤目录价'));
  check('H plan-editor.js 保障卡：补充显式字段说明（data-role=editor-price-guarantee-policy，含 catalog-cap-v1/appliesTo/计划列表徽标）', editorSrcH.includes("'data-role': 'editor-price-guarantee-policy'") && editorSrcH.includes('priceGuarantee = { policy: "catalog-cap-v1"') && editorSrcH.includes('计划列表显示「保价：≤目录价」徽标'));
  check('H 核心/引擎/API 显式字段接线：core 导出 buildPriceGuarantee/priceGuaranteeText/常量；engine decision.priceGuarantee；plan-api 读取派生/保存落库/待确认记录/确认输出/推荐草案均带 priceGuarantee', planCoreSrcH.includes('export function buildPriceGuarantee') && planCoreSrcH.includes('export function priceGuaranteeText') && planCoreSrcH.includes("PRICE_GUARANTEE_POLICY = 'catalog-cap-v1'") && planEngineSrcH.includes('priceGuarantee: buildPriceGuarantee(plan, catalog)') && planApiSrcH.includes('normalized.priceGuarantee = buildPriceGuarantee(normalized, catalogPriceOf(product, normalized.specId))') && planApiSrcH.includes('priceGuarantee: decision.priceGuarantee || buildPriceGuarantee(plan, decision.catalogPriceCents)') && planApiSrcH.includes('priceGuarantee: buildPriceGuarantee({ action: PLAN_ACTION.confirm }, catalogPrice)') && planApiSrcH.includes('priceGuarantee: buildPriceGuarantee({ action: PLAN_ACTION.auto }, catalogPriceCents)') && planApiSrcH.includes('raw: { ...plan, priceGuarantee: view.priceGuarantee }'));
  check('H 模块导出：core.buildPriceGuarantee/priceGuaranteeText/PRICE_GUARANTEE_* 可用；buildPriceGuarantee 不修改入参', typeof planCore.buildPriceGuarantee === 'function' && typeof planCore.priceGuaranteeText === 'function' && typeof planCore.PRICE_GUARANTEE_POLICY === 'string' && (() => { const p = { action: 'auto' }; const g1 = planCore.buildPriceGuarantee(p, 100); g1.appliesTo.push('x'); const g2 = planCore.buildPriceGuarantee(p, 100); return g2.appliesTo.length === 2 && p.priceGuarantee === undefined; })());
}

/* ================================================================== *
 * 收尾
 * ================================================================== */
console.warn = warnBackup;
console.log('\n--------------------------------------------------');
if (failed) {
  console.log('✗ 消费者保障断言失败 ' + failed + ' 项 / 通过 ' + passed + ' 项');
  for (const item of failures) console.log('  · ' + item);
  process.exit(1);
}
console.log('✓ 消费者保障 / 长期自用资格 断言全部通过（' + passed + ' 项）');
process.exit(0);
