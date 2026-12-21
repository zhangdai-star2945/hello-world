#!/usr/bin/env node
/**
 * 网页版 AI 需求导入 · 自检（node tools/ai-demand-import-check.mjs）
 * 覆盖：提示词/示例、全半角/列表/md/代码块、金额字符串精确转分、数量/单位/日期/标题校验、
 *       截断警告、空文本/无字段、页面静态（按钮/文件上传/不自动发布/无网络）。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const parser = await import('../src/js/utils/demand-text-parse.js');
const { DEMAND_PROMPT_TEMPLATE, DEMAND_TEXT_EXAMPLE, parseDemandText, parsePriceToCents, normalizeUnit } = parser;

let passed = 0;
const failures = [];
const check = (name, cond, detail = '') => {
  if (cond) { passed += 1; return; }
  failures.push(name + (detail ? ' — ' + detail : ''));
  console.log('  ✗ ' + name + (detail ? ' — ' + detail : ''));
};
const eq = (name, actual, expected) => check(name, JSON.stringify(actual) === JSON.stringify(expected), 'got ' + JSON.stringify(actual) + ', want ' + JSON.stringify(expected));

console.log('\n[1] 提示词与示例');
for (const field of ['需求标题', '详细描述', '分类', '数量', '单位', '期望单价', '交付日期', '交货地区']) {
  check('提示词含字段「' + field + '」', DEMAND_PROMPT_TEMPLATE.indexOf(field + '：') >= 0);
}
check('提示词要求只输出模板、不要代码块', DEMAND_PROMPT_TEMPLATE.indexOf('只输出模板') >= 0 && DEMAND_PROMPT_TEMPLATE.indexOf('不要 Markdown 代码块') >= 0);
check('提示词列出全部允许单位', ['件', '箱', '斤', 'kg', '盒', '袋'].every((unit) => DEMAND_PROMPT_TEMPLATE.indexOf(unit) >= 0));
const sample = parseDemandText(DEMAND_TEXT_EXAMPLE);
eq('示例解析 ok', sample.ok, true);
eq('示例草稿字段', sample.draft, { title: '五常大米 稻花香2号 当季新米', description: '当年新米，真空包装，5kg/袋，口感香软', categoryName: '米面粮油', qty: 50, unit: '袋', priceCents: 6850, deadline: '2026-12-31', region: '上海市' });
eq('示例无错误/警告', [sample.errors.length, sample.warnings.length], [0, 0]);

console.log('\n[2] 格式兼容（全半角冒号 / - 列表 / 加粗 / md 标题 / 代码块 / 斜杠日期 / 千分位）');
const messy = [
  '```text',
  '# 采购需求',
  '- **需求标题**：红富士苹果 80mm 以上',
  '- 详细描述：脆甜，单果 200g+，箱装',
  '- 分类：生鲜果蔬',
  '- 数量：1,200 斤',
  '- 单位：斤',
  '- 期望单价：￥5.8 元/斤',
  '- 交付日期：2026/12/31',
  '- 交货地区：北京市',
  '```',
].join('\n');
const m = parseDemandText(messy);
eq('混合格式解析 ok', [m.ok, m.errors], [true, []]);
eq('标题剥掉 md/加粗/列表符号', m.draft.title, '红富士苹果 80mm 以上');
eq('数量去千分位+单位后缀', [m.draft.qty, m.draft.unit], [1200, '斤']);
eq('￥/元/每斤 金额', m.draft.priceCents, 580);
eq('斜杠日期归一', m.draft.deadline, '2026-12-31');
eq('地区', m.draft.region, '北京市');
const halfWidth = parseDemandText('需求标题: 散养土鸡蛋\n数量: 30\n单位: 盒\n期望单价: 25 元');
eq('半角冒号 + 数量/单位/单价', [halfWidth.ok, halfWidth.draft.qty, halfWidth.draft.unit, halfWidth.draft.priceCents], [true, 30, '盒', 2500]);
const inlineQty = parseDemandText('需求标题：有机西红柿\n数量：30kg\n期望单价：8.00');
eq('数量行自带单位可兜底', [inlineQty.ok, inlineQty.draft.qty, inlineQty.draft.unit], [true, 30, 'kg']);

console.log('\n[3] 金额字符串精确转分');
for (const [text, cents] of [['¥68.50', 6850], ['68.5', 6850], ['6.80', 680], ['68.05', 6805], ['19.99', 1999], ['0.01', 1], ['0.1', 10], ['1,280.00', 128000], ['1000000', 100000000]]) {
  const r = parsePriceToCents(text);
  eq('价格「' + text + '」→ ' + cents + ' 分', [r.ok, r.cents], [true, cents]);
}
check('19.99 无浮点误差（非 1998.999…）', parsePriceToCents('19.99').cents === 1999 && Number.isInteger(parsePriceToCents('19.99').cents));
for (const bad of ['6.805', 'abc', '-5', '0', '0.00', '1000000.01', '']) {
  check('非法价格「' + bad + '」被拒', parsePriceToCents(bad).ok === false, JSON.stringify(parsePriceToCents(bad)));
}

console.log('\n[4] 数量 / 单位');
eq('单位 kg 大小写/千克/公斤归一', ['KG', 'Kg', '千克', '公斤', 'kg'].map(normalizeUnit), ['kg', 'kg', 'kg', 'kg', 'kg']);
eq('未知单位归一为空', normalizeUnit('个'), '');
const badUnit = parseDemandText('需求标题：测试需求\n数量：5\n单位：个\n期望单价：10');
check('未知单位 → errors 提示允许范围', badUnit.ok === false && badUnit.errors.some((e) => e.indexOf('单位「个」不在允许范围') >= 0), JSON.stringify(badUnit.errors));
const kgAlias = parseDemandText('需求标题：测试需求\n数量：5\n单位：千克\n期望单价：10');
eq('「千克」可解析为 kg', [kgAlias.ok, kgAlias.draft.unit], [true, 'kg']);
const noUnit = parseDemandText('需求标题：测试需求\n数量：5\n期望单价：10');
check('缺单位 → errors', noUnit.ok === false && noUnit.errors.some((e) => e.indexOf('缺少「单位」') >= 0));
for (const badQty of ['abc', '0', '1.5', '-3', '1000000']) {
  const r = parseDemandText('需求标题：测试需求\n数量：' + badQty + '\n单位：件\n期望单价：10');
  check('坏数量「' + badQty + '」→ errors 且 qty=null', r.ok === false && r.draft.qty === null && r.errors.some((e) => e.indexOf('数量需为') >= 0), JSON.stringify(r.errors));
}

console.log('\n[5] 日期 / 标题 / 可选字段');
const base = '需求标题：测试需求\n数量：1\n单位：件\n期望单价：10';
eq('合法日期 2026-02-28', parseDemandText(base + '\n交付日期：2026-02-28').draft.deadline, '2026-02-28');
for (const badDate of ['2026-02-30', '2026-13-01', '明天', '2026-2-30']) {
  const r = parseDemandText(base + '\n交付日期：' + badDate);
  check('非法日期「' + badDate + '」→ errors', r.ok === false && r.errors.some((e) => e.indexOf('交付日期格式') >= 0) && r.draft.deadline === '', JSON.stringify(r.errors));
}
eq('日期缺省不报错', parseDemandText(base).draft.deadline, '');
const noTitle = parseDemandText('数量：1\n单位：件\n期望单价：10');
check('缺标题 → errors', noTitle.ok === false && noTitle.errors.some((e) => e.indexOf('缺少「需求标题」') >= 0));
check('标题 1 字 → errors', parseDemandText('需求标题：米\n数量：1\n单位：件\n期望单价：10').ok === false);
eq('标题 40 字边界可过', parseDemandText('需求标题：' + '好'.repeat(40) + '\n数量：1\n单位：件\n期望单价：10').ok, true);
check('标题 41 字 → errors', parseDemandText('需求标题：' + '好'.repeat(41) + '\n数量：1\n单位：件\n期望单价：10').ok === false);
const longDesc = parseDemandText(base + '\n详细描述：' + '香'.repeat(520));
check('描述超长截断+warning', longDesc.ok === true && longDesc.draft.description.length === 500 && longDesc.warnings.some((w) => w.indexOf('已截断') >= 0));
const longRegion = parseDemandText(base + '\n交货地区：' + '省'.repeat(25));
check('地区超长截断+warning', longRegion.draft.region.length === 20 && longRegion.warnings.some((w) => w.indexOf('交货地区') >= 0));
const noCategory = parseDemandText(base);
check('缺分类不算硬错（由页面匹配时给 warning）', noCategory.ok === true && noCategory.draft.categoryName === '');

console.log('\n[6] 空文本 / 无字段');
const empty = parseDemandText('   \n  ');
check('空文本 → ok=false + 文本为空', empty.ok === false && empty.errors[0].indexOf('文本为空') >= 0 && empty.draft.title === '');
const junk = parseDemandText('帮我买点好吃的大米，越多越好');
check('无模板字段 → ok=false 提示未识别到模板字段', junk.ok === false && junk.errors.some((e) => e.indexOf('未识别到模板字段') >= 0));
const extra = parseDemandText('需求标题：带额外说明\n数量：2\n单位：箱\n期望单价：20\n备注：这一行不是模板字段');
eq('模板外行忽略、模板内字段仍 ok', [extra.ok, extra.draft.title, extra.draft.qty], [true, '带额外说明', 2]);

console.log('\n[7] 页面静态（按钮 / 上传 / 不自动发布 / 无网络）');
const page = read('src/js/pages/demand-new.js');
const css = read('src/styles/pages-demands.css');
const parseSrc = read('src/js/utils/demand-text-parse.js');
check('使用纯函数解析器', page.indexOf("from '../utils/demand-text-parse.js'") >= 0 && page.indexOf('parseDemandText(') >= 0 && page.indexOf('DEMAND_PROMPT_TEMPLATE') >= 0);
check('可折叠提示词（toggle + hidden）', page.indexOf('ai-toggle') >= 0 && page.indexOf('ai-prompt-wrap') >= 0 && page.indexOf('promptWrap.hidden = !promptWrap.hidden') >= 0 && css.indexOf('.demand-ai__prompt-wrap[hidden]') >= 0);
check('复制提示词按钮 + clipboard', page.indexOf('ai-copy') >= 0 && page.indexOf('navigator.clipboard') >= 0 && page.indexOf('execCommand') >= 0);
check('textarea 粘贴 + 解析并填入按钮', page.indexOf('data-field\': \'ai-text') >= 0 && page.indexOf('ai-parse') >= 0 && page.indexOf('解析并填入') >= 0);
check('文件上传 .md/.txt ≤1MB + FileReader', page.indexOf('type: \'file\'') >= 0 && page.indexOf('.md,.txt') >= 0 && page.indexOf('AI_FILE_MAX_BYTES = 1024 * 1024') >= 0 && page.indexOf('new FileReader()') >= 0 && page.indexOf('readAsText') >= 0);
check('发布逻辑只保留原 onSubmit 一处（解析不会自动提交）', (page.match(/publishBounty\(/g) || []).length === 1 && page.indexOf('不会自动发布') >= 0);
check('AI 动作分支不调用 onSubmit/publish', (() => { const start = page.indexOf('const parseAndFill'); const end = page.indexOf('const onSubmit'); const block = page.slice(start, end); return start > 0 && end > start && block.indexOf('onSubmit') < 0 && block.indexOf('publishBounty') < 0 && block.indexOf('navigate(') < 0; })());
check('保留原表单 8 个字段与发布按钮', ['title', 'description', 'category', 'qty', 'unit', 'price', 'deadline', 'region'].every((f) => page.indexOf("data-field': '" + f + "'") >= 0) && page.indexOf('data-action\': \'publish') >= 0);
check('页面/解析器无 fetch/XHR/WebSocket', !/\bfetch\s*\(|XMLHttpRequest|WebSocket/.test(page + parseSrc));
check('解析器不碰 DOM/storage', !/localStorage|sessionStorage|document\.|window\./.test(parseSrc));
check('解析器单位白名单取自 core（未改 core）', parseSrc.indexOf("from '../core/demand-constants.js'") >= 0 && parseSrc.indexOf('DEMAND_UNITS') >= 0);

console.log('\n[8] task-77 UX：AI 需求导入默认折叠为一行入口 / 身份条一行紧凑');
check('AI 需求导入默认折叠：入口常显（AI 需求导入（可选）· 点击展开提示词 / 粘贴 / 上传），内容区初始 hidden、aria-expanded=false', page.indexOf("'data-action': 'ai-panel-toggle'") >= 0 && page.indexOf("aria-expanded': 'false'") >= 0 && page.indexOf("'data-role': 'ai-import-body'") >= 0 && page.indexOf("hidden: 'hidden'") >= 0 && page.indexOf('AI 需求导入（可选）') >= 0 && page.indexOf('点击展开提示词 / 粘贴 / 上传') >= 0);
check('折叠开关独立于 hidden 内容区：入口按钮在 ai-import-body 之前渲染，默认收起不显示提示词/粘贴框/解析/清空/文件选择', page.indexOf("'data-action': 'ai-panel-toggle'") > 0 && page.indexOf("'data-action': 'ai-panel-toggle'") < page.indexOf("'data-role': 'ai-import-body'") && page.indexOf("if (aiPanelBody) aiPanelBody.hidden = true;") >= 0);
check('点击入口展开/收起：setAiExpanded 切换 aiPanelBody.hidden 与 aria-expanded；展开即显示提示词（promptWrap.hidden=false），内部原「收起/展开提示词」仍可单独切换', page.indexOf("setAiExpanded(Boolean(aiPanelBody && aiPanelBody.hidden))") >= 0 && page.indexOf('aiPanelBody.hidden = !expanded;') >= 0 && page.indexOf("setAttribute('aria-expanded', expanded ? 'true' : 'false')") >= 0 && page.indexOf('if (promptWrap) promptWrap.hidden = false;') >= 0 && page.indexOf('promptWrap.hidden = !promptWrap.hidden') >= 0);
check('展开后原 AI 能力齐全：复制提示词/示例文本/粘贴框/解析并填入/清空/.md,.txt 文件选择/消息区', ['ai-copy', 'ai-example', 'ai-parse', 'ai-clear', 'ai-file', 'ai-messages', "data-field': 'ai-text'", 'data-role\': \'ai-prompt'].every((k) => page.indexOf(k) >= 0));
check('解析仍只填表不自动发布：parseAndFill 仅调用解析/填表；发布仍只经 onSubmit 一处 publishBounty（单次）', (page.match(/publishBounty\(/g) || []).length === 1 && page.slice(page.indexOf('const parseAndFill'), page.indexOf('const onSubmit')).indexOf('publishBounty') < 0);
check('需求发布页身份条精简为一行紧凑条（compact render/mount + CSS），保留企业认证/身份管理入口与切换按钮', page.indexOf('identityBanner.render({ compact: true })') >= 0 && page.indexOf('identityBanner.mount(el, { compact: true') >= 0 && read('src/js/components/identity-banner.js').indexOf('identity-banner--compact') >= 0 && read('src/js/components/identity-banner.js').indexOf('企业认证 / 身份管理') >= 0 && css.indexOf('.identity-banner--compact') >= 0);
check('企业身份也可用折叠 AI 区：AI 区不再对企业隐藏；按身份切换企业专业版提示词/示例/解析并回填企业表单（只填表）', page.indexOf('if (aiCard) aiCard.hidden = false') >= 0 && page.indexOf('ENTERPRISE_PLAN_PROMPT_TEMPLATE') >= 0 && page.indexOf('ENTERPRISE_PLAN_TEXT_EXAMPLE') >= 0 && page.indexOf('parseEnterprisePlanText(aiText())') >= 0 && page.indexOf('enterpriseEditor.loadDraft(result.draft') >= 0);

console.log('');
if (failures.length) {
  console.log('FAIL ai-demand-import：' + passed + ' passed, ' + failures.length + ' failed');
  failures.forEach((item) => console.log('   - ' + item));
  process.exit(1);
}
console.log('OK ai-demand-import：' + passed + ' assertions passed');
