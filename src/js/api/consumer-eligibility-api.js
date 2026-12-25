/**
 * 聚火购 · 长期自用资格（消费者保障 §1.3 / 个人大额需求豁免 §1.6 依赖）
 * 文件：src/js/api/consumer-eligibility-api.js｜顶层不访问 window/document（经 storage.js）
 *
 * R4 纠偏（规则版本 r4-real-order-repurchase）：资格只看**真实已支付未全额退款订单**，不再由 useCount / 计划计数字段代理。
 *
 * 合同（对 mode7 / bounty-api 稳定导出，同步返回，await 安全）：
 *   getLongTermSelfUseEligibility(userId, { now } = {}) → {
 *     eligible, userId, autoPlan:{...}, template:{...},
 *     templateRepurchaseOrders, matchedOrderIds, templateAttribution,
 *     progress:{ appliedTemplates, matchedOrders, required:2, autoOrders, autoRequired:1, autoQualified, templateQualified },
 *     required:{ autoOrders:1, templateRepurchaseOrders:2 },
 *     reasons:[], summary, generatedAt, policyVersion:'long-term-self-use-v1', rulesRevision:'r4-real-order-repurchase'
 *   }
 *   · 只读 localStorage，不修改任何数据；now 可注入（用于近 30 天展示窗口与 generatedAt）。
 *   · 旧数据缺字段一律安全默认（不抛异常、不误判达标）。
 *
 * 口径：
 *   ⓪ 可计数订单（isPaidUnrefundedOrder）：
 *      - status ∈ paid / shipped / done（排除 pending / canceled / refunded / partially-refunded 等）；
 *      - 未全额退款：refundedAt>0、refunded/fullyRefunded 标记、refundStatus∈refunded/full、afterSales 存在 refunded/refundedAt>0 记录、
 *        或订单级已退金额 ≥ totalCents → 不计；行级已退/退款行不计入覆盖数量；
 *      - 订单归属：订单带 userId/ownerUserId 且与评估用户不一致 → 不计（其它用户/企业订单不计）；
 *      - 必须有 id 与有效 createdAt；同一订单 id 重复出现只算 1 次。
 *   ① 自动定期购 autoPlan.ok（≥1 笔真实自动计划订单，AUTO_REQUIRED_ORDERS=1）：
 *      - 存在 status=active 且 action=auto 且无任何有效筛选条件（mode='none' 或条件项为空/无 kind）的计划；
 *      - 且该计划存在 ≥1 笔「可计数订单」：order.source.type='plan' 且 source.planId=该计划；
 *      - 排除待确认单确认成交：orderId 命中 pending(status='confirmed').orderId，或执行日志为确认日志（via='confirm'/message 以「已确认待确认采购单」开头）；
 *      - 退款 / 取消 / 待付款 / 仅 autoOrderCount 字段或日志而无真实订单 → 不计；planId 已删除/暂停的计划订单不归属任何 active 计划。
 *   ② 清单复购 template.ok（≥2 笔真实清单复购订单，TEMPLATE_REQUIRED_REPURCHASES=2）：
 *      - template-api 在创建清单、加入购物车、用于定期购、一键转每周自动定期购成功时追加写
 *        `sxg:template-attribution:<userId>`：{templateId, templateName, templateCreatedAt, appliedAt, itemsSnapshot:[{productId,specId,qty}], source}；
 *      - 对每条归因（应用事件）快照校验：缺 templateId/appliedAt/商品/规格/非法数量/空快照 → 该记录无效不计（缺规格 fail-closed）；
 *      - 一笔「可计数订单」可归属于某条归因，当且仅当 order.createdAt >= max(appliedAt, templateCreatedAt)
 *        且订单（未退款）行按 productId+specId 汇总数量**逐项覆盖**该归因 itemsSnapshot 的全部商品与数量（覆盖=≥快照数量，允许额外商品）；
 *      - 统计不同订单 id 的匹配数；可来自同一/不同清单；同一订单即使匹配多条归因也只计 1 次；重复应用本身不计数（只影响后续订单的时间锚点）；
 *      - useCount / lastUsedAt / useTemplateForPlan 次数仅展示，不参与 eligible。
 *      - 归因匹配是「订单行覆盖快照」口径；订单结构没有 templateId 字段（本轮不改 mock-api/订单结构），返回 orderSourceTracked:true 表示已按真实订单匹配。
 *   ③ eligible = autoPlan.ok && template.ok；reasons 给出进度与差额。
 */

import { STORAGE_KEYS, storageKey } from '../core/constants.js';
import { DAY_MS, PLAN_ACTION, PLAN_STATUS } from '../core/plan.js';
import { isUnconditionalConditions } from '../core/plan-engine.js';
import { local } from './storage.js';

/** 字段兼容保留：bounty-api / governance-check 以该字符串记录豁免依据版本 */
export const ELIGIBILITY_POLICY_VERSION = 'long-term-self-use-v1';
/** R4 规则修订标识（审计用）：真实订单归因 */
export const ELIGIBILITY_RULES_REVISION = 'r4-real-order-repurchase';
export const AUTO_RECENT_WINDOW_DAYS = 30;
export const TEMPLATE_RECENT_WINDOW_DAYS = 90;
export const AUTO_RECENT_WINDOW_MS = AUTO_RECENT_WINDOW_DAYS * DAY_MS;
export const TEMPLATE_RECENT_WINDOW_MS = TEMPLATE_RECENT_WINDOW_DAYS * DAY_MS;
export const AUTO_REQUIRED_ORDERS = 1;
export const TEMPLATE_REQUIRED_ORDERS = 2;
/** @deprecated 仅历史导出兼容：useCount 不再参与资格 */
export const TEMPLATE_REQUIRED_USE_COUNT = 2;
/** 清单归因存储前缀（template-api 与本模块共用同一常量） */
export const TEMPLATE_ATTRIBUTION_PREFIX = 'sxg:template-attribution:';
export const PAID_ORDER_STATUSES = ['paid', 'shipped', 'done'];

const asObjects = (value) => (Array.isArray(value) ? value.filter((item) => item && typeof item === 'object') : []);
const readList = (key) => {
  try {
    return asObjects(local.get(key, []));
  } catch (error) {
    return [];
  }
};
const finiteNumber = (value) => {
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
};

/** 是否「成功自动下单」留下的执行日志（确认待确认单的日志不计入自动下单） */
export function isAutoOrderLog(log) {
  if (!log || log.outcome !== 'auto-ordered') return false;
  if (log.via === 'confirm' || log.confirmed === true) return false;
  const message = String(log.message || '');
  if (/^已确认待确认采购单/.test(message)) return false;
  return Boolean(log.orderId) || /^自动下单/.test(message);
}

/** 是否待确认单确认成交的日志（用于把人工确认成交排除出「自动下单」资格） */
export function isConfirmOrderLog(log) {
  if (!log || !log.orderId) return false;
  if (log.via === 'confirm' || log.confirmed === true) return true;
  return /^已确认待确认采购单/.test(String(log.message || ''));
}

/**
 * 是否可计入资格的真实订单：已支付（paid/shipped/done）且未全额退款、未取消。
 * 防御性读取多种退款标记；pending/canceled/refunded 一律不计。
 */
export function isPaidUnrefundedOrder(order) {
  if (!order || typeof order !== 'object') return false;
  const status = String(order.status || '');
  if (PAID_ORDER_STATUSES.indexOf(status) < 0) return false;
  if (Number(order.refundedAt) > 0) return false;
  if (order.refunded === true || order.fullyRefunded === true || order.fullRefund === true) return false;
  const rs = String(order.refundStatus || order.refundState || '').toLowerCase();
  if (['refunded', 'refund', 'full', 'full-refund', 'fully-refunded'].indexOf(rs) >= 0) return false;
  if (String(order.statusLabel || '') === '已退款') return false;
  const afterSales = Array.isArray(order.afterSales) ? order.afterSales : [];
  if (afterSales.some((record) => record && (record.status === 'refunded' || Number(record.refundedAt) > 0))) return false;
  const total = Number(order.totalCents);
  if (Number.isFinite(total) && total > 0) {
    const refunded = Math.max(
      Number(order.refundedCents) || 0,
      Number(order.refundedAmountCents) || 0,
      Number(order.refundedTotalCents) || 0,
      Number(order.refundTotalCents) || 0,
      Number(order.refundedNetGrossCents) || 0,
      Number(order.refundedGrossCents) || 0,
    );
    if (refunded >= total) return false;
  }
  return true;
}

/** 订单是否属于评估用户：订单带 userId/ownerUserId 时必须一致；未带归属字段的历史订单按存储键归属 */
function belongsToUser(order, userId) {
  if (!userId) return true;
  const rawOwner = order.userId !== undefined && order.userId !== null && order.userId !== ''
    ? order.userId
    : (order.ownerUserId !== undefined && order.ownerUserId !== null && order.ownerUserId !== '' ? order.ownerUserId : '');
  const owner = String(rawOwner || '').trim();
  return !owner || owner === String(userId);
}

/** 订单行可计入覆盖数量的件数（排除已退款行 / 行级已退数量） */
function lineCountableQty(line) {
  if (!line || typeof line !== 'object') return 0;
  if (!line.productId) return 0;
  const qty = Math.trunc(Number(line.qty) || 0);
  if (qty <= 0) return 0;
  const ls = String(line.status || line.refundStatus || '').toLowerCase();
  if (line.refunded === true || ls === 'refunded' || ls === 'refund' || ls === 'canceled' || ls === 'cancelled') return 0;
  const net = Number(line.netGrossCents);
  const refundedNet = Number(line.refundedNetGrossCents);
  if (Number.isFinite(net) && net > 0 && Number.isFinite(refundedNet) && refundedNet >= net) return 0;
  const refundedQty = Math.max(0, Math.trunc(Number(line.refundedQty) || 0));
  const remain = qty - refundedQty;
  return remain > 0 ? remain : 0;
}

/** 订单行覆盖表：key=productId|specId → 可计入件数 */
function coverageOfOrder(order) {
  const map = new Map();
  for (const line of (Array.isArray(order.items) ? order.items : [])) {
    const qty = lineCountableQty(line);
    if (qty <= 0) continue;
    const key = String(line.productId).trim() + '|' + String(line.specId || '').trim();
    map.set(key, (map.get(key) || 0) + qty);
  }
  return map;
}

/**
 * 归因记录规范化/校验：缺规格/缺商品/非法数量/空快照/缺 appliedAt/属其他用户 → valid=false（不计入匹配）。
 */
export function normalizeTemplateAttribution(record, index = 0, userId = '') {
  const base = {
    index,
    templateId: '',
    templateName: '',
    templateCreatedAt: null,
    appliedAt: null,
    itemsSnapshot: [],
    source: '',
    valid: false,
    reason: '',
  };
  if (!record || typeof record !== 'object') return { ...base, reason: '归因记录格式非法' };
  const appliedAt = finiteNumber(record.appliedAt);
  const createdRaw = finiteNumber(record.templateCreatedAt);
  const templateCreatedAt = createdRaw !== null && createdRaw > 0 ? createdRaw : (appliedAt !== null && appliedAt > 0 ? appliedAt : null);
  const out = {
    ...base,
    templateId: String(record.templateId || '').trim(),
    templateName: String(record.templateName || '').trim() || String(record.templateId || '').trim() || '清单',
    templateCreatedAt,
    appliedAt: appliedAt !== null && appliedAt > 0 ? appliedAt : null,
    source: String(record.source || ''),
  };
  if (userId && record.userId !== undefined && record.userId !== null && String(record.userId) !== String(userId)) {
    return { ...out, reason: '归因属于其他用户' };
  }
  if (!out.templateId) return { ...out, reason: '归因缺少 templateId' };
  if (out.appliedAt === null) return { ...out, reason: '归因缺少有效 appliedAt' };
  if (record.deleted === true) return { ...out, reason: '归因已撤销' };
  const items = Array.isArray(record.itemsSnapshot) ? record.itemsSnapshot : [];
  if (!items.length) return { ...out, reason: '归因快照为空' };
  const merged = new Map();
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') return { ...out, reason: '快照条目格式非法' };
    const productId = String(raw.productId || '').trim();
    const specId = String(raw.specId || '').trim();
    const qty = Number(raw.qty);
    if (!productId) return { ...out, reason: '快照条目缺少商品 productId' };
    if (!specId) return { ...out, reason: '快照条目缺少规格 specId（缺规格不可作为复购归因）' };
    if (!Number.isFinite(qty) || qty < 1 || Math.trunc(qty) !== qty) return { ...out, reason: '快照条目数量非法（需为 ≥1 的整数）' };
    const key = productId + '|' + specId;
    merged.set(key, (merged.get(key) || 0) + qty);
  }
  const itemsSnapshot = Array.from(merged.entries()).map(([key, qty]) => {
    const cut = key.indexOf('|');
    return { productId: key.slice(0, cut), specId: key.slice(cut + 1), qty };
  });
  return { ...out, itemsSnapshot, valid: true, reason: '' };
}

/**
 * 纯函数：对一份数据快照评估长期自用资格（便于测试与复用，不读存储）。
 * @param {{plans?:Array, logs?:Array, pending?:Array, orders?:Array, templates?:Array, attributions?:Array}} snapshot
 * @param {{now?:number, userId?:string}} options
 */
export function evaluateLongTermSelfUseEligibility(snapshot = {}, options = {}) {
  const data = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const plans = asObjects(data.plans);
  const logs = asObjects(data.logs);
  const pending = asObjects(data.pending);
  const orders = asObjects(data.orders);
  const templates = asObjects(data.templates);
  const attributionRaw = Array.isArray(data.attributions)
    ? data.attributions
    : (data.attributions && typeof data.attributions === 'object' ? Object.values(data.attributions) : []);
  const nowValue = finiteNumber(options && options.now);
  const now = nowValue !== null && nowValue > 0 ? nowValue : Date.now();
  const uid = String((options && options.userId) || '');

  /* ---------- 可计数真实订单（已支付未全额退款、属于本用户、id 去重） ---------- */
  const countableOrders = [];
  const seenOrderIds = new Set();
  for (const order of orders) {
    if (!belongsToUser(order, uid)) continue;
    if (!isPaidUnrefundedOrder(order)) continue;
    const id = String(order.id || '').trim();
    const createdAt = finiteNumber(order.createdAt);
    if (!id || createdAt === null || createdAt <= 0) continue;
    if (seenOrderIds.has(id)) continue;
    seenOrderIds.add(id);
    countableOrders.push({ order, id, createdAt, coverage: coverageOfOrder(order) });
  }

  /* ---------- ① 无条件自动定期购 + 真实自动计划订单 ---------- */
  const confirmedOrderIds = new Set(
    pending.filter((item) => item.status === 'confirmed' && item.orderId).map((item) => String(item.orderId)),
  );
  const confirmLogOrderIds = new Set(logs.filter(isConfirmOrderLog).map((log) => String(log.orderId)));
  const isAutoPlanOrder = (entry) => {
    const source = entry.order.source && typeof entry.order.source === 'object' ? entry.order.source : {};
    if (source.type !== 'plan') return false;
    if (!String(source.planId || '')) return false;
    if (confirmedOrderIds.has(entry.id) || confirmLogOrderIds.has(entry.id)) return false;
    return true;
  };

  const activeUnconditionalAutoPlans = [];
  let activePlanCount = 0;
  let activeAutoPlanCount = 0;
  let autoOrdersTotal = 0;
  let autoOrdersRecent = 0;
  let autoEligibleOrderIds = [];
  const sinceRecent = now - AUTO_RECENT_WINDOW_MS;

  for (const plan of plans) {
    const status = plan.status || PLAN_STATUS.active;
    if (status !== PLAN_STATUS.active) continue;
    activePlanCount += 1;
    if (plan.action !== PLAN_ACTION.auto) continue;
    activeAutoPlanCount += 1;
    if (!isUnconditionalConditions(plan.conditions)) continue;

    const planId = String(plan.id || '');
    const planOrders = planId
      ? countableOrders.filter((entry) => String((entry.order.source && entry.order.source.planId) || '') === planId && isAutoPlanOrder(entry))
      : [];
    const total = planOrders.length;
    const recent = planOrders.filter((entry) => entry.createdAt >= sinceRecent && entry.createdAt <= now).length;
    const stamps = planOrders.map((entry) => entry.createdAt).filter((value) => value > 0);
    const lastAutoOrderAt = stamps.length ? Math.max(...stamps) : null;
    autoOrdersTotal += total;
    autoOrdersRecent += recent;
    for (const entry of planOrders) if (autoEligibleOrderIds.indexOf(entry.id) < 0) autoEligibleOrderIds.push(entry.id);
    activeUnconditionalAutoPlans.push({
      planId,
      name: String(plan.name || ''),
      productId: String(plan.productId || ''),
      specId: String(plan.specId || ''),
      qty: Math.max(1, Math.round(Number(plan.qty) || 1)),
      scheduleKind: String((plan.schedule && plan.schedule.kind) || ''),
      autoOrdersTotal: total,
      autoOrdersRecent: recent,
      lastAutoOrderAt,
      matchedOrderIds: planOrders.map((entry) => entry.id),
      qualified: total >= AUTO_REQUIRED_ORDERS,
    });
  }

  const autoOk = activeUnconditionalAutoPlans.some((plan) => plan.qualified);
  let autoReason = '';
  if (!autoOk) {
    if (activePlanCount === 0) autoReason = '没有进行中的定期购计划';
    else if (activeUnconditionalAutoPlans.length === 0) autoReason = '没有「无条件 + 自动下单」的进行中计划（条件型计划或待确认任务不计入）';
    else autoReason = '无条件自动定期购尚无已支付且未全额退款的真实自动下单订单（已累计自动订单 ' + autoOrdersTotal + '/' + AUTO_REQUIRED_ORDERS + ' 笔；待确认单、待付款、取消、退款不计）';
  }
  const autoPlan = {
    ok: autoOk,
    requiredOrders: AUTO_REQUIRED_ORDERS,
    required: AUTO_REQUIRED_ORDERS,
    progress: { matchedOrders: autoOrdersTotal, required: AUTO_REQUIRED_ORDERS, satisfied: autoOk },
    activePlanCount,
    activeAutoPlanCount,
    activeUnconditionalAutoCount: activeUnconditionalAutoPlans.length,
    activeUnconditionalAutoPlans,
    autoOrdersTotal,
    autoOrdersRecent,
    matchedOrderIds: autoEligibleOrderIds,
    windowDays: AUTO_RECENT_WINDOW_DAYS,
    basis: '真实已支付且未全额退款的自动计划订单（source.type=plan 且 source.planId 指向 active 无条件 auto 计划；排除待确认确认单、退款/取消/待付款；仅计划计数字段/日志不构成资格）',
    reason: autoReason,
  };

  /* ---------- ② 清单复购：归因快照 × 真实订单行覆盖 ---------- */
  const templateAttribution = attributionRaw.map((record, index) => normalizeTemplateAttribution(record, index, uid));
  const validAttributions = templateAttribution.filter((item) => item.valid);
  const appliedTemplateIds = [];
  for (const attr of validAttributions) if (appliedTemplateIds.indexOf(attr.templateId) < 0) appliedTemplateIds.push(attr.templateId);
  const sortedAttributions = validAttributions.slice().sort((a, b) => (b.appliedAt - a.appliedAt) || (b.index - a.index));

  const matchedByOrder = new Map();
  for (const entry of countableOrders) {
    for (const attr of sortedAttributions) {
      const threshold = Math.max(attr.appliedAt, attr.templateCreatedAt || 0);
      if (entry.createdAt < threshold) continue;
      const covered = attr.itemsSnapshot.every((item) => (entry.coverage.get(item.productId + '|' + item.specId) || 0) >= item.qty);
      if (!covered) continue;
      const source = entry.order.source && typeof entry.order.source === 'object' ? entry.order.source : {};
      matchedByOrder.set(entry.id, {
        orderId: entry.id,
        createdAt: entry.createdAt,
        status: String(entry.order.status || ''),
        totalCents: finiteNumber(entry.order.totalCents),
        sourceType: String(source.type || 'cart'),
        autoPlanOrder: isAutoPlanOrder(entry),
        templateId: attr.templateId,
        templateName: attr.templateName,
        appliedAt: attr.appliedAt,
        templateCreatedAt: attr.templateCreatedAt,
        itemsSnapshot: attr.itemsSnapshot,
      });
      break;
    }
  }
  const matchedOrders = Array.from(matchedByOrder.values()).sort((a, b) => a.createdAt - b.createdAt);
  const matchedOrderIds = matchedOrders.map((item) => item.orderId);
  const templateRepurchaseOrders = matchedOrderIds.length;
  const templateOk = templateRepurchaseOrders >= TEMPLATE_REQUIRED_ORDERS;

  const repeatTemplates = templates
    .filter((template) => (Number(template.useCount) || 0) >= 2)
    .map((template) => ({
      id: String(template.id || ''),
      name: String(template.name || ''),
      useCount: Math.floor(Number(template.useCount) || 0),
      lastUsedAt: finiteNumber(template.lastUsedAt),
    }));
  const maxUseCount = templates.reduce((max, template) => Math.max(max, Math.floor(Number(template.useCount) || 0)), 0);
  const invalidAttributions = templateAttribution.filter((item) => !item.valid);
  let templateReason = '';
  if (!templateOk) {
    if (!validAttributions.length) {
      if (templateAttribution.length) {
        templateReason = '清单应用归因无效（' + (invalidAttributions[0] ? invalidAttributions[0].reason : '缺少有效快照') + '），无法计入清单复购订单（清单复购需 ' + TEMPLATE_REQUIRED_ORDERS + ' 笔真实订单）';
      } else if (templates.length) {
        templateReason = '清单尚未形成真实复购记录：已应用清单 ' + 0 + ' 个、清单复购订单 0/' + TEMPLATE_REQUIRED_ORDERS + ' 笔（需先使用清单下单；使用次数 useCount=' + maxUseCount + ' 仅展示，不计入资格）';
      } else {
        templateReason = '还没有保存过清单（清单复购需先应用清单并完成 ' + TEMPLATE_REQUIRED_ORDERS + ' 笔真实订单）';
      }
    } else {
      templateReason = '已累计清单复购订单 ' + templateRepurchaseOrders + '/' + TEMPLATE_REQUIRED_ORDERS + ' 笔，还需 ' + (TEMPLATE_REQUIRED_ORDERS - templateRepurchaseOrders) + ' 笔：订单须在应用清单之后创建、已支付且未全额退款，且订单行覆盖该次清单快照的全部商品与数量（退款/取消/待付款不计；useCount 仅展示）';
    }
  }
  const template = {
    ok: templateOk,
    templateRepurchaseOrders,
    requiredOrders: TEMPLATE_REQUIRED_ORDERS,
    required: TEMPLATE_REQUIRED_ORDERS,
    matchedOrderIds,
    matchedOrders,
    templateAttribution,
    invalidAttributions,
    appliedTemplates: appliedTemplateIds.length,
    progress: { appliedTemplates: appliedTemplateIds.length, matchedOrders: templateRepurchaseOrders, required: TEMPLATE_REQUIRED_ORDERS, satisfied: templateOk },
    templatesCount: templates.length,
    maxUseCount,
    useCountDisplayOnly: true,
    useCount: { displayOnly: true, maxUseCount, reachedTwice: maxUseCount >= 2 },
    repeatTemplates,
    orderSourceTracked: true,
    matchBasis: 'order-lines-cover-snapshot',
    note: '订单结构未记录 templateId（本轮不改 mock-api/订单结构）：按「创建/应用/一键转计划后写入的清单归因快照」×「真实已支付未全额退款订单的订单行覆盖（逐项商品+规格+数量）」匹配；同一订单只计 1 次；plan 来源自动订单若满足时间与覆盖条件同样计入清单复购；useCount 仅展示。',
    reason: templateReason,
  };

  const reasons = [];
  if (!autoOk) reasons.push(autoReason);
  if (!templateOk) reasons.push(templateReason);
  const eligible = autoOk && templateOk;
  const appliedTemplates = appliedTemplateIds.length;
  const summary = eligible
    ? '已满足长期自用条件：进行中无条件自动定期购 ' + activeUnconditionalAutoPlans.length + ' 个，已支付未退款的真实自动下单订单 ' + autoOrdersTotal + ' 笔（需 ≥' + AUTO_REQUIRED_ORDERS + '）；清单复购真实订单 ' + templateRepurchaseOrders + ' 笔（需 ≥' + TEMPLATE_REQUIRED_ORDERS + '，已应用清单 ' + appliedTemplates + ' 个）。'
    : '未满足长期自用条件：' + reasons.join('；') + '。';

  return {
    eligible,
    userId: uid,
    autoPlan,
    template,
    templateRepurchaseOrders,
    matchedOrderIds,
    templateAttribution,
    orderSourceTracked: true,
    progress: {
      appliedTemplates,
      matchedOrders: templateRepurchaseOrders,
      required: TEMPLATE_REQUIRED_ORDERS,
      autoOrders: autoOrdersTotal,
      autoRequired: AUTO_REQUIRED_ORDERS,
      autoQualified: autoOk,
      templateQualified: templateOk,
    },
    required: { autoOrders: AUTO_REQUIRED_ORDERS, templateRepurchaseOrders: TEMPLATE_REQUIRED_ORDERS },
    reasons,
    summary,
    generatedAt: now,
    policyVersion: ELIGIBILITY_POLICY_VERSION,
    rulesRevision: ELIGIBILITY_RULES_REVISION,
  };
}

function resolveUserId(userId) {
  const direct = String(userId === undefined || userId === null ? '' : userId).trim();
  if (direct) return direct;
  try {
    const session = local.get(STORAGE_KEYS.session, null);
    if (session && typeof session === 'object' && (session.userId || session.uid)) return String(session.userId || session.uid);
  } catch (error) {
    /* 读会话失败按未登录处理 */
  }
  return '';
}

/**
 * 读取同一用户的计划 / 订单 / 清单 / 清单归因，判断是否满足「无条件自动定期购 + 清单真实复购」。只读、同步返回。
 * @param {string} userId 用户 id（u-xxxx）；缺省时尝试当前会话
 * @param {{now?:number}} [options] now = 毫秒时间戳（默认 Date.now()），用于近 30 天展示窗口与 generatedAt
 */
export function getLongTermSelfUseEligibility(userId, options = {}) {
  const uid = resolveUserId(userId);
  if (!uid) {
    const empty = evaluateLongTermSelfUseEligibility({}, { ...options, userId: '' });
    const reasons = ['缺少用户标识（userId 不能为空）'];
    return {
      ...empty,
      eligible: false,
      reasons,
      autoPlan: { ...empty.autoPlan, ok: false, autoOrdersTotal: 0, autoOrdersRecent: 0 },
      template: { ...empty.template, ok: false },
      summary: '未满足长期自用条件：' + reasons.join('；') + '。',
    };
  }
  const snapshot = {
    plans: readList(storageKey.plans(uid)),
    logs: readList(storageKey.planLogs(uid)),
    pending: readList(storageKey.planPending(uid)),
    orders: readList(storageKey.orders(uid)),
    templates: readList(STORAGE_KEYS.orderTemplatesPrefix + uid),
    attributions: readList(TEMPLATE_ATTRIBUTION_PREFIX + uid),
  };
  return evaluateLongTermSelfUseEligibility(snapshot, { ...options, userId: uid });
}

export const consumerEligibilityApi = {
  getLongTermSelfUseEligibility,
  evaluateLongTermSelfUseEligibility,
  isAutoOrderLog,
  isConfirmOrderLog,
  isPaidUnrefundedOrder,
  normalizeTemplateAttribution,
  ELIGIBILITY_POLICY_VERSION,
  ELIGIBILITY_RULES_REVISION,
  AUTO_RECENT_WINDOW_DAYS,
  TEMPLATE_RECENT_WINDOW_DAYS,
  AUTO_REQUIRED_ORDERS,
  TEMPLATE_REQUIRED_ORDERS,
  TEMPLATE_ATTRIBUTION_PREFIX,
};

export default consumerEligibilityApi;
