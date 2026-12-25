/**
 * 渠道与推荐返点（演示）· #/channel（task-79；2026-12-24 子页签拆分）
 * 独立渠道域 UI：商家后台（演示商家 A/B）+ 成员中心（演示成员，含企业操作员）+ 平台后台（只读总览/启停/审计）。
 * 子页签：商家 概览/成员与邀请/价格与等级/返点与订单/财务与结算/税务配置；
 *         成员 概览/成员与邀请/价格与等级/返点与订单；平台 概览/平台管理（admin 仅平台可见）。
 * 定位：本文件只做调度（页头/身份切换/页签状态/URL 同步/权限拦截/事件分发与业务操作）；
 *       各子页渲染在 channel-overview / channel-members / channel-pricing / channel-rebates /
 *       channel-finance（含税务配置）/ channel-admin，共享常量与小构件在 channel-ui，页签配置在 channel-tabs。
 * 路由：仍为 #/channel，通过 ?view=&tab= 定位；页签切换即时渲染并用 history.replaceState 同步 URL（不整页重载），
 *       刷新/深链可还原；旧入口 #/channel 默认商家概览；旧 query（view/merchant/member/operator）与旧页签别名兼容。
 * 安全：仅渲染当前页签；无权限页签只显示提示且不请求对应看板；平台/商家/成员数据隔离与全部原操作校验不变。
 * 数据全部来自 api/channel-api.js → core/channel.js，不读写旧邀请/返利/零售订单键。
 */
import { h, qs, qsa, clear } from '../core/dom.js';
import channelApi from '../api/channel-api.js';
import toast from '../components/toast.js';
import { DEFAULT_TAB, MERCHANT_A as A, MERCHANT_B as B, TAB_LABELS, VIEW_LABELS, buildChannelHash, parseChannelQuery, resolveTab, tabsForView } from './channel-tabs.js';
import { MEMBER_STATUS, PLATFORM_ACTOR, btn, empty, field, opt, saveCsvFile, sectionCard, yuanText, yuanToCents } from './channel-ui.js';
import { renderMemberOverview, renderMerchantOverview } from './channel-overview.js';
import { renderMemberMembers, renderMerchantMembers } from './channel-members.js';
import { renderMemberPricing, renderMerchantPricing } from './channel-pricing.js';
import { renderMemberRebates, renderMerchantRebates } from './channel-rebates.js';
import { renderMerchantFinance, renderMerchantTax } from './channel-finance.js';
import { renderPlatformAdmin, renderPlatformOverview } from './channel-admin.js';

export function render() {
  return h('div', { class: 'page__content channel-page', 'data-role': 'channel-page' },
    h('section', { class: 'card channel-hero', 'data-role': 'channel-hero' },
      h('div', { class: 'section__head channel-hero__head' },
        h('div', { class: 'channel-hero__title' },
          h('h1', { class: 'section__title' }, '渠道与推荐返点（演示）'),
          h('p', { class: 'channel-hero__sub' }, '商家 / 成员 / 平台三视角 · 分区页签展示，仅显示当前视角有权限的内容')),
        h('div', { class: 'channel-view-switch', role: 'group', 'aria-label': '演示视角切换' },
          h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'channel-view', 'data-view': 'merchant', 'aria-pressed': 'true' }, '商家后台'),
          h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'channel-view', 'data-view': 'member', 'aria-pressed': 'false' }, '成员中心'),
          h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'channel-view', 'data-view': 'platform', 'aria-pressed': 'false' }, '平台后台'))),
      h('details', { class: 'channel-guide', 'data-role': 'channel-guide' },
        h('summary', { class: 'channel-guide__summary' }, '演示范围与说明（金额整数分演示，不接真实收款/开票/提现）'),
        h('p', { class: 'demand-page__hint' }, '独立渠道域演示（M1 成员与商家隔离 + M2 渠道价/税务快照/商品税配生效窗口 + M3 一级推荐返点/推荐变更申请 + 结算配置与批次 + 平台只读总览/启停/审计 + CSV 导出）：不改动普通零售下单/支付/退款、旧邀请与返利。金额均为整数分演示，不接真实收款/开票/提现。')),
      h('div', { class: 'channel-identity-bar' },
        field('演示商家', h('select', { class: 'input', 'data-role': 'channel-merchant-select' })),
        h('label', { class: 'field channel-field', 'data-role': 'channel-member-picker' }, h('span', { class: 'field__label' }, '演示成员'), h('select', { class: 'input', 'data-role': 'channel-member-select' })),
        h('label', { class: 'field channel-field', 'data-role': 'channel-operator-picker' }, h('span', { class: 'field__label' }, '企业操作员'), h('select', { class: 'input', 'data-role': 'channel-operator-select' })),
        h('div', { class: 'channel-identity-note', 'data-role': 'channel-identity-note' }),
        h('div', { class: 'channel-identity-actions' }, btn('重置演示数据', 'channel-reset-demo', {}, 'btn btn--sm btn--ghost text-danger'))),
      h('div', { class: 'channel-tabs', 'data-role': 'channel-tabs', role: 'tablist', 'aria-label': '渠道中心子页签' })),
    h('div', { class: 'channel-main', 'data-role': 'channel-main', id: 'channel-panel', role: 'tabpanel', tabindex: '0' }, h('div', { class: 'skeleton skeleton--row' })));
}

export function mount(el, params = {}) {
  let disposed = false;
  const query = (params && params.query) || {};
  const initial = parseChannelQuery(query);
  let view = initial.view;
  let merchantId = initial.merchantId;
  let memberId = initial.memberId;
  let operatorUserId = initial.operatorUserId;
  let tab = initial.tab;
  let tabNotice = initial.tabInfo.unknown ? initial.tabInfo.requested : '';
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

  const syncUrl = () => {
    if (disposed) return;
    try {
      if (typeof window === 'undefined' || !window.history || typeof window.history.replaceState !== 'function' || !window.location) return;
      const next = buildChannelHash({ view, merchantId, memberId, operatorUserId, tab });
      if (window.location.hash === next) return;
      window.history.replaceState(null, '', window.location.pathname + window.location.search + next);
    } catch (e) { /* URL 同步失败不影响页内切换 */ }
  };
  const revealPanel = () => {
    if (typeof window === 'undefined' || typeof window.scrollTo !== 'function') return;
    try {
      const anchor = tabsHost || el; const rect = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : null; const y = window.pageYOffset || window.scrollY || 0;
      const top = rect ? rect.top + y : 0;
      if (y > top + 24) window.scrollTo(0, Math.max(0, top - 12));
    } catch (e) { /* 忽略：滚动复位失败不影响页签切换 */ }
  };
  const focusTab = (id) => {
    try { const b = id ? qs('#channel-tab-' + id, el) : null; if (b && typeof b.focus === 'function') b.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
  };
  const ensureActiveTabVisible = () => {
    if (!tabsHost || !tabsHost.scrollWidth || tabsHost.scrollWidth <= tabsHost.clientWidth + 1) return;
    const active = qs('[role="tab"][aria-selected="true"]', tabsHost) || qs('[role="tab"]', tabsHost);
    if (!active || typeof active.offsetLeft !== 'number') return;
    const target = active.offsetLeft - Math.max(0, (tabsHost.clientWidth - active.offsetWidth) / 2);
    tabsHost.scrollLeft = Math.max(0, Math.min(tabsHost.scrollWidth - tabsHost.clientWidth, target));
  };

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
  const paintHeader = (tabInfo = resolveTab(view, tab)) => {
    viewButtons.forEach((b) => { const on = b.dataset.view === view; b.className = 'btn btn--sm ' + (on ? 'btn--primary' : 'btn--secondary'); b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
    populateMerchants();
    if (merchantField) merchantField.hidden = view === 'platform';
    const member = view === 'member' ? populateMembers() : null;
    if (view === 'member') populateOperators(member || {}); else { operatorSel.innerHTML = ''; if (memberPicker) memberPicker.hidden = true; if (operatorPicker) operatorPicker.hidden = true; }
    if (note) note.textContent = view === 'merchant' ? ('商家视角：' + merchantId + '（仅本商家数据；跨商家成员/订单/规则不可见）') : (view === 'platform' ? '平台视角：u-platform-admin（演示平台管理员）· 仅可查看商家渠道状态/异常/审计并启停渠道；不能修改商家价格、返点、成员、推荐、税参、结算' : ('成员视角：' + merchantId + ' / ' + memberId + (operatorUserId && operatorPicker && !operatorPicker.hidden ? ' / 操作员 ' + operatorUserId : '')));
    if (!tabsHost) return;
    clear(tabsHost);
    const tabs = tabsForView(view);
    const activeId = tabInfo.active ? tabInfo.tab : '';
    tabs.forEach((t) => {
      const on = t.id === activeId;
      tabsHost.appendChild(h('button', {
        type: 'button', role: 'tab', id: 'channel-tab-' + t.id,
        class: 'channel-tab' + (on ? ' is-active' : ''),
        'data-role': 'channel-tab', 'data-tab': t.id, 'data-action': 'channel-tab',
        'aria-selected': on ? 'true' : 'false',
        'aria-controls': 'channel-panel',
        tabindex: on || (!activeId && t.id === tabs[0].id) ? '0' : '-1',
        title: t.desc || null,
      }, t.label));
    });
    tabsHost.dataset.activeTab = activeId || '';
    ensureActiveTabVisible();
  };

  const errorCard = (title, message) => sectionCard(title, empty(message));
  const noticeBanner = (text) => h('div', { class: 'channel-notice', 'data-role': 'channel-tab-notice', role: 'status' }, text);
  const renderDenied = (info) => h('div', { class: 'channel-tabview', 'data-tabview': 'denied' },
    h('section', { class: 'card channel-card channel-denied', 'data-role': 'channel-tab-denied', 'data-requested': info.requested },
      h('div', { class: 'section__head' }, h('h2', { class: 'section__title' }, '无权限访问该页签')),
      h('p', { class: 'demand-page__hint' }, '当前视角「' + (VIEW_LABELS[view] || view) + '」无权访问「' + (TAB_LABELS[info.requested] || info.requested) + '」页签，未加载任何数据。请切换到当前视角有权限的页签。'),
      h('div', { class: 'channel-denied__actions' }, btn('返回概览', 'channel-tab', { 'data-tab': DEFAULT_TAB }, 'btn btn--sm btn--primary'))));

  const refresh = () => {
    if (disposed) return;
    const info = resolveTab(view, tab);
    paintHeader(info);
    if (main) {
      clear(main);
      try {
        if (info.denied) {
          main.removeAttribute('aria-labelledby'); main.setAttribute('aria-label', '渠道中心内容（无权限）');
          main.appendChild(renderDenied(info));
        } else {
          main.setAttribute('aria-labelledby', 'channel-tab-' + info.tab); main.removeAttribute('aria-label');
          if (info.unknown || tabNotice) main.appendChild(noticeBanner('未识别的页签「' + (info.unknown ? info.requested : tabNotice) + '」，已显示概览。'));
          if (view === 'merchant') {
            const res = channelApi.getMerchantDashboard(merchantId, merchantId);
            if (!res.ok) main.appendChild(errorCard('加载失败', res.error.message));
            else if (info.tab === 'overview') main.appendChild(renderMerchantOverview(res.data));
            else if (info.tab === 'members') main.appendChild(renderMerchantMembers(res.data));
            else if (info.tab === 'pricing') main.appendChild(renderMerchantPricing(res.data));
            else if (info.tab === 'rebates') main.appendChild(renderMerchantRebates(res.data));
            else if (info.tab === 'finance') main.appendChild(renderMerchantFinance(res.data));
            else if (info.tab === 'tax') main.appendChild(renderMerchantTax(res.data, { merchantId }));
            else main.appendChild(errorCard('未知页签', '当前商家视角不支持该页签。'));
          } else if (view === 'member') {
            let res = channelApi.getMemberDashboard(merchantId, memberId, operatorUserId || undefined);
            if (!res.ok && operatorUserId) { res = channelApi.getMemberDashboard(merchantId, memberId); operatorUserId = ''; }
            if (!res.ok) main.appendChild(errorCard('加载失败', res.error.message));
            else if (info.tab === 'overview') main.appendChild(renderMemberOverview(res.data, merchantId));
            else if (info.tab === 'members') main.appendChild(renderMemberMembers(res.data));
            else if (info.tab === 'pricing') main.appendChild(renderMemberPricing(res.data, { operatorUserId }));
            else if (info.tab === 'rebates') main.appendChild(renderMemberRebates(res.data));
            else main.appendChild(errorCard('未知页签', '当前成员视角不支持该页签。'));
          } else {
            const res = channelApi.getPlatformDashboard(PLATFORM_ACTOR);
            if (!res.ok) main.appendChild(errorCard('加载失败', res.error.message));
            else if (info.tab === 'admin') {
              const logsRes = channelApi.getPlatformAuditLogs(PLATFORM_ACTOR, platformAuditFilter);
              if (!logsRes.ok) main.appendChild(errorCard('加载失败', logsRes.error.message));
              else main.appendChild(renderPlatformAdmin(res.data, logsRes.data, platformAuditFilter));
            } else if (info.tab === 'overview') main.appendChild(renderPlatformOverview(res.data));
            else main.appendChild(errorCard('未知页签', '平台视角不支持该页签。'));
          }
        }
      } catch (e) { main.appendChild(errorCard('页面异常', String(e && e.message || e))); }
    }
    syncUrl();
  };

  const failToast = (res) => { toast.error((res && res.error && res.error.message) || '操作失败'); };
  const okToast = (msg) => toast.success(msg);
  const qv = (sel) => { const n = qs(sel, main) || qs(sel, el); return n ? String(n.value || '').trim() : ''; };
  const qc = (sel) => { const n = qs(sel, main) || qs(sel, el); return Boolean(n && n.checked); };

  const onClick = async (event) => {
    const target = event.target && event.target.closest ? event.target.closest('[data-action]') : null; if (!target || disposed) return;
    const action = target.dataset.action; const actor = view === 'merchant' ? merchantId : (operatorUserId || memberId);
    let res = null; let msg = '';
    try {
      if (action === 'channel-view') {
        view = target.dataset.view === 'member' || target.dataset.view === 'platform' ? target.dataset.view : 'merchant';
        if (!resolveTab(view, tab).active) tab = DEFAULT_TAB;
        tabNotice = '';
        refresh(); revealPanel(); return;
      }
      if (action === 'channel-tab') {
        const nextTab = target.dataset.tab; if (!nextTab) return;
        tab = nextTab; tabNotice = ''; refresh(); revealPanel(); focusTab(resolveTab(view, tab).active ? tab : ''); return;
      }
      if (action === 'channel-reset-demo') { res = channelApi.resetChannelDemo(); if (res.ok) { view = 'merchant'; merchantId = A; memberId = 'u-alice'; operatorUserId = ''; tab = DEFAULT_TAB; tabNotice = ''; platformAuditFilter = { merchantId: '', action: '', actor: '', target: '', keyword: '', limit: 100 }; okToast('演示数据已重置为种子状态'); refresh(); revealPanel(); } else failToast(res); return; }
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
  const onKeydown = (event) => {
    if (disposed) return;
    const t = event.target && event.target.closest ? event.target.closest('[role="tab"]') : null;
    if (!t || !tabsHost || !tabsHost.contains(t)) return;
    const tabs = tabsForView(view);
    const current = tabs.findIndex((x) => x.id === t.dataset.tab);
    if (current < 0) return;
    let next = -1;
    if (event.key === 'ArrowRight') next = (current + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (current - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    if (next < 0) return;
    event.preventDefault();
    tab = tabs[next].id; refresh(); focusTab(tab);
  };
  el.addEventListener('click', onClick);
  el.addEventListener('change', onChange);
  el.addEventListener('keydown', onKeydown);
  refresh();
  return () => { disposed = true; el.removeEventListener('click', onClick); el.removeEventListener('change', onChange); el.removeEventListener('keydown', onKeydown); };
}

export default { render, mount };
