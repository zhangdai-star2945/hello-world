/**
 * 收货地址簿 · 数据服务
 * ------------------------------------------------------------------
 * 存储：`sxg:addresses:<uid>`（数组）。旧版单条 `sxg:receiver:<uid>` **保留不删**，
 * 首次读取时自动迁移成地址簿里的默认地址（不让老用户的收货信息消失）。
 *
 * 契约：所有方法返回 { ok, data, error }，失败 resolve 不 throw。
 */

import { STORAGE_KEYS } from '../core/constants.js';
import { local } from './storage.js';
import {
  ADDRESS_LIMITS,
  defaultAddressOf,
  ensureSingleDefault,
  fromLegacyReceiver,
  normalizeAddress,
  validateAddress,
} from '../core/address-book.js';

const ok = (data) => ({ ok: true, data, error: null });
const fail = (code, message, extra) => ({ ok: false, data: null, error: { code, message, ...(extra || {}) } });

function currentUserId() {
  const session = local.get(STORAGE_KEYS.session, null);
  const userId = session && (session.userId || session.uid);
  return userId ? String(userId) : '';
}

const keyOf = (userId) => 'sxg:addresses:' + userId;
const legacyKeyOf = (userId) => 'sxg:receiver:' + userId;

function readRaw(userId) {
  const list = local.get(keyOf(userId), null);
  return Array.isArray(list) ? list : null;
}

function writeAll(userId, list) {
  local.set(keyOf(userId), ensureSingleDefault(list));
}

/**
 * 迁移（只在「地址簿键不存在」时跑一次）：旧 receiver → 一条默认地址
 * 保留 `sxg:receiver:<uid>` 原键不动，便于回滚。
 */
function migrateIfNeeded(userId, now) {
  const existing = readRaw(userId);
  if (existing) return { migrated: false, list: ensureSingleDefault(existing) };
  const legacy = local.get(legacyKeyOf(userId), null);
  const converted = fromLegacyReceiver(legacy, now);
  if (!converted) {
    writeAll(userId, []);
    return { migrated: false, list: [] };
  }
  const list = [converted];
  local.set(keyOf(userId), list);
  return { migrated: true, list };
}

/** 列出地址（含迁移；默认地址在前） */
export async function listAddresses() {
  const userId = currentUserId();
  if (!userId) return fail('LOGIN_REQUIRED', '请先登录');
  const { migrated, list } = migrateIfNeeded(userId, Date.now());
  const rows = ensureSingleDefault(list).slice().sort((a, b) => {
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
    return (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0);
  });
  return ok({ list: rows, total: rows.length, migrated, defaultAddress: defaultAddressOf(rows) });
}

/** 单条 */
export async function getAddress(id) {
  const listed = await listAddresses();
  if (!listed.ok) return listed;
  const found = listed.data.list.find((item) => item.id === String(id));
  if (!found) return fail('ADDRESS_NOT_FOUND', '地址不存在或已删除');
  return ok({ address: found });
}

/** 新增（首条自动默认） */
export async function createAddress(payload = {}) {
  const userId = currentUserId();
  if (!userId) return fail('LOGIN_REQUIRED', '请先登录');
  const { list } = migrateIfNeeded(userId, Date.now());
  if (list.length >= ADDRESS_LIMITS.max) {
    return fail('ADDRESS_LIMIT', '最多保存 ' + ADDRESS_LIMITS.max + ' 条地址，请先删除一些');
  }
  const error = validateAddress(payload);
  if (error) return fail('ADDRESS_INVALID', error.message, { field: error.field });
  const now = Date.now();
  const created = normalizeAddress({ ...payload, isDefault: list.length === 0 }, now);
  const next = [created].concat(list);
  writeAll(userId, next);
  return ok({ address: created, list: ensureSingleDefault(next) });
}

/** 编辑（默认位不变，除非显式传 isDefault） */
export async function updateAddress(id, payload = {}) {
  const userId = currentUserId();
  if (!userId) return fail('LOGIN_REQUIRED', '请先登录');
  const { list } = migrateIfNeeded(userId, Date.now());
  const index = list.findIndex((item) => item.id === String(id));
  if (index < 0) return fail('ADDRESS_NOT_FOUND', '地址不存在或已删除');
  const error = validateAddress({ ...list[index], ...payload });
  if (error) return fail('ADDRESS_INVALID', error.message, { field: error.field });
  const now = Date.now();
  const merged = normalizeAddress({ ...list[index], ...payload, id: list[index].id, isDefault: list[index].isDefault, createdAt: list[index].createdAt }, now);
  const next = list.slice();
  next[index] = merged;
  writeAll(userId, next);
  return ok({ address: merged, list: ensureSingleDefault(next) });
}

/** 设为默认（其它全部置 false —— 默认唯一性由 ensureSingleDefault 兜底） */
export async function setDefaultAddress(id) {
  const userId = currentUserId();
  if (!userId) return fail('LOGIN_REQUIRED', '请先登录');
  const { list } = migrateIfNeeded(userId, Date.now());
  if (!list.some((item) => item.id === String(id))) return fail('ADDRESS_NOT_FOUND', '地址不存在或已删除');
  const now = Date.now();
  const next = list.map((item) => (item.id === String(id) ? { ...item, isDefault: true, updatedAt: now } : { ...item, isDefault: false }));
  writeAll(userId, next);
  return ok({ list: ensureSingleDefault(next), defaultAddress: defaultAddressOf(next) });
}

/** 删除（删默认 → 剩下第一条自动成为默认；删光也允许） */
export async function deleteAddress(id) {
  const userId = currentUserId();
  if (!userId) return fail('LOGIN_REQUIRED', '请先登录');
  const { list } = migrateIfNeeded(userId, Date.now());
  const next = list.filter((item) => item.id !== String(id));
  if (next.length === list.length) return fail('ADDRESS_NOT_FOUND', '地址不存在或已删除');
  writeAll(userId, next);
  const rows = ensureSingleDefault(next);
  return ok({ list: rows, total: rows.length, defaultAddress: defaultAddressOf(rows) });
}

/** 清空（注销账号时与既有清空逻辑对齐） */
export async function clearAddresses() {
  const userId = currentUserId();
  if (!userId) return fail('LOGIN_REQUIRED', '请先登录');
  local.set(keyOf(userId), []);
  return ok({ total: 0 });
}

export const addressApi = {
  listAddresses,
  getAddress,
  createAddress,
  updateAddress,
  setDefaultAddress,
  deleteAddress,
  clearAddresses,
};

export default addressApi;
