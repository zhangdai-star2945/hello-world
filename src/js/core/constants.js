/**
 * 定期购 · 全局常量（纯 ESM；顶层不得访问 window / document / localStorage）
 * 口径来源：docs/01-product-design.md §2.2 路由表、§4 字段字典、§5 交互规则、§6 内容模型、§8 视觉令牌
 * 下游（C/S3）只允许在本文件内追加常量，不得改写已有键名与文案原文。
 */
import { buildStandardsFacetMerged, matchesStandardSelection, normalizeStandardNumber } from './facet-standards.js';


export const APP_NAME = '定期购';
export const APP_VERSION = 'v1.1.0 · 定期采购分支';
export const APP_TAGLINE = '定期采购 · 到点自动买';
export const SCHEMA_VERSION = 3; // v3：CR-02 商品侧派生字段（评分 / 评价 / 店铺 / 上架时间 / 多组 SKU / 参数表）
// 变更轨迹：v1 首版 → v2 CR-01 商品扩容（18 条 / 6 分类）+ 事件键更名 sxg:events:* → v3 CR-02 展示页字段
// RUL-22 / docs/08 §5.1：不升版本号，老用户的 sxg:products 里没有新字段，页面会读到 undefined

/** 开发模式：发送验证码接口会返回明文 devCode，页面据此渲染提示条（01 §5.1） */
export const MOCK_DEV_MODE = true;

/* ------------------------------------------------------------------ *
 * 路由（01 §2.2 路由与守卫总表）
 * ------------------------------------------------------------------ */

export const ROUTE_NAMES = {
  home: 'home',
  category: 'category',
  product: 'product',
  cart: 'cart',
  orders: 'orders',
  profile: 'profile',
  security: 'security',
  login: 'login',
  register: 'register',
  forgot: 'forgot',
  onboarding: 'onboarding',
  // CR-03 定期购：定期采购任务列表与任务编辑器
  plans: 'plans',
  planEdit: 'planEdit',
  // CR-04 生产端
  factory: 'factory',
  // CR-05 B 端「商品管理」（复用生产经理角色；路由登记见下方 ROUTE_TABLE）
  productsAdmin: 'productsAdmin',
  // 制度C 零售履约与售后（同一 factory 角色守卫；路由登记见下方 ROUTE_TABLE）
  fulfillment: 'fulfillment',
  // 平台成本监督（演示平台身份；仅平台监督接口返回平台侧数据）
  costSupervision: 'costSupervision',
  // C 端「发布闲置」（个人卖家）
  publishIdle: 'publishIdle',
  // 运筹节拍影子计划看板（只读预览 + 仅存档锁定）
  cadence: 'cadence',
  // 支付方式选择（演示）：购物车提交订单后进入，确认后才创建演示订单
  payment: 'payment',
  notFound: 'notFound',
};

/**
 * 路由表：hash 路径 → 页面文件（文件位于 src/js/pages/）
 * path 中的 :id 为 path 参数；pageId 用于 #view 的 class（page--{id 去前缀}）与 data-page-id
 */
export const ROUTE_TABLE = [
  { name: 'home', pageId: 'page-home', path: '/', file: 'home.js', title: '定期购 · 搜你想买的', requiresAuth: false, guestOnly: false },
  { name: 'category', pageId: 'page-category', path: '/category', altPaths: ['/category/:id'], file: 'category.js', title: '分类 · 定期购', requiresAuth: false, guestOnly: false },
  {
    name: 'search',
    pageId: 'page-search',
    path: '/search',
    file: 'search.js',
    // 01b §9.7：标题为函数形式，随 query.q 变化
    title: (params, query) => ((query && query.q ? String(query.q) + ' · 搜索 · 定期购' : '搜索 · 定期购')),
    requiresAuth: false,
    guestOnly: false,
  },
  { name: 'product', pageId: 'page-product', path: '/product/:id', file: 'product-detail.js', title: '商品详情 · 定期购', requiresAuth: false, guestOnly: false },
  { name: 'cart', pageId: 'page-cart', path: '/cart', file: 'cart.js', title: '购物车 · 定期购', requiresAuth: true, guestOnly: false },
  { name: 'orders', pageId: 'page-orders', path: '/orders', file: 'orders.js', title: '我的订单 · 定期购', requiresAuth: true, guestOnly: false },
  // CR-03 定期购：/plans/edit 为两段路径，与 /plans 不冲突；编辑态用 ?id=PL...
  { name: 'plans', pageId: 'page-plans', path: '/plans', file: 'plans.js', title: '定期购 · 定期采购', requiresAuth: true, guestOnly: false },
  {
    name: 'planEdit',
    pageId: 'page-plan-edit',
    path: '/plans/edit',
    file: 'plan-editor.js',
    title: (params, query) => (query && query.id ? '编辑定期采购任务 · 定期购' : '新建定期采购任务 · 定期购'),
    requiresAuth: true,
    guestOnly: false,
  },
  // CR-04 生产端：仅生产经理角色可访问（守卫见 router.js requiresRole）
  {
    name: 'factory',
    pageId: 'page-factory',
    path: '/factory',
    file: 'factory.js',
    title: '生产端 · 定期购',
    requiresAuth: true,
    guestOnly: false,
    requiresRole: 'factory',
  },
  // CR-05 B 端商品管理：复用生产经理角色（同一套 requiresRole 守卫）
  {
    name: 'productsAdmin',
    pageId: 'page-products-admin',
    path: '/products-admin',
    file: 'products-admin.js',
    title: '商品管理 · 定期购',
    requiresAuth: true,
    guestOnly: false,
    requiresRole: 'factory',
  },
  // 制度C：零售订单履约与售后工作台（仅 factory 角色可访问；与生产端同一账号守卫）
  {
    name: 'fulfillment',
    pageId: 'page-fulfillment',
    path: '/fulfillment',
    file: 'fulfillment.js',
    title: '履约与售后 · 定期购',
    requiresAuth: true,
    guestOnly: false,
    requiresRole: 'factory',
  },
  // 平台成本监督 · 演示（登录后的演示视图；页面固定以平台演示 actor 调 cost-audit-api，商家接口不返回这些数据）
  {
    name: 'costSupervision',
    pageId: 'page-cost-supervision',
    path: '/cost-supervision',
    file: 'cost-supervision.js',
    title: '平台成本监督 · 演示',
    requiresAuth: true,
    guestOnly: false,
    requiresRole: 'factory',
  },
  // D1 需求悬赏单：广场 / 发布 / 详情 / 我的
  { name: 'demands', pageId: 'page-demands', path: '/demands', file: 'demands.js', title: '需求广场 · 定期购', requiresAuth: false, guestOnly: false },
  { name: 'demandNew', pageId: 'page-demand-new', path: '/demand-new', file: 'demand-new.js', title: '发布需求 · 定期购', requiresAuth: true, guestOnly: false },
  { name: 'demandDetail', pageId: 'page-demand-detail', path: '/demand/:id', file: 'demand-detail.js', title: '需求详情 · 定期购', requiresAuth: false, guestOnly: false },
  { name: 'myDemands', pageId: 'page-my-demands', path: '/my-demands', file: 'my-demands.js', title: '我的需求 · 定期购', requiresAuth: true, guestOnly: false },
  { name: 'channel', pageId: 'page-channel', path: '/channel', file: 'channel.js', title: '渠道与推荐返点 · 定期购', requiresAuth: true, guestOnly: false },
  { name: 'addresses', pageId: 'page-addresses', path: '/addresses', file: 'addresses.js', title: '收货地址 · 定期购', requiresAuth: true, guestOnly: false },
  { name: 'templates', pageId: 'page-templates', path: '/templates', file: 'templates.js', title: '我的清单 · 定期购', requiresAuth: true, guestOnly: false },
  // C 端「发布闲置」：个人卖家上架二手闲置（单规格 / 无批次 / 在售 ≤5 件）
  { name: 'publishIdle', pageId: 'page-publish-idle', path: '/publish-idle', file: 'publish-idle.js', title: '发布闲置 · 定期购', requiresAuth: true, guestOnly: false },
  { name: 'profile', pageId: 'page-profile', path: '/profile', file: 'profile.js', title: '个人中心 · 定期购', requiresAuth: true, guestOnly: false },
  { name: 'security', pageId: 'page-security', path: '/settings/security', file: 'settings-security.js', title: '账号安全 · 定期购', requiresAuth: true, guestOnly: false },
  { name: 'login', pageId: 'page-login', path: '/login', file: 'login.js', title: '登录 · 定期购', requiresAuth: false, guestOnly: true },
  { name: 'register', pageId: 'page-register', path: '/register', file: 'register.js', title: '注册 · 定期购', requiresAuth: false, guestOnly: true },
  { name: 'forgot', pageId: 'page-forgot', path: '/forgot', file: 'forgot-password.js', title: '找回密码 · 定期购', requiresAuth: false, guestOnly: false },
  { name: 'onboarding', pageId: 'page-onboarding', path: '/onboarding', file: 'onboarding.js', title: '完善资料 · 定期购', requiresAuth: true, guestOnly: false },
  // 运筹节拍引擎 CadenceQuota v1 · 影子计划（仅建议，不执行订单/扣款/生产写入）
  { name: 'cadence', pageId: 'page-cadence', path: '/cadence', file: 'cadence.js', title: '运筹节拍 · 影子计划', requiresAuth: true, guestOnly: false },
  // 支付方式选择（演示）：/pay/:draft 草稿存 sessionStorage，可刷新/可返回；不真实扣款
  { name: 'payment', pageId: 'page-payment', path: '/pay/:draft', file: 'payment.js', title: '确认支付（演示） · 定期购', requiresAuth: true, guestOnly: false },
  { name: 'notFound', pageId: 'page-404', path: '/not-found', file: 'not-found.js', title: '页面不存在 · 定期购', requiresAuth: false, guestOnly: false },
];

/** RUL-06：资料未完成时唯一放行的路由（其余一律重定向 #/onboarding） */
export const PROFILE_GUARD_EXEMPT = ['login', 'notFound'];

/** 01 §5.5：受保护路由 */
export const PROTECTED_ROUTES = ['cart', 'orders', 'profile', 'security', 'plans', 'planEdit', 'factory', 'productsAdmin', 'fulfillment', 'costSupervision', 'demandNew', 'myDemands', 'channel', 'templates', 'addresses', 'publishIdle', 'cadence'];

/** RUL-07 / 01 §5.5：redirect 回跳黑名单（前缀匹配） */
export const REDIRECT_BLOCKLIST = ['/login', '/register', '/onboarding'];
export const REDIRECT_MAX_LENGTH = 200;

/** TabBar 五项（01 §2.4），顺序不可变 */
export const TABBAR_ITEMS = [
  { name: 'home', hash: '#/', label: '首页', icon: '🏠' },
  { name: 'category', hash: '#/category', label: '分类', icon: '🗂️' },
  { name: 'cart', hash: '#/cart', label: '购物车', icon: '🛒', badge: 'cart' },
  { name: 'orders', hash: '#/orders', label: '订单', icon: '📦' },
  { name: 'profile', hash: '#/profile', label: '我的', icon: '👤' },
];

/** 移动端标题栏不显示返回箭头的根页面（01 §2.4） */
export const TABBAR_ROOT_ROUTES = ['home', 'category', 'cart', 'orders', 'profile'];

/* ------------------------------------------------------------------ *
 * 存储键（01 §6.7，统一前缀 sxg:）
 * ------------------------------------------------------------------ */

export const STORAGE_PREFIX = 'sxg:';

export const STORAGE_KEYS = {
  meta: 'sxg:meta',
  users: 'sxg:users',
  session: 'sxg:session',
  products: 'sxg:products',
  categories: 'sxg:categories',
  deals: 'sxg:deals',
  ui: 'sxg:ui',
  // QA-01 修复：收货信息按账号隔离（原全局键 'sxg:receiver' 会造成跨账号 PII 泄露）
  receiverPrefix: 'sxg:receiver:',
  addressesPrefix: 'sxg:addresses:',
  pendingRedirect: 'sxg:pending-redirect',
  cartPrefix: 'sxg:cart:',
  ordersPrefix: 'sxg:orders:',
  codePrefix: 'sxg:code:',
  lockPrefix: 'sxg:lock:',
  // CR-01 01b §9.4：事件键名以增量设计为准（原 B 的 sxg:search-events / sxg:deal-events 已更名）
  searchEvents: 'sxg:events:search',
  dealEvents: 'sxg:events:deal',
  searchHistory: 'sxg:search-history',
  // CR-03 定期购：新增独立命名空间，与既有键零冲突（实际键见 storageKey.plans 等）
  plansPrefix: 'sxg:plans:',
  planPendingPrefix: 'sxg:plan-pending:',
  planLogsPrefix: 'sxg:plan-logs:',
  // 计划时钟：**旧全局键**，仅作只读回退初值保留（不删、不再写）；新写入一律用 storageKey.clock(userId)
  clock: 'sxg:clock',
  // CR-04 生产端：全局键（工厂是全局视角，要看到所有账号的订单，故不按账号隔离）
  factoryLines: 'sxg:factory:lines',
  factoryTasks: 'sxg:factory:tasks',
  factoryBatches: 'sxg:factory:batches',
  factoryLogs: 'sxg:factory:logs',
  // P0 地基（预测能力）：需求历史与售罄/过期旁路记录
  demandHistory: 'sxg:demand:history',
  demandStockout: 'sxg:demand:stockout',
  demandListing: 'sxg:demand:listing',
  demandExpired: 'sxg:demand:expired',
  // D1 需求悬赏单（**与上面的 demand:* 预测键无关**）
  demands: 'sxg:demands',
  // 订单清单（模板）按用户分键：sxg:order-templates:<uid>
  orderTemplatesPrefix: 'sxg:order-templates:',
  // P3：预测留痕（P5 算 MAPE 的唯一前提；只增不删、按 26 期滚动裁剪）
  forecastRecords: 'sxg:forecast:records',
  // CR-05 第二步：种子「在售批次」（演示用，与生产端 sxg:factory:batches 分开存，避免污染生产端不变量）
  saleBatches: 'sxg:sale:batches',
  // CR-05 第二步：预订单（售罄/无在售批次时排队，第三步做履约）
  preordersPrefix: 'sxg:preorders:',
  // 制度C：履约 / 售后通知（买家 to=userId；工厂 to='role:factory'）
  notifications: 'sxg:notifications',
  // CR-04 修复 A：流式接收的去重索引 + 持久化单调计数器（均不按账号隔离，与主表同域）
  factoryIngested: 'sxg:factory:ingested',
  factorySequence: 'sxg:factory:sequence',
  // C 路线数据搬迁（导出 / 导入）：只存「上次导出 / 上次导入」时间，**不进备份包**
  portMeta: 'sxg:data-port:meta',
};

export const storageKey = {
  cart: (userId) => `sxg:cart:${userId}`,
  orders: (userId) => `sxg:orders:${userId}`,
  code: (scene, phone) => `sxg:code:${scene}:${phone}`,
  lock: (phone) => `sxg:lock:${phone}`,
  // QA-01：收货信息按账号隔离
  receiver: (userId) => `sxg:receiver:${userId}`,
  // CR-03 定期购：任务 / 待确认采购单 / 执行记录均按账号隔离
  plans: (userId) => `sxg:plans:${userId}`,
  planPending: (userId) => `sxg:plan-pending:${userId}`,
  planLogs: (userId) => `sxg:plan-logs:${userId}`,
  /**
   * CR-03 修复（DESIGN-GAP-07）：计划时钟改为**按账号各存一份**。
   * 旧实现是全局单键（`STORAGE_KEYS.clock`），所有账号共用一个模拟日期，
   * 而计划检查只读当前账号的任务 —— 于是「以生产经理身份推进时钟」既动了全局时间、
   * 又只检查了他自己（0 个任务），一笔订单都不会产生。
   * 兼容：旧全局键仍作为**只读回退初值**（见 plan-api.js 的 readClock），不删、不再写。
   */
  clock: (userId) => `sxg:clock:${userId}`,
  // CR-05 第二步：预订单按账号隔离
  preorders: (userId) => `sxg:preorders:${userId}`,
};

/* ------------------------------------------------------------------ *
 * 业务枚举
 * ------------------------------------------------------------------ */

/** 验证码场景（01 §5.1，四场景互相独立） */
export const CODE_SCENES = {
  register: 'register',
  login: 'login',
  forgot: 'forgot',
  bind: 'bind',
};
export const CODE_SCENE_LABELS = {
  register: '注册',
  login: '登录',
  forgot: '找回密码',
  bind: '换绑邮箱',
};

export const CODE_RULES = {
  LENGTH: 6,
  TTL_MS: 300 * 1000,
  RESEND_MS: 60 * 1000,
  MAX_ATTEMPTS: 5,
  DAILY_LIMIT: 10,
};

export const SESSION_RULES = {
  REMEMBER_MS: 30 * 24 * 60 * 60 * 1000,
  SHORT_MS: 2 * 60 * 60 * 1000,
};

export const LOCK_RULES = {
  MAX_FAILS: 5,
  LOCK_MS: 15 * 60 * 1000,
};

export const ORDER_STATUS = {
  pending: 'pending',
  paid: 'paid',
  shipped: 'shipped',
  done: 'done',
  canceled: 'canceled',
  // 制度C：售后退款完成（仅由售后状态机写入）
  refunded: 'refunded',
};

export const ORDER_STATUS_LABEL = {
  pending: '待付款',
  paid: '待发货',
  shipped: '配送中',
  done: '已完成',
  canceled: '已取消',
  refunded: '已退款',
};

export const ORDER_STATUS_TONE = {
  pending: 'warning',
  paid: 'info',
  shipped: 'accent',
  done: 'success',
  canceled: 'muted',
  refunded: 'danger',
};

/**
 * 订单页状态 Tab（01 §3.9 + CR-02 §3.4：由 5 项扩为 6 项，新增「已取消」）
 * RUL-21：第 4 项保留「配送中」，**不得**改为 CR-02 草稿里的「待收货」（.qa/probe.mjs:194 直接断言该文本）
 */
export const ORDER_FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'pending', label: '待付款' },
  { key: 'paid', label: '待发货' },
  { key: 'shipped', label: '配送中' },
  { key: 'done', label: '已完成' },
  { key: 'canceled', label: '已取消' },
];

export const PROFILE_ITEMS = [
  { key: 'nickname', label: '昵称', step: 1 },
  { key: 'password', label: '登录密码', step: 2 },
  { key: 'email', label: '邮箱', step: 3 },
  { key: 'passwordHint', label: '密码提醒', step: 4 },
];

export const ONBOARDING_STEPS = [
  { step: 1, key: 'nickname', name: '昵称', required: true },
  { step: 2, key: 'password', name: '密码', required: true },
  { step: 3, key: 'email', name: '邮箱', required: false },
  { step: 4, key: 'passwordHint', name: '密码提醒', required: false },
];
export const ONBOARDING_TOTAL_STEPS = 4;

export const REMIND_TYPES = { text: 'text', question: 'question' };

/** 预设密保问题（顺序不可变，01 §3.4 步骤 4） */
export const SECURITY_QUESTIONS = [
  '你的第一所学校名称是？',
  '你母亲的姓名是？',
  '你最喜欢的电影是？',
  '你的第一只宠物叫什么？',
  '你的出生城市是？',
];

/**
 * 分类页 / 首页排序展示项（2026-12-24 用户要求：价格合并为单按钮切换项）
 * 原「价格 ↑」「价格 ↓」两个位置合并为一个「价格」项（priceToggle），点击循环
 * 升序 → 降序 → 升序；内部值与 URL 仍使用 price-asc / price-desc（CATALOG_SORT_KEYS 兼容）。
 */
export const SORT_OPTIONS = [
  { key: 'default', label: '综合' },
  { key: 'sales', label: '销量' },
  { key: 'price', label: '价格', priceToggle: true },
  { key: 'new', label: '新品' },
];

/** 价格合并项的内部值（升序 / 降序）与箭头符号（中性 ↕ / 升 ↑ / 降 ↓） */
export const PRICE_SORT_KEYS = { asc: 'price-asc', desc: 'price-desc' };
export const PRICE_SORT_ARROWS = { none: '↕', asc: '↑', desc: '↓' };

/** 内部排序值 → 价格状态：'asc' | 'desc' | 'none'（非价格排序一律 none） */
export function priceSortState(value) {
  if (value === PRICE_SORT_KEYS.asc) return 'asc';
  if (value === PRICE_SORT_KEYS.desc) return 'desc';
  return 'none';
}

/** 价格单按钮点击后的下一个内部排序键：非价格 / 已降序 → 升序；已升序 → 降序 */
export function nextPriceSort(value) {
  return value === PRICE_SORT_KEYS.asc ? PRICE_SORT_KEYS.desc : PRICE_SORT_KEYS.asc;
}

/** 展示项 key（价格项展开成 price-asc / price-desc）→ 内部可选值域 */
export function sortKeysOf(options) {
  const out = [];
  for (const option of Array.isArray(options) ? options : []) {
    if (!option || !option.key) continue;
    if (option.priceToggle) out.push(PRICE_SORT_KEYS.asc, PRICE_SORT_KEYS.desc);
    else out.push(option.key);
  }
  return out;
}

/** 内部排序值 → 展示项 key（price-asc / price-desc → 'price'；未命中回落 fallback） */
export function sortOptionKeyOf(value, options, fallback = 'default') {
  if (priceSortState(value) !== 'none') {
    const priceOption = (Array.isArray(options) ? options : []).find((option) => option && option.priceToggle);
    if (priceOption) return priceOption.key;
  }
  return (Array.isArray(options) ? options : []).some((option) => option && option.key === value) ? value : fallback;
}

/** 排序展示项上「价格」项的箭头（非价格选项返回空串） */
export function sortArrowOf(option, value) {
  if (!option || !option.priceToggle) return '';
  return PRICE_SORT_ARROWS[priceSortState(value)];
}

/* ------------------------- CR-01：检索与榜单枚举 ------------------------- */

/** 榜单类型（CR-01 §二 R16） */
export const RANKING_KINDS = { search: 'search', deal: 'deal' };
export const RANKING_KIND_LABELS = { search: '最近高频搜索榜', deal: '最近高频成交榜' };

/** 榜单窗口：日榜 = 最近 24h 滚动；周榜 = 最近 7 天滚动（口径待 S1′ 确认） */
export const RANKING_WINDOWS = { day: 'day', week: 'week' };
export const RANKING_WINDOW_LABELS = { day: '日榜', week: '周榜' };
export const RANKING_WINDOW_OPTIONS = [
  { key: 'day', label: '日榜' },
  { key: 'week', label: '周榜' },
];
export const RANKING_LIMIT = 10;

/** 搜索结果排序（CR-01 §四·5；2026-12-24 价格合并为单按钮切换项，内部仍用 price-asc / price-desc） */
export const SEARCH_SORTS = [
  { key: 'relevance', label: '综合' },
  { key: 'price', label: '价格', priceToggle: true },
  { key: 'sales', label: '销量' },
];

/** 分类 / 搜索排序的内部值域（含旧链接兼容键 price-asc / price-desc）与归一化函数 */
export const CATALOG_SORT_KEYS = sortKeysOf(SORT_OPTIONS);
export const SEARCH_SORT_KEYS = sortKeysOf(SEARCH_SORTS);
export function normalizeCatalogSort(value) {
  return CATALOG_SORT_KEYS.indexOf(value) >= 0 ? value : 'default';
}
export function normalizeSearchSort(value) {
  return SEARCH_SORT_KEYS.indexOf(value) >= 0 ? value : 'relevance';
}

/**
 * 检索上限（01b §5.7；core/search.js 亦导出同名常量 SEARCH_LIMITS，两者取值一致）
 * 说明：HISTORY_MAX 8 → 10、HOT_MAX 8 → 6、QUERY_MAX 40 → 20 系按 01b §5.7 / §6.1 对齐。
 */
export const SEARCH_LIMITS = {
  MAX_RESULTS: 100,
  PAGE_SIZE: 12,
  SUGGEST_MAX: 6,
  HISTORY_MAX: 10,
  RANK_LIMIT: 10,
  HOT_MAX: 6,
  QUERY_MAX: 20,
  EVENT_KEEP: 500,
  MIN_SCORE: 1,
  FALLBACK_SCORE: 30,
};

/** 检索规则阈值（01b §9.4 SEARCH_RULES） */
export const SEARCH_RULES = {
  SIM_THRESHOLD: 0.6,
  SIM_THRESHOLD_SHORT: 0.5,
  SHORT_QUERY_LEN: 2,
  MIN_TOKEN_RATIO: 1 / 3,
  MAX_HIGHLIGHTS: 8,
  HIGHLIGHT_MAX_COVERAGE: 0.5,
  RELAXED_THRESHOLD: 0.35,
  RELAXED_DICE: 0.2,
  EVENT_DEDUPE_MS: 3000,
  MAX_SEARCH_EVENTS: 2000,
  MAX_DEAL_EVENTS: 1000,
  SEED_STALE_MS: 12 * 3600 * 1000,
  SEED_EVENT_DAYS: 14,
  SEED_EVENT_WINDOW_HOURS: [24, 168, 336],
};

/** 榜单类型 / 窗口 / 标题（01b §9.4） */
export const RANK_KINDS = { search: 'search', deal: 'deal' };
export const RANK_KIND_LABELS = { search: '最近高频搜索榜', deal: '最近高频成交榜' };
export const RANK_WINDOWS = { day: 'day', week: 'week' };
export const RANK_WINDOW_LABELS = { day: '日榜', week: '周榜' };
export const RANK_LIMIT = 10;

/** 榜单无数据时的兜底热门词（01b §9.4） */
export const FALLBACK_HOT_KEYWORDS = ['耳机', '车厘子', '保温杯', '抽纸', '台灯', '跑步鞋', '大米', '酸奶'];

/** 命中字段中文名（01b §6.4） */
export const FIELD_HIT_LABELS = {
  name: '商品名',
  keywords: '关键词',
  tags: '标签',
  brand: '品牌',
  category: '分类',
  description: '描述',
};

export const WEEKEND_THEMES = {
  plan: { title: '囤货计划期', headline: '周末特惠还有 {n} 天，先把清单列起来', target: 'sat' },
  order: { title: '周末下单日', headline: '今天下单，本周末送达', target: 'sat' },
  sat: { title: '周六 · 生鲜日', headline: '周六生鲜日，冷链直发低至 6 折', target: 'sun' },
  sun: { title: '周日 · 囤货日', headline: '周日囤货日，满 199 减 30', target: 'mon' },
};

export const DELIVERY = {
  FREE_TEXT: '周末达免运费',
  PROMISE_PREFIX: '本周',
  SLOT: '09:00–18:00',
  WINDOW_END_HOUR: 20,
};

/** 结算 Modal 默认预填的演示收货信息（01 §3.8，可编辑） */
export const DEFAULT_RECEIVER = {
  name: '林小满',
  phone: '13800138000',
  address: '上海市浦东新区张江路 88 号 3 号楼 502',
};

export const PAYMENT_NOTICE = '演示环境不接入真实支付：提交订单后进入支付方式选择（演示），确认后才生成订单，不真实扣款';
export const PAYMENT_TOAST = '演示环境不接入真实支付，订单已生成';
export const AFTER_SALE_NOTICE = '演示环境不接入支付与退款';

/** 数值上限 */
export const LIMITS = {
  QTY_MIN: 1,
  QTY_MAX: 99,
  SEARCH_MAX: 20,
  CART_BADGE_MAX: 99,
  TOAST_MS: 3000,
  TOAST_MIN_MS: 2000,
  TOAST_MAX_MS: 5000,
};

/* ------------------------------------------------------------------ *
 * 错误码（mock-api 统一返回 { ok, data, error:{ code, message, field, data } }）
 * ------------------------------------------------------------------ */

export const ERROR_CODES = {
  PHONE_REQUIRED: 'PHONE_REQUIRED',
  PHONE_INVALID: 'PHONE_INVALID',
  PHONE_EXISTS: 'PHONE_EXISTS',
  PHONE_NOT_REGISTERED: 'PHONE_NOT_REGISTERED',
  CODE_REQUIRED: 'CODE_REQUIRED',
  CODE_INVALID_FORMAT: 'CODE_INVALID_FORMAT',
  CODE_NOT_SENT: 'CODE_NOT_SENT',
  CODE_WRONG: 'CODE_WRONG',
  CODE_EXPIRED: 'CODE_EXPIRED',
  CODE_INVALIDATED: 'CODE_INVALIDATED',
  CODE_RATE_LIMITED: 'CODE_RATE_LIMITED',
  CODE_DAILY_LIMIT: 'CODE_DAILY_LIMIT',
  NICKNAME_REQUIRED: 'NICKNAME_REQUIRED',
  NICKNAME_INVALID: 'NICKNAME_INVALID',
  NICKNAME_TAKEN: 'NICKNAME_TAKEN',
  PASSWORD_REQUIRED: 'PASSWORD_REQUIRED',
  PASSWORD_LENGTH: 'PASSWORD_LENGTH',
  PASSWORD_CHARSET: 'PASSWORD_CHARSET',
  PASSWORD_ILLEGAL_CHAR: 'PASSWORD_ILLEGAL_CHAR',
  PASSWORD_TOO_SIMPLE: 'PASSWORD_TOO_SIMPLE',
  PASSWORD_WRONG: 'PASSWORD_WRONG',
  PASSWORD_SAME_AS_OLD: 'PASSWORD_SAME_AS_OLD',
  CONFIRM_REQUIRED: 'CONFIRM_REQUIRED',
  CONFIRM_MISMATCH: 'CONFIRM_MISMATCH',
  OLD_PASSWORD_REQUIRED: 'OLD_PASSWORD_REQUIRED',
  OLD_PASSWORD_WRONG: 'OLD_PASSWORD_WRONG',
  EMAIL_INVALID: 'EMAIL_INVALID',
  EMAIL_TOO_LONG: 'EMAIL_TOO_LONG',
  EMAIL_TAKEN: 'EMAIL_TAKEN',
  HINT_REQUIRED: 'HINT_REQUIRED',
  HINT_LENGTH: 'HINT_LENGTH',
  HINT_ALL_DIGITS: 'HINT_ALL_DIGITS',
  QUESTION_REQUIRED: 'QUESTION_REQUIRED',
  ANSWER_REQUIRED: 'ANSWER_REQUIRED',
  ANSWER_INVALID: 'ANSWER_INVALID',
  REMIND_TYPE_REQUIRED: 'REMIND_TYPE_REQUIRED',
  TERMS_REQUIRED: 'TERMS_REQUIRED',
  CONFIRM_WORD_REQUIRED: 'CONFIRM_WORD_REQUIRED',
  CONFIRM_WORD_MISMATCH: 'CONFIRM_WORD_MISMATCH',
  RECEIVER_NAME_INVALID: 'RECEIVER_NAME_INVALID',
  RECEIVER_PHONE_INVALID: 'RECEIVER_PHONE_INVALID',
  RECEIVER_ADDRESS_INVALID: 'RECEIVER_ADDRESS_INVALID',
  QTY_INVALID: 'QTY_INVALID',
  QTY_STOCK: 'QTY_STOCK',
  SESSION_EXPIRED: 'SESSION_EXPIRED',
  UNAUTHORIZED: 'UNAUTHORIZED',
  ACCOUNT_LOCKED: 'ACCOUNT_LOCKED',
  PRODUCT_NOT_FOUND: 'PRODUCT_NOT_FOUND',
  CATEGORY_NOT_FOUND: 'CATEGORY_NOT_FOUND',
  CART_EMPTY: 'CART_EMPTY',
  ORDER_NOT_FOUND: 'ORDER_NOT_FOUND',
  NETWORK_ERROR: 'NETWORK_ERROR',
  NOT_FOUND: 'NOT_FOUND',
  SEARCH_QUERY_REQUIRED: 'SEARCH_QUERY_REQUIRED',
  SEARCH_QUERY_TOO_LONG: 'SEARCH_QUERY_TOO_LONG',
  // CR-05 B 端商品管理（批次货号 / 批次合格证明 / 参数录入）
  LOT_REQUIRED: 'LOT_REQUIRED',
  LOT_DUPLICATE: 'LOT_DUPLICATE',
  CERT_REQUIRED: 'CERT_REQUIRED',
  CERT_EXPIRED: 'CERT_EXPIRED',
  INVALID_PARAMS: 'INVALID_PARAMS',
  BATCH_NOT_READY: 'BATCH_NOT_READY',
  // 业务状态冲突 / 数量超限（此前误用 NOT_FOUND，会误导排查）
  STATE_CONFLICT: 'STATE_CONFLICT',
  // C 端「发布闲置」：本浏览器存储配额不足（图片是 dataURL，localStorage 只有约 5MB）
  QUOTA_EXCEEDED: 'QUOTA_EXCEEDED',
  // C 端「发布闲置」：个人卖家同时在售上限（≤5 件）
  IDLE_ON_SALE_LIMIT: 'IDLE_ON_SALE_LIMIT',
  QTY_LIMIT: 'QTY_LIMIT',
  NOTHING_TO_SELL: 'NOTHING_TO_SELL',
  // 制度C：零售履约与售后（纯状态机 order-after-sale.js 与本文件同名）
  FORBIDDEN: 'FORBIDDEN',
  ORDER_AMBIGUOUS: 'ORDER_AMBIGUOUS',
  ORDER_STATE_INVALID: 'ORDER_STATE_INVALID',
  SHIP_STATE_INVALID: 'SHIP_STATE_INVALID',
  SHIP_CARRIER_INVALID: 'SHIP_CARRIER_INVALID',
  SHIP_TRACKING_INVALID: 'SHIP_TRACKING_INVALID',
  AFTER_SALE_NOT_FOUND: 'AFTER_SALE_NOT_FOUND',
  AFTER_SALE_TYPE_INVALID: 'AFTER_SALE_TYPE_INVALID',
  AFTER_SALE_NOT_ALLOWED: 'AFTER_SALE_NOT_ALLOWED',
  AFTER_SALE_ALREADY_REFUNDED: 'AFTER_SALE_ALREADY_REFUNDED',
  AFTER_SALE_WINDOW_CLOSED: 'AFTER_SALE_WINDOW_CLOSED',
  AFTER_SALE_ACTIVE: 'AFTER_SALE_ACTIVE',
  // 激励纠偏 §1.1：同一订单售后申请生命周期总次数已达上限（3 次）
  AFTER_SALE_APPLY_LIMIT: 'AFTER_SALE_APPLY_LIMIT',
  AFTER_SALE_STATE_INVALID: 'AFTER_SALE_STATE_INVALID',
  AFTER_SALE_REASON_INVALID: 'AFTER_SALE_REASON_INVALID',
  AFTER_SALE_DECISION_NOTE_INVALID: 'AFTER_SALE_DECISION_NOTE_INVALID',
  AFTER_SALE_CARRIER_INVALID: 'AFTER_SALE_CARRIER_INVALID',
  AFTER_SALE_TRACKING_INVALID: 'AFTER_SALE_TRACKING_INVALID',
};

/* ------------------------------------------------------------------ *
 * 中文文案（01 §4 字段字典 / §5 交互规则原文，逐字对齐）
 * ------------------------------------------------------------------ */

export const MESSAGES = {
  common: {
    pleaseWait: '请稍候…',
    saving: '保存中…',
    loading: '加载中…',
    submitting: '提交中…',
    sending: '发送中…',
    retry: '重试',
    loadFailed: '加载失败，请重试',
    networkError: '网络异常，请稍后重试',
    saveFailed: '保存失败，请重试',
    saved: '已保存',
    back: '返回',
    cancel: '取消',
    confirm: '确认',
    ok: '知道了',
    goHome: '回首页',
    goShopping: '去逛逛',
    empty: '暂无数据',
    loginRequired: '请先登录',
    sessionExpired: '登录已过期，请重新登录',
  },
  phone: {
    required: '请输入手机号',
    invalid: '手机号格式不正确，请输入 11 位大陆手机号',
    exists: '该手机号已注册，请直接登录',
    notRegistered: '该手机号尚未注册，请先注册',
  },
  code: {
    required: '请输入验证码',
    invalidFormat: '验证码为 6 位数字',
    wrong: '验证码错误，还可尝试 {n} 次',
    expired: '验证码已过期，请重新获取',
    invalidated: '验证码已失效，请重新获取',
    notSent: '请先获取验证码',
    rateLimited: '操作过于频繁，请 {n}s 后再试',
    dailyLimit: '今日验证码发送次数已达上限，请明天再试',
    sent: '验证码已发送',
    getCode: '获取验证码',
    resend: '重新获取',
    countdown: '{n}s 后重发',
    devTip: '开发模式验证码：{code}（5 分钟内有效）',
    devTipExpired: '开发模式验证码：{code}（已失效）',
  },
  nickname: {
    required: '请输入昵称',
    invalid: '昵称需 2–16 个字符，仅支持中文、字母、数字和下划线',
    underscoreOnly: '昵称不能全部为下划线',
    taken: '该昵称已被使用，换一个试试',
    help: '昵称会显示在个人中心与订单页，之后可在「账号安全」中修改',
  },
  password: {
    required: '请输入密码',
    length: '密码需 8–20 位',
    charset: '密码需同时包含大写字母、小写字母和数字',
    illegalChar: '密码不能包含空格或中文字符',
    tooSimple: '该密码过于简单，请更换',
    wrong: '密码不正确，还可尝试 {n} 次',
    locked: '密码错误次数过多，请 15 分钟后再试，或改用验证码登录',
    sameAsOld: '新密码不能与当前密码相同',
    help: '设置后可用手机号 + 密码登录，也可以继续用验证码登录',
    updated: '密码已更新，下次登录请使用新密码',
    resetDone: '密码已重置，当前登录状态保持有效',
    switchToCode: '改用验证码登录',
    rememberMe: '记住我（30 天内免登录）',
    strength: {
      weak: '弱',
      medium: '中',
      strong: '强',
      weakHelp: '需 8–20 位，且包含大写字母、小写字母和数字',
      mediumHelp: '可用。再增加长度或加入符号会更安全',
      strongHelp: '强度不错',
    },
  },
  confirmPassword: {
    required: '请再次输入密码',
    mismatch: '两次输入的密码不一致',
  },
  oldPassword: {
    required: '请输入当前密码',
    wrong: '当前密码不正确',
  },
  email: {
    invalid: '邮箱格式不正确，例如 name@example.com',
    tooLong: '邮箱长度不能超过 64 个字符',
    taken: '该邮箱已被其他账号绑定',
    help: '用于找回密码与订单通知，之后可在「账号安全」中绑定',
    unbound: '未绑定',
  },
  hint: {
    required: '请输入密码提醒语',
    length: '提醒语需 10–50 个字符',
    allDigits: '提醒语不能全部为数字',
    help: '忘记密码时，这段提醒会显示给你本人，请不要直接写出密码',
    empty: '该账号还没有设置密码提醒',
  },
  security: {
    questionRequired: '请选择密保问题',
    answerRequired: '请输入密保答案',
    answerInvalid: '密保答案需 2–20 个字符，仅支持中文、字母和数字',
    answerOnlyYou: '答案只有你自己知道',
    reminderOf: '你当初留下的提醒是：',
  },
  remindType: { required: '请选择一种提醒方式', text: '自定义提醒语', question: '密保问题 + 答案' },
  terms: {
    required: '请先阅读并同意《用户服务协议》和《隐私政策》',
    text: '我已阅读并同意《用户服务协议》和《隐私政策》',
    loginNotice: '登录即表示同意《用户服务协议》与《隐私政策》',
    demoNotice: '该协议为演示内容，本次交付不提供正式文本。',
  },
  deleteAccount: {
    title: '注销账号',
    wordRequired: '请输入“注销”两个字以确认',
    wordMismatch: '确认词不正确，请输入“注销”',
    placeholder: '请输入“注销”两个字',
    ack: '我已了解上述后果',
    lines: [
      '注销后，本机保存的昵称、邮箱、密码提醒将被清除',
      '购物车将被清空，历史订单将无法在新账号中查看',
      '注销后可用同一手机号重新注册，但无法恢复原有数据',
    ],
    done: '账号已注销',
  },
  receiver: {
    nameInvalid: '收货人姓名需 2–12 个字符',
    phoneInvalid: '收货手机号格式不正确',
    addressInvalid: '详细地址需 5–60 个字符',
    empty: '暂无收货信息，下单时可填写',
  },
  quantity: {
    invalid: '数量需在 1–99 之间',
    stock: '库存不足，仅剩 {n} 件',
    limit: '已达该商品限购数量',
    min: '数量不能少于 1，如需删除请点删除',
  },
  cart: {
    emptyTitle: '购物车还是空的',
    emptyDesc: '周末特惠正在等你',
    addSuccess: '已加入购物车',
    removed: '已从购物车移除',
    removeConfirm: '确定从购物车移除「{title}」？',
    checkout: '结算',
    orderSuccess: '订单提交成功',
    totalLabel: '合计',
    discountLabel: '已优惠',
    selectAll: '全选',
    edit: '编辑',
    editDone: '完成',
    delete: '删除',
    settledWarning: '数据可能不是最新',
    // ---- CR-02 §3.4 新增（既有键一字未改）----
    title: '购物车',
    shopCount: '共 {n} 件',
    selectedCount: '已选 {n} 件',
    checkoutCount: '去结算({n})',
    deleteSelected: '删除选中({n})',
    lineSubtotal: '小计',
    invalidTitle: '失效商品 {n} 件',
    clearInvalid: '清空失效商品',
    emptyAllInvalidTitle: '购物车里的商品都已失效',
    emptyAllInvalidDesc: '可以清空后重新挑选',
    summaryTitle: '结算摘要',
    goodsAmount: '商品总额',
    payable: '应付合计',
    shipping: '运费',
    removeTitle: '移出购物车',
    checkoutTitle: '确认订单',
    submitOrder: '提交订单',
    selectShop: '选择 {shop} 的全部商品',
  },
  orders: {
    emptyTitle: '还没有订单',
    emptyDesc: '周末特惠正在等你，去挑几件吧',
    loadFailed: '订单加载失败',
    detail: '查看明细',
    hideDetail: '收起明细',
    buyAgain: '再次购买',
    buyAgainDone: '已加入购物车 {n} 件',
    total: '合计',
    discount: '已优惠',
    // ---- CR-02 §3.4 / §3.5 新增（既有键一字未改）----
    title: '我的订单',
    shopOthers: '等 {n} 家店铺',
    orderNo: '订单号',
    createdAt: '下单时间 {time}',
    itemsCount: '共 {n} 件',
    actionPay: '付款',
    actionCancel: '取消订单',
    actionLogistics: '查看物流',
    actionConfirm: '确认收货',
    actionReview: '评价',
    payTitle: '演示支付',
    payBody: '演示环境不接入真实支付，点击「模拟支付成功」后订单将标记为待发货。',
    payConfirm: '模拟支付成功',
    cancelTitle: '取消订单',
    cancelBody: '确定取消这笔订单？取消后无法恢复。',
    cancelBack: '再想想',
    cancelConfirm: '确定取消',
    receiveTitle: '确认收货',
    receiveBody: '确认已收到商品？确认后订单状态将变为「已完成」。',
    logisticsTitle: '物流信息',
    logisticsDelivery: '配送承诺：{text}',
    logisticsReceiver: '收货人：{name} {phone}',
    logisticsAddress: '地址：{address}',
    logisticsNote: '演示环境不接入真实物流，以上为订单快照信息。',
    toastPaid: '订单已标记为待发货',
    toastCanceled: '订单已取消',
    toastReceived: '已确认收货',
    actionInvalid: '当前订单状态不支持该操作',
    // 制度C：售后退款入口与动态文案
    actionAfterSale: '申请售后',
    actionAfterSaleRefund: '申请退款',
  },
  profile: {
    completeness: '资料完善度 {n}/4',
    complete: '资料已完善',
    goComplete: '去完善',
    security: '账号安全',
    receiverInfo: '收货信息',
    about: '关于定期购',
    logout: '退出登录',
    logoutConfirm: '确定退出登录？',
    logoutDone: '已退出登录',
    aboutTech: '零依赖原生 Web 实现，数据保存在本机浏览器',
    clearData: '清空演示数据',
    clearDataConfirm: '将清空本机保存的账号、购物车与订单数据，且不可恢复',
    pendingPay: '待付款',
    pendingShip: '待发货',
    shipping: '配送中',
    finished: '已完成',
    allOrders: '全部订单',
    savedThisWeek: '本周已省',
    myWeekend: '我的周末',
    switchAccount: '切换账号',
    // ---- CR-02 §3.5 新增（既有键一字未改）----
    memberLevel: '周末买手 Lv.{n} · 累计 {m} 单',
    memberTitle: '周末买手',
    orderShortcutTitle: '我的订单',
    viewAllOrders: '全部订单',
    toolGridTitle: '常用功能',
    toolReceiver: '收货信息',
    toolSecurity: '账号安全',
    toolSupport: '客服与帮助',
    toolAbout: '关于定期购',
    supportBody: '演示环境不接入真实客服。常见问题：配送时间见「周末达」说明；退换货见商详「售后服务」；账号问题见「账号安全」。',
  },
  onboarding: {
    title: '完善资料',
    banner: '首次登录需完善资料，完成后即可开始周末采购',
    stepLabel: '第 {n} / 4 步 · {name}',
    next: '下一步',
    prev: '上一步',
    skip: '跳过',
    skippable: '可跳过',
    saving: '保存中…',
    done: '资料已完善',
    doneTitle: '资料完善完成',
    doneDesc: '周末特惠正在等你',
    enterHome: '进入首页，开始周末采购',
    switchConfirm: '退出当前账号并返回登录页？',
    registerToast: '注册成功，先完善一下资料吧',
    completeBadge: '资料完善度 4/4',
    stepNames: { 1: '昵称', 2: '密码', 3: '邮箱', 4: '密码提醒' },
  },
  login: {
    title: '登录',
    tabCode: '验证码登录',
    tabPassword: '密码登录',
    submit: '登录',
    loggingIn: '登录中…',
    success: '登录成功',
    forgot: '忘记密码？',
    toRegister: '还没有账号？立即注册',
    registerBtn: '立即注册',
    toLogin: '已有账号？去登录',
    toLoginAction: '去登录',
    toRegisterAction: '去注册',
    registerTitle: '注册定期购',
    registerSub: '首次登录需完善昵称与密码，约 1 分钟',
    registerSubmit: '注册并登录',
    firstLoginNotice: '首次登录需完善资料',
  },
  notFound: {
    title: '页面不存在',
    desc: '地址可能输错了，或者这个页面还没做',
    category: '看我收藏的分类',
  },
  home: {
    brandLine: '定期购 · 搜你想买的',
    searchTitle: '搜你想买的',
    guestHeadline: '周末采购，一站备齐',
    searchPlaceholder: '搜一搜周末要囤的',
    deals: '周末特惠',
    dealsUpcoming: '{title} 即将开始 · 现在可以提前加购',
    recommend: '为你推荐',
    serviceOrder: '周五下单',
    serviceDelivery: '周末送达',
    serviceDeal: '周六周日限时特惠',
    dealEnded: '周末特惠已结束',
  },
  category: {
    title: '分类',
    searchTitle: '搜索结果',
    all: '全部',
    searchResult: '搜索「{q}」的结果 · 共 {n} 件',
    clearSearch: '清空搜索',
    emptySearchTitle: '没有找到与「{q}」相关的商品',
    emptySearchDesc: '试试更短的关键词，或看看这些分类',
    emptyCategory: '该分类暂无商品',
    viewAll: '看看全部商品',
    invalidCategory: '该分类不存在，已展示全部商品',
    // ---- CR-02 §3.1 新增（既有键一字未改）----
    filterButton: '筛选',
    subcategoryTitle: '二级分类',
  },
  product: {
    notFound: '商品不存在或已下架',
    backHome: '回首页看看',
    addToCart: '加入购物车',
    buyNow: '立即购买',
    soldOut: '已售罄',
    specTitle: '规格',
    quantity: '数量',
    inCart: '购物车中已有 {n} 件',
    similar: '同类推荐',
    detail: '商品详情',
    sold: '已售 {n}',
    rating: '好评率 {n}%',
    dealLeft: '周末特惠还剩 ',
    serviceDelivery: '周末达 · 本周六或周日 09:00–18:00 送达',
    serviceReturn: '支持 7 天无理由',
    servicePay: '演示环境不接入支付',
    // ---- CR-02 §3.2 新增（既有键一字未改）----
    recommend: '猜你喜欢',
    recommendSub: '同分类热销',
    score: '{score} 分',
    reviewCount: '{count} 条评价',
    stockLeft: '库存 {n} 件',
    maxBuy: '最多可购 {n} 件',
    skuOutOfStock: '缺货',
    skuGroupCount: '共 {n} 组规格',
    galleryLabel: '商品图片',
    galleryPrev: '上一张',
    galleryNext: '下一张',
    thumbLabel: '查看第 {n} 张图片',
    tabDetail: '商品详情',
    tabParams: '规格参数',
    tabService: '售后服务',
    tabReviews: '用户评价',
    serviceTitle: '服务承诺',
    actionContact: '客服',
    actionCart: '购物车',
    cartBadge: '购物车，{n} 件商品',
    supportTitle: '客服与帮助',
  },
  forgot: {
    title: '找回密码',
    step1: '手机号',
    step2: '验证码',
    step3: '新密码',
    next: '下一步',
    resend: '重新获取验证码',
    backToLogin: '返回登录',
    resetTitle: '密码已重置',
    hintCardTitle: '你的密码提醒',
    noHintDesc: '登录后可在「个人中心 → 账号安全」中补充',
    stepGuard: '请先完成上一步',
    newPassword: '新密码',
    confirmNewPassword: '确认新密码',
  },
  securityPage: {
    title: '账号安全',
    groupAccount: '账号信息',
    groupSecurity: '安全设置',
    groupDanger: '账号操作',
    phone: '登录手机号',
    phoneLocked: '不可修改',
    nickname: '昵称',
    email: '邮箱',
    password: '登录密码',
    passwordHint: '密码提醒',
    passwordSet: '已设置 · 最近修改 {date}',
    passwordUnset: '未设置',
    emailUnset: '未绑定',
    hintUnset: '未设置',
    deleteAccount: '注销账号',
    bindEmail: '绑定邮箱',
    rebindEmail: '换绑邮箱',
    changeNickname: '修改昵称',
    changePassword: '修改密码',
    changeHint: '修改密码提醒',
    notSet: '去设置',
    saving: '保存中…',
    emailUpdated: '邮箱已更新',
    sessionKept: '密码已重置，当前登录状态保持有效',
  },
  /**
   * C 路线数据搬迁（导出 / 导入）。
   * 演示环境数据只存在本浏览器：换设备 / 清缓存会丢，所以给用户一个手动搬迁入口。
   */
  dataPort: {
    title: '数据备份',
    desc: '演示环境数据只存在本浏览器。换设备或清缓存会丢失，可导出备份。',
    export: '导出我的数据',
    import: '导入数据',
    lastExport: '上次导出：{time}',
    neverExported: '从未导出',
    exported: '已导出 {n} 条数据',
    exportEmpty: '当前没有可导出的数据',
    exportFailed: '导出失败，请稍后重试',
    importTitle: '确认导入数据',
    importSummary: '将合并 {added} 条，跳过 {skipped} 条',
    importRejected: '另有 {n} 条数据不完整，将被忽略',
    importNote: '导入只增不删：本地已有的同一条数据不会被覆盖。',
    importMismatch: '注意：该备份来自其他账号（{userId}），导入后会挂到当前账号下。',
    importDone: '已导入 {added} 条，跳过 {skipped} 条',
    importNothing: '备份文件里没有可导入的新数据',
    importReload: '页面即将刷新以显示新数据',
    importFailed: '导入失败，请稍后重试',
    readFailed: '文件读取失败，请重新选择',
    chooseFile: '请选择备份文件',
  },
  // CR-01 01b §9.4 MESSAGES.search（文案逐字对齐，旧键保留兼容）
  search: {
    placeholder: '搜索商品，如：耳机',
    button: '搜索',
    submit: '搜索',
    hot: '热门：',
    history: '历史：',
    hotPrefix: '热门：',
    historyPrefix: '历史：',
    clearHistory: '清空',
    clearHistoryConfirm: '确定清空搜索历史？',
    historyCleared: '搜索历史已清空',
    resultTitle: '搜索结果',
    resultCount: '找到 {n} 件商品',
    resultTook: '耗时 {n} ms',
    resultMeta: '找到 {total} 件商品 · 用时 {elapsed}ms',
    searching: '正在搜索…',
    emptyTitle: '没有找到「{q}」相关的商品',
    noResult: '没有找到「{q}」相关的商品',
    emptyDesc: '换个说法试试，或看看大家都在搜',
    noResultSub: '换个说法试试，或看看大家都在搜',
    emptyHot: '热门搜索',
    queryEcho: '搜索「{q}」',
    emptyQuery: '请输入搜索关键词',
    invalidQuery: '请输入有效的搜索关键词',
    queryTooLong: '搜索关键词最多 20 个字',
    recorded: '已记录本次搜索',
    matchScore: '匹配度 {n}%',
    matchRate: '匹配度 {n}%',
    similar: '相近商品',
    related: '相近商品',
    relatedSub: '没有完全匹配的词，你可能想找',
    hotThisWeek: '本周热销',
    resetKeyword: '清空关键词重新搜索',
    loadMore: '加载更多（还剩 {n} 条）',
    allLoaded: '已显示全部 {total} 条结果',
    truncated: '（仅展示前 100 条）',
    suggestCount: '{n} 件商品',
    hitPrefix: '命中：',
    startHint: '输入关键词开始搜索',
    startHintSub: '试试「耳机」「保温杯」这类词，支持错别字容错',
    searchFailed: '搜索失败，请重试',
    backFirstPage: '已回到第一页',
    rankEmpty: '暂无{win}统计，先看看热销商品',
    metricSearch: '搜索 {n} 次',
    metricDeal: '成交 {n} 件',
    metricSales: '累计销量 {n}',
    searchBoardTitle: '最近高频搜索榜',
    dealBoardTitle: '最近高频成交榜',
  },
  ranking: {
    searchTitle: '最近高频搜索榜',
    dealTitle: '最近高频成交榜',
    day: '日榜',
    week: '周榜',
    searchMetric: '搜索 {n} 次',
    dealMetric: '成交 {n} 件',
    empty: '暂无{win}统计，先看看热销商品',
    topBadge: 'TOP {n}',
    windowLabel: '统计窗口：最近 {n}',
    dayWindow: '24 小时',
    weekWindow: '7 天',
    generated: '由真实搜索 / 成交事件聚合实时计算',
    loadFailed: '榜单加载失败',
  },
  session: {
    logoutElsewhere: '账号已在其他页面退出登录',
  },
  empty: {
    cart: '购物车还是空的',
    orders: '还没有订单',
  },
};

/** 字段 → 中文标签（label for 用） */
export const FIELD_LABELS = {
  phone: '手机号',
  smsCode: '短信验证码',
  nickname: '昵称',
  password: '密码',
  confirmPassword: '确认密码',
  oldPassword: '当前密码',
  newPassword: '新密码',
  email: '邮箱',
  passwordHintText: '密码提醒语',
  securityQuestion: '密保问题',
  securityAnswer: '密保答案',
  rememberMe: '记住我',
  agreeTerms: '协议勾选',
  deleteConfirmWord: '注销确认词',
  receiverName: '收货人',
  receiverPhone: '收货手机号',
  receiverAddress: '详细地址',
  searchKeyword: '搜索关键词',
  quantity: '购买数量',
};

/** 命中字段中文名（01b §6.4：命中：商品名 / 关键词） */
FIELD_LABELS.hit = FIELD_HIT_LABELS;

/** 脱敏文本模板 */
export const MASK = {
  PHONE_STARS: '****',
  EMAIL_STARS: '***',
};

/* ================================================================== *
 * CR-02 · 展示页增量（变更单 docs/07-cr02-display-pages.md；设计稿 docs/08 §4 / §5 / §7）
 * 归属：F（数据层与共享组件）。纪律：只增不改——上面的既有导出与文案一字未动。
 *
 * 本区块同时是 api 与 components 共用的「纯派生层」：
 *   1) 顶层不访问 window / document / localStorage，node 可直接 import 断言；
 *   2) 金额一律整数分（*Cents）；只有 URL / 表单口径的 min / max 用「元」（§3.1.3 明确单位元，整数）；
 *   3) 所有派生对同一输入完全确定（不使用 Math.random / Date.now）。
 * ================================================================== */

/* ----------------- A. 分页 / 排序 / 店铺 / 服务承诺 ----------------- */

/** 分类页每页条数（§3.1.3：每页 12 件，18 件正好 2 页，可稳定验收 CR02-4） */
export const CATALOG_PAGE_SIZE = 12;
/** 每页条数上限（防御异常入参，避免一次渲染上千张卡） */
export const CATALOG_PAGE_SIZE_MAX = 60;

/** 排序项 → 中文名（由 SORT_OPTIONS 派生，避免第二份真源） */
export const SORT_LABELS = Object.fromEntries(SORT_OPTIONS.map((option) => [option.key, option.label]));

/** 排序键是否合法；非法值一律回落 default（与 getProducts 既有行为一致） */
export function isSortKey(key) {
  return CATALOG_SORT_KEYS.indexOf(key) >= 0;
}

/** 千分位（用于「3,260 条评价」这类计数，与金额的 formatCents 分开） */
export function formatCount(value) {
  const num = Number(value);
  const safe = Number.isFinite(num) ? Math.trunc(num) : 0;
  return String(safe).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 演示店铺（E §5.3：6 分类 → 4 店铺；不新增实体、不写库、不做店铺主页） */
export const SHOPS = [
  { id: 'shop-fresh', name: '周末鲜生', desc: '生鲜果蔬 · 冷链直发' },
  { id: 'shop-market', name: '囤货超市', desc: '米面粮油 · 零食乳饮' },
  { id: 'shop-clean', name: '洁净生活馆', desc: '家清日用' },
  { id: 'shop-digital', name: '数码运动旗舰店', desc: '数码家电 · 运动户外' },
];

export const SHOP_BY_CATEGORY = {
  'cat-fresh': 'shop-fresh',
  'cat-staple': 'shop-market',
  'cat-snack': 'shop-market',
  'cat-home': 'shop-clean',
  'cat-digital': 'shop-digital',
  'cat-sport': 'shop-digital',
  'cat-industrial': 'shop-market',
  // 2026-12-24 新增分类：家用电器归数码家电旗舰店，工业设备沿用工业品所在的囤货超市（不新增店铺实体）
  'cat-appliance': 'shop-digital',
  'cat-industrial-equipment': 'shop-market',
};

/** 分类 → 店铺对象；未知分类回落「囤货超市」并保持字段完整（页面不得出现 undefined） */
export function shopOfCategory(categoryId) {
  const shopId = SHOP_BY_CATEGORY[categoryId] || 'shop-market';
  return SHOPS.find((shop) => shop.id === shopId) || SHOPS[1];
}

export function shopNameOf(shopId) {
  const shop = SHOPS.find((item) => item.id === shopId);
  return shop ? shop.name : SHOPS[1].name;
}

/** 服务承诺（详情页 4 条，顺序固定；常量，不落库） */
export const PRODUCT_SERVICES = [
  { key: 'delivery', icon: 'truck', title: '周末达', desc: '本周六或周日 09:00–18:00 送达' },
  { key: 'return', icon: 'refresh', title: '7 天无理由退换', desc: '签收后 7 天内不影响二次销售可退换' },
  { key: 'genuine', icon: 'shield', title: '正品保障', desc: '假一赔十' },
  { key: 'demo', icon: 'info', title: '演示环境不接入支付', desc: '下单不产生真实扣款' },
];
export const PRODUCT_SERVICE_KEYS = PRODUCT_SERVICES.map((service) => service.key);

/** 「售后服务」Tab 的 4 条正文（§3.2.6，逐字对齐） */
export const AFTER_SALE_ITEMS = [
  { key: 'delivery', title: '周末达', text: '本周六或周日 09:00–18:00 送达，节假日顺延' },
  { key: 'return', title: '7 天无理由', text: '签收后 7 天内不影响二次销售可退换' },
  { key: 'genuine', title: '正品保障', text: '演示项目，所有商品均为示例数据' },
  { key: 'demo', title: '演示环境', text: '演示环境不接入支付与退款' },
];

/* ----------------- B. 筛选维度（品牌 / 价格 / 服务标签） ----------------- */

/**
 * 价格档位（§3.1.3：data-price ∈ 0-5000 / 5000-10000 / 10000-20000 / 20000-，**单位分**）
 * 区间口径：左闭右开 [minCents, maxCents)；maxCents = null 表示无上限。
 * 验收口径见 docs/08 §9 A4：「100–200 元」= [¥100.00, ¥200.00)。
 */
export const PRICE_RANGES = [
  { key: '0-5000', label: '50 元以下', minCents: 0, maxCents: 5000 },
  { key: '5000-10000', label: '50–100 元', minCents: 5000, maxCents: 10000 },
  { key: '10000-20000', label: '100–200 元', minCents: 10000, maxCents: 20000 },
  { key: '20000-', label: '200 元以上', minCents: 20000, maxCents: null },
];
export const PRICE_RANGE_ALL = 'all';

/**
 * 服务标签（§3.1.3：data-filter-tag ∈ deal / weekend / inStock）
 * 命中口径（**必须与 facets 的命中数一致**）：
 *   deal   → 有 dealId（周末特惠商品）
 *   weekend→ 标签含「周末达」或「冷链直发」（周末达服务覆盖，seed 命中 6 件）
 *   inStock→ stock > 0
 */
export const FILTER_TAGS = [
  { key: 'deal', label: '只看周末特惠', short: '周末特惠' },
  { key: 'weekend', label: '只看周末达', short: '周末达' },
  { key: 'inStock', label: '仅看有货', short: '有货' },
];
export const FILTER_TAG_KEYS = FILTER_TAGS.map((tag) => tag.key);
export const OTHER_CATEGORY_KEY = 'all';

const centsOf = (value) => {
  const num = Number(value);
  return Number.isFinite(num) ? Math.round(num) : 0;
};

const finiteOrNull = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
};

const stringList = (value) => {
  if (Array.isArray(value)) return value.map((item) => String(item)).filter(Boolean);
  if (typeof value === 'string' && value.trim()) return value.split(',').map((item) => item.trim()).filter(Boolean);
  return [];
};

/**
 * 空筛选值（FilterPanel / URL 的双向载体）
 * 注意：**不含 params 键** —— 无参数筛选时 `normalizeFilterValue` 也不输出该键，
 * 两者保持 deepEqual 一致（validate 的 CR-02-14 / CR-02-17 冻结了这个键集合）。
 */
export function emptyFilterValue() {
  return { brands: [], price: '', minCents: null, maxCents: null, tags: [] };
}

/**
 * 归一化参数筛选（CR-05 §5 买家端 facets）
 * 形状：`{ [paramKey]: string[] }`，如 `{ origin: ['黑龙江五常'], grade: ['一级'] }`。
 * 只接受 `params[].filterable === true` 用到的 key（`[a-z][a-z0-9_-]{0,23}`）与短值，防止 URL 夹带。
 */
export function normalizeParamFilters(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const result = {};
  for (const [rawKey, rawValues] of Object.entries(source)) {
    const key = String(rawKey || '').trim().toLowerCase();
    if (!/^[a-z][a-z0-9_-]{0,23}$/.test(key)) continue;
    const values = stringList(rawValues)
      .map((item) => String(item).trim().slice(0, 30))
      .filter(Boolean)
      .slice(0, 12);
    if (values.length) result[key] = values;
  }
  return result;
}

/**
 * 归一化筛选值：**唯一**接受的内部形状
 *   { brands: string[], price: string, minCents, maxCents, tags: string[], params: {key: string[]} }
 * 兼容 FilterPanel 的「元」口径：min / max（整数元）自动 ×100 转为分（§3.1.3）。
 */
export function normalizeFilterValue(value) {
  const source = value && typeof value === 'object' ? value : {};
  const brands = stringList(source.brands);
  const tags = stringList(source.tags).filter((tag) => FILTER_TAG_KEYS.indexOf(tag) >= 0);
  const price = PRICE_RANGES.some((range) => range.key === source.price) ? String(source.price) : '';
  let minCents = finiteOrNull(source.minCents);
  let maxCents = finiteOrNull(source.maxCents);
  if (minCents === null && finiteOrNull(source.min) !== null) minCents = Math.round(finiteOrNull(source.min) * 100);
  if (maxCents === null && finiteOrNull(source.max) !== null) maxCents = Math.round(finiteOrNull(source.max) * 100);
  if (minCents !== null && minCents < 0) minCents = 0;
  if (maxCents !== null && maxCents < 0) maxCents = 0;
  if (minCents !== null && maxCents !== null && minCents > maxCents) {
    const swap = minCents;
    minCents = maxCents;
    maxCents = swap;
  }
  const params = normalizeParamFilters(source.params);
  // 国标（多选，OR 语义）：只在真的有选中值时才输出 —— 与 params 同样处理，
  // 保证「不传 standards 时 normalizeFilterValue 的键集合与改动前完全一致」（CR-02-14 有 deepEqual）。
  const standards = (Array.isArray(source.standards) ? source.standards : [])
    .map((v) => normalizeStandardNumber(v) || String(v === undefined || v === null ? '' : v).trim())
    .filter(Boolean);
  const result = { brands, price, minCents, maxCents, tags };
  // 只在真的带参数筛选时才输出 params 键：CR-02-14 用 deepEqual 断言了「无筛选」时的键集合
  if (Object.keys(params).length) result.params = params;
  if (standards.length) result.standards = standards;
  return result;
}

export function isEmptyFilterValue(value) {
  const normalized = normalizeFilterValue(value);
  return (
    normalized.brands.length === 0 &&
    !normalized.price &&
    normalized.minCents === null &&
    normalized.maxCents === null &&
    normalized.tags.length === 0 &&
    (normalized.standards || []).length === 0 &&
    Object.keys(normalized.params || {}).length === 0
  );
}

/** 单个服务标签命中判定 */
export function matchFilterTag(product, tagKey) {
  const item = product || {};
  if (tagKey === 'deal') return Boolean(item.dealId);
  if (tagKey === 'weekend') {
    const tags = Array.isArray(item.tags) ? item.tags : [];
    return tags.indexOf('周末达') >= 0 || tags.indexOf('冷链直发') >= 0;
  }
  if (tagKey === 'inStock') return Number(item.stock) > 0;
  return true;
}

/**
 * 商品某一可筛选参数的取值集合（key → 值数组）
 * 只认 `filterable === true` 且带 `key` 的行 —— 未标记的字段不参与 facets。
 */
export function productParamMap(product) {
  const rows = product && Array.isArray(product.params) ? product.params : [];
  const map = {};
  for (const row of rows) {
    if (!row || row.filterable !== true || !row.key) continue;
    const key = String(row.key);
    if (!map[key]) map[key] = [];
    if (map[key].indexOf(row.value) < 0) map[key].push(String(row.value));
  }
  return map;
}

/**
 * 参数筛选命中判定（维度内「或」、维度间「与」）
 * **向后兼容**：没有 `params` 的商品**不参与**该维度过滤（不会被误筛掉）。
 */
export function matchParamFilters(product, params) {
  const filters = params && typeof params === 'object' ? params : {};
  const keys = Object.keys(filters);
  if (!keys.length) return true;
  const map = productParamMap(product);
  // 修复（2026-12-12）：原先「商品没有任何可筛参数 → return true 无条件通过」，
  // 导致按品牌/产地筛选时，缺该参数的商品仍被返回（计数虚高、结果错误）。
  // 正确语义：按某个 key 筛选时，商品在该 key 上没有匹配值 → 不命中。
  for (const key of keys) {
    const wanted = filters[key];
    if (!Array.isArray(wanted) || !wanted.length) continue;
    const own = map[key] || [];
    if (!own.some((value) => wanted.indexOf(value) >= 0)) return false;
  }
  return true;
}

/**
 * 单个商品是否命中筛选值。维度间「与」，维度内：品牌「或」、服务标签「与」、参数「或」。
 * 预设价格档 [min, max)；自定义 min / max 为闭区间 [min, max]（用户输入「最高 200 元」含 200）。
 */
export function matchFilterValue(product, value) {
  const normalized = normalizeFilterValue(value);
  const item = product || {};
  if (normalized.brands.length && normalized.brands.indexOf(item.brand) < 0) return false;
  const price = centsOf(item.priceCents);
  if (normalized.price) {
    const range = PRICE_RANGES.find((entry) => entry.key === normalized.price);
    if (range) {
      if (price < range.minCents) return false;
      if (range.maxCents !== null && price >= range.maxCents) return false;
    }
  }
  if (normalized.minCents !== null && price < normalized.minCents) return false;
  if (normalized.maxCents !== null && price > normalized.maxCents) return false;
  if (normalized.tags.length && !normalized.tags.every((tag) => matchFilterTag(item, tag))) return false;
  if (!matchParamFilters(item, normalized.params)) return false;
  // 国标：多选 OR；选合并项 `GB 2762` 会命中 `GB 2762-2022`（基础号前缀匹配）
  if (normalized.standards && normalized.standards.length && !matchesStandardSelection(item, normalized.standards)) return false;
  return true;
}

/** 商品列表按筛选值过滤（顺序保持不变） */
export function filterProducts(products, value) {
  const list = Array.isArray(products) ? products : [];
  const normalized = normalizeFilterValue(value);
  if (isEmptyFilterValue(normalized)) return list.slice();
  return list.filter((product) => matchFilterValue(product, normalized));
}

/**
 * 筛选面板的分面命中数（E §5.3 / 验收 A4 的**唯一**口径）：
 * 每一项的 count = 「除该维度自身条件外，其余条件全部生效」下命中的商品数；
 * count === 0 的选项必须由页面渲染为禁用态（E1 易错点：必须先本地算出命中数）。
 */
export function computeFacets(products, value) {
  const list = Array.isArray(products) ? products : [];
  const current = normalizeFilterValue(value);
  const countWith = (override) =>
    list.filter((product) => matchFilterValue(product, { ...current, ...override })).length;

  const brandOrder = [];
  for (const product of list) {
    const brand = product && product.brand ? String(product.brand) : '';
    if (brand && brandOrder.indexOf(brand) < 0) brandOrder.push(brand);
  }
  const brands = brandOrder.map((brand) => {
    const count = countWith({ brands: [brand] });
    return { value: brand, label: brand, count, disabled: count === 0 };
  });

  const prices = PRICE_RANGES.map((range) => {
    const count = countWith({ price: range.key, minCents: null, maxCents: null });
    return { key: range.key, label: range.label, count, disabled: count === 0 };
  });

  const tags = FILTER_TAGS.map((tag) => {
    const selected = current.tags.indexOf(tag.key) >= 0;
    const nextTags = selected ? current.tags : current.tags.concat(tag.key);
    const count = countWith({ tags: nextTags });
    return { key: tag.key, label: tag.label, short: tag.short, count, disabled: count === 0 && !selected };
  });

  // CR-05：参数筛选面（只收 filterable + key 的行；同一个 key 跨商品聚合，label 取首个出现的行标签）
  const paramLabels = {};
  const paramValues = {};
  for (const product of list) {
    const rows = product && Array.isArray(product.params) ? product.params : [];
    for (const row of rows) {
      if (!row || row.filterable !== true || !row.key) continue;
      const key = String(row.key);
      if (!paramLabels[key]) paramLabels[key] = String(row.label || key);
      if (!paramValues[key]) paramValues[key] = [];
      if (paramValues[key].indexOf(row.value) < 0) paramValues[key].push(String(row.value));
    }
  }
  const params = Object.keys(paramLabels).sort().map((key) => {
    const currentParams = current.params || {};
    const selected = Array.isArray(currentParams[key]) ? currentParams[key] : [];
    const values = paramValues[key].map((value) => {
      const isSelected = selected.indexOf(value) >= 0;
      const nextParams = { ...currentParams, [key]: isSelected ? selected : selected.concat(value) };
      const count = countWith({ params: nextParams });
      return { value, label: value, count, disabled: count === 0 && !isSelected, selected: isSelected };
    });
    return { key, label: paramLabels[key], values };
  });

  const total = list.filter((product) => matchFilterValue(product, current)).length;
  // 国标 facet（additive）：按基础号合并（GB 2762 与 GB 2762-2022 合为一项、count 相加），
  // count 用「只追加这一项」的口径重算（与其它 facet 的 disabled 逻辑一致）
  const standards = {
    values: buildStandardsFacetMerged(list).map((row) => {
      const count = countWith({ standards: [row.value] });
      return { ...row, count, disabled: count === 0 };
    }),
  };
  return { brands, prices, tags, params, standards, total };
}

/** 筛选值 → 已选条件 chip 数组（键形如 brand:声阔 / price / tag:deal，§3.1.3） */
export function toFilterItems(value) {
  const normalized = normalizeFilterValue(value);
  const items = [];
  for (const brand of normalized.brands) {
    items.push({ key: 'brand:' + brand, label: MESSAGES.filter.chipBrand.replace('{value}', brand), kind: 'brand', value: brand });
  }
  if (normalized.price) {
    const range = PRICE_RANGES.find((entry) => entry.key === normalized.price);
    items.push({ key: 'price', label: MESSAGES.filter.chipPrice.replace('{label}', range ? range.label : normalized.price), kind: 'price' });
  } else if (normalized.minCents !== null || normalized.maxCents !== null) {
    const min = normalized.minCents === null ? null : Math.round(normalized.minCents / 100);
    const max = normalized.maxCents === null ? null : Math.round(normalized.maxCents / 100);
    let label;
    if (min !== null && max !== null) label = MESSAGES.filter.chipPriceCustom.replace('{min}', min).replace('{max}', max);
    else if (min !== null) label = MESSAGES.filter.chipPriceMin.replace('{min}', min);
    else label = MESSAGES.filter.chipPriceMax.replace('{max}', max);
    items.push({ key: 'price-custom', label, kind: 'price-custom' });
  }
  for (const tag of normalized.tags) {
    const entry = FILTER_TAGS.find((item) => item.key === tag);
    items.push({ key: 'tag:' + tag, label: entry ? entry.short : tag, kind: 'tag', value: tag });
  }
  // 国标筛选 chip（键形如 std:GB 2762，可移除、可回放）
  for (const standard of normalized.standards || []) {
    items.push({ key: 'std:' + standard, label: MESSAGES.filter.chipStandard.replace('{value}', standard), kind: 'standard', value: standard });
  }
  // CR-05：参数筛选 chip（键形如 param:origin:黑龙江五常，可回放）
  for (const [key, values] of Object.entries(normalized.params || {})) {
    for (const value of values) {
      items.push({ key: 'param:' + key + ':' + value, label: value, kind: 'param', paramKey: key, value });
    }
  }
  return items;
}

/** 移除一个已选条件（键与 toFilterItems 的 key 一致），返回新的筛选值 */
export function removeFilterItem(value, key) {
  const normalized = normalizeFilterValue(value);
  const text = String(key || '');
  if (text.indexOf('brand:') === 0) {
    const brand = text.slice(6);
    return { ...normalized, brands: normalized.brands.filter((item) => item !== brand) };
  }
  if (text === 'price') return { ...normalized, price: '' };
  if (text === 'price-custom') return { ...normalized, minCents: null, maxCents: null };
  if (text.indexOf('tag:') === 0) {
    const tag = text.slice(4);
    return { ...normalized, tags: normalized.tags.filter((item) => item !== tag) };
  }
  if (text.indexOf('std:') === 0) {
    const standard = text.slice(4);
    return { ...normalized, standards: (normalized.standards || []).filter((item) => item !== standard) };
  }
  if (text.indexOf('param:') === 0) {
    const rest = text.slice(6);
    const split = rest.indexOf(':');
    if (split > 0) {
      const key = rest.slice(0, split);
      const value = rest.slice(split + 1);
      const current = (normalized.params || {})[key] || [];
      const next = { ...(normalized.params || {}) };
      const remaining = current.filter((item) => item !== value);
      if (remaining.length) next[key] = remaining;
      else delete next[key];
      return { ...normalized, params: next };
    }
  }
  return normalized;
}

/** 国标筛选在 URL 里的键：**可重复**（`std=GB%2FT+20808&std=GB+15979`，多选 OR） */
export const STANDARD_QUERY_KEY = 'std';

/** 筛选值 → URL query 片段（只输出非空键；min / max 为整数元；国标 std 为数组、参数筛选用 pf_<key>） */
export function filterValueToQuery(value) {
  const normalized = normalizeFilterValue(value);
  const query = {};
  if (normalized.brands.length) query.brands = normalized.brands.join(',');
  if (normalized.price) query.price = normalized.price;
  if (normalized.minCents !== null) query.min = String(Math.round(normalized.minCents / 100));
  if (normalized.maxCents !== null) query.max = String(Math.round(normalized.maxCents / 100));
  if (normalized.tags.length) query.tags = normalized.tags.join(',');
  // 数组值由页面写 URL 时用 append 展开成重复参数（单值仍是数组，保证「空 ↔ 空」往返一致）
  if ((normalized.standards || []).length) query[STANDARD_QUERY_KEY] = normalized.standards.slice();
  for (const [key, values] of Object.entries(normalized.params || {})) {
    if (values.length) query[PARAM_QUERY_PREFIX + key] = values.join(',');
  }
  return query;
}

/** 从 query 里抽出国标筛选（`std` 可能是单个字符串，也可能是重复参数聚合成的数组） */
export function standardFiltersFromQuery(raw) {
  const source = Array.isArray(raw) ? raw : String(raw === undefined || raw === null ? '' : raw).split(',');
  return source.map((item) => String(item === undefined || item === null ? '' : item).trim()).filter(Boolean);
}


/** 参数筛选在 URL 里的键前缀（`pf_brand=声阔`）；FILTER_QUERY_KEYS 需含所有前缀形态 */
export const PARAM_QUERY_PREFIX = 'pf_';

/** 从 query 里抽出参数筛选（只认 pf_ 前缀的键） */
export function paramFiltersFromQuery(query) {
  const source = query && typeof query === 'object' ? query : {};
  const params = {};
  for (const [key, value] of Object.entries(source)) {
    if (key.indexOf(PARAM_QUERY_PREFIX) !== 0) continue;
    params[key.slice(PARAM_QUERY_PREFIX.length)] = String(value || '').split(',');
  }
  return normalizeParamFilters(params);
}

/** URL query → 筛选值（与 filterValueToQuery 互逆） */
export function filterValueFromQuery(query) {
  const source = query && typeof query === 'object' ? query : {};
  return normalizeFilterValue({
    brands: source.brands,
    price: source.price,
    min: finiteOrNull(source.min),
    max: finiteOrNull(source.max),
    tags: source.tags,
    standards: standardFiltersFromQuery(source[STANDARD_QUERY_KEY]),
    params: paramFiltersFromQuery(source),
  });
}

/* ----------------- C. 商品侧派生字段（§5.2） ----------------- */

/** 「新品」排序的时间基准：2024-05-01T00:00:00+08:00 */
export const SEED_LISTED_BASE = 1714521600000;
/** 相邻两条商品的上架间隔：36 小时（§5.2 listedAt 规则） */
export const LISTED_STEP_MS = 36 * 3600 * 1000;

/** 上架时间：SEED_LISTED_BASE + index × 36h（index = 商品在种子数组中的下标，0–17） */
export function listedAtOf(index) {
  const num = Number(index);
  const safe = Number.isFinite(num) ? Math.max(0, Math.trunc(num)) : 0;
  return SEED_LISTED_BASE + safe * LISTED_STEP_MS;
}

/**
 * 5 分制评分：Math.round(好评率 / 2) / 10（§5.2 规则列，保留 1 位小数，范围 0–5）
 * 注：E 稿括注「好评率 97 → 4.85 → 4.8」与规则列自相矛盾，本实现以**规则列**为准（p-1013 得 4.9）。
 */
export function ratingScoreOf(product) {
  const rating = Number(product && product.rating);
  if (!Number.isFinite(rating)) return 0;
  const score = Math.round(rating / 2) / 10;
  return Math.min(5, Math.max(0, Math.round(score * 10) / 10));
}

/** 评价条数：Math.max(12, Math.round(sales × 0.42))（§5.2，确定性） */
export function reviewCountOf(product) {
  const sales = Number(product && product.sales);
  if (!Number.isFinite(sales) || sales <= 0) return 12;
  return Math.max(12, Math.round(sales * 0.42));
}

/** SKU 第二组（颜色）只对数码家电追加；不改价、不参与 lineId（§5.2） */
export const SKU_COLOR_GROUP_ID = 'g-color';
export const SKU_COLOR_GROUP_LABEL = '颜色';
export const SKU_COLOR_OPTIONS = [
  { id: 's-black', label: '曜石黑', priceDeltaCents: 0 },
  { id: 's-white', label: '月光白', priceDeltaCents: 0 },
];
/** 演示用「缺货」固定项：stock 恒为 0，只影响 UI 可选择性，不写库（§5.2） */
export const SKU_OUT_OF_STOCK_IDS = ['s-white'];
export const SKU_COLOR_CATEGORY_ID = 'cat-digital';

/** 某 SKU 选项的库存（§5.2：单组时取商品库存；缺货演示项固定 0） */
export function skuStockOf(product, optionId) {
  const item = product || {};
  const stock = Number(item.stock);
  const safe = Number.isFinite(stock) && stock > 0 ? Math.trunc(stock) : 0;
  if (SKU_OUT_OF_STOCK_IDS.indexOf(String(optionId)) >= 0) return 0;
  if (!safe) return 0;
  // QA-CR02-03 修复：原先所有规格共用商品总库存，导致验收点 CR02-7
  // 「切换 SKU → 价格与库存同步变化」在界面上**永远观察不到库存变化**。
  // 这里按规格序号做确定性分配：第 1 项=全量，第 2 项=60%，第 3 项及以后=30%（下限 1），
  // 既让库存差异可见，又保持纯粹函数、可被 node 断言。
  const specs = Array.isArray(item.specs) ? item.specs : [];
  const index = specs.findIndex((spec) => spec && spec.id === optionId);
  if (index <= 0) return safe;
  const factor = index === 1 ? 0.6 : 0.3;
  return Math.max(1, Math.floor(safe * factor));
}

/** 规格分组：由 specLabel / specs 派生第一组；数码家电追加「颜色」第二组 */
export function skuGroupsOf(product) {
  const item = product || {};
  const specs = Array.isArray(item.specs) ? item.specs : [];
  const groups = [];
  if (specs.length) {
    groups.push({
      id: 'g-1',
      label: item.specLabel || MESSAGES.product.specTitle,
      priceAffects: true,
      options: specs.map((spec) => ({
        id: spec.id,
        label: spec.label,
        priceDeltaCents: centsOf(spec.priceDeltaCents),
        stock: skuStockOf(item, spec.id),
      })),
    });
  }
  if (item.categoryId === SKU_COLOR_CATEGORY_ID) {
    groups.push({
      id: SKU_COLOR_GROUP_ID,
      label: SKU_COLOR_GROUP_LABEL,
      priceAffects: false,
      options: SKU_COLOR_OPTIONS.map((option) => ({
        id: option.id,
        label: option.label,
        priceDeltaCents: option.priceDeltaCents,
        stock: skuStockOf(item, option.id),
      })),
    });
  }
  return groups;
}

/**
 * 规格参数表（§5.2：品牌 / 分类 / 规格 / 库存 / 已售 / 好评率 / 关键字，共 7 行）
 * api（写入 product.params）与 components/spec-table.js（buildRows）共用本函数，禁止各写一份。
 */
export function buildProductParams(product, categoryName) {
  const item = product || {};
  const specs = Array.isArray(item.specs) ? item.specs : [];
  const keywords = Array.isArray(item.keywords) ? item.keywords : [];
  const stock = Number(item.stock);
  const sales = Number(item.sales);
  const rating = Number(item.rating);
  return [
    { label: '品牌', value: item.brand ? String(item.brand) : '暂无' },
    { label: '分类', value: categoryName ? String(categoryName) : '暂无' },
    { label: '规格', value: specs.length ? specs.map((spec) => spec.label).join(' / ') : '暂无' },
    { label: '库存', value: Number.isFinite(stock) && stock > 0 ? String(Math.trunc(stock)) + ' 件' : '已售罄' },
    { label: '已售', value: (Number.isFinite(sales) ? Math.trunc(sales) : 0) + ' 件' },
    { label: '好评率', value: (Number.isFinite(rating) ? Math.trunc(rating) : 0) + '%' },
    { label: '关键字', value: keywords.length ? keywords.join('、') : '暂无' },
  ];
}

/** 选中态 → 价格 / 库存（SKU 联动，§3.2.4；第二组不改价） */
export function resolveSkuSelection(product, selected, groups) {
  const item = product || {};
  const list = Array.isArray(groups) && groups.length ? groups : skuGroupsOf(item);
  const chosen = selected && typeof selected === 'object' ? selected : {};
  let deltaCents = 0;
  let stock = Number(item.stock) > 0 ? Math.trunc(Number(item.stock)) : 0;
  const optionIds = [];
  const labels = [];
  for (const group of list) {
    const options = Array.isArray(group.options) ? group.options : [];
    if (!options.length) continue;
    const wanted = chosen[group.id];
    const option = options.find((entry) => entry.id === wanted) || options[0];
    optionIds.push(option.id);
    labels.push(option.label);
    if (group.priceAffects !== false) deltaCents += centsOf(option.priceDeltaCents);
    const optionStock = Number(option.stock);
    if (Number.isFinite(optionStock)) stock = Math.min(stock, Math.max(0, Math.trunc(optionStock)));
  }
  const base = centsOf(item.priceCents);
  const originBase = centsOf(item.originPriceCents);
  return {
    optionIds,
    label: labels.join(' / '),
    deltaCents,
    priceCents: base + deltaCents,
    originPriceCents: originBase > 0 ? originBase + deltaCents : originBase,
    stock,
    soldOut: stock <= 0,
  };
}

/** 给商品补齐 CR-02 派生字段（写入 sxg:products 的唯一入口） */
export function decorateProduct(product, index, categoryNames) {
  if (!product || typeof product !== 'object') return product;
  const shop = shopOfCategory(product.categoryId);
  const names = categoryNames && typeof categoryNames === 'object' ? categoryNames : {};
  return {
    ...product,
    ratingScore: ratingScoreOf(product),
    reviewCount: reviewCountOf(product),
    shopId: shop.id,
    shopName: shop.name,
    listedAt: listedAtOf(index),
    skuGroups: skuGroupsOf(product),
    services: PRODUCT_SERVICE_KEYS.slice(),
    // CR-05：有结构化 params 就原样保留（B 端录入的分组参数），没有则回退原 7 行 ——
    // 老商品没有 params 时行为与改动前完全一致，商详不会白屏（向后兼容硬要求）。
    params: Array.isArray(product.params) && product.params.length
      ? product.params
      : buildProductParams(product, names[product.categoryId] || ''),
  };
}

/**
 * 评分分布（5 → 1 星，百分比之和恒为 100；最后一档用 100 − 已占用兜底，§5.2.1）
 * @param {Array<{stars:number}>} reviews 评价样本
 * @param {number} [total] 评价总数（仅用于空态判断与 aria 播报；百分比按样本比例计算，与按 total 缩放等价）
 */
export function buildDistribution(reviews, total) {
  const list = Array.isArray(reviews) ? reviews : [];
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const review of list) {
    const star = Math.trunc(Number(review && review.stars));
    if (star >= 1 && star <= 5) counts[star] += 1;
  }
  const sample = list.length;
  if (sample === 0) {
    // 空样本：5 档全 0（不得把最后一档兜底成 100）
    return [5, 4, 3, 2, 1].map((star) => ({ star, count: 0, percent: 0 }));
  }
  const out = [];
  let used = 0;
  for (let star = 5; star >= 1; star -= 1) {
    const raw = Math.round((counts[star] / sample) * 100);
    const percent = star === 1 ? Math.max(0, 100 - used) : raw;
    used += percent;
    out.push({ star, count: counts[star], percent });
  }
  return out;
}

/* ----------------- D. 列表排序 / 分页 ----------------- */

/** 排序（返回新数组，不修改入参；default 与 getProducts 既有口径逐字一致） */
export function sortProductsBy(products, sortKey) {
  const list = Array.isArray(products) ? products.slice() : [];
  const key = isSortKey(sortKey) ? sortKey : 'default';
  const dealRank = (item) => (item && item.dealId ? 0 : 1);
  if (key === 'sales') list.sort((a, b) => (Number(b.sales) || 0) - (Number(a.sales) || 0));
  else if (key === 'price-asc') list.sort((a, b) => centsOf(a.priceCents) - centsOf(b.priceCents));
  else if (key === 'price-desc') list.sort((a, b) => centsOf(b.priceCents) - centsOf(a.priceCents));
  else if (key === 'new') list.sort((a, b) => (Number(b.listedAt) || 0) - (Number(a.listedAt) || 0));
  else list.sort((a, b) => dealRank(a) - dealRank(b) || (Number(b.sales) || 0) - (Number(a.sales) || 0));
  return list;
}

/** 分页参数求解（页码越界一律夹到 [1, pageCount]，不抛错、不返回空页） */
export function resolvePaging(total, page, pageSize) {
  const count = Math.max(0, Math.trunc(Number(total) || 0));
  const size = Math.min(
    CATALOG_PAGE_SIZE_MAX,
    Math.max(1, Math.trunc(Number(pageSize) || CATALOG_PAGE_SIZE)),
  );
  const pageCount = Math.max(1, Math.ceil(count / size));
  const current = Math.min(pageCount, Math.max(1, Math.trunc(Number(page) || 1)));
  const start = (current - 1) * size;
  return { page: current, pageSize: size, pageCount, total: count, start, end: start + size };
}

/* ----------------- E. 交易与会员侧派生（§5.3） ----------------- */

/** 购物车失效行原因（§3.4.3 data-reason → 中文标签） */
export const CART_INVALID_REASONS = {
  delisted: '已下架',
  'out-of-stock': '已售罄',
  'spec-missing': '规格已变更',
};
export const CART_INVALID_REASON_KEYS = Object.keys(CART_INVALID_REASONS);

function resolveProductRef(productIndex, productId) {
  if (!productIndex) return null;
  if (typeof productIndex.get === 'function') return productIndex.get(productId) || null;
  if (Array.isArray(productIndex)) return productIndex.find((item) => item && item.id === productId) || null;
  if (typeof productIndex === 'object') return productIndex[productId] || null;
  return null;
}

/**
 * 购物车行分类（§5.3）：商品不在目录 → delisted；stock ≤ 0 → out-of-stock；找不到 specId → spec-missing
 * @param {Array<object>} lines 购物车行
 * @param {Map|Array|object} productIndex 商品索引（三种形态都支持）
 */
export function classifyCartLines(lines, productIndex) {
  const list = Array.isArray(lines) ? lines : [];
  const valid = [];
  const invalid = [];
  for (const line of list) {
    if (!line || typeof line !== 'object') continue;
    const product = resolveProductRef(productIndex, line.productId);
    let reason = '';
    if (!product) reason = 'delisted';
    else if (!(Number(product.stock) > 0)) reason = 'out-of-stock';
    else if (Array.isArray(product.specs) && product.specs.length && !product.specs.some((spec) => spec.id === line.specId)) {
      reason = 'spec-missing';
    }
    if (reason) invalid.push({ ...line, reason, reasonLabel: CART_INVALID_REASONS[reason] });
    else valid.push(line);
  }
  return { valid, invalid, validCount: valid.length, invalidCount: invalid.length };
}

/** 个人中心「我的订单」四宫格（顺序固定；RUL-21：第 4 格为「已完成」，不做「待评价」） */
export const ORDER_SHORTCUTS = [
  { key: 'pending', label: '待付款', icon: 'wallet' },
  { key: 'paid', label: '待发货', icon: 'box' },
  { key: 'shipped', label: '配送中', icon: 'truck' },
  { key: 'done', label: '已完成', icon: 'check' },
];

/** 角标数（stats 缺字段返回 0；角标为 0 时页面必须隐藏整块角标） */
export function orderBadgeCount(stats, status) {
  const source = stats && typeof stats === 'object' ? stats : {};
  const value = Number(source[status]);
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
}

/** 会员等级分档（§3.5.5 第 5 条：0–1 → Lv.1；2–4 → Lv.2；5–9 → Lv.3；≥10 → Lv.4） */
export function memberLevelOf(orderCount) {
  const count = Number.isFinite(Number(orderCount)) ? Math.max(0, Math.trunc(Number(orderCount))) : 0;
  let level = 1;
  if (count >= 10) level = 4;
  else if (count >= 5) level = 3;
  else if (count >= 2) level = 2;
  return { level, title: MESSAGES.profile.memberTitle, orderCount: count };
}

/** 订单状态流转矩阵（RUL-22 / §3.5.5：action → 允许的起始状态、目标状态、Toast 文案） */
export const ORDER_ACTIONS = {
  pay: { key: 'pay', label: MESSAGES.orders.actionPay, from: [ORDER_STATUS.pending], to: ORDER_STATUS.paid, toast: MESSAGES.orders.toastPaid },
  cancel: { key: 'cancel', label: MESSAGES.orders.actionCancel, from: [ORDER_STATUS.pending], to: ORDER_STATUS.canceled, toast: MESSAGES.orders.toastCanceled },
  confirm: { key: 'confirm', label: MESSAGES.orders.actionConfirm, from: [ORDER_STATUS.shipped], to: ORDER_STATUS.done, toast: MESSAGES.orders.toastReceived },
};
export const ORDER_ACTION_KEYS = ['pay', 'cancel', 'confirm'];

/** 流转是否合法（非法流转必须返回 fail(ORDER_NOT_FOUND / …)，不得静默改状态） */
export function canApplyOrderAction(status, action) {
  const entry = ORDER_ACTIONS[String(action)];
  if (!entry) return false;
  return entry.from.indexOf(String(status)) >= 0;
}

/** 订单卡按状态出现的操作按钮（顺序固定，§3.5.5 第 1 条） */
export const ORDER_ROW_ACTIONS = {
  pending: ['pay', 'cancel', 'detail'],
  paid: ['logistics', 'buy-again', 'detail', 'after-sale'],
  shipped: ['logistics', 'confirm', 'buy-again', 'detail', 'after-sale'],
  done: ['buy-again', 'review', 'detail', 'after-sale'],
  refunded: ['buy-again', 'detail'],
  canceled: ['buy-again', 'detail'],
};
export const ORDER_ROW_ACTION_LABELS = {
  pay: MESSAGES.orders.actionPay,
  cancel: MESSAGES.orders.actionCancel,
  logistics: MESSAGES.orders.actionLogistics,
  confirm: MESSAGES.orders.actionConfirm,
  'buy-again': MESSAGES.orders.buyAgain,
  review: MESSAGES.orders.actionReview,
  detail: MESSAGES.orders.detail,
  'after-sale': MESSAGES.orders.actionAfterSale,
};

export function orderRowActions(status) {
  return (ORDER_ROW_ACTIONS[String(status)] || ORDER_ROW_ACTIONS.canceled).slice();
}

/* ----------------- F. CR-02 新增中文文案（组件与页面共用，禁止各写一份） ----------------- */

MESSAGES.catalog = {
  treeLabel: '商品分类',
  treeAll: '全部商品',
  treeToggle: '展开或收起 {name}',
  resultCount: '共 {n} 件商品',
  resultCountFiltered: '筛选后共 {n} 件商品',
  loading: '正在加载商品…',
  emptyFilterTitle: '没有符合当前筛选条件的商品',
  emptyFilterDesc: '试着减少筛选条件，或看看全部商品',
  clearFilters: '清空筛选条件',
  emptyCategoryTitle: '该分类暂无商品',
  emptyCategoryDesc: '换个分类看看，或浏览全部商品',
  viewAll: '看看全部商品',
  emptySearchTitle: '没有找到「{q}」相关的商品',
  emptySearchDesc: '换个说法试试，或看看全部商品',
  filterBadge: '已选 {n} 项',
  skeletonLabel: '商品加载中',
};

MESSAGES.filter = {
  title: '筛选',
  open: '筛选',
  close: '关闭筛选',
  brand: '品牌',
  price: '价格',
  service: '服务',
  all: '全部',
  // 两级筛选面板（Level 1 大类 → Level 2 细分 facet）
  categoryLevel: '大类',
  standard: '国标',
  categoryHint: '先选一个大类，国标 / 产地 / 品牌等细分筛选才会出现',
  moreCount: '更多筛选（{n}）',
  moreValue: '更多（{n}）',
  collapse: '收起',
  chipStandard: '国标：{value}',
  priceMin: '最低价（元）',
  priceMax: '最高价（元）',
  priceMinPlaceholder: '最低价',
  priceMaxPlaceholder: '最高价',
  reset: '重置',
  apply: '查看 {n} 件商品',
  chipBrand: '品牌：{value}',
  chipPrice: '价格：{label}',
  chipPriceCustom: '价格：{min}–{max} 元',
  chipPriceMin: '价格：{min} 元起',
  chipPriceMax: '价格：{max} 元以内',
  removeChip: '移除筛选条件 {label}',
  clearAll: '清空全部',
  activeLabel: '已选筛选条件',
};

MESSAGES.rating = {
  summary: '{score} 分 · {count} 条评价',
  scoreLabel: '{score} 分，共 {count} 条评价',
  starsLabel: '{n} 星',
  gotoReviews: '查看全部评价',
  distributionTitle: '评分分布',
  distributionLabel: '{star} 星占 {percent}%',
};

MESSAGES.review = {
  title: '用户评价',
  count: '用户评价（{n}）',
  empty: '暂无评价，成为第一个评价的人',
  specPrefix: '规格：',
  skeletonLabel: '评价加载中',
};

MESSAGES.params = {
  caption: '规格参数',
  headerParam: '参数',
  headerValue: '内容',
  empty: '暂无参数信息',
};

MESSAGES.sort = {
  label: '排序',
  groupLabel: '排序方式',
};

MESSAGES.breadcrumb = {
  label: '面包屑',
  home: '首页',
  category: '分类',
  separator: '›',
};

MESSAGES.pagination = {
  label: '分页',
  prev: '上一页',
  next: '下一页',
  page: '第 {n} 页',
  gap: '…',
  loadMore: '加载更多（还剩 {n} 件）',
  allLoaded: '已显示全部 {n} 件商品',
  loading: '加载中…',
  remaining: '还剩 {n} 件',
};

MESSAGES.shop = {
  groupLabel: '店铺分组',
  head: '{name} · 共 {n} 件',
  count: '共 {n} 件',
  selectAll: '选择 {name} 的全部商品',
  others: '等 {n} 家店铺',
};

MESSAGES.toolGrid = {
  title: '常用功能',
  receiver: '收货信息',
  security: '账号安全',
  support: '客服与帮助',
  about: '关于定期购',
};

/* ================================================================== *
 * CR-05 · 规格参数结构化 + 批次质量证明 + 售罄转预定（第一步：B 端）
 * 口径来源：docs/15-batch-cert-design.md §三 §四
 *
 * 只增不改：本区块新增的常量与文案不改动上面的任何既有键；
 * `decorateProduct` 的 params 处理见文件上方（改为「有结构化 params 就保留，否则回退 7 行」）。
 * ================================================================== */

/** 批次上架状态（销售批次 = 生产批次，CR-05 裁定②） */
export const LISTING_STATUS = {
  pendingCert: 'pending-cert',
  onSale: 'on-sale',
  soldOut: 'sold-out',
};

export const LISTING_STATUS_LABEL = {
  'pending-cert': '待上架',
  'on-sale': '在售',
  'sold-out': '已售罄',
};

/** 徽标色调（复用 components.css 的 .tag--*） */
export const LISTING_STATUS_TONE = {
  'pending-cert': 'warning',
  'on-sale': 'success',
  'sold-out': 'muted',
};

/** 结构化规格参数的分组顺序（编辑器按此顺序渲染分组；未知分组排在末尾） */
export const PRODUCT_PARAM_GROUPS = ['基础参数', '规格参数', '执行标准', '质量与证明'];

/** 参数 / 标准 / 货号 / 证明的录入上限（防脏数据） */
export const PRODUCT_ADMIN_LIMITS = {
  MAX_PARAMS: 30,
  MAX_GROUP_LEN: 12,
  MAX_LABEL_LEN: 16,
  MAX_VALUE_LEN: 60,
  MAX_LOT_LEN: 32,
  MAX_CERT_NO_LEN: 40,
  MAX_ISSUER_LEN: 40,
  MAX_CONCLUSION_LEN: 20,
  MAX_FILE_NAME_LEN: 120,
};

/** 证明附件的允许扩展名（只存文件名，绝不存内容） */
export const CERT_FILE_EXTENSIONS = ['.pdf', '.jpg', '.jpeg', '.png', '.webp'];

/* ---------------------- CR-05 第二步：预订单 ---------------------- */

/** 预定状态：排队中 / 已履约（第三步）/ 已取消 */
/** 待确认采购单状态（plan-api 的 sxg:plan-pending 记录） */
export const PENDING_STATUS = { open: 'open', done: 'done', ignored: 'ignored' };

/** 计划条件组合方式 */
export const CONDITION_MODE = { all: 'all', any: 'any' };

/** 计划日历槽位状态（plans.js 日历） */
export const CAL_STATUS = { planned: 'planned', missed: 'missed', past: 'past', future: 'future' };

/** 商详主按钮模式（dataset） */
export const BUTTON_MODE = { buy: 'buy', preorder: 'preorder' };

/** 列表筛选的「全部」哨兵值 */
export const FILTER_ALL = 'all';

export const PREORDER_STATUS = {
  queued: 'queued',
  fulfilled: 'fulfilled',
  canceled: 'canceled',
};

export const PREORDER_STATUS_LABEL = {
  queued: '排队中',
  fulfilled: '已履约',
  canceled: '已取消',
};

/** 预订单上限（防脏数据） */
export const PREORDER_LIMITS = {
  MAX_PER_USER: 50,
  MAX_QTY: 99,
};

MESSAGES.preorder = {
  title: '预定下一次到货',
  desc: '该批次已售罄或暂无在售批次。预定后按排队顺序等到货履约，按上架时价成交，不锁价。',
  qty: '预定数量',
  plan: '绑定到定期购计划（可选）',
  planNone: '不绑定',
  planHint: '绑定后，这一步到货可自动补货（第三步实现）',
  submit: '提交预定',
  submitted: '已提交预定：{qty} 件，当前排队中',
  soldOutHint: '本批次已售罄 · 可预定下一次到货',
  noBatchHint: '暂无在售批次 · 可预定下一次到货',
  done: '已预定',
};

/** B 端「商品管理」页面文案（docs/15 §五） */
MESSAGES.productsAdmin = {
  title: '商品管理',
  lead: '维护商品规格参数与执行标准，并为每个生产批次录入批次货号与合格证明后上架销售。',
  todoTitle: '待办',
  todoEmpty: '暂无待办：所有批次都已有货号与合格证明。',
  todoPendingCert: '缺批次货号/合格证明，未上架',
  todoSoldOut: '本批次已售罄，合格证明随批次失效，请提交新批次合格证明 + 新批次货号 + 新批次货量',
  sectionProfile: '商品资料',
  sectionBatches: '批次与证明',
  pickProduct: '选择商品',
  paramGroup: '分组',
  paramLabel: '标签',
  paramValue: '内容',
  paramFilterable: '可用于筛选',
  addParam: '添加参数行',
  removeParam: '删除',
  standardsNational: '国家标准',
  standardsNationalEmpty: '未填写（展示为「暂无强制国标」）',
  standardsQuality: '质量标准',
  standardsExtra: '行业/企业标准（可选）',
  saveProfile: '保存商品资料',
  savedProfile: '商品资料已保存',
  lotNo: '批次货号',
  lotNoPlaceholder: '例如 LOT-20261211-001',
  saveLot: '保存货号',
  savedLot: '批次货号已保存',
  certNo: '证明编号',
  certIssuer: '发证机构',
  certIssuedAt: '签发日期',
  certValidUntil: '有效期至',
  certConclusion: '检测结论',
  certFileName: '证明附件（只记录文件名，不上传内容）',
  saveCert: '保存证明',
  savedCert: '合格证明已保存',
  publish: '上架销售',
  published: '已上架销售',
  soldOutHint: '本批次已售罄',
  noBatches: '这个商品还没有生产批次；先在「生产端」完工入库后才会出现销售批次。',
  noProducts: '目录里还没有商品',
  soldQty: '已售',
  sellableQty: '可售',
  listing: '上架状态',
  certValidUntilShort: '有效期至 {date}',
  certMissing: '未录入合格证明',
  lotMissing: '未录入批次货号',
  batchNotDone: '批次尚未完工入库，暂不可上架',
  publishFailed: '上架失败',
  saleRecorded: '已记录本批次售出 {n} 件',
};

/**
 * C 端「发布闲置」页面文案（#/publish-idle）
 * 与 B 端 productsAdmin 刻意分开：C 端是「个人闲置转手」，没有批次 / 合格证明 / 检测机构。
 */
MESSAGES.idle = {
  title: '发布闲置',
  lead: '把闲置用品挂到商城：单规格、单件出售，发布后立即出现在分类页与首页推荐。',
  imagesTitle: '商品图片',
  imagesHint: '演示环境：图片保存在本浏览器，不上传服务器；换设备或清缓存后不可见',
  imageAdd: '＋ 添加图片',
  imageCount: '已添加 {n} / {max} 张 · 至少 1 张',
  imageSizeHint: '建议单张不超过 150KB（本地存储只有约 5MB）',
  imagePreview: '查看大图',
  imageRemove: '删除这张图片',
  imageTooLarge: '单张图片超过 150KB，请换一张更小的图',
  imageRejected: '图片压缩后仍超过 150KB，请换一张更小的图',
  imageQuota: '图片占用过大，请减少张数或换更小的图',
  imageFull: '最多上传 5 张商品图片',
  quotaFailed: '本地存储空间不足，请删除部分图片后重试',
  basicsTitle: '闲置信息',
  titleLabel: '标题',
  titlePlaceholder: '例如：九成新 无线蓝牙耳机（含充电仓）',
  titleMax: '最多 40 个字',
  category: '分类',
  categoryPlaceholder: '请选择分类',
  unit: '单位',
  unitPlaceholder: '请选择单位',
  price: '售价（元）',
  pricePlaceholder: '例如 204.32',
  purchase: '当初购买价（元）',
  purchaseOptional: '选填',
  optional: '选填',
  purchasePlaceholder: '例如 299.00',
  purchaseHint: '填写后按直线折旧自动估算售价，可手动修改。',
  duration: '使用时长',
  durationRequired: '必选',
  durationCustom: '自定义',
  durationAmount: '时长',
  durationUnit: '单位',
  condition: '成色与描述',
  conditionPlaceholder: '例如：9 成新，耳机无磕碰，配件齐全，无拆修。',
  conditionCounter: '{n} / 200',
  depHint: '按直线折旧估算：{text}',
  depManual: '已手动修改',
  depManualHint: '你已手动改价，改购买价或使用时长后会重新估算',
  submit: '发布闲置',
  submitting: '发布中…',
  cancel: '取消',
  onSaleLimit: '个人卖家最多同时上架 5 件，请先下架部分商品',
  onSaleStatus: '当前在售 {n} / {max} 件',
  onSaleFull: '在售已满 {max} 件，请先下架部分商品再发布',
  published: '发布成功，正在跳转到商品详情',
  loginRequired: '请先登录后再发布闲置',
};
