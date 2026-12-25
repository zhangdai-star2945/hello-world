/**
 * 需求悬赏单 · D2 写入服务：认领 / 提案 / 接受 / 拒绝 / 结束协商
 * ------------------------------------------------------------------
 * 存储：`sxg:demands`（读写与迁移见 bounty-store.js）
 * 契约：与 mock-api 一致，所有方法返回 { ok, data, error }，失败 resolve 不 throw。
 *
 * 用户裁定（2026-12-13 补充）：
 *   ① 多家竞争：一张悬赏单被认领后，其他企业仍可认领并提案，需求方择优
 *   ② 每家企业最多 3 个提案（拒绝后可重提，第 4 次被拒）
 *   ③ 需求方对同一 claim 最多拒绝 3 次；用完后只能接受或置为 lost
 *   ④ 同一 claim 同时只能有 1 个待处理提案
 */

import {
  CLAIM_STATUS,
  CLAIM_STATUS_LABEL,
  DEMAND_ACTIONS,
  DEMAND_LIMITS,
  DEMAND_STATUS,
  PROPOSAL_STATUS,
  assertTransition,
  canAct,
  claimsOf,
  effectiveStatus,
  rejectionsUsedOf,
  subjectOf,
  validateProposal,
} from '../core/demand-bounty.js';
import { currentUser, effectiveSubjectOf, gateView, nowTs, readDemands, viewOf, writeDemands } from './bounty-store.js';
import { claimDetail, proposalView, quotaOf, requesterClaims, acceptedView } from './bounty-views.js';
import { checkEnterpriseEligibility, evaluateProposalMeta, findPendingAbnormalReview, recordDeal, recordProposalMeta, recordStarterCreditUse } from './governance-api.js';
import { pushNotification } from './notifications-api.js';
import { CERT_OPTIONS, normalizeEnterpriseDemand, labelOf } from '../utils/enterprise-demand.js';

const ok = (data) => ({ ok: true, data, error: null });
const fail = (code, message, extra) => ({ ok: false, data: null, error: { code, message, ...(extra || {}) } });

const MESSAGES_BOUNTY = {
  notFound: '需求不存在或已被删除',
};

/* ------------------------------------------------------------------ *
 * 一、编号
 * ------------------------------------------------------------------ */

/** claim 编号：需求编号 + -C序号（同一悬赏单内唯一、可读） */
function nextClaimId(demand) {
  const used = new Set(claimsOf(demand).map((item) => item.id));
  let seq = used.size + 1;
  let id = demand.id + '-C' + seq;
  while (used.has(id)) {
    seq += 1;
    id = demand.id + '-C' + seq;
  }
  return id;
}

/** 提案编号：claim 编号 + -P序号 */
function nextProposalId(claim) {
  const used = new Set((claim.proposals || []).map((item) => item.id));
  let seq = used.size + 1;
  let id = claim.id + '-P' + seq;
  while (used.has(id)) {
    seq += 1;
    id = claim.id + '-P' + seq;
  }
  return id;
}

/** 内部：按 proposalId 找到 claim（发起方操作前定位） */
function locateProposal(demand, proposalId) {
  const id = String(proposalId || '');
  for (const claim of claimsOf(demand)) {
    const proposal = (claim.proposals || []).find((item) => item && item.id === id) || null;
    if (proposal) return { claim, proposal };
  }
  return null;
}

/** 读库 + 定位单据；找不到时返回统一的错误信封 */
function loadDemand(demandId) {
  const list = readDemands();
  const index = list.findIndex((item) => item && item.id === String(demandId));
  if (index < 0) return { list, index, target: null, error: fail('DEMAND_NOT_FOUND', MESSAGES_BOUNTY.notFound) };
  return { list, index, target: list[index], error: null };
}

/* ---------------- task-75：身份 + 企业需求逐项硬性参数响应 / 报价 / 交期 ---------------- */
function claimIdentityErrorLocal(user) {
  if (!user) return { code: 'DEMAND_LOGIN_REQUIRED', message: '请先登录' };
  if (!(user.identity === 'enterprise')) return { code: 'DEMAND_IDENTITY_FORBIDDEN', message: '仅已认证企业供货方可认领需求（请切换为企业身份并具备供货资质）' };
  if (!(user.enterpriseProfile && user.enterpriseProfile.certified === true)) return { code: 'IDENTITY_ENTERPRISE_NOT_CERTIFIED', message: '请先完成企业认证（演示）后再认领需求' };
  if (user.enterpriseProfile.supplyQualified !== true) return { code: 'DEMAND_SUPPLY_QUALIFICATION_REQUIRED', message: '当前企业仅完成采购认证；认领/供货需具备供货资质（演示：企业认证时勾选供货资质或使用预认证供货账号）' };
  return null;
}
/**
 * 校验并归一企业需求认领响应：每条硬性参数必须响应 达标/偏离；偏离必须写说明（≤100 字/项）；
 * 参考参数可选；报价/交期/备注校验沿用 validateProposal（缺省 qty=需求数量、note≤100）。
 */
function validateEnterpriseResponse(demand, user, payload, now) {
  const edm = normalizeEnterpriseDemand(demand.enterpriseDemand || {});
  const params = edm.quality.parameters || [];
  const input = Array.isArray(payload.qualityResponses) ? payload.qualityResponses : [];
  const byIndex = new Map();
  input.forEach((raw) => {
    if (!raw || typeof raw !== 'object') return;
    const idx = Number(raw.paramIndex !== undefined ? raw.paramIndex : raw.index);
    if (Number.isInteger(idx)) byIndex.set(idx, raw);
  });
  const responses = [];
  const problems = [];
  params.forEach((p, index) => {
    const r = byIndex.get(index);
    if (p.hardness === 'hard') {
      if (!r || ['meet', 'deviate'].indexOf(r.status) < 0) { problems.push({ paramIndex: index, name: p.name || ('参数' + (index + 1)), reason: 'missing' }); return; }
      const note = String(r.note || '').trim();
      if (r.status === 'deviate' && !note) { problems.push({ paramIndex: index, name: p.name || ('参数' + (index + 1)), reason: 'deviate-note-required' }); return; }
      if (note.length > 100) { problems.push({ paramIndex: index, name: p.name || ('参数' + (index + 1)), reason: 'note-too-long' }); return; }
      responses.push({ paramIndex: index, name: p.name, direction: p.direction, hardness: 'hard', status: r.status, note });
    } else if (r && ['meet', 'deviate'].indexOf(r.status) >= 0) {
      const note = String(r.note || '').trim().slice(0, 100);
      responses.push({ paramIndex: index, name: p.name, direction: p.direction, hardness: 'reference', status: r.status, note });
    }
  });
  if (problems.length) {
    const first = problems[0];
    const reasonText = first.reason === 'missing' ? '未响应硬性参数「' + first.name + '」' : (first.reason === 'deviate-note-required' ? '偏离项「' + first.name + '」必须填写偏离说明（替代值/原因，≤100 字）' : '偏离说明不超过 100 字（「' + first.name + '」）');
    return { ok: false, code: 'DEMAND_QUALITY_RESPONSE_REQUIRED', message: reasonText, field: 'qualityResponses', problems };
  }
  // 体系/行业认证强制项（按需求方所选；none/other 不拦；演示按供货企业档案声明）
  const required = edm.inspection.certifications.filter((c) => c !== 'none' && c !== 'other');
  const owned = (user.enterpriseProfile && Array.isArray(user.enterpriseProfile.certifications)) ? user.enterpriseProfile.certifications : [];
  const missingCerts = required.filter((c) => owned.indexOf(c) < 0);
  if (missingCerts.length) {
    return { ok: false, code: 'DEMAND_CERT_REQUIRED', message: '未具备需求方要求的认证：' + missingCerts.map((c) => labelOf(CERT_OPTIONS, c)).join('、') + '（演示按企业认证档案声明校验）', field: 'certifications', missingCerts };
  }
  const qty = payload.qty === undefined || payload.qty === null || payload.qty === '' ? demand.targetQty : payload.qty;
  const invalid = validateProposal({ ...payload, qty });
  if (invalid) return { ok: false, code: 'DEMAND_PROPOSAL_INVALID', message: invalid.message, field: invalid.field };
  const hardParams = [];
  params.forEach((p, index) => { if (p.hardness === 'hard') hardParams.push(index); });
  const hardResults = hardParams.map((index) => { const p = params[index]; const r = responses.find((x) => x.paramIndex === index); return { paramIndex: index, name: p.name, direction: p.direction, threshold: p.threshold, min: p.min, max: p.max, unit: p.unit, status: r.status, note: r.note }; });
  const allHardMet = hardResults.every((r) => r.status === 'meet');
  const deviations = hardResults.filter((r) => r.status === 'deviate').map((r) => r.name + '：' + r.note);
  const quote = { priceCents: Math.trunc(Number(payload.priceCents)), qty: Math.trunc(Number(qty)), deliveryDays: Math.trunc(Number(payload.deliveryDays)), note: String(payload.note || '').trim().slice(0, DEMAND_LIMITS.proposalNoteMax), taxIncluded: edm.commercial.priceTaxIncluded === true ? true : (edm.commercial.priceTaxIncluded === false ? false : null), warranty: String(payload.warranty || '').trim().slice(0, 30) };
  return { ok: true, data: { edm, responses, hardResults, allHardMet, deviations, quote, qty, proposalFields: { priceCents: quote.priceCents, qty: quote.qty, deliveryDays: quote.deliveryDays, note: quote.note, taxIncluded: quote.taxIncluded, warranty: quote.warranty, qualityResponses: responses } } };
}

/* ------------------------------------------------------------------ *
 * 二、认领（多家竞争：open 后进入 claimed；claimed/negotiating 下其他人仍可认领）
 * ------------------------------------------------------------------ */

/**
 * 认领：仅 B 端供货侧，且不能认领自己发的。
 */
export async function claimBounty(id, payload = {}) {
  const user = currentUser();
  const identityErr = claimIdentityErrorLocal(user);
  if (identityErr) return fail(identityErr.code, identityErr.message);
  const who = effectiveSubjectOf(user);
  const { list, index, target, error } = loadDemand(id);
  if (error) return error;
  const now = nowTs();
  const gate = canAct(who, DEMAND_ACTIONS.claim, gateView(target, now), user && user.id);
  if (!gate.ok) return fail(gate.code, gate.message);
  // 治理层（sidecar）：黑名单禁止；非必需且目标额≥¥10,000 需演示保证金/信用承保
  const eligible = checkEnterpriseEligibility(user.id, id);
  if (!eligible.ok) return fail(eligible.code, eligible.message);

  const isEnterprise = Boolean(target.enterpriseDemand);
  if (!isEnterprise) {
    // 个人需求认领：沿用旧流程（仅需企业供货方身份；报价/交期可在随后提交方案时填写）
    const from = effectiveStatus(target, now);
    let status = target.status;
    if (from === DEMAND_STATUS.open) {
      const transition = assertTransition(DEMAND_STATUS.open, DEMAND_STATUS.claimed);
      if (transition) return fail(transition.code, transition.message);
      status = DEMAND_STATUS.claimed;
    }
    const claim = {
      id: nextClaimId(target), supplierId: user.id, supplierName: (user.enterpriseProfile && user.enterpriseProfile.enterpriseName) || user.nickname || user.phone || '',
      claimedAt: now, status: CLAIM_STATUS.active, proposals: [], proposalsUsed: 0, rejectionsUsed: 0, qualityResponses: [],
    };
    const next = { ...target, status, updatedAt: now, claims: claimsOf(target).concat([claim]), timeline: (target.timeline || []).concat([{ at: now, by: user.id, action: 'claimed', note: '供货企业认领：' + claim.supplierName }]) };
    const copy = list.slice(); copy[index] = next; writeDemands(copy);
    if (eligible.starterCreditApplied === true) recordStarterCreditUse(user.id, { type: 'claim', refId: claim.id, demandId: target.id, claimId: claim.id, at: now });
    return ok({ demand: { ...viewOf(next, now), claimCount: claimsOf(next).length }, claim: claimDetail(claim) });
  }

  // 企业需求：认领必须逐项硬性参数响应（达标/偏离+说明）+ 报价 + 交期，一次完成并生成首份方案
  const checked = validateEnterpriseResponse(target, user, payload, now);
  if (!checked.ok) return fail(checked.code, checked.message, { field: checked.field, problems: checked.problems || [], missingCerts: checked.missingCerts || [] });
  const resp = checked.data;
  const gov = evaluateProposalMeta({ demand: target, merchantId: user.id, priceCents: resp.proposalFields.priceCents, costCents: payload.costCents === undefined || payload.costCents === null || payload.costCents === '' ? undefined : Number(payload.costCents), atMs: now });
  if (!gov.ok) { const first = gov.errors[0]; return fail(first.code, first.message, { field: first.field || 'priceCents' }); }
  let status = target.status;
  if (effectiveStatus(target, now) === DEMAND_STATUS.open) {
    const step1 = assertTransition(DEMAND_STATUS.open, DEMAND_STATUS.claimed);
    if (step1) return fail(step1.code, step1.message);
    status = DEMAND_STATUS.claimed;
  }
  if (status === DEMAND_STATUS.claimed) {
    const step2 = assertTransition(DEMAND_STATUS.claimed, DEMAND_STATUS.negotiating);
    if (step2) return fail(step2.code, step2.message);
    status = DEMAND_STATUS.negotiating;
  }
  const claimId = nextClaimId(target);
  const proposal = {
    id: claimId + '-P1', at: now, by: user.id, priceCents: resp.proposalFields.priceCents, qty: resp.proposalFields.qty, deliveryDays: resp.proposalFields.deliveryDays,
    note: resp.proposalFields.note, status: PROPOSAL_STATUS.pending,
    qualityResponses: resp.proposalFields.qualityResponses, taxIncluded: resp.proposalFields.taxIncluded, warranty: resp.proposalFields.warranty,
    costCents: gov.costCents === undefined ? null : gov.costCents,
  };
  const claim = {
    id: claimId, supplierId: user.id, supplierName: (user.enterpriseProfile && user.enterpriseProfile.enterpriseName) || user.nickname || user.phone || '',
    claimedAt: now, status: CLAIM_STATUS.active, proposals: [proposal], proposalsUsed: 1, rejectionsUsed: 0,
    qualityResponses: resp.proposalFields.qualityResponses, quote: { priceCents: resp.quote.priceCents, qty: resp.quote.qty, deliveryDays: resp.quote.deliveryDays, taxIncluded: resp.quote.taxIncluded },
    deliveryDays: resp.quote.deliveryDays, allHardMet: resp.allHardMet, deviations: resp.deviations,
    certificationsSnapshot: (user.enterpriseProfile && user.enterpriseProfile.certifications) || [],
  };
  const next = {
    ...target, status, updatedAt: now, claims: claimsOf(target).concat([claim]),
    timeline: (target.timeline || []).concat([
      { at: now, by: user.id, action: 'claimed', note: '企业供货方认领并响应：' + claim.supplierName },
      { at: now, by: user.id, action: 'proposed', note: '提交企业响应方案（报价 + 交期 + 硬性参数逐项响应' + (resp.allHardMet ? '，全部达标' : '，偏离 ' + resp.deviations.length + ' 项') + '）' },
    ]),
  };
  const copy = list.slice(); copy[index] = next; writeDemands(copy);
  recordProposalMeta(target.id, proposal.id, { merchantId: user.id, priceCents: proposal.priceCents, costCents: gov.costCents, marginBp: gov.marginBp, costUndisclosed: gov.costUndisclosed, flags: gov.flags, referencePriceCents: gov.reference ? gov.reference.priceCents : null, atMs: now });
  if (eligible.starterCreditApplied === true) recordStarterCreditUse(user.id, { type: 'claim', refId: claim.id, demandId: target.id, claimId: claim.id, proposalId: proposal.id, at: now });
  return ok({ demand: { ...viewOf(next, now), claimCount: claimsOf(next).length }, claim: claimDetail(claim), proposal: proposalView(proposal), quota: quotaOf(claim), proposalLimit: DEMAND_LIMITS.maxProposals, proposalLeft: Math.max(0, DEMAND_LIMITS.maxProposals - claim.proposalsUsed), mode: 'enterprise-claim' });
}

/* ------------------------------------------------------------------ *
 * 三、提交方案（每家 ≤3 次；同一 claim 只能 1 个 pending）
 * ------------------------------------------------------------------ */

/**
 * 提交方案（企业侧）：只有已认领的企业能提案；每家最多 3 次。
 * 首次提案把单据推进到 negotiating。
 */
export async function submitProposal(demandId, payload = {}) {
  const user = currentUser();
  const identityErr = claimIdentityErrorLocal(user);
  if (identityErr) return fail(identityErr.code, identityErr.message);
  const who = effectiveSubjectOf(user);
  const { list, index, target, error } = loadDemand(demandId);
  if (error) return error;
  const now = nowTs();
  const gate = canAct(who, DEMAND_ACTIONS.propose, gateView(target, now), user && user.id);
  if (!gate.ok) return fail(gate.code, gate.message);
  const eligible = checkEnterpriseEligibility(user.id, demandId);
  if (!eligible.ok) return fail(eligible.code, eligible.message);

  const isEnterprise = Boolean(target.enterpriseDemand);
  const qty = payload.qty === undefined || payload.qty === null || payload.qty === '' ? target.targetQty : payload.qty;
  // §1.7：提案数量不得超过需求数量（防 1 件→1000 件/¥5M 越额提案；历史提案在 accept 时同样重验）
  const qtyNum = Number(qty);
  const demandQty = Math.trunc(Number(target.targetQty));
  if (!Number.isFinite(qtyNum) || !Number.isInteger(qtyNum) || qtyNum <= 0 || qtyNum > demandQty) {
    return fail('DEMAND_PROPOSAL_QTY_EXCEEDED', '提案数量需为不超过需求数量（' + demandQty + ' ' + (target.targetUnit || '件') + '）的正整数；当前 ' + String(qty) + ' 超出/非法；大幅增购请由采购方修改需求或重新发布', { field: 'qty', qty: qtyNum, targetQty: demandQty });
  }
  let enterpriseResp = null;
  if (isEnterprise) {
    const checked = validateEnterpriseResponse(target, user, { ...payload, qty }, now);
    if (!checked.ok) return fail(checked.code, checked.message, { field: checked.field, problems: checked.problems || [], missingCerts: checked.missingCerts || [] });
    enterpriseResp = checked.data;
  }
  const invalid = isEnterprise ? null : validateProposal({ ...payload, qty });
  if (invalid) return fail('DEMAND_PROPOSAL_INVALID', invalid.message, { field: invalid.field });
  // 治理层（sidecar）：必需品成本/毛利护栏 + 近 30 天参考价标记（highPrice / abnormalLow 复核）
  const gov = evaluateProposalMeta({
    demand: target, merchantId: user.id,
    priceCents: Math.trunc(Number(payload.priceCents)),
    costCents: payload.costCents === undefined || payload.costCents === null || payload.costCents === '' ? undefined : Number(payload.costCents),
    atMs: now,
  });
  if (!gov.ok) {
    const first = gov.errors[0];
    return fail(first.code, first.message, { field: first.field || 'priceCents' });
  }

  const claims = claimsOf(target).map((claim) => ({ ...claim, proposals: (claim.proposals || []).slice() }));
  const claimIndex = claims.findIndex((claim) => claim.supplierId === String(user.id));
  const claim = claims[claimIndex];
  const proposal = {
    id: nextProposalId(claim),
    at: now,
    by: user.id,
      priceCents: Math.trunc(Number(payload.priceCents)),
      qty: Math.trunc(Number(qty)),
      deliveryDays: Math.trunc(Number(payload.deliveryDays)),
      note: String(payload.note || '').trim().slice(0, DEMAND_LIMITS.proposalNoteMax),
      status: PROPOSAL_STATUS.pending,
      ...(enterpriseResp ? { qualityResponses: enterpriseResp.proposalFields.qualityResponses, taxIncluded: enterpriseResp.proposalFields.taxIncluded, warranty: enterpriseResp.proposalFields.warranty, costCents: gov.costCents === undefined ? null : gov.costCents } : {}),
  };
  claim.proposals = claim.proposals.concat([proposal]);
  claim.proposalsUsed = Math.max(Number(claim.proposalsUsed) || 0, claim.proposals.length);
  if (enterpriseResp) {
    claim.qualityResponses = enterpriseResp.proposalFields.qualityResponses;
    claim.quote = { priceCents: enterpriseResp.quote.priceCents, qty: enterpriseResp.quote.qty, deliveryDays: enterpriseResp.quote.deliveryDays, taxIncluded: enterpriseResp.quote.taxIncluded };
    claim.deliveryDays = enterpriseResp.quote.deliveryDays;
    claim.allHardMet = enterpriseResp.allHardMet;
    claim.deviations = enterpriseResp.deviations;
  }

  let status = target.status;
  if (effectiveStatus(target, now) === DEMAND_STATUS.claimed) {
    const transition = assertTransition(DEMAND_STATUS.claimed, DEMAND_STATUS.negotiating);
    if (transition) return fail(transition.code, transition.message);
    status = DEMAND_STATUS.negotiating;
  }

  claims[claimIndex] = claim;
  const next = {
    ...target,
    status,
    updatedAt: now,
    claims,
    timeline: (target.timeline || []).concat([
      { at: now, by: user.id, action: 'proposed', note: '提交方案（第 ' + claim.proposalsUsed + '/' + DEMAND_LIMITS.maxProposals + ' 次）' },
    ]),
  };
  const copy = list.slice();
  copy[index] = next;
  writeDemands(copy);
  recordProposalMeta(target.id, proposal.id, {
    merchantId: user.id, priceCents: proposal.priceCents, costCents: gov.costCents, marginBp: gov.marginBp,
    costUndisclosed: gov.costUndisclosed, flags: gov.flags, referencePriceCents: gov.reference ? gov.reference.priceCents : null, atMs: now,
  });
  if (eligible.starterCreditApplied === true) recordStarterCreditUse(user.id, { type: 'proposal', refId: proposal.id, demandId: target.id, claimId: claim.id, proposalId: proposal.id, at: now });
  return ok({
    demand: viewOf(next, now),
    claim: claimDetail(claim),
    proposal: proposalView(proposal),
    quota: quotaOf(claim),
    proposalLimit: DEMAND_LIMITS.maxProposals,
    proposalLeft: Math.max(0, DEMAND_LIMITS.maxProposals - claim.proposalsUsed),
  });
}

/* ------------------------------------------------------------------ *
 * 四、需求方处理：接受 / 拒绝 / 结束协商
 * ------------------------------------------------------------------ */

/**
 * 需求方「接受」某个提案：该 claim → won、其余 claim → lost、悬赏单 → agreed。
 * 其余企业已提交的待处理方案保持原状态（claim 已 lost，页面显示落选、不可再处理）。
 */
export async function acceptProposal(demandId, proposalId) {
  const user = currentUser();
  const who = subjectOf(user);
  const { list, index, target, error } = loadDemand(demandId);
  if (error) return error;
  const now = nowTs();
  const gate = canAct(who, DEMAND_ACTIONS.decide, gateView(target, now), user && user.id);
  if (!gate.ok) return fail(gate.code, gate.message);

  const located = locateProposal(target, proposalId);
  if (!located) return fail('DEMAND_PROPOSAL_NOT_FOUND', '方案不存在或已被删除');
  const { claim, proposal } = located;
  if (claim.status !== CLAIM_STATUS.active) {
    return fail('DEMAND_CLAIM_CLOSED', '该企业的协商已结束（' + (CLAIM_STATUS_LABEL[claim.status] || claim.status) + '）');
  }
  if (proposal.status !== PROPOSAL_STATUS.pending) {
    return fail('DEMAND_NO_PENDING', '这个方案已被处理过了');
  }
  // §1.7：提案数量不得超过需求数量（含历史/并发数据）；价格需为正整数分
  const demandQty = Math.trunc(Number(target.targetQty));
  const proposalQty = Math.trunc(Number(proposal.qty));
  const proposalPrice = Math.trunc(Number(proposal.priceCents));
  if (!Number.isInteger(proposalQty) || proposalQty <= 0 || proposalQty > demandQty) {
    return fail('DEMAND_PROPOSAL_QTY_EXCEEDED', '方案数量非法或超过需求数量（需求 ' + demandQty + '，方案 ' + String(proposal.qty) + '），不能接受；请拒绝该方案并要求供方按需求数量重新报价', { field: 'qty', qty: proposalQty, targetQty: demandQty });
  }
  if (!Number.isFinite(proposalPrice) || proposalPrice <= 0) return fail('DEMAND_PROPOSAL_INVALID', '方案价格非法，不能接受', { field: 'priceCents' });
  // §1.7：异常低价复核 pending 时阻断接受，直到平台 resolveReview 结案
  const pendingReview = findPendingAbnormalReview(target.id, proposal.id);
  if (pendingReview) {
    return fail('GOV_REVIEW_PENDING', '该方案触发异常低价复核（复核编号 ' + pendingReview.id + '，待平台复核）；复核结案前不能接受，请等待平台通过/驳回后再处理', { reviewId: pendingReview.id, demandId: target.id, proposalId: proposal.id });
  }
  // §1.7：接受前按 max(目标额, 实际成交额) 重验供方保证金/启航信用/信用承保额度；不满足拒绝接受
  const supplierId = String(claim.supplierId || proposal.by || '');
  const targetAmountCents = Math.max(0, (Math.trunc(Number(target.targetPriceCents)) || 0) * Math.max(0, demandQty));
  const dealAmountCents = proposalPrice * proposalQty;
  const exposureAmountCents = Math.max(targetAmountCents, dealAmountCents);
  const eligible = checkEnterpriseEligibility({ merchantId: supplierId, demandId: target.id, demand: target, amountCents: exposureAmountCents, atMs: now });
  if (!eligible.ok) {
    return fail(eligible.code || 'GOV_ACCEPT_ELIGIBLE', '接受失败：按目标额与实际成交额孰高（¥' + (exposureAmountCents / 100).toFixed(2) + '）重验供方资质未通过——' + eligible.message, {
      field: 'eligibility', reason: eligible.code || '', exposureAmountCents, targetAmountCents, dealAmountCents, requiredDepositCents: eligible.requiredDepositCents === undefined ? null : eligible.requiredDepositCents, creditGuaranteeActive: eligible.creditGuaranteeActive === true,
    });
  }

  // 状态机：协商中 → 已达成（兼容旧数据里 status 仍停在 claimed 的情况，先补 negotiating 再进 agreed）
  let base = target;
  if (String(base.status) === DEMAND_STATUS.claimed) {
    const step = assertTransition(DEMAND_STATUS.claimed, DEMAND_STATUS.negotiating);
    if (step) return fail(step.code, step.message);
    base = { ...base, status: DEMAND_STATUS.negotiating };
  }
  const transition = assertTransition(base.status, DEMAND_STATUS.agreed);
  if (transition) return fail(transition.code, transition.message);

  const claims = claimsOf(base).map((item) => {
    if (item.id === claim.id) {
      return {
        ...item,
        status: CLAIM_STATUS.won,
        proposals: (item.proposals || []).map((p) => (p.id === proposal.id ? { ...p, status: PROPOSAL_STATUS.accepted } : p)),
      };
    }
    // 其余企业自动落选（待处理方案不消耗需求方的拒绝次数，状态保持原样即可）
    return item.status === CLAIM_STATUS.active ? { ...item, status: CLAIM_STATUS.lost } : item;
  });

  const next = {
    ...base,
    status: DEMAND_STATUS.agreed,
    updatedAt: now,
    claims,
    agreedProposalId: proposal.id,
    timeline: (base.timeline || []).concat([
      { at: now, by: user.id, action: 'proposal-accepted', note: '需求方接受「' + (claim.supplierName || claim.supplierId) + '」的方案' },
      { at: now, by: 'system', action: 'agreed', note: '双方敲定，其余企业自动落选' },
    ]),
  };
  const copy = list.slice();
  copy[index] = next;
  writeDemands(copy);
  // R5：接受仅记 provisional 成交（不进参考价/最终GMV/服务费计提/成交量）；listed交付→买方验收/自动验收/争议裁定后才 finalizeDeal 转正
  recordDeal({ demand: next, demandId: target.id, proposal, proposalId: proposal.id, claim, merchantId: supplierId, buyerId: user.id, atMs: now, provisional: true });
  try {
    pushNotification(supplierId, { type: 'demand-accepted', title: '方案已接受，请生成商品并上传证明', body: '需求「' + target.title + '」已接受你的方案（成交进入 provisional 待履约）；请生成商品并上传合规证明，平台审核上架后进入交付/验收期（演示）。', orderId: target.id }, { now });
  } catch (error) { /* 通知为旁路，不阻断接受 */ }
  return ok({
    demand: viewOf(next, now),
    accepted: acceptedView(next),
    claims: requesterClaims(next),
  });
}

/**
 * 需求方「拒绝」某个提案：该提案 → rejected（可附一句原因），拒绝计数 +1。
 * 上限 3 次（对同一个 claim）：用完后只能接受或结束协商。
 */
export async function rejectProposal(demandId, proposalId, note = '') {
  const user = currentUser();
  const who = subjectOf(user);
  const { list, index, target, error } = loadDemand(demandId);
  if (error) return error;
  const now = nowTs();
  const gate = canAct(who, DEMAND_ACTIONS.decide, gateView(target, now), user && user.id);
  if (!gate.ok) return fail(gate.code, gate.message);

  const located = locateProposal(target, proposalId);
  if (!located) return fail('DEMAND_PROPOSAL_NOT_FOUND', '方案不存在或已被删除');
  const { claim, proposal } = located;
  if (claim.status !== CLAIM_STATUS.active) {
    return fail('DEMAND_CLAIM_CLOSED', '该企业的协商已结束（' + (CLAIM_STATUS_LABEL[claim.status] || claim.status) + '）');
  }
  if (proposal.status !== PROPOSAL_STATUS.pending) {
    return fail('DEMAND_NO_PENDING', '这个方案已被处理过了');
  }
  if (rejectionsUsedOf(claim) >= DEMAND_LIMITS.maxRejections) {
    return fail('DEMAND_REJECTION_LIMIT', '对该企业的拒绝次数已用完（' + DEMAND_LIMITS.maxRejections + '/' + DEMAND_LIMITS.maxRejections + '），只能接受方案或结束协商');
  }

  const reason = String(note || '').trim().slice(0, 60);
  const claims = claimsOf(target).map((item) => {
    if (item.id !== claim.id) return item;
    const proposals = (item.proposals || []).map((p) => (p.id === proposal.id ? { ...p, status: PROPOSAL_STATUS.rejected, reason } : p));
    const rejected = proposals.filter((p) => p.status === PROPOSAL_STATUS.rejected).length;
    const rejectionsUsed = Math.max(Number(item.rejectionsUsed) || 0, rejected);
    const proposalsUsed = Math.max(Number(item.proposalsUsed) || 0, proposals.length);
    // 双方机会都用完时 **不自动落选**：用户口径是「只能接受或置为 lost」，由需求方自己结束
    return { ...item, proposals, proposalsUsed, rejectionsUsed };
  });

  const next = {
    ...target,
    updatedAt: now,
    claims,
    timeline: (target.timeline || []).concat([
      { at: now, by: user.id, action: 'proposal-rejected', note: '需求方拒绝「' + (claim.supplierName || claim.supplierId) + '」的方案' },
    ]),
  };
  const copy = list.slice();
  copy[index] = next;
  writeDemands(copy);
  const updated = claimsOf(next).find((item) => item.id === claim.id) || claim;
  return ok({
    demand: viewOf(next, now),
    claim: claimDetail(updated),
    rejectionsLeft: Math.max(0, DEMAND_LIMITS.maxRejections - rejectionsUsedOf(updated)),
    claimClosed: updated.status === CLAIM_STATUS.lost,
  });
}

/** 需求方「结束某家企业的协商」→ 该 claim 置为 lost（拒绝次数用完后只能用这个出口） */
export async function closeClaim(demandId, claimId) {
  const user = currentUser();
  const who = subjectOf(user);
  const { list, index, target, error } = loadDemand(demandId);
  if (error) return error;
  const now = nowTs();
  const gate = canAct(who, DEMAND_ACTIONS.closeClaim, gateView(target, now), user && user.id);
  if (!gate.ok) return fail(gate.code, gate.message);

  const found = claimsOf(target).find((item) => item.id === String(claimId));
  if (!found) return fail('DEMAND_CLAIM_NOT_FOUND', '认领记录不存在');
  if (found.status !== CLAIM_STATUS.active) {
    return fail('DEMAND_CLAIM_CLOSED', '该企业的协商已结束（' + (CLAIM_STATUS_LABEL[found.status] || found.status) + '）');
  }

  const claims = claimsOf(target).map((item) => (item.id === found.id ? { ...item, status: CLAIM_STATUS.lost } : item));
  const next = {
    ...target,
    updatedAt: now,
    claims,
    timeline: (target.timeline || []).concat([
      { at: now, by: user.id, action: 'claim-closed', note: '需求方结束「' + (found.supplierName || found.supplierId) + '」的协商（落选）' },
    ]),
  };
  const copy = list.slice();
  copy[index] = next;
  writeDemands(copy);
  return ok({ demand: viewOf(next, now), claims: requesterClaims(next) });
}

export const bountyClaimApi = {
  claimBounty,
  submitProposal,
  acceptProposal,
  rejectProposal,
  closeClaim,
};

export default bountyClaimApi;
