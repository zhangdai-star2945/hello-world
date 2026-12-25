/**
 * 组件 · 商品卡（首页 / 分类页 / 详情页推荐位共用）
 * 契约：render(props) -> HTMLElement
 *
 * 两种展示形态：
 *   · 默认（variant 缺省 / 'default'）：保持 CR-02 老调用兼容（分类页 / 详情页「猜你喜欢」）；
 *     新增 含税标签 [data-role="tax-tag"]、卖点 + 证据徽章 [data-role="selling-points"]，不改变老钩子。
 *   · 首页（variant: 'home'）：封面固定比例填满（无封面图时用分类渐变 + emoji + 证物印章占满）、
 *     标题 / 卖点 / 证据徽章（内联 SVG data URI 证物缩略图 + 证据名 + 编号）/ 紧凑价格（含税/不含税）/
 *     右侧竖排「定期」「加购」两个 ≥44px 按钮（[data-role="card-actions"]）。
 *
 * 原有钩子保留：data-role="product-card" / data-product-id / data-action="add-to-cart" / [data-role="price-current"] /
 *   .product-card__add（默认形态加购按钮）。首页加购按钮仍带 data-action="add-to-cart"（.product-card__action--add），
 *   定期按钮 data-action="add-to-plan"；两者都防冒泡、点击不触发卡片跳转。
 * 售罄 / 未发售：data-sold-out / data-coming-soon + 按钮 disabled / aria-disabled；读不到 taxIncluded 时不渲染标签。
 *
 * 2026-12-24 用户要求：卖点最好有证据（如花生油「物理压榨」配资格证/质检报告），去掉图片下方多余空白，
 * 定期与加购按钮放右侧竖向排列；旧 CR-01「首页禁商品卡」口径已被用户新要求覆盖（本轮改为商品浏览型首页）。
 */

import { MESSAGES, formatCount, ratingScoreOf, reviewCountOf } from '../core/constants.js';
import { formatCents, discountRateText } from '../core/money.js';
import { h } from '../core/dom.js';

/** 证据类型（cert 认证 / report 报告 / test 检测）→ 内联 SVG data URI 证物缩略图（零外链、零图片资源） */
const EVIDENCE_TYPE_LABEL = { cert: '认证', report: '报告', test: '检测' };
const EVIDENCE_SVG = {
  cert:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#b45309" d="M12 1.8l2.5 1.7 3-.2 1 2.8 2.5 1.6-.9 2.9.9 2.9-2.5 1.6-1 2.8-3-.2L12 21.7l-2.5-1.6-3 .2-1-2.8-2.5-1.6.9-2.9-.9-2.9 2.5-1.6 1-2.8 3 .2L12 1.8z"/><path fill="#fff" d="M10.7 15.4l-2.8-2.8 1.3-1.3 1.5 1.5 4-4 1.3 1.3-5.3 5.3z"/></svg>',
  report:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="4" y="2" width="16" height="20" rx="2.4" fill="#1d4ed8"/><rect x="7" y="6.4" width="10" height="2" rx="1" fill="#fff"/><rect x="7" y="10.2" width="10" height="2" rx="1" fill="#fff" opacity=".82"/><rect x="7" y="14" width="6.4" height="2" rx="1" fill="#fff" opacity=".82"/><circle cx="16.4" cy="17.2" r="2.7" fill="#fbbf24"/><path d="M15.2 17.2l.9.9 1.6-1.7" stroke="#1d4ed8" stroke-width="1.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  test:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="9" r="6.4" fill="#0b7a6e"/><path fill="#fff" d="M9.6 12.6V6.9h1.8l1.5 3 1.5-3h1.8v5.7h-1.4V9.2l-1.3 2.7h-.8l-1.2-2.7v3.4H9.6z"/><path fill="#0b7a6e" d="M8.2 14h7.6l1.1 6.4H7.1L8.2 14z"/></svg>',
};

function evidenceTypeOf(evidence) {
  const type = evidence && typeof evidence.type === 'string' ? evidence.type : '';
  return EVIDENCE_TYPE_LABEL[type] ? type : 'report';
}

/** 内联 SVG data URI（按类型区分认证 / 报告 / 检测三色证物缩略图） */
export function evidenceThumbUri(type) {
  const safe = EVIDENCE_TYPE_LABEL[type] ? type : 'report';
  return 'data:image/svg+xml,' + encodeURIComponent(EVIDENCE_SVG[safe]);
}

/** 读商品卖点数组（没有 / 非法 → 空数组；不抛错） */
export function sellingPointsOf(product) {
  const raw = product && Array.isArray(product.sellingPoints) ? product.sellingPoints : [];
  return raw.filter((item) => item && typeof item.text === 'string' && item.text.trim());
}

/** 读证据列表（每项带来源卖点文本；evidence 缺 label 时忽略该证据，不让卡片出现空徽章） */
export function evidenceListOf(product) {
  const out = [];
  for (const point of sellingPointsOf(product)) {
    const evidence = point.evidence;
    if (!evidence || typeof evidence !== 'object' || !evidence.label) continue;
    out.push({ ...evidence, type: evidenceTypeOf(evidence), point: point.text });
  }
  return out;
}

/** 含税标签：只有 product.taxIncluded 为 boolean 时才渲染（旧商品缺字段 → 不显示、不误称不含税） */
export function taxLabelOf(product) {
  if (!product || typeof product.taxIncluded !== 'boolean') return '';
  return product.taxIncluded ? '含税' : '不含税';
}

/** 售罄 / 未发售状态（缺字段视为正常在售；读到 sale.mode / stock / stockAvailable 时按真实可售判断） */
export function availabilityOf(product) {
  const item = product || {};
  const comingSoon =
    item.onSale === false ||
    item.listed === false ||
    item.listing === 'upcoming' ||
    item.listing === 'coming-soon' ||
    item.status === 'upcoming' ||
    item.status === 'coming-soon';
  const sale = item.sale && typeof item.sale === 'object' ? item.sale : null;
  let soldOut = false;
  if (sale && sale.mode === 'sold-out') soldOut = true;
  else if (sale && sale.hasBatches === true && Number(sale.remaining) <= 0) soldOut = true;
  else if (item.stock !== undefined && item.stock !== null && Number(item.stock) <= 0) soldOut = true;
  else if (
    item.stockAvailable !== undefined &&
    item.stockAvailable !== null &&
    Number(item.stockAvailable) <= 0 &&
    (!sale || sale.hasBatches === true)
  ) {
    soldOut = true;
  }
  return { soldOut, comingSoon, disabled: soldOut || comingSoon };
}

let evidenceSeq = 0;

let evidenceDismissBound = false;

function openEvidencePopovers() {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return [];
  try {
    return Array.from(document.querySelectorAll('.evidence-pop:popover-open'));
  } catch (error) {
    return [];
  }
}

function closeEvidencePopup(pop, trigger, focusBack) {
  if (!pop) return;
  if (typeof pop.hidePopover === 'function' && typeof pop.matches === 'function' && pop.matches(':popover-open')) {
    pop.hidePopover();
  }
  pop.removeAttribute('data-fallback-open');
  const button = trigger || pop.__evidenceTrigger || null;
  if (button) button.setAttribute('aria-expanded', 'false');
  if (focusBack && button && typeof button.focus === 'function') button.focus();
}

/**
 * 证据 popover 采用 popover="manual" + 自有开关逻辑：
 *   · 同一按钮再点一次 → 稳定关闭（避免 auto 模式 pointerdown 先 light-dismiss、click 又立刻重开的抖动）；
 *   · 点击弹层以外区域 / 另一个证据按钮 → 关闭当前弹层；Esc → 关闭并把焦点还给触发按钮；
 *   · 全局监听只绑定一次，且不依赖任何页面级状态。
 */
function bindEvidenceDismiss() {
  if (evidenceDismissBound || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
  evidenceDismissBound = true;
  document.addEventListener(
    'keydown',
    (event) => {
      if (!event || event.key !== 'Escape') return;
      const open = openEvidencePopovers();
      if (!open.length) return;
      for (const pop of open) closeEvidencePopup(pop, null, true);
      if (typeof event.preventDefault === 'function') event.preventDefault();
    },
    true,
  );
  document.addEventListener(
    'pointerdown',
    (event) => {
      const target = event && event.target;
      for (const pop of openEvidencePopovers()) {
        let inside = false;
        if (target && pop.contains && pop.contains(target)) {
          if (target !== pop) inside = true;
          else {
            const rect = pop.getBoundingClientRect ? pop.getBoundingClientRect() : null;
            inside = Boolean(rect && event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom);
          }
        }
        if (inside) continue;
        if (target && typeof target.closest === 'function' && target.closest('[data-role="evidence-chip"]')) continue;
        closeEvidencePopup(pop, null, false);
      }
    },
    true,
  );
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', () => {
      for (const pop of openEvidencePopovers()) closeEvidencePopup(pop, null, false);
    });
  }
}

/** 把证据详情定位在触发徽章附近（不遮住徽章本身，便于「再点一次关闭」；空间不足时自动翻到上方） */
function positionEvidencePopover(pop, button) {
  if (!pop || !button || typeof window === 'undefined' || typeof pop.getBoundingClientRect !== 'function' || !button.getBoundingClientRect) return;
  const trigger = button.getBoundingClientRect();
  const box = pop.getBoundingClientRect();
  const vw = window.innerWidth || 1024;
  const vh = window.innerHeight || 768;
  const width = Math.min(box.width || 320, vw - 24);
  let left = trigger.left + trigger.width / 2 - width / 2;
  left = Math.max(12, Math.min(vw - width - 12, left));
  const height = box.height || 0;
  let top = trigger.bottom + 8;
  if (top + height > vh - 12) top = trigger.top - height - 8;
  if (top < 12) top = Math.max(12, vh - height - 12);
  pop.style.position = 'fixed';
  pop.style.left = Math.round(left) + 'px';
  pop.style.top = Math.round(top) + 'px';
  pop.style.right = 'auto';
  pop.style.bottom = 'auto';
  pop.style.margin = '0';
  pop.style.zIndex = '1200';
}

function evidencePopupRow(label, value) {
  if (!value) return null;
  return h('div', { class: 'evidence-pop__row' }, h('dt', null, label), h('dd', null, value));
}

/**
 * 证据徽章（F-03 修复）：原生 <button popovertarget> + Popover API 详情层。
 * · 可聚焦、可点击 / 键盘 Enter/Space 打开；再次点击或按 Esc 关闭（原生 light dismiss）；
 * · 详情展示：证据类型 / 编号 / 签发或检测机构 / 日期 / 对应卖点，并明确标注「演示凭证 / 演示口径」；
 * · 不支持 Popover API 的旧浏览器退回 data-fallback-open 类切换；详情层进入 top layer，不被卡片 overflow 裁切。
 */
function evidenceChip(evidence) {
  const type = evidenceTypeOf(evidence);
  const label = evidence.label || '已附凭证';
  const typeText = EVIDENCE_TYPE_LABEL[type] || '证据';
  const meta = [
    label,
    evidence.code ? '编号 ' + evidence.code : '',
    evidence.issuer || '',
    evidence.issuedAt ? '签发 ' + evidence.issuedAt : '',
  ]
    .filter(Boolean)
    .join(' · ');
  evidenceSeq += 1;
  const popId = 'evidence-pop-' + evidenceSeq;
  let button = null;
  const pop = h(
    'div',
    {
      id: popId,
      class: 'evidence-pop',
      'data-role': 'evidence-pop',
      popover: 'manual',
      role: 'dialog',
      'aria-label': '证据详情：' + label,
      'data-evidence-pop': label,
      onToggle: (event) => {
        if (!button) return;
        const open = event && event.newState
          ? event.newState === 'open'
          : Boolean(typeof pop.matches === 'function' && pop.matches(':popover-open'));
        button.setAttribute('aria-expanded', open ? 'true' : 'false');
      },
    },
    h(
      'div',
      { class: 'evidence-pop__head' },
      h('span', { class: 'evidence-pop__badge evidence-pop__badge--' + type }, typeText + ' · 演示凭证'),
      h(
        'button',
        {
          type: 'button',
          class: 'evidence-pop__close',
          'data-action': 'close-evidence',
          'aria-label': '关闭证据详情',
          title: '关闭（Esc）',
          onClick: (event) => {
            event.preventDefault();
            event.stopPropagation();
            closeEvidencePopup(pop, button);
          },
        },
        '×',
      ),
    ),
    h('p', { class: 'evidence-pop__title' }, label),
    h(
      'dl',
      { class: 'evidence-pop__list' },
      evidencePopupRow('证据类型', typeText + '（' + type + '）'),
      evidencePopupRow('证据编号', evidence.code || '未标注'),
      evidencePopupRow('签发 / 检测机构', evidence.issuer || '未标注'),
      evidencePopupRow('签发 / 检测日期', evidence.issuedAt ? '签发 ' + evidence.issuedAt : '未标注'),
      evidencePopupRow('对应卖点', evidence.point || ''),
    ),
    h('p', { class: 'evidence-pop__note' }, '演示口径：以上编号、机构与日期均为示例数据，仅用于演示核验，不代表真实认证或检测结果。'),
  );
  button = h(
    'button',
    {
      type: 'button',
      class: 'evidence-chip evidence-chip--' + type,
      'data-role': 'evidence-chip',
      'data-evidence-type': type,
      'data-evidence-label': label,
      'data-evidence-code': evidence.code || '',
      'aria-haspopup': 'dialog',
      'aria-controls': popId,
      'aria-expanded': 'false',
      popovertarget: popId,
      title: meta,
      'aria-label': meta + '。点击查看证据详情',
      onClick: (event) => {
        event.stopPropagation();
        if (typeof pop.showPopover !== 'function') {
          // 旧浏览器兜底：无 Popover API 时用 data-fallback-open 切换（样式见 pages-home.css）
          event.preventDefault();
          const open = !pop.hasAttribute('data-fallback-open');
          if (open) pop.setAttribute('data-fallback-open', 'true');
          else pop.removeAttribute('data-fallback-open');
          button.setAttribute('aria-expanded', String(open));
          return;
        }
        event.preventDefault();
        if (pop.matches(':popover-open')) {
          closeEvidencePopup(pop, button, false);
          return;
        }
        // 同时只保留一个证据详情层：打开自己前先收起其他已打开的
        for (const other of openEvidencePopovers()) {
          if (other !== pop) closeEvidencePopup(other, null, false);
        }
        pop.showPopover();
        positionEvidencePopover(pop, button);
        button.setAttribute('aria-expanded', 'true');
      },
      onKeydown: (event) => {
        if (event.key === 'Escape' && pop.hasAttribute('data-fallback-open')) {
          event.preventDefault();
          closeEvidencePopup(pop, button);
          button.setAttribute('aria-expanded', 'false');
        }
      },
    },
    h('img', {
      class: 'evidence-chip__thumb',
      src: evidenceThumbUri(type),
      alt: '',
      width: '20',
      height: '20',
      'aria-hidden': 'true',
    }),
    h(
      'span',
      { class: 'evidence-chip__text' },
      h('span', { class: 'evidence-chip__label' }, label),
      evidence.code ? h('span', { class: 'evidence-chip__code' }, evidence.code) : null,
    ),
  );
  pop.__evidenceTrigger = button;
  bindEvidenceDismiss();
  return h('span', { class: 'evidence-item', 'data-role': 'evidence-item' }, button, pop);
}

function taxTag(product) {
  const text = taxLabelOf(product);
  if (!text) return null;
  return h(
    'span',
    {
      class: 'tag product-card__tax ' + (product.taxIncluded ? 'product-card__tax--incl' : 'product-card__tax--excl'),
      'data-role': 'tax-tag',
      'data-tax-included': String(product.taxIncluded),
    },
    text,
  );
}

/** 卖点 + 证据区（默认形态与首页形态共用；无卖点无证据时返回 null） */
function sellingBlock(product) {
  const points = sellingPointsOf(product);
  const evidence = evidenceListOf(product);
  if (!points.length && !evidence.length) return null;
  const primary = points.length ? points[0].text : '';
  const labels = points.slice(1, 3).map((point) => point.text);
  return h(
    'div',
    { class: 'product-card__selling', 'data-role': 'selling-points' },
    primary ? h('p', { class: 'product-card__selling-line', 'data-role': 'selling-point' }, primary) : null,
    labels.length
      ? h('p', { class: 'product-card__selling-extra', 'data-role': 'selling-extra' }, labels.join(' · '))
      : null,
    evidence.length
      ? h('div', { class: 'product-card__evidence', 'data-role': 'evidence-list' }, evidence.slice(0, 2).map((item) => evidenceChip(item)))
      : null,
  );
}

function coverNode(product) {
  const cover = product.coverImage || (Array.isArray(product.images) && product.images[0]) || '';
  if (typeof cover === 'string' && cover) {
    return h('img', { class: 'product-card__cover', src: cover, alt: '', loading: 'lazy' });
  }
  return h('span', { class: 'product-card__emoji' }, product.emoji || '🛍️');
}

function wireOpen(onOpen, product) {
  return (event) => {
    if (typeof onOpen === 'function' && !event.defaultPrevented) {
      event.preventDefault();
      onOpen(product.id);
    }
  };
}

/** 默认形态（分类页 / 详情页推荐位）：保持既有 DOM 结构与钩子，增量含税标签与卖点证据 */
function renderLegacyCard(props) {
  const { product, onAdd, onOpen, showAdd = true, compact = false, showShop = false, showRating = false, showEvidence = false } = props;
  const isDeal = Boolean(product.dealId);
  const discount = discountRateText(product.originPriceCents, product.priceCents);
  const shopName = product.shopName ? String(product.shopName) : '';
  const score = product.ratingScore === undefined ? ratingScoreOf(product) : product.ratingScore;
  const reviewCount = product.reviewCount === undefined ? reviewCountOf(product) : product.reviewCount;
  const ratingText = MESSAGES.rating.summary
    .replace('{score}', String(score))
    .replace('{count}', formatCount(reviewCount));
  const stock = availabilityOf(product);
  const addLabel = stock.comingSoon ? '未发售' : stock.soldOut ? '已售罄' : '将「' + product.title + '」加入购物车';

  return h(
    'article',
    {
      class: 'product-card' + (compact ? ' product-card--compact' : ''),
      dataset: { productId: product.id, role: 'product-card', variant: 'default' },
      'data-deal': isDeal ? product.dealId : '',
      'data-sold-out': stock.soldOut ? 'true' : null,
      'data-coming-soon': stock.comingSoon ? 'true' : null,
    },
    h(
      'a',
      {
        class: 'product-card__link',
        href: '#/product/' + product.id,
        'aria-label': product.title,
        onClick: wireOpen(onOpen, product),
      },
      h(
        'div',
        { class: 'product-card__media', 'aria-hidden': 'true' },
        coverNode(product),
        isDeal ? h('span', { class: 'tag tag--deal product-card__corner' }, MESSAGES.home.deals) : null,
      ),
      h(
        'div',
        { class: 'product-card__body' },
        h('h3', { class: 'product-card__title' }, product.title),
        product.subtitle ? h('p', { class: 'product-card__subtitle' }, product.subtitle) : null,
        // 旧调用（分类页 / 猜你喜欢）保持原有紧凑结构；传 showEvidence:true 才在默认形态展示卖点 + 证据
        showEvidence ? sellingBlock(product) : null,
        h(
          'p',
          { class: 'product-card__price' },
          h('span', { class: 'price price--current', 'data-role': 'price-current' }, formatCents(product.priceCents)),
          product.originPriceCents > product.priceCents
            ? h('span', { class: 'price price--origin' }, formatCents(product.originPriceCents))
            : null,
          discount ? h('span', { class: 'tag tag--discount' }, discount) : null,
          taxTag(product),
        ),
        showShop && shopName ? h('p', { class: 'product-card__shop', 'data-role': 'card-shop' }, shopName) : null,
        h(
          'p',
          { class: 'product-card__meta' },
          h('span', { 'data-role': 'sales' }, '已售 ' + product.sales),
          showRating
            ? h('span', { class: 'product-card__rating', 'data-role': 'card-rating' }, '★ ' + ratingText)
            : null,
          product.tags && product.tags.length ? h('span', { class: 'product-card__tags' }, product.tags.join(' · ')) : null,
        ),
      ),
    ),
    showAdd
      ? h(
          'button',
          {
            type: 'button',
            class: 'product-card__add' + (stock.disabled ? ' is-disabled' : ''),
            'data-action': 'add-to-cart',
            'aria-label': addLabel,
            'aria-disabled': stock.disabled ? 'true' : null,
            disabled: stock.disabled ? true : null,
            onClick: (event) => {
              event.preventDefault();
              event.stopPropagation();
              if (stock.disabled) return;
              if (typeof onAdd === 'function') onAdd(product, event);
            },
          },
          stock.comingSoon ? '⏳' : stock.soldOut ? '∅' : '🛒',
        )
      : null,
  );
}

/** 首页形态：封面填满 + 卖点/证据 + 紧凑价格含税标签 + 右侧竖排「定期」「加购」 */
function renderHomeCard(props) {
  const { product, onAdd, onOpen, onPlan, showAdd = true, showPlan = true, showRating = true } = props;
  const isDeal = Boolean(product.dealId);
  const discount = discountRateText(product.originPriceCents, product.priceCents);
  const points = sellingPointsOf(product);
  const evidence = evidenceListOf(product);
  const primaryPoint = points.length ? points[0].text : product.subtitle || '';
  const stock = availabilityOf(product);
  const score = product.ratingScore === undefined ? ratingScoreOf(product) : product.ratingScore;
  const ratingText = MESSAGES.rating.summary
    .replace('{score}', String(score))
    .replace('{count}', formatCount(product.reviewCount === undefined ? reviewCountOf(product) : product.reviewCount));
  const addText = stock.comingSoon ? '未发售' : stock.soldOut ? '已售罄' : '加购';
  const open = wireOpen(onOpen, product);
  const sealEvidence = evidence[0] || null;

  return h(
    'article',
    {
      class: 'product-card product-card--home',
      dataset: { productId: product.id, role: 'product-card', variant: 'home', category: product.categoryId || '' },
      'data-deal': isDeal ? product.dealId : '',
      'data-sold-out': stock.soldOut ? 'true' : null,
      'data-coming-soon': stock.comingSoon ? 'true' : null,
    },
    h(
      'a',
      {
        class: 'product-card__link product-card__media-link',
        href: '#/product/' + product.id,
        'aria-label': '查看「' + product.title + '」详情',
        tabindex: '-1',
        onClick: open,
      },
      h(
        'div',
        { class: 'product-card__media', 'aria-hidden': 'true' },
        coverNode(product),
        isDeal ? h('span', { class: 'tag tag--deal product-card__corner' }, MESSAGES.home.deals) : null,
        sealEvidence
          ? h(
              'span',
              { class: 'product-card__seal', 'data-role': 'evidence-seal' },
              h('img', { src: evidenceThumbUri(sealEvidence.type), alt: '', width: '14', height: '14' }),
              h('span', null, '凭证 ' + evidence.length),
            )
          : null,
      ),
    ),
    h(
      'div',
      { class: 'product-card__body' },
      h(
        'div',
        { class: 'product-card__info' },
        h(
          'a',
          { class: 'product-card__link product-card__title-link', href: '#/product/' + product.id, onClick: open },
          h('h3', { class: 'product-card__title' }, product.title),
        ),
        primaryPoint ? h('p', { class: 'product-card__selling-line', 'data-role': 'selling-point' }, primaryPoint) : null,
        evidence.length
          ? h(
              'div',
              { class: 'product-card__evidence', 'data-role': 'evidence-list' },
              evidence.slice(0, 2).map((item) => evidenceChip(item)),
            )
          : null,
        h(
          'p',
          { class: 'product-card__price' },
          h('span', { class: 'price price--current', 'data-role': 'price-current' }, formatCents(product.priceCents)),
          product.originPriceCents > product.priceCents
            ? h('span', { class: 'price price--origin' }, formatCents(product.originPriceCents))
            : null,
          discount ? h('span', { class: 'tag tag--discount' }, discount) : null,
          taxTag(product),
          product.unit ? h('span', { class: 'product-card__unit', 'data-role': 'unit' }, '/' + product.unit) : null,
        ),
        h(
          'p',
          { class: 'product-card__meta' },
          h('span', { 'data-role': 'sales' }, '已售 ' + product.sales),
          showRating ? h('span', { class: 'product-card__rating', 'data-role': 'card-rating', title: ratingText }, '★ ' + score) : null,
          stock.soldOut ? h('span', { class: 'product-card__state', 'data-role': 'card-state' }, '已售罄') : null,
          stock.comingSoon ? h('span', { class: 'product-card__state', 'data-role': 'card-state' }, '未发售') : null,
        ),
      ),
      h(
        'div',
        { class: 'product-card__actions', 'data-role': 'card-actions', 'aria-label': '购买操作' },
        showPlan
          ? h(
              'button',
              {
                type: 'button',
                class: 'product-card__action product-card__action--plan',
                'data-action': 'add-to-plan',
                'data-role': 'card-plan',
                'aria-label': '将「' + product.title + '」设为定期采购',
                'aria-disabled': stock.disabled ? 'true' : null,
                disabled: stock.disabled ? true : null,
                onClick: (event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  if (stock.disabled) return;
                  if (typeof onPlan === 'function') onPlan(product, event);
                },
              },
              '定期',
            )
          : null,
        showAdd
          ? h(
              'button',
              {
                type: 'button',
                class: 'product-card__action product-card__action--add',
                'data-action': 'add-to-cart',
                'data-role': 'card-add',
                'aria-label': (stock.disabled ? addText + '：' : '') + '将「' + product.title + '」加入购物车',
                'aria-disabled': stock.disabled ? 'true' : null,
                disabled: stock.disabled ? true : null,
                onClick: (event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  if (stock.disabled) return;
                  if (typeof onAdd === 'function') onAdd(product, event);
                },
              },
              addText,
            )
          : null,
      ),
    ),
  );
}

/**
 * @param {{
 *   product: object, onAdd?: (product:object, event:Event)=>void, onOpen?: (productId:string)=>void,
 *   onPlan?: (product:object, event:Event)=>void, showAdd?: boolean, showPlan?: boolean,
 *   compact?: boolean, showShop?: boolean, showRating?: boolean, variant?: 'default'|'home'
 * }} props
 */
export function render(props = {}) {
  const { product, variant = 'default' } = props || {};
  if (!product) return h('div', { class: 'product-card product-card--empty' });
  return variant === 'home' ? renderHomeCard(props) : renderLegacyCard(props);
}

/** 骨架卡（加载态） */
export function renderSkeleton() {
  return h(
    'div',
    { class: 'product-card product-card--skeleton', 'aria-hidden': 'true' },
    h('div', { class: 'skeleton skeleton--square' }),
    h('div', { class: 'skeleton skeleton--line' }),
    h('div', { class: 'skeleton skeleton--line skeleton--short' }),
    h('div', { class: 'skeleton skeleton--line skeleton--price' }),
  );
}

/** 商品网格 */
export function renderGrid(products, options = {}) {
  const { onAdd, onOpen, onPlan, skeletonCount = 0, variant = 'default' } = options;
  const items = skeletonCount
    ? Array.from({ length: skeletonCount }, () => renderSkeleton())
    : (products || []).map((product) =>
        render({ product, onAdd, onOpen, onPlan, variant, showPlan: options.showPlan === true, showShop: options.showShop === true, showRating: options.showRating === true }),
      );
  return h('div', { class: 'product-grid', 'data-role': options.role || 'product-grid' }, items);
}

export default { render, renderSkeleton, renderGrid, evidenceThumbUri, evidenceListOf, sellingPointsOf, taxLabelOf, availabilityOf };
