/**
 * 计划上架（未发售 → 投票/预定 → 双门槛 → 商家确认 → 上架）· 本地演示 API
 * ------------------------------------------------------------------
 * sidecar：sxg:plan-listings（主表）+ sxg:plan-listing:{votes,preorders,notices,orders,deposit-ledger,credits}
 * 时钟：governance/clock.js#nowMs()（可 setSimClock/advanceDays 做超时/退款测试）；金额整数分；全部为演示台账，不真实扣款/退款/补贴。
 * 复用 governance/policy.js 的必需品判定与毛利上限；不改 core；上架前不写治理服务费/参考价（recordDeal 不调用）。
 */
import { local } from './storage.js';
import { currentUser } from './bounty-store.js';
import { nowMs } from '../governance/clock.js';
import { classifyCategory, GOVERNANCE_POLICY, HOLIDAYS } from '../governance/policy.js';
import { ERROR_CODES, STORAGE_KEYS } from '../core/constants.js';
import { sanitizeListingImages, validateListingMediaDraft } from '../core/listing-media.js';
import { adjustEnterpriseCredit, checkBuyerRisk, flagBuyerRiskReview, getEnterpriseProfile, recordDeal as recordGovernanceDeal, recordMerchantPenalty } from './governance-api.js';

export const PL_KEYS = {
  listings: 'sxg:plan-listings',
  votes: 'sxg:plan-listing:votes',
  preorders: 'sxg:plan-listing:preorders',
  notices: 'sxg:plan-listing:notices',
  orders: 'sxg:plan-listing:orders',
  ledger: 'sxg:plan-listing:deposit-ledger',
  credits: 'sxg:plan-listing:credits',
};
export const LISTING_STATUS = {
  warming: 'warming', awaiting: 'awaiting-merchant', onSale: 'on-sale',
  noResponse: 'merchant-no-response', expiredPending: 'expired-pending-merchant', ended: 'ended',
};
export const LISTING_STATUS_LABEL = {
  warming: '预热中 · 未发售', 'awaiting-merchant': '双门槛已达 · 待商家确认', 'on-sale': '已上架 · 正式发售',
  'merchant-no-response': '商家无响应', 'expired-pending-merchant': '已到期 · 待商家处理', ended: '已结束',
};
export const PREORDER_STATUS_LABEL = {
  reserved: '有效预定（定金已缴·演示）', 'refunded-cooling': '冷静期内取消 · 已全额退定（演示）', forfeited: '超冷静期取消 · 定金不退（演示）',
  'refunded-merchant': '商家原因取消/手动结束 · 双倍返还（演示）', 'refunded-not-met': '未达门槛/宽限结束 · 全额退定（演示）', 'refunded-no-response': '商家无响应 · 全额退定（演示）', converted: '已转正式订单（演示）',
};
export const DEPOSIT_LEDGER_LABEL = {
  'deposit-paid': '已缴定金（demo · paid-demo）', 'refund-full': '全额退定（演示）', 'refund-double': '双倍返还（演示）', forfeit: '逾期/超冷静期取消 · 定金不退（演示）',
  'free-service-credit': '差价补贴 · 免费服务额度（演示）',
};
const DAY_MS = 86400000;
const HOUR_MS = 3600000;
const COOLING_MS = 36 * HOUR_MS;
const GRACE_DAYS = 7;
const ESSENTIAL_CONFIRM_DAYS = 3;
const NON_ESSENTIAL_CONFIRM_WORKDAYS = 7;
const ok = (data) => ({ ok: true, data, error: null });
const fail = (code, message, extra) => ({ ok: false, data: null, error: { code, message, ...(extra || {}) } });
const intOf = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.trunc(n) : NaN; };
const read = (key, fallback) => { const v = local.get(key, fallback); return v === null || v === undefined ? fallback : v; };
const write = (key, value) => local.set(key, value);
const yuan = (cents) => '¥' + (Number(cents || 0) / 100).toFixed(2);
const nowOr = (atMs) => (Number.isFinite(Number(atMs)) ? Number(atMs) : nowMs());
export { yuan };

/** 定金 = 预计上架价 × 数量 × 比例（四舍五入到分） */
export function computeDepositCents(plannedPriceCents, qty, depositRateBp) {
  const price = intOf(plannedPriceCents); const n = intOf(qty); const bp = intOf(depositRateBp);
  if (!(price > 0) || !(n > 0) || !(bp > 0)) return NaN;
  const raw = Math.round((price * n * bp) / 10000);
  // F8 修复：每笔最低定金 ¥1.00（100 分，可配置 GOVERNANCE_POLICY.minDepositCents）
  const cents = Math.max(Math.max(0, intOf(GOVERNANCE_POLICY.minDepositCents) || 0), raw);
  return Number.isSafeInteger(cents) ? cents : NaN;
}
export { COOLING_MS };

/** 7 个工作日（周一至周五，不含法定节假日/调休——演示口径），保持时刻不变 */
export function addWorkingDays(ms, workdays) {
  let cursor = Number(ms); let counted = 0; let guard = 0;
  const holidays = (GOVERNANCE_POLICY.holidays || HOLIDAYS || []).map(String);
  while (counted < workdays && guard < 400) {
    cursor += DAY_MS; guard += 1;
    const d = new Date(cursor + 8 * HOUR_MS);
    const wd = d.getUTCDay();
    const dateKey = d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
    // 工作日 = 周一至周五 且 非法定节假日（演示口径：仅跳过 HOLIDAYS 里的日期，如 2027-01-01 元旦）
    if (wd >= 1 && wd <= 5 && holidays.indexOf(dateKey) < 0) counted += 1;
  }
  return cursor;
}
/** 商家确认截止：从达标时刻起算，必需品 3 个自然日，非必需 7 个工作日 */
export function computeConfirmDeadline(atMs, categoryId) {
  const essential = classifyCategory(categoryId).essential;
  return essential ? Number(atMs) + ESSENTIAL_CONFIRM_DAYS * DAY_MS : addWorkingDays(Number(atMs), NON_ESSENTIAL_CONFIRM_WORKDAYS);
}
/**
 * 差价补贴（F2/F9/F3）：只有 launchPrice < plannedPrice 且 buyerId !== merchantId 才补贴；
 * 单笔补贴 = min((planned−launch)×qty, round(planned×qty×20%))；超出上限截断并记 subsidyCapped。
 * 返回 {subsidyCents, rawSubsidyCents, capCents, subsidyCapped, eligible}
 */
export function computeSubsidyCents(plannedPriceCents, launchPriceCents, qty, options = {}) {
  const planned = intOf(plannedPriceCents); const launch = intOf(launchPriceCents); const n = intOf(qty);
  const merchantId = String(options.merchantId || ''); const buyerId = String(options.buyerId || '');
  const capBp = Number.isFinite(Number(GOVERNANCE_POLICY.subsidyCapBp)) ? Number(GOVERNANCE_POLICY.subsidyCapBp) : 1500;
  const platformBudget = Number.isFinite(Number(GOVERNANCE_POLICY.subsidyMonthlyBudgetCents)) ? Number(GOVERNANCE_POLICY.subsidyMonthlyBudgetCents) : 500000;
  const merchantCap = Number.isFinite(Number(GOVERNANCE_POLICY.subsidyMerchantMonthlyCapCents)) ? Number(GOVERNANCE_POLICY.subsidyMerchantMonthlyCapCents) : 100000;
  const zero = { subsidyCents: 0, rawSubsidyCents: 0, capCents: 0, platformRemainingBefore: 0, merchantRemainingBefore: 0, platformBudgetCents: platformBudget, merchantCapCents: merchantCap, subsidyCapped: false, budgetCapped: false, merchantCapped: false, eligible: false, reason: '' };
  if (!(planned > 0) || !(launch > 0) || !(n > 0) || launch >= planned) return { ...zero, reason: 'no-discount-or-invalid' };
  const raw = (planned - launch) * n;
  const cap = Math.round((planned * n * capBp) / 10000);
  // N8（task-72）：生活必需品不补贴（0 费已体现非营利；降价由商家自行承担）
  const essential = options.essential === true || (options.categoryId ? classifyCategory(options.categoryId).essential : false);
  if (essential) return { ...zero, rawSubsidyCents: raw, capCents: cap, reason: 'necessity-no-subsidy' };
  // B6：自买/关联交易（同一账号）不补贴
  if (merchantId && buyerId && merchantId === buyerId) return { ...zero, rawSubsidyCents: raw, capCents: cap, eligible: false, reason: 'self-dealing-excluded' };
  // 月度平台预算 / 单商家月度上限（已用额度由调用方按当月经治理入账的 credits 汇总传入）
  const usedPlatform = Math.max(0, intOf(options.usedPlatformCents) || 0);
  const usedMerchant = Math.max(0, intOf(options.usedMerchantCents) || 0);
  const platformRemaining = Math.max(0, platformBudget - usedPlatform);
  const merchantRemaining = Math.max(0, merchantCap - usedMerchant);
  const baseAllowed = Math.min(raw, cap);
  const subsidy = Math.max(0, Math.min(baseAllowed, platformRemaining, merchantRemaining));
  const subsidyCapped = raw > cap;
  const budgetCapped = platformRemaining < baseAllowed;
  const merchantCapped = merchantRemaining < baseAllowed;
  const reasons = [];
  if (subsidyCapped) reasons.push('cap-' + (capBp / 100) + 'pct-truncated');
  if (budgetCapped) reasons.push(platformRemaining <= 0 ? 'platform-monthly-budget-exhausted' : 'platform-monthly-budget-truncated');
  if (merchantCapped) reasons.push(merchantRemaining <= 0 ? 'merchant-monthly-cap-exhausted' : 'merchant-monthly-cap-truncated');
  if (!reasons.length) reasons.push('within-caps');
  return { subsidyCents: subsidy, rawSubsidyCents: raw, capCents: cap, platformRemainingBefore: platformRemaining, merchantRemainingBefore: merchantRemaining, platformBudgetCents: platformBudget, merchantCapCents: merchantCap, subsidyCapped, budgetCapped, merchantCapped, eligible: true, reason: reasons.join('+') };
}
/** 当月键（UTC+8，YYYY-MM），用于月度补贴预算/商家上限归集 */
export function monthKeyOf(ms) { const d = new Date(Number(ms) + 8 * HOUR_MS); return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0'); }

function readListings() { const list = read(PL_KEYS.listings, []); return Array.isArray(list) ? list : []; }
function writeListings(list) { return write(PL_KEYS.listings, list); }
function readVotes() { const m = read(PL_KEYS.votes, {}); return m && typeof m === 'object' && !Array.isArray(m) ? m : {}; }
function readPreorders() { const l = read(PL_KEYS.preorders, []); return Array.isArray(l) ? l : []; }
function readNotices() { const l = read(PL_KEYS.notices, []); return Array.isArray(l) ? l : []; }
function readOrders() { const l = read(PL_KEYS.orders, []); return Array.isArray(l) ? l : []; }
function readLedger() { const l = read(PL_KEYS.ledger, []); return Array.isArray(l) ? l : []; }
function readCredits() { const l = read(PL_KEYS.credits, []); return Array.isArray(l) ? l : []; }
const findListing = (id) => readListings().find((l) => l && l.id === String(id || '')) || null;
export function getListingByProduct(productId) { return readListings().find((l) => l && l.productId === String(productId || '')) || null; }
function pushNotice(userId, listingId, type, message, at, extra = {}) {
  const list = readNotices();
  const record = { id: 'PN' + at + '-' + (list.length + 1), userId: String(userId || ''), listingId: String(listingId || ''), type, message, at, read: false, ...extra };
  write(PL_KEYS.notices, list.concat([record]));
  return record;
}
function votesCountOf(listingId) { return Object.keys(readVotes()[String(listingId)] || {}).length; }
function activePreordersOf(listingId) { return readPreorders().filter((p) => p.listingId === String(listingId) && p.status === 'reserved'); }
function intentQtyOf(listingId) { return activePreordersOf(listingId).reduce((sum, p) => sum + intOf(p.qty), 0); }
function thresholdMet(listing, now) { return votesCountOf(listing.id) >= listing.targetVotes && intentQtyOf(listing.id) >= listing.targetIntentQty; }
/** 历史峰值（F12）：保留曾达到的最高投票人数/采购意愿数量与是否曾达成双门槛，转单/退款/结束后不清零 */
function touchPeaks(listing) {
  const votes = votesCountOf(listing.id);
  const intent = intentQtyOf(listing.id);
  listing.peakVotes = Math.max(intOf(listing.peakVotes) || 0, votes);
  listing.peakIntentQty = Math.max(intOf(listing.peakIntentQty) || 0, intent);
  if (votes >= listing.targetVotes && intent >= listing.targetIntentQty) listing.everReached = true;
  if (listing.status === LISTING_STATUS.awaiting || listing.status === LISTING_STATUS.onSale || listing.status === LISTING_STATUS.noResponse) listing.everReached = true;
  return listing;
}

/** 内部：把一条 listing 的退款模式落到预订单/台账/通知（full=全额退；double=双倍返还） */
function settleReservedPreorders(listing, mode, now, statusForPreorder, noticeType, noticeText) {
  const preorders = readPreorders(); const ledger = readLedger(); const notices = [];
  let affected = 0; let totalRefund = 0;
  preorders.forEach((p) => {
    if (p.listingId !== listing.id || p.status !== 'reserved') return;
    const refund = mode === 'double' ? p.depositCents * 2 : (mode === 'full' ? p.depositCents : 0);
    p.status = statusForPreorder; p.refundCents = refund; p.closedAt = now; p.closeReason = noticeType;
    if (mode === 'double') p.compensationCents = p.depositCents;
    affected += 1; totalRefund += refund;
    ledger.push({ id: 'DL' + now + '-' + (ledger.length + 1), type: mode === 'double' ? 'refund-double' : 'refund-full', amountCents: refund, depositCents: p.depositCents, preorderId: p.id, listingId: p.listingId, userId: p.userId, merchantId: listing.merchantId, at: now, note: mode === 'double' ? '商家原因（无响应/取消）：双倍返还定金（演示，不真实打款）' : '全额退还定金（演示，不真实打款）' });
    pushNotice(p.userId, listing.id, noticeType, noticeText.replace('{amount}', yuan(refund)), now, { preorderId: p.id, refundCents: refund });
  });
  write(PL_KEYS.preorders, preorders); write(PL_KEYS.ledger, ledger);
  return { affected, totalRefund };
}

/** 把所有 listing 按模拟时钟推进到当前状态（自动流转：到期待处理 → 宽限结束；待确认 → 商家无响应） */
export function refreshAll(atMs) {
  const now = nowOr(atMs);
  const listings = readListings();
  let changed = 0;
  listings.forEach((listing) => {
    let dirty = false;
    if (listing.peakVotes === undefined) listing.peakVotes = 0;
    if (listing.peakIntentQty === undefined) listing.peakIntentQty = 0;
    if (listing.everReached === undefined) listing.everReached = false;
    const beforePeaks = listing.peakVotes + '|' + listing.peakIntentQty + '|' + listing.everReached;
    if (listing.status === LISTING_STATUS.warming && now >= listing.warmupDeadline) {
      if (thresholdMet(listing, now)) {
        listing.status = LISTING_STATUS.awaiting; listing.thresholdReachedAt = now; listing.confirmDeadline = computeConfirmDeadline(now, listing.categoryId); dirty = true;
        touchPeaks(listing);
        pushNotice(listing.merchantId, listing.id, 'threshold-met', '「' + listing.title + '」双门槛已达成，请在确认期限内确认上架（必需品 3 个自然日 / 非必需 7 个工作日）；超时未确认将按「商家无响应」自动取消预定并全额退还定金（演示）。', now);
      } else {
        listing.status = LISTING_STATUS.expiredPending; listing.expiredAt = listing.warmupDeadline; listing.graceUntil = listing.warmupDeadline + GRACE_DAYS * DAY_MS; dirty = true;
        touchPeaks(listing);
        pushNotice(listing.merchantId, listing.id, 'expired-pending-merchant', '「' + listing.title + '」预热已到期但未达双门槛：仅提醒商家处理（不自动延期）。请手动延期（设新截止）或手动结束；宽限 ' + GRACE_DAYS + ' 个自然日至 ' + new Date(listing.graceUntil).toLocaleString() + '，仍未处理将自动结束并全额退定（演示）。', now);
      }
    }
    if (listing.status === LISTING_STATUS.expiredPending && now >= listing.graceUntil) {
      listing.status = LISTING_STATUS.ended; listing.endReason = 'grace-expired'; listing.endedAt = now; dirty = true;
      const r = settleReservedPreorders(listing, 'full', now, 'refunded-not-met', 'refund-not-met', '「' + listing.title + '」宽限期内商家未处理，已自动结束，全额退还定金 {amount}（演示，不真实打款）。');
      listing.lastRefundAffected = r.affected; listing.lastRefundTotalCents = r.totalRefund;
    }
    if (listing.status === LISTING_STATUS.awaiting && now >= listing.confirmDeadline) {
      // 口径（用户专门回答）：超时未确认 → merchant-no-response → 自动取消预定并【全额退定金】；双倍仅用于商家主动取消/手动结束/未上架失败
      touchPeaks(listing);
      // 必须在 settleReservedPreorders 把预定改为 refunded 之前判定历史异常冷却（N5 防御）
      const legacyCooling = activePreordersOf(listing.id).filter((p) => intOf(p.coolingUntil) >= intOf(listing.confirmDeadline));
      listing.status = LISTING_STATUS.noResponse; listing.endedAt = now; listing.endReason = 'merchant-no-response'; dirty = true;
      const r = settleReservedPreorders(listing, 'full', now, 'refunded-no-response', 'refund-no-response', '「' + listing.title + '」商家在确认期限内未响应（超时未确认）：已自动取消预定并全额退还定金 {amount}（演示，不真实打款）。');
      listing.lastRefundAffected = r.affected; listing.lastRefundTotalCents = r.totalRefund;
      // F5 责任对齐：买家全额退；商家信用 -15、记违规 merchant-no-response、noResponseCount+1；<60 自动限制
      // N5 防御（task-70）：正常路径 reserve 仅 warming，已有预定冷却期必然早于确认截止；若历史/异常数据中仍有 coolingUntil >= confirmDeadline 的预定导致商家无法确认，本次不扣信用/不计无响应
      if (legacyCooling.length === 0) {
        const penalty = adjustEnterpriseCredit(listing.merchantId, -(Number(GOVERNANCE_POLICY.noResponseCreditPenalty) || 15), 'merchant-no-response', '超时未确认上架（商家无响应）：' + listing.id);
        if (penalty.ok) {
          listing.noResponseCreditPenalty = Number(GOVERNANCE_POLICY.noResponseCreditPenalty) || 15;
          listing.merchantCreditAfterPenalty = penalty.data.profile.creditScore;
        }
        // task-72 F5/N6：商家现金等价惩罚 = 本次全额退定总额 1×，记治理演示台账 merchant-penalties（应计不真实扣款）
        const cashPenalty = recordMerchantPenalty({ merchantId: listing.merchantId, listingId: listing.id, type: 'merchant-no-response', baseCents: r.totalRefund, penaltyCents: r.totalRefund, atMs: now, note: '商家无响应：按本次全额退定总额 1× 计演示现金等价惩罚（应计不真实扣款）' });
        listing.noResponsePenaltyCents = r.totalRefund;
        listing.merchantPenaltyRecordId = cashPenalty.ok ? cashPenalty.data.penalty.id : null;
        const autoUntilText = penalty.ok && penalty.data.autoBlacklisted && penalty.data.autoBlacklistUntil ? '（自动限制至 ' + new Date(penalty.data.autoBlacklistUntil).toLocaleString() + ' 自动解除并恢复至 60）' : '';
        pushNotice(listing.merchantId, listing.id, 'merchant-no-response', '「' + listing.title + '」已超时未确认上架，状态：商家无响应；已自动取消 ' + r.affected + ' 笔有效预定并全额退还定金合计 ' + yuan(r.totalRefund) + '（演示）。信用惩罚：信用分 -' + (Number(GOVERNANCE_POLICY.noResponseCreditPenalty) || 15) + '，当前 ' + (penalty.ok ? penalty.data.profile.creditScore : '—') + ' 分' + (penalty.ok && penalty.data.autoBlacklisted ? '（低于 60 分，已自动限制' + autoUntilText + '）' : '') + '。现金等价惩罚（演示应计）：' + yuan(r.totalRefund) + '（1× 退定总额，不真实扣款）。', now);
      } else {
        listing.creditPenaltySkippedReason = 'legacy-cooling-active-at-deadline';
        listing.legacyCoolingCount = legacyCooling.length;
        pushNotice(listing.merchantId, listing.id, 'merchant-no-response', '「' + listing.title + '」已超时未确认上架，状态：商家无响应；已自动取消 ' + r.affected + ' 笔有效预定并全额退还定金合计 ' + yuan(r.totalRefund) + '（演示）。检测到 ' + legacyCooling.length + ' 笔历史预定冷却期跨过确认截止（N5 防御）：本次不扣信用、不计无响应。', now);
      }
    }
    touchPeaks(listing);
    if (listing.peakVotes + '|' + listing.peakIntentQty + '|' + listing.everReached !== beforePeaks) dirty = true;
    if (dirty) { listing.updatedAt = now; changed += 1; }
  });
  if (changed) writeListings(listings);
  return { changed, at: now };
}

/** 对外：按模拟时钟刷新所有计划上架状态 */
export function refreshListings() { const r = refreshAll(nowMs()); return ok({ changed: r.changed, at: r.at }); }

function viewOf(listing, now, userId) {
  const uid = userId === undefined ? (currentUser() || {}).id : userId;
  const votes = readVotes()[listing.id] || {};
  const votesCount = Object.keys(votes).length;
  const intentQty = intentQtyOf(listing.id);
  return {
    ...listing, statusLabel: LISTING_STATUS_LABEL[listing.status] || listing.status,
    votesCount, intentQty, targetVotes: listing.targetVotes, targetIntentQty: listing.targetIntentQty,
    thresholdMet: votesCount >= listing.targetVotes && intentQty >= listing.targetIntentQty,
    myVote: Boolean(uid && votes[uid]), myPreorders: readPreorders().filter((p) => p.listingId === listing.id && p.userId === uid),
    activePreorderCount: activePreordersOf(listing.id).length,
  };
}

/* ============================ 创建 / 转换已有商品 ============================ */
export function createListing(payload = {}) {
  const user = currentUser();
  if (!user) return fail('UNAUTHORIZED', '请先登录');
  // F2 修复：接入治理企业档案——黑名单 / 信用分 <60 不得创建或运营计划上架
  const restricted = merchantRestriction(user.id);
  if (restricted) return restricted;
  const now = nowMs();
  refreshAll(now);
  const title = String(payload.title || '').trim();
  if (title.length < 2 || title.length > 60) return fail('PL_INVALID', '商品标题需 2–60 字', { field: 'title' });
  const description = String(payload.description || '').trim();
  if (description.length > 300) return fail('PL_INVALID', '描述不超过 300 字', { field: 'description' });
  // F14（task-72）：成本凭证说明可选（≤100 字）；costVerified 默认 false（自报待核验），由 verifyListingCost 演示审核置 true
  const costProof = String(payload.costProof || '').trim();
  const proofMax = Number(GOVERNANCE_POLICY.costProofMaxLen) || 100;
  if (costProof.length > proofMax) return fail('PL_INVALID', '成本凭证说明最多 ' + proofMax + ' 字', { field: 'costProof' });
  const categories = local.get(STORAGE_KEYS.categories, []);
  const catList = Array.isArray(categories) ? categories : [];
  const categoryId = String(payload.categoryId || '').trim();
  const catHit = catList.find((c) => c && c.id === categoryId);
  if (!categoryId || (catList.length && !catHit)) return fail('PL_INVALID', '请选择有效分类', { field: 'categoryId' });
  const categoryName = catHit ? catHit.name : String(payload.categoryName || categoryId);
  const specLabel = String(payload.specLabel || '').trim();
  if (!specLabel || specLabel.length > 30) return fail('PL_INVALID', '请填写规格（1–30 字）', { field: 'specLabel' });
  const unit = String(payload.unit || '').trim();
  if (!unit || unit.length > 6) return fail('PL_INVALID', '请填写单位（1–6 字）', { field: 'unit' });
  const plannedPriceCents = intOf(payload.plannedPriceCents);
  if (!Number.isInteger(plannedPriceCents) || plannedPriceCents < 1 || plannedPriceCents > 100000000) return fail('PL_INVALID', '预计上架价需大于 0 且不超过 1,000,000 元', { field: 'plannedPriceCents' });
  if (payload.costCents === undefined || payload.costCents === null || payload.costCents === '') return fail('PL_COST_REQUIRED', '预估成本必填（将在商品页公开显示金额）', { field: 'costCents' });
  const costCents = intOf(payload.costCents);
  if (!Number.isInteger(costCents) || costCents < 0 || costCents > 100000000) return fail('PL_INVALID', '预估成本需为 0–1,000,000 元的金额（精确到分）', { field: 'costCents' });
  const depositRateBp = payload.depositRateBp === undefined || payload.depositRateBp === null || payload.depositRateBp === '' ? 1000 : intOf(payload.depositRateBp);
  if (!Number.isInteger(depositRateBp) || depositRateBp < 100 || depositRateBp > 2000) return fail('PL_INVALID', '定金比例需在 1%–20%（100–2000 bp）之间', { field: 'depositRateBp' });
  const targetVotes = intOf(payload.targetVotes); const targetIntentQty = intOf(payload.targetIntentQty);
  if (!Number.isInteger(targetVotes) || targetVotes < 1 || targetVotes > 1000000) return fail('PL_INVALID', '目标投票人数需为正整数', { field: 'targetVotes' });
  if (!Number.isInteger(targetIntentQty) || targetIntentQty < 1 || targetIntentQty > 999999) return fail('PL_INVALID', '目标采购意愿数量需为正整数', { field: 'targetIntentQty' });
  const warmupDeadline = Number(payload.warmupDeadline);
  if (!Number.isFinite(warmupDeadline) || warmupDeadline <= now) return fail('PL_INVALID', '预热截止时间必填且必须晚于当前时间', { field: 'warmupDeadline' });
  const expectedLaunchDate = payload.expectedLaunchDate === undefined || payload.expectedLaunchDate === null || payload.expectedLaunchDate === '' ? null : Number(payload.expectedLaunchDate);
  if (expectedLaunchDate !== null && !Number.isFinite(expectedLaunchDate)) return fail('PL_INVALID', '预计上架日不合法', { field: 'expectedLaunchDate' });
  const cls = classifyCategory(categoryId);
  const marginBp = Math.round(((plannedPriceCents - costCents) / plannedPriceCents) * 10000);
  if (cls.essential && marginBp > GOVERNANCE_POLICY.necessityMarginCapBp) {
    return fail('PL_LISTING_MARGIN_CAP', '生活必需品（' + cls.label + '）预估毛利率不得超过 ' + (GOVERNANCE_POLICY.necessityMarginCapBp / 100) + '%（当前 ' + (marginBp / 100).toFixed(1) + '%，预计上架价 ' + yuan(plannedPriceCents) + '，预估成本 ' + yuan(costCents) + '）', { field: 'plannedPriceCents' });
  }
  // 计划上架：含税声明（仅展示，不改价格/不重算税费，默认不含税）+ 本地图片（最多 6 张、单张 ≤500KB、JPG/PNG/WEBP）
  const mediaError = validateListingMediaDraft({ taxIncluded: payload.taxIncluded, images: payload.images });
  if (mediaError) return fail('PL_INVALID', mediaError.message, { field: mediaError.field });
  const taxIncluded = payload.taxIncluded === true;
  const images = sanitizeListingImages(payload.images);
  const listings = readListings();
  const existingProduct = String(payload.productId || '').trim();
  let productId = existingProduct;
  let source = 'new';
  if (existingProduct) {
    source = 'existing';
    if (listings.some((l) => l.productId === existingProduct)) return fail('PL_ALREADY_LISTED', '该商品已存在计划上架记录（同一商品仅允许一条）', { field: 'productId' });
  } else {
    productId = 'lp-' + now + '-' + (listings.length + 1);
  }
  const id = 'LS' + now + '-' + (listings.length + 1);
  const listing = {
    id, productId, source, title, description, categoryId, categoryName, specLabel, unit,
    plannedPriceCents, costCents, marginBp, essential: cls.essential, depositRateBp,
    costProof, costVerified: false, costVerifiedAt: null, costVerifiedBy: null, costVerifiedByName: '',
    targetVotes, targetIntentQty, warmupDeadline, expectedLaunchDate,
    taxIncluded, images,
    status: LISTING_STATUS.warming, thresholdReachedAt: null, confirmDeadline: null,
    expiredAt: null, graceUntil: null, launchedAt: null, launchPriceCents: null, endedAt: null, endReason: '',
    peakVotes: 0, peakIntentQty: 0, everReached: false,
    extensions: [], merchantId: user.id, merchantName: user.nickname || '', createdAt: now, updatedAt: now,
    demo: true,
  };
  const wrote = writeListings(listings.concat([listing]));
  if (wrote === false && local.persistent) {
    // 回滚内存降级区：失败后列表仍为旧数据，不出现未持久化的幽灵计划上架
    writeListings(listings);
    return fail(ERROR_CODES.QUOTA_EXCEEDED, '本机存储空间不足，计划上架（含图片）未能保存；请减少图片数量或清理演示数据后重试', { field: 'images' });
  }
  pushNotice(user.id, id, 'listing-created', '已创建计划上架「' + title + '」（未发售 · 预热中）；双门槛：投票 ' + targetVotes + ' 人 且 采购意愿 ' + targetIntentQty + ' ' + unit + '；定金比例 ' + (depositRateBp / 100) + '%；预热截止 ' + new Date(warmupDeadline).toLocaleString() + '。全部为演示数据，不真实收款。', now);
  return ok({ listing: viewOf(listing, now) });
}
/** 已有商品转计划上架（同一 createListing，只是带 productId；单独导出便于 UI/测试语义清晰） */
export function convertProductToListing(payload = {}) { return createListing({ ...payload, source: 'existing' }); }

/**
 * F14 成本核验（演示审核）：置 costVerified=true、costVerifiedAt/By；可选凭证说明已由 createListing 的 costProof 记录。
 * 仅本机标记，**不核验真实凭证/发票/抽检**；建议用非商家账号或平台审核员演示，但为本地演示允许任一登录账号（通知会记录操作者）。
 */
export function verifyListingCost(listingId, options = {}) {
  const user = currentUser();
  if (!user) return fail('UNAUTHORIZED', '请先登录');
  const now = nowMs(); refreshAll(now);
  const listings = readListings(); const listing = listings.find((l) => l.id === String(listingId || ''));
  if (!listing) return fail('PL_NOT_FOUND', '计划上架不存在');
  if (listing.costVerified === true) return ok({ listing: viewOf(listing, now, user.id), already: true });
  listing.costVerified = true; listing.costVerifiedAt = now; listing.costVerifiedBy = user.id; listing.costVerifiedByName = user.nickname || user.id;
  listing.costVerificationNote = (options.note ? String(options.note) : '演示审核') + '（仅本机状态标记，未经真实凭证/发票/抽检核验）';
  listing.updatedAt = now;
  writeListings(listings);
  pushNotice(listing.merchantId, listing.id, 'cost-verified', '「' + listing.title + '」预估成本已被标记为「已核验（演示）」，操作者 ' + (user.nickname || user.id) + '；凭证说明：' + (listing.costProof || '无（自报）') + '。仅为演示审核，未经真实凭证核验。', now);
  return ok({ listing: viewOf(listing, now, user.id), already: false });
}

/** 商家运营资格（治理档案）：黑名单 → PL_MERCHANT_BLACKLISTED；信用分 < lowCreditThreshold → PL_MERCHANT_LOW_CREDIT */
function merchantRestriction(userId) {
  const profile = getEnterpriseProfile(String(userId || ''));
  const threshold = Number.isFinite(Number(GOVERNANCE_POLICY.lowCreditThreshold)) ? Number(GOVERNANCE_POLICY.lowCreditThreshold) : 60;
  if (profile.blacklist) return fail('PL_MERCHANT_BLACKLISTED', '该企业已被列入黑名单' + (profile.blacklistReason ? '（' + profile.blacklistReason + '）' : '') + '，不能创建或运营计划上架');
  if (intOf(profile.creditScore) < threshold) return fail('PL_MERCHANT_LOW_CREDIT', '企业信用分 ' + intOf(profile.creditScore) + ' 低于 ' + threshold + ' 分，暂不能创建或运营计划上架');
  return null;
}

/* ============================ 投票 ============================ */
export function castVote(listingId) {
  const user = currentUser();
  if (!user) return fail('UNAUTHORIZED', '请先登录后投票');
  const now = nowMs(); refreshAll(now);
  const listings = readListings(); const listing = listings.find((l) => l.id === String(listingId || ''));
  if (!listing) return fail('PL_NOT_FOUND', '计划上架不存在');
  if (user.id === listing.merchantId) return fail('PL_SELF_DEALING', '商家不能给自己的计划上架投票（禁止自投）');
  if (listing.status !== LISTING_STATUS.warming) return fail('PL_VOTING_CLOSED', '当前状态不可投票：' + (LISTING_STATUS_LABEL[listing.status] || listing.status));
  const votes = readVotes(); const map = votes[listing.id] && typeof votes[listing.id] === 'object' ? votes[listing.id] : {};
  if (map[user.id]) return ok({ voted: true, already: true, listing: viewOf(listing, now, user.id) });
  map[user.id] = now; votes[listing.id] = map; write(PL_KEYS.votes, votes);
  if (thresholdMet(listing, now)) {
    listing.status = LISTING_STATUS.awaiting; listing.thresholdReachedAt = now; listing.confirmDeadline = computeConfirmDeadline(now, listing.categoryId);
    pushNotice(listing.merchantId, listing.id, 'threshold-met', '「' + listing.title + '」双门槛已达成（投票 ' + votesCountOf(listing.id) + '/' + listing.targetVotes + '，采购意愿 ' + intentQtyOf(listing.id) + '/' + listing.targetIntentQty + '）。请商家在 ' + new Date(listing.confirmDeadline).toLocaleString() + ' 前确认上架；超时未确认 → 商家无响应，自动取消预定并全额退还定金（演示）。', now);
    pushNotice(user.id, listing.id, 'threshold-met-user', '「' + listing.title + '」双门槛已达成，等待商家确认上架；商家确认后你的预定将自动转正式订单（演示）。', now);
  }
  touchPeaks(listing);
  listing.updatedAt = now;
  writeListings(listings);
  return ok({ voted: true, already: false, listing: viewOf(listing, now, user.id) });
}
export function cancelVote(listingId) {
  const user = currentUser();
  if (!user) return fail('UNAUTHORIZED', '请先登录');
  const now = nowMs(); refreshAll(now);
  const listings = readListings(); const listing = listings.find((l) => l.id === String(listingId || ''));
  if (!listing) return fail('PL_NOT_FOUND', '计划上架不存在');
  if (user.id === listing.merchantId) return fail('PL_SELF_DEALING', '商家不能取消自己计划上架的投票（禁止自投）');
  if (listing.status !== LISTING_STATUS.warming && listing.status !== LISTING_STATUS.awaiting) return fail('PL_VOTING_CLOSED', '当前状态不可取消投票：' + (LISTING_STATUS_LABEL[listing.status] || listing.status));
  const votes = readVotes(); const map = votes[listing.id] && typeof votes[listing.id] === 'object' ? votes[listing.id] : {};
  if (!map[user.id]) return ok({ cancelled: false, listing: viewOf(listing, now, user.id) });
  delete map[user.id]; votes[listing.id] = map; write(PL_KEYS.votes, votes);
  // B3（task-72）：一旦达标（awaiting-merchant / everReached=true），取消投票不再回退 warming、不清 reachedAt/confirmDeadline/everReached
  if (listing.status === LISTING_STATUS.awaiting) {
    pushNotice(listing.merchantId, listing.id, 'post-threshold-cancel', '「' + listing.title + '」已达标后有用户取消投票（峰值保留，当前票数可能低于目标）；按达标稳定条款状态保持待商家确认，不回退预热、不重置达标时间与确认期限。', now);
  }
  touchPeaks(listing);
  listing.updatedAt = now;
  writeListings(listings);
  return ok({ cancelled: true, listing: viewOf(listing, now, user.id) });
}

/* ============================ 预定 / 定金 ============================ */
export function reserve(listingId, qtyRaw = 1) {
  const user = currentUser();
  if (!user) return fail('UNAUTHORIZED', '请先登录后预定');
  const now = nowMs(); refreshAll(now);
  const listings = readListings(); const listing = listings.find((l) => l.id === String(listingId || ''));
  if (!listing) return fail('PL_NOT_FOUND', '计划上架不存在');
  if (user.id === listing.merchantId) return fail('PL_SELF_DEALING', '商家不能预定自己的计划上架（禁止自定/自买/自补）');
  // N5（task-70）：仅预热中（warming）可新增预定；双门槛达成进入待商家确认后冻结新预定，防止临期追加预定把冷却期拖过确认截止
  if (listing.status !== LISTING_STATUS.warming) {
    return fail('PL_RESERVE_CLOSED', listing.status === LISTING_STATUS.awaiting
      ? '双门槛已达成/待商家确认中，不再接受新预定（已有预定继续有效，仍可在各自 36 小时冷静期内全额退定）'
      : '当前状态不可预定：' + (LISTING_STATUS_LABEL[listing.status] || listing.status));
  }
  const qty = intOf(qtyRaw);
  if (!Number.isInteger(qty) || qty < 1 || qty > 999999) return fail('PL_INVALID', '预定数量需为 1–999999 的整数', { field: 'qty' });
  // B2/B5/B8（task-72）：同一 userId 在同一 listing 仅可保留 1 笔有效 reserved 预定（取消后可重订；达标前才可新预定）
  if (activePreordersOf(listing.id).some((p) => p.userId === user.id)) {
    return fail('PL_USER_ALREADY_RESERVED', '同一账号对同一计划上架商品仅可保留 1 笔有效预定；可先取消原预定后重订');
  }
  // 非必需预定实时走治理用户限购预检（按预估订单额 = plannedPrice×qty）；必需品不设限；不写 buyers.orders，转单 recordDeal 才计入订单
  const risk = checkBuyerRisk(user.id, { categoryId: listing.categoryId, targetPriceCents: listing.plannedPriceCents, targetQty: qty, atMs: now });
  if (!risk.ok) return fail(risk.code, risk.message);
  let riskReviewFlagged = false; let riskReviewId = null;
  if (risk.reviewFlag === true) {
    const flagged = flagBuyerRiskReview(user.id, { listingId: listing.id, atMs: now, note: risk.reviewReason || '计划上架预定预检：近 7 天非必需订单达到复核阈值（仅标记，不阻断）' });
    riskReviewFlagged = true;
    riskReviewId = flagged.ok && flagged.data.review ? flagged.data.review.id : null;
  }
  const depositCents = computeDepositCents(listing.plannedPriceCents, qty, listing.depositRateBp);
  if (!Number.isFinite(depositCents)) return fail('PL_INVALID', '定金金额不合法');
  const preorders = readPreorders();
  const preorder = {
    id: 'PO' + now + '-' + (preorders.length + 1), listingId: listing.id, userId: user.id, merchantId: listing.merchantId,
    qty, plannedPriceCents: listing.plannedPriceCents, depositRateBp: listing.depositRateBp, depositCents,
    status: 'reserved', payStatus: 'paid-demo', createdAt: now, coolingUntil: now + COOLING_MS, refundCents: 0, convertedOrderId: null, demo: true,
  };
  preorders.push(preorder); write(PL_KEYS.preorders, preorders);
  const ledger = readLedger();
  ledger.push({ id: 'DL' + now + '-' + (ledger.length + 1), type: 'deposit-paid', amountCents: depositCents, depositCents, preorderId: preorder.id, listingId: listing.id, userId: user.id, merchantId: listing.merchantId, at: now, note: '演示定金已缴（paid-demo，不真实扣款）：' + yuan(listing.plannedPriceCents) + ' × ' + qty + ' × ' + (listing.depositRateBp / 100) + '%' });
  write(PL_KEYS.ledger, ledger);
  pushNotice(user.id, listing.id, 'preorder-paid', '你已预定「' + listing.title + '」' + qty + ' ' + listing.unit + '，演示定金 ' + yuan(depositCents) + '（paid-demo，不真实扣款）。36 小时内取消可全额退定；超过 36 小时单方取消定金不退；商家主动取消/手动结束/未上架失败双倍返还；商家无响应（超时未确认）全额退；未达门槛/结束全额退（均为演示）。', now, { preorderId: preorder.id });
  pushNotice(listing.merchantId, listing.id, 'preorder-new', '「' + listing.title + '」收到新预定：' + qty + ' ' + listing.unit + '，演示定金 ' + yuan(depositCents) + '；当前采购意愿 ' + intentQtyOf(listing.id) + '/' + listing.targetIntentQty + '。', now);
  if (listing.status === LISTING_STATUS.warming && thresholdMet(listing, now)) {
    listing.status = LISTING_STATUS.awaiting; listing.thresholdReachedAt = now; listing.confirmDeadline = computeConfirmDeadline(now, listing.categoryId);
    pushNotice(listing.merchantId, listing.id, 'threshold-met', '「' + listing.title + '」双门槛已达成（投票 ' + votesCountOf(listing.id) + '/' + listing.targetVotes + '，采购意愿 ' + intentQtyOf(listing.id) + '/' + listing.targetIntentQty + '）。请在 ' + new Date(listing.confirmDeadline).toLocaleString() + ' 前确认上架；超时未确认 → 商家无响应，自动取消预定并全额退还定金（演示）。', now);
    pushNotice(user.id, listing.id, 'threshold-met-user', '「' + listing.title + '」双门槛已达成，等待商家确认上架；商家确认后你的预定将自动转正式订单（演示）。', now);
  }
  touchPeaks(listing);
  listing.updatedAt = now;
  writeListings(listings);
  return ok({ preorder, depositCents, listing: viewOf(listing, now, user.id), riskReviewFlagged, riskReviewId });
}

/** 用户主动取消预定（F7 统一口径）：now ≤ coolingUntil 全额退；now > coolingUntil 一律不退（forfeited，无论 warming 或 expired-pending）；非用户原因（商家无响应/主动取消/宽限自动结束）才全额退 */
export function cancelPreorder(preorderId) {
  const user = currentUser();
  if (!user) return fail('UNAUTHORIZED', '请先登录');
  const now = nowMs(); refreshAll(now);
  const preorders = readPreorders(); const p = preorders.find((x) => x.id === String(preorderId || ''));
  if (!p) return fail('PL_PREORDER_NOT_FOUND', '预定不存在');
  if (p.userId !== user.id) return fail('PL_FORBIDDEN', '只能取消自己的预定');
  if (p.status !== 'reserved') return fail('PL_PREORDER_NOT_ACTIVE', '该预定已结束：' + (PREORDER_STATUS_LABEL[p.status] || p.status));
  const listings = readListings(); const listing = listings.find((l) => l.id === p.listingId);
  if (!listing) return fail('PL_NOT_FOUND', '计划上架不存在');
  if (listing.status === LISTING_STATUS.onSale) return fail('PL_PREORDER_NOT_ACTIVE', '商品已上架，预定已转正式订单，不可取消');
  let mode; let preorderStatus; let ledgerType;
  if (now > p.coolingUntil) { mode = 'forfeit'; preorderStatus = 'forfeited'; ledgerType = 'forfeit'; }
  else { mode = 'full'; preorderStatus = 'refunded-cooling'; ledgerType = 'refund-full'; }
  const refundCents = mode === 'full' ? p.depositCents : 0;
  p.status = preorderStatus; p.refundCents = refundCents; p.closedAt = now; p.closeReason = mode === 'forfeit' ? 'user-cancel-after-cooling' : 'user-cancel-in-cooling';
  write(PL_KEYS.preorders, preorders);
  const ledger = readLedger();
  ledger.push({ id: 'DL' + now + '-' + (ledger.length + 1), type: ledgerType, amountCents: refundCents, depositCents: p.depositCents, retainedCents: mode === 'forfeit' ? p.depositCents : 0, preorderId: p.id, listingId: listing.id, userId: user.id, merchantId: listing.merchantId, at: now, note: mode === 'forfeit' ? '超过 36 小时冷静期，用户单方取消：定金不退（演示，不真实扣款；无论预热中或已到期待处理）' : '36 小时冷静期内取消：全额退定（演示，不真实打款）' });
  write(PL_KEYS.ledger, ledger);
  pushNotice(user.id, listing.id, mode === 'forfeit' ? 'preorder-forfeited' : 'preorder-refunded', mode === 'forfeit' ? '「' + listing.title + '」预定已取消（超过 36 小时冷静期，用户单方取消），定金 ' + yuan(p.depositCents) + ' 不退（演示）。' : '「' + listing.title + '」预定已在 36 小时冷静期内取消，全额退定 ' + yuan(refundCents) + '（演示，不真实打款）。', now, { preorderId: p.id });
  // B3（task-72）：达标后取消预定不回退 warming、不清 reachedAt/confirmDeadline/everReached；已取消预定不再计入有效意愿且不转单
  if (listing.status === LISTING_STATUS.awaiting) {
    pushNotice(listing.merchantId, listing.id, 'post-threshold-cancel', '「' + listing.title + '」已达标后有用户取消预定（峰值保留，当前有效意愿可能低于目标）；按达标稳定条款状态保持待商家确认，不回退预热、不重置达标时间与确认期限；已取消的预定不参与转单。', now);
  }
  touchPeaks(listing);
  listing.updatedAt = now;
  writeListings(listings);
  return ok({ preorder: p, mode, refundCents, retainedCents: mode === 'forfeit' ? p.depositCents : 0, listing: viewOf(listing, now, user.id) });
}

/* ============================ 商家确认 / 延期 / 结束 ============================ */
function requireOwner(listing) {
  const user = currentUser();
  if (!user) return { error: fail('UNAUTHORIZED', '请先登录') };
  if (listing.merchantId !== user.id) return { error: fail('PL_FORBIDDEN', '只有该计划上架的商家可以操作') };
  if (listing.status !== LISTING_STATUS.noResponse) {
    const restricted = merchantRestriction(user.id);
    if (restricted) return { error: restricted };
  }
  return { user };
}
export function merchantConfirm(listingId, payload = {}) {
  const now = nowMs(); refreshAll(now);
  const listings = readListings(); const listing = listings.find((l) => l.id === String(listingId || ''));
  if (!listing) return fail('PL_NOT_FOUND', '计划上架不存在');
  const owner = requireOwner(listing); if (owner.error) return owner.error;
  if (listing.status === LISTING_STATUS.noResponse) return fail('PL_CONFIRM_TIMEOUT', '商家确认期限已过（商家无响应），不可再确认上架');
  if (listing.status === LISTING_STATUS.warming || listing.status === LISTING_STATUS.expiredPending) return fail('PL_NOT_THRESHOLD', '尚未同时达到双门槛（投票人数≥目标 且 采购意愿数量≥目标），暂不能确认上架');
  if (listing.status !== LISTING_STATUS.awaiting) return fail('PL_NOT_AWAITING', '当前状态不可确认上架：' + (LISTING_STATUS_LABEL[listing.status] || listing.status));
  if (now >= listing.confirmDeadline) return fail('PL_CONFIRM_TIMEOUT', '商家确认期限已过（商家无响应），不可再确认上架');
  const launchPriceCents = payload.launchPriceCents === undefined || payload.launchPriceCents === null || payload.launchPriceCents === '' ? listing.plannedPriceCents : intOf(payload.launchPriceCents);
  if (!Number.isInteger(launchPriceCents) || launchPriceCents < 1 || launchPriceCents > 100000000) return fail('PL_INVALID', '上架价需大于 0 且不超过 1,000,000 元', { field: 'launchPriceCents' });
  // ---- F1/F6 上架价重校验 ----
  const launchCost = intOf(listing.costCents);
  if (launchPriceCents < launchCost) return fail('PL_LAUNCH_BELOW_COST', '实际上架价 ' + yuan(launchPriceCents) + ' 低于公开的预估成本 ' + yuan(launchCost) + '，拒绝上架', { field: 'launchPriceCents' });
  const launchMarginBp = Math.round(((launchPriceCents - launchCost) / launchPriceCents) * 10000);
  const marginCapBp = Number(GOVERNANCE_POLICY.necessityMarginCapBp) || 1500;
  if (listing.essential && launchMarginBp > marginCapBp) {
    return fail('PL_LAUNCH_MARGIN_CAP', '生活必需品按实际上架价重算预估毛利率为 ' + (launchMarginBp / 100).toFixed(2) + '%（上架价 ' + yuan(launchPriceCents) + '，预估成本 ' + yuan(launchCost) + '），超过 ' + (marginCapBp / 100) + '% 上限，拒绝上架', { field: 'launchPriceCents', marginBp: launchMarginBp });
  }
  const deviationLimitBp = Number(GOVERNANCE_POLICY.listingLaunchDeviationBp) || 2000;
  if (Math.abs(launchPriceCents - listing.plannedPriceCents) * 10000 > listing.plannedPriceCents * deviationLimitBp) {
    const devPct = (Math.abs(launchPriceCents - listing.plannedPriceCents) / listing.plannedPriceCents * 100).toFixed(2);
    return fail('PL_LAUNCH_DEVIATION_EXCEEDED', '实际上架价 ' + yuan(launchPriceCents) + ' 相对预计上架价 ' + yuan(listing.plannedPriceCents) + ' 偏离 ' + devPct + '%，超过 ±' + (deviationLimitBp / 100) + '% 上限，拒绝上架', { field: 'launchPriceCents', deviationBp: Math.round(Math.abs(launchPriceCents - listing.plannedPriceCents) * 10000 / listing.plannedPriceCents) });
  }
  // B1（task-72）：有有效预定时禁止涨价（launchPrice > plannedPrice）；降价/不变不受影响；全部预定已取消后才允许在 ±20% 内涨价
  const activeReservedForB1 = activePreordersOf(listing.id);
  if (launchPriceCents > listing.plannedPriceCents && activeReservedForB1.length > 0) {
    return fail('PL_PRICE_INCREASE_NOT_ALLOWED', '有有效预定时不得高于预估价上架（当前有效预定 ' + activeReservedForB1.length + ' 笔）；请先与预定人协商/降价，或等预定全部取消（无有效预定）后再按 ±' + (deviationLimitBp / 100) + '% 内涨价', { field: 'launchPriceCents', activePreorders: activeReservedForB1.length });
  }
  // 冷静期保护：存在 reserved 且 now <= coolingUntil 的有效预定 → 拒绝上架（不能短路 36h 无损退定）
  const coolingPreorders = activePreordersOf(listing.id).filter((p) => now <= intOf(p.coolingUntil));
  if (coolingPreorders.length > 0) {
    const latestCooling = coolingPreorders.reduce((max, p) => Math.max(max, intOf(p.coolingUntil)), 0);
    return fail('PL_COOLING_ACTIVE', '仍有 ' + coolingPreorders.length + ' 笔有效预定处于 36 小时冷静期（最晚至 ' + new Date(latestCooling).toLocaleString() + '），需等冷静期结束再上架（或由预定人确认）；冷静期内预定人可全额退定', { coolingUntil: latestCooling, count: coolingPreorders.length });
  }
  listing.status = LISTING_STATUS.onSale; listing.launchedAt = now; listing.launchPriceCents = launchPriceCents; listing.launchMarginBp = launchMarginBp; listing.updatedAt = now;
  touchPeaks(listing);
  const preorders = readPreorders(); const orders = readOrders(); const credits = readCredits(); const ledger = readLedger();
  const created = []; let totalSubsidy = 0; let totalExcessRefund = 0; let totalRawSubsidy = 0; let govOkCount = 0; let govFailCount = 0; let govFeeTotal = 0;
  // task-72 N8/N9/B6：月度平台补贴预算 / 单商家月度上限（按当月 credits 已用额度）；免费服务额度过期元数据 now+90 天
  const currentMonth = monthKeyOf(now);
  let subsidyUsedPlatform = credits.filter((c) => monthKeyOf(c.at) === currentMonth).reduce((s, c) => s + intOf(c.amountCents), 0);
  let subsidyUsedMerchant = credits.filter((c) => monthKeyOf(c.at) === currentMonth && c.merchantId === listing.merchantId).reduce((s, c) => s + intOf(c.amountCents), 0);
  const creditExpireAt = now + (Number(GOVERNANCE_POLICY.freeServiceCreditExpireDays) || 90) * DAY_MS;
  preorders.forEach((p) => {
    if (p.listingId !== listing.id || p.status !== 'reserved') return;
    const orderTotalCents = launchPriceCents * p.qty;
    // F3/F8：定金最低 ¥1 已在 reserve 生效；转单只按 min(定金, 订单总额) 冲抵，超额自动退（台账 + 通知 + 订单字段）
    const appliedDepositCents = Math.min(p.depositCents, orderTotalCents);
    const excessDepositRefundCents = p.depositCents - appliedDepositCents;
    const balanceDueCents = Math.max(0, orderTotalCents - appliedDepositCents);
    // N8/N9/B6（task-72）：必需品不补贴；非必需且非自买：min(raw, planned×qty×15%, 平台月度剩余, 商家月度剩余)
    const sub = computeSubsidyCents(listing.plannedPriceCents, launchPriceCents, p.qty, { buyerId: p.userId, merchantId: listing.merchantId, essential: listing.essential === true, categoryId: listing.categoryId, usedPlatformCents: subsidyUsedPlatform, usedMerchantCents: subsidyUsedMerchant });
    const subsidyCents = sub.subsidyCents;
    const order = {
      id: 'LO' + now + '-' + (orders.length + created.length + 1), listingId: listing.id, productId: listing.productId, title: listing.title, specLabel: listing.specLabel, unit: listing.unit,
      buyerId: p.userId, merchantId: listing.merchantId, qty: p.qty, listingPriceCents: launchPriceCents, plannedPriceCents: listing.plannedPriceCents,
      plannedTotalCents: listing.plannedPriceCents * p.qty, orderTotalCents, depositCents: p.depositCents, depositRateBp: p.depositRateBp,
      appliedDepositCents, excessDepositRefundCents, balanceDueCents, subsidyCents, rawSubsidyCents: sub.rawSubsidyCents, subsidyCapCents: sub.capCents, subsidyCapped: sub.subsidyCapped, subsidyBudgetCapped: sub.budgetCapped, subsidyMerchantCapped: sub.merchantCapped, subsidyReason: sub.reason, subsidyPlatformRemainingBefore: sub.platformRemainingBefore, subsidyMerchantRemainingBefore: sub.merchantRemainingBefore,
      status: 'converted-demo', payStatus: 'deposit-paid-demo+balance-due-demo', createdAt: now, preorderId: p.id, demo: true, governance: null, feeCents: null, feeRateBp: null, feeBaseCents: null, feeStatus: 'not-charged',
    };
    orders.push(order); created.push(order);
    p.status = 'converted'; p.convertedOrderId = order.id; p.closedAt = now;
    p.appliedDepositCents = appliedDepositCents; p.excessDepositRefundCents = excessDepositRefundCents; p.subsidyCents = subsidyCents;
    if (excessDepositRefundCents > 0) {
      totalExcessRefund += excessDepositRefundCents;
      ledger.push({ id: 'DL' + now + '-' + (ledger.length + 1), type: 'refund-full', subtype: 'excess-deposit', amountCents: excessDepositRefundCents, depositCents: p.depositCents, appliedDepositCents, preorderId: p.id, listingId: listing.id, userId: p.userId, merchantId: listing.merchantId, at: now, note: '上架转单：超额定金自动退还（实缴定金 ' + yuan(p.depositCents) + ' > 订单总额 ' + yuan(orderTotalCents) + '，仅冲抵 ' + yuan(appliedDepositCents) + '；演示，不真实打款）' });
    }
    if (subsidyCents > 0) {
      totalSubsidy += subsidyCents; totalRawSubsidy += sub.rawSubsidyCents;
      subsidyUsedPlatform += subsidyCents; subsidyUsedMerchant += subsidyCents;
      const capNote = (sub.subsidyCapped ? '；单笔补贴上限 ' + (Number(GOVERNANCE_POLICY.subsidyCapBp) / 100) + '%，超出部分已截断' : '') + (sub.budgetCapped ? '；月度平台补贴预算剩余不足，已截断' : '') + (sub.merchantCapped ? '；单商家月度补贴上限剩余不足，已截断' : '');
      credits.push({ id: 'FC' + now + '-' + (credits.length + 1), merchantId: listing.merchantId, listingId: listing.id, orderId: order.id, buyerId: p.userId, amountCents: subsidyCents, rawSubsidyCents: sub.rawSubsidyCents, subsidyCapCents: sub.capCents, subsidyCapped: sub.subsidyCapped, subsidyBudgetCapped: sub.budgetCapped, subsidyMerchantCapped: sub.merchantCapped, subsidyReason: sub.reason, monthKey: currentMonth, expireAt: creditExpireAt, freeServiceCreditExpireAt: creditExpireAt, at: now, note: '上架价 ¥' + (launchPriceCents / 100).toFixed(2) + ' 低于预估价 ¥' + (listing.plannedPriceCents / 100).toFixed(2) + ' × ' + p.qty + '：差价由平台以免费服务额度补给商家（演示，可抵扣后续服务费或返还池加成，不真实补贴；自发放起 ' + (Number(GOVERNANCE_POLICY.freeServiceCreditExpireDays) || 90) + ' 天后过期【元数据】）' + capNote });
      ledger.push({ id: 'DL' + now + '-' + (ledger.length + 1), type: 'free-service-credit', amountCents: subsidyCents, rawAmountCents: sub.rawSubsidyCents, subsidyCapped: sub.subsidyCapped, subsidyBudgetCapped: sub.budgetCapped, subsidyMerchantCapped: sub.merchantCapped, subsidyReason: sub.reason, monthKey: currentMonth, expireAt: creditExpireAt, preorderId: p.id, listingId: listing.id, userId: p.userId, merchantId: listing.merchantId, at: now, note: '上架价低于预估价差价 → 商家免费服务额度 +' + yuan(subsidyCents) + '（演示；' + sub.reason + '）' + capNote });
    }
    // F4：逐单接治理 recordDeal（上架价×qty 计费、写参考价/GMV/买家限购/长期协议 false）；失败可观测且不破坏订单
    try {
      // N1（task-70）：计划上架成交仍入服务费台账/GMV/买家统计/企业成交量，但 skipPriceHistory:true 不写粗粒度参考价历史（防止尝鲜装低价拉低参考价）
      const gRes = recordGovernanceDeal({ demandId: 'PL-' + order.id, categoryId: listing.categoryId, unit: listing.unit, priceCents: launchPriceCents, qty: p.qty, buyerId: p.userId, merchantId: listing.merchantId, title: listing.title, longTerm: false, atMs: now, skipPriceHistory: true });
      if (gRes && gRes.ok && gRes.data && gRes.data.deal) {
        const d = gRes.data.deal;
        // N2（task-72）：明确按单笔订单分别计费（per-order），每笔订单独立套用治理阶梯并在 UI/政策/报告披露
        order.governance = { attempted: true, ok: true, dealId: d.id, demandId: d.demandId, feeBaseCents: d.feeBaseCents, feeRateBp: d.feeRateBp, feeCents: d.feeCents, feeCapped: d.feeCapped, feeStatus: d.feeStatus, tierLabel: d.tierLabel, billingMode: 'per-order', skipPriceHistory: d.skipPriceHistory === true, priceHistoryRecorded: d.priceHistoryRecorded === true };
        order.feeCents = d.feeCents; order.feeRateBp = d.feeRateBp; order.feeBaseCents = d.feeBaseCents; order.feeStatus = d.feeStatus;
        govOkCount += 1; govFeeTotal += intOf(d.feeCents);
      } else {
        order.governance = { attempted: true, ok: false, error: gRes && gRes.error ? gRes.error.message : 'recordDeal failed' };
        govFailCount += 1;
      }
    } catch (error) {
      order.governance = { attempted: true, ok: false, error: String(error && error.message ? error.message : error) };
      govFailCount += 1;
    }
    pushNotice(p.userId, listing.id, 'order-converted', '「' + listing.title + '」已上架！你的预定 ' + p.qty + ' ' + listing.unit + ' 已自动转正式订单 ' + order.id + '（演示）：订单按上架价 ' + yuan(launchPriceCents) + ' × ' + p.qty + ' = ' + yuan(orderTotalCents) + '；已付演示定金 ' + yuan(p.depositCents) + '（冲抵 ' + yuan(appliedDepositCents) + (excessDepositRefundCents > 0 ? '，超额定金自动退还 ' + yuan(excessDepositRefundCents) + '（演示）' : '') + '），尾款 ' + yuan(balanceDueCents) + '（演示，不真实扣款）；治理服务费（演示应收）' + (order.governance.ok ? yuan(order.feeCents) + '（' + order.feeRateBp + 'bp，accrued-demo）' : '未计（' + order.governance.error + '）') + '。', now, { orderId: order.id, preorderId: p.id });
    p.closeReason = 'converted';
  });
  writeListings(listings); write(PL_KEYS.preorders, preorders); write(PL_KEYS.orders, orders); write(PL_KEYS.credits, credits); write(PL_KEYS.ledger, ledger);
  // F5：成功确认上架信用 +1（≤100）
  const bonus = adjustEnterpriseCredit(listing.merchantId, Number(GOVERNANCE_POLICY.onSaleCreditBonus) || 1, '', '');
  if (bonus.ok) listing.merchantCreditAfterOnSale = bonus.data.profile.creditScore;
  writeListings(listings);
  pushNotice(listing.merchantId, listing.id, 'listing-on-sale', '「' + listing.title + '」已确认上架：上架价 ' + yuan(launchPriceCents) + '（预估价 ' + yuan(listing.plannedPriceCents) + '，按上架价重算毛利率 ' + (launchMarginBp / 100).toFixed(2) + '%），' + created.length + ' 笔有效预定已自动转正式订单（演示）。' + (totalSubsidy > 0 ? '上架价低于预估价：平台免费服务额度补偿合计 ' + yuan(totalSubsidy) + '（演示；单笔上限 ' + (Number(GOVERNANCE_POLICY.subsidyCapBp) / 100) + '%，受月度平台预算/单商家上限约束，必需品不补贴，自发放起 ' + (Number(GOVERNANCE_POLICY.freeServiceCreditExpireDays) || 90) + ' 天后过期【元数据】）。' : '') + (totalExcessRefund > 0 ? '超额定金退还买家合计 ' + yuan(totalExcessRefund) + '（演示）。' : '') + ' 治理服务费（演示应收）合计 ' + yuan(govFeeTotal) + '（' + govOkCount + ' 笔成功入账，失败 ' + govFailCount + ' 笔；按单笔订单分别计费）。信用 +' + (Number(GOVERNANCE_POLICY.onSaleCreditBonus) || 1) + '，当前 ' + (bonus.ok ? bonus.data.profile.creditScore : '—') + ' 分。', now);
  return ok({ listing: viewOf(listing, now), orders: created, creditTotalCents: totalSubsidy, rawSubsidyTotalCents: totalRawSubsidy, excessRefundTotalCents: totalExcessRefund, subsidyExpireAt: creditExpireAt, billingMode: 'per-order', governance: { okCount: govOkCount, failCount: govFailCount, feeTotalCents: govFeeTotal, billingMode: 'per-order' } });
}
export function merchantExtend(listingId, newDeadlineMs) {
  const now = nowMs(); refreshAll(now);
  const listings = readListings(); const listing = listings.find((l) => l.id === String(listingId || ''));
  if (!listing) return fail('PL_NOT_FOUND', '计划上架不存在');
  const owner = requireOwner(listing); if (owner.error) return owner.error;
  if (listing.status !== LISTING_STATUS.warming && listing.status !== LISTING_STATUS.expiredPending) return fail('PL_NOT_EXTENDABLE', '当前状态不可延期：' + (LISTING_STATUS_LABEL[listing.status] || listing.status));
  const next = Number(newDeadlineMs);
  if (!Number.isFinite(next) || next <= now) return fail('PL_INVALID', '新预热截止时间必须晚于当前时间', { field: 'warmupDeadline' });
  const previous = listing.warmupDeadline;
  listing.extensions = (listing.extensions || []).concat([{ at: now, previousDeadline: previous, newDeadline: next }]);
  listing.warmupDeadline = next; listing.status = LISTING_STATUS.warming; listing.expiredAt = null; listing.graceUntil = null; listing.updatedAt = now;
  writeListings(listings);
  pushNotice(listing.merchantId, listing.id, 'listing-extended', '「' + listing.title + '」预热截止已手动延期至 ' + new Date(next).toLocaleString() + '（原 ' + new Date(previous).toLocaleString() + '）；状态恢复为预热中，已投的票与有效预定继续计数。', now);
  return ok({ listing: viewOf(listing, now) });
}
export function merchantEnd(listingId, reason = '') {
  const now = nowMs(); refreshAll(now);
  const listings = readListings(); const listing = listings.find((l) => l.id === String(listingId || ''));
  if (!listing) return fail('PL_NOT_FOUND', '计划上架不存在');
  const owner = requireOwner(listing); if (owner.error) return owner.error;
  const allowed = [LISTING_STATUS.warming, LISTING_STATUS.awaiting, LISTING_STATUS.expiredPending];
  if (allowed.indexOf(listing.status) < 0) return fail('PL_NOT_ENDABLE', '当前状态不可手动结束：' + (LISTING_STATUS_LABEL[listing.status] || listing.status));
  // 口径：商家主动取消 / 手动结束 / 未上架失败 → 双倍返还（无论处于预热、到期待处理还是待确认阶段）
  const mode = 'double';
  listing.status = LISTING_STATUS.ended; listing.endReason = 'merchant-ended'; listing.endedAt = now; listing.updatedAt = now; listing.endNote = String(reason || '');
  writeListings(listings);
  const out = settleReservedPreorders(listing, 'double', now, 'refunded-merchant', 'refund-double', '「' + listing.title + '」商家主动结束计划上架（商家原因）：双倍返还定金 {amount}（演示，不真实打款）。');
  pushNotice(listing.merchantId, listing.id, 'listing-ended', '「' + listing.title + '」已手动结束（商家原因）→ 双倍返还定金 ' + yuan(out.totalRefund) + '，涉及 ' + out.affected + ' 笔预定（演示）。' + (reason ? '说明：' + reason : ''), now);
  listing.lastRefundAffected = out.affected; listing.lastRefundTotalCents = out.totalRefund; writeListings(listings);
  // F5：商家主动取消/手动结束可选轻违规 -3（不改变双倍返还）；扣后 <60 自动限制
  const penalty = adjustEnterpriseCredit(listing.merchantId, -(Number(GOVERNANCE_POLICY.merchantCancelCreditPenalty) || 3), 'merchant-cancelled', '商家主动取消/手动结束：' + listing.id + (reason ? '（' + reason + '）' : ''));
  if (penalty.ok) { listing.merchantCreditAfterPenalty = penalty.data.profile.creditScore; writeListings(listings); }
  return ok({ listing: viewOf(listing, now), refundMode: mode, affected: out.affected, totalRefundCents: out.totalRefund, creditPenalty: Number(GOVERNANCE_POLICY.merchantCancelCreditPenalty) || 3, merchantCreditScore: penalty.ok ? penalty.data.profile.creditScore : null });
}

/* ============================ 查询 ============================ */
export function getListing(listingId) {
  refreshAll(nowMs());
  const listing = findListing(listingId);
  if (!listing) return fail('PL_NOT_FOUND', '计划上架不存在');
  return ok({ listing: viewOf(listing, nowMs()) });
}
/** 供商品页使用：按 productId 取已刷新视图；无 → null */
export function getListingViewByProduct(productId) {
  refreshAll(nowMs());
  const listing = getListingByProduct(productId);
  if (!listing) return null;
  return viewOf(listing, nowMs());
}
export function listListings(filter = {}) {
  const now = nowMs(); refreshAll(now);
  const items = readListings().filter((l) => (!filter.merchantId || l.merchantId === filter.merchantId) && (!filter.status || l.status === filter.status)).slice().sort((a, b) => intOf(b.createdAt) - intOf(a.createdAt)).map((l) => viewOf(l, now));
  return ok({ items, at: now });
}
export function getMyPreorders() {
  const user = currentUser();
  if (!user) return fail('UNAUTHORIZED', '请先登录');
  refreshAll(nowMs());
  const listings = readListings();
  const items = readPreorders().filter((p) => p.userId === user.id).slice().sort((a, b) => intOf(b.createdAt) - intOf(a.createdAt)).map((p) => {
    const l = listings.find((x) => x.id === p.listingId) || {};
    return { ...p, statusLabel: PREORDER_STATUS_LABEL[p.status] || p.status, listingTitle: l.title || '', listingStatus: l.status || '', listingStatusLabel: LISTING_STATUS_LABEL[l.status] || '', unit: l.unit || '', plannedPriceCents: p.plannedPriceCents };
  });
  return ok({ items });
}
export function getListingOrders(listingId) {
  refreshAll(nowMs());
  return ok({ items: readOrders().filter((o) => o.listingId === String(listingId || '')) });
}
export function getListingPreorders(listingId) {
  refreshAll(nowMs());
  return ok({ items: readPreorders().filter((p) => p.listingId === String(listingId || '')).map((p) => ({ ...p, statusLabel: PREORDER_STATUS_LABEL[p.status] || p.status })) });
}
export function listNotices(userId) {
  refreshAll(nowMs());
  const user = currentUser();
  const uid = userId || (user && user.id) || '';
  const items = readNotices().filter((n) => n.userId === uid).slice().sort((a, b) => intOf(b.at) - intOf(a.at));
  return ok({ items, unread: items.filter((n) => !n.read).length });
}
export function markNoticeRead(id) {
  const list = readNotices(); const hit = list.find((n) => n.id === String(id || ''));
  if (!hit) return fail('PL_NOTICE_NOT_FOUND', '通知不存在');
  hit.read = true; write(PL_KEYS.notices, list);
  return ok({ notice: hit });
}
export function getDepositLedger(filter = {}) {
  const items = readLedger().filter((e) => (!filter.preorderId || e.preorderId === filter.preorderId) && (!filter.listingId || e.listingId === filter.listingId)).slice().sort((a, b) => intOf(b.at) - intOf(a.at)).map((e) => ({ ...e, typeLabel: DEPOSIT_LEDGER_LABEL[e.type] || e.type }));
  const summary = {
    paidCents: items.filter((e) => e.type === 'deposit-paid').reduce((s, e) => s + intOf(e.amountCents), 0),
    refundFullCents: items.filter((e) => e.type === 'refund-full').reduce((s, e) => s + intOf(e.amountCents), 0),
    refundDoubleCents: items.filter((e) => e.type === 'refund-double').reduce((s, e) => s + intOf(e.amountCents), 0),
    forfeitedCents: items.filter((e) => e.type === 'forfeit').reduce((s, e) => s + intOf(e.retainedCents || 0), 0),
    subsidyCents: items.filter((e) => e.type === 'free-service-credit').reduce((s, e) => s + intOf(e.amountCents), 0),
  };
  // 对账辅助：refundFullCents 包含「36h 内全退」「系统非用户原因全退」以及「转单超额定金退还（subtype=excess-deposit）」；
  // paid/refund 合计守恒：paidCents = 尚在 reserved 的定金 + 各类已退/没收/冲抵金额；每次退款都在 items 里可逐条核对。
  summary.refundExcessDepositCents = items.filter((e) => e.type === 'refund-full' && e.subtype === 'excess-deposit').reduce((s, e) => s + intOf(e.amountCents), 0);
  summary.refundTotalCents = summary.refundFullCents + summary.refundDoubleCents;
  return ok({ items, summary });
}
export function getFreeServiceCredit(merchantId) {
  const user = currentUser();
  const uid = merchantId || (user && user.id) || '';
  const items = readCredits().filter((c) => c.merchantId === uid);
  return ok({ items, totalCents: items.reduce((s, c) => s + intOf(c.amountCents), 0), merchantId: uid, expireDays: Number(GOVERNANCE_POLICY.freeServiceCreditExpireDays) || 90, note: '免费服务额度为演示补偿：可抵扣后续服务费或作为返还池加成，不真实补贴/提现；每条额度含 expireAt（发放后 ' + (Number(GOVERNANCE_POLICY.freeServiceCreditExpireDays) || 90) + ' 天过期，仅元数据，不实现真实抵扣/资金池）。' });
}

export default {
  PL_KEYS, LISTING_STATUS, LISTING_STATUS_LABEL, PREORDER_STATUS_LABEL, DEPOSIT_LEDGER_LABEL, COOLING_MS,
  computeDepositCents, computeSubsidyCents, monthKeyOf, addWorkingDays, computeConfirmDeadline, refreshAll, refreshListings, createListing, convertProductToListing, verifyListingCost,
  castVote, cancelVote, reserve, cancelPreorder, merchantConfirm, merchantExtend, merchantEnd, getListing, getListingByProduct, getListingViewByProduct,
  listListings, getMyPreorders, getListingOrders, getListingPreorders, listNotices, markNoticeRead, getDepositLedger, getFreeServiceCredit,
};
