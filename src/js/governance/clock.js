/**
 * 治理层模拟时钟（供近 30 天参考价 / 用户限购窗口 / 年度结算使用）
 * 默认 Date.now；setSimClock/advanceDays 可固定或推进（供 30 天模拟），clearSimClock 恢复真实时间。
 * 注意：仅治理层 sidecar 使用；旧业务（订单/定期购时钟）不受影响。
 */
let simNow = null;

export function nowMs() {
  return simNow === null ? Date.now() : simNow;
}

export function setSimClock(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value <= 0) throw new Error('模拟时钟需为正的毫秒时间戳');
  simNow = Math.trunc(value);
  return simNow;
}

export function advanceDays(days) {
  const step = Number(days);
  if (!Number.isFinite(step)) throw new Error('advanceDays 需要数字天数');
  const base = simNow === null ? Date.now() : simNow;
  simNow = Math.trunc(base + step * 86400000);
  return simNow;
}

export function clearSimClock() {
  simNow = null;
  return nowMs();
}

export function isSimClock() {
  return simNow !== null;
}

/** UTC+8 的自然年（年度服务费封顶/年度结算口径） */
export function yearOf(ms) {
  return new Date(Number(ms) + 8 * 3600000).getUTCFullYear();
}

export default { nowMs, setSimClock, advanceDays, clearSimClock, isSimClock, yearOf };
