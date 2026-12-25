/**
 * 支付草稿存储（sessionStorage）· 演示
 * ------------------------------------------------------------------
 * 为什么只存 sessionStorage：
 *   · 草稿含收货信息与订单快照，不应长期留在本机 localStorage；
 *   · 同一标签页刷新后仍可恢复支付选择；关掉标签页即失效；
 *   · 草稿阶段**不调用 createOrder、不扣批次/库存、不写订单**。
 * 幂等：每份草稿带唯一 clientToken，createOrder 用它识别重复提交（双击/刷新重试只建一单）。
 */

import { session } from './storage.js';
import {
  PAYMENT_DRAFT_TTL_MS,
  buildPaymentDraft,
  draftStatusOf,
} from '../core/payment.js';

export const PAYMENT_DRAFT_PREFIX = 'sxg:payment-draft:';

const randomId = (length = 8) => {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  try {
    if (typeof crypto !== 'undefined' && crypto && typeof crypto.getRandomValues === 'function') {
      const buf = new Uint8Array(length);
      crypto.getRandomValues(buf);
      for (let i = 0; i < length; i += 1) out += alphabet[buf[i] % alphabet.length];
      return out;
    }
  } catch (error) { /* 回退到 Math.random */ }
  for (let i = 0; i < length; i += 1) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
};

/** 去掉过期 / 已完成的旧草稿，避免 sessionStorage 越积越多（只清本命名空间） */
function prune(now = Date.now()) {
  try {
    for (const full of session.keys()) {
      if (!full.startsWith(PAYMENT_DRAFT_PREFIX)) continue;
      const draft = session.get(full, null);
      const status = draftStatusOf(draft, '', now);
      if (status === 'missing' || status === 'expired') session.remove(full);
    }
  } catch (error) { /* 清理失败不影响主流程 */ }
}

const draftKey = (id) => PAYMENT_DRAFT_PREFIX + String(id || '');

/**
 * 新建支付草稿。
 * @param {{ userId:string, receiver:object, lines:Array, totals:object, products?:Map|Array|Function, now?:number }} input
 */
export function createDraft(input = {}) {
  const now = Number(input.now) || Date.now();
  const userId = String(input.userId || '').trim();
  if (!userId) return { ok: false, error: { code: 'UNAUTHORIZED', message: '请先登录后再结算' } };
  if (!Array.isArray(input.lines) || !input.lines.length) {
    return { ok: false, error: { code: 'CART_EMPTY', message: '请先勾选要结算的商品' } };
  }
  prune(now);
  let id = '';
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = 'pd' + now.toString(36) + randomId(6);
    if (!session.get(draftKey(candidate), null)) { id = candidate; break; }
  }
  if (!id) id = 'pd' + now.toString(36) + randomId(10);
  const clientToken = 'pay-' + now.toString(36) + '-' + randomId(12);
  const draft = buildPaymentDraft({ ...input, id, userId, clientToken, now, ttlMs: PAYMENT_DRAFT_TTL_MS });
  session.set(draftKey(id), draft);
  return { ok: true, draft };
}

/** 读取草稿（只读，不改变状态） */
export function readDraft(id) {
  const draft = session.get(draftKey(id), null);
  return draft && typeof draft === 'object' ? draft : null;
}

/** 写回草稿（仅限本页持有的草稿） */
export function saveDraft(draft) {
  if (!draft || !draft.id) return false;
  return session.set(draftKey(draft.id), draft);
}

/** 丢弃草稿（用户取消支付返回购物车时调用；不创建订单、不动购物车） */
export function discardDraft(id) {
  if (!id) return false;
  session.remove(draftKey(id));
  return true;
}

/** 校验草稿对当前用户是否可用：{ status, draft } */
export function inspectDraft(id, userId, now = Date.now()) {
  const draft = readDraft(id);
  if (!draft) return { status: 'missing', draft: null };
  return { status: draftStatusOf(draft, userId, now), draft };
}

/** 标记已确认（建单成功后调用，保留 orderId 以便刷新时直接展示成功态而不重复建单） */
export function markConfirmed(id, orderId, now = Date.now()) {
  const draft = readDraft(id);
  if (!draft) return null;
  const next = { ...draft, status: 'confirmed', orderId: String(orderId || ''), confirmedAt: Number(now) || Date.now() };
  saveDraft(next);
  return next;
}

export default { PAYMENT_DRAFT_PREFIX, createDraft, readDraft, saveDraft, discardDraft, inspectDraft, markConfirmed };
