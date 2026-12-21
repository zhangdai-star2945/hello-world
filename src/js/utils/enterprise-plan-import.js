/**
 * 企业专业版 AI 计划导入（task-75 · Q10-A/Q11-A）
 * 个人身份仍用 plan-text-parse.js 的简易版；企业身份用本模块：专业复杂提示词/示例/解析。
 * 原则：无法解析或缺失的字段留空并在草稿高亮；绝不编造检测结果、认证证书、检测报告编号或企业主体信息。
 */
import { DEMAND_UNITS, DEMAND_LIMITS } from '../core/demand-constants.js';
import { parseBudgetCents, parseCycle, parsePlanDate } from './plan-text-parse.js';
import { normalizeUnit } from './demand-text-parse.js';
import {
  CERT_OPTIONS, DEMAND_TYPE_LABEL, ENTERPRISE_LIMITS, INVOICE_TYPES, SETTLEMENT_METHODS, STANDARD_TYPES, TAX_RATES, TEST_METHODS,
  enterpriseMissingItems, normalizeEnterpriseDemand, normalizeParameter, parseDateTimeMs,
} from './enterprise-demand.js';

export const ENTERPRISE_PLAN_PROMPT_TEMPLATE = [
  '你是企业采购需求整理助手。请把我的企业采购想法整理成下面「企业专业采购版」固定模板，只输出模板文本本身：不要解释、不要 Markdown 代码块、不要多余前后缀。',
  '重要原则：',
  '1. 只按我提供的信息整理；无法确定、未提供或无法解析的字段，写「待确认」或留空，绝不猜测硬填。',
  '2. 严禁编造检测结果、检测报告编号、认证证书、资质证书、执行标准编号或企业主体信息；不得虚构供应商/检测机构。',
  '3. 质量参数表每行一个参数，严格用「参数名|判定方向(≥/≤/区间/等于)|阈值|单位|检测方法|硬性或参考」；区间阈值写「下限~上限」；至少 1 条硬性参数。',
  '4. 采购企业/统一社会信用代码/采购联系人/联系电话由我的企业档案自动带入，可写「由企业档案带入」；发票类型与税率请按实际填写。',
  '5. 本模板同时服务两类去向：匹配到已上架商品时生成定期购计划（标题/分类/单位/预算/采购周期/每次采购量/首次采购日/持续次数或结束日/执行方式）；未匹配到商品时自动生成「企业需求草稿」，必须补齐全部企业必填项后才能发布。',
  '',
  '【基础信息】',
  '标题：（2–20 字，兼作计划名称；企业需求标题最长 40 字）',
  '描述：（选填，≤500 字；规格/用途说明）',
  '分类：（从以下名称里选一个：生鲜果蔬 / 米面粮油 / 零食乳饮 / 家清日用 / 数码家电 / 运动户外）',
  '单位：（只能是：件 / 箱 / 斤 / kg / 盒 / 袋）',
  '预算：（元/单位，必填数值，最多两位小数，可写 ¥28.50 或 28.5 元；企业需求另填价格口径）',
  '交付地区：（必填，≤100 字；同时作为收货地区/地址）',
  '采购周期：（每 N 天 / 每周几 / 每月几日，例如 每 14 天、每周三、每月 5 日）',
  '每次采购量：（计划 1–99；企业需求数量 1–999999 的整数）',
  '首次采购日：（YYYY-MM-DD，选填；填写后不早于该日 09:00 首次触发）',
  '持续次数或结束日：（选填：写「共 6 次」或「至 2027-12-31」；不写表示长期有效）',
  '执行方式：（自动下单 或 待确认；不填默认待确认）',
  '',
  '【A 采购主体与开票】（必填，不能编造）',
  '采购企业：（企业档案带入：企业名称 ≤80 字）',
  '统一社会信用代码：（企业档案带入：18 位数字/大写字母）',
  '采购联系人：（企业档案/账号带入：≤30 字）',
  '联系电话：（企业档案/账号带入：11 位手机或含区号座机）',
  '发票类型：（增值税专用发票 / 增值税普通发票 / 电子普通发票 / 其他）',
  '税率：（0% / 1% / 3% / 6% / 9% / 13% / 其他；选其他时另起一行「税率说明：」）',
  '税率说明：（仅税率选其他时填写）',
  '',
  '【B 物料与质量标准】（必填：执行标准类型+标准号；关键质量参数表至少 1 行且至少 1 条硬性）',
  '牌号：（选填，≤40 字）',
  '型号：（选填，≤40 字）',
  '等级：（选填，≤20 字）',
  '执行标准类型：（国标 GB / 行标 / 企标 / 国际标准 / 其他）',
  '标准号：（1–40 字；只从我的资料中整理，不得编造）',
  '验收依据或封样说明：（选填，≤300 字）',
  '质量参数：（可多行，每行一个参数；格式：参数名|判定方向|阈值|单位|检测方法|硬性/参考；示例：纯度|≥|99.5|%|气相色谱法|硬性）',
  '外观或补充说明：（选填，≤300 字）',
  '',
  '【C 检测与认证】（必填：检测报告/验收方式多选至少 1 项；认证要求选填）',
  '检测方式：（可多选，用顿号或逗号分隔：COA / 第三方检测 / 到货抽检 / 留样封样 / 其他）',
  '检测方式其他说明：（检测方式选「其他」时填写，≤100 字）',
  '检测项目或频次说明：（选填，≤300 字；写要求即可，不得写成已有检测结果或报告编号）',
  '认证要求：（可多选：ISO9001 / ISO14001 / ISO45001 / 行业生产许可证 / 其他 / 不要求）',
  '认证或检测说明：（选填，≤300 字；不得编造证书编号或检测结论）',
  '',
  '【D 交付与包装】（必填：期望交期、交付地区、包装规格）',
  '期望交期：（YYYY-MM-DD，必填，不得早于今天）',
  '交付地区：（必填，≤100 字；与基础信息交付地区一致）',
  '包装规格：（必填，≤100 字，例如 25kg/袋、纸箱×20、托盘缠绕）',
  '首单数量：（选填，默认等于每次采购量；正整数）',
  '月需求量：（选填，正整数，同单位）',
  '年需求量：（选填，正整数，同单位）',
  '分批交付计划：（选填，≤200 字）',
  '运输温控要求：（选填，≤200 字）',
  '产能说明：（选填，≤200 字；供应稳定性说明）',
  '',
  '【E 商务与结算】（必填：价格口径、结算方式、报价截止时间；报价截止须晚于当前且不晚于需求有效期）',
  '价格口径：（含税 或 不含税）',
  '结算方式：（预付款 / 款到发货 / 账期 30 天 / 账期 60 天 / 账期 90 天 / 银行承兑 / 其他）',
  '结算补充说明：（选填，≤100 字）',
  '报价截止时间：（YYYY-MM-DD HH:mm）',
  '报价有效期：（选填，1–365 天）',
  '质保期：（选填，≤30 字）',
  '质量违约或退换货要求：（选填，≤300 字）',
  '样品或封样要求：（选填，≤200 字）',
  '长期协议期限：（选填，30 / 90 / 180 天或自定义 1–365 天）',
  '验厂保密ESG要求：（选填，≤200 字）',
  '',
  '【F 技术附件说明】（选填；只写需要补充的附件类型/内容说明，AI 不生成/不编造真实文件）',
  '技术附件说明：（≤300 字）',
  '',
  '我的企业采购想法：',
].join('\n');

export const ENTERPRISE_PLAN_TEXT_EXAMPLE = [
  '标题：工业级无水乙醇 99.5%',
  '描述：电池级溶剂用途，无色透明液体，具体技术指标见质量参数表',
  '分类：家清日用',
  '单位：kg',
  '预算：28.50',
  '交付地区：江苏省苏州市工业园区',
  '采购周期：每 30 天',
  '每次采购量：200',
  '首次采购日：2027-02-01',
  '持续次数或结束日：共 6 次',
  '执行方式：待确认',
  '采购企业：由企业档案带入',
  '统一社会信用代码：由企业档案带入',
  '采购联系人：由企业档案带入',
  '联系电话：由企业档案带入',
  '发票类型：增值税专用发票',
  '税率：13%',
  '牌号：工业级 A 型',
  '型号：T-995',
  '等级：优等品',
  '执行标准类型：国标 GB',
  '标准号：GB/T 678-2023（示例）',
  '验收依据或封样说明：每批随货提供 COA，按双方封存样品验收；到货后按约定方法抽检（示例要求，不代表已有检测结果）',
  '质量参数：乙醇含量|≥|99.5|%|气相色谱法|硬性',
  '质量参数：水分|≤|0.2|%|卡尔费休法|硬性',
  '质量参数：色度|区间|5~10|Hazen|铂钴比色法|参考',
  '外观或补充说明：无色透明液体，无可见机械杂质（示例）',
  '检测方式：COA、第三方检测、到货抽检、留样封样',
  '检测方式其他说明：无',
  '检测项目或频次说明：每批随货 COA；每季度第三方全项检测（示例要求，不代表已取得报告）',
  '认证要求：ISO9001',
  '认证或检测说明：供应商须提供有效 ISO9001 认证证书；不得编造检测结果或认证证书',
  '期望交期：2027-02-10',
  '包装规格：25kg/桶（内衬防潮，贴危化品标签）',
  '首单数量：200',
  '月需求量：1000',
  '年需求量：12000',
  '分批交付计划：首单 200kg，之后按月度计划分批到货，具体批次以双方确认为准',
  '运输温控要求：避免高温暴晒、防潮防泄漏，按危险化学品运输要求执行',
  '产能说明：供应商需说明月产能与供应稳定性，产能不足须提前告知',
  '价格口径：不含税',
  '结算方式：账期 30 天',
  '结算补充说明：月结，以双方确认的验收数量为准（演示）',
  '报价截止时间：2027-01-10 18:00',
  '报价有效期：30',
  '质保期：到货验收后 6 个月',
  '质量违约或退换货要求：不符合硬性参数的批次无条件退换，并承担相应检测费用（示例）',
  '样品或封样要求：报价后提供 500g 样品，双方封样保管（示例）',
  '长期协议期限：90',
  '验厂保密ESG要求：接受现场验厂，签署保密协议（示例）',
  '技术附件说明：可补充技术规格书/质量协议说明；本模板不生成真实附件或证书',
].join('\n');

const trim = (v) => String(v === null || v === undefined ? '' : v).trim();
const FIELD_ALIASES = {
  标题: 'title', 计划名称: 'title', 需求标题: 'title',
  描述: 'description', 规格描述: 'description', 详细描述: 'description', 备注: 'description',
  分类: 'categoryName', 类别: 'categoryName',
  单位: 'unit', 计量单位: 'unit',
  预算: 'budget', 期望单价: 'budget', 单价: 'budget', 预算单价: 'budget',
  采购周期: 'cycle', 周期: 'cycle', 采购频率: 'cycle',
  每次采购量: 'qty', 采购数量: 'qty', 每次量: 'qty', 数量: 'qty',
  首次采购日: 'firstDate', 首次采购日期: 'firstDate', 首次执行日: 'firstDate', 首次日: 'firstDate',
  持续次数或结束日: 'duration', 持续次数: 'duration', 结束日: 'duration', 持续时间: 'duration',
  执行方式: 'action', 触发后动作: 'action', 动作: 'action',
  采购企业: 'buyer.enterpriseName', 企业名称: 'buyer.enterpriseName',
  统一社会信用代码: 'buyer.creditCode', 信用代码: 'buyer.creditCode',
  采购联系人: 'buyer.contactName', 联系人: 'buyer.contactName',
  联系电话: 'buyer.contactPhone', 电话: 'buyer.contactPhone',
  发票类型: 'buyer.invoiceType', 税率: 'buyer.taxRate', 税率说明: 'buyer.taxRateNote', 开票税号: 'buyer.taxNo', 开户信息: 'buyer.bankInfo',
  交付地区: 'region', 交货地区: 'region', 地区: 'region', 收货地区: 'region', 收货地址: 'region',
  牌号: 'quality.gradeNo', 型号: 'quality.modelNo', 等级: 'quality.materialLevel', 物料等级: 'quality.materialLevel',
  执行标准类型: 'quality.standardType', 标准类型: 'quality.standardType', 标准号: 'quality.standardNo', 执行标准号: 'quality.standardNo',
  验收依据或封样说明: 'quality.acceptanceNote', 验收依据: 'quality.acceptanceNote', 封样要求: 'quality.acceptanceNote',
  质量参数: 'quality.parameter', 关键质量参数: 'quality.parameter',
  外观或补充说明: 'quality.appearanceNote', 外观补充说明: 'quality.appearanceNote', 外观说明: 'quality.appearanceNote',
  检测方式: 'inspection.methods', 检测报告方式: 'inspection.methods', 检测报告或验收方式: 'inspection.methods', 验收方式: 'inspection.methods',
  检测方式其他说明: 'inspection.otherNote', 检测其他说明: 'inspection.otherNote',
  检测项目或频次说明: 'inspection.testItemsNote', 检测项目: 'inspection.testItemsNote', 检测频次: 'inspection.testItemsNote',
  认证要求: 'inspection.certifications', 体系认证要求: 'inspection.certifications', 认证项: 'inspection.certifications',
  认证或检测说明: 'inspection.certNote', 认证说明: 'inspection.certNote', 检测说明: 'inspection.certNote',
  期望交期: 'delivery.expectedDate', 交期: 'delivery.expectedDate', 期望交付日期: 'delivery.expectedDate', 交付日期: 'delivery.expectedDate',
  包装规格: 'delivery.packaging', 包装: 'delivery.packaging',
  首单数量: 'delivery.firstOrderQty', 月需求量: 'delivery.monthlyQty', 年需求量: 'delivery.yearlyQty',
  分批交付计划: 'delivery.batchPlan', 分批计划: 'delivery.batchPlan',
  运输温控要求: 'delivery.transportNote', 运输要求: 'delivery.transportNote', 温控要求: 'delivery.transportNote',
  产能说明: 'delivery.capacityNote', 产能供应稳定性说明: 'delivery.capacityNote', 供应稳定性说明: 'delivery.capacityNote',
  价格口径: 'commercial.priceTaxIncluded', 含税口径: 'commercial.priceTaxIncluded',
  结算方式: 'commercial.settlementMethod', 结算补充说明: 'commercial.settlementNote', 结算说明: 'commercial.settlementNote',
  报价截止时间: 'commercial.quoteDeadline', 报价截止: 'commercial.quoteDeadline',
  报价有效期: 'commercial.quoteValidDays',
  质保期: 'commercial.warranty', 质保: 'commercial.warranty',
  质量违约或退换货要求: 'commercial.qualityBreachNote', 质量违约: 'commercial.qualityBreachNote', 退换货要求: 'commercial.qualityBreachNote',
  样品或封样要求: 'commercial.sampleNote', 样品封样要求: 'commercial.sampleNote', 样品要求: 'commercial.sampleNote',
  长期协议期限: 'commercial.longTermDays', 长期协议: 'commercial.longTermDays', 长期协议天数: 'commercial.longTermDays',
  验厂保密ESG要求: 'commercial.auditEsgNote', 验厂要求: 'commercial.auditEsgNote', 保密ESG要求: 'commercial.auditEsgNote',
  技术附件说明: 'attachmentNotes', 附件说明: 'attachmentNotes', 技术附件: 'attachmentNotes',
};
const PLACEHOLDER = /^(待确认|未知|不详|未提供|无|留空|暂无|—|-|不适用|n\/a)$/i;
function meaningful(value) { const v = trim(value); if (!v || PLACEHOLDER.test(v)) return ''; if (/由企业档案|档案带入|账号带入/.test(v)) return ''; return v; }

function collectFields(text) {
  const fields = {};
  const parameters = [];
  const lines = String(text === null || text === undefined ? '' : text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  for (const raw of lines) {
    let line = raw.trim();
    if (!line) continue;
    if (/^```/.test(line)) { line = line.replace(/^```[a-zA-Z0-9_-]*\s*/, '').replace(/```$/, '').trim(); if (!line) continue; }
    if (/^#{1,6}\s*/.test(line)) line = line.replace(/^#{1,6}\s*/, '');
    if (/^[-*+•·]\s+/.test(line)) line = line.replace(/^[-*+•·]\s+/, '');
    if (/^\d+[.)、]\s*/.test(line)) line = line.replace(/^\d+[.)、]\s*/, '');
    line = line.replace(/\*\*/g, '').replace(/`/g, '').trim();
    const m = /^([^:：]{1,28})[:：]\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = FIELD_ALIASES[m[1].trim()];
    if (!key) continue;
    const value = m[2].trim();
    if (key === 'quality.parameter') { if (value) parameters.push(value); continue; }
    if (value !== '') fields[key] = value;
  }
  return { fields, parameters };
}
function parseList(value, tokens) {
  const raw = String(value || '').trim();
  if (!raw) return [];
  const out = [];
  tokens.forEach(([pattern, code]) => { if (pattern.test(raw) && out.indexOf(code) < 0) out.push(code); });
  return out;
}
function parseParamLine(line) {
  const parts = String(line || '').replace(/｜/g, '|').split('|').map((s) => s.trim());
  const raw = { name: parts[0] || '', direction: parts[1] || '', unit: parts[3] || '', method: parts[4] || (parts[3] && !parts[4] ? '' : ''), hardness: parts[5] || '' };
  const method = parts[4] || '';
  raw.method = /^(-|无|可选|无方法)$/.test(method) ? '' : method;
  const dirRaw = String(raw.direction || '').replace(/\s+/g, '');
  let direction = '';
  if (/^(≥|>=)$/.test(dirRaw)) direction = 'gte'; else if (/^(≤|<=)$/.test(dirRaw)) direction = 'lte'; else if (/^(区间|范围|range)$/.test(dirRaw)) direction = 'range'; else if (/^(等于|eq|=|==)$/.test(dirRaw)) direction = 'eq';
  let hardness = '';
  if (/^(硬性|hard)$/i.test(String(raw.hardness || ''))) hardness = 'hard'; else if (/^(参考|reference)$/i.test(String(raw.hardness || ''))) hardness = 'reference';
  const thRaw = String(parts[2] || '').replace(/[，,]/g, '').trim();
  let threshold = null; let min = null; let max = null;
  if (direction === 'range') {
    const m = /^(-?\d+(?:\.\d+)?)\s*(?:~|～|—|–|至|-)\s*(-?\d+(?:\.\d+)?)$/.exec(thRaw);
    if (m) { min = Number(m[1]); max = Number(m[2]); } else { min = NaN; max = NaN; }
  } else if (direction) {
    const m = /^(-?\d+(?:\.\d+)?)$/.exec(thRaw);
    threshold = m ? Number(m[1]) : NaN;
  }
  const rawObj = { name: raw.name, direction: direction || raw.direction, threshold, min, max, unit: raw.unit, method: raw.method, hardness: hardness || raw.hardness };
  const n = normalizeParameter(rawObj);
  if (direction === 'range') { n.min = min; n.max = max; n.threshold = null; }
  if (rawObj.direction && !direction) n.direction = rawObj.direction; // 保留非法方向文本，交由校验/缺失高亮（不猜测）
  if (rawObj.hardness && !hardness) n.hardness = rawObj.hardness;
  return n;
}

/**
 * 企业专业模板解析：返回 {ok, draft, errors, warnings, missing}
 * - draft 同时含 base 字段（供匹配商品生成计划/预览）与 enterpriseDemand（企业需求草稿）；
 * - 无法解析/缺失字段留空（null/''），由 missing/enterpriseMissingItems 高亮；绝不猜测。
 */
export function parseEnterprisePlanText(text) {
  const rawText = String(text === null || text === undefined ? '' : text).replace(/^\uFEFF/, '');
  const errors = []; const warnings = [];
  const emptyEdm = normalizeEnterpriseDemand();
  const draft = {
    demandType: 'enterprise', demandTypeLabel: DEMAND_TYPE_LABEL.enterprise,
    title: '', description: '', categoryName: '', qty: null, unit: '', budgetCents: null, region: '',
    cycle: null, firstDate: '', duration: { maxRuns: null, endDate: null, text: '长期有效' }, action: 'confirm',
    enterpriseDemand: emptyEdm, firstRunAt: null,
  };
  if (!rawText.trim()) { errors.push('文本为空，请粘贴大模型按企业专业版模板输出的内容'); return { ok: false, draft, errors, warnings, missing: [] }; }
  const { fields, parameters: paramLines } = collectFields(rawText);
  if (!Object.keys(fields).length && !paramLines.length) { errors.push('未识别到模板字段（需要「字段：值」行；请使用企业专业版提示词/示例）'); return { ok: false, draft, errors, warnings, missing: [] }; }
  // ---------- 基础信息 ----------
  const title = trim(fields.title);
  if (title) { if (title.length < 2 || title.length > DEMAND_LIMITS.titleMax) errors.push('标题需 2–' + DEMAND_LIMITS.titleMax + ' 字（当前 ' + title.length + ' 字）；企业需求标题最长 40 字'); draft.title = title.slice(0, DEMAND_LIMITS.titleMax); }
  const desc = trim(fields.description);
  if (desc.length > DEMAND_LIMITS.descMax) { draft.description = desc.slice(0, DEMAND_LIMITS.descMax); warnings.push('描述超出 ' + DEMAND_LIMITS.descMax + ' 字上限，已截断'); } else draft.description = desc;
  const categoryRaw = trim(fields.categoryName);
  draft.categoryName = categoryRaw;
  if (fields.unit) { const unit = normalizeUnit(fields.unit); if (DEMAND_UNITS.indexOf(unit) >= 0) draft.unit = unit; else errors.push('单位「' + fields.unit + '」不在允许范围（' + DEMAND_UNITS.join(' / ') + '），已留空'); }
  if (fields.budget !== undefined) {
    const b = parseBudgetCents(fields.budget);
    if (b.ok) draft.budgetCents = b.cents; else errors.push(b.error + '（预算留空，请在草稿中补齐）');
  }
  if (fields.qty !== undefined) {
    const raw = trim(fields.qty).replace(/(kg|斤|件|箱|盒|袋)$/i, '').trim();
    const n = Number(raw);
    if (/^\d+$/.test(raw) && Number.isInteger(n) && n >= 1 && n <= DEMAND_LIMITS.qtyMax) draft.qty = n; else errors.push('每次采购量/数量需为 1–' + DEMAND_LIMITS.qtyMax + ' 的整数，已留空');
  }
  const region = trim(fields.region || '');
  draft.region = region;
  draft.enterpriseDemand.delivery.region = region;
  draft.enterpriseDemand.buyer.region = region;
  if (fields.cycle !== undefined) {
    const cy = parseCycle(fields.cycle);
    if (cy.ok) draft.cycle = { ...cy.cycle, weekday: cy.cycle.weekday || null, monthDay: cy.cycle.monthDay || null, everyDays: cy.cycle.everyDays || null, label: cy.cycle.label || '' };
    else errors.push(cy.error || '采购周期无法识别，已留空');
  }
  if (fields.firstDate !== undefined) {
    const fd = parsePlanDate(fields.firstDate);
    if (fd.ok) { draft.firstDate = fd.date; const ts = new Date(fd.date + 'T09:00:00').getTime(); draft.firstRunAt = ts; } else errors.push('首次采购日格式应为 YYYY-MM-DD（当前「' + fields.firstDate + '」），已留空');
  }
  if (fields.duration !== undefined) {
    const dtext = fields.duration;
    if (!/^(长期|长期有效|不限|持续)$/.test(dtext)) {
      const runs = /(\d+)\s*次/.exec(dtext);
      const toDate = /(?:至|到|结束日[:：]?)\s*(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})/.exec(dtext);
      if (runs) { const n = Number(runs[1]); if (Number.isInteger(n) && n >= 1 && n <= 365) draft.duration.maxRuns = n; else errors.push('持续次数需为 1–365 的整数，已留空'); }
      if (toDate) { const ep = parsePlanDate(toDate[1]); if (ep.ok) { draft.duration.endDate = ep.date; if (draft.firstDate && ep.date < draft.firstDate) errors.push('结束日不能早于首次采购日'); } else errors.push('结束日格式应为 YYYY-MM-DD，已留空'); }
      if (!runs && !toDate) errors.push('持续次数或结束日格式应为「共 N 次」「至 YYYY-MM-DD」或「长期」，已留空');
      const parts = []; if (draft.duration.maxRuns) parts.push('共 ' + draft.duration.maxRuns + ' 次'); if (draft.duration.endDate) parts.push('至 ' + draft.duration.endDate); if (parts.length) draft.duration.text = parts.join(' / ');
    }
  }
  if (fields.action !== undefined) {
    if (/auto|自动/i.test(fields.action)) draft.action = 'auto'; else if (/confirm|待确认|人工|确认/i.test(fields.action)) draft.action = 'confirm'; else { errors.push('执行方式应为「自动下单」或「待确认」，已默认待确认'); draft.action = 'confirm'; }
  }
  // ---------- 企业字段 ----------
  const edm = draft.enterpriseDemand;
  const b = edm.buyer;
  b.enterpriseName = meaningful(fields['buyer.enterpriseName']); b.creditCode = meaningful(fields['buyer.creditCode']).toUpperCase();
  b.contactName = meaningful(fields['buyer.contactName']); b.contactPhone = meaningful(fields['buyer.contactPhone']).replace(/\s+/g, '');
  const invRaw = meaningful(fields['buyer.invoiceType']); if (invRaw) { const hit = INVOICE_TYPES.find((x) => x === invRaw || invRaw.indexOf(x) >= 0 || (x === '其他' && /其他/.test(invRaw))); if (hit) { b.invoiceType = hit; edm.commercial.invoiceType = hit; } else warnings.push('发票类型「' + invRaw + '」不在枚举中，已留空待确认'); }
  const taxRaw = meaningful(fields['buyer.taxRate']); if (taxRaw) { const hit = TAX_RATES.find((x) => x === taxRaw || taxRaw.replace(/\s+/g, '') === x); if (hit) { b.taxRate = hit; edm.commercial.taxRate = hit; } else warnings.push('税率「' + taxRaw + '」不在枚举中，已留空待确认'); }
  b.taxRateNote = meaningful(fields['buyer.taxRateNote']); b.taxNo = meaningful(fields['buyer.taxNo']); b.bankInfo = meaningful(fields['buyer.bankInfo']);
  const q = edm.quality;
  q.gradeNo = meaningful(fields['quality.gradeNo']); q.modelNo = meaningful(fields['quality.modelNo']); q.materialLevel = meaningful(fields['quality.materialLevel']);
  const stdRaw = meaningful(fields['quality.standardType']);
  if (stdRaw) { const s = stdRaw.toUpperCase(); let code = ''; if (/GB|国标/.test(s)) code = 'gb'; else if (/行标|行业/.test(s)) code = 'industry'; else if (/企标|企业/.test(s)) code = 'enterprise'; else if (/国际|ISO|IEC/.test(s)) code = 'international'; else if (/其他/.test(stdRaw)) code = 'other'; if (code) q.standardType = code; else warnings.push('执行标准类型「' + stdRaw + '」无法识别，已留空待确认'); }
  q.standardNo = meaningful(fields['quality.standardNo']); q.acceptanceNote = meaningful(fields['quality.acceptanceNote']); q.appearanceNote = meaningful(fields['quality.appearanceNote']);
  q.parameters = paramLines.map((line, idx) => { const p = parseParamLine(line); if (p.direction && ['gte', 'lte', 'range', 'eq'].indexOf(p.direction) < 0) { errors.push('第 ' + (idx + 1) + ' 行质量参数判定方向无法识别（需 ≥/≤/区间/等于），已保留原值供核对'); } return p; });
  const insp = edm.inspection;
  insp.methods = parseList(meaningful(fields['inspection.methods']), [[/COA|批次质检/i, 'coa'], [/第三方/, 'thirdParty'], [/到货抽检|抽检/, 'arrivalSampling'], [/留样|封样/, 'sampleRetention'], [/其他/, 'other']]);
  insp.otherNote = meaningful(fields['inspection.otherNote']); insp.testItemsNote = meaningful(fields['inspection.testItemsNote']); insp.certNote = meaningful(fields['inspection.certNote']);
  insp.certifications = parseList(meaningful(fields['inspection.certifications']), [[/ISO\s*9001/i, 'ISO9001'], [/ISO\s*14001/i, 'ISO14001'], [/ISO\s*45001/i, 'ISO45001'], [/行业生产许可证|生产许可/, 'industryLicense'], [/不要求|无要求|none/i, 'none'], [/其他/, 'other']]);
  const del = edm.delivery;
  if (fields['delivery.expectedDate'] !== undefined) { const ep = parsePlanDate(fields['delivery.expectedDate']); if (ep.ok) del.expectedDate = ep.date; else errors.push('期望交期格式应为 YYYY-MM-DD（当前「' + fields['delivery.expectedDate'] + '」），已留空'); }
  del.packaging = meaningful(fields['delivery.packaging']);
  [['firstOrderQty', 'delivery.firstOrderQty'], ['monthlyQty', 'delivery.monthlyQty'], ['yearlyQty', 'delivery.yearlyQty']].forEach(([key, alias]) => {
    const v = meaningful(fields[alias]); if (!v) { del[key] = null; return; }
    const n = Number(v.replace(/,/g, '')); if (Number.isInteger(n) && n >= 1) del[key] = n; else { del[key] = null; errors.push((key === 'firstOrderQty' ? '首单数量' : key === 'monthlyQty' ? '月需求量' : '年需求量') + '需为正整数，已留空'); }
  });
  del.batchPlan = meaningful(fields['delivery.batchPlan']); del.transportNote = meaningful(fields['delivery.transportNote']); del.capacityNote = meaningful(fields['delivery.capacityNote']);
  const c = edm.commercial;
  const priceTaxRaw = meaningful(fields['commercial.priceTaxIncluded']);
  if (priceTaxRaw) { if (/不含税/.test(priceTaxRaw)) c.priceTaxIncluded = false; else if (/含税/.test(priceTaxRaw)) c.priceTaxIncluded = true; else warnings.push('价格口径需为「含税」或「不含税」，已留空待确认'); }
  const settleRaw = meaningful(fields['commercial.settlementMethod']);
  if (settleRaw) {
    let code = ''; if (/预付款/.test(settleRaw)) code = 'prepay'; else if (/款到发货/.test(settleRaw)) code = 'cashOnDelivery'; else if (/30\s*天|账期\s*30/.test(settleRaw)) code = 'net30'; else if (/60\s*天|账期\s*60/.test(settleRaw)) code = 'net60'; else if (/90\s*天|账期\s*90/.test(settleRaw)) code = 'net90'; else if (/银行承兑|承兑/.test(settleRaw)) code = 'bankAcceptance'; else if (/其他/.test(settleRaw)) code = 'other';
    if (code) c.settlementMethod = code; else warnings.push('结算方式「' + settleRaw + '」无法识别，已留空待确认');
  }
  c.settlementNote = meaningful(fields['commercial.settlementNote']);
  if (fields['commercial.quoteDeadline'] !== undefined) { const ms = parseDateTimeMs(fields['commercial.quoteDeadline']); if (Number.isFinite(ms)) c.quoteDeadline = ms; else errors.push('报价截止时间格式应为 YYYY-MM-DD HH:mm，已留空'); }
  const qv = meaningful(fields['commercial.quoteValidDays']); if (qv) { const n = Number(qv.replace(/天/g, '').trim()); if (Number.isInteger(n) && n >= 1 && n <= 365) c.quoteValidDays = n; else errors.push('报价有效期需为 1–365 天整数，已留空'); }
  c.warranty = meaningful(fields['commercial.warranty']); c.qualityBreachNote = meaningful(fields['commercial.qualityBreachNote']); c.sampleNote = meaningful(fields['commercial.sampleNote']);
  const lt = meaningful(fields['commercial.longTermDays']); if (lt) { const n = Number(lt.replace(/天/g, '').replace(/自定义/g, '').trim()); if (Number.isInteger(n) && n >= 1 && n <= 365) c.longTermDays = n; else errors.push('长期协议期限需为 1–365 天整数，已留空'); }
  c.auditEsgNote = meaningful(fields['commercial.auditEsgNote']);
  edm.attachmentNotes = meaningful(fields.attachmentNotes);
  edm.attachments = []; // AI 不生成/不编造附件或证书
  draft.enterpriseDemand = normalizeEnterpriseDemand(edm);
  draft.region = draft.enterpriseDemand.delivery.region || region;
  // 缺失必填清单（供页面/草稿高亮；categoryName 有值时临时当作已提供，真实 categoryId 由页面映射后 API 再校验）
  const missing = enterpriseMissingItems({
    title: draft.title, categoryId: draft.categoryName ? '__by_name__' : '', categoryName: draft.categoryName,
    targetQty: draft.qty, targetUnit: draft.unit, targetPriceCents: draft.budgetCents, description: draft.description,
    enterpriseDemand: draft.enterpriseDemand,
  }, { now: Date.now() });
  return { ok: errors.length === 0, draft, errors, warnings, missing: missing.map((m) => m.label), missingDetail: missing };
}

export default { ENTERPRISE_PLAN_PROMPT_TEMPLATE, ENTERPRISE_PLAN_TEXT_EXAMPLE, parseEnterprisePlanText };
