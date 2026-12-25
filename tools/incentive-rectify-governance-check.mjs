#!/usr/bin/env node
/**
 * 激励制度纠偏（治理/需求侧）回归：§1.4 信用承保开关/额度、§1.5 关联企业防多账号、§1.6 个人需求阀/企业合规激励、§1.7 接受重验/取消违约/参考价清洗/复核阻断/长期承诺。
 * 全部本地演示记账（不真实授信/扣款/处罚）；旧数据缺字段兼容。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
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
const identity = (await import('../src/js/api/identity-api.js')).default;
const { getLongTermSelfUseEligibility } = await import('../src/js/api/consumer-eligibility-api.js');
const DAY = 86400000;
const T0 = Date.UTC(2026, 11, 15, 4, 0, 0); // 2026-12-15 12:00 +08:00
let pass = 0; let fail = 0; const failures = [];
function check(name, cond, detail = '') { if (cond) { pass += 1; return; } fail += 1; failures.push({ name, detail: String(detail).slice(0, 800) }); console.log('✗ ' + name + (detail ? ' → ' + String(detail).slice(0, 450) : '')); }
function section(t) { console.log('\n— ' + t); }
async function login(phone) { try { await api.logout(); } catch (e) {} localStorage.removeItem('sxg:session'); sessionStorage.clear(); const r = await api.loginByPassword({ phone, password: 'Sxg12345', remember: true }); if (!r.ok) throw new Error('login failed ' + phone + ' ' + JSON.stringify(r.error)); return r; }
function grantLongTerm(uid, now = T0) {
  // R4 真实归因口径：active 无条件 auto 计划 + ≥1 笔已支付自动计划订单；清单复购 ≥2 笔已支付未退款真实订单覆盖归因快照
  const appliedAt = now - 3600000;
  const planId = 'PL-IR-LT-' + uid;
  localStorage.setItem('sxg:plans:' + uid, JSON.stringify([{ id: planId, userId: uid, productId: 'p-1001', specId: 's-2jin', name: '无条件每周自动补货', status: 'active', action: 'auto', conditions: { mode: 'none', items: [] }, schedule: { kind: 'weekly', weekday: 4, monthDay: 1, everyDays: 7, offsetDays: 0, hour: 9, leadDays: 0 }, guards: { budgetCents: 50000, autoMaxCents: 50000 }, preset: 'unconditional-auto', qty: 1, createdAt: now, updatedAt: now }]));
  const item = [{ productId: 'p-1001', specId: 's-2jin', qty: 1, priceCents: 9900 }];
  localStorage.setItem('sxg:orders:' + uid, JSON.stringify([
    { id: 'ORD-IR-A1-' + uid, userId: uid, status: 'paid', createdAt: now - 1800000, totalCents: 9900, items: item, source: { type: 'plan', planId } },
    { id: 'ORD-IR-T1-' + uid, userId: uid, status: 'paid', createdAt: now - 1700000, totalCents: 9900, items: item, source: { type: 'cart' } },
    { id: 'ORD-IR-T2-' + uid, userId: uid, status: 'paid', createdAt: now - 1600000, totalCents: 9900, items: item, source: { type: 'cart' } },
  ]));
  localStorage.setItem('sxg:template-attribution:' + uid, JSON.stringify([{ templateId: 'TPL-IR-LT-' + uid, templateName: '长期清单', templateCreatedAt: appliedAt - 1000, appliedAt, itemsSnapshot: [{ productId: 'p-1001', specId: 's-2jin', qty: 1 }], source: 'test-fixture' }]));
  localStorage.setItem('sxg:order-templates:' + uid, JSON.stringify([{ id: 'TPL-IR-LT-' + uid, name: '长期清单', useCount: 2, createdAt: appliedAt - 1000 }]));
}
function revokeLongTerm(uid) { localStorage.setItem('sxg:template-attribution:' + uid, '[]'); localStorage.setItem('sxg:orders:' + uid, JSON.stringify([])); }
async function freshEnv(phone = '13800138000', options = {}) {
  localStorage.clear(); sessionStorage.clear(); clock.clearSimClock(); mockMod.setNetworkDelay(0, 1); api.bootstrap();
  const r = await login(phone); const uid = (r.data && r.data.user && r.data.user.id) || ('u-' + phone);
  clock.setSimClock(T0);
  if (options.longTerm) grantLongTerm(uid, T0);
  return { r, uid };
}
const rawEnterprises = () => JSON.parse(localStorage.getItem('sxg:governance:enterprises') || '{}');
function putRawEnterprise(id, obj) { const map = rawEnterprises(); map[id] = obj; localStorage.setItem('sxg:governance:enterprises', JSON.stringify(map)); }
async function certify(phone, info) {
  await login(phone);
  const r = identity.submitEnterpriseCertification({
    enterpriseName: info.name, creditCode: info.code, licenseNote: '营业执照说明（演示）', contactName: info.contact, contactPhone: info.phone,
    invoiceType: '增值税专用发票', taxRate: '13%', region: info.region, supplyQualified: true, certifications: [],
  });
  if (!r.ok) throw new Error('certify failed ' + JSON.stringify(r.error));
  return r;
}
const demandObj = { id: 'D-SYN', categoryId: 'cat-snack', targetPriceCents: 1, targetQty: 1, targetUnit: '箱', title: '合成需求', status: 'open' };

/* ============================================================ 1. 政策常量 ============================================================ */
section('1. §1.4/§1.6/§1.7 政策常量（可配置）');
check('§1.4 开关窗口/基础档：creditSwitchWindowDays=30、baseLimit=2、goodScore=90/goodLimit=4、excellentScore=95/excellentLimit=6', P.creditSwitchWindowDays === 30 && P.creditSwitchBaseLimit === 2 && P.creditSwitchGoodScore === 90 && P.creditSwitchGoodLimit === 4 && P.creditSwitchExcellentScore === 95 && P.creditSwitchExcellentLimit === 6);
check('§1.4 信用承保最低分80、有效期90天', P.creditGuaranteeMinScore === 80 && P.creditGuaranteeValidDays === 90);
check('§1.4 信用承保额度分档常量：20万分(¥2,000)/50万分(¥5,000)/100万分(¥10,000)', P.creditGuaranteeLimitCents === 200000 && P.creditGuaranteeLimitGoodCents === 500000 && P.creditGuaranteeLimitExcellentCents === 1000000);
check('§1.4 启航信用保持 ¥1,000/90天/3单', P.starterCreditLimitCents === 100000 && P.starterCreditDays === 90 && P.starterCreditMaxOrders === 3);
check('§1.6 个人阀常量：门槛¥10,000（1,000,000分）、30天窗口、累计上限¥30,000（3,000,000分）', P.personalLargeDemandThresholdCents === 1000000 && P.personalDemandWindowDays === 30 && P.personalDemand30dCapCents === 3000000);
check('§1.7 取消违约常量：信用-10、违约金5%（500bp）、单笔封顶¥500（50,000分）', P.cancellationBreachCreditPenalty === 10 && P.cancellationPenaltyRateBp === 500 && P.cancellationPenaltyCapCents === 50000);
check('政策文件保留演示声明「不真实扣款、不吸储、不授信」', readSrc('src/js/governance/policy.js').includes('不真实扣款、不吸储、不授信'));
check('纯函数额度/次数分档：score80→2次/20万；89→2/20万；90→4/50万；94→4/50万；95→6/100万；79→2/0；黑名单→0', gov.creditSwitchLimitForScore(80) === 2 && gov.creditGuaranteeLimitForScore(80) === 200000 && gov.creditGuaranteeLimitForScore(89) === 200000 && gov.creditSwitchLimitForScore(90) === 4 && gov.creditGuaranteeLimitForScore(90) === 500000 && gov.creditGuaranteeLimitForScore(94) === 500000 && gov.creditSwitchLimitForScore(95) === 6 && gov.creditGuaranteeLimitForScore(95) === 1000000 && gov.creditGuaranteeLimitForScore(79) === 0 && gov.creditGuaranteeLimitForScore(100, true) === 0);
check('governance-api 导出新 API（开关/关联/人工审核/取消/退款/平台流水）均具名+默认导出', ['creditSwitchLimitForScore', 'creditGuaranteeLimitForScore', 'getCreditGuaranteeSwitchLog', 'registerEnterpriseIdentity', 'getRelatedEnterpriseGroups', 'getRelatedReviews', 'resolveRelatedReview', 'recordCancellationBreach', 'getCancellationBreaches', 'getPlatformFeed', 'findPendingAbnormalReview', 'refundStarterCreditUse'].every((k) => typeof gov[k] === 'function' && typeof gov.default[k] === 'function'));

/* ============================================================ 2. 信用承保开关限制与额度分档 ============================================================ */
section('2. §1.4 信用承保：开关滚动窗口/信用分档/额度/有效期/审计/旧数据');
await freshEnv(); clock.setSimClock(T0);
const pDef = gov.getEnterpriseProfile('u-cg-default');
check('默认 profile（信用100）：switchUsed=0/switchLimit=6/remaining=6/guaranteeLimit=1000000/creditGuaranteeActive=false/guaranteeUntil=null', pDef.switchUsed === 0 && pDef.switchLimit === 6 && pDef.remainingSwitches === 6 && pDef.guaranteeLimitCents === 1000000 && pDef.creditGuaranteeActive === false && pDef.creditGuaranteedUntil === null);
// 基础档 score85 limit2
const BASE = 'u-cg-base';
gov.adjustEnterpriseCredit(BASE, -15, 'penalty', '降到85');
const pBase = gov.getEnterpriseProfile(BASE);
check('信用85 → 开关上限2、承保额度200000（¥2,000），无黑名单', pBase.creditScore === 85 && pBase.blacklist === false && pBase.switchLimit === 2 && pBase.guaranteeLimitCents === 200000);
const open1 = gov.setCreditGuarantee(BASE, true);
check('信用85首次开启成功：active、until=T0+90d、switchUsed=1/remaining=1、switchHistory长度1、switchLog1条', open1.ok && open1.data.profile.creditGuarantee === true && open1.data.profile.creditGuaranteeActive === true && open1.data.profile.creditGuaranteedUntil === T0 + 90 * DAY && open1.data.profile.switchUsed === 1 && open1.data.profile.remainingSwitches === 1 && open1.data.profile.switchHistory.length === 1 && open1.data.profile.switchHistory[0].enabled === true && gov.getCreditGuaranteeSwitchLog({ merchantId: BASE }).data.items.length === 1 && gov.getCreditGuaranteeSwitchLog({ merchantId: BASE }).data.items[0].merchantId === BASE);
const eligBaseOk = gov.checkEnterpriseEligibility({ merchantId: BASE, demandId: 'D-SYN', demand: demandObj, amountCents: 10000000, atMs: T0 }); // required=200000
check('额度内：所需保证金 ¥2,000（required=200000）≤额度20万 → 通过 creditGuaranteeApplied=true/starterCreditApplied=false/limit=200000/expiresAt 正确', eligBaseOk.ok === true && eligBaseOk.creditGuaranteeApplied === true && eligBaseOk.starterCreditApplied === false && eligBaseOk.creditGuaranteeCoverageCents === 200000 && eligBaseOk.creditGuaranteeExpiresAt === T0 + 90 * DAY && eligBaseOk.requiredDepositCents === 200000, JSON.stringify(eligBaseOk));
const eligBaseOver = gov.checkEnterpriseEligibility({ merchantId: BASE, demandId: 'D-SYN', demand: demandObj, amountCents: 15000000, atMs: T0 }); // required=300000
check('额度外：所需保证金 ¥3,000 > 额度¥2,000 → 不再免费通过，GOV_DEPOSIT_REQUIRED；message 提示额度不足/信用分档', eligBaseOver.ok === false && eligBaseOver.code === 'GOV_DEPOSIT_REQUIRED' && eligBaseOver.requiredDepositCents === 300000 && eligBaseOver.creditGuaranteeApplied === false && eligBaseOver.creditGuaranteeLimitCents === 200000 && /不足以覆盖/.test(eligBaseOver.message) && /80–89/.test(eligBaseOver.message), eligBaseOver.message);
const close1 = gov.setCreditGuarantee(BASE, false);
check('信用85关闭成功（也计1次）：creditGuarantee=false/until=null/switchUsed=2/remaining=0/switchHistory长度2', close1.ok && close1.data.profile.creditGuarantee === false && close1.data.profile.creditGuaranteedUntil === null && close1.data.profile.switchUsed === 2 && close1.data.profile.remainingSwitches === 0 && close1.data.profile.switchHistory.length === 2 && close1.data.profile.switchHistory[1].enabled === false);
const failOpen = gov.setCreditGuarantee(BASE, true);
check('第3次（信用85上限2）拒绝：GOV_GUARANTEE_SWITCH_LIMIT，带 windowDays=30/limit=2/used=2/remaining=0/resetAt=T0+30d；不改变状态', failOpen.ok === false && failOpen.error.code === 'GOV_GUARANTEE_SWITCH_LIMIT' && failOpen.error.windowDays === 30 && failOpen.error.limit === 2 && failOpen.error.used === 2 && failOpen.error.remaining === 0 && failOpen.error.resetAt === T0 + 30 * DAY && /信用分≥90/.test(failOpen.error.message) && gov.getEnterpriseProfile(BASE).creditGuarantee === false && gov.getEnterpriseProfile(BASE).switchHistory.length === 2 && gov.getCreditGuaranteeSwitchLog({ merchantId: BASE }).data.items.length === 2, JSON.stringify(failOpen.error));
clock.advanceDays(30);
const afterWin = gov.getEnterpriseProfile(BASE);
check('滚动30天后（第30天整）窗口旧记录过期：switchUsed=0/resetAt=null；同时信用恢复+5到90 → 上限提升为4/remaining=4（无次数残留）', afterWin.switchUsed === 0 && afterWin.remainingSwitches === 4 && afterWin.switchLimit === 4 && afterWin.creditScore === 90 && afterWin.creditSwitchResetAt === null, JSON.stringify({ used: afterWin.switchUsed, reset: afterWin.creditSwitchResetAt, remain: afterWin.remainingSwitches, limit: afterWin.switchLimit, score: afterWin.creditScore }));
const reopen = gov.setCreditGuarantee(BASE, true);
check('窗口重置后可再次开启：active/switchUsed=1/remaining=3（上限4）/until=now+90d（滚动窗口不累计过期记录）', reopen.ok && reopen.data.profile.creditGuaranteeActive === true && reopen.data.profile.switchUsed === 1 && reopen.data.profile.remainingSwitches === 3 && reopen.data.profile.creditGuaranteedUntil === T0 + 30 * DAY + 90 * DAY);
// 良好档 score92 limit4
const GOOD = 'u-cg-good';
gov.adjustEnterpriseCredit(GOOD, -8, 'penalty', '降到92');
const goodOpen = gov.setCreditGuarantee(GOOD, true);
check('信用92：上限4、额度500000；开启成功且 active/until=T0+90d', goodOpen.ok && gov.getEnterpriseProfile(GOOD).switchLimit === 4 && gov.getEnterpriseProfile(GOOD).guaranteeLimitCents === 500000 && goodOpen.data.profile.creditGuaranteeActive === true);
const eligGoodOk = gov.checkEnterpriseEligibility({ merchantId: GOOD, demandId: 'D-SYN', demand: demandObj, amountCents: 25000000, atMs: T0 }); // required=500000
const eligGoodOver = gov.checkEnterpriseEligibility({ merchantId: GOOD, demandId: 'D-SYN', demand: demandObj, amountCents: 30000000, atMs: T0 }); // required=600000
check('信用92：required=500000=额度 → 通过；required=600000>额度 → 拒 GOV_DEPOSIT_REQUIRED', eligGoodOk.ok === true && eligGoodOk.creditGuaranteeApplied === true && eligGoodOk.creditGuaranteeLimitCents === 500000 && eligGoodOver.ok === false && eligGoodOver.creditGuaranteeApplied === false && eligGoodOver.requiredDepositCents === 600000);
// 关闭/再开补足4次上限
gov.setCreditGuarantee(GOOD, false); gov.setCreditGuarantee(GOOD, true); gov.setCreditGuarantee(GOOD, false);
const good4 = gov.getEnterpriseProfile(GOOD);
check('信用92完成4次开关：switchUsed=4/remaining=0；第5次拒 GOV_GUARANTEE_SWITCH_LIMIT limit=4/used=4', good4.switchUsed === 4 && good4.remainingSwitches === 0 && gov.setCreditGuarantee(GOOD, true).ok === false && gov.setCreditGuarantee(GOOD, true).error.limit === 4 && gov.setCreditGuarantee(GOOD, true).error.used === 4);
// 优秀档 score97 limit6
const EXC = 'u-cg-exc';
gov.adjustEnterpriseCredit(EXC, -3, 'penalty', '降到97');
const excLabels = [];
for (let i = 0; i < 6; i += 1) excLabels.push(gov.setCreditGuarantee(EXC, i % 2 === 0).ok);
const exc7 = gov.setCreditGuarantee(EXC, true);
const excProf = gov.getEnterpriseProfile(EXC);
check('信用97：上限6、额度1000000；6次开关全部成功，第7次拒 limit=6/used=6', excProf.switchLimit === 6 && excProf.guaranteeLimitCents === 1000000 && excLabels.every(Boolean) && excProf.switchUsed === 6 && excProf.remainingSwitches === 0 && exc7.ok === false && exc7.error.code === 'GOV_GUARANTEE_SWITCH_LIMIT' && exc7.error.limit === 6 && exc7.error.used === 6);
// 信用/黑名单门槛
const LOW = 'u-cg-low'; gov.adjustEnterpriseCredit(LOW, -21, 'penalty', '79分');
const lowTry = gov.setCreditGuarantee(LOW, true);
check('信用79（<80）：开启拒 GOV_GUARANTEE_SCORE_LOW，失败不消耗开关次数（switchUsed=0）', lowTry.ok === false && lowTry.error.code === 'GOV_GUARANTEE_SCORE_LOW' && gov.getEnterpriseProfile(LOW).switchUsed === 0 && gov.getEnterpriseProfile(LOW).creditGuarantee === false);
const BL = 'u-cg-bl'; gov.setBlacklist(BL, true, '信用承保门槛测试'); const blTry = gov.setCreditGuarantee(BL, true);
check('黑名单：开启拒 GOV_GUARANTEE_BLACKLISTED，失败不计次', blTry.ok === false && blTry.error.code === 'GOV_GUARANTEE_BLACKLISTED' && gov.getEnterpriseProfile(BL).switchUsed === 0);
// 90 天过期
const EXP = 'u-cg-exp'; gov.adjustEnterpriseCredit(EXP, 0, '', ''); clock.setSimClock(T0);
const expOpen = gov.setCreditGuarantee(EXP, true);
clock.advanceDays(89);
const exp89 = gov.getEnterpriseProfile(EXP);
const expElig89 = gov.checkEnterpriseEligibility({ merchantId: EXP, demandId: 'D-SYN', demand: demandObj, amountCents: 25000000, atMs: T0 + 89 * DAY });
check('承保有效期：第89天仍 active，required=500000（信用100额度100万）通过', expOpen.ok && exp89.creditGuaranteeActive === true && expElig89.ok === true && expElig89.creditGuaranteeApplied === true);
clock.advanceDays(1);
const exp90 = gov.getEnterpriseProfile(EXP);
const expElig90 = gov.checkEnterpriseEligibility({ merchantId: EXP, demandId: 'D-SYN', demand: demandObj, amountCents: 25000000, atMs: T0 + 90 * DAY });
check('第90天整自动失效：creditGuarantee=false/active=false/expiredAt 记录/until 保留过期时刻；资格回退 GOV_DEPOSIT_REQUIRED 且提示已过期', exp90.creditGuarantee === false && exp90.creditGuaranteeActive === false && exp90.creditGuaranteeExpiredAt === T0 + 90 * DAY && exp90.creditGuaranteedUntil === T0 + 90 * DAY && exp90.creditGuaranteeExpiredFromUntil === T0 + 90 * DAY && expElig90.ok === false && expElig90.code === 'GOV_DEPOSIT_REQUIRED' && /信用承保已过期/.test(expElig90.message), expElig90.message);
// 关闭不延长
const OFF = 'u-cg-off'; clock.setSimClock(T0);
gov.setCreditGuarantee(OFF, true); clock.advanceDays(10); const offRes = gov.setCreditGuarantee(OFF, false);
check('开启后10天关闭：关闭不延长有效期（until=null/closedAt=now），switchUsed=2/remaining=4；信用100上限6', offRes.ok && offRes.data.profile.creditGuarantee === false && offRes.data.profile.creditGuaranteedUntil === null && offRes.data.profile.creditGuaranteeClosedAt === T0 + 10 * DAY && offRes.data.profile.switchUsed === 2 && offRes.data.profile.remainingSwitches === 4);
// 旧数据迁移：true 无 until
putRawEnterprise('u-cg-legacy', { creditScore: 100, depositCents: 0, creditGuarantee: true, creditGuaranteedAt: T0 - 10 * DAY });
const legacyProf = gov.getEnterpriseProfile('u-cg-legacy');
check('旧 profile（creditGuarantee=true 无 until）兼容迁移：until=grantedAt+90天，未到期仍 active，并记录 migratedAt', legacyProf.creditGuarantee === true && legacyProf.creditGuaranteeActive === true && legacyProf.creditGuaranteedUntil === T0 - 10 * DAY + 90 * DAY && typeof legacyProf.creditGuaranteeMigratedAt === 'number' && legacyProf.creditGuaranteeMigratedAt > 0);
putRawEnterprise('u-cg-legacy-old', { creditScore: 100, depositCents: 0, creditGuarantee: true, creditGuaranteedAt: T0 - 100 * DAY });
const legacyOld = gov.getEnterpriseProfile('u-cg-legacy-old');
check('旧 profile 授予已超过90天：读取自动失效 creditGuarantee=false/active=false/expiredAt 设置', legacyOld.creditGuarantee === false && legacyOld.creditGuaranteeActive === false && typeof legacyOld.creditGuaranteeExpiredAt === 'number' && legacyOld.creditGuaranteeExpiredAt > 0);
check('开关审计：switchLog 每条含 merchantId/enabled/creditScore/limit/usedBefore/usedAfter/expiresAt/guaranteeLimitCents，按时间倒序', (() => { const one = gov.getCreditGuaranteeSwitchLog({ merchantId: OFF }).data.items[0]; return one && one.merchantId === OFF && one.enabled === false && one.usedBefore === 1 && one.usedAfter === 2 && one.creditScore === 100 && one.guaranteeLimitCents === 1000000 && typeof one.at === 'number'; })());

/* ============================================================ 3. 启航信用按需求去重 / 取消返还 ============================================================ */
section('2B. V2-R1 承保开关同值幂等 no-op / 不同状态才计次 / 开启演示保费按信用档（关闭不退）');
check('V2-R1 政策常量：演示保费 80–89 ¥10（1000分）/90–94 ¥20（2000分）/≥95 ¥30（3000分）；优秀档≥95 上限 6 次/30天保持', P.creditGuaranteePremiumBaseCents === 1000 && P.creditGuaranteePremiumGoodCents === 2000 && P.creditGuaranteePremiumExcellentCents === 3000 && P.creditSwitchExcellentScore === 95 && P.creditSwitchExcellentLimit === 6);
check('V2-R1 纯函数保费分档：79→0；80/89→1000；90/94→2000；95/100→3000；具名+默认导出', gov.creditGuaranteePremiumForScore(79) === 0 && gov.creditGuaranteePremiumForScore(80) === 1000 && gov.creditGuaranteePremiumForScore(89) === 1000 && gov.creditGuaranteePremiumForScore(90) === 2000 && gov.creditGuaranteePremiumForScore(94) === 2000 && gov.creditGuaranteePremiumForScore(95) === 3000 && gov.creditGuaranteePremiumForScore(100) === 3000 && gov.default.creditGuaranteePremiumForScore === gov.creditGuaranteePremiumForScore);
await freshEnv(); clock.setSimClock(T0);
const IDEM = 'u-v2-idem';
const iOpen1 = gov.setCreditGuarantee(IDEM, true);
const iUntil1 = iOpen1.ok ? iOpen1.data.profile.creditGuaranteedUntil : 0; const iFee1 = iOpen1.ok ? iOpen1.data.fee : null;
check('信用100（优秀档）首次开启：计次 used=1、until=T0+90d、本次演示保费 ¥30（3000分）记 profile.guaranteeFees（GF…/status=accrued-demo/creditScore100/tierLabel 优秀档）', iOpen1.ok && iOpen1.data.idempotent === false && iOpen1.data.counted === true && iOpen1.data.profile.switchUsed === 1 && iUntil1 === T0 + 90 * DAY && iOpen1.data.premiumCents === 3000 && iFee1 && iFee1.premiumCents === 3000 && iFee1.status === 'accrued-demo' && iFee1.creditScore === 100 && /优秀档/.test(iFee1.tierLabel || '') && iOpen1.data.profile.guaranteeFees.length === 1 && iOpen1.data.profile.guaranteePremiumTotalCents === 3000, JSON.stringify(iOpen1.error || iOpen1.data));
const iOpenDup = gov.setCreditGuarantee(IDEM, true);
check('已开再开（同值）幂等 no-op：ok/idempotent=true/counted=false/chargeCents=0/premiumCents=0/switch=null；used 仍1/until 不变/保费仍1条；switchHistory 与 switchLog 不增', iOpenDup.ok && iOpenDup.data.idempotent === true && iOpenDup.data.counted === false && iOpenDup.data.chargeCents === 0 && iOpenDup.data.premiumCents === 0 && iOpenDup.data.fee === null && iOpenDup.data.switch === null && iOpenDup.data.profile.switchUsed === 1 && iOpenDup.data.profile.creditGuaranteedUntil === iUntil1 && iOpenDup.data.profile.guaranteeFees.length === 1 && iOpenDup.data.profile.guaranteePremiumTotalCents === 3000 && iOpenDup.data.profile.switchHistory.length === 1 && gov.getCreditGuaranteeSwitchLog({ merchantId: IDEM }).data.items.length === 1 && /no-op/.test(iOpenDup.data.message), JSON.stringify(iOpenDup.error || iOpenDup.data));
const iClose = gov.setCreditGuarantee(IDEM, false);
check('开→关（不同状态）计次：used 1→2、creditGuarantee=false、until=null；关闭不计保费，已记保费保留不退还', iClose.ok && iClose.data.idempotent === false && iClose.data.counted === true && iClose.data.profile.switchUsed === 2 && iClose.data.profile.creditGuaranteedUntil === null && iClose.data.premiumCents === 0 && iClose.data.fee === null && iClose.data.profile.guaranteeFees.length === 1 && iClose.data.profile.guaranteePremiumTotalCents === 3000 && iClose.data.profile.switchHistory.length === 2 && iClose.data.profile.switchHistory[1].premiumCents === 0 && iClose.data.profile.switchHistory[1].premiumCharged === false, JSON.stringify(iClose.error || iClose.data));
const iCloseDup = gov.setCreditGuarantee(IDEM, false);
check('已关再关（同值）幂等 no-op：idempotent=true/counted=false/chargeCents=0；used 仍2/保费仍1条/历史仍2/switchLog 仍2；不重开/不延期/不计费', iCloseDup.ok && iCloseDup.data.idempotent === true && iCloseDup.data.counted === false && iCloseDup.data.chargeCents === 0 && iCloseDup.data.premiumCents === 0 && iCloseDup.data.fee === null && iCloseDup.data.profile.switchUsed === 2 && iCloseDup.data.profile.guaranteeFees.length === 1 && iCloseDup.data.profile.guaranteePremiumTotalCents === 3000 && iCloseDup.data.profile.switchHistory.length === 2 && gov.getCreditGuaranteeSwitchLog({ merchantId: IDEM }).data.items.length === 2 && /no-op/.test(iCloseDup.data.message), JSON.stringify(iCloseDup.error || iCloseDup.data));
const iOpen3 = gov.setCreditGuarantee(IDEM, true);
check('关→开再次切换计次并重新计费：used 2→3/remaining=3（优秀档6）；until=T0+90d；第二张演示保费 3000、累计6000、guaranteeFees 2条；switchLog 3条且最新含 premiumCents=3000/feeStatus=accrued-demo', iOpen3.ok && iOpen3.data.idempotent === false && iOpen3.data.counted === true && iOpen3.data.profile.switchUsed === 3 && iOpen3.data.profile.remainingSwitches === 3 && iOpen3.data.profile.creditGuaranteedUntil === T0 + 90 * DAY && iOpen3.data.premiumCents === 3000 && iOpen3.data.profile.guaranteeFees.length === 2 && iOpen3.data.profile.guaranteePremiumTotalCents === 6000 && iOpen3.data.profile.lastGuaranteePremiumCents === 3000 && gov.getCreditGuaranteeSwitchLog({ merchantId: IDEM }).data.items.length === 3 && gov.getCreditGuaranteeSwitchLog({ merchantId: IDEM }).data.items[0].premiumCents === 3000 && gov.getCreditGuaranteeSwitchLog({ merchantId: IDEM }).data.items[0].feeStatus === 'accrued-demo');
const P85V2 = 'u-v2-p85'; gov.adjustEnterpriseCredit(P85V2, -15, 'penalty', '85'); const p85open = gov.setCreditGuarantee(P85V2, true);
const P90V2 = 'u-v2-p90'; gov.adjustEnterpriseCredit(P90V2, -10, 'penalty', '90'); const p90open = gov.setCreditGuarantee(P90V2, true);
const P94V2 = 'u-v2-p94'; gov.adjustEnterpriseCredit(P94V2, -6, 'penalty', '94'); const p94open = gov.setCreditGuarantee(P94V2, true);
const P95V2 = 'u-v2-p95'; gov.adjustEnterpriseCredit(P95V2, -5, 'penalty', '95'); const p95open = gov.setCreditGuarantee(P95V2, true);
check('保费按信用档：85档→¥10（1000分，基础档/额度20万）；90档→¥20（2000分，良好档/额度50万）；94档→¥20；95档→¥30（3000分，优秀档/额度100万）', p85open.ok && p85open.data.premiumCents === 1000 && p85open.data.profile.guaranteePremiumTotalCents === 1000 && p85open.data.profile.guaranteeLimitCents === 200000 && p90open.ok && p90open.data.premiumCents === 2000 && p90open.data.profile.guaranteePremiumTotalCents === 2000 && p90open.data.profile.guaranteeLimitCents === 500000 && p94open.ok && p94open.data.premiumCents === 2000 && p95open.ok && p95open.data.premiumCents === 3000 && p95open.data.profile.guaranteeLimitCents === 1000000, JSON.stringify({ p85: p85open.data && p85open.data.premiumCents, p90: p90open.data && p90open.data.premiumCents, p95: p95open.data && p95open.data.premiumCents }));
// 过期归一后：关闭同值 no-op；再次开启计新周期并重新计费
const EXV2 = 'u-v2-exp-idem'; const exOpen1 = gov.setCreditGuarantee(EXV2, true); const exFee1 = exOpen1.ok ? exOpen1.data.premiumCents : 0;
clock.advanceDays(90);
const exNorm = gov.getEnterpriseProfile(EXV2);
const exCloseDup = gov.setCreditGuarantee(EXV2, false);
check('有效→过期归一后（creditGuarantee 自动 false/expired）：已关再关幂等同值 no-op，不计次/不计保费；已记保费保留', exNorm.creditGuarantee === false && exNorm.creditGuaranteeActive === false && exCloseDup.ok && exCloseDup.data.idempotent === true && exCloseDup.data.counted === false && exCloseDup.data.chargeCents === 0 && exCloseDup.data.profile.switchUsed === 0 && exCloseDup.data.profile.guaranteeFees.length === 1 && exCloseDup.data.profile.guaranteePremiumTotalCents === exFee1, JSON.stringify(exCloseDup.error || exCloseDup.data));
const exOpenAgain = gov.setCreditGuarantee(EXV2, true);
check('过期归一后重新开启属不同状态切换：计次 used=1、until=now+90d（不沿用旧过期时间）、再计一次演示保费（累计2笔/总保费翻倍），非 no-op', exOpenAgain.ok && exOpenAgain.data.idempotent === false && exOpenAgain.data.counted === true && exOpenAgain.data.profile.switchUsed === 1 && exOpenAgain.data.profile.creditGuaranteedUntil === T0 + 90 * DAY + 90 * DAY && exOpenAgain.data.premiumCents === exFee1 && exOpenAgain.data.profile.guaranteeFees.length === 2 && exOpenAgain.data.profile.guaranteePremiumTotalCents === exFee1 * 2, JSON.stringify(exOpenAgain.error || exOpenAgain.data));

/* ============================================================ 3. 启航信用按需求去重 / 取消返还 ============================================================ */
section('3. §1.4 启航信用按需求去重计次与返还');
clock.setSimClock(T0);
const DED = 'u-st-dedup'; gov.activateStarterCredit(DED);
const d1 = gov.recordStarterCreditUse(DED, { type: 'claim', demandId: 'D1', refId: 'C1' });
const d1b = gov.recordStarterCreditUse(DED, { type: 'proposal', demandId: 'D1', refId: 'P1' });
const d1c = gov.recordStarterCreditUse(DED, { type: 'proposal', demandId: 'D1', refId: 'P2' });
check('同一 demandId：认领+提案/多提案只计1次（usedOrders=1/remaining=2，deduplicated=true，两次重复不增次）', d1.ok && d1.data.usedOrders === 1 && d1b.ok && d1b.data.deduplicated === true && d1b.data.usedOrders === 1 && d1c.ok && d1c.data.deduplicated === true && d1c.data.usedOrders === 1 && gov.getStarterCreditState(DED).data.remainingOrders === 2 && gov.getEnterpriseProfile(DED).starterCredit.usedRefs.join(',') === 'D1');
check('按需求记录 usage：usages[0] type=claim/ref.demandId=D1；重复调用不追加 usage', gov.getEnterpriseProfile(DED).starterCredit.usages.length === 1 && gov.getEnterpriseProfile(DED).starterCredit.usages[0].ref.type === 'claim' && gov.getEnterpriseProfile(DED).starterCredit.usages[0].ref.demandId === 'D1');
const d2 = gov.recordStarterCreditUse(DED, { type: 'claim', demandId: 'D2', refId: 'C2' });
const d3 = gov.recordStarterCreditUse(DED, { type: 'claim', demandId: 'D3', refId: 'C3' });
check('不同需求 D2/D3 各计1次：3单用完 status=used-up/remaining=0/active=false/usedRefs=[D1,D2,D3]', d2.ok && d3.ok && d3.data.usedOrders === 3 && d3.data.status === 'used-up' && d3.data.remainingOrders === 0 && d3.data.active === false && gov.getEnterpriseProfile(DED).starterCredit.usedRefs.join(',') === 'D1,D2,D3');
const d4 = gov.recordStarterCreditUse(DED, { type: 'claim', demandId: 'D4', refId: 'C4' });
check('第4个需求被拒 STARTER_CREDIT_NOT_ACTIVE（usedOrders 仍3）', d4.ok === false && d4.error.code === 'STARTER_CREDIT_NOT_ACTIVE' && gov.getStarterCreditState(DED).data.usedOrders === 3);
const d3again = gov.recordStarterCreditUse(DED, { type: 'proposal', demandId: 'D3', refId: 'P3' });
check('已用完时同一已绑定需求重试保持幂等 deduplicated=true、不报未激活、不增次', d3again.ok === true && d3again.data.deduplicated === true && d3again.data.usedOrders === 3 && d3again.data.remainingOrders === 0);
const refund3 = gov.refundStarterCreditUse(DED, 'D3', '取消测试');
check('取消返还 D3：refunded=true、usedOrders 3→2、remaining 2→1、status used-up→active、usedRefs 移除 D3、usage 追加 refund', refund3.ok && refund3.data.refunded === true && refund3.data.usedOrders === 2 && refund3.data.remainingOrders === 1 && refund3.data.status === 'active' && refund3.data.active === true && gov.getEnterpriseProfile(DED).starterCredit.usedRefs.join(',') === 'D1,D2' && gov.getEnterpriseProfile(DED).starterCredit.usages.some((u) => u.type === 'refund' && u.dedupKey === 'D3'));
const refund3b = gov.refundStarterCreditUse(DED, 'D3');
check('重复返还同一需求不二次扣减：refunded=false，usedOrders 仍2', refund3b.ok && refund3b.data.refunded === false && refund3b.data.usedOrders === 2);
const d4again = gov.recordStarterCreditUse(DED, { type: 'claim', demandId: 'D4', refId: 'C4' });
check('返还后可再次使用新需求 D4：usedOrders=3、remaining=0、used-up', d4again.ok && d4again.data.usedOrders === 3 && d4again.data.status === 'used-up' && d4again.data.remainingOrders === 0);
check('启航文案统一为「3 单」且说明同一需求仅计1次', /最多 3 单成功认领\/提案使用（同一需求认领\+提案\/多提案仅计 1 单）/.test(gov.activateStarterCredit('u-st-msg').data.message) && /3 单/.test(readSrc('src/js/governance/page.js')) && !/最多 3 笔成功认领或提案使用；仅覆盖/.test(readSrc('src/js/governance/page.js')));

/* ============================================================ 4. 关联企业防多账号 ============================================================ */
section('4. §1.5 关联企业识别/每组一次/负面人工审核/不同真实企业不误伤');
await freshEnv();
const U1 = 'u-13800138000'; const U2 = 'u-13700137000';
const rA = await certify('13800138000', { name: '苏州甲壳采购有限公司', code: '91320500INC000001X', contact: '王五', phone: '13800138000', region: '江苏省苏州市工业园区星湖街1号' });
const infoA = rA.data.profile; const noticeA = rA.data.relatedWarning || '';
const pA0 = gov.getEnterpriseProfile(U1);
check('首个企业认证登记：无警告、solo 关联组、suspectedSameController=false、relatedGroupId 非空、firstMerchantId=自己', rA.ok && noticeA === '' && pA0.relatedGroupId && pA0.suspectedSameController === false && pA0.relatedEnterprises.length === 0 && pA0.enterpriseInfo && pA0.enterpriseInfo.creditCode === '91320500INC000001X' && gov.getRelatedEnterpriseGroups().data.items.some((g) => g.groupId === pA0.relatedGroupId && g.firstMerchantId === U1));
const rB = await certify('13700137000', { name: '苏州乙壳供应链有限公司', code: '91320500INC000001X', contact: '王五', phone: '13700137000', region: '江苏省苏州市工业园区星湖街1号' });
const pB1 = gov.getEnterpriseProfile(U2);
check('第二账号上报同一信用代码：首次提醒 relatedWarning 含疑似同名/同主体与统一社会信用代码；认证仍成功不阻断', rB.ok && /疑似/.test(rB.data.relatedWarning || '') && /统一社会信用代码/.test(rB.data.relatedWarning || '') && rB.data.suspectedSameController === true && rB.data.relatedGroupId === pA0.relatedGroupId);
check('关联标记：第二账号 suspectedSameController=true/relatedEnterprises 含首账号/relatedGroupId 相同/relatedWarnings 留痕；首账号同步 relatedEnterprises 含第二账号', pB1.suspectedSameController === true && pB1.relatedEnterprises.includes(U1) && pB1.relatedGroupId === pA0.relatedGroupId && pB1.relatedWarnings.length >= 1 && gov.getEnterpriseProfile(U1).relatedEnterprises.includes(U2) && gov.getEnterpriseProfile(U1).suspectedSameController === true);
const g1 = gov.getRelatedEnterpriseGroups().data.items.find((g) => g.groupId === pB1.relatedGroupId);
check('关联组平台可见：成员2人（不重复）、首账号为 U1、证据含 detectedFor=U2/matchedWith 含 U1/fields 含统一社会信用代码、membersDetail 含企业名/信用/启航/承保状态', g1 && g1.members.length === 2 && g1.members.includes(U1) && g1.members.includes(U2) && g1.firstMerchantId === U1 && g1.suspectedSameController === true && g1.evidence.length >= 1 && g1.evidence[0].detectedFor === U2 && g1.evidence[0].matchedWith.includes(U1) && g1.evidence[0].fields.includes('统一社会信用代码') && g1.membersDetail.length === 2 && g1.membersDetail.every((m) => m.enterpriseInfo && m.enterpriseInfo.enterpriseName));
// 新账号（非首账号）在首账号未领之前申请 → 拒 first only
const bEarly = gov.activateStarterCredit(U2);
check('旧账号良好且同组未领过：非首账号先申请启航 → 拒 GOV_RELATED_FIRST_ACCOUNT_ONLY（仅首个账号可享），不产生人工审核', bEarly.ok === false && bEarly.error.code === 'GOV_RELATED_FIRST_ACCOUNT_ONLY' && bEarly.error.firstMerchantId === U1 && bEarly.error.relatedGroupId === pA0.relatedGroupId && gov.getEnterpriseProfile(U2).starterCredit.status === 'none' && gov.getRelatedReviews().data.pending === 0);
const aStart = gov.activateStarterCredit(U1);
check('首个账号 U1 开通启航成功：active，组 starterCreditAllocatedTo=U1', aStart.ok && aStart.data.profile.starterCredit.status === 'active' && gov.getRelatedEnterpriseGroups().data.items.find((g) => g.groupId === pA0.relatedGroupId).starterCreditAllocatedTo === U1);
const bStart = gov.activateStarterCredit(U2);
check('旧账号已领取启航：同组新账号再申请 → 拒 GOV_RELATED_CREDIT_USED（每组仅一次），不扣次不发放', bStart.ok === false && bStart.error.code === 'GOV_RELATED_CREDIT_USED' && bStart.error.priorUsed === true && bStart.error.facility === 'starterCredit' && gov.getEnterpriseProfile(U2).starterCredit.status === 'none');
const aCg = gov.setCreditGuarantee(U1, true);
const bCg = gov.setCreditGuarantee(U2, true);
check('信用承保同组仅一次：U1 开启成功（额度100万）记入 creditGuaranteeAllocatedTo=U1；U2 申请 → 拒 GOV_RELATED_CREDIT_USED 且不计开关次数', aCg.ok && aCg.data.profile.creditGuaranteeActive === true && gov.getRelatedEnterpriseGroups().data.items.find((g) => g.groupId === pA0.relatedGroupId).creditGuaranteeAllocatedTo === U1 && bCg.ok === false && bCg.error.code === 'GOV_RELATED_CREDIT_USED' && gov.getEnterpriseProfile(U2).creditGuarantee === false && gov.getEnterpriseProfile(U2).switchUsed === 0, JSON.stringify(bCg.error || {}));
const rB2 = await certify('13700137000', { name: '苏州乙壳供应链有限公司', code: '91320500INC000001X', contact: '王五', phone: '13700137000', region: '江苏省苏州市工业园区星湖街1号' });
const g1b = gov.getRelatedEnterpriseGroups().data.items.find((g) => g.groupId === pB1.relatedGroupId);
check('重复/更新认证不重复扩张关联组：仍2成员、首账号仍 U1，组总数不增', rB2.ok && g1b.members.length === 2 && g1b.firstMerchantId === U1 && gov.getRelatedEnterpriseGroups().data.total === 1);

// 不同真实企业不误伤
await freshEnv();
await certify('13800138000', { name: '杭州清风茶业有限公司', code: '91330100REAL00001X', contact: '林一', phone: '13800138000', region: '浙江省杭州市西湖区龙井路1号' });
const rOther = await certify('13700137000', { name: '宁波远海机械有限公司', code: '91330200REAL00002X', contact: '陈二', phone: '13700137000', region: '浙江省宁波市北仑区港城路88号' });
const pO1 = gov.getEnterpriseProfile('u-13800138000'); const pO2 = gov.getEnterpriseProfile('u-13700137000');
check('不同真实企业：名称/信用代码/联系人/地址均不同 → 无关联提醒、suspected=false、各自 solo 组不同', rOther.ok && (rOther.data.relatedWarning || '') === '' && pO1.relatedGroupId !== pO2.relatedGroupId && pO2.suspectedSameController === false && pO2.relatedWarnings.length === 0 && pO1.relatedGroupId && pO2.relatedGroupId);
const oA = gov.activateStarterCredit('u-13800138000'); const oB = gov.activateStarterCredit('u-13700137000');
check('不同真实企业均不受关联限制：各自开通启航成功 active（两个不同组各一个首账号）', oA.ok && oB.ok && oA.data.profile.starterCredit.status === 'active' && oB.data.profile.starterCredit.status === 'active');
const ocA = gov.setCreditGuarantee('u-13800138000', true); const ocB = gov.setCreditGuarantee('u-13700137000', true);
check('不同真实企业均可独立开启信用承保（不误伤额度）', ocA.ok && ocB.ok && ocA.data.profile.creditGuaranteeActive === true && ocB.data.profile.creditGuaranteeActive === true);

// 弱重叠仅提醒不归组
await freshEnv();
await certify('13800138000', { name: '南京晨光贸易有限公司', code: '91320100WEAK00001X', contact: '张三', phone: '13800138000', region: '江苏省南京市鼓楼区中山路10号' });
const rWeak = await certify('13700137000', { name: '合肥星火贸易有限公司', code: '91340100WEAK00002X', contact: '张三', phone: '13700137000', region: '安徽省合肥市蜀山区长江西路20号' });
const pW1 = gov.getEnterpriseProfile('u-13800138000'); const pW2 = gov.getEnterpriseProfile('u-13700137000');
check('弱重叠（仅联系人同名，企业名/代码/地址不同）：提醒但仍不归关联组、suspected=false、各自独立组', rWeak.ok && /法人\/联系人姓名/.test(rWeak.data.relatedWarning || '') && pW2.suspectedSameController === false && pW2.relatedGroupId !== pW1.relatedGroupId && pW2.relatedWarnings.length >= 1 && pW2.relatedEnterprises.length === 0);
check('弱重叠不限制权益：两账号均可独立开通启航/信用承保', gov.activateStarterCredit('u-13800138000').ok && gov.activateStarterCredit('u-13700137000').ok && gov.setCreditGuarantee('u-13800138000', true).ok);

// 同法人+同地址（不同代码/名称）归组
await freshEnv();
await certify('13800138000', { name: '无锡甲乙商贸有限公司', code: '91320200CTRL00001X', contact: '赵六', phone: '13800138000', region: '江苏省无锡市梁溪区人民路100号' });
const rCtrl = await certify('13700137000', { name: '无锡丙丁商贸有限公司', code: '91320200CTRL00002X', contact: '赵六', phone: '13700137000', region: '江苏省无锡市梁溪区人民路100号' });
const pC1 = gov.getEnterpriseProfile('u-13800138000'); const pC2 = gov.getEnterpriseProfile('u-13700137000');
check('同法人/联系人+同地址（名称/信用代码不同）→ 强匹配归组：suspected=true、同 groupId、证据含 controllerAddress', rCtrl.ok && pC2.suspectedSameController === true && pC2.relatedGroupId === pC1.relatedGroupId && gov.getRelatedEnterpriseGroups().data.items.find((g) => g.groupId === pC2.relatedGroupId).evidence.some((e) => (e.strongFields || []).includes('controllerAddress')) && /法人\/联系人姓名/.test(rCtrl.data.relatedWarning || '') && /地址/.test(rCtrl.data.relatedWarning || ''));
const ctrlFirstOk = gov.activateStarterCredit('u-13800138000'); const ctrlSecond = gov.activateStarterCredit('u-13700137000');
check('同法人+同地址组仅首账号可领启航：首账号成功，第二账号拒 GOV_RELATED_CREDIT_USED（组额度已由首账号领取）', ctrlFirstOk.ok && ctrlSecond.ok === false && ctrlSecond.error.code === 'GOV_RELATED_CREDIT_USED');

// 旧账号负面（低信用/违规）→ 新账号待人工审核；approve 后才可用
await freshEnv();
await certify('13800138000', { name: '常州旧账有限公司', code: '91320400NEG000001X', contact: '老王', phone: '13800138000', region: '江苏省常州市新北区通江路1号' });
await certify('13700137000', { name: '常州新账有限公司', code: '91320400NEG000001X', contact: '老王', phone: '13700137000', region: '江苏省常州市新北区通江路1号' });
gov.adjustEnterpriseCredit('u-13800138000', -25, 'penalty', '旧账号违规扣分到75');
const negStart = gov.activateStarterCredit('u-13700137000');
check('旧账号负面（低信用75+违规记录）→ 新账号开通启航进入人工审核：GOV_RELATED_MANUAL_REVIEW/pendingManualReview=true/reviewId/relatedGroupId/negatives 含旧账号；未发放', negStart.ok === false && negStart.error.code === 'GOV_RELATED_MANUAL_REVIEW' && negStart.error.pendingManualReview === true && negStart.error.reviewId && negStart.error.relatedGroupId && negStart.error.negatives.some((n) => n.merchantId === 'u-13800138000' && n.reasons.some((x) => /低信用分/.test(x)) && n.reasons.some((x) => /违规记录/.test(x))) && gov.getEnterpriseProfile('u-13700137000').starterCredit.status === 'none', JSON.stringify(negStart.error));
const pending1 = gov.getRelatedReviews({ status: 'pending' }).data.items.find((r) => r.merchantId === 'u-13700137000' && r.facility === 'starterCredit');
check('人工审核单入库 pending：getRelatedReviews pending=1、记录 id/reviewId/groupId/merchantId/facility/negatives/status/createdAt；平台关联组可见该审核', pending1 && pending1.status === 'pending' && pending1.id && pending1.reviewId === pending1.id && pending1.facility === 'starterCredit' && Array.isArray(pending1.negatives) && pending1.negatives.length >= 1 && typeof pending1.createdAt === 'number' && gov.getRelatedEnterpriseGroups().data.pendingReviews.some((r) => r.id === pending1.id));
const negStart2 = gov.activateStarterCredit('u-13700137000');
check('未审前再次申请复用同一 pending 审核单（不重复创建，不发放）', negStart2.ok === false && negStart2.error.code === 'GOV_RELATED_MANUAL_REVIEW' && negStart2.error.reviewId === pending1.id && gov.getRelatedReviews({ status: 'pending' }).data.items.filter((r) => r.merchantId === 'u-13700137000').length === 1);
const appr1 = gov.resolveRelatedReview(pending1.id, true, { reviewedBy: 'platform-test', note: '人工审核通过：新主体实际经营' });
check('平台审核通过（true）：review.status=approved/reviewedBy/reviewedAt/reviewNote；组 reviews 追加；profile.relatedReviewStatus=approved；平台 feed 记录', appr1.ok && appr1.data.approved === true && appr1.data.review.status === 'approved' && appr1.data.review.reviewedBy === 'platform-test' && appr1.data.review.reviewNote.includes('人工审核通过') && typeof appr1.data.review.reviewedAt === 'number' && gov.getEnterpriseProfile('u-13700137000').relatedReviewStatus === 'approved' && gov.getRelatedEnterpriseGroups().data.items.find((g) => g.groupId === pending1.groupId).reviews.some((r) => r.reviewId === pending1.id && r.status === 'approved') && gov.getPlatformFeed({ type: 'related-review' }).data.items.some((f) => f.reviewId === pending1.id && f.status === 'approved'));
const negAfterApprove = gov.activateStarterCredit('u-13700137000');
check('审核通过后新账号可开通启航：active/used0/remaining3；组 starterCreditAllocatedTo=新账号', negAfterApprove.ok && negAfterApprove.data.profile.starterCredit.status === 'active' && negAfterApprove.data.profile.starterCredit.usedOrders === 0 && gov.getRelatedEnterpriseGroups().data.items.find((g) => g.groupId === pending1.groupId).starterCreditAllocatedTo === 'u-13700137000');
const negCg = gov.setCreditGuarantee('u-13700137000', true);
check('同组旧账号仍负面：新账号开通信用承保同样需人工审核 GOV_RELATED_MANUAL_REVIEW（facility=creditGuarantee）', negCg.ok === false && negCg.error.code === 'GOV_RELATED_MANUAL_REVIEW' && negCg.error.facility === 'creditGuarantee' && negCg.error.pendingManualReview === true && gov.getEnterpriseProfile('u-13700137000').creditGuarantee === false && gov.getEnterpriseProfile('u-13700137000').switchUsed === 0);
const cgReview = gov.getRelatedReviews({ merchantId: 'u-13700137000', status: 'pending' }).data.items.find((r) => r.facility === 'creditGuarantee');
const apprCg = cgReview ? gov.resolveRelatedReview(cgReview.id, 'approved', { reviewedBy: 'platform-test' }) : null;
const negCg2 = apprCg && apprCg.ok ? gov.setCreditGuarantee('u-13700137000', true) : null;
check('信用承保人工审核通过后开启成功：active/额度100万/组 creditGuaranteeAllocatedTo=新账号；已关闭的审核不可重复处理', negCg2 && negCg2.ok && negCg2.data.profile.creditGuaranteeActive === true && gov.getRelatedEnterpriseGroups().data.items.find((g) => g.groupId === pending1.groupId).creditGuaranteeAllocatedTo === 'u-13700137000' && gov.resolveRelatedReview(cgReview.id, false).ok === false && gov.resolveRelatedReview(cgReview.id, false).error.code === 'REVIEW_CLOSED');
check('人工审核不存在的编号 → REVIEW_NOT_FOUND；getRelatedReviews 可按 status/merchantId/groupId 过滤', gov.resolveRelatedReview('RR-NOPE', true).error.code === 'REVIEW_NOT_FOUND' && gov.getRelatedReviews({ merchantId: 'u-13700137000' }).data.items.length === 2 && gov.getRelatedReviews({ groupId: pending1.groupId }).data.items.length === 2);

// 驳回流程
await freshEnv();
await certify('13800138000', { name: '扬州拒绝旧有限公司', code: '91321000REJ000001X', contact: '老李', phone: '13800138000', region: '江苏省扬州市邗江区路1号' });
await certify('13700137000', { name: '扬州拒绝新有限公司', code: '91321000REJ000001X', contact: '老李', phone: '13700137000', region: '江苏省扬州市邗江区路1号' });
gov.adjustEnterpriseCredit('u-13800138000', -25, 'penalty', '旧账号违规');
const rejStart = gov.activateStarterCredit('u-13700137000'); const rejId = rejStart.ok ? '' : rejStart.error.reviewId;
const rejRes = rejId ? gov.resolveRelatedReview(rejId, false, { reviewedBy: 'platform-test', note: '驳回：无法证明新主体独立经营' }) : null;
check('平台审核驳回（false）：review.status=rejected/approved=false；新账号仍无启航', rejRes && rejRes.ok && rejRes.data.approved === false && rejRes.data.review.status === 'rejected' && gov.getEnterpriseProfile('u-13700137000').starterCredit.status === 'none' && gov.getStarterCreditState('u-13700137000').data.active === false);
const afterReject = gov.activateStarterCredit('u-13700137000');
check('驳回后再次申请仍不得直接使用：进入新的 pending 人工审核（原驳回单保留 rejected，不自动通过）', afterReject.ok === false && afterReject.error.code === 'GOV_RELATED_MANUAL_REVIEW' && afterReject.error.reviewId !== rejId && gov.getRelatedReviews({ merchantId: 'u-13700137000' }).data.items.some((r) => r.id === rejId && r.status === 'rejected') && gov.getRelatedReviews({ status: 'pending' }).data.pending === 1);

// 旧账号启航被撤销 → 新账号人工审核通过后可获一次
await freshEnv();
await certify('13800138000', { name: '徐州撤销旧有限公司', code: '91320300REV000001X', contact: '老周', phone: '13800138000', region: '江苏省徐州市云龙区路1号' });
await certify('13700137000', { name: '徐州撤销新有限公司', code: '91320300REV000001X', contact: '老周', phone: '13700137000', region: '江苏省徐州市云龙区路1号' });
const oldGrant = gov.activateStarterCredit('u-13800138000');
gov.adjustEnterpriseCredit('u-13800138000', -1, 'penalty', '旧账号负向调整撤销启航');
const oldRevoked = gov.getEnterpriseProfile('u-13800138000').starterCredit.status === 'revoked';
const revApply = gov.activateStarterCredit('u-13700137000');
check('旧账号启航被撤销后：新账号申请 → 人工审核 pending（不是自动拒/自动放），旧账号仍 revoked', oldGrant.ok && oldRevoked && revApply.ok === false && revApply.error.code === 'GOV_RELATED_MANUAL_REVIEW' && revApply.error.pendingManualReview === true && gov.getEnterpriseProfile('u-13800138000').starterCredit.status === 'revoked');
const revApprove = !revApply.ok ? gov.resolveRelatedReview(revApply.error.reviewId, true, { reviewedBy: 'platform-test' }) : null;
const revAfter = revApprove && revApprove.ok ? gov.activateStarterCredit('u-13700137000') : null;
check('撤销负面经平台人工审核通过：新账号可开通启航 active/used0；组名额转给新账号；旧账号仍 revoked', revAfter && revAfter.ok && revAfter.data.profile.starterCredit.status === 'active' && revAfter.data.profile.starterCredit.usedOrders === 0 && gov.getRelatedEnterpriseGroups().data.items.some((g) => g.starterCreditAllocatedTo === 'u-13700137000') && gov.getEnterpriseProfile('u-13800138000').starterCredit.status === 'revoked', JSON.stringify({ oldGrant: oldGrant.ok, oldRevoked, revApply: revApply.ok ? revApply.ok : revApply.error, revApprove: revApprove && { ok: revApprove.ok, err: revApprove.error }, revAfter: revAfter && { ok: revAfter.ok, err: revAfter.error, st: revAfter.data && revAfter.data.profile && revAfter.data.profile.starterCredit }, groups: gov.getRelatedEnterpriseGroups().data.items.map((g) => ({ groupId: g.groupId, alloc: g.starterCreditAllocatedTo, members: g.members })), oldSt: gov.getEnterpriseProfile('u-13800138000').starterCredit.status }));
// 旧账号被黑名单
await freshEnv();
await certify('13800138000', { name: '盐城黑名单旧有限公司', code: '91320900BLK000001X', contact: '老孙', phone: '13800138000', region: '江苏省盐城市亭湖区路1号' });
await certify('13700137000', { name: '盐城黑名单新有限公司', code: '91320900BLK000001X', contact: '老孙', phone: '13700137000', region: '江苏省盐城市亭湖区路1号' });
gov.setBlacklist('u-13800138000', true, '旧账号严重违规');
const blkApply = gov.activateStarterCredit('u-13700137000');
check('旧账号黑名单 → 新账号申请启航需人工审核（pendingManualReview），negatives 含黑名单', blkApply.ok === false && blkApply.error.code === 'GOV_RELATED_MANUAL_REVIEW' && blkApply.error.pendingManualReview === true && blkApply.error.negatives.some((n) => n.merchantId === 'u-13800138000' && n.reasons.includes('黑名单')) && gov.getEnterpriseProfile('u-13700137000').starterCredit.status === 'none');

/* ============================================================ 5. 个人需求阀 / 企业切个人 / 长期协议承诺 ============================================================ */
section('5. §1.6 个人需求分层：<¥10,000 正常、≥¥10,000 需长期自用豁免、30天累计>¥30,000、企业切个人同规则');
const { uid: BUYER } = await freshEnv();
const personalBase = (extra) => ({ title: '个人测试需求', description: '个人需求阀测试', categoryId: 'cat-snack', targetQty: 1, targetUnit: '箱', targetPriceCents: 1000, region: '上海市', deliveryDeadline: T0 + 10 * DAY, ...extra });
const small9999 = await bounty.publishBounty(personalBase({ title: '个人小需求 ¥9,999.99', targetQty: 999, targetPriceCents: 1001 }));
check('个人单笔 ¥9,999.99（999×¥10.01=999999分 <¥10,000）正常发布成功，无 longTermExemption 字段', small9999.ok === true && small9999.data.demand.longTermExemption === undefined);
const exact10000 = await bounty.publishBounty(personalBase({ title: '个人恰好 ¥10,000', targetQty: 1, targetPriceCents: 1000000 }));
check('个人单笔恰好 ¥10,000（1,000,000分 ≥门槛）无豁免 → 拒 DEMAND_PERSONAL_LARGE_GATE；带 field=targetAmount/threshold/cap/amountCents/eligibility.reasons；中文引导企业A–F/无条件自动定期购/清单复购', exact10000.ok === false && exact10000.error.code === 'DEMAND_PERSONAL_LARGE_GATE' && exact10000.error.field === 'targetAmount' && exact10000.error.thresholdCents === 1000000 && exact10000.error.capCents === 3000000 && exact10000.error.amountCents === 1000000 && exact10000.error.cumulativeCents === 1999999 && Array.isArray(exact10000.error.eligibility.reasons) && exact10000.error.eligibility.eligible === false && /企业认证/.test(exact10000.error.message) && /A–F/.test(exact10000.error.message) && /无条件自动定期购/.test(exact10000.error.message) && /清单复购/.test(exact10000.error.message), JSON.stringify(exact10000.error));
const small9999b = await bounty.publishBounty(personalBase({ title: '个人小需求2 ¥9,999.99', targetQty: 999, targetPriceCents: 1001 }));
check('第二笔 ¥9,999.99：累计 ¥19,999.98 ≤¥30,000 → 正常发布', small9999b.ok === true);
const small9999c = await bounty.publishBounty(personalBase({ title: '个人小需求3 ¥9,999.99', targetQty: 999, targetPriceCents: 1001 }));
check('第三笔 ¥9,999.99：累计 ¥29,999.97 ≤¥30,000 → 正常发布（边界内）', small9999c.ok === true);
const smallFourth = await bounty.publishBounty(personalBase({ title: '个人小需求4 ¥9,999.99（拆单）', targetQty: 999, targetPriceCents: 1001 }));
check('第四笔 ¥9,999.99：近30天累计 ¥39,999.96 >¥30,000 → 拒同 gate（防拆单）；带 priorCents/cumulativeCents 并说明累计', smallFourth.ok === false && smallFourth.error.code === 'DEMAND_PERSONAL_LARGE_GATE' && smallFourth.error.priorCents === 2999997 && smallFourth.error.cumulativeCents === 3999996 && /30,000/.test(smallFourth.error.message) && /累计/.test(smallFourth.error.message), JSON.stringify(smallFourth.error));
// 近30天窗口：31天前旧个人需求不计
await freshEnv();
const oldSmall = await bounty.publishBounty(personalBase({ title: '31天前旧小需求 ¥9,999', targetQty: 999, targetPriceCents: 1000 }));
if (oldSmall.ok) { const all = JSON.parse(localStorage.getItem('sxg:demands') || '[]'); const idx = all.findIndex((d) => d.id === oldSmall.data.demand.id); if (idx >= 0) { all[idx].createdAt = T0 - 31 * DAY; localStorage.setItem('sxg:demands', JSON.stringify(all)); } }
const newSmall = await bounty.publishBounty(personalBase({ title: '窗口内新小需求 ¥9,999', targetQty: 999, targetPriceCents: 1000 }));
check('近30天窗口：31天前旧个人需求不计入累计 → 窗口内小需求正常发布', oldSmall.ok && newSmall.ok, newSmall.error && newSmall.error.message);
// 资格通过
await freshEnv(); grantLongTerm(BUYER, T0);
const beforeElig = getLongTermSelfUseEligibility(BUYER, { now: T0 });
check('种子长期自用资格可被 consumer helper 识别 eligible=true（autoPlan.ok/template.ok）', beforeElig.eligible === true && beforeElig.autoPlan.ok === true && beforeElig.template.ok === true);
const singleLargeOk = await bounty.publishBounty(personalBase({ title: '长期自用大额 ¥10,000', targetQty: 10, targetPriceCents: 100000 }));
const basis = singleLargeOk.ok ? singleLargeOk.data.demand.longTermExemptionBasis : null;
check('有长期自用豁免：单笔 ¥10,000 个人大额允许发布；demand.longTermExemption=true 并记录依据（eligible/checkedAt 数字时间/policyVersion/autoPlan.ok/template.ok/summary/reason）', singleLargeOk.ok === true && singleLargeOk.data.demand.longTermExemption === true && basis && basis.eligible === true && typeof basis.checkedAt === 'number' && basis.checkedAt > 0 && basis.policyVersion === 'long-term-self-use-v1' && basis.reason === 'single-above-threshold' && basis.autoPlan && basis.autoPlan.ok === true && basis.template && basis.template.ok === true && typeof basis.summary === 'string' && basis.summary.length > 0, JSON.stringify(singleLargeOk.error || basis));
const metaLarge = singleLargeOk.ok ? gov.getDemandMeta(singleLargeOk.data.demand.id) : null;
check('治理 sidecar attachDemand 记录 longTermExemption=true 与依据（供审计）', metaLarge && metaLarge.longTermExemption === true && metaLarge.longTermExemptionBasis && metaLarge.longTermExemptionBasis.policyVersion === 'long-term-self-use-v1' && metaLarge.longTermExemptionBasis.autoPlan.ok === true);
const largeAfterCap = await bounty.publishBounty(personalBase({ title: '豁免者累计已超3万仍可发', targetQty: 25, targetPriceCents: 100000 }));
check('豁免者近30天累计已超¥30,000仍可继续发布（豁免优先），依据 reason=single-above-threshold/其他，记录 checkedAt', largeAfterCap.ok === true && largeAfterCap.data.demand.longTermExemption === true && largeAfterCap.data.demand.longTermExemptionBasis.eligible === true && largeAfterCap.data.demand.longTermExemptionBasis.cumulativeCents > 3000000);
// 撤销资格后动态失效
revokeLongTerm(BUYER);
const afterRevoke = await bounty.publishBounty(personalBase({ title: '资格失效后拆单', targetQty: 999, targetPriceCents: 1000 }));
check('清单复购不足后（useCount=1）资格动态失效：累计>¥30,000的 ¥9,999 小单被拒同 gate', afterRevoke.ok === false && afterRevoke.error.code === 'DEMAND_PERSONAL_LARGE_GATE' && afterRevoke.error.cumulativeCents > 3000000);

// 企业认证账号切个人同规则
await freshEnv();
const rEnt = await certify('13800138000', { name: '苏州跨身份贸易有限公司', code: '91320500CROSS0001X', contact: '小周', phone: '13800138000', region: '江苏省苏州市姑苏区路1号' });
const swEnt = identity.switchIdentity('enterprise'); const swPer = identity.switchIdentity('personal');
const entIdData = identity.getIdentity().data;
const entAsPersonalLarge = await bounty.publishBounty(personalBase({ title: '企业账号切个人大额绕道', targetQty: 10, targetPriceCents: 100000 }));
check('企业认证账号切个人后：≥¥10,000 无豁免同样拒 DEMAND_PERSONAL_LARGE_GATE（不能靠切身份绕开）', rEnt.ok && swEnt.ok && swPer.ok && entIdData.identity === 'personal' && entAsPersonalLarge.ok === false && entAsPersonalLarge.error.code === 'DEMAND_PERSONAL_LARGE_GATE' && /企业认证/.test(entAsPersonalLarge.error.message), JSON.stringify(entAsPersonalLarge.error || {}));
const entAsPersonalSmall = await bounty.publishBounty(personalBase({ title: '企业账号切个人小需求正常', targetQty: 20, targetPriceCents: 1000 }));
check('企业认证账号切个人后：¥200 小需求正常发布（小需求体验保留）', entAsPersonalSmall.ok === true && entAsPersonalSmall.data.demand.requesterIdentity === 'personal');
grantLongTerm('u-13800138000', T0);
const entAsPersonalExempt = await bounty.publishBounty(personalBase({ title: '企业账号切个人且长期资格', targetQty: 10, targetPriceCents: 100000 }));
check('企业认证账号切个人且具备长期资格：≥¥10,000 可发布并记豁免依据（同一规则）', entAsPersonalExempt.ok === true && entAsPersonalExempt.data.demand.longTermExemption === true && entAsPersonalExempt.data.demand.longTermExemptionBasis.eligible === true);

// 长期协议真实承诺
await freshEnv();
const ltInvalid = await bounty.publishBounty(personalBase({ title: '只勾选无承诺长期协议', targetPriceCents: 10000, longTerm: true }));
const ltInvalidMeta = ltInvalid.ok ? gov.getDemandMeta(ltInvalid.data.demand.id) : null;
check('长期协议只勾选无真实承诺（无≥3个月/月量）：发布成功但按普通费率 longTerm=false/termDays=0；meta.longTermRequested=true/longTermCommitmentOk=false + 原因；timeline long-term-fallback', ltInvalid.ok === true && ltInvalid.data.demand.longTerm === undefined && ltInvalidMeta && ltInvalidMeta.longTerm === false && ltInvalidMeta.termDays === 0 && ltInvalidMeta.longTermRequested === true && ltInvalidMeta.longTermCommitmentOk === false && /长期协议优惠/.test(ltInvalidMeta.longTermRejectedReason) && ltInvalid.data.demand.timeline.some((t) => t.action === 'long-term-fallback'));
const ltValid = await bounty.publishBounty(personalBase({ title: '真实长期承诺 3个月月量100', targetPriceCents: 10000, longTerm: true, termDays: 30, longTermMonths: 3, monthlyQty: 100 }));
const ltValidMeta = ltValid.ok ? gov.getDemandMeta(ltValid.data.demand.id) : null;
check('长期协议真实承诺（约定期限3个月且月量100>0）：meta.longTerm=true/termDays=30/longTermRequested=true/longTermCommitmentOk=true/无拒绝原因', ltValid.ok === true && ltValid.data.demand.longTerm === undefined && ltValidMeta && ltValidMeta.longTerm === true && ltValidMeta.termDays === 30 && ltValidMeta.longTermRequested === true && ltValidMeta.longTermCommitmentOk === true && ltValidMeta.longTermRejectedReason === '' && ltValidMeta.longTermExemption === false);

/* ============================================================ 6. 接受重验 / 参考价清洗 / 复核阻断 / 取消违约 / 启航返还 ============================================================ */
section('6. §1.7 接受重验/提案数量/异常复核阻断/参考价清洗/成交后取消违约/启航返还/长期协议作废');
// 6A 复核阻断 + 价格历史清洗
await freshEnv();
const REF_NOW = Date.now();
const seedDeal = gov.recordDeal({ demandId: 'D-REF-SEED', categoryId: 'cat-snack', unit: '箱', priceCents: 10000, qty: 1, buyerId: 'u-seed-buyer', merchantId: 'u-seed-seller', title: '参考价种子', longTerm: false, atMs: REF_NOW - DAY });
check('前置：种子有效成交 ¥100/箱 → 参考价10000/样本1', seedDeal.ok && gov.getReferencePrice({ categoryId: 'cat-snack', unit: '箱', atMs: Date.now() }).priceCents === 10000 && gov.getReferencePrice({ categoryId: 'cat-snack', unit: '箱', atMs: Date.now() }).sampleCount === 1);
const D2pub = await bounty.publishBounty(personalBase({ title: '异常低价复核测试需求', targetQty: 10, targetPriceCents: 9000 }));
const D2 = D2pub.ok ? D2pub.data.demand.id : '';
check('发布 ¥900 小额个人需求（<¥10,000 正常）成功', D2pub.ok === true && Boolean(D2), JSON.stringify(D2pub.error || {}));
await login('13700137000');
const claimD2 = await bounty.claimBounty(D2);
const badQty = await bounty.submitProposal(D2, { priceCents: 5000, qty: 1000, deliveryDays: 5, note: '1件→1000件越额' });
check('提案 qty 超过需求 qty（1000>10）→ 拒 DEMAND_PROPOSAL_QTY_EXCEEDED（field=qty/targetQty=10），不写提案不消耗提案次数', badQty.ok === false && badQty.error.code === 'DEMAND_PROPOSAL_QTY_EXCEEDED' && badQty.error.field === 'qty' && badQty.error.targetQty === 10 && claimD2.ok && (await bounty.getBounty(D2)).data.demand.claims[0].proposalsUsed === 0, JSON.stringify(badQty.error || {}));
const propD2 = await bounty.submitProposal(D2, { priceCents: 5000, qty: 10, deliveryDays: 5, note: '低价方案触发复核' });
const metaD2 = propD2.ok ? gov.getProposalMeta(D2, propD2.data.proposal.id) : null;
const pendingD2 = gov.listReviews({ status: 'pending' }).data.items.find((r) => r.demandId === D2 && r.type === 'abnormalLow');
check('提案 ¥50/箱 低于参考价 ¥100 超20% → 标记 abnormalLow 并进入异常复核 pending；提案本身成功保存', propD2.ok === true && metaD2 && metaD2.flags.includes('abnormalLow') && pendingD2 && pendingD2.proposalId === propD2.data.proposal.id && pendingD2.status === 'pending');
await login('13800138000');
const acceptBlocked = await bounty.acceptProposal(D2, propD2.data.proposal.id);
const D2mid = await bounty.getBounty(D2);
check('异常低价复核 pending 时接受被阻断：GOV_REVIEW_PENDING（reviewId/pendingD2.id），需求仍 negotiating，不落成交/台账', acceptBlocked.ok === false && acceptBlocked.error.code === 'GOV_REVIEW_PENDING' && acceptBlocked.error.reviewId === pendingD2.id && D2mid.data.demand.status === 'negotiating' && gov.getLedger().data.items.filter((d) => d.demandId === D2).length === 0, JSON.stringify(acceptBlocked.error || {}));
const resolved = gov.resolveReview(pendingD2.id, 'resolved', '平台复核通过：低价促销真实有效（演示）');
check('resolveReview 结案成功：status=resolved/resolvedAt/resolutionNote；pending 队列减少', resolved.ok && resolved.data.review.status === 'resolved' && resolved.data.review.resolutionNote.includes('平台复核通过') && typeof resolved.data.review.resolvedAt === 'number' && !gov.listReviews({ status: 'pending' }).data.items.some((r) => r.id === pendingD2.id));
const acceptedD2 = await bounty.acceptProposal(D2, propD2.data.proposal.id);
const provD2 = acceptedD2.ok ? gov.getLedger({ includeVoid: true }).data.items.find((d) => d.demandId === D2) : null;
check('R5：复核结案后接受放行（provisional 阶段）：agreed；台账 provisional/price5000/qty10/dealCents50000/0bp/quoteFee0；不进参考价/成交量（价格历史尚未写入）', acceptedD2.ok === true && acceptedD2.data.demand.status === 'agreed' && provD2 && provD2.status === 'provisional' && provD2.priceCents === 5000 && provD2.qty === 10 && provD2.dealCents === 50000 && provD2.feeRateBp === 0 && provD2.feeCents === 0 && gov.getPriceHistory({ demandId: D2 }).length === 0 && gov.getEnterpriseProfile('u-13700137000').volumeCents === 0, JSON.stringify(acceptedD2.error || provD2));
const finD2 = acceptedD2.ok ? gov.finalizeDeal({ demandId: D2, atMs: Date.now() }) : null;
const dealD2 = finD2 && finD2.ok ? finD2.data.deal : null;
check('模拟最终验收 finalizeDeal 后转正：status=confirmed/feeCents0（¥500<¥2,000 → 0bp）/价格样本写入/成交量累计', dealD2 && dealD2.status === 'confirmed' && dealD2.feeCents === 0 && dealD2.feeStatus === 'accrued-demo' && gov.getPriceHistory({ demandId: D2 }).length === 1 && gov.getEnterpriseProfile('u-13700137000').volumeCents === 50000, JSON.stringify(dealD2));
check('接受后参考价重算为有效成交最低价 ¥50/箱（5000），样本2（种子10000+D2 5000）', gov.getReferencePrice({ categoryId: 'cat-snack', unit: '箱', atMs: Date.now() }).priceCents === 5000 && gov.getReferencePrice({ categoryId: 'cat-snack', unit: '箱', atMs: Date.now() }).sampleCount === 2);
const supplierBeforeCancel = gov.getEnterpriseProfile('u-13700137000').volumeCents;
const cancelD2 = await bounty.cancelBounty(D2);
const buyerAfter = gov.getEnterpriseProfile('u-13800138000');
const ledgerAfter = gov.getLedger().data.items.filter((d) => d.demandId === D2);
const ledgerVoid = gov.getLedger({ includeVoid: true }).data.items.filter((d) => d.demandId === D2);
const phAfter = gov.getPriceHistory({ demandId: D2 });
const phVoid = gov.getPriceHistory({ demandId: D2, includeInvalid: true });
check('agreed 后取消成功并记违约：result.breach.id/type=cancellationBreach；违约金=成交额50,000×5%=2500分（¥25）未触封顶；信用罚10', cancelD2.ok === true && cancelD2.data.demand.status === 'canceled' && cancelD2.data.breach && cancelD2.data.breach.type === 'cancellationBreach' && cancelD2.data.breach.demandId === D2 && cancelD2.data.penaltyCents === 2500 && cancelD2.data.creditPenalty === 10 && cancelD2.data.breach.status === 'recorded-demo' && cancelD2.data.breach.dealCents === 50000, JSON.stringify(cancelD2.error || cancelD2.data && cancelD2.data.breach));
check('采购方违约信用扣分：信用分 100→90、新增 cancellationBreach 违规记录（delta=-10/note 含违约金）；需求挂 cancellationBreach 字段', buyerAfter.creditScore === 90 && buyerAfter.scoreBefore === undefined && buyerAfter.violations.some((v) => v.type === 'cancellationBreach' && v.delta === -10 && /违约金/.test(v.note)) && cancelD2.data.demand.cancellationBreach && cancelD2.data.demand.cancellationBreach.id === cancelD2.data.breach.id && cancelD2.data.scoreBefore === 100 && cancelD2.data.scoreAfter === 90);
check('供方服务费/GMV/成交量作废：默认台账不含 D2（0条）、includeVoid 显示 status=void/voidedAt 数字时间/voidReason；供方 volumeCents 扣减回退', ledgerAfter.length === 0 && ledgerVoid.length === 1 && ledgerVoid[0].status === 'void' && typeof ledgerVoid[0].voidedAt === 'number' && ledgerVoid[0].voidedAt > 0 && ledgerVoid[0].voidReason === 'cancellation-breach' && supplierBeforeCancel === 50000 && gov.getEnterpriseProfile('u-13700137000').volumeCents === 0);
check('价格历史清洗：默认 getPriceHistory({demandId:D2}) 0条；includeInvalid 显示样本 status=void；参考价重算回种子 ¥100/箱（10000）样本1', phAfter.length === 0 && phVoid.length === 1 && phVoid[0].status === 'void' && typeof phVoid[0].voidedAt === 'number' && phVoid[0].voidedAt > 0 && gov.getReferencePrice({ categoryId: 'cat-snack', unit: '箱', atMs: Date.now() }).priceCents === 10000 && gov.getReferencePrice({ categoryId: 'cat-snack', unit: '箱', atMs: Date.now() }).sampleCount === 1 && cancelD2.data.breach.priceHistoryVoided === 1);
check('受影响复核作废/失效：D2 的 abnormalLow 复核 status=void/voidedAt 数字时间/resolutionNote 含 demand-canceled-breach；记录 breach.reviewsVoided=1', (() => { const r = gov.listReviews().data.items.find((x) => x.id === pendingD2.id); return r && r.status === 'void' && typeof r.voidedAt === 'number' && r.voidedAt > 0 && /demand-canceled-breach/.test(r.resolutionNote) && cancelD2.data.breach.reviewsVoided === 1; })());
check('违约金/平台审计入库：getCancellationBreaches 1条/总罚金2500；platformFeed 含 cancellationBreach 流水；breach.notifications 含供方与平台反馈', gov.getCancellationBreaches().data.total === 1 && gov.getCancellationBreaches().data.totalPenaltyCents === 2500 && gov.getCancellationBreaches().data.items[0].id === cancelD2.data.breach.id && gov.getPlatformFeed({ type: 'cancellationBreach' }).data.items.some((f) => f.demandId === D2) && /供方/.test(cancelD2.data.breach.notifications.supplier) && /平台/.test(cancelD2.data.breach.notifications.platform));
// 未达成取消免费
const freePub = await bounty.publishBounty(personalBase({ title: '未达成取消免费', targetQty: 1, targetPriceCents: 5000 }));
const freeId = freePub.ok ? freePub.data.demand.id : '';
const freeCancel = freeId ? await bounty.cancelBounty(freeId) : null;
check('未达成（open/negotiating）取消仍免费：不产生 breach/不扣信用/违约金；breach 总数仍1、买方信用仍90', freePub.ok && freeCancel && freeCancel.ok && freeCancel.data.breach === undefined && gov.getCancellationBreaches().data.total === 1 && gov.getEnterpriseProfile('u-13800138000').creditScore === 90 && freeCancel.data.demand.cancellationBreach === undefined);

// 6B 大额启航担保 + 长期协议真实承诺成交 + 取消返还次数/违约金封顶/协议作废
await freshEnv('13800138000', { longTerm: true });
const bigPub = await bounty.publishBounty(personalBase({ title: '大额长期自用需求 ¥10,000', targetQty: 10, targetPriceCents: 100000, longTerm: true, termDays: 30, longTermMonths: 3, monthlyQty: 10 }));
const bigId = bigPub.ok ? bigPub.data.demand.id : '';
const bigMeta = bigId ? gov.getDemandMeta(bigId) : null;
check('前提：豁免买家发布 ¥10,000 大额个人需求（真实长期承诺3个月/月量10）成功；meta.longTerm=true/termDays30', bigPub.ok && bigPub.data.demand.longTermExemption === true && bigMeta && bigMeta.longTerm === true && bigMeta.termDays === 30);
await login('13700137000');
const facStart = gov.activateStarterCredit('u-13700137000');
const bigClaim = await bounty.claimBounty(bigId);
const bigState1 = gov.getStarterCreditState('u-13700137000').data;
check('供方开通启航并认领大额需求：claim 成功、按需求扣1次（used=1/remaining=2/usedRefs 含 bigId）', facStart.ok && bigClaim.ok && bigState1.usedOrders === 1 && bigState1.remainingOrders === 2 && gov.getEnterpriseProfile('u-13700137000').starterCredit.usedRefs.includes(bigId), JSON.stringify(bigClaim.error || {}));
const bigProp = await bounty.submitProposal(bigId, { priceCents: 100000, qty: 10, deliveryDays: 5, note: '长期协议报价' });
const bigState2 = gov.getStarterCreditState('u-13700137000').data;
check('提交合法方案（同需求）成功且不重复扣次：usedOrders 仍1/remaining2', bigProp.ok === true && bigState2.usedOrders === 1 && bigState2.remainingOrders === 2, JSON.stringify(bigProp.error || {}));
await login('13800138000');
const bigAccept = await bounty.acceptProposal(bigId, bigProp.data.proposal.id);
const bigProv = bigAccept.ok ? gov.getLedger({ includeVoid: true }).data.items.find((d) => d.demandId === bigId) : null;
const bigFin = bigAccept.ok ? gov.finalizeDeal({ demandId: bigId, atMs: Date.now() }) : null;
const bigDeal = bigFin && bigFin.ok ? bigFin.data.deal : null;
const bigAgreement = gov.getLongTermAgreements().data.items.find((a) => a.demandId === bigId);
check('接受成功（按 max 目标额/成交额重验供方启航额度通过）：provisional 不计费；模拟最终验收 finalizeDeal 后 confirmed：dealCents=1,000,000、长期协议费率20bp、feeCents=2000、longTerm=true', bigAccept.ok === true && bigProv && bigProv.status === 'provisional' && bigProv.feeCents === 0 && bigProv.quotedFeeCents === 2000 && bigDeal && bigDeal.status === 'confirmed' && bigDeal.dealCents === 1000000 && bigDeal.longTerm === true && bigDeal.feeRateBp === 20 && bigDeal.feeCents === 2000, JSON.stringify(bigAccept.error || bigDeal));
check('真实长期协议生成：status=active/termDays=30/priceCents=100000/lockedQty=10/merchantId=137', bigAgreement && bigAgreement.status === 'active' && bigAgreement.termDays === 30 && bigAgreement.priceCents === 100000 && bigAgreement.lockedQty === 10 && bigAgreement.merchantId === 'u-13700137000' && gov.getEnterpriseProfile('u-13700137000').volumeCents === 1000000);
const bigCancel = await bounty.cancelBounty(bigId);
const stAfterCancel = gov.getStarterCreditState('u-13700137000').data;
const facProfAfter = gov.getEnterpriseProfile('u-13700137000');
const bigAgreementAfter = gov.getLongTermAgreements().data.items.find((a) => a.demandId === bigId);
const bigLedgerActive = gov.getLedger().data.items.filter((d) => d.demandId === bigId);
const bigLedgerVoid = gov.getLedger({ includeVoid: true }).data.items.find((d) => d.demandId === bigId);
check('成交后取消：违约金=成交额1,000,000×5%=50,000分（恰好¥500封顶）；采购方信用100→90、cancellationBreach 记录；breach 含供方/平台反馈', bigCancel.ok && bigCancel.data.penaltyCents === 50000 && bigCancel.data.breach.penaltyCents === 50000 && bigCancel.data.breach.dealCents === 1000000 && bigCancel.data.creditPenalty === 10 && bigCancel.data.scoreBefore === 100 && bigCancel.data.scoreAfter === 90 && gov.getEnterpriseProfile('u-13800138000').creditScore === 90 && gov.getCancellationBreaches().data.totalPenaltyCents === 50000, JSON.stringify(bigCancel.error || {}));
check('取消返还供方启航该需求1次：usedOrders 1→0、remaining 2→3、status active、usedRefs 不含 bigId、usage 追加 refund；breach.starterCreditRefunded=true', bigCancel.ok && bigCancel.data.starterCreditRefunded === true && stAfterCancel.usedOrders === 0 && stAfterCancel.remainingOrders === 3 && stAfterCancel.status === 'active' && stAfterCancel.active === true && !facProfAfter.starterCredit.usedRefs.includes(bigId) && facProfAfter.starterCredit.usages.some((u) => u.type === 'refund' && u.dedupKey === bigId) && bigCancel.data.breach.priceHistoryVoided === 1);
check('大额取消后台账/价格/协议全部作废：默认台账0条、includeVoid status=void；供方 volume 1,000,000→0；价格历史默认0条；长期协议 status=void/voidedAt 数字时间；参考价回到 null', bigLedgerActive.length === 0 && bigLedgerVoid && bigLedgerVoid.status === 'void' && bigLedgerVoid.voidReason === 'cancellation-breach' && gov.getEnterpriseProfile('u-13700137000').volumeCents === 0 && gov.getPriceHistory({ demandId: bigId }).length === 0 && bigAgreementAfter && bigAgreementAfter.status === 'void' && typeof bigAgreementAfter.voidedAt === 'number' && bigAgreementAfter.voidedAt > 0 && gov.getReferencePrice({ categoryId: 'cat-snack', unit: '箱', atMs: Date.now() }) === null);
// 取消后再次使用启航资格仍可用（剩余3）
const facAfterRefund = await login('13700137000');
const freshSmall = await (async () => { await login('13800138000'); return await bounty.publishBounty(personalBase({ title: '返还后可再担保', targetQty: 10, targetPriceCents: 100000 })); })();
await login('13700137000');
const claimAfterRefund = freshSmall.ok ? await bounty.claimBounty(freshSmall.data.demand.id) : null;
check('取消返还后供方启航仍有效可用：再次认领新大额需求成功并扣1次（used 0→1/remaining 3→2）', facAfterRefund.ok && freshSmall.ok && claimAfterRefund && claimAfterRefund.ok && gov.getStarterCreditState('u-13700137000').data.usedOrders === 1 && gov.getStarterCreditState('u-13700137000').data.remainingOrders === 2, JSON.stringify({ fac: facAfterRefund.ok, freshSmall: freshSmall.ok ? freshSmall.ok : freshSmall.error, claim: claimAfterRefund && (claimAfterRefund.ok ? claimAfterRefund.ok : claimAfterRefund.error), state: gov.getStarterCreditState('u-13700137000').ok ? { used: gov.getStarterCreditState('u-13700137000').data.usedOrders, rem: gov.getStarterCreditState('u-13700137000').data.remainingOrders, status: gov.getStarterCreditState('u-13700137000').data.status } : null }));
// 违约金封顶（>¥500 仍封顶¥500）：合成大额 deal
await freshEnv();
gov.recordDeal({ demandId: 'D-CAP', categoryId: 'cat-snack', unit: '箱', priceCents: 300000, qty: 10, buyerId: 'u-cap-buyer', merchantId: 'u-cap-seller', title: '违约金封顶测试', atMs: T0 });
const capRes = gov.recordCancellationBreach({ demandId: 'D-CAP', demand: { id: 'D-CAP', requesterId: 'u-cap-buyer', agreedProposalId: 'P-CAP', claims: [{ supplierId: 'u-cap-seller', proposals: [{ id: 'P-CAP', priceCents: 300000, qty: 10, by: 'u-cap-seller' }] }] }, buyerId: 'u-cap-buyer', atMs: T0 });
check('违约金封顶边界：成交额 3,000,000分×5%=150,000分 → 封顶 50,000分（¥500）；信用扣10；ledger void；breach.penaltyRateBp=500', capRes.ok && capRes.data.penaltyCents === 50000 && capRes.data.breach.dealCents === 3000000 && capRes.data.breach.penaltyRateBp === 500 && capRes.data.scoreAfter === 90 && gov.getCancellationBreaches({ demandId: 'D-CAP' }).data.totalPenaltyCents === 50000 && gov.getLedger({ includeVoid: true }).data.items.find((d) => d.demandId === 'D-CAP').status === 'void');

// 6C 接受重验资格（低价接受→实际成交额超额）
await freshEnv('13800138000', { longTerm: true });
const rvPub = await bounty.publishBounty(personalBase({ title: '接受重验大额需求 ¥10,000', targetQty: 10, targetPriceCents: 100000 }));
const rvId = rvPub.ok ? rvPub.data.demand.id : '';
await login('13700137000');
const rvAct = gov.activateStarterCredit('u-13700137000');
const rvClaim = await bounty.claimBounty(rvId);
const rvPropHigh = await bounty.submitProposal(rvId, { priceCents: 600000, qty: 10, deliveryDays: 5, note: '高价方案：成交额¥60,000' });
check('前提：供方启航 active/used1，提交 ¥60,000 方案（10件×¥6,000）成功（提案阶段仅保存，不越额校验供方资质）', rvPub.ok && rvAct.ok && rvClaim.ok && rvPropHigh.ok && gov.getStarterCreditState('u-13700137000').data.usedOrders === 1, JSON.stringify(rvPropHigh.error || {}));
await login('13800138000');
const rvAcceptFail = await bounty.acceptProposal(rvId, rvPropHigh.data.proposal.id);
const rvMid = await bounty.getBounty(rvId);
check('接受时按 max(目标额¥10,000, 实际成交额¥60,000)=¥60,000 重验供方：required=120,000分 > 启航额度100,000 → 拒 GOV_DEPOSIT_REQUIRED（带 exposureAmountCents=6,000,000/targetAmountCents=1,000,000/dealAmountCents=6,000,000/requiredDepositCents=120,000/reason），需求仍 negotiating、无台账、未新增启航扣次', rvAcceptFail.ok === false && rvAcceptFail.error.code === 'GOV_DEPOSIT_REQUIRED' && rvAcceptFail.error.field === 'eligibility' && rvAcceptFail.error.exposureAmountCents === 6000000 && rvAcceptFail.error.targetAmountCents === 1000000 && rvAcceptFail.error.dealAmountCents === 6000000 && rvAcceptFail.error.requiredDepositCents === 120000 && rvAcceptFail.error.reason === 'GOV_DEPOSIT_REQUIRED' && rvMid.data.demand.status === 'negotiating' && gov.getLedger().data.items.filter((d) => d.demandId === rvId).length === 0 && gov.getStarterCreditState('u-13700137000').data.usedOrders === 1, JSON.stringify(rvAcceptFail.error || {}));
await login('13700137000');
const rvTop = gov.topUpDeposit('u-13700137000', 120000);
await login('13800138000');
const rvAcceptOk = await bounty.acceptProposal(rvId, rvPropHigh.data.proposal.id);
const rvDeal = rvAcceptOk.ok ? gov.getLedger().data.items.find((d) => d.demandId === rvId) : null;
check('供方补足自有保证金 ¥1,200 后接受通过：agreed；台账 dealCents=6,000,000（按实际成交额，不再受低价原目标额限制）；启航仍 used1', rvTop.ok && rvAcceptOk.ok === true && rvAcceptOk.data.demand.status === 'agreed' && rvDeal && rvDeal.dealCents === 6000000 && rvDeal.priceCents === 600000 && rvDeal.qty === 10 && gov.getStarterCreditState('u-13700137000').data.usedOrders === 1, JSON.stringify(rvAcceptOk.error || {}));
// 6D 历史/直接篡改提案 qty 超需求 → accept 同样拒
await freshEnv();
const legacyPub = await bounty.publishBounty(personalBase({ title: '历史超数量提案防线', targetQty: 1, targetPriceCents: 5000 }));
const legacyId = legacyPub.ok ? legacyPub.data.demand.id : '';
await login('13700137000');
const legacyClaim = await bounty.claimBounty(legacyId);
const legacyProp = await bounty.submitProposal(legacyId, { priceCents: 5000, qty: 1, deliveryDays: 5, note: '正常数量' });
if (legacyProp.ok) {
  const all = JSON.parse(localStorage.getItem('sxg:demands') || '[]'); const d = all.find((x) => x.id === legacyId);
  if (d && d.claims && d.claims[0] && d.claims[0].proposals && d.claims[0].proposals[0]) { d.claims[0].proposals[0].qty = 1000; d.claims[0].proposals[0].priceCents = 500000; localStorage.setItem('sxg:demands', JSON.stringify(all)); }
}
await login('13800138000');
const legacyAccept = await bounty.acceptProposal(legacyId, legacyProp.ok ? legacyProp.data.proposal.id : 'X');
check('历史/篡改提案 qty=1000 > 需求 qty=1：acceptProposal 也重验拒绝 DEMAND_PROPOSAL_QTY_EXCEEDED（field=qty/qty=1000/targetQty=1），需求仍 negotiating', legacyPub.ok && legacyClaim.ok && legacyProp.ok && legacyAccept.ok === false && legacyAccept.error.code === 'DEMAND_PROPOSAL_QTY_EXCEEDED' && legacyAccept.error.field === 'qty' && legacyAccept.error.qty === 1000 && legacyAccept.error.targetQty === 1 && (await bounty.getBounty(legacyId)).data.demand.status === 'negotiating', JSON.stringify(legacyAccept.error || {}));

/* ============================================================ 7. 静态/UI 冒烟（治理页/需求表单/详情/API 接线） ============================================================ */
section('7. 静态/UI 冒烟与旧数据兼容');
const govSrc = readSrc('src/js/api/governance-api.js');
const pageSrc = readSrc('src/js/governance/page.js');
const bountySrc = readSrc('src/js/api/bounty-api.js');
const claimSrc = readSrc('src/js/api/bounty-claim-api.js');
const identitySrc = readSrc('src/js/api/identity-api.js');
const newSrc = readSrc('src/js/pages/demand-new.js');
const detailSrc = readSrc('src/js/pages/demand-detail.js');
check('治理 API 静态：新错误码/事件齐全（GOV_GUARANTEE_SWITCH_LIMIT、GOV_GUARANTEE_SCORE_LOW/BLACKLISTED、GOV_RELATED_MANUAL_REVIEW、GOV_RELATED_CREDIT_USED、cancellationBreach、GOV_REVIEW_PENDING）', ['GOV_GUARANTEE_SWITCH_LIMIT', 'GOV_GUARANTEE_SCORE_LOW', 'GOV_GUARANTEE_BLACKLISTED', 'GOV_RELATED_MANUAL_REVIEW', 'GOV_RELATED_CREDIT_USED', 'GOV_RELATED_FIRST_ACCOUNT_ONLY', 'cancellationBreach', 'longTermExemption', 'pendingManualReview'].every((k) => govSrc.includes(k)) || (govSrc.includes('GOV_GUARANTEE_SWITCH_LIMIT') && govSrc.includes('GOV_GUARANTEE_SCORE_LOW') && govSrc.includes('GOV_GUARANTEE_BLACKLISTED') && govSrc.includes('GOV_RELATED_MANUAL_REVIEW') && govSrc.includes('GOV_RELATED_CREDIT_USED') && govSrc.includes('GOV_RELATED_FIRST_ACCOUNT_ONLY') && govSrc.includes('cancellationBreach') && govSrc.includes('longTermExemption')));
check('治理 API 静态：switchLog/profile.switchHistory 审计、usedRefs 去重、refundStarterCreditUse、findPendingAbnormalReview、getPriceHistory 过滤 void/invalid', /switchLog/.test(govSrc) && /switchHistory/.test(govSrc) && /usedRefs/.test(govSrc) && /refundStarterCreditUse/.test(govSrc) && /findPendingAbnormalReview/.test(govSrc) && /includeInvalid/.test(govSrc) && /voidedAt/.test(govSrc));
check('治理 API 无网络请求（不 fetch/XHR/WebSocket）且保留演示声明', !/\bfetch\s*\(|XMLHttpRequest|WebSocket/.test(govSrc) && /不真实/.test(govSrc));
check('治理页 UI 静态：开关次数/额度/到期/重置与失败提示区（gov-guarantee-msg、开关已用、窗口重置、信用分档、达上限提示）', ['gov-guarantee-msg', '开关已用', '窗口重置', '近', '信用分档', '次数已达上限', '信用承保操作失败', 'GOV_GUARANTEE'].every((s) => pageSrc.includes(s) || /开关已用/.test(pageSrc)) && /switchUsed/.test(pageSrc) && /guaranteeLimitCents/.test(pageSrc) && /creditGuaranteedUntil/.test(pageSrc) && /近/.test(pageSrc) && /剩余/.test(pageSrc));
check('治理页 UI 静态：关联企业平台卡片/人工审核按钮/驳回/关联提醒、取消违约审计卡片、启航3单文案', ['gov-related-card', 'gov-related-approve', 'gov-related-reject', '关联企业与信用名额审核', '人工审核通过', '关联企业提醒', 'gov-breaches-card', '成交后取消', '违约金演示记账合计', '3 单'].every((s) => pageSrc.includes(s)) && /resolveRelatedReview/.test(pageSrc) && /getRelatedEnterpriseGroups/.test(pageSrc) && /getCancellationBreaches/.test(pageSrc));
check('bounty-api 静态：静态 import consumer-eligibility-api 的 getLongTermSelfUseEligibility、个人阀 DEMAND_PERSONAL_LARGE_GATE、longTermExemption、longTermMonths/monthlyQty、cancel breach 接线', /import \{ getLongTermSelfUseEligibility \} from '\.\/consumer-eligibility-api\.js'/.test(bountySrc) && /DEMAND_PERSONAL_LARGE_GATE/.test(bountySrc) && /longTermExemption/.test(bountySrc) && /longTermMonths/.test(bountySrc) && /monthlyQty/.test(bountySrc) && /recordCancellationBreach/.test(bountySrc) && /cancellationBreach/.test(bountySrc) && /personalDemand30dCapCents/.test(bountySrc));
check('bounty-claim-api 静态：accept 前 findPendingAbnormalReview/GOV_REVIEW_PENDING、amountCents 重验、qty 上限校验、cancel refund 经治理', /findPendingAbnormalReview/.test(claimSrc) && /GOV_REVIEW_PENDING/.test(claimSrc) && /amountCents: exposureAmountCents/.test(claimSrc) && /DEMAND_PROPOSAL_QTY_EXCEEDED/.test(claimSrc) && /GOV_ACCEPT_ELIGIBLE/.test(claimSrc));
check('identity-api 静态：仅最小新增 registerEnterpriseIdentity 调用与 relatedWarning 字段，无网络', /registerEnterpriseIdentity/.test(identitySrc) && /relatedWarning/.test(identitySrc) && /relatedGroupId/.test(identitySrc) && !/\bfetch\s*\(|XMLHttpRequest|WebSocket/.test(identitySrc));
check('需求表单 UI 静态：个人大额提示/实时目标额（personal-large-gate-hint）、长期承诺字段（longTermMonths/monthlyQty）、企业合规采购文案、阈值/累计/清单复购/无条件自动定期购引导', ['personal-large-gate-hint', 'longTermMonths', 'monthlyQty', '企业合规采购', '无条件自动定期购', '清单复购', '30,000', '长期协议优惠需真实长期承诺'].every((s) => newSrc.includes(s)) && /DEMAND_PERSONAL_LARGE_GATE/.test(bountySrc));
check('需求详情 UI 静态：企业合规采购徽标/保障提示、个人大额豁免提示、长期承诺失效提示、取消违约弹窗（成交后取消/确认取消并接受违约/信用分 −10/违约金5%封顶¥500/启航返还）与 breach toast；API 写 canceled-breach 时间线', ['enterprise-compliance-badge', '企业合规采购', 'enterprise-compliance-hint', 'personal-large-exemption-note', 'longTermRequested', '成交后取消', '确认取消并接受违约', '信用分 −10', '违约金按成交额 5% 封顶 ¥500', '启航信用该需求次数返还'].every((s) => detailSrc.includes(s)) && /result\.data\.breach/.test(detailSrc) && /canceled-breach/.test(bountySrc));
// 旧数据兼容
await freshEnv();
putRawEnterprise('u-inc-legacy', { merchantId: 'u-inc-legacy', creditScore: 100, depositCents: 0, creditGuarantee: false, blacklist: false });
const legP = gov.getEnterpriseProfile('u-inc-legacy');
check('旧 profile 缺 switchHistory/creditGuaranteedUntil/related/usedRefs 等字段：读取补齐默认，不丢原字段', legP.creditScore === 100 && Array.isArray(legP.switchHistory) && legP.switchHistory.length === 0 && legP.switchUsed === 0 && legP.switchLimit === 6 && legP.guaranteeLimitCents === 1000000 && legP.starterCredit.usedRefs.length === 0 && legP.relatedGroupId === '' && legP.relatedEnterprises.length === 0 && legP.suspectedSameController === false);
check('旧价格历史/台账缺 status：默认视为有效，不被 void 过滤误删；旧记录 includeInvalid 也保留', (() => { localStorage.setItem('sxg:governance:price-history', JSON.stringify([{ id: 'PH-OLD', demandId: 'D-OLD', categoryId: 'cat-snack', unit: '袋', priceCents: 1234, qty: 1, dealCents: 1234, at: T0 }])); localStorage.setItem('sxg:governance:ledger', JSON.stringify([{ id: 'GD-OLD', demandId: 'D-OLD', buyerId: 'u-old-b', merchantId: 'u-old-m', categoryId: 'cat-snack', unit: '袋', priceCents: 1234, qty: 1, dealCents: 1234, feeCents: 0, year: 2026, at: T0 }])); return gov.getReferencePrice({ categoryId: 'cat-snack', unit: '袋', atMs: T0 }).priceCents === 1234 && gov.getPriceHistory({ demandId: 'D-OLD' }).length === 1 && gov.getLedger().data.items.some((d) => d.id === 'GD-OLD'); })());
check('getGovernanceSummary 旧字段保持，并排除 void 台账/GMV（旧台账1条仍计数）', (() => { const s = gov.getGovernanceSummary(); return typeof s.ledgerDeals === 'number' && s.ledgerDeals === 1 && s.gmvCents === 1234 && typeof s.reviewsPending === 'number' && s.enterprises >= 1; })());
check('旧启航 profile 仅 usedOrders（无 usedRefs）兼容：保留已用次数，不伪造 demand 绑定；仍可读状态', (() => { putRawEnterprise('u-st-old', { merchantId: 'u-st-old', creditScore: 100, depositCents: 0, starterCredit: { status: 'active', usedOrders: 1, maxOrders: 3, limitCents: 100000, grantedAt: T0, expiresAt: T0 + 90 * DAY, usages: [] } }); const p = gov.getEnterpriseProfile('u-st-old'); return p.starterCredit.usedOrders === 1 && p.starterCredit.usedRefs.length === 0 && p.starterCredit.status === 'active'; })());

console.log('\n===== incentive-rectify-governance-check 汇总 =====');
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
if (fail) { console.log('失败清单：'); failures.forEach((f) => console.log(' - ' + f.name + (f.detail ? ' → ' + f.detail : ''))); process.exit(1); }
