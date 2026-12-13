/**
 * 定期购 · 存储封装（api 层；顶层不得访问 window / localStorage）
 * 职责：命名空间前缀、JSON 容错、不可用或被塞入非法 JSON 时降级为内存。
 * 浏览器不可用（Node / 隐私模式 / 配额超限）时自动切换内存模式，页面仍可完整跑通，
 * 只是刷新后数据不保留（该降级会在 console.warn 中说明，不影响可用性）。
 */

import { STORAGE_PREFIX } from '../core/constants.js';

const PROBE_KEY = STORAGE_PREFIX + '__probe__';

function detectBackend(kind) {
  try {
    const backend = kind === 'session'
      ? (typeof sessionStorage !== 'undefined' ? sessionStorage : null)
      : (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!backend) return null;
    backend.setItem(PROBE_KEY, '1');
    backend.removeItem(PROBE_KEY);
    return backend;
  } catch (error) {
    return null; // 隐私模式 / 被策略禁用 / 配额为 0
  }
}

const namespaced = (key) => {
  const text = String(key === null || key === undefined ? '' : key);
  return text.startsWith(STORAGE_PREFIX) ? text : STORAGE_PREFIX + text;
};

/**
 * 创建一个带降级能力的存储门面
 * @param {'local'|'session'} kind
 * @param {{ prefix?: string, onDegrade?: Function }} [options]
 */
export function createStore(kind = 'local', options = {}) {
  const memory = new Map();
  const memoryOnlyKeys = new Set();
  const listeners = new Set();
  const prefix = options.prefix || STORAGE_PREFIX;
  let backend = detectBackend(kind);
  let degraded = false;
  let degradeReason = '';
  let writeFailed = 0;

  const emit = (key, action) => {
    for (const listener of listeners) {
      try {
        listener({ key, action, store: kind });
      } catch (error) {
        console.warn('[sxg] storage 订阅回调异常：', error);
      }
    }
  };

  const degrade = (reason) => {
    degraded = true;
    degradeReason = reason;
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[sxg] 存储降级为内存模式：' + reason);
    }
    if (typeof options.onDegrade === 'function') options.onDegrade(reason);
  };

  return {
    kind,
    get persistent() {
      return Boolean(backend);
    },
    get degraded() {
      return degraded;
    },
    get degradeReason() {
      return degradeReason;
    },
    get writeFailed() {
      return writeFailed;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** 读取并 JSON.parse；非法 JSON / 非法数据一律视为不存在并清理 */
    get(key, fallback = null) {
      const full = namespaced(key);
      if (memoryOnlyKeys.has(full)) {
        return memory.has(full) ? memory.get(full) : fallback;
      }
      if (!backend) return fallback;
      let raw = null;
      try {
        raw = backend.getItem(full);
      } catch (error) {
        degrade('读取失败：' + full);
        return fallback;
      }
      if (raw === null || raw === undefined) return fallback;
      try {
        return JSON.parse(raw);
      } catch (error) {
        // 被塞入非法 JSON：清理该键、转入内存、返回兜底值（不影响其他键与页面可用性）
        try {
          backend.removeItem(full);
        } catch (removeError) {
          /* 忽略：清理失败不影响返回值 */
        }
        memoryOnlyKeys.add(full);
        degrade('键 ' + full + ' 内容不是合法 JSON，已清理并降级为内存');
        emit(full, 'corrupt');
        return fallback;
      }
    },
    /** 写入；写失败（配额 / 被禁用）时该键转入内存，返回 false */
    set(key, value) {
      const full = namespaced(key);
      if (!backend) {
        memory.set(full, value);
        memoryOnlyKeys.add(full);
        emit(full, 'set-memory');
        return false;
      }
      try {
        backend.setItem(full, JSON.stringify(value === undefined ? null : value));
        memoryOnlyKeys.delete(full);
        memory.delete(full);
        emit(full, 'set');
        return true;
      } catch (error) {
        writeFailed += 1;
        memory.set(full, value);
        memoryOnlyKeys.add(full);
        degrade('写入失败（可能是配额已满或被禁用）：' + full);
        emit(full, 'set-memory');
        return false;
      }
    },
    remove(key) {
      const full = namespaced(key);
      memory.delete(full);
      memoryOnlyKeys.delete(full);
      if (backend) {
        try {
          backend.removeItem(full);
        } catch (error) {
          /* 忽略 */
        }
      }
      emit(full, 'remove');
      return true;
    },
    has(key) {
      const full = namespaced(key);
      if (memoryOnlyKeys.has(full)) return memory.has(full);
      if (!backend) return false;
      try {
        return backend.getItem(full) !== null;
      } catch (error) {
        return false;
      }
    },
    /** 本命名空间下的全部键（含内存态） */
    keys() {
      const out = new Set();
      if (backend) {
        try {
          for (let i = 0; i < backend.length; i += 1) {
            const key = backend.key(i);
            if (key && key.startsWith(prefix)) out.add(key);
          }
        } catch (error) {
          /* 忽略：枚举失败时至少返回内存键 */
        }
      }
      for (const key of memory.keys()) out.add(key);
      return Array.from(out);
    },
    /** 清空本命名空间（「清空演示数据」使用） */
    clearNamespace() {
      let removed = 0;
      for (const key of this.keys()) {
        const short = key.startsWith(STORAGE_PREFIX) ? key.slice(STORAGE_PREFIX.length) : key;
        this.remove(short);
        removed += 1;
      }
      memory.clear();
      memoryOnlyKeys.clear();
      emit(prefix + '*', 'clear');
      return removed;
    },
    /** 仅测试/调试用：读取原始字符串 */
    raw(key) {
      const full = namespaced(key);
      if (!backend) return null;
      try {
        return backend.getItem(full);
      } catch (error) {
        return null;
      }
    },
    /** 强制降级为内存（测试非法 JSON / 禁用存储场景） */
    useMemoryOnly() {
      backend = null;
      degrade('调用方显式要求内存模式');
      return this;
    },
  };
}

export const local = createStore('local');
export const session = createStore('session');

export const storage = { local, session, createStore, namespaced };
export default storage;
