/**
 * 治理中心（#/governance）· 网页端 MVP（最小可用）
 * 展示政策 / 参考价 / 服务费台账与年度结算演示 / 企业信用与演示保证金 / 异常复核队列 / 长期协议。
 * 全部数据来自本地 sidecar sxg:governance:*；不真实扣款/吸储/授信。
 * 说明：模块放在 governance/ 而非 pages/，由 router.js 追加路由加载，避免破坏 crosscut「pages/*.js 全部被 main.js 加载表引用」不变量（不改 core/main）。
 */
import { h, qs, clear } from '../core/dom.js';
import toast from '../components/toast.js';
import { currentUser } from '../api/bounty-store.js';
import { nowMs, yearOf } from './clock.js';
import * as gov from '../api/governance-api.js';

const yuan = (cents) => '¥' + (Number(cents || 0) / 100).toFixed(2);
const li = (text, cls = 'demand-card__meta gov-line') => h('p', { class: cls }, text);

export function render() {
  return h('div', { class: 'page__content gov-page', 'data-role': 'governance-page' },
    h('section', { class: 'card' },
      h('div', { class: 'section__head' }, h('h1', { class: 'section__title' }, '治理中心')),
      h('p', { class: 'demand-page__hint', 'data-role': 'gov-demo-notice' }, gov.getPolicy().demoNotice + ' 参考价为近30天同品类同单位最低成交价（按 categoryId+unit 粗粒度，暂未细分 SKU）。')),
    h('section', { class: 'card', 'data-role': 'gov-policy' },
      h('h2', { class: 'section__title' }, '政策一览（示例档 A，全部常量可配置）'),
      h('div', { 'data-role': 'gov-policy-body' })),
    h('section', { class: 'card', 'data-role': 'gov-ledger-card' },
      h('h2', { class: 'section__title' }, '服务费台账与年度结算（本地演示）'),
      h('div', { 'data-role': 'gov-ledger-body' }),
      h('div', { class: 'gov-actions' },
        h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'gov-settle' }, '执行年度结算演示'),
        h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'gov-refresh' }, '刷新')),
      h('div', { 'data-role': 'gov-settle-result' })),
    h('section', { class: 'card', 'data-role': 'gov-ref-card' },
      h('h2', { class: 'section__title' }, '参考价查询（近30天同品类同单位最低成交价）'),
      h('div', { 'data-role': 'gov-ref-body' })),
    h('section', { class: 'card', 'data-role': 'gov-enterprise-card' },
      h('h2', { class: 'section__title' }, '我的企业信用 / 演示保证金'),
      h('div', { 'data-role': 'gov-enterprise-body' }),
      h('div', { class: 'gov-actions' },
        h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'gov-topup' }, '演示充值保证金 ¥500'),
        h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'gov-credit' }, '开通/关闭信用承保'),
        h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'gov-blacklist' }, '加入/移出黑名单'))),
    h('section', { class: 'card', 'data-role': 'gov-reviews-card' },
      h('h2', { class: 'section__title' }, '异常复核队列'),
      h('div', { 'data-role': 'gov-reviews-body' })),
    h('section', { class: 'card', 'data-role': 'gov-agreements-card' },
      h('h2', { class: 'section__title' }, '长期协议（30 天锁量锁价 · 演示）'),
      h('div', { 'data-role': 'gov-agreements-body' })),
  );
}

export function mount(el, params = {}, ctx = {}) {
  let disposed = false;
  const body = (role) => qs('[data-role="' + role + '"]', el);
  const user = currentUser();
  const uid = user ? user.id : '';
  let lastSettlement = null;

  const paintPolicy = () => {
    const p = gov.getPolicy();
    const box = body('gov-policy-body');
    if (!box) return;
    clear(box);
    box.appendChild(li('必需品（0 服务费，不设用户限购、不要求企业保证金）：' + Object.keys(p.essentialCategories).map((id) => p.essentialCategories[id] + '（' + id + '）').join('、')));
    box.appendChild(li('非必需品（阶梯服务费）：' + p.feeTiers.map((t) => t.label + ' → ' + t.rateBp + 'bp').join('；') + '；长期协议 20bp；单笔封顶 ' + yuan(p.feeCapPerDealCents) + '，单供应企业年度封顶 ' + yuan(p.feeCapPerEnterpriseYearCents) + '；费用状态 accrued-demo（演示记账）。'));
    box.appendChild(li('必需品成本公开（硬约束）：供应商提案必须填写成本单价；报价 < 成本 → GOV_BELOW_COST；毛利率 > ' + (p.necessityMarginCapBp / 100) + '% → GOV_MARGIN_CAP；未填 → GOV_COST_REQUIRED。'));
    box.appendChild(li('参考价：近 ' + p.referenceWindowDays + ' 天同品类同单位最低成交价（模拟时钟）；报价高于参考价 +' + (p.highPriceBp / 100) + '% 标 highPrice（仅提示），低于 −' + (p.abnormalLowBp / 100) + '% 标 abnormalLow 并进异常复核。口径说明：参考价仅来自需求成交（悬赏成交）等治理成交，计划上架订单虽入服务费台账/GMV/统计，但默认不写入参考价历史（避免小规格/尝鲜装低价拉低参考价）；粗粒度 categoryId+unit，后续可按 SKU 细化；均为演示口径。'));
    box.appendChild(li('企业（演示）：黑名单禁止认领/提案；非必需且目标额 ≥ ' + yuan(p.enterpriseTargetThresholdCents) + ' 需保证金 ≥ max(' + yuan(p.depositMinCents) + ', 目标额 ' + (p.depositRateBp / 100) + '%) 或信用承保。'));
    box.appendChild(li('用户（演示）：非必需近 ' + p.buyerWindowDays + ' 天 ≤' + p.buyerMaxOrders + ' 单且 ≤' + yuan(p.buyerMaxAmountCents) + '；近 ' + p.buyerShortWindowDays + ' 天 ≥' + p.buyerShortMaxOrders + ' 单标异常复核；超限拒绝发布；必需品不设限；无用户定金/会员。'));
    box.appendChild(li('年度结算（演示假设）：运营成本 = 服务费收入 × ' + (p.operatingCostBp / 100) + '%；盈余 = 收入 − 成本；盈余的 ' + (p.surplusReturnBp / 100) + '% 按年度全部已达成成交的买家 GMV 权重返还（必需品与非必需品成交都计入），平台自留 ≤40%，用于公积金/公益金/风险准备演示口径。'));
    box.appendChild(li('计划上架（task-72 口径）：服务费按单笔订单分别计费（N2：同一 listing 多订单各自套用阶梯，不合并计档；每单订单行展示 fee/bp）；转单入服务费台账/GMV/买家统计，但不写参考价历史；补贴仅非必需（必需品不补贴），单笔上限 ' + (p.subsidyCapBp / 100) + '%，并受月度平台预算 ' + yuan(p.subsidyMonthlyBudgetCents) + ' / 单商家 ' + yuan(p.subsidyMerchantMonthlyCapCents) + ' 限制，额度含 ' + p.freeServiceCreditExpireDays + ' 天过期元数据（演示，不真实补贴/抵扣）。'));
    box.appendChild(li('商家信用（task-72）：无响应仍全额退买家，另按 1× 退定总额计演示现金等价惩罚（merchant-penalties，应计不真实扣款）并扣信用 ' + p.noResponseCreditPenalty + '；主动取消/手动结束双倍返还 + 信用 −' + p.merchantCancelCreditPenalty + '；成功上架 +' + p.onSaleCreditBonus + '（≤' + p.creditMax + '）；信用 <' + p.lowCreditThreshold + ' 自动限制 ' + p.autoBlacklistDays + ' 天后解除并恢复至 ' + p.autoBlacklistRecoveryScore + '；非黑名单每 ' + p.creditRecoveryDays + ' 天周期 +' + p.creditRecoveryBonus + '；手动黑名单 indefinite。成本凭证说明为商家自报（costVerified 默认 false），「已核验（演示）」仅演示审核、非真实凭证核验。'));
  };

  const paintLedger = () => {
    const box = body('gov-ledger-body');
    const res = body('gov-settle-result');
    if (!box) return;
    clear(box);
    const ledger = gov.getLedger().data;
    box.appendChild(li('台账：' + ledger.summary.deals + ' 笔成交 · GMV ' + yuan(ledger.summary.gmvCents) + ' · 累计服务费（演示应收）' + yuan(ledger.summary.feeCents) + ' · 触发封顶 ' + ledger.summary.feeCappedDeals + ' 笔。'));
    if (!ledger.items.length) box.appendChild(li('暂无成交台账。先到需求广场完成「发布 → 认领 → 提案 → 接受」即可生成。'));
    ledger.items.slice(0, 8).forEach((d) => {
      box.appendChild(li('· ' + d.id + ' ｜ ' + (d.title || d.demandId) + ' ｜ ' + (d.essential ? '' : '') + '成交 ' + yuan(d.dealCents) + ' ｜ 费率 ' + d.feeRateBp + 'bp ｜ 服务费 ' + yuan(d.feeCents) + (d.longTerm ? ' ｜ 长期协议' : '') + (d.feeCapped ? ' ｜ 已封顶(' + d.feeCapReason + ')' : '') + ' ｜ ' + d.feeStatus, 'demand-card__meta gov-line gov-line--mono'));
    });
    const st = lastSettlement || (gov.getSettlements().length ? gov.getSettlements()[gov.getSettlements().length - 1] : null);
    if (res) {
      clear(res);
      if (st) {
        res.appendChild(h('h3', { class: 'demand-review__subtitle' }, '年度结算快照 ' + st.id + '（' + st.year + ' 年 · 演示）'));
        res.appendChild(li('服务费收入 ' + yuan(st.feeIncomeCents) + ' − 演示运营成本 ' + yuan(st.operatingCostCents) + ' = 盈余 ' + yuan(st.surplusCents) + '；返还池 ' + yuan(st.returnPoolCents) + '（盈余 ' + (st.returnBp / 100) + '%）；平台自留 ' + yuan(st.platformRetainCents) + '（' + (st.platformRetainBp / 100) + '%，≤40%）。'));
        if (!st.allocations.length) res.appendChild(li('本年度无可分配盈余或无成交，返还明细为空。'));
        st.allocations.forEach((a) => res.appendChild(li('· 返还 ' + a.buyerId + '：年度成交额 ' + yuan(a.volumeCents) + '（权重 ' + (a.shareBp / 100) + '%）→ ' + yuan(a.returnCents), 'demand-card__meta gov-line gov-line--mono')));
        res.appendChild(li('演示假设：' + st.assumptions.operatingCostRule + '；' + st.assumptions.returnRule + '；' + st.assumptions.reserveNote + '。返还按全部已达成成交的买家 GMV 权重（含必需品与非必需品成交），不是只返非必需；仅为演示口径。'));
      }
    }
  };

  const paintRefs = () => {
    const box = body('gov-ref-body');
    if (!box) return;
    clear(box);
    const history = gov.getPriceHistory();
    const pairs = new Map();
    history.forEach((h0) => pairs.set(h0.categoryId + '|' + h0.unit, [h0.categoryId, h0.unit]));
    if (!pairs.size) { box.appendChild(li('暂无成交历史（冷启动）：无参考价。')); return; }
    Array.from(pairs.values()).forEach(([categoryId, unit]) => {
      const cls = gov.classifyCategory(categoryId);
      const ref = gov.getReferencePrice({ categoryId, unit });
      box.appendChild(li('· ' + (cls.label || categoryId) + ' / ' + unit + '：' + (ref ? yuan(ref.priceCents) + ' / ' + unit + '（样本 ' + ref.sampleCount + ' 笔，近 ' + ref.windowDays + ' 天）' : '近30天无成交（冷启动）'), 'demand-card__meta gov-line gov-line--mono'));
    });
  };

  const paintEnterprise = () => {
    const box = body('gov-enterprise-body');
    if (!box) return;
    clear(box);
    if (!uid) { box.appendChild(li('未登录：登录后可查看本账号的演示企业信用、保证金与信用承保状态。')); return; }
    const profile = gov.getEnterpriseProfile(uid);
    box.appendChild(li('企业账号 ' + uid + ' ｜ 信用分 ' + profile.creditScore + ' ｜ 演示保证金 ' + yuan(profile.depositCents) + ' ｜ 信用承保 ' + (profile.creditGuarantee ? '已开通（演示）' : '未开通') + ' ｜ 黑名单 ' + (profile.blacklist ? '是（禁止认领/提案）' : '否') + ' ｜ 累计成交量 ' + yuan(profile.volumeCents)));
    (profile.violations || []).forEach((v) => box.appendChild(li('· 信用事件 @' + new Date(v.at).toLocaleString() + '：' + (v.type || '') + (v.note ? ' — ' + v.note : ''))));
    box.appendChild(li('演示声明：充值/信用承保/黑名单仅写入本机治理 sidecar，不涉及真实资金、授信或对外惩戒。'));
  };

  const paintReviews = () => {
    const box = body('gov-reviews-body');
    if (!box) return;
    clear(box);
    const data = gov.listReviews().data;
    box.appendChild(li('复核队列：待处理 ' + data.pending + ' 条 / 共 ' + data.items.length + ' 条。'));
    if (!data.items.length) box.appendChild(li('暂无复核记录（abnormalLow 报价或近7天≥4单非必需发布/成交会进入此队列）。'));
    data.items.slice(0, 12).forEach((r) => {
      const row = h('div', { class: 'gov-review-row', 'data-review': r.id, 'data-review-status': r.status },
        li('· ' + r.id + ' ｜ ' + r.type + ' ｜ ' + (r.buyerId || r.merchantId || '') + ' ｜ 需求 ' + (r.demandId || '—') + (r.proposalId ? ' / 提案 ' + r.proposalId : '') + ' ｜ ' + (r.priceCents !== null ? '报价 ' + yuan(r.priceCents) : '') + (r.referencePriceCents !== null ? '，参考价 ' + yuan(r.referencePriceCents) : '') + ' ｜ ' + r.status + (r.note ? ' ｜ ' + r.note : '') + (r.resolutionNote ? ' ｜ 处理说明：' + r.resolutionNote : ''), 'demand-card__meta gov-line gov-line--mono'));
      if (r.status === 'pending') row.appendChild(h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'gov-resolve', 'data-review': r.id }, '标记已处理（演示）'));
      box.appendChild(row);
    });
  };

  const paintAgreements = () => {
    const box = body('gov-agreements-body');
    if (!box) return;
    clear(box);
    const items = gov.getLongTermAgreements().data.items;
    if (!items.length) box.appendChild(li('暂无长期协议。发布需求时勾选「长期协议（锁价锁量 30 天）」，成交后自动生成（演示）。'));
    items.slice(0, 12).forEach((a) => {
      box.appendChild(li('· ' + a.id + ' ｜ 需求 ' + a.demandId + ' ｜ 买家 ' + a.buyerId + ' × 企业 ' + a.merchantId + ' ｜ 锁价 ' + yuan(a.priceCents) + '/' + a.unit + ' × ' + a.lockedQty + ' ' + a.unit + ' ｜ ' + a.termDays + ' 天（' + new Date(a.startsAt).toLocaleDateString() + ' → ' + new Date(a.endsAt).toLocaleDateString() + '）｜ 费率 ' + a.feeRateBp + 'bp ｜ ' + a.status + '（演示协议）', 'demand-card__meta gov-line gov-line--mono'));
    });
  };

  const refresh = () => { if (disposed) return; paintPolicy(); paintLedger(); paintRefs(); paintEnterprise(); paintReviews(); paintAgreements(); };

  const onClick = (event) => {
    const target = event.target;
    if (!target || !target.closest) return;
    const settle = target.closest('[data-action="gov-settle"]');
    if (settle) {
      const res = gov.settleAnnual({ year: yearOf(nowMs()) });
      if (res.ok) { lastSettlement = res.data.settlement; toast.success('已生成年度结算快照（演示）：' + res.data.settlement.id); }
      else toast.error(res.error.message);
      refresh();
      return;
    }
    if (target.closest('[data-action="gov-refresh"]')) { refresh(); return; }
    if (target.closest('[data-action="gov-resolve"]')) {
      const btn = target.closest('[data-action="gov-resolve"]');
      const res = gov.resolveReview(btn.dataset.review, 'resolved', '治理中心演示处理');
      if (res.ok) toast.success('复核记录已标记为已处理（演示）'); else toast.error(res.error.message);
      refresh();
      return;
    }
    if (!uid) { toast.error('请先登录后再操作演示治理项'); return; }
    if (target.closest('[data-action="gov-topup"]')) {
      const res = gov.topUpDeposit(uid, gov.getPolicy().depositMinCents);
      if (res.ok) toast.success('演示保证金已充值 ' + yuan(gov.getPolicy().depositMinCents) + '（不真实扣款）'); else toast.error(res.error.message);
      refresh();
      return;
    }
    if (target.closest('[data-action="gov-credit"]')) {
      const current = gov.getEnterpriseProfile(uid).creditGuarantee;
      const res = gov.setCreditGuarantee(uid, !current);
      if (res.ok) toast.success(res.data.profile.creditGuarantee ? '已开通演示信用承保（不真实授信）' : '已关闭演示信用承保'); else toast.error(res.error.message);
      refresh();
      return;
    }
    if (target.closest('[data-action="gov-blacklist"]')) {
      const current = gov.getEnterpriseProfile(uid).blacklist;
      const res = gov.setBlacklist(uid, !current, current ? '' : '治理中心演示拉黑');
      if (res.ok) toast.success(res.data.profile.blacklist ? '已加入演示黑名单（本机记录）' : '已移出演示黑名单'); else toast.error(res.error.message);
      refresh();
    }
  };
  el.addEventListener('click', onClick);
  refresh();
  return () => { disposed = true; el.removeEventListener('click', onClick); };
}

export default { render, mount };
