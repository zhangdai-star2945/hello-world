/**
 * 需求悬赏单 · D3 数据服务：生成商品 + 合规审核
 * ------------------------------------------------------------------
 * 流程（用户裁定）：
 *   agreed ──企业填商品（标题 / 分类 / 售价 / 批次（货号·生产日期·有效期·检测机构·证明编号·证明文件名）/ 执行标准号）
 *          ──> 生成商品（走 mock-api 的 createProduct，写入 sxg:products，带 demandId + sellerType='enterprise'）
 *          ──> status='pending-cert'（商品不可售）
 *          ──> 平台审核：系统自动检查 + 人工只审两件事（标准号适配 / 证明对应本商品）
 *          ──> 通过 = status='listed'（上架可售） / 打回（企业共 3 次提交机会，第 3 次仍不过 = rejected 作废）
 *
 * 平台权力边界（docs/34 §二）：**只审合法性**，不审价格 / 数量 / 交期 / 方案公平性。
 * admin 角色：演示环境只有 shopper / factory，用户裁定「生产经理兼任平台审核」，不新建登录账号。
 * 契约：{ ok, data, error }，失败 resolve 不 throw。
 *
 * 商品记录的构造与视图在 bounty-product-record.js（避免单文件超 600 行）。
 */

import { DEMAND_LIMITS } from '../core/demand-bounty.js';
import {
  CLAIM_STATUS,
  DEMAND_PRODUCT_ORIGIN,
  DEMAND_PRODUCT_STATUS,
  DEMAND_STATUS,
  DEMAND_STATUS_LABEL,
  acceptedProposalOf,
  assertTransition,
  claimOfSupplier,
  effectiveStatus,
  isReviewer,
} from '../core/demand-bounty.js';
import {
  complianceAutoCheck,
  reviewDecision,
  validateDemandProductDraft,
} from '../core/demand-compliance.js';
import { normalizeCert } from '../core/domain.js';
import { sanitizeListingImages, validateListingMediaDraft } from '../core/listing-media.js';
import { STORAGE_KEYS } from '../core/constants.js';
import api from './mock-api.js';
import { buildDemandProductRecord, productView } from './bounty-product-record.js';
import { categoriesOf, categoryNameOf, currentUser, nowTs, readDemands, writeDemands } from './bounty-store.js';
import { local } from './storage.js';
// R5：listed 后接续履约交付/验收闭环（生成 fulfillment + 通知双方，不改旧 pending-cert/listed 判定）
import { onDemandListed } from './demand-fulfillment-api.js';

const ok = (data) => ({ ok: true, data, error: null });
const fail = (code, message, extra) => ({ ok: false, data: null, error: { code, message, ...(extra || {}) } });

const MESSAGES_PRODUCT = {
  loginRequired: '请先登录',
  notFound: '需求不存在或已被删除',
  productNotFound: '商品不存在或已被删除',
  reviewerOnly: '该功能仅平台审核方可用（演示环境：审核由生产经理兼任）',
  supplierOnly: '只有中标的供货企业可以生成 / 维护该商品',
  notAgreed: '悬赏单还没达成一致，不能生成商品',
  productExists: '该悬赏单已经生成过商品了',
  notPending: '该商品当前不在「待合规审核」状态',
  attemptsUsed: '企业的 3 次提交机会已用完，商品已作废',
  rejectReasonRequired: '打回时必须填写理由（≥2 字）',
};

/* ------------------------------------------------------------------ *
 * 一、基础读写
 * ------------------------------------------------------------------ */

function readProducts() {
  const raw = local.get(STORAGE_KEYS.products, []);
  return Array.isArray(raw) ? raw : [];
}

function writeProducts(list) {
  return local.set(STORAGE_KEYS.products, Array.isArray(list) ? list : []);
}

function readDemandById(id) {
  return readDemands().find((item) => item && item.id === String(id)) || null;
}

function saveDemand(next) {
  const list = readDemands();
  const index = list.findIndex((item) => item && item.id === next.id);
  if (index < 0) return false;
  const copy = list.slice();
  copy[index] = next;
  writeDemands(copy);
  return true;
}

function productById(productId) {
  return readProducts().find((item) => item && item.id === String(productId)) || null;
}

function saveProduct(next) {
  const list = readProducts();
  const index = list.findIndex((item) => item && item.id === next.id);
  if (index < 0) return false;
  const copy = list.slice();
  copy[index] = next;
  const written = writeProducts(copy);
  // 存储配额不足（降级到内存）时不假装保存成功：调用方据此提示用户
  if (written === false && local.persistent) {
    // 回滚内存降级区：失败后读到旧商品资料，不出现未持久化的修改
    writeProducts(list);
    return false;
  }
  return true;
}

/* ------------------------------------------------------------------ *
 * 二、权限守卫
 * ------------------------------------------------------------------ */

/** 审核方：演示环境 = 生产经理（role==='factory'）或平台账号 */
function requireReviewer() {
  const user = currentUser();
  if (!user) return { user: null, error: fail('DEMAND_LOGIN_REQUIRED', MESSAGES_PRODUCT.loginRequired) };
  if (!isReviewer(user)) return { user, error: fail('FORBIDDEN', MESSAGES_PRODUCT.reviewerOnly) };
  return { user, error: null };
}

/** 中标企业：必须是该悬赏单当前 claim 为 won 的供应商 */
function winningClaimOf(demand, user) {
  const claim = claimOfSupplier(demand, user && user.id);
  if (!claim || claim.status !== CLAIM_STATUS.won) return null;
  return claim;
}

/* ------------------------------------------------------------------ *
 * 三、企业侧：生成商品 / 重新提交证明
 * ------------------------------------------------------------------ */

/** 需求详情页用：取该悬赏单关联的商品（发起方 / 中标企业 / 审核方可见） */
export async function getDemandProduct(demandId) {
  const user = currentUser();
  if (!user) return fail('DEMAND_LOGIN_REQUIRED', MESSAGES_PRODUCT.loginRequired);
  const demand = readDemandById(demandId);
  if (!demand) return fail('DEMAND_NOT_FOUND', MESSAGES_PRODUCT.notFound);
  const now = nowTs();
  const claim = claimOfSupplier(demand, user.id);
  const isRequester = String(demand.requesterId) === String(user.id);
  const reviewer = isReviewer(user);
  const supplierSide = Boolean(claim && claim.status === CLAIM_STATUS.won);
  if (!isRequester && !supplierSide && !reviewer) {
    return fail('DEMAND_FORBIDDEN', '只有发起方、中标企业或审核方可以查看该商品的审核信息');
  }
  const product = demand.productId ? productById(demand.productId) : null;
  const shown = effectiveStatus(demand, now);
  const reviewAttempts = product && product.demandReview ? Number(product.demandReview.attempts) || 0 : 0;
  return ok({
    demand: {
      id: demand.id,
      title: demand.title,
      status: demand.status,
      displayStatus: shown,
      displayStatusLabel: DEMAND_STATUS_LABEL[shown] || shown,
      targetUnit: demand.targetUnit,
      targetQty: demand.targetQty,
      productId: demand.productId || null,
      requesterName: demand.requesterName || '',
    },
    product: product ? productView(product, now) : null,
    acceptedProposal: acceptedProposalOf(demand),
    isRequester,
    isWinningSupplier: supplierSide,
    isReviewer: reviewer,
    canGenerate: Boolean(supplierSide && demand.status === DEMAND_STATUS.agreed && !demand.productId),
    canResubmit: Boolean(
      supplierSide
      && product
      && product.status === DEMAND_PRODUCT_STATUS.pendingCert
      && reviewAttempts < DEMAND_LIMITS.certAttemptsMax,
    ),
    canReview: Boolean(reviewer && product && product.status === DEMAND_PRODUCT_STATUS.pendingCert),
  });
}

/**
 * 生成商品（中标企业）：agreed → pending-cert。
 * 商品走 mock-api 的 createProduct（sxg:products 的唯一新增入口），不另造一套链路。
 */
export async function generateProduct(demandId, draft = {}) {
  const user = currentUser();
  if (!user) return fail('DEMAND_LOGIN_REQUIRED', MESSAGES_PRODUCT.loginRequired);
  const demand = readDemandById(demandId);
  if (!demand) return fail('DEMAND_NOT_FOUND', MESSAGES_PRODUCT.notFound);
  const claim = winningClaimOf(demand, user);
  if (!claim) return fail('DEMAND_FORBIDDEN', MESSAGES_PRODUCT.supplierOnly);
  if (demand.productId) return fail('DEMAND_PRODUCT_EXISTS', MESSAGES_PRODUCT.productExists);
  if (effectiveStatus(demand, nowTs()) !== DEMAND_STATUS.agreed) {
    return fail('DEMAND_STATE_CONFLICT', MESSAGES_PRODUCT.notAgreed);
  }
  const transition = assertTransition(DEMAND_STATUS.agreed, DEMAND_STATUS.pendingCert);
  if (transition) return fail(transition.code, transition.message);

  const now = nowTs();
  const categories = categoriesOf();
  const error = validateDemandProductDraft(draft, { now, categoryIds: categories.map((item) => item.id) });
  if (error) return fail('DEMAND_PRODUCT_INVALID', error.message, { field: error.field });
  const mediaError = validateListingMediaDraft({ taxIncluded: draft.taxIncluded, images: draft.images });
  if (mediaError) return fail('DEMAND_PRODUCT_INVALID', mediaError.message, { field: mediaError.field });

  const auto = complianceAutoCheck({
    title: draft.title,
    desc: draft.desc,
    categoryName: categoryNameOf(categories, draft.categoryId),
    standardCode: draft.standardCode,
    cert: draft.cert,
    lotNo: draft.lotNo,
    now,
  });
  if (!auto.ok) {
    const bad = auto.items.filter((entry) => !entry.ok);
    return fail('DEMAND_COMPLIANCE_BLOCKED', '系统合法性检查未通过：' + bad.map((entry) => entry.label + '（' + entry.detail + '）').join('；'), {
      items: bad,
    });
  }

  const record = buildDemandProductRecord(demand, claim, draft, { now });
  const created = await api.createProduct(record);
  if (!created.ok) return created;
  const product = created.data.product;

  const next = {
    ...demand,
    status: DEMAND_STATUS.pendingCert,
    updatedAt: now,
    productId: product.id,
    certReview: {
      attempts: 1,
      maxAttempts: DEMAND_LIMITS.certAttemptsMax,
      status: DEMAND_PRODUCT_STATUS.pendingCert,
      lastReason: '',
      history: [{ at: now, action: 'submitted', note: '第 1 次提交（生成商品）', by: user.id }],
    },
    timeline: (demand.timeline || []).concat([
      { at: now, by: user.id, action: 'product-generated', note: '生成商品「' + product.title + '」，待平台合规审核' },
    ]),
  };
  saveDemand(next);
  return ok({ product: productView(product, now), demand: { id: next.id, status: next.status }, attempt: 1 });
}

/**
 * 重新提交证明（中标企业）：打回后可改，**共 3 次提交机会**（首次 + 打回改 2 次）。
 * 第 4 次一律拒绝（返回 DEMAND_CERT_ATTEMPTS_USED）。
 */
export async function resubmitCert(demandId, draft = {}) {
  const user = currentUser();
  if (!user) return fail('DEMAND_LOGIN_REQUIRED', MESSAGES_PRODUCT.loginRequired);
  const demand = readDemandById(demandId);
  if (!demand) return fail('DEMAND_NOT_FOUND', MESSAGES_PRODUCT.notFound);
  const claim = winningClaimOf(demand, user);
  if (!claim) return fail('DEMAND_FORBIDDEN', MESSAGES_PRODUCT.supplierOnly);
  if (!demand.productId) return fail('DEMAND_PRODUCT_NOT_FOUND', MESSAGES_PRODUCT.productNotFound);
  const product = productById(demand.productId);
  if (!product) return fail('DEMAND_PRODUCT_NOT_FOUND', MESSAGES_PRODUCT.productNotFound);
  if (product.status !== DEMAND_PRODUCT_STATUS.pendingCert) {
    return fail('DEMAND_STATE_CONFLICT', MESSAGES_PRODUCT.notPending);
  }
  const previous = product.demandReview || {};
  const attempts = Math.max(Number(previous.attempts) || 0, 0);
  if (attempts >= DEMAND_LIMITS.certAttemptsMax) {
    return fail('DEMAND_CERT_ATTEMPTS_USED', MESSAGES_PRODUCT.attemptsUsed);
  }

  const now = nowTs();
  const categories = categoriesOf();
  const merged = {
    title: draft.title !== undefined ? draft.title : product.title,
    desc: draft.desc !== undefined ? draft.desc : (Array.isArray(product.desc) ? product.desc[0] : product.desc),
    categoryId: draft.categoryId !== undefined ? draft.categoryId : product.categoryId,
    priceCents: draft.priceCents !== undefined ? draft.priceCents : product.priceCents,
    standardCode: draft.standardCode !== undefined ? draft.standardCode : product.standardCode,
    lotNo: draft.lotNo !== undefined ? draft.lotNo : (product.lot ? product.lot.lotNo : ''),
    producedAt: draft.producedAt !== undefined ? draft.producedAt : (product.lot ? product.lot.producedAt : 0),
    cert: draft.cert !== undefined ? draft.cert : product.cert,
    taxIncluded: draft.taxIncluded !== undefined ? draft.taxIncluded : product.taxIncluded,
    images: draft.images !== undefined ? draft.images : product.images,
  };
  const error = validateDemandProductDraft(merged, { now, categoryIds: categories.map((item) => item.id) });
  if (error) return fail('DEMAND_PRODUCT_INVALID', error.message, { field: error.field });
  const mediaError = validateListingMediaDraft({ taxIncluded: merged.taxIncluded, images: merged.images });
  if (mediaError) return fail('DEMAND_PRODUCT_INVALID', mediaError.message, { field: mediaError.field });

  const auto = complianceAutoCheck({
    title: merged.title,
    desc: merged.desc,
    categoryName: categoryNameOf(categories, merged.categoryId),
    standardCode: merged.standardCode,
    cert: merged.cert,
    lotNo: merged.lotNo,
    now,
  });
  if (!auto.ok) {
    const bad = auto.items.filter((entry) => !entry.ok);
    return fail('DEMAND_COMPLIANCE_BLOCKED', '系统合法性检查未通过：' + bad.map((entry) => entry.label + '（' + entry.detail + '）').join('；'), {
      items: bad,
    });
  }

  const cert = normalizeCert(merged.cert);
  const nextAttempt = attempts + 1;
  const history = (Array.isArray(previous.history) ? previous.history : []).concat([
    { at: now, action: 'submitted', note: '第 ' + nextAttempt + ' 次提交（修改后重提）', by: user.id },
  ]);
  const nextProduct = {
    ...product,
    title: String(merged.title || '').trim(),
    categoryId: merged.categoryId,
    priceCents: Math.trunc(Number(merged.priceCents) || 0),
    originPriceCents: Math.trunc(Number(merged.priceCents) || 0),
    standardCode: String(merged.standardCode || '').trim(),
    lot: { lotNo: String(merged.lotNo || '').trim(), producedAt: Number(merged.producedAt) || 0, validUntil: cert ? cert.validUntil : 0 },
    cert,
    taxIncluded: merged.taxIncluded === true,
    images: sanitizeListingImages(merged.images),
    standards: { national: String(merged.standardCode || '').trim(), quality: '', extra: '' },
    demandReview: { ...previous, attempts: nextAttempt, maxAttempts: DEMAND_LIMITS.certAttemptsMax, lastReason: '', history },
    updatedAt: now,
  };
  if (!saveProduct(nextProduct)) {
    return fail('QUOTA_EXCEEDED', '本机存储空间不足，商品图片/含税声明未能保存；请减少图片数量或清理演示数据后重试', { field: 'images' });
  }

  const nextDemand = {
    ...demand,
    updatedAt: now,
    certReview: {
      attempts: nextAttempt,
      maxAttempts: DEMAND_LIMITS.certAttemptsMax,
      status: DEMAND_PRODUCT_STATUS.pendingCert,
      lastReason: '',
      history,
    },
    timeline: (demand.timeline || []).concat([
      { at: now, by: user.id, action: 'cert-resubmitted', note: '第 ' + nextAttempt + ' 次提交合格证明，待平台复核' },
    ]),
  };
  saveDemand(nextDemand);
  return ok({ product: productView(nextProduct, now), attempt: nextAttempt, attemptsLeft: DEMAND_LIMITS.certAttemptsMax - nextAttempt });
}

/* ------------------------------------------------------------------ *
 * 四、平台侧：合规审核
 * ------------------------------------------------------------------ */

/**
 * 合规审核队列（审核方）：所有 origin='demand' 且 status='pending-cert' 的商品 + 自动检查结果。
 * 演示环境：页面上必须标注「审核由生产经理兼任」。
 */
export async function listComplianceQueue() {
  const guard = requireReviewer();
  if (guard.error) return guard.error;
  const now = nowTs();
  const demands = readDemands();
  const products = readProducts().filter((item) => item && item.origin === DEMAND_PRODUCT_ORIGIN);
  const demandMap = new Map(demands.map((item) => [item.id, item]));
  const pending = [];
  const counts = { pending: 0, listed: 0, rejected: 0, total: products.length };
  for (const product of products) {
    const status = product.status || DEMAND_PRODUCT_STATUS.pendingCert;
    if (status === DEMAND_PRODUCT_STATUS.listed) counts.listed += 1;
    else if (status === DEMAND_PRODUCT_STATUS.rejected) counts.rejected += 1;
    else counts.pending += 1;
    if (status !== DEMAND_PRODUCT_STATUS.pendingCert) continue;
    const demand = demandMap.get(product.demandId) || null;
    pending.push({
      ...productView(product, now),
      demandTitle: demand ? demand.title : product.demandTitle || '',
      requesterName: demand ? demand.requesterName || '' : product.requesterName || '',
      sellerName: product.sellerId || '',
    });
  }
  pending.sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt));
  return ok({ pending, counts, reviewerNote: MESSAGES_PRODUCT.reviewerOnly, now });
}

/**
 * 审核一件需求商品（审核方）：
 *   · 自动检查（类目 / 违禁词 / 标准号 / 货号 / 证明完整性 / 有效期）必须全过
 *   · 人工只勾两件事：标准号适用该品类、证明对应本商品
 *   · 通过 → listed（商品上架，库存 = 成交数量）
 *   · 不通过 → 打回；**企业共 3 次提交机会**，第 3 次仍不过 → 商品 rejected、悬赏单 rejected
 * @param {string} productId
 * @param {{action:'pass'|'reject', note?:string, manual?:{standardApplicable?:boolean, certMatchesProduct?:boolean}}} payload
 */
export async function reviewDemandProduct(productId, payload = {}) {
  const guard = requireReviewer();
  if (guard.error) return guard.error;
  const product = productById(productId);
  if (!product || product.origin !== DEMAND_PRODUCT_ORIGIN) {
    return fail('DEMAND_PRODUCT_NOT_FOUND', MESSAGES_PRODUCT.productNotFound);
  }
  if (product.status !== DEMAND_PRODUCT_STATUS.pendingCert) {
    return fail('DEMAND_STATE_CONFLICT', MESSAGES_PRODUCT.notPending);
  }
  const demand = readDemandById(product.demandId);
  if (!demand) return fail('DEMAND_NOT_FOUND', MESSAGES_PRODUCT.notFound);
  if (demand.status !== DEMAND_STATUS.pendingCert) {
    return fail('DEMAND_STATE_CONFLICT', '悬赏单当前状态「' + (DEMAND_STATUS_LABEL[demand.status] || demand.status) + '」不可审核');
  }

  const now = nowTs();
  const action = String(payload.action || '');
  if (action !== 'pass' && action !== 'reject') {
    return fail('DEMAND_INVALID_ACTION', '审核动作只能是 pass 或 reject');
  }
  const cert = normalizeCert(product.cert);
  const auto = complianceAutoCheck({
    title: product.title,
    desc: (Array.isArray(product.desc) ? product.desc.join(' ') : product.desc) || '',
    categoryName: categoryNameOf(categoriesOf(), product.categoryId),
    standardCode: product.standardCode || '',
    cert,
    lotNo: product.lot ? product.lot.lotNo : '',
    now,
  });

  const review = product.demandReview || {};
  const attempts = Math.max(Number(review.attempts) || 0, 0);
  const maxAttempts = Math.max(Number(review.maxAttempts) || 0, DEMAND_LIMITS.certAttemptsMax);
  const history = Array.isArray(review.history) ? review.history.slice() : [];

  /* ---------- 通过 ---------- */
  if (action === 'pass') {
    const decision = reviewDecision({ auto, manual: payload.manual || {} });
    if (!decision.ok) return fail('DEMAND_REVIEW_INCOMPLETE', decision.reason);
    const transition = assertTransition(DEMAND_STATUS.pendingCert, DEMAND_STATUS.listed);
    if (transition) return fail(transition.code, transition.message);

    const accepted = acceptedProposalOf(demand);
    const qty = accepted && accepted.proposal ? Math.max(0, Math.trunc(Number(accepted.proposal.qty) || 0)) : 0;
    history.push({ at: now, action: 'passed', note: '合规审核通过，商品上架', by: guard.user.id });
    const nextProduct = {
      ...product,
      status: DEMAND_PRODUCT_STATUS.listed,
      listing: DEMAND_PRODUCT_STATUS.listed,
      // 上架即可售：库存取成交数量（无批次商品按库存出售）
      stock: qty > 0 ? qty : Math.max(1, Math.trunc(Number(demand.targetQty) || 0)),
      reviewedAt: now,
      updatedAt: now,
      demandReview: { ...review, status: DEMAND_PRODUCT_STATUS.listed, lastReason: '', history },
    };
    saveProduct(nextProduct);

    const nextDemand = {
      ...demand,
      status: DEMAND_STATUS.listed,
      updatedAt: now,
      certReview: { attempts, maxAttempts, status: DEMAND_PRODUCT_STATUS.listed, lastReason: '', history },
      timeline: (demand.timeline || []).concat([
        { at: now, by: guard.user.id, action: 'review-passed', note: '平台合规审核通过，商品「' + product.title + '」已上架' },
      ]),
    };
    saveDemand(nextDemand);
    // R5：上架成功后生成履约记录（pending-delivery / dueAt=+7天 / events）并通知买卖双方+平台
    const fulfillmentResult = onDemandListed(nextDemand.id, { atMs: now, actor: guard.user.id });
    return ok({
      action, product: productView(nextProduct, now), demandStatus: nextDemand.status, attempts,
      fulfillment: fulfillmentResult.ok ? fulfillmentResult.data.fulfillment : null,
      fulfillmentNotifications: fulfillmentResult.ok ? fulfillmentResult.data.notifications : [],
    });
  }

  /* ---------- 打回 ---------- */
  const note = String(payload.note || '').trim();
  if (note.length < 2) return fail('DEMAND_REJECT_INVALID', MESSAGES_PRODUCT.rejectReasonRequired, { field: 'note' });
  const autoReason = auto.items.filter((entry) => !entry.ok).map((entry) => entry.label + '（' + entry.detail + '）').join('；');
  const isFinal = attempts >= maxAttempts;
  history.push({ at: now, action: 'rejected', note, by: guard.user.id, final: isFinal });

  const nextProduct = {
    ...product,
    status: isFinal ? DEMAND_PRODUCT_STATUS.rejected : DEMAND_PRODUCT_STATUS.pendingCert,
    listing: isFinal ? DEMAND_PRODUCT_STATUS.rejected : DEMAND_PRODUCT_STATUS.pendingCert,
    updatedAt: now,
    reviewedAt: now,
    demandReview: {
      ...review,
      attempts,
      maxAttempts,
      status: isFinal ? DEMAND_PRODUCT_STATUS.rejected : DEMAND_PRODUCT_STATUS.pendingCert,
      lastReason: note,
      history,
    },
  };
  saveProduct(nextProduct);

  let nextDemandStatus = demand.status;
  if (isFinal) {
    const transition = assertTransition(DEMAND_STATUS.pendingCert, DEMAND_STATUS.rejected);
    if (transition) return fail(transition.code, transition.message);
    nextDemandStatus = DEMAND_STATUS.rejected;
  }
  const nextDemand = {
    ...demand,
    status: nextDemandStatus,
    updatedAt: now,
    certReview: {
      attempts,
      maxAttempts,
      status: isFinal ? DEMAND_PRODUCT_STATUS.rejected : DEMAND_PRODUCT_STATUS.pendingCert,
      lastReason: note,
      history,
    },
    timeline: (demand.timeline || []).concat([
      {
        at: now,
        by: guard.user.id,
        action: isFinal ? 'review-rejected-final' : 'review-rejected',
        note: (isFinal ? '第 ' + attempts + ' 次提交仍不合法，商品作废：' : '合规审核打回（第 ' + attempts + '/' + maxAttempts + ' 次提交）：') + note,
      },
    ]),
  };
  saveDemand(nextDemand);
  return ok({
    action,
    product: productView(nextProduct, now),
    demandStatus: nextDemandStatus,
    final: isFinal,
    attempts,
    maxAttempts,
    attemptsLeft: isFinal ? 0 : Math.max(0, maxAttempts - attempts),
    autoReason,
  });
}

export const bountyProductApi = {
  getDemandProduct,
  generateProduct,
  resubmitCert,
  listComplianceQueue,
  reviewDemandProduct,
};

export default bountyProductApi;
