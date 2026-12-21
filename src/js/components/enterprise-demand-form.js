/**
 * 企业专业需求表单（A–F 分区 + 动态质量参数表 + 本地附件）· 可复用编辑器（task-75）
 * 被 demand-new.js（新建/继续编辑草稿）使用；纯 DOM 交互，不直接发布。
 * 字段命名用 data-ent / data-param / data-att-*，避免与个人简易表单的 data-field 冲突。
 */
import { h, qs, qsa, clear } from '../core/dom.js';
import toast from './toast.js';
import { DEMAND_UNITS } from '../core/demand-constants.js';
import {
  CERT_OPTIONS, ENTERPRISE_LIMITS, HARDNESS, INVOICE_TYPES, PARAM_DIRECTIONS, SETTLEMENT_METHODS, STANDARD_TYPES, TAX_RATES, TEST_METHODS,
  attachmentTypeOf, emptyEnterpriseDemand, normalizeEnterpriseDemand,
} from '../utils/enterprise-demand.js';

const opt = (value, label, selected) => h('option', { value, selected: selected ? 'selected' : null }, label);
const selectOpts = (list, value, placeholder) => [placeholder ? opt('', placeholder) : null, ...list.map((x) => opt(x.value, x.label, x.value === value))].filter(Boolean);
const field = (label, control, hint) => h('label', { class: 'field' }, h('span', { class: 'field__label' }, label), control, hint ? h('span', { class: 'demand-page__hint' }, hint) : null);
const inp = (type, name, attrs = {}) => h('input', { class: 'input', type, 'data-ent': name, ...attrs });
const ta = (name, rows, maxlength, attrs = {}) => h('textarea', { class: 'input', rows: String(rows), 'data-ent': name, maxlength: String(maxlength), ...attrs });
const sect = (title, ...children) => h('section', { class: 'ent-section card', 'data-role': 'ent-section' }, h('h3', { class: 'demand-review__subtitle' }, title), ...children);
const KB = 1024 * 1024;
const fmtSize = (size) => { const n = Number(size) || 0; return n < 1024 ? n + ' B' : (n < KB ? (Math.round(n / 1024 * 10) / 10) + ' KB' : (Math.round(n / KB * 10) / 10) + ' MB'); };

/** 文件基础校验（浏览器 File 或 {name,type,size} 均可）；返回 {ok, code, message, kind} */
export function validateAttachmentFile(file, currentCount = 0) {
  const name = String((file && file.name) || '');
  const type = String((file && file.type) || '');
  const size = Number(file && file.size);
  if (currentCount >= ENTERPRISE_LIMITS.attachmentMax) return { ok: false, code: 'DEMAND_ATTACHMENT_COUNT', message: '技术附件最多 ' + ENTERPRISE_LIMITS.attachmentMax + ' 个文件；已忽略「' + name + '」' };
  const kind = attachmentTypeOf(name, type);
  if (!kind.ok) return { ok: false, code: 'DEMAND_ATTACHMENT_TYPE', message: '不支持「' + name + '」：仅允许 PDF / DOC / DOCX / XLS / XLSX / PNG / JPG / JPEG；已忽略该文件，不影响其他表单内容' };
  if (!Number.isFinite(size) || size <= 0 || size > ENTERPRISE_LIMITS.attachmentSizeMax) return { ok: false, code: 'DEMAND_ATTACHMENT_SIZE', message: '「' + name + '」超过单个 1MB 限制（或为空文件）；已忽略该文件，不影响其他表单内容' };
  return { ok: true, kind };
}

/** 企业表单静态骨架（A–F） */
export function renderEnterpriseFormShell() {
  return h('div', { class: 'ent-form', 'data-role': 'ent-form' },
    h('p', { class: 'demand-page__hint', 'data-role': 'ent-profile-note' }, '企业专业需求（A–F 分区）：1–6 必填、7–10 选填；字段校验通过后立即发布（无平台审核）。成本/主体/认证信息为演示填写，不联网核验，不要求生产许可证（供货资质另按既有规则）。'),
    h('section', { class: 'ent-section card', 'data-role': 'ent-base-section' },
      h('h3', { class: 'demand-review__subtitle' }, '基础信息（沿用需求通用必填：标题/分类/数量/单位/预算；预算必填数值，不支持面议）'),
      h('div', { class: 'ent-grid' },
        field('需求标题 *（2–40 字）', h('input', { class: 'input', type: 'text', 'data-ent': 'ent-title', maxlength: '40', placeholder: '例如 工业级无水乙醇 99.5%' })),
        field('分类 *', h('select', { class: 'input', 'data-ent': 'ent-category' }, h('option', { value: '' }, '请选择分类'))),
        field('采购数量 *（1–999999 整数，同单位）', h('input', { class: 'input', type: 'number', 'data-ent': 'ent-qty', min: '1', step: '1' })),
        field('计量单位 *', h('select', { class: 'input', 'data-ent': 'ent-unit' }, ...DEMAND_UNITS.map((u) => h('option', { value: u }, u)))),
        field('预算（元/单位，必填数值，最多两位小数，≤1,000,000 元；含税口径见 E 区）', h('input', { class: 'input', type: 'number', 'data-ent': 'ent-price', min: '0.01', step: '0.01', placeholder: '例如 28.50' })),
        field('规格/详细描述（选填，≤500 字）', h('input', { class: 'input', type: 'text', 'data-ent': 'ent-description', maxlength: '500', placeholder: '规格、用途、等级说明等' }))),
    ),
    sect('A 采购主体与开票（必填）',
      h('div', { class: 'ent-grid' },
        field('采购企业名称 *（≤80 字，企业档案带入可修改）', inp('text', 'buyer.enterpriseName', { maxlength: '80' })),
        field('统一社会信用代码 *（18 位，档案带入可修改；演示格式校验）', inp('text', 'buyer.creditCode', { maxlength: '18', placeholder: '18 位数字/大写字母' })),
        field('采购联系人 *（≤30 字）', inp('text', 'buyer.contactName', { maxlength: '30' })),
        field('联系电话 *（11 位手机或含区号座机）', inp('text', 'buyer.contactPhone', { maxlength: '20', placeholder: '如 13800138000 / 021-12345678' })),
        field('收货地区/地址 *（≤100 字；与企业交付地区统一）', inp('text', 'buyer.region', { maxlength: '100', placeholder: '如 江苏省苏州市工业园区…' })),
        field('发票类型 *', h('select', { class: 'input', 'data-ent': 'buyer.invoiceType' }, ...selectOpts(INVOICE_TYPES.map((x) => ({ value: x, label: x })), '', '请选择发票类型'))),
        field('税率 *', h('select', { class: 'input', 'data-ent': 'buyer.taxRate' }, ...selectOpts(TAX_RATES.map((x) => ({ value: x, label: x })), '', '请选择税率'))),
        field('税率其他说明（税率选「其他」必填）', inp('text', 'buyer.taxRateNote', { maxlength: '30' })),
        field('开票税号（选填，≤30 字）', inp('text', 'buyer.taxNo', { maxlength: '30' })),
        field('开户信息（选填，≤100 字）', inp('text', 'buyer.bankInfo', { maxlength: '100' }))),
    ),
    sect('B 物料与质量标准（必填：执行标准类型+标准号、≥1 行质量参数且至少 1 条硬性）',
      h('div', { class: 'ent-grid' },
        field('牌号（选填，≤40 字）', inp('text', 'quality.gradeNo', { maxlength: '40' })),
        field('型号（选填，≤40 字）', inp('text', 'quality.modelNo', { maxlength: '40' })),
        field('等级（选填，≤20 字）', inp('text', 'quality.materialLevel', { maxlength: '20' })),
        field('执行标准类型 *', h('select', { class: 'input', 'data-ent': 'quality.standardType' }, ...selectOpts(STANDARD_TYPES, '', '请选择执行标准类型'))),
        field('标准号 *（1–40 字）', inp('text', 'quality.standardNo', { maxlength: '40', placeholder: '如 GB/T xxx-xxxx' }))),
      field('验收依据/封样说明（选填，≤300 字）', ta('quality.acceptanceNote', 2, 300)),
      h('div', { class: 'ent-params-head' }, h('span', { class: 'field__label' }, '关键质量参数表 *（至少 1 行、至少 1 条硬性；阈值数字须 >0，区间下限≤上限）'),
        h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-ent-action': 'add-param' }, '+ 添加参数行')),
      h('div', { class: 'ent-params', 'data-role': 'ent-params' }),
      h('p', { class: 'demand-page__hint', 'data-role': 'ent-param-hint' }, '硬性参数是认领企业必须逐项响应的项（达标/偏离+说明）；参考项可不响应。检测方法选填（≤40 字）。'),
      field('外观/颜色/气味/粒度等补充说明（选填，≤300 字）', ta('quality.appearanceNote', 2, 300)),
    ),
    sect('C 检测与认证（必填：检测报告/验收方式至少 1 项）',
      h('div', { class: 'ent-checks', 'data-ent-group': 'inspection.methods' }, ...TEST_METHODS.map((m) => h('label', { class: 'ent-check' }, h('input', { type: 'checkbox', 'data-ent': 'inspection.methods', value: m.value }), h('span', null, m.label)))),
      field('检测方式「其他」说明（选「其他」必填，≤100 字）', inp('text', 'inspection.otherNote', { maxlength: '100' })),
      field('检测项目/频次说明（选填，≤300 字）', ta('inspection.testItemsNote', 2, 300)),
      h('div', { class: 'ent-checks', 'data-ent-group': 'inspection.certifications' }, ...CERT_OPTIONS.map((m) => h('label', { class: 'ent-check' }, h('input', { type: 'checkbox', 'data-ent': 'inspection.certifications', value: m.value }), h('span', null, m.label)))),
      field('认证/检测说明（选填，≤300 字）', ta('inspection.certNote', 2, 300)),
    ),
    sect('D 交付与包装（必填：期望交期、交付地区、包装规格）',
      h('div', { class: 'ent-grid' },
        field('期望交期 *（YYYY-MM-DD，不早于今天）', inp('date', 'delivery.expectedDate')),
        field('包装规格 *（≤100 字，如 25kg/袋、纸箱×20）', inp('text', 'delivery.packaging', { maxlength: '100' })),
        field('首单数量（选填，默认=每次采购量）', inp('number', 'delivery.firstOrderQty', { min: '1', step: '1' })),
        field('月需求量（选填，正整数，同单位）', inp('number', 'delivery.monthlyQty', { min: '1', step: '1' })),
        field('年需求量（选填，正整数，同单位）', inp('number', 'delivery.yearlyQty', { min: '1', step: '1' }))),
      field('分批交付计划（选填，≤200 字）', ta('delivery.batchPlan', 2, 200)),
      field('运输/温控/防潮等要求（选填，≤200 字）', ta('delivery.transportNote', 2, 200)),
      field('产能/供应稳定性说明（选填，≤200 字）', ta('delivery.capacityNote', 2, 200)),
    ),
    sect('E 商务与结算（必填：价格口径、结算方式、报价截止时间）',
      h('div', { class: 'ent-grid' },
        field('价格口径 *（预算为含税或不含税价）', h('select', { class: 'input', 'data-ent': 'commercial.priceTaxIncluded' }, opt('', '请选择价格口径'), opt('true', '含税'), opt('false', '不含税'))),
        field('结算方式 *', h('select', { class: 'input', 'data-ent': 'commercial.settlementMethod' }, ...selectOpts(SETTLEMENT_METHODS, '', '请选择结算方式'))),
        field('结算方式补充说明（选填，≤100 字）', inp('text', 'commercial.settlementNote', { maxlength: '100' })),
        field('报价截止时间 *（须晚于当前且不晚于需求有效期）', inp('datetime-local', 'commercial.quoteDeadline')),
        field('报价有效期（选填，1–365 天）', inp('number', 'commercial.quoteValidDays', { min: '1', max: '365', step: '1' })),
        field('质保期（选填，≤30 字）', inp('text', 'commercial.warranty', { maxlength: '30' })),
        field('长期协议期限（选填，30/90/180 天或自定义 1–365 天）', inp('number', 'commercial.longTermDays', { min: '1', max: '365', step: '1', placeholder: '如 90' }))),
      h('p', { class: 'demand-page__hint' }, '发票类型/税率与 A 区统一（以 A 区选择为准，不重复填写）。'),
      field('质量违约/退换货要求（选填，≤300 字）', ta('commercial.qualityBreachNote', 2, 300)),
      field('样品/封样要求（选填，≤200 字：是否寄样、免费/付费、是否退回、封样保管）', ta('commercial.sampleNote', 2, 200)),
      field('验厂/保密/ESG 等要求（选填，≤200 字）', ta('commercial.auditEsgNote', 2, 200)),
    ),
    sect('F 技术附件（选填：最多 3 个、每个 ≤1MB；PDF/DOC/DOCX/XLS/XLSX/PNG/JPG/JPEG；本地演示保存为 dataURL，不上传后端）',
      h('label', { class: 'field' }, h('span', { class: 'field__label' }, '添加技术规格书/图纸/质检格式等附件（可多选）'),
        h('input', { class: 'input', type: 'file', multiple: 'multiple', accept: '.pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg', 'data-ent-file': 'attachments' })),
      h('div', { class: 'ent-attach-msg demand-page__hint', 'data-role': 'ent-attach-msg', 'aria-live': 'polite' }),
      h('div', { class: 'ent-attachments', 'data-role': 'ent-attachments' }),
      field('技术附件说明（选填，≤300 字；AI 仅可解析说明文字，不生成真实附件/证书）', ta('attachmentNotes', 2, ENTERPRISE_LIMITS.attachmentNotesMax)),
    ),
  );
}

/**
 * 挂载企业表单控制器：绑定输入、参数行、附件选择（FileReader → dataURL）、读取/回填。
 * options: { initial: draftPayload|{enterpriseDemand}, profile: enterpriseProfile, onChange }
 */
export function mountEnterpriseForm(host, options = {}) {
  const root = qs('[data-role="ent-form"]', host || document);
  if (!root) return null;
  const initial = options.initial || {};
  const initialEdm = normalizeEnterpriseDemand(initial.enterpriseDemand || initial || {});
  const profile = options.profile || null;
  if (profile) {
    const b = initialEdm.buyer;
    if (!b.enterpriseName) b.enterpriseName = profile.enterpriseName || '';
    if (!b.creditCode) b.creditCode = profile.creditCode || '';
    if (!b.contactName) b.contactName = profile.contactName || '';
    if (!b.contactPhone) b.contactPhone = profile.contactPhone || '';
    if (!b.invoiceType) b.invoiceType = profile.invoiceType || '';
    if (!b.taxRate) b.taxRate = profile.taxRate || '';
    if (!b.taxRateNote) b.taxRateNote = profile.taxRateNote || '';
    if (!b.taxNo) b.taxNo = profile.taxNo || '';
    if (!b.bankInfo) b.bankInfo = profile.bankInfo || '';
    if (!b.region && !initialEdm.delivery.region) { b.region = profile.region || ''; initialEdm.delivery.region = b.region; }
  }
  if (!initialEdm.buyer.region && initialEdm.delivery.region) initialEdm.buyer.region = initialEdm.delivery.region;
  const initialParams = Array.isArray(initialEdm.quality.parameters) ? initialEdm.quality.parameters.map((p) => ({ ...p, threshold: p.threshold === null || p.threshold === undefined ? '' : String(p.threshold), min: p.min === null || p.min === undefined ? '' : String(p.min), max: p.max === null || p.max === undefined ? '' : String(p.max) })) : [];
  const state = { params: initialParams, attachments: initialEdm.attachments.map((a) => ({ ...a })), reading: 0 };
  // 参数表即使为空也从 0 行开始，由用户点击添加（缺失清单/校验会阻止发布）；AI 草稿已有行则回填
  const paramsHost = qs('[data-role="ent-params"]', root);
  const attachHost = qs('[data-role="ent-attachments"]', root);
  const attachMsg = qs('[data-role="ent-attach-msg"]', root);
  const fileInput = qs('[data-ent-file="attachments"]', root);

  const setVal = (name, value) => { const node = qs('[data-ent="' + name + '"]', root); if (node && value !== undefined && value !== null) node.value = String(value); };
  const setChecks = (name, values) => { qsa('[data-ent="' + name + '"]', root).forEach((node) => { if (node.type === 'checkbox') node.checked = (values || []).indexOf(node.value) >= 0; }); };
  const apply = (edm, base) => {
    const b = edm.buyer; const q = edm.quality; const i = edm.inspection; const d = edm.delivery; const c = edm.commercial;
    setVal('buyer.enterpriseName', b.enterpriseName); setVal('buyer.creditCode', b.creditCode); setVal('buyer.contactName', b.contactName); setVal('buyer.contactPhone', b.contactPhone);
    setVal('buyer.region', b.region || d.region); setVal('buyer.invoiceType', b.invoiceType); setVal('buyer.taxRate', b.taxRate); setVal('buyer.taxRateNote', b.taxRateNote); setVal('buyer.taxNo', b.taxNo); setVal('buyer.bankInfo', b.bankInfo);
    setVal('quality.gradeNo', q.gradeNo); setVal('quality.modelNo', q.modelNo); setVal('quality.materialLevel', q.materialLevel); setVal('quality.standardType', q.standardType); setVal('quality.standardNo', q.standardNo); setVal('quality.acceptanceNote', q.acceptanceNote); setVal('quality.appearanceNote', q.appearanceNote);
    setChecks('inspection.methods', i.methods); setVal('inspection.otherNote', i.otherNote); setVal('inspection.testItemsNote', i.testItemsNote); setChecks('inspection.certifications', i.certifications); setVal('inspection.certNote', i.certNote);
    setVal('delivery.expectedDate', d.expectedDate || (base && base.deliveryDeadline ? new Date(base.deliveryDeadline).toISOString().slice(0, 10) : '')); setVal('delivery.packaging', d.packaging); setVal('delivery.firstOrderQty', d.firstOrderQty === null ? '' : d.firstOrderQty); setVal('delivery.monthlyQty', d.monthlyQty === null ? '' : d.monthlyQty); setVal('delivery.yearlyQty', d.yearlyQty === null ? '' : d.yearlyQty); setVal('delivery.batchPlan', d.batchPlan); setVal('delivery.transportNote', d.transportNote); setVal('delivery.capacityNote', d.capacityNote);
    setVal('commercial.priceTaxIncluded', c.priceTaxIncluded === true ? 'true' : (c.priceTaxIncluded === false ? 'false' : ''));
    setVal('commercial.settlementMethod', c.settlementMethod); setVal('commercial.settlementNote', c.settlementNote);
    const qd = typeof c.quoteDeadline === 'number' && Number.isFinite(c.quoteDeadline) ? (() => { const dt = new Date(c.quoteDeadline); return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0') + 'T' + String(dt.getHours()).padStart(2, '0') + ':' + String(dt.getMinutes()).padStart(2, '0'); })() : String(c.quoteDeadline || '');
    setVal('commercial.quoteDeadline', qd); setVal('commercial.quoteValidDays', c.quoteValidDays === null ? '' : c.quoteValidDays); setVal('commercial.warranty', c.warranty); setVal('commercial.qualityBreachNote', c.qualityBreachNote); setVal('commercial.sampleNote', c.sampleNote); setVal('commercial.longTermDays', c.longTermDays === null ? '' : c.longTermDays); setVal('commercial.auditEsgNote', c.auditEsgNote);
    setVal('attachmentNotes', edm.attachmentNotes);
  };

  const renderParams = () => {
    if (!paramsHost) return;
    clear(paramsHost);
    if (!state.params.length) { paramsHost.appendChild(h('p', { class: 'demand-page__hint', 'data-role': 'ent-params-empty' }, '尚未添加质量参数行：请点击「+ 添加参数行」至少添加 1 条硬性参数（参数名+判定方向+阈值>0+单位）。')); return; }
    state.params.forEach((p, index) => {
      const dir = p.direction || 'gte';
      const row = h('div', { class: 'ent-param-row', 'data-param-row': String(index), 'data-role': 'ent-param-row' },
        h('input', { class: 'input', type: 'text', 'data-param': 'name', maxlength: String(ENTERPRISE_LIMITS.paramNameMax), placeholder: '参数名*（如 纯度）', value: p.name || '' }),
        h('select', { class: 'input', 'data-param': 'direction', title: '判定方向' }, ...PARAM_DIRECTIONS.map((x) => opt(x.value, x.label, x.value === dir))),
        dir === 'range'
          ? h('span', { class: 'ent-param-range' }, h('input', { class: 'input', type: 'number', step: 'any', 'data-param': 'min', placeholder: '下限*', value: p.min === undefined || p.min === null ? '' : String(p.min) }), h('span', null, '~'), h('input', { class: 'input', type: 'number', step: 'any', 'data-param': 'max', placeholder: '上限*', value: p.max === undefined || p.max === null ? '' : String(p.max) }))
          : h('input', { class: 'input', type: 'number', step: 'any', 'data-param': 'threshold', placeholder: '阈值*（>0）', value: p.threshold === undefined || p.threshold === null ? '' : String(p.threshold) }),
        h('input', { class: 'input', type: 'text', 'data-param': 'unit', maxlength: String(ENTERPRISE_LIMITS.paramUnitMax), placeholder: '单位*（如 %）', value: p.unit || '' }),
        h('input', { class: 'input', type: 'text', 'data-param': 'method', maxlength: String(ENTERPRISE_LIMITS.paramMethodMax), placeholder: '检测方法（选填）', value: p.method || '' }),
        h('select', { class: 'input', 'data-param': 'hardness', title: '硬性/参考' }, opt('', '硬性/参考*', !p.hardness), ...HARDNESS.map((x) => opt(x.value, x.label, x.value === p.hardness))),
        h('button', { type: 'button', class: 'btn btn--sm btn--ghost text-danger', 'data-ent-action': 'remove-param', 'data-index': String(index) }, '删除'),
      );
      paramsHost.appendChild(row);
    });
  };
  const renderAttachments = () => {
    if (!attachHost) return;
    clear(attachHost);
    if (!state.attachments.length) { attachHost.appendChild(h('p', { class: 'demand-page__hint', 'data-role': 'ent-attach-empty' }, '暂无附件。支持最多 3 个、单个 ≤1MB 的 PDF/DOC/DOCX/XLS/XLSX/PNG/JPG/JPEG 本地文件。')); return; }
    state.attachments.forEach((a, index) => {
      const kind = attachmentTypeOf(a.name, a.type);
      attachHost.appendChild(h('div', { class: 'ent-attach-row', 'data-role': 'ent-attachment-row', 'data-index': String(index) },
        h('span', { class: 'tag tag--info' }, kind.ok ? kind.label : '附件'),
        h('span', { class: 'ent-attach-name' }, a.name),
        h('span', { class: 'demand-card__meta' }, fmtSize(a.size)),
        h('input', { class: 'input', type: 'text', 'data-att-note': String(index), maxlength: String(ENTERPRISE_LIMITS.attachmentNoteMax), placeholder: '说明（选填，≤50 字）', value: a.note || '' }),
        h('button', { type: 'button', class: 'btn btn--sm btn--ghost text-danger', 'data-ent-action': 'remove-attachment', 'data-index': String(index) }, '移除')));
    });
  };
  const showAttachMsg = (text, error) => { if (!attachMsg) return; attachMsg.textContent = text || ''; attachMsg.classList.toggle('ent-attach-msg--error', Boolean(error)); if (text && error) toast.error(text); else if (text) toast.success(text); };

  const onFileChange = () => {
    const files = Array.from((fileInput && fileInput.files) || []);
    if (!files.length) return;
    const msgs = [];
    let accepted = 0;
    files.forEach((file) => {
      const check = validateAttachmentFile(file, state.attachments.length);
      if (!check.ok) { msgs.push(check.message); toast.error(check.message); return; }
      accepted += 1; state.reading += 1;
      const reader = new FileReader();
      reader.onload = () => {
        state.reading -= 1;
        state.attachments.push({ id: 'ATT' + Date.now() + '-' + (state.attachments.length + 1), name: file.name, type: file.type || check.kind.mime, size: file.size, note: '', dataUrl: String(reader.result || ''), uploadedAt: Date.now() });
        renderAttachments(); showAttachMsg(msgs.concat(['已添加附件「' + file.name + '」，本地演示保存；可填写说明或移除']).join('；'), false);
        if (typeof options.onChange === 'function') options.onChange();
      };
      reader.onerror = () => { state.reading -= 1; const m = '读取附件「' + file.name + '」失败，未添加（不影响其他字段）'; toast.error(m); showAttachMsg(m, true); };
      reader.readAsDataURL(file);
    });
    if (fileInput) fileInput.value = '';
    if (msgs.length && accepted === 0) showAttachMsg(msgs.join('；'), true);
  };

  const onInput = (event) => {
    const t = event.target;
    if (!t) return;
    if (t.dataset && t.dataset.param && t.closest('[data-param-row]')) {
      const row = t.closest('[data-param-row]'); const index = Number(row.dataset.paramRow); const key = t.dataset.param;
      if (!state.params[index]) return;
      state.params[index] = { ...state.params[index], [key]: t.value };
      if (key === 'direction') renderParams();
      if (typeof options.onChange === 'function') options.onChange();
      return;
    }
    if (t.dataset && t.dataset.attNote !== undefined) {
      const idx = Number(t.dataset.attNote); if (state.attachments[idx]) state.attachments[idx].note = t.value;
      return;
    }
    if (typeof options.onChange === 'function') options.onChange();
  };

  const onClick = (event) => {
    const btn = event.target && event.target.closest ? event.target.closest('[data-ent-action]') : null;
    if (!btn) return;
    const action = btn.dataset.entAction;
    if (action === 'add-param') {
      if (state.params.length >= ENTERPRISE_LIMITS.paramRowsMax) { toast.error('质量参数最多 ' + ENTERPRISE_LIMITS.paramRowsMax + ' 行'); return; }
      state.params.push({ name: '', direction: 'gte', threshold: '', min: '', max: '', unit: '', method: '', hardness: 'hard' });
      renderParams();
    } else if (action === 'remove-param') {
      const idx = Number(btn.dataset.index); if (Number.isInteger(idx)) { state.params.splice(idx, 1); renderParams(); if (typeof options.onChange === 'function') options.onChange(); }
    } else if (action === 'remove-attachment') {
      const idx = Number(btn.dataset.index); if (Number.isInteger(idx)) { state.attachments.splice(idx, 1); renderAttachments(); showAttachMsg('已移除附件', false); }
    }
  };

  const onChange = (event) => { if (event.target === fileInput) onFileChange(); else onInput(event); };
  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);
  root.addEventListener('click', onClick);
  apply(initialEdm, initial);
  renderParams();
  renderAttachments();

  const val = (name) => { const n = qs('[data-ent="' + name + '"]', root); return n ? String(n.value || '').trim() : ''; };
  const numVal = (name) => { const v = val(name); if (v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : v; };
  const checks = (name) => qsa('[data-ent="' + name + '"]', root).filter((n) => n.type === 'checkbox' && n.checked).map((n) => n.value);
  /** 读取表单 → { base: 通用字段, enterpriseDemand: 规整后企业结构 } */
  const read = () => {
    const rawParams = state.params.map((p) => {
      const dir = p.direction || '';
      return { name: p.name, direction: dir, threshold: dir === 'range' ? null : (p.threshold === '' || p.threshold === undefined ? null : Number(p.threshold)), min: dir === 'range' ? (p.min === '' || p.min === undefined ? null : Number(p.min)) : null, max: dir === 'range' ? (p.max === '' || p.max === undefined ? null : Number(p.max)) : null, unit: p.unit, method: p.method, hardness: p.hardness };
    });
    const priceTaxRaw = val('commercial.priceTaxIncluded');
    const raw = {
      buyer: { enterpriseName: val('buyer.enterpriseName'), creditCode: val('buyer.creditCode').toUpperCase(), contactName: val('buyer.contactName'), contactPhone: val('buyer.contactPhone'), region: val('buyer.region'), invoiceType: val('buyer.invoiceType'), taxRate: val('buyer.taxRate'), taxRateNote: val('buyer.taxRateNote'), taxNo: val('buyer.taxNo'), bankInfo: val('buyer.bankInfo') },
      quality: { gradeNo: val('quality.gradeNo'), modelNo: val('quality.modelNo'), materialLevel: val('quality.materialLevel'), standardType: val('quality.standardType'), standardNo: val('quality.standardNo'), acceptanceNote: val('quality.acceptanceNote'), appearanceNote: val('quality.appearanceNote'), parameters: rawParams },
      inspection: { methods: checks('inspection.methods'), otherNote: val('inspection.otherNote'), testItemsNote: val('inspection.testItemsNote'), certifications: checks('inspection.certifications'), certNote: val('inspection.certNote') },
      delivery: { expectedDate: val('delivery.expectedDate'), region: val('buyer.region'), packaging: val('delivery.packaging'), firstOrderQty: numVal('delivery.firstOrderQty'), monthlyQty: numVal('delivery.monthlyQty'), yearlyQty: numVal('delivery.yearlyQty'), batchPlan: val('delivery.batchPlan'), transportNote: val('delivery.transportNote'), capacityNote: val('delivery.capacityNote') },
      commercial: { priceTaxIncluded: priceTaxRaw === 'true' ? true : (priceTaxRaw === 'false' ? false : null), taxRate: val('buyer.taxRate'), invoiceType: val('buyer.invoiceType'), settlementMethod: val('commercial.settlementMethod'), settlementNote: val('commercial.settlementNote'), quoteDeadline: val('commercial.quoteDeadline'), quoteValidDays: numVal('commercial.quoteValidDays'), warranty: val('commercial.warranty'), qualityBreachNote: val('commercial.qualityBreachNote'), sampleNote: val('commercial.sampleNote'), longTermDays: numVal('commercial.longTermDays'), auditEsgNote: val('commercial.auditEsgNote') },
      attachments: state.attachments.map((a) => ({ ...a, note: a.note || '' })), attachmentNotes: val('attachmentNotes'),
    };
    const enterpriseDemand = normalizeEnterpriseDemand(raw);
    return { enterpriseDemand, rawParams, base: { title: val('ent-title'), description: val('ent-description'), categoryId: val('ent-category'), qty: numVal('ent-qty'), price: numVal('ent-price'), unit: val('ent-unit'), region: raw.buyer.region } };
  };
  /** 将外部解析结果（如企业专业版 AI 文本）回填到当前企业表单：只填表，不保存、不发布；保留用户已选附件（若草稿未带附件） */
  const loadDraft = (draft = {}) => {
    const edm = normalizeEnterpriseDemand(draft.enterpriseDemand || draft || {});
    if (profile) {
      const b = edm.buyer;
      if (!b.enterpriseName) b.enterpriseName = profile.enterpriseName || '';
      if (!b.creditCode) b.creditCode = profile.creditCode || '';
      if (!b.contactName) b.contactName = profile.contactName || '';
      if (!b.contactPhone) b.contactPhone = profile.contactPhone || '';
      if (!b.invoiceType) b.invoiceType = profile.invoiceType || '';
      if (!b.taxRate) b.taxRate = profile.taxRate || '';
      if (!b.taxRateNote) b.taxRateNote = profile.taxRateNote || '';
      if (!b.taxNo) b.taxNo = profile.taxNo || '';
      if (!b.bankInfo) b.bankInfo = profile.bankInfo || '';
      if (!b.region && !edm.delivery.region) { b.region = profile.region || ''; edm.delivery.region = b.region; }
    }
    if (!edm.buyer.region && edm.delivery.region) edm.buyer.region = edm.delivery.region;
    state.params = (edm.quality.parameters || []).map((p) => ({ ...p, threshold: p.threshold === null || p.threshold === undefined ? '' : String(p.threshold), min: p.min === null || p.min === undefined ? '' : String(p.min), max: p.max === null || p.max === undefined ? '' : String(p.max) }));
    if (Array.isArray(edm.attachments) && edm.attachments.length) state.attachments = edm.attachments.map((a) => ({ ...a }));
    apply(edm, draft);
    setVal('ent-title', draft.title || ''); setVal('ent-description', draft.description || '');
    setVal('ent-qty', draft.targetQty !== undefined && draft.targetQty !== null ? draft.targetQty : (draft.qty !== undefined && draft.qty !== null ? draft.qty : ''));
    setVal('ent-unit', draft.targetUnit || draft.unit || '件');
    const priceCents = draft.targetPriceCents !== undefined && draft.targetPriceCents !== null ? draft.targetPriceCents : draft.budgetCents;
    setVal('ent-price', priceCents ? (Number(priceCents) / 100).toFixed(2) : '');
    const catSel = qs('[data-ent="ent-category"]', root);
    const wanted = String(draft.categoryName || '').trim();
    if (catSel && wanted) { const hit = Array.from(catSel.options || []).find((o) => o.value && (o.textContent.trim() === wanted || o.value === wanted)); if (hit) catSel.value = hit.value; }
    renderParams(); renderAttachments();
  };
  return {
    root,
    loadDraft,
    read,
    getAttachments: () => state.attachments.map((a) => ({ ...a })),
    getPendingReads: () => state.reading,
    dispose: () => { root.removeEventListener('input', onInput); root.removeEventListener('change', onChange); root.removeEventListener('click', onClick); },
  };
}

export default { renderEnterpriseFormShell, mountEnterpriseForm, validateAttachmentFile };
