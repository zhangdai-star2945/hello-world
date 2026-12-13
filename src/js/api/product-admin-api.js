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
import { DEFAULT_PRODUCTION, normalizeProductionParams, validateProductionParams } from '../core/production-plan.js';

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

  // 生产成本（可选）：与货号/证明同一条保存链路；不填 → null
  let costCents = found.batch.costCents === undefined ? null : found.batch.costCents;
  if (Object.prototype.hasOwnProperty.call(payload, 'costCents')) {
    const parsed = normalizeCostCents(payload.costCents);
    if (parsed.error) return fail(ERROR_CODES.INVALID_PARAMS, parsed.error, { field: 'costCents' });
    costCents = parsed.costCents;
  } else if (Object.prototype.hasOwnProperty.call(payload, 'costYuan')) {
    const parsed = normalizeCostCents(payload.costYuan);
    if (parsed.error) return fail(ERROR_CODES.INVALID_PARAMS, parsed.error, { field: 'costCents' });
    costCents = parsed.costCents;
  }

  const at = Date.now();
  const next = withBatchListing({ ...found.batch, lotNo, costCents, updatedAt: at }, at);
  writeBatch(batchId, next);
  return ok({ batch: batchView(next, at), lotNo, costCents });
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
  saveProductionProfile,
  saveBatchLot,
  saveBatchCert,
  publishBatch,
  recordBatchSale,
  adminTodoList,
};

export default productAdminApi;
