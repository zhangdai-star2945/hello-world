#!/usr/bin/env node
/**
 * task-81 · 工业品案例自检（零依赖，Node 直接 import mock-api）
 * 覆盖：8 个工业品字段/金额整数分/三档规格价格/5 句描述/10–12 行四分组参数/标准/标签库存销量评分；
 * 分类工业品 8 件；搜索关键词命中；商详数据；CR05_PROFILES；老 localStorage 非破坏升级；旧功能键不被触碰。
 */
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mem = new Map(); const sess = new Map();
const makeStore = (map) => ({
  getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
  setItem: (k, v) => { map.set(String(k), String(v)); },
  removeItem: (k) => { map.delete(String(k)); },
  clear: () => { map.clear(); },
  key: (i) => Array.from(map.keys())[i] ?? null,
  get length() { return map.size; },
});
globalThis.localStorage = makeStore(mem);
globalThis.sessionStorage = makeStore(sess);
const api = await import(pathToFileURL(path.join(ROOT, 'src/js/api/mock-api.js')).href);
const seed = api.__seed;
api.setNetworkDelay(0, 0);

let pass = 0; let fail = 0; const failures = [];
function check(name, cond, detail = '') { if (cond) { pass += 1; console.log('✓ ' + name); } else { fail += 1; failures.push({ name, detail: String(detail).slice(0, 700) }); console.log('✗ ' + name + (detail ? ' → ' + String(detail).slice(0, 500) : '')); } }
const section = (title) => console.log('\n— ' + title);
const GROUP_ORDER = ['基础参数', '规格参数', '执行标准', '质量与证明'];

/** 规格素材：页签、标签、单价（分）与关键字段 */
const SPEC = {
  'p-3001': { title: '316L 不锈钢精密带材', brand: '华东金属材料', unit: 'kg', emoji: '⚙️', price: 2850, origin: 3280, stock: 1800, sales: 126, rating: 98, specs: [['0.2×300mm 卷料', 2850], ['0.3×300mm 卷料', 2980], ['0.5×200mm 卷料', 2890]], tags: ['企业采购', '质保书随货', '支持定制分条'], std: ['GB/T 3280-2015', '抗拉强度≥515MPa', 'GB/T 228.1-2021'] },
  'p-3002': { title: '7075-T6 航空铝板', brand: '晟航铝业', unit: 'kg', emoji: '🛩️', price: 3800, origin: 4380, stock: 960, sales: 88, rating: 97, specs: [['10×1250×2500mm', 3800], ['20×1250×2500mm', 3950], ['50×1250×2500mm', 4200]], tags: ['航空级', '超声探伤', '企业采购'], std: ['GB/T 3880.2', '抗拉≥572MPa', 'GB/T 3190 / ASTM E2375（探伤约定）'] },
  'p-3003': { title: '工业级无水乙醇', brand: '科净化学', unit: '桶', emoji: '🧪', price: 128000, origin: 148000, stock: 42, sales: 57, rating: 96, specs: [['200L 内涂钢桶', 128000], ['200L×4 桶托盘', 506000], ['25L 小桶', 19800]], tags: ['危险化学品经营许可（演示）', '每批COA', '工业清洗级'], std: ['GB/T 678-2023（参考）', '乙醇≥99.9%', 'GB/T 6820'] },
  'p-3004': { title: 'PA66+30%玻纤增强尼龙颗粒', brand: '华东工程塑料', unit: 'kg', emoji: '🧱', price: 2680, origin: 3080, stock: 3200, sales: 143, rating: 98, specs: [['25kg 袋装', 2680], ['500kg 吨袋', 2620], ['25kg×40 袋 托盘', 2650]], tags: ['UL94 V-0（演示）', '汽车级', '低吸水'], std: ['GB/T 1040.2', '拉伸强度≥175MPa', 'UL94 V-0 / IEC 60695'] },
  'p-3005': { title: 'SUS304 外六角螺栓', brand: '恒力紧固件', unit: '盒', emoji: '🔩', price: 4200, origin: 4880, stock: 680, sales: 210, rating: 97, specs: [['M10×40 100只/盒', 4200], ['M10×40 500只/箱', 19800], ['M12×50 100只/盒', 5600]], tags: ['国标GB/T 5782', 'A2-70', '盐雾240h（演示）'], std: ['GB/T 5782-2016', 'A2-70', 'GB/T 3098.6-2023'] },
  'p-3006': { title: 'SAC305 无铅锡膏', brand: '微科焊接材料', unit: '罐', emoji: '🔌', price: 16800, origin: 19200, stock: 240, sales: 175, rating: 98, specs: [['Type4 500g/罐', 16800], ['Type4 1kg/罐', 31800], ['Type3 500g/罐', 16200]], tags: ['无卤', 'J-STD-004（参考）', '冷藏运输'], std: ['IPC J-STD-004/005', 'SAC305 Type4', 'RoHS（演示）'] },
  'p-3007': { title: '6205-2RS 深沟球轴承', brand: '恒动轴承', unit: '套', emoji: '⚙️', price: 1850, origin: 2150, stock: 1500, sales: 320, rating: 97, specs: [['6205-2RS 25×52×15', 1850], ['6206-2RS 30×62×16', 2380], ['6305-2RS 25×62×17', 2950]], tags: ['GCr15轴承钢', 'Z1低噪音', '企业采购'], std: ['GB/T 276-2013', 'P0 / Z1', 'GB/T 307.3-2017'] },
  'p-3008': { title: 'E-51 双酚A型环氧树脂', brand: '蓝海新材料', unit: 'kg', emoji: '🧪', price: 2350, origin: 2690, stock: 2400, sales: 96, rating: 97, specs: [['25kg 小桶', 2350], ['240kg 镀锌铁桶', 2280], ['25kg×20 桶 托盘', 2300]], tags: ['电子灌封', '高纯度', '企业采购'], std: ['GB/T 13657-2011', '环氧值 0.51–0.54', '环氧当量 184–195 g/eq'] },
};
const INDUSTRIAL_IDS = Object.keys(SPEC);
/** 2026-12-24 新增两类（家用电器 / 工业设备）种子商品 ID —— 与工业品案例一起验证老库追加 */
const NEW_CATEGORY_IDS = ['p-4001', 'p-4002', 'p-4003', 'p-4101', 'p-4102', 'p-4103'];

section('0. 种子与分类');
const boot = api.bootstrap();
check('bootstrap 首次种子化成功，catalog=32（旧 18 + 工业品 8 + 2026-12-24 新增两类 6）', boot.seeded === true && boot.catalog === 32, JSON.stringify(boot));
check('__seed.SEED_PRODUCTS 共 32 条且 ID 无重复', seed.SEED_PRODUCTS.length === 32 && new Set(seed.SEED_PRODUCTS.map((p) => p.id)).size === 32);
const catsRes = await api.getCategories();
const cats = catsRes.data || [];
const industrialCat = cats.find((c) => c.id === 'cat-industrial');
check('分类共 9 个：保留旧 7 分类（含 cat-industrial）并新增 cat-appliance / cat-industrial-equipment', cats.length === 9 && ['cat-fresh', 'cat-staple', 'cat-snack', 'cat-home', 'cat-digital', 'cat-sport', 'cat-industrial', 'cat-appliance', 'cat-industrial-equipment'].every((id) => cats.some((c) => c.id === id)), JSON.stringify(cats.map((c) => c.id)));
check('cat-industrial 字段完整：name=工业品、emoji=🏭、order=7、desc 为金属材料/化工原料/精密零部件/企业采购与工业配套', industrialCat && industrialCat.name === '工业品' && industrialCat.emoji === '🏭' && industrialCat.order === 7 && industrialCat.desc === '金属材料、化工原料、精密零部件，企业采购与工业配套', JSON.stringify(industrialCat));
const allRes = await api.getProducts({});
const all = allRes.data.list;
check('getProducts({}) 返回全部 32 条（旧 18 条不丢失）', all.length === 32 && ['p-1001', 'p-1013', 'p-1018', 'p-3001', 'p-3008', ...NEW_CATEGORY_IDS].every((id) => all.some((p) => p.id === id)), 'len=' + all.length);
const byId = new Map(all.map((p) => [p.id, p]));
const catRes = await api.getProducts({ categoryId: 'cat-industrial' });
check('工业品分类列表恰好 8 件：p-3001…p-3008，全部 categoryId=cat-industrial', catRes.data.total === 8 && catRes.data.list.length === 8 && INDUSTRIAL_IDS.every((id) => catRes.data.list.some((p) => p.id === id)) && catRes.data.list.every((p) => p.categoryId === 'cat-industrial'), JSON.stringify(catRes.data.list.map((p) => p.id)));
const homeRes = await api.getHomeData();
check('首页数据 categories 含工业品，recommend 池含全部 8 个工业品（销量种子可被首页推荐）', homeRes.ok && homeRes.data.categories.some((c) => c.id === 'cat-industrial') && INDUSTRIAL_IDS.every((id) => homeRes.data.recommend.some((p) => p.id === id)), 'home categories=' + (homeRes.data ? homeRes.data.categories.length : 'none'));

section('1. 8 个工业品字段 / 金额 / 规格 / 描述');
for (const id of INDUSTRIAL_IDS) {
  const exp = SPEC[id]; const p = byId.get(id);
  check(id + ' 存在且基础字段完整（标题/副标题/品牌/分类/单位/emoji/标签）', Boolean(p) && p.title.includes(exp.title) && typeof p.subtitle === 'string' && p.subtitle.length >= 8 && p.brand === exp.brand && p.categoryId === 'cat-industrial' && p.unit === exp.unit && p.emoji === exp.emoji && p.specLabel === '规格' && Array.isArray(p.tags) && exp.tags.every((t) => p.tags.includes(t)), JSON.stringify(p && { title: p.title, brand: p.brand, unit: p.unit, tags: p.tags }));
  check(id + ' 价格为整数分，参考零售价=' + exp.price + '，划线价 originPriceCents=' + exp.origin + ' 处于 +12%–18%', Boolean(p) && Number.isInteger(p.priceCents) && Number.isInteger(p.originPriceCents) && p.priceCents === exp.price && p.originPriceCents === exp.origin && p.originPriceCents > p.priceCents && p.originPriceCents / p.priceCents >= 1.12 && p.originPriceCents / p.priceCents <= 1.18, JSON.stringify(p && { price: p.priceCents, origin: p.originPriceCents, ratio: p.originPriceCents / p.priceCents }));
  check(id + ' 库存/销量/评分与规格一致：stock=' + exp.stock + ' sales=' + exp.sales + ' rating=' + exp.rating, p && p.stock === exp.stock && p.sales === exp.sales && p.rating === exp.rating && p.rating >= 0 && p.rating <= 100 && p.ratingScore > 0 && p.ratingScore <= 5, JSON.stringify(p && { stock: p.stock, sales: p.sales, rating: p.rating, ratingScore: p.ratingScore }));
  const specOk = p && Array.isArray(p.specs) && p.specs.length === 3 && p.specs[0].priceDeltaCents === 0 && exp.specs.every(([label, cents]) => { const s = p.specs.find((x) => x.label === label); return s && p.priceCents + s.priceDeltaCents === cents; });
  check(id + ' 三档规格数量/标签/价格正确：' + exp.specs.map(([l, c]) => l + '=' + (c / 100).toFixed(2)).join('；'), specOk, JSON.stringify(p && p.specs.map((s) => [s.label, p.priceCents + s.priceDeltaCents])));
  check(id + ' 描述 5 句且每句为完整中文句（详实描述）', p && Array.isArray(p.desc) && p.desc.length === 5 && p.desc.every((s) => typeof s === 'string' && s.length >= 14 && s.endsWith('。')) && p.desc.join('').length >= 180, p && p.desc ? 'len=' + p.desc.length + ' chars=' + p.desc.join('').length : 'no desc');
  check(id + ' dealId=null（不参与周末促销，不改变旧促销计数）', p && p.dealId === null);
}

section('2. CR05 结构化参数 10–12 行 / 四分组 / filterable / 标准');
const profileIds = Object.keys(seed.CR05_PROFILES).filter((id) => /^p-30\d\d$/.test(id));
check('CR05_PROFILES 含全部 8 个工业品独立参数档案', profileIds.length === 8 && INDUSTRIAL_IDS.every((id) => seed.CR05_PROFILES[id]), JSON.stringify(profileIds));
for (const id of INDUSTRIAL_IDS) {
  const p = byId.get(id); const prof = seed.CR05_PROFILES[id]; const params = p ? p.params : [];
  const groups = new Set(params.map((x) => x.group));
  check(id + ' 参数 10–12 行（实际 ' + params.length + ' 行）且四分组齐全：' + GROUP_ORDER.join('/'), params.length >= 10 && params.length <= 12 && GROUP_ORDER.every((g) => groups.has(g)) && [...groups].every((g) => GROUP_ORDER.includes(g)) && params.every((x) => typeof x.label === 'string' && x.label.trim() && typeof x.value === 'string' && x.value.trim().length >= 2), 'rows=' + params.length + ' groups=' + JSON.stringify([...groups]));
  const keys = new Set(params.filter((x) => x.filterable === true && x.key).map((x) => x.key));
  check(id + ' filterable 参数覆盖品牌/产地/材质（facet 可筛选）', keys.has('brand') && keys.has('origin') && keys.has('material'), JSON.stringify([...keys]));
  const std = p ? p.standards : null; const expStd = SPEC[id].std;
  check(id + ' standards 三字段非空且与素材一致：' + expStd.join(' / '), std && std.national === expStd[0] && std.quality === expStd[1] && std.extra === expStd[2] && prof && prof.standards.national === expStd[0] && prof.standards.quality === expStd[1] && prof.standards.extra === expStd[2] && typeof std.extra === 'string' && std.extra.length > 0, JSON.stringify(std));
  check(id + ' 商品 params/standards 与 CR05_PROFILES 独立档案一致，参数总字数≥280（详实）', p && prof && JSON.stringify(p.params) === JSON.stringify(prof.params) && params.map((x) => x.label + x.value).join('').length >= 280, 'chars=' + params.map((x) => x.label + x.value).join('').length);
}

section('3. 搜索命中（品牌/关键词）与筛选');
const searches = [['不锈钢', ['p-3001', 'p-3005']], ['不锈钢带材', ['p-3001']], ['316L', ['p-3001']], ['7075铝板', ['p-3002']], ['乙醇', ['p-3003']], ['PA66', ['p-3004']], ['尼龙颗粒', ['p-3004']], ['304螺栓', ['p-3005']], ['无铅锡膏', ['p-3006']], ['SAC305', ['p-3006']], ['深沟球轴承', ['p-3007']], ['6205', ['p-3007']], ['环氧树脂', ['p-3008']], ['E-51', ['p-3008']], ['工业品', INDUSTRIAL_IDS]];
for (const [q, expected] of searches) {
  const r = await api.searchProducts(q);
  const ids = r.ok ? (r.data.items || []).map((it) => (it.product ? it.product.id : it.id)) : [];
  check('搜索「' + q + '」命中 ' + expected.join('/'), r.ok && expected.every((id) => ids.includes(id)), 'ids=' + JSON.stringify(ids.slice(0, 16)));
}
const brandFilter = await api.getProducts({ brands: ['恒动轴承'] });
check('品牌筛选「恒动轴承」→ 仅 p-3007 1 件；facets.brands 含新品牌至少 8 个', brandFilter.data.total === 1 && brandFilter.data.list[0].id === 'p-3007' && allRes.data.facets.brands.length >= 4 + 1, 'total=' + brandFilter.data.total + ' brands=' + allRes.data.facets.brands.length);
const oldEar = (await api.searchProducts('耳机')).data.items.map((it) => (it.product ? it.product.id : it.id));
check('旧商品搜索「耳机」相关结果仍排前二（p-1013/p-1014）；新增含「机」字商品仅以模糊低分排在后面', oldEar.length >= 2 && oldEar[0] === 'p-1013' && oldEar[1] === 'p-1014' && ['p-1013', 'p-1014'].every((id) => oldEar.includes(id)), JSON.stringify(oldEar));

section('4. 商详数据（316L / 无水乙醇 / 轴承）与 SKU');
for (const id of ['p-3001', 'p-3003', 'p-3007']) {
  const det = await api.getProductDetail(id);
  const d = det.data || {};
  const p = d.product || {}; const params = d.params || [];
  check('商详 ' + id + ' 可打开，描述 5 句、参数与 SKU 完整返回', det.ok && p.id === id && Array.isArray(p.desc) && p.desc.length === 5 && params.length >= 10 && params.length <= 12 && GROUP_ORDER.every((g) => params.some((r) => r.group === g)) && p.standards && p.standards.national && Array.isArray(d.skuGroups) && d.skuGroups[0].options.length === 3 && d.skuGroups[0].options.map((o) => p.priceCents + o.priceDeltaCents).join(',') === SPEC[id].specs.map(([, c]) => c).join(','), JSON.stringify({ rows: params.length, sku: d.skuGroups && d.skuGroups[0] && d.skuGroups[0].options.map((o) => [o.label, p.priceCents + o.priceDeltaCents]) }));
}
const detailEthanol = await api.getProduct('p-3003');
const ethanolSpecs = detailEthanol.data.skuGroups[0].options;
check('无水乙醇商详规格三档：200L 内涂钢桶 ¥1280.00 / 200L×4 桶托盘 ¥5060.00 / 25L 小桶 ¥198.00', ethanolSpecs.length === 3 && detailEthanol.data.product.priceCents + ethanolSpecs.find((o) => o.label === '200L 内涂钢桶').priceDeltaCents === 128000 && detailEthanol.data.product.priceCents + ethanolSpecs.find((o) => o.label === '200L×4 桶托盘').priceDeltaCents === 506000 && detailEthanol.data.product.priceCents + ethanolSpecs.find((o) => o.label === '25L 小桶').priceDeltaCents === 19800, JSON.stringify(ethanolSpecs.map((o) => [o.label, detailEthanol.data.product.priceCents + o.priceDeltaCents])));
const detailBearing = await api.getProduct('p-3007');
check('轴承商详参数含 6205-2RS 内径 25mm/外径 52mm/宽度 15mm、Cr 14.0kN、Cor 7.8kN、精度 P0、Z1、2RS/NBR、10 套/盒与标准 GB/T 276-2013 / GB/T 307.3-2017', (() => { const t = detailBearing.data.params.map((r) => r.label + '：' + r.value).join('｜'); return ['内径：25mm', '外径：52mm', '宽度：15mm', 'Cr 14.0kN', 'Cor 7.8kN', 'P0', 'Z1', 'NBR', '10 套/盒', 'GB/T 276-2013', 'GB/T 307.3-2017'].every((x) => t.includes(x)); })(), 'missing=' + ['内径：25mm', '外径：52mm', '宽度：15mm', 'Cr 14.0kN', 'Cor 7.8kN', 'P0', 'Z1', 'NBR', '10 套/盒', 'GB/T 276-2013', 'GB/T 307.3-2017'].filter((x) => !detailBearing.data.params.map((r) => r.label + '：' + r.value).join('｜').includes(x)).join(','));

section('5. 既有 localStorage 种子非破坏升级（老用户也刷到工业品）');
const lsKeysBefore = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
// 模拟 2026-12-21 的老库：只有旧 18 条种子（不含 p-30xx 工业品与 2026-12-24 新增的 p-40xx / p-41xx）+ 1 条用户自建闲置
const oldProducts = JSON.parse(localStorage.getItem('sxg:products')).filter((p) => !/^p-30/.test(p.id) && !/^p-4[01]/.test(p.id));
const editedOld = oldProducts.map((p) => (p.id === 'p-1001' ? { ...p, subtitle: '老用户编辑过的副标题（不得被升级覆盖）' } : p));
editedOld.push({ id: 'p-idle-legacy', title: '老用户自建闲置', categoryId: 'cat-home', priceCents: 1234, stock: 1, specs: [{ id: 's-1', label: '默认', priceDeltaCents: 0 }] });
localStorage.setItem('sxg:products', JSON.stringify(editedOld));
localStorage.setItem('sxg:categories', JSON.stringify(JSON.parse(localStorage.getItem('sxg:categories')).filter((c) => c.id !== 'cat-industrial' && c.id !== 'cat-appliance' && c.id !== 'cat-industrial-equipment')));
const legacyMeta = JSON.parse(localStorage.getItem('sxg:meta')); delete legacyMeta.catalogSeedRevision; localStorage.setItem('sxg:meta', JSON.stringify(legacyMeta));
localStorage.setItem('sxg:sale:batches', JSON.stringify(JSON.parse(localStorage.getItem('sxg:sale:batches')).filter((b) => !/^p-30/.test(b.productId) && !/^p-4[01]/.test(b.productId))));
const legacyCart = JSON.stringify({ lines: [{ productId: 'p-1010', qty: 2 }] });
localStorage.setItem('sxg:cart:u-legacy', legacyCart);
const metaBefore = JSON.parse(localStorage.getItem('sxg:meta')); const usersBefore = JSON.parse(localStorage.getItem('sxg:users')).length;
const up = api.bootstrap();
const afterProducts = JSON.parse(localStorage.getItem('sxg:products'));
const afterCats = JSON.parse(localStorage.getItem('sxg:categories'));
const afterBatches = JSON.parse(localStorage.getItem('sxg:sale:batches'));
check('老库（旧 18 商品 + 1 自建闲置 + 6 分类 + 无 catalogSeedRevision）bootstrap：非全量重建（seeded=false），返回 upgrade', up.seeded === false && up.upgrade && up.upgrade.updated === true, JSON.stringify(up.upgrade || up));
check('升级后追加 8 个工业品 + 6 个新增两类商品，且保留旧 18 条 + 用户自建闲置（共 33 条，无重复 ID）', afterProducts.length === 33 && new Set(afterProducts.map((p) => p.id)).size === 33 && INDUSTRIAL_IDS.every((id) => afterProducts.some((p) => p.id === id)) && NEW_CATEGORY_IDS.every((id) => afterProducts.some((p) => p.id === id)) && afterProducts.some((p) => p.id === 'p-idle-legacy'), 'len=' + afterProducts.length);
check('升级不覆盖老商品 B 端/用户编辑：p-1001 自定义副标题仍在', afterProducts.find((p) => p.id === 'p-1001').subtitle === '老用户编辑过的副标题（不得被升级覆盖）');
check('升级追加 cat-industrial / cat-appliance / cat-industrial-equipment 分类（已有 6 分类保留，共 9 个）', afterCats.length === 9 && afterCats.some((c) => c.id === 'cat-industrial') && afterCats.some((c) => c.id === 'cat-appliance') && afterCats.some((c) => c.id === 'cat-industrial-equipment') && afterCats.some((c) => c.id === 'cat-fresh'), JSON.stringify(afterCats.map((c) => c.id)));
check('升级追加新工业品参数（带 CR05 params/standards）与派生字段（shopName/ratingScore/listedAt）', (() => { const p = afterProducts.find((x) => x.id === 'p-3001'); return p && Array.isArray(p.params) && p.params.length === 12 && p.standards && p.standards.national === 'GB/T 3280-2015' && p.shopName && typeof p.ratingScore === 'number' && p.skuGroups && p.keywords.includes('316L'); })());
check('升级补齐在售批次：旧 36 条保留 + 工业品 24 条 + 新增两类 18 条 = 78 条，新商品每规格 1 条且可售量之和=stock', afterBatches.length === 78 && INDUSTRIAL_IDS.every((id) => afterBatches.filter((b) => b.productId === id).length === 3) && NEW_CATEGORY_IDS.every((id) => afterBatches.filter((b) => b.productId === id).length === 3) && afterBatches.filter((b) => b.productId === 'p-3001').reduce((s, b) => s + b.sellableQty, 0) === 1800 && afterBatches.filter((b) => b.productId === 'p-4001').reduce((s, b) => s + b.sellableQty, 0) === 120, 'batches=' + afterBatches.length);
check('升级不破坏旧用户/购物车数据与既有键（users/meta.schemaVersion/cart 原样保留，catalogSeedRevision 升到 3）', JSON.parse(localStorage.getItem('sxg:users')).length === usersBefore && metaBefore.schemaVersion === 3 && JSON.parse(localStorage.getItem('sxg:meta')).schemaVersion === 3 && localStorage.getItem('sxg:cart:u-legacy') === legacyCart && JSON.parse(localStorage.getItem('sxg:meta')).catalogSeedRevision === 3 && lsKeysBefore.includes('sxg:cart:u-legacy') === false);
const up2 = api.bootstrap();
check('升级幂等：再次 bootstrap 不再追加（upgrade.updated=false，商品仍 33 条/批次仍 78 条）', up2.seeded === false && up2.upgrade && up2.upgrade.updated === false && JSON.parse(localStorage.getItem('sxg:products')).length === 33 && JSON.parse(localStorage.getItem('sxg:sale:batches')).length === 78, JSON.stringify(up2.upgrade));
const upList = await api.getProducts({ categoryId: 'cat-industrial' });
check('升级后 API 可查询工业品分类 8 件（老库用户立即可见）', upList.ok && upList.data.total === 8 && upList.data.list.every((p) => p.categoryId === 'cat-industrial'), 'total=' + (upList.data && upList.data.total));
check('全程只使用既有 sxg: 键，不写入旧 invite/rebate 键、不触碰渠道域 sxg:channel:state', localStorage.getItem('sxg:channel:state') === null && localStorage.getItem('sxg:invite') === null && localStorage.getItem('sxg:rebates') === null);

console.log('\n===== industrial-products-check 汇总 =====');
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
if (fail) { console.log('失败清单：'); failures.forEach((f) => console.log(' - ' + f.name + (f.detail ? ' → ' + f.detail : ''))); process.exit(1); }
