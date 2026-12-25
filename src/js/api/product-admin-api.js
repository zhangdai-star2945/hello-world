/**
 * 定期购 · CR-05 B 端「商品管理」数据服务（api 层）
 * 与既有 api 同一契约：所有方法返回 `{ ok, data, error }` 信封，**失败 resolve、不 throw**。
 *
 * 职责边界（docs/15-batch-cert-design.md §三 §四）：
 *   · 商品资料：params（结构化规格参数）+ standards（国标 / 质量等级 / 行业标准）→ 经 mock-api 的
 *     `updateProductProfile` 写回 `sxg:products`（商品数据的唯一写入口仍在 mock-api）。
 *   · 销售批次 = 生产批次：批次货号、批次合格证明、上架状态都在本模块维护 `sxg:factory:batches`。
 *   · **合格证明只存结构化信息 + 文件名**，绝不存二进制 / base64（纯前端 + localStorage 的硬约束）。
 *
 * 批次上架状态机（唯一口径在 core/domain.js 的 `deriveBatchListing`）：
 *   完工入库(done) ──录货号+证明──> pending-cert ──上架确认──> on-sale ──可售量卖完──> sold-out
 *   两条完工路径（一次性完工 / 分批报工后结批）都只写 goodQty + restockedQty，
 *   本模块读取时统一重算并落库，因此两条路径的行为完全一致。
 */

import { BATCH_STATUS } from '../core/production.js';
import { ERROR_CODES, LISTING_STATUS, MESSAGES, PRODUCT_ADMIN_LIMITS, STORAGE_KEYS } from '../core/constants.js';
import {
  certCompleteError,
  certIsExpired,
  deriveBatchListing,
  findLotDuplicate,
  formatCertDate,
  listingStatusLabel,
  normalizeCert,
  normalizeLotNo,
  normalizeProductParams,
  normalizeProductStandards,
  standardsNationalEmpty,
  validateLotNo,
  validateProductParams,
  withBatchListing,
} from '../core/domain.js';
import api from './mock-api.js';
import { local } from './storage.js';
import { sanitizeListingImages, validateListingMediaDraft } from '../core/listing-media.js';
import { DEFAULT_PRODUCTION, normalizeProductionParams, validateProductionParams } from '../core/production-plan.js';
// 制度 B v2：成本证据类型 / 状态文案（纯常量）；已完工批次写入前先冻结历史快照
import { COST_EVIDENCE_TYPES, COST_EVIDENCE_TYPE_LABEL, COST_EVIDENCE_STATUS_LABEL, SMALL_BATCH_POLICY } from '../core/production-economics.js';
import { freezeLegacySnapshots } from './production-api.js';
import { parseEvidenceDate, shanghaiDayOf } from '../core/cost-intelligence.js';
import { assessEvidenceSubmission, recordCostRiskStrike, getMerchantCostRisk } from './cost-audit-api.js';

const ok = (data) => ({ ok: true, data, error: null });
const fail = (code, message, extra) => ({ ok: false, data: null, error: { code, message, ...(extra || {}) } });

const MESSAGES_ADMIN = {
  loginRequired: MESSAGES.common.loginRequired,
  forbidden: '该功能仅生产经理可用',
  batchNotFound: '生产批次不存在或已被删除',
  productNotFound: MESSAGES.product.notFound,
};

/* ------------------------------------------------------------------ *
 * 一、基础读写与守卫
 * ------------------------------------------------------------------ */

async function requireFactory() {
  const restored = await api.restoreSession();
  const data = restored && restored.ok ? restored.data : null;
  if (!data || !data.session || !data.user) {
    return { user: null, error: fail(ERROR_CODES.UNAUTHORIZED, MESSAGES_ADMIN.loginRequired) };
  }
  // 角色枚举在 core/production.js（USER_ROLE），这里按同一字面值比较，避免多一层纯函数依赖
  if ((data.user.role || 'shopper') !== 'factory') {
    // 与生产端同一口径：越权一律 FORBIDDEN（ERROR_CODES 里没有该枚举，沿用 production-api 的写法）
    return { user: data.user, error: fail('FORBIDDEN', MESSAGES_ADMIN.forbidden) };
  }
  return { user: data.user, error: null };
}

const readArray = (key) => {
  const raw = local.get(key, []);
  return Array.isArray(raw) ? raw : [];
};

/**
 * B 端看到的批次 = 生产端完工的真实批次 + 演示用的种子在售批次（CR-05 第二步把种子批次单独放
 * sxg:sale:batches，避免污染生产端不变量）。用 __key 记住归属域，写回时按域落库。
 */
const readBatchesRaw = () => readArray(STORAGE_KEYS.factoryBatches).map((batch) => ({ ...batch, __key: STORAGE_KEYS.factoryBatches }))
  .concat(readArray(STORAGE_KEYS.saleBatches).map((batch) => ({ ...batch, __key: STORAGE_KEYS.saleBatches })));
const readProductsRaw = () => readArray(STORAGE_KEYS.products);

const findBatch = (batchId) => {
  const batches = readBatchesRaw();
  const index = batches.findIndex((batch) => batch && batch.batchId === batchId);
  return { batches, index, batch: index >= 0 ? batches[index] : null };
};

/**
 * 读取全部批次并**在内存里现算派生字段**（sellableQty / soldQty / listing）。
 *
 * ⚠ CR05-DOMAIN-WRITE-01（已修）：这里**绝不写库**。
 * 原实现把「合并两个域后的全量」整体写回 `sxg:factory:batches`，导致
 * 种子销售批次被复制进生产域、`__key` 域标记被持久化（数据损坏且不可自愈）。
 * 现在：读 = 纯计算；确需落库的派生字段由明确写操作（publishBatch / recordBatchSale /
 * completeBatch）负责。`__key` 是读取期的临时标记，任何持久化路径都必须剥离。
 */
function readBatchesNormalized(now = Date.now()) {
  return readBatchesRaw().map((batch) => withBatchListing(batch, now));
}

/** 持久化前的净化：剥掉读取期临时标记 __key（它不是数据） */
export function stripTransientFields(batch) {
  if (!batch || typeof batch !== "object") return batch;
  const clean = { ...batch };
  delete clean.__key;
  return clean;
}

/** 写回某一条批次（保持原顺序；按 found.batch.__key 决定落在哪个域） */
function writeBatch(batchId, nextBatch) {
  const found = findBatch(batchId);
  if (!found.batch) return false;
  const key = found.batch.__key || STORAGE_KEYS.factoryBatches;
  const list = readArray(key);
  const index = list.findIndex((batch) => batch && batch.batchId === batchId);
  if (index < 0) return false;
  const clean = { ...nextBatch };
  delete clean.__key;
  list[index] = clean;
  local.set(key, list);
  return true;
}

/** 批次一句话身份：'批次 PB... · 五常大米 · 5kg' */
function batchTitle(batch) {
  const item = batch || {};
  return '批次 ' + (item.batchId || '—') + ' · ' + (item.title || '未知商品')
    + (item.specLabel ? ' · ' + item.specLabel : '');
}

/* ------------------------------------------------------------------ *
 * 二、商品列表（含批次与状态汇总）
 * ------------------------------------------------------------------ */

/** 把一个批次的对外视图补齐展示文案（不落库） */
function batchView(batch, now) {
  const derived = deriveBatchListing(batch, now);
  const cert = normalizeCert(batch.cert);
  const evidence = evidenceSummary(batch.costEvidence);
  return {
    batchId: batch.batchId,
    productId: batch.productId,
    specId: batch.specId,
    title: batch.title,
    emoji: batch.emoji,
    specLabel: batch.specLabel,
    status: batch.status,
    qty: Number(batch.qty) || 0,
    goodQty: batch.goodQty === null || batch.goodQty === undefined ? null : Number(batch.goodQty),
    defectQty: batch.defectQty === null || batch.defectQty === undefined ? null : Number(batch.defectQty),
    completedAt: Number(batch.completedAt) || 0,
    // 成本与凭证状态（商家可见：自己的申报与平台核验结论；不含任何平台侧估算/基线字段）
    costCents: Number(batch.costCents) > 0 ? Math.round(Number(batch.costCents)) : null,
    costEvidence: evidence,
    costEvidenceStatus: evidence ? evidence.status : 'none',
    costEvidenceStatusLabel: evidence ? evidence.statusLabel : COST_EVIDENCE_STATUS_LABEL.none,
    costLocked: batch.status === BATCH_STATUS.done,
    costLockNotice: batch.status === BATCH_STATUS.done ? '已完工成本锁定，仅档案更正，不重算已锁定补贴' : '',
    postCompletionEditCount: Array.isArray(batch.postCompletionEdits) ? batch.postCompletionEdits.length : 0,
    lotNo: normalizeLotNo(batch.lotNo),
    sellableQty: derived.sellableQty,
    soldQty: derived.soldQty,
    remainingQty: Math.max(0, derived.sellableQty - derived.soldQty),
    listing: derived.listing,
    listingLabel: listingStatusLabel(derived.listing),
    cert: cert
      ? {
          certNo: cert.certNo,
          issuer: cert.issuer,
          issuedAt: cert.issuedAt,
          validUntil: cert.validUntil,
          conclusion: cert.conclusion,
          fileName: cert.fileName,
          uploadedAt: cert.uploadedAt,
          expired: certIsExpired(cert, now),
          complete: certCompleteError(cert) === null,
        }
      : null,
    certExpired: derived.certExpired,
    // 未完工批次不能上架；这里给页面一个明确的可用性判断
    publishable: batch.status === BATCH_STATUS.done
      && Boolean(normalizeLotNo(batch.lotNo))
      && !certCompleteError(cert)
      && !certIsExpired(cert, now)
      && derived.listing !== LISTING_STATUS.soldOut,
  };
}

/**
 * P4：保存商品的生产参数（良品率 / 最小批量 / 产能上限 / 提前期）
 * 校验口径见 core/production-plan.js 的 validateProductionParams（良品率 (0,1]、最小批量 ≥1、上限 ≥ 最小批量）
 * @param {string} productId
 * @param {{ yieldRate?:number, minBatchQty?:number, capacityCapPerPeriod?:number|null, leadTimeDays?:number|null }} payload
 */
export async function saveProductionProfile(productId, payload = {}) {
  const guard = await requireFactory();
  if (guard.error) return guard.error;
  const products = readProductsRaw();
  const product = products.find((item) => item && item.id === productId);
  if (!product) return fail(ERROR_CODES.PRODUCT_NOT_FOUND, MESSAGES_ADMIN.productNotFound);

  const input = {
    yieldRate: payload.yieldRate,
    minBatchQty: payload.minBatchQty,
    capacityCapPerPeriod: payload.capacityCapPerPeriod,
    leadTimeDays: payload.leadTimeDays,
  };
  const error = validateProductionParams(input);
  if (error) return fail(ERROR_CODES.INVALID_PARAMS, error.message, { field: error.field });

  const normalized = normalizeProductionParams({ production: input, specs: [] });
  const saved = await api.updateProductionParams(productId, {
    yieldRate: normalized.yieldRate,
    minBatchQty: normalized.minBatchQty,
    capacityCapPerPeriod: normalized.capacityCapPerPeriod,
    leadTimeDays: normalized.leadTimeDays,
  });
  if (!saved.ok) return saved;
  return ok({ productId, production: normalized, defaulted: normalized.defaulted, fields: normalized.fields });
}

/** 汇总一组批次的上架状态计数 */
function summarize(batches, now) {
  const summary = {
    total: batches.length,
    onSale: 0,
    pendingCert: 0,
    soldOut: 0,
    notReady: 0,
    sellableQty: 0,
    soldQty: 0,
  };
  for (const batch of batches) {
    const view = batchView(batch, now);
    summary.sellableQty += view.sellableQty;
    summary.soldQty += view.soldQty;
    if (view.listing === LISTING_STATUS.onSale) summary.onSale += 1;
    else if (view.listing === LISTING_STATUS.soldOut) summary.soldOut += 1;
    else if (view.listing === LISTING_STATUS.pendingCert) summary.pendingCert += 1;
    else summary.notReady += 1;
  }
  return summary;
}

/**
 * B 端商品列表：每个商品的规格参数 / 执行标准 + 按规格分组的批次与状态汇总。
 * 只读商品与批次；派生字段会顺带落库（见 readBatchesNormalized）。
 */
export async function listProductsForAdmin() {
  const guard = await requireFactory();
  if (guard.error) return guard.error;
  const now = Date.now();
  const catalog = readProductsRaw();
  if (!catalog.length) return ok({ products: [], tasks: adminTodoListSync(now) });
  const batches = readBatchesNormalized(now);

  const products = catalog.map((product) => {
    const specs = Array.isArray(product.specs) && product.specs.length
      ? product.specs
      : [{ id: '', label: product.specLabel || '默认规格' }];
    // 结构化参数 vs CR-02 派生 7 行：结构化行一定带 group
    const hasGroups = Array.isArray(product.params) && product.params.some((row) => row && row.group);
    const paramsFallback = !hasGroups;
    const groups = specs.map((spec) => {
      const list = batches.filter((batch) => batch.productId === product.id && (batch.specId || '') === (spec.id || ''));
      return {
        specId: spec.id || '',
        specLabel: spec.label || '',
        batches: list.map((batch) => batchView(batch, now)),
        summary: summarize(list, now),
      };
    });
    // 兜底：批次里出现了商品目录里没有的规格时，也要能看见（避免「有批次却查不到」）
    const knownSpecIds = new Set(specs.map((spec) => spec.id || ''));
    const orphans = batches.filter((batch) => batch.productId === product.id && !knownSpecIds.has(batch.specId || ''));
    if (orphans.length) {
      groups.push({
        specId: orphans[0].specId || '',
        specLabel: orphans[0].specLabel || '其它规格',
        batches: orphans.map((batch) => batchView(batch, now)),
        summary: summarize(orphans, now),
      });
    }
    return {
      productId: product.id,
      title: product.title,
      subtitle: product.subtitle || '',
      emoji: product.emoji || '🛍️',
      categoryId: product.categoryId || '',
      brand: product.brand || '',
      sellerId: product.sellerId || '',
      sellerName: product.sellerName || '',
      priceCents: Math.trunc(Number(product.priceCents) || 0),
      originPriceCents: Math.trunc(Number(product.originPriceCents) || 0),
      // 企业上架声明与本地图片：旧商品缺 taxIncluded → null（页面显示「未标注」），不误称不含税
      taxIncluded: typeof product.taxIncluded === 'boolean' ? product.taxIncluded : null,
      images: Array.isArray(product.images) ? product.images.filter(Boolean).slice(0, 6) : [],
      specs: specs.map((spec) => ({ id: spec.id || '', label: spec.label || '' })),
      // 老商品（回退 7 行）的 params 没有分组信息 —— 用它区分「CR-05 结构化参数」与「CR-02 派生 7 行」，
      // 页面据此：结构化 → 铺开可编辑行；回退态 → 只给一条空行让 B 端开始录入。
      params: paramsFallback || !hasGroups ? [] : normalizeProductParams(product.params),
      paramsFallback: paramsFallback || !hasGroups,
      standards: normalizeProductStandards(product.standards),
      // P4：生产参数（未填时给出保守默认并标记，页面据此提示）
      production: (() => {
        const params = normalizeProductionParams(product);
        return {
          yieldRate: params.yieldRate,
          minBatchQty: params.minBatchQty,
          capacityCapPerPeriod: params.capacityCapPerPeriod,
          leadTimeDays: params.leadTimeDays,
        };
      })(),
      productionDefaulted: normalizeProductionParams(product).defaulted,
      standardsNationalEmpty: standardsNationalEmpty(product.standards),
      groups,
      summary: summarize(
        batches.filter((batch) => batch.productId === product.id),
        now,
      ),
    };
  });

  return ok({
    products,
    // 只统计「有批次或有资料缺失」的商品，避免把 18 条全部铺开
    tasks: adminTodoListSync(now),
    limits: PRODUCT_ADMIN_LIMITS,
    // R3：当前生产经理/商户的重复失信限制状态（商家可见自身限制：原因与解除日期；不含任何平台观察字段）
    costRisk: (() => {
      const r = getMerchantCostRisk(merchantIdOf(guard.user), now);
      return {
        restricted: r.restricted,
        restrictedUntil: r.restrictedUntil,
        restrictedUntilText: r.restrictedUntil ? shanghaiDayOf(r.restrictedUntil) : '',
        annualStrikeCount: r.annualStrikeCount,
        annualLimit: r.annualLimit,
        restrictionDays: r.restrictionDays,
        expired: r.expired === true,
        notice: r.restricted
    ? '成本凭证受限：自然年内成本凭证核对失败/被驳回（含核验虚报）已累计 ' + r.annualStrikeCount + ' 次（达 ' + r.annualLimit + ' 次触发 ' + r.restrictionDays + ' 天限制）。自报批次成本暂停用于保底至 ' + shanghaiDayOf(r.restrictedUntil) + '，期间不可提交新的成本凭证，且仅平台已核验的批次成本可补；平台人工撤销误判后可提前解除。'
          : (r.expired ? '此前的自报成本限制期已届满，已自动恢复；自然年内累计失信次数仍保留，再失信会再次触发 ' + r.restrictionDays + ' 天限制。' : ''),
      };
    })(),
  });
}

/* ------------------------------------------------------------------ *
 * 三、商品资料（params / standards）
 * ------------------------------------------------------------------ */

/**
 * 保存商品资料（规格参数 + 执行标准）
 * @param {string} productId
 * @param {{ params?: Array, standards?: object }} payload
 */
export async function saveProductProfile(productId, payload = {}) {
  const guard = await requireFactory();
  if (guard.error) return guard.error;
  const products = readProductsRaw();
  const product = products.find((item) => item && item.id === productId);
  if (!product) return fail(ERROR_CODES.PRODUCT_NOT_FOUND, MESSAGES_ADMIN.productNotFound);

  const params = normalizeProductParams(payload.params);
  const paramsError = validateProductParams(params);
  if (paramsError) {
    return fail(ERROR_CODES.INVALID_PARAMS, paramsError.message, { field: paramsError.field });
  }
  const standards = normalizeProductStandards(payload.standards);
  const saved = await api.updateProductProfile(productId, { params, standards });
  if (!saved.ok) return saved;
  return ok({
    productId,
    params,
    standards,
    standardsNationalEmpty: standardsNationalEmpty(standards),
  });
}

/**
 * 保存企业商品的「展示资料」：含税声明 + 本地图片（售价数值不变、不重算税费）。
 * 发布入口在需求成交后的商品表单（bounty-product-api.generateProduct）；这里供 B 端商品管理/编辑页回填与修改。
 * @param {string} productId
 * @param {{ taxIncluded?:boolean, images?:string[] }} payload
 */
export async function saveProductListingMedia(productId, payload = {}) {
  const guard = await requireFactory();
  if (guard.error) return guard.error;
  const products = readProductsRaw();
  const product = products.find((item) => item && item.id === productId);
  if (!product) return fail(ERROR_CODES.PRODUCT_NOT_FOUND, MESSAGES_ADMIN.productNotFound);
  const mediaError = validateListingMediaDraft({ taxIncluded: payload.taxIncluded, images: payload.images });
  if (mediaError) return fail(ERROR_CODES.INVALID_PARAMS, mediaError.message, { field: mediaError.field });
  const taxIncluded = typeof payload.taxIncluded === 'boolean'
    ? payload.taxIncluded
    : (typeof product.taxIncluded === 'boolean' ? product.taxIncluded : false);
  const images = payload.images !== undefined
    ? sanitizeListingImages(payload.images)
    : (Array.isArray(product.images) ? product.images.slice(0, 6) : []);
  const saved = await api.updateProductProfile(productId, { taxIncluded, images });
  if (!saved.ok) return saved;
  return ok({
    productId,
    title: product.title || '',
    priceCents: Math.trunc(Number(product.priceCents) || 0),
    taxIncluded,
    taxIncludedLabel: taxIncluded ? '含税' : '不含税',
    images,
  });
}

/* ------------------------------------------------------------------ *
 * 四、批次货号 / 合格证明 / 上架 / 售出
 * ------------------------------------------------------------------ */

/** 只允许对「已完工入库」的批次录入货号与证明（没货量就没有可售批次） */
function requireDoneBatch(guardPayload) {
  const { batch } = guardPayload;
  if (batch.status !== BATCH_STATUS.done) {
    return fail(ERROR_CODES.BATCH_NOT_READY, MESSAGES.productsAdmin.batchNotDone, { batchId: batch.batchId });
  }
  return null;
}

/** 保存批次货号（同 productId+specId 下唯一） */
/**
 * 生产成本归一：接受「元」（number/字符串，最多两位小数）或 { costCents }，统一落成**整数分**。
 * 空 / null / undefined / '' → null（企业未上传，页面不展示）。
 * 非法（≤0、非数字、超过两位小数）→ 返回 { error }。
 */
export function normalizeCostCents(value) {
  if (value === undefined || value === null || value === '') return { costCents: null };
  const raw = String(value).trim();
  if (!raw) return { costCents: null };
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) {
    return { error: '生产成本须为大于 0 的数字（最多两位小数）' };
  }
  const cents = Math.round(Number(raw) * 100);
  if (!Number.isFinite(cents) || cents <= 0) return { error: '生产成本须大于 0' };
  return { costCents: cents };
}

/* ------------------------------------------------------------------ *
 * 制度 B v2 · 成本凭证（costEvidence）与完工后成本锁定
 * ------------------------------------------------------------------ */
const costsOfActor = (user) => String((user && (user.id || user.phone || user.nickname)) || 'factory');
const merchantIdOf = (user) => String((user && (user.id || user.phone)) || 'factory');
const merchantNameOf = (user) => String((user && (user.shopName || user.nickname || user.name)) || '生产经理老周');
function evidenceMetaOf(user, at) {
  return { at, by: costsOfActor(user), submittedByName: String((user && user.nickname) || ''), merchantId: merchantIdOf(user), merchantName: merchantNameOf(user) };
}
/** 对保存前的凭证执行自动核对并决定初始状态：auto_passed / pending / rejected(auto)；失信则记 strike */
const MERCHANT_SAFE_AUTO_REJECT = {
  EVIDENCE_SELF_ISSUED: '开票方为商户自身（自开票），凭证无效',
  INVOICE_DUPLICATE: '发票号/凭证号已在平台其他批次使用（重复票号）',
  EVIDENCE_DATE_AFTER_COMPLETION: '票据日期晚于完工/参考日',
  EVIDENCE_DATE_UNREASONABLE: '票据日期超出合理期限（超过 365 天）',
};
/** 商家可见的自动拒绝原因：只翻译硬拒绝规则，不暴露平台侧成本偏差/隐形成本等观察措辞 */
function merchantSafeAutoRejectReason(autoCheck) {
  const checks = autoCheck && autoCheck.checks && typeof autoCheck.checks === 'object' ? autoCheck.checks : {};
  const phrases = [];
  for (const key of Object.keys(checks)) {
    const chk = checks[key];
    if (chk && chk.status === 'fail' && MERCHANT_SAFE_AUTO_REJECT[chk.code] && phrases.indexOf(MERCHANT_SAFE_AUTO_REJECT[chk.code]) < 0) phrases.push(MERCHANT_SAFE_AUTO_REJECT[chk.code]);
  }
  return '自动核对未通过：' + (phrases.join('；') || '凭证不符合结构化核验要求') + '（凭证已驳回，不计入保底）';
}
function assessForBatch(batch, evidence, unitCostCents, at) {
  const autoCheck = assessEvidenceSubmission({ batch, evidence, unitCostCents, qty: batch && batch.qty, now: at });
  const next = { ...evidence, autoCheck };
  if (autoCheck.verdict === 'auto_passed') { next.status = 'auto_passed'; next.rejectedBy = ''; next.rejectReason = ''; }
  else if (autoCheck.verdict === 'rejected') { next.status = 'rejected'; next.rejectedBy = 'auto'; next.rejectReason = merchantSafeAutoRejectReason(autoCheck); }
  else { next.status = 'pending'; next.rejectedBy = ''; next.rejectReason = ''; }
  let risk = null;
  if (autoCheck.strikeWorthy) risk = recordCostRiskStrike({ evidence: next, batch, autoCheck, kind: 'auto_fail', reason: autoCheck.summary, codes: autoCheck.codes, now: at });
  return { evidence: next, autoCheck, risk };
}
function evidenceNoticeOf(autoCheck, isDone) {
  if (!autoCheck || autoCheck.verdict === 'needs_manual') return '成本凭证已提交，待平台人工核验；核验通过前不用于保底';
  if (autoCheck.verdict === 'auto_passed') return '成本凭证自动核对全部通过（待平台人工确认）；确认前不用于保底核算' + (isDone ? '（批次已完工：快照已锁定收入/数量/固定费/封顶档与凭证状态，平台确认通过后按完工锁定快照一次性补算）' : '') + '；若批次已完工且已锁定补算，仍以锁定快照为准';
  return '自动核对未通过，凭证已记为已驳回且不计入保底：' + String(autoCheck.summary || '').replace(/^自动核对拒绝：/, '');
}
function costRiskFailure(risk) {
  return fail('COST_RISK_RESTRICTED', '因自然年内成本凭证核对失败/被驳回（含核验虚报）已累计 ' + risk.annualStrikeCount + ' 次，您的自报批次成本暂停用于保底至 ' + (risk.restrictedUntil ? shanghaiDayOf(risk.restrictedUntil) : '—') + '（' + risk.restrictionDays + ' 天限制期）；期间不可提交新的成本凭证，且仅平台已核验的批次成本可补。', { restrictedUntil: risk.restrictedUntil, annualStrikeCount: risk.annualStrikeCount, annualLimit: risk.annualLimit });
}
function riskViewOf(merchantId, now, lastRisk) {
  const r = getMerchantCostRisk(merchantId, now);
  const triggered = Boolean(lastRisk && lastRisk.triggeredRestriction);
  return { restricted: r.restricted, restrictedUntil: r.restrictedUntil, annualStrikeCount: r.annualStrikeCount, annualLimit: r.annualLimit, restrictionDays: r.restrictionDays, expired: r.expired === true, triggeredRestriction: triggered, notice: r.restricted ? '自报批次成本暂停用于保底至 ' + shanghaiDayOf(r.restrictedUntil) + '（自然年内失信 ' + r.annualStrikeCount + ' 次 / 达 ' + r.annualLimit + ' 次触发 ' + r.restrictionDays + ' 天限制）' : '' };
}

/**
 * 解析批次成本入参：
 *   · costYuan：元（最多两位小数，字符串/数字）→ 转整数分；
 *   · costCents：已是整数分（正数、整数）→ 原样校验，避免「分被当元」放大 100 倍；
 *   · 两者都未提供 → null（不改成本）。
 */
function parseBatchCostPayload(payload) {
  if (Object.prototype.hasOwnProperty.call(payload, 'costCents')) {
    const raw = payload.costCents;
    if (raw === undefined || raw === null || raw === '') return { provided: true, costCents: null };
    const n = Number(raw);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n <= 0) return { provided: true, error: '成本（costCents）须为大于 0 的整数分' };
    return { provided: true, costCents: n };
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'costYuan')) {
    const parsed = normalizeCostCents(payload.costYuan);
    if (parsed.error) return { provided: true, error: parsed.error };
    return { provided: true, costCents: parsed.costCents };
  }
  return { provided: false, costCents: null };
}

/**
 * 校验并归一成本凭证：type 必须为枚举之一，referenceNo 必填（去空白后非空、≤80 字），note ≤200 字，fileName 只记文件名。
 * **status 一律为 pending**：商家提交时不能自带 verified / rejected（核验权只在平台 cost-audit-api）。
 * @returns {{evidence:object}|{error:string, field?:string}}
 */
export function normalizeCostEvidence(raw, meta = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: '请选择成本凭证类型并填写凭证号及结构化凭证字段（开票方/日期/金额/数量/单位）', field: 'costEvidence' };
  }
  const type = String(raw.type || '').trim();
  if (COST_EVIDENCE_TYPES.indexOf(type) < 0) {
    return { error: '成本凭证类型非法，可选：' + COST_EVIDENCE_TYPES.map((t) => COST_EVIDENCE_TYPE_LABEL[t] + '(' + t + ')').join(' / '), field: 'costEvidence.type' };
  }
  const referenceNo = String(raw.referenceNo === null || raw.referenceNo === undefined ? '' : raw.referenceNo).trim();
  if (!referenceNo) return { error: '凭证号 referenceNo 必填（如采购发票号 / 报工单号 / 工资表编号）', field: 'costEvidence.referenceNo' };
  if (referenceNo.length > 80) return { error: '凭证号不能超过 80 个字符', field: 'costEvidence.referenceNo' };
  // R3 结构化字段：发票号（采购发票必填；其他类型可留空，自动以凭证号作为唯一性键）
  const invoiceNo = String(raw.invoiceNo === null || raw.invoiceNo === undefined ? '' : raw.invoiceNo).trim();
  if (type === 'purchase-invoice' && !invoiceNo) return { error: '采购发票必须填写发票号 invoiceNo（平台内唯一，不可重复使用）', field: 'costEvidence.invoiceNo' };
  if (invoiceNo.length > 80) return { error: '发票号不能超过 80 个字符', field: 'costEvidence.invoiceNo' };
  const issuerName = String(raw.issuerName === null || raw.issuerName === undefined ? '' : raw.issuerName).trim();
  if (!issuerName) return { error: '开票方 / 出具方名称 issuerName 必填（不得与商户名相同）', field: 'costEvidence.issuerName' };
  if (issuerName.length > 80) return { error: '开票方名称不能超过 80 个字符', field: 'costEvidence.issuerName' };
  const invoiceDate = parseEvidenceDate(raw.invoiceDate);
  if (invoiceDate === null) return { error: '票据日期 invoiceDate 必填且须为有效日期（YYYY-MM-DD）', field: 'costEvidence.invoiceDate' };
  let amountCents = null;
  if (raw.amountCents !== undefined && raw.amountCents !== null && raw.amountCents !== '') {
    const n = Number(raw.amountCents);
    if (Number.isFinite(n) && Number.isInteger(n) && n > 0) amountCents = n;
  } else if (raw.amountYuan !== undefined && raw.amountYuan !== null && raw.amountYuan !== '') {
    const parsedAmount = normalizeCostCents(raw.amountYuan);
    if (parsedAmount.costCents) amountCents = parsedAmount.costCents;
  }
  if (amountCents === null) return { error: '凭证金额 amountCents 必填且须为大于 0 的整数分（页面按元填写后自动换算）', field: 'costEvidence.amountCents' };
  const quantity = Number(raw.quantity);
  if (raw.quantity === null || raw.quantity === undefined || raw.quantity === '' || !Number.isFinite(quantity) || quantity <= 0) {
    return { error: '凭证数量 quantity 必填且须大于 0（按凭证单位填写，如 8 件 / 40 kg / 8 罐）', field: 'costEvidence.quantity' };
  }
  const unit = String(raw.unit === null || raw.unit === undefined ? '' : raw.unit).trim();
  if (!unit) return { error: '凭证单位 unit 必填（如 件 / kg / 罐 / 盒 / 只）', field: 'costEvidence.unit' };
  if (unit.length > 12) return { error: '凭证单位不能超过 12 个字符', field: 'costEvidence.unit' };
  const note = raw.note === null || raw.note === undefined ? '' : String(raw.note).trim();
  if (note.length > 200) return { error: '凭证备注不能超过 200 个字符', field: 'costEvidence.note' };
  let fileName = raw.fileName === null || raw.fileName === undefined ? '' : String(raw.fileName).trim();
  if (/^data:|;base64,/i.test(fileName)) return { error: '凭证附件只登记文件名，不接受文件内容 / base64', field: 'costEvidence.fileName' };
  fileName = fileName.replace(/\\/g, '/').split('/').pop() || '';
  if (fileName.length > 120) return { error: '凭证附件文件名不能超过 120 个字符', field: 'costEvidence.fileName' };
  const at = Number(meta.at) || Date.now();
  return {
    evidence: {
      type,
      referenceNo,
      invoiceNo,
      issuerName,
      invoiceDate,
      amountCents,
      quantity: Math.round(quantity * 1000) / 1000,
      unit,
      ...(note ? { note } : {}),
      ...(fileName ? { fileName } : {}),
      submittedAt: at,
      submittedBy: String(meta.by || 'factory'),
      submittedByName: String(meta.submittedByName || ''),
      merchantId: String(meta.merchantId || meta.by || 'factory'),
      merchantName: String(meta.merchantName || ''),
      status: 'pending',
    },
  };
}

/** 对外（商家侧）可读的凭证摘要：状态/类型/凭证号/备注/附件名/提交与核验时间/驳回原因；不含任何平台内部估算 */
export function evidenceSummary(evidence) {
  if (!evidence || typeof evidence !== 'object') return null;
  const status = ['pending', 'auto_passed', 'verified', 'rejected'].indexOf(evidence.status) >= 0 ? evidence.status : 'pending';
  return {
    type: String(evidence.type || ''),
    typeLabel: COST_EVIDENCE_TYPE_LABEL[evidence.type] || String(evidence.type || ''),
    referenceNo: String(evidence.referenceNo || ''),
    invoiceNo: String(evidence.invoiceNo || ''),
    issuerName: String(evidence.issuerName || ''),
    invoiceDate: evidence.invoiceDate ? Number(evidence.invoiceDate) : null,
    invoiceDateText: evidence.invoiceDate ? shanghaiDayOf(evidence.invoiceDate) : '',
    amountCents: evidence.amountCents !== undefined && Number.isFinite(Number(evidence.amountCents)) ? Math.round(Number(evidence.amountCents)) : null,
    quantity: evidence.quantity !== undefined && Number.isFinite(Number(evidence.quantity)) ? Number(evidence.quantity) : null,
    unit: String(evidence.unit || ''),
    note: String(evidence.note || ''),
    fileName: String(evidence.fileName || ''),
    status,
    statusLabel: COST_EVIDENCE_STATUS_LABEL[status] || '待核验',
    submittedAt: Number(evidence.submittedAt) || 0,
    submittedBy: String(evidence.submittedBy || ''),
    verifiedAt: evidence.verifiedAt ? Number(evidence.verifiedAt) : null,
    verifiedBy: evidence.verifiedBy ? String(evidence.verifiedBy) : '',
    rejectReason: String(evidence.rejectReason || ''),
    rejectedBy: String(evidence.rejectedBy || ''),
  };
}

/**
 * 完工后成本/凭证改动档案记录（只增不改；仅平台监督队列可见，商家接口不返回本数组）：
 * 记录时间、旧/新成本、新旧凭证摘要；明确 effect='archive-only'（不重算已锁定补贴）。
 */
function buildCostEditRecord(batch, newCostCents, newEvidence, at, by) {
  const oldCost = Number(batch.costCents) > 0 ? Math.round(Number(batch.costCents)) : null;
  const nextCost = Number(newCostCents) > 0 ? Math.round(Number(newCostCents)) : null;
  const oldEv = evidenceSummary(batch.costEvidence);
  const newEv = evidenceSummary(newEvidence);
  const fingerprint = (ev) => (ev ? JSON.stringify([ev.type, ev.referenceNo, ev.note || '', ev.fileName || '']) : '');
  const costChanged = oldCost !== nextCost;
  const evidenceChanged = fingerprint(oldEv) !== fingerprint(newEv);
  if (!costChanged && !evidenceChanged) return null;
  const snap = batch.economicsSnapshot && typeof batch.economicsSnapshot === 'object' ? batch.economicsSnapshot : null;
  return {
    at,
    by: String(by || 'factory'),
    oldCostCents: oldCost,
    newCostCents: nextCost,
    costChanged,
    evidenceChanged,
    evidence: newEvidence ? { ...newEvidence } : null,
    oldEvidence: oldEv,
    deltaCents: (nextCost || 0) - (oldCost || 0),
    effect: 'archive-only',
    subsidyEffect: 'none',
    snapshotPolicyVersion: snap ? String(snap.policyVersion || '') : '',
    snapshotLockedSubsidyCents: snap && Number.isFinite(Number(snap.subsidyCents)) ? Number(snap.subsidyCents) : null,
    notice: '已完工成本锁定，仅档案更正，不重算已锁定补贴',
  };
}

/**
 * 录入 / 修改批次成本与凭证（新流程：可在待排产 / 生产中 / 已完工任意未取消阶段提交，平台核验通过后才可信）：
 *   · costCents / costYuan 必填且 > 0；
 *   · costEvidence 必填（type 枚举 + referenceNo 必填），提交后 status='pending'；
 *   · 已完工批次先冻结快照；成本/凭证改动写入 postCompletionEdits（仅档案，不改 economicsSnapshot，不重算补贴）。
 */
export async function saveBatchCost(batchId, payload = {}) {
  const guard = await requireFactory();
  if (guard.error) return guard.error;
  const found = findBatch(batchId);
  if (!found.batch) return fail('BATCH_NOT_FOUND', MESSAGES_ADMIN.batchNotFound);
  if ((found.batch.__key || STORAGE_KEYS.factoryBatches) !== STORAGE_KEYS.factoryBatches) {
    return fail('FORBIDDEN', '种子销售批次不支持录入生产成本凭证，请在生产批次录入');
  }
  if (found.batch.status === BATCH_STATUS.canceled) {
    return fail('INVALID_STATE', '已取消的批次不能录入生产成本');
  }
  const parsed = parseBatchCostPayload(payload);
  if (!parsed.provided) return fail(ERROR_CODES.INVALID_PARAMS, '请填写批次生产成本', { field: 'costCents' });
  if (parsed.error) return fail(ERROR_CODES.INVALID_PARAMS, parsed.error, { field: 'costCents' });
  if (parsed.costCents === null) return fail(ERROR_CODES.INVALID_PARAMS, '请填写大于 0 的批次生产成本', { field: 'costCents' });
  const at = Date.now();
  const by = costsOfActor(guard.user);
  const mId = merchantIdOf(guard.user);
  const riskNow = getMerchantCostRisk(mId, at);
  if (riskNow.restricted) return costRiskFailure(riskNow);
  const checked = normalizeCostEvidence(payload.costEvidence, evidenceMetaOf(guard.user, at));
  if (checked.error) return fail('COST_EVIDENCE_REQUIRED', '录入批次成本必须提交成本凭证：' + checked.error, { field: checked.field || 'costEvidence' });
  const isDone = found.batch.status === BATCH_STATUS.done;
  // 已完工批次：先把可能存在的旧批快照冻结（避免本次改成本影响历史补贴），再写档案
  if (isDone) await freezeLegacySnapshots();
  const fresh = findBatch(batchId).batch || found.batch;
  const now = Date.now();
  // R3 自动核对（金额/数量单位/日期/票号唯一/开票方/成本偏差）决定状态并可能记失信
  const assessed = assessForBatch(fresh, checked.evidence, parsed.costCents, now);
  const finalEvidence = assessed.evidence;
  const next = { ...fresh, costCents: parsed.costCents, costEvidence: finalEvidence, updatedAt: now };
  let edit = null;
  if (isDone) {
    edit = buildCostEditRecord(fresh, parsed.costCents, finalEvidence, now, by);
    if (edit) next.postCompletionEdits = [...(Array.isArray(fresh.postCompletionEdits) ? fresh.postCompletionEdits : []), edit];
  }
  writeBatch(batchId, next);
  const autoNotice = evidenceNoticeOf(assessed.autoCheck, isDone);
  const notice = isDone ? '已完工成本锁定，仅档案更正，不重算已锁定补贴；' + autoNotice : autoNotice;
  return ok({
    batch: batchView(next, now),
    costCents: parsed.costCents,
    costEvidence: evidenceSummary(finalEvidence),
    autoCheck: { verdict: assessed.autoCheck.verdict, codes: assessed.autoCheck.codes, summary: assessed.autoCheck.summary, strikeWorthy: assessed.autoCheck.strikeWorthy },
    evidenceNotice: autoNotice,
    costRisk: riskViewOf(mId, now, assessed.risk),
    costLocked: isDone,
    costLockNotice: isDone ? '已完工成本锁定，仅档案更正，不重算已锁定补贴' : '',
    notice,
    postCompletionEdit: Boolean(edit),
  });
}

export async function saveBatchLot(batchId, payload = {}) {
  const guard = await requireFactory();
  if (guard.error) return guard.error;
  const found = findBatch(batchId);
  if (!found.batch) return fail('BATCH_NOT_FOUND', MESSAGES_ADMIN.batchNotFound);
  const notReady = requireDoneBatch(found);
  if (notReady) return notReady;

  const lotNo = normalizeLotNo(payload.lotNo);
  const shapeError = validateLotNo(lotNo);
  if (shapeError) return fail(ERROR_CODES[shapeError.code] || shapeError.code, shapeError.message, { field: shapeError.field });
  const duplicate = findLotDuplicate(readBatchesRaw(), found.batch, lotNo);
  if (duplicate) {
    return fail(ERROR_CODES.LOT_DUPLICATE, '货号「' + lotNo + '」已被同规格的另一批次占用，请换一个', {
      field: 'lotNo',
      duplicateBatchId: duplicate.batchId,
    });
  }

  // 生产成本（可选字段）：只有显式提交 costCents / costYuan 时才走成本链路 ——
  //   v2：任何成本录入/修改都必须同时提交合法 costEvidence（pending），否则拒绝保存成本；
  //   只保存货号（不带成本字段）不受影响。已完工批次先冻结快照，成本改动仅记入 postCompletionEdits 档案。
  const parsedCost = parseBatchCostPayload(payload);
  const costProvided = parsedCost.provided;
  let costCents = found.batch.costCents === undefined ? null : found.batch.costCents;
  let newEvidence = found.batch.costEvidence || null;
  const by = costsOfActor(guard.user);
  const mId = merchantIdOf(guard.user);
  let edit = null;
  let fresh = found.batch;
  let autoCheck = null;
  let riskResult = null;
  if (costProvided) {
    if (parsedCost.error) return fail(ERROR_CODES.INVALID_PARAMS, parsedCost.error, { field: 'costCents' });
    costCents = parsedCost.costCents;
    const at0 = Date.now();
    const riskNow = getMerchantCostRisk(mId, at0);
    if (riskNow.restricted) return costRiskFailure(riskNow);
    const checked = normalizeCostEvidence(payload.costEvidence, evidenceMetaOf(guard.user, at0));
    if (checked.error) {
      return fail('COST_EVIDENCE_REQUIRED', '录入或修改批次成本必须提交成本凭证：' + checked.error, { field: checked.field || 'costEvidence' });
    }
    // 已完工：先冻结历史快照（含旧成本时的补贴口径），再写成本档案
    await freezeLegacySnapshots();
    fresh = findBatch(batchId).batch || found.batch;
    const assessed = assessForBatch(fresh, checked.evidence, parsedCost.costCents, at0);
    newEvidence = assessed.evidence;
    autoCheck = assessed.autoCheck;
    riskResult = assessed.risk;
  }
  const at = Date.now();
  const base = withBatchListing({ ...fresh, lotNo, ...(costProvided ? { costCents, costEvidence: newEvidence } : {}), updatedAt: at }, at);
  if (costProvided && fresh.status === BATCH_STATUS.done) {
    edit = buildCostEditRecord(fresh, costCents, newEvidence, at, by);
    if (edit) base.postCompletionEdits = [...(Array.isArray(fresh.postCompletionEdits) ? fresh.postCompletionEdits : []), edit];
  }
  writeBatch(batchId, base);
  const isDone = fresh.status === BATCH_STATUS.done;
  const autoNotice = costProvided ? evidenceNoticeOf(autoCheck, isDone) : '';
  const lockNotice = costProvided && isDone ? '已完工成本锁定，仅档案更正，不重算已锁定补贴' : '';
  const notice = lockNotice ? lockNotice + '；' + autoNotice : autoNotice;
  return ok({
    batch: batchView(base, at),
    lotNo,
    costCents,
    costEvidence: evidenceSummary(newEvidence),
    autoCheck: autoCheck ? { verdict: autoCheck.verdict, codes: autoCheck.codes, summary: autoCheck.summary, strikeWorthy: autoCheck.strikeWorthy } : null,
    evidenceNotice: autoNotice,
    costRisk: riskViewOf(mId, at, riskResult),
    costLocked: isDone,
    costLockNotice: lockNotice,
    notice,
    postCompletionEdit: Boolean(edit),
  });
}

/**
 * 保存批次合格证明（结构化信息 + 文件名）
 * 绝不接收文件内容：`fileName` 只做 basename 归一，出现 data URI / base64 一律拒绝。
 */
export async function saveBatchCert(batchId, payload = {}) {
  const guard = await requireFactory();
  if (guard.error) return guard.error;
  const found = findBatch(batchId);
  if (!found.batch) return fail('BATCH_NOT_FOUND', MESSAGES_ADMIN.batchNotFound);
  const notReady = requireDoneBatch(found);
  if (notReady) return notReady;

  const at = Date.now();
  const cert = normalizeCert({ ...payload, uploadedAt: at });
  const completeError = certCompleteError(cert);
  if (completeError) {
    return fail(ERROR_CODES.CERT_REQUIRED, completeError.message, { field: completeError.field });
  }
  if (Number(cert.validUntil) < Number(cert.issuedAt)) {
    return fail(ERROR_CODES.CERT_REQUIRED, '有效期不能早于签发日期', { field: 'validUntil' });
  }
  if (certIsExpired(cert, at)) {
    // 允许录入历史证明（存档），但不能上架；上架时再拦一次
    const archived = withBatchListing({ ...found.batch, cert, updatedAt: at }, at);
    writeBatch(batchId, archived);
    return ok({ batch: batchView(archived, at), cert, expired: true });
  }

  const next = withBatchListing({ ...found.batch, cert, updatedAt: at }, at);
  writeBatch(batchId, next);
  return ok({ batch: batchView(next, at), cert, expired: false });
}

/** 上架销售：货号唯一 + 证明齐全 + 未过期 + 批次已完工入库 */
export async function publishBatch(batchId) {
  const guard = await requireFactory();
  if (guard.error) return guard.error;
  const found = findBatch(batchId);
  if (!found.batch) return fail('BATCH_NOT_FOUND', MESSAGES_ADMIN.batchNotFound);
  const notReady = requireDoneBatch(found);
  if (notReady) return notReady;

  const lotNo = normalizeLotNo(found.batch.lotNo);
  if (!lotNo) return fail(ERROR_CODES.LOT_REQUIRED, '请先录入批次货号，再上架销售', { field: 'lotNo' });
  const duplicate = findLotDuplicate(readBatchesRaw(), found.batch, lotNo);
  if (duplicate) {
    return fail(ERROR_CODES.LOT_DUPLICATE, '货号「' + lotNo + '」已被同规格的另一批次占用，请先改正', {
      field: 'lotNo',
      duplicateBatchId: duplicate.batchId,
    });
  }
  const cert = normalizeCert(found.batch.cert);
  const certError = certCompleteError(cert);
  if (certError) return fail(ERROR_CODES.CERT_REQUIRED, certError.message, { field: certError.field });
  if (certIsExpired(cert, Date.now())) {
    return fail(ERROR_CODES.CERT_EXPIRED, '合格证明已过期（有效期至 ' + formatCertDate(cert.validUntil) + '），请更换新证明', {
      field: 'validUntil',
    });
  }

  const at = Date.now();
  const derived = deriveBatchListing(found.batch, at);
  if (derived.sellableQty <= 0) {
    return fail(ERROR_CODES.NOTHING_TO_SELL, '该批次没有可售数量（完工入库良品数为 0），无法上架', { field: 'sellableQty' });
  }
  if (derived.listing === LISTING_STATUS.soldOut) {
    return fail(ERROR_CODES.NOTHING_TO_SELL, '该批次已售罄，请等新的生产批次入库后再上架', { field: 'listing' });
  }

  const next = withBatchListing({ ...found.batch, listing: LISTING_STATUS.onSale, updatedAt: at }, at);
  writeBatch(batchId, next);
  return ok({ batch: batchView(next, at) });
}

/**
 * 记录本批次售出（**第二步下单扣批次会复用**；本步仅用于状态机闭环与探针）。
 * 超卖一律拒绝：累计不得超过 sellableQty。
 */
export async function recordBatchSale(batchId, qty = 1) {
  const guard = await requireFactory();
  if (guard.error) return guard.error;
  const found = findBatch(batchId);
  if (!found.batch) return fail('BATCH_NOT_FOUND', MESSAGES_ADMIN.batchNotFound);
  const derived = deriveBatchListing(found.batch, Date.now());
  if (derived.listing !== LISTING_STATUS.onSale) {
    return fail(ERROR_CODES.NOTHING_TO_SELL, '该批次当前不在售（' + listingStatusLabel(derived.listing) + '），不能扣减销量');
  }
  const step = Math.max(0, Math.trunc(Number(qty) || 0));
  if (step <= 0) return fail(ERROR_CODES.NOTHING_TO_SELL, '售出数量必须大于 0', { field: 'qty' });
  const remaining = derived.sellableQty - derived.soldQty;
  if (step > remaining) {
    return fail(ERROR_CODES.QTY_STOCK, '本批次仅剩 ' + remaining + ' 件可售，不能再卖 ' + step + ' 件', { field: 'qty', remaining });
  }
  const at = Date.now();
  const next = withBatchListing({ ...found.batch, soldQty: derived.soldQty + step, updatedAt: at }, at);
  writeBatch(batchId, next);
  return ok({ batch: batchView(next, at), soldOut: next.listing === LISTING_STATUS.soldOut });
}

/* ------------------------------------------------------------------ *
 * 五、B 端待办（docs/15 §四）
 * ------------------------------------------------------------------ */

/** 待办（同步核心，列表接口内部复用，避免在一次请求里重复读库） */
function adminTodoListSync(now = Date.now()) {
  const batches = readBatchesNormalized(now);
  const catalog = readProductsRaw();
  const productTitle = new Map(catalog.map((product) => [product.id, product.title || product.id]));
  const pending = [];
  const soldOutProducts = new Map();

  for (const batch of batches) {
    const view = batchView(batch, now);
    if (view.listing === LISTING_STATUS.pendingCert) {
      const missing = [];
      if (!view.lotNo) missing.push(MESSAGES.productsAdmin.lotMissing);
      if (!view.cert) missing.push(MESSAGES.productsAdmin.certMissing);
      else if (view.certExpired) missing.push('合格证明已过期');
      pending.push({
        kind: 'batch',
        batchId: view.batchId,
        productId: view.productId,
        specId: view.specId,
        title: productTitle.get(view.productId) || view.title,
        specLabel: view.specLabel,
        listing: view.listing,
        missing,
        text: MESSAGES.productsAdmin.todoPendingCert,
      });
    }
    if (view.listing === LISTING_STATUS.soldOut) {
      const key = view.productId + '#' + view.specId;
      const current = soldOutProducts.get(key) || {
        kind: 'product',
        productId: view.productId,
        specId: view.specId,
        title: productTitle.get(view.productId) || view.title,
        specLabel: view.specLabel,
        batchIds: [],
        text: MESSAGES.productsAdmin.todoSoldOut,
      };
      current.batchIds.push(view.batchId);
      soldOutProducts.set(key, current);
    }
  }

  return {
    pendingCert: pending,
    soldOut: Array.from(soldOutProducts.values()),
    total: pending.length + soldOutProducts.size,
    at: now,
  };
}

/** 待办清单（页面置顶区） */
export async function adminTodoList() {
  const guard = await requireFactory();
  if (guard.error) return guard.error;
  return ok(adminTodoListSync(Date.now()));
}

export const productAdminApi = {
  listProductsForAdmin,
  saveProductProfile,
  saveProductListingMedia,
  saveProductionProfile,
  saveBatchLot,
  saveBatchCost,
  saveBatchCert,
  publishBatch,
  recordBatchSale,
  adminTodoList,
};

export default productAdminApi;
