/**
 * 运筹节拍 · 影子计划看板（#/cadence）
 * ------------------------------------------------------------------
 * 仅调用 cadence-api 的只读预览与「锁定本版建议（仅记录）」；不写订单、计划、批次、库存。
 * 页面指标全部来自 CadenceQuota v1 输出；null 明确显示「—/不适用」并解释口径。
 */

import { h, qs, clear } from '../core/dom.js';
import {
  getCadencePreview, saveCadenceSnapshot, getCadenceSnapshot,
  submitCadenceReleaseForApproval, decideCadenceApproval, revokeCadenceApproval, getCadenceApprovals,
  CADENCE_PLATFORM_DEMO_ACTOR,
} from '../api/cadence-api.js';
import toast from '../components/toast.js';
import modal from '../components/modal.js';

const NA = '—/不适用';
const STYLE_ID = 'cadence-page-style';

const REASON_LABELS = {
  capacity: '产能 / 槽位容量不足',
  quota: '渠道配额不足（结转摊分后仍不足）',
  'min-batch': '最小批量不足，未形成可释放批次',
  'unit-mismatch': '单位不一致或缺少换算',
  'unknown-sku': '未匹配到商品规格供给参数',
  budget: '预算 / 价格护栏超限',
  freeze: '处于冻结窗口',
  'no-feasible-slot': '没有可行槽',
  'price-unconfirmed': '价格未确认',
};

const RULE_LABELS = {
  'hard-commit-earliest': '硬承诺优先 · 最早可行槽',
  'soft-load-balance': '软需求 · 低负载可行槽',
  'soft-carryover': '结转令牌补足',
  'batch-merge': '相邻槽有界合批移动',
};

const RELEASE_REASON_LABELS = {
  'merged-adjacent-slots': '相邻槽合批',
  'committed-below-min-batch': '硬承诺小批豁免（保留 planned，不移动硬承诺）',
};

const SEVERITY_LABELS = { error: '错误', warning: '提示', info: '观察' };
const APPROVAL_STATUS_LABELS = { pending: '待平台审核', approved: '已通过（已批准建议）', rejected: '已驳回', revoked: '已撤销' };

let styleLinkPending = null;

function ensureStyle() {
  if (typeof document === 'undefined') return;
  if (document.getElementById(STYLE_ID)) return;
  if (!styleLinkPending) {
    const link = document.createElement('link');
    link.id = STYLE_ID;
    link.rel = 'stylesheet';
    link.href = new URL('../../styles/pages-cadence.css', import.meta.url).href;
    document.head.appendChild(link);
    styleLinkPending = link;
  }
}

const pad2 = (n) => String(n).padStart(2, '0');
const fmtInt = (value) => {
  const num = Number(value);
  if (!Number.isFinite(num)) return NA;
  return Math.round(num).toLocaleString('zh-CN');
};
const fmtRatio = (value, digits = 2) => (value === null || value === undefined || !Number.isFinite(Number(value)) ? NA : Number(value).toFixed(digits));
const fmtPct = (value, digits = 1) => (value === null || value === undefined || !Number.isFinite(Number(value)) ? NA : (Number(value) * 100).toFixed(digits) + '%');
const fmtDateTime = (ms) => {
  const d = new Date(Number(ms));
  if (!Number.isFinite(d.getTime())) return '—';
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
};
const fmtSlotRange = (startMs, endMs) => {
  const s = new Date(Number(startMs));
  const e = new Date(Number(endMs));
  if (!Number.isFinite(s.getTime()) || !Number.isFinite(e.getTime())) return '—';
  const sameDay = s.getFullYear() === e.getFullYear() && s.getMonth() === e.getMonth() && s.getDate() === e.getDate();
  const datePart = (d) => pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  const timePart = (d) => pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  return datePart(s) + ' ' + timePart(s) + ' → ' + (sameDay ? timePart(e) : datePart(e) + ' ' + timePart(e));
};
const skuLabelOf = (preview, productId, specId) => {
  const map = (preview.inputSummary && preview.inputSummary.skuLabels) || {};
  const rec = map[productId + '::' + (specId || '')];
  if (!rec) return { title: productId || '未知商品', spec: specId || '—' };
  return { title: rec.productTitle || productId, spec: rec.specLabel || specId || '—' };
};

function card(title, hint, ...children) {
  return h(
    'section',
    { class: 'card cadence-card' },
    h(
      'div',
      { class: 'section__head cadence-card__head' },
      h('h2', { class: 'section__title' }, title),
      hint ? h('span', { class: 'cadence-muted cadence-card__hint' }, hint) : null,
    ),
    ...children,
  );
}

function emptyRow(colspan, text) {
  return h('tr', { class: 'cadence-empty-row' }, h('td', { colspan: String(colspan) }, text));
}

function renderSummary(preview) {
  const sum = preview.inputSummary || {};
  const counts = sum.demandCounts || {};
  const ds = preview.dataSources || {};
  const plan = preview.plan;
  const chip = (label, value, role) => h(
    'div',
    { class: 'cadence-chip', 'data-role': role || 'cadence-summary-chip' },
    h('span', { class: 'cadence-chip__label' }, label),
    h('strong', { class: 'cadence-chip__value' }, String(value)),
  );
  const kv = (label, value) => h(
    'div',
    { class: 'cadence-kv' },
    h('span', { class: 'cadence-kv__label' }, label),
    h('span', { class: 'cadence-kv__value' }, value),
  );
  const warningList = Array.isArray(preview.warnings) ? preview.warnings : [];
  const details = h(
    'details',
    { class: 'cadence-details', 'data-role': 'cadence-sources' },
    h('summary', null, '数据来源、假设与告警（只读）'),
    h('div', { class: 'cadence-details__body' },
      h('h3', { class: 'cadence-subtitle' }, '只读数据源'),
      h('ul', { class: 'cadence-list' },
        h('li', null, '订单：扫描 ' + ((ds.orders && ds.orders.keysCount) || 0) + ' 个本地用户键，纳入 ' + ((ds.orders && ds.orders.ordersIncluded) || 0) + ' 笔已付 / 已发货 / 已完成未退款订单的 ' + ((ds.orders && ds.orders.orderedLinesIncluded) || 0) + ' 行，排除 ' + ((ds.orders && ds.orders.ordersExcluded) || 0) + ' 笔未付 / 已取消 / 已退款等订单。'),
        h('li', null, '定期购计划：扫描 ' + ((ds.plans && ds.plans.keysCount) || 0) + ' 个用户键 / ' + ((ds.plans && ds.plans.plansTotal) || 0) + ' 个计划，纳入 active 无条件 auto 计划 ' + ((ds.plans && ds.plans.plansIncluded) || 0) + ' 个作为下一周期软预测。'),
        h('li', null, '清单复购预测：纳入 ' + ((ds.templates && ds.templates.templatesIncluded) || 0) + ' 个清单 / ' + ((ds.templates && ds.templates.forecasts) || 0) + ' 行软预测（超过演示上限的部分跳过并告警）。'),
        h('li', null, '企业需求：读取 sxg:demands，纳入 agreed / listed 且可映射同单位目录规格的 ' + ((ds.enterpriseDemands && ds.enterpriseDemands.included) || 0) + ' 行软预测，其余 ' + (((ds.enterpriseDemands && ds.enterpriseDemands.skippedStatus) || 0) + ((ds.enterpriseDemands && ds.enterpriseDemands.skippedMapping) || 0)) + ' 行按状态 / 单位映射跳过。'),
        h('li', null, '目录：来源 ' + ((ds.catalog && ds.catalog.source) || '—') + '，商品 ' + ((ds.catalog && ds.catalog.productCount) || 0) + ' 个；行业基线已校准 SKU ' + ((ds.baselines && ds.baselines.calibratedSkus) || 0) + ' 个、未校准 ' + ((ds.baselines && ds.baselines.uncalibratedSkus) || 0) + ' 个（仅观察，不作 MOQ）。'),
        ds.corruptKeys && ds.corruptKeys.length ? h('li', { class: 'cadence-warn-text' }, '坏 JSON 键（已跳过且未改动原数据）：' + ds.corruptKeys.join('、')) : null,
      ),
      h('h3', { class: 'cadence-subtitle' }, '显式假设'),
      h('ul', { class: 'cadence-list' }, ...(preview.assumptions || []).map((text) => h('li', null, text))),
      warningList.length ? h('div', { class: 'cadence-warning-box', 'data-role': 'cadence-warnings' },
        h('strong', null, '本轮告警（' + warningList.length + '）'),
        h('ul', { class: 'cadence-list' }, ...warningList.map((w) => h('li', null, '[' + (w.code || 'WARN') + '] ' + (w.message || '')))),
      ) : h('p', { class: 'cadence-muted' }, '本轮无解析 / 数据源告警。'),
    ),
  );
  return card(
    '输入摘要',
    '引擎 CadenceQuota v1 · 影子模式 · 只读业务数据',
    h('div', { class: 'cadence-chip-row' },
      chip('真实订单行（硬承诺）', counts.realOrders || 0, 'cadence-count-orders'),
      chip('计划预测（软）', counts.planForecasts || 0, 'cadence-count-plans'),
      chip('清单预测（软）', counts.templateForecasts || 0, 'cadence-count-templates'),
      chip('企业需求（软）', counts.enterpriseForecasts || 0, 'cadence-count-enterprise'),
      chip('演示预测（软）', counts.demoForecasts || 0, 'cadence-count-demo'),
      chip('硬承诺 / 软需求', (counts.committed || 0) + ' / ' + (counts.soft || 0), 'cadence-count-commit'),
    ),
    h('div', { class: 'cadence-kv-grid' },
      kv('算法 / 模式', 'CadenceQuota v1（v' + (sum.engineVersion || '1.0.0') + '） · shadow 影子模式'),
      kv('计划版本', h('code', { class: 'cadence-code', 'data-role': 'cadence-plan-id' }, plan.cadencePlan.planId)),
      kv('时间窗口', 'asOf ' + fmtDateTime(plan.cadencePlan.asOfMs) + ' · ' + sum.horizonSlots + ' 槽 × ' + sum.slotDays + ' 天 · 每 ' + sum.periodSlots + ' 槽一个配额周期'),
      kv('覆盖规模', (sum.skuCount || 0) + ' 个 SKU · ' + (sum.categoryCount || 0) + ' 个品类 · 共 ' + (sum.demandCount || 0) + ' 条需求（真实派生 ' + (sum.realDemandCount || 0) + ' + 演示 ' + (sum.demoForecastCount || 0) + '）'),
      kv('容量来源', 'demo-assumption 演示假设 · 每 SKU 每槽 ' + sum.capacityPerSlot + ' 个基本单位（可在上方调整）'),
      kv('配额 / 合批策略', (sum.quotaRule === 'weighted' ? '按渠道权重' : '渠道等额') + ' + 最大余数整数化 · 结转上限 ' + sum.carryoverMax + ' 期 · 合批前瞻 C=' + sum.maxBatchLookahead + ' · 冻结 ' + sum.freezeSlots + ' 槽'),
    ),
    details,
  );
}

function metricCard(label, valueText, options = {}) {
  const metricKey = options.metricKey || '';
  return h(
    'article',
    { class: 'cadence-metric' + (options.featured ? ' cadence-metric--featured' : ''), 'data-role': 'cadence-metric-card', 'data-metric-card': metricKey },
    h('div', { class: 'cadence-metric__label' }, label),
    h('div', { class: 'cadence-metric__main' },
      h('strong', { class: 'cadence-metric__value', 'data-metric': metricKey || undefined }, valueText),
      options.badge ? h('span', { class: 'cadence-badge cadence-badge--soft' }, options.badge) : null,
    ),
    options.before !== undefined ? h('div', { class: 'cadence-metric__before' }, options.before) : null,
    options.note ? h('p', { class: 'cadence-metric__note' }, options.note) : null,
  );
}

function renderMetrics(plan) {
  const m = plan.metrics;
  const bc = m.baselineComparison || {};
  const base = bc.baseline || {};
  const after = bc.cadence || {};
  const hasRelease = m.releaseCount > 0;
  const metrics = [
    metricCard('峰均比（平滑前 → 平滑后）', fmtRatio(m.peakToMean), {
      metricKey: 'peakToMean', featured: true,
      before: h('span', null, '全塞首槽基线 ', h('strong', { 'data-metric': 'baselinePeakToMean' }, fmtRatio(m.baselinePeakToMean)), ' → 逐槽建议 ', h('strong', { 'data-metric': 'cadencePeakToMeanMirror' }, fmtRatio(after.peakToMean))),
      note: m.peakToMean === null ? '当前没有 planned 释放量，峰均比无定义。基线 = 同批已计划释放量全部塞入首槽（仅算术对照）。' : (m.baselinePeakToMean !== null ? '同一批已计划释放量：基线峰均比 ' + fmtRatio(m.baselinePeakToMean) + '，平滑后 ' + fmtRatio(m.peakToMean) + '；仅算术对照，不代表真实业务收益。' : '按每槽 planned 释放量计算；无释放或均值为 0 时不适用。'),
    }),
    metricCard('周期 CV（平滑后）', fmtRatio(m.periodCV, 3), {
      metricKey: 'periodCV',
      before: h('span', null, '平滑前基线 CV ', h('strong', { 'data-metric': 'baselinePeriodCV' }, fmtRatio(m.baselinePeriodCV, 3))),
      note: m.periodCV === null ? '释放序列均值 μ=0，CV 无定义 → 不报假 0。' : '总体标准差 σ_pop / 均值 μ；基线 = 同批 planned 释放量全塞首槽的 CV。',
    }),
    metricCard('硬承诺满足率（计划口径）', fmtPct(m.committedFillRate), {
      metricKey: 'committedFillRate',
      before: h('span', null, '已计划满足 ', h('strong', null, fmtInt(m.committedFulfilled)), ' / ', h('strong', null, fmtInt(m.committedTotal)), ' 单位'),
      note: m.committedFillRate === null ? '当前没有可计量的硬承诺（真实 paid / shipped / done 未退款订单行）→ 不适用；不是 0%。' : '仅表示影子计划中安排了槽位的比例，模拟口径，不等于真实交付 / 送达；单位不匹配硬承诺另见 backlog。',
    }),
    metricCard('积压 / 欠单', fmtInt(m.backlogQty), {
      metricKey: 'backlogQty',
      before: h('span', null, '硬承诺 ', h('strong', null, fmtInt(m.committedBacklogQty || 0)), ' · 软需求 ', h('strong', null, fmtInt(m.softBacklogQty || 0))),
      note: m.backlogQty > 0 ? '全部剩余量逐条进入 backlog / exceptions，含原因码，不静默丢弃。' : '当前没有未满足需求；后续容量 / 配额 / 最小批量等不可行时会显式列入 backlog。',
    }),
    metricCard('合批率（按量）', fmtPct(m.mergeRate), {
      metricKey: 'mergeRate',
      before: h('span', null, '释放建议 ', h('strong', { 'data-metric': 'releaseCount' }, fmtInt(m.releaseCount)), ' 行 · 合批行 ', h('strong', null, fmtInt(m.mergedReleaseCount || 0))),
      note: m.mergeRate === null ? '当前没有 planned 释放建议 → 不适用。' : 'sourceDemandIds ≥ 2 的释放建议数量 / planned 释放总量；合批率越高不一定越好，需与延迟 / 峰值一起看。',
    }),
    metricCard('公平指数 · Jain', fmtRatio(m.jainFairness, 3), {
      metricKey: 'jainFairness',
      before: h('span', null, '按买家满足率 x=已满足/请求；n=' + (m.jainGroupCount || 0)),
      note: m.jainFairness === null ? '样本不足（少于 2 个可计量买家组或请求量为 0）时不计算，显示不适用。' : 'J=(Σx)²/(nΣx²)，越接近 1 越均衡；范围 [1/n, 1]，仅反映影子计划的分配结果。',
    }),
    metricCard('批量低于校准基线占比', fmtPct(m.belowBaselineRatio), {
      metricKey: 'belowBaselineRatio',
      before: h('span', null, '仅校准且单位一致的 SKU · 参与量 ' + fmtInt(m.calibratedReleaseQty || 0)),
      note: m.belowBaselineRatio === null ? '当前没有已校准且单位一致的商品释放量（或未校准 / 无释放）→ 不适用；未校准商品不参与、不处罚。' : '行业基线只是公开观察信号，不是违规认定或 MOQ；系统建议批次归 origin=cadence-engine，与商家拆批监督分开。',
    }),
    metricCard('槽位平均利用率 / 延迟', fmtPct(m.avgSlotUtilization), {
      metricKey: 'avgSlotUtilization',
      before: h('span', null, '平均延迟 ', h('strong', { 'data-metric': 'avgDelaySlots' }, m.avgDelaySlots === null ? NA : fmtRatio(m.avgDelaySlots, 2) + ' 槽'), ' · 最大延迟 ', h('strong', { 'data-metric': 'maxDelaySlots' }, m.maxDelaySlots === null ? NA : String(m.maxDelaySlots) + ' 槽')),
      note: '利用率为各槽投入量 / 净可用投入容量；延迟相对 dueSlot（缺省 earliestSlot）按已计划数量加权，无 planned 释放时返回不适用。',
    }),
  ];
  return h(
    'section',
    { class: 'cadence-metrics', 'data-role': 'cadence-metrics', 'aria-label': '节拍指标卡' },
    ...metrics,
    h('p', { class: 'cadence-metric-footnote' }, '指标均为 CadenceQuota v1 影子计划内的算术结果（planned 释放序列）；未做历史回放 / A-B，不代表真实产能、履约或降本收益。null 一律显示「—/不适用」。'),
  );
}

function tableWrap(headers, rows, options = {}) {
  return h(
    'div',
    { class: 'cadence-table-wrap' + (options.scroll ? ' cadence-table-wrap--scroll' : ''), 'data-role': options.role || undefined },
    h(
      'table',
      { class: 'cadence-table' + (options.empty ? ' cadence-table--empty' : '') },
      h('thead', null, h('tr', null, ...headers.map((head) => h('th', { scope: 'col' }, head)))),
      h('tbody', null, ...rows),
    ),
  );
}

function renderSlots(plan) {
  const rows = plan.cycleSlots.map((slot) => h(
    'tr',
    { 'data-role': 'cadence-slot-row', 'data-slot-index': slot.index },
    h('td', null, h('strong', null, '第 ' + (slot.index + 1) + ' 槽'), h('div', { class: 'cadence-sub' }, slot.slotId)),
    h('td', { class: 'cadence-nowrap' }, fmtSlotRange(slot.startMs, slot.endMs)),
    h('td', { class: 'cadence-num' }, fmtInt(slot.capacity)),
    h('td', { class: 'cadence-num' }, fmtInt(slot.allocated), h('div', { class: 'cadence-sub' }, '好品 ' + fmtInt(slot.allocatedGood))),
    h('td', { class: 'cadence-num' }, fmtPct(slot.utilization)),
    h('td', null, h('span', { class: 'cadence-badge ' + (slot.frozen ? 'cadence-badge--locked' : 'cadence-badge--open') }, slot.frozen ? '冻结' : '开放')),
  ));
  return card(
    '周期槽表',
    '容量 = 扣除安全库存并叠加首槽在库后的净可用投入量（演示假设）',
    tableWrap(['槽', '时间区间', '容量（投入单位）', '已分配（投入）', '利用率', '状态'], rows, { role: 'cadence-slots' }),
  );
}

function renderReleases(preview) {
  const plan = preview.plan;
  const hasRows = plan.releaseOrders.length > 0;
  const rows = plan.releaseOrders.map((r) => {
    const label = skuLabelOf(preview, r.productId, r.specId);
    const mergedText = r.batchCount > 1
      ? '合批 ×' + r.batchCount + '（槽 ' + (r.mergedSlots || []).map((i) => i + 1).join('、') + '）'
      : '单槽批次（' + r.batchCount + '）';
    const reasonText = (r.reasons || []).length
      ? r.reasons.map((code) => RELEASE_REASON_LABELS[code] || code).join('；')
      : '—';
    return h(
      'tr',
      { 'data-role': 'cadence-release-row', 'data-slot': r.slotId, 'data-origin': r.origin },
      h('td', { class: 'cadence-nowrap' }, '第 ' + (r.slotIndex + 1) + ' 槽', h('div', { class: 'cadence-sub' }, r.slotId)),
      h('td', null,
        h('div', { class: 'cadence-product-title' }, label.title),
        h('div', { class: 'cadence-sub' }, '规格：' + label.spec + ' · ' + r.productId + '/' + (r.specId || '—')),
      ),
      h('td', { class: 'cadence-num cadence-nowrap' }, h('strong', null, fmtInt(r.qty) + ' ' + r.unit), r.yieldRate !== 1 ? h('div', { class: 'cadence-sub' }, '投入 ' + fmtInt(r.inputQty)) : null),
      h('td', null, r.sourceDemandCount + ' 条来源', h('div', { class: 'cadence-sub' }, 'sourceDemandIds')),
      h('td', null, mergedText),
      h('td', null, h('span', { class: 'cadence-badge ' + (r.status === 'planned' ? 'cadence-badge--planned' : 'cadence-badge--held') }, r.status === 'planned' ? '建议释放' : '暂缓 held'), h('div', { class: 'cadence-sub' }, 'origin：' + r.origin)),
      h('td', null, reasonText, h('div', { class: 'cadence-sub' }, '最小批量 ' + r.minBatchQty + ' · ' + r.unit)),
    );
  });
  if (!rows.length) rows.push(emptyRow(7, '暂无释放建议：当前没有可排入的需求，或全部需求因单位 / 预算 / 冻结 / 容量 / 最小批量等原因进入 backlog。'));
  return card(
    '释放建议（releaseOrders）',
    '共 ' + plan.releaseOrders.length + ' 行 · 均为建议，不创建订单 / 批次 / 扣款；冻结不可执行',
    tableWrap(['槽', '商品规格', '数量', '来源需求', '合批', '状态 / 原因', '最小批量'], rows, { role: 'cadence-releases', scroll: true, empty: !hasRows }),
  );
}

function renderBacklogAndExceptions(preview) {
  const plan = preview.plan;
  const backlogEmpty = plan.backlog.length === 0;
  const exceptionsEmpty = plan.exceptions.length === 0;
  const backlogRows = plan.backlog.map((b) => h(
    'tr',
    { 'data-role': 'cadence-backlog-row', 'data-demand': b.demandId, 'data-reason': b.reasonCode },
    h('td', null, h('code', { class: 'cadence-code' }, b.demandId), h('div', { class: 'cadence-sub' }, (b.source || '—') + (b.sourceRef ? ' · ' + b.sourceRef : ''))),
    h('td', null, h('span', { class: 'cadence-badge ' + (b.committed ? 'cadence-badge--hard' : 'cadence-badge--soft') }, b.committed ? '硬承诺' : '软需求'), b.slaRisk === 'high' ? h('div', { class: 'cadence-sub cadence-warn-text' }, '需优先处理') : null),
    h('td', { class: 'cadence-num cadence-nowrap' }, fmtInt(b.remainingQty) + ' ' + (b.unit || '')),
    h('td', null, h('span', { class: 'cadence-reason' }, REASON_LABELS[b.reasonCode] || b.reasonLabel || b.reasonCode), h('div', { class: 'cadence-sub' }, b.reasonCode)),
    h('td', null, b.earliestFeasibleSlot === null || b.earliestFeasibleSlot === undefined ? '—' : '第 ' + (b.earliestFeasibleSlot + 1) + ' 槽', h('div', { class: 'cadence-sub' }, b.waitSlots !== null && b.waitSlots !== undefined ? '等待 ' + b.waitSlots + ' 槽' : '无可用槽')),
  ));
  if (!backlogRows.length) backlogRows.push(emptyRow(5, '无积压 / 欠单：当前有效需求均已进入 planned 释放建议（或没有需求）。'));
  const excRows = plan.exceptions.map((e) => h(
    'tr',
    { 'data-role': 'cadence-exception-row', 'data-code': e.code },
    h('td', null, h('span', { class: 'cadence-badge ' + (e.severity === 'error' ? 'cadence-badge--error' : e.severity === 'info' ? 'cadence-badge--soft' : 'cadence-badge--warning') }, SEVERITY_LABELS[e.severity] || e.severity || '提示')),
    h('td', null, h('code', { class: 'cadence-code' }, e.code || '—')),
    h('td', null, h('code', { class: 'cadence-code cadence-code--wrap' }, e.refId || '—')),
    h('td', null, e.message || ''),
  ));
  if (!excRows.length) excRows.push(emptyRow(4, '无异常：单位、预算、产能、配额与最小批量检查均未产生待处理例外。'));
  return h(
    'div',
    { class: 'cadence-two-col' },
    card('积压 / 欠单（backlog）', '共 ' + plan.backlog.length + ' 行 · 保守缺口，不静默丢弃', tableWrap(['需求 / 来源', '类型', '剩余数量', '原因（中文）', '最早可行槽'], backlogRows, { role: 'cadence-backlog', scroll: true, empty: backlogEmpty })),
    card('异常与告警（exceptions）', '共 ' + plan.exceptions.length + ' 行 · 含解析告警、单位 / 预算 / 小批豁免等', tableWrap(['级别', '代码', '引用', '说明'], excRows, { role: 'cadence-exceptions', scroll: true, empty: exceptionsEmpty })),
  );
}

function renderQuotas(plan) {
  const hasQuotaRows = plan.quotas.length > 0;
  const rows = plan.quotas.map((q) => {
    const tokensText = q.slotTokens.map((t) => 'S' + (t.slotIndex + 1) + ' ' + t.usedQty + '/' + t.allowedQty + (t.carryInQty ? ' (+结转' + t.carryInQty + ')' : '')).join(' · ');
    return h(
      'tr',
      { 'data-role': 'cadence-quota-row', 'data-quota': q.quotaId },
      h('td', null, q.periodId, h('div', { class: 'cadence-sub' }, '槽 ' + (q.periodStartSlot + 1) + '–' + (q.periodEndSlot + 1))),
      h('td', null, q.channel),
      h('td', null, q.productId + '/' + (q.specId || '—')),
      h('td', { class: 'cadence-num' }, fmtInt(q.baseLimitQty)),
      h('td', { class: 'cadence-num' }, fmtInt(q.carryInQty)),
      h('td', { class: 'cadence-num' }, fmtInt(q.limitQty)),
      h('td', { class: 'cadence-num' }, fmtInt(q.usedQty), h('div', { class: 'cadence-sub' }, '预留 ' + fmtInt(q.reservedQty) + ' · 结转已用 ' + fmtInt(q.carryUsedQty))),
      h('td', { class: 'cadence-num' }, fmtInt(q.carryOutQty), q.carryOutQty > 0 ? h('div', { class: 'cadence-sub' }, '摊至后续槽') : null),
      h('td', { class: 'cadence-sub cadence-token-cell', title: tokensText }, tokensText),
    );
  });
  if (!rows.length) rows.push(emptyRow(9, '暂无配额行。'));
  return h(
    'details',
    { class: 'card cadence-details cadence-quota-details', 'data-role': 'cadence-quotas-details' },
    h('summary', null, '周期配额与令牌（quotas） · ' + plan.quotas.length + ' 行'),
    h('p', { class: 'cadence-muted' }, '每个 SKU × 品类配额周期 × 渠道一行：基础配额按渠道等额 / 权重 + 最大余数整数化，至少保底 1 单位；基础令牌按累计 floor(limit × j / slots) 守恒；未用基础配额最多向后续 3 个周期摊分（结转入/出与每槽用量如下）。'),
    tableWrap(['周期', '渠道', '商品 / 规格', '基础配额', '结转入', '限额', '已用（含预留）', '结转出', '每槽令牌 已用/允许'], rows, { role: 'cadence-quotas', scroll: true, empty: !hasQuotaRows }),
  );
}

function renderTrace(plan, preview) {
  const hasTraceRows = plan.trace.length > 0;
  const traceRows = plan.trace.map((t) => {
    const label = skuLabelOf(preview, t.productId, t.specId);
    const moved = t.rule === 'batch-merge' ? '（原槽 ' + (t.originalSlotIndex + 1) + '）' : '';
    return h(
      'tr',
      { 'data-role': 'cadence-trace-row' },
      h('td', null, '第 ' + (t.slotIndex + 1) + ' 槽'),
      h('td', null, h('code', { class: 'cadence-code cadence-code--wrap' }, t.demandId), h('div', { class: 'cadence-sub' }, label.title + ' · ' + label.spec)),
      h('td', { class: 'cadence-num cadence-nowrap' }, fmtInt(t.qty) + ' ' + t.unit),
      h('td', null, (RULE_LABELS[t.rule] || t.rule) + moved, h('div', { class: 'cadence-sub' }, '来源 ' + ((t.inputsUsed && t.inputsUsed.source) || '—') + (t.inputsUsed && t.inputsUsed.carry ? ' · 使用结转令牌' : '') + ' · 延迟 ' + t.delaySlots + ' 槽')),
    );
  });
  if (!traceRows.length) traceRows.push(emptyRow(4, '暂无 trace：没有已计划释放分配。'));
  return h(
    'details',
    { class: 'card cadence-details cadence-trace-details', 'data-role': 'cadence-trace' },
    h('summary', null, '决策追溯（trace）与算法说明 · ' + plan.trace.length + ' 条分配'),
    h('div', { class: 'cadence-explain' },
      h('p', null, h('strong', null, '流程：'), '① 需求分层（已付 / 已确认硬承诺 vs 软预测 / 可让渡弹性）→ ② 品类节律槽与 ATP 净可用 → ③ 渠道配额（等额 / 权重 + 最大余数，保底 1，令牌累计 floor 守恒，结转 ≤3 期摊到后续槽）→ ④ 硬承诺最早可行槽优先 → ⑤ 软需求低负载可行槽分配 → ⑥ 结转令牌补足 → ⑦ 同 SKU 同配额周期有界合批（前瞻 C≤6，仅可让渡软需求移动）→ ⑧ 最小批量收尾与指标对照。'),
      h('p', null, h('strong', null, '目标与边界：'), '合批目标按「延迟槽数最小 → 峰值最小 → 批量接近参考批量 max(最小批量, 需求均值)」字典序比较；硬承诺不越窗、不被软预测或令牌挤出，低于最小批量时保留 planned 并注明硬承诺小批豁免；软需求不足最小批量回 backlog(min-batch)。有界束搜索宽度 24、深度 ≤8、状态评估上限 2500，启发式非全局最优。'),
      h('p', null, h('strong', null, '良品率：'), 'yieldRate 仅放大投入量（投入 = ceil(好品需求 / yieldRate)）并据此校验容量；输出释放量与欠单均为好品需求，损耗不记作用户欠单。'),
      h('p', null, h('strong', null, '复杂度：'), '典型 O(N log N + N·K·R + S·T·C²)，另加有界合批搜索常数上限；T≤52，API 演示默认 8 槽 / 6 个演示 SKU。'),
      h('p', { class: 'cadence-muted' }, '发布建议使用 origin=cadence-engine，便于后续生产 / 拆批监督区分系统建议与商家自建批次；本版不执行下单或生产写入。'),
    ),
    tableWrap(['槽', '需求 / 商品', '数量', '规则与输入'], traceRows, { role: 'cadence-trace-table', scroll: true, empty: !hasTraceRows }),
  );
}

function renderError(message) {
  return h(
    'section',
    { class: 'card cadence-error', 'data-role': 'cadence-error', role: 'alert' },
    h('h2', { class: 'section__title' }, '影子预览暂不可用'),
    h('p', null, message || '构造输入或计算计划时发生异常。'),
    h('p', { class: 'cadence-muted' }, '页面不会写入任何业务数据；可调整参数后点击「刷新预览」重试。'),
  );
}

function renderApprovalCard(approval) {
  const items = Array.isArray(approval.items) ? approval.items : [];
  const totalQty = items.reduce((acc, item) => acc + Number(item.qty || 0), 0);
  const status = String(approval.status || 'pending');
  const statusLabel = APPROVAL_STATUS_LABELS[status] || status;
  const handoff = approval.handoff;
  const badgeClass = status === 'approved' ? 'cadence-badge--planned' : status === 'rejected' ? 'cadence-badge--error' : status === 'revoked' ? 'cadence-badge--soft' : 'cadence-badge--locked';
  const lines = Array.isArray(handoff && handoff.lines) ? handoff.lines : [];
  const listPreview = lines.slice(0, 8).map((line) => h('li', null,
    h('code', { class: 'cadence-code' }, line.releaseId || '—'), ' · ',
    (line.productId || '—') + '/' + (line.specId || '—') + ' · 槽 ' + (Number.isInteger(line.slotIndex) ? '第 ' + (line.slotIndex + 1) + ' 槽' : (line.slotId || '—')) + ' · ' + fmtInt(line.qty) + ' ' + (line.unit || '') + ' · origin=' + (line.origin || 'cadence-engine'),
  ));
  return h(
    'article',
    { class: 'cadence-approval', 'data-role': 'cadence-approval-row', 'data-approval-id': approval.id, 'data-status': status },
    h('div', { class: 'cadence-approval__head' },
      h('div', { class: 'cadence-approval__id' }, h('code', { class: 'cadence-code', 'data-role': 'cadence-approval-id' }, approval.id)),
      h('span', { class: 'cadence-badge ' + badgeClass, 'data-role': 'cadence-approval-status-label' }, statusLabel),
    ),
    h('div', { class: 'cadence-approval__meta' },
      '提交 ' + fmtDateTime(approval.submittedAt) + ' · ' + items.length + ' 条 planned 释放建议 · ' + fmtInt(totalQty) + ' 单位 · 版本 ' + (approval.version || '—') + ' · plan ' + (approval.planId || '—') + ' · mode=' + (approval.mode || 'shadow'),
    ),
    status === 'approved' ? h('div', { class: 'cadence-approval__notice', 'data-role': 'cadence-approval-notice', role: 'note', 'aria-label': '已批准建议·仍需生产端人工排产，不自动执行' },
      h('strong', null, '已批准建议 · 仍需生产端人工排产，不自动执行'),
      h('div', { class: 'cadence-sub' }, '仅记录批准建议与 handoff 摘要，未创建订单 / 批次、未扣款、未改写计划或生产数据。'),
      handoff ? h('div', { class: 'cadence-sub', 'data-role': 'cadence-approval-handoff' },
        'handoff 摘要：' + (handoff.itemCount || items.length) + ' 行 · ' + fmtInt(handoff.totalQty || totalQty) + ' 单位 · origin=' + (handoff.origin || 'cadence-engine') + ' · autoExecute=' + String(Boolean(handoff.autoExecute)),
      ) : null,
      lines.length ? h('details', { class: 'cadence-approval__handoff-details', 'data-role': 'cadence-approval-handoff-details' },
        h('summary', null, '查看 handoff 行（SKU / 槽 / 数量 / origin cadence-engine）'),
        h('ul', { class: 'cadence-list cadence-approval__lines' }, ...listPreview, lines.length > 8 ? h('li', { class: 'cadence-muted' }, '…其余 ' + (lines.length - 8) + ' 行见完整审批记录') : null),
      ) : null,
    ) : null,
    status === 'rejected' ? h('div', { class: 'cadence-approval__reject', 'data-role': 'cadence-approval-reason' },
      h('strong', null, '已驳回（仅记录）'),
      h('div', { class: 'cadence-sub' }, '驳回原因：' + (approval.reason || approval.decisionNote || '—') + ' · 未改动任何业务数据。'),
    ) : null,
    status === 'revoked' ? h('div', { class: 'cadence-approval__reject', 'data-role': 'cadence-approval-reason' },
      h('strong', null, '已撤销批准（仅记录）'),
      h('div', { class: 'cadence-sub' }, (approval.revokeNote || '平台演示撤销批准（仅记录）') + ' · 未改动任何业务数据。'),
    ) : null,
    status === 'pending' ? h('div', { class: 'cadence-sub' }, '提交说明：' + (approval.note || '建议不代表已排产') + '；等待平台演示审核。') : null,
    h('div', { class: 'cadence-approval__actions' },
      status === 'pending' ? h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'approve-approval', 'data-id': approval.id, 'data-role': 'cadence-approve-approval' }, '平台模拟审核通过') : null,
      status === 'pending' ? h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'reject-approval', 'data-id': approval.id, 'data-role': 'cadence-reject-approval' }, '驳回') : null,
      status === 'approved' ? h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'revoke-approval', 'data-id': approval.id, 'data-role': 'cadence-revoke-approval' }, '撤销批准（演示，仅记录）') : null,
    ),
  );
}

export function render() {
  ensureStyle();
  const field = (id, label, param, value, min, max, step) => h(
    'label',
    { class: 'cadence-field', for: id },
    h('span', { class: 'cadence-field__label' }, label),
    h('input', {
      id, class: 'input cadence-field__input', type: 'number', inputmode: 'numeric',
      'data-param': param, min: String(min), max: String(max), step: String(step), value: String(value),
    }),
    h('span', { class: 'cadence-field__hint' }, min + '–' + max),
  );
  return h(
    'div',
    { class: 'page__content cadence-page', 'data-role': 'cadence-page', 'data-state': 'loading' },
    h(
      'section',
      { class: 'cadence-hero' },
      h('div', { class: 'cadence-hero__eyebrow' }, '运筹节拍 · 影子计划'),
      h('h1', { class: 'cadence-hero__title' }, '运筹节拍 · 影子计划'),
      h('p', { class: 'cadence-banner', 'data-role': 'cadence-banner', role: 'note' },
        '运筹节拍引擎 CadenceQuota v1 · 影子模式：仅生成排产/释放建议，不自动改订单、不扣款、不延迟已付款/已确认承诺；容量为演示假设'),
      h('p', { class: 'cadence-hero__hint' }, '把「承诺 / 预测 / 可让渡」分开，用配额令牌 + 低负载选槽 + 同 SKU 有界合批，把随机需求排成更平稳的建议节拍。页面数字均为模型内算术结果，不代表真实产能或真实业务收益。'),
    ),
    h(
      'section',
      { class: 'card cadence-controls', 'aria-labelledby': 'cadence-controls-title' },
      h('div', { class: 'section__head cadence-card__head' },
        h('h2', { id: 'cadence-controls-title', class: 'section__title' }, '演示参数'),
        h('span', { class: 'cadence-muted cadence-card__hint' }, '只影响影子预览；不写业务数据'),
      ),
      h('div', { class: 'cadence-controls__grid', 'data-role': 'cadence-controls' },
        field('cadence-horizon', '槽数（horizon）', 'horizonSlots', 8, 4, 12, 1),
        field('cadence-capacity', '每槽演示容量（每 SKU）', 'capacityPerSlot', 32, 8, 128, 4),
        field('cadence-carry', '结转上限（期）', 'carryoverMax', 3, 0, 3, 1),
        field('cadence-days', '每槽天数', 'slotDays', 1, 1, 14, 1),
      ),
      h('div', { class: 'cadence-actions' },
        h('button', { type: 'button', class: 'btn btn--md btn--primary', 'data-action': 'refresh', 'data-role': 'cadence-refresh' }, '刷新预览'),
        h('button', { type: 'button', class: 'btn btn--md btn--secondary', 'data-action': 'lock', 'data-role': 'cadence-lock' }, '锁定本版建议（仅记录，不下单）'),
        h('button', { type: 'button', class: 'btn btn--md btn--secondary', 'data-action': 'submit-approval', 'data-role': 'cadence-submit-approval' }, '提交生产审批（演示）'),
        h('span', { class: 'cadence-status', 'data-role': 'cadence-status', role: 'status', 'aria-live': 'polite' }, '正在准备影子预览…'),
      ),
      h('p', { class: 'cadence-muted cadence-last-lock', 'data-role': 'cadence-last-lock' }, '尚未锁定任何建议版本。'),
      h('p', { class: 'cadence-muted cadence-control-note' }, '修改参数后自动重新计算（也可点「刷新预览」）。「锁定本版建议」只把当前计划存档到本地 sxg:cadence:last，不创建订单、不扣款、不改订单 / 计划 / 库存 / 生产批次。'),
    ),
    h('div', { 'data-role': 'cadence-body' },
      h('section', { class: 'card cadence-loading' }, h('div', { class: 'skeleton skeleton--row' }), h('p', { class: 'cadence-muted' }, '正在生成影子节拍建议…')),
    ),
    h(
      'section',
      { class: 'card cadence-approval-gate', 'data-role': 'cadence-approval-gate', 'aria-labelledby': 'cadence-approval-title' },
      h('div', { class: 'section__head cadence-card__head' },
        h('h2', { id: 'cadence-approval-title', class: 'section__title' }, '生产审批门（演示）'),
        h('span', { class: 'cadence-muted cadence-card__hint' }, '影子建议 · 仅记录审批，不自动执行'),
      ),
      h('p', { class: 'cadence-muted cadence-approval__intro' },
        '提交只把当前影子计划的 planned 释放建议快照为待审记录；平台演示审核通过/驳回只记录结果、原因与审计。',
        h('strong', null, ' 已批准建议 · 仍需生产端人工排产，不自动执行'),
        '；不会创建订单/批次、不扣款、不改写计划或生产数据（审批记录仅写 sxg:cadence:approvals）。'),
      h('div', { class: 'cadence-approval-toolbar' },
        h('span', { class: 'cadence-badge cadence-badge--soft' }, '平台演示审核 actor：role=platform'),
        h('span', { class: 'cadence-status', 'data-role': 'cadence-approval-status', role: 'status', 'aria-live': 'polite' }, '尚未加载审批记录'),
      ),
      h('div', { class: 'cadence-approval-list', 'data-role': 'cadence-approvals' },
        h('p', { class: 'cadence-muted' }, '正在读取审批记录…'),
      ),
    ),
  );
}

export function mount(el, params, ctx) {
  ensureStyle();
  let disposed = false;
  let preview = null;
  const root = el.querySelector('[data-role="cadence-page"]') || el;
  const body = qs('[data-role="cadence-body"]', el);
  const controls = qs('[data-role="cadence-controls"]', el);
  const statusEl = qs('[data-role="cadence-status"]', el);
  const lastLockEl = qs('[data-role="cadence-last-lock"]', el);
  const approvalsHost = qs('[data-role="cadence-approvals"]', el);
  const approvalStatusEl = qs('[data-role="cadence-approval-status"]', el);
  const toastApi = (ctx && ctx.toast) || toast;
  const modalApi = (ctx && ctx.modal) || modal;
  let approvalsCache = [];
  const platformActor = { ...CADENCE_PLATFORM_DEMO_ACTOR };

  const readParams = () => {
    const get = (param, min, max, fallback) => {
      const input = controls ? controls.querySelector('[data-param="' + param + '"]') : null;
      const raw = input ? Number(input.value) : NaN;
      const value = Math.max(min, Math.min(max, Number.isFinite(raw) ? Math.trunc(raw) : fallback));
      if (input && Number(input.value) !== value) input.value = String(value);
      return value;
    };
    return {
      horizonSlots: get('horizonSlots', 4, 12, 8),
      capacityPerSlot: get('capacityPerSlot', 8, 128, 32),
      carryoverMax: get('carryoverMax', 0, 3, 3),
      slotDays: get('slotDays', 1, 14, 1),
    };
  };

  const updateLastLock = (text) => {
    if (lastLockEl) lastLockEl.textContent = text;
  };
  const loadLastLock = () => {
    try {
      const stored = getCadenceSnapshot();
      if (stored && stored.ok && stored.data) {
        const d = stored.data;
        updateLastLock('上次锁定：' + fmtDateTime(d.savedAt) + ' · 计划 ' + (d.planId || '—') + '（仅本地存档 sxg:cadence:last，不影响订单）');
      }
    } catch (error) { /* 存档损坏 / 存储不可用不阻塞看板 */ }
  };

  const refresh = () => {
    if (disposed) return null;
    const p = readParams();
    statusEl.textContent = '正在计算影子计划…';
    let result = null;
    try {
      result = getCadencePreview({ now: Date.now(), horizonSlots: p.horizonSlots, slotDays: p.slotDays, overrides: p });
    } catch (error) {
      result = { ok: false, error: { code: 'PREVIEW_EXCEPTION', message: String((error && error.message) || error) } };
    }
    if (disposed) return null;
    preview = result;
    clear(body);
    if (!result || !result.ok) {
      root.dataset.state = 'error';
      root.dataset.planId = '';
      body.appendChild(renderError(result && result.error && result.error.message));
      statusEl.textContent = '预览失败：' + ((result && result.error && result.error.message) || '未知错误');
      return result;
    }
    const plan = result.plan;
    root.dataset.state = 'ready';
    root.dataset.planId = plan.cadencePlan.planId;
    root.dataset.slotCount = String(plan.cycleSlots.length);
    root.dataset.releaseCount = String(plan.releaseOrders.length);
    root.dataset.backlogCount = String(plan.backlog.length);
    root.dataset.capacityPerSlot = String(p.capacityPerSlot);
    root.dataset.horizonSlots = String(p.horizonSlots);
    const nodes = [
      renderSummary(result),
      renderMetrics(plan),
      renderSlots(plan),
      renderReleases(result),
      renderBacklogAndExceptions(result),
      renderQuotas(plan),
      renderTrace(plan, result),
    ];
    for (const node of nodes) body.appendChild(node);
    statusEl.textContent = '已计算 · ' + plan.cycleSlots.length + ' 槽 / ' + plan.releaseOrders.length + ' 条释放建议 / ' + plan.backlog.length + ' 条积压 · ' + plan.cadencePlan.planId;
    return result;
  };

  const lockSnapshot = () => {
    if (!preview || !preview.ok) {
      toastApi.error('当前没有可锁定的预览，请先刷新预览');
      return;
    }
    const savedAt = Date.now();
    let result = null;
    try {
      result = saveCadenceSnapshot({ preview, now: savedAt });
    } catch (error) {
      result = { ok: false, error: { code: 'SAVE_EXCEPTION', message: String((error && error.message) || error) } };
    }
    if (disposed) return;
    if (!result || !result.ok) {
      toastApi.error((result && result.error && result.error.message) || '锁定本版建议失败（未影响任何业务数据）');
      return;
    }
    const d = result.data;
    root.dataset.lastSnapshotId = d.snapshotId;
    root.dataset.lastSnapshotAt = d.savedAtIso;
    updateLastLock('上次锁定：' + fmtDateTime(d.savedAt) + ' · 计划 ' + d.planId + '（仅本地存档 sxg:cadence:last，不影响订单）');
    toastApi.success('已锁定本版建议（仅记录，不下单、不扣款、不影响订单 / 计划 / 库存）');
  };

  const refreshApprovals = () => {
    if (disposed || !approvalsHost) return;
    let result = null;
    try { result = getCadenceApprovals(); } catch (error) {
      result = { ok: false, error: { code: 'APPROVALS_EXCEPTION', message: String((error && error.message) || error) } };
    }
    if (disposed) return;
    clear(approvalsHost);
    if (!result || !result.ok) {
      approvalsCache = [];
      root.dataset.approvalCount = '0';
      if (approvalStatusEl) approvalStatusEl.textContent = '读取审批记录失败：' + ((result && result.error && result.error.message) || '未知错误');
      approvalsHost.appendChild(h('p', { class: 'cadence-muted cadence-warn-text', role: 'alert' }, (result && result.error && result.error.message) || '读取审批记录失败（未改动原数据）。'));
      return;
    }
    approvalsCache = Array.isArray(result.data.list) ? result.data.list : [];
    root.dataset.approvalCount = String(approvalsCache.length);
    if (approvalStatusEl) approvalStatusEl.textContent = approvalsCache.length ? ('审批记录 ' + approvalsCache.length + ' 条（最新在前）') : '暂无审批记录';
    if (!approvalsCache.length) {
      approvalsHost.appendChild(h('p', { class: 'cadence-muted cadence-approval-empty', 'data-role': 'cadence-approvals-empty' },
        '暂无审批记录：点击「提交生产审批（演示）」提交当前影子计划；审批只记录，不排产、不下单、不扣款。'));
      return;
    }
    for (const approval of approvalsCache) approvalsHost.appendChild(renderApprovalCard(approval));
  };

  const submitApproval = () => {
    if (!preview || !preview.ok) {
      toastApi.error('当前没有可提交的影子计划，请先刷新预览');
      return;
    }
    const plan = preview.plan;
    const cp = plan.cadencePlan;
    let result = null;
    try {
      result = submitCadenceReleaseForApproval({
        input: preview.input, plan, planId: cp.planId, version: cp.version, now: Date.now(),
        actor: { role: 'planner-demo', id: 'cadence-page', name: '影子计划提交人（演示）' },
      });
    } catch (error) {
      result = { ok: false, error: { code: 'SUBMIT_EXCEPTION', message: String((error && error.message) || error) } };
    }
    if (disposed) return;
    if (!result || !result.ok) {
      toastApi.error((result && result.error && result.error.message) || '提交生产审批失败（未改动任何业务数据）');
      return;
    }
    const approval = result.data.approval;
    root.dataset.lastApprovalId = approval.id;
    if (result.data.idempotent) {
      toastApi.info('该版建议已在审批记录中（幂等，未重复提交、不重置审核状态）');
    } else {
      toastApi.success('已提交生产审批（演示）：仅记录，建议不代表已排产，等待平台演示审核');
    }
    refreshApprovals();
  };

  const approveApproval = (id) => {
    let result = null;
    try {
      result = decideCadenceApproval(id, { approve: true, actor: platformActor, note: '平台演示审核通过（仅记录，不执行排产）', now: Date.now() });
    } catch (error) {
      result = { ok: false, error: { code: 'DECIDE_EXCEPTION', message: String((error && error.message) || error) } };
    }
    if (disposed) return;
    if (!result || !result.ok) {
      toastApi.error((result && result.error && result.error.message) || '审核通过失败');
      return;
    }
    root.dataset.lastApprovedId = id;
    toastApi.success(result.data.idempotent ? '该审批已通过（幂等，未重复写入审计）' : '平台演示审核通过：已批准建议 · 仍需生产端人工排产，不自动执行');
    refreshApprovals();
  };

  const rejectApproval = async (id) => {
    const reasonInput = h('input', {
      id: 'cadence-reject-reason', class: 'input', type: 'text', maxlength: '200', autocomplete: 'off',
      'data-role': 'cadence-reject-reason', placeholder: '请填写驳回原因（必填，最多 200 字）',
    });
    const confirmed = await modalApi.confirm({
      title: '驳回生产审批建议（仅记录）',
      content: h('div', { class: 'cadence-reject-modal' },
        h('p', { class: 'cadence-muted' }, '驳回只记录审核状态与原因，不创建订单/批次、不扣款、不改写任何计划；不影响任何业务数据。'),
        h('label', { class: 'cadence-field__label', for: 'cadence-reject-reason' }, '驳回原因'),
        reasonInput,
      ),
      confirmText: '确认驳回',
      cancelText: '取消',
    });
    if (disposed || !confirmed) return;
    const note = String(reasonInput.value || '').trim();
    if (!note) {
      toastApi.error('驳回必须填写原因，请重新点击「驳回」');
      return;
    }
    let result = null;
    try {
      result = decideCadenceApproval(id, { approve: false, note, actor: platformActor, now: Date.now() });
    } catch (error) {
      result = { ok: false, error: { code: 'DECIDE_EXCEPTION', message: String((error && error.message) || error) } };
    }
    if (disposed) return;
    if (!result || !result.ok) {
      toastApi.error((result && result.error && result.error.message) || '驳回失败');
      return;
    }
    root.dataset.lastRejectedId = id;
    toastApi.info(result.data.idempotent ? '该审批已驳回（幂等，未重复写入审计）' : '已驳回该审批建议（仅记录，不影响任何业务数据）');
    refreshApprovals();
  };

  const revokeApproval = (id) => {
    let result = null;
    try {
      result = revokeCadenceApproval(id, { actor: platformActor, note: '平台演示撤销批准（仅记录，不执行任何业务回滚）', now: Date.now() });
    } catch (error) {
      result = { ok: false, error: { code: 'REVOKE_EXCEPTION', message: String((error && error.message) || error) } };
    }
    if (disposed) return;
    if (!result || !result.ok) {
      toastApi.error((result && result.error && result.error.message) || '撤销批准失败');
      return;
    }
    toastApi.info(result.data.idempotent ? '该审批已撤销（幂等）' : '已撤销批准（仅记录，不影响任何业务数据）');
    refreshApprovals();
  };

  const onClick = async (event) => {
    const target = event.target && event.target.closest ? event.target.closest('[data-action]') : null;
    if (!target || !el.contains(target)) return;
    const action = target.getAttribute('data-action');
    if (action === 'refresh') refresh();
    else if (action === 'lock') lockSnapshot();
    else if (action === 'submit-approval') submitApproval();
    else if (action === 'approve-approval') approveApproval(target.getAttribute('data-id'));
    else if (action === 'reject-approval') await rejectApproval(target.getAttribute('data-id'));
    else if (action === 'revoke-approval') revokeApproval(target.getAttribute('data-id'));
  };
  const onChange = (event) => {
    const target = event.target;
    if (!target || !target.matches || !target.matches('[data-param]')) return;
    refresh();
  };

  el.addEventListener('click', onClick);
  if (controls) controls.addEventListener('change', onChange);
  loadLastLock();
  refreshApprovals();
  refresh();
  return () => {
    disposed = true;
    el.removeEventListener('click', onClick);
    if (controls) controls.removeEventListener('change', onChange);
  };
}

export default { render, mount };
