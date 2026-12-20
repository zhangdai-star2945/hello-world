/**
 * AI 需求文本解析器（纯函数；无 DOM / 无网络 / 不读 storage）
 * 外部大模型按 DEMAND_PROMPT_TEMPLATE 输出「字段：值」模板文本 → 解析为 demand-new 草稿。
 * 单位白名单取 core/demand-constants.js#DEMAND_UNITS；不改 core。
 */

import { DEMAND_UNITS, DEMAND_LIMITS } from '../core/demand-constants.js';

/** 复制给外部大模型的提示词（要求只输出模板，不要解释/代码块） */
export const DEMAND_PROMPT_TEMPLATE = [
  '你是采购需求整理助手。请把我下面说的采购想法整理成固定模板，只输出模板文本本身：不要解释、不要 Markdown 代码块、不要多余前后缀。',
  '',
  '需求标题：（2–40 字，概括买什么）',
  '详细描述：（规格、品质、包装、交付要求等，选填）',
  '分类：（从以下名称里选一个：生鲜果蔬 / 米面粮油 / 零食乳饮 / 家清日用 / 数码家电 / 运动户外）',
  '数量：（正整数）',
  '单位：（只能是：件 / 箱 / 斤 / kg / 盒 / 袋）',
  '期望单价：（单位元，最多两位小数，可写 ¥68.50 或 68.5 元）',
  '交付日期：（YYYY-MM-DD，选填）',
  '交货地区：（省 / 市，选填，≤20 字）',
  '',
  '我的采购想法：',
].join('\n');

/** 示例文本（测试与页面示例共用） */
export const DEMAND_TEXT_EXAMPLE = [
  '需求标题：五常大米 稻花香2号 当季新米',
  '详细描述：当年新米，真空包装，5kg/袋，口感香软',
  '分类：米面粮油',
  '数量：50',
  '单位：袋',
  '期望单价：¥68.50',
  '交付日期：2026-12-31',
  '交货地区：上海市',
].join('\n');

const KEY_ALIASES = {
  需求标题: 'title', 标题: 'title', 品名: 'title',
  详细描述: 'description', 描述: 'description', 需求描述: 'description', 规格要求: 'description',
  分类: 'categoryName', 类别: 'categoryName', 商品分类: 'categoryName',
  数量: 'qty', 采购数量: 'qty', 需求数量: 'qty',
  单位: 'unit', 计量单位: 'unit',
  期望单价: 'price', 单价: 'price', 目标单价: 'price', 期望价格: 'price', 价格: 'price',
  交付日期: 'deadline', 交货日期: 'deadline', 期望交付日期: 'deadline', 期望交货日期: 'deadline',
  交货地区: 'region', 地区: 'region', 期望地区: 'region', 交货地: 'region', 收货地区: 'region',
};

const trimText = (value) => String(value === null || value === undefined ? '' : value).trim();
const intOf = (value) => {
  const num = Number(value);
  return Number.isFinite(num) ? Math.trunc(num) : 0;
};

/** 单位归一化：只接受 DEMAND_UNITS；kg 兼容大小写与「千克/公斤」 */
export function normalizeUnit(raw) {
  const text = trimText(raw).replace(/\s+/g, '');
  if (!text) return '';
  if (text === '千克' || text === '公斤' || text.toLowerCase() === 'kg') return 'kg';
  return DEMAND_UNITS.indexOf(text) >= 0 ? text : '';
}

/**
 * 金额字符串 → 整数分（完全用字符串处理整数/小数部分，不做浮点乘法）
 * 支持：¥68.50 / ￥68.5 / 68.50 元 / 68.5元/斤 / 1,280.00
 * @returns {{ok:true,cents:number}|{ok:false,error:string}}
 */
export function parsePriceToCents(raw) {
  const source = trimText(raw);
  if (!source) return { ok: false, error: '缺少「期望单价」' };
  const compact = source.replace(/,/g, '').replace(/\s+/g, '');
  const m = /^(?:[¥￥])?(\d+)(?:\.(\d+))?(?:元)?(?:\/[^\s/]+)?$/.exec(compact);
  if (!m) return { ok: false, error: '期望单价格式不正确（示例：68.50 或 ¥68.50）' };
  const fraction = m[2] || '';
  if (fraction.length > 2) return { ok: false, error: '期望单价最多保留两位小数' };
  const cents = Number(m[1]) * 100 + Number((fraction + '00').slice(0, 2));
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > DEMAND_LIMITS.priceMaxCents) {
    return { ok: false, error: '期望单价需大于 0 且不超过 1000000 元' };
  }
  return { ok: true, cents };
}

/** 把文本拆成「字段 → 值」：兼容全/半角冒号、`- ` / `1.` 列表前缀、md 标题/加粗/代码块围栏 */
function collectFields(text) {
  const fields = {};
  const lines = String(text === null || text === undefined ? '' : text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  for (const raw of lines) {
    let line = raw.trim();
    if (!line) continue;
    if (/^```/.test(line)) { line = line.replace(/^```[a-zA-Z0-9_-]*\s*/, '').replace(/```$/, '').trim(); if (!line) continue; }
    if (/^#{1,6}\s*/.test(line)) line = line.replace(/^#{1,6}\s*/, '');
    if (/^[-*+•·]\s+/.test(line)) line = line.replace(/^[-*+•·]\s+/, '');
    if (/^\d+[.)、]\s*/.test(line)) line = line.replace(/^\d+[.)、]\s*/, '');
    line = line.replace(/\*\*/g, '').replace(/`/g, '').trim();
    const m = /^([^:：]{1,20})[:：]\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = KEY_ALIASES[m[1].trim()] || '';
    if (!key) continue;
    const value = m[2].trim();
    if (value) fields[key] = value;
  }
  return fields;
}

/**
 * 解析 AI 需求文本
 * @returns {{ok:boolean,draft:{title:string,description:string,categoryName:string,qty:number|null,unit:string,priceCents:number|null,deadline:string,region:string},errors:string[],warnings:string[]}}
 */
export function parseDemandText(text) {
  const rawText = String(text === null || text === undefined ? '' : text);
  const errors = [];
  const warnings = [];
  const draft = { title: '', description: '', categoryName: '', qty: null, unit: '', priceCents: null, deadline: '', region: '' };
  if (!rawText.trim()) {
    errors.push('文本为空，请粘贴大模型生成的模板内容');
    return { ok: false, draft, errors, warnings };
  }
  const fields = collectFields(rawText);
  if (!Object.keys(fields).length) {
    errors.push('未识别到模板字段（需要「需求标题 / 数量 / 单位 / 期望单价」等「字段：值」行）');
    return { ok: false, draft, errors, warnings };
  }

  /* 需求标题：必填 2–40 字 */
  const title = trimText(fields.title);
  draft.title = title;
  if (!title) errors.push('缺少「需求标题」');
  else if (title.length < DEMAND_LIMITS.titleMin || title.length > DEMAND_LIMITS.titleMax) {
    errors.push('需求标题需 ' + DEMAND_LIMITS.titleMin + '–' + DEMAND_LIMITS.titleMax + ' 字（当前 ' + title.length + ' 字）');
  }

  /* 详细描述：选填，超长截断并警告 */
  let description = trimText(fields.description);
  if (description.length > DEMAND_LIMITS.descMax) {
    warnings.push('详细描述超出 ' + DEMAND_LIMITS.descMax + ' 字上限，已截断');
    description = description.slice(0, DEMAND_LIMITS.descMax);
  }
  draft.description = description;

  /* 分类：只回传名称（由页面按现有分类选项名匹配；未匹配给 warning 不填） */
  draft.categoryName = trimText(fields.categoryName);

  /* 数量：正整数 1–999999；可带单位后缀（如「50袋」「50 袋」） */
  let qtyUnitHint = '';
  const qtyRaw = trimText(fields.qty);
  if (!qtyRaw) errors.push('缺少「数量」');
  else {
    const qm = /^(\d[\d,]*)\s*(.*)$/.exec(qtyRaw);
    const suffix = qm ? trimText(qm[2]) : '';
    const suffixUnit = suffix ? normalizeUnit(suffix) : '';
    const qty = qm ? intOf(qm[1].replace(/,/g, '')) : NaN;
    if (!qm || !Number.isInteger(qty) || qty < 1 || qty > DEMAND_LIMITS.qtyMax || (suffix && !suffixUnit)) {
      errors.push('数量需为 1–' + DEMAND_LIMITS.qtyMax + ' 的整数（当前「' + qtyRaw + '」）');
    } else {
      draft.qty = qty;
      if (suffixUnit) qtyUnitHint = suffixUnit;
    }
  }

  /* 单位：必须在 DEMAND_UNITS；字段缺失时可用数量行里的单位后缀兜底 */
  const unitRaw = trimText(fields.unit) || qtyUnitHint;
  if (!unitRaw) errors.push('缺少「单位」（只能是：' + DEMAND_UNITS.join(' / ') + '）');
  else {
    const unit = normalizeUnit(unitRaw);
    if (!unit) errors.push('单位「' + unitRaw + '」不在允许范围（' + DEMAND_UNITS.join(' / ') + '）');
    else draft.unit = unit;
  }

  /* 期望单价：字符串精确转分 */
  if (!trimText(fields.price)) errors.push('缺少「期望单价」');
  else {
    const price = parsePriceToCents(fields.price);
    if (!price.ok) errors.push(price.error);
    else draft.priceCents = price.cents;
  }

  /* 交付日期：选填；填了必须 YYYY-MM-DD 且是真实存在的日期 */
  const deadlineRaw = trimText(fields.deadline);
  if (deadlineRaw) {
    const normalized = deadlineRaw.replace(/[./]/g, '-');
    const dm = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(normalized);
    let valid = false;
    let dateText = '';
    if (dm) {
      const y = Number(dm[1]);
      const mo = Number(dm[2]);
      const d = Number(dm[3]);
      const probe = new Date(Date.UTC(y, mo - 1, d));
      valid = probe.getUTCFullYear() === y && probe.getUTCMonth() === mo - 1 && probe.getUTCDate() === d;
      dateText = y + '-' + String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0');
    }
    if (!valid) errors.push('交付日期格式应为 YYYY-MM-DD（当前「' + deadlineRaw + '」）');
    else draft.deadline = dateText;
  }

  /* 交货地区：选填，≤20 字 */
  let region = trimText(fields.region);
  if (region.length > DEMAND_LIMITS.regionMax) {
    warnings.push('交货地区超出 ' + DEMAND_LIMITS.regionMax + ' 字上限，已截断');
    region = region.slice(0, DEMAND_LIMITS.regionMax);
  }
  draft.region = region;

  return { ok: errors.length === 0, draft, errors, warnings };
}

export default { parseDemandText, parsePriceToCents, normalizeUnit, DEMAND_PROMPT_TEMPLATE, DEMAND_TEXT_EXAMPLE };
