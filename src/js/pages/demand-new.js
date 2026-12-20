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
    /* ---------- AI 需求导入卡片（顶部；可折叠提示词 + 粘贴/上传 + 解析并填入） ---------- */
    h(
      'section',
      { class: 'card demand-ai', 'data-role': 'ai-import' },
      h('div', { class: 'section__head demand-ai__head' },
        h('h2', { class: 'section__title' }, 'AI 需求导入（外部大模型生成 → 粘贴）'),
        h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'ai-toggle' }, '展开提示词')),
      h('p', { class: 'demand-page__hint' }, '把提示词发给外部大模型（只让它输出模板文本），再把结果粘贴或上传到这里；点「解析并填入」只会填表，不会自动发布，核对后再点下方「发布需求」。'),
      h('div', { class: 'demand-ai__prompt-wrap', 'data-role': 'ai-prompt-wrap' },
        h('textarea', { class: 'input demand-ai__prompt', 'data-role': 'ai-prompt', rows: '11', readonly: 'readonly', 'aria-label': 'AI 需求提示词' }),
        h('div', { class: 'demand-ai__prompt-actions' },
          h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'ai-copy' }, '复制提示词'),
          h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'ai-example' }, '填入示例文本'))),
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, '粘贴大模型输出'),
        h('textarea', { class: 'input', 'data-field': 'ai-text', rows: '6', placeholder: '把大模型返回的模板文本粘贴到这里（需求标题 / 详细描述 / 分类 / 数量 / 单位 / 期望单价 / 交付日期 / 交货地区）' })),
      h('div', { class: 'demand-ai__file-row' },
        h('label', { class: 'demand-ai__file-label' }, '或选择 .md / .txt 文件（≤1MB）',
          h('input', { class: 'demand-ai__file', type: 'file', accept: '.md,.txt,text/plain,text/markdown', 'data-role': 'ai-file' })),
        h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'ai-parse' }, '解析并填入'),
        h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'ai-clear' }, '清空')),
      h('div', { class: 'demand-ai__messages', 'data-role': 'ai-messages', 'aria-live': 'polite' })),
    h(
      'section',
      { class: 'card' },
      h('div', { class: 'section__head' }, h('h1', { class: 'section__title' }, '发布需求')),
      h('p', { class: 'demand-page__hint' }, '需求会公开在「需求广场」，所有供货企业都能看到并认领。'),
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
        h('span', { class: 'demand-page__hint gov-term-check__hint' }, '选填，默认不勾。勾选后成交即生成 30 天锁量锁价协议（演示）：非必需品类服务费按 20bp 计（必需品仍 0 费）；协议与费用仅本地演示记录，不构成真实合同或扣款。')),
      h('div', { class: 'demand-form__actions' },
        h('button', { type: 'button', class: 'btn btn--lg btn--primary', 'data-action': 'publish' }, '发布需求'),
        h('a', { class: 'btn btn--lg btn--secondary', href: '#/demands' }, '返回广场')),
    ),
  );
}

export function mount(el, params, ctx) {
  let disposed = false;
  const navigate = (ctx && ctx.navigate) || ((hash) => router.navigate(hash));
  const pick = (field) => qs('[data-field="' + field + '"]', el);
  const aiText = () => {
    const input = pick('ai-text');
    return input ? input.value : '';
  };

  /* ---------- AI 导入：提示词展示/复制、消息区 ---------- */
  const promptBox = qs('[data-role="ai-prompt"]', el);
  const promptWrap = qs('[data-role="ai-prompt-wrap"]', el);
  const msgBox = qs('[data-role="ai-messages"]', el);
  if (promptBox) promptBox.value = DEMAND_PROMPT_TEMPLATE;
  if (promptWrap) promptWrap.hidden = true;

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
      navigator.clipboard.writeText(DEMAND_PROMPT_TEMPLATE).then(() => done(true)).catch(() => done(fallback()));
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
    if (!select) return;
    // 注意：getCategories() 的 data **本身就是数组**（{ok:true, data:[...]}），没有 .list；
    // 这里同时兼容两种返回形状，避免再踩「解构错层」的坑。
    const list = Array.isArray(result.data) ? result.data : ((result.data && result.data.list) || []);
    list.forEach((item) => {
      select.appendChild(h('option', { value: item.id }, item.name));
    });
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
    };
    const result = await bountyApi.publishBounty(payload);
    if (disposed) return;
    if (!result.ok) {
      toast.error(result.error.message);
      return;
    }
    toast.success('已发布，正在广场公开展示');
    navigate('#/demand/' + encodeURIComponent(result.data.demand.id));
  };

  const onClick = (event) => {
    const target = event.target;
    if (!target || !target.closest) return;
    if (target.closest('[data-action="publish"]')) { onSubmit(); return; }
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
      if (input) input.value = DEMAND_TEXT_EXAMPLE;
      showMessages([], ['已填入示例文本，点「解析并填入」试试'], '');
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
  el.addEventListener('click', onClick);
  return () => {
    disposed = true;
    el.removeEventListener('click', onClick);
    if (fileInput) fileInput.removeEventListener('change', onFileChange);
  };
}

export default { render, mount };
