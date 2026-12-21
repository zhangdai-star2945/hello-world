/**
 * 渠道与推荐返点（演示）· #/channel（task-79）
 * 独立渠道域 UI：商家后台（演示商家 A/B）+ 成员中心（演示成员，含企业操作员）。
 * 所有数据来自 api/channel-api.js → core/channel.js；不读写旧邀请/返利/零售订单键。
 */
import { h, qs, qsa, clear } from '../core/dom.js';
import channelApi, { CHANNEL_DEMO } from '../api/channel-api.js';
import toast from '../components/toast.js';

const A = 'm-demo-a'; const B = 'm-demo-b';
const PRICE_SRC = { special: '个人特殊价', level: '等级价', 'merchant-default': '商家默认价', none: '无', unavailable: '不可用' };
const REBATE_SRC = { special: '个人特殊返点', level: '等级返点', 'merchant-default': '商家默认返点', none: '无' };
const REBATE_STATUS = { 'pending-confirm': '待确认', 'pending-settle': '待结算', settled: '已结算', reversed: '已冲正', cancelled: '已取消' };
const ORDER_STATUS = { 'pending-payment': '待支付', paid: '已支付', cancelled: '已取消', 'partially-refunded': '部分退款', refunded: '已退款' };
const MEMBER_STATUS = { pending: '待审核', active: '有效', paused: '已暂停', terminated: '已终止' };
const TAX_SRC = { 'product-config': '商品税配覆盖', product: '商品固定税参', 'merchant-default': '继承商家默认' };
const REQ_STATUS = { pending: '待审核', approved: '已通过', rejected: '已拒绝', cancelled: '已取消' };
const PLATFORM_ACTOR = { role: 'platform', userId: 'u-platform-admin', name: '平台管理员（演示）' };
const TABS = [['review', '待审核申请'], ['members', '成员与权限'], ['levels', '等级与价格规则'], ['referrals', '推荐关系'], ['rebates', '返点规则与流水 / 退款'], ['tax', '税务与审计']];
const yuanToCents = (v) => { const raw = String(v === undefined || v === null ? '' : v).trim(); if (!/^\d+(\.\d{1,2})?$/.test(raw)) return NaN; return Math.round(Number(raw) * 100); };
const yuanText = (c) => (Number(c) / 100).toFixed(2);
const fmtTime = (ts) => { if (!ts) return '—'; const d = new Date(Number(ts)); const p = (x) => String(x).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()); };
const fmtBp = (bp) => (Number(bp) / 100).toFixed(2) + '%';
const badge = (text, tone = 'info') => h('span', { class: 'tag tag--' + tone }, text);
const btn = (label, action, attrs = {}, cls = 'btn btn--sm btn--secondary') => h('button', { type: 'button', class: cls, 'data-action': action, ...attrs }, label);
const opt = (value, label, selected) => h('option', { value, selected: selected ? 'selected' : null }, label);
const field = (label, control, hint) => h('label', { class: 'field channel-field' }, h('span', { class: 'field__label' }, label), control, hint ? h('span', { class: 'demand-page__hint' }, hint) : null);
const kv = (label, value) => h('p', { class: 'channel-kv' }, h('span', { class: 'channel-kv__k' }, label), h('span', { class: 'channel-kv__v' }, value));
const metric = (key, label, value) => h('div', { class: 'channel-metric', 'data-metric': key }, h('span', { class: 'channel-metric__k' }, label), h('strong', { class: 'channel-metric__v' }, value));
function saveCsvFile(filename, content) {
  try {
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8' }); // content 已含 U+FEFF（UTF-8 BOM 字节 EF BB BF）
    const url = URL.createObjectURL(blob); const a = document.createElement('a');
    a.href = url; a.download = filename; a.style.display = 'none'; document.body.appendChild(a); a.click();
    setTimeout(() => { try { document.body.removeChild(a); URL.revokeObjectURL(url); } catch (e) { /* 清理失败不影响下载 */ } }, 1500);
    return true;
  } catch (e) { return false; }
}

export function render() {
  return h('div', { class: 'page__content channel-page', 'data-role': 'channel-page' },
    h('section', { class: 'card channel-hero' },
      h('div', { class: 'section__head channel-hero__head' },
        h('h1', { class: 'section__title' }, '渠道与推荐返点（演示）'),
        h('div', { class: 'channel-view-switch' },
          h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'channel-view', 'data-view': 'merchant' }, '商家后台'),
          h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'channel-view', 'data-view': 'member' }, '成员中心'),
          h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'channel-view', 'data-view': 'platform' }, '平台后台'))),
      h('p', { class: 'demand-page__hint' }, '独立渠道域演示（M1 成员与商家隔离 + M2 渠道价/税务快照/商品税配生效窗口 + M3 一级推荐返点/推荐变更申请 + 结算配置与批次 + 平台只读总览/启停/审计 + CSV 导出）：不改动普通零售下单/支付/退款、旧邀请与返利。金额均为整数分演示，不接真实收款/开票/提现。'),
      h('div', { class: 'channel-identity-bar' },
        field('演示商家', h('select', { class: 'input', 'data-role': 'channel-merchant-select' })),
        h('label', { class: 'field channel-field', 'data-role': 'channel-member-picker' }, h('span', { class: 'field__label' }, '演示成员'), h('select', { class: 'input', 'data-role': 'channel-member-select' })),
        h('label', { class: 'field channel-field', 'data-role': 'channel-operator-picker' }, h('span', { class: 'field__label' }, '企业操作员'), h('select', { class: 'input', 'data-role': 'channel-operator-select' })),
        h('div', { class: 'channel-identity-note', 'data-role': 'channel-identity-note' }),
        h('div', { class: 'channel-identity-actions' }, btn('重置演示数据', 'channel-reset-demo', {}, 'btn btn--sm btn--ghost text-danger'))),
      h('div', { class: 'channel-tabs', 'data-role': 'channel-tabs' })),
    h('div', { class: 'channel-main', 'data-role': 'channel-main' }, h('div', { class: 'skeleton skeleton--row' })));
}

export function mount(el, params = {}) {
  let disposed = false;
  const query = (params && params.query) || {};
  let view = query.view === 'member' ? 'member' : 'merchant';
  let merchantId = query.merchant === B ? B : A;
  let memberId = query.member || 'u-alice';
  let operatorUserId = query.operator || '';
  let tab = 'review';
  let platformAuditFilter = { merchantId: '', action: '', actor: '', target: '', keyword: '', limit: 100 };
  const merchantSel = qs('[data-role="channel-merchant-select"]', el);
  const memberSel = qs('[data-role="channel-member-select"]', el);
  const operatorSel = qs('[data-role="channel-operator-select"]', el);
  const memberPicker = qs('[data-role="channel-member-picker"]', el);
  const operatorPicker = qs('[data-role="channel-operator-picker"]', el);
  const note = qs('[data-role="channel-identity-note"]', el);
  const merchantField = merchantSel ? merchantSel.closest('label') : null;
  const tabsHost = qs('[data-role="channel-tabs"]', el);
  const main = qs('[data-role="channel-main"]', el);
  const viewButtons = qsa('[data-action="channel-view"]', el);

  const merchantName = (id) => { const r = channelApi.getMerchantDashboard(id, id); return r.ok ? r.data.merchant.name : id; };
  const populateMerchants = () => { clear(merchantSel); [[A, merchantName(A)], [B, merchantName(B)]].forEach(([id, name]) => merchantSel.appendChild(opt(id, id + ' · ' + name, id === merchantId))); merchantSel.value = merchantId; };
  const populateMembers = () => {
    const dash = channelApi.getMerchantDashboard(merchantId, merchantId); const list = dash.ok ? dash.data.members : []; const ops = dash.ok ? dash.data.operators : [];
    clear(memberSel); list.forEach((m) => memberSel.appendChild(opt(m.id, m.id + ' · ' + m.name + '（' + (MEMBER_STATUS[m.status] || m.status) + '）', m.id === memberId))); if (!list.some((m) => m.id === memberId) && list.length) memberId = list[0].id; memberSel.value = memberId;
    const cur = list.find((m) => m.id === memberId);
    return cur ? { ...cur, operators: ops.filter((o) => o.memberId === cur.id) } : null;
  };
  const populateOperators = (member) => {
    clear(operatorSel); const isEnt = Boolean(member && (member.memberType === 'enterprise' || member.subjectType === 'enterprise'));
    const ops = isEnt ? (member.operators || []).filter((o) => o.status === 'active') : [];
    if (isEnt) { ops.forEach((o) => operatorSel.appendChild(opt(o.operatorUserId, o.operatorUserId + ' · ' + o.permissionScope.join('+'), o.operatorUserId === operatorUserId))); if (!ops.some((o) => o.operatorUserId === operatorUserId) && ops.length) operatorUserId = ops[0].operatorUserId; operatorSel.value = operatorUserId; }
    if (memberPicker) memberPicker.hidden = view !== 'member';
    if (operatorPicker) operatorPicker.hidden = view !== 'member' || !isEnt;
    return ops;
  };
  const paintHeader = () => {
    viewButtons.forEach((b) => { const on = b.dataset.view === view; b.className = 'btn btn--sm ' + (on ? 'btn--primary' : 'btn--secondary'); });
    populateMerchants();
    if (merchantField) merchantField.hidden = view === 'platform';
    const member = view === 'member' ? populateMembers() : null;
    if (view === 'member') populateOperators(member || {}); else { operatorSel.innerHTML = ''; if (memberPicker) memberPicker.hidden = true; if (operatorPicker) operatorPicker.hidden = true; }
    if (note) note.textContent = view === 'merchant' ? ('商家视角：' + merchantId + '（仅本商家数据；跨商家成员/订单/规则不可见）') : (view === 'platform' ? '平台视角：u-platform-admin（演示平台管理员）· 仅可查看商家渠道状态/异常/审计并启停渠道；不能修改商家价格、返点、成员、推荐、税参、结算' : ('成员视角：' + merchantId + ' / ' + memberId + (operatorUserId && operatorPicker && !operatorPicker.hidden ? ' / 操作员 ' + operatorUserId : '')));
    clear(tabsHost);
    if (view === 'merchant') TABS.forEach(([id, label]) => tabsHost.appendChild(h('button', { type: 'button', class: 'btn btn--sm ' + (tab === id ? 'btn--primary' : 'btn--secondary'), 'data-role': 'channel-tab', 'data-tab': id, 'data-action': 'channel-tab' }, label)));
  };

  const sectionCard = (title, ...children) => h('section', { class: 'card channel-card' }, h('div', { class: 'section__head' }, h('h2', { class: 'section__title' }, title)), ...children);
  const empty = (text) => h('p', { class: 'demand-page__hint channel-empty' }, text);

  /* ---------------- 商家后台渲染 ---------------- */
  const renderMerchant = (d) => {
    const frag = h('div', { class: 'channel-merchant' });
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
    if (tab === 'review') {
      const pending = d.pendingMembers; const eligibleRef = d.activeMembers.filter((m) => m.referralPermission); const levels = d.levels.filter((l) => l.status === 'active');
      frag.appendChild(sectionCard('待审核申请（' + pending.length + '）',
        h('p', { class: 'demand-page__hint' }, '申请 → pending → 商家审核通过（可设权限/等级/推荐人）或拒绝；通过后成员才能按渠道价采购，返点仅在支付成功后生成。'),
        ...(pending.length ? pending.map((m) => h('div', { class: 'channel-row channel-row--pending', 'data-role': 'channel-pending-row', 'data-member': m.id },
          h('div', { class: 'channel-row__main' },
            h('strong', null, m.name), ' ', badge('待审核', 'warning'), h('span', { class: 'channel-muted' }, ' ' + m.id + ' · ' + (m.memberType === 'enterprise' ? '企业成员' : '个人成员') + ' · subject ' + m.subjectId),
            h('div', { class: 'channel-muted' }, '申请权限：' + (m.purchasePermission ? '采购 ' : '') + (m.referralPermission ? '推荐' : '') + (m.pendingReferrerMemberId ? ' · 申请推荐人：' + m.pendingReferrerMemberId : ' · 无推荐人'))),
          h('div', { class: 'channel-row__controls' },
            h('select', { class: 'input input--sm', 'data-role': 'approve-level', 'data-member': m.id }, opt('', '不设等级（默认价）'), ...levels.map((l) => opt(l.id, l.name + '（' + l.id + '）', false))),
            h('select', { class: 'input input--sm', 'data-role': 'approve-referrer', 'data-member': m.id }, opt('', '不绑定推荐人'), ...eligibleRef.map((r) => opt(r.id, r.id + ' · ' + r.name, r.id === m.pendingReferrerMemberId))),
            h('input', { class: 'input input--sm', 'data-role': 'reject-reason', 'data-member': m.id, placeholder: '拒绝原因（拒绝时可选）', maxlength: '80' }),
            btn('通过', 'channel-approve', { 'data-member': m.id }, 'btn btn--sm btn--primary'),
            btn('拒绝', 'channel-reject', { 'data-member': m.id }, 'btn btn--sm btn--ghost text-danger')))) : empty('暂无待审核申请。可在下方模拟新申请。')),
        h('div', { class: 'channel-subcard' }, h('h3', { class: 'demand-review__subtitle' }, '模拟新申请（applyMember）'),
          h('div', { class: 'channel-form-grid' },
            field('主体类型', h('select', { class: 'input', 'data-role': 'apply-subjectType' }, opt('user', '个人 user'), opt('enterprise', '企业 enterprise'))),
            field('主体 ID（subjectId）', h('input', { class: 'input', 'data-role': 'apply-subjectId', placeholder: '例如 u-grace', maxlength: '40' })),
            field('申请人名称', h('input', { class: 'input', 'data-role': 'apply-name', placeholder: '例如 Grace（新成员）', maxlength: '60' })),
            field('成员类型', h('select', { class: 'input', 'data-role': 'apply-memberType' }, opt('personal', '个人 personal'), opt('enterprise', '企业 enterprise'))),
            field('推荐人（可选）', h('select', { class: 'input', 'data-role': 'apply-referrer' }, opt('', '不指定推荐人'), ...eligibleRef.map((r) => opt(r.id, r.id + ' · ' + r.name)))),
            h('div', { class: 'channel-check-row' }, h('label', { class: 'ent-check' }, h('input', { type: 'checkbox', 'data-role': 'apply-purchase', checked: 'checked' }), h('span', null, '申请采购权限')), h('label', { class: 'ent-check' }, h('input', { type: 'checkbox', 'data-role': 'apply-referral' }), h('span', null, '申请推荐权限')))),
          h('div', { class: 'demand-form__actions' }, btn('提交成员申请', 'channel-apply', {}, 'btn btn--sm btn--primary')))));
    }
    if (tab === 'members') {
      const products = d.catalog;
      frag.appendChild(sectionCard('成员与权限（' + d.members.length + '）',
        h('p', { class: 'demand-page__hint' }, '审核通过后的成员可按权限采购/推荐；暂停/终止/恢复保留全部历史；等级/个人特殊价/特殊返点、企业操作员授权撤销均写审计。'),
        ...d.members.map((m) => h('div', { class: 'channel-row channel-row--member', 'data-role': 'channel-member-row', 'data-member': m.id, 'data-status': m.status },
          h('div', { class: 'channel-row__main' },
            h('strong', null, m.name), ' ', badge(MEMBER_STATUS[m.status] || m.status, m.status === 'active' ? 'success' : (m.status === 'pending' ? 'warning' : 'muted')), h('span', { class: 'channel-muted' }, ' ' + m.id + ' · ' + m.memberType + ' · subject ' + m.subjectId + ' · 等级 ' + (m.levelId || '无') + ' · 推荐人 ' + (m.referrerMemberId || '无') + (m.specialRebateRateBp !== null && m.specialRebateRateBp !== undefined ? ' · 特殊返点 ' + m.specialRebateRateBp + 'bp' : '') + ' · 采购 ' + (m.purchasePermission ? '开' : '关') + ' / 推荐 ' + (m.referralPermission ? '开' : '关'))),
          h('div', { class: 'channel-row__controls' },
            (m.status === 'active' || m.status === 'paused') ? btn(m.status === 'paused' ? '恢复' : '暂停', 'channel-member-status', { 'data-member': m.id, 'data-status': m.status === 'paused' ? 'active' : 'paused' }) : null,
            (m.status === 'active' || m.status === 'paused') ? btn('终止', 'channel-member-status', { 'data-member': m.id, 'data-status': 'terminated' }, 'btn btn--sm btn--ghost text-danger') : null,
            m.status !== 'pending' ? h('select', { class: 'input input--sm', 'data-role': 'member-level-select', 'data-member': m.id }, opt('', '不设等级'), ...d.levels.map((l) => opt(l.id, l.name + (l.status === 'disabled' ? '（停用）' : ''), l.id === m.levelId))) : null,
            m.status !== 'pending' ? btn('设置等级', 'channel-assign-level', { 'data-member': m.id }) : null,
            m.status !== 'pending' ? btn('切换采购权限', 'channel-toggle-perm', { 'data-member': m.id, 'data-perm': 'purchase' }) : null,
            m.status !== 'pending' ? btn('切换推荐权限', 'channel-toggle-perm', { 'data-member': m.id, 'data-perm': 'referral' }) : null),
          (m.status !== 'pending' && m.status !== 'terminated') ? h('div', { class: 'channel-row__controls channel-row__controls--wrap', 'data-member': m.id },
            h('select', { class: 'input input--sm', 'data-role': 'special-price-product', 'data-member': m.id }, ...products.map((p) => opt(p.productId, p.name))),
            h('input', { class: 'input input--sm', 'data-role': 'special-price-yuan', 'data-member': m.id, placeholder: '个人特殊价（元）', inputmode: 'decimal' }),
            btn('设个人特殊价', 'channel-set-special-price', { 'data-member': m.id }),
            btn('清除特殊价', 'channel-set-special-price', { 'data-member': m.id, 'data-clear': '1' }),
            h('input', { class: 'input input--sm', 'data-role': 'special-rebate-bp', 'data-member': m.id, placeholder: '个人特殊返点（bp）', inputmode: 'numeric' }),
            btn('设特殊返点', 'channel-set-special-rebate', { 'data-member': m.id }),
            btn('清除特殊返点', 'channel-set-special-rebate', { 'data-member': m.id, 'data-clear': '1' })) : null,
          (m.memberType === 'enterprise' || m.subjectType === 'enterprise') ? h('div', { class: 'channel-operators', 'data-member': m.id },
            h('span', { class: 'channel-muted' }, '企业操作员：'),
            ...((d.operators.filter((o) => o.memberId === m.id)).length ? d.operators.filter((o) => o.memberId === m.id).map((o) => h('span', { class: 'channel-op' }, o.operatorUserId + ' [' + o.permissionScope.join('+') + '] ' + (o.status === 'active' ? '有效' : '已撤销') + ' ', o.status === 'active' ? btn('撤销', 'channel-revoke-operator', { 'data-operator': o.id }, 'btn btn--sm btn--ghost text-danger') : null)) : [h('span', { class: 'channel-muted' }, '暂无')]),
            h('span', { class: 'channel-op-add' }, h('input', { class: 'input input--sm', 'data-role': 'grant-operator-user', 'data-member': m.id, placeholder: '操作员用户ID 如 u-op4' }),
              h('label', { class: 'ent-check' }, h('input', { type: 'checkbox', 'data-role': 'grant-operator-scope', 'data-member': m.id, value: 'purchase', checked: 'checked' }), '采购'),
              h('label', { class: 'ent-check' }, h('input', { type: 'checkbox', 'data-role': 'grant-operator-scope', 'data-member': m.id, value: 'referral' }), '推荐'),
              btn('授权操作员', 'channel-grant-operator', { 'data-member': m.id }, 'btn btn--sm btn--primary'))) : null,
          h('div', { class: 'channel-row__meta' }, '创建 ' + fmtTime(m.createdAt) + ' · 更新 ' + fmtTime(m.updatedAt) + (m.statusReason ? ' · 原因：' + m.statusReason : ''))))));
    }
    if (tab === 'levels') {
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
    }
    if (tab === 'referrals') {
      const eligibleRef = d.activeMembers.filter((m) => m.referralPermission);
      frag.appendChild(sectionCard('推荐关系（' + d.referrals.length + '）· 一级直荐',
        h('p', { class: 'demand-page__hint' }, '同一被推荐人在同一商家最多 1 个 active 推荐人；解除/改绑只影响未来新订单（旧订单快照不变），不删除历史，不影响被推荐人成员/采购权限。推荐人必须 active 且开通推荐权限。'),
        ...(d.referrals.length ? d.referrals.map((r) => h('div', { class: 'channel-row', 'data-role': 'channel-referral-row', 'data-referral': r.id, 'data-status': r.status },
          h('div', { class: 'channel-row__main' }, h('strong', null, r.referrerMemberId + ' → ' + r.referredMemberId), ' ', badge(r.status === 'active' ? '有效' : '已解除', r.status === 'active' ? 'success' : 'muted'), h('span', { class: 'channel-muted' }, ' ' + r.id + ' · 绑定 ' + fmtTime(r.boundAt) + ' · 生效起 ' + fmtTime(r.effectiveFrom) + ' · 终止 ' + (r.effectiveTo ? fmtTime(r.effectiveTo) : '—') + (r.terminationReason ? ' · 原因：' + r.terminationReason : '') + ' · 历史 ' + ((r.history || []).length) + ' 条')),
          r.status === 'active' ? h('div', { class: 'channel-row__controls' }, h('input', { class: 'input input--sm', 'data-role': 'referral-reason', 'data-referral': r.id, placeholder: '解除原因（必填）', maxlength: '60' }), btn('解除推荐', 'channel-terminate-referral', { 'data-referral': r.id }, 'btn btn--sm btn--ghost text-danger')) : null)) : empty('暂无推荐关系。')),
        h('div', { class: 'channel-subcard' }, h('h3', { class: 'demand-review__subtitle' }, '绑定 / 改绑推荐人（同一被推荐人仅 1 个 active；改绑自动终止旧关系）'),
          h('div', { class: 'channel-form-grid' },
            field('被推荐成员', h('select', { class: 'input', 'data-role': 'rebind-referred' }, ...d.members.filter((m) => m.status !== 'pending').map((m) => opt(m.id, m.id + ' · ' + m.name)))),
            field('新推荐人（须 active + 推荐权限）', h('select', { class: 'input', 'data-role': 'rebind-referrer' }, opt('', '请选择推荐人'), ...eligibleRef.map((m) => opt(m.id, m.id + ' · ' + m.name)))),
            field('原因', h('input', { class: 'input', 'data-role': 'rebind-reason', placeholder: '改绑/绑定原因', maxlength: '80' }))),
          h('div', { class: 'demand-form__actions' }, btn('绑定 / 改绑推荐', 'channel-rebind-referral', {}, 'btn btn--sm btn--primary')))));
      const pendingReq = d.referralRequests.filter((q) => q.status === 'pending');
      frag.appendChild(sectionCard('推荐变更申请（待审核 ' + pendingReq.length + ' / 共 ' + d.referralRequests.length + '）· 成员本人/授权操作员提交 → 商家审核',
        h('p', { class: 'demand-page__hint' }, '审核通过即改绑推荐人：终止旧关系并新建 active 关系，只影响未来新订单；旧订单、旧返点快照与历史关系全部保留。拒绝保留审核人/时间/原因，审计可查 referralChange.request / approve / reject。'),
        ...(d.referralRequests.length ? d.referralRequests.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).map((q) => {
          const reqMember = d.members.find((m) => m.id === q.memberId);
          return h('div', { class: 'channel-row channel-row--request', 'data-role': 'channel-referral-request', 'data-request': q.id, 'data-status': q.status },
            h('div', { class: 'channel-row__main' },
              h('strong', null, q.id + ' · ' + q.memberId + (reqMember ? '（' + reqMember.name + '）' : '') + ' 申请改由 ' + q.requestedReferrerMemberId + ' 推荐'), ' ',
              badge(REQ_STATUS[q.status] || q.status, q.status === 'approved' ? 'success' : (q.status === 'pending' ? 'warning' : 'muted')),
              h('div', { class: 'channel-muted' }, '当前推荐人 ' + (q.currentReferrerMemberId || '无') + ' → 新推荐人 ' + q.requestedReferrerMemberId + ' · 申请原因：' + q.reason + ' · 提交 ' + fmtTime(q.createdAt) + ' · 提交人 ' + q.createdBy + (q.operatorUserId ? '（操作员）' : '')),
              q.reviewedBy ? h('div', { class: 'channel-muted' }, '审核人 ' + q.reviewedBy + ' · ' + fmtTime(q.reviewedAt) + ' · 审核原因：' + (q.reviewReason || '—') + (q.referralId ? ' · 新推荐关系 ' + q.referralId : '') + (q.previousReferralId ? ' · 原推荐关系 ' + q.previousReferralId : '')) : null),
            q.status === 'pending' ? h('div', { class: 'channel-row__controls' },
              h('input', { class: 'input input--sm', 'data-role': 'request-review-reason', 'data-request': q.id, placeholder: '审核原因（选填；拒绝留痕）', maxlength: '200' }),
              btn('通过并改绑', 'channel-review-request', { 'data-request': q.id, 'data-approve': '1' }, 'btn btn--sm btn--primary'),
              btn('拒绝', 'channel-review-request', { 'data-request': q.id, 'data-approve': '0' }, 'btn btn--sm btn--ghost text-danger')) : null);
        }) : [empty('暂无推荐变更申请。成员可在「成员中心 → 推荐关系与变更申请」提交。')])));
    }
    if (tab === 'rebates') {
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
            (r.type === 'referral-l1' && r.status === 'pending-settle') ? btn('结算返点', 'channel-settle-rebate', { 'data-rebate': r.id }, 'btn btn--sm btn--primary') : null))) : empty('暂无返点流水：支付带推荐人快照的渠道订单后自动生成（未支付/取消不生成）。'))));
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
          h('div', { class: 'channel-row__controls' }, o.status === 'pending-payment' ? btn('演示支付', 'channel-pay-order', { 'data-order': o.id }, 'btn btn--sm btn--primary') : null, o.status === 'pending-payment' ? btn('取消未支付', 'channel-cancel-order', { 'data-order': o.id }, 'btn btn--sm btn--ghost text-danger') : null))) : empty('暂无渠道采购单。可在成员中心创建并支付演示订单。'))));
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
    }
    if (tab === 'tax') {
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

      frag.appendChild(sectionCard('订单税务快照（' + d.orders.length + ' 单）· 每行 taxBasis / 三率 / 不含税 / 税额 / 含税成交 / 已退 / 已冲正',
        h('p', { class: 'demand-page__hint' }, '订单创建时按当时生效税配解析并逐行写入快照；后续税配/商家默认/商品税参变更或清除均不回溯历史订单与返点；退款按原快照比例回算。'),
        h('div', { class: 'channel-table-wrap', 'data-role': 'channel-tax-orders-table' }, h('table', { class: 'channel-table' }, h('thead', null, h('tr', null, ...['订单ID', '状态', '行', '商品', '数量', '净额(分)', '口径', '名义/实际/换算', '不含税(分)', '税额(分)', '含税成交(分)', '已退净额(分)', '已退不含税/税', '已冲正(分)', '税务来源', '税配ID'].map((x) => h('th', null, x)))), h('tbody', null, ...(d.orders.length ? d.orders.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).flatMap((o) => o.items.map((it) => h('tr', { 'data-role': 'channel-tax-order-row', 'data-order': o.id, 'data-line': it.lineId }, h('td', null, o.id), h('td', null, ORDER_STATUS[o.status] || o.status), h('td', null, it.lineId), h('td', null, it.name), h('td', null, String(it.qty)), h('td', null, String(it.netGrossCents)), h('td', null, it.taxBasis === 'tax-excluded' ? '不含税' : '含税'), h('td', null, it.nominalRateBp + ' / ' + it.actualRateBp + ' / ' + it.conversionRateBp), h('td', null, String(it.excludedCents)), h('td', null, String(it.taxCents)), h('td', null, String(it.grossIncludedCents)), h('td', null, String(it.refundedNetGrossCents || 0)), h('td', null, (it.refundedExcludedCents || 0) + ' / ' + (it.refundedTaxCents || 0)), h('td', null, String(it.reversedRebateCents || 0)), h('td', null, TAX_SRC[it.taxSource] || it.taxSource || '—'), h('td', null, it.taxConfigId || '—')))) : [h('tr', null, h('td', { colspan: '16' }, '暂无订单税务快照。'))]))))));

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
    }
    return frag;
  };

  /* ---------------- 成员中心渲染 ---------------- */
  const renderMember = (d, merchantIdArg) => {
    const id = d.identity; const frag = h('div', { class: 'channel-member' });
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
    const candidates = d.referralCandidates || [];
    frag.appendChild(sectionCard('推荐关系与变更申请（当前推荐人：' + (d.currentReferrerMemberId || '无') + '）',
      h('p', { class: 'demand-page__hint' }, '按商家规则（allowReferralChangeRequest=' + String(d.referralChangeRequestEnabled) + '）成员本人或授权操作员可申请变更直接推荐人；新推荐人须同商家 active 且开通推荐权限；须经商家审核通过后生效，只影响未来新订单，历史订单/返点/推荐关系保留。'),
      d.referralChangeAllowed ? h('div', { class: 'channel-form-grid', 'data-role': 'channel-referral-change-form' },
        field('新推荐人', h('select', { class: 'input', 'data-role': 'member-change-referrer' }, opt('', candidates.length ? '请选择新推荐人' : '暂无可选推荐人', true), ...candidates.map((c) => opt(c.memberId, c.memberId + ' · ' + c.name)))),
        field('申请原因（必填 1–200 字）', h('input', { class: 'input', 'data-role': 'member-change-reason', placeholder: '例如 工作调动，申请改由新推荐人对接', maxlength: '200' }))) : empty(d.referralChangeRequestEnabled ? (d.identity.channelEnabled ? '当前成员状态不是 active，暂不可申请变更推荐人。' : '商家渠道已停用，暂不受理新的推荐变更申请。') : '商家已关闭「允许成员申请变更推荐人」，请联系商家直接处理。'),
      d.referralChangeAllowed ? h('div', { class: 'demand-form__actions' }, btn('提交推荐变更申请', 'channel-request-referral-change', {}, 'btn btn--sm btn--primary')) : null,
      d.referralRequests.length ? h('div', { class: 'channel-table-wrap' }, h('table', { class: 'channel-table', 'data-role': 'channel-my-referral-requests' }, h('thead', null, h('tr', null, ...['申请ID', '状态', '原推荐人', '申请改由', '申请原因', '提交时间', '审核人', '审核时间', '审核原因'].map((x) => h('th', null, x)))), h('tbody', null, ...d.referralRequests.map((q) => h('tr', { 'data-role': 'channel-my-request-row', 'data-request': q.id, 'data-status': q.status }, h('td', null, q.id), h('td', null, REQ_STATUS[q.status] || q.status), h('td', null, q.currentReferrerMemberId || '无'), h('td', null, q.requestedReferrerMemberId), h('td', null, q.reason), h('td', null, fmtTime(q.createdAt)), h('td', null, q.reviewedBy || '—'), h('td', null, q.reviewedAt ? fmtTime(q.reviewedAt) : '—'), h('td', null, q.reviewReason || '—')))))) : empty('暂无推荐变更申请记录。')));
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
    frag.appendChild(sectionCard('我的返点明细与冲正（' + d.myRebates.length + ' 条）',
      h('div', { class: 'demand-form__actions' }, btn('导出我的返点台账 CSV（仅本人）', 'channel-member-export-rebates', {}, 'btn btn--sm btn--secondary')),
      h('div', { class: 'channel-summary-row', 'data-role': 'channel-rebate-summary' }, h('span', null, '待确认 ' + yuanText(d.rebateSummary.pendingConfirmCents) + ' 元'), h('span', null, '待结算 ' + yuanText(d.rebateSummary.pendingSettleCents) + ' 元'), h('span', null, '已结算 ' + yuanText(d.rebateSummary.settledCents) + ' 元'), h('span', null, '已冲正 ' + yuanText(d.rebateSummary.reversedCents) + ' 元'), h('span', null, '已结算追偿应收 ' + yuanText(d.rebateSummary.recoveryReceivableCents) + ' 元')),
      h('p', { class: 'demand-page__hint' }, '仅显示当前成员作为「推荐人」的一级返点流水与负向冲正（我的返点，不展示他人返点/订单明细）；状态由商家确认/结算。'),
      d.myRebates.length ? h('div', { class: 'channel-table-wrap' }, h('table', { class: 'channel-table', 'data-role': 'channel-my-rebates-table' }, h('thead', null, h('tr', null, ...['流水ID', '类型', '订单/行', '被推荐人', '基数(分)', '比例(bp)', '金额(分)', '状态', '已冲正', '说明'].map((x) => h('th', null, x)))), h('tbody', null, ...d.myRebates.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).map((r) => h('tr', { 'data-role': 'channel-my-rebate-row', 'data-rebate': r.id, 'data-type': r.type }, h('td', null, r.id), h('td', null, r.type === 'reversal' ? '负向冲正 reversal' : '一级推荐 referral-l1'), h('td', null, r.orderId + ' / ' + r.orderItemId), h('td', null, r.referredMemberId), h('td', null, String(r.baseCents)), h('td', null, String(r.rateBp)), h('td', null, yuanText(r.amountCents)), h('td', null, REBATE_STATUS[r.status] || r.status), h('td', null, String(r.reversedCents || 0)), h('td', null, r.type === 'reversal' ? ('冲正原 ' + r.reversalOfId + ' · ' + (r.recoveryReceivable ? '已结算追偿应收' : '未结算冲回') + ' · 原状态 ' + r.originalStatusAtReversal) : (r.settlementBatchId ? '批次 ' + r.settlementBatchId : '—'))))))) : empty('暂无返点流水（成为推荐人且被推荐成员支付带返点快照的订单后生成；成为成员前的订单不生成）。')));
    frag.appendChild(sectionCard('我直接推荐的成员（' + d.directReferrals.length + '）与有限业绩',
      h('p', { class: 'demand-page__hint' }, '仅直接推荐（一级），不返回间接成员；业绩仅汇总订单数/GMV/不含税采购额，不返回被推荐人的订单明细、地址、电话。'),
      d.directReferrals.length ? h('div', { class: 'channel-direct-grid' }, ...d.directReferrals.map((r) => { const p = d.referralPerformance.byReferredMember.find((x) => x.referredMemberId === r.referredMemberId) || { orderCount: 0, gmvCents: 0, excludedPurchaseCents: 0 }; return h('div', { class: 'channel-direct-card', 'data-role': 'channel-direct-referral', 'data-referred': r.referredMemberId }, h('strong', null, r.referredName + '（' + r.referredMemberId + '）'), ' ', badge(r.status === 'active' ? '直接推荐·有效' : '直接推荐·已解除', r.status === 'active' ? 'success' : 'muted'), h('div', { class: 'channel-muted' }, '绑定 ' + fmtTime(r.boundAt) + (r.effectiveTo ? ' · 终止 ' + fmtTime(r.effectiveTo) : '') + (r.terminationReason ? ' · 原因：' + r.terminationReason : '')), h('div', { class: 'channel-muted' }, '订单数 ' + p.orderCount + ' · GMV ' + yuanText(p.gmvCents) + ' 元 · 不含税采购额 ' + yuanText(p.excludedPurchaseCents) + ' 元')); })) : empty('暂无直接推荐成员。'),
      h('div', { class: 'channel-summary-row', 'data-role': 'channel-performance-summary' }, h('span', null, '直接推荐 ' + d.referralPerformance.referredMemberCount + ' 人（有效 ' + d.referralPerformance.activeReferredCount + '）'), h('span', null, '订单数 ' + d.referralPerformance.orderCount), h('span', null, 'GMV ' + yuanText(d.referralPerformance.gmvCents) + ' 元'), h('span', null, '不含税采购额 ' + yuanText(d.referralPerformance.excludedPurchaseCents) + ' 元'))));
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
  };

  /* ---------------- 平台后台渲染（只读总览 + 启停 + 审计筛选） ---------------- */
  const renderPlatform = (d, logsData) => {
    const frag = h('div', { class: 'channel-platform' });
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
    frag.appendChild(sectionCard('商家列表（' + d.merchants.length + '）· 渠道启停（仅启停 + 审计）',
      ...d.merchants.map((m) => h('div', { class: 'channel-row channel-row--merchant', 'data-role': 'platform-merchant-row', 'data-merchant': m.merchantId, 'data-enabled': m.channelEnabled ? '1' : '0' },
        h('div', { class: 'channel-row__main' },
          h('strong', null, m.merchantId + ' · ' + m.name), ' ', badge(m.channelEnabled ? '渠道启用' : '渠道停用', m.channelEnabled ? 'success' : 'muted'),
          h('div', { class: 'channel-muted' }, '成员 ' + m.memberCount + '（有效 ' + m.activeMemberCount + '）· 订单 ' + m.orderCount + '（已支付 ' + m.paidOrderCount + '）· GMV ' + yuanText(m.gmvCents) + ' 元 · 返点总额 ' + yuanText(m.rebateGrossCents) + ' 元 · 冲正 ' + yuanText(m.reversalCents) + ' 元 · 返点净额 ' + yuanText(m.rebateNetCents) + ' 元'),
          h('div', { class: 'channel-muted' }, '异常订单 ' + m.anomalyOrderCount + ' · 异常返点 ' + m.anomalyRebateCount + ' · 隔离问题 ' + m.anomalyIsolationCount + ' · 结算配置 ' + ((m.settlementConfig && m.settlementConfig.cycle) || '—') + ' / ' + ((m.settlementConfig && m.settlementConfig.method) || '—') + ' · 已结算追偿应收 ' + yuanText(m.recoveryReceivableCents) + ' 元')),
        h('div', { class: 'channel-row__controls' }, btn(m.channelEnabled ? '停用渠道' : '启用渠道', 'platform-toggle-channel', { 'data-merchant': m.merchantId, 'data-enabled': m.channelEnabled ? '0' : '1' }, 'btn btn--sm ' + (m.channelEnabled ? 'btn--ghost text-danger' : 'btn--primary')))))));
    frag.appendChild(sectionCard('异常订单（' + d.anomalies.orders.length + '）',
      ...(d.anomalies.orders.length ? d.anomalies.orders.map((x) => h('div', { class: 'channel-row', 'data-role': 'platform-anomaly-order', 'data-order': x.orderId, 'data-code': x.code }, h('div', { class: 'channel-row__main' }, h('strong', null, x.orderId + ' · ' + x.merchantId + ' · ' + x.code), ' ', badge('异常订单', 'warning'), h('div', { class: 'channel-muted' }, x.message)))) : [empty('无异常订单。')])));
    frag.appendChild(sectionCard('异常返点（' + d.anomalies.rebates.length + '）',
      ...(d.anomalies.rebates.length ? d.anomalies.rebates.map((x) => h('div', { class: 'channel-row', 'data-role': 'platform-anomaly-rebate', 'data-rebate': x.rebateId, 'data-code': x.code }, h('div', { class: 'channel-row__main' }, h('strong', null, x.rebateId + ' · 订单 ' + x.orderId + ' · ' + x.merchantId + ' · ' + x.code), ' ', badge('异常返点', 'warning'), h('div', { class: 'channel-muted' }, x.message)))) : [empty('无异常返点。')])));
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
      logsData && logsData.logs.length ? h('div', { 'data-role': 'platform-audit-logs' }, ...logsData.logs.map((x) => h('div', { class: 'channel-audit-row', 'data-role': 'platform-audit-row', 'data-action': x.action, 'data-merchant': x.merchantId }, h('code', null, fmtTime(x.at)), ' ', badge(x.action, 'muted'), ' ', h('span', { class: 'channel-muted' }, 'actor=' + x.actor + ' · merchant=' + x.merchantId + ' · target=' + x.target + ' · ' + JSON.stringify(x.detail))))) : [empty(logsData && logsData.total === 0 ? '没有符合筛选条件的审计记录。' : '暂无审计记录。')]));
    return frag;
  };

  const refresh = () => {
    if (disposed) return;
    paintHeader();
    clear(main);
    try {
      if (view === 'merchant') {
        const res = channelApi.getMerchantDashboard(merchantId, merchantId);
        if (!res.ok) { main.appendChild(sectionCard('加载失败', empty(res.error.message))); return; }
        main.appendChild(renderMerchant(res.data));
      } else if (view === 'member') {
        let res = channelApi.getMemberDashboard(merchantId, memberId, operatorUserId || undefined);
        if (!res.ok && operatorUserId) { res = channelApi.getMemberDashboard(merchantId, memberId); operatorUserId = ''; }
        if (!res.ok) { main.appendChild(sectionCard('加载失败', empty(res.error.message))); return; }
        main.appendChild(renderMember(res.data, merchantId));
      } else {
        const res = channelApi.getPlatformDashboard(PLATFORM_ACTOR);
        if (!res.ok) { main.appendChild(sectionCard('加载失败', empty(res.error.message))); return; }
        const logsRes = channelApi.getPlatformAuditLogs(PLATFORM_ACTOR, platformAuditFilter);
        if (!logsRes.ok) { main.appendChild(sectionCard('加载失败', empty(logsRes.error.message))); return; }
        main.appendChild(renderPlatform(res.data, logsRes.data));
      }
    } catch (e) { main.appendChild(sectionCard('页面异常', empty(String(e && e.message || e)))); }
  };

  const failToast = (res) => { toast.error((res && res.error && res.error.message) || '操作失败'); };
  const okToast = (msg) => toast.success(msg);
  const rowVal = (sel, attr, key) => { const n = qs('[' + attr + '="' + key + '"] ' + sel, main) || qs(sel + '[' + attr + '="' + key + '"]', main); return n ? String(n.value || '').trim() : ''; };
  const qv = (sel) => { const n = qs(sel, main) || qs(sel, el); return n ? String(n.value || '').trim() : ''; };
  const qc = (sel) => { const n = qs(sel, main) || qs(sel, el); return Boolean(n && n.checked); };

  const onClick = async (event) => {
    const target = event.target && event.target.closest ? event.target.closest('[data-action]') : null; if (!target || disposed) return;
    const action = target.dataset.action; const actor = view === 'merchant' ? merchantId : (operatorUserId || memberId);
    let res = null; let msg = '';
    try {
      if (action === 'channel-view') { view = target.dataset.view; paintHeader(); refresh(); return; }
      if (action === 'channel-tab') { tab = target.dataset.tab; refresh(); return; }
      if (action === 'channel-reset-demo') { res = channelApi.resetChannelDemo(); if (res.ok) { view = 'merchant'; merchantId = A; memberId = 'u-alice'; operatorUserId = ''; tab = 'review'; platformAuditFilter = { merchantId: '', action: '', actor: '', target: '', keyword: '', limit: 100 }; okToast('演示数据已重置为种子状态'); refresh(); } else failToast(res); return; }
      if (action === 'channel-apply') {
        res = channelApi.applyMember({ merchantId, subjectType: qv('[data-role="apply-subjectType"]'), subjectId: qv('[data-role="apply-subjectId"]'), memberType: qv('[data-role="apply-memberType"]'), name: qv('[data-role="apply-name"]'), requestedPermissions: { purchasePermission: qc('[data-role="apply-purchase"]'), referralPermission: qc('[data-role="apply-referral"]') }, referrerMemberId: qv('[data-role="apply-referrer"]') || undefined, actor });
        if (res.ok) { okToast('成员申请已提交（待审核）：' + res.data.member.id); refresh(); } else failToast(res); return;
      }
      if (action === 'channel-approve') {
        const mid = target.dataset.member; const level = (qs('[data-role="approve-level"][data-member="' + mid + '"]', main) || {}).value || '';
        const ref = (qs('[data-role="approve-referrer"][data-member="' + mid + '"]', main) || {}).value || '';
        res = channelApi.reviewApplication(merchantId, mid, { approve: true, levelId: level || undefined, referrerMemberId: ref || undefined, actor });
        if (res.ok) { okToast('已通过申请：' + mid + (res.data.referral ? '，并绑定推荐人 ' + res.data.referral.referrerMemberId : '')); refresh(); } else failToast(res); return;
      }
      if (action === 'channel-reject') {
        const mid = target.dataset.member; const reason = (qs('[data-role="reject-reason"][data-member="' + mid + '"]', main) || {}).value || '资料不完整';
        res = channelApi.reviewApplication(merchantId, mid, { approve: false, reason, actor }); if (res.ok) { okToast('已拒绝申请：' + mid); refresh(); } else failToast(res); return;
      }
      if (action === 'channel-member-status') { res = channelApi.setMemberStatus(merchantId, target.dataset.member, target.dataset.status, { reason: target.dataset.status === 'active' ? '' : '商家演示操作：' + target.dataset.status, actor }); if (res.ok) { okToast('成员状态已更新：' + target.dataset.member + ' → ' + target.dataset.status); refresh(); } else failToast(res); return; }
      if (action === 'channel-assign-level') { const mid = target.dataset.member; const lv = (qs('[data-role="member-level-select"][data-member="' + mid + '"]', main) || {}).value || ''; res = channelApi.assignMemberLevel(merchantId, mid, lv || null, actor); if (res.ok) { okToast('已设置等级：' + mid + ' → ' + (lv || '无')); refresh(); } else failToast(res); return; }
      if (action === 'channel-toggle-perm') { const mid = target.dataset.member; const r = channelApi.getMerchantDashboard(merchantId, merchantId); const m = r.ok ? r.data.members.find((x) => x.id === mid) : null; if (!m) { toast.error('成员不存在'); return; } const patch = { actor }; if (target.dataset.perm === 'purchase') patch.purchasePermission = !m.purchasePermission; else patch.referralPermission = !m.referralPermission; res = channelApi.updateMemberPermissions(merchantId, mid, patch); if (res.ok) { okToast('权限已更新'); refresh(); } else failToast(res); return; }
      if (action === 'channel-set-special-price') { const mid = target.dataset.member; const pid = (qs('[data-role="special-price-product"][data-member="' + mid + '"]', main) || {}).value; let cents = null; if (target.dataset.clear !== '1') { cents = yuanToCents((qs('[data-role="special-price-yuan"][data-member="' + mid + '"]', main) || {}).value); if (!Number.isFinite(cents) || cents <= 0) { toast.error('请输入正确的个人特殊价（元，最多两位小数）'); return; } } res = channelApi.setMemberSpecialPrice(merchantId, mid, pid, cents, actor); if (res.ok) { okToast(cents === null ? '已清除个人特殊价' : '已设置个人特殊价：' + pid + ' = ¥' + yuanText(cents)); refresh(); } else failToast(res); return; }
      if (action === 'channel-set-special-rebate') { const mid = target.dataset.member; const raw = target.dataset.clear === '1' ? null : Number((qs('[data-role="special-rebate-bp"][data-member="' + mid + '"]', main) || {}).value); if (raw !== null && (!Number.isInteger(raw) || raw < 0 || raw > 10000)) { toast.error('个人特殊返点需为 0–10000 的整数 bp'); return; } res = channelApi.setMemberSpecialRebateRate(merchantId, mid, raw, actor); if (res.ok) { okToast(raw === null ? '已清除个人特殊返点' : '已设置个人特殊返点 ' + raw + 'bp'); refresh(); } else failToast(res); return; }
      if (action === 'channel-grant-operator') { const mid = target.dataset.member; const opUser = (qs('[data-role="grant-operator-user"][data-member="' + mid + '"]', main) || {}).value || ''; const scope = qsa('[data-role="grant-operator-scope"][data-member="' + mid + '"]', main).filter((x) => x.checked).map((x) => x.value); res = channelApi.grantOperator(merchantId, mid, opUser.trim(), scope, actor); if (res.ok) { okToast('已授权操作员 ' + res.data.operator.operatorUserId); refresh(); } else failToast(res); return; }
      if (action === 'channel-revoke-operator') { const r = channelApi.getMerchantDashboard(merchantId, merchantId); const op = r.ok ? r.data.operators.find((x) => x.id === target.dataset.operator) : null; res = channelApi.revokeOperator(merchantId, target.dataset.operator, actor); if (res.ok) { okToast('已撤销操作员 ' + (op ? op.operatorUserId : '')); refresh(); } else failToast(res); return; }
      if (action === 'channel-level-status') { res = channelApi.setLevelStatus(merchantId, target.dataset.level, target.dataset.status, actor); if (res.ok) { okToast('等级状态已更新：' + target.dataset.level + ' → ' + target.dataset.status); refresh(); } else failToast(res); return; }
      if (action === 'channel-create-level') { let rules = {}; const raw = qv('[data-role="level-prices"]'); if (raw) { for (const pair of raw.split(/[,，]/)) { const [pid, yuan] = pair.split('='); if (!pid || !yuan) { toast.error('等级价格式应为 商品ID=元,商品ID=元'); return; } const c = yuanToCents(yuan.trim()); if (!Number.isFinite(c) || c <= 0) { toast.error('等级价格式或金额非法'); return; } rules[pid.trim()] = c; } } const bp = qv('[data-role="level-rebate-bp"]'); res = channelApi.createLevel(merchantId, { name: qv('[data-role="level-name"]'), code: qv('[data-role="level-code"]') || qv('[data-role="level-name"]'), purchasePriceRules: rules, rebateRateBp: bp === '' ? null : Number(bp), actor }); if (res.ok) { okToast('已新建等级：' + res.data.level.name); refresh(); } else failToast(res); return; }
      if (action === 'channel-set-price-rule') { const memberIdSel = qv('[data-role="price-rule-member"]') || null; const levelSel = memberIdSel ? null : (qv('[data-role="price-rule-level"]') || null); const cents = yuanToCents(qv('[data-role="price-rule-yuan"]')); if (!Number.isFinite(cents) || cents <= 0) { toast.error('请输入正确的渠道价（元）'); return; } res = channelApi.setPriceRule({ merchantId, productId: qv('[data-role="price-rule-product"]'), memberId: memberIdSel || undefined, levelId: levelSel || undefined, priceCents: cents, actor }); if (res.ok) { okToast('价格规则已保存：' + res.data.rule.id); refresh(); } else failToast(res); return; }
      if (action === 'channel-set-rebate-rule') { const memberSel = qv('[data-role="rebate-rule-member"]') || null; const levelSel = memberSel ? null : (qv('[data-role="rebate-rule-level"]') || null); const bpRaw = qv('[data-role="rebate-rule-bp"]'); const bp = Number(bpRaw); if (bpRaw === '' || !Number.isInteger(bp) || bp < 0 || bp > 10000) { toast.error('返点比例需为 0–10000 的整数 bp'); return; } res = channelApi.setRebateRule({ merchantId, memberId: memberSel || undefined, levelId: levelSel || undefined, rebateRateBp: bp, actor }); if (res.ok) { okToast('返点规则已保存：' + res.data.rule.id + ' v' + res.data.rule.ruleVersion); refresh(); } else failToast(res); return; }
      if (action === 'channel-terminate-referral') { const rid = target.dataset.referral; const reason = (qs('[data-role="referral-reason"][data-referral="' + rid + '"]', main) || {}).value || ''; res = channelApi.terminateReferral(merchantId, rid, { reason, actor }); if (res.ok) { okToast('推荐关系已解除（仅影响未来新订单）'); refresh(); } else failToast(res); return; }
      if (action === 'channel-rebind-referral') { res = channelApi.rebindReferral(merchantId, qv('[data-role="rebind-referred"]'), qv('[data-role="rebind-referrer"]'), { reason: qv('[data-role="rebind-reason"]') || '商家改绑', actor }); if (res.ok) { okToast('已绑定/改绑推荐人：' + res.data.referral.referrerMemberId + ' → ' + res.data.referral.referredMemberId); refresh(); } else failToast(res); return; }
      if (action === 'channel-confirm-rebate') { res = channelApi.confirmRebate(target.dataset.rebate, { actor, merchantId }); if (res.ok) { okToast('返点已确认，待结算'); refresh(); } else failToast(res); return; }
      if (action === 'channel-settle-rebate') { const batchId = (qs('[data-role="settle-batch-id"]', main) || {}).value || undefined; res = channelApi.settleRebate(target.dataset.rebate, { batchId, actor, merchantId }); if (res.ok) { okToast('返点已结算，批次 ' + res.data.batchId); refresh(); } else failToast(res); return; }
      if (action === 'channel-settle-all') { const batchId = (qs('[data-role="settle-batch-id"]', main) || {}).value || undefined; res = channelApi.settleRebates(merchantId, null, { batchId, actor }); if (res.ok) { okToast('批量结算 ' + res.data.count + ' 条，批次 ' + res.data.batchId); refresh(); } else failToast(res); return; }
      if (action === 'channel-refund' || action === 'channel-member-refund-full') {
        const oid = target.dataset.order; let payload = null;
        if (action === 'channel-member-refund-full') { payload = { refundId: 'RFM-' + oid + '-' + Date.now().toString(36), type: 'full', reason: '成员侧演示全额退款', actor, merchantId }; }
        else {
          const type = (qs('[data-refund-type="' + oid + '"]', main) || {}).value || 'partial'; const refundId = (qs('[data-refund-id="' + oid + '"]', main) || {}).value || ''; const reason = (qs('[data-refund-reason="' + oid + '"]', main) || {}).value || '';
          const lines = []; if (type === 'partial') { for (const qn of qsa('[data-refund-qty]', main).filter((x) => x.dataset.order === oid)) { const lid = qn.dataset.refundQty; const q = String(qn.value || '').trim(); const g = (qs('[data-refund-gross="' + lid + '"]', main) || {}).value || ''; if (!q && !g) continue; const item = { lineId: lid }; if (q) item.qty = Number(q); if (g) item.grossCents = Number(g); lines.push(item); } }
          payload = { refundId, type, lines, reason, actor, merchantId };
        }
        res = channelApi.refundOrder(oid, payload); if (res.ok) { okToast(res.data.already ? '该退款已处理（幂等返回）' : '退款已完成，订单状态 ' + res.data.orderStatus + (res.data.reversals && res.data.reversals.length ? '；追加负向冲正 ' + res.data.reversals.length + ' 条' : '；无返点冲正')); refresh(); } else failToast(res); return;
      }
      if (action === 'channel-create-order') {
        const productId = qv('[data-role="member-order-product"]'); const qty = Number(qv('[data-role="member-order-qty"]') || '1'); const lineDiscRaw = qv('[data-role="member-order-line-discount"]'); const orderDiscRaw = qv('[data-role="member-order-discount"]');
        const payload = { merchantId, memberId, operatorUserId: operatorUserId || undefined, items: [{ productId, qty, ...(lineDiscRaw !== '' ? { discountCents: Number(lineDiscRaw) } : {}) }], ...(orderDiscRaw !== '' ? { orderDiscountCents: Number(orderDiscRaw) } : {}), actor };
        res = channelApi.createChannelOrder(payload); if (res.ok) { okToast('已创建渠道采购单（待支付）：' + res.data.order.id + '，含税成交 ' + yuanText(res.data.order.totalGrossCents) + ' 元'); refresh(); } else failToast(res); return;
      }
      if (action === 'channel-pay-order') { const oid = target.dataset.order; res = channelApi.payOrder(oid, { paymentRef: 'PAY-' + oid + '-' + Date.now().toString(36), actor, merchantId }); if (res.ok) { okToast(res.data.already ? '订单已支付（幂等返回，不重复生成返点）' : '演示支付成功；生成返点流水 ' + res.data.rebates.length + ' 条'); refresh(); } else failToast(res); return; }
      if (action === 'channel-cancel-order') { res = channelApi.cancelOrder(target.dataset.order, { actor, merchantId, reason: '演示取消未支付单' }); if (res.ok) { okToast('已取消未支付订单（不生成返点）'); refresh(); } else failToast(res); return; }
      if (action === 'channel-configure-merchant') { const taxDefaults = { priceBasis: qv('[data-role="cfg-basis"]'), nominalRateBp: Number(qv('[data-role="cfg-nominal"]')), actualRateBp: Number(qv('[data-role="cfg-actual"]')), conversionRateBp: Number(qv('[data-role="cfg-conversion"]')) }; res = channelApi.configureMerchant(merchantId, { taxDefaults, defaultRebateRateBp: Number(qv('[data-role="cfg-default-rebate"]')), actor }); if (res.ok) { okToast('商家配置已保存（后续新订单使用新配置）'); refresh(); } else failToast(res); return; }
      if (action === 'channel-toggle-channel') { res = channelApi.setChannelEnabled(merchantId, target.dataset.enabled === '1', actor); if (res.ok) { okToast(res.data.merchant.channelEnabled ? '渠道已启用' : '渠道已停用（历史仍可查）'); refresh(); } else failToast(res); return; }
      if (action === 'channel-edit-level') {
        const lid = target.dataset.level; const gv = (role) => { const n = qs('[data-role="' + role + '"][data-level="' + lid + '"]', main); return n ? String(n.value || '').trim() : ''; };
        const name = gv('edit-level-name'); const code = gv('edit-level-code');
        let rules = {}; const raw = gv('edit-level-prices');
        if (raw) { for (const pair of raw.split(/[,，]/)) { const [pid, yuan] = pair.split('='); if (!pid || !yuan) { toast.error('等级价格式应为 商品ID=元,商品ID=元'); return; } const c = yuanToCents(yuan.trim()); if (!Number.isFinite(c) || c <= 0) { toast.error('等级价格式或金额非法'); return; } rules[pid.trim()] = c; } }
        const bpRaw = gv('edit-level-rebate'); let rebateRateBp = null; if (bpRaw !== '') { const bp = Number(bpRaw); if (!Number.isInteger(bp) || bp < 0 || bp > 10000) { toast.error('等级返点需为 0–10000 的整数 bp，或留空不设'); return; } rebateRateBp = bp; }
        if (!name) { toast.error('等级名称不能为空'); return; }
        res = channelApi.editLevel(merchantId, lid, { name, ...(code ? { code } : {}), purchasePriceRules: rules, rebateRateBp, actor });
        if (res.ok) { okToast('等级已更新：' + res.data.level.name + '（' + res.data.level.id + '）'); refresh(); } else failToast(res); return;
      }
      if (action === 'channel-review-request') {
        const rid = target.dataset.request; const approve = target.dataset.approve === '1'; const rel = qs('[data-role="request-review-reason"][data-request="' + rid + '"]', main); const reason = rel ? String(rel.value || '').trim() : '';
        res = channelApi.reviewReferralRequest(merchantId, rid, { approve, reason, actor });
        if (res.ok) { okToast(approve ? ('已通过并改绑：' + ((res.data.referral && res.data.referral.referrerMemberId) || '') + ' → ' + ((res.data.referral && res.data.referral.referredMemberId) || '')) : '已拒绝申请（审核人与原因已留痕）'); refresh(); } else failToast(res); return;
      }
      if (action === 'channel-set-tax-config') {
        const pid = qv('[data-role="taxcfg-product"]'); const payload = { productId: pid, taxBasis: qv('[data-role="taxcfg-basis"]'), actor };
        for (const [role, key] of [['taxcfg-nominal', 'nominalRateBp'], ['taxcfg-actual', 'actualRateBp'], ['taxcfg-conversion', 'conversionRateBp']]) { const raw = qv('[data-role="' + role + '"]'); if (raw !== '') payload[key] = Number(raw); }
        for (const [role, key] of [['taxcfg-from', 'effectiveFrom'], ['taxcfg-to', 'effectiveTo']]) { const raw = qv('[data-role="' + role + '"]'); if (raw !== '') { const n = Number(raw); if (!Number.isFinite(n)) { toast.error((key === 'effectiveFrom' ? '生效起' : '生效止') + '需为毫秒时间戳数字'); return; } payload[key] = n; } }
        res = channelApi.setProductTaxConfig(merchantId, payload);
        if (res.ok) { okToast('商品税配已保存：' + res.data.config.id + '（' + res.data.config.productId + ' · ' + res.data.config.taxBasis + '）'); refresh(); } else failToast(res); return;
      }
      if (action === 'channel-clear-tax-config') {
        const pid = qv('[data-role="taxcfg-product"]');
        res = channelApi.clearProductTaxConfig(merchantId, pid, { actor });
        if (res.ok) { okToast('已清除 ' + pid + ' 的 ' + res.data.clearedCount + ' 条税配覆盖（历史窗口保留，后续回退）'); refresh(); } else failToast(res); return;
      }
      if (action === 'channel-configure-settlement') {
        res = channelApi.configureSettlement(merchantId, { cycle: qv('[data-role="settle-cfg-cycle"]'), method: qv('[data-role="settle-cfg-method"]'), notes: qv('[data-role="settle-cfg-notes"]'), allowReferralChangeRequest: qc('[data-role="settle-cfg-allow"]'), actor });
        if (res.ok) { okToast('结算配置已保存：' + res.data.settlementConfig.cycle + ' / ' + res.data.settlementConfig.method + ' · 允许成员申请变更=' + String(res.data.settlementConfig.allowReferralChangeRequest)); refresh(); } else failToast(res); return;
      }
      if (action === 'channel-export-csv') {
        const kind = target.dataset.kind;
        res = kind === 'rebates' ? channelApi.exportRebatesCsv(merchantId, actor) : (kind === 'tax' ? channelApi.exportTaxOrdersCsv(merchantId, actor) : channelApi.exportAuditCsv(merchantId, actor));
        if (res.ok) { const saved = saveCsvFile(res.data.filename, res.data.text); okToast('已生成 ' + res.data.filename + '（' + res.data.rowCount + ' 行数据）' + (saved ? '，已触发浏览器下载' : '，浏览器未允许下载')); } else failToast(res); return;
      }
      if (action === 'channel-member-export-rebates') {
        res = channelApi.exportRebatesCsv(merchantId, actor);
        if (res.ok) { const saved = saveCsvFile(res.data.filename, res.data.text); okToast('已生成 ' + res.data.filename + '（' + res.data.rowCount + ' 行，仅本人返点）' + (saved ? '，已触发浏览器下载' : '，浏览器未允许下载')); } else failToast(res); return;
      }
      if (action === 'channel-request-referral-change') {
        const requested = qv('[data-role="member-change-referrer"]'); const reason = qv('[data-role="member-change-reason"]');
        res = channelApi.requestReferralChange({ merchantId, memberId, requestedReferrerMemberId: requested, reason, actor });
        if (res.ok) { okToast('推荐变更申请已提交（待商家审核）：' + res.data.request.id); refresh(); } else failToast(res); return;
      }
      if (action === 'platform-toggle-channel') {
        res = channelApi.platformSetMerchantChannelEnabled(target.dataset.merchant, target.dataset.enabled === '1', PLATFORM_ACTOR);
        if (res.ok) { okToast(res.data.changed ? ('已' + (res.data.channelEnabled ? '启用' : '停用') + ' ' + target.dataset.merchant + ' 的渠道（已写平台审计）') : '渠道状态未变化（幂等，不重复写审计）'); refresh(); } else failToast(res); return;
      }
      if (action === 'platform-filter-audit') {
        const limitRaw = qv('[data-role="platform-audit-limit"]'); const limit = limitRaw === '' ? 100 : Number(limitRaw);
        if (!Number.isInteger(limit) || limit <= 0) { toast.error('条数上限需为正整数'); return; }
        platformAuditFilter = { merchantId: qv('[data-role="platform-audit-merchant"]'), action: qv('[data-role="platform-audit-action"]'), actor: qv('[data-role="platform-audit-actor"]'), target: qv('[data-role="platform-audit-target"]'), keyword: qv('[data-role="platform-audit-keyword"]'), limit };
        okToast('已应用审计筛选条件'); refresh(); return;
      }
      if (action === 'platform-clear-audit') { platformAuditFilter = { merchantId: '', action: '', actor: '', target: '', keyword: '', limit: 100 }; okToast('已清空审计筛选'); refresh(); return; }
    } catch (e) { toast.error('操作异常：' + String(e && e.message || e)); }
  };
  const onChange = (event) => {
    const t = event.target; if (!t || disposed) return;
    if (t === merchantSel) { merchantId = t.value; const r = channelApi.getMerchantDashboard(merchantId, merchantId); const ms = r.ok ? r.data.members : []; if (view === 'member' && !ms.some((m) => m.id === memberId) && ms.length) memberId = ms[0].id; refresh(); return; }
    if (t === memberSel) { memberId = t.value; operatorUserId = ''; refresh(); return; }
    if (t === operatorSel) { operatorUserId = t.value; refresh(); return; }
  };
  el.addEventListener('click', onClick);
  el.addEventListener('change', onChange);
  refresh();
  return () => { disposed = true; el.removeEventListener('click', onClick); el.removeEventListener('change', onChange); };
}

export default { render, mount };
