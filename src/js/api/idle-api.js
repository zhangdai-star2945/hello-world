/**
 * C 端「发布闲置」接口层（api 层，统一 { ok, data, error }，失败 **resolve 不 throw**）
 * ------------------------------------------------------------------
 * 职责边界：
 *   · 校验口径与商品结构在 core/idle-listing.js（页面与这里共用一份）
 *   · 真正写 `sxg:products` 的动作在 api/mock-api.js 的 createProduct（唯一写入口）
 *   · 本文件只做「读上下文 → 校验 → 调写入口 → 归一错误」，不直接碰 localStorage
 *
 * 返回约定：
 *   成功 `{ ok:true, data:{…}, error:null }`；
 *   失败 `{ ok:false, data:null, error:{ code, message, field? } }`。
 */

import api from './mock-api.js';
import identityApi from './identity-api.js';
import {
  IDLE_LIMITS,
  SELLER_TYPE,
  buildIdleProductRecord,
  countIdleOnSale,
  isIdleOnSale,
  validateIdleDraft,
} from '../core/idle-listing.js';

const fail = (code, message, extra = {}) => ({ ok: false, data: null, error: { code, message, ...extra } });

/**
 * 发布页上下文：分类下拉数据 + 当前 C 端在售数量
 * @returns {Promise<{ok:boolean, data?:{categories:Array, onSaleCount:number, limit:number,
 *                     full:boolean, idleProducts:Array}, error?:object}>}
 */
export async function getPublishContext() {
  const [productsResult, categoriesResult] = await Promise.all([api.getProducts({}), api.getCategories()]);
  if (!productsResult.ok) return productsResult;
  if (!categoriesResult.ok) return categoriesResult;
  const products = (productsResult.data && productsResult.data.list) || [];
  const idleProducts = products.filter((item) => item && item.sellerType === SELLER_TYPE.consumer);
  const onSaleCount = countIdleOnSale(products);
  const categories = (categoriesResult.data || []).filter((item) => item && item.id);
  return {
    ok: true,
    error: null,
    data: {
      categories,
      idleProducts,
      onSaleCount,
      limit: IDLE_LIMITS.MAX_ON_SALE,
      full: onSaleCount >= IDLE_LIMITS.MAX_ON_SALE,
    },
  };
}

/** 仅取在售数量（发布成功后刷新计数用，省一次分类请求） */
export async function getIdleOnSaleCount() {
  const productsResult = await api.getProducts({});
  if (!productsResult.ok) return productsResult;
  const products = (productsResult.data && productsResult.data.list) || [];
  const onSaleCount = countIdleOnSale(products);
  return {
    ok: true,
    error: null,
    data: {
      onSaleCount,
      limit: IDLE_LIMITS.MAX_ON_SALE,
      full: onSaleCount >= IDLE_LIMITS.MAX_ON_SALE,
      idleProducts: products.filter((item) => item && item.sellerType === SELLER_TYPE.consumer),
    },
  };
}

/**
 * 发布一条 C 端闲置
 * @param {{ images:string[], title:string, categoryId:string, unit:string, priceCents:number,
 *           purchasePriceCents?:number|null, usedDays:number, usedLabel?:string, condition?:string }} draft
 * @returns {Promise<{ok:boolean, data?:{product:object, onSaleCount:number}, error?:object}>}
 */
export async function publishIdle(draft = {}) {
  // task-75 Q1-A：仅个人身份可发布闲置；企业身份请切回个人（企业可发企业商品/企业需求）
  const idRes = identityApi.getIdentity();
  if (!idRes.ok) return fail('UNAUTHORIZED', '请先登录');
  if (idRes.data.identity !== 'personal') return fail('IDLE_IDENTITY_FORBIDDEN', '企业身份不能直接发布个人闲置；请先切换为个人身份（企业身份可发布企业商品/企业需求）');
  const context = await getPublishContext();
  if (!context.ok) return context;

  const { categories, onSaleCount } = context.data;
  // ① 权威校验（页面也有一次即时校验，这里是落库前的最后一道）
  const invalid = validateIdleDraft(draft, { onSaleCount });
  if (invalid) return { ok: false, data: null, error: invalid };

  const category = categories.find((item) => item.id === String(draft.categoryId || '')) || null;
  if (!category) return fail('CATEGORY_NOT_FOUND', '商品分类不存在，请重新选择', { field: 'categoryId' });

  const record = buildIdleProductRecord(draft, {
    now: Date.now(),
    categoryName: category.name,
  });

  // ② 写入 sxg:products（mock-api 是唯一写入口；配额错误由它归一后返回）
  const created = await api.createProduct(record);
  if (!created.ok) return created;

  const product = (created.data && created.data.product) || null;
  return {
    ok: true,
    error: null,
    data: {
      product,
      onSaleCount: onSaleCount + (isIdleOnSale(product) ? 1 : 0),
    },
  };
}

export const idleApi = { getPublishContext, getIdleOnSaleCount, publishIdle };
export default idleApi;
