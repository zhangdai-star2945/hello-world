/**
 * 数据搬迁（导出 / 导入）· 共享契约（纯函数，浏览器与小程序共用同一份）
 * ------------------------------------------------------------------
 * 为什么需要它：体验版走纯前端 C 路线，数据只存在本机 localStorage。
 * 换设备 / 清缓存 = 数据全丢，所以提供「导出备份 → 新设备导入」的人工搬迁能力。
 *
 * 纪律（本文件必须满足，否则小程序无法直接复用）：
 *   · **零宿主依赖**：不碰 window / document / localStorage / Blob / File；
 *   · 只依赖 `./constants.js` 的存储键常量（纯数据，无 DOM）；
 *   · 存储读写一律由 api 层（api/data-port-api.js）负责，本文件只做纯计算。
 *
 * 安全口径：
 *   · 导出**白名单**：只有 `PORT_SECTIONS` 七类，且 products / demands 还要再按归属过滤；
 *   · 导入**只增不删**：按 id 去重，本地优先，本地已有同 id 一律跳过；
 *   · 结构不合法的条目 → 计入 rejected，绝不写入。
 */

import { STORAGE_KEYS, storageKey } from './constants.js';

/** 备份包格式版本（升级时 +1；导入端对更高版本给出「文件版本过高」） */
export const PORT_BUNDLE_VERSION = 1;

/** 备份包的应用标识（防止把别的 JSON 当备份导入） */
export const PORT_APP = 'shuangxiugou';

/** 导出白名单：顺序即 UI 展示顺序 */
export const PORT_SECTIONS = ['products', 'orders', 'preorders', 'templates', 'addresses', 'plans', 'demands'];

/** 单条记录上限：`JSON.stringify(bundle).length` 超过 8MB 直接拒绝（防撑爆 localStorage） */
export const PORT_MAX_BYTES = 8 * 1024 * 1024;

/** 错误码（UI 按 code 出具体文案，不靠字符串匹配） */
export const PORT_ERROR = {
  parse: 'PORT_PARSE_FAILED',
  tooLarge: 'PORT_TOO_LARGE',
  versionHigh: 'PORT_VERSION_TOO_HIGH',
  versionInvalid: 'PORT_VERSION_INVALID',
  structure: 'PORT_STRUCTURE_INVALID',
  appMismatch: 'PORT_APP_MISMATCH',
};

/** 是否是「普通对象」（排除 null / 数组） */
function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** 记录 id 归一：非空字符串/数字 → 'id'，否则 ''（无 id = 不可合并） */
function idOf(record) {
  if (!isPlainObject(record)) return '';
  const raw = record.id;
  if (raw === undefined || raw === null) return '';
  return String(raw).trim();
}

/** 字节数 → 人类可读 MB（只用于文案；1MB = 1024×1024 字符） */
export function formatMegabytes(size) {
  const value = Math.max(0, Number(size) || 0) / (1024 * 1024);
  // 小于 10MB 给两位小数（8.001MB 的包不能显示成「8.0MB」，否则用户看不出超了限额）
  return (value < 10 ? value.toFixed(2) : value.toFixed(1)) + 'MB';
}

/**
 * 各 section 的**真实存储键**（单一真源：直接取 core/constants.js 的常量，不另抄一份）
 * @param {string} userId
 * @returns {{products:string, orders:string, preorders:string, templates:string, addresses:string,
 *            plans:string, demands:string}}
 */
export function storageKeysOf(userId) {
  const uid = String(userId === undefined || userId === null ? '' : userId);
  return {
    products: STORAGE_KEYS.products,
    orders: storageKey.orders(uid),
    preorders: storageKey.preorders(uid),
    templates: STORAGE_KEYS.orderTemplatesPrefix + uid,
    addresses: STORAGE_KEYS.addressesPrefix + uid,
    plans: storageKey.plans(uid),
    demands: STORAGE_KEYS.demands,
  };
}

/**
 * 按**归属**过滤导出内容（纯函数）：
 *   · products：只留 C 端闲置（sellerType==='consumer'）且 sellerId === userId（老数据兼容 ownerId）
 *   · demands：只留 requesterId === userId
 *   · 其余 section：按用户键隔离，原样全量
 * 非对象条目一律丢弃（导出物必须干净）。
 *
 * @param {string} userId
 * @param {object} sections 原始 section → 记录数组（可多可少，未提供的段视为空）
 * @returns {object} 七类齐全的 section → 记录数组
 */
export function filterForExport(userId, sections) {
  const uid = String(userId === undefined || userId === null ? '' : userId);
  const source = isPlainObject(sections) ? sections : {};
  const out = {};
  for (const section of PORT_SECTIONS) {
    const list = Array.isArray(source[section]) ? source[section].filter(isPlainObject) : [];
    if (section === 'products') {
      out.products = list.filter(
        (item) => item.sellerType === 'consumer' && String(item.sellerId || item.ownerId || '') === uid,
      );
    } else if (section === 'demands') {
      out.demands = list.filter((item) => String(item.requesterId || '') === uid);
    } else {
      out[section] = list.slice();
    }
  }
  return out;
}

/**
 * 组装导出包。
 *
 * @param {string} userId 必须是已登录用户 id（空 id 只会导出空包，绝不导出别人的东西）
 * @param {number|object} [nowOrOptions] 兼容两种写法：
 *        · `buildBundle(userId, Date.now())`（时间戳）
 *        · `buildBundle(userId, { now: Date.now(), sections: { products: [...], ... } })`
 * @param {object} [maybeSections] 三段式写法时传 sections
 * @returns {{version:number, exportedAt:number, userId:string, app:string, sections:object}}
 */
export function buildBundle(userId, nowOrOptions, maybeSections) {
  const options = typeof nowOrOptions === 'number' || nowOrOptions === undefined || nowOrOptions === null
    ? { now: nowOrOptions, sections: maybeSections }
    : nowOrOptions;
  const uid = String(userId === undefined || userId === null ? '' : userId);
  const sections = filterForExport(uid, options.sections || {});
  return {
    version: PORT_BUNDLE_VERSION,
    exportedAt: Math.trunc(Number(options.now) || 0),
    userId: uid,
    app: PORT_APP,
    sections,
  };
}

/**
 * 解析 JSON 字符串（**捕捉语法错误，不抛**）。
 * 过大的文本在解析前就拦掉，避免 8MB+ 字符串把内存与主线程拖死。
 *
 * @param {string} text
 * @returns {{ok:true, bundle:any} | {ok:false, error:{code:string, message:string, sizeBytes?:number}}}
 */
export function parseBundle(text) {
  const raw = typeof text === 'string' ? text : String(text === undefined || text === null ? '' : text);
  if (!raw.trim()) {
    return { ok: false, error: { code: PORT_ERROR.parse, message: '文件是空的，请选择导出的备份文件' } };
  }
  if (raw.length > PORT_MAX_BYTES) {
    return {
      ok: false,
      error: {
        code: PORT_ERROR.tooLarge,
        message: '备份文件过大（' + formatMegabytes(raw.length) + '），无法导入',
        sizeBytes: raw.length,
      },
    };
  }
  let value;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    return {
      ok: false,
      error: {
        code: PORT_ERROR.parse,
        message: '文件不是有效的 JSON' + (error && error.message ? '：' + error.message : ''),
      },
    };
  }
  return { ok: true, bundle: value };
}

/**
 * 结构校验（不抛；只做判定，不修改传入对象）。
 *
 * 判定顺序（命中即返回，UI 只展示第一条错误）：
 *   ① 顶层必须是对象 → ② 版本必须为 1（更高给「版本过高」） → ③ app 标识（有则必须匹配）
 *   → ④ sections 必须是对象 → ⑤ 每个 section 必须是数组 → ⑥ 单条记录必须是对象 → ⑦ 总大小 ≤ 8MB
 *
 * @param {any} bundle
 * @returns {{ok:true} | {ok:false, code:string, errors:string[], detail:object}}
 */
export function validateBundle(bundle) {
  if (!isPlainObject(bundle)) {
    return {
      ok: false,
      code: PORT_ERROR.structure,
      errors: ['备份文件结构不正确：顶层必须是一个对象'],
      detail: {},
    };
  }

  const version = Number(bundle.version);
  if (bundle.version === undefined || bundle.version === null || !Number.isFinite(version)) {
    return {
      ok: false,
      code: PORT_ERROR.versionInvalid,
      errors: ['备份文件缺少版本号，无法识别格式'],
      detail: {},
    };
  }
  if (version > PORT_BUNDLE_VERSION) {
    return {
      ok: false,
      code: PORT_ERROR.versionHigh,
      errors: [
        '备份文件版本（v' + Math.trunc(version) + '）高于当前应用（v' + PORT_BUNDLE_VERSION + '），请升级应用后再导入',
      ],
      detail: { version: Math.trunc(version), currentVersion: PORT_BUNDLE_VERSION },
    };
  }
  if (version !== PORT_BUNDLE_VERSION) {
    return {
      ok: false,
      code: PORT_ERROR.versionInvalid,
      errors: ['备份文件版本（v' + Math.trunc(version) + '）不受支持'],
      detail: { version: Math.trunc(version) },
    };
  }

  if (bundle.app !== undefined && String(bundle.app) !== PORT_APP) {
    return {
      ok: false,
      code: PORT_ERROR.appMismatch,
      errors: ['这不是「定期购」的备份文件'],
      detail: { app: String(bundle.app) },
    };
  }

  if (!isPlainObject(bundle.sections)) {
    return {
      ok: false,
      code: PORT_ERROR.structure,
      errors: ['备份文件结构不正确：sections 必须是对象'],
      detail: {},
    };
  }

  for (const section of PORT_SECTIONS) {
    const list = bundle.sections[section];
    if (list === undefined || list === null) continue;
    if (!Array.isArray(list)) {
      return {
        ok: false,
        code: PORT_ERROR.structure,
        errors: ['备份文件结构不正确：' + section + ' 必须是数组'],
        detail: { section },
      };
    }
    for (let index = 0; index < list.length; index += 1) {
      if (!isPlainObject(list[index])) {
        return {
          ok: false,
          code: PORT_ERROR.structure,
          errors: ['备份文件结构不正确：' + section + ' 的第 ' + (index + 1) + ' 条不是对象'],
          detail: { section, index },
        };
      }
    }
  }

  let size = 0;
  try {
    size = JSON.stringify(bundle).length;
  } catch (error) {
    return {
      ok: false,
      code: PORT_ERROR.structure,
      errors: ['备份文件无法序列化：' + ((error && error.message) || '未知错误')],
      detail: {},
    };
  }
  if (size > PORT_MAX_BYTES) {
    return {
      ok: false,
      code: PORT_ERROR.tooLarge,
      errors: ['备份文件过大（' + formatMegabytes(size) + '），无法导入'],
      detail: { sizeBytes: size },
    };
  }

  return { ok: true };
}

/**
 * 合并（按 id 去重，**本地优先**）：本地已有同 id → 跳过（不覆盖）；无 id / 非对象 → rejected。
 * 纯函数：不修改入参，返回新数组；未列入白名单的本地键原样保留（不丢调用方数据）。
 *
 * @param {object} localSections 本地 section → 记录数组
 * @param {object} incomingSections 备份包 sections
 * @returns {{merged:object, stats:{added:number, skipped:number, rejected:number}}}
 */
export function mergeInto(localSections, incomingSections) {
  const local = isPlainObject(localSections) ? localSections : {};
  const incoming = isPlainObject(incomingSections) ? incomingSections : {};
  const merged = {};
  // 非白名单键原样保留（调用方若传了完整 storage 快照，这里不做删减）
  for (const [key, value] of Object.entries(local)) {
    if (PORT_SECTIONS.indexOf(key) < 0) merged[key] = Array.isArray(value) ? value.slice() : value;
  }

  const stats = { added: 0, skipped: 0, rejected: 0 };
  for (const section of PORT_SECTIONS) {
    const localList = Array.isArray(local[section]) ? local[section] : [];
    const incomingList = Array.isArray(incoming[section]) ? incoming[section] : [];
    const next = localList.slice();
    const seen = new Set();
    for (const item of next) {
      const id = idOf(item);
      if (id) seen.add(id);
    }
    for (const item of incomingList) {
      if (!isPlainObject(item)) {
        stats.rejected += 1;
        continue;
      }
      const id = idOf(item);
      if (!id) {
        stats.rejected += 1;
        continue;
      }
      if (seen.has(id)) {
        stats.skipped += 1;
        continue;
      }
      seen.add(id);
      next.push(item);
      stats.added += 1;
    }
    merged[section] = next;
  }
  return { merged, stats };
}

/** 每个 section 的记录数（UI 摘要用；空段也返回 0） */
export function countSections(sections) {
  const source = isPlainObject(sections) ? sections : {};
  const out = {};
  for (const section of PORT_SECTIONS) {
    out[section] = Array.isArray(source[section]) ? source[section].length : 0;
  }
  return out;
}

export default {
  PORT_BUNDLE_VERSION,
  PORT_APP,
  PORT_SECTIONS,
  PORT_MAX_BYTES,
  PORT_ERROR,
  formatMegabytes,
  storageKeysOf,
  filterForExport,
  buildBundle,
  parseBundle,
  validateBundle,
  mergeInto,
  countSections,
};
