/**
 * 定期购 · 生产端领域模型（纯函数，顶层不得访问 window / document / localStorage）
 * 职责：三种粒度的结构定义与校验、状态机、聚合算法（订单行 → 按订单任务 → 按商品批次）。
 * 口径来源：docs/10-factory-design.md §4 §5 §6
 *
 * 粒度语义（对应设计文档的 3 → 2 → 1）：
 *   阶段 3 OrderLine     订单行：平台侧流式接收，最细粒度（一单多商品 = 多行）
 *   阶段 2 OrderTask     按订单任务：公司端整合，**静息态**（无人点击「生成」时停在这里）
 *   阶段 1 ProductBatch  按商品批次：生产经理点「生成」后由 2 聚合而成，是最终生产结果
 */

export const DAY_MS = 86400000;
const HOUR_MS = 3600000;

export const PRODUCTION_LIMITS = {
  MAX_LINES: 500,
  MAX_TASKS: 200,
  MAX_BATCHES: 200,
  MAX_LOG: 200,
  /**
   * 流式接收去重索引上限（修复 A）。
   * 索引只存 `orderId|sourceLineId` 短字符串，不存订单行明细，所以可以比主表窗口大得多：
   * 20000 条约 1.5 MB JSON，远低于 localStorage 通常 5 MB 的配额；同时是 MAX_LINES 的 40 倍，
   * 足以覆盖演示环境（18 商品 × 多个演示账号）数年的订单行总量，且只在超出后才丢最旧记录 ——
   * 届时对应的订单行早已被 MAX_LINES 窗口淘汰，不会再被重复展示。
   */
  MAX_INGESTED: 20000,
  /** 交货期：下单后 N 天交付（计划时钟时间线） */
  DELIVERY_LEAD_DAYS: 7,
  /** 单批最大生产数量（防止把脏数据放大） */
  MAX_BATCH_QTY: 9999,
  /** 单个批次最多保留多少条报工流水（防止异常调用把批次记录撑爆） */
  MAX_BATCH_REPORTS: 200,
};

/** 阶段 1 · 生产批次状态 */
export const BATCH_STATUS = {
  queued: 'queued',
  running: 'running',
  done: 'done',
  canceled: 'canceled',
};
export const BATCH_STATUS_LABEL = { queued: '待排产', running: '生产中', done: '已完工', canceled: '已取消' };

/** 阶段 2 · 按订单任务状态（pooled = 静息态） */
export const TASK_STATUS = {
  pooled: 'pooled',
  aggregated: 'aggregated',
  canceled: 'canceled',
};
export const TASK_STATUS_LABEL = { pooled: '待确认', aggregated: '已生成生产任务', canceled: '已取消' };

/** 阶段 3 · 订单行状态 */
export const LINE_STATUS = {
  streamed: 'streamed',
  grouped: 'grouped',
};
export const LINE_STATUS_LABEL = { streamed: '待整合', grouped: '已整合' };

/** 合法流转表：from → 允许到达的 to 集合 */
export const BATCH_TRANSITIONS = {
  queued: ['running', 'canceled'],
  running: ['done', 'canceled'],
  done: [],
  canceled: [],
};

/** 用户角色 */
export const USER_ROLE = { shopper: 'shopper', factory: 'factory' };

/* ------------------------------------------------------------------ *
 * 一、标识与时间
 * ------------------------------------------------------------------ */

const stampOf = (now) => {
  const d = new Date(now + 8 * HOUR_MS);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return yyyy + mm + dd;
};

const seq = (n) => String(Math.max(1, Math.round(Number(n) || 1))).padStart(4, '0');

/** 订单行 id：OL + yyyyMMdd(UTC+8) + 4 位日序 */
export function lineIdOf(now, sequence = 1) {
  return 'OL' + stampOf(now) + seq(sequence);
}

/** 按订单任务 id：PT + yyyyMMdd(UTC+8) + 4 位日序 */
export function taskIdOf(now, sequence = 1) {
  return 'PT' + stampOf(now) + seq(sequence);
}

/**
 * 订单任务复合键（修复 B1：跨账号同日订单号碰撞串单）。
 * 订单号只在「单账号内」按天唯一，两个账号同一天都下首单会得到相同 orderId；
 * 因此一切「按订单分桶 / 去重 / 溯源定位」都必须用 userId + '|' + orderId，不能只用 orderId。
 * task.orderId 仍保留原始订单号给 UI 展示，userId 单独保留以示归属。
 */
export function orderTaskKey(userId, orderId) {
  return String(userId === null || userId === undefined ? '' : userId) + '|' + String(orderId === null || orderId === undefined ? '' : orderId);
}

/** 生产批次 id：PB + yyyyMMdd(UTC+8) + 4 位日序 */
export function batchIdOf(now, sequence = 1) {
  return 'PB' + stampOf(now) + seq(sequence);
}

/** 交货期：下单时间 + N 天 */
export function computeDueAt(orderAt, leadDays = PRODUCTION_LIMITS.DELIVERY_LEAD_DAYS) {
  return (Number(orderAt) || 0) + Math.max(0, Math.round(Number(leadDays) || 0)) * DAY_MS;
}

/**
 * 手机号掩码：13800138000 → 138****8000（前 3 后 4，中间四位一律星号）
 * 非 11 位号码返回空串，由调用方回落。
 */
export function maskPhone(phone) {
  const text = String(phone === null || phone === undefined ? '' : phone).replace(/\D/g, '');
  if (text.length !== 11) return '';
  return text.slice(0, 3) + '****' + text.slice(7);
}

/**
 * 下单人展示标签：昵称 + 掩码手机号，形如 '小林/138****8000'。
 * 用于生产端「来源订单」区分跨账号同日同号的订单（修复 D）；
 * **只输出昵称与掩码手机号**，明文手机号一律不得外流到生产端的全局键里。
 * 昵称为空（演示账号 13900139000 即如此）时只显示掩码手机号；两者都缺则空串。
 */
export function userLabel(user) {
  const nickname = String((user && user.nickname) || '').trim();
  const masked = maskPhone(user && user.phone);
  if (nickname && masked) return nickname + '/' + masked;
  return nickname || masked || '';
}

/** 「2026-10-11」 */
export function formatDay(ts) {
  if (!Number.isFinite(Number(ts))) return '—';
  const d = new Date(Number(ts));
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

/** 剩余交期文案：'还有 3 天' / '已逾期 2 天' */
export function dueText(dueAt, now) {
  if (!Number.isFinite(Number(dueAt))) return '—';
  const days = Math.ceil((Number(dueAt) - Number(now)) / DAY_MS);
  if (days > 0) return '还有 ' + days + ' 天';
  if (days === 0) return '今天到期';
  return '已逾期 ' + Math.abs(days) + ' 天';
}

/* ------------------------------------------------------------------ *
 * 二、构造与校验
 * ------------------------------------------------------------------ */

/** 由一条订单行构造阶段 3 记录 */
export function createLine(source, overrides = {}) {
  const qty = Math.max(1, Math.round(Number(source && source.qty) || 1));
  const unit = Math.max(0, Math.round(Number(source && source.unitPriceCents) || 0));
  return {
    lineId: '',
    orderId: String((source && source.orderId) || ''),
    orderAt: Number(source && source.orderAt) || 0,
    userId: String((source && source.userId) || ''),
    source: source && source.source === 'plan' ? 'plan' : 'manual',
    planName: String((source && source.planName) || ''),
    productId: String((source && source.productId) || ''),
    specId: String((source && source.specId) || ''),
    title: String((source && source.title) || ''),
    emoji: String((source && source.emoji) || '🛍️'),
    specLabel: String((source && source.specLabel) || ''),
    qty,
    unitPriceCents: unit,
    lineTotalCents: Math.round(Number((source && source.lineTotalCents) || unit * qty) || 0),
    receivedAt: Number(source && source.receivedAt) || 0,
    status: LINE_STATUS.streamed,
    ...overrides,
  };
}

/** 由一组订单行构造阶段 2 任务（同一订单） */
export function createTaskFromLines(orderId, lines, overrides = {}) {
  const items = (lines || []).map((line) => ({
    lineId: line.lineId,
    // 修复 B1/退款过滤：保留来源订单行 id，退款时才能按行精确定位
    sourceLineId: String(line.sourceLineId || ''),
    productId: line.productId,
    specId: line.specId,
    title: line.title,
    emoji: line.emoji,
    specLabel: line.specLabel,
    qty: line.qty,
  }));
  const first = (lines && lines[0]) || {};
  const orderAt = Math.min(...(lines || []).map((line) => Number(line.orderAt) || Infinity));
  const userId = String((overrides && overrides.userId) || first.userId || '');
  const rawOrderId = String(orderId || '');
  return {
    taskId: '',
    orderId: rawOrderId,
    orderKey: orderTaskKey(userId, rawOrderId),
    orderAt: Number.isFinite(orderAt) ? orderAt : Number(first.orderAt) || 0,
    userId,
    source: first.source === 'plan' ? 'plan' : 'manual',
    planName: String(first.planName || ''),
    items,
    qtyTotal: items.reduce((sum, item) => sum + (Number(item.qty) || 0), 0),
    dueAt: computeDueAt(Number.isFinite(orderAt) ? orderAt : Number(first.orderAt) || 0),
    status: TASK_STATUS.pooled,
    createdAt: 0,
    aggregatedAt: null,
    ...overrides,
  };
}

/* ------------------------------------------------------------------ *
 * 三、聚合算法（本模块的核心）
 * ------------------------------------------------------------------ */

/**
 * 阶段 3 → 阶段 2：把订单行按订单聚合成「按订单任务」
 * 纯函数：只返回结果，不写库、不碰 storage。
 * @param {Array} lines 尚未整合（status === 'streamed'）的订单行
 * @returns {{ tasks: Array, consumedLineIds: string[] }}
 */
export function linesToOrderTasks(lines) {
  const source = (Array.isArray(lines) ? lines : []).filter(
    (line) => line && line.status === LINE_STATUS.streamed && line.orderId,
  );
  // 修复 B1：分桶键 = userId + '|' + orderId。不同账号的同号订单绝不合并为同一任务。
  const buckets = new Map();
  for (const line of source) {
    const key = orderTaskKey(line.userId, line.orderId);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(line);
  }
  const tasks = [];
  const consumedLineIds = [];
  for (const group of buckets.values()) {
    // 同一订单内按 lineId 稳定排序，保证结果可复现
    group.sort((a, b) => String(a.lineId).localeCompare(String(b.lineId)));
    tasks.push(createTaskFromLines(group[0].orderId, group, { userId: String(group[0].userId || '') }));
    for (const line of group) consumedLineIds.push(line.lineId);
  }
  // 按订单时间升序（先生成的先处理），时间相同用复合键兜底，保证确定性
  tasks.sort((a, b) => (a.orderAt - b.orderAt) || String(a.orderKey).localeCompare(String(b.orderKey)));
  return { tasks, consumedLineIds };
}

/**
 * 阶段 2 → 阶段 1：把「按订单任务」聚合成「按商品批次」
 * 纯函数：只返回结果，不写库。
 * 规则（docs §6）：
 *   · 只处理 pooled 的任务；aggregated / canceled 不参与
 *   · 聚合键 = productId + specId（同商品不同规格不合并）
 *   · 批次 qty 必须等于来源行数量之和（守恒）
 *   · 批次 dueAt 取来源中最早者
 *   · sources 保留每个来源订单的 orderId / taskId / qty
 * @param {Array} tasks
 * @returns {{ batches: Array, consumedTaskIds: string[] }}
 */
export function orderTasksToBatches(tasks) {
  const source = (Array.isArray(tasks) ? tasks : []).filter(
    (task) => task && task.status === TASK_STATUS.pooled && Array.isArray(task.items) && task.items.length,
  );

  // key = productId + '#' + specId
  const buckets = new Map();
  for (const task of source) {
    for (const item of task.items) {
      const key = String(item.productId) + '#' + String(item.specId);
      if (!buckets.has(key)) {
        buckets.set(key, { productId: item.productId, specId: item.specId, title: item.title, emoji: item.emoji, specLabel: item.specLabel, qty: 0, dueAt: Infinity, sources: [] });
      }
      const bucket = buckets.get(key);
      bucket.qty += Number(item.qty) || 0;
      bucket.sources.push({
        orderId: task.orderId,
        // 复合键：跨账号同号订单在批次来源里也能一眼区分归属
        orderKey: orderTaskKey(task.userId, task.orderId),
        taskId: task.taskId,
        lineId: item.lineId || '',
        sourceLineId: String(item.sourceLineId || ''),
        qty: Number(item.qty) || 0,
        userId: task.userId,
        // 修复 D：来源订单带上「下单人」，供生产端区分跨账号同日同号的订单
        sourceUserId: String(task.userId || ''),
        dueAt: task.dueAt,
      });
      if (Number(task.dueAt) < bucket.dueAt) bucket.dueAt = Number(task.dueAt);
    }
  }

  const batches = [];
  for (const bucket of buckets.values()) {
    if (bucket.qty <= 0) continue;
    // 来源按 dueAt 升序（越急的越靠前），便于生产经理排产
    bucket.sources.sort((a, b) => (a.dueAt - b.dueAt) || String(a.orderId).localeCompare(String(b.orderId)) || String(a.orderKey).localeCompare(String(b.orderKey)));
    batches.push({
      batchId: '',
      productId: bucket.productId,
      specId: bucket.specId,
      title: bucket.title,
      emoji: bucket.emoji,
      specLabel: bucket.specLabel,
      qty: bucket.qty,
      sources: bucket.sources,
      dueAt: Number.isFinite(bucket.dueAt) ? bucket.dueAt : 0,
      status: BATCH_STATUS.queued,
      startedAt: null,
      completedAt: null,
      goodQty: null,
      defectQty: null,
      restockedQty: null,
      /** 分批报工流水（草稿）：running 期间逐次追加，最终确认完工时才把累计良品一次性入库 */
      reports: [],
      createdAt: 0,
      updatedAt: 0,
    });
  }
  // 排产顺序：交期近的在前；交期相同按商品 id，保证确定性
  batches.sort((a, b) => (a.dueAt - b.dueAt) || String(a.productId).localeCompare(String(b.productId)));

  const consumedTaskIds = source.map((task) => task.taskId);
  return { batches, consumedTaskIds };
}

/* ------------------------------------------------------------------ *
 * 四、状态机与完工校验
 * ------------------------------------------------------------------ */

/** 批次能否从 from 流转到 to */
export function canTransitionBatch(from, to) {
  const allowed = BATCH_TRANSITIONS[from];
  if (!allowed) return false;
  return allowed.indexOf(to) >= 0;
}

/** 某状态可用的下一步（页面据此渲染按钮） */
export function nextBatchStatuses(from) {
  return (BATCH_TRANSITIONS[from] || []).slice();
}

/**
 * 完工数量校验：良品 + 不良品必须等于计划数量，且都不为负
 * @returns {null | { field:string, message:string }}
 */
export function validateCompletion(batch, goodQty, defectQty) {
  const total = Math.round(Number(batch && batch.qty) || 0);
  const good = Number(goodQty);
  const defect = Number(defectQty);
  if (!Number.isInteger(good) || good < 0) return { field: 'goodQty', message: '良品数必须是不小于 0 的整数' };
  if (!Number.isInteger(defect) || defect < 0) return { field: 'defectQty', message: '不良品数必须是不小于 0 的整数' };
  if (good + defect !== total) {
    return { field: 'goodQty', message: '良品数 + 不良品数必须等于计划数量 ' + total };
  }
  return null;
}

/** 批次校验（生成与写库前调用） */
export function validateBatch(batch) {
  if (!batch || typeof batch !== 'object') return { field: 'batch', message: '批次数据缺失' };
  if (!batch.productId) return { field: 'productId', message: '缺少商品' };
  const qty = Number(batch.qty);
  if (!Number.isInteger(qty) || qty <= 0) return { field: 'qty', message: '生产数量必须是正整数' };
  if (qty > PRODUCTION_LIMITS.MAX_BATCH_QTY) return { field: 'qty', message: '生产数量超出上限' };
  if (!BATCH_STATUS[batch.status]) return { field: 'status', message: '批次状态非法' };
  if (!Array.isArray(batch.sources) || !batch.sources.length) return { field: 'sources', message: '批次缺少来源订单' };
  // 守恒校验：批次数量必须等于来源数量之和
  const sum = batch.sources.reduce((total, item) => total + (Number(item.qty) || 0), 0);
  if (sum !== qty) return { field: 'qty', message: '批次数量与来源数量之和不一致（' + qty + ' ≠ ' + sum + '）' };
  return null;
}

/* ------------------------------------------------------------------ *
 * 四之二、分批报工（草稿流水）
 * ------------------------------------------------------------------ */

/** 去掉被截断的尾数，并把非数值归零 */
const qtyInt = (value) => (Number.isFinite(Number(value)) ? Math.round(Number(value)) : 0);

/**
 * 报工进度汇总（纯函数，兼容没有 reports 字段的老批次）
 * 口径：remaining 只由「计划数量 − 已报良品 − 已报不良」决定，与库存无关 ——
 * **报工期间不入库**，库存只在最终确认完工时按累计良品一次性增加。
 * @returns {{ reportedGood:number, reportedDefect:number, reportedTotal:number, remaining:number, done:boolean, count:number, last:object|null }}
 */
export function reportSummary(batch) {
  const qty = Math.max(0, qtyInt(batch && batch.qty));
  const reports = Array.isArray(batch && batch.reports) ? batch.reports : [];
  let reportedGood = 0;
  let reportedDefect = 0;
  for (const entry of reports) {
    if (!entry || typeof entry !== 'object') continue;
    reportedGood += Math.max(0, qtyInt(entry.goodQty));
    reportedDefect += Math.max(0, qtyInt(entry.defectQty));
  }
  const reportedTotal = reportedGood + reportedDefect;
  const remaining = Math.max(0, qty - reportedTotal);
  return {
    reportedGood,
    reportedDefect,
    reportedTotal,
    remaining,
    done: qty > 0 && remaining === 0,
    count: reports.length,
    last: reports.length ? reports[reports.length - 1] : null,
  };
}

/** 报工进度文案：'已报 9/10 · 还差 1 件'；没有报工时返回空串（页面据此保持原样） */
export function reportProgressText(batch) {
  const summary = reportSummary(batch);
  const qty = Math.max(0, qtyInt(batch && batch.qty));
  if (!summary.count) return '';
  if (summary.remaining === 0) return '已报 ' + summary.reportedTotal + '/' + qty + ' · 已报满，可确认完工入库';
  return '已报 ' + summary.reportedTotal + '/' + qty + ' · 还差 ' + summary.remaining + ' 件';
}

/** 报工 / 完工入参解析：只接受**已经是整数的数值**（'3' 可以，3.5 / '' 不可以） */
export function parseCount(value) {
  if (value === null || value === undefined || value === '') return NaN;
  const num = Number(value);
  return Number.isInteger(num) ? num : NaN;
}

/**
 * 单次报工校验（只校验这一次的增量，不落库）
 * 规则：良品、不良品各自是不小于 0 的整数；两者之和必须 > 0（空报工无意义）；
 *      且**本次之和 ≤ remaining**（禁止超报）。
 * @returns {null | { field:string, message:string }}
 */
export function validateReport(batch, goodQty, defectQty) {
  const good = parseCount(goodQty);
  const defect = parseCount(defectQty);
  if (!Number.isInteger(good) || good < 0) return { field: 'goodQty', message: '良品数必须是不小于 0 的整数' };
  if (!Number.isInteger(defect) || defect < 0) return { field: 'defectQty', message: '不良品数必须是不小于 0 的整数' };
  if (good + defect <= 0) return { field: 'goodQty', message: '本次报工至少要填 1 件（良品 + 不良品 > 0）' };
  const { remaining } = reportSummary(batch);
  if (good + defect > remaining) {
    return {
      field: 'goodQty',
      message: '本次报了 ' + (good + defect) + ' 件，超过剩余 ' + remaining + ' 件（剩余 = 计划数量 − 已报数量）',
    };
  }
  return null;
}

/**
 * 完工差额：把「良品 + 不良品」与计划数量比出还差多少 / 超出多少（弹层实时提示用）
 * @returns {{ diff:number, text:string, ok:boolean }}
 */
export function completionDiff(batch, goodQty, defectQty) {
  const qty = Math.max(0, qtyInt(batch && batch.qty));
  const good = parseCount(goodQty);
  const defect = parseCount(defectQty);
  if (!Number.isInteger(good) || !Number.isInteger(defect) || good < 0 || defect < 0) {
    return { diff: 0, text: '良品数与不良品数都要填不小于 0 的整数', ok: false };
  }
  const written = good + defect;
  const diff = written - qty;
  if (diff === 0) return { diff, text: '与计划数量一致（' + qty + ' 件），可以确认完工', ok: true };
  if (diff < 0) return { diff, text: '还差 ' + Math.abs(diff) + ' 件（已填 ' + written + ' / 计划 ' + qty + '）', ok: false };
  return { diff, text: '超出 ' + diff + ' 件（已填 ' + written + ' / 计划 ' + qty + '）', ok: false };
}

/** 规格标签里的「每件数量」，如 '12 盒' → 12；没有前导数字则回落到 1（不放大、不猜） */
function specQuantityOf(specLabel) {
  const matched = String(specLabel || '').match(/^\s*(\d+(?:\.\d+)?)/);
  const value = matched ? Number(matched[1]) : 0;
  return Number.isFinite(value) && value > 0 ? value : 1;
}

/** 规格标签里的单位，如 '12 盒' → '盒'；取不到则空串 */
function specUnitOf(specLabel) {
  const matched = String(specLabel || '').match(/^\s*\d+(?:\.\d+)?\s*([^\d\s].*)$/);
  return matched ? String(matched[1]).trim() : '';
}

/** 完工弹层的「计划数量」说明：把规格与计划件数合起来消歧，如 '计划数量 1 件（规格：12 盒/件，合计 12 盒）' */
export function completionPlanText(batch) {
  const qty = Math.max(0, qtyInt(batch && batch.qty));
  const specLabel = String((batch && batch.specLabel) || '').trim();
  if (!specLabel) return '计划数量 ' + qty + ' 件';
  const perUnit = specQuantityOf(specLabel);
  const unit = specUnitOf(specLabel);
  // 「合计」只在能算出明确倍数时才报：'12 盒/件 → 合计 12 盒'
  const totalText = unit ? String(qty * perUnit) + ' ' + unit : String(qty) + ' × ' + specLabel;
  return '计划数量 ' + qty + ' 件（规格：' + specLabel + '/件，合计 ' + totalText + '）';
}

/* ------------------------------------------------------------------ *
 * 五、文案
 * ------------------------------------------------------------------ */

export function batchStatusLabel(status) {
  return BATCH_STATUS_LABEL[status] || '未知状态';
}

export function taskStatusLabel(status) {
  return TASK_STATUS_LABEL[status] || '未知状态';
}

export function lineStatusLabel(status) {
  return LINE_STATUS_LABEL[status] || '未知状态';
}

/** 批次一句话摘要：'待排产 · 5 件 · 来自 2 张订单 · 还有 3 天' */
export function batchSummaryText(batch, now) {
  if (!batch) return '';
  return [
    batchStatusLabel(batch.status),
    batch.qty + ' 件',
    '来自 ' + (batch.sources || []).length + ' 张订单',
    batch.status === BATCH_STATUS.done ? '良品 ' + batch.goodQty + ' / 不良 ' + batch.defectQty : dueText(batch.dueAt, now),
  ].join(' · ');
}

/** 任务一句话摘要：'待确认 · 3 件 · 2 个商品行' */
export function taskSummaryText(task) {
  if (!task) return '';
  return [taskStatusLabel(task.status), task.qtyTotal + ' 件', (task.items || []).length + ' 个商品行'].join(' · ');
}

export const productionFormat = { formatDay, dueText };

export default {
  PRODUCTION_LIMITS,
  BATCH_STATUS,
  TASK_STATUS,
  LINE_STATUS,
  USER_ROLE,
  lineIdOf,
  taskIdOf,
  batchIdOf,
  computeDueAt,
  maskPhone,
  userLabel,
  createLine,
  createTaskFromLines,
  orderTaskKey,
  linesToOrderTasks,
  orderTasksToBatches,
  canTransitionBatch,
  nextBatchStatuses,
  validateCompletion,
  validateBatch,
  reportSummary,
  reportProgressText,
  validateReport,
  parseCount,
  completionDiff,
  completionPlanText,
  batchStatusLabel,
  taskStatusLabel,
  lineStatusLabel,
  batchSummaryText,
  taskSummaryText,
  dueText,
  formatDay,
};
