/**
 * 定期购 AI 文本解析器（纯函数；无 DOM / 网络 / storage）
 * 外部大模型按 PLAN_PROMPT_TEMPLATE 输出「字段：值」→ 解析为定期购计划草稿。
 * 口径：不设价格触发条件；预算（原期望单价）只做单次预算上限校验与展示，不触发下单。
 */
import { PLAN_LIMITS, PLAN_ACTION } from '../core/plan.js';
import { DEMAND_UNITS } from '../core/demand-constants.js';
import { normalizeUnit } from './demand-text-parse.js';

export const PLAN_PROMPT_TEMPLATE = [
  '你是定期购计划整理助手。请把我的采购想法整理成下面固定模板，只输出模板文本本身：不要解释、不要 Markdown 代码块、不要多余前后缀。',
  '重要：本计划只按周期采购，不设任何价格触发条件；「预算」只是单次采购的预算上限，用于金额校验与展示，不会因为价格变化自动下单。',
  '',
  '标题：（2–20 字，计划名称）',
  '描述：（选填，≤60 字）',
  '分类：（从以下名称里选一个：生鲜果蔬 / 米面粮油 / 零食乳饮 / 家清日用 / 数码家电 / 运动户外）',
  '单位：（只能是：件 / 箱 / 斤 / kg / 盒 / 袋）',
  '预算：（单位元，单次采购预算上限，最多两位小数，可写 ¥120.00 或 120 元）',
  '地区：（选填，≤20 字）',
  '采购周期：（每 N 天 / 每周几 / 每月几日，例如 每 14 天、每周三、每月 5 日）',
  '每次采购量：（1–99 的整数）',
  '首次采购日：（YYYY-MM-DD）',
  '持续次数或结束日：（选填；写「共 6 次」或「至 2027-12-31」；不写表示长期有效）',
  '执行方式：（自动下单 或 待确认）',
  '',
  '我的采购想法：',
].join('\n');

export const PLAN_TEXT_EXAMPLE = [
  '标题：五常大米 稻花香2号 每月购',
  '描述：真空包装 当季新米',
  '分类：米面粮油',
  '单位：袋',
  '预算：¥120.00',
  '地区：上海市',
  '采购周期：每月 5 日',
  '每次采购量：2',
  '首次采购日：2027-01-05',
  '持续次数或结束日：共 6 次',
  '执行方式：待确认',
].join('\n');

const KEY_ALIASES = {
  标题: 'title', 计划名称: 'title', 需求标题: 'title', 名称: 'title',
  描述: 'description', 详细描述: 'description', 备注: 'description',
  分类: 'categoryName', 类别: 'categoryName',
  单位: 'unit', 计量单位: 'unit',
  预算: 'budget', 期望单价: 'budget', 单价: 'budget', 价格: 'budget', 预算单价: 'budget', 单次预算: 'budget',
  地区: 'region', 交货地区: 'region', 期望地区: 'region',
  采购周期: 'cycle', 周期: 'cycle', 采购频率: 'cycle',
  每次采购量: 'qty', 采购数量: 'qty', 每次量: 'qty', 数量: 'qty',
  首次采购日: 'firstDate', 首次采购日期: 'firstDate', 首次执行日: 'firstDate', 交付日期: 'firstDate', 期望交付日期: 'firstDate', 首次日: 'firstDate',
  持续次数或结束日: 'duration', 持续次数: 'duration', 结束日: 'duration', 持续时间: 'duration', 持续期: 'duration',
  执行方式: 'action', 触发后动作: 'action', 动作: 'action',
};

const trimText = (v) => String(v === null || v === undefined ? '' : v).trim();
const WEEKDAY_MAP = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };

/** 预算字符串 → 整数分（字符串精确转换，不做浮点乘法）；支持 ¥/￥/元/千分位 */
export function parseBudgetCents(raw) {
  const source = trimText(raw);
  if (!source) return { ok: false, error: '缺少「预算」' };
  const compact = source.replace(/,/g, '').replace(/\s+/g, '');
  const m = /^(?:[¥￥])?(\d+)(?:\.(\d+))?(?:元)?$/.exec(compact);
  if (!m) return { ok: false, error: '预算格式不正确（示例：120.00 或 ¥120.00）' };
  const fraction = m[2] || '';
  if (fraction.length > 2) return { ok: false, error: '预算最多保留两位小数' };
  const cents = Number(m[1]) * 100 + Number((fraction + '00').slice(0, 2));
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > PLAN_LIMITS.BUDGET_MAX_CENTS) {
    return { ok: false, error: '预算需大于 0 且不超过 ' + Math.round(PLAN_LIMITS.BUDGET_MAX_CENTS / 100) + ' 元' };
  }
  return { ok: true, cents };
}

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
    const m = /^([^:：]{1,24})[:：]\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = KEY_ALIASES[m[1].trim()] || '';
    if (!key) continue;
    const value = m[2].trim();
    if (value) fields[key] = value;
  }
  return fields;
}

/** 解析日期 YYYY-MM-DD（兼容 / 与 . 分隔、单位数月日）；返回 {ok,date,y,m,d} */
export function parsePlanDate(raw) {
  const source = trimText(raw).replace(/[./]/g, '-');
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(source);
  if (!m) return { ok: false };
  const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3]);
  const probe = new Date(Date.UTC(y, mo - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) return { ok: false };
  return { ok: true, date: y + '-' + String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0'), y, mo, d };
}
function dateWeekday(parsed) { return new Date(Date.UTC(parsed.y, parsed.mo - 1, parsed.d)).getUTCDay() || 7; }

/** 解析采购周期：每 N 天 / 每周几 / 每月几日 */
export function parseCycle(raw) {
  const text = trimText(raw).replace(/\s+/g, '');
  if (!text) return { ok: false, error: '缺少「采购周期」' };
  const day = /^(?:每|每隔|每过)(\d+)天$/.exec(text);
  if (day) {
    const n = Number(day[1]);
    if (!Number.isInteger(n) || n < 1 || n > 365) return { ok: false, error: '采购周期「每 N 天」的 N 需为 1–365 的整数' };
    return { ok: true, cycle: { kind: 'interval', everyDays: n, weekday: null, monthDay: null, label: '每 ' + n + ' 天' } };
  }
  if (text === '每天') return { ok: true, cycle: { kind: 'interval', everyDays: 1, weekday: null, monthDay: null, label: '每天' } };
  const weekly = /^每(?:周|星期)([一二三四五六日天])$/.exec(text);
  if (weekly) { const wd = WEEKDAY_MAP[weekly[1]]; return { ok: true, cycle: { kind: 'weekly', everyDays: null, weekday: wd, monthDay: null, label: '每周' + weekly[1] } }; }
  if (/^每(?:周|星期)$/.test(text)) return { ok: true, cycle: { kind: 'weekly', everyDays: null, weekday: null, monthDay: null, label: '每周（按首次采购日的星期）' } };
  const monthly = /^每月(?:第)?(\d{1,2})[日号]$/.exec(text);
  if (monthly) {
    const n = Number(monthly[1]);
    if (!Number.isInteger(n) || n < 1 || n > 28) return { ok: false, error: '采购周期「每月几日」需为 1–28 号' };
    return { ok: true, cycle: { kind: 'monthly', everyDays: null, weekday: null, monthDay: n, label: '每月 ' + n + ' 日' } };
  }
  if (/^每月$/.test(text)) return { ok: true, cycle: { kind: 'monthly', everyDays: null, weekday: null, monthDay: null, label: '每月（按首次采购日的日期）' } };
  return { ok: false, error: '采购周期格式应为：每 N 天 / 每周几 / 每月几日（当前「' + trimText(raw) + '」）' };
}

/**
 * 解析 AI 定期购文本
 * @returns {{ok:boolean,draft:{title:string,description:string,categoryName:string,unit:string,qty:number|null,budgetCents:number|null,region:string,cycle:object|null,firstDate:string,duration:{maxRuns:number|null,endDate:string,text:string},action:string},errors:string[],warnings:string[]}}
 */
export function parsePlanText(text) {
  const rawText = String(text === null || text === undefined ? '' : text);
  const errors = [];
  const warnings = [];
  const draft = {
    title: '', description: '', categoryName: '', unit: '', qty: null, budgetCents: null, region: '',
    cycle: null, firstDate: '', duration: { maxRuns: null, endDate: '', text: '长期有效' }, action: '',
  };
  if (!rawText.trim()) { errors.push('文本为空，请粘贴大模型生成的定期购模板内容'); return { ok: false, draft, errors, warnings }; }
  const fields = collectFields(rawText);
  if (!Object.keys(fields).length) { errors.push('未识别到模板字段（需要「标题 / 分类 / 预算 / 采购周期 / 每次采购量 / 执行方式」等「字段：值」行）'); return { ok: false, draft, errors, warnings }; }

  /* 标题：计划名称 2–20 字（沿用 PLAN_LIMITS.NAME_*） */
  const title = trimText(fields.title);
  draft.title = title;
  if (!title) errors.push('缺少「标题」');
  else if (title.length < PLAN_LIMITS.NAME_MIN || title.length > PLAN_LIMITS.NAME_MAX) errors.push('标题需 ' + PLAN_LIMITS.NAME_MIN + '–' + PLAN_LIMITS.NAME_MAX + ' 字（定期购计划名称上限；当前 ' + title.length + ' 字）');

  /* 描述：选填 ≤60 字，超长截断 */
  let description = trimText(fields.description);
  if (description.length > PLAN_LIMITS.NOTE_MAX) { warnings.push('描述超出 ' + PLAN_LIMITS.NOTE_MAX + ' 字上限，已截断'); description = description.slice(0, PLAN_LIMITS.NOTE_MAX); }
  draft.description = description;

  /* 分类：必填（名称由页面按现有分类匹配；未匹配 → 页面走未匹配分支） */
  draft.categoryName = trimText(fields.categoryName);
  if (!draft.categoryName) errors.push('缺少「分类」');

  /* 每次采购量：1–99（沿用 PLAN_LIMITS.QTY_MIN/QTY_MAX），可带单位后缀 */
  let qtyUnitHint = '';
  const qtyRaw = trimText(fields.qty);
  if (!qtyRaw) errors.push('缺少「每次采购量」');
  else {
    const qm = /^(\d+)\s*(.*)$/.exec(qtyRaw.replace(/,/g, ''));
    const suffix = qm ? trimText(qm[2]) : '';
    const suffixUnit = suffix ? normalizeUnit(suffix) : '';
    const qty = qm ? Number(qm[1]) : NaN;
    if (!qm || !Number.isInteger(qty) || qty < PLAN_LIMITS.QTY_MIN || qty > PLAN_LIMITS.QTY_MAX || (suffix && !suffixUnit)) {
      errors.push('每次采购量需为 ' + PLAN_LIMITS.QTY_MIN + '–' + PLAN_LIMITS.QTY_MAX + ' 的整数（当前「' + qtyRaw + '」）');
    } else {
      draft.qty = qty;
      if (suffixUnit) qtyUnitHint = suffixUnit;
    }
  }

  /* 单位：必须在 DEMAND_UNITS（件/箱/斤/kg/盒/袋）；可用采购量后缀兜底 */
  const unitRaw = trimText(fields.unit) || qtyUnitHint;
  if (!unitRaw) errors.push('缺少「单位」（只能是：' + DEMAND_UNITS.join(' / ') + '）');
  else {
    const unit = normalizeUnit(unitRaw);
    if (!unit) errors.push('单位「' + unitRaw + '」不在允许范围（' + DEMAND_UNITS.join(' / ') + '）');
    else draft.unit = unit;
  }

  /* 预算（原期望单价）：必填，字符串精确转分，仅校验/展示，不触发下单 */
  if (!trimText(fields.budget)) errors.push('缺少「预算」');
  else {
    const budget = parseBudgetCents(fields.budget);
    if (!budget.ok) errors.push(budget.error);
    else draft.budgetCents = budget.cents;
  }

  /* 地区：选填 ≤20 */
  let region = trimText(fields.region);
  if (region.length > 20) { warnings.push('地区超出 20 字上限，已截断'); region = region.slice(0, 20); }
  draft.region = region;

  /* 首次采购日（原交付日期）：选填；填了必须是真实日期 */
  let firstParsed = null;
  const firstRaw = trimText(fields.firstDate);
  if (firstRaw) {
    const fp = parsePlanDate(firstRaw);
    if (!fp.ok) errors.push('首次采购日格式应为 YYYY-MM-DD（当前「' + firstRaw + '」）');
    else { draft.firstDate = fp.date; firstParsed = fp; }
  } else {
    warnings.push('未填「首次采购日」，将按采购周期规则计算首次执行时间');
  }

  /* 采购周期 */
  const cycleResult = parseCycle(fields.cycle);
  if (!cycleResult.ok) errors.push(cycleResult.error);
  else {
    const cycle = { ...cycleResult.cycle };
    if (cycle.kind === 'weekly' && cycle.weekday === null) {
      if (!firstParsed) errors.push('采购周期为「每周」时请写明每周几，或填写首次采购日');
      else { cycle.weekday = dateWeekday(firstParsed); cycle.label = '每周' + ['', '一', '二', '三', '四', '五', '六', '日'][cycle.weekday]; }
    }
    if (cycle.kind === 'monthly' && cycle.monthDay === null) {
      if (!firstParsed) errors.push('采购周期为「每月」时请写明每月几日，或填写首次采购日');
      else if (firstParsed.d > 28) errors.push('每月采购日需为 1–28 号（首次采购日的日期为 ' + firstParsed.d + ' 号）');
      else { cycle.monthDay = firstParsed.d; cycle.label = '每月 ' + cycle.monthDay + ' 日'; }
    }
    if (firstParsed && cycle.kind === 'weekly' && cycle.weekday !== dateWeekday(firstParsed)) {
      warnings.push('首次采购日不是' + cycle.label + '：首期将在首次采购日 09:00 首次执行，之后按「' + cycle.label + '」周期执行');
    }
    if (firstParsed && cycle.kind === 'monthly' && cycle.monthDay !== firstParsed.d) {
      warnings.push('首次采购日不是每月 ' + cycle.monthDay + ' 日：首期将在首次采购日 09:00 首次执行，之后按「每月 ' + cycle.monthDay + ' 日」周期执行');
    }
    if (cycle.kind === 'interval') {
      warnings.push(firstParsed
        ? '「每 ' + cycle.everyDays + ' 天」自首次采购日 09:00 起算：首日前不触发，首次日当天 09:00 首次执行，之后每 ' + cycle.everyDays + ' 天一次'
        : '「每 ' + cycle.everyDays + ' 天」未填首次采购日：保存后立即到期起算，之后每 ' + cycle.everyDays + ' 天一次');
    }
    draft.cycle = cycle;
  }

  /* 持续次数 / 结束日：选填；随计划落库并生效（达到次数或结束日 23:59 后自动完成，不再生成下一笔） */
  const durationRaw = trimText(fields.duration);
  if (durationRaw) {
    const runs = /(?:共|持续)?\s*(\d+)\s*次/.exec(durationRaw);
    const toDate = /(?:至|到|结束日[:：]?)\s*(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})/.exec(durationRaw);
    if (runs) {
      const n = Number(runs[1]);
      if (!Number.isInteger(n) || n < 1 || n > 120) errors.push('持续次数需为 1–120 的整数（当前「' + durationRaw + '」）');
      else draft.duration.maxRuns = n;
    }
    if (toDate) {
      const ep = parsePlanDate(toDate[1]);
      if (!ep.ok) errors.push('结束日格式应为 YYYY-MM-DD（当前「' + toDate[1] + '」）');
      else if (firstParsed && ep.date < draft.firstDate) errors.push('结束日不能早于首次采购日（' + draft.firstDate + '）');
      else draft.duration.endDate = ep.date;
    }
    if (!runs && !toDate && !/^(长期|长期有效|不限|持续)$/.test(durationRaw)) {
      errors.push('持续次数或结束日格式应为「共 N 次」「至 YYYY-MM-DD」或「长期」（当前「' + durationRaw + '」）');
    }
    const parts = [];
    if (draft.duration.maxRuns) parts.push('共 ' + draft.duration.maxRuns + ' 次');
    if (draft.duration.endDate) parts.push('至 ' + draft.duration.endDate);
    if (parts.length) draft.duration.text = parts.join(' / ');
    if (parts.length) warnings.push('持续次数/结束日将随计划生效：达到持续次数或到结束日 23:59 后计划自动完成（done），不再生成下一笔');
  }

  /* 执行方式：沿用现有 auto（自动下单）/ confirm（待确认）；只按周期触发，无价格条件 */
  const actionRaw = trimText(fields.action).toLowerCase();
  if (!actionRaw) errors.push('缺少「执行方式」（自动下单 / 待确认）');
  else if (/auto|自动/.test(actionRaw)) draft.action = PLAN_ACTION.auto;
  else if (/confirm|待确认|人工确认|确认/.test(actionRaw)) draft.action = PLAN_ACTION.confirm;
  else errors.push('执行方式应为「自动下单」或「待确认」（当前「' + trimText(fields.action) + '」）');

  return { ok: errors.length === 0, draft, errors, warnings };
}

export default { parsePlanText, parseBudgetCents, parseCycle, parsePlanDate, PLAN_PROMPT_TEMPLATE, PLAN_TEXT_EXAMPLE };
