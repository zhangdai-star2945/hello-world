/**
 * 需求悬赏单 · D3 合规审核（纯函数）
 * ------------------------------------------------------------------
 * 用户裁定（docs/34 §二）：**平台只审合法性，不审商业条款**。
 * 因此这里把「机器能判的」全部前移成自动检查：
 *   ① 类目是否合法（违禁类目黑名单）
 *   ② 商品名 / 描述是否命中违禁词
 *   ③ 证明是否完整（复用 core/domain.js 的 certCompleteError：编号 / 机构 / 签发 / 有效期 / 结论 / 文件名）
 *   ④ 证明是否过期（复用 certIsExpired）
 *   ⑤ 执行标准号是否填写（人审只判「这个标准号是否适用该品类」）
 *
 * 机器判不了的才交人（设计 §5.1）：①标准适配性 ②证明与本商品的对应关系。
 * 纯函数、零依赖副作用：所有「现在」由调用方传入。
 */

import {
  certCompleteError,
  certIsExpired,
  formatCertDate,
  normalizeCert,
  validateLotNo,
} from './domain.js';
import { DEMAND_LIMITS } from './demand-bounty.js';

/**
 * 违禁类目黑名单（按类目名做包含匹配；设计 §2.3 的示例清单）
 * 命中即由系统拦截，不进入人审。
 */
export const FORBIDDEN_CATEGORY_WORDS = [
  '毒品', '违禁药品', '麻醉药品', '精神药品', '涉黄', '色情', '赌博',
  '仿真枪', '枪支', '弹药', '管制刀具', '野生动物制品', '假证件', '发票',
];

/** 违禁关键词（商品名 + 描述，命中即拦截） */
export const FORBIDDEN_KEYWORDS = [
  '毒品', '冰毒', '大麻', '摇头丸', '麻醉药品', '迷药', '迷魂药',
  '涉黄', '色情', '黄片', '赌博', '赌具', '仿真枪', '枪支', '弹药',
  '管制刀具', '弹簧刀', '野生动物', '虎骨', '象牙', '假证', '办证',
  '假发票', '代开发票',
];

/** 人审只回答两件事（页面上的两个勾选，必须都勾才能通过） */
export const MANUAL_REVIEW_ITEMS = [
  { key: 'standardApplicable', label: '执行标准号适用该品类', hint: '例如食品看 GB 2760 / GB 7718 / 对应产品国标' },
  { key: 'certMatchesProduct', label: '证明对应本商品', hint: '证明上的品名 / 规格与本商品一致' },
];

function hitOf(text, words) {
  const source = String(text || '');
  for (const word of Array.isArray(words) ? words : []) {
    if (word && source.indexOf(word) >= 0) return word;
  }
  return '';
}

/* ------------------------------------------------------------------ *
 * 一、自动检查（机器能判的机器判）
 * ------------------------------------------------------------------ */

/**
 * 自动合法性检查（生成商品前 / 人审前各跑一次）
 * @param {{title?:string, desc?:string, categoryName?:string, standardCode?:string,
 *          cert?:object, lotNo?:string, now?:number}} input
 * @returns {{ok:boolean, items:Array<{key:string,label:string,ok:boolean,detail:string}>}}
 */
export function complianceAutoCheck(input = {}) {
  const item = input || {};
  const now = Number(item.now) || Date.now();
  const cert = normalizeCert(item.cert);
  const items = [];

  // ① 类目合法性
  const categoryName = String(item.categoryName || '').trim();
  const categoryHit = hitOf(categoryName, FORBIDDEN_CATEGORY_WORDS);
  items.push({
    key: 'category',
    label: '类目合法性',
    ok: !categoryHit,
    detail: categoryHit ? '类目命中违禁词「' + categoryHit + '」' : (categoryName || '未选择类目'),
  });

  // ② 违禁词（商品名 + 描述）
  const keywordHit = hitOf([item.title, item.desc].filter(Boolean).join(' '), FORBIDDEN_KEYWORDS);
  items.push({
    key: 'keywords',
    label: '违禁关键词',
    ok: !keywordHit,
    detail: keywordHit ? '命中违禁词「' + keywordHit + '」' : '未命中违禁词',
  });

  // ③ 执行标准号（完整性 + 人审的判据）
  const standardCode = String(item.standardCode || '').trim();
  items.push({
    key: 'standard',
    label: '执行标准号',
    ok: standardCode.length >= 2 && standardCode.length <= DEMAND_LIMITS.standardCodeMax,
    detail: standardCode || '未填写执行标准号',
  });

  // ④ 批次货号
  const lotNo = String(item.lotNo || '').trim();
  const lotError = validateLotNo(lotNo);
  items.push({
    key: 'lotNo',
    label: '批次货号',
    ok: !lotError,
    detail: lotError ? lotError.message : lotNo,
  });

  // ⑤ 证明完整性（复用 CR-05：编号 / 机构 / 签发 / 有效期 / 结论 / 文件名）
  const certError = certCompleteError(cert);
  items.push({
    key: 'certComplete',
    label: '证明完整性',
    ok: !certError,
    detail: certError ? certError.message : '证明字段齐全',
  });

  // ⑥ 证明有效期（复用 CR-05：certIsExpired）
  const expired = !cert || certIsExpired(cert, now);
  items.push({
    key: 'certExpired',
    label: '证明有效期',
    ok: !expired,
    detail: expired
      ? (cert && cert.validUntil ? '合格证明已过期（有效期至 ' + formatCertDate(cert.validUntil) + '）' : '缺少有效期')
      : '有效期至 ' + formatCertDate(cert.validUntil),
  });

  return { ok: items.every((entry) => entry.ok), items };
}

/* ------------------------------------------------------------------ *
 * 二、商品草稿校验（生成商品 / 重新提交证明共用）
 * ------------------------------------------------------------------ */

/**
 * 校验 D3 商品草稿：标题 / 分类 / 售价 / 执行标准号 / 批次货号 / 生产日期 / 证明
 * @param {object} draft
 * @param {{categoryIds?:string[], now?:number, requireBatch?:boolean}} [options]
 * @returns {null | {field:string, message:string}}
 */
export function validateDemandProductDraft(draft = {}, options = {}) {
  const item = draft || {};
  const now = Number(options.now) || Date.now();
  const requireBatch = options.requireBatch !== false;
  const categoryIds = Array.isArray(options.categoryIds) ? options.categoryIds : null;

  const title = String(item.title || '').trim();
  if (title.length < 2 || title.length > DEMAND_LIMITS.productTitleMax) {
    return { field: 'title', message: '商品标题必填，2–' + DEMAND_LIMITS.productTitleMax + ' 字' };
  }
  const categoryId = String(item.categoryId || '').trim();
  if (!categoryId) return { field: 'categoryId', message: '请选择商品分类' };
  if (categoryIds && categoryIds.indexOf(categoryId) < 0) {
    return { field: 'categoryId', message: '分类不在现有分类中' };
  }
  const priceCents = Number(item.priceCents);
  if (!Number.isInteger(priceCents) || priceCents <= 0 || priceCents > DEMAND_LIMITS.productPriceMaxCents) {
    return { field: 'priceCents', message: '售价必须大于 0（精确到分）' };
  }
  const desc = String(item.desc || '').trim();
  if (desc.length > DEMAND_LIMITS.productDescMax) {
    return { field: 'desc', message: '商品描述不超过 ' + DEMAND_LIMITS.productDescMax + ' 字' };
  }
  const standardCode = String(item.standardCode || '').trim();
  if (!standardCode) return { field: 'standardCode', message: '请填写执行标准号（如 GB/T 1354）' };
  if (standardCode.length > DEMAND_LIMITS.standardCodeMax) {
    return { field: 'standardCode', message: '执行标准号不超过 ' + DEMAND_LIMITS.standardCodeMax + ' 字' };
  }

  if (requireBatch) {
    const lotNo = String(item.lotNo || '').trim();
    const lotError = validateLotNo(lotNo);
    if (lotError) return { field: 'lotNo', message: lotError.message };
    const producedAt = Number(item.producedAt);
    if (!Number.isFinite(producedAt) || producedAt <= 0) {
      return { field: 'producedAt', message: '请填写生产日期' };
    }
    if (producedAt > now + 86400000) {
      return { field: 'producedAt', message: '生产日期不能是未来日期' };
    }
  }

  const cert = normalizeCert(item.cert);
  const certError = certCompleteError(cert);
  if (certError) return { field: certError.field, message: certError.message };
  if (Number(cert.validUntil) < Number(cert.issuedAt)) {
    return { field: 'validUntil', message: '有效期不能早于签发日期' };
  }
  if (certIsExpired(cert, now)) {
    return { field: 'validUntil', message: '合格证明已过期（有效期至 ' + formatCertDate(cert.validUntil) + '），请换新证明' };
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * 三、审核动作判定（人审两件事）
 * ------------------------------------------------------------------ */

/**
 * 人审结论判定：自动检查必须全过，且两项人工确认都要勾选
 * @param {{auto?:{ok:boolean,items:Array}, manual?:{standardApplicable?:boolean, certMatchesProduct?:boolean}}} input
 * @returns {{ok:boolean, reason:string}}
 */
export function reviewDecision(input = {}) {
  const auto = input.auto || { ok: false, items: [] };
  if (!auto.ok) {
    const bad = (auto.items || []).filter((entry) => !entry.ok).map((entry) => entry.label);
    return { ok: false, reason: '系统自动检查未通过：' + bad.join('、') };
  }
  const manual = input.manual || {};
  const missing = MANUAL_REVIEW_ITEMS.filter((entry) => manual[entry.key] !== true).map((entry) => entry.label);
  if (missing.length) {
    return { ok: false, reason: '人工核验未完成：' + missing.join('、') };
  }
  return { ok: true, reason: '' };
}

export default {
  FORBIDDEN_CATEGORY_WORDS,
  FORBIDDEN_KEYWORDS,
  MANUAL_REVIEW_ITEMS,
  complianceAutoCheck,
  validateDemandProductDraft,
  reviewDecision,
};
