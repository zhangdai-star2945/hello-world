/**
 * 需求悬赏单 · D3 商品记录与视图（bounty-product-api / 合规审核共用）
 * ------------------------------------------------------------------
 * · `buildDemandProductRecord`：只加字段、不改既有商品结构 ——
 *   origin / demandId / status / sellerType / standardCode / cert / lot / demandReview
 * · `productView`：对外视图（含系统自动检查结果、提交机会、审核留痕）
 * 商品写入仍走 mock-api 的 createProduct（sxg:products 的唯一新增入口）。
 */

import { DEMAND_LIMITS, DEMAND_STATUS_LABEL, DEMAND_PRODUCT_ORIGIN, DEMAND_PRODUCT_STATUS, SELLER_TYPE_ENTERPRISE, acceptedProposalOf } from '../core/demand-bounty.js';
import { complianceAutoCheck } from '../core/demand-compliance.js';
import { certIsExpired, formatCertDate, normalizeCert } from '../core/domain.js';
import { sanitizeListingImages } from '../core/listing-media.js';
import { categoriesOf, categoryNameOf, nowTs } from './bounty-store.js';

/**
 * 商品记录构造（不含 id / sellerId / createdAt —— 由 mock-api 的唯一写入口生成）。
 * @param {object} demand 悬赏单
 * @param {object} claim 中标的 claim
 * @param {object} draft 表单草稿（title / categoryId / priceCents / standardCode / lotNo / producedAt / cert）
 * @param {{now?:number}} [options]
 */
export function buildDemandProductRecord(demand, claim, draft, options = {}) {
  const now = Number(options.now) || nowTs();
  const cert = normalizeCert(draft.cert);
  const categories = categoriesOf();
  const categoryName = categoryNameOf(categories, draft.categoryId);
  const priceCents = Math.trunc(Number(draft.priceCents) || 0);
  const standardCode = String(draft.standardCode || '').trim();
  const lotNo = String(draft.lotNo || '').trim();
  const producedAt = Number(draft.producedAt) || 0;
  const title = String(draft.title || '').trim();
  const desc = String(draft.desc || '').trim();
  const accepted = acceptedProposalOf(demand);
  const qty = accepted && accepted.proposal ? Math.max(0, Math.trunc(Number(accepted.proposal.qty) || 0)) : 0;
  const keywords = [];
  for (const word of [title, '需求驱动', standardCode, categoryName, cert ? cert.issuer : '']) {
    const text = String(word || '').trim();
    if (text && keywords.indexOf(text) < 0) keywords.push(text);
  }
  return {
    title,
    subtitle: ('需求驱动 · ' + (categoryName || '定制商品')).slice(0, 60),
    categoryId: String(draft.categoryId || ''),
    brand: '',
    keywords: keywords.slice(0, 8),
    priceCents,
    originPriceCents: priceCents,
    sales: 0,
    tags: ['需求驱动'],
    emoji: '🌾',
    // 未上架不可售：库存为 0（审核通过时按成交数量补上）
    stock: 0,
    specLabel: '规格',
    specs: [{ id: 's-demand', label: '单规格', priceDeltaCents: 0 }],
    dealId: null,
    rating: 0,
    desc: [
      desc || '由需求悬赏单成交后生成的商品。',
      '来源：需求驱动 · 悬赏单 ' + demand.id + (demand.requesterName ? ' · 发起方 ' + demand.requesterName : ''),
      '供货企业：' + (claim.supplierName || claim.supplierId) + ' · 成交数量 ' + qty + ' ' + (demand.targetUnit || '件'),
      '执行标准：' + standardCode,
      '演示环境：合格证明只保存结构化信息与文件名，不上传文件内容。',
    ],
    // —— 现有商品模型是对象扩展，直接容纳，无需改 schema ——
    sellerType: SELLER_TYPE_ENTERPRISE,
    sellerId: claim.supplierId,
    sellerName: String(claim.supplierName || ''),
    // 企业上架声明与本地图片（含税不改变价格数值/不重算税费；图片仅本机 dataURL，不入云）
    taxIncluded: draft.taxIncluded === true,
    images: sanitizeListingImages(draft.images),
    origin: DEMAND_PRODUCT_ORIGIN,
    demandId: demand.id,
    demandTitle: demand.title,
    requesterId: demand.requesterId,
    requesterName: demand.requesterName || '',
    status: DEMAND_PRODUCT_STATUS.pendingCert,
    listing: DEMAND_PRODUCT_STATUS.pendingCert,
    standardCode,
    lot: { lotNo, producedAt, validUntil: cert ? cert.validUntil : 0 },
    cert,
    // 结构化参数 / 执行标准：直接复用商详的参数表与「执行标准」展示
    standards: { national: standardCode, quality: '', extra: '' },
    params: [
      { group: '执行标准', label: '执行标准号', value: standardCode, filterable: true },
      { group: '规格参数', label: '成交数量', value: qty + ' ' + (demand.targetUnit || '件') },
      { group: '质量与证明', label: '检测机构', value: cert ? cert.issuer : '' },
      { group: '质量与证明', label: '证明编号', value: cert ? cert.certNo : '' },
      { group: '质量与证明', label: '有效期至', value: cert ? formatCertDate(cert.validUntil) : '' },
    ],
    // 审核留痕（3 次提交机会 = 首次 + 打回改 2 次）
    demandReview: {
      attempts: 1,
      maxAttempts: DEMAND_LIMITS.certAttemptsMax,
      status: DEMAND_PRODUCT_STATUS.pendingCert,
      lastReason: '',
      history: [{ at: now, action: 'submitted', note: '第 1 次提交（生成商品）', by: claim.supplierId }],
    },
    createdAt: now,
    updatedAt: now,
  };
}

/** 证明摘要视图 */
export function certView(cert, now) {
  if (!cert) return null;
  return {
    certNo: cert.certNo,
    issuer: cert.issuer,
    issuedAt: cert.issuedAt,
    validUntil: cert.validUntil,
    validUntilLabel: formatCertDate(cert.validUntil),
    conclusion: cert.conclusion,
    fileName: cert.fileName,
    expired: certIsExpired(cert, now),
  };
}

/** 商品对外视图（含系统自动检查结果 / 提交机会 / 审核留痕） */
export function productView(product, now) {
  const review = product.demandReview || {};
  const attempts = Math.max(Number(review.attempts) || 0, 0);
  const cert = normalizeCert(product.cert);
  const auto = complianceAutoCheck({
    title: product.title,
    desc: (Array.isArray(product.desc) ? product.desc.join(' ') : product.desc) || '',
    categoryName: categoryNameOf(categoriesOf(), product.categoryId),
    standardCode: product.standardCode || (product.standards && product.standards.national) || '',
    cert,
    lotNo: product.lot ? product.lot.lotNo : '',
    now,
  });
  const maxAttempts = Math.max(Number(review.maxAttempts) || 0, DEMAND_LIMITS.certAttemptsMax);
  return {
    productId: product.id,
    demandId: product.demandId || '',
    title: product.title,
    categoryId: product.categoryId,
    categoryName: categoryNameOf(categoriesOf(), product.categoryId),
    priceCents: Number(product.priceCents) || 0,
    taxIncluded: typeof product.taxIncluded === 'boolean' ? product.taxIncluded : null,
    images: Array.isArray(product.images) ? product.images.filter(Boolean).slice() : [],
    sellerId: product.sellerId || '',
    sellerName: product.sellerName || '',
    stock: Math.max(0, Math.trunc(Number(product.stock) || 0)),
    status: product.status || DEMAND_PRODUCT_STATUS.pendingCert,
    statusLabel: DEMAND_STATUS_LABEL[product.status] || product.status || '',
    standardCode: product.standardCode || '',
    lot: product.lot || null,
    cert: certView(cert, now),
    certAttempts: attempts,
    certAttemptsMax: maxAttempts,
    attemptsLeft: Math.max(0, maxAttempts - attempts),
    lastReason: review.lastReason || '',
    reviewHistory: Array.isArray(review.history) ? review.history.slice() : [],
    autoCheck: auto,
    canBuy: product.status === DEMAND_PRODUCT_STATUS.listed && Math.max(0, Math.trunc(Number(product.stock) || 0)) > 0,
    updatedAt: Number(product.updatedAt) || 0,
    createdAt: Number(product.createdAt) || 0,
  };
}

export default { buildDemandProductRecord, certView, productView };
