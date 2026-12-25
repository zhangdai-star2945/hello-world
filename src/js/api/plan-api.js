/**
 * 定期购 · 计划数据服务（api 层，唯一写库入口）
 * 与 mock-api 同一契约：所有方法返回 { ok, data, error } 信封，失败 resolve、不 throw。
 * 分工：core/plan.js 管模型、core/market.js 管市场演化、core/plan-engine.js 管决策，
 *       本模块只负责「读写存储 + 调用领域纯函数 + 把副作用执行掉（下单 / 记日志）」。
 * 口径来源：docs/09-plan-design.md §3.4
 */

import {
  MESSAGES,
  PENDING_STATUS,
  STORAGE_KEYS,
  storageKey,
} from '../core/constants.js';
import api from './mock-api.js';
import { local } from './storage.js';
import { marketSnapshot, priceSeries, createClock, clockNow, formatClockDate, formatDayShort, clockDayOf } from '../core/market.js';
import {
  DAY_MS,
  PENDING_TTL_DAYS,
  PENDING_TTL_MS,
  PLAN_LIMITS,
  PLAN_STATUS,
  PLAN_ACTION,
  createEmptyPlan,
  createCondition,
  createUnconditionalAutoPlan,
  normalizePlan,
  validatePlan,
  planIdOf,
  pendingIdOf,
  computeNextRun,
  runWindow,
  isDue,
  isoWeekday,
  buildPriceGuarantee,
  priceGuaranteeText,
  scheduleText,
  planSummaryText,
  conditionsText,
  conditionText,
} from '../core/plan.js';
import { planCycle, decide, evaluateConditions, isDueAt, protectedUnitPriceCents, applyPriceProtection, isUnconditionalConditions } from '../core/plan-engine.js';
import { pushNotification } from './notifications-api.js';

export { PENDING_TTL_DAYS, PENDING_TTL_MS };

const ok = (data) => ({ ok: true, data, error: null });
const fail = (code, message) => ({ ok: false, data: null, error: { code, message } });

const MESSAGES_PLAN = {
  loginRequired: MESSAGES.common.loginRequired,
  notFound: '定期采购任务不存在或已被删除',
  pendingNotFound: '待确认采购单不存在或已处理',
  productNotFound: MESSAGES.product.notFound,
  saveFailed: '保存失败，请检查填写内容后重试',
  pendingExpired: '该待确认采购单已过期（超过 ' + PENDING_TTL_DAYS + ' 天未确认），不再可确认下单；请到「定期购」重新生成或手动下单',
};

/* ================================================================== *
 * 一、基础读写
 * ================================================================== */

async function requireUser() {
  const restored = await api.restoreSession();
  const data = restored && restored.ok ? restored.data : null;
  if (!data || !data.session || !data.user) return { user: null, error: fail('UNAUTHORIZED', MESSAGES_PLAN.loginRequired) };
  return { user: data.user, error: null };
}

const readArray = (key) => {
  const raw = local.get(key, []);
  return Array.isArray(raw) ? raw : [];
};

const readPlans = (userId) => readArray(storageKey.plans(userId));
const writePlans = (userId, plans) => local.set(storageKey.plans(userId), plans.slice(0, PLAN_LIMITS.MAX_PLANS));
const readPending = (userId) => readArray(storageKey.planPending(userId));
const writePending = (userId, list) => local.set(storageKey.planPending(userId), list.slice(0, 100));
const readLogs = (userId) => readArray(storageKey.planLogs(userId));
const writeLogs = (userId, logs) => local.set(storageKey.planLogs(userId), logs.slice(0, PLAN_LIMITS.LOG_MAX));

const catalog = () => {
  const raw = local.get(STORAGE_KEYS.products, []);
  return Array.isArray(raw) ? raw : [];
};
const findProduct = (productId) => catalog().find((item) => item.id === productId) || null;

/**
 * 当期目录/规格价 = 商品目录价 + 规格差价（分）；不可得（商品缺失 / 目录价非有限数或负数）返回 null。
 * 计划保价上限：自动/待确认成交价取 min(市场模拟价, 本值)。
 */
export function catalogPriceOf(product, specId) {
  if (!product) return null;
  const base = Number(product.priceCents);
  if (!Number.isFinite(base) || base < 0) return null;
  const specs = Array.isArray(product.specs) ? product.specs : [];
  const spec = specs.find((item) => item && item.id === specId);
  const delta = spec ? Number(spec.priceDeltaCents) : 0;
  return Math.max(0, Math.round(base + (Number.isFinite(delta) ? delta : 0)));
}

/* ---------------- 待确认采购单有效期（消费者保障：过期自动失效，不再可确认） ---------------- */

/** 待确认单过期时刻：优先 expiresAt；否则 createdAt → at（兼容旧数据）；都缺失返回 null（无法判断年龄，不自动过期） */
export function pendingExpiresAt(record) {
  if (!record || typeof record !== 'object') return null;
  const explicit = Number(record.expiresAt);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  const created = Number(record.createdAt);
  const at = Number(record.at);
  const base = Number.isFinite(created) && created > 0 ? created : (Number.isFinite(at) && at > 0 ? at : NaN);
  return Number.isFinite(base) ? base + PENDING_TTL_MS : null;
}

/** 该待确认单在 nowTs 时刻是否已过期（仅 open 才可能新过期；已标记 expired 恒为 true） */
export function isPendingExpired(record, nowTs) {
  if (!record) return false;
  if (record.status === 'expired') return true;
  if (record.status !== 'open') return false;
  const expiresAt = pendingExpiresAt(record);
  return expiresAt !== null && Number(nowTs) >= expiresAt;
}

/** 纯函数：把到期的 open 待确认单标记为 expired（不改入参）；未到期的原样保留 */
export function expirePendingList(list, nowTs) {
  const expired = [];
  const next = (Array.isArray(list) ? list : []).map((item) => {
    if (!item || item.status !== 'open') return item;
    const expiresAt = pendingExpiresAt(item);
    if (expiresAt === null || Number(nowTs) < expiresAt) return item;
    const marked = { ...item, status: 'expired', expiresAt, expiredAt: Number(nowTs), updatedAt: Number(nowTs) };
    expired.push(marked);
    return marked;
  });
  return { list: next, expired };
}

/** 把某账号到期未确认的待确认单落库：标记 expired + 写执行日志 + 通知买家；返回本次新过期的记录 */
function sweepExpiredPending(userId, nowTs, clockDay) {
  const { list, expired } = expirePendingList(readPending(userId), nowTs);
  if (!expired.length) return [];
  writePending(userId, list);
  appendLogs(userId, expired.map((item) => ({
    clockDay: Number.isFinite(Number(clockDay)) ? Number(clockDay) : clockDayOf(nowTs, readClock(userId).baseTs),
    at: nowTs,
    planId: item.planId,
    planName: item.planName,
    outcome: 'expired',
    message: '待确认采购单 ' + item.id + '（' + (item.title || item.productId || '商品') + ' × ' + item.qty + '）超过 ' + PENDING_TTL_DAYS + ' 天未确认，已自动过期失效，不再可确认下单',
    totalCents: null,
  })));
  for (const item of expired) {
    try {
      pushNotification(userId, {
        type: 'plan-pending-expired',
        title: '待确认采购单已过期',
        body: '「' + (item.planName || '定期购') + '」的待确认采购单 ' + item.id + '（' + (item.title || item.productId || '商品') + ' × ' + item.qty + '）超过 ' + PENDING_TTL_DAYS + ' 天未确认，已自动过期失效，不再可确认下单；如需购买请到「定期购」重新生成或手动下单。',
      }, { now: nowTs });
    } catch (error) {
      /* 通知失败不影响过期主流程 */
    }
  }
  return expired;
}

/** 旧全局时钟的归主：仅用于「未登录 / 无 userId」时读回退值，避免出现空键 */
const LEGACY_OWNER = '__legacy__';

/** 从存储里的 session 记录取 userId（只读，不写任何东西） */
function currentUserId() {
  try {
    const record = local.get(STORAGE_KEYS.session, null);
    if (record && typeof record === 'object' && record.userId) return String(record.userId);
  } catch (error) {
    /* 读会话失败按未登录处理 */
  }
  return null;
}

/**
 * 计划时钟（**按账号各存一份**，DESIGN-GAP-07 修复）。
 * - 读写都在本模块：key = sxg:clock:<userId>
 * - 兼容：某账号还没有自己的键时，**回退读一次**旧的全局键 sxg:clock 作为初值（不删旧键）
 * - 首次访问且没有任何历史时，以「今天 00:00」为基准建立（第 N 天 = 今天 + N 天）
 */
function readClock(userId) {
  const owner = String(userId || currentUserId() || LEGACY_OWNER);
  const raw = local.get(storageKey.clock(owner), null);
  if (raw && typeof raw === 'object' && typeof raw.baseTs === 'number' && Number.isFinite(raw.baseTs)) {
    return createClock(raw.baseTs, raw.day || 0);
  }
  // 回退：旧全局时钟（老数据里可能已有；只读不删，也不写回该键）
  const legacy = local.get(STORAGE_KEYS.clock, null);
  if (legacy && typeof legacy === 'object' && typeof legacy.baseTs === 'number' && Number.isFinite(legacy.baseTs)) {
    return createClock(legacy.baseTs, legacy.day || 0);
  }
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return createClock(today.getTime(), 0);
}

/** 写入某账号的时钟（**只写按账号键**；旧全局键一律不动） */
const writeClock = (userId, clock) => {
  const owner = String(userId || currentUserId() || LEGACY_OWNER);
  const next = createClock(clock && clock.baseTs, clock && clock.day);
  local.set(storageKey.clock(owner), next);
  return next;
};

/** 枚举「有定期购任务的账号」：扫描 sxg:plans:<userId>，空任务表不算（避免空转） */
function accountsWithPlans() {
  const ids = new Set();
  for (const key of local.keys()) {
    if (!key.startsWith(STORAGE_KEYS.plansPrefix)) continue;
    const userId = key.slice(STORAGE_KEYS.plansPrefix.length);
    if (!userId) continue;
    if (readArray(storageKey.plans(userId)).length) ids.add(userId);
  }
  return Array.from(ids).sort();
}

/** 逐条追加执行记录（新的在前） */
function appendLogs(userId, entries) {
  if (!entries || !entries.length) return [];
  const logs = readLogs(userId);
  const created = entries.map((entry, index) => ({
    id: 'LG' + String(entry.at) + '-' + index + '-' + Math.random().toString(36).slice(2, 6),
    clockDay: entry.clockDay,
    at: entry.at,
    planId: entry.planId,
    planName: entry.planName,
    outcome: entry.outcome,
    message: entry.message,
    totalCents: Number.isFinite(entry.totalCents) ? entry.totalCents : null,
    orderId: entry.orderId || null,
    via: entry.via || null,
  }));
  writeLogs(userId, [...created.reverse(), ...logs]);
  return created;
}

/* ================================================================== *
 * 二、视图装配（页面只消费这一层，不再自己拼装领域数据）
 * ================================================================== */

/** 把 plan 装配成页面视图：附商品快照、市场行情、走势、文案 */
function planView(plan, clock, logs) {
  const product = findProduct(plan.productId);
  const nowTs = clockNow(clock);
  const day = clock.day;
  const rawMarket = product ? marketSnapshot(product, { day, specId: plan.specId }) : null;
  // 计划保价：页面展示的「到手价」与条件求值一律用保价后的有效行情 min(市场价, 目录/规格价)
  const catalogPrice = product ? catalogPriceOf(product, plan.specId) : null;
  const market = rawMarket ? applyPriceProtection(rawMarket, catalogPrice) : null;
  // V2-R6：显式保价字段（旧计划缺字段读取时动态派生；上限始终取当期目录/规格价）
  const priceGuarantee = buildPriceGuarantee(plan, catalogPrice);
  const window = runWindow(plan);
  const evaluations = product
    ? evaluateConditions(plan, { nowTs, day, baseTs: clock.baseTs, product, market, plan, lastPurchasedAt: plan.lastPurchasedAt })
    : { ok: false, results: [], matchedText: '商品已下架' };
  const lastLog = (logs || []).find((item) => item.planId === plan.id) || null;
  return {
    ...plan,
    product: product
      ? { id: product.id, title: product.title, emoji: product.emoji, categoryId: product.categoryId, specLabel: (market && market.specLabel) || product.specLabel || '' }
      : { id: plan.productId, title: '商品已下架', emoji: '🚫', categoryId: '', specLabel: '' },
    market,
    priceGuarantee,
    series: product ? priceSeries(product, { day, days: 14, specId: plan.specId }) : [],
    evaluated: { ok: evaluations.ok, results: evaluations.results, matchedText: evaluations.matchedText, mode: evaluations.mode },
    texts: {
      schedule: scheduleText(plan),
      conditions: conditionsText(plan),
      summary: planSummaryText(plan),
      priceGuarantee: priceGuaranteeText(priceGuarantee),
      nextRun: Number.isFinite(plan.nextRunAt) ? formatClockDate(plan.nextRunAt) : '无后续周期',
      window: Number.isFinite(plan.nextRunAt)
        ? formatDayShort(window.start) + ' ~ ' + formatDayShort(window.end)
        : '—',
    },
    due: isDue(plan, nowTs),
    lastLog,
  };
}

/** 概览统计 + 采购日历（都以「计划时钟」为准） */
function buildOverview(userId, clock, plans, pending, logs) {
  const nowTs = clockNow(clock);
  const nowDate = new Date(nowTs);
  const year = nowDate.getFullYear();
  const month = nowDate.getMonth();
  const monthStart = new Date(year, month, 1, 0, 0, 0, 0).getTime();
  const monthEnd = new Date(year, month + 1, 0, 23, 59, 59, 999).getTime();
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  const calendar = [];
  for (let date = 1; date <= daysInMonth; date += 1) {
    const ts = new Date(year, month, date, 0, 0, 0, 0).getTime();
    calendar.push({ day: date, dateText: formatDayShort(ts), ts, status: ts <= nowTs ? 'past' : 'future', items: [], plannedCents: 0 });
  }
  const slotOf = (ts) => calendar.find((slot) => ts >= slot.ts && ts < slot.ts + DAY_MS);

  let monthPlannedCount = 0;
  let monthPlannedCents = 0;
  const activePlans = plans.filter((plan) => plan.status === PLAN_STATUS.active);
  for (const plan of activePlans) {
    const product = findProduct(plan.productId);
    // 用「无历史」的副本推演本月的周期点
    const probe = { ...plan, lastRunAt: null };
    // 关键：不得把计划点回推到任务创建之前（会凭空出现「未执行」的幽灵计划点）
    // F15（task-74）：AI 导入计划的首日/持续次数/结束日也约束日历投影，避免首日前或 done 预演出现幽灵计划点
    const firstTs = plan.firstDate ? scheduleDateToTs(plan.firstDate, (plan.schedule && Number.isFinite(Number(plan.schedule.hour))) ? Number(plan.schedule.hour) : 9) : NaN;
    const floorBase = Math.max(monthStart, plan.createdAt || monthStart);
    const floorTs = Number.isFinite(firstTs) ? Math.max(floorBase, firstTs) : floorBase;
    const endTsBoundary = plan.endDate ? scheduleDateToTs(plan.endDate, 23) + 3599999 : null;
    const repeatCap = Number(plan.repeatCount) >= 1 ? Math.round(Number(plan.repeatCount)) : null;
    let recurrenceRemaining = repeatCap !== null ? Math.max(0, repeatCap - Math.max(0, Math.trunc(Number(plan.cycleCount) || 0))) : null;
    const isBoundedAiPlan = Boolean(plan.firstDate) || repeatCap !== null || endTsBoundary !== null;
    const withinProjection = (ts) => {
      if (recurrenceRemaining !== null && recurrenceRemaining <= 0) return false;
      if (endTsBoundary !== null && ts > endTsBoundary) return false;
      return true;
    };
    let guard = 0;

    const put = (ts) => {
      const slot = slotOf(ts);
      if (!slot) return;
      const market = product ? marketSnapshot(product, { day: clockDayOf(ts, clock.baseTs), specId: plan.specId }) : null;
      // 日历金额同样按计划保价口径：min(市场价, 目录/规格价) × 数量
      const unit = market ? protectedUnitPriceCents(market.priceCents, catalogPriceOf(product, plan.specId)) : 0;
      const cents = unit * plan.qty;
      slot.items.push({
        planId: plan.id,
        planName: plan.name,
        title: product ? product.title : plan.productId,
        qty: plan.qty,
        status: slot.ts < nowTs ? 'missed' : 'planned',
        cents,
      });
      monthPlannedCount += 1;
      monthPlannedCents += cents;
    };

    if (plan.schedule.kind === 'interval') {
      // 间隔型的相位由 nextRunAt 决定：先回退到「不早于创建时」的最早点，再等间距向后铺
      const every = Math.max(1, Math.round(Number(plan.schedule.everyDays) || 7)) * DAY_MS;
      let cursor = Number.isFinite(plan.nextRunAt) ? plan.nextRunAt : floorTs;
      let back = 0;
      while (!isBoundedAiPlan && cursor - every >= floorTs && back < 60) {
        cursor -= every;
        back += 1;
      }
      while (Number.isFinite(cursor) && cursor <= monthEnd && guard < 40) {
        if (!withinProjection(cursor)) break;
        if (cursor >= floorTs) { put(cursor); if (recurrenceRemaining !== null) recurrenceRemaining -= 1; }
        cursor += every;
        guard += 1;
      }
    } else {
      let cursor = (isBoundedAiPlan && Number.isFinite(plan.nextRunAt))
        ? plan.nextRunAt
        : (Number.isFinite(firstTs) && Number.isFinite(plan.nextRunAt) && plan.nextRunAt === firstTs ? firstTs : computeNextRun(probe, floorTs - 1));
      while (Number.isFinite(cursor) && cursor <= monthEnd && guard < 40) {
        if (!withinProjection(cursor)) break;
        if (cursor >= floorTs) { put(cursor); if (recurrenceRemaining !== null) recurrenceRemaining -= 1; }
        cursor = computeNextRun(probe, cursor);
        guard += 1;
      }
    }
  }

  // 已执行：把日志落回日历槽位，覆盖 missed
  const monthLogs = logs.filter((log) => log.at >= monthStart && log.at <= monthEnd);
  for (const log of monthLogs) {
    const slot = slotOf(log.at);
    if (!slot) continue;
    const hit = slot.items.find((item) => item.planId === log.planId);
    if (hit) hit.status = log.outcome === 'auto-ordered' || log.outcome === 'pending' ? 'done' : hit.status;
  }
  // 汇总每个日历格的状态：done（已执行）> 今天 > planned / missed / 空
  for (const slot of calendar) {
    const hasDone = slot.items.some((item) => item.status === PENDING_STATUS.done);
    const isToday = nowTs >= slot.ts && nowTs < slot.ts + DAY_MS;
    if (hasDone) slot.status = 'done';
    else if (isToday) slot.status = 'today';
    else if (slot.items.length) slot.status = slot.ts < nowTs ? 'missed' : 'planned';
    else slot.status = slot.ts < nowTs ? 'past' : 'future';
  }

  const monthDone = monthLogs.filter((log) => log.outcome === 'auto-ordered');
  const stats = {
    activeCount: activePlans.length,
    pausedCount: plans.filter((plan) => plan.status === PLAN_STATUS.paused).length,
    doneCount: plans.filter((plan) => plan.status === PLAN_STATUS.done).length,
    pendingCount: pending.filter((item) => item.status === PENDING_STATUS.open).length,
    monthPlannedCount,
    monthPlannedCents,
    monthDoneCount: monthDone.length,
    monthSpentCents: monthDone.reduce((sum, log) => sum + (log.totalCents || 0), 0),
    autoCount: logs.filter((log) => log.outcome === 'auto-ordered').length,
    confirmCount: logs.filter((log) => log.outcome === 'pending').length,
    monthLabel: year + ' 年 ' + (month + 1) + ' 月',
    logCount: logs.length,
  };
  return { stats, calendar };
}

/* ================================================================== *
 * 三、对外接口
 * ================================================================== */

export async function getClock(userId) {
  const clock = readClock(userId);
  const summary = clockSummary();
  return ok({
    clock,
    nowTs: clockNow(clock),
    day: clock.day,
    dateText: formatClockDate(clockNow(clock)),
    // 多账号视角（DESIGN-GAP-07）：生产端据此消歧「第 N 天」——
    // 各账号时钟不同 → dayMin/dayMax 不同、uniform=false
    dayMin: summary.dayMin,
    dayMax: summary.dayMax,
    uniform: summary.uniform,
    accountCount: summary.accountCount,
    scope: summary.scope,
    perAccount: summary.perAccount,
    accounts: summary.accounts,
    own: summary.own,
    rangeDateText: summary.dateText,
  });
}

/** 推进计划时钟（并按补跑规则立刻执行一次检查） */
export async function advanceClock(days = 1, options = {}) {
  const guard = await requireUser();
  if (guard.error) return guard.error;
  const userId = guard.user.id;
  const step = Math.max(0, Math.min(365, Math.round(Number(days) || 0)));
  const clock = readClock(userId);
  const next = writeClock(userId, createClock(clock.baseTs, clock.day + step));
  if (options.runCheck === false) return ok({ clock: next, ranCheck: null });
  const check = await runCheck({ catchUp: true, userId });
  return ok({ clock: next, ranCheck: check.ok ? check.data : null });
}

export async function resetClock() {
  const guard = await requireUser();
  if (guard.error) return guard.error;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const clock = writeClock(guard.user.id, createClock(today.getTime(), 0));
  return ok({ clock });
}

export async function getOverview(options = {}) {
  const guard = await requireUser();
  if (guard.error) return guard.error;
  const userId = guard.user.id;
  const clock = readClock(userId);
  const nowTs = Number.isFinite(Number(options.now)) ? Number(options.now) : clockNow(clock);
  // 读取即过期清扫：到期的待确认单标记 expired、写日志、通知买家，不再出现在可确认列表
  sweepExpiredPending(userId, nowTs, clock.day);
  const logs = readLogs(userId);
  const plans = readPlans(userId).map((plan) => planView(plan, clock, logs));
  const allPending = readPending(userId);
  const pending = allPending.filter((item) => item.status === PENDING_STATUS.open && !isPendingExpired(item, nowTs));
  const expiredPending = allPending.filter((item) => item && item.status === 'expired').slice(0, 20);
  const { stats, calendar } = buildOverview(userId, clock, plans, pending, logs);
  return ok({
    clock: { ...clock, nowTs: clockNow(clock), dateText: formatClockDate(clockNow(clock)), day: clock.day },
    plans,
    pending,
    expiredPending,
    pendingTtlDays: PENDING_TTL_DAYS,
    logs: logs.slice(0, 40),
    stats,
    calendar,
    limits: PLAN_LIMITS,
  });
}

export async function getPlan(planId) {
  const guard = await requireUser();
  if (guard.error) return guard.error;
  const plan = readPlans(guard.user.id).find((item) => item.id === planId);
  if (!plan) return fail('PLAN_NOT_FOUND', MESSAGES_PLAN.notFound);
  const clock = readClock(guard.user.id);
  // V2-R6：旧计划即使存储里没有 priceGuarantee 字段，读取也动态派生并随 raw 输出（不写库、不报错）
  const view = planView(plan, clock, readLogs(guard.user.id));
  return ok({ plan: view, raw: { ...plan, priceGuarantee: view.priceGuarantee } });
}

/** 新建 / 更新任务（draft.id 为空 = 新建） */
export async function savePlan(draft = {}) {
  const guard = await requireUser();
  if (guard.error) return guard.error;
  const userId = guard.user.id;
  const clock = readClock(userId);
  const plans = readPlans(userId);
  const existing = draft.id ? plans.find((item) => item.id === draft.id) : null;
  if (draft.id && !existing) return fail('PLAN_NOT_FOUND', MESSAGES_PLAN.notFound);
  if (!existing && plans.length >= PLAN_LIMITS.MAX_PLANS) {
    return fail('PLAN_LIMIT', '最多只能创建 ' + PLAN_LIMITS.MAX_PLANS + ' 个定期采购任务');
  }
  const product = findProduct(draft.productId);
  if (!product) return fail('PRODUCT_NOT_FOUND', MESSAGES_PLAN.productNotFound);
  const spec = (product.specs || []).find((item) => item.id === draft.specId) || (product.specs || [])[0];
  if (!spec) return fail('SPEC_NOT_FOUND', '该商品暂无可采购规格');

  const base = existing || createEmptyPlan(userId, { id: '', createdAt: clockNow(clock) });
  const merged = {
    ...base,
    ...draft,
    id: existing ? existing.id : '',
    userId,
    specId: spec.id,
    updatedAt: clockNow(clock),
  };
  // 先按原始输入校验（非法输入必须被拒绝，而不是被归一化悄悄「修好」），再归一化后写库
  const error = validatePlan(merged);
  if (error) return fail('INVALID_PLAN', error.message);
  // F15（task-74）：AI 导入的首次采购日 / 持续次数 / 结束日 —— 仅网页层校验与落库（不改 core）
  const metaError = validateScheduleMeta(merged, clockNow(clock), { checkFuture: !existing || Object.prototype.hasOwnProperty.call(draft, 'firstDate') });
  if (metaError) return fail('INVALID_PLAN', metaError.message);
  const normalized = normalizePlan(merged);
  normalizeScheduleMeta(normalized, merged);
  // V2-R6：显式保价字段以服务端当期目录/规格价为准（忽略草稿里被篡改的 priceGuarantee），随计划对象落库与返回
  normalized.priceGuarantee = buildPriceGuarantee(normalized, catalogPriceOf(product, normalized.specId));

  if (existing) {
    const nextRun = shouldRebase(existing, normalized) ? firstRunAt(normalized, clock) : existing.nextRunAt;
    const updated = { ...existing, ...normalized, nextRunAt: nextRun };
    writePlans(userId, plans.map((item) => (item.id === existing.id ? updated : item)));
    appendLogs(userId, [{
      clockDay: clock.day, at: clockNow(clock), planId: updated.id, planName: updated.name,
      outcome: 'updated', message: '任务已更新：' + scheduleText(updated), totalCents: null,
    }]);
    return ok({ plan: planView(updated, clock, readLogs(userId)) });
  }

  const nowTs = clockNow(clock);
  const sameDay = plans.filter((item) => String(item.id).startsWith(planIdOf(nowTs, 1).slice(0, 10))).length;
  const created = {
    ...normalized,
    id: planIdOf(nowTs, sameDay + 1),
    status: PLAN_STATUS.active,
    createdAt: nowTs,
    updatedAt: nowTs,
    nextRunAt: firstRunAt(normalized, clock),
  };
  writePlans(userId, [created, ...plans]);
  appendLogs(userId, [{
    clockDay: clock.day, at: nowTs, planId: created.id, planName: created.name,
    outcome: 'created', message: '新建任务：' + scheduleText(created), totalCents: null,
  }]);
  return ok({ plan: planView(created, clock, readLogs(userId)) });
}

/** 周期或窗口变化时，下一次执行时刻需要重算（避免改完周期还按旧时间跑） */
function shouldRebase(before, after) {
  const a = before.schedule || {};
  const b = after.schedule || {};
  return (
    a.kind !== b.kind || a.weekday !== b.weekday || a.monthDay !== b.monthDay ||
    a.everyDays !== b.everyDays || a.offsetDays !== b.offsetDays || a.hour !== b.hour ||
    (before.firstDate || null) !== (after.firstDate || null) ||
    (before.repeatCount ?? null) !== (after.repeatCount ?? null) ||
    (before.endDate || null) !== (after.endDate || null) ||
    (before.durationMode || '') !== (after.durationMode || '')
  );
}

/* ---------------- F15（task-74）：AI 导入定期购的首次日 / 持续次数 / 结束日（仅 web 层，不改 core/小程序） ---------------- */
const pad2 = (n) => String(n).padStart(2, '0');
/** 'YYYY-MM-DD' → 本地时区当日 hour:00:00 毫秒；非法返回 NaN */
function scheduleDateToTs(dateStr, hour = 9) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  if (!m) return NaN;
  const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3]);
  const dt = new Date(y, mo - 1, d, hour, 0, 0, 0);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d ? dt.getTime() : NaN;
}
function scheduleDateKey(ts) { const d = new Date(ts); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
/** 校验草稿附加字段（savePlan 落库前）；返回 null 或 { field, message } */
function validateScheduleMeta(plan, nowTs, options = {}) {
  const budget = plan && plan.budgetCents;
  if (budget !== null && budget !== undefined && budget !== '') {
    if (!Number.isInteger(budget) || budget <= 0 || budget > PLAN_LIMITS.BUDGET_MAX_CENTS) {
      return { field: 'budgetCents', message: '预算需大于 0 且不超过 ' + (PLAN_LIMITS.BUDGET_MAX_CENTS / 100) + ' 元' };
    }
  }
  const firstDate = plan && plan.firstDate;
  if (firstDate) {
    if (!Number.isFinite(scheduleDateToTs(firstDate, 9))) return { field: 'firstDate', message: '首次采购日格式应为 YYYY-MM-DD' };
    if (options.checkFuture !== false && String(firstDate) < scheduleDateKey(nowTs)) return { field: 'firstDate', message: '首次采购日不能早于今天（计划时钟 ' + scheduleDateKey(nowTs) + '）' };
  }
  const rc = plan && plan.repeatCount;
  if (rc !== null && rc !== undefined && rc !== '') {
    const n = Number(rc);
    if (!Number.isInteger(n) || n < 1 || n > 365) return { field: 'repeatCount', message: '持续次数需为 1–365 的整数' };
  }
  const endDate = plan && plan.endDate;
  if (endDate) {
    if (!Number.isFinite(scheduleDateToTs(endDate, 23))) return { field: 'endDate', message: '结束日格式应为 YYYY-MM-DD' };
    if (firstDate && String(endDate) < String(firstDate)) return { field: 'endDate', message: '结束日不能早于首次采购日' };
  }
  const mode = plan && plan.durationMode;
  if (mode !== undefined && mode !== null && mode !== '' && ['forever', 'count', 'endDate'].indexOf(mode) < 0) return { field: 'durationMode', message: '持续方式仅支持长期 / 持续次数 / 结束日' };
  if (mode === 'count' && !(Number(rc) >= 1 && Number(rc) <= 365 && Number.isInteger(Number(rc)))) return { field: 'repeatCount', message: '请填写持续次数（1–365 的整数）' };
  if (mode === 'endDate' && !endDate) return { field: 'endDate', message: '请选择结束日（YYYY-MM-DD）' };
  return null;
}
/** 规整落库的附加字段（仅在 draft/merged 含这类字段时写入，旧计划/旧调用不受影响） */
function normalizeScheduleMeta(normalized, merged) {
  const keys = ['firstDate', 'repeatCount', 'endDate', 'durationMode'];
  if (!keys.some((k) => Object.prototype.hasOwnProperty.call(merged, k))) return;
  const rc = merged.repeatCount;
  normalized.firstDate = merged.firstDate ? String(merged.firstDate) : null;
  normalized.repeatCount = rc !== null && rc !== undefined && rc !== '' ? Math.trunc(Number(rc)) : null;
  normalized.endDate = merged.endDate ? String(merged.endDate) : null;
  normalized.durationMode = merged.durationMode === 'count' || merged.durationMode === 'endDate'
    ? merged.durationMode
    : (normalized.repeatCount ? 'count' : (normalized.endDate ? 'endDate' : 'forever'));
  if (merged.budgetCents !== undefined) normalized.budgetCents = merged.budgetCents === null || merged.budgetCents === '' ? null : Math.trunc(Number(merged.budgetCents));
}
/**
 * 执行收尾（对齐小程序 utils/plan-import-fields.js#applyRecurrenceLimits）：
 * 结束日 → 当日 23:59:59.999 之后不再生成；持续次数 → 累计周期数达到 repeatCount 后裁剪多余决策并终止；两者同时存在取更早者。
 * 只裁剪本次 decisions / nextRunAt，不改 core 的 computeNextRun / planCycle。
 */
function applyRecurrenceLimits(plan, cycle = {}) {
  const repeatCount = Number(plan && plan.repeatCount) >= 1 ? Math.round(Number(plan.repeatCount)) : null;
  const endTs = plan && plan.endDate ? scheduleDateToTs(plan.endDate, 23) : NaN;
  const endBoundary = Number.isFinite(endTs) ? endTs + 3599999 : null;
  let cycleCount = Math.max(0, Math.trunc(Number(plan && plan.cycleCount) || 0));
  let decisions = Array.isArray(cycle.decisions) ? cycle.decisions : [];
  if (endBoundary !== null) decisions = decisions.filter((d) => Number(d.nextRunAt === undefined ? d.at : d.nextRunAt) <= endBoundary);
  if (repeatCount !== null) decisions = decisions.slice(0, Math.max(0, repeatCount - cycleCount));
  cycleCount += decisions.length;
  let nextRunAt = Number.isFinite(cycle.nextRunAt) ? cycle.nextRunAt : null;
  if (endBoundary !== null && nextRunAt !== null && nextRunAt > endBoundary) nextRunAt = null;
  if (repeatCount !== null && cycleCount >= repeatCount) nextRunAt = null;
  const bounded = repeatCount !== null || endBoundary !== null;
  const done = nextRunAt === null && (repeatCount !== null || endBoundary !== null || Boolean(plan && plan.schedule && plan.schedule.kind === 'once'));
  return { decisions, nextRunAt, cycleCount, done, bounded, repeatCount, endBoundary };
}
/** 首次执行时刻：带首次采购日的计划（AI 导入）不早于该日 09:00 首次触发；间隔型随后从首日 09:00 起每 N 天；其余无首次日时保持既有规则 */
function firstRunAt(plan, clock) {
  const nowTs = clockNow(clock);
  const firstTs = plan && plan.firstDate ? scheduleDateToTs(plan.firstDate, (plan.schedule && Number.isFinite(Number(plan.schedule.hour))) ? Number(plan.schedule.hour) : 9) : NaN;
  if (Number.isFinite(firstTs)) return firstTs > nowTs ? firstTs : nowTs;
  if (plan.schedule.kind === 'interval') return nowTs;
  if (plan.schedule.kind === 'once') {
    const offset = Math.max(0, Math.round(Number(plan.schedule.offsetDays) || 0));
    const d = new Date(nowTs);
    d.setHours(plan.schedule.hour, 0, 0, 0);
    return d.getTime() + offset * DAY_MS;
  }
  return computeNextRun({ ...plan, lastRunAt: null }, nowTs);
}

export async function deletePlan(planId) {
  const guard = await requireUser();
  if (guard.error) return guard.error;
  const userId = guard.user.id;
  const plans = readPlans(userId);
  if (!plans.some((item) => item.id === planId)) return fail('PLAN_NOT_FOUND', MESSAGES_PLAN.notFound);
  writePlans(userId, plans.filter((item) => item.id !== planId));
  writePending(userId, readPending(userId).filter((item) => item.planId !== planId || item.status !== PENDING_STATUS.open));
  const clock = readClock(userId);
  appendLogs(userId, [{
    clockDay: clock.day, at: clockNow(clock), planId, planName: (plans.find((p) => p.id === planId) || {}).name || '',
    outcome: 'deleted', message: '任务已删除', totalCents: null,
  }]);
  return ok({ removed: true });
}

export async function setPlanStatus(planId, status) {
  const guard = await requireUser();
  if (guard.error) return guard.error;
  const userId = guard.user.id;
  const next = status === PLAN_STATUS.paused ? PLAN_STATUS.paused : PLAN_STATUS.active;
  const clock = readClock(userId);
  const plans = readPlans(userId);
  const plan = plans.find((item) => item.id === planId);
  if (!plan) return fail('PLAN_NOT_FOUND', MESSAGES_PLAN.notFound);
  let updated = { ...plan, status: next, pausedReason: next === PLAN_STATUS.paused ? '用户手动暂停' : '' };
  if (next === PLAN_STATUS.active) {
    // 从暂停恢复：若计划时刻已过，重新对齐到未来，避免一次性补出一堆订单
    const nowTs = clockNow(clock);
    const window = runWindow(plan);
    if (!Number.isFinite(plan.nextRunAt) || nowTs > window.end) updated = { ...updated, nextRunAt: computeNextRun({ ...updated, lastRunAt: null }, nowTs) };
  }
  writePlans(userId, plans.map((item) => (item.id === planId ? updated : item)));
  appendLogs(userId, [{
    clockDay: clock.day, at: clockNow(clock), planId, planName: updated.name,
    outcome: next === PLAN_STATUS.paused ? 'paused' : 'resumed',
    message: next === PLAN_STATUS.paused ? '任务已暂停' : '任务已恢复',
    totalCents: null,
  }]);
  return ok({ plan: planView(updated, clock, readLogs(userId)) });
}

/** 试算：用当前市场与当前条件评估一次，不落库、不记日志 */
export async function simulate(draft = {}) {
  const guard = await requireUser();
  if (guard.error) return guard.error;
  const clock = readClock(guard.user.id);
  const product = draft.productId ? findProduct(draft.productId) : null;
  if (!product) return fail('PRODUCT_NOT_FOUND', MESSAGES_PLAN.productNotFound);
  const plan = normalizePlan({ ...createEmptyPlan(guard.user.id), ...draft, productId: product.id });
  const market = marketSnapshot(product, { day: clock.day, specId: plan.specId });
  const catalogPriceCents = catalogPriceOf(product, plan.specId);
  const decision = decide({
    plan,
    context: {
      nowTs: clockNow(clock), day: clock.day, baseTs: clock.baseTs, product, market, plan,
      lastPurchasedAt: draft.lastPurchasedAt || null,
    },
    unitPriceCents: market.priceCents,
    catalogPriceCents,
  });
  return ok({
    decision,
    market: applyPriceProtection(market, catalogPriceCents),
    rawMarket: market,
    priceGuarantee: buildPriceGuarantee(plan, catalogPriceCents),
    clock: { ...clock, nowTs: clockNow(clock), day: clock.day, dateText: formatClockDate(clockNow(clock)) },
  });
}

/**
 * 执行一次检查（触发点：页面加载 / 推进时钟 / 用户点「立即检查」/ 生产端推进全部账号）
 * 补跑规则见 docs/09-plan-design.md §5：每个周期用该周期当日的市场快照评估。
 *
 * **参数化（DESIGN-GAP-07 修复的关键）**：`options.userId` 指定对**哪个账号**执行检查。
 * 生产端要跑别的账号的检查时，**只用这个参数** —— 绝不切换登录态 / 改 session / 以他人身份登录。
 * 不传时按当前登录账号（买家端行为不变）。
 * 另外提供显式「无鉴权核心」`runCheckFor(userId, options)`，供内部循环调用（不读会话、不写会话）。
 */
async function runCheckFor(userId, options = {}) {
  const owner = String(userId || '');
  if (!owner) return fail('UNAUTHORIZED', MESSAGES_PLAN.loginRequired);
  const clock = readClock(owner);
  const nowTs = Number.isFinite(Number(options.now)) ? Number(options.now) : clockNow(clock);
  // 先清扫已过期的待确认单（标记 expired + 日志 + 通知），过期单不再可确认
  const expiredNow = sweepExpiredPending(owner, nowTs, clock.day);
  const plans = readPlans(userId);
  const pending = readPending(userId);
  const logEntries = [];
  const executed = [];
  const pendings = [];
  const skipped = [];
  let catchUpCount = 0;
  let preordered = 0;
  const touched = new Map();

  const targets = plans.filter((plan) => (options.planId ? plan.id === options.planId : true));
  for (const plan of targets) {
    if (plan.status === PLAN_STATUS.done) continue;
    const product = findProduct(plan.productId);
    if (!product) {
      if (isDue(plan, nowTs)) {
        logEntries.push({
          clockDay: clock.day, at: nowTs, planId: plan.id, planName: plan.name,
          outcome: 'skipped', message: '商品已下架，任务无法执行', totalCents: null,
        });
      }
      continue;
    }
    if (!isDue(plan, nowTs)) continue;

    const marketAt = (day) => marketSnapshot(product, { day, specId: plan.specId });
    const catalogPriceCents = catalogPriceOf(product, plan.specId);
    const cycle = planCycle(plan, {
      nowTs,
      baseTs: clock.baseTs,
      product,
      marketAt,
      maxCycles: PLAN_LIMITS.CATCH_UP_MAX,
      catalogPriceCents,
    });
    // F15（task-74）：先按持续次数 / 结束日裁剪本轮决策；即使本轮全部被裁掉，只要到达边界也要把计划收尾为 done
    const bounded = applyRecurrenceLimits(plan, cycle);
    const decisions = bounded.decisions;
    if (!decisions.length && !bounded.done) continue;
    let spent = 0;
    let runCount = plan.runCount || 0;
    let lastUnitPrice = plan.lastUnitPriceCents;
    let lastPurchasedAt = plan.lastPurchasedAt;
    let autoOrderCount = Number.isFinite(Number(plan.autoOrderCount)) && Number(plan.autoOrderCount) > 0 ? Math.floor(Number(plan.autoOrderCount)) : 0;
    let lastAutoOrderAt = Number.isFinite(Number(plan.lastAutoOrderAt)) && Number(plan.lastAutoOrderAt) > 0 ? Number(plan.lastAutoOrderAt) : null;

    for (let index = 0; index < decisions.length; index += 1) {
      const decision = decisions[index];
      const isLast = index === decisions.length - 1;
      if (decision.action === 'skip') {
        if (decision.catchUp) continue; // 补跑途中的历史未满足周期不刷屏
        if (decision.skipReason === 'paused') continue;
        skipped.push(decision);
        if (isLast) {
          logEntries.push({
            clockDay: clock.day, at: nowTs, planId: plan.id, planName: plan.name,
            outcome: decision.skipReason === 'condition-unmet' ? 'condition-unmet' : 'skipped',
            message: decision.message, totalCents: null,
          });
        }
        continue;
      }

      if (decision.action === 'confirm') {
        const duplicate = pending.find(
          (item) => item.status === PENDING_STATUS.open && item.planId === plan.id && item.at === decision.nextRunAt,
        );
        if (!duplicate) {
          const sequence = pending.filter((item) => String(item.id).startsWith(pendingIdOf(decision.nextRunAt, 1).slice(0, 10))).length + 1;
          const record = {
            id: pendingIdOf(decision.nextRunAt, sequence),
            planId: plan.id,
            planName: plan.name,
            productId: plan.productId,
            specId: plan.specId,
            title: product.title,
            emoji: product.emoji,
            specLabel: ((product.specs || []).find((item) => item.id === plan.specId) || {}).label || product.specLabel || '',
            qty: decision.qty,
            unitPriceCents: decision.unitPriceCents,
            totalCents: decision.totalCents,
            marketPriceCents: decision.marketPriceCents,
            catalogPriceCents: decision.catalogPriceCents,
            priceProtected: decision.priceProtected === true,
            priceGuarantee: decision.priceGuarantee || buildPriceGuarantee(plan, decision.catalogPriceCents),
            reason: decision.message,
            matchedSummary: decision.results,
            clockDay: clock.day,
            at: decision.nextRunAt,
            // 待确认有效期自「生成时刻」起算（补跑生成的旧周期单同样从现在起 7 天内可确认）
            createdAt: nowTs,
            expiresAt: nowTs + PENDING_TTL_MS,
            status: 'open',
          };
          pending.unshift(record);
          pendings.push(record);
        }
        if (decision.catchUp) catchUpCount += 1;
        logEntries.push({
          clockDay: clock.day, at: decision.nextRunAt, planId: plan.id, planName: plan.name,
          outcome: 'pending',
          message: '生成待确认采购单：' + (product.title || plan.productId) + ' × ' + decision.qty + '（' + decision.message + '）',
          totalCents: decision.totalCents,
        });
        continue;
      }

      // action === 'auto'
      const created = await api.createOrderFromPlan({
        items: [{ productId: plan.productId, specId: plan.specId, qty: decision.qty, unitPriceCents: decision.unitPriceCents }],
        source: { planId: plan.id, planName: plan.name },
        at: decision.nextRunAt,
        // 关键：把订单记到**任务所属账号**名下。生产端推进全部账号时，
        // 这里是"替别的账号跑检查"，绝不能靠切换登录态来实现（session 全程不变）。
        ownerUserId: userId,
      });
      if (!created.ok) {
        // CR03-BATCH-BYPASS-01：批次售罄时**不再报错丢弃需求**，改为排队预定（需求不丢）
        if (created.error && created.error.code === 'QTY_STOCK') {
          const preorder = await api.createPreorder({
            productId: plan.productId,
            specId: plan.specId,
            qty: decision.qty,
            planId: plan.id,
            ownerUserId: userId,
          });
          if (preorder.ok) {
            preordered += 1;
            logEntries.push({
              clockDay: clock.day, at: decision.nextRunAt, planId: plan.id, planName: plan.name,
              outcome: 'preordered',
              message: '已转预定（本批次售罄）：' + (product.title || plan.productId) + ' × ' + decision.qty
                + '，预定单 ' + preorder.data.preorder.id + '，等到货按 FIFO 履约',
              totalCents: null,
              preorderId: preorder.data.preorder.id,
            });
            continue;
          }
          logEntries.push({
            clockDay: clock.day, at: decision.nextRunAt, planId: plan.id, planName: plan.name,
            outcome: 'skipped', message: '转预定失败：' + preorder.error.message, totalCents: null,
          });
          continue;
        }
        logEntries.push({
          clockDay: clock.day, at: decision.nextRunAt, planId: plan.id, planName: plan.name,
          outcome: 'skipped', message: '下单失败：' + created.error.message, totalCents: null,
        });
        continue;
      }
      spent += decision.totalCents;
      runCount += 1;
      lastUnitPrice = decision.unitPriceCents;
      lastPurchasedAt = decision.nextRunAt;
      autoOrderCount += 1;
      lastAutoOrderAt = decision.nextRunAt;
      if (decision.catchUp) catchUpCount += 1;
      executed.push({ decision, order: created.data.order });
      logEntries.push({
        clockDay: clock.day, at: decision.nextRunAt, planId: plan.id, planName: plan.name,
        outcome: 'auto-ordered',
        message: '自动下单 ' + created.data.order.id + '：' + (product.title || plan.productId) + ' × ' + decision.qty + '（' + decision.message + '）',
        totalCents: decision.totalCents,
        orderId: created.data.order.id,
      });
    }

    const keptRunDecisions = decisions.filter((item) => item.action !== 'skip');
    const boundedLastRunAt = keptRunDecisions.length ? keptRunDecisions[keptRunDecisions.length - 1].nextRunAt : (plan.lastRunAt || null);
    const onceFinished = plan.schedule.kind === 'once' && (!Number.isFinite(cycle.nextRunAt) || cycle.cycles > 0);
    const doneBySchedule = bounded.done || onceFinished;
    const updated = {
      ...plan,
      status: doneBySchedule ? PLAN_STATUS.done : plan.status,
      nextRunAt: bounded.nextRunAt,
      cycleCount: bounded.cycleCount,
      lastRunAt: boundedLastRunAt,
      lastPurchasedAt: lastPurchasedAt || plan.lastPurchasedAt || null,
      lastUnitPriceCents: lastUnitPrice !== null && lastUnitPrice !== undefined ? lastUnitPrice : plan.lastUnitPriceCents || null,
      autoOrderCount,
      lastAutoOrderAt,
      // V2-R6：执行写回时刷新显式保价上限为当期目录/规格价（商品改价后随读取/执行同步）
      priceGuarantee: buildPriceGuarantee(plan, catalogPriceCents),
      runCount,
      spentCents: (plan.spentCents || 0) + spent,
      updatedAt: nowTs,
    };
    touched.set(plan.id, updated);
    if (onceFinished) {
      logEntries.push({
        clockDay: clock.day, at: nowTs, planId: plan.id, planName: plan.name,
        outcome: 'once-done', message: '一次性任务已执行完毕，任务自动完成', totalCents: null,
      });
    } else if (doneBySchedule && plan.status !== PLAN_STATUS.done) {
      const endText = bounded.endBoundary !== null ? scheduleDateKey(bounded.endBoundary) : '';
      const reasonText = bounded.repeatCount !== null
        ? '已达到持续次数（共 ' + bounded.repeatCount + ' 次）'
        : (endText ? '已到结束日（' + endText + ' 23:59）' : '计划已到边界');
      logEntries.push({
        clockDay: clock.day, at: nowTs, planId: plan.id, planName: plan.name,
        outcome: 'recurrence-done',
        message: reasonText + '：任务自动完成（done），不再生成下一笔' + (bounded.endBoundary !== null ? '；结束日 23:59 后不再触发' : ''),
        totalCents: null,
      });
    }
  }

  if (touched.size) writePlans(userId, plans.map((plan) => touched.get(plan.id) || plan));
  writePending(userId, pending);
  appendLogs(userId, logEntries);

  return ok({
    ran: true,
    executed,
    pendings,
    preordered,
    skipped,
    logs: logEntries,
    expired: expiredNow,
    pendingTtlDays: PENDING_TTL_DAYS,
    catchUpCount,
    clock: { ...clock, nowTs, day: clock.day, dateText: formatClockDate(nowTs) },
  });
}

/** 对外入口：鉴权后转调 runCheckFor（`options.userId` 只允许生产端的全局接口内部使用） */
export async function runCheck(options = {}) {
  const guard = await requireUser();
  if (guard.error) return guard.error;
  const requested = options && options.userId ? String(options.userId) : '';
  // 只有「推进全部账号」这类全局入口才会带 userId；带的时候仍要求调用者是已登录用户
  return runCheckFor(requested || guard.user.id, options);
}

/* ------------------------------------------------------------------ *
 * 三之二、全局视角：推进「全部账号」的时钟（DESIGN-GAP-07 修复）
 * ------------------------------------------------------------------ */

/**
 * 多账号时钟摘要：给生产端顶部时钟条用（各账号天数可能不同）。
 *
 * 口径（用户 2026-10-11 裁定）：**以「有定期购任务的账号」为主显示范围** ——
 * 没有任务的账号永远停在第 0 天，把它们算进来会让范围永远从 0 开始、毫无信息量。
 * `scope` 字段明确告诉页面当前用的是哪个口径；`uniform` 为真时页面才退化成单值。
 */
function clockSummary() {
  const ids = accountsWithPlans();
  const days = ids.map((userId) => ({ userId, day: readClock(userId).day })).sort((a, b) => a.day - b.day);
  const values = days.map((item) => item.day);
  const dayMin = values.length ? Math.min(...values) : 0;
  const dayMax = values.length ? Math.max(...values) : 0;
  // 当前登录账号自己的那一份（有任务时已在 days 里；没有任务时它仍停在自己的天数上）
  const ownId = currentUserId() || LEGACY_OWNER;
  const own = { userId: ownId, day: readClock(ownId).day };
  // 参考日期取「有任务的账号里天数最大的那个」，保证 dateText 与主显示同一条时间线
  const reference = ids.length ? ids.reduce((best, id) => (readClock(id).day > readClock(best).day ? id : best), ids[0]) : ownId;
  return {
    accounts: ids,
    accountCount: ids.length,
    scope: ids.length ? 'withPlans' : 'selfOnly',
    dayMin,
    dayMax,
    uniform: ids.length === 0 ? true : dayMin === dayMax,
    // 各账号明细（页面据此展示范围 + 逐账号列表）
    perAccount: days,
    own,
    day: dayMin,
    dateText: formatClockDate(clockNow(readClock(reference))),
  };
}

/**
 * 推进**所有有定期购任务的账号**的时钟，并对每个账号各跑一次检查。
 * 硬要求：**不切换登录态**（不改 session、不以他人身份登录）—— 逐账号调用 runCheckFor(userId)。
 * @returns {{ ok:true, data:{ days, accounts, ordersCreated, pendingCreated, perAccount, reason } }}
 */
export async function advanceAllClocks(days = 1) {
  const guard = await requireUser();
  if (guard.error) return guard.error;
  const step = Math.max(0, Math.min(365, Math.round(Number(days) || 0)));
  const ids = accountsWithPlans();
  const perAccount = [];
  let ordersCreated = 0;
  let pendingCreated = 0;

  for (const userId of ids) {
    const clock = readClock(userId);
    const next = writeClock(userId, createClock(clock.baseTs, clock.day + step));
    const check = await runCheckFor(userId, { catchUp: true });
    const executed = (check.ok && check.data && check.data.executed) || [];
    const pendings = (check.ok && check.data && check.data.pendings) || [];
    ordersCreated += executed.length;
    pendingCreated += pendings.length;
    perAccount.push({
      userId,
      day: next.day,
      ordersCreated: executed.length,
      pendingCreated: pendings.length,
      ok: Boolean(check.ok),
    });
  }

  return ok({
    days: step,
    accounts: ids.length,
    ordersCreated,
    pendingCreated,
    perAccount,
    summary: clockSummary(),
    // 0 笔时页面必须说明原因，不许静默
    reason: ids.length === 0 ? '当前没有账号存在定期购任务' : '',
  });
}

/** 把**所有有定期购任务的账号**的时钟归零（生产端「重置时钟」用；不动它们的任务与订单） */
export async function resetAllClocks() {
  const guard = await requireUser();
  if (guard.error) return guard.error;
  const ids = accountsWithPlans();
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const perAccount = [];
  for (const userId of ids) {
    const next = writeClock(userId, createClock(today.getTime(), 0));
    perAccount.push({ userId, day: next.day });
  }
  // 当前登录账号即使没有任务，也把自己的时钟归零（买家端语义一致）
  if (!ids.includes(guard.user.id)) {
    const own = writeClock(guard.user.id, createClock(today.getTime(), 0));
    perAccount.push({ userId: guard.user.id, day: own.day });
  }
  return ok({ accounts: perAccount.length, perAccount, summary: clockSummary() });
}

/**
 * 确认一张待确认采购单 → 立刻生成订单
 * 消费者保障：
 * - 过期（超过 PENDING_TTL_DAYS 天未确认）→ 标记 expired 并拒绝确认（PENDING_EXPIRED），不生成订单；
 * - 未确认前不推进计划的 lastPurchasedAt / runCount / spentCents（不视同已购）；确认成功才计入；
 * - 确认时再次保价：成交单价 = min(待确认单原单价, 当前目录/规格价)。
 * @param {string} pendingId
 * @param {{now?:number}} [options] now 可注入（毫秒），用于过期判断测试
 */
export async function confirmPending(pendingId, options = {}) {
  const guard = await requireUser();
  if (guard.error) return guard.error;
  const userId = guard.user.id;
  const clock = readClock(userId);
  const nowTs = Number.isFinite(Number(options.now)) ? Number(options.now) : clockNow(clock);
  // 先把该账号已过期的待确认单全部落库标记（含日志 + 通知）
  sweepExpiredPending(userId, nowTs, clock.day);
  const list = readPending(userId);
  const record = list.find((item) => item.id === pendingId);
  if (record && record.status === 'expired') return fail('PENDING_EXPIRED', MESSAGES_PLAN.pendingExpired);
  if (!record || record.status !== PENDING_STATUS.open) return fail('PENDING_NOT_FOUND', MESSAGES_PLAN.pendingNotFound);

  const product = findProduct(record.productId);
  const catalogPrice = product ? catalogPriceOf(product, record.specId) : null;
  const qty = Math.max(1, Math.round(Number(record.qty) || 1));
  const recordedUnitRaw = Number(record.unitPriceCents);
  const recordedUnit = Number.isFinite(recordedUnitRaw) && recordedUnitRaw > 0
    ? recordedUnitRaw
    : (Number.isFinite(Number(record.totalCents)) && Number(record.totalCents) > 0
      ? Math.round(Number(record.totalCents) / qty)
      : (catalogPrice !== null ? catalogPrice : 0));
  const unitPriceCents = protectedUnitPriceCents(recordedUnit, catalogPrice);
  const totalCents = unitPriceCents * qty;
  const created = await api.createOrderFromPlan({
    items: [{ productId: record.productId, specId: record.specId, qty, unitPriceCents }],
    source: { planId: record.planId, planName: record.planName },
    at: record.at,
  });
  if (!created.ok) return created;
  const updated = {
    ...record,
    status: 'confirmed',
    orderId: created.data.order.id,
    unitPriceCents,
    totalCents,
    confirmedAt: nowTs,
    priceProtectedAtConfirm: catalogPrice !== null && recordedUnit > catalogPrice,
    priceGuarantee: buildPriceGuarantee({ action: PLAN_ACTION.confirm }, catalogPrice),
  };
  writePending(userId, list.map((item) => (item.id === pendingId ? updated : item)));
  const plans = readPlans(userId);
  const plan = plans.find((item) => item.id === record.planId);
  if (plan) {
    writePlans(userId, plans.map((item) => (item.id === plan.id
      ? {
        ...item,
        runCount: (item.runCount || 0) + 1,
        spentCents: (item.spentCents || 0) + totalCents,
        // 确认成功才视同已购：推进 lastPurchasedAt（以待确认单对应的周期时刻为准）
        lastPurchasedAt: Number.isFinite(Number(record.at)) && Number(record.at) > 0 ? Number(record.at) : nowTs,
        lastUnitPriceCents: unitPriceCents,
        priceGuarantee: buildPriceGuarantee({ action: item.action }, catalogPrice),
        updatedAt: nowTs,
      }
      : item)));
  }
  appendLogs(userId, [{
    clockDay: clock.day, at: nowTs, planId: record.planId, planName: record.planName,
    outcome: 'auto-ordered',
    via: 'confirm',
    message: '已确认待确认采购单 ' + record.id + ' → 订单 ' + created.data.order.id,
    totalCents,
    orderId: created.data.order.id,
  }]);
  return ok({ order: created.data.order, pending: updated, totalCents, unitPriceCents, priceProtected: updated.priceProtectedAtConfirm, priceGuarantee: updated.priceGuarantee });
}

export async function dismissPending(pendingId, options = {}) {
  const guard = await requireUser();
  if (guard.error) return guard.error;
  const userId = guard.user.id;
  const clock = readClock(userId);
  const nowTs = Number.isFinite(Number(options.now)) ? Number(options.now) : clockNow(clock);
  sweepExpiredPending(userId, nowTs, clock.day);
  const list = readPending(userId);
  const record = list.find((item) => item.id === pendingId);
  if (record && record.status === 'expired') return fail('PENDING_EXPIRED', MESSAGES_PLAN.pendingExpired);
  if (!record || record.status !== PENDING_STATUS.open) return fail('PENDING_NOT_FOUND', MESSAGES_PLAN.pendingNotFound);
  const updated = { ...record, status: 'dismissed', dismissedAt: nowTs };
  writePending(userId, list.map((item) => (item.id === pendingId ? updated : item)));
  appendLogs(userId, [{
    clockDay: clock.day, at: nowTs, planId: record.planId, planName: record.planName,
    outcome: 'dismissed', message: '已忽略待确认采购单 ' + record.id, totalCents: null,
  }]);
  return ok({ pending: updated });
}

/* ================================================================== *
 * 四、商品详情页入口 / 导航角标
 * ================================================================== */

/**
 * 按商品生成一份默认任务草案
 * 阈值口径（重要，避免「建了任务却永远触发不了」）：
 *   取「当前市价 −5%」与「未来 90 天确定性行情最低价的 102%」两者中较低的一个，
 *   并保证至少比今天低 1 分。市场演化是确定性的，所以这个阈值 100% 可达，
 *   且不会一建任务就立刻下单（tools/plan-check.mjs 对全部演示商品逐一断言可达性）。
 *   边界修正（task-81）：个别商品（如工业品 p-3005）当前市价恰是未来 90 天最低点，
 *   此时不存在"比今天更低"的可达阈值；改为以未来最低价作为阈值，保证推荐任务仍可在 90 天内触发。
 */
export function recommendDraft(productId, options = {}) {
  const product = findProduct(productId);
  if (!product) return null;
  const clock = readClock(options.userId);
  const nowTs = clockNow(clock);
  const specs = Array.isArray(product.specs) ? product.specs : [];
  const specId = options.specId && specs.some((item) => item && item.id === options.specId)
    ? options.specId
    : ((specs[0] || {}).id || '');
  const market = marketSnapshot(product, { day: clock.day, specId });
  const catalogPriceCents = catalogPriceOf(product, specId);
  const dealPriceCents = protectedUnitPriceCents(market ? market.priceCents : 0, catalogPriceCents);
  // 默认「无忧自动定期购」：无条件 + 自动下单 + 每周（不再默认低价门槛）；预算/自动上限至少覆盖 1 件（目录价口径），保持硬保护
  const unit = catalogPriceCents !== null ? catalogPriceCents : dealPriceCents;
  const guardCents = Math.min(PLAN_LIMITS.BUDGET_MAX_CENTS, Math.max(50000, unit));
  return {
    productId,
    specId,
    name: String(product.title || '常购商品').slice(0, 8) + ' · 定期采购',
    note: '',
    qty: 1,
    schedule: { kind: 'weekly', weekday: isoWeekday(nowTs), monthDay: 1, everyDays: 7, offsetDays: 0, hour: 9, leadDays: 0 },
    conditions: { mode: 'none', items: [] },
    action: PLAN_ACTION.auto,
    guards: { budgetCents: guardCents, autoMaxCents: guardCents },
    priceGuarantee: buildPriceGuarantee({ action: PLAN_ACTION.auto }, catalogPriceCents),
    preset: 'unconditional-auto',
    product: { title: product.title, emoji: product.emoji, priceCents: dealPriceCents, catalogPriceCents, marketPriceCents: market ? market.priceCents : null },
  };
}

/** 商品详情页「加入定期采购」：直接按推荐参数建任务 */
export async function addFromProduct(params = {}) {
  const draft = recommendDraft(params.productId, { specId: params.specId });
  if (!draft) return fail('PRODUCT_NOT_FOUND', MESSAGES_PLAN.productNotFound);
  const qty = Math.max(1, Math.min(PLAN_LIMITS.QTY_MAX, Math.round(Number(params.qty) || draft.qty)));
  const product = findProduct(params.productId);
  const unit = catalogPriceOf(product, draft.specId);
  const guardCents = Math.min(PLAN_LIMITS.BUDGET_MAX_CENTS, Math.max(draft.guards.budgetCents, Math.round((unit !== null ? unit : 0) * qty)));
  return savePlan({
    ...draft,
    qty,
    guards: { budgetCents: guardCents, autoMaxCents: guardCents },
    name: params.name || draft.name,
    action: params.action || draft.action,
  });
}

/**
 * 清单复购 · 一键设为每周自动定期购（由 template-api 传入当前可购行）
 * 对每个当前可购 SKU 创建「无条件（mode='none'）+ 自动下单 auto + 每周」计划：
 * - 预算/自动上限 = 当期目录/规格价 × 数量（保价上限口径；保价范围内价格波动不会误触预算跳过，同时仍是硬上限）；
 * - 同商品+规格已有进行中的「每周无条件自动定期购」→ 跳过并说明；清单内重复 / 达到计划数量上限同样跳过并说明；
 * - 单次写入 + 逐条 created 日志；不改变清单本身（useCount 由 template-api 记录）。
 * @param {Array<{productId:string,specId?:string,qty?:number,addQty?:number,titleSnapshot?:string,currentUnitPriceCents?:number}>} rows
 * @param {{templateId?:string, templateName?:string}} [options]
 */
export async function createAutoPlansFromTemplateItems(rows = [], options = {}) {
  const guard = await requireUser();
  if (guard.error) return guard.error;
  const userId = guard.user.id;
  const clock = readClock(userId);
  const nowTs = clockNow(clock);
  const plans = readPlans(userId);
  const existingKeys = new Set();
  for (const plan of plans) {
    if (!plan || plan.status !== PLAN_STATUS.active) continue;
    if (plan.action !== PLAN_ACTION.auto || !isUnconditionalConditions(plan.conditions)) continue;
    if (!plan.schedule || plan.schedule.kind !== 'weekly') continue;
    existingKeys.add(String(plan.productId) + '|' + String(plan.specId));
  }
  const created = [];
  const skipped = [];
  const failed = [];
  const newPlans = [];
  const newLogs = [];
  const seen = new Set();
  const list = Array.isArray(rows) ? rows : [];
  let remainingSlots = Math.max(0, PLAN_LIMITS.MAX_PLANS - plans.length);
  const weekday = isoWeekday(nowTs);
  for (const row of list) {
    const productId = String((row && row.productId) || '');
    const product = findProduct(productId);
    const title = String((product && product.title) || (row && row.titleSnapshot) || productId || '商品');
    if (!product) { failed.push({ productId, specId: String((row && row.specId) || ''), title, reason: '商品已下架' }); continue; }
    const specs = Array.isArray(product.specs) ? product.specs : [];
    const spec = specs.find((item) => item && item.id === (row && row.specId)) || specs[0];
    if (!spec) { failed.push({ productId, specId: String((row && row.specId) || ''), title, reason: '该商品暂无可采购规格' }); continue; }
    const qty = Math.max(1, Math.min(PLAN_LIMITS.QTY_MAX, Math.round(Number(row && (row.addQty || row.qty)) || 1)));
    const key = productId + '|' + String(spec.id);
    if (seen.has(key)) { skipped.push({ productId, specId: String(spec.id), title, reason: '清单内重复商品，已合并跳过' }); continue; }
    seen.add(key);
    if (existingKeys.has(key)) { skipped.push({ productId, specId: String(spec.id), title, reason: '已有进行中的每周无条件自动定期购计划，跳过重复创建' }); continue; }
    if (remainingSlots <= 0) { skipped.push({ productId, specId: String(spec.id), title, reason: '已达最多 ' + PLAN_LIMITS.MAX_PLANS + ' 个计划上限，未创建' }); continue; }
    const catalogPrice = catalogPriceOf(product, spec.id);
    const rowUnit = Number(row && row.currentUnitPriceCents);
    const unit = catalogPrice !== null ? catalogPrice : (Number.isFinite(rowUnit) && rowUnit >= 0 ? Math.round(rowUnit) : 0);
    const budgetCents = Math.max(1, Math.min(PLAN_LIMITS.BUDGET_MAX_CENTS, unit * qty));
    const draft = {
      ...createUnconditionalAutoPlan(userId, {}, { weekday, now: nowTs }),
      name: title.slice(0, 8) + ' · 每周自动',
      note: options.templateName ? ('来自清单「' + String(options.templateName).slice(0, 20) + '」· 可随时暂停/取消') : '来自清单复购 · 可随时暂停/取消',
      productId,
      specId: spec.id,
      qty,
      schedule: { kind: 'weekly', weekday, monthDay: 1, everyDays: 7, offsetDays: 0, hour: 9, leadDays: 0 },
      conditions: { mode: 'none', items: [] },
      action: PLAN_ACTION.auto,
      guards: { budgetCents, autoMaxCents: budgetCents },
    };
    const error = validatePlan(draft);
    if (error) { failed.push({ productId, specId: String(spec.id), title, reason: error.message }); continue; }
    const normalized = normalizePlan(draft);
    const sameDay = plans.concat(newPlans).filter((item) => String(item.id).startsWith(planIdOf(nowTs, 1).slice(0, 10))).length;
    const record = {
      ...normalized,
      priceGuarantee: buildPriceGuarantee(normalized, catalogPrice),
      id: planIdOf(nowTs, sameDay + 1),
      status: PLAN_STATUS.active,
      createdAt: nowTs,
      updatedAt: nowTs,
      nextRunAt: firstRunAt(normalized, clock),
    };
    newPlans.push(record);
    created.push(record);
    newLogs.push({
      clockDay: clock.day, at: nowTs, planId: record.id, planName: record.name,
      outcome: 'created',
      message: '由清单一键创建每周自动定期购：' + scheduleText(record) + '（无条件自动补货，单次预算/自动上限 ' + (budgetCents / 100).toFixed(2) + ' 元）',
      totalCents: null,
    });
    remainingSlots -= 1;
  }
  if (newPlans.length) {
    writePlans(userId, [...newPlans, ...plans]);
    appendLogs(userId, newLogs);
  }
  const notes = [];
  if (created.length) notes.push('已创建 ' + created.length + ' 个每周自动定期购计划');
  if (skipped.length) notes.push('跳过 ' + skipped.length + ' 项');
  if (failed.length) notes.push(failed.length + ' 项未创建');
  return ok({
    created,
    createdCount: created.length,
    skipped,
    failed,
    requested: list.length,
    templateId: String(options.templateId || ''),
    message: notes.length ? notes.join('，') : '清单内没有可创建的商品',
  });
}

/** 导航角标：进行中任务数 + 待确认采购单数 */
export async function planCount(options = {}) {
  const guard = await requireUser();
  if (guard.error) return ok({ activeCount: 0, pendingCount: 0 });
  const userId = guard.user.id;
  const plans = readPlans(userId);
  const pending = readPending(userId);
  const nowTs = Number.isFinite(Number(options.now)) ? Number(options.now) : clockNow(readClock(userId));
  return ok({
    activeCount: plans.filter((plan) => plan.status === PLAN_STATUS.active).length,
    pendingCount: pending.filter((item) => item.status === PENDING_STATUS.open && !isPendingExpired(item, nowTs)).length,
  });
}

export const planApi = {
  getClock,
  advanceClock,
  advanceAllClocks,
  resetClock,
  resetAllClocks,
  getOverview,
  getPlan,
  savePlan,
  deletePlan,
  setPlanStatus,
  simulate,
  runCheck,
  confirmPending,
  dismissPending,
  recommendDraft,
  addFromProduct,
  createAutoPlansFromTemplateItems,
  planCount,
  catalogPriceOf,
  pendingExpiresAt,
  isPendingExpired,
  expirePendingList,
  PENDING_TTL_DAYS,
  PENDING_TTL_MS,
};

export default planApi;
