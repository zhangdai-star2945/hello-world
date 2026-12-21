/**
 * 需求悬赏单 · 视图构造（D2 多家竞争 / 提案列表）
 * ------------------------------------------------------------------
 * 只做「数据 → 页面可用结构」的纯转换，不读库、不写库。
 * 可见性口径（getBounty 调用）：
 *   · 发起方 → 全部 claim（含各企业提案明细，按价格 / 交付期排序）
 *   · 认领企业 → 只看到自己的 claim（含自己的提案历史与剩余次数）
 *   · 其他人 → 只看到认领家数（不泄露报价）
 */

import {
  CLAIM_STATUS,
  CLAIM_STATUS_LABEL,
  DEMAND_LIMITS,
  PROPOSAL_STATUS,
  PROPOSAL_STATUS_LABEL,
  claimsOf,
  compareProposal,
  proposalsUsedOf,
  rejectionsUsedOf,
} from '../core/demand-bounty.js';

/** 提案计数视图（「已用 2/3」） */
export function quotaOf(claim) {
  const used = proposalsUsedOf(claim);
  const rejected = rejectionsUsedOf(claim);
  return {
    proposalsUsed: used,
    proposalsMax: DEMAND_LIMITS.maxProposals,
    proposalsLeft: Math.max(0, DEMAND_LIMITS.maxProposals - used),
    rejectionsUsed: rejected,
    rejectionsMax: DEMAND_LIMITS.maxRejections,
    rejectionsLeft: Math.max(0, DEMAND_LIMITS.maxRejections - rejected),
    // 两边机会都用完 → 这条 claim 只能被结束（lost）
    exhausted: used >= DEMAND_LIMITS.maxProposals && rejected >= DEMAND_LIMITS.maxRejections,
  };
}

/** claim 摘要（不含提案明细） */
export function claimBrief(claim) {
  const quota = quotaOf(claim);
  return {
    id: claim.id,
    supplierId: claim.supplierId,
    supplierName: claim.supplierName,
    claimedAt: claim.claimedAt,
    status: claim.status,
    statusLabel: CLAIM_STATUS_LABEL[claim.status] || claim.status,
    // task-75：企业需求认领响应/报价/交期/硬性参数达标摘要（旧认领无这些字段 → 默认空，不破坏旧视图）
    qualityResponses: Array.isArray(claim.qualityResponses) ? claim.qualityResponses : [],
    quote: claim.quote && typeof claim.quote === 'object' ? claim.quote : null,
    deliveryDays: claim.deliveryDays === undefined ? null : claim.deliveryDays,
    allHardMet: typeof claim.allHardMet === 'boolean' ? claim.allHardMet : null,
    deviations: Array.isArray(claim.deviations) ? claim.deviations : [],
    certificationsSnapshot: Array.isArray(claim.certificationsSnapshot) ? claim.certificationsSnapshot : [],
    ...quota,
  };
}

/** 提案视图（含状态文案） */
export function proposalView(proposal) {
  return {
    ...proposal,
    statusLabel: PROPOSAL_STATUS_LABEL[proposal.status] || proposal.status,
  };
}

/** claim 明细（含提案列表，提案按「价格 → 交付期」排序，pending 排最前） */
export function claimDetail(claim) {
  const proposals = (Array.isArray(claim.proposals) ? claim.proposals : [])
    .slice()
    .sort((a, b) => {
      const pendingA = a.status === PROPOSAL_STATUS.pending ? 0 : 1;
      const pendingB = b.status === PROPOSAL_STATUS.pending ? 0 : 1;
      if (pendingA !== pendingB) return pendingA - pendingB;
      const byPrice = compareProposal(a, b);
      if (byPrice !== 0) return byPrice;
      return Number(b.at) - Number(a.at);
    })
    .map(proposalView);
  return { ...claimBrief(claim), proposals };
}

/**
 * 需求方看到的 claim 列表：待处理提案（按价格 → 交付期）优先，其次已结束的
 * 展示上限由 DEMAND_LIMITS.claimsVisible（6 家）决定，页面据此折叠「还有 N 家」。
 */
export function requesterClaims(demand) {
  return claimsOf(demand)
    .slice()
    .sort((a, b) => {
      const rank = (claim) => {
        if (claim.status === CLAIM_STATUS.active) return 0;
        if (claim.status === CLAIM_STATUS.won) return 1;
        return 2;
      };
      const ra = rank(a);
      const rb = rank(b);
      if (ra !== rb) return ra - rb;
      const pa = (a.proposals || []).find((item) => item.status === PROPOSAL_STATUS.pending) || null;
      const pb = (b.proposals || []).find((item) => item.status === PROPOSAL_STATUS.pending) || null;
      if (pa && pb) {
        const byPrice = compareProposal(pa, pb);
        if (byPrice !== 0) return byPrice;
      } else if (pa) return -1;
      else if (pb) return 1;
      return Number(a.claimedAt) - Number(b.claimedAt);
    })
    .map(claimDetail);
}

/** 已接受方案（agreed 后页面据此展示成交内容；字段扁平化，页面直接用） */
export function acceptedView(demand) {
  const id = String((demand && demand.agreedProposalId) || '');
  if (!id) return null;
  for (const claim of claimsOf(demand)) {
    const proposal = (claim.proposals || []).find((item) => item && item.id === id);
    if (proposal) {
      return {
        proposalId: proposal.id,
        claimId: claim.id,
        supplierId: claim.supplierId,
        supplierName: claim.supplierName,
        priceCents: proposal.priceCents,
        qty: proposal.qty,
        deliveryDays: proposal.deliveryDays,
        note: proposal.note,
        at: proposal.at,
      };
    }
  }
  return null;
}

export default {
  quotaOf,
  claimBrief,
  proposalView,
  claimDetail,
  requesterClaims,
  acceptedView,
};
