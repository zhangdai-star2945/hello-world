#!/usr/bin/env node
/**
 * 网页端治理层自检（node tools/governance-check.mjs）
 * 覆盖：政策/费率阶梯/必需品0费/单笔与年度封顶/毛利与成本护栏/参考价与标记/限购/黑名单/保证金/信用承保/
 *       长期协议（30天锁量锁价）/年度结算与返利分配/模拟时钟/API hooks（publish→claim→proposal→accept）。
 * 仅用于本地演示的模拟数据；不真实扣款/吸储/授信。
 */
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

function createFakeStorage() {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k), clear: () => map.clear(), key: (i) => Array.from(map.keys())[i] ?? null, get length() { return map.size; }, _map: map };
}
globalThis.localStorage = createFakeStorage();
globalThis.sessionStorage = createFakeStorage();

const clock = await import('../src/js/governance/clock.js');
const { GOVERNANCE_POLICY: P, classifyCategory, quoteServiceFee, tierOf } = await import('../src/js/governance/policy.js');
const mockMod = await import('../src/js/api/mock-api.js');
const api = mockMod.default;
mockMod.setNetworkDelay(0, 1);
const gov = await import('../src/js/api/governance-api.js');
const bounty = (await import('../src/js/api/bounty-api.js')).default;
const DAY = 86400000;
const T0 = Date.UTC(2026, 11, 15, 4, 0, 0); // 2026-12-15 12:00 +08:00

let passed = 0;
const failures = [];
const check = (name, cond, detail = '') => { if (cond) { passed += 1; return; } failures.push(name + (detail ? ' — ' + detail : '')); console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); };
const eq = (name, actual, expected) => check(name, JSON.stringify(actual) === JSON.stringify(expected), 'got ' + JSON.stringify(actual) + ', want ' + JSON.stringify(expected));
const clearAll = () => { localStorage.clear(); sessionStorage.clear(); };
async function login(phone, role) { localStorage.removeItem('sxg:session'); sessionStorage.clear(); const r = await api.loginByPassword({ phone, password: 'Sxg12345', remember: true }); if (role && r.ok && typeof api.setUserRole === 'function') await api.setUserRole(role); return r; }
/** §1.6 新口径：个人大额需求≥¥1万/近30天累计>¥3万须长期自用豁免；旧回归里的大额个人需求夹具先授予真实资格数据（无条件自动定期购+清单复购≥2次） */
function grantLongTermEligibility(uid) {
  const now = Date.now();
  const appliedAt = now - 3600000;
  localStorage.setItem('sxg:plans:' + uid, JSON.stringify([{ id: 'PL-GOV-LT', userId: uid, productId: 'p-1001', specId: 's-2jin', name: '无条件每周自动补货', status: 'active', action: 'auto', conditions: { mode: 'none', items: [] }, schedule: { kind: 'weekly', weekday: 4, monthDay: 1, everyDays: 7, offsetDays: 0, hour: 9, leadDays: 0 }, qty: 1, createdAt: now }]));
  const item = [{ productId: 'p-1001', specId: 's-2jin', qty: 1, priceCents: 9900 }];
  localStorage.setItem('sxg:orders:' + uid, JSON.stringify([
    { id: 'ORD-GOV-A1', userId: uid, status: 'paid', createdAt: now - 1800000, totalCents: 9900, items: item, source: { type: 'plan', planId: 'PL-GOV-LT' } },
    { id: 'ORD-GOV-T1', userId: uid, status: 'paid', createdAt: now - 1700000, totalCents: 9900, items: item, source: { type: 'cart' } },
    { id: 'ORD-GOV-T2', userId: uid, status: 'paid', createdAt: now - 1600000, totalCents: 9900, items: item, source: { type: 'cart' } },
  ]));
  localStorage.setItem('sxg:template-attribution:' + uid, JSON.stringify([{ templateId: 'TPL-GOV-LT', templateName: '长期清单', templateCreatedAt: appliedAt - 1000, appliedAt, itemsSnapshot: [{ productId: 'p-1001', specId: 's-2jin', qty: 1 }], source: 'test-fixture' }]));
  localStorage.setItem('sxg:order-templates:' + uid, JSON.stringify([{ id: 'TPL-GOV-LT', name: '长期清单', useCount: 2, createdAt: appliedAt - 1000 }]));
}
async function freshEnv(phone = '13800138000') { clearAll(); clock.clearSimClock(); mockMod.setNetworkDelay(0, 1); const seed = api.bootstrap(); const r = await login(phone); const uid = (r && r.data && r.data.user && r.data.user.id) || ('u-' + phone); if (r && r.ok) grantLongTermEligibility(uid); return { seed, r }; }

console.log('\n[1] 政策 / 分类 / 费率阶梯');
clock.clearSimClock();
eq('必需品三类', ['cat-staple', 'cat-fresh', 'cat-home'].map((id) => classifyCategory(id).essential), [true, true, true]);
eq('非必需三类', ['cat-snack', 'cat-digital', 'cat-sport'].map((id) => classifyCategory(id).essential), [false, false, false]);
eq('未知分类不享受必需品 0 费', classifyCategory('cat-unknown').essential, false);
eq('必需品任意金额 0 费', [100, 99999999].map((dealCents) => quoteServiceFee({ categoryId: 'cat-staple', dealCents }).feeCents), [0, 0]);
const tiers = [199999, 200000, 999999, 1000000, 4999999, 5000000, 30000000].map((dealCents) => quoteServiceFee({ categoryId: 'cat-snack', dealCents }).feeRateBp);
eq('非必需阶梯 0/30/30/50/50/20/20 bp', tiers, [0, 30, 30, 50, 50, 20, 20]);
eq('¥2,000 × 30bp = ¥6.00', quoteServiceFee({ categoryId: 'cat-snack', dealCents: 200000 }).feeCents, 600);
eq('¥10,000 × 50bp = ¥50.00', quoteServiceFee({ categoryId: 'cat-snack', dealCents: 1000000 }).feeCents, 5000);
eq('¥50,000 × 20bp = ¥100.00', quoteServiceFee({ categoryId: 'cat-sport', dealCents: 5000000 }).feeCents, 10000);
eq('四舍五入到分：1,234,567 × 50bp → 6173', quoteServiceFee({ categoryId: 'cat-digital', dealCents: 1234567 }).feeCents, 6173);
eq('单笔封顶 ¥500（¥300,000 × 20bp = ¥600 → ¥500）', [quoteServiceFee({ categoryId: 'cat-snack', dealCents: 30000000 }).feeCents, quoteServiceFee({ categoryId: 'cat-snack', dealCents: 30000000 }).feeCapped], [50000, true]);
eq('长期协议非必需 20bp（¥5,000 → ¥10.00）', [quoteServiceFee({ categoryId: 'cat-snack', dealCents: 500000, longTerm: true }).feeRateBp, quoteServiceFee({ categoryId: 'cat-snack', dealCents: 500000, longTerm: true }).feeCents], [20, 1000]);
eq('长期协议必需品仍 0', quoteServiceFee({ categoryId: 'cat-fresh', dealCents: 500000, longTerm: true }).feeCents, 0);
eq('费用状态 accrued-demo', quoteServiceFee({ categoryId: 'cat-snack', dealCents: 200000 }).feeStatus, 'accrued-demo');

console.log('\n[2] 模拟时钟');
clock.setSimClock(T0);
eq('setSimClock 固定时刻', clock.nowMs(), T0);
clock.advanceDays(30);
eq('advanceDays(30)', clock.nowMs(), T0 + 30 * DAY);
check('isSimClock=true', clock.isSimClock() === true);
clock.clearSimClock();
check('clearSimClock 回到真实时间', clock.isSimClock() === false && Math.abs(clock.nowMs() - Date.now()) < 5000);
check('非法时钟被拒', (() => { try { clock.setSimClock(-1); return false; } catch (e) { return true; } })());

console.log('\n[3] 参考价 / 标记 / 异常复核（模拟时钟）');
clearAll(); clock.setSimClock(T0);
eq('冷启动无历史 → null', gov.getReferencePrice({ categoryId: 'cat-snack', unit: '箱' }), null);
const baseMeta = { categoryId: 'cat-snack', unit: '箱', title: '价史测试', merchantId: 'u-m-ref', buyerId: 'u-b-ref', qty: 1 };
gov.recordDeal({ ...baseMeta, demandId: 'DM-OLD', priceCents: 5000, atMs: T0 - 31 * DAY });
gov.recordDeal({ ...baseMeta, demandId: 'DM-R1', priceCents: 10000, atMs: T0 });
eq('近30天过滤掉31天前旧价', [gov.getReferencePrice({ categoryId: 'cat-snack', unit: '箱' }).priceCents, gov.getReferencePrice({ categoryId: 'cat-snack', unit: '箱' }).sampleCount], [10000, 1]);
gov.recordDeal({ ...baseMeta, demandId: 'DM-R2', priceCents: 9000, atMs: T0 });
eq('同品类同单位取近30天最低成交价', [gov.getReferencePrice({ categoryId: 'cat-snack', unit: '箱' }).priceCents, gov.getReferencePrice({ categoryId: 'cat-snack', unit: '箱' }).sampleCount], [9000, 2]);
eq('不同单位不混用 → null', gov.getReferencePrice({ categoryId: 'cat-snack', unit: '件' }), null);
const noRef = gov.evaluateProposalMeta({ categoryId: 'cat-sport', unit: '盒', priceCents: 12345 });
eq('无历史时评估无价格标记', noRef.reference, null);
const high = gov.evaluateProposalMeta({ categoryId: 'cat-snack', unit: '箱', priceCents: 9500 });
const exactHigh = gov.evaluateProposalMeta({ categoryId: 'cat-snack', unit: '箱', priceCents: 9450 });
check('高于参考价 +5% → highPrice', high.ok && high.flags.includes('highPrice'), JSON.stringify(high.flags));
check('恰好 +5%（9450）不标 highPrice', !exactHigh.flags.includes('highPrice'), JSON.stringify(exactHigh.flags));
const low = gov.evaluateProposalMeta({ categoryId: 'cat-snack', unit: '箱', priceCents: 7199 });
const exactLow = gov.evaluateProposalMeta({ categoryId: 'cat-snack', unit: '箱', priceCents: 7200 });
check('低于参考价 −20% → abnormalLow', low.ok && low.flags.includes('abnormalLow'), JSON.stringify(low.flags));
check('恰好 −20%（7200）不标 abnormalLow', !exactLow.flags.includes('abnormalLow'), JSON.stringify(exactLow.flags));
const rvMeta = gov.recordProposalMeta('DM-GOV-1', 'P-LOW', { merchantId: 'u-m-low', priceCents: 7199, flags: low.flags, referencePriceCents: 9000, atMs: T0 });
check('abnormalLow 提案进复核队列', rvMeta.ok && rvMeta.data.review && rvMeta.data.review.type === 'abnormalLow' && rvMeta.data.review.status === 'pending');
const pendingBefore = gov.listReviews({ status: 'pending' }).data.items.length;
check('listReviews 可列出待复核', pendingBefore >= 1);
const resolved = gov.resolveReview(rvMeta.data.review.id, 'resolved', '演示：已人工确认');
check('resolveReview 处理后出队', resolved.ok && resolved.data.review.status === 'resolved' && gov.listReviews({ status: 'pending' }).data.items.length === pendingBefore - 1);
clock.advanceDays(31);
eq('窗口滑动 31 天后旧成交全部过期 → 冷启动 null', gov.getReferencePrice({ categoryId: 'cat-snack', unit: '箱' }), null);
clock.setSimClock(T0);

console.log('\n[4] 必需品成本公开 / 毛利护栏（纯评估）');
const essBase = { categoryId: 'cat-staple', unit: '斤', priceCents: 1000 };
const undisclosed = gov.evaluateProposalMeta(essBase);
check('R3：必需品未提供成本 → GOV_COST_REQUIRED（硬约束，不污染参考价）', undisclosed.ok === false && undisclosed.errors[0].code === 'GOV_COST_REQUIRED' && undisclosed.costUndisclosed === true && undisclosed.flags.includes('costUndisclosed'));
const belowCost = gov.evaluateProposalMeta({ ...essBase, costCents: 1100 });
check('报价低于成本 → GOV_BELOW_COST', belowCost.ok === false && belowCost.errors[0].code === 'GOV_BELOW_COST');
const overMargin = gov.evaluateProposalMeta({ ...essBase, costCents: 800 });
check('毛利率 20% > 15% → GOV_MARGIN_CAP', overMargin.ok === false && overMargin.errors[0].code === 'GOV_MARGIN_CAP' && overMargin.marginBp === 2000);
const edgeMargin = gov.evaluateProposalMeta({ ...essBase, costCents: 850 });
check('毛利率恰 15% → 允许', edgeMargin.ok === true && edgeMargin.marginBp === 1500);
const nonEss = gov.evaluateProposalMeta({ categoryId: 'cat-digital', unit: '台', priceCents: 1000 });
check('非必需不要求成本公开、不受毛利上限约束', nonEss.ok === true && nonEss.costUndisclosed === false && nonEss.flags.length === 0);
const badCost = gov.evaluateProposalMeta({ ...essBase, costCents: -5 });
check('非法成本 → GOV_COST_INVALID', badCost.ok === false && badCost.errors[0].code === 'GOV_COST_INVALID');

console.log('\n[5] 治理页/政策静态（不改 core、无网络、演示声明）');
const policySrc = read('src/js/governance/policy.js');
const govApiSrc = read('src/js/api/governance-api.js');
const bountyApiSrc = read('src/js/api/bounty-api.js');
const claimApiSrc = read('src/js/api/bounty-claim-api.js');
check('sidecar 全部 sxg:governance:* 键', /GOV_PREFIX = 'sxg:governance:'/.test(govApiSrc) && ['demands', 'proposals', 'price-history', 'enterprises', 'buyers', 'ledger', 'reviews', 'agreements', 'settlements'].every((k) => govApiSrc.includes("GOV_PREFIX + '" + k + "'")));
check('治理代码无网络请求', !/\bfetch\s*\(|XMLHttpRequest|WebSocket/.test(govApiSrc + policySrc + read('src/js/governance/clock.js')));
check('政策文件含可配置常量（毛利上限/封顶/返利/阈值）', ['necessityMarginCapBp: 1500', 'feeCapPerDealCents: 50000', 'feeCapPerEnterpriseYearCents: 2000000', 'surplusReturnBp: 6000', 'operatingCostBp: 5000', 'enterpriseTargetThresholdCents: 1000000', 'buyerMaxOrders: 12', 'buyerMaxAmountCents: 50000000', 'buyerShortMaxOrders: 4', 'longTermDays: 30'].every((k) => policySrc.includes(k)));
check('演示声明（不真实扣款/吸储/授信）', policySrc.includes('不真实扣款、不吸储、不授信'));
check('hooks：publish 前 checkBuyerRisk + 后 attachDemand/recordBuyerPublish', bountyApiSrc.includes('checkBuyerRisk(user.id') && bountyApiSrc.includes('attachDemand(demand.id') && bountyApiSrc.includes('recordBuyerPublish(user.id'));
check('hooks：claim/submit 前 checkEnterpriseEligibility，submit 前 evaluateProposalMeta 后 recordProposalMeta', claimApiSrc.includes('checkEnterpriseEligibility(user.id, id)') && claimApiSrc.includes('evaluateProposalMeta({') && claimApiSrc.includes('recordProposalMeta(target.id, proposal.id'));
check('hooks：accept 后 recordDeal，且未改旧返回结构（return ok 保持）', claimApiSrc.includes('recordDeal({ demand: next') && claimApiSrc.includes('return ok({\n    demand: viewOf(next, now),\n    accepted: acceptedView(next),'));

console.log('\n[6] API hooks：发布 / 认领 / 提案 / 接受 / 台账 / 长期协议');
const f1 = await freshEnv();
check('种子化+bootstrap', f1.seed && f1.seed.seeded === true && f1.r.ok === true);
const e2 = await bounty.publishBounty({ title: '治理测试 · 必需品大米大额', description: '必需品不受限购/保证金约束', categoryId: 'cat-staple', targetQty: 10000, targetUnit: '斤', targetPriceCents: 6890, region: '上海市' });
check('必需品大额（¥689,000）可发布且不占非必需限购', e2.ok === true && e2.data.demand.id, JSON.stringify(e2.error));
const e2Id = e2.data.demand.id;
const e2Meta = gov.getDemandMeta(e2Id);
check('发布后 sidecar attachDemand（默认非长期）', e2Meta && e2Meta.longTerm === false && e2Meta.termDays === 0 && e2Meta.targetQty === 10000 && e2Meta.targetPriceCents === 6890);
eq('旧返回值形状未增治理字段（demand 无 longTerm/costCents/fee）', ['longTerm', 'costCents', 'feeCents', 'feeRateBp'].filter((k) => Object.prototype.hasOwnProperty.call(e2.data.demand, k)), []);
const eligEss = gov.checkEnterpriseEligibility('u-13600136000', e2Id);
check('必需品：无保证金的企业也可认领', eligEss.ok === true && eligEss.exempt === true && eligEss.requiredDepositCents === 0);

const r1 = await bounty.publishBounty({ title: '治理测试 · 零食大额采购', description: '非必需 ¥20,000', categoryId: 'cat-snack', targetQty: 20, targetUnit: '箱', targetPriceCents: 100000, region: '上海市' });
check('非必需大中型需求可发布', r1.ok === true, JSON.stringify(r1.error));
const r1Id = r1.data.demand.id;
const noDep = gov.checkEnterpriseEligibility('u-13600136000', r1Id);
check('非必需目标额≥¥10,000：无保证金/无授信 → GOV_DEPOSIT_REQUIRED（¥500）', noDep.ok === false && noDep.code === 'GOV_DEPOSIT_REQUIRED' && noDep.requiredDepositCents === 50000, JSON.stringify(noDep));
const topup = gov.topUpDeposit('u-13600136000', 50000);
const okDep = gov.checkEnterpriseEligibility('u-13600136000', r1Id);
check('演示充值 ¥500 后满足保证金 → 可认领', topup.ok === true && topup.data.profile.depositCents === 50000 && okDep.ok === true && okDep.requiredDepositCents === 50000);
gov.setCreditGuarantee('u-13700137000', true);
check('信用承保（演示）可替代保证金', gov.checkEnterpriseEligibility('u-13700137000', r1Id).ok === true && gov.getEnterpriseProfile('u-13700137000').creditGuarantee === true);
gov.setCreditGuarantee('u-13700137000', false);
const blk = gov.setBlacklist('u-13700137000', true, '演示：恶意违约');
check('黑名单企业对任意需求不可认领（GOV_BLACKLIST）', blk.ok === true && gov.checkEnterpriseEligibility('u-13700137000', e2Id).code === 'GOV_BLACKLIST' && gov.getEnterpriseProfile('u-13700137000').creditScore === 80);

await login('13700137000', 'factory');
const claimBlocked = await bounty.claimBounty(r1Id);
check('黑名单企业 claimBounty hook → fail GOV_BLACKLIST', claimBlocked.ok === false && claimBlocked.error.code === 'GOV_BLACKLIST', JSON.stringify(claimBlocked.error));
gov.setBlacklist('u-13700137000', false);
const claimNoDep = await bounty.claimBounty(r1Id);
check('非必需目标额≥¥10,000 且未充值：claimBounty hook → GOV_DEPOSIT_REQUIRED', claimNoDep.ok === false && claimNoDep.error.code === 'GOV_DEPOSIT_REQUIRED', JSON.stringify(claimNoDep.error));
eq('被治理拒绝的认领不写库（claim 数仍 0）', gov.getLedger().data.items.length, 0);
gov.topUpDeposit('u-13700137000', 50000);
const claimOk = await bounty.claimBounty(r1Id);
check('充值 ¥500 后 claimBounty 成功', claimOk.ok === true, JSON.stringify(claimOk.error));
const prop1 = await bounty.submitProposal(r1Id, { priceCents: 100000, qty: 20, deliveryDays: 5, note: '演示报价' });
check('submitProposal 成功后写 sidecar 提案元数据', prop1.ok === true && (() => { const m = gov.getProposalMeta(r1Id, prop1.data.proposal.id); return m && m.priceCents === 100000 && m.costUndisclosed === false && m.flags.length === 0; })(), JSON.stringify(prop1.error));
const prop1Pid = prop1.data.proposal.id;
await login('13800138000');
const acc1 = await bounty.acceptProposal(r1Id, prop1Pid);
check('acceptProposal 返回结构保持（demand/accepted/claims）', acc1.ok === true && acc1.data.accepted && Array.isArray(acc1.data.claims));
/* R5：接受只记 provisional（不进参考价/最终GMV/服务费/成交量）；最终验收通过 finalizeDeal 才转正 */
const prov1 = gov.getLedger({ includeVoid: true }).data.items.find((d) => d.demandId === r1Id);
check('R5 accept 只记 provisional：status=provisional/feeCents=0/feeStatus=provisional-demo/quote 保留 50bp ¥100；不计 summary/不写价格历史/不加成交量', prov1 && prov1.status === 'provisional' && prov1.provisional === true && prov1.feeCents === 0 && prov1.feeStatus === 'provisional-demo' && prov1.feeRateBp === 50 && prov1.quotedFeeCents === 10000 && gov.getLedger().data.summary.deals === 0 && gov.getPriceHistory({ demandId: r1Id }).length === 0 && gov.getEnterpriseProfile('u-13700137000').volumeCents === 0);
const fin1 = gov.finalizeDeal({ demandId: r1Id, atMs: Date.now() });
const ledger1 = gov.getLedger().data;
const deal1 = ledger1.items.find((d) => d.demandId === r1Id);
check('R5 验收 finalizeDeal：provisional→confirmed、feeStatus=accrued-demo；重复 finalize 幂等 alreadyFinalized=true 不重复写价格/成交量', fin1.ok && fin1.data.deal.status === 'confirmed' && gov.finalizeDeal({ demandId: r1Id }).data.alreadyFinalized === true && gov.getPriceHistory({ demandId: r1Id }).length === 1 && gov.getEnterpriseProfile('u-13700137000').volumeCents === 2000000);
check('成交落账（最终化）：非必需 ¥20,000 → 50bp、¥100.00 服务费（accrued-demo）', deal1 && deal1.status === 'confirmed' && deal1.dealCents === 2000000 && deal1.feeRateBp === 50 && deal1.feeCents === 10000 && deal1.feeStatus === 'accrued-demo' && deal1.buyerId === 'u-13800138000' && deal1.merchantId === 'u-13700137000', JSON.stringify(deal1));
check('成交价历史写入（cat-snack/箱/100000）', gov.getPriceHistory({ categoryId: 'cat-snack', unit: '箱' }).some((p) => p.demandId === r1Id && p.priceCents === 100000));
check('企业成交量统计累计', gov.getEnterpriseProfile('u-13700137000').volumeCents === 2000000);
check('非长期协议不生成 longTermAgreements', gov.getLongTermAgreements().data.items.filter((a) => a.demandId === r1Id).length === 0);

/* --- 必需品提案护栏（hooks） --- */
await login('13700137000', 'factory');
const claimE = await bounty.claimBounty(e2Id);
check('必需品认领无需保证金', claimE.ok === true, JSON.stringify(claimE.error));
const pBelow = await bounty.submitProposal(e2Id, { priceCents: 6000, qty: 10000, deliveryDays: 3, costCents: 6500 });
check('hook：报价低于成本 → GOV_BELOW_COST 且不消耗提案次数', pBelow.ok === false && pBelow.error.code === 'GOV_BELOW_COST' && pBelow.error.field === 'priceCents', JSON.stringify(pBelow.error));
const pMargin = await bounty.submitProposal(e2Id, { priceCents: 1000, qty: 10000, deliveryDays: 3, costCents: 800 });
check('hook：毛利 20% → GOV_MARGIN_CAP', pMargin.ok === false && pMargin.error.code === 'GOV_MARGIN_CAP', JSON.stringify(pMargin.error));
const pOk1 = await bounty.submitProposal(e2Id, { priceCents: 7000, qty: 10000, deliveryDays: 3, costCents: 6000 });
check('hook：毛利率 14.29% ≤15% → 提案成功并记成本/毛利', pOk1.ok === true && (() => { const m = gov.getProposalMeta(e2Id, pOk1.data.proposal.id); return m && m.costCents === 6000 && m.marginBp === 1429 && m.costUndisclosed === false; })(), JSON.stringify(pOk1.error));
const pIds = pOk1.data.proposal.id;
await login('13800138000');
const accE = await bounty.acceptProposal(e2Id, pIds);
const provE = accE.ok ? gov.getLedger({ includeVoid: true }).data.items.find((d) => d.demandId === e2Id) : null;
check('R5 必需品 accept 只 provisional（feeCents=0、无价格历史、volume 仍只含前单）', accE.ok === true && provE && provE.status === 'provisional' && provE.feeRateBp === 0 && provE.feeCents === 0 && gov.getPriceHistory({ demandId: e2Id }).length === 0);
const finE = accE.ok ? gov.finalizeDeal({ demandId: e2Id, atMs: Date.now() }) : null;
const dealE = finE && finE.ok ? finE.data.deal : null;
check('hook：必需品成交最终化后 0 服务费（即使金额 ¥700,000；confirmed/accrued-demo）', accE.ok === true && dealE && dealE.status === 'confirmed' && dealE.dealCents === 70000000 && dealE.feeRateBp === 0 && dealE.feeCents === 0 && dealE.feeStatus === 'accrued-demo', JSON.stringify(dealE));
check('成交价历史写入必需品（参考价随模拟时钟）', gov.getReferencePrice({ categoryId: 'cat-staple', unit: '斤' }) && gov.getReferencePrice({ categoryId: 'cat-staple', unit: '斤' }).priceCents === 7000);
/* 第二条必需品需求：不填成本 → GOV_COST_REQUIRED；填成本后报价高于参考价 7000 +5% → highPrice 标记 */
const e3 = await bounty.publishBounty({ title: '治理测试 · 必需品成本未公开', categoryId: 'cat-staple', targetQty: 10, targetUnit: '斤', targetPriceCents: 8000 });
check('再发一条必需品需求', e3.ok === true, JSON.stringify(e3.error));
await login('13700137000', 'factory');
const e3Claim = await bounty.claimBounty(e3.data.demand.id);
const pNoCost = await bounty.submitProposal(e3.data.demand.id, { priceCents: 8000, qty: 10, deliveryDays: 4 });
check('hook：必需品不填成本 → fail GOV_COST_REQUIRED 且不写提案/元数据', e3Claim.ok === true && pNoCost.ok === false && pNoCost.error.code === 'GOV_COST_REQUIRED' && pNoCost.error.field === 'costCents' && (() => { const d = gov.getDemandMeta(e3.data.demand.id); return gov.listReviews().data.items.every((r) => r.demandId !== e3.data.demand.id) && d && gov.getPriceHistory({ demandId: e3.data.demand.id }).length === 0; })(), JSON.stringify(pNoCost.error));
const pWithCost = await bounty.submitProposal(e3.data.demand.id, { priceCents: 8000, qty: 10, deliveryDays: 4, costCents: 7000 });
check('hook：补填成本后提案成功（毛利 12.5% ≤15%）且记 highPrice 标记（高于参考价 7000 +5%）', pWithCost.ok === true && (() => { const m = gov.getProposalMeta(e3.data.demand.id, pWithCost.data.proposal.id); return m && m.costCents === 7000 && m.marginBp === 1250 && m.costUndisclosed === false && m.flags.includes('highPrice'); })(), JSON.stringify(pWithCost.error || gov.getProposalMeta(e3.data.demand.id, pWithCost.ok ? pWithCost.data.proposal.id : '')));

/* --- 长期协议（30 天锁价锁量）hooks --- */
await login('13800138000');
const lt = await bounty.publishBounty({ title: '治理测试 · 长期零食协议', description: '勾选长期协议（真实承诺：3个月/月量1箱）', categoryId: 'cat-snack', targetQty: 1, targetUnit: '箱', targetPriceCents: 100000, region: '上海市', longTerm: true, termDays: 30, longTermMonths: 3, monthlyQty: 1 });
check('长期需求可发布（勾选 longTerm）', lt.ok === true, JSON.stringify(lt.error));
const ltId = lt.data.demand.id;
const ltMeta = gov.getDemandMeta(ltId);
check('sidecar 记录 longTerm/termDays=30（旧需求对象不加字段）', ltMeta && ltMeta.longTerm === true && ltMeta.termDays === 30 && !Object.prototype.hasOwnProperty.call(lt.data.demand, 'longTerm'));
await login('13700137000', 'factory');
const ltClaim = await bounty.claimBounty(ltId);
const ltProp = await bounty.submitProposal(ltId, { priceCents: 100000, qty: 1, deliveryDays: 3, note: '长期锁价' });
check('长期需求认领+提案成功（目标额 ¥1,000 <¥10,000 不要求保证金）', ltClaim.ok === true && ltProp.ok === true, JSON.stringify(ltProp.error));
await login('13800138000');
const ltAcc = await bounty.acceptProposal(ltId, ltProp.data.proposal.id);
const ltProv = ltAcc.ok ? gov.getLedger({ includeVoid: true }).data.items.find((d) => d.demandId === ltId) : null;
const ltFin = ltAcc.ok ? gov.finalizeDeal({ demandId: ltId, atMs: Date.now() }) : null;
const ltDeal = ltFin && ltFin.ok ? ltFin.data.deal : null;
check('R5 长期协议接受 provisional（feeCents=0、quote 20bp ¥2.00）→ finalize 转正后 confirmed：非必需 20bp、¥1,000 → ¥2.00 服务费', ltProv && ltProv.status === 'provisional' && ltProv.feeCents === 0 && ltProv.quotedFeeCents === 200 && ltDeal && ltDeal.status === 'confirmed' && ltDeal.longTerm === true && ltDeal.termDays === 30 && ltDeal.feeRateBp === 20 && ltDeal.feeCents === 200, JSON.stringify(ltDeal || ltProv));
const ltAgreement = gov.getLongTermAgreements().data.items.find((a) => a.demandId === ltId);
check('生成 longTermAgreements（30 天锁量锁价）', ltAgreement && ltAgreement.termDays === 30 && ltAgreement.endsAt - ltAgreement.startsAt === 30 * DAY && ltAgreement.priceCents === 100000 && ltAgreement.lockedQty === 1 && ltAgreement.status === 'active');

/* --- 用户限购 / 异常复核 --- */
for (let i = 1; i <= 10; i += 1) {
  const r = await bounty.publishBounty({ title: '治理限购测试 ' + i, categoryId: 'cat-snack', targetQty: 1, targetUnit: '件', targetPriceCents: 1000 });
  if (!r.ok) check('第 ' + (i + 1) + ' 单非必需（≤12）应允许', false, JSON.stringify(r.error));
}
const risk12 = gov.getBuyerRisk('u-13800138000');
check('近 30 天非必需累计 12 单（1 大额 + 11 小额）', risk12.orders30 === 12, JSON.stringify({ orders30: risk12.orders30, amount: risk12.amount30Cents }));
check('近 7 天 ≥4 单 → 标记异常复核', risk12.orders7 >= 4 && risk12.shortWindowFlag === true && gov.listReviews().data.items.some((r) => r.type === 'buyerVelocity' && r.buyerId === 'u-13800138000'));
const r13 = await bounty.publishBounty({ title: '治理限购测试 13', categoryId: 'cat-snack', targetQty: 1, targetUnit: '件', targetPriceCents: 1000 });
check('第 13 单非必需 → 拒绝发布 GOV_BUYER_ORDER_LIMIT', r13.ok === false && r13.error.code === 'GOV_BUYER_ORDER_LIMIT', JSON.stringify(r13.error));
const essAfter = await bounty.publishBounty({ title: '治理测试 · 限购后必需品仍可发', categoryId: 'cat-fresh', targetQty: 2, targetUnit: '斤', targetPriceCents: 500 });
check('用户限购只限非必需；必需品不设限', essAfter.ok === true, JSON.stringify(essAfter.error));
const buyerReview = gov.listReviews({ status: 'pending' }).data.items.find((r) => r.type === 'buyerVelocity');
check('复核队列：buyerVelocity 待处理可列出', Boolean(buyerReview) && buyerReview.status === 'pending');
const buyerResolved = gov.resolveReview(buyerReview.id, 'resolved', '演示：人工核对为正常家庭采购');
check('复核处理后可出队', buyerResolved.ok === true && gov.listReviews({ status: 'pending' }).data.items.every((r) => r.id !== buyerReview.id));

/* --- 用户金额上限 --- */
const f2 = await freshEnv();
check('切换干净环境', f2.r.ok === true);
const big1 = await bounty.publishBounty({ title: '治理金额测试 A', categoryId: 'cat-digital', targetQty: 3, targetUnit: '件', targetPriceCents: 10000000 });
check('首笔 ¥300,000（<¥500,000）可发布', big1.ok === true, JSON.stringify(big1.error));
const big2 = await bounty.publishBounty({ title: '治理金额测试 B', categoryId: 'cat-digital', targetQty: 3, targetUnit: '件', targetPriceCents: 10000000 });
check('累计超 ¥500,000 → 拒绝发布 GOV_BUYER_AMOUNT_LIMIT', big2.ok === false && big2.error.code === 'GOV_BUYER_AMOUNT_LIMIT', JSON.stringify(big2.error));
const essentialBig = await bounty.publishBounty({ title: '治理金额测试 · 必需品豁免', categoryId: 'cat-home', targetQty: 100, targetUnit: '件', targetPriceCents: 10000000 });
check('必需品即使超过金额上限也不受用户限购约束', essentialBig.ok === true, JSON.stringify(essentialBig.error));

console.log('\n[7] 年度封顶 / 年度结算 / 返还分配');
const f3 = await freshEnv();
check('结算干净环境', f3.r.ok === true);
/* 年度封顶：单笔 ¥300,000 → 20bp=¥600 → 单笔封顶 ¥500；40 笔 = ¥20,000 年度封顶，第 41 笔不再计费 */
const CAP_AT = T0 - 400 * DAY; // 2025 年，避免混入 2026 年度结算
for (let i = 0; i < 40; i += 1) gov.recordDeal({ demandId: 'DM-CAP-' + i, categoryId: 'cat-snack', unit: '箱', priceCents: 100000, qty: 300, buyerId: 'u-b-cap', merchantId: 'u-m-cap', title: '封顶测试', atMs: CAP_AT });
const ledger40 = gov.getLedger({ merchantId: 'u-m-cap', year: 2025 }).data;
check('单笔封顶生效：每笔 ¥500（feeCapped）', ledger40.items.every((d) => d.feeCents === 50000 && d.feeCapped === true));
check('企业年度累计 ¥20,000', ledger40.summary.feeCents === 2000000);
const capped41 = gov.recordDeal({ demandId: 'DM-CAP-40', categoryId: 'cat-snack', unit: '箱', priceCents: 100000, qty: 300, buyerId: 'u-b-cap', merchantId: 'u-m-cap', title: '封顶测试', atMs: CAP_AT });
check('年度封顶后第 41 笔费用为 0 且标记年度封顶', capped41.ok === true && capped41.data.deal.feeCents === 0 && capped41.data.deal.feeCapped === true && capped41.data.deal.feeCapReason.includes('年度封顶'));

/* 年度结算：A 成交 ¥5,000（30bp=¥15）；B 成交 ¥15,000（50bp=¥75）；去年旧单不计入 */
gov.recordDeal({ demandId: 'DM-ST-A', categoryId: 'cat-snack', unit: '箱', priceCents: 500000, qty: 1, buyerId: 'u-buyer-a', merchantId: 'u-m-settle', title: '结算 A', atMs: T0 });
gov.recordDeal({ demandId: 'DM-ST-B', categoryId: 'cat-snack', unit: '箱', priceCents: 500000, qty: 3, buyerId: 'u-buyer-b', merchantId: 'u-m-settle', title: '结算 B', atMs: T0 });
gov.recordDeal({ demandId: 'DM-ST-OLD', categoryId: 'cat-snack', unit: '箱', priceCents: 500000, qty: 2, buyerId: 'u-buyer-a', merchantId: 'u-m-settle', title: '去年旧单', atMs: T0 - 400 * DAY });
const st = gov.settleAnnual({ year: 2026, atMs: T0 });
const s = st.data.settlement;
check('settleAnnual 可执行并返回结算快照', st.ok === true && s.year === 2026 && s.demo === undefined && s.assumptions.demo === true);
eq('服务费收入 ¥90（1500+7500 分）', s.feeIncomeCents, 9000);
eq('演示运营成本 = 服务费 50% → ¥45', s.operatingCostCents, 4500);
eq('盈余 = 收入 − 成本 → ¥45', s.surplusCents, 4500);
eq('返还池 = 盈余 60% → ¥27（按交易额返买家）', s.returnPoolCents, 2700);
eq('平台自留 = 盈余 40% → ¥18（≤40%）', [s.platformRetainCents, s.platformRetainBp], [1800, 4000]);
eq('按交易额比例分配：A ¥5,000→¥6.75，B ¥15,000→¥20.25', s.allocations.map((a) => [a.buyerId, a.volumeCents, a.returnCents]), [['u-buyer-b', 1500000, 2025], ['u-buyer-a', 500000, 675]]);
check('分配总额恰等于返还池（无分厘误差）', s.allocations.reduce((sum, a) => sum + a.returnCents, 0) === s.returnPoolCents && s.platformRetainCents + s.returnPoolCents === s.surplusCents);
check('结算附运营成本/返还/公积金公益金风险准备演示假设说明', s.assumptions.operatingCostRule.includes('演示假设') && s.assumptions.returnRule.includes('返还买家') && s.assumptions.reserveNote.includes('公积金') && s.assumptions.reserveNote.includes('公益金') && s.assumptions.reserveNote.includes('风险准备'));
check('结算快照落 sidecar（getSettlements）', gov.getSettlements().length === 1 && gov.getSettlements()[0].id === s.id);
const st2 = gov.settleAnnual({ year: 2026, atMs: T0 });
check('重复年度结算生成新快照（不覆盖旧记录）', st2.ok === true && st2.data.settlement.id !== s.id && gov.getSettlements().length === 2);
const stZero = gov.settleAnnual({ year: 2030, atMs: T0 });
check('无成交年度：全 0、无分配、不报错', stZero.ok === true && stZero.data.settlement.feeIncomeCents === 0 && stZero.data.settlement.returnPoolCents === 0 && stZero.data.settlement.allocations.length === 0);
const sum = gov.getGovernanceSummary();
check('getGovernanceSummary 汇总可用（台账/待复核/协议/价格样本）', sum.ledgerDeals >= 44 && sum.feeCents > 0 && sum.agreements === 0 && sum.priceSamples === sum.ledgerDeals && Boolean(sum.demoNotice));
gov.setSimClock && clock.clearSimClock();

console.log('');
if (failures.length) {
  console.log('FAIL governance：' + passed + ' passed, ' + failures.length + ' failed');
  failures.forEach((item) => console.log('   - ' + item));
  process.exit(1);
}
console.log('OK governance：' + passed + ' assertions passed');
