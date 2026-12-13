/**
 * 收货地址簿 · 领域模型（纯函数）
 * ------------------------------------------------------------------
 * 规则：
 *   · 每人最多 10 条（`ADDRESS_LIMITS.max`）
 *   · **有且仅有一个默认**：设新默认时其余全部置 false
 *   · 删除默认地址 → 剩下的第一条自动成为默认
 *   · 首条新建 → 自动设为默认
 *   · 校验复用现有 `validateReceiverName/Phone/Address`
 *
 * 纯函数、零依赖：不碰 window / document / localStorage。
 */

import { maskPhone, validateReceiverAddress, validateReceiverName, validateReceiverPhone } from './validators.js';

export const ADDRESS_LIMITS = {
  max: 10,
  tagMax: 4,
  companyMax: 40,
};

/** 地址标签（与需求一致的四个） */
export const ADDRESS_TAGS = ['家', '公司', '学校', '其他'];

export const ADDRESS_TAG_DEFAULT = '家';

/** 归一化一条地址（不改默认位，默认位由 ensureSingleDefault 统一处理） */
export function normalizeAddress(raw, now = 0) {
  const item = raw || {};
  const tag = ADDRESS_TAGS.indexOf(String(item.tag)) >= 0 ? String(item.tag) : ADDRESS_TAG_DEFAULT;
  return {
    id: String(item.id || 'AD' + (now || 0) + String(Math.random()).slice(2, 6)),
    name: String(item.name || '').trim(),
    phone: String(item.phone || '').replace(/\D/g, ''),
    address: String(item.address || '').trim(),
    tag,
    companyName: String(item.companyName || '').trim().slice(0, ADDRESS_LIMITS.companyMax),
    isDefault: Boolean(item.isDefault),
    createdAt: Number(item.createdAt) || now,
    updatedAt: Number(item.updatedAt) || now,
  };
}

/** 校验一条地址：返回 null 或 { field, message } */
export function validateAddress(raw) {
  const item = normalizeAddress(raw);
  const nameCheck = validateReceiverName(item.name);
  if (!nameCheck.ok) return { field: 'name', message: nameCheck.message };
  const phoneCheck = validateReceiverPhone(item.phone);
  if (!phoneCheck.ok) return { field: 'phone', message: phoneCheck.message };
  const addressCheck = validateReceiverAddress(item.address);
  if (!addressCheck.ok) return { field: 'address', message: addressCheck.message };
  if (item.companyName.length > ADDRESS_LIMITS.companyMax) {
    return { field: 'companyName', message: '企业名称不超过 ' + ADDRESS_LIMITS.companyMax + ' 字' };
  }
  return null;
}

/**
 * 保证「有且仅有一个默认」：
 *   · 若已有默认 → 只保留第一个默认，其余置 false
 *   · 若没有默认 → 把第一条设为默认
 */
export function ensureSingleDefault(list) {
  const rows = (Array.isArray(list) ? list : []).map((item) => ({ ...item, isDefault: Boolean(item.isDefault) }));
  if (!rows.length) return rows;
  const firstDefault = rows.findIndex((item) => item.isDefault);
  if (firstDefault < 0) {
    rows[0] = { ...rows[0], isDefault: true };
    return rows;
  }
  return rows.map((item, index) => ({ ...item, isDefault: index === firstDefault }));
}

/** 取默认地址（没有默认时退回第一条） */
export function defaultAddressOf(list) {
  const rows = Array.isArray(list) ? list : [];
  return rows.find((item) => item && item.isDefault) || rows[0] || null;
}

/**
 * 迁移：把旧版单条 `sxg:receiver` 转成地址簿的一条（默认）
 * @param {{name,phone,address}} legacy
 * @returns {object|null} 合法时返回地址对象，否则 null
 */
export function fromLegacyReceiver(legacy, now = 0) {
  if (!legacy) return null;
  const item = normalizeAddress({ ...legacy, tag: legacy.tag || ADDRESS_TAG_DEFAULT, isDefault: true }, now);
  if (validateAddress(item)) return null;
  return item;
}

/** 列表展示用：脱敏手机号（复用现有 maskPhone 规则） */
export function maskedOf(address) {
  return maskPhone(String((address && address.phone) || ''));
}

/** 展示标题：企业名称存在时前置 */
export function displayNameOf(address) {
  const item = address || {};
  return item.companyName ? item.companyName + ' · ' + item.name : item.name;
}

export default {
  ADDRESS_LIMITS,
  ADDRESS_TAGS,
  normalizeAddress,
  validateAddress,
  ensureSingleDefault,
  defaultAddressOf,
  fromLegacyReceiver,
  maskedOf,
  displayNameOf,
};
