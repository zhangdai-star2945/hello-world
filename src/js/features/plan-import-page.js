/**
 * AI 粘贴生成定期购计划（#/plan-import）· 网页端
 * 流程：复制专属提示词 → 外部大模型生成模板 → 粘贴/上传 → 解析 → 预览可编辑 → 生成定期购计划（planApi.savePlan）。
 * 未匹配商品：不生成计划；可「确认生成公开采购需求」（bountyApi.publishBounty）或「存为待发布需求草稿」（sxg:demand-drafts → my-demands）。
 * 口径：只按周期采购，不设价格触发条件；预算只做单次预算上限校验/展示，不触发下单；不自动提交。
 * 说明：模块位于 features/ 而非 pages/，路由由 router.js 追加，避免破坏 crosscut 页面加载表不变量（不改 core/main）。
 */
import { h, qs, clear } from '../core/dom.js';
import api from '../api/mock-api.js';
import planApi from '../api/plan-api.js';
import bountyApi from '../api/bounty-api.js';
import demandDraftsApi from '../api/demand-drafts-api.js';
import toast from '../components/toast.js';
import { DEMAND_UNITS } from '../core/demand-constants.js';
import { PLAN_PROMPT_TEMPLATE, PLAN_TEXT_EXAMPLE, parsePlanText, parseBudgetCents } from '../utils/plan-text-parse.js';

const AI_FILE_MAX = 1024 * 1024;
const WEEKDAYS = [['1', '周一'], ['2', '周二'], ['3', '周三'], ['4', '周四'], ['5', '周五'], ['6', '周六'], ['7', '周日']];
const field = (labelText, control, hint) => h('label', { class: 'field' }, h('span', { class: 'field__label' }, labelText), control, hint ? h('span', { class: 'demand-page__hint pi-field-hint' }, hint) : null);
const norm = (s) => String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
function bigrams(s) { const out = new Set(); for (let i = 0; i < s.length - 1; i += 1) out.add(s.slice(i, i + 2)); return out; }

export function render() {
  return h('div', { class: 'page__content plan-import-page', 'data-role': 'plan-import-page' },
    h('section', { class: 'card', 'data-role': 'pi-ai-card' },
      h('div', { class: 'section__head pi-head' },
        h('h1', { class: 'section__title' }, 'AI 粘贴生成定期购计划'),
        h('a', { class: 'btn btn--sm btn--secondary', href: '#/plans' }, '返回定期购')),
      h('p', { class: 'demand-page__hint' }, '复制下方「定期购专属提示词」发给外部大模型 → 把它输出的模板文本粘贴或上传到这里 → 解析后先预览、可逐项修改 → 再点「生成定期购计划」。只按周期采购，不设价格触发条件；预算只作单次预算上限校验与展示，不触发下单；不会自动提交。'),
      h('div', { class: 'gov-actions' },
        h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'pi-toggle' }, '展开提示词'),
        h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'pi-parse' }, '解析并预览'),
        h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'pi-clear' }, '清空')),
      h('div', { class: 'demand-ai__prompt-wrap', 'data-role': 'pi-prompt-wrap', hidden: 'hidden' },
        h('textarea', { class: 'input demand-ai__prompt', 'data-role': 'pi-prompt', rows: '13', readonly: 'readonly', 'aria-label': '定期购专属提示词' }),
        h('div', { class: 'demand-ai__prompt-actions' },
          h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'pi-copy' }, '复制提示词'),
          h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'pi-example' }, '填入示例文本'))),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '粘贴大模型输出'),
        h('textarea', { class: 'input', 'data-field': 'pi-text', rows: '7', placeholder: '把大模型返回的模板文本粘贴到这里（标题 / 描述 / 分类 / 单位 / 预算 / 地区 / 采购周期 / 每次采购量 / 首次采购日 / 持续次数或结束日 / 执行方式）' })),
      h('div', { class: 'demand-ai__file-row' },
        h('label', { class: 'demand-ai__file-label' }, '或选择 .md / .txt 文件（≤1MB）',
          h('input', { class: 'demand-ai__file', type: 'file', accept: '.md,.txt,text/plain,text/markdown', 'data-role': 'pi-file' })),
        h('span', { class: 'demand-page__hint' }, '文件读入粘贴框后需再点「解析并预览」')),
      h('div', { class: 'demand-ai__messages', 'data-role': 'pi-messages', 'aria-live': 'polite' })),
    h('section', { class: 'card', 'data-role': 'pi-preview-card', hidden: 'hidden' },
      h('div', { class: 'section__head pi-head' },
        h('h2', { class: 'section__title' }, '预览与修改（可编辑）'),
        h('span', { class: 'tag', 'data-role': 'pi-match-badge' }, '—')),
      h('div', { 'data-role': 'pi-match' }),
      h('div', { class: 'pi-grid' },
        field('标题（2–20 字，计划名称）', h('input', { class: 'input', type: 'text', 'data-field': 'pi-title', maxlength: '20' })),
        field('描述（选填，≤60 字）', h('input', { class: 'input', type: 'text', 'data-field': 'pi-desc', maxlength: '60' })),
        field('分类', h('select', { class: 'input', 'data-field': 'pi-category' })),
        field('单位', h('select', { class: 'input', 'data-field': 'pi-unit' }, ...DEMAND_UNITS.map((u) => h('option', { value: u }, u)))),
        field('预算（元 / 单次预算上限，仅校验与展示，不触发下单）', h('input', { class: 'input', type: 'number', min: '0.01', step: '0.01', 'data-field': 'pi-budget' })),
        field('每次采购量（1–99）', h('input', { class: 'input', type: 'number', min: '1', max: '99', step: '1', 'data-field': 'pi-qty' })),
        field('首次采购日（填写后：不早于该日 09:00 首次触发；每 N 天/每周几/每月几日均自首次日 09:00 起算；留空=按周期规则立即起算）', h('input', { class: 'input', type: 'date', 'data-field': 'pi-first' })),
        field('地区（选填，≤20 字）', h('input', { class: 'input', type: 'text', 'data-field': 'pi-region', maxlength: '20' })),
        field('采购周期', h('select', { class: 'input', 'data-field': 'pi-cycle-kind' },
          h('option', { value: 'interval' }, '每 N 天'), h('option', { value: 'weekly' }, '每周几'), h('option', { value: 'monthly' }, '每月几日'))),
        field('周期参数：每 N 天（1–365）', h('input', { class: 'input', type: 'number', min: '1', max: '365', step: '1', 'data-field': 'pi-every', placeholder: '如 14' })),
        field('周期参数：每周几', h('select', { class: 'input', 'data-field': 'pi-weekday' }, ...WEEKDAYS.map(([v, l]) => h('option', { value: v }, l)))),
        field('周期参数：每月几日（1–28）', h('input', { class: 'input', type: 'number', min: '1', max: '28', step: '1', 'data-field': 'pi-monthday', placeholder: '如 5' })),
        field('执行方式（只按周期触发，无价格条件）', h('select', { class: 'input', 'data-field': 'pi-action' },
          h('option', { value: 'confirm' }, '待确认（按周期生成待确认采购单）'), h('option', { value: 'auto' }, '自动下单（按周期，不超过预算）'))),
        field('持续次数（选填，1–120；达到后计划自动完成 done，不再生成第 N+1 笔）', h('input', { class: 'input', type: 'number', min: '1', max: '120', step: '1', 'data-field': 'pi-maxruns' })),
        field('结束日（选填；结束日 23:59 之后不再生成，计划自动完成 done）', h('input', { class: 'input', type: 'date', 'data-field': 'pi-enddate' }))),
      h('p', { class: 'demand-page__hint', 'data-role': 'pi-plan-hint' }, '生成前请核对：计划只按「采购周期」触发，不设任何价格触发条件；预算仅写入单次预算上限/自动下单上限（两者相同），不会因价格波动自动下单。首次采购日：首日前不触发，首次日当天 09:00 首次执行一次，之后按周期（每 N 天/每周几/每月几日）推进；持续次数达到 N 或到结束日 23:59 后自动完成（done），不再生成下一笔。已匹配商品才会生成定期购计划，且不会自动提交。'),
      h('div', { class: 'demand-form__actions', 'data-role': 'pi-matched-actions', hidden: 'hidden' },
        h('button', { type: 'button', class: 'btn btn--lg btn--primary', 'data-action': 'pi-generate' }, '生成定期购计划'),
        h('a', { class: 'btn btn--lg btn--secondary', href: '#/plans' }, '取消')),
      h('div', { 'data-role': 'pi-unmatched-actions', hidden: 'hidden' },
        h('p', { class: 'pi-unmatched-note', 'data-role': 'pi-unmatched-note' }, '未匹配到现有商品：不会生成定期购计划。你可以二选一：① 确认把这份需求公开挂到需求广场（生成悬赏需求，企业可认领提案）；② 先存为待发布需求草稿，到「我的需求 → 待发布草稿」继续编辑标题/数量/预算后再发布或删除。'),
        h('div', { class: 'demand-form__actions' },
          h('button', { type: 'button', class: 'btn btn--lg btn--primary', 'data-action': 'pi-publish-demand' }, '确认生成公开采购需求（悬赏）'),
          h('button', { type: 'button', class: 'btn btn--lg btn--secondary', 'data-action': 'pi-save-draft' }, '存为待发布需求草稿'),
        ),
      ),
    ),
  );
}

export function mount(el, params = {}, ctx = {}) {
  let disposed = false;
  const navigate = (ctx && ctx.navigate) || (() => {});
  const pick = (name) => qs('[data-field="' + name + '"]', el);
  const role = (name) => qs('[data-role="' + name + '"]', el);
  const promptBox = role('pi-prompt');
  const promptWrap = role('pi-prompt-wrap');
  const previewCard = role('pi-preview-card');
  const msgBox = role('pi-messages');
  if (promptBox) promptBox.value = PLAN_PROMPT_TEMPLATE;
  if (promptWrap) promptWrap.hidden = true;
  if (previewCard) previewCard.hidden = true;
  let categories = [];
  let products = [];
  let currentMatch = null;

  const showMessages = (errors, warnings, okText) => {
    if (!msgBox) return;
    clear(msgBox);
    (errors || []).forEach((text) => msgBox.appendChild(h('span', { class: 'demand-ai__msg demand-ai__msg--error' }, '✗ ' + text)));
    (warnings || []).forEach((text) => msgBox.appendChild(h('span', { class: 'demand-ai__msg demand-ai__msg--warn' }, '⚠ ' + text)));
    if (okText) msgBox.appendChild(h('span', { class: 'demand-ai__msg demand-ai__msg--ok' }, '✓ ' + okText));
  };
  const setMsg = (text, kind) => { if (msgBox) { clear(msgBox); msgBox.appendChild(h('span', { class: 'demand-ai__msg demand-ai__msg--' + (kind || 'warn') }, text)); } };

  const initChoices = async () => {
    const [catRes, prodRes] = await Promise.all([api.getCategories(), api.getProducts({})]);
    if (disposed) return;
    categories = catRes.ok && Array.isArray(catRes.data) ? catRes.data : [];
    products = prodRes.ok && prodRes.data && Array.isArray(prodRes.data.list) ? prodRes.data.list : [];
    const catSel = pick('pi-category');
    if (catSel && !catSel.options.length) {
      catSel.appendChild(h('option', { value: '' }, '请选择分类（用于匹配现有商品）'));
      categories.forEach((c) => catSel.appendChild(h('option', { value: c.id }, c.name)));
    }
  };
  initChoices();

  const categoryNameOf = (id) => { const hit = categories.find((c) => c.id === id); return hit ? hit.name : ''; };
  const findCategoryId = (name) => { const wanted = String(name || '').trim(); const hit = categories.find((c) => c.name === wanted || c.id === wanted); return hit ? hit.id : ''; };

  const copyPrompt = () => {
    const done = (okFlag) => { if (disposed) return; if (okFlag) toast.success('定期购专属提示词已复制'); else { setMsg('复制失败：请展开提示词后手动全选复制', 'error'); toast.error('复制失败，请手动复制'); } };
    const fallback = () => { if (!promptBox) return false; promptBox.focus(); promptBox.select(); try { return document.execCommand('copy'); } catch (e) { return false; } };
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') navigator.clipboard.writeText(PLAN_PROMPT_TEMPLATE).then(() => done(true)).catch(() => done(fallback()));
    else done(fallback());
  };

  const fillPreview = (draft) => {
    if (!previewCard) return;
    previewCard.hidden = false;
    const set = (name, value) => { const n = pick(name); if (n && value !== undefined && value !== null) n.value = value; };
    set('pi-title', draft.title);
    set('pi-desc', draft.description);
    set('pi-unit', draft.unit || DEMAND_UNITS[0]);
    set('pi-budget', draft.budgetCents ? (draft.budgetCents / 100).toFixed(2) : '');
    set('pi-qty', draft.qty === null ? '' : draft.qty);
    set('pi-first', draft.firstDate || '');
    set('pi-region', draft.region || '');
    set('pi-action', draft.action || 'confirm');
    set('pi-maxruns', draft.duration && draft.duration.maxRuns ? draft.duration.maxRuns : '');
    set('pi-enddate', draft.duration && draft.duration.endDate ? draft.duration.endDate : '');
    const catSel = pick('pi-category');
    const cid = findCategoryId(draft.categoryName);
    if (catSel) catSel.value = cid || '';
    const kind = draft.cycle ? draft.cycle.kind : 'monthly';
    set('pi-cycle-kind', kind);
    set('pi-every', draft.cycle && draft.cycle.everyDays ? draft.cycle.everyDays : '14');
    set('pi-weekday', draft.cycle && draft.cycle.weekday ? String(draft.cycle.weekday) : '1');
    set('pi-monthday', draft.cycle && draft.cycle.monthDay ? draft.cycle.monthDay : '1');
    setMsg('', 'ok');
    refreshMatch(draft.categoryName && !cid ? '分类「' + draft.categoryName + '」未匹配现有分类，请手动选择' : '');
  };

  /** 根据预览当前值重新匹配商品并切换可执行动作 */
  const refreshMatch = (extraWarning) => {
    if (!previewCard || previewCard.hidden) return;
    const catSel = pick('pi-category');
    const categoryId = catSel ? catSel.value : '';
    const title = pick('pi-title') ? pick('pi-title').value : '';
    const matchBox = role('pi-match');
    const badge = role('pi-match-badge');
    const matchedActions = role('pi-matched-actions');
    const unmatchedActions = role('pi-unmatched-actions');
    clear(matchBox);
    let matched = null;
    if (categoryId && title) {
      const grams = bigrams(norm(title));
      let best = null; let bestScore = 0;
      products.filter((p) => p.categoryId === categoryId).forEach((p) => {
        const pn = norm(p.title);
        let score = 0;
        grams.forEach((g) => { if (pn.indexOf(g) >= 0) score += 1; });
        if (score > bestScore) { best = p; bestScore = score; }
      });
      if (best && bestScore >= 2) matched = best;
    }
    currentMatch = { matched: Boolean(matched), product: matched, extraWarning: extraWarning || '' };
    if (matched) {
      badge.textContent = '已匹配商品 · 可生成计划';
      badge.className = 'tag tag--success';
      matchBox.appendChild(h('p', { class: 'pi-match pi-match--ok', 'data-role': 'pi-match-text' }, '✓ 已匹配现有商品：' + matched.title + '（分类：' + (matched.categoryName || categoryNameOf(categoryId)) + '）'));
      const specs = Array.isArray(matched.specs) ? matched.specs : [];
      const specSel = h('select', { class: 'input pi-spec-select', 'data-field': 'pi-spec' }, ...specs.map((s) => h('option', { value: s.id }, (s.label || s.id) + '（盘点规格，计划按该规格采购）')));
      matchBox.appendChild(h('label', { class: 'field' }, h('span', { class: 'field__label' }, '采购规格'), specSel));
      matchBox.appendChild(h('p', { class: 'demand-page__hint' }, '将按现有商品「' + matched.title + '」创建定期购计划；计划只按周期触发，不设价格条件。'));
      if (extraWarning) matchBox.appendChild(h('p', { class: 'demand-page__hint pi-warn' }, '⚠ ' + extraWarning));
      matchedActions.hidden = false;
      unmatchedActions.hidden = true;
    } else {
      badge.textContent = '未匹配商品 · 不会生成计划';
      badge.className = 'tag tag--warning';
      matchBox.appendChild(h('p', { class: 'pi-match pi-match--miss', 'data-role': 'pi-match-text' }, '✗ 未匹配到现有商品' + (extraWarning ? '（' + extraWarning + '）' : '（分类为空、无同分类商品或标题关键词不匹配）') + '：不会生成定期购计划。请二选一：确认生成公开采购需求（悬赏），或存为待发布需求草稿。'));
      matchedActions.hidden = true;
      unmatchedActions.hidden = false;
    }
  };

  /** 预览字段 → 悬赏需求 payload（用于公开需求或草稿） */
  const readDemandPayload = () => {
    const catSel = pick('pi-category');
    const categoryId = catSel ? catSel.value : '';
    const budget = parseBudgetCents(pick('pi-budget') ? pick('pi-budget').value : '');
    const firstDate = pick('pi-first') ? pick('pi-first').value : '';
    return {
      title: pick('pi-title') ? pick('pi-title').value.trim() : '',
      description: pick('pi-desc') ? pick('pi-desc').value.trim() : '',
      categoryId, categoryName: categoryNameOf(categoryId),
      targetQty: Number(pick('pi-qty') ? pick('pi-qty').value : 0),
      targetUnit: pick('pi-unit') ? pick('pi-unit').value : '',
      targetPriceCents: budget.ok ? budget.cents : NaN,
      region: pick('pi-region') ? pick('pi-region').value.trim() : '',
      deliveryDeadline: firstDate ? new Date(firstDate + 'T23:59:59').getTime() : undefined,
    };
  };
  const demandProblems = (p) => {
    const problems = [];
    if (!p.title || p.title.length < 2) problems.push('标题需 2–40 字');
    if (!p.categoryId) problems.push('请选择分类');
    if (!Number.isInteger(p.targetQty) || p.targetQty < 1) problems.push('每次采购量需为正整数（用于悬赏数量）');
    if (!Number.isInteger(p.targetPriceCents) || p.targetPriceCents < 1) problems.push('预算需为大于 0 的金额（用于悬赏期望单价）');
    return problems;
  };

  const onParse = () => {
    const input = pick('pi-text');
    const result = parsePlanText(input ? input.value : '');
    if (!result.ok) {
      if (previewCard) previewCard.hidden = true;
      showMessages(result.errors, result.warnings, '');
      toast.error('解析失败：有 ' + result.errors.length + ' 处问题，请修改文本后重试');
      return;
    }
    showMessages([], result.warnings, '解析成功：请在下方预览核对/修改后再生成（不会自动提交）');
    fillPreview(result.draft);
    toast.success('解析完成，请核对预览');
  };

  const generatePlan = async () => {
    if (!currentMatch || !currentMatch.matched || !currentMatch.product) { toast.error('未匹配现有商品，不能生成定期购计划'); return; }
    const matchProduct = currentMatch.product;
    const title = pick('pi-title') ? pick('pi-title').value.trim() : '';
    const desc = pick('pi-desc') ? pick('pi-desc').value.trim() : '';
    const budget = parseBudgetCents(pick('pi-budget') ? pick('pi-budget').value : '');
    const qty = Number(pick('pi-qty') ? pick('pi-qty').value : NaN);
    const kind = pick('pi-cycle-kind') ? pick('pi-cycle-kind').value : 'monthly';
    const action = pick('pi-action') ? pick('pi-action').value : 'confirm';
    const firstDate = pick('pi-first') ? pick('pi-first').value.trim() : '';
    const maxRunsRaw = pick('pi-maxruns') ? pick('pi-maxruns').value.trim() : '';
    const endDateRaw = pick('pi-enddate') ? pick('pi-enddate').value.trim() : '';
    const problems = [];
    if (title.length < 2 || title.length > 20) problems.push('标题需 2–20 字');
    if (!budget.ok) problems.push(budget.error || '预算不合法');
    if (!Number.isInteger(qty) || qty < 1 || qty > 99) problems.push('每次采购量需为 1–99 的整数');
    if (firstDate && !/^\d{4}-\d{2}-\d{2}$/.test(firstDate)) problems.push('首次采购日格式应为 YYYY-MM-DD');
    if (maxRunsRaw) { const n = Number(maxRunsRaw); if (!Number.isInteger(n) || n < 1 || n > 120) problems.push('持续次数需为 1–120 的整数'); }
    if (endDateRaw && !/^\d{4}-\d{2}-\d{2}$/.test(endDateRaw)) problems.push('结束日格式应为 YYYY-MM-DD');
    if (firstDate && endDateRaw && endDateRaw < firstDate) problems.push('结束日不能早于首次采购日');
    if (problems.length) { showMessages(problems, [], ''); toast.error(problems[0]); return; }
    const schedule = {
      kind, weekday: Number(pick('pi-weekday') ? pick('pi-weekday').value : 1) || 1,
      monthDay: Number(pick('pi-monthday') ? pick('pi-monthday').value : 1) || 1,
      everyDays: Number(pick('pi-every') ? pick('pi-every').value : 14) || 14,
      offsetDays: 0, hour: 9, leadDays: 0,
    };
    const maxRuns = pick('pi-maxruns') && pick('pi-maxruns').value ? '共 ' + pick('pi-maxruns').value + ' 次' : '';
    const endDate = pick('pi-enddate') && pick('pi-enddate').value ? '至 ' + pick('pi-enddate').value : '';
    const durationText = [maxRuns, endDate].filter(Boolean).join(' / ');
    const note = [desc, durationText ? '持续：' + durationText : ''].filter(Boolean).join(' · ').slice(0, 60);
    const specSel = pick('pi-spec');
    const specId = specSel && specSel.value ? specSel.value : ((matchProduct.specs || [])[0] || {}).id;
    const repeatCount = maxRunsRaw ? Number(maxRunsRaw) : null;
    const durationMode = repeatCount !== null ? 'count' : (endDateRaw ? 'endDate' : 'forever');
    const draft = {
      name: title, note, productId: matchProduct.id, specId, qty, schedule,
      conditions: { mode: 'all', items: [] }, action,
      guards: { budgetCents: budget.cents, autoMaxCents: budget.cents },
      budgetCents: budget.cents, firstDate: firstDate || null, durationMode, repeatCount, endDate: endDateRaw || null,
      source: { imported: true, editable: true },
    };
    const result = await planApi.savePlan(draft);
    if (disposed) return;
    if (!result.ok) { showMessages([result.error.message], [], ''); toast.error(result.error.message); return; }
    toast.success('已生成定期购计划 ' + result.data.plan.id + '（只按周期触发，无价格条件）');
    navigate('#/plans');
  };

  const publishDemand = async () => {
    const payload = readDemandPayload();
    const problems = demandProblems(payload);
    if (problems.length) { showMessages(problems, [], ''); toast.error(problems[0]); return; }
    const result = await bountyApi.publishBounty(payload);
    if (disposed) return;
    if (!result.ok) { showMessages([result.error.message], [], ''); toast.error(result.error.message); return; }
    toast.success('已生成公开采购需求（悬赏）；未生成定期购计划');
    navigate('#/demand/' + encodeURIComponent(result.data.demand.id));
  };
  const saveDraft = () => {
    const payload = readDemandPayload();
    const problems = demandProblems(payload);
    if (problems.length) { showMessages(problems, [], ''); toast.error(problems[0]); return; }
    const result = demandDraftsApi.saveDemandDraft({
      title: payload.title, description: payload.description, categoryId: payload.categoryId, categoryName: payload.categoryName,
      targetQty: payload.targetQty, targetUnit: payload.targetUnit, targetPriceCents: payload.targetPriceCents,
      region: payload.region, deliveryDeadline: payload.deliveryDeadline === undefined ? null : payload.deliveryDeadline, source: 'plan-import',
    });
    if (disposed) return;
    if (!result.ok) { showMessages([result.error.message], [], ''); toast.error(result.error.message); return; }
    toast.success('已存为待发布需求草稿；未生成定期购计划，不会自动发布');
    navigate('#/my-demands');
  };

  const fileInput = role('pi-file');
  const onFile = () => {
    const file = fileInput && fileInput.files && fileInput.files[0];
    if (!file) return;
    if (file.size > AI_FILE_MAX) { showMessages(['文件超过 1MB，请精简后再上传'], [], ''); toast.error('文件超过 1MB，未读取'); fileInput.value = ''; return; }
    const reader = new FileReader();
    reader.onload = () => { if (disposed) return; const input = pick('pi-text'); if (input) input.value = String(reader.result || '').replace(/^\uFEFF/, ''); showMessages([], ['已读取文件「' + file.name + '」，请点「解析并预览」'], ''); };
    reader.onerror = () => { if (!disposed) { showMessages(['读取文件失败，请确认是 UTF-8 编码的 .md / .txt'], [], ''); toast.error('读取文件失败'); } };
    reader.readAsText(file, 'utf-8');
  };
  if (fileInput) fileInput.addEventListener('change', onFile);

  const onClick = (event) => {
    const target = event.target;
    if (!target || !target.closest) return;
    if (target.closest('[data-action="pi-toggle"]')) {
      if (promptWrap) { promptWrap.hidden = !promptWrap.hidden; target.closest('[data-action="pi-toggle"]').textContent = promptWrap.hidden ? '展开提示词' : '收起提示词'; }
      return;
    }
    if (target.closest('[data-action="pi-copy"]')) { copyPrompt(); return; }
    if (target.closest('[data-action="pi-example"]')) { const input = pick('pi-text'); if (input) input.value = PLAN_TEXT_EXAMPLE; showMessages([], ['已填入示例文本（已匹配商品：五常大米），点「解析并预览」'], ''); return; }
    if (target.closest('[data-action="pi-parse"]')) { onParse(); return; }
    if (target.closest('[data-action="pi-clear"]')) { const input = pick('pi-text'); if (input) input.value = ''; if (fileInput) fileInput.value = ''; if (previewCard) previewCard.hidden = true; showMessages([], [], ''); return; }
    if (target.closest('[data-action="pi-generate"]')) { generatePlan(); return; }
    if (target.closest('[data-action="pi-publish-demand"]')) { publishDemand(); return; }
    if (target.closest('[data-action="pi-save-draft"]')) { saveDraft(); }
  };
  const onEdit = (event) => {
    const f = event.target && event.target.closest ? event.target.closest('[data-field]') : null;
    if (f && ['pi-title', 'pi-category'].indexOf(f.getAttribute('data-field')) >= 0) refreshMatch('');
  };
  el.addEventListener('click', onClick);
  el.addEventListener('input', onEdit);
  el.addEventListener('change', onEdit);
  return () => { disposed = true; el.removeEventListener('click', onClick); el.removeEventListener('input', onEdit); el.removeEventListener('change', onEdit); if (fileInput) fileInput.removeEventListener('change', onFile); };
}

export default { render, mount };
