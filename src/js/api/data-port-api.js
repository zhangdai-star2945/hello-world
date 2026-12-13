/**
 * C 路线数据搬迁（导出 / 导入）· 接口层
 * ------------------------------------------------------------------
 * 职责边界（纪律：core 必须纯、存储读写只在这一层）：
 *   · 结构 / 校验 / 合并口径全部在 `core/data-port.js`（纯函数，小程序可直接复用）；
 *   · 本文件只做「取当前用户 → 按真实存储键读 / 写 → 归一为 { ok, data, error }」。
 *
 * 安全口径：
 *   · 导出**白名单**七类，products / demands 再按归属过滤（见 core/data-port.js）；
 *   · 导入只增不删：按 id 去重、本地优先，写库时只写长度变化的 section。
 *
 * 返回约定：成功 `{ ok:true, data, error:null }`；失败 `{ ok:false, data:null, error:{ code, message } }`（resolve 不 throw）。
 */

import { STORAGE_KEYS } from '../core/constants.js';
import {
  PORT_ERROR,
  PORT_MAX_BYTES,
  PORT_SECTIONS,
  buildBundle,
  countSections,
  formatMegabytes,
  mergeInto,
  parseBundle,
  storageKeysOf,
  validateBundle,
} from '../core/data-port.js';
import api from './mock-api.js';
import { local } from './storage.js';

const ok = (data) => ({ ok: true, data, error: null });
const fail = (code, message, extra = {}) => ({ ok: false, data: null, error: { code, message, ...extra } });

/** 当前登录用户（走 mock-api 的会话口径：兼容「记住我」写 local / 不记住写 session 两种会话） */
async function requireUser() {
  const profile = await api.getProfile();
  const user = profile && profile.ok && profile.data ? profile.data.user : null;
  const userId = String((user && user.id) || '');
  if (!userId) return fail('LOGIN_REQUIRED', '请先登录后再操作');
  return { ok: true, userId, user };
}

/** 读七类 section（未落库的键视为空数组） */
function readSections(userId) {
  const keys = storageKeysOf(userId);
  const out = {};
  for (const section of PORT_SECTIONS) {
    const value = local.get(keys[section], []);
    out[section] = Array.isArray(value) ? value : [];
  }
  return out;
}

/** 「上次导出 / 上次导入」时间（只存时间戳，不进备份包） */
function readMeta() {
  const raw = local.get(STORAGE_KEYS.portMeta, null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { lastExportAt: 0, lastImportAt: 0 };
  return {
    lastExportAt: Math.trunc(Number(raw.lastExportAt)) || 0,
    lastImportAt: Math.trunc(Number(raw.lastImportAt)) || 0,
  };
}

function writeMeta(patch) {
  const next = { ...readMeta(), ...(patch || {}) };
  local.set(STORAGE_KEYS.portMeta, next);
  return next;
}

/** 文件名：定期购备份-YYYYMMDD-HHmm.json（本地时区） */
function filenameOf(ms) {
  const date = new Date(ms);
  const pad = (value) => String(value).padStart(2, '0');
  return (
    '定期购备份-' +
    String(date.getFullYear()) +
    pad(date.getMonth() + 1) +
    pad(date.getDate()) +
    '-' +
    pad(date.getHours()) +
    pad(date.getMinutes()) +
    '.json'
  );
}

/** 解析 + 校验（导出 / 导入共用同一道闸门），失败返回归一错误 */
function checkText(text) {
  const parsed = parseBundle(text);
  if (!parsed.ok) {
    return fail(parsed.error.code, parsed.error.message, { sizeBytes: parsed.error.sizeBytes || 0 });
  }
  const checked = validateBundle(parsed.bundle);
  if (!checked.ok) {
    return fail(checked.code, checked.errors[0], { errors: checked.errors, detail: checked.detail || {} });
  }
  return ok({ bundle: parsed.bundle });
}

/** 上次导出 / 导入时间（页面卡片展示用） */
export async function getPortMeta() {
  return ok(readMeta());
}

/**
 * 导出：读当前用户的七类数据 → 组装备份包 → 返回可直接下载的 JSON 文本。
 * @returns {Promise<{ok:boolean, data?:{text:string, filename:string, exportedAt:number,
 *           counts:object, bundle:object}, error?:object}>}
 */
export async function exportBundle() {
  const gate = await requireUser();
  if (!gate.ok) return gate;
  const bundle = buildBundle(gate.userId, { now: Date.now(), sections: readSections(gate.userId) });
  const text = JSON.stringify(bundle);
  if (text.length > PORT_MAX_BYTES) {
    return fail(PORT_ERROR.tooLarge, '备份数据过大（' + formatMegabytes(text.length) + '），无法导出');
  }
  const exportedAt = bundle.exportedAt;
  const counts = countSections(bundle.sections);
  writeMeta({ lastExportAt: exportedAt });
  return ok({ text, filename: filenameOf(exportedAt), exportedAt, counts, bundle, meta: readMeta() });
}

/**
 * 导入预览：解析 + 校验 + 试合并（**不写库**），供确认框展示「将合并 N 条，跳过 M 条」。
 * @param {string} text 备份文件文本
 */
export async function previewImport(text) {
  const gate = await requireUser();
  if (!gate.ok) return gate;
  const checked = checkText(text);
  if (!checked.ok) return checked;
  const bundle = checked.data.bundle;
  const result = mergeInto(readSections(gate.userId), bundle.sections);
  const bundleUserId = String(bundle.userId || '');
  return ok({
    stats: result.stats,
    version: Number(bundle.version) || 0,
    exportedAt: Math.trunc(Number(bundle.exportedAt)) || 0,
    bundleUserId,
    userId: gate.userId,
    userMismatch: Boolean(bundleUserId) && bundleUserId !== gate.userId,
  });
}

/**
 * 导入落库：再次校验（防预览与确认之间文件被换掉）→ 合并 → **只写长度变化的 section**。
 * @param {string} text
 */
export async function commitImport(text) {
  const gate = await requireUser();
  if (!gate.ok) return gate;
  const checked = checkText(text);
  if (!checked.ok) return checked;
  const bundle = checked.data.bundle;
  const keys = storageKeysOf(gate.userId);
  const before = readSections(gate.userId);
  const result = mergeInto(before, bundle.sections);
  let writtenSections = 0;
  for (const section of PORT_SECTIONS) {
    const prev = Array.isArray(before[section]) ? before[section] : [];
    const next = Array.isArray(result.merged[section]) ? result.merged[section] : prev;
    if (next.length === prev.length) continue;
    local.set(keys[section], next);
    writtenSections += 1;
  }
  if (result.stats.added > 0) writeMeta({ lastImportAt: Date.now() });
  const bundleUserId = String(bundle.userId || '');
  return ok({
    stats: result.stats,
    writtenSections,
    bundleUserId,
    userMismatch: Boolean(bundleUserId) && bundleUserId !== gate.userId,
    meta: readMeta(),
  });
}

export const dataPortApi = { getPortMeta, exportBundle, previewImport, commitImport };
export default dataPortApi;
