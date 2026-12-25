/**
 * 渠道中心 · 平台视角子页（仅 platform 视角；商家/成员无权访问，由 pages/channel.js 拦截）
 * 概览：平台只读总览指标 + 隔离检查 + 异常订单/异常返点。
 * 平台管理：商家列表渠道启停（仅启停 + 写平台审计）+ 平台全量审计日志筛选（商家/动作/操作人/对象/关键字/条数）。
 */
import { h } from '../core/dom.js';
import { badge, btn, empty, field, fmtTime, metric, opt, sectionCard, yuanText } from './channel-ui.js';

export function renderPlatformOverview(d) {
  const frag = h('div', { class: 'channel-tabview channel-platform', 'data-tabview': 'overview' });
  const s = d.summary;
    frag.appendChild(h('section', { class: 'card channel-card channel-summary-card', 'data-role': 'platform-summary-cards' },
      h('div', { class: 'section__head' }, h('h2', { class: 'section__title' }, '平台总览（只读）· 演示平台管理员 u-platform-admin')),
      h('p', { class: 'demand-page__hint' }, '平台仅可查看商家渠道启停/成员数/订单数/返点净额/异常与隔离检查、启停渠道并写审计；不能修改商家价格、返点、成员、推荐关系、税参、结算配置。'),
      h('div', { class: 'channel-metric-grid' },
        metric('platformMerchants', '商家（启用 / 停用）', s.merchantCount + '（' + s.enabledCount + ' / ' + s.disabledCount + '）'),
        metric('platformMembers', '成员（有效）', s.memberCount + '（' + s.activeMemberCount + '）'),
        metric('platformOrders', '订单（已支付）', s.orderCount + '（' + s.paidOrderCount + '）'),
        metric('platformGmv', '含税 GMV', yuanText(s.gmvCents) + ' 元'),
        metric('platformRebateGross', '返点总额', yuanText(s.rebateGrossCents) + ' 元'),
        metric('platformReversal', '冲正金额', yuanText(s.reversalCents) + ' 元'),
        metric('platformRebateNet', '返点净额', yuanText(s.rebateNetCents) + ' 元'),
        metric('platformSettled', '已结算（原始）', yuanText(s.settledCents) + ' 元'),
        metric('platformRecovery', '已结算追偿应收', yuanText(s.recoveryReceivableCents) + ' 元'),
        metric('platformAnomalyOrders', '异常订单', String(s.anomalyOrderCount)),
        metric('platformAnomalyRebates', '异常返点', String(s.anomalyRebateCount)),
        metric('platformIsolation', '隔离检查异常', String(s.isolationIssueCount)))));
    frag.appendChild(sectionCard('隔离检查（' + d.isolation.issueCount + ' 项异常）· 跨商家引用 / 孤儿记录 / 金额不一致',
      h('p', { class: 'demand-page__hint' }, '对全量渠道数据执行只读隔离扫描：商家间引用、孤儿记录、订单/返点金额一致性、冲正完整性。正常数据应为 0 异常；发现异常仅展示与审计，平台不直接修数。'),
      d.isolation.issueCount === 0
        ? h('div', { class: 'channel-ok-banner', 'data-role': 'platform-isolation-ok' }, '✓ 隔离检查通过：0 异常（跨商家引用 0 / 孤儿记录 0 / 金额不一致 0）')
        : h('div', { class: 'channel-warn-banner', 'data-role': 'platform-isolation-issues' }, ...d.isolation.issues.map((x) => h('div', { class: 'channel-isolation-issue', 'data-role': 'platform-isolation-issue', 'data-code': x.code }, h('span', null, badge(x.code, 'warning'), ' · 商家 ' + (x.merchantId || '—') + ' · ' + x.entity + ' ' + (x.entityId || '') + '：' + x.message))))));
    frag.appendChild(sectionCard('异常订单（' + d.anomalies.orders.length + '）',
      ...(d.anomalies.orders.length ? d.anomalies.orders.map((x) => h('div', { class: 'channel-row', 'data-role': 'platform-anomaly-order', 'data-order': x.orderId, 'data-code': x.code }, h('div', { class: 'channel-row__main' }, h('strong', null, x.orderId + ' · ' + x.merchantId + ' · ' + x.code), ' ', badge('异常订单', 'warning'), h('div', { class: 'channel-muted' }, x.message)))) : [empty('无异常订单。')])));
    frag.appendChild(sectionCard('异常返点（' + d.anomalies.rebates.length + '）',
      ...(d.anomalies.rebates.length ? d.anomalies.rebates.map((x) => h('div', { class: 'channel-row', 'data-role': 'platform-anomaly-rebate', 'data-rebate': x.rebateId, 'data-code': x.code }, h('div', { class: 'channel-row__main' }, h('strong', null, x.rebateId + ' · 订单 ' + x.orderId + ' · ' + x.merchantId + ' · ' + x.code), ' ', badge('异常返点', 'warning'), h('div', { class: 'channel-muted' }, x.message)))) : [empty('无异常返点。')])));
  return frag;
}

export function renderPlatformAdmin(d, logsData, platformAuditFilter = {}) {
  const frag = h('div', { class: 'channel-tabview channel-platform', 'data-tabview': 'admin' });
    frag.appendChild(sectionCard('商家列表（' + d.merchants.length + '）· 渠道启停（仅启停 + 审计）',
      ...d.merchants.map((m) => h('div', { class: 'channel-row channel-row--merchant', 'data-role': 'platform-merchant-row', 'data-merchant': m.merchantId, 'data-enabled': m.channelEnabled ? '1' : '0' },
        h('div', { class: 'channel-row__main' },
          h('strong', null, m.merchantId + ' · ' + m.name), ' ', badge(m.channelEnabled ? '渠道启用' : '渠道停用', m.channelEnabled ? 'success' : 'muted'),
          h('div', { class: 'channel-muted' }, '成员 ' + m.memberCount + '（有效 ' + m.activeMemberCount + '）· 订单 ' + m.orderCount + '（已支付 ' + m.paidOrderCount + '）· GMV ' + yuanText(m.gmvCents) + ' 元 · 返点总额 ' + yuanText(m.rebateGrossCents) + ' 元 · 冲正 ' + yuanText(m.reversalCents) + ' 元 · 返点净额 ' + yuanText(m.rebateNetCents) + ' 元'),
          h('div', { class: 'channel-muted' }, '异常订单 ' + m.anomalyOrderCount + ' · 异常返点 ' + m.anomalyRebateCount + ' · 隔离问题 ' + m.anomalyIsolationCount + ' · 结算配置 ' + ((m.settlementConfig && m.settlementConfig.cycle) || '—') + ' / ' + ((m.settlementConfig && m.settlementConfig.method) || '—') + ' · 已结算追偿应收 ' + yuanText(m.recoveryReceivableCents) + ' 元')),
        h('div', { class: 'channel-row__controls' }, btn(m.channelEnabled ? '停用渠道' : '启用渠道', 'platform-toggle-channel', { 'data-merchant': m.merchantId, 'data-enabled': m.channelEnabled ? '0' : '1' }, 'btn btn--sm ' + (m.channelEnabled ? 'btn--ghost text-danger' : 'btn--primary')))))));
    const f = platformAuditFilter;
    frag.appendChild(sectionCard('平台审计日志（筛选结果 ' + (logsData ? logsData.total : 0) + ' / 全量 ' + (logsData ? logsData.totalAll : d.auditCount) + ' 条）',
      h('p', { class: 'demand-page__hint' }, '平台只读全量审计：可按商家、动作、操作人、对象、关键字、时间窗筛选，倒序展示（最新在前）。启停渠道的平台操作同样写入审计（platform.channel.enabled / disabled）。'),
      h('div', { class: 'channel-form-grid' },
        field('商家', h('select', { class: 'input', 'data-role': 'platform-audit-merchant' }, opt('', '全部商家', !f.merchantId), ...d.merchants.map((m) => opt(m.merchantId, m.merchantId + ' · ' + m.name, f.merchantId === m.merchantId)))),
        field('动作', h('select', { class: 'input', 'data-role': 'platform-audit-action' }, opt('', '全部动作', !f.action), ...(d.auditActions || []).map((a) => opt(a, a, f.action === a)))),
        field('操作人', h('input', { class: 'input', 'data-role': 'platform-audit-actor', value: f.actor || '', placeholder: '例如 u-bob / u-platform-admin', maxlength: '60' })),
        field('对象 target', h('input', { class: 'input', 'data-role': 'platform-audit-target', value: f.target || '', placeholder: '例如 taxcfg-1 / ord-1', maxlength: '80' })),
        field('关键字', h('input', { class: 'input', 'data-role': 'platform-audit-keyword', value: f.keyword || '', placeholder: '动作 / 操作人 / 对象 / 详情 JSON', maxlength: '80' })),
        field('条数上限', h('input', { class: 'input', 'data-role': 'platform-audit-limit', value: String(f.limit || 100), inputmode: 'numeric' }))),
      h('div', { class: 'demand-form__actions' }, btn('筛选审计', 'platform-filter-audit', {}, 'btn btn--sm btn--primary'), btn('清空筛选', 'platform-clear-audit', {}, 'btn btn--sm btn--secondary')),
      logsData && logsData.logs.length ? h('div', { 'data-role': 'platform-audit-logs' }, ...logsData.logs.map((x) => h('div', { class: 'channel-audit-row', 'data-role': 'platform-audit-row', 'data-action': x.action, 'data-merchant': x.merchantId }, h('code', null, fmtTime(x.at)), ' ', badge(x.action, 'muted'), ' ', h('span', { class: 'channel-muted' }, 'actor=' + x.actor + ' · merchant=' + x.merchantId + ' · target=' + x.target + ' · ' + JSON.stringify(x.detail))))) : [empty(logsData && logsData.total === 0 && logsData.totalAll > 0 ? '没有符合筛选条件的审计记录。' : '暂无审计记录。')]));
  return frag;
}
