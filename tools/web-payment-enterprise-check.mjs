#!/usr/bin/env node
/**
 * W2 · 网页版支付方式选择（演示）/ 企业预填对公账户 / 含税选择框 / 企业上架本地图片上传 —— 自动化回归
 * 覆盖（≥90 断言）：
 *   A 路由与静态结构（payment 路由/加载器/样式/演示文案边界）
 *   B 支付纯逻辑（四种方式 / 标签 / 旧订单兼容 / 卖家归属 / 签名）
 *   C 支付草稿（sessionStorage 不建单不扣库存 / 取消 / 过期 / 确认态 / 幂等 clientToken / 签名冲突 / 非法方式）
 *   D 四种方式逐一下单（仅 1 单、paymentMethod/paymentMethodLabel/paymentStatus 正确、购物车只清选中项）
 *   E 多卖家分组与对公账户解析（种子演示账户、真实企业未填写/已填写/清空、不套用他人账户）
 *   F 对公账户校验 / 保存 / 编辑 / 清空 / 按账号隔离 / 公开视图不泄露
 *   G 企业发布商品（D3）：含税默认/显式保存/回显/编辑；图片校验/保存/回显/编辑；非法图片/非法含税拒绝；配额失败提示
 *   H 企业商品管理：列表含税标签与缩略图数据、保存含税+图片不改售价、权限/配额
 *   I 产品计划上架：含税+图片保存/列表与详情数据、旧记录未标注、非法图片/配额提示
 * 全部本地演示（不真实扣款/不真实到账）；仅 Node 内置模块。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const DAY = 86400000;
let pass = 0;
let fail = 0;
const failures = [];
function check(name, cond, detail = '') {
  if (cond) { pass += 1; return; }
  fail += 1;
  failures.push({ name, detail: String(detail).slice(0, 900) });
  console.log('✗ ' + name + (detail ? ' → ' + String(detail).slice(0, 500) : ''));
}
function section(title) { console.log('\n— ' + title); }

/* ---------------- 环境：伪 localStorage / sessionStorage（可注入配额失败） ---------------- */
let failOn = null;
function fakeStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { if (failOn && failOn(String(k))) { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; } m.set(k, String(v)); },
    removeItem: (k) => m.delete(k),
    clear: () => m.clear(),
    key: (i) => Array.from(m.keys())[i] ?? null,
    get length() { return m.size; },
  };
}
globalThis.localStorage = fakeStorage();
globalThis.sessionStorage = fakeStorage();

const mockMod = await import('../src/js/api/mock-api.js');
const api = mockMod.default;
mockMod.setNetworkDelay(0, 1);
const bounty = (await import('../src/js/api/bounty-api.js')).default;
const productApi = (await import('../src/js/api/bounty-product-api.js')).default;
const identityApi = await import('../src/js/api/identity-api.js');
const paymentCore = await import('../src/js/core/payment.js');
const paymentApi = (await import('../src/js/api/payment-api.js')).default;
const mediaCore = await import('../src/js/core/listing-media.js');
const { imageBytesOf } = await import('../src/js/core/idle-listing.js');
const accountCore = await import('../src/js/core/corporate-account.js');
const money = await import('../src/js/core/money.js');
const prodAdminApi = (await import('../src/js/api/product-admin-api.js')).default;
const pl = await import('../src/js/api/plan-listing-api.js');
const { local, session } = await import('../src/js/api/storage.js');

const BUYER = { id: 'u-13800138000', phone: '13800138000' };
const FACTORY = { id: 'u-13700137000', phone: '13700137000' };

async function login(phone) {
  try { await api.logout(); } catch (error) { /* ignore */ }
  localStorage.removeItem('sxg:session');
  sessionStorage.removeItem('sxg:session');
  const r = await api.loginByPassword({ phone, password: 'Sxg12345', remember: true });
  if (!r.ok) throw new Error('login failed: ' + JSON.stringify(r.error));
  return r.data.user;
}
async function freshEnv(phone = BUYER.phone) {
  failOn = null;
  localStorage.clear();
  sessionStorage.clear();
  // 清掉可能残留在内存降级区的键（配额测试后）
  try { local.clearNamespace(); session.clearNamespace(); } catch (error) { /* ignore */ }
  api.bootstrap();
  return login(phone);
}
async function ordersOf() {
  const r = await api.getOrders({});
  return r.ok ? r.data.orders : [];
}
const receiverOf = (u) => ({ name: u.nickname || '林小满', phone: u.phone, address: '上海市浦东新区张江路 88 号 3 号楼 502' });
const cartTotalsOf = async () => {
  const r = await api.getCart();
  return money.calcCartTotals(r.data.lines);
};
const productsMapOf = async () => {
  const r = await api.getProducts({});
  return new Map(r.data.list.map((p) => [p.id, p]));
};
/** 实际可售库存 = 批次模式下的剩余可售量（CR-05：商品静态 stock 不随批次销售变化） */
const remainingOf = async (productId) => {
  const r = await api.getProduct(productId);
  const p = r.data.product;
  return p && p.sale && Number.isFinite(Number(p.sale.remaining)) ? Number(p.sale.remaining) : Number(p.stock) || 0;
};
// 生成解码后**恰好 bytes 字节**的 base64 dataURL（按需补 = 填充），保证 500KB 边界可精确测试
const img = (bytes, mime = 'image/png') => {
  const pad = (3 - (bytes % 3)) % 3;
  const length = 4 * Math.ceil(bytes / 3);
  return 'data:' + mime + ';base64,' + 'A'.repeat(length - pad) + '='.repeat(pad);
};
const SMALL_IMG = img(300);
const IMG_JPG = img(400, 'image/jpeg');
const IMG_WEBP = img(450, 'image/webp');
const BIG_IMG = img(520 * 1024); // 压缩后 > 500KB
const okImg = (bytes) => img(bytes);

let seq = 0;
/** 走完 发布需求→认领→提案→接受，停在「已达成」待中标企业生成商品（登录态=工厂） */
async function agreedDemand(title) {
  seq += 1;
  await login(BUYER.phone);
  const pub = await bounty.publishBounty({ title: title || ('W2 企业上架测试需求 #' + seq), description: '企业上架含税与图片自动化测试需求', categoryId: 'cat-snack', targetQty: 10, targetUnit: '箱', targetPriceCents: 5000, region: '上海市' });
  if (!pub.ok) return { ok: false, step: 'publish', error: pub.error };
  const demandId = pub.data.demand.id;
  await login(FACTORY.phone);
  const claim = await bounty.claimBounty(demandId);
  if (!claim.ok) return { ok: false, step: 'claim', error: claim.error, demandId };
  const prop = await bounty.submitProposal(demandId, { priceCents: 5000, qty: 10, deliveryDays: 5, note: 'W2 自动化测试方案' });
  if (!prop.ok) return { ok: false, step: 'proposal', error: prop.error, demandId };
  await login(BUYER.phone);
  const acc = await bounty.acceptProposal(demandId, prop.data.proposal.id);
  if (!acc.ok) return { ok: false, step: 'accept', error: acc.error, demandId };
  await login(FACTORY.phone);
  return { ok: true, demandId };
}
function productDraft(overrides = {}) {
  const now = Date.now();
  return {
    title: overrides.title || ('W2 含税图片测试商品 #' + (seq + 1)),
    categoryId: 'cat-snack',
    desc: '企业发布商品含税声明与本地图片自动化测试（演示）',
    priceCents: overrides.priceCents || 100000,
    standardCode: 'GB/T 10782',
    lotNo: 'LOT' + new Date(now).toISOString().slice(0, 10).replace(/-/g, '') + 'A' + (seq % 10),
    producedAt: now - 2 * DAY,
    cert: { certNo: 'WJ-W2-' + String(seq + 1).padStart(4, '0'), issuer: '省级食品质量检验中心', issuedAt: now - 2 * DAY, validUntil: now + 180 * DAY, conclusion: '合格', fileName: '检验报告.pdf' },
    ...overrides.extra,
  };
}
/** 生成并审核通过一个企业商品（返回 productId 与存储记录） */
async function listedEnterpriseProduct(extra = {}, title) {
  const agreed = await agreedDemand(title);
  if (!agreed.ok) return { ok: false, step: 'agreed', error: agreed.error };
  const gen = await productApi.generateProduct(agreed.demandId, productDraft({ extra }));
  if (!gen.ok) return { ok: false, step: 'generate', error: gen.error, demandId: agreed.demandId };
  const productId = gen.data.product.productId;
  const rev = await productApi.reviewDemandProduct(productId, { action: 'pass', manual: { standardApplicable: true, certMatchesProduct: true } });
  if (!rev.ok) return { ok: false, step: 'review', error: rev.error, productId };
  const stored = JSON.parse(localStorage.getItem('sxg:products')).find((p) => p.id === productId) || null;
  return { ok: true, productId, gen, rev, stored, demandId: agreed.demandId };
}

/* ============================================================ A. 路由与静态结构 ============================================================ */
section('A. 路由 / 静态结构 / 演示边界');
const constantsSrc = readSrc('src/js/core/constants.js');
const mainSrc = readSrc('src/js/main.js');
const cartSrc = readSrc('src/js/pages/cart.js');
const paySrc = readSrc('src/js/pages/payment.js');
const payApiSrc = readSrc('src/js/api/payment-api.js');
const ordersSrc = readSrc('src/js/pages/orders.js');
const identitySrc = readSrc('src/js/api/identity-api.js');
const identityPanelSrc = readSrc('src/js/components/identity-panel.js');
const payCss = readSrc('src/styles/pages-payment.css');
const indexSrc = readSrc('index.html');
const panelSrc = readSrc('src/js/components/demand-product-panel.js');
const demandDetailSrc = readSrc('src/js/pages/demand-detail.js');
const adminSrc = readSrc('src/js/pages/products-admin.js');
const adminApiSrc = readSrc('src/js/api/product-admin-api.js');
const planPageSrc = readSrc('src/js/features/plan-listing-page.js');
const planApiSrc = readSrc('src/js/api/plan-listing-api.js');
const planProductSrc = readSrc('src/js/features/plan-listing-product.js');
const uploadSrc = readSrc('src/js/components/listing-image-upload.js');
const mediaSrc = readSrc('src/js/core/listing-media.js');
const mockSrc = readSrc('src/js/api/mock-api.js');
const detailSrc = readSrc('src/js/pages/product-detail.js');

const { ROUTE_TABLE, ROUTE_NAMES, PAYMENT_NOTICE } = await import('../src/js/core/constants.js');
const payRoute = ROUTE_TABLE.find((r) => r.name === 'payment');
check('A1 路由表含 payment 路由 /pay/:draft', Boolean(payRoute && payRoute.path === '/pay/:draft' && payRoute.pageId === 'page-payment' && payRoute.file === 'payment.js'));
check('A2 payment 路由需登录且非仅访客页', Boolean(payRoute && payRoute.requiresAuth === true && payRoute.guestOnly === false));
check('A3 ROUTE_NAMES.payment 已登记', ROUTE_NAMES.payment === 'payment');
check('A4 main.js PAGE_LOADERS 登记 payment 动态加载', mainSrc.includes("payment: () => import('./pages/payment.js')"));
check('A5 新页面文件存在', fs.existsSync(path.join(ROOT, 'src/js/pages/payment.js')) && fs.existsSync(path.join(ROOT, 'src/js/core/payment.js')) && fs.existsSync(path.join(ROOT, 'src/js/api/payment-api.js')) && fs.existsSync(path.join(ROOT, 'src/js/core/corporate-account.js')) && fs.existsSync(path.join(ROOT, 'src/js/core/listing-media.js')) && fs.existsSync(path.join(ROOT, 'src/js/components/listing-image-upload.js')));
check('A6 index.html 在 responsive 前引入 pages-payment.css', indexSrc.indexOf('pages-payment.css') > 0 && indexSrc.indexOf('pages-payment.css') < indexSrc.indexOf('responsive.css'));
check('A7 保留 pages-home.css / pages-cadence.css / pages-fulfillment.css 引用', indexSrc.includes('pages-home.css') && indexSrc.includes('pages-cadence.css') && indexSrc.includes('pages-fulfillment.css'));
check('A8 样式包含支付/银行/上传/含税关键选择器', ['.payment-page', '.pay-option', '.bank-group', '.bank-missing', '.listing-images', '.listing-thumb', '.tax-toggle', '.corporate-account-card', '.order-card__payment'].every((s) => payCss.includes(s)));
check('A9 购物车结算只创建支付草稿并跳转支付页（不再直接 createOrder）', cartSrc.includes('paymentApi.createDraft(') && cartSrc.includes("navigate('#/pay/' + encodeURIComponent(draftResult.draft.id))") && !cartSrc.includes('api.createOrder('));
check('A10 购物车保留原校验：收货人/手机号/地址 + 保存清单 + 优惠/库存依赖', cartSrc.includes('validateReceiverName(getFieldValue(nameField))') && cartSrc.includes('validateReceiverPhone(getFieldValue(phoneField))') && cartSrc.includes('validateReceiverAddress(getFieldValue(addressField))') && cartSrc.includes("'save-template'"));
check('A11 结算提示已更新为「提交后进入支付方式选择」', PAYMENT_NOTICE.includes('支付方式选择') && !PAYMENT_NOTICE.includes('提交后将直接生成订单'));
check('A12 支付草稿只写 sessionStorage（不落 localStorage）', payApiSrc.includes("from './storage.js'") && payApiSrc.includes('session.set(') && !payApiSrc.includes('local.set(') && !payApiSrc.includes('localStorage.'));
check('A13 支付页四种方式与确认文案齐全', ['微信支付', '数字人民币', '云闪付', '银行卡转账', '模拟支付成功并提交订单', '我已完成转账（演示）'].every((t) => paySrc.includes(t)));
check('A14 支付页明确演示：未接入真实商户/不真实扣款/不拉起 App', paySrc.includes('未接入真实商户或支付机构') && paySrc.includes('不会真实扣款') && paySrc.includes('不会拉起真实 App'));
check('A15 支付页未调用任何真实支付 SDK/外跳', !/WeixinJSBridge|wx\.chooseWXPay|AlipayJSBridge|unionpay\.|upacp|https?:\/\/.*(weixin|alipay|95516)/i.test(paySrc + payApiSrc));
check('A16 支付页含未填写对公账户的精确提示文案', paySrc.includes('该商家尚未填写对公账户，请选择其他方式或联系商家'));
check('A17 支付页含银行转账演示声明与复制账号按钮', paySrc.includes('演示：不验证真实银行到账，仅记录选择与确认') && paySrc.includes("'data-action': 'copy-account'") && paySrc.includes('复制账号'));
check('A18 支付页含取消/过期/已确认态且不重复建单', paySrc.includes("paymentApi.discardDraft(draft.id)") && paySrc.includes('paymentApi.markConfirmed(draft.id, order.id') && paySrc.includes("if (info.status === 'confirmed')"));
check('A19 订单页接入支付标签 + 演示标识 + 明细支付方式', ordersSrc.includes('paymentViewOf(order)') && ordersSrc.includes("'data-role': 'order-payment'") && ordersSrc.includes("'data-role': 'order-payment-detail'") && ordersSrc.includes('演示支付'));
check('A20 企业资料页含对公账户卡片与保存/清空动作', identityPanelSrc.includes('corporate-account-card') && identityPanelSrc.includes("'data-action': 'save-corporate-account'") && identityPanelSrc.includes("'data-action': 'clear-corporate-account'") && identityPanelSrc.includes('对公银行账户（演示）'));
check('A21 企业发布商品表单含税紧邻售价 + 共用图片组件', panelSrc.includes('price-tax-row') && panelSrc.includes("'data-field': 'p-tax'") && panelSrc.includes('listingImageUpload.render') && panelSrc.includes('含税仅为商家声明与展示'));
check('A22 需求详情页挂载/销毁图片上传控制器并读取含税+图片', demandDetailSrc.includes('listingImageUpload.mount(uploadHost') && demandDetailSrc.includes('productUpload.dispose()') && demandDetailSrc.includes("taxIncluded: Boolean(taxNode && taxNode.checked)") && demandDetailSrc.includes('images: uploadCtrl'));
check('A23 商品管理页含含税保存/上传/列表缩略', adminSrc.includes("'data-action': 'save-admin-media'") && adminSrc.includes("'data-role': 'admin-tax-included'") && adminSrc.includes("data-upload=\"admin\"") && adminSrc.includes('admin-product-row') && adminSrc.includes('saveProductListingMedia'));
check('A24 产品计划上架页含税+图片+列表缩略', planPageSrc.includes("'data-field': 'pl-tax'") && planPageSrc.includes("listingImageUpload.render({ name: 'plan' })") && planPageSrc.includes("'data-role': 'pl-card-images'") && planPageSrc.includes("'data-role': 'pl-tax-tag'"));
check('A25 计划上架详情页展示图片与含税声明', planProductSrc.includes("'data-role': 'pl-detail-images'") && planProductSrc.includes("'data-role': 'pl-detail-tax'"));
check('A26 商详回填含税声明标签', detailSrc.includes("'data-role': 'price-tax'") && detailSrc.includes('含税未标注'));
check('A27 mock-api 仅 createOrder/updateProductProfile 接入支付与展示字段（不触碰种子）', mockSrc.includes('LEGACY_PAYMENT, PAYMENT_STATUS, cartSignatureOf, paymentMethodOf') && mockSrc.includes('paymentStatus,') && mockSrc.includes("...(typeof patch.taxIncluded === 'boolean' ? { taxIncluded: patch.taxIncluded } : {})"));
check('A28 图片压缩错误文案按 maxBytes 动态（闲置仍 150KB / 企业 500KB）', readSrc('src/js/core/image-compress.js').includes("（上限 ' + formatBytes(maxBytes) + '）"));
check('A29 上传组件限制 6 张 / 500KB / JPG·PNG·WEBP', mediaSrc.includes('MAX_IMAGES: 6') && mediaSrc.includes('MAX_IMAGE_BYTES: 500 * 1024') && mediaSrc.includes("ACCEPT_TYPES: ['image/jpeg', 'image/png', 'image/webp']") && uploadSrc.includes('accept: L.ACCEPT_ATTR'));
check('A30 上传组件只走本地压缩与 dataURL（无上传网络请求）', uploadSrc.includes('compressImageFile') && !/fetch\(|XMLHttpRequest|FormData|axios/.test(uploadSrc + mediaSrc));

/* ============================================================ B. 支付纯逻辑 ============================================================ */
section('B. 支付纯逻辑');
check('B1 四种支付方式 key/顺序固定', paymentCore.PAYMENT_METHODS.map((m) => m.key).join(',') === 'wechat,digital-rmb,unionpay,bank-transfer');
check('B2 标签映射正确', paymentCore.PAYMENT_METHOD_LABELS.wechat === '微信支付' && paymentCore.PAYMENT_METHOD_LABELS['digital-rmb'] === '数字人民币' && paymentCore.PAYMENT_METHOD_LABELS.unionpay === '云闪付' && paymentCore.PAYMENT_METHOD_LABELS['bank-transfer'] === '银行卡转账');
check('B3 前三种确认按钮为「模拟支付成功并提交订单」', paymentCore.PAYMENT_METHODS.slice(0, 3).every((m) => m.confirmText === '模拟支付成功并提交订单'));
check('B4 银行卡转账确认按钮为「我已完成转账（演示）」', paymentCore.paymentMethodOf('bank-transfer').confirmText === '我已完成转账（演示）');
check('B5 三种线上方式 demoNotice 均声明未接入/不真实扣款', paymentCore.PAYMENT_METHODS.slice(0, 3).every((m) => m.demoNotice.includes('演示环境') && m.demoNotice.includes('不会真实扣款')));
check('B6 银行卡转账 demoNotice 声明不验证到账', paymentCore.paymentMethodOf('bank-transfer').demoNotice.includes('不验证真实银行到账'));
check('B7 normalizePaymentMethod 仅接受四种方式', paymentCore.normalizePaymentMethod('wechat') === 'wechat' && paymentCore.normalizePaymentMethod(' bank-transfer ') === 'bank-transfer' && paymentCore.normalizePaymentMethod('alipay') === '' && paymentCore.normalizePaymentMethod('demo-legacy') === '' && paymentCore.normalizePaymentMethod('') === '');
const pvWechat = paymentCore.paymentViewOf({ paymentMethod: 'wechat', paymentMethodLabel: '微信支付', paymentStatus: 'demo-confirmed' });
check('B8 微信订单展示视图：标签+演示+已确认', pvWechat && pvWechat.label === '微信支付' && pvWechat.demo === true && pvWechat.confirmed === true && pvWechat.statusText.includes('未真实扣款'));
const pvBank = paymentCore.paymentViewOf({ paymentMethod: 'bank-transfer', paymentMethodLabel: '银行卡转账', paymentStatus: 'demo-confirmed' });
check('B9 银行转账展示视图提示未验证到账', pvBank && pvBank.label === '银行卡转账' && pvBank.statusText.includes('未验证真实银行到账'));
const pvLegacy = paymentCore.paymentViewOf({ paymentMethod: 'demo-legacy', paymentMethodLabel: '演示支付（旧版下单）', paymentStatus: 'demo-legacy' });
check('B10 旧版下单展示「演示支付（旧版下单）」', pvLegacy && pvLegacy.key === 'demo-legacy' && pvLegacy.label.includes('演示支付') && pvLegacy.demo === true && pvLegacy.confirmed === false);
check('B11 缺字段历史订单/计划订单返回 null（不误称已选方式）', paymentCore.paymentViewOf({ id: 'X', paidAt: 1 }) === null && paymentCore.paymentViewOf({ paymentMethod: 'unknown' }) === null && paymentCore.paymentViewOf(null) === null);
check('B12 种子平台商品按店铺归属', paymentCore.sellerOfLine({ shopId: 'shop-fresh', shopName: '周末鲜生' }, { id: 'p-1001', shopId: 'shop-fresh' }).key === 'shop:shop-fresh');
check('B13 带 sellerId 的企业商品按企业归属（优先于店铺）', paymentCore.sellerOfLine({ shopId: 'shop-market' }, { id: 'p-x', sellerId: 'u-13700137000', sellerName: '某企业', shopId: 'shop-market' }).key === 'enterprise:u-13700137000');
check('B14 cartSignatureOf 与行顺序无关 / 数量或单价变化会改变', paymentCore.cartSignatureOf([{ lineId: 'a', specId: 's', qty: 1, priceCents: 100 }, { lineId: 'b', specId: 's', qty: 2, priceCents: 200 }]) === paymentCore.cartSignatureOf([{ lineId: 'b', specId: 's', qty: 2, priceCents: 200 }, { lineId: 'a', specId: 's', qty: 1, priceCents: 100 }]) && paymentCore.cartSignatureOf([{ lineId: 'a', specId: 's', qty: 2, priceCents: 100 }]) !== paymentCore.cartSignatureOf([{ lineId: 'a', specId: 's', qty: 1, priceCents: 100 }]));
const draftPure = paymentCore.buildPaymentDraft({ id: 'pdtest', userId: BUYER.id, receiver: receiverOf(BUYER), lines: [{ lineId: 'L1', productId: 'p-1001', specId: 's1', title: '车厘子', emoji: '🍒', specLabel: '3J', priceCents: 9900, originPriceCents: 12900, qty: 2, shopId: 'shop-fresh', shopName: '周末鲜生' }], totals: { itemCount: 2, goodsCents: 19800, discountCents: 6000, payableCents: 19800 }, products: new Map([['p-1001', { id: 'p-1001', shopId: 'shop-fresh', shopName: '周末鲜生' }]]), now: 1000000 });
check('B15 buildPaymentDraft 快照行/卖家/总额/过期时间', draftPure.lines.length === 1 && draftPure.lines[0].seller.key === 'shop:shop-fresh' && draftPure.totals.payableCents === 19800 && draftPure.totals.discountCents === 6000 && draftPure.expiresAt === 1000000 + paymentCore.PAYMENT_DRAFT_TTL_MS && draftPure.receiver.name === receiverOf(BUYER).name);
check('B16 草稿行不含 selected 运行时勾选字段（纯快照）', !('selected' in draftPure.lines[0]) && draftPure.status === 'pending');
check('B17 draftStatusOf：ready / expired / confirmed / missing', paymentCore.draftStatusOf(draftPure, BUYER.id, draftPure.createdAt + 1000) === 'ready' && paymentCore.draftStatusOf(draftPure, BUYER.id, draftPure.expiresAt + 1) === 'expired' && paymentCore.draftStatusOf({ ...draftPure, status: 'confirmed', orderId: 'SO1' }, BUYER.id, draftPure.expiresAt + 1) === 'confirmed' && paymentCore.draftStatusOf(draftPure, 'other-user', draftPure.createdAt + 1000) === 'missing' && paymentCore.draftStatusOf(null, BUYER.id, 1) === 'missing');
const groupedPure = paymentCore.groupLinesBySeller([
  { lineId: 'a', priceCents: 1000, qty: 2, seller: { key: 'shop:shop-fresh', kind: 'shop', id: 'shop-fresh', name: '周末鲜生' } },
  { lineId: 'b', priceCents: 500, qty: 3, seller: { key: 'shop:shop-market', kind: 'shop', id: 'shop-market', name: '囤货超市' } },
  { lineId: 'c', priceCents: 900, qty: 1, seller: { key: 'shop:shop-fresh', kind: 'shop', id: 'shop-fresh', name: '周末鲜生' } },
], null);
check('B18 多卖家分组按 sellerKey 聚合金额/件数', groupedPure.length === 2 && groupedPure[0].sellerKey === 'shop:shop-fresh' && groupedPure[0].subtotalCents === 2900 && groupedPure[0].itemCount === 3 && groupedPure[1].subtotalCents === 1500 && groupedPure[1].itemCount === 3);

/* ============================================================ C. 草稿生命周期 / 幂等 / 不建单 ============================================================ */
section('C. 支付草稿与幂等（不提前建单/扣库存）');
await freshEnv();
await api.addToCart({ productId: 'p-1010', qty: 2 });
await api.addToCart({ productId: 'p-1013', qty: 1 });
const before = await ordersOf();
const remainingBefore = await remainingOf('p-1013');
let totals = await cartTotalsOf();
const draftC = paymentApi.createDraft({ userId: BUYER.id, receiver: receiverOf(BUYER), lines: totals.selectedLines, totals, products: await productsMapOf() });
check('C1 createDraft 成功并返回 id/clientToken', draftC.ok && /^pd[a-z0-9]+$/.test(draftC.draft.id) && draftC.draft.clientToken.startsWith('pay-'));
check('C2 草稿写入 sessionStorage 命名空间，不写 localStorage 订单', Boolean(session.get('sxg:payment-draft:' + draftC.draft.id)) && ordersOf && (await ordersOf()).length === before.length);
check('C3 建草稿后订单数不变（未提前建单）', (await ordersOf()).length === before.length);
check('C4 建草稿后商品可售库存不变（未提前扣库存）', (await remainingOf('p-1013')) === remainingBefore);
check('C5 建草稿后购物车仍保留全部选中行', (await cartTotalsOf()).selectedLines.length === 2 && (await cartTotalsOf()).hasSelection === true);
check('C6 inspectDraft：当前用户 ready / 他人 missing', paymentApi.inspectDraft(draftC.draft.id, BUYER.id).status === 'ready' && paymentApi.inspectDraft(draftC.draft.id, 'u-someone-else').status === 'missing');
check('C7 草稿行带卖家快照（洁净生活馆/数码运动旗舰店）', draftC.draft.lines.map((l) => l.seller.key).sort().join(',') === 'shop:shop-clean,shop:shop-digital');
// 取消：discardDraft 不建单、不动购物车/库存
paymentApi.discardDraft(draftC.draft.id);
check('C8 取消支付丢弃草稿：草稿不可再读、不建单、不扣库存', paymentApi.readDraft(draftC.draft.id) === null && (await ordersOf()).length === before.length && (await remainingOf('p-1013')) === remainingBefore && (await cartTotalsOf()).hasSelection === true);
check('C9 已丢弃草稿 inspectDraft → missing', paymentApi.inspectDraft(draftC.draft.id, BUYER.id).status === 'missing');
// 草稿过期
const expSoon = paymentApi.createDraft({ userId: BUYER.id, receiver: receiverOf(BUYER), lines: totals.selectedLines, totals, products: await productsMapOf(), now: Date.now() - paymentCore.PAYMENT_DRAFT_TTL_MS - 1000 });
check('C10 超过有效期的草稿 inspectDraft → expired', expSoon.ok && paymentApi.inspectDraft(expSoon.draft.id, BUYER.id).status === 'expired');
check('C11 过期草稿不会建单', (await ordersOf()).length === before.length);
paymentApi.discardDraft(expSoon.draft.id);
// 非法/缺失入参
check('C12 createDraft 无用户/无行/未勾选行 → 失败', paymentApi.createDraft({ userId: '', receiver: {}, lines: totals.selectedLines, totals }).ok === false && paymentApi.createDraft({ userId: BUYER.id, receiver: {}, lines: [], totals }).ok === false);
check('C13 空草稿/伪造 draft id 读取为 null', paymentApi.readDraft('pd-not-exist') === null && paymentApi.readDraft('') === null);
// 购物车变化 → 签名不一致拒绝
const draftC2 = paymentApi.createDraft({ userId: BUYER.id, receiver: receiverOf(BUYER), lines: totals.selectedLines, totals, products: await productsMapOf() });
await api.addToCart({ productId: 'p-1007', qty: 1 });
const conflict = await api.createOrder({ receiver: receiverOf(BUYER), paymentMethod: 'wechat', clientToken: draftC2.draft.clientToken, expectedLineSignature: draftC2.draft.signature });
check('C14 草稿后购物车被修改 → createOrder 拒绝（STATE_CONFLICT）且不建单', conflict.ok === false && conflict.error.code === 'STATE_CONFLICT' && (await ordersOf()).length === before.length);
// 还原购物车：移除新增行（避免影响后续）
const cartNow = await api.getCart();
const extraLine = cartNow.data.lines.find((l) => l.productId === 'p-1007');
// 取消勾选新增行（保留在购物车但不参与结算）→ 结算后应只剩这一行未选中
if (extraLine) await api.updateCartLine({ lineId: extraLine.lineId, selected: false });
// 非法支付方式
const badMethod = await api.createOrder({ receiver: receiverOf(BUYER), paymentMethod: 'alipay', clientToken: draftC2.draft.clientToken });
check('C15 非法支付方式被拒绝（INVALID_PARAMS）且不建单', badMethod.ok === false && badMethod.error.code === 'INVALID_PARAMS' && badMethod.error.field === 'paymentMethod' && (await ordersOf()).length === before.length);
check('C16 拒绝后草稿仍为 ready（可改选其他方式重试）', paymentApi.inspectDraft(draftC2.draft.id, BUYER.id).status === 'ready');
// 并发重复提交：Promise.all 两次同 clientToken 只建一单
const [dupA, dupB] = await Promise.all([
  api.createOrder({ receiver: receiverOf(BUYER), paymentMethod: 'unionpay', clientToken: draftC2.draft.clientToken, expectedLineSignature: draftC2.draft.signature }),
  api.createOrder({ receiver: receiverOf(BUYER), paymentMethod: 'unionpay', clientToken: draftC2.draft.clientToken, expectedLineSignature: draftC2.draft.signature }),
]);
const afterDup = await ordersOf();
check('C17 并发双击同 clientToken：两次均成功返回同一订单', dupA.ok && dupB.ok && dupA.data.order.id === dupB.data.order.id);
check('C18 并发双击仅新增 1 笔订单', afterDup.length === before.length + 1);
check('C19 幂等重放标记 idempotent=true 且不重复扣库存', (dupA.data.idempotent === true || dupB.data.idempotent === true) && (await remainingOf('p-1013')) === remainingBefore - 1);
const orderDup = afterDup.find((o) => o.id === dupA.data.order.id);
check('C20 幂等订单字段正确：unionpay / 云闪付 / demo-confirmed / clientToken', orderDup.paymentMethod === 'unionpay' && orderDup.paymentMethodLabel === '云闪付' && orderDup.paymentStatus === 'demo-confirmed' && orderDup.paymentDemo === true && orderDup.clientToken === draftC2.draft.clientToken);
check('C21 成功后仅清空已结算行（剩余 p-1007 未选行）', dupA.data.lines.length === 1 && dupA.data.lines[0].productId === 'p-1007' && dupA.data.totals.hasSelection === false);
// 已确认草稿：刷新/再次进入不能重复建单
const marked = paymentApi.markConfirmed(draftC2.draft.id, orderDup.id, Date.now());
check('C22 markConfirmed 后草稿状态 confirmed + orderId', marked && marked.status === 'confirmed' && marked.orderId === orderDup.id);
check('C23 已确认草稿 inspectDraft → confirmed（页面显示成功态、不再调用 createOrder）', paymentApi.inspectDraft(draftC2.draft.id, BUYER.id).status === 'confirmed');
const replayAfterConfirm = await api.createOrder({ receiver: receiverOf(BUYER), paymentMethod: 'unionpay', clientToken: draftC2.draft.clientToken });
check('C24 已确认草稿即使被重放 createOrder 也只返回原订单（订单数不变）', replayAfterConfirm.ok && replayAfterConfirm.data.idempotent === true && replayAfterConfirm.data.order.id === orderDup.id && (await ordersOf()).length === before.length + 1);
// 旧调用兼容
await api.addToCart({ productId: 'p-1004', qty: 1 });
const legacyOrder = await api.createOrder({ receiver: receiverOf(BUYER) });
check('C25 旧 createOrder 不带支付方式 → demo-legacy 兼容默认值', legacyOrder.ok && legacyOrder.data.order.paymentMethod === 'demo-legacy' && legacyOrder.data.order.paymentMethodLabel === '演示支付（旧版下单）' && legacyOrder.data.order.paymentStatus === 'demo-legacy');
check('C26 旧订单展示视图仍带演示标识且不称真实支付', paymentCore.paymentViewOf(legacyOrder.data.order).demo === true && paymentCore.paymentViewOf(legacyOrder.data.order).label.includes('演示支付'));

/* ============================================================ D. 四种方式逐一下单 ============================================================ */
section('D. 四种支付方式逐一下单（仅 1 单）');
for (const method of paymentCore.PAYMENT_METHODS) {
  await freshEnv();
  await api.addToCart({ productId: 'p-1010', qty: 1 });
  await api.addToCart({ productId: 'p-1013', qty: 2 });
  const seedOrders = await ordersOf();
  const seedStock = await remainingOf('p-1013');
  totals = await cartTotalsOf();
  const d = paymentApi.createDraft({ userId: BUYER.id, receiver: receiverOf(BUYER), lines: totals.selectedLines, totals, products: await productsMapOf() });
  check('D-' + method.key + ' 草稿阶段不建单不扣库存', d.ok && (await ordersOf()).length === seedOrders.length && (await remainingOf('p-1013')) === seedStock);
  const res = await api.createOrder({ receiver: d.draft.receiver, paymentMethod: method.key, clientToken: d.draft.clientToken, expectedLineSignature: d.draft.signature });
  check('D-' + method.key + ' 确认后建单成功', res.ok, res.error && res.error.message);
  const list = await ordersOf();
  check('D-' + method.key + ' 仅新增 1 单', list.length === seedOrders.length + 1);
  const o = res.ok ? res.data.order : {};
  check('D-' + method.key + ' 记录 paymentMethod/label/status=demo-confirmed', o.paymentMethod === method.key && o.paymentMethodLabel === method.label && o.paymentStatus === 'demo-confirmed' && o.paymentDemo === true, JSON.stringify({ m: o.paymentMethod, l: o.paymentMethodLabel, s: o.paymentStatus }));
  check('D-' + method.key + ' 视图标签/演示标识/状态文案', (() => { const v = paymentCore.paymentViewOf(o); return v && v.label === method.label && v.demo === true && v.confirmed === true && (method.key === 'bank-transfer' ? v.statusText.includes('未验证真实银行到账') : v.statusText.includes('未真实扣款')); })());
  check('D-' + method.key + ' 可售库存仅扣一次（2 件）且购物车已清空结算行', (await remainingOf('p-1013')) === seedStock - 2 && (await api.getCart()).data.lines.length === 0);
  check('D-' + method.key + ' 订单金额=应付合计（不改变金额/不加税）', o.totalCents === totals.payableCents && o.itemsCount === 3);
}

/* ============================================================ E. 多卖家分组与账户解析 ============================================================ */
section('E. 多卖家分组 / 对公账户解析（种子演示账户 vs 真实企业）');
await freshEnv();
await api.addToCart({ productId: 'p-1001', qty: 1 }); // shop-fresh
await api.addToCart({ productId: 'p-1004', qty: 2 }); // shop-market
await api.addToCart({ productId: 'p-1013', qty: 1 }); // shop-digital
totals = await cartTotalsOf();
const multiDraft = paymentApi.createDraft({ userId: BUYER.id, receiver: receiverOf(BUYER), lines: totals.selectedLines, totals, products: await productsMapOf() });
const groups = paymentCore.groupLinesBySeller(multiDraft.draft.lines, null);
check('E1 三店铺订单分组为 3 个卖家', groups.length === 3 && groups.map((g) => g.sellerKey).sort().join(',') === 'shop:shop-digital,shop:shop-fresh,shop:shop-market');
const gFresh = groups.find((g) => g.sellerKey === 'shop:shop-fresh');
const gMarket = groups.find((g) => g.sellerKey === 'shop:shop-market');
const gDigital = groups.find((g) => g.sellerKey === 'shop:shop-digital');
check('E2 分组金额按订单行归属计算', gFresh.subtotalCents === 9900 * 1 || gFresh.subtotalCents === multiDraft.draft.lines.find((l) => l.seller.key === 'shop:shop-fresh').priceCents);
check('E3 shop-market 组含 2 件且小计=单价×2', gMarket.itemCount === 2 && gMarket.subtotalCents === gMarket.lines[0].priceCents * 2);
check('E4 各组小计之和=订单应付合计', groups.reduce((s, g) => s + g.subtotalCents, 0) === multiDraft.draft.totals.payableCents);
const aFresh = identityApi.getSellerCheckout('shop:shop-fresh').data;
const aMarket = identityApi.getSellerCheckout('shop:shop-market').data;
const aDigital = identityApi.getSellerCheckout('shop:shop-digital').data;
check('E5 种子店铺演示账户均标注 demo 且不缺失', aFresh.demo === true && aMarket.demo === true && aDigital.demo === true && aFresh.missing === false && aMarket.missing === false && aDigital.missing === false);
check('E6 三个店铺账户账号互不相同（不串店）', aFresh.account.accountNo !== aMarket.account.accountNo && aMarket.account.accountNo !== aDigital.account.accountNo && aFresh.account.accountNo !== aDigital.account.accountNo);
check('E7 演示账户为明显无效的 16 位 0000… 演示号 + 非真实银行名', /^0{15}\d$/.test(aFresh.account.accountNo) && aFresh.account.bankName.includes('演示') && aFresh.account.bankName.includes('非真实') && aFresh.account.formattedAccountNo.includes(' '));
check('E8 演示账户四字段齐全（开户名/开户行/支行/对公账号）', ['accountName', 'bankName', 'branchName', 'accountNo', 'formattedAccountNo'].every((k) => typeof aFresh.account[k] === 'string' && aFresh.account[k].length > 0));
check('E9 未知店铺/非法 sellerKey 不返回任何账户', identityApi.getSellerCheckout('shop:shop-unknown').data.account === null && identityApi.getSellerCheckout('shop:shop-unknown').data.missing === true && identityApi.getSellerCheckout('enterprise:').data.account === null && identityApi.getSellerCheckout('bogus').ok === false);
// 真实企业未填写
const unfilled = identityApi.getSellerCheckout('enterprise:' + FACTORY.id).data;
check('E10 真实企业（工厂）未填写 → missing=true 且 account=null（不套用演示/他人账户）', unfilled.missing === true && unfilled.account === null && unfilled.demo === false);
check('E11 真实企业未填写不展示任何账号（sellerName 仅企业名）', !JSON.stringify(unfilled).includes('0000 0000 0000') && unfilled.sellerName.length > 0);

/* ============================================================ F. 对公账户校验 / 保存 / 编辑 / 清空 / 隔离 ============================================================ */
section('F. 对公账户校验、保存、编辑、清空与隔离');
const validInput = { accountName: '老周生产示范企业', bankName: '示例银行上海分行', branchName: '张江支行', accountNo: '1234-5678 9012 3456' };
const va = accountCore.validateCorporateAccount(validInput);
check('F1 合法输入通过并去除账号空格/横线', va.ok === true && va.account.accountNo === '1234567890123456' && va.account.branchName === '张江支行');
check('F2 formatAccountNo 每 4 位分组', accountCore.formatAccountNo('1234567890123456') === '1234 5678 9012 3456' && accountCore.formatAccountNo('') === '');
check('F3 户名 <2 字拒绝', accountCore.validateCorporateAccount({ ...validInput, accountName: '甲' }).ok === false && accountCore.validateCorporateAccount({ ...validInput, accountName: '甲' }).field === 'accountName');
check('F4 开户行 <2 字拒绝', accountCore.validateCorporateAccount({ ...validInput, bankName: '银' }).ok === false && accountCore.validateCorporateAccount({ ...validInput, bankName: '银' }).field === 'bankName');
check('F5 支行 <2 字拒绝', accountCore.validateCorporateAccount({ ...validInput, branchName: '支' }).ok === false && accountCore.validateCorporateAccount({ ...validInput, branchName: '支' }).field === 'branchName');
check('F6 账号 7 位/33 位/含字母/全角数字混字母均拒绝', ['1234567', '1'.repeat(33), '1234abcd9012', '12３４56789012', ''].every((no) => accountCore.validateCorporateAccount({ ...validInput, accountNo: no }).ok === false && accountCore.validateCorporateAccount({ ...validInput, accountNo: no }).field === 'accountNo'));
check('F7 账号 8 位与 32 位边界通过', accountCore.validateCorporateAccount({ ...validInput, accountNo: '12345678' }).ok === true && accountCore.validateCorporateAccount({ ...validInput, accountNo: '1'.repeat(32) }).ok === true);
check('F8 输入仅空白/缺字段全部拒绝并返回首错字段', accountCore.validateCorporateAccount({}).ok === false && accountCore.validateCorporateAccount({}).field === 'accountName' && Object.keys(accountCore.validateCorporateAccount({}).errors).length === 4);
check('F9 户名 60 字边界通过、61 字拒绝', accountCore.validateCorporateAccount({ ...validInput, accountName: '企'.repeat(60) }).ok === true && accountCore.validateCorporateAccount({ ...validInput, accountName: '企'.repeat(61) }).ok === false);
// 权限：未认证个人不能保存
await freshEnv(BUYER.phone);
const noCert = identityApi.saveCorporateAccount(validInput);
check('F10 未认证个人账号保存对公账户被拒绝', noCert.ok === false && noCert.error.code === 'IDENTITY_ENTERPRISE_NOT_CERTIFIED');
const ownBefore = identityApi.getCorporateAccount();
check('F11 未认证账号读取：certified=false / account=null / canEdit=false', ownBefore.ok && ownBefore.data.certified === false && ownBefore.data.account === null && ownBefore.data.canEdit === false);
// 工厂账号：预认证（legacy），先保存/校验失败/成功
await login(FACTORY.phone);
const factoryBefore = identityApi.getCorporateAccount();
check('F12 生产经理（预认证企业）可编辑且初始未填写', factoryBefore.ok && factoryBefore.data.certified === true && factoryBefore.data.canEdit === true && factoryBefore.data.account === null);
const badSave = identityApi.saveCorporateAccount({ ...validInput, accountNo: '12-34' });
check('F13 非法账号保存被拒绝且返回字段错误', badSave.ok === false && badSave.error.code === 'CORPORATE_ACCOUNT_INVALID' && badSave.error.field === 'accountNo' && Boolean(badSave.error.errors && badSave.error.errors.accountNo));
check('F14 保存失败不产生账户', identityApi.getCorporateAccount().data.account === null && identityApi.getSellerCheckout('enterprise:' + FACTORY.id).data.missing === true);
const saved = identityApi.saveCorporateAccount(validInput);
check('F15 保存成功：账号规范化 + demo=false + formattedAccountNo', saved.ok && saved.data.account.accountNo === '1234567890123456' && saved.data.account.formattedAccountNo === '1234 5678 9012 3456' && saved.data.account.demo === false && saved.data.account.updatedAt > 0);
const own = identityApi.getCorporateAccount();
check('F16 保存后本人读取回显四字段', own.ok && own.data.account.accountName === '老周生产示范企业' && own.data.account.bankName === '示例银行上海分行' && own.data.account.branchName === '张江支行' && own.data.account.accountNo === '1234567890123456');
const sellerFilled = identityApi.getSellerCheckout('enterprise:' + FACTORY.id).data;
check('F17 支付页按卖家读取：已填写 → demo=false / missing=false / 账号一致', sellerFilled.missing === false && sellerFilled.demo === false && sellerFilled.account.accountNo === '1234567890123456' && sellerFilled.sellerName.includes('老周'));
// 编辑
const edited = identityApi.saveCorporateAccount({ accountName: '老周生产示范企业（新户名）', bankName: '示例银行浦东分行', branchName: '陆家嘴支行', accountNo: '9876 5432 1098 7654' });
check('F18 编辑保存覆盖原账户（同一账号仅一条）', edited.ok && identityApi.getSellerCheckout('enterprise:' + FACTORY.id).data.account.accountNo === '9876543210987654' && identityApi.getSellerCheckout('enterprise:' + FACTORY.id).data.account.branchName === '陆家嘴支行');
check('F19 编辑后读取账号不含空格/横线（规范化存储）', identityApi.getCorporateAccount().data.account.accountNo === '9876543210987654');
// 隔离：另一个企业账号（买家完成企业认证后保存自己的账户）互不覆盖、互不可读
await login(BUYER.phone);
const certBuyer = identityApi.submitEnterpriseCertification({ enterpriseName: '苏州采购示例有限公司', creditCode: '91320500W2TEST001X', licenseNote: '营业执照说明（演示）', contactName: '林小满', contactPhone: '13800138000', invoiceType: '增值税专用发票', taxRate: '13%' });
check('F20 买家账号完成企业认证（演示）成功', certBuyer.ok === true && Boolean(certBuyer.data && certBuyer.data.certified === true), JSON.stringify(certBuyer.error || { ok: certBuyer.ok }));
const buyerAccount = { accountName: '苏州采购示例有限公司', bankName: '另一示例银行', branchName: '园区支行', accountNo: '5555 6666 7777 8888' };
const buyerSave = identityApi.saveCorporateAccount(buyerAccount);
check('F21 第二家企业保存自己的对公账户成功', buyerSave.ok && identityApi.getCorporateAccount().data.account.accountNo === '5555666677778888');
check('F22 第二家企业读取到的只是自己的账户（不含工厂账户）', identityApi.getSellerCheckout('enterprise:' + BUYER.id).data.account.accountNo === '5555666677778888' && identityApi.getSellerCheckout('enterprise:' + FACTORY.id).data.account.accountNo === '9876543210987654');
check('F23 工厂账户未被第二家企业覆盖', (() => { const map = JSON.parse(localStorage.getItem('sxg:corporate-accounts')); return map['enterprise:' + FACTORY.id].accountNo === '9876543210987654' && map['enterprise:' + BUYER.id].accountNo === '5555666677778888'; })());
// 不泄露：公开企业列表 / 身份接口 / getIdentity 不含账户
const profiles = identityApi.listEnterpriseProfiles();
check('F24 listEnterpriseProfiles 不回显任何对公账户字段', Array.isArray(profiles) && profiles.length >= 2 && profiles.every((p) => !('corporateAccount' in p) && !('accountNo' in p) && !JSON.stringify(p).includes('9876543210987654') && !JSON.stringify(p).includes('5555666677778888')));
check('F25 getIdentity 返回体不含对公账号', !JSON.stringify(identityApi.getIdentity()).includes('5555666677778888') && !JSON.stringify(identityApi.getIdentity()).includes('9876543210987654'));
check('F26 账户不写入用户档案（users 记录无对公账号）', !JSON.stringify(JSON.parse(localStorage.getItem('sxg:users'))).includes('5555666677778888') && !JSON.stringify(JSON.parse(localStorage.getItem('sxg:users'))).includes('9876543210987654'));
// 清空
const cleared = identityApi.clearCorporateAccount();
check('F27 清空对公账户成功：本人读不到、支付解析 missing=true', cleared.ok && identityApi.getCorporateAccount().data.account === null && identityApi.getSellerCheckout('enterprise:' + BUYER.id).data.missing === true && identityApi.getSellerCheckout('enterprise:' + BUYER.id).data.account === null);
check('F28 清空自己的账户不影响另一家企业账户', identityApi.getSellerCheckout('enterprise:' + FACTORY.id).data.missing === false && identityApi.getSellerCheckout('enterprise:' + FACTORY.id).data.account.accountNo === '9876543210987654');
// 买家清空后，把工厂账户恢复为之后测试需要的值
await login(FACTORY.phone);
await Promise.resolve(identityApi.saveCorporateAccount({ accountName: '老周生产示范企业', bankName: '示例银行上海分行', branchName: '张江支行', accountNo: '1234 5678 9012 3456' }));

/* ============================================================ G. 企业发布商品（D3）：含税 + 图片 ============================================================ */
section('G. 企业发布商品：含税选择框 + 图片上传持久化');
// 纯校验：图片
check('G1 isAllowedImageFile：jpeg/png/webp 允许，gif/svg/pdf 拒绝', mediaCore.isAllowedImageFile({ type: 'image/jpeg' }) && mediaCore.isAllowedImageFile({ type: 'image/png' }) && mediaCore.isAllowedImageFile({ type: 'image/webp' }) && !mediaCore.isAllowedImageFile({ type: 'image/gif' }) && !mediaCore.isAllowedImageFile({ type: 'image/svg+xml' }) && !mediaCore.isAllowedImageFile({ type: 'application/pdf' }));
check('G2 MIME 缺失时按扩展名兜底（.jpg 允许 / .gif 拒绝）', mediaCore.isAllowedImageFile({ name: 'photo.JPG' }) === true && mediaCore.isAllowedImageFile({ name: 'anim.gif' }) === false);
check('G3 validateListingImages：空/未传合法（图片选填）', mediaCore.validateListingImages(undefined).ok === true && mediaCore.validateListingImages([]).ok === true && mediaCore.validateListingImages(null).images.length === 0);
check('G4 validateListingImages：JPG/PNG/WEBP dataURL 1–6 张合法', mediaCore.validateListingImages([SMALL_IMG, IMG_JPG, IMG_WEBP]).ok === true && mediaCore.validateListingImages(Array(6).fill(SMALL_IMG)).ok === true);
check('G5 超过 6 张拒绝（TOO_MANY）', mediaCore.validateListingImages(Array(7).fill(SMALL_IMG)).ok === false && mediaCore.validateListingImages(Array(7).fill(SMALL_IMG)).error.code === 'LISTING_IMAGES_TOO_MANY');
check('G6 非图片 dataURL（text/html / svg / gif）拒绝', ['data:text/html;base64,AAAA', 'data:image/svg+xml;base64,AAAA', 'data:image/gif;base64,AAAA', 'not-a-data-url', ''].every((x) => mediaCore.validateListingImages([x]).ok === false));
check('G7 单张超过 500KB 拒绝并提示上限', (() => { const r = mediaCore.validateListingImages([BIG_IMG]); return r.ok === false && r.error.code === 'LISTING_IMAGE_INVALID' && r.error.message.includes('500KB'); })());
check('G8 单张恰好 500KB 通过', mediaCore.imageDataUrlError(okImg(500 * 1024)) === '' && imageBytesOf(okImg(500 * 1024)) === 500 * 1024);
check('G9 合计超过总上限拒绝（TOO_HEAVY）', (() => { const a = okImg(400 * 1024); const b = okImg(400 * 1024); const r = mediaCore.validateListingImages([a, b], { maxTotalBytes: 700 * 1024 }); return r.ok === false && r.error.code === 'LISTING_IMAGES_TOO_HEAVY'; })());
check('G10 validateListingMediaDraft：taxIncluded 非布尔拒绝', mediaCore.validateListingMediaDraft({ taxIncluded: 'yes', images: [] }).field === 'taxIncluded' && mediaCore.validateListingMediaDraft({ taxIncluded: true, images: [SMALL_IMG] }) === null);
check('G11 planImageIntake：超量忽略多出文件并提示、非图片拒绝', (() => { const files = Array.from({ length: 8 }, (_, i) => ({ name: 'p' + i + '.jpg', type: 'image/jpeg' })); const r = mediaCore.planImageIntake({ currentCount: 0, files }); return r.accepted.length === 6 && r.overflow === 2; })() && (() => { const r = mediaCore.planImageIntake({ currentCount: 5, files: [{ name: 'a.gif', type: 'image/gif' }, { name: 'b.png', type: 'image/png' }] }); return r.accepted.length === 1 && r.rejected.length === 1 && r.rejected[0].reason.includes('JPG/PNG/WEBP'); })() && (() => { const r = mediaCore.planImageIntake({ currentCount: 6, files: [{ name: 'a.jpg', type: 'image/jpeg' }] }); return r.accepted.length === 0 && r.rejected[0].reason.includes('最多上传 6 张'); })());
check('G12 evaluateCompressedImage：压缩失败/超限/合计超限拒绝，合法通过', mediaCore.evaluateCompressedImage({ ok: false, error: '图片解码失败' }).accept === false && mediaCore.evaluateCompressedImage({ ok: true, dataURL: BIG_IMG, bytes: 520 * 1024 }).accept === false && mediaCore.evaluateCompressedImage({ ok: true, dataURL: okImg(400 * 1024), bytes: 400 * 1024 }, { existingBytes: 400 * 1024, maxTotalBytes: 700 * 1024 }).accept === false && mediaCore.evaluateCompressedImage({ ok: true, dataURL: SMALL_IMG, bytes: 300 }).accept === true);
check('G13 taxIncludedLabel：true 含税 / false 不含税 / 缺失或 null 未标注', mediaCore.taxIncludedLabel(true) === '含税' && mediaCore.taxIncludedLabel(false) === '不含税' && mediaCore.taxIncludedLabel(undefined) === '未标注' && mediaCore.taxIncludedLabel(null) === '未标注' && mediaCore.taxIncludedLabel('true') === '未标注');

// API：新建默认未含税（不传 taxIncluded/images）
await freshEnv(FACTORY.phone);
const pDefault = await listedEnterpriseProduct({}, 'W2 默认不含税商品');
check('G14 企业发布商品成功（默认不传含税/图片）', pDefault.ok === true, JSON.stringify(pDefault.error || pDefault.step));
check('G15 新建默认 taxIncluded=false（不含税），images=[]', pDefault.ok && pDefault.stored.taxIncluded === false && Array.isArray(pDefault.stored.images) && pDefault.stored.images.length === 0);
check('G16 返回视图 productView 带 taxIncluded=false 与 images=[]', pDefault.ok && pDefault.gen.data.product.taxIncluded === false && Array.isArray(pDefault.gen.data.product.images) && pDefault.gen.data.product.images.length === 0);
check('G17 企业商品带 sellerId/sellerName 归属（供支付页映射对公账户）', pDefault.ok && pDefault.stored.sellerId === FACTORY.id && typeof pDefault.stored.sellerName === 'string' && pDefault.stored.sellerName.length > 0);
check('G18 含税声明不改变售价数值（priceCents 原样保存）', pDefault.ok && pDefault.stored.priceCents === 100000 && pDefault.gen.data.product.priceCents === 100000);

// API：显式含税 + 图片
const pTaxImgs = await listedEnterpriseProduct({ taxIncluded: true, images: [SMALL_IMG, IMG_JPG, IMG_WEBP] }, 'W2 含税带图商品');
check('G19 发布商品：taxIncluded=true + 3 张图片保存成功并审核上架', pTaxImgs.ok === true && pTaxImgs.stored.status === 'listed', JSON.stringify(pTaxImgs.error || pTaxImgs.step));
check('G20 存储记录 taxIncluded=true / images 3 张且原样保留 dataURL', pTaxImgs.ok && pTaxImgs.stored.taxIncluded === true && pTaxImgs.stored.images.length === 3 && pTaxImgs.stored.images[0] === SMALL_IMG && pTaxImgs.stored.images[2] === IMG_WEBP);
check('G21 商品详情视图（getProduct）返回 taxIncluded=true 与 images 3 张', await (async () => { const r = await api.getProduct(pTaxImgs.productId); return r.ok && r.data.product.taxIncluded === true && r.data.product.images.length === 3 && r.data.product.priceCents === 100000 && r.data.product.sellerId === FACTORY.id; })());
check('G22 产品视图 productView 返回 taxIncluded=true / images 3 张 / sellerName', pTaxImgs.ok && pTaxImgs.gen.data.product.taxIncluded === true && pTaxImgs.gen.data.product.images.length === 3 && Boolean(pTaxImgs.gen.data.product.sellerName));

// API：非法媒体拒绝（新鲜需求，先失败后成功）
await freshEnv(FACTORY.phone);
const agreedBad = await agreedDemand('W2 非法图片校验需求');
const badDraft = productDraft({ extra: { taxIncluded: true, images: ['data:text/html;base64,AAAA'] } });
const genBad = badDraft ? await productApi.generateProduct(agreedBad.demandId, badDraft) : { ok: true };
check('G23 发布商品：非法 dataURL 图片被拒绝（DEMAND_PRODUCT_INVALID / field=images）', genBad.ok === false && genBad.error.code === 'DEMAND_PRODUCT_INVALID' && genBad.error.field === 'images', JSON.stringify(genBad.error));
const genBadTax = await productApi.generateProduct(agreedBad.demandId, productDraft({ extra: { taxIncluded: 'yes' } }));
check('G24 发布商品：taxIncluded 非布尔被拒绝（field=taxIncluded）', genBadTax.ok === false && genBadTax.error.field === 'taxIncluded');
const genTooMany = await productApi.generateProduct(agreedBad.demandId, productDraft({ extra: { images: Array(7).fill(SMALL_IMG) } }));
check('G25 发布商品：7 张图片被拒绝（最多 6 张）', genTooMany.ok === false && genTooMany.error.field === 'images' && genTooMany.error.message.includes('最多上传 6 张'));
const productsAfterRejected = (await api.getProducts({})).data.list;
check('G26 被拒绝的三次发布均未产生商品（无半成品落库）', productsAfterRejected.every((p) => p.title !== productDraft({ extra: {} }).title) && productsAfterRejected.filter((p) => p.sellerId === FACTORY.id).length === 0);
const genGood = await productApi.generateProduct(agreedBad.demandId, productDraft({ extra: { taxIncluded: false, images: [SMALL_IMG] } }));
check('G27 同需求修正后发布成功（taxIncluded=false + 1 图）', genGood.ok === true && genGood.data.product.taxIncluded === false && genGood.data.product.images.length === 1, JSON.stringify(genGood.error));
const editPid = genGood.ok ? genGood.data.product.productId : '';
// 编辑回显/保存：resubmitCert 合并 taxIncluded/images
const editDraft = { ...productDraft({ extra: { taxIncluded: true, images: [IMG_WEBP, SMALL_IMG] } }), title: genGood.ok ? genGood.data.product.title : 'x', lotNo: genGood.ok ? genGood.data.product.lot.lotNo : '', producedAt: genGood.ok ? genGood.data.product.lot.producedAt : Date.now() - 1000 };
const resubmit = await productApi.resubmitCert(agreedBad.demandId, editDraft);
check('G28 编辑商品（重新提交）：含税 false→true、图片替换为 2 张并保存', resubmit.ok && resubmit.data.product.taxIncluded === true && resubmit.data.product.images.length === 2 && resubmit.data.product.images[0] === IMG_WEBP, JSON.stringify(resubmit.error));
check('G29 编辑后存储记录与详情同步（taxIncluded=true / 2 图 / 售价不变）', (() => { const p = JSON.parse(localStorage.getItem('sxg:products')).find((x) => x.id === editPid); return p && p.taxIncluded === true && p.images.length === 2 && p.priceCents === 100000; })());
const resubmitBad = await productApi.resubmitCert(agreedBad.demandId, { ...editDraft, images: Array(7).fill(SMALL_IMG) });
check('G30 编辑商品：非法图片数量被拒绝且不覆盖已保存数据', resubmitBad.ok === false && resubmitBad.error.field === 'images' && JSON.parse(localStorage.getItem('sxg:products')).find((x) => x.id === editPid).images.length === 2);
// 旧商品缺字段 → 未标注（null）
const oldProduct = JSON.parse(localStorage.getItem('sxg:products')).find((x) => x.id === 'p-1001');
check('G31 旧种子商品缺 taxIncluded/images 字段（原始数据未强塞）', oldProduct && !('taxIncluded' in oldProduct) && !('images' in oldProduct));
check('G32 旧商品含税标签为「未标注」而非「不含税」', mediaCore.taxIncludedLabel(oldProduct.taxIncluded) === '未标注' && mediaCore.taxIncludedLabel(oldProduct.taxIncluded) !== '不含税');

/* ============================================================ H. 企业商品管理（B 端）：列表/编辑 ============================================================ */
section('H. 企业商品管理：列表含税+缩略、保存含税/图片不改价');
await freshEnv(FACTORY.phone);
// 注入一个带图含税商品 + 一个旧商品（缺字段）已在种子中；直接调用商品管理 API
const pForAdmin = await listedEnterpriseProduct({ taxIncluded: true, images: [SMALL_IMG, IMG_JPG] }, 'W2 商品管理展示商品');
check('H1 商品管理测试商品就绪', pForAdmin.ok === true);
const adminList = await prodAdminApi.listProductsForAdmin();
check('H2 listProductsForAdmin 成功返回商品列表', adminList.ok && adminList.data.products.length >= 30);
const adminRow = adminList.ok ? adminList.data.products.find((p) => p.productId === pForAdmin.productId) : null;
check('H3 管理列表返回 taxIncluded=true / images 2 张 / priceCents', adminRow && adminRow.taxIncluded === true && adminRow.images.length === 2 && adminRow.priceCents === 100000);
const adminOld = adminList.ok ? adminList.data.products.find((p) => p.productId === 'p-1001') : null;
check('H4 旧商品在管理列表中 taxIncluded=null（未标注）/ images=[]', adminOld && adminOld.taxIncluded === null && Array.isArray(adminOld.images) && adminOld.images.length === 0);
const adminSeller = adminList.ok ? adminList.data.products.find((p) => p.productId === pForAdmin.productId) : null;
check('H5 管理列表返回 sellerId/sellerName（企业归属）', adminSeller && adminSeller.sellerId === FACTORY.id && adminSeller.sellerName.length > 0);
// 编辑保存：取消含税 + 替换 1 张图 + 售价不变
const saveMedia = await prodAdminApi.saveProductListingMedia(pForAdmin.productId, { taxIncluded: false, images: [IMG_WEBP] });
check('H6 saveProductListingMedia 保存成功：不含税 + 1 张图', saveMedia.ok && saveMedia.data.taxIncluded === false && saveMedia.data.taxIncludedLabel === '不含税' && saveMedia.data.images.length === 1 && saveMedia.data.images[0] === IMG_WEBP, JSON.stringify(saveMedia.error));
check('H7 保存展示资料不改变售价数值', saveMedia.ok && saveMedia.data.priceCents === 100000 && JSON.parse(localStorage.getItem('sxg:products')).find((p) => p.id === pForAdmin.productId).priceCents === 100000);
check('H8 保存后管理列表/商详同步回显', await (async () => { const l = await prodAdminApi.listProductsForAdmin(); const row = l.data.products.find((p) => p.productId === pForAdmin.productId); const d = await api.getProduct(pForAdmin.productId); return row.taxIncluded === false && row.images.length === 1 && row.images[0] === IMG_WEBP && d.data.product.taxIncluded === false && d.data.product.images[0] === IMG_WEBP; })());
const saveOld = await prodAdminApi.saveProductListingMedia('p-1001', { taxIncluded: true, images: [] });
check('H9 旧商品保存后写入布尔 taxIncluded=true（不再未标注）', saveOld.ok && saveOld.data.taxIncluded === true && JSON.parse(localStorage.getItem('sxg:products')).find((p) => p.id === 'p-1001').taxIncluded === true);
check('H10 旧商品保存不改变售价/不重算税（priceCents 不变）', saveOld.ok && saveOld.data.priceCents === 9900 && JSON.parse(localStorage.getItem('sxg:products')).find((p) => p.id === 'p-1001').priceCents === 9900);
const saveBadImgs = await prodAdminApi.saveProductListingMedia(pForAdmin.productId, { taxIncluded: true, images: Array(7).fill(SMALL_IMG) });
check('H11 保存 7 张图片被拒绝（INVALID_PARAMS / field=images）且不改数据', saveBadImgs.ok === false && saveBadImgs.error.field === 'images' && JSON.parse(localStorage.getItem('sxg:products')).find((p) => p.id === pForAdmin.productId).images.length === 1);
const saveBadTax = await prodAdminApi.saveProductListingMedia(pForAdmin.productId, { taxIncluded: 'true', images: [] });
check('H12 保存非布尔 taxIncluded 被拒绝', saveBadTax.ok === false && saveBadTax.error.field === 'taxIncluded');
// 权限：买家不可调用商品管理接口
await login(BUYER.phone);
const forbidden = await prodAdminApi.saveProductListingMedia(pForAdmin.productId, { taxIncluded: true, images: [] });
check('H13 非生产经理角色保存展示资料被拒绝（FORBIDDEN）', forbidden.ok === false && forbidden.error.code === 'FORBIDDEN');
const forbiddenList = await prodAdminApi.listProductsForAdmin();
check('H14 非生产经理不能读取商品管理列表（FORBIDDEN）', forbiddenList.ok === false && forbiddenList.error.code === 'FORBIDDEN');

/* ============================================================ I. 产品计划上架：含税 + 图片 ============================================================ */
section('I. 产品计划上架：含税选择 + 图片保存/列表/详情');
await freshEnv(FACTORY.phone);
const plBase = { title: 'W2 计划上架 五常大米 10 斤', categoryId: 'cat-staple', specLabel: '10斤装', unit: '斤', plannedPriceCents: 10000, costCents: 8500, targetVotes: 2, targetIntentQty: 2, warmupDeadline: Date.now() + 5 * DAY };
const plRes = pl.createListing({ ...plBase, taxIncluded: true, images: [SMALL_IMG, IMG_JPG] });
check('I1 计划上架保存成功带 taxIncluded=true / images 2 张', plRes.ok && plRes.data.listing.taxIncluded === true && plRes.data.listing.images.length === 2, JSON.stringify(plRes.error));
check('I2 计划上架视图含税+图片字段（列表可见）', plRes.ok && pl.listListings().data.items.some((l) => l.id === plRes.data.listing.id && l.taxIncluded === true && l.images.length === 2 && l.plannedPriceCents === 10000));
const plProductView = plRes.ok ? pl.getListingViewByProduct(plRes.data.listing.productId) : null;
check('I3 计划上架详情视图（按商品）返回 taxIncluded/images 供首图展示', plProductView && plProductView.taxIncluded === true && plProductView.images.length === 2 && plProductView.images[0] === SMALL_IMG);
check('I4 计划上架含税不改变预计上架价/成本/毛利率', plRes.ok && plRes.data.listing.plannedPriceCents === 10000 && plRes.data.listing.costCents === 8500 && plRes.data.listing.marginBp === 1500);
const plDefault = pl.createListing({ ...plBase, title: 'W2 计划上架 默认不含税无图', warmupDeadline: Date.now() + 6 * DAY });
check('I5 计划上架不传含税/图片 → 默认 taxIncluded=false / images=[]', plDefault.ok && plDefault.data.listing.taxIncluded === false && Array.isArray(plDefault.data.listing.images) && plDefault.data.listing.images.length === 0);
// 旧记录缺字段 → 未标注；不破坏既有创建参数校验
const legacyListing = { id: 'LS-LEGACY-W2', productId: 'lp-legacy-w2', title: '旧计划上架记录', status: 'warming' };
check('I6 旧计划上架记录缺 taxIncluded 显示「未标注」、缺 images 安全降级（静态组件判空）', mediaCore.taxIncludedLabel(legacyListing.taxIncluded) === '未标注' && planPageSrc.includes("Array.isArray(l.images) && l.images.length") && planProductSrc.includes("Array.isArray(listing.images) && listing.images.length"));
const plTooMany = pl.createListing({ ...plBase, title: 'W2 计划上架 7 图超限', images: Array(7).fill(SMALL_IMG), warmupDeadline: Date.now() + 7 * DAY });
check('I7 计划上架 7 张图片被拒绝（PL_INVALID / field=images）', plTooMany.ok === false && plTooMany.error.code === 'PL_INVALID' && plTooMany.error.field === 'images' && plTooMany.error.message.includes('最多上传 6 张'));
const plBadImg = pl.createListing({ ...plBase, title: 'W2 计划上架 非法图片', images: ['data:text/html;base64,AAAA'], warmupDeadline: Date.now() + 8 * DAY });
check('I8 计划上架非法 dataURL 被拒绝', plBadImg.ok === false && plBadImg.error.field === 'images');
const plBig = pl.createListing({ ...plBase, title: 'W2 计划上架 超大图', images: [BIG_IMG], warmupDeadline: Date.now() + 9 * DAY });
check('I9 计划上架单张 >500KB 被拒绝并提示 500KB 上限', plBig.ok === false && plBig.error.field === 'images' && plBig.error.message.includes('500KB'));
const plBadTax = pl.createListing({ ...plBase, title: 'W2 计划上架 非法含税', taxIncluded: 1, warmupDeadline: Date.now() + 10 * DAY });
check('I10 计划上架 taxIncluded 非布尔被拒绝（PL_INVALID / field=taxIncluded）', plBadTax.ok === false && plBadTax.error.field === 'taxIncluded');
check('I11 被拒绝的计划上架未写入列表', pl.listListings().data.items.every((l) => l.title.indexOf('W2 计划上架 7 图超限') < 0 && l.title.indexOf('W2 计划上架 超大图') < 0 && l.title.indexOf('W2 计划上架 非法') < 0));
// 既有校验保留：必需品毛利上限
const plMargin = pl.createListing({ ...plBase, title: 'W2 计划上架 毛利超限', plannedPriceCents: 10000, costCents: 8000, warmupDeadline: Date.now() + 11 * DAY });
check('I12 既有必需品德毛利上限校验保留（≤15%）', plMargin.ok === false && plMargin.error.code === 'PL_LISTING_MARGIN_CAP');
// 正常创建后仍可投票（不破坏流程）：另一买家对默认计划上架投票
await login(BUYER.phone);
const voteRes = pl.castVote(plDefault.ok ? plDefault.data.listing.id : '');
check('I13 带新字段的计划上架不影响既有投票流程', voteRes.ok && voteRes.data.voted === true);
// 带图计划上架投票/预定不破坏
const vote2 = pl.castVote(plRes.ok ? plRes.data.listing.id : '');
check('I14 带图含税的计划上架可正常投票', vote2.ok && vote2.data.voted === true);

/* ============================================================ J. 存储配额失败提示（放最后，避免污染） ============================================================ */
section('J. 存储配额失败必须提示（不假装保存成功）');
await freshEnv(FACTORY.phone);
const agreedQuota = await agreedDemand('W2 配额测试需求');
failOn = (key) => key === 'sxg:products';
const quotaGen = await productApi.generateProduct(agreedQuota.demandId, productDraft({ extra: { taxIncluded: true, images: [SMALL_IMG] } }));
failOn = null;
check('J1 发布商品遇到存储配额失败 → 返回 QUOTA_EXCEEDED（不假装成功）', quotaGen.ok === false && quotaGen.error.code === 'QUOTA_EXCEEDED' && quotaGen.error.message.includes('存储'), JSON.stringify(quotaGen.error));
// 产品计划上架配额失败
failOn = (key) => key === 'sxg:plan-listings';
const quotaListing = pl.createListing({ ...plBase, title: 'W2 配额失败计划上架', images: [SMALL_IMG], warmupDeadline: Date.now() + 12 * DAY });
failOn = null;
check('J2 计划上架遇到存储配额失败 → 返回 QUOTA_EXCEEDED 且提示图片未保存', quotaListing.ok === false && quotaListing.error.code === 'QUOTA_EXCEEDED' && quotaListing.error.field === 'images' && quotaListing.error.message.includes('存储'), JSON.stringify(quotaListing.error));
// 恢复后端写入后列表不应有失败记录（内存降级残留被下次成功写覆盖）
const plAfter = pl.listListings().data.items;
check('J3 配额失败的计划上架不在列表出现（失败未成功落库）', plAfter.every((l) => l.title !== 'W2 配额失败计划上架'));
// 商品管理保存展示资料配额失败
const adminListNow = await (async () => { await freshEnv(FACTORY.phone); return prodAdminApi.listProductsForAdmin(); })();
check('J4 配额测试前商品管理可读', adminListNow.ok === true);
failOn = (key) => key === 'sxg:products';
const quotaSave = await prodAdminApi.saveProductListingMedia('p-1001', { taxIncluded: true, images: [SMALL_IMG] });
failOn = null;
check('J5 商品管理保存展示资料配额失败 → QUOTA_EXCEEDED（不返回成功）', quotaSave.ok === false && quotaSave.error.code === 'QUOTA_EXCEEDED' && quotaSave.error.message.includes('存储'), JSON.stringify(quotaSave.error));
// 上传组件中配额/失败提示文案固定存在内联 role=alert + toast
check('J6 上传组件失败同时写内联 role=alert 与 toast.error', uploadSrc.includes("role: 'alert'") && uploadSrc.includes('toast.error(message)') && uploadSrc.includes('setError(message)'));
check('J7 上传组件调用 compressImageFile 时传 500KB 上限与质量回退', uploadSrc.includes('maxBytes: L.MAX_IMAGE_BYTES') && uploadSrc.includes('quality: L.QUALITY') && uploadSrc.includes('fallbackQuality: L.FALLBACK_QUALITY'));

/* ============================================================ 汇总 ============================================================ */
console.log('\n════════════════════════════════════════════════════════════');
console.log('W2 支付/对公账户/含税/图片 自动化回归：' + (pass + fail) + ' 项断言，通过 ' + pass + '，失败 ' + fail);
if (fail) { console.log('失败明细：'); for (const f of failures) console.log('  - ' + f.name + ' :: ' + f.detail); }
const outDir = path.resolve('C:/shuangxiugou/.dsh/artifacts/dingqigou-20261224-web-payment-enterprise');
try {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'web-payment-enterprise-check-result.json'), JSON.stringify({ at: new Date().toISOString(), total: pass + fail, pass, fail, failures }, null, 2), 'utf8');
} catch (error) { /* 产物目录不可写时不影响断言结果 */ }
process.exit(fail ? 1 : 0);
