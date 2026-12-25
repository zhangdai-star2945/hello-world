/**
 * 需求悬赏单 · 常量与枚举（D1 状态 + D2 认领/提案 + D3 商品审核状态）
 * ------------------------------------------------------------------
 * 纯数据、零依赖：被 demand-bounty.js（领域模型）、demand-migration.js（结构迁移）、
 * demand-compliance.js（合规检查）与 api 层共同引用。
 */

/** 悬赏单状态（9 个，D1 起口径不变） */
export const DEMAND_STATUS = {
  open: 'open',
  claimed: 'claimed',
  negotiating: 'negotiating',
  agreed: 'agreed',
  pendingCert: 'pending-cert',
  listed: 'listed',
  /** R5：listed 后交付/验收闭环终态 */
  completed: 'completed',
  disputed: 'disputed',
  rejected: 'rejected',
  canceled: 'canceled',
  expired: 'expired',
};

export const DEMAND_STATUS_LABEL = {
  open: '待认领',
  claimed: '已认领',
  negotiating: '协商中',
  agreed: '已达成',
  'pending-cert': '待上传证明',
  listed: '已上架',
  completed: '已完成',
  disputed: '争议中',
  rejected: '已驳回',
  canceled: '已取消',
  expired: '已过期',
};

/** R5：履约子状态（demand.fulfillment.status），与悬赏单主状态解耦、向后兼容旧 listed 记录 */
export const FULFILLMENT_STATUS = {
  pendingDelivery: 'pending-delivery',
  delivered: 'delivered',
  completed: 'completed',
  disputed: 'disputed',
  /** 争议裁定买方胜诉：全额退回/台账价格作废（演示） */
  refunded: 'refunded',
  /** 供方超时未交付，买方无责取消 */
  canceledOverdue: 'canceled-overdue',
};

export const FULFILLMENT_STATUS_LABEL = {
  'pending-delivery': '已上架 · 待供方交付',
  delivered: '已交付 · 待买方验收',
  completed: '已完成（验收通过）',
  disputed: '争议中 · 待平台复核',
  refunded: '争议裁定：买方胜诉 · 已退款（演示）',
  'canceled-overdue': '超时未交付 · 已按买方无责取消',
};

/** R5 可配置履约/SLA 参数（演示：本地时钟/扫描；不真实退款/扣款） */
export const DEMAND_FULFILLMENT_POLICY = {
  deliveryDueDays: 7,
  autoAcceptDays: 7,
  /** 供方超时未交付延迟违约：信用扣分（演示） */
  overdueSupplierCreditPenalty: 10,
  /** 平台裁定买方胜诉（交付争议供方违约）：信用扣分（演示） */
  buyerWinSupplierCreditPenalty: 15,
  carrierMax: 30,
  trackingNoMax: 60,
  noteMax: 200,
  disputeReasonMax: 300,
  slaIntervalMs: 60000,
};

/**
 * 认领状态（D2 多家竞争）：一张悬赏单可以有多条 claim。
 *   active = 还在协商；won = 该企业胜出（需求方接受了它的方案）；lost = 其余企业自动落选
 */
export const CLAIM_STATUS = {
  active: 'active',
  won: 'won',
  lost: 'lost',
};

export const CLAIM_STATUS_LABEL = {
  active: '协商中',
  won: '已中标',
  lost: '已落选',
};

/** 提案状态：pending 待需求方处理 / accepted 被接受 / rejected 被拒绝 */
export const PROPOSAL_STATUS = {
  pending: 'pending',
  accepted: 'accepted',
  rejected: 'rejected',
};

export const PROPOSAL_STATUS_LABEL = {
  pending: '待处理',
  accepted: '已接受',
  rejected: '已拒绝',
};

/**
 * 需求商品（D3）的审核状态。
 * 与悬赏单的 pending-cert / listed / rejected 一一对应，商品记录上落 `status` 字段。
 */
export const DEMAND_PRODUCT_STATUS = {
  pendingCert: 'pending-cert',
  listed: 'listed',
  rejected: 'rejected',
};

/** 商品来源标记：需求驱动（相对企业自营的 supply） */
export const DEMAND_PRODUCT_ORIGIN = 'demand';

/** 企业侧卖家标记（与 C 端闲置的 sellerType='consumer' 区分） */
export const SELLER_TYPE_ENTERPRISE = 'enterprise';

/**
 * 允许的流转（from → [to...]）
 * D1：open → claimed → negotiating 已跑通；D2 补 negotiating → agreed；
 * D3 补 agreed → pending-cert → listed / rejected。
 * 用户裁定：**任意未终态都可以 canceled / expired**（撤销与超期是兜底出口）。
 */
export const DEMAND_TRANSITIONS = {
  open: ['claimed', 'canceled', 'expired'],
  claimed: ['negotiating', 'canceled', 'expired'],
  negotiating: ['agreed', 'rejected', 'canceled', 'expired'],
  agreed: ['pending-cert', 'canceled', 'expired'],
  'pending-cert': ['listed', 'rejected', 'canceled', 'expired'],
  listed: ['completed', 'disputed', 'canceled'],
  disputed: ['completed', 'canceled'],
  completed: [],
  rejected: [],
  canceled: [],
  expired: [],
};

/** 四类主体 */
export const SUBJECTS = {
  consumer: 'consumer',   // C 端购物者
  procure: 'procure',     // B 端采购侧
  supply: 'supply',       // B 端供货侧
  platform: 'platform',   // 平台
  guest: 'guest',         // 未登录
};

/** 动作矩阵：D1 四个 + D2 三个（提案 / 处理方案 / 结束协商） */
export const DEMAND_ACTIONS = {
  publish: 'publish',
  claim: 'claim',
  cancel: 'cancel',
  view: 'view',
  propose: 'propose',
  decide: 'decide',
  closeClaim: 'closeClaim',
};

export const DEMAND_LIMITS = {
  titleMin: 2,
  titleMax: 40,
  descMax: 500,
  qtyMax: 999999,
  priceMaxCents: 100000000,
  /** 悬赏单默认有效期（天） */
  ttlDays: 30,
  regionMax: 20,
  unitMax: 6,
  listMax: 200,
  /* ---------------- D2：提案与协商 ---------------- */
  /** 方案说明字数上限（用户口径：≤100 字） */
  proposalNoteMax: 100,
  /** 方案可供数量上限 */
  proposalQtyMax: 999999,
  /** 方案单价上限（分） */
  proposalPriceMaxCents: 100000000,
  /** 交付天数上限 */
  deliveryDaysMax: 365,
  /**
   * 企业侧机会：每个「企业 × 悬赏单」最多 3 个提案（拒绝后可重提，第 4 次被拒）。
   * 需求方侧机会：对同一 claim 最多拒绝 3 次，用完后只能「接受」或置为 lost。
   */
  maxProposals: 3,
  maxRejections: 3,
  /**
   * 认领家数：数据层**不设业务上限**，只留防御性上限防滥用。
   * 依据：费米估算平均 2–3 家（均值 2.48 ± 1.11，中位数 2.25）。
   */
  claimsMax: 20,
  /** UI 一次最多展示 6 家（≈均值 + 1σ 向上取整），超出折叠为「还有 N 家」 */
  claimsVisible: 6,
  /* ---------------- D3：生成商品 + 合规审核 ---------------- */
  /** 证明提交机会：首次 + 打回改 2 次 = 共 3 次；第 3 次仍不过 → rejected */
  certAttemptsMax: 3,
  productTitleMax: 60,
  productDescMax: 300,
  standardCodeMax: 40,
  productPriceMaxCents: 100000000,
};

/** 允许的计量单位（自由文本会被限制成这几个，便于后续比价） */
export const DEMAND_UNITS = ['件', '箱', '斤', 'kg', '盒', '袋'];

/** 状态是否还能被认领/取消（终态集合） */
export const TERMINAL_STATUS = ['canceled', 'expired', 'rejected', 'listed', 'completed', 'disputed'];

/** 允许新企业认领的状态：open / claimed / negotiating（多家竞争：被认领后其他企业仍可提案） */
export const CLAIMABLE_STATUS = [DEMAND_STATUS.open, DEMAND_STATUS.claimed, DEMAND_STATUS.negotiating];

/** 允许提案的状态 */
export const PROPOSABLE_STATUS = [DEMAND_STATUS.claimed, DEMAND_STATUS.negotiating];

/** 演示环境的审核身份说明（页面必须显示，不得隐藏） */
export const DEMO_REVIEWER_NOTE = '演示环境：审核由生产经理兼任（不另设平台账号）';

export default {
  DEMAND_STATUS,
  DEMAND_STATUS_LABEL,
  FULFILLMENT_STATUS,
  FULFILLMENT_STATUS_LABEL,
  DEMAND_FULFILLMENT_POLICY,
  CLAIM_STATUS,
  CLAIM_STATUS_LABEL,
  PROPOSAL_STATUS,
  PROPOSAL_STATUS_LABEL,
  DEMAND_PRODUCT_STATUS,
  DEMAND_PRODUCT_ORIGIN,
  SELLER_TYPE_ENTERPRISE,
  DEMAND_TRANSITIONS,
  SUBJECTS,
  DEMAND_ACTIONS,
  DEMAND_LIMITS,
  DEMAND_UNITS,
  TERMINAL_STATUS,
  CLAIMABLE_STATUS,
  PROPOSABLE_STATUS,
  DEMO_REVIEWER_NOTE,
};
