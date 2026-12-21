/** 个人中心 · 身份与企业认证面板（task-75） */
import { h, qs, qsa } from '../core/dom.js';
import identityApi from '../api/identity-api.js';
import identityBanner from './identity-banner.js';
import toast from './toast.js';

const INVOICE = ['增值税专用发票', '增值税普通发票', '电子普通发票', '其他'];
const CERTS = [['ISO9001', 'ISO9001'], ['ISO14001', 'ISO14001'], ['ISO45001', 'ISO45001'], ['industryLicense', '行业生产许可证'], ['other', '其他']];
const inp = (name, attrs = {}) => h('input', { class: 'input', 'data-cert-field': name, ...attrs });
const field = (label, control) => h('label', { class: 'field' }, h('span', { class: 'field__label' }, label), control);

export function render() {
  return h('section', { class: 'card identity-panel', id: 'identity-section', 'data-role': 'identity-panel' },
    h('div', { class: 'section__head' }, h('h2', { class: 'section__title' }, '身份与企业认证（演示）')),
    identityBanner.render(),
    h('p', { class: 'demand-page__hint' }, '复用现有企业档案/供货资质：生产经理（既有供货企业）预认证，可直接一键切换企业；普通账号填写下方「企业认证（演示）」后即可切换企业。采购认证不要求生产许可证；供货商品/认领需求仍需具备供货资质（既有供应商或演示勾选供货资质）。切换身份只改身份字段，不动已发布商品/需求/订单/草稿/认领记录。认证仅本机演示，不联网核验工商/征信/许可证。'),
    h('div', { class: 'ent-grid identity-cert-form', 'data-role': 'identity-cert-form' },
      field('企业名称 *（2–80 字）', inp('enterpriseName', { type: 'text', maxlength: '80', placeholder: '例如 示例采购有限公司' })),
      field('统一社会信用代码 *（18 位数字/大写字母；演示格式校验）', inp('creditCode', { type: 'text', maxlength: '18', placeholder: '18 位，例如 91310000XXXXXXXXXX' })),
      field('营业执照（本地文件/图片，选填；与下方说明至少填一项）', h('input', { class: 'input', type: 'file', 'data-cert-file': 'license', accept: '.png,.jpg,.jpeg,.pdf' })),
      field('营业执照说明（选填；或填执照号/说明，≤200 字）', inp('licenseNote', { type: 'text', maxlength: '200', placeholder: '例如 已上传营业执照副本（演示，不联网核验）' })),
      field('企业联系人 *（≤30 字）', inp('contactName', { type: 'text', maxlength: '30' })),
      field('联系电话 *（11 位手机或含区号座机）', inp('contactPhone', { type: 'text', maxlength: '20' })),
      field('开票发票类型 *', h('select', { class: 'input', 'data-cert-field': 'invoiceType' }, h('option', { value: '' }, '请选择发票类型'), ...INVOICE.map((x) => h('option', { value: x }, x)))),
      field('开票税率（演示默认 13%）', inp('taxRate', { type: 'text', maxlength: '10', value: '13%' })),
      field('开票税号（选填，≤30 字）', inp('taxNo', { type: 'text', maxlength: '30' })),
      field('开户信息（选填，≤100 字）', inp('bankInfo', { type: 'text', maxlength: '100' })),
      field('常用收货地区（选填，≤100 字）', inp('region', { type: 'text', maxlength: '100' }))),
    h('label', { class: 'ent-check' }, h('input', { type: 'checkbox', 'data-cert-field': 'supplyQualified' }), h('span', null, '演示：同时具备供货资质（用于认领/供货；采购认证可不勾，不影响发布企业需求）')),
    h('div', { class: 'ent-checks', 'data-role': 'identity-cert-certs' }, ...CERTS.map(([value, label]) => h('label', { class: 'ent-check' }, h('input', { type: 'checkbox', 'data-cert-field': 'certifications', value }), h('span', null, label)))),
    h('div', { class: 'demand-form__actions' },
      h('button', { type: 'button', class: 'btn btn--md btn--primary', 'data-action': 'submit-cert' }, '提交演示企业认证并切换为企业身份'),
      h('button', { type: 'button', class: 'btn btn--md btn--secondary', 'data-action': 'identity-switch-personal' }, '切换为个人身份'),
      h('button', { type: 'button', class: 'btn btn--md btn--secondary', 'data-action': 'identity-switch-enterprise' }, '切换为企业身份')),
    h('div', { class: 'demand-ai__messages', 'data-role': 'identity-cert-msg', 'aria-live': 'polite' }));
}

export function mount(el) {
  const root = qs('[data-role="identity-panel"]', el);
  if (!root) return () => {};
  const bannerOff = identityBanner.mount(root, {});
  const val = (name) => { const n = qs('[data-cert-field="' + name + '"]', root); return n ? String(n.value || '').trim() : ''; };
  const msg = (text) => { const box = qs('[data-role="identity-cert-msg"]', root); if (box) box.textContent = text; };
  const refresh = () => {
    const res = identityApi.getIdentity(); if (!res.ok) return;
    const d = res.data; const p = d.enterprise.profile;
    if (d.identity === 'enterprise') { msg('已切换为企业身份' + (d.enterprise.certified ? '（已认证' + (d.enterprise.supplyQualified ? ' · 供货资质可认领' : ' · 采购认证') + '）' : '') + '；可发布企业需求，发个人内容请切回个人。'); return; }
    if (p) {
      msg(d.enterprise.certified ? '企业认证已通过（演示），可点击「切换为企业身份」。' : '');
      // 不自动覆盖已填内容；仅当为空时回填档案
      const fill = (name, v) => { const n = qs('[data-cert-field="' + name + '"]', root); if (n && !n.value && v) n.value = v; };
      fill('enterpriseName', p.enterpriseName); fill('creditCode', p.creditCode); fill('contactName', p.contactName); fill('contactPhone', p.contactPhone); fill('licenseNote', p.licenseNote); fill('taxNo', p.taxNo); fill('bankInfo', p.bankInfo); fill('region', p.region);
      const inv = qs('[data-cert-field="invoiceType"]', root); if (inv && !inv.value && p.invoiceType) inv.value = p.invoiceType;
      const sq = qs('[data-cert-field="supplyQualified"]', root); if (sq && p.supplyQualified) sq.checked = true;
      qsa('[data-cert-field="certifications"]', root).forEach((n) => { if ((p.certifications || []).indexOf(n.value) >= 0) n.checked = true; });
    }
  };
  let licenseFile = null;
  const onFile = (event) => {
    const file = event.target && event.target.files && event.target.files[0];
    if (!file) { licenseFile = null; return; }
    if (file.size > 1048576) { toast.error('营业执照文件需 ≤1MB（演示仅记录文件名/大小）'); event.target.value = ''; licenseFile = null; return; }
    licenseFile = { name: file.name, type: file.type || '', size: file.size };
    const note = qs('[data-cert-field="licenseNote"]', root); if (note && !note.value) note.value = '已选择本地营业执照文件：' + file.name + '（演示仅记录文件名，不上传）';
  };
  const onClick = (event) => {
    const btn = event.target && event.target.closest ? event.target.closest('[data-action]') : null;
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'submit-cert') {
      const certifications = qsa('[data-cert-field="certifications"]', root).filter((n) => n.checked).map((n) => n.value);
      const res = identityApi.submitEnterpriseCertification({
        enterpriseName: val('enterpriseName'), creditCode: val('creditCode'), licenseNote: val('licenseNote'), licenseName: licenseFile ? licenseFile.name : '', licenseFile,
        contactName: val('contactName'), contactPhone: val('contactPhone'), invoiceType: val('invoiceType'), taxRate: val('taxRate') || '13%', taxNo: val('taxNo'), bankInfo: val('bankInfo'), region: val('region'),
        supplyQualified: Boolean(qs('[data-cert-field="supplyQualified"]', root) && qs('[data-cert-field="supplyQualified"]', root).checked), certifications,
      });
      if (!res.ok) { msg('✗ ' + res.error.message); toast.error(res.error.message); return; }
      const sw = identityApi.switchIdentity('enterprise');
      if (!sw.ok) { msg('认证已通过，但切换失败：' + sw.error.message); toast.error(sw.error.message); return; }
      refresh();
      const cur = qs('[data-role="identity-current"]', root); if (cur) cur.textContent = '当前身份：企业身份（已认证' + (sw.data.enterprise.supplyQualified ? ' · 供货资质：可认领' : ' · 采购认证') + '）';
      qsa('[data-action="identity-switch-personal"]', root).forEach((b) => { b.disabled = false; });
      qsa('[data-action="identity-switch-enterprise"]', root).forEach((b) => { b.disabled = true; });
      toast.success('企业认证通过（演示），已切换为企业身份');
      return;
    }
    if (action === 'identity-switch-personal' || action === 'identity-switch-enterprise') {
      // banner 自己挂了同样动作；此处仅在 profile 面板重复按钮时兜底（banner 内按钮事件冒泡会到 banner 的 root 已处理，不重复执行）
      if (btn.closest('[data-role="identity-banner"]')) return;
      const target = action === 'identity-switch-enterprise' ? 'enterprise' : 'personal';
      const res = identityApi.switchIdentity(target);
      if (!res.ok) { toast.error(res.error.message); return; }
      refresh();
      toast.success(target === 'enterprise' ? '已切换为企业身份' : '已切换为个人身份');
    }
  };
  const onChange = (event) => { if (event.target && event.target.matches && event.target.matches('[data-cert-file="license"]')) onFile(event); };
  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  refresh();
  return () => { bannerOff(); root.removeEventListener('click', onClick); root.removeEventListener('change', onChange); };
}

export default { render, mount };
