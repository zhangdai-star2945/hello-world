/**
 * 计划上架 · 商品主页未发售视图（#/product/:id 命中 sxg:plan-listings 时由 product-detail.mount 委托渲染）
 * 公开：预计上架价 / 预估成本（金额）/ 毛利率 / 定金比例 / 双门槛进度 / 规则；未发售不可加购。
 * 交互：投票/取消重投、预定（演示定金 paid-demo，不真实扣款）、36h 内取消全退/超时没收、通知与我的预定。
 */
import { h, qs, clear } from '../core/dom.js';
import toast from '../components/toast.js';
import { currentUser } from '../api/bounty-store.js';
import * as pl from '../api/plan-listing-api.js';
import { nowMs } from '../governance/clock.js';
import { taxIncludedLabel, taxIncludedTone } from '../core/listing-media.js';

const yuan = pl.yuan;
const pct = (bp) => (Number(bp || 0) / 100).toFixed(bp % 100 === 0 ? 0 : 1) + '%';
const fmtTime = (ms) => (ms ? new Date(Number(ms)).toLocaleString() : '—');
const fmtDate = (ms) => (ms ? new Date(Number(ms)).toLocaleDateString() : '—');
const progress = (value, target) => {
  const p = target > 0 ? Math.min(100, Math.round((value / target) * 100)) : 0;
  return h('div', { class: 'pl-progress' }, h('div', { class: 'pl-progress__bar', style: 'width:' + p + '%' }), h('span', { class: 'pl-progress__text' }, value + ' / ' + target + '（' + p + '%）'));
};

export function mountPlanListingProduct(el, productId, ctx = {}) {
  const navigate = (ctx && ctx.navigate) || (() => {});
  let disposed = false;
  let qtyDraft = 1;
  const host = typeof document !== 'undefined' ? document.createElement('div') : null;
  clear(el);
  el.appendChild(host);

  const onInput = (event) => {
    const f = event.target && event.target.closest ? event.target.closest('[data-field="pl-qty"]') : null;
    if (!f) return;
    const n = Math.max(1, Math.min(999999, Math.trunc(Number(f.value) || 1)));
    qtyDraft = n;
    const listing = pl.getListingViewByProduct(productId);
    const hint = qs('[data-role="pl-deposit-preview"]', host);
    if (listing && hint) hint.textContent = '定金预览：' + yuan(listing.plannedPriceCents) + ' × ' + n + ' × ' + pct(listing.depositRateBp) + ' = ' + yuan(pl.computeDepositCents(listing.plannedPriceCents, n, listing.depositRateBp)) + '（演示，不真实扣款）';
    const btn = qs('[data-action="pl-reserve"]', host);
    if (btn) btn.textContent = '预定 ' + n + ' ' + (listing ? listing.unit : '件') + '（演示定金 ' + (listing ? yuan(pl.computeDepositCents(listing.plannedPriceCents, n, listing.depositRateBp)) : '—') + '，不真实扣款）';
  };
  const onClick = (event) => {
    const target = event.target;
    if (!target || !target.closest) return;
    const listing = pl.getListingViewByProduct(productId);
    if (!listing) return;
    if (target.closest('[data-action="pl-vote"]')) {
      const r = pl.castVote(listing.id);
      if (!r.ok) toast.error(r.error.message); else toast.success(r.data.already ? '你已投过票（每账号每商品 1 票）' : '投票成功' + (r.data.listing.status === 'awaiting-merchant' ? '，双门槛已达成，等待商家确认' : ''));
      paint(); return;
    }
    if (target.closest('[data-action="pl-cancel-vote"]')) {
      const r = pl.cancelVote(listing.id);
      if (!r.ok) toast.error(r.error.message); else toast.success(r.data.cancelled ? '已取消投票（可重新投）' : '你还没有投票');
      paint(); return;
    }
    if (target.closest('[data-action="pl-reserve"]')) {
      const q = Number(qtyDraft) || 1;
      const r = pl.reserve(listing.id, q);
      if (!r.ok) { toast.error(r.error.message); return; }
      toast.success('预定成功：演示定金 ' + yuan(r.data.depositCents) + '（paid-demo，不真实扣款）；36 小时内取消全额退（演示）');
      paint(); return;
    }
    if (target.closest('[data-action="pl-cancel-preorder"]')) {
      const btn = target.closest('[data-action="pl-cancel-preorder"]');
      const r = pl.cancelPreorder(btn.dataset.preorder);
      if (!r.ok) { toast.error(r.error.message); return; }
      if (r.data.mode === 'forfeit') toast.info('已取消预定：超过 36 小时冷静期，定金不退（演示）');
      else toast.success('已取消预定，全额退定 ' + yuan(r.data.refundCents) + '（演示，不真实打款）');
      paint(); return;
    }
    if (target.closest('[data-action="pl-go-login"]')) { navigate('#/login'); return; }
    if (target.closest('[data-action="pl-go-merchant"]')) { navigate('#/plan-listing'); }
  };
  el.addEventListener('click', onClick);
  el.addEventListener('input', onInput);

  function paint() {
    if (disposed) return;
    const listing = pl.getListingViewByProduct(productId);
    clear(host);
    if (!listing) { host.appendChild(h('p', { class: 'demand-page__hint' }, '计划上架不存在')); return; }
    const user = currentUser();
    const preorders = listing.myPreorders || [];
    const orders = pl.getListingOrders(listing.id).data.items.filter((o) => !user || o.buyerId === user.id);
    const notices = pl.listNotices(user ? user.id : '').data.items.filter((n) => n.listingId === listing.id);
    const preLaunch = ['warming', 'awaiting-merchant', 'expired-pending-merchant'].indexOf(listing.status) >= 0;
    // N5/B2（task-72）：仅预热中可新增预定；待商家确认及之后冻结新预定/新投票
    const canOrder = listing.status === 'warming';
    const isMerchant = Boolean(user && listing.merchantId === user.id);
    const terminal = ['on-sale', 'ended', 'merchant-no-response'].indexOf(listing.status) >= 0;
    const peakVotes = listing.peakVotes === undefined ? listing.votesCount : listing.peakVotes;
    const peakIntent = listing.peakIntentQty === undefined ? listing.intentQty : listing.peakIntentQty;
    const everReached = listing.everReached === true || listing.thresholdMet === true;
    const root = h('div', { class: 'page__content plan-listing-product', 'data-role': 'plan-listing-product', dataset: { listing: listing.id, status: listing.status } },
      h('section', { class: 'card pl-hero' },
        h('div', { class: 'pl-hero__top' },
          h('span', { class: 'tag ' + (listing.status === 'on-sale' ? 'tag--success' : preLaunch ? 'tag--warning' : 'tag--muted'), 'data-role': 'pl-status-badge' }, listing.status === 'on-sale' ? '已上架' : (preLaunch ? '未发售' : (listing.status === 'merchant-no-response' ? '商家无响应' : '已结束'))),
          h('span', { class: 'tag tag--info', 'data-role': 'pl-status-label' }, listing.statusLabel)),
        h('h1', { class: 'section__title', 'data-role': 'pl-title' }, listing.title),
        listing.description ? h('p', { class: 'demand-page__hint' }, listing.description) : null,
        (Array.isArray(listing.images) && listing.images.length) ? h('div', { class: 'pl-detail-media', 'data-role': 'pl-detail-images' }, ...listing.images.map((src, index) => h('img', { src, alt: listing.title + ' 商品图片 ' + (index + 1), loading: 'lazy' }))) : null,
        h('p', { class: 'demand-card__meta' }, '分类：' + listing.categoryName + ' · 规格：' + listing.specLabel + ' · 单位：' + listing.unit + (listing.expectedLaunchDate ? ' · 预计上架日：' + fmtDate(listing.expectedLaunchDate) : '')),
        preLaunch ? h('p', { class: 'pl-block-note', 'data-role': 'pl-not-onsale-note' }, '未发售：当前不可加入购物车 / 不可直接下单；请通过投票与预定（演示定金）表达采购意愿。') : null,
        listing.status === 'on-sale' ? h('p', { class: 'pl-block-note pl-block-note--ok' }, '已上架正式发售：上架价 ' + yuan(listing.launchPriceCents) + '（预计上架价 ' + yuan(listing.plannedPriceCents) + '）' + (listing.launchPriceCents !== listing.plannedPriceCents ? '；' + (listing.launchPriceCents > listing.plannedPriceCents ? '上架价高于预估价，预定按上架价转单，用户按上架价支付（不另行补收/不退差）' : '上架价低于预估价，商家少收差额由平台以免费服务额度补给商家（演示）') : '') + '。本演示暂不接真实支付/发货。') : null),
      h('section', { class: 'card', 'data-role': 'pl-public-money' },
        h('h2', { class: 'section__title' }, '价格与成本公开（高透明原则）'),
        h('div', { class: 'pl-grid-money' },
          h('div', { class: 'pl-money' }, h('span', { class: 'pl-money__label' }, '预计上架价'), h('strong', { class: 'pl-money__value', 'data-role': 'pl-planned-price' }, yuan(listing.plannedPriceCents))),
          h('div', { class: 'pl-money' }, h('span', { class: 'pl-money__label' }, '预估成本（公开金额）'), h('strong', { class: 'pl-money__value', 'data-role': 'pl-cost' }, yuan(listing.costCents)), h('span', { class: 'tag ' + (listing.costVerified ? 'tag--success' : 'tag--warning'), 'data-role': 'pl-cost-verified' }, listing.costVerified ? '成本已核验（演示）' : '成本自报（待核验）')),
          h('div', { class: 'pl-money' }, h('span', { class: 'pl-money__label' }, '预估毛利率'), h('strong', { class: 'pl-money__value', 'data-role': 'pl-margin' }, (listing.marginBp / 100).toFixed(2) + '%' + (listing.essential ? '（必需品上限 15%）' : '（非必需仅记录/展示）'))),
          h('div', { class: 'pl-money' }, h('span', { class: 'pl-money__label' }, '定金比例'), h('strong', { class: 'pl-money__value', 'data-role': 'pl-rate' }, pct(listing.depositRateBp)))),
        listing.status === 'on-sale' && listing.launchPriceCents !== null ? h('p', { class: 'demand-card__meta', 'data-role': 'pl-launch-price' }, '实际上架价：' + yuan(listing.launchPriceCents)) : null,
        h('p', { class: 'demand-card__meta', 'data-role': 'pl-detail-tax' }, '含税声明：',
          h('span', { class: 'tax-tag tax-tag--' + taxIncludedTone(listing.taxIncluded), 'data-role': 'pl-tax-tag', dataset: { tax: listing.taxIncluded === true ? 'included' : listing.taxIncluded === false ? 'excluded' : 'unmarked' } }, taxIncludedLabel(listing.taxIncluded)),
          '（仅商家声明与展示，不改变价格/不重算税费；旧记录未标注）'),
        h('p', { class: 'demand-card__meta', 'data-role': 'pl-cost-proof' }, '成本凭证说明：' + (listing.costProof ? listing.costProof : '（商家未提供，成本为自报数据）') + (listing.costVerified ? ' ｜ 已核验（演示审核' + (listing.costVerifiedByName ? '：' + listing.costVerifiedByName : '') + '，' + fmtTime(listing.costVerifiedAt) + '；非真实凭证/抽检）' : ' ｜ 待核验（仅商家自报，未经真实凭证核验）')),
        h('p', { class: 'demand-page__hint' }, '公开声明：预计上架价与预估成本均为商家填写并公开显示的演示数据；成本默认「自报待核验」，标记「已核验（演示）」也仅为本机演示审核，不代表真实发票/凭证/抽检核验。必需品预估毛利率按治理层 Q3 B ≤15% 校验，非必需品只记录/展示；补贴仅非必需（必需品不补贴）、单笔 15% 上限且受月度平台预算 ¥5,000 / 单商家 ¥1,000 限制。')),
      h('section', { class: 'card', 'data-role': 'pl-progress-card' },
        h('h2', { class: 'section__title' }, '双门槛进度（两个目标都达到才进入待商家确认）'),
        terminal
          ? h('div', { 'data-role': 'pl-history-progress', 'data-ever-reached': everReached ? 'true' : 'false' },
            h('p', { class: 'demand-card__meta' }, '投票人数·历史峰值：' + peakVotes + ' / ' + listing.targetVotes), progress(peakVotes, listing.targetVotes),
            h('p', { class: 'demand-card__meta' }, '采购意愿数量·历史峰值：' + peakIntent + ' / ' + listing.targetIntentQty + ' ' + listing.unit), progress(peakIntent, listing.targetIntentQty),
            h('p', { class: 'pl-block-note pl-block-note--ok', 'data-role': 'pl-history-label' }, everReached ? '曾达标：' + peakVotes + ' 票 / ' + peakIntent + ' ' + listing.unit + ' —— 已达标（已转单/已结束），当前有效预定 ' + listing.intentQty + ' 为历史记录，不代表未达标。' : '未达成：预热到期前未同时达到双门槛（历史峰值 ' + peakVotes + ' 票 / ' + peakIntent + ' ' + listing.unit + '）。'))
          : h('div', { 'data-role': 'pl-live-progress' },
            h('p', { class: 'demand-card__meta' }, '投票人数（每账号 1 票，可取消重投）：' + listing.votesCount + ' / ' + listing.targetVotes), progress(listing.votesCount, listing.targetVotes),
            h('p', { class: 'demand-card__meta' }, '采购意愿数量（有效预定数量累计）：' + listing.intentQty + ' / ' + listing.targetIntentQty + ' ' + listing.unit), progress(listing.intentQty, listing.targetIntentQty),
            everReached ? h('p', { class: 'demand-page__hint', 'data-role': 'pl-ever-reached-note' }, '曾达标：' + peakVotes + ' 票 / ' + peakIntent + ' ' + listing.unit + '（历史峰值保留；达标后保持待商家确认，不因取消/回落回退预热，不重置达标时间与确认期限）') : null),
        h('p', { class: 'demand-page__hint', 'data-role': 'pl-deadline' }, '预热截止：' + fmtTime(listing.warmupDeadline) + ' · 当前：' + fmtTime(nowMs()) + (listing.thresholdReachedAt ? ' · 达标时间：' + fmtTime(listing.thresholdReachedAt) + ' · 商家确认期限：' + fmtTime(listing.confirmDeadline) + (listing.essential ? '（必需品 3 个自然日）' : '（非必需 7 个工作日，周一至周五，演示口径）') : '')),
        listing.graceUntil ? h('p', { class: 'demand-page__hint' }, '已到期·待商家处理：仅提醒商家手动延期或结束；宽限至 ' + fmtTime(listing.graceUntil) + '，仍未处理将自动结束并全额退定（演示）。') : null,
        h('p', { class: 'demand-page__hint' }, '规则：预热到期未达门槛 → 只提醒商家，不自动延期；商家可在宽限 7 个自然日内手动延期或结束。宽限 7 个自然日满仍未处理 → 自动结束并全额退定。达标后商家超时未确认 → 商家无响应，自动取消预定并全额退还定金（演示）；商家主动取消/手动结束/未上架失败 → 双倍返还（演示）。')),
      h('section', { class: 'card', 'data-role': 'pl-actions-card' },
        h('h2', { class: 'section__title' }, '投票 / 预定（全部为演示，不真实扣款）'),
        !user ? h('p', { class: 'demand-page__hint' }, '请先登录后投票或预定；', h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'pl-go-login' }, '去登录')) : null,
        isMerchant ? h('p', { class: 'pi-unmatched-note', 'data-role': 'pl-self-dealing-note' }, '商家本人不能对自己的计划上架投票、预定（禁止自投/自定/自买/自补）；请由独立买家参与。') : null,
        h('div', { class: 'gov-actions' },
          !isMerchant ? h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'pl-vote', disabled: listing.status !== 'warming' || !user || listing.myVote, 'data-role': 'pl-vote-btn' }, listing.myVote ? '已投票（每账号 1 票）' : '我要投票') : null,
          !isMerchant && listing.myVote && (listing.status === 'warming' || listing.status === 'awaiting-merchant') ? h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'pl-cancel-vote' }, '取消投票（可重投）') : null),
        canOrder && !isMerchant && (preorders || []).some((p) => p.status === 'reserved') ? h('p', { class: 'demand-page__hint', 'data-role': 'pl-already-reserved-note' }, '你已有一笔有效预定（每账号每 listing 仅 1 笔有效预定）；如需改数量请先在下方取消原预定后重订。') : null,
        canOrder && !isMerchant && !(preorders || []).some((p) => p.status === 'reserved') ? h('div', { class: 'pl-reserve-row' },
          h('label', { class: 'field pl-qty-field' }, h('span', { class: 'field__label' }, '预定数量（' + listing.unit + '）'), h('input', { class: 'input', type: 'number', min: '1', max: '999999', step: '1', 'data-field': 'pl-qty', value: String(qtyDraft) })),
          h('button', { type: 'button', class: 'btn btn--md btn--primary', 'data-action': 'pl-reserve' }, '预定 ' + qtyDraft + ' ' + listing.unit + '（演示定金 ' + yuan(pl.computeDepositCents(listing.plannedPriceCents, qtyDraft, listing.depositRateBp)) + '，不真实扣款）'),
          h('p', { class: 'demand-page__hint', 'data-role': 'pl-deposit-preview' }, '定金预览：' + yuan(listing.plannedPriceCents) + ' × ' + qtyDraft + ' × ' + pct(listing.depositRateBp) + ' = ' + yuan(pl.computeDepositCents(listing.plannedPriceCents, qtyDraft, listing.depositRateBp)) + '（演示，不真实扣款）')) : null,
        listing.status === 'awaiting-merchant' ? h('p', { class: 'demand-page__hint', 'data-role': 'pl-reserve-frozen-note' }, '双门槛已达成/待商家确认中：已冻结新预定与新投票（awaiting 后不可再预定；已有预定继续有效，仍可在各自 36 小时冷静期内全额退定）。达标后取消/跌破门槛不回退预热、不重置确认期限。') : null,
        canOrder ? h('p', { class: 'demand-page__hint' }, '定金规则（演示）：① 预定成功起 36 小时冷静期内取消 → 全额退定（商家在此期间不得确认上架，冷静期结束后才可转单）；② 超过 36 小时用户单方取消 → 定金不退（forfeited，写入台账 forfeitedCents；无论预热中或已到期待处理）；③ 商家主动取消/手动结束/未上架失败 → 双倍返还；④ 商家无响应（超时未确认）→ 自动取消预定并全额退定（另扣商家信用并计 1× 退定总额演示现金等价惩罚）；⑤ 未达门槛/宽限自动结束 → 全额退；⑥ 每账号每 listing 仅 1 笔有效预定；非必需预定实时校验治理限购。均写入本地演示定金台账，不真实扣款/打款。') : null,
        h('p', { class: 'demand-page__hint' }, h('a', { class: 'link', href: '#/plan-listing' }, '商家入口：计划上架管理 ›'))),
      h('section', { class: 'card', 'data-role': 'pl-my-preorders-card' },
        h('h2', { class: 'section__title' }, '我的预定 / 定金记录（演示）'),
        preorders.length ? h('div', null, ...preorders.map((p) => h('div', { class: 'pl-preorder-row', 'data-preorder': p.id, 'data-preorder-status': p.status },
          h('p', { class: 'demand-card__meta gov-line--mono' }, p.id + ' ｜ 数量 ' + p.qty + ' ' + listing.unit + ' ｜ 演示定金 ' + yuan(p.depositCents) + ' ｜ ' + (pl.PREORDER_STATUS_LABEL[p.status] || p.status) + (p.refundCents ? ' ｜ 退还 ' + yuan(p.refundCents) : '') + (p.status === 'reserved' ? ' ｜ 冷静期至 ' + fmtTime(p.coolingUntil) : '')),
          p.status === 'reserved' && listing.status !== 'on-sale' ? h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'pl-cancel-preorder', 'data-preorder': p.id }, '取消预定（36h 内全退，之后不退）') : null))) : h('p', { class: 'demand-page__hint' }, '暂无预定记录。'),
        orders.length ? h('div', null, h('h3', { class: 'demand-review__subtitle' }, '已转正式订单（演示）'), ...orders.map((o) => h('p', { class: 'demand-card__meta gov-line--mono', 'data-role': 'pl-order', 'data-order': o.id }, o.id + ' ｜ ' + o.title + ' × ' + o.qty + ' ｜ 上架价 ' + yuan(o.listingPriceCents) + ' ｜ 订单额 ' + yuan(o.orderTotalCents) + ' ｜ 预付定金 ' + yuan(o.depositCents) + (o.appliedDepositCents !== undefined ? '（冲抵 ' + yuan(o.appliedDepositCents) + '）' : '') + (o.excessDepositRefundCents ? ' ｜ 超额定金自动退还 ' + yuan(o.excessDepositRefundCents) : '') + ' ｜ 尾款 ' + yuan(o.balanceDueCents) + ' ｜ ' + (o.subsidyCents ? '平台免费服务额度补偿（给商家）' + yuan(o.subsidyCents) + (o.subsidyCapped ? '（已按' + (o.subsidyCapCents !== undefined ? '15%' : '') + '上限截断）' : '') + (o.subsidyBudgetCapped ? '（月度平台预算截断）' : '') + (o.subsidyMerchantCapped ? '（商家月度上限截断）' : '') + ' ' : '') + '｜ 治理服务费 ' + (o.governance && o.governance.ok ? yuan(o.feeCents) + '（' + o.feeRateBp + 'bp，' + o.feeStatus + '，按单笔订单分别计费，演示应收）' : '未计（' + ((o.governance && o.governance.error) || '无记录') + '）') + ' ｜ converted-demo'))) : null),
      h('section', { class: 'card', 'data-role': 'pl-notices-card' },
        h('h2', { class: 'section__title' }, '我的通知'),
        notices.length ? h('div', null, ...notices.slice(0, 12).map((n) => h('p', { class: 'demand-card__meta gov-line--mono', 'data-notice-type': n.type }, '[' + fmtTime(n.at) + '] ' + n.message))) : h('p', { class: 'demand-page__hint' }, '暂无通知。')));
    host.appendChild(root);
  }
  paint();
  // F11（task-72）：页面打开期间每 20s 本地自动 refresh（懒触发的本地缓解；真实后台定时/推送仍需后端）
  const autoTimer = setInterval(() => {
    if (disposed) return;
    try { pl.refreshListings(); } catch (error) { /* 演示：忽略刷新异常 */ }
    paint();
  }, 20000);
  return () => { disposed = true; clearInterval(autoTimer); el.removeEventListener('click', onClick); el.removeEventListener('input', onInput); };
}

export default { mountPlanListingProduct };
