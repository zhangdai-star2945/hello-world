/**
 * 收货地址管理（#/addresses）
 * 列表（标签 / 企业名 · 姓名 / 脱敏手机 / 地址 / 默认徽标）+ 新增 / 编辑 / 删除 / 设为默认
 */
import { h, qs, clear } from '../core/dom.js';
import addressApi from '../api/address-api.js';
import emptyState from '../components/empty-state.js';
import toast from '../components/toast.js';
import modal from '../components/modal.js';
import { renderField as renderAddressField } from '../components/field.js';
import { ADDRESS_TAGS, displayNameOf, maskedOf } from '../core/address-book.js';

function formFields(address) {
  const item = address || {};
  const nameField = renderAddressField({ name: 'name', label: '收货人', value: item.name || '', maxlength: 12, required: true });
  const phoneField = renderAddressField({ name: 'phone', label: '手机号', type: 'tel', inputmode: 'numeric', value: item.phone || '', maxlength: 11, required: true });
  const addressField = renderAddressField({ name: 'address', label: '详细地址', type: 'textarea', value: item.address || '', maxlength: 60, required: true });
  const companyField = renderAddressField({ name: 'companyName', label: '企业名称（选填）', value: item.companyName || '', maxlength: 40 });
  const tagSelect = h('select', { class: 'input', 'data-field': 'tag' },
    ...ADDRESS_TAGS.map((tag) => h('option', { value: tag, selected: (item.tag || '家') === tag }, tag)));
  const content = h('div', { class: 'address-form' },
    nameField, phoneField, addressField,
    h('label', { class: 'field' }, h('span', { class: 'field__label' }, '标签'), tagSelect),
    companyField);
  const read = () => ({
    name: qs('[data-field="name"]', content).value,
    phone: qs('[data-field="phone"]', content).value,
    address: qs('[data-field="address"]', content).value,
    tag: qs('[data-field="tag"]', content).value,
    companyName: qs('[data-field="companyName"]', content).value,
  });
  return { content, read };
}

function rowNode(address) {
  return h(
    'article',
    { class: 'address-row', 'data-role': 'address-row', dataset: { id: address.id } },
    h('div', { class: 'address-row__head' },
      h('span', { class: 'tag tag--info' }, address.tag),
      h('strong', { class: 'address-row__name', 'data-role': 'address-name' }, displayNameOf(address)),
      h('span', { class: 'address-row__phone', 'data-role': 'address-phone' }, maskedOf(address)),
      address.isDefault ? h('span', { class: 'tag tag--success', 'data-role': 'address-default' }, '默认') : null),
    h('p', { class: 'address-row__detail' }, address.address),
    h('div', { class: 'address-row__actions' },
      address.isDefault ? null : h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'set-default', 'data-id': address.id }, '设为默认'),
      h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'edit', 'data-id': address.id }, '编辑'),
      h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'delete', 'data-id': address.id }, '删除')),
  );
}

export function render() {
  return h('div', { class: 'page__content address-page' },
    h('section', { class: 'card' },
      h('div', { class: 'section__head' },
        h('h1', { class: 'section__title' }, '收货地址'),
        h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'create' }, '＋ 新增地址')),
      h('p', { class: 'address-page__hint' }, '最多 10 条，有且仅有一条默认地址；个人与企业账号都可以保存多条。'),
      h('div', { class: 'address-list', 'data-role': 'address-list' }, h('div', { class: 'skeleton skeleton--row' }))));
}

export function mount(el) {
  let disposed = false;
  const host = qs('[data-role="address-list"]', el);
  let cache = [];

  const load = async () => {
    const result = await addressApi.listAddresses();
    if (disposed || !host) return;
    clear(host);
    if (!result.ok) {
      host.appendChild(emptyState.render({ icon: '📍', title: '加载失败', desc: result.error.message }));
      return;
    }
    cache = result.data.list;
    if (!cache.length) {
      host.appendChild(emptyState.render({ icon: '📍', title: '还没有收货地址', desc: '点右上角「＋ 新增地址」添加第一条。' }));
      return;
    }
    cache.forEach((item) => host.appendChild(rowNode(item)));
  };

  const openForm = async (address) => {
    const { content, read } = formFields(address);
    const confirmed = await modal.confirm({
      title: address ? '编辑地址' : '新增地址',
      content,
      confirmText: '保存',
      cancelText: '取消',
    });
    if (disposed || !confirmed) return;
    const payload = read();
    const result = address ? await addressApi.updateAddress(address.id, payload) : await addressApi.createAddress(payload);
    if (disposed) return;
    if (!result.ok) return toast.error(result.error.message);
    toast.success(address ? '地址已更新' : '地址已添加');
    return load();
  };

  const onClick = async (event) => {
    if (event.target.closest('[data-action="create"]')) return openForm(null);
    const editor = event.target.closest('[data-action="edit"]');
    if (editor) {
      const current = cache.find((item) => item.id === editor.dataset.id);
      if (current) await openForm(current);
      return undefined;
    }
    const setDefault = event.target.closest('[data-action="set-default"]');
    if (setDefault) {
      const result = await addressApi.setDefaultAddress(setDefault.dataset.id);
      if (disposed) return undefined;
      if (!result.ok) return toast.error(result.error.message);
      toast.success('已设为默认地址');
      return load();
    }
    const remove = event.target.closest('[data-action="delete"]');
    if (remove) {
      const confirmed = await modal.confirm({ title: '删除这条地址？', confirmText: '删除', cancelText: '取消' });
      if (disposed || !confirmed) return undefined;
      const result = await addressApi.deleteAddress(remove.dataset.id);
      if (disposed) return undefined;
      if (!result.ok) return toast.error(result.error.message);
      toast.success('地址已删除');
      return load();
    }
    return undefined;
  };

  el.addEventListener('click', onClick);
  load();
  return () => {
    disposed = true;
    el.removeEventListener('click', onClick);
  };
}

export default { render, mount };
