#!/usr/bin/env node
/**
 * 定期购 · CR-05 断言套件（node tools/cr05-check.mjs）
 * ------------------------------------------------------------------
 * 覆盖 docs/15-batch-cert-design.md §6 的 B 端部分（第一步）：
 *   1) 批次上架状态机：pending-cert →（补齐货号+证明+未过期+显式上架）→ on-sale →（售满）→ sold-out
 *   2) **两条完工路径都派生正确**：一次性完工 与 分批报工后结批，sellableQty 都必须 === 良品数
 *   3) 货号唯一（同 productId+specId，含大小写差异）
 *   4) 证明校验：缺字段 → CERT_REQUIRED；已过期 → 上架被拒 CERT_EXPIRED
 *   5) 超卖防护：累计售出不得超过 sellableQty
 *   6) 绝不存二进制：localStorage 全量 JSON 不得出现 data: / base64 / 大段 base64
 *   7) 向后兼容：无 params / cert / listing 的老数据不炸，按「无在售批次」处理
 *   8) 权限：买家调 B 端接口一律 FORBIDDEN，且批次零改动
 *
 * 环境铁律（踩过的坑，勿回退）：
 *   · 假存储必须是**两个独立 Map**，且在任何业务模块 import **之前**挂到 globalThis；
 *   · 不要用 defineProperty 遮蔽 length（会让 keys() 枚举失效）；
 *   · 夹具一律走应用自己的 API（不直接改 localStorage），否则绕不过内存缓存与状态机。
 *
 * 仅使用 Node 内置模块。全部通过 → exit 0；任一失败 → 打印明细并 exit 1。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let passed = 0;
const failures = [];
const findings = [];
let section = '';
const group = (title) => { section = title; console.log('\n== ' + title + ' =='); };
const it = (title, fn) => {
  try { fn(); passed += 1; console.log('  \u2713 ' + title); }
  catch (error) { failures.push({ section, title, message: (error && error.message) || String(error) }); console.log('  \u2717 ' + title); console.log('      ' + String((error && error.message) || error).split('\n').join('\n      ')); }
};
const itAsync = async (title, fn) => {
  try { await fn(); passed += 1; console.log('  \u2713 ' + title); }
  catch (error) { failures.push({ section, title, message: (error && error.message) || String(error) }); console.log('  \u2717 ' + title); console.log('      ' + String((error && error.message) || error).split('\n').join('\n      ')); }
};

/* ==================== 纯函数层 ==================== */

import {
  certCompleteError,
  certIsExpired,
  deriveBatchListing,
  findLotDuplicate,
  groupProductParams,
  listingStatusLabel,
  normalizeCert,
  normalizeCertFileName,
  normalizeProductParams,
  normalizeProductStandards,
  standardsNationalEmpty,
  validateProductParams,
  withBatchListing,
} from '../src/js/core/domain.js';
import { LISTING_STATUS } from '../src/js/core/constants.js';

const DAY = 86400000;
const NOW = Date.now();
const VALID_UNTIL = NOW + 365 * DAY;
const ISSUED_AT = NOW - 30 * DAY;

const mkBatch = (overrides = {}) => ({
  batchId: 'PB202612110001',
  productId: 'p-1004',
  specId: 's-25kg',
  title: '五常大米',
  specLabel: '25kg',
  qty: 10,
  status: 'done',
  goodQty: 8,
  defectQty: 2,
  restockedQty: 8,
  ...overrides,
});
const fullCert = {
  certNo: 'Q20261211-001',
  issuer: '黑龙江省粮食质量监督检验站',
  issuedAt: ISSUED_AT,
  validUntil: VALID_UNTIL,
  conclusion: '合格',
  fileName: '批次合格证明.pdf',
};

group('纯函数 · 上架状态机派生（deriveBatchListing）');

it('未完工批次：sellableQty=0、listing=null（还没进入销售环节）', () => {
  const derived = deriveBatchListing(mkBatch({ status: 'running', goodQty: null, defectQty: null, restockedQty: null }), NOW);
  assert.equal(derived.sellableQty, 0);
  assert.equal(derived.listing, null);
  assert.equal(listingStatusLabel(derived.listing), '待完工');
});

it('完工但缺货号/证明：pending-cert（可售量已派生，但不可上架）', () => {
  const derived = deriveBatchListing(mkBatch(), NOW);
  assert.equal(derived.sellableQty, 8, 'sellableQty 必须 = 入库良品数');
  assert.equal(derived.listing, LISTING_STATUS.pendingCert);
  assert.equal(derived.certValid, false);
});

it('资料齐全但未显式上架：仍是 pending-cert（显式确认口径，见 docs/15 §7.3）', () => {
  const derived = deriveBatchListing(mkBatch({ lotNo: 'LOT-1', cert: fullCert }), NOW);
  assert.equal(derived.certValid, true);
  assert.equal(derived.listing, LISTING_STATUS.pendingCert, '录完资料不等于自动开卖');
});

it('已上架 + 资料有效：on-sale；证明过期后回落到 pending-cert', () => {
  const live = deriveBatchListing(mkBatch({ lotNo: 'LOT-1', cert: fullCert, listing: LISTING_STATUS.onSale }), NOW);
  assert.equal(live.listing, LISTING_STATUS.onSale);
  const expired = deriveBatchListing(mkBatch({
    lotNo: 'LOT-1', cert: { ...fullCert, validUntil: NOW - 10 * DAY }, listing: LISTING_STATUS.onSale,
  }), NOW);
  assert.equal(expired.certExpired, true);
  assert.equal(expired.listing, LISTING_STATUS.pendingCert, '证明过期必须下架');
});

it('售满 = soldQty >= sellableQty → sold-out（终态，换批次才恢复）', () => {
  const soldOut = deriveBatchListing(mkBatch({ lotNo: 'LOT-1', cert: fullCert, listing: LISTING_STATUS.onSale, soldQty: 8 }), NOW);
  assert.equal(soldOut.listing, LISTING_STATUS.soldOut);
  assert.equal(withBatchListing(mkBatch({ soldQty: 8 }), NOW).listing, LISTING_STATUS.soldOut);
  // sellableQty=0 时不算售罄，仍是 pending-cert（没有货可卖）
  const zero = deriveBatchListing(mkBatch({ goodQty: 0, restockedQty: 0, soldQty: 0 }), NOW);
  assert.equal(zero.listing, LISTING_STATUS.pendingCert);
});

group('纯函数 · 货号 / 证明 / 参数校验');

it('货号重复判定：同 productId+specId 才冲突，且忽略大小写与空白', () => {
  const self = { batchId: 'PB-A', productId: 'p-1', specId: 's-1', lotNo: 'LOT-2026' };
  const other = { batchId: 'PB-B', productId: 'p-1', specId: 's-1', lotNo: '  lot-2026  ' };
  const otherSpec = { batchId: 'PB-C', productId: 'p-1', specId: 's-2', lotNo: 'LOT-2026' };
  const otherProduct = { batchId: 'PB-D', productId: 'p-2', specId: 's-1', lotNo: 'LOT-2026' };
  assert.equal(findLotDuplicate([self, other], self, 'LOT-2026'), other, '同规格不同大小写必须判重');
  assert.equal(findLotDuplicate([self, otherSpec, otherProduct], self, 'LOT-2026'), null, '不同规格/商品不算重复');
  assert.equal(findLotDuplicate([self], self, ''), null, '空货号不参与判重');
});

it('证明完整性：六个字段缺一不可，缺哪个报哪个', () => {
  assert.equal(certCompleteError(normalizeCert(fullCert)), null, '完整证明应通过');
  for (const key of ['certNo', 'issuer', 'issuedAt', 'validUntil', 'conclusion', 'fileName']) {
    const broken = normalizeCert({ ...fullCert, [key]: '' });
    const error = certCompleteError(broken);
    assert.ok(error, '缺少 ' + key + ' 必须报错');
    assert.equal(error.field, key, '缺 ' + key + ' 应报 field=' + key + '，实际 ' + error.field);
  }
  assert.ok(certCompleteError(null), '没有证明必须报错');
});

it('证明过期判定：validUntil 当天仍有效，缺字段视为过期', () => {
  assert.equal(certIsExpired({ validUntil: NOW }, NOW), false, '当天有效');
  assert.equal(certIsExpired({ validUntil: NOW - 2 * DAY }, NOW), true);
  assert.equal(certIsExpired({}, NOW), true, '缺有效期视为过期');
});

it('证明附件只留文件名：data: / base64 / 非白名单扩展名一律被校验层拒绝', () => {
  assert.equal(normalizeCertFileName('批次合格证明-LOT-001.pdf'), '批次合格证明-LOT-001.pdf');
  assert.equal(normalizeCertFileName('C:\\Users\\a\\证明.PDF'), '证明.PDF', '只保留 basename');
  // normalizeCertFileName 只做 basename 归一（按设计不管内容），安全边界在 certFileNameError：
  // data:xxx/pdf;base64,... 会被切成 'pdf;base64,...' 作为「文件名」，随即被扩展名/内容检查拒绝。
  const dataUriName = normalizeCertFileName('data:application/pdf;base64,JVBERi0xLjQ=');
  const dataUriCert = normalizeCert({ ...fullCert, fileName: 'data:application/pdf;base64,JVBERi0xLjQ=' });
  assert.ok(certCompleteError(dataUriCert), 'data URI 附件必须判为证明不完整（实际归一后：' + dataUriName + '）');
  assert.equal(normalizeCertFileName('证明.exe'), '证明.exe');
  assert.ok(certCompleteError(normalizeCert({ ...fullCert, fileName: '证明.exe' })), '非白名单扩展名必须被拒');
  assert.ok(certCompleteError(normalizeCert({ ...fullCert, fileName: ';base64,AAAA=png' })), 'base64 内容必须被拒');
});

it('上架前的证明闸门：**完全没有证明** → CERT_REQUIRED（不能因为"没证明"就报成过期）', () => {
  // 这条单独立出来是因为 M2 变异测试抓到过：只在 saveBatchCert 里测缺字段，测不到 publishBatch 的证明闸门。
  const noCert = mkBatch({ lotNo: 'LOT-NOCERT' });
  assert.equal(deriveBatchListing(noCert, NOW).listing, LISTING_STATUS.pendingCert);
  assert.equal(certCompleteError(normalizeCert(noCert.cert)).field, 'cert');
});

it('参数归一与分组：整行空行被丢弃、group/label 缺失由校验层拒绝、分组保持首现顺序', () => {
  const params = normalizeProductParams([
    { group: '基础参数', label: '品牌', value: '十月稻田', filterable: true, key: 'brand' },
    { group: '规格参数', label: '净含量', value: '5kg' },
    { group: '', label: '', value: '' },
    { group: '基础参数', label: '产地', value: '五常', filterable: 'yes' },
  ]);
  assert.deepEqual(params.map((row) => row.label), ['品牌', '净含量', '产地'], '整行为空的行必须被丢弃');
  assert.equal(params[2].filterable, undefined, 'filterable 非布尔真值不保留');
  const groups = groupProductParams(params);
  assert.deepEqual(groups.map((item) => item.group), ['基础参数', '规格参数'], '分组顺序按首次出现');
  assert.equal(groups[0].rows.length, 2);
  assert.deepEqual(validateProductParams(params), null, '合法参数表应通过');
  assert.ok(validateProductParams([]), '空参数表必须被拒');
  // 组名 / 标签缺失：归一保留（便于页面回显），由校验层拒绝
  assert.equal(validateProductParams([{ group: '', label: '缺组名', value: 'x' }]).field, 'group');
  assert.equal(validateProductParams([{ group: '基础参数', label: '', value: 'x' }]).field, 'label');
  assert.equal(validateProductParams([
    { group: '基础参数', label: '品牌', value: 'A' },
    { group: '基础参数', label: '品牌', value: 'B' },
  ]).field, 'label', '同组内标签重复必须被拒');
});

it('执行标准归一：三项都允许空，空国标要能识别出来', () => {
  assert.deepEqual(normalizeProductStandards({ national: 'GB/T 19266-2008', quality: '一级', extra: '' }),
    { national: 'GB/T 19266-2008', quality: '一级', extra: '' });
  assert.equal(standardsNationalEmpty({ national: '', quality: 'x', extra: '' }), true);
  assert.equal(standardsNationalEmpty({ national: 'GB 19302' }), false);
});

/* ==================== 数据层 ==================== */

group('数据层 · CR-05 批次证明状态机');

function createFakeStorage() {
  const backing = new Map();
  return {
    backing,
    get length() { return backing.size; },
    key: (i) => Array.from(backing.keys())[i] ?? null,
    getItem: (k) => (backing.has(k) ? backing.get(k) : null),
    setItem: (k, v) => { backing.set(k, String(v)); },
    removeItem: (k) => { backing.delete(k); },
    clear: () => backing.clear(),
  };
}

const fakeLocal = createFakeStorage();
globalThis.localStorage = fakeLocal;
globalThis.sessionStorage = createFakeStorage();
console.warn = () => {};

const mockApiModule = await import('../src/js/api/mock-api.js');
const api = mockApiModule.default;
mockApiModule.setNetworkDelay(0, 1);
const productionApi = (await import('../src/js/api/production-api.js')).default;
const adminApi = (await import('../src/js/api/product-admin-api.js')).default;
const { local: localStore } = await import('../src/js/api/storage.js');

const PHONE_FACTORY = '13700137000';
const PHONE_A = '13800138000';
const PHONE_B = '13900139000';
const read = (key) => localStore.get(key, []);
const readBatches = () => read('sxg:factory:batches');
const readBatchById = (id) => readBatches().find((item) => item.batchId === id);
const batchIdOf = (batch) => batch && batch.batchId;

let daySlot = 0;
const nextAt = () => Date.now() - 90 * DAY + (daySlot += 1) * DAY;

async function freshEnv(phone = PHONE_FACTORY, { asFactory = true } = {}) {
  fakeLocal.clear();
  globalThis.sessionStorage.clear();
  mockApiModule.setNetworkDelay(0, 1);
  const seed = api.bootstrap();
  assert.equal(seed.seeded, true, '首次启动必须完成种子化');
  const login = await api.loginByPassword({ phone, password: 'Sxg12345', remember: true });
  assert.equal(login.ok, true, '演示账号应可登录：' + (login.error && login.error.message));
  if (asFactory) {
    const role = await api.setUserRole('factory');
    assert.equal(role.ok, true, '切换生产经理失败');
  }
  return login;
}
async function loginAs(phone, role) {
  const result = await api.loginByPassword({ phone, password: 'Sxg12345', remember: true });
  assert.equal(result.ok, true, phone + ' 应可登录：' + (result.error && result.error.message));
  if (role) await api.setUserRole(role);
  return result;
}
const stockSum = () => read('sxg:products').reduce((sum, item) => sum + (Number(item.stock) || 0), 0);

/** 目录里没有被任何现有订单占用的 (商品, 规格) —— 避免与种子订单合并 */
function unusedPair() {
  const used = new Set();
  for (const key of [...fakeLocal.backing.keys()]) {
    if (!key.startsWith('sxg:orders:')) continue;
    for (const order of JSON.parse(fakeLocal.backing.get(key))) {
      for (const item of order.items || []) used.add(item.productId + '#' + item.specId);
    }
  }
  const products = read('sxg:products');
  for (const product of products) {
    for (const spec of product.specs || []) {
      if (!used.has(product.id + '#' + spec.id)) return { productId: product.id, specId: spec.id, label: spec.label };
    }
  }
  throw new Error('目录里找不到未被占用的商品规格');
}

async function seedOrder(phone, pair, qty, planId) {
  await loginAs(phone);
  const created = await api.createOrderFromPlan({
    items: [{ productId: pair.productId, specId: pair.specId, qty }],
    source: { planId, planName: 'CR-05 用例' },
    at: nextAt(),
  });
  assert.equal(created.ok, true, '造订单失败：' + (created.error && created.error.message));
  return created.data.order;
}

/** 造一条 running 批次（走 API），返回批次 */
async function makeRunningBatch(pair, qty, planId) {
  await seedOrder(PHONE_A, pair, qty, planId);
  await loginAs(PHONE_FACTORY, 'factory');
  await productionApi.ingestOrders();
  const generated = await productionApi.generateTasks();
  const batch = generated.data.batches.find((item) => item.productId === pair.productId && item.specId === pair.specId);
  assert.ok(batch, '必须生成 ' + pair.productId + '/' + pair.specId + ' 的批次，实际 '
    + JSON.stringify(generated.data.batches.map((i) => i.productId + '/' + i.specId + '×' + i.qty)));
  assert.equal(batch.qty, qty, '批次数量必须等于订单数量（该组合不得被别的订单合并）');
  const started = await productionApi.startBatch(batch.batchId);
  assert.equal(started.ok, true, started.error && started.error.message);
  return readBatchById(batch.batchId);
}

let pairA = null;
let pairB = null;
let oneShotId = '';
let splitId = '';
let otherBatchId = '';

await itAsync('① 一次性完工：sellableQty === 良品数，且初始为 pending-cert', async () => {
  await freshEnv();
  await productionApi.clearFactoryData();
  pairA = unusedPair();
  const batch = await makeRunningBatch(pairA, 10, 'PL-CR05-A');
  oneShotId = batch.batchId;
  const done = await productionApi.completeBatch(oneShotId, { goodQty: 7, defectQty: 3 });
  assert.equal(done.ok, true, done.error && done.error.message);
  const stored = readBatchById(oneShotId);
  assert.equal(stored.status, 'done');
  assert.equal(stored.goodQty, 7);
  assert.equal(stored.restockedQty, 7);
  assert.equal(stored.sellableQty, 7, 'sellableQty 必须 = 良品数（不是 qty 10）');
  assert.equal(stored.soldQty, 0);
  assert.equal(stored.listing, LISTING_STATUS.pendingCert, '缺货号/证明 → pending-cert');
  console.log('    · 一次性完工：qty=10 / 良 7 / 不良 3 → sellableQty=' + stored.sellableQty + ' listing=' + stored.listing);
});

await itAsync('② 分批报工后结批：sellableQty === **累计**良品数（不是本次追加数）', async () => {
  const pair = unusedPair();
  const batch = await makeRunningBatch(pair, 10, 'PL-CR05-B');
  splitId = batch.batchId;
  // 第一次 4 良 + 1 不良；第二次 2 良；结批时再追加 3 良（合计良 9 / 不良 1）
  assert.equal((await productionApi.reportBatch(splitId, { goodQty: 4, defectQty: 1 })).ok, true);
  assert.equal((await productionApi.reportBatch(splitId, { goodQty: 2, defectQty: 0 })).ok, true);
  const before = readBatchById(splitId);
  assert.equal(before.listing == null, true, '未完工批次不得有上架状态（原始存储里可能还没有该字段）');
  assert.equal(Number(before.sellableQty) || 0, 0, '未完工批次可售量为 0');
  const done = await productionApi.completeBatch(splitId, { goodQty: 3, defectQty: 0 });
  assert.equal(done.ok, true, done.error && done.error.message);
  const stored = readBatchById(splitId);
  assert.equal(stored.status, 'done');
  assert.equal(stored.goodQty, 9, '结批后 goodQty = 草稿累计 6 + 本次 3');
  assert.equal(stored.defectQty, 1);
  assert.equal(stored.restockedQty, 9);
  assert.equal(stored.sellableQty, 9, '分批结批的 sellableQty 必须 = 累计良品 9（不是 3）');
  assert.notEqual(stored.sellableQty, stored.goodQty - 6, '不得只取本次追加数');
  assert.equal(stored.listing, LISTING_STATUS.pendingCert);
  console.log('    · 分批结批：良品累计 ' + stored.goodQty + ' → sellableQty=' + stored.sellableQty);
});

await itAsync('③ 状态机：录货号+证明 → 仍需显式上架 → on-sale → 售满 → sold-out', async () => {
  await loginAs(PHONE_FACTORY, 'factory');
  let step = await adminApi.saveBatchLot(oneShotId, { lotNo: 'LOT-CR05-001' });
  assert.equal(step.ok, true, step.error && step.error.message);
  assert.equal(readBatchById(oneShotId).listing, LISTING_STATUS.pendingCert, '只有货号还不能上架');
  step = await adminApi.saveBatchCert(oneShotId, {
    certNo: 'Q-CR05-001', issuer: '黑龙江省粮食质量监督检验站',
    issuedAt: new Date(ISSUED_AT).toISOString().slice(0, 10),
    validUntil: new Date(VALID_UNTIL).toISOString().slice(0, 10),
    conclusion: '合格', fileName: '批次合格证明-LOT-CR05-001.pdf',
  });
  assert.equal(step.ok, true, step.error && step.error.message);
  assert.equal(readBatchById(oneShotId).listing, LISTING_STATUS.pendingCert, '资料齐了也要等人工上架');
  const published = await adminApi.publishBatch(oneShotId);
  assert.equal(published.ok, true, published.error && published.error.message);
  let stored = readBatchById(oneShotId);
  assert.equal(stored.listing, LISTING_STATUS.onSale);
  assert.equal(stored.sellableQty, 7);
  // 售出 2 件 → 仍 on-sale，soldQty 累加
  const sale = await adminApi.recordBatchSale(oneShotId, 2);
  assert.equal(sale.ok, true, sale.error && sale.error.message);
  stored = readBatchById(oneShotId);
  assert.equal(stored.soldQty, 2);
  assert.equal(stored.listing, LISTING_STATUS.onSale);
  // 售满 → sold-out
  const rest = await adminApi.recordBatchSale(oneShotId, 5);
  assert.equal(rest.ok, true, rest.error && rest.error.message);
  stored = readBatchById(oneShotId);
  assert.equal(stored.soldQty, 7);
  assert.equal(stored.listing, LISTING_STATUS.soldOut, '售满必须自动置 sold-out');
  assert.equal(rest.data.soldOut, true);
  // 售罄后：不能再卖、不能重复上架
  const afterSoldOut = await adminApi.recordBatchSale(oneShotId, 1);
  assert.equal(afterSoldOut.ok, false, '售罄后不得继续卖');
  assert.equal(afterSoldOut.error.code, 'NOTHING_TO_SELL');
  const republish = await adminApi.publishBatch(oneShotId);
  assert.equal(republish.ok, false, '售罄批次不得重新上架');
  assert.equal(republish.error.code, 'NOTHING_TO_SELL');
});

await itAsync('④ 货号唯一：同 productId+specId 下重复（含大小写）被拒，跨规格不冲突', async () => {
  await loginAs(PHONE_FACTORY, 'factory');
  // 再造一条**同商品同规格**的批次（第一条已 done，所以会生成新批次而不是合并）
  const second = await makeRunningBatch(pairA, 4, 'PL-CR05-A2');
  await productionApi.completeBatch(second.batchId, { goodQty: 4, defectQty: 0 });
  assert.ok(batchIdOf(second) !== oneShotId, '必须是一条新批次');
  const dup = await adminApi.saveBatchLot(second.batchId, { lotNo: '  lot-cr05-001 ' });
  assert.equal(dup.ok, false, '同规格重复货号（大小写不同）必须被拒');
  assert.equal(dup.error.code, 'LOT_DUPLICATE');
  // 不同商品/规格用同一个货号 → 允许
  pairB = unusedPair();
  const other = await makeRunningBatch(pairB, 3, 'PL-CR05-B2');
  await productionApi.completeBatch(other.batchId, { goodQty: 3, defectQty: 0 });
  otherBatchId = other.batchId;
  const cross = await adminApi.saveBatchLot(other.batchId, { lotNo: 'LOT-CR05-001' });
  assert.equal(cross.ok, true, '不同规格可以复用同一货号：' + (cross.error && cross.error.message));
  // 货号格式非法 → 被拒
  const bad = await adminApi.saveBatchLot(other.batchId, { lotNo: '  ' });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, 'LOT_REQUIRED');
});

await itAsync('⑤ 证明校验：缺字段 → CERT_REQUIRED；已过期 → 上架 CERT_EXPIRED；附件不得是 data URI', async () => {
  await loginAs(PHONE_FACTORY, 'factory');
  const second = readBatches().find((item) => item.productId === pairA.productId && item.specId === pairA.specId && item.batchId !== oneShotId);
  assert.ok(second, '前置：需要第二条同规格批次');
  // 上架前置：先给这条批次一个唯一货号（否则 publishBatch 会先报 LOT_REQUIRED，测不到证明分支）
  const lot = await adminApi.saveBatchLot(second.batchId, { lotNo: 'LOT-CR05-002' });
  assert.equal(lot.ok, true, lot.error && lot.error.message);
  // 上架闸门①：有货号但**完全没有证明** → CERT_REQUIRED（不是「过期」）
  const noCertPublish = await adminApi.publishBatch(otherBatchId);
  assert.equal(noCertPublish.ok, false, '没有证明不得上架');
  assert.equal(noCertPublish.error.code, 'CERT_REQUIRED', '没证明应报 CERT_REQUIRED，实际 ' + noCertPublish.error.code);
  // 上架闸门②：连货号都没有 → LOT_REQUIRED
  const noLotPublish = await adminApi.publishBatch(splitId);
  assert.equal(noLotPublish.ok, false, '没有货号不得上架');
  assert.equal(noLotPublish.error.code, 'LOT_REQUIRED');
  const missing = await adminApi.saveBatchCert(second.batchId, {
    certNo: '', issuer: '某检测站', issuedAt: '2026-01-01', validUntil: '2099-01-01', conclusion: '合格', fileName: 'a.pdf',
  });
  assert.equal(missing.ok, false, '缺证明编号必须被拒');
  assert.equal(missing.error.code, 'CERT_REQUIRED');
  assert.equal(missing.error.field, 'certNo');
  const dataUri = await adminApi.saveBatchCert(second.batchId, {
    certNo: 'Q-X', issuer: '某检测站', issuedAt: '2026-01-01', validUntil: '2099-01-01', conclusion: '合格',
    fileName: 'data:application/pdf;base64,JVBERi0xLjQK',
  });
  assert.equal(dataUri.ok, false, 'data URI 附件必须被拒');
  assert.equal(dataUri.error.code, 'CERT_REQUIRED');
  // 过期证明：允许存档（ok:true, expired:true），但上架必须被拒
  const archived = await adminApi.saveBatchCert(second.batchId, {
    certNo: 'Q-OLD', issuer: '某检测站', issuedAt: '2019-01-01', validUntil: '2020-01-01', conclusion: '合格', fileName: 'old.pdf',
  });
  assert.equal(archived.ok, true, '历史证明允许存档');
  assert.equal(archived.data.expired, true);
  assert.equal(readBatchById(second.batchId).listing, LISTING_STATUS.pendingCert);
  const publish = await adminApi.publishBatch(second.batchId);
  assert.equal(publish.ok, false, '过期证明不得上架');
  assert.equal(publish.error.code, 'CERT_EXPIRED');
  // 有效期早于签发日期 → 录入阶段就被拒
  const reversed = await adminApi.saveBatchCert(second.batchId, {
    certNo: 'Q-REV', issuer: '某检测站', issuedAt: '2026-06-01', validUntil: '2026-01-01', conclusion: '合格', fileName: 'rev.pdf',
  });
  assert.equal(reversed.ok, false);
  assert.equal(reversed.error.code, 'CERT_REQUIRED');
});

await itAsync('⑥ 超卖防护：一次超量被拒且零改动；恰好卖完置 sold-out；售罄后再卖被拒', async () => {
  await loginAs(PHONE_FACTORY, 'factory');
  const pair = unusedPair();
  const batch = await makeRunningBatch(pair, 6, 'PL-CR05-OVERSALE');
  await productionApi.completeBatch(batch.batchId, { goodQty: 6, defectQty: 0 });
  await adminApi.saveBatchLot(batch.batchId, { lotNo: 'LOT-OVER-001' });
  await adminApi.saveBatchCert(batch.batchId, {
    certNo: 'Q-OVER-001', issuer: '某检测站', issuedAt: '2026-01-01', validUntil: '2099-01-01', conclusion: '合格', fileName: 'ok.pdf',
  });
  assert.equal((await adminApi.publishBatch(batch.batchId)).ok, true);
  const before = JSON.stringify(readBatches());
  const over = await adminApi.recordBatchSale(batch.batchId, 7);
  assert.equal(over.ok, false, '卖出 7 件（可售 6）必须被拒');
  assert.equal(over.error.code, 'QTY_STOCK');
  assert.equal(JSON.stringify(readBatches()), before, '被拒的售卖不得改动任何批次');
  const exact = await adminApi.recordBatchSale(batch.batchId, 6);
  assert.equal(exact.ok, true, exact.error && exact.error.message);
  assert.equal(readBatchById(batch.batchId).soldQty, 6);
  assert.equal(readBatchById(batch.batchId).listing, LISTING_STATUS.soldOut);
  const after = await adminApi.recordBatchSale(batch.batchId, 1);
  assert.equal(after.ok, false, '售罄后不得超卖');
  assert.equal(after.error.code, 'NOTHING_TO_SELL');
  // 未在售批次不能卖
  const notOnSale = await adminApi.recordBatchSale(splitId, 1);
  assert.equal(notOnSale.ok, false, 'pending-cert 批次不能卖');
  assert.equal(notOnSale.error.code, 'NOTHING_TO_SELL');
});

await itAsync('⑦ localStorage 全量 JSON 不得出现二进制 / data: / base64', async () => {
  const hits = [];
  for (const [key, raw] of fakeLocal.backing.entries()) {
    const text = String(raw);
    if (/data:application|data:image|;base64,/i.test(text)) hits.push(key + '（data:/base64 字样）');
    const longB64 = text.match(/[A-Za-z0-9+/]{200,}={0,2}/g);
    if (longB64) hits.push(key + '（疑似大段 base64，长度 ' + longB64[0].length + '）');
  }
  assert.deepEqual(hits, [], '存储里不得出现二进制内容：' + hits.join('； '));
  // 正向证明：证明只留了结构化字段 + 文件名
  const batch = readBatchById(oneShotId);
  assert.deepEqual(Object.keys(batch.cert).sort(),
    ['certNo', 'conclusion', 'fileName', 'issuedAt', 'issuer', 'uploadedAt', 'validUntil'], 'cert 必须是 7 个白名单字段');
  assert.equal(batch.cert.fileName, '批次合格证明-LOT-CR05-001.pdf');
  assert.equal(JSON.stringify(batch.cert).includes('base64'), false);
});

await itAsync('⑧ 向后兼容：无 params 的老商品 / 无 cert+listing 的老批次不炸，按「无在售批次」处理', async () => {
  await loginAs(PHONE_FACTORY, 'factory');
  // 老商品：清掉 params/standards，listProductsForAdmin 必须回退而不是报错
  const products = read('sxg:products');
  const oldProductId = 'p-1002';
  localStore.set('sxg:products', products.map((item) => (item.id === oldProductId
    ? { ...item, params: undefined, standards: undefined } : item)));
  const listed = await adminApi.listProductsForAdmin();
  assert.equal(listed.ok, true, listed.error && listed.error.message);
  const oldCard = listed.data.products.find((item) => item.productId === oldProductId);
  assert.ok(oldCard, '老商品必须出现在列表里');
  assert.equal(oldCard.paramsFallback, true, '无自定义 params 的商品应标记回退态');
  assert.deepEqual(oldCard.params, [], '回退态不给可编辑行');
  // 老批次：抹掉 CR-05 字段，仍应被归一为 pending-cert（而不是崩溃或变成 on-sale）
  const batch = readBatches().find((item) => item.status === 'done');
  const stripped = readBatches().map((item) => (item.batchId === batch.batchId
    ? { ...item, lotNo: undefined, cert: undefined, listing: undefined, sellableQty: undefined, soldQty: undefined } : item));
  localStore.set('sxg:factory:batches', stripped);
  const after = await adminApi.listProductsForAdmin();
  assert.equal(after.ok, true, '老批次不得让列表接口报错');
  // ⚠ CR05-DOMAIN-WRITE-01 之后，派生字段**不再落库**（读路径纯计算）：
  //   所以断言必须查「读视图」，不能查存储 —— 存储里本来就不该有 listing/sellableQty。
  const rawRestored = readBatchById(batch.batchId);
  assert.equal(rawRestored.listing, undefined, '读路径不得把派生字段写回存储（存储里应仍是 undefined）');
  const viewRestored = (after.data.products
    .flatMap((card) => (card.groups || []).flatMap((group) => group.batches || []))
    .find((item) => item.batchId === batch.batchId)) || null;
  assert.ok(viewRestored, '老批次必须出现在商品管理列表的批次视图里');
  assert.equal(viewRestored.listing, LISTING_STATUS.pendingCert, '老批次在**读视图**里应归一为 pending-cert');
  assert.equal(viewRestored.sellableQty, Number(rawRestored.restockedQty || rawRestored.goodQty), '读视图的可售量按良品数现算');
  assert.equal(viewRestored.soldQty, 0);
  // 「无在售批次」→ 不能卖
  const sale = await adminApi.recordBatchSale(batch.batchId, 1);
  assert.equal(sale.ok, false);
  assert.equal(sale.error.code, 'NOTHING_TO_SELL');
});

await itAsync('⑨ 权限：买家调 B 端接口一律 FORBIDDEN，且批次数据逐字节不变', async () => {
  const batchesBefore = JSON.stringify(readBatches());
  const productsBefore = JSON.stringify(read('sxg:products'));
  await loginAs(PHONE_A, 'shopper');
  const calls = [
    ['listProductsForAdmin', () => adminApi.listProductsForAdmin()],
    ['saveProductProfile', () => adminApi.saveProductProfile('p-1004', { params: [{ group: 'x', label: 'y', value: 'z' }] })],
    ['saveBatchLot', () => adminApi.saveBatchLot(oneShotId, { lotNo: 'HACK-1' })],
    ['saveBatchCert', () => adminApi.saveBatchCert(oneShotId, { certNo: 'H', issuer: 'H', issuedAt: '2026-01-01', validUntil: '2099-01-01', conclusion: '合格', fileName: 'h.pdf' })],
    ['publishBatch', () => adminApi.publishBatch(oneShotId)],
    ['recordBatchSale', () => adminApi.recordBatchSale(oneShotId, 1)],
    ['adminTodoList', () => adminApi.adminTodoList()],
  ];
  for (const [name, call] of calls) {
    const result = await call();
    assert.equal(result.ok, false, name + ' 买家调用必须失败');
    assert.equal(result.error.code, 'FORBIDDEN', name + ' 必须返回 FORBIDDEN，实际 ' + result.error.code);
    assert.equal(result.data, null, name + ' 失败不得下发数据');
  }
  assert.equal(JSON.stringify(readBatches()), batchesBefore, '买家调用后批次必须逐字节不变');
  assert.equal(JSON.stringify(read('sxg:products')), productsBefore, '买家调用后商品资料必须逐字节不变');
});

await itAsync('⑩ B 端待办闭环：pending-cert 进待办并写明缺什么 → 上架后消失 → 售罄后商品进「已售罄」待办', async () => {
  await loginAs(PHONE_FACTORY, 'factory');
  // 造一条新的 pending-cert 批次（缺货号 + 缺证明）
  const pair = unusedPair();
  const batch = await makeRunningBatch(pair, 5, 'PL-CR05-TODO');
  await productionApi.completeBatch(batch.batchId, { goodQty: 5, defectQty: 0 });
  let todo = await adminApi.adminTodoList();
  assert.equal(todo.ok, true, todo.error && todo.error.message);
  let item = todo.data.pendingCert.find((entry) => entry.batchId === batch.batchId);
  assert.ok(item, 'pending-cert 批次必须出现在待办里');
  assert.ok(item.missing.length >= 2, '缺货号 + 缺证明必须都写进 missing，实际 ' + JSON.stringify(item.missing));
  assert.ok(item.text && item.text.length > 0, '待办必须有文案');
  // 补齐资料 → 仍是 pending-cert（显式上架口径）→ 待办里还在（missing 清空）
  await adminApi.saveBatchLot(batch.batchId, { lotNo: 'LOT-TODO-001' });
  await adminApi.saveBatchCert(batch.batchId, {
    certNo: 'Q-TODO-001', issuer: '某检测站', issuedAt: '2026-01-01', validUntil: '2099-01-01', conclusion: '合格', fileName: 'todo.pdf',
  });
  todo = await adminApi.adminTodoList();
  item = todo.data.pendingCert.find((entry) => entry.batchId === batch.batchId);
  assert.ok(item, '资料齐了但未上架，仍应在待办里');
  assert.deepEqual(item.missing, [], '资料补齐后 missing 必须为空');
  // 上架 → 从待办消失
  assert.equal((await adminApi.publishBatch(batch.batchId)).ok, true);
  todo = await adminApi.adminTodoList();
  assert.equal(todo.data.pendingCert.some((entry) => entry.batchId === batch.batchId), false, '上架后必须离开待办');
  // 售罄 → 商品进 soldOut 待办
  assert.equal((await adminApi.recordBatchSale(batch.batchId, 5)).ok, true);
  todo = await adminApi.adminTodoList();
  const soldOutItem = todo.data.soldOut.find((entry) => entry.productId === pair.productId && entry.specId === pair.specId);
  assert.ok(soldOutItem, '售罄后商品必须进「已售罄」待办');
  assert.ok(soldOutItem.text && soldOutItem.text.length > 0);
  console.log('    · 待办闭环：pending-cert ' + todo.data.pendingCert.length + ' 条 / 售罄商品 ' + todo.data.soldOut.length + ' 条');
});

group('静态自查 · 测试冻结已解除（防止设计再次被测试钉死）');

it('validate.mjs 不得把路由数/参数行数钉死（只拦"等值锁死"，放过"回退口径 + 下界"）', () => {
  const source = readFileSync(new URL('./validate.mjs', import.meta.url), 'utf8');

  // ① 路由数：必须写成下界（>= N），禁止等值（=== N / assert.equal(..., N)）。
  //    16 → 17 → 21 已改过两次，每次都被迫回来改测试 —— 这就是等值断言的代价。
  const routeEqual = [
    /ROUTE_TABLE\.length\s*===\s*\d+/,
    /assert\.(?:equal|strictEqual)\s*\(\s*ROUTE_TABLE\.length\s*,\s*\d+/,
  ].filter((pattern) => pattern.test(source));
  assert.deepEqual(routeEqual.map(String), [], '路由数被写成等值断言（应改为下界）：' + routeEqual.map(String).join('； '));
  assert.ok(/ROUTE_TABLE\.length >= 17/.test(source), '路由数应写成下界断言（>= 17）');

  // ② 参数行数：禁止"派生结果恒等于某个数"（params.length === N），
  //    但**允许**「老商品回退口径」写成等值 —— 前提是同一文件里同时存在「结构化 ≥9 行」的下界。
  const paramsStrictEqual = [/params\.length\s*===\s*\d+/].filter((pattern) => pattern.test(source));
  assert.deepEqual(paramsStrictEqual.map(String), [], '参数行数被写成 === 等值（应改为"回退 == 7 / 结构化 >= 9"）：' + paramsStrictEqual.map(String).join('； '));
  const paramsEqualAssertions = [...source.matchAll(/assert\.(?:equal|strictEqual)\s*\(\s*([\w.$\[\]]*params\.length)\s*,\s*(\d+)/g)]
    .map((match) => ({ expr: match[1], value: Number(match[2]) }));
  const illegal = paramsEqualAssertions.filter((item) => item.value !== 7);
  assert.deepEqual(illegal.map((item) => item.expr + '=' + item.value), [],
    '参数行数的等值断言只能是"回退 7 行"，其它数值会再次冻结设计：' + illegal.map((item) => item.expr + '=' + item.value).join('； '));
  assert.ok(/params\.length >= 9/.test(source), '应有「结构化参数 ≥9 行」的下界口径（否则"回退 7 行"就变成了上限）');
});

group('数据层 · 买家侧（第二步）：双域批次 / 扣减 / 超卖 / 预定 / legacy');

const { STORAGE_KEYS, storageKey } = await import('../src/js/core/constants.js');
const { SALE_MODE, pickSaleBatch, saleStateOf } = await import('../src/js/core/domain.js');
const planApi = (await import('../src/js/api/plan-api.js')).default;

const BUYER_ID = 'u-' + PHONE_A;
const RECEIVER = { name: '测试收货人', phone: PHONE_A, address: '上海市浦东新区测试路 1 号' };
const saleBatches = () => read(STORAGE_KEYS.saleBatches);
const saleBatchById = (id) => saleBatches().find((item) => item.batchId === id);
const productById = (id) => read('sxg:products').find((item) => item.id === id);
const saleViewOf = async (productId) => {
  const detail = await api.getProductDetail(productId);
  assert.equal(detail.ok, true, 'getProductDetail 失败：' + (detail.error && detail.error.message));
  return detail.data.product.sale || {};
};
/** 走真实链路加购 + 下单（收货人必须显式传：createOrder 不接受"保存的收货人"兜底） */
async function buyViaCart(productId, specId, qty) {
  const add = await api.addToCart({ productId, specId, qty });
  if (!add.ok) return { ok: false, add, order: null };
  const order = await api.createOrder({ receiver: RECEIVER });
  return { ok: order.ok, add, order };
}

await itAsync('① 种子销售批次：78 条、每规格 1 条、按商品聚合 sellableQty 严格 === product.stock', async () => {
  await freshEnv(PHONE_A, { asFactory: false });
  const batches = saleBatches();
  const products = read('sxg:products');
  const specTotal = products.reduce((sum, item) => sum + ((item.specs || []).length), 0);
  assert.equal(batches.length, 78, '种子销售批次应为 78 条（旧 18 商品 36 条 + 工业品 8×3 规格 24 条 + 新增两类 6×3 规格 18 条），实际 ' + batches.length);
  assert.equal(batches.length, specTotal, '必须是「每规格 1 条」：批次 ' + batches.length + ' vs 规格 ' + specTotal);

  const perProduct = new Map();
  for (const batch of batches) perProduct.set(batch.productId, (perProduct.get(batch.productId) || 0) + Number(batch.sellableQty || 0));
  const bad = products
    .filter((product) => (perProduct.get(product.id) || 0) !== Number(product.stock || 0))
    .map((product) => product.id + ': stock=' + product.stock + ' sellable=' + (perProduct.get(product.id) || 0));
  assert.deepEqual(bad, [], '库存守恒被打破：' + bad.join('； '));

  const lotNos = batches.map((batch) => batch.lotNo);
  assert.equal(new Set(lotNos).size, lotNos.length, '批次货号必须唯一');
  const certNos = batches.map((batch) => (batch.cert || {}).certNo);
  assert.equal(new Set(certNos).size, certNos.length, '证明编号必须唯一');
  for (const batch of batches) {
    assert.deepEqual(Object.keys(batch.cert || {}).sort(),
      ['certNo', 'conclusion', 'fileName', 'issuedAt', 'issuer', 'uploadedAt', 'validUntil'],
      '种子证明也只能有 7 个白名单字段：' + batch.batchId);
    assert.ok(String((batch.cert || {}).fileName || '').endsWith('.pdf'), '证明附件必须是文件名：' + batch.batchId);
  }
  console.log('    · 守恒：32 个商品 / 78 条批次 / 规格数 ' + specTotal + '，逐商品 sellable 之和 === stock');
});

it('①b 均分余数规则：余数加到**第一个规格**（p-3004/p-3005 的 stock 除以 3 个规格余 2，真实数据也覆盖该分支）', () => {
  const seedBatches = mockApiModule.__seed.buildSeedBatches || mockApiModule.__seed.SEED_SALE_BATCHES;
  // 合成一个不能整除的商品：7 件 / 2 规格 → 4 + 3
  const synthetic = (mockApiModule.__seed.buildSeedBatches || (() => null))([{ id: 'synthetic', stock: 7, specs: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] }], Date.UTC(2026, 11, 1));
  assert.ok(Array.isArray(synthetic) && synthetic.length === 2, '合成商品的种子批次应为 2 条');
  assert.deepEqual(synthetic.map((batch) => batch.sellableQty), [4, 3], '余数必须加到第一个规格（4 + 3 = 7）');
  assert.equal(synthetic.reduce((sum, batch) => sum + batch.sellableQty, 0), 7, '余数不得丢失');
  // 真实种子数据：26 个商品中 p-3004（stock 3200 / 3 规格余 2）与 p-3005（stock 680 / 3 规格余 2）会触发余数分支
  const realProducts = read('sxg:products');
  const restList = realProducts.map((product) => {
    const count = (product.specs || []).length || 1;
    return { id: product.id, rest: Number(product.stock || 0) % count };
  }).filter((item) => item.rest !== 0);
  assert.deepEqual(restList, [{ id: 'p-3004', rest: 2 }, { id: 'p-3005', rest: 2 }], '真实种子数据余数分布应为 p-3004/p-3005 各余 2：' + JSON.stringify(restList));
  const realBatches = saleBatches();
  assert.deepEqual(realBatches.filter((batch) => batch.productId === 'p-3004').map((batch) => batch.sellableQty), [1068, 1066, 1066], 'p-3004：3200 件按 3 规格均分，余数 2 全加首规格（1068+1066+1066=3200）');
  assert.deepEqual(realBatches.filter((batch) => batch.productId === 'p-3005').map((batch) => batch.sellableQty), [228, 226, 226], 'p-3005：680 件按 3 规格均分，余数 2 全加首规格（228+226+226=680）');
  void seedBatches;
});

await itAsync('② 商品可售视图三态：batch / soldOut / legacy，perSpec 每规格一条、remaining 可加总', async () => {
  await loginAs(PHONE_A);
  const product = productById('p-1001');
  const view = await saleViewOf('p-1001');
  assert.equal(view.mode, 'batch', '有在售批次时 mode 应为 batch，实际 ' + view.mode);
  assert.equal(view.perSpec.length, (product.specs || []).length, 'perSpec 必须每规格一条');
  assert.equal(view.remaining, view.perSpec.reduce((sum, entry) => sum + Number(entry.remaining || 0), 0),
    'sale.remaining 必须等于各规格剩余之和');
  assert.equal(view.hasBatches, true);
  assert.ok(view.perSpec.every((entry) => entry.remaining > 0), '初始每个规格都应有货');
  // 售罄一个规格 → 该规格 soldOut
  const target = view.perSpec[0];
  const bought = await buyViaCart('p-1001', target.specId, target.remaining);
  assert.equal(bought.ok, true, '买光应成功：' + (bought.order && bought.order.error && bought.order.error.code));
  const after = await saleViewOf('p-1001');
  const afterSpec = after.perSpec.find((entry) => entry.specId === target.specId);
  assert.equal(afterSpec.mode, SALE_MODE.soldOut, '买光后该规格应为 sold-out，实际 ' + afterSpec.mode);
  assert.equal(afterSpec.remaining, 0);
  // 买光后商品 stock 不被改写（批次是另一套口径）
  assert.equal(productById('p-1001').stock, product.stock, 'product.stock 不得被下单改写');
});

await itAsync('③ 下单扣批次：soldQty 累加、售满自动 sold-out、订单行带 batchIds', async () => {
  await api.clearCart();
  const target = saleBatches().find((batch) => batch.listing === 'on-sale' && Number(batch.sellableQty) - Number(batch.soldQty || 0) > 0);
  assert.ok(target, '前置：需要一条在售批次');
  const remaining = Number(target.sellableQty) - Number(target.soldQty || 0);
  const result = await buyViaCart(target.productId, target.specId, remaining);
  assert.equal(result.ok, true, '买光应成功：' + (result.order && result.order.error && result.order.error.code));
  const stored = saleBatchById(target.batchId);
  assert.equal(Number(stored.soldQty), Number(target.sellableQty), 'soldQty 必须累加到 sellableQty');
  assert.equal(stored.listing, LISTING_STATUS.soldOut, '售满必须自动置 sold-out');
  const line = result.order.data.order.items.find((item) => item.productId === target.productId && item.specId === target.specId);
  assert.ok(line, '订单里必须有该商品行');
  assert.deepEqual(line.batchIds, [target.batchId], '订单行必须带扣减的批次 id');
  console.log('    · 扣减：批次 ' + target.batchId + ' 卖出 ' + remaining + ' 件 → sold-out，订单行 batchIds=' + JSON.stringify(line.batchIds));
});

await itAsync('④ 超卖防护：售罄后加购被拒 QTY_STOCK，且批次表与订单表**逐字节不变**', async () => {
  const soldOut = saleBatches().find((batch) => batch.listing === LISTING_STATUS.soldOut);
  assert.ok(soldOut, '前置：需要一条已售罄批次');
  const batchesBefore = JSON.stringify(saleBatches());
  const ordersBefore = JSON.stringify(read(storageKey.orders(BUYER_ID)));
  const add = await api.addToCart({ productId: soldOut.productId, specId: soldOut.specId, qty: 1 });
  assert.equal(add.ok, false, '售罄后加购必须被拒');
  assert.equal(add.error.code, 'QTY_STOCK', '错误码应为 QTY_STOCK，实际 ' + add.error.code);
  assert.equal(JSON.stringify(saleBatches()), batchesBefore, '被拒的加购不得改动批次表（逐字节）');
  assert.equal(JSON.stringify(read(storageKey.orders(BUYER_ID))), ordersBefore, '被拒的加购不得改动订单表（逐字节）');
  // 未售罄但超过剩余：同样必须被拒
  const fresh = saleBatches().find((batch) => batch.listing === LISTING_STATUS.onSale);
  const remain = Number(fresh.sellableQty) - Number(fresh.soldQty || 0);
  const over = await api.addToCart({ productId: fresh.productId, specId: fresh.specId, qty: remain + 1 });
  assert.equal(over.ok, false, '超过剩余量必须被拒');
  assert.equal(JSON.stringify(saleBatches()), batchesBefore, '超量加购不得改动批次表');
});

await itAsync('④b 结算时超卖：QTY_STOCK 且**失败路径零写入**（批次表 / 订单表逐字节不变）', async () => {
  // 真实场景：两个标签页各自加购 → 购物车里的数量比批次剩余还多；结算时必须被拦下，且**一行都不能扣**。
  // 这里通过"把购物车行数量改成 remaining+1"来构造过期购物车（业务校验仍在 createOrder 里，没被绕过）。
  await loginAs(PHONE_A);
  await api.clearCart();
  const allBatchesNow = [...saleBatches(), ...read(STORAGE_KEYS.factoryBatches)];
  // 挑一个「两个规格都还有在售批次」的商品（前面的用例已经买光过一些规格）
  const candidate = read('sxg:products')
    .filter((item) => (item.specs || []).length >= 2)
    .map((item) => ({
      product: item,
      states: item.specs.map((spec) => saleStateOf({ productId: item.id, specId: spec.id, stock: item.stock, batches: allBatchesNow })),
    }))
    .find((entry) => entry.states.every((state) => state.mode === 'batch' && state.remaining > 0));
  assert.ok(candidate, '前置：需要一个两个规格都在售的商品');
  const product = candidate.product;
  const specs = product.specs;
  const stateA = candidate.states[0];
  const stateB = candidate.states[1];
  assert.equal(stateA.mode, 'batch', '前置：规格 A 应有在售批次');
  assert.equal(stateB.mode, 'batch', '前置：规格 B 应有在售批次');
  // 规格 A 正常加购 1 件；规格 B 加购到满量，再把行数量改成"多 1 件"模拟过期购物车
  // 注意购物车是「新加的在前」：要保证**合法行先被校验**，才能证明失败路径不会把已合法分配的部分写下去
  assert.equal((await api.addToCart({ productId: product.id, specId: specs[1].id, qty: 1 })).ok, true); // 会被改成超量的那一行（放在后面）
  assert.equal((await api.addToCart({ productId: product.id, specId: specs[0].id, qty: 1 })).ok, true); // 合法行（放在最前）
  const cart = read(storageKey.cart(BUYER_ID)).map((line) => (line.specId === specs[1].id
    ? { ...line, qty: Number(stateB.remaining) + 1 } : line));
  localStore.set(storageKey.cart(BUYER_ID), cart);

  const batchesBefore = JSON.stringify([...saleBatches(), ...read(STORAGE_KEYS.factoryBatches)]);
  const ordersBefore = JSON.stringify(read(storageKey.orders(BUYER_ID)));
  const order = await api.createOrder({ receiver: RECEIVER });
  assert.equal(order.ok, false, '结算超卖必须被拒');
  assert.equal(order.error.code, 'QTY_STOCK', '错误码应为 QTY_STOCK，实际 ' + order.error.code);
  assert.equal(JSON.stringify([...saleBatches(), ...read(STORAGE_KEYS.factoryBatches)]), batchesBefore,
    '失败路径必须零写入：批次表（两个域）逐字节不变');
  assert.equal(JSON.stringify(read(storageKey.orders(BUYER_ID))), ordersBefore, '失败路径必须零写入：订单表逐字节不变');
  await api.clearCart();
});

await itAsync('⑤ 双域合并：factory 域批次发布后与 sale 域同时可见；售出按 **域** 写回', async () => {
  await api.clearCart();
  // 选一个 sale 域里有在售批次、且剩余 > 1 的规格；再为它造一条 factory 域批次并上架
  const seedBatch = saleBatches().find((batch) => batch.listing === LISTING_STATUS.onSale
    && Number(batch.sellableQty) - Number(batch.soldQty || 0) > 1);
  assert.ok(seedBatch, '前置：需要一条在售种子批次');
  const product = productById(seedBatch.productId);
  await loginAs(PHONE_A);
  const created = await api.createOrderFromPlan({
    items: [{ productId: seedBatch.productId, specId: seedBatch.specId, qty: 2 }],
    source: { planId: 'PL-DUAL', planName: '双域用例' },
    at: Date.now() - 10 * 86400000,
  });
  assert.equal(created.ok, true, '造订单失败：' + (created.error && created.error.message));
  await loginAs(PHONE_FACTORY, 'factory');
  await productionApi.clearFactoryData();
  await productionApi.ingestOrders();
  const generated = await productionApi.generateTasks();
  const factoryBatch = generated.data.batches.find((batch) => batch.productId === seedBatch.productId && batch.specId === seedBatch.specId);
  assert.ok(factoryBatch, '必须生成 factory 域批次');
  await productionApi.startBatch(factoryBatch.batchId);
  await productionApi.completeBatch(factoryBatch.batchId, { goodQty: factoryBatch.qty, defectQty: 0 });
  await adminApi.saveBatchLot(factoryBatch.batchId, { lotNo: 'LOT-DUAL-001' });
  await adminApi.saveBatchCert(factoryBatch.batchId, {
    certNo: 'Q-DUAL-001', issuer: '某检测站', issuedAt: '2026-01-01', validUntil: '2099-01-01', conclusion: '合格', fileName: 'dual.pdf',
  });
  assert.equal((await adminApi.publishBatch(factoryBatch.batchId)).ok, true, 'factory 域批次上架失败');

  // 双域合并：sale 域的种子批次仍在售；factory 域的批次也已上架 → 两条都必须出现在合并视图里
  const all = [...saleBatches(), ...read(STORAGE_KEYS.factoryBatches)];
  const merged = all.filter((batch) => batch.productId === seedBatch.productId && batch.specId === seedBatch.specId);
  assert.equal(merged.length, 2, '同规格应同时存在 2 条批次（两个域各一条），实际 ' + merged.length);
  // FIFO：更早的 completedAt 优先（种子批次 completedAt 更早）
  const picked = pickSaleBatch(all, seedBatch.productId, seedBatch.specId);
  assert.ok(picked, 'FIFO 必须选出一条在售批次');
  assert.equal(picked.batch.batchId, seedBatch.batchId, 'FIFO 应先卖更早入库的种子批次，实际 ' + picked.batch.batchId);

  // 买 1 件 → 只扣 sale 域（种子批次）
  await loginAs(PHONE_A);
  // ⚠ 用「购买前后快照差」而不是「捕获时的绝对值 + 1」：本文件更早的步骤也会合法扣批次
  //   （CR03-BATCH-BYPASS-01 修复后，定期购下单同样扣批次），绝对值会漂移。
  const seedSoldBefore = Number(saleBatches().find((b) => b.batchId === seedBatch.batchId).soldQty || 0);
  const factorySoldSnapshot = read(STORAGE_KEYS.factoryBatches).map((b) => Number(b.soldQty || 0));
  const bought = await buyViaCart(seedBatch.productId, seedBatch.specId, 1);
  assert.equal(bought.ok, true, '下单失败：' + (bought.order && bought.order.error && bought.order.error.code));
  const seedSoldAfter = Number(saleBatches().find((b) => b.batchId === seedBatch.batchId).soldQty || 0);
  assert.equal(seedSoldAfter - seedSoldBefore, 1,
    'sale 域的 soldQty 增量必须等于本单件数（before=' + seedSoldBefore + ' after=' + seedSoldAfter + '）');
  assert.deepEqual(read(STORAGE_KEYS.factoryBatches).map((b) => Number(b.soldQty || 0)), factorySoldSnapshot,
    'factory 域不应被这次售卖改动');

  // 把种子批次剩下的量也买光 → 合并读取必须切到 **factory 域** 的那条（这条断言才真正穿过合并逻辑）
  const seedNow = saleBatches().find((b) => b.batchId === seedBatch.batchId);
  const restOfSeed = Number(seedNow.sellableQty) - Number(seedNow.soldQty || 0);
  assert.ok(restOfSeed > 0, '前置：种子批次应还有剩余');
  const exhaust = await buyViaCart(seedBatch.productId, seedBatch.specId, restOfSeed);
  assert.equal(exhaust.ok, true, '买光种子批次失败：' + (exhaust.order && exhaust.order.error && exhaust.order.error.code));
  assert.equal(saleBatches().find((b) => b.batchId === seedBatch.batchId).listing, LISTING_STATUS.soldOut);
  const mergedView = await saleViewOf(seedBatch.productId);
  const mergedSpec = mergedView.perSpec.find((entry) => entry.specId === seedBatch.specId);
  assert.equal(mergedSpec.mode, 'batch', '种子批次售罄后，合并读取必须切到 factory 域批次，实际 ' + mergedSpec.mode);
  assert.equal(mergedSpec.batchId, factoryBatch.batchId, '合并视图应选中 factory 域批次，实际 ' + mergedSpec.batchId);

  // 再从 factory 域买 1 件 → 只写 factory 域
  const factorySoldBefore = Number(read(STORAGE_KEYS.factoryBatches).find((b) => b.batchId === factoryBatch.batchId).soldQty || 0);
  const saleSnapshot = JSON.stringify(saleBatches());
  const buyFactory = await buyViaCart(seedBatch.productId, seedBatch.specId, 1);
  assert.equal(buyFactory.ok, true, '从 factory 域批次购买失败：' + (buyFactory.order && buyFactory.order.error && buyFactory.order.error.code));
  assert.equal(Number(read(STORAGE_KEYS.factoryBatches).find((b) => b.batchId === factoryBatch.batchId).soldQty || 0), factorySoldBefore + 1,
    'factory 域的 soldQty 必须 +1');
  assert.equal(JSON.stringify(saleBatches()), saleSnapshot, 'sale 域不应被这次售卖改动（按域写回）');
  console.log('    · 双域：合并视图 2 条；FIFO 选 ' + seedBatch.batchId + '；种子售罄后切到 ' + factoryBatch.batchId + '；两域各自写回');
});

it('⑤b FIFO 纯函数：早 completedAt 优先；时间相同按 batchId 字典序；只挑 on-sale 且有剩余', () => {
  const mk = (id, soldQty, completedAt, listing = 'on-sale', sellable = 10) => ({
    batchId: id, productId: 'p-1', specId: 's-1', qty: sellable, goodQty: sellable, restockedQty: sellable,
    status: 'done', sellableQty: sellable, soldQty, listing, completedAt,
    lotNo: 'LOT-' + id, cert: { certNo: 'Q', issuer: 'I', issuedAt: 1, validUntil: Date.now() + 86400000, conclusion: '合格', fileName: 'a.pdf' },
  });
  const now = Date.now();
  const older = mk('B', 0, now - 2 * 86400000);
  const newer = mk('A', 0, now - 86400000);
  assert.equal(pickSaleBatch([newer, older], 'p-1', 's-1').batch.batchId, 'B', 'FIFO 必须选更早入库的');
  const tieA = mk('A', 0, now - 86400000);
  const tieB = mk('B', 0, now - 86400000);
  assert.equal(pickSaleBatch([tieB, tieA], 'p-1', 's-1').batch.batchId, 'A', '时间相同时按 batchId 字典序');
  assert.equal(pickSaleBatch([mk('C', 10, now, 'on-sale', 10)], 'p-1', 's-1'), null, '卖完的批次不得再被选中');
  assert.equal(pickSaleBatch([mk('D', 0, now, 'pending-cert')], 'p-1', 's-1'), null, '未上架批次不得被选中');
  // saleStateOf：有批次但全售罄 → soldOut；一条批次都没有 → legacy（退回 stock）
  const soldOutState = saleStateOf({ productId: 'p-1', specId: 's-1', stock: 99, batches: [mk('E', 10, now)] });
  assert.equal(soldOutState.mode, SALE_MODE.soldOut);
  const legacyState = saleStateOf({ productId: 'p-1', specId: 's-1', stock: 42, batches: [] });
  assert.equal(legacyState.mode, SALE_MODE.legacy, '无批次必须退回 legacy');
  assert.equal(legacyState.remaining, 42, 'legacy 的剩余量必须取 product.stock');
});

await itAsync('⑥ 预定：写 queued、planId 可选且校验归属、数量超上限被拒', async () => {
  await loginAs(PHONE_A);
  const soldOut = saleBatches().find((batch) => batch.listing === LISTING_STATUS.soldOut);
  assert.ok(soldOut, '前置：需要售罄批次才能预定');
  const before = read(storageKey.preorders(BUYER_ID)).length;
  const created = await api.createPreorder({ productId: soldOut.productId, specId: soldOut.specId, qty: 2 });
  assert.equal(created.ok, true, '预定失败：' + (created.error && created.error.message));
  assert.equal(created.data.preorder.status, 'queued', '预定必须是 queued');
  assert.equal(created.data.preorder.planId, null, '不绑定计划时 planId 应为 null');
  const list = read(storageKey.preorders(BUYER_ID));
  assert.equal(list.length, before + 1, '预订单必须落库到 sxg:preorders:<uid>');
  assert.equal(list[0].status, 'queued');
  // 非法 planId（不属于当前账号）必须被拒
  const badPlan = await api.createPreorder({ productId: soldOut.productId, specId: soldOut.specId, qty: 1, planId: 'PL-NOT-MINE' });
  assert.equal(badPlan.ok, false, '不属于自己的 planId 必须被拒');
  assert.equal(badPlan.error.code, 'NOT_FOUND');
  // 数量超上限
  const tooMany = await api.createPreorder({ productId: soldOut.productId, specId: soldOut.specId, qty: 9999 });
  assert.equal(tooMany.ok, false, '超出数量上限必须被拒');
});

await itAsync('⑦ legacy 兜底不被打破：清空某商品批次后仍可加购+下单，且**不凭空写批次**', async () => {
  await loginAs(PHONE_A);
  await api.clearCart();
  // 清掉 ⑤ 造出来的 factory 域批次，否则同一个商品可能仍有在售批次（跨小节状态泄漏）
  await loginAs(PHONE_FACTORY, 'factory');
  await productionApi.clearFactoryData();
  await loginAs(PHONE_A);
  const victim = saleBatches()[0];
  const kept = saleBatches().filter((batch) => batch.productId !== victim.productId);
  localStore.set(STORAGE_KEYS.saleBatches, kept);
  const view = await saleViewOf(victim.productId);
  assert.equal(view.mode, SALE_MODE.legacy, '清空批次后必须退回 legacy，实际 ' + view.mode);
  assert.equal(view.hasBatches, false);
  assert.equal(view.remaining, Number(productById(victim.productId).stock), 'legacy 剩余量必须是 product.stock');
  const stockBefore = productById(victim.productId).stock;
  const batchesBefore = JSON.stringify(read(STORAGE_KEYS.factoryBatches));
  const bought = await buyViaCart(victim.productId, victim.specId, 1);
  assert.equal(bought.ok, true, 'legacy 商品必须能正常下单：' + (bought.order && bought.order.error && bought.order.error.code));
  assert.equal(read(STORAGE_KEYS.saleBatches).length, kept.length, 'legacy 下单不得凭空写回 sale 域批次');
  assert.equal(JSON.stringify(read(STORAGE_KEYS.factoryBatches)), batchesBefore, 'legacy 下单不得写 factory 域批次');
  assert.equal(productById(victim.productId).stock, stockBefore, 'legacy 下单不得改写 product.stock');
  console.log('    · legacy：清空批次后 mode=legacy / remaining=stock / 可下单 / 零批次写入');
});

group('回归护栏 · 双域写回污染（CR05-DOMAIN-WRITE-01）');

await itAsync('⑧ 反复「生成批次 → 打开商品管理」3 次：两域条数与内容逐字节不变，持久化文本里 __key 出现 0 次', async () => {
  // 真实事故：listProductsForAdmin 的读路径把「合并两域后的全量」整体写回 factory 域，
  // 结果种子销售批次被复制进生产域、读取期临时标记 __key 被持久化（数据损坏且不可自愈）。
  await loginAs(PHONE_FACTORY, 'factory');
  await productionApi.clearFactoryData();
  await productionApi.ingestOrders();
  await productionApi.generateTasks();

  const factoryBefore = JSON.stringify(read(STORAGE_KEYS.factoryBatches));
  const saleBefore = JSON.stringify(read(STORAGE_KEYS.saleBatches));
  assert.ok(JSON.parse(factoryBefore).length > 0, '前置：factory 域必须真的有批次（否则本护栏恒真）');

  for (let round = 1; round <= 3; round += 1) {
    const listed = await adminApi.listProductsForAdmin();
    assert.equal(listed.ok, true, '第 ' + round + ' 轮 listProductsForAdmin 失败：' + (listed.error && listed.error.message));
    assert.equal(JSON.stringify(read(STORAGE_KEYS.factoryBatches)), factoryBefore,
      '第 ' + round + ' 轮后 factory 域必须逐字节不变（读路径不得写库）');
    assert.equal(JSON.stringify(read(STORAGE_KEYS.saleBatches)), saleBefore,
      '第 ' + round + ' 轮后 sale 域必须逐字节不变（不得把种子批次复制进生产域）');
  }

  // __key 是读取期的临时标记，任何持久化文本里都不该出现
  const persisted = [...localStore.keys()]
    .map((key) => localStore.get(key, null))
    .map((value) => JSON.stringify(value))
    .join('\n');
  const keyHits = (persisted.match(/__key/g) || []).length;
  assert.equal(keyHits, 0, '持久化文本里出现 __key 共 ' + keyHits + ' 次（读取期标记被落库）');
  const sourceHits = (JSON.stringify(read(STORAGE_KEYS.factoryBatches)).match(/__source/g) || []).length;
  assert.equal(sourceHits, 0, 'factory 域里不得残留 __source 读取期标记');
  console.log('    · 3 轮读商品管理后：factory ' + JSON.parse(factoryBefore).length + ' 条 / sale ' + JSON.parse(saleBefore).length
    + ' 条逐字节不变，__key 命中 ' + keyHits + ' 次');
});

group('元断言 · 覆盖率必须来自仓内套件（临时副本不算）');

it('e2e 套件必须**永久**包含 CR-05 的 B 端与买家侧场景，且总数 ≥46', () => {
  // 背景（真实事故）：实现方用**临时副本**跑出 42/42、43/43 并写进回执，而仓内 e2e 只有 39 个场景、
  // products-admin 零命中 —— 覆盖率是"临时副本的通过数"，不是仓内套件的覆盖。
  // 这条元断言就是防它复发：场景必须写进 tools/e2e-render.mjs，且名字可被 grep 到。
  const source = readFileSync(new URL('./e2e-render.mjs', import.meta.url), 'utf8');
  const required = [
    'products-admin-desktop',
    'products-admin-mobile',
    'products-admin-guard-buyer',
    'products-admin-publish-flow',
    'product-params-grouped',
    'product-soldout-preorder',
    'category-facet',
  ];
  for (const name of required) {
    assert.ok(source.includes("name: '" + name + "'"), 'e2e 套件缺少永久场景：' + name);
  }
  const names = [...source.matchAll(/\{ name: '([\w-]+)'/g)].map((match) => match[1]);
  assert.ok(names.length >= 46, 'e2e 场景总数应 ≥46（39 + 4 个 B 端 + 3 个买家侧场景），实际 ' + names.length);
  assert.equal(new Set(names).size, names.length, '场景名不得重复');
});

console.log('\n--------------------------------------------------');
if (failures.length) {
  console.log('\u2717 CR-05 断言失败 ' + failures.length + ' 项 / 通过 ' + passed + ' 项');
  for (const failure of failures) console.log('  \u00b7 [' + failure.section + '] ' + failure.title + '\n      ' + failure.message);
  process.exitCode = 1;
} else {
  console.log('\u2713 CR-05 断言全部通过（' + passed + ' 项）');
}
