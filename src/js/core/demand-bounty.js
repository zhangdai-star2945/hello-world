/**
 * 需求悬赏单 · 领域模型（D1 状态机 + D2 多家竞争 / 提案协商）
 * ------------------------------------------------------------------
 * ⚠️ 命名：本模块是「需求悬赏单」，**与 core/demand.js（P0 需求预测）无关**，
 *    存储键 `sxg:demands` 也由 bounty-store / bounty-api 独占。
 *
 * 本文件是这一族的**唯一对外入口**（历史 import 路径不变）：
 *   ① 常量 / 枚举 / 上限 → core/demand-constants.js（这里 `export *` 转发）
 *   ② 旧结构迁移（claim → claims[]）→ core/demand-migration.js（转发）
 *   ③ 校验与排序 → core/demand-validation.js（转发）
 *   ④ 本文件：状态机 / 权限矩阵 / claim-proposal 读取小工具 / 过期与响应提示
 *
 * 纯函数、零依赖（不碰 window / document / localStorage / Date.now 以外的时间源）：
 * 需要「现在」的地方一律由调用方传 `now`。
 */

import {
  CLAIM_STATUS,
  CLAIM_STATUS_LABEL,
  CLAIMABLE_STATUS,
  DEMAND_ACTIONS,
  DEMAND_LIMITS,
  DEMAND_PRODUCT_ORIGIN,
  DEMAND_PRODUCT_STATUS,
  DEMAND_STATUS,
  DEMAND_STATUS_LABEL,
  DEMAND_TRANSITIONS,
  DEMAND_UNITS,
  DEMO_REVIEWER_NOTE,
  PROPOSABLE_STATUS,
  PROPOSAL_STATUS,
  SELLER_TYPE_ENTERPRISE,
  SUBJECTS,
  TERMINAL_STATUS,
} from './demand-constants.js';
import { migrateDemand } from './demand-migration.js';
import { compareProposal, expiresAtOf, validateDraft, validateProposal } from './demand-validation.js';

export * from './demand-constants.js';
export { migrateDemand, normalizeClaim, normalizeProposal } from './demand-migration.js';
export { compareProposal, expiresAtOf, validateDraft, validateProposal } from './demand-validation.js';

/* ------------------------------------------------------------------ *
 * 一、主体推导（权限判断的唯一入口）
 * ------------------------------------------------------------------ */

/**
 * 从会话用户推导「主体类型」——**权限判断的唯一入口**
 * 兼容既有角色：`role === 'factory'` 视作供货侧（生产经理 = 供货企业）。
 * 若用户带 `accountType:'business'` + `businessSide`，则以它为准（为将来采购账号预留）。
 */
export function subjectOf(user) {
  const item = user || {};
  if (!item.id && !item.userId && !item.phone) return SUBJECTS.guest;
  if (item.accountType === 'platform' || item.role === 'platform') return SUBJECTS.platform;
  if (item.accountType === 'business') {
    return item.businessSide === 'supply' ? SUBJECTS.supply : SUBJECTS.procure;
  }
  if (item.role === 'factory') return SUBJECTS.supply;
  return SUBJECTS.consumer;
}

/**
 * 是否平台审核方。
 * ⚠️ 演示环境只有 shopper / factory 两个账号，用户裁定：**生产经理兼任平台审核**，
 *    不新建 admin 登录账号；页面上必须标注「演示环境：审核由生产经理兼任」。
 */
export function isReviewer(user) {
  const item = user || {};
  if (!item.id && !item.userId && !item.phone) return false;
  return item.accountType === 'platform' || item.role === 'platform' || item.role === 'factory';
}

/* ------------------------------------------------------------------ *
 * 二、claim / proposal 读取小工具（纯函数）
 * ------------------------------------------------------------------ */

/** 全部 claim（过滤异常项） */
export function claimsOf(demand) {
  const list = demand && Array.isArray(demand.claims) ? demand.claims : [];
  return list.filter((item) => item && typeof item === 'object');
}

/** 某供应商在这张悬赏单下的 claim（含已落选，供页面显示历史） */
export function claimOfSupplier(demand, supplierId) {
  const id = String(supplierId || '');
  if (!id) return null;
  return claimsOf(demand).find((item) => item.supplierId === id) || null;
}

export function claimById(demand, claimId) {
  const id = String(claimId || '');
  if (!id) return null;
  return claimsOf(demand).find((item) => item.id === id) || null;
}

/** 某条 claim 当前待处理的提案（同一 claim 同时最多 1 个） */
export function pendingProposalOf(claim) {
  const list = claim && Array.isArray(claim.proposals) ? claim.proposals : [];
  return list.find((item) => item && item.status === PROPOSAL_STATUS.pending) || null;
}

/** 全单已接受的提案（agreed 后指向它） */
export function acceptedProposalOf(demand) {
  const id = String((demand && demand.agreedProposalId) || '');
  if (!id) return null;
  for (const claim of claimsOf(demand)) {
    const found = (claim.proposals || []).find((item) => item && item.id === id) || null;
    if (found) return { claim, proposal: found };
  }
  return null;
}

/** 企业侧已用提案次数 */
export function proposalsUsedOf(claim) {
  const list = claim && Array.isArray(claim.proposals) ? claim.proposals : [];
  return Math.max(Number(claim && claim.proposalsUsed) || 0, list.length);
}

/** 需求方对该 claim 已用拒绝次数 */
export function rejectionsUsedOf(claim) {
  const list = claim && Array.isArray(claim.proposals) ? claim.proposals : [];
  const rejected = list.filter((item) => item && item.status === PROPOSAL_STATUS.rejected).length;
  return Math.max(Number(claim && claim.rejectionsUsed) || 0, rejected);
}

/* ------------------------------------------------------------------ *
 * 三、状态机
 * ------------------------------------------------------------------ */

/**
 * 状态机：from → to 是否合法（纯函数）
 * 非法组合返回 false，绝不静默通过。
 */
export function canTransition(from, to) {
  const list = DEMAND_TRANSITIONS[String(from)];
  if (!list) return false;
  return list.indexOf(String(to)) >= 0;
}

/**
 * 断言式流转：合法返回 null，非法返回 { code, message }
 * @returns {{code:string,message:string}|null}
 */
export function assertTransition(from, to) {
  if (canTransition(from, to)) return null;
  const allowed = DEMAND_TRANSITIONS[String(from)];
  if (!allowed) {
    return { code: 'DEMAND_BAD_FROM', message: '未知的需求状态：' + String(from) };
  }
  return {
    code: 'DEMAND_BAD_TRANSITION',
    message: '不允许从「' + (DEMAND_STATUS_LABEL[from] || from) + '」流转到「' + (DEMAND_STATUS_LABEL[to] || to) + '」',
  };
}

/* ------------------------------------------------------------------ *
 * 四、权限矩阵
 * ------------------------------------------------------------------ */

function deny(code, message) {
  return { ok: false, code, message };
}

/**
 * 权限矩阵（纯函数）：主体 × 动作 × 单据
 * @param {string} subject SUBJECTS 之一
 * @param {string} action DEMAND_ACTIONS 之一
 * @param {object|null} [demand] 目标单据（publish / view 可传 null）
 * @param {string} [userId] 当前用户 id（用于「不能认领自己发的」等归属判断）
 * @returns {{ok:boolean, code?:string, message?:string}}
 */
export function canAct(subject, action, demand, userId) {
  const who = String(subject || SUBJECTS.guest);
  const act = String(action || '');
  const label = (status) => DEMAND_STATUS_LABEL[status] || status;

  if (act === DEMAND_ACTIONS.view) {
    // 查看广场对所有人开放（含未登录）
    return { ok: true };
  }

  if (act === DEMAND_ACTIONS.publish) {
    if (who === SUBJECTS.consumer || who === SUBJECTS.procure) return { ok: true };
    if (who === SUBJECTS.supply) {
      return deny('DEMAND_FORBIDDEN', '供货企业不能发布需求悬赏单，请由采购方发布');
    }
    if (who === SUBJECTS.platform) {
      return deny('DEMAND_FORBIDDEN', '平台账号不发布需求悬赏单');
    }
    return deny('DEMAND_LOGIN_REQUIRED', '请先登录后再发布需求');
  }

  if (act === DEMAND_ACTIONS.claim) {
    if (who !== SUBJECTS.supply) {
      return deny('DEMAND_FORBIDDEN', '只有供货企业可以认领需求悬赏单');
    }
    if (!demand) return deny('DEMAND_NOT_FOUND', '需求不存在');
    if (userId && String(demand.requesterId) === String(userId)) {
      return deny('DEMAND_SELF_CLAIM', '不能认领自己发布的需求');
    }
    const status = String(demand.status);
    if (CLAIMABLE_STATUS.indexOf(status) < 0) {
      return deny('DEMAND_STATE_CONFLICT', '当前状态「' + label(status) + '」不可认领');
    }
    const claims = claimsOf(demand);
    if (userId && claims.some((item) => item.supplierId && item.supplierId === String(userId))) {
      return deny('DEMAND_ALREADY_CLAIMED', '你已认领该需求，可直接提交方案（多家竞争，需求方择优）');
    }
    if (claims.length >= DEMAND_LIMITS.claimsMax) {
      return deny('DEMAND_CLAIMS_FULL', '该需求认领企业已达上限（' + DEMAND_LIMITS.claimsMax + ' 家）');
    }
    return { ok: true };
  }

  if (act === DEMAND_ACTIONS.cancel) {
    if (!demand) return deny('DEMAND_NOT_FOUND', '需求不存在');
    if (!userId || String(demand.requesterId) !== String(userId)) {
      return deny('DEMAND_FORBIDDEN', '只有发起方可以取消该需求');
    }
    if (TERMINAL_STATUS.indexOf(demand.status) >= 0) {
      return deny('DEMAND_STATE_CONFLICT', '当前状态「' + label(demand.status) + '」不可取消');
    }
    return { ok: true };
  }

  if (act === DEMAND_ACTIONS.propose) {
    if (who !== SUBJECTS.supply) {
      return deny('DEMAND_FORBIDDEN', '只有已认领该需求的供货企业可以提交方案');
    }
    if (!demand) return deny('DEMAND_NOT_FOUND', '需求不存在');
    if (!userId) return deny('DEMAND_LOGIN_REQUIRED', '请先登录');
    const claim = claimOfSupplier(demand, userId);
    if (!claim) return deny('DEMAND_NOT_CLAIMED', '只有已认领该需求的企业可以提交方案');
    if (claim.status !== CLAIM_STATUS.active) {
      return deny('DEMAND_CLAIM_CLOSED', '你在该需求下的协商已结束（' + (CLAIM_STATUS_LABEL[claim.status] || claim.status) + '）');
    }
    const status = String(demand.status);
    if (PROPOSABLE_STATUS.indexOf(status) < 0) {
      return deny('DEMAND_STATE_CONFLICT', '当前状态「' + label(status) + '」不可提交方案');
    }
    if (proposalsUsedOf(claim) >= DEMAND_LIMITS.maxProposals) {
      return deny('DEMAND_PROPOSAL_LIMIT', '该悬赏单已提案 ' + DEMAND_LIMITS.maxProposals + ' 次（上限），不能再提交');
    }
    if (pendingProposalOf(claim)) {
      return deny('DEMAND_PENDING_PROPOSAL', '已有待处理的方案，请等需求方处理后再提交');
    }
    return { ok: true };
  }

  if (act === DEMAND_ACTIONS.decide || act === DEMAND_ACTIONS.closeClaim) {
    if (!demand) return deny('DEMAND_NOT_FOUND', '需求不存在');
    if (!userId || String(demand.requesterId) !== String(userId)) {
      return deny('DEMAND_FORBIDDEN', act === DEMAND_ACTIONS.decide
        ? '只有需求方可以接受或拒绝方案'
        : '只有需求方可以结束某家企业的协商');
    }
    if (PROPOSABLE_STATUS.indexOf(String(demand.status)) < 0) {
      return deny('DEMAND_STATE_CONFLICT', '当前状态「' + label(demand.status) + '」不可处理方案');
    }
    return { ok: true };
  }

  return deny('DEMAND_UNKNOWN_ACTION', '未知动作：' + act);
}

/* ------------------------------------------------------------------ *
 * 五、过期 / 响应提示
 * ------------------------------------------------------------------ */

/** 是否已过期（open / claimed 且 expiresAt < now） */
export function isExpired(demand, now) {
  const item = demand || {};
  const at = Number(now);
  if (!Number.isFinite(at)) return false;
  if (item.status !== DEMAND_STATUS.open && item.status !== DEMAND_STATUS.claimed) return false;
  const expires = Number(item.expiresAt);
  return Number.isFinite(expires) && expires > 0 && expires < at;
}

/** 展示用状态：过期未处理 → expired */
export function effectiveStatus(demand, now) {
  const item = demand || {};
  return isExpired(item, now) ? DEMAND_STATUS.expired : item.status;
}

/**
 * 「已过 2/3 有效期且 0 家企业认领」→ 给我的需求一个醒目提示（费米估算：约 25–30% 的悬赏单 0 投标）。
 * 只在还没结束、且确实没人投标时提示。
 */
export function needsResponseNudge(demand, now) {
  const item = demand || {};
  if ([DEMAND_STATUS.open, DEMAND_STATUS.claimed].indexOf(String(item.status)) < 0) return false;
  if (claimsOf(item).length > 0) return false;
  const created = Number(item.createdAt) || 0;
  const expires = Number(item.expiresAt) || 0;
  if (!created || !expires || expires <= created) return false;
  const at = Number(now);
  if (!Number.isFinite(at)) return false;
  const twoThirds = created + (expires - created) * (2 / 3);
  return at > twoThirds && at < expires;
}

export default {
  DEMAND_STATUS,
  DEMAND_STATUS_LABEL,
  DEMAND_TRANSITIONS,
  DEMAND_ACTIONS,
  DEMAND_LIMITS,
  DEMAND_UNITS,
  SUBJECTS,
  TERMINAL_STATUS,
  CLAIMABLE_STATUS,
  PROPOSABLE_STATUS,
  CLAIM_STATUS,
  CLAIM_STATUS_LABEL,
  PROPOSAL_STATUS,
  DEMAND_PRODUCT_STATUS,
  DEMAND_PRODUCT_ORIGIN,
  SELLER_TYPE_ENTERPRISE,
  DEMO_REVIEWER_NOTE,
  subjectOf,
  isReviewer,
  migrateDemand,
  claimsOf,
  claimOfSupplier,
  claimById,
  pendingProposalOf,
  acceptedProposalOf,
  proposalsUsedOf,
  rejectionsUsedOf,
  canTransition,
  assertTransition,
  canAct,
  isExpired,
  effectiveStatus,
  needsResponseNudge,
  validateDraft,
  validateProposal,
  expiresAtOf,
  compareProposal,
};
