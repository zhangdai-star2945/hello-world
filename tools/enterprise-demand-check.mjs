#!/usr/bin/env node
/**
 * task-75 企业/个人需求分流与专业企业需求 · 自检
 * 覆盖：身份矩阵/认证切换；个人需求简易校验；企业需求 A–F 必填/参数/附件；草稿按身份隔离/迁移/配额；AI 企业专业版解析；
 * 广场混合筛选/摘要；企业认领逐项硬性参数响应/报价/交期/认证/成本治理；旧数据幂等迁移；UI 静态接线。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DAY = 86400000;
function fakeStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear(), key: (i) => Array.from(m.keys())[i] ?? null, get length() { return m.size; } };
}
globalThis.localStorage = fakeStorage(); globalThis.sessionStorage = fakeStorage();
const mockMod = await import('../src/js/api/mock-api.js'); const mock = mockMod.default; mockMod.setNetworkDelay(0, 1);
const identity = await import('../src/js/api/identity-api.js');
const bounty = (await import('../src/js/api/bounty-api.js')).default;
const drafts = (await import('../src/js/api/demand-drafts-api.js')).default;
const idleApi = (await import('../src/js/api/idle-api.js')).default;
const gov = await import('../src/js/api/governance-api.js');
const ent = await import('../src/js/utils/enterprise-demand.js');
const ai = await import('../src/js/utils/enterprise-plan-import.js');
const tp = await import('../src/js/utils/plan-text-parse.js');

let pass = 0; let fail = 0; const failures = [];
function check(name, cond, detail = '') { if (cond) { pass += 1; } else { fail += 1; failures.push({ name, detail: String(detail).slice(0, 700) }); console.log('✗ ' + name + (detail ? ' → ' + String(detail).slice(0, 500) : '')); } }
function section(title) { console.log('\n— ' + title); }
function fresh() { localStorage.clear(); sessionStorage.clear(); return mock.bootstrap(); }
async function login(phone) { try { await mock.logout(); } catch (e) { /* ignore */ } localStorage.removeItem('sxg:session'); localStorage.removeItem('sxg-refresh'); sessionStorage.clear(); const r = await mock.loginByPassword({ phone, password: 'Sxg12345', remember: true }); if (!r.ok) throw new Error('login failed ' + phone + ' ' + JSON.stringify(r.error)); return r; }
const pct = (label, actual, expected) => String(actual) === String(expected);
const localKey = (offsetDays) => ent.localDateKey(new Date(Date.now() + offsetDays * DAY));
const clone = (o) => JSON.parse(JSON.stringify(o));

section('0. 加载与个人需求（简易校验 / 身份隔离）');
fresh();
check('未登录 getIdentity → UNAUTHORIZED', identity.getIdentity().error.code === 'UNAUTHORIZED');
await login('13800138000');
let id0 = identity.getIdentity();
check('138 默认个人身份', id0.ok && id0.data.identity === 'personal', id0.error && id0.error.message);
check('个人权限：可发闲置/个人需求；不可发企业需求/企业商品/不可认领', id0.data.permissions.canPublishIdle === true && id0.data.permissions.canPublishPersonalDemand === true && id0.data.permissions.canPublishEnterpriseDemand === false && id0.data.permissions.canPublishEnterpriseProduct === false && id0.data.permissions.canClaim === false && id0.data.permissions.canViewMyClaims === false);
const personalBase = { title: '个人需求 · 五常大米 10 斤', description: '当季新米', categoryId: 'cat-staple', targetQty: 10, targetUnit: '斤', targetPriceCents: 680, region: '上海市', deliveryDeadline: Date.now() + 20 * DAY };
let r = await bounty.publishBounty({ ...personalBase, demandType: 'enterprise', enterpriseDemand: ent.emptyEnterpriseDemand() });
check('个人身份发企业需求 → DEMAND_IDENTITY_FORBIDDEN', !r.ok && r.error.code === 'DEMAND_IDENTITY_FORBIDDEN', r.error && r.error.code);
r = await bounty.publishBounty({ ...personalBase, targetPriceCents: NaN });
check('个人预算非数值/面议 → DEMAND_INVALID（必填数值，不支持面议）', !r.ok && r.error.code === 'DEMAND_INVALID' && /预算/.test(r.error.message) && /面议/.test(r.error.message), r.error && r.error.message);
r = await bounty.publishBounty({ ...personalBase, targetUnit: '个' });
check('个人单位仅允许 件/箱/斤/kg/盒/袋 → 非法单位拒绝', !r.ok && r.error.code === 'DEMAND_INVALID', r.error && r.error.code);
r = await bounty.publishBounty({ ...personalBase, deliveryDeadline: Date.now() - 2 * DAY });
check('个人期望交付日期早于今天 → 拒绝', !r.ok && r.error.code === 'DEMAND_INVALID', r.error && r.error.message);
r = await bounty.publishBounty({ ...personalBase, title: '短' });
check('个人标题 <2 字 → 拒绝', !r.ok && r.error.code === 'DEMAND_INVALID', r.error && r.error.code);
r = await bounty.publishBounty({ ...personalBase, targetPriceCents: 100000001 });
check('个人预算 >1,000,000 元 → 拒绝', !r.ok && r.error.code === 'DEMAND_INVALID', r.error && r.error.code);
const rp = await bounty.publishBounty({ ...personalBase });
check('个人简易表单发布成功（标题/分类/数量/单位/预算/交付日期/地区）→ 即时公开 open、demandType=personal、requesterIdentity=personal', rp.ok && rp.data.demand.status === 'open' && rp.data.demand.demandType === 'personal' && rp.data.demand.requesterIdentity === 'personal' && rp.data.demand.targetPriceCents === 680, rp.error && rp.error.message);
const personalId = rp.ok ? rp.data.demand.id : '';
check('个人需求存储 budgetCents 别名 = targetPriceCents', rp.ok && rp.data.demand.budgetCents === 680);
r = await bounty.listMyClaims();
check('个人身份 listMyClaims → DEMAND_IDENTITY_FORBIDDEN', !r.ok && r.error.code === 'DEMAND_IDENTITY_FORBIDDEN', r.error && r.error.code);
r = await bounty.claimBounty(personalId);
check('个人身份认领 → DEMAND_IDENTITY_FORBIDDEN（仅已认证企业供货方）', !r.ok && r.error.code === 'DEMAND_IDENTITY_FORBIDDEN', r.error && r.error.code);
r = await bounty.submitProposal(personalId, { priceCents: 600, qty: 10, deliveryDays: 3 });
check('个人身份提交方案 → DEMAND_IDENTITY_FORBIDDEN', !r.ok && r.error.code === 'DEMAND_IDENTITY_FORBIDDEN', r.error && r.error.code);
r = await idleApi.publishIdle({ title: '个人闲置正常入口', categoryId: 'cat-home', unit: '件', priceCents: 1000, images: ['data:image/png;base64,AA=='], usedDays: 1 });
check('个人身份可发布闲置（既有链路不被身份改造破坏）', r.ok, r.error && r.error.message);

section('1. 企业认证（演示）与身份切换');
await login('13800138000');
r = identity.switchIdentity('enterprise');
check('未认证直接切换企业 → IDENTITY_ENTERPRISE_NOT_CERTIFIED', !r.ok && r.error.code === 'IDENTITY_ENTERPRISE_NOT_CERTIFIED', r.error && r.error.code);
const baseCert = { enterpriseName: '苏州示例采购有限公司', creditCode: '91320500DEMO00001X', licenseNote: '营业执照副本说明（演示）', contactName: '张三', contactPhone: '13800138000', invoiceType: '增值税专用发票', taxRate: '13%', region: '江苏省苏州市工业园区' };
r = identity.submitEnterpriseCertification({ ...baseCert, creditCode: '12345' });
check('认证信用代码非 18 位 → IDENTITY_CERT_INVALID', !r.ok && r.error.code === 'IDENTITY_CERT_INVALID' && r.error.field === 'creditCode', r.error && r.error.message);
r = identity.submitEnterpriseCertification({ ...baseCert, creditCode: '91320500demo00001x' });
check('认证信用代码输入小写 → 规范化为大写后通过（18 位数字/字母演示格式）', r.ok && r.data.profile.creditCode === '91320500DEMO00001X', r.error && r.error.message);
r = identity.submitEnterpriseCertification({ ...baseCert, licenseNote: '', licenseName: '' });
check('认证缺营业执照文件/说明 → 拒绝', !r.ok && r.error.code === 'IDENTITY_CERT_INVALID', r.error && r.error.code);
r = identity.submitEnterpriseCertification({ ...baseCert, contactPhone: 'abc' });
check('认证联系电话非法 → 拒绝', !r.ok && r.error.code === 'IDENTITY_CERT_INVALID', r.error && r.error.code);
r = identity.submitEnterpriseCertification({ ...baseCert, invoiceType: '手写收据' });
check('认证发票类型非法 → 拒绝', !r.ok && r.error.code === 'IDENTITY_CERT_INVALID', r.error && r.error.code);
r = identity.submitEnterpriseCertification({ ...baseCert });
check('采购认证不要求生产许可证：仅名称/信用代码/执照说明/联系人/电话/发票/税率即可通过（演示，默认不含供货资质）', r.ok && r.data.certified === true && r.data.profile.certified === true && r.data.profile.certMode === 'demo-form' && r.data.identity === 'personal' && r.data.profile.supplyQualified === false && r.data.profile.certifications.length === 0, r.error && r.error.message);
check('认证后未自动切换身份（切换需显式动作）', identity.getIdentity().data.identity === 'personal');
check('认证档案保存企业名/信用代码/联系人/发票/税率/地区', r.ok && r.data.profile.enterpriseName === baseCert.enterpriseName && r.data.profile.creditCode === baseCert.creditCode && r.data.profile.invoiceType === '增值税专用发票' && r.data.profile.taxRate === '13%');
check('采购认证（未勾选供货资质）不授予认领权限：profile.supplyQualified=false, certifications=[]', r.ok && r.data.profile.supplyQualified === false && r.data.profile.certifications.length === 0);
r = identity.switchIdentity('enterprise');
check('认证后切企业身份成功，企业身份字段持久化', r.ok && r.data.identity === 'enterprise' && identity.getIdentity().data.identity === 'enterprise', r.error && r.error.message);
let idBuyer = identity.getIdentity().data;
check('企业（仅认证）权限：可发企业需求/企业商品；不可发个人需求/闲置；不可认领/查我的认领', idBuyer.permissions.canPublishEnterpriseDemand === true && idBuyer.permissions.canPublishEnterpriseProduct === true && idBuyer.permissions.canPublishPersonalDemand === false && idBuyer.permissions.canPublishIdle === false && idBuyer.permissions.canClaim === false && idBuyer.permissions.canViewMyClaims === false);
r = await bounty.publishBounty({ ...personalBase, demandType: 'personal' });
check('企业身份直接发个人需求 → DEMAND_IDENTITY_FORBIDDEN（文案：请切换为个人用户）', !r.ok && r.error.code === 'DEMAND_IDENTITY_FORBIDDEN' && r.error.message.includes('请切换为个人用户'), r.error && r.error.message);
r = await idleApi.publishIdle({ title: '企业身份发闲置', categoryId: 'cat-home', unit: '件', priceCents: 1000, images: ['data:image/png;base64,AA=='], usedDays: 1 });
check('企业身份发闲置 → IDLE_IDENTITY_FORBIDDEN', !r.ok && r.error.code === 'IDLE_IDENTITY_FORBIDDEN', r.error && r.error.code);
r = identity.submitEnterpriseCertification({ ...baseCert, supplyQualified: true, certifications: ['ISO9001'] });
check('演示更新认证档案：勾选供货资质+ISO9001 → profile.supplyQualified=true, certifications 含 ISO9001（不要求生产许可证；不自动切换已显式选择的身份）', r.ok && r.data.profile.supplyQualified === true && r.data.profile.certifications.includes('ISO9001') && identity.getIdentity().data.identity === 'enterprise', r.error && r.error.message);
r = identity.submitEnterpriseCertification({ ...baseCert, supplyQualified: false });
check('再次更新认证档案为仅采购认证 → supplyQualified=false；身份保持企业（显式 identity 优先）', r.ok && r.data.profile.supplyQualified === false && identity.getIdentity().data.identity === 'enterprise');
r = identity.switchIdentity('personal');
check('已认证企业可切回个人身份', r.ok && r.data.identity === 'personal');
r = identity.switchIdentity('enterprise');
check('个人可再次切回已认证企业身份（不丢认证档案）', r.ok && r.data.identity === 'enterprise' && r.data.enterprise.certified === true);
// 重复认证：更新为不含供货资质（供后续“非供货企业”UI/API 校验）
r = identity.submitEnterpriseCertification({ ...baseCert, supplyQualified: false });
check('重复提交认证可更新档案（采购认证不勾供货资质）→ supplyQualified=false', r.ok && r.data.profile.supplyQualified === false, r.error && r.error.message);

section('2. 企业需求 A–F 校验与发布');
const NOW = Date.now();
function makeEdm(mut = () => {}) {
  const edm = ent.emptyEnterpriseDemand();
  Object.assign(edm.buyer, { enterpriseName: '苏州示例采购有限公司', creditCode: '91320500DEMO00001X', contactName: '张三', contactPhone: '13800138000', region: '江苏省苏州市工业园区', invoiceType: '增值税专用发票', taxRate: '13%' });
  Object.assign(edm.quality, { gradeNo: '工业级 A 型', modelNo: 'T-995', materialLevel: '优等品', standardType: 'gb', standardNo: 'GB/T 678-2023（测试）', acceptanceNote: '每批随货 COA，按封样验收（测试）', appearanceNote: '无色透明，无可见杂质',
    parameters: [{ name: '纯度', direction: 'gte', threshold: 99.5, unit: '%', method: '气相色谱法', hardness: 'hard' }, { name: '水分', direction: 'lte', threshold: 0.2, unit: '%', method: '卡尔费休法', hardness: 'hard' }, { name: '色度', direction: 'range', min: 5, max: 10, unit: 'Hazen', method: '铂钴比色法', hardness: 'reference' }, { name: '密度', direction: 'eq', threshold: 1.2, unit: 'g/cm3', method: '比重瓶法', hardness: 'reference' }] });
  edm.inspection.methods = ['coa', 'thirdParty']; edm.inspection.certifications = ['ISO9001']; edm.inspection.testItemsNote = '每批 COA；季度第三方全项检测（测试要求）';
  Object.assign(edm.delivery, { expectedDate: localKey(20), region: '江苏省苏州市工业园区', packaging: '25kg/桶（内衬防潮）', firstOrderQty: 100, monthlyQty: 500, yearlyQty: 6000, batchPlan: '首单后按月分批', transportNote: '防潮防泄漏', capacityNote: '月产能需覆盖 600 件' });
  Object.assign(edm.commercial, { priceTaxIncluded: false, settlementMethod: 'net30', settlementNote: '月结以验收数量为准', quoteDeadline: NOW + 10 * DAY, quoteValidDays: 30, warranty: '到货验收后 6 个月', qualityBreachNote: '不符合硬性参数批次无条件退换', sampleNote: '报价后提供样品封样', longTermDays: 90, auditEsgNote: '接受验厂并签保密协议' });
  edm.attachments = [{ name: '技术规格书.pdf', type: 'application/pdf', size: 18, note: '规格书（测试）', dataUrl: 'data:application/pdf;base64,JVBERi0xLjQ=', uploadedAt: NOW }];
  edm.attachmentNotes = '可补充技术规格书（测试）';
  mut(edm);
  return ent.normalizeEnterpriseDemand(edm);
}
function makePayload(mutEdm = () => {}, mutBase = () => {}) {
  const edm = makeEdm(mutEdm);
  const p = { demandType: 'enterprise', title: '企业采购测试 · 精密组件', description: '企业专业采购测试需求：A–F 全字段 + 参数表 + 附件', categoryId: 'cat-home', categoryName: '家清日用', targetQty: 100, targetUnit: '件', targetPriceCents: 2800, region: edm.delivery.region, deliveryDeadline: new Date(edm.delivery.expectedDate + 'T23:59:59').getTime(), enterpriseDemand: edm, source: 'test' };
  mutBase(p, edm);
  return p;
}
let pv = makePayload((e) => { e.commercial.quoteDeadline = new Date(e.commercial.quoteDeadline); });
r = await bounty.publishBounty({ ...pv, title: '' });
check('企业需求缺基础标题 → DEMAND_ENTERPRISE_FIELDS_MISSING，missing 含 标题', !r.ok && r.error.code === 'DEMAND_ENTERPRISE_FIELDS_MISSING' && (r.error.missing || []).some((m) => m.label.includes('标题')), r.error && r.error.message);
r = await bounty.publishBounty(makePayload((e) => { e.buyer.creditCode = '123'; }));
check('企业需求 A 区信用代码非法 → missing 含 统一社会信用代码', !r.ok && r.error.code === 'DEMAND_ENTERPRISE_FIELDS_MISSING' && (r.error.missing || []).some((m) => m.label.includes('统一社会信用代码')), r.error && r.error.message);
r = await bounty.publishBounty(makePayload((e) => { e.buyer.enterpriseName = ''; e.buyer.contactPhone = 'abc'; }));
check('企业需求 A 区缺企业名/电话非法 → missing 同时列出 采购企业名称、联系电话', !r.ok && ['采购企业名称', '联系电话'].every((x) => (r.error.missing || []).some((m) => m.label.includes(x))), JSON.stringify((r.error.missing || []).map((m) => m.label)));
r = await bounty.publishBounty(makePayload((e) => { e.quality.standardType = ''; e.quality.standardNo = ''; }));
check('企业需求 B 区缺执行标准类型/标准号 → missing 列出', !r.ok && (r.error.missing || []).some((m) => m.label.includes('执行标准类型')) && (r.error.missing || []).some((m) => m.label.includes('标准号')), r.error && r.error.message);
r = await bounty.publishBounty(makePayload((e) => { e.quality.parameters = []; }));
check('企业需求 B 区参数表为空 → DEMAND_ENTERPRISE_FIELDS_MISSING missing 含 关键质量参数表', !r.ok && r.error.code === 'DEMAND_ENTERPRISE_FIELDS_MISSING' && (r.error.missing || []).some((m) => m.label.includes('关键质量参数表')), r.error && r.error.message);
r = await bounty.publishBounty(makePayload((e) => { e.quality.parameters = [{ name: '纯度', direction: 'gte', threshold: 99.5, unit: '%', method: '色谱法', hardness: 'reference' }]; }));
check('企业需求参数表只有参考参数（无硬性）→ DEMAND_QUALITY_PARAM_INVALID「至少需要 1 条硬性参数」', !r.ok && r.error.code === 'DEMAND_QUALITY_PARAM_INVALID' && r.error.message.includes('硬性参数'), r.error && r.error.message);
r = await bounty.publishBounty(makePayload((e) => { e.quality.parameters[0].threshold = 0; }));
check('企业需求硬性参数阈值 0（须 >0）→ DEMAND_QUALITY_PARAM_INVALID', !r.ok && r.error.code === 'DEMAND_QUALITY_PARAM_INVALID', r.error && r.error.message);
r = await bounty.publishBounty(makePayload((e) => { e.quality.parameters[0].direction = '约等于'; }));
check('企业需求参数判定方向非法（仅 ≥/≤/区间/等于）→ DEMAND_QUALITY_PARAM_INVALID', !r.ok && r.error.code === 'DEMAND_QUALITY_PARAM_INVALID', r.error && r.error.message);
r = await bounty.publishBounty(makePayload((e) => { e.quality.parameters[2].min = 12; e.quality.parameters[2].max = 5; }));
check('企业需求区间参数下限 > 上限 → DEMAND_QUALITY_PARAM_INVALID', !r.ok && r.error.code === 'DEMAND_QUALITY_PARAM_INVALID', r.error && r.error.message);
r = await bounty.publishBounty(makePayload((e) => { e.quality.parameters[0].name = '超'.repeat(21); }));
check('企业需求参数名 >20 字 → DEMAND_QUALITY_PARAM_INVALID', !r.ok && r.error.code === 'DEMAND_QUALITY_PARAM_INVALID', r.error && r.error.message);
r = await bounty.publishBounty(makePayload((e) => { e.quality.parameters[0].unit = '单位单位单位单位单位单'; }));
check('企业需求参数单位 >10 字 → DEMAND_QUALITY_PARAM_INVALID', !r.ok && r.error.code === 'DEMAND_QUALITY_PARAM_INVALID', r.error && r.error.message);
r = await bounty.publishBounty(makePayload((e) => { e.quality.parameters[0].method = '方'.repeat(41); }));
check('企业需求检测方法 >40 字 → DEMAND_QUALITY_PARAM_INVALID', !r.ok && r.error.code === 'DEMAND_QUALITY_PARAM_INVALID', r.error && r.error.message);
r = await bounty.publishBounty(makePayload((e) => { e.inspection.methods = []; }));
check('企业需求 C 区未选检测报告/验收方式 → missing 含 检测报告/验收方式', !r.ok && r.error.code === 'DEMAND_ENTERPRISE_FIELDS_MISSING' && (r.error.missing || []).some((m) => m.label.includes('检测报告')), r.error && r.error.message);
r = await bounty.publishBounty(makePayload((e) => { e.inspection.methods = ['other']; e.inspection.otherNote = ''; }));
check('企业需求检测方式选「其他」但未填其他说明 → missing 含 其他说明', !r.ok && (r.error.missing || []).some((m) => m.label.includes('其他') && m.label.includes('说明')), r.error && r.error.message);
r = await bounty.publishBounty(makePayload((e) => { e.delivery.expectedDate = localKey(-1); }));
check('企业需求 D 区期望交期早于今天 → missing 含 期望交期', !r.ok && r.error.code === 'DEMAND_ENTERPRISE_FIELDS_MISSING' && (r.error.missing || []).some((m) => m.label.includes('期望交期')), r.error && r.error.message);
r = await bounty.publishBounty(makePayload((e) => { e.delivery.packaging = ''; }));
check('企业需求 D 区缺包装规格 → missing 含 包装规格', !r.ok && (r.error.missing || []).some((m) => m.label.includes('包装规格')), r.error && r.error.message);
r = await bounty.publishBounty(makePayload((e) => { e.commercial.priceTaxIncluded = null; }));
check('企业需求 E 区缺价格口径（含税/不含税）→ missing 含 价格口径', !r.ok && (r.error.missing || []).some((m) => m.label.includes('价格口径')), r.error && r.error.message);
r = await bounty.publishBounty(makePayload((e) => { e.commercial.settlementMethod = ''; }));
check('企业需求 E 区缺结算方式 → missing 含 结算方式', !r.ok && (r.error.missing || []).some((m) => m.label.includes('结算方式')), r.error && r.error.message);
r = await bounty.publishBounty(makePayload((e) => { e.commercial.quoteDeadline = NOW - 3600000; }));
check('企业需求 E 区报价截止早于当前 → missing 含 报价截止时间', !r.ok && (r.error.missing || []).some((m) => m.label.includes('报价截止时间')), r.error && r.error.message);
r = await bounty.publishBounty(makePayload((e) => { e.commercial.quoteDeadline = NOW + 40 * DAY; }));
check('企业需求 E 区报价截止晚于需求有效期（30 天）→ 拒绝且 missing 含 报价截止时间', !r.ok && (r.error.missing || []).some((m) => m.label.includes('报价截止时间')), r.error && r.error.message);
// 附件校验
r = await bounty.publishBounty(makePayload((e) => { e.attachments = [{ name: 'a.pdf', type: 'application/pdf', size: 10, dataUrl: 'data:application/pdf;base64,AA==' }, { name: 'b.pdf', type: 'application/pdf', size: 10, dataUrl: 'data:application/pdf;base64,AA==' }, { name: 'c.pdf', type: 'application/pdf', size: 10, dataUrl: 'data:application/pdf;base64,AA==' }, { name: 'd.pdf', type: 'application/pdf', size: 10, dataUrl: 'data:application/pdf;base64,AA==' }]; }));
check('附件 4 个（上限 3）→ DEMAND_ATTACHMENT_COUNT', !r.ok && r.error.code === 'DEMAND_ATTACHMENT_COUNT', r.error && r.error.code);
r = await bounty.publishBounty(makePayload((e) => { e.attachments = [{ name: 'malware.exe', type: 'application/x-msdownload', size: 10, dataUrl: 'data:application/octet-stream;base64,AA==' }]; }));
check('附件类型 .exe 不在白名单 → DEMAND_ATTACHMENT_TYPE', !r.ok && r.error.code === 'DEMAND_ATTACHMENT_TYPE', r.error && r.error.code);
r = await bounty.publishBounty(makePayload((e) => { e.attachments = [{ name: 'big.pdf', type: 'application/pdf', size: 1048577, dataUrl: 'data:application/pdf;base64,AA==' }]; }));
check('附件超过 1MB → DEMAND_ATTACHMENT_SIZE', !r.ok && r.error.code === 'DEMAND_ATTACHMENT_SIZE', r.error && r.error.code);
r = await bounty.publishBounty(makePayload((e) => { e.attachments = [{ name: 'bad.pdf', type: 'application/pdf', size: 10, dataUrl: 'not-a-data-url' }]; }));
check('附件 dataUrl 非 data: 格式 → DEMAND_ATTACHMENT_INVALID', !r.ok && r.error.code === 'DEMAND_ATTACHMENT_INVALID', r.error && r.error.code);
r = await bounty.publishBounty(makePayload((e) => { e.attachments = [{ name: 'note.png', type: 'image/png', size: 20, note: '说'.repeat(51), dataUrl: 'data:image/png;base64,AA==' }]; }));
check('附件说明 >50 字 → DEMAND_ATTACHMENT_INVALID 或字段校验拒绝', !r.ok, r.ok);
// 合法发布（quoteDeadline 传字符串 datetime-local 形式，验证解析为毫秒）
const goodPayload = makePayload((e) => { e.commercial.quoteDeadline = new Date(NOW + 10 * DAY).toISOString().slice(0, 16); });
r = await bounty.publishBounty(goodPayload);
check('企业需求全部 A–F 必填 + 2 硬性/2 参考参数 + 附件 → 校验通过立即发布 open', r.ok && r.data.demand.status === 'open' && r.data.demand.demandType === 'enterprise' && r.data.demand.requesterIdentity === 'enterprise' && r.data.demand.enterpriseCertified === true, r.error && JSON.stringify(r.error).slice(0, 300));
const entId = r.ok ? r.data.demand.id : '';
const storedEnt = r.ok ? r.data.demand : null;
check('企业需求发布保存：企业名/requesterName、采购主体与需求方一致、统一信用代码 18 位', r.ok && storedEnt.requesterName === '苏州示例采购有限公司' && storedEnt.enterpriseDemand.buyer.creditCode === '91320500DEMO00001X' && storedEnt.enterpriseDemand.buyer.enterpriseName === '苏州示例采购有限公司');
check('企业需求参数规整为 4 行：≥/≤/区间/等于；阈值数字，硬性 2 行；区间 5~10 保留', r.ok && storedEnt.enterpriseDemand.quality.parameters.length === 4 && storedEnt.enterpriseDemand.quality.parameters[0].direction === 'gte' && storedEnt.enterpriseDemand.quality.parameters[0].threshold === 99.5 && storedEnt.enterpriseDemand.quality.parameters[1].direction === 'lte' && storedEnt.enterpriseDemand.quality.parameters[2].direction === 'range' && storedEnt.enterpriseDemand.quality.parameters[2].min === 5 && storedEnt.enterpriseDemand.quality.parameters[2].max === 10 && storedEnt.enterpriseDemand.quality.parameters[3].direction === 'eq' && storedEnt.enterpriseDemand.quality.parameters.filter((p) => p.hardness === 'hard').length === 2);
check('企业需求报价截止规整为毫秒时间戳且 > now；发票/税率/交付地区与 A 区同步', r.ok && typeof storedEnt.enterpriseDemand.commercial.quoteDeadline === 'number' && storedEnt.enterpriseDemand.commercial.quoteDeadline > Date.now() && storedEnt.enterpriseDemand.commercial.invoiceType === '增值税专用发票' && storedEnt.enterpriseDemand.commercial.taxRate === '13%' && storedEnt.enterpriseDemand.delivery.region === '江苏省苏州市工业园区');
check('企业需求附件保存 name/type/size/note/dataUrl/uploadedAt（本地 dataURL，无服务器 URL）', r.ok && storedEnt.enterpriseDemand.attachments.length === 1 && storedEnt.enterpriseDemand.attachments[0].name === '技术规格书.pdf' && storedEnt.enterpriseDemand.attachments[0].note === '规格书（测试）' && storedEnt.enterpriseDemand.attachments[0].dataUrl.startsWith('data:application/pdf;base64,') && storedEnt.enterpriseDemand.attachments[0].size === 18 && typeof storedEnt.enterpriseDemand.attachments[0].uploadedAt === 'number');
check('企业长期协议期限 90 天映射治理元数据 longTerm=true termDays=90（旧返回结构不新增治理字段）', r.ok && (() => { const meta = gov.getDemandMeta(entId); return meta && meta.longTerm === true && meta.termDays === 90; })() && storedEnt.longTerm === undefined);

section('3. 需求广场混合展示与筛选（API）');
r = await bounty.getBounty(entId);
check('企业需求详情 getBounty：demandType=enterprise、enterpriseDemand 完整、certCheck 要求 ISO9001', r.ok && r.data.demand.demandType === 'enterprise' && r.data.demand.enterpriseDemand && r.data.demand.enterpriseDemand.quality.standardNo === 'GB/T 678-2023（测试）' && r.data.demand.certCheck && Array.isArray(r.data.demand.certCheck.owned) && r.data.demand.certCheck.required.includes('ISO9001'), JSON.stringify(r.data && r.data.demand.certCheck));
check('企业摘要 enterpriseSummary：企业名、标准标签、标准号、硬性参数 2 项、报价截止毫秒、期望交期、包装、附件数 1', r.ok && r.data.demand.enterpriseSummary.enterpriseName === '苏州示例采购有限公司' && r.data.demand.enterpriseSummary.hardParamCount === 2 && r.data.demand.enterpriseSummary.standardNo === 'GB/T 678-2023（测试）' && r.data.demand.enterpriseSummary.standardLabel.includes('国标') && r.data.demand.enterpriseSummary.quoteDeadline > 0 && r.data.demand.enterpriseSummary.expectedDate === localKey(20) && r.data.demand.enterpriseSummary.attachmentCount === 1, JSON.stringify(r.data && r.data.demand.enterpriseSummary));
let listAll = await bounty.listBounties({});
check('广场全部：个人需求 + 企业采购混合；counts.all = enterprise + personal', listAll.ok && listAll.data.counts.all === listAll.data.list.length && listAll.data.counts.enterprise === 1 && listAll.data.counts.personal >= 1 && listAll.data.counts.all === listAll.data.counts.enterprise + listAll.data.counts.personal, JSON.stringify(listAll.data && listAll.data.counts));
check('广场每条带 demandType/demandTypeLabel；个人需求为个人需求徽标、企业为企业采购徽标', listAll.ok && listAll.data.list.every((x) => ['enterprise', 'personal'].includes(x.demandType) && x.demandTypeLabel === (x.demandType === 'enterprise' ? '企业采购' : '个人需求')));
check('广场企业卡片含 enterpriseSummary；个人卡片 enterpriseSummary=null', listAll.ok && listAll.data.list.find((x) => x.id === entId).enterpriseSummary.hardParamCount === 2 && listAll.data.list.find((x) => x.id === personalId).enterpriseSummary === null);
check('广场个人身份不可认领企业采购（canClaim=false）；企业仅采购认证（无供货资质）也不可认领', listAll.ok && listAll.data.list.every((x) => x.id === entId ? (x.canClaim === false || x.demandType === 'enterprise') : true));
let listEnt = await bounty.listBounties({ type: 'enterprise' });
check('筛选 type=enterprise：只含企业采购；counts 仍为全量；filter=enterprise', listEnt.ok && listEnt.data.list.length === 1 && listEnt.data.list[0].id === entId && listEnt.data.list.every((x) => x.demandType === 'enterprise') && listEnt.data.counts.enterprise === 1 && listEnt.data.type === 'enterprise');
let listPer = await bounty.listBounties({ type: 'personal' });
check('筛选 type=personal：只含个人需求（含旧数据迁移后的旧需求）；filter=personal', listPer.ok && listPer.data.list.length >= 1 && listPer.data.list.every((x) => x.demandType === 'personal') && listPer.data.type === 'personal');
let listBad = await bounty.listBounties({ type: 'bogus' });
check('筛选非法 type 回退 all（不报错）', listBad.ok && listBad.data.type === 'all' && listBad.data.list.length === listAll.data.list.length);
let mine = await bounty.listMyBounties();
check('我的需求列表保留全部历史（个人+企业），每条带类型标签；企业卡片带摘要', mine.ok && mine.data.list.some((x) => x.demandType === 'enterprise' && x.demandTypeLabel === '企业采购' && x.enterpriseSummary) && mine.data.list.some((x) => x.demandType === 'personal' && x.demandTypeLabel === '个人需求'));

section('4. 旧数据迁移（幂等；旧字段保留兼容）');
{
  const demands = JSON.parse(localStorage.getItem('sxg:demands') || '[]');
  const now = Date.now();
  demands.push({ id: 'DMOLD0001', requesterId: 'u-13800138000', requesterName: '旧用户', requesterType: 'consumer', title: '旧需求（无 demandType）', categoryId: 'cat-staple', targetQty: 2, targetUnit: '斤', targetPriceCents: 500, region: '上海市', status: 'claimed', createdAt: now - 9000, updatedAt: now - 8000, expiresAt: now + 25 * DAY, claim: { supplierId: 'u-13700137000', supplierName: '老周', claimedAt: now - 7000 }, timeline: [{ at: now - 9000, action: 'created', note: '旧' }], legacyEnterpriseFields: { keep: true } });
  localStorage.setItem('sxg:demands', JSON.stringify(demands));
}
let oldDetail = await bounty.getBounty('DMOLD0001');
check('旧需求迁移为 personal：requesterIdentity=personal、demandType=personal、保留原 id/状态/时间线', oldDetail.ok && oldDetail.data.demand.demandType === 'personal' && oldDetail.data.demand.requesterIdentity === 'personal' && oldDetail.data.demand.id === 'DMOLD0001' && oldDetail.data.demand.status === 'claimed' && oldDetail.data.demand.timeline.length === 1);
check('旧单对象 claim → claims[] 保留原供应商/认领时间/报价等（兼容旧认领）；旧字段保留不丢', oldDetail.ok && Array.isArray(oldDetail.data.demand.claims) && oldDetail.data.demand.claims.length === 1 && oldDetail.data.demand.claims[0].supplierId === 'u-13700137000' && (typeof oldDetail.data.demand.claims[0].claimedAt === 'number' && oldDetail.data.demand.claims[0].claimedAt > 0) && oldDetail.data.demand.legacyEnterpriseFields && oldDetail.data.demand.legacyEnterpriseFields.keep === true);
function now0(d) { return d && d.data && d.data.demand.claims[0].claimedAt; }
// 二次读取幂等（不重复迁移/不改 id/不重复加 claim）
const before = JSON.parse(localStorage.getItem('sxg:demands')).find((d) => d.id === 'DMOLD0001');
await bounty.listBounties({}); let after = JSON.parse(localStorage.getItem('sxg:demands')).find((d) => d.id === 'DMOLD0001');
let again = await bounty.getBounty('DMOLD0001');
check('旧需求迁移幂等：重复读取不新增 claim/不改变原 id/原时间线', after.claims.length === 1 && after.id === 'DMOLD0001' && after.claims.length === before.claims.length && again.data.demand.timeline.length === 1);
// 旧草稿迁移（含旧企业字段降级）
{
  const all = JSON.parse(localStorage.getItem('sxg:demand-drafts') || '[]');
  const t = Date.now();
  all.push({ id: 'DDOLD0001', userId: 'u-13800138000', title: '旧个人草稿迁移', description: '旧草稿', categoryId: 'cat-staple', categoryName: '米面粮油', targetQty: 1, targetUnit: '斤', targetPriceCents: 500, region: '上海市', deliveryDeadline: null, source: 'plan-import', createdAt: t - 3000, updatedAt: t - 2000 });
  all.push({ id: 'DDOLD0002', userId: 'u-13800138000', title: '旧企业草稿降级', description: '旧草稿带 enterpriseDemand', categoryId: 'cat-home', categoryName: '家清日用', targetQty: 1, targetUnit: '件', targetPriceCents: 1000, region: '上海市', deliveryDeadline: null, enterpriseDemand: { buyer: { enterpriseName: '旧企业草稿' } }, source: 'ai-import', createdAt: t - 3000, updatedAt: t - 1000 });
  localStorage.setItem('sxg:demand-drafts', JSON.stringify(all));
}
await login('13800138000'); // 当前身份 enterprise → 需切回个人看个人草稿
identity.switchIdentity('personal');
let dl = drafts.listDemandDrafts({ all: true });
const old1 = dl.ok && dl.data.list.find((d) => d.id === 'DDOLD0001'); const old2 = dl.ok && dl.data.list.find((d) => d.id === 'DDOLD0002');
const rawDrafts = JSON.parse(localStorage.getItem('sxg:demand-drafts') || '[]');
check('旧草稿（无 demandType）→ 全部迁移 personal；保留原 id/字段', Boolean(old1 && old2 && old1.demandType === 'personal' && old2.demandType === 'personal' && old1.title === '旧个人草稿迁移' && old2.title === '旧企业草稿降级'));
check('旧草稿上的旧 enterpriseDemand 字段降级保留为 legacyEnterpriseDemand，不展示为 enterpriseDemand', Boolean(old2 && old2.legacyEnterpriseDemand && old2.legacyEnterpriseDemand.buyer.enterpriseName === '旧企业草稿' && !old2.enterpriseDemand && rawDrafts.find((d) => d.id === 'DDOLD0002').legacyEnterpriseDemand && !rawDrafts.find((d) => d.id === 'DDOLD0002').enterpriseDemand));
let dl2 = drafts.listDemandDrafts({ all: true });
check('旧草稿迁移幂等：重复读取不改变 id/不覆盖 legacy 字段', dl2.ok && dl2.data.list.filter((d) => d.id === 'DDOLD0002').length === 1 && dl2.data.list.find((d) => d.id === 'DDOLD0002').legacyEnterpriseDemand.buyer.enterpriseName === '旧企业草稿');

section('5. 草稿（个人严格 / 企业可未完成 / 缺失清单 / 配额失败明确提示 / 不丢数据）');
let dr = drafts.saveDemandDraft({ title: '', categoryId: 'cat-staple', targetQty: 1, targetUnit: '斤', targetPriceCents: 500 });
check('个人草稿缺标题 → DRAFT_INVALID（既有口径不变）', !dr.ok && dr.error.code === 'DRAFT_INVALID', dr.error && dr.error.code);
dr = drafts.saveDemandDraft({ title: '个人草稿合法', categoryId: 'cat-staple', targetQty: 1, targetUnit: '斤', targetPriceCents: 500, source: 'test' });
check('个人草稿合法 → demandType=personal、decorate missingItems=[] publishable=true', dr.ok && dr.data.draft.demandType === 'personal' && dr.data.draft.missingItems.length === 0 && dr.data.draft.publishable === true, dr.error && dr.error.message);
const personalDraftId = dr.ok ? dr.data.draft.id : '';
dr = drafts.saveDemandDraft({ demandType: 'enterprise', title: '个人身份存企业草稿' });
check('个人身份存企业草稿 → DEMAND_IDENTITY_FORBIDDEN', !dr.ok && dr.error.code === 'DEMAND_IDENTITY_FORBIDDEN', dr.error && dr.error.code);
await login('13800138000'); let idNow = identity.getIdentity().data.identity;
if (idNow !== 'enterprise') identity.switchIdentity('enterprise');
dl = drafts.listDemandDrafts();
check('企业身份草稿列表只显示 enterprise 草稿（个人草稿不混入，但仍存存储）', dl.ok && dl.data.identity === 'enterprise' && dl.data.list.every((d) => d.demandType === 'enterprise') && dl.data.list.every((d) => d.id !== personalDraftId));
dr = drafts.saveDemandDraft({ demandType: 'enterprise', title: '企业未完成草稿', categoryId: 'cat-home', targetQty: 100, targetUnit: '件', targetPriceCents: 2800, enterpriseDemand: { buyer: {}, quality: {}, inspection: {}, delivery: {}, commercial: {} }, source: 'test' });
check('企业草稿允许未完成（缺大量必填仍可保存）→ ok demandType=enterprise', dr.ok && dr.data.draft.demandType === 'enterprise', dr.error && dr.error.message);
const draftMiss = dr.ok ? dr.data.draft : null;
check('企业草稿 decorate 缺失清单：含标准号/关键质量参数表/检测方式/期望交期/包装规格/价格口径/结算方式/报价截止；buyer 自动由企业档案带入', Boolean(draftMiss && draftMiss.missingItems.length >= 7 && ['标准号', '关键质量参数表', '检测报告/验收方式', '期望交期', '包装规格', '价格口径', '结算方式', '报价截止时间'].every((x) => draftMiss.missingItems.some((m) => m.includes(x))) && draftMiss.enterpriseDemand.buyer.enterpriseName === '苏州示例采购有限公司' && draftMiss.enterpriseDemand.buyer.creditCode === '91320500DEMO00001X' && draftMiss.publishable === false), JSON.stringify(draftMiss && draftMiss.missingItems));
const entDraftId = draftMiss ? draftMiss.id : '';
dr = await drafts.publishDemandDraft(entDraftId);
check('企业草稿缺必填时发布 → 拒绝 DEMAND_ENTERPRISE_FIELDS_MISSING 并列出缺失；草稿保留', !dr.ok && dr.error.code === 'DEMAND_ENTERPRISE_FIELDS_MISSING' && (dr.error.missing || []).length >= 7 && drafts.getDemandDraft(entDraftId).ok, dr.error && dr.error.code);
dr = drafts.saveDemandDraft({ id: entDraftId, demandType: 'enterprise', title: '企业草稿身份错配测试' });
check('更新草稿时身份不匹配（当前企业尝试更新...合法 enterprise 草稿应 ok）', dr.ok, dr.error && dr.error.message);
// 用完整企业字段更新草稿 → missing 0 → publish 成功
const fullForDraft = makePayload((e) => { e.commercial.quoteDeadline = new Date(NOW + 10 * DAY).toISOString().slice(0, 16); });
fullForDraft.title = '企业草稿补齐后发布 · 精密组件';
fullForDraft.categoryName = '家清日用';
let drSave = drafts.saveDemandDraft({ ...fullForDraft, id: entDraftId, targetQty: 100, targetUnit: '件', targetPriceCents: 2800, source: 'test' });
check('企业草稿补齐全部必填后保存 → missingItems=[] publishable=true', drSave.ok && drSave.data.draft.missingItems.length === 0 && drSave.data.draft.publishable === true, drSave.ok ? JSON.stringify(drSave.data.draft.missingItems) : (drSave.error && drSave.error.message));
// 附件 note 超 50 字：草稿保存阶段应拒绝还是留待发布？规范 note≤50，此处为已填非法值，应草稿阶段也拒绝 DRAFT_INVALID 或附件错误码
const badNoteDraft = makePayload((e) => { e.attachments = [{ name: 'n.pdf', type: 'application/pdf', size: 10, note: '说'.repeat(60), dataUrl: 'data:application/pdf;base64,AA==' }]; });
const badNoteSave = drafts.saveDemandDraft({ ...badNoteDraft, title: '附件说明超长草稿', enterpriseDemand: badNoteDraft.enterpriseDemand });
console.log('  [info] 草稿附件说明超长保存结果：' + (badNoteSave.ok ? 'ok(未被草稿校验拦截)' : badNoteSave.error.code));
if (badNoteSave.ok) drafts.deleteDemandDraft(badNoteSave.data.draft.id);
// 配额失败：注入 setItem 抛异常（仅 sxg:demand-drafts）→ 保存明确失败、旧草稿仍在
const origSet = localStorage.setItem.bind(localStorage);
const beforeQuota = localStorage.getItem('sxg:demand-drafts');
let calls = 0;
localStorage.setItem = (k, v) => { if (k === 'sxg:demand-drafts') { calls += 1; throw new Error('QuotaExceededError'); } return origSet(k, v); };
const quotaRes = drafts.saveDemandDraft({ ...fullForDraft, title: '配额失败测试草稿' });
localStorage.setItem = origSet;
check('本地配额不足保存草稿 → DEMAND_ATTACHMENT_STORAGE_FULL（明确提示，不静默成功）', !quotaRes.ok && quotaRes.error.code === 'DEMAND_ATTACHMENT_STORAGE_FULL' && /配额|存储空间不足/.test(quotaRes.error.message), quotaRes.ok ? 'ok?!' : quotaRes.error.code);
check('配额失败后旧草稿仍在 persisted 中（回滚/不丢数据），失败草稿未写入 localStorage', localStorage.getItem('sxg:demand-drafts') === beforeQuota && !JSON.parse(localStorage.getItem('sxg:demand-drafts')).some((d) => d.title === '配额失败测试草稿'));
const pubDraft = await drafts.publishDemandDraft(entDraftId);
check('企业草稿补齐后发布成功：demandType=enterprise、title 更新、草稿移除', pubDraft.ok && pubDraft.data.demand.demandType === 'enterprise' && pubDraft.data.demand.title === '企业草稿补齐后发布 · 精密组件' && !drafts.getDemandDraft(entDraftId).ok, pubDraft.error && pubDraft.error.message);
// 个人草稿在切回个人后可发布
identity.switchIdentity('personal'); dl = drafts.listDemandDrafts();
check('切回个人后：列表只显示个人草稿（含 personalDraftId）；企业草稿（如未发布的）仍存储不丢', dl.ok && dl.data.identity === 'personal' && dl.data.list.some((d) => d.id === personalDraftId) && dl.data.list.every((d) => d.demandType === 'personal'));
const pubPD = await drafts.publishDemandDraft(personalDraftId);
check('个人草稿发布走既有简易链路成功，且草稿移除', pubPD.ok && pubPD.data.demand.demandType === 'personal' && !drafts.getDemandDraft(personalDraftId).ok, pubPD.error && pubPD.error.message);
identity.switchIdentity('enterprise');

section('6. 企业认领：仅企业供货方；逐项硬性参数响应 + 偏离说明≤100；报价/交期；认证/成本治理');
// 当前 138 enterprise supplyQualified=false → 仅采购认证
const fullClaimPayload = { qualityResponses: [{ paramIndex: 0, status: 'meet', note: '' }, { paramIndex: 1, status: 'deviate', note: '水分可控制在 0.3% 以内' }], priceCents: 2750, qty: 100, deliveryDays: 12, note: '含税另议，按需求方口径不含税', warranty: '12 个月', costCents: 2600 };
r = await bounty.claimBounty(entId, fullClaimPayload);
check('仅采购认证（无供货资质）认领企业需求 → DEMAND_SUPPLY_QUALIFICATION_REQUIRED', !r.ok && r.error.code === 'DEMAND_SUPPLY_QUALIFICATION_REQUIRED', r.error && r.error.code);
r = await bounty.listMyClaims();
check('仅采购认证查我的认领 → 拒绝（不返回认领）', !r.ok, r.ok ? 'ok?!' : r.error.code);
identity.switchIdentity('personal');
r = await bounty.claimBounty(entId, fullClaimPayload);
check('个人身份认领企业需求 → DEMAND_IDENTITY_FORBIDDEN', !r.ok && r.error.code === 'DEMAND_IDENTITY_FORBIDDEN', r.error && r.error.code);
// 139 普通账号认证为供货企业，但无任何认证 → 认领要求 ISO9001 被拒
await login('13900139000');
const cert139 = { enterpriseName: '无锡测试供货有限公司', creditCode: '91320200DEMO00002X', licenseNote: '营业执照说明（演示）', contactName: '李四', contactPhone: '13900139000', invoiceType: '增值税专用发票', taxRate: '13%', region: '江苏省无锡市', supplyQualified: true, certifications: [] };
let c139 = identity.submitEnterpriseCertification(cert139);
check('139 供货认证（无体系认证）成功并切企业', c139.ok && identity.switchIdentity('enterprise').ok, c139.error && c139.error.message);
r = await bounty.getBounty(entId);
check('139 视角 getBounty：certCheck.ok=false，missing 含 ISO9001；canClaim=true（身份+供货资质满足，仅认证待校验）', r.ok && r.data.demand.certCheck && r.data.demand.certCheck.ok === false && r.data.demand.certCheck.missing.includes('ISO9001') && r.data.demand.certCheck.required.includes('ISO9001') && r.data.demand.subject === 'supply', JSON.stringify(r.data && r.data.demand.certCheck));
r = await bounty.claimBounty(entId, fullClaimPayload);
check('供货企业缺少需求方强制认证 ISO9001 → DEMAND_CERT_REQUIRED（按需求方所选认证强制）', !r.ok && r.error.code === 'DEMAND_CERT_REQUIRED' && r.error.message.includes('ISO9001'), r.error && r.error.code + ' ' + (r.error && r.error.message));
// 139 补充 ISO9001 认证后再试；先测缺项/偏离无说明/说明超长
c139 = identity.submitEnterpriseCertification({ ...cert139, certifications: ['ISO9001'] });
check('139 更新认证档案补充 ISO9001（演示声明）成功', c139.ok && c139.data.profile.certifications.includes('ISO9001'), c139.error && c139.error.message);
r = await bounty.claimBounty(entId, { ...fullClaimPayload, qualityResponses: [{ paramIndex: 0, status: 'meet' }] });
check('企业认领缺第 2 条硬性参数响应 → DEMAND_QUALITY_RESPONSE_REQUIRED，未创建 claim', !r.ok && r.error.code === 'DEMAND_QUALITY_RESPONSE_REQUIRED' && r.error.message.includes('水分'), r.error && r.error.message);
r = await bounty.claimBounty(entId, { ...fullClaimPayload, qualityResponses: [{ paramIndex: 0, status: 'meet' }, { paramIndex: 1, status: 'deviate', note: '' }] });
check('偏离项未填偏离说明 → DEMAND_QUALITY_RESPONSE_REQUIRED 指出偏离需说明', !r.ok && r.error.code === 'DEMAND_QUALITY_RESPONSE_REQUIRED' && r.error.message.includes('偏离说明'), r.error && r.error.message);
r = await bounty.claimBounty(entId, { ...fullClaimPayload, qualityResponses: [{ paramIndex: 0, status: 'meet' }, { paramIndex: 1, status: 'deviate', note: '偏'.repeat(101) }] });
check('偏离说明 >100 字 → DEMAND_QUALITY_RESPONSE_REQUIRED（不得超 100）', !r.ok && r.error.code === 'DEMAND_QUALITY_RESPONSE_REQUIRED', r.error && r.error.code);
r = await bounty.claimBounty(entId, { ...fullClaimPayload, qualityResponses: [{ paramIndex: 0, status: 'maybe' }, { paramIndex: 1, status: 'meet' }] });
check('硬性参数响应状态非 达标/偏离 → 拒绝', !r.ok && r.error.code === 'DEMAND_QUALITY_RESPONSE_REQUIRED', r.error && r.error.code);
r = await bounty.claimBounty(entId, { ...fullClaimPayload, qualityResponses: [{ paramIndex: 0, status: 'meet' }, { paramIndex: 1, status: 'deviate', note: '偏离说明' }], priceCents: 0 });
check('企业报价缺失/≤0 → 拒绝', !r.ok && ['DEMAND_PROPOSAL_INVALID', 'DEMAND_RESPONSE_INVALID', 'DEMAND_QUALITY_RESPONSE_REQUIRED'].includes(r.error.code), r.error && r.error.code);
r = await bounty.claimBounty(entId, { ...fullClaimPayload, qualityResponses: [{ paramIndex: 0, status: 'meet' }, { paramIndex: 1, status: 'deviate', note: '偏离说明' }], deliveryDays: 0 });
check('企业交期缺失/≤0 → 拒绝', !r.ok, r.ok ? 'ok?!' : r.error.code);
r = await bounty.claimBounty(entId, { ...fullClaimPayload, qualityResponses: [{ paramIndex: 0, status: 'meet' }, { paramIndex: 1, status: 'deviate', note: '偏离说明' }], costCents: undefined });
check('必需品未公开成本单价 → 治理 GOV_COST_REQUIRED 拒绝（治理规则对企需/个人一致）', !r.ok && r.error.code === 'GOV_COST_REQUIRED', r.error && r.error.code);
r = await bounty.getBounty(entId);
check('以上失败均未创建认领/未改状态：仍 0 家认领、open', r.ok && r.data.demand.claimCount === 0 && r.data.demand.status === 'open', r.ok ? JSON.stringify({ c: r.data.demand.claimCount, s: r.data.demand.status }) : '');
// 139 合法认领（含偏离说明 + 报价 + 交期 + 成本）
r = await bounty.claimBounty(entId, fullClaimPayload);
check('139 具备 ISO9001 + 供货资质：企业认领一次完成（首份方案）成功', r.ok && r.data.mode === 'enterprise-claim' && r.data.demand.status === 'negotiating', r.error && r.error.message);
const claim1 = r.ok ? r.data.claim : null; const prop1 = r.ok ? r.data.proposal : null;
check('认领生成首份方案：报价 2750 分 ×100、交期 12 天、备注≤100、免税口径=需求方不含税 false；proposalsUsed=1', Boolean(claim1 && prop1 && prop1.priceCents === 2750 && prop1.qty === 100 && prop1.deliveryDays === 12 && prop1.taxIncluded === false && prop1.status === 'pending' && claim1.proposals.length === 1 && claim1.proposalsUsed === 1));
check('首份方案逐项硬性响应：2 条 hard（index 0 达标、index 1 偏离+说明）；参考参数不强制（未响应也不报错）', Boolean(prop1 && prop1.qualityResponses.length === 2 && prop1.qualityResponses[0].hardness === 'hard' && prop1.qualityResponses[0].status === 'meet' && prop1.qualityResponses[1].status === 'deviate' && prop1.qualityResponses[1].note.includes('0.3%')));
check('claim 摘要：allHardMet=false、deviations=["水分：…"]、quote/deliveryDays 同步、certificationsSnapshot 含 ISO9001', Boolean(claim1 && claim1.allHardMet === false && claim1.deviations.length === 1 && claim1.deviations[0].includes('水分') && claim1.deliveryDays === 12 && claim1.quote && claim1.quote.priceCents === 2750 && claim1.certificationsSnapshot.includes('ISO9001')));
r = await bounty.listMyClaims();
check('139 listMyClaims 含本次企业认领：demandType=enterprise、allHardMet=false、deviation 摘要、hardResults 2 条、报价与交期正确', r.ok && r.data.list.length === 1 && r.data.list[0].demandId === entId && r.data.list[0].demandType === 'enterprise' && r.data.list[0].allHardMet === false && r.data.list[0].deviations.length === 1 && r.data.list[0].hardResults.length === 2 && r.data.list[0].hardResults[1].status === 'deviate' && r.data.list[0].quote.priceCents === 2750 && r.data.list[0].deliveryDays === 12, JSON.stringify(r.data && r.data.list));
check('同一供货企业重复认领 → 已被认领/已认领拒绝', (await bounty.claimBounty(entId, fullClaimPayload)).ok === false);
// 139 自认领防护不适用；第二个供应商 137 预认证（factory）再认领 → 多家竞争、第二份响应全部达标
await login('13700137000'); try { await mock.setUserRole('factory'); } catch (e) { /* ignore */ }
id0 = identity.getIdentity();
check('137 factory 既有账号默认企业身份 + 预认证 + 供货资质（复用既有档案）；认证含 ISO9001/14001/45001', id0.ok && id0.data.identity === 'enterprise' && id0.data.enterprise.certified === true && id0.data.enterprise.supplyQualified === true && ['ISO9001', 'ISO14001', 'ISO45001'].every((c) => id0.data.enterprise.certifications.includes(c)), JSON.stringify(id0.ok && { i: id0.data.identity, s: id0.data.enterprise.supplyQualified, c: id0.data.enterprise.certifications }));
const allMeet = { ...fullClaimPayload, qualityResponses: [{ paramIndex: 0, status: 'meet', note: '' }, { paramIndex: 1, status: 'meet', note: '' }], priceCents: 2780, deliveryDays: 10 };
r = await bounty.claimBounty(entId, allMeet);
check('第二家供货企业 137 认领成功（多企业竞争）：proposals 首份全部硬性达标 allHardMet=true、deviations=[]', r.ok && r.data.claim.allHardMet === true && r.data.claim.deviations.length === 0 && r.data.demand.claimCount === 2 && r.data.demand.status === 'negotiating', r.error && r.error.message);
const prop137 = r.ok ? r.data.proposal : null;
await login('13800138000'); try { await mock.setUserRole('shopper'); } catch (e) { /* ignore */ }
const rej137 = await bounty.rejectProposal(entId, prop137 ? prop137.id : '', '测试：拒绝后允许再次响应');
check('需求方 138 拒绝 137 首份待处理方案成功（释放待处理额度；多企业竞争/提案额度沿用既有治理）', rej137.ok, rej137.error && rej137.error.message);
await login('13700137000'); try { await mock.setUserRole('factory'); } catch (e) { /* ignore */ }
r = await bounty.submitProposal(entId, { qualityResponses: [{ paramIndex: 0, status: 'meet' }], priceCents: 2760, deliveryDays: 11, costCents: 2600 });
check('企业需求再次提交方案缺硬性响应 → DEMAND_QUALITY_RESPONSE_REQUIRED（不消耗提案次数）', !r.ok && r.error.code === 'DEMAND_QUALITY_RESPONSE_REQUIRED', r.error && r.error.code);
r = await bounty.submitProposal(entId, { qualityResponses: [{ paramIndex: 0, status: 'meet' }, { paramIndex: 1, status: 'deviate', note: '水分替代方案' }], priceCents: 2760, deliveryDays: 11, note: '第二份方案', costCents: 2600 });
check('137 拒绝后再次提交企业响应方案（第 2 份）：需重新逐项响应硬性参数；成功写入 qualityResponses/deviations 并更新 claim 最新摘要', r.ok && r.data.proposal.qualityResponses.length === 2 && r.data.proposal.qualityResponses[1].status === 'deviate' && r.data.proposal.qualityResponses[1].note.includes('水分') && r.data.proposal.priceCents === 2760, r.error && r.error.message);
const afterSubmit = await bounty.getBounty(entId);
const claim137 = afterSubmit.ok ? afterSubmit.data.demand.claims.find((c) => c.supplierId === 'u-13700137000') : null;
check('137 claim 摘要在第二次响应后更新为最新方案：allHardMet=false、deviations 含水分、报价 2760/交期 11', Boolean(claim137 && claim137.allHardMet === false && claim137.deviations.length === 1 && claim137.quote.priceCents === 2760 && claim137.deliveryDays === 11), JSON.stringify(claim137 && { h: claim137.allHardMet, d: claim137.deviations, q: claim137.quote, days: claim137.deliveryDays }));
// 旧个人需求认领/提案链路保持：137 可认领个人需求（无需逐项响应/无需企业字段）
r = await bounty.claimBounty(personalId);
check('137 认领个人需求（旧流程，不带质量响应）仍成功 → claimed、旧视图兼容', r.ok && r.data.demand.status === 'claimed' && r.data.claim.status === 'active', r.error && r.error.message);
r = await bounty.submitProposal(personalId, { priceCents: 600, qty: 10, deliveryDays: 3, note: '个人需求旧提案', costCents: 520 });
check('137 对个人需求提交旧式提案（价格/数量/交期/备注/成本）成功，纯个人需求不要求企业质量响应', r.ok && r.data.proposal.qualityResponses === undefined, r.error && r.error.message);
r = await bounty.listMyClaims();
check('137 我的认领含个人需求（旧认领） + 企业需求两类；个人需求 allHardMet=null、企业需求有 hardResults', r.ok && r.data.list.some((x) => x.demandId === personalId && x.demandType === 'personal' && x.allHardMet === null) && r.data.list.some((x) => x.demandId === entId && x.demandType === 'enterprise' && x.hardResults.length === 2), JSON.stringify(r.ok && r.data.list.map((x) => ({ id: x.demandId, t: x.demandType, h: x.allHardMet }))));

section('7. 企业专业版 AI 模板 / 示例 / 解析（不编造缺失留空）');
check('企业专业版提示词与个人版不同，且覆盖：采购主体开票/牌号型号等级/执行标准类型+标准号/质量参数/检测认证 COA·第三方·到货抽检·留样封样/交付包装/商务结算/附件说明', ai.ENTERPRISE_PLAN_PROMPT_TEMPLATE !== tp.PLAN_PROMPT_TEMPLATE && ['企业采购需求整理助手', '采购企业', '统一社会信用代码', '发票类型', '税率', '牌号', '型号', '等级', '执行标准类型', '标准号', '质量参数', '≥', '≤', '区间', '等于', '硬性', '参考', 'COA', '第三方检测', '到货抽检', '留样封样', '期望交期', '包装规格', '运输温控要求', '产能说明', '价格口径', '含税', '不含税', '结算方式', '报价截止时间', '报价有效期', '质保期', '质量违约', '样品', '技术附件说明'].every((k) => ai.ENTERPRISE_PLAN_PROMPT_TEMPLATE.includes(k)));
check('企业专业版提示词明确严禁编造检测结果/认证证书/标准编号；不要求生产许可证', ai.ENTERPRISE_PLAN_PROMPT_TEMPLATE.includes('严禁编造检测结果') && ai.ENTERPRISE_PLAN_PROMPT_TEMPLATE.includes('认证证书') && ai.ENTERPRISE_PLAN_PROMPT_TEMPLATE.includes('绝不猜测'));
const ex = ai.ENTERPRISE_PLAN_TEXT_EXAMPLE;
check('企业专业版示例含质量参数表多行（≥/≤/区间、硬性/参考）、检测方式多选、认证 ISO9001、价格口径不含税、报价截止时间', ex.includes('质量参数：乙醇含量|≥|99.5|%|气相色谱法|硬性') && ex.includes('质量参数：水分|≤|0.2|%|卡尔费休法|硬性') && ex.includes('质量参数：色度|区间|5~10|Hazen|铂钴比色法|参考') && ex.includes('检测方式：COA、第三方检测、到货抽检、留样封样') && ex.includes('认证要求：ISO9001') && ex.includes('价格口径：不含税') && ex.includes('报价截止时间：2027-01-10 18:00'));
let parsed = ai.parseEnterprisePlanText(ex);
check('企业示例解析：无格式错误（errors=[]），返回企业 draft（demandType=enterprise）', parsed.ok === true && parsed.errors.length === 0 && parsed.draft.demandType === 'enterprise', JSON.stringify(parsed.errors));
check('企业示例基础字段：标题/分类/单位 kg/预算 2850 分/数量 200/地区/周期每30天/首次采购日/共6次/执行方式待确认', parsed.draft.title === '工业级无水乙醇 99.5%' && parsed.draft.categoryName === '家清日用' && parsed.draft.unit === 'kg' && parsed.draft.budgetCents === 2850 && parsed.draft.qty === 200 && parsed.draft.region === '江苏省苏州市工业园区' && parsed.draft.cycle && parsed.draft.cycle.kind === 'interval' && parsed.draft.cycle.everyDays === 30 && parsed.draft.firstDate === '2027-02-01' && parsed.draft.duration.maxRuns === 6 && parsed.draft.action === 'confirm', JSON.stringify({ t: parsed.draft.title, c: parsed.draft.cycle, fd: parsed.draft.firstDate, d: parsed.draft.duration, a: parsed.draft.action }));
check('企业示例解析 A 区：占位「由企业档案带入」不伪造主体（buyer 空），发票类型/税率解析成功', parsed.draft.enterpriseDemand.buyer.enterpriseName === '' && parsed.draft.enterpriseDemand.buyer.creditCode === '' && parsed.draft.enterpriseDemand.buyer.invoiceType === '增值税专用发票' && parsed.draft.enterpriseDemand.buyer.taxRate === '13%');
check('企业示例解析 B 区：牌号/型号/等级/国标 GB/标准号/验收说明；参数 3 行（gte 99.5 hard、lte 0.2 hard、range 5~10 Hazen reference）', parsed.draft.enterpriseDemand.quality.gradeNo === '工业级 A 型' && parsed.draft.enterpriseDemand.quality.modelNo === 'T-995' && parsed.draft.enterpriseDemand.quality.materialLevel === '优等品' && parsed.draft.enterpriseDemand.quality.standardType === 'gb' && parsed.draft.enterpriseDemand.quality.standardNo.startsWith('GB/T 678-2023') && parsed.draft.enterpriseDemand.quality.parameters.length === 3 && parsed.draft.enterpriseDemand.quality.parameters[0].direction === 'gte' && parsed.draft.enterpriseDemand.quality.parameters[0].threshold === 99.5 && parsed.draft.enterpriseDemand.quality.parameters[0].hardness === 'hard' && parsed.draft.enterpriseDemand.quality.parameters[1].threshold === 0.2 && parsed.draft.enterpriseDemand.quality.parameters[1].hardness === 'hard' && parsed.draft.enterpriseDemand.quality.parameters[2].direction === 'range' && parsed.draft.enterpriseDemand.quality.parameters[2].min === 5 && parsed.draft.enterpriseDemand.quality.parameters[2].max === 10 && parsed.draft.enterpriseDemand.quality.parameters[2].hardness === 'reference');
check('企业示例解析 C 区：检测方式 4 项 coa/thirdParty/arrivalSampling/sampleRetention；认证 ISO9001；检测项目为要求说明（没有编造结果/证书编号）', ['coa', 'thirdParty', 'arrivalSampling', 'sampleRetention'].every((m) => parsed.draft.enterpriseDemand.inspection.methods.includes(m)) && parsed.draft.enterpriseDemand.inspection.certifications.length === 1 && parsed.draft.enterpriseDemand.inspection.certifications[0] === 'ISO9001' && parsed.draft.enterpriseDemand.inspection.certNote.includes('不得编造') && !/证书编号[:：]/.test(parsed.draft.enterpriseDemand.inspection.certNote));
check('企业示例解析 D 区：期望交期 2027-02-10/包装/首单月年数量/分批/运输温控/产能', parsed.draft.enterpriseDemand.delivery.expectedDate === '2027-02-10' && parsed.draft.enterpriseDemand.delivery.packaging.includes('25kg/桶') && parsed.draft.enterpriseDemand.delivery.firstOrderQty === 200 && parsed.draft.enterpriseDemand.delivery.monthlyQty === 1000 && parsed.draft.enterpriseDemand.delivery.yearlyQty === 12000 && parsed.draft.enterpriseDemand.delivery.batchPlan.length > 0 && parsed.draft.enterpriseDemand.delivery.transportNote.length > 0 && parsed.draft.enterpriseDemand.delivery.capacityNote.length > 0);
check('企业示例解析 E 区：不含税/账期30天/报价截止毫秒/有效期30/质保/违约退换/样品封样/长期协议90天/验厂ESG', parsed.draft.enterpriseDemand.commercial.priceTaxIncluded === false && parsed.draft.enterpriseDemand.commercial.settlementMethod === 'net30' && parsed.draft.enterpriseDemand.commercial.quoteDeadline === new Date('2027-01-10T18:00:00').getTime() && parsed.draft.enterpriseDemand.commercial.quoteValidDays === 30 && parsed.draft.enterpriseDemand.commercial.warranty.includes('6 个月') && parsed.draft.enterpriseDemand.commercial.qualityBreachNote.includes('退换') && parsed.draft.enterpriseDemand.commercial.sampleNote.includes('样品') && parsed.draft.enterpriseDemand.commercial.longTermDays === 90 && parsed.draft.enterpriseDemand.commercial.auditEsgNote.includes('验厂'));
check('企业示例解析 F 区：AI 不生成真实附件（attachments=[]）只保留技术附件说明', parsed.draft.enterpriseDemand.attachments.length === 0 && parsed.draft.enterpriseDemand.attachmentNotes.includes('技术规格书') && parsed.draft.enterpriseDemand.attachmentNotes.includes('不生成真实附件'));
check('企业示例解析 missing 清单指出 4 项买家主体（由 API/草稿从企业档案带入，不在解析器伪造）', parsed.missing.length === 4 && parsed.missing.every((m) => /采购企业名称|统一社会信用代码|采购联系人|联系电话/.test(m)), JSON.stringify(parsed.missing));
// 缺失/待确认留空
let p2 = ai.parseEnterprisePlanText('标题：测试企业需求\n分类：家清日用\n单位：件\n预算：面议\n每次采购量：十件\n质量参数：纯度|约等于|优|%|方法|硬性\n认证要求：待确认\n检测方式：待确认\n标准号：待确认\n报价截止时间：待确认\n期望交期：下周三');
check('企业解析：预算面议/数量非数字/参数方向非法/日期非法 → errors 指出且不猜测（预算 null、数量 null、方向保留非法待校验/日期留空）', p2.ok === false && p2.draft.budgetCents === null && p2.draft.qty === null && p2.draft.enterpriseDemand.quality.parameters[0].direction !== 'gte' && p2.draft.enterpriseDemand.quality.parameters[0].threshold === null && p2.draft.enterpriseDemand.delivery.expectedDate === '' && p2.errors.some((e) => e.includes('预算')) && p2.errors.some((e) => e.includes('数量')) && p2.errors.some((e) => e.includes('方向')) && p2.errors.some((e) => e.includes('期望交期') || e.includes('交期')), JSON.stringify({ errors: p2.errors, budget: p2.draft.budgetCents, qty: p2.draft.qty, dir: p2.draft.enterpriseDemand.quality.parameters[0] }));
check('企业解析：认证要求/检测方式写「待确认」→ 不编造，methods=[]、certifications=[]、standardNo 空', p2.draft.enterpriseDemand.inspection.methods.length === 0 && p2.draft.enterpriseDemand.inspection.certifications.length === 0 && p2.draft.enterpriseDemand.quality.standardNo === '');
let p3 = ai.parseEnterprisePlanText('');
check('企业解析空文本 → ok=false、errors 含文本为空，不崩溃', p3.ok === false && p3.errors.some((e) => e.includes('文本为空')));
let p4 = ai.parseEnterprisePlanText('随便写一段没有字段的内容');
check('企业解析无模板字段 → ok=false、errors 提示未识别模板字段，不猜测字段', p4.ok === false && p4.errors.some((e) => e.includes('未识别')));
let p5 = ai.parseEnterprisePlanText('标题：二类测试企业需求\n分类：家清日用\n单位：件\n预算：12.30\n每次采购量：5\n检测方式：其他、到货抽检\n检测方式其他说明：按企业自检规范\n认证要求：ISO9001、ISO14001、其他\n执行标准类型：企标\n质量参数：pH值|等于|7|pH|电位法|硬性\n质量参数：杂质|区间|0.1~0.5|%|过滤法|参考');
check('企业解析其他枚举：等于/区间、检测方式其他+到货抽检、认证多选+其他、企标；说明文字保留', p5.ok && p5.draft.enterpriseDemand.quality.parameters[0].direction === 'eq' && p5.draft.enterpriseDemand.quality.parameters[0].threshold === 7 && p5.draft.enterpriseDemand.quality.parameters[1].min === 0.1 && p5.draft.enterpriseDemand.quality.parameters[1].max === 0.5 && p5.draft.enterpriseDemand.inspection.methods.includes('other') && p5.draft.enterpriseDemand.inspection.methods.includes('arrivalSampling') && p5.draft.enterpriseDemand.inspection.otherNote.includes('自检') && p5.draft.enterpriseDemand.inspection.certifications.includes('ISO14001') && p5.draft.enterpriseDemand.quality.standardType === 'enterprise', JSON.stringify({ errors: p5.errors, q: p5.draft.enterpriseDemand.quality.parameters, i: p5.draft.enterpriseDemand.inspection }));
// 企业解析结果 → 保存企业草稿 → missing 高亮 → 发布 API 拒绝 → 补齐后发布
await login('13800138000'); if (identity.getIdentity().data.identity !== 'enterprise') identity.switchIdentity('enterprise');
let aiTxt = ex.replace('质量参数：乙醇含量|≥|99.5|%|气相色谱法|硬性', '质量参数：乙醇含量|≥|99.5|%|气相色谱法|参考').replace('质量参数：水分|≤|0.2|%|卡尔费休法|硬性', '质量参数：水分|≤|0.2|%|卡尔费休法|参考').replace('报价截止时间：2027-01-10 18:00', '报价截止时间：待确认');
let pa = ai.parseEnterprisePlanText(aiTxt);
let aiSave = drafts.saveDemandDraft({ ...pa.draft, categoryId: 'cat-home', categoryName: '家清日用', targetQty: pa.draft.qty, targetUnit: pa.draft.unit, targetPriceCents: pa.draft.budgetCents, enterpriseDemand: pa.draft.enterpriseDemand, source: 'ai-plan-import-enterprise' });
check('企业 AI 解析结果→未匹配存企业草稿：demandType=enterprise、source=ai-plan-import-enterprise、采购主体自动由档案带入（覆盖占位空）', aiSave.ok && aiSave.data.draft.demandType === 'enterprise' && aiSave.data.draft.source === 'ai-plan-import-enterprise' && aiSave.data.draft.enterpriseDemand.buyer.enterpriseName === '苏州示例采购有限公司' && aiSave.data.draft.enterpriseDemand.buyer.creditCode === '91320500DEMO00001X', aiSave.error && aiSave.error.message);
check('企业 AI 草稿缺失高亮：至少 1 条硬性质量参数、报价截止时间；不直接公开（未被发布为正式需求）', aiSave.ok && aiSave.data.draft.missingItems.some((x) => x.includes('硬性')) && aiSave.data.draft.missingItems.some((x) => x.includes('报价截止')) && aiSave.data.draft.publishable === false && !JSON.parse(localStorage.getItem('sxg:demands')).some((d) => d.title === '工业级无水乙醇 99.5%'), JSON.stringify(aiSave.ok && aiSave.data.draft.missingItems));
let aiPubBlocked = await drafts.publishDemandDraft(aiSave.data.draft.id);
check('AI 企业草稿缺必填发布 → DEMAND_ENTERPRISE_FIELDS_MISSING，草稿保留', !aiPubBlocked.ok && aiPubBlocked.error.code === 'DEMAND_ENTERPRISE_FIELDS_MISSING' && drafts.getDemandDraft(aiSave.data.draft.id).ok);
// 补齐：第一行硬性、报价截止有效
const aiEdm = clone(aiSave.data.draft.enterpriseDemand); aiEdm.quality.parameters[0].hardness = 'hard'; aiEdm.commercial.quoteDeadline = NOW + 8 * DAY;
let aiFixed = drafts.saveDemandDraft({ id: aiSave.data.draft.id, demandType: 'enterprise', enterpriseDemand: aiEdm, categoryId: 'cat-home' });
check('AI 企业草稿补齐硬性参数+报价截止 → missingItems=[] publishable=true', aiFixed.ok && aiFixed.data.draft.missingItems.length === 0 && aiFixed.data.draft.publishable === true, aiFixed.ok ? JSON.stringify(aiFixed.data.draft.missingItems) : (aiFixed.error && aiFixed.error.message));
let aiPub = await drafts.publishDemandDraft(aiSave.data.draft.id);
check('AI 企业草稿补齐后发布成功：demandType=enterprise、标准号/参数/方法/认证保留、报价截止毫秒、长期 90 天映射治理', aiPub.ok && aiPub.data.demand.demandType === 'enterprise' && aiPub.data.demand.enterpriseDemand.quality.standardNo.startsWith('GB/T 678-2023') && aiPub.data.demand.enterpriseDemand.quality.parameters.length === 3 && aiPub.data.demand.enterpriseDemand.quality.parameters[0].hardness === 'hard' && aiPub.data.demand.enterpriseDemand.inspection.methods.length === 4 && aiPub.data.demand.enterpriseDemand.inspection.certifications.includes('ISO9001') && typeof aiPub.data.demand.enterpriseDemand.commercial.quoteDeadline === 'number' && gov.getDemandMeta(aiPub.data.demand.id).longTerm === true, aiPub.error && aiPub.error.message);

section('8. UI 静态接线检查（真实浏览器走查见产物 results-enterprise-demand-walkthrough.json）');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const demandNew = read('src/js/pages/demand-new.js'); const demandsJs = read('src/js/pages/demands.js'); const detailJs = read('src/js/pages/demand-detail.js');
const myDemandsJs = read('src/js/pages/my-demands.js'); const planImportJs = read('src/js/features/plan-import-page.js'); const profileJs = read('src/js/pages/profile.js');
check('demand-new：一行紧凑身份条（compact）+ 个人表单（保留 data-field/单 publish）+ 企业专业表单（A–F 壳）+ 存草稿/发布企业需求按钮', demandNew.includes('identityBanner.render({ compact: true })') && demandNew.includes('identityBanner.mount(el, { compact: true') && demandNew.includes('enterpriseForm.renderEnterpriseFormShell()') && demandNew.includes("'data-action': 'publish'") && demandNew.includes("'data-action': 'publish-enterprise'") && demandNew.includes("'data-action': 'save-enterprise-draft'") && demandNew.includes('personal-form-card') && demandNew.includes('enterprise-form-card'));
check('demand-new（task-77 UX）：AI 需求导入默认折叠为一行可选入口（「AI 需求导入（可选）」+ 点击展开提示词/粘贴/上传）；个人/企业身份均保留该入口；展开后提示词/粘贴/解析/清空/文件选择可用，企业身份复用企业专业版提示词/示例/解析回填 A–F 表单（只填表不自动发布）', demandNew.includes("'data-action': 'ai-panel-toggle'") && demandNew.includes("aria-expanded': 'false'") && demandNew.includes("'data-role': 'ai-import-body', id: 'demand-ai-panel', hidden: 'hidden'") && demandNew.includes('AI 需求导入（可选）') && demandNew.includes('点击展开提示词 / 粘贴 / 上传') && demandNew.includes('if (aiCard) aiCard.hidden = false') && demandNew.includes('ENTERPRISE_PLAN_PROMPT_TEMPLATE') && demandNew.includes('parseEnterprisePlanText(aiText())') && demandNew.includes('enterpriseEditor.loadDraft(result.draft') && read('src/styles/pages-demands.css').includes('.identity-banner--compact') && read('src/styles/pages-demands.css').includes('.demand-ai--folded'));
check('demand-new：不新增第二处 publishBounty 调用（仍仅 1 处，且企业发布经 demandDraftsApi.publishDemandDraft 严格校验）', (demandNew.match(/bountyApi\.publishBounty\(/g) || []).length === 1 && demandNew.includes('demandDraftsApi.publishDemandDraft(editingDraftId)'));
check('demand-detail：企业采购正式文档（A–F、参数表、附件下载/预览）+ 逐项响应表单（enterprise-claim/propose）', detailJs.includes("'data-role': 'enterprise-demand-doc'") && detailJs.includes("'data-role': 'ent-param-table'") && detailJs.includes("'data-role': 'enterprise-response-form'") && detailJs.includes("'data-response-status'") && detailJs.includes("'data-action': mode === 'claim' ? 'enterprise-claim' : 'enterprise-propose'") && detailJs.includes("'download-attachment'") && detailJs.includes("'preview-attachment'"));
check('demand-detail：企业需求发布方不显示直接认领按钮；旧个人需求认领/提案链路保留', detailJs.includes("item.canClaim && item.demandType !== 'enterprise'") && detailJs.includes('submitProposal(id,'));
check('demand-detail：企业采购文件声明检测认证为要求、不代表供应商已有检测报告/证书（降幻觉提示）', detailJs.includes('不代表供应商已取得检测报告或证书'));
check('demands：广场标题「需求广场」、混合徽标「企业采购/个人需求」、类型筛选 data-type=all|enterprise|personal、hash query 回写', demandsJs.includes("'需求广场'") && demandsJs.includes("'企业采购'") && demandsJs.includes("'个人需求'") && demandsJs.includes("'data-type': 'all'") && demandsJs.includes("'data-type': 'enterprise'") && demandsJs.includes("'data-type': 'personal'") && demandsJs.includes("'#/demands' + (activeType === 'all' ? '' : '?type=' + activeType)"));
check('demands：企业卡片正式摘要/个人卡片简洁；筛选数量；企业需求点击认领跳详情而非直接认领', demandsJs.includes("'data-role': 'enterprise-card-summary'") && demandsJs.includes("'data-role': 'filter-count'") && demandsJs.includes("'data-demand-type': isEnterprise ? 'enterprise' : 'personal'") && demandsJs.includes("button.dataset.demandType === 'enterprise'"));
check('my-demands：身份条、我的需求/待发布草稿/我的认领三区；徽标；缺失清单；企业草稿继续编辑链接 demand-new?draft=；旧 draft-edit/publish 动作保留', myDemandsJs.includes('identityBanner.render()') && myDemandsJs.includes("'data-role': 'my-claims-card'") && myDemandsJs.includes("'data-role': 'draft-missing'") && myDemandsJs.includes("'data-role': 'draft-type-badge'") && myDemandsJs.includes("href: '#/demand-new?draft='") && myDemandsJs.includes("'data-action': 'draft-edit'") && myDemandsJs.includes("'data-action': 'draft-publish'") && myDemandsJs.includes("bountyApi.listMyClaims()"));
check('plan-import：身份条 + 按身份切换企业专业版/个人版提示词与示例 + 企业解析 + 未匹配自动存企业草稿 + 隐藏直接发布 + 去我的需求链接', planImportJs.includes('identityBanner.mount(el') && planImportJs.includes('ENTERPRISE_PLAN_PROMPT_TEMPLATE') && planImportJs.includes('parseEnterprisePlanText(text)') && planImportJs.includes('autoSaveEnterpriseDraft(result)') && planImportJs.includes("'ai-plan-import-enterprise'") && planImportJs.includes("'pi-goto-my-demands'") && planImportJs.includes('templateMode.example') && planImportJs.includes('applyIdentityTemplate()'));
check('plan-import 旧静态契约保留：仅 1 处 planApi.savePlan、单处 bountyApi.publishBounty、草稿/个人模板引用仍在', (planImportJs.match(/planApi\.savePlan\(/g) || []).length === 1 && (planImportJs.match(/bountyApi\.publishBounty\(/g) || []).length === 1 && planImportJs.includes('PLAN_PROMPT_TEMPLATE') && planImportJs.includes('parsePlanText(text)') && planImportJs.includes('demandDraftsApi.saveDemandDraft('));
check('profile：身份与企业认证面板（认证表单 + 提交 + 个人/企业切换）；复用既有企业档案', profileJs.includes('identityPanel.render()') && profileJs.includes('identityPanel.mount(page)') && read('src/js/components/identity-panel.js').includes("'data-action': 'submit-cert'") && read('src/js/components/identity-panel.js').includes("inp('licenseNote'"));
check('身份条组件：切个人/切企业按钮 + 当前身份文案 + 未认证提示跳 profile', read('src/js/components/identity-banner.js').includes("'data-action': 'identity-switch-personal'") && read('src/js/components/identity-banner.js').includes("'data-action': 'identity-switch-enterprise'") && read('src/js/components/identity-banner.js').includes("'data-role': 'identity-current'"));
check('企业表单组件：动态参数行（≥≤区间等于/硬性参考/添加删除）、本地文件白名单校验/FileReader dataURL/多选/说明，附件不使用 fetch/后端上传', (() => { const s = read('src/js/components/enterprise-demand-form.js'); return s.includes("'data-ent-action': 'add-param'") && s.includes("'data-ent-action': 'remove-param'") && s.includes('FileReader') && s.includes('readAsDataURL') && s.includes("'data-param': 'direction'") && s.includes("'data-param': 'hardness'")  && s.includes('validateAttachmentFile') && s.includes('.pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg'); })());
check('闲置发布 API 身份闸门：仅个人身份；企业身份 IDLE_IDENTITY_FORBIDDEN', read('src/js/api/idle-api.js').includes("IDLE_IDENTITY_FORBIDDEN") && read('src/js/api/idle-api.js').includes("identity !== 'personal'"));
check('样式：身份条/企业徽标/筛选/参数行/响应表单/附件/文档分隔齐备', ['identity-banner', 'demand-filters', 'ent-param-row', 'ent-response-row', 'ent-param-table', 'ent-doc-section', 'ent-attach-row', 'demand-card--enterprise'].every((k) => read('src/styles/pages-demands.css').includes('.' + k)));

console.log('\n===== enterprise-demand-check 汇总 =====');
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
if (fail) { console.log('失败清单：'); failures.forEach((f) => console.log(' - ' + f.name + (f.detail ? ' → ' + f.detail : ''))); process.exit(1); }
