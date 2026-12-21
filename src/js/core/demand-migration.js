/**
 * 需求悬赏单 · 数据结构迁移（旧单对象 claim → 新数组 claims[]）
 * ------------------------------------------------------------------
 * 用户裁定（2026-12-13）：读取时若发现旧结构 `claim`（单对象）→ 自动转成
 *   `claims: [ { ...旧对象, proposals: [], status: 'active' } ]`，**旧数据不能丢**；写回时只写新结构。
 *
 * 纯函数、零副作用：api 层在 readDemands() 里调用（见 api/bounty-store.js）。
 */

import {
  CLAIM_STATUS,
  DEMAND_LIMITS,
  PROPOSAL_STATUS,
} from './demand-constants.js';

/**
 * 单条提案归一。
 * 兼容设计稿 §4.1 的旧形态（`accepted: boolean`）：true → accepted，false → rejected。
 */
export function normalizeProposal(input, index) {
  if (!input || typeof input !== 'object') return null;
  const legacyAccepted = typeof input.accepted === 'boolean' ? input.accepted : null;
  let status = String(input.status || '');
  if ([PROPOSAL_STATUS.pending, PROPOSAL_STATUS.accepted, PROPOSAL_STATUS.rejected].indexOf(status) < 0) {
    status = legacyAccepted === null
      ? PROPOSAL_STATUS.pending
      : (legacyAccepted ? PROPOSAL_STATUS.accepted : PROPOSAL_STATUS.rejected);
  }
  return {
    ...input,
    id: String(input.id || 'P' + (index + 1)),
    at: Number(input.at || input.createdAt) || 0,
    by: String(input.by || ''),
    priceCents: Math.trunc(Number(input.priceCents) || 0),
    qty: Math.trunc(Number(input.qty) || 0),
    deliveryDays: Math.trunc(Number(input.deliveryDays !== undefined ? input.deliveryDays : input.leadDays) || 0),
    note: String(input.note || '').slice(0, DEMAND_LIMITS.proposalNoteMax),
    // 被拒原因（需求方可选填；页面「我的提案历史」里显示在被拒方案下方）
    reason: String(input.reason || '').slice(0, 60),
    status,
    // task-75：企业需求认领响应随提案保存（旧提案无这些字段 → 默认空，不影响旧逻辑）
    qualityResponses: normalizeQualityResponses(input.qualityResponses),
    taxIncluded: typeof input.taxIncluded === 'boolean' ? input.taxIncluded : null,
    warranty: String(input.warranty || '').slice(0, 30),
    costCents: input.costCents === undefined || input.costCents === null || input.costCents === '' || !Number.isFinite(Number(input.costCents)) ? null : Math.trunc(Number(input.costCents)),
  };
}

/** 逐项质量响应归一（paramIndex 对应需求 parameters 下标） */
export function normalizeQualityResponses(list) {
  return (Array.isArray(list) ? list : []).map((raw, index) => {
    const r = raw && typeof raw === 'object' ? raw : {};
    const idx = Number(r.paramIndex !== undefined ? r.paramIndex : r.index);
    const status = r.status === 'meet' || r.status === 'deviate' ? r.status : '';
    return {
      paramIndex: Number.isInteger(idx) ? idx : index,
      name: String(r.name || '').slice(0, 40),
      direction: String(r.direction || '').slice(0, 10),
      hardness: r.hardness === 'hard' ? 'hard' : (r.hardness === 'reference' ? 'reference' : ''),
      status, note: String(r.note || '').trim().slice(0, 100),
    };
  }).filter((item) => item.status || item.name);
}

/**
 * 单条 claim 归一：补齐 id / proposals / status / 双计数。
 * 计数口径（防越界）：`proposalsUsed` = 历史提案总数；`rejectionsUsed` = 被拒次数。
 * 两者都**不得小于**数组里实际条数（旧数据 / 手工改库也不会把机会算少）。
 */
export function normalizeClaim(input, index) {
  const claim = input && typeof input === 'object' ? input : {};
  const proposals = (Array.isArray(claim.proposals) ? claim.proposals : [])
    .map((item) => normalizeProposal(item))
    .filter(Boolean);
  const rejected = proposals.filter((item) => item.status === PROPOSAL_STATUS.rejected).length;
  const status = [CLAIM_STATUS.active, CLAIM_STATUS.won, CLAIM_STATUS.lost].indexOf(String(claim.status)) >= 0
    ? String(claim.status)
    : CLAIM_STATUS.active;
  return {
    ...claim,
    id: String(claim.id || 'C' + (index + 1)),
    supplierId: String(claim.supplierId || ''),
    supplierName: String(claim.supplierName || ''),
    claimedAt: Number(claim.claimedAt) || 0,
    status,
    proposals,
    // 双计数显式落库（页面要显示「已用 2/3」），同时保证不少于实际条数
    proposalsUsed: Math.max(Number(claim.proposalsUsed) || 0, proposals.length),
    rejectionsUsed: Math.max(Number(claim.rejectionsUsed) || 0, rejected),
    qualityResponses: normalizeQualityResponses(claim.qualityResponses),
    quote: claim.quote && typeof claim.quote === 'object' ? claim.quote : null,
    deliveryDays: Number.isFinite(Number(claim.deliveryDays)) ? Math.trunc(Number(claim.deliveryDays)) : null,
    allHardMet: typeof claim.allHardMet === 'boolean' ? claim.allHardMet : null,
    deviations: Array.isArray(claim.deviations) ? claim.deviations.map(String) : [],
  };
}

/**
 * 悬赏单结构迁移（**纯函数**）：旧的 `claim` 单对象 → `claims: [ {...旧对象, proposals: [], status: 'active'} ]`
 * @param {object} raw 存储里的原始记录
 * @returns {{demand: object, migrated: boolean}} migrated=true 表示读到了旧结构 / 字段不齐，需要落库成新结构
 */
export function migrateDemand(raw) {
  const source = raw && typeof raw === 'object' ? raw : null;
  if (!source) return { demand: raw, migrated: false };

  const claims = (Array.isArray(source.claims) ? source.claims : []).map((item, index) => normalizeClaim(item, index));
  let migrated = false;

  // ① 旧结构：单个 claim 对象（D1 的写法）
  if (source.claim && typeof source.claim === 'object' && !Array.isArray(source.claim)) {
    migrated = true;
    const legacy = source.claim;
    const supplierId = String(legacy.supplierId || '');
    const exists = supplierId && claims.some((item) => item.supplierId === supplierId);
    if (!exists) {
      claims.push(normalizeClaim({ ...legacy, proposals: [], status: CLAIM_STATUS.active }, claims.length));
    }
  }

  // ② 旧结构：顶层 proposals（设计稿 §4.1 遗留，D1 恒为空数组；有内容就并入第一条 claim，别丢）
  if (Array.isArray(source.proposals) && source.proposals.length) {
    migrated = true;
    const legacyProposals = source.proposals.map((item, index) => normalizeProposal(item, index)).filter(Boolean);
    if (!claims.length) {
      claims.push(normalizeClaim({ supplierId: '', supplierName: '', claimedAt: source.createdAt, proposals: legacyProposals }, 0));
    } else {
      const target = claims[0];
      target.proposals = target.proposals.concat(legacyProposals);
      target.proposalsUsed = Math.max(target.proposalsUsed, target.proposals.length);
    }
  }

  // ③ claim 字段本身存在（哪怕已迁移过）或 claims 字段不齐 → 需要写回新结构
  if ('claim' in source || 'proposals' in source) migrated = true;
  if (!Array.isArray(source.claims)) migrated = true;

  const demand = { ...source, claims };
  // task-75 Q12-B：旧数据（无 demandType / requesterIdentity）全部归为个人需求；旧需求字段/认领/提案/时间线原样保留
  if (!source.demandType) { demand.demandType = 'personal'; migrated = true; }
  if (!source.requesterIdentity) { demand.requesterIdentity = source.demandType === 'enterprise' ? 'enterprise' : 'personal'; migrated = true; }
  // 新企业需求草稿/旧数据缺失 enterpriseDemand 时保持 undefined/原样；详情按 personal 渲染不报错
  // 写回时只写新结构：旧字段一律丢弃（数据已并入 claims，不会丢）
  delete demand.claim;
  delete demand.proposals;
  return { demand, migrated };
}

export default { normalizeProposal, normalizeClaim, normalizeQualityResponses, migrateDemand };
