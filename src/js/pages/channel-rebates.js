/**
 * 渠道中心 · 「返点与订单」子页
 * 商家侧：返点规则（商家默认/等级/个人特殊）+ 返点流水（确认/单笔结算/批量结算）+ 渠道采购单（支付/取消/退款冲正）+ 退款记录。
 * 成员侧：我的返点明细与冲正（含仅本人 CSV 导出）+ 我的渠道采购单（演示支付/取消/成员侧全额退款）。
 * 注：空流水/空订单的空态节点用单元素数组展开（原单页直接展开 DOM 节点会抛 TypeError，0 流水时整页异常）。
 */
import { h } from '../core/dom.js';
import { ORDER_STATUS, PRICE_SRC, REBATE_SRC, REBATE_STATUS, badge, btn, empty, field, fmtTime, opt, sectionCard, yuanText } from './channel-ui.js';

export function renderMerchantRebates(d) {
  const frag = h('div', { class: 'channel-tabview channel-merchant', 'data-tabview': 'rebates' });
      frag.appendChild(sectionCard('返点规则（' + d.rebateRules.length + '）· 优先级固定 个人特殊 30 > 等级 20 > 商家默认 10；ruleVersion 商家级单调递增',
        h('p', { class: 'demand-page__hint' }, '返点比例取「推荐人」自己的有效规则；每次变更商家级 ruleVersion+1；生成返点时把规则 id/version/比例/来源写入快照，历史订单不被后续改规则覆盖。'),
        h('div', { class: 'channel-table-wrap' }, h('table', { class: 'channel-table' }, h('thead', null, h('tr', null, ...['规则ID', '成员(特殊)', '等级', '返点(bp)', '优先级', 'ruleVersion', '生效期'].map((x) => h('th', null, x)))), h('tbody', null, ...d.rebateRules.map((r) => h('tr', { 'data-role': 'channel-rebate-rule-row', 'data-rule': r.id }, h('td', null, r.id), h('td', null, r.memberId || '—'), h('td', null, r.levelId || '—'), h('td', null, String(r.rebateRateBp)), h('td', null, String(r.priority)), h('td', null, String(r.ruleVersion)), h('td', null, fmtTime(r.effectiveFrom) + ' ~ ' + (r.effectiveTo === null ? '∞' : fmtTime(r.effectiveTo)))))))),
        h('div', { class: 'channel-subcard' }, h('h3', { class: 'demand-review__subtitle' }, '设置返点规则（商家默认 / 等级 / 个人特殊）'),
          h('div', { class: 'channel-form-grid' },
            field('成员（个人特殊，可选）', h('select', { class: 'input', 'data-role': 'rebate-rule-member' }, opt('', '不指定成员'), ...d.members.filter((m) => m.status !== 'pending').map((m) => opt(m.id, m.id + ' · ' + m.name)))),
            field('等级（可选，与成员二选一）', h('select', { class: 'input', 'data-role': 'rebate-rule-level' }, opt('', '不指定等级'), ...d.levels.map((l) => opt(l.id, l.name)))),
            field('返点比例（bp，100bp=1%）', h('input', { class: 'input', 'data-role': 'rebate-rule-bp', placeholder: '例如 350', inputmode: 'numeric' }))),
          h('div', { class: 'demand-form__actions' }, btn('保存返点规则', 'channel-set-rebate-rule', {}, 'btn btn--sm btn--primary')))));
      frag.appendChild(sectionCard('返点流水（' + d.rebates.length + ' 条，含负向冲正）· 确认 / 结算',
        h('div', { class: 'channel-row__controls channel-row__controls--wrap' },
          h('input', { class: 'input input--sm', 'data-role': 'settle-batch-id', placeholder: '结算批次号（如 BATCH-A-1）', maxlength: '40' }),
          btn('批量结算全部待结算', 'channel-settle-all', {}, 'btn btn--sm btn--primary')),
        ...(d.rebates.length ? d.rebates.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).map((r) => h('div', { class: 'channel-row channel-row--rebate', 'data-role': 'channel-rebate-row', 'data-rebate': r.id, 'data-type': r.type, 'data-status': r.status },
          h('div', { class: 'channel-row__main' },
            h('strong', null, r.id + ' · ' + r.type + ' · ' + yuanText(r.amountCents) + ' 元'), ' ', badge(r.status + (r.status === 'pending-confirm' ? ' / 待确认' : r.status === 'pending-settle' ? ' / 待结算' : r.status === 'settled' ? ' / 已结算' : r.status === 'reversed' ? ' / 已冲正' : ''), r.type === 'reversal' ? 'warning' : (r.status === 'settled' ? 'success' : 'info')),
            h('div', { class: 'channel-muted' }, '订单 ' + r.orderId + ' / 行 ' + r.orderItemId + ' · 推荐人 ' + r.referrerMemberId + ' → 被推荐人 ' + r.referredMemberId + ' · 基数 ' + r.baseCents + ' 分 × ' + r.rateBp + 'bp · 规则 ' + ((r.ruleSnapshot || {}).ruleId || '—') + ' v' + ((r.ruleSnapshot || {}).ruleVersion || '—') + '（' + REBATE_SRC[(r.ruleSnapshot || {}).source] + '）'),
            r.type === 'reversal' ? h('div', { class: 'channel-muted channel-warn' }, '冲正原记录 ' + r.reversalOfId + ' · 退款 ' + (r.reversalOfRefundId || '—') + ' · 冲正前状态 ' + (r.originalStatusAtReversal || '—') + ' · 应收追偿 recoveryReceivable=' + String(r.recoveryReceivable) + ' · ' + (r.reason || '')) : null,
            Number(r.reversedCents || 0) > 0 ? h('div', { class: 'channel-muted channel-warn' }, '已冲正 ' + r.reversedCents + ' 分' + (r.recoveryReceivable ? '（已结算追偿）' : '') + (r.settlementBatchId ? ' · 结算批次 ' + r.settlementBatchId : '')) : null),
          h('div', { class: 'channel-row__controls' },
            (r.type === 'referral-l1' && r.status === 'pending-confirm') ? btn('确认返点', 'channel-confirm-rebate', { 'data-rebate': r.id }, 'btn btn--sm btn--primary') : null,
            (r.type === 'referral-l1' && r.status === 'pending-settle') ? btn('结算返点', 'channel-settle-rebate', { 'data-rebate': r.id }, 'btn btn--sm btn--primary') : null))) : [empty('暂无返点流水：支付带推荐人快照的渠道订单后自动生成（未支付/取消不生成）。')])));
      frag.appendChild(sectionCard('渠道采购单与退款（' + d.orders.length + '）· 按原订单快照冲正',
        h('p', { class: 'demand-page__hint' }, '退款仅限已支付/部分退款订单；refundId 幂等防重；行退款不超过剩余数量/净额；未结算返点追加负向 reversal（全额可置原状态 reversed），已结算返点保留 settled + 追加负向（recoveryReceivable=true）并累计 reversedCents；不删除/不改原金额。'),
        ...(d.orders.length ? d.orders.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).map((o) => h('div', { class: 'channel-row channel-row--order', 'data-role': 'channel-order-row', 'data-order': o.id, 'data-status': o.status },
          h('div', { class: 'channel-row__main' },
            h('strong', null, o.id + ' · ' + (o.buyerSubjectId || o.memberId) + ' · ' + yuanText(o.totalGrossCents) + ' 元'), ' ', badge(ORDER_STATUS[o.status] || o.status, o.status === 'paid' ? 'success' : (o.status === 'pending-payment' ? 'warning' : (o.status === 'cancelled' ? 'muted' : 'info'))),
            h('div', { class: 'channel-muted' }, '成员 ' + o.memberId + (o.operatorUserId ? ' · 操作员 ' + o.operatorUserId : '') + ' · 商家 ' + o.merchantId + ' · 优惠合计 ' + (o.discountTotalCents || 0) + ' 分 · 不含税合计 ' + (o.excludedTotalCents || 0) + ' 分 · 税额 ' + (o.taxCents || 0) + ' 分 · 含税成交 ' + o.totalGrossCents + ' 分 · 支付流水 ' + (o.paymentRef || '—')),
            ...o.items.map((it) => h('div', { class: 'channel-muted channel-line' }, 'L ' + it.lineId + ' ' + it.name + ' ×' + it.qty + ' · 零售 ' + it.retailUnitPriceCents + ' → 渠道价 ' + it.channelUnitPriceCents + '（' + PRICE_SRC[it.priceSource] + '，' + it.priceRuleId + '）×' + it.qty + ' − 优惠 ' + it.discountCents + '（行 ' + (it.lineDiscountCents || 0) + ' + 单摊 ' + (it.orderDiscountAllocCents || 0) + '）= 净额 ' + it.netGrossCents + ' · ' + (it.taxBasis === 'tax-included' ? '含税' : '不含税') + ' 名义' + it.nominalRateBp + '/实际' + it.actualRateBp + '/换算' + it.conversionRateBp + ' → 不含税 ' + it.excludedCents + ' + 税 ' + it.taxCents + ' = 含税成交 ' + it.grossIncludedCents + ' · 返点 ' + (it.rebateSource === 'none' ? '无' : (it.referrerMemberId + ' ' + it.rebateRateBp + 'bp（' + (REBATE_SRC[it.rebateSource] || it.rebateSource) + ' 规则 ' + it.rebateRuleId + ' v' + it.rebateRuleVersion + '）= ' + it.rebateAmountCents + ' 分（基数 ' + it.rebateBaseCents + '）')) + ' · 已退净额 ' + (it.refundedNetGrossCents || 0) + ' / 已冲正 ' + (it.reversedRebateCents || 0))),
            o.status === 'paid' || o.status === 'partially-refunded' ? h('div', { class: 'channel-refund-form', 'data-refund-order': o.id },
              h('div', { class: 'channel-form-grid' },
                field('退款类型', h('select', { class: 'input input--sm', 'data-refund-type': o.id }, opt('partial', '部分退款 partial'), opt('full', '全额退款 full'))),
                field('退款幂等号 refundId', h('input', { class: 'input input--sm', 'data-refund-id': o.id, placeholder: '例如 RF-' + o.id })),
                field('原因', h('input', { class: 'input input--sm', 'data-refund-reason': o.id, placeholder: '退款原因（选填）', maxlength: '80' }))),
              h('div', { class: 'channel-muted' }, '部分退款可填行号的数量或退款净额（分/grossCents）；留空的行不参与本次退款；full 退全部剩余行。'),
              ...o.items.filter((it) => it.netGrossCents - (it.refundedNetGrossCents || 0) > 0).map((it) => h('div', { class: 'channel-refund-line', 'data-refund-line': it.lineId },
                h('span', null, it.lineId + ' ' + it.name + '（剩余净额 ' + (it.netGrossCents - (it.refundedNetGrossCents || 0)) + ' 分 / 剩余数量 ' + (it.qty - (it.refundedQty || 0)) + '）'),
                h('input', { class: 'input input--sm', 'data-refund-qty': it.lineId, 'data-order': o.id, placeholder: '退数量 qty', inputmode: 'numeric' }),
                h('input', { class: 'input input--sm', 'data-refund-gross': it.lineId, 'data-order': o.id, placeholder: '或退净额（分）grossCents', inputmode: 'numeric' }))),
              h('div', { class: 'demand-form__actions' }, btn('执行退款 / 冲正', 'channel-refund', { 'data-order': o.id }, 'btn btn--sm btn--primary'))) : null),
          h('div', { class: 'channel-row__controls' }, o.status === 'pending-payment' ? btn('演示支付', 'channel-pay-order', { 'data-order': o.id }, 'btn btn--sm btn--primary') : null, o.status === 'pending-payment' ? btn('取消未支付', 'channel-cancel-order', { 'data-order': o.id }, 'btn btn--sm btn--ghost text-danger') : null))) : [empty('暂无渠道采购单。可在成员中心创建并支付演示订单。')])));
      if (d.refunds.length) {
        frag.appendChild(sectionCard('退款记录（' + d.refunds.length + '）',
          ...d.refunds.slice().reverse().map((rf) => h('div', { class: 'channel-row', 'data-role': 'channel-refund-row', 'data-refund': rf.refundId },
            h('div', { class: 'channel-row__main' },
              h('strong', null, rf.refundId + ' · ' + rf.orderId + ' · ' + rf.type),
              h('span', { class: 'channel-muted' },
                ' · ' + fmtTime(rf.createdAt) + ' · 行：' + rf.lineRefunds.map((l) => l.lineId + ' 净额退 ' + l.grossCents + ' 分/冲正 ' + (l.reversalCents || 0) + ' 分').join('；')
                + (rf.reversals && rf.reversals.length ? ' · 冲正流水 ' + rf.reversals.map((x) => x.rebateId + '(' + x.amountCents + ')' + (x.recoveryReceivable ? '应收追偿' : '')).join('、') : '')
                + (rf.reason ? ' · 原因：' + rf.reason : '')))))));
      }
  return frag;
}

export function renderMemberRebates(d) {
  const frag = h('div', { class: 'channel-tabview channel-member', 'data-tabview': 'rebates' });
    frag.appendChild(sectionCard('我的返点明细与冲正（' + d.myRebates.length + ' 条）',
      h('div', { class: 'demand-form__actions' }, btn('导出我的返点台账 CSV（仅本人）', 'channel-member-export-rebates', {}, 'btn btn--sm btn--secondary')),
      h('div', { class: 'channel-summary-row', 'data-role': 'channel-rebate-summary' }, h('span', null, '待确认 ' + yuanText(d.rebateSummary.pendingConfirmCents) + ' 元'), h('span', null, '待结算 ' + yuanText(d.rebateSummary.pendingSettleCents) + ' 元'), h('span', null, '已结算 ' + yuanText(d.rebateSummary.settledCents) + ' 元'), h('span', null, '已冲正 ' + yuanText(d.rebateSummary.reversedCents) + ' 元'), h('span', null, '已结算追偿应收 ' + yuanText(d.rebateSummary.recoveryReceivableCents) + ' 元')),
      h('p', { class: 'demand-page__hint' }, '仅显示当前成员作为「推荐人」的一级返点流水与负向冲正（我的返点，不展示他人返点/订单明细）；状态由商家确认/结算。'),
      d.myRebates.length ? h('div', { class: 'channel-table-wrap' }, h('table', { class: 'channel-table', 'data-role': 'channel-my-rebates-table' }, h('thead', null, h('tr', null, ...['流水ID', '类型', '订单/行', '被推荐人', '基数(分)', '比例(bp)', '金额(分)', '状态', '已冲正', '说明'].map((x) => h('th', null, x)))), h('tbody', null, ...d.myRebates.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).map((r) => h('tr', { 'data-role': 'channel-my-rebate-row', 'data-rebate': r.id, 'data-type': r.type }, h('td', null, r.id), h('td', null, r.type === 'reversal' ? '负向冲正 reversal' : '一级推荐 referral-l1'), h('td', null, r.orderId + ' / ' + r.orderItemId), h('td', null, r.referredMemberId), h('td', null, String(r.baseCents)), h('td', null, String(r.rateBp)), h('td', null, yuanText(r.amountCents)), h('td', null, REBATE_STATUS[r.status] || r.status), h('td', null, String(r.reversedCents || 0)), h('td', null, r.type === 'reversal' ? ('冲正原 ' + r.reversalOfId + ' · ' + (r.recoveryReceivable ? '已结算追偿应收' : '未结算冲回') + ' · 原状态 ' + r.originalStatusAtReversal) : (r.settlementBatchId ? '批次 ' + r.settlementBatchId : '—'))))))) : empty('暂无返点流水（成为推荐人且被推荐成员支付带返点快照的订单后生成；成为成员前的订单不生成）。')));
    const memberOrderCards = d.orders.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).map((o) => h('div', { class: 'channel-row channel-row--order', 'data-role': 'channel-member-order', 'data-order': o.id, 'data-status': o.status },
      h('div', { class: 'channel-row__main' },
        h('strong', null, o.id + ' · ' + yuanText(o.totalGrossCents) + ' 元'), ' ',
        badge(ORDER_STATUS[o.status] || o.status, o.status === 'paid' ? 'success' : (o.status === 'pending-payment' ? 'warning' : (o.status === 'cancelled' ? 'muted' : 'info'))),
        h('span', { class: 'channel-muted' }, ' · 商家 ' + o.merchantId + ' · 成员 ' + o.memberId + (o.operatorUserId ? ' / 操作员 ' + o.operatorUserId : '') + ' · 支付流水 ' + (o.paymentRef || '—')),
        ...o.items.map((it) => h('div', { class: 'channel-muted channel-line' }, it.lineId + ' ' + it.name + ' ×' + it.qty + ' · 渠道价 ' + it.channelUnitPriceCents + '（' + PRICE_SRC[it.priceSource] + '）×' + it.qty + ' − 优惠 ' + it.discountCents + ' = 净额 ' + it.netGrossCents + ' · ' + (it.taxBasis === 'tax-included' ? '含税' : '不含税') + ' 不含税 ' + it.excludedCents + ' + 税 ' + it.taxCents + ' = 含税成交 ' + it.grossIncludedCents + ' · 返点 ' + (it.rebateSource === 'none' ? '本单无返点' : (it.referrerMemberId + ' ' + it.rebateRateBp + 'bp（' + REBATE_SRC[it.rebateSource] + ' 规则 ' + it.rebateRuleId + ' v' + it.rebateRuleVersion + '）= ' + it.rebateAmountCents + ' 分')) + ' · 已退净额 ' + (it.refundedNetGrossCents || 0) + ' / 已冲正 ' + (it.reversedRebateCents || 0))),
      ),
      h('div', { class: 'channel-row__controls' },
        o.status === 'pending-payment' ? btn('演示支付', 'channel-pay-order', { 'data-order': o.id }, 'btn btn--sm btn--primary') : null,
        o.status === 'pending-payment' ? btn('取消', 'channel-cancel-order', { 'data-order': o.id }) : null,
        (o.status === 'paid' || o.status === 'partially-refunded') ? btn('成员侧演示全额退款', 'channel-member-refund-full', { 'data-order': o.id }, 'btn btn--sm btn--secondary') : null),
    ));
    frag.appendChild(sectionCard('我的渠道采购单（' + d.orders.length + '）· 演示支付 / 取消 / 全额退款',
      h('p', { class: 'demand-page__hint' }, '渠道单货款归属商家（merchantId），不经过推荐人；订单逐行保存价格/税务/返点快照，后续改规则/等级不影响旧单。支付成功才生成一级返点；未支付取消不生成。'),
      ...(memberOrderCards.length ? memberOrderCards : [empty('暂无渠道采购单。可在上方选择商品创建。')])));
  return frag;
}
