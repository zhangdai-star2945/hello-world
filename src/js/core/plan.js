import { CONDITION_MODE } from './constants.js';

/**
 * 定期购 · 计划领域模型（纯函数，顶层不得访问 window / document / localStorage）
 * 职责：采购任务的构造 / 校验 / 归一化 / 调度（下一次执行时刻）/ 文案。
 * 时间语义：所有 `*At` 均为「计划时钟」毫秒（= clock.baseTs + day * DAY_MS），与真实 Date.now() 解耦。
 * 口径来源：docs/09-plan-design.md §2.3 / §2.4 / §3.1
 */

export const DAY_MS = 86400000;
const HOUR_MS = 3600000;

export const PLAN_LIMITS = {
  NAME_MIN: 2,
  NAME_MAX: 20,
  NOTE_MAX: 60,
  QTY_MIN: 1,
  QTY_MAX: 99,
  MAX_PLANS: 20,
  MAX_CONDITIONS: 6,
  LEAD_DAYS_MAX: 14,
  GRACE_DAYS: 3,
  CATCH_UP_MAX: 12,
  LOG_MAX: 200,
  BUDGET_MAX_CENTS: 99999900,
};

export const PLAN_STATUS = { active: 'active', paused: 'paused', done: 'done' };
export const PLAN_STATUS_LABEL = { active: '进行中', paused: '已暂停', done: '已完成' };

export const PLAN_ACTION = { auto: 'auto', confirm: 'confirm' };
export const PLAN_ACTION_LABEL = { auto: '满足条件后自动下单', confirm: '满足条件后生成待确认采购单' };
export const PLAN_ACTION_SHORT = { auto: '自动下单', confirm: '待确认' };

export const SCHEDULE_KINDS = {
  weekly: '每周',
  monthly: '每月',
  interval: '每隔 N 天',
  once: '指定日期',
};

export const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

/** 条件种类 → 中文标签（顺序即下拉框顺序） */
export const CONDITION_KINDS = {
  price: '到手价',
  stock: '库存 / 到货',
  rating: '评分（好评率）',
  reviewCount: '评价数',
  sinceLastPurchase: '距上次采购',
  leadDays: '距计划日',
};

export const CONDITION_KIND_ORDER = ['price', 'stock', 'rating', 'reviewCount', 'sinceLastPurchase', 'leadDays'];

/** 每种条件允许的运算符（第一个为默认） */
export const CONDITION_OPS = {
  price: [
    { value: '<=', label: '≤' },
    { value: '<', label: '<' },
  ],
  stock: [
    { value: '>=', label: '≥' },
    { value: 'in_stock', label: '有货即可' },
  ],
  rating: [{ value: '>=', label: '≥' }],
  reviewCount: [{ value: '>=', label: '≥' }],
  sinceLastPurchase: [{ value: '>=', label: '≥' }],
  leadDays: [{ value: '<=', label: '≤' }],
};

/** 每种条件的默认阈值（编辑器新建一行时用） */
export const CONDITION_DEFAULTS = {
  price: { op: '<=', value: 9900 },
  stock: { op: '>=', value: 10 },
  rating: { op: '>=', value: 95 },
  reviewCount: { op: '>=', value: 500 },
  sinceLastPurchase: { op: '>=', value: 20 },
  leadDays: { op: '<=', value: 3 },
};

/** 单位后缀（编辑器输入框右侧提示） */
export const CONDITION_UNITS = {
  price: '元',
  stock: '件',
  rating: '%',
  reviewCount: '条',
  sinceLastPurchase: '天',
  leadDays: '天',
};

const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const clampInt = (value, min, max, fallback) => {
  const num = Math.round(Number(value));
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
};
const trimText = (value, max) => String(value === null || value === undefined ? '' : value).trim().slice(0, max);

/* ------------------------------------------------------------------ *
 * 一、构造与标识
 * ------------------------------------------------------------------ */

let idSequenceGuard = 0;

/** 计划 id：PL + yyyyMMdd（UTC+8）+ 4 位当日序列 */
export function planIdOf(now, sequence = 1) {
  const d = new Date(now + 8 * HOUR_MS);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return 'PL' + yyyy + mm + dd + String(Math.max(1, Math.round(sequence))).padStart(4, '0');
}

/** 待确认采购单 id：PD + yyyyMMdd（UTC+8）+ 4 位当日序列 */
export function pendingIdOf(now, sequence = 1) {
  const d = new Date(now + 8 * HOUR_MS);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return 'PD' + yyyy + mm + dd + String(Math.max(1, Math.round(sequence))).padStart(4, '0');
}

/** 生成一个条件项（编辑器「添加条件」用） */
export function createCondition(kind = 'price', overrides = {}) {
  const key = CONDITION_KINDS[kind] ? kind : 'price';
  const defaults = CONDITION_DEFAULTS[key];
  const condition = {
    id: 'c-' + Date.now().toString(36) + '-' + (idSequenceGuard += 1).toString(36),
    kind: key,
    op: defaults.op,
    value: defaults.value,
  };
  return { ...condition, ...overrides, kind: key };
}

/** 新建一份空白任务 */
export function createEmptyPlan(userId, overrides = {}) {
  const plan = {
    id: '',
    userId: String(userId || ''),
    name: '',
    note: '',
    status: PLAN_STATUS.active,
    productId: '',
    specId: '',
    qty: 1,
    schedule: { kind: 'weekly', weekday: 3, monthDay: 1, everyDays: 7, offsetDays: 0, hour: 9, leadDays: 0 },
    conditions: { mode: 'all', items: [] },
    action: PLAN_ACTION.confirm,
    guards: { budgetCents: 50000, autoMaxCents: 20000 },
    createdAt: 0,
    updatedAt: 0,
    lastRunAt: null,
    nextRunAt: 0,
    runCount: 0,
    spentCents: 0,
    lastUnitPriceCents: null,
    lastPurchasedAt: null,
    pausedReason: '',
  };
  return {
    ...plan,
    ...overrides,
    schedule: { ...plan.schedule, ...(overrides.schedule || {}) },
    conditions: { ...plan.conditions, ...(overrides.conditions || {}) },
    guards: { ...plan.guards, ...(overrides.guards || {}) },
  };
}

/* ------------------------------------------------------------------ *
 * 二、校验与归一化
 * ------------------------------------------------------------------ */

/**
 * 校验任务草稿
 * @returns {null | { field:string, message:string }} null 表示通过
 */
export function validatePlan(plan) {
  if (!plan || typeof plan !== 'object') return { field: 'plan', message: '任务数据缺失' };
  const name = trimText(plan.name, PLAN_LIMITS.NAME_MAX + 1);
  if (name.length < PLAN_LIMITS.NAME_MIN) return { field: 'name', message: '任务名称至少 ' + PLAN_LIMITS.NAME_MIN + ' 个字' };
  if (name.length > PLAN_LIMITS.NAME_MAX) return { field: 'name', message: '任务名称最多 ' + PLAN_LIMITS.NAME_MAX + ' 个字' };
  if (!plan.productId) return { field: 'productId', message: '请先选择要定期采购的商品' };
  if (!plan.specId) return { field: 'specId', message: '请选择商品规格' };

  const qty = Number(plan.qty);
  if (!Number.isInteger(qty) || qty < PLAN_LIMITS.QTY_MIN || qty > PLAN_LIMITS.QTY_MAX) {
    return { field: 'qty', message: '数量需为 ' + PLAN_LIMITS.QTY_MIN + '–' + PLAN_LIMITS.QTY_MAX + ' 的整数' };
  }

  const schedule = plan.schedule || {};
  if (!SCHEDULE_KINDS[schedule.kind]) return { field: 'schedule.kind', message: '请选择采购周期' };
  if (schedule.kind === 'weekly' && !(Number(schedule.weekday) >= 1 && Number(schedule.weekday) <= 7)) {
    return { field: 'schedule.weekday', message: '请选择星期几' };
  }
  if (schedule.kind === 'monthly' && !(Number(schedule.monthDay) >= 1 && Number(schedule.monthDay) <= 28)) {
    return { field: 'schedule.monthDay', message: '每月采购日需为 1–28 号' };
  }
  if (schedule.kind === 'once') {
    const offset = Number(schedule.offsetDays);
    if (!Number.isInteger(offset) || offset < 0 || offset > 365) {
      return { field: 'schedule.offsetDays', message: '指定日期需为「今天起 0–365 天」' };
    }
  }
  if (schedule.kind === 'interval') {
    const every = Number(schedule.everyDays);
    if (!Number.isInteger(every) || every < 1 || every > 365) return { field: 'schedule.everyDays', message: '间隔天数需为 1–365 的整数' };
  }
  const hour = Number(schedule.hour);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return { field: 'schedule.hour', message: '计划时刻需为 0–23 点' };
  const lead = Number(schedule.leadDays);
  if (!Number.isInteger(lead) || lead < 0 || lead > PLAN_LIMITS.LEAD_DAYS_MAX) {
    return { field: 'schedule.leadDays', message: '提前检查天数需为 0–' + PLAN_LIMITS.LEAD_DAYS_MAX + ' 天' };
  }

  if (!PLAN_ACTION[plan.action]) return { field: 'action', message: '请选择触发后的动作' };

  const items = (plan.conditions && plan.conditions.items) || [];
  if (!Array.isArray(items)) return { field: 'conditions', message: '条件格式不正确' };
  if (items.length > PLAN_LIMITS.MAX_CONDITIONS) return { field: 'conditions', message: '最多 ' + PLAN_LIMITS.MAX_CONDITIONS + ' 个条件' };
  for (const condition of items) {
    if (!condition || !CONDITION_KINDS[condition.kind]) return { field: 'conditions', message: '存在未知的条件类型' };
    const ops = CONDITION_OPS[condition.kind].map((option) => option.value);
    if (ops.indexOf(condition.op) < 0) return { field: 'conditions', message: '条件「' + CONDITION_KINDS[condition.kind] + '」的运算符不合法' };
    if (condition.op !== 'in_stock' && !isFiniteNumber(Number(condition.value))) {
      return { field: 'conditions', message: '条件「' + CONDITION_KINDS[condition.kind] + '」的阈值必须是数字' };
    }
    if (condition.kind === 'price' && Number(condition.value) <= 0) {
      return { field: 'conditions', message: '到手价阈值必须大于 0' };
    }
  }

  const guards = plan.guards || {};
  const budget = Number(guards.budgetCents);
  if (!Number.isFinite(budget) || budget < 0 || budget > PLAN_LIMITS.BUDGET_MAX_CENTS) {
    return { field: 'guards.budgetCents', message: '单次预算上限需为 0–' + Math.round(PLAN_LIMITS.BUDGET_MAX_CENTS / 100) + ' 元' };
  }
  const autoMax = Number(guards.autoMaxCents);
  if (!Number.isFinite(autoMax) || autoMax < 0 || autoMax > PLAN_LIMITS.BUDGET_MAX_CENTS) {
    return { field: 'guards.autoMaxCents', message: '自动下单金额上限需为 0–' + Math.round(PLAN_LIMITS.BUDGET_MAX_CENTS / 100) + ' 元' };
  }
  if (budget > 0 && autoMax > budget) {
    return { field: 'guards.autoMaxCents', message: '自动下单上限不应高于单次预算上限' };
  }

  if (plan.note !== undefined && String(plan.note).length > PLAN_LIMITS.NOTE_MAX) {
    return { field: 'note', message: '备注最多 ' + PLAN_LIMITS.NOTE_MAX + ' 个字' };
  }
  return null;
}

/** 归一化：裁剪文本、夹取数值、规整条件项（不改 id / userId / 统计字段） */
export function normalizePlan(plan) {
  const schedule = plan.schedule || {};
  const items = ((plan.conditions && plan.conditions.items) || []).slice(0, PLAN_LIMITS.MAX_CONDITIONS).map((condition, index) => {
    const kind = CONDITION_KINDS[condition.kind] ? condition.kind : 'price';
    const ops = CONDITION_OPS[kind];
    const op = ops.some((option) => option.value === condition.op) ? condition.op : ops[0].value;
    const normalized = {
      id: condition.id || 'c-' + (index + 1),
      kind,
      op,
      value: kind === 'price' ? Math.max(1, Math.round(Number(condition.value) || 0)) : Math.max(0, Math.round(Number(condition.value) || 0)),
    };
    return normalized;
  });
  return {
    ...plan,
    name: trimText(plan.name, PLAN_LIMITS.NAME_MAX),
    note: trimText(plan.note, PLAN_LIMITS.NOTE_MAX),
    qty: clampInt(plan.qty, PLAN_LIMITS.QTY_MIN, PLAN_LIMITS.QTY_MAX, 1),
    schedule: {
      kind: SCHEDULE_KINDS[schedule.kind] ? schedule.kind : 'weekly',
      weekday: clampInt(schedule.weekday, 1, 7, 3),
      monthDay: clampInt(schedule.monthDay, 1, 28, 1),
      everyDays: clampInt(schedule.everyDays, 1, 365, 7),
      // 「指定日期」用相对计划时钟的天数偏移（0 = 今天），必须白名单保留，否则会被丢弃成「今天」
      offsetDays: clampInt(schedule.offsetDays, 0, 365, 0),
      hour: clampInt(schedule.hour, 0, 23, 9),
      leadDays: clampInt(schedule.leadDays, 0, PLAN_LIMITS.LEAD_DAYS_MAX, 0),
    },
    conditions: { mode: plan.conditions && plan.conditions.mode === CONDITION_MODE.any ? CONDITION_MODE.any : CONDITION_MODE.all, items },
    action: PLAN_ACTION[plan.action] ? plan.action : PLAN_ACTION.confirm,
    guards: {
      budgetCents: clampInt(plan.guards && plan.guards.budgetCents, 0, PLAN_LIMITS.BUDGET_MAX_CENTS, 50000),
      autoMaxCents: clampInt(plan.guards && plan.guards.autoMaxCents, 0, PLAN_LIMITS.BUDGET_MAX_CENTS, 20000),
    },
  };
}

/* ------------------------------------------------------------------ *
 * 三、调度（计划时钟毫秒）
 * ------------------------------------------------------------------ */

const startOfDayTs = (ts) => {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

const addDaysTs = (ts, days) => {
  const d = new Date(ts);
  d.setDate(d.getDate() + days);
  return d.getTime();
};

/** ISO 星期：1 = 周一 … 7 = 周日 */
export function isoWeekday(ts) {
  const day = new Date(ts).getDay();
  return day === 0 ? 7 : day;
}

/**
 * 计算下一次执行时刻（严格大于 afterTs）
 * - weekly：下一个目标星期的 hour 点
 * - monthly：下一个目标日期的 hour 点（1–28 号，规避月末）
 * - interval：lastRunAt 已知则 lastRunAt + N 天；否则 afterTs + N 天
 * - once：不做周期，返回 Infinity（一次性任务执行后置 done）
 */
export function computeNextRun(plan, afterTs) {
  const schedule = (plan && plan.schedule) || {};
  const hour = clampInt(schedule.hour, 0, 23, 9);
  const base = Number.isFinite(afterTs) ? afterTs : 0;
  if (schedule.kind === 'once') return Infinity;

  if (schedule.kind === 'interval') {
    // 间隔型从「上次执行时刻」起算 N 天（首次执行由 plan-api 设成立即到期），不做整点对齐，
    // 否则 09:00 对齐会让「推进一天」在日界上偏一天。
    const every = clampInt(schedule.everyDays, 1, 365, 7);
    const anchor = isFiniteNumber(plan.lastRunAt) ? plan.lastRunAt : base;
    let next = anchor + every * DAY_MS;
    while (next <= base) next += every * DAY_MS;
    return next;
  }

  if (schedule.kind === 'monthly') {
    const monthDay = clampInt(schedule.monthDay, 1, 28, 1);
    const cursor = new Date(base);
    for (let i = 0; i < 14; i += 1) {
      const candidate = new Date(cursor.getFullYear(), cursor.getMonth() + i, monthDay, hour, 0, 0, 0);
      if (candidate.getTime() > base) return candidate.getTime();
    }
    return base + 30 * DAY_MS;
  }

  // weekly
  const weekday = clampInt(schedule.weekday, 1, 7, 3);
  let cursor = startOfDayTs(base) + hour * HOUR_MS;
  for (let i = 0; i < 9; i += 1) {
    if (cursor > base && isoWeekday(cursor) === weekday) return cursor;
    cursor = addDaysTs(cursor, 1);
  }
  return base + 7 * DAY_MS;
}

/** 检查窗口：[nextRunAt − leadDays·DAY, nextRunAt + GRACE_DAYS·DAY] */
export function runWindow(plan) {
  const next = isFiniteNumber(plan.nextRunAt) ? plan.nextRunAt : 0;
  const lead = clampInt(plan.schedule && plan.schedule.leadDays, 0, PLAN_LIMITS.LEAD_DAYS_MAX, 0);
  return { start: next - lead * DAY_MS, end: next + PLAN_LIMITS.GRACE_DAYS * DAY_MS };
}

/** 是否已进入检查窗口（含「已过期但未执行」，由 planCycle 决定补跑） */
export function isDue(plan, nowTs) {
  if (!plan || plan.status !== PLAN_STATUS.active) return false;
  return nowTs >= runWindow(plan).start;
}

/* ------------------------------------------------------------------ *
 * 四、文案
 * ------------------------------------------------------------------ */

export function conditionLabel(kind) {
  return CONDITION_KINDS[kind] || '未知条件';
}

const yuan = (cents) => {
  const value = Number(cents) || 0;
  const text = (value / 100).toFixed(2);
  return '¥' + (text.endsWith('.00') ? text.slice(0, -3) : text);
};

const opTextOf = (condition) => {
  const option = (CONDITION_OPS[condition.kind] || []).find((item) => item.value === condition.op);
  return option ? option.label : String(condition.op);
};

/** 单条条件的中文描述，例如「到手价 ≤ ¥99」「库存 ≥ 10 件」 */
export function conditionText(condition) {
  if (!condition || !CONDITION_KINDS[condition.kind]) return '未知条件';
  const label = CONDITION_KINDS[condition.kind];
  const op = opTextOf(condition);
  if (condition.op === 'in_stock') return label + '：有货即可';
  const value = Number(condition.value) || 0;
  if (condition.kind === 'price') return label + ' ' + op + ' ' + yuan(value);
  if (condition.kind === 'stock') return label + ' ' + op + ' ' + value + ' 件';
  if (condition.kind === 'rating') return label + ' ' + op + ' ' + value + '%';
  if (condition.kind === 'reviewCount') return label + ' ' + op + ' ' + value + ' 条';
  if (condition.kind === 'sinceLastPurchase') return label + '满 ' + value + ' 天';
  if (condition.kind === 'leadDays') return label + ' ' + op + ' ' + value + ' 天';
  return label;
}

/** 周期描述，例如「每周三 09:00 · 提前 2 天检查」 */
export function scheduleText(plan) {
  const schedule = (plan && plan.schedule) || {};
  const hour = clampInt(schedule.hour, 0, 23, 9);
  const time = String(hour).padStart(2, '0') + ':00';
  const lead = clampInt(schedule.leadDays, 0, PLAN_LIMITS.LEAD_DAYS_MAX, 0);
  let base = '';
  if (schedule.kind === 'weekly') base = '每' + WEEKDAY_LABELS[clampInt(schedule.weekday, 1, 7, 3) - 1] + ' ' + time;
  else if (schedule.kind === 'monthly') base = '每月 ' + clampInt(schedule.monthDay, 1, 28, 1) + ' 日 ' + time;
  else if (schedule.kind === 'interval') base = '每隔 ' + clampInt(schedule.everyDays, 1, 365, 7) + ' 天 ' + time;
  else base = '指定日期 ' + time;
  return base + (lead > 0 ? ' · 提前 ' + lead + ' 天检查' : '');
}

/** 条件整体描述，例如「满足全部 2 个条件」/「无条件（纯定期补货）」 */
export function conditionsText(plan) {
  const conditions = (plan && plan.conditions) || { mode: 'all', items: [] };
  if (!conditions.items || !conditions.items.length) return '无条件（按周期直接采购）';
  // 显示文案必须是中文：CONDITION_MODE 的值是 'any'/'all'，直接拼进句子会渲染成「满足any 3 个条件」
  const mode = conditions.mode === CONDITION_MODE.any ? '任一' : '全部';
  return '满足' + mode + ' ' + conditions.items.length + ' 个条件';
}

/** 列表卡片用的一句话摘要 */
export function planSummaryText(plan) {
  const qty = clampInt(plan && plan.qty, PLAN_LIMITS.QTY_MIN, PLAN_LIMITS.QTY_MAX, 1);
  return scheduleText(plan) + ' · ' + qty + ' 件 · ' + conditionsText(plan) + ' · ' + (PLAN_ACTION_SHORT[plan.action] || '待确认');
}

export const planFormat = { yuan, clampInt, trimText };
export default {
  PLAN_LIMITS,
  PLAN_STATUS,
  PLAN_ACTION,
  SCHEDULE_KINDS,
  CONDITION_KINDS,
  createEmptyPlan,
  createCondition,
  validatePlan,
  normalizePlan,
  planIdOf,
  pendingIdOf,
  computeNextRun,
  runWindow,
  isDue,
  conditionText,
  conditionLabel,
  scheduleText,
  conditionsText,
  planSummaryText,
};
