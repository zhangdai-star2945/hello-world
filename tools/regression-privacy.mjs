#!/usr/bin/env node
/**
 * 定期购 · 回归：生产端「全局键」的 PII 边界
 * ------------------------------------------------------------------
 * 这个脚本服务两条既有教训：
 *   · anti-fabricated-observation —— 带"实测"二字的结论必须能指到一次具体运行；
 *   · anti-phantom-citation / sop-evidence-traceability —— 结论要分层，不许跨层。
 * 因此它把"传闻"与"实测"分开写：**先测、再定性**，并把复现路径打进输出。
 *
 * 口径（项目既有安全口径 QA-01「收货信息按账号隔离」）：
 *   · `sxg:orders:{userId}`、`sxg:receiver:{userId}` 是按账号隔离的键，里面有手机号属账号自身数据；
 *   · `sxg:factory:*` 是**全局键**（工厂是全局视角，任何登录用户、任何页面都能读到），
 *     落进去的东西等于全站可读。
 *
 * 用法：
 *   node tools/regression-privacy.mjs             # 断言 + 登记发现（发现类不阻断退出码）
 *   node tools/regression-privacy.mjs --strict    # 把"已登记发现"也当失败（修好后应仍为 0）
 *
 * 环境铁律（勿回退）：假存储必须是**两个独立 Map**，且必须在 import 业务模块**之前**挂到 globalThis；
 * 否则 writeSessionRecord 的 sessionStore.remove() 会把刚写的会话删掉，一切接口变 UNAUTHORIZED。
 */

import assert from 'node:assert/strict';

const STRICT = process.argv.includes('--strict');
let passed = 0;
const failures = [];
const findings = [];

function it(title, fn) {
  try {
    fn();
    passed += 1;
    console.log('  \u2713 ' + title);
  } catch (error) {
    failures.push({ title, message: (error && error.message) || String(error) });
    console.log('  \u2717 ' + title);
    console.log('      ' + String((error && error.message) || error).split('\n').join('\n      '));
  }
}

function createFakeStorage() {
  const backing = new Map();
  return {
    backing,
    get length() {
      return backing.size;
    },
    key: (index) => Array.from(backing.keys())[index] ?? null,
    getItem: (key) => (backing.has(key) ? backing.get(key) : null),
    setItem: (key, value) => {
      backing.set(key, String(value));
    },
    removeItem: (key) => {
      backing.delete(key);
    },
    clear: () => backing.clear(),
  };
}

const fakeLocal = createFakeStorage();
const fakeSession = createFakeStorage();
globalThis.localStorage = fakeLocal;
globalThis.sessionStorage = fakeSession;

console.warn = () => {};

const mockApiModule = await import('../src/js/api/mock-api.js');
const api = mockApiModule.default;
mockApiModule.setNetworkDelay(0, 1);
const productionApi = (await import('../src/js/api/production-api.js')).default;
const { local: localStore } = await import('../src/js/api/storage.js');
const { userLabel, maskPhone } = await import('../src/js/core/production.js');

const PHONE_BUYER = '13800138000';
const PHONE_FACTORY = '13700137000';
const PHONE_RE = /(?<!\d)1[3-9]\d{9}(?!\d)/g;

/* ---------------- 夹具：一律走应用自己的 API（sop-state-through-app-api） ---------------- */
fakeLocal.clear();
fakeSession.clear();
api.bootstrap();
await api.loginByPassword({ phone: PHONE_BUYER, password: 'Sxg12345', remember: true });
const products = localStore.get('sxg:products', []);
assert.ok(products.length >= 1, '目录必须已种子化');
const created = await api.createOrderFromPlan({
  items: [{ productId: products[0].id, specId: products[0].specs[0].id, qty: 2 }],
  source: { planId: 'PL-PII', planName: '隐私回归用例' },
  at: Date.now() - 86400000,
});
assert.equal(created.ok, true, '造订单失败：' + (created.error && created.error.message));
const receiverSnapshot = created.data.order.receiver;
assert.ok(receiverSnapshot && receiverSnapshot.phone, '订单必须带收货人快照，否则本用例恒真');
await api.loginByPassword({ phone: PHONE_FACTORY, password: 'Sxg12345', remember: true });
await api.setUserRole('factory');
const ingested = await productionApi.ingestOrders();
assert.equal(ingested.ok, true, ingested.error && ingested.error.message);
assert.ok(ingested.data.added >= 1, '必须真的有订单行流入，否则本用例恒真');

const phoneHits = (keyPrefix) => {
  const hits = [];
  for (const [key, raw] of fakeLocal.backing.entries()) {
    if (keyPrefix && !key.startsWith(keyPrefix)) continue;
    const found = String(raw).match(PHONE_RE) || [];
    if (found.length) hits.push({ key, found: [...new Set(found)] });
  }
  return hits;
};

console.log('\n== 一、断言：全局键里不得有「收货人快照」（姓名 / 地址 / receiver 字段） ==');
console.log('   买家收货快照：' + receiverSnapshot.name + ' / ' + receiverSnapshot.phone + '；'
  + '订单 ' + created.data.order.id);

it('前置：买家按账号隔离的键里确实有明文手机号（证明扫描口径有效，否则断言恒真）', () => {
  const isolated = phoneHits().filter(
    (hit) => hit.key.startsWith('sxg:orders:') || hit.key.startsWith('sxg:receiver:'),
  );
  assert.ok(isolated.some((hit) => hit.found.includes(PHONE_BUYER)),
    '隔离键里扫不到买家手机号 → 扫描口径本身是坏的');
});

it('生产端全局键 sxg:factory:* 里没有收货人快照字段（receiver / 姓名 / 地址）', () => {
  const tokens = [receiverSnapshot.name, 'receiver', '收货人', '联系电话', receiverSnapshot.address];
  const offenders = [];
  for (const [key, raw] of fakeLocal.backing.entries()) {
    if (!key.startsWith('sxg:factory:')) continue;
    for (const token of tokens) {
      if (token && String(raw).includes(token)) offenders.push(key + ' 含「' + token + '」');
    }
  }
  assert.deepEqual(offenders, [], '生产端全局键出现了收货人快照：' + offenders.join('； '));
});

it('展示标签只给掩码：userLabel() 不得回吐明文手机号', () => {
  const label = userLabel({ nickname: '周末买手小林', phone: PHONE_BUYER });
  assert.equal(label.includes(PHONE_BUYER), false, '标签含明文手机号：' + label);
  assert.equal(maskPhone(PHONE_BUYER), '138****8000');
});

/* ---------------- 二、登记型发现：不是断言，是"测到了什么就说什么" ---------------- */
console.log('\n== 二、登记型发现（实测，带根因定位） ==');

const factoryPhoneHits = phoneHits('sxg:factory:');
const allPhoneHits = phoneHits();
const userIdDerived = factoryPhoneHits.filter((hit) => String(fakeLocal.getItem(hit.key)).includes('u-' + PHONE_BUYER));

console.log('  实测：含明文手机号的存储键共 ' + allPhoneHits.length + ' 个 —— '
  + allPhoneHits.map((hit) => hit.key).join(', '));
console.log('  其中生产端全局键 ' + factoryPhoneHits.length + ' 个：'
  + factoryPhoneHits.map((hit) => hit.key).join(', '));

const rootCause = userIdDerived.length
  ? '手机号以 **userId 的形式**（u-<手机号>）出现在上述键里；'
    + '其中 sxg:factory:ingested 还把它拼进了去重键 "orderId|u-<手机号>:productId:specId"。'
    + '**不是** receiver.phone 快照落库（本条已实测：factory 键里搜不到收货人姓名/地址/receiver 字段）。'
  : '未定位到 userId 形式，需进一步排查（见下方复现路径）';
console.log('  根因（实测）：' + rootCause);
console.log('  同源基线：sxg:users 是既有**全局**用户表，里面本来就有全部演示账号的手机号 —— '
  + '因此"全局键含手机号"不是本次新增的面，但 sxg:factory:* 让它多了一份可枚举的副本。');

if (factoryPhoneHits.length) {
  findings.push({
    id: 'PII-FACTORY-01',
    title: '生产端全局键含明文手机号（根因：userId 采用手机号命名，非 receiver 快照）',
    severity: '低-中',
    evidence: factoryPhoneHits.map((hit) => hit.key + ' → ' + hit.found.join(',')).join('； '),
  });
}

/* ---------------- 三、复现路径 ---------------- */
if (findings.length) {
  console.log('\n【复现路径（照做即可看到）】');
  console.log('  1) node tools/regression-privacy.mjs');
  console.log('  2) 或起服务后用 13700137000/Sxg12345 登录 → 打开 #/factory（触发进页自动接收）');
  console.log('     → DevTools → Application → Local Storage → sxg:factory:lines / :tasks / :ingested');
  console.log('     → 搜 "138" 或 "u-13800138000"，即可看到明文手机号');
  console.log('  3) 期望：全局键里只保留不可逆的账号标识（如 u-<hash>），展示层用 userLabel() 现拼掩码');
  console.log('  4) 实际：' + findings.map((item) => item.evidence).join(' | '));
}

console.log('\n--------------------------------------------------');
if (failures.length) {
  console.log('\u2717 PII 回归失败 ' + failures.length + ' 项 / 通过 ' + passed + ' 项');
  for (const failure of failures) console.log('  \u00b7 ' + failure.title + '\n      ' + failure.message);
  process.exitCode = 1;
} else if (findings.length && STRICT) {
  console.log('\u2717 PII 回归（--strict）：登记型发现 ' + findings.length + ' 条被当作失败');
  for (const item of findings) console.log('  \u00b7 ' + item.id + ' ' + item.title);
  process.exitCode = 1;
} else {
  console.log('\u2713 PII 回归断言全部通过（' + passed + ' 项）；登记型发现 ' + findings.length
    + ' 条（不阻断，见上，已进 docs/14-test-plan.md 未决清单）');
}
