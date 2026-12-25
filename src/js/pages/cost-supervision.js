/**
 * 平台成本监督 · 演示（#/cost-supervision）
 * ------------------------------------------------------------------
 * 仅演示平台身份可读：页面固定以 PLATFORM_DEMO_ACTOR（u-platform-admin · 演示）调用 api/cost-audit-api.js，
 * 并在页头显著标注「演示平台身份」。商家 / 生产经理的页面与 API 不返回本页任何数据。
 *
 * 展示：
 *   ① 待核验成本凭证（通过 / 驳回 + 备注，真实写库 + 审计 + 刷新 + toast）
 *   ② 已核验 / 已驳回凭证
 *   ③ 成本异常观察（隐形成本估算：虚高 / 虚低，仅平台可见估算值与偏差；不进入结算）
 *   ④ 低于行业批次基线的批次（LOW_BATCH_SUSPECT，仅平台）
 *   ⑤ 疑似拆批（同商品同规格 7 天内多个过低批次，SUSPECTED_SPLIT，仅平台）
 *   ⑥ 完工后成本改动记录（仅档案，不重算已锁定补贴）
 *   ⑦ 已锁定结算一览 + 核验审计流水
 *
 * 契约：render(params, ctx) → HTMLElement；mount(el, params, ctx) → cleanup。
 * 全部为本地演示记账，不代表真实平台权限 / 真实打款。
 */
import { h, qs, clear, on } from '../core/dom.js';
import costAuditApi, { PLATFORM_DEMO_ACTOR } from '../api/cost-audit-api.js';
import toast from '../components/toast.js';

const yuan = (cents) => {
  const n = Number(cents);
  if (!Number.isFinite(n)) return '—';
  const sign = n < 0 ? '-' : '';
  return sign + '¥' + (Math.abs(n) / 100).toFixed(2);
};
const signedYuan = (cents) => {
  const n = Number(cents);
  if (!Number.isFinite(n)) return '—';
  return (n < 0 ? '-¥' : n > 0 ? '+¥' : '¥') + (Math.abs(n) / 100).toFixed(2);
};
const bpText = (bp) => {
  const n = Number(bp);
  if (!Number.isFinite(n)) return '—';
  return (n > 0 ? '+' : '') + (n / 100).toFixed(2) + '%（' + (n > 0 ? '+' : '') + n + 'bp）';
};
const timeText = (ts) => {
  const n = Number(ts);
  if (!n) return '—';
  const d = new Date(n);
  const p = (x) => String(x).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
};
const BATCH_STATUS_LABEL = { queued: '待排产', running: '生产中', done: '已完工', canceled: '已取消' };

const PAGE_CSS = `
.cost-supervision-page .cs-demo-banner { border: 1px solid #d97706; background: #fffbeb; color: #7c2d12; border-radius: 10px; padding: 10px 14px; margin: 10px 0 16px; font-weight: 600; line-height: 1.6; }
.cost-supervision-page .cs-section { margin-bottom: 16px; }
.cost-supervision-page .cs-list { display: grid; gap: 10px; }
.cost-supervision-page .cs-card { border: 1px solid #e5e7eb; border-radius: 10px; padding: 12px; background: #fff; }
.cost-supervision-page .cs-card--pending { border-left: 4px solid #d97706; }
.cost-supervision-page .cs-card--verified { border-left: 4px solid #059669; }
.cost-supervision-page .cs-card--rejected { border-left: 4px solid #dc2626; }
.cost-supervision-page .cs-card--sus { border-left: 4px solid #dc2626; background: #fff7f7; }
.cost-supervision-page .cs-card--low { border-left: 4px solid #7c3aed; background: #faf5ff; }
.cost-supervision-page .cs-card__title { font-weight: 700; margin: 0 0 4px; }
.cost-supervision-page .cs-card__meta { color: #4b5563; font-size: 13px; margin: 2px 0; line-height: 1.6; word-break: break-word; }
.cost-supervision-page .cs-card__actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 10px; }
.cost-supervision-page .cs-card__actions .input { flex: 1 1 240px; }
.cost-supervision-page .cs-tags { display: flex; flex-wrap: wrap; gap: 6px; margin: 4px 0; }
.cost-supervision-page .cs-tag { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 12px; background: #eef2ff; color: #3730a3; font-weight: 600; }
.cost-supervision-page .cs-tag--danger { background: #fee2e2; color: #991b1b; }
.cost-supervision-page .cs-tag--warn { background: #fef3c7; color: #92400e; }
.cost-supervision-page .cs-tag--ok { background: #d1fae5; color: #065f46; }
.cost-supervision-page .cs-tag--muted { background: #f3f4f6; color: #4b5563; }
.cost-supervision-page .cs-overview { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; }
.cost-supervision-page .cs-stat { border: 1px solid #e5e7eb; border-radius: 8px; padding: 8px 10px; background: #f9fafb; }
.cost-supervision-page .cs-stat__label { display: block; font-size: 12px; color: #6b7280; }
.cost-supervision-page .cs-stat__value { display: block; font-size: 18px; font-weight: 700; color: #111827; }
.cost-supervision-page .cs-empty { color: #6b7280; font-size: 13px; padding: 6px 0; }
.cost-supervision-page .cs-limits { font-size: 12px; color: #6b7280; line-height: 1.7; white-space: pre-wrap; }
`;

export function render() {
  return h(
    'div',
    { class: 'page__content cost-supervision-page', 'data-role': 'cost-supervision-page' },
    h('style', null, PAGE_CSS),
    h('h1', { class: 'page__title' }, '平台成本监督 · 演示'),
    h('div', { class: 'cs-demo-banner', 'data-role': 'demo-banner' },
      '演示平台身份：平台管理员（演示）u-platform-admin · 仅本地演示，不代表真实平台权限，不真实打款/处罚。本页含平台侧观察数据（隐形成本估算 / 行业基线 / 疑似拆批 / 完工后改动档案），不向商家展示。'),
    h('section', { class: 'card cs-section', 'data-role': 'supervision-summary' }, h('div', { class: 'skeleton skeleton--row' })),
    h('section', { class: 'card cs-section', 'data-role': 'pending-evidence' },
      h('div', { class: 'section__head' }, h('h2', { class: 'section__title' }, '① 待平台人工核验成本凭证（自动核对 needs_manual）'), h('span', { class: 'cs-tag cs-tag--warn', 'data-role': 'pending-count' }, '—')),
      h('p', { class: 'factory-hint' }, '自动核对未全部通过但未触发硬拒绝的凭证（如金额偏差、数量/单位无法换算、缺少可信估算信号等）。待人工核验期间不计保底；平台可通过（按完工快照一次性补算）或驳回（记失信）。'),
      h('div', { class: 'cs-list', 'data-role': 'pending-list' }, h('div', { class: 'skeleton skeleton--row' })),
    ),
    h('section', { class: 'card cs-section', 'data-role': 'auto-passed-evidence' },
      h('div', { class: 'section__head' }, h('h2', { class: 'section__title' }, '①b 自动核对通过（auto_passed · 待平台人工确认）'), h('span', { class: 'cs-tag cs-tag--ok', 'data-role': 'auto-passed-count' }, '—')),
      h('p', { class: 'factory-hint' }, '结构化凭证全部通过自动核对（金额偏差≤±10%、数量/单位换算一致、日期不晚于完工日且在合理期限、票号平台内唯一、开票方非商户自开、自报成本/隐形估算偏差≤30%）。v3 无凭证不补：auto_passed 仅为自动核对建议，不算已核验——待平台人工确认通过（status=verified）后才按核验通过的批次成本用于保底；若批次已完工，完工时已锁定收入/数量/固定费/封顶档与凭证状态（补贴暂 0），人工确认通过后按该快照一次性补算（用核验通过的批次成本，cap 按完工时档位）；人工驳回（核验虚报）则补贴 0 并记失信。'),
      h('div', { class: 'cs-list', 'data-role': 'auto-passed-list' }),
    ),
    h('section', { class: 'card cs-section', 'data-role': 'verified-evidence' },
      h('div', { class: 'section__head' }, h('h2', { class: 'section__title' }, '② 已核验成本凭证'), h('span', { class: 'cs-tag cs-tag--ok', 'data-role': 'verified-count' }, '—')),
      h('div', { class: 'cs-list', 'data-role': 'verified-list' }),
    ),
    h('section', { class: 'card cs-section', 'data-role': 'rejected-evidence' },
      h('div', { class: 'section__head' }, h('h2', { class: 'section__title' }, '③ 已驳回成本凭证'), h('span', { class: 'cs-tag cs-tag--danger', 'data-role': 'rejected-count' }, '—')),
      h('div', { class: 'cs-list', 'data-role': 'rejected-list' }),
    ),
    h('section', { class: 'card cs-section', 'data-role': 'suspicious-costs' },
      h('div', { class: 'section__head' }, h('h2', { class: 'section__title' }, '④ 成本异常观察（隐形成本估算 · 仅平台）'), h('span', { class: 'cs-tag cs-tag--danger', 'data-role': 'suspicious-count' }, '—')),
      h('p', { class: 'factory-hint' }, '用可信信号（目录 / 同规格参考成本、同商品已核验成本中位数、同类已核验成本比 × 售价）的稳健中位数估算实际成本，自报成本高于估算 1.30 倍标「虚高」、低于 0.70 倍标「虚低」。仅为平台风险观察信号，不是真实成本认定，不进入任何保底 / 结算公式，商家不可见。'),
      h('div', { class: 'cs-list', 'data-role': 'suspicious-list' }),
    ),
    h('section', { class: 'card cs-section', 'data-role': 'baseline-batches' },
      h('div', { class: 'section__head' }, h('h2', { class: 'section__title' }, '⑤ 低于校准行业基线的批次（watch / suspicious · 仅平台）'), h('span', { class: 'cs-tag cs-tag--warn', 'data-role': 'baseline-count' }, '—')),
      h('p', { class: 'factory-hint' }, 'R2 校准后比较（订单单位：件 = 调研中位单位 ÷ 每件含中位单位数）；v3 起：所有已校准低批（批次量 < 校准基线，无论 watch 还是 suspicious 观察标签）单批封顶统一为 ¥60；仅批次量 ≥ 校准基线的正常批按 ¥120；未校准商品不参与分级、按正常 cap ¥120。watch（低于基线但 ≥50%，LOW_BATCH_WATCH）仅保留为低置信度观察标签，不再享受 ¥120；suspicious（<50%，LOW_BATCH_SUSPECT）保留标签。公开代理观察信号、非违规认定；不阻断生产、不向商家展示，也不改变年度 13 批资格。'),
      h('div', { class: 'cs-list', 'data-role': 'baseline-list' }),
      h('div', { class: 'cs-limits', 'data-role': 'baseline-meta' }),
    ),
    h('section', { class: 'card cs-section', 'data-role': 'uncalibrated-baselines' },
      h('div', { class: 'section__head' }, h('h2', { class: 'section__title' }, '⑤b 待运营校准（BASELINE_UNCALIBRATED · 仅平台）'), h('span', { class: 'cs-tag cs-tag--muted', 'data-role': 'uncalibrated-count' }, '—')),
      h('p', { class: 'factory-hint' }, '订单单位「件」与调研中位单位（kg/日、kg/批、L/批、kg/卷等）没有确证换算依据（规格未标净重、量纲不同需密度、整卷 vs 分条、发酵液 vs 成品等）→ 不臆造换算，不参与低批分级、不降 cap（按正常 ¥120 规则）。待运营按商品规格/包装人工校准后再启用；未校准不是放过拆单，仍做同商品同规格 7 天内多批的疑似拆批观察（仅平台，不降 cap）。'),
      h('div', { class: 'cs-list', 'data-role': 'uncalibrated-list' }),
    ),
    h('section', { class: 'card cs-section', 'data-role': 'split-suspects' },
      h('div', { class: 'section__head' }, h('h2', { class: 'section__title' }, '⑥ 疑似拆批（仅平台）'), h('span', { class: 'cs-tag cs-tag--danger', 'data-role': 'split-count' }, '—')),
      h('p', { class: 'factory-hint' }, '同商品同规格 7 天内出现多个候选批次（已校准：多个低于校准基线的批次；未校准：多个已完成且有可信成本/收入的批次）→ 标记 SUSPECTED_SPLIT（仅平台观察）。v3 堵 watch 拆单：所有已校准低批（watch 与 suspicious）单批 cap 统一 ¥60——拆成 2 个低价批各最多 ¥60（合计 ≤ 合并正常批 ¥120）且多占年度额度，拆单不再多赚；未校准不因拆批降 cap。不阻断、不向商家展示。'),
      h('div', { class: 'cs-list', 'data-role': 'split-list' }),
    ),
    h('section', { class: 'card cs-section', 'data-role': 'cost-risk' },
      h('div', { class: 'section__head' }, h('h2', { class: 'section__title' }, '⑦b 商家成本失信限制（costRisk · 仅平台）'), h('span', { class: 'cs-tag cs-tag--danger', 'data-role': 'cost-risk-count' }, '—')),
      h('p', { class: 'factory-hint' }, '同一商家自然年内累计 2 次证据自动核对失败（硬拒绝或金额/数量/成本偏差等商户过错）或平台人工驳回/核验虚报 → 自报批次成本暂停用于保底 30 天（只能用目录 / 同规格参考成本；限制期内不可提交新的成本凭证）；期满自动恢复，自然年计数保留（再失信再次触发）。平台可人工撤销误判记录；撤销后本自然年有效次数 <2 且仍在限制期则立即解除。不自动扣治理信用、不影响查询与其他经营。'),
      h('div', { class: 'cs-list', 'data-role': 'cost-risk-list' }),
    ),
    h('section', { class: 'card cs-section', 'data-role': 'post-completion-edits' },
      h('div', { class: 'section__head' }, h('h2', { class: 'section__title' }, '⑦ 完工后成本改动记录（仅档案，不重算补贴）'), h('span', { class: 'cs-tag cs-tag--warn', 'data-role': 'edits-count' }, '—')),
      h('p', { class: 'factory-hint' }, '已完工批次的补贴/净结果在完工时锁定（economicsSnapshot）；之后的成本或凭证修改只更新档案并记录在这里，供平台审核，不增加也不重算已锁定补贴。'),
      h('div', { class: 'cs-list', 'data-role': 'edits-list' }),
    ),
    h('section', { class: 'card cs-section', 'data-role': 'settlements' },
      h('div', { class: 'section__head' }, h('h2', { class: 'section__title' }, '⑧ 已锁定结算一览'), h('span', { class: 'cs-tag cs-tag--muted', 'data-role': 'settlements-count' }, '—')),
      h('div', { class: 'cs-list', 'data-role': 'settlements-list' }),
    ),
    h('section', { class: 'card cs-section', 'data-role': 'audit-log' },
      h('div', { class: 'section__head' }, h('h2', { class: 'section__title' }, '⑨ 核验审计流水'), h('span', { class: 'cs-tag cs-tag--muted', 'data-role': 'audit-count' }, '—')),
      h('div', { class: 'cs-list', 'data-role': 'audit-list' }),
    ),
  );
}

/* ------------------------------------------------------------------ *
 * 渲染片段
 * ------------------------------------------------------------------ */
const tag = (text, tone = '') => h('span', { class: 'cs-tag' + (tone ? ' cs-tag--' + tone : '') }, text);
const empty = (text) => h('p', { class: 'cs-empty' }, text);
const TONE_BY_STATUS = { pending: 'warn', verified: 'ok', rejected: 'danger' };

function evidenceFacts(item) {
  const ev = item.evidence || {};
  const ac = ev.autoCheck || null;
  const autoLabel = { auto_passed: '自动核对通过（auto_passed，待平台人工确认；确认前不计保底）', needs_manual: '待人工核验（needs_manual）', rejected: '自动核对拒绝（rejected）' };
  const autoLines = [];
  if (ac) {
    autoLines.push(h('p', { class: 'cs-card__meta', 'data-role': 'auto-check-summary' }, '自动核对结论：' + (autoLabel[ac.verdict] || ac.verdict) + (ac.codes && ac.codes.length ? ' · 代码：' + ac.codes.join('、') : ' · 无异常代码') + (ac.strikeWorthy ? ' · 记失信' : '') + (ac.checkedAt ? ' · ' + timeText(ac.checkedAt) : '')));
    autoLines.push(h('p', { class: 'cs-card__meta', 'data-role': 'auto-check-summary-text' }, '核对摘要：' + (ac.summary || '—')));
    if (ac.checks && typeof ac.checks === 'object') {
      const names = { fields: '字段完整', amount: '金额一致(±10%)', quantity: '数量/单位换算', date: '日期合理性', invoiceUnique: '票号唯一', issuer: '开票方非自开', costDeviation: '成本偏差≤30%' };
      for (const key of Object.keys(ac.checks)) {
        const chk = ac.checks[key];
        if (!chk) continue;
        autoLines.push(h('p', { class: 'cs-card__meta', 'data-role': 'auto-check-' + key }, (chk.status === 'pass' ? '✓ ' : chk.status === 'skipped' ? '– ' : '✗ ') + (names[key] || key) + '：' + (chk.detail || '') + (chk.code ? '  [' + chk.code + ']' : '')));
      }
    }
  }
  return [
    h('p', { class: 'cs-card__meta' }, '批次 ' + item.batchId + ' · ' + (item.title || '') + (item.specLabel ? ' · ' + item.specLabel : '') + ' · 生产状态：' + (BATCH_STATUS_LABEL[item.batchStatus] || item.batchStatus)),
    h('p', { class: 'cs-card__meta' }, '计划 / 完工数量 ' + item.qty + ' 件 · 自报批次成本 ' + (item.reportedCostCents ? yuan(item.reportedCostCents) + '（' + item.reportedCostCents + ' 分/件）' : '未填写')),
    h('p', { class: 'cs-card__meta' }, '凭证类型：' + (ev.typeLabel || ev.type || '—') + '（' + (ev.type || '—') + '） · 凭证号：' + (ev.referenceNo || '—') + (ev.note ? ' · 备注：' + ev.note : '')),
    h('p', { class: 'cs-card__meta', 'data-role': 'evidence-structured' }, '发票号：' + (ev.invoiceNo || '—（非采购发票类型可空，唯一性按凭证号）') + ' · 开票方/出具方：' + (ev.issuerName || '—') + ' · 票据日期：' + (ev.invoiceDateText || '—')),
    h('p', { class: 'cs-card__meta', 'data-role': 'evidence-amount-qty' }, '凭证金额：' + (ev.amountCents !== null && ev.amountCents !== undefined ? yuan(ev.amountCents) : '—') + ' · 凭证数量：' + (ev.quantity !== null && ev.quantity !== undefined ? String(ev.quantity) + ' ' + (ev.unit || '') : '—') + ' · 商户：' + (ev.merchantName || '—') + (ev.merchantId ? '（' + ev.merchantId + '）' : '')),
    ev.fileName ? h('p', { class: 'cs-card__meta' }, '附件文件名：' + ev.fileName + '（仅登记名称，不含文件内容）') : null,
    h('p', { class: 'cs-card__meta' }, '提交时间：' + timeText(ev.submittedAt) + ' · 提交人：' + (ev.submittedBy || '—') + (ev.verifiedAt ? ' · 核验时间：' + timeText(ev.verifiedAt) + ' · 核验人：' + (ev.verifiedBy || '—') : '')),
    ev.status === 'rejected' ? h('p', { class: 'cs-card__meta' }, '驳回原因：' + (ev.rejectReason || '—')) : null,
    ...autoLines,
  ].filter(Boolean);
}

function econLine(item) {
  const eco = item.economics;
  if (!eco) return null;
  const parts = ['保底口径：' + (eco.reasonLabel || eco.reason) + (eco.eligible ? '（年度第 ' + eco.annualIndex + ' 个合格批）' : ''), '当前保底补贴 ' + yuan(eco.subsidyCents), '已完工净结果 ' + signedYuan(eco.netProfitCents), '采用成本 ' + (eco.unitCostCents ? yuan(eco.unitCostCents) + '/件' : '—') + '（来源 ' + (eco.costSource || '—') + '）'];
  return h('p', { class: 'cs-card__meta', 'data-role': 'evidence-econ' }, parts.join(' · '));
}

function pendingCard(item) {
  return h(
    'article',
    { class: 'cs-card cs-card--pending', 'data-role': 'pending-evidence-item', dataset: { batchId: item.batchId } },
    h('div', { class: 'cs-tags' }, h('p', { class: 'cs-card__title' }, (item.title || '') + ' · ' + item.batchId), tag('待核验', 'warn'), item.batchStatus === 'done' ? tag('已完工 · 通过后按快照一次性补算', 'muted') : tag('未完工 · 通过后完工即按可信成本核算', 'muted')),
    ...evidenceFacts(item),
    econLine(item),
    item.batchStatus === 'done' ? h('p', { class: 'cs-card__meta' }, '状态说明：完工时凭证仍为待核验 → 锁定为「成本未核验、不发放保底」；核验通过后按快照锁定的数量/收入/固定费/封顶一次性补算（不可二次补算）；驳回则不补并标原因。') : null,
    h(
      'div',
      { class: 'cs-card__actions' },
      h('input', { class: 'input', type: 'text', 'data-field': 'decision-note', placeholder: '核验备注 / 驳回原因（驳回时建议填写）', maxlength: '200' }),
      h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'approve-evidence', 'data-id': item.batchId }, '通过'),
      h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'reject-evidence', 'data-id': item.batchId }, '驳回'),
    ),
  );
}

function decidedCard(item, status) {
  return h(
    'article',
    { class: 'cs-card cs-card--' + (status === 'verified' ? 'verified' : 'rejected'), 'data-role': status + '-evidence-item', dataset: { batchId: item.batchId } },
    h('div', { class: 'cs-tags' }, h('p', { class: 'cs-card__title' }, (item.title || '') + ' · ' + item.batchId), tag(status === 'verified' ? '已核验' : '已驳回', status === 'verified' ? 'ok' : 'danger')),
    ...evidenceFacts(item),
    econLine(item),
    item.snapshot && item.snapshot.supplementedAt ? h('p', { class: 'cs-card__meta' }, '已按完工快照一次性补算：' + timeText(item.snapshot.supplementedAt) + ' · 锁定补贴 ' + yuan(item.snapshot.subsidyCents)) : null,
  );
}

/** 自动核对通过（auto_passed）：仍可人工确认（→verified）或驳回（→rejected + 记失信） */
function autoPassedCard(item) {
  return h(
    'article',
    { class: 'cs-card cs-card--verified', 'data-role': 'auto-passed-evidence-item', dataset: { batchId: item.batchId } },
    h('div', { class: 'cs-tags' }, h('p', { class: 'cs-card__title' }, (item.title || '') + ' · ' + item.batchId), tag('自动核对通过', 'ok'), tag('仍可人工复核', 'muted')),
    ...evidenceFacts(item),
    econLine(item),
    h(
      'div',
      { class: 'cs-card__actions' },
      h('input', { class: 'input', type: 'text', 'data-field': 'decision-note', placeholder: '人工复核备注 / 驳回原因（驳回时建议填写）', maxlength: '200' }),
      h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'approve-evidence', 'data-id': item.batchId }, '人工确认通过'),
      h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'reject-evidence', 'data-id': item.batchId }, '驳回（核验虚报）'),
    ),
  );
}

function suspiciousCard(item) {
  return h(
    'article',
    { class: 'cs-card cs-card--sus', 'data-role': 'suspicious-cost-item', dataset: { batchId: item.batchId } },
    h('div', { class: 'cs-tags' }, h('p', { class: 'cs-card__title' }, (item.title || '') + ' · ' + item.batchId), ...item.flags.map((flag) => tag((flag === 'COST_OVERESTIMATED' ? '虚高 ' : '虚低 ') + flag, 'danger'))),
    h('p', { class: 'cs-card__meta' }, '批次状态：' + (BATCH_STATUS_LABEL[item.batchStatus] || item.batchStatus) + ' · 自报成本 ' + yuan(item.reportedCostCents) + ' · 平台估算实际成本 ' + yuan(item.shadowCostCents) + ' · 偏差 ' + bpText(item.deviationBp) + '（比值 ' + item.ratio + '）'),
    h('p', { class: 'cs-card__meta' }, '凭证状态：' + (item.evidenceStatusLabel || item.evidenceStatus) + (item.evidenceRefNo ? '（凭证号 ' + item.evidenceRefNo + '）' : '') + ' · 保底采用成本是否可信：' + (item.costTrusted ? '是' : '否') + ' · 当前保底补贴 ' + yuan(item.subsidyCents)),
    h('p', { class: 'cs-card__meta' }, '估算信号：目录/规格参考成本 ' + (item.signals.catalogCostCents ? yuan(item.signals.catalogCostCents) : '—') + ' · 同商品已核验成本中位数 ' + (item.signals.peerMedianCostCents ? yuan(item.signals.peerMedianCostCents) + '（' + item.signals.peerCostCount + ' 条）' : '—') + ' · 同类已核验成本比中位数 ' + (item.signals.categoryRatioMedian !== null ? item.signals.categoryRatioMedian : '—') + ' → 参考售价折算 ' + (item.signals.categoryDerivedCostCents ? yuan(item.signals.categoryDerivedCostCents) : '—')),
    h('p', { class: 'cs-card__meta' }, item.flagLabels.join('；') + '。' + item.note),
  );
}

function baselineCard(item) {
  const levelSuspicious = item.lowBatchLevel === 'suspicious';
  return h(
    'article',
    { class: 'cs-card cs-card--low', 'data-role': 'baseline-batch-item', dataset: { batchId: item.batchId } },
    h('div', { class: 'cs-tags' }, h('p', { class: 'cs-card__title' }, (item.title || '') + ' · ' + item.batchId), tag(levelSuspicious ? 'LOW_BATCH_SUSPECT · suspicious' : 'LOW_BATCH_WATCH · watch', levelSuspicious ? 'danger' : 'warn'), item.suspectedSplit ? tag('SUSPECTED_SPLIT', 'danger') : null),
    h('p', { class: 'cs-card__meta' }, '批次量 ' + item.qty + ' 件 vs 校准基线 ' + item.batchBaselineQty + ' 件（比值 ' + (item.lowBatchRatio !== null && item.lowBatchRatio !== undefined ? item.lowBatchRatio : '—') + '；原始调研中位 ' + item.industryMedianBatchQty + ' ' + (item.industryMedianUnit || '') + ' ÷ 每件 ' + item.baselineConversionFactor + ' → 件；行业：' + (item.baselineIndustryName || item.baselineIndustryId) + ' · 置信 ' + (item.baselineConfidence || '—') + '）'),
    h('p', { class: 'cs-card__meta' }, '校准说明：' + (item.baselineCalibrationNote || '—')),
    h('p', { class: 'cs-card__meta' }, '分级：' + (levelSuspicious ? 'suspicious（< 基线 50%，LOW_BATCH_SUSPECT 观察标签）' : 'watch（≥ 基线 50% 且 < 基线，LOW_BATCH_WATCH 低置信观察标签）') + ' → v3 所有低于校准基线的低批单批封顶统一为 ' + yuan(item.capCents) + '（低批封顶 ' + yuan(item.lowCapCents) + '；仅 ≥ 基线正常批 ' + yuan(item.normalCapCents) + '）· 当前保底补贴 ' + yuan(item.subsidyCents) + ' · 资格：' + (item.eligible ? '合格' : item.reason) + ' · 已锁定成本已核验：' + (item.costTrusted ? '是' : '否')),
    item.suspectedSplit ? h('p', { class: 'cs-card__meta' }, '疑似拆批：同商品同规格 7 天内还有过低批次 ' + (item.relatedLowBatchIds || []).join('、') + '（仅平台监督提示，不阻断、不向商家展示）') : null,
    h('p', { class: 'cs-card__meta' }, item.note || ''),
  );
}

/** 待运营校准（BASELINE_UNCALIBRATED）：不参与低批分级、不降 cap（仍 ¥120） */
function uncalibratedCard(item) {
  return h(
    'article',
    { class: 'cs-card', 'data-role': 'uncalibrated-batch-item', dataset: { batchId: item.batchId } },
    h('div', { class: 'cs-tags' }, h('p', { class: 'cs-card__title' }, (item.title || '') + ' · ' + item.batchId), tag('BASELINE_UNCALIBRATED', 'muted'), item.suspectedSplit ? tag('SUSPECTED_SPLIT（仅观察）', 'danger') : null),
    h('p', { class: 'cs-card__meta' }, '批次量 ' + item.qty + ' 件 · 原始调研中位 ' + item.industryMedianBatchQty + ' ' + (item.industryMedianUnit || '') + '（行业：' + (item.baselineIndustryName || '—') + ' · 置信 ' + (item.baselineConfidence || 'low') + '）· 换算依据：' + (item.baselineConversionFactor === null || item.baselineConversionFactor === undefined ? '无确证换算 → 未校准' : item.baselineConversionFactor)),
    h('p', { class: 'cs-card__meta' }, '待运营校准说明：' + (item.baselineCalibrationNote || '—')),
    h('p', { class: 'cs-card__meta' }, '政策：未校准 → 不参与低批分级、不降 cap（当前封顶 ' + yuan(item.capCents) + '，正常规则 ¥120）· 当前保底补贴 ' + yuan(item.subsidyCents) + ' · 资格：' + (item.eligible ? '合格' : item.reason) + ' · ' + (item.note || '')),
  );
}

function costRiskCard(risk) {
  const statusTag = risk.restricted ? tag('限制生效中 · 自报成本暂停用于保底', 'danger') : (risk.restrictedUntil > 0 ? tag('限制期已届满 · 自动恢复', 'ok') : tag('正常（无生效限制）', 'muted'));
  return h(
    'article',
    { class: 'cs-card ' + (risk.restricted ? 'cs-card--sus' : ''), 'data-role': 'cost-risk-item', dataset: { merchantId: risk.merchantId, restricted: risk.restricted ? '1' : '0' } },
    h('div', { class: 'cs-tags' }, h('p', { class: 'cs-card__title' }, '商家 ' + (risk.merchantName || '—') + '（' + risk.merchantId + '）'), statusTag),
    h('p', { class: 'cs-card__meta' }, '自然年有效失信 ' + risk.annualStrikeCount + ' / ' + risk.annualLimit + ' 次（达 ' + risk.annualLimit + ' 次触发 ' + risk.restrictionDays + ' 天限制；同一次凭证尝试自动失败+人工驳回只计 1 次）· 限制解除日期：' + (risk.restrictedUntil > 0 ? timeText(risk.restrictedUntil) : '—') + (risk.restricted ? '（暂停自报成本用于保底，仅目录/同规格参考成本可用）' : '') + (risk.restrictedExpired ? '' : '')),
    h('p', { class: 'cs-card__meta' }, '限制原因：' + (risk.restrictionReason || '—')),
    ...risk.records.map((rec) => h('div', { class: 'cs-card__meta', 'data-role': 'cost-risk-record', dataset: { recordId: rec.id }, style: 'border-top:1px dashed #e5e7eb;padding-top:6px;margin-top:6px;' },
      '记录 ' + rec.id + ' · ' + timeText(rec.at) + ' · ' + (({ auto_fail: '证据自动核对失败', manual_reject: '平台人工驳回/核验虚报' })[rec.kind] || rec.kind) + ' · 批次 ' + (rec.batchId || '—') + ' · 凭证 ' + (rec.evidenceRefNo || '—') + (rec.invoiceNo ? ' / 发票 ' + rec.invoiceNo : '') + ' · 代码 ' + ((rec.codes || []).join('、') || '—') + ' · ' + (rec.reason || '') +
      (rec.revoked ? ' · 已撤销 ' + timeText(rec.revokedAt) + '（' + (rec.revokeNote || '') + '）' : ''),
      rec.revoked ? null : h('button', { type: 'button', class: 'btn btn--sm btn--ghost', 'data-action': 'revoke-risk-record', 'data-merchant-id': risk.merchantId, 'data-record-id': rec.id, style: 'margin-left:8px;' }, '撤销该失信记录（误判）'),
    )),
  );
}

function editCard(item) {
  return h(
    'article',
    { class: 'cs-card cs-card--pending', 'data-role': 'post-completion-edit-item', dataset: { batchId: item.batchId } },
    h('div', { class: 'cs-tags' }, h('p', { class: 'cs-card__title' }, (item.title || '') + ' · ' + item.batchId), tag('仅档案 · 不重算补贴', 'warn')),
    h('p', { class: 'cs-card__meta' }, '修改时间：' + timeText(item.at) + ' · 操作人：' + (item.by || '—') + ' · 成本 ' + (item.oldCostCents !== null ? yuan(item.oldCostCents) : '未填') + ' → ' + (item.newCostCents !== null ? yuan(item.newCostCents) : '未填') + '（' + (item.deltaCents > 0 ? '+' : '') + yuan(item.deltaCents) + '）'),
    h('p', { class: 'cs-card__meta' }, '新凭证：' + (item.evidence ? (item.evidence.typeLabel || item.evidence.type) + ' · ' + item.evidence.referenceNo + ' · ' + item.evidence.statusLabel + (item.evidence.note ? ' · ' + item.evidence.note : '') + (item.evidence.fileName ? ' · ' + item.evidence.fileName : '') : '—') + ' · 当前凭证状态：' + ({ pending: '待核验', verified: '已核验', rejected: '已驳回', none: '未提交' }[item.currentEvidenceStatus] || item.currentEvidenceStatus)),
    h('p', { class: 'cs-card__meta' }, item.notice + '；快照锁定补贴 ' + (item.snapshotLockedSubsidyCents !== null && item.snapshotLockedSubsidyCents !== undefined ? yuan(item.snapshotLockedSubsidyCents) : '—') + ' 保持不变（' + (item.snapshotPolicyVersion || '—') + '）。'),
  );
}

function settlementCard(item) {
  return h(
    'article',
    { class: 'cs-card', 'data-role': 'settlement-item', dataset: { batchId: item.batchId } },
    h('div', { class: 'cs-tags' }, h('p', { class: 'cs-card__title' }, (item.title || '') + ' · ' + item.batchId), tag(item.eligible ? '合格' : (item.reason || '不合格'), item.eligible ? 'ok' : 'muted'), ...(item.flagged || []).map((flag) => tag(flag, 'warn'))),
    h('p', { class: 'cs-card__meta' }, '年度 ' + (item.year || '—') + ' · 序号 ' + (item.annualIndex || '—') + ' · 数量 ' + item.qty + ' 件 · 收入 ' + yuan(item.revenueCents) + ' · 单位成本 ' + (item.unitCostCents !== null ? yuan(item.unitCostCents) : '—') + '（' + (item.costSource || '—') + ' · 可信 ' + (item.costTrusted ? '是' : '否') + '）· 固定费 ' + yuan(item.setupFeeCents)),
    h('p', { class: 'cs-card__meta' }, '保底前 ' + signedYuan(item.preSubsidyProfitCents) + ' · 补贴 ' + yuan(item.subsidyCents) + (item.refundAdjusted ? '（退款调整后；原锁定 ' + yuan(item.lockedSubsidyCents) + '，已剔除退款收入 ' + yuan(item.refundedRevenueCents) + '）' : '') + ' · 保底后净结果 ' + signedYuan(item.netProfitCents) + (item.capped ? ' · 已触发封顶' : '')),
    h('p', { class: 'cs-card__meta' }, '快照 ' + (item.snapshotPolicyVersion || '—') + ' · 来源 ' + (item.snapshotSource || '—') + ' · 计算 ' + timeText(item.computedAt) + ' · 锁定 ' + timeText(item.lockedAt) + (item.supplementedAt ? ' · 已核验补算 ' + timeText(item.supplementedAt) : '') + ' · 当前凭证 ' + ({ pending: '待核验', verified: '已核验', rejected: '已驳回', none: '无凭证' }[item.currentEvidenceStatus] || item.currentEvidenceStatus) + (item.currentEvidenceRefNo ? '（' + item.currentEvidenceRefNo + '）' : '') + ' · 完工后改动 ' + item.postCompletionEditCount + ' 次'),
    h('p', { class: 'cs-card__meta', 'data-role': 'settlement-baseline' }, '基线分级：' + (item.baselineCalibrated ? (item.lowBatchLevel === 'suspicious' ? 'suspicious（低批 cap ¥60）' : item.lowBatchLevel === 'watch' ? 'watch（低批 cap ¥60）' : 'normal（cap ¥120）') : '未校准 BASELINE_UNCALIBRATED（按正常 cap ¥120）') + ' · 校准基线 ' + (item.batchBaselineQty !== null && item.batchBaselineQty !== undefined ? item.batchBaselineQty + ' 件' : '—（原始中位 ' + item.industryMedianBatchQty + ' ' + item.industryMedianUnit + '）') + ' · 自动核对 ' + (item.evidenceAutoVerdict || '—') + (item.evidenceAutoCodes && item.evidenceAutoCodes.length ? '（' + item.evidenceAutoCodes.join('、') + '）' : '')),
  );
}

function auditCard(entry) {
  const kindLabel = { 'evidence-verified': '核验通过', 'evidence-rejected': '核验驳回' }[entry.kind] || entry.kind;
  return h(
    'article',
    { class: 'cs-card', 'data-role': 'audit-item' },
    h('p', { class: 'cs-card__meta' }, timeText(entry.at) + ' · ' + kindLabel + ' · 批次 ' + (entry.batchId || '—') + ' · 操作人 ' + (entry.actor || '—') + '（' + (entry.actorRole || 'platform') + '）· 凭证 ' + (entry.evidenceType || '—') + ' / ' + (entry.evidenceRefNo || '—') + (entry.note ? ' · 备注：' + entry.note : '') + (entry.supplement ? ' · 一次性补算 ' + yuan(entry.supplement.toSubsidyCents) + '（年度序号 ' + entry.supplement.annualIndex + '）' : '')),
  );
}

/* ------------------------------------------------------------------ *
 * 页面逻辑
 * ------------------------------------------------------------------ */
export function mount(el, params = {}, ctx = {}) {
  const apiRef = ctx.costAuditApi || costAuditApi;
  const page = qs('.cost-supervision-page', el) || el;
  const offs = [];
  let disposed = false;
  let state = { queue: null, error: null, busy: false };

  const pick = (role) => qs('[data-role="' + role + '"]', page);
  const setCount = (role, value) => { const node = pick(role); if (node) node.textContent = value; };
  const fill = (role, nodes, emptyText) => {
    const host = pick(role);
    if (!host) return;
    clear(host);
    if (!nodes.length) { host.appendChild(empty(emptyText)); return; }
    for (const node of nodes) host.appendChild(node);
  };

  const paint = () => {
    const q = state.queue;
    const summaryHost = pick('supervision-summary');
    if (!q) {
      if (summaryHost) { clear(summaryHost); summaryHost.appendChild(empty(state.error || '暂无监督数据')); }
      return;
    }
    if (summaryHost) {
      clear(summaryHost);
      const s = q.summary;
      const stat = (role, label, value) => h('div', { class: 'cs-stat', 'data-role': role }, h('span', { class: 'cs-stat__label' }, label), h('span', { class: 'cs-stat__value' }, value));
      summaryHost.appendChild(h('div', { class: 'cs-overview' },
        stat('cs-pending', '待人工核验凭证', String(s.pendingEvidenceCount)),
        stat('cs-auto-passed', '自动核对通过', String(s.autoPassedEvidenceCount || 0)),
        stat('cs-verified', '已核验', String(s.verifiedEvidenceCount)),
        stat('cs-rejected', '已驳回', String(s.rejectedEvidenceCount)),
        stat('cs-suspicious', '成本异常观察', String(s.suspiciousCostCount)),
        stat('cs-low', '低于校准基线批次', String(s.belowBaselineCount)),
        stat('cs-low-watch', 'watch（观察标签·低批 cap ¥60）', String(s.watchBatchCount || 0)),
        stat('cs-low-suspicious', 'suspicious（观察标签·低批 cap ¥60）', String(s.suspiciousLowBatchCount || 0)),
        stat('cs-uncalibrated', '待运营校准', String(s.uncalibratedBaselineCount || 0)),
        stat('cs-split', '疑似拆批', String(s.splitSuspectCount)),
        stat('cs-restricted', '受限商家', String(s.restrictedMerchantCount || 0)),
        stat('cs-edits', '完工后成本改动', String(s.postCompletionEditCount)),
        stat('cs-locked-subsidy', '已锁定保底合计', yuan(s.lockedSubsidyCents)),
      ));
      summaryHost.appendChild(h('p', { class: 'factory-hint', 'data-role': 'supervision-notice' }, q.notice + ' 政策版本 ' + q.policy.version + ' · 年度额度 ' + s.quota + ' 批 · 已用 ' + s.usedQuota + ' 批 · 生成于 ' + timeText(q.generatedAt)));
    }
    setCount('pending-count', String(q.summary.pendingEvidenceCount));
    setCount('auto-passed-count', String(q.summary.autoPassedEvidenceCount || 0));
    setCount('verified-count', String(q.summary.verifiedEvidenceCount));
    setCount('rejected-count', String(q.summary.rejectedEvidenceCount));
    setCount('suspicious-count', String(q.summary.suspiciousCostCount));
    setCount('baseline-count', String(q.summary.belowBaselineCount));
    setCount('uncalibrated-count', String(q.summary.uncalibratedBaselineCount || 0));
    setCount('split-count', String(q.summary.splitSuspectCount));
    setCount('cost-risk-count', String((q.costRisks || []).length) + ' 商家 / 受限 ' + String(q.summary.restrictedMerchantCount || 0));
    setCount('edits-count', String(q.summary.postCompletionEditCount));
    setCount('settlements-count', String(q.settlements.length));
    setCount('audit-count', String((q.auditLog || []).length));

    fill('pending-list', q.evidenceQueue.pending.map(pendingCard), '暂无待核验成本凭证。生产经理在商品管理为批次录入成本并提交凭证后会出现在这里。');
    fill('auto-passed-list', (q.evidenceQueue.autoPassed || []).map(autoPassedCard), '暂无自动核对通过的凭证。');
    fill('verified-list', q.evidenceQueue.verified.map((item) => decidedCard(item, 'verified')), '暂无已核验凭证。');
    fill('rejected-list', q.evidenceQueue.rejected.map((item) => decidedCard(item, 'rejected')), '暂无已驳回凭证。');
    fill('suspicious-list', q.suspiciousCosts.map(suspiciousCard), '暂无明显偏离可信估算的成本（或缺少可信信号：无目录/参考成本、同商品已核验成本或同类已核验成本比）。');
    fill('baseline-list', q.baselineBatches.map(baselineCard), '暂无低于校准基线的批次。');
    fill('uncalibrated-list', (q.uncalibratedBaselines || []).map(uncalibratedCard), '暂无待运营校准的批次（或所有批次商品均已完成规格换算校准）。');
    fill('split-list', q.splitSuspects.map((item) => h('article', { class: 'cs-card cs-card--sus', 'data-role': 'split-suspect-item', dataset: { batchId: item.batchId } }, h('p', { class: 'cs-card__title' }, (item.title || '') + ' · ' + item.batchId + (item.specLabel ? ' · ' + item.specLabel : '')), h('p', { class: 'cs-card__meta' }, '同商品同规格 7 天内多个候选批次（' + (item.baselineCalibrated ? '已校准低批' : '未校准 · 仅观察不降 cap') + '），相关批次：' + (item.relatedLowBatchIds || []).join('、') + '；批次量 ' + item.qty + (item.batchBaselineQty !== null && item.batchBaselineQty !== undefined ? ' vs 校准基线 ' + item.batchBaselineQty + ' 件' : '') + '；当前封顶 ' + yuan(item.capCents) + '；补贴 ' + yuan(item.subsidyCents) + '；标记 ' + (item.flags || []).join(' / ')))), '暂无疑似拆批。');
    fill('edits-list', q.postCompletionEdits.map(editCard), '暂无完工后成本改动记录。');
    fill('cost-risk-list', (q.costRisks || []).map(costRiskCard), '暂无商家成本失信记录。');
    fill('settlements-list', q.settlements.map(settlementCard), '暂无已完工锁定批次。');
    fill('audit-list', (q.auditLog || []).map(auditCard), '暂无核验操作流水。');
    const metaHost = pick('baseline-meta');
    if (metaHost) {
      const meta = q.baselineMeta || {};
      metaHost.textContent = '行业基线来源：industry-research 行业批量基准调研（' + (meta.sourceArtifact || '') + '，生成于 ' + (meta.generatedAt || '—') + '，方法学 v' + (meta.methodologyVersion || '—') + '，' + meta.industryCount + ' 个行业 / ' + meta.productMappedCount + ' 个商品映射；未映射按类目 → 默认兜底（未校准））。'
        + '\nR2 单位校准（' + (meta.calibrationVersion || '') + '）：' + (meta.calibratedProducts ?? '—') + '/' + (meta.totalProducts ?? '—') + ' 商品已校准（' + (meta.calibratedSpecs ?? '—') + '/' + (meta.totalSpecs ?? '—') + ' 规格有字面可证换算）；校准原则：' + ((meta.calibrationPrinciples || []).join('；'))
        + '\n分级口径（v3）：所有已校准低批（qty<校准基线，watch 与 suspicious 观察标签均含）单批 cap 统一 ¥60；仅 qty≥基线 normal 批 cap ¥120；未校准 BASELINE_UNCALIBRATED 不参与分级、按正常 cap ¥120。watch 仅保留观察标签/低置信度，不再按 ¥120。' + ((meta.disclaimer) || '')
        + '\n公开代理数据局限：\n· ' + (meta.limitations || []).join('\n· ');
    }
  };

  const load = async () => {
    const result = await apiRef.getCostSupervisionQueue(PLATFORM_DEMO_ACTOR);
    if (disposed) return;
    if (!result || !result.ok) {
      state.error = (result && result.error && result.error.message) || '加载成本监督队列失败';
      state.queue = null;
      paint();
      toast.error(state.error);
      return;
    }
    state.error = null;
    state.queue = result.data;
    paint();
  };

  offs.push(
    on(page, 'click', async (event) => {
      const target = event.target;
      if (!target || !target.closest) return undefined;
      // R3：平台人工撤销误判的失信记录
      const revokeBtn = target.closest('[data-action="revoke-risk-record"]');
      if (revokeBtn) {
        if (state.busy) return undefined;
        const merchantId = revokeBtn.dataset.merchantId || '';
        const recordId = revokeBtn.dataset.recordId || '';
        if (!merchantId || !recordId) return undefined;
        state.busy = true;
        revokeBtn.disabled = true;
        const revokeRes = await apiRef.revokeCostRiskStrike(merchantId, recordId, { note: '平台人工复核：撤销误判', actor: PLATFORM_DEMO_ACTOR });
        state.busy = false;
        if (disposed) return undefined;
        if (!revokeRes || !revokeRes.ok) {
          toast.error((revokeRes && revokeRes.error && revokeRes.error.message) || '撤销失信记录失败');
          revokeBtn.disabled = false;
          return undefined;
        }
        toast.success(revokeRes.data.notice || '已撤销该失信记录');
        await load();
        return undefined;
      }
      const approveBtn = target.closest('[data-action="approve-evidence"]');
      const rejectBtn = target.closest('[data-action="reject-evidence"]');
      if (!approveBtn && !rejectBtn) return undefined;
      if (state.busy) return undefined;
      const button = approveBtn || rejectBtn;
      const approve = Boolean(approveBtn);
      const batchId = button.dataset.id;
      const card = button.closest('[data-role="pending-evidence-item"], [data-role="auto-passed-evidence-item"]');
      const noteInput = card ? card.querySelector('[data-field="decision-note"]') : null;
      const note = noteInput ? String(noteInput.value || '').trim() : '';
      if (!approve && !note) {
        toast.error('驳回时请填写原因（将记录给商家与审计流水）');
        if (noteInput && noteInput.focus) noteInput.focus();
        return undefined;
      }
      state.busy = true;
      button.disabled = true;
      const result = await apiRef.verifyBatchCostEvidence(batchId, { approve, note, actor: PLATFORM_DEMO_ACTOR });
      state.busy = false;
      if (disposed) return undefined;
      if (!result || !result.ok) {
        toast.error((result && result.error && result.error.message) || '核验操作失败');
        button.disabled = false;
        return undefined;
      }
      toast.success(result.data.notice || (approve ? '已核验通过' : '已驳回'));
      await load();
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
