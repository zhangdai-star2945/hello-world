/**
 * 需求悬赏单 · 存储适配层（bounty-api / bounty-product-api 共用）
 * ------------------------------------------------------------------
 * 存储：`sxg:demands`（**不是** sxg:demand:history，那个是 P0 需求预测的）
 *
 * 职责边界：只做「读 / 写 / 迁移 / 当前用户」四件事，**不含业务判定**。
 * 迁移口径（用户裁定）：读取时发现旧结构 `claim`（单对象）→ 自动转成 `claims: [...]`，
 * 旧数据一个字段都不丢；**写回时只写新结构**。
 */

import { STORAGE_KEYS } from '../core/constants.js';
import {
  DEMAND_LIMITS,
  DEMAND_STATUS_LABEL,
  CLAIMABLE_STATUS,
  effectiveStatus,
  migrateDemand,
  subjectOf,
  SUBJECTS,
} from '../core/demand-bounty.js';
import { local } from './storage.js';
import { activeIdentityOf, effectiveEnterpriseProfile } from './identity-api.js';

/** 当前会话用户（读持久会话，避免与 mock-api 循环依赖） */
export function currentUser() {
  const raw = local.get(STORAGE_KEYS.session, null);
  const session = raw && typeof raw === 'object' ? raw : null;
  if (!session) return null;
  const userId = session.userId || session.uid || '';
  if (!userId) return null;
  const users = local.get(STORAGE_KEYS.users, []);
  const user = (Array.isArray(users) ? users : []).find((item) => item && item.id === userId) || null;
  if (!user) return null;
  return {
    id: user.id,
    phone: user.phone,
    nickname: user.nickname,
    role: user.role,
    accountType: user.accountType,
    businessSide: user.businessSide,
    // task-75：当前身份（个人/企业）与企业认证档案（已有供货资质 factory 默认企业预认证）
    identity: activeIdentityOf(user),
    enterpriseProfile: effectiveEnterpriseProfile(user.id),
  };
}

/** 写回（只写新结构；沿用 D1 的 200 条上限，防脏数据） */
export function writeDemands(list) {
  local.set(STORAGE_KEYS.demands, (Array.isArray(list) ? list : []).slice(0, DEMAND_LIMITS.listMax));
}

/**
 * 读出全部悬赏单，并**在读取时完成结构迁移**。
 * 只要有任何一条是旧结构（或字段不齐），就整体落库成新结构 —— 迁移是幂等的，不会反复写。
 * @returns {Array<object>}
 */
export function readDemands() {
  const raw = local.get(STORAGE_KEYS.demands, []);
  const list = Array.isArray(raw) ? raw : [];
  let changed = false;
  const next = list.map((item) => {
    const result = migrateDemand(item);
    if (result.migrated) changed = true;
    return result.demand;
  });
  if (changed) writeDemands(next);
  return next;
}

/** 对外视图：补上「展示状态」与过期标记（原始 status 不改） */
export function viewOf(demand, now) {
  const shown = effectiveStatus(demand, now);
  return {
    ...demand,
    demandType: demand.demandType === 'enterprise' ? 'enterprise' : 'personal',
    requesterIdentity: demand.requesterIdentity === 'enterprise' ? 'enterprise' : 'personal',
    displayStatus: shown,
    displayStatusLabel: DEMAND_STATUS_LABEL[shown] || shown,
    expired: shown === 'expired',
    claimable: demand && demand.status ? CLAIMABLE_STATUS.indexOf(demand.status) >= 0 : false,
  };
}

/**
 * 权限判断用的视图：把「过期未处理」的单据当作 `expired`。
 * 为什么需要它：`viewOf` 为了不丢原始状态只改 displayStatus，而 `canAct()` 读的是 `status`；
 * 若直接把原始单据交给 canAct，一条已过期但 status 仍为 open 的悬赏单会被判定「可认领」。
 */
export function gateView(demand, now) {
  const view = viewOf(demand, now);
  return { ...view, status: view.displayStatus };
}

/** 分类名回填 */
export function categoryNameOf(categories, categoryId) {
  const found = (Array.isArray(categories) ? categories : []).find((item) => item && item.id === categoryId);
  return found ? found.name : '';
}

/** 现有分类列表（页面下拉 / 商品分类校验用） */
export function categoriesOf() {
  const raw = local.get(STORAGE_KEYS.categories, []);
  return Array.isArray(raw) ? raw : [];
}

export const nowTs = () => Date.now();

/**
 * task-75 有效主体（认领/提案视角）：
 *   企业身份 + 已认证 + 供货资质（legacy factory 预认证）→ supply（可认领/提案；也可作为企业采购方发布企业需求）；
 *   其他沿用既有 subjectOf（个人 shopper → consumer；factory 仍 supply）。
 */
export function effectiveSubjectOf(user) {
  if (!user) return subjectOf(user);
  const p = user.enterpriseProfile;
  if (user.identity === 'enterprise' && p && p.certified === true && p.supplyQualified === true) return SUBJECTS.supply;
  return subjectOf(user);
}

export default {
  currentUser,
  readDemands,
  writeDemands,
  viewOf,
  gateView,
  categoryNameOf,
  categoriesOf,
  nowTs,
  effectiveSubjectOf,
};
