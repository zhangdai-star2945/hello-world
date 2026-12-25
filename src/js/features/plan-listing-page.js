/**
 * 计划上架 · 商家页（#/plan-listing）· 网页端
 * 新建计划上架商品 / 已有商品转计划上架；列表、确认上架（可填实际上架价）、手动延期/结束、投票/预定/定金/通知/订单/免费服务额度查看。
 * 全部本地演示（不真实扣款/打款/补贴）；路由由 router.js 追加（模块位于 features/，不破坏 pages 加载表不变量）。
 */
import { h, qs, clear } from '../core/dom.js';
import api from '../api/mock-api.js';
import toast from '../components/toast.js';
import listingImageUpload from '../components/listing-image-upload.js';
import { taxIncludedLabel, taxIncludedTone } from '../core/listing-media.js';
import { currentUser } from '../api/bounty-store.js';
import { nowMs } from '../governance/clock.js';
import * as pl from '../api/plan-listing-api.js';
import { getEnterpriseProfile } from '../api/governance-api.js';
import { DEMAND_UNITS } from '../core/demand-constants.js';

const yuan = pl.yuan;
const pct = (bp) => (Number(bp || 0) / 100).toFixed(Number(bp || 0) % 100 === 0 ? 0 : 1) + '%';
const fmtTime = (ms) => (ms ? new Date(Number(ms)).toLocaleString() : '—');
const pad = (n) => String(n).padStart(2, '0');
const toLocalInput = (ms) => { const d = new Date(Number(ms)); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const toDateInput = (ms) => { const d = new Date(Number(ms)); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
function yuanToCentsStrict(text) { const raw = String(text === undefined || text === null ? '' : text).trim(); const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(raw); if (!m) return NaN; return Number(m[1]) * 100 + Number(((m[2] || '') + '00').slice(0, 2)); }
const fld = (label, control, hint) => h('label', { class: 'field' }, h('span', { class: 'field__label' }, label), control, hint ? h('span', { class: 'demand-page__hint pl-field-hint' }, hint) : null);

export function render() {
  return h('div', { class: 'page__content plan-listing-page', 'data-role': 'plan-listing-page' },
    h('section', { class: 'card' },
      h('div', { class: 'section__head pi-head' },
        h('h1', { class: 'section__title' }, '计划上架（商家）'),
        h('div', { class: 'gov-actions' },
          h('a', { class: 'btn btn--sm btn--secondary', href: '#/plan-import' }, 'AI 粘贴生成计划'),
          h('a', { class: 'btn btn--sm btn--secondary', href: '#/plans' }, '我的定期购'),
          h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'pl-refresh' }, '刷新'))),
      h('p', { class: 'demand-page__hint', 'data-role': 'pl-demo-notice' }, '演示声明：计划上架、投票、预定、定金、退款、双倍返还、差额免费服务额度均为本地演示台账（paid-demo），不真实扣款、不真实打款、不真实补贴；不构成真实合同/支付。未发售阶段不可加购；未发售/预定阶段不产生服务费、不记成交价/参考价。双门槛达成（待商家确认）后冻结新预定；上架转单会写治理服务费/GMV/统计，但不写入参考价历史（参考价仅来自需求成交，演示口径）。服务费按每笔订单分别计费（N2 口径：同一 listing 多订单不合并计档）；补贴仅非必需（必需品不补贴）、单笔上限 15%，受月度平台预算 ¥5,000 / 单商家 ¥1,000 约束，额度自发放起 90 天后过期（仅元数据）；成本凭证为商家自报待核验/演示核验，不核验真实凭证；页面打开期间每 20s 本地自动刷新（无后端定时/推送）。')),
    h('section', { class: 'card', 'data-role': 'pl-create-card' },
      h('h2', { class: 'section__title' }, '创建计划上架商品 / 已有商品转计划上架'),
      h('p', { class: 'demand-page__hint' }, '必填：预计上架价 + 预估成本（两者都会公开显示在商品页）；生活必需品（米面粮油/生鲜果蔬/家清日用）预估毛利率 =（预计上架价−预估成本）/预计上架价 ≤ 15%，超限拒绝；非必需品只记录/展示。定金比例 1%–20%（默认 10%）。'),
      h('div', { class: 'pi-grid' },
        fld('已有商品转计划上架（可选）', h('select', { class: 'input', 'data-field': 'pl-existing' }, h('option', { value: '' }, '新建计划上架商品（不转换已有商品）'))),
        fld('商品标题（2–60 字）', h('input', { class: 'input', type: 'text', 'data-field': 'pl-title', maxlength: '60', placeholder: '例如 五常大米 稻花香2号 计划上架 10 斤' })),
        fld('分类', h('select', { class: 'input', 'data-field': 'pl-category' })),
        fld('规格（1–30 字）', h('input', { class: 'input', type: 'text', 'data-field': 'pl-spec', maxlength: '30', placeholder: '例如 10 斤装 / 30 包 / 礼盒装' })),
        fld('单位（1–6 字）', h('input', { class: 'input', type: 'text', 'data-field': 'pl-unit', maxlength: '6', placeholder: '斤 / 盒 / 袋 / 件' })),
        fld('描述（选填，≤300 字）', h('input', { class: 'input', type: 'text', 'data-field': 'pl-desc', maxlength: '300', placeholder: '规格、品质、包装等' })),
        fld('成本凭证说明（选填，≤100 字；凭证号/说明，自报待核验，不核验真实凭证）', h('input', { class: 'input', type: 'text', 'data-field': 'pl-cost-proof', maxlength: '100', placeholder: '如：供应商报价单编号/批次（仅说明，不上传真实凭证）' })),
        // 含税选择框紧邻预计上架价输入（与发布商品表单同一布局：售价输入 + 含税开关同一行，模块不另起一行）
        h('div', { class: 'field pl-price-field' },
          h('span', { class: 'field__label' }, '预计上架价（元，公开）'),
          h('div', { class: 'price-tax-row' },
            h('input', { class: 'input', type: 'number', min: '0.01', step: '0.01', 'data-field': 'pl-price', placeholder: '例如 100.00' }),
            h('label', { class: 'tax-toggle tax-toggle--inline', 'data-role': 'pl-tax-toggle' },
              h('input', { type: 'checkbox', 'data-field': 'pl-tax', 'data-role': 'pl-tax-included' }),
              h('span', null, '含税'))),
          h('span', { class: 'tax-inline-hint' }, '含税仅为商家声明与展示，不改变预计上架价、不重算税费；默认不含税（旧记录未标注）')),
        fld('预估成本（元，必填且公开显示金额）', h('input', { class: 'input', type: 'number', min: '0', step: '0.01', 'data-field': 'pl-cost', placeholder: '例如 85.00' })),
        fld('定金比例（%，1–20，默认 10）', h('input', { class: 'input', type: 'number', min: '1', max: '20', step: '0.1', 'data-field': 'pl-rate', value: '10' })),
        fld('目标投票人数（≥1）', h('input', { class: 'input', type: 'number', min: '1', step: '1', 'data-field': 'pl-target-votes', value: '2' })),
        fld('目标采购意愿数量（≥1）', h('input', { class: 'input', type: 'number', min: '1', step: '1', 'data-field': 'pl-target-intent', value: '2' })),
        fld('预热截止时间（必填，晚于当前）', h('input', { class: 'input', type: 'datetime-local', 'data-field': 'pl-warmup' })),
        fld('预计上架日（选填）', h('input', { class: 'input', type: 'date', 'data-field': 'pl-launch-date' })),
        h('div', { class: 'field pl-media-field' },
          h('span', { class: 'field__label' }, '商品图片（选填，最多 6 张，JPG/PNG/WEBP，单张自动压缩 ≤500KB；仅本机保存、不上传云端）'),
          listingImageUpload.render({ name: 'plan' }))),
      h('div', { class: 'demand-form__actions' },
        h('button', { type: 'button', class: 'btn btn--lg btn--primary', 'data-action': 'pl-create' }, '创建计划上架商品'),
        h('button', { type: 'button', class: 'btn btn--lg btn--secondary', 'data-action': 'pl-fill-example' }, '填入示例（五常大米必需品）')),
      h('div', { class: 'demand-ai__messages', 'data-role': 'pl-messages' })),
    h('section', { class: 'card', 'data-role': 'pl-list-card' },
      h('h2', { class: 'section__title' }, '我的计划上架（投票 / 预定 / 定金 / 通知 / 上架转单）'),
      h('div', { 'data-role': 'pl-my-list' })),
    h('section', { class: 'card', 'data-role': 'pl-ledger-card' },
      h('h2', { class: 'section__title' }, '演示定金台账（全局，仅本机演示）'),
      h('div', { 'data-role': 'pl-ledger-body' })));
}

export function mount(el, params = {}, ctx = {}) {
  let disposed = false;
  let categories = [];
  let products = [];
  let existingProductId = '';
  const role = (name) => qs('[data-role="' + name + '"]', el);
  const pick = (name) => qs('[data-field="' + name + '"]', el);
  const msgBox = role('pl-messages');
  const setMsg = (text, kind) => { if (!msgBox) return; clear(msgBox); msgBox.appendChild(h('span', { class: 'demand-ai__msg demand-ai__msg--' + (kind || 'warn') }, text)); };
  // 计划上架图片上传（与发布商品共用同一组件/上限/校验/压缩；保存到计划上架记录的 images，列表与详情展示缩略图）
  const upload = listingImageUpload.mount(qs('[data-role="listing-image-upload"][data-upload="plan"]', el), { initial: [] });
  const user = currentUser();
  const uid = user ? user.id : '';

  const initWarmup = () => { const w = pick('pl-warmup'); if (w && !w.value) w.value = toLocalInput(nowMs() + 5 * 86400000); };
  initWarmup();

  const loadChoices = async () => {
    const [catRes, prodRes] = await Promise.all([api.getCategories(), api.getProducts({})]);
    if (disposed) return;
    categories = catRes.ok && Array.isArray(catRes.data) ? catRes.data : [];
    products = prodRes.ok && prodRes.data && Array.isArray(prodRes.data.list) ? prodRes.data.list : [];
    const catSel = pick('pl-category');
    if (catSel && !catSel.options.length) { catSel.appendChild(h('option', { value: '' }, '请选择分类')); categories.forEach((c) => catSel.appendChild(h('option', { value: c.id }, c.name))); }
    const exSel = pick('pl-existing');
    if (exSel && exSel.options.length <= 1) products.forEach((p) => exSel.appendChild(h('option', { value: p.id }, p.title + '（' + p.categoryId + ' · ' + p.id + '）')));
    paintList();
  };
  loadChoices();

  const fillExample = () => {
    existingProductId = '';
    if (pick('pl-existing')) pick('pl-existing').value = '';
    const set = (name, v) => { const n = pick(name); if (n) n.value = v; };
    set('pl-title', '五常大米 稻花香2号 计划上架 10 斤'); set('pl-category', 'cat-staple'); set('pl-spec', '10 斤装'); set('pl-unit', '斤'); set('pl-desc', '当季新米 真空包装 计划上架演示');
    set('pl-price', '100.00'); set('pl-cost', '85.00'); set('pl-rate', '10'); set('pl-target-votes', '2'); set('pl-target-intent', '2'); set('pl-warmup', toLocalInput(nowMs() + 5 * 86400000)); set('pl-launch-date', ''); set('pl-cost-proof', '');
    setMsg('已填入示例：必需品 ¥100.00 / 成本 ¥85.00（毛利率 15% 恰达上限，可改为成本 80 观察拒绝）。', 'ok');
  };

  const readPayload = () => {
    const price = yuanToCentsStrict(pick('pl-price') ? pick('pl-price').value : '');
    const costRaw = pick('pl-cost') ? pick('pl-cost').value : '';
    const cost = costRaw === '' ? undefined : yuanToCentsStrict(costRaw);
    const rate = Number(pick('pl-rate') ? pick('pl-rate').value : 10);
    const warm = pick('pl-warmup') && pick('pl-warmup').value ? new Date(pick('pl-warmup').value).getTime() : NaN;
    const launchRaw = pick('pl-launch-date') && pick('pl-launch-date').value ? new Date(pick('pl-launch-date').value + 'T00:00:00').getTime() : null;
    return {
      title: pick('pl-title') ? pick('pl-title').value.trim() : '',
      categoryId: pick('pl-category') ? pick('pl-category').value : '',
      specLabel: pick('pl-spec') ? pick('pl-spec').value.trim() : '',
      unit: pick('pl-unit') ? pick('pl-unit').value.trim() : '',
      description: pick('pl-desc') ? pick('pl-desc').value.trim() : '',
      costProof: pick('pl-cost-proof') ? pick('pl-cost-proof').value.trim() : '',
      plannedPriceCents: price, costCents: cost, depositRateBp: Math.round(rate * 100),
      taxIncluded: Boolean(pick('pl-tax') && pick('pl-tax').checked),
      images: upload ? upload.images() : [],
      targetVotes: Number(pick('pl-target-votes') ? pick('pl-target-votes').value : 0),
      targetIntentQty: Number(pick('pl-target-intent') ? pick('pl-target-intent').value : 0),
      warmupDeadline: warm, expectedLaunchDate: launchRaw,
    };
  };

  const create = () => {
    const payload = readPayload();
    if (existingProductId) payload.productId = existingProductId;
    if (existingProductId) {
      const prod = products.find((p) => p.id === existingProductId);
      if (prod) { payload.title = payload.title || prod.title; payload.categoryId = payload.categoryId || prod.categoryId; payload.specLabel = payload.specLabel || ((prod.specs || [])[0] || {}).label || '默认规格'; payload.unit = payload.unit || '件'; }
    }
    const res = existingProductId ? pl.convertProductToListing(payload) : pl.createListing(payload);
    if (!res.ok) { setMsg('✗ ' + res.error.message, 'error'); toast.error(res.error.message); return; }
    setMsg('✓ 已创建计划上架 ' + res.data.listing.id + '（未发售 · 预热中）', 'ok');
    toast.success('已创建计划上架：' + res.data.listing.title + '（演示）');
    if (upload) upload.clear();
    if (pick('pl-tax')) pick('pl-tax').checked = false;
    paintList(); paintLedger();
  };

  const paintLedger = () => {
    const box = role('pl-ledger-body');
    if (!box) return;
    clear(box);
    const led = pl.getDepositLedger().data;
    box.appendChild(h('p', { class: 'demand-card__meta' }, '汇总（演示）：已缴定金 ' + yuan(led.summary.paidCents) + ' ｜ 全额退定 ' + yuan(led.summary.refundFullCents) + ' ｜ 双倍返还 ' + yuan(led.summary.refundDoubleCents) + ' ｜ 没收（超冷静期）' + yuan(led.summary.forfeitedCents) + ' ｜ 免费服务额度 ' + yuan(led.summary.subsidyCents)));
    if (!led.items.length) { box.appendChild(h('p', { class: 'demand-page__hint' }, '暂无定金台账记录。')); return; }
    led.items.slice(0, 12).forEach((e) => box.appendChild(h('p', { class: 'demand-card__meta gov-line--mono', 'data-ledger-type': e.type }, '[' + fmtTime(e.at) + '] ' + (e.typeLabel || e.type) + ' ｜ ' + yuan(e.amountCents) + ' ｜ 预定 ' + e.preorderId + ' ｜ ' + (e.note || ''))));
  };

  const paintList = () => {
    const host = role('pl-my-list');
    if (!host) return;
    clear(host);
    const all = pl.listListings().data.items;
    const mine = uid ? all.filter((l) => l.merchantId === uid) : [];
    if (!mine.length) { host.appendChild(h('p', { class: 'demand-page__hint' }, '你还没有创建或转换任何计划上架商品。用上方表单创建，或先点「填入示例」。')); return; }
    const profile = getEnterpriseProfile(uid);
    host.appendChild(h('p', { class: 'demand-card__meta', 'data-role': 'pl-merchant-credit' }, '商家治理档案：信用分 ' + profile.creditScore + ' ｜ 无响应次数 ' + (profile.noResponseCount || 0) + ' ｜ 黑名单 ' + (profile.blacklist ? '是（' + (profile.blacklistReason || '已限制') + '，禁止创建/运营）' : '否') + ' ｜ 信用分低于 60 自动限制；无响应 -15、成功上架 +1（≤100）、主动取消/手动结束 -3（演示）'));
    mine.forEach((l) => {
      const preorders = pl.getListingPreorders(l.id).data.items;
      const orders = pl.getListingOrders(l.id).data.items;
      const notices = pl.listNotices(uid).data.items.filter((n) => n.listingId === l.id).slice(0, 4);
      const credit = pl.getFreeServiceCredit(uid).data.items.filter((c) => c.listingId === l.id).reduce((s, c) => s + Number(c.amountCents || 0), 0);
      const terminal = ['on-sale', 'ended', 'merchant-no-response'].indexOf(l.status) >= 0;
      const peakVotes = l.peakVotes === undefined ? l.votesCount : l.peakVotes;
      const peakIntent = l.peakIntentQty === undefined ? l.intentQty : l.peakIntentQty;
      const reached = l.everReached === true || l.thresholdMet === true;
      const reachedState = l.thresholdMet || reached;
      const progressText = terminal
        ? '历史峰值：投票 ' + peakVotes + '/' + l.targetVotes + ' ｜ 采购意愿 ' + peakIntent + '/' + l.targetIntentQty + ' ' + l.unit + ' ｜ ' + (reached ? '曾达标（已转单/已结束）' : '未达成（预热到期）')
        : '投票 ' + l.votesCount + '/' + l.targetVotes + ' ｜ 采购意愿 ' + l.intentQty + '/' + l.targetIntentQty + ' ' + l.unit + ' ｜ 双门槛' + (reachedState ? '已达成（达标后保持待商家确认，不回退）' : '未达成') + (reached && !l.thresholdMet ? '（当前票/意愿回落；历史峰值 ' + peakVotes + ' 票 / ' + peakIntent + ' ' + l.unit + '）' : '');
      const card = h('article', { class: 'card pl-merchant-card', 'data-role': 'pl-merchant-card', dataset: { listing: l.id, status: l.status } },
        h('div', { class: 'section__head pi-head' },
          h('h3', { class: 'section__title', 'data-role': 'pl-card-title' }, l.title),
          h('span', { class: 'tag ' + (l.status === 'on-sale' ? 'tag--success' : l.status === 'warming' ? 'tag--warning' : 'tag--info'), 'data-role': 'pl-card-status' }, l.statusLabel)),
        h('p', { class: 'demand-card__meta' }, l.id + ' ｜ productId ' + l.productId + '（' + (l.source === 'existing' ? '已有商品转换' : '新建计划上架商品') + '）｜ ' + l.categoryName + ' · ' + l.specLabel + ' · ' + l.unit),
        (Array.isArray(l.images) && l.images.length) ? h('div', { class: 'pl-card-media', 'data-role': 'pl-card-images' }, ...l.images.slice(0, 4).map((src, index) => h('img', { class: 'pl-card-thumb', src, alt: l.title + ' 商品图片 ' + (index + 1), loading: 'lazy' })), l.images.length > 4 ? h('span', { class: 'pl-card-more' }, '+' + (l.images.length - 4)) : null) : null,
        h('p', { class: 'demand-card__meta', 'data-role': 'pl-tax-meta' }, '含税声明：',
          h('span', { class: 'tax-tag tax-tag--' + taxIncludedTone(l.taxIncluded), 'data-role': 'pl-tax-tag', dataset: { tax: l.taxIncluded === true ? 'included' : l.taxIncluded === false ? 'excluded' : 'unmarked' } }, taxIncludedLabel(l.taxIncluded)),
          '（仅商家声明与展示，不改变价格/不重算税费）'),
        h('p', { class: 'demand-card__meta' }, '预计上架价 ' + yuan(l.plannedPriceCents) + ' ｜ 预估成本（公开）' + yuan(l.costCents) + ' ｜ 预估毛利率 ' + (l.marginBp / 100).toFixed(2) + '%（' + (l.essential ? '必需品 ≤15% 已校验' : '非必需 仅记录/展示') + '）｜ 定金比例 ' + pct(l.depositRateBp)),
        h('p', { class: 'demand-card__meta', 'data-role': 'pl-cost-meta' }, '成本核验：' + (l.costVerified ? '已核验（演示审核' + (l.costVerifiedByName ? '：' + l.costVerifiedByName : '') + '，' + fmtTime(l.costVerifiedAt) + '；非真实凭证核验）' : '成本自报（待核验）') + ' ｜ 凭证说明：' + (l.costProof ? l.costProof : '未提供')),
        h('div', { class: 'gov-actions' }, l.costVerified ? null : h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'pl-verify-cost', 'data-listing': l.id }, '演示核验成本（仅本机标记）'), h('span', { class: 'demand-page__hint' }, '成本核验为演示审核，未经真实发票/凭证/抽检；凭证说明为商家自报文本。')),
        h('p', { class: 'demand-card__meta', 'data-role': 'pl-card-progress' }, progressText),
        h('p', { class: 'demand-card__meta' }, '预热截止 ' + fmtTime(l.warmupDeadline) + (l.thresholdReachedAt ? ' ｜ 达标 ' + fmtTime(l.thresholdReachedAt) + ' ｜ 商家确认期限 ' + fmtTime(l.confirmDeadline) + '（' + (l.essential ? '必需品 3 自然日' : '非必需 7 工作日') + '）' : '') + (l.graceUntil ? ' ｜ 宽限至 ' + fmtTime(l.graceUntil) : '')),
        l.status === 'on-sale' ? h('p', { class: 'demand-card__meta', 'data-role': 'pl-card-launch' }, '已上架：上架价 ' + yuan(l.launchPriceCents) + ' ｜ 已转正式订单 ' + orders.length + ' 笔（演示）｜ 免费服务额度补偿 ' + yuan(credit)) : null,
        l.status === 'ended' || l.status === 'merchant-no-response' ? h('p', { class: 'demand-card__meta', 'data-role': 'pl-card-end' }, '结束原因：' + l.endReason + ' ｜ 最近一次取消/退款 ' + (l.lastRefundAffected || 0) + ' 笔，合计 ' + yuan(l.lastRefundTotalCents || 0) + '（演示）') : null,
        l.status === 'awaiting-merchant' ? h('div', { class: 'pl-row-actions' },
          fld('实际上架价（元，可改；留空=预计上架价 ' + yuan(l.plannedPriceCents) + '；高于预估价按上架价、低于则差价以免费服务额度补给商家）', h('input', { class: 'input', type: 'number', min: '0.01', step: '0.01', 'data-field': 'pl-launch-price', 'data-listing': l.id, placeholder: '默认 ' + (l.plannedPriceCents / 100).toFixed(2) })),
          h('button', { type: 'button', class: 'btn btn--md btn--primary', 'data-action': 'pl-confirm', 'data-listing': l.id }, '确认上架')) : null,
        (l.status === 'warming' || l.status === 'expired-pending-merchant') ? h('div', { class: 'pl-row-actions' },
          fld('手动延期到（新截止时间，晚于当前 ' + fmtTime(nowMs()) + '）', h('input', { class: 'input', type: 'datetime-local', 'data-field': 'pl-new-deadline', 'data-listing': l.id })),
          h('button', { type: 'button', class: 'btn btn--md btn--secondary', 'data-action': 'pl-extend', 'data-listing': l.id }, '手动延期')) : null,
        ['warming', 'awaiting-merchant', 'expired-pending-merchant'].indexOf(l.status) >= 0 ? h('div', { class: 'gov-actions' },
          h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'pl-end', 'data-listing': l.id }, '手动结束（商家主动取消 → 双倍返还定金）')) : null,
        l.extensions && l.extensions.length ? h('p', { class: 'demand-page__hint' }, '延期记录：' + l.extensions.map((x) => fmtTime(x.at) + ' 延至 ' + fmtTime(x.newDeadline)).join('；')) : null,
        preorders.length ? h('div', { 'data-role': 'pl-card-preorders' }, h('h4', { class: 'demand-review__subtitle' }, '预定 / 定金（演示）'), ...preorders.map((p) => h('p', { class: 'demand-card__meta gov-line--mono', 'data-preorder': p.id, 'data-preorder-status': p.status }, p.id + ' ｜ 用户 ' + p.userId + ' ｜ ' + p.qty + ' ' + l.unit + ' ｜ 演示定金 ' + yuan(p.depositCents) + ' ｜ ' + (pl.PREORDER_STATUS_LABEL[p.status] || p.status) + (p.refundCents ? ' ｜ 退还 ' + yuan(p.refundCents) : '') + (p.convertedOrderId ? ' ｜ 订单 ' + p.convertedOrderId : '')))) : null,
        orders.length ? h('div', { 'data-role': 'pl-card-orders' }, h('h4', { class: 'demand-review__subtitle' }, '已转正式订单（演示）'), ...orders.map((o) => h('p', { class: 'demand-card__meta gov-line--mono', 'data-order': o.id }, o.id + ' ｜ 买家 ' + o.buyerId + ' ｜ ' + o.qty + ' ' + l.unit + ' ｜ 上架价 ' + yuan(o.listingPriceCents) + '（预计 ' + yuan(o.plannedPriceCents) + '）｜ 订单额 ' + yuan(o.orderTotalCents) + ' ｜ 定金 ' + yuan(o.depositCents) + (o.appliedDepositCents !== undefined ? '（冲抵 ' + yuan(o.appliedDepositCents) + '）' : '') + (o.excessDepositRefundCents ? ' ｜ 超额定金退还 ' + yuan(o.excessDepositRefundCents) : '') + ' ｜ 尾款 ' + yuan(o.balanceDueCents) + (o.subsidyCents ? ' ｜ 平台免费服务额度补偿 ' + yuan(o.subsidyCents) + (o.subsidyCapped ? '（15%上限截断）' : '') + (o.subsidyBudgetCapped ? '（月度平台预算截断）' : '') + (o.subsidyMerchantCapped ? '（商家月度上限截断）' : '') : '') + ' ｜ 治理服务费 ' + (o.governance && o.governance.ok ? yuan(o.feeCents) + '（' + o.feeRateBp + 'bp，' + o.feeStatus + '，按单笔订单分别计费）' : '未计') + ' ｜ converted-demo'))) : null,
        notices.length ? h('div', { 'data-role': 'pl-card-notices' }, h('h4', { class: 'demand-review__subtitle' }, '最近通知'), ...notices.map((n) => h('p', { class: 'demand-card__meta gov-line--mono', 'data-notice-type': n.type }, '[' + fmtTime(n.at) + '] ' + n.message))) : null);
      host.appendChild(card);
    });
  };

  const onClick = (event) => {
    const target = event.target;
    if (!target || !target.closest) return;
    const verifyCostBtn = target.closest('[data-action="pl-verify-cost"]');
    if (verifyCostBtn) {
      const res = pl.verifyListingCost(verifyCostBtn.dataset.listing);
      if (!res.ok) toast.error(res.error.message);
      else toast.success(res.data.already ? '该成本已标记为已核验（演示）' : '已标记为成本已核验（演示审核；不代表真实凭证核验）');
      paintList(); return;
    }
    if (target.closest('[data-action="pl-refresh"]')) { paintList(); paintLedger(); toast.success('已刷新（按模拟时钟推进状态）'); return; }
    if (target.closest('[data-action="pl-fill-example"]')) { fillExample(); return; }
    if (target.closest('[data-action="pl-create"]')) { create(); return; }
    const confirmBtn = target.closest('[data-action="pl-confirm"]');
    if (confirmBtn) {
      const id = confirmBtn.dataset.listing;
      const input = qs('[data-field="pl-launch-price"][data-listing="' + id + '"]', el);
      const raw = input ? String(input.value || '').trim() : '';
      const payload = {};
      if (raw !== '') { const cents = yuanToCentsStrict(raw); if (!Number.isFinite(cents)) { toast.error('上架价格式不正确'); return; } payload.launchPriceCents = cents; }
      const res = pl.merchantConfirm(id, payload);
      if (!res.ok) { toast.error(res.error.message); paintList(); return; }
      toast.success('已确认上架：' + res.data.orders.length + ' 笔预定转正式订单（演示）' + (res.data.creditTotalCents > 0 ? '；差价免费服务额度补偿 ' + yuan(res.data.creditTotalCents) : ''));
      paintList(); paintLedger(); return;
    }
    const extendBtn = target.closest('[data-action="pl-extend"]');
    if (extendBtn) {
      const id = extendBtn.dataset.listing;
      const input = qs('[data-field="pl-new-deadline"][data-listing="' + id + '"]', el);
      const raw = input ? input.value : '';
      const ms = raw ? new Date(raw).getTime() : NaN;
      if (!Number.isFinite(ms)) { toast.error('请先选择新的预热截止时间'); return; }
      const res = pl.merchantExtend(id, ms);
      if (!res.ok) { toast.error(res.error.message); paintList(); return; }
      toast.success('已手动延期至 ' + fmtTime(ms) + '，状态恢复预热中');
      paintList(); return;
    }
    const endBtn = target.closest('[data-action="pl-end"]');
    if (endBtn) {
      const id = endBtn.dataset.listing;
      const res = pl.merchantEnd(id, '商家页手动结束（演示）');
      if (!res.ok) { toast.error(res.error.message); paintList(); return; }
      toast.info('已手动结束（商家原因）→ 双倍返还定金 ' + yuan(res.data.totalRefundCents) + '（演示）');
      paintList(); paintLedger();
    }
  };
  const onInput = (event) => {
    const ex = event.target && event.target.closest ? event.target.closest('[data-field="pl-existing"]') : null;
    if (!ex) return;
    existingProductId = ex.value || '';
    const prod = products.find((p) => p.id === existingProductId);
    if (!prod) return;
    const set = (name, v) => { const n = pick(name); if (n) n.value = v; };
    set('pl-title', prod.title); set('pl-category', prod.categoryId); set('pl-spec', ((prod.specs || [])[0] || {}).label || '默认规格'); set('pl-unit', '件'); set('pl-desc', prod.subtitle || '');
    if (pick('pl-tax')) pick('pl-tax').checked = prod.taxIncluded === true;
    if (upload) upload.setImages(Array.isArray(prod.images) ? prod.images : []);
    setMsg('已带入已有商品「' + prod.title + '」：提交时将按已有商品转换（同一商品仅允许一条计划上架）。', 'ok');
  };
  el.addEventListener('click', onClick);
  el.addEventListener('change', onInput);
  paintList(); paintLedger();
  // F11（task-72）：页面打开期间每 20s 本地自动 refresh（仅本地页面缓解；真实后台定时/推送仍需后端）
  const autoTimer = setInterval(() => {
    if (disposed) return;
    try { pl.refreshListings(); } catch (error) { /* 演示：忽略刷新异常 */ }
    paintList(); paintLedger();
  }, 20000);
  return () => { disposed = true; clearInterval(autoTimer); if (upload) upload.dispose(); el.removeEventListener('click', onClick); el.removeEventListener('change', onInput); };
}

export default { render, mount };
