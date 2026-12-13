/**
 * 定期购 · 金额运算（纯 ESM；顶层不得访问 window / document / localStorage）
 * RUL-05 / 01 §6.4：金额一律整数「分」，仅在渲染层用 formatCents 格式化。
 * 禁止任何「先除 100 再相加」的写法（浮点误差防线）。
 */

/** 归一化为整数分（容忍字符串输入与浮点噪声，四舍五入到分） */
export function toCents(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 0;
    return Math.round(value);
  }
  const num = Number(String(value === null || value === undefined ? '' : value).replace(/[^\d.-]/g, ''));
  if (!Number.isFinite(num)) return 0;
  return Math.round(num);
}

/**
 * 行小计（分）= priceCents × qty
 * @param {{priceCents:number, qty:number}} line
 */
export function calcLineTotalCents(line) {
  if (!line) return 0;
  const price = toCents(line.priceCents);
  const qty = Number.isFinite(Number(line.qty)) ? Math.trunc(Number(line.qty)) : 0;
  return price * qty;
}

/**
 * 求和（分）。元素可以是数字（视为分）或购物车行对象。
 * @param {Array<number|{priceCents:number, qty:number}>} lines
 */
export function sumCents(lines) {
  if (!Array.isArray(lines)) return 0;
  return lines.reduce((total, line) => {
    if (typeof line === 'number') return total + toCents(line);
    return total + calcLineTotalCents(line);
  }, 0);
}

/**
 * 购物车金额汇总（01 §6.4 规则，全部为整数分运算）
 *   行小计     = priceCents × qty
 *   商品总额   = Σ 已勾选行小计
 *   优惠金额   = Σ max(0, originPriceCents - priceCents) × qty（已勾选行）
 *   运费       = 0（固定文案「周末达免运费」）
 *   应付合计   = 商品总额
 *   已勾选件数 = Σ qty（已勾选行）
 * @param {Array<object>} lines 购物车行数组
 * @param {{ onlySelected?: boolean }} [options] 默认只统计 selected === true 的行
 */
export function calcCartTotals(lines, options = {}) {
  const { onlySelected = true } = options;
  const all = Array.isArray(lines) ? lines : [];
  const selectedLines = all.filter((line) => (onlySelected ? line && line.selected === true : Boolean(line)));
  let goodsCents = 0;
  let discountCents = 0;
  let itemCount = 0;
  for (const line of selectedLines) {
    const qty = Number.isFinite(Number(line.qty)) ? Math.trunc(Number(line.qty)) : 0;
    const price = toCents(line.priceCents);
    const origin = toCents(line.originPriceCents);
    goodsCents += price * qty;
    discountCents += Math.max(0, origin - price) * qty;
    itemCount += qty;
  }
  return {
    lineCount: all.length,
    selectedCount: selectedLines.length,
    itemCount,
    goodsCents,
    discountCents,
    shippingCents: 0,
    payableCents: goodsCents,
    hasSelection: selectedLines.length > 0,
    selectedLines,
  };
}

/** 渲染层格式化：129900 → 「¥1,299.00」（千分位 + 两位小数 + 符号前置） */
export function formatCents(cents) {
  const value = toCents(cents);
  const negative = value < 0;
  const abs = Math.abs(value);
  const yuan = Math.floor(abs / 100);
  const fen = abs % 100;
  const yuanText = String(yuan).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (negative ? '-' : '') + '¥' + yuanText + '.' + String(fen).padStart(2, '0');
}

/** 折扣文案：15800 → 9900 得「6.27 折」（保留两位小数）；无优惠返回 '' */
export function discountRateText(originPriceCents, priceCents) {
  const origin = toCents(originPriceCents);
  const price = toCents(priceCents);
  if (origin <= 0 || price <= 0 || price >= origin) return '';
  const rate = Math.round((price / origin) * 1000) / 100;
  return String(rate) + ' 折';
}
