/**
 * 平台成本监督 · API（演示平台身份；商家 / 生产经理不可读取）
 * ------------------------------------------------------------------
 * 这是**唯一**返回以下平台侧数据的接口：
 *   · 成本凭证核验队列（待核验 / 已核验 / 已驳回）＋ 通过 / 驳回操作；
 *   · 隐形实际成本估算 suspicious / shadowCostCents / deviationBp / flags（core/cost-intelligence.js，仅参考）；
 *   · 行业基线 belowIndustryBaseline / LOW_BATCH_SUSPECT / SUSPECTED_SPLIT（core/industry-batch-baselines.js）；
 *   · 完工后成本改动档案 postCompletionEdits（仅档案；不重算已锁定补贴）。
 *
 * 权限：显式平台演示 actor `{role:'platform', userId:'u-platform-admin'}`（或字符串 'u-platform-admin' / 'platform'），
 *       或当前登录会话本身是平台演示管理员（user.role==='platform' 或 user.id==='u-platform-admin'）。
 *       普通商家 / 生产经理 / 买家会话不带平台 actor 调用一律 FORBIDDEN。
 * 写操作只改：sxg:factory:batches 的 costEvidence /（一次性）economicsSnapshot / 审计键 sxg:factory:costAudit / 日志。
 * 全部为本地演示能力，不代表真实平台权限或真实打款。
 */
import { STORAGE_KEYS } from '../core/constants.js';
import api from './mock-api.js';
import { local } from './storage.js';
import {
  SMALL_BATCH_POLICY,
  ECONOMICS_PLATFORM_FLAGS,
  COST_EVIDENCE_TYPE_LABEL,
  COST_EVIDENCE_STATUS_LABEL,
  BATCH_ECONOMICS_REASON_LABEL,
  yearOfShanghai,
  computeBatchEconomics,
  summarizeAnnualGuarantee,
  economicsFromSnapshot,
  hasLockedSnapshot,
  supplementSnapshotWithVerifiedCost,
} from '../core/production-economics.js';
import {
  estimateShadowCost, COST_INTELLIGENCE_THRESHOLDS, FLAG_LABEL,
  verifyCostEvidenceAutomatically, EVIDENCE_AUTO_CODES, COST_EVIDENCE_AUTO_LIMITS,
  COST_RISK_STORAGE_KEY, normalizeCostRiskState, applyCostRiskStrike, revokeCostRiskRecord,
  activeRestrictedMerchantIds, activeRestrictionOf, costRiskSummary, shanghaiDayOf,
} from '../core/cost-intelligence.js';
import { INDUSTRY_BASELINE_META, PRODUCT_INDUSTRY_MAP, baselineForProduct, listIndustryBaselines, specPackFor } from '../core/industry-batch-baselines.js';
import { freezeLegacySnapshots, refundStateOfOrder } from './production-api.js';

const ok = (data) => ({ ok: true, data, error: null });
const fail = (code, message, extra) => ({ ok: false, data: null, error: { code, message, ...(extra || {}) } });
const COST_AUDIT_KEY = 'sxg:factory:costAudit';
const MAX_AUDIT = 500;
const positive = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
};

export const PLATFORM_DEMO_ACTOR = Object.freeze({ role: 'platform', userId: 'u-platform-admin', name: '平台管理员（演示）', demo: true });

/** 平台演示身份判定（纯函数；策略与渠道后台 isPlatformActor 同口径） */
export function isPlatformActor(actor) {
  if (actor === undefined || actor === null || actor === '') return false;
  if (typeof actor === 'string') return actor === 'platform' || actor === 'u-platform-admin' || actor === 'platform-demo';
  if (typeof actor === 'object') {
    if (actor.role === 'platform') return true;
    if (!actor.role && actor.userId === 'u-platform-admin') return true;
    return false;
  }
  return false;
}

async function resolvePlatformActor(actor) {
  if (isPlatformActor(actor)) {
    const obj = typeof actor === 'object' ? actor : {};
    return { ok: true, actor: { role: 'platform', userId: String(obj.userId || (typeof actor === 'string' ? actor : 'u-platform-admin')), name: String(obj.name || '平台管理员（演示）') } };
  }
  // 已登录的平台演示管理员身份（不要求额外传 actor）
  try {
    const restored = await api.restoreSession();
    const data = restored && restored.ok ? restored.data : null;
    const user = data && data.session && data.user ? data.user : null;
    if (user && (user.role === 'platform' || user.id === 'u-platform-admin')) {
      return { ok: true, actor: { role: 'platform', userId: String(user.id || 'u-platform-admin'), name: String(user.nickname || '平台管理员（演示）') } };
    }
  } catch (error) { /* 未登录或恢复失败 → 下方拒绝 */ }
  return { error: fail('FORBIDDEN', '仅平台成本监督身份（平台演示 actor 或已登录平台演示管理员）可访问；商家 / 生产经理不可读取成本监督数据') };
}

const readArray = (key) => {
  const raw = local.get(key, []);
  return Array.isArray(raw) ? raw : [];
};
const readCostAudit = () => readArray(COST_AUDIT_KEY).filter((entry) => entry && typeof entry === 'object');

function appendCostAudit(entry) {
  const list = readCostAudit();
  local.set(COST_AUDIT_KEY, [entry, ...list].slice(0, MAX_AUDIT));
}
function appendFactoryLog(entry) {
  const logs = readArray(STORAGE_KEYS.factoryLogs).filter((item) => item && typeof item === 'object');
  const record = {
    id: 'FL' + String(entry.at || 0) + '-cost-' + Math.random().toString(36).slice(2, 6),
    at: entry.at,
    kind: entry.kind,
    orderId: '',
    taskId: '',
    batchId: entry.batchId || '',
    message: entry.message || '',
  };
  local.set(STORAGE_KEYS.factoryLogs, [record, ...logs].slice(0, 200));
}

/** 凭证摘要（平台队列展示用；status 以批次当前记录为准） */
export function evidenceView(evidence) {
  if (!evidence || typeof evidence !== 'object') return null;
  const status = ['pending', 'auto_passed', 'verified', 'rejected'].indexOf(evidence.status) >= 0 ? evidence.status : 'pending';
  const ac = evidence.autoCheck && typeof evidence.autoCheck === 'object' ? evidence.autoCheck : null;
  return {
    type: String(evidence.type || ''),
    typeLabel: COST_EVIDENCE_TYPE_LABEL[evidence.type] || String(evidence.type || ''),
    referenceNo: String(evidence.referenceNo || ''),
    note: String(evidence.note || ''),
    fileName: String(evidence.fileName || ''),
    status,
    statusLabel: COST_EVIDENCE_STATUS_LABEL[status] || '待核验',
    submittedAt: Number(evidence.submittedAt) || 0,
    submittedBy: String(evidence.submittedBy || ''),
    verifiedAt: evidence.verifiedAt ? Number(evidence.verifiedAt) : null,
    verifiedBy: evidence.verifiedBy ? String(evidence.verifiedBy) : '',
    rejectReason: String(evidence.rejectReason || ''),
    // R3 结构化凭证字段
    invoiceNo: String(evidence.invoiceNo || ''),
    issuerName: String(evidence.issuerName || ''),
    invoiceDate: evidence.invoiceDate ? Number(evidence.invoiceDate) : null,
    invoiceDateText: evidence.invoiceDate ? shanghaiDayOf(evidence.invoiceDate) : '',
    amountCents: Number.isFinite(Number(evidence.amountCents)) ? Math.round(Number(evidence.amountCents)) : null,
    quantity: Number.isFinite(Number(evidence.quantity)) ? Number(evidence.quantity) : null,
    unit: String(evidence.unit || ''),
    merchantId: String(evidence.merchantId || evidence.submittedBy || ''),
    merchantName: String(evidence.merchantName || ''),
    submittedByName: String(evidence.submittedByName || ''),
    rejectedBy: String(evidence.rejectedBy || ''),
    // 自动核对结果（仅平台队列完整展示；商家只看到状态与拒绝原因）
    autoCheck: ac ? {
      verdict: String(ac.verdict || ''),
      codes: Array.isArray(ac.codes) ? ac.codes.slice() : [],
      checks: ac.checks && typeof ac.checks === 'object' ? ac.checks : {},
      strikeWorthy: ac.strikeWorthy === true,
      summary: String(ac.summary || ''),
      checkedAt: Number(ac.checkedAt) || null,
    } : null,
  };
}

/* ------------------------------------------------------------------ *
 * R3 · 重复失信成本（sxg:cost:risk）读写 + 自动核对入口
 * ------------------------------------------------------------------ */
export function readCostRiskState() {
  try { return normalizeCostRiskState(local.get(COST_RISK_STORAGE_KEY, null)); } catch (error) { return normalizeCostRiskState(null); }
}
function writeCostRiskState(state) { local.set(COST_RISK_STORAGE_KEY, state); }
export function getActiveRestrictedMerchantIds(now = Date.now()) { return activeRestrictedMerchantIds(readCostRiskState(), now); }
export function getMerchantCostRisk(merchantId, now = Date.now()) {
  const state = readCostRiskState();
  const m = state.merchants[String(merchantId || '')] || null;
  return m ? activeRestrictionOf(m, now) : { restricted: false, restrictedUntil: 0, expired: false, reason: '', annualStrikeCount: 0, annualLimit: COST_EVIDENCE_AUTO_LIMITS.annualStrikeLimit, restrictionDays: COST_EVIDENCE_AUTO_LIMITS.restrictionDays };
}

/** 平台内其他批次已使用的发票号/凭证号（归一后），用于唯一性检查；排除当前批次 */
export function collectExistingInvoiceNos(batches, excludeBatchId) {
  const list = [];
  for (const b of (Array.isArray(batches) ? batches : [])) {
    if (!b || b.batchId === excludeBatchId) continue;
    const ev = b.costEvidence;
    if (!ev || typeof ev !== 'object') continue;
    const key = String(ev.invoiceNo || ev.referenceNo || '').trim();
    if (key) list.push(key);
  }
  return list;
}
/** 计算某批次的隐形估算（与 buildQueue 同口径；仅平台/自动核对内部使用，不下发商家） */
export function shadowForBatch(batch, context = {}) {
  const products = context.products || readArray(STORAGE_KEYS.products);
  const saleBatches = context.saleBatches || readArray(STORAGE_KEYS.saleBatches);
  const batches = context.batches || readArray(STORAGE_KEYS.factoryBatches).filter((b) => b && typeof b === 'object');
  const productById = new Map(products.filter((p) => p && p.id).map((p) => [String(p.id), p]));
  const profile = catalogProfileOf(products, saleBatches);
  const reportedCostCents = positive((batch && batch.costCents) !== undefined ? batch.costCents : (batch && batch.reportedCostCents));
  if (reportedCostCents === null) return null;
  const product = productById.get(String(batch.productId)) || null;
  const priceCents = product ? positive(product.priceCents) : null;
  const catalogCostCents = profile.costByProductId[String(batch.productId)] ?? profile.referenceCostByKey[String(batch.productId) + '#' + String(batch.specId)] ?? null;
  // v3 无凭证不补：同行/同类「已核验成本」只认平台 verified（auto_passed 仅为自动核对建议，不形成可信估算信号）
  const trustedStatuses = ['verified'];
  const verifiedBatches = batches.filter((b) => b && b.costEvidence && trustedStatuses.indexOf(b.costEvidence.status) >= 0 && positive(b.costCents) !== null);
  const verifiedPeerCosts = verifiedBatches.filter((b) => b.batchId !== batch.batchId && String(b.productId) === String(batch.productId)).map((b) => positive(b.costCents)).filter((v) => v !== null);
  const categoryId = product ? String(product.categoryId || '') : '';
  const categoryCostRatios = verifiedBatches.filter((b) => b.batchId !== batch.batchId).map((b) => {
    const p = productById.get(String(b.productId));
    if (!p || !categoryId || String(p.categoryId || '') !== categoryId) return null;
    const price = positive(p.priceCents);
    const c = positive(b.costCents);
    return price !== null && c !== null ? c / price : null;
  }).filter((v) => v !== null && v > 0);
  const estimate = estimateShadowCost({ product, priceCents, catalogCostCents, verifiedPeerCosts, categoryCostRatios, reportedCostCents });
  return estimate;
}
/**
 * 对即将保存的批次成本凭证执行自动核对（读取当前目录/参考成本/其他批次票号/隐形估算；纯计算结果，不写库）
 */
export function assessEvidenceSubmission({ batch, evidence, unitCostCents, qty, now }) {
  const at = Number(now) || Date.now();
  const batches = readArray(STORAGE_KEYS.factoryBatches).filter((b) => b && typeof b === 'object');
  // 注意：保存前 batch 上可能还没有新成本 → 用即将保存的单位成本作为 reported 参与隐形估算交叉核对
  const shadowBatch = { ...(batch || {}), costCents: unitCostCents !== undefined && unitCostCents !== null ? unitCostCents : (batch && batch.costCents) };
  const shadow = shadowForBatch(shadowBatch, { batches });
  const existingInvoiceNos = collectExistingInvoiceNos(batches, batch && batch.batchId);
  const specCalibration = batch ? specPackFor(batch.productId, batch.specId) : null;
  return verifyCostEvidenceAutomatically({
    evidence: evidence || {},
    batch: batch || {},
    unitCostCents,
    qty: qty !== undefined ? qty : (batch && batch.qty),
    shadowCostCents: shadow && shadow.shadowCostCents !== undefined ? shadow.shadowCostCents : null,
    existingInvoiceNos,
    specCalibration,
    merchantName: evidence && evidence.merchantName ? evidence.merchantName : '',
    merchantNames: evidence && Array.isArray(evidence.merchantNames) ? evidence.merchantNames : [],
    now: at,
  });
}
/** 记录一次失信（写入 sxg:cost:risk 并写审计/日志）；返回 applyCostRiskStrike 结果 */
export function recordCostRiskStrike({ evidence, batch, autoCheck, kind, reason, codes, now }) {
  const at = Number(now) || Date.now();
  const ev = evidence && typeof evidence === 'object' ? evidence : {};
  const merchantId = String(ev.merchantId || ev.submittedBy || '').trim();
  if (!merchantId) return { changed: false, skipped: true };
  const state = readCostRiskState();
  const res = applyCostRiskStrike(state, {
    merchantId,
    merchantName: ev.merchantName || '',
    kind: kind || 'auto_fail',
    batchId: batch && batch.batchId ? batch.batchId : '',
    evidenceRefNo: ev.referenceNo || '',
    invoiceNo: ev.invoiceNo || ev.referenceNo || '',
    evidenceSubmittedAt: Number(ev.submittedAt) || 0,
    codes: Array.isArray(codes) ? codes : (autoCheck && Array.isArray(autoCheck.codes) ? autoCheck.codes : []),
    reason: String(reason || (autoCheck && autoCheck.summary) || ''),
    now: at,
  });
  if (res.changed) {
    writeCostRiskState(res.state);
    if (res.record) {
      appendCostAudit({
        at,
        kind: 'cost-risk-strike',
        batchId: batch && batch.batchId ? batch.batchId : '',
        actor: 'system',
        actorRole: 'system',
        demo: true,
        evidenceRefNo: ev.referenceNo || '',
        evidenceType: ev.type || '',
        note: (kind === 'manual_reject' ? '人工驳回/核验虚报' : '证据自动核对失败') + '：' + String(reason || '') + (res.duplicate ? '（同一凭证尝试去重）' : ''),
        strike: { recordId: res.record.id, kind: res.record.kind, codes: res.record.codes, annualStrikeCount: res.annualStrikeCount, triggeredRestriction: res.triggeredRestriction === true, restrictedUntil: res.restrictedUntil || 0 },
      });
    }
  }
  return res;
}

/** 只读收集退款订单键（用于平台队列展示的 economics 与商家口径一致；不写售后） */
function collectRefundKeys() {
  const refundedOrderKeys = new Set();
  for (const key of local.keys()) {
    if (!key.startsWith(STORAGE_KEYS.ordersPrefix)) continue;
    const userId = key.slice(STORAGE_KEYS.ordersPrefix.length);
    const orders = local.get(key, []);
    if (!Array.isArray(orders)) continue;
    for (const order of orders) {
      if (!order || !order.id) continue;
      const state = refundStateOfOrder(order);
      if (state.wholeOrder) refundedOrderKeys.add(String(userId) + '|' + String(order.id));
    }
  }
  return refundedOrderKeys;
}

function catalogProfileOf(products, saleBatches) {
  const costByProductId = {};
  const categoryByProductId = {};
  for (const p of (Array.isArray(products) ? products : [])) {
    if (!p || !p.id) continue;
    categoryByProductId[String(p.id)] = String(p.categoryId || '');
    const c = positive(p.costCents) ?? positive(p.unitCostCents) ?? positive(p.production && p.production.costCents) ?? positive(p.production && p.production.unitCostCents);
    if (c !== null) costByProductId[String(p.id)] = c;
  }
  const referenceCostByKey = {};
  const sales = (Array.isArray(saleBatches) ? saleBatches : []).slice().sort((a, b) => ((Number(a.completedAt) || Number(a.createdAt) || 0) - (Number(b.completedAt) || Number(b.createdAt) || 0)) || String(a.batchId || '').localeCompare(String(b.batchId || '')));
  for (const sb of sales) {
    if (!sb || !sb.productId || !sb.specId) continue;
    const c = positive(sb.costCents);
    if (c !== null) referenceCostByKey[String(sb.productId) + '#' + String(sb.specId)] = c;
  }
  return { costByProductId, categoryByProductId, referenceCostByKey };
}

function buildQueue(actor, now) {
  const products = readArray(STORAGE_KEYS.products);
  const saleBatches = readArray(STORAGE_KEYS.saleBatches);
  const batches = readArray(STORAGE_KEYS.factoryBatches).filter((b) => b && typeof b === 'object');
  const productById = new Map(products.filter((p) => p && p.id).map((p) => [String(p.id), p]));
  const profile = catalogProfileOf(products, saleBatches);
  const refundedOrderKeys = collectRefundKeys();
  const riskState = readCostRiskState();
  const restrictedMerchants = activeRestrictedMerchantIds(riskState, now);
  const baseCtx = {
    now,
    costByProductId: profile.costByProductId,
    referenceCostByKey: profile.referenceCostByKey,
    categoryByProductId: profile.categoryByProductId,
    refundedOrderKeys,
    restrictedMerchants,
  };
  const currentYear = yearOfShanghai(now);

  // —— 1. 经济明细：done 批按锁定快照（退款向下调整），未完工批实时核算 ——
  const summary = summarizeAnnualGuarantee(batches, { ...baseCtx, year: currentYear });
  const rowById = new Map();
  for (const row of summary.batches) rowById.set(row.batchId, row);
  const doneYears = new Set(batches.filter((b) => b.status === 'done').map((b) => {
    const t = Number(b.completedAt) || Number(b.updatedAt) || Number(b.createdAt) || 0;
    return t > 0 ? yearOfShanghai(t) : currentYear;
  }));
  for (const y of doneYears) {
    if (y === currentYear) continue;
    for (const row of summarizeAnnualGuarantee(batches, { ...baseCtx, year: y }).batches) rowById.set(row.batchId, row);
  }
  for (const batch of batches) {
    if (rowById.has(batch.batchId)) continue;
    const t = Number(batch.completedAt) || Number(batch.updatedAt) || Number(batch.createdAt) || 0;
    rowById.set(batch.batchId, computeBatchEconomics(batch, { ...baseCtx, year: t > 0 ? yearOfShanghai(t) : currentYear, annualIndex: 0 }));
  }
  // 平台状态标记：证据被驳回但快照为「未核验」的批次已在 economicsFromSnapshot 中派生 COST_REJECTED
  const econOf = (batch) => rowById.get(batch.batchId) || null;

  // —— 2. 凭证核验队列 ——
  const pending = [];
  const autoPassed = [];
  const verified = [];
  const rejected = [];
  for (const batch of batches) {
    const ev = evidenceView(batch.costEvidence);
    if (!ev) continue;
    const row = econOf(batch);
    const item = {
      batchId: batch.batchId,
      productId: batch.productId,
      specId: batch.specId,
      title: batch.title || '',
      specLabel: batch.specLabel || '',
      batchStatus: batch.status,
      qty: Number(batch.qty) || 0,
      completedAt: Number(batch.completedAt) || 0,
      reportedCostCents: positive(batch.costCents),
      variableCostCents: positive(batch.costCents) !== null && (Number(batch.qty) || 0) > 0 ? Math.round((Number(batch.qty) || 0) * Number(batch.costCents)) : null,
      evidence: ev,
      snapshot: batch.economicsSnapshot && typeof batch.economicsSnapshot === 'object' ? {
        policyVersion: batch.economicsSnapshot.policyVersion,
        reason: batch.economicsSnapshot.reason,
        subsidyCents: batch.economicsSnapshot.subsidyCents,
        netProfitCents: batch.economicsSnapshot.netProfitCents,
        supplementedAt: batch.economicsSnapshot.supplementedAt || null,
      } : null,
      economics: row ? {
        reason: row.reason,
        reasonLabel: row.reasonLabel,
        eligible: row.eligible,
        subsidyCents: row.subsidyCents,
        netProfitCents: row.netProfitCents,
        unitCostCents: row.unitCostCents,
        costSource: row.costSource,
        costTrusted: row.costTrusted,
        annualIndex: row.annualIndex,
      } : null,
      canVerify: ev.status === 'pending' || ev.status === 'auto_passed',
    };
    if (ev.status === 'pending') pending.push(item);
    else if (ev.status === 'auto_passed') autoPassed.push(item);
    else if (ev.status === 'verified') verified.push(item);
    else rejected.push(item);
  }
  pending.sort((a, b) => (a.evidence.submittedAt - b.evidence.submittedAt) || String(a.batchId).localeCompare(String(b.batchId)));
  autoPassed.sort((a, b) => (Number(b.evidence.submittedAt) - Number(a.evidence.submittedAt)) || String(a.batchId).localeCompare(String(b.batchId)));
  verified.sort((a, b) => ((b.evidence.verifiedAt || 0) - (a.evidence.verifiedAt || 0)) || String(a.batchId).localeCompare(String(b.batchId)));
  rejected.sort((a, b) => ((b.evidence.verifiedAt || 0) - (a.evidence.verifiedAt || 0)) || String(a.batchId).localeCompare(String(b.batchId)));

  // —— 3. 隐形成本估算（仅平台；不参与任何结算）——
  const verifiedBatches = batches.filter((b) => b && b.costEvidence && b.costEvidence.status === 'verified' && positive(b.costCents) !== null);
  const suspiciousCosts = [];
  let shadowEvaluatedCount = 0;
  for (const batch of batches) {
    const reportedCostCents = positive(batch.costCents);
    if (reportedCostCents === null) continue;
    const product = productById.get(String(batch.productId)) || null;
    const priceCents = product ? positive(product.priceCents) : null;
    // 目录成本优先；无目录成本时用同商品同规格参考成本（销售批次可信参考，口径同「目录/规格参考成本视为 trusted」）
    const catalogCostCents = profile.costByProductId[String(batch.productId)] ?? profile.referenceCostByKey[String(batch.productId) + '#' + String(batch.specId)] ?? null;
    const verifiedPeerCosts = verifiedBatches
      .filter((b) => b.batchId !== batch.batchId && String(b.productId) === String(batch.productId))
      .map((b) => positive(b.costCents))
      .filter((v) => v !== null);
    const categoryId = product ? String(product.categoryId || '') : '';
    const categoryCostRatios = verifiedBatches
      .filter((b) => b.batchId !== batch.batchId)
      .map((b) => {
        const p = productById.get(String(b.productId));
        if (!p || !categoryId || String(p.categoryId || '') !== categoryId) return null;
        const price = positive(p.priceCents);
        const c = positive(b.costCents);
        return price !== null && c !== null ? c / price : null;
      })
      .filter((v) => v !== null && v > 0);
    const estimate = estimateShadowCost({ product, priceCents, catalogCostCents, verifiedPeerCosts, categoryCostRatios, reportedCostCents });
    if (estimate.shadowCostCents !== null) shadowEvaluatedCount += 1;
    if (!estimate.suspicious) continue;
    const row = econOf(batch);
    suspiciousCosts.push({
      batchId: batch.batchId,
      productId: batch.productId,
      specId: batch.specId,
      title: batch.title || '',
      specLabel: batch.specLabel || '',
      batchStatus: batch.status,
      reportedCostCents,
      shadowCostCents: estimate.shadowCostCents,
      deviationBp: estimate.deviationBp,
      ratio: estimate.ratio,
      suspicious: true,
      flags: estimate.flags,
      flagLabels: estimate.flags.map((flag) => FLAG_LABEL[flag] || flag),
      signals: estimate.signals,
      thresholds: estimate.thresholds,
      evidenceStatus: batch.costEvidence && batch.costEvidence.status ? batch.costEvidence.status : 'none',
      evidenceStatusLabel: COST_EVIDENCE_STATUS_LABEL[batch.costEvidence && batch.costEvidence.status ? batch.costEvidence.status : 'none'],
      evidenceRefNo: batch.costEvidence && batch.costEvidence.referenceNo ? String(batch.costEvidence.referenceNo) : '',
      costTrusted: row ? row.costTrusted === true : false,
      costSource: row ? row.costSource : '',
      subsidyCents: row ? row.subsidyCents : 0,
      reason: row ? row.reason : '',
      note: '隐形估算仅为平台风险观察信号，不是真实成本认定，不进入任何补贴/结算公式；商家不可见。',
    });
  }
  suspiciousCosts.sort((a, b) => Math.abs(b.deviationBp || 0) - Math.abs(a.deviationBp || 0) || String(a.batchId).localeCompare(String(b.batchId)));

  // —— 4. R2 行业基线校准分级：低于校准基线（watch / suspicious） / 待运营校准（未校准） / 疑似拆批（仅平台）——
  const baselineBatches = [];
  const uncalibratedBaselines = [];
  const splitSuspects = [];
  for (const batch of batches) {
    const row = econOf(batch);
    if (!row) continue;
    if (row.suspectedSplit === true && batch.status === 'done') {
      splitSuspects.push({
        batchId: batch.batchId,
        productId: batch.productId,
        specId: batch.specId,
        title: batch.title || '',
        specLabel: batch.specLabel || '',
        qty: row.qty,
        baselineCalibrated: row.baselineCalibrated === true,
        batchBaselineQty: row.batchBaselineQty ?? null,
        lowBatchLevel: row.lowBatchLevel || '',
        flags: row.flags || [],
        relatedLowBatchIds: row.relatedLowBatchIds || [],
        subsidyCents: row.subsidyCents,
        eligible: row.eligible === true,
        capCents: row.capCents,
        completedAt: row.completedAt || null,
        note: row.baselineCalibrated === true
          ? '同商品同规格 7 天内多个低于校准基线的批次（仅平台观察；不单独降 cap，cap 仅由 suspicious 档决定）'
          : '同商品同规格 7 天内多个已完成批次（未校准商品仅作拆批观察，不降 cap；不向商家展示）',
      });
    }
    // 低批分级/待运营校准对未取消的批次均可见（待排产/生产中/已完工），便于平台提前观察；拆批标记仍只对已完工批次
    if (batch.status === 'canceled') continue;
    const common = {
      batchId: batch.batchId,
      productId: batch.productId,
      specId: batch.specId,
      title: batch.title || '',
      specLabel: batch.specLabel || '',
      batchStatus: batch.status,
      qty: row.qty,
      batchBaselineQty: row.batchBaselineQty ?? null,
      batchBaselineUnit: row.batchBaselineUnit || null,
      industryMedianBatchQty: row.industryMedianBatchQty ?? null,
      industryMedianUnit: row.industryMedianUnit || '',
      baselineConversionFactor: row.baselineConversionFactor ?? null,
      baselineConfidence: row.baselineConfidence || '',
      baselineCalibrationNote: row.baselineCalibrationNote || '',
      baselineIndustryId: row.baselineIndustryId,
      baselineIndustryName: row.baselineIndustryName,
      baselineSource: row.baselineSource,
      capCents: row.capCents,
      lowCapCents: row.lowCapCents,
      normalCapCents: row.normalCapCents,
      subsidyCents: row.subsidyCents,
      eligible: row.eligible === true,
      reason: row.reason,
      costTrusted: row.costTrusted === true,
      revenueCents: row.revenueCents,
      completedAt: row.completedAt || null,
      suspectedSplit: row.suspectedSplit === true,
      flags: row.flags || [],
      relatedLowBatchIds: row.relatedLowBatchIds || [],
    };
    if (row.baselineCalibrated === true && row.belowIndustryBaseline === true) {
      baselineBatches.push({
        ...common,
        baselineCalibrated: true,
        belowIndustryBaseline: true,
        lowBatchLevel: row.lowBatchLevel,
        lowBatchRatio: row.lowBatchRatio,
        lowBatchWatch: row.lowBatchWatch === true,
        lowBatchSuspicious: row.lowBatchSuspicious === true,
        lowBatchFlag: row.lowBatchSuspicious === true ? ECONOMICS_PLATFORM_FLAGS.lowBatch : ECONOMICS_PLATFORM_FLAGS.lowBatchWatch,
        note: row.lowBatchLevel === 'suspicious'
          ? '已校准 + 批次量 < 校准基线 50% → suspicious：平台标 LOW_BATCH_SUSPECT，单批 cap 降为 ¥60（仅平台观察信号，公开代理数据，非违规认定；不阻断、不向商家展示）'
          : '已校准 + 批次量在基线 50%~100% 之间 → watch：平台标 LOW_BATCH_WATCH，单批 cap 仍为 ¥120（轻微低于中位不重罚；仅平台观察、不向商家展示）',
      });
    } else if (row.baselineCalibrated === false) {
      uncalibratedBaselines.push({
        ...common,
        baselineCalibrated: false,
        belowIndustryBaseline: false,
        lowBatchLevel: 'uncalibrated',
        lowBatchFlag: ECONOMICS_PLATFORM_FLAGS.uncalibrated,
        note: 'BASELINE_UNCALIBRATED 待运营校准：订单单位「件」与行业中位单位无确证换算（不臆造换算），不参与低批分级、不降 cap（按正常 ¥120 规则）；仅平台观察，不向商家展示。仍做同规格短窗拆批观察。',
      });
    }
  }
  baselineBatches.sort((a, b) => (Number(b.suspectedSplit) - Number(a.suspectedSplit)) || (Number(b.lowBatchSuspicious) - Number(a.lowBatchSuspicious)) || ((b.completedAt || 0) - (a.completedAt || 0)) || String(a.batchId).localeCompare(String(b.batchId)));
  uncalibratedBaselines.sort((a, b) => ((b.completedAt || 0) - (a.completedAt || 0)) || String(a.batchId).localeCompare(String(b.batchId)));
  splitSuspects.sort((a, b) => ((b.completedAt || 0) - (a.completedAt || 0)) || String(a.batchId).localeCompare(String(b.batchId)));

  // —— 5. 完工后成本改动记录（仅档案，不重算）——
  const postCompletionEdits = [];
  for (const batch of batches) {
    const edits = Array.isArray(batch.postCompletionEdits) ? batch.postCompletionEdits : [];
    for (const edit of edits) {
      if (!edit || typeof edit !== 'object') continue;
      postCompletionEdits.push({
        batchId: batch.batchId,
        productId: batch.productId,
        specId: batch.specId,
        title: batch.title || '',
        specLabel: batch.specLabel || '',
        at: Number(edit.at) || 0,
        by: String(edit.by || ''),
        oldCostCents: edit.oldCostCents ?? null,
        newCostCents: edit.newCostCents ?? null,
        deltaCents: edit.deltaCents ?? ((Number(edit.newCostCents) || 0) - (Number(edit.oldCostCents) || 0)),
        costChanged: edit.costChanged === true,
        evidenceChanged: edit.evidenceChanged === true,
        evidence: edit.evidence ? evidenceView(edit.evidence) : null,
        oldEvidence: edit.oldEvidence || null,
        effect: 'archive-only',
        subsidyEffect: 'none',
        snapshotPolicyVersion: edit.snapshotPolicyVersion || '',
        snapshotLockedSubsidyCents: edit.snapshotLockedSubsidyCents ?? (batch.economicsSnapshot ? batch.economicsSnapshot.subsidyCents : null),
        notice: edit.notice || '已完工成本锁定，仅档案更正，不重算已锁定补贴',
        currentEvidenceStatus: batch.costEvidence && batch.costEvidence.status ? batch.costEvidence.status : 'none',
      });
    }
  }
  postCompletionEdits.sort((a, b) => (b.at - a.at) || String(a.batchId).localeCompare(String(b.batchId)));

  // —— 6. 已锁定结算一览（平台审计用）——
  const settlements = batches
    .filter((b) => b.status === 'done')
    .map((batch) => {
      const row = econOf(batch);
      const snap = batch.economicsSnapshot && typeof batch.economicsSnapshot === 'object' ? batch.economicsSnapshot : null;
      return {
        batchId: batch.batchId,
        productId: batch.productId,
        specId: batch.specId,
        title: batch.title || '',
        specLabel: batch.specLabel || '',
        status: batch.status,
        qty: row ? row.qty : Number(batch.qty) || 0,
        year: row ? row.year : null,
        annualIndex: row ? row.annualIndex : 0,
        eligible: row ? row.eligible === true : false,
        reason: row ? row.reason : '',
        reasonLabel: row ? (row.reasonLabel || BATCH_ECONOMICS_REASON_LABEL[row.reason] || row.reason) : '',
        unitCostCents: row ? row.unitCostCents : null,
        costSource: row ? row.costSource : '',
        costTrusted: row ? row.costTrusted === true : false,
        lockedCostEvidenceStatus: snap ? snap.costEvidenceStatus : '',
        currentEvidenceStatus: batch.costEvidence && batch.costEvidence.status ? batch.costEvidence.status : 'none',
        currentEvidenceRefNo: batch.costEvidence && batch.costEvidence.referenceNo ? String(batch.costEvidence.referenceNo) : '',
        revenueCents: row ? row.revenueCents : 0,
        setupFeeCents: row ? row.setupFeeCents : 0,
        preSubsidyProfitCents: row ? row.preSubsidyProfitCents : null,
        subsidyCents: row ? row.subsidyCents : 0,
        lockedSubsidyCents: snap ? Number(snap.subsidyCents) || 0 : 0,
        netProfitCents: row ? row.netProfitCents : null,
        capped: row ? row.capped === true : false,
        refundAdjusted: row ? row.refundAdjusted === true : false,
        refundedRevenueCents: row ? Number(row.refundedRevenueCents) || 0 : 0,
        belowIndustryBaseline: row ? row.belowIndustryBaseline === true : false,
        baselineCalibrated: row ? row.baselineCalibrated === true : false,
        lowBatchLevel: row ? row.lowBatchLevel || '' : '',
        lowBatchRatio: row ? row.lowBatchRatio ?? null : null,
        batchBaselineQty: row ? row.batchBaselineQty ?? null : null,
        industryMedianBatchQty: row ? row.industryMedianBatchQty ?? null : null,
        industryMedianUnit: row ? row.industryMedianUnit || '' : '',
        baselineConversionFactor: row ? row.baselineConversionFactor ?? null : null,
        baselineConfidence: row ? row.baselineConfidence || '' : '',
        capCents: row ? Number(row.capCents) || 0 : 0,
        suspectedSplit: row ? row.suspectedSplit === true : false,
        flagged: row ? row.flags || [] : [],
        evidenceAutoVerdict: batch.costEvidence && batch.costEvidence.autoCheck ? String(batch.costEvidence.autoCheck.verdict || '') : '',
        evidenceAutoCodes: batch.costEvidence && batch.costEvidence.autoCheck && Array.isArray(batch.costEvidence.autoCheck.codes) ? batch.costEvidence.autoCheck.codes.slice() : [],
        snapshotPolicyVersion: snap ? String(snap.policyVersion || '') : '',
        snapshotSource: snap ? String(snap.snapshotSource || '') : '',
        computedAt: snap ? Number(snap.computedAt) || null : null,
        lockedAt: snap ? Number(snap.lockedAt) || null : null,
        supplementedAt: snap && snap.supplementedAt ? Number(snap.supplementedAt) : null,
        supplement: snap && snap.supplement ? snap.supplement : null,
        postCompletionEditCount: Array.isArray(batch.postCompletionEdits) ? batch.postCompletionEdits.length : 0,
        canSupplement: false,
      };
    })
    .sort((a, b) => ((a.year || 0) - (b.year || 0)) || ((a.annualIndex || 0) - (b.annualIndex || 0)) || String(a.batchId).localeCompare(String(b.batchId)));

  const baselineIndustries = listIndustryBaselines();
  const costRisks = costRiskSummary(riskState, now);
  const data = {
    generatedAt: now,
    demo: true,
    actor,
    permission: 'platform-demo',
    notice: '演示平台成本监督：全部为本地演示记账与风险观察信号，不代表真实平台权限、真实成本认定或真实打款。',
    policy: {
      version: SMALL_BATCH_POLICY.version,
      annualGuaranteedBatches: SMALL_BATCH_POLICY.annualGuaranteedBatches,
      setupFeeCents: SMALL_BATCH_POLICY.setupFeeCents,
      perBatchGuaranteeCapCents: SMALL_BATCH_POLICY.perBatchGuaranteeCapCents,
      lowBatchGuaranteeCapCents: SMALL_BATCH_POLICY.lowBatchGuaranteeCapCents,
      splitWindowDays: SMALL_BATCH_POLICY.splitWindowDays,
      splitMinLowBatches: SMALL_BATCH_POLICY.splitMinLowBatches,
      watchMinRatio: SMALL_BATCH_POLICY.watchMinRatio,
      suspiciousBelowRatio: SMALL_BATCH_POLICY.suspiciousBelowRatio,
      evidenceAutoLimits: { ...COST_EVIDENCE_AUTO_LIMITS, codes: EVIDENCE_AUTO_CODES },
      annualStrikeLimit: COST_EVIDENCE_AUTO_LIMITS.annualStrikeLimit,
      restrictionDays: COST_EVIDENCE_AUTO_LIMITS.restrictionDays,
    },
    summary: {
      pendingEvidenceCount: pending.length,
      autoPassedEvidenceCount: autoPassed.length,
      verifiedEvidenceCount: verified.length,
      rejectedEvidenceCount: rejected.length,
      suspiciousCostCount: suspiciousCosts.length,
      overestimatedCount: suspiciousCosts.filter((item) => item.flags.indexOf('COST_OVERESTIMATED') >= 0).length,
      underestimatedCount: suspiciousCosts.filter((item) => item.flags.indexOf('COST_UNDERESTIMATED') >= 0).length,
      shadowEvaluatedCount,
      belowBaselineCount: baselineBatches.length,
      watchBatchCount: baselineBatches.filter((item) => item.lowBatchLevel === 'watch').length,
      suspiciousLowBatchCount: baselineBatches.filter((item) => item.lowBatchLevel === 'suspicious').length,
      uncalibratedBaselineCount: uncalibratedBaselines.length,
      splitSuspectCount: splitSuspects.length,
      restrictedMerchantCount: costRisks.filter((m) => m.restricted).length,
      costRiskStrikeCount: costRisks.reduce((sum, m) => sum + m.annualStrikeCount, 0),
      postCompletionEditCount: postCompletionEdits.length,
      doneBatchCount: settlements.length,
      lockedSubsidyCents: summary.totalSubsidyCents,
      quota: summary.quota,
      usedQuota: summary.usedQuota,
    },
    evidenceQueue: { pending, autoPassed, verified, rejected },
    suspiciousCosts,
    shadowThresholds: { ...COST_INTELLIGENCE_THRESHOLDS, flags: FLAG_LABEL },
    baselineBatches,
    uncalibratedBaselines,
    splitSuspects,
    costRisks,
    postCompletionEdits,
    settlements,
    auditLog: readCostAudit().slice(0, 60),
    baselineMeta: {
      generatedAt: INDUSTRY_BASELINE_META.generatedAt,
      accessedAt: INDUSTRY_BASELINE_META.accessedAt,
      methodologyVersion: INDUSTRY_BASELINE_META.methodologyVersion,
      sourceArtifact: INDUSTRY_BASELINE_META.sourceArtifact,
      limitations: INDUSTRY_BASELINE_META.limitations,
      industryCount: baselineIndustries.length,
      productMappedCount: Object.keys(PRODUCT_INDUSTRY_MAP || {}).length,
      defaultBaseline: baselineForProduct('__unmapped__'),
      calibrationVersion: INDUSTRY_BASELINE_META.calibrationVersion,
      calibratedProducts: INDUSTRY_BASELINE_META.calibratedProducts,
      totalProducts: INDUSTRY_BASELINE_META.totalProducts,
      calibratedSpecs: INDUSTRY_BASELINE_META.calibratedSpecs,
      totalSpecs: INDUSTRY_BASELINE_META.totalSpecs,
      calibrationPrinciples: INDUSTRY_BASELINE_META.calibrationPrinciples || [],
      lowBatchGrading: { watchMinRatio: SMALL_BATCH_POLICY.watchMinRatio, suspiciousBelowRatio: SMALL_BATCH_POLICY.suspiciousBelowRatio, normalCapCents: SMALL_BATCH_POLICY.perBatchGuaranteeCapCents, suspiciousCapCents: SMALL_BATCH_POLICY.lowBatchGuaranteeCapCents, uncalibratedCapCents: SMALL_BATCH_POLICY.perBatchGuaranteeCapCents },
      disclaimer: '公开代理观察信号、非违规认定；未校准商品不参与低批分级、不降 cap（BASELINE_UNCALIBRATED 待运营校准）；绝不自动阻断订单。',
    },
  };
  return data;
}

/**
 * 平台成本监督队列（平台身份专用）
 * @param {object|string} actor 平台演示 actor（{role:'platform'} 等）
 */
export async function getCostSupervisionQueue(actor) {
  const gate = await resolvePlatformActor(actor);
  if (gate.error) return gate.error;
  try {
    // 旧批无快照时首次读取冻结迁移（确定性），确保队列展示的锁定口径与商家侧一致
    await freezeLegacySnapshots();
    return ok(buildQueue(gate.actor, Date.now()));
  } catch (error) {
    return fail('COST_AUDIT_ERROR', '成本监督队列生成失败：' + String((error && error.message) || error));
  }
}

/**
 * 平台核验成本凭证（通过 / 驳回）
 * @param {string} batchId
 * @param {{approve:boolean, note?:string, actor?:object}} options
 *   approve=true：证据 verified；若批次已完工且锁定快照因「证据 pending、无目录/参考成本」为 COST_UNVERIFIED，
 *                  则按快照锁定数据一次性补算保底（写入 supplementedAt，之后不可二次/反复补）。
 *   approve=false：证据 rejected（不补；在保底口径标 COST_REJECTED 并记录原因）。
 */
export async function verifyBatchCostEvidence(batchId, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const gate = await resolvePlatformActor(opts.actor);
  if (gate.error) return gate.error;
  const id = String(batchId || '');
  if (!id) return fail('INVALID_PARAMS', '缺少批次号 batchId', { field: 'batchId' });
  if (typeof opts.approve !== 'boolean') return fail('INVALID_PARAMS', 'approve 必须为布尔值（true 通过 / false 驳回）', { field: 'approve' });
  const approve = opts.approve === true;
  const note = String(opts.note === null || opts.note === undefined ? '' : opts.note).trim().slice(0, 200);
  // 先把旧批快照冻结（若是旧批 pending：迁移会先锁定为 COST_UNVERIFIED，再走下面的一次性补算）
  await freezeLegacySnapshots();
  const batches = readArray(STORAGE_KEYS.factoryBatches).map((b) => (b && typeof b === 'object' ? { ...b } : b));
  const index = batches.findIndex((b) => b && b.batchId === id);
  if (index < 0) return fail('BATCH_NOT_FOUND', '生产批次不存在');
  const batch = batches[index];
  const evidence = batch.costEvidence && typeof batch.costEvidence === 'object' ? batch.costEvidence : null;
  if (!evidence) return fail('COST_EVIDENCE_NOT_FOUND', '该批次尚未提交成本凭证，无法核验');
  if (evidence.status !== 'pending' && evidence.status !== 'auto_passed') {
    return fail('COST_EVIDENCE_ALREADY_DECIDED', '该成本凭证已' + (evidence.status === 'verified' ? '核验通过' : '被驳回') + '，不可重复核验（不会重复补算）', { status: evidence.status });
  }
  const at = Date.now();
  const verifiedBy = gate.actor.userId || 'u-platform-admin';
  // 自动核对结果：新凭证提交时已算好；旧 pending 凭证（上一轮遗留）在此补算并留档
  const autoCheck = evidence.autoCheck && typeof evidence.autoCheck === 'object' ? evidence.autoCheck : assessStoredEvidence(batch, evidence, at);
  const evidenceWithCheck = { ...evidence, autoCheck };
  const nextEvidence = approve
    ? { ...evidenceWithCheck, status: 'verified', verifiedAt: at, verifiedBy, rejectedBy: '', rejectReason: '' }
    : { ...evidenceWithCheck, status: 'rejected', verifiedAt: at, verifiedBy, rejectedBy: 'platform', rejectReason: note || '平台核验未通过' };
  const nextBatch = { ...batch, costEvidence: nextEvidence, updatedAt: at };
  let supplement = null;
  let supplementBlocked = '';
  const merchantId = String(evidence.merchantId || evidence.submittedBy || '').trim();
  const riskAtDecision = getMerchantCostRisk(merchantId, at);
  if (approve && batch.status === 'done' && batch.economicsSnapshot && typeof batch.economicsSnapshot === 'object') {
    const snap = batch.economicsSnapshot;
    const eligibleForSupplement = snap.policyVersion === SMALL_BATCH_POLICY.version
      && snap.reason === 'COST_UNVERIFIED'
      && (snap.costEvidenceStatus === 'pending' || snap.costEvidenceStatus === 'auto_passed')
      && !snap.supplementedAt
      && String(snap.costEvidenceRefNo || '') === String(evidence.referenceNo || '');
    if (eligibleForSupplement && riskAtDecision.restricted) {
      // 限制期内自报成本暂停用于保底：即使人工核验通过凭证，也不按自报成本补算（保持未核验/不补状态）
      supplementBlocked = 'COST_RISK_RESTRICTED';
    } else if (eligibleForSupplement) {
      // 年度序号：同自然年已锁定且仍合格的批次数 + 1（补算不回溯挤占已锁定批次）
      const year = Number(snap.year) || yearOfShanghai(at);
      let used = 0;
      for (const other of batches) {
        if (!other || other.batchId === batch.batchId || other.status !== 'done' || !hasLockedSnapshot(other)) continue;
        const otherYear = Number(other.economicsSnapshot.year) || yearOfShanghai(Number(other.completedAt) || Number(other.updatedAt) || at);
        if (otherYear !== year) continue;
        const row = economicsFromSnapshot(other, {});
        if (row && row.eligible && Number(row.annualIndex) >= 1 && Number(row.annualIndex) <= SMALL_BATCH_POLICY.annualGuaranteedBatches) used = Math.max(used, Number(row.annualIndex));
      }
      const annualIndex = used + 1;
      // v3：补算用「完工时快照锁定的自报批次成本」+ 平台核验通过；优先使用快照锁定的 reportedCostCents，
      // 这样即使完工后商家以同一凭证号改过成本（仅档案更正），补算仍按完工时锁定的批次成本与档位计算，不因事后改成本增加补贴。
      const verifiedCost = positive(snap.reportedCostCents) ?? positive(batch.costCents) ?? positive(evidence.costCents);
      const updatedSnap = verifiedCost === null ? null : supplementSnapshotWithVerifiedCost(snap, verifiedCost, { annualIndex, at, by: verifiedBy });
      if (updatedSnap) {
        nextBatch.economicsSnapshot = updatedSnap;
        supplement = {
          batchId: id,
          at,
          by: verifiedBy,
          once: true,
          fromReason: snap.reason,
          fromSubsidyCents: Number(snap.subsidyCents) || 0,
          toSubsidyCents: updatedSnap.subsidyCents,
          annualIndex: updatedSnap.annualIndex,
          verifiedUnitCostCents: verifiedCost,
          reason: updatedSnap.reason,
        };
      }
    }
  }
  // 平台驳回（含对 auto_passed 的人工否决）→ 记一次失信（同一凭证尝试去重，不重复计数）
  let riskResult = null;
  if (!approve) {
    riskResult = recordCostRiskStrike({
      evidence: evidenceWithCheck,
      batch,
      autoCheck,
      kind: 'manual_reject',
      reason: '平台人工驳回：' + (note || '核验未通过') + '；' + String(autoCheck.summary || ''),
      codes: Array.isArray(autoCheck.codes) ? autoCheck.codes : [],
      now: at,
    });
  }
  batches[index] = nextBatch;
  local.set(STORAGE_KEYS.factoryBatches, batches);
  const derivedRow = nextBatch.economicsSnapshot ? economicsFromSnapshot(nextBatch, {}) : null;
  const auditEntry = {
    at,
    kind: approve ? 'evidence-verified' : 'evidence-rejected',
    batchId: id,
    actor: verifiedBy,
    actorRole: 'platform',
    demo: true,
    evidenceRefNo: evidence.referenceNo || '',
    invoiceNo: evidence.invoiceNo || '',
    evidenceType: evidence.type || '',
    note: approve ? note : nextEvidence.rejectReason,
    autoCheck: { verdict: autoCheck.verdict, codes: autoCheck.codes || [], strikeWorthy: autoCheck.strikeWorthy === true, summary: autoCheck.summary || '' },
    supplement: supplement ? { toSubsidyCents: supplement.toSubsidyCents, annualIndex: supplement.annualIndex, once: true } : null,
    supplementBlocked: supplementBlocked || null,
    risk: riskResult && riskResult.record ? { recordId: riskResult.record.id, kind: riskResult.record.kind, annualStrikeCount: riskResult.annualStrikeCount, triggeredRestriction: riskResult.triggeredRestriction === true, restrictedUntil: riskResult.restrictedUntil || 0 } : null,
  };
  appendCostAudit(auditEntry);
  appendFactoryLog({
    at,
    kind: approve ? 'cost-verified' : 'cost-rejected',
    batchId: id,
    message: approve
      ? '平台成本监督（演示）核验通过批次 ' + id + ' 的成本凭证 ' + (evidence.referenceNo || '') + (supplement ? '，按完工快照一次性补算保底 ' + (supplement.toSubsidyCents / 100).toFixed(2) + ' 元' : (supplementBlocked ? '；商家自报成本受限期内，暂不按自报成本补算' : '；已锁定补贴不变'))
      : '平台成本监督（演示）驳回批次 ' + id + ' 的成本凭证 ' + (evidence.referenceNo || '') + '：' + (nextEvidence.rejectReason || '核验未通过') + '（不发放保底；累计失信 ' + (riskResult ? riskResult.annualStrikeCount : 0) + ' 次' + (riskResult && riskResult.restricted ? '，暂停自报成本用于保底至 ' + shanghaiDayOf(riskResult.restrictedUntil) : '') + '）',
  });
  return ok({
    batchId: id,
    approved: approve,
    actor: verifiedBy,
    decidedAt: at,
    evidence: evidenceView(nextEvidence),
    autoCheck: { verdict: autoCheck.verdict, codes: autoCheck.codes || [], summary: autoCheck.summary || '', strikeWorthy: autoCheck.strikeWorthy === true },
    supplement,
    supplementBlocked: supplementBlocked || null,
    risk: riskResult && riskResult.changed ? { annualStrikeCount: riskResult.annualStrikeCount, restricted: riskResult.restricted === true, restrictedUntil: riskResult.restrictedUntil || 0, triggeredRestriction: riskResult.triggeredRestriction === true, recordId: riskResult.record ? riskResult.record.id : '' } : null,
    batchStatus: nextBatch.status,
    subsidyCents: derivedRow ? Number(derivedRow.subsidyCents) || 0 : 0,
    reason: derivedRow ? derivedRow.reason : null,
    notice: approve
      ? (supplement ? '已核验通过，并按完工快照一次性补算保底（不可二次补算）' : (supplementBlocked ? '已核验通过；但商家处于自报成本限制期，暂不按自报成本补算保底' : '已核验通过；已锁定补贴不变'))
      : '已驳回，不发放保底补贴；原因与失信记录已登记',
    audit: auditEntry,
  });
}

/** 为已存批次凭证补算自动核对（旧 pending 凭证缺 autoCheck 时） */
function assessStoredEvidence(batch, evidence, at) {
  const shadow = shadowForBatch(batch, {});
  return verifyCostEvidenceAutomatically({
    evidence: evidence || {},
    batch: batch || {},
    unitCostCents: positive(batch && batch.costCents),
    qty: batch && batch.qty,
    shadowCostCents: shadow && shadow.shadowCostCents !== undefined ? shadow.shadowCostCents : null,
    existingInvoiceNos: collectExistingInvoiceNos(readArray(STORAGE_KEYS.factoryBatches), batch && batch.batchId),
    specCalibration: batch ? specPackFor(batch.productId, batch.specId) : null,
    merchantName: evidence && evidence.merchantName ? evidence.merchantName : '',
    merchantNames: evidence && Array.isArray(evidence.merchantNames) ? evidence.merchantNames : [],
    now: Number(at) || Date.now(),
  });
}

/**
 * 平台人工撤销一次误判的失信记录（平台身份）
 * @param {string} merchantId
 * @param {string} recordId
 * @param {{actor?:object, note?:string}} options
 */
export async function revokeCostRiskStrike(merchantId, recordId, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const gate = await resolvePlatformActor(opts.actor);
  if (gate.error) return gate.error;
  const mid = String(merchantId || '').trim();
  const rid = String(recordId || '').trim();
  if (!mid || !rid) return fail('INVALID_PARAMS', '缺少 merchantId 或 recordId');
  const at = Date.now();
  const note = String(opts.note || '').trim().slice(0, 200) || '平台人工复核撤销误判';
  const state = readCostRiskState();
  const res = revokeCostRiskRecord(state, { merchantId: mid, recordId: rid, actor: gate.actor.userId || 'u-platform-admin', note, now: at });
  if (res.error) {
    const msg = { MERCHANT_NOT_FOUND: '商家无成本失信记录', RECORD_NOT_FOUND: '失信记录不存在', RECORD_ALREADY_REVOKED: '该失信记录已撤销，无需重复操作' }[res.error] || res.error;
    return fail(res.error, msg);
  }
  writeCostRiskState(res.state);
  const auditEntry = { at, kind: 'cost-risk-revoked', batchId: res.record && res.record.batchId ? res.record.batchId : '', actor: gate.actor.userId || 'u-platform-admin', actorRole: 'platform', demo: true, note: '撤销失信记录 ' + rid + '：' + note, merchantId: mid, recordId: rid, annualStrikeCount: res.annualStrikeCount, restrictedUntil: res.restrictedUntil, restrictionCleared: res.restrictionCleared === true };
  appendCostAudit(auditEntry);
  const rm = res.state.merchants[mid];
  return ok({
    merchantId: mid,
    recordId: rid,
    revoked: true,
    annualStrikeCount: res.annualStrikeCount,
    restrictedUntil: res.restrictedUntil,
    restricted: res.restricted === true,
    restrictionCleared: res.restrictionCleared === true,
    risk: rm ? { merchantId: mid, ...activeRestrictionOf(rm, at), records: rm.records, restrictions: rm.restrictions } : null,
    notice: res.restrictionCleared ? '已撤销该失信记录并解除自报成本限制' : '已撤销该失信记录；当前仍有限制或无需解除',
    audit: auditEntry,
  });
}

/*
 * （旧版重复核验分支已在上方重写为 R3 版本：pending / auto_passed 可核验；
 *   auto_passed 人工确认不触发补算；驳回记失信；pending 通过按快照一次性补算；商家受限期不补算。）
 */
/*
  if (evidence.status !== 'pending') {
    return fail('COST_EVIDENCE_ALREADY_DECIDED', '该成本凭证已' + (evidence.status === 'verified' ? '核验通过' : '被驳回') + '，不可重复核验（不会重复补算）', { status: evidence.status });
  }
  const at = Date.now();
  const verifiedBy = gate.actor.userId || 'u-platform-admin';
  const nextEvidence = approve
    ? { ...evidence, status: 'verified', verifiedAt: at, verifiedBy, rejectReason: '' }
    : { ...evidence, status: 'rejected', verifiedAt: at, verifiedBy, rejectReason: note || '平台核验未通过' };
  const nextBatch = { ...batch, costEvidence: nextEvidence, updatedAt: at };
  let supplement = null;
  if (approve && batch.status === 'done' && batch.economicsSnapshot && typeof batch.economicsSnapshot === 'object') {
    const snap = batch.economicsSnapshot;
    const eligibleForSupplement = snap.policyVersion === SMALL_BATCH_POLICY.version
      && snap.reason === 'COST_UNVERIFIED'
      && snap.costEvidenceStatus === 'pending'
      && !snap.supplementedAt;
    if (eligibleForSupplement) {
      // 年度序号：同自然年已锁定且仍合格的批次数 + 1（补算不回溯挤占已锁定批次）
      const year = Number(snap.year) || yearOfShanghai(at);
      let used = 0;
      for (const other of batches) {
        if (!other || other.batchId === batch.batchId || other.status !== 'done' || !hasLockedSnapshot(other)) continue;
        const otherYear = Number(other.economicsSnapshot.year) || yearOfShanghai(Number(other.completedAt) || Number(other.updatedAt) || at);
        if (otherYear !== year) continue;
        const row = economicsFromSnapshot(other, {});
        if (row && row.eligible && Number(row.annualIndex) >= 1 && Number(row.annualIndex) <= SMALL_BATCH_POLICY.annualGuaranteedBatches) used = Math.max(used, Number(row.annualIndex));
      }
      const annualIndex = used + 1;
      const verifiedCost = positive(batch.costCents) ?? positive(snap.reportedCostCents) ?? positive(evidence.costCents);
      const updatedSnap = verifiedCost === null ? null : supplementSnapshotWithVerifiedCost(snap, verifiedCost, { annualIndex, at, by: verifiedBy });
      if (updatedSnap) {
        nextBatch.economicsSnapshot = updatedSnap;
        supplement = {
          batchId: id,
          at,
          by: verifiedBy,
          once: true,
          fromReason: snap.reason,
          fromSubsidyCents: Number(snap.subsidyCents) || 0,
          toSubsidyCents: updatedSnap.subsidyCents,
          annualIndex: updatedSnap.annualIndex,
          verifiedUnitCostCents: verifiedCost,
          reason: updatedSnap.reason,
        };
      }
    }
  }
  batches[index] = nextBatch;
  local.set(STORAGE_KEYS.factoryBatches, batches);
  const auditEntry = {
    at,
    kind: approve ? 'evidence-verified' : 'evidence-rejected',
    batchId: id,
    actor: verifiedBy,
    actorRole: 'platform',
    demo: true,
    evidenceRefNo: evidence.referenceNo || '',
    evidenceType: evidence.type || '',
    note: approve ? note : nextEvidence.rejectReason,
    supplement: supplement ? { toSubsidyCents: supplement.toSubsidyCents, annualIndex: supplement.annualIndex, once: true } : null,
  };
  appendCostAudit(auditEntry);
  appendFactoryLog({
    at,
    kind: approve ? 'cost-verified' : 'cost-rejected',
    batchId: id,
    message: approve
      ? '平台成本监督（演示）核验通过批次 ' + id + ' 的成本凭证 ' + (evidence.referenceNo || '') + (supplement ? '，按完工快照一次性补算保底 ' + (supplement.toSubsidyCents / 100).toFixed(2) + ' 元' : '；已锁定补贴不变')
      : '平台成本监督（演示）驳回批次 ' + id + ' 的成本凭证 ' + (evidence.referenceNo || '') + '：' + (nextEvidence.rejectReason || '核验未通过') + '（不发放保底）',
  });
  return ok({
    batchId: id,
    approved: approve,
    actor: verifiedBy,
    decidedAt: at,
    evidence: evidenceView(nextEvidence),
    supplement,
    batchStatus: nextBatch.status,
    subsidyCents: nextBatch.economicsSnapshot ? Number(nextBatch.economicsSnapshot.subsidyCents) || 0 : 0,
    reason: nextBatch.economicsSnapshot ? nextBatch.economicsSnapshot.reason : null,
    notice: approve
      ? (supplement ? '已核验通过，并按完工快照一次性补算保底（不可二次补算）' : '已核验通过；已锁定补贴不变')
      : '已驳回，不发放保底补贴；原因已记录',
    audit: auditEntry,
  });
}*/

/** 读审计流水（平台身份） */
export async function getCostAuditLog(actor) {
  const gate = await resolvePlatformActor(actor);
  if (gate.error) return gate.error;
  return ok({ entries: readCostAudit(), demo: true });
}

export const costAuditApi = { getCostSupervisionQueue, verifyBatchCostEvidence, revokeCostRiskStrike, getCostAuditLog, readCostRiskState, isPlatformActor, PLATFORM_DEMO_ACTOR };
export default costAuditApi;
