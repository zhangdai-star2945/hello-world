/**
 * 治理中心（#/governance）· 网页端 MVP（最小可用）
 * 展示政策 / 参考价 / 服务费台账与年度结算演示 / 企业信用与演示保证金 / 异常复核队列 / 长期协议。
 * 全部数据来自本地 sidecar sxg:governance:*；不真实扣款/吸储/授信。
 * 说明：模块放在 governance/ 而非 pages/，由 router.js 追加路由加载，避免破坏 crosscut「pages/*.js 全部被 main.js 加载表引用」不变量（不改 core/main）。
 */
import { h, qs, clear } from '../core/dom.js';
import toast from '../components/toast.js';
import modal from '../components/modal.js';
import { currentUser } from '../api/bounty-store.js';
import { nowMs, yearOf } from './clock.js';
import * as gov from '../api/governance-api.js';
import * as fulfillment from '../api/demand-fulfillment-api.js';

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
      h('div', { 'data-role': 'gov-guarantee-msg', 'aria-live': 'polite' }),
      h('div', { class: 'gov-actions' },
        h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'gov-topup' }, '演示充值保证金 ¥500'),
        h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'gov-credit' }, '开通/关闭信用承保'),
        h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'gov-blacklist' }, '加入/移出黑名单'))),
    h('section', { class: 'card', 'data-role': 'gov-starter-credit-card' },
      h('h2', { class: 'section__title' }, '新商启航信用（演示）'),
      h('div', { 'data-role': 'gov-starter-credit-body' }),
      h('div', { class: 'gov-actions' },
        h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'gov-activate-starter-credit' }, '开通启航信用（演示）')),
      h('div', { 'data-role': 'gov-starter-credit-msg', 'aria-live': 'polite' })),
    h('section', { class: 'card', 'data-role': 'gov-reviews-card' },
      h('h2', { class: 'section__title' }, '异常复核队列'),
      h('div', { 'data-role': 'gov-reviews-body' })),
    h('section', { class: 'card', 'data-role': 'gov-agreements-card' },
      h('h2', { class: 'section__title' }, '长期协议（30 天锁量锁价 · 演示）'),
      h('div', { 'data-role': 'gov-agreements-body' })),
    h('section', { class: 'card', 'data-role': 'gov-related-card' },
      h('h2', { class: 'section__title' }, '关联企业与信用名额审核（平台后台演示）'),
      h('div', { 'data-role': 'gov-related-body' })),
    h('section', { class: 'card', 'data-role': 'gov-breaches-card' },
      h('h2', { class: 'section__title' }, '成交后取消 · 违约与作废（平台审计演示）'),
      h('div', { 'data-role': 'gov-breaches-body' })),
    h('section', { class: 'card', 'data-role': 'gov-demand-dispute-card' },
      h('h2', { class: 'section__title' }, '交付争议队列（平台复核 · 演示）'),
      h('div', { 'data-role': 'gov-demand-dispute-body' })),
    h('section', { class: 'card', 'data-role': 'gov-demand-sla-card' },
      h('h2', { class: 'section__title' }, '交付 SLA / 履约异常记录（演示）'),
      h('div', { 'data-role': 'gov-demand-sla-body' })),
  );
}

export function mount(el, params = {}, ctx = {}) {
  let disposed = false;
  const body = (role) => qs('[data-role="' + role + '"]', el);
  const user = currentUser();
  const uid = user ? user.id : '';
  let lastSettlement = null;
  let starterCreditMessage = '';
  let guaranteeMessage = '';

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
    box.appendChild(li('新商启航信用（演示）：未自备保证金/信用承保、未黑名单且信用分≥' + p.starterCreditMinCreditScore + ' 的新供货方可开通；最高等价保证金 ' + yuan(p.starterCreditLimitCents) + '，' + p.starterCreditDays + ' 天内最多 ' + p.starterCreditMaxOrders + ' 单成功认领/提案使用（同一需求认领+提案/多提案仅计 1 单；必需/小额/自有押金/信用承保不扣次）；仅覆盖需押金≤额度的非必需订单；到期/用完/撤销后请自备保证金或信用承保；不真实授信。'));
    box.appendChild(li('信用承保开关限制（§1.4 / V2-R1）：只有不同状态切换（开或关）各计 1 次；同一状态重复设置（已开再开/已关再关，含有效/过期归一后）为幂等 no-op，不消耗次数、不延长有效期、不计保费。近 ' + p.creditSwitchWindowDays + ' 天滚动窗口：80–89 分基础档 ' + p.creditSwitchBaseLimit + ' 次；信用分≥' + p.creditSwitchGoodScore + ' 良好档 ' + p.creditSwitchGoodLimit + ' 次；信用分≥' + p.creditSwitchExcellentScore + ' 优秀档 ' + p.creditSwitchExcellentLimit + ' 次（信用 100 分属优秀档，可 6 次/30天，符合“信用好更多次”）。达到上限拒 GOV_GUARANTEE_SWITCH_LIMIT 并提示窗口重置时间。开启需信用分≥' + p.creditGuaranteeMinScore + ' 且未黑名单；有效期 ' + p.creditGuaranteeValidDays + ' 天，到期自动失效；关闭不延长。'));
    box.appendChild(li('信用承保额度/演示保费按信用分档：80–89 额度 ' + yuan(p.creditGuaranteeLimitCents) + ' / 开启演示保费 ' + yuan(p.creditGuaranteePremiumBaseCents) + ' 每次；90–94 额度 ' + yuan(p.creditGuaranteeLimitGoodCents) + ' / 保费 ' + yuan(p.creditGuaranteePremiumGoodCents) + '；≥95 额度 ' + yuan(p.creditGuaranteeLimitExcellentCents) + ' / 保费 ' + yuan(p.creditGuaranteePremiumExcellentCents) + '。仅当承保生效（未过期）且本单所需保证金≤对应额度时才通过；低于 80 分或黑名单不可开启。仅每次成功“开启”按档记演示保费（profile.guaranteeFees / 治理审计 accrued-demo），关闭不退、不真实扣款；同值 no-op 不计保费；开关写治理 switchLog 与企业 switchHistory 审计。'));
    box.appendChild(li('关联企业防多账号（§1.5）：企业认证时比较企业名称/统一社会信用代码/法人或联系人/地址等，重叠先提醒；同一信用代码、同名企业、或同法人+同地址归为关联企业组（内部备注 relatedEnterprises / suspectedSameController，平台后台可见）。同组仅首个账号可享启航/信用承保一次；同组新账号再申请拒（GOV_RELATED_CREDIT_USED / GOV_RELATED_FIRST_ACCOUNT_ONLY）；旧账号有黑名单/低信用/违规/撤销等负面时新账号申请进入 pendingManualReview 人工审核（GOV_RELATED_MANUAL_REVIEW），平台通过后方可使用，可驳回。不同真实企业不误伤。'));
    box.appendChild(li('个人需求分层（§1.6）：个人身份单笔目标额 < ¥10,000 正常发布；单笔 ≥ ¥10,000 仅向长期自用用户开放（需同时具备「无条件自动定期购且成功自动下单≥1次」+「清单复购使用≥2次」），否则拒 DEMAND_PERSONAL_LARGE_GATE；近 ' + p.personalDemandWindowDays + ' 天个人需求累计目标额（含本条）> ' + yuan(p.personalDemand30dCapCents) + ' 且无长期豁免同样拒。企业认证账号切个人同规则。请切企业认证发布 A–F 企业专业需求（企业合规采购标识/优先提示）或先建立无条件自动定期购+清单复购。长期豁免记录 longTermExemption 与依据审计。'));
    box.appendChild(li('成交后反悔与参考价清洗（§1.7）：接受方案按 max(需求目标额, 实际成交额 price×qty) 重验供方保证金/启航/信用承保额度，不满足拒绝接受；提案数量不得超过需求数量。agreed 后采购方取消仍允许但记违约：信用分 −' + p.cancellationBreachCreditPenalty + '、cancellationBreach，违约金按成交额 ' + (p.cancellationPenaltyRateBp / 100) + '% 封顶 ' + yuan(p.cancellationPenaltyCapCents) + ' 演示记账；供方服务费/GMV/成交量/价格历史样本/受影响复核/长期协议作废，启航该需求次数返还。参考价只统计有效成交；异常低价复核 pending 时接受阻断 GOV_REVIEW_PENDING，resolveReview 结案后按规则放行。长期协议优惠 20bp 需真实承诺（≥3个月且月量>0或双方确认），不满足按普通费率。'));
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
    const msgBox = body('gov-guarantee-msg');
    if (!box) return;
    clear(box);
    if (msgBox) msgBox.textContent = guaranteeMessage || '';
    if (!uid) { box.appendChild(li('未登录：登录后可查看本账号的演示企业信用、保证金与信用承保状态。')); return; }
    const profile = gov.getEnterpriseProfile(uid);
    const guaranteeText = profile.creditGuaranteeActive ? '生效中（演示）' : (profile.creditGuarantee ? '已到期/失效' : '未开通');
    const expiryText = profile.creditGuaranteedUntil ? new Date(profile.creditGuaranteedUntil).toLocaleString('zh-CN') : '—';
    const resetText = profile.creditSwitchResetAt ? new Date(profile.creditSwitchResetAt).toLocaleString('zh-CN') : '—';
    box.appendChild(li('企业账号 ' + uid + ' ｜ 信用分 ' + profile.creditScore + ' ｜ 演示保证金 ' + yuan(profile.depositCents) + ' ｜ 信用承保 ' + guaranteeText + ' ｜ 黑名单 ' + (profile.blacklist ? '是（禁止认领/提案）' : '否') + ' ｜ 累计成交量 ' + yuan(profile.volumeCents)));
    box.appendChild(li('信用承保（演示）：额度 ' + yuan(profile.guaranteeLimitCents) + '（按信用分档：80–89 ' + yuan(gov.getPolicy().creditGuaranteeLimitCents) + ' / 90–94 ' + yuan(gov.getPolicy().creditGuaranteeLimitGoodCents) + ' / ≥95 ' + yuan(gov.getPolicy().creditGuaranteeLimitExcellentCents) + '）｜ 有效期至 ' + expiryText + ' ｜ 近' + profile.creditSwitchWindowDays + '天开关已用 ' + profile.switchUsed + '/' + profile.switchLimit + ' 次（剩余 ' + profile.remainingSwitches + ' 次，窗口重置 ' + resetText + '）', 'demand-card__meta gov-line gov-line--mono'));
    box.appendChild(li('演示保费（V2-R1）：当前信用档本次开启保费 ' + yuan(profile.guaranteePremiumCents) + '（' + (profile.creditGuaranteePremiumTierLabel || '—') + '）｜ 累计演示保费 ' + yuan(profile.guaranteePremiumTotalCents) + '（已记 ' + ((profile.guaranteeFees || []).length) + ' 次开启；accrued-demo 不真实扣款，关闭不退）｜ 提示：同值重复开启/关闭幂等不计次、不延期、不加保费。', 'demand-card__meta gov-line gov-line--mono'));
    if (profile.creditGuarantee && !profile.creditGuaranteeActive) box.appendChild(li('提示：信用承保已到期或被当前信用分/黑名单限制失效，需重新开启（受滚动窗口开关次数上限约束），或改用保证金/启航信用。'));
    if (!profile.creditGuarantee && Number(profile.remainingSwitches) <= 0) box.appendChild(li('提示：近 ' + profile.creditSwitchWindowDays + ' 天开关次数已达上限（' + profile.switchUsed + '/' + profile.switchLimit + '），暂时不能开启；请于窗口重置后重试（信用分≥90/≥95 可提高上限）。'));
    if (profile.enterpriseInfo) box.appendChild(li('企业认证登记：' + (profile.enterpriseInfo.enterpriseName || '—') + ' ｜ 统一社会信用代码 ' + (profile.enterpriseInfo.creditCode || '—') + ' ｜ 联系人 ' + (profile.enterpriseInfo.contactName || '—') + ' ｜ 地址 ' + (profile.enterpriseInfo.address || '—') + (profile.relatedWarnings && profile.relatedWarnings.length ? ' ｜ 关联提醒：' + profile.relatedWarnings.join('；') : '')));
    (profile.violations || []).forEach((v) => box.appendChild(li('· 信用事件 @' + new Date(v.at).toLocaleString() + '：' + (v.type || '') + (v.note ? ' — ' + v.note : ''))));
    box.appendChild(li('演示声明：充值/信用承保/黑名单仅写入本机治理 sidecar，不涉及真实资金、授信或对外惩戒。'));
  };

  const paintStarterCredit = () => {
    const box = body('gov-starter-credit-body');
    const msgBox = body('gov-starter-credit-msg');
    if (!box) return;
    clear(box);
    if (msgBox) msgBox.textContent = starterCreditMessage || '';
    if (!uid) { box.appendChild(li('未登录：登录后可查看/开通本账号的新商启航信用（演示）。')); return; }
    const profile = gov.getEnterpriseProfile(uid);
    const stateRes = gov.getStarterCreditState(uid);
    const sc = stateRes.ok ? stateRes.data : null;
    const statusText = { none: '未开通', active: '生效中', 'used-up': '已用完', expired: '已到期', revoked: '已撤销' };
    if (!sc) { box.appendChild(li('启航信用状态读取失败：' + (stateRes.error ? stateRes.error.message : '未知原因'))); return; }
    const expiry = sc.expiresAt ? new Date(sc.expiresAt).toLocaleDateString('zh-CN') : '—';
    box.appendChild(li('状态：' + (statusText[sc.status] || sc.status) + ' ｜ 保障额度 ' + yuan(sc.limitCents) + '（当前可用额度 ' + yuan(sc.coverageCents) + '）｜ 已用 ' + sc.usedOrders + ' / ' + sc.maxOrders + ' 笔 ｜ 剩余 ' + sc.remainingOrders + ' 笔 ｜ 到期日 ' + expiry + (sc.lastUsedAt ? ' ｜ 最近使用 ' + new Date(sc.lastUsedAt).toLocaleString('zh-CN') : ''), 'demand-card__meta gov-line gov-line--mono'));
    box.appendChild(li('开通条件：未黑名单、信用分 ≥' + gov.getPolicy().starterCreditMinCreditScore + '（当前 ' + profile.creditScore + '）、未自备演示保证金≥' + yuan(gov.getPolicy().depositMinCents) + ' 且未开通信用承保。'));
    if (sc.status === 'revoked' && sc.revokedReason) box.appendChild(li('撤销原因：' + sc.revokedReason));
    if (sc.status === 'used-up') box.appendChild(li('启航信用已用完：后续订单请自备演示保证金或开通信用承保（原通道仍有效）。'));
    if (sc.status === 'expired') box.appendChild(li('启航信用已到期：不可重复领取；请自备演示保证金或开通信用承保。'));
    if (sc.status === 'active') box.appendChild(li('使用规则：认领/提案成功且本单实际使用启航信用抵扣保证金时扣 1 次；必需品类、小额或自备保证金/信用承保的订单不扣次。用完/到期后自动失效。'));
    if (profile.relatedWarnings && profile.relatedWarnings.length) box.appendChild(li('关联企业提醒：' + profile.relatedWarnings.join('；')));
    if (profile.relatedGroupId && profile.suspectedSameController) {
      const pending = gov.getRelatedReviews({ merchantId: uid, status: 'pending' }).data.items;
      box.appendChild(li('关联企业组：' + profile.relatedGroupId + ' ｜ 同组账号：' + ((profile.relatedEnterprises || []).join('、') || '—') + ' ｜ 每组启航/信用承保仅首个账号可享一次；旧账号有负面时新账号需平台人工审核' + (pending.length ? '（当前待审：' + pending.map((r) => r.id + ' ' + r.facility).join('、') + '）' : '')));
    }
    box.appendChild(li('规则说明（演示）：最高等价 ¥1,000 保证金；开通后 90 天有效，最多 3 笔；仅覆盖需押金 ≤¥1,000 的非必需订单；负向信用调整/黑名单会自动撤销；仅本地演示，不真实授信或扣款。'));
    box.appendChild(li('演示声明：新商启航信用不涉及真实授信、征信或资金，仅写入本机治理 sidecar。'));
  };

  const paintRelated = () => {
    const box = body('gov-related-body');
    if (!box) return;
    clear(box);
    const data = gov.getRelatedEnterpriseGroups().data;
    box.appendChild(li('平台后台（演示）：关联企业组 ' + data.total + ' 组，待人工审核 ' + data.pending + ' 条。仅用于本地演示，不构成现实主体认定。'));
    if (!data.items.length) { box.appendChild(li('暂无企业认证登记/关联组。企业认证提交后自动按名称、统一社会信用代码、法人/联系人与地址做重叠比较。')); return; }
    data.items.slice(-12).forEach((g) => {
      const memberText = (g.membersDetail || []).map((m) => {
        const info = m.enterpriseInfo || {};
        return (info.enterpriseName || m.merchantId) + '（' + m.merchantId + '｜信用 ' + (m.creditScore === null ? '—' : m.creditScore) + '｜' + (m.blacklist ? '黑名单' : '正常') + '｜违规 ' + m.violations + '｜启航 ' + m.starterCreditStatus + '｜承保 ' + (m.creditGuarantee ? '已开' : '未开') + '）';
      }).join(' / ');
      const row = h('div', { class: 'gov-related-row', 'data-group': g.groupId },
        li('· ' + g.groupId + ' ｜ 关联键 ' + (g.relatedKey || '—') + ' ｜ 同一实控嫌疑 ' + (g.suspectedSameController ? '是' : '否') + ' ｜ 首账号 ' + (g.firstMerchantId || '—') + ' ｜ 启航名额 ' + (g.starterCreditAllocatedTo || '未分配') + ' ｜ 承保名额 ' + (g.creditGuaranteeAllocatedTo || '未分配'), 'demand-card__meta gov-line gov-line--mono'),
        li('成员：' + memberText),
      );
      (g.evidence || []).slice(-2).forEach((ev) => row.appendChild(li('证据 @' + new Date(ev.at).toLocaleString() + '：账号 ' + ev.detectedFor + ' 与 ' + (ev.matchedWith || []).join('、') + ' 重叠（' + ((ev.fields || ev.strongFields || []).join('、')) + '）')));
      (g.reviews || []).filter((r) => r.status === 'pending').forEach((r) => {
        row.appendChild(li('待人工审核：' + r.id + ' ｜ 账号 ' + r.merchantId + ' 申请 ' + (r.facility === 'starterCredit' ? '启航信用' : '信用承保') + ' ｜ ' + (r.note || '')));
      });
      box.appendChild(row);
    });
    data.pendingReviews.forEach((r) => {
      const row = h('div', { class: 'gov-related-review-row', 'data-review': r.id, 'data-review-status': r.status },
        li('人工审核单 ' + r.id + ' ｜ 组 ' + r.groupId + ' ｜ 账号 ' + r.merchantId + ' 申请 ' + (r.facility === 'starterCredit' ? '启航信用' : '信用承保') + ' ｜ ' + r.note + ' ｜ 负面：' + (r.negatives || []).map((n) => n.merchantId + '：' + n.reasons.join('/')).join('；'), 'demand-card__meta gov-line gov-line--mono'),
        h('div', { class: 'gov-actions' },
          h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'gov-related-approve', 'data-review': r.id }, '人工审核通过（演示）'),
          h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'gov-related-reject', 'data-review': r.id }, '驳回（演示）')));
      box.appendChild(row);
    });
  };

  const paintBreaches = () => {
    const box = body('gov-breaches-body');
    if (!box) return;
    clear(box);
    const data = gov.getCancellationBreaches().data;
    box.appendChild(li('成交后取消违约记录：' + data.total + ' 条 ｜ 违约金演示记账合计 ' + yuan(data.totalPenaltyCents) + '（成交额 5% 封顶 ' + yuan(gov.getPolicy().cancellationPenaltyCapCents) + '；不真实扣款）'));
    if (!data.items.length) box.appendChild(li('暂无成交后取消违约记录。已达成后采购方取消会记违约、信用 -10，并作废供方成交/服务费/价格样本/复核/协议，返还启航该需求次数。'));
    data.items.slice(0, 10).forEach((b) => {
      box.appendChild(li('· ' + b.id + ' ｜ 需求 ' + b.demandId + ' ｜ 采购方 ' + b.buyerId + ' ｜ 供方 ' + b.merchantId + ' ｜ 成交额 ' + yuan(b.dealCents) + ' ｜ 违约金 ' + yuan(b.penaltyCents) + ' ｜ 信用 ' + b.creditScoreBefore + '→' + b.creditScoreAfter + ' ｜ 作废台账 ' + b.voidedDeals + ' 笔/价格样本 ' + b.priceHistoryVoided + ' 条/复核 ' + b.reviewsVoided + ' 条 ｜ 启航返还 ' + (b.starterCreditRefunded ? '是' : '否') + ' ｜ ' + b.status, 'demand-card__meta gov-line gov-line--mono'));
      box.appendChild(li('通知：' + (b.notifications && b.notifications.supplier ? b.notifications.supplier : '') + '；' + (b.notifications && b.notifications.platform ? b.notifications.platform : '')));
    });
    const feed = gov.getPlatformFeed().data.items.slice(0, 6);
    if (feed.length) box.appendChild(li('平台审计流水（演示）：' + feed.map((f) => f.type + '@' + new Date(f.at).toLocaleString()).join(' ｜ ')));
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

  const paintDemandDisputes = () => {
    const box = body('gov-demand-dispute-body');
    if (!box) return;
    clear(box);
    const data = fulfillment.getDemandDisputeQueue().data;
    box.appendChild(li('交付争议待复核：' + data.pending + ' 条（买方已交付后提出异议；平台裁定 buyer-win=退款/台账作废/供方违约信用 -15/启航返还，supplier-win=视为验收通过/成交最终化）'));
    if (!data.items.length) { box.appendChild(li('暂无待复核交付争议。买方在「已交付待验收」时提出异议会进入此队列（演示）。')); return; }
    data.items.forEach((it) => {
      box.appendChild(h('div', { class: 'gov-dispute-row', 'data-demand': it.demandId, 'data-role': 'gov-dispute-row' },
        li('· 争议需求 ' + it.demandId + '「' + it.title + '」｜ 买方 ' + it.buyerId + ' ｜ 供方 ' + it.supplierId + ' ｜ 原因：' + it.reason + ' ｜ 提出时间 ' + new Date(it.raisedAt).toLocaleString('zh-CN'), 'demand-card__meta gov-line gov-line--mono'),
        h('div', { class: 'gov-actions' },
          h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'gov-resolve-demand-dispute', 'data-decision': 'buyer-win', 'data-demand': it.demandId }, '裁定买方胜诉（退款/台账作废）'),
          h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'gov-resolve-demand-dispute', 'data-decision': 'supplier-win', 'data-demand': it.demandId }, '裁定供方胜诉（验收完成）'))));
    });
  };

  const paintDemandSla = () => {
    const box = body('gov-demand-sla-body');
    if (!box) return;
    clear(box);
    const data = gov.getDemandIncidents().data;
    box.appendChild(li('交付 SLA / 违约记录 ' + data.total + ' 条 ｜ 超时未交付 ' + data.overdueCount + ' 条 ｜ 自动验收 ' + data.autoAcceptedCount + ' 条 ｜ 信用扣分演示合计 ' + yuan(data.totalCreditPenaltyCents) + '（本地演示；前端定时器仅在页面打开时运行，生产需服务端调度）'));
    box.appendChild(h('div', { class: 'gov-actions' },
      h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'gov-demand-sla-scan' }, '立即执行交付 SLA 扫描（演示）')));
    if (!data.items.length) box.appendChild(li('暂无交付履约异常记录。供方超过 dueAt 未交付会记延迟违约（信用 -10）；交付后超 7 天未验收将自动验收通过并最终化成交。'));
    data.items.slice(0, 12).forEach((it) => {
      box.appendChild(li('· ' + it.id + ' ｜ ' + it.type + ' ｜ 需求 ' + it.demandId + ' ｜ 供方 ' + (it.supplierId || '—') + ' ｜ 买方 ' + (it.buyerId || '—') + (it.creditDelta ? ' ｜ 信用扣分 ' + Math.abs(it.creditDelta) + '（' + (it.scoreBefore === null ? '—' : it.scoreBefore) + '→' + (it.scoreAfter === null ? '—' : it.scoreAfter) + '）' : '') + ' ｜ ' + new Date(it.at).toLocaleString('zh-CN') + ' ｜ ' + (it.note || ''), 'demand-card__meta gov-line gov-line--mono'));
    });
    const feed = gov.getPlatformFeed().data.items.filter((f) => String(f.type || '').startsWith('fulfillment-')).slice(0, 5);
    if (feed.length) box.appendChild(li('平台履约审计流水（演示）：' + feed.map((f) => f.type + '@' + new Date(f.at).toLocaleString()).join(' ｜ ')));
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

  const refresh = () => { if (disposed) return; paintPolicy(); paintLedger(); paintRefs(); paintEnterprise(); paintStarterCredit(); paintReviews(); paintAgreements(); paintRelated(); paintBreaches(); paintDemandDisputes(); paintDemandSla(); };

  const onClick = async (event) => {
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
      if (res.ok) {
        guaranteeMessage = res.data.idempotent
          ? (res.data.message || '信用承保同值重复设置：幂等 no-op，不计开关次数、不延有效期、不计保费')
          : (res.data.profile.creditGuarantee
            ? '已开通演示信用承保：额度 ' + yuan(res.data.profile.guaranteeLimitCents) + '，有效期至 ' + new Date(res.data.profile.creditGuaranteedUntil).toLocaleString('zh-CN') + '；本次演示保费 ' + yuan(res.data.premiumCents) + '（accrued-demo 不真实扣款，关闭不退）；近30天开关已用 ' + res.data.used + '/' + res.data.limit + ' 次。'
            : '已关闭演示信用承保（不延长有效期、不计/不退保费）；近30天开关已用 ' + res.data.used + '/' + res.data.limit + ' 次。');
        toast.success(res.data.idempotent ? (res.data.message || '同值操作幂等：不计次/不延期/不计保费') : (res.data.profile.creditGuarantee ? '已开通演示信用承保（演示保费 ' + yuan(res.data.premiumCents) + '，不真实扣款）' : '已关闭演示信用承保（不延长、不退款）'));
      } else {
        guaranteeMessage = '信用承保操作失败：' + res.error.message;
        toast.error(res.error.message);
      }
      refresh();
      return;
    }
    if (target.closest('[data-action="gov-related-approve"], [data-action="gov-related-reject"]')) {
      const btn = target.closest('[data-action="gov-related-approve"], [data-action="gov-related-reject"]');
      const approve = btn.dataset.action === 'gov-related-approve';
      const res = gov.resolveRelatedReview(btn.dataset.review, approve, { reviewedBy: uid || 'platform-demo', note: approve ? '治理中心平台演示人工审核通过' : '治理中心平台演示驳回' });
      if (res.ok) toast.success(approve ? '人工审核已通过（演示）：该账号可重新申请' : '人工审核已驳回（演示）'); else toast.error(res.error.message);
      refresh();
      return;
    }
    if (target.closest('[data-action="gov-demand-sla-scan"]')) {
      const res = fulfillment.runDemandSlaScan({ now: Date.now() });
      if (res.ok) {
        const d = res.data;
        toast.success('交付 SLA 扫描完成：超时未交付 ' + d.overdueCount + ' 条、自动验收 ' + d.autoCompletedCount + ' 条（幂等，演示）');
      } else toast.error(res.error.message);
      refresh();
      return;
    }
    const resolveDemandBtn = target.closest('[data-action="gov-resolve-demand-dispute"]');
    if (resolveDemandBtn) {
      const decision = resolveDemandBtn.dataset.decision === 'buyer-win' ? 'buyer-win' : 'supplier-win';
      const confirmed = await modal.confirm({
        title: decision === 'buyer-win' ? '平台裁定：买方胜诉（退款/台账作废）？' : '平台裁定：供方胜诉（视为验收通过）？',
        content: decision === 'buyer-win'
          ? '裁定后：全额退款演示记账、台账/GMV/服务费/价格样本/长期协议作废、供方违约信用 -15、启航该需求次数返还；通知双方（演示）。'
          : '裁定后：视为买方验收通过，需求进入已完成，服务费/GMV/成交量/价格历史转正；通知双方（演示）。',
        confirmText: '确认裁定', cancelText: '再想想', danger: decision === 'buyer-win',
      });
      if (!confirmed) return;
      const res = fulfillment.resolveDemandDispute(resolveDemandBtn.dataset.demand, { decision, note: '治理中心平台演示复核', actor: 'platform' });
      if (res.ok) toast.success(decision === 'buyer-win' ? '已裁定买方胜诉：退款/台账作废、供方信用扣分与启航返还（演示）' : '已裁定供方胜诉：验收通过，成交已最终化（演示）');
      else toast.error(res.error.message);
      refresh();
      return;
    }
    if (target.closest('[data-action="gov-blacklist"]')) {
      const current = gov.getEnterpriseProfile(uid).blacklist;
      const res = gov.setBlacklist(uid, !current, current ? '' : '治理中心演示拉黑');
      if (res.ok) toast.success(res.data.profile.blacklist ? '已加入演示黑名单（本机记录）' : '已移出演示黑名单'); else toast.error(res.error.message);
      refresh();
      return;
    }
    if (target.closest('[data-action="gov-activate-starter-credit"]')) {
      const res = gov.activateStarterCredit(uid);
      if (res.ok) {
        starterCreditMessage = res.data.idempotent ? '启航信用已生效中（无需重复开通）' : '已开通新商启航信用（演示）：最高等价保证金 ¥1,000.00 / 90 天 / 最多 3 单（同一需求认领+提案仅计 1 单）；仅演示，不真实授信。';
        toast.success(res.data.idempotent ? '启航信用已生效中（无需重复开通）' : '已开通新商启航信用（演示）：¥1,000.00 / 90 天 / 3 单');
      } else {
        starterCreditMessage = '开通失败：' + res.error.message;
        toast.error(res.error.message);
      }
      refresh();
    }
  };
  el.addEventListener('click', onClick);
  refresh();
  return () => { disposed = true; el.removeEventListener('click', onClick); };
}

export default { render, mount };
