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
import { currentUser, gateView, nowTs, readDemands, viewOf, writeDemands } from './bounty-store.js';
import { claimDetail, proposalView, quotaOf, requesterClaims, acceptedView } from './bounty-views.js';
import { checkEnterpriseEligibility, evaluateProposalMeta, recordDeal, recordProposalMeta } from './governance-api.js';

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

/* ------------------------------------------------------------------ *
 * 二、认领（多家竞争：open 后进入 claimed；claimed/negotiating 下其他人仍可认领）
 * ------------------------------------------------------------------ */

/**
 * 认领：仅 B 端供货侧，且不能认领自己发的。
 */
export async function claimBounty(id) {
  const user = currentUser();
  const who = subjectOf(user);
  const { list, index, target, error } = loadDemand(id);
  if (error) return error;
  const now = nowTs();
  const gate = canAct(who, DEMAND_ACTIONS.claim, gateView(target, now), user && user.id);
  if (!gate.ok) return fail(gate.code, gate.message);
  // 治理层（sidecar）：黑名单禁止；非必需且目标额≥¥10,000 需演示保证金/信用承保
  const eligible = checkEnterpriseEligibility(user.id, id);
  if (!eligible.ok) return fail(eligible.code, eligible.message);

  const from = effectiveStatus(target, now);
  let status = target.status;
  if (from === DEMAND_STATUS.open) {
    const transition = assertTransition(DEMAND_STATUS.open, DEMAND_STATUS.claimed);
    if (transition) return fail(transition.code, transition.message);
    status = DEMAND_STATUS.claimed;
  }

  const claim = {
    id: nextClaimId(target),
    supplierId: user.id,
    supplierName: user.nickname || user.phone || '',
    claimedAt: now,
    status: CLAIM_STATUS.active,
    proposals: [],
    proposalsUsed: 0,
    rejectionsUsed: 0,
  };
  const next = {
    ...target,
    status,
    updatedAt: now,
    claims: claimsOf(target).concat([claim]),
    timeline: (target.timeline || []).concat([
      { at: now, by: user.id, action: 'claimed', note: '供货企业认领：' + claim.supplierName },
    ]),
  };
  const copy = list.slice();
  copy[index] = next;
  writeDemands(copy);
  return ok({ demand: viewOf(next, now), claim: claimDetail(claim) });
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
  const who = subjectOf(user);
  const { list, index, target, error } = loadDemand(demandId);
  if (error) return error;
  const now = nowTs();
  const gate = canAct(who, DEMAND_ACTIONS.propose, gateView(target, now), user && user.id);
  if (!gate.ok) return fail(gate.code, gate.message);
  const eligible = checkEnterpriseEligibility(user.id, demandId);
  if (!eligible.ok) return fail(eligible.code, eligible.message);

  const invalid = validateProposal(payload);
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
    qty: Math.trunc(Number(payload.qty)),
    deliveryDays: Math.trunc(Number(payload.deliveryDays)),
    note: String(payload.note || '').trim().slice(0, DEMAND_LIMITS.proposalNoteMax),
    status: PROPOSAL_STATUS.pending,
  };
  claim.proposals = claim.proposals.concat([proposal]);
  claim.proposalsUsed = Math.max(Number(claim.proposalsUsed) || 0, claim.proposals.length);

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
  // 治理层（sidecar）：成交落账（服务费台账/价格历史/长期协议/用户与企业统计/复核）；不改旧返回结构
  recordDeal({ demand: next, demandId: target.id, proposal, proposalId: proposal.id, claim, merchantId: claim.supplierId || proposal.by, buyerId: user.id, atMs: now });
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
