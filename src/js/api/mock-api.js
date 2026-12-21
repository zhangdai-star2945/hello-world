/**
 * 定期购 · 假后端（api 层；顶层不得访问 window / document / localStorage）
 * 统一返回 { ok, data, error }，每次调用带 200–600ms 随机延迟模拟网络。
 * error = { code, message, field?, data? }，message 为 01 号文档的中文原文。
 *
 * 首次运行自动种子化（RUL-08）：4 个分类 + 12 个商品 + 2 场促销 + 2 个演示账号
 * （13800138000 / Sxg12345 资料已完成含 2 条示例订单；13900139000 / Sxg12345 资料未完成）。
 */

import {
  CODE_RULES,
  CODE_SCENES,
  DEFAULT_RECEIVER,
  ERROR_CODES,
  FALLBACK_HOT_KEYWORDS,
  LIMITS,
  LOCK_RULES,
  MESSAGES,
  MOCK_DEV_MODE,
  ORDER_ACTIONS,
  ORDER_STATUS,
  ORDER_STATUS_LABEL,
  PREORDER_LIMITS,
  PREORDER_STATUS,
  PREORDER_STATUS_LABEL,
  PRODUCT_SERVICES,
  RANKING_KINDS,
  RANKING_LIMIT,
  RANKING_WINDOWS,
  SEARCH_LIMITS,
  SEARCH_RULES,
  SEARCH_SORTS,
  SESSION_RULES,
  SCHEMA_VERSION,
  STORAGE_KEYS,
  buildDistribution,
  buildProductParams,
  canApplyOrderAction,
  computeFacets,
  decorateProduct,
  filterProducts,
  matchParamFilters,
  normalizeFilterValue,
  resolvePaging,
  shopOfCategory,
  skuGroupsOf,
  skuStockOf,
  sortProductsBy,
  storageKey,
  FILTER_ALL,
} from '../core/constants.js';
import {
  normalizePhone,
  validateAgreeTerms,
  validateConfirmPassword,
  validateDeleteConfirmWord,
  validateEmail,
  validateNickname,
  validateOldPassword,
  validatePassword,
  validatePasswordReminder,
  validatePhone,
  validateQuantity,
  validateReceiverAddress,
  validateReceiverName,
  validateReceiverPhone,
  validateSmsCode,
} from '../core/validators.js';
import { hashPassword, randomCode, randomToken, verifyPassword } from '../core/security.js';
import {
  buildOrderId,
  createCodeState,
  createUser,
  dealPhase,
  deliveryPromiseText,
  isProfileCompleted,
  nextOnboardingStep,
  profileCompleteness,
  CODE_STATUS,
  reduceCode,
  reduceUser,
  resendRemainingSeconds,
  thisSaturday,
  thisSunday,
  // CR-05 第二步：买家侧可售判定与 FIFO 扣减（唯一口径在 core/domain.js）
  SALE_MODE,
  allocateBatchQty,
  batchCertSummary,
  saleStateOf,
  withBatchListing,
} from '../core/domain.js';
import { calcCartTotals, calcLineTotalCents } from '../core/money.js';
import { buildSuggestions, normalizeText, relaxedSearch, searchCatalog } from '../core/search.js';
import { dealHeatMap, fallbackRankList, hotKeywords, rankByDeal, rankBySearch, windowRange } from '../core/ranking.js';
import { local, session as sessionStore } from './storage.js';
// P0 地基：需求历史旁路记录（内部全部 try/catch，失败绝不影响下单/预定）
import demandApi from './demand-api.js';

/* ============================ 基础设施 ============================ */

const MIN_DELAY = 200;
const MAX_DELAY = 600;

let delayRange = [MIN_DELAY, MAX_DELAY];

/** 仅供 tools/validate.mjs 等自动化测试使用的延迟调节口；默认 200–600ms 不变 */
export function setNetworkDelay(min, max = min) {
  delayRange = [Math.max(0, Number(min) || 0), Math.max(0, Number(max) || 0)];
}

const wait = (min, max) => {
  const lo = min === undefined ? delayRange[0] : min;
  const hi = max === undefined ? delayRange[1] : max;
  const ms = Math.min(lo, hi) + Math.random() * Math.abs(hi - lo);
  return new Promise((resolve) => setTimeout(resolve, ms));
};

const ok = (data = null) => ({ ok: true, data, error: null });
const fail = (code, message, extra = {}) => ({ ok: false, data: null, error: { code, message, ...extra } });
const fromValidator = (result, field) =>
  fail(result.code, result.message, field ? { field } : {});

const nowTs = () => Date.now();

/* ============================ 种子数据 ============================ */

const SEED_CATEGORIES = [
  { id: 'cat-fresh', name: '生鲜果蔬', emoji: '🥬', desc: '冷链直发，周六到货最新鲜', order: 1 },
  { id: 'cat-staple', name: '米面粮油', emoji: '🍚', desc: '一次囤够一个月的口粮', order: 2 },
  { id: 'cat-snack', name: '零食乳饮', emoji: '🍪', desc: '追剧加餐，整箱更划算', order: 3 },
  { id: 'cat-home', name: '家清日用', emoji: '🧴', desc: '纸巾洗衣液，周末补货正合适', order: 4 },
  { id: 'cat-digital', name: '数码家电', emoji: '📱', desc: '耳机台灯小家电，周末换新正合适', order: 5 },
  { id: 'cat-sport', name: '运动户外', emoji: '🏃', desc: '周末出门动一动，装备先备好', order: 6 },
  { id: 'cat-industrial', name: '工业品', emoji: '🏭', desc: '金属材料、化工原料、精密零部件，企业采购与工业配套', order: 7 },
];

/** 分类 id → 中文名（CR-02 参数表「分类」行使用；由 SEED_CATEGORIES 派生，避免第二份真源） */
const SEED_CATEGORY_NAMES = Object.fromEntries(SEED_CATEGORIES.map((category) => [category.id, category.name]));

/** B（S2）写入的原始商品池：前 12 条为 01 §6.7 的种子，p-2001…p-2006 由 CR-01 的 6 条新商品取代（见 03 号文档调整点） */
const BASE_PRODUCTS = [
  {
    id: 'p-1001', title: '智利车厘子 3J级 顺丰冷链', subtitle: '单果 30mm+，果肉紧实脆甜', categoryId: 'cat-fresh',
    priceCents: 9900, originPriceCents: 15800, sales: 2831, tags: ['周末特惠', '冷链直发'], emoji: '🍒', stock: 120,
    specLabel: '规格', specs: [{ id: 's-2jin', label: '2斤装', priceDeltaCents: 0 }, { id: 's-5jin', label: '5斤装', priceDeltaCents: 13000 }],
    dealId: 'promo-sat', rating: 98,
    desc: ['智利中央山谷产区直采，3J 级大果，单果直径 30mm 以上。', '全程 0–4℃ 冷链运输，周六清晨到仓，当天分拣发出。', '果肉紧实、酸甜比约 8:2，冷藏后可存 7 天。'],
  },
  {
    id: 'p-1002', title: '云南蓝莓 大果 125g×4 盒', subtitle: '高原日照足，果粉完整', categoryId: 'cat-fresh',
    priceCents: 3990, originPriceCents: 5980, sales: 1520, tags: ['周末特惠'], emoji: '🫐', stock: 200,
    specLabel: '规格', specs: [{ id: 's-4box', label: '4 盒装', priceDeltaCents: 0 }, { id: 's-8box', label: '8 盒装', priceDeltaCents: 3600 }],
    dealId: 'promo-sat', rating: 96,
    desc: ['云南高原产区，昼夜温差大，果肉紧实风味浓。', '单盒 125g，四盒独立小包装，开盒即食不挤压。', '全程冷链直达，收到后冷藏可存放 5 天。'],
  },
  {
    id: 'p-1003', title: '有机小番茄 500g', subtitle: '当季现摘，酸甜适口', categoryId: 'cat-fresh',
    priceCents: 1290, originPriceCents: 1980, sales: 986, tags: ['周末特惠', '周末达'], emoji: '🍅', stock: 300,
    specLabel: '规格', specs: [{ id: 's-500g', label: '500g', priceDeltaCents: 0 }, { id: 's-1kg', label: '1kg', priceDeltaCents: 1100 }],
    dealId: 'promo-sat', rating: 95,
    desc: ['有机认证基地种植，不打催熟剂，自然成熟采摘。', '果皮薄、汁水足，可直接当水果吃或做沙拉。', '周末达配送，本周六或周日 09:00–18:00 送达。'],
  },
  {
    id: 'p-1004', title: '五常大米 稻花香2号 当季新米', subtitle: '一年一季，粒粒带胚芽', categoryId: 'cat-staple',
    priceCents: 6900, originPriceCents: 8900, sales: 4210, tags: ['周末特惠', '一年一季'], emoji: '🌾', stock: 300,
    specLabel: '规格', specs: [{ id: 's-5kg', label: '5kg', priceDeltaCents: 0 }, { id: 's-10kg', label: '10kg', priceDeltaCents: 6200 }],
    dealId: 'promo-sun', rating: 99,
    desc: ['黑龙江五常核心产区，稻花香 2 号，一年只种一季。', '当季新米现碾现发，米粒细长、蒸煮后油亮回甘。', '真空包装，阴凉干燥处可存放 12 个月。'],
  },
  {
    id: 'p-1005', title: '压榨一级花生油 5L', subtitle: '物理压榨，浓香不掺兑', categoryId: 'cat-staple',
    priceCents: 11900, originPriceCents: 14900, sales: 1877, tags: ['囤货必备'], emoji: '🫒', stock: 180,
    specLabel: '规格', specs: [{ id: 's-5l', label: '5L', priceDeltaCents: 0 }, { id: 's-2x5l', label: '5L×2 桶', priceDeltaCents: 11200 }],
    dealId: 'promo-sun', rating: 97,
    desc: ['山东大花生物理压榨，一级油标准，无溶剂残留。', '浓香型适合中式爆炒，油烟点高、不易起沫。', '5L 家庭装，三口之家约可用 3 个月。'],
  },
  {
    id: 'p-1006', title: '手工挂面 900g×3 袋', subtitle: '细面筋道，三分钟出锅', categoryId: 'cat-staple',
    priceCents: 2590, originPriceCents: 3590, sales: 743, tags: ['周末达'], emoji: '🍜', stock: 260,
    specLabel: '规格', specs: [{ id: 's-3bag', label: '3 袋', priceDeltaCents: 0 }, { id: 's-6bag', label: '6 袋', priceDeltaCents: 2300 }],
    dealId: null, rating: 94,
    desc: ['传统手工盘条工艺，低盐配方，久煮不浑汤。', '细面三分钟即熟，适合做汤面与拌面。', '阴凉干燥处存放，开封后建议密封冷藏。'],
  },
  {
    id: 'p-1007', title: '希腊风味酸奶 200g×12 盒', subtitle: '高蛋白，浓稠可勺', categoryId: 'cat-snack',
    priceCents: 4590, originPriceCents: 6900, sales: 3312, tags: ['周末特惠', '冷链直发'], emoji: '🥛', stock: 150,
    specLabel: '规格', specs: [{ id: 's-12', label: '12 盒', priceDeltaCents: 0 }, { id: 's-24', label: '24 盒', priceDeltaCents: 4200 }],
    dealId: 'promo-sat', rating: 96,
    desc: ['希腊式过滤工艺，蛋白含量高于普通酸奶。', '质地浓稠可勺，无添加蔗糖，冷餐搭配更清爽。', '0–6℃ 冷链配送，收货后请立即冷藏。'],
  },
  {
    id: 'p-1008', title: '每日坚果 25g×30 包', subtitle: '独立小包，随手一包', categoryId: 'cat-snack',
    priceCents: 5990, originPriceCents: 8900, sales: 5602, tags: ['囤货必备'], emoji: '🥜', stock: 420,
    specLabel: '规格', specs: [{ id: 's-30', label: '30 包', priceDeltaCents: 0 }, { id: 's-60', label: '60 包', priceDeltaCents: 5400 }],
    dealId: 'promo-sun', rating: 98,
    desc: ['六种坚果果干科学配比，单包 25g 控制份量。', '充氮锁鲜包装，开袋坚果依旧酥脆。', '办公室与通勤随身携带，无需冷藏。'],
  },
  {
    id: 'p-1009', title: '手撕吐司面包 400g', subtitle: '当日烘焙，奶香拉丝', categoryId: 'cat-snack',
    priceCents: 1590, originPriceCents: 2290, sales: 1204, tags: ['周末达'], emoji: '🍞', stock: 210,
    specLabel: '规格', specs: [{ id: 's-400g', label: '400g', priceDeltaCents: 0 }, { id: 's-800g', label: '800g', priceDeltaCents: 1400 }],
    dealId: null, rating: 93,
    desc: ['当日烘焙当日发，撕开可见明显拉丝。', '选用黄油与鲜奶和面，不含反式脂肪酸。', '常温保存 5 天，冷冻可延长至 15 天。'],
  },
  {
    id: 'p-1010', title: '原木抽纸 3 层 100 抽 24 包', subtitle: '家庭装囤货，柔韧不掉屑', categoryId: 'cat-home',
    priceCents: 3990, originPriceCents: 5990, sales: 8821, tags: ['周末特惠', '家庭装'], emoji: '🧻', stock: 500,
    specLabel: '规格', specs: [{ id: 's-24', label: '24 包', priceDeltaCents: 0 }, { id: 's-48', label: '48 包', priceDeltaCents: 3400 }],
    dealId: 'promo-sun', rating: 97,
    desc: ['原生木浆 3 层加厚，单抽尺寸 190mm×130mm，湿水不易破。', '无荧光增白剂，母婴可用，抽取顺滑不连张。', '整箱 24 包，按三口之家日常用量约可用 2 个月。'],
  },
  {
    id: 'p-1011', title: '洗衣凝珠 8g×52 颗', subtitle: '一颗一桶，除菌留香', categoryId: 'cat-home',
    priceCents: 4990, originPriceCents: 7990, sales: 2033, tags: ['囤货必备'], emoji: '🧼', stock: 340,
    specLabel: '规格', specs: [{ id: 's-52', label: '52 颗', priceDeltaCents: 0 }, { id: 's-104', label: '104 颗', priceDeltaCents: 4500 }],
    dealId: 'promo-sun', rating: 95,
    desc: ['八倍浓缩配方，一颗可洗一桶 8–10 件衣物。', '遇水即溶，冷水同样适用，不残留不结块。', '密封盒装防潮，存放于儿童接触不到的地方。'],
  },
  {
    id: 'p-1012', title: '厨房垃圾袋 加厚 150 只', subtitle: '加厚防漏，抽绳设计', categoryId: 'cat-home',
    priceCents: 1990, originPriceCents: 2990, sales: 4106, tags: ['周末达'], emoji: '🗑️', stock: 600,
    specLabel: '规格', specs: [{ id: 's-150', label: '150 只', priceDeltaCents: 0 }, { id: 's-300', label: '300 只', priceDeltaCents: 1700 }],
    dealId: null, rating: 92,
    desc: ['加厚高密度材质，装满湿垃圾不易破袋。', '抽绳收口设计，一提即封，避免异味外泄。', '平口尺寸适配中号厨房垃圾桶，共 150 只。'],
  },
  // ↓ CR-01 追加：检索演示商品（含 CR-01 验收点中的 耳机 / 保温杯 / 运动鞋 / 台灯）
  {
    id: 'p-2001', title: '无线蓝牙耳机 主动降噪', subtitle: '通勤降噪，续航 32 小时', categoryId: 'cat-digital',
    brand: '声动', keywords: ['耳机', '无线耳机', '蓝牙耳机', '降噪耳机', '入耳式', 'earbuds'],
    priceCents: 19900, originPriceCents: 29900, sales: 6521, tags: ['周末达'], emoji: '🎧', stock: 180,
    specLabel: '规格', specs: [{ id: 's-std', label: '标准版', priceDeltaCents: 0 }, { id: 's-pro', label: '降噪 Pro', priceDeltaCents: 8000 }],
    dealId: null, rating: 97,
    desc: ['双馈主动降噪，地铁与办公室环境噪音可降低约 35dB。', '单次续航 8 小时，配合充电盒共 32 小时，支持快充 10 分钟听 2 小时。', '入耳式硅胶耳塞三档尺寸，久戴不胀，通话双麦降噪。'],
  },
  {
    id: 'p-2002', title: '护眼台灯 国AA级 无频闪', subtitle: '宿舍书桌阅读灯', categoryId: 'cat-digital',
    brand: '明睿', keywords: ['台灯', '护眼灯', '学习灯', '阅读灯', 'led 灯'],
    priceCents: 12900, originPriceCents: 17900, sales: 3180, tags: ['囤货必备'], emoji: '💡', stock: 220,
    specLabel: '规格', specs: [{ id: 's-base', label: '标准版', priceDeltaCents: 0 }, { id: 's-clip', label: '夹子版', priceDeltaCents: -1000 }],
    dealId: null, rating: 95,
    desc: ['国 AA 级照度，中心照度 1000lx 以上，光线均匀不刺眼。', '无可视频闪，通过 RG0 豁免级蓝光检测，长时间阅读更舒适。', '五档色温与无级调光，触控操作，支持记忆上次亮度。'],
  },
  {
    id: 'p-2003', title: '机械键盘 87 键 热插拔', subtitle: '办公与游戏兼顾', categoryId: 'cat-digital',
    brand: '键匠', keywords: ['键盘', '机械键盘', '87 键', '热插拔', 'keyboard'],
    priceCents: 23900, originPriceCents: 32900, sales: 1420, tags: ['周末达'], emoji: '⌨️', stock: 90,
    specLabel: '轴体', specs: [{ id: 's-red', label: '红轴', priceDeltaCents: 0 }, { id: 's-brown', label: '茶轴', priceDeltaCents: 0 }, { id: 's-silent', label: '静音红轴', priceDeltaCents: 3000 }],
    dealId: null, rating: 96,
    desc: ['87 键紧凑布局，桌面更省空间，方向键与功能区完整保留。', '支持热插拔轴座，免焊接更换轴体，附赠拔轴器。', '三模连接（有线 / 2.4G / 蓝牙），最多记忆三台设备。'],
  },
  {
    id: 'p-2004', title: '便携充电宝 20000mAh 快充', subtitle: '双向快充，可上飞机', categoryId: 'cat-digital',
    brand: '续航', keywords: ['充电宝', '移动电源', '快充', '20000mah', 'power bank'],
    priceCents: 8900, originPriceCents: 12900, sales: 2760, tags: ['囤货必备'], emoji: '🔋', stock: 300,
    specLabel: '规格', specs: [{ id: 's-20000', label: '20000mAh', priceDeltaCents: 0 }, { id: 's-10000', label: '10000mAh', priceDeltaCents: -3000 }],
    dealId: null, rating: 94,
    desc: ['20000mAh 大容量，可为手机完整充电约 4 次。', '双向 22.5W 快充，自身回血约 6 小时充满。', '数显剩余电量，符合民航携带标准，出差通勤都能带。'],
  },
  {
    id: 'p-2005', title: '轻量跑步鞋 缓震回弹', subtitle: '单只约 235g，通勤也能穿', categoryId: 'cat-sport',
    brand: '疾风', keywords: ['运动鞋', '跑步鞋', '跑鞋', '轻量', '缓震'],
    priceCents: 15900, originPriceCents: 22900, sales: 3980, tags: ['周末达'], emoji: '👟', stock: 160,
    specLabel: '尺码', specs: [{ id: 's-40', label: '40 码', priceDeltaCents: 0 }, { id: 's-41', label: '41 码', priceDeltaCents: 0 }, { id: 's-42', label: '42 码', priceDeltaCents: 0 }],
    dealId: null, rating: 96,
    desc: ['中底采用超临界发泡材料，落地缓震、起步回弹明显。', '单只重量约 235g（41 码），日常通勤与 5 公里慢跑都合适。', '鞋面一体织透气网布，夏季跑步不闷脚。'],
  },
  {
    id: 'p-2006', title: '保温杯 316 不锈钢 500ml', subtitle: '12 小时保温，一键弹盖', categoryId: 'cat-sport',
    brand: '暖行', keywords: ['保温杯', '水杯', '316 不锈钢', '保温壶', '杯子'],
    priceCents: 7900, originPriceCents: 11900, sales: 5240, tags: ['囤货必备'], emoji: '🥤', stock: 260,
    specLabel: '容量', specs: [{ id: 's-500', label: '500ml', priceDeltaCents: 0 }, { id: 's-750', label: '750ml', priceDeltaCents: 2000 }],
    dealId: null, rating: 97,
    desc: ['316 食品级不锈钢内胆，耐酸耐腐蚀，装咖啡与茶饮都可以。', '真空双层结构，热水 12 小时、冰饮 24 小时长效保温。', '一键弹盖 + 安全锁扣，单手开合，通勤与户外都方便。'],
  },
];

/**
 * CR-01 检索演示商品（01b §8.2 的 p-1013 … p-1018，逐字段照抄）
 * 唯一偏离：p-1016「轻量缓震跑步鞋」的 categoryId 取 cat-sport（01b 写 cat-digital），
 * 理由与影响面见 docs/03-implementation-notes.md「对上游产物的调整点」。
 */
const CR01_PRODUCTS = [
  {
    id: 'p-1013', title: '无线蓝牙耳机 半入耳式', subtitle: '蓝牙 5.3，单次续航 8 小时',
    categoryId: 'cat-digital', brand: '声阔',
    keywords: ['耳机', '无线耳机', '蓝牙耳机', '半入耳', '入耳式耳机', '运动耳机'],
    priceCents: 19900, originPriceCents: 29900, sales: 3260,
    tags: ['主动降噪', '热销'], emoji: '🎧', stock: 200,
    specLabel: '规格', specs: [
      { id: 's-std', label: '标准版', priceDeltaCents: 0 },
      { id: 's-pro', label: '降噪版', priceDeltaCents: 8000 },
    ],
    dealId: null, rating: 97,
    desc: [
      '半入耳人体工学设计，单只 4.2g，久戴不胀耳。',
      '蓝牙 5.3 双设备连接，游戏模式延迟低至 60ms。',
      '单次续航 8 小时，配合充电仓可用 32 小时。',
    ],
  },
  {
    id: 'p-1014', title: '主动降噪头戴式耳机', subtitle: '40dB 深度降噪，续航 40 小时',
    categoryId: 'cat-digital', brand: '声阔',
    keywords: ['耳机', '头戴式耳机', '降噪耳机', '蓝牙耳机', '无线耳机', '耳罩'],
    priceCents: 49900, originPriceCents: 69900, sales: 1420,
    tags: ['主动降噪', '长续航'], emoji: '🎧', stock: 90,
    specLabel: '规格', specs: [
      { id: 's-black', label: '曜石黑', priceDeltaCents: 0 },
      { id: 's-white', label: '月光白', priceDeltaCents: 0 },
    ],
    dealId: null, rating: 96,
    desc: [
      '双馈降噪深度 40dB，通勤地铁环境噪声抑制明显。',
      '40mm 动圈单元，支持 LDAC 高清编码。',
      '开启降噪续航 40 小时，充电 10 分钟可用 5 小时。',
    ],
  },
  {
    id: 'p-1015', title: '316 不锈钢保温杯 500ml', subtitle: '12 小时长效保温，一键弹盖',
    categoryId: 'cat-digital', brand: '希诺',
    keywords: ['保温杯', '水杯', '杯子', '不锈钢杯', '随行杯'],
    priceCents: 8900, originPriceCents: 12900, sales: 2740,
    tags: ['316 不锈钢', '保温 12 小时'], emoji: '🥤', stock: 320,
    specLabel: '规格', specs: [
      { id: 's-500', label: '500ml', priceDeltaCents: 0 },
      { id: 's-750', label: '750ml', priceDeltaCents: 2500 },
    ],
    dealId: null, rating: 98,
    desc: [
      '316 食品级不锈钢内胆，耐酸碱不易留味。',
      '真空双层结构，95℃ 热水 12 小时后仍高于 55℃。',
      '一键弹盖单手可开，杯口硅胶圈可拆洗。',
    ],
  },
  {
    id: 'p-1016', title: '轻量缓震跑步鞋', subtitle: '单只 218g，回弹中底',
    categoryId: 'cat-sport', brand: '逐风',
    keywords: ['跑步鞋', '运动鞋', '跑鞋', '缓震', '透气'],
    priceCents: 26900, originPriceCents: 39900, sales: 1980,
    tags: ['轻量缓震', '透气网面'], emoji: '👟', stock: 150,
    specLabel: '规格', specs: [
      { id: 's-40', label: '40 码', priceDeltaCents: 0 },
      { id: 's-42', label: '42 码', priceDeltaCents: 0 },
    ],
    dealId: null, rating: 95,
    desc: [
      '超临界发泡中底，回弹率 75%，长距离跑不塌陷。',
      '单只 218g（42 码），透气网面适合夏季训练。',
      '橡胶大底加宽设计，湿地抓地更稳。',
    ],
  },
  {
    id: 'p-1017', title: '护眼台灯 国 AA 级', subtitle: '无频闪，五档色温',
    categoryId: 'cat-digital', brand: '明砾',
    keywords: ['台灯', '护眼灯', '学习灯', '阅读灯', '灯'],
    priceCents: 15900, originPriceCents: 22900, sales: 1130,
    tags: ['国 AA 级', '无频闪'], emoji: '💡', stock: 140,
    specLabel: '规格', specs: [
      { id: 's-desk', label: '桌面款', priceDeltaCents: 0 },
      { id: 's-clip', label: '夹持款', priceDeltaCents: -1000 },
    ],
    dealId: null, rating: 96,
    desc: [
      '国 AA 级照度标准，中心照度 1200lux 以上。',
      '无可视频闪，五档色温 2700K–6000K 无极可调。',
      '触控调光 + 45 分钟定时休息提醒。',
    ],
  },
  {
    id: 'p-1018', title: '20000mAh 移动电源', subtitle: '双向快充，可上飞机',
    categoryId: 'cat-digital', brand: '电小二',
    keywords: ['移动电源', '充电宝', '快充', '充电', '电池'],
    priceCents: 12900, originPriceCents: 17900, sales: 2410,
    tags: ['20000mAh', '双向快充'], emoji: '🔋', stock: 260,
    specLabel: '规格', specs: [
      { id: 's-20000', label: '20000mAh', priceDeltaCents: 0 },
      { id: 's-30000', label: '30000mAh', priceDeltaCents: 6000 },
    ],
    dealId: null, rating: 94,
    desc: [
      '20000mAh 大容量，可为手机完整充电约 4 次。',
      '双向 22.5W 快充，自充 4 小时可满。',
      '额定能量 74Wh，符合民航随身携带标准。',
    ],
  },
];

/**
 * task-81 工业品案例（8 条，p-3001…p-3008；素材规格见 artifacts/dingqigou-20261221/industrial-products-catalog-v1.md）。
 * 仅追加到种子目录：不改旧 18 条商品、旧分类、旧促销/零售订单行为；价格为参考零售价（整数分），
 * 规格价 = 首项基准价 priceCents + priceDeltaCents；工业品均为现货演示案例、不参与周末促销。
 */
const INDUSTRIAL_PRODUCTS = [
  {
    id: 'p-3001', title: '316L 不锈钢精密带材 0.2mm×300mm', subtitle: '冷轧光亮退火 · 抗拉≥515MPa · 医疗/化工/精密弹片', categoryId: 'cat-industrial',
    brand: '华东金属材料', priceCents: 2850, originPriceCents: 3280, sales: 126, tags: ['企业采购', '质保书随货', '支持定制分条'], emoji: '⚙️', stock: 1800,
    unit: 'kg', specLabel: '规格',
    specs: [{ id: 's-02x300', label: '0.2×300mm 卷料', priceDeltaCents: 0 }, { id: 's-03x300', label: '0.3×300mm 卷料', priceDeltaCents: 130 }, { id: 's-05x200', label: '0.5×200mm 卷料', priceDeltaCents: 40 }],
    dealId: null, rating: 98,
    desc: [
      'SUS316L（022Cr17Ni12Mo2）奥氏体不锈钢，低碳高钼，耐点蚀与晶间腐蚀性能优异。',
      '冷轧 + 光亮退火 + 2B/BA 表面处理，厚度公差 ±0.01mm、宽度公差 ±0.2mm，卷重 50–200kg 可按需分条。',
      '典型应用于医疗器械、化工反应釜衬件、精密弹片、连接器与半导体设备零部件。',
      '每批随货提供材质证明书 MTC、拉伸/硬度检测与第三方成分复检报告（演示口径），炉号全程可追溯。',
      '木托盘 + 防潮膜 + 防磕碰护角包装，常备库存，支持小批量试样与定尺分条加工。',
    ],
  },
  {
    id: 'p-3002', title: '7075-T6 航空铝板 5–50mm', subtitle: 'Al-Zn-Mg-Cu 高强铝合金 · 抗拉≥572MPa · 超声探伤', categoryId: 'cat-industrial',
    brand: '晟航铝业', priceCents: 3800, originPriceCents: 4380, sales: 88, tags: ['航空级', '超声探伤', '企业采购'], emoji: '🛩️', stock: 960,
    unit: 'kg', specLabel: '规格',
    specs: [{ id: 's-10x1250x2500', label: '10×1250×2500mm', priceDeltaCents: 0 }, { id: 's-20x1250x2500', label: '20×1250×2500mm', priceDeltaCents: 150 }, { id: 's-50x1250x2500', label: '50×1250×2500mm', priceDeltaCents: 400 }],
    dealId: null, rating: 97,
    desc: [
      '7075-T6 高强铝合金属 Al-Zn-Mg-Cu 系，强度接近钢、密度约 2.81g/cm³，适合轻量化结构件。',
      '抗拉强度 ≥572MPa、屈服强度 ≥503MPa、硬度 HB≥150、延伸率 ≥6%。',
      '板材经固溶 + 人工时效 T6 处理，内应力低，适用于无人机机架、航空结构件、精密模具、夹具与高端运动器材。',
      '每批随附原厂质保书、化学成分与力学性能报告，支持超声探伤（AA 级，按 ASTM E2375 约定，演示范围）。',
      '库存规格可零切、定尺锯切，木箱托盘发货。',
    ],
  },
  {
    id: 'p-3003', title: '工业级无水乙醇 99.9%（200L/桶）', subtitle: '低水分 · 低酸度 · 电子清洗/萃取溶剂', categoryId: 'cat-industrial',
    brand: '科净化学', priceCents: 128000, originPriceCents: 148000, sales: 57, tags: ['危险化学品经营许可（演示）', '每批COA', '工业清洗级'], emoji: '🧪', stock: 42,
    unit: '桶', specLabel: '规格',
    specs: [{ id: 's-200l', label: '200L 内涂钢桶', priceDeltaCents: 0 }, { id: 's-4x200l', label: '200L×4 桶托盘', priceDeltaCents: 378000 }, { id: 's-25l', label: '25L 小桶', priceDeltaCents: -108200 }],
    dealId: null, rating: 96,
    desc: [
      '工业级无水乙醇，乙醇质量分数 ≥99.9%，水分 ≤0.05%，酸度（以乙酸计）≤0.002%，蒸发残渣 ≤0.001%，甲醇 ≤0.01%，外观无色透明、无可见杂质。',
      '适用于电子元器件清洗、涂料稀释、制药提取、实验室分析与精细化工合成。',
      '采用 200L 内涂钢桶 / 25L 塑料桶 / 200L×4 桶托盘包装，充氮保护，阴凉通风处密闭储存，远离火种热源。',
      '每批提供 COA、SDS 与危险货物运输随车单据（演示），支持批次留样追溯。',
      '按危险化学品管理要求销售，采购方需具备相应经营/使用资质（演示口径）。',
    ],
  },
  {
    id: 'p-3004', title: 'PA66+30%玻纤增强尼龙颗粒（阻燃 V-0）', subtitle: '汽车级工程塑料 · 高刚性 · 低吸水 · 无卤阻燃', categoryId: 'cat-industrial',
    brand: '华东工程塑料', priceCents: 2680, originPriceCents: 3080, sales: 143, tags: ['UL94 V-0（演示）', '汽车级', '低吸水'], emoji: '🧱', stock: 3200,
    unit: 'kg', specLabel: '规格',
    specs: [{ id: 's-25kg', label: '25kg 袋装', priceDeltaCents: 0 }, { id: 's-500kg', label: '500kg 吨袋', priceDeltaCents: -60 }, { id: 's-25kgx40', label: '25kg×40 袋 托盘', priceDeltaCents: -30 }],
    dealId: null, rating: 98,
    desc: [
      'PA66 + 30% 长/短切玻璃纤维增强，无卤阻燃体系，UL94 V-0（1.6mm 演示数据）。',
      '拉伸强度 ≥175MPa、弯曲模量 ≥8,500MPa、热变形温度（1.8MPa）≥240℃、密度约 1.36g/cm³、介电强度 ≥20kV/mm。',
      '适用于汽车接插件、充电枪外壳、电动工具壳体、工业连接器与断路器结构件。',
      '低吸水、尺寸稳定、耐化学介质，注塑前建议 80–90℃ 干燥 4 小时（水分 ≤0.2%）。',
      '25kg 铝箔防潮袋 + 纸箱/托盘包装，随批提供 COA、RoHS/REACH 报告与物性表（演示）。',
    ],
  },
  {
    id: 'p-3005', title: 'SUS304 外六角螺栓 M10×40 A2-70（100只/盒）', subtitle: '国标六角头 · 固溶钝化 · 耐盐雾 240h', categoryId: 'cat-industrial',
    brand: '恒力紧固件', priceCents: 4200, originPriceCents: 4880, sales: 210, tags: ['国标GB/T 5782', 'A2-70', '盐雾240h（演示）'], emoji: '🔩', stock: 680,
    unit: '盒', specLabel: '规格',
    specs: [{ id: 's-m10-100', label: 'M10×40 100只/盒', priceDeltaCents: 0 }, { id: 's-m10-500', label: 'M10×40 500只/箱', priceDeltaCents: 15600 }, { id: 's-m12-100', label: 'M12×50 100只/盒', priceDeltaCents: 1400 }],
    dealId: null, rating: 97,
    desc: [
      'SUS304（A2-70）奥氏体不锈钢外六角螺栓，公称规格 M10×40，全牙/半牙按 GB/T 5782 约定，螺纹公差 6g，表面固溶钝化处理。',
      '抗拉强度 ≥700MPa、规定非比例延伸强度 Rp0.2≥450MPa，中性盐雾试验 240h 无红锈（批次抽检，演示）。',
      '适用于光伏支架、食品机械、化工管道、户外设备与精密机柜。',
      '100 只/盒、500 只/箱，防潮内袋 + 纸箱包装；另有 M12×50 规格可选。',
      '随批提供材质证明、硬度/保证载荷与盐雾检测报告（演示），可提供 304/316 材质及非标定做。',
    ],
  },
  {
    id: 'p-3006', title: 'SAC305 无铅锡膏 Type4 500g/罐', subtitle: 'Sn96.5Ag3.0Cu0.5 · 无卤 · 冷藏运输', categoryId: 'cat-industrial',
    brand: '微科焊接材料', priceCents: 16800, originPriceCents: 19200, sales: 175, tags: ['无卤', 'J-STD-004（参考）', '冷藏运输'], emoji: '🔌', stock: 240,
    unit: '罐', specLabel: '规格',
    specs: [{ id: 's-t4-500', label: 'Type4 500g/罐', priceDeltaCents: 0 }, { id: 's-t4-1kg', label: 'Type4 1kg/罐', priceDeltaCents: 15000 }, { id: 's-t3-500', label: 'Type3 500g/罐', priceDeltaCents: -600 }],
    dealId: null, rating: 98,
    desc: [
      'SAC305 无铅焊锡膏，合金 Sn96.5Ag3.0Cu0.5，粉末 Type4（20–38μm），金属含量 88.5±0.5%，无卤素配方，残留低、润湿性好。',
      '适用于 SMT 消费电子、汽车电子、工业控制与 IoT 模组回流焊。',
      '使用前需冷藏 2–10℃ 储存，回温 4 小时以上并充分搅拌，开封后建议 24 小时内用完，氮气回流可获得更佳良率。',
      '500g 真空罐装 + 冰袋泡沫箱冷链发出，随批提供 COA、RoHS 报告与冷藏记录（演示）。',
      '保质期 6 个月（未开封 2–10℃）；另可选 Type4 1kg/罐与 Type3 500g/罐。',
    ],
  },
  {
    id: 'p-3007', title: '6205-2RS 深沟球轴承（双面橡胶密封）', subtitle: 'GCr15 轴承钢 · Z1 低噪音 · 电机/减速机通用', categoryId: 'cat-industrial',
    brand: '恒动轴承', priceCents: 1850, originPriceCents: 2150, sales: 320, tags: ['GCr15轴承钢', 'Z1低噪音', '企业采购'], emoji: '⚙️', stock: 1500,
    unit: '套', specLabel: '规格',
    specs: [{ id: 's-6205', label: '6205-2RS 25×52×15', priceDeltaCents: 0 }, { id: 's-6206', label: '6206-2RS 30×62×16', priceDeltaCents: 530 }, { id: 's-6305', label: '6305-2RS 25×62×17', priceDeltaCents: 1100 }],
    dealId: null, rating: 97,
    desc: [
      '6205-2RS 深沟球轴承，内径 25mm、外径 52mm、宽度 15mm，GCr15 高碳铬轴承钢套圈与钢球，真空脱气热处理，硬度 HRC 59–63。',
      '额定动载荷 Cr 14.0kN、额定静载荷 Cor 7.8kN，极限转速约 9,500r/min（脂润滑，参考），精度 P0（GB/T 307.3），振动等级 Z1。',
      '双面 NBR 橡胶密封，预填锂基润滑脂，工作温度 -30℃–+100℃。',
      '适用于电机、减速机、输送线、风机、水泵等工业传动，另可选 6206-2RS、6305-2RS 同系列型号。',
      '每套独立防锈包装，10 套/盒，随批提供材质/硬度/游隙/振动检测与合格证（演示），支持替代型号选型咨询。',
    ],
  },
  {
    id: 'p-3008', title: 'E-51 双酚A型环氧树脂（工业级）', subtitle: '高纯度 · 低色度 · 电子灌封/复合材料', categoryId: 'cat-industrial',
    brand: '蓝海新材料', priceCents: 2350, originPriceCents: 2690, sales: 96, tags: ['电子灌封', '高纯度', '企业采购'], emoji: '🧪', stock: 2400,
    unit: 'kg', specLabel: '规格',
    specs: [{ id: 's-25kg', label: '25kg 小桶', priceDeltaCents: 0 }, { id: 's-240kg', label: '240kg 镀锌铁桶', priceDeltaCents: -70 }, { id: 's-25kgx20', label: '25kg×20 桶 托盘', priceDeltaCents: -50 }],
    dealId: null, rating: 97,
    desc: [
      'E-51（E-51/EP-51 双酚 A 型低分子量环氧树脂），环氧当量 184–195 g/eq，环氧值 0.51–0.54 eq/100g。',
      '25℃ 粘度 10,000–14,000 mPa·s，色度 ≤30 Hazen，水分 ≤0.1%，挥发分 ≤0.5%，可水解氯 ≤0.02%。',
      '适用于电子元器件灌封、LED 封装、复合材料基体、风电叶片与防腐涂料。',
      '与常规胺类/酸酐固化剂相容性好，可按需提供配方建议。',
      '240kg 镀锌铁桶 / 25kg 小桶 / 25kg×20 桶托盘包装，阴凉干燥通风处避光储存，未开封保质期 12 个月；每批提供 COA（环氧值/粘度/色度/水分，演示），支持定制小样。',
    ],
  },
];

/**
 * 既有 12 条的检索字段补全表（01b §8.2：brand 允许空串，keywords 必填 2–8 个、归一化后 2–10 字）
 * 以「补丁表」形式提供，避免改写 01 §6.7 已冻结的价格 / 销量 / 标签数据。
 */
const PRODUCT_SEARCH_PATCH = {
  'p-1001': { brand: '智利果园', keywords: ['车厘子', '樱桃', '大樱桃', '水果', '智利车厘子', '3J'] },
  'p-1002': { brand: '云果', keywords: ['蓝莓', '云南蓝莓', '水果', '浆果', '鲜果'] },
  'p-1003': { brand: '有机农场', keywords: ['小番茄', '番茄', '圣女果', '蔬菜', '水果番茄'] },
  'p-1004': { brand: '五常稻香', keywords: ['大米', '五常大米', '稻花香', '米', '新米', '东北大米'] },
  'p-1005': { brand: '鲁花乡', keywords: ['花生油', '食用油', '压榨油', '粮油', '5L'] },
  'p-1006': { brand: '手工坊', keywords: ['挂面', '面条', '细面', '面', '速食'] },
  'p-1007': { brand: '希腊农夫', keywords: ['酸奶', '希腊酸奶', '牛奶', '乳饮', '早餐'] },
  'p-1008': { brand: '果记', keywords: ['坚果', '每日坚果', '零食', '果干', '混合坚果'] },
  'p-1009': { brand: '麦香', keywords: ['吐司', '面包', '早餐', '手撕面包', '烘焙'] },
  'p-1010': { brand: '原木工坊', keywords: ['抽纸', '纸巾', '面巾纸', '纸', '家庭装'] },
  'p-1011': { brand: '净衣', keywords: ['洗衣凝珠', '洗衣液', '凝珠', '清洁', '除菌'] },
  'p-1012': { brand: '家洁', keywords: ['垃圾袋', '厨房垃圾袋', '清洁', '加厚', '抽绳'] },
  // task-81 工业品案例检索字段（品牌/行业关键词；每个商品 2–8 个关键词）
  'p-3001': { brand: '华东金属材料', keywords: ['不锈钢带材', '316L', '不锈钢', '精密带钢', '冷轧卷', 'SUS316L', '金属材料'] },
  'p-3002': { brand: '晟航铝业', keywords: ['7075铝板', '7075', '航空铝板', '铝合金', '铝板', 'T6', '金属材料'] },
  'p-3003': { brand: '科净化学', keywords: ['无水乙醇', '乙醇', '酒精', '工业乙醇', '溶剂', '清洗剂', '化工原料'] },
  'p-3004': { brand: '华东工程塑料', keywords: ['PA66', '尼龙颗粒', '尼龙', '玻纤增强', '工程塑料', '阻燃尼龙', '塑料粒子'] },
  'p-3005': { brand: '恒力紧固件', keywords: ['304螺栓', '不锈钢螺栓', '外六角螺栓', 'SUS304', 'A2-70', '紧固件', 'M10'] },
  'p-3006': { brand: '微科焊接材料', keywords: ['无铅锡膏', '锡膏', 'SAC305', '焊锡膏', 'SMT', '焊接材料', 'Type4'] },
  'p-3007': { brand: '恒动轴承', keywords: ['深沟球轴承', '轴承', '6205', '6205-2RS', '滚动轴承', 'GCr15', '密封轴承'] },
  'p-3008': { brand: '蓝海新材料', keywords: ['环氧树脂', 'E-51', 'EP-51', '双酚A', '环氧胶', '电子灌封', '树脂'] },
};

/** 旧版种子目录（01 §6.7 的 12 条 + CR-01 的 6 条 = 18 条）；用于判断老库是否需要非破坏性追加工业品 */
const LEGACY_SEED_PRODUCTS = BASE_PRODUCTS.filter((product) => !/^p-20/.test(product.id)).concat(CR01_PRODUCTS);
/** 商品种子全量：旧 18 条 + task-81 工业品 8 条 = 26 条 */
const SEED_PRODUCTS = LEGACY_SEED_PRODUCTS.concat(INDUSTRIAL_PRODUCTS);

/* ------------------------------------------------------------------ *
 * CR-05 · 代表性商品的结构化规格参数 + 执行标准（docs/15 §三 3.1）
 *
 * 为什么单独放一张表、而不是直接写进 BASE_PRODUCTS / CR01_PRODUCTS：
 *   · 那两份种子是 01 §6.7 / 01b §8.2 已冻结的数据（价格 / 销量 / 标签），不该掺入新字段；
 *   · 由 withProfiles 在种子化 / 读库时并入商品对象，随目录写进 sxg:products，之后 B 端可编辑。
 * 行数**不设上限**（9–12 行）：用户要的是「丰富规格参数的详细信息」，行数按商品真实可描述的字段给。
 * 老商品没有 params 时仍回退 buildProductParams 的 7 行（见 decorateProduct）。
 * `filterable: true` + `key` 的字段是**第二轮筛选 facets 的数据源**（同 key 跨商品可比）。
 * ------------------------------------------------------------------ */
const CR05_PROFILES = {
  'p-1004': {
    params: [
      { group: '基础参数', label: '品牌', value: '五常稻香', filterable: true, key: 'brand' },
      { group: '基础参数', label: '产地', value: '黑龙江五常', filterable: true, key: 'origin' },
      { group: '基础参数', label: '包装', value: '真空袋装（5kg / 10kg）', filterable: true, key: 'packaging' },
      { group: '规格参数', label: '净含量', value: '5kg' },
      { group: '规格参数', label: '品类', value: '稻花香 2 号 · 一年一季' },
      { group: '规格参数', label: '保质期', value: '12 个月' },
      { group: '规格参数', label: '储存条件', value: '阴凉干燥处，避免日晒与潮湿' },
      { group: '执行标准', label: '国家标准', value: 'GB/T 19266-2008' },
      { group: '执行标准', label: '质量等级', value: '一级（GB/T 19266）', filterable: true, key: 'grade' },
      { group: '质量与证明', label: '可溯源', value: '是 · 每批附产地证明与收购凭证' },
      { group: '质量与证明', label: '检测项目', value: '农残、重金属、水分，每批送检并出合格证明' },
    ],
    standards: { national: 'GB/T 19266-2008', quality: '一级（GB/T 19266）', extra: '' },
  },
  'p-1010': {
    params: [
      { group: '基础参数', label: '品牌', value: '原木工坊', filterable: true, key: 'brand' },
      { group: '基础参数', label: '原料', value: '100% 原生木浆', filterable: true, key: 'material' },
      { group: '基础参数', label: '产地', value: '广西南宁', filterable: true, key: 'origin' },
      { group: '规格参数', label: '层数', value: '3 层' },
      { group: '规格参数', label: '抽数', value: '100 抽 / 包' },
      { group: '规格参数', label: '单张尺寸', value: '195mm × 130mm' },
      { group: '规格参数', label: '包装', value: '24 包 / 箱', filterable: true, key: 'packaging' },
      { group: '执行标准', label: '国家标准', value: 'GB/T 20808' },
      { group: '执行标准', label: '质量等级', value: '优等品（GB/T 20808）', filterable: true, key: 'grade' },
      { group: '质量与证明', label: '卫生标准', value: 'GB 15979 一次性使用卫生用品' },
      { group: '质量与证明', label: '荧光剂', value: '未检出（可提供第三方检测报告）' },
    ],
    standards: { national: 'GB/T 20808', quality: '优等品（GB/T 20808）', extra: 'GB 15979' },
  },
  'p-1007': {
    params: [
      { group: '基础参数', label: '品牌', value: '希腊农夫', filterable: true, key: 'brand' },
      { group: '基础参数', label: '品类', value: '发酵乳（希腊式）', filterable: true, key: 'flavor' },
      { group: '基础参数', label: '产地', value: '河北石家庄', filterable: true, key: 'origin' },
      { group: '规格参数', label: '净含量', value: '200g × 12 盒' },
      { group: '规格参数', label: '保质期', value: '21 天' },
      { group: '规格参数', label: '贮存条件', value: '2–6℃ 冷藏，勿冷冻', filterable: true, key: 'storage' },
      { group: '规格参数', label: '蛋白质', value: '5.0g / 100g' },
      { group: '执行标准', label: '国家标准', value: 'GB 19302' },
      { group: '执行标准', label: '质量等级', value: '合格品（GB 19302）', filterable: true, key: 'grade' },
      { group: '质量与证明', label: '菌种', value: '保加利亚乳杆菌 + 嗜热链球菌' },
      { group: '质量与证明', label: '冷链', value: '全程 2–6℃，每批附出厂检验合格证明' },
    ],
    standards: { national: 'GB 19302', quality: '合格品（GB 19302）', extra: 'GB 2760 / GB 2762' },
  },
  'p-1001': {
    params: [
      { group: '基础参数', label: '品牌', value: '智利果园', filterable: true, key: 'brand' },
      { group: '基础参数', label: '产地', value: '智利中央山谷', filterable: true, key: 'origin' },
      { group: '基础参数', label: '包装', value: '泡沫箱 + 冰袋，顺丰冷链', filterable: true, key: 'packaging' },
      { group: '规格参数', label: '等级', value: '3J（单果 ≥ 30mm）', filterable: true, key: 'grade' },
      { group: '规格参数', label: '净含量', value: '2 斤装 / 5 斤装' },
      { group: '规格参数', label: '果径', value: '30–32mm' },
      { group: '规格参数', label: '保鲜期', value: '0–4℃ 冷藏可存 7 天' },
      { group: '执行标准', label: '国家标准', value: 'GB 2762-2022 / GB 2763-2021' },
      { group: '执行标准', label: '质量等级', value: '一级果（3J 级）' },
      { group: '质量与证明', label: '检疫', value: '进口冷链检疫证明随批' },
      { group: '质量与证明', label: '农残', value: '每批农残检测报告，未检出禁用农药' },
    ],
    standards: { national: 'GB 2762-2022 / GB 2763-2021', quality: '一级果（3J 级）', extra: '进口冷链检疫' },
  },
  'p-1017': {
    params: [
      { group: '基础参数', label: '品牌', value: '明砾', filterable: true, key: 'brand' },
      { group: '基础参数', label: '类型', value: 'LED 读写作业台灯', filterable: true, key: 'origin' },
      { group: '基础参数', label: '外壳', value: '阻燃 PC + 铝合金灯臂' },
      { group: '规格参数', label: '照度等级', value: '国 AA 级（中心照度 ≥ 500lux）', filterable: true, key: 'illuminance' },
      { group: '规格参数', label: '色温', value: '4000K 暖白，可调 3000–5000K' },
      { group: '规格参数', label: '显色指数', value: 'Ra ≥ 95' },
      { group: '规格参数', label: '功率 / 电源', value: '12W · DC 5V 2A' },
      { group: '规格参数', label: '调光方式', value: '无级触控调光，记忆上次亮度' },
      { group: '执行标准', label: '国家标准', value: 'GB/T 9473-2017' },
      { group: '执行标准', label: '质量等级', value: '合格品（CCC 认证）', filterable: true, key: 'grade' },
      { group: '质量与证明', label: '频闪', value: '无可视频闪（IEEE 1789 无风险级）' },
      { group: '质量与证明', label: '蓝光', value: 'RG0 豁免级（GB/T 20145）' },
    ],
    standards: { national: 'GB/T 9473-2017', quality: '合格品（CCC 认证）', extra: 'GB 7000.1 / GB/T 20145' },
  },
  'p-1013': {
    params: [
      { group: '基础参数', label: '品牌', value: '声阔', filterable: true, key: 'brand' },
      { group: '基础参数', label: '类型', value: '真无线蓝牙耳机', filterable: true, key: 'origin' },
      { group: '基础参数', label: '佩戴方式', value: '半入耳式', filterable: true, key: 'wearing' },
      { group: '规格参数', label: '蓝牙版本', value: 'Bluetooth 5.3' },
      { group: '规格参数', label: '续航', value: '单次 8 小时 / 含仓共 32 小时' },
      { group: '规格参数', label: '防水等级', value: 'IPX4' },
      { group: '规格参数', label: '充电接口', value: 'USB-C' },
      { group: '规格参数', label: '单耳重量', value: '4.2g' },
      { group: '执行标准', label: '国家标准', value: 'GB 4943.1-2022' },
      { group: '执行标准', label: '质量等级', value: '合格品（CCC 认证）', filterable: true, key: 'grade' },
      { group: '质量与证明', label: '电磁兼容', value: 'GB/T 9254.1-2021 Class B' },
    ],
    standards: { national: 'GB 4943.1-2022', quality: '合格品（CCC 认证）', extra: 'GB/T 9254.1-2021' },
  },
  /* ---------- task-81 工业品案例：每个商品 11–12 行结构化参数、四分组齐全 ---------- */
  'p-3001': {
    params: [
      { group: '基础参数', label: '品牌', value: '华东金属材料（苏锡精密）', filterable: true, key: 'brand' },
      { group: '基础参数', label: '材质', value: 'SUS316L（022Cr17Ni12Mo2）奥氏体不锈钢', filterable: true, key: 'material' },
      { group: '基础参数', label: '表面', value: '2B / BA 光亮退火' },
      { group: '基础参数', label: '产地', value: '江苏无锡', filterable: true, key: 'origin' },
      { group: '规格参数', label: '厚度', value: '0.2 / 0.3 / 0.5mm（厚度公差 ±0.01mm）' },
      { group: '规格参数', label: '宽度', value: '300 / 200mm（宽度公差 ±0.2mm）' },
      { group: '规格参数', label: '卷重', value: '50–200kg，可按需分条' },
      { group: '规格参数', label: '包装', value: '木托盘 + 防潮膜 + 防磕碰护角' },
      { group: '规格参数', label: '供货方式', value: '常备库存，支持小批量试样与定尺分条' },
      { group: '执行标准', label: '产品标准', value: 'GB/T 3280-2015 不锈钢冷轧钢板和钢带' },
      { group: '执行标准', label: '试验方法', value: 'GB/T 228.1-2021 金属材料拉伸试验' },
      { group: '质量与证明', label: '力学性能与证明', value: '抗拉强度 ≥515MPa；规定塑性延伸强度 Rp0.2 随批检测；每批随货提供材质证明书 MTC、拉伸/硬度检测与第三方成分复检报告（演示），炉号全程可追溯' },
    ],
    standards: { national: 'GB/T 3280-2015', quality: '抗拉强度≥515MPa', extra: 'GB/T 228.1-2021' },
  },
  'p-3002': {
    params: [
      { group: '基础参数', label: '品牌', value: '晟航铝业', filterable: true, key: 'brand' },
      { group: '基础参数', label: '材质', value: '7075-T6（Al-Zn-Mg-Cu 系高强铝合金）', filterable: true, key: 'material' },
      { group: '基础参数', label: '状态', value: 'T6 固溶 + 人工时效' },
      { group: '基础参数', label: '产地', value: '山东临沂', filterable: true, key: 'origin' },
      { group: '规格参数', label: '厚度', value: '10 / 20 / 50mm（覆盖 5–50mm 常用规格）' },
      { group: '规格参数', label: '幅面', value: '1250×2500mm，可零切/定尺锯切' },
      { group: '规格参数', label: '密度', value: '约 2.81g/cm³' },
      { group: '规格参数', label: '包装', value: '木箱托盘' },
      { group: '执行标准', label: '板材标准', value: 'GB/T 3880.2-2024 一般工业用铝及铝合金板、带材 第2部分：力学性能' },
      { group: '执行标准', label: '成分/探伤约定', value: 'GB/T 3190-2020 变形铝及铝合金化学成分；超声探伤按 ASTM E2375（AA 级，按需，演示范围）' },
      { group: '质量与证明', label: '力学性能', value: '抗拉强度 ≥572MPa；屈服强度 ≥503MPa；硬度 HB≥150；延伸率 ≥6%' },
      { group: '质量与证明', label: '随批文件', value: '原厂质保书、化学成分与力学性能报告；超声探伤报告按需提供（演示口径，以实际批次报告为准）' },
    ],
    standards: { national: 'GB/T 3880.2', quality: '抗拉≥572MPa', extra: 'GB/T 3190 / ASTM E2375（探伤约定）' },
  },
  'p-3003': {
    params: [
      { group: '基础参数', label: '品牌', value: '科净化学', filterable: true, key: 'brand' },
      { group: '基础参数', label: '材质/有效成分', value: '无水乙醇（工业级，乙醇质量分数 ≥99.9%）', filterable: true, key: 'material' },
      { group: '基础参数', label: 'CAS', value: '64-17-5' },
      { group: '基础参数', label: '产地', value: '江苏南京', filterable: true, key: 'origin' },
      { group: '规格参数', label: '乙醇含量', value: '≥99.9%（质量分数）' },
      { group: '规格参数', label: '水分', value: '≤0.05%' },
      { group: '规格参数', label: '酸度/残渣/甲醇', value: '酸度（以乙酸计）≤0.002%；蒸发残渣 ≤0.001%；甲醇 ≤0.01%' },
      { group: '规格参数', label: '包装', value: '25L 小桶 / 200L 内涂钢桶 / 200L×4 桶托盘' },
      { group: '规格参数', label: '储存', value: '充氮保护，阴凉通风处密闭储存，远离火种热源' },
      { group: '执行标准', label: '参考标准', value: 'GB/T 678-2023 化学试剂 无水乙醇（参考）；GB/T 6820 工业用乙醇（参考）' },
      { group: '质量与证明', label: '每批文件', value: '每批 COA、SDS、危险货物运输随车单据（演示）、批次留样追溯' },
      { group: '质量与证明', label: '合规提示', value: '无色透明、无可见杂质；按危险化学品管理要求销售，采购方需具备相应经营/使用资质（演示口径）' },
    ],
    standards: { national: 'GB/T 678-2023（参考）', quality: '乙醇≥99.9%', extra: 'GB/T 6820' },
  },
  'p-3004': {
    params: [
      { group: '基础参数', label: '品牌', value: '华东工程塑料', filterable: true, key: 'brand' },
      { group: '基础参数', label: '材质', value: 'PA66 + 30% 玻璃纤维增强（PA66-GF30）', filterable: true, key: 'material' },
      { group: '基础参数', label: '阻燃等级', value: 'UL94 V-0（1.6mm，演示数据）；无卤阻燃体系', filterable: true, key: 'grade' },
      { group: '基础参数', label: '产地', value: '浙江余姚', filterable: true, key: 'origin' },
      { group: '规格参数', label: '拉伸强度', value: '≥175MPa' },
      { group: '规格参数', label: '弯曲模量', value: '≥8,500MPa' },
      { group: '规格参数', label: '热变形温度', value: '≥240℃（1.8MPa）' },
      { group: '规格参数', label: '密度 / 介电强度', value: '密度约 1.36g/cm³；介电强度 ≥20kV/mm' },
      { group: '规格参数', label: '成型收缩率', value: '0.3–0.6%' },
      { group: '规格参数', label: '包装', value: '25kg 铝箔防潮袋 + 纸箱 / 托盘（25kg×40 袋）' },
      { group: '执行标准', label: '性能/阻燃参考', value: 'GB/T 1040.2 / ISO 527-2（拉伸）；UL94 / IEC 60695（阻燃参考）' },
      { group: '质量与证明', label: '随批文件与使用', value: '每批 COA、RoHS/REACH 报告（演示）；建议 80–90℃×4h 干燥，注塑前水分 ≤0.2%，低吸水、低翘曲' },
    ],
    standards: { national: 'GB/T 1040.2', quality: '拉伸强度≥175MPa', extra: 'UL94 V-0 / IEC 60695' },
  },
  'p-3005': {
    params: [
      { group: '基础参数', label: '品牌', value: '恒力紧固件', filterable: true, key: 'brand' },
      { group: '基础参数', label: '材质', value: 'SUS304 / A2-70 奥氏体不锈钢', filterable: true, key: 'material' },
      { group: '基础参数', label: '规格', value: 'M10×40（另可选 M12×50）' },
      { group: '基础参数', label: '产地', value: '浙江嘉兴', filterable: true, key: 'origin' },
      { group: '规格参数', label: '螺纹', value: '公制 M10（M12×50 规格为 M12）' },
      { group: '规格参数', label: '长度', value: '40mm（M12×50 规格为 50mm）' },
      { group: '规格参数', label: '螺纹公差', value: '6g' },
      { group: '规格参数', label: '表面处理', value: '固溶钝化' },
      { group: '规格参数', label: '包装', value: '100只/盒（M10×40）；500只/箱（M10×40）；100只/盒（M12×50）' },
      { group: '执行标准', label: '执行标准', value: 'GB/T 5782-2016 六角头螺栓；GB/T 3098.6-2023 不锈钢螺栓机械性能' },
      { group: '质量与证明', label: '机械性能与检测', value: '抗拉强度 ≥700MPa；Rp0.2 ≥450MPa；中性盐雾 240h 无红锈（抽检/演示）；随批材质证明、硬度/保证载荷与盐雾检测报告（演示）' },
    ],
    standards: { national: 'GB/T 5782-2016', quality: 'A2-70', extra: 'GB/T 3098.6-2023' },
  },
  'p-3006': {
    params: [
      { group: '基础参数', label: '品牌', value: '微科焊接材料', filterable: true, key: 'brand' },
      { group: '基础参数', label: '合金', value: 'Sn96.5Ag3.0Cu0.5（SAC305 无铅焊锡膏）', filterable: true, key: 'material' },
      { group: '基础参数', label: '粉径', value: 'Type4，20–38μm（另可选 Type3）', filterable: true, key: 'grade' },
      { group: '基础参数', label: '产地', value: '广东深圳', filterable: true, key: 'origin' },
      { group: '规格参数', label: '金属含量', value: '88.5±0.5%' },
      { group: '规格参数', label: '卤素', value: '无卤 / 低卤，残留低、润湿性好' },
      { group: '规格参数', label: '粘度', value: '约 200Pa·s（可调）' },
      { group: '规格参数', label: '包装', value: '500g 真空罐（另有 1kg/罐、Type3 500g/罐）' },
      { group: '规格参数', label: '储存与使用', value: '2–10℃ 冷藏；回温 ≥4h 并充分搅拌；开封后建议 24h 内用完' },
      { group: '执行标准', label: '参照标准', value: 'IPC J-STD-004 / J-STD-005 / J-STD-006（参考）' },
      { group: '质量与证明', label: '随批文件与质保', value: '每批 COA、RoHS 报告与冷藏记录（演示）；未开封 2–10℃ 保质期 6 个月；支持氮气回流' },
    ],
    standards: { national: 'IPC J-STD-004/005', quality: 'SAC305 Type4', extra: 'RoHS（演示）' },
  },
  'p-3007': {
    params: [
      { group: '基础参数', label: '品牌', value: '恒动轴承', filterable: true, key: 'brand' },
      { group: '基础参数', label: '型号', value: '6205-2RS（同系列可选 6206-2RS / 6305-2RS）' },
      { group: '基础参数', label: '材质', value: 'GCr15 高碳铬轴承钢套圈与钢球（真空脱气热处理）', filterable: true, key: 'material' },
      { group: '基础参数', label: '产地', value: '浙江慈溪', filterable: true, key: 'origin' },
      { group: '规格参数', label: '内径', value: '25mm' },
      { group: '规格参数', label: '外径', value: '52mm' },
      { group: '规格参数', label: '宽度', value: '15mm' },
      { group: '规格参数', label: '额定载荷', value: '动载荷 Cr 14.0kN；静载荷 Cor 7.8kN' },
      { group: '规格参数', label: '极限转速', value: '约 9,500r/min（脂润滑，参考）' },
      { group: '规格参数', label: '密封与精度', value: '双面 NBR 橡胶密封（2RS）；精度 P0；振动等级 Z1' },
      { group: '执行标准', label: '执行标准', value: 'GB/T 276-2013 深沟球轴承外形尺寸；GB/T 307.3-2017 滚动轴承 通用技术规则' },
      { group: '质量与证明', label: '质量与检测', value: '硬度 HRC59–63；预填锂基润滑脂；工作温度 -30℃~+100℃；10 套/盒独立防锈包装；材质/硬度/游隙/振动检测报告与合格证（演示）' },
    ],
    standards: { national: 'GB/T 276-2013', quality: 'P0 / Z1', extra: 'GB/T 307.3-2017' },
  },
  'p-3008': {
    params: [
      { group: '基础参数', label: '品牌', value: '蓝海新材料', filterable: true, key: 'brand' },
      { group: '基础参数', label: '产品', value: 'E-51 / EP-51 双酚 A 型低分子量环氧树脂（工业级）', filterable: true, key: 'material' },
      { group: '基础参数', label: 'CAS', value: '25068-38-6' },
      { group: '基础参数', label: '产地', value: '江苏南通', filterable: true, key: 'origin' },
      { group: '规格参数', label: '环氧当量', value: '184–195 g/eq' },
      { group: '规格参数', label: '环氧值', value: '0.51–0.54 eq/100g' },
      { group: '规格参数', label: '粘度', value: '10,000–14,000 mPa·s（25℃）' },
      { group: '规格参数', label: '色度/水分/挥发分', value: '色度 ≤30 Hazen；水分 ≤0.1%；挥发分 ≤0.5%' },
      { group: '规格参数', label: '包装', value: '25kg 小桶 / 240kg 镀锌铁桶 / 25kg×20 桶托盘' },
      { group: '执行标准', label: '执行标准', value: 'GB/T 13657-2011 双酚A型环氧树脂' },
      { group: '质量与证明', label: '质量与储存', value: '每批 COA（环氧值/粘度/色度/水分，演示）；可水解氯 ≤0.02%；阴凉干燥通风处避光储存，未开封保质期 12 个月；支持定制小样' },
    ],
    standards: { national: 'GB/T 13657-2011', quality: '环氧值 0.51–0.54', extra: '环氧当量 184–195 g/eq' },
  },
};

/** 取某商品的结构化资料（没有则 null，调用方据此回退 buildProductParams） */
function profileOf(productId) {
  return CR05_PROFILES[productId] || null;
}



/**
 * CR-05 第二步：种子的「在售批次」
 *
 * 背景（为什么必须有它）：「销售批次 = 生产批次」意味着没有被完工入库的批次就没有在售批次。
 * 若照字面实现「无在售批次 → 只能预定」，18 个种子商品一个批次都没有 → **整个商城的立即购买全部失效**，
 * 购物车 / 下单 / 定期购全链路一起崩。所以种子化时为每个商品×规格补一个在售批次：
 *   · 货量 = 把该商品的库存按规格平均分配（合计仍等于 product.stock，展示口径不变）
 *   · 货号 / 证明 / 发证机构按品类给可信的演示数据
 *   · completedAt 按商品下标递增，保证 FIFO 有确定顺序
 * 演示数据被清空（例如生产端 clearFactoryData）后，买家侧按 SALE_MODE.legacy 退回按库存购买，
 * 不会因为「一条批次都没有」就把商城判死。
 */
const SEED_CERT_ISSUER = {
  'cat-fresh': '省农产品质量安全检测中心',
  'cat-staple': '黑龙江省粮食质量监督检验站',
  'cat-snack': '市食品质量检验检测中心',
  'cat-home': '日用消费品质量检测中心',
  'cat-digital': '电子信息产品质量检验中心',
  'cat-sport': '体育用品质量检测中心',
  'cat-industrial': '工业品质量检验检测中心',
};

const SEED_CERT_BASE_AT = Date.UTC(2026, 0, 1);
const SEED_CERT_VALID_UNTIL = Date.UTC(2029, 0, 1);
const SEED_BATCH_DAY = 86400000;

/** 生成 18 个商品 × 各规格的在售批次（确定性：同样入参必得同样结果） */
function buildSeedBatches(products = SEED_PRODUCTS, now = Date.UTC(2026, 11, 1)) {
  const batches = [];
  let seq = 0;
  (products || []).forEach((product, index) => {
    const specs = Array.isArray(product.specs) && product.specs.length ? product.specs : [{ id: '', label: product.specLabel || '' }];
    const total = Math.max(0, Math.trunc(Number(product.stock) || 0));
    // 均分：每个规格的初始可售量相同，合计严格等于 product.stock（CR-05 ① 的断言口径）。
    // 注意：均分会让「两个规格初始可售量相同」，因此商详切规格时库存行不一定变化；
    // 一旦某个规格先被卖出，两者就会不同（机制仍工作，属数据层面的巧合）。
    const base = Math.floor(total / specs.length);
    let rest = total - base * specs.length;
    specs.forEach((spec, specIndex) => {
      seq += 1;
      const qty = base + (specIndex === 0 ? rest : 0);
      const lotNo = 'LOT-2026-' + String(seq).padStart(4, '0');
      const issuer = SEED_CERT_ISSUER[product.categoryId] || '质量技术监督检测中心';
      batches.push({
        batchId: 'SB-' + product.id + '-' + (spec.id || 'default'),
        seed: true,
        productId: product.id,
        specId: spec.id || '',
        title: product.title,
        emoji: product.emoji,
        specLabel: spec.label || '',
        qty,
        sources: [],
        dueAt: now,
        status: 'done',
        startedAt: now - (30 - index) * SEED_BATCH_DAY,
        completedAt: now - (30 - index) * SEED_BATCH_DAY,
        goodQty: qty,
        defectQty: 0,
        restockedQty: qty,
        sellableQty: qty,
        soldQty: 0,
        listing: 'on-sale',
        lotNo,
        // 生产成本（整数分）：约 60% 的种子批次有值、其余为 null（用于验证「有值展示 / 无值不展示」）。
        // 取值 = 该规格售价的 55%–75%，保证低于售价、看起来合理。
        costCents: seq % 5 === 2 || seq % 5 === 4 ? null
          : Math.max(100, Math.round((Number(product.priceCents) || 1000) * (0.55 + (seq % 4) * 0.05) / 10) * 10),
        cert: {
          certNo: 'Q-2026-' + String(seq).padStart(4, '0'),
          issuer,
          issuedAt: SEED_CERT_BASE_AT,
          validUntil: SEED_CERT_VALID_UNTIL,
          conclusion: '合格',
          fileName: '批次合格证明-' + lotNo + '.pdf',
          uploadedAt: SEED_CERT_BASE_AT,
        },
        reports: [],
        createdAt: now - (30 - index) * SEED_BATCH_DAY,
        updatedAt: now,
      });
    });
  });
  return batches;
}

const SEED_BATCHES = buildSeedBatches();

const SEED_DEALS = [  {
    id: 'promo-sat', title: '周六 · 生鲜日', themeDay: 'sat', bannerText: '周六生鲜日 · 冷链直发 低至 6 折',
    productIds: ['p-1001', 'p-1002', 'p-1003', 'p-1007'], discountText: '低至 6 折',
  },
  {
    id: 'promo-sun', title: '周日 · 囤货日', themeDay: 'sun', bannerText: '周日囤货日 · 囤得越多省得越多',
    productIds: ['p-1004', 'p-1005', 'p-1008', 'p-1010', 'p-1011'], discountText: '满 199 减 30',
  },
];

/**
 * 补全检索字段（CR-01 §四·3 召回字段：name/brand/category/tags/keywords/description）
 * 01 §6.2 的商品模型没有 brand / keywords，这里按标题与标签推导默认值，避免逐条手写。
 *
 * 注意：本函数**只做 CR-01/CR-02 的既有派生**，不掺 CR-05 的结构化参数 ——
 * `__seed.SEARCHABLE_PRODUCTS` 直接用它，validate 的 CR-02-28 要求它与 buildProductParams 严格一致。
 * CR-05 的参数与标准由 `withProfiles`（只用于种子写入与读库归一）叠加。
 */
function withSearchFields(products, categoryNames) {
  const names = categoryNames || SEED_CATEGORY_NAMES;
  return (products || []).map((product, index) => {
    const patch = PRODUCT_SEARCH_PATCH[product.id] || {};
    const brand = product.brand || patch.brand || '';
    const keywords = Array.isArray(product.keywords) && product.keywords.length
      ? product.keywords.slice()
      : (patch.keywords ? patch.keywords.slice() : Array.from(new Set([product.title, product.subtitle, ...(product.tags || [])].filter(Boolean))));
    // CR-02 §5.2：商品侧派生字段（评分 / 评价数 / 店铺 / 上架时间 / 多组 SKU / 参数表）——纯派生，不新增商品与分类
    return decorateProduct({ ...product, brand, keywords }, index, names);
  });
}

/**
 * CR-05：给代表性商品叠加结构化参数与执行标准（**只用于写库 / 读库归一**）。
 * 已有 params / standards 时以商品自身为准 —— B 端编辑过的值不会被种子覆盖回来。
 */
function withProfiles(products, categoryNames) {
  const list = (products || []).map((product) => {
    const profile = profileOf(product.id);
    if (!profile) return product;
    return {
      ...product,
      params: Array.isArray(product.params) && product.params.length ? product.params : profile.params,
      standards: product.standards && typeof product.standards === 'object' ? product.standards : profile.standards,
    };
  });
  return withSearchFields(list, categoryNames);
}

/**
 * 搜索事件种子分布（01b §8.3，合计 181 条）
 * 列：[关键词, 近 24h, 24–168h, 168–336h]；productId / resultCount / topProductIds 由真实检索计算，禁止写死。
 */
const SEED_SEARCH_TABLE = [
  ['保温杯', 12, 6, 4],
  ['耳机', 5, 15, 6],
  ['车厘子', 4, 10, 5],
  ['抽纸', 3, 8, 4],
  ['大米', 3, 6, 4],
  ['台灯', 2, 6, 3],
  ['跑步鞋', 2, 5, 3],
  ['蓝莓', 2, 5, 3],
  ['酸奶', 2, 4, 3],
  ['坚果', 1, 4, 2],
  ['移动电源', 2, 3, 2],
  ['垃圾袋', 1, 3, 2],
  ['洗衣凝珠', 1, 3, 2],
  ['花生油', 1, 2, 2],
  ['挂面', 1, 2, 1],
  ['小番茄', 1, 2, 1],
  ['降噪耳机', 1, 2, 1],
  ['吐司', 0, 2, 1],
];

/** 成交事件种子分布（01b §8.3）：列 = [商品 id, 近 24h 件数, 24–168h 件数, 168–336h 件数] */
const SEED_DEAL_TABLE = [
  ['p-1010', 18, 5, 4],
  ['p-1004', 4, 22, 8],
  ['p-1001', 6, 8, 5],
  ['p-1008', 5, 6, 4],
  ['p-1007', 4, 5, 3],
  ['p-1013', 3, 4, 2],
  ['p-1015', 3, 3, 2],
  ['p-1012', 2, 3, 2],
  ['p-1011', 2, 2, 2],
  ['p-1018', 1, 2, 1],
  ['p-1016', 1, 2, 1],
  ['p-1017', 1, 1, 1],
];

/** 三个时段的偏移生成参数（01b §8.3：确定性，不使用 Math.random） */
const SEED_BUCKETS = [
  { startH: 1, spanH: 22 },
  { startH: 25, spanH: 142 },
  { startH: 169, spanH: 166 },
];

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 3600 * 1000;

/** 向下取整到分钟（种子基准时刻） */
function floorToMinute(ts) {
  return Math.floor(ts / MINUTE_MS) * MINUTE_MS;
}

/** 第 k 条（共 n 条）在指定时段的时间偏移，四舍五入到整分钟 */
function seedOffsetMs(bucket, index, count) {
  const hours = bucket.startH + (index * bucket.spanH) / Math.max(1, count - 1);
  return Math.round((hours * HOUR_MS) / MINUTE_MS) * MINUTE_MS;
}

/** 把件数拆成若干条事件（qty 按 [1,2,3] 循环） */
function splitQty(total) {
  const pieces = [];
  let remain = Math.max(0, Math.trunc(total));
  const cycle = [1, 2, 3];
  let index = 0;
  while (remain > 0) {
    const qty = Math.min(cycle[index % cycle.length], remain);
    pieces.push(qty);
    remain -= qty;
    index += 1;
  }
  return pieces;
}

/**
 * 生成种子事件（01b §8.3，纯函数、确定性）
 * @param {number} seedBase 基准时刻（建议向下取整到分钟）
 * @param {object[]} [products] 商品快照（用于计算真实检索命中数、Top5 与单价快照）
 * @param {{categoryNames?:Record<string,string>}} [options]
 * @returns {{searchEvents:object[], dealEvents:object[], seedBase:number}}
 */
export function buildSeedEvents(seedBase, products = SEED_PRODUCTS, options = {}) {
  const catalog = withSearchFields(products);
  const categoryNames = options.categoryNames || {};
  const searchEvents = [];
  const dealEvents = [];
  let searchSeq = 0;
  let dealSeq = 0;

  const hitsOf = (keyword) => {
    const result = searchCatalog(catalog, keyword, { categoryNames, limit: 5 });
    return {
      resultCount: result.total,
      productId: result.list.length ? result.list[0].product.id : null,
      topProductIds: result.list.map((item) => item.product.id),
    };
  };

  for (const [keyword, ...buckets] of SEED_SEARCH_TABLE) {
    const hits = hitsOf(keyword);
    SEED_BUCKETS.forEach((bucket, bucketIndex) => {
      const count = buckets[bucketIndex] || 0;
      for (let k = 0; k < count; k += 1) {
        const at = seedBase - seedOffsetMs(bucket, k, count);
        searchSeq += 1;
        searchEvents.push({
          id: 'se-' + at + '-' + searchSeq,
          keyword,
          normalizedKeyword: normalizeText(keyword),
          productId: hits.productId,
          resultCount: hits.resultCount,
          topProductIds: hits.topProductIds,
          sort: 'relevance',
          at,
          seed: true,
        });
      }
    });
  }

  const byId = new Map(catalog.map((product) => [product.id, product]));
  for (const [productId, ...buckets] of SEED_DEAL_TABLE) {
    const product = byId.get(productId);
    if (!product) continue;
    SEED_BUCKETS.forEach((bucket, bucketIndex) => {
      const pieces = splitQty(buckets[bucketIndex] || 0);
      pieces.forEach((qty, k) => {
        const at = seedBase - seedOffsetMs(bucket, k, pieces.length);
        dealSeq += 1;
        dealEvents.push({
          id: 'de-' + at + '-' + dealSeq,
          productId,
          qty,
          unitPriceCents: product.priceCents,
          orderId: 'SEED-' + productId,
          at,
          seed: true,
        });
      });
    });
  }

  return { searchEvents, dealEvents, seedBase };
}

/** 种子时间戳统一按 UTC+8 计算，保证任何时区下订单号与展示时间一致 */
const at8 = (y, m, d, hh, mm) => Date.UTC(y, m - 1, d, hh - 8, mm, 0, 0);

const DEMO_ACCOUNTS = [
  {
    id: 'u-13800138000', phone: '13800138000', nickname: '周末买手小林', email: 'xiaoman@example.com',
    password: 'Sxg12345', salt: 'sxgdemo1', passwordHint: { type: 'text', text: '我常用的是生日加名字首字母' },
    profileCompleted: true, createdAt: at8(2024, 5, 1, 9, 30), lastLoginAt: at8(2024, 5, 19, 9, 41), loginCount: 12,
  },
  {
    id: 'u-13900139000', phone: '13900139000', nickname: '', email: '',
    password: 'Sxg12345', salt: 'sxgdemo2', passwordHint: null,
    profileCompleted: false, createdAt: at8(2024, 5, 20, 11, 0), lastLoginAt: at8(2024, 5, 20, 11, 2), loginCount: 1,
  },
  // CR-04 生产端演示账号：生产经理（可访问 #/factory）
  {
    id: 'u-13700137000', phone: '13700137000', nickname: '生产经理老周', email: 'factory@example.com',
    password: 'Sxg12345', salt: 'sxgdemo3', passwordHint: null,
    profileCompleted: true, role: 'factory',
    createdAt: at8(2024, 5, 8, 8, 0), lastLoginAt: at8(2024, 5, 21, 8, 30), loginCount: 6,
  },
];

function buildSeedOrders() {
  const productMap = new Map(SEED_PRODUCTS.map((p) => [p.id, p]));
  const makeLine = (productId, specId, qty) => {
    const product = productMap.get(productId);
    const spec = product.specs.find((s) => s.id === specId) || product.specs[0];
    const priceCents = product.priceCents + (spec.priceDeltaCents || 0);
    const shop = shopOfCategory(product.categoryId);
    const line = {
      lineId: 'u-13800138000:' + productId + ':' + specId,
      productId,
      specId,
      title: product.title,
      subtitle: product.subtitle,
      emoji: product.emoji,
      shopId: shop.id,
      shopName: shop.name,
      brand: product.brand || (PRODUCT_SEARCH_PATCH[productId] ? PRODUCT_SEARCH_PATCH[productId].brand : '') || '',
      specLabel: spec.label,
      priceCents,
      originPriceCents: product.originPriceCents + (spec.priceDeltaCents || 0),
      qty,
    };
    line.lineTotalCents = calcLineTotalCents(line);
    return line;
  };
  const orders = [
    {
      id: 'SO202405180001',
      userId: 'u-13800138000',
      status: ORDER_STATUS.done,
      statusLabel: ORDER_STATUS_LABEL.done,
      items: [makeLine('p-1004', 's-5kg', 1), makeLine('p-1010', 's-24', 2)],
      deliveryText: '本周六 09:00–18:00 送达',
      receiver: { name: '林小满', phone: '13800138000', address: '上海市浦东新区张江路 88 号 3 号楼 502' },
      createdAt: at8(2024, 5, 18, 10, 12),
    },
    {
      id: 'SO202405190002',
      userId: 'u-13800138000',
      status: ORDER_STATUS.shipped,
      statusLabel: ORDER_STATUS_LABEL.shipped,
      items: [makeLine('p-1001', 's-2jin', 1), makeLine('p-1007', 's-12', 1)],
      deliveryText: '本周日 09:00–18:00 送达',
      receiver: { name: '林小满', phone: '13800138000', address: '上海市浦东新区张江路 88 号 3 号楼 502' },
      createdAt: at8(2024, 5, 19, 9, 41),
    },
  ];
  return orders.map((order) => {
    const totals = calcCartTotals(order.items, { onlySelected: false });
    const shopIds = Array.from(new Set(order.items.map((item) => item.shopId).filter(Boolean)));
    return {
      ...order,
      // CR-02 §5.3：订单店铺快照（取首行店铺；多店铺时页面显示「等 n 家店铺」）
      shopId: shopIds[0] || '',
      shopName: (order.items.find((item) => item.shopName) || {}).shopName || '',
      shopCount: shopIds.length,
      itemsCount: totals.itemCount,
      totalCents: totals.payableCents,
      discountCents: totals.discountCents,
      paidAt: order.createdAt,
      seed: true,
    };
  });
}

/* ============================ 读写工具 ============================ */

const readUsers = () => {
  const list = local.get(STORAGE_KEYS.users, []);
  return Array.isArray(list) ? list : [];
};
const writeUsers = (list) => local.set(STORAGE_KEYS.users, list);
const findUserByPhone = (phone) => readUsers().find((user) => user.phone === normalizePhone(phone)) || null;
const findUserById = (id) => readUsers().find((user) => user.id === id) || null;

function persistUser(user) {
  const list = readUsers();
  const index = list.findIndex((item) => item.id === user.id);
  if (index >= 0) list[index] = user;
  else list.push(user);
  writeUsers(list);
  return user;
}

function removeUser(userId) {
  writeUsers(readUsers().filter((user) => user.id !== userId));
}

/** 公开用户视图：绝不下发 passwordHash 与密保答案 */
export function toPublicUser(user) {
  if (!user) return null;
  const hint = user.passwordHint || null;
  return {
    id: user.id,
    phone: user.phone,
    nickname: user.nickname || '',
    email: user.email || '',
    profileCompleted: isProfileCompleted(user),
    // CR-04：角色（'shopper' 买家 / 'factory' 生产经理）；老用户无该字段按买家处理
    role: user.role === 'factory' ? 'factory' : 'shopper',
    hasPassword: Boolean(user.passwordHash),
    passwordUpdatedAt: user.passwordUpdatedAt || 0,
    passwordHint: hint
      ? { type: hint.type || null, text: hint.text || '', question: hint.question || '', hasAnswer: Boolean(hint.answer) }
      : null,
    completeness: profileCompleteness(user),
    nextStep: nextOnboardingStep(user),
    createdAt: user.createdAt || 0,
    lastLoginAt: user.lastLoginAt || 0,
    loginCount: user.loginCount || 0,
    lockedUntil: user.lockedUntil || 0,
  };
}

function readSessionRecord() {
  const fromLocal = local.get(STORAGE_KEYS.session, null);
  if (fromLocal && fromLocal.token) return fromLocal;
  const fromSession = sessionStore.get(STORAGE_KEYS.session, null);
  if (fromSession && fromSession.token) return fromSession;
  return null;
}

function writeSessionRecord(record) {
  if (record.remember) {
    local.set(STORAGE_KEYS.session, record);
    sessionStore.remove(STORAGE_KEYS.session);
  } else {
    sessionStore.set(STORAGE_KEYS.session, record);
    local.remove(STORAGE_KEYS.session);
  }
  return record;
}

function clearSessionRecord() {
  local.remove(STORAGE_KEYS.session);
  sessionStore.remove(STORAGE_KEYS.session);
}

function buildSession(user, remember) {
  const issuedAt = nowTs();
  const ttl = remember ? SESSION_RULES.REMEMBER_MS : SESSION_RULES.SHORT_MS;
  return {
    token: randomToken(16),
    userId: user.id,
    remember: Boolean(remember),
    issuedAt,
    expiresAt: issuedAt + ttl,
  };
}

/** 会话有效性检查：过期即清会话（01 §5.5） */
function readValidSession() {
  const record = readSessionRecord();
  if (!record) return null;
  if (record.expiresAt && nowTs() > record.expiresAt) {
    clearSessionRecord();
    return { expired: true, record };
  }
  return { expired: false, record };
}

function currentUser() {
  const session = readValidSession();
  if (!session || session.expired || !session.record) return null;
  return findUserById(session.record.userId);
}

function requireUser() {
  const user = currentUser();
  if (!user) {
    return { user: null, error: fail(ERROR_CODES.UNAUTHORIZED, MESSAGES.common.loginRequired) };
  }
  return { user, error: null };
}

/* -------- 购物车 / 订单 / 收货信息 -------- */

/**
 * CR-02 §5.3：购物车行的店铺 / 品牌快照回填
 * 老版本（SCHEMA_VERSION < 3）写入的车行没有 shopId / shopName，按当前目录回填；
 * 商品已不存在（失效行）时保持原样，由页面放入「失效商品区」，不参与店铺分组。
 */
function withShopSnapshot(line) {
  if (!line || typeof line !== 'object') return line;
  const product = findProduct(line.productId);
  if (!product) return line;
  const shop = shopOfCategory(product.categoryId);
  const shopId = product.shopId || shop.id;
  const shopName = product.shopName || shop.name;
  const brand = line.brand || product.brand || '';
  if (line.shopId === shopId && line.shopName === shopName && line.brand === brand) return line;
  return { ...line, shopId, shopName, brand };
}

const readCart = (userId) => {
  const lines = local.get(storageKey.cart(userId), []);
  if (!Array.isArray(lines)) return [];
  return lines.map((line) => withShopSnapshot(line));
};
const writeCart = (userId, lines) => local.set(storageKey.cart(userId), lines);
const readOrders = (userId) => {
  const orders = local.get(storageKey.orders(userId), []);
  return Array.isArray(orders) ? orders : [];
};
const writeOrders = (userId, orders) => local.set(storageKey.orders(userId), orders);

const findProduct = (productId) =>
  (local.get(STORAGE_KEYS.products, []) || []).find((item) => item.id === productId) || null;

const buildCartLine = (userId, product, spec, qty) => {
  const priceCents = product.priceCents + (spec.priceDeltaCents || 0);
  const shop = shopOfCategory(product.categoryId);
  return {
    lineId: userId + ':' + product.id + ':' + spec.id,
    productId: product.id,
    specId: spec.id,
    title: product.title,
    subtitle: product.subtitle,
    emoji: product.emoji,
    // CR-02 §5.3：加购时把店铺 / 品牌一起快照（与既有 title / priceCents 同一策略）
    shopId: product.shopId || shop.id,
    shopName: product.shopName || shop.name,
    brand: product.brand || '',
    specLabel: spec.label,
    priceCents,
    originPriceCents: product.originPriceCents + (spec.priceDeltaCents || 0),
    qty,
    selected: true,
    addedAt: nowTs(),
  };
};

/* ============================ 种子化 ============================ */

function writeCatalog() {
  local.set(STORAGE_KEYS.categories, SEED_CATEGORIES);
  local.set(STORAGE_KEYS.products, withProfiles(SEED_PRODUCTS, SEED_CATEGORY_NAMES));
  local.set(STORAGE_KEYS.deals, SEED_DEALS);
  // CR-05：种子在售批次（商城开箱即可购买）；演示数据被清空后买家侧会退回按库存购买
  syncSeedSaleBatches();
}

/** 目录种子修订号：2 = 追加工业品分类与 8 个工业品案例（不升 SCHEMA_VERSION、不重置用户数据） */
const CATALOG_SEED_REVISION = 2;

/**
 * 保证种子商品都有在售批次（不覆盖已有批次、不重复补）。
 * 新装：写入全部种子批次；老库升级：只追加本次缺失商品（p-3001…p-3008）的批次。
 */
function syncSeedSaleBatches() {
  const seeded = buildSeedBatches();
  const existingSale = local.get(STORAGE_KEYS.saleBatches, []);
  if (!Array.isArray(existingSale) || !existingSale.length) {
    local.set(STORAGE_KEYS.saleBatches, seeded);
    return seeded.length;
  }
  const presentIds = new Set(existingSale.map((batch) => batch && batch.productId));
  const missing = seeded.filter((batch) => !presentIds.has(batch.productId));
  if (missing.length) local.set(STORAGE_KEYS.saleBatches, existingSale.concat(missing));
  return missing.length;
}

/**
 * task-81：老用户 localStorage 非破坏升级——旧 schemaVersion 3 的 18 商品 / 6 分类库，
 * 在不清空用户自建闲置、B 端商品编辑、购物车、订单、用户的前提下，追加 cat-industrial 与 8 个工业品。
 * 以 meta.catalogSeedRevision 标记已升级；已升级库若种子商品缺失则走既有全量重建自愈逻辑。
 */
function upgradeCatalogSeedRevision() {
  const result = { updated: false, addedProducts: 0, addedCategories: 0, addedBatches: 0 };
  const meta = local.get(STORAGE_KEYS.meta, null) || {};
  if (Number(meta.catalogSeedRevision || 0) >= CATALOG_SEED_REVISION) return result;
  const storedProducts = local.get(STORAGE_KEYS.products, []);
  const storedCategories = local.get(STORAGE_KEYS.categories, []);
  if (!Array.isArray(storedProducts) || !storedProducts.length || !Array.isArray(storedCategories)) return result;
  const products = storedProducts.slice();
  const categories = storedCategories.slice();
  const haveProduct = new Set(products.map((product) => product && product.id));
  const haveCategory = new Set(categories.map((category) => category && category.id));
  const addCategories = SEED_CATEGORIES.filter((category) => !haveCategory.has(category.id));
  if (addCategories.length) {
    categories.push(...addCategories);
    local.set(STORAGE_KEYS.categories, categories);
    result.addedCategories = addCategories.length;
  }
  const categoryNames = { ...SEED_CATEGORY_NAMES, ...Object.fromEntries(categories.map((category) => [category.id, category.name])) };
  const addProducts = SEED_PRODUCTS.filter((product) => !haveProduct.has(product.id));
  if (addProducts.length) {
    products.push(...withProfiles(addProducts, categoryNames));
    local.set(STORAGE_KEYS.products, products);
    result.addedProducts = addProducts.length;
  }
  const existingBatches = local.get(STORAGE_KEYS.saleBatches, []);
  const newProductIds = new Set(addProducts.map((product) => product.id));
  if (Array.isArray(existingBatches) && existingBatches.length) {
    const presentBatchIds = new Set(existingBatches.map((batch) => batch && batch.productId));
    const addBatches = buildSeedBatches().filter((batch) => newProductIds.has(batch.productId) && !presentBatchIds.has(batch.productId));
    if (addBatches.length) {
      local.set(STORAGE_KEYS.saleBatches, existingBatches.concat(addBatches));
      result.addedBatches = addBatches.length;
    }
  } else {
    // 老库没有任何在售批次（例如曾被清空）：按现行种子一次性补齐，保持开箱可买
    const seeded = buildSeedBatches();
    local.set(STORAGE_KEYS.saleBatches, seeded);
    result.addedBatches = seeded.length;
  }
  local.set(STORAGE_KEYS.meta, { ...meta, catalogSeedRevision: CATALOG_SEED_REVISION });
  result.updated = result.addedProducts > 0 || result.addedCategories > 0 || result.addedBatches > 0;
  return result;
}

const readEvents = (key) => {
  const raw = local.get(key, []);
  return Array.isArray(raw) ? raw : [];
};

/** 窗口内事件条数（过期重注入判定用） */
function countInWindow(events, windowKey, now) {
  const range = windowRange(windowKey, now);
  return events.filter((event) => event && typeof event.at === 'number' && event.at > range.start && event.at <= range.end).length;
}

/**
 * 事件种子写入 + 过期重注入（01b §8.3）
 * 1) 首次运行（或 force=true）：以「bootstrap 时刻向下取整到分钟」为 seedBase 注入；
 * 2) 过期重注入：now − eventsSeededAt > 12h 且**该 kind** 在近 24h 窗口内 0 条 →
 *    删除该 kind 中 seed === true 的事件（用户事件一律保留）并以最新 now 重新注入。
 * 这样演示项目放置数天后日榜不会变空（CR01-5 在任何时刻都成立）。
 */
function writeSeedEvents(force = false) {
  const now = nowTs();
  const products = currentProducts();
  const categoryNames = currentCategoryNames();
  let meta = local.get(STORAGE_KEYS.meta, null) || {};
  let searchEvents = readEvents(STORAGE_KEYS.searchEvents);
  let dealEvents = readEvents(STORAGE_KEYS.dealEvents);
  const firstRun = force || !searchEvents.length || !dealEvents.length || !meta.eventsSeededAt;

  if (firstRun) {
    const seedBase = floorToMinute(now);
    const built = buildSeedEvents(seedBase, products, { categoryNames });
    local.set(STORAGE_KEYS.searchEvents, built.searchEvents);
    local.set(STORAGE_KEYS.dealEvents, built.dealEvents);
    local.set(STORAGE_KEYS.meta, { ...meta, eventsSeededAt: now });
    return {
      seeded: true,
      seedBase,
      searchEvents: built.searchEvents.length,
      dealEvents: built.dealEvents.length,
      reinjected: { search: true, deal: true },
    };
  }

  const stale = now - Number(meta.eventsSeededAt || 0) > SEARCH_RULES.SEED_STALE_MS;
  const reinjected = { search: false, deal: false };
  if (stale) {
    const seedBase = floorToMinute(now);
    if (countInWindow(searchEvents, 'day', now) === 0) {
      const built = buildSeedEvents(seedBase, products, { categoryNames });
      searchEvents = searchEvents.filter((event) => !event || event.seed !== true).concat(built.searchEvents);
      local.set(STORAGE_KEYS.searchEvents, searchEvents);
      reinjected.search = true;
    }
    if (countInWindow(dealEvents, 'day', now) === 0) {
      const built = buildSeedEvents(seedBase, products, { categoryNames });
      dealEvents = dealEvents.filter((event) => !event || event.seed !== true).concat(built.dealEvents);
      local.set(STORAGE_KEYS.dealEvents, dealEvents);
      reinjected.deal = true;
    }
    if (reinjected.search || reinjected.deal) local.set(STORAGE_KEYS.meta, { ...meta, eventsSeededAt: now });
  }
  return {
    seeded: false,
    searchEvents: searchEvents.length,
    dealEvents: dealEvents.length,
    reinjected,
  };
}

/** 构造单个演示账号记录（只构造，不写库） */
function buildDemoUser(demo) {
  return createUser({
    id: demo.id,
    phone: demo.phone,
    nickname: demo.nickname,
    email: demo.email,
    passwordHash: hashPassword(demo.password, demo.salt),
    passwordUpdatedAt: demo.createdAt,
    passwordHint: demo.passwordHint,
    profileCompleted: demo.profileCompleted,
    // CR-04：生产经理演示账号带 role；其余账号默认买家
    role: demo.role === 'factory' ? 'factory' : 'shopper',
    createdAt: demo.createdAt,
    lastLoginAt: demo.lastLoginAt,
    loginCount: demo.loginCount,
  });
}

/** 仅在用户表为空时调用：写入全部演示账号 + 演示订单 */
function writeDemoAccounts() {
  writeUsers(DEMO_ACCOUNTS.map(buildDemoUser));
  writeOrders('u-13800138000', buildSeedOrders());
  return DEMO_ACCOUNTS.length;
}

/**
 * QA-CR02-01 修复：用户表**非空**时只「补齐缺失的演示账号」，**绝不覆盖已有用户**。
 *
 * 原实现在 `SCHEMA_VERSION` 变化时调用 `writeDemoAccounts()`，而它会 `writeUsers(全量演示账号)`，
 * 于是版本升级（2→3）会把**真实注册用户整表清空**，只留两个演示账号，
 * 且这些用户的 `sxg:cart:*` / `sxg:orders:*` 键变成孤儿数据。
 *
 * @returns {number} 本次新增的演示账号数量
 */
function ensureDemoAccounts() {
  const users = readUsers();
  const knownIds = new Set(users.map((user) => user && user.id));
  const knownPhones = new Set(users.map((user) => user && user.phone));
  const missing = DEMO_ACCOUNTS.filter((demo) => !knownIds.has(demo.id) && !knownPhones.has(demo.phone));
  if (missing.length === 0) return 0;
  writeUsers(users.concat(missing.map(buildDemoUser)));
  // 仅当演示订单的主人是本次才创建时，才补种子订单（不覆盖任何既有订单）
  if (missing.some((demo) => demo.id === 'u-13800138000')) {
    writeOrders('u-13800138000', buildSeedOrders());
  }
  return missing.length;
}

/**
 * 首次运行自动种子化（RUL-08）。幂等：已存在同版本数据时不覆盖用户数据。
 * @param {{ force?: boolean }} [options]
 */
export function bootstrap(options = {}) {
  const meta = local.get(STORAGE_KEYS.meta, null);
  const stored = local.get(STORAGE_KEYS.products, null);
  const storedList = Array.isArray(stored) ? stored : [];
  const storedIds = new Set(storedList.map((product) => (product && product.id) || ''));
  // 目录过期：缺表 / 空表 / 结构非法（有商品但没 id）/ **缺少种子商品**（目录被截断）。
  // ⚠ 这里刻意**不再用「条数不等」或「存在未知 id」当过期条件**：
  //    C 端「发布闲置」会把用户自建商品（p-idle-xxx）写进同一张 sxg:products 表，
  //    按旧口径每次刷新都被判成"目录过期"→ writeCatalog 把用户刚发布的闲置冲掉（实测踩到过）。
  //    "多出商品"是合法状态；只有"种子商品缺失"才需要重建目录。
  const catalogSeedRevision = Number(meta && meta.catalogSeedRevision) || 0;
  const catalogStale =
    !Array.isArray(stored) ||
    storedList.length === 0 ||
    storedList.some((product) => !product || !product.id) ||
    // 旧种子 18 条缺失 → 既有全量重建（自愈）；旧库仅缺 task-81 新增工业品时走非破坏追加，不冲用户数据
    LEGACY_SEED_PRODUCTS.some((product) => !storedIds.has(product.id)) ||
    (catalogSeedRevision >= CATALOG_SEED_REVISION && SEED_PRODUCTS.some((product) => !storedIds.has(product.id)));
  const usersMissing = readUsers().length === 0;
  // QA-04：users 表为空（含被写入非法 JSON 后降级为空）时也必须重建演示账号，使 RUL-08 的承诺可自愈
  const needSeed = options.force === true || !meta || meta.schemaVersion !== SCHEMA_VERSION || catalogStale || usersMissing;
  if (needSeed) {
    writeCatalog();
    // QA-CR02-01：表空 → 全量种子；表非空 → 只补缺失的演示账号，绝不覆盖真实用户
    if (usersMissing) writeDemoAccounts();
    else ensureDemoAccounts();
    local.set(STORAGE_KEYS.meta, { schemaVersion: SCHEMA_VERSION, catalogSeedRevision: CATALOG_SEED_REVISION, seededAt: nowTs(), appVersion: 'v1.0.0' });
    const events = writeSeedEvents(true);
    return { seeded: true, catalog: withProfiles(SEED_PRODUCTS, SEED_CATEGORY_NAMES).length, users: readUsers().length, events };
  }
  const events = writeSeedEvents(false);
  // task-81：旧库非破坏追加工业品分类/商品/批次（幂等；不触碰用户数据）
  const upgrade = upgradeCatalogSeedRevision();
  // CR-04：老安装也要能拿到「生产经理」演示账号（ensureDemoAccounts 只补缺失的，绝不覆盖真实用户）
  ensureDemoAccounts();
  if (!local.get(STORAGE_KEYS.ui, null)) local.set(STORAGE_KEYS.ui, { lastRoute: '#/' });
  return { seeded: false, catalog: 0, users: readUsers().length, events, upgrade };
}

/** 清空演示数据（个人中心「清空演示数据」）。meta 一并清除，下次启动重新种子化 */
export function clearDemoData() {
  const removed = local.clearNamespace() + sessionStore.clearNamespace();
  return ok({ removed });
}

/* ---------------------- 回跳地址（登录后 / 引导完成后回跳） ---------------------- */

/** 记录待回跳地址（白名单校验由 router.sanitizeRedirect 负责，这里只做持久化） */
export function setPendingRedirect(target) {
  const value = typeof target === 'string' ? target.trim() : '';
  if (value) local.set(STORAGE_KEYS.pendingRedirect, value);
  return value;
}

export function getPendingRedirect() {
  const raw = local.get(STORAGE_KEYS.pendingRedirect, '');
  return typeof raw === 'string' ? raw : '';
}

export function clearPendingRedirect() {
  local.remove(STORAGE_KEYS.pendingRedirect);
  return '';
}

/* ============================ 验证码 ============================ */

function scenePhoneRule(scene, phone) {
  const exists = Boolean(findUserByPhone(phone));
  if (scene === CODE_SCENES.register && exists) {
    return fail(ERROR_CODES.PHONE_EXISTS, MESSAGES.phone.exists, { field: 'phone' });
  }
  if (scene !== CODE_SCENES.register && !exists) {
    return fail(ERROR_CODES.PHONE_NOT_REGISTERED, MESSAGES.phone.notRegistered, { field: 'phone' });
  }
  return null;
}

/**
 * 发送验证码（60s 节流 / 5 分钟过期 / 每日 10 次 / 开发模式返回 devCode）
 * @param {{ phone:string, scene:'register'|'login'|'forgot'|'bind' }} params
 */
export async function sendSmsCode(params = {}) {
  await wait();
  const phone = normalizePhone(params.phone);
  const scene = params.scene || CODE_SCENES.login;
  const phoneCheck = validatePhone(phone);
  if (!phoneCheck.ok) return fromValidator(phoneCheck, 'phone');
  const ruleError = scenePhoneRule(scene, phone);
  if (ruleError) return ruleError;

  const key = storageKey.code(scene, phone);
  const stored = local.get(key, null);
  const state = createCodeState({ ...(stored || {}), scene, phone });
  const code = randomCode(CODE_RULES.LENGTH);
  const now = nowTs();
  const step = reduceCode(state, { type: 'SEND', code, now }, now);
  if (!step.result.ok) {
    return fail(step.result.code, step.result.message, {
      field: 'smsCode',
      data: { remainingSeconds: resendRemainingSeconds(state, now) },
    });
  }
  local.set(key, step.state);
  const dev = MOCK_DEV_MODE ? { devCode: code } : {};
  return ok({
    scene,
    phone,
    sentAt: step.state.sentAt,
    expiresAt: step.state.expiresAt,
    resendAfterMs: CODE_RULES.RESEND_MS,
    remainingToday: Math.max(0, CODE_RULES.DAILY_LIMIT - step.state.dailyCount),
    ...dev,
  });
}

/** 校验验证码（供注册 / 登录 / 找回 / 换绑复用），返回 { ok, error, state } */
export function verifySmsCode(phone, scene, code) {
  const normalized = normalizePhone(phone);
  const key = storageKey.code(scene, normalized);
  const stored = local.get(key, null);
  const state = createCodeState({ ...(stored || {}), scene, phone: normalized });
  const formatCheck = validateSmsCode(code);
  if (!formatCheck.ok) return { ok: false, error: fromValidator(formatCheck, 'smsCode'), state };
  const now = nowTs();
  const step = reduceCode(state, { type: 'VERIFY', code: String(code).trim(), now }, now);
  local.set(key, step.state);
  if (!step.result.ok) {
    return { ok: false, error: fail(step.result.code, step.result.message, { field: 'smsCode' }), state: step.state };
  }
  return { ok: true, error: null, state: step.state };
}

/** 查询验证码状态（页面刷新后恢复倒计时 / 失效提示） */
export async function getSmsCodeState(params = {}) {
  await wait(60, 140);
  const phone = normalizePhone(params.phone);
  const scene = params.scene || CODE_SCENES.login;
  const stored = local.get(storageKey.code(scene, phone), null);
  if (!stored) return ok({ exists: false, status: 'idle', remainingSeconds: 0 });
  const state = createCodeState({ ...stored, scene, phone });
  const remaining = resendRemainingSeconds(state, nowTs());
  const expired = state.status === CODE_STATUS.active && nowTs() > state.expiresAt;
  const status = expired ? 'expired' : state.status;
  return ok({
    exists: true,
    status,
    sentAt: state.sentAt,
    expiresAt: state.expiresAt,
    attempts: state.attempts,
    remainingSeconds: remaining,
    devCode: MOCK_DEV_MODE && status === 'active' ? state.code : undefined,
  });
}

/* ============================ 账号 ============================ */

export async function register(params = {}) {
  await wait();
  const phone = normalizePhone(params.phone);
  const phoneCheck = validatePhone(phone);
  if (!phoneCheck.ok) return fromValidator(phoneCheck, 'phone');
  if (findUserByPhone(phone)) {
    return fail(ERROR_CODES.PHONE_EXISTS, MESSAGES.phone.exists, { field: 'phone' });
  }
  const termsCheck = validateAgreeTerms(params.agreeTerms === true);
  if (!termsCheck.ok) return fromValidator(termsCheck, 'agreeTerms');
  const codeResult = verifySmsCode(phone, CODE_SCENES.register, params.code);
  if (!codeResult.ok) return codeResult.error;

  const step = reduceUser(null, { type: 'REGISTER', phone, id: 'u-' + phone, now: nowTs() });
  persistUser(step.user);
  const session = writeSessionRecord(buildSession(step.user, false));
  return ok({ user: toPublicUser(step.user), session, needOnboarding: true, effects: step.effects });
}

export async function loginByCode(params = {}) {
  await wait();
  const phone = normalizePhone(params.phone);
  const phoneCheck = validatePhone(phone);
  if (!phoneCheck.ok) return fromValidator(phoneCheck, 'phone');
  const user = findUserByPhone(phone);
  if (!user) return fail(ERROR_CODES.PHONE_NOT_REGISTERED, MESSAGES.phone.notRegistered, { field: 'phone' });
  const codeResult = verifySmsCode(phone, CODE_SCENES.login, params.code);
  if (!codeResult.ok) return codeResult.error;

  const step = reduceUser(user, { type: 'LOGIN_BY_CODE', now: nowTs(), remember: params.remember !== false });
  persistUser(step.user);
  const session = writeSessionRecord(buildSession(step.user, params.remember !== false));
  return ok({
    user: toPublicUser(step.user),
    session,
    needOnboarding: !isProfileCompleted(step.user),
    effects: step.effects,
  });
}

export async function loginByPassword(params = {}) {
  await wait();
  const phone = normalizePhone(params.phone);
  const phoneCheck = validatePhone(phone);
  if (!phoneCheck.ok) return fromValidator(phoneCheck, 'phone');
  const user = findUserByPhone(phone);
  if (!user) return fail(ERROR_CODES.PHONE_NOT_REGISTERED, MESSAGES.phone.notRegistered, { field: 'phone' });

  const now = nowTs();
  if (user.lockedUntil && user.lockedUntil > now) {
    return fail(ERROR_CODES.ACCOUNT_LOCKED, MESSAGES.password.locked, {
      field: 'password',
      data: { lockedUntil: user.lockedUntil, remainingSeconds: Math.ceil((user.lockedUntil - now) / 1000) },
    });
  }
  const passwordCheck = validateOldPassword(params.password);
  if (!passwordCheck.ok) return fromValidator(passwordCheck, 'password');

  const storedHash = user.passwordHash;
  if (!storedHash || !verifyPassword(params.password, storedHash)) {
    const failed = reduceUser(user, { type: 'PASSWORD_FAILED', now });
    persistUser(failed.user);
    if (failed.result.code === 'ACCOUNT_LOCKED') {
      return fail(ERROR_CODES.ACCOUNT_LOCKED, failed.result.message, {
        field: 'password',
        data: { lockedUntil: failed.user.lockedUntil },
      });
    }
    return fail(ERROR_CODES.PASSWORD_WRONG, failed.result.message, {
      field: 'password',
      data: { remainingAttempts: LOCK_RULES.MAX_FAILS - failed.user.passwordFailCount },
    });
  }

  const step = reduceUser(user, { type: 'LOGIN_BY_PASSWORD', now, remember: params.remember !== false });
  persistUser(step.user);
  const session = writeSessionRecord(buildSession(step.user, params.remember !== false));
  return ok({
    user: toPublicUser(step.user),
    session,
    needOnboarding: !isProfileCompleted(step.user),
    effects: step.effects,
  });
}

export async function logout() {
  await wait(80, 200);
  clearSessionRecord();
  return ok({ loggedOut: true });
}

export async function getSession() {
  await wait(40, 120);
  const session = readValidSession();
  if (!session || !session.record) return ok({ session: null, user: null, expired: false });
  if (session.expired) return ok({ session: null, user: null, expired: true });
  const user = findUserById(session.record.userId);
  if (!user) {
    clearSessionRecord();
    return ok({ session: null, user: null, expired: false });
  }
  return ok({ session: session.record, user: toPublicUser(user), expired: false });
}

/** 恢复会话（应用启动时调用） */
export const restoreSession = getSession;

export async function getProfile() {
  await wait(80, 200);
  const guard = requireUser();
  if (guard.error) return guard.error;
  return ok({ user: toPublicUser(guard.user) });
}

export function checkNicknameAvailable(nickname) {
  const target = String(nickname || '').trim().toLowerCase();
  const me = currentUser();
  const taken = readUsers().some(
    (user) => user.nickname && user.nickname.toLowerCase() === target && (!me || user.id !== me.id),
  );
  return !taken;
}

export function checkEmailAvailable(email) {
  const target = String(email || '').trim().toLowerCase();
  const me = currentUser();
  const taken = readUsers().some(
    (user) => user.email && user.email.toLowerCase() === target && (!me || user.id !== me.id),
  );
  return !taken;
}

/**
 * 更新资料（引导页 / 账号安全共用）
 * patch 支持：nickname、password（明文，接口内哈希）、email、passwordHint、remindType 等
 */
export async function updateProfile(patch = {}) {
  await wait();
  const guard = requireUser();
  if (guard.error) return guard.error;
  const user = guard.user;
  const changes = {};

  if (Object.prototype.hasOwnProperty.call(patch, 'nickname')) {
    const nicknameCheck = validateNickname(patch.nickname);
    if (!nicknameCheck.ok) return fromValidator(nicknameCheck, 'nickname');
    if (!checkNicknameAvailable(patch.nickname)) {
      return fail(ERROR_CODES.NICKNAME_TAKEN, MESSAGES.nickname.taken, { field: 'nickname' });
    }
    changes.nickname = String(patch.nickname).trim();
  }

  if (Object.prototype.hasOwnProperty.call(patch, 'password') && patch.password) {
    const passwordCheck = validatePassword(patch.password);
    if (!passwordCheck.ok) return fromValidator(passwordCheck, 'password');
    if (Object.prototype.hasOwnProperty.call(patch, 'confirmPassword')) {
      const confirmCheck = validateConfirmPassword(patch.password, patch.confirmPassword);
      if (!confirmCheck.ok) return fromValidator(confirmCheck, 'confirmPassword');
    }
    if (user.passwordHash && verifyPassword(patch.password, user.passwordHash)) {
      return fail(ERROR_CODES.PASSWORD_SAME_AS_OLD, MESSAGES.password.sameAsOld, { field: 'password' });
    }
    changes.passwordHash = hashPassword(patch.password);
  }

  if (Object.prototype.hasOwnProperty.call(patch, 'email')) {
    const emailValue = String(patch.email || '').trim();
    if (emailValue) {
      const emailCheck = validateEmail(emailValue, { required: true });
      if (!emailCheck.ok) return fromValidator(emailCheck, 'email');
      if (!checkEmailAvailable(emailValue)) {
        return fail(ERROR_CODES.EMAIL_TAKEN, MESSAGES.email.taken, { field: 'email' });
      }
      changes.email = emailValue;
    } else {
      changes.email = '';
    }
  }

  if (Object.prototype.hasOwnProperty.call(patch, 'passwordHint')) {
    const hint = patch.passwordHint;
    if (!hint || !hint.type) {
      changes.passwordHint = null;
    } else {
      const remindCheck = validatePasswordReminder(hint);
      if (!remindCheck.ok) return fromValidator(remindCheck, 'passwordHint');
      changes.passwordHint =
        hint.type === 'text'
          ? { type: 'text', text: String(hint.hintText || hint.text || '').trim(), question: '', answer: '' }
          : {
              type: 'question',
              text: '',
              question: String(hint.question || '').trim(),
              answer: String(hint.answer || '').trim().toLowerCase(),
            };
    }
  }

  const step = reduceUser(user, { type: 'UPDATE_PROFILE', patch: changes, now: nowTs() });
  persistUser(step.user);
  return ok({ user: toPublicUser(step.user), effects: step.effects });
}

/** 完成引导（写入 profileCompleted 并解除守卫） */
export async function completeOnboarding() {
  await wait(120, 260);
  const guard = requireUser();
  if (guard.error) return guard.error;
  if (!isProfileCompleted(guard.user)) {
    return fail(ERROR_CODES.NICKNAME_REQUIRED, MESSAGES.nickname.required, { field: 'nickname' });
  }
  const step = reduceUser(guard.user, { type: 'COMPLETE_ONBOARDING', now: nowTs() });
  persistUser(step.user);
  return ok({ user: toPublicUser(step.user), effects: step.effects });
}

export async function changePassword(params = {}) {
  await wait();
  const guard = requireUser();
  if (guard.error) return guard.error;
  const user = guard.user;
  const oldCheck = validateOldPassword(params.oldPassword);
  if (!oldCheck.ok) return fromValidator(oldCheck, 'oldPassword');
  if (user.passwordHash && !verifyPassword(params.oldPassword, user.passwordHash)) {
    return fail(ERROR_CODES.OLD_PASSWORD_WRONG, MESSAGES.oldPassword.wrong, { field: 'oldPassword' });
  }
  const newCheck = validatePassword(params.newPassword);
  if (!newCheck.ok) return fromValidator(newCheck, 'newPassword');
  const confirmCheck = validateConfirmPassword(params.newPassword, params.confirmPassword);
  if (!confirmCheck.ok) return fromValidator(confirmCheck, 'confirmPassword');
  if (user.passwordHash && verifyPassword(params.newPassword, user.passwordHash)) {
    return fail(ERROR_CODES.PASSWORD_SAME_AS_OLD, MESSAGES.password.sameAsOld, { field: 'newPassword' });
  }
  const step = reduceUser(user, { type: 'UPDATE_PROFILE', patch: { passwordHash: hashPassword(params.newPassword) }, now: nowTs() });
  persistUser(step.user);
  return ok({ user: toPublicUser(step.user) });
}

/** 换绑邮箱（需短信验证码，scene='bind'） */
export async function bindEmail(params = {}) {
  await wait();
  const guard = requireUser();
  if (guard.error) return guard.error;
  const emailCheck = validateEmail(params.email, { required: true });
  if (!emailCheck.ok) return fromValidator(emailCheck, 'email');
  if (!checkEmailAvailable(params.email)) {
    return fail(ERROR_CODES.EMAIL_TAKEN, MESSAGES.email.taken, { field: 'email' });
  }
  const codeResult = verifySmsCode(guard.user.phone, CODE_SCENES.bind, params.code);
  if (!codeResult.ok) return codeResult.error;
  const step = reduceUser(guard.user, {
    type: 'UPDATE_PROFILE',
    patch: { email: String(params.email).trim() },
    now: nowTs(),
  });
  persistUser(step.user);
  return ok({ user: toPublicUser(step.user) });
}

/** 设置 / 修改密码提醒 */
export async function setPasswordReminder(params = {}) {
  await wait();
  const guard = requireUser();
  if (guard.error) return guard.error;
  const remindCheck = validatePasswordReminder(params);
  if (!remindCheck.ok) return fromValidator(remindCheck, 'passwordHint');
  const hint =
    params.type === 'text'
      ? { type: 'text', text: String(params.hintText).trim(), question: '', answer: '' }
      : { type: 'question', text: '', question: String(params.question).trim(), answer: String(params.answer).trim().toLowerCase() };
  const step = reduceUser(guard.user, { type: 'UPDATE_PROFILE', patch: { passwordHint: hint }, now: nowTs() });
  persistUser(step.user);
  return ok({ user: toPublicUser(step.user) });
}

/**
 * 找回密码：手机号 → 验证码 → 新密码，成功后返回该账号的密码提醒（01 §3.3）
 */
export async function resetPassword(params = {}) {
  await wait();
  const phone = normalizePhone(params.phone);
  const phoneCheck = validatePhone(phone);
  if (!phoneCheck.ok) return fromValidator(phoneCheck, 'phone');
  const user = findUserByPhone(phone);
  if (!user) return fail(ERROR_CODES.PHONE_NOT_REGISTERED, MESSAGES.phone.notRegistered, { field: 'phone' });
  const codeResult = verifySmsCode(phone, CODE_SCENES.forgot, params.code);
  if (!codeResult.ok) return codeResult.error;
  const passwordCheck = validatePassword(params.newPassword);
  if (!passwordCheck.ok) return fromValidator(passwordCheck, 'newPassword');
  if (Object.prototype.hasOwnProperty.call(params, 'confirmPassword')) {
    const confirmCheck = validateConfirmPassword(params.newPassword, params.confirmPassword);
    if (!confirmCheck.ok) return fromValidator(confirmCheck, 'confirmPassword');
  }
  if (user.passwordHash && verifyPassword(params.newPassword, user.passwordHash)) {
    return fail(ERROR_CODES.PASSWORD_SAME_AS_OLD, MESSAGES.password.sameAsOld, { field: 'newPassword' });
  }
  const step = reduceUser(user, { type: 'RESET_PASSWORD', passwordHash: hashPassword(params.newPassword), now: nowTs() });
  persistUser(step.user);
  writeUsers(readUsers().map((item) => (item.id === step.user.id ? { ...item, passwordFailCount: 0, lockedUntil: 0 } : item)));
  return ok({ passwordHint: toPublicUser(step.user).passwordHint, user: toPublicUser(step.user) });
}

export async function deleteAccount(params = {}) {
  await wait();
  const guard = requireUser();
  if (guard.error) return guard.error;
  const wordCheck = validateDeleteConfirmWord(params.confirmWord);
  if (!wordCheck.ok) return fromValidator(wordCheck, 'deleteConfirmWord');
  if (params.acknowledged !== true) {
    return fail(ERROR_CODES.CONFIRM_WORD_REQUIRED, MESSAGES.deleteAccount.wordRequired, { field: 'ack' });
  }
  const step = reduceUser(guard.user, { type: 'DELETE_ACCOUNT', now: nowTs() });
  removeUser(guard.user.id);
  local.remove(storageKey.cart(guard.user.id));
  local.remove(storageKey.orders(guard.user.id));
  local.remove(storageKey.lock(guard.user.phone));
  // QA-01：注销必须连同该账号的收货信息一并清除
  local.remove(storageKey.receiver(guard.user.id));
  // QA-06：清除该手机号在四个场景下的验证码状态键（原实现残留明文验证码）
  for (const scene of Object.values(CODE_SCENES)) {
    local.remove(storageKey.code(scene, guard.user.phone));
  }
  clearSessionRecord();
  return ok({ removed: true, effects: step.effects });
}

/* ============================ 商品 / 促销 ============================ */

export async function getCategories() {
  await wait(120, 300);
  const list = local.get(STORAGE_KEYS.categories, SEED_CATEGORIES) || SEED_CATEGORIES;
  return ok(list.slice().sort((a, b) => a.order - b.order));
}

/* ---- CR-02 §5.2.1：评价派生（不落库、确定性伪随机，禁用 Math.random） ---- */

/** 评价昵称池（**全部脱敏**，不出现完整手机号 / 邮箱） */
const REVIEW_NICKNAMES = ['周末买手***', '囤货达人***', '匿名用户***', '爱囤水果的***', '居家小能手***', '通勤一族***'];
const REVIEW_AVATAR_TEXTS = ['周', '囤', '匿', '爱', '居', '通'];
/** 评价正文池（12–40 字中文，禁止英文占位） */
const REVIEW_CONTENTS = [
  '周末下单周日就送到了，包装完整，日期也很新鲜。',
  '用了一周来追评，质量比预期好，会考虑回购。',
  '价格比楼下超市便宜不少，囤货很划算。',
  '客服回复很快，发货也及时，整体体验不错。',
  '和描述基本一致，细节做工到位，家里人满意。',
  '第二次买了，稳定发挥，这次赶上特惠更便宜。',
  '性价比高，日常用完全足够，会推荐给朋友。',
  '物流信息更新及时，配送员态度很好。',
  '分量很足，用了半个月没有出现任何问题。',
  '外观和图片一致，手感不错，先给五星好评。',
];

/** 以商品 id 的字符码和为种子（§5.2.1：确定性伪随机） */
function reviewSeed(productId) {
  const text = String(productId || '');
  let sum = 0;
  for (let index = 0; index < text.length; index += 1) sum += text.charCodeAt(index);
  return sum;
}

/** 时间戳 → yyyy-MM-dd（UTC，保证任何时区下一致） */
function formatDateOnly(ts) {
  const date = new Date(ts);
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return date.getUTCFullYear() + '-' + month + '-' + day;
}

/**
 * 商品评价（CR-02 §5.2.1：每条商品 6 条、确定性、不落库）
 * @param {object} product 商品（需要 id / specs）
 * @returns {Array<{id:string,nickname:string,avatarText:string,stars:number,date:string,specLabel:string,content:string}>}
 */
export function buildReviews(product) {
  const item = product || {};
  const seed = reviewSeed(item.id);
  const specs = Array.isArray(item.specs) && item.specs.length ? item.specs : [{ id: 's-default', label: '标准装' }];
  const base = Date.UTC(2024, 4, 20); // 2024-05-20：与两条示例订单的时间线（2024-05-18 / 05-19）衔接
  const list = [];
  for (let index = 0; index < 6; index += 1) {
    const contentIndex = (seed + index * 7) % REVIEW_CONTENTS.length;
    const nickIndex = (seed + index) % REVIEW_NICKNAMES.length;
    const spec = specs[(seed + index * 3) % specs.length];
    // 星级分布：4 条固定 5 星，后 2 条按种子在 5 / 4 星之间摆动（不出现 3 星以下的演示噪声）
    const stars = index < 4 ? 5 : (seed + index) % 2 === 0 ? 4 : 5;
    list.push({
      id: 'rv-' + String(item.id || 'p') + '-' + (index + 1),
      nickname: REVIEW_NICKNAMES[nickIndex],
      avatarText: REVIEW_AVATAR_TEXTS[nickIndex],
      stars,
      date: formatDateOnly(base - (2 + ((seed + index * 11) % 40)) * 86400000),
      specLabel: spec.label,
      content: REVIEW_CONTENTS[contentIndex],
    });
  }
  return list;
}

/** §5.2 的 skuStock 派生函数（对外签名：skuStock(productId, specId) → number） */
export function skuStock(productId, specId) {
  const product = currentProducts().find((item) => item.id === productId);
  if (!product) return 0;
  return skuStockOf(product, specId);
}

/**
 * 商品列表（CR-02 §5.5：只增字段，不改既有字段与默认行为）
 * 硬约束：**不传 page / pageSize 时必须仍返回全部商品**（18 条），分页只在显式传参时生效。
 * 新增可选参数：brands / price / tags / priceMinCents / priceMaxCents / priceMin / priceMax / page / pageSize
 * 新增返回字段：page / pageSize / pageCount / paginated / facets / applied
 */
/* ============================ CR-05 买家侧：批次可售 ============================ */

/**
 * 读取「可售批次」并重算上架状态（证明过期/售罄即时反映，不依赖落库旧值）。
 * 两个来源合并：
 *   · sxg:factory:batches —— 生产端完工入库的真实批次
 *   · sxg:sale:batches    —— 演示用的种子在售批次（与生产端批次表分域存放，
 *                            避免「批次表为空 / 批次守恒」这类生产端不变量被种子数据污染）
 * __source 记录归属域，扣减时按域写回。
 */
function readSaleBatches(now = Date.now()) {
  const at = now || Date.now();
  const pick = (key, source) => {
    const raw = local.get(key, []);
    return (Array.isArray(raw) ? raw : []).map((batch) => ({ ...withBatchListing(batch, at), __source: source }));
  };
  return pick(STORAGE_KEYS.factoryBatches, 'factory').concat(pick(STORAGE_KEYS.saleBatches, 'sale'));
}

/** 单个规格的可售状态 */
function saleInfoOf(product, specId, batches, now) {
  const item = product || {};
  const specs = Array.isArray(item.specs) && item.specs.length ? item.specs : [{ id: '' }];
  const id = specId === undefined || specId === null ? (specs[0] || {}).id || '' : String(specId);
  return saleStateOf({
    productId: item.id,
    specId: id,
    stock: item.stock,
    batches: batches || readSaleBatches(now),
    now: now || Date.now(),
  });
}

/**
 * 给商品补「可售」视图：`stockAvailable`（该商品可买总量）+ `sale`（主状态 + 逐规格明细 + 证明摘要）
 * 口径：有批次记录 → 取批次剩余可售量；**一条批次都没有 → 退回 product.stock（老数据兜底）**。
 */
function withSale(product, batches, now) {
  const item = product || {};
  const specs = Array.isArray(item.specs) && item.specs.length ? item.specs : [{ id: '', label: item.specLabel || '' }];
  const list = batches || readSaleBatches(now);
  const at = now || Date.now();
  const hasAnyBatch = list.some((batch) => batch && batch.productId === item.id);
  const perSpec = specs.map((spec) => {
    const state = saleInfoOf({ ...item, specs }, spec.id || '', list, at);
    const batch = state.batch || null;
    const cert = batchCertSummary(batch);
    return {
      specId: spec.id || '',
      specLabel: spec.label || '',
      mode: state.mode,
      remaining: state.remaining,
      batchId: batch ? batch.batchId : '',
      lotNo: batch ? String(batch.lotNo || '') : '',
      // PERSPEC-QTY-01：saleStateOf 现在会透传真实值；售罄时也要给出「本期应售 / 已售」供将来 UI 用
      sellableQty: Math.max(0, Math.trunc(Number(state.sellableQty) || 0)),
      soldQty: Math.max(0, Math.trunc(Number(state.soldQty) || 0)),
      completedAt: batch ? Number(batch.completedAt || batch.createdAt) || 0 : 0,
      // 商品生产成本：批次级优先（企业上传该批次规格时同时上传），无则退回商品级，两者都无 → null
      costCents: costCentsOf(batch, item),
      cert,
    };
  });
  const primary = perSpec[0] || { mode: SALE_MODE.legacy, remaining: 0 };
  const stockAvailable = hasAnyBatch
    ? perSpec.reduce((sum, entry) => sum + (Number(entry.remaining) || 0), 0)
    : Math.max(0, Math.trunc(Number(item.stock) || 0));
  return {
    ...item,
    stockAvailable,
    sale: {
      mode: primary.mode,
      remaining: stockAvailable,
      hasBatches: hasAnyBatch,
      perSpec,
      batchId: primary.batchId || '',
      lotNo: primary.lotNo || '',
      costCents: Number.isFinite(Number(primary.costCents)) ? Number(primary.costCents) : null,
      cert: primary.cert || null,
    },
  };
}

/**
 * 生产成本取值口径（唯一实现）
 *   1) 批次上有正整数分 → 用它（企业上传该批次规格时同时上传的成本）
 *   2) 否则退回商品级 `costCents`
 *   3) 都没有 → null（页面据此**不展示**，不显示"未提供"）
 */
export function costCentsOf(batch, product) {
  const fromBatch = Number(batch && batch.costCents);
  if (Number.isFinite(fromBatch) && fromBatch > 0) return Math.round(fromBatch);
  const fromProduct = Number(product && product.costCents);
  if (Number.isFinite(fromProduct) && fromProduct > 0) return Math.round(fromProduct);
  return null;
}

/** 列表批量补可售视图（批次只读一次） */
function withSaleList(products, now = Date.now()) {
  const batches = readSaleBatches(now);
  return (products || []).map((product) => withSale(product, batches, now));
}

/** 扣减批次销量（FIFO 分配结果写回 sxg:factory:batches；售满自动 sold-out） */
function applyBatchAllocations(allocations, now = Date.now()) {
  if (!Array.isArray(allocations) || !allocations.length) return;
  const writeBack = (key, source) => {
    const raw = local.get(key, []);
    const list = Array.isArray(raw) ? raw : [];
    const next = list.map((batch) => {
      if (!batch || !byBatch.has(batch.batchId)) return batch;
      const soldQty = Math.max(0, Math.trunc(Number(batch.soldQty) || 0)) + byBatch.get(batch.batchId);
      return withBatchListing({ ...batch, soldQty, updatedAt: now }, now);
    });
    local.set(key, next);
  };
  const byBatch = new Map();
  for (const entry of allocations) {
    for (const item of entry.allocations || []) {
      byBatch.set(item.batchId, (byBatch.get(item.batchId) || 0) + (Number(item.qty) || 0));
    }
  }
  writeBack(STORAGE_KEYS.factoryBatches, 'factory');
  writeBack(STORAGE_KEYS.saleBatches, 'sale');
}

export async function getProducts(params = {}) {
  await wait();
  const all = currentProducts();
  const { categoryId = '', q = '', sort = 'default' } = params;
  let list = all.slice();
  if (categoryId) list = list.filter((item) => item.categoryId === categoryId);
  const keyword = String(q || '').trim().toLowerCase();
  if (keyword) {
    list = list.filter(
      (item) =>
        item.title.toLowerCase().includes(keyword) ||
        item.subtitle.toLowerCase().includes(keyword) ||
        item.tags.some((tag) => tag.toLowerCase().includes(keyword)),
    );
  }
  // CR-02：筛选（不传任何筛选参数时 filterProducts 直接返回原数组副本，行为与旧版完全一致）
  // CR-05：额外支持 params 维度的筛选（`pf_<key>=v1,v2` → params: {key:[...]}）
  const applied = normalizeFilterValue({
    brands: params.brands,
    price: params.price,
    tags: params.tags,
    minCents: params.priceMinCents,
    maxCents: params.priceMaxCents,
    min: params.priceMin,
    max: params.priceMax,
    params: params.params,
    // 国标筛选（多选 OR）：基础号前缀匹配，选 `GB 2762` 可命中 `GB 2762-2022`
    standards: params.standards,
  });
  const facets = computeFacets(list, applied);
  const filtered = filterProducts(list, applied);
  const sorted = sortProductsBy(filtered, sort);
  const wantsPaging = (params.page !== undefined && params.page !== null) || (params.pageSize !== undefined && params.pageSize !== null);
  const paging = resolvePaging(sorted.length, params.page, params.pageSize);
  // CR-05：给列表项补「可售」视图（批次剩余可售量；无批次记录时退回库存）
  const pageList = withSaleList(wantsPaging ? sorted.slice(paging.start, paging.end) : sorted);
  return ok({
    list: pageList,
    total: sorted.length,
    categoryId,
    q: keyword,
    sort,
    page: wantsPaging ? paging.page : 1,
    pageSize: wantsPaging ? paging.pageSize : sorted.length,
    pageCount: wantsPaging ? paging.pageCount : 1,
    paginated: wantsPaging,
    facets,
    applied,
  });
}

/** 详情页一次性取全（§5.5：只追加字段，不改签名） */
function buildProductDetail(product, related, now) {
  const reviews = buildReviews(product);
  // CR-05：可售视图（批次剩余可售量 / 无批次的库存兜底）挂在 product 上，
  // 不新增顶层键 —— validate 的 CR-02-38 断言了 getProduct 的顶层键集合。
  const decorated = withSale(product, undefined, now);
  return {
    product: decorated,
    related: withSaleList(related, now),
    deliveryText: deliveryPromiseText(now),
    reviews,
    params: Array.isArray(product.params) && product.params.length ? product.params : buildProductParams(product, ''),
    skuGroups: Array.isArray(product.skuGroups) && product.skuGroups.length ? product.skuGroups : skuGroupsOf(product),
    services: PRODUCT_SERVICES.map((service) => ({ ...service })),
    distribution: buildDistribution(reviews, product.reviewCount),
  };
}

export async function getProduct(productId) {
  await wait(160, 380);
  const all = currentProducts();
  const product = all.find((item) => item.id === productId);
  if (!product) return fail(ERROR_CODES.PRODUCT_NOT_FOUND, MESSAGES.product.notFound);
  const related = all.filter((item) => item.categoryId === product.categoryId && item.id !== product.id).slice(0, 4);
  return ok(buildProductDetail(product, related, nowTs()));
}

/** §5.5 的等价别名：与 getProduct 返回同构（推荐直接用 getProduct 的追加字段） */
export async function getProductDetail(productId) {
  return getProduct(productId);
}

/** 促销按「当前周」动态计算区间（01 §6.3） */
export function getDeals(now = nowTs()) {
  const sat = thisSaturday(now);
  const sun = thisSunday(now);
  const defs = local.get(STORAGE_KEYS.deals, SEED_DEALS) || SEED_DEALS;
  return defs.map((deal) => {
    const startAt = deal.themeDay === 'sat' ? sat : sun;
    const endAt = startAt + 24 * 3600 * 1000 - 1;
    const enriched = { ...deal, startAt, endAt, countdownTarget: endAt };
    return { ...enriched, phase: dealPhase(enriched, now) };
  });
}

export async function getHomeData() {
  await wait();
  const now = nowTs();
  // D3：需求驱动商品在合规审核通过（status='listed'）前不进首页推荐 / 促销位
  const products = (local.get(STORAGE_KEYS.products, SEED_PRODUCTS) || SEED_PRODUCTS).filter(isDemandProductListed);
  const categories = local.get(STORAGE_KEYS.categories, SEED_CATEGORIES) || SEED_CATEGORIES;
  const deals = getDeals(now);
  // 非促销日展示下一场促销的商品（01 §6.3）
  const activeDeal = deals.find((deal) => deal.phase === 'active') || deals.find((deal) => deal.phase === 'upcoming') || deals[0];
  const dealProducts = (activeDeal ? activeDeal.productIds : [])
    .map((id) => products.find((item) => item.id === id))
    .filter(Boolean);
  const recommend = products.slice().sort((a, b) => b.sales - a.sales);
  return ok({
    categories,
    deals,
    activeDeal,
    dealProducts,
    recommend,
    deliveryText: deliveryPromiseText(now),
    weekendActive: activeDeal ? activeDeal.phase === 'active' : false,
  });
}

/* ============================ 购物车 ============================ */

export async function getCart() {
  await wait(140, 320);
  const guard = requireUser();
  if (guard.error) return guard.error;
  const lines = readCart(guard.user.id);
  return ok({ lines, totals: calcCartTotals(lines) });
}

export async function addToCart(params = {}) {
  await wait();
  const guard = requireUser();
  if (guard.error) return guard.error;
  const product = findProduct(params.productId);
  if (!product) return fail(ERROR_CODES.PRODUCT_NOT_FOUND, MESSAGES.product.notFound);
  // D3：需求驱动商品在平台合规审核通过前**不可售**（即便拿到了商品 id 也不能加购）
  if (!isDemandProductListed(product)) {
    return fail(ERROR_CODES.STATE_CONFLICT, '该商品待平台合规审核，暂不可购买', { productId: product.id, status: product.status || '' });
  }
  const spec = product.specs.find((item) => item.id === params.specId) || product.specs[0];
  // CR-05：上限取「该规格当前可买量」（有批次 → 批次剩余；无批次 → 库存）
  const state = saleInfoOf(product, spec.id);
  if (state.mode === SALE_MODE.soldOut) {
    return fail(ERROR_CODES.QTY_STOCK, '本批次已售罄，可先预定下一次到货', { available: 0 });
  }
  const available = state.mode === SALE_MODE.batch ? state.remaining : Math.max(0, Number(product.stock) || 0);
  const qtyCheck = validateQuantity(params.qty === undefined ? 1 : params.qty, { stock: available });
  if (!qtyCheck.ok) return fromValidator(qtyCheck, 'quantity');

  const lines = readCart(guard.user.id);
  const lineId = guard.user.id + ':' + product.id + ':' + spec.id;
  const index = lines.findIndex((line) => line.lineId === lineId);
  const qty = Number(params.qty === undefined ? 1 : params.qty);
  if (index >= 0) {
    const nextQty = Math.min(LIMITS.QTY_MAX, lines[index].qty + qty, available);
    lines[index] = { ...lines[index], qty: nextQty, selected: true, priceCents: product.priceCents + (spec.priceDeltaCents || 0) };
  } else {
    lines.unshift(buildCartLine(guard.user.id, product, spec, Math.min(qty, available)));
  }
  writeCart(guard.user.id, lines);
  return ok({ lines, totals: calcCartTotals(lines), added: { productId: product.id, specId: spec.id, qty } });
}

export async function updateCartLine(params = {}) {
  await wait(120, 300);
  const guard = requireUser();
  if (guard.error) return guard.error;
  const lines = readCart(guard.user.id);
  const index = lines.findIndex((line) => line.lineId === params.lineId);
  if (index < 0) return fail(ERROR_CODES.CART_EMPTY, MESSAGES.cart.emptyTitle);
  const line = { ...lines[index] };
  if (Object.prototype.hasOwnProperty.call(params, 'qty')) {
    const product = findProduct(line.productId);
    // CR-05：改数量同样以「该规格可买量」为上限（有批次走批次，无批次走库存）
    let available = product ? Math.max(0, Number(product.stock) || 0) : LIMITS.QTY_MAX;
    if (product) {
      const state = saleInfoOf(product, line.specId);
      if (state.mode === SALE_MODE.batch) available = state.remaining;
      else if (state.mode === SALE_MODE.soldOut) available = 0;
    }
    const qtyCheck = validateQuantity(params.qty, { stock: available });
    if (!qtyCheck.ok) return fromValidator(qtyCheck, 'quantity');
    line.qty = Number(params.qty);
  }
  if (Object.prototype.hasOwnProperty.call(params, 'selected')) line.selected = params.selected === true;
  lines[index] = line;
  writeCart(guard.user.id, lines);
  return ok({ lines, totals: calcCartTotals(lines) });
}

export async function setAllCartSelected(selected) {
  await wait(100, 240);
  const guard = requireUser();
  if (guard.error) return guard.error;
  const lines = readCart(guard.user.id).map((line) => ({ ...line, selected: selected === true }));
  writeCart(guard.user.id, lines);
  return ok({ lines, totals: calcCartTotals(lines) });
}

export async function removeCartLine(lineId) {
  await wait(120, 300);
  const guard = requireUser();
  if (guard.error) return guard.error;
  const lines = readCart(guard.user.id).filter((line) => line.lineId !== lineId);
  writeCart(guard.user.id, lines);
  return ok({ lines, totals: calcCartTotals(lines) });
}

export async function clearCart() {
  await wait(100, 240);
  const guard = requireUser();
  if (guard.error) return guard.error;
  writeCart(guard.user.id, []);
  return ok({ lines: [], totals: calcCartTotals([]) });
}

/* ============================ 收货信息 / 订单 ============================ */

/**
 * CR-05 第二步：提交预定（本轮**不做履约**，第三步做 FIFO 履约）
 * 结构照 docs/15 §3.3：{ id, productId, specId, qty, planId, createdAt, status,
 *                        fulfilledOrderId, fulfilledBatchId }
 * - 有在售批次也可以预定（排队下一批），但主按钮只在无在售批次时才出现
 * - planId 可选：必须属于当前账号的定期购计划，否则 PLAN_NOT_FOUND
 * - 按上架时价成交（不锁价）→ 只在展示快照里记录下单时价格，不参与结算
 */
export async function createPreorder(params = {}) {
  await wait();
  const guard = requireUser();
  if (guard.error) return guard.error;
  // ownerUserId：与 createOrderFromPlan 同一口径 —— 显式指定即按字面采用（只做存在性校验），
  // 供「生产端推进全部账号」在不切换登录态的前提下给任务所属账号下预定。
  const requestedOwner = params.ownerUserId ? String(params.ownerUserId) : "";
  let owner = guard.user;
  if (requestedOwner) {
    const found = findUserById(requestedOwner);
    if (!found) return fail(ERROR_CODES.NOT_FOUND, "预定账号不存在：" + requestedOwner);
    owner = found;
  }
  const product = findProduct(params.productId);
  if (!product) return fail(ERROR_CODES.PRODUCT_NOT_FOUND, MESSAGES.product.notFound);
  // D3：合规审核未通过的需求商品也不能走「售罄转预定」旁路
  if (!isDemandProductListed(product)) {
    return fail(ERROR_CODES.STATE_CONFLICT, '该商品待平台合规审核，暂不可预定', { productId: product.id, status: product.status || '' });
  }
  const specs = Array.isArray(product.specs) ? product.specs : [];
  const spec = specs.find((item) => item.id === params.specId) || specs[0];
  if (!spec) return fail(ERROR_CODES.PRODUCT_NOT_FOUND, MESSAGES.product.notFound);

  const qtyCheck = validateQuantity(params.qty === undefined ? 1 : params.qty, { stock: PREORDER_LIMITS.MAX_QTY });
  if (!qtyCheck.ok) return fromValidator(qtyCheck, 'quantity');
  const qty = Number(params.qty === undefined ? 1 : params.qty);

  let planId = params.planId ? String(params.planId) : '';
  if (planId) {
    const plans = local.get(storageKey.plans(owner.id), []);
    const found = (Array.isArray(plans) ? plans : []).find((plan) => plan && plan.id === planId);
    if (!found) return fail(ERROR_CODES.NOT_FOUND, '定期购计划不存在：' + planId, { field: 'planId' });
  }

  const list = local.get(storageKey.preorders(owner.id), []);
  const preorders = Array.isArray(list) ? list : [];
  if (preorders.filter((item) => item.status === PREORDER_STATUS.queued).length >= PREORDER_LIMITS.MAX_PER_USER) {
    return fail(ERROR_CODES.QTY_LIMIT, '排队中的预订单过多（上限 ' + PREORDER_LIMITS.MAX_PER_USER + ' 张），请先等到货或取消部分预定');
  }
  const now = nowTs();
  const preorder = {
    id: 'PO' + String(now).slice(-10) + String(preorders.length + 1).padStart(3, '0'),
    productId: product.id,
    specId: spec.id || '',
    qty,
    planId: planId || null,
    createdAt: now,
    status: PREORDER_STATUS.queued,
    fulfilledOrderId: null,
    fulfilledBatchId: null,
    // 展示快照（不锁价，仅用于列表渲染）
    productSnapshot: {
      title: product.title,
      emoji: product.emoji || '🛍️',
      specLabel: spec.label || '',
      unitPriceCents: product.priceCents + (Number(spec.priceDeltaCents) || 0),
    },
  };
  local.set(storageKey.preorders(owner.id), [preorder, ...preorders]);
  // P0：旁路记录预定量（修「售罄期需求被低估」）
  demandApi.recordPreorderDemand(product.id, qty, now);
  return ok({ preorder, count: preorders.length + 1 });
}

/** 我的预订单（倒序） */
export async function getPreorders() {
  await wait(120, 260);
  const guard = requireUser();
  if (guard.error) return guard.error;
  const list = local.get(storageKey.preorders(guard.user.id), []);
  const preorders = Array.isArray(list) ? list : [];
  const queued = preorders.filter((item) => item.status === PREORDER_STATUS.queued);
  return ok({
    list: preorders,
    queued: queued.length,
    totalQty: queued.reduce((sum, item) => sum + (Number(item.qty) || 0), 0),
  });
}

/** 取消预定（释放排队位；已履约的不能取消） */
export async function cancelPreorder(preorderId) {
  await wait(120, 260);
  const guard = requireUser();
  if (guard.error) return guard.error;
  const list = local.get(storageKey.preorders(guard.user.id), []);
  const preorders = Array.isArray(list) ? list : [];
  const index = preorders.findIndex((item) => item && item.id === preorderId);
  if (index < 0) return fail(ERROR_CODES.NOT_FOUND, '预订单不存在');
  if (preorders[index].status !== PREORDER_STATUS.queued) {
    return fail(ERROR_CODES.STATE_CONFLICT, '该预订单已' + (PREORDER_STATUS_LABEL[preorders[index].status] || '结束') + '，无法取消');
  }
  const next = preorders.slice();
  next[index] = { ...next[index], status: PREORDER_STATUS.canceled, canceledAt: nowTs() };
  local.set(storageKey.preorders(guard.user.id), next);
  return ok({ preorder: next[index] });
}

export async function getReceiver() {
  await wait(80, 180);
  const guard = requireUser();
  if (guard.error) return guard.error;
  // QA-01：按当前账号读取，杜绝跨账号读取他人收货信息
  const saved = local.get(storageKey.receiver(guard.user.id), null);
  return ok({ receiver: saved || null });
}

export async function saveReceiver(receiver) {
  const guard = requireUser();
  if (guard.error) return guard.error;
  local.set(storageKey.receiver(guard.user.id), receiver || null);
  return ok({ receiver: receiver || null });
}

export function validateReceiver(receiver = {}) {
  const name = validateReceiverName(receiver.name);
  if (!name.ok) return fromValidator(name, 'receiverName');
  const phone = validateReceiverPhone(receiver.phone);
  if (!phone.ok) return fromValidator(phone, 'receiverPhone');
  const address = validateReceiverAddress(receiver.address);
  if (!address.ok) return fromValidator(address, 'receiverAddress');
  return null;
}

/**
 * CR-05 批次规则的**唯一实现**：校验在售 → FIFO 分配 → 扣减 soldQty（售满自动 sold-out）。
 * 购物车结算（createOrder）与定期购下单（createOrderFromPlan）都必须走这里 ——
 * CR03-BATCH-BYPASS-01 的根因就是后者自己走了一条没有批次规则的旁路。
 * 失败时**零写入**（不扣批次、不写订单）：调用方拿到 error 自行决定后续（定期购会转预定）。
 * @returns {{ok:true, allocations:Array}|{ok:false, error:object}}
 */
function applyBatchRulesForLines(lines, now) {
  const batchesNow = readSaleBatches();
  const allocations = [];
  for (const line of Array.isArray(lines) ? lines : []) {
    const product = findProduct(line && line.productId);
    if (!product) continue;
    const state = saleInfoOf(product, line.specId, batchesNow);
    if (state.mode === SALE_MODE.legacy) continue; // 老数据（无任何批次）：按库存，不扣批次
    if (state.mode === SALE_MODE.soldOut) {
      return {
        ok: false,
        error: fail(ERROR_CODES.QTY_STOCK, '「' + product.title + '」本批次已售罄，请改用预定', {
          productId: product.id,
          specId: line.specId,
          available: 0,
        }),
      };
    }
    const alloc = allocateBatchQty(batchesNow, line.productId, line.specId, line.qty);
    if (!alloc.ok) {
      return {
        ok: false,
        error: fail(ERROR_CODES.QTY_STOCK, '「' + product.title + '」当前仅剩 ' + alloc.available + ' 件可售', {
          productId: product.id,
          specId: line.specId,
          available: alloc.available,
        }),
      };
    }
    allocations.push({ productId: line.productId, specId: line.specId, allocations: alloc.allocations });
    line.batchIds = alloc.allocations.map((entry) => entry.batchId);
  }
  applyBatchAllocations(allocations, now);
  return { ok: true, allocations };
}

export async function createOrder(params = {}) {
  await wait();
  const guard = requireUser();
  if (guard.error) return guard.error;
  const receiver = {
    name: String((params.receiver && params.receiver.name) || '').trim(),
    phone: normalizePhone(params.receiver && params.receiver.phone),
    address: String((params.receiver && params.receiver.address) || '').trim(),
  };
  const receiverError = validateReceiver(receiver);
  if (receiverError) return receiverError;

  const lines = readCart(guard.user.id);
  const totals = calcCartTotals(lines);
  if (!totals.hasSelection) return fail(ERROR_CODES.CART_EMPTY, MESSAGES.cart.emptyTitle);

  const now = nowTs();
  const orders = readOrders(guard.user.id);
  const todayCount = orders.filter((order) => String(order.id).startsWith(buildOrderId(now, 1).slice(0, 10))).length;
  const selectedLines = totals.selectedLines.map((line) => {
    const item = { ...line };
    delete item.selected;
    item.lineTotalCents = calcLineTotalCents(item);
    return item;
  });

  // CR-05：批次规则（校验在售 + FIFO 分配 + 扣减）——与定期购下单共用同一套实现
  const batchResult = applyBatchRulesForLines(selectedLines, now);
  if (!batchResult.ok) return batchResult.error;
  // CR-02 §5.3：订单店铺 / 品牌快照（取首行店铺；多店铺时页面显示「等 n 家店铺」）
  const orderShopIds = Array.from(new Set(selectedLines.map((item) => item.shopId).filter(Boolean)));
  const order = {
    id: buildOrderId(now, todayCount + 1),
    userId: guard.user.id,
    status: ORDER_STATUS.paid,
    statusLabel: ORDER_STATUS_LABEL.paid,
    shopId: orderShopIds[0] || '',
    shopName: (selectedLines.find((item) => item.shopName) || {}).shopName || '',
    shopCount: orderShopIds.length,
    items: selectedLines,
    itemsCount: totals.itemCount,
    totalCents: totals.payableCents,
    discountCents: totals.discountCents,
    deliveryText: deliveryPromiseText(now),
    receiver,
    createdAt: now,
    paidAt: now,
  };
  const remaining = lines.filter((line) => line.selected !== true);
  writeOrders(guard.user.id, [order, ...orders]);
  writeCart(guard.user.id, remaining);
  local.set(storageKey.receiver(guard.user.id), receiver);
  // CR-01 R17：成交事件落库，供「最近高频成交榜」聚合
  appendDealEvents(
    order.items.map((item) => ({
      productId: item.productId,
      qty: item.qty,
      unitPriceCents: item.priceCents,
      orderId: order.id,
    })),
    now,
  );
  // P0：旁路记录需求历史（成交按订单行）+ 结算售罄时长；失败只打日志，不影响下单
  demandApi.recordOrderDemand(order.items, now);
  demandApi.syncStockout({ at: now });
  return ok({ order, lines: remaining, totals: calcCartTotals(remaining) });
}

/**
 * CR-03 定期购：按「定期采购任务」的决策结果生成订单
 * 与 createOrder 的唯一区别：订单行来自任务（不经过购物车），并带 source 溯源字段。
 * 不变量完全一致：requireUser 守卫、收货信息校验、订单号当日序号、店铺快照、成交事件、status = paid。
 *
 * `params.ownerUserId`（可选，DESIGN-GAP-07 修复）：把订单记到**指定账号**名下，
 * 供「生产端推进全部账号」在**不切换登录态**的前提下为别的账号下单。
 * 必须是已存在用户，否则 PRODUCT_NOT_FOUND 之外的 NOT_FOUND；不传时按当前登录账号（既有行为不变）。
 * @param {{ items:Array<{productId:string,specId:string,qty:number,unitPriceCents:number}>,
 *           receiver?:object, source?:{planId:string,planName:string}, at?:number, ownerUserId?:string }} params
 */
export async function createOrderFromPlan(params = {}) {
  const guard = requireUser();
  if (guard.error) return guard.error;
  const rawItems = Array.isArray(params.items) ? params.items : [];
  if (!rawItems.length) return fail(ERROR_CODES.CART_EMPTY, MESSAGES.cart.emptyTitle);

  // 订单归属：显式 ownerUserId **一律按字面采用**（只做存在性校验），否则按当前登录账号。
  // 绝不能"回落成登录账号"：生产端推进全部账号时，正是靠它把订单记到**任务所属账号**名下，
  // 会话全程不变（不切换登录态、不以他人身份登录）。
  const requestedOwner = params.ownerUserId ? String(params.ownerUserId) : '';
  let owner = guard.user;
  if (requestedOwner) {
    const found = findUserById(requestedOwner);
    if (!found) return fail(ERROR_CODES.NOT_FOUND, '下单账号不存在：' + requestedOwner);
    owner = found;
  }

  // 收货信息：入参 → 该账号已保存 → 演示默认（定期采购常在无人值守时执行）
  const saved = local.get(storageKey.receiver(owner.id), null);
  const picked = params.receiver || saved || { ...DEFAULT_RECEIVER, phone: owner.phone || DEFAULT_RECEIVER.phone };
  const receiver = {
    name: String((picked && picked.name) || '').trim(),
    phone: normalizePhone(picked && picked.phone),
    address: String((picked && picked.address) || '').trim(),
  };
  const receiverError = validateReceiver(receiver);
  if (receiverError) return receiverError;

  const now = Number(params.at) || nowTs();
  const items = [];
  for (const raw of rawItems) {
    const product = findProduct(raw && raw.productId);
    if (!product) return fail(ERROR_CODES.PRODUCT_NOT_FOUND, MESSAGES.product.notFound);
    const spec = product.specs.find((item) => item.id === raw.specId) || product.specs[0];
    const qty = Math.min(LIMITS.QTY_MAX, Math.max(1, Math.trunc(Number(raw.qty) || 1)));
    const unitPriceCents = Math.max(
      0,
      Math.round(Number(raw.unitPriceCents)) || product.priceCents + (spec.priceDeltaCents || 0),
    );
    const shop = shopOfCategory(product.categoryId);
    items.push({
      lineId: owner.id + ':' + product.id + ':' + spec.id,
      productId: product.id,
      specId: spec.id,
      title: product.title,
      subtitle: product.subtitle,
      emoji: product.emoji,
      shopId: product.shopId || shop.id,
      shopName: product.shopName || shop.name,
      brand: product.brand || '',
      specLabel: spec.label,
      priceCents: unitPriceCents,
      originPriceCents: product.originPriceCents + (spec.priceDeltaCents || 0),
      qty,
      lineTotalCents: unitPriceCents * qty,
      addedAt: now,
    });
  }

  // 读的是**订单归属账号**的订单（不是会话账号）：替别人跑检查时两者会不同，
  // 读错会把「会话账号的订单」叠进「归属账号」的数组里（DESIGN-GAP-07 修复过程中踩到过）
  const orders = readOrders(owner.id);
  const todayCount = orders.filter((order) => String(order.id).startsWith(buildOrderId(now, 1).slice(0, 10))).length;
  const orderShopIds = Array.from(new Set(items.map((item) => item.shopId).filter(Boolean)));
  const totalCents = items.reduce((sum, item) => sum + item.lineTotalCents, 0);
  const order = {
    id: buildOrderId(now, todayCount + 1),
    // 订单归属：记到 owner 名下（无 ownerUserId 时 owner 就是当前登录账号，既有行为不变）
    userId: owner.id,
    status: ORDER_STATUS.paid,
    statusLabel: ORDER_STATUS_LABEL.paid,
    shopId: orderShopIds[0] || '',
    shopName: (items.find((item) => item.shopName) || {}).shopName || '',
    shopCount: orderShopIds.length,
    items,
    itemsCount: items.reduce((sum, item) => sum + item.qty, 0),
    totalCents,
    discountCents: 0,
    deliveryText: deliveryPromiseText(now),
    receiver,
    createdAt: now,
    paidAt: now,
    // CR-03：定期购溯源（既有 createOrder 不写该字段，对老订单零影响）
    source: {
      type: 'plan',
      planId: String((params.source && params.source.planId) || ''),
      planName: String((params.source && params.source.planName) || ''),
    },
  };
  // CR-03-BATCH-BYPASS-01：与购物车结算走**同一套**批次规则（校验在售 + FIFO + 扣减）。
  // 失败时零写入；定期购拿到 QTY_STOCK 会改写成预订单（需求不丢），而不是直接报错。
  const batchResult = applyBatchRulesForLines(items, now);
  if (!batchResult.ok) return batchResult.error;

  writeOrders(owner.id, [order, ...orders]);
  local.set(storageKey.receiver(owner.id), receiver);
  appendDealEvents(
    items.map((item) => ({
      productId: item.productId,
      qty: item.qty,
      unitPriceCents: item.priceCents,
      orderId: order.id,
    })),
    now,
  );
  return ok({ order });
}

/**
 * CR-04 生产端：库存变更的**唯一入口**
 * 生产端完工入库时不直接写 sxg:products，而是调用这里，保证商品数据只有一个所有者。
 * @param {string} productId
 * @param {number} delta 正数入库、负数出库；结果不会被压到 0 以下
 */
export async function adjustProductStock(productId, delta) {
  await wait(40, 120);
  const guard = requireUser();
  if (guard.error) return guard.error;
  const list = local.get(STORAGE_KEYS.products, []);
  if (!Array.isArray(list) || !list.length) return fail(ERROR_CODES.PRODUCT_NOT_FOUND, MESSAGES.product.notFound);
  const index = list.findIndex((item) => item && item.id === productId);
  if (index < 0) return fail(ERROR_CODES.PRODUCT_NOT_FOUND, MESSAGES.product.notFound);
  const before = Math.max(0, Number(list[index].stock) || 0);
  const step = Math.round(Number(delta) || 0);
  const after = Math.max(0, before + step);
  const next = list.slice();
  next[index] = { ...next[index], stock: after };
  local.set(STORAGE_KEYS.products, next);
  return ok({ productId, stockBefore: before, stockAfter: after, adjusted: after - before, requested: step });
}

/**
 * C 端「发布闲置」：新增一条商品（**sxg:products 的唯一新增入口**）
 * ------------------------------------------------------------------
 * 为什么放在这里：全项目只有 mock-api 允许写 `sxg:products`（页面 → api/idle-api.js → 这里）。
 * 本函数只做三件事，业务校验一律在 core/idle-listing.js：
 *   ① 生成不会撞车的主键（`p-idle-001` 递增）
 *   ② 落库（商品插到数组头部，列表页/首页立刻能看到）
 *   ③ 把**配额失败**归一成 QUOTA_EXCEEDED 错误（存储层内部已 catch，不会抛到页面）
 *
 * @param {object} payload 商品记录（由 core/idle-listing.js 的 buildIdleProductRecord 构造，不含 id）
 * @returns {Promise<{ok:boolean, data?:{product:object}, error?:object}>}
 */
export async function createProduct(payload = {}) {
  await wait(160, 320);
  const guard = requireUser();
  if (guard.error) return guard.error;

  const stored = local.get(STORAGE_KEYS.products, []);
  const list = Array.isArray(stored) ? stored.slice() : [];
  const now = nowTs();
  const product = {
    ...payload,
    id: nextProductId(list),
    sellerId: payload.sellerId || guard.user.id,
    createdAt: Number(payload.createdAt) || now,
    updatedAt: now,
  };

  let written = false;
  try {
    written = local.set(STORAGE_KEYS.products, [product, ...list]);
  } catch (error) {
    // 兜底：理论上 storage.js 已 catch，这里只防 JSON 序列化之类的同步异常
    return fail(ERROR_CODES.QUOTA_EXCEEDED, MESSAGES.idle.quotaFailed, { field: 'images', data: { cause: String(error && error.message) } });
  }
  // 存储层写失败会返回 false 并降级为内存：持久化后端还在 = 真的配额不足（不是 Node 内存降级）
  if (written === false && local.persistent) {
    return fail(ERROR_CODES.QUOTA_EXCEEDED, MESSAGES.idle.quotaFailed, { field: 'images' });
  }
  return ok({ product });
}

/** 闲置主键：`p-idle-001` 递增（扫描已有主键，保证不撞车、可读、与 `p-10xx` 不冲突） */
function nextProductId(list) {
  let max = 0;
  for (const item of Array.isArray(list) ? list : []) {
    const match = /^p-idle-(\d+)$/.exec(String((item && item.id) || ''));
    if (match) max = Math.max(max, Number(match[1]) || 0);
  }
  return 'p-idle-' + String(max + 1).padStart(3, '0');
}

/**
 * CR-05 B 端：写入商品的规格参数与执行标准（**sxg:products 的唯一写入口**）
 * 只覆盖 params / standards 两个字段，其余字段（价格 / 库存 / 销量 / 派生字段）原样保留。
 * 校验在 api/product-admin-api.js 里做；这里只做类型兜底，避免脏数据写库。
 * @param {string} productId
 * @param {{ params?: Array, standards?: object }} patch
 */
export async function updateProductProfile(productId, patch = {}) {
  const guard = requireUser();
  if (guard.error) return guard.error;
  const list = local.get(STORAGE_KEYS.products, []);
  if (!Array.isArray(list) || !list.length) return fail(ERROR_CODES.PRODUCT_NOT_FOUND, MESSAGES.product.notFound);
  const index = list.findIndex((item) => item && item.id === productId);
  if (index < 0) return fail(ERROR_CODES.PRODUCT_NOT_FOUND, MESSAGES.product.notFound);
  const next = list.slice();
  next[index] = {
    ...next[index],
    params: Array.isArray(patch.params) ? patch.params : next[index].params,
    standards: patch.standards && typeof patch.standards === 'object' ? patch.standards : next[index].standards,
  };
  local.set(STORAGE_KEYS.products, next);
  return ok({ product: next[index] });
}

/**
 * P4：写入商品的生产参数（良品率 / 最小批量 / 产能上限 / 提前期）—— sxg:products 的唯一写入口。
 * 只覆盖 `production` 字段；其它字段与派生字段原样保留。校验在 product-admin-api 里做。
 * @param {string} productId
 * @param {object} production
 */
export async function updateProductionParams(productId, production = {}) {
  const guard = requireUser();
  if (guard.error) return guard.error;
  const list = local.get(STORAGE_KEYS.products, []);
  if (!Array.isArray(list) || !list.length) return fail(ERROR_CODES.PRODUCT_NOT_FOUND, MESSAGES.product.notFound);
  const index = list.findIndex((item) => item && item.id === productId);
  if (index < 0) return fail(ERROR_CODES.PRODUCT_NOT_FOUND, MESSAGES.product.notFound);
  const next = list.slice();
  next[index] = { ...next[index], production: { ...(production || {}) } };
  local.set(STORAGE_KEYS.products, next);
  return ok({ product: next[index] });
}

/**
 * CR-04 生产端：切换当前账号的角色（'factory' 生产经理 / 'shopper' 买家）
 * 演示用的一键切换；真实系统应由管理员分配权限。
 */
export async function setUserRole(role) {
  await wait(30, 90);
  const guard = requireUser();
  if (guard.error) return guard.error;
  const nextRole = role === 'factory' ? 'factory' : 'shopper';
  const list = readUsers();
  const index = list.findIndex((item) => item.id === guard.user.id);
  if (index < 0) return fail(ERROR_CODES.UNAUTHORIZED, MESSAGES.common.loginRequired);
  const next = list.slice();
  next[index] = { ...next[index], role: nextRole };
  writeUsers(next);
  return ok({ role: nextRole, user: toPublicUser(next[index]) });
}

export async function getOrders(params = {}) {
  await wait(160, 380);
  const guard = requireUser();
  if (guard.error) return guard.error;
  const status = params.status && params.status !== FILTER_ALL ? params.status : '';
  let orders = readOrders(guard.user.id).slice().sort((a, b) => b.createdAt - a.createdAt);
  const stats = { all: orders.length, pending: 0, paid: 0, shipped: 0, done: 0, canceled: 0 };
  for (const order of orders) stats[order.status] = (stats[order.status] || 0) + 1;
  if (status) orders = orders.filter((order) => order.status === status);
  const savedCents = readOrders(guard.user.id).reduce((total, order) => total + (order.discountCents || 0), 0);
  return ok({ orders, stats, status: status || 'all', savedCents });
}

export async function getOrder(orderId) {
  await wait(120, 280);
  const guard = requireUser();
  if (guard.error) return guard.error;
  const order = readOrders(guard.user.id).find((item) => item.id === orderId);
  if (!order) return fail(ERROR_CODES.ORDER_NOT_FOUND, MESSAGES.orders.loadFailed);
  return ok({ order });
}

/**
 * 订单状态流转（RUL-22 批准的新接口；流转矩阵见 docs/08 §3.5.5）
 * @param {{ orderId: string, action: 'pay'|'cancel'|'confirm' }} params
 * @returns {{ order: object, stats: object, action: string, status: string, toast: string } | error}
 * 约定：**真实写回 sxg:orders:{userId}**；订单不存在或非法流转一律
 *       fail(ERROR_CODES.ORDER_NOT_FOUND, …)（E §5.5 指定），不得静默改状态。
 */
export async function updateOrderStatus(params = {}) {
  await wait(140, 320);
  const guard = requireUser();
  if (guard.error) return guard.error;
  const orderId = String(params.orderId || '');
  const action = String(params.action || '');
  const orders = readOrders(guard.user.id);
  const index = orders.findIndex((order) => order.id === orderId);
  if (index < 0) return fail(ERROR_CODES.ORDER_NOT_FOUND, MESSAGES.orders.loadFailed, { field: 'orderId' });
  const order = orders[index];
  const entry = ORDER_ACTIONS[action];
  if (!entry || !canApplyOrderAction(order.status, action)) {
    return fail(ERROR_CODES.ORDER_NOT_FOUND, MESSAGES.orders.actionInvalid, {
      field: 'action',
      data: { status: order.status, action },
    });
  }
  const now = nowTs();
  const next = { ...order, status: entry.to, statusLabel: ORDER_STATUS_LABEL[entry.to] || entry.to, updatedAt: now };
  if (action === 'pay') next.paidAt = now;
  if (action === 'confirm') next.receivedAt = now;
  if (action === 'cancel') next.canceledAt = now;
  orders[index] = next;
  writeOrders(guard.user.id, orders);
  const stats = { all: orders.length, pending: 0, paid: 0, shipped: 0, done: 0, canceled: 0 };
  for (const item of orders) stats[item.status] = (stats[item.status] || 0) + 1;
  return ok({ order: next, stats, action, status: next.status, toast: entry.toast });
}

/** 再次购买：按原规格与数量重新加入购物车，跳过已下架商品并计数 */
export async function buyAgain(orderId) {
  await wait();
  const guard = requireUser();
  if (guard.error) return guard.error;
  const order = readOrders(guard.user.id).find((item) => item.id === orderId);
  if (!order) return fail(ERROR_CODES.ORDER_NOT_FOUND, MESSAGES.orders.loadFailed);
  const lines = readCart(guard.user.id);
  let added = 0;
  let skipped = 0;
  for (const item of order.items) {
    const product = findProduct(item.productId);
    if (!product) {
      skipped += 1;
      continue;
    }
    const spec = product.specs.find((s) => s.id === item.specId) || product.specs[0];
    const lineId = guard.user.id + ':' + product.id + ':' + spec.id;
    const index = lines.findIndex((line) => line.lineId === lineId);
    if (index >= 0) {
      lines[index] = { ...lines[index], qty: Math.min(LIMITS.QTY_MAX, lines[index].qty + item.qty), selected: true };
    } else {
      lines.unshift(buildCartLine(guard.user.id, product, spec, Math.min(item.qty, product.stock)));
    }
    added += item.qty;
  }
  writeCart(guard.user.id, lines);
  return ok({ added, skipped, lines, totals: calcCartTotals(lines) });
}

/* ==================== CR-01：检索 / 事件 / 榜单 ==================== */

function currentProducts() {
  const stored = local.get(STORAGE_KEYS.products, null);
  const list = Array.isArray(stored) && stored.length ? stored : SEED_PRODUCTS;
  // CR-05：读库时补齐代表性商品的结构化参数（老数据 / 新种子的表现一致）
  // D3：需求驱动（origin='demand'）的商品在合规审核通过（status='listed'）前**不进目录、不可售**
  return withProfiles(list, currentCategoryNames()).filter(isDemandProductListed);
}

/**
 * D3 需求悬赏单生成商品的「上架」口径（唯一实现）：
 * 只有 origin='demand' 且 status='listed' 才进目录 / 可购买；其余商品一律可见（老数据不受影响）。
 * @param {object} product
 * @returns {boolean}
 */
export function isDemandProductListed(product) {
  if (!product || typeof product !== 'object') return false;
  if (product.origin !== 'demand') return true;
  return String(product.status || '') === 'listed';
}

function currentCategoryNames() {
  const stored = local.get(STORAGE_KEYS.categories, null);
  const list = Array.isArray(stored) && stored.length ? stored : SEED_CATEGORIES;
  return Object.fromEntries(list.map((category) => [category.id, category.name]));
}

/* -------- 搜索历史（01b §4.4：非用户级、最多 10 条、按归一化词去重并置顶） -------- */

/** 读取搜索历史（同步，含损坏容错：非法 JSON / 非数组一律视为空数组并覆写） */
export function getSearchHistory() {
  const raw = local.get(STORAGE_KEYS.searchHistory, []);
  if (!Array.isArray(raw)) {
    local.set(STORAGE_KEYS.searchHistory, []);
    return [];
  }
  return raw
    .filter((item) => item && typeof item === 'object' && item.k)
    .map((item) => ({ k: String(item.k), n: item.n ? String(item.n) : normalizeText(item.k), at: Number(item.at) || 0 }))
    .sort((a, b) => b.at - a.at)
    .slice(0, SEARCH_LIMITS.HISTORY_MAX);
}

/** 写入一条搜索历史：按归一化词去重、置顶、截断到 10 条 */
export function pushSearchHistory(keyword) {
  const original = String(keyword || '').trim();
  const normalized = normalizeText(original);
  if (!original || !normalized) return getSearchHistory();
  const list = getSearchHistory().filter((item) => item.n !== normalized);
  list.unshift({ k: original.slice(0, SEARCH_LIMITS.QUERY_MAX), n: normalized, at: nowTs() });
  const next = list.slice(0, SEARCH_LIMITS.HISTORY_MAX);
  local.set(STORAGE_KEYS.searchHistory, next);
  return next;
}

/** 清空搜索历史（同步；退出登录 / 注销账号均不清空，01b §4.4） */
export function clearSearchHistory() {
  local.set(STORAGE_KEYS.searchHistory, []);
  return [];
}

/* -------- 检索（01b §9.5） -------- */

/**
 * 文本模糊检索（CR-01 §四 / 01b §5）：归一化 → 分词 → 召回 → 打分 → 排序 → 分页 → 落搜索事件
 * @param {string} query 用户输入（任意文字）
 * @param {{ sort?:string, page?:number, pageSize?:number, limit?:number, categoryId?:string, minScore?:number }} [options]
 * @returns 失败：SEARCH_QUERY_REQUIRED / SEARCH_QUERY_TOO_LONG
 *          成功：{ query, normalized, tokens, list, items, total, page, pageSize, hasMore,
 *                  elapsedMs, tookMs, truncated, relaxed, fallback, isEmpty, recorded, categoryNames }
 */
export async function searchProducts(query, options = {}) {
  await wait();
  const raw = String(query === null || query === undefined ? '' : query).trim();
  if (!raw) return fail(ERROR_CODES.SEARCH_QUERY_REQUIRED, MESSAGES.search.emptyQuery, { field: 'searchKeyword' });
  if (raw.length > SEARCH_LIMITS.QUERY_MAX) {
    return fail(ERROR_CODES.SEARCH_QUERY_TOO_LONG, MESSAGES.search.queryTooLong, { field: 'searchKeyword' });
  }

  const sort = SEARCH_SORTS.some((option) => option.key === options.sort) ? options.sort : 'relevance';
  const page = Math.max(1, Math.trunc(Number(options.page) || 1));
  const pageSize = Math.max(1, Math.trunc(Number(options.pageSize) || SEARCH_LIMITS.PAGE_SIZE));
  const products = currentProducts();
  const categoryNames = currentCategoryNames();
  const now = nowTs();
  const dealHeat = dealHeatMap(readEvents(STORAGE_KEYS.dealEvents), now, products);

  const catalog = searchCatalog(products, raw, {
    sort,
    categoryNames,
    dealHeat,
    limit: options.limit || SEARCH_LIMITS.MAX_RESULTS,
    categoryId: options.categoryId || '',
    minScore: options.minScore === undefined ? SEARCH_LIMITS.MIN_SCORE : options.minScore,
  });

  // 无结果兜底（01b §6.6）：先放宽检索，全空则由页面改用「本周热销」
  const relaxed = catalog.total === 0 ? relaxedSearch(products, raw, { categoryNames, limit: 6 }) : [];
  const hotProducts = catalog.total === 0 && !relaxed.length
    ? products
        .slice()
        .sort((a, b) => (b.sales || 0) - (a.sales || 0) || (String(a.id) < String(b.id) ? -1 : 1))
        .slice(0, 6)
    : [];

  // CR-05：搜索结果上的参数筛选（只过滤检索结果，不影响无 params 商品 —— 它们被 matchParamFilters 放行）
  const searchParams = normalizeFilterValue({ params: options.params }).params;
  const hitList = searchParams
    ? catalog.list.filter((item) => matchParamFilters(item.product || item, searchParams))
    : catalog.list;

  const visible = hitList.slice(0, page * pageSize);
  const hasMore = hitList.length > visible.length;

  // RUL-14 / 01b §7.1：仅 page === 1 && sort === 'relevance' 且同一归一化词 3 秒内未记录时落库
  let recorded = false;
  if (page === 1 && sort === 'relevance') {
    recorded = recordSearchEventInternal({
      keyword: raw,
      normalizedKeyword: catalog.normalized,
      productId: catalog.list.length ? catalog.list[0].product.id : null,
      resultCount: catalog.total,
      topProductIds: catalog.list.slice(0, 5).map((item) => item.product.id),
      sort,
      now,
    });
  }

  return ok({
    query: raw,
    normalized: catalog.normalized,
    tokens: catalog.tokens,
    list: withSaleList(visible),
    items: withSaleList(visible),
    all: catalog.list,
    total: hitList.length,
    /** CR-05：搜索结果上的参数筛选面（在检索结果集内计算，不跨品类） */
    paramFacets: (() => {
      const applied = normalizeFilterValue({ params: options.params });
      const base = computeFacets(catalog.list, applied);
      return base.params || [];
    })(),
    page,
    pageSize,
    hasMore,
    remaining: Math.max(0, hitList.length - visible.length),
    elapsedMs: catalog.elapsedMs,
    tookMs: catalog.elapsedMs,
    truncated: catalog.truncated,
    relaxed,
    fallback: relaxed.length ? relaxed.map((item) => item.product) : hotProducts,
    fallbackKind: relaxed.length ? 'related' : hotProducts.length ? 'hot' : 'none',
    isEmpty: catalog.total === 0,
    recorded,
    sort,
    categoryNames,
  });
}

/** 联想建议（01b §9.5）：opts.limit 默认 6 */
export async function getSearchSuggest(q, limit = SEARCH_LIMITS.SUGGEST_MAX) {
  await wait(40, 120);
  const suggestions = buildSuggestions(currentProducts(), q, { limit, categoryNames: currentCategoryNames() });
  return ok(suggestions);
}

/** 兼容 B（S2）的旧入口：返回热门词与本机搜索历史 */
export async function getSearchSuggestions() {
  await wait(40, 120);
  const hot = await getHotKeywords(SEARCH_LIMITS.HOT_MAX);
  return ok({ hot: hot.data, history: getSearchHistory() });
}

/** 热门搜索词（01b §9.5）：近 7 天聚合，空则回退 FALLBACK_HOT_KEYWORDS */
export async function getHotKeywords(limit = SEARCH_LIMITS.HOT_MAX) {
  await wait(40, 120);
  const now = nowTs();
  const events = readEvents(STORAGE_KEYS.searchEvents);
  const rows = hotKeywords(events, windowRange('week', now), limit);
  if (rows.length) return ok(rows.map((row) => ({ keyword: row.keyword, count: row.count })));
  return ok(FALLBACK_HOT_KEYWORDS.slice(0, limit).map((keyword, index) => ({ keyword, count: 0, fallback: true, order: index })));
}

/* -------- 事件写入（01b §7.1） -------- */

const searchEventSeq = { at: 0, seq: 0 };
function nextEventId(prefix, at) {
  if (searchEventSeq.at !== at) {
    searchEventSeq.at = at;
    searchEventSeq.seq = 0;
  }
  searchEventSeq.seq += 1;
  return prefix + at + '-' + searchEventSeq.seq;
}

/** 内部：写一条搜索事件（含 3 秒去重与容量上限） */
function recordSearchEventInternal(params) {
  const keyword = String(params.keyword || '').trim();
  const normalizedKeyword = String(params.normalizedKeyword || normalizeText(keyword));
  const now = Number(params.now) || nowTs();
  if (!keyword || !normalizedKeyword) return false;
  const list = readEvents(STORAGE_KEYS.searchEvents);
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const event = list[i];
    if (!event) continue;
    if (event.normalizedKeyword === normalizedKeyword) {
      if (now - Number(event.at || 0) <= SEARCH_RULES.EVENT_DEDUPE_MS) return false;
      break;
    }
  }
  list.push({
    id: nextEventId('se-', now),
    keyword,
    normalizedKeyword,
    productId: params.productId || null,
    resultCount: Number(params.resultCount) || 0,
    topProductIds: Array.isArray(params.topProductIds) ? params.topProductIds.slice(0, 5) : [],
    sort: params.sort || 'relevance',
    at: now,
  });
  local.set(STORAGE_KEYS.searchEvents, list.slice(-SEARCH_RULES.MAX_SEARCH_EVENTS));
  return true;
}

/**
 * 记录一次搜索行为（CR-01 R17，榜单数据来源）
 * @param {{keyword:string, productId?:string|null, resultCount?:number, topProductIds?:string[], at?:number, dedupe?:boolean}} params
 */
export async function recordSearchEvent(params = {}) {
  await wait(40, 120);
  const recorded = recordSearchEventInternal({
    ...params,
    normalizedKeyword: normalizeText(params.keyword),
    now: Number(params.at) || nowTs(),
  });
  return ok({ recorded, events: readEvents(STORAGE_KEYS.searchEvents).length, history: getSearchHistory() });
}

/** 内部：写一条或多条成交事件（容量上限 1000 条） */
function appendDealEvents(items, now) {
  const list = readEvents(STORAGE_KEYS.dealEvents);
  for (const item of items || []) {
    if (!item || !item.productId) continue;
    list.push({
      id: nextEventId('de-', now),
      productId: item.productId,
      qty: Math.max(1, Math.trunc(Number(item.qty) || 1)),
      unitPriceCents: Number(item.unitPriceCents) || Number(item.priceCents) || 0,
      orderId: item.orderId || '',
      at: now,
    });
  }
  local.set(STORAGE_KEYS.dealEvents, list.slice(-SEARCH_RULES.MAX_DEAL_EVENTS));
  return list.length;
}

/** 记录一次成交行为（提交订单时按订单行自动调用） */
export async function recordDealEvent(params = {}) {
  await wait(40, 120);
  appendDealEvents([params], Number(params.at) || nowTs());
  return ok({ recorded: true, events: readEvents(STORAGE_KEYS.dealEvents).length });
}

/** 读取事件（01b §9.5）：opts = { window: 'day'|'week'|'all' } */
export async function getSearchEvents(opts = {}) {
  await wait(40, 120);
  const events = readEvents(STORAGE_KEYS.searchEvents);
  if (!opts.window || opts.window === 'all') return ok(events);
  const range = windowRange(opts.window, nowTs());
  return ok(events.filter((event) => event && event.at > range.start && event.at <= range.end));
}

export async function getDealEvents(opts = {}) {
  await wait(40, 120);
  const events = readEvents(STORAGE_KEYS.dealEvents);
  if (!opts.window || opts.window === 'all') return ok(events);
  const range = windowRange(opts.window, nowTs());
  return ok(events.filter((event) => event && event.at > range.start && event.at <= range.end));
}

/**
 * 榜单聚合（CR-01 §五 / 01b §7：日榜 = 最近 24h，周榜 = 最近 7 天，滚动窗口；名次由事件实时聚合，禁止硬编码）
 * 该 kind 在该窗口内无事件时回退「全量销量榜」并置 fallback = true（01b §7.5，保证任何时刻非空）
 * @param {'search'|'deal'} kind
 * @param {'day'|'week'} windowKey
 * @returns ok({ kind, window, list, rows, fallback, reason, total, limit, generatedAt })
 */
export async function getRanking(kind = RANKING_KINDS.search, windowKey = RANKING_WINDOWS.day, limit = RANKING_LIMIT) {
  await wait(120, 300);
  const products = currentProducts();
  const now = nowTs();
  const isDeal = kind === RANKING_KINDS.deal;
  const events = readEvents(isDeal ? STORAGE_KEYS.dealEvents : STORAGE_KEYS.searchEvents);
  const rows = isDeal
    ? rankByDeal(events, products, windowKey, limit, { now })
    : rankBySearch(events, products, windowKey, limit, { now });
  const fallback = rows.length === 0;
  const list = fallback ? fallbackRankList(products, limit) : rows;
  return ok({
    kind: isDeal ? RANKING_KINDS.deal : RANKING_KINDS.search,
    window: windowKey,
    windowLabel: windowRange(windowKey, now).label,
    limit,
    list,
    rows: list,
    total: list.length,
    fallback,
    reason: fallback ? MESSAGES.search.rankEmpty.replace('{win}', windowRange(windowKey, now).label) : '',
    generatedAt: now,
  });
}

/** 首页双榜（窗口由调用方分别指定；01b §7.6 两个榜单各自独立维护窗口） */
export async function getHomeRanking(windowKey = RANKING_WINDOWS.day, limit = RANKING_LIMIT, dealWindowKey) {
  const [search, deal] = await Promise.all([
    getRanking(RANKING_KINDS.search, windowKey, limit),
    getRanking(RANKING_KINDS.deal, dealWindowKey || windowKey, limit),
  ]);
  return ok({
    window: windowKey,
    dealWindow: dealWindowKey || windowKey,
    search: search.ok ? search.data.list : [],
    deal: deal.ok ? deal.data.list : [],
    searchFallback: search.ok ? search.data.fallback : true,
    dealFallback: deal.ok ? deal.data.fallback : true,
  });
}

/* ============================ 调试辅助 ============================ */

export const __seed = {
  SEED_CATEGORIES,
  SEED_PRODUCTS,
  /** 已补齐 brand / keywords + CR-02 派生字段的商品快照（与 localStorage 中 sxg:products 的内容一致） */
  SEARCHABLE_PRODUCTS: withSearchFields(SEED_PRODUCTS, SEED_CATEGORY_NAMES),
  SEED_DEALS,
  DEMO_ACCOUNTS,
  DEFAULT_RECEIVER,
  SEED_SEARCH_TABLE,
  SEED_DEAL_TABLE,
  SEED_BUCKETS,
  buildSeedEvents,
  buildSeedOrders,
  PRODUCT_SEARCH_PATCH,
  /** CR-05：代表性商品的结构化参数与执行标准（探针与验收脚本据此核对） */
  CR05_PROFILES,
  SEED_BATCHES,
  buildSeedBatches,
};

export const api = {
  bootstrap,
  clearDemoData,
  sendSmsCode,
  verifySmsCode,
  getSmsCodeState,
  register,
  loginByCode,
  loginByPassword,
  logout,
  getSession,
  restoreSession,
  getProfile,
  updateProfile,
  setPendingRedirect,
  getPendingRedirect,
  clearPendingRedirect,
  completeOnboarding,
  changePassword,
  bindEmail,
  setPasswordReminder,
  resetPassword,
  deleteAccount,
  checkNicknameAvailable,
  checkEmailAvailable,
  getCategories,
  getProducts,
  getProduct,
  getProductDetail,
  buildReviews,
  skuStock,
  getDeals,
  getHomeData,
  searchProducts,
  getSearchSuggest,
  getSearchSuggestions,
  getHotKeywords,
  recordSearchEvent,
  recordDealEvent,
  getSearchEvents,
  getDealEvents,
  getRanking,
  getHomeRanking,
  getSearchHistory,
  pushSearchHistory,
  clearSearchHistory,
  writeSeedEvents,
  buildSeedEvents,
  getCart,
  addToCart,
  updateCartLine,
  setAllCartSelected,
  removeCartLine,
  clearCart,
  getReceiver,
  saveReceiver,
  validateReceiver,
  createOrder,
  createOrderFromPlan,
  adjustProductStock,
  createProduct,
  updateProductProfile,
  updateProductionParams,
  createPreorder,
  getPreorders,
  cancelPreorder,
  setUserRole,
  getOrders,
  getOrder,
  updateOrderStatus,
  buyAgain,
  toPublicUser,
};

export default api;
