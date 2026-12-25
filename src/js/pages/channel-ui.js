/**
 * 渠道中心 · 共用展示常量与 DOM 小构件（从原 pages/channel.js 原样抽出，供各 channel-* 子页模块复用）
 * 只做展示辅助；数据读写仍统一经 api/channel-api.js。
 */
import { h } from '../core/dom.js';

const PRICE_SRC = { special: '个人特殊价', level: '等级价', 'merchant-default': '商家默认价', none: '无', unavailable: '不可用' };
const REBATE_SRC = { special: '个人特殊返点', level: '等级返点', 'merchant-default': '商家默认返点', none: '无' };
const REBATE_STATUS = { 'pending-confirm': '待确认', 'pending-settle': '待结算', settled: '已结算', reversed: '已冲正', cancelled: '已取消' };
const ORDER_STATUS = { 'pending-payment': '待支付', paid: '已支付', cancelled: '已取消', 'partially-refunded': '部分退款', refunded: '已退款' };
const MEMBER_STATUS = { pending: '待审核', active: '有效', paused: '已暂停', terminated: '已终止' };
const TAX_SRC = { 'product-config': '商品税配覆盖', product: '商品固定税参', 'merchant-default': '继承商家默认' };
const REQ_STATUS = { pending: '待审核', approved: '已通过', rejected: '已拒绝', cancelled: '已取消' };
const PLATFORM_ACTOR = { role: 'platform', userId: 'u-platform-admin', name: '平台管理员（演示）' };
const yuanToCents = (v) => { const raw = String(v === undefined || v === null ? '' : v).trim(); if (!/^\d+(\.\d{1,2})?$/.test(raw)) return NaN; return Math.round(Number(raw) * 100); };
const yuanText = (c) => (Number(c) / 100).toFixed(2);
const fmtTime = (ts) => { if (!ts) return '—'; const d = new Date(Number(ts)); const p = (x) => String(x).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()); };
const fmtBp = (bp) => (Number(bp) / 100).toFixed(2) + '%';
const badge = (text, tone = 'info') => h('span', { class: 'tag tag--' + tone }, text);
const btn = (label, action, attrs = {}, cls = 'btn btn--sm btn--secondary') => h('button', { type: 'button', class: cls, 'data-action': action, ...attrs }, label);
const opt = (value, label, selected) => h('option', { value, selected: selected ? 'selected' : null }, label);
const field = (label, control, hint) => h('label', { class: 'field channel-field' }, h('span', { class: 'field__label' }, label), control, hint ? h('span', { class: 'demand-page__hint' }, hint) : null);
const kv = (label, value) => h('p', { class: 'channel-kv' }, h('span', { class: 'channel-kv__k' }, label), h('span', { class: 'channel-kv__v' }, value));
const metric = (key, label, value) => h('div', { class: 'channel-metric', 'data-metric': key }, h('span', { class: 'channel-metric__k' }, label), h('strong', { class: 'channel-metric__v' }, value));
const sectionCard = (title, ...children) => h('section', { class: 'card channel-card' }, h('div', { class: 'section__head' }, h('h2', { class: 'section__title' }, title)), ...children);
const empty = (text) => h('p', { class: 'demand-page__hint channel-empty' }, text);
function saveCsvFile(filename, content) {
  try {
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8' }); // content 已含 U+FEFF（UTF-8 BOM 字节 EF BB BF）
    const url = URL.createObjectURL(blob); const a = document.createElement('a');
    a.href = url; a.download = filename; a.style.display = 'none'; document.body.appendChild(a); a.click();
    setTimeout(() => { try { document.body.removeChild(a); URL.revokeObjectURL(url); } catch (e) { /* 清理失败不影响下载 */ } }, 1500);
    return true;
  } catch (e) { return false; }
}

export {
  PRICE_SRC, REBATE_SRC, REBATE_STATUS, ORDER_STATUS, MEMBER_STATUS, TAX_SRC, REQ_STATUS, PLATFORM_ACTOR,
  yuanToCents, yuanText, fmtTime, fmtBp, badge, btn, opt, field, kv, metric, sectionCard, empty, saveCsvFile,
};
