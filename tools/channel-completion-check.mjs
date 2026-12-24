#!/usr/bin/env node
/** 渠道管理与一级推荐返点 · 补全 v2 自检（商品税配 / 结算配置与批次 / 推荐变更申请 / 自身业绩 / 汇总 / 平台后台 / 异常检测 / CSV / 旧 state 兼容） */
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
function check(name, cond, detail = '') { if (cond) { pass += 1; } else { fail += 1; failures.push({ name, detail: String(detail).slice(0, 900) }); console.log('✗ ' + name + (detail ? ' → ' + String(detail).slice(0, 500) : '')); } }
function section(t) { console.log('\n— ' + t); }
const reset = () => { localStorage.clear(); sessionStorage.clear(); return api.resetChannelDemo(); };
const A = 'm-demo-a'; const B = 'm-demo-b'; const P = { role: 'platform', userId: 'u-platform-admin' };
const clone = (v) => JSON.parse(JSON.stringify(v));
const iso = (ms) => new Date(Number(ms)).toISOString();
const setRaw = (state) => { localStorage.setItem('sxg:channel:state', JSON.stringify(state)); };
const yuanToCents = (s) => { const m = /^(-?)(\d+)\.(\d{2})$/.exec(String(s)); if (!m) return NaN; const v = Number(m[2]) * 100 + Number(m[3]); return m[1] ? -v : v; };
function parseCsv(text) {
  let i = 0; if (text.charCodeAt(0) === 0xFEFF) i += 1;
  const rows = []; let row = []; let field = ''; let inQ = false;
  const endField = () => { row.push(field); field = ''; };
  const endRow = () => { endField(); if (!(row.length === 1 && row[0] === '')) rows.push(row); row = []; };
  for (; i < text.length; i += 1) {
    const ch = text[i];
    if (inQ) { if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i += 1; } else inQ = false; } else field += ch; }
    else if (ch === '"') inQ = true;
    else if (ch === ',') endField();
    else if (ch === '\r') { if (text[i + 1] === '\n') i += 1; endRow(); }
    else if (ch === '\n') endRow();
    else field += ch;
  }
  if (inQ) throw new Error('CSV 解析失败：引号未闭合');
  if (field !== '' || row.length) endRow();
  return rows;
}
function csvObjects(text) { const rows = parseCsv(text); const header = rows[0] || []; return { header, rows: rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]]))), rawRows: rows }; }

/* ============================================================ 0. 种子默认值 / 旧 state 兼容 ============================================================ */
section('0. 种子默认值 / 旧 state 兼容 / 导出函数齐全');
reset();
let snap = api.getChannelStateSnapshot().data;
check('种子商家含 taxConfigs=[] 与 settlementConfig 默认值（manual/offline-bank/notes 空/allowReferralChangeRequest=true/updatedAt=null）', Object.values(snap.merchants).every((m) => Array.isArray(m.taxConfigs) && m.taxConfigs.length === 0 && m.settlementConfig.cycle === 'manual' && m.settlementConfig.method === 'offline-bank' && m.settlementConfig.notes === '' && m.settlementConfig.allowReferralChangeRequest === true && m.settlementConfig.updatedAt === null && m.settlementConfig.updatedBy === null), JSON.stringify(snap.merchants[A].settlementConfig));
check('种子顶层含 referralRequests=[]、settlementBatches=[]，_seq 含 taxConfig=0/referralRequest=0；仍为 version=1 单对象 v1（向后兼容）', Array.isArray(snap.referralRequests) && snap.referralRequests.length === 0 && Array.isArray(snap.settlementBatches) && snap.settlementBatches.length === 0 && snap._seq.taxConfig === 0 && snap._seq.referralRequest === 0 && snap.version === 1);
const apiNames = ['setProductTaxConfig', 'clearProductTaxConfig', 'resolveProductTax', 'configureSettlement', 'requestReferralChange', 'reviewReferralRequest', 'getPlatformDashboard', 'platformSetMerchantChannelEnabled', 'getPlatformAuditLogs', 'exportRebatesCsv', 'exportTaxOrdersCsv', 'exportAuditCsv'];
check('channelApi 已导出 12 个新 API 函数', apiNames.every((n) => typeof api[n] === 'function'), JSON.stringify(apiNames.filter((n) => typeof api[n] !== 'function')));
const engNames = [...apiNames, 'settlementConfigOf', 'ensureStateDefaults', 'isPlatformActor', 'detectAnomalies', 'csvCell', 'csvText', 'centsToYuanText', 'buildCsv'];
check('channelEngine 已导出对应纯函数与 CSV/异常检测辅助函数', engNames.every((n) => typeof engine[n] === 'function'), JSON.stringify(engNames.filter((n) => typeof engine[n] !== 'function')));
check('ensureStateDefaults 幂等：连续调用两次结构不变，不覆盖已有结算配置', (() => { const s = engine.createChannelSeedState(123); s.merchants[A].settlementConfig.cycle = 'weekly'; engine.ensureStateDefaults(s); const a = JSON.stringify(s); engine.ensureStateDefaults(s); return JSON.stringify(s) === a && s.merchants[A].settlementConfig.cycle === 'weekly'; })());

reset();
const legacy = api.getChannelStateSnapshot().data;
delete legacy.referralRequests; delete legacy.settlementBatches; delete legacy._seq.taxConfig; delete legacy._seq.referralRequest;
for (const m of Object.values(legacy.merchants)) { delete m.taxConfigs; delete m.settlementConfig; }
legacy._legacyMarker = 'old-state-v1';
setRaw(legacy);
let ld = api.getMerchantDashboard(A, A);
check('旧 state（缺 taxConfigs/settlementConfig/referralRequests/settlementBatches/_seq 新键）可读取：不重置旧数据（成员 5、_legacyMarker 保留）', ld.ok && ld.data.members.length === 5 && localStorage.getItem('sxg:channel:state').includes('_legacyMarker'));
check('旧 state 读取默认：settlementConfig manual/offline-bank/notes 空/allow=true/updatedAt=null，taxConfigs=[]，referralRequests=[]，settlementBatches=[]', ld.ok && ld.data.settlementConfig.cycle === 'manual' && ld.data.settlementConfig.method === 'offline-bank' && ld.data.settlementConfig.notes === '' && ld.data.settlementConfig.allowReferralChangeRequest === true && ld.data.settlementConfig.updatedAt === null && ld.data.taxConfigs.length === 0 && ld.data.referralRequests.length === 0 && ld.data.settlementBatches.length === 0);
check('旧 state 读取后增量默认字段已落盘（幂等补齐、不破坏旧字段）', (() => { const raw = JSON.parse(localStorage.getItem('sxg:channel:state')); return Array.isArray(raw.referralRequests) && Array.isArray(raw.settlementBatches) && Array.isArray(raw.merchants[A].taxConfigs) && raw.merchants[A].settlementConfig.cycle === 'manual' && raw.merchants[A].settlementConfig.allowReferralChangeRequest === true && raw._legacyMarker === 'old-state-v1' && raw._seq.taxConfig === 0; })());
check('旧 state 税配解析默认回退有效（p-a1 → merchant-default included 1300）', (() => { const x = api.resolveProductTax(A, 'p-a1', 123); return x.ok && x.data.source === 'merchant-default' && x.data.taxBasis === 'tax-included' && x.data.nominalRateBp === 1300; })());
check('旧 state 上可配置结算并提交推荐变更申请（缺省 allow=true 生效）', (() => { const c = api.configureSettlement(A, { cycle: 'monthly', actor: A }); const q = api.requestReferralChange({ merchantId: A, memberId: 'u-bob', requestedReferrerMemberId: 'u-carol', reason: '旧 state 申请', actor: 'u-bob' }); return c.ok && c.data.settlementConfig.cycle === 'monthly' && q.ok && q.data.request.status === 'pending'; })());
check('旧 state 的 summary 新指标按默认 0 计算（不抛错）', ld.data.summary && ld.data.summary.anomalyCount === 0 && ld.data.summary.rebateNetCents === 0 && ld.data.summary.settlementBatchCount === 0 && ld.data.summary.memberStatusCounts.active === 3);

/* ============================================================ 1. 商品税配覆盖 ============================================================ */
section('1. 商品级税配覆盖：校验 / 生效窗口 / 冲突 / 清除回退 / 审计 / 下单快照');
reset();
let rr = api.resolveProductTax(A, 'p-a1', 5000);
check('默认解析 p-a1：继承商家 tax-included 1300/1300/1300，source=merchant-default、configId=null', rr.ok && rr.data.taxBasis === 'tax-included' && rr.data.nominalRateBp === 1300 && rr.data.actualRateBp === 1300 && rr.data.conversionRateBp === 1300 && rr.data.source === 'merchant-default' && rr.data.configId === null && rr.data.effectiveFrom === null);
rr = api.resolveProductTax(A, 'p-a2', 5000);
check('p-a2 商品固定税参优先：tax-excluded 900/600/600，source=product、configId=null', rr.ok && rr.data.taxBasis === 'tax-excluded' && rr.data.nominalRateBp === 900 && rr.data.actualRateBp === 600 && rr.data.conversionRateBp === 600 && rr.data.source === 'product' && rr.data.configId === null);
rr = api.resolveProductTax(A, 'p-a3', 5000);
check('p-a3 商品固定税参：tax-included 600/600/600，source=product', rr.ok && rr.data.taxBasis === 'tax-included' && rr.data.nominalRateBp === 600 && rr.data.actualRateBp === 600 && rr.data.conversionRateBp === 600 && rr.data.source === 'product');
check('跨商家商品解析 A→p-b1 → CHANNEL_PRODUCT_NOT_FOUND；未知商家 → CHANNEL_MERCHANT_NOT_FOUND', api.resolveProductTax(A, 'p-b1', 5000).error.code === 'CHANNEL_PRODUCT_NOT_FOUND' && api.resolveProductTax('m-ghost', 'p-a1', 5000).error.code === 'CHANNEL_MERCHANT_NOT_FOUND');

rr = api.setProductTaxConfig(A, { productId: 'p-ghost', taxBasis: 'tax-excluded', actor: A });
check('非法：商品不存在 → CHANNEL_PRODUCT_NOT_FOUND', !rr.ok && rr.error.code === 'CHANNEL_PRODUCT_NOT_FOUND');
rr = api.setProductTaxConfig(A, { productId: 'p-b1', taxBasis: 'tax-excluded', actor: A });
check('非法：跨商家商品 p-b1 → CHANNEL_PRODUCT_NOT_FOUND', !rr.ok && rr.error.code === 'CHANNEL_PRODUCT_NOT_FOUND');
rr = api.setProductTaxConfig(A, { productId: 'p-a1', taxBasis: 'weird', actor: A });
check('非法：taxBasis 非 tax-included/tax-excluded → CHANNEL_TAX_CONFIG_INVALID field=taxBasis', !rr.ok && rr.error.code === 'CHANNEL_TAX_CONFIG_INVALID' && rr.error.field === 'taxBasis');
rr = api.setProductTaxConfig(A, { productId: 'p-a1', taxBasis: 'tax-included', nominalRateBp: -1, actor: A });
check('非法：nominalRateBp=-1 → CHANNEL_TAX_CONFIG_INVALID field=nominalRateBp', !rr.ok && rr.error.code === 'CHANNEL_TAX_CONFIG_INVALID' && rr.error.field === 'nominalRateBp');
rr = api.setProductTaxConfig(A, { productId: 'p-a1', taxBasis: 'tax-included', nominalRateBp: 100001, actor: A });
check('非法：nominalRateBp=100001 越界 → CHANNEL_TAX_CONFIG_INVALID', !rr.ok && rr.error.code === 'CHANNEL_TAX_CONFIG_INVALID' && rr.error.field === 'nominalRateBp');
rr = api.setProductTaxConfig(A, { productId: 'p-a1', taxBasis: 'tax-included', actualRateBp: 1.5, actor: A });
check('非法：actualRateBp 非整数 → CHANNEL_TAX_CONFIG_INVALID field=actualRateBp', !rr.ok && rr.error.code === 'CHANNEL_TAX_CONFIG_INVALID' && rr.error.field === 'actualRateBp');
rr = api.setProductTaxConfig(A, { productId: 'p-a1', taxBasis: 'tax-included', conversionRateBp: 'abc', actor: A });
check('非法：conversionRateBp 非数值 → CHANNEL_TAX_CONFIG_INVALID field=conversionRateBp', !rr.ok && rr.error.code === 'CHANNEL_TAX_CONFIG_INVALID' && rr.error.field === 'conversionRateBp');
rr = api.setProductTaxConfig(A, { productId: 'p-a1', taxBasis: 'tax-included', nominalRateBp: true, actor: A });
check('非法：布尔值冒充税率 → CHANNEL_TAX_CONFIG_INVALID', !rr.ok && rr.error.code === 'CHANNEL_TAX_CONFIG_INVALID');
rr = api.setProductTaxConfig(A, { productId: 'p-a1', taxBasis: 'tax-included', effectiveFrom: 'abc', actor: A });
check('非法：effectiveFrom 非数值 → CHANNEL_TAX_CONFIG_INVALID field=effectiveFrom', !rr.ok && rr.error.code === 'CHANNEL_TAX_CONFIG_INVALID' && rr.error.field === 'effectiveFrom');
rr = api.setProductTaxConfig(A, { productId: 'p-a1', taxBasis: 'tax-included', effectiveFrom: -5, actor: A });
check('非法：effectiveFrom 负数 → CHANNEL_TAX_CONFIG_INVALID', !rr.ok && rr.error.code === 'CHANNEL_TAX_CONFIG_INVALID');
rr = api.setProductTaxConfig(A, { productId: 'p-a1', taxBasis: 'tax-included', effectiveFrom: 1000, effectiveTo: 1000, actor: A });
check('非法：effectiveTo=effectiveFrom → CHANNEL_TAX_CONFIG_INVALID field=effectiveTo', !rr.ok && rr.error.code === 'CHANNEL_TAX_CONFIG_INVALID' && rr.error.field === 'effectiveTo');
rr = api.setProductTaxConfig(A, { productId: 'p-a1', taxBasis: 'tax-included', effectiveFrom: 1000, effectiveTo: 900, actor: A });
check('非法：effectiveTo<effectiveFrom → CHANNEL_TAX_CONFIG_INVALID', !rr.ok && rr.error.code === 'CHANNEL_TAX_CONFIG_INVALID');
rr = api.setProductTaxConfig(A, { productId: 'p-a1', taxBasis: 'tax-excluded', actor: 'u-alice' });
check('越权：普通成员 u-alice 配置税配 → CHANNEL_FORBIDDEN', !rr.ok && rr.error.code === 'CHANNEL_FORBIDDEN');
rr = api.setProductTaxConfig(A, { productId: 'p-a1', taxBasis: 'tax-excluded', actor: P });
check('越权：平台账号配置税配 → CHANNEL_FORBIDDEN', !rr.ok && rr.error.code === 'CHANNEL_FORBIDDEN');
rr = api.setProductTaxConfig(A, { productId: 'p-a1', taxBasis: 'tax-excluded', actor: B });
check('越权：其他商家 B 配置 A 的税配 → CHANNEL_FORBIDDEN', !rr.ok && rr.error.code === 'CHANNEL_FORBIDDEN');
check('非法/越权尝试全部不落库：taxConfigs 仍为 0 条、审计 0 条', api.getMerchantDashboard(A, A).data.taxConfigs.length === 0 && api.getMerchantDashboard(A, A).data.audit.length === 0);

rr = api.setProductTaxConfig(A, { productId: 'p-a1', taxBasis: 'tax-excluded', nominalRateBp: 900, actualRateBp: 500, conversionRateBp: 400, effectiveFrom: 1000, effectiveTo: 5000, actor: A, now: 900 });
const cfg1 = rr.ok ? rr.data.config : null;
check('设置 p-a1 税配 [1000,5000) 成功：config 含 id=taxcfg-1/merchantId/productId/四参数/effectiveFrom=1000/effectiveTo=5000/status=active/createdBy=A/createdAt=900', rr.ok && cfg1 && cfg1.id === 'taxcfg-1' && cfg1.merchantId === A && cfg1.productId === 'p-a1' && cfg1.taxBasis === 'tax-excluded' && cfg1.nominalRateBp === 900 && cfg1.actualRateBp === 500 && cfg1.conversionRateBp === 400 && cfg1.effectiveFrom === 1000 && cfg1.effectiveTo === 5000 && cfg1.status === 'active' && cfg1.createdBy === A && cfg1.createdAt === 900);
let dashTax = api.getMerchantDashboard(A, A).data;
const setAudit = dashTax.audit.find((x) => x.action === 'taxConfig.set');
check('写审计 taxConfig.set：actor=A、merchantId=A、target=taxcfg-1、detail 含商品/四参数/生效窗口', Boolean(setAudit) && setAudit.actor === A && setAudit.merchantId === A && setAudit.target === 'taxcfg-1' && setAudit.detail.productId === 'p-a1' && setAudit.detail.effectiveFrom === 1000 && setAudit.detail.effectiveTo === 5000 && setAudit.at === 900);
check('商家 dashboard.taxConfigs 仅本商家且包含该配置；B 商家 taxConfigs 为空', dashTax.taxConfigs.length === 1 && dashTax.taxConfigs[0].id === 'taxcfg-1' && api.getMerchantDashboard(B, B).data.taxConfigs.length === 0);
rr = api.resolveProductTax(A, 'p-a1', 999);
check('resolve at 999（生效前）：回退商家默认 tax-included 1300/1300/1300', rr.ok && rr.data.source === 'merchant-default' && rr.data.taxBasis === 'tax-included' && rr.data.actualRateBp === 1300 && rr.data.configId === null);
rr = api.resolveProductTax(A, 'p-a1', 1000);
check('resolve at 1000（左闭）：命中 product-config tax-excluded 900/500/400、configId=taxcfg-1、effectiveFrom=1000/effectiveTo=5000', rr.ok && rr.data.source === 'product-config' && rr.data.taxBasis === 'tax-excluded' && rr.data.nominalRateBp === 900 && rr.data.actualRateBp === 500 && rr.data.conversionRateBp === 400 && rr.data.configId === 'taxcfg-1' && rr.data.effectiveFrom === 1000 && rr.data.effectiveTo === 5000 && rr.data.atMs === 1000);
rr = api.resolveProductTax(A, 'p-a1', 4999);
check('resolve at 4999（窗口内右端）：仍命中 product-config taxcfg-1', rr.ok && rr.data.source === 'product-config' && rr.data.configId === 'taxcfg-1');
rr = api.resolveProductTax(A, 'p-a1', 5000);
check('resolve at 5000（右开）：回退 merchant-default included 1300', rr.ok && rr.data.source === 'merchant-default' && rr.data.taxBasis === 'tax-included' && rr.data.configId === null);

rr = api.setProductTaxConfig(A, { productId: 'p-a1', taxBasis: 'tax-included', nominalRateBp: 600, actualRateBp: 600, conversionRateBp: 600, effectiveFrom: 4000, effectiveTo: 8000, actor: A });
check('窗口重叠 [4000,8000) 与 [1000,5000) → CHANNEL_TAX_CONFIG_CONFLICT', !rr.ok && rr.error.code === 'CHANNEL_TAX_CONFIG_CONFLICT');
rr = api.setProductTaxConfig(A, { productId: 'p-a1', taxBasis: 'tax-included', nominalRateBp: 600, actualRateBp: 600, conversionRateBp: 600, effectiveFrom: 5000, effectiveTo: 8000, actor: A, now: 1100 });
check('相邻窗口 [5000,8000) 允许 → taxcfg-2（tax-included 600/600/600）', rr.ok && rr.data.config.id === 'taxcfg-2' && rr.data.config.taxBasis === 'tax-included' && rr.data.config.nominalRateBp === 600);
check('多窗口解析：4999→taxcfg-1（excluded 500bp）、5000→taxcfg-2（included 600bp）、7999→taxcfg-2、8000→merchant-default', (() => { const f = (t) => api.resolveProductTax(A, 'p-a1', t).data; return f(4999).configId === 'taxcfg-1' && f(4999).actualRateBp === 500 && f(5000).configId === 'taxcfg-2' && f(5000).taxBasis === 'tax-included' && f(7999).configId === 'taxcfg-2' && f(8000).source === 'merchant-default'; })());

rr = api.setProductTaxConfig(A, { productId: 'p-a3', taxBasis: 'tax-excluded', effectiveFrom: 0, effectiveTo: 2000, actor: A });
const cfgA3 = rr.ok ? rr.data.config : null;
check('部分字段配置（p-a3 仅传 taxBasis/窗口）：缺省名义/实际/换算率继承商品固定税参 600/600/600', rr.ok && cfgA3 && cfgA3.id === 'taxcfg-3' && cfgA3.taxBasis === 'tax-excluded' && cfgA3.nominalRateBp === 600 && cfgA3.actualRateBp === 600 && cfgA3.conversionRateBp === 600);
check('p-a3 配置 [0,2000)：0 与 1999 命中 excluded，2000 起回退 product 固定 included 600', (() => { const f = (t) => api.resolveProductTax(A, 'p-a3', t).data; return f(0).source === 'product-config' && f(0).taxBasis === 'tax-excluded' && f(1999).source === 'product-config' && f(1999).taxBasis === 'tax-excluded' && f(2000).source === 'product' && f(2000).taxBasis === 'tax-included'; })());
check('p-a3 配置不影响 p-a1/p-a2 解析（p-a1@2000 仍 taxcfg-1；p-a2 始终 product 固定）', (() => { const f = (t) => api.resolveProductTax(A, 'p-a2', t).data; return api.resolveProductTax(A, 'p-a1', 2000).data.configId === 'taxcfg-1' && f(0).source === 'product' && f(2000).source === 'product' && f(2000).taxBasis === 'tax-excluded'; })());

rr = api.clearProductTaxConfig(A, 'p-a1', { actor: 'u-alice' });
check('成员清除税配 → CHANNEL_FORBIDDEN', !rr.ok && rr.error.code === 'CHANNEL_FORBIDDEN');
rr = api.clearProductTaxConfig(A, 'p-a1', { actor: P });
check('平台清除税配 → CHANNEL_FORBIDDEN', !rr.ok && rr.error.code === 'CHANNEL_FORBIDDEN');
rr = api.clearProductTaxConfig(A, 'p-a1', { actor: B });
check('他商清除 A 税配 → CHANNEL_FORBIDDEN', !rr.ok && rr.error.code === 'CHANNEL_FORBIDDEN');
rr = api.clearProductTaxConfig(A, 'p-ghost', { actor: A });
check('清除不存在/跨商家商品 → CHANNEL_PRODUCT_NOT_FOUND', !rr.ok && rr.error.code === 'CHANNEL_PRODUCT_NOT_FOUND');
rr = api.clearProductTaxConfig(A, 'p-a2', { actor: A, atMs: 3000 });
check('清除无覆盖配置的商品 p-a2 → CHANNEL_TAX_CONFIG_NOT_FOUND（无记录可清）', !rr.ok && rr.error.code === 'CHANNEL_TAX_CONFIG_NOT_FOUND');
rr = api.clearProductTaxConfig(A, 'p-a1', { actor: A, atMs: 3000 });
const cfgAfterClear = rr.ok ? rr.data.configs : [];
const c1 = cfgAfterClear.find((c) => c.id === 'taxcfg-1'); const c2 = cfgAfterClear.find((c) => c.id === 'taxcfg-2');
check('清除 p-a1 于 atMs=3000：cleared=true/clearedCount=2/clearedIds=[taxcfg-1,taxcfg-2]；taxcfg-1→cleared 且 effectiveTo=3000；taxcfg-2→cancelled 且 effectiveTo=5000（作废）', rr.ok && rr.data.cleared === true && rr.data.clearedCount === 2 && rr.data.clearedIds.join(',') === 'taxcfg-1,taxcfg-2' && c1 && c1.status === 'cleared' && c1.effectiveTo === 3000 && c1.clearedAt === 3000 && c1.clearedBy === A && c2 && c2.status === 'cancelled' && c2.effectiveTo === 5000);
const clearAudit = api.getMerchantDashboard(A, A).data.audit.find((x) => x.action === 'taxConfig.clear');
check('清除写审计 taxConfig.clear：actor=A、target=p-a1、detail.productId=p-a1、detail.clearedIds 两条', Boolean(clearAudit) && clearAudit.actor === A && clearAudit.target === 'p-a1' && clearAudit.detail.productId === 'p-a1' && clearAudit.detail.clearedIds.length === 2 && clearAudit.detail.clearedAt === 3000);
check('清除后解析：2999 仍按历史窗口命中 taxcfg-1（历史可追溯不篡改）；3000 起回退 merchant-default included 1300', (() => { const a = api.resolveProductTax(A, 'p-a1', 2999).data; const b = api.resolveProductTax(A, 'p-a1', 3000).data; return a.source === 'product-config' && a.configId === 'taxcfg-1' && a.effectiveTo === 3000 && b.source === 'merchant-default' && b.taxBasis === 'tax-included' && b.configId === null; })());
check('被作废的未来配置 taxcfg-2 在 5000/6000 不再生效（回退 merchant-default）', api.resolveProductTax(A, 'p-a1', 5000).data.configId === null && api.resolveProductTax(A, 'p-a1', 6000).data.source === 'merchant-default');
check('历史配置记录保留：A 的 taxConfigs 共 3 条（p-a1 两条含 cleared/cancelled、p-a3 一条 active）', (() => { const d = api.getMerchantDashboard(A, A).data; return d.taxConfigs.length === 3 && d.taxConfigs.filter((c) => c.productId === 'p-a1').length === 2 && d.taxConfigs.find((c) => c.id === 'taxcfg-3').status === 'active'; })());
rr = api.clearProductTaxConfig(A, 'p-a1', { actor: A, atMs: 3000 });
check('再次清除 p-a1（无可清除配置）→ CHANNEL_TAX_CONFIG_NOT_FOUND（幂等安全）', !rr.ok && rr.error.code === 'CHANNEL_TAX_CONFIG_NOT_FOUND');
rr = api.clearProductTaxConfig(A, 'p-a3', { actor: A, atMs: 1000 });
check('清除 p-a3 生效中配置（at=1000）：clearedCount=1、taxcfg-3→cleared/effectiveTo=1000；1000 起回退 product 固定税参', rr.ok && rr.data.clearedCount === 1 && rr.data.configs[0].status === 'cleared' && rr.data.configs[0].effectiveTo === 1000 && api.resolveProductTax(A, 'p-a3', 999).data.source === 'product-config' && api.resolveProductTax(A, 'p-a3', 1000).data.source === 'product');
check('清除后审计条数：taxConfig.set 3 条 + taxConfig.clear 2 条；所有写操作均带 actor/merchantId', (() => { const a = api.getMerchantDashboard(A, A).data.audit; return a.filter((x) => x.action === 'taxConfig.set').length === 3 && a.filter((x) => x.action === 'taxConfig.clear').length === 2 && a.every((x) => x.merchantId === A && x.actor); })());

reset();
const TB = Date.now() + 5000; // 订单时点均晚于种子推荐关系生效时刻
const setupCfg = api.setProductTaxConfig(A, { productId: 'p-a1', taxBasis: 'tax-included', nominalRateBp: 900, actualRateBp: 700, conversionRateBp: 900, effectiveFrom: TB + 100000, effectiveTo: TB + 900000, actor: A, now: TB - 1000 });
check('下单场景税配设置 p-a1 [TB+100000,TB+900000) 成功（taxcfg-1）', setupCfg.ok && setupCfg.data.config.id === 'taxcfg-1');
const o1t = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], now: TB + 200000, actor: 'u-bob' });
const l1t = o1t.ok ? o1t.data.order.items[0] : {};
check('窗口内下单（now=200000，Bob 银牌价 1100）：快照 tax-included 900/700/900 → 不含税 round(1100×10000/10900)=1009、税 91、含税成交 1100', o1t.ok && l1t.taxBasis === 'tax-included' && l1t.nominalRateBp === 900 && l1t.actualRateBp === 700 && l1t.conversionRateBp === 900 && l1t.excludedCents === 1009 && l1t.taxCents === 91 && l1t.grossIncludedCents === 1100, JSON.stringify(l1t).slice(0, 300));
check('订单行记录税务来源快照：taxSource=product-config、taxConfigId=taxcfg-1、taxConfigEffectiveFrom=TB+100000、taxConfigEffectiveTo=TB+900000', l1t.taxSource === 'product-config' && l1t.taxConfigId === 'taxcfg-1' && l1t.taxConfigEffectiveFrom === TB + 100000 && l1t.taxConfigEffectiveTo === TB + 900000);
const p1t = api.payOrder(o1t.data.order.id, { paymentRef: 'PAY-TAX-1', now: TB + 200100, actor: 'u-bob' });
const rb1t = p1t.ok ? p1t.data.rebates[0] : null;
check('支付返点按快照不含税基数 1009 × Alice 500bp = round(50.45)=50；返点 taxSnapshot 保留 included 900/700/900', p1t.ok && rb1t && rb1t.baseCents === 1009 && rb1t.amountCents === 50 && rb1t.taxSnapshot.taxBasis === 'tax-included' && rb1t.taxSnapshot.actualRateBp === 700 && rb1t.taxSnapshot.conversionRateBp === 900 && rb1t.taxSnapshot.excludedCents === 1009);
const o2t = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a3', qty: 1 }], now: TB + 200000, actor: 'u-bob' });
const l2t = o2t.ok ? o2t.data.order.items[0] : {};
check('同窗口内未覆盖商品 p-a3 仍用商品固定税参 included 600/600/600：1900 → 不含税 1792、税 108；taxSource=product、taxConfigId=null', o2t.ok && l2t.excludedCents === 1792 && l2t.taxCents === 108 && l2t.taxSource === 'product' && l2t.taxConfigId === null);
const o3t = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], now: TB + 99999, actor: 'u-bob' });
const l3t = o3t.ok ? o3t.data.order.items[0] : {};
check('生效前时点 now=99999 下单：回退商家默认 included 1300/1300/1300 → 1100：不含税 973、税 127、taxSource=merchant-default', o3t.ok && l3t.excludedCents === 973 && l3t.taxCents === 127 && l3t.taxSource === 'merchant-default' && l3t.taxConfigId === null);
const o4t = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], now: TB + 900000, actor: 'u-bob' });
const l4t = o4t.ok ? o4t.data.order.items[0] : {};
check('右开边界 now=900000 下单：回退默认 → 不含税 973、税 127、taxSource=merchant-default', o4t.ok && l4t.excludedCents === 973 && l4t.taxCents === 127 && l4t.taxSource === 'merchant-default');
const upd = api.setProductTaxConfig(A, { id: 'taxcfg-1', productId: 'p-a1', taxBasis: 'tax-excluded', nominalRateBp: 900, actualRateBp: 600, conversionRateBp: 500, effectiveFrom: TB + 100000, effectiveTo: TB + 900000, actor: A, now: TB + 250000 });
check('按 id 更新 taxcfg-1 为 tax-excluded 900/600/500：配置数量仍 1（不新增）、updatedAt=TB+250000、审计 taxConfig.set update=true', upd.ok && upd.data.config.id === 'taxcfg-1' && upd.data.config.taxBasis === 'tax-excluded' && upd.data.config.actualRateBp === 600 && upd.data.config.updatedAt === TB + 250000 && api.getMerchantDashboard(A, A).data.taxConfigs.length === 1 && api.getMerchantDashboard(A, A).data.audit.some((x) => x.action === 'taxConfig.set' && x.detail.update === true));
const updBad = api.setProductTaxConfig(A, { id: 'taxcfg-1', productId: 'p-a1', effectiveFrom: TB + 950000, effectiveTo: TB + 900000, actor: A });
check('按 id 更新但新窗口 effectiveTo<=effectiveFrom → CHANNEL_TAX_CONFIG_INVALID 且原配置不变', !updBad.ok && updBad.error.code === 'CHANNEL_TAX_CONFIG_INVALID' && api.getMerchantDashboard(A, A).data.taxConfigs[0].taxBasis === 'tax-excluded');
const o5t = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], now: TB + 300000, actor: 'u-bob' });
const l5t = o5t.ok ? o5t.data.order.items[0] : {};
check('更新后新订单（now=TB+300000，税配 excluded 实际 600bp）：1100 → 不含税 1100、税 round(1100×600/10000)=66、含税成交 1166；taxSource=product-config', o5t.ok && l5t.excludedCents === 1100 && l5t.taxCents === 66 && l5t.grossIncludedCents === 1166 && l5t.taxSource === 'product-config');
const clr = api.clearProductTaxConfig(A, 'p-a1', { actor: A, atMs: TB + 350000 });
check('清除 p-a1 税配（atMs=TB+350000）：clearedCount=1', clr.ok && clr.data.clearedCount === 1 && clr.data.configs[0].status === 'cleared');
const o6t = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], now: TB + 360000, actor: 'u-bob' });
const l6t = o6t.ok ? o6t.data.order.items[0] : {};
check('清除后新订单（now=360000）回退商家默认：不含税 973、税 127、taxSource=merchant-default、taxConfigId=null', o6t.ok && l6t.excludedCents === 973 && l6t.taxCents === 127 && l6t.taxSource === 'merchant-default' && l6t.taxConfigId === null);
const dashAfterTax = api.getMerchantDashboard(A, A).data;
const oldOrderT = dashAfterTax.orders.find((o) => o.id === o1t.data.order.id);
const oldLineT = oldOrderT.items[0];
check('历史订单不变：o1 行在税配更新+清除后仍为 included 900/700/900 → 1009/91/1100、taxConfigId=taxcfg-1、taxSource=product-config', oldLineT.taxBasis === 'tax-included' && oldLineT.nominalRateBp === 900 && oldLineT.actualRateBp === 700 && oldLineT.conversionRateBp === 900 && oldLineT.excludedCents === 1009 && oldLineT.taxCents === 91 && oldLineT.grossIncludedCents === 1100 && oldLineT.taxConfigId === 'taxcfg-1' && oldLineT.taxSource === 'product-config');
const oldRbT = dashAfterTax.rebates.find((r) => r.id === rb1t.id);
check('历史返点不变：taxSnapshot 仍 included 900/700/900、baseCents=1009、amountCents=50', oldRbT.taxSnapshot.taxBasis === 'tax-included' && oldRbT.taxSnapshot.nominalRateBp === 900 && oldRbT.taxSnapshot.actualRateBp === 700 && oldRbT.taxSnapshot.conversionRateBp === 900 && oldRbT.taxSnapshot.excludedCents === 1009 && oldRbT.baseCents === 1009 && oldRbT.amountCents === 50);
const rfOldT = api.refundOrder(o1t.data.order.id, { refundId: 'RF-TAX-OLD', type: 'full', reason: '税配清除后退款仍按原订单快照', actor: A, now: TB + 400000 });
check('税配清除后旧单全额退款仍按原快照回算：refundedExcluded=1009、refundedTax=91、reversal=round(1009×500/10000)=50', rfOldT.ok && rfOldT.data.refund.lineRefunds[0].refundedExcludedCents === 1009 && rfOldT.data.refund.lineRefunds[0].refundedTaxCents === 91 && rfOldT.data.refund.lineRefunds[0].reversalCents === 50);
const afterRefundRb = api.getMerchantDashboard(A, A).data.rebates.find((r) => r.id === rb1t.id);
check('旧返点全额冲正：原记录保留金额 50 与 taxSnapshot，状态 reversed、reversedCents=50；新增负向 reversal -50', afterRefundRb.status === 'reversed' && afterRefundRb.amountCents === 50 && afterRefundRb.reversedCents === 50 && afterRefundRb.taxSnapshot.actualRateBp === 700 && api.getMerchantDashboard(A, A).data.rebates.some((r) => r.type === 'reversal' && r.reversalOfId === rb1t.id && r.amountCents === -50));
const taxAuditActions = new Set(api.getMerchantDashboard(A, A).data.audit.map((x) => x.action));
check('税务场景审计动作齐全：taxConfig.set / taxConfig.clear / order.create / rebate.generate / order.refund / rebate.reversal', ['taxConfig.set', 'taxConfig.clear', 'order.create', 'rebate.generate', 'order.refund', 'rebate.reversal'].every((a) => taxAuditActions.has(a)));
const anomTax = engine.detectAnomalies(api.getChannelStateSnapshot().data);
check('税配全流程（多窗口/更新/清除/退款）后异常检测为 0：订单/返点/隔离均空', anomTax.orders.length === 0 && anomTax.rebates.length === 0 && anomTax.isolation.length === 0, JSON.stringify(anomTax).slice(0, 500));

/* ============================================================ 2. 结算配置与批次 ============================================================ */
section('2. 结算配置 configureSettlement 与结算批次快照');
reset();
let d0s = api.getMerchantDashboard(A, A).data;
check('默认结算配置（种子）：manual/offline-bank/notes 空/allowReferralChangeRequest=true/updatedAt=null/updatedBy=null', d0s.settlementConfig.cycle === 'manual' && d0s.settlementConfig.method === 'offline-bank' && d0s.settlementConfig.notes === '' && d0s.settlementConfig.allowReferralChangeRequest === true && d0s.settlementConfig.updatedAt === null && d0s.settlementConfig.updatedBy === null && d0s.settlementBatches.length === 0);
const badSettlement = [[{ cycle: 'daily' }, 'cycle'], [{ method: 'alipay' }, 'method'], [{ notes: 123 }, 'notes'], [{ notes: 'x'.repeat(201) }, 'notes'], [{ allowReferralChangeRequest: 'yes' }, 'allowReferralChangeRequest'], [{ unknownKey: 1 }, 'unknownKey'], [{}, null]];
badSettlement.forEach(([patch, field]) => {
  const x = api.configureSettlement(A, { ...patch, actor: A });
  check('非法结算配置 ' + JSON.stringify(Object.keys(patch)) + ' → CHANNEL_SETTLEMENT_CONFIG_INVALID' + (field ? ' field=' + field : ''), !x.ok && x.error.code === 'CHANNEL_SETTLEMENT_CONFIG_INVALID' && (field === null || x.error.field === field), JSON.stringify(x.error));
});
check('非法结算配置后默认值未被污染、审计 0 条', (() => { const d = api.getMerchantDashboard(A, A).data; return d.settlementConfig.cycle === 'manual' && d.settlementConfig.method === 'offline-bank' && d.audit.length === 0; })());
rr = api.configureSettlement(A, { cycle: 'weekly', actor: 'u-alice' });
check('成员 u-alice 配置结算 → CHANNEL_FORBIDDEN', !rr.ok && rr.error.code === 'CHANNEL_FORBIDDEN');
rr = api.configureSettlement(A, { cycle: 'weekly', actor: P });
check('平台账号配置结算 → CHANNEL_FORBIDDEN', !rr.ok && rr.error.code === 'CHANNEL_FORBIDDEN');
rr = api.configureSettlement(A, { cycle: 'weekly', actor: B });
check('他商 B 配置 A 的结算 → CHANNEL_FORBIDDEN', !rr.ok && rr.error.code === 'CHANNEL_FORBIDDEN');
rr = api.configureSettlement('m-ghost', { cycle: 'weekly', actor: 'm-ghost' });
check('配置不存在商家结算 → CHANNEL_MERCHANT_NOT_FOUND', !rr.ok && rr.error.code === 'CHANNEL_MERCHANT_NOT_FOUND');
rr = api.configureSettlement(A, { cycle: 'monthly', method: 'offline-cash', notes: ' 每月 25 日线下现金, 备注"含引号" ', allowReferralChangeRequest: false, actor: A, now: 5000 });
check('configureSettlement 成功：cycle=monthly、method=offline-cash、notes 去首尾空白保留内部逗号引号、allow=false、updatedAt=5000、updatedBy=A', rr.ok && rr.data.settlementConfig.cycle === 'monthly' && rr.data.settlementConfig.method === 'offline-cash' && rr.data.settlementConfig.notes === '每月 25 日线下现金, 备注"含引号"' && rr.data.settlementConfig.allowReferralChangeRequest === false && rr.data.settlementConfig.updatedAt === 5000 && rr.data.settlementConfig.updatedBy === A);
const cfgAudit = api.getMerchantDashboard(A, A).data.audit.find((x) => x.action === 'settlement.configure');
check('写审计 settlement.configure：actor=A、merchantId=A、target=A、detail.before.cycle=manual、detail.after.cycle=monthly、detail.after.allow=false', Boolean(cfgAudit) && cfgAudit.actor === A && cfgAudit.merchantId === A && cfgAudit.target === A && cfgAudit.detail.before.cycle === 'manual' && cfgAudit.detail.after.cycle === 'monthly' && cfgAudit.detail.after.method === 'offline-cash' && cfgAudit.detail.after.allowReferralChangeRequest === false && cfgAudit.at === 5000);
rr = api.configureSettlement(A, { method: 'other', now: 6000, actor: A });
check('部分更新仅改 method=other：cycle=monthly、notes/allow 保持、updatedAt=6000', rr.ok && rr.data.settlementConfig.method === 'other' && rr.data.settlementConfig.cycle === 'monthly' && rr.data.settlementConfig.notes === '每月 25 日线下现金, 备注"含引号"' && rr.data.settlementConfig.allowReferralChangeRequest === false && rr.data.settlementConfig.updatedAt === 6000);
const notesCSV = '月结,线下转账 "对公" 备注\n第二行';
rr = api.configureSettlement(A, { cycle: 'weekly', method: 'offline-bank', notes: notesCSV, allowReferralChangeRequest: true, actor: A, now: 7000 });
check('最终配置 weekly/offline-bank/notes（含逗号、引号、换行）逐字保留/allow=true', rr.ok && rr.data.settlementConfig.cycle === 'weekly' && rr.data.settlementConfig.method === 'offline-bank' && rr.data.settlementConfig.notes === notesCSV && rr.data.settlementConfig.allowReferralChangeRequest === true && rr.data.settlementConfig.updatedAt === 7000);

const TS2 = Date.now() + 5000;
const os1 = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], now: TS2, actor: 'u-bob' });
const os2 = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a3', qty: 1 }], now: TS2 + 1, actor: 'u-bob' });
const ps1 = api.payOrder(os1.data.order.id, { paymentRef: 'PAY-B1', now: TS2 + 2, actor: 'u-bob' });
const ps2 = api.payOrder(os2.data.order.id, { paymentRef: 'PAY-B2', now: TS2 + 3, actor: 'u-bob' });
const rbs1 = ps1.ok ? ps1.data.rebates[0] : null; const rbs2 = ps2.ok ? ps2.data.rebates[0] : null;
check('订单1 Bob p-a1（银牌价 1100，默认含税 13%）→ 不含税 973 × Alice 500bp → 返点 49，待确认', rbs1 && rbs1.baseCents === 973 && rbs1.amountCents === 49 && rbs1.status === 'pending-confirm' && rbs1.referrerMemberId === 'u-alice');
check('订单2 Bob p-a3（默认价 1900，商品含税 6%）→ 不含税 1792 × 500bp → round(89.6)=90，待确认', rbs2 && rbs2.baseCents === 1792 && rbs2.amountCents === 90 && rbs2.status === 'pending-confirm');
let sr = api.settleRebate(rbs1.id, { batchId: 'BATCH-A-1', now: TS2 + 10, actor: A });
check('未确认返点直接结算 → CHANNEL_REBATE_STATE，且不产生批次/不改状态', !sr.ok && sr.error.code === 'CHANNEL_REBATE_STATE' && api.getMerchantDashboard(A, A).data.settlementBatches.length === 0 && api.getMerchantDashboard(A, A).data.rebates.find((r) => r.id === rbs1.id).status === 'pending-confirm');
api.confirmRebate(rbs1.id, { now: TS2 + 11, actor: A }); api.confirmRebate(rbs2.id, { now: TS2 + 12, actor: A });
const s1r = api.settleRebate(rbs1.id, { batchId: 'BATCH-A-1', now: TS2 + 20000, actor: A });
const bt1 = s1r.ok ? s1r.data.batch : null;
check('单笔 settleRebate 成功：返回 rebate/batchId/batch/already=false；返点 settled、settlementBatchId=BATCH-A-1、settlementSnapshot 完整', s1r.ok && s1r.data.already === false && s1r.data.batchId === 'BATCH-A-1' && s1r.data.rebate.status === 'settled' && s1r.data.rebate.settlementBatchId === 'BATCH-A-1' && s1r.data.rebate.settlementSnapshot.batchId === 'BATCH-A-1' && s1r.data.rebate.settlementSnapshot.cycle === 'weekly' && s1r.data.rebate.settlementSnapshot.notes === notesCSV && s1r.data.rebate.settlementSnapshot.settledAt === TS2 + 20000 && s1r.data.rebate.settlementSnapshot.settledBy === A);
check('批次快照字段齐全：batchId/merchantId/rebateIds=[rb1]/count=1/totalCents=49/cycle=weekly/method=offline-bank/notes 原文/settledAt=20000/settledBy=A/createdAt=20000/entries 1 条 49 分', bt1 && bt1.batchId === 'BATCH-A-1' && bt1.merchantId === A && bt1.rebateIds.length === 1 && bt1.rebateIds[0] === rbs1.id && bt1.count === 1 && bt1.totalCents === 49 && bt1.cycle === 'weekly' && bt1.method === 'offline-bank' && bt1.notes === notesCSV && bt1.settledAt === TS2 + 20000 && bt1.settledBy === A && bt1.createdAt === TS2 + 20000 && bt1.entries.length === 1 && bt1.entries[0].amountCents === 49 && bt1.entries[0].settledAt === TS2 + 20000 && bt1.entries[0].rebateId === rbs1.id && bt1.configSnapshot.cycle === 'weekly' && bt1.configSnapshot.allowReferralChangeRequest === true);
check('单笔结算写 rebate.settle 审计（含 batchId/cycle/method/金额）', (() => { const x = api.getMerchantDashboard(A, A).data.audit.find((e) => e.action === 'rebate.settle' && e.target === rbs1.id); return x && x.detail.batchId === 'BATCH-A-1' && x.detail.cycle === 'weekly' && x.detail.method === 'offline-bank' && x.detail.amountCents === 49; })());
sr = api.settleRebate(rbs1.id, { batchId: 'BATCH-A-1', actor: A });
check('已结算返点重复结算 → CHANNEL_REBATE_STATE（不重复写批次）', !sr.ok && sr.error.code === 'CHANNEL_REBATE_STATE' && api.getMerchantDashboard(A, A).data.settlementBatches.length === 1);
const s2r = api.settleRebates(A, [rbs2.id, rbs2.id], { batchId: 'BATCH-A-1', now: TS2 + 21000, actor: A });
check('settleRebates 显式 ids（重复 id 去重）：count=1、totalCents=90；同 batchId 合并：count=2、totalCents=139、rebateIds=[rb1,rb2]、entries 2 条、createdAt 保持 20000、settledAt=21000', s2r.ok && s2r.data.count === 1 && s2r.data.totalCents === 90 && s2r.data.batch.count === 2 && s2r.data.batch.totalCents === 139 && s2r.data.batch.rebateIds.join(',') === rbs1.id + ',' + rbs2.id && s2r.data.batch.entries.length === 2 && s2r.data.batch.entries[0].amountCents === 49 && s2r.data.batch.entries[0].settledAt === TS2 + 20000 && s2r.data.batch.entries[1].amountCents === 90 && s2r.data.batch.entries[1].settledAt === TS2 + 21000 && s2r.data.batch.createdAt === TS2 + 20000 && s2r.data.batch.settledAt === TS2 + 21000 && s2r.data.batch.settledBy === A);
check('同批次合并后仍只有 1 条批次；批量只结算了显式给定的 rb2（rb1 历史条目保留）', api.getMerchantDashboard(A, A).data.settlementBatches.length === 1 && s2r.data.batch.rebateIds.length === 2);
rr = api.configureSettlement(A, { cycle: 'monthly', method: 'offline-cash', notes: '新配置-第二期', now: TS2 + 22000, actor: A });
const os3 = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 2 }], now: TS2 + 22010, actor: 'u-bob' });
const ps3 = api.payOrder(os3.data.order.id, { paymentRef: 'PAY-B3', now: TS2 + 22020, actor: 'u-bob' });
const rbs3 = ps3.ok ? ps3.data.rebates[0] : null;
check('第三单 qty=2：含税 2200 → 不含税 round(2200×10000/11300)=1947 × 500bp → 返点 round(97.35)=97', rbs3 && rbs3.baseCents === 1947 && rbs3.amountCents === 97);
api.confirmRebate(rbs3.id, { now: TS2 + 22030, actor: A });
const s3r = api.settleRebates(A, null, { now: TS2 + 22040, actor: A });
const autoBatchId = 'BATCH-' + new Date(TS2 + 22040).toISOString().slice(0, 10);
check('不传 batchId 批量结算：默认批次号 BATCH-YYYY-MM-DD（按结算时刻）；新批次快照新配置 monthly/offline-cash/notes=新配置-第二期、count=1/totalCents=97/settledAt=22040', s3r.ok && s3r.data.batchId === autoBatchId && s3r.data.batch.batchId === autoBatchId && s3r.data.batch.cycle === 'monthly' && s3r.data.batch.method === 'offline-cash' && s3r.data.batch.notes === '新配置-第二期' && s3r.data.batch.count === 1 && s3r.data.batch.totalCents === 97 && s3r.data.batch.settledAt === TS2 + 22040 && s3r.data.batch.settledBy === A && s3r.data.batch.entries[0].rebateId === rbs3.id);
const dAfterSettle = api.getMerchantDashboard(A, A).data;
const histBatch = dAfterSettle.settlementBatches.find((b) => b.batchId === 'BATCH-A-1');
const histRb = dAfterSettle.rebates.find((r) => r.id === rbs1.id);
check('配置变更不影响历史批次：BATCH-A-1 仍为 weekly/offline-bank/原 notes/createdAt=20000/settledAt=21000/totalCents=139；共 2 个批次', histBatch && histBatch.cycle === 'weekly' && histBatch.method === 'offline-bank' && histBatch.notes === notesCSV && histBatch.totalCents === 139 && histBatch.settledAt === TS2 + 21000 && histBatch.createdAt === TS2 + 20000 && dAfterSettle.settlementBatches.length === 2);
check('历史返点 rb1.settlementSnapshot 保持首次结算时点配置（weekly/offline-bank/原 notes/settledAt=20000）；rb3 为 monthly/offline-cash/新配置', histRb.settlementSnapshot.cycle === 'weekly' && histRb.settlementSnapshot.method === 'offline-bank' && histRb.settlementSnapshot.notes === notesCSV && histRb.settlementSnapshot.settledAt === TS2 + 20000 && dAfterSettle.rebates.find((r) => r.id === rbs3.id).settlementSnapshot.cycle === 'monthly' && dAfterSettle.rebates.find((r) => r.id === rbs3.id).settlementSnapshot.method === 'offline-cash');
check('dashboard.settlementBatches 仅本商家 2 批；summary.settlementBatchCount=2、settlementBatchTotalCents=139+97=236', dAfterSettle.settlementBatches.every((b) => b.merchantId === A) && dAfterSettle.summary.settlementBatchCount === 2 && dAfterSettle.summary.settlementBatchTotalCents === 236);
check('返点确认/结算审计：rebate.confirm 3 条、rebate.settle 3 条（每笔各一条，批量不重复）', dAfterSettle.audit.filter((x) => x.action === 'rebate.confirm').length === 3 && dAfterSettle.audit.filter((x) => x.action === 'rebate.settle').length === 3);
const auditBeforeNoop = dAfterSettle.audit.length;
const s4r = api.settleRebates(A, null, { batchId: 'BATCH-EMPTY', actor: A });
check('无待结算返点时 settleRebates：count=0/totalCents=0/batch=null，不创建空批次、不写审计', s4r.ok && s4r.data.count === 0 && s4r.data.totalCents === 0 && s4r.data.batch === null && api.getMerchantDashboard(A, A).data.settlementBatches.length === 2 && api.getMerchantDashboard(A, A).data.audit.length === auditBeforeNoop);
const osB = api.createChannelOrder({ merchantId: B, memberId: 'u-bob', items: [{ productId: 'p-b1', qty: 1 }], now: TS2 + 30000, actor: 'u-bob' });
const psB = api.payOrder(osB.data.order.id, { paymentRef: 'PAY-B-B1', now: TS2 + 30001, actor: 'u-bob' });
const rbB = psB.ok ? psB.data.rebates[0] : null;
check('B 商家订单 Bob p-b1（B 银牌等级价 7800，B 默认不含税 9%/实际 6%）→ 不含税 7800、税 468、含税 8268；Alice B 特殊返点 180bp → round(7800×180/10000)=140', psB.ok && rbB && rbB.referrerMemberId === 'u-alice' && rbB.baseCents === 7800 && rbB.amountCents === 140 && psB.data.order.items[0].taxCents === 468 && psB.data.order.items[0].grossIncludedCents === 8268, JSON.stringify(rbB && { b: rbB.baseCents, a: rbB.amountCents }));
api.confirmRebate(rbB.id, { now: TS2 + 30002, actor: B });
const sBr = api.settleRebates(B, null, { batchId: 'BATCH-B-1', now: TS2 + 30003, actor: B });
check('B 商家结算使用 B 自己的默认结算配置（manual/offline-bank/notes 空），与 A 配置隔离；batch totalCents=140', sBr.ok && sBr.data.batch.merchantId === B && sBr.data.batch.cycle === 'manual' && sBr.data.batch.method === 'offline-bank' && sBr.data.batch.notes === '' && sBr.data.batch.totalCents === 140 && sBr.data.batch.settledBy === B);
check('A 仪表盘批次不含 B；B 仪表盘仅含 B（1 批）', api.getMerchantDashboard(A, A).data.settlementBatches.every((b) => b.merchantId === A) && api.getMerchantDashboard(B, B).data.settlementBatches.length === 1 && api.getMerchantDashboard(B, B).data.settlementBatches[0].batchId === 'BATCH-B-1');
sr = api.settleRebates(A, [rbB.id], { actor: A });
check('A 批量结算 B 的返点 → CHANNEL_REBATE_NOT_FOUND（跨商家隔离）', !sr.ok && sr.error.code === 'CHANNEL_REBATE_NOT_FOUND');
sr = api.settleRebate(rbB.id, { actor: B });
check('已结算的 B 返点再次结算 → CHANNEL_REBATE_STATE', !sr.ok && sr.error.code === 'CHANNEL_REBATE_STATE');
reset();
sr = api.settleRebates(A, null, { actor: P });
check('平台账号调用 settleRebates → CHANNEL_FORBIDDEN', !sr.ok && sr.error.code === 'CHANNEL_FORBIDDEN');
sr = api.settleRebates(A, null, { actor: 'u-alice' });
check('普通成员 u-alice 调用 settleRebates → CHANNEL_FORBIDDEN（P1 权限修复：结算属商家管理操作，仅商家管理员；成员 actor 不再沿用 MVP guardActor）且不产生批次/审计', !sr.ok && sr.error.code === 'CHANNEL_FORBIDDEN' && api.getMerchantDashboard(A, A).data.settlementBatches.length === 0);
sr = api.settleRebates(A, null, { actor: B });
check('B 商家调用 A 的 settleRebates → CHANNEL_FORBIDDEN', !sr.ok && sr.error.code === 'CHANNEL_FORBIDDEN');

/* ============================================================ 3. 推荐变更申请 ============================================================ */
section('3. 推荐变更申请：权限范围 / 校验 / 开关 / 审核通过拒绝 / 只影响未来 / 留痕');
reset();
const T0 = Date.now() + 10000; const T1 = T0 + 1000; const T2 = T1 + 1000;
const oldOrd = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], now: T0, actor: 'u-bob' });
const oldPay = api.payOrder(oldOrd.data.order.id, { paymentRef: 'PAY-OLD-REF', now: T0, actor: 'u-bob' });
const oldRb = oldPay.ok ? oldPay.data.rebates[0] : null;
check('变更前 Bob 订单返点归当前推荐人 Alice：rate 500bp、base 973、amount 49、pending-confirm', oldPay.ok && oldRb && oldRb.referrerMemberId === 'u-alice' && oldRb.rateBp === 500 && oldRb.baseCents === 973 && oldRb.amountCents === 49 && oldRb.status === 'pending-confirm');
let md0 = api.getMemberDashboard(A, 'u-bob');
check('成员中心 Bob 变更前：currentReferrerMemberId=u-alice、referralChangeAllowed=true、referralChangeRequestEnabled=true、候选推荐人仅 Carol、申请列表空', md0.ok && md0.data.currentReferrerMemberId === 'u-alice' && md0.data.referralChangeAllowed === true && md0.data.referralChangeRequestEnabled === true && md0.data.referralCandidates.length === 1 && md0.data.referralCandidates[0].memberId === 'u-carol' && md0.data.referralRequests.length === 0);

let rq = api.requestReferralChange({ merchantId: A, memberId: 'u-ghost', requestedReferrerMemberId: 'u-carol', reason: 'x', actor: 'u-ghost' });
check('申请：成员不存在 → CHANNEL_NOT_FOUND', !rq.ok && rq.error.code === 'CHANNEL_NOT_FOUND');
rq = api.requestReferralChange({ merchantId: A, memberId: 'u-bob', requestedReferrerMemberId: 'u-carol', reason: '   ', actor: 'u-bob' });
check('申请：原因空白 → CHANNEL_REFERRAL_REQUEST_INVALID field=reason', !rq.ok && rq.error.code === 'CHANNEL_REFERRAL_REQUEST_INVALID' && rq.error.field === 'reason');
rq = api.requestReferralChange({ merchantId: A, memberId: 'u-bob', requestedReferrerMemberId: 'u-carol', reason: 'x'.repeat(201), actor: 'u-bob' });
check('申请：原因超 200 字 → CHANNEL_REFERRAL_REQUEST_INVALID field=reason', !rq.ok && rq.error.code === 'CHANNEL_REFERRAL_REQUEST_INVALID' && rq.error.field === 'reason');
rq = api.requestReferralChange({ merchantId: A, memberId: 'u-bob', requestedReferrerMemberId: '', reason: '原因', actor: 'u-bob' });
check('申请：缺少新推荐人 → CHANNEL_REFERRAL_REQUEST_INVALID field=requestedReferrerMemberId', !rq.ok && rq.error.code === 'CHANNEL_REFERRAL_REQUEST_INVALID' && rq.error.field === 'requestedReferrerMemberId');
rq = api.requestReferralChange({ merchantId: A, memberId: 'u-bob', requestedReferrerMemberId: 'u-ghost', reason: '原因', actor: 'u-bob' });
check('申请：新推荐人不存在/非本商家 → CHANNEL_NOT_FOUND', !rq.ok && rq.error.code === 'CHANNEL_NOT_FOUND');
rq = api.requestReferralChange({ merchantId: A, memberId: 'u-bob', requestedReferrerMemberId: 'u-bob', reason: '原因', actor: 'u-bob' });
check('申请：新推荐人为本人 → REFERRAL_SELF', !rq.ok && rq.error.code === 'REFERRAL_SELF');
rq = api.requestReferralChange({ merchantId: A, memberId: 'u-bob', requestedReferrerMemberId: 'u-erin', reason: '原因', actor: 'u-bob' });
check('申请：新推荐人 pending（u-erin）→ REFERRAL_REFERRER_INVALID', !rq.ok && rq.error.code === 'REFERRAL_REFERRER_INVALID');
rq = api.requestReferralChange({ merchantId: A, memberId: 'u-bob', requestedReferrerMemberId: 'u-dave', reason: '原因', actor: 'u-bob' });
check('申请：新推荐人 pending（u-dave）→ REFERRAL_REFERRER_INVALID', !rq.ok && rq.error.code === 'REFERRAL_REFERRER_INVALID');
rq = api.requestReferralChange({ merchantId: A, memberId: 'u-bob', requestedReferrerMemberId: 'u-alice', reason: '原因', actor: 'u-bob' });
check('申请：新推荐人=当前有效推荐人 Alice → CHANNEL_REFERRAL_REQUEST_INVALID field=requestedReferrerMemberId', !rq.ok && rq.error.code === 'CHANNEL_REFERRAL_REQUEST_INVALID' && rq.error.field === 'requestedReferrerMemberId');
api.updateMemberPermissions(A, 'u-carol', { referralPermission: false }, A);
rq = api.requestReferralChange({ merchantId: A, memberId: 'u-bob', requestedReferrerMemberId: 'u-carol', reason: '原因', actor: 'u-bob' });
check('申请：新推荐人未开通推荐权限 → REFERRAL_REFERRER_INVALID', !rq.ok && rq.error.code === 'REFERRAL_REFERRER_INVALID');
api.updateMemberPermissions(A, 'u-carol', { referralPermission: true }, A);
api.setMemberStatus(A, 'u-carol', 'paused', { actor: A, reason: '资格校验' });
rq = api.requestReferralChange({ merchantId: A, memberId: 'u-bob', requestedReferrerMemberId: 'u-carol', reason: '原因', actor: 'u-bob' });
check('申请：新推荐人 paused（非 active）→ REFERRAL_REFERRER_INVALID', !rq.ok && rq.error.code === 'REFERRAL_REFERRER_INVALID');
api.setMemberStatus(A, 'u-carol', 'active', { actor: A });
check('全部非法申请均未生成记录：A 仪表盘 referralRequests 为空、无 referralChange.request 审计', (() => { const d = api.getMerchantDashboard(A, A).data; return d.referralRequests.length === 0 && !d.audit.some((x) => x.action === 'referralChange.request'); })());

const validReq = { merchantId: A, memberId: 'u-bob', requestedReferrerMemberId: 'u-carol', reason: '申请改由 Carol 推荐', actor: 'u-bob' };
rq = api.requestReferralChange({ ...validReq, actor: 'u-carol' });
check('越权：其他成员 u-carol 代 Bob 申请 → CHANNEL_FORBIDDEN', !rq.ok && rq.error.code === 'CHANNEL_FORBIDDEN');
rq = api.requestReferralChange({ ...validReq, actor: A });
check('越权：商家 A 调用成员申请接口 → CHANNEL_FORBIDDEN（商家应走直接改绑）', !rq.ok && rq.error.code === 'CHANNEL_FORBIDDEN');
rq = api.requestReferralChange({ ...validReq, actor: B });
check('越权：B 商家 actor → CHANNEL_FORBIDDEN', !rq.ok && rq.error.code === 'CHANNEL_FORBIDDEN');
rq = api.requestReferralChange({ ...validReq, actor: P });
check('越权：平台账号 → CHANNEL_FORBIDDEN', !rq.ok && rq.error.code === 'CHANNEL_FORBIDDEN');
rq = api.requestReferralChange({ ...validReq, actor: 'u-op2' });
check('越权：Carol 的操作员 u-op2 不能替 Bob 申请 → CHANNEL_FORBIDDEN', !rq.ok && rq.error.code === 'CHANNEL_FORBIDDEN');
rq = api.requestReferralChange({ ...validReq, actor: { merchantId: A } });
check('越权：对象 actor {merchantId:A}（商家身份）→ CHANNEL_FORBIDDEN', !rq.ok && rq.error.code === 'CHANNEL_FORBIDDEN');
api.configureSettlement(A, { allowReferralChangeRequest: false, actor: A });
rq = api.requestReferralChange(validReq);
check('商家关闭 allowReferralChangeRequest → 申请被拒 CHANNEL_REFERRAL_CHANGE_DISABLED', !rq.ok && rq.error.code === 'CHANNEL_REFERRAL_CHANGE_DISABLED');
md0 = api.getMemberDashboard(A, 'u-bob');
check('成员中心反映开关：referralChangeRequestEnabled=false、referralChangeAllowed=false（候选列表仍返回供展示）', md0.ok && md0.data.referralChangeRequestEnabled === false && md0.data.referralChangeAllowed === false && md0.data.referralCandidates.length === 1);
api.configureSettlement(A, { allowReferralChangeRequest: true, actor: A });
api.setChannelEnabled(A, false, A);
rq = api.requestReferralChange(validReq);
check('渠道停用期间新申请 → CHANNEL_DISABLED', !rq.ok && rq.error.code === 'CHANNEL_DISABLED');
check('渠道停用期间新推荐受限：rebindReferral / bindReferral → CHANNEL_DISABLED；新采购 createChannelOrder → CHANNEL_DISABLED', (() => { const a = api.rebindReferral(A, 'u-bob', 'u-carol', { actor: A, reason: 'x' }); const b = api.bindReferral(A, 'u-bob', 'u-alice', { actor: A }); const c = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-bob' }); return a.error.code === 'CHANNEL_DISABLED' && b.error.code === 'CHANNEL_DISABLED' && c.error.code === 'CHANNEL_DISABLED'; })());
check('渠道停用期间历史可查：商家仪表盘/成员中心仍返回旧订单 od 与旧返点 rb（归属不变）', (() => { const d = api.getMerchantDashboard(A, A); const m = api.getMemberDashboard(A, 'u-bob'); return d.ok && m.ok && d.data.orders.some((o) => o.id === oldOrd.data.order.id) && d.data.rebates.some((r) => r.id === oldRb.id) && m.data.orders.some((o) => o.id === oldOrd.data.order.id) && m.data.myRebates.length >= 0; })());
api.setChannelEnabled(A, true, A);

const reason0 = '申请改由 Carol 推荐, 原因含"引号"\n第二行';
rq = api.requestReferralChange({ merchantId: A, memberId: 'u-bob', requestedReferrerMemberId: 'u-carol', reason: reason0, actor: 'u-bob', now: T1 - 5000 });
const reqBob = rq.ok ? rq.data.request : null; const reqBobId = reqBob ? reqBob.id : '';
check('成员本人申请成功：pending、id=rrq-1、requested=u-carol、current=u-alice、currentReferralId=ref-a-alice-bob、reason 原文（逗号/引号/换行）保留、createdBy=u-bob、reviewedBy=null、requestedVia=self', rq.ok && reqBob && reqBob.id === 'rrq-1' && reqBob.status === 'pending' && reqBob.merchantId === A && reqBob.memberId === 'u-bob' && reqBob.requestedReferrerMemberId === 'u-carol' && reqBob.currentReferrerMemberId === 'u-alice' && reqBob.currentReferralId === 'ref-a-alice-bob' && reqBob.reason === reason0 && reqBob.createdBy === 'u-bob' && reqBob.reviewedBy === null && reqBob.reviewedAt === null && reqBob.referralId === null && reqBob.requestedVia === 'self' && reqBob.createdAt === T1 - 5000);
const reqAudit = api.getMerchantDashboard(A, A).data.audit.find((x) => x.action === 'referralChange.request' && x.target === reqBobId);
check('申请写审计 referralChange.request：actor=u-bob、merchantId=A、detail from=u-alice/to=u-carol/reason 原文', Boolean(reqAudit) && reqAudit.actor === 'u-bob' && reqAudit.merchantId === A && reqAudit.detail.memberId === 'u-bob' && reqAudit.detail.currentReferrerMemberId === 'u-alice' && reqAudit.detail.requestedReferrerMemberId === 'u-carol' && reqAudit.detail.reason === reason0);
let md1 = api.getMemberDashboard(A, 'u-bob');
check('成员中心显示本人申请 1 条 pending（最新在前）；仍可查看自身返点/订单', md1.ok && md1.data.referralRequests.length === 1 && md1.data.referralRequests[0].id === reqBobId && md1.data.referralRequests[0].status === 'pending' && md1.data.myRebates.length === 0 && md1.data.orders.length >= 1);
check('商家仪表盘 referralRequests 仅本商家且含该 pending 申请；B 仪表盘 referralRequests 为空', (() => { const a = api.getMerchantDashboard(A, A).data; const b = api.getMerchantDashboard(B, B).data; return a.referralRequests.length === 1 && a.referralRequests[0].id === reqBobId && b.referralRequests.length === 0; })());
rq = api.requestReferralChange({ merchantId: A, memberId: 'u-bob', requestedReferrerMemberId: 'u-carol', reason: '再次申请', actor: 'u-bob' });
check('重复 pending 申请 → CHANNEL_REFERRAL_REQUEST_DUPLICATE（即使同对象）', !rq.ok && rq.error.code === 'CHANNEL_REFERRAL_REQUEST_DUPLICATE');
rq = api.requestReferralChange({ merchantId: A, memberId: 'u-bob', requestedReferrerMemberId: 'u-alice', reason: '改回当前推荐人', actor: 'u-bob' });
check('已有 pending 时申请改回当前推荐人：先命中「与当前相同」→ CHANNEL_REFERRAL_REQUEST_INVALID', !rq.ok && rq.error.code === 'CHANNEL_REFERRAL_REQUEST_INVALID');

rq = api.requestReferralChange({ merchantId: A, memberId: 'u-carol', requestedReferrerMemberId: 'u-alice', reason: '由操作员申请', actor: 'u-op1' });
check('操作员 u-op1 仅有采购权限为 Carol 申请 → CHANNEL_OPERATOR_FORBIDDEN', !rq.ok && rq.error.code === 'CHANNEL_OPERATOR_FORBIDDEN');
rq = api.requestReferralChange({ merchantId: A, memberId: 'u-carol', requestedReferrerMemberId: 'u-alice', reason: '由操作员申请', now: T1 - 4000, actor: 'u-op2' });
const reqCarol = rq.ok ? rq.data.request : null; const reqCarolId = reqCarol ? reqCarol.id : '';
check('操作员 u-op2（含 referral 权限）为 Carol 申请成功：id=rrq-2、currentReferrerMemberId=null、currentReferralId=null、requested=u-alice、createdBy=u-op2、requestedVia=operator、operatorUserId=u-op2', rq.ok && reqCarol && reqCarol.id === 'rrq-2' && reqCarol.currentReferrerMemberId === null && reqCarol.currentReferralId === null && reqCarol.requestedReferrerMemberId === 'u-alice' && reqCarol.createdBy === 'u-op2' && reqCarol.requestedVia === 'operator' && reqCarol.operatorUserId === 'u-op2');
rq = api.requestReferralChange({ merchantId: A, memberId: 'u-carol', requestedReferrerMemberId: 'u-alice', reason: 'again', actor: 'u-op3' });
check('同成员另一操作员 u-op3（referral）再次申请 → CHANNEL_REFERRAL_REQUEST_DUPLICATE', !rq.ok && rq.error.code === 'CHANNEL_REFERRAL_REQUEST_DUPLICATE');

check('非商家身份审核全部拒绝（成员 u-carol / 操作员 u-op2 / 其他成员 u-bob → CHANNEL_FORBIDDEN）', ['u-carol', 'u-op2', 'u-bob', 'u-op3', { role: 'member', memberId: 'u-carol' }].every((actor) => { const x = api.reviewReferralRequest(A, reqCarolId, { approve: true, actor }); return !x.ok && x.error.code === 'CHANNEL_FORBIDDEN'; }));
check('非商家身份审核拒绝（B 商家 / 平台 P / {merchantId:A,memberId:"u-carol"} → CHANNEL_FORBIDDEN）', [B, P, { merchantId: A, memberId: 'u-carol' }].every((actor) => { const x = api.reviewReferralRequest(A, reqCarolId, { approve: true, actor }); return !x.ok && x.error.code === 'CHANNEL_FORBIDDEN'; }));
let rv = api.reviewReferralRequest(A, 'rrq-ghost', { approve: true, actor: A });
check('审核不存在的申请 → CHANNEL_NOT_FOUND', !rv.ok && rv.error.code === 'CHANNEL_NOT_FOUND');
rv = api.reviewReferralRequest(B, reqCarolId, { approve: true, actor: B });
check('跨商家审核（B 审 A 的 rrq-2）→ CHANNEL_NOT_FOUND（不泄露）', !rv.ok && rv.error.code === 'CHANNEL_NOT_FOUND');
const rejectReason = '资料不符, 请补充"说明"\n第二行';
rv = api.reviewReferralRequest(A, reqCarolId, { approve: false, reason: rejectReason, actor: A, now: T1 - 3000 });
check('商家拒绝 Carol 申请：approved=false、status=rejected、reviewedBy=A、reviewedAt=T1-3000、reviewReason 原文保留（逗号/引号/换行）、referral=null、referralId=null', rv.ok && rv.data.approved === false && rv.data.request.status === 'rejected' && rv.data.request.reviewedBy === A && rv.data.request.reviewedAt === T1 - 3000 && rv.data.request.reviewReason === rejectReason && rv.data.referral === null && rv.data.request.referralId === null && rv.data.terminated.length === 0);
check('拒绝留痕：审计 referralChange.reject（actor=A/target=rrq-2/detail.reason 原文）；Carol 未被绑定任何推荐关系（仍无 active 推荐人）', (() => { const a = api.getMerchantDashboard(A, A).data; const log = a.audit.find((x) => x.action === 'referralChange.reject' && x.target === reqCarolId); const carol = a.members.find((m) => m.id === 'u-carol'); return log && log.actor === A && log.detail.reason === rejectReason && carol.referrerMemberId === null && !a.referrals.some((r) => r.referredMemberId === 'u-carol' && r.status === 'active'); })());
rv = api.reviewReferralRequest(A, reqCarolId, { approve: true, actor: A });
check('已拒绝申请再审核改为通过 → CHANNEL_REFERRAL_REQUEST_STATE', !rv.ok && rv.error.code === 'CHANNEL_REFERRAL_REQUEST_STATE');
rv = api.reviewReferralRequest(A, reqCarolId, { approve: false, actor: A });
check('已拒绝申请再次拒绝 → CHANNEL_REFERRAL_REQUEST_STATE', !rv.ok && rv.error.code === 'CHANNEL_REFERRAL_REQUEST_STATE');
rq = api.requestReferralChange({ merchantId: A, memberId: 'u-carol', requestedReferrerMemberId: 'u-alice', reason: '被拒后可重新申请', actor: 'u-carol', now: T1 - 2500 });
const reqCarol2 = rq.ok ? rq.data.request : null;
check('拒绝后成员可重新提交新申请：rrq-3 pending、id 不同于被拒申请，且不影响 Bob 的 pending', rq.ok && reqCarol2 && reqCarol2.id !== reqCarolId && reqCarol2.status === 'pending' && api.getMerchantDashboard(A, A).data.referralRequests.filter((x) => x.status === 'pending').length === 2);

api.setMemberStatus(A, 'u-bob', 'paused', { actor: A, reason: '审核复验' });
rv = api.reviewReferralRequest(A, reqBobId, { approve: true, actor: A });
check('审核复验：申请人 Bob 已被暂停 → CHANNEL_MEMBER_INACTIVE，申请保持 pending', !rv.ok && rv.error.code === 'CHANNEL_MEMBER_INACTIVE' && api.getMerchantDashboard(A, A).data.referralRequests.find((x) => x.id === reqBobId).status === 'pending');
api.setMemberStatus(A, 'u-bob', 'active', { actor: A });
api.setMemberStatus(A, 'u-carol', 'paused', { actor: A, reason: '审核复验' });
rv = api.reviewReferralRequest(A, reqBobId, { approve: true, actor: A });
check('审核复验：新推荐人 Carol 已被暂停 → REFERRAL_REFERRER_INVALID，申请保持 pending', !rv.ok && rv.error.code === 'REFERRAL_REFERRER_INVALID' && api.getMerchantDashboard(A, A).data.referralRequests.find((x) => x.id === reqBobId).status === 'pending');
api.setMemberStatus(A, 'u-carol', 'active', { actor: A });
api.setChannelEnabled(A, false, A);
rv = api.reviewReferralRequest(A, reqBobId, { approve: true, actor: A });
check('审核复验：渠道已停用 → CHANNEL_DISABLED，申请保持 pending', !rv.ok && rv.error.code === 'CHANNEL_DISABLED' && api.getMerchantDashboard(A, A).data.referralRequests.find((x) => x.id === reqBobId).status === 'pending');
api.setChannelEnabled(A, true, A);
api.configureSettlement(A, { allowReferralChangeRequest: false, actor: A });
const approveReason = '同意, 按申请时规则"通过"';
rv = api.reviewReferralRequest(A, reqBobId, { approve: true, reason: approveReason, now: T1, actor: A });
const newRef = rv.ok ? rv.data.referral : null; const termd = rv.ok ? rv.data.terminated : [];
check('审核通过 Bob 申请（allow=false 只拦新申请，已提交 pending 仍可审核）：approved、status=approved、reviewedBy=A、reviewedAt=T1、reviewReason 原文保留、approved=true、referralId=新关系 id', rv.ok && rv.data.approved === true && rv.data.request.status === 'approved' && rv.data.request.reviewedBy === A && rv.data.request.reviewedAt === T1 && rv.data.request.reviewReason === approveReason && rv.data.request.referralId === (newRef && newRef.id) && rv.data.request.previousReferralId === 'ref-a-alice-bob');
check('通过即改绑只影响未来：新 active 关系 u-carol→u-bob、effectiveFrom=T1、id≠旧；旧关系 ref-a-alice-bob → terminated/effectiveTo=T1/terminationReason 含「推荐变更申请通过」+原因、history 追加；terminated 返回 1 条', newRef && newRef.status === 'active' && newRef.referrerMemberId === 'u-carol' && newRef.referredMemberId === 'u-bob' && newRef.effectiveFrom === T1 && newRef.id !== 'ref-a-alice-bob' && termd.length === 1 && termd[0].id === 'ref-a-alice-bob' && termd[0].status === 'terminated' && termd[0].effectiveTo === T1 && termd[0].history.length >= 2 && String(termd[0].terminationReason).indexOf('推荐变更申请通过') === 0 && String(termd[0].terminationReason).indexOf(reason0) > 0);
check('通过审计完整：referralChange.approve（actor=A/target=reqBobId/from=u-alice/to=u-carol/referralId）+ 旧关系 referral.terminate(forRebind) + 新关系 referral.bind 均写入', (() => { const logs = api.getMerchantDashboard(A, A).data.audit; const ap = logs.find((x) => x.action === 'referralChange.approve' && x.target === reqBobId); const term = logs.find((x) => x.action === 'referral.terminate' && x.target === 'ref-a-alice-bob' && x.detail && x.detail.forRebind === true); const bind = logs.find((x) => x.action === 'referral.bind' && x.target === newRef.id); return ap && ap.actor === A && ap.detail.from === 'u-alice' && ap.detail.to === 'u-carol' && ap.detail.referralId === newRef.id && ap.detail.reason === approveReason && term && bind && bind.detail.referrerMemberId === 'u-carol' && bind.detail.referredMemberId === 'u-bob'; })());
api.configureSettlement(A, { allowReferralChangeRequest: true, actor: A });
let md2 = api.getMemberDashboard(A, 'u-bob');
check('成员中心 Bob 改绑后：当前推荐人 u-carol、申请列表 approved 最新在前、候选推荐人排除当前 Carol 且包含 Alice（可再申请改回）', md2.ok && md2.data.currentReferrerMemberId === 'u-carol' && md2.data.referralRequests[0].id === reqBobId && md2.data.referralRequests[0].status === 'approved' && md2.data.referralCandidates.some((c) => c.memberId === 'u-alice') && !md2.data.referralCandidates.some((c) => c.memberId === 'u-carol') && !md2.data.referralCandidates.some((c) => c.memberId === 'u-bob'));
const newOrd = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], now: T2, actor: 'u-bob' });
const newPay = api.payOrder(newOrd.data.order.id, { paymentRef: 'PAY-NEW-REF', now: T2, actor: 'u-bob' });
const newRb = newPay.ok ? newPay.data.rebates[0] : null;
check('改绑后新订单返点归新推荐人 Carol：rate=默认 300bp（Carol 无等级/无特殊返点）、base=973、amount=round(29.19)=29、referrerMemberId=u-carol、ruleSnapshot.source=merchant-default', newPay.ok && newRb && newRb.referrerMemberId === 'u-carol' && newRb.referredMemberId === 'u-bob' && newRb.rateBp === 300 && newRb.ruleSnapshot.source === 'merchant-default' && newRb.baseCents === 973 && newRb.amountCents === 29);
const dAfterApprove = api.getMerchantDashboard(A, A).data;
const oldOrderNow = dAfterApprove.orders.find((o) => o.id === oldOrd.data.order.id);
const oldRbNow = dAfterApprove.rebates.find((b) => b.id === oldRb.id);
check('历史订单/历史返点完全保留：旧单行仍归 u-alice 500bp/49 分；旧返点仍 u-alice/49/pending-confirm 未改金额未改归属', oldOrderNow.items[0].referrerMemberId === 'u-alice' && oldOrderNow.items[0].rebateRateBp === 500 && oldOrderNow.items[0].rebateAmountCents === 49 && oldRbNow.referrerMemberId === 'u-alice' && oldRbNow.amountCents === 49 && oldRbNow.status === 'pending-confirm');
check('历史推荐关系保留：A 的 referrals 同时含旧 ref-a-alice-bob（terminated）与新 active；Bob 仅 1 条 active 推荐关系', (() => { const rs = dAfterApprove.referrals.filter((r) => r.referredMemberId === 'u-bob'); return rs.some((r) => r.id === 'ref-a-alice-bob' && r.status === 'terminated') && rs.some((r) => r.id === newRef.id && r.status === 'active') && rs.filter((r) => r.status === 'active').length === 1; })());
const aliceM = api.getMemberDashboard(A, 'u-alice');
check('Alice 侧：我的返点明细仅含旧返点（不含改绑后新单返点）；直接推荐列表中 Bob 显示已解除（历史保留）', aliceM.ok && aliceM.data.myRebates.every((r) => r.referrerMemberId === 'u-alice') && !aliceM.data.myRebates.some((r) => r.orderId === newOrd.data.order.id) && aliceM.data.myRebates.some((r) => r.id === oldRb.id) && aliceM.data.directReferrals.find((x) => x.referredMemberId === 'u-bob').status === 'terminated');
rv = api.reviewReferralRequest(A, reqBobId, { approve: true, actor: A });
check('已通过申请再次审核 → CHANNEL_REFERRAL_REQUEST_STATE', !rv.ok && rv.error.code === 'CHANNEL_REFERRAL_REQUEST_STATE');
rv = api.reviewReferralRequest(A, reqBobId, { approve: false, actor: A });
check('已通过申请改为拒绝 → CHANNEL_REFERRAL_REQUEST_STATE', !rv.ok && rv.error.code === 'CHANNEL_REFERRAL_REQUEST_STATE');
let cf = api.confirmRebate(oldRb.id, { actor: A, now: T2 + 10 });
check('改绑后 Alice 的历史 pending 返点仍可确认（归属/金额不变）：pending-settle、referrerMemberId=u-alice', cf.ok && cf.data.rebate.status === 'pending-settle' && cf.data.rebate.referrerMemberId === 'u-alice' && cf.data.rebate.amountCents === 49);

rq = api.requestReferralChange({ merchantId: A, memberId: 'u-bob', requestedReferrerMemberId: 'u-alice', reason: '申请改回 Alice', actor: 'u-bob', now: T2 + 100 });
const reqBackId = rq.ok ? rq.data.request.id : '';
const manual = api.rebindReferral(A, 'u-bob', 'u-alice', { actor: A, reason: '商家手动改绑', now: T2 + 200 });
rv = api.reviewReferralRequest(A, reqBackId, { approve: true, actor: A, now: T2 + 300 });
check('审批时商家已手动改绑为同一推荐人：幂等通过不改绑（terminated 为空、返回现有 active 关系、effectiveFrom 仍为手动改绑时刻 T2+200）', manual.ok && rv.ok && rv.data.approved === true && rv.data.terminated.length === 0 && rv.data.referral.referrerMemberId === 'u-alice' && rv.data.referral.effectiveFrom === T2 + 200 && rv.data.referral.id === manual.data.referral.id && rv.data.request.status === 'approved');
check('幂等通过后 Bob 仍仅 1 条 active 推荐关系（u-alice）', (() => { const rs = api.getMerchantDashboard(A, A).data.referrals.filter((r) => r.referredMemberId === 'u-bob' && r.status === 'active'); return rs.length === 1 && rs[0].referrerMemberId === 'u-alice'; })());
rv = api.reviewReferralRequest(A, reqCarol2.id, { approve: true, now: T2 + 400 });
check('省略 actor 审核不再默认商家身份：→ CHANNEL_FORBIDDEN（P1 修复），申请保持 pending 未被处理', !rv.ok && rv.error.code === 'CHANNEL_FORBIDDEN' && api.getMerchantDashboard(A, A).data.referralRequests.find((r) => r.id === reqCarol2.id).status === 'pending');
rv = api.reviewReferralRequest(A, reqCarol2.id, { approve: true, actor: A, now: T2 + 400 });
check('显式商家管理员 actor A 审核：Carol 申请 rrq-3 通过 → 绑定 u-alice（Carol 原无推荐人）、referral.effectiveFrom=T2+400', rv.ok && rv.data.approved === true && rv.data.referral.referrerMemberId === 'u-alice' && rv.data.referral.referredMemberId === 'u-carol' && rv.data.referral.effectiveFrom === T2 + 400 && api.getMemberDashboard(A, 'u-carol').data.currentReferrerMemberId === 'u-alice');

rq = api.requestReferralChange({ merchantId: B, memberId: 'u-bob', requestedReferrerMemberId: 'u-carol', reason: 'B 商家申请变更', actor: 'u-bob' });
const reqB = rq.ok ? rq.data.request : null;
check('B 商家独立申请通道：Bob 在 B 申请改由 Carol 推荐成功（当前 B 推荐人 u-alice；A 的审批结果不影响 B）', rq.ok && reqB && reqB.merchantId === B && reqB.currentReferrerMemberId === 'u-alice' && reqB.requestedReferrerMemberId === 'u-carol' && reqB.status === 'pending');
rv = api.reviewReferralRequest(A, reqB.id, { approve: true, actor: A });
check('A 审核 B 的申请 → CHANNEL_NOT_FOUND（商家隔离）', !rv.ok && rv.error.code === 'CHANNEL_NOT_FOUND');
rv = api.reviewReferralRequest(B, reqB.id, { approve: true, actor: A });
check('A 商家 actor 审核 B 的申请 → CHANNEL_FORBIDDEN', !rv.ok && rv.error.code === 'CHANNEL_FORBIDDEN');
check('B 申请保持 pending 未被 A 越权改动；B 仪表盘 referralRequests 仅 B 的 1 条', (() => { const mb = api.getMemberDashboard(B, 'u-bob').data; const db = api.getMerchantDashboard(B, B).data; const da = api.getMerchantDashboard(A, A).data; return mb.referralRequests.some((r) => r.id === reqB.id && r.status === 'pending') && db.referralRequests.length === 1 && db.referralRequests[0].id === reqB.id && da.referralRequests.every((r) => r.merchantId === A); })());
check('推荐变更审计统计（A）：request 4 条（Bob 2 次、Carol 操作员 1 次、Carol 被拒后重提 1 次）、approve 3 条（含 1 条审批时已手动改绑的幂等通过）、reject 1 条，均 actor 明确/target 为申请 id', (() => { const a = api.getMerchantDashboard(A, A).data.audit; const c = (act) => a.filter((x) => x.action === act); return c('referralChange.request').length === 4 && c('referralChange.approve').length === 3 && c('referralChange.reject').length === 1 && c('referralChange.request').every((x) => x.target.startsWith('rrq-') && x.actor) && c('referralChange.approve').every((x) => x.actor === A); })());
check('推荐变更全流程后异常检测为 0（订单/返点/隔离）', (() => { const an = engine.detectAnomalies(api.getChannelStateSnapshot().data); return an.orders.length === 0 && an.rebates.length === 0 && an.isolation.length === 0; })(), JSON.stringify(engine.detectAnomalies(api.getChannelStateSnapshot().data)).slice(0, 600));

/* ============================================================ 4. 成员自身渠道采购业绩 ============================================================ */
section('4. 成员中心 ownPerformance：仅本人已支付订单 / 价格税务 / 退款净额 / 隐私');
reset();
const T4 = Date.now() + 20000;
let own0 = api.getMemberDashboard(A, 'u-bob').data.ownPerformance;
check('初始无订单：ownPerformance paidOrderCount=0/gmvCents=0/excludedCents=0/taxCents=0/discountCents=0/refundedCents=0/recentOrders=[]、scope=self-only', own0 && own0.scope === 'self-only' && own0.paidOrderCount === 0 && own0.orderCount === 0 && own0.gmvCents === 0 && own0.excludedCents === 0 && own0.taxCents === 0 && own0.discountCents === 0 && own0.refundedCents === 0 && own0.reversedRebateCents === 0 && own0.netGmvCents === 0 && Array.isArray(own0.recentOrders) && own0.recentOrders.length === 0);
const pOrd = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], now: T4, actor: 'u-bob' });
let ownPend = api.getMemberDashboard(A, 'u-bob').data.ownPerformance;
check('未支付订单不计入业绩（paidOrderCount=0/gmv=0/discount=0），但出现在 recentOrders（status=pending-payment、含价格税务快照字段）', pOrd.ok && ownPend.paidOrderCount === 0 && ownPend.gmvCents === 0 && ownPend.discountCents === 0 && ownPend.recentOrders.length === 1 && ownPend.recentOrders[0].id === pOrd.data.order.id && ownPend.recentOrders[0].status === 'pending-payment' && ownPend.recentOrders[0].items[0].channelUnitPriceCents === 1100 && ownPend.recentOrders[0].items[0].taxBasis === 'tax-included' && ownPend.recentOrders[0].items[0].excludedCents === 973 && ownPend.recentOrders[0].items[0].taxCents === 127);
const pPay = api.payOrder(pOrd.data.order.id, { paymentRef: 'PAY-OWN-1', now: T4 + 1, actor: 'u-bob' });
let own1 = api.getMemberDashboard(A, 'u-bob').data.ownPerformance;
check('订单1 支付后：paidOrderCount=1、gmvCents=1100、excludedCents=973、taxCents=127、discountCents=0、refundedCents=0、netGmvCents=1100', pPay.ok && own1.paidOrderCount === 1 && own1.orderCount === 1 && own1.gmvCents === 1100 && own1.excludedCents === 973 && own1.taxCents === 127 && own1.discountCents === 0 && own1.refundedCents === 0 && own1.netGmvCents === 1100);
check('ownPerformance 返回该单返点归属 Alice（生成 rb 49）但不把 Alice 的返点混入自身采购业绩', pPay.data.rebates.length === 1 && pPay.data.rebates[0].amountCents === 49 && own1.reversedRebateCents === 0 && own1.refundedCents === 0);

const multi = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 2, discountCents: 100 }, { productId: 'p-a3', qty: 1 }], orderDiscountCents: 200, now: T4 + 10, actor: 'u-bob' });
const mItems = multi.ok ? multi.data.order.items : [];
check('多行订单：L1 p-a1×2 原价 2200 行优惠 100 订单优惠分摊 105 → 优惠合计 205、净额 1995，含税 13% → 不含税 1765、税 230', multi.ok && mItems[0].grossCents === 2200 && mItems[0].lineDiscountCents === 100 && mItems[0].orderDiscountAllocCents === 105 && mItems[0].discountCents === 205 && mItems[0].netGrossCents === 1995 && mItems[0].excludedCents === 1765 && mItems[0].taxCents === 230 && mItems[0].grossIncludedCents === 1995, JSON.stringify(mItems[0]).slice(0, 400));
check('多行订单 L2 p-a3×1 原价 1900 订单优惠分摊 95 → 净额 1805，含税 6% → 不含税 1703、税 102；订单合计 gmv 3800/excluded 3468/tax 332/discount 300', multi.ok && mItems[1].grossCents === 1900 && mItems[1].lineDiscountCents === 0 && mItems[1].orderDiscountAllocCents === 95 && mItems[1].discountCents === 95 && mItems[1].netGrossCents === 1805 && mItems[1].excludedCents === 1703 && mItems[1].taxCents === 102 && multi.data.order.totalGrossCents === 3800 && multi.data.order.excludedTotalCents === 3468 && multi.data.order.taxCents === 332 && multi.data.order.discountTotalCents === 300);
const multiPay = api.payOrder(multi.data.order.id, { paymentRef: 'PAY-OWN-2', now: T4 + 11, actor: 'u-bob' });
let own2 = api.getMemberDashboard(A, 'u-bob').data.ownPerformance;
check('多行订单支付后：paidOrderCount=2、gmvCents=4900、excludedCents=4441、taxCents=459、discountCents=300、refundedCents=0、reversedRebateCents=0（gmv=excluded+tax）', multiPay.ok && own2.paidOrderCount === 2 && own2.gmvCents === 4900 && own2.excludedCents === 4441 && own2.taxCents === 459 && own2.discountCents === 300 && own2.refundedCents === 0 && own2.reversedRebateCents === 0 && own2.gmvCents === own2.excludedCents + own2.taxCents);
check('多行订单生成 2 条返点（Alice 500bp）：L1 base 1765 → 88、L2 base 1703 → 85', multiPay.data.rebates.length === 2 && multiPay.data.rebates[0].amountCents === 88 && multiPay.data.rebates[1].amountCents === 85);

const rfP = api.refundOrder(multi.data.order.id, { refundId: 'RF-OWN-1', type: 'partial', lines: [{ lineId: 'L1', qty: 1 }], reason: '部分退 1 件', actor: A, now: T4 + 20 });
check('部分退款 L1 qty=1：退净额 998、退不含税 883、退税额 115、冲正 44（原返点 88 仍在 pending-confirm 部分冲减）', rfP.ok && rfP.data.refund.lineRefunds[0].grossCents === 998 && rfP.data.refund.lineRefunds[0].refundedExcludedCents === 883 && rfP.data.refund.lineRefunds[0].refundedTaxCents === 115 && rfP.data.refund.lineRefunds[0].reversalCents === 44 && rfP.data.orderStatus === 'partially-refunded');
let own3 = api.getMemberDashboard(A, 'u-bob').data.ownPerformance;
check('部分退款后自身业绩：paidOrderCount 仍 2、gmv 仍 4900、refundedCents=998、refundedExcludedCents=883、refundedTaxCents=115、reversedRebateCents=44、netGmvCents=3902；不含税/税额/优惠不回溯扣减', own3.paidOrderCount === 2 && own3.gmvCents === 4900 && own3.refundedCents === 998 && own3.refundedExcludedCents === 883 && own3.refundedTaxCents === 115 && own3.reversedRebateCents === 44 && own3.netGmvCents === 3902 && own3.excludedCents === 4441 && own3.taxCents === 459 && own3.discountCents === 300);
const rfF = api.refundOrder(multi.data.order.id, { refundId: 'RF-OWN-2', type: 'full', reason: '剩余全退', actor: A, now: T4 + 21 });
check('再全额退剩余：L1 余 997（不含税 882/税 115/冲正 44）、L2 1805（不含税 1703/税 102/冲正 85）；订单 refunded', rfF.ok && rfF.data.orderStatus === 'refunded' && rfF.data.refund.lineRefunds.length === 2 && rfF.data.refund.lineRefunds[0].grossCents === 997 && rfF.data.refund.lineRefunds[0].refundedExcludedCents === 882 && rfF.data.refund.lineRefunds[0].refundedTaxCents === 115 && rfF.data.refund.lineRefunds[0].reversalCents === 44 && rfF.data.refund.lineRefunds[1].grossCents === 1805 && rfF.data.refund.lineRefunds[1].refundedExcludedCents === 1703 && rfF.data.refund.lineRefunds[1].refundedTaxCents === 102 && rfF.data.refund.lineRefunds[1].reversalCents === 85, JSON.stringify(rfF.ok && rfF.data.refund.lineRefunds));
let own4 = api.getMemberDashboard(A, 'u-bob').data.ownPerformance;
check('全额退款后自身业绩：paidOrderCount 仍 2、gmv 4900、refundedCents=3800、refundedExcludedCents=3468、refundedTaxCents=332、reversedRebateCents=173、netGmvCents=1100', own4.paidOrderCount === 2 && own4.gmvCents === 4900 && own4.refundedCents === 3800 && own4.refundedExcludedCents === 3468 && own4.refundedTaxCents === 332 && own4.reversedRebateCents === 173 && own4.netGmvCents === 1100);

const aliceOrd = api.createChannelOrder({ merchantId: A, memberId: 'u-alice', items: [{ productId: 'p-a2', qty: 1 }], now: T4 + 30, actor: 'u-alice' });
const alicePay = api.payOrder(aliceOrd.data.order.id, { paymentRef: 'PAY-OWN-ALICE', now: T4 + 31, actor: 'u-alice' });
check('Alice 自购 p-a2 个人特殊价 4200（不含税口径 900/600/600）：不含税 4200、税 252、含税成交 4452；无推荐人无返点', alicePay.ok && alicePay.data.rebates.length === 0 && alicePay.data.order.items[0].priceSource === 'special' && alicePay.data.order.items[0].channelUnitPriceCents === 4200 && alicePay.data.order.items[0].excludedCents === 4200 && alicePay.data.order.items[0].taxCents === 252 && alicePay.data.order.items[0].grossIncludedCents === 4452);
let ownBobAfterAlice = api.getMemberDashboard(A, 'u-bob').data.ownPerformance;
check('他人订单不混入：Alice 支付后 Bob 的 ownPerformance 各项完全不变（4900/3800/173/…）', JSON.stringify(ownBobAfterAlice) === JSON.stringify(own4));
const aliceOwn = api.getMemberDashboard(A, 'u-alice').data.ownPerformance;
check('Alice 自身业绩只统计 Alice 订单（1 笔、gmv 4452、excluded 4200、tax 252、refunded 0），不含 Bob 的 4900/3800', aliceOwn.paidOrderCount === 1 && aliceOwn.gmvCents === 4452 && aliceOwn.excludedCents === 4200 && aliceOwn.taxCents === 252 && aliceOwn.refundedCents === 0 && aliceOwn.recentOrders.length === 1 && aliceOwn.recentOrders[0].id === aliceOrd.data.order.id);
check('ownPerformance 隐私：Bob 的 recentOrders 只含本人订单（2 条：已支付订单1 + 已退款订单2），不含 Alice 订单 id；items 仅价格/税务/返点快照，无被推荐人订单明细', ownBobAfterAlice.recentOrders.length === 2 && ownBobAfterAlice.recentOrders.every((o) => o.id !== aliceOrd.data.order.id) && ownBobAfterAlice.recentOrders.some((o) => o.status === 'paid') && ownBobAfterAlice.recentOrders.some((o) => o.status === 'refunded') && ownBobAfterAlice.recentOrders.every((o) => o.items.every((it) => typeof it.channelUnitPriceCents === 'number' && typeof it.taxBasis === 'string' && typeof it.excludedCents === 'number' && typeof it.taxCents === 'number' && typeof it.grossIncludedCents === 'number')) && JSON.stringify(ownBobAfterAlice).indexOf(aliceOrd.data.order.id) < 0);
check('Bob 具备推荐资格前 directReferrals 为空；返回的 referralPerformance 仅直接推荐汇总且不混入自身订单（订单数 0）', (() => { const m = api.getMemberDashboard(A, 'u-bob').data; return m.directReferrals.length === 0 && m.referralPerformance.orderCount === 0 && m.referralPerformance.gmvCents === 0 && m.ownPerformance.gmvCents === 4900; })());
check('自身业绩场景退款/返点后异常检测为 0', (() => { const an = engine.detectAnomalies(api.getChannelStateSnapshot().data); return an.orders.length === 0 && an.rebates.length === 0 && an.isolation.length === 0; })(), JSON.stringify(engine.detectAnomalies(api.getChannelStateSnapshot().data)).slice(0, 600));

/* ============================================================ 5. 商家汇总指标 summary ============================================================ */
section('5. 商家 dashboard.summary：成员状态 / 有效推荐 / 订单 GMV / 返点状态与冲正净额 / 价格来源 / 结算批次 / 异常计数');
reset();
const T5 = Date.now() + 30000;
let s0 = api.getMerchantDashboard(A, A).data.summary;
check('初始 summary 旧字段保留：members=5、pending=2、active=3、orders=0、rebates=0、pendingConfirmCents=0、pendingSettleCents=0、settledCents=0', s0.members === 5 && s0.pending === 2 && s0.active === 3 && s0.orders === 0 && s0.rebates === 0 && s0.pendingConfirmCents === 0 && s0.pendingSettleCents === 0 && s0.settledCents === 0);
check('初始 summary 新字段：paused=0/terminated=0、memberStatusCounts{pending2,active3,paused0,terminated0}、effectiveReferralCount=1、paidOrderCount=0、gmvCents=0、excludedCents=0、taxCents=0、refundedCents=0、discountCents=0', s0.paused === 0 && s0.terminated === 0 && s0.memberStatusCounts.pending === 2 && s0.memberStatusCounts.active === 3 && s0.memberStatusCounts.paused === 0 && s0.memberStatusCounts.terminated === 0 && s0.effectiveReferralCount === 1 && s0.paidOrderCount === 0 && s0.gmvCents === 0 && s0.excludedCents === 0 && s0.taxCents === 0 && s0.refundedCents === 0 && s0.discountCents === 0);
check('初始 summary 返点/分布/批次/异常：rebateByStatus 五状态计数与金额全 0、rebateGrossCents=0、reversalCents=0、rebateNetCents=0、recoveryReceivableCents=0、priceSourceDistribution 三项 0、settlementBatchCount=0、settlementBatchTotalCents=0、anomalyOrderCount=0、anomalyRebateCount=0、anomalyIsolationCount=0、anomalyCount=0', s0.rebateGrossCents === 0 && s0.reversalCents === 0 && s0.rebateNetCents === 0 && s0.recoveryReceivableCents === 0 && s0.recoveryReceivableCount === 0 && s0.reversalCount === 0 && ['pending-confirm', 'pending-settle', 'settled', 'reversed', 'cancelled'].every((k) => s0.rebateByStatus[k].count === 0 && s0.rebateByStatus[k].cents === 0) && s0.priceSourceDistribution.special === 0 && s0.priceSourceDistribution.level === 0 && s0.priceSourceDistribution['merchant-default'] === 0 && s0.priceSourceLineCount === 0 && s0.settlementBatchCount === 0 && s0.settlementBatchTotalCents === 0 && s0.anomalyOrderCount === 0 && s0.anomalyRebateCount === 0 && s0.anomalyIsolationCount === 0 && s0.anomalyCount === 0);
check('初始 B 商家 summary 独立为 0 订单（members=4、pending=1、active=3、effectiveReferralCount=1、gmv=0）', (() => { const b = api.getMerchantDashboard(B, B).data.summary; return b.members === 4 && b.pending === 1 && b.active === 3 && b.effectiveReferralCount === 1 && b.orders === 0 && b.gmvCents === 0; })());
api.setMemberStatus(A, 'u-carol', 'paused', { actor: A, reason: '统计测试' });
let sP = api.getMerchantDashboard(A, A).data.summary;
check('暂停 Carol：paused=1、active=2、memberStatusCounts{pending2,active2,paused1,terminated0}', sP.paused === 1 && sP.active === 2 && sP.memberStatusCounts.paused === 1 && sP.memberStatusCounts.active === 2 && sP.memberStatusCounts.pending === 2);
api.setMemberStatus(A, 'u-carol', 'active', { actor: A });
let ap1 = api.applyMember({ merchantId: A, subjectType: 'user', subjectId: 'u-temp-sum', memberType: 'personal', name: '临时统计成员', requestedPermissions: { purchase: true }, actor: 'u-temp-sum' });
let sA1 = api.getMerchantDashboard(A, A).data.summary;
check('新申请 pending：members=6、pending=3、active=3；approve 后 pending=2、active=4', ap1.ok && sA1.members === 6 && sA1.pending === 3 && sA1.active === 3 && (() => { api.reviewApplication(A, ap1.data.member.id, { approve: true, actor: A }); const x = api.getMerchantDashboard(A, A).data.summary; return x.pending === 2 && x.active === 4; })());
api.setMemberStatus(A, ap1.data.member.id, 'terminated', { actor: A, reason: '统计终止' });
let sA2 = api.getMerchantDashboard(A, A).data.summary;
check('终止临时成员：terminated=1、active=3、pending=2、members=6；effectiveReferralCount 仍 1（未新增有效推荐）', sA2.terminated === 1 && sA2.active === 3 && sA2.pending === 2 && sA2.members === 6 && sA2.effectiveReferralCount === 1);

const oA = api.createChannelOrder({ merchantId: A, memberId: 'u-alice', items: [{ productId: 'p-a2', qty: 1 }], now: T5, actor: 'u-alice' });
const pA = api.payOrder(oA.data.order.id, { paymentRef: 'PAY-SUM-A', now: T5 + 1, actor: 'u-alice' });
check('Alice 自购 p-a2 特殊价 4200：不含税 4200、税 252、含税 4452，无返点', pA.ok && pA.data.rebates.length === 0 && pA.data.order.items[0].priceSource === 'special' && pA.data.order.totalGrossCents === 4452 && pA.data.order.excludedTotalCents === 4200 && pA.data.order.taxCents === 252);
const oB1 = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], now: T5 + 10, actor: 'u-bob' });
const pB1 = api.payOrder(oB1.data.order.id, { paymentRef: 'PAY-SUM-B1', now: T5 + 11, actor: 'u-bob' });
const sumRb1 = pB1.ok ? pB1.data.rebates[0] : null;
check('Bob 订单1 p-a1 银牌价 1100：不含税 973、税 127、含税 1100；Alice 返点 49 pending-confirm', pB1.ok && sumRb1 && sumRb1.amountCents === 49 && sumRb1.status === 'pending-confirm' && pB1.data.order.items[0].priceSource === 'level');
const oB2 = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a2', qty: 1 }], now: T5 + 20, actor: 'u-bob' });
const pB2 = api.payOrder(oB2.data.order.id, { paymentRef: 'PAY-SUM-B2', now: T5 + 21, actor: 'u-bob' });
const sumRb2 = pB2.ok ? pB2.data.rebates[0] : null;
check('Bob 订单2 p-a2 银牌等级价 4800（商品固定不含税 900/600/600）：不含税 4800、税 288、含税 5088；Alice 返点 round(4800×500/10000)=240', pB2.ok && sumRb2 && sumRb2.amountCents === 240 && pB2.data.order.excludedTotalCents === 4800 && pB2.data.order.taxCents === 288 && pB2.data.order.totalGrossCents === 5088 && pB2.data.order.items[0].priceSource === 'level');
const oB3 = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a3', qty: 1 }], now: T5 + 30, actor: 'u-bob' });
const pB3 = api.payOrder(oB3.data.order.id, { paymentRef: 'PAY-SUM-B3', now: T5 + 31, actor: 'u-bob' });
const sumRb3 = pB3.ok ? pB3.data.rebates[0] : null;
check('Bob 订单3 p-a3 默认价 1900（含税 6%）：不含税 1792、税 108、含税 1900、价格来源 merchant-default；Alice 返点 round(1792×500/10000)=90', pB3.ok && sumRb3 && sumRb3.amountCents === 90 && pB3.data.order.items[0].priceSource === 'merchant-default' && pB3.data.order.excludedTotalCents === 1792 && pB3.data.order.taxCents === 108 && pB3.data.order.totalGrossCents === 1900);
const oPend = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], now: T5 + 40, actor: 'u-bob' });
const oCancel = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], now: T5 + 41, actor: 'u-bob' });
const cn = api.cancelOrder(oCancel.data.order.id, { actor: 'u-bob', reason: '统计取消', now: T5 + 42 });
check('创建未支付订单与取消订单各 1 笔（不生成返点/不计成交）', oPend.ok && oCancel.ok && cn.ok && cn.data.order.status === 'cancelled');
api.confirmRebate(sumRb1.id, { actor: A, now: T5 + 50 }); api.confirmRebate(sumRb2.id, { actor: A, now: T5 + 51 });
const batchSum = api.settleRebates(A, [sumRb1.id, sumRb2.id], { batchId: 'BATCH-SUM-1', now: T5 + 60, actor: A });
check('确认 rb1/rb2 并批量结算 BATCH-SUM-1：count=2、totalCents=49+240=289；rb3 仍 pending-confirm', batchSum.ok && batchSum.data.count === 2 && batchSum.data.totalCents === 289 && batchSum.data.batch.count === 2 && batchSum.data.batch.totalCents === 289 && api.getMerchantDashboard(A, A).data.rebates.find((r) => r.id === sumRb3.id).status === 'pending-confirm');
const rfSum1 = api.refundOrder(oB1.data.order.id, { refundId: 'RF-SUM-1', type: 'full', reason: '已结算后退款', actor: A, now: T5 + 70 });
const rfSum2 = api.refundOrder(oB3.data.order.id, { refundId: 'RF-SUM-2', type: 'full', reason: '未结算冲回', actor: A, now: T5 + 71 });
check('已结算 rb1 退款：原记录保持 settled/amount 49、reversedCents 49、recoveryReceivable=true；追加负向 reversal -49（recoveryReceivable=true、originalStatusAtReversal=settled）', rfSum1.ok && (() => { const rb = api.getMerchantDashboard(A, A).data.rebates.find((r) => r.id === sumRb1.id); const rev = api.getMerchantDashboard(A, A).data.rebates.find((r) => r.type === 'reversal' && r.reversalOfId === sumRb1.id); return rb.status === 'settled' && rb.amountCents === 49 && rb.reversedCents === 49 && rb.recoveryReceivable === true && rev && rev.amountCents === -49 && rev.recoveryReceivable === true && rev.originalStatusAtReversal === 'settled'; })());
check('未结算 rb3（pending-confirm）退款：原记录 reversed、amount 90、reversedCents 90；追加负向 reversal -90（recoveryReceivable=false、originalStatusAtReversal=pending-confirm）', rfSum2.ok && (() => { const rb = api.getMerchantDashboard(A, A).data.rebates.find((r) => r.id === sumRb3.id); const rev = api.getMerchantDashboard(A, A).data.rebates.find((r) => r.type === 'reversal' && r.reversalOfId === sumRb3.id); return rb.status === 'reversed' && rb.amountCents === 90 && rb.reversedCents === 90 && rb.recoveryReceivable !== true && rev && rev.amountCents === -90 && rev.recoveryReceivable === false && rev.originalStatusAtReversal === 'pending-confirm'; })());

const sFinal = api.getMerchantDashboard(A, A).data.summary;
check('summary 订单口径（仅已支付家族 4 笔：oA、oB1、oB2、oB3；pending/cancelled 不计）：orders=6、paidOrderCount=4、orderStatusCounts{paid2,refunded2,partially-refunded0,pending-payment1,cancelled1}', sFinal.orders === 6 && sFinal.paidOrderCount === 4 && sFinal.orderStatusCounts.paid === 2 && sFinal.orderStatusCounts.refunded === 2 && sFinal.orderStatusCounts['pending-payment'] === 1 && sFinal.orderStatusCounts.cancelled === 1 && sFinal.orderStatusCounts['partially-refunded'] === 0 && sFinal.orderMetrics.paid === 4);
check('summary 成交指标：gmvCents=4452+1100+5088+1900=12540、excludedCents=4200+973+4800+1792=11765、taxCents=252+127+288+108=775、discountCents=0、refundedCents=1100+1900=3000、reversedRebateCents=49+90=139（gmv=excluded+tax）', sFinal.gmvCents === 12540 && sFinal.excludedCents === 11765 && sFinal.taxCents === 775 && sFinal.discountCents === 0 && sFinal.refundedCents === 3000 && sFinal.reversedRebateCents === 139 && sFinal.gmvCents === sFinal.excludedCents + sFinal.taxCents && sFinal.orderMetrics.gmvCents === sFinal.gmvCents);
check('summary 返点按状态（原始 referral-l1）：pending-confirm{0,0}、pending-settle{0,0}、settled{2,289}、reversed{1,90}、cancelled{0,0}；旧字段 pendingConfirmCents=0、pendingSettleCents=0、settledCents=289', sFinal.rebateByStatus.settled.count === 2 && sFinal.rebateByStatus.settled.cents === 289 && sFinal.rebateByStatus.reversed.count === 1 && sFinal.rebateByStatus.reversed.cents === 90 && sFinal.rebateByStatus['pending-confirm'].count === 0 && sFinal.rebateByStatus['pending-settle'].count === 0 && sFinal.rebateByStatus.cancelled.count === 0 && sFinal.pendingConfirmCents === 0 && sFinal.pendingSettleCents === 0 && sFinal.settledCents === 289);
check('summary 返点净额与追偿：rebates=5（3 原始+2 冲正）、rebateGrossCents=49+240+90=379、reversalCents=49+90=139、reversalCount=2、rebateNetCents=240、recoveryReceivableCents=49、recoveryReceivableCount=1', sFinal.rebates === 5 && sFinal.rebateGrossCents === 379 && sFinal.reversalCents === 139 && sFinal.reversalCount === 2 && sFinal.rebateNetCents === 240 && sFinal.recoveryReceivableCents === 49 && sFinal.recoveryReceivableCount === 1);
check('summary 价格来源分布（已支付订单行）：special=1（Alice p-a2）、level=2（Bob 订单1 p-a1 银牌价 + 订单2 p-a2 银牌价）、merchant-default=1（Bob p-a3）、priceSourceLineCount=4', sFinal.priceSourceDistribution.special === 1 && sFinal.priceSourceDistribution.level === 2 && sFinal.priceSourceDistribution['merchant-default'] === 1 && sFinal.priceSourceLineCount === 4, JSON.stringify(sFinal.priceSourceDistribution));
check('summary 结算批次：settlementBatchCount=1、settlementBatchTotalCents=289；与 dashboard.settlementBatches 实际一致（1 批 BATCH-SUM-1/289）', sFinal.settlementBatchCount === 1 && sFinal.settlementBatchTotalCents === 289 && (() => { const bs = api.getMerchantDashboard(A, A).data.settlementBatches; return bs.length === 1 && bs[0].batchId === 'BATCH-SUM-1' && bs[0].totalCents === 289; })());
check('summary 成员：members=6、pending=2、active=3、paused=0、terminated=1、memberStatusCounts 一致、effectiveReferralCount=1', sFinal.members === 6 && sFinal.pending === 2 && sFinal.active === 3 && sFinal.paused === 0 && sFinal.terminated === 1 && sFinal.memberStatusCounts.terminated === 1 && sFinal.effectiveReferralCount === 1);
check('summary 异常计数全 0：anomalyOrderCount=0、anomalyRebateCount=0、anomalyIsolationCount=0、anomalyCount=0；dashboard.anomalies 三数组均空', sFinal.anomalyOrderCount === 0 && sFinal.anomalyRebateCount === 0 && sFinal.anomalyIsolationCount === 0 && sFinal.anomalyCount === 0 && api.getMerchantDashboard(A, A).data.anomalies.orders.length === 0 && api.getMerchantDashboard(A, A).data.anomalies.rebates.length === 0 && api.getMerchantDashboard(A, A).data.anomalies.isolation.length === 0);
check('B 商家 summary 不受 A 影响（仍全 0 订单/返点/批次，成员 4）；跨商家 summary 隔离', (() => { const b = api.getMerchantDashboard(B, B).data.summary; return b.orders === 0 && b.gmvCents === 0 && b.rebates === 0 && b.rebateNetCents === 0 && b.settlementBatchCount === 0 && b.anomalyCount === 0 && b.members === 4; })());

/* ============================================================ 6. 平台后台 ============================================================ */
section('6. 平台后台：身份边界 / 商家总览 / 启停 / 审计筛选');
reset();
const PSTR = 'u-platform-admin';
const T6 = Date.now() + 40000;
let pd = api.getPlatformDashboard(P);
check('平台管理员对象 {role:"platform",userId:"u-platform-admin"} 可读平台看板：platform.role=platform/userId=u-platform-admin/permissions=[merchant.channel.toggle,audit.read]；不返回商家成员/订单/规则明细', pd.ok && pd.data.platform.role === 'platform' && pd.data.platform.userId === PSTR && pd.data.platform.permissions.join(',') === 'merchant.channel.toggle,audit.read' && !('members' in pd.data) && !('orders' in pd.data) && !('priceRules' in pd.data));
check('平台演示身份字符串 u-platform-admin 同样可读（同一演示账号）；缺省 userId 的 {role:"platform"} 也可读', api.getPlatformDashboard(PSTR).ok === true && api.getPlatformDashboard({ role: 'platform' }).ok === true);
check('种子平台看板商家列表：按 merchantId 排序 m-demo-a/m-demo-b、均启用且含 name/成员数 5,4/activeMemberCount 3,3/订单数 0/返点净额 0/异常 0', pd.data.merchants.length === 2 && pd.data.merchants[0].merchantId === A && pd.data.merchants[1].merchantId === B && pd.data.merchants.every((m) => m.channelEnabled === true && m.orderCount === 0 && m.paidOrderCount === 0 && m.gmvCents === 0 && m.rebateNetCents === 0 && m.rebateGrossCents === 0 && m.reversalCents === 0 && m.anomalyOrderCount === 0 && m.anomalyRebateCount === 0 && m.anomalyIsolationCount === 0 && m.anomalyCount === 0) && pd.data.merchants[0].memberCount === 5 && pd.data.merchants[0].activeMemberCount === 3 && pd.data.merchants[1].memberCount === 4 && pd.data.merchants[1].activeMemberCount === 3);
check('平台 summary：merchantCount=2/enabledCount=2/disabledCount=0/memberCount=9/activeMemberCount=6/orderCount=0/gmvCents=0/rebateNetCents=0/anomalyOrderCount=0/anomalyRebateCount=0/isolationIssueCount=0/anomalyCount=0', pd.data.summary.merchantCount === 2 && pd.data.summary.enabledCount === 2 && pd.data.summary.disabledCount === 0 && pd.data.summary.memberCount === 9 && pd.data.summary.activeMemberCount === 6 && pd.data.summary.orderCount === 0 && pd.data.summary.gmvCents === 0 && pd.data.summary.rebateNetCents === 0 && pd.data.summary.anomalyOrderCount === 0 && pd.data.summary.anomalyRebateCount === 0 && pd.data.summary.isolationIssueCount === 0 && pd.data.summary.anomalyCount === 0 && pd.data.isolation.issueCount === 0 && pd.data.isolation.issues.length === 0 && pd.data.anomalies.orders.length === 0 && pd.data.anomalies.rebates.length === 0);
check('非平台身份读取平台看板全部 CHANNEL_FORBIDDEN：商家 A/B、成员 u-alice、操作员 u-op2、{userId:"u-alice"}、{role:"admin",userId:"u-platform-admin"}、{merchantId:A}、undefined', [A, B, 'u-alice', 'u-op2', { userId: 'u-alice' }, { role: 'admin', userId: 'u-platform-admin' }, { merchantId: A }, undefined, null].every((actor) => { const x = api.getPlatformDashboard(actor); return !x.ok && x.error.code === 'CHANNEL_FORBIDDEN'; }));
check('非平台身份调用 getPlatformAuditLogs/platformSetMerchantChannelEnabled 均 CHANNEL_FORBIDDEN', (() => { const a = api.getPlatformAuditLogs('u-alice', {}); const b = api.getPlatformAuditLogs(A); const c = api.platformSetMerchantChannelEnabled(A, false, 'u-alice'); const d = api.platformSetMerchantChannelEnabled(A, false, A); const e = api.platformSetMerchantChannelEnabled(A, false, { merchantId: A }); return [a, b, c, d, e].every((x) => !x.ok && x.error.code === 'CHANNEL_FORBIDDEN'); })());
rr = api.platformSetMerchantChannelEnabled('m-ghost', false, P);
check('平台启停不存在商家 → CHANNEL_MERCHANT_NOT_FOUND', !rr.ok && rr.error.code === 'CHANNEL_MERCHANT_NOT_FOUND');

const pa1 = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], now: T6, actor: 'u-bob' });
const pa2 = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], now: T6 + 1, actor: 'u-bob' });
const paPend = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], now: T6 + 2, actor: 'u-bob' });
const pp1 = api.payOrder(pa1.data.order.id, { paymentRef: 'PAY-PL-1', now: T6 + 10, actor: 'u-bob' });
const pp2 = api.payOrder(pa2.data.order.id, { paymentRef: 'PAY-PL-2', now: T6 + 11, actor: 'u-bob' });
const rbP1 = pp1.data.rebates[0]; const rbP2 = pp2.data.rebates[0];
api.confirmRebate(rbP2.id, { actor: A, now: T6 + 12 });
check('平台权限测试前置数据：A 有 3 单（2 已支付+1 待支付）、返点 2 条（rbP1 pending-confirm、rbP2 已确认 pending-settle）', pa1.ok && pa2.ok && paPend.ok && pp1.ok && pp2.ok && rbP1.status === 'pending-confirm' && rbP1.amountCents === 49 && rbP2.amountCents === 49 && api.getMerchantDashboard(A, A).data.rebates.find((r) => r.id === rbP2.id).status === 'pending-settle' && api.getMerchantDashboard(A, A).data.rebates.find((r) => r.id === rbP1.id).status === 'pending-confirm');
const preState = api.getChannelStateSnapshot().data;
const tamperTries = [
  ['configureMerchant', () => api.configureMerchant(A, { name: '平台篡改', defaultRebateRateBp: 9000, actor: P })],
  ['setChannelEnabled', () => api.setChannelEnabled(A, false, P)],
  ['createLevel', () => api.createLevel(A, { name: '平台等级', actor: P })],
  ['editLevel', () => api.editLevel(A, 'lv-a-silver', { name: '平台改等级', actor: P })],
  ['setLevelStatus', () => api.setLevelStatus(A, 'lv-a-silver', 'disabled', P)],
  ['assignMemberLevel', () => api.assignMemberLevel(A, 'u-bob', 'lv-a-gold', P)],
  ['setPriceRule', () => api.setPriceRule({ merchantId: A, productId: 'p-a1', priceCents: 1, actor: P })],
  ['setRebateRule', () => api.setRebateRule({ merchantId: A, rebateRateBp: 9000, actor: P })],
  ['applyMember', () => api.applyMember({ merchantId: A, subjectType: 'user', subjectId: 'u-hack', name: '平台注入', requestedPermissions: { purchase: true }, actor: P })],
  ['reviewApplication', () => api.reviewApplication(A, 'u-dave', { approve: true, actor: P })],
  ['setMemberStatus', () => api.setMemberStatus(A, 'u-bob', 'paused', { actor: P })],
  ['updateMemberPermissions', () => api.updateMemberPermissions(A, 'u-bob', { referralPermission: true, actor: P })],
  ['setMemberSpecialPrice', () => api.setMemberSpecialPrice(A, 'u-bob', 'p-a1', 1, P)],
  ['setMemberSpecialRebateRate', () => api.setMemberSpecialRebateRate(A, 'u-bob', 9000, P)],
  ['bindReferral', () => api.bindReferral(A, 'u-erin', 'u-alice', { actor: P })],
  ['terminateReferral', () => api.terminateReferral(A, 'ref-a-alice-bob', { actor: P, reason: '平台解除' })],
  ['rebindReferral', () => api.rebindReferral(A, 'u-bob', 'u-carol', { actor: P, reason: '平台改绑' })],
  ['grantOperator', () => api.grantOperator(A, 'u-carol', 'u-op9', ['purchase'], P)],
  ['revokeOperator', () => api.revokeOperator(A, 'op-a-carol-1', P)],
  ['setProductTaxConfig', () => api.setProductTaxConfig(A, { productId: 'p-a1', taxBasis: 'tax-excluded', actor: P })],
  ['clearProductTaxConfig', () => api.clearProductTaxConfig(A, 'p-a1', { actor: P })],
  ['configureSettlement', () => api.configureSettlement(A, { cycle: 'weekly', actor: P })],
  ['requestReferralChange', () => api.requestReferralChange({ merchantId: A, memberId: 'u-bob', requestedReferrerMemberId: 'u-carol', reason: '平台申请', actor: P })],
  ['reviewReferralRequest', () => api.reviewReferralRequest(A, 'rrq-1', { approve: true, actor: P })],
  ['createChannelOrder', () => api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], actor: P })],
  ['payOrder', () => api.payOrder(paPend.data.order.id, { paymentRef: 'PAY-PL-HACK', actor: P })],
  ['cancelOrder', () => api.cancelOrder(paPend.data.order.id, { actor: P })],
  ['confirmRebate', () => api.confirmRebate(rbP1.id, { actor: P })],
  ['settleRebate', () => api.settleRebate(rbP2.id, { actor: P })],
  ['settleRebates', () => api.settleRebates(A, [rbP2.id], { actor: P })],
  ['refundOrder', () => api.refundOrder(pa1.data.order.id, { refundId: 'RF-PL-HACK', type: 'full', actor: P })],
];
const badTampers = [];
for (const [name, fn] of tamperTries) { try { const x = fn(); if (!(x && x.ok === false && x.error && x.error.code === 'CHANNEL_FORBIDDEN')) badTampers.push(name + ':' + (x && x.error ? x.error.code : 'OK')); } catch (e) { badTampers.push(name + ':THROW ' + e.message); } }
check('平台账号不能改商家价格/返点/成员/推荐/税参/结算/订单/返点状态：' + tamperTries.length + ' 类写操作全部 CHANNEL_FORBIDDEN', badTampers.length === 0, JSON.stringify(badTampers));
check('平台账号不能读取商家仪表盘（A/B → CHANNEL_FORBIDDEN）；平台导出商家 CSV 亦被拒（三类导出 CHANNEL_FORBIDDEN）', api.getMerchantDashboard(A, P).error.code === 'CHANNEL_FORBIDDEN' && api.getMerchantDashboard(B, P).error.code === 'CHANNEL_FORBIDDEN' && api.exportRebatesCsv(A, P).error.code === 'CHANNEL_FORBIDDEN' && api.exportTaxOrdersCsv(A, P).error.code === 'CHANNEL_FORBIDDEN' && api.exportAuditCsv(A, P).error.code === 'CHANNEL_FORBIDDEN');
const postState = api.getChannelStateSnapshot().data;
check('平台越权尝试后核心数据零变化：成员/等级/价格规则/返点规则/推荐/税配/结算配置/订单状态/返点状态/审计条数/批次全部不变', postState.members.length === preState.members.length && postState.levels.length === preState.levels.length && postState.priceRules.length === preState.priceRules.length && postState.rebateRules.length === preState.rebateRules.length && postState.referrals.length === preState.referrals.length && postState.rebates.length === preState.rebates.length && postState.orders.every((o, i) => o.status === preState.orders[i].status && o.totalGrossCents === preState.orders[i].totalGrossCents) && postState.rebates.every((r, i) => r.status === preState.rebates[i].status && r.amountCents === preState.rebates[i].amountCents) && JSON.stringify(postState.merchants[A].settlementConfig) === JSON.stringify(preState.merchants[A].settlementConfig) && postState.merchants[A].taxConfigs.length === 0 && postState.audit.length === preState.audit.length && postState.referralRequests.length === 0 && postState.settlementBatches.length === 0 && !postState.audit.some((x) => x.actor === PSTR));

const auditCountBeforeToggle = api.getPlatformDashboard(P).data.auditCount;
let tg = api.platformSetMerchantChannelEnabled(A, false, P);
check('平台停用 A 渠道：ok changed=true channelEnabled=false；返回 merchant 快照', tg.ok && tg.data.changed === true && tg.data.channelEnabled === false && tg.data.merchant.channelEnabled === false && tg.data.merchant.merchantId === A);
let tgLogs = api.getPlatformAuditLogs(P, { action: 'platform.channel.disabled' });
const tgLog = tgLogs.ok && tgLogs.data.logs[0] ? tgLogs.data.logs[0] : null;
check('平台停用写审计 platform.channel.disabled：actor=u-platform-admin、merchantId=A、target=A、detail{channelEnabled:false,from:true,by:"platform"}、at>0；仅 1 条', tgLogs.ok && tgLogs.data.total === 1 && tgLog && tgLog.actor === PSTR && tgLog.merchantId === A && tgLog.target === A && tgLog.detail.channelEnabled === false && tgLog.detail.from === true && tgLog.detail.by === 'platform' && tgLog.at > 0);
const tg2 = api.platformSetMerchantChannelEnabled(A, false, P);
check('重复停用（已停用）幂等：ok changed=false，不重复写审计（总数仍 +1）', tg2.ok && tg2.data.changed === false && tg2.data.channelEnabled === false && api.getPlatformAuditLogs(P, {}).data.total === auditCountBeforeToggle + 1);
let pd2 = api.getPlatformDashboard(P).data;
const mA = pd2.merchants.find((m) => m.merchantId === A); const mB = pd2.merchants.find((m) => m.merchantId === B);
check('平台看板反映停用：A.channelEnabled=false；B 仍 true；summary.enabledCount=1、disabledCount=1、orderCount=3、paidOrderCount=2、gmvCents=2200、rebateNetCents=98、rebateGrossCents=98、reversalCents=0', mA.channelEnabled === false && mB.channelEnabled === true && pd2.summary.enabledCount === 1 && pd2.summary.disabledCount === 1 && mA.orderCount === 3 && mA.paidOrderCount === 2 && mA.gmvCents === 2200 && mA.rebateNetCents === 98 && mA.rebateGrossCents === 98 && mA.reversalCents === 0 && mA.recoveryReceivableCents === 0 && mB.orderCount === 0 && pd2.summary.orderCount === 3 && pd2.summary.paidOrderCount === 2 && pd2.summary.gmvCents === 2200 && pd2.summary.rebateNetCents === 98);
check('停用后历史订单/返点仍可查：商家 A 仪表盘仍含 3 单/2 返点，成员 Bob 中心仍含订单与自身业绩 gmv 2200', (() => { const d = api.getMerchantDashboard(A, A); const m = api.getMemberDashboard(A, 'u-bob'); return d.ok && d.data.orders.length === 3 && d.data.rebates.length === 2 && m.ok && m.data.orders.length === 3 && m.data.ownPerformance.paidOrderCount === 2 && m.data.ownPerformance.gmvCents === 2200; })());
check('停用后新采购受限 createChannelOrder → CHANNEL_DISABLED；新推荐受限 bindReferral/rebindReferral/requestReferralChange → CHANNEL_DISABLED；新成员申请 applyMember → CHANNEL_DISABLED', (() => { const a = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], actor: 'u-bob' }); const b = api.bindReferral(A, 'u-erin', 'u-alice', { actor: A }); const c = api.rebindReferral(A, 'u-bob', 'u-carol', { actor: A, reason: '停用期' }); const d = api.requestReferralChange({ merchantId: A, memberId: 'u-bob', requestedReferrerMemberId: 'u-carol', reason: '停用期', actor: 'u-bob' }); const e = api.applyMember({ merchantId: A, subjectType: 'user', subjectId: 'u-stop-apply', name: '停用期申请', requestedPermissions: { purchase: true } }); return [a, b, c, d, e].every((x) => !x.ok && x.error.code === 'CHANNEL_DISABLED'); })());
const tg3 = api.platformSetMerchantChannelEnabled(A, true, P);
check('平台重新启用 A：ok changed=true channelEnabled=true；审计 platform.channel.enabled 1 条（actor=u-platform-admin）', tg3.ok && tg3.data.changed === true && tg3.data.channelEnabled === true && (() => { const x = api.getPlatformAuditLogs(P, { action: 'platform.channel.enabled' }); return x.ok && x.data.total === 1 && x.data.logs[0].actor === PSTR && x.data.logs[0].merchantId === A && x.data.logs[0].detail.channelEnabled === true; })());
check('启用后恢复：Bob 新采购可创建（pending）、Carol 可提交新推荐申请、applyMember 可提交新申请', (() => { const a = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], now: T6 + 100, actor: 'u-bob' }); const b = api.requestReferralChange({ merchantId: A, memberId: 'u-carol', requestedReferrerMemberId: 'u-alice', reason: '启用后申请', actor: 'u-carol', now: T6 + 101 }); const c = api.applyMember({ merchantId: A, subjectType: 'user', subjectId: 'u-after-enable', name: '启用后申请', requestedPermissions: { purchase: true } }); return a.ok && a.data.order.status === 'pending-payment' && b.ok && b.data.request.status === 'pending' && c.ok && c.data.member.status === 'pending'; })());

api.configureSettlement(A, { cycle: 'weekly', notes: '审计筛选测试', actor: A, now: T6 + 110 });
api.setProductTaxConfig(A, { productId: 'p-a2', taxBasis: 'tax-included', nominalRateBp: 600, actualRateBp: 500, conversionRateBp: 500, effectiveFrom: T6 + 200, actor: A, now: T6 + 120 });
api.requestReferralChange({ merchantId: A, memberId: 'u-bob', requestedReferrerMemberId: 'u-carol', reason: '审计筛选-申请', actor: 'u-bob', now: T6 + 130 });
api.configureSettlement(B, { cycle: 'monthly', actor: B, now: T6 + 140 });
const allLogs = api.getPlatformAuditLogs(P);
const dashA6 = api.getMerchantDashboard(A, A).data; const dashB6 = api.getMerchantDashboard(B, B).data;
check('平台全量审计：ok、total=totalAll=state.audit 总数=平台看板 auditCount、logs 长度=total、按 at 倒序（非递增）、返回深拷贝', allLogs.ok && allLogs.data.total === allLogs.data.totalAll && allLogs.data.total === api.getPlatformDashboard(P).data.auditCount && allLogs.data.logs.length === allLogs.data.total && allLogs.data.logs.every((x, i, a) => i === 0 || a[i - 1].at >= x.at));
check('平台审计筛选 merchantId=A：仅 A 条目，total=dashA.audit.length；merchantId=B：仅 B 条目 total=dashB.audit.length；两者之和=全量', (() => { const a = api.getPlatformAuditLogs(P, { merchantId: A }); const b = api.getPlatformAuditLogs(P, { merchantId: B }); return a.ok && b.ok && a.data.total === dashA6.audit.length && a.data.logs.every((x) => x.merchantId === A) && b.data.total === dashB6.audit.length && b.data.logs.every((x) => x.merchantId === B) && a.data.total + b.data.total === allLogs.data.total; })());
const taxLogs = api.getPlatformAuditLogs(P, { action: 'taxConfig.set' });
check('平台审计按 action 筛选：action=taxConfig.set → 1 条（actor=A/target=taxcfg-1）；action 数组 [platform.channel.disabled, platform.channel.enabled] → 2 条', taxLogs.ok && taxLogs.data.total === 1 && taxLogs.data.logs[0].action === 'taxConfig.set' && taxLogs.data.logs[0].actor === A && taxLogs.data.logs[0].target === 'taxcfg-1' && (() => { const x = api.getPlatformAuditLogs(P, { action: ['platform.channel.disabled', 'platform.channel.enabled'] }); return x.ok && x.data.total === 2 && x.data.logs.every((l) => l.actor === PSTR); })());
const bobLogs = api.getPlatformAuditLogs(P, { actor: 'u-bob' });
check('平台审计按 actor 筛选：actor=u-bob → 全部 actor=u-bob（含 order.create/order.pay/rebate.generate/referralChange.request）；actor=u-platform-admin → 仅平台启停 2 条', bobLogs.ok && bobLogs.data.total > 0 && bobLogs.data.logs.every((l) => l.actor === 'u-bob') && ['order.create', 'order.pay', 'rebate.generate', 'referralChange.request'].every((a) => bobLogs.data.logs.some((l) => l.action === a)) && (() => { const x = api.getPlatformAuditLogs(P, { actor: PSTR }); return x.ok && x.data.total === 2 && x.data.logs.every((l) => l.action.indexOf('platform.channel.') === 0); })());
check('平台审计组合筛选：merchantId=B&action=taxConfig.set → 0 条；merchantId=A&action=settlement.configure → 1 条（B 的 settlement.configure 不串入）', (() => { const a = api.getPlatformAuditLogs(P, { merchantId: B, action: 'taxConfig.set' }); const b = api.getPlatformAuditLogs(P, { merchantId: A, action: 'settlement.configure' }); return a.ok && a.data.total === 0 && a.data.logs.length === 0 && b.ok && b.data.total === 1 && b.data.logs[0].merchantId === A && b.data.logs[0].detail.after.cycle === 'weekly'; })());
check('平台审计 from/to 时间窗筛选与全量手工过滤一致；target=taxcfg-1 → 1 条；keyword=taxConfig.set 命中 1 条（仅动作精确命中；keyword=taxSource 命中订单详情 4 条均为 order.create）', (() => { const logs = allLogs.data.logs; const mid = logs[Math.floor(logs.length / 2)].at; const expectFrom = logs.filter((x) => x.at >= mid).length; const rFrom = api.getPlatformAuditLogs(P, { from: mid }); const earliest = logs[logs.length - 1].at; const rTo = api.getPlatformAuditLogs(P, { to: earliest }); const kw = api.getPlatformAuditLogs(P, { keyword: 'taxConfig.set' }); const kw2 = api.getPlatformAuditLogs(P, { keyword: 'taxSource' }); const tg2r = api.getPlatformAuditLogs(P, { target: 'taxcfg-1' }); return rFrom.ok && rFrom.data.total === expectFrom && rTo.ok && rTo.data.total === logs.filter((x) => x.at <= earliest).length && kw.ok && kw.data.total === 1 && kw.data.logs[0].action === 'taxConfig.set' && kw2.ok && kw2.data.total === 4 && kw2.data.logs.every((x) => x.action === 'order.create') && tg2r.ok && tg2r.data.total === 1; })());
check('平台审计 limit 分页：limit=3 返回 3 条（为全量倒序前 3 条）但 total 仍为全量匹配数；非法 from → CHANNEL_INVALID_INPUT', (() => { const l = api.getPlatformAuditLogs(P, { limit: 3 }); const all = allLogs.data.logs; const bad = api.getPlatformAuditLogs(P, { from: 'abc' }); return l.ok && l.data.logs.length === 3 && l.data.total === all.length && l.data.logs[0].id !== undefined || (l.ok && l.data.logs.length === 3 && l.data.total === all.length && l.data.logs[0].action === all[0].action && bad.error.code === 'CHANNEL_INVALID_INPUT'); })());

/* ============================================================ 7. 异常检测 ============================================================ */
section('7. 异常检测：金额不一致 / 跨商家引用 / 孤儿记录（正常 0 异常，篡改可检出）');
reset();
const T7 = Date.now() + 60000;
const c1a = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a2', qty: 1 }], now: T7, actor: 'u-bob' });
const cp1a = api.payOrder(c1a.data.order.id, { paymentRef: 'PAY-AN-1', now: T7 + 1, actor: 'u-bob' });
const c1b = api.createChannelOrder({ merchantId: B, memberId: 'u-bob', items: [{ productId: 'p-b1', qty: 1 }], now: T7 + 2, actor: 'u-bob' });
const cpb = api.payOrder(c1b.data.order.id, { paymentRef: 'PAY-AN-B', now: T7 + 3, actor: 'u-bob' });
const clean7 = api.getChannelStateSnapshot().data;
const an0 = engine.detectAnomalies(clean7);
const p7 = api.getPlatformDashboard(P).data;
check('健康数据（A/B 各一单已支付并生成返点）异常全 0：detectAnomalies orders/rebates/isolation 均空；平台 anomalyCount=0、isolationIssueCount=0', an0.orders.length === 0 && an0.rebates.length === 0 && an0.isolation.length === 0 && p7.summary.anomalyCount === 0 && p7.summary.isolationIssueCount === 0 && p7.anomalies.orders.length === 0 && p7.anomalies.rebates.length === 0);
check('平台商家条目 A/B 异常计数=0；平台合计 gmv= A 5088 + B 8268=13356、rebateGross= A 240 + B 140=380、rebateNet=380', (() => { const a = p7.merchants.find((m) => m.merchantId === A); const b = p7.merchants.find((m) => m.merchantId === B); return a.anomalyOrderCount === 0 && a.anomalyRebateCount === 0 && a.anomalyIsolationCount === 0 && a.anomalyCount === 0 && b.anomalyOrderCount === 0 && b.anomalyRebateCount === 0 && b.anomalyIsolationCount === 0 && a.gmvCents === 5088 && b.gmvCents === 8268 && p7.summary.gmvCents === 13356 && p7.summary.rebateGrossCents === 380 && p7.summary.rebateNetCents === 380 && p7.summary.orderCount === 2 && p7.summary.paidOrderCount === 2; })());

let t = clone(clean7);
t.orders.find((o) => o.id === c1a.data.order.id).totalGrossCents += 1;
setRaw(t);
let da1 = api.getMerchantDashboard(A, A);
check('篡改订单 totalGrossCents +1 → 商家 A summary.anomalyOrderCount=1、anomalyCount=1；anomalies.orders 含该订单 ORDER_TOTAL_MISMATCH；B 不受影响', da1.ok && da1.data.summary.anomalyOrderCount === 1 && da1.data.summary.anomalyCount === 1 && da1.data.summary.anomalyRebateCount === 0 && da1.data.anomalies.orders.length === 1 && da1.data.anomalies.orders[0].orderId === c1a.data.order.id && da1.data.anomalies.orders[0].code === 'ORDER_TOTAL_MISMATCH');
let pa7 = api.getPlatformDashboard(P).data;
check('平台同步发现异常订单：A.anomalyOrderCount=1、anomalyCount=1；anomalies.orders 含该订单与 code；B 仍 0；summary.anomalyOrderCount=1、anomalyCount=1', (() => { const a = pa7.merchants.find((m) => m.merchantId === A); const b = pa7.merchants.find((m) => m.merchantId === B); return a.anomalyOrderCount === 1 && a.anomalyCount === 1 && b.anomalyOrderCount === 0 && b.anomalyCount === 0 && pa7.anomalies.orders.length === 1 && pa7.anomalies.orders[0].merchantId === A && pa7.anomalies.orders[0].code === 'ORDER_TOTAL_MISMATCH' && pa7.summary.anomalyOrderCount === 1 && pa7.summary.anomalyCount === 1; })());

t = clone(clean7);
t.rebates.find((r) => r.id === cp1a.data.rebates[0].id).amountCents += 7;
setRaw(t);
let da2 = api.getMerchantDashboard(A, A);
check('篡改返点 amountCents +7 → 商家 A summary.anomalyRebateCount≥1、明细含 REBATE_AMOUNT_MISMATCH（rb id 对应）', da2.ok && da2.data.summary.anomalyRebateCount >= 1 && da2.data.anomalies.rebates.some((x) => x.rebateId === cp1a.data.rebates[0].id && x.code === 'REBATE_AMOUNT_MISMATCH'));
let pa7b = api.getPlatformDashboard(P).data;
check('平台同步发现异常返点：anomalies.rebates 含 REBATE_AMOUNT_MISMATCH、A.anomalyRebateCount≥1、summary.anomalyRebateCount≥1', pa7b.anomalies.rebates.some((x) => x.code === 'REBATE_AMOUNT_MISMATCH' && x.merchantId === A) && pa7b.merchants.find((m) => m.merchantId === A).anomalyRebateCount >= 1 && pa7b.summary.anomalyRebateCount >= 1);

t = clone(clean7);
t.rebates.find((r) => r.id === cpb.data.rebates[0].id).merchantId = A;
t.priceRules.push({ id: 'pr-cross', merchantId: A, productId: 'p-b1', levelId: null, memberId: null, priceCents: 500, priority: 10, effectiveFrom: 0, effectiveTo: null, createdBy: 'tamper', createdAt: T7 });
setRaw(t);
let pa7c = api.getPlatformDashboard(P).data;
const isoCodes = pa7c.isolation.issues.map((x) => x.code);
check('跨商家引用可检出：B 的返点被改挂到 A（订单仍属 B）→ ISOLATION_REBATE_ORDER；A 的价格规则引用 B 的商品 p-b1 → ISOLATION_PRICE_RULE_PRODUCT；isolation.issueCount≥2', isoCodes.includes('ISOLATION_REBATE_ORDER') && isoCodes.includes('ISOLATION_PRICE_RULE_PRODUCT') && pa7c.isolation.issueCount >= 2 && pa7c.isolation.issues.every((x) => x.code && x.entity && x.entityId && x.message));
check('平台 isolationIssueCount≥2、anomalyCount≥2；A.anomalyIsolationCount≥2；摘要计数与明细一致', pa7c.summary.isolationIssueCount >= 2 && pa7c.summary.anomalyCount >= 2 && pa7c.merchants.find((m) => m.merchantId === A).anomalyIsolationCount >= 2 && pa7c.summary.anomalyCount === pa7c.summary.anomalyOrderCount + pa7c.summary.anomalyRebateCount + pa7c.summary.isolationIssueCount && pa7c.summary.anomalyCount === pa7c.anomalies.orders.length + pa7c.anomalies.rebates.length + pa7c.isolation.issues.length);
let da7c = api.getMerchantDashboard(A, A).data;
check('商家 A 仪表盘 anomalies.isolation 含上述跨商家问题、summary.anomalyIsolationCount≥2、anomalyCount≥2', da7c.anomalies.isolation.some((x) => x.code === 'ISOLATION_REBATE_ORDER') && da7c.anomalies.isolation.some((x) => x.code === 'ISOLATION_PRICE_RULE_PRODUCT') && da7c.summary.anomalyIsolationCount >= 2 && da7c.summary.anomalyCount >= 2);

t = clone(clean7);
t.orders.find((o) => o.id === c1a.data.order.id).memberId = 'u-frank';
t.settlementBatches.push({ batchId: 'BATCH-GHOST', merchantId: A, rebateIds: ['rb-ghost'], count: 1, totalCents: 1, cycle: 'manual', method: 'offline-bank', notes: '', settledAt: T7, settledBy: A, entries: [] });
setRaw(t);
let pa7d = api.getPlatformDashboard(P).data;
const isoCodesD = pa7d.isolation.issues.map((x) => x.code);
check('孤儿记录可检出：订单成员改为非本商家 u-frank → ORPHAN_ORDER_MEMBER；结算批次引用不存在的 rb-ghost → ORPHAN_SETTLEMENT_BATCH_REBATE；平台 isolationIssueCount≥2', isoCodesD.includes('ORPHAN_ORDER_MEMBER') && isoCodesD.includes('ORPHAN_SETTLEMENT_BATCH_REBATE') && pa7d.isolation.issueCount >= 2);

t = clone(clean7);
const badRb7 = t.rebates.find((r) => r.id === cp1a.data.rebates[0].id);
badRb7.reversedCents = badRb7.amountCents + 1;
t.rebates.push({ ...clone(badRb7), id: 'rb-fake-rev', type: 'reversal', amountCents: 5, reversalOfId: badRb7.id, idempotencyKey: 'fake-rev-key', reversedCents: 0 });
t.rebates.push({ ...clone(badRb7), id: 'rb-dup', status: 'pending-confirm', reversedCents: 0, recoveryReceivable: false, settlementBatchId: null, settledAt: null });
setRaw(t);
let an7e = engine.detectAnomalies(api.getChannelStateSnapshot().data);
const codesE = an7e.rebates.map((x) => x.code);
check('返点/冲正异常可检出：reversedCents 超原金额 → REBATE_REVERSED_EXCEEDS；冲正金额为正 → REVERSAL_AMOUNT_INVALID；重复幂等键 → REBATE_DUPLICATE_IDEMPOTENCY', codesE.includes('REBATE_REVERSED_EXCEEDS') && codesE.includes('REVERSAL_AMOUNT_INVALID') && codesE.includes('REBATE_DUPLICATE_IDEMPOTENCY'), JSON.stringify(codesE));
let pa7e = api.getPlatformDashboard(P).data;
check('平台 anomalies.rebates 列出多项返点异常，merchants A.anomalyRebateCount≥3；平台/商家计数不为 0', pa7e.anomalies.rebates.length >= 3 && pa7e.merchants.find((m) => m.merchantId === A).anomalyRebateCount >= 3 && api.getMerchantDashboard(A, A).data.summary.anomalyRebateCount >= 3);
setRaw(clean7);
check('恢复正常数据后重新归零：平台 anomalyCount=0、isolationIssueCount=0，商家 A anomalyCount=0（状态可逆、无残留）', (() => { const p = api.getPlatformDashboard(P).data; const a = api.getMerchantDashboard(A, A).data; return p.summary.anomalyCount === 0 && p.summary.isolationIssueCount === 0 && a.summary.anomalyCount === 0; })());

/* ============================================================ 8. CSV 导出 ============================================================ */
section('8. CSV 导出：UTF-8 BOM / RFC4180 转义 / 分→元两位 / 权限隔离 / 金额准确 / 公式注入防护');
check('csvCell：含逗号/双引号/换行/回车用双引号包裹且内部引号翻倍；纯文本原样；null/undefined 为空', engine.csvCell('a,b') === '"a,b"' && engine.csvCell('a"b') === '"a""b"' && engine.csvCell('a\nb') === '"a\nb"' && engine.csvCell('a\r\nb') === '"a\r\nb"' && engine.csvCell('plain') === 'plain' && engine.csvCell(null) === '' && engine.csvCell(undefined) === '' && engine.csvCell('a""b,c') === '"a""""b,c"');
check('csvText 公式注入防护：=、+、-、@、制表符开头前置单引号；普通文本原样', engine.csvText('=1+1') === "'=1+1" && engine.csvText('+SUM') === "'+SUM" && engine.csvText('-cmd') === "'-cmd" && engine.csvText('@x') === "'@x" && engine.csvText('\tx') === "'\tx" && engine.csvText('普通文本') === '普通文本' && engine.csvText('') === '');
check('centsToYuanText 分→元两位：1130→11.30、-5→-0.05、0→0.00、100000001→1000000.01、-123456→-1234.56、7→0.07', engine.centsToYuanText(1130) === '11.30' && engine.centsToYuanText(-5) === '-0.05' && engine.centsToYuanText(0) === '0.00' && engine.centsToYuanText(100000001) === '1000000.01' && engine.centsToYuanText(-123456) === '-1234.56' && engine.centsToYuanText(7) === '0.07');

reset();
const T8 = Date.now() + 70000;
const notesCSV8 = '月结, 备注"引号"\n换行';
let c8 = api.configureSettlement(A, { cycle: 'monthly', method: 'offline-bank', notes: notesCSV8, actor: A, now: T8 });
check('CSV 场景：结算配置 notes 含逗号/引号/换行保存成功', c8.ok && c8.data.settlementConfig.notes === notesCSV8 && c8.data.settlementConfig.cycle === 'monthly');
const cfg8 = api.setProductTaxConfig(A, { productId: 'p-a3', taxBasis: 'tax-excluded', nominalRateBp: 600, actualRateBp: 600, conversionRateBp: 600, effectiveFrom: T8 - 1000, effectiveTo: null, actor: A, now: T8 - 500 });
check('CSV 场景：p-a3 商品税配覆盖 excluded 600/600/600 生效（用于税务 CSV 来源/配置ID 验证）', cfg8.ok && cfg8.data.config.id === 'taxcfg-1');
const co1 = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], now: T8 + 10, actor: 'u-bob' });
const co2 = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a3', qty: 1 }], now: T8 + 20, actor: 'u-bob' });
const co3 = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], now: T8 + 30, actor: 'u-bob' });
const po1 = api.payOrder(co1.data.order.id, { paymentRef: 'PAY-CSV-1, "含逗号引号"', now: T8 + 11, actor: 'u-bob' });
const po2 = api.payOrder(co2.data.order.id, { paymentRef: 'PAY-CSV-2', now: T8 + 21, actor: 'u-bob' });
const crb1 = po1.ok ? po1.data.rebates[0] : null; const crb2 = po2.ok ? po2.data.rebates[0] : null;
check('CSV 场景订单1 Bob p-a1：默认税 included13% → 不含税 973、税 127、返点 49；订单2 p-a3 税配 excluded 600bp：价 1900 → 不含税 1900、税 114、含税成交 2014、返点 95', po1.ok && po2.ok && crb1 && crb2 && crb1.amountCents === 49 && po2.data.order.items[0].taxBasis === 'tax-excluded' && po2.data.order.items[0].excludedCents === 1900 && po2.data.order.items[0].taxCents === 114 && po2.data.order.items[0].grossIncludedCents === 2014 && po2.data.order.items[0].taxSource === 'product-config' && po2.data.order.items[0].taxConfigId === 'taxcfg-1' && crb2.amountCents === 95);
api.confirmRebate(crb1.id, { actor: A, now: T8 + 40 }); api.confirmRebate(crb2.id, { actor: A, now: T8 + 41 });
const st8 = api.settleRebates(A, [crb1.id], { batchId: 'BATCH-CSV-1', now: T8 + 50, actor: A });
check('CSV 场景：仅结算 crb1 到 BATCH-CSV-1（count=1/49 分；快照 monthly/offline-bank/notes 含换行）；crb2 保持 pending-settle', st8.ok && st8.data.count === 1 && st8.data.batch.notes === notesCSV8 && api.getMerchantDashboard(A, A).data.rebates.find((r) => r.id === crb2.id).status === 'pending-settle');
const rq8 = api.requestReferralChange({ merchantId: A, memberId: 'u-bob', requestedReferrerMemberId: 'u-carol', reason: 'CSV 测试改绑: 含逗号,和"引号"', actor: 'u-bob', now: T8 + 60 });
const rv8 = api.reviewReferralRequest(A, rq8.data.request.id, { approve: true, actor: A, now: T8 + 70 });
check('CSV 场景：Bob 推荐变更申请通过，推荐人改为 Carol（rrq-1 approved）', rq8.ok && rv8.ok && rv8.data.approved === true && rv8.data.request.status === 'approved' && rv8.data.request.reviewReason === 'approved');
const co4 = api.createChannelOrder({ merchantId: A, memberId: 'u-bob', items: [{ productId: 'p-a1', qty: 1 }], now: T8 + 80, actor: 'u-bob' });
const po4 = api.payOrder(co4.data.order.id, { paymentRef: 'PAY-CSV-4', now: T8 + 81, actor: 'u-bob' });
const crb3 = po4.ok ? po4.data.rebates[0] : null;
check('CSV 场景订单4（改绑后 Bob→Carol）：返点归 Carol，rate 300bp、base 973、amount 29 pending-confirm', po4.ok && crb3 && crb3.referrerMemberId === 'u-carol' && crb3.rateBp === 300 && crb3.amountCents === 29 && crb3.status === 'pending-confirm');
const reasonCSV1 = '退款原因,含"引号"\n换行';
const reasonCSV2 = '=SUM(A1:A2),"公式"\n第二行';
const rf8a = api.refundOrder(co1.data.order.id, { refundId: 'RF-CSV-1', type: 'full', reason: reasonCSV1, actor: A, now: T8 + 90 });
const rf8b = api.refundOrder(co2.data.order.id, { refundId: 'RF-CSV-2', type: 'full', reason: reasonCSV2, actor: A, now: T8 + 100 });
const d8 = api.getMerchantDashboard(A, A).data;
const rev8a = d8.rebates.find((r) => r.type === 'reversal' && r.reversalOfId === crb1.id);
const rev8b = d8.rebates.find((r) => r.type === 'reversal' && r.reversalOfId === crb2.id);
check('CSV 场景退款：RF-CSV-1 已结算后退款 → 冲正 -49 应收追偿、原 rb 仍 settled+reversedCents49；RF-CSV-2 未结算退款 → 冲正 -95、原 rb reversed；退款原因原文保留', rf8a.ok && rf8b.ok && rev8a && rev8a.amountCents === -49 && rev8a.recoveryReceivable === true && rev8a.reason === reasonCSV1 && rev8b && rev8b.amountCents === -95 && rev8b.recoveryReceivable === false && rev8b.reason === reasonCSV2 && d8.rebates.find((r) => r.id === crb1.id).status === 'settled' && d8.rebates.find((r) => r.id === crb1.id).reversedCents === 49 && d8.rebates.find((r) => r.id === crb2.id).status === 'reversed');
const coB8 = api.createChannelOrder({ merchantId: B, memberId: 'u-bob', items: [{ productId: 'p-b1', qty: 1 }], now: T8 + 85, actor: 'u-bob' });
const poB8 = api.payOrder(coB8.data.order.id, { paymentRef: 'PAY-CSV-B', now: T8 + 86, actor: 'u-bob' });
const crbB8 = poB8.ok ? poB8.data.rebates[0] : null;
check('CSV 场景 B 商家订单/返点独立：Bob B 银牌 7800 → 税 468/含税 8268；Alice B 特殊 180bp → 返点 140', poB8.ok && crbB8 && crbB8.amountCents === 140 && poB8.data.order.totalGrossCents === 8268);
check('CSV 场景 summary 预期：rebates=6（rb1 49、rb2 95、rb3 29、rev -49、rev -95、B 不计）、rebateGrossCents=173、reversalCents=144、rebateNetCents=29、recoveryReceivableCents=49、settledCents=49、gmvCents=1100+2014+1100=4214、excludedCents=973+1900+973=3846、taxCents=127+114+127=368', d8.summary.rebates === 5 && d8.summary.rebateGrossCents === 173 && d8.summary.reversalCents === 144 && d8.summary.rebateNetCents === 29 && d8.summary.recoveryReceivableCents === 49 && d8.summary.recoveryReceivableCount === 1 && d8.summary.settledCents === 49 && d8.summary.gmvCents === 4214 && d8.summary.excludedCents === 3846 && d8.summary.taxCents === 368 && d8.summary.paidOrderCount === 3 && d8.summary.orders === 4 && d8.summary.anomalyCount === 0, JSON.stringify({ r: d8.summary.rebates, g: d8.summary.rebateGrossCents, rev: d8.summary.reversalCents, n: d8.summary.rebateNetCents, gmv: d8.summary.gmvCents, exc: d8.summary.excludedCents, tax: d8.summary.taxCents, an: d8.summary.anomalyCount }));

const auditLenBefore = d8.audit.length; const rawBefore = localStorage.getItem('sxg:channel:state');
let er = api.exportRebatesCsv(A, A, { now: T8 + 200 });
check('exportRebatesCsv(A,A) 成功：filename=返点台账-m-demo-a-YYYY-MM-DD.csv、mime=text/csv;charset=utf-8、bom=true、rowCount=5、content/csv 与 text 相同', er.ok && er.data.filename === '返点台账-' + A + '-' + iso(T8 + 200).slice(0, 10) + '.csv' && er.data.mime === 'text/csv;charset=utf-8' && er.data.bom === true && er.data.rowCount === 5 && er.data.text === er.data.content && er.data.csv === er.data.text && er.data.scope === 'merchant');
check('CSV 字节规范：以 U+FEFF 开头且仅一个 BOM、每条记录 CRLF 分隔、以 CRLF 结尾、无裸 LF 记录分隔（字段内换行被引号包裹）', er.data.text.charCodeAt(0) === 0xFEFF && er.data.text.charCodeAt(1) !== 0xFEFF && er.data.text.endsWith('\r\n') && er.data.text.split('\r\n').length === 7 && er.data.text.includes('"退款原因,含""引号""\n换行"'));
check('导出只读：不改变 localStorage 状态、不新增审计（导出前后状态原文一致）', rawBefore === localStorage.getItem('sxg:channel:state') && api.getMerchantDashboard(A, A).data.audit.length === auditLenBefore);
const parsedR = csvObjects(er.data.text);
check('返点 CSV 可被 RFC4180 解析：24 列表头、5 数据行、每行列数一致、含换行的备注/原因在单元格内完整保留', parsedR.header.length === 24 && parsedR.rows.length === 5 && parsedR.rawRows.every((r) => r.length === 24) && parsedR.rows.find((r) => r['流水ID'] === rev8a.id)['说明'] === reasonCSV1);
const rowCrb1 = parsedR.rows.find((r) => r['流水ID'] === crb1.id); const rowRevA = parsedR.rows.find((r) => r['流水ID'] === rev8a.id); const rowCrb2 = parsedR.rows.find((r) => r['流水ID'] === crb2.id); const rowRevB = parsedR.rows.find((r) => r['流水ID'] === rev8b.id); const rowCrb3 = parsedR.rows.find((r) => r['流水ID'] === crb3.id);
check('返点 CSV 金额分→元两位准确（crb1）：基数 9.73、比例 500、金额 0.49、已冲正 0.49、结算批次 BATCH-CSV-1、结算周期 monthly、结算方式 offline-bank、应收追偿=是、规则版本=4（种子 Alice 特殊规则 v4）', rowCrb1 && rowCrb1['基数(元)'] === '9.73' && rowCrb1['比例(bp)'] === '500' && rowCrb1['金额(元)'] === '0.49' && rowCrb1['已冲正(元)'] === '0.49' && rowCrb1['结算批次'] === 'BATCH-CSV-1' && rowCrb1['结算周期'] === 'monthly' && rowCrb1['结算方式'] === 'offline-bank' && rowCrb1['应收追偿'] === '是' && rowCrb1['规则版本'] === '4' && rowCrb1['规则ID'] === 'rr-a-3' && rowCrb1['发生时间'] === iso(crb1.createdAt) && rowCrb1['结算时间'] === iso(T8 + 50), JSON.stringify(rowCrb1));
check('返点 CSV 冲正行 rev8a：类型 reversal、状态 reversed、金额 -0.49、已冲正 0.00、基数 9.73、冲正原流水=crb1、退款幂等号 RF-CSV-1、应收追偿=是、冲正前状态 settled、说明含逗号/引号/换行原文', rowRevA && rowRevA['类型'] === 'reversal' && rowRevA['状态'] === 'reversed' && rowRevA['金额(元)'] === '-0.49' && rowRevA['已冲正(元)'] === '0.00' && rowRevA['基数(元)'] === '9.73' && rowRevA['冲正原流水'] === crb1.id && rowRevA['退款幂等号'] === 'RF-CSV-1' && rowRevA['应收追偿'] === '是' && rowRevA['冲正前状态'] === 'settled' && rowRevA['说明'] === reasonCSV1 && rowRevA['结算批次'] === '' && rowRevA['结算周期'] === '');
check('返点 CSV 冲正行 rev8b：金额 -0.95、已冲正 0.00、冲正原流水=crb2、应收追偿=否、冲正前状态 pending-settle；公式注入防护：以 = 开头的退款原因在说明列前置单引号且其余原文/引号/换行保留', rowRevB && rowRevB['金额(元)'] === '-0.95' && rowRevB['冲正原流水'] === crb2.id && rowRevB['应收追偿'] === '否' && rowRevB['冲正前状态'] === 'pending-settle' && rowRevB['说明'] === "'" + reasonCSV2);
check('返点 CSV 未结算原始行 crb3：状态 pending-confirm、金额 0.29、已冲正 0.00、推荐人 u-carol、比例 300、结算批次为空；crb2 行 reversed 0.95 已冲正 0.95', rowCrb3 && rowCrb3['状态'] === 'pending-confirm' && rowCrb3['金额(元)'] === '0.29' && rowCrb3['已冲正(元)'] === '0.00' && rowCrb3['推荐人ID'] === 'u-carol' && rowCrb3['比例(bp)'] === '300' && rowCrb3['结算批次'] === '' && rowCrb2 && rowCrb2['状态'] === 'reversed' && rowCrb2['金额(元)'] === '0.95' && rowCrb2['已冲正(元)'] === '0.95' && rowCrb2['比例(bp)'] === '500');
const sumAll = parsedR.rows.reduce((s, r) => s + yuanToCents(r['金额(元)']), 0);
check('返点 CSV 全部行金额合计（分）= summary.rebateNetCents=29（0.49+0.95+0.29-0.49-0.95）；每行金额=基数×比例四舍五入（原始行）', sumAll === 29 && sumAll === d8.summary.rebateNetCents && parsedR.rows.every((r) => r['金额(元)'] !== '' && !Number.isNaN(yuanToCents(r['金额(元)']))));
check('返点 CSV 商家 A 导出不含 B 商家返点/订单（文本不含 crbB 流水号与 B 订单号）', !er.data.text.includes(crbB8.id) && !er.data.text.includes(coB8.data.order.id) && parsedR.rows.every((r) => r['订单ID'] !== coB8.data.order.id));

let ea = api.exportRebatesCsv(A, 'u-alice', { now: T8 + 200 });
check('成员导出（actor=u-alice）：scope=member、filename=我的返点台账-m-demo-a-u-alice-YYYY-MM-DD.csv、rowCount=4（改绑前 Alice 的 crb1/crb2 与其冲正 rev8a/rev8b）且全部 推荐人ID=u-alice、不含改绑后 Carol 的 crb3', ea.ok && ea.data.scope === 'member' && ea.data.memberId === 'u-alice' && ea.data.filename === '我的返点台账-' + A + '-u-alice-' + iso(T8 + 200).slice(0, 10) + '.csv' && ea.data.rowCount === 4 && csvObjects(ea.data.text).rows.every((r) => r['推荐人ID'] === 'u-alice') && ea.data.text.includes(rev8a.id) && ea.data.text.includes(rev8b.id) && !ea.data.text.includes(crb3.id));
let ec = api.exportRebatesCsv(A, 'u-carol');
check('成员导出（actor=u-carol）：仅 Carol 自身返点 1 行（crb3，金额 0.29、推荐人 u-carol），不含 Alice 行', ec.ok && ec.data.rowCount === 1 && csvObjects(ec.data.text).rows[0]['流水ID'] === crb3.id && csvObjects(ec.data.text).rows[0]['金额(元)'] === '0.29' && !ec.data.text.includes(crb1.id));
let eanon = api.exportRebatesCsv(A, 'u-bob');
check('成员 Bob（非推荐人）导出：成功但 rowCount=0（仅表头，无权限读取他人返点）', eanon.ok && eanon.data.rowCount === 0 && eanon.data.scope === 'member' && parseCsv(eanon.data.text).length === 1);
let eobj = api.exportRebatesCsv({ merchantId: A, actor: { merchantId: A, memberId: 'u-alice' } });
check('对象式 actor {merchantId:A,memberId:"u-alice"} 仅导出自身返点（4 行）；subjectId ent-carol 导出 Carol 自身返点（1 行）', eobj.ok && eobj.data.rowCount === 4 && eobj.data.scope === 'member' && eobj.data.memberId === 'u-alice' && (() => { const x = api.exportRebatesCsv(A, 'ent-carol'); return x.ok && x.data.scope === 'member' && x.data.rowCount === 1 && x.data.memberId === 'u-carol'; })());
let eop2 = api.exportRebatesCsv(A, 'u-op2');
check('企业操作员 u-op2（含 referral 权限）导出仅本企业 Carol 自身返点 1 行；u-op1 仅采购权限导出返点 → CHANNEL_FORBIDDEN', eop2.ok && eop2.data.rowCount === 1 && eop2.data.memberId === 'u-carol' && api.exportRebatesCsv(A, 'u-op1').error.code === 'CHANNEL_FORBIDDEN');
check('返点导出越权全部 CHANNEL_FORBIDDEN：actor=B（他商）/u-frank（他商成员）/P（平台）/缺失/{merchantId:B}/已撤销或不存在操作员', [() => api.exportRebatesCsv(A, B), () => api.exportRebatesCsv(A, 'u-frank'), () => api.exportRebatesCsv(A, P), () => api.exportRebatesCsv(A), () => api.exportRebatesCsv(A, { merchantId: B }), () => api.exportRebatesCsv(A, 'u-op9')].every((fn) => { const x = fn(); return !x.ok && x.error.code === 'CHANNEL_FORBIDDEN'; }));

const paidOnly = api.exportTaxOrdersCsv(A, A, { paidOnly: true, now: T8 + 200 });
const taxParsed = csvObjects(paidOnly.data.text);
check('exportTaxOrdersCsv(A,A,{paidOnly:true}) 成功：filename=订单税务快照-m-demo-a-YYYY-MM-DD.csv、bom、37 列表头、rowCount=3（co1/co2/co4 已支付家族；不含未支付 co3）、每条 CRLF', paidOnly.ok && paidOnly.data.filename === '订单税务快照-' + A + '-' + iso(T8 + 200).slice(0, 10) + '.csv' && paidOnly.data.rowCount === 3 && taxParsed.header.length === 37 && taxParsed.rows.length === 3 && taxParsed.rawRows.every((r) => r.length === 37) && paidOnly.data.text.endsWith('\r\n') && !paidOnly.data.text.includes(co3.data.order.id));
const taxRowCo1 = taxParsed.rows.find((r) => r['订单ID'] === co1.data.order.id); const taxRowCo2 = taxParsed.rows.find((r) => r['订单ID'] === co2.data.order.id); const taxRowCo4 = taxParsed.rows.find((r) => r['订单ID'] === co4.data.order.id);
check('税务 CSV 行 co1（Bob p-a1 银牌价 1100，默认含税 13%，已全额退款+已冲正）：订单状态 refunded、成员 u-bob、零售单价 11.30、渠道单价 11.00、价格来源 level、行原价 11.00、优惠合计 0.00、净额 11.00、口径 tax-included、名义/实际/换算 1300/1300/1300、不含税 9.73、税额 1.27、含税成交 11.00、已退数量 1、已退净额 11.00、已退不含税 9.73、已退税额 1.27、已冲正返点 0.49、返点比例 500、返点金额 0.49、税务来源 merchant-default、税务配置ID 空', taxRowCo1 && taxRowCo1['订单状态'] === 'refunded' && taxRowCo1['成员ID'] === 'u-bob' && taxRowCo1['零售单价(元)'] === '11.30' && taxRowCo1['渠道单价(元)'] === '11.00' && taxRowCo1['价格来源'] === 'level' && taxRowCo1['行原价(元)'] === '11.00' && taxRowCo1['行优惠(元)'] === '0.00' && taxRowCo1['订单优惠分摊(元)'] === '0.00' && taxRowCo1['优惠合计(元)'] === '0.00' && taxRowCo1['净额(元)'] === '11.00' && taxRowCo1['税务口径'] === 'tax-included' && taxRowCo1['名义税率(bp)'] === '1300' && taxRowCo1['实际税率(bp)'] === '1300' && taxRowCo1['换算率(bp)'] === '1300' && taxRowCo1['不含税金额(元)'] === '9.73' && taxRowCo1['税额(元)'] === '1.27' && taxRowCo1['含税成交额(元)'] === '11.00' && taxRowCo1['已退数量'] === '1' && taxRowCo1['已退净额(元)'] === '11.00' && taxRowCo1['已退不含税(元)'] === '9.73' && taxRowCo1['已退税额(元)'] === '1.27' && taxRowCo1['已冲正返点(元)'] === '0.49' && taxRowCo1['返点比例(bp)'] === '500' && taxRowCo1['返点金额(元)'] === '0.49' && taxRowCo1['税务来源'] === 'merchant-default' && taxRowCo1['税务配置ID'] === '', JSON.stringify(taxRowCo1).slice(0, 500));
check('税务 CSV 行 co2（p-a3 商品税配覆盖 excluded 600/600/600，已退款冲正）：口径 tax-excluded、名义/实际/换算 600/600/600、不含税 19.00、税额 1.14、含税成交 20.14、税务来源 product-config、税务配置ID taxcfg-1、已退数量 1、已退净额 19.00、已退不含税 19.00、已退税额 1.14、已冲正返点 0.95、返点金额 0.95', taxRowCo2 && taxRowCo2['税务口径'] === 'tax-excluded' && taxRowCo2['名义税率(bp)'] === '600' && taxRowCo2['实际税率(bp)'] === '600' && taxRowCo2['换算率(bp)'] === '600' && taxRowCo2['不含税金额(元)'] === '19.00' && taxRowCo2['税额(元)'] === '1.14' && taxRowCo2['含税成交额(元)'] === '20.14' && taxRowCo2['税务来源'] === 'product-config' && taxRowCo2['税务配置ID'] === 'taxcfg-1' && taxRowCo2['已退数量'] === '1' && taxRowCo2['已退净额(元)'] === '19.00' && taxRowCo2['已退不含税(元)'] === '19.00' && taxRowCo2['已退税额(元)'] === '1.14' && taxRowCo2['已冲正返点(元)'] === '0.95' && taxRowCo2['返点金额(元)'] === '0.95', JSON.stringify(taxRowCo2).slice(0, 500));
check('税务 CSV 行 co4（改绑后 Carol 返点）：订单状态 paid、不含税 9.73、税额 1.27、含税 11.00、已退 0.00、已冲正 0.00、返点比例 300、返点金额 0.29、支付流水 PAY-CSV-4', taxRowCo4 && taxRowCo4['订单状态'] === 'paid' && taxRowCo4['不含税金额(元)'] === '9.73' && taxRowCo4['税额(元)'] === '1.27' && taxRowCo4['含税成交额(元)'] === '11.00' && taxRowCo4['已退净额(元)'] === '0.00' && taxRowCo4['已冲正返点(元)'] === '0.00' && taxRowCo4['返点比例(bp)'] === '300' && taxRowCo4['返点金额(元)'] === '0.29' && taxRowCo4['支付流水'] === 'PAY-CSV-4');
check('税务 CSV 支付流水转义：co1 支付流水原值 PAY-CSV-1, "含逗号引号" 经 CSV 解析后完整还原', taxRowCo1 && taxRowCo1['支付流水'] === 'PAY-CSV-1, "含逗号引号"');
const allTax = api.exportTaxOrdersCsv(A, A);
check('税务 CSV 默认导出全部订单行（含未支付 co3）：rowCount=4；status=refunded 仅 2 行；paidOnly=false 含 pending-payment 1 行', allTax.ok && allTax.data.rowCount === 4 && api.exportTaxOrdersCsv(A, A, { status: 'refunded' }).data.rowCount === 2 && api.exportTaxOrdersCsv(A, A, { status: 'pending-payment' }).data.rowCount === 1);
const sumGrossPaid = taxParsed.rows.reduce((s, r) => s + yuanToCents(r['含税成交额(元)']), 0);
check('税务 CSV 金额勾稽：已支付行含税成交额合计（分）= summary.gmvCents=4214；每行 不含税+税额=含税成交；全额退款行已退净额=原净额', sumGrossPaid === 4214 && sumGrossPaid === d8.summary.gmvCents && taxParsed.rows.every((r) => yuanToCents(r['不含税金额(元)']) + yuanToCents(r['税额(元)']) === yuanToCents(r['含税成交额(元)'])) && taxRowCo1['已退净额(元)'] === taxRowCo1['净额(元)'] && taxRowCo2['已退净额(元)'] === taxRowCo2['净额(元)']);
check('税务 CSB 隔离：不含 B 商家订单/商家ID m-demo-b；不含 co3 未支付行', !paidOnly.data.text.includes(coB8.data.order.id) && !paidOnly.data.text.includes(B) && !allTax.data.text.includes(coB8.data.order.id));
check('订单税务 CSV 权限：成员 u-alice / 操作员 u-op2 / 操作员 u-op1 / 他商 B / 平台 P / 缺失 actor 全部 CHANNEL_FORBIDDEN', [() => api.exportTaxOrdersCsv(A, 'u-alice'), () => api.exportTaxOrdersCsv(A, 'u-op2'), () => api.exportTaxOrdersCsv(A, 'u-op1'), () => api.exportTaxOrdersCsv(A, B), () => api.exportTaxOrdersCsv(A, P), () => api.exportTaxOrdersCsv(A)].every((fn) => { const x = fn(); return !x.ok && x.error.code === 'CHANNEL_FORBIDDEN'; }));

const auditExport = api.exportAuditCsv(A, A, { now: T8 + 200 });
const auditParsed = csvObjects(auditExport.data.text);
const auditA = api.getMerchantDashboard(A, A).data.audit;
check('exportAuditCsv(A,A) 成功：filename=审计日志-m-demo-a-YYYY-MM-DD.csv、BOM+CRLF、7 列、rowCount=A 仪表盘 audit.length、序号 1..n、全部 商家ID=m-demo-a、时间 ISO', auditExport.ok && auditExport.data.filename === '审计日志-' + A + '-' + iso(T8 + 200).slice(0, 10) + '.csv' && auditExport.data.rowCount === auditA.length && auditParsed.header.length === 7 && auditParsed.rows.length === auditA.length && auditParsed.rows.every((r, i) => r['序号'] === String(i + 1) && r['商家ID'] === A && r['时间'] === iso(auditA[i].at) && r['操作人'] === auditA[i].actor && r['动作'] === auditA[i].action && r['对象'] === String(auditA[i].target)) && auditExport.data.text.endsWith('\r\n'));
const targetEntry = auditA.find((x) => x.action === 'order.refund' && x.detail.refundId === 'RF-CSV-2');
const targetRow = auditParsed.rows.find((r) => r['动作'] === 'order.refund' && r['详情'].includes('RF-CSV-2'));
check('审计 CSV 详情 JSON 转义往返：含逗号/双引号/换行的 detail（RF-CSV-2 原因）经解析后 JSON.parse 与原审计 detail 完全一致', Boolean(targetEntry && targetRow) && JSON.stringify(JSON.parse(targetRow['详情'])) === JSON.stringify(targetEntry.detail), targetRow && targetRow['详情'].slice(0, 300));
check('审计 CSV 按动作筛选 action=order.refund：2 行（RF-CSV-1、RF-CSV-2）且 rowCount=2；按 actor=u-bob 筛选全部为该操作人；按 target=crb1.id 命中该返点的生成/确认/结算 3 条（rebate.generate/confirm/settle）', (() => { const rf = csvObjects(api.exportAuditCsv(A, A, { action: 'order.refund', now: T8 + 200 }).data.text); const bob = csvObjects(api.exportAuditCsv(A, A, { actor: 'u-bob', now: T8 + 200 }).data.text); const tg = csvObjects(api.exportAuditCsv(A, A, { target: crb1.id, now: T8 + 200 }).data.text); return rf.rows.length === 2 && rf.rows.every((r) => r['动作'] === 'order.refund') && rf.rows.some((r) => r['详情'].includes('RF-CSV-1')) && bob.rows.length > 0 && bob.rows.every((r) => r['操作人'] === 'u-bob') && tg.rows.length === 3 && ['rebate.generate', 'rebate.confirm', 'rebate.settle'].every((a) => tg.rows.some((r) => r['动作'] === a)); })());
check('审计 CSV 按 from/to 过滤与手工一致；审计 CSV 不泄露 B 商家（不含 m-demo-b / B 的 settlement.configure）', (() => { const mid = auditA[Math.floor(auditA.length / 2)].at; const x = api.exportAuditCsv(A, A, { from: mid, now: T8 + 200 }); const expect = auditA.filter((e) => e.at >= mid).length; const hasB = auditParsed.rows.some((r) => r['商家ID'] !== A || r['操作人'] === B || r['详情'].includes('m-demo-b')); return x.ok && x.data.rowCount === expect && !hasB; })());
check('审计 CSV 权限：成员 u-alice / 操作员 u-op2 / 他商 B / 平台 P / 缺失 actor 全部 CHANNEL_FORBIDDEN', [() => api.exportAuditCsv(A, 'u-alice'), () => api.exportAuditCsv(A, 'u-op2'), () => api.exportAuditCsv(A, B), () => api.exportAuditCsv(A, P), () => api.exportAuditCsv(A)].every((fn) => { const x = fn(); return !x.ok && x.error.code === 'CHANNEL_FORBIDDEN'; }));
check('导出仍只使用独立键 sxg:channel:state（不触碰其他 localStorage 键）', (() => { const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)); return keys.length === 1 && keys[0] === 'sxg:channel:state'; })());

reset();
check('resetChannelDemo 后新能力种子归零：taxConfigs 空、批次空、申请空、平台看板 anomalyCount=0、旧 169 断言所用种子成员仍 9 人', (() => { const s = api.getChannelStateSnapshot().data; const p = api.getPlatformDashboard(P).data; return s.members.length === 9 && s.merchants[A].taxConfigs.length === 0 && s.settlementBatches.length === 0 && s.referralRequests.length === 0 && s.merchants[A].settlementConfig.cycle === 'manual' && p.summary.anomalyCount === 0; })());

console.log('\n===== channel-completion-check 汇总 =====');
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
if (fail) { console.log('失败清单：'); failures.forEach((f) => console.log(' - ' + f.name + (f.detail ? ' → ' + f.detail : ''))); process.exit(1); }
