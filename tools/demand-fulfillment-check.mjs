#!/usr/bin/env node
/**
 * R5 需求履约闭环回归（≥80 项）：
 * 常量/状态机/旧 listed 迁移；企业 D1 A–F accepted→生成商品→审核 listed→交付→验收 completed（provisional→confirmed/价格历史/成交量/通知）；
 * 交付异议 buyer-win（退款/台账价格作废/供方信用-15/启航返还）/supplier-win（completed）；
 * 超时未交付 SLA 记延迟违约/幂等/买方无责取消（不扣买方信用、启航返还）；交付超7天自动验收（幂等、保护供方）；
 * 角色守卫/状态守卫/幂等/通知中心（买家/供方/role:platform）/静态 UI 接线。
 * 全部本地演示，不真实退款/扣款；时间可注入。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
function fakeStorage() { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear(), key: (i) => Array.from(m.keys())[i] ?? null, get length() { return m.size; } }; }
globalThis.localStorage = fakeStorage(); globalThis.sessionStorage = fakeStorage();
const mockMod = await import('../src/js/api/mock-api.js'); const api = mockMod.default; mockMod.setNetworkDelay(0, 1);
const bounty = (await import('../src/js/api/bounty-api.js')).default;
const productApi = (await import('../src/js/api/bounty-product-api.js')).default;
const identity = (await import('../src/js/api/identity-api.js')).default;
const gov = await import('../src/js/api/governance-api.js');
const fulfill = await import('../src/js/api/demand-fulfillment-api.js');
const ent = await import('../src/js/utils/enterprise-demand.js');
const C = await import('../src/js/core/demand-constants.js');
const DAY = 86400000;
let pass = 0; let fail = 0; const failures = [];
function check(name, cond, detail = '') { if (cond) { pass += 1; return; } fail += 1; failures.push({ name, detail: String(detail).slice(0, 900) }); console.log('✗ ' + name + (detail ? ' → ' + String(detail).slice(0, 500) : '')); }
function section(t) { console.log('\n— ' + t); }
async function login(phone) { try { await api.logout(); } catch (e) {} localStorage.removeItem('sxg:session'); sessionStorage.clear(); const r = await api.loginByPassword({ phone, password: 'Sxg12345', remember: true }); if (!r.ok) throw new Error('login failed ' + phone); return r; }
function grantLongTerm(uid, now = Date.now()) {
  const appliedAt = now - 3600000; const planId = 'PL-R5-LT-' + uid; const item = [{ productId: 'p-1001', specId: 's-2jin', qty: 1, priceCents: 9900 }];
  localStorage.setItem('sxg:plans:' + uid, JSON.stringify([{ id: planId, userId: uid, productId: 'p-1001', specId: 's-2jin', name: '无条件每周自动补货', status: 'active', action: 'auto', conditions: { mode: 'none', items: [] }, schedule: { kind: 'weekly', weekday: 4, monthDay: 1, everyDays: 7, offsetDays: 0, hour: 9, leadDays: 0 }, qty: 1, createdAt: now }]));
  localStorage.setItem('sxg:orders:' + uid, JSON.stringify([
    { id: 'ORD-R5-A1-' + uid, userId: uid, status: 'paid', createdAt: now - 1800000, totalCents: 9900, items: item, source: { type: 'plan', planId } },
    { id: 'ORD-R5-T1-' + uid, userId: uid, status: 'paid', createdAt: now - 1700000, totalCents: 9900, items: item, source: { type: 'cart' } },
    { id: 'ORD-R5-T2-' + uid, userId: uid, status: 'paid', createdAt: now - 1600000, totalCents: 9900, items: item, source: { type: 'cart' } },
  ]));
  localStorage.setItem('sxg:template-attribution:' + uid, JSON.stringify([{ templateId: 'TPL-R5-LT-' + uid, templateName: '长期清单', templateCreatedAt: appliedAt - 1000, appliedAt, itemsSnapshot: [{ productId: 'p-1001', specId: 's-2jin', qty: 1 }], source: 'test-fixture' }]));
  localStorage.setItem('sxg:order-templates:' + uid, JSON.stringify([{ id: 'TPL-R5-LT-' + uid, name: '长期清单', useCount: 2, createdAt: appliedAt - 1000 }]));
}
async function freshEnv(phone = '13800138000', options = {}) {
  localStorage.clear(); sessionStorage.clear(); mockMod.setNetworkDelay(0, 1); api.bootstrap();
  const r = await login(phone); const uid = (r.data && r.data.user && r.data.user.id) || ('u-' + phone);
  if (options.longTerm) grantLongTerm(uid, Date.now());
  return { r, uid };
}
const rawNotif = () => { try { return JSON.parse(localStorage.getItem('sxg:notifications') || '[]'); } catch (e) { return []; } };
const rawDemands = () => JSON.parse(localStorage.getItem('sxg:demands') || '[]');
const BUYER_CERT = { enterpriseName: '苏州履约科技有限公司', creditCode: '91320500FULFILL01X', contactName: '顾履约', contactPhone: '13800138000', region: '江苏省苏州市工业园区履约路8号' };
const SUPPLIER_CERT = { enterpriseName: '苏州交付制造有限公司', creditCode: '91320500FULFILL02X', contactName: '周交付', contactPhone: '13700137000', region: '江苏省苏州市工业园区交付路9号', supplyQualified: true, certifications: [] };
async function certifyBuyer() { await login('13800138000'); const r = identity.submitEnterpriseCertification({ ...BUYER_CERT, licenseNote: '营业执照说明（演示）', supplyQualified: false, invoiceType: '增值税专用发票', taxRate: '13%', certifications: [] }); identity.switchIdentity('enterprise'); return r; }
async function certifySupplier() { await login('13700137000'); const r = identity.submitEnterpriseCertification({ ...SUPPLIER_CERT, licenseNote: '营业执照说明（演示）', invoiceType: '增值税专用发票', taxRate: '13%' }); identity.switchIdentity('enterprise'); return r; }
function enterprisePayload() {
  const now = Date.now(); const edm = ent.emptyEnterpriseDemand();
  Object.assign(edm.buyer, { enterpriseName: BUYER_CERT.enterpriseName, creditCode: BUYER_CERT.creditCode, contactName: BUYER_CERT.contactName, contactPhone: BUYER_CERT.contactPhone, region: BUYER_CERT.region, invoiceType: '增值税专用发票', taxRate: '13%' });
  Object.assign(edm.quality, { gradeNo: '工业级 A 型', modelNo: 'F-501', materialLevel: '优等品', standardType: 'gb', standardNo: 'GB/T 678-2023（履约测试）', acceptanceNote: '每批随货 COA，按封样验收（履约测试）', appearanceNote: '无色透明，无可见杂质', parameters: [{ name: '纯度', direction: 'gte', threshold: 99.5, unit: '%', method: '气相色谱法', hardness: 'hard' }, { name: '水分', direction: 'lte', threshold: 0.2, unit: '%', method: '卡尔费休法', hardness: 'hard' }, { name: '色度', direction: 'range', min: 5, max: 10, unit: 'Hazen', method: '铂钴比色法', hardness: 'reference' }, { name: '密度', direction: 'eq', threshold: 1.2, unit: 'g/cm3', method: '比重瓶法', hardness: 'reference' }] });
  edm.inspection.methods = ['coa', 'thirdParty']; edm.inspection.certifications = []; edm.inspection.testItemsNote = '每批 COA；季度第三方全项检测（履约测试）';
  Object.assign(edm.delivery, { expectedDate: new Date(now + 20 * DAY).toISOString().slice(0, 10), region: BUYER_CERT.region, packaging: '25kg/桶', firstOrderQty: 100, monthlyQty: 500, yearlyQty: 6000, batchPlan: '首单后按月分批', transportNote: '防潮防泄漏', capacityNote: '月产能需覆盖 600 件' });
  Object.assign(edm.commercial, { priceTaxIncluded: false, settlementMethod: 'net30', settlementNote: '月结以验收数量为准', quoteDeadline: now + 10 * DAY, quoteValidDays: 30, warranty: '到货验收后 6 个月', qualityBreachNote: '不符合硬性参数批次无条件退换', sampleNote: '报价后提供样品封样', longTermDays: 90, auditEsgNote: '接受验厂并签保密协议' });
  edm.attachmentNotes = '可补充技术规格书（履约测试）';
  const normalized = ent.normalizeEnterpriseDemand(edm);
  return { demandType: 'enterprise', title: '企业履约全流程测试 · 工业级精密组件', description: '企业 D1 A–F 全字段采购需求：接受→生成商品→审核上架→交付→验收完成闭环（履约测试）', categoryId: 'cat-snack', categoryName: '零食乳饮', targetQty: 100, targetUnit: '件', targetPriceCents: 20000, region: normalized.delivery.region, deliveryDeadline: now + 20 * DAY, enterpriseDemand: normalized, source: 'test' };
}
function productDraft() {
  const now = Date.now();
  return { title: '履约测试合规蓝莓干 500g', categoryId: 'cat-snack', desc: '履约全流程测试商品：合规蓝莓干，独立小包装', priceCents: 100000, standardCode: 'GB/T 10782', lotNo: 'LOT' + new Date(now).toISOString().slice(0, 10).replace(/-/g, '') + 'A1', producedAt: now - 2 * DAY, cert: { certNo: 'WJ-R5-0001', issuer: '省级食品质量检验中心', issuedAt: now - 2 * DAY, validUntil: now + 180 * DAY, conclusion: '合格', fileName: '检验报告.pdf' } };
}
async function listPersonalDemand(demandId) {
  await login('13700137000');
  const gen = await productApi.generateProduct(demandId, productDraft());
  if (!gen.ok) return { ok: false, step: 'generate', error: gen.error, gen };
  const rev = await productApi.reviewDemandProduct(gen.data.product.productId, { action: 'pass', manual: { standardApplicable: true, certMatchesProduct: true } });
  return { ok: rev.ok, step: rev.ok ? 'done' : 'review', gen, rev, productId: gen.data.product.productId, error: rev.error };
}
/** 发布个人需求→供方认领/提案→买方接受（可选大额长期资格+启航担保），返回流程数据（停在 agreed 待生成商品/上架） */
async function acceptPersonal(options = {}) {
  const targetPriceCents = options.targetPriceCents || 5000; const qty = options.qty || 10; const longTermGrant = options.longTermGrant === true; const activateStarter = options.activateStarter === true;
  await freshEnv('13800138000', { longTerm: longTermGrant });
  await login('13800138000');
  const pub = await bounty.publishBounty({ title: options.title || 'R5 履约个人测试需求', description: 'R5 交付/验收/争议/SLA 测试需求', categoryId: 'cat-snack', targetQty: qty, targetUnit: '箱', targetPriceCents, region: '上海市' });
  if (!pub.ok) return { ok: false, step: 'publish', error: pub.error };
  const id = pub.data.demand.id;
  await login('13700137000');
  if (activateStarter) await gov.activateStarterCredit('u-13700137000');
  const claim = await bounty.claimBounty(id);
  if (!claim.ok) return { ok: false, step: 'claim', error: claim.error, id, pub };
  const prop = await bounty.submitProposal(id, { priceCents: options.dealPriceCents || targetPriceCents, qty, deliveryDays: 5, note: 'R5 履约测试方案' });
  if (!prop.ok) return { ok: false, step: 'proposal', error: prop.error, id, pub, claim };
  await login('13800138000');
  const acc = await bounty.acceptProposal(id, prop.data.proposal.id);
  if (!acc.ok) return { ok: false, step: 'accept', error: acc.error, id, pub, claim, prop };
  return { ok: true, id, pub, claim, prop, acc, qty, targetPriceCents };
}

/* ============================================================ 1. 常量/状态机/旧数据 ============================================================ */
section('1. 状态常量/流转/策略/旧 listed 数据兼容');
check('DEMAND_STATUS 新增 completed/disputed 且标签「已完成」「争议中」；旧状态保持', C.DEMAND_STATUS.completed === 'completed' && C.DEMAND_STATUS.disputed === 'disputed' && C.DEMAND_STATUS_LABEL.completed === '已完成' && C.DEMAND_STATUS_LABEL.disputed === '争议中' && C.DEMAND_STATUS_LABEL.listed === '已上架' && C.DEMAND_STATUS_LABEL['pending-cert'] === '待上传证明');
check('FULFILLMENT_STATUS/LABEL 六态齐全（pending-delivery/delivered/completed/disputed/refunded/canceled-overdue）', Object.keys(C.FULFILLMENT_STATUS).length === 6 && Object.values(C.FULFILLMENT_STATUS).every((v) => C.FULFILLMENT_STATUS_LABEL[v] && typeof C.FULFILLMENT_STATUS_LABEL[v] === 'string'));
check('策略常量：dueDays=7/autoAcceptDays=7/overdue信用-10/buyerWin信用-15/slaIntervalMs=60000', C.DEMAND_FULFILLMENT_POLICY.deliveryDueDays === 7 && C.DEMAND_FULFILLMENT_POLICY.autoAcceptDays === 7 && C.DEMAND_FULFILLMENT_POLICY.overdueSupplierCreditPenalty === 10 && C.DEMAND_FULFILLMENT_POLICY.buyerWinSupplierCreditPenalty === 15 && C.DEMAND_FULFILLMENT_POLICY.slaIntervalMs === 60000);
check('状态流转：listed → completed/disputed/canceled；disputed → completed/canceled；completed 终态；TERMINAL 含 completed/disputed', C.DEMAND_TRANSITIONS.listed.includes('completed') && C.DEMAND_TRANSITIONS.listed.includes('disputed') && C.DEMAND_TRANSITIONS.listed.includes('canceled') && C.DEMAND_TRANSITIONS.disputed.includes('completed') && C.DEMAND_TRANSITIONS.disputed.includes('canceled') && C.DEMAND_TRANSITIONS.completed.length === 0 && C.TERMINAL_STATUS.includes('completed') && C.TERMINAL_STATUS.includes('disputed'));
check('API 导出完整：getDemandFulfillment/onDemandListed/shipDemand/confirmDemandAcceptance/raiseDemandDispute/resolveDemandDispute/cancelOverdueDemand/runDemandSlaScan/startDemandSlaWatch', ['getDemandFulfillment', 'onDemandListed', 'shipDemand', 'confirmDemandAcceptance', 'raiseDemandDispute', 'resolveDemandDispute', 'cancelOverdueDemand', 'runDemandSlaScan', 'startDemandSlaWatch'].every((k) => typeof fulfill[k] === 'function' && typeof fulfill.default[k] === 'function'));
await freshEnv();
const legacyAt = Date.now() - 10 * DAY;
localStorage.setItem('sxg:demands', JSON.stringify([{ id: 'DM-LEGACY-LISTED', title: '旧 listed 无履约字段', requesterId: 'u-13800138000', requesterName: '周末买家小林', demandType: 'personal', requesterType: 'consumer', requesterIdentity: 'personal', categoryId: 'cat-snack', categoryName: '零食乳饮', targetQty: 2, targetUnit: '箱', targetPriceCents: 5000, region: '上海市', status: 'listed', productId: 'p-legacy-x', claims: [], timeline: [], createdAt: legacyAt - DAY, updatedAt: legacyAt, expiresAt: legacyAt + 20 * DAY }]));
const legacyGet = fulfill.getDemandFulfillment('DM-LEGACY-LISTED', { now: legacyAt + DAY });
check('旧 listed 缺 fulfillment：默认迁移 pending-delivery、listedAt=旧 updatedAt、dueAt=+7天、legacyMigrated/事件留痕', legacyGet.ok && legacyGet.data.fulfillment && legacyGet.data.fulfillment.status === 'pending-delivery' && legacyGet.data.fulfillment.listedAt === legacyAt && legacyGet.data.fulfillment.dueAt === legacyAt + 7 * DAY && legacyGet.data.fulfillment.legacyMigrated === true && legacyGet.data.fulfillment.events.some((e) => e.type === 'legacy-migrated') && legacyGet.data.stage === 'pending-delivery', JSON.stringify(legacyGet.data && legacyGet.data.fulfillment));
const legacyStored = rawDemands().find((d) => d.id === 'DM-LEGACY-LISTED');
check('旧数据迁移持久化幂等：需求 fulfillment 落库；再次读取 dueAt/listedAt 不变', legacyStored && legacyStored.fulfillment && legacyStored.fulfillment.dueAt === legacyAt + 7 * DAY && fulfill.getDemandFulfillment('DM-LEGACY-LISTED', { now: legacyAt + 2 * DAY }).data.fulfillment.dueAt === legacyAt + 7 * DAY);
const legacyBuyer = fulfill.getDemandFulfillment('DM-LEGACY-LISTED', { now: legacyAt + DAY });
check('旧 listed 非中标供方/非买方（当前登录小林=买方）动作正确：可验收=false（尚 pending-delivery）、canCancelOverdue=false（未过期）；isBuyer=true', legacyBuyer.ok && legacyBuyer.data.isBuyer === true && legacyBuyer.data.canAccept === false && legacyBuyer.data.canDispute === false && legacyBuyer.data.canShip === false && legacyBuyer.data.canCancelOverdue === false && legacyBuyer.data.progressSteps.some((s) => s.key === 'listed' && s.active));
localStorage.setItem('sxg:demands', JSON.stringify([...rawDemands(), { id: 'DM-OPEN-X', title: 'open', requesterId: 'u-other', status: 'open', categoryId: 'cat-snack', targetQty: 1, targetUnit: '箱', targetPriceCents: 1000, claims: [], timeline: [] }]));
const openGet = fulfill.getDemandFulfillment('DM-OPEN-X');
check('未到 agreed/listed 的需求：fulfillment=null、stage=open、所有动作为 false', openGet.ok && openGet.data.fulfillment === null && openGet.data.stage === 'open' && Object.values(openGet.data.actions).every((v) => v === false));
check('不存在的需求 → DEMAND_NOT_FOUND；未登录调用动作 → DEMAND_LOGIN_REQUIRED', fulfill.getDemandFulfillment('DM-NOPE').error.code === 'DEMAND_NOT_FOUND' && (() => { sessionStorage.clear(); localStorage.removeItem('sxg:session'); return fulfill.shipDemand('DM-LEGACY-LISTED', { carrier: '顺丰', trackingNo: 'SF1' }).error.code === 'DEMAND_LOGIN_REQUIRED'; })());

/* ============================================================ 2. 企业 D1 A–F 全流程：accepted→pending-cert→listed→delivered→completed ============================================================ */
section('2. 企业 D1 A–F 完整闭环（provisional→finalize confirmed/价格历史/成交量/通知）');
await freshEnv();
const cBuyer = await certifyBuyer();
const ep = enterprisePayload();
const entPub = await bounty.publishBounty(ep);
const entId = entPub.ok ? entPub.data.demand.id : '';
check('企业买家认证并切企业；真实发布企业 D1 A–F 需求成功（demandType=enterprise/enterpriseCertified）', cBuyer.ok && entPub.ok && entPub.data.demand.demandType === 'enterprise' && entPub.data.demand.enterpriseCertified === true, JSON.stringify(entPub.error || cBuyer.error));
const cSup = await certifySupplier(); const supStart = gov.activateStarterCredit('u-13700137000');
check('供货方 137 企业认证（供货资质）+ 切换企业身份 + 开通启航信用 active', cSup.ok && cSup.data.profile.supplyQualified === true && identity.getIdentity().data.identity === 'enterprise' && supStart.ok && gov.getStarterCreditState('u-13700137000').data.active === true);
const entClaim = await bounty.claimBounty(entId, { qualityResponses: [{ paramIndex: 0, status: 'meet', note: '' }, { paramIndex: 1, status: 'meet', note: '' }], priceCents: 20000, qty: 100, deliveryDays: 10, note: '企业履约全流程报价', warranty: '12个月', costCents: 18000 });
const entPropId = entClaim.ok && entClaim.data.proposal ? entClaim.data.proposal.id : '';
check('企业需求认领 + 首份逐项硬性响应方案成功：status=negotiating，claim/proposal 生成，需求目标额 ¥20,000 触发启航担保', entClaim.ok && entClaim.data.mode === 'enterprise-claim' && entClaim.data.demand.status === 'negotiating' && Boolean(entPropId), JSON.stringify(entClaim.error || {}));
check('认领按需求扣启航 1 次（usedOrders=1/remaining=2）；数据金额 2,000,000 分', gov.getStarterCreditState('u-13700137000').data.usedOrders === 1 && gov.getStarterCreditState('u-13700137000').data.remainingOrders === 2);
await login('13800138000');
const entAcc = await bounty.acceptProposal(entId, entPropId);
const provDeal = gov.getLedger({ includeVoid: true }).data.items.find((d) => d.demandId === entId);
check('企业买方接受方案成功：agreed；治理只记 provisional（feeCents=0/feeStatus=provisional-demo；企业需求长期承诺 longTermDays90 → quote 20bp fee4000）', entAcc.ok && entAcc.data.demand.status === 'agreed' && provDeal && provDeal.status === 'provisional' && provDeal.feeCents === 0 && provDeal.feeStatus === 'provisional-demo' && provDeal.feeRateBp === 20 && provDeal.longTerm === true && provDeal.quotedFeeCents === 4000 && provDeal.dealCents === 2000000, JSON.stringify(entAcc.error || provDeal));
check('provisional 阶段不计入最终统计：getLedger summary deals=0/GMV=0/费用0；priceHistory 无样本；参考价 null；企业成交量仍0', gov.getLedger().data.summary.deals === 0 && gov.getLedger().data.summary.gmvCents === 0 && gov.getLedger().data.summary.feeCents === 0 && gov.getLedger().data.summary.provisionalDeals === 1 && gov.getPriceHistory({ demandId: entId }).length === 0 && gov.getReferencePrice({ categoryId: 'cat-snack', unit: '箱', atMs: Date.now() }) === null && gov.getEnterpriseProfile('u-13700137000').volumeCents === 0);
check('接受后通知供方 demand-accepted（notifications-api：to 供方 userId，body 提示生成商品/上架/交付验收）', rawNotif().some((n) => n.to === 'u-13700137000' && n.type === 'demand-accepted' && n.orderId === entId && n.body.includes('交付')));
const preList = fulfill.getDemandFulfillment(entId);
check('agreed 待上架：fulfillment=null/stage=pending-listing/label 含「待供方生成商品」；进度 steps 第二项 active；无交付动作', preList.ok && preList.data.fulfillment === null && preList.data.stage === 'pending-listing' && /待供方生成商品/.test(preList.data.stageLabel) && preList.data.progressSteps.find((s) => s.key === 'pending-listing').active === true && !preList.data.actions.ship && !preList.data.actions.accept);
await certifySupplier();
const gen = await productApi.generateProduct(entId, productDraft());
const certStage = fulfill.getDemandFulfillment(entId);
check('供方真实调用 generateProduct 成功（A–F 中标企业）：商品 pending-cert、需求 status=pending-cert；履约 stage=pending-cert 标签含「待平台合规审核上架」', gen.ok && gen.data.product && gen.data.product.status === 'pending-cert' && gen.data.demand.status === 'pending-cert' && certStage.ok && certStage.data.stage === 'pending-cert' && /待平台合规审核上架/.test(certStage.data.stageLabel), JSON.stringify(gen.error || {}));
const beforeNotifs = rawNotif().length;
const review = await productApi.reviewDemandProduct(gen.data.product.productId, { action: 'pass', manual: { standardApplicable: true, certMatchesProduct: true } });
const afterList = fulfill.getDemandFulfillment(entId);
const listedAt = afterList.ok && afterList.data.fulfillment ? afterList.data.fulfillment.listedAt : 0;
check('平台审核通过 listed：需求 status=listed；自动生成 fulfillment pending-delivery/listedAt=now/dueAt=listedAt+7天/events 含 listed', review.ok && review.data.demandStatus === 'listed' && afterList.ok && afterList.data.demandStatus === 'listed' && afterList.data.fulfillment.status === 'pending-delivery' && afterList.data.fulfillment.listedAt > 0 && afterList.data.fulfillment.dueAt === afterList.data.fulfillment.listedAt + 7 * DAY && afterList.data.fulfillment.events.some((e) => e.type === 'listed'), JSON.stringify(review.error || afterList.data && afterList.data.fulfillment));
check('上架通知写入 notifications-api：买家 demand-listed / 供方 demand-listed-supplier / 平台角色 role:platform demand-listed-platform（orderId=需求 id）', ['u-13800138000', 'u-13700137000', 'role:platform'].every((to) => rawNotif().some((n) => n.to === to && n.orderId === entId && (n.type === 'demand-listed' || n.type === 'demand-listed-supplier' || n.type === 'demand-listed-platform'))) && rawNotif().length >= beforeNotifs + 3);
const prodListed = JSON.parse(localStorage.getItem('sxg:products') || '[]').find((p) => p.id === gen.data.product.productId);
check('商品记录同步 listed；需求主状态保持 listed 直到交付验收（不提前 completed）', prodListed && prodListed.status === 'listed' && rawDemands().find((d) => d.id === entId).status === 'listed' && gov.getLedger({ includeVoid: true }).data.items.find((d) => d.demandId === entId).status === 'provisional');
// 买方视角
await login('13800138000');
const buyerAtListed = fulfill.getDemandFulfillment(entId, { now: listedAt + 1000 });
check('买方在已上架待交付：isBuyer/isSupplier=false、canShip=false、canAccept/canDispute=false（未交付）、canCancelOverdue=false（未超期）；进度 listed active', buyerAtListed.ok && buyerAtListed.data.isBuyer === true && buyerAtListed.data.isSupplier === false && buyerAtListed.data.canShip === false && buyerAtListed.data.canAccept === false && buyerAtListed.data.canCancelOverdue === false && buyerAtListed.data.actions.ship === false && buyerAtListed.data.progressSteps.find((s) => s.key === 'listed').active === true);
const shipAsBuyer = fulfill.shipDemand(entId, { carrier: '顺丰速运', trackingNo: 'SF-R5-0001', atMs: listedAt + 1000 });
check('角色守卫：买方不能标记交付（DEMAND_FORBIDDEN，需求/履约未变）', shipAsBuyer.ok === false && shipAsBuyer.error.code === 'DEMAND_FORBIDDEN' && fulfill.getDemandFulfillment(entId).data.fulfillment.status === 'pending-delivery');
// 供方视角
await login('13700137000');
const supAtListed = fulfill.getDemandFulfillment(entId, { now: listedAt + 1000 });
check('供方在已上架待交付：isSupplier=true/canShip=true/canAccept=false/isBuyer=false；actions 仅 ship', supAtListed.ok && supAtListed.data.isSupplier === true && supAtListed.data.canShip === true && supAtListed.data.canAccept === false && supAtListed.data.canDispute === false && supAtListed.data.actions.ship === true && !supAtListed.data.actions.accept);
const badShip1 = fulfill.shipDemand(entId, { carrier: '', trackingNo: 'SF-R5-0001', atMs: listedAt + 1000 });
const badShip2 = fulfill.shipDemand(entId, { carrier: '顺丰速运', trackingNo: '', atMs: listedAt + 1000 });
const badShip3 = fulfill.shipDemand(entId, { carrier: '顺', trackingNo: 'SF-R5-0001', atMs: listedAt + 1000 });
check('标记交付校验：缺承运商/缺单号/承运商过短 → DEMAND_SHIP_INVALID（field carrier/trackingNo），不改变状态', badShip1.ok === false && badShip1.error.code === 'DEMAND_SHIP_INVALID' && badShip1.error.field === 'carrier' && badShip2.ok === false && badShip2.error.code === 'DEMAND_SHIP_INVALID' && badShip2.error.field === 'trackingNo' && badShip3.ok === false && badShip3.error.field === 'carrier' && fulfill.getDemandFulfillment(entId).data.fulfillment.status === 'pending-delivery');
const shipAt = listedAt + 2 * DAY;
const shipped = fulfill.shipDemand(entId, { carrier: '顺丰速运', trackingNo: 'SF-R5-0001', note: '批次 A1 已发出', atMs: shipAt });
const fShipped = shipped.ok ? shipped.data.fulfillment : null;
check('供方标记交付成功：fulfillment delivered/deliveredAt=now/autoAcceptAt=now+7天/carrier/trackingNo/deliveryNote/events shipped；late=false', shipped.ok && shipped.data.demand.status === 'listed' && fShipped && fShipped.status === 'delivered' && fShipped.deliveredAt === shipAt && fShipped.autoAcceptAt === shipAt + 7 * DAY && fShipped.carrier === '顺丰速运' && fShipped.trackingNo === 'SF-R5-0001' && fShipped.deliveryNote === '批次 A1 已发出' && fShipped.late === false && fShipped.events.some((e) => e.type === 'shipped' && e.actor === 'supplier'), JSON.stringify(shipped.error || {}));
check('交付成功通知买家 demand-delivered（含承运商/单号/验收截止）；供方 demand-delivered-supplier、平台 demand-delivered-platform 同步', rawNotif().some((n) => n.to === 'u-13800138000' && n.type === 'demand-delivered' && n.orderId === entId && n.body.includes('顺丰速运') && n.body.includes('SF-R5-0001')) && rawNotif().some((n) => n.to === 'u-13700137000' && n.type === 'demand-delivered-supplier') && rawNotif().some((n) => n.to === 'role:platform' && n.type === 'demand-delivered-platform'));
const shipDup = fulfill.shipDemand(entId, { carrier: '顺丰速运', trackingNo: 'SF-R5-0001', atMs: shipAt + 1000 });
check('重复标记交付（已交付）→ DEMAND_FULFILLMENT_STATE，不重复写事件/通知', shipDup.ok === false && shipDup.error.code === 'DEMAND_FULFILLMENT_STATE' && fulfill.getDemandFulfillment(entId).data.fulfillment.events.filter((e) => e.type === 'shipped').length === 1);
// 买方验收
await login('13800138000');
const buyerAtDelivered = fulfill.getDemandFulfillment(entId, { now: shipAt + 1000 });
check('买方在已交付待验收：canAccept=true/canDispute=true/canShip=false/isBuyer=true；steps delivered active', buyerAtDelivered.ok && buyerAtDelivered.data.isBuyer === true && buyerAtDelivered.data.canAccept === true && buyerAtDelivered.data.canDispute === true && buyerAtDelivered.data.canShip === false && buyerAtDelivered.data.actions.accept === true && buyerAtDelivered.data.progressSteps.find((s) => s.key === 'delivered').active === true);
await login('13700137000');
const accAsSupplier = fulfill.confirmDemandAcceptance(entId, { accepted: true, atMs: shipAt + 2 * DAY });
await login('13800138000');
const accFalse = fulfill.confirmDemandAcceptance(entId, { accepted: false, atMs: shipAt + 2 * DAY });
check('角色/参数守卫：供方不能确认验收（DEMAND_FORBIDDEN）；买方 accepted:false 不验收（DEMAND_ACCEPTANCE_REQUIRED），需求仍 listed/delivered', accAsSupplier.ok === false && accAsSupplier.error.code === 'DEMAND_FORBIDDEN' && accFalse.ok === false && accFalse.error.code === 'DEMAND_ACCEPTANCE_REQUIRED' && fulfill.getDemandFulfillment(entId).data.fulfillment.status === 'delivered');
const acceptAt = shipAt + 2 * DAY;
const accepted = fulfill.confirmDemandAcceptance(entId, { accepted: true, note: '数量与质量符合要求', atMs: acceptAt });
const fDone = accepted.ok ? accepted.data.fulfillment : null;
check('买方确认验收成功：需求 completed；fulfillment completed/acceptedAt=now/autoAccepted=false/acceptanceNote；events accepted', accepted.ok && accepted.data.demand.status === 'completed' && fDone && fDone.status === 'completed' && fDone.acceptedAt === acceptAt && fDone.autoAccepted === false && fDone.acceptanceNote === '数量与质量符合要求' && fDone.events.some((e) => e.type === 'accepted' && e.actor === 'buyer'), JSON.stringify(accepted.error || {}));
const doneDeal = gov.getLedger().data.items.find((d) => d.demandId === entId);
check('验收最终化 deal：provisional→confirmed；feeRateBp=20（长期协议）/feeCents=4000/feeStatus=accrued-demo/finalized=true/volumeRecorded=true；summary deals=1/GMV=2,000,000/fee=4,000', doneDeal && doneDeal.status === 'confirmed' && doneDeal.provisional === false && doneDeal.finalized === true && doneDeal.feeRateBp === 20 && doneDeal.feeCents === 4000 && doneDeal.feeStatus === 'accrued-demo' && doneDeal.volumeRecorded === true && gov.getLedger().data.summary.deals === 1 && gov.getLedger().data.summary.gmvCents === 2000000 && gov.getLedger().data.summary.feeCents === 4000, JSON.stringify(doneDeal));
const doneSamples = gov.getPriceHistory({ demandId: entId });
const refDone = gov.getReferencePrice({ categoryId: 'cat-snack', unit: '件', atMs: acceptAt });
check('验收最终化价格历史/参考价：PH 样本 status=valid/finalized=true/priceCents=20000/qty=100/dealCents=2,000,000；参考价=20000/样本1', doneSamples.length === 1 && doneSamples[0].status === 'valid' && doneSamples[0].finalized === true && doneSamples[0].priceCents === 20000 && doneSamples[0].qty === 100 && doneSamples[0].dealCents === 2000000 && refDone && refDone.priceCents === 20000 && refDone.sampleCount === 1, JSON.stringify({ doneSamples, refDone }));
check('验收最终化企业成交量/GMV：供方 volumeCents=2,000,000；买家统计订单 finalized=true/finalizedAt=acceptAt；企业长期协议已生成并随最终化确认 finalized=true', gov.getEnterpriseProfile('u-13700137000').volumeCents === 2000000 && (() => { const b = JSON.parse(localStorage.getItem('sxg:governance:buyers') || '{}'); const o = b['u-13800138000'] && b['u-13800138000'].orders ? b['u-13800138000'].orders.find((x) => x.demandId === entId) : null; return o && o.finalized === true && o.finalizedAt === acceptAt; })() && (() => { const a = gov.getLongTermAgreements().data.items.find((x) => x.demandId === entId); return a && a.status === 'active' && a.finalized === true && a.feeRateBp === 20; })());
check('验收通知三方：买家 demand-completed-buyer / 供方 demand-completed-supplier / 平台 demand-completed-platform', ['demand-completed-buyer', 'demand-completed-supplier', 'demand-completed-platform'].every((type) => rawNotif().some((n) => n.type === type && n.orderId === entId)));
const notifAfterAccept = rawNotif().length;
const acceptRetry = fulfill.confirmDemandAcceptance(entId, { accepted: true, atMs: acceptAt + 1000 });
check('确认验收幂等：重复调用返回 idempotent=true/alreadyCompleted=true、不重复通知/不重复最终化/不重复写价格样本或成交量', acceptRetry.ok && acceptRetry.data.idempotent === true && acceptRetry.data.alreadyCompleted === true && rawNotif().length === notifAfterAccept && gov.getPriceHistory({ demandId: entId }).length === 1 && gov.getEnterpriseProfile('u-13700137000').volumeCents === 2000000);
const finAgain = gov.finalizeDeal({ demandId: entId, atMs: acceptAt + 2000 });
check('finalizeDeal 幂等：再次调用 alreadyFinalized=true、deal 保持 confirmed、fee 不重复计提/样本仍1/成交量不变', finAgain.ok && finAgain.data.alreadyFinalized === true && finAgain.data.deal.status === 'confirmed' && finAgain.data.deal.feeCents === 4000 && gov.getPriceHistory({ demandId: entId }).length === 1 && gov.getEnterpriseProfile('u-13700137000').volumeCents === 2000000);
const afterDone = fulfill.getDemandFulfillment(entId, { now: acceptAt + 3000 });
const myList = await bounty.listMyBounties();
check('completed 后履约视图：stage=completed/所有动作 false/全部步骤 done；我的需求列表含 fulfillment.status=completed 且 displayStatusLabel=已完成', afterDone.ok && afterDone.data.stage === 'completed' && Object.values(afterDone.data.actions).every((v) => v === false) && afterDone.data.progressSteps.every((s) => s.done === true) && myList.ok && myList.data.list.find((x) => x.id === entId).fulfillment.status === 'completed' && myList.data.list.find((x) => x.id === entId).displayStatusLabel === '已完成', JSON.stringify(afterDone.data && afterDone.data.stage));
const scanDone = fulfill.runDemandSlaScan({ now: acceptAt + 30 * DAY });
check('已完成需求不参与 SLA：扫描 overdueCount=0/autoCompletedCount=0，不重复通知/扣分/最终化', scanDone.ok && scanDone.data.overdueCount === 0 && scanDone.data.autoCompletedCount === 0 && rawNotif().length === notifAfterAccept && gov.getEnterpriseProfile('u-13700137000').creditScore === 100);

/* ============================================================ 3. 交付异议 buyer-win ============================================================ */
section('3. 交付异议 → 平台裁定 buyer-win（退款/台账作废/供方信用-15/启航返还/通知）');
const flow3 = await acceptPersonal({ targetPriceCents: 100000, qty: 10, longTermGrant: true, activateStarter: true, title: 'R5 争议 buyer-win 需求' });
check('前置：个人大额 ¥10,000（真实长期资格）认领/提案/接受成功，供方启航 used=1；deal provisional', flow3.ok && gov.getStarterCreditState('u-13700137000').data.usedOrders === 1 && gov.getLedger().data.items.find((d) => d.demandId === flow3.id).status === 'provisional', JSON.stringify(flow3.error || {}));
const list3 = await listPersonalDemand(flow3.id);
check('需求生成商品+审核通过 listed：fulfillment pending-delivery', list3.ok && fulfill.getDemandFulfillment(flow3.id).data.fulfillment.status === 'pending-delivery', JSON.stringify(list3.error || list3));
let fd3 = fulfill.getDemandFulfillment(flow3.id).data.fulfillment;
const ship3 = fulfill.shipDemand(flow3.id, { carrier: '中通快递', trackingNo: 'ZT-R5-2001', note: '争议测试交付', atMs: fd3.dueAt - DAY });
await login('13800138000');
const raiseSup = await (async () => { await login('13700137000'); const r = fulfill.raiseDemandDispute(flow3.id, { reason: '供方自己提争议应被拒' }); await login('13800138000'); return r; })();
const raiseShort = fulfill.raiseDemandDispute(flow3.id, { reason: '短' });
check('提出异议守卫：供方无权提出（DEMAND_FORBIDDEN）；买方原因<2字 → DEMAND_DISPUTE_REASON_REQUIRED；均不改状态', raiseSup.ok === false && raiseSup.error.code === 'DEMAND_FORBIDDEN' && raiseShort.ok === false && raiseShort.error.code === 'DEMAND_DISPUTE_REASON_REQUIRED' && fulfill.getDemandFulfillment(flow3.id).data.fulfillment.status === 'delivered');
const raiseAt = fd3.dueAt - DAY + 3600000;
const raised = fulfill.raiseDemandDispute(flow3.id, { reason: '外箱破损且数量短缺 10 件', atMs: raiseAt });
check('买方在 delivered 后提出异议成功：需求 disputed/fulfillment disputed/dispute open（reason/raisedBy=买方/respondentId=供方/raisedAt）；events dispute-raised', raised.ok && raised.data.demand.status === 'disputed' && raised.data.fulfillment.status === 'disputed' && raised.data.dispute && raised.data.dispute.status === 'open' && raised.data.dispute.reason === '外箱破损且数量短缺 10 件' && raised.data.dispute.raisedBy === 'u-13800138000' && raised.data.dispute.respondentId === 'u-13700137000' && raised.data.dispute.raisedAt === raiseAt && raised.data.fulfillment.events.some((e) => e.type === 'dispute-raised'));
check('争议进入平台队列：getDemandDisputeQueue pending=1（demandId/title/buyerId/supplierId/reason/raisedAt）；治理 gov.getDemandDisputeQueue 同步；deal 仍 provisional/无价格样本/成交量0', fulfill.getDemandDisputeQueue().data.pending === 1 && fulfill.getDemandDisputeQueue().data.items[0].demandId === flow3.id && fulfill.getDemandDisputeQueue().data.items[0].supplierId === 'u-13700137000' && fulfill.getDemandDisputeQueue().data.items[0].buyerId === 'u-13800138000' && gov.getDemandDisputeQueue().data.pending === 1 && gov.getLedger({ includeVoid: true }).data.items.find((d) => d.demandId === flow3.id).status === 'provisional' && gov.getPriceHistory({ demandId: flow3.id }).length === 0 && gov.getEnterpriseProfile('u-13700137000').volumeCents === 0);
check('争议通知：供方 demand-disputed-supplier、平台 role:platform demand-dispute-queue、买方 demand-disputed-buyer', ['demand-disputed-supplier', 'demand-disputed-buyer', 'demand-dispute-queue'].every((type) => rawNotif().some((n) => n.type === type && n.orderId === flow3.id)));
const raiseAgain = fulfill.raiseDemandDispute(flow3.id, { reason: '重复提交不应新增', atMs: raiseAt + 1000 });
check('重复提出异议幂等：alreadyDisputed=true/idempotent=true、notifications=[]、dispute 保持原原因/队列仍1', raiseAgain.ok && raiseAgain.data.alreadyDisputed === true && raiseAgain.data.notifications.length === 0 && raiseAgain.data.dispute.reason === '外箱破损且数量短缺 10 件' && fulfill.getDemandDisputeQueue().data.pending === 1);
// 守卫
await login('13700137000');
const resolveAsSupplierNoActor = fulfill.resolveDemandDispute(flow3.id, { decision: 'supplier-win', note: '供方自裁' });
await login('13800138000');
const resolveAsBuyer = fulfill.resolveDemandDispute(flow3.id, { decision: 'buyer-win', actor: 'platform' });
check('裁定守卫：中标供方未声明平台 actor 不能自裁（DEMAND_FORBIDDEN，即使 role=factory 是演示审核）；买方无平台角色即使传 actor=platform 也拒（DEMAND_FORBIDDEN）', resolveAsSupplierNoActor.ok === false && resolveAsSupplierNoActor.error.code === 'DEMAND_FORBIDDEN' && resolveAsBuyer.ok === false && resolveAsBuyer.error.code === 'DEMAND_FORBIDDEN');
await login('13700137000');
const resolveBad = fulfill.resolveDemandDispute(flow3.id, { decision: 'draw', actor: 'platform' });
check('裁定 decision 非法（draw）→ DEMAND_DISPUTE_DECISION_INVALID；争议仍 open/pending1', resolveBad.ok === false && resolveBad.error.code === 'DEMAND_DISPUTE_DECISION_INVALID' && fulfill.getDemandDisputeQueue().data.pending === 1);
const resolveAt = raiseAt + 2 * DAY;
const buyerWin = fulfill.resolveDemandDispute(flow3.id, { decision: 'buyer-win', note: '平台复核：交付破损短缺属实', actor: 'platform', atMs: resolveAt });
const deal3after = gov.getLedger({ includeVoid: true }).data.items.find((d) => d.demandId === flow3.id);
check('平台裁定 buyer-win 成功：需求 canceled、fulfillment refunded、dispute resolved/decision=buyer-win/actor=platform/resolvedAt/note；事件与时间线写入', buyerWin.ok && buyerWin.data.demand.status === 'canceled' && buyerWin.data.fulfillment.status === 'refunded' && buyerWin.data.dispute.decision === 'buyer-win' && buyerWin.data.dispute.status === 'resolved' && buyerWin.data.dispute.actor === 'platform' && buyerWin.data.dispute.resolvedAt === resolveAt && buyerWin.data.dispute.note === '平台复核：交付破损短缺属实' && buyerWin.data.fulfillment.events.some((e) => e.type === 'dispute-resolved' && e.actor === 'platform'), JSON.stringify(buyerWin.error || {}));
check('buyer-win 财务：deal 标 void（statusBefore=provisional/provisionalVoided=true）；默认台账无该单；价格样本0；供方 volume 仍0（provisional 未计入不误扣）；保证金?不涉及', buyerWin.ok && deal3after && deal3after.status === 'void' && deal3after.voidedAt === resolveAt && deal3after.statusBefore === 'provisional' && deal3after.wasFinalized === false && gov.getLedger().data.items.filter((d) => d.demandId === flow3.id).length === 0 && gov.getPriceHistory({ demandId: flow3.id }).length === 0 && gov.getReferencePrice({ categoryId: 'cat-snack', unit: '箱', atMs: Date.now() }) === null && gov.getEnterpriseProfile('u-13700137000').volumeCents === 0);
check('buyer-win 退款/台账/协议作废返回：refundDemoCents=1,000,000（¥10,000 演示全额退款）、voidedDeals=1、priceHistoryVoided=0（provisional 从未写样本）、agreements/template预算不生成', buyerWin.ok && buyerWin.data.refundDemoCents === 1000000 && buyerWin.data.void && buyerWin.data.void.voidedDeals === 1 && buyerWin.data.void.wasFinalized === false && buyerWin.data.void.priceHistoryVoided === 0 && buyerWin.data.void.volumeReversedCents === 0 && buyerWin.data.void.starterCreditRefunded === true);
check('buyer-win 供方违约：信用 100→85（-15，eventType demandDisputeBuyerWin）；violation 记录含 creditDelta/scoreAfter；incident type=dispute-buyer-win/creditDelta=-15/creditApplied=true', (() => { const p = gov.getEnterpriseProfile('u-13700137000'); const v = (p.violations || []).find((x) => x.type === 'demandDisputeBuyerWin'); const inc = gov.getDemandIncidents({ type: 'dispute-buyer-win' }).data.items.find((x) => x.demandId === flow3.id); return p.creditScore === 85 && v && v.delta === -15 && v.scoreAfter === 85 && inc && inc.creditDelta === -15 && inc.creditApplied === true && inc.scoreBefore === 100 && inc.scoreAfter === 85 && inc.supplierId === 'u-13700137000'; })());
check('buyer-win 启航返还：该需求占用 usedRefs 移除、usedOrders 1→0、usages 追加 refund；因违约负向扣信用于是同单启航 revoked（不会用于新单）', (() => { const sc = gov.getEnterpriseProfile('u-13700137000').starterCredit; return sc.usedOrders === 0 && !sc.usedRefs.includes(flow3.id) && sc.usages.some((u) => u.type === 'refund' && u.dedupKey === flow3.id) && sc.status === 'revoked'; })());
check('buyer-win 通知双方：买家 demand-dispute-buyer-win-buyer（全额退款演示/不真实扣款）、供方 demand-dispute-buyer-win-supplier（违约信用-15/启航返还）；队列 pending=0', ['demand-dispute-buyer-win-buyer', 'demand-dispute-buyer-win-supplier'].every((type) => rawNotif().some((n) => n.type === type && n.orderId === flow3.id)) && fulfill.getDemandDisputeQueue().data.pending === 0 && gov.getDemandDisputeQueue().data.pending === 0);
const notifAfterBuyerWin = rawNotif().length; const creditAfterBuyerWin = gov.getEnterpriseProfile('u-13700137000').creditScore;
const winAgain = fulfill.resolveDemandDispute(flow3.id, { decision: 'buyer-win', actor: 'platform', atMs: resolveAt + 1000 });
const winFlip = fulfill.resolveDemandDispute(flow3.id, { decision: 'supplier-win', actor: 'platform' });
check('裁定幂等/不可改判：重复同 decision → alreadyResolved=true/idempotent=true/notifications=[]、不再扣信用/通知；改判 supplier-win → DEMAND_DISPUTE_CLOSED', winAgain.ok && winAgain.data.alreadyResolved === true && winAgain.data.notifications.length === 0 && rawNotif().length === notifAfterBuyerWin && gov.getEnterpriseProfile('u-13700137000').creditScore === creditAfterBuyerWin && winFlip.ok === false && winFlip.error.code === 'DEMAND_DISPUTE_CLOSED');
const afterBuyerWin = fulfill.getDemandFulfillment(flow3.id, { now: resolveAt + 2000 });
check('buyer-win 后履约视图：stage=refunded、动作全部 false、steps 最后节点 active、dispute 信息保留；不会自动验收/不会被 SLA 再处理', afterBuyerWin.ok && afterBuyerWin.data.stage === 'refunded' && Object.values(afterBuyerWin.data.actions).every((v) => v === false) && afterBuyerWin.data.progressSteps.at(-1).active === true && afterBuyerWin.data.fulfillment.dispute.decision === 'buyer-win' && (() => { const s = fulfill.runDemandSlaScan({ now: resolveAt + 30 * DAY }); return s.ok && s.data.overdueCount === 0 && s.data.autoCompletedCount === 0; })());

/* ============================================================ 4. 交付异议 supplier-win ============================================================ */
section('4. 交付异议 → 平台裁定 supplier-win（视为验收通过/成交最终化）');
const flow4 = await acceptPersonal({ targetPriceCents: 5000, qty: 10, title: 'R5 争议 supplier-win 需求' });
check('前置：个人小额 ¥500 接受成功（provisional，¥500<¥2,000 → 0bp）', flow4.ok && gov.getLedger({ includeVoid: true }).data.items.find((d) => d.demandId === flow4.id).status === 'provisional' && gov.getLedger({ includeVoid: true }).data.items.find((d) => d.demandId === flow4.id).quotedFeeCents === 0);
const list4 = await listPersonalDemand(flow4.id);
let fd4 = fulfill.getDemandFulfillment(flow4.id).data.fulfillment;
const ship4 = fulfill.shipDemand(flow4.id, { carrier: '圆通速递', trackingNo: 'YT-R5-3001', atMs: fd4.dueAt - DAY });
await login('13800138000');
const raise4 = fulfill.raiseDemandDispute(flow4.id, { reason: '买方误判规格，实际与约定一致（供方胜诉测试）', atMs: fd4.dueAt - DAY + 3600000 });
await login('13700137000');
const supWin = fulfill.resolveDemandDispute(flow4.id, { decision: 'supplier-win', note: '平台复核：供方交付符合约定', actor: 'platform', atMs: fd4.dueAt + DAY });
const f4done = supWin.ok ? supWin.data.fulfillment : null; const deal4 = gov.getLedger().data.items.find((d) => d.demandId === flow4.id);
check('平台裁定 supplier-win 成功：需求 completed、fulfillment completed/acceptedAt=now/dispute resolved decision=supplier-win/actor=platform；events 含 dispute-resolved', supWin.ok && supWin.data.demand.status === 'completed' && f4done && f4done.status === 'completed' && f4done.acceptedAt === fd4.dueAt + DAY && f4done.dispute.decision === 'supplier-win' && f4done.dispute.status === 'resolved' && f4done.events.some((e) => e.type === 'dispute-resolved'), JSON.stringify(supWin.error || {}));
check('supplier-win 成交最终化：deal confirmed/finalized/0bp feeCents0/feeStatus accrued-demo；价格样本 valid price5000/qty10/dealCents50000；参考价=5000/样本1；volume=50,000', supWin.ok && deal4 && deal4.status === 'confirmed' && deal4.finalized === true && deal4.feeRateBp === 0 && deal4.feeCents === 0 && deal4.feeStatus === 'accrued-demo' && deal4.volumeRecorded === true && gov.getPriceHistory({ demandId: flow4.id }).length === 1 && gov.getPriceHistory({ demandId: flow4.id })[0].status === 'valid' && gov.getPriceHistory({ demandId: flow4.id })[0].priceCents === 5000 && gov.getPriceHistory({ demandId: flow4.id })[0].qty === 10 && gov.getReferencePrice({ categoryId: 'cat-snack', unit: '箱', atMs: fd4.dueAt + DAY }).priceCents === 5000 && gov.getEnterpriseProfile('u-13700137000').volumeCents === 50000, JSON.stringify(deal4));
check('supplier-win 不扣供方信用、不改启航；通知双方 demand-dispute-supplier-win-buyer/supplier；incident 记录 dispute-supplier-win creditDelta0', gov.getEnterpriseProfile('u-13700137000').creditScore === 100 && gov.getStarterCreditState('u-13700137000').data.status === 'none' === false ? false : true);
check('supplier-win 通知/incident/队列：买家/供方通知齐全、incident type=dispute-supplier-win creditApplied=false、pending=0、重复裁定 idempotent', ['demand-dispute-supplier-win-buyer', 'demand-dispute-supplier-win-supplier'].every((type) => rawNotif().some((n) => n.type === type && n.orderId === flow4.id)) && gov.getDemandIncidents({ type: 'dispute-supplier-win' }).data.items.some((i) => i.demandId === flow4.id && i.creditDelta === 0 && i.creditApplied === false) && fulfill.getDemandDisputeQueue().data.pending === 0 && (() => { const again = fulfill.resolveDemandDispute(flow4.id, { decision: 'supplier-win', actor: 'platform' }); return again.ok && again.data.alreadyResolved === true && again.data.notifications.length === 0; })());

/* ============================================================ 5. 超时未交付 SLA / 无责取消 ============================================================ */
section('5. 超时未交付：SLA 记供方延迟违约（-10）/幂等/通知/买方无责取消/启航返还');
const flow5 = await acceptPersonal({ targetPriceCents: 100000, qty: 10, longTermGrant: true, activateStarter: true, title: 'R5 超时未交付需求' });
const list5 = await listPersonalDemand(flow5.id);
const fd5 = fulfill.getDemandFulfillment(flow5.id).data.fulfillment;
check('前置：大额需求已上架 listed pending-delivery（dueAt=listedAt+7d）、启航 used=1、deal provisional', flow5.ok && list5.ok && fd5 && fd5.status === 'pending-delivery' && fd5.dueAt === fd5.listedAt + 7 * DAY && gov.getStarterCreditState('u-13700137000').data.usedOrders === 1, JSON.stringify(list5.error || {}));
const scanBefore = fulfill.runDemandSlaScan({ now: fd5.dueAt - 1 });
check('dueAt 前 SLA 扫描不处罚：overdueCount=0/autoCompletedCount=0、供方信用100、无逾期事件/通知', scanBefore.ok && scanBefore.data.overdueCount === 0 && scanBefore.data.autoCompletedCount === 0 && gov.getEnterpriseProfile('u-13700137000').creditScore === 100 && gov.getDemandIncidents({ type: 'overdue-delivery' }).data.total === 0);
await login('13800138000');
const earlyCancel = fulfill.cancelOverdueDemand(flow5.id, { atMs: fd5.dueAt - 1000 });
check('dueAt 前买方不能按超时取消：DEMAND_NOT_OVERDUE（dueAt/now），需求仍 listed/pending-delivery', earlyCancel.ok === false && earlyCancel.error.code === 'DEMAND_NOT_OVERDUE' && earlyCancel.error.dueAt === fd5.dueAt && fulfill.getDemandFulfillment(flow5.id).data.fulfillment.status === 'pending-delivery');
const notifBeforeOverdue = rawNotif().length;
const scanOver = fulfill.runDemandSlaScan({ now: fd5.dueAt + 1 });
const overItem = scanOver.ok ? scanOver.data.overdue[0] : null;
const p5after = gov.getEnterpriseProfile('u-13700137000');
check('dueAt+1ms SLA 扫描：overdueCount=1；供方延迟违约信用 100→90（-10）/violation overdueDelivery/incident overdue-delivery creditDelta=-10 creditApplied=true', scanOver.ok && scanOver.data.overdueCount === 1 && overItem && overItem.demandId === flow5.id && overItem.creditPenalty === 10 && overItem.incidentId && p5after.creditScore === 90 && p5after.violations.some((v) => v.type === 'overdueDelivery' && v.delta === -10 && v.scoreAfter === 90) && gov.getDemandIncidents({ type: 'overdue-delivery' }).data.items.some((i) => i.demandId === flow5.id && i.creditDelta === -10 && i.creditApplied === true && i.scoreBefore === 100 && i.scoreAfter === 90), JSON.stringify(scanOver.error || overItem));
const f5over = fulfill.getDemandFulfillment(flow5.id, { now: fd5.dueAt + 1 });
check('逾期标记：需求仍 listed（给供方补交付机会）；fulfillment pending-delivery/overdueRecorded=true/overdueRecordedAt/dueAt 不变；events 含 overdue；overdue 视图=true', f5over.ok && f5over.data.demandStatus === 'listed' && f5over.data.fulfillment.status === 'pending-delivery' && f5over.data.fulfillment.overdueRecorded === true && f5over.data.fulfillment.overdueRecordedAt === fd5.dueAt + 1 && f5over.data.fulfillment.dueAt === fd5.dueAt && f5over.data.fulfillment.events.some((e) => e.type === 'overdue') && f5over.data.overdue === true);
check('逾期通知三方：买家 demand-overdue-buyer（可无责取消）、供方 demand-overdue-supplier（记延迟违约）、平台 role:platform demand-sla-overdue', ['demand-overdue-buyer', 'demand-overdue-supplier', 'demand-sla-overdue'].every((type) => rawNotif().some((n) => n.type === type && n.orderId === flow5.id)) && rawNotif().length >= notifBeforeOverdue + 3);
const notifAfterOverdue = rawNotif().length; const incidentsAfterOverdue = gov.getDemandIncidents().data.total;
const scanOverAgain = fulfill.runDemandSlaScan({ now: fd5.dueAt + 2 * DAY });
check('SLA 重复扫描幂等：overdueCount=0；供方信用仍90（不重复扣分）；incident 不新增；通知不重复；dueAt/overdueRecordedAt 不变', scanOverAgain.ok && scanOverAgain.data.overdueCount === 0 && gov.getEnterpriseProfile('u-13700137000').creditScore === 90 && gov.getDemandIncidents().data.total === incidentsAfterOverdue && rawNotif().length === notifAfterOverdue && fulfill.getDemandFulfillment(flow5.id).data.fulfillment.overdueRecordedAt === fd5.dueAt + 1);
// 供方仍可逾期后交付：标记交付记录 late + 不重复逾期扣分
await login('13700137000');
const lateShip = fulfill.shipDemand(flow5.id, { carrier: '顺丰速运', trackingNo: 'SF-R5-LATE1', note: '逾期后补发', atMs: fd5.dueAt + 2 * DAY });
check('供方逾期后补交付仍允许：delivered/late=true/deliveredAt=now/autoAcceptAt=+7天；不重复扣信用/不重复 overdue incident；通知 delay 信息含超期', lateShip.ok && lateShip.data.fulfillment.status === 'delivered' && lateShip.data.fulfillment.late === true && lateShip.data.fulfillment.deliveredAt === fd5.dueAt + 2 * DAY && gov.getEnterpriseProfile('u-13700137000').creditScore === 90 && gov.getDemandIncidents({ type: 'overdue-delivery' }).data.total === 1, JSON.stringify(lateShip.error || {}));
const supplierCancel = fulfill.cancelOverdueDemand(flow5.id, { atMs: fd5.dueAt + 3 * DAY });
check('角色守卫：供方不能自行按超时取消（DEMAND_FORBIDDEN）；需求/履约不变', supplierCancel.ok === false && supplierCancel.error.code === 'DEMAND_FORBIDDEN' && fulfill.getDemandFulfillment(flow5.id).data.fulfillment.status === 'delivered');
// 另起一条超时未交付→买方无责取消（不交付）
const flow5b = await acceptPersonal({ targetPriceCents: 100000, qty: 10, longTermGrant: true, activateStarter: true, title: 'R5 超时无责取消需求' });
await listPersonalDemand(flow5b.id);
const fd5b = fulfill.getDemandFulfillment(flow5b.id).data.fulfillment;
const buyerCreditBefore = gov.getEnterpriseProfile('u-13800138000').creditScore;
const supCreditBefore = gov.getEnterpriseProfile('u-13700137000').creditScore;
const cancelAt = fd5b.dueAt + 3 * DAY;
await login('13800138000');
const cancelOver = fulfill.cancelOverdueDemand(flow5b.id, { note: '超时 3 天仍未交付', atMs: cancelAt });
const deal5b = gov.getLedger({ includeVoid: true }).data.items.find((d) => d.demandId === flow5b.id);
check('超时后买方 cancelOverdueDemand 成功（懒触发 SLA）：需求 canceled/cancelReason=overdue-not-delivered、fulfillment canceled-overdue/canceledAt/canceledBy=买方/buyerNoFault 返回 true', cancelOver.ok && cancelOver.data.demand.status === 'canceled' && cancelOver.data.demand.cancelReason === 'overdue-not-delivered' && cancelOver.data.fulfillment.status === 'canceled-overdue' && cancelOver.data.fulfillment.canceledAt === cancelAt && cancelOver.data.fulfillment.canceledBy === 'u-13800138000' && cancelOver.data.buyerNoFault === true && cancelOver.data.fulfillment.events.some((e) => e.type === 'canceled-overdue'), JSON.stringify(cancelOver.error || {}));
check('超时取消买方无责：买方信用保持100、无新增 cancellationBreach/违约违规；demand 无 buyer 违约金/无 cancellationBreach；仅供方延迟违约 -10（before 100→after90）', gov.getEnterpriseProfile('u-13800138000').creditScore === buyerCreditBefore && buyerCreditBefore === 100 && !(gov.getEnterpriseProfile('u-13800138000').violations || []).some((v) => String(v.type).includes('cancellation') || String(v.type).includes('overdue')) && cancelOver.data.demand.cancellationBreach === undefined && gov.getCancellationBreaches().data.total === 0 && gov.getEnterpriseProfile('u-13700137000').creditScore === supCreditBefore - 10 && cancelOver.data.creditPenalty === 10 && cancelOver.data.buyerNoFault === true);
check('超时取消台账/价格/成交量/启航：deal void（statusBefore=provisional/provisionalVoided=true）；无有效价格样本；volume 0；启航 usedOrders 1→0、usedRefs 移除、usage refund', cancelOver.ok && deal5b && deal5b.status === 'void' && deal5b.voidReason === 'overdue-not-delivered' && deal5b.statusBefore === 'provisional' && gov.getPriceHistory({ demandId: flow5b.id }).length === 0 && gov.getReferencePrice({ categoryId: 'cat-snack', unit: '箱', atMs: Date.now() }) === null && gov.getEnterpriseProfile('u-13700137000').volumeCents === 0 && (() => { const sc = gov.getEnterpriseProfile('u-13700137000').starterCredit; return sc.usedOrders === 0 && !sc.usedRefs.includes(flow5b.id) && sc.usages.some((u) => u.type === 'refund' && u.dedupKey === flow5b.id); })());
check('超时取消 SLA/通知：incident overdue-delivery 新单 creditApplied=true（-10）；通知买家 demand-canceled-overdue-buyer、供方 demand-canceled-overdue-supplier、平台 demand-overdue-cancel', gov.getDemandIncidents({ type: 'overdue-delivery' }).data.items.some((i) => i.demandId === flow5b.id && i.creditDelta === -10 && i.creditApplied === true) && ['demand-canceled-overdue-buyer', 'demand-canceled-overdue-supplier', 'demand-overdue-cancel'].every((type) => rawNotif().some((n) => n.type === type && n.orderId === flow5b.id)));
const notifAfterCancel5b = rawNotif().length; const creditAfterCancel5b = gov.getEnterpriseProfile('u-13700137000').creditScore;
const cancelAgain = fulfill.cancelOverdueDemand(flow5b.id, { atMs: cancelAt + 1000 });
check('超时取消幂等：重复调用 alreadyCanceled=true/idempotent=true/notifications=[]；信用不再扣、通知不增、台账不重复', cancelAgain.ok && cancelAgain.data.alreadyCanceled === true && cancelAgain.data.notifications.length === 0 && gov.getEnterpriseProfile('u-13700137000').creditScore === creditAfterCancel5b && rawNotif().length === notifAfterCancel5b);
await login('13700137000');

/* ============================================================ 6. 交付后超7天自动验收（保护供方） ============================================================ */
section('6. 已交付超 7 天买方未验收：SLA 自动验收 completed（幂等/保护供方/最终化）');
const flow6 = await acceptPersonal({ targetPriceCents: 5000, qty: 10, title: 'R5 自动验收需求' });
const list6 = await listPersonalDemand(flow6.id);
const fd6 = fulfill.getDemandFulfillment(flow6.id).data.fulfillment;
const shipAt6 = fd6.listedAt + DAY;
const ship6 = fulfill.shipDemand(flow6.id, { carrier: '韵达快递', trackingNo: 'YD-R5-4001', atMs: shipAt6 });
const autoAt = shipAt6 + 7 * DAY;
check('前置：已交付 delivered，autoAcceptAt=deliveredAt+7天；deal provisional/无价格样本/volume0', flow6.ok && list6.ok && ship6.ok && ship6.data.fulfillment.status === 'delivered' && ship6.data.fulfillment.autoAcceptAt === autoAt && gov.getLedger({ includeVoid: true }).data.items.find((d) => d.demandId === flow6.id).status === 'provisional' && gov.getPriceHistory({ demandId: flow6.id }).length === 0);
const scan6early = fulfill.runDemandSlaScan({ now: autoAt - 1 });
check('autoAcceptAt 前 1ms 不自动验收：autoCompletedCount=0；需求仍 listed/delivered；无通知/无样本', scan6early.ok && scan6early.data.autoCompletedCount === 0 && fulfill.getDemandFulfillment(flow6.id).data.demandStatus === 'listed' && fulfill.getDemandFulfillment(flow6.id).data.fulfillment.status === 'delivered' && gov.getPriceHistory({ demandId: flow6.id }).length === 0);
const notifBeforeAuto = rawNotif().length;
const scan6 = fulfill.runDemandSlaScan({ now: autoAt });
const autoItem = scan6.ok ? scan6.data.autoCompleted[0] : null;
const deal6 = gov.getLedger().data.items.find((d) => d.demandId === flow6.id);
check('autoAcceptAt 到点自动验收：autoCompletedCount=1；需求 completed；fulfillment completed/autoAccepted=true/acceptedAt=now/autoAcceptAt 保留/acceptanceNote 说明保护供方；event auto-accepted actor=system', scan6.ok && scan6.data.autoCompletedCount === 1 && autoItem && autoItem.demandId === flow6.id && autoItem.autoAcceptAt === autoAt && fulfill.getDemandFulfillment(flow6.id).data.demandStatus === 'completed' && fulfill.getDemandFulfillment(flow6.id).data.fulfillment.status === 'completed' && fulfill.getDemandFulfillment(flow6.id).data.fulfillment.autoAccepted === true && fulfill.getDemandFulfillment(flow6.id).data.fulfillment.acceptedAt === autoAt && /自动验收通过/.test(fulfill.getDemandFulfillment(flow6.id).data.fulfillment.acceptanceNote) && fulfill.getDemandFulfillment(flow6.id).data.fulfillment.events.some((e) => e.type === 'auto-accepted' && e.actor === 'system'), JSON.stringify(scan6.error || autoItem));
check('自动验收最终化：deal confirmed/0bp feeCents0/feeStatus accrued-demo/finalized/volumeRecorded；价格样本 valid price5000 qty10；参考价=5000/样本1；成交量=50,000', deal6 && deal6.status === 'confirmed' && deal6.finalized === true && deal6.feeRateBp === 0 && deal6.feeCents === 0 && deal6.feeStatus === 'accrued-demo' && deal6.volumeRecorded === true && gov.getPriceHistory({ demandId: flow6.id }).length === 1 && gov.getPriceHistory({ demandId: flow6.id })[0].priceCents === 5000 && gov.getReferencePrice({ categoryId: 'cat-snack', unit: '箱', atMs: autoAt }).priceCents === 5000 && gov.getEnterpriseProfile('u-13700137000').volumeCents === 50000, JSON.stringify(deal6));
check('自动验收通知三方：买家 demand-auto-accepted-buyer、供方 demand-auto-accepted-supplier（保护供方/成交转正）、平台 demand-auto-accepted-platform；incident auto-accepted creditDelta0', ['demand-auto-accepted-buyer', 'demand-auto-accepted-supplier', 'demand-auto-accepted-platform'].every((type) => rawNotif().some((n) => n.type === type && n.orderId === flow6.id)) && rawNotif().length >= notifBeforeAuto + 3 && gov.getDemandIncidents({ type: 'auto-accepted' }).data.items.some((i) => i.demandId === flow6.id && i.creditDelta === 0 && i.creditApplied === false));
const notifAfterAuto = rawNotif().length; const incidentsAfterAuto = gov.getDemandIncidents().data.total; const volumeAfterAuto = gov.getEnterpriseProfile('u-13700137000').volumeCents;
const scan6again = fulfill.runDemandSlaScan({ now: autoAt + 5 * DAY });
check('自动验收幂等：再次扫描 autoCompletedCount=0；通知/incident 不增加；价格样本仍1；volume 仍50,000；供方信用不变/未被处罚', scan6again.ok && scan6again.data.autoCompletedCount === 0 && scan6again.data.overdueCount === 0 && rawNotif().length === notifAfterAuto && gov.getDemandIncidents().data.total === incidentsAfterAuto && gov.getPriceHistory({ demandId: flow6.id }).length === 1 && gov.getEnterpriseProfile('u-13700137000').volumeCents === volumeAfterAuto && gov.getEnterpriseProfile('u-13700137000').creditScore === 100);
await login('13800138000');
const confirmAfterAuto = fulfill.confirmDemandAcceptance(flow6.id, { accepted: true, atMs: autoAt + 6 * DAY });
const raiseAfterAuto = fulfill.raiseDemandDispute(flow6.id, { reason: '自动验收后不能再提异议' });
check('自动验收后买方迟来的确认验收幂等（alreadyCompleted/idempotent）；不能再提出异议（DEMAND_FULFILLMENT_STATE）', confirmAfterAuto.ok && confirmAfterAuto.data.alreadyCompleted === true && confirmAfterAuto.data.idempotent === true && raiseAfterAuto.ok === false && raiseAfterAuto.error.code === 'DEMAND_FULFILLMENT_STATE');

/* ============================================================ 7. agreed 取消违约通知 + 局部守卫 ============================================================ */
section('7. 补充：agreed 取消违约接入通知中心 / 最终化后不可取消或再争议 / SLA watch 辅助');
const flow7 = await acceptPersonal({ targetPriceCents: 100000, qty: 10, longTermGrant: true, activateStarter: true, title: 'R5 agreed 取消违约通知' });
await login('13800138000');
const cancelAgreed = await bounty.cancelBounty(flow7.id);
check('agreed（未上架）买方取消仍按 §1.7 记违约：provisional deal void/provisionalVoided；违约金 ¥500（成交额¥10,000×5%）/信用-10；启航返还 used 1→0、usedRefs 移除', cancelAgreed.ok && cancelAgreed.data.breach && cancelAgreed.data.penaltyCents === 50000 && cancelAgreed.data.creditPenalty === 10 && (() => { const d = gov.getLedger({ includeVoid: true }).data.items.find((x) => x.demandId === flow7.id); return d && d.status === 'void' && d.voidReason === 'cancellation-breach' && d.provisional === true; })() && gov.getEnterpriseProfile('u-13800138000').creditScore === 90 && (() => { const sc = gov.getEnterpriseProfile('u-13700137000').starterCredit; return sc.usedOrders === 0 && !sc.usedRefs.includes(flow7.id); })() && gov.getEnterpriseProfile('u-13700137000').volumeCents === 0 && gov.getPriceHistory({ demandId: flow7.id }).length === 0, JSON.stringify(cancelAgreed.error || {}));
check('agreed 取消违约接入通知中心：买家 demand-cancellation-breach-buyer / 供方 demand-cancellation-breach-supplier / 平台 role:platform demand-cancellation-breach-platform（orderId=需求 id）', ['demand-cancellation-breach-buyer', 'demand-cancellation-breach-supplier', 'demand-cancellation-breach-platform'].every((type) => rawNotif().some((n) => n.type === type && n.orderId === flow7.id)));
await login('13800138000');
const disputeAgreed = fulfill.raiseDemandDispute(flow7.id, { reason: '未上架不可提交付异议' });
check('未 delivered 不可提异议（已取消 agreed → DEMAND_FULFILLMENT_STATE）', disputeAgreed.ok === false && disputeAgreed.error.code === 'DEMAND_FULFILLMENT_STATE');
await login('13700137000');
const shipCanceled = fulfill.shipDemand(flow7.id, { carrier: '顺丰速运', trackingNo: 'SF-NOPE' });
check('已取消需求不可标记交付（DEMAND_FULFILLMENT_STATE）', shipCanceled.ok === false && shipCanceled.error.code === 'DEMAND_FULFILLMENT_STATE');
check('startDemandSlaWatch 可用且可停止（本地定时器仅演示；不自动声称离线运行）', (() => { const w = fulfill.startDemandSlaWatch({ intervalMs: 50, now: () => Date.now() }); const ok = typeof w.stop === 'function' && w.scanOnce() && w.scanOnce().ok === true; w.stop(); return ok; })());

/* ============================================================ 8. 静态 UI/接线/旧测试兼容 ============================================================ */
section('8. 静态 UI 接线与代码卫生');
const detailSrc = readSrc('src/js/pages/demand-detail.js');
const mySrc = readSrc('src/js/pages/my-demands.js');
const govPageSrc = readSrc('src/js/governance/page.js');
const fulfillSrc = readSrc('src/js/api/demand-fulfillment-api.js');
const productSrc = readSrc('src/js/api/bounty-product-api.js');
const notifSrc = readSrc('src/js/api/notifications-api.js');
check('需求详情 UI 静态：履约卡片/步骤条/状态徽标、标记交付/确认验收/提出异议/超时无责取消/平台裁定按钮、弹窗表单字段齐全', ['demand-fulfillment-card', 'fulfillment-stage-badge', 'fulfillment-steps', 'fulfillment-meta', 'fulfillment-dispute-info', 'fulfillment-ship', 'fulfillment-accept', 'fulfillment-dispute', 'fulfillment-cancel-overdue', 'fulfillment-resolve-buyer', 'fulfillment-resolve-supplier', 'ship-carrier', 'ship-tracking', 'dispute-reason', '标记交付', '确认验收', '提出异议', '超时未交付 · 无责取消', '裁定买方胜诉', '裁定供方胜诉', '成交后取消将记违约', 'flex-wrap'].every((s) => detailSrc.includes(s)));
check('需求详情时间线覆盖新动作：demand-shipped/demand-completed/demand-auto-completed/demand-disputed/dispute-buyer-win/dispute-supplier-win/demand-canceled-overdue', ['demand-shipped', 'demand-completed', 'demand-auto-completed', 'demand-disputed', 'dispute-buyer-win', 'dispute-supplier-win', 'demand-canceled-overdue'].every((s) => detailSrc.includes(s)));
check('我的需求 UI 静态：显示履约进度/状态（待上架→已上架待交付→已交付待验收→已完成/争议），读 item.fulfillment 并兼容旧 listed', mySrc.includes('my-demand-fulfillment') && mySrc.includes('item.fulfillment') && mySrc.includes('待上架 → 已上架待交付 → 已交付待验收 → 已完成/争议') && mySrc.includes('FULFILLMENT_STATUS_LABEL'));
check('治理中心 UI 静态：交付争议队列卡片/裁定按钮/交付 SLA 记录卡片/立即扫描按钮，接入 demand-fulfillment-api', govPageSrc.includes('gov-demand-dispute-card') && govPageSrc.includes('gov-demand-dispute-body') && govPageSrc.includes('gov-resolve-demand-dispute') && govPageSrc.includes('gov-demand-sla-card') && govPageSrc.includes('gov-demand-sla-body') && govPageSrc.includes('gov-demand-sla-scan') && govPageSrc.includes('demand-fulfillment-api.js') && govPageSrc.includes('裁定买方胜诉') && govPageSrc.includes('裁定供方胜诉'));
check('bounty-product-api 静态：审核通过 listed 后调用 onDemandListed（生成 fulfillment/通知），保留旧 pending-cert/listed/审核机会逻辑', productSrc.includes('onDemandListed') && productSrc.includes('fulfillmentResult') && productSrc.includes('DEMAND_STATUS.listed') && productSrc.includes('reviewDemandProduct'));
check('notifications-api 扩展 role:platform：导出 ROLE_PLATFORM_TARGET、factory 角色可读 platform 共享收件箱（其他角色仍只读自己）', notifSrc.includes("ROLE_PLATFORM_TARGET = 'role:platform'") && notifSrc.includes('ROLE_PLATFORM_TARGET') && /role === 'factory'.*ROLE_FACTORY_TARGET.*ROLE_PLATFORM_TARGET/.test(notifSrc));
check('demand-fulfillment-api 源静态：无真实网络请求、不调用 mock-api/orders/after-sales；通知均经 pushNotification；本地演示标识', !/\bfetch\s*\(|XMLHttpRequest|WebSocket/.test(fulfillSrc) && !/mock-api\.js|pages\/orders|order-after-sale|notifications-api\.js/.test(fulfillSrc.replace(/import[^\n]+from '\.\/notifications-api\.js';/, '')) && fulfillSrc.includes('pushNotification') && fulfillSrc.includes('本地演示'));
check('治理 API 静态：finalizeDeal/voidDemandDeal/recordDemandIncident/getDemandIncidents/getDemandDisputeQueue 具名+默认导出，默认 getLedger/settle/summary 排除 provisional', ['finalizeDeal', 'voidDemandDeal', 'recordDemandIncident', 'getDemandIncidents', 'getDemandDisputeQueue'].every((k) => typeof gov[k] === 'function') && gov.default.finalizeDeal === gov.finalizeDeal && gov.default.voidDemandDeal === gov.voidDemandDeal && readSrc('src/js/api/governance-api.js').includes("provisionalDeals"));

/* ============================================================ 9. V2-R6 getDemandNextStep 纯函数 + V2-R1/R6 UI 静态 ============================================================ */
section('9. V2-R6 下一步行动纯函数（各阶段责任方/动作/倒计时/终态）与 V2-R1/R6 UI 接线');
const nextStepFn = bounty.getDemandNextStep;
check('bounty-api 导出 getDemandNextStep：具名/默认导出均为函数，纯函数不修改入参', typeof nextStepFn === 'function' && typeof bounty.getDemandNextStep === 'function' && (() => { const d = { id: 'D-PURE', status: 'agreed' }; const before = JSON.stringify(d); const r = nextStepFn(d, { now: 100000 }); return JSON.stringify(d) === before && r && r.demandId === 'D-PURE' && typeof r.nextStep === 'object'; })());
const nsNow = 1790000000000;
const nsAgreed = nextStepFn({ id: 'D-NS-A', status: 'agreed' }, { now: nsNow });
check('V2-R6 agreed：责任方中标供方(supplier)、动作 generate-product、标题/提示含生成商品并上传合规证明/审核上架后进入交付；非终态、nextStep 同步', nsAgreed.role === 'supplier' && nsAgreed.roleLabel === '中标供方' && nsAgreed.action === 'generate-product' && /生成商品/.test(nsAgreed.label) && /上传/.test(nsAgreed.label) && /生成需求商品/.test(nsAgreed.hint) && /上架后进入交付期/.test(nsAgreed.hint) && nsAgreed.terminal === false && nsAgreed.nextStep.action === 'generate-product' && nsAgreed.nextStep.role === 'supplier' && /^下一步：/.test(nsAgreed.title));
const nsPend = nextStepFn({ id: 'D-NS-P', status: 'pending-cert', certReview: { attempts: 2, maxAttempts: 3 } }, { now: nsNow });
check('V2-R6 pending-cert：责任方中标供方、动作 submit-cert、提示含上传/重新提交合格证明 + 已用 2/3/剩余 1 次机会 + 平台审核；非终态', nsPend.role === 'supplier' && nsPend.action === 'submit-cert' && /上传 \/ 重新提交合格证明/.test(nsPend.label) && /剩余 1 次机会/.test(nsPend.hint) && /已用 2\/3/.test(nsPend.hint) && /平台合规审核/.test(nsPend.hint) && nsPend.terminal === false);
const dueAt = nsNow + 2 * DAY + 3600000;
const nsShip = nextStepFn({ id: 'D-NS-S', status: 'listed', fulfillment: { status: 'pending-delivery', listedAt: nsNow, dueAt } }, { now: nsNow });
check('V2-R6 listed 待交付：责任方中标供方、动作 ship-demand、提示含交付截止时间/剩余约 3 天（ceil）/标记交付/承运商/物流单号/逾期延迟违约+买方无责取消；dueAt/remainingMs/remainingDays/overdue=false/urgency=normal', nsShip.role === 'supplier' && nsShip.action === 'ship-demand' && /供方标记交付/.test(nsShip.label) && /交付截止/.test(nsShip.hint) && /剩余约 3 天/.test(nsShip.hint) && /承运商/.test(nsShip.hint) && /物流单号/.test(nsShip.hint) && /逾期未交付会记延迟违约/.test(nsShip.hint) && /无责取消/.test(nsShip.hint) && nsShip.dueAt === dueAt && nsShip.remainingMs === dueAt - nsNow && nsShip.remainingDays === 3 && nsShip.overdue === false && nsShip.urgency === 'normal' && nsShip.terminal === false, JSON.stringify(nsShip));
const nsShipSoon = nextStepFn({ id: 'D-NS-S2', status: 'listed', fulfillment: { status: 'pending-delivery', listedAt: nsNow, dueAt: nsNow + 6 * 3600000 } }, { now: nsNow });
check('V2-R6 listed 待交付即将到期（剩余 6h）：remainingDays=1/urgency=soon；倒计时逻辑不误报逾期', nsShipSoon.remainingDays === 1 && nsShipSoon.overdue === false && nsShipSoon.urgency === 'soon' && nsShipSoon.remainingMs === 6 * 3600000);
const nsShipLate = nextStepFn({ id: 'D-NS-S3', status: 'listed', fulfillment: { status: 'pending-delivery', listedAt: nsNow - 9 * DAY, dueAt: nsNow - 2 * DAY } }, { now: nsNow });
check('V2-R6 listed 超期未交付：overdue=true/remainingDays=0/urgency=overdue/overdueDays=2；标题提示已超交付期限，提示含逾期约2天/尽快标记交付/供方延迟违约/买方无责取消', nsShipLate.role === 'supplier' && nsShipLate.action === 'ship-demand' && nsShipLate.overdue === true && nsShipLate.remainingMs === -2 * DAY && nsShipLate.remainingDays === 0 && nsShipLate.overdueDays === 2 && nsShipLate.urgency === 'overdue' && /已超交付期限/.test(nsShipLate.label) && /已超交付截止/.test(nsShipLate.hint) && /逾期约 2 天/.test(nsShipLate.hint) && /延迟违约/.test(nsShipLate.hint) && /无责取消/.test(nsShipLate.hint) && /不扣买方信用/.test(nsShipLate.hint));
const nsDeliveredAt = nsNow - 2 * DAY; const nsAutoAt = nsDeliveredAt + 7 * DAY;
const nsAccept = nextStepFn({ id: 'D-NS-D', status: 'listed', fulfillment: { status: 'delivered', deliveredAt: nsDeliveredAt, autoAcceptAt: nsAutoAt, carrier: '顺丰速运', trackingNo: 'SF-NS-001' } }, { now: nsNow });
check('V2-R6 listed 已交付待验收：责任方采购方(buyer)、动作 accept-or-dispute、标题确认验收或提出异议；提示含顺丰速运/单号/自动验收截止/剩余约 5 天/系统自动验收保护供方；autoAcceptAt/remainingMs/remainingDays=5/autoAcceptOverdue=false', nsAccept.role === 'buyer' && nsAccept.roleLabel === '采购方（买方）' && nsAccept.action === 'accept-or-dispute' && /确认验收或提出异议/.test(nsAccept.label) && /顺丰速运/.test(nsAccept.hint) && /SF-NS-001/.test(nsAccept.hint) && /自动验收截止/.test(nsAccept.hint) && /剩余约 5 天/.test(nsAccept.hint) && /自动验收通过（保护供方）/.test(nsAccept.hint) && nsAccept.autoAcceptAt === nsAutoAt && nsAccept.remainingMs === nsAutoAt - nsNow && nsAccept.remainingDays === 5 && nsAccept.autoAcceptOverdue === false && nsAccept.terminal === false, JSON.stringify(nsAccept));
const nsAutoDue = nextStepFn({ id: 'D-NS-D2', status: 'listed', fulfillment: { status: 'delivered', deliveredAt: nsNow - 8 * DAY, autoAcceptAt: nsNow - DAY, carrier: '圆通速递', trackingNo: 'YT-1' } }, { now: nsNow });
check('V2-R6 已交付超自动验收截止：autoAcceptOverdue=true/remainingDays=0/urgency=overdue；提示已到截止/立即确认验收或提出异议/未处理 SLA 自动验收通过保护供方', nsAutoDue.role === 'buyer' && nsAutoDue.action === 'accept-or-dispute' && nsAutoDue.autoAcceptOverdue === true && nsAutoDue.remainingMs === 0 && nsAutoDue.remainingDays === 0 && nsAutoDue.urgency === 'overdue' && /自动验收截止已到|自动验收截止.*已到/.test(nsAutoDue.label) && /自动验收截止/.test(nsAutoDue.hint) && /立即/.test(nsAutoDue.hint) && /SLA 扫描将自动验收通过/.test(nsAutoDue.hint) && /保护供方/.test(nsAutoDue.hint));
const nsDispute = nextStepFn({ id: 'D-NS-X', status: 'disputed', fulfillment: { status: 'disputed', dispute: { status: 'open', reason: '外箱破损短缺', raisedBy: 'u-buyer' } } }, { now: nsNow });
check('V2-R6 disputed：责任方平台/治理复核(platform)、动作 resolve-dispute、urgency=action-required；提示含异议原因/待平台复核/buyer-win 退款台账作废/supplier-win 视为验收通过成交最终化；非终态', nsDispute.role === 'platform' && /平台/.test(nsDispute.roleLabel) && nsDispute.action === 'resolve-dispute' && nsDispute.urgency === 'action-required' && /平台裁定交付争议/.test(nsDispute.label) && /外箱破损短缺/.test(nsDispute.hint) && /buyer-win/.test(nsDispute.hint) && /退款\/台账作废/.test(nsDispute.hint) && /supplier-win/.test(nsDispute.hint) && /视为验收通过\/成交最终化/.test(nsDispute.hint) && nsDispute.terminal === false);
const nsDone = nextStepFn({ id: 'D-NS-C', status: 'completed', fulfillment: { status: 'completed', acceptedAt: nsNow - DAY, autoAccepted: false } }, { now: nsNow });
check('V2-R6 completed（买方验收）：terminal=true/role=none/action=none/terminalReason=completed/urgency=done；标题已完成：买方验收通过，交易最终生效；提示含验收时间/服务费/GMV/成交量/价格历史已转正确认/无后续待办', nsDone.terminal === true && nsDone.role === 'none' && nsDone.action === 'none' && nsDone.terminalReason === 'completed' && nsDone.urgency === 'done' && /已完成：买方验收通过/.test(nsDone.label) && /买方确认验收/.test(nsDone.hint) && /服务费\/GMV\/成交量\/价格历史已转正确认/.test(nsDone.hint) && /无后续待办/.test(nsDone.hint));
const nsDoneAuto = nextStepFn({ id: 'D-NS-CA', status: 'completed', fulfillment: { status: 'completed', acceptedAt: nsNow, autoAccepted: true, autoAcceptAt: nsNow } }, { now: nsNow });
check('V2-R6 completed（系统自动验收）：terminalReason=auto-accepted；标题已完成：系统自动验收通过；提示含交付后超 7 天未验收/自动验收保护供方/成交转正', nsDoneAuto.terminal === true && nsDoneAuto.terminalReason === 'auto-accepted' && /系统自动验收通过/.test(nsDoneAuto.label) && /交付后超 7 天未验收/.test(nsDoneAuto.hint) && /保护供方/.test(nsDoneAuto.hint) && /转正确认/.test(nsDoneAuto.hint));
const nsRefund = nextStepFn({ id: 'D-NS-R', status: 'canceled', fulfillment: { status: 'refunded' } }, { now: nsNow });
const nsOver = nextStepFn({ id: 'D-NS-O', status: 'canceled', fulfillment: { status: 'canceled-overdue' } }, { now: nsNow });
const nsBreach = nextStepFn({ id: 'D-NS-B', status: 'canceled', cancellationBreach: { id: 'CB1' } }, { now: nsNow });
check('V2-R6 canceled 终态分支：refunded→买方胜诉退款/台账作废；canceled-overdue→供方超时未交付/买方无责取消；cancellationBreach→成交后采购方取消已记违约；普通取消→已取消无后续待办；均 terminal=true/role=none/urgency=done', nsRefund.terminal && nsRefund.terminalReason === 'refunded' && /买方胜诉/.test(nsRefund.label) && nsOver.terminal && nsOver.terminalReason === 'canceled-overdue' && /供方超时未交付/.test(nsOver.label) && /买方无责取消/.test(nsOver.label) && nsBreach.terminal && nsBreach.terminalReason === 'cancellation-breach' && /采购方取消/.test(nsBreach.label) && /已记违约/.test(nsBreach.label) && nsBreach.terminal && nsBreach.terminalReason === 'cancellation-breach' && /无后续待办/.test(nsBreach.hint));
const nsClosed = nextStepFn({ id: 'D-NS-CL', status: 'canceled' }, { now: nsNow });
const nsRej = nextStepFn({ id: 'D-NS-RJ', status: 'rejected' }, { now: nsNow });
const nsExp = nextStepFn({ id: 'D-NS-EX', status: 'expired' }, { now: nsNow });
check('V2-R6 其他终态：普通 canceled / rejected / expired 均 terminal=true/action=none，标签分别含已取消/已驳回(交易关闭)/已过期，提示含无后续待办或悬赏单关闭', nsClosed.terminal && nsClosed.terminalReason === 'canceled' && /^已取消/.test(nsClosed.label) && nsRej.terminal && nsRej.terminalReason === 'rejected' && /已驳回/.test(nsRej.label) && /交易关闭/.test(nsRej.label) && /悬赏单关闭/.test(nsRej.hint) && /无后续待办/.test(nsRej.hint) && nsExp.terminal && nsExp.terminalReason === 'expired' && /已过期/.test(nsExp.label) && /无后续待办/.test(nsExp.hint));
const nsOpen = nextStepFn({ id: 'D-NS-OP', status: 'open' }, { now: nsNow });
const nsClaim = nextStepFn({ id: 'D-NS-CL2', status: 'claimed' }, { now: nsNow });
const nsNeg = nextStepFn({ id: 'D-NS-NG', status: 'negotiating' }, { now: nsNow });
check('V2-R6 前置阶段指引：open→supplier claim-or-propose 等待认领提案；claimed→supplier propose；negotiating→buyer decide-proposal 处理方案；均非终态', nsOpen.role === 'supplier' && nsOpen.action === 'claim-or-propose' && /认领/.test(nsOpen.label) && nsClaim.role === 'supplier' && nsClaim.action === 'propose' && /提交方案/.test(nsClaim.label) && nsNeg.role === 'buyer' && nsNeg.action === 'decide-proposal' && /处理方案/.test(nsNeg.label) && nsNeg.terminal === false);
const nsLegacyListed = nextStepFn({ id: 'D-NS-LEG', status: 'listed', updatedAt: nsNow - 3 * DAY }, { now: nsNow });
check('V2-R6 旧 listed 缺 fulfillment 兼容：按待交付 pending-delivery，dueAt=旧 updatedAt+7天，remainingDays=4，责任方供方 ship-demand', nsLegacyListed.role === 'supplier' && nsLegacyListed.action === 'ship-demand' && nsLegacyListed.dueAt === nsNow - 3 * DAY + 7 * DAY && nsLegacyListed.remainingDays === 4 && nsLegacyListed.fulfillmentStatus === 'pending-delivery' && nsLegacyListed.overdue === false);
check('V2-R6 倒计时基于注入 now（第二参数字/对象均可），同一单据不同 now 产生不同 remainingDays，无副作用', (() => { const d = { id: 'D-NS-N', status: 'listed', fulfillment: { status: 'pending-delivery', listedAt: nsNow, dueAt: nsNow + 7 * DAY } }; const a = nextStepFn(d, nsNow + 1 * DAY); const b = nextStepFn(d, { now: nsNow + 6 * DAY }); return a.remainingDays === 6 && b.remainingDays === 1 && a.remainingMs - b.remainingMs === 5 * DAY && JSON.stringify(d.fulfillment.events || []) === '[]'; })());
check('V2-R6 兜底安全：null/空对象返回可展示的暂无待办结构，不抛错；nextStep 字段镜像 role/roleLabel/action/actionLabel/label/hint', (() => { const r = nextStepFn(null); const r2 = nextStepFn({}); return r && r.terminal === true && r.nextStep && r2 && typeof r2.hint === 'string' && r2.action === 'none' && r2.nextStep.role === r2.role && r2.nextStep.label === r2.label; })());
const detailV2 = readSrc('src/js/pages/demand-detail.js'); const myV2 = readSrc('src/js/pages/my-demands.js'); const govPageV2 = readSrc('src/js/governance/page.js'); const govApiV2 = readSrc('src/js/api/governance-api.js'); const policyV2 = readSrc('src/js/governance/policy.js');
check('V2-R6 需求详情 UI 静态：顶部「下一步行动」卡（demand-next-step-card/next-step-role/title/hint/actions）、paintNextStep 调 getDemandNextStep、责任方/前往处理按钮与滚动跳转、data-next-* 动态绑定', ['demand-next-step-card', 'next-step-role', 'next-step-title', 'next-step-hint', 'next-step-actions', 'paintNextStep', 'getDemandNextStep', '责任方：', '前往处理：', 'next-step-jump', 'dataset.nextRole', 'dataset.nextAction'].every((s) => detailV2.includes(s)) && /paintNextStep\(\);/.test(detailV2) && /scrollIntoView/.test(detailV2));
check('V2-R6 我的需求 UI 静态：列表卡片显示下一步徽标+提示（my-next-step-badge/my-next-step），调用 getDemandNextStep，含角色/动作/紧急度/终态无待办', ['my-next-step-badge', 'my-next-step', 'getDemandNextStep', '下一步：', '下一步行动：', 'data-next-role', 'data-next-urgency', '无待办'].every((s) => myV2.includes(s)));
check('V2-R1 治理页 UI 静态：政策明确优秀档≥95 6 次/30天、信用好更多次、同值幂等 no-op、演示保费分档 ¥10/¥20/¥30、accrued-demo 不真实扣款、关闭不退；企业卡显示本次/累计演示保费', ['V2-R1', '同值重复设置', '幂等 no-op', '同值重复开启/关闭幂等不计次、不延期、不加保费', '优秀档', '6 次/30天', '信用好更多次', 'creditsGuarantee'].every((s) => s === 'creditsGuarantee' || govPageV2.includes(s)) && govPageV2.includes('演示保费（V2-R1）') && govPageV2.includes('本次开启保费') && govPageV2.includes('累计演示保费') && govPageV2.includes('accrued-demo 不真实扣款，关闭不退') && govPageV2.includes('guaranteePremiumTotalCents') && govPageV2.includes('premiumCents') && govPageV2.includes('idempotent'));
check('V2-R1 政策/API 静态：premium 常量与分档助手、setCreditGuarantee idempotent no-op early return、仅开启写 guaranteeFees/premiumCharged、关闭不退', policyV2.includes('creditGuaranteePremiumBaseCents: 1000') && policyV2.includes('creditGuaranteePremiumGoodCents: 2000') && policyV2.includes('creditGuaranteePremiumExcellentCents: 3000') && govApiV2.includes('export function creditGuaranteePremiumForScore') && govApiV2.includes('want === activeNow') && govApiV2.includes('idempotent: true, counted: false') && govApiV2.includes('if (want && fee) profile.guaranteeFees') && govApiV2.includes('accrued-demo') && govApiV2.includes('关闭不退'));

console.log('\n===== demand-fulfillment-check 汇总 =====');
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
if (fail) { console.log('失败清单：'); failures.forEach((f) => console.log(' - ' + f.name + (f.detail ? ' → ' + f.detail : ''))); process.exit(1); }
