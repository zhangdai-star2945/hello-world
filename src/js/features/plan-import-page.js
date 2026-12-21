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
import identityApi from '../api/identity-api.js';
import identityBanner from '../components/identity-banner.js';
import { DEMAND_UNITS } from '../core/demand-constants.js';
import { PLAN_PROMPT_TEMPLATE, PLAN_TEXT_EXAMPLE, parsePlanText, parseBudgetCents } from '../utils/plan-text-parse.js';
import { ENTERPRISE_PLAN_PROMPT_TEMPLATE, ENTERPRISE_PLAN_TEXT_EXAMPLE, parseEnterprisePlanText } from '../utils/enterprise-plan-import.js';
import { DEMAND_TYPE_LABEL, enterpriseMissingItems } from '../utils/enterprise-demand.js';

const AI_FILE_MAX = 1024 * 1024;
const WEEKDAYS = [['1', '周一'], ['2', '周二'], ['3', '周三'], ['4', '周四'], ['5', '周五'], ['6', '周六'], ['7', '周日']];
const field = (labelText, control, hint) => h('label', { class: 'field' }, h('span', { class: 'field__label' }, labelText), control, hint ? h('span', { class: 'demand-page__hint pi-field-hint' }, hint) : null);
const norm = (s) => String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
function bigrams(s) { const out = new Set(); for (let i = 0; i < s.length - 1; i += 1) out.add(s.slice(i, i + 2)); return out; }

export function render() {
  return h('div', { class: 'page__content plan-import-page', 'data-role': 'plan-import-page' },
    identityBanner.render(),
    h('section', { class: 'card', 'data-role': 'pi-ai-card' },
      h('div', { class: 'section__head pi-head' },
        h('h1', { class: 'section__title' }, 'AI 粘贴生成定期购计划'),
        h('a', { class: 'btn btn--sm btn--secondary', href: '#/plans' }, '返回定期购')),
      h('p', { class: 'demand-page__hint', 'data-role': 'pi-template-mode' }, '当前身份模板：加载中…（个人=简易版；企业=企业专业采购版，自动切换）'),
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
        h('p', { class: 'demand-card__nudge', 'data-role': 'pi-enterprise-draft-note', hidden: 'hidden' }, ''),
        h('a', { class: 'btn btn--sm btn--secondary', href: '#/my-demands', 'data-role': 'pi-goto-my-demands', hidden: 'hidden' }, '去我的需求 / 企业草稿补齐'),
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
  let identityMode = 'personal';
  let templateMode = { prompt: PLAN_PROMPT_TEMPLATE, example: PLAN_TEXT_EXAMPLE, professional: false };
  let autoDraftId = '';
  let autoDraftText = '';
  let lastEnterpriseParsed = null;
  const promptModeNode = role('pi-template-mode');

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

  /** task-75：按当前身份自动切换 AI 模板（个人简易版 / 企业专业采购版）；切回个人恢复简易版 */
  const applyIdentityTemplate = () => {
    const idRes = identityApi.getIdentity();
    identityMode = idRes.ok ? idRes.data.identity : 'personal';
    const professional = identityMode === 'enterprise';
    templateMode = professional
      ? { prompt: ENTERPRISE_PLAN_PROMPT_TEMPLATE, example: ENTERPRISE_PLAN_TEXT_EXAMPLE, professional: true }
      : { prompt: PLAN_PROMPT_TEMPLATE, example: PLAN_TEXT_EXAMPLE, professional: false };
    if (promptBox) promptBox.value = templateMode.prompt;
    if (promptModeNode) {
      promptModeNode.textContent = professional
        ? '当前身份：企业身份 → 已自动切换为「企业专业采购版」提示词/示例/解析（覆盖采购主体开票、执行标准、关键质量参数表、检测认证、交付包装、商务结算、附件说明；严禁编造检测/认证/证书）。未匹配商品将自动生成企业需求草稿（缺失必填高亮，补齐后才能发布），不会直接公开。企业身份切回个人后自动回到简易版，不混用。'
        : '当前身份：个人身份 → 使用「个人简易版」提示词/示例/解析（标题/分类/预算/周期/首次日/次数/结束日等）；未匹配商品可存为个人需求草稿（仅个人必填）。企业身份将自动切换为专业采购版，不混用。';
    }
    if (!professional) { autoDraftId = ''; autoDraftText = ''; }
  };

  const copyPrompt = () => {
    const done = (okFlag) => { if (disposed) return; if (okFlag) toast.success(templateMode.professional ? '企业专业采购版提示词已复制' : '定期购专属提示词已复制'); else { setMsg('复制失败：请展开提示词后手动全选复制', 'error'); toast.error('复制失败，请手动复制'); } };
    const fallback = () => { if (!promptBox) return false; promptBox.focus(); promptBox.select(); try { return document.execCommand('copy'); } catch (e) { return false; } };
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') navigator.clipboard.writeText(templateMode.prompt).then(() => done(true)).catch(() => done(fallback()));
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

  /* ---------- task-75：企业专业版解析 → 未匹配自动生成企业需求草稿（不直接公开） ---------- */
  const enterpriseDraftPayload = (parsed) => {
    const baseTitle = pick('pi-title') ? pick('pi-title').value.trim() : parsed.title;
    const desc = pick('pi-desc') ? pick('pi-desc').value.trim() : parsed.description;
    const catId = pick('pi-category') ? pick('pi-category').value : '';
    const budget = parseBudgetCents(pick('pi-budget') ? pick('pi-budget').value : '');
    const qty = Number(pick('pi-qty') && pick('pi-qty').value !== '' ? pick('pi-qty').value : NaN);
    const unit = pick('pi-unit') ? pick('pi-unit').value : (parsed.unit || '');
    const edm = parsed.enterpriseDemand;
    return {
      demandType: 'enterprise', title: baseTitle, description: desc,
      categoryId: catId, categoryName: catId ? categoryNameOf(catId) : (parsed.categoryName || ''),
      targetQty: Number.isInteger(qty) ? qty : (parsed.qty === null || parsed.qty === undefined ? null : parsed.qty),
      targetUnit: unit || '', targetPriceCents: budget.ok ? budget.cents : (parsed.budgetCents === null || parsed.budgetCents === undefined ? null : parsed.budgetCents),
      region: edm.delivery.region || edm.buyer.region || parsed.region || '',
      deliveryDeadline: edm.delivery.expectedDate ? new Date(edm.delivery.expectedDate + 'T23:59:59').getTime() : null,
      enterpriseDemand: edm, source: 'ai-plan-import-enterprise',
    };
  };
  const updateEnterpriseDraftUi = (draft, parseErrors) => {
    const note = role('pi-enterprise-draft-note'); const goto = role('pi-goto-my-demands');
    const publishBtn = qs('[data-action="pi-publish-demand"]', el); const saveBtn = qs('[data-action="pi-save-draft"]', el);
    const miss = (draft && Array.isArray(draft.missingItems)) ? draft.missingItems : [];
    if (note) {
      note.hidden = false;
      note.textContent = '企业专业版解析结果：未匹配到现有商品 → 已自动生成「企业需求草稿」' + (draft ? ' ' + draft.id : '') + '（不会直接公开）。' + (miss.length ? '当前缺失/待修正 ' + miss.length + ' 项必填：' + miss.join('、') + '。' : '企业必填已完整，可到我的需求核对后发布。') + (parseErrors && parseErrors.length ? ' 另有 ' + parseErrors.length + ' 处解析问题已留空/待核对（不猜测）。' : '');
    }
    if (goto) goto.hidden = false;
    if (publishBtn) publishBtn.hidden = true; // 企业未匹配不在此处公开发布（须到我的需求补齐企业必填后发布）
    if (saveBtn) saveBtn.textContent = '保存/更新企业需求草稿';
  };
  const clearEnterpriseDraftUi = () => {
    const note = role('pi-enterprise-draft-note'); const goto = role('pi-goto-my-demands');
    const publishBtn = qs('[data-action="pi-publish-demand"]', el); const saveBtn = qs('[data-action="pi-save-draft"]', el);
    if (note) { note.hidden = true; note.textContent = ''; }
    if (goto) goto.hidden = true;
    if (publishBtn) publishBtn.hidden = false;
    if (saveBtn) saveBtn.textContent = '存为待发布需求草稿';
  };
  const autoSaveEnterpriseDraft = (parsed) => {
    const payload = enterpriseDraftPayload(parsed.draft);
    const textNow = pick('pi-text') ? pick('pi-text').value : '';
    const useId = autoDraftId && autoDraftText === textNow ? autoDraftId : '';
    const res = demandDraftsApi.saveDemandDraft({ ...payload, ...(useId ? { id: useId } : {}) });
    if (!res.ok) {
      showMessages([res.error.message], [], '');
      toast.error(res.error.message);
      return null;
    }
    autoDraftId = res.data.draft.id; autoDraftText = textNow;
    updateEnterpriseDraftUi(res.data.draft, parsed.errors);
    return res.data.draft;
  };

  const onParse = () => {
    const input = pick('pi-text');
    const text = input ? input.value : '';
    applyIdentityTemplate();
    if (identityMode === 'enterprise') {
      const result = parseEnterprisePlanText(text);
      if (result.errors.some((e) => e.indexOf('文本为空') >= 0 || e.indexOf('未识别到模板字段') >= 0)) {
        if (previewCard) previewCard.hidden = true;
        showMessages(result.errors, result.warnings, '');
        toast.error('解析失败：' + result.errors[0]);
        return;
      }
      fillPreview(result.draft);
      lastEnterpriseParsed = result;
      if (currentMatch && currentMatch.matched) {
        clearEnterpriseDraftUi();
        showMessages(result.errors, result.warnings, result.errors.length ? '已填入可识别字段（企业专业版），请修正后生成定期购计划' : '解析成功（企业专业版）：已匹配商品，可核对预览后生成定期购计划');
        if (result.errors.length) toast.error('有 ' + result.errors.length + ' 处需核对'); else toast.success('解析完成（企业专业版），已匹配商品');
      } else {
        const saved = autoSaveEnterpriseDraft(result);
        showMessages(result.errors, result.warnings, saved ? ('未匹配现有商品：已自动生成企业需求草稿 ' + saved.id + '，不会直接公开；请补齐企业必填后再发布') : '');
        if (saved) toast.success('未匹配商品，已自动生成企业需求草稿（缺失必填高亮）'); else toast.error('生成企业需求草稿失败');
      }
      return;
    }
    clearEnterpriseDraftUi();
    const result = parsePlanText(text);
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
    if (identityMode === 'enterprise') {
      showMessages(['当前为企业身份：未匹配内容已/将自动保存为「企业需求草稿」，不会直接公开；请到「我的需求 → 待发布草稿」补齐企业必填后发布。企业身份不能直接发布个人需求。'], [], '');
      toast.error('企业需求请保存为企业草稿并在我的需求补齐后发布');
      return;
    }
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
    if (identityMode === 'enterprise') {
      if (!lastEnterpriseParsed) { showMessages(['请先「解析并预览」企业专业版模板，自动生成/保存企业需求草稿'], [], ''); toast.error('尚未解析企业专业版文本'); return; }
      const draft = autoSaveEnterpriseDraft(lastEnterpriseParsed);
      if (disposed || !draft) return;
      toast.success('企业需求草稿已保存：' + draft.id + '（缺失必填 ' + ((draft.missingItems || []).length) + ' 项，补齐后才能发布）');
      navigate('#/my-demands');
      return;
    }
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
    if (target.closest('[data-action="pi-example"]')) {
      const input = pick('pi-text');
      if (input) input.value = templateMode.example;
      showMessages([], [templateMode.professional ? '已填入企业专业版示例（未匹配样例：工业级无水乙醇，用于生成企业需求草稿；点「解析并预览」）' : '已填入示例文本（已匹配商品：五常大米），点「解析并预览」试试'], '');
      return;
    }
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
  const identityOff = identityBanner.mount(el, { onChanged: () => { applyIdentityTemplate(); lastEnterpriseParsed = null; clearEnterpriseDraftUi(); if (previewCard) previewCard.hidden = true; currentMatch = null; showMessages([], ['已切换身份：' + (identityMode === 'enterprise' ? '企业专业采购版' : '个人简易版') + '模板已即时更新'], ''); } });
  applyIdentityTemplate();
  return () => { disposed = true; el.removeEventListener('click', onClick); el.removeEventListener('input', onEdit); el.removeEventListener('change', onEdit); if (fileInput) fileInput.removeEventListener('change', onFile); if (typeof identityOff === 'function') identityOff(); };
}

export default { render, mount };
