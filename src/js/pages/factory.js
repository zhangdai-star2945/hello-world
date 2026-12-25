/**
 * 定期购 · 生产端页面（CR-04）
 * ------------------------------------------------------------------
 * 三段式视图（对应设计文档的 3 → 2 → 1）：
 *   ① 阶段 3 流入的订单行     —— 平台侧流式接收，最细粒度
 *   ② 阶段 2 静息态待确认池   —— **接收时即整合为按订单任务**；**无人点击「生成」时订单就停在这里**
 *   ③ 阶段 1 生产批次         —— 点「生成生产任务」后按商品合并，是最终生产结果
 * 闭环：批次完工 → 良品入库 → 回写商品库存（经 mock-api 单一入口）
 *
 * 契约：render(params, ctx) 纯函数 → HTMLElement；mount(el, params, ctx) → cleanup
 * 事件一律在页面根委托一次（closest('[data-action]')），与既有页面保持一致。
 * 排产快照导出：由 api/production-api.js#exportSnapshot() 守卫（requireFactory）并脱敏，本页只负责下载与提示。
 */

import { h, qs, clear, on, cls } from '../core/dom.js';
import productionApi from '../api/production-api.js';
// P4：生产建议量（只读，不自动开批次）
import demandApi from '../api/demand-api.js';
import planApi from '../api/plan-api.js';
import toast from '../components/toast.js';
import modal from '../components/modal.js';
import emptyState from '../components/empty-state.js';
import {
  BATCH_STATUS,
  batchStatusLabel,
  completionDiff,
  completionPlanText,
  dueText,
  formatDay,
  reportProgressText,
  reportSummary,
  taskStatusLabel,
  lineStatusLabel,
  TASK_STATUS,
} from '../core/production.js';

/** 计划时钟条的四个按钮（与买家端 plans.js 同构；写入一律经 plan-api 的 advanceClock） */
const CLOCK_ACTIONS = [
  { action: 'advance-day', days: 1, text: '推进一天' },
  { action: 'advance-week', days: 7, text: '推进一周' },
  { action: 'advance-month', days: 30, text: '推进一月' },
];

const STATUS_FILTERS = [
  { key: 'all', label: '全部' },
  { key: BATCH_STATUS.queued, label: '待排产' },
  { key: BATCH_STATUS.running, label: '生产中' },
  { key: BATCH_STATUS.done, label: '已完工' },
  { key: BATCH_STATUS.canceled, label: '已取消' },
];

/** 概览统计的展示顺序与文案 */
const STAT_ITEMS = [
  { key: 'streamed', label: '待整合订单行', from: (s) => s.streamedLines },
  { key: 'pooled', label: '待确认任务', from: (s) => s.pooledTasks + ' / ' + s.pooledQty + ' 件' },
  { key: 'queued', label: '待排产批次', from: (s) => s.queuedBatches + ' / ' + s.queuedQty + ' 件' },
  { key: 'running', label: '生产中', from: (s) => s.runningBatches + ' / ' + s.runningQty + ' 件' },
  { key: 'doneToday', label: '今日完工', from: (s) => s.doneToday + ' 个批次' },
  { key: 'restocked', label: '累计入库', from: (s) => s.restockedQty + ' 件' },
];

/** exporting：导出请求进行中（防连点；try/finally 复位，页面不直接读写存储/不自行脱敏） */
let state = { filter: 'all', exporting: false };

export function render() {
  return h(
    'div',
    { class: 'page__content factory-page', 'data-role': 'factory-page' },
    h('h1', { class: 'page__title' }, '生产端'),
    h('p', { class: 'factory-lead' }, '订单自动流入 → 接收即整合为按订单任务 → 一键生成生产批次 → 完工入库回写库存，形成「采购 — 生产 — 库存」闭环。'),
    // 制度C：零售订单履约与售后工作台入口（同一 factory 角色守卫，可直接访问 #/fulfillment）
    h(
      'section',
      { class: 'factory-fulfill-entry', 'data-role': 'fulfillment-entry' },
      h(
        'div',
        { class: 'factory-fulfill-entry__text' },
        h('strong', null, '订单履约与售后'),
        h('span', null, '查看买家新订单与通知 → 发货 → 审核仅退款 / 退货退款；买家在「我的订单」实时看到进度。'),
      ),
      h('a', { class: 'btn btn--md btn--primary', href: '#/fulfillment', 'data-action': 'go-fulfillment' }, '订单履约与售后 →'),
    ),

    // ⓪ 计划时钟（与定期购同一个全局时钟 sxg:clock；写入只走 plan-api.advanceClock）
    h(
      'section',
      { class: 'factory-clock', 'aria-label': '计划时钟', 'data-role': 'clock' },
      h(
        'div',
        { class: 'factory-clock__main' },
        h('span', { class: 'factory-clock__day', 'data-role': 'clock-day' }, '第 0 天'),
        h('span', { class: 'factory-clock__date', 'data-role': 'clock-date' }, '加载中…'),
      ),
      h(
        'div',
        { class: 'factory-clock__actions' },
        CLOCK_ACTIONS.map((item) =>
          h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': item.action }, item.text),
        ),
        h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'reset-clock' }, '重置全部时钟'),
        h('button', { type: 'button', class: 'btn btn--sm btn--ghost', 'data-action': 'export-snapshot' }, '导出排产快照'),
      ),
      h('p', { class: 'factory-clock__hint' }, '这里显示/推进/重置的是**所有账号**的时钟：主显示取「有定期购任务的账号」的天数范围，逐账号明细可悬停查看；每推进一次会对每个有任务的账号各跑一次检查，下单后订单立即流入阶段 3 并整合成阶段 2 的待确认任务。（买家端「定期购」页仍只操作自己账号的时钟。）'),
    ),

    // 概览
    h(
      'section',
      { class: 'factory-overview', 'data-role': 'overview' },
      STAT_ITEMS.map((item) =>
        h(
          'div',
          { class: cls('factory-stat', 'factory-stat--' + item.key), dataset: { stat: item.key } },
          h('span', { class: 'factory-stat__label' }, item.label),
          h('span', { class: 'factory-stat__value' }, '—'),
        ),
      ),
    ),

    // 流水线可视化
    h(
      'section',
      { class: 'factory-pipeline', 'data-role': 'pipeline', 'aria-label': '生产流水线' },
      h(
        'div',
        { class: 'factory-stage', dataset: { stage: '3' } },
        h('span', { class: 'factory-stage__tag' }, '阶段 3'),
        h('span', { class: 'factory-stage__name' }, '订单行流入'),
        h('span', { class: 'factory-stage__value', 'data-role': 'stage-3' }, '—'),
      ),
      h('span', { class: 'factory-pipeline__arrow', 'aria-hidden': 'true' }, '→'),
      h(
        'div',
        { class: 'factory-stage', dataset: { stage: '2' } },
        h('span', { class: 'factory-stage__tag' }, '阶段 2'),
        h('span', { class: 'factory-stage__name' }, '按订单待确认（静息）'),
        h('span', { class: 'factory-stage__value', 'data-role': 'stage-2' }, '—'),
      ),
      h('span', { class: 'factory-pipeline__arrow', 'aria-hidden': 'true' }, '→'),
      h(
        'div',
        { class: 'factory-stage', dataset: { stage: '1' } },
        h('span', { class: 'factory-stage__tag' }, '阶段 1'),
        h('span', { class: 'factory-stage__name' }, '按商品生产批次'),
        h('span', { class: 'factory-stage__value', 'data-role': 'stage-1' }, '—'),
      ),
    ),

    // 制度 B：小批保底计划卡片（每年 13 批，演示记账）
    h(
      'section',
      { class: 'card factory-economics', 'data-role': 'factory-economics-card' },
      h(
        'div',
        { class: 'section__head' },
        h('h2', { class: 'section__title' }, '小批保底计划（每年13批）'),
        h('span', { class: 'factory-hint', 'data-role': 'factory-economics-year' }, '—'),
      ),
      h('div', { 'data-role': 'factory-economics-body' }, h('div', { class: 'skeleton skeleton--row' })),
      h('p', { class: 'factory-hint', 'data-role': 'factory-economics-rules' }, '规则说明（演示记账）：自然年前 13 个合格完工批受保（已完工、成本可信、有有效收入；取消 / 未完工 / 无收入 / 成本不可信不占额度）；固定换线/清场/首件质检费默认 ¥60.00/批；保底前亏损由平台「小批共担金」补足至盈亏平衡，单批补贴封顶按平台当期保底规则执行；成本只认目录 / 同规格参考成本或经平台核验通过的成本凭证（未核验 / 被驳回的自报成本不发放补贴）；完工时锁定当批结算口径，之后修改成本仅作档案更正、不重算已锁定补贴。全部为本地演示记账，不真实打款 / 补贴。'),
    ),

    // ① 流入的订单行
    h(
      'section',
      { class: 'card factory-stream' },
      h(
        'div',
        { class: 'section__head' },
        h('h2', { class: 'section__title' }, '① 流入的订单行（阶段 3）'),
        h(
          'button',
          { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'ingest-orders' },
          '接收新订单',
        ),
      ),
      h('p', { class: 'factory-hint' }, '定期购产生的订单会自动流入这里，接收后立即整合为阶段 2 的按订单任务；重复接收不会产生重复记录。'),
      h('div', { class: 'factory-list', 'data-role': 'line-list' }, h('div', { class: 'skeleton skeleton--row' })),
    ),

    // ② 待确认池
    h(
      'section',
      { class: 'card factory-pool' },
      h(
        'div',
        { class: 'section__head' },
        h('h2', { class: 'section__title' }, '② 按订单待确认（阶段 2）'),
        h(
          'button',
          { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'generate-tasks' },
          '生成生产任务',
        ),
      ),
      h('p', { class: 'factory-hint' }, '接收订单时已按账号 + 订单整合完毕，这是订单的静息态；没有人点击「生成生产任务」时，它们会一直停在这一阶段。生成时同商品同规格订单会合并以摊薄固定换线成本，小批保底计划仅作提示、不阻断生成（自然年前 13 个合格完工批、默认换线费 ¥60/批，详见上方「小批保底计划」卡片）；已退款 / 取消的订单行不会进入生产任务或批次。'),
      h('div', { class: 'factory-list', 'data-role': 'pool-list' }, h('div', { class: 'skeleton skeleton--row' })),
    ),

    // ③ 生产批次
    h(
      'section',
      { class: 'card factory-batches' },
      h(
        'div',
        { class: 'section__head' },
        h('h2', { class: 'section__title' }, '③ 生产批次（阶段 1）'),
        h(
          'div',
          { class: 'factory-filters', 'data-role': 'filters' },
          STATUS_FILTERS.map((item) =>
            h(
              'button',
              {
                type: 'button',
                class: cls('chip', state.filter === item.key && 'is-active'),
                'data-action': 'filter-status',
                dataset: { value: item.key },
              },
              item.label,
            ),
          ),
        ),
      ),
      h('p', { class: 'factory-hint' }, '同商品同规格的多个订单会合并成一个批次；完工后良品数量会自动入库并回写商品库存。'),
      h('div', { class: 'factory-list', 'data-role': 'batch-list' }, h('div', { class: 'skeleton skeleton--row' })),
    ),

    // ④ 库存联动建议（方案 A）
    h(
      'section',
      { class: 'card factory-linkage', 'data-role': 'linkage' },
      h(
        'div',
        { class: 'section__head' },
        h('h2', { class: 'section__title' }, '④ 库存联动建议（方案 A）'),
        h('span', { class: 'factory-linkage__total', 'data-role': 'linkage-total' }, '—'),
      ),
      h('p', { class: 'factory-hint' }, '安全库存线由商品初始库存基准派生（缺省 30%，不低于 10 件）；可用量 = 账面库存 + 在制；需求取未过期的待确认订单。这里只出建议 —— 不会自动下单，也不会自动排产。'),
      h('div', { class: 'factory-list', 'data-role': 'linkage-list' }, h('div', { class: 'skeleton skeleton--row' })),
    ),

    // ⑤ 生产建议量（P4：需求预测 → 生产建议；只给建议，绝不自动开批次）
    h(
      'section',
      { class: 'card factory-plan', 'data-role': 'production-plan' },
      h(
        'div',
        { class: 'section__head' },
        h('h2', { class: 'section__title' }, '⑤ 生产建议量（预测 → 建议）'),
        h('span', { class: 'factory-plan__total', 'data-role': 'plan-total' }, '—'),
      ),
      h('p', { class: 'factory-hint' }, '建议量 = 预测需求 + 安全库存 − 在库 − 在制，再按良品率还原、按最小批量向上取整；被产能上限截断时会显式给出缺口。安全库存优先用「需求波动 z×σ」，σ 不足时退回「种子库存 30%」。这里只出建议 —— 不会自动创建生产批次。'),
      h('div', { class: 'factory-list', 'data-role': 'plan-list' }, h('div', { class: 'skeleton skeleton--row' })),
    ),
  );
}

/* ------------------------------------------------------------------ *
 * 局部渲染
 * ------------------------------------------------------------------ */

function renderStats(page, stats) {
  for (const item of STAT_ITEMS) {
    const node = qs('[data-stat="' + item.key + '"] .factory-stat__value', page);
    if (node) node.textContent = String(item.from(stats));
  }
  const s3 = qs('[data-role="stage-3"]', page);
  const s2 = qs('[data-role="stage-2"]', page);
  const s1 = qs('[data-role="stage-1"]', page);
  if (s3) s3.textContent = stats.streamedLines + ' 行';
  if (s2) s2.textContent = stats.pooledTasks + ' 单 / ' + stats.pooledQty + ' 件';
  if (s1) s1.textContent = stats.batchCount + ' 批 / ' + (stats.queuedQty + stats.runningQty) + ' 件在制';
}

/**
 * 计划时钟条的显示口径（用户 2026-10-11 裁定）：
 * 生产端是**全局视角**，主显示必须是**跨账号范围**，不能只给"我自己那一天"——
 * 否则会出现「toast 说推进了 30 天，时钟条还写着第 0 天」的自相矛盾。
 *
 * - 有任务的账号全部一致 → 退化成单值 `第 N 天`
 * - 不一致 → 主显示 `第 0–30 天`，副行给「M 个账号有任务 · 谁在第几天」
 * - 一个任务都没有 → 只显示本账号并**明确标注「本账号」**，避免误导
 * 口径以「有定期购任务的账号」为准（没任务的账号永远停在第 0 天，算进来会让范围失去信息量）。
 */
export function clockLabel(clock) {
  if (!clock) return { day: '第 0 天', detail: '—', title: '' };
  const list = Array.isArray(clock.perAccount) ? clock.perAccount : [];
  const title = list.map((item) => item.label + '：第 ' + item.day + ' 天').join('，');
  if (clock.scope === 'withPlans' && list.length) {
    if (clock.uniform !== false) {
      return { day: '第 ' + (Number(clock.dayMax) || 0) + ' 天', detail: clock.dateText || '', title };
    }
    const parts = list.map((item) => item.label + ' 第 ' + item.day + ' 天');
    return {
      day: '第 ' + (Number(clock.dayMin) || 0) + '–' + (Number(clock.dayMax) || 0) + ' 天',
      detail: list.length + ' 个账号有任务 · ' + parts.slice(0, 3).join(' · ') + (parts.length > 3 ? ' 等' : ''),
      title,
    };
  }
  // 没有任何账号有定期购任务：只显示本账号，并标注清楚
  const own = clock.own || {};
  return {
    day: '第 ' + (Number(own.day) || 0) + ' 天',
    detail: '本账号（' + (own.label || '当前登录账号') + '）· 暂无账号有定期购任务',
    title,
  };
}

function renderClock(page, clock) {
  const dayNode = qs('[data-role="clock-day"]', page);
  const detailNode = qs('[data-role="clock-date"]', page);
  const label = clockLabel(clock);
  if (dayNode) {
    dayNode.textContent = label.day;
    dayNode.setAttribute('title', label.title || '');
  }
  if (detailNode) {
    detailNode.textContent = label.detail || '—';
    detailNode.setAttribute('title', label.title || '');
  }
}

/** 下单人后缀（修复 D）：跨账号同日订单号会撞号，展示「昵称/掩码手机号」才分得清 */
function buyerSuffix(userName) {
  return userName ? ' · 下单人 ' + userName : '';
}

function lineNode(line) {
  return h(
    'article',
    { class: 'factory-line', dataset: { id: line.lineId, status: line.status } },
    h('span', { class: 'factory-line__emoji', 'aria-hidden': 'true' }, line.emoji || '🛍️'),
    h(
      'div',
      { class: 'factory-line__main' },
      h('p', { class: 'factory-line__title' }, line.title + (line.specLabel ? ' · ' + line.specLabel : '')),
      h(
        'p',
        { class: 'factory-line__meta' },
        '订单 ' + line.orderId
        + buyerSuffix(line.userName)
        + (line.source === 'plan' ? '（定期购 · ' + (line.planName || '自动下单') + '）' : '（手动下单）')
        + ' · 下单 ' + formatDay(line.orderAt),
      ),
    ),
    h('div', { class: 'factory-line__side' },
      h('span', { class: 'factory-qty' }, '× ' + line.qty),
      h('span', { class: 'tag tag--muted' }, lineStatusLabel(line.status)),
    ),
  );
}

function taskNode(task) {
  return h(
    'article',
    { class: 'factory-task', dataset: { id: task.taskId, status: task.status } },
    h(
      'div',
      { class: 'factory-task__head' },
      h('p', { class: 'factory-task__title' }, '订单 ' + task.orderId + buyerSuffix(task.userName)),
      h('span', { class: 'tag' }, taskStatusLabel(task.status)),
    ),
    h(
      'div',
      { class: 'factory-task__items' },
      (task.items || []).map((item) =>
        h(
          'span',
          { class: 'factory-task__item' },
          (item.emoji || '🛍️') + ' ' + item.title + (item.specLabel ? ' ' + item.specLabel : '') + ' × ' + item.qty,
        ),
      ),
    ),
    h(
      'p',
      { class: 'factory-task__meta' },
      '共 ' + task.qtyTotal + ' 件 · 交货期 ' + formatDay(task.dueAt),
      task.source === 'plan' ? ' · 来自定期购' : '',
    ),
  );
}

function sourceNodes(batch) {
  return h(
    'ul',
    { class: 'factory-batch__sources', 'data-role': 'sources', hidden: true },
    (batch.sources || []).map((source) =>
      h(
        'li',
        null,
        // 修复 D：来源订单带上下单人，避免跨账号同日同号时客服回溯指错单
        h('span', null, '订单 ' + source.orderId + buyerSuffix(source.userName)),
        h('span', { class: 'factory-batch__source-qty' }, '× ' + source.qty),
        h('span', { class: 'factory-batch__source-due' }, '交期 ' + formatDay(source.dueAt)),
      ),
    ),
  );
}

/** 报工进度条 + 「已报 9/10 · 还差 1 件」（只在有报工流水时出现；已报 0 保持原样） */
function reportProgressNode(batch) {
  const text = reportProgressText(batch);
  if (!text) return null;
  const summary = reportSummary(batch);
  const qty = Math.max(0, Number(batch.qty) || 0);
  const percent = qty > 0 ? Math.min(100, Math.round((summary.reportedTotal / qty) * 100)) : 0;
  return h(
    'div',
    { class: 'factory-report', 'data-role': 'report-progress' },
    h(
      'div',
      { class: 'factory-report__head' },
      h('span', { class: 'factory-report__text' }, text),
      h('span', { class: 'factory-report__detail' },
        '良品 ' + summary.reportedGood + ' / 不良 ' + summary.reportedDefect + ' · ' + summary.count + ' 次报工（草稿，未入库）'),
    ),
    h(
      'div',
      { class: 'factory-report__bar', role: 'progressbar', 'aria-valuenow': String(percent), 'aria-valuemin': '0', 'aria-valuemax': '100' },
      h('span', { class: 'factory-report__fill', style: { width: percent + '%' } }),
    ),
  );
}

function yuanText(cents) {
  const n = Number(cents);
  if (!Number.isFinite(n)) return '—';
  const r = Math.round(n);
  return (r < 0 ? '-¥' : '¥') + (Math.abs(r) / 100).toFixed(2);
}
function signedYuanText(cents) {
  const n = Number(cents);
  if (!Number.isFinite(n)) return '—';
  const r = Math.round(n);
  return (r < 0 ? '-¥' : (r > 0 ? '+¥' : '¥')) + (Math.abs(r) / 100).toFixed(2);
}

/** 成本凭证状态一句话（商家只看到自己的申报与平台核验结论；不展示任何平台内部评估字段） */
function evidenceLine(batch) {
  const ev = batch && batch.costEvidence;
  if (!ev || typeof ev !== 'object') return '';
  const label = ev.typeLabel || ev.type || '成本凭证';
  const ref = ev.referenceNo ? '（' + ev.referenceNo + '）' : '';
  if (ev.status === 'pending') return '成本凭证待平台核验：' + label + ref + '；核验通过前该批不发放保底，通过后按完工锁定快照一次性补算';
  if (ev.status === 'auto_passed') return '成本凭证自动核对全部通过：' + label + ref + '（待平台人工确认；确认前不发放保底，确认通过后按完工锁定快照一次性补算）';
  if (ev.status === 'verified') return '成本凭证已核验：' + label + ref;
  if (ev.status === 'rejected') return '成本凭证已驳回' + ref + (ev.rejectReason ? '：' + ev.rejectReason : '') + '；不发放补贴，可重新提交有效凭证（仅档案更正）';
  return '';
}

/** 每批小批保底经济展示（纯展示；缺失成本 / 成本未核验不补、不显示虚构数字；不展示任何平台侧评估字段） */
function economicsNode(eco, batch) {
  if (!eco || typeof eco !== 'object') return null;
  const missing = eco.costMissing === true || eco.preSubsidyProfitCents === null || eco.preSubsidyProfitCents === undefined;
  const facts = [
    h('span', { 'data-econ': 'subsidy' }, '保底补贴 ', h('strong', null, yuanText(eco.subsidyCents || 0))),
    h('span', { 'data-econ': 'pre-profit' }, '保底前利润 ', h('strong', null, missing ? '—' : signedYuanText(eco.preSubsidyProfitCents))),
    h('span', { 'data-econ': 'net-profit' }, '保底后净结果 ', h('strong', null, missing ? '—' : signedYuanText(eco.netProfitCents)), '（演示）'),
    h('span', { 'data-econ': 'uncovered' }, '未覆盖亏损 ', h('strong', null, yuanText(eco.uncoveredLossCents || 0))),
  ];
  const notes = [];
  if (eco.reason === 'COST_EVIDENCE_REQUIRED') notes.push('未提交成本凭证：不发放保底补贴（仅平台已核验的批次成本可补；请在商品管理提交成本凭证，平台核验通过后按完工锁定快照一次性补算）');
  else if (eco.reason === 'COST_REJECTED') notes.push('成本凭证已被平台驳回：不发放保底补贴；可重新提交有效凭证（仅档案更正，不重算已锁定补贴）');
  else if (eco.reason === 'COST_RESTRICTED') notes.push('自报批次成本受限期内：不采用自报成本，暂不发放保底补贴（仅平台已核验的批次成本可补）');
  else if (eco.reason === 'COST_UNVERIFIED' || eco.costUntrusted === true) notes.push('成本凭证待平台核验/待平台人工确认：核验通过前不发放保底；通过后按完工锁定快照一次性补算（仅已核验的批次成本可补）');
  else if (missing) notes.push('暂无可用成本：无法核算保底（不填 0、不发放补贴）');
  if (eco.eligible && eco.annualIndex) notes.push('年度第 ' + eco.annualIndex + ' 个合格完工批');
  if (eco.eligible && eco.capped) notes.push('亏损超过当批封顶，仅补到封顶，剩余为未覆盖亏损');
  if (eco.eligible && !(eco.subsidyCents > 0)) notes.push('盈利或无需补贴');
  if (!eco.eligible && eco.reason && eco.reason !== 'COST_MISSING' && eco.reason !== 'COST_EVIDENCE_REQUIRED' && eco.reason !== 'COST_UNVERIFIED' && eco.reason !== 'COST_REJECTED' && eco.reason !== 'COST_RESTRICTED') notes.push(eco.reasonLabel || eco.reason);
  if (eco.refundAdjusted === true) notes.push('已按当前退款情况剔除退款订单行（补贴不高于原锁定额、不因退款增加）');
  const evNote = evidenceLine(batch);
  if (evNote) notes.push(evNote);
  if (batch && batch.status === BATCH_STATUS.done) notes.push('已完工成本锁定：后续修改成本仅作档案更正，不重算已锁定补贴');
  return h(
    'div',
    { class: 'factory-batch__economics', 'data-role': 'batch-economics', 'data-eligible': eco.eligible ? '1' : '0', 'data-reason': eco.reason || '' },
    h('div', { class: 'factory-batch__facts' }, ...facts),
    notes.length ? h('p', { class: 'factory-hint', 'data-role': 'batch-economics-note' }, '小批保底：' + notes.join('；') + '。') : null,
  );
}

function batchNode(batch, now) {
  const status = batch.status;
  const canStart = status === BATCH_STATUS.queued;
  const running = status === BATCH_STATUS.running;
  const summary = reportSummary(batch);
  // running 且还没报满 → 报工；报满 → 只能确认完工入库
  const canReport = running && summary.remaining > 0;
  const canUndo = running && summary.count > 0;
  const canComplete = running;
  const canCancel = canStart || running;
  return h(
    'article',
    {
      class: cls('factory-batch', 'factory-batch--' + status),
      dataset: { id: batch.batchId, status },
    },
    h(
      'div',
      { class: 'factory-batch__head' },
      h('span', { class: 'factory-batch__emoji', 'aria-hidden': 'true' }, batch.emoji || '🛍️'),
      h(
        'div',
        { class: 'factory-batch__ident' },
        h('p', { class: 'factory-batch__title' }, batch.title + (batch.specLabel ? ' · ' + batch.specLabel : '')),
        h('p', { class: 'factory-batch__id' }, batch.batchId),
      ),
      h('span', { class: cls('tag', 'tag--' + status) }, batchStatusLabel(status)),
    ),
    h(
      'div',
      { class: 'factory-batch__facts' },
      h('span', null, '计划 ', h('strong', null, batch.qty + ' 件')),
      h('span', null, '来源 ', h('strong', null, (batch.sources || []).length + ' 张订单')),
      h('span', null, '交货期 ', h('strong', null, formatDay(batch.dueAt) + '（' + dueText(batch.dueAt, now) + '）')),
      status === BATCH_STATUS.done
        ? h('span', null, '良品 ', h('strong', null, String(batch.goodQty)), ' · 不良 ', h('strong', null, String(batch.defectQty)), ' · 已入库 ', h('strong', null, String(batch.restockedQty)))
        : null,
    ),
    economicsNode(batch.economics, batch),
    reportProgressNode(batch),
    sourceNodes(batch),
    h(
      'div',
      { class: 'factory-batch__actions' },
      h(
        'button',
        { type: 'button', class: 'btn btn--sm btn--ghost', 'data-action': 'view-sources', 'data-id': batch.batchId },
        '来源订单',
      ),
      canStart
        ? h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'start-batch', 'data-id': batch.batchId }, '开工')
        : null,
      canReport
        ? h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'report-batch', 'data-id': batch.batchId }, '报工')
        : null,
      canUndo
        ? h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'undo-report', 'data-id': batch.batchId }, '撤销上次报工')
        : null,
      canComplete
        ? h(
          'button',
          { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'complete-batch', 'data-id': batch.batchId },
          summary.remaining > 0 ? '完工入库' : '确认完工入库',
        )
        : null,
      canCancel
        ? h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'cancel-batch', 'data-id': batch.batchId }, '取消')
        : null,
    ),
  );
}

/* ------------------------------------------------------------------ *
 * ④ 库存联动建议（方案 A）—— 只出建议，不自动下单 / 不自动排产
 * ------------------------------------------------------------------ */

function linkageNode(item) {
  return h(
    'article',
    {
      class: cls('factory-linkage__row', 'factory-linkage__row--' + item.state),
      dataset: { id: item.productId, state: item.state },
    },
    h(
      'div',
      { class: 'factory-linkage__head' },
      h('span', { class: 'factory-linkage__emoji', 'aria-hidden': 'true' }, item.emoji || '🛍️'),
      h(
        'div',
        { class: 'factory-linkage__ident' },
        h('p', { class: 'factory-linkage__title' }, item.title),
        h(
          'p',
          { class: 'factory-linkage__meta' },
          '库存 ' + item.stock
          + ' · 在制 ' + item.wip
          + ' · 需求 ' + item.demand
          + ' · 安全线 ' + item.safety
          + ' · 可用 ' + item.available,
        ),
      ),
      h('span', { class: cls('tag', 'tag--linkage-' + item.state) }, item.label),
    ),
    h(
      'p',
      { class: 'factory-linkage__suggest' },
      item.suggest > 0 ? '建议补货 ' + item.suggest + ' 件 · ' + item.text : item.text,
    ),
  );
}

/** ④ 区块局部渲染（与 renderStats 同一写法：按 data-role 定位后原地更新） */
function renderLinkage(page, linkage, showEmpty) {
  const host = qs('[data-role="linkage-list"]', page);
  const totalNode = qs('[data-role="linkage-total"]', page);
  const data = linkage || { items: [], totals: {} };
  const totals = data.totals || {};
  if (totalNode) {
    totalNode.textContent = '需动作 ' + (totals.needAction || 0) + ' / ' + (totals.products || 0)
      + ' 个商品 · 建议补货合计 ' + (totals.suggest || 0) + ' 件';
  }
  if (!host) return;
  clear(host);
  if (!data.items || !data.items.length) {
    showEmpty(host, '📦', '还没有可分析的商品', '目录里还没有商品；先在买家端下单，订单会流入这里。');
    return;
  }
  data.items.forEach((item) => host.appendChild(linkageNode(item)));
}

/* ------------------------------------------------------------------ *
 * 页面逻辑
 * ------------------------------------------------------------------ */

export function mount(el, params = {}, ctx = {}) {
  const apiRef = ctx.productionApi || productionApi;
  const navigate = ctx.navigate || (() => {});
  const page = qs('.factory-page', el) || el;
  const offs = [];
  state.exporting = false; // 上一次挂载若中途卸载，避免卡在「导出中」
  let disposed = false;
  let latest = { batches: [], tasks: [], lines: [], stats: {}, now: Date.now() };

  const list = (role) => qs('[data-role="' + role + '"]', page);

  const showEmpty = (host, icon, title, desc) => {
    clear(host);
    host.appendChild(emptyState.render({ icon, title, desc }));
  };

  /** ⑤ 生产建议量卡片（P4）：把「预测 → 建议」的算式完整写出来，企业可核对 */
  const planNode = (row) => {
    const params = row.production || {};
    const formula = '预测 ' + row.forecastQty + ' + 安全库存 ' + row.safetyStock
      + ' − 在库 ' + row.onHand + ' − 在制 ' + row.wip
      + '，良品率 ' + Math.round(Number(params.yieldRate || 1) * 1000) / 10 + '%'
      + '，按最小批量 ' + params.minBatchQty + ' 取整';
    return h(
      'div',
      { class: 'factory-plan__row', dataset: { product: row.productId, spec: row.specId || '' } },
      h(
        'div',
        { class: 'factory-plan__head' },
        h('span', { class: 'factory-plan__emoji', 'aria-hidden': 'true' }, row.emoji || '🛍️'),
        h(
          'div',
          { class: 'factory-plan__ident' },
          h('p', { class: 'factory-plan__title' }, row.productTitle + (row.specLabel ? ' · ' + row.specLabel : '')),
          h('p', { class: 'factory-plan__qty' }, '建议生产 ' + row.suggestedQty + ' 件'),
        ),
        h('span', { class: cls('tag', row.coldStart ? 'tag--warning' : 'tag--' + (row.forecastConfidence === 'high' ? 'success' : row.forecastConfidence === 'mid' ? 'info' : 'muted')) },
          (row.coldStart ? '冷启动 · ' : '') + '置信度 ' + (row.forecastConfidence || 'low')),
      ),
      h('p', { class: 'factory-plan__formula' }, formula),
      h('p', { class: 'factory-plan__basis' }, '安全库存依据：' + row.safetyBasis),
      row.rawNeed <= 0
        ? h('p', { class: 'factory-plan__note' }, '库存 + 在制已覆盖预测，本周期无需生产')
        : null,
      row.truncated
        ? h('p', { class: 'factory-plan__warn' }, '⚠ 产能上限 ' + params.capacityCapPerPeriod + '，缺口 ' + row.shortfall + ' 件')
        : null,
      params.defaulted
        ? h('p', { class: 'factory-plan__note' }, '生产参数按保守默认（良品率 100% / 最小批量 1 / 产能不限），可在「商品管理」补录')
        : null,
    );
  };

  const renderProductionPlan = (rows, total) => {
    const host = qs('[data-role="plan-list"]', page);
    const totalNode = qs('[data-role="plan-total"]', page);
    if (totalNode) {
      totalNode.textContent = total
        ? '可执行 ' + total.actionable + ' 个 · 合计建议 ' + total.suggestedQty + ' 件'
          + (total.truncated ? ' · 缺口 ' + total.shortfall + ' 件' : '')
        : '—';
    }
    if (!host) return;
    clear(host);
    const list2 = Array.isArray(rows) ? rows.filter((row) => !row.error) : [];
    if (!list2.length) {
      showEmpty(host, '🏭', '暂无生产建议', '等有历史销量或定期购计划后，这里会给出下一批该生产多少。');
      return;
    }
    list2.forEach((row) => host.appendChild(planNode(row)));
  };

  /** 小批保底计划卡片（制度 B v2）：年份/额度/已用/剩余/已获补贴/保底后净结果 + 成本未核验/退款调整/超额提示（仅商家可见口径） */
  const renderEconomics = (eco) => {
    const host = qs('[data-role="factory-economics-body"]', page);
    const yearNode = qs('[data-role="factory-economics-year"]', page);
    if (!host) return;
    clear(host);
    if (!eco || typeof eco !== 'object') {
      if (yearNode) yearNode.textContent = '暂无数据';
      host.appendChild(h('p', { class: 'factory-hint' }, '暂无小批保底数据（需要批次/订单流入后自动生成）。'));
      return;
    }
    if (yearNode) yearNode.textContent = String(eco.year || '') + ' 年 · 自然年额度 ' + eco.quota + ' 批（演示）';
    const metric = (role, label, value) => h('div', { class: 'factory-stat', 'data-role': role },
      h('span', { class: 'factory-stat__label' }, label),
      h('span', { class: 'factory-stat__value' }, value));
    host.appendChild(h('div', { class: 'factory-overview', 'data-role': 'factory-economics-metrics' },
      metric('economics-quota', '年度额度', String(eco.quota) + ' 批'),
      metric('economics-used', '已用额度', String(eco.usedQuota) + ' 批（合格批次 ' + eco.eligibleCount + ' / 已完工 ' + eco.doneBatchCount + '）'),
      metric('economics-remaining', '剩余额度', String(eco.remainingQuota) + ' 批'),
      metric('economics-subsidy', '已获补贴', yuanText(eco.totalSubsidyCents)),
      metric('economics-net', '保底后净结果', signedYuanText(eco.totalNetProfitCents) + '（已完工批次合计·演示）'),
      metric('economics-uncovered', '未覆盖亏损', yuanText(eco.uncoveredLossCents)),
    ));
    const notes = [];
    if (eco.guaranteedBreakEvenCount) notes.push('保底补足至盈亏平衡 ' + eco.guaranteedBreakEvenCount + ' 批');
    if (eco.cappedCount) notes.push('触发单批封顶 ' + eco.cappedCount + ' 批');
    if (eco.costMissingCount) notes.push('缺成本 ' + eco.costMissingCount + ' 批（不核算、不补贴；提交成本凭证并经平台核验后方可用于保底）');
  if (eco.costUntrustedCount) notes.push('待核验 / 已驳回 / 未提交凭证 ' + eco.costUntrustedCount + ' 批（不补贴；仅已核验凭证可补，核验通过后按完工锁定快照一次性补算）');
    if (eco.refundAdjustedCount) notes.push('已按退款调整 ' + eco.refundAdjustedCount + ' 批（剔除退款收入与数量，补贴不增加）');
    if (eco.noRevenueCount) notes.push('无有效收入 ' + eco.noRevenueCount + ' 批（不补贴）');
    if (eco.outOfQuotaCount) notes.push('超出年度 13 批额度 ' + eco.outOfQuotaCount + ' 批（不保底，建议集单合批）');
    notes.push('全部为本地演示记账（不真实打款/补贴）；固定换线费默认 ¥60/批，单批补贴封顶按平台当期保底规则执行；已完工批次按锁定快照结算，后续改成本不重算补贴');
    host.appendChild(h('p', { class: 'factory-hint', 'data-role': 'factory-economics-notes' }, notes.join('；') + '。'));
  };

  const paint = (data) => {
    latest = data;
    renderStats(page, data.stats);
    renderClock(page, data.clock);
    renderEconomics(data.economics);
    renderLinkage(page, data.linkage, showEmpty);
    if (data.productionPlan) renderProductionPlan(data.productionPlan, data.productionPlanTotals);

    const lineHost = list('line-list');
    if (lineHost) {
      clear(lineHost);
      if (!data.lines.length) showEmpty(lineHost, '📥', '还没有订单流入', '在定期购里创建任务并推进时钟，订单会自动出现在这里。');
      else data.lines.forEach((line) => lineHost.appendChild(lineNode(line)));
    }

    const poolHost = list('pool-list');
    if (poolHost) {
      clear(poolHost);
      const pooled = data.tasks.filter((task) => task.status === TASK_STATUS.pooled);
      if (!pooled.length) showEmpty(poolHost, '🗂️', '没有待确认的订单任务', '收到的订单都会立即整合到这里；全部生成生产批次后这里就空了。');
      else pooled.forEach((task) => poolHost.appendChild(taskNode(task)));
    }

    const batchHost = list('batch-list');
    if (batchHost) {
      clear(batchHost);
      const filtered = state.filter === 'all' ? data.batches : data.batches.filter((batch) => batch.status === state.filter);
      if (!filtered.length) {
        showEmpty(batchHost, '🏭', '这个状态下没有生产批次', '点上面的「生成生产任务」，阶段 2 里同商品的多张订单会合并成一个批次。');
      } else {
        filtered.forEach((batch) => batchHost.appendChild(batchNode(batch, data.now)));
      }
    }
  };

  /**
   * @param {{ quiet?: boolean }} [options] quiet=true 时不弹「收到 N 条订单行」的提示，
   *   让调用方（推进时钟）自己的汇报 toast 能留在屏幕上 —— 否则会被这条提示覆盖掉。
   */
  const load = async (options = {}) => {
    // 进页自动接收（惰性触发，符合本项目「无后台调度」的约束）+ 手动按钮
    const ingest = await apiRef.ingestOrders();
    if (disposed) return;
    const result = await apiRef.getOverview();
    if (disposed) return;
    if (!result.ok) {
      if (result.error.code === 'FORBIDDEN') {
        toast.error(result.error.message);
        navigate('#/');
        return;
      }
      toast.error(result.error.message);
      return;
    }
    if (!options.quiet && ingest.ok && ingest.data.added > 0) {
      toast.info('收到 ' + ingest.data.added + ' 条新订单行');
    }
    // P4：生产建议量（只读；失败不影响主页面，只是这块空着）
    let plan = null;
    try {
      plan = await demandApi.getProductionSuggestions();
    } catch (error) {
      plan = null;
    }
    if (disposed) return;
    paint({
      ...result.data,
      productionPlan: plan && plan.ok ? plan.list : [],
      productionPlanTotals: plan && plan.ok ? plan.totals : null,
    });
  };

  /** 输入框取值：空串按「未填」处理（NaN 会被校验挡住，不会变成 0） */
  const readQty = (node) => (node.value === '' ? NaN : Number(node.value));

  /**
   * 完工入库弹层：一次性完工（良品 + 不良品 = 计划数量）与分批结批共用。
   * 消歧是要点：把「计划 1 件」与「规格 12 盒/件」写成一句话，并实时提示还差多少 / 超出多少，
   * 免得把 12（盒）填进良品数（用户实际踩过这个坑）。
   */
  const openComplete = (batch) => {
    const summary = reportSummary(batch);
    // 入参语义 = 「本次还要追加多少件」：没有流水时就是全量，已有流水时就是剩余量（报满即 0）
    const writable = summary.count ? summary.remaining : batch.qty;
    const goodInput = h('input', { type: 'number', class: 'input', min: '0', step: '1', value: String(writable), 'data-field': 'goodQty' });
    const defectInput = h('input', { type: 'number', class: 'input', min: '0', step: '1', value: '0', 'data-field': 'defectQty' });
    const diffNode = h('p', { class: 'factory-complete__diff', 'data-role': 'complete-diff', 'aria-live': 'polite' });
    const api = modal.open({
      title: '完工入库 · ' + batch.title,
      content: h(
        'div',
        { class: 'factory-complete' },
        h('p', { class: 'factory-complete__hint' }, completionPlanText(batch)),
        summary.count
          ? h('p', { class: 'factory-complete__hint' },
            '此前已报工 ' + summary.count + ' 次：良品 ' + summary.reportedGood + ' / 不良 ' + summary.reportedDefect
            + (summary.remaining > 0
              ? '；本次只需再填 ' + summary.remaining + ' 件，确认后一起入库（累计良品 ' + (summary.reportedGood + summary.remaining) + ' 件）。'
              : '；已经报满 ' + batch.qty + ' 件，下面保持 0 直接确认即可 —— 确认后累计良品 ' + summary.reportedGood + ' 件会一次性入库。'))
          : h('p', { class: 'factory-complete__hint' }, '良品会自动入库并回写商品库存；数量要按上面的「件」来填，不是规格里的盒数 / 包数。'),
        h('label', { class: 'field' }, h('span', { class: 'field__label' }, '良品数（件）'), goodInput),
        h('label', { class: 'field' }, h('span', { class: 'field__label' }, '不良品数（件）'), defectInput),
        diffNode,
      ),
      confirmText: '确认完工',
      onConfirm: async (modalApi) => {
        const goodQty = readQty(goodInput);
        const defectQty = readQty(defectInput);
        const result = await apiRef.completeBatch(batch.batchId, { goodQty, defectQty });
        if (!result.ok) {
          modalApi.setError(result.error.message);
          return false;
        }
        toast.success('已完工入库 ' + result.data.batch.restockedQty + ' 件，库存 ' + result.data.stock.stockAfter + ' 件');
        await load();
        return true;
      },
    });
    if (api) bindDiffHint(batch, api, goodInput, defectInput, diffNode, 'complete', writable);
    return api;
  };

  /**
   * 分批报工弹层：只写草稿（batch.reports），**不结批、不入库**。
   * 本次（良品 + 不良）不得超过剩余量；报满后卡片按钮变成「确认完工入库」。
   */
  const openReport = (batch) => {
    const summary = reportSummary(batch);
    const remaining = summary.remaining;
    const goodInput = h('input', { type: 'number', class: 'input', min: '0', step: '1', value: String(remaining), 'data-field': 'goodQty' });
    const defectInput = h('input', { type: 'number', class: 'input', min: '0', step: '1', value: '0', 'data-field': 'defectQty' });
    const noteInput = h('input', { type: 'text', class: 'input', maxlength: '120', placeholder: '可选，例如「第一批 9 件已过检」', 'data-field': 'note' });
    const diffNode = h('p', { class: 'factory-complete__diff', 'data-role': 'report-diff', 'aria-live': 'polite' });
    const api = modal.open({
      title: '报工（分批） · ' + batch.title,
      content: h(
        'div',
        { class: 'factory-complete' },
        h('p', { class: 'factory-complete__hint' }, completionPlanText(batch)),
        h('p', { class: 'factory-complete__hint' },
          '已报 ' + summary.reportedTotal + ' / ' + batch.qty + ' 件（良品 ' + summary.reportedGood
          + ' / 不良 ' + summary.reportedDefect + '），本次最多可报 ' + remaining + ' 件。'),
        h('p', { class: 'factory-complete__hint' }, '报工只保存草稿、**不会入库**；等最后点「确认完工入库」时，累计良品才会一次性入库。'),
        h('label', { class: 'field' }, h('span', { class: 'field__label' }, '本次良品数（件）'), goodInput),
        h('label', { class: 'field' }, h('span', { class: 'field__label' }, '本次不良品数（件）'), defectInput),
        h('label', { class: 'field' }, h('span', { class: 'field__label' }, '备注（可选）'), noteInput),
        diffNode,
      ),
      confirmText: '保存报工',
      onConfirm: async (modalApi) => {
        const goodQty = readQty(goodInput);
        const defectQty = readQty(defectInput);
        const result = await apiRef.reportBatch(batch.batchId, { goodQty, defectQty, note: noteInput.value });
        if (!result.ok) {
          modalApi.setError(result.error.message);
          return false;
        }
        const progress = result.data.progress;
        if (progress.remaining === 0) toast.success('本次报工已满 ' + batch.qty + ' 件，可以确认完工入库了');
        else toast.info('已保存报工：累计 ' + progress.reportedTotal + '/' + batch.qty + '，还差 ' + progress.remaining + ' 件');
        await load();
        return true;
      },
    });
    if (api) bindDiffHint(batch, api, goodInput, defectInput, diffNode, 'report', remaining);
    return api;
  };

  /** 实时差额提示：报工看「还能报多少」，完工看「还差 / 超出多少」 */
  const bindDiffHint = (batch, api, goodInput, defectInput, diffNode, kind, writable) => {
    const update = () => {
      const good = readQty(goodInput);
      const defect = readQty(defectInput);
      if (kind === 'report') {
        const summary = reportSummary(batch);
        const written = (Number.isInteger(good) ? good : 0) + (Number.isInteger(defect) ? defect : 0);
        if (!Number.isInteger(good) || !Number.isInteger(defect) || good < 0 || defect < 0) {
          diffNode.textContent = '良品数与不良品数都要填不小于 0 的整数';
          diffNode.classList.remove('is-ok');
          api.setConfirmDisabled(true);
          return;
        }
        if (written === 0) {
          diffNode.textContent = '本次至少要填 1 件，最多可报 ' + summary.remaining + ' 件';
          diffNode.classList.remove('is-ok');
          api.setConfirmDisabled(true);
          return;
        }
        if (written > summary.remaining) {
          diffNode.textContent = '本次报了 ' + written + ' 件，超过剩余 ' + summary.remaining + ' 件';
          diffNode.classList.remove('is-ok');
          api.setConfirmDisabled(true);
          return;
        }
        const after = summary.reportedTotal + written;
        diffNode.textContent = '本次 ' + written + ' 件，保存后累计 ' + after + '/' + batch.qty
          + (after === batch.qty ? '（已报满，可确认完工入库）' : '，还差 ' + (batch.qty - after) + ' 件');
        diffNode.classList.add('is-ok');
        api.setConfirmDisabled(false);
        return;
      }
      // 完工：入参是「本次还要追加的件数」，与「还要填多少」比差额。
      // 已报满时 writable = 0，此时提示口径应是「保持 0 直接确认」，而不是「超出 N 件」。
      if (writable === 0) {
        const kept = good + defect;
        if (!Number.isInteger(good) || !Number.isInteger(defect) || good < 0 || defect < 0) {
          diffNode.textContent = '良品数与不良品数都要填不小于 0 的整数';
          diffNode.classList.remove('is-ok');
          api.setConfirmDisabled(true);
          return;
        }
        if (kept === 0) {
          diffNode.textContent = '本次无需再追加，直接确认即可（累计良品 ' + reportSummary(batch).reportedGood + ' 件一次性入库）';
          diffNode.classList.add('is-ok');
          api.setConfirmDisabled(false);
          return;
        }
        diffNode.textContent = '本批次已报满，不能再追加 ' + kept + ' 件（请保持 0 后确认）';
        diffNode.classList.remove('is-ok');
        api.setConfirmDisabled(true);
        return;
      }
      const diff = completionDiff({ qty: writable }, good, defect);
      diffNode.textContent = diff.text;
      diffNode.classList.toggle('is-ok', diff.ok);
      api.setConfirmDisabled(!diff.ok);
    };
    on(goodInput, 'input', update);
    on(defectInput, 'input', update);
    update();
  };

  offs.push(
    on(page, 'click', async (event) => {
      const target = event.target;
      if (!target.closest) return undefined;

      // 制度C：跳到履约与售后工作台（商家侧发货 / 售后）
      if (target.closest('[data-action="go-fulfillment"]')) {
        event.preventDefault();
        navigate('#/fulfillment');
        return undefined;
      }

      // 计划时钟：**推进全部账号**（生产端是全局视角），写入一律经 plan-api（时钟键归它所有）；
      // 推进后重新 ingestOrders() 再刷新概览，形成「推进 → 下单 → 流入阶段 3 → 阶段 2」闭环。
      const advance = CLOCK_ACTIONS.find((item) => target.closest('[data-action="' + item.action + '"]'));
      if (advance) {
        const result = await planApi.advanceAllClocks(advance.days);
        if (disposed) return undefined;
        if (!result.ok) return toast.error(result.error.message);
        const data = result.data || {};
        const digits = ' 个账号 / ' + (data.ordersCreated || 0) + ' 笔订单 / ' + (data.pendingCreated || 0) + ' 笔待确认';
        if (data.accounts > 0) {
          const text = '已推进 ' + (data.days || 0) + ' 天 · 覆盖 ' + data.accounts + digits;
          if (data.ordersCreated || data.pendingCreated) toast.success(text);
          else toast.info(text + '（本次没有到期的定期购任务）');
        } else {
          // 0 笔时如实说明原因，不许静默
          toast.info('已推进 ' + (data.days || 0) + ' 天，但 ' + (data.reason || '当前没有账号存在定期购任务'));
        }
        // quiet：别让「收到 N 条订单行」的提示覆盖掉上面的汇报
        return load({ quiet: true });
      }

      // 重置：**全部账号**一起归零（按钮文案与确认弹层都写明，避免误解成"只重置我自己"）
      if (target.closest('[data-action="reset-clock"]')) {
        const confirmed = await modal.confirm({
          title: '重置全部账号的计划时钟',
          content: '把**所有有定期购任务的账号**的计划时钟都归零为「今天 · 第 0 天」。'
            + '已经生成的订单与执行记录不会回滚，各账号的定期购任务也不会被删除。',
          confirmText: '全部归零',
          cancelText: '返回',
          danger: true,
        });
        if (!confirmed || disposed) return undefined;
        const result = await planApi.resetAllClocks();
        if (disposed) return undefined;
        if (!result.ok) return toast.error(result.error.message);
        toast.success('已把 ' + (result.data.accounts || 0) + ' 个账号的计划时钟归零');
        return load({ quiet: true });
      }

      // 排产快照导出：守卫/读取(local.get)/脱敏/文件名全部在 productionApi.exportSnapshot()；本页只做防连点、下载与提示
      if (target.closest('[data-action="export-snapshot"]')) {
        if (state.exporting) return undefined;
        const exportBtn = target.closest('[data-action="export-snapshot"]');
        state.exporting = true;
        if (exportBtn) {
          exportBtn.disabled = true;
          exportBtn.textContent = '导出中…';
        }
        try {
          const result = await apiRef.exportSnapshot();
          if (disposed) return undefined;
          if (!result || !result.ok) {
            return toast.error((result && result.error && result.error.message) || '导出排产快照失败');
          }
          const snapshot = result.data.snapshot;
          const filename = result.data.filename;
          let url = '';
          let link = null;
          try {
            const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
            url = URL.createObjectURL(blob);
            link = document.createElement('a');
            link.href = url;
            link.download = filename;
            document.body.appendChild(link);
            link.click();
          } catch (error) {
            if (link && link.parentNode) link.parentNode.removeChild(link);
            if (url) {
              try { URL.revokeObjectURL(url); } catch (ignore) { /* 释放失败不影响提示 */ }
            }
            return toast.error('导出排产快照失败：' + ((error && error.message) || '当前浏览器不支持文件导出'));
          }
          if (link) link.remove();
          setTimeout(() => { try { URL.revokeObjectURL(url); } catch (ignore) { /* 已释放 */ } }, 3000);
          const productionCount = snapshot.lines.length + snapshot.tasks.length + snapshot.batches.length;
          if (!productionCount) {
            // 只有日志（或全空）不算有排产数据：info 文案带日志条数，绝不报 0/0/0 的成功计数
            toast.info('当前没有排产数据，已导出空快照（含 ' + snapshot.logs.length + ' 条日志），仍可导入小程序查看说明');
          } else {
            toast.success('已导出排产快照：' + snapshot.batches.length + ' 个批次 / '
              + snapshot.tasks.length + ' 个任务 / ' + snapshot.lines.length + ' 条订单行');
          }
          return undefined;
        } catch (error) {
          return toast.error('导出排产快照失败：' + ((error && error.message) || '未知错误'));
        } finally {
          state.exporting = false;
          if (exportBtn) {
            exportBtn.disabled = false;
            exportBtn.textContent = '导出排产快照';
          }
        }
      }

      if (target.closest('[data-action="ingest-orders"]')) {
        const result = await apiRef.ingestOrders();
        if (disposed) return undefined;
        if (!result.ok) return toast.error(result.error.message);
        toast.success(result.data.added > 0 ? '收到 ' + result.data.added + ' 条新订单行' : '没有新的订单需要接收');
        return load();
      }

      if (target.closest('[data-action="generate-tasks"]')) {
        const result = await apiRef.generateTasks();
        if (disposed) return undefined;
        if (!result.ok) return toast.error(result.error.message);
        if (!result.data.batches.length) {
          return toast.info(result.data.message || '暂时没有可生成的内容');
        }
        const orders = result.data.batches.reduce((sum, batch) => sum + (batch.sources || []).length, 0);
        toast.success('已生成 ' + result.data.batches.length + ' 个生产批次，合并 ' + orders + ' 张订单');
        return load();
      }

      const filter = target.closest('[data-action="filter-status"]');
      if (filter) {
        state.filter = filter.dataset.value || 'all';
        for (const chip of Array.from(page.querySelectorAll('[data-action="filter-status"]'))) {
          chip.classList.toggle('is-active', chip.dataset.value === state.filter);
        }
        paint(latest);
        return undefined;
      }

      const start = target.closest('[data-action="start-batch"]');
      if (start) {
        const result = await apiRef.startBatch(start.dataset.id);
        if (disposed) return undefined;
        if (!result.ok) return toast.error(result.error.message);
        toast.success('批次已开工');
        return load();
      }

      const complete = target.closest('[data-action="complete-batch"]');
      if (complete) {
        const batch = latest.batches.find((item) => item.batchId === complete.dataset.id);
        if (batch) openComplete(batch);
        return undefined;
      }

      const report = target.closest('[data-action="report-batch"]');
      if (report) {
        const batch = latest.batches.find((item) => item.batchId === report.dataset.id);
        if (batch) openReport(batch);
        return undefined;
      }

      const undo = target.closest('[data-action="undo-report"]');
      if (undo) {
        const batch = latest.batches.find((item) => item.batchId === undo.dataset.id);
        const result = await apiRef.undoBatchReport(undo.dataset.id);
        if (disposed) return undefined;
        if (!result.ok) return toast.error(result.error.message);
        const progress = result.data.progress;
        toast.info('已撤销上次报工' + (batch ? '（第 ' + (Number(result.data.removed.seq) || 0) + ' 次）' : '')
          + '：累计 ' + progress.reportedTotal + '/' + (batch ? batch.qty : progress.reportedTotal)
          + '，还差 ' + progress.remaining + ' 件');
        return load();
      }

      const cancel = target.closest('[data-action="cancel-batch"]');
      if (cancel) {
        const batch = latest.batches.find((item) => item.batchId === cancel.dataset.id);
        const confirmed = await modal.confirm({
          title: '取消生产批次',
          content: batch ? '「' + batch.title + ' · ' + batch.qty + ' 件」将被取消，已生成的订单不受影响。' : '',
          confirmText: '取消批次',
          cancelText: '返回',
          danger: true,
        });
        if (!confirmed || disposed) return undefined;
        const result = await apiRef.cancelBatch(cancel.dataset.id);
        if (disposed) return undefined;
        if (!result.ok) return toast.error(result.error.message);
        toast.info('批次已取消');
        return load();
      }

      const sources = target.closest('[data-action="view-sources"]');
      if (sources) {
        const card = sources.closest('.factory-batch');
        const node = card ? qs('[data-role="sources"]', card) : null;
        if (node) {
          node.hidden = !node.hidden;
          sources.textContent = node.hidden ? '来源订单' : '收起来源';
        }
        return undefined;
      }

      return undefined;
    }),
  );

  load();

  return () => {
    disposed = true;
    for (const off of offs) if (typeof off === 'function') off();
  };
}

export default { render, mount };
