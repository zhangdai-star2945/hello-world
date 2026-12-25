/**
 * 价格治理政策（网页端 MVP；全部常量可配置，均属演示假设）
 * 说明：本文件不改 core；金额单位整数分；费率为基点（bp，1bp=0.01%）。
 */
export const GOVERNANCE_POLICY = {
  /** 必需品白名单：任何金额 0 服务费、不设用户限购、不要求企业保证金 */
  essentialCategories: { 'cat-staple': '米面粮油', 'cat-fresh': '生鲜果蔬', 'cat-home': '家清日用' },
  /** 非必需品：仅收成本补偿型服务费 + 企业/用户风控 */
  nonEssentialCategories: { 'cat-snack': '零食乳饮', 'cat-digital': '数码家电', 'cat-sport': '运动户外' },
  /** 非必需阶梯（按单笔成交额 = 成交单价 × 数量）：<¥2,000 0bp；[¥2,000,¥10,000) 30bp；[¥10,000,¥50,000) 50bp；≥¥50,000 20bp */
  feeTiers: [
    { minCents: 0, rateBp: 0, label: '＜¥2,000' },
    { minCents: 200000, rateBp: 30, label: '¥2,000–¥10,000' },
    { minCents: 1000000, rateBp: 50, label: '¥10,000–¥50,000' },
    { minCents: 5000000, rateBp: 20, label: '≥¥50,000' },
  ],
  /** 长期协议（30 天锁量锁价，需求勾选 longTerm）：非必需 20bp；必需品仍 0 */
  longTermDays: 30,
  longTermRateBp: 20,
  /** 单笔封顶 ¥500；单供应企业年度封顶 ¥20,000 */
  feeCapPerDealCents: 50000,
  feeCapPerEnterpriseYearCents: 2000000,
  feeStatus: 'accrued-demo',
  /** Q3 B：必需品成本公开；提供 costCents 时校验价格 ≥ 成本 且 毛利率 ≤ 15%（1500bp，示例档 A 可配置） */
  necessityMarginCapBp: 1500,
  /** Q4 A：近 30 天同品类同单位最低成交价；>+5% 标 highPrice；<-20% 标 abnormalLow 进复核 */
  referenceWindowDays: 30,
  highPriceBp: 500,
  abnormalLowBp: 2000,
  /** Q5 企业 A+B：非必需且目标额 ≥ ¥10,000 需保证金 ≥ max(¥500, 2%) 或信用承保 */
  enterpriseTargetThresholdCents: 1000000,
  depositMinCents: 50000,
  depositRateBp: 200,
  creditScoreDefault: 100,
  /** 制度 A（2026-12-24）：新供货方启航信用（演示）——最高等价 ¥1,000 保证金，90 天 / 3 笔成功认领或提案，信用分≥80 且未黑名单 */
  starterCreditLimitCents: 100000,
  starterCreditDays: 90,
  starterCreditMaxOrders: 3,
  starterCreditMinCreditScore: 80,
  /**
   * 激励制度纠偏 §1.4 / V2-R1：信用承保开关滚动 30 天次数上限（信用好可更多次，全部可调）：
   *   80–89 基础档 2 次；90–94 良好档 4 次；≥95 优秀档 6 次（信用 100 分属优秀档）。
   *   同值重复设置（已开再开/已关再关，含有效/过期归一后）为幂等 no-op：不计次、不延有效期、不加保费；
   *   仅不同状态切换才计 1 次（开或关各 1 次）。每次成功“开启”按信用档记演示保费 accrued-demo（不真实扣款，关闭不退）：
   *   80–89 ¥10/次、90–94 ¥20/次、≥95 ¥30/次。
   */
  creditSwitchWindowDays: 30,
  creditSwitchBaseLimit: 2,
  creditSwitchGoodScore: 90,
  creditSwitchGoodLimit: 4,
  creditSwitchExcellentScore: 95,
  creditSwitchExcellentLimit: 6,
  creditGuaranteeMinScore: 80,
  creditGuaranteeValidDays: 90,
  creditGuaranteeLimitCents: 200000,
  creditGuaranteeLimitGoodCents: 500000,
  creditGuaranteeLimitExcellentCents: 1000000,
  /** V2-R1 信用承保演示保费（分/次，仅成功开启按信用档记账 accrued-demo；关闭不退、不真实扣款） */
  creditGuaranteePremiumBaseCents: 1000,
  creditGuaranteePremiumGoodCents: 2000,
  creditGuaranteePremiumExcellentCents: 3000,
  /** §1.7 成交后采购方取消：违约金=成交额 5% 封顶 ¥500，信用 -10（本地演示记账） */
  cancellationBreachCreditPenalty: 10,
  cancellationPenaltyRateBp: 500,
  cancellationPenaltyCapCents: 50000,
  /** §1.6 个人需求分层：单笔≥¥10,000 需长期自用豁免；近 30 天累计目标额>¥30,000 无豁免拒绝 */
  personalLargeDemandThresholdCents: 1000000,
  personalDemandWindowDays: 30,
  personalDemand30dCapCents: 3000000,
  /** Q5 用户 A：非必需近 30 天 ≤12 单且 ≤¥500,000；近 7 天 ≥4 单进异常复核；必需品不设限；无定金/会员 */
  buyerWindowDays: 30,
  buyerMaxOrders: 12,
  buyerMaxAmountCents: 50000000,
  buyerShortWindowDays: 7,
  buyerShortMaxOrders: 4,
  /** Q6 A：年度结算演示——运营成本=服务费收入 50%；盈余 ≥60% 按交易额返还买家，平台自留 ≤40% */
  operatingCostBp: 5000,
  surplusReturnBp: 6000,
  /* ---------------- 计划上架 Bug 修复（task-67）新增可配置项 ---------------- */
  /** 上架价相对预估价最大偏离：20%（2000bp），超出拒绝 PL_LAUNCH_DEVIATION_EXCEEDED */
  listingLaunchDeviationBp: 2000,
  /** 每笔预定最低定金 ¥1.00（100 分），低于按 100 分 */
  minDepositCents: 100,
  /** 上架价低于预估价时的差价补贴上限：预计成交额的 15%（task-72 N9：低于 ±20% 偏离上限，运行时能真实截断） */
  subsidyCapBp: 1500,
  /** 月度平台补贴预算：¥5,000 / 自然月（按 UTC+8 月份；演示） */
  subsidyMonthlyBudgetCents: 500000,
  /** 单商家月度补贴上限：¥1,000 / 自然月（演示） */
  subsidyMerchantMonthlyCapCents: 100000,
  /** 免费服务额度过期元数据：发放后 90 天（仅元数据，不实现真实抵扣/资金池） */
  freeServiceCreditExpireDays: 90,
  /** 商家信用：低于 60 分自动限制（blacklist）；无响应 -15；成功上架 +1（≤上限 100）；商家主动结束 -3 */
  lowCreditThreshold: 60,
  creditMax: 100,
  noResponseCreditPenalty: 15,
  onSaleCreditBonus: 1,
  merchantCancelCreditPenalty: 3,
  /** 自动拉黑期限：30 个自然日后自动解除并恢复信用至 60；手动 setBlacklist 无期限 */
  autoBlacklistDays: 30,
  autoBlacklistRecoveryScore: 60,
  /** 非黑名单信用恢复：距上次违规/上次恢复满 30 自然日 +5（每次周期） */
  creditRecoveryDays: 30,
  creditRecoveryBonus: 5,
  /** 成本凭证说明最大长度（可选，自报待核验） */
  costProofMaxLen: 100,
  /** 工作日日历排除的法定假日（演示口径：至少 2027-01-01 元旦；调休/其余节假日后续接日历） */
  holidays: ['2027-01-01'],
  /** 演示声明（UI/报告必须标注） */
  demoNotice: '演示数据：服务费、保证金、信用承保、返利均为本地模拟记录，不真实扣款、不吸储、不授信、不构成结算或开票依据。',
};

/** 法定节假日列表（演示口径：YYYY-MM-DD；供 addWorkingDays 跳过） */
export const HOLIDAYS = ['2027-01-01'];

/** 取当前政策（可传入覆盖对象做情景试算；不修改默认常量） */
export function getPolicy(overrides) {
  return overrides && typeof overrides === 'object' ? Object.assign({}, GOVERNANCE_POLICY, overrides) : GOVERNANCE_POLICY;
}

/** 品类分类：返回 { categoryId, essential, label, known }（未知分类按非必需处理，不享受必需零费） */
export function classifyCategory(categoryId) {
  const id = String(categoryId || '');
  if (GOVERNANCE_POLICY.essentialCategories[id]) {
    return { categoryId: id, essential: true, label: GOVERNANCE_POLICY.essentialCategories[id], known: true };
  }
  if (GOVERNANCE_POLICY.nonEssentialCategories[id]) {
    return { categoryId: id, essential: false, label: GOVERNANCE_POLICY.nonEssentialCategories[id], known: true };
  }
  return { categoryId: id, essential: false, label: id || '未知分类', known: false };
}

/** 按成交额选阶梯（非必需、非长期）；金额边界左闭右开 */
export function tierOf(dealCents) {
  const amount = Math.max(0, Math.round(Number(dealCents) || 0));
  const tiers = GOVERNANCE_POLICY.feeTiers.slice().sort((a, b) => a.minCents - b.minCents);
  let hit = tiers[0];
  for (const tier of tiers) if (amount >= tier.minCents) hit = tier;
  return hit;
}

/**
 * 服务费报价（纯函数，未计年度累计封顶；年度封顶由 governance-api 在入账时处理）
 * @param {{categoryId:string, dealCents:number, longTerm?:boolean}} input
 * @returns {{essential:boolean, feeBaseCents:number, feeRateBp:number, feeCents:number, feeCapped:boolean, feeCapReason:string, tierLabel:string, longTerm:boolean, feeStatus:string}}
 */
export function quoteServiceFee(input = {}) {
  const deal = Math.max(0, Math.round(Number(input.dealCents) || 0));
  const cls = classifyCategory(input.categoryId);
  const longTerm = input.longTerm === true;
  let rateBp = 0;
  let tierLabel = '必需品 0 费';
  if (!cls.essential) {
    if (longTerm) { rateBp = GOVERNANCE_POLICY.longTermRateBp; tierLabel = '长期协议 20bp'; }
    else { const tier = tierOf(deal); rateBp = tier.rateBp; tierLabel = tier.label + ' · ' + tier.rateBp + 'bp'; }
  }
  let feeCents = Math.round((deal * rateBp) / 10000);
  let feeCapped = false;
  let feeCapReason = '';
  if (feeCents > GOVERNANCE_POLICY.feeCapPerDealCents) {
    feeCents = GOVERNANCE_POLICY.feeCapPerDealCents;
    feeCapped = true;
    feeCapReason = '单笔封顶 ¥500';
  }
  return {
    essential: cls.essential,
    feeBaseCents: deal,
    feeRateBp: rateBp,
    feeCents,
    feeCapped,
    feeCapReason,
    tierLabel,
    longTerm,
    feeStatus: GOVERNANCE_POLICY.feeStatus,
  };
}

export default { GOVERNANCE_POLICY, HOLIDAYS, getPolicy, classifyCategory, tierOf, quoteServiceFee };
