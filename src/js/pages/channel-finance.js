/**
 * 渠道中心 · 「财务与结算」「税务配置」子页
 * 财务与结算：结算配置与批次快照 + 订单税务快照（逐行对账）+ 财务导出 CSV（返点台账/订单税务/审计日志）+ 本商家审计流水。
 * 税务配置：商家三率/默认返点配置 + 演示商品目录 + 商品级税配覆盖（生效窗口/当前生效解析/历史记录）。
 * 订单税务快照（逐行对账）归入「财务与结算」，与结算批次、财务导出、审计流水同页，避免税务页过长。
 */
import { h } from '../core/dom.js';
import channelApi from '../api/channel-api.js';
import { ORDER_STATUS, TAX_SRC, badge, btn, empty, field, fmtTime, kv, opt, sectionCard, yuanText } from './channel-ui.js';

export function renderMerchantFinance(d) {
  const frag = h('div', { class: 'channel-tabview channel-merchant', 'data-tabview': 'finance' });
      const sc = d.settlementConfig;
      frag.appendChild(sectionCard('结算配置与批次（历史批次 ' + d.settlementBatches.length + ' 批 / ' + yuanText(d.summary.settlementBatchTotalCents) + ' 元）· 仅本地演示配置登记，不接真实打款/提现',
        h('p', { class: 'demand-page__hint' }, '结算周期/方式/备注/是否允许成员申请变更推荐人；每笔或每批结算时把当时的结算配置、笔数、金额、操作人、时间写入 settlementBatches 与返点 settlementSnapshot，后续改配置不影响历史批次。'),
        h('div', { class: 'channel-form-grid' },
          field('结算周期', h('select', { class: 'input', 'data-role': 'settle-cfg-cycle' }, opt('weekly', '每周 weekly', sc.cycle === 'weekly'), opt('monthly', '每月 monthly', sc.cycle === 'monthly'), opt('manual', '手动 manual', sc.cycle === 'manual'))),
          field('结算方式', h('select', { class: 'input', 'data-role': 'settle-cfg-method' }, opt('offline-bank', '线下银行转账 offline-bank', sc.method === 'offline-bank'), opt('offline-cash', '线下现金 offline-cash', sc.method === 'offline-cash'), opt('other', '其他 other', sc.method === 'other'))),
          field('备注（≤200 字）', h('input', { class: 'input', 'data-role': 'settle-cfg-notes', value: sc.notes || '', placeholder: '例如 每月 25 日线下转账，不含手续费', maxlength: '200' })),
          h('div', { class: 'channel-check-row' }, h('label', { class: 'ent-check' }, h('input', { type: 'checkbox', 'data-role': 'settle-cfg-allow', checked: sc.allowReferralChangeRequest ? 'checked' : null }), h('span', null, '允许成员申请变更推荐人')))),
        h('div', { class: 'demand-form__actions' }, btn('保存结算配置', 'channel-configure-settlement', {}, 'btn btn--sm btn--primary')),
        kv('最近更新', (sc.updatedBy || '—') + ' · ' + fmtTime(sc.updatedAt)),
        h('h3', { class: 'demand-review__subtitle' }, '结算批次历史（含周期/方式/备注/笔数/金额/操作人/时间/返点流水）'),
        d.settlementBatches.length ? h('div', { class: 'channel-table-wrap', 'data-role': 'channel-settlement-batches-table' }, h('table', { class: 'channel-table' }, h('thead', null, h('tr', null, ...['批次号', '周期', '方式', '备注', '笔数', '金额(元)', '操作人', '结算时间', '返点流水'].map((x) => h('th', null, x)))), h('tbody', null, ...d.settlementBatches.slice().sort((a, b) => (b.settledAt || 0) - (a.settledAt || 0)).map((b) => h('tr', { 'data-role': 'channel-settlement-batch-row', 'data-batch': b.batchId }, h('td', null, b.batchId), h('td', null, b.cycle), h('td', null, b.method), h('td', null, b.notes || '—'), h('td', null, String(b.count)), h('td', null, yuanText(b.totalCents)), h('td', null, b.settledBy), h('td', null, fmtTime(b.settledAt)), h('td', null, (b.rebateIds || []).join('、'))))))) : empty('暂无结算批次：返点确认后点击「批量结算全部待结算」即生成批次快照。')));
      frag.appendChild(sectionCard('订单税务快照（' + d.orders.length + ' 单）· 每行 taxBasis / 三率 / 不含税 / 税额 / 含税成交 / 已退 / 已冲正',
        h('p', { class: 'demand-page__hint' }, '订单创建时按当时生效税配解析并逐行写入快照；后续税配/商家默认/商品税参变更或清除均不回溯历史订单与返点；退款按原快照比例回算。'),
        h('div', { class: 'channel-table-wrap', 'data-role': 'channel-tax-orders-table' }, h('table', { class: 'channel-table' }, h('thead', null, h('tr', null, ...['订单ID', '状态', '行', '商品', '数量', '净额(分)', '口径', '名义/实际/换算', '不含税(分)', '税额(分)', '含税成交(分)', '已退净额(分)', '已退不含税/税', '已冲正(分)', '税务来源', '税配ID'].map((x) => h('th', null, x)))), h('tbody', null, ...(d.orders.length ? d.orders.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).flatMap((o) => o.items.map((it) => h('tr', { 'data-role': 'channel-tax-order-row', 'data-order': o.id, 'data-line': it.lineId }, h('td', null, o.id), h('td', null, ORDER_STATUS[o.status] || o.status), h('td', null, it.lineId), h('td', null, it.name), h('td', null, String(it.qty)), h('td', null, String(it.netGrossCents)), h('td', null, it.taxBasis === 'tax-excluded' ? '不含税' : '含税'), h('td', null, it.nominalRateBp + ' / ' + it.actualRateBp + ' / ' + it.conversionRateBp), h('td', null, String(it.excludedCents)), h('td', null, String(it.taxCents)), h('td', null, String(it.grossIncludedCents)), h('td', null, String(it.refundedNetGrossCents || 0)), h('td', null, (it.refundedExcludedCents || 0) + ' / ' + (it.refundedTaxCents || 0)), h('td', null, String(it.reversedRebateCents || 0)), h('td', null, TAX_SRC[it.taxSource] || it.taxSource || '—'), h('td', null, it.taxConfigId || '—')))) : [h('tr', null, h('td', { colspan: '16' }, '暂无订单税务快照。'))]))))));
      frag.appendChild(sectionCard('财务导出（UTF-8 BOM · RFC4180 转义 · 分→元两位）',
        h('p', { class: 'demand-page__hint' }, '返点台账 / 订单税务快照 / 审计日志仅导出当前商家数据；CSV 采用 UTF-8 BOM + CRLF，字段含逗号/双引号/换行时自动加引号转义，自由文本做公式注入防护。点击按钮由浏览器生成并下载到本机（演示环境，不上传服务器）。'),
        h('div', { class: 'channel-row__controls channel-row__controls--wrap' },
          btn('导出返点台账 CSV', 'channel-export-csv', { 'data-kind': 'rebates' }, 'btn btn--sm btn--primary'),
          btn('导出订单税务 CSV', 'channel-export-csv', { 'data-kind': 'tax' }, 'btn btn--sm btn--primary'),
          btn('导出审计日志 CSV', 'channel-export-csv', { 'data-kind': 'audit' }, 'btn btn--sm btn--primary'))));
      frag.appendChild(sectionCard('审计流水（' + d.audit.length + ' 条）· 仅本商家',
        ...(d.audit.length ? d.audit.slice().reverse().map((x) => h('div', { class: 'channel-audit-row', 'data-role': 'channel-audit-row' },
          h('code', null, fmtTime(x.at)), ' ', badge(x.action, 'muted'), ' ',
          h('span', { class: 'channel-muted' }, 'actor=' + x.actor + ' · target=' + x.target + ' · ' + JSON.stringify(x.detail)))) : [empty('暂无审计记录。')])));
  return frag;
}

export function renderMerchantTax(d, ctx = {}) {
  const merchantId = ctx.merchantId || '';
  const frag = h('div', { class: 'channel-tabview channel-merchant', 'data-tabview': 'tax' });
      const td = d.taxDefaults;
      frag.appendChild(sectionCard('税务配置 · 三率独立（名义税率 / 实际适用税率 / 不含税换算率）',
        h('p', { class: 'demand-page__hint' }, '商品自身税务配置优先，缺省逐项继承商家（priceBasis/taxBasis）；含税：不含税=round(净额×10000/(10000+换算率))、税=净额−不含税、含税成交=净额；不含税：不含税=净额、税=round(不含税×实际税率/10000)、含税成交=不含税+税。不做税法推断。'),
        kv('当前商家', merchantId + ' · ' + d.merchant.name + ' · 渠道 ' + (d.merchant.channelEnabled ? '启用' : '停用')),
        kv('当前默认价格口径', td.priceBasis === 'tax-included' ? '含税 tax-included' : '不含税 tax-excluded'), kv('名义税率', td.nominalRateBp + ' bp'), kv('实际适用税率', td.actualRateBp + ' bp'), kv('不含税换算率', td.conversionRateBp + ' bp'), kv('默认返点比例', d.defaultRebateRateBp + ' bp'),
        h('div', { class: 'channel-form-grid' },
          field('价格口径', h('select', { class: 'input', 'data-role': 'cfg-basis' }, opt('tax-included', '含税 tax-included', td.priceBasis === 'tax-included'), opt('tax-excluded', '不含税 tax-excluded', td.priceBasis === 'tax-excluded'))),
          field('名义税率 bp', h('input', { class: 'input', 'data-role': 'cfg-nominal', value: String(td.nominalRateBp), inputmode: 'numeric' })),
          field('实际适用税率 bp', h('input', { class: 'input', 'data-role': 'cfg-actual', value: String(td.actualRateBp), inputmode: 'numeric' })),
          field('不含税换算率 bp', h('input', { class: 'input', 'data-role': 'cfg-conversion', value: String(td.conversionRateBp), inputmode: 'numeric' })),
          field('默认返点比例 bp', h('input', { class: 'input', 'data-role': 'cfg-default-rebate', value: String(d.defaultRebateRateBp), inputmode: 'numeric' }))),
        h('div', { class: 'demand-form__actions' }, btn('保存商家配置', 'channel-configure-merchant', {}, 'btn btn--sm btn--primary'), btn(d.merchant.channelEnabled ? '停用渠道' : '启用渠道', 'channel-toggle-channel', { 'data-enabled': d.merchant.channelEnabled ? '0' : '1' }))));
      frag.appendChild(sectionCard('演示商品目录（' + d.catalog.length + '）· 商品自身税率优先，缺省继承商家', h('div', { class: 'channel-table-wrap' }, h('table', { class: 'channel-table' }, h('thead', null, h('tr', null, ...['商品ID', '名称', '零售价(元)', '税务口径', '名义bp', '实际bp', '换算bp', '税务来源'].map((x) => h('th', null, x)))), h('tbody', null, ...d.catalog.map((p) => h('tr', null, h('td', null, p.productId), h('td', null, p.name), h('td', null, yuanText(p.retailPriceCents)), h('td', null, p.taxBasis || td.priceBasis), h('td', null, String(p.nominalRateBp !== undefined ? p.nominalRateBp : td.nominalRateBp)), h('td', null, String(p.actualRateBp !== undefined ? p.actualRateBp : td.actualRateBp)), h('td', null, String(p.conversionRateBp !== undefined ? p.conversionRateBp : td.conversionRateBp)), h('td', null, (p.taxBasis === undefined && p.actualRateBp === undefined && p.conversionRateBp === undefined) ? '继承商家' : '商品显式'))))))));
      const resolvedTaxRows = d.catalog.map((p) => { const tr = channelApi.resolveProductTax(merchantId, p.productId, Date.now()); return { p, t: tr.ok ? tr.data : null, err: tr.ok ? '' : tr.error.message }; });
      frag.appendChild(sectionCard('商品级税配覆盖（' + d.taxConfigs.length + ' 条）· 生效窗口 [effectiveFrom, effectiveTo)',
        h('p', { class: 'demand-page__hint' }, '生效窗口内商品税配覆盖商品固定税参与商家默认（优先级：商品税配覆盖 > 商品固定税参 > 商家默认）；清除只截断当前/待生效配置并保留历史记录，随后回退；下单时按下单时点解析并逐行快照，历史订单/返点不随税配变更。'),
        h('div', { class: 'channel-form-grid' },
          field('商品', h('select', { class: 'input', 'data-role': 'taxcfg-product' }, ...d.catalog.map((p) => opt(p.productId, p.productId + ' · ' + p.name)))),
          field('价格口径', h('select', { class: 'input', 'data-role': 'taxcfg-basis' }, opt('tax-included', '含税 tax-included'), opt('tax-excluded', '不含税 tax-excluded'))),
          field('名义税率 bp（留空继承）', h('input', { class: 'input', 'data-role': 'taxcfg-nominal', placeholder: '例如 900', inputmode: 'numeric' })),
          field('实际适用税率 bp（留空继承）', h('input', { class: 'input', 'data-role': 'taxcfg-actual', placeholder: '例如 600', inputmode: 'numeric' })),
          field('不含税换算率 bp（留空继承）', h('input', { class: 'input', 'data-role': 'taxcfg-conversion', placeholder: '例如 600', inputmode: 'numeric' })),
          field('生效起（毫秒时间戳，留空=保存时刻）', h('input', { class: 'input', 'data-role': 'taxcfg-from', placeholder: '留空=保存时刻起生效', inputmode: 'numeric' })),
          field('生效止（毫秒时间戳，留空=长期）', h('input', { class: 'input', 'data-role': 'taxcfg-to', placeholder: '留空=长期有效', inputmode: 'numeric' }))),
        h('div', { class: 'demand-form__actions' }, btn('保存商品税配覆盖', 'channel-set-tax-config', {}, 'btn btn--sm btn--primary'), btn('清除所选商品税配（回退）', 'channel-clear-tax-config', {}, 'btn btn--sm btn--ghost text-danger')),
        h('h3', { class: 'demand-review__subtitle' }, '当前生效税配（resolveProductTax 实时解析）'),
        h('div', { class: 'channel-table-wrap', 'data-role': 'channel-tax-effective' }, h('table', { class: 'channel-table' }, h('thead', null, h('tr', null, ...['商品ID', '名称', '当前口径', '名义bp', '实际bp', '换算bp', '来源', '配置ID'].map((x) => h('th', null, x)))), h('tbody', null, ...resolvedTaxRows.map(({ p, t, err }) => h('tr', { 'data-role': 'channel-tax-effective-row', 'data-product': p.productId }, h('td', null, p.productId), h('td', null, p.name), ...(t ? [h('td', { 'data-role': 'tax-effective-basis' }, t.taxBasis), h('td', null, String(t.nominalRateBp)), h('td', null, String(t.actualRateBp)), h('td', null, String(t.conversionRateBp)), h('td', null, TAX_SRC[t.source] || t.source), h('td', null, t.configId || '—')] : [h('td', { colspan: '6' }, err)])))))),
        h('h3', { class: 'demand-review__subtitle' }, '税配覆盖记录 / 历史窗口（含已清除、已作废）'),
        h('div', { class: 'channel-table-wrap', 'data-role': 'channel-tax-configs-table' }, h('table', { class: 'channel-table' }, h('thead', null, h('tr', null, ...['配置ID', '商品', '口径', '名义/实际/换算 bp', 'effectiveFrom', 'effectiveTo', '状态', '创建人/时间'].map((x) => h('th', null, x)))), h('tbody', null, ...(d.taxConfigs.length ? d.taxConfigs.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).map((c) => h('tr', { 'data-role': 'channel-tax-config-row', 'data-config': c.id, 'data-status': c.status || 'active' }, h('td', null, c.id), h('td', null, c.productId), h('td', null, c.taxBasis), h('td', null, c.nominalRateBp + ' / ' + c.actualRateBp + ' / ' + c.conversionRateBp), h('td', null, fmtTime(c.effectiveFrom)), h('td', null, c.effectiveTo === null || c.effectiveTo === undefined ? '长期' : fmtTime(c.effectiveTo)), h('td', null, c.status || 'active'), h('td', null, (c.createdBy || '') + ' · ' + fmtTime(c.createdAt)))) : [h('tr', null, h('td', { colspan: '8' }, '暂无商品税配覆盖（全部回退商品固定税参/商家默认）。'))]))))));
  return frag;
}
