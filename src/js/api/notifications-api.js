/**
 * 制度 C · 通知收件箱（sxg:notifications）
 * 文件：src/js/api/notifications-api.js｜顶层不访问 window/document/localStorage（经 storage.js）
 *
 * 收件人（to）约定：
 *   · 买家：to = 订单归属账号 userId（如 u-13800138000）
 *   · 工厂 / 商家：to = 'role:factory'（当前登录角色为 factory 的账号可读）
 * 权限（读 / 已读隔离）由 mock-api 的 listMyNotifications / markNotificationsRead 基于登录态执行；
 * 本模块只做存储层 CRUD，供 mock-api 内部与测试直接调用。
 * 存储结构：数组，最新在前，上限 NOTIFICATION_MAX（200）条，超出丢弃最旧。
 */

import { local } from './storage.js';

export const NOTIFICATIONS_STORAGE_KEY = 'sxg:notifications';
export const NOTIFICATION_MAX = 200;
export const ROLE_FACTORY_TARGET = 'role:factory';
export const ROLE_PLATFORM_TARGET = 'role:platform';

/** 当前登录用户可读 / 可标记的收件人集合（不混入其他买家；工厂账号额外可读 role:factory） */
export function notificationTargetsFor(user) {
  if (!user || !user.id) return [];
  // 演示环境生产经理兼任平台审核/治理：factory 角色可读 factory 与 platform 共享收件箱；其他角色仍只读自己（隔离不变）
  return user.role === 'factory' ? [String(user.id), ROLE_FACTORY_TARGET, ROLE_PLATFORM_TARGET] : [String(user.id)];
}

function readAll() {
  const list = local.get(NOTIFICATIONS_STORAGE_KEY, []);
  return Array.isArray(list) ? list.filter((item) => item && typeof item === 'object') : [];
}

function writeAll(list) {
  return local.set(NOTIFICATIONS_STORAGE_KEY, list);
}

function normalizeNotification(item) {
  return {
    id: String(item.id || ''),
    to: String(item.to || ''),
    type: String(item.type || 'system'),
    title: String(item.title || '通知'),
    body: String(item.body || ''),
    orderId: String(item.orderId || ''),
    afterSaleId: String(item.afterSaleId || ''),
    createdAt: Number(item.createdAt) || 0,
    read: item.read === true,
    readAt: Number(item.readAt) || 0,
  };
}

/**
 * 追加一条通知（同步；最新在前；上限 200 条）。
 * @param {string} to 收件人（userId 或 'role:factory'）
 * @param {{type?:string,title?:string,body?:string,orderId?:string,afterSaleId?:string}} payload
 * @param {{now?:number, max?:number}} [options]
 * @returns {object|null} 新通知记录
 */
export function pushNotification(to, payload = {}, options = {}) {
  const target = String(to || '').trim();
  if (!target) return null;
  const now = Number(options.now) || Date.now();
  const max = Number(options.max) > 0 ? Math.trunc(Number(options.max)) : NOTIFICATION_MAX;
  const list = readAll();
  const prefix = 'NT' + now;
  let maxSeq = 0;
  for (const item of list) {
    const id = String(item.id || '');
    if (!id.startsWith(prefix)) continue;
    const seq = parseInt(id.slice(prefix.length), 10);
    if (Number.isFinite(seq)) maxSeq = Math.max(maxSeq, seq);
  }
  const record = normalizeNotification({
    id: prefix + String(maxSeq + 1).padStart(3, '0'),
    to: target,
    type: payload.type || 'system',
    title: payload.title || '通知',
    body: payload.body || '',
    orderId: payload.orderId || '',
    afterSaleId: payload.afterSaleId || '',
    createdAt: now,
    read: false,
    readAt: 0,
  });
  const next = [record, ...list].slice(0, max);
  writeAll(next);
  return record;
}

/** 某组收件人的全部通知（最新在前，规范化副本） */
export function notificationsForTargets(targets) {
  const set = new Set((Array.isArray(targets) ? targets : [targets]).filter(Boolean).map(String));
  if (!set.size) return [];
  return readAll()
    .filter((item) => set.has(String(item.to)))
    .map(normalizeNotification)
    .sort((a, b) => b.createdAt - a.createdAt);
}

export function unreadCountForTargets(targets) {
  return notificationsForTargets(targets).filter((item) => !item.read).length;
}

/**
 * 标记已读（仅 targets 可见的通知，其他收件人的通知一律原样不动）
 * @param {string[]} targets
 * @param {string[]|'all'|undefined|null} ids 省略 / 'all' → 全部可见通知标已读；数组 → 仅这些 id
 * @returns {{ marked:number }}
 */
export function markNotificationsReadForTargets(targets, ids, now = Date.now()) {
  const set = new Set((Array.isArray(targets) ? targets : [targets]).filter(Boolean).map(String));
  if (!set.size) return { marked: 0 };
  const markAll = ids === undefined || ids === null || ids === 'all';
  const wanted = markAll ? null : new Set((Array.isArray(ids) ? ids : [ids]).map(String));
  const at = Number(now) || Date.now();
  let marked = 0;
  const next = readAll().map((item) => {
    if (!set.has(String(item.to))) return item;
    if (wanted && !wanted.has(String(item.id))) return item;
    if (item.read === true) return item;
    marked += 1;
    return { ...item, read: true, readAt: at };
  });
  if (marked > 0) writeAll(next);
  return { marked };
}

/** 账号注销等场景：清除某个收件人的全部通知（仅精确匹配该收件人，不波及其他角色） */
export function clearNotificationsForTarget(target, options = {}) {
  const wanted = String(target || '').trim();
  if (!wanted) return { removed: 0 };
  if (options.roleWide === true && wanted === ROLE_FACTORY_TARGET) {
    /* 工厂共享收件箱默认不随单一账号注销清空：它属于角色，不属于个人 */
    return { removed: 0 };
  }
  const list = readAll();
  const next = list.filter((item) => String(item.to) !== wanted);
  const removed = list.length - next.length;
  if (removed > 0) writeAll(next);
  return { removed };
}

export default {
  NOTIFICATIONS_STORAGE_KEY,
  NOTIFICATION_MAX,
  ROLE_FACTORY_TARGET,
  ROLE_PLATFORM_TARGET,
  notificationTargetsFor,
  pushNotification,
  notificationsForTargets,
  unreadCountForTargets,
  markNotificationsReadForTargets,
  clearNotificationsForTarget,
};
