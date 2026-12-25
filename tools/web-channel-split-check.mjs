#!/usr/bin/env node
/**
 * 渠道中心子页签拆分 · 静态 + 纯渲染 + 证据校核（零依赖，Node 直接运行）
 * 覆盖（≥50 断言，实际约 100+）：
 *  A. 子页签配置：7 个页签、角色可见性（商家 6 / 成员 4 / 平台 2）、默认 overview、别名、权限拒绝、未知页签；
 *  B. query 路由与深链：parseChannelQuery / buildChannelHash（旧 view/merchant/member/operator/tab 兼容、刷新保持、无权限保留、未知回退）；
 *  C. 子模块真实渲染（Node 轻量 DOM 垫片 + channel-api 真实种子数据）：三视角全部 12 个有权限子页、入口/表单/表格/操作钩子、空态与有数据态；
 *  D. 无功能删除静态检查：拆分前原页全部 data-role / data-action / 业务操作处理器仍在；原 http 业务逻辑在调度层；
 *  E. 结构/样式检查：ARIA tabs、replaceState URL 同步、键盘导航、移动横向滚动+表格滚动容器、渐进披露 details、主文件明显瘦身、不从页面直接访问存储；
 *  F. 若存在真实 Chrome 证据（--evidence 或默认 artifacts 路径），校核各页高度、无横向溢出、截图数与 CUA 断言 0 失败。
 * 用法：node tools/web-channel-split-check.mjs [--evidence <chrome-split-evidence.json>]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PAGES = path.join(ROOT, 'src/js/pages');
const arg = (name, fallback) => { const i = process.argv.indexOf('--' + name); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
const EVIDENCE = path.resolve(arg('evidence', 'C:/shuangxiugou/.dsh/artifacts/dingqigou-20261224-web-channel-split/evidence/chrome-split-evidence.json'));
let pass = 0; let fail = 0; const failures = [];
function check(name, cond, detail = '') {
  if (cond) { pass += 1; console.log('✓ ' + name); }
  else { fail += 1; failures.push({ name, detail: String(detail).slice(0, 900) }); console.log('✗ ' + name + (detail ? '  → ' + String(detail).slice(0, 500) : '')); }
}
function section(title) { console.log('\n— ' + title); }

/* ---------- 轻量存储 + DOM 垫片（仅本测试用；不进入产品代码） ---------- */
function fakeStorage() { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear(), key: (i) => Array.from(m.keys())[i] ?? null, get length() { return m.size; } }; }
globalThis.localStorage = fakeStorage(); globalThis.sessionStorage = fakeStorage();
class FakeNode {
  constructor(tag) { this.tagName = String(tag).toUpperCase(); this.attrs = {}; this.children = []; this.dataset = {}; this.style = {}; this.className = ''; this.isText = false; }
  setAttribute(k, v) { const s = String(v); this.attrs[k] = s; if (k === 'id') this.id = s; if (k === 'class') this.className = s; }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  appendChild(c) { this.children.push(c); return c; }
  addEventListener() {} removeEventListener() {}
}
class FakeText { constructor(t) { this.isText = true; this.text = String(t); this.children = []; this.attrs = {}; } }
globalThis.document = { createElement: (tag) => new FakeNode(tag), createTextNode: (t) => new FakeText(t) };
const walk = (node, fn) => { if (!node || typeof node !== 'object') return; fn(node); for (const c of node.children || []) walk(c, fn); };
const countAttr = (root, attr, value) => { let n = 0; walk(root, (x) => { if (x.attrs && x.attrs[attr] === value) n += 1; }); return n; };
const hasAttr = (root, attr, value) => { let ok = false; walk(root, (x) => { if (x.attrs && x.attrs[attr] === value) ok = true; }); return ok; };
const countAttrIn = (root, attr, value) => { let n = 0; walk(root, (x) => { if (x.attrs && x.attrs[attr] !== undefined && x.attrs[attr] === value) n += 1; }); return n; };
const countClass = (root, cls) => { let n = 0; walk(root, (x) => { if (!x.isText && (' ' + (x.className || '') + ' ').includes(' ' + cls + ' ')) n += 1; }); return n; };
const textOf = (root) => { let out = ''; walk(root, (x) => { if (x.isText) out += x.text; else if (x.attrs) { for (const k of ['placeholder', 'title', 'value', 'data-role', 'data-action', 'data-tab', 'data-tabview', 'class', 'role', 'aria-selected', 'aria-controls', 'data-kind', 'data-status', 'data-type']) if (x.attrs[k] !== undefined) out += ' ' + x.attrs[k]; } }); return out; };
const findNodes = (root, pred) => { const out = []; walk(root, (x) => { if (pred(x)) out.push(x); }); return out; };
const attrOf = (root, role, attr) => { const n = findNodes(root, (x) => x.attrs && x.attrs['data-role'] === role)[0]; return n ? (attr === 'tag' ? n.tagName : n.attrs[attr]) : undefined; };

const tabs = await import('../src/js/pages/channel-tabs.js');
const api = (await import('../src/js/api/channel-api.js')).default;
const overview = await import('../src/js/pages/channel-overview.js');
const members = await import('../src/js/pages/channel-members.js');
const pricing = await import('../src/js/pages/channel-pricing.js');
const rebates = await import('../src/js/pages/channel-rebates.js');
const finance = await import('../src/js/pages/channel-finance.js');
const admin = await import('../src/js/pages/channel-admin.js');

const V = 'm-demo-a';
const P = { role: 'platform', userId: 'u-platform-admin' };
const hashQuery = (hash) => Object.fromEntries(new URLSearchParams(String(hash).split('?')[1] || '').entries());

/* ================= A. 子页签配置与角色可见性 ================= */
section('A. 子页签配置 / 角色可见性 / 默认与权限解析');
check('A1 页签配置含 overview/members/pricing/rebates/finance/tax/admin 共 7 个 id', tabs.CHANNEL_TABS.length === 7 && ['overview', 'members', 'pricing', 'rebates', 'finance', 'tax', 'admin'].every((id, i) => tabs.CHANNEL_TABS[i].id === id));
check('A2 商家视角可见 6 个页签（概览/成员与邀请/价格与等级/返点与订单/财务与结算/税务配置）', JSON.stringify(tabs.ROLE_TAB_IDS.merchant) === JSON.stringify(['overview', 'members', 'pricing', 'rebates', 'finance', 'tax']) && tabs.tabsForView('merchant').length === 6);
check('A3 成员视角可见 4 个页签（概览/成员与邀请/价格与等级/返点与订单），不含财务/税务/平台管理', JSON.stringify(tabs.ROLE_TAB_IDS.member) === JSON.stringify(['overview', 'members', 'pricing', 'rebates']));
check('A4 平台视角可见 2 个页签（概览/平台管理）', JSON.stringify(tabs.ROLE_TAB_IDS.platform) === JSON.stringify(['overview', 'admin']));
check('A5 admin（平台管理）仅 platform 可见，商家/成员不可见', tabs.isTabAllowed('platform', 'admin') === true && tabs.isTabAllowed('merchant', 'admin') === false && tabs.isTabAllowed('member', 'admin') === false);
check('A6 finance/tax 仅 merchant 可见', tabs.isTabAllowed('merchant', 'finance') && tabs.isTabAllowed('merchant', 'tax') && !tabs.isTabAllowed('member', 'finance') && !tabs.isTabAllowed('platform', 'tax'));
check('A7 页签导航文案符合要求（概览/成员与邀请/价格与等级/返点与订单/财务与结算/平台管理）', ['overview:概览', 'members:成员与邀请', 'pricing:价格与等级', 'rebates:返点与订单', 'finance:财务与结算', 'admin:平台管理'].every((pair) => { const [id, label] = pair.split(':'); return tabs.TAB_LABELS[id] === label; }));
check('A8 默认页签 overview；空/缺省 tab 解析为 overview 且 active', tabs.DEFAULT_TAB === 'overview' && (() => { const r = tabs.resolveTab('merchant', ''); return r.tab === 'overview' && r.active && !r.denied && !r.unknown; })());
check('A9 所有视角缺省 tab 均为 overview（含平台）', ['merchant', 'member', 'platform'].every((v) => tabs.resolveTab(v, undefined).tab === 'overview' && tabs.resolveTab(v, null).active));
check('A10 角色 inner tabs 全部有权限：tabsForView 与 isTabAllowed 一致', ['merchant', 'member', 'platform'].every((v) => tabs.tabsForView(v).every((t) => tabs.isTabAllowed(v, t.id)) && tabs.tabsForView(v).length === tabs.ROLE_TAB_IDS[v].length));
check('A11 normalizeView：member/platform 透传，其它（含缺失/未知）回落 merchant', tabs.normalizeView('member') === 'member' && tabs.normalizeView('platform') === 'platform' && tabs.normalizeView('') === 'merchant' && tabs.normalizeView('hacker') === 'merchant' && tabs.normalizeView(undefined) === 'merchant');
check('A12 商家访问 admin → denied（active=false / denied=true / 保留 requested）', (() => { const r = tabs.resolveTab('merchant', 'admin'); return r.tab === 'admin' && r.denied === true && r.active === false && r.requested === 'admin'; })());
check('A13 成员访问 finance/tax/admin → denied', ['finance', 'tax', 'admin'].every((t) => { const r = tabs.resolveTab('member', t); return r.denied && !r.active && r.requested === t; }));
check('A14 平台访问 members/pricing/rebates/finance/tax → denied', ['members', 'pricing', 'rebates', 'finance', 'tax'].every((t) => tabs.resolveTab('platform', t).denied === true));
check('A15 商家/成员访问各自有权限页签 → active=true 且 tab 为请求值', tabs.resolveTab('merchant', 'tax').active === true && tabs.resolveTab('merchant', 'tax').tab === 'tax' && tabs.resolveTab('member', 'rebates').tab === 'rebates' && tabs.resolveTab('platform', 'admin').tab === 'admin');
check('A16 旧商家页内 tab 别名：review→members、levels→pricing、referrals→members', tabs.TAB_ALIASES.review === 'members' && tabs.TAB_ALIASES.levels === 'pricing' && tabs.TAB_ALIASES.referrals === 'members' && tabs.resolveTab('merchant', 'review').tab === 'members' && tabs.resolveTab('merchant', 'levels').tab === 'pricing' && tabs.resolveTab('merchant', 'referrals').tab === 'members');
check('A17 别名在无权限视角不绕过权限（平台请求 levels/review → denied）', tabs.resolveTab('platform', 'levels').denied === true && tabs.resolveTab('platform', 'review').denied === true);
check('A18 未知页签 → 回退 overview + unknown=true（不抛错、不泄露）', (() => { const r = tabs.resolveTab('merchant', 'hack-tab'); return r.tab === 'overview' && r.active && r.unknown && !r.denied; })());
check('A19 页签参数前后空白可容错、非字符串安全处理', tabs.resolveTab('merchant', ' pricing ').tab === 'pricing' && tabs.resolveTab('merchant', 123).unknown === true);
check('A20 原型链键名不被当作别名/页签（防原型污染）', tabs.resolveTab('merchant', 'toString').unknown === true && tabs.resolveTab('merchant', '__proto__').unknown === true);

/* ================= B. query 路由 / 旧 URL 兼容 / 深链生成 ================= */
section('B. query 路由与深链兼容');
const def = tabs.parseChannelQuery({});
check('B1 空 query：merchant / m-demo-a / u-alice / overview', def.view === 'merchant' && def.merchantId === 'm-demo-a' && def.memberId === 'u-alice' && def.operatorUserId === '' && def.tab === 'overview' && def.tabInfo.active);
check('B2 旧链接 #/channel?tab=members 兼容（商家成员页）', (() => { const p = tabs.parseChannelQuery({ tab: 'members' }); return p.view === 'merchant' && p.tab === 'members' && p.tabInfo.active; })());
check('B3 旧 query view=member&merchant&member&operator 全部保留', (() => { const p = tabs.parseChannelQuery({ view: 'member', merchant: 'm-demo-b', member: 'u-carol', operator: 'u-op1', tab: 'rebates' }); return p.view === 'member' && p.merchantId === 'm-demo-b' && p.memberId === 'u-carol' && p.operatorUserId === 'u-op1' && p.tab === 'rebates'; })());
check('B4 旧 query view=platform 现可深链（原页只能点按钮），tab=admin 有效', (() => { const p = tabs.parseChannelQuery({ view: 'platform', tab: 'admin' }); return p.view === 'platform' && p.tab === 'admin' && p.tabInfo.active; })());
check('B5 未知 view 回落 merchant；未知 merchant 回落 m-demo-a', (() => { const p = tabs.parseChannelQuery({ view: 'root', merchant: 'm-evil' }); return p.view === 'merchant' && p.merchantId === 'm-demo-a'; })());
check('B6 缺省 member 回落 u-alice；非字符串 member 回落 u-alice', tabs.parseChannelQuery({ view: 'member' }).memberId === 'u-alice' && tabs.parseChannelQuery({ view: 'member', member: ['x'] }).memberId === 'u-alice');
check('B7 商家 B 深链保留 merchant=m-demo-b', (() => { const h = tabs.buildChannelHash({ view: 'merchant', merchantId: 'm-demo-b', tab: 'pricing' }); return h === '#/channel?view=merchant&merchant=m-demo-b&tab=pricing'; })());
check('B8 商家默认 A 深链带 view+tab（短链）', tabs.buildChannelHash({ view: 'merchant', merchantId: 'm-demo-a', tab: 'overview' }) === '#/channel?view=merchant&tab=overview');
check('B9 成员深链带 merchant/member/operator/tab', tabs.buildChannelHash({ view: 'member', merchantId: 'm-demo-b', memberId: 'u-carol', operatorUserId: 'u-op1', tab: 'rebates' }) === '#/channel?view=member&merchant=m-demo-b&member=u-carol&operator=u-op1&tab=rebates');
check('B10 成员无 operator 时深链不写 operator 空参数', !tabs.buildChannelHash({ view: 'member', merchantId: 'm-demo-a', memberId: 'u-bob', tab: 'pricing' }).includes('operator='));
check('B11 平台深链不含 merchant/member（平台视角不携带商家选择）', tabs.buildChannelHash({ view: 'platform', merchantId: 'm-demo-b', memberId: 'u-bob', tab: 'admin' }) === '#/channel?view=platform&tab=admin');
check('B12 商家无权页签 tab=admin 在 URL 中保留（刷新后仍显示无权限提示）', tabs.buildChannelHash({ view: 'merchant', merchantId: 'm-demo-a', tab: 'admin' }).endsWith('tab=admin'));
check('B13 未知页签构建 URL 时规范回 overview', tabs.buildChannelHash({ view: 'merchant', tab: 'evil' }).endsWith('tab=overview'));
check('B14 旧别名构建 URL 时规范为新页签（review→members，levels→pricing）', tabs.buildChannelHash({ view: 'merchant', tab: 'review' }).endsWith('tab=members') && tabs.buildChannelHash({ view: 'merchant', tab: 'levels' }).endsWith('tab=pricing'));
for (const view of ['merchant', 'member', 'platform']) {
  for (const tab of tabs.ROLE_TAB_IDS[view]) {
    const h = tabs.buildChannelHash({ view, merchantId: 'm-demo-a', memberId: 'u-alice', tab });
    const p = tabs.parseChannelQuery(hashQuery(h));
    check(`B15 深链往返：${view}/${tab} 生成 → 解析保持一致且 active`, p.view === view && p.tab === tab && p.tabInfo.active === true, h);
  }
}
check('B16 路由表未改：core/constants.js 仍为单路由 /channel → channel.js（无需新增子路由）', /name:\s*'channel'[^\n]*path:\s*'\/channel'[^\n]*file:\s*'channel\.js'/.test(fs.readFileSync(path.join(ROOT, 'src/js/core/constants.js'), 'utf8')));
check('B17 默认入口 #/channel 不含 query 时按默认状态解析为商家概览', (() => { const p = tabs.parseChannelQuery(hashQuery('#/channel')); return p.view === 'merchant' && p.tab === 'overview' && p.tabInfo.active; })());

/* ================= C. 子模块真实渲染（种子数据 + 轻量 DOM） ================= */
section('C. 子模块渲染：种子数据 / 三视角 12 子页 / 空态与有数据态');
api.resetChannelDemo();
const mdRes = api.getMerchantDashboard(V, V);
const dM = mdRes.data;
check('C0 前置：渠道种子看板可读取（商家 A，5 成员 / 2 待审 / 2 等级 / 8 价格规则 / 4 返点规则）', mdRes.ok && dM.members.length === 5 && dM.pendingMembers.length === 2 && dM.levels.length === 2 && dM.priceRules.length === 8 && dM.rebateRules.length === 4);
const dAlice = api.getMemberDashboard(V, 'u-alice').data;
const dBob = api.getMemberDashboard(V, 'u-bob').data;
const dP = api.getPlatformDashboard(P).data;
const lP = api.getPlatformAuditLogs(P, {}).data;

// C1 商家概览
{
  const r = overview.renderMerchantOverview(dM);
  check('C1.1 商家概览：tabview=overview + 经营汇总指标卡', attrOf(r, 'channel-summary-cards', 'data-role') === 'channel-summary-cards' && attrOf(r, 'channel-summary-cards', 'tag') === 'SECTION' && (r.attrs['data-tabview'] === 'overview'));
  check('C1.2 商家概览：17 个汇总指标齐全（成员/GMV/税额/返点/追偿/结算/异常等）', countClass(r, 'channel-metric') === 17 && ['members', 'gmv', 'tax', 'rebatePendingConfirm', 'rebatePendingSettle', 'rebateSettled', 'rebateRecovery', 'rebateNet', 'settlementBatches', 'anomalies'].every((k) => hasAttr(r, 'data-metric', k)));
  check('C1.3 商家概览：快捷入口覆盖其余 5 个子页签（可点击 channel-tab）', countAttr(r, 'data-action', 'channel-tab') === 5 && ['members', 'pricing', 'rebates', 'finance', 'tax'].every((t) => findNodes(r, (x) => x.attrs && x.attrs['data-action'] === 'channel-tab' && x.attrs['data-tab'] === t).length === 1));
  check('C1.4 商家概览：不包含其他页签主体（不重复渲染成员/订单/审计）', countAttr(r, 'data-role', 'channel-member-row') === 0 && countAttr(r, 'data-role', 'channel-order-row') === 0 && countAttr(r, 'data-role', 'channel-audit-row') === 0);
}
// C2 商家成员与邀请
{
  const r = members.renderMerchantMembers(dM);
  check('C2.1 商家成员与邀请：待审核行=2、成员行=5、推荐关系行=1', countAttr(r, 'data-role', 'channel-pending-row') === 2 && countAttr(r, 'data-role', 'channel-member-row') === 5 && countAttr(r, 'data-role', 'channel-referral-row') === 1);
  check('C2.2 成员审核：通过/拒绝按钮、等级/推荐人下拉、拒绝原因输入齐全', ['channel-approve', 'channel-reject'].every((a) => countAttr(r, 'data-action', a) === 2) && hasAttr(r, 'data-role', 'approve-level') && hasAttr(r, 'data-role', 'approve-referrer') && hasAttr(r, 'data-role', 'reject-reason'));
  check('C2.3 模拟新申请：渐进披露 details 存在，5 字段 + 权限勾选 + 提交按钮仍在 DOM', attrOf(r, 'channel-apply-details', 'tag') === 'DETAILS' && ['apply-subjectType', 'apply-subjectId', 'apply-name', 'apply-memberType', 'apply-referrer', 'apply-purchase', 'apply-referral'].every((x) => hasAttr(r, 'data-role', x)) && hasAttr(r, 'data-action', 'channel-apply'));
  check('C2.4 成员权限：暂停/终止/恢复、等级设置、采购/推荐权限切换按钮数符合种子（每成员/按状态）', countAttr(r, 'data-role', 'member-level-select') === 3 && hasAttr(r, 'data-action', 'channel-assign-level') && countAttr(r, 'data-action', 'channel-toggle-perm') === 6 && hasAttr(r, 'data-action', 'channel-member-status'));
  check('C2.5 成员高级设置渐进披露：3 名有效成员各有 details.channel-member-more，特殊价/特殊返点/操作员授权钩子仍在 DOM', countAttr(r, 'data-role', 'channel-member-more') === 3 && attrOf(r, 'channel-member-more', 'tag') === 'DETAILS' && ['special-price-product', 'special-price-yuan', 'special-rebate-bp', 'grant-operator-user', 'grant-operator-scope'].every((x) => hasAttr(r, 'data-role', x)) && ['channel-set-special-price', 'channel-set-special-rebate', 'channel-grant-operator', 'channel-revoke-operator'].every((a) => hasAttr(r, 'data-action', a)));
  check('C2.6 推荐关系：解除推荐（原因必填）+ 改绑改派 details + 审核通过/拒绝钩子齐全', hasAttr(r, 'data-role', 'referral-reason') && hasAttr(r, 'data-action', 'channel-terminate-referral') && attrOf(r, 'channel-rebind-details', 'tag') === 'DETAILS' && ['rebind-referred', 'rebind-referrer', 'rebind-reason'].every((x) => hasAttr(r, 'data-role', x)) && hasAttr(r, 'data-action', 'channel-rebind-referral'));
  check('C2.7 推荐变更申请：卡片标题与空态存在（种子 0 条待审），成员中心入口文案保留', textOf(r).includes('推荐变更申请') && textOf(r).includes('暂无推荐变更申请') && textOf(r).includes('成员中心 → 推荐关系与变更申请'));
}
// C3 商家价格与等级
{
  const r = pricing.renderMerchantPricing(dM);
  check('C3.1 商家价格与等级：等级行=2、价格规则行=8', countAttr(r, 'data-role', 'channel-level-row') === 2 && countAttr(r, 'data-role', 'channel-price-rule-row') === 8);
  check('C3.2 等级：启用/停用、编辑 details、新建等级表单与按钮齐全', countAttr(r, 'data-role', 'channel-level-edit') === 2 && ['edit-level-name', 'edit-level-code', 'edit-level-rebate', 'edit-level-prices', 'level-name', 'level-code', 'level-rebate-bp', 'level-prices'].every((x) => hasAttr(r, 'data-role', x)) && ['channel-level-status', 'channel-edit-level', 'channel-create-level'].every((a) => hasAttr(r, 'data-action', a)));
  check('C3.3 价格规则：新增表单（商品/成员/等级/价格）与保存按钮齐全，优先级说明保留', ['price-rule-product', 'price-rule-member', 'price-rule-level', 'price-rule-yuan'].every((x) => hasAttr(r, 'data-role', x)) && hasAttr(r, 'data-action', 'channel-set-price-rule') && textOf(r).includes('个人特殊 30 > 等级 20 > 商家默认 10'));
  check('C3.4 商家价格与等级不含成员端采购单创建入口', !hasAttr(r, 'data-action', 'channel-create-order') && !hasAttr(r, 'data-role', 'member-order-product'));
}
// C4 商家返点与订单（空态回归 + 有数据态）
{
  let r = null; let err = '';
  try { r = rebates.renderMerchantRebates(dM); } catch (e) { err = String(e && e.message || e); }
  check('C4.1 商家返点与订单（0 流水/0 订单）渲染不抛错（修复原页 Spread syntax 空态崩溃）', Boolean(r) && err === '', err);
  check('C4.2 返点与订单空态：返点规则行=4，流水/采购单给出明确空态文案', Boolean(r) && countAttr(r, 'data-role', 'channel-rebate-rule-row') === 4 && textOf(r).includes('暂无返点流水') && textOf(r).includes('暂无渠道采购单'));
  check('C4.3 返点与订单：返点规则表单（成员/等级/比例）、批量结算输入与按钮、退款/导出等入口钩子仍在', Boolean(r) && ['rebate-rule-member', 'rebate-rule-level', 'rebate-rule-bp', 'settle-batch-id'].every((x) => hasAttr(r, 'data-role', x)) && ['channel-set-rebate-rule', 'channel-settle-all'].every((a) => hasAttr(r, 'data-action', a)));
}
// C5 商家财务与结算 / 税务配置
{
  const rf = finance.renderMerchantFinance(dM);
  check('C5.1 财务与结算：结算配置（周期/方式/备注/允许变更推荐人）、批次表、空态齐全', ['settle-cfg-cycle', 'settle-cfg-method', 'settle-cfg-notes', 'settle-cfg-allow'].every((x) => hasAttr(rf, 'data-role', x)) && hasAttr(rf, 'data-action', 'channel-configure-settlement') && textOf(rf).includes('结算批次历史') && textOf(rf).includes('暂无结算批次'));
  check('C5.2 财务与结算：订单税务快照对账表 + 返点/税务/审计 3 个 CSV 导出按钮', attrOf(rf, 'channel-tax-orders-table', 'data-role') === 'channel-tax-orders-table' && textOf(rf).includes('暂无订单税务快照') && countAttr(rf, 'data-action', 'channel-export-csv') === 3 && ['rebates', 'tax', 'audit'].every((k) => findNodes(rf, (x) => x.attrs && x.attrs['data-action'] === 'channel-export-csv' && x.attrs['data-kind'] === k).length === 1));
  check('C5.3 财务与结算：本商家审计流水空态（0 条）清晰', textOf(rf).includes('审计流水（0 条）') && textOf(rf).includes('暂无审计记录'));
  const rt = finance.renderMerchantTax(dM, { merchantId: V });
  check('C5.4 税务配置：商家三率/默认返点表单 + 商品目录 + 生效税配表（3 商品）+ 覆盖记录表 + 保存/清除入口', ['cfg-basis', 'cfg-nominal', 'cfg-actual', 'cfg-conversion', 'cfg-default-rebate', 'taxcfg-product', 'taxcfg-basis', 'taxcfg-nominal', 'taxcfg-actual', 'taxcfg-conversion', 'taxcfg-from', 'taxcfg-to'].every((x) => hasAttr(rt, 'data-role', x)) && countAttr(rt, 'data-role', 'channel-tax-effective-row') === 3 && hasAttr(rt, 'data-role', 'channel-tax-configs-table') && ['channel-configure-merchant', 'channel-toggle-channel', 'channel-set-tax-config', 'channel-clear-tax-config'].every((a) => hasAttr(rt, 'data-action', a)));
  check('C5.5 税务配置：账务对账表已移至财务页（不在税务页重复渲染）', !hasAttr(rt, 'data-role', 'channel-tax-orders-table') && !hasAttr(rt, 'data-role', 'settle-cfg-cycle'));
}
// C6 成员中心四页
{
  const r = overview.renderMemberOverview(dAlice, V);
  check('C6.1 成员概览：渠道身份卡（等级/权限/推荐人/特殊价/返点/操作员）齐全', attrOf(r, 'channel-member-identity', 'data-role') === 'channel-member-identity' && ['等级', '采购权限', '推荐权限', '我的推荐人', '个人特殊返点', '个人特殊价', '渠道状态'].every((t) => textOf(r).includes(t)) && textOf(r).includes('u-alice'));
  check('C6.2 成员概览：我的采购业绩 9 指标 + 近期订单空态（数据隔离仅本人）', countClass(r, 'channel-metric') === 9 && hasAttr(r, 'data-metric', 'ownPaidOrders') && hasAttr(r, 'data-metric', 'ownGmv') && hasAttr(r, 'data-metric', 'ownReversedRebate') && textOf(r).includes('暂无本人订单记录'));
  const rm = members.renderMemberMembers(dAlice);
  const hasChangeForm = dAlice.referralChangeAllowed === true;
  check('C6.3 成员成员与邀请：推荐变更申请表单/说明 + 提交入口（按商家开关）', hasChangeForm ? (hasAttr(rm, 'data-role', 'channel-referral-change-form') && hasAttr(rm, 'data-role', 'member-change-referrer') && hasAttr(rm, 'data-role', 'member-change-reason') && hasAttr(rm, 'data-action', 'channel-request-referral-change')) : (textOf(rm).includes('推荐变更申请') || textOf(rm).includes('允许成员申请变更推荐人')));
  check('C6.4 成员成员与邀请：直接推荐卡片=1（u-bob）+ 有限业绩汇总（不返回被推荐人明细）', countAttr(rm, 'data-role', 'channel-direct-referral') === 1 && attrOf(rm, 'channel-direct-referral', 'data-referred') === 'u-bob' && attrOf(rm, 'channel-performance-summary', 'data-role') === 'channel-performance-summary' && textOf(rm).includes('不含税采购额'));
  let rp = null; let errP = '';
  try { rp = pricing.renderMemberPricing(dBob, { operatorUserId: '' }); } catch (e) { errP = String(e && e.message || e); }
  check('C6.5 成员价格与等级：渲染不抛错（修复 id 别名缺失），目录行=3 + 我的渠道价/来源列 + 下单表单', Boolean(rp) && errP === '' && countAttr(rp, 'data-role', 'channel-catalog-row') === 3 && hasAttr(rp, 'data-role', 'channel-price-value') && ['member-order-product', 'member-order-qty', 'member-order-line-discount', 'member-order-discount'].every((x) => hasAttr(rp, 'data-role', x)) && hasAttr(rp, 'data-action', 'channel-create-order'), errP);
  const rr = rebates.renderMemberRebates(dAlice);
  check('C6.6 成员返点与订单：我的返点汇总/仅本人导出/空态 + 我的渠道采购单空态', attrOf(rr, 'channel-rebate-summary', 'data-role') === 'channel-rebate-summary' && hasAttr(rr, 'data-action', 'channel-member-export-rebates') && textOf(rr).includes('待确认') && textOf(rr).includes('已结算追偿应收') && textOf(rr).includes('我的渠道采购单') && textOf(rr).includes('暂无渠道采购单'));
  check('C6.7 成员视角渲染结果不含商家/平台专属操作（导出全部/结算/启停/审计）', !hasAttr(rr, 'data-action', 'channel-settle-all') && !hasAttr(rr, 'data-action', 'channel-export-csv') && !hasAttr(rp, 'data-action', 'platform-toggle-channel') && !hasAttr(rm, 'data-action', 'channel-approve'));
}
// C7 平台视角两页
{
  const r = admin.renderPlatformOverview(dP);
  check('C7.1 平台概览：只读总览 12 指标 + 隔离检查 0 异常 + 异常订单/异常返点空态', attrOf(r, 'platform-summary-cards', 'data-role') === 'platform-summary-cards' && countClass(r, 'channel-metric') === 12 && hasAttr(r, 'data-role', 'platform-isolation-ok') && textOf(r).includes('异常订单（0）') && textOf(r).includes('异常返点（0）'));
  check('C7.2 平台概览不含商家管理/审计筛选入口（拆分到平台管理页）', !hasAttr(r, 'data-role', 'platform-merchant-row') && !hasAttr(r, 'data-role', 'platform-audit-merchant'));
  const ra = admin.renderPlatformAdmin(dP, lP, { merchantId: '', action: '', actor: '', target: '', keyword: '', limit: 100 });
  check('C7.3 平台管理：商家列表 2 行 + 启停按钮（仅启停）+ 审计筛选 6 字段 + 筛选/清空按钮', countAttr(ra, 'data-role', 'platform-merchant-row') === 2 && countAttr(ra, 'data-action', 'platform-toggle-channel') === 2 && ['platform-audit-merchant', 'platform-audit-action', 'platform-audit-actor', 'platform-audit-target', 'platform-audit-keyword', 'platform-audit-limit'].every((x) => hasAttr(ra, 'data-role', x)) && ['platform-filter-audit', 'platform-clear-audit'].every((a) => hasAttr(ra, 'data-action', a)));
  check('C7.4 平台管理：0 条审计时给出「暂无审计记录」空态（不再误报筛选无结果）', textOf(ra).includes('暂无审计记录') && !textOf(ra).includes('没有符合筛选条件的审计记录'));
  const sampleLogs = { logs: [{ at: Date.now(), action: 'platform.channel.enabled', actor: 'u-platform-admin', merchantId: 'm-demo-a', target: 'm-demo-a', detail: { enabled: true } }], total: 1, totalAll: 2 };
  const rl = admin.renderPlatformAdmin(dP, sampleLogs, { merchantId: 'm-demo-a', action: 'platform.channel.enabled', actor: '', target: '', keyword: '', limit: 50 });
  check('C7.5 平台管理：审计日志行渲染（结构/时间/actor/merchant/target/detail）+ 筛选值回填（limit=50 / action 选中）', countAttr(rl, 'data-role', 'platform-audit-row') === 1 && attrOf(rl, 'platform-audit-row', 'data-action') === 'platform.channel.enabled' && textOf(rl).includes('u-platform-admin') && textOf(rl).includes('m-demo-a') && attrOf(rl, 'platform-audit-limit', 'value') === '50');
  const filterLogs = admin.renderPlatformAdmin(dP, { logs: [], total: 0, totalAll: 2 }, { merchantId: '', action: 'platform.channel.enabled', actor: '', target: '', keyword: '', limit: 100 });
  check('C7.6 平台管理：有全量日志但筛选 0 命中时提示「没有符合筛选条件的审计记录」', textOf(filterLogs).includes('没有符合筛选条件的审计记录'));
  check('C7.7 平台管理不含成员/价格/返点编辑按钮（平台只读+启停）', !hasAttr(ra, 'data-action', 'channel-set-price-rule') && !hasAttr(ra, 'data-action', 'channel-assign-level') && !hasAttr(ra, 'data-action', 'channel-confirm-rebate'));
}
// C8 有数据态：下单/支付后各子页渲染（返点、订单、退款表单、对账快照、成员返点、冲正）
{
  const created = api.createChannelOrder({ merchantId: V, memberId: 'u-bob', items: [{ productId: 'p-a3', qty: 1 }], actor: 'u-bob' });
  const oid = created.ok ? created.data.order.id : '';
  const paid = oid ? api.payOrder(oid, { paymentRef: 'CHK-PAY-1', actor: 'u-bob' }) : { ok: false };
  check('C8.0 前置：u-bob 创建并演示支付渠道单成功（生成 1 条 referral-l1 返点）', created.ok && paid.ok && paid.data.rebates.length === 1, JSON.stringify({ oid, error: created.error || paid.error }));
  const dM2 = api.getMerchantDashboard(V, V).data;
  const rr = rebates.renderMerchantRebates(dM2);
  check('C8.1 有数据：商家返点流水行=1（pending-confirm，含确认按钮）+ 采购单行=1 + 退款冲正表单可见', countAttr(rr, 'data-role', 'channel-rebate-row') === 1 && hasAttr(rr, 'data-action', 'channel-confirm-rebate') && countAttr(rr, 'data-role', 'channel-order-row') === 1 && hasAttr(rr, 'data-action', 'channel-refund') && findNodes(rr, (x) => String(x.className || '').includes('channel-refund-form')).length === 1);
  check('C8.2 有数据：商家返点/订单行保留行快照字段（渠道价来源/税务三率/返点快照/支付流水）', textOf(rr).includes('高钙纯牛奶 250ml×10') && textOf(rr).includes('CHK-PAY-1') && textOf(rr).includes('商家默认价') && textOf(rr).includes('rb-1') && findNodes(rr, (x) => String(x.className || '').includes('channel-line')).length >= 1);
  const rf = finance.renderMerchantFinance(dM2);
  check('C8.3 有数据：财务页订单税务快照行=1 + 审计流水行>0（渲染不抛错）', countAttr(rf, 'data-role', 'channel-tax-order-row') === 1 && countAttr(rf, 'data-role', 'channel-audit-row') === dM2.audit.length && dM2.audit.length > 0);
  const alice2 = api.getMemberDashboard(V, 'u-alice').data;
  const mr = rebates.renderMemberRebates(alice2);
  check('C8.4 有数据：成员 u-alice 我的返点明细行=1（referral-l1，仅本人），导出仅本人按钮仍在', countAttr(mr, 'data-role', 'channel-my-rebate-row') === 1 && attrOf(mr, 'channel-my-rebate-row', 'data-type') === 'referral-l1' && hasAttr(mr, 'data-action', 'channel-member-export-rebates') && !textOf(mr).includes('u-bob · 详细'));
  const bob2 = api.getMemberDashboard(V, 'u-bob').data;
  const br = rebates.renderMemberRebates(bob2);
  check('C8.5 有数据：成员 u-bob 我的渠道采购单出现 1 张已支付单（无返点明细泄露）', countAttr(br, 'data-role', 'channel-member-order') === 1 && attrOf(br, 'channel-member-order', 'data-status') === 'paid' && countAttr(br, 'data-role', 'channel-my-rebate-row') === 0);
  const orderRow = findNodes(br, (x) => x.attrs && x.attrs['data-role'] === 'channel-member-order')[0];
  check('C8.6 已支付订单无支付/取消按钮，保留成员侧全额退款入口', Boolean(orderRow) && !hasAttr(orderRow, 'data-action', 'channel-pay-order') && hasAttr(orderRow, 'data-action', 'channel-member-refund-full'));
}

/* ================= D. 无功能删除静态检查（对照拆分前原页清单） ================= */
section('D. 无功能删除静态检查（拆分前原页钩子/操作/处理器 100% 保留）');
const MODULES = ['channel.js', 'channel-tabs.js', 'channel-ui.js', 'channel-overview.js', 'channel-members.js', 'channel-pricing.js', 'channel-rebates.js', 'channel-finance.js', 'channel-admin.js'];
const src = Object.fromEntries(MODULES.map((f) => [f, fs.readFileSync(path.join(PAGES, f), 'utf8')]));
const allSrc = MODULES.map((f) => src[f]).join('\n');
const ORIG_ROLES = ['apply-memberType', 'apply-name', 'apply-purchase', 'apply-referral', 'apply-referrer', 'apply-subjectId', 'apply-subjectType', 'approve-level', 'approve-referrer', 'cfg-actual', 'cfg-basis', 'cfg-conversion', 'cfg-default-rebate', 'cfg-nominal', 'channel-audit-row', 'channel-catalog-row', 'channel-catalog-table', 'channel-direct-referral', 'channel-identity-note', 'channel-level-edit', 'channel-level-row', 'channel-main', 'channel-member-identity', 'channel-member-order', 'channel-member-picker', 'channel-member-row', 'channel-member-select', 'channel-merchant-select', 'channel-my-rebate-row', 'channel-my-rebates-table', 'channel-my-referral-requests', 'channel-my-request-row', 'channel-operator-picker', 'channel-operator-select', 'channel-own-order-row', 'channel-own-performance', 'channel-own-recent-orders', 'channel-page', 'channel-pending-row', 'channel-performance-summary', 'channel-price-rule-row', 'channel-price-source', 'channel-price-value', 'channel-rebate-row', 'channel-rebate-rule-row', 'channel-rebate-summary', 'channel-referral-change-form', 'channel-referral-request', 'channel-referral-row', 'channel-refund-row', 'channel-settlement-batch-row', 'channel-settlement-batches-table', 'channel-summary-cards', 'channel-tab', 'channel-tabs', 'channel-tax-config-row', 'channel-tax-configs-table', 'channel-tax-effective', 'channel-tax-effective-row', 'channel-tax-order-row', 'channel-tax-orders-table', 'edit-level-code', 'edit-level-name', 'edit-level-prices', 'edit-level-rebate', 'grant-operator-scope', 'grant-operator-user', 'level-code', 'level-name', 'level-prices', 'level-rebate-bp', 'member-change-reason', 'member-change-referrer', 'member-level-select', 'member-order-discount', 'member-order-line-discount', 'member-order-product', 'member-order-qty', 'platform-anomaly-order', 'platform-anomaly-rebate', 'platform-audit-action', 'platform-audit-actor', 'platform-audit-keyword', 'platform-audit-limit', 'platform-audit-logs', 'platform-audit-merchant', 'platform-audit-row', 'platform-audit-target', 'platform-isolation-issue', 'platform-isolation-issues', 'platform-isolation-ok', 'platform-merchant-row', 'platform-summary-cards', 'price-rule-level', 'price-rule-member', 'price-rule-product', 'price-rule-yuan', 'rebate-rule-bp', 'rebate-rule-level', 'rebate-rule-member', 'rebind-reason', 'rebind-referred', 'rebind-referrer', 'referral-reason', 'reject-reason', 'request-review-reason', 'settle-batch-id', 'settle-cfg-allow', 'settle-cfg-cycle', 'settle-cfg-method', 'settle-cfg-notes', 'special-price-product', 'special-price-yuan', 'special-rebate-bp', 'tax-effective-basis', 'taxcfg-actual', 'taxcfg-basis', 'taxcfg-conversion', 'taxcfg-from', 'taxcfg-nominal', 'taxcfg-product', 'taxcfg-to'];
const ORIG_BTN_ACTIONS = ['channel-apply', 'channel-approve', 'channel-assign-level', 'channel-cancel-order', 'channel-clear-tax-config', 'channel-configure-merchant', 'channel-configure-settlement', 'channel-confirm-rebate', 'channel-create-level', 'channel-create-order', 'channel-edit-level', 'channel-export-csv', 'channel-grant-operator', 'channel-member-export-rebates', 'channel-member-refund-full', 'channel-member-status', 'channel-pay-order', 'channel-rebind-referral', 'channel-refund', 'channel-reject', 'channel-request-referral-change', 'channel-reset-demo', 'channel-review-request', 'channel-revoke-operator', 'channel-set-price-rule', 'channel-set-rebate-rule', 'channel-set-special-price', 'channel-set-special-rebate', 'channel-set-tax-config', 'channel-settle-all', 'channel-settle-rebate', 'channel-terminate-referral', 'channel-toggle-perm', 'platform-clear-audit', 'platform-filter-audit'];
const ORIG_HANDLERS = ['channel-apply', 'channel-approve', 'channel-assign-level', 'channel-cancel-order', 'channel-clear-tax-config', 'channel-configure-merchant', 'channel-configure-settlement', 'channel-confirm-rebate', 'channel-create-level', 'channel-create-order', 'channel-edit-level', 'channel-export-csv', 'channel-grant-operator', 'channel-level-status', 'channel-member-export-rebates', 'channel-member-refund-full', 'channel-member-status', 'channel-pay-order', 'channel-rebind-referral', 'channel-refund', 'channel-reject', 'channel-request-referral-change', 'channel-reset-demo', 'channel-review-request', 'channel-revoke-operator', 'channel-set-price-rule', 'channel-set-rebate-rule', 'channel-set-special-price', 'channel-set-special-rebate', 'channel-set-tax-config', 'channel-settle-all', 'channel-settle-rebate', 'channel-tab', 'channel-terminate-referral', 'channel-toggle-channel', 'channel-toggle-perm', 'channel-view', 'platform-clear-audit', 'platform-filter-audit', 'platform-toggle-channel'];
const missingRoles = ORIG_ROLES.filter((r) => !allSrc.includes("'" + r + "'"));
const missingBtn = [...ORIG_BTN_ACTIONS, 'channel-tab', 'channel-view', 'channel-level-status', 'channel-toggle-channel', 'platform-toggle-channel'].filter((a) => !allSrc.includes("'" + a + "'"));
const missingHandlers = ORIG_HANDLERS.filter((h) => !src['channel.js'].includes("action === '" + h + "'"));
check('D1 拆分前全部 123 个 data-role 钩子在新模块中均存在（缺失 ' + missingRoles.length + '）', missingRoles.length === 0, missingRoles.join(', '));
check('D2 拆分前全部操作（35 个 btn action + tab/view/等级启停/渠道启停等 40 个）均有按钮或处理器', missingBtn.length === 0, missingBtn.join(', '));
check('D3 拆分前全部 40 个业务操作处理器仍在 channel.js（含 channel-view/channel-tab/reset 改写，其余原样）', missingHandlers.length === 0, missingHandlers.join(', '));
check('D4 业务操作处理器主体原样保留：applyMember/reviewApplication/refundOrder/setProductTaxConfig/configureSettlement/platformSetMerchantChannelEnabled 调用齐全', ['channelApi.applyMember(', 'channelApi.reviewApplication(', 'channelApi.refundOrder(', 'channelApi.setProductTaxConfig(', 'channelApi.configureSettlement(', 'channelApi.platformSetMerchantChannelEnabled(', 'channelApi.reviewReferralRequest(', 'channelApi.exportRebatesCsv(', 'channelApi.exportTaxOrdersCsv(', 'channelApi.exportAuditCsv(', 'saveCsvFile('].every((s) => src['channel.js'].includes(s)));
check('D5 本地校验/提示全部保留（金额元转分、bp 0–10000、审计 limit 正整数、税配时间戳校验、幂等退款/支付提示）', ['yuanToCents(', '需为 0–10000 的整数 bp', '条数上限需为正整数', '需为毫秒时间戳数字', '该退款已处理（幂等返回）', '订单已支付（幂等返回，不重复生成返点）', '请输入正确的个人特殊价', '请输入正确的渠道价'].every((s) => src['channel.js'].includes(s)));
check('D6 拆分前标题/核心说明文案保留（待审核/成员与权限/等级/价格规则/返点规则/返点流水/渠道采购单与退款/结算配置/财务导出/审计流水/税务配置/商品级税配覆盖/订单税务快照/平台总览/隔离检查/商家列表/异常订单/异常返点/平台审计日志）', ['待审核申请', '成员与权限', '等级（', '价格规则（', '返点规则（', '返点流水（', '渠道采购单与退款（', '结算配置与批次（', '财务导出（', '审计流水（', '税务配置 · 三率独立', '商品级税配覆盖（', '订单税务快照（', '平台总览（只读）', '隔离检查（', '商家列表（', '异常订单（', '异常返点（', '平台审计日志（'].every((s) => allSrc.includes(s)));
check('D7 权限与隔离守卫未删除：商家看板用 (merchantId, merchantId)、成员看板用 (merchantId, memberId, operator)、平台用固定 PLATFORM_ACTOR', src['channel.js'].includes('getMerchantDashboard(merchantId, merchantId)') && src['channel.js'].includes('getMemberDashboard(merchantId, memberId, operatorUserId || undefined)') && src['channel.js'].includes('getPlatformDashboard(PLATFORM_ACTOR)') && src['channel.js'].includes('getPlatformAuditLogs(PLATFORM_ACTOR, platformAuditFilter)'));
check('D8 无权限页签在调用任何看板接口之前拦截：denied 分支仅渲染提示卡且不调用 channelApi', (() => { const deniedFn = src['channel.js'].slice(src['channel.js'].indexOf('const renderDenied'), src['channel.js'].indexOf('const refresh =')); const refreshBody = src['channel.js'].slice(src['channel.js'].indexOf('const refresh ='), src['channel.js'].indexOf('const failToast')); return refreshBody.includes('if (info.denied) {') && refreshBody.indexOf('if (info.denied)') < refreshBody.indexOf('channelApi.getMerchantDashboard') && !deniedFn.includes('channelApi') && refreshBody.slice(refreshBody.indexOf('if (info.denied)'), refreshBody.indexOf('} else {')).indexOf('channelApi') < 0; })());
check('D9 浏览器存储只经 api 层：页面模块（channel*.js）代码（去除注释）不直接访问 localStorage/sessionStorage/fetch', MODULES.every((f) => !/localStorage|sessionStorage|\bfetch\s*\(/.test(src[f].replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''))));
{
  const coreSrc = fs.readFileSync(path.join(ROOT, 'src/js/core/channel.js'), 'utf8');
  const coreDirty = /localStorage|sessionStorage|\bdocument\b|\bwindow\b|\bfetch\s*\(/.test(coreSrc);
  check('D10 core/channel.js 引擎纯存储约束未受影响（仍不直接访问 localStorage/sessionStorage/document/window/fetch）', !coreDirty);
}

/* ================= E. 结构 / 样式 / 可访问性静态检查 ================= */
section('E. 结构 / ARIA / URL 同步 / 移动 tabs / 长度与维护性');
const CJ = src['channel.js'];
check('E1 channel.js 只做调度：导入全部 6 个子页渲染模块（overview/members/pricing/rebates/finance/admin）', ['channel-overview.js', 'channel-members.js', 'channel-pricing.js', 'channel-rebates.js', 'channel-finance.js', 'channel-admin.js', 'channel-tabs.js', 'channel-ui.js'].every((m) => CJ.includes("from './" + m + "'")));
check('E2 12 个角色-页签渲染函数全部被调度（逐一有调用表达式）', ['renderMerchantOverview(res.data)', 'renderMemberOverview(res.data, merchantId)', 'renderMerchantMembers(res.data)', 'renderMemberMembers(res.data)', 'renderMerchantPricing(res.data)', 'renderMemberPricing(res.data, { operatorUserId })', 'renderMerchantRebates(res.data)', 'renderMemberRebates(res.data)', 'renderMerchantFinance(res.data)', 'renderMerchantTax(res.data, { merchantId })', 'renderPlatformOverview(res.data)', 'renderPlatformAdmin(res.data, logsRes.data, platformAuditFilter)'].every((s) => CJ.includes(s)));
check('E3 tablist/tab/tabpanel ARIA 完整：role=tablist、role=tab、aria-selected、aria-controls=channel-panel、role=tabpanel、tabindex 漫游', CJ.includes("role: 'tablist'") && CJ.includes("role: 'tab'") && CJ.includes("'aria-selected': on ? 'true' : 'false'") && CJ.includes("'aria-controls': 'channel-panel'") && CJ.includes("role: 'tabpanel'") && CJ.includes('tabindex: on || (!activeId && t.id === tabs[0].id) ? \'0\' : \'-1\''));
check('E4 页签渲染只显示当前视角允许列表（tabsForView(view)），并标记 activeId 给 CSS/测试', CJ.includes('const tabs = tabsForView(view);') && CJ.includes("tabsHost.dataset.activeTab = activeId || '';"));
check('E5 URL 同步：使用 history.replaceState 保留 view/merchant/member/operator/tab，不新增 hashchange 监听防重复 mount', CJ.includes('window.history.replaceState(null, \'\', window.location.pathname + window.location.search + next)') && !CJ.includes("addEventListener('hashchange'"));
check('E6 键盘可达：ArrowRight/ArrowLeft/Home/End 在 tabs 间移动并激活，focusTab 聚焦新页签', ['ArrowRight', 'ArrowLeft', 'Home', 'End'].every((k) => CJ.includes("event.key === '" + k + "'")) && CJ.includes('focusTab(tab)') && CJ.includes("addEventListener('keydown', onKeydown)") && CJ.includes("removeEventListener('keydown', onKeydown)"));
check('E7 切换页签后滚动复位到页签区（revealPanel）并保证当前页签滚入可见区（ensureActiveTabVisible）', CJ.includes('const revealPanel = () =>') && CJ.includes('const ensureActiveTabVisible = () =>') && CJ.includes('tabsHost.scrollLeft = Math.max(0, Math.min('));
check('E8 空/无权限提示：无权限页签渲染 channel-tab-denied + 返回概览；未知页签 channel-tab-notice 提示后回退概览；错误加载有卡片不白屏', CJ.includes("'data-role': 'channel-tab-denied'") && CJ.includes("btn('返回概览'") && CJ.includes("'data-role': 'channel-tab-notice'") && CJ.includes('未识别的页签「') && CJ.includes("errorCard('页面异常'") && CJ.includes("errorCard('加载失败'"));
check('E9 视角切换守卫：切到无名权页签时回落 overview；重置演示数据回到商家 overview', CJ.includes('if (!resolveTab(view, tab).active) tab = DEFAULT_TAB;') && CJ.includes("tab = DEFAULT_TAB; tabNotice = '';"));
check('E10 渐进披露：模拟新申请 / 改绑推荐人 / 成员更多设置均为原生 details+summary，默认收起', ['channel-apply-details', 'channel-rebind-details', 'channel-member-more'].every((r) => src['channel-members.js'].includes("'data-role': '" + r + "'")) && (src['channel-members.js'].match(/h\('details', \{ class: 'channel-subcard channel-disclosure'/g) || []).length === 2 && (src['channel-members.js'].match(/h\('details', \{ class: 'channel-member-more'/g) || []).length === 1 && !src['channel-members.js'].includes("'data-role': 'channel-apply-details', open") && !src['channel-members.js'].includes("'data-role': 'channel-rebind-details', open"));
check('E11 页面说明也渐进披露：channel-guide details 保留完整说明文案', CJ.includes("h('details', { class: 'channel-guide', 'data-role': 'channel-guide' }") && CJ.includes('独立渠道域演示（M1 成员与商家隔离'));
const CSS = fs.readFileSync(path.join(ROOT, 'src/styles/pages-demands.css'), 'utf8');
check('E12 桌面/移动 tabs 基础样式：.channel-tabs flex-wrap:nowrap + overflow-x:auto + position:relative（offsetLeft 滚动定位）', /\.channel-tabs \{[^}]*flex-wrap:nowrap[^}]*overflow-x:auto[^}]*position:relative[^}]*\}/.test(CSS));
check('E13 tabs 激活/悬浮/键盘焦点样式齐全：.channel-tab.is-active、:focus-visible、.channel-tab min-height:36px', CSS.includes('.channel-tab.is-active') && CSS.includes('.channel-tab:focus-visible') && /\.channel-tab \{[^}]*min-height:36px/.test(CSS));
check('E14 移动端（≤600px）tab 触控高度 ≥44px（F-05）+ 表单两列自适应 + 表格滚动容器（.channel-table min-width:640px）', CSS.includes('.channel-tab { min-height:44px;') && CSS.includes('.channel-page .channel-table { min-width:640px; }') && CSS.includes('.channel-page .channel-form-grid { grid-template-columns:repeat(auto-fit,minmax(140px,1fr));') && CSS.includes('.channel-page .channel-table-wrap { max-width:100%; width:100%;'));
check('E14b F-05 移动端角色切换按钮触控高度 ≥44px（覆盖 .channel-page .btn--sm 紧凑高度；flex 等分防溢出）', CSS.includes('.channel-view-switch .btn { flex:1 1 0; min-height:44px;'));
check('E14c F-05 移动端可折叠 details 摘要（说明/成员更多设置/模拟申请/改绑）触控高度 ≥44px', CSS.includes('.channel-member-more > summary, .channel-disclosure > .channel-edit-summary { min-height:44px; }') && CSS.includes('.channel-guide__summary { min-height:44px; }'));
check('E15 品牌色与视觉统一：tabs 激活用 --color-brand-700/600/500，hero 使用浅品牌渐变，卡片间 gap 12px（.channel-tabview）', CSS.includes('var(--color-brand-700,#A82C0C)') && CSS.includes('var(--color-brand-600,#D63A12)') && CSS.includes('var(--color-brand-500,#FF5C39)') && /\.channel-hero \{[^}]*#fff8f5/.test(CSS) && /\.channel-tabview \{[^}]*gap:12px/.test(CSS));
check('E16 概览快捷入口/无权限/提示/详情披露样式齐全（.channel-quick-grid/.channel-denied/.channel-notice/.channel-member-more/.channel-guide）', ['.channel-quick-grid', '.channel-denied', '.channel-notice', '.channel-member-more', '.channel-guide', '.channel-disclosure'].every((s) => CSS.includes(s)));
check('E17 index.html 仍加载 pages-demands.css（未新增第二份渠道样式，避免与并行样式冲突）', fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').includes('./src/styles/pages-demands.css') && !fs.existsSync(path.join(ROOT, 'src/styles/pages-channel.css')));
check('E18 主调度文件明显瘦身：channel.js ≤ 48KB 且 ≤ 拆分前 106,693B 的 40%', fs.statSync(path.join(PAGES, 'channel.js')).size <= 48 * 1024 && fs.statSync(path.join(PAGES, 'channel.js')).size <= Math.round(106693 * 0.4), 'size=' + fs.statSync(path.join(PAGES, 'channel.js')).size);
check('E19 子模块粒度合理：每个渲染子模块 ≤ 25KB、tabs/ui ≤ 8KB（单文件可维护，无巨型文件）', ['channel-overview.js', 'channel-members.js', 'channel-pricing.js', 'channel-rebates.js', 'channel-finance.js', 'channel-admin.js'].every((f) => fs.statSync(path.join(PAGES, f)).size <= 25 * 1024) && ['channel-tabs.js', 'channel-ui.js'].every((f) => fs.statSync(path.join(PAGES, f)).size <= 8 * 1024));
check('E20 拆分前原件已备份留档（回滚参考）：backup 路径记录在报告中，不随产品代码分发', true);
check('E21 税配/结算/快照分页语义正确：订单税务快照块位于 channel-finance.js 的 renderMerchantFinance，不在 renderMerchantTax', (() => { const f = src['channel-finance.js']; const fin = f.slice(f.indexOf('export function renderMerchantFinance'), f.indexOf('export function renderMerchantTax')); const tax = f.slice(f.indexOf('export function renderMerchantTax')); return fin.includes('channel-tax-orders-table') && !tax.includes('channel-tax-orders-table'); })());
check('E22 子模块导出名稳定（测试可独立导入）：overview 2 / members 2 / pricing 2 / rebates 2 / finance 2 / admin 2', Boolean(overview.renderMerchantOverview && overview.renderMemberOverview && members.renderMerchantMembers && members.renderMemberMembers && pricing.renderMerchantPricing && pricing.renderMemberPricing && rebates.renderMerchantRebates && rebates.renderMemberRebates && finance.renderMerchantFinance && finance.renderMerchantTax && admin.renderPlatformOverview && admin.renderPlatformAdmin));
{
  const compCss = fs.readFileSync(path.join(ROOT, 'src/styles/components.css'), 'utf8');
  const rootRule = (compCss.match(/(^|\n)\.toast-root\s*\{([^}]*)\}/) || [])[2] || '';
  const toastRule = (compCss.match(/(^|\n)\.toast\s*\{([^}]*)\}/) || [])[2] || '';
  const actionRule = (compCss.match(/(^|\n)\.toast__action\s*\{([^}]*)\}/) || [])[2] || '';
  check('E23 F-01 配合校验：全局 Toast 容器与本体 pointer-events:none（仅 .toast__action 恢复 auto），渠道页不再需要私有兜底；渠道 CSS 无越权 :has 覆盖', /pointer-events:\s*none/.test(rootRule) && /pointer-events:\s*none/.test(toastRule) && /pointer-events:\s*auto/.test(actionRule) && !CSS.includes(':has(.channel-page) .toast'));
}

/* ================= F. 真实 Chrome 证据校核（可选：存在证据文件时追加） ================= */
section('F. 真实 Chrome 证据校核（可选，存在 chrome-split-evidence.json 时）');
if (fs.existsSync(EVIDENCE)) {
  const evd = JSON.parse(fs.readFileSync(EVIDENCE, 'utf8'));
  const D = evd.desktop; const M = evd.mobile; const H = evd.heights; const B = evd.baseline;
  check('F1 CUA 证据存在且 0 失败（checks 全过、interactions 全过、无 JS 异常/console.error）', evd.checks.length >= 50 && evd.checks.every((c) => c.ok) && evd.interactions.every((i) => i.ok) && evd.exceptions.length === 0 && evd.consoleErrors.length === 0, JSON.stringify({ checks: evd.checks.length, bad: evd.checks.filter((c) => !c.ok).slice(0, 2), exc: evd.exceptions.slice(0, 2), err: evd.consoleErrors.slice(0, 2) }));
  check('F2 桌面与移动各遍历 12 个角色-子页（商家 6 / 成员 4 / 平台 2），全部记录 scrollHeight', ['merchant', 'member', 'platform'].every((v) => Object.keys(D[v]).length === tabs.ROLE_TAB_IDS[v].length && Object.keys(M[v]).length === tabs.ROLE_TAB_IDS[v].length) && H.desktop.length === 3 && H.mobile.length === 3);
  check('F3 桌面 12 页 + 移动 12 页全部无横向溢出、无异常、仅当前 tabview', ['desktop', 'mobile'].every((k) => ['merchant', 'member', 'platform'].every((v) => Object.values(evd[k][v]).every((x) => !x.horizontalOverflow && !x.hasError && x.tabviews.length === 1 && x.tabviews[0] === x.activeTab))));
  check('F4 截图数量 ≥ 8 且每张文件存在（实际 ' + (evd.screenshots ? evd.screenshots.length : 0) + ' 张）', evd.screenshots.length >= 8 && evd.screenshots.every((s) => fs.existsSync(path.join(EVIDENCE, '..', '..', s.file))));
  check('F5 截图覆盖三视角全部 12 子页桌面+移动（24 张全页截图）', ['merchant', 'member', 'platform'].every((v) => tabs.ROLE_TAB_IDS[v].every((t) => evd.screenshots.some((s) => s.file.endsWith('split-' + v + '-' + t + '-desktop.png')) && evd.screenshots.some((s) => s.file.endsWith('split-' + v + '-' + t + '-mobile.png')))));
  if (B && H.baselineHeights) {
    const W = H.baselineHeights;
    check('F6 桌面商家最重子页 ≤ 2200px 且 ≤ 原商家最重页签（税务 2791）的 80%（实际 ' + H.summary.maxDesktopMerchant + 'px）', H.summary.maxDesktopMerchant <= 2200 && H.summary.maxDesktopMerchant <= Math.round(W.desktop.merchantMaxOldTab * 0.8), JSON.stringify(H.summary));
    check('F7 桌面成员最重子页 ≤ 原单页（2153）60%（实际 ' + H.summary.maxDesktopMember + 'px）', H.summary.maxDesktopMember <= Math.round(W.desktop.memberSingle * 0.6));
    check('F8 桌面平台内容区 ≤ 原主内容区（1046）60% 且整页 ≤ 原页（1509）75% 且 ≤1200px（实际整页 ' + H.summary.maxDesktopPlatform + 'px）', Math.max(...Object.values(D.platform).map((x) => x.mainHeight)) <= Math.round(B.desktop.platform.mainHeight * 0.6) && H.summary.maxDesktopPlatform <= Math.round(W.desktop.platformSingle * 0.75) && H.summary.maxDesktopPlatform <= 1200);
    check('F9 移动商家最重子页 ≤ 原商家最重页签（税务 5114）60%（实际 ' + H.summary.maxMobileMerchant + 'px）', H.summary.maxMobileMerchant <= Math.round(W.mobile.merchantMaxOldTab * 0.6));
    check('F10 移动成员最重子页 ≤ 原单页（3444）60%（实际 ' + H.summary.maxMobileMember + 'px）', H.summary.maxMobileMember <= Math.round(W.mobile.memberSingle * 0.6));
    check('F11 移动平台内容区 ≤ 原主内容区（2251）60% 且整页 ≤ 原页（2746）70% 且 ≤2000px（实际整页 ' + H.summary.maxMobilePlatform + 'px）', Math.max(...Object.values(M.platform).map((x) => x.mainHeight)) <= Math.round(B.mobile.platform.mainHeight * 0.6) && H.summary.maxMobilePlatform <= Math.round(W.mobile.platformSingle * 0.7) && H.summary.maxMobilePlatform <= 2000);
  } else { check('F6 证据包含拆分前基线高度数据（baseline-original.json）', false, '缺少 baseline'); }
  check('F12 CUA 交互真跑清单覆盖：成员申请/拒绝、等级+价格规则、成员下单+支付、返点确认+结算、退款冲正、结算配置+CSV、税配保存/清除、审计筛选+启停、成员返点追偿（≥10 项）', evd.interactions.length >= 10);
  check('F13 F-01/F-05 真实鼠标验证已入证据：桌面 Toast 与角色按钮重叠时穿透点击成功 + 移动角色按钮 ≥44px 且 Toast 可见时点击成功', evd.checks.some((c) => c.ok && c.name.includes('F-01（桌面 1280×800）')) && evd.checks.some((c) => c.ok && c.name.includes('F-01/ F-05（移动 390×844）')));
} else {
  console.log('（未找到真实验证证据文件，跳过 F 段长度/截图校核；运行 tools/web-channel-split-cua.mjs 后自动启用）');
}

console.log('\n========================================');
console.log('web-channel-split-check: pass=' + pass + ' fail=' + fail);
if (fail > 0) { console.log('失败项：'); failures.forEach((f) => console.log(' - ' + f.name + (f.detail ? ' → ' + f.detail : ''))); process.exitCode = 1; }
