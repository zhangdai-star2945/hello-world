/**
 * 页面 · 定期购主页 page-plans（#/plans，需登录）
 * 文件：src/js/pages/plans.js｜归属：CR-03 子代理（定期购页面族）｜数据源：api/plan-api.js
 *
 * 结构（docs/09-plan-design.md §4.3 冻结 DOM 契约）：
 *   ① 计划时钟（推进一天 / 一周 / 一月 / 重置 / 立即检查）
 *   ② 概览统计 4 格：进行中任务 / 待确认采购单 / 本月计划笔数 / 本月已支出
 *   ③ 待确认采购单（确认 / 忽略）   ④ 采购日历（点某天展开明细）
 *   ⑤ 任务列表（暂停启用 / 编辑 / 单独试跑 / 删除 + 迷你行情走势）   ⑥ 执行记录
 *
 * 冻结钩子（不得改名）：.plans-page、[data-role="plans-page"|"clock-day"|"clock-date"|"pending-list"|
 *   "calendar"|"plan-list"|"log-list"]、.plans-stat__value、.plan-card[data-id]、
 *   [data-action="advance-day"|"advance-week"|"advance-month"|"reset-clock"|"run-check"|"new-plan"|
 *    "confirm-pending"|"dismiss-pending"|"toggle-plan"|"edit-plan"|"run-plan"|"delete-plan"]
 * 纪律：render 只读同步状态、异步取数全在 mount；事件在页面根委托一次；cleanup 拆事件 + 清定时器 + 置 disposed。
 */

import { CAL_STATUS } from '../core/constants.js';
import { cls, clear, h, on, qs, qsa } from '../core/dom.js';
import { formatCents } from '../core/money.js';
import { formatDayShort, formatHourMinute } from '../core/market.js';
import { CONSUMER_PROTECTION_GUARANTEES, PENDING_TTL_DAYS, PLAN_STATUS, PLAN_STATUS_LABEL, priceGuaranteeText } from '../core/plan.js';
import planApi from '../api/plan-api.js';
import toast from '../components/toast.js';
import modal from '../components/modal.js';
import emptyState from '../components/empty-state.js';
import skeleton from '../components/skeleton.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** 任务状态 → 标签色调（沿用 components.css 的 .tag--{tone}，与 order-status-tag 同一套语义色） */
const STATUS_TONE = { active: 'success', paused: 'warning', done: 'muted' };

/** 执行记录结果 → 中文标签 + 色调（PLAN_LOG.outcome 全集，见 docs §2.6） */
const OUTCOME_META = {
  'auto-ordered': { label: '自动下单', tone: 'success' },
  pending: { label: '待确认', tone: 'warning' },
  'condition-unmet': { label: '条件未满足', tone: 'info' },
  skipped: { label: '已跳过', tone: 'muted' },
  paused: { label: '已暂停', tone: 'muted' },
  resumed: { label: '已恢复', tone: 'accent' },
  'once-done': { label: '一次性完成', tone: 'accent' },
  'catch-up-skipped': { label: '补跑跳过', tone: 'muted' },
  created: { label: '新建任务', tone: 'brand' },
  updated: { label: '任务已更新', tone: 'brand' },
  deleted: { label: '任务已删除', tone: 'muted' },
  dismissed: { label: '已忽略', tone: 'muted' },
  expired: { label: '待确认已过期', tone: 'warning' },
};

const CAL_STATUS_LABEL = {
  done: '已执行',
  today: '今天',
  planned: '已计划',
  missed: '未执行',
  past: '已过去',
  future: '未到',
};

const WEEK_HEADS = ['一', '二', '三', '四', '五', '六', '日'];

/* ------------------------------------------------------------------ *
 * 一、纯渲染小工具（render / mount 共用；顶层不碰 document）
 * ------------------------------------------------------------------ */

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  return el;
}

/** 迷你价格走势：inline SVG polyline（series 由 plan-api 装配，最多 14 个点） */
function renderSpark(series) {
  const wrap = h('div', { class: 'plans-spark' });
  const points = (Array.isArray(series) ? series : []).filter((item) => item && Number.isFinite(Number(item.priceCents)));
  if (points.length < 2) {
    wrap.appendChild(h('span', { class: 'plans-spark__empty' }, '行情走势数据不足'));
    return wrap;
  }
  const prices = points.map((item) => Number(item.priceCents));
  const min = Math.min.apply(null, prices);
  const max = Math.max.apply(null, prices);
  const span = Math.max(1, max - min);
  const coords = prices
    .map((price, index) => {
      const x = (index / (prices.length - 1)) * 100;
      const y = 26 - ((price - min) / span) * 22;
      return x.toFixed(1) + ',' + y.toFixed(1);
    })
    .join(' ');
  const svg = svgEl('svg', {
    class: 'plans-spark__svg',
    viewBox: '0 0 100 28',
    preserveAspectRatio: 'none',
    'aria-hidden': 'true',
    focusable: 'false',
  });
  svg.appendChild(svgEl('polyline', { points: coords, fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'vector-effect': 'non-scaling-stroke' }));
  wrap.appendChild(svg);
  wrap.appendChild(h('span', { class: 'plans-spark__label' }, '近 ' + prices.length + ' 天 ' + formatCents(min) + ' ~ ' + formatCents(max)));
  return wrap;
}

/** 条件逐条明细（待确认采购单的 matchedSummary / 任务卡片的 evaluated.results 同构） */
function renderConditionList(results, className) {
  const list = h('ul', { class: className });
  const items = Array.isArray(results) ? results : [];
  if (!items.length) {
    list.appendChild(h('li', { class: className + '-none' }, '未设置条件（按周期直接采购）'));
    return list;
  }
  for (const item of items) {
    list.appendChild(
      h(
        'li',
        { class: cls('plans-cond', item.ok ? 'is-ok' : 'is-fail'), dataset: { ok: item.ok ? 'true' : 'false' } },
        h('span', { class: 'plans-cond__mark', 'aria-hidden': 'true' }, item.ok ? '✓' : '✗'),
        h('span', { class: 'plans-cond__label' }, item.label || '条件'),
        h('span', { class: 'plans-cond__actual' }, item.actualText || '—'),
        h('span', { class: 'plans-cond__expect' }, item.expectText ? '期望 ' + item.expectText : ''),
      ),
    );
  }
  return list;
}

function clockButton(action, text, variant) {
  return h(
    'button',
    { type: 'button', class: 'btn btn--sm ' + (variant === 'primary' ? 'btn--primary' : 'btn--secondary'), 'data-action': action },
    text,
  );
}

function statCell(stat, label, value) {
  return h(
    'div',
    { class: 'plans-stat', dataset: { stat } },
    h('span', { class: 'plans-stat__label' }, label),
    h('strong', { class: 'plans-stat__value', dataset: { statValue: stat } }, value),
  );
}

/* ------------------------------------------------------------------ *
 * 二、render（纯函数：只产出骨架与空槽，不发请求）
 * ------------------------------------------------------------------ */

export function render() {
  return h(
    'div',
    { class: 'page__content plans-page', dataset: { role: 'plans-page' } },
    h('h1', { class: 'page__title' }, '定期购'),
    h('p', { class: 'plans-page__intro' }, '按周期自动采购常购商品：推荐「无忧自动定期购」——无条件每周自动补货；自定义条件型计划条件不满足会跳过，不会补单。'),

    // ⓪ 聚火购消费者保障（计划保价 / 预算硬保护 / 随时暂停取消 / 条件型计划说明 / 待确认有效期）
    h(
      'section',
      { class: 'card consumer-protection', 'data-role': 'consumer-protection', 'aria-label': '聚火购消费者保障' },
      h(
        'div',
        { class: 'section__head' },
        h('h2', { class: 'section__title' }, '聚火购消费者保障'),
        h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'create-unconditional-auto' }, '创建无忧自动定期购'),
      ),
      h('ul', { class: 'consumer-protection__list' },
        CONSUMER_PROTECTION_GUARANTEES.map((text) => h('li', { class: 'consumer-protection__item' }, text))),
      h('p', { class: 'consumer-protection__hint' },
        '「无忧自动定期购」为推荐预设：无条件自动补货（不设价格/库存门槛）+ 每周 + 自动下单，单次预算与自动下单上限继续硬保护；可随时暂停 / 取消，未发货订单可申请售后退款。'),
      h('p', { class: 'consumer-protection__hint', 'data-role': 'price-guarantee-policy' },
        '显式保价字段：每张计划对象带 priceGuarantee = { policy: "catalog-cap-v1", maxUnitPriceCents: 当期目录/规格价, appliesTo: ["auto","confirm"], active: true, source: "consumer-protection", pricingRule: "min(market, catalog)" }；auto 自动下单与 confirm 待确认均享保价（成交单价取市场价与目录价的较低者；目录价不可得时回退市场价）。'),
    ),

    // ① 计划时钟
    h(
      'section',
      { class: 'plans-hero', 'aria-label': '计划时钟' },
      h(
        'div',
        { class: 'plans-hero__clock' },
        h('span', { class: 'plans-hero__day', 'data-role': 'clock-day' }, '第 0 天'),
        h('span', { class: 'plans-hero__date', 'data-role': 'clock-date' }, '加载中…'),
      ),
      h(
        'div',
        { class: 'plans-hero__actions' },
        clockButton('advance-day', '推进一天'),
        clockButton('advance-week', '推进一周'),
        clockButton('advance-month', '推进一月'),
        clockButton('run-check', '立即检查', 'primary'),
        clockButton('reset-clock', '重置时钟'),
      ),
      h('p', { class: 'plans-hero__hint' }, '演示行情是静态的，推进时钟才能把「到手价达标 / 到货 / 评价数达标」等条件逼到成立。'),
    ),

    // ② 概览统计
    h(
      'div',
      { class: 'plans-stats' },
      statCell('active', '进行中任务', '—'),
      statCell('pending', '待确认采购单', '—'),
      statCell('monthPlanned', '本月计划笔数', '—'),
      statCell('monthSpent', '本月已支出', '—'),
    ),

    // ③ 待确认采购单
    h(
      'section',
      { class: 'plans-pending', 'aria-label': '待确认采购单' },
      h(
        'header',
        { class: 'section__head' },
        h('h2', { class: 'section__title' }, '待确认采购单'),
        h('span', { class: 'plans-pending__count', 'data-role': 'pending-count' }, ''),
      ),
      h('ul', { class: 'plans-pending__list', 'data-role': 'pending-list' }),
    ),

    // ④ 采购日历（左）+ 当日明细（右，桌面端并排）
    h(
      'div',
      { class: 'plans-page__main' },
      h(
        'section',
        { class: 'plans-calendar', 'aria-label': '采购日历' },
        h(
          'header',
          { class: 'section__head' },
          h('h2', { class: 'section__title' }, '采购日历'),
          h('span', { class: 'plans-calendar__month', 'data-role': 'calendar-month' }, ''),
        ),
        h('div', { class: 'plans-cal', 'data-role': 'calendar' }),
        h(
          'p',
          { class: 'plans-calendar__legend' },
          h('span', { class: 'plans-calendar__key is-done' }, '已执行'),
          h('span', { class: 'plans-calendar__key is-planned' }, '已计划'),
          h('span', { class: 'plans-calendar__key is-missed' }, '未执行'),
          h('span', { class: 'plans-calendar__key is-today' }, '今天'),
        ),
      ),
      h(
        'section',
        { class: 'plans-day', 'aria-label': '当日计划明细' },
        h('h2', { class: 'section__title' }, '当日计划明细'),
        h('div', { class: 'plans-day__body', 'data-role': 'day-detail' }, h('p', { class: 'plans-day__hint' }, '点击日历里的某一天查看当天明细。')),
      ),
    ),

    // ⑤ 任务列表
    h(
      'section',
      { class: 'plans-list', 'aria-label': '定期采购任务' },
      h(
        'header',
        { class: 'section__head' },
        h('h2', { class: 'section__title' }, '采购任务'),
        h('a', { class: 'btn btn--sm btn--secondary', href: '#/plan-import', 'data-role': 'entry-plan-import' }, 'AI 粘贴生成计划'),
        h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'new-plan' }, '新建任务'),
      ),
      h('div', { class: 'plans-list__body', 'data-role': 'plan-list' }, skeleton.rows(2, 'order-card', 'plan-skeleton')),
    ),

    // ⑥ 执行记录
    h(
      'section',
      { class: 'plans-logs', 'aria-label': '执行记录' },
      h('h2', { class: 'section__title' }, '执行记录'),
      h('ul', { class: 'plans-logs__list', 'data-role': 'log-list' }),
    ),
  );
}

/* ------------------------------------------------------------------ *
 * 三、mount（异步取数 + 事件委托 + 局部重渲染）
 * ------------------------------------------------------------------ */

export function mount(el, params = {}, ctx = {}) {
  const navigate = ctx.navigate || (() => {});
  const page = qs('.plans-page', el) || el;
  const offs = [];

  const clockDayEl = qs('[data-role="clock-day"]', page);
  const clockDateEl = qs('[data-role="clock-date"]', page);
  const pendingListEl = qs('[data-role="pending-list"]', page);
  const pendingCountEl = qs('[data-role="pending-count"]', page);
  const calendarEl = qs('[data-role="calendar"]', page);
  const calendarMonthEl = qs('[data-role="calendar-month"]', page);
  const dayDetailEl = qs('[data-role="day-detail"]', page);
  const planListEl = qs('[data-role="plan-list"]', page);
  const logListEl = qs('[data-role="log-list"]', page);

  let overview = null;
  let plans = [];
  let pending = [];
  let expiredPending = [];
  let logs = [];
  let calendar = [];
  let selectedDay = '';
  let busy = false;
  let disposed = false;

  /* ---------------------------- 渲染 ---------------------------- */

  const renderClock = (clock) => {
    if (!clock) return;
    const day = Number(clock.day) || 0;
    if (clockDayEl) clockDayEl.textContent = '第 ' + day + ' 天';
    if (clockDateEl) clockDateEl.textContent = clock.dateText || '';
  };

  const renderStats = (stats = {}) => {
    const values = {
      active: String(stats.activeCount || 0),
      pending: String(stats.pendingCount || 0),
      monthPlanned: String(stats.monthPlannedCount || 0) + ' 笔',
      monthSpent: formatCents(stats.monthSpentCents || 0),
    };
    for (const [key, text] of Object.entries(values)) {
      const node = qs('[data-stat-value="' + key + '"]', page);
      if (node) node.textContent = text;
    }
  };

  const renderPending = () => {
    if (!pendingListEl) return;
    clear(pendingListEl);
    if (pendingCountEl) pendingCountEl.textContent = pending.length ? pending.length + ' 张' : '';
    if (!pending.length && !expiredPending.length) {
      pendingListEl.appendChild(
        h(
          'li',
          { class: 'plans-pending__empty' },
          emptyState.render({
            icon: '✅',
            title: '暂无待确认采购单',
            desc: '选择「待确认」的任务在条件满足后会排到这里，等你确认或忽略。',
          }),
        ),
      );
      return;
    }
    const nowTs = Number(overview && overview.clock && overview.clock.nowTs) || Date.now();
    const ttlDays = Number(overview && overview.pendingTtlDays) || PENDING_TTL_DAYS;
    const pendingCard = (item, isExpired) => {
      const expiresAt = Number(item.expiresAt) || ((Number(item.createdAt) || Number(item.at) || nowTs) + ttlDays * 86400000);
      const remainDays = Math.max(0, Math.ceil((expiresAt - nowTs) / 86400000));
      const expiryText = isExpired
        ? '已过期：超过 ' + ttlDays + ' 天未确认，已自动失效，不再可确认下单'
        : '请在 ' + formatDayShort(expiresAt) + ' 前确认（剩余约 ' + remainDays + ' 天），过期自动失效、不再下单';
      return h(
          'article',
          { class: cls('pending-card', isExpired && 'pending-card--expired'), dataset: { id: item.id, status: isExpired ? 'expired' : 'open' } },
          h(
            'div',
            { class: 'pending-card__head' },
            h('span', { class: 'pending-card__thumb', 'aria-hidden': 'true' }, item.emoji || '🛍️'),
            h(
              'div',
              { class: 'pending-card__ident' },
              h('h3', { class: 'pending-card__title' }, item.title || item.productId),
              h('p', { class: 'pending-card__spec' }, item.specLabel || '默认规格'),
              h('p', { class: 'pending-card__plan' }, '来自任务：' + (item.planName || item.planId)),
            ),
            h('span', { class: 'pending-card__amount' }, formatCents(item.totalCents)),
          ),
          h('p', { class: 'pending-card__meta' }, '数量 × ' + item.qty + ' · 单价 ' + formatCents(item.unitPriceCents)),
          item.priceProtected
            ? h('p', { class: 'pending-card__protected', 'data-role': 'pending-price-protected' }, '计划保价：市场价 ' + formatCents(item.marketPriceCents) + ' → 按目录价 ' + formatCents(item.unitPriceCents) + ' 成交')
            : null,
          h('p', { class: cls('pending-card__expiry', isExpired && 'is-expired'), 'data-role': 'pending-expiry' }, expiryText),
          h('p', { class: 'pending-card__reason' }, '触发原因：' + (item.reason || '—')),
          renderConditionList(item.matchedSummary, 'pending-card__conds'),
          isExpired
            ? h('footer', { class: 'pending-card__actions' },
                h('span', { class: 'tag tag--warning pending-card__expired-tag' }, '已过期 · 不可确认下单'))
            : h(
                'footer',
                { class: 'pending-card__actions' },
                h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'confirm-pending', 'data-id': item.id }, '确认下单'),
                h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'dismiss-pending', 'data-id': item.id }, '忽略'),
              ),
      );
    };
    if (!pending.length) {
      pendingListEl.appendChild(h('li', { class: 'plans-pending__empty' }, '暂无待确认采购单；以下为已过期失效的记录：'));
    }
    for (const item of pending) {
      pendingListEl.appendChild(pendingCard(item, false));
    }
    if (expiredPending.length) {
      pendingListEl.appendChild(h('li', { class: 'plans-pending__expired-head', 'data-role': 'expired-pending-heading' }, '已过期失效（不再可确认下单）· ' + expiredPending.length + ' 张'));
      for (const item of expiredPending) pendingListEl.appendChild(pendingCard(item, true));
    }
  };

  const renderCalendar = () => {
    if (!calendarEl) return;
    clear(calendarEl);
    if (calendarMonthEl) calendarMonthEl.textContent = (overview && overview.stats && overview.stats.monthLabel) || '';
    if (!calendar.length) {
      calendarEl.appendChild(h('p', { class: 'plans-cal__empty' }, '本月暂无计划点'));
      return;
    }
    for (let i = 0; i < 7; i += 1) {
      calendarEl.appendChild(h('span', { class: 'plans-cal__head', 'aria-hidden': 'true' }, WEEK_HEADS[i]));
    }
    // 月首补齐空格（周一为第一列）
    const first = new Date(Number(calendar[0].ts) || Date.now());
    const offset = (first.getDay() + 6) % 7;
    for (let i = 0; i < offset; i += 1) calendarEl.appendChild(h('span', { class: 'plans-cal__pad', 'aria-hidden': 'true' }));

    for (const slot of calendar) {
      const items = Array.isArray(slot.items) ? slot.items : [];
      const dayNumber = String(slot.day);
      const title = items.length
        ? items.map((item) => '· ' + item.planName + ' × ' + item.qty + '（' + (CAL_STATUS_LABEL[item.status] || item.status) + '）').join('\n')
        : '当天没有采购计划';
      const cell = h(
        'button',
        {
          type: 'button',
          class: cls('plans-cal__day', selectedDay === dayNumber && 'is-selected'),
          dataset: { day: dayNumber, status: slot.status || 'future' },
          title: (slot.dateText || '') + '\n' + title,
          'aria-pressed': selectedDay === dayNumber ? 'true' : 'false',
        },
        h('span', { class: 'plans-cal__num' }, dayNumber),
        h(
          'span',
          { class: 'plans-cal__items' },
          items.slice(0, 2).map((item) => h('span', { class: 'plans-cal__dot', dataset: { status: item.status } }, item.planName)),
          items.length > 2 ? h('span', { class: 'plans-cal__more' }, '+' + (items.length - 2)) : null,
        ),
      );
      calendarEl.appendChild(cell);
    }
  };

  const renderDayDetail = () => {
    if (!dayDetailEl) return;
    clear(dayDetailEl);
    const slot = calendar.find((item) => String(item.day) === String(selectedDay));
    if (!slot) {
      dayDetailEl.appendChild(h('p', { class: 'plans-day__hint' }, '点击日历里的某一天查看当天明细。'));
      return;
    }
    dayDetailEl.appendChild(
      h(
        'p',
        { class: 'plans-day__title' },
        (slot.dateText || '') + ' · ' + (CAL_STATUS_LABEL[slot.status] || slot.status || ''),
      ),
    );
    const items = Array.isArray(slot.items) ? slot.items : [];
    if (!items.length) {
      dayDetailEl.appendChild(h('p', { class: 'plans-day__hint' }, '当天没有采购计划。'));
      return;
    }
    const list = h('ul', { class: 'plans-day__list' });
    for (const item of items) {
      list.appendChild(
        h(
          'li',
          { class: 'plans-day__item', dataset: { planId: item.planId, status: item.status } },
          h('span', { class: 'plans-day__name' }, item.planName),
          h('span', { class: 'plans-day__goods' }, (item.title || '') + ' × ' + item.qty),
          h('span', { class: 'plans-day__cents' }, formatCents(item.cents || 0)),
          h('span', { class: cls('tag', 'tag--' + (item.status === CAL_STATUS.done ? 'success' : item.status === CAL_STATUS.missed ? 'warning' : 'muted')) }, CAL_STATUS_LABEL[item.status] || item.status || ''),
        ),
      );
    }
    dayDetailEl.appendChild(list);
  };

  const renderPlans = () => {
    if (!planListEl) return;
    clear(planListEl);
    if (!plans.length) {
      planListEl.appendChild(
        emptyState.render({
          icon: '🗓️',
          title: '还没有定期采购任务',
          desc: '设好周期与条件，常购商品到点就会自动下单或生成待确认采购单。',
          primary: { text: '新建任务', action: 'new-plan' },
        }),
      );
      return;
    }
    plans.forEach((plan, index) => planListEl.appendChild(renderPlanCard(plan, index)));
  };

  const renderPlanCard = (plan, index) => {
    const market = plan.market || null;
    // V2-R6：显式保价字段（API 读取已动态派生；旧计划缺字段由 planView 派生，此处再兜底展示）
    const guarantee = plan.priceGuarantee && typeof plan.priceGuarantee === 'object' ? plan.priceGuarantee : null;
    const guaranteeMax = guarantee && guarantee.maxUnitPriceCents !== null && guarantee.maxUnitPriceCents !== undefined && Number.isFinite(Number(guarantee.maxUnitPriceCents)) ? String(Math.round(Number(guarantee.maxUnitPriceCents))) : '';
    const guaranteeBadge = h(
      'span',
      { class: 'tag tag--success plan-card__guarantee', 'data-role': 'plan-price-guarantee', 'data-policy': guarantee ? String(guarantee.policy || '') : '', 'data-max-unit-cents': guaranteeMax, 'data-active': guarantee ? (guarantee.active === true ? 'true' : 'false') : '' },
      guarantee ? priceGuaranteeText(guarantee) + (guarantee.active === false ? '（未生效）' : '') : '保价：≤目录价',
    );
    const status = plan.status || PLAN_STATUS.active;
    const actionText = plan.action === 'auto' ? '自动下单' : '待确认';
    const lastMessage = plan.lastLog ? plan.lastLog.message : '暂无执行记录';
    const deltaText = market
      ? market.priceDeltaCents === 0
        ? '与目录价持平'
        : (market.priceDeltaCents > 0 ? '较目录价高 ' : '较目录价低 ') + formatCents(Math.abs(market.priceDeltaCents))
      : '';
    const toggleText = status === PLAN_STATUS.active ? '暂停' : status === PLAN_STATUS.done ? '重新启用' : '启用';

    return h(
      'article',
      { class: 'plan-card', dataset: { id: plan.id, status }, 'data-index': String(index) },
      h(
        'header',
        { class: 'plan-card__head' },
        h('span', { class: 'plan-card__thumb', 'aria-hidden': 'true' }, (plan.product && plan.product.emoji) || '🛍️'),
        h(
          'div',
          { class: 'plan-card__ident' },
          h('h3', { class: 'plan-card__title' }, plan.name),
          h('p', { class: 'plan-card__spec' }, ((plan.product && plan.product.specLabel) || '默认规格') + ' · 每次 ' + plan.qty + ' 件'),
        ),
        h('span', { class: cls('tag', 'tag--' + (STATUS_TONE[status] || 'muted'), 'plan-card__status') }, PLAN_STATUS_LABEL[status] || status),
        guaranteeBadge,
      ),
      h(
        'dl',
        { class: 'plan-card__meta' },
        h('dt', null, '周期'),
        h('dd', { 'data-role': 'plan-schedule' }, plan.texts ? plan.texts.schedule : ''),
        h('dt', null, '条件'),
        h('dd', { 'data-role': 'plan-conditions' }, plan.texts ? plan.texts.conditions : ''),
        h('dt', null, '下次执行'),
        h('dd', null, (plan.texts && plan.texts.nextRun) || '无后续周期', h('small', { class: 'plan-card__window' }, '检查窗口 ' + ((plan.texts && plan.texts.window) || '—'))),
        h('dt', null, '动作'),
        h('dd', null, actionText + (plan.action === 'auto' && market ? '（上限 ' + formatCents(plan.guards && plan.guards.autoMaxCents) + '）' : '')),
        h('dt', null, '上次执行'),
        h('dd', { class: 'plan-card__last' }, lastMessage),
      ),
      h(
        'div',
        { class: 'plan-card__market' },
        market
          ? [
              h('span', { class: 'plan-card__price' }, '到手价 ' + formatCents(market.priceCents)),
              market.priceProtected
                ? h('span', { class: 'plan-card__protected', 'data-role': 'plan-price-protected' }, '计划保价：市场价 ' + formatCents(market.marketPriceCents) + ' 高于目录价，按目录价 ' + formatCents(market.priceCents) + ' 成交')
                : h('span', { class: 'plan-card__protected', 'data-role': 'plan-price-protected' }, '计划保价：成交价不高于当期目录价 ' + formatCents(market.listPriceCents) + '，市场更低价照常享受'),
              deltaText ? h('span', { class: 'plan-card__delta' }, deltaText) : null,
              h('span', { class: cls('plan-card__stock', market.inStock ? 'is-in' : 'is-out') }, market.inStock ? '库存 ' + market.stock + ' 件' : '暂时缺货'),
              h('span', { class: 'plan-card__reviews' }, '评价 ' + market.reviewCount + ' 条 · 好评率 ' + market.rating + '%'),
            ]
          : [h('span', { class: 'plan-card__stock is-out' }, '商品已下架')],
      ),
      renderSpark(plan.series),
      h(
        'div',
        { class: cls('plan-card__eval', plan.evaluated && plan.evaluated.ok ? 'is-ok' : 'is-fail') },
        h('p', { class: 'plan-card__eval-title' }, plan.evaluated && plan.evaluated.ok ? '条件已满足' : '条件未满足'),
        h('p', { class: 'plan-card__eval-text' }, ((plan.evaluated && plan.evaluated.matchedText) || '') + (plan.conditions && plan.conditions.mode === 'none' ? '；无条件自动补货：到点直接采购' : '；条件型计划：条件不满足会跳过本次，不会补单')),
      ),
      renderConditionList(plan.evaluated && plan.evaluated.results, 'plan-card__conds'),
      h(
        'footer',
        { class: 'plan-card__actions' },
        h('button', { type: 'button', class: 'btn btn--sm ' + (status === PLAN_STATUS.active ? 'btn--secondary' : 'btn--primary'), 'data-action': 'toggle-plan', 'data-id': plan.id }, toggleText),
        h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'edit-plan', 'data-id': plan.id }, '编辑'),
        h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'run-plan', 'data-id': plan.id }, '试跑一次'),
        h('button', { type: 'button', class: 'btn btn--sm btn--ghost text-danger', 'data-action': 'delete-plan', 'data-id': plan.id }, '删除'),
      ),
    );
  };

  const renderLogs = () => {
    if (!logListEl) return;
    clear(logListEl);
    if (!logs.length) {
      logListEl.appendChild(
        h(
          'li',
          { class: 'plans-logs__empty' },
          emptyState.render({ icon: '📝', title: '暂无执行记录', desc: '推进计划时钟或点「立即检查」后，任务的执行结果会记录在这里。' }),
        ),
      );
      return;
    }
    for (const log of logs) {
      const meta = OUTCOME_META[log.outcome] || { label: log.outcome || '记录', tone: 'muted' };
      logListEl.appendChild(
        h(
          'li',
          { class: 'plan-log', dataset: { outcome: log.outcome || '', tone: meta.tone } },
          h('span', { class: 'plan-log__time' }, formatDayShort(log.at) + ' ' + formatHourMinute(log.at)),
          h('span', { class: cls('tag', 'tag--' + meta.tone, 'plan-log__outcome') }, meta.label),
          h(
            'span',
            { class: 'plan-log__body' },
            h('span', { class: 'plan-log__plan' }, log.planName || log.planId || ''),
            h('span', { class: 'plan-log__msg' }, log.message || ''),
          ),
          h('span', { class: 'plan-log__amount' }, Number.isFinite(log.totalCents) && log.totalCents !== null ? formatCents(log.totalCents) : ''),
        ),
      );
    }
  };

  const renderAll = () => {
    renderClock(overview && overview.clock);
    renderStats(overview && overview.stats);
    renderPending();
    renderCalendar();
    renderDayDetail();
    renderPlans();
    renderLogs();
  };

  /* ---------------------------- 取数 ---------------------------- */

  const load = async () => {
    page.setAttribute('aria-busy', 'true');
    const result = await planApi.getOverview();
    page.setAttribute('aria-busy', 'false');
    if (disposed) return;
    if (!result.ok) {
      if (planListEl) {
        clear(planListEl);
        planListEl.appendChild(
          h(
            'div',
            { class: 'block-error', role: 'alert' },
            h('p', null, '定期采购数据加载失败：' + (result.error ? result.error.message : '未知错误')),
            h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'reload' }, '重试'),
          ),
        );
      }
      return;
    }
    overview = result.data;
    plans = Array.isArray(overview.plans) ? overview.plans : [];
    pending = Array.isArray(overview.pending) ? overview.pending : [];
    expiredPending = Array.isArray(overview.expiredPending) ? overview.expiredPending : [];
    logs = Array.isArray(overview.logs) ? overview.logs : [];
    calendar = Array.isArray(overview.calendar) ? overview.calendar : [];
    if (selectedDay && !calendar.some((item) => String(item.day) === String(selectedDay))) selectedDay = '';
    renderAll();
  };

  /** 推进时钟 / 检查后的统一反馈（可见反馈是硬要求） */
  const announce = (data) => {
    const executed = ((data && data.executed) || []).length;
    const pendings = ((data && data.pendings) || []).length;
    const skipped = ((data && data.skipped) || []).length;
    const text = '本次执行 ' + executed + ' 笔自动下单 / ' + pendings + ' 张待确认 / ' + skipped + ' 条未满足';
    if (executed || pendings) toast.success(text);
    else toast.info(text);
  };

  const guard = async (task) => {
    if (busy) return undefined;
    busy = true;
    page.setAttribute('data-busy', 'true');
    try {
      return await task();
    } finally {
      busy = false;
      page.removeAttribute('data-busy');
    }
  };

  const advance = (days) =>
    guard(async () => {
      const result = await planApi.advanceClock(days);
      if (disposed) return;
      if (!result.ok) {
        toast.error(result.error.message);
        return;
      }
      announce(result.data.ranCheck);
      await load();
    });

  const runCheck = (planId) =>
    guard(async () => {
      const result = await planApi.runCheck(planId ? { planId } : { catchUp: true });
      if (disposed) return;
      if (!result.ok) {
        toast.error(result.error.message);
        return;
      }
      announce(result.data);
      await load();
    });

  const changeStatus = (plan) =>
    guard(async () => {
      const next = plan.status === PLAN_STATUS.active ? PLAN_STATUS.paused : PLAN_STATUS.active;
      const result = await planApi.setPlanStatus(plan.id, next);
      if (disposed) return;
      if (!result.ok) {
        toast.error(result.error.message);
        return;
      }
      toast.success(next === PLAN_STATUS.paused ? '任务已暂停' : '任务已启用');
      await load();
    });

  const removePlan = async (plan) => {
    const confirmed = await modal.confirm({
      title: '删除采购任务',
      content: '「' + plan.name + '」将被删除。已生成的订单与执行记录会保留。',
      confirmText: '删除',
      cancelText: '取消',
      danger: true,
    });
    if (!confirmed || disposed) return;
    return guard(async () => {
      const result = await planApi.deletePlan(plan.id);
      if (disposed) return;
      if (!result.ok) {
        toast.error(result.error.message);
        return;
      }
      toast.success('任务已删除');
      await load();
    });
  };

  const confirmPending = (record) =>
    guard(async () => {
      const result = await planApi.confirmPending(record.id);
      if (disposed) return;
      if (!result.ok) {
        toast.error(result.error.message);
        await load();
        return;
      }
      toast.success('已生成订单 ' + (result.data.order ? result.data.order.id : ''));
      await load();
    });

  const dismissPending = (record) =>
    guard(async () => {
      const result = await planApi.dismissPending(record.id);
      if (disposed) return;
      if (!result.ok) {
        toast.error(result.error.message);
        await load();
        return;
      }
      toast.info('已忽略这张待确认采购单');
      await load();
    });

  const resetClock = async () => {
    const confirmed = await modal.confirm({
      title: '重置计划时钟',
      content: '把计划时钟重置为「今天 · 第 0 天」。已生成的订单与执行记录不会回滚。',
      confirmText: '重置',
      danger: true,
    });
    if (!confirmed || disposed) return;
    return guard(async () => {
      const result = await planApi.resetClock();
      if (disposed) return;
      if (!result.ok) {
        toast.error(result.error.message);
        return;
      }
      toast.success('计划时钟已重置为第 0 天');
      await load();
    });
  };

  /* ---------------------------- 事件（页面根委托一次） ---------------------------- */

  offs.push(
    on(page, 'click', async (event) => {
      const target = event.target;
      if (!target || !target.closest) return undefined;

      if (target.closest('[data-action="new-plan"]')) return navigate('#/plans/edit');
      if (target.closest('[data-action="create-unconditional-auto"]')) return navigate('#/plans/edit?preset=unconditional-auto');
      if (target.closest('[data-action="reload"]')) return load();
      if (target.closest('[data-action="advance-day"]')) return advance(1);
      if (target.closest('[data-action="advance-week"]')) return advance(7);
      if (target.closest('[data-action="advance-month"]')) return advance(30);
      if (target.closest('[data-action="run-check"]')) return runCheck('');
      if (target.closest('[data-action="reset-clock"]')) return resetClock();

      const dayCell = target.closest('.plans-cal__day');
      if (dayCell && calendarEl && calendarEl.contains(dayCell)) {
        const day = dayCell.dataset.day || '';
        selectedDay = selectedDay === day ? '' : day;
        renderCalendar();
        renderDayDetail();
        return undefined;
      }

      const pendingButton = target.closest('[data-action="confirm-pending"], [data-action="dismiss-pending"]');
      if (pendingButton) {
        const record = pending.find((item) => item.id === pendingButton.dataset.id);
        if (!record) return undefined;
        if (pendingButton.dataset.action === 'confirm-pending') return confirmPending(record);
        return dismissPending(record);
      }

      const planButton = target.closest('[data-action="toggle-plan"], [data-action="edit-plan"], [data-action="run-plan"], [data-action="delete-plan"]');
      if (planButton) {
        const id = planButton.dataset.id;
        const plan = plans.find((item) => item.id === id);
        if (!plan) return undefined;
        const action = planButton.dataset.action;
        if (action === 'edit-plan') return navigate('#/plans/edit?id=' + encodeURIComponent(id));
        if (action === 'run-plan') return runCheck(id);
        if (action === 'toggle-plan') return changeStatus(plan);
        return removePlan(plan);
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
