/**
 * R5(2) 第二轮纠偏 · SLA 定时执行器（本地演示：仅当页面打开时运行；生产部署需服务端 cron / 调度器）
 * 文件：src/js/api/sla-watch.js｜顶层不访问 window / document / localStorage（仅在 startSlaWatch 内特性检测/可注入）
 *
 * 行为：
 *   · startSlaWatch({ intervalMs=60000, now?, document?, window?, timers?, api?, immediate? })
 *       - 立即执行一次 runAfterSaleSlaScan（幂等）；随后每 intervalMs 定时执行；
 *       - 监听 document.visibilitychange（变为 visible 时）与 window.pageshow / online 时补扫；
 *       - 登录恢复：main.js 的 store.select(session) 回调调用 handle.scanNow('session')；
 *       - 全局单例：运行中重复调用 startSlaWatch 直接返回同一句柄（不重复注册定时器 / 监听器）；
 *       - stop()/stopSlaWatch() 清除定时器并移除监听；之后可重新 start；
 *       - 任何扫描异常（同步抛错 / Promise reject / 返回 ok:false）都被吞掉并计数，不产生未处理拒绝、不影响页面。
 *   · 测试可注入 now（数字或函数）、fake timers（{setInterval, clearInterval}）、fake document/window；
 *     句柄提供 tick()/scanNow(trigger)/whenIdle()/runs/errors/lastResult/lastTrigger/isRunning()/stop()。
 */

import api from './mock-api.js';

export const SLA_WATCH_DEFAULT_INTERVAL_MS = 60000;

let activeHandle = null;

/**
 * @param {{
 *   intervalMs?: number, now?: number|(()=>number), document?: object|null, window?: object|null,
 *   timers?: { setInterval?: Function, clearInterval?: Function }, api?: { runAfterSaleSlaScan?: Function },
 *   immediate?: boolean
 * }} [options]
 */
export function startSlaWatch(options = {}) {
  const opt = options && typeof options === 'object' ? options : {};
  // 防重复注册：已有运行中的单例 → 直接复用（不再注册第二个定时器/监听）
  if (activeHandle && activeHandle.isRunning()) return activeHandle;

  const intervalMs = Math.max(1, Math.trunc(Number(opt.intervalMs)) || SLA_WATCH_DEFAULT_INTERVAL_MS);
  const timers = opt.timers && typeof opt.timers === 'object' ? opt.timers : null;
  const setIntervalFn = timers && typeof timers.setInterval === 'function'
    ? timers.setInterval.bind(timers)
    : typeof setInterval === 'function' ? setInterval : null;
  const clearIntervalFn = timers && typeof timers.clearInterval === 'function'
    ? timers.clearInterval.bind(timers)
    : typeof clearInterval === 'function' ? clearInterval : null;
  const doc = opt.document !== undefined ? opt.document : typeof document !== 'undefined' ? document : null;
  const win = opt.window !== undefined ? opt.window : typeof window !== 'undefined' ? window : null;
  const scanApi = opt.api && typeof opt.api.runAfterSaleSlaScan === 'function' ? opt.api : api;
  const nowOption = opt.now;
  const nowProvider = typeof nowOption === 'function'
    ? nowOption
    : nowOption !== null && nowOption !== undefined && Number.isFinite(Number(nowOption))
      ? () => Number(nowOption)
      : null;

  let stopped = false;
  let timerId = null;
  let scanning = false;
  let lastPromise = Promise.resolve(null);
  let runs = 0;
  let errors = 0;
  let lastResult = null;
  let lastError = null;
  let lastTrigger = '';
  let lastRunAt = 0;
  let skippedOverlap = 0;

  const recordError = (error) => {
    errors += 1;
    lastError = { message: String((error && error.message) || error || 'unknown'), at: Date.now() };
  };

  const scanNow = (trigger = 'manual') => {
    if (stopped) return Promise.resolve(null);
    if (scanning) {
      skippedOverlap += 1;
      return Promise.resolve(null);
    }
    scanning = true;
    lastTrigger = String(trigger || 'manual');
    lastPromise = (async () => {
      try {
        const params = {};
        if (nowProvider) params.now = nowProvider();
        const result = await scanApi.runAfterSaleSlaScan(params);
        runs += 1;
        lastRunAt = Date.now();
        lastResult = result || null;
        if (result && result.ok === false) recordError((result && result.error) || { message: 'scan failed' });
        return result || null;
      } catch (error) {
        // 定时器/扫描异常一律吞掉并计数：不产生未处理 Promise 拒绝，不影响页面
        recordError(error);
        return null;
      } finally {
        scanning = false;
      }
    })();
    return lastPromise;
  };

  const onVisibility = () => {
    if (stopped) return;
    try {
      const state = doc && doc.visibilityState;
      if (!state || state === 'visible') void scanNow('visibility');
    } catch (error) {
      recordError(error);
    }
  };
  const onPageResume = () => {
    if (stopped) return;
    void scanNow('pageshow');
  };

  try {
    if (doc && typeof doc.addEventListener === 'function') doc.addEventListener('visibilitychange', onVisibility);
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('pageshow', onPageResume);
      win.addEventListener('online', onPageResume);
    }
  } catch (error) {
    recordError(error);
  }
  if (setIntervalFn) {
    try {
      timerId = setIntervalFn(() => { void scanNow('interval'); }, intervalMs);
      if (timerId === undefined) timerId = 'timer';
    } catch (error) {
      recordError(error);
      timerId = null;
    }
  }

  const handle = {
    intervalMs,
    get timerId() { return timerId; },
    get runs() { return runs; },
    get errors() { return errors; },
    get skippedOverlap() { return skippedOverlap; },
    get lastResult() { return lastResult; },
    get lastError() { return lastError; },
    get lastTrigger() { return lastTrigger; },
    get lastRunAt() { return lastRunAt; },
    get scanning() { return scanning; },
    isRunning() { return !stopped; },
    scanNow: (trigger) => scanNow(trigger || 'manual'),
    tick: (trigger) => scanNow(trigger || 'manual'),
    whenIdle: () => lastPromise,
    stop() {
      if (stopped) return false;
      stopped = true;
      try {
        if (clearIntervalFn && timerId !== null) clearIntervalFn(timerId);
      } catch (error) {
        recordError(error);
      }
      timerId = null;
      try {
        if (doc && typeof doc.removeEventListener === 'function') doc.removeEventListener('visibilitychange', onVisibility);
        if (win && typeof win.removeEventListener === 'function') {
          win.removeEventListener('pageshow', onPageResume);
          win.removeEventListener('online', onPageResume);
        }
      } catch (error) {
        recordError(error);
      }
      if (activeHandle === handle) activeHandle = null;
      return true;
    },
  };
  activeHandle = handle;
  if (opt.immediate !== false) void scanNow('initial');
  return handle;
}

export function stopSlaWatch() {
  if (activeHandle) return activeHandle.stop();
  return false;
}

export function getSlaWatch() {
  return activeHandle && activeHandle.isRunning() ? activeHandle : null;
}

export default { startSlaWatch, stopSlaWatch, getSlaWatch, SLA_WATCH_DEFAULT_INTERVAL_MS };
