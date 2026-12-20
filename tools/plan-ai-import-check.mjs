#!/usr/bin/env node
/**
 * 定期购 AI 文字一键粘贴 · 自检（node tools/plan-ai-import-check.mjs）· ≥30 断言
 * 覆盖：提示词/示例、预算精确转分、周期/日期/持续/执行方式、错误与警告、未匹配分支（公开悬赏 / 待发布草稿 CRUD+发布）、
 *       planApi.savePlan 真跑（无价格触发条件）、页面静态（可编辑预览/不自动提交/无网络）。
 */
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSrc = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
function createFakeStorage() { const map = new Map(); return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k), clear: () => map.clear(), key: (i) => Array.from(map.keys())[i] ?? null, get length() { return map.size; } }; }
globalThis.localStorage = createFakeStorage();
globalThis.sessionStorage = createFakeStorage();

const mockMod = await import('../src/js/api/mock-api.js');
const api = mockMod.default; mockMod.setNetworkDelay(0, 1);
const parser = await import('../src/js/utils/plan-text-parse.js');
const planApi = (await import('../src/js/api/plan-api.js')).default;
const bountyApi = (await import('../src/js/api/bounty-api.js')).default;
const draftsApi = (await import('../src/js/api/demand-drafts-api.js')).default;
const { PLAN_PROMPT_TEMPLATE, PLAN_TEXT_EXAMPLE, parsePlanText, parseBudgetCents, parseCycle, parsePlanDate } = parser;

let passed = 0; const failures = [];
const check = (name, cond, detail = '') => { if (cond) { passed += 1; return; } failures.push(name + (detail ? ' — ' + detail : '')); console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); };
const eq = (name, actual, expected) => check(name, JSON.stringify(actual) === JSON.stringify(expected), 'got ' + JSON.stringify(actual) + ', want ' + JSON.stringify(expected));
async function freshEnv(phone = '13800138000') { localStorage.clear(); sessionStorage.clear(); mockMod.setNetworkDelay(0, 1); const seed = api.bootstrap(); const r = await api.loginByPassword({ phone, password: 'Sxg12345', remember: true }); return { seed, r }; }
function planDraftFromParsed(d, product, specId) {
  const maxRuns = d.duration && d.duration.maxRuns ? '共 ' + d.duration.maxRuns + ' 次' : '';
  const endDate = d.duration && d.duration.endDate ? '至 ' + d.duration.endDate : '';
  const note = [d.description, [maxRuns, endDate].filter(Boolean).join(' / ') ? '持续：' + [maxRuns, endDate].filter(Boolean).join(' / ') : ''].filter(Boolean).join(' · ').slice(0, 60);
  return {
    name: d.title, note, productId: product.id, specId,
    qty: d.qty,
    schedule: { kind: d.cycle.kind, weekday: d.cycle.weekday || 1, monthDay: d.cycle.monthDay || 1, everyDays: d.cycle.everyDays || 7, offsetDays: 0, hour: 9, leadDays: 0 },
    conditions: { mode: 'all', items: [] }, action: d.action,
    guards: { budgetCents: d.budgetCents, autoMaxCents: d.budgetCents },
    budgetCents: d.budgetCents, firstDate: d.firstDate || null,
    durationMode: d.duration && d.duration.maxRuns ? 'count' : (d.duration && d.duration.endDate ? 'endDate' : 'forever'),
    repeatCount: d.duration && d.duration.maxRuns ? d.duration.maxRuns : null,
    endDate: d.duration && d.duration.endDate ? d.duration.endDate : null,
  };
}

console.log('\n[1] 提示词 / 示例（只按周期、无价格触发，预算仅校验/展示）');
for (const field of ['标题：', '描述：', '分类：', '单位：', '预算：', '地区：', '采购周期：', '每次采购量：', '首次采购日：', '持续次数或结束日：', '执行方式：']) {
  check('模板含字段「' + field + '」', PLAN_PROMPT_TEMPLATE.indexOf(field) >= 0);
}
check('提示词明示：不设价格触发条件、只按周期采购', PLAN_PROMPT_TEMPLATE.indexOf('不设任何价格触发条件') >= 0 && PLAN_PROMPT_TEMPLATE.indexOf('只按周期采购') >= 0 && PLAN_PROMPT_TEMPLATE.indexOf('不会因为价格变化自动下单') >= 0);
check('提示词不含「期望单价」旧字段（统一称预算）', PLAN_PROMPT_TEMPLATE.indexOf('期望单价') < 0);
check('提示词含周期三类示例（每 N 天 / 每周几 / 每月几日）', ['每 N 天', '每周几', '每月几日'].every((k) => PLAN_PROMPT_TEMPLATE.indexOf(k) >= 0));
check('提示词要求只输出模板、不要代码块', PLAN_PROMPT_TEMPLATE.indexOf('只输出模板') >= 0 && PLAN_PROMPT_TEMPLATE.indexOf('不要 Markdown 代码块') >= 0);
const sample = parsePlanText(PLAN_TEXT_EXAMPLE);
eq('示例解析 ok 且无错误', [sample.ok, sample.errors], [true, []]);
eq('示例字段（标题/预算/数量/单位/执行方式）', [sample.draft.title, sample.draft.budgetCents, sample.draft.qty, sample.draft.unit, sample.draft.action, sample.draft.categoryName], ['五常大米 稻花香2号 每月购', 12000, 2, '袋', 'confirm', '米面粮油']);
eq('示例周期：每月 5 日 → monthly monthDay=5', [sample.draft.cycle.kind, sample.draft.cycle.monthDay, sample.draft.cycle.label], ['monthly', 5, '每月 5 日']);
eq('示例首次采购日 + 持续次数', [sample.draft.firstDate, sample.draft.duration.maxRuns, sample.draft.duration.text], ['2027-01-05', 6, '共 6 次']);
check('持续次数/结束日给出「自动完成 done、不再生成下一笔」提示（F15 已生效，不再仅记录）', sample.warnings.some((w) => w.indexOf('自动完成') >= 0 && w.indexOf('不再生成下一笔') >= 0) && !sample.warnings.some((w) => w.indexOf('仅记录') >= 0 || w.indexOf('暂无自动到期停止') >= 0));

console.log('\n[2] 预算（期望单价→预算）字符串精确转分');
for (const [text, cents] of [['¥120.00', 12000], ['120', 12000], ['68.5', 6850], ['19.99', 1999], ['0.01', 1], ['1,280.00', 128000], ['999999', 99999900], ['￥6.80元', 680]]) {
  const r = parseBudgetCents(text); eq('预算「' + text + '」→ ' + cents + ' 分', [r.ok, r.cents], [true, cents]);
}
for (const bad of ['6.805', 'abc', '0', '0.00', '1000000', '-5', '']) {
  check('非法预算「' + bad + '」被拒', parseBudgetCents(bad).ok === false, JSON.stringify(parseBudgetCents(bad)));
}

console.log('\n[3] 采购周期解析（每 N 天 / 每周几 / 每月几日）');
eq('每 14 天 → interval 14', (() => { const r = parseCycle('每 14 天'); return [r.ok, r.cycle.kind, r.cycle.everyDays]; })(), [true, 'interval', 14]);
eq('每天 → interval 1', (() => { const r = parseCycle('每天'); return [r.ok, r.cycle.kind, r.cycle.everyDays]; })(), [true, 'interval', 1]);
eq('每周三 → weekly 3', (() => { const r = parseCycle('每周三'); return [r.ok, r.cycle.kind, r.cycle.weekday]; })(), [true, 'weekly', 3]);
eq('每周日 → weekly 7', (() => { const r = parseCycle('每周日'); return [r.ok, r.cycle.weekday]; })(), [true, 7]);
eq('每月 5 日 → monthly 5', (() => { const r = parseCycle('每月 5 日'); return [r.ok, r.cycle.kind, r.cycle.monthDay]; })(), [true, 'monthly', 5]);
eq('每月28号 → monthly 28', (() => { const r = parseCycle('每月28号'); return [r.ok, r.cycle.monthDay]; })(), [true, 28]);
check('每月30日超出 1–28 → 拒绝', parseCycle('每月30日').ok === false);
check('未知周期「每隔几天」→ 拒绝并提示格式', parseCycle('每隔几天').ok === false && parseCycle('每隔几天').error.indexOf('每 N 天') >= 0);
eq('日期归一 2027/1/5 → 2027-01-05', (() => { const r = parsePlanDate('2027/1/5'); return [r.ok, r.date]; })(), [true, '2027-01-05']);
check('日期 2027-02-30 非法', parsePlanDate('2027-02-30').ok === false);

console.log('\n[4] 全字段示例变体 / 错误 / 警告');
const L = (lines) => lines.join('\n');
const base = ['标题：五常大米 稻花香2号 每月购', '分类：米面粮油', '单位：袋', '预算：120', '采购周期：每月 5 日', '每次采购量：2', '首次采购日：2027-01-05', '执行方式：待确认'];
const v = parsePlanText(L(base));
eq('精简必填（无描述/地区/持续）→ ok，长期有效', [v.ok, v.draft.duration.text, v.draft.duration.maxRuns], [true, '长期有效', null]);
const alt = parsePlanText(L(['```text', '# 定期购计划', '- **标题**：每日坚果 计划购', '- 描述：' + '香'.repeat(70), '- 分类：零食乳饮', '- 单位：盒', '- 预算：￥99.9 元', '- 地区：' + '省'.repeat(25), '- 采购周期：每 14 天', '- 每次采购量：3盒', '- 首次采购日：2027/2/1', '- 持续次数或结束日：至 2027-12-31', '- 执行方式：自动下单', '```']));
check('md 标题/列表/加粗/代码块/￥元/斜杠日期/自动下单 混合解析 ok', alt.ok === true && alt.errors.length === 0, JSON.stringify(alt.errors));
eq('混合：预算 9990 分、数量 3、单位盒、周期每14天、执行 auto', [alt.draft.budgetCents, alt.draft.qty, alt.draft.unit, alt.draft.cycle.everyDays, alt.draft.action], [9990, 3, '盒', 14, 'auto']);
eq('混合：首次日归一 + 结束日', [alt.draft.firstDate, alt.draft.duration.endDate, alt.draft.duration.text], ['2027-02-01', '2027-12-31', '至 2027-12-31']);
check('描述/地区超长截断 + 警告；interval + 首次日提示「自首次采购日 09:00 起算、首日前不触发」（F15 已生效）', alt.draft.description.length === 60 && alt.draft.region.length === 20 && alt.warnings.some((w) => w.indexOf('描述超出') >= 0) && alt.warnings.some((w) => w.indexOf('地区超出') >= 0) && alt.warnings.some((w) => w.indexOf('自首次采购日 09:00 起算') >= 0 && w.indexOf('首日前不触发') >= 0) && !alt.warnings.some((w) => w.indexOf('仅作记录参考') >= 0));
const w1 = parsePlanText(L(['标题：大米 每周购', '分类：米面粮油', '单位：斤', '预算：50', '采购周期：每周', '每次采购量：5', '首次采购日：2027-01-06', '执行方式：自动下单']));
check('「每周」未写周几 → 从首次采购日（2027-01-06 周三）推导 weekday=3 并提示', w1.ok === true && w1.draft.cycle.weekday === 3 && w1.draft.cycle.label === '每周三', JSON.stringify(w1.errors));
const w2 = parsePlanText(L(['标题：大米 每周购', '分类：米面粮油', '单位：斤', '预算：50', '采购周期：每周', '每次采购量：5', '执行方式：自动下单']));
check('「每周」既无周几又无首次采购日 → errors', w2.ok === false && w2.errors.some((e) => e.indexOf('每周几') >= 0));
const w3 = parsePlanText(L(['标题：大米 每月购', '分类：米面粮油', '单位：斤', '预算：50', '采购周期：每月', '每次采购量：5', '首次采购日：2027-01-31', '执行方式：待确认']));
check('「每月」由首次采购日推导但 31 号超出 1–28 → errors', w3.ok === false && w3.errors.some((e) => e.indexOf('1–28') >= 0));
check('缺标题 → errors', parsePlanText(L(['分类：米面粮油', '单位：袋', '预算：10', '采购周期：每 7 天', '每次采购量：1', '执行方式：待确认'])).errors.some((e) => e.indexOf('缺少「标题」') >= 0));
check('标题 1 字 → errors；21 字 → errors（计划名称 2–20）', parsePlanText(L(['标题：米', ...base.slice(1)])).ok === false && parsePlanText(L(['标题：' + '米'.repeat(21), ...base.slice(1)])).ok === false);
check('每次采购量 100（>99）→ errors', parsePlanText(L(['每次采购量：100', ...base.filter((x) => !x.startsWith('每次采购量'))])).errors.some((e) => e.indexOf('每次采购量需为 1–99') >= 0));
check('每次采购量 abc → errors', parsePlanText(L(['每次采购量：abc', ...base.filter((x) => !x.startsWith('每次采购量'))])).ok === false);
const u1 = parsePlanText(L(['单位：个', ...base.filter((x) => !x.startsWith('单位'))]));
check('未知单位「个」→ errors 提示允许范围', u1.ok === false && u1.errors.some((e) => e.indexOf('单位「个」不在允许范围') >= 0));
eq('数量自带单位「3盒」可在单位缺失时兜底', (() => { const r = parsePlanText(L(['每次采购量：3盒', ...base.filter((x) => !x.startsWith('单位') && !x.startsWith('每次采购量'))])); return [r.ok, r.draft.unit, r.draft.qty]; })(), [true, '盒', 3]);
check('首次采购日非法 2027-02-30 → errors', parsePlanText(L(['首次采购日：2027-02-30', ...base.filter((x) => !x.startsWith('首次采购日'))])).errors.some((e) => e.indexOf('首次采购日格式') >= 0));
check('首次采购日缺失 → 仅警告（不硬错）', (() => { const r = parsePlanText(L(base.filter((x) => !x.startsWith('首次采购日')))); return r.ok === true && r.warnings.some((w) => w.indexOf('未填「首次采购日」') >= 0); })());
check('结束日早于首次采购日 → errors', parsePlanText(L([...base, '持续次数或结束日：至 2026-12-31'])).errors.some((e) => e.indexOf('结束日不能早于首次采购日') >= 0));
check('持续次数 0 次 → errors；121 次 → errors', parsePlanText(L([...base, '持续次数或结束日：共 0 次'])).ok === false && parsePlanText(L([...base, '持续次数或结束日：共 121 次'])).ok === false);
check('持续内容无法识别 → errors', parsePlanText(L([...base, '持续次数或结束日：随便'])).errors.some((e) => e.indexOf('持续次数或结束日格式') >= 0));
check('执行方式未知 → errors；缺执行方式 → errors', parsePlanText(L(['执行方式：随便', ...base.filter((x) => !x.startsWith('执行方式'))])).ok === false && parsePlanText(L(base.filter((x) => !x.startsWith('执行方式')))).errors.some((e) => e.indexOf('缺少「执行方式」') >= 0));
check('预算缺失 → errors；空白文本 → 文本为空', parsePlanText(L(base.filter((x) => !x.startsWith('预算')))).errors.some((e) => e.indexOf('缺少「预算」') >= 0) && parsePlanText('   ').errors[0].indexOf('文本为空') >= 0);
check('无模板字段 → 未识别到模板字段', parsePlanText('我想每个月买点大米').errors.some((e) => e.indexOf('未识别到模板字段') >= 0));

console.log('\n[5] planApi.savePlan 真跑（解析 → 计划；无价格触发条件）');
const env = await freshEnv('13800138000');
check('种子化 + 买家登录', env.seed.seeded === true && env.r.ok === true);
const prodRes = await api.getProducts({});
const products = prodRes.ok ? prodRes.data.list : [];
const rice = products.find((p) => p.id === 'p-1004');
const nuts = products.find((p) => p.id === 'p-1008');
check('种子商品可用于匹配（五常大米 p-1004、每日坚果 p-1008）', Boolean(rice) && Boolean(nuts));
const d1 = planDraftFromParsed(sample.draft, rice, 's-5kg');
const saved = await planApi.savePlan(d1);
check('示例解析结果保存为真实定期购计划（planApi.savePlan）', saved.ok === true && /^PL\d{12}$/.test(saved.data.plan.id), JSON.stringify(saved.error));
const planId = saved.ok ? saved.data.plan.id : '';
const overview = await planApi.getOverview();
const planRow = overview.ok ? overview.data.plans.find((p) => p.id === planId) : null;
check('计划列表可见刚生成的计划（名称/进行中/商品）', Boolean(planRow) && planRow.name === '五常大米 稻花香2号 每月购' && planRow.status === 'active');
const rawGet = await planApi.getPlan(planId);
const rawPlan = rawGet.ok ? rawGet.data.raw : null;
check('只按周期：conditions.items 为空（无任何价格触发条件）', rawPlan && Array.isArray(rawPlan.conditions.items) && rawPlan.conditions.items.length === 0, JSON.stringify(rawPlan && rawPlan.conditions));
check('预算 → guards.budgetCents/autoMaxCents 均为 12000 分（只做金额上限校验/展示）', rawPlan && rawPlan.guards.budgetCents === 12000 && rawPlan.guards.autoMaxCents === 12000);
check('计划字段：每月 5 日、每次 2 袋、待确认、规格 s-5kg、备注含持续共 6 次', rawPlan && rawPlan.schedule.kind === 'monthly' && rawPlan.schedule.monthDay === 5 && rawPlan.qty === 2 && rawPlan.action === 'confirm' && rawPlan.specId === 's-5kg' && rawPlan.note.indexOf('共 6 次') >= 0, JSON.stringify(rawPlan && { s: rawPlan.schedule, qty: rawPlan.qty, action: rawPlan.action, note: rawPlan.note }));
check('F15：AI 导入计划落库首次采购日/持续次数（firstDate=2027-01-05、repeatCount=6、durationMode=count）；nextRunAt=首次采购日 09:00（不立即到期）', rawPlan && rawPlan.firstDate === '2027-01-05' && rawPlan.repeatCount === 6 && rawPlan.durationMode === 'count' && rawPlan.nextRunAt === new Date(2027, 0, 5, 9, 0, 0, 0).getTime(), JSON.stringify(rawPlan && { firstDate: rawPlan.firstDate, repeatCount: rawPlan.repeatCount, durationMode: rawPlan.durationMode, nextRunAt: rawPlan.nextRunAt }));
const d2 = parsePlanText(L(['标题：每日坚果 自动囤货', '分类：零食乳饮', '单位：盒', '预算：¥99.90', '采购周期：每 14 天', '每次采购量：3盒', '首次采购日：2027-02-01', '执行方式：自动下单']));
const saved2 = await planApi.savePlan(planDraftFromParsed(d2.draft, nuts, 's-30'));
const raw2 = saved2.ok ? (await planApi.getPlan(saved2.data.plan.id)).data.raw : null;
check('自动下单计划可保存：action=auto、每 14 天、无价格条件、预算 9990 分', saved2.ok === true && raw2.action === 'auto' && raw2.schedule.kind === 'interval' && raw2.schedule.everyDays === 14 && raw2.conditions.items.length === 0 && raw2.guards.budgetCents === 9990, JSON.stringify(saved2.error || raw2 && raw2.schedule));
check('F15：未填持续次数（长期有效）的 AI 计划 firstDate/repeatCount/durationMode 正确落库；nextRunAt=首次日 09:00', raw2 && raw2.firstDate === '2027-02-01' && raw2.repeatCount === null && raw2.endDate === null && raw2.durationMode === 'forever' && raw2.nextRunAt === new Date(2027, 1, 1, 9, 0, 0, 0).getTime(), JSON.stringify(raw2 && { firstDate: raw2.firstDate, repeatCount: raw2.repeatCount, mode: raw2.durationMode, next: raw2.nextRunAt }));
const badFirst = await planApi.savePlan({ ...d1, name: '首次日非法', firstDate: '2027-02-30' });
const badFirstPast = await planApi.savePlan({ ...d1, name: '首次日过去', firstDate: '2020-01-01' });
const badCount = await planApi.savePlan({ ...d1, name: '次数非法', repeatCount: 0 });
const badEnd = await planApi.savePlan({ ...d1, name: '结束日早于首日', endDate: '2026-12-31' });
check('F15 校验：首次日非法 / 早于计划时钟今天 / repeatCount=0 / 结束日早于首次日 → savePlan 均拒绝 INVALID_PLAN', [badFirst, badFirstPast, badCount, badEnd].every((r) => r.ok === false && r.error.code === 'INVALID_PLAN'), JSON.stringify([badFirst, badFirstPast, badCount, badEnd].map((r) => r.ok ? 'ok' : r.error.message)));
const badPlan = await planApi.savePlan({ ...d1, name: '米', guards: { budgetCents: 12000, autoMaxCents: 12000 } });
check('预览被改坏（标题 1 字）→ savePlan 校验拒绝，不写库', badPlan.ok === false && badPlan.error.code === 'INVALID_PLAN');

console.log('\n[6] 未匹配商品分支：公开悬赏 OR 待发布草稿（sxg:demand-drafts）');
const unmatched = parsePlanText(L(['标题：云南野生菌礼盒 当季鲜采', '描述：松茸 牛肝菌 礼盒装', '分类：生鲜果蔬', '单位：盒', '预算：¥198.00', '地区：昆明市', '采购周期：每 30 天', '每次采购量：1', '首次采购日：2027-01-10', '执行方式：待确认']));
check('未匹配示例解析 ok（生鲜果蔬/盒，标题不含任何种子商品关键词）', unmatched.ok === true && unmatched.draft.categoryName === '生鲜果蔬' && unmatched.draft.title === '云南野生菌礼盒 当季鲜采');
const plansBefore = (await planApi.getOverview()).data.plans.length;
const demandFromUnmatched = { title: unmatched.draft.title, description: unmatched.draft.description, categoryId: 'cat-fresh', targetQty: unmatched.draft.qty, targetUnit: unmatched.draft.unit, targetPriceCents: unmatched.draft.budgetCents, region: unmatched.draft.region, deliveryDeadline: new Date(unmatched.draft.firstDate + 'T23:59:59').getTime() };
const pub1 = await bountyApi.publishBounty(demandFromUnmatched);
check('分支①：确认生成公开采购需求 → bountyApi.publishBounty 成功（悬赏 DM…）', pub1.ok === true && /^DM/.test(pub1.data.demand.id) && pub1.data.demand.title === '云南野生菌礼盒 当季鲜采' && pub1.data.demand.targetPriceCents === 19800, JSON.stringify(pub1.error));
check('分支①：未生成任何定期购计划（计划数不变）', (await planApi.getOverview()).data.plans.length === plansBefore);
check('分支①：悬赏已进需求广场/我的需求列表', (await bountyApi.listMyBounties()).data.list.some((d) => d.id === pub1.data.demand.id));
const savedDraft = draftsApi.saveDemandDraft({ ...demandFromUnmatched, categoryName: '生鲜果蔬', source: 'plan-import', targetQty: unmatched.draft.qty, targetUnit: unmatched.draft.unit, targetPriceCents: unmatched.draft.budgetCents });
check('分支②：存为待发布需求草稿 → sxg:demand-drafts 落库（DD…）', savedDraft.ok === true && /^DD/.test(savedDraft.data.draft.id) && savedDraft.data.draft.source === 'plan-import', JSON.stringify(savedDraft.error));
const draftsList = draftsApi.listDemandDrafts().data.list;
check('草稿列表可见，且未发布为公开需求（my-demands 草稿区数据源）', draftsList.length === 1 && draftsList[0].id === savedDraft.data.draft.id);
const draftId = savedDraft.data.draft.id;
const draftsBeforeCount = draftsList.length;
check('草稿不公开展示：listMyBounties 不含该草稿', !(await bountyApi.listMyBounties()).data.list.some((d) => d.title === unmatched.draft.title && d.id !== pub1.data.demand.id));
const upd = draftsApi.updateDemandDraft(draftId, { title: '云南野生菌礼盒（改） 当季鲜采', targetQty: 2, targetPriceCents: 18800, description: '编辑后的描述' });
check('草稿可编辑标题/数量/预算：保存成功并回写', upd.ok === true && upd.data.draft.title === '云南野生菌礼盒（改） 当季鲜采' && upd.data.draft.targetQty === 2 && upd.data.draft.targetPriceCents === 18800 && upd.data.draft.description === '编辑后的描述', JSON.stringify(upd.error));
const badUpd = draftsApi.updateDemandDraft(draftId, { targetQty: 0 });
check('草稿编辑非法数量 0 → 拒绝 DRAFT_INVALID，原草稿不变', badUpd.ok === false && badUpd.error.field === 'targetQty' && draftsApi.getDemandDraft(draftId).data.draft.targetQty === 2);
const pubDraft = await draftsApi.publishDemandDraft(draftId);
check('草稿发布 → 转正式悬赏需求（标题/数量/预算为编辑后值）', pubDraft.ok === true && /^DM/.test(pubDraft.data.demand.id) && pubDraft.data.demand.title === '云南野生菌礼盒（改） 当季鲜采' && pubDraft.data.demand.targetQty === 2 && pubDraft.data.demand.targetPriceCents === 18800, JSON.stringify(pubDraft.error));
check('发布后草稿自动移出草稿箱；计划数仍不增加', draftsApi.listDemandDrafts().data.list.length === draftsBeforeCount - 1 && (await planApi.getOverview()).data.plans.length === plansBefore);
const secondDraft = draftsApi.saveDemandDraft({ ...demandFromUnmatched, categoryName: '生鲜果蔬', source: 'plan-import', targetQty: 1, targetUnit: '盒', targetPriceCents: 19800 });
const del = draftsApi.deleteDemandDraft(secondDraft.data.draft.id);
check('另一草稿可删除 → 草稿箱为空', del.ok === true && draftsApi.listDemandDrafts().data.list.length === 0);
check('草稿 API 校验：缺标题/非法单位被拒', draftsApi.saveDemandDraft({ title: '', categoryId: 'cat-fresh', targetQty: 1, targetUnit: '盒', targetPriceCents: 100 }).ok === false && draftsApi.saveDemandDraft({ title: '合法标题', categoryId: 'cat-fresh', targetQty: 1, targetUnit: '个', targetPriceCents: 100 }).ok === false);
localStorage.removeItem('sxg:session'); sessionStorage.clear();
check('未登录：草稿列表 UNAUTHORIZED', draftsApi.listDemandDrafts().ok === false);

console.log('\n[7] 页面静态（预览可编辑 / 两分支按钮 / 不自动提交 / 无网络 / 路由入口）');
const page = readSrc('src/js/features/plan-import-page.js');
const parseSrc = readSrc('src/js/utils/plan-text-parse.js');
check('页面导入纯函数解析器、planApi、bountyApi、demand-drafts-api', page.includes("from '../utils/plan-text-parse.js'") && page.includes("from '../api/plan-api.js'") && page.includes("from '../api/bounty-api.js'") && page.includes("from '../api/demand-drafts-api.js'"));
check('可折叠提示词 + 复制 + 示例 + 粘贴 + 文件上传', page.includes('pi-toggle') && page.includes('pi-copy') && page.includes('pi-example') && page.includes('data-field\': \'pi-text') && page.includes('new FileReader()') && page.includes('.md,.txt'));
check('解析 → 预览可编辑（预览卡 + 可编辑字段 + 修改标题/分类会重新匹配）', page.includes('pi-preview-card') && page.includes('预览与修改（可编辑）') && ['pi-title', 'pi-budget', 'pi-qty', 'pi-cycle-kind', 'pi-action', 'pi-weekday', 'pi-monthday', 'pi-every'].every((f) => page.includes("'" + f + "'")) && page.includes("['pi-title', 'pi-category']"));
check('三个动作按钮：生成计划 / 确认公开悬赏 / 存草稿', page.includes('pi-generate') && page.includes('pi-publish-demand') && page.includes('pi-save-draft') && page.includes('确认生成公开采购需求') && page.includes('存为待发布需求草稿'));
check('生成计划调用 planApi.savePlan，且 conditions 为空（无价格条件）、预算只进 guards', page.includes('planApi.savePlan(draft)') && page.includes("conditions: { mode: 'all', items: [] }") && page.includes('guards: { budgetCents: budget.cents, autoMaxCents: budget.cents }'));
check('公开悬赏调用 bountyApi.publishBounty（非自动）', page.includes('bountyApi.publishBounty(payload)') && page.includes('已生成公开采购需求（悬赏）；未生成定期购计划'));
check('未匹配时禁用生成/提示不生成计划；草稿调用 saveDemandDraft 并跳 my-demands', page.includes('未匹配到现有商品') && page.includes('不会生成定期购计划') && page.includes('demandDraftsApi.saveDemandDraft(') && page.includes("navigate('#/my-demands')"));
check('不自动提交：保存/发布仅在 data-action 点击处理中调用', (page.match(/planApi\.savePlan\(/g) || []).length === 1 && (page.match(/bountyApi\.publishBounty\(/g) || []).length === 1 && page.includes('不会自动提交'));
check('页面/解析器无 fetch/XHR/WebSocket；解析器不碰 DOM/storage', !/\bfetch\s*\(|XMLHttpRequest|WebSocket/.test(page + parseSrc) && !/localStorage|sessionStorage|document\.|window\./.test(parseSrc));
check('解析器不生成任何价格触发条件（无 CONDITION_KINDS.price/createCondition）', !/createCondition|kind:\s*'price'|CONDITION_KINDS/.test(parseSrc));
check('router 注册 #/plan-import（requiresAuth）与 #/plan-listing；plans 页有 AI 入口', readSrc('src/js/router.js').includes("path: '/plan-import'") && readSrc('src/js/router.js').includes("path: '/plan-listing'") && readSrc('src/js/pages/plans.js').includes("href: '#/plan-import'"));
check('my-demands 含待发布草稿区（编辑/发布/删除动作）', readSrc('src/js/pages/my-demands.js').includes('待发布需求草稿') && ['draft-edit', 'draft-save', 'draft-publish', 'draft-delete', 'draft-cancel'].every((a) => readSrc('src/js/pages/my-demands.js').includes(a)));
check('profile 有 AI 生成计划 / 计划上架入口', readSrc('src/js/pages/profile.js').includes("href: '#/plan-import'") && readSrc('src/js/pages/profile.js').includes("href: '#/plan-listing'"));
check('草稿存储键 sxg:demand-drafts；发布走 bountyApi.publishBounty', readSrc('src/js/api/demand-drafts-api.js').includes("DEMAND_DRAFTS_KEY = 'sxg:demand-drafts'") && readSrc('src/js/api/demand-drafts-api.js').includes('bountyApi.publishBounty(payload)'));
check('页面静态 F15：输入 pi-first/pi-maxruns/pi-enddate 与落库字段 firstDate/repeatCount/endDate/durationMode；提示首日 09:00/自动完成/不再生成下一笔', page.includes("'pi-first'") && page.includes("'pi-maxruns'") && page.includes("'pi-enddate'") && page.includes('firstDate: firstDate || null') && page.includes('durationMode, repeatCount') && page.includes('endDate: endDateRaw || null') && page.includes('不再生成下一笔') && page.includes('首次日当天 09:00 首次执行'));

console.log('');
if (failures.length) { console.log('FAIL plan-ai-import：' + passed + ' passed, ' + failures.length + ' failed'); failures.forEach((item) => console.log('   - ' + item)); process.exit(1); }
console.log('OK plan-ai-import：' + passed + ' assertions passed');
