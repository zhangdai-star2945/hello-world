/**
 * 支付方式选择（演示）· 纯逻辑
 * ------------------------------------------------------------------
 * 边界（用户裁决）：不接入真实微信/数字人民币/云闪付商户，不拉起任何第三方 App，不真实扣款；
 * 银行卡转账只展示订单卖家预填的对公账户，不验证真实到账、不伪造回执。
 * 所有支付方式都是「演示确认」：用户在支付页点确认后，才调用既有 createOrder 生成演示订单。
 *
 * 本模块顶层不访问 window / document / localStorage（Node 可直接 import）。
 */

export const PAYMENT_STATUS = {
  /** 用户在支付页明确选择并点击演示确认后生成的订单 */
  demoConfirmed: 'demo-confirmed',
  /** 旧版 createOrder 调用（未带支付方式）：保持兼容，不改旧流程与旧测试 */
  legacy: 'demo-legacy',
};

/** 旧版下单（未选择支付方式）的展示口径 */
export const LEGACY_PAYMENT = { key: 'demo-legacy', label: '演示支付（旧版下单）' };

/** 支付草稿有效期：30 分钟（草稿只存在 sessionStorage，不扣库存、不建单） */
export const PAYMENT_DRAFT_TTL_MS = 30 * 60 * 1000;

/** 四种支付方式（顺序即页面展示顺序） */
export const PAYMENT_METHODS = [
  {
    key: 'wechat',
    label: '微信支付',
    icon: '💬',
    channel: '微信支付（演示渠道）',
    desc: '真实场景：提交订单后唤起微信完成付款。',
    demoNotice: '演示环境：未接入微信支付商户，不会拉起微信、不会真实扣款。',
    confirmText: '模拟支付成功并提交订单',
  },
  {
    key: 'digital-rmb',
    label: '数字人民币',
    icon: '🪙',
    channel: '数字人民币 App（演示渠道）',
    desc: '真实场景：使用数字人民币 App / 子钱包向商户付款。',
    demoNotice: '演示环境：未接入数字人民币运营机构商户，不会拉起数字人民币 App、不会真实扣款。',
    confirmText: '模拟支付成功并提交订单',
  },
  {
    key: 'unionpay',
    label: '云闪付',
    icon: '💳',
    channel: '云闪付 App（演示渠道）',
    desc: '真实场景：提交订单后唤起云闪付完成付款。',
    demoNotice: '演示环境：未接入银联/云闪付商户，不会拉起云闪付 App、不会真实扣款。',
    confirmText: '模拟支付成功并提交订单',
  },
  {
    key: 'bank-transfer',
    label: '银行卡转账',
    icon: '🏦',
    channel: '企业对公转账（线下转账）',
    desc: '请向订单卖家（企业）预先填写的对公银行账户转账。',
    demoNotice: '演示：不验证真实银行到账，仅记录选择与确认。',
    confirmText: '我已完成转账（演示）',
  },
];

export const PAYMENT_METHOD_LABELS = PAYMENT_METHODS.reduce((acc, item) => {
  acc[item.key] = item.label;
  return acc;
}, {});

/** 按 key 取支付方式定义；未知返回 null */
export function paymentMethodOf(key) {
  const text = String(key === null || key === undefined ? '' : key).trim();
  return PAYMENT_METHODS.find((item) => item.key === text) || null;
}

/** 归一化支付方式：只接受四种演示方式，其余返回 '' */
export function normalizePaymentMethod(key) {
  const def = paymentMethodOf(key);
  return def ? def.key : '';
}

/**
 * 订单支付信息展示视图（订单列表 / 详情用）
 * · 四种演示方式 → 标签 + 演示标识；旧版 demo-legacy → 「演示支付（旧版下单）」；
 * · 历史订单 / 定期购订单没有 paymentMethod 字段 → 返回 null（页面不显示，不误称已选方式）。
 */
export function paymentViewOf(order) {
  if (!order || typeof order !== 'object') return null;
  const key = String(order.paymentMethod || '');
  if (!key) return null;
  const def = paymentMethodOf(key);
  if (def) {
    const confirmed = order.paymentStatus === PAYMENT_STATUS.demoConfirmed;
    return {
      key,
      label: String(order.paymentMethodLabel || def.label),
      demo: true,
      confirmed,
      status: confirmed ? PAYMENT_STATUS.demoConfirmed : String(order.paymentStatus || ''),
      statusText: key === 'bank-transfer'
        ? '演示确认 · 未验证真实银行到账'
        : '演示确认 · 未真实扣款',
    };
  }
  if (key === LEGACY_PAYMENT.key) {
    return {
      key,
      label: String(order.paymentMethodLabel || LEGACY_PAYMENT.label),
      demo: true,
      confirmed: false,
      status: PAYMENT_STATUS.legacy,
      statusText: '旧版演示下单 · 未真实扣款',
    };
  }
  return null;
}

/**
 * 单行商品的卖家归属：
 * · 商品带 sellerId（企业经需求成交/闲置发布写入的 sellerId）→ 按企业卖家 'enterprise:<sellerId>'；
 * · 平台种子商品没有 sellerId → 按店铺 'shop:<shopId>'（四个演示店铺，非真实企业）。
 * @param {object} line 购物车行（含 shopId/shopName 快照）
 * @param {object|null} product 当前商品记录（含 sellerId/sellerName/shopId/shopName）
 */
export function sellerOfLine(line, product) {
  const p = product && typeof product === 'object' ? product : {};
  const l = line && typeof line === 'object' ? line : {};
  const sellerId = String(p.sellerId || l.sellerId || '').trim();
  if (sellerId) {
    return {
      key: 'enterprise:' + sellerId,
      kind: 'enterprise',
      id: sellerId,
      name: String(p.sellerName || l.sellerName || '').trim(),
    };
  }
  const shopId = String(p.shopId || l.shopId || 'shop-market').trim();
  return {
    key: 'shop:' + shopId,
    kind: 'shop',
    id: shopId,
    name: String(p.shopName || l.shopName || '').trim(),
  };
}

/** 购物车勾选行签名：行 + 数量 + 单价；用于确认支付前校验购物车未被并发修改 */
export function cartSignatureOf(lines) {
  return (Array.isArray(lines) ? lines : [])
    .map((line) => [
      String((line && line.lineId) || ''),
      String((line && line.specId) || ''),
      Math.max(0, Math.trunc(Number(line && line.qty) || 0)),
      Math.trunc(Number(line && line.priceCents) || 0),
    ].join(':'))
    .sort()
    .join('|');
}

/** 草稿快照里需要的行字段（不落库、不提前扣库存） */
function snapshotLine(line, product) {
  const l = line || {};
  return {
    lineId: String(l.lineId || ''),
    productId: String(l.productId || ''),
    specId: String(l.specId || ''),
    title: String(l.title || ''),
    subtitle: String(l.subtitle || ''),
    emoji: String(l.emoji || '🛍️'),
    specLabel: String(l.specLabel || ''),
    priceCents: Math.trunc(Number(l.priceCents) || 0),
    originPriceCents: Math.trunc(Number(l.originPriceCents) || 0),
    qty: Math.max(1, Math.trunc(Number(l.qty) || 1)),
    shopId: String(l.shopId || ''),
    shopName: String(l.shopName || ''),
    seller: sellerOfLine(l, product),
  };
}

const productOf = (products, productId) => {
  if (!productId) return null;
  if (typeof products === 'function') return products(productId) || null;
  if (products && typeof products.get === 'function') return products.get(productId) || null;
  if (Array.isArray(products)) return products.find((item) => item && item.id === productId) || null;
  return null;
};

/**
 * 构造支付草稿（纯函数）。
 * @param {{ id:string, userId:string, receiver:{name:string,phone:string,address:string},
 *           lines:Array, totals:object, products?:Map|Array|Function, clientToken?:string,
 *           now?:number, ttlMs?:number }} input
 */
export function buildPaymentDraft(input = {}) {
  const now = Number(input.now) || Date.now();
  const ttlMs = Number(input.ttlMs) || PAYMENT_DRAFT_TTL_MS;
  const receiver = input.receiver || {};
  const rawSelected = Array.isArray(input.lines) ? input.lines : [];
  const lines = rawSelected.map((line) => snapshotLine(line, productOf(input.products, line && line.productId)));
  const totals = input.totals || {};
  return {
    id: String(input.id || ''),
    userId: String(input.userId || ''),
    clientToken: String(input.clientToken || ''),
    status: 'pending',
    createdAt: now,
    expiresAt: now + ttlMs,
    receiver: {
      name: String(receiver.name || '').trim(),
      phone: String(receiver.phone || '').trim(),
      address: String(receiver.address || '').trim(),
    },
    lines,
    totals: {
      itemCount: Math.max(0, Math.trunc(Number(totals.itemCount) || lines.reduce((sum, l) => sum + l.qty, 0))),
      goodsCents: Math.max(0, Math.trunc(Number(totals.goodsCents) || lines.reduce((sum, l) => sum + l.priceCents * l.qty, 0))),
      discountCents: Math.max(0, Math.trunc(Number(totals.discountCents) || 0)),
      payableCents: Math.max(0, Math.trunc(Number(totals.payableCents) || lines.reduce((sum, l) => sum + l.priceCents * l.qty, 0))),
      selectedCount: lines.length,
    },
    signature: cartSignatureOf(rawSelected),
    orderId: '',
    confirmedAt: 0,
  };
}

/** 草稿状态：missing（不存在/结构不合法）/ confirmed（已支付并建单）/ expired（超时）/ ready */
export function draftStatusOf(draft, userId, now = Date.now()) {
  if (!draft || typeof draft !== 'object' || !Array.isArray(draft.lines) || !draft.lines.length) return 'missing';
  if (userId && draft.userId && String(draft.userId) !== String(userId)) return 'missing';
  if (draft.status === 'confirmed' && draft.orderId) return 'confirmed';
  const expiresAt = Number(draft.expiresAt) || (Number(draft.createdAt) || 0) + PAYMENT_DRAFT_TTL_MS;
  if (Number(now) > expiresAt) return 'expired';
  return 'ready';
}

/** 按卖家分组（草稿行已内嵌 seller 快照；未内嵌时用 product 现算） */
export function groupLinesBySeller(lines, products) {
  const groups = new Map();
  for (const line of Array.isArray(lines) ? lines : []) {
    if (!line) continue;
    const embedded = line.seller && typeof line.seller === 'object' && line.seller.key ? line.seller : null;
    const seller = embedded || sellerOfLine(line, productOf(products, line.productId));
    const key = String(seller.key || 'shop:shop-market');
    if (!groups.has(key)) {
      groups.set(key, {
        sellerKey: key,
        kind: seller.kind === 'enterprise' ? 'enterprise' : 'shop',
        id: String(seller.id || ''),
        name: String(seller.name || ''),
        lines: [],
        itemCount: 0,
        subtotalCents: 0,
      });
    }
    const group = groups.get(key);
    const qty = Math.max(1, Math.trunc(Number(line.qty) || 1));
    const price = Math.trunc(Number(line.priceCents) || 0);
    group.lines.push(line);
    group.itemCount += qty;
    group.subtotalCents += price * qty;
    if (!group.name && seller.name) group.name = String(seller.name);
  }
  return Array.from(groups.values());
}

export default {
  PAYMENT_STATUS,
  LEGACY_PAYMENT,
  PAYMENT_DRAFT_TTL_MS,
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABELS,
  paymentMethodOf,
  normalizePaymentMethod,
  paymentViewOf,
  sellerOfLine,
  cartSignatureOf,
  buildPaymentDraft,
  draftStatusOf,
  groupLinesBySeller,
};
