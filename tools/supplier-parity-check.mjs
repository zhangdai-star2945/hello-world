#!/usr/bin/env node
/**
 * 制度 A · 新供货方「启航信用」（演示）回归
 * 覆盖：政策常量/默认 profile/旧 profile 兼容/开通与幂等/¥12,900 先拒后开通通过/>¥50,000 仍拒/必需与小额免押不扣次/
 *       自备保证金/信用承保兼容与优先/有效期 90 天/3 次用完/负向信用与黑名单撤销/跨账号隔离/真实 claim+proposal 集成（失败不扣次、仅实际使用扣次）。
 * 说明：全部为本地演示信用（不真实授信/扣款）；不修改任何 seed 数值。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function fakeStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear(), key: (i) => Array.from(m.keys())[i] ?? null, get length() { return m.size; } };
}
globalThis.localStorage = fakeStorage(); globalThis.sessionStorage = fakeStorage();
const clock = await import('../src/js/governance/clock.js');
const { GOVERNANCE_POLICY: P } = await import('../src/js/governance/policy.js');
const mockMod = await import('../src/js/api/mock-api.js'); const api = mockMod.default; mockMod.setNetworkDelay(0, 1);
const gov = await import('../src/js/api/governance-api.js');
const bounty = (await import('../src/js/api/bounty-api.js')).default;
const DAY = 86400000;
const T0 = Date.UTC(2026, 11, 15, 4, 0, 0); // 2026-12-15 12:00 +08:00
let pass = 0; let fail = 0; const failures = [];
function check(name, cond, detail = '') { if (cond) { pass += 1; return; } fail += 1; failures.push({ name, detail: String(detail).slice(0, 700) }); console.log('✗ ' + name + (detail ? ' → ' + String(detail).slice(0, 420) : '')); }
function section(t) { console.log('\n— ' + t); }
async function login(phone) { localStorage.removeItem('sxg:session'); sessionStorage.clear(); const r = await api.loginByPassword({ phone, password: 'Sxg12345', remember: true }); if (!r.ok) throw new Error('login failed ' + phone); return r; }
/** §1.6 新口径：个人大额≥¥10,000 需长期自用豁免；本套件夹具为买家种子真实资格数据（无条件自动定期购+清单复购≥2次） */
function grantLongTermEligibility(uid) {
  const now = Date.now();
  const appliedAt = now - 3600000;
  localStorage.setItem('sxg:plans:' + uid, JSON.stringify([{ id: 'PL-SUP-LT', userId: uid, productId: 'p-1001', specId: 's-2jin', name: '无条件自动补货', status: 'active', action: 'auto', conditions: { mode: 'none', items: [] }, schedule: { kind: 'weekly', weekday: 4, monthDay: 1, everyDays: 7, offsetDays: 0, hour: 9, leadDays: 0 }, qty: 1, createdAt: now }]));
  const item = [{ productId: 'p-1001', specId: 's-2jin', qty: 1, priceCents: 9900 }];
  localStorage.setItem('sxg:orders:' + uid, JSON.stringify([
    { id: 'ORD-SUP-A1', userId: uid, status: 'paid', createdAt: now - 1800000, totalCents: 9900, items: item, source: { type: 'plan', planId: 'PL-SUP-LT' } },
    { id: 'ORD-SUP-T1', userId: uid, status: 'paid', createdAt: now - 1700000, totalCents: 9900, items: item, source: { type: 'cart' } },
    { id: 'ORD-SUP-T2', userId: uid, status: 'paid', createdAt: now - 1600000, totalCents: 9900, items: item, source: { type: 'cart' } },
  ]));
  localStorage.setItem('sxg:template-attribution:' + uid, JSON.stringify([{ templateId: 'TPL-SUP-LT', templateName: '长期清单', templateCreatedAt: appliedAt - 1000, appliedAt, itemsSnapshot: [{ productId: 'p-1001', specId: 's-2jin', qty: 1 }], source: 'test-fixture' }]));
  localStorage.setItem('sxg:order-templates:' + uid, JSON.stringify([{ id: 'TPL-SUP-LT', name: '长期清单', useCount: 2, createdAt: appliedAt - 1000 }]));
}
async function freshEnv(phone = '13800138000') { localStorage.clear(); sessionStorage.clear(); clock.clearSimClock(); mockMod.setNetworkDelay(0, 1); api.bootstrap(); const r = await login(phone); const uid = (r && r.data && r.data.user && r.data.user.id) || ('u-' + phone); if (r && r.ok) grantLongTermEligibility(uid); return r; }
const yuanText = (c) => (c / 100).toFixed(2);

/* ============================================================ 0. 政策与默认状态 ============================================================ */
section('0. 政策常量 / 默认 profile / 旧 profile 缺字段兼容');
check('政策常量：limit=100000 分（¥1,000）、days=90、maxOrders=3、minCreditScore=80', P.starterCreditLimitCents === 100000 && P.starterCreditDays === 90 && P.starterCreditMaxOrders === 3 && P.starterCreditMinCreditScore === 80);
check('governance-api 导出 activateStarterCredit / getStarterCreditState / recordStarterCreditUse（具名+默认导出）', typeof gov.activateStarterCredit === 'function' && typeof gov.getStarterCreditState === 'function' && typeof gov.recordStarterCreditUse === 'function' && typeof gov.default.activateStarterCredit === 'function' && typeof gov.default.getStarterCreditState === 'function' && typeof gov.default.recordStarterCreditUse === 'function');
await freshEnv(); clock.setSimClock(T0);
const p0 = gov.getEnterpriseProfile('u-brand-new');
check('新 profile 默认 starterCredit：status=none/limit=100000/usedOrders=0/maxOrders=3/expiresAt=null/revokedReason 空', p0.starterCredit && p0.starterCredit.status === 'none' && p0.starterCredit.limitCents === 100000 && p0.starterCredit.usedOrders === 0 && p0.starterCredit.maxOrders === 3 && p0.starterCredit.expiresAt === null && p0.starterCredit.grantedAt === null && p0.starterCredit.revokedReason === '');
const s0 = gov.getStarterCreditState('u-brand-new');
check('未开通 getStarterCreditState：active=false/status=none/remainingOrders=0/coverageCents=0/limitCents=100000', s0.ok && s0.data.active === false && s0.data.status === 'none' && s0.data.remainingOrders === 0 && s0.data.coverageCents === 0 && s0.data.limitCents === 100000);
// 旧 profile 完全无 starterCredit 字段
const entKey = 'sxg:governance:enterprises';
const legacyMap = { 'u-legacy-v1': { merchantId: 'u-legacy-v1', creditScore: 100, depositCents: 0, creditGuarantee: false, blacklist: false } };
localStorage.setItem(entKey, JSON.stringify(legacyMap));
const pLegacy = gov.getEnterpriseProfile('u-legacy-v1');
check('旧 profile 缺 starterCredit 字段：读取补齐默认 none，原 creditScore/deposit/creditGuarantee 保留', pLegacy.starterCredit.status === 'none' && pLegacy.creditScore === 100 && pLegacy.depositCents === 0 && pLegacy.creditGuarantee === false);
const actLegacy = gov.activateStarterCredit('u-legacy-v1');
check('旧 profile 可直接开通启航信用：active、到期=T0+90d、used=0、grantedAt=T0', actLegacy.ok && actLegacy.data.profile.starterCredit.status === 'active' && actLegacy.data.profile.starterCredit.expiresAt === T0 + 90 * DAY && actLegacy.data.profile.starterCredit.usedOrders === 0 && actLegacy.data.profile.starterCredit.grantedAt === T0);

/* ============================================================ 1. 开通 / 资格 / 原有通道 ============================================================ */
section('1. 开通、¥12,900 先拒后通过、额度上限、必需/小额/自有押金/信用承保');
await freshEnv(); clock.setSimClock(T0);
const D = {
  small: { title: '启航测试·小额零食 ¥7,740', description: '非必需低于1万元', categoryId: 'cat-snack', targetQty: 774, targetUnit: '箱', targetPriceCents: 1000, region: '上海市' },
  large: { title: '启航测试·零食 ¥12,900', description: '非必需目标额¥12,900，需¥500', categoryId: 'cat-snack', targetQty: 129, targetUnit: '箱', targetPriceCents: 10000, region: '上海市' },
  boundary: { title: '启航测试·¥50,000 临界', description: '需押金=额度¥1,000', categoryId: 'cat-snack', targetQty: 500, targetUnit: '箱', targetPriceCents: 10000, region: '上海市' },
  huge: { title: '启航测试·¥60,000 超额度', description: '需押金¥1,200>额度', categoryId: 'cat-snack', targetQty: 600, targetUnit: '箱', targetPriceCents: 10000, region: '上海市' },
  essential: { title: '启航测试·必需品大额', description: '必需品不受押金影响', categoryId: 'cat-staple', targetQty: 10000, targetUnit: '斤', targetPriceCents: 6890, region: '上海市' },
};
const ids = {};
for (const [k, d] of Object.entries(D)) { const r = await bounty.publishBounty(d); ids[k] = r.ok ? r.data.demand.id : ''; check('发布需求 ' + k + ' 成功', r.ok && Boolean(ids[k]), r.error && r.error.message); }
const NEW = 'u-parity-new';
const noCredit = gov.checkEnterpriseEligibility(NEW, ids.large);
check('未开通：¥12,900 非必需 → GOV_DEPOSIT_REQUIRED / required=50000（¥500），提示含「或开通新商启航信用（最高 ¥1,000/90 天/3 单，演示）」', noCredit.ok === false && noCredit.code === 'GOV_DEPOSIT_REQUIRED' && noCredit.requiredDepositCents === 50000 && /或开通新商启航信用（最高 ¥1,000\/90 天\/3 单，演示）/.test(noCredit.message) && /当前保证金 ¥0\.00/.test(noCredit.message), noCredit);
const act1 = gov.activateStarterCredit(NEW);
check('开通成功：active/limit=100000/expiresAt=T0+90d/usedOrders=0/maxOrders=3/grantedAt=T0；提示不真实授信', act1.ok && act1.data.profile.starterCredit.status === 'active' && act1.data.profile.starterCredit.limitCents === 100000 && act1.data.profile.starterCredit.expiresAt === T0 + 90 * DAY && act1.data.profile.starterCredit.usedOrders === 0 && act1.data.profile.starterCredit.maxOrders === 3 && act1.data.profile.starterCredit.grantedAt === T0 && /不真实授信/.test(act1.data.message));
check('getStarterCreditState 开通后：active=true/status=active/remainingOrders=3/coverageCents=100000/expiresAt=T0+90d', (() => { const r = gov.getStarterCreditState(NEW); return r.ok && r.data.active === true && r.data.status === 'active' && r.data.remainingOrders === 3 && r.data.coverageCents === 100000 && r.data.expiresAt === T0 + 90 * DAY; })());
const grantedAt = act1.data.profile.starterCredit.grantedAt;
const actAgain = gov.activateStarterCredit(NEW);
check('重复开通 active 幂等：ok=true/idempotent=true/grantedAt/expiresAt/usedOrders 不变', actAgain.ok && actAgain.data.idempotent === true && actAgain.data.profile.starterCredit.grantedAt === grantedAt && actAgain.data.profile.starterCredit.expiresAt === T0 + 90 * DAY && actAgain.data.profile.starterCredit.usedOrders === 0 && /生效中/.test(actAgain.data.message));
const eligLarge = gov.checkEnterpriseEligibility(NEW, ids.large);
check('开通后同一 ¥12,900：ok=true/exempt=false/required=50000/starterCreditApplied=true/coverage=100000/remainingOrders=3/status=active/expiresAt 正确', eligLarge.ok === true && eligLarge.exempt === false && eligLarge.requiredDepositCents === 50000 && eligLarge.starterCreditApplied === true && eligLarge.starterCreditCoverageCents === 100000 && eligLarge.starterCreditRemainingOrders === 3 && eligLarge.starterCreditStatus === 'active' && eligLarge.starterCreditExpiresAt === T0 + 90 * DAY, JSON.stringify(eligLarge));
check('读侧资格检查不扣次：checkEnterpriseEligibility 后 usedOrders 仍 0', gov.getEnterpriseProfile(NEW).starterCredit.usedOrders === 0);
const eligBoundary = gov.checkEnterpriseEligibility(NEW, ids.boundary);
check('边界 required==limit（¥50,000 × 2% = ¥1,000 = 100000）→ 启航信用通过：starterCreditApplied=true/required=100000', eligBoundary.ok === true && eligBoundary.requiredDepositCents === 100000 && eligBoundary.starterCreditApplied === true);
const eligHuge = gov.checkEnterpriseEligibility(NEW, ids.huge);
check('目标 ¥60,000 → required=¥1,200 > 额度 ¥1,000：仍拒 GOV_DEPOSIT_REQUIRED，starterCreditApplied=false，提示含超出额度/启航指引', eligHuge.ok === false && eligHuge.code === 'GOV_DEPOSIT_REQUIRED' && eligHuge.requiredDepositCents === 120000 && eligHuge.starterCreditApplied === false && /超过启航信用额度/.test(eligHuge.message) && /启航信用/.test(eligHuge.message), eligHuge);
const eligSmall = gov.checkEnterpriseEligibility(NEW, ids.small);
check('小额 ¥7,740（<¥10,000）仍免押：exempt=true/required=0/starterCreditApplied=false；不扣次', eligSmall.ok === true && eligSmall.exempt === true && eligSmall.requiredDepositCents === 0 && eligSmall.starterCreditApplied === false && gov.getStarterCreditState(NEW).data.usedOrders === 0);
const eligEss = gov.checkEnterpriseEligibility(NEW, ids.essential);
check('必需品大额仍免押：exempt=true/required=0/starterCreditApplied=false；不扣次', eligEss.ok === true && eligEss.exempt === true && eligEss.requiredDepositCents === 0 && eligEss.starterCreditApplied === false && gov.getStarterCreditState(NEW).data.usedOrders === 0);
// 自备保证金通道
const DEP = 'u-parity-deposit';
gov.topUpDeposit(DEP, 50000);
const actDep = gov.activateStarterCredit(DEP);
check('已自备保证金≥¥500：开通被拒 STARTER_CREDIT_NOT_NEEDED（无需领取），starterCredit 仍 none', actDep.ok === false && actDep.error.code === 'STARTER_CREDIT_NOT_NEEDED' && gov.getEnterpriseProfile(DEP).starterCredit.status === 'none');
const eligDep = gov.checkEnterpriseEligibility(DEP, ids.large);
check('原保证金通道优先兼容：deposit=50000 → ok=true/starterCreditApplied=false/required=50000', eligDep.ok === true && eligDep.requiredDepositCents === 50000 && eligDep.starterCreditApplied === false);
const PART = 'u-parity-partial-dep';
gov.topUpDeposit(PART, 10000); // ¥100 < ¥500：不算已自备足够保证金
const actPart = gov.activateStarterCredit(PART);
check('保证金不足 ¥500（仅 ¥100）不阻止开通：可开通 active', actPart.ok === true && actPart.data.profile.starterCredit.status === 'active');
// 信用承保通道
const CG = 'u-parity-cg';
gov.setCreditGuarantee(CG, true);
const actCg = gov.activateStarterCredit(CG);
check('已开信用承保：开通被拒 STARTER_CREDIT_NOT_NEEDED；原信用承保通道通过且优先 starterCreditApplied=false', actCg.ok === false && actCg.error.code === 'STARTER_CREDIT_NOT_NEEDED' && gov.checkEnterpriseEligibility(CG, ids.large).ok === true && gov.checkEnterpriseEligibility(CG, ids.large).starterCreditApplied === false);
// active 后充值/保险不强制覆盖，但原通道优先
const AD = 'u-parity-active-dep';
gov.activateStarterCredit(AD);
const topAfter = gov.topUpDeposit(AD, 50000);
const stAfter = gov.getStarterCreditState(AD);
check('active 后充值 ¥500：不覆盖启航状态（仍 active/used0/剩余3）', topAfter.ok && stAfter.ok && stAfter.data.status === 'active' && stAfter.data.active === true && stAfter.data.usedOrders === 0 && stAfter.data.remainingOrders === 3);
const eligAD = gov.checkEnterpriseEligibility(AD, ids.large);
check('active 后自备保证金：资格检查走原保证金通道优先（starterCreditApplied=false），不会扣启航次数', eligAD.ok === true && eligAD.starterCreditApplied === false && gov.getStarterCreditState(AD).data.usedOrders === 0);
const AC = 'u-parity-active-cg';
gov.activateStarterCredit(AC); gov.setCreditGuarantee(AC, true);
check('active 后开信用承保：状态仍 active；资格检查原信用承保优先（starterCreditApplied=false）', gov.getStarterCreditState(AC).data.status === 'active' && gov.checkEnterpriseEligibility(AC, ids.large).starterCreditApplied === false);

/* ============================================================ 2. 到期 / 用完 / 撤销 / 隔离 ============================================================ */
section('2. 90 天到期 / 3 次用完 / 负向信用与黑名单撤销 / 跨账号隔离');
const EXP = 'u-parity-expire';
gov.activateStarterCredit(EXP);
const st89 = gov.getStarterCreditState(EXP, T0 + 89 * DAY);
check('第 89 天：仍 active/remainingOrders=3/coverageCents=100000', st89.ok && st89.data.active === true && st89.data.status === 'active' && st89.data.remainingOrders === 3 && st89.data.coverageCents === 100000);
const st90 = gov.getStarterCreditState(EXP, T0 + 90 * DAY);
check('第 90 天整：自动标记 expired，active=false/status=expired/coverage=0/remaining=0', st90.ok && st90.data.active === false && st90.data.status === 'expired' && st90.data.coverageCents === 0 && st90.data.remainingOrders === 0);
check('到期已落库：getEnterpriseProfile().starterCredit.status=expired；再次 activate → STARTER_CREDIT_UNAVAILABLE', gov.getEnterpriseProfile(EXP).starterCredit.status === 'expired' && gov.activateStarterCredit(EXP).ok === false && gov.activateStarterCredit(EXP).error.code === 'STARTER_CREDIT_UNAVAILABLE');
check('到期后 recordStarterCreditUse → STARTER_CREDIT_NOT_ACTIVE 且 usedOrders 仍 0', (() => { const r = gov.recordStarterCreditUse(EXP, 'x'); return r.ok === false && r.error.code === 'STARTER_CREDIT_NOT_ACTIVE' && gov.getEnterpriseProfile(EXP).starterCredit.usedOrders === 0; })());
const EXP2 = 'u-parity-expire-clock';
gov.activateStarterCredit(EXP2); clock.advanceDays(90);
check('治理时钟推进 90 天后读取 profile 自动 expired；资格检查回退原规则 GOV_DEPOSIT_REQUIRED（无押金）', gov.getEnterpriseProfile(EXP2).starterCredit.status === 'expired' && gov.checkEnterpriseEligibility(EXP2, ids.large).ok === false && gov.checkEnterpriseEligibility(EXP2, ids.large).code === 'GOV_DEPOSIT_REQUIRED');
clock.setSimClock(T0);
const USE = 'u-parity-use';
gov.activateStarterCredit(USE);
const u1 = gov.recordStarterCreditUse(USE, { type: 'claim', refId: 'D1-C1', demandId: 'D1' });
check('第 1 次使用：usedOrders=1/remaining=2/active=true/status=active/usage 记录 refId', u1.ok && u1.data.usedOrders === 1 && u1.data.remainingOrders === 2 && u1.data.active === true && u1.data.status === 'active' && u1.data.usage.ref.refId === 'D1-C1');
const u2 = gov.recordStarterCreditUse(USE, 'D2-P1');
check('第 2 次使用（字符串 ref）：usedOrders=2/remaining=1/active=true/status=active', u2.ok && u2.data.usedOrders === 2 && u2.data.remainingOrders === 1 && u2.data.active === true && u2.data.status === 'active');
const u3 = gov.recordStarterCreditUse(USE, { type: 'claim', refId: 'D3-C1' });
check('第 3 次使用：usedOrders=3/remaining=0/active=false/status=used-up/exhausted=true/coverage=0', u3.ok && u3.data.usedOrders === 3 && u3.data.remainingOrders === 0 && u3.data.active === false && u3.data.status === 'used-up' && u3.data.exhausted === true && u3.data.coverageCents === 0);
check('第 4 次使用 → STARTER_CREDIT_NOT_ACTIVE，usedOrders 仍 3；再次开通 → STARTER_CREDIT_UNAVAILABLE', (() => { const r = gov.recordStarterCreditUse(USE, 'D4'); const a = gov.activateStarterCredit(USE); return r.ok === false && r.error.code === 'STARTER_CREDIT_NOT_ACTIVE' && gov.getEnterpriseProfile(USE).starterCredit.usedOrders === 3 && a.ok === false && a.error.code === 'STARTER_CREDIT_UNAVAILABLE'; })());
const eligUsedUp = gov.checkEnterpriseEligibility(USE, ids.large);
check('used-up 后资格检查：原规则拒绝 GOV_DEPOSIT_REQUIRED/starterCreditApplied=false，不再提示可用启航（提示自带指引）', eligUsedUp.ok === false && eligUsedUp.code === 'GOV_DEPOSIT_REQUIRED' && eligUsedUp.starterCreditApplied === false && /启航信用/.test(eligUsedUp.message));
// 负向信用撤销
const NEG = 'u-parity-negative';
gov.activateStarterCredit(NEG);
const adj = gov.adjustEnterpriseCredit(NEG, -1, 'penalty-test', '负向调整撤销启航');
const stNeg = gov.getStarterCreditState(NEG);
check('负向 delta（-1）→ starterCredit.status=revoked/active=false/revokedReason 含「信用分调整」；usedOrders 不变', adj.ok && adj.data.profile.starterCredit.status === 'revoked' && stNeg.ok && stNeg.data.active === false && stNeg.data.status === 'revoked' && /信用分调整/.test(stNeg.data.revokedReason) && adj.data.profile.starterCredit.usedOrders === 0);
check('revoked 后不可重领：activate → STARTER_CREDIT_UNAVAILABLE；资格检查不再走启航（大额拒绝）', gov.activateStarterCredit(NEG).error.code === 'STARTER_CREDIT_UNAVAILABLE' && gov.checkEnterpriseEligibility(NEG, ids.large).starterCreditApplied !== true && gov.checkEnterpriseEligibility(NEG, ids.large).ok === false);
// 黑名单撤销
const BL = 'u-parity-blacklist';
gov.activateStarterCredit(BL);
const blk = gov.setBlacklist(BL, true, '启航黑名单测试');
const stBl = gov.getStarterCreditState(BL);
check('setBlacklist(true) → starterCredit.status=revoked/active=false/revokedReason 含黑名单；activate 不可重领', blk.ok && blk.data.profile.starterCredit.status === 'revoked' && stBl.data.active === false && stBl.data.status === 'revoked' && /黑名单/.test(stBl.data.revokedReason) && gov.activateStarterCredit(BL).ok === false);
check('黑名单优先拦截：资格检查返回 GOV_BLACKLIST（黑名单/信用<80 即使未撤销也不通过）', gov.checkEnterpriseEligibility(BL, ids.large).ok === false && gov.checkEnterpriseEligibility(BL, ids.large).code === 'GOV_BLACKLIST');
// 信用分低于80不可开通
const LOW = 'u-parity-low-score';
gov.adjustEnterpriseCredit(LOW, -25, 'penalty-low', '降低到75');
const lowProfile = gov.getEnterpriseProfile(LOW);
const actLow = gov.activateStarterCredit(LOW);
check('信用分 75（<80，未达黑名单阈值60）：开通被拒 STARTER_CREDIT_SCORE_LOW，状态仍 none', lowProfile.creditScore === 75 && lowProfile.blacklist === false && actLow.ok === false && actLow.error.code === 'STARTER_CREDIT_SCORE_LOW' && /信用分需≥80/.test(actLow.error.message) && lowProfile.starterCredit.status === 'none');
// 跨账号隔离
const ISO1 = 'u-parity-iso1'; const ISO2 = 'u-parity-iso2';
gov.activateStarterCredit(ISO1); gov.activateStarterCredit(ISO2);
gov.recordStarterCreditUse(ISO1, 'iso-ref-1');
check('跨账号隔离：ISO1 用 1 次后 used=1，ISO2 仍 active/used=0/remaining=3；ISO1 不影响此前 NEW 的剩余次数', gov.getStarterCreditState(ISO1).data.usedOrders === 1 && gov.getStarterCreditState(ISO2).data.usedOrders === 0 && gov.getStarterCreditState(ISO2).data.remainingOrders === 3 && gov.getStarterCreditState(NEW).data.usedOrders === 0);
check('空 merchantId：activate/getState/recordUse → UNAUTHORIZED', gov.activateStarterCredit('').error.code === 'UNAUTHORIZED' && gov.getStarterCreditState('').error.code === 'UNAUTHORIZED' && gov.recordStarterCreditUse('').error.code === 'UNAUTHORIZED');

/* ============================================================ 3. 真实 claimBounty / submitProposal 集成 ============================================================ */
section('3. 真实 API 集成：¥12,900 先拒→开通→认领成功扣 1 次；小额不扣；失败不扣；用完再拒；自有押金不扣');
await freshEnv(); clock.setSimClock(T0);
const buyer = await login('13800138000');
check('买家登录成功发布测试需求', buyer.ok);
async function publish(def) { const r = await bounty.publishBounty(def); return r.ok ? r.data.demand.id : ''; }
const smallId = await publish({ ...D.small, title: '集成·小额 ¥7,740' });
const large1 = await publish({ ...D.large, title: '集成·¥12,900 #1' });
const large2 = await publish({ ...D.large, title: '集成·¥12,900 #2' });
const large3 = await publish({ ...D.large, title: '集成·¥12,900 #3' });
const large4 = await publish({ ...D.large, title: '集成·¥12,900 #4' });
check('发布 1 小额 + 4 笔 ¥12,900 需求成功', Boolean(smallId && large1 && large2 && large3 && large4));
await login('13700137000'); // 演示 factory 账号预认证供货企业
const FAC = 'u-13700137000';
const noCreditClaim = await bounty.claimBounty(large1);
check('无启航信用时真实 claimBounty(¥12,900) → GOV_DEPOSIT_REQUIRED，不扣次（starter none）', noCreditClaim.ok === false && noCreditClaim.error.code === 'GOV_DEPOSIT_REQUIRED' && gov.getEnterpriseProfile(FAC).starterCredit.usedOrders === 0);
const actFac = gov.activateStarterCredit(FAC);
check('factory 开通启航信用成功 active/limit=100000/remaining=3', actFac.ok && actFac.data.profile.starterCredit.status === 'active' && gov.getStarterCreditState(FAC).data.remainingOrders === 3);
const claimSmall = await bounty.claimBounty(smallId);
check('开通后认领小额 ¥7,740（原免押）：成功且不消耗启航次数（usedOrders 仍 0）', claimSmall.ok === true && gov.getStarterCreditState(FAC).data.usedOrders === 0, claimSmall.error && claimSmall.error.message);
const claimLarge = await bounty.claimBounty(large1);
check('开通后认领同一 ¥12,900：成功且 usedOrders 0→1、remaining 3→2、usage.type=claim/refId=claim.id', claimLarge.ok === true && gov.getStarterCreditState(FAC).data.usedOrders === 1 && gov.getStarterCreditState(FAC).data.remainingOrders === 2 && gov.getStarterCreditState(FAC).data.lastUsedAt === T0 && gov.getEnterpriseProfile(FAC).starterCredit.usages[0].ref.type === 'claim' && gov.getEnterpriseProfile(FAC).starterCredit.usages[0].ref.refId === claimLarge.data.claim.id, JSON.stringify(claimLarge.error || {}));
const badProp = await bounty.submitProposal(large1, { priceCents: 10000, qty: 129, deliveryDays: 0, note: '非法交期' });
check('失败提案（交期 0 → DEMAND_PROPOSAL_INVALID）：不写库、不扣次（usedOrders 仍 1）', badProp.ok === false && gov.getStarterCreditState(FAC).data.usedOrders === 1, JSON.stringify(badProp.error || {}));
const goodProp = await bounty.submitProposal(large1, { priceCents: 10000, qty: 129, deliveryDays: 5, note: '集成合法方案' });
check('合法提交提案成功但同一需求去重：usedOrders 仍 1、remaining=2、usedRefs 仅含该 demandId 1 次（不再按认领+提案各扣1次）', goodProp.ok === true && gov.getStarterCreditState(FAC).data.usedOrders === 1 && gov.getStarterCreditState(FAC).data.remainingOrders === 2 && gov.getEnterpriseProfile(FAC).starterCredit.usedRefs.filter((x) => x === large1).length === 1 && gov.getEnterpriseProfile(FAC).starterCredit.usages.length === 1, JSON.stringify(goodProp.error || {}));
const dedupAgain = gov.recordStarterCreditUse(FAC, { type: 'proposal', demandId: large1, refId: 'RETRY' });
check('同一 demandId 再次 recordStarterCreditUse：幂等 deduplicated=true、usedOrders 仍 1、remaining 2', dedupAgain.ok && dedupAgain.data.deduplicated === true && dedupAgain.data.usedOrders === 1 && dedupAgain.data.remainingOrders === 2);
const claim2 = await bounty.claimBounty(large2);
check('再认领第 2 个不同需求 ¥12,900：成功 usedOrders 1→2、remaining=1、active', claim2.ok === true && gov.getStarterCreditState(FAC).data.usedOrders === 2 && gov.getStarterCreditState(FAC).data.remainingOrders === 1 && gov.getStarterCreditState(FAC).data.active === true, JSON.stringify(claim2.error || {}));
const claim3 = await bounty.claimBounty(large3);
check('再认领第 3 个不同需求 ¥12,900：成功 usedOrders 2→3、remaining=0、status=used-up、exhausted=true', claim3.ok === true && gov.getStarterCreditState(FAC).data.usedOrders === 3 && gov.getStarterCreditState(FAC).data.remainingOrders === 0 && gov.getStarterCreditState(FAC).data.status === 'used-up' && gov.getStarterCreditState(FAC).data.active === false, JSON.stringify(claim3.error || {}));
const claim4 = await bounty.claimBounty(large4);
check('第 4 个需求 ¥12,900（3 单额度已用完）：GOV_DEPOSIT_REQUIRED，usedOrders 仍 3，未新增扣次', claim4.ok === false && claim4.error.code === 'GOV_DEPOSIT_REQUIRED' && gov.getStarterCreditState(FAC).data.usedOrders === 3 && /启航信用/.test(claim4.error.message));
check('用完后再 activate → STARTER_CREDIT_UNAVAILABLE（不可重复领取）', gov.activateStarterCredit(FAC).ok === false && gov.activateStarterCredit(FAC).error.code === 'STARTER_CREDIT_UNAVAILABLE');
// 自有押金/信用承保路径：即使启航 active，认领使用原通道不扣启航次数
await freshEnv(); clock.setSimClock(T0);
await login('13800138000');
const depDemandId = await publish({ ...D.large, title: '集成·自有押金优先' });
await login('13700137000');
const actFac2 = gov.activateStarterCredit(FAC);
const topFac = gov.topUpDeposit(FAC, 50000);
const claimOwn = await bounty.claimBounty(depDemandId);
check('启航 active 但已自备 ¥500 保证金：真实认领成功且优先走原保证金（starterCreditApplied=false、usedOrders 仍 0）', actFac2.ok && topFac.ok && claimOwn.ok === true && gov.getStarterCreditState(FAC).data.usedOrders === 0 && gov.getEnterpriseProfile(FAC).starterCredit.status === 'active', JSON.stringify(claimOwn.error || {}));

console.log('\n===== supplier-parity-check 汇总 =====');
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
if (fail) { console.log('失败清单：'); failures.forEach((f) => console.log(' - ' + f.name + (f.detail ? ' → ' + f.detail : ''))); process.exit(1); }
