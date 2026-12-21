/** 身份切换条（个人 / 企业认证）· 复用组件（task-75） */
import { h, qs, clear } from '../core/dom.js';
import identityApi from '../api/identity-api.js';
import toast from './toast.js';

export function render(options = {}) {
  const compact = options && options.compact === true;
  return h('div', { class: 'identity-banner card' + (compact ? ' identity-banner--compact' : ''), 'data-role': 'identity-banner' },
    h('span', { class: 'identity-banner__label', 'data-role': 'identity-current' }, '当前身份：加载中…'),
    h('span', { class: 'identity-banner__hint', 'data-role': 'identity-hint' }, ''),
    h('div', { class: 'identity-banner__actions' },
      h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'identity-switch-personal' }, '切换为个人'),
      h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'identity-switch-enterprise' }, '切换为企业'),
      h('a', { class: 'btn btn--sm btn--ghost', href: '#/profile' }, '企业认证 / 身份管理')));
}

export function mount(host, options = {}) {
  const root = qs('[data-role="identity-banner"]', host || document);
  if (!root) return () => {};
  let disposed = false;
  const compact = Boolean(options && options.compact);
  const paint = () => {
    const res = identityApi.getIdentity();
    if (!res.ok) { const cur = qs('[data-role="identity-current"]', root); if (cur) cur.textContent = '当前身份：未登录'; return; }
    const d = res.data;
    const cur = qs('[data-role="identity-current"]', root);
    const hint = qs('[data-role="identity-hint"]', root);
    if (cur) cur.textContent = '当前身份：' + (d.identity === 'enterprise' ? '企业身份' : '个人身份') + (d.identity === 'enterprise' ? (d.enterprise.certified ? '（已认证' + (d.enterprise.supplyQualified ? ' · 供货资质：可认领' : ' · 采购认证') + '）' : '（未认证）') : '');
    if (hint) hint.textContent = compact
      ? (d.identity === 'enterprise' ? '可发：企业需求' + (d.enterprise.supplyQualified ? '、认领响应；发个人内容请切回个人' : '（采购认证）；发个人内容请切回个人') : '可发：闲置、个人需求；发企业需求需先认证并切换企业')
      : (d.identity === 'enterprise' ? '可发布企业需求/企业商品；具备供货资质的企业可认领并逐项响应；发个人内容请切回个人。' : '可发布闲置与个人需求；发企业需求请先完成企业认证并切换企业身份。');
    const btnP = qs('[data-action="identity-switch-personal"]', root); const btnE = qs('[data-action="identity-switch-enterprise"]', root);
    if (btnP) btnP.disabled = d.identity === 'personal';
    if (btnE) btnE.disabled = d.identity === 'enterprise' || !d.enterprise.certified;
    if (btnE) btnE.textContent = d.enterprise.certified ? '切换为企业' : '需先企业认证';
  };
  const onClick = (event) => {
    const btn = event.target && event.target.closest ? event.target.closest('[data-action]') : null;
    if (!btn) return;
    const action = btn.dataset.action;
    if (action !== 'identity-switch-personal' && action !== 'identity-switch-enterprise') return;
    const target = action === 'identity-switch-enterprise' ? 'enterprise' : 'personal';
    const res = identityApi.switchIdentity(target);
    if (!res.ok) {
      toast.error(res.error.message);
      if (res.error.code === 'IDENTITY_ENTERPRISE_NOT_CERTIFIED') window.location.hash = '#/profile';
      return;
    }
    paint();
    toast.success(target === 'enterprise' ? '已切换为企业身份' : '已切换为个人身份');
    if (typeof options.onChanged === 'function') options.onChanged(res.data);
    else window.location.reload();
  };
  root.addEventListener('click', onClick);
  paint();
  return () => { disposed = true; root.removeEventListener('click', onClick); };
}

export default { render, mount };
