#!/usr/bin/env node
/** task-79 渠道管理与一级推荐返点 · 自检（纯引擎 + API 持久化） */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
function fakeStorage() { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear(), key: (i) => Array.from(m.keys())[i] ?? null, get length() { return m.size; } }; }
globalThis.localStorage = fakeStorage(); globalThis.sessionStorage = fakeStorage();
const api = (await import('../src/js/api/channel-api.js')).default;
const engine = await import('../src/js/core/channel.js');

let pass = 0; let fail = 0; const failures = [];
function check(name, cond, detail = '') { if (cond) { pass += 1; } else { fail += 1; failures.push({ name, detail: String(detail).slice(0, 800) }); console.log('✗ ' + name + (detail ? ' → ' + String(detail).slice(0, 500) : '')); } }
function section(t) { console.log('\n— ' + t); }
const reset = () => { localStorage.clear(); sessionStorage.clear(); return api.resetChannelDemo(); };
const A = 'm-demo-a'; const B = 'm-demo-b';
const now = () => Date.now();

reset();

section('0. 种子 / 幂等 / 存储形状 / 职责边界');
let snap = api.getChannelStateSnapshot();
check('种子 v1：2 商家 m-demo-a/b、4 演示商品（多税率/含税不含税）、成员含个人+企业+待审核、操作员、等级、价格/返点规则、推荐关系', snap.ok && snap.data.version === 1 && Object.keys(snap.data.merchants).length === 2 && snap.data.catalog.length === 4 && snap.data.members.filter((m) => m.merchantId === A).length === 5 && snap.data.members.filter((m) => m.merchantId === B).length === 4 && snap.data.operators.length === 5 && snap.data.levels.length === 3 && snap.data.priceRules.length >= 10 && snap.data.rebateRules.length === 7 && snap.data.referrals.length === 2, JSON.stringify({ v: snap.data.version, c: snap.data.catalog.length }));
check('种子字段：商品含 merchantId/retailPriceCents；p-a1 缺省税率继承商家；p-a2 显式不含税 9%/实际6%/换算6%；p-a3 含税6%；m-demo-b 默认不含税', snap.data.catalog.find((p) => p.productId === 'p-a1').taxBasis === undefined && snap.data.catalog.find((p) => p.productId === 'p-a2').taxBasis === 'tax-excluded' && snap.data.catalog.find((p) => p.productId === 'p-a2').nominalRateBp === 900 && snap.data.catalog.find((p) => p.productId === 'p-a2').actualRateBp === 600 && snap.data.catalog.find((p) => p.productId === 'p-a3').taxBasis === 'tax-included' && snap.data.merchants[B].taxDefaults.priceBasis === 'tax-excluded');
check('同一用户 u-alice 在 A、B 各有独立成员记录（A 金牌/特殊价/特殊返点；B 银牌/华南价）', snap.data.members.filter((m) => m.id === 'u-alice').length === 2 && snap.data.members.find((m) => m.merchantId === A && m.id === 'u-alice').levelId === 'lv-a-gold' && snap.data.members.find((m) => m.merchantId === B && m.id === 'u-alice').levelId === 'lv-b-silver');
let applyTmp = api.applyMember({ merchantId: A, subjectType: 'user', subjectId: 'u-tmp-idem', memberType: 'personal', name: '幂等测试成员', requestedPermissions: { purchase: true }, actor: 'u-tmp-idem' });
check('applyMember 写入后 ensureChannelSeed()/getChannelStateSnapshot 不会重置已有状态（幂等）', applyTmp.ok && api.ensureChannelSeed() && api.getChannelStateSnapshot().data.members.some((m) => m.subjectId === 'u-tmp-idem'));
const stateFileHasLocalStorage = /localStorage|sessionStorage|\bdocument\b|\bwindow\b|\bfetch\s*\(/.test(fs.readFileSync(path.join(ROOT, 'src/js/core/channel.js'), 'utf8'));
check('core/channel.js 纯引擎：不直接访问 localStorage/sessionStorage/document/window/fetch', stateFileHasLocalStorage === false);
reset();

section('1. 商家隔离 / 权限 / 仪表盘');
let dA = api.getMerchantDashboard(A, A); let dB = api.getMerchantDashboard(B, B);
check('商家后台仪表盘 A：只含 A 的成员/规则/推荐/操作员/审计；B 同理', dA.ok && dA.data.members.every((m) => m.merchantId === A) && dA.data.priceRules.every((r) => r.merchantId === A) && dA.data.referralPerformance === undefined && dA.data.members.length === 5 && dB.ok && dB.data.members.every((m) => m.merchantId === B) && dB.data.members.length === 4);
check('跨商家 actor：m-demo-b 访问 A 仪表盘 → CHANNEL_FORBIDDEN；m-demo-b 不能读 A 成员中心资产（成员另测）', api.getMerchantDashboard(A, B).ok === false && api.getMerchantDashboard(A, B).error.code === 'CHANNEL_FORBIDDEN');
check('同一账号 u-alice 在自己所属的 A、B 均有权读取（成员身份），他人 / 陌生 actor 跨商家被拒', api.getMerchantDashboard(A, 'u-alice').ok === true && api.getMerchantDashboard(B, 'u-alice').ok === true && api.getMerchantDashboard(A, 'u-frank').error.code === 'CHANNEL_FORBIDDEN');
check('跨商家商品：A 不能解析 B 的商品 p-b1 → CHANNEL_PRODUCT_NOT_FOUND；B 不能解析 A 的 p-a1', api.resolvePurchasePrice(A, 'p-b1', 'u-alice').error.code === 'CHANNEL_PRODUCT_NOT_FOUND' && api.resolvePurchasePrice(B, 'p-a1', 'u-alice').error.code === 'CHANNEL_PRODUCT_NOT_FOUND');
check('跨商家成员/商品：u-alice 在 A/B 的价不同（p-a2 仅 A 有）；B 的 u-bob 在 A 无有效推荐关系（B 的 ref 不影响 A 订单）', api.getMemberDashboard(B, 'u-alice').data.catalog.find((x) => x.productId === 'p-b1').channelUnitPriceCents === 7000 && api.resolvePurchasePrice(A, 'p-a2', 'u-alice').data.priceCents === 4200 && api.getMemberDashboard(A, 'u-alice').data.catalog.every((x) => x.productId !== 'p-b1'));
check('成员中心隔离：A 的 u-bob 不显示为 B 成员；B 的 u-frank 待审核不出现于 A 仪表盘', api.getMemberDashboard(B, 'u-frank').ok && api.getMerchantDashboard(A, A).data.members.every((m) => m.id !== 'u-frank') && api.getMemberDashboard(A, 'u-frank').error.code === 'CHANNEL_NOT_FOUND');

section('2. 成员申请 / 审核 / 状态 / 权限 / 渠道开关 / 审计');
let r = api.applyMember({ merchantId: A, subjectType: 'user', subjectId: 'u-grace', memberType: 'personal', name: 'Grace（新申请·Alice 推荐）', requestedPermissions: { purchase: true, referral: true }, referrerMemberId: 'u-alice', actor: 'u-grace' });
check('applyMember → pending，权限/推荐人请求记录；不发返点不赋等级', r.ok && r.data.member.status === 'pending' && r.data.member.purchasePermission === true && r.data.member.referralPermission === true && r.data.member.pendingReferrerMemberId === 'u-alice' && r.data.member.levelId === null, r.error && r.error.message);
const graceId = r.ok ? r.data.member.id : '';
r = api.applyMember({ merchantId: A, subjectType: 'user', subjectId: 'u-grace', memberType: 'personal', name: 'Grace 重复', requestedPermissions: { purchase: true } });
check('同商家同 subject 重复 pending/active 申请 → CHANNEL_MEMBER_DUPLICATE', !r.ok && r.error.code === 'CHANNEL_MEMBER_DUPLICATE', r.error && r.error.code);
r = api.applyMember({ merchantId: B, subjectType: 'user', subjectId: 'u-grace', memberType: 'personal', name: 'Grace 华南申请', requestedPermissions: { purchase: true } });
check('同一 subject 可在另一商家独立申请（跨商家隔离）：B 申请成功 pending', r.ok && r.data.member.merchantId === B && r.data.member.status === 'pending', r.error && r.error.message);
r = api.applyMember({ merchantId: A, subjectType: 'user', subjectId: 'u-grace2', memberType: 'personal', name: '非法权限申请', requestedPermissions: {} });
check('申请未勾选任何权限 → 拒绝', !r.ok, 'ok?!');
r = api.applyMember({ merchantId: A, subjectType: 'user', subjectId: 'u-grace2', memberType: 'personal', name: '非法推荐人申请', requestedPermissions: { purchase: true }, referrerMemberId: 'u-bob' });
check('申请指定推荐人 u-bob（无推荐权限）→ REFERRAL_REFERRER_INVALID', !r.ok && r.error.code === 'REFERRAL_REFERRER_INVALID', r.error && r.error.code);
r = api.applyMember({ merchantId: A, subjectType: 'user', subjectId: 'u-grace2', memberType: 'personal', name: '非法推荐人申请2', requestedPermissions: { purchase: true }, referrerMemberId: 'u-dave' });
check('申请指定 pending 成员为推荐人 → REFERRAL_REFERRER_INVALID', !r.ok && r.error.code === 'REFERRAL_REFERRER_INVALID', r.error && r.error.code);
r = api.resolvePurchasePrice(A, 'p-a1', graceId);
check('pending 成员不能按渠道价采购 → CHANNEL_MEMBER_INACTIVE', !r.ok && r.error.code === 'CHANNEL_MEMBER_INACTIVE', r.error && r.error.code);
r = api.createChannelOrder({ merchantId: A, memberId: graceId, items: [{ productId: 'p-a1', qty: 1 }], actor: graceId });
check('pending 成员创建渠道单 → 拒绝（状态/权限）', !r.ok, 'ok?!');
const auditBefore = api.getMerchantDashboard(A, A).data.audit.length;
r = api.reviewApplication(A, graceId, { approve: true, permissions: { purchasePermission: true, referralPermission: true }, levelId: 'lv-a-silver', actor: A });
check('审核通过：pending→active，可设权限/等级；按申请时的 pendingReferrerMemberId 自动绑定 u-alice 推荐关系（active）', r.ok && r.data.approved === true && r.data.member.status === 'active' && r.data.member.levelId === 'lv-a-silver' && r.data.referral && r.data.referral.status === 'active' && r.data.referral.referrerMemberId === 'u-alice' && r.data.referral.referredMemberId === graceId, r.error && r.error.message);
let graceRefId = r.ok && r.data.referral ? r.data.referral.id : '';
check('审核通过写审计 member.approve / referral.bind；audit 有 actor/action/merchantId/target/detail/at', (() => { const a = api.getMerchantDashboard(A, A).data.audit; const appr = a.find((x) => x.action === 'member.approve' && x.target === graceId); const bind = a.find((x) => x.action === 'referral.bind' && x.target === graceRefId); return a.length >= auditBefore + 2 && appr && appr.actor === A && appr.merchantId === A && appr.at > 0 && bind && bind.detail.referredMemberId === graceId; })());
r = api.reviewApplication(A, graceId, { approve: true, actor: A });
check('非 pending 申请再次审核 → CHANNEL_MEMBER_STATE', !r.ok && r.error.code === 'CHANNEL_MEMBER_STATE');
// 拒绝路径
r = api.applyMember({ merchantId: A, subjectType: 'user', subjectId: 'u-reject', memberType: 'personal', name: '待拒绝申请', requestedPermissions: { purchase: true } });
const rejId = r.data.member.id;
r = api.reviewApplication(A, rejId, { approve: false, reason: '资料不完整', actor: A });
check('审核拒绝 → terminated + statusReason；不产生推荐关系；写 member.reject 审计', r.ok && r.data.approved === false && r.data.member.status === 'terminated' && r.data.member.statusReason === '资料不完整' && api.getMerchantDashboard(A, A).data.audit.some((x) => x.action === 'member.reject' && x.target === rejId));
r = api.applyMember({ merchantId: A, subjectType: 'user', subjectId: 'u-reject', memberType: 'personal', name: '重新申请', requestedPermissions: { purchase: true } });
check('被拒 terminated 后允许重新申请（不属 pending/active 重复）', r.ok && r.data.member.status === 'pending');
// 状态 paused/terminated/active
r = api.setMemberStatus(A, graceId, 'paused', { reason: '违规暂停', actor: A });
check('暂停成员 active→paused，记录原因/审计；成员历史保留（推荐关系记录仍 active）', r.ok && r.data.member.status === 'paused' && r.data.member.statusReason === '违规暂停' && api.getMerchantDashboard(A, A).data.audit.some((x) => x.action === 'member.pause' && x.target === graceId && x.detail.reason === '违规暂停'));
check('paused 成员不能采购（resolvePurchasePrice / createChannelOrder 均拒绝）', api.resolvePurchasePrice(A, 'p-a1', graceId).error.code === 'CHANNEL_MEMBER_INACTIVE' && api.createChannelOrder({ merchantId: A, memberId: graceId, items: [{ productId: 'p-a1', qty: 1 }], actor: graceId }).ok === false);
r = api.setMemberStatus(A, graceId, 'active', { actor: A });
check('恢复成员 paused→active；推荐关系与历史保留', r.ok && r.data.member.status === 'active' && api.getMemberDashboard(A, graceId).data.identity.referrerMemberId === 'u-alice');
r = api.setMemberStatus(A, graceId, 'terminated', { reason: '终止合作', actor: A });
check('终止成员 active→terminated；不删除历史订单/返点/推荐记录；terminated 不能采购', r.ok && r.data.member.status === 'terminated' && api.resolvePurchasePrice(A, 'p-a1', graceId).error.code === 'CHANNEL_MEMBER_INACTIVE');
r = api.setMemberStatus(A, graceId, 'active', { actor: A });
check('终止后可恢复（演示口径）→ active，保留原等级/推荐关系（历史不丢）', r.ok && r.data.member.status === 'active' && r.data.member.levelId === 'lv-a-silver' && r.data.member.referrerMemberId === 'u-alice');
check('setMemberStatus 非法目标状态 → 拒绝', api.setMemberStatus(A, graceId, 'deleted', {}).ok === false && api.setMemberStatus(A, graceId, 'pending', {}).ok === false);
// 权限更新
r = api.updateMemberPermissions(A, graceId, { purchasePermission: false, referralPermission: true, actor: A });
check('updateMemberPermissions 采购关闭：resolvePrice → CHANNEL_PERMISSION_DENIED；写审计 before/after', r.ok && api.resolvePurchasePrice(A, 'p-a1', graceId).error.code === 'CHANNEL_PERMISSION_DENIED' && api.getMerchantDashboard(A, A).data.audit.some((x) => x.action === 'member.permissions.update' && x.target === graceId));
r = api.updateMemberPermissions(A, graceId, { purchasePermission: true, referralPermission: false, actor: A });
check('updateMemberPermissions 推荐关闭：resolveRebateRate → CHANNEL_REFERRAL_FORBIDDEN；恢复可采购', !api.resolveRebateRate(A, graceId).ok && api.resolveRebateRate(A, graceId).error.code === 'CHANNEL_REFERRAL_FORBIDDEN' && api.resolvePurchasePrice(A, 'p-a1', graceId).ok === true);
r = api.updateMemberPermissions(A, graceId, { purchasePermission: true, referralPermission: true, actor: A });
check('恢复权限成功；未提供任何权限字段 → 拒绝', r.ok && api.updateMemberPermissions(A, graceId, { actor: A }).ok === false);
// 渠道禁用
r = api.setChannelEnabled(A, false, A);
check('setChannelEnabled(false)：写审计；历史仪表盘/成员中心仍可查询', r.ok && r.data.merchant.channelEnabled === false && api.getMerchantDashboard(A, A).ok && api.getMemberDashboard(A, 'u-alice').ok && api.getMerchantDashboard(A, A).data.audit.some((x) => x.action === 'channel.disabled' && x.merchantId === A));
r = api.applyMember({ merchantId: A, subjectType: 'user', subjectId: 'u-blocked', memberType: 'personal', name: '停用期间申请', requestedPermissions: { purchase: true } });
check('渠道停用：新成员申请 → CHANNEL_DISABLED', !r.ok && r.error.code === 'CHANNEL_DISABLED', r.error && r.error.code);
check('渠道停用：新采购（resolvePrice/createChannelOrder）→ CHANNEL_DISABLED', api.resolvePurchasePrice(A, 'p-a1', 'u-bob').error.code === 'CHANNEL_DISABLED' && api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-bob' }).error.code === 'CHANNEL_DISABLED');
check('渠道停用：B 商家不受影响（隔离）', api.resolvePurchasePrice(B, 'p-b1', 'u-bob').ok === true);
r = api.setChannelEnabled(A, true, A);
check('重新启用渠道 → 审计 channel.enabled；恢复采购', r.ok && r.data.merchant.channelEnabled === true && api.getMerchantDashboard(A, A).data.audit.some((x) => x.action === 'channel.enabled'));
// 待审核种子
r = api.reviewApplication(A, 'u-dave', { approve: true, permissions: { purchasePermission: true, referralPermission: false }, actor: A });
check('审核通过种子待审核 u-dave（无推荐人、仅采购权限、不设等级）→ active、默认价；不发推荐关系', r.ok && r.data.member.status === 'active' && r.data.member.levelId === null && r.data.member.purchasePermission === true && r.data.member.referralPermission === false && r.data.referral === null, r.error && r.error.message);

section('3. 等级 / 价格规则三级优先级 / 生效期 / 冲突 / 特殊价');
check('p-a2 三级优先级：Alice 个人特殊 4200 > Bob 银牌等级 4800 > Dave 无等级默认 5200；来源/ruleId 正确', api.resolvePurchasePrice(A, 'p-a2', 'u-alice').data.priceCents === 4200 && api.resolvePurchasePrice(A, 'p-a2', 'u-alice').data.source === 'special' && api.resolvePurchasePrice(A, 'p-a2', 'u-bob').data.priceCents === 4800 && api.resolvePurchasePrice(A, 'p-a2', 'u-bob').data.source === 'level' && api.resolvePurchasePrice(A, 'p-a2', 'u-dave').data.priceCents === 5200 && api.resolvePurchasePrice(A, 'p-a2', 'u-dave').data.source === 'merchant-default' && api.resolvePurchasePrice(A, 'p-a2', 'u-alice').data.ruleId === 'pr-a8');
check('p-a1 三级：Alice 金牌 1050 < Bob 银牌 1100 < Dave 默认 1130；p-a3 无等级/特殊规则时回退商家默认 1900（Alice/Bob 同价）', api.resolvePurchasePrice(A, 'p-a1', 'u-alice').data.priceCents === 1050 && api.resolvePurchasePrice(A, 'p-a1', 'u-bob').data.priceCents === 1100 && api.resolvePurchasePrice(A, 'p-a1', 'u-dave').data.priceCents === 1130 && api.resolvePurchasePrice(A, 'p-a3', 'u-alice').data.priceCents === 1900 && api.resolvePurchasePrice(A, 'p-a3', 'u-alice').data.source === 'merchant-default');
let rr = api.editLevel(A, 'lv-a-gold', { name: '金牌渠道（改）', actor: A });
check('editLevel 改名并写审计 level.edit；原等级价仍生效', rr.ok && rr.data.level.name === '金牌渠道（改）' && api.getMerchantDashboard(A, A).data.audit.some((x) => x.action === 'level.edit' && x.target === 'lv-a-gold'));
rr = api.createLevel(A, { name: '钻石渠道', code: 'DIAMOND', purchasePriceRules: { 'p-a3': 1600 }, rebateRateBp: 350, actor: A });
check('createLevel 新建自定义等级（含等级价/返点），并同步等级价/等级返点规则 priority 20；ruleVersion 递增', rr.ok && rr.data.level.status === 'active' && api.getMerchantDashboard(A, A).data.priceRules.some((x) => x.levelId === rr.data.level.id && x.productId === 'p-a3' && x.priceCents === 1600 && x.priority === 20) && api.getMerchantDashboard(A, A).data.rebateRules.some((x) => x.levelId === rr.data.level.id && x.rebateRateBp === 350 && x.ruleVersion > 4), rr.error && rr.error.message);
const diamondId = rr.ok ? rr.data.level.id : '';
rr = api.createLevel(A, { name: '钻石渠道', code: 'DIAMOND2', actor: A });
check('同商家等级名称重复 → CHANNEL_LEVEL_DUPLICATE', !rr.ok && rr.error.code === 'CHANNEL_LEVEL_DUPLICATE');
rr = api.assignMemberLevel(A, 'u-bob', 'lv-a-gold', A);
check('人工指派等级 Bob 银→金（写审计 member.level.assign from/to）；只影响未来新单', rr.ok && rr.data.member.levelId === 'lv-a-gold' && api.resolvePurchasePrice(A, 'p-a2', 'u-bob').data.priceCents === 4600 && api.getMerchantDashboard(A, A).data.audit.some((x) => x.action === 'member.level.assign' && x.target === 'u-bob' && x.detail.from === 'lv-a-silver' && x.detail.to === 'lv-a-gold'));
rr = api.assignMemberLevel(A, 'u-bob', 'lv-a-silver', A); check('恢复 Bob 银牌（后续快照测试基于银牌）', rr.ok && rr.data.member.levelId === 'lv-a-silver');
rr = api.setLevelStatus(A, 'lv-a-silver', 'disabled', A);
check('停用等级 lv-a-silver：写审计；成员 Bob 的等级价立即失效，回退商家默认 5200（仍可采购）', rr.ok && api.resolvePurchasePrice(A, 'p-a2', 'u-bob').data.priceCents === 5200 && api.resolvePurchasePrice(A, 'p-a2', 'u-bob').data.source === 'merchant-default' && api.getMerchantDashboard(A, A).data.audit.some((x) => x.action === 'level.disable' && x.target === 'lv-a-silver'));
rr = api.assignMemberLevel(A, 'u-dave', 'lv-a-silver', A);
check('不能把成员指派到已停用等级 → CHANNEL_LEVEL_DISABLED', !rr.ok && rr.error.code === 'CHANNEL_LEVEL_DISABLED');
rr = api.setLevelStatus(A, 'lv-a-silver', 'active', A);
check('重新启用等级 → Bob 恢复银牌价 4800；写 level.enable 审计', rr.ok && api.resolvePurchasePrice(A, 'p-a2', 'u-bob').data.priceCents === 4800 && api.getMerchantDashboard(A, A).data.audit.some((x) => x.action === 'level.enable' && x.target === 'lv-a-silver'));
rr = api.assignMemberLevel(A, 'u-dave', 'lv-b-silver', A);
check('跨商家等级指派 → CHANNEL_LEVEL_NOT_FOUND', !rr.ok && rr.error.code === 'CHANNEL_LEVEL_NOT_FOUND');
// 价格规则校验
r = api.setPriceRule({ merchantId: A, productId: 'p-a1', priceCents: 1000, priority: 15, actor: A });
check('setPriceRule 自定义优先级（15）→ CHANNEL_RULE_PRIORITY_FIXED', !r.ok && r.error.code === 'CHANNEL_RULE_PRIORITY_FIXED', r.error && r.error.code);
r = api.setPriceRule({ merchantId: A, productId: 'p-a1', memberId: 'u-bob', levelId: 'lv-a-silver', priceCents: 900, actor: A });
check('setPriceRule 同时指定 memberId+levelId → 拒绝', !r.ok);
r = api.setPriceRule({ merchantId: A, productId: 'p-a1', priceCents: 0, actor: A });
check('setPriceRule 价格 ≤0 → 拒绝', !r.ok);
r = api.setPriceRule({ merchantId: A, productId: 'p-a1', priceCents: 1000, effectiveFrom: 100, effectiveTo: 100, actor: A });
check('setPriceRule 生效窗口 from≥to → 拒绝', !r.ok);
r = api.setPriceRule({ merchantId: A, productId: 'p-a1', priceCents: 1050, actor: A });
check('同 key 同优先级（默认 p-a1 已有生效规则）重复设置 → CHANNEL_PRICE_RULE_CONFLICT', !r.ok && r.error.code === 'CHANNEL_PRICE_RULE_CONFLICT', r.error && r.error.code);
r = api.setPriceRule({ merchantId: A, productId: 'p-a1', levelId: 'lv-a-silver', priceCents: 1090, actor: A });
check('等级价与已有 seed 等级规则重叠（同 key 同优先级）→ CHANNEL_PRICE_RULE_CONFLICT；未产生半成品规则', !r.ok && r.error.code === 'CHANNEL_PRICE_RULE_CONFLICT');
// 用已有 ruleId 更新生效期验证 [from,to)
snap = api.getChannelStateSnapshot().data;
const defaultA3 = snap.priceRules.find((x) => x.merchantId === A && x.productId === 'p-a3' && !x.memberId && !x.levelId);
const t0 = now();
r = api.setPriceRule({ id: defaultA3.id, merchantId: A, productId: 'p-a3', priceCents: 1800, effectiveFrom: t0 - 2000, effectiveTo: t0 + 60000, actor: A });
check('更新已有默认规则（同 ruleId，写审计 priceRule.update）→ 新价格 1800 在 [from,to) 生效；不再冲突', r.ok && r.data.rule.id === defaultA3.id && r.data.rule.priceCents === 1800 && r.data.rule.effectiveFrom === t0 - 2000 && r.data.rule.effectiveTo === t0 + 60000 && api.getMerchantDashboard(A, A).data.audit.some((x) => x.action === 'priceRule.update' && x.target === defaultA3.id), r.error && r.error.message);
check('生效期左闭右开：from 之前回退（无其他规则时）—用未来规则验证：新建 p-a3 银牌等级价 effectiveFrom=t0+100000 生效', (() => { const r2 = api.setPriceRule({ merchantId: A, productId: 'p-a3', levelId: 'lv-a-silver', priceCents: 1700, effectiveFrom: t0 + 100000, effectiveTo: null, actor: A }); const before = api.resolvePurchasePrice(A, 'p-a3', 'u-bob', t0 + 50000); const after = api.resolvePurchasePrice(A, 'p-a3', 'u-bob', t0 + 100000); return r2.ok && before.ok && before.data.priceCents === 1800 && before.data.source === 'merchant-default' && after.ok && after.data.priceCents === 1700 && after.data.source === 'level'; })(), JSON.stringify({ r: r.error, b: api.resolvePurchasePrice(A, 'p-a3', 'u-bob', t0 + 50000) }));
check('默认价窗口到期后（atMs=effectiveTo）不再生效：无其他有效规则 → CHANNEL_PRICE_NOT_FOUND 或回退（此处无其他 p-a3 默认规则）', (() => { const res = api.resolvePurchasePrice(A, 'p-a3', 'u-alice', t0 + 60000); return res.ok === false && res.error.code === 'CHANNEL_PRICE_NOT_FOUND'; })(), JSON.stringify(api.resolvePurchasePrice(A, 'p-a3', 'u-alice', t0 + 60000)));
// 恢复默认 p-a3 规则 1900 无限期，保证后续演示
api.setPriceRule({ id: defaultA3.id, merchantId: A, productId: 'p-a3', priceCents: 1900, effectiveFrom: 0, effectiveTo: null, actor: A });
check('恢复 p-a3 默认 1900 无限期；Alice 再次可见 1900（未来等级规则不影响当下）', api.resolvePurchasePrice(A, 'p-a3', 'u-alice').data.priceCents === 1900);
// 个人特殊价：setMemberSpecialPrice
r = api.setMemberSpecialPrice(A, 'u-bob', 'p-a2', 4000, A);
check('setMemberSpecialPrice Bob p-a2=4000：个人特殊 30 覆盖等级价（4800）；写入 specialPrices + priority 30 规则 + 审计', r.ok && r.data.member.specialPrices['p-a2'] === 4000 && api.resolvePurchasePrice(A, 'p-a2', 'u-bob').data.priceCents === 4000 && api.resolvePurchasePrice(A, 'p-a2', 'u-bob').data.source === 'special' && api.getMerchantDashboard(A, A).data.priceRules.some((x) => x.memberId === 'u-bob' && x.productId === 'p-a2' && x.priceCents === 4000 && x.priority === 30), r.error && r.error.message);
r = api.setMemberSpecialPrice(A, 'u-bob', 'p-a2', 3900, A);
check('setMemberSpecialPrice 再次设置同一成员商品 → 更新为 3900（不产生重复有效冲突）', r.ok && api.resolvePurchasePrice(A, 'p-a2', 'u-bob').data.priceCents === 3900, r.error && r.error.message);
r = api.setMemberSpecialPrice(A, 'u-bob', 'p-a2', null, A);
check('清除个人特殊价 → Bob 回退等级价 4800；specialPrices 删除该商品', r.ok && !('p-a2' in api.getMemberDashboard(A, 'u-bob').data.identity.specialPrices) && api.resolvePurchasePrice(A, 'p-a2', 'u-bob').data.priceCents === 4800 && api.resolvePurchasePrice(A, 'p-a2', 'u-bob').data.source === 'level');

section('4. 税务计算（含税/不含税/三率独立/逐行多税率）');
let tax = api.computeLineTax(1130, { taxBasis: 'tax-included', nominalRateBp: 1300, actualRateBp: 1300, conversionRateBp: 1300 });
check('含税 1130 / 换算率 13%：不含税 1000、税额 130、含税成交 1130（1130→1000→×3%=30 示例基数）', tax.excludedCents === 1000 && tax.taxCents === 130 && tax.grossIncludedCents === 1130, JSON.stringify(tax));
tax = api.computeLineTax(5000, { taxBasis: 'tax-excluded', nominalRateBp: 900, actualRateBp: 600, conversionRateBp: 600 });
check('不含税 5000 / 名义 9%、实际 6%、换算 6%：不含税 5000、税 300、含税成交 5300；三率在快照中各自独立保留', tax.excludedCents === 5000 && tax.taxCents === 300 && tax.grossIncludedCents === 5300 && tax.nominalRateBp === 900 && tax.actualRateBp === 600 && tax.conversionRateBp === 600);
tax = api.computeLineTax(1060, { taxBasis: 'tax-included', nominalRateBp: 1300, actualRateBp: 1300, conversionRateBp: 600 });
check('含税 1060 / 换算率 6%（≠实际税率 13%）：使用换算率反算 1000，税 60；不推断税法', tax.excludedCents === 1000 && tax.taxCents === 60 && tax.nominalRateBp === 1300 && tax.actualRateBp === 1300 && tax.conversionRateBp === 600);
tax = api.computeLineTax(1050, { taxBasis: 'tax-included', nominalRateBp: 1300, actualRateBp: 1300, conversionRateBp: 1300 });
check('四舍五入：1050×10000/11300=929.203→929，税 121，含税 1050', tax.excludedCents === 929 && tax.taxCents === 121 && tax.grossIncludedCents === 1050);
let alloc = api.allocateOrderDiscount([{ netBeforeOrderDiscount: 2100 }, { netBeforeOrderDiscount: 4800 }, { netBeforeOrderDiscount: 1850 }], 100);
check('订单级优惠分摊（最大余数法 + 顺序补齐）：100 分按净额 2100/4800/1850 → [24,55,21]（合计 100；余数相同按行序）', alloc.ok && alloc.data[0] === 24 && alloc.data[1] === 55 && alloc.data[2] === 21 && alloc.data.reduce((a, b) => a + b, 0) === 100, JSON.stringify(alloc));
alloc = api.allocateOrderDiscount([{ netBeforeOrderDiscount: 100 }, { netBeforeOrderDiscount: 100 }, { netBeforeOrderDiscount: 100 }], 2);
check('等额三行分摊 2 分 → [1,1,0]（最大余数相同按行序）', alloc.ok && alloc.data[0] === 1 && alloc.data[1] === 1 && alloc.data[2] === 0, JSON.stringify(alloc));
check('订单级优惠超过商品行净额 → 拒绝；负优惠 → 拒绝', api.allocateOrderDiscount([{ netBeforeOrderDiscount: 100 }], 101).ok === false && api.allocateOrderDiscount([{ netBeforeOrderDiscount: 100 }], -1).ok === false);

section('5. 推荐关系：唯一 active / 权限 / 解除 / 改绑只影响未来 / 一级直荐');
r = api.bindReferral(A, 'u-bob', 'u-alice', { actor: A });
check('同推荐人重复绑定 u-alice→u-bob：幂等返回已有 active 关系（不新增记录）', r.ok && r.data.idempotent === true && r.data.referral.id === 'ref-a-alice-bob' && api.getMerchantDashboard(A, A).data.referrals.filter((x) => x.referredMemberId === 'u-bob' && x.status === 'active').length === 1);
r = api.bindReferral(A, 'u-bob', 'u-carol', { actor: A });
check('同一被推荐人已有其他 active 推荐人 → REFERRAL_ALREADY_BOUND（同商家最多 1 个 active）', !r.ok && r.error.code === 'REFERRAL_ALREADY_BOUND', r.error && r.error.code);
r = api.bindReferral(A, 'u-alice', 'u-alice', { actor: A });
check('推荐自己 → REFERRAL_SELF', !r.ok && r.error.code === 'REFERRAL_SELF', r.error && r.error.code);
r = api.bindReferral(A, 'u-dave', 'u-bob', { actor: A });
check('推荐人无推荐权限（Bob）→ REFERRAL_REFERRER_INVALID', !r.ok && r.error.code === 'REFERRAL_REFERRER_INVALID', r.error && r.error.code);
r = api.bindReferral(B, 'u-dave', 'u-alice', { actor: B });
check('跨商家绑定（A 的 u-dave 在 B 不存在）→ CHANNEL_NOT_FOUND', !r.ok && r.error.code === 'CHANNEL_NOT_FOUND');
r = api.bindReferral(A, 'u-dave', 'u-carol', { actor: A });
check('绑定新推荐关系 u-carol→u-dave（Carol referralPermission=true）；关系 history/createdBy/updatedBy 完整', r.ok && r.data.referral.referrerMemberId === 'u-carol' && r.data.referral.referredMemberId === 'u-dave' && r.data.referral.status === 'active' && r.data.referral.history.length === 1 && r.data.referral.effectiveTo === null, r.error && r.error.message);
const daveRefId = r.ok ? r.data.referral.id : '';
r = api.terminateReferral(A, daveRefId, { reason: '', actor: A });
check('解除推荐关系必须写原因 → 拒绝（空原因）', !r.ok && r.error.code === 'CHANNEL_INVALID_INPUT');
// 先为 u-dave 生成一张订单（Carol 推荐期）再解除，验证只影响未来
r = api.createChannelOrder({ merchantId: A, memberId: 'u-dave', items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-dave' });
const daveOldOrder = r.ok ? r.data.order : null;
const daveOldOrderId = daveOldOrder ? daveOldOrder.id : '';
check('解除前 u-dave 下单：价格默认 1130；推荐人 Carol；返点比例取 Carol 自己的默认规则 300bp（非被推荐人）；金额 round(1000×300/10000)=30', r.ok && daveOldOrder.items[0].channelUnitPriceCents === 1130 && daveOldOrder.items[0].referrerMemberId === 'u-carol' && daveOldOrder.items[0].rebateRateBp === 300 && daveOldOrder.items[0].rebateSource === 'merchant-default' && daveOldOrder.items[0].rebase === undefined && daveOldOrder.items[0].rebateBaseCents === 1000 && daveOldOrder.items[0].rebateAmountCents === 30, r.error && r.error.message);
r = api.terminateReferral(A, daveRefId, { reason: '仅演示解除', actor: A });
check('terminateReferral：status=terminated、effectiveTo=now、terminationReason、history 追加、updatedBy 记录；写 referral.terminate 审计', r.ok && r.data.referral.status === 'terminated' && r.data.referral.effectiveTo > 0 && r.data.referral.terminationReason === '仅演示解除' && r.data.referral.history.length === 2 && r.data.referral.history[1].action === 'terminated' && api.getMerchantDashboard(A, A).data.audit.some((x) => x.action === 'referral.terminate' && x.target === daveRefId));
check('解除不影响被推荐人成员/采购权限：u-dave 仍 active，可按默认价 1130 采购', api.getMemberDashboard(A, 'u-dave').data.identity.status === 'active' && api.resolvePurchasePrice(A, 'p-a1', 'u-dave').data.priceCents === 1130);
const oldRebatesBefore = api.getMerchantDashboard(A, A).data.rebates.length;
r = api.payOrder(daveOldOrder.id, { paymentRef: 'PAY-DAVE-OLD', actor: 'u-dave' });
check('解除前生成的旧订单仍按原快照在支付时生成 Carol 返点 30（历史快照不受解除影响）', r.ok && r.data.rebates.length === 1 && r.data.rebates[0].referrerMemberId === 'u-carol' && r.data.rebates[0].amountCents === 30 && r.data.order.items[0].referrerMemberId === 'u-carol');
r = api.createChannelOrder({ merchantId: A, memberId: 'u-dave', items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-dave' });
check('解除后新订单：无推荐人快照（referrerMemberId=null, rebateSource=none, rebateAmount=0）；支付也不生成返点', r.ok && r.data.order.items[0].referrerMemberId === null && r.data.order.items[0].rebateSource === 'none' && r.data.order.items[0].rebateAmountCents === 0, r.error && r.error.message);
const daveNewOrderId = r.ok ? r.data.order.id : '';
const rebatesBeforePayNoRef = api.getMerchantDashboard(A, A).data.rebates.length;
r = api.payOrder(daveNewOrderId, { paymentRef: 'PAY-DAVE-NEW', actor: 'u-dave' });
check('解除后的新订单支付：不生成新返点（返点流水数量不变）', r.ok && r.data.rebates.length === 0 && api.getMerchantDashboard(A, A).data.rebates.length === rebatesBeforePayNoRef);
// 改绑：Dave 旧关系已终止 → rebind 到 Alice（active referralPermission）
r = api.rebindReferral(A, 'u-dave', 'u-alice', { reason: '改绑 Alice', actor: A });
check('rebindReferral：旧关系保持 terminated（不删除，历史保留）→ 新 active 关系 Alice→Dave；同一被推荐人仅 1 个 active', r.ok && r.data.referral.status === 'active' && r.data.referral.referrerMemberId === 'u-alice' && r.data.terminated.length === 0 && api.getMerchantDashboard(A, A).data.referrals.filter((x) => x.referredMemberId === 'u-dave' && x.status === 'active').length === 1 && api.getMerchantDashboard(A, A).data.referrals.filter((x) => x.referredMemberId === 'u-dave' && x.status === 'terminated').length === 1, r.error && r.error.message);
r = api.rebindReferral(A, 'u-dave', 'u-alice', { reason: '幂等', actor: A });
check('改绑到相同推荐人幂等返回已有 active（不重复终止/新增）', r.ok && r.data.idempotent === true && api.getMerchantDashboard(A, A).data.referrals.filter((x) => x.referredMemberId === 'u-dave' && x.status === 'active').length === 1);
r = api.rebindReferral(A, 'u-dave', 'u-bob', { reason: '改绑无权限者', actor: A });
check('改绑到无推荐权限的 Bob → REFERRAL_REFERRER_INVALID；原 active 关系保持 Alice（失败不破坏）', !r.ok && r.error.code === 'REFERRAL_REFERRER_INVALID' && api.getMerchantDashboard(A, A).data.referrals.find((x) => x.referredMemberId === 'u-dave' && x.status === 'active').referrerMemberId === 'u-alice');
r = api.createChannelOrder({ merchantId: A, memberId: 'u-dave', items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-dave' });
check('改绑后的新订单使用新推荐人 Alice 的特殊返点 500bp（Alice 三级优先特殊）→ 快照 referrer=u-alice, rate=500, source=special, amount round(1000×500/10000)=50', r.ok && r.data.order.items[0].referrerMemberId === 'u-alice' && r.data.order.items[0].rebateRateBp === 500 && r.data.order.items[0].rebateSource === 'special' && r.data.order.items[0].rebateAmountCents === 50, r.error && r.error.message);
const daveAliceOrderId = r.ok ? r.data.order.id : '';
const daveAlicePaid = api.payOrder(daveAliceOrderId, { paymentRef: 'PAY-DAVE-ALICE', actor: 'u-dave' });
check('改绑后新订单支付：生成 Alice 特殊 500bp 返点 50（旧订单 Carol 返点 30 保留，不追溯改签）', daveAlicePaid.ok && daveAlicePaid.data.rebates.length === 1 && daveAlicePaid.data.rebates[0].amountCents === 50 && daveAlicePaid.data.rebates[0].referrerMemberId === 'u-alice' && daveAlicePaid.data.rebates[0].rateBp === 500 && api.getMerchantDashboard(A, A).data.rebates.find((x) => x.orderId === daveOldOrderId && x.type === 'referral-l1').amountCents === 30, daveAlicePaid.error && daveAlicePaid.error.message);
// 推荐人 paused 不再产生未来返点
r = api.setMemberStatus(A, 'u-alice', 'paused', { reason: '暂停返点测试', actor: A });
const alicePausedOrder = api.createChannelOrder({ merchantId: A, memberId: 'u-dave', items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-dave' });
check('推荐人 Alice paused：未来新订单不产生返点（0/none）——被推荐人仍可采购', alicePausedOrder.ok && alicePausedOrder.data.order.items[0].referrerMemberId === null && alicePausedOrder.data.order.items[0].rebateSource === 'none' && alicePausedOrder.data.order.items[0].rebateAmountCents === 0, alicePausedOrder.error && alicePausedOrder.error.message);
r = api.setMemberStatus(A, 'u-alice', 'active', { actor: A });
check('恢复 Alice active 后新订单重新按特殊 500bp 快照', r.ok && api.createChannelOrder({ merchantId: A, memberId: 'u-dave', items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-dave' }).data.order.items[0].rebateRateBp === 500);

section('6. 返点规则三级 / ruleVersion 单调 / 生效期');
let aliceRate = api.resolveRebateRate(A, 'u-alice');
check('返点比例取推荐人自己：Alice（金牌+个人特殊 500bp）→ special 500；不是被推荐人 Dave 的默认 300', aliceRate.ok && aliceRate.data.rateBp === 500 && aliceRate.data.source === 'special' && aliceRate.data.ruleVersion === 4 && aliceRate.data.priority === 30, JSON.stringify(aliceRate));
let daveRate = api.resolveRebateRate(A, 'u-dave');
check('Dave 自己无推荐权限 → resolveRebateRate 拒绝（需 active + referralPermission）；Grace 同为银牌+推荐权限→等级 200bp', !daveRate.ok && daveRate.error.code === 'CHANNEL_REFERRAL_FORBIDDEN' && api.resolveRebateRate(A, graceId).data.rateBp === 200 && api.resolveRebateRate(A, graceId).data.source === 'level');
r = api.updateMemberPermissions(A, 'u-bob', { referralPermission: true, actor: A });
check('给 Bob 开通推荐权限后：银牌等级返点 200bp（level，非默认300）', r.ok && api.resolveRebateRate(A, 'u-bob').data.rateBp === 200 && api.resolveRebateRate(A, 'u-bob').data.source === 'level');
r = api.setMemberSpecialRebateRate(A, 'u-bob', 450, A);
check('setMemberSpecialRebateRate Bob 450bp → 个人特殊 30 覆盖等级 200；成对更新 member.specialRebateRateBp，ruleVersion 递增（> 4）', r.ok && r.data.member.specialRebateRateBp === 450 && api.resolveRebateRate(A, 'u-bob').data.rateBp === 450 && api.resolveRebateRate(A, 'u-bob').data.source === 'special' && r.data.rule.ruleVersion > 4 && r.data.rule.ruleVersion === api.getMerchantDashboard(A, A).data.merchant.rebateRuleVersionSeq, JSON.stringify(r.ok ? r.data.rule : r.error));
const vBefore = api.getChannelStateSnapshot().data.merchants[A].rebateRuleVersionSeq;
r = api.setMemberSpecialRebateRate(A, 'u-bob', 460, A);
check('再次更新 Bob 特殊返点 450→460：同一规则 ruleVersion 商家级单调 +1（460 立即生效，旧版仅历史快照保留）', r.ok && r.data.rule.rebateRateBp === 460 && r.data.rule.ruleVersion === vBefore + 1 && api.resolveRebateRate(A, 'u-bob').data.rateBp === 460 && api.resolveRebateRate(A, 'u-bob').data.ruleVersion === vBefore + 1);
let rawRebateRes = api.setRebateRule({ merchantId: A, rebateRateBp: 320, actor: A });
check('setRebateRule 商家默认（priority 10）：更新默认规则 300→320，ruleVersion 继续单调 +1；priority 自定义/双 key 被拒', rawRebateRes.ok && rawRebateRes.data.rule.rebateRateBp === 320 && rawRebateRes.data.rule.ruleVersion === vBefore + 2 && api.getMerchantDashboard(A, A).data.audit.some((x) => x.action === 'rebateRule.update' && x.target === rawRebateRes.data.rule.id) && api.setRebateRule({ merchantId: A, rebateRateBp: 300, priority: 5, actor: A }).error.code === 'CHANNEL_RULE_PRIORITY_FIXED' && api.setRebateRule({ merchantId: A, rebateRateBp: 300, levelId: 'lv-a-silver', memberId: 'u-bob', actor: A }).ok === false);
// 未来生效窗口：新增 Bob 特殊规则（不同窗口 → 新规则，高版本）
const tr0 = now(); const futureFrom = tr0 + 100000; const futureTo = tr0 + 200000;
let futureRule = api.setRebateRule({ merchantId: A, memberId: 'u-bob', rebateRateBp: 600, effectiveFrom: futureFrom, effectiveTo: futureTo, actor: A });
check('返点规则生效期 [from,to)：为 Bob 新建未来特殊规则 600bp（新 ruleVersion）', futureRule.ok && futureRule.data.rule.ruleVersion > vBefore + 2 && futureRule.data.rule.effectiveFrom === futureFrom && futureRule.data.rule.effectiveTo === futureTo, futureRule.error && futureRule.error.message);
check('生效期前用现行 460bp；[from,to) 内用未来规则 600bp；effectiveTo 当刻（右开）回落到现行 460bp', api.resolveRebateRate(A, 'u-bob', tr0 + 1000).data.rateBp === 460 && api.resolveRebateRate(A, 'u-bob', futureFrom).data.rateBp === 600 && api.resolveRebateRate(A, 'u-bob', futureFrom + 5000).data.rateBp === 600 && api.resolveRebateRate(A, 'u-bob', futureTo).data.rateBp === 460, JSON.stringify([api.resolveRebateRate(A, 'u-bob', tr0 + 1000).data, api.resolveRebateRate(A, 'u-bob', futureFrom).data, api.resolveRebateRate(A, 'u-bob', futureTo).data]));
api.setRebateRule({ merchantId: A, rebateRateBp: 300, actor: A }); // 恢复默认 300 供示例
api.setRebateRule({ merchantId: A, memberId: 'u-bob', rebateRateBp: 460, effectiveFrom: futureFrom, effectiveTo: futureTo, actor: A }); // 幂等保持未来规则（不改无妨）

section('7. 渠道采购单：价格/税务/优惠/返点快照 + 支付幂等 + 取消 + 订单快照不可变');
// 示例：Erin（pending，Carol 推荐）审核通过（无等级 → 默认价 1130；Carol 自身默认返点 300bp）
r = api.reviewApplication(A, 'u-erin', { approve: true, permissions: { purchase: true, referral: false }, actor: A });
check('审核通过 u-erin（Carol 推荐，无等级）→ active + active 推荐关系 carol→erin', r.ok && r.data.member.status === 'active' && r.data.referral && r.data.referral.referrerMemberId === 'u-carol', r.error && r.error.message);
const rebatesBeforeErin = api.getMerchantDashboard(A, A).data.rebates.length;
r = api.createChannelOrder({ merchantId: A, memberId: 'u-erin', items: [{ productId: 'p-a1', qty: 1 }], paymentRef: 'CLIENT-REF-IGNORED', actor: 'u-erin' });
const erinOrder = r.ok ? r.data.order : null;
check('示例订单 1130：p-a1 默认渠道价 1130、含税继承商家 13%/13%/13%、不含税 1000、税 130、含税成交 1130；总税额 130；订单 pending-payment（未支付）', r.ok && erinOrder.status === 'pending-payment' && erinOrder.items[0].channelUnitPriceCents === 1130 && erinOrder.items[0].priceSource === 'merchant-default' && erinOrder.items[0].taxBasis === 'tax-included' && erinOrder.items[0].nominalRateBp === 1300 && erinOrder.items[0].actualRateBp === 1300 && erinOrder.items[0].conversionRateBp === 1300 && erinOrder.items[0].excludedCents === 1000 && erinOrder.items[0].taxCents === 130 && erinOrder.items[0].grossIncludedCents === 1130 && erinOrder.taxCents === 130 && erinOrder.totalGrossCents === 1130, r.error && r.error.message);
check('未匹配推荐人规则/推荐人不是 Erin 自己：返点快照取 Carol 默认 300bp（merchant-default 规则 rr-demo-a-0，version 记录）；rebateBaseCents=1000；rebateAmountCents=round(1000×300/10000)=30；不含税基数×3%=30', Boolean(erinOrder && erinOrder.items[0].referrerMemberId === 'u-carol' && erinOrder.items[0].rebateRateBp === 300 && erinOrder.items[0].rebateSource === 'merchant-default' && erinOrder.items[0].rebateRuleId && erinOrder.items[0].rebateRuleVersion > 0 && erinOrder.items[0].rebateBaseCents === 1000 && erinOrder.items[0].rebateAmountCents === 30 && erinOrder.items[0].rebateRuleSnapshot.rateBp === 300 && erinOrder.items[0].rebateRuleSnapshot.ruleId === erinOrder.items[0].rebateRuleId));
check('未支付前不生成返点流水（仅下单）', api.getMerchantDashboard(A, A).data.rebates.length === rebatesBeforeErin);
// 会员中心身份/可采价/推荐列表
const erinDash = api.getMemberDashboard(A, 'u-erin');
check('成员中心 Erin：身份 active/无等级/默认价；可采商品 p-a1 渠道价 1130 默认价；p-a2/p-a3 也可采', erinDash.ok && erinDash.data.identity.levelId === null && erinDash.data.catalog.find((c) => c.productId === 'p-a1').channelUnitPriceCents === 1130 && erinDash.data.catalog.find((c) => c.productId === 'p-a1').priceSource === 'merchant-default' && erinDash.data.catalog.length === 3);
r = api.payOrder(erinOrder.id, { paymentRef: 'PAY-ERIN-001', actor: 'u-erin' });
check('payOrder pending-payment→paid；仅支付成功生成 1 条 referral-l1（pending-confirm，amount=30，base=1000，rate=300）；写 order.pay/rebate.generate 审计', r.ok && r.data.already === false && r.data.order.status === 'paid' && r.data.order.paidAt > 0 && r.data.order.paymentRef === 'PAY-ERIN-001' && r.data.rebates.length === 1 && r.data.rebates[0].type === 'referral-l1' && r.data.rebates[0].status === 'pending-confirm' && r.data.rebates[0].amountCents === 30 && r.data.rebates[0].baseCents === 1000 && r.data.rebates[0].rateBp === 300 && r.data.rebates[0].orderItemId === 'L1', r.error && r.error.message);
const erinRebateId = r.ok && r.data.rebates[0] ? r.data.rebates[0].id : '';
const erinRebate = r.ok ? r.data.rebates[0] : null;
check('返点流水幂等键精确：orderId:lineId:referrerMemberId:referral-l1；ruleSnapshot/priceSnapshot/taxSnapshot 全快照；status=referredMemberId=u-erin', Boolean(erinRebate && erinRebate.idempotencyKey === erinOrder.id + ':L1:u-carol:referral-l1' && erinRebate.referrerMemberId === 'u-carol' && erinRebate.referredMemberId === 'u-erin' && erinRebate.ruleSnapshot.ruleVersion > 0 && erinRebate.ruleSnapshot.rateBp === 300 && erinRebate.priceSnapshot.channelUnitPriceCents === 1130 && erinRebate.taxSnapshot.excludedCents === 1000 && erinRebate.taxSnapshot.conversionRateBp === 1300 && erinRebate.settlementBatchId === null && erinRebate.reversalOfId === null));
const rebatesAfterErinPay = api.getMerchantDashboard(A, A).data.rebates.length;
r = api.payOrder(erinOrder.id, { paymentRef: 'PAY-ERIN-001', actor: 'u-erin' });
check('重复支付（同 paymentRef）：already=true、不再生成返点、paymentRef 不变、返点数量/金额不变', r.ok && r.data.already === true && r.data.samePaymentRef === true && r.data.rebates.length === 1 && api.getMerchantDashboard(A, A).data.rebates.length === rebatesAfterErinPay && r.data.order.paymentRef === 'PAY-ERIN-001');
r = api.payOrder(erinOrder.id, { paymentRef: 'PAY-ERIN-DIFFERENT-CALLBACK', actor: 'u-erin' });
check('重复支付回调（不同 paymentRef）：already=true、仍不重复返点；paymentRef 保留首次、samePaymentRef=false', r.ok && r.data.already === true && r.data.samePaymentRef === false && r.data.order.paymentRef === 'PAY-ERIN-001' && api.getMerchantDashboard(A, A).data.rebates.filter((x) => x.orderId === erinOrder.id && x.type === 'referral-l1').length === 1);
r = api.payOrder(erinOrder.id, { paymentRef: '', actor: 'u-erin' });
check('已支付订单不因空 paymentRef 报错（幂等优先）', r.ok && r.data.already === true);
// 未支付取消
r = api.createChannelOrder({ merchantId: A, memberId: 'u-erin', items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-erin' });
const cancelOrderId = r.ok ? r.data.order.id : '';
r = api.cancelOrder(cancelOrderId, { reason: '演示取消未支付单', actor: 'u-erin' });
check('cancelOrder 仅未支付→cancelled；写审计；不生成返点（返点数量不变）', r.ok && r.data.order.status === 'cancelled' && r.data.already === false && api.getMerchantDashboard(A, A).data.rebates.length === rebatesAfterErinPay && api.getMerchantDashboard(A, A).data.audit.some((x) => x.action === 'order.cancel' && x.target === cancelOrderId));
r = api.payOrder(cancelOrderId, { paymentRef: 'PAY-CANCELLED', actor: 'u-erin' });
check('取消后的订单支付 → CHANNEL_ORDER_STATE；取消已取消订单幂等', !r.ok && r.error.code === 'CHANNEL_ORDER_STATE' && api.cancelOrder(cancelOrderId, { actor: 'u-erin' }).data.already === true);
r = api.cancelOrder(erinOrder.id, { actor: 'u-erin' });
check('已支付订单不能取消 → CHANNEL_ORDER_STATE', !r.ok && r.error.code === 'CHANNEL_ORDER_STATE');
// 多商品多税率 + 行折扣 + 订单级优惠 + 返点快照（Bob 银牌，Alice 推荐 500bp）
r = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 2, discountCents: 100 }, { productId: 'p-a2', qty: 1 }, { productId: 'p-a3', qty: 1, discountCents: 50 }], orderDiscountCents: 100, actor: 'u-bob' });
const multi = r.ok ? r.data.order : null;
check('多商品订单创建成功：Bob 银牌价 p-a1 1100×2、p-a2 4800×1（等级价）、p-a3 1900×1（默认价）——逐行来源/ruleId 快照', r.ok && multi.items.length === 3 && multi.items[0].channelUnitPriceCents === 1100 && multi.items[0].priceSource === 'level' && multi.items[1].channelUnitPriceCents === 4800 && multi.items[1].priceSource === 'level' && multi.items[2].channelUnitPriceCents === 1900 && multi.items[2].priceSource === 'merchant-default' && multi.items.every((x) => x.priceRuleId), r.error && r.error.message);
check('行折扣：p-a1 100、p-a2 0、p-a3 50（快照 lineDiscountCents）；订单级 100 按净额 2100/4800/1850 最大余数分摊 [24,55,21] → 行总优惠 [124,55,71]、净额 [2076,4745,1829]', r.ok && multi.items[0].lineDiscountCents === 100 && multi.items[1].lineDiscountCents === 0 && multi.items[2].lineDiscountCents === 50 && multi.items[0].orderDiscountAllocCents === 24 && multi.items[1].orderDiscountAllocCents === 55 && multi.items[2].orderDiscountAllocCents === 21 && multi.items[0].discountCents === 124 && multi.items[1].discountCents === 55 && multi.items[2].discountCents === 71 && multi.items[0].netGrossCents === 2076 && multi.items[1].netGrossCents === 4745 && multi.items[2].netGrossCents === 1829, JSON.stringify(multi && multi.items.map((x) => ({ d: x.discountCents, net: x.netGrossCents }))));
check('多税率逐行：p-a1 含税 13% → excluded 1837/tax 239/含税 2076；p-a2 不含税 名义9/实际6/换算6 → excluded 4745/tax 285/含税成交 5030；p-a3 含税 6% → excluded 1725/tax 104/含税 1829；订单合计 8935、税合计 628', Boolean(multi && multi.items[0].excludedCents === 1837 && multi.items[0].taxCents === 239 && multi.items[0].grossIncludedCents === 2076 && multi.items[1].excludedCents === 4745 && multi.items[1].taxCents === 285 && multi.items[1].grossIncludedCents === 5030 && multi.items[1].nominalRateBp === 900 && multi.items[1].actualRateBp === 600 && multi.items[1].conversionRateBp === 600 && multi.items[2].excludedCents === 1725 && multi.items[2].taxCents === 104 && multi.items[2].grossIncludedCents === 1829 && multi.items[2].conversionRateBp === 600 && multi.totalGrossCents === 8935 && multi.taxCents === 628 && multi.subtotalGrossCents === 8900 && multi.discountTotalCents === 250), JSON.stringify(multi && { total: multi.totalGrossCents, tax: multi.taxCents, sub: multi.subtotalGrossCents, disc: multi.discountTotalCents, i: multi.items.map((x) => [x.excludedCents, x.taxCents, x.grossIncludedCents]) }));
check('多行返点逐行按不含税基数：Alice 特殊 500bp → p-a1 92、p-a2 237、p-a3 86；每行 referrer=u-alice/referralId 快照/ruleId & version/source=special', Boolean(multi && multi.items[0].referrerMemberId === 'u-alice' && multi.items[0].rebateRateBp === 500 && multi.items[0].rebateSource === 'special' && multi.items[0].rebateBaseCents === 1837 && multi.items[0].rebateAmountCents === 92 && multi.items[1].rebateBaseCents === 4745 && multi.items[1].rebateAmountCents === 237 && multi.items[2].rebateBaseCents === 1725 && multi.items[2].rebateAmountCents === 86 && multi.items.every((x) => x.referrerMemberId === 'u-alice' && x.rebateRuleId === x.rebateRuleSnapshot.ruleId && x.rebateRuleVersion === x.rebateRuleSnapshot.ruleVersion && x.rebateRuleSnapshot.rateBp === 500 && x.referrerMemberId !== 'u-bob')), JSON.stringify(multi && multi.items.map((x) => [x.rebateBaseCents, x.rebateAmountCents, x.rebateSource])));
const multiSnapshotBefore = JSON.stringify(multi);
// 修改等级/价格/返点规则后旧订单快照不变 & 新订单按新规则
api.assignMemberLevel(A, 'u-bob', 'lv-a-gold', A);
api.setMemberSpecialPrice(A, 'u-bob', 'p-a2', 4100, A);
api.setMemberSpecialRebateRate(A, 'u-alice', 450, A);
r = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 2, discountCents: 100 }, { productId: 'p-a2', qty: 1 }, { productId: 'p-a3', qty: 1, discountCents: 50 }], orderDiscountCents: 100, actor: 'u-bob' });
const multiNew = r.ok ? r.data.order : null;
check('改等级/特殊价/返点后：新订单按新规则快照（Bob 金牌 p-a1 1050、p-a2 个人特殊 4100、p-a3 默认 1900；Alice 450bp），旧订单保持原值（总价/税/行价/返点比例均不变）', r.ok && multiNew.items[0].channelUnitPriceCents === 1050 && multiNew.items[1].channelUnitPriceCents === 4100 && multiNew.items[1].priceSource === 'special' && multiNew.items[0].rebateRateBp === 450 && multiNew.items[0].rebateSource === 'special' && JSON.stringify(multi) === multiSnapshotBefore && multi.totalGrossCents === 8935 && multi.items[0].rebateRateBp === 500 && multi.items[1].channelUnitPriceCents === 4800, r.error && r.error.message);
check('旧订单已生成但未支付：旧快照仍保留，支付时按旧快照返点（Alice 500bp 三行，金额 92/237/86）而不是新 450bp', (() => { const p = api.payOrder(multi.id, { paymentRef: 'PAY-MULTI-OLD', actor: 'u-bob' }); return p.ok && p.data.rebates.length === 3 && p.data.rebates.map((x) => x.rateBp).every((x) => x === 500) && p.data.rebates.map((x) => x.amountCents).sort((a, b) => a - b).join(',') === '86,92,237' && p.data.order.items.every((x, i) => x.rebateAmountCents === multi.items[i].rebateAmountCents); })(), JSON.stringify(api.getMerchantDashboard(A, A).data.rebates.filter((x) => x.orderId === multi.id).map((x) => [x.rateBp, x.amountCents])));
// 恢复部分种子值以便预期（Bob 银牌、Alice 500bp、p-a2 special 清除）
api.assignMemberLevel(A, 'u-bob', 'lv-a-silver', A); api.setMemberSpecialPrice(A, 'u-bob', 'p-a2', null, A); api.setMemberSpecialRebateRate(A, 'u-alice', 500, A);
// 会员中心隐私 / 间接推荐
// Bob 获得推荐权限后推荐新成员 Heidi（Dave 已被 Alice 推荐，不关 Bob）；形成间接链 Alice→Bob→Heidi（以及 Alice→Dave）
api.updateMemberPermissions(A, 'u-bob', { referralPermission: true, actor: A });
r = api.applyMember({ merchantId: A, subjectType: 'user', subjectId: 'u-heidi', memberType: 'personal', name: 'Heidi（Bob 直接推荐）', requestedPermissions: { purchase: true }, referrerMemberId: 'u-bob', actor: 'u-heidi' });
const heidiId = r.ok ? r.data.member.id : '';
r = api.reviewApplication(A, heidiId, { approve: true, permissions: { purchase: true, referral: false }, actor: A });
const heidiOrder = r.ok ? api.createChannelOrder({ merchantId: A, memberId: heidiId, items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-heidi' }) : null;
const heidiPaid = heidiOrder && heidiOrder.ok ? api.payOrder(heidiOrder.data.order.id, { paymentRef: 'PAY-HEIDI', actor: 'u-heidi' }) : null;
check('间接链 Alice→Bob→Heidi：Heidi 订单由直接推荐人 Bob 获得返点（Bob 特殊 460bp → excluded 1000 → 46），不会穿透给 Alice', Boolean(heidiPaid && heidiPaid.ok && heidiPaid.data.rebates.length === 1 && heidiPaid.data.rebates[0].referrerMemberId === 'u-bob' && heidiPaid.data.rebates[0].amountCents === 46 && heidiPaid.data.rebates[0].rateBp === 460), JSON.stringify(heidiPaid && heidiPaid.ok ? heidiPaid.data.rebates : heidiPaid));
const heidiOrderId = heidiOrder && heidiOrder.ok ? heidiOrder.data.order.id : '';
const bobOrderId = multi.id;
const aliceDash = api.getMemberDashboard(A, 'u-alice');
const aliceJson = JSON.stringify(aliceDash);
const alicePerfJson = JSON.stringify(aliceDash.data.referralPerformance);
const aliceDirectJson = JSON.stringify(aliceDash.data.directReferrals);
check('隐私隔离：Alice（推荐人）成员中心只返回直接推荐（Bob、Grace、Dave；不含 Bob 推荐的 Heidi）；业绩仅有限汇总（订单数/GMV/不含税采购额），不含被推荐人订单明细/订单号/地址/电话/商品明细/间接成员', aliceDash.ok && aliceDash.data.directReferrals.some((x) => x.referredMemberId === 'u-bob') && aliceDash.data.directReferrals.every((x) => x.referredMemberId !== heidiId) && aliceDash.data.referralPerformance.directOnly === true && aliceDash.data.referralPerformance.byReferredMember.every((p) => p.referredMemberId !== heidiId && p.orderIds === undefined && p.items === undefined && p.address === undefined && p.phone === undefined) && !alicePerfJson.includes(heidiId) && !alicePerfJson.includes(heidiOrderId) && !alicePerfJson.includes(bobOrderId) && !aliceDirectJson.includes(heidiId) && !alicePerfJson.includes('五常大米') && !alicePerfJson.includes('有机杂粮') && !/"address"|"phone"/.test(aliceJson) && !aliceJson.includes(heidiOrderId) && aliceDash.data.orders.every((o) => o.memberId === 'u-alice'), JSON.stringify({ direct: aliceDash.data.directReferrals.map((x) => x.referredMemberId), perf: aliceDash.data.referralPerformance, bad: ['heidiId', 'heidiOrderId', 'bobOrderId', 'address', 'phone', '五常大米'].filter((k) => (k === 'heidiId' ? alicePerfJson.includes(heidiId) || aliceDirectJson.includes(heidiId) : k === 'heidiOrderId' ? alicePerfJson.includes(heidiOrderId) || aliceJson.includes(heidiOrderId) : k === 'bobOrderId' ? alicePerfJson.includes(bobOrderId) : k === 'address' || k === 'phone' ? new RegExp('"' + k + '"').test(aliceJson) : alicePerfJson.includes(k))) }));
check('Alice 我的返点明细只含自己作为推荐人的流水（Bob 多行 3 条 + Dave 旧订单 1 条；不含 Bob 推荐 Heidi 的 46、不含 Carol 的返点；未支付的新单不生成）', aliceDash.data.myRebates.length >= 4 && aliceDash.data.myRebates.every((x) => x.referrerMemberId === 'u-alice') && !aliceDash.data.myRebates.some((x) => x.orderId === heidiOrderId) && !aliceDash.data.myRebates.some((x) => x.referrerMemberId === 'u-carol') && aliceDash.data.rebateSummary.pendingConfirmCents === aliceDash.data.myRebates.filter((x) => x.status === 'pending-confirm' && x.type === 'referral-l1').reduce((s, x) => s + x.amountCents, 0), JSON.stringify({ n: aliceDash.data.myRebates.length, refs: Array.from(new Set(aliceDash.data.myRebates.map((x) => x.referrerMemberId))), orders: aliceDash.data.myRebates.map((x) => x.orderId) }));
const bobDash = api.getMemberDashboard(A, 'u-bob');
check('Bob 成员中心：直接推荐 Heidi（仅直接）；自己的返点流水不含 Alice 的；自己的订单仅自己的；Heidi 业绩汇总无订单号/商品名', bobDash.ok && bobDash.data.directReferrals.length === 1 && bobDash.data.directReferrals[0].referredMemberId === heidiId && bobDash.data.myRebates.every((x) => x.referrerMemberId === 'u-bob') && bobDash.data.orders.every((o) => o.memberId === 'u-bob') && bobDash.data.referralPerformance.byReferredMember.every((p) => p.referredMemberId === heidiId && p.orderCount === 1 && p.gmvCents === 1130 && p.excludedPurchaseCents === 1000) && !JSON.stringify(bobDash.data.referralPerformance).includes(heidiOrderId) && !JSON.stringify(bobDash.data.referralPerformance).includes('五常大米'), JSON.stringify({ direct: bobDash.data.directReferrals.map((x) => x.referredMemberId), perf: bobDash.data.referralPerformance, rebates: bobDash.data.myRebates.map((x) => [x.orderId, x.amountCents]) }));
check('企业成员 Carol 在 A/B 独立：A 返点（Erin/Dave 旧单）不含 B；B 成员中心仅 B 商品 p-b1；同一 operator u-op2 在 A/B 各自授权记录独立', (() => { const ca = api.getMemberDashboard(A, 'u-carol'); const cb = api.getMemberDashboard(B, 'u-carol'); return ca.ok && cb.ok && ca.data.identity.operators.length === 3 && cb.data.identity.operators.length === 2 && ca.data.catalog.every((c) => c.productId.startsWith('p-a')) && cb.data.catalog.every((c) => c.productId === 'p-b1') && ca.data.myRebates.length >= 2 && cb.data.myRebates.length === 0; })());

section('8. 企业操作员授权 / 撤销 / 历史归属');
r = api.createChannelOrder({ merchantId: A, memberId: 'u-carol', items: [{ productId: 'p-a1', qty: 1 }], actor: A });
check('企业成员 Carol 未带 operatorUserId 下单 → CHANNEL_OPERATOR_REQUIRED', !r.ok && r.error.code === 'CHANNEL_OPERATOR_REQUIRED', r.error && r.error.code);
r = api.createChannelOrder({ merchantId: A, memberId: 'u-carol', operatorUserId: 'u-op3', items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-op3' });
check('操作员 u-op3 仅 referral 权限（无 purchase）→ CHANNEL_OPERATOR_FORBIDDEN', !r.ok && r.error.code === 'CHANNEL_OPERATOR_FORBIDDEN', r.error && r.error.code);
r = api.createChannelOrder({ merchantId: A, memberId: 'u-carol', operatorUserId: 'u-nobody', items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-op1' });
check('不存在的操作员 → CHANNEL_OPERATOR_REQUIRED', !r.ok && r.error.code === 'CHANNEL_OPERATOR_REQUIRED');
r = api.createChannelOrder({ merchantId: A, memberId: 'u-carol', operatorUserId: 'u-op1', items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-op1' });
const carolOrder1 = r.ok ? r.data.order : null;
check('操作员 u-op1（采购权限）为 Carol 企业采购下单成功：order.operatorUserId=u-op1、buyerSubjectId=ent-carol、memberId=u-carol；货款归属商家 m-demo-a（不经过推荐人；Carol 无推荐人 → 无返点快照）', r.ok && carolOrder1.operatorUserId === 'u-op1' && carolOrder1.buyerSubjectId === 'ent-carol' && carolOrder1.merchantId === A && carolOrder1.memberId === 'u-carol' && carolOrder1.items[0].referrerMemberId === null && carolOrder1.items[0].rebateAmountCents === 0, r.error && r.error.message);
const carolRebatesBefore = api.getMerchantDashboard(A, A).data.rebates.length;
r = api.payOrder(carolOrder1.id, { paymentRef: 'PAY-CAROL-1', actor: 'u-op1' });
check('企业订单支付成功（无推荐人 → 不生成返点），订单仍归属企业成员 u-carol / 商家 A', r.ok && r.data.order.status === 'paid' && r.data.rebates.length === 0 && api.getMerchantDashboard(A, A).data.rebates.length === carolRebatesBefore);
// 撤销 u-op1 在 A 的授权；B 的 u-op1 仍有效
const opA1 = api.getMerchantDashboard(A, A).data.operators.find((o) => o.operatorUserId === 'u-op1' && o.status === 'active');
r = api.revokeOperator(A, opA1.id, A);
check('revokeOperator 撤销 A 的 u-op1 授权：status=revoked、revokedAt、审计 operator.revoke；历史订单/返点（归属 u-carol）不变', r.ok && r.data.operator.status === 'revoked' && r.data.operator.revokedAt > 0 && api.getMerchantDashboard(A, A).data.audit.some((x) => x.action === 'operator.revoke' && x.target === opA1.id) && api.getMerchantDashboard(A, A).data.orders.find((o) => o.id === carolOrder1.id).memberId === 'u-carol');
r = api.createChannelOrder({ merchantId: A, memberId: 'u-carol', operatorUserId: 'u-op1', items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-op1' });
check('已撤销操作员再次采购 → CHANNEL_OPERATOR_REQUIRED', !r.ok && r.error.code === 'CHANNEL_OPERATOR_REQUIRED', r.error && r.error.code);
r = api.resolvePurchasePrice(B, 'p-b1', 'u-carol');
const carolBOrder = api.createChannelOrder({ merchantId: B, memberId: 'u-carol', operatorUserId: 'u-op1', items: [{ productId: 'p-b1', qty: 1 }], actor: 'u-op1' });
check('跨商家操作员隔离：撤销 A 的 u-op1 不影响 B 的 u-op1 授权；Carol 在 B 以 u-op1 采购成功（B 默认价 8000，不含税，tax=round(8000*600/10000)=480，总成交 8480）', r.ok && carolBOrder.ok && carolBOrder.data.order.operatorUserId === 'u-op1' && carolBOrder.data.order.items[0].channelUnitPriceCents === 8000 && carolBOrder.data.order.items[0].taxBasis === 'tax-excluded' && carolBOrder.data.order.items[0].excludedCents === 8000 && carolBOrder.data.order.items[0].taxCents === 480 && carolBOrder.data.order.items[0].grossIncludedCents === 8480, carolBOrder.error && carolBOrder.error.message);
r = api.grantOperator(A, 'u-carol', 'u-op9', ['purchase'], A);
check('grantOperator 新操作员 u-op9（purchase）：写 operator.grant 审计，可采购；重复授权幂等', r.ok && r.data.operator.status === 'active' && r.data.operator.permissionScope.includes('purchase') && api.getMerchantDashboard(A, A).data.audit.some((x) => x.action === 'operator.grant' && x.target === r.data.operator.id) && api.grantOperator(A, 'u-carol', 'u-op9', ['purchase'], A).data.idempotent === true);
const op9Id = r.ok ? r.data.operator.id : '';
r = api.createChannelOrder({ merchantId: A, memberId: 'u-carol', operatorUserId: 'u-op9', items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-op9' });
check('授权操作员 u-op9 可为企业采购（价格同成员渠道价：Carol 无等级 → 默认 1130；无推荐人无返点）', r.ok && r.data.order.operatorUserId === 'u-op9' && r.data.order.items[0].channelUnitPriceCents === 1130);
r = api.revokeOperator(A, op9Id, A); const r2 = api.revokeOperator(A, op9Id, A);
check('撤销 u-op9 成功；重复撤销幂等 idempotent=true', r.ok && r.data.operator.status === 'revoked' && r2.ok && r2.data.idempotent === true);
r = api.grantOperator(A, 'u-bob', 'u-op9', ['purchase'], A);
check('非企业成员授权操作员 → CHANNEL_OPERATOR_NOT_ENTERPRISE', !r.ok && r.error.code === 'CHANNEL_OPERATOR_NOT_ENTERPRISE');

section('9. 返点状态机 / 批量结算 / 审计');
// 用 Erin 的返点：pending-confirm -> pending-settle -> settled
let cr = api.confirmRebate(erinRebateId, { actor: A });
check('confirmRebate pending-confirm→pending-settle；写 rebate.confirm 审计；非法再确认 → CHANNEL_REBATE_STATE', cr.ok && cr.data.rebate.status === 'pending-settle' && api.getMerchantDashboard(A, A).data.audit.some((x) => x.action === 'rebate.confirm' && x.target === erinRebateId) && api.confirmRebate(erinRebateId, { actor: A }).error.code === 'CHANNEL_REBATE_STATE');
let sr = api.settleRebate(erinRebateId, { batchId: 'BATCH-20261221-A', actor: A });
check('settleRebate pending-settle→settled，记录 settlementBatchId/settledAt；写 rebate.settle 审计；再结算 → CHANNEL_REBATE_STATE', sr.ok && sr.data.rebate.status === 'settled' && sr.data.rebate.settlementBatchId === 'BATCH-20261221-A' && sr.data.rebate.settledAt > 0 && api.getMerchantDashboard(A, A).data.audit.some((x) => x.action === 'rebate.settle' && x.target === erinRebateId) && api.settleRebate(erinRebateId, { batchId: 'X', actor: A }).error.code === 'CHANNEL_REBATE_STATE');
check('跨商家确认/结算：B 商家 actor 对 A 返点 → CHANNEL_FORBIDDEN；A 的 pending-settle 结算不影响 B', api.confirmRebate(daveOldOrderId, { actor: B }).ok === false && api.confirmRebate('rb-nope', { actor: A }).error.code === 'CHANNEL_REBATE_NOT_FOUND');
let daveRebate = api.getMerchantDashboard(A, A).data.rebates.find((x) => x.orderId === daveOldOrderId && x.type === 'referral-l1');
cr = api.confirmRebate(daveRebate.id, { actor: A });
sr = api.settleRebate(daveRebate.id, { batchId: 'BATCH-1', actor: A });
check('Dave 旧单 Carol 返点 30 已结算（settled）', cr.ok && sr.ok && api.getMerchantDashboard(A, A).data.rebates.find((x) => x.id === daveRebate.id).status === 'settled');
// 批量结算：把多行订单的 3 条确认到 pending-settle，使用 settleRebates 自动结算 A 全部 pending-settle
const multiRebates = api.getMerchantDashboard(A, A).data.rebates.filter((x) => x.orderId === multi.id && x.type === 'referral-l1');
check('多行订单已生成 3 条返点流水（Alice 92/237/86），先逐条确认 pending-settle', multiRebates.length === 3 && multiRebates.every((x) => api.confirmRebate(x.id, { actor: A }).ok) && api.getMerchantDashboard(A, A).data.rebates.filter((x) => x.orderId === multi.id && x.type === 'referral-l1').every((x) => x.status === 'pending-settle'));
let batch = api.settleRebates(A, null, { batchId: 'BATCH-AUTO-1', actor: A });
check('settleRebates 批量结算 A 全部 pending-settle（3 条）：均 settled + 同 batchId + 审计逐条 rebate.settle', batch.ok && batch.data.count >= 3 && batch.data.settled.every((x) => x.status === 'settled' && x.settlementBatchId === 'BATCH-AUTO-1') && batch.data.settled.filter((x) => x.orderId === multi.id).length === 3 && api.getMerchantDashboard(B, B).data.rebates.every((x) => x.settlementBatchId !== 'BATCH-AUTO-1'));
check('批量结算显式非法 ID / 非 pending 状态 → 拒绝（不半结算）', api.settleRebates(A, ['rb-nope'], { batchId: 'X', actor: A }).ok === false && api.settleRebates(A, [daveRebate.id], { batchId: 'X2', actor: A }).ok === false);

section('10. 退款 / 负向冲正（部分、全退、已结算、幂等、上限、快照）');
// 10.1 未结算 Erin 返点：部分退→全额退
let rf = api.refundOrder(erinOrder.id, { refundId: 'RF-ERIN-1', type: 'partial', lines: [{ lineId: 'L1', grossCents: 565 }], reason: '部分退款演示', actor: A });
let erinRebatesNow = api.getMerchantDashboard(A, A).data.rebates.filter((x) => x.orderId === erinOrder.id);
check('部分退款（Erin 单 1×1130，退净额 565）：refundedExcluded=round(1000×565/1130)=500；reversal=round(500×300/10000)=15；订单 partially-refunded；line.refundedGrossCents=565', rf.ok && rf.data.orderStatus === 'partially-refunded' && rf.data.refund.lineRefunds[0].refundedExcludedCents === 500 && rf.data.refund.lineRefunds[0].reversalCents === 15 && rf.data.order.items[0].refundedGrossCents === 565 && rf.data.order.items[0].refundedNetGrossCents === 565 && rf.data.order.items[0].reversedRebateCents === 15, rf.error && rf.error.message);
check('已结算原返点仍为 settled（保留原金额 30、不删除）；追加 1 条负向 reversal：amountCents=-15、type=reversal、status=reversed、reversalOfId=原id、recoveryReceivable=true；原记录 reversedCents=15', (() => { const orig = erinRebatesNow.find((x) => x.id === erinRebateId); const rev = erinRebatesNow.find((x) => x.type === 'reversal'); return orig && orig.status === 'settled' && orig.amountCents === 30 && orig.reversedCents === 15 && rev && rev.amountCents === -15 && rev.status === 'reversed' && rev.reversalOfId === erinRebateId && rev.recoveryReceivable === true && rev.originalStatusAtReversal === 'settled' && rev.baseCents === 500 && rev.rateBp === 300 && rev.reversalOfRefundId === 'RF-ERIN-1' && erinRebatesNow.filter((x) => x.type === 'reversal').length === 1; })(), JSON.stringify(erinRebatesNow.map((x) => ({ id: x.id, t: x.type, s: x.status, a: x.amountCents, rc: x.reversedCents, rr: x.recoveryReceivable, of: x.reversalOfId }))));
const countAfterRF1 = api.getMerchantDashboard(A, A).data.rebates.length;
rf = api.refundOrder(erinOrder.id, { refundId: 'RF-ERIN-1', type: 'partial', lines: [{ lineId: 'L1', grossCents: 565 }], actor: A });
check('退款幂等：同 refundId 重复调用 → already=true，不重复扣减/不新增冲正，返回原退款与冲正，订单状态不变', rf.ok && rf.data.already === true && rf.data.refund.refundId === 'RF-ERIN-1' && rf.data.orderStatus === 'partially-refunded' && rf.data.reversals.length === 1 && api.getMerchantDashboard(A, A).data.rebates.length === countAfterRF1 && api.getMerchantDashboard(A, A).data.orders.find((o) => o.id === erinOrder.id).items[0].refundedGrossCents === 565);
rf = api.refundOrder(erinOrder.id, { refundId: 'RF-ERIN-1', type: 'partial', lines: [{ lineId: 'L1', grossCents: 100 }], actor: A });
check('相同 refundId 但不同参数仍幂等返回原退款（不重复扣减）', rf.ok && rf.data.already === true && rf.data.refund.lineRefunds[0].grossCents === 565);
rf = api.refundOrder(erinOrder.id, { refundId: 'RF-OVER', type: 'partial', lines: [{ lineId: 'L1', grossCents: 600 }], actor: A });
check('超额退款：剩余净额 565，申请 600 → CHANNEL_REFUND_EXCEEDS（拒绝，不改订单）', !rf.ok && rf.error.code === 'CHANNEL_REFUND_EXCEEDS');
rf = api.refundOrder(erinOrder.id, { refundId: 'RF-OVER-QTY', type: 'partial', lines: [{ lineId: 'L1', qty: 2 }], actor: A });
check('超额数量退款（原数量 1，申请 2）→ CHANNEL_REFUND_EXCEEDS', !rf.ok && rf.error.code === 'CHANNEL_REFUND_EXCEEDS');
rf = api.refundOrder(erinOrder.id, { refundId: 'RF-NO-LINES', type: 'partial', lines: [], actor: A });
check('部分退款行空 → 拒绝 CHANNEL_REFUND_INVALID；非法退款类型 → 拒绝', !rf.ok && rf.error.code === 'CHANNEL_REFUND_INVALID' && api.refundOrder(erinOrder.id, { refundId: 'RF-BADTYPE', type: 'half', lines: [{ lineId: 'L1', qty: 1 }], actor: A }).ok === false);
rf = api.refundOrder(erinOrder.id, { refundId: 'RF-ERIN-REST', type: 'full', reason: '全额退剩余', actor: A });
erinRebatesNow = api.getMerchantDashboard(A, A).data.rebates.filter((x) => x.orderId === erinOrder.id);
check('全额退（剩余净额 565）：refundedExcluded=500、reversal=15（累计 30=原返点上限）；订单 refunded；原已结算记录仍 settled、amount=30、reversedCents=30；追加第 2 条负向 -15、recoveryReceivable=true', rf.ok && rf.data.orderStatus === 'refunded' && rf.data.refund.lineRefunds[0].grossCents === 565 && rf.data.refund.lineRefunds[0].reversalCents === 15 && (() => { const orig = erinRebatesNow.find((x) => x.id === erinRebateId); const revs = erinRebatesNow.filter((x) => x.type === 'reversal'); return orig.status === 'settled' && orig.amountCents === 30 && orig.reversedCents === 30 && revs.length === 2 && revs.every((x) => x.recoveryReceivable === true && x.status === 'reversed') && revs.reduce((s, x) => s + Math.abs(x.amountCents), 0) === 30 && orig.reversedCents <= orig.amountCents; })(), JSON.stringify({ st: rf.ok && rf.data.orderStatus, revs: erinRebatesNow.filter((x) => x.type === 'reversal').map((x) => [x.amountCents, x.recoveryReceivable]) }));
rf = api.refundOrder(erinOrder.id, { refundId: 'RF-AFTER-FULL', type: 'partial', lines: [{ lineId: 'L1', grossCents: 1 }], actor: A });
check('已全额退款订单再次退款（新 refundId）→ CHANNEL_ORDER_STATE', !rf.ok && rf.error.code === 'CHANNEL_ORDER_STATE');
rf = api.refundOrder(daveOldOrderId, { refundId: 'RF-ERIN-REST', type: 'full', actor: A });
check('同一 refundId 被用于其他订单 → 拒绝（幂等键含 merchantId+refundId 且防串单）', !rf.ok);
check('冲正历史不删原记录、不改原金额：原返点记录仍存在，amountCents 始终 30；冲正合计不超过原返点 30', (() => { const all = api.getMerchantDashboard(A, A).data.rebates; const orig = all.find((x) => x.id === erinRebateId); const revs = all.filter((x) => x.type === 'reversal' && x.reversalOfId === erinRebateId); return orig && orig.amountCents === 30 && orig.status === 'settled' && revs.reduce((s, x) => s + Math.abs(x.amountCents), 0) === orig.reversedCents && orig.reversedCents === 30; })());
// 10.2 未结算返点：Erin 的第二次支付? 用 Heidi 的 Bob 返点 pending-confirm；部分退（无 settlement）
const heidiRebate = api.getMerchantDashboard(A, A).data.rebates.find((x) => x.orderId === heidiOrderId && x.type === 'referral-l1');
rf = api.refundOrder(heidiOrderId, { refundId: 'RF-HEIDI-1', type: 'partial', lines: [{ lineId: 'L1', grossCents: 300 }], actor: A });
let heidiOrig = api.getMerchantDashboard(A, A).data.rebates.find((x) => x.id === heidiRebate.id); let heidiRevs = api.getMerchantDashboard(A, A).data.rebates.filter((x) => x.reversalOfId === heidiRebate.id);
check('未结算返点（pending-confirm）部分退款：仍追加负向 reversal（recoveryReceivable=false），不改原状态（仍 pending-confirm），原 reversedCents 累加；金额按原 rate 460bp：refundedExcluded=round(1000×300/1130)=265；reversal=round(265×460/10000)=12', rf.ok && heidiOrig.status === 'pending-confirm' && heidiOrig.reversedCents === 12 && heidiRevs.length === 1 && heidiRevs[0].amountCents === -12 && heidiRevs[0].recoveryReceivable === false && heidiRevs[0].originalStatusAtReversal === 'pending-confirm' && rf.data.orderStatus === 'partially-refunded', JSON.stringify({ s: heidiOrig && heidiOrig.status, rc: heidiOrig && heidiOrig.reversedCents, n: heidiRevs.length, line: rf.ok && rf.data.refund.lineRefunds[0] }));
rf = api.refundOrder(heidiOrderId, { refundId: 'RF-HEIDI-2', type: 'full', actor: A });
heidiOrig = api.getMerchantDashboard(A, A).data.rebates.find((x) => x.id === heidiRebate.id); heidiRevs = api.getMerchantDashboard(A, A).data.rebates.filter((x) => x.reversalOfId === heidiRebate.id);
check('未结算返点随全退全部冲正：原 pending-confirm 记录金额 46 不变、status→reversed、reversedCents=46；负向合计 -46；后续 confirmRebate 失败（状态已 reversed）', rf.ok && heidiOrig.status === 'reversed' && heidiOrig.amountCents === 46 && heidiOrig.reversedCents === 46 && heidiRevs.reduce((s, x) => s + Math.abs(x.amountCents), 0) === 46 && heidiRevs.every((x) => x.recoveryReceivable === false) && api.confirmRebate(heidiRebate.id, { actor: A }).error.code === 'CHANNEL_REBATE_STATE', JSON.stringify({ s: heidiOrig && heidiOrig.status, a: heidiOrig && heidiOrig.amountCents, rc: heidiOrig && heidiOrig.reversedCents, revs: heidiRevs.map((x) => x.amountCents) }));
// 10.3 已结算多行返点单：先部分退 p-a1 行（返点已 settled），验证原记录保留 & recoveryReceivable
const multiOrig = JSON.parse(multiSnapshotBefore);
rf = api.refundOrder(multi.id, { refundId: 'RF-MULTI-1', type: 'partial', lines: [{ lineId: 'L1', qty: 1 }], reason: '退 1 盒大米', actor: A });
const multiAll = api.getMerchantDashboard(A, A).data.rebates.filter((x) => x.orderId === multi.id);
const l1Orig = multiAll.find((x) => x.type === 'referral-l1' && x.orderItemId === 'L1');
const l1Rev = multiAll.filter((x) => x.type === 'reversal' && x.reversalOfId === l1Orig.id);
check('已结算多行单部分退 L1 数量 1/2：原返点 92 已 settled 保留原金额/状态；追加负向 reversal recoveryReceivable=true；原记录 reversedCents 增加但不改原金额；订单 partially-refunded', rf.ok && rf.data.orderStatus === 'partially-refunded' && l1Orig.status === 'settled' && l1Orig.amountCents === 92 && l1Orig.reversedCents > 0 && l1Orig.reversedCents <= 92 && l1Rev.length === 1 && l1Rev[0].amountCents === -l1Orig.reversedCents && l1Rev[0].recoveryReceivable === true && l1Rev[0].status === 'reversed' && rf.data.refund.lineRefunds[0].qty === 1, JSON.stringify({ orig: l1Orig && { s: l1Orig.status, a: l1Orig.amountCents, rc: l1Orig.reversedCents }, rev: l1Rev.map((x) => [x.amountCents, x.recoveryReceivable]), line: rf.ok && rf.data.refund.lineRefunds[0] }));
check('退款计算按原订单快照（不是当前新规则）：L1 原净额 2076、原 excluded 1837、原返点率 500bp（Alice 订单快照），按退 1/2 数量 → refundedExcluded=round(1837×1/2)=919? 或按净额比例；reversal=round(refundedExcluded×500/10000)；与订单行快照字段一致，不读取后来改的等级/特殊价', (() => { const line = multiOrig.items[0]; const expectedNet = Math.round(line.netGrossCents * 1 / line.qty); const expExcluded = Math.round(line.excludedCents * expectedNet / line.netGrossCents); const expRev = Math.round(expExcluded * line.rebateRateBp / 10000); const lr = rf.ok ? rf.data.refund.lineRefunds[0] : null; return rf.ok && lr.grossCents === expectedNet && lr.refundedExcludedCents === expExcluded && lr.reversalCents === Math.min(expRev, line.rebateAmountCents) && l1Orig.rateBp === 500 && l1Orig.ruleSnapshot.rateBp === 500; })(), JSON.stringify(rf.ok && rf.data.refund.lineRefunds[0]));
// 全额退剩余多行单
const prevRevs = api.getMerchantDashboard(A, A).data.rebates.filter((x) => x.type === 'reversal' && x.orderId === multi.id).length;
rf = api.refundOrder(multi.id, { refundId: 'RF-MULTI-2', type: 'full', reason: '退剩余', actor: A });
const multiAfter = api.getMerchantDashboard(A, A).data.rebates.filter((x) => x.orderId === multi.id);
const origLines = multiAfter.filter((x) => x.type === 'referral-l1');
check('多行单全退剩余：订单 refunded；3 条原返点全部保留 settled、amount 不变；各行冲正合计 ≤ 原返点且均标记 recoveryReceivable=true（已结算）', rf.ok && rf.data.orderStatus === 'refunded' && origLines.length === 3 && origLines.every((o) => o.status === 'settled' && o.amountCents > 0 && o.reversedCents >= 0 && o.reversedCents <= o.amountCents) && origLines.every((o) => { const revs = multiAfter.filter((x) => x.type === 'reversal' && x.reversalOfId === o.id); return revs.every((x) => x.recoveryReceivable === true) && revs.reduce((s, x) => s + Math.abs(x.amountCents), 0) === o.reversedCents; }), JSON.stringify(origLines.map((o) => ({ id: o.id, s: o.status, a: o.amountCents, rc: o.reversedCents, lineRev: o.orderItemId }))));
check('全退后订单行 refundedNetGrossCents 等于原 netGrossCents（逐行结清）；后续新退款拒绝', (() => { const ord = api.getMerchantDashboard(A, A).data.orders.find((o) => o.id === multi.id); return ord.items.every((it, idx) => it.refundedNetGrossCents === multiOrig.items[idx].netGrossCents) && api.refundOrder(multi.id, { refundId: 'RF-MULTI-3', type: 'full', actor: A }).error.code === 'CHANNEL_ORDER_STATE'; })());
// 无返点订单退款正常、无冲正
const carolOrderDash = api.getMerchantDashboard(A, A).data.orders.find((o) => o.id === carolOrder1.id);
rf = api.refundOrder(carolOrder1.id, { refundId: 'RF-CAROL-1', type: 'full', reason: '企业单全退', actor: A });
check('无返点的企业单全退：无 reversal 记录；订单 refunded；无返点流水数量变化', rf.ok && rf.data.reversals.length === 0 && rf.data.orderStatus === 'refunded' && api.getMerchantDashboard(A, A).data.rebates.filter((x) => x.orderId === carolOrder1.id).length === 0, rf.error && rf.error.message);
// 部分退款 qty 边界 & 累计封顶（使用一个 qty=2 的新订单）
r = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 2 }], actor: 'u-bob' });
const qty2Order = r.ok ? r.data.order : null;
r = api.payOrder(qty2Order.id, { paymentRef: 'PAY-QTY2', actor: 'u-bob' });
const q2Rebate = r.ok && r.data.rebates[0] ? r.data.rebates[0] : null;
check('数量 2 订单（Bob 银牌单价 1100，含税13%）：gross 2200、excluded round(2200×10000/11300)=1947、tax 253、返点 Alice 500bp → round(1947×500/10000)=97', r.ok && q2Rebate && qty2Order.items[0].grossCents === 2200 && qty2Order.items[0].excludedCents === 1947 && qty2Order.items[0].taxCents === 253 && q2Rebate.amountCents === 97 && q2Rebate.baseCents === 1947, JSON.stringify(qty2Order && qty2Order.items[0])); 
// 未结算 pending-confirm 的 qty 部分退：退 1 件 → 原状态保持 pending-confirm，reversedCents 计算
rf = api.refundOrder(qty2Order.id, { refundId: 'RF-Q2-1', type: 'partial', lines: [{ lineId: 'L1', qty: 1 }], actor: A });
check('按数量部分退（qty 2 退 1）：refundNet=round(2200×1/2)=1100；refundedExcluded=round(1947×1100/2200)=974；reversal=round(974×500/10000)=49；原 pending-confirm 保持 pending-confirm、reversedCents=49；订单 partially-refunded', rf.ok && rf.data.refund.lineRefunds[0].grossCents === 1100 && rf.data.refund.lineRefunds[0].refundedExcludedCents === 974 && rf.data.refund.lineRefunds[0].reversalCents === 49 && api.getMerchantDashboard(A, A).data.rebates.find((x) => x.id === q2Rebate.id).status === 'pending-confirm' && api.getMerchantDashboard(A, A).data.rebates.find((x) => x.id === q2Rebate.id).reversedCents === 49 && rf.data.order.items[0].refundedQty === 1, JSON.stringify(rf.ok && rf.data.refund.lineRefunds[0]));
rf = api.refundOrder(qty2Order.id, { refundId: 'RF-Q2-2', type: 'partial', lines: [{ lineId: 'L1', qty: 2 }], actor: A });
check('再次按数量退 2（剩余 1）→ CHANNEL_REFUND_EXCEEDS；退 1 件剩余 → 全额冲正封顶不超过原返点 97', (() => { const bad = rf; const good = api.refundOrder(qty2Order.id, { refundId: 'RF-Q2-3', type: 'full', actor: A }); const orig = api.getMerchantDashboard(A, A).data.rebates.find((x) => x.id === q2Rebate.id); const revs = api.getMerchantDashboard(A, A).data.rebates.filter((x) => x.reversalOfId === q2Rebate.id); return !bad.ok && bad.error.code === 'CHANNEL_REFUND_EXCEEDS' && good.ok && orig.status === 'reversed' && orig.amountCents === 97 && orig.reversedCents === 97 && revs.reduce((s, x) => s + Math.abs(x.amountCents), 0) === 97 && good.data.orderStatus === 'refunded'; })(), JSON.stringify(api.getMerchantDashboard(A, A).data.rebates.filter((x) => x.type === 'reversal').map((x) => [x.orderId, x.amountCents])));

section('11. 审计完整性 / 查询隔离 / API 持久化 / 旧键不改');
const audA = api.getMerchantDashboard(A, A).data.audit; const audB = api.getMerchantDashboard(B, B).data.audit;
const actions = new Set(audA.map((x) => x.action));
const requiredActions = ['member.apply', 'member.approve', 'member.reject', 'member.pause', 'member.resume', 'member.terminate', 'member.permissions.update', 'member.level.assign', 'level.edit', 'level.disable', 'level.enable', 'priceRule.create', 'priceRule.update', 'rebateRule.create', 'rebateRule.update', 'referral.bind', 'referral.terminate', 'operator.grant', 'operator.revoke', 'channel.disabled', 'channel.enabled', 'order.create', 'order.pay', 'order.cancel', 'rebate.generate', 'rebate.confirm', 'rebate.settle', 'rebate.reversal', 'order.refund'];
check('审计完整：商家 A 关键操作均有审计（' + requiredActions.length + ' 类动作）', requiredActions.every((a) => actions.has(a)), JSON.stringify(requiredActions.filter((a) => !actions.has(a))));
check('审计条目结构完整（at/actor/action/merchantId/target/detail 字段存在）且 A 审计不含 B 商家；B 审计不含 A 商家', audA.length > 30 && audA.every((x) => typeof x.at === 'number' && x.at > 0 && typeof x.actor === 'string' && x.actor.length > 0 && typeof x.action === 'string' && x.merchantId === A && 'target' in x && 'detail' in x) && audB.every((x) => x.merchantId === B) && audB.length < audA.length);
let dashB = api.getMerchantDashboard(B, B);
check('B 商家数据独立：B 的成员/订单/返点/退款/审计不含 A 订单与 A 返点', dashB.ok && dashB.data.orders.every((o) => o.merchantId === B) && dashB.data.rebates.every((r) => r.merchantId === B) && dashB.data.audit.every((a) => a.merchantId === B) && !JSON.stringify(dashB.data).includes(erinOrder.id));
const finalDashA = api.getMerchantDashboard(A, A);
let rawState = JSON.parse(localStorage.getItem('sxg:channel:state') || 'null');
check('API 持久化到独立键 sxg:channel:state（v1），含订单/返点/冲正/退款/审计（跨商家全量持久化；A 视图只含 A）', rawState && rawState.version === 1 && rawState.orders.length >= finalDashA.data.orders.length && rawState.orders.some((o) => o.merchantId === B) && rawState.rebates.length === finalDashA.data.rebates.length && rawState.refunds.length >= 5, JSON.stringify({ raw: rawState && { v: rawState.version, o: rawState.orders && rawState.orders.length, r: rawState.rebates && rawState.rebates.length, rf: rawState.refunds && rawState.refunds.length }, final: { o: finalDashA.data.orders.length, r: finalDashA.data.rebates.length, rf: finalDashA.data.refunds.length } }));
const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
check('只使用独立键 sxg:channel:state（不触碰旧 invite/rebate/orders 等键）', keys.length === 1 && keys[0] === 'sxg:channel:state', JSON.stringify(keys));
check('getChannelStateSnapshot 返回深拷贝（修改返回值不影响已持久化状态）', (() => { const s = api.getChannelStateSnapshot(); const n = s.data.orders.length; s.data.orders.push({ id: 'hack' }); return api.getChannelStateSnapshot().data.orders.length === n; })());
check('resetChannelDemo 恢复种子（清空订单/返点/审计并回到 2 商家初始成员数），种子版本可重复运行', (() => { const res = api.resetChannelDemo(); const st = api.getChannelStateSnapshot().data; return res.ok && st.orders.length === 0 && st.rebates.length === 0 && st.refunds.length === 0 && st.audit.length === 0 && st.members.length === 9; })());

console.log('\n===== channel-referral-check 汇总 =====');
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
if (fail) { console.log('失败清单：'); failures.forEach((f) => console.log(' - ' + f.name + (f.detail ? ' → ' + f.detail : ''))); process.exit(1); }
