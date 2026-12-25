/**
 * 发布需求（D1）：C 端购物者 / B 端采购侧
 * 路由 #/demand-new
 * 顶部「AI 需求导入」：外部大模型生成的模板文本 → 粘贴/上传 → 解析并填入下方表单（不自动发布，校验/发布逻辑保持原样）。
 */
import { h, qs } from '../core/dom.js';
import api from '../api/mock-api.js';
import bountyApi from '../api/bounty-api.js';
import toast from '../components/toast.js';
import { router } from '../router.js';
import { DEMAND_UNITS, DEMAND_LIMITS } from '../core/demand-bounty.js';
import { DEMAND_PROMPT_TEMPLATE, DEMAND_TEXT_EXAMPLE, parseDemandText } from '../utils/demand-text-parse.js';
import { ENTERPRISE_PLAN_PROMPT_TEMPLATE, ENTERPRISE_PLAN_TEXT_EXAMPLE, parseEnterprisePlanText } from '../utils/enterprise-plan-import.js';
import { enterpriseMissingItems } from '../utils/enterprise-demand.js';
import identityBanner from '../components/identity-banner.js';
import identityApi from '../api/identity-api.js';
import demandDraftsApi from '../api/demand-drafts-api.js';
import enterpriseForm from '../components/enterprise-demand-form.js';

const AI_FILE_MAX_BYTES = 1024 * 1024;

const yuanToCents = (text) => {
  const raw = String(text || '').trim();
  if (!raw) return NaN;
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) return NaN;
  return Math.round(Number(raw) * 100);
};

/** 整数分 → 表单输入框文本（如 6850 → "68.50"；纯整数运算） */
const centsToInputText = (cents) => {
  const value = Number(cents);
  if (!Number.isFinite(value) || value <= 0) return '';
  return Math.floor(value / 100) + '.' + String(Math.trunc(value) % 100).padStart(2, '0');
};

export function render(params = {}) {
  return h(
    'div',
    { class: 'page__content demand-form-page' },
    /* ---------- 身份极简提示：一行紧凑条（当前身份 + 可发布类型 + 企业认证/身份管理入口），不遮挡手工表单 ---------- */
    identityBanner.render({ compact: true }),
    /* ---------- AI 需求导入（可选，默认折叠为一行入口；展开后保留原提示词/粘贴/上传/解析/清空全部能力；只填表不自动发布） ---------- */
    h(
      'section',
      { class: 'card demand-ai demand-ai--folded', 'data-role': 'ai-import' },
      h('button', { type: 'button', class: 'demand-ai__entry', 'data-action': 'ai-panel-toggle', 'aria-expanded': 'false', 'aria-controls': 'demand-ai-panel' },
        h('span', { class: 'demand-ai__entry-title' }, 'AI 需求导入（可选）'),
        h('span', { class: 'demand-ai__entry-desc', 'data-role': 'ai-entry-desc' }, '点击展开提示词 / 粘贴 / 上传'),
        h('span', { class: 'demand-ai__entry-arrow', 'data-role': 'ai-panel-arrow', 'aria-hidden': 'true' }, '展开 ▾')),
      h('div', { class: 'demand-ai__panel', 'data-role': 'ai-import-body', id: 'demand-ai-panel', hidden: 'hidden' },
        h('div', { class: 'section__head demand-ai__head' },
          h('h2', { class: 'section__title' }, 'AI 需求导入（可选）'),
          h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'ai-toggle' }, '收起提示词')),
        h('p', { class: 'demand-page__hint', 'data-role': 'ai-panel-hint' }, '把提示词发给外部大模型（只让它输出模板文本），再把结果粘贴或上传到这里；点「解析并填入」只会填表，不会自动发布，核对后再点下方「发布需求」。'),
        h('div', { class: 'demand-ai__prompt-wrap', 'data-role': 'ai-prompt-wrap', hidden: 'hidden' },
          h('textarea', { class: 'input demand-ai__prompt', 'data-role': 'ai-prompt', rows: '11', readonly: 'readonly', 'aria-label': 'AI 需求提示词' }),
          h('div', { class: 'demand-ai__prompt-actions' },
            h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'ai-copy' }, '复制提示词'),
            h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'ai-example' }, '填入示例文本'))),
        h('label', { class: 'field' },
          h('span', { class: 'field__label', 'data-role': 'ai-paste-label' }, '粘贴大模型输出'),
          h('textarea', { class: 'input', 'data-field': 'ai-text', rows: '6', placeholder: '把大模型返回的模板文本粘贴到这里（需求标题 / 详细描述 / 分类 / 数量 / 单位 / 期望单价 / 交付日期 / 交货地区）' })),
        h('div', { class: 'demand-ai__file-row' },
          h('label', { class: 'demand-ai__file-label' }, '或选择 .md / .txt 文件（≤1MB）',
            h('input', { class: 'demand-ai__file', type: 'file', accept: '.md,.txt,text/plain,text/markdown', 'data-role': 'ai-file' })),
          h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'ai-parse' }, '解析并填入'),
          h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'ai-clear' }, '清空')),
        h('div', { class: 'demand-ai__messages', 'data-role': 'ai-messages', 'aria-live': 'polite' })),
    ),
    h(
      'section',
      { class: 'card', 'data-role': 'personal-form-card' },
      h('div', { class: 'section__head' }, h('h1', { class: 'section__title' }, '发布需求')),
      h('p', { class: 'demand-page__hint' }, '需求会公开在「需求广场」，所有供货企业都能看到并认领。'),
      h('p', { class: 'demand-page__hint', 'data-role': 'personal-large-gate-hint' }, '个人需求分层：单笔目标额 < ¥10,000 正常发布；≥ ¥10,000 仅向长期自用用户开放（近况需：无条件自动定期购真实自动订单≥1 + 清单复购真实已支付订单≥2，仅计未全额退款），否则将被拒并引导切换企业认证发布 A–F 企业专业采购，或先建立无条件自动定期购+真实清单复购订单。近 30 天个人需求累计目标额（含本条）> ¥30,000 且无长期豁免同样拒绝。个人大额需求豁免通过后会记录 longTermExemption 与依据；小需求保留正常体验。'),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '需求标题'),
        h('input', { class: 'input', type: 'text', 'data-field': 'title', maxlength: String(DEMAND_LIMITS.titleMax), placeholder: '例如 五常大米 稻花香2号 500 斤' })),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '详细描述（选填）'),
        h('textarea', { class: 'input', 'data-field': 'description', rows: '3', maxlength: String(DEMAND_LIMITS.descMax), placeholder: '规格、品质、包装要求等' })),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '分类'),
        h('select', { class: 'input', 'data-field': 'category' }, h('option', { value: '' }, '请选择分类'))),
      h('div', { class: 'demand-form__row' },
        h('label', { class: 'field' },
          h('span', { class: 'field__label' }, '需求数量'),
          h('input', { class: 'input', type: 'number', min: '1', step: '1', 'data-field': 'qty', placeholder: '500' })),
        h('label', { class: 'field' },
          h('span', { class: 'field__label' }, '单位'),
          h('select', { class: 'input', 'data-field': 'unit' }, ...DEMAND_UNITS.map((unit) => h('option', { value: unit }, unit))))) ,
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '期望单价（元 / 单位）'),
        h('input', { class: 'input', type: 'number', min: '0.01', step: '0.01', 'data-field': 'price', placeholder: '例如 6.80' })),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '期望交付日期（选填）'),
        h('input', { class: 'input', type: 'date', 'data-field': 'deadline' })),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '期望地区（选填）'),
        h('input', { class: 'input', type: 'text', 'data-field': 'region', maxlength: '20', placeholder: '例如 上海市' })),
      h('label', { class: 'field gov-term-check', 'data-role': 'long-term-field' },
        h('span', { class: 'gov-term-check__box' },
          h('input', { type: 'checkbox', 'data-field': 'longTerm' }),
          h('span', { class: 'field__label' }, '长期协议（锁价锁量 30 天）')),
        h('span', { class: 'demand-page__hint gov-term-check__hint' }, '选填，默认不勾。勾选后成交即生成 30 天锁量锁价协议（演示）：非必需品类服务费按 20bp 计（必需品仍 0 费）；长期协议优惠需真实长期承诺：约定期限≥3个月且预计月量>0（或双方确认），不满足按普通费率。协议与费用仅本地演示记录，不构成真实合同或扣款。')),
      h('div', { class: 'demand-form__row', 'data-role': 'long-term-commitment-fields' },
        h('label', { class: 'field' }, h('span', { class: 'field__label' }, '长期协议约定期限（月，≥3 才享 20bp）'), h('input', { class: 'input', type: 'number', min: '3', step: '1', 'data-field': 'longTermMonths', placeholder: '例如 3' })),
        h('label', { class: 'field' }, h('span', { class: 'field__label' }, '预计月量（>0）'), h('input', { class: 'input', type: 'number', min: '1', step: '1', 'data-field': 'monthlyQty', placeholder: '例如 100' }))),
      h('div', { class: 'demand-form__actions' },
        h('button', { type: 'button', class: 'btn btn--lg btn--secondary', 'data-action': 'save-personal-draft' }, '存为个人需求草稿'),
        h('button', { type: 'button', class: 'btn btn--lg btn--primary', 'data-action': 'publish' }, '发布需求'),
        h('a', { class: 'btn btn--lg btn--secondary', href: '#/demands' }, '返回广场')),
    ),
    h(
      'section',
      { class: 'card', 'data-role': 'enterprise-form-card', hidden: 'hidden' },
      h('div', { class: 'section__head' },
        h('h1', { class: 'section__title' }, '发布企业采购需求'),
        h('span', { class: 'tag tag--info', 'data-role': 'enterprise-mode-badge' }, '企业专业版 · 已认证企业')),
      h('p', { class: 'demand-page__hint' }, '当前为企业身份：按专业采购文件填写 A–F 分区（1–6 必填、7–10 选填）；校验通过后立即发布到需求广场，不设平台审核。企业合规采购：A–F 完整的企业专业需求在列表/详情展示「企业合规采购」标识并在同等条件下优先提示（不改价格排序根本），专业数据回流治理/生产；长期协议 20bp 需约定期限≥3个月且预计月量>0（或双方确认），否则自动按普通费率。企业身份不能直接发布个人需求，如需发个人需求请切回个人身份（切个人后≥¥10,000 同样受个人大额阀限制，不能靠切身份绕开，请用企业专业需求）。'),
      h('div', { 'data-role': 'ent-form-host' }, enterpriseForm.renderEnterpriseFormShell()),
      h('div', { class: 'demand-ai__messages', 'data-role': 'ent-messages', 'aria-live': 'polite' }),
      h('div', { class: 'demand-form__actions' },
        h('button', { type: 'button', class: 'btn btn--lg btn--secondary', 'data-action': 'save-enterprise-draft' }, '保存企业需求草稿（可未完成）'),
        h('button', { type: 'button', class: 'btn btn--lg btn--primary', 'data-action': 'publish-enterprise' }, '发布企业需求'),
        h('a', { class: 'btn btn--lg btn--secondary', href: '#/my-demands' }, '去我的需求 / 草稿')),
    ),
  );
}

export function mount(el, params, ctx) {
  let disposed = false;
  const navigate = (ctx && ctx.navigate) || ((hash) => router.navigate(hash));
  const pick = (field) => qs('[data-field="' + field + '"]', el);
  const personalCard = qs('[data-role="personal-form-card"]', el);
  const enterpriseCard = qs('[data-role="enterprise-form-card"]', el);
  const aiCard = qs('[data-role="ai-import"]', el);
  const entMsgBox = qs('[data-role="ent-messages"]', el);
  const query = (params && params.query) || {};
  let activeIdentity = 'personal';
  let loadedCategories = [];
  let enterpriseEditor = null;
  let editingDraftId = query.draft ? String(query.draft) : '';
  let draftRecord = null;
  if (editingDraftId) { const dr = demandDraftsApi.getDemandDraft(editingDraftId); if (dr.ok) draftRecord = dr.data.draft; else editingDraftId = ''; }
  const aiText = () => {
    const input = pick('ai-text');
    return input ? input.value : '';
  };

  /* ---------- AI 导入：提示词展示/复制、消息区 ---------- */
  const promptBox = qs('[data-role="ai-prompt"]', el);
  const promptWrap = qs('[data-role="ai-prompt-wrap"]', el);
  const msgBox = qs('[data-role="ai-messages"]', el);
  const aiPanelBody = qs('[data-role="ai-import-body"]', el);
  const aiPanelToggle = qs('[data-action="ai-panel-toggle"]', el);
  const aiPanelArrow = qs('[data-role="ai-panel-arrow"]', el);
  const aiPanelHint = qs('[data-role="ai-panel-hint"]', el);
  const aiEntryDesc = qs('[data-role="ai-entry-desc"]', el);
  const aiToggleBtn = qs('[data-action="ai-toggle"]', el);
  const aiPasteLabel = qs('[data-role="ai-paste-label"]', el);
  let lastAiIdentity = '';
  if (promptBox) promptBox.value = DEMAND_PROMPT_TEMPLATE;
  if (promptWrap) promptWrap.hidden = true;
  if (aiPanelBody) aiPanelBody.hidden = true;

  /** AI 可选区：默认折叠为一行入口；展开后提示词、粘贴框、解析/清空、文件选择全部可用；仅填表不自动发布 */
  const setAiExpanded = (expanded) => {
    if (!aiPanelBody || !aiPanelToggle) return;
    aiPanelBody.hidden = !expanded;
    aiPanelToggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    const card = aiPanelToggle.closest('[data-role="ai-import"]');
    if (card) card.classList.toggle('demand-ai--folded', !expanded);
    if (aiPanelArrow) aiPanelArrow.textContent = expanded ? '收起 ▴' : '展开 ▾';
    if (expanded) {
      // 首次展开即显示提示词；之后仍可用内部「收起/展开提示词」单独折叠
      if (promptWrap) promptWrap.hidden = false;
      if (aiToggleBtn) aiToggleBtn.textContent = '收起提示词';
    }
  };
  /** 按当前身份切换 AI 提示词/说明（个人=简易需求模板；企业=企业专业采购模板），不改字段/校验/发布逻辑 */
  const applyAiIdentityTemplate = () => {
    const idRes = identityApi.getIdentity();
    const identity = idRes.ok ? idRes.data.identity : 'personal';
    const isEnterprise = identity === 'enterprise';
    if (promptBox) promptBox.value = isEnterprise ? ENTERPRISE_PLAN_PROMPT_TEMPLATE : DEMAND_PROMPT_TEMPLATE;
    if (aiPanelHint) aiPanelHint.textContent = isEnterprise
      ? '企业专业版：把提示词发给外部大模型（只让它输出企业专业模板文本），再把结果粘贴或上传到这里；点「解析并填入」只会把可识别字段填入下方企业专业表单，不会自动保存或发布，也不会补造缺失项；请核对/补齐后再点「发布企业需求」。'
      : '把提示词发给外部大模型（只让它输出模板文本），再把结果粘贴或上传到这里；点「解析并填入」只会填表，不会自动发布，核对后再点下方「发布需求」。';
    if (aiPasteLabel) aiPasteLabel.textContent = isEnterprise ? '粘贴企业专业版大模型输出' : '粘贴大模型输出';
    if (aiEntryDesc) aiEntryDesc.textContent = isEnterprise ? '点击展开企业专业版提示词 / 粘贴 / 上传' : '点击展开提示词 / 粘贴 / 上传';
    const pasteBox = pick('ai-text');
    if (pasteBox) pasteBox.setAttribute('placeholder', isEnterprise
      ? '把大模型返回的企业专业模板文本粘贴到这里（采购主体/执行标准/质量参数表/检测认证/交付包装/商务结算等）'
      : '把大模型返回的模板文本粘贴到这里（需求标题 / 详细描述 / 分类 / 数量 / 单位 / 期望单价 / 交付日期 / 交货地区）');
    if (lastAiIdentity && lastAiIdentity !== identity) {
      if (pasteBox) pasteBox.value = '';
      if (fileInput) fileInput.value = '';
      showMessages([], [isEnterprise ? '已切换企业身份：AI 区已切换为企业专业版（提示词/示例/解析填表）' : '已切换个人身份：AI 区已切回个人简易版（提示词/示例/解析填表）'], '');
    }
    lastAiIdentity = identity;
  };

  const showMessages = (errors, warnings, okText) => {
    if (!msgBox) return;
    msgBox.textContent = '';
    (errors || []).forEach((text) => msgBox.appendChild(h('span', { class: 'demand-ai__msg demand-ai__msg--error' }, '✗ ' + text)));
    (warnings || []).forEach((text) => msgBox.appendChild(h('span', { class: 'demand-ai__msg demand-ai__msg--warn' }, '⚠ ' + text)));
    if (okText) msgBox.appendChild(h('span', { class: 'demand-ai__msg demand-ai__msg--ok' }, '✓ ' + okText));
  };

  const copyPrompt = () => {
    const done = (okFlag) => {
      if (disposed) return;
      if (okFlag) toast.success('提示词已复制，去外部大模型粘贴使用');
      else { showMessages(['复制失败：请展开提示词后手动全选复制'], [], ''); toast.error('复制失败，请手动复制'); }
    };
    const fallback = () => {
      if (!promptBox) return false;
      promptBox.focus();
      promptBox.select();
      try { return document.execCommand('copy'); } catch (error) { return false; }
    };
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText((promptBox && promptBox.value) || DEMAND_PROMPT_TEMPLATE).then(() => done(true)).catch(() => done(fallback()));
    } else done(fallback());
  };

  /**
   * 把解析结果填入现有表单：只写成功识别的字段（错误/未识别字段保持原值或留空），分类按现有选项名匹配；绝不调用发布。
   */
  const applyDraft = (draft) => {
    const setValue = (field, value) => {
      const node = pick(field);
      if (node && value !== undefined && value !== null && value !== '') node.value = String(value);
    };
    setValue('title', draft.title);
    setValue('description', draft.description);
    setValue('qty', draft.qty === null || draft.qty === undefined ? '' : draft.qty);
    if (draft.unit && DEMAND_UNITS.indexOf(draft.unit) >= 0) setValue('unit', draft.unit);
    setValue('price', centsToInputText(draft.priceCents));
    setValue('deadline', draft.deadline);
    setValue('region', draft.region);
    const select = pick('category');
    const wanted = String(draft.categoryName || '').trim();
    if (!select) return '分类下拉尚未加载完成，请稍后重试或手动选择';
    if (!wanted) return '未识别到分类，请手动选择';
    const hit = Array.from(select.options || []).find((option) => option.value && (option.textContent.trim() === wanted || option.value === wanted));
    if (!hit) return '分类「' + wanted + '」不在现有分类选项中，请手动选择';
    select.value = hit.value;
    return '';
  };

  const parseAndFill = () => {
    if (activeIdentity === 'enterprise') {
      // 企业专业版：解析并填入下方企业 A–F 表单（只填表，不自动保存/发布；缺失/无法解析留空，由表单/发布校验提示）
      const result = parseEnterprisePlanText(aiText());
      const fatal = (result.errors || []).some((e) => e.indexOf('文本为空') >= 0 || e.indexOf('未识别到模板字段') >= 0);
      if (fatal) {
        showMessages(result.errors || [], result.warnings || [], '');
        toast.error('解析失败：' + ((result.errors && result.errors[0]) || '未识别到企业专业版模板字段'));
        return;
      }
      if (!enterpriseEditor) { showMessages(['企业专业表单尚未准备完成，请稍后重试或直接手工填写'], [], ''); toast.error('企业专业表单尚未就绪'); return; }
      enterpriseEditor.loadDraft(result.draft || {});
      const got = enterpriseEditor.read();
      const base = got.base;
      let priceCents = null;
      if (base.price !== null && base.price !== '' && base.price !== undefined && Number.isFinite(Number(base.price))) priceCents = Math.round(Number(base.price) * 100);
      const catSel = qs('[data-ent="ent-category"]', el);
      const catName = catSel && catSel.value && catSel.selectedIndex >= 0 && catSel.options[catSel.selectedIndex] ? String(catSel.options[catSel.selectedIndex].textContent || '').trim() : '';
      const missing = enterpriseMissingItems({ title: base.title, description: base.description, categoryId: base.categoryId, categoryName: catName, targetQty: base.qty === null || base.qty === undefined ? null : Number(base.qty), targetUnit: base.unit, targetPriceCents: priceCents, enterpriseDemand: got.enterpriseDemand }, { now: Date.now() });
      const warnings = (result.warnings || []).slice();
      if (missing.length) warnings.push('企业必填仍需补齐/修正：' + missing.map((m) => m.label).join('、'));
      if ((result.errors || []).length || missing.length) {
        showMessages(result.errors || [], warnings, '已把可识别字段填入下方企业专业表单；不会自动保存或发布，请修正/补齐后点「发布企业需求」');
        toast.error('有 ' + ((result.errors || []).length + missing.length) + ' 项需核对/补齐（不会自动发布）');
      } else {
        showMessages([], warnings, '已填入企业专业表单；不会自动发布，请核对后点「发布企业需求」');
        toast.success('已解析并填入企业专业表单，请核对后发布');
      }
      return;
    }
    const result = parseDemandText(aiText());
    const warnings = (result.warnings || []).slice();
    const categoryWarning = applyDraft(result.draft || {});
    if (categoryWarning) warnings.push(categoryWarning);
    if (result.ok) {
      showMessages([], warnings, warnings.length
        ? '已填入表单（有 ' + warnings.length + ' 条提示需核对）；不会自动发布，请确认后点「发布需求」'
        : '已填入表单；不会自动发布，请核对后点「发布需求」');
      toast.success('已解析并填入表单，请核对后发布');
    } else {
      showMessages(result.errors || [], warnings, '已填入可识别的字段；请修正以上问题后再发布（不会自动发布）');
      toast.error('有 ' + (result.errors || []).length + ' 处问题，已填入可识别字段');
    }
  };

  /* ---------- 上传 .md / .txt（≤1MB，FileReader 读为 UTF-8 文本，不自动解析/发布） ---------- */
  const fileInput = qs('[data-role="ai-file"]', el);
  const onFileChange = () => {
    const file = fileInput && fileInput.files && fileInput.files[0];
    if (!file) return;
    if (file.size > AI_FILE_MAX_BYTES) {
      showMessages(['文件超过 1MB，请精简后再上传（可只保留模板字段部分）'], [], '');
      toast.error('文件超过 1MB，未读取');
      fileInput.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (disposed) return;
      const input = pick('ai-text');
      if (input) input.value = String(reader.result || '').replace(/^\uFEFF/, '');
      showMessages([], ['已读取文件「' + file.name + '」，请点「解析并填入」'], '');
    };
    reader.onerror = () => {
      if (disposed) return;
      showMessages(['读取文件失败，请确认是 UTF-8 编码的 .md / .txt 文件'], [], '');
      toast.error('读取文件失败');
    };
    reader.readAsText(file, 'utf-8');
  };
  if (fileInput) fileInput.addEventListener('change', onFileChange);

  api.getCategories().then((result) => {
    if (disposed || !result.ok) return;
    const select = pick('category');
    // 注意：getCategories() 的 data **本身就是数组**（{ok:true, data:[...]}），没有 .list；
    // 这里同时兼容两种返回形状，避免再踩「解构错层」的坑。
    const list = Array.isArray(result.data) ? result.data : ((result.data && result.data.list) || []);
    loadedCategories = list;
    if (select) list.forEach((item) => { select.appendChild(h('option', { value: item.id }, item.name)); });
    const entCat = qs('[data-ent="ent-category"]', el);
    if (entCat && entCat.options.length <= 1) list.forEach((item) => { entCat.appendChild(h('option', { value: item.id }, item.name)); });
    applyIdentity();
  });

  const onSubmit = async () => {
    const deadlineText = pick('deadline') ? pick('deadline').value : '';
    const payload = {
      title: pick('title') ? pick('title').value : '',
      description: pick('description') ? pick('description').value : '',
      categoryId: pick('category') ? pick('category').value : '',
      targetQty: pick('qty') ? Number(pick('qty').value) : 0,
      targetUnit: pick('unit') ? pick('unit').value : '',
      targetPriceCents: yuanToCents(pick('price') ? pick('price').value : ''),
      deliveryDeadline: deadlineText ? new Date(deadlineText + 'T23:59:59').getTime() : null,
      region: pick('region') ? pick('region').value : '',
      longTerm: Boolean(pick('longTerm') && pick('longTerm').checked),
      termDays: 30,
      longTermMonths: pick('longTermMonths') && pick('longTermMonths').value !== '' ? Number(pick('longTermMonths').value) : 0,
      monthlyQty: pick('monthlyQty') && pick('monthlyQty').value !== '' ? Number(pick('monthlyQty').value) : 0,
      demandType: 'personal',
    };
    const result = await bountyApi.publishBounty(payload);
    if (disposed) return;
    if (!result.ok) {
      toast.error(result.error.message);
      return;
    }
    toast.success('已发布，正在广场公开展示');
    if (editingDraftId) { demandDraftsApi.deleteDemandDraft(editingDraftId); editingDraftId = ''; }
    navigate('#/demand/' + encodeURIComponent(result.data.demand.id));
  };

  /* ---------- task-75：身份切换（个人简易 / 企业专业 A–F + 草稿） ---------- */
  const setP = (field, value) => { const node = pick(field); if (node && value !== undefined && value !== null) node.value = String(value); };
  const fillPersonalFields = (d) => {
    setP('title', d.title || ''); setP('description', d.description || '');
    const select = pick('category'); if (select && d.categoryId) select.value = d.categoryId;
    setP('qty', d.targetQty === null || d.targetQty === undefined ? '' : d.targetQty);
    if (d.targetUnit) setP('unit', d.targetUnit);
    setP('price', d.targetPriceCents ? centsToInputText(d.targetPriceCents) : '');
    if (d.deliveryDeadline) { const dt = new Date(Number(d.deliveryDeadline)); if (Number.isFinite(dt.getTime())) setP('deadline', dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0')); }
    setP('region', d.region || '');
  };
  const showEntMessages = (errors, warnings, okText) => {
    if (!entMsgBox) return;
    entMsgBox.textContent = '';
    (errors || []).forEach((text) => entMsgBox.appendChild(h('span', { class: 'demand-ai__msg demand-ai__msg--error' }, '✗ ' + text)));
    (warnings || []).forEach((text) => entMsgBox.appendChild(h('span', { class: 'demand-ai__msg demand-ai__msg--warn' }, '⚠ ' + text)));
    if (okText) entMsgBox.appendChild(h('span', { class: 'demand-ai__msg demand-ai__msg--ok' }, '✓ ' + okText));
  };
  const applyIdentity = () => {
    const idRes = identityApi.getIdentity();
    if (!idRes.ok) return;
    const d = idRes.data;
    activeIdentity = d.identity;
    const ent = activeIdentity === 'enterprise';
    if (personalCard) personalCard.hidden = ent;
    if (enterpriseCard) enterpriseCard.hidden = !ent;
    // AI 需求导入为可选折叠区：个人/企业身份下都保留（折叠入口不遮挡手工表单；展开后按身份给出简易/企业专业模板并只填表）
    if (aiCard) aiCard.hidden = false;
    applyAiIdentityTemplate();
    if (ent) {
      if (!enterpriseEditor) enterpriseEditor = enterpriseForm.mountEnterpriseForm(el, { initial: draftRecord && draftRecord.demandType === 'enterprise' ? draftRecord : {}, profile: d.enterprise.profile });
      if (draftRecord && draftRecord.demandType === 'enterprise' && enterpriseEditor) {
        const setEnt = (name, value) => { const n = qs('[data-ent="' + name + '"]', el); if (n && value !== undefined && value !== null) n.value = String(value); };
        setEnt('ent-title', draftRecord.title || ''); setEnt('ent-description', draftRecord.description || '');
        setEnt('ent-qty', draftRecord.targetQty === null || draftRecord.targetQty === undefined ? '' : draftRecord.targetQty);
        setEnt('ent-unit', draftRecord.targetUnit || '件');
        setEnt('ent-price', draftRecord.targetPriceCents ? (draftRecord.targetPriceCents / 100).toFixed(2) : '');
        const cs = qs('[data-ent="ent-category"]', el); if (cs && draftRecord.categoryId) cs.value = draftRecord.categoryId;
        showEntMessages([], draftRecord.missingItems || [], '继续编辑草稿 ' + draftRecord.id + (draftRecord.missingItems && draftRecord.missingItems.length ? '（缺 ' + draftRecord.missingItems.length + ' 项必填，补齐后才能发布）' : '（必填完整，可发布）'));
      }
    } else if (draftRecord) {
      if (draftRecord.demandType === 'enterprise') { toast.error('该草稿为企业需求草稿，请切换为企业身份后继续编辑'); editingDraftId = ''; draftRecord = null; }
      else fillPersonalFields(draftRecord);
    }
  };
  const readEnterpriseDraftPayload = () => {
    if (!enterpriseEditor) return null;
    const got = enterpriseEditor.read();
    const b = got.base; const edm = got.enterpriseDemand;
    let priceCents = null;
    if (b.price !== null && b.price !== '' && b.price !== undefined && Number.isFinite(Number(b.price))) priceCents = Math.round(Number(b.price) * 100);
    const catId = String(b.categoryId || '');
    const cat = loadedCategories.find((c) => c.id === catId);
    return {
      demandType: 'enterprise', title: String(b.title || '').trim(), description: String(b.description || '').trim(),
      categoryId: catId, categoryName: cat ? cat.name : '', targetQty: b.qty === null || b.qty === '' || b.qty === undefined ? null : Number(b.qty),
      targetUnit: b.unit || '', targetPriceCents: priceCents, region: edm.delivery.region || edm.buyer.region || '',
      deliveryDeadline: edm.delivery.expectedDate && /^\d{4}-\d{2}-\d{2}$/.test(edm.delivery.expectedDate) ? new Date(edm.delivery.expectedDate + 'T23:59:59').getTime() : null,
      enterpriseDemand: edm, source: 'web-form',
    };
  };
  const saveEnterpriseDraft = (showOk) => {
    const payload = readEnterpriseDraftPayload();
    if (!payload) { toast.error('企业表单尚未就绪'); return null; }
    if (enterpriseEditor && enterpriseEditor.getPendingReads() > 0) { toast.error('附件仍在读取，请稍候再保存/发布'); return null; }
    const res = demandDraftsApi.saveDemandDraft({ ...payload, ...(editingDraftId ? { id: editingDraftId } : {}) });
    if (res.ok) {
      editingDraftId = res.data.draft.id; draftRecord = res.data.draft;
      const miss = res.data.draft.missingItems || [];
      if (showOk) toast.success(miss.length ? '企业需求草稿已保存（还需补齐 ' + miss.length + ' 项必填）' : '企业需求草稿已保存（必填完整，可发布）');
      showEntMessages([], miss.length ? ['待完善：' + miss.join('、')] : [], '草稿已保存：' + editingDraftId + (miss.length ? '（缺 ' + miss.length + ' 项，补齐后才能发布）' : '（可发布）'));
      return res.data.draft;
    }
    toast.error(res.error.message); showEntMessages([res.error.message], [], ''); return null;
  };
  const publishEnterprise = async () => {
    const draft = saveEnterpriseDraft(false);
    if (!draft) return;
    const res = await demandDraftsApi.publishDemandDraft(editingDraftId);
    if (disposed) return;
    if (!res.ok) {
      const miss = (res.error.missing || []).map((m) => (m && m.label) || m).filter(Boolean);
      showEntMessages([res.error.message].concat(miss.length ? ['缺失/待修正：' + miss.join('、')] : []), [], '');
      toast.error(res.error.message);
      return;
    }
    toast.success('企业采购需求已发布，正在需求广场展示（企业采购徽标）');
    editingDraftId = ''; draftRecord = null;
    navigate('#/demand/' + encodeURIComponent(res.data.demand.id));
  };
  const savePersonalDraft = () => {
    const deadlineText = pick('deadline') ? pick('deadline').value : '';
    const payload = {
      demandType: 'personal', title: pick('title') ? pick('title').value : '', description: pick('description') ? pick('description').value : '',
      categoryId: pick('category') ? pick('category').value : '', targetQty: pick('qty') ? Number(pick('qty').value) : 0,
      targetUnit: pick('unit') ? pick('unit').value : '', targetPriceCents: yuanToCents(pick('price') ? pick('price').value : ''),
      deliveryDeadline: deadlineText ? new Date(deadlineText + 'T23:59:59').getTime() : null, region: pick('region') ? pick('region').value : '', source: 'web-form',
      longTerm: Boolean(pick('longTerm') && pick('longTerm').checked), termDays: 30,
      longTermMonths: pick('longTermMonths') && pick('longTermMonths').value !== '' ? Number(pick('longTermMonths').value) : 0,
      monthlyQty: pick('monthlyQty') && pick('monthlyQty').value !== '' ? Number(pick('monthlyQty').value) : 0,
      ...(editingDraftId ? { id: editingDraftId } : {}),
    };
    const res = demandDraftsApi.saveDemandDraft(payload);
    if (disposed) return;
    if (!res.ok) { toast.error(res.error.message); return; }
    editingDraftId = res.data.draft.id; draftRecord = res.data.draft;
    toast.success('个人需求草稿已保存：' + editingDraftId + '（可在「我的需求 → 待发布草稿」继续编辑或发布）');
  };

  const onClick = (event) => {
    const target = event.target;
    if (!target || !target.closest) return;
    if (target.closest('[data-action="publish"]')) { onSubmit(); return; }
    if (target.closest('[data-action="save-personal-draft"]')) { savePersonalDraft(); return; }
    if (target.closest('[data-action="save-enterprise-draft"]')) { saveEnterpriseDraft(true); return; }
    if (target.closest('[data-action="publish-enterprise"]')) { publishEnterprise(); return; }
    if (target.closest('[data-action="ai-panel-toggle"]')) { setAiExpanded(Boolean(aiPanelBody && aiPanelBody.hidden)); return; }
    if (target.closest('[data-action="ai-toggle"]')) {
      const btn = target.closest('[data-action="ai-toggle"]');
      if (promptWrap) {
        promptWrap.hidden = !promptWrap.hidden;
        btn.textContent = promptWrap.hidden ? '展开提示词' : '收起提示词';
      }
      return;
    }
    if (target.closest('[data-action="ai-copy"]')) { copyPrompt(); return; }
    if (target.closest('[data-action="ai-example"]')) {
      const input = pick('ai-text');
      const isEnt = activeIdentity === 'enterprise';
      if (input) input.value = isEnt ? ENTERPRISE_PLAN_TEXT_EXAMPLE : DEMAND_TEXT_EXAMPLE;
      showMessages([], [isEnt ? '已填入企业专业版示例文本（工业级无水乙醇样例），点「解析并填入」可填入下方企业专业表单（只填表，不自动发布）' : '已填入示例文本（五常大米），点「解析并填入」试试'], '');
      return;
    }
    if (target.closest('[data-action="ai-parse"]')) { parseAndFill(); return; }
    if (target.closest('[data-action="ai-clear"]')) {
      const input = pick('ai-text');
      if (input) input.value = '';
      if (fileInput) fileInput.value = '';
      showMessages([], [], '');
    }
  };
  const identityOff = identityBanner.mount(el, { compact: true, onChanged: () => applyIdentity() });
  const personalGateHintNode = qs('[data-role="personal-large-gate-hint"]', el);
  const updatePersonalGateHint = () => {
    if (!personalGateHintNode) return;
    const qty = pick('qty') ? Number(pick('qty').value) : 0;
    const unitCents = pick('price') ? yuanToCents(pick('price').value) : 0;
    const amountCents = Math.max(0, (Math.trunc(Number(unitCents)) || 0) * (Math.trunc(qty) || 0));
    const base = '个人需求分层：单笔目标额 < ¥10,000 正常发布；≥ ¥10,000 仅向长期自用用户开放（近况需：无条件自动定期购真实自动订单≥1 + 清单复购真实已支付订单≥2，仅计未全额退款），否则将被拒并引导切换企业认证发布 A–F 企业专业采购，或先建立无条件自动定期购+真实清单复购订单。近 30 天个人需求累计目标额（含本条）> ¥30,000 且无长期豁免同样拒绝。小需求保留正常体验。';
    const extra = amountCents >= 1000000
      ? ' 当前预计目标额 ¥' + (amountCents / 100).toFixed(2) + '（≥¥10,000）：发布时需长期自用豁免；否则请切换企业认证发布企业合规采购需求，或先建立长期定期购/清单复购记录。'
      : (amountCents > 0 ? ' 当前预计目标额 ¥' + (amountCents / 100).toFixed(2) + '（低于 ¥10,000，正常发布；仍受近30天累计与风控约束）。' : '');
    personalGateHintNode.textContent = base + extra;
  };
  el.addEventListener('input', updatePersonalGateHint);
  el.addEventListener('change', updatePersonalGateHint);
  updatePersonalGateHint();
  el.addEventListener('click', onClick);
  return () => {
    disposed = true;
    if (typeof identityOff === 'function') identityOff();
    if (enterpriseEditor) enterpriseEditor.dispose();
    el.removeEventListener('click', onClick);
    el.removeEventListener('input', updatePersonalGateHint);
    el.removeEventListener('change', updatePersonalGateHint);
    if (fileInput) fileInput.removeEventListener('change', onFileChange);
  };
}

export default { render, mount };
