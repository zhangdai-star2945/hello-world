/**
 * 渠道中心 · 「概览」子页
 * 商家：经营汇总指标 + 快捷入口（跳到其他商家子页签）；成员：渠道身份卡 + 我的采购业绩（含本人近期订单）。
 * 纯渲染：数据来自 api/channel-api.js 的商家/成员看板；不新增数据访问面，越权页签由 pages/channel.js 在调用前拦截。
 */
import { h } from '../core/dom.js';
import { tabsForView } from './channel-tabs.js';
import { MEMBER_STATUS, ORDER_STATUS, PRICE_SRC, badge, empty, fmtTime, kv, metric, sectionCard, yuanText } from './channel-ui.js';

const quickDesc = (id, d) => {
  if (id === 'members') return d.pendingMembers.length + ' 条待审核 · ' + d.members.length + ' 名成员 · ' + d.referrals.length + ' 条推荐关系';
  if (id === 'pricing') return d.levels.length + ' 个等级 · ' + d.priceRules.length + ' 条价格规则';
  if (id === 'rebates') return d.rebateRules.length + ' 条返点规则 · ' + d.rebates.length + ' 条返点流水 · ' + d.orders.length + ' 张采购单';
  if (id === 'finance') return d.settlementBatches.length + ' 个结算批次 · ' + d.orders.length + ' 张订单对账快照 · ' + d.audit.length + ' 条审计';
  if (id === 'tax') return d.catalog.length + ' 个商品 · ' + d.taxConfigs.length + ' 条税配覆盖';
  return '';
};

export function renderMerchantOverview(d) {
  const frag = h('div', { class: 'channel-tabview channel-merchant', 'data-tabview': 'overview' });
  const sm = d.summary;
    frag.appendChild(h('section', { class: 'card channel-card channel-summary-card', 'data-role': 'channel-summary-cards' },
      h('div', { class: 'section__head' }, h('h2', { class: 'section__title' }, '经营汇总指标（仅本商家）')),
      h('div', { class: 'channel-metric-grid' },
        metric('members', '成员', sm.members + '（有效 ' + sm.active + ' / 待审 ' + sm.pending + ' / 暂停 ' + sm.paused + ' / 终止 ' + sm.terminated + '）'),
        metric('effectiveReferrals', '有效推荐关系', String(sm.effectiveReferralCount)),
        metric('orders', '渠道订单', '总 ' + sm.orders + ' · 已支付 ' + sm.paidOrderCount),
        metric('gmv', '含税 GMV（已支付）', yuanText(sm.gmvCents) + ' 元'),
        metric('excluded', '不含税额', yuanText(sm.excludedCents) + ' 元'),
        metric('tax', '税额', yuanText(sm.taxCents) + ' 元'),
        metric('refunded', '退款额（已退净额）', yuanText(sm.refundedCents) + ' 元'),
        metric('discount', '优惠额', yuanText(sm.discountCents) + ' 元'),
        metric('rebatePendingConfirm', '返点待确认', yuanText(sm.pendingConfirmCents) + ' 元'),
        metric('rebatePendingSettle', '返点待结算', yuanText(sm.pendingSettleCents) + ' 元'),
        metric('rebateSettled', '返点已结算（原始）', yuanText(sm.settledCents) + ' 元'),
        metric('rebateReversal', '冲正金额（含追偿）', yuanText(sm.reversalCents) + ' 元'),
        metric('rebateRecovery', '已结算追偿应收', yuanText(sm.recoveryReceivableCents) + ' 元'),
        metric('rebateNet', '返点净额', yuanText(sm.rebateNetCents) + ' 元'),
        metric('priceSource', '价格来源分布（行）', '特殊 ' + sm.priceSourceDistribution.special + ' / 等级 ' + sm.priceSourceDistribution.level + ' / 默认 ' + sm.priceSourceDistribution['merchant-default']),
        metric('settlementBatches', '结算批次', sm.settlementBatchCount + ' 批 · ' + yuanText(sm.settlementBatchTotalCents) + ' 元'),
        metric('anomalies', '异常计数', sm.anomalyCount + '（订单 ' + sm.anomalyOrderCount + ' / 返点 ' + sm.anomalyRebateCount + ' / 隔离 ' + sm.anomalyIsolationCount + '）'))));
  // 快捷入口：只做子页签跳转（data-action=channel-tab），不复制任何数据或操作
  frag.appendChild(h('section', { class: 'card channel-card', 'data-role': 'channel-overview-shortcuts' },
    h('div', { class: 'section__head' }, h('h2', { class: 'section__title' }, '快捷入口')),
    h('div', { class: 'channel-quick-grid' }, ...tabsForView('merchant').filter((t) => t.id !== 'overview').map((t) => h('button', { type: 'button', class: 'channel-quick', 'data-action': 'channel-tab', 'data-tab': t.id },
      h('strong', { class: 'channel-quick__label' }, t.label), h('span', { class: 'channel-quick__desc' }, quickDesc(t.id, d)))))));
  return frag;
}

export function renderMemberOverview(d, merchantIdArg) {
  const id = d.identity;
  const frag = h('div', { class: 'channel-tabview channel-member', 'data-tabview': 'overview' });
    frag.appendChild(sectionCard('渠道身份卡',
      h('div', { class: 'channel-identity-card', 'data-role': 'channel-member-identity' },
        h('div', null, h('strong', { class: 'channel-member-name' }, id.name), ' ', badge(MEMBER_STATUS[id.status] || id.status, id.status === 'active' ? 'success' : 'warning'), badge(id.memberType === 'enterprise' ? '企业成员' : '个人成员', 'info'), h('span', { class: 'channel-muted' }, ' ' + id.memberId + ' · ' + merchantIdArg + ' · subject ' + id.subjectId + ' · 商家：' + id.merchantName)),
        h('div', { class: 'channel-kv-row' }, kv('等级', id.levelName ? id.levelName + '（' + id.levelId + '，' + (id.levelStatus === 'active' ? '启用' : '停用/失效') + '）' : '无（按商家默认价/默认返点）'), kv('采购权限', id.purchasePermission ? '有' : '无'), kv('推荐权限', id.referralPermission ? '有' : '无'), kv('我的推荐人', id.referrerMemberId || '无'), kv('个人特殊返点', id.specialRebateRateBp === null ? '无' : id.specialRebateRateBp + 'bp'), kv('个人特殊价', Object.keys(id.specialPrices || {}).length ? Object.entries(id.specialPrices).map(([k, v]) => k + '=' + yuanText(v) + '元').join('，') : '无'), kv('渠道状态', id.channelEnabled ? '启用' : '停用')),
        (id.memberType === 'enterprise' || id.operators.length) ? h('div', { class: 'channel-operators' }, h('span', { class: 'channel-muted' }, '企业操作员：'), ...(id.operators.length ? id.operators.map((o) => h('span', { class: 'channel-op' }, o.operatorUserId + ' [' + o.permissionScope.join('+') + '] ' + (o.status === 'active' ? '有效' : '已撤销'))) : [h('span', { class: 'channel-muted' }, '暂无')]), id.operatorView ? h('span', { class: 'channel-muted' }, ' · 当前操作员：' + id.operatorView.operatorUserId) : null) : null)));
    const op = d.ownPerformance;
    frag.appendChild(sectionCard('我的采购业绩（仅本人订单 · 已支付口径）',
      h('div', { class: 'channel-metric-grid', 'data-role': 'channel-own-performance' },
        metric('ownPaidOrders', '已支付订单数', String(op.paidOrderCount)),
        metric('ownGmv', '含税 GMV', yuanText(op.gmvCents) + ' 元'),
        metric('ownExcluded', '不含税采购额', yuanText(op.excludedCents) + ' 元'),
        metric('ownTax', '税额', yuanText(op.taxCents) + ' 元'),
        metric('ownRefunded', '退款额（已退净额）', yuanText(op.refundedCents) + ' 元'),
        metric('ownDiscount', '优惠额', yuanText(op.discountCents) + ' 元'),
        metric('ownRefundedTax', '退款税额', yuanText(op.refundedTaxCents) + ' 元'),
        metric('ownNetGmv', '退款后净 GMV', yuanText(op.netGmvCents) + ' 元'),
        metric('ownReversedRebate', '本人订单已冲正返点', yuanText(op.reversedRebateCents) + ' 元')),
      h('p', { class: 'demand-page__hint' }, '仅统计本人作为采购方的订单（已支付/部分退款/已退款），不混入被推荐人订单或他人明细；含税 GMV/不含税采购额/税额/优惠额为已支付订单成交口径，退款额/退款税额为已退净额链路，不回溯扣减原成交与优惠。'),
      op.recentOrders.length ? h('div', { class: 'channel-table-wrap', 'data-role': 'channel-own-recent-orders' }, h('table', { class: 'channel-table' }, h('thead', null, h('tr', null, ...['订单ID', '状态', '下单 / 支付时间', '含税成交(元)', '不含税(元)', '税额(元)', '优惠(元)', '已退净额(元)', '明细（价格 / 税务 / 状态快照）'].map((x) => h('th', null, x)))), h('tbody', null, ...op.recentOrders.map((o) => h('tr', { 'data-role': 'channel-own-order-row', 'data-order': o.id, 'data-status': o.status }, h('td', null, o.id), h('td', null, ORDER_STATUS[o.status] || o.status), h('td', null, fmtTime(o.createdAt) + (o.paidAt ? ' / ' + fmtTime(o.paidAt) : '')), h('td', null, yuanText(o.totalGrossCents)), h('td', null, yuanText(o.excludedTotalCents)), h('td', null, yuanText(o.taxCents)), h('td', null, yuanText(o.discountTotalCents)), h('td', null, yuanText(o.refundedNetGrossCents)), h('td', null, o.items.map((it) => it.lineId + ' ' + it.name + ' ×' + it.qty + ' · 渠道价 ' + yuanText(it.channelUnitPriceCents) + '（' + (PRICE_SRC[it.priceSource] || it.priceSource) + '）· 净额 ' + yuanText(it.netGrossCents) + ' · ' + (it.taxBasis === 'tax-excluded' ? '不含税' : '含税') + ' 不含税 ' + yuanText(it.excludedCents) + ' + 税 ' + yuanText(it.taxCents) + ' = 含税成交 ' + yuanText(it.grossIncludedCents) + ' · 返点 ' + yuanText(it.rebateAmountCents || 0) + ' 元 · 已退净额 ' + yuanText(it.refundedNetGrossCents || 0)).join('；'))))))) : empty('暂无本人订单记录。')));
  return frag;
}
