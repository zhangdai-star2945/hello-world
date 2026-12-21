/**
 * 专业企业采购需求 · 网页端共享模型 / 校验 / 缺失清单（task-75）
 * 纯函数（除 Date 计算外无副作用），可被 API、页面、测试共同引用。
 * 口径：正式需求文档 v1.0 §4.1 / §4.2 / §5.3 / §5.4 / §8.2。
 */
import { DEMAND_LIMITS, DEMAND_UNITS } from '../core/demand-constants.js';
import { validateDraft } from '../core/demand-validation.js';

const DAY_MS = 86400000;
export const ENTERPRISE_LIMITS = {
  nameMax: 80, creditCodeLen: 18, contactMax: 30, regionMax: 100,
  attributeMax: 40, levelMax: 20, standardNoMax: 40, acceptanceMax: 300,
  paramNameMax: 20, paramUnitMax: 10, paramMethodMax: 40, paramRowsMax: 50,
  appearanceMax: 300, inspectionNoteMax: 300, otherMethodNoteMax: 100,
  packagingMax: 100, batchPlanMax: 200, transportMax: 200, capacityMax: 200,
  settlementNoteMax: 100, warrantyMax: 30, breachMax: 300, sampleMax: 200,
  auditEsgMax: 200, attachmentMax: 3, attachmentSizeMax: 1048576, attachmentNoteMax: 50, attachmentNotesMax: 300,
  qtyMax: DEMAND_LIMITS.qtyMax, monthlyYearlyMax: 999999999, longTermMaxDays: 365,
};

export const DEMAND_TYPE = { personal: 'personal', enterprise: 'enterprise' };
export const DEMAND_TYPE_LABEL = { personal: '个人需求', enterprise: '企业采购' };

export const INVOICE_TYPES = ['增值税专用发票', '增值税普通发票', '电子普通发票', '其他'];
export const TAX_RATES = ['0%', '1%', '3%', '6%', '9%', '13%', '其他'];
export const STANDARD_TYPES = [
  { value: 'gb', label: '国标 GB' }, { value: 'industry', label: '行标' }, { value: 'enterprise', label: '企标' },
  { value: 'international', label: '国际标准' }, { value: 'other', label: '其他' },
];
export const PARAM_DIRECTIONS = [
  { value: 'gte', label: '≥' }, { value: 'lte', label: '≤' }, { value: 'range', label: '区间' }, { value: 'eq', label: '等于' },
];
export const HARDNESS = [{ value: 'hard', label: '硬性' }, { value: 'reference', label: '参考' }];
export const TEST_METHODS = [
  { value: 'coa', label: 'COA / 批次质检报告' }, { value: 'thirdParty', label: '第三方检测报告' },
  { value: 'arrivalSampling', label: '到货抽检' }, { value: 'sampleRetention', label: '留样封样' }, { value: 'other', label: '其他' },
];
export const CERT_OPTIONS = [
  { value: 'ISO9001', label: 'ISO9001' }, { value: 'ISO14001', label: 'ISO14001' }, { value: 'ISO45001', label: 'ISO45001' },
  { value: 'industryLicense', label: '行业生产许可证' }, { value: 'other', label: '其他' }, { value: 'none', label: '不要求' },
];
export const SETTLEMENT_METHODS = [
  { value: 'prepay', label: '预付款' }, { value: 'cashOnDelivery', label: '款到发货' }, { value: 'net30', label: '账期 30 天' },
  { value: 'net60', label: '账期 60 天' }, { value: 'net90', label: '账期 90 天' }, { value: 'bankAcceptance', label: '银行承兑' }, { value: 'other', label: '其他' },
];
/** 技术附件白名单：扩展名 → MIME 与展示名 */
export const ATTACHMENT_TYPES = {
  pdf: { mime: 'application/pdf', label: 'PDF' },
  doc: { mime: 'application/msword', label: 'DOC' },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', label: 'DOCX' },
  xls: { mime: 'application/vnd.ms-excel', label: 'XLS' },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', label: 'XLSX' },
  png: { mime: 'image/png', label: 'PNG' }, jpg: { mime: 'image/jpeg', label: 'JPG' }, jpeg: { mime: 'image/jpeg', label: 'JPEG' },
};

const trim = (v) => String(v === null || v === undefined ? '' : v).trim();
const numOrNull = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};
const intOrNull = (v) => { const n = numOrNull(v); return n === null ? null : (Number.isFinite(n) ? Math.trunc(n) : NaN); };
const pad2 = (n) => String(n).padStart(2, '0');
export function localDateKey(ts) { const d = new Date(Number(ts)); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
export function isValidDateStr(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return false;
  const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3]);
  const dt = new Date(y, mo - 1, d, 0, 0, 0, 0);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
}
export function dateStrStartTs(s) { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); if (!m) return NaN; return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0).getTime(); }
export const todayKey = (now) => localDateKey(Number.isFinite(Number(now)) ? Number(now) : Date.now());
export function labelOf(list, value) { const hit = (list || []).find((x) => x.value === value); return hit ? hit.label : (value || ''); }
/** 解析 'YYYY-MM-DDTHH:mm' / 'YYYY-MM-DD HH:mm' / 时间戳 → 毫秒；非法 NaN */
export function parseDateTimeMs(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const s = trim(raw);
  if (!s) return NaN;
  if (/^\d{12,}$/.test(s)) return Number(s);
  const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})$/.exec(s);
  if (!m) return NaN;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), 0, 0);
  return d.getTime();
}
/** 文件类型白名单校验（按扩展名或 MIME）；返回 {ok, ext, label, mime} */
export function attachmentTypeOf(name, type) {
  const ext = String(name || '').toLowerCase().split('.').pop();
  const mime = String(type || '').toLowerCase();
  if (ATTACHMENT_TYPES[ext]) {
    const hit = ATTACHMENT_TYPES[ext];
    if (!mime || mime === hit.mime || mime === 'application/octet-stream' || (ext === 'jpg' && mime === 'image/jpeg') || (ext === 'jpeg' && mime === 'image/jpeg')) return { ok: true, ext, label: hit.label, mime: hit.mime };
  }
  const byMime = Object.keys(ATTACHMENT_TYPES).find((key) => ATTACHMENT_TYPES[key].mime === mime);
  if (byMime) return { ok: true, ext: byMime, label: ATTACHMENT_TYPES[byMime].label, mime };
  return { ok: false };
}

export function emptyEnterpriseDemand() {
  return {
    buyer: { enterpriseName: '', creditCode: '', contactName: '', contactPhone: '', region: '', invoiceType: '', taxRate: '', taxRateNote: '', taxNo: '', bankInfo: '' },
    quality: { gradeNo: '', modelNo: '', materialLevel: '', standardType: '', standardNo: '', acceptanceNote: '', parameters: [], appearanceNote: '' },
    inspection: { methods: [], otherNote: '', testItemsNote: '', certifications: [], certNote: '' },
    delivery: { expectedDate: '', region: '', packaging: '', firstOrderQty: null, monthlyQty: null, yearlyQty: null, batchPlan: '', transportNote: '', capacityNote: '' },
    commercial: { priceTaxIncluded: null, taxRate: '', invoiceType: '', settlementMethod: '', settlementNote: '', quoteDeadline: '', quoteValidDays: null, warranty: '', qualityBreachNote: '', sampleNote: '', longTermDays: null, auditEsgNote: '' },
    attachments: [], attachmentNotes: '',
  };
}

/** 质量参数归一（宽松：不合法字段保留空/NaN 供校验/草稿高亮；绝不猜测） */
export function normalizeParameter(raw) {
  const p = raw && typeof raw === 'object' ? raw : {};
  let direction = String(p.direction || '');
  const dirAlias = { '≥': 'gte', '>=': 'gte', gte: 'gte', '≤': 'lte', '<=': 'lte', lte: 'lte', '区间': 'range', range: 'range', '等于': 'eq', '=': 'eq', '==': 'eq', eq: 'eq' };
  direction = dirAlias[direction] || direction;
  if (['gte', 'lte', 'range', 'eq'].indexOf(direction) < 0) direction = '';
  let hardness = String(p.hardness || '');
  if (hardness === '硬性') hardness = 'hard'; if (hardness === '参考') hardness = 'reference';
  if (['hard', 'reference'].indexOf(hardness) < 0) hardness = '';
  const threshold = numOrNull(p.threshold !== undefined ? p.threshold : p.value);
  const min = numOrNull(p.min);
  const max = numOrNull(p.max);
  return { name: trim(p.name), direction, threshold, min, max, unit: trim(p.unit), method: trim(p.method), hardness };
}

/** 企业专属结构归一（保留未知空值；不丢附件 dataUrl） */
export function normalizeEnterpriseDemand(raw) {
  const base = emptyEnterpriseDemand();
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = emptyEnterpriseDemand();
  const b = src.buyer && typeof src.buyer === 'object' ? src.buyer : {};
  Object.keys(base.buyer).forEach((k) => { out.buyer[k] = b[k] === undefined || b[k] === null ? '' : String(b[k]).trim(); });
  const q = src.quality && typeof src.quality === 'object' ? src.quality : {};
  ['gradeNo', 'modelNo', 'materialLevel', 'standardType', 'standardNo', 'acceptanceNote', 'appearanceNote'].forEach((k) => { out.quality[k] = q[k] === undefined || q[k] === null ? '' : String(q[k]).trim(); });
  out.quality.parameters = (Array.isArray(q.parameters) ? q.parameters : []).map(normalizeParameter).filter((p) => p.name || p.unit || p.method || p.hardness || p.direction || p.threshold !== null || p.min !== null || p.max !== null);
  const i = src.inspection && typeof src.inspection === 'object' ? src.inspection : {};
  out.inspection.methods = Array.isArray(i.methods) ? i.methods.map(String) : [];
  out.inspection.certifications = Array.isArray(i.certifications) ? i.certifications.map(String) : [];
  ['otherNote', 'testItemsNote', 'certNote'].forEach((k) => { out.inspection[k] = i[k] === undefined || i[k] === null ? '' : String(i[k]).trim(); });
  const d = src.delivery && typeof src.delivery === 'object' ? src.delivery : {};
  ['expectedDate', 'region', 'packaging', 'batchPlan', 'transportNote', 'capacityNote'].forEach((k) => { out.delivery[k] = d[k] === undefined || d[k] === null ? '' : String(d[k]).trim(); });
  ['firstOrderQty', 'monthlyQty', 'yearlyQty'].forEach((k) => { const n = intOrNull(d[k]); out.delivery[k] = Number.isNaN(n) ? d[k] : n; });
  const c = src.commercial && typeof src.commercial === 'object' ? src.commercial : {};
  out.commercial.priceTaxIncluded = c.priceTaxIncluded === true ? true : (c.priceTaxIncluded === false ? false : null);
  ['settlementMethod', 'settlementNote', 'quoteDeadline', 'warranty', 'qualityBreachNote', 'sampleNote', 'auditEsgNote', 'taxRate', 'invoiceType'].forEach((k) => { out.commercial[k] = c[k] === undefined || c[k] === null ? '' : (typeof c[k] === 'number' ? c[k] : String(c[k]).trim()); });
  const qv = intOrNull(c.quoteValidDays); out.commercial.quoteValidDays = Number.isNaN(qv) ? c.quoteValidDays : qv;
  const lt = intOrNull(c.longTermDays); out.commercial.longTermDays = Number.isNaN(lt) ? c.longTermDays : lt;
  const qd = c.quoteDeadline; out.commercial.quoteDeadline = qd === undefined || qd === null ? '' : (typeof qd === 'number' ? qd : String(qd).trim());
  out.attachments = (Array.isArray(src.attachments) ? src.attachments : []).map((a, idx) => {
    const x = a && typeof a === 'object' ? a : {};
    return { id: String(x.id || 'ATT-' + (idx + 1)), name: trim(x.name), type: trim(x.type), size: Number(x.size), note: trim(x.note), dataUrl: typeof x.dataUrl === 'string' ? x.dataUrl : '', uploadedAt: Number(x.uploadedAt) || 0 };
  });
  out.attachmentNotes = src.attachmentNotes === undefined || src.attachmentNotes === null ? '' : String(src.attachmentNotes).trim();
  // A 收货地址与 D 交付地区统一（取非空者）；commercial 的税率/发票类型与 buyer 统一
  const region = trim(b.region || d.region || src.region);
  out.buyer.region = region; out.delivery.region = region;
  if (!out.commercial.invoiceType) out.commercial.invoiceType = out.buyer.invoiceType;
  if (!out.commercial.taxRate) out.commercial.taxRate = out.buyer.taxRate;
  if (!out.buyer.invoiceType && out.commercial.invoiceType) out.buyer.invoiceType = out.commercial.invoiceType;
  if (!out.buyer.taxRate && out.commercial.taxRate) out.buyer.taxRate = out.commercial.taxRate;
  return out;
}

/** 技术附件校验（发布/草稿通用）；返回 {ok, normalized} 或 {ok:false, code, message, field} */
export function validateAttachments(input) {
  const list = input === undefined || input === null ? [] : input;
  if (!Array.isArray(list)) return { ok: false, code: 'DEMAND_ATTACHMENT_INVALID', message: '技术附件格式不正确', field: 'enterpriseDemand.attachments' };
  if (list.length > ENTERPRISE_LIMITS.attachmentMax) return { ok: false, code: 'DEMAND_ATTACHMENT_COUNT', message: '技术附件最多上传 ' + ENTERPRISE_LIMITS.attachmentMax + ' 个文件（当前 ' + list.length + ' 个）', field: 'enterpriseDemand.attachments' };
  const normalized = [];
  for (let index = 0; index < list.length; index += 1) {
    const raw = list[index] && typeof list[index] === 'object' ? list[index] : {};
    const name = trim(raw.name);
    const type = trim(raw.type);
    const size = Number(raw.size);
    const note = trim(raw.note);
    const dataUrl = typeof raw.dataUrl === 'string' ? raw.dataUrl : '';
    const field = 'enterpriseDemand.attachments.' + index;
    if (!name) return { ok: false, code: 'DEMAND_ATTACHMENT_INVALID', message: '第 ' + (index + 1) + ' 个附件缺少文件名', field };
    const kind = attachmentTypeOf(name, type);
    if (!kind.ok) return { ok: false, code: 'DEMAND_ATTACHMENT_TYPE', message: '不支持的文件类型「' + name + '」：仅允许 PDF / DOC / DOCX / XLS / XLSX / PNG / JPG / JPEG', field };
    if (!Number.isFinite(size) || size <= 0 || size > ENTERPRISE_LIMITS.attachmentSizeMax) return { ok: false, code: 'DEMAND_ATTACHMENT_SIZE', message: '附件「' + name + '」大小超过限制：单个文件需 ≤ 1MB 且大于 0', field };
    if (note.length > ENTERPRISE_LIMITS.attachmentNoteMax) return { ok: false, code: 'DEMAND_ATTACHMENT_INVALID', message: '附件说明不能超过 ' + ENTERPRISE_LIMITS.attachmentNoteMax + ' 字', field };
    if (!dataUrl || !/^data:[^,]+,/.test(dataUrl)) return { ok: false, code: 'DEMAND_ATTACHMENT_INVALID', message: '附件「' + name + '」缺少本地内容（dataURL）', field };
    normalized.push({ id: String(raw.id || 'ATT-' + Date.now() + '-' + (index + 1)), name, type: type || kind.mime, size, note, dataUrl, uploadedAt: Number(raw.uploadedAt) || Date.now() });
  }
  return { ok: true, normalized };
}

/** 个人需求校验（Q5-A）：必填标题 2–40 / 分类 / 数量 1–999999 / 单位枚举 / 预算数值>0≤上限；交付日期不得早于今天（本地日） */
export function validatePersonalDemandPayload(payload, options = {}) {
  const item = payload || {};
  const now = Number(options.now) || Date.now();
  const categoryIds = Array.isArray(options.categoryIds) ? options.categoryIds : null;
  if (String(item.targetPriceCents) === 'NaN' || item.targetPriceCents === undefined || item.targetPriceCents === null || item.targetPriceCents === '') {
    return { code: 'DEMAND_INVALID', field: 'targetPriceCents', message: '预算为必填数值（元/单位，最多两位小数），不支持「面议」' };
  }
  const error = validateDraft(item, { now, categoryIds });
  if (error) return { code: 'DEMAND_INVALID', field: error.field, message: error.message };
  if (item.deliveryDeadline !== undefined && item.deliveryDeadline !== null && item.deliveryDeadline !== '') {
    const deadline = Number(item.deliveryDeadline);
    if (!Number.isFinite(deadline) || localDateKey(deadline) < todayKey(now)) return { code: 'DEMAND_INVALID', field: 'deliveryDeadline', message: '期望交付日期不得早于今天' };
  }
  if (item.region && String(item.region).trim().length > DEMAND_LIMITS.regionMax) return { code: 'DEMAND_INVALID', field: 'region', message: '期望地区不超过 ' + DEMAND_LIMITS.regionMax + ' 字' };
  return null;
}

/** 质量参数校验：返回 {errors:[{field,message}], validHard:number, invalid:boolean} */
function checkParameters(parameters) {
  const errors = [];
  const list = Array.isArray(parameters) ? parameters : [];
  if (!list.length) return { errors, validHard: 0, missing: true };
  let validHard = 0;
  list.forEach((p0, idx) => {
    const p = normalizeParameter(p0);
    const prefix = '第 ' + (idx + 1) + ' 行质量参数：';
    const field = 'enterpriseDemand.quality.parameters.' + idx;
    let bad = false;
    if (!p.name || p.name.length > ENTERPRISE_LIMITS.paramNameMax) { errors.push({ field: field + '.name', message: prefix + '参数名必填且不超过 ' + ENTERPRISE_LIMITS.paramNameMax + ' 字' }); bad = true; }
    if (!p.direction) { errors.push({ field: field + '.direction', message: prefix + '判定方向必须是 ≥ / ≤ / 区间 / 等于' }); bad = true; }
    if (!p.unit || p.unit.length > ENTERPRISE_LIMITS.paramUnitMax) { errors.push({ field: field + '.unit', message: prefix + '单位必填且不超过 ' + ENTERPRISE_LIMITS.paramUnitMax + ' 字' }); bad = true; }
    if (p.method.length > ENTERPRISE_LIMITS.paramMethodMax) { errors.push({ field: field + '.method', message: prefix + '检测方法不超过 ' + ENTERPRISE_LIMITS.paramMethodMax + ' 字' }); bad = true; }
    if (p.hardness !== 'hard' && p.hardness !== 'reference') { errors.push({ field: field + '.hardness', message: prefix + '请选择硬性 / 参考' }); bad = true; }
    if (p.direction === 'range') {
      if (!Number.isFinite(p.min) || !Number.isFinite(p.max)) { errors.push({ field: field + '.threshold', message: prefix + '区间需填写下限与上限（数字）' }); bad = true; }
      else if (p.min <= 0 || p.max <= 0) { errors.push({ field: field + '.threshold', message: prefix + '阈值必须为大于 0 的有限数字' }); bad = true; }
      else if (p.min > p.max) { errors.push({ field: field + '.threshold', message: prefix + '区间下限不能大于上限' }); bad = true; }
    } else if (p.direction) {
      if (!Number.isFinite(p.threshold) || p.threshold <= 0) { errors.push({ field: field + '.threshold', message: prefix + '阈值必须为大于 0 的有限数字' }); bad = true; }
    }
    if (!bad && p.hardness === 'hard') validHard += 1;
  });
  return { errors, validHard, missing: false };
}

/**
 * 企业缺失清单（草稿高亮 / 发布阻止共用）：返回 [{field,label,section}]。
 * ctx: {now, expiresAt}；不传 expiresAt 默认 now + DEMAND_LIMITS.ttlDays。
 */
export function enterpriseMissingItems(payload, ctx = {}) {
  const now = Number(ctx.now) || Date.now();
  const expiresAt = Number(ctx.expiresAt) || (now + DEMAND_LIMITS.ttlDays * DAY_MS);
  const today = todayKey(now);
  const p = payload || {};
  const edm = normalizeEnterpriseDemand(p.enterpriseDemand || p);
  const buyer = edm.buyer; const q = edm.quality; const insp = edm.inspection; const del = edm.delivery; const com = edm.commercial;
  const missing = [];
  const add = (section, field, label) => missing.push({ section, field, label });
  // 基础通用必填（用于草稿/发布）
  const title = trim(p.title);
  if (title.length < DEMAND_LIMITS.titleMin || title.length > DEMAND_LIMITS.titleMax) add('基础信息', 'title', '需求标题（2–40 字）');
  if (!trim(p.categoryId) || !trim(p.categoryName)) add('基础信息', 'categoryId', '分类');
  const qty = Number(p.targetQty);
  if (!Number.isInteger(qty) || qty < 1 || qty > DEMAND_LIMITS.qtyMax) add('基础信息', 'targetQty', '需求数量（1–999999 整数）');
  if (DEMAND_UNITS.indexOf(trim(p.targetUnit)) < 0) add('基础信息', 'targetUnit', '单位（件/箱/斤/kg/盒/袋）');
  const price = Number(p.targetPriceCents);
  if (!Number.isInteger(price) || price <= 0 || price > DEMAND_LIMITS.priceMaxCents) add('基础信息', 'targetPriceCents', '预算（必填数值 >0，最多两位小数）');
  if (trim(p.description).length > DEMAND_LIMITS.descMax) add('基础信息', 'description', '规格/描述不超过 ' + DEMAND_LIMITS.descMax + ' 字');
  // A 采购主体与开票
  if (!buyer.enterpriseName || buyer.enterpriseName.length > ENTERPRISE_LIMITS.nameMax) add('A 采购主体与合规', 'enterpriseDemand.buyer.enterpriseName', '采购企业名称（≤80 字）');
  if (!/^[0-9A-Z]{18}$/.test(buyer.creditCode)) add('A 采购主体与合规', 'enterpriseDemand.buyer.creditCode', '统一社会信用代码（18 位数字/大写字母）');
  if (!buyer.contactName || buyer.contactName.length > ENTERPRISE_LIMITS.contactMax) add('A 采购主体与合规', 'enterpriseDemand.buyer.contactName', '采购联系人（≤30 字）');
  if (!/^(1[3-9]\d{9}|0\d{2,3}-?\d{7,8})$/.test(buyer.contactPhone)) add('A 采购主体与合规', 'enterpriseDemand.buyer.contactPhone', '联系电话（11 位手机或含区号座机）');
  if (!del.region || del.region.length > ENTERPRISE_LIMITS.regionMax) add('A 采购主体与合规', 'region', '收货地区/地址（必填，≤100 字）');
  if (INVOICE_TYPES.indexOf(buyer.invoiceType) < 0) add('A 采购主体与合规', 'enterpriseDemand.buyer.invoiceType', '发票类型');
  if (TAX_RATES.indexOf(buyer.taxRate) < 0) add('A 采购主体与合规', 'enterpriseDemand.buyer.taxRate', '税率');
  else if (buyer.taxRate === '其他' && !buyer.taxRateNote) add('A 采购主体与合规', 'enterpriseDemand.buyer.taxRateNote', '税率选「其他」时需填写说明');
  // B 物料与质量标准
  if (STANDARD_TYPES.every((x) => x.value !== q.standardType)) add('B 物料与质量标准', 'enterpriseDemand.quality.standardType', '执行标准类型（国标 GB/行标/企标/国际标准/其他）');
  if (!q.standardNo || q.standardNo.length > ENTERPRISE_LIMITS.standardNoMax) add('B 物料与质量标准', 'enterpriseDemand.quality.standardNo', '标准号（1–40 字）');
  if (q.acceptanceNote.length > ENTERPRISE_LIMITS.acceptanceMax) add('B 物料与质量标准', 'enterpriseDemand.quality.acceptanceNote', '验收依据/封样说明不超过 300 字');
  if (q.gradeNo.length > ENTERPRISE_LIMITS.attributeMax || q.modelNo.length > ENTERPRISE_LIMITS.attributeMax || q.materialLevel.length > ENTERPRISE_LIMITS.levelMax) add('B 物料与质量标准', 'enterpriseDemand.quality.gradeNo', '牌号/型号 ≤40 字、等级 ≤20 字');
  if (q.appearanceNote.length > ENTERPRISE_LIMITS.appearanceMax) add('B 物料与质量标准', 'enterpriseDemand.quality.appearanceNote', '外观/补充说明不超过 300 字');
  const paramCheck = checkParameters(q.parameters);
  if (paramCheck.missing) add('B 物料与质量标准', 'enterpriseDemand.quality.parameters', '关键质量参数表（至少 1 行，含至少 1 条硬性参数）');
  else if (paramCheck.errors.length) add('B 物料与质量标准', paramCheck.errors[0].field || 'enterpriseDemand.quality.parameters', '关键质量参数表：' + paramCheck.errors[0].message);
  else if (paramCheck.validHard === 0) add('B 物料与质量标准', 'enterpriseDemand.quality.parameters', '至少 1 条硬性质量参数（参考项不能代替）');
  // C 检测与认证
  const validMethods = insp.methods.filter((m) => TEST_METHODS.some((x) => x.value === m));
  if (!validMethods.length) add('C 检测与认证', 'enterpriseDemand.inspection.methods', '检测报告/验收方式（至少选 1 项）');
  if (validMethods.indexOf('other') >= 0 && !insp.otherNote) add('C 检测与认证', 'enterpriseDemand.inspection.otherNote', '检测方式选「其他」时需填写说明（≤100 字）');
  if (insp.otherNote.length > ENTERPRISE_LIMITS.otherMethodNoteMax) add('C 检测与认证', 'enterpriseDemand.inspection.otherNote', '检测方式其他说明不超过 100 字');
  if (insp.testItemsNote.length > ENTERPRISE_LIMITS.inspectionNoteMax || insp.certNote.length > ENTERPRISE_LIMITS.inspectionNoteMax) add('C 检测与认证', 'enterpriseDemand.inspection.testItemsNote', '检测项目/认证说明不超过 300 字');
  const validCerts = insp.certifications.filter((c) => CERT_OPTIONS.some((x) => x.value === c));
  if (insp.certifications.length !== validCerts.length) add('C 检测与认证', 'enterpriseDemand.inspection.certifications', '体系/行业认证要求取值不合法');
  if (validCerts.indexOf('none') >= 0 && validCerts.length > 1) add('C 检测与认证', 'enterpriseDemand.inspection.certifications', '认证要求选「不要求」时不能再选其他认证');
  // D 交付与包装
  if (!isValidDateStr(del.expectedDate)) add('D 交付与包装', 'enterpriseDemand.delivery.expectedDate', '期望交期（必填，YYYY-MM-DD）');
  else if (del.expectedDate < today) add('D 交付与包装', 'enterpriseDemand.delivery.expectedDate', '期望交期不得早于今天（' + today + '）');
  if (!del.packaging || del.packaging.length > ENTERPRISE_LIMITS.packagingMax) add('D 交付与包装', 'enterpriseDemand.delivery.packaging', '包装规格（必填，≤100 字）');
  [['firstOrderQty', '首单数量'], ['monthlyQty', '月需求量'], ['yearlyQty', '年需求量']].forEach(([key, label]) => {
    const v = del[key];
    if (v !== null && v !== undefined && v !== '' && (!Number.isInteger(Number(v)) || Number(v) < 1 || Number(v) > ENTERPRISE_LIMITS.monthlyYearlyMax)) add('D 交付与包装', 'enterpriseDemand.delivery.' + key, label + '（选填，正整数）');
  });
  if (del.batchPlan.length > ENTERPRISE_LIMITS.batchPlanMax) add('D 交付与包装', 'enterpriseDemand.delivery.batchPlan', '分批交付计划不超过 200 字');
  if (del.transportNote.length > ENTERPRISE_LIMITS.transportMax) add('D 交付与包装', 'enterpriseDemand.delivery.transportNote', '运输/温控要求不超过 200 字');
  if (del.capacityNote.length > ENTERPRISE_LIMITS.capacityMax) add('D 交付与包装', 'enterpriseDemand.delivery.capacityNote', '产能说明不超过 200 字');
  // E 商务与结算
  if (com.priceTaxIncluded !== true && com.priceTaxIncluded !== false) add('E 商务与结算', 'enterpriseDemand.commercial.priceTaxIncluded', '价格口径（含税 / 不含税）');
  if (SETTLEMENT_METHODS.every((x) => x.value !== com.settlementMethod)) add('E 商务与结算', 'enterpriseDemand.commercial.settlementMethod', '结算方式');
  if (com.settlementNote.length > ENTERPRISE_LIMITS.settlementNoteMax) add('E 商务与结算', 'enterpriseDemand.commercial.settlementNote', '结算方式补充说明不超过 100 字');
  const qdMs = parseDateTimeMs(com.quoteDeadline);
  if (!Number.isFinite(qdMs)) add('E 商务与结算', 'enterpriseDemand.commercial.quoteDeadline', '报价截止时间（必填，日期时间）');
  else if (qdMs <= now) add('E 商务与结算', 'enterpriseDemand.commercial.quoteDeadline', '报价截止时间必须晚于当前时间');
  else if (qdMs > expiresAt) add('E 商务与结算', 'enterpriseDemand.commercial.quoteDeadline', '报价截止时间不得晚于需求有效期（' + localDateKey(expiresAt) + '）');
  if (com.quoteValidDays !== null && com.quoteValidDays !== undefined && com.quoteValidDays !== '' && (!Number.isInteger(Number(com.quoteValidDays)) || Number(com.quoteValidDays) < 1 || Number(com.quoteValidDays) > 365)) add('E 商务与结算', 'enterpriseDemand.commercial.quoteValidDays', '报价有效期（选填，1–365 天整数）');
  if (com.warranty.length > ENTERPRISE_LIMITS.warrantyMax) add('E 商务与结算', 'enterpriseDemand.commercial.warranty', '质保期不超过 30 字');
  if (com.qualityBreachNote.length > ENTERPRISE_LIMITS.breachMax) add('E 商务与结算', 'enterpriseDemand.commercial.qualityBreachNote', '质量违约/退换货要求不超过 300 字');
  if (com.sampleNote.length > ENTERPRISE_LIMITS.sampleMax) add('E 商务与结算', 'enterpriseDemand.commercial.sampleNote', '样品/封样要求不超过 200 字');
  if (com.longTermDays !== null && com.longTermDays !== undefined && com.longTermDays !== '' && (!Number.isInteger(Number(com.longTermDays)) || Number(com.longTermDays) < 1 || Number(com.longTermDays) > ENTERPRISE_LIMITS.longTermMaxDays)) add('E 商务与结算', 'enterpriseDemand.commercial.longTermDays', '长期协议期限需为 1–365 天整数');
  if (com.auditEsgNote.length > ENTERPRISE_LIMITS.auditEsgMax) add('E 商务与结算', 'enterpriseDemand.commercial.auditEsgNote', '验厂/保密/ESG 要求不超过 200 字');
  if (edm.attachmentNotes.length > ENTERPRISE_LIMITS.attachmentNotesMax) add('F 技术附件', 'enterpriseDemand.attachmentNotes', '附件说明不超过 300 字');
  return missing;
}

/**
 * 企业需求完整发布校验：先校验附件与参数格式（专门错误码），再检查缺失必填；通过则返回归一化 enterpriseDemand。
 * ctx: {now, expiresAt}
 */
export function validateEnterpriseDemandPayload(payload, ctx = {}) {
  const now = Number(ctx.now) || Date.now();
  const expiresAt = Number(ctx.expiresAt) || (now + DEMAND_LIMITS.ttlDays * DAY_MS);
  const p = payload || {};
  const edm = normalizeEnterpriseDemand(p.enterpriseDemand || p);
  edm.commercial.quoteDeadline = (() => { const ms = parseDateTimeMs(edm.commercial.quoteDeadline); return Number.isFinite(ms) ? ms : edm.commercial.quoteDeadline; })();
  // 附件结构/类型/大小/数量（独立错误码）
  const att = validateAttachments(edm.attachments);
  if (!att.ok) return { ok: false, code: att.code, message: att.message, field: att.field };
  const parsedParams = edm.quality.parameters.map(normalizeParameter);
  const paramCheck = checkParameters(parsedParams);
  // 行内格式错误优先（尤其阈值/方向/区间）；即使缺其他字段也先指出参数错误
  if (paramCheck.errors.length) return { ok: false, code: 'DEMAND_QUALITY_PARAM_INVALID', message: paramCheck.errors[0].message, field: paramCheck.errors[0].field, errors: paramCheck.errors };
  if (!paramCheck.missing && paramCheck.validHard === 0) return { ok: false, code: 'DEMAND_QUALITY_PARAM_INVALID', message: '关键质量参数表至少需要 1 条硬性参数（参考项不能代替）', field: 'enterpriseDemand.quality.parameters' };
  const missing = enterpriseMissingItems({ ...p, enterpriseDemand: edm }, { now, expiresAt });
  if (missing.length) return { ok: false, code: 'DEMAND_ENTERPRISE_FIELDS_MISSING', message: '企业需求必填项未完成：' + missing.map((m) => m.label).join('、'), field: missing[0].field, missing };
  // 通过：产出规整后的附件与参数（阈值转数字，quoteDeadline 为毫秒）
  edm.quality.parameters = parsedParams.map((x) => ({ ...x }));
  edm.attachments = att.normalized;
  edm.commercial.taxRate = edm.buyer.taxRate; edm.commercial.invoiceType = edm.buyer.invoiceType;
  return { ok: true, enterpriseDemand: edm };
}

/** 列表/详情摘要（企业卡片/我的认领共用） */
export function enterpriseDemandSummary(payload) {
  const edm = normalizeEnterpriseDemand(payload && payload.enterpriseDemand ? payload.enterpriseDemand : payload);
  const hard = edm.quality.parameters.filter((x) => x.hardness === 'hard');
  const fmtParam = (x) => x.direction === 'range' ? x.name + ' ' + x.min + '~' + x.max + x.unit : x.name + ' ' + labelOf(PARAM_DIRECTIONS, x.direction) + x.threshold + x.unit;
  return {
    enterpriseName: edm.buyer.enterpriseName || '',
    standardLabel: labelOf(STANDARD_TYPES, edm.quality.standardType),
    standardNo: edm.quality.standardNo || '',
    hardParamCount: hard.length,
    hardParamsSummary: hard.slice(0, 3).map(fmtParam).join('；') + (hard.length > 3 ? ' 等 ' + hard.length + ' 项' : ''),
    quoteDeadline: Number.isFinite(Number(edm.commercial.quoteDeadline)) ? Number(edm.commercial.quoteDeadline) : null,
    expectedDate: edm.delivery.expectedDate || '',
    packaging: edm.delivery.packaging || '',
    attachmentCount: edm.attachments.length,
  };
}

export default {
  ENTERPRISE_LIMITS, DEMAND_TYPE, DEMAND_TYPE_LABEL, INVOICE_TYPES, TAX_RATES, STANDARD_TYPES, PARAM_DIRECTIONS, HARDNESS, TEST_METHODS, CERT_OPTIONS, SETTLEMENT_METHODS, ATTACHMENT_TYPES,
  localDateKey, isValidDateStr, dateStrStartTs, todayKey, labelOf, parseDateTimeMs, attachmentTypeOf, emptyEnterpriseDemand, normalizeParameter, normalizeEnterpriseDemand, validateAttachments, validatePersonalDemandPayload, enterpriseMissingItems, validateEnterpriseDemandPayload, enterpriseDemandSummary,
};
