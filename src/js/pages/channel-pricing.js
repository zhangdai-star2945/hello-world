/**
 * 渠道中心 · 「价格与等级」子页
 * 商家侧：等级（启停/编辑/新建）+ 价格规则（列表/新增，个人特殊 30 > 等级 20 > 商家默认 10）。
 * 成员侧：可采购商品与我的渠道价 + 创建渠道采购单（演示下单，金额整数分）。
 */
import { h } from '../core/dom.js';
import { PRICE_SRC, badge, btn, empty, field, fmtTime, opt, sectionCard, yuanText } from './channel-ui.js';

export function renderMerchantPricing(d) {
  const frag = h('div', { class: 'channel-tabview channel-merchant', 'data-tabview': 'pricing' });
      frag.appendChild(sectionCard('等级（' + d.levels.length + '）',
        h('p', { class: 'demand-page__hint' }, '等级价/等级返点优先级 20（低于个人特殊 30、高于商家默认 10）；停用等级后成员相关等级价/等级返点立即不生效（回退默认）；调整只影响新订单。'),
        ...d.levels.map((l) => h('div', { class: 'channel-level-block', 'data-level-block': l.id },
          h('div', { class: 'channel-row', 'data-role': 'channel-level-row', 'data-level': l.id, 'data-status': l.status },
            h('div', { class: 'channel-row__main' }, h('strong', null, l.name), ' ', badge(l.status === 'active' ? '启用' : '停用', l.status === 'active' ? 'success' : 'muted'), h('span', { class: 'channel-muted' }, ' ' + l.id + ' · code ' + l.code + ' · 等级返点 ' + (l.rebateRateBp === null ? '—' : l.rebateRateBp + 'bp') + ' · 等级价：' + (Object.keys(l.purchasePriceRules || {}).length ? Object.entries(l.purchasePriceRules).map(([k, v]) => k + '=' + yuanText(v) + '元').join('，') : '无'))),
            h('div', { class: 'channel-row__controls' }, btn(l.status === 'active' ? '停用等级' : '启用等级', 'channel-level-status', { 'data-level': l.id, 'data-status': l.status === 'active' ? 'disabled' : 'active' }))),
          h('details', { class: 'channel-subcard channel-level-edit', 'data-role': 'channel-level-edit', 'data-level': l.id },
            h('summary', { class: 'channel-edit-summary' }, '编辑等级（' + l.name + '）'),
            h('div', { class: 'channel-form-grid' },
              field('名称', h('input', { class: 'input', 'data-role': 'edit-level-name', 'data-level': l.id, value: l.name, maxlength: '40' })),
              field('编码', h('input', { class: 'input', 'data-role': 'edit-level-code', 'data-level': l.id, value: l.code, maxlength: '20' })),
              field('等级返点 bp（留空=不设）', h('input', { class: 'input', 'data-role': 'edit-level-rebate', 'data-level': l.id, value: l.rebateRateBp === null || l.rebateRateBp === undefined ? '' : String(l.rebateRateBp), inputmode: 'numeric' })),
              field('等级价（元；格式 商品ID=元,商品ID=元）', h('input', { class: 'input', 'data-role': 'edit-level-prices', 'data-level': l.id, value: Object.entries(l.purchasePriceRules || {}).map(([k, v]) => k + '=' + yuanText(v)).join(','), placeholder: '例如 p-a1=10.80,p-a2=47.00' }))),
            h('div', { class: 'demand-form__actions' }, btn('保存等级修改', 'channel-edit-level', { 'data-level': l.id }, 'btn btn--sm btn--primary'))))),
        h('div', { class: 'channel-subcard' }, h('h3', { class: 'demand-review__subtitle' }, '新建等级'),
          h('div', { class: 'channel-form-grid' },
            field('名称', h('input', { class: 'input', 'data-role': 'level-name', placeholder: '如 钻石渠道', maxlength: '40' })),
            field('编码', h('input', { class: 'input', 'data-role': 'level-code', placeholder: '如 DIAMOND', maxlength: '20' })),
            field('等级返点（bp，可选）', h('input', { class: 'input', 'data-role': 'level-rebate-bp', placeholder: '例如 350', inputmode: 'numeric' })),
            field('等级价（可选，元；格式 商品ID=元,商品ID=元）', h('input', { class: 'input', 'data-role': 'level-prices', placeholder: '例如 p-a1=10.80,p-a2=47.00' }))),
          h('div', { class: 'demand-form__actions' }, btn('新建等级', 'channel-create-level', {}, 'btn btn--sm btn--primary')))));
      frag.appendChild(sectionCard('价格规则（' + d.priceRules.length + '）· 优先级固定 个人特殊 30 > 等级 20 > 商家默认 10',
        h('p', { class: 'demand-page__hint' }, '同商品/同 key/同优先级生效期 [from,to) 不允许重叠（冲突拒绝）；默认规则 levelId/memberId 为空。'),
        h('div', { class: 'channel-table-wrap' }, h('table', { class: 'channel-table' }, h('thead', null, h('tr', null, ...['规则ID', '商品', '等级', '成员', '渠道价(元)', '优先级', '生效期'].map((x) => h('th', null, x)))), h('tbody', null, ...d.priceRules.map((r) => h('tr', { 'data-role': 'channel-price-rule-row', 'data-rule': r.id }, h('td', null, r.id), h('td', null, r.productId), h('td', null, r.levelId || '—'), h('td', null, r.memberId || '—'), h('td', null, yuanText(r.priceCents)), h('td', null, String(r.priority)), h('td', null, fmtTime(r.effectiveFrom) + ' ~ ' + (r.effectiveTo === null ? '∞' : fmtTime(r.effectiveTo)))))))),
        h('div', { class: 'channel-subcard' }, h('h3', { class: 'demand-review__subtitle' }, '新增价格规则（个人特殊 30 / 等级 20 / 默认 10）'),
          h('div', { class: 'channel-form-grid' },
            field('商品', h('select', { class: 'input', 'data-role': 'price-rule-product' }, ...d.catalog.map((p) => opt(p.productId, p.name)))),
            field('成员（个人特殊价，可选）', h('select', { class: 'input', 'data-role': 'price-rule-member' }, opt('', '不指定成员'), ...d.activeMembers.map((m) => opt(m.id, m.id + ' · ' + m.name)))),
            field('等级（等级价，可选；成员与等级二选一）', h('select', { class: 'input', 'data-role': 'price-rule-level' }, opt('', '不指定等级'), ...d.levels.map((l) => opt(l.id, l.name)))),
            field('渠道价（元）', h('input', { class: 'input', 'data-role': 'price-rule-yuan', placeholder: '例如 10.80', inputmode: 'decimal' }))),
          h('div', { class: 'demand-form__actions' }, btn('保存价格规则', 'channel-set-price-rule', {}, 'btn btn--sm btn--primary')))));
  return frag;
}

export function renderMemberPricing(d, ctx = {}) {
  const id = d.identity;
  const operatorUserId = ctx.operatorUserId || '';
  const frag = h('div', { class: 'channel-tabview channel-member', 'data-tabview': 'pricing' });
    frag.appendChild(sectionCard('可采购商品与我的渠道价（' + d.catalog.length + '）',
      h('p', { class: 'demand-page__hint' }, '按当前成员身份/等级/个人特殊价实时解析：个人特殊 30 > 等级 20 > 商家默认 10；价格在创建订单时写入快照，后续改价不影响旧单。'),
      h('div', { class: 'channel-table-wrap' }, h('table', { class: 'channel-table', 'data-role': 'channel-catalog-table' }, h('thead', null, h('tr', null, ...['商品ID', '名称', '零售价(元)', '我的渠道价(元)', '价格来源', '规则ID', '税务口径'].map((x) => h('th', null, x)))), h('tbody', null, ...d.catalog.map((c) => h('tr', { 'data-role': 'channel-catalog-row', 'data-product': c.productId }, h('td', null, c.productId), h('td', null, c.name), h('td', null, yuanText(c.retailPriceCents)), h('td', { 'data-role': 'channel-price-value' }, c.channelUnitPriceCents === null ? '不可采购' : yuanText(c.channelUnitPriceCents)), h('td', { 'data-role': 'channel-price-source' }, PRICE_SRC[c.priceSource] || c.priceSource), h('td', null, c.priceRuleId || '—'), h('td', null, c.taxBasis || '继承商家')))))),
      h('div', { class: 'channel-subcard' }, h('h3', { class: 'demand-review__subtitle' }, '创建渠道采购单（演示下单，金额整数分）'),
        (id.memberType === 'enterprise' || id.memberType === 'enterprise') ? h('p', { class: 'demand-page__hint' }, '企业成员须选择有效操作员（采购权限）；当前：' + (operatorUserId || '未选择操作员')) : null,
        h('div', { class: 'channel-form-grid' },
          field('商品', h('select', { class: 'input', 'data-role': 'member-order-product' }, ...d.catalog.map((c) => opt(c.productId, c.productId + ' · ' + c.name + (c.channelUnitPriceCents === null ? '（不可采购）' : '（¥' + yuanText(c.channelUnitPriceCents) + '）'))))),
          field('数量', h('input', { class: 'input', 'data-role': 'member-order-qty', value: '1', inputmode: 'numeric' })),
          field('行优惠（分，可选）', h('input', { class: 'input', 'data-role': 'member-order-line-discount', placeholder: '例如 100', inputmode: 'numeric' })),
          field('订单级优惠（分，可选，按行净额最大余数分摊）', h('input', { class: 'input', 'data-role': 'member-order-discount', placeholder: '例如 100', inputmode: 'numeric' }))),
        h('div', { class: 'demand-form__actions' }, btn('创建渠道采购单（待支付）', 'channel-create-order', {}, 'btn btn--sm btn--primary')))));
  return frag;
}
